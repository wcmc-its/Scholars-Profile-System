/**
 * Fleet-wide edit-activity aggregates over the B03 audit log
 * (`scholars_audit.manual_edit_audit`). The per-ENTITY slices live in
 * `scholar-audit.ts` / `center-audit.ts`; this is the cross-entity operator
 * view (edits/day, top editors, most-edited entities, recent activity) behind
 * the superuser-only `/edit/activity` page, plus {@link loadOlderEdits}, the
 * `(ts, id)`-cursor read behind the feed's "Load older" button
 * (`GET /api/edit/activity/recent`).
 *
 * SELECT-only, read role (`db.read` / `app_ro`). Like scholar-audit.ts the
 * window cutoff is computed in JS and BOUND, so the SQL carries no INTERVAL
 * literal and the whole query is parameterized. The audit DB lives in a
 * separate schema; if the read role lacks SELECT there the loader throws and
 * the page fails soft (the scholar-history pattern).
 *
 * Recent-activity substance: unlike the per-entity history view (which
 * deliberately renders only changed field NAMES, not the before/after blobs),
 * this superuser-only surface surfaces the actual before -> after values per
 * changed field ({@link buildChanges}). Long values are collapsed in the UI
 * (`<details>`), so the length concern that motivated hiding them upstream does
 * not apply here.
 *
 * The audit table stores CWIDs only, so every person on the page — editors,
 * impersonated actors, and edited scholars — is resolved to a name + title
 * through one batched `Scholar` read into {@link EditActivitySummary.people}
 * (#2589). A map rather than per-row name fields because one editor appears in
 * dozens of rows, and because it keeps the pure `shapeSummary` untouched.
 */
import { detailForAction, humanizeField } from "@/lib/api/scholar-audit";
import type { Prisma, PrismaClient } from "@/lib/generated/prisma/client";

/** Default rolling window the summary spans. */
export const EDIT_ACTIVITY_WINDOW_DAYS = 30;

/** The ranges the page offers: days back, or null for the whole audit log. */
export const EDIT_ACTIVITY_RANGES = {
  "30d": { days: 30, label: "Last 30 days" },
  "90d": { days: 90, label: "Last 90 days" },
  "12m": { days: 365, label: "Last 12 months" },
  all: { days: null, label: "All time" },
} as const;
export type EditActivityRange = keyof typeof EDIT_ACTIVITY_RANGES;

/** A `?range=` value, defaulting to 30 days for anything unrecognized. */
export function parseRange(raw: string | null | undefined): EditActivityRange {
  return raw && Object.hasOwn(EDIT_ACTIVITY_RANGES, raw) ? (raw as EditActivityRange) : "30d";
}

/** The earliest instant a range includes, counted back from `asOf`. */
export function rangeCutoff(range: EditActivityRange, asOf: Date): Date {
  const days = EDIT_ACTIVITY_RANGES[range].days;
  return days === null ? new Date(0) : new Date(asOf.getTime() - days * 86_400_000);
}
/** How many edits one feed page loads: the initial read's SQL `LIMIT 100`,
 *  and each "Load older" page (`LIMIT 101` = this + 1 look-ahead row). The
 *  SQL literals must track this constant (a bound LIMIT is driver-fragile). */
export const EDIT_ACTIVITY_RECENT_LIMIT = 100;

/**
 * Enterprise Directory name lookup (`resolveDirectoryPeople`), passed in by the
 * server callers. Injected rather than imported because this module also
 * reaches the CLIENT bundle (the dashboard's pure helpers) and the directory
 * module pulls in the LDAP client (node:net).
 */
export type DirectoryLookup = (
  cwids: string[],
) => Promise<Map<string, { name: string; title: string | null }>>;

/** The Prisma surface this module needs — keeps the unit test client tiny.
 *  `center` / `core` only name those entities (fail-soft, like `scholar`). */
export type EditActivityClient = Pick<PrismaClient, "$queryRaw" | "scholar"> &
  Partial<Pick<PrismaClient, "center" | "core" | "publication">>;

/**
 * A unit-scoped viewer's row predicate (`activityScopeSql`,
 * `lib/edit/dashboard-access.ts`): the edit targets one of their people or
 * units. Built server-side and passed in, because this module reaches the
 * client bundle and so cannot import `Prisma.sql` itself. Omitted = every row.
 */
export type EditActivityScopeFilter = Prisma.Sql;

/** The one timezone the console reads dates in (WCM-local). */
export const EDIT_ACTIVITY_TZ = "America/New_York";

/**
 * Audit actors that are automation, not people. The audit log's only
 * convention for a machine actor is a `system-` prefix (e.g. the reporter
 * ETL's `system-autolock`); anything else is a CWID.
 */
export function isSystemActor(cwid: string): boolean {
  return cwid.startsWith("system-") || cwid.toLowerCase() === "etl";
}

/**
 * Backend bulk jobs (e.g. `etl/bulk-confirm-strong`) write their audit rows
 * under the CWID of the person who ran them (`--actor=<cwid>`), so the actor
 * alone would credit that person with every row. What marks them is the
 * `request_id` the job stamps on each row: `bulk-<job>-<iso time>`.
 */
export const BULK_REQUEST_PREFIX = "bulk-";

/** True when an audit row was written by a backend bulk job ({@link BULK_REQUEST_PREFIX}). */
export function isBulkJobRequest(requestId: string | null | undefined): boolean {
  return typeof requestId === "string" && requestId.startsWith(BULK_REQUEST_PREFIX);
}

/**
 * The synthetic actor a bulk job's rows are counted under, in place of the
 * person who ran it. The `system-` prefix makes it an {@link isSystemActor}, so
 * every automated-actor path (tiles, tags, name lookup) treats it as one.
 */
export const BULK_CONFIRM_ACTOR = "system-bulk-confirm";

/**
 * The actor an edit counts under: {@link BULK_CONFIRM_ACTOR} for a bulk-job
 * row, else the audit row's own actor. `actorCwid` itself is never rewritten —
 * it is who ran the job ("run by …").
 */
export function effectiveActor(e: { actorCwid: string; requestId?: string | null }): string {
  return isBulkJobRequest(e.requestId) ? BULK_CONFIRM_ACTOR : e.actorCwid;
}

/** Who an edit was by, relative to what it touched. */
export type EditorKind = "self" | "staff" | "automated";

/**
 * `automated` = a machine actor or a backend bulk job ({@link isBulkJobRequest});
 * `self` = a scholar editing their OWN profile (not through View-as);
 * everything else is staff acting on someone's behalf.
 */
export function editorKind(e: {
  actorCwid: string;
  impersonatedCwid: string | null;
  entityType: string;
  entityId: string;
  requestId?: string | null;
}): EditorKind {
  if (isSystemActor(e.actorCwid) || isBulkJobRequest(e.requestId)) return "automated";
  if (e.entityType === "scholar" && e.entityId === e.actorCwid && !e.impersonatedCwid) return "self";
  return "staff";
}

/** Display name for an automated actor: the bulk job by name, else the bare id. */
export function automatedActorName(actor: string): string {
  return actor === BULK_CONFIRM_ACTOR ? "Bulk confirm job" : actor;
}

/** An opaque entity id (a UUID, or anything long) that reads as noise in full. */
export function isOpaqueId(id: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(id) || id.length > 16;
}

/**
 * Text for an entity with NO resolved name. A scholar keeps its CWID and a
 * short code (a center code, a core id) stays as-is; an opaque id is never
 * shown in full as if it were a person — it becomes its humanized entity kind
 * plus the id's first 8 characters ("Reporter profile candidate cf58becd").
 */
export function unnamedEntityText(entityType: string, entityId: string): string {
  if (entityType === "scholar" || !isOpaqueId(entityId)) return entityId;
  return `${humanizeField(entityType)} ${entityId.slice(0, 8)}`;
}

/** "profile"/"profiles" when every entity is a scholar, else "record"/"records". */
export function entityNoun(entityTypes: Iterable<string>, n: number): string {
  const allScholars = [...entityTypes].every((t) => t === "scholar");
  return `${allScholars ? "profile" : "record"}${n === 1 ? "" : "s"}`;
}

/** View-as bookkeeping: an audit trail, not an edit. */
export const AUDIT_ACTIONS: ReadonlySet<string> = new Set(["impersonation_start", "impersonation_end"]);

/** A field's identity across entity types: scholar fields are bare
 *  ("overview"); others carry their entity ("reporter_profile_candidate.status"). */
export function fieldId(entityType: string, key: string): string {
  return entityType === "scholar" ? key : `${entityType}.${key}`;
}

/** "overview" → "Overview"; "reporter_profile_candidate.status" →
 *  "Reporter profile candidate status". */
export function fieldIdLabel(id: string): string {
  const dot = id.indexOf(".");
  if (dot < 0) return humanizeField(id);
  return `${humanizeField(id.slice(0, dot))} ${humanizeField(id.slice(dot + 1)).toLowerCase()}`;
}

/** An ISO instant's WCM-local (Eastern) calendar day, "YYYY-MM-DD". */
export function easternDayKey(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: EDIT_ACTIVITY_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

/** The Eastern UTC offset at `now` as a MySQL `CONVERT_TZ` offset ("-04:00").
 *  One offset for the whole window: a DST switch inside it shifts that side's
 *  day buckets by an hour, which a 30-day activity chart tolerates. */
export function easternOffset(now: Date): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: EDIT_ACTIVITY_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  const wall = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"));
  const utc = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
    now.getUTCHours(),
    now.getUTCMinutes(),
  );
  const mins = Math.round((wall - utc) / 60000);
  const sign = mins < 0 ? "-" : "+";
  const abs = Math.abs(mins);
  return `${sign}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
}

export type PerDay = { day: string; edits: number };
export type TopEditor = { actorCwid: string; edits: number };
export type TopEntity = { entityType: string; entityId: string; edits: number };
/** One changed field's before -> after, both already coerced to display strings. */
export type FieldChange = {
  /** The raw audit key ("overview", "manualMentees"), for value-aware rendering. */
  key: string;
  field: string;
  before: string | null;
  after: string | null;
};
export type RecentEdit = {
  id: string;
  ts: string;
  actorCwid: string;
  impersonatedCwid: string | null;
  action: string;
  entityType: string;
  entityId: string;
  /** The audit row's `request_id`; a `bulk-` one marks a backend bulk job
   *  ({@link isBulkJobRequest}), whose `actorCwid` is the person who ran it. */
  requestId: string | null;
  /** Per-field before -> after for field-mutating actions (may be empty). */
  changes: FieldChange[];
  /** A compact fallback detail for non-field actions (proxy cwid, slug), else null. */
  detail: string | null;
};
/** A person behind a CWID. `title` is null for scholars with no primary title. */
export type PersonRef = { name: string; title: string | null };
/** CWID -> person, for the CWIDs on this page that resolve to a Scholar. */
export type PeopleDirectory = Record<string, PersonRef>;
/** Window-wide editor counts (not capped like `topEditors`). */
export type EditorStats = {
  /** Distinct actors in the window. */
  editors: number;
  /** Distinct {@link isSystemActor} actors. */
  automatedEditors: number;
  /** Edits made by {@link isSystemActor} actors. */
  automatedEdits: number;
};
/** One day of the chart, split by {@link EditorKind}. */
export type DaySplit = {
  day: string;
  self: number;
  staff: number;
  automated: number;
  /** The day's busiest actor (labels the spike). */
  topActor: string | null;
};
/** Window-wide counts behind the tiles, chart, editor tags and field panels. */
export type EditActivityAnalytics = {
  kinds: Record<EditorKind, number>;
  /** Distinct scholars who edited their own profile. */
  selfEditors: number;
  /** Staff actor with the most edits. */
  topStaff: { actorCwid: string; edits: number } | null;
  /** Edits per automated actor, busiest first. */
  automatedByActor: { actorCwid: string; edits: number }[];
  perDay: DaySplit[];
  /** Per actor: their kind (majority) and distinct entities touched. */
  editors: Record<string, { kind: EditorKind; profiles: number }>;
  /** Most-edited fields by people (automated edits left out), keyed by
   *  {@link fieldId}: distinct entities + edits, busiest first. */
  fields: { key: string; label: string; profiles: number; edits: number }[];
  /** Fields that went empty -> filled: distinct scholars per field key. */
  gained: { key: string; label: string; profiles: number }[];
};
export type EditActivitySummary = {
  range: EditActivityRange;
  /** Days the chart spans: the range's days, or (all time) back to the first edit. */
  windowDays: number;
  /** When the summary was read (ISO) — anchors the chart's day axis. */
  generatedAt: string;
  totalEdits: number;
  editorStats: EditorStats;
  /** `${entityType}:${entityId}` -> display name, for centers and cores that
   *  resolve. Absent keys render the bare id. */
  entityNames: Record<string, string>;
  perDay: PerDay[];
  topEditors: TopEditor[];
  topEntities: TopEntity[];
  recent: RecentEdit[];
  /** Opaque cursor for the next-older feed page ({@link loadOlderEdits}), or
   *  null when `recent` already holds every edit in the window. */
  nextCursor: string | null;
  analytics: EditActivityAnalytics;
  /** PMID -> article title, for the highlight papers the feed shows. */
  publicationTitles: Record<string, string>;
  /** Names/titles for the CWIDs above. Absent keys render as the bare CWID —
   *  non-scholar admins and service accounts legitimately never resolve. */
  people: PeopleDirectory;
};

// Raw row shapes as MySQL/Prisma returns them: COUNT(*) is a bigint, DATE()/
// DATETIME come back as a Date (some drivers as a string), and the JSON columns
// as a string (queryRaw does not auto-parse) — all handled below.
type RawPerDay = { day: Date | string; edits: bigint | number };
type RawEditor = { actor_cwid: string; edits: bigint | number };
type RawEntity = {
  target_entity_type: string;
  target_entity_id: string;
  edits: bigint | number;
};
type RawEditorStats = {
  editors: bigint | number;
  automated_editors: bigint | number | null;
  automated_edits: bigint | number | string | null;
};
type RawRecent = {
  // BIGINT UNSIGNED: the driver may hand back a bigint; shaped to a string.
  id: string | number | bigint;
  ts: Date | string;
  actor_cwid: string;
  impersonated_cwid: string | null;
  action: string;
  target_entity_type: string;
  target_entity_id: string;
  /** Absent in rows from older callers/fixtures; treated as null. */
  request_id?: string | null;
  fields_changed: unknown;
  before_values: unknown;
  after_values: unknown;
};

/** A DATE column as YYYY-MM-DD, whether the driver hands back a Date or string. */
export function toDay(v: Date | string): string {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v).slice(0, 10);
}

/** A DATETIME as an ISO instant, whether the driver hands back a Date or string. */
function toIso(v: Date | string): string {
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? String(v) : d.toISOString();
}

/** Parse a JSON column that may arrive as a string or an already-parsed value. */
function asJson(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") {
    if (value.length === 0) return null;
    try {
      return JSON.parse(value);
    } catch {
      return null;
    }
  }
  return value;
}

/** Coerce a stored value to a display string: string as-is, else compact JSON; empty/null -> null. */
export function coerceValue(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "string") return v.length > 0 ? v : null;
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

/**
 * `fields_changed` (JSON array of keys) + the before/after JSON objects ->
 * one {@link FieldChange} per changed field, with the field key humanized and
 * each side coerced to a display string. Returns [] for non-field actions
 * (where `fields_changed` is absent/empty) — those fall back to `detail`.
 */
export function buildChanges(
  fieldsChanged: unknown,
  beforeVals: unknown,
  afterVals: unknown,
): FieldChange[] {
  const keys = asJson(fieldsChanged);
  if (!Array.isArray(keys)) return [];
  const rec = (o: unknown): Record<string, unknown> =>
    o !== null && typeof o === "object" ? (o as Record<string, unknown>) : {};
  const before = rec(asJson(beforeVals));
  const after = rec(asJson(afterVals));
  return keys
    .filter((k): k is string => typeof k === "string" && k.length > 0)
    .map((k) => ({
      key: k,
      field: humanizeField(k),
      before: coerceValue(before[k]),
      after: coerceValue(after[k]),
    }));
}

/** One raw audit row -> a {@link RecentEdit}. The id is stringified because a
 *  bigint does not survive `JSON.stringify` on the "Load older" API. */
function shapeRecent(r: RawRecent): RecentEdit {
  return {
    id: String(r.id),
    ts: toIso(r.ts),
    actorCwid: r.actor_cwid,
    impersonatedCwid: r.impersonated_cwid,
    action: r.action,
    entityType: r.target_entity_type,
    entityId: r.target_entity_id,
    requestId: r.request_id ?? null,
    changes: buildChanges(r.fields_changed, r.before_values, r.after_values),
    detail: detailForAction(r.action, asJson(r.before_values), asJson(r.after_values)),
  };
}

/**
 * Feed cursor: the (ts, id) of the OLDEST row already shown. The feed orders
 * `ts DESC, id DESC`, and `id` is the unique AUTO_INCREMENT key, so the pair is
 * a total order: the next page is exactly the rows strictly after it, with no
 * skips or repeats even when many rows share one millisecond. `ts` is
 * DATETIME(3), so the ISO instant round-trips exactly. Encoded as
 * `<iso>_<id>` (an ISO string contains no `_`).
 */
export type FeedCursor = { ts: Date; id: bigint };

export function encodeCursor(edit: Pick<RecentEdit, "ts" | "id">): string {
  return `${edit.ts}_${edit.id}`;
}

/** Parse {@link encodeCursor} output; null for anything malformed. */
export function decodeCursor(raw: string | null | undefined): FeedCursor | null {
  if (!raw || raw.length > 64) return null;
  const at = raw.lastIndexOf("_");
  if (at <= 0) return null;
  const tsPart = raw.slice(0, at);
  const idPart = raw.slice(at + 1);
  if (!/^\d{1,20}$/.test(idPart)) return null;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(tsPart)) return null;
  const ts = new Date(tsPart);
  if (Number.isNaN(ts.getTime())) return null;
  return { ts, id: BigInt(idPart) };
}

/**
 * Parse the `asOf` a "Load older" call carries: the summary's `generatedAt`,
 * so every page is cut off at the SAME window start as the KPIs, chart and day
 * counts it sits under (not a window recomputed from each request's own
 * time). Null for anything malformed. An `asOf` later than `now` is clamped to
 * `now`; an earlier one is honoured as-is.
 */
export function parseAsOf(raw: string | null | undefined, now: Date = new Date()): Date | null {
  if (!raw || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(raw)) return null;
  const asOf = new Date(raw);
  if (Number.isNaN(asOf.getTime())) return null;
  return asOf.getTime() > now.getTime() ? now : asOf;
}

/** One window row for {@link shapeAnalytics} (the feed columns, no id). */
type RawWindowRow = Omit<RawRecent, "id">;

/** The fields whose empty -> filled transition the "gained content" row counts. */
export const GAINED_FIELDS: ReadonlyArray<{ key: string; label: string }> = [
  { key: "overview", label: "Overview written" },
  { key: "orcid", label: "ORCID linked" },
  { key: "selectedHighlightPmids", label: "Highlight papers picked" },
  { key: "profileLinks", label: "Profile links added" },
  { key: "manualMentees", label: "Mentees listed" },
];

/** Audit keys that ride along in after_values but are not fields. */
const META_KEYS = new Set(["edited_via", "via_unit_type", "via_unit_code", "primary_title"]);

/** True for null, "", and JSON-encoded empties ("[]", "{}", "null"). */
export function isEmptyValue(v: unknown): boolean {
  if (v === null || v === undefined) return true;
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === "object") return Object.keys(v as object).length === 0;
  if (typeof v !== "string") return false;
  const t = v.trim();
  if (t === "" || t === "null") return true;
  if (t === "[]" || t === "{}") return true;
  return false;
}

/** Pure: window rows -> {@link EditActivityAnalytics}. */
export function shapeAnalytics(rows: readonly RawWindowRow[]): EditActivityAnalytics {
  const kinds: Record<EditorKind, number> = { self: 0, staff: 0, automated: 0 };
  const selfEditors = new Set<string>();
  const byActor = new Map<string, { edits: number; kinds: Record<EditorKind, number>; ents: Set<string> }>();
  const days = new Map<string, DaySplit & { actors: Map<string, number> }>();
  const fields = new Map<string, { ents: Set<string>; edits: number }>();
  const gained = new Map<string, Set<string>>(GAINED_FIELDS.map((f) => [f.key, new Set()]));

  for (const r of rows) {
    const e = {
      actorCwid: r.actor_cwid,
      impersonatedCwid: r.impersonated_cwid,
      entityType: r.target_entity_type,
      entityId: r.target_entity_id,
      requestId: r.request_id ?? null,
    };
    const ent = `${e.entityType}:${e.entityId}`;
    const kind = editorKind(e);
    // A bulk job's rows count under the job, not the person who ran it.
    const actor = effectiveActor(e);
    kinds[kind] += 1;
    if (kind === "self") selfEditors.add(actor);

    const a = byActor.get(actor) ?? { edits: 0, kinds: { self: 0, staff: 0, automated: 0 }, ents: new Set() };
    a.edits += 1;
    a.kinds[kind] += 1;
    a.ents.add(ent);
    byActor.set(actor, a);

    const dayKey = easternDayKey(toIso(r.ts));
    const d = days.get(dayKey) ?? { day: dayKey, self: 0, staff: 0, automated: 0, topActor: null, actors: new Map() };
    d[kind] += 1;
    d.actors.set(actor, (d.actors.get(actor) ?? 0) + 1);
    days.set(dayKey, d);

    const keys = asJson(r.fields_changed);
    if (!Array.isArray(keys)) continue;
    const before = asJson(r.before_values) as Record<string, unknown> | null;
    const after = asJson(r.after_values) as Record<string, unknown> | null;
    for (const k of keys) {
      if (typeof k !== "string" || !k || META_KEYS.has(k)) continue;
      if (kind !== "automated") {
        const id = fieldId(e.entityType, k);
        const f = fields.get(id) ?? { ents: new Set(), edits: 0 };
        f.edits += 1;
        f.ents.add(ent);
        fields.set(id, f);
      }
      const g = gained.get(k);
      if (g && e.entityType === "scholar" && isEmptyValue(before?.[k]) && !isEmptyValue(after?.[k])) {
        g.add(e.entityId);
      }
    }
  }

  const desc = <T extends { edits: number }>(xs: T[]) => xs.sort((x, y) => y.edits - x.edits);
  const actors = desc([...byActor].map(([actorCwid, a]) => ({ actorCwid, ...a })));
  const majority = (k: Record<EditorKind, number>): EditorKind =>
    (Object.keys(k) as EditorKind[]).reduce((best, x) => (k[x] > k[best] ? x : best), "staff");
  const staffTop = desc(
    actors
      .filter((a) => a.kinds.staff > 0)
      .map((a) => ({ actorCwid: a.actorCwid, edits: a.kinds.staff })),
  )[0];
  return {
    kinds,
    selfEditors: selfEditors.size,
    topStaff: staffTop ?? null,
    automatedByActor: actors
      .filter((a) => a.kinds.automated > 0)
      .map((a) => ({ actorCwid: a.actorCwid, edits: a.kinds.automated })),
    perDay: [...days.values()].map(({ actors: dayActors, ...d }) => {
      let top: string | null = null;
      let n = 0;
      for (const [cwid, c] of dayActors) if (c > n) [top, n] = [cwid, c];
      return { ...d, topActor: top };
    }),
    editors: Object.fromEntries(
      actors.map((a) => [a.actorCwid, { kind: majority(a.kinds), profiles: a.ents.size }]),
    ),
    fields: desc(
      [...fields].map(([key, f]) => ({ key, label: fieldIdLabel(key), profiles: f.ents.size, edits: f.edits })),
    ).slice(0, 10),
    gained: GAINED_FIELDS.map((f) => ({ ...f, profiles: gained.get(f.key)?.size ?? 0 })),
  };
}

/**
 * Pure row-shaper: raw query rows -> the view model. Split out from the DB call
 * so it is unit-testable without a database (mirrors queries.ts in cf-usage-rollup).
 */
export function shapeSummary(
  perDay: readonly RawPerDay[],
  editors: readonly RawEditor[],
  entities: readonly RawEntity[],
  recent: readonly RawRecent[],
  stats: readonly RawEditorStats[] = [],
  now: Date = new Date(),
): EditActivitySummary {
  const shapedPerDay = perDay.map((r) => ({ day: toDay(r.day), edits: Number(r.edits) }));
  const s = stats[0];
  const shapedRecent = recent.map(shapeRecent);
  const totalEdits = shapedPerDay.reduce((sum, r) => sum + r.edits, 0);
  const oldest = shapedRecent[shapedRecent.length - 1];
  return {
    // Filled in by loadEditActivitySummary — this shaper stays pure/DB-free.
    people: {},
    entityNames: {},
    analytics: shapeAnalytics([]),
    publicationTitles: {},
    range: "30d",
    windowDays: EDIT_ACTIVITY_WINDOW_DAYS,
    generatedAt: now.toISOString(),
    totalEdits,
    editorStats: {
      // No stats row (an empty window) ⇒ fall back to what the capped list saw.
      editors: s ? Number(s.editors) : editors.length,
      automatedEditors: s
        ? Number(s.automated_editors ?? 0)
        : editors.filter((e) => isSystemActor(e.actor_cwid)).length,
      automatedEdits: s
        ? Number(s.automated_edits ?? 0)
        : editors
            .filter((e) => isSystemActor(e.actor_cwid))
            .reduce((sum, e) => sum + Number(e.edits), 0),
    },
    perDay: shapedPerDay,
    topEditors: editors.map((r) => ({ actorCwid: r.actor_cwid, edits: Number(r.edits) })),
    topEntities: entities.map((r) => ({
      entityType: r.target_entity_type,
      entityId: r.target_entity_id,
      edits: Number(r.edits),
    })),
    recent: shapedRecent,
    // Older rows exist only when the first page filled AND the window holds more.
    nextCursor:
      oldest &&
      shapedRecent.length >= EDIT_ACTIVITY_RECENT_LIMIT &&
      totalEdits > shapedRecent.length
        ? encodeCursor(oldest)
        : null,
  };
}

/** The parts of a summary (or a "Load older" page) that name people/entities. */
type NamedRows = Pick<EditActivitySummary, "topEditors" | "topEntities" | "recent"> & {
  /** Extra CWIDs to name (the chart's per-day top actors, the top staff editor). */
  extraCwids?: readonly string[];
};

/**
 * Every CWID the summary refers to: editors (both tables), impersonated actors,
 * and scholar entity ids — `target_entity_id` IS a CWID when the entity type is
 * `scholar`, and a unit code otherwise, which is why the type is checked.
 */
export function collectCwids(summary: NamedRows): string[] {
  const cwids = new Set<string>();
  for (const e of summary.topEditors) cwids.add(e.actorCwid);
  for (const c of summary.extraCwids ?? []) cwids.add(c);
  for (const e of summary.topEntities) if (e.entityType === "scholar") cwids.add(e.entityId);
  for (const r of summary.recent) {
    cwids.add(r.actorCwid);
    if (r.impersonatedCwid) cwids.add(r.impersonatedCwid);
    if (r.entityType === "scholar") cwids.add(r.entityId);
  }
  cwids.delete("");
  return [...cwids];
}

/** One batched name/title read. Deleted scholars are NOT excluded — the audit
 *  log outlives the profile, and a name is better than a bare CWID either way. */
export async function resolvePeople(
  client: EditActivityClient,
  cwids: readonly string[],
): Promise<PeopleDirectory> {
  if (cwids.length === 0) return {};
  const rows = await client.scholar.findMany({
    where: { cwid: { in: [...cwids] } },
    select: { cwid: true, preferredName: true, primaryTitle: true },
  });
  return Object.fromEntries(
    rows.map((r) => [r.cwid, { name: r.preferredName, title: r.primaryTitle }]),
  );
}

/** Center + core names for the entities on the page (both tables are tiny;
 *  batched `in` reads). A client without those delegates resolves nothing. */
export async function resolveEntityNames(
  client: EditActivityClient,
  summary: NamedRows,
): Promise<Record<string, string>> {
  const ids = { center: new Set<string>(), core: new Set<string>() };
  const out: Record<string, string> = {};
  const add = (type: string, id: string) => {
    // The download has no record of its own: its id is only "export".
    if (type === "funding_match") out[`${type}:${id}`] = "Funding matches";
    if (type === "center" || type === "core") ids[type].add(id);
  };
  for (const e of summary.topEntities) add(e.entityType, e.entityId);
  for (const r of summary.recent) add(r.entityType, r.entityId);
  const [centers, cores] = await Promise.all([
    ids.center.size && client.center
      ? client.center.findMany({
          where: { code: { in: [...ids.center] } },
          select: { code: true, name: true },
        })
      : Promise.resolve([]),
    ids.core.size && client.core
      ? client.core.findMany({
          where: { id: { in: [...ids.core] } },
          select: { id: true, name: true },
        })
      : Promise.resolve([]),
  ]);
  for (const c of centers) out[`center:${c.code}`] = c.name;
  for (const c of cores) out[`core:${c.id}`] = c.name;
  return out;
}

/**
 * Load the fleet-wide edit-activity summary for `range` (default the trailing
 * {@link EDIT_ACTIVITY_WINDOW_DAYS} days). The aggregate reads run in parallel;
 * the cutoff is bound (no INTERVAL literal). Throws if the audit table is
 * unreadable — the caller renders an "unavailable" notice rather than 500ing.
 */
export async function loadEditActivitySummary(
  client: EditActivityClient,
  now: Date = new Date(),
  directory?: DirectoryLookup,
  range: EditActivityRange = "30d",
  scopeFilter?: EditActivityScopeFilter,
): Promise<EditActivitySummary> {
  const cutoff = rangeCutoff(range, now);
  // The viewer's scope predicate, or a bound 1 (always true) for the
  // site-wide view. ANDed into every read below.
  // Program roster rows (trainee and mentor CWIDs, some of them minors) are
  // never shown here: an Activity grant does not open the roster. A literal in
  // each read, not a shared `Prisma.sql`, because the client bundle imports
  // this module.
  const inScope = scopeFilter ?? 1;

  // Day buckets in WCM-local (Eastern) time, so they agree with the Eastern
  // timestamps the feed renders. A bound numeric offset needs no MySQL tz tables.
  const offset = easternOffset(now);

  const [perDay, editors, entities, recent, stats, windowRows] = await Promise.all([
    client.$queryRaw<RawPerDay[]>`
      SELECT DATE(CONVERT_TZ(ts, '+00:00', ${offset})) AS day, COUNT(*) AS edits
        FROM scholars_audit.manual_edit_audit
       WHERE ts >= ${cutoff} AND (${inScope}) AND target_entity_type NOT IN ('roster_program', 'roster_entry')
       GROUP BY day
       ORDER BY day DESC`,
    // Grouped by the EFFECTIVE actor (`effectiveActor`): a bulk job's rows
    // ('bulk-%' request_id) count under 'system-bulk-confirm'
    // (BULK_CONFIRM_ACTOR), not the person who ran it. The literals must track
    // those constants (pinned by a unit test).
    client.$queryRaw<RawEditor[]>`
      SELECT CASE WHEN request_id LIKE 'bulk-%' THEN 'system-bulk-confirm' ELSE actor_cwid END
               AS actor_cwid,
             COUNT(*) AS edits
        FROM scholars_audit.manual_edit_audit
       WHERE ts >= ${cutoff} AND (${inScope}) AND target_entity_type NOT IN ('roster_program', 'roster_entry')
       GROUP BY CASE WHEN request_id LIKE 'bulk-%' THEN 'system-bulk-confirm' ELSE actor_cwid END
       ORDER BY edits DESC
       LIMIT 20`,
    client.$queryRaw<RawEntity[]>`
      SELECT target_entity_type, target_entity_id, COUNT(*) AS edits
        FROM scholars_audit.manual_edit_audit
       WHERE ts >= ${cutoff} AND (${inScope}) AND target_entity_type NOT IN ('roster_program', 'roster_entry')
       GROUP BY target_entity_type, target_entity_id
       ORDER BY edits DESC
       LIMIT 20`,
    client.$queryRaw<RawRecent[]>`
      SELECT id, ts, actor_cwid, impersonated_cwid, action,
             target_entity_type, target_entity_id, request_id,
             fields_changed, before_values, after_values
        FROM scholars_audit.manual_edit_audit
       WHERE ts >= ${cutoff} AND (${inScope}) AND target_entity_type NOT IN ('roster_program', 'roster_entry')
       ORDER BY ts DESC, id DESC
       LIMIT 100`,
    // Same effective-actor rule as the top-editors read: a bulk job counts as
    // ONE automated editor ('system-bulk-confirm') and its rows as automated
    // edits, never as the person who ran it.
    client.$queryRaw<RawEditorStats[]>`
      SELECT COUNT(DISTINCT CASE WHEN request_id LIKE 'bulk-%' THEN 'system-bulk-confirm'
                                 ELSE actor_cwid END) AS editors,
             COUNT(DISTINCT CASE WHEN request_id LIKE 'bulk-%' THEN 'system-bulk-confirm'
                                 WHEN actor_cwid LIKE 'system-%' THEN actor_cwid END)
               AS automated_editors,
             CAST(COALESCE(SUM(CASE WHEN request_id LIKE 'bulk-%' OR actor_cwid LIKE 'system-%'
                                    THEN 1 ELSE 0 END), 0)
               AS SIGNED) AS automated_edits
        FROM scholars_audit.manual_edit_audit
       WHERE ts >= ${cutoff} AND (${inScope}) AND target_entity_type NOT IN ('roster_program', 'roster_entry')`,
    // Every window row, folded in JS. The value blobs are NOT read: only the
    // first few characters of the five "gained content" fields, rebuilt as tiny
    // JSON objects, which is all the empty -> filled test needs. That keeps an
    // all-time read small (a few hundred bytes a row).
    // ponytail: no index on ts, so this (and every window query) scans the
    // table; trivial at ~1.5k rows/month. Add `KEY idx_ts (ts)` past ~1M rows.
    // The cap stops a runaway ETL from ballooning the read; past it the
    // analytics undercount.
    client.$queryRaw<RawWindowRow[]>`
      SELECT ts, actor_cwid, impersonated_cwid, action,
             target_entity_type, target_entity_id, request_id, fields_changed,
             IF(JSON_VALID(before_values), JSON_OBJECT(
               'overview', LEFT(JSON_UNQUOTE(JSON_EXTRACT(before_values, '$.overview')), 8),
               'orcid', LEFT(JSON_UNQUOTE(JSON_EXTRACT(before_values, '$.orcid')), 8),
               'selectedHighlightPmids', LEFT(JSON_UNQUOTE(JSON_EXTRACT(before_values, '$.selectedHighlightPmids')), 8),
               'profileLinks', LEFT(JSON_UNQUOTE(JSON_EXTRACT(before_values, '$.profileLinks')), 8),
               'manualMentees', LEFT(JSON_UNQUOTE(JSON_EXTRACT(before_values, '$.manualMentees')), 8)
             ), NULL) AS before_values,
             IF(JSON_VALID(after_values), JSON_OBJECT(
               'overview', LEFT(JSON_UNQUOTE(JSON_EXTRACT(after_values, '$.overview')), 8),
               'orcid', LEFT(JSON_UNQUOTE(JSON_EXTRACT(after_values, '$.orcid')), 8),
               'selectedHighlightPmids', LEFT(JSON_UNQUOTE(JSON_EXTRACT(after_values, '$.selectedHighlightPmids')), 8),
               'profileLinks', LEFT(JSON_UNQUOTE(JSON_EXTRACT(after_values, '$.profileLinks')), 8),
               'manualMentees', LEFT(JSON_UNQUOTE(JSON_EXTRACT(after_values, '$.manualMentees')), 8)
             ), NULL) AS after_values
        FROM scholars_audit.manual_edit_audit
       WHERE ts >= ${cutoff} AND (${inScope}) AND target_entity_type NOT IN ('roster_program', 'roster_entry')
       LIMIT 500000`,
  ]);

  const summary = shapeSummary(perDay, editors, entities, recent, stats, now);
  summary.analytics = shapeAnalytics(windowRows);
  summary.range = range;
  const days = EDIT_ACTIVITY_RANGES[range].days;
  if (days !== null) summary.windowDays = days;
  else {
    // All time: from the first recorded day through today.
    const first = summary.analytics.perDay.reduce<string | null>((m, d) => (!m || d.day < m ? d.day : m), null);
    const today = easternDayKey(now.toISOString());
    summary.windowDays = first
      ? Math.round((Date.parse(`${today}T12:00:00Z`) - Date.parse(`${first}T12:00:00Z`)) / 86_400_000) + 1
      : EDIT_ACTIVITY_WINDOW_DAYS;
  }
  const named = await resolveNames(client, {
    ...summary,
    extraCwids: [
      ...summary.analytics.perDay.flatMap((d) => (d.topActor ? [d.topActor] : [])),
      ...(summary.analytics.topStaff ? [summary.analytics.topStaff.actorCwid] : []),
    ],
  }, directory);
  summary.entityNames = named.entityNames;
  summary.people = named.people;
  summary.publicationTitles = named.publicationTitles;
  return summary;
}

/** One "Load older" page of the feed: the rows plus the names they need. */
export type EditActivityPage = {
  recent: RecentEdit[];
  /** Cursor for the page after this one, or null at the window's start. */
  nextCursor: string | null;
  people: PeopleDirectory;
  entityNames: Record<string, string>;
  publicationTitles: Record<string, string>;
};

/**
 * The next {@link EDIT_ACTIVITY_RECENT_LIMIT} edits strictly OLDER than
 * `cursor` (same `ts DESC, id DESC` order as the summary's first page), still
 * bounded to the trailing {@link EDIT_ACTIVITY_WINDOW_DAYS} days so the feed
 * never outruns the KPIs, chart and "N edits that day" counts it sits under.
 * `asOf` is the summary's `generatedAt` ({@link parseAsOf}), so the window
 * start is the one the page was rendered with, not one recomputed per request.
 * Reads one look-ahead row to know whether another page exists. Throws if the
 * audit table is unreadable (the route answers 500); name lookups fail soft.
 */
export async function loadOlderEdits(
  client: EditActivityClient,
  cursor: FeedCursor,
  asOf: Date = new Date(),
  directory?: DirectoryLookup,
  range: EditActivityRange = "30d",
  scopeFilter?: EditActivityScopeFilter,
): Promise<EditActivityPage> {
  const cutoff = rangeCutoff(range, asOf);
  // LIMIT 101 = EDIT_ACTIVITY_RECENT_LIMIT + 1 look-ahead row (a literal, like
  // the first page's LIMIT 100: a bound LIMIT is driver-fragile).
  const rows = await client.$queryRaw<RawRecent[]>`
    SELECT id, ts, actor_cwid, impersonated_cwid, action,
           target_entity_type, target_entity_id, request_id,
           fields_changed, before_values, after_values
      FROM scholars_audit.manual_edit_audit
     WHERE ts >= ${cutoff} AND (${scopeFilter ?? 1}) AND target_entity_type NOT IN ('roster_program', 'roster_entry')
       AND (ts < ${cursor.ts} OR (ts = ${cursor.ts} AND id < ${cursor.id}))
     ORDER BY ts DESC, id DESC
     LIMIT 101`;
  const more = rows.length > EDIT_ACTIVITY_RECENT_LIMIT;
  const recent = rows.slice(0, EDIT_ACTIVITY_RECENT_LIMIT).map(shapeRecent);
  const oldest = recent[recent.length - 1];
  const { people, entityNames, publicationTitles } = await resolveNames(client, {
    topEditors: [],
    topEntities: [],
    recent,
  }, directory);
  return {
    recent,
    nextCursor: more && oldest ? encodeCursor(oldest) : null,
    people,
    entityNames,
    publicationTitles,
  };
}

/** Center/core names + people for `rows`. Both lookups are decoration and fail
 *  SOFT (logged, empty) — see the comment on the people read below. */
async function resolveNames(
  client: EditActivityClient,
  rows: NamedRows,
  directory?: DirectoryLookup,
): Promise<{
  people: PeopleDirectory;
  entityNames: Record<string, string>;
  publicationTitles: Record<string, string>;
}> {
  let entityNames: Record<string, string> = {};
  let people: PeopleDirectory = {};
  let publicationTitles: Record<string, string> = {};
  // Article titles for highlight-paper changes; decoration, fail-soft.
  const pmids = collectPmids(rows.recent);
  if (pmids.length > 0 && client.publication) {
    try {
      const pubs = await client.publication.findMany({
        where: { pmid: { in: pmids } },
        select: { pmid: true, title: true },
      });
      publicationTitles = Object.fromEntries(pubs.map((p) => [p.pmid, p.title]));
    } catch (err) {
      console.error(
        JSON.stringify({
          event: "edit_activity_pub_title_resolve_failed",
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    }
  }
  // Center / core display names, same fail-soft rule as the people below.
  try {
    entityNames = await resolveEntityNames(client, rows);
  } catch (err) {
    console.error(
      JSON.stringify({
        event: "edit_activity_entity_resolve_failed",
        error: err instanceof Error ? err.message : String(err),
      }),
    );
  }
  // Names are decoration; the audit rows are the page. A throw from THIS read
  // would surface as the "activity unavailable" notice — a cosmetic lookup must
  // never be able to take down a working page — so it is logged and swallowed,
  // leaving every person rendered as a bare CWID.
  const cwids = collectCwids(rows);
  try {
    people = await resolvePeople(client, cwids);
  } catch (err) {
    console.error(
      JSON.stringify({
        event: "edit_activity_name_resolve_failed",
        error: err instanceof Error ? err.message : String(err),
      }),
    );
  }
  // Staff editors usually have no Scholar row: name them from the Enterprise
  // Directory (cached, time-boxed, never throws). Automated actors are skipped.
  const unnamed = cwids.filter((c) => !people[c] && !isSystemActor(c));
  if (directory && unnamed.length > 0) {
    const ed = await directory(unnamed);
    for (const c of unnamed) {
      const p = ed.get(c.toLowerCase());
      if (p) people[c] = p;
    }
  }
  return { people, entityNames, publicationTitles };
}

/** Every PMID in a highlight-papers change (both sides), capped. */
export function collectPmids(recent: readonly RecentEdit[]): string[] {
  const out = new Set<string>();
  for (const r of recent)
    for (const c of r.changes) {
      if (c.key !== "selectedHighlightPmids") continue;
      for (const v of [c.before, c.after]) {
        const arr = asJson(v);
        if (Array.isArray(arr)) for (const p of arr) if (/^\d{1,12}$/.test(String(p))) out.add(String(p));
      }
    }
  return [...out].slice(0, 500);
}

/** One CSV row of the export (`GET /api/edit/activity/export`). */
type RawExportRow = Omit<RawRecent, "before_values" | "after_values">;

/** The export's hard ceiling; the CSV says so when it is reached. */
export const EDIT_ACTIVITY_EXPORT_LIMIT = 200_000;

/**
 * Every edit in `range` (as of `asOf`) as CSV: who, what kind of editor,
 * which action on which entity, which fields. Values are NOT exported (the
 * overview text etc. stays in the audit log). Names resolve like the page's.
 */
export async function loadEditActivityCsv(
  client: EditActivityClient,
  range: EditActivityRange,
  asOf: Date,
  directory?: DirectoryLookup,
  scopeFilter?: EditActivityScopeFilter,
): Promise<string> {
  const cutoff = rangeCutoff(range, asOf);
  const rows = await client.$queryRaw<RawExportRow[]>`
    SELECT id, ts, actor_cwid, impersonated_cwid, action,
           target_entity_type, target_entity_id, request_id, fields_changed
      FROM scholars_audit.manual_edit_audit
     WHERE ts >= ${cutoff} AND ts <= ${asOf} AND (${scopeFilter ?? 1}) AND target_entity_type NOT IN ('roster_program', 'roster_entry')
     ORDER BY ts DESC, id DESC
     LIMIT 200000`;
  const edits = rows.map((r) => shapeRecent({ ...r, before_values: null, after_values: null }));
  const { people, entityNames } = await resolveNames(client, { topEditors: [], topEntities: [], recent: edits }, directory);
  const name = (cwid: string) => (isSystemActor(cwid) ? cwid : (people[cwid]?.name ?? cwid));
  const entity = (t: string, id: string) =>
    t === "scholar" ? (people[id]?.name ?? id) : (entityNames[`${t}:${id}`] ?? id);
  const cell = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const header = [
    "time", "editor_cwid", "editor_name", "editor_kind", "viewing_as_cwid",
    "action", "entity_type", "entity_id", "entity_name", "fields",
  ];
  const lines = edits.map((e) =>
    [
      e.ts,
      e.actorCwid,
      name(e.actorCwid),
      AUDIT_ACTIONS.has(e.action) ? "audit" : editorKind(e),
      e.impersonatedCwid ?? "",
      e.action,
      e.entityType,
      e.entityId,
      entity(e.entityType, e.entityId),
      e.changes.map((c) => c.field).join("; "),
    ]
      .map(cell)
      .join(","),
  );
  if (rows.length >= EDIT_ACTIVITY_EXPORT_LIMIT) lines.push(`# truncated at ${EDIT_ACTIVITY_EXPORT_LIMIT} rows`);
  return [header.join(","), ...lines].join("\r\n");
}
