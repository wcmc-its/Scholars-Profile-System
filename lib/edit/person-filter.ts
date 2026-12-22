/**
 * The ONE home of the "which scholars does this selection pick" rule — the
 * person-type + org-unit filter the Profiles / COI rosters (`lib/api/data-quality.ts`,
 * Prisma) and report 8 (`lib/edit/article-count-report.ts`, raw SQL) share.
 *
 * URL vocabulary (`PERSON_FILTER_PARAMS`): repeated `type` (raw roleCategory)
 * and repeated `unit` (`dept:CODE` / `div:CODE` / `center:CODE` / `inst:CODE`).
 * A selection is: role_category IN types AND (any selected dept / division /
 * center matches, OR'd together) AND (any selected institution matches) AND
 * (when a pasted CWID list is applied) cwid IN the list. Institution narrows,
 * like a separate facet; it never widens the unit group.
 * dept / institution are scholar columns; a division is its scholar column PLUS
 * its hand-added members (`division_membership`, counted when the division's
 * `source = 'manual'` — the same union `loadDivisionMemberCwids` gives a
 * division's own page and report 3); a center is its CURRENT members
 * (`isCurrentCenterMembership` / `currentCenterMembershipSql`).
 *
 * The CWID list (`list`, report 8) is stored (`report_cwid_list`) and resolved
 * by the caller; the builders take the resolved CWIDs (`listCwids`: undefined /
 * null = no list, [] = a list that matches nobody → match nothing).
 *
 * ONE rule for undecodable units, every consumer: a unit filter is present iff
 * any `unit` value was given (`unitValues`, raw) — both builders key on that and
 * decode it themselves. Values given but none decode → match NOTHING, never
 * everyone (a mangled link must not widen to the whole institution).
 *
 * `UNIT_KINDS` is the single kind → column table both builders iterate, so a
 * kind cannot be added to one side only (`tests/unit/person-filter-parity.test.ts`).
 *
 * Server-safe and client-free: no `@/lib/db`, no prisma client at module scope
 * (a caller that needs a query passes its client). The `Prisma` value import is
 * the generated namespace (`Prisma.sql`), not a client — still, import this
 * module from a `"use client"` file type-only.
 */
import type { DataQualityFacets } from "@/lib/api/data-quality";
import type { EditRosterUnitFilter } from "@/lib/api/edit-roster";
import { Prisma, type PrismaClient } from "@/lib/generated/prisma/client";
import { COLLEGE_CODES, collegeCodesFor, NO_COLLEGE, OTHER_CORNELL_UNITS } from "@/lib/institutions";
import { INVITED_ROLE_KEY } from "@/lib/org-unit-roles";

/** Reserved URL param names. A report must not reuse them for anything else. */
export const PERSON_FILTER_PARAMS = { type: "type", unit: "unit", list: "list" } as const;

/** A stored CWID list's id (`report_cwid_list.id`) as the URL carries it. */
export const CWID_LIST_ID_PATTERN = /^[A-Za-z0-9_-]{6,32}$/;

export type UnitKind = EditRosterUnitFilter["kind"];

/** The person-type column on each side. */
export const PERSON_TYPE_COLUMN = { sql: "role_category", prisma: "roleCategory" } as const;

/**
 * Unit kind → URL prefix + scholar column (SQL / Prisma). `center` has no
 * scholar column: it resolves through `center_membership`. `roster`: the kind
 * ALSO matches its hand-added members (`division_membership` of a
 * `source = 'manual'` division). Order is the OR order both builders emit.
 */
export const UNIT_KINDS = {
  department: { prefix: "dept", sql: "dept_code", prisma: "deptCode", roster: false },
  division: { prefix: "div", sql: "div_code", prisma: "divCode", roster: true },
  institution: { prefix: "inst", sql: "primary_org_code", prisma: "primaryOrgCode", roster: false },
  center: { prefix: "center", sql: null, prisma: null, roster: false },
  // A Cornell college: JCB also matches Dyson and the Hotel School, `OTHER` the
  // codes that are not colleges, and `NONE` Cornell Ithaca people with no college
  // (`collegeCodesFor`).
  college: { prefix: "college", sql: "college_code", prisma: "collegeCode", roster: false },
} as const satisfies Record<
  UnitKind,
  { prefix: string; sql: string | null; prisma: keyof Prisma.ScholarWhereInput | null; roster: boolean }
>;

/** `division.source` value whose `division_membership` rows count as members
 *  (`loadDivisionMemberCwids`, `lib/api/divisions.ts`). */
export const MANUAL_DIVISION_SOURCE = "manual";

const KIND_ORDER = Object.keys(UNIT_KINDS) as UnitKind[];
/** The kinds that OR together (one "unit" facet). Institution is its own
 *  facet, AND'd with them: "Anesthesiology + Weill Cornell Medicine" is
 *  Anesthesiology people at WCM, never everyone at WCM. */
const OR_KINDS = KIND_ORDER.filter((k) => k !== "institution");

/** Decode a unit-filter value (`dept:CODE` / `div:CODE` / `center:CODE` / `inst:CODE`). */
export function parseUnitValue(v: string): EditRosterUnitFilter | null {
  const sep = v.indexOf(":");
  if (sep < 0) return null;
  const prefix = v.slice(0, sep);
  const code = v.slice(sep + 1);
  if (!code) return null;
  const kind = KIND_ORDER.find((k) => UNIT_KINDS[k].prefix === prefix);
  return kind ? { kind, code } : null;
}

export type PersonFilter = {
  /** Raw roleCategory values. */
  types: string[];
  /** The raw encoded `unit` values, trimmed, non-empty — for hrefs / UI seeding. */
  unitValues: string[];
  /** The decodable subset of `unitValues`. */
  units: EditRosterUnitFilter[];
  /** A stored CWID list's id (`list`), or null. A malformed id is kept (the
   *  caller's resolver finds no list → match nothing, never everyone). */
  listId: string | null;
};

/** The builders' input: the selection plus the resolved CWID list. */
export type PersonFilterInput = Pick<PersonFilter, "types" | "unitValues"> & {
  /** The applied CWID list's CWIDs; undefined / null = no list. */
  listCwids?: readonly string[] | null;
};

/** The decodable subset of raw `unit` values, in order. */
export function decodeUnitValues(values: readonly string[]): EditRosterUnitFilter[] {
  return values.map(parseUnitValue).filter((u): u is EditRosterUnitFilter => u !== null);
}

/** Parse `type` / `unit` from a `URLSearchParams` OR a Next searchParams object. */
export function parsePersonFilter(
  source: URLSearchParams | Record<string, string | string[] | undefined>,
): PersonFilter {
  const valuesOf = (key: string): string[] => {
    if (source instanceof URLSearchParams) return source.getAll(key);
    const raw = source[key];
    return Array.isArray(raw) ? raw : raw !== undefined ? [raw] : [];
  };
  const clean = (key: string) =>
    valuesOf(key)
      .map((v) => v.trim())
      .filter(Boolean);
  const unitValues = clean(PERSON_FILTER_PARAMS.unit);
  return {
    types: clean(PERSON_FILTER_PARAMS.type),
    unitValues,
    units: decodeUnitValues(unitValues),
    listId: clean(PERSON_FILTER_PARAMS.list)[0] ?? null,
  };
}

// ---------------------------------------------------------------------------
// The reports' person type default. `parsePersonFilter` reads the URL as it
// is (no `type` = every type): the rosters, report 9 and report 11 keep
// that. A report that opens on full-time faculty (reports 8, 15, 16, 24, 25,
// 26, 27, 28) reads `type` through `reportPersonTypes` and writes it with
// `appendPersonTypes`, so one URL means one population on every one of them.
// The exception is a selection of centers alone: a center's population is its
// members, of any person type (`defaultPersonTypes`).
// ---------------------------------------------------------------------------

/** `type=any`: every person type. A report's canonical query string carries
 *  it whenever no type is picked, since a URL with no `type` gets
 *  `defaultPersonTypes`. */
export const PERSON_TYPE_ANY = "any";
/** The value of the hidden `type` input a report's filter form sends beside
 *  its Person type boxes: empty, so `parsePersonFilter` drops it, but the key
 *  says the group was submitted (every box unticked = every type). */
export const PERSON_TYPE_SENT = "";
/** A report's person type when the URL names none: full-time faculty, on
 *  every report (2026-12-01). */
export const DEFAULT_PERSON_TYPES: readonly string[] = ["full_time_faculty"];

type PersonFilterSource = URLSearchParams | Record<string, string | string[] | undefined>;

/** A report's person types when the URL names none, for a unit selection
 *  (raw `unit` values): every type ([]) when the selection is centers alone,
 *  else `DEFAULT_PERSON_TYPES` (no unit, a department, a division, a mix). */
export function defaultPersonTypes(unitValues: readonly string[]): string[] {
  return unitValues.length > 0 && unitValues.every((u) => parseUnitValue(u)?.kind === "center")
    ? []
    : [...DEFAULT_PERSON_TYPES];
}

/** A report's person types: no `type` in the URL = `defaultPersonTypes` of
 *  its units; `type=any`, or a `type` key with no value (`PERSON_TYPE_SENT`)
 *  = every type ([]); otherwise the types named. `unitValues`: the report's
 *  own unit selection, where it differs from the URL's `unit` values (reports
 *  26 and 27 hold institutions apart). */
export function reportPersonTypes(
  source: PersonFilterSource,
  unitValues: readonly string[] = parsePersonFilter(source).unitValues,
): string[] {
  const given = parsePersonFilter(source).types;
  if (given.includes(PERSON_TYPE_ANY)) return [];
  if (given.length > 0) return given;
  const sent =
    source instanceof URLSearchParams
      ? source.has(PERSON_FILTER_PARAMS.type)
      : source[PERSON_FILTER_PARAMS.type] !== undefined;
  return sent ? [] : defaultPersonTypes(unitValues);
}

/** `parsePersonFilter` with a report's person type default (`reportPersonTypes`). */
export function parseReportPersonFilter(source: PersonFilterSource): PersonFilter {
  return { ...parsePersonFilter(source), types: reportPersonTypes(source) };
}

/** Write a report's person types: every type ([]) is `type=any`, never no
 *  `type`, so a link, a pager or a download keeps the population the page shows. */
export function appendPersonTypes(q: URLSearchParams, types: readonly string[]): void {
  if (types.length === 0) q.set(PERSON_FILTER_PARAMS.type, PERSON_TYPE_ANY);
  for (const t of types) q.append(PERSON_FILTER_PARAMS.type, t);
}

/** The selection is what a URL with these units and no `type` gets
 *  (`defaultPersonTypes`): the one answer to "is this the default". */
export function isDefaultPersonTypes(types: readonly string[], unitValues: readonly string[]): boolean {
  const d = defaultPersonTypes(unitValues);
  return types.length === d.length && d.every((t) => types.includes(t));
}

/** The manual-roster members of the selected divisions — what the Prisma
 *  builder (`personFilterWhere`) needs to match `div:` like `personFilterSql`
 *  does. [] when no division is selected (no query). */
export async function loadSelectedDivisionRosterCwids(
  client: Pick<PrismaClient, "division" | "divisionMembership">,
  unitValues: readonly string[],
): Promise<string[]> {
  const codes = unitCodes(decodeUnitValues(unitValues), "division");
  if (codes.length === 0) return [];
  const manual = await client.division.findMany({
    where: { code: { in: codes }, source: MANUAL_DIVISION_SOURCE },
    select: { code: true },
  });
  if (manual.length === 0) return [];
  const rows = await client.divisionMembership.findMany({
    where: { divisionCode: { in: manual.map((d) => d.code) } },
    select: { cwid: true },
  });
  return [...new Set(rows.map((r) => r.cwid))];
}

/** Codes of one kind, in selection order. */
export function unitCodes(units: readonly EditRosterUnitFilter[], kind: UnitKind): string[] {
  return units.filter((u) => u.kind === kind).map((u) => u.code);
}

/** `unit` value → display label (department / division / center name,
 *  institution display name) from the facet options — for criteria text. */
export function unitLabels(facets: DataQualityFacets): Map<string, string> {
  const opts = [
    ...facets.departments.flatMap((d) => [d, ...d.divisions]),
    ...facets.centers,
    ...facets.institutions,
    ...(facets.colleges ?? []),
  ];
  return new Map(opts.map((o) => [o.value, o.label]));
}

/**
 * The who-filter rows of an export's criteria block — report 8's Criteria sheet
 * and the ORCID CSV header state the selection the same way. Pure (labels are
 * passed in). An unknown unit value prints raw. "All" when unset.
 */
export function personFilterCriteria(
  f: { types: readonly string[]; unitValues: readonly string[] },
  labels: ReadonlyMap<string, string>,
  roleLabel: (roleCategory: string) => string,
): [string, string][] {
  const list = (xs: string[]) => (xs.length > 0 ? xs.join("; ") : "All");
  const units = f.unitValues.map((u) => labels.get(u) ?? u);
  return [
    ["Person type", list(f.types.map(roleLabel))],
    ["Department / division / center / institution", units.length > 1 ? `Any of: ${list(units)}` : list(units)],
  ];
}

// ---------------------------------------------------------------------------
// "Current center membership" — the ONE date rule: UTC today; start null or
// <= today; end null or >= today (pending / expired excluded). An `invited`
// row is never current (same rule as `isCenterMembershipActive`).
// ---------------------------------------------------------------------------

/** UTC calendar date `YYYY-MM-DD` — not the DB session's CURDATE(). */
export function utcToday(): string {
  return new Date().toISOString().slice(0, 10);
}

/** In-app form (the Prisma path reads rows, then filters). */
export function isCurrentCenterMembership(
  row: { startDate: Date | null; endDate: Date | null; membershipRoleKey: string | null },
  today: string,
): boolean {
  if (row.membershipRoleKey === INVITED_ROLE_KEY) return false;
  const start = row.startDate ? row.startDate.toISOString().slice(0, 10) : null;
  const end = row.endDate ? row.endDate.toISOString().slice(0, 10) : null;
  if (start && start > today) return false; // pending
  if (end && end < today) return false; // expired
  return true;
}

/** SQL form: the date-active clause on a `center_membership` alias. */
export function currentCenterMembershipSql(alias: string, today: string): Prisma.Sql {
  const a = Prisma.raw(alias);
  return Prisma.sql`(${a}.start_date IS NULL OR ${a}.start_date <= ${today})
           AND (${a}.end_date IS NULL OR ${a}.end_date >= ${today})
           AND (${a}.membership_role_key IS NULL OR ${a}.membership_role_key <> ${Prisma.raw(`'${INVITED_ROLE_KEY}'`)})`;
}

// ---------------------------------------------------------------------------
// Builders. Both take the RAW `unitValues` and decode them (module doc: one
// undecodable-unit rule). Units given but none decode, or decoded but nothing
// resolves (e.g. an empty center) → match nothing, on both sides.
// ---------------------------------------------------------------------------

/** `AND role_category IN (…) AND (unit OR group) AND cwid IN (list)` for a raw-SQL
 *  report. Undecodable-only units, or an empty list, match nothing (`AND 1 = 0`).
 *  `aliases.scholar` is the `scholar` table alias. */
export function personFilterSql(
  f: PersonFilterInput,
  aliases: { scholar: string; centerMembership?: string },
  today: string = utcToday(),
): Prisma.Sql {
  const s = aliases.scholar;
  const col = (c: string) => Prisma.raw(`${s}.${c}`);
  const parts: Prisma.Sql[] = [];
  if (f.types.length > 0) {
    parts.push(Prisma.sql`AND ${col(PERSON_TYPE_COLUMN.sql)} IN (${Prisma.join(f.types)})`);
  }
  if (f.unitValues.length > 0) {
    const units = decodeUnitValues(f.unitValues);
    const ors: Prisma.Sql[] = [];
    for (const kind of OR_KINDS) {
      const codes = unitCodes(units, kind);
      if (codes.length === 0) continue;
      const column = UNIT_KINDS[kind].sql;
      if (kind === "college") {
        const folded = collegeCodesFor(codes);
        if (folded.length > 0) ors.push(Prisma.sql`${col(column!)} IN (${Prisma.join(folded)})`);
        if (codes.includes(OTHER_CORNELL_UNITS)) {
          // NOT IN never matches a NULL, so people with no college stay out.
          ors.push(
            Prisma.sql`(${col("campus")} = 'ithaca' AND ${col(column!)} NOT IN (${Prisma.join([...COLLEGE_CODES])}))`,
          );
        }
        if (codes.includes(NO_COLLEGE)) {
          ors.push(Prisma.sql`(${col("campus")} = 'ithaca' AND ${col(column!)} IS NULL)`);
        }
      } else if (column && UNIT_KINDS[kind].roster) {
        // The column OR the hand-added roster of a manual division.
        ors.push(Prisma.sql`(${col(column)} IN (${Prisma.join(codes)}) OR ${col("cwid")} IN (SELECT pf_dm.cwid FROM division_membership pf_dm
         JOIN division pf_d ON pf_d.code = pf_dm.division_code
         WHERE pf_dm.division_code IN (${Prisma.join(codes)})
           AND pf_d.source = ${Prisma.raw(`'${MANUAL_DIVISION_SOURCE}'`)}))`);
      } else if (column) {
        ors.push(Prisma.sql`${col(column)} IN (${Prisma.join(codes)})`);
      } else {
        const cm = aliases.centerMembership ?? "cm";
        ors.push(Prisma.sql`${col("cwid")} IN (SELECT ${Prisma.raw(cm)}.cwid FROM center_membership ${Prisma.raw(cm)}
         WHERE ${Prisma.raw(cm)}.center_code IN (${Prisma.join(codes)})
           AND ${currentCenterMembershipSql(cm, today)})`);
      }
    }
    const insts = unitCodes(units, "institution");
    if (ors.length > 0) parts.push(Prisma.sql`AND (${Prisma.join(ors, " OR ")})`);
    if (insts.length > 0) {
      parts.push(Prisma.sql`AND (${col(UNIT_KINDS.institution.sql)} IN (${Prisma.join(insts)}))`);
    }
    if (ors.length === 0 && insts.length === 0) parts.push(Prisma.sql`AND 1 = 0`);
  }
  if (f.listCwids) {
    parts.push(
      f.listCwids.length > 0 ? Prisma.sql`AND ${col("cwid")} IN (${Prisma.join([...f.listCwids])})` : Prisma.sql`AND 1 = 0`,
    );
  }
  return parts.length > 0 ? Prisma.join(parts, " ") : Prisma.empty;
}

/**
 * Prisma form for the rosters. `centerMemberCwids` = the current members of
 * the selected centers (resolved by the caller with `isCurrentCenterMembership`);
 * `divisionRosterCwids` = the hand-added members of the selected divisions
 * (`loadSelectedDivisionRosterCwids`).
 * Returns the roleCategory filter (undefined = none; the caller owns the
 * include-hidden fallback), the unit OR clause (undefined = no `unit` given;
 * `{ cwid: { in: [] } }` = match nothing) and the CWID-list clause (undefined =
 * no list).
 */
export function personFilterWhere(
  f: PersonFilterInput,
  centerMemberCwids: readonly string[],
  divisionRosterCwids: readonly string[] = [],
): { roleCategory?: { in: string[] }; unit?: Prisma.ScholarWhereInput; list?: Prisma.ScholarWhereInput } {
  const out: { roleCategory?: { in: string[] }; unit?: Prisma.ScholarWhereInput; list?: Prisma.ScholarWhereInput } =
    {};
  const types = f.types.filter(Boolean);
  if (types.length > 0) out.roleCategory = { in: [...types] };
  if (f.unitValues.length > 0) {
    const units = decodeUnitValues(f.unitValues);
    const ors: Prisma.ScholarWhereInput[] = [];
    // A unit group selected but resolving to nobody (an empty center) still
    // counts as selected: it must match nothing, not drop out of the AND.
    let unitSelected = false;
    for (const kind of OR_KINDS) {
      const field = UNIT_KINDS[kind].prisma;
      const codes = unitCodes(units, kind);
      if (codes.length > 0) unitSelected = true;
      if (kind === "college") {
        const folded = collegeCodesFor(codes);
        if (folded.length > 0) ors.push({ collegeCode: { in: folded } });
        // NOT IN never matches a NULL, so people with no college stay out.
        if (codes.includes(OTHER_CORNELL_UNITS))
          ors.push({ campus: "ithaca", collegeCode: { notIn: [...COLLEGE_CODES] } });
        if (codes.includes(NO_COLLEGE)) ors.push({ campus: "ithaca", collegeCode: null });
      } else if (field) {
        if (codes.length > 0) ors.push({ [field]: { in: codes } });
        if (codes.length > 0 && UNIT_KINDS[kind].roster && divisionRosterCwids.length > 0) {
          ors.push({ cwid: { in: [...divisionRosterCwids] } });
        }
      } else if (codes.length > 0 && centerMemberCwids.length > 0) {
        ors.push({ cwid: { in: [...centerMemberCwids] } });
      }
    }
    const insts = unitCodes(units, "institution");
    const and: Prisma.ScholarWhereInput[] = [];
    if (unitSelected) and.push(ors.length > 0 ? { OR: ors } : { cwid: { in: [] } });
    if (insts.length > 0) and.push({ [UNIT_KINDS.institution.prisma]: { in: insts } });
    out.unit = and.length === 0 ? { cwid: { in: [] } } : and.length === 1 ? and[0] : { AND: and };
  }
  if (f.listCwids) out.list = { cwid: { in: [...f.listCwids] } };
  return out;
}
