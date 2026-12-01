/**
 * `/edit/coi` tabs (Overview · Suggestions · Scholars): URL parameters, href
 * builders and the small pure rules the COI office views share (status
 * precedence, age buckets). The queries live in `lib/api/coi-office.ts`.
 *
 * The URL is the only state: every tab, filter, sort and page is a query
 * parameter, so a view is shareable and reload-safe and the server re-runs the
 * query (the query, never the UI, is the boundary).
 *
 * PURE MODULE: no db import, safe in any bundle.
 */

export const COI_BASE = "/edit/coi";

export const COI_TABS = ["overview", "suggestions", "scholars"] as const;
export type CoiTab = (typeof COI_TABS)[number];

export const COI_TAB_LABEL: Record<CoiTab, string> = {
  overview: "Overview",
  suggestions: "Suggestions",
  scholars: "Scholars",
};

/** The roster's own parameters (`parseDataQualityParams`). A link from before
 *  the tabs existed carries them with no `tab`: it still opens the roster. */
const ROSTER_PARAMS = ["q", "type", "unit", "gap", "hidden", "page"] as const;

type Source = URLSearchParams | Record<string, string | string[] | undefined>;

function valuesOf(source: Source, key: string): string[] {
  if (source instanceof URLSearchParams) return source.getAll(key);
  const raw = source[key];
  return Array.isArray(raw) ? raw : raw !== undefined ? [raw] : [];
}
const first = (source: Source, key: string): string | undefined => valuesOf(source, key)[0];

/** The selected tab: `?tab=`, else Scholars for a pre-tabs roster link, else Overview. */
export function parseCoiTab(source: Source): CoiTab {
  const t = first(source, "tab");
  if (t && (COI_TABS as readonly string[]).includes(t)) return t as CoiTab;
  if (ROSTER_PARAMS.some((k) => valuesOf(source, k).length > 0)) return "scholars";
  return "overview";
}

// ---------------------------------------------------------------------------
// Statuses, tiers, reasons, age buckets
// ---------------------------------------------------------------------------

export const COI_TIERS = ["High", "Medium"] as const;
export type CoiTier = (typeof COI_TIERS)[number];

/** Most actionable first: a pair whose papers are in mixed states shows the
 *  first of these that any of its papers holds. */
export const COI_STATUSES = ["new", "acknowledged", "dismissed", "resolved"] as const;
export type CoiStatus = (typeof COI_STATUSES)[number];

export const COI_STATUS_LABEL: Record<CoiStatus, string> = {
  new: "Open",
  acknowledged: "Will disclose",
  dismissed: "Dismissed",
  resolved: "Resolved",
};

/** The most actionable status among `statuses` (new > acknowledged > dismissed
 *  > resolved). An unknown value ranks after all four; `null` for none. */
export function mostActionableStatus(statuses: Iterable<string>): string | null {
  let best: string | null = null;
  let bestRank = Number.POSITIVE_INFINITY;
  for (const s of statuses) {
    const i = (COI_STATUSES as readonly string[]).indexOf(s);
    const rank = i === -1 ? COI_STATUSES.length : i;
    if (rank < bestRank) {
      best = s;
      bestRank = rank;
    }
  }
  return best;
}

/** `feedback_reason` as a filter; `none` = dismissed with no reason recorded. */
export const COI_REASONS = ["historical", "invalid", "will_disclose", "none"] as const;
export type CoiReasonFilter = (typeof COI_REASONS)[number];

export const COI_REASON_LABEL: Record<string, string> = {
  historical: "Historical",
  invalid: "Invalid",
  will_disclose: "Will disclose",
  none: "No reason",
};

/** `resolved_by_disclosure` as a filter: true / false / NULL (not recorded). */
export const COI_RESOLVED_BY = ["disclosure", "other", "unknown"] as const;
export type CoiResolvedByFilter = (typeof COI_RESOLVED_BY)[number];

export const COI_RESOLVED_BY_LABEL: Record<CoiResolvedByFilter, string> = {
  disclosure: "Later disclosed",
  other: "Other cause",
  unknown: "Cause not recorded",
};

/**
 * Whether the scholar has any WRG disclosure on file (any `coi_activity` row):
 * `none` = no row at all, `some` = at least one.
 */
export const COI_DISCLOSURES = ["none", "some"] as const;
export type CoiDisclosuresFilter = (typeof COI_DISCLOSURES)[number];

export const COI_DISCLOSURES_LABEL: Record<CoiDisclosuresFilter, string> = {
  none: "No disclosures on file",
  some: "Has disclosures on file",
};

/** Open age buckets, in days since `COALESCE(opened_at, first_seen_at)`. */
export const COI_AGE_BUCKETS = [
  { key: "0-30", label: "0–30 days", min: 0, max: 30 },
  { key: "31-90", label: "31–90 days", min: 31, max: 90 },
  { key: "91-365", label: "91–365 days", min: 91, max: 365 },
  { key: "gt365", label: "Over 365 days", min: 366, max: null },
] as const;
export type CoiAgeBucket = (typeof COI_AGE_BUCKETS)[number]["key"];

/** The bucket a row `days` old falls in (negative days count as 0). */
export function coiAgeBucket(days: number): CoiAgeBucket {
  const d = Math.max(0, Math.floor(days));
  for (const b of COI_AGE_BUCKETS) if (b.max === null || d <= b.max) return b.key;
  return "gt365";
}

// ---------------------------------------------------------------------------
// Suggestions tab parameters
// ---------------------------------------------------------------------------

export const SUGGESTION_SORTS = [
  "newest",
  "scholar",
  "dept",
  "company",
  "tier",
  "attribution",
  "papers",
  "nearest",
  "status",
  "days",
] as const;
export type SuggestionSort = (typeof SUGGESTION_SORTS)[number];
export type SortDir = "asc" | "desc";

/** The direction a column sorts in on first click. */
export function defaultSuggestionDir(k: SuggestionSort): SortDir {
  return k === "scholar" || k === "dept" || k === "company" || k === "status" ? "asc" : "desc";
}

export const SUGGESTIONS_PAGE_SIZE = 50;

/** Departments listed on the Overview. */
export const OVERVIEW_DEPARTMENTS = 15;

export type CoiSuggestionParams = {
  /** Tier filter; default High. */
  tier: CoiTier | "all";
  /** Status filter; default new (open). */
  status: CoiStatus | "all";
  reason: CoiReasonFilter | null;
  resolvedBy: CoiResolvedByFilter | null;
  /** Open-age bucket; implies open rows. */
  age: CoiAgeBucket | null;
  /** Raw encoded unit values (`dept:CODE`, `div:CODE`, …), OR'd. */
  unitValues: string[];
  /** Company search over the raw, normalized and canonical names. */
  company: string;
  yearFrom: number | null;
  yearTo: number | null;
  /** Only scholars with a leadership role (stored roster leadership tier). */
  leadership: boolean;
  /** Scholars with no / some WRG disclosure on file; null = either. */
  disclosures: CoiDisclosuresFilter | null;
  /** Include doctoral students and alumni (superuser only; the page enforces). */
  includeStudents: boolean;
  sort: SuggestionSort;
  dir: SortDir;
  /** 1-based. */
  page: number;
};

export const DEFAULT_SUGGESTION_PARAMS: CoiSuggestionParams = {
  tier: "High",
  status: "new",
  reason: null,
  resolvedBy: null,
  age: null,
  unitValues: [],
  company: "",
  yearFrom: null,
  yearTo: null,
  leadership: false,
  disclosures: null,
  includeStudents: false,
  sort: "newest",
  dir: "desc",
  page: 1,
};

function oneOf<T extends string>(v: string | undefined, allowed: readonly T[]): T | null {
  return v !== undefined && (allowed as readonly string[]).includes(v) ? (v as T) : null;
}

function year(v: string | undefined): number | null {
  if (!v || !/^\d{4}$/.test(v.trim())) return null;
  return Number(v.trim());
}

export function parseCoiSuggestionParams(source: Source): CoiSuggestionParams {
  const d = DEFAULT_SUGGESTION_PARAMS;
  const tierRaw = first(source, "tier");
  const statusRaw = first(source, "status");
  const sort = oneOf(first(source, "sort"), SUGGESTION_SORTS) ?? d.sort;
  const page = Number.parseInt(first(source, "page") ?? "1", 10);
  return {
    tier: tierRaw === "all" ? "all" : (oneOf(tierRaw, COI_TIERS) ?? d.tier),
    status: statusRaw === "all" ? "all" : (oneOf(statusRaw, COI_STATUSES) ?? d.status),
    reason: oneOf(first(source, "reason"), COI_REASONS),
    resolvedBy: oneOf(first(source, "resolved"), COI_RESOLVED_BY),
    age: oneOf(
      first(source, "age"),
      COI_AGE_BUCKETS.map((b) => b.key),
    ),
    unitValues: valuesOf(source, "unit")
      .map((u) => u.trim())
      .filter(Boolean),
    company: (first(source, "company") ?? "").trim().slice(0, 200),
    yearFrom: year(first(source, "from")),
    yearTo: year(first(source, "to")),
    leadership: first(source, "lead") === "1",
    disclosures: oneOf(first(source, "disclosures"), COI_DISCLOSURES),
    includeStudents: first(source, "students") === "1",
    sort,
    dir: oneOf(first(source, "dir"), ["asc", "desc"] as const) ?? defaultSuggestionDir(sort),
    page: Number.isFinite(page) && page > 1 ? page : 1,
  };
}

/** `/edit/coi?tab=suggestions&…`, omitting every default. */
export function suggestionsHref(over: Partial<CoiSuggestionParams> = {}): string {
  const s = { ...DEFAULT_SUGGESTION_PARAMS, ...over };
  const p = new URLSearchParams({ tab: "suggestions" });
  if (s.tier !== DEFAULT_SUGGESTION_PARAMS.tier) p.set("tier", s.tier);
  if (s.status !== DEFAULT_SUGGESTION_PARAMS.status) p.set("status", s.status);
  if (s.reason) p.set("reason", s.reason);
  if (s.resolvedBy) p.set("resolved", s.resolvedBy);
  if (s.age) p.set("age", s.age);
  for (const u of s.unitValues) p.append("unit", u);
  if (s.company) p.set("company", s.company);
  if (s.yearFrom !== null) p.set("from", String(s.yearFrom));
  if (s.yearTo !== null) p.set("to", String(s.yearTo));
  if (s.leadership) p.set("lead", "1");
  if (s.disclosures) p.set("disclosures", s.disclosures);
  if (s.includeStudents) p.set("students", "1");
  if (s.sort !== DEFAULT_SUGGESTION_PARAMS.sort) p.set("sort", s.sort);
  if (s.dir !== defaultSuggestionDir(s.sort)) p.set("dir", s.dir);
  if (s.page > 1) p.set("page", String(s.page));
  return `${COI_BASE}?${p.toString()}`;
}

/** The Scholars tab (the roster) with students & alumni hidden, as the
 *  Overview counts them, plus `extra` roster params (`gap`, `unit`). */
export function scholarsHref(extra: Record<string, string> = {}): string {
  const p = new URLSearchParams({ tab: "scholars", ...extra, hidden: "0" });
  return `${COI_BASE}?${p.toString()}`;
}

export function tabHref(tab: CoiTab): string {
  return tab === "overview" ? COI_BASE : `${COI_BASE}?tab=${tab}`;
}

/** PubMed's page for a PMID. */
export function pubmedUrl(pmid: string): string {
  return `https://pubmed.ncbi.nlm.nih.gov/${encodeURIComponent(pmid)}/`;
}

// ---------------------------------------------------------------------------
// Scholar view (`/edit/coi/scholar/[cwid]`)
// ---------------------------------------------------------------------------

/** A CWID as the scholar view accepts it; anything else 404s before a query. */
const COI_CWID_RE = /^[A-Za-z0-9]{2,32}$/;

export function isCoiScholarCwid(cwid: string): boolean {
  return COI_CWID_RE.test(cwid);
}

/** The read-only COI view of one scholar (item-level viewers only). */
export function coiScholarHref(cwid: string): string {
  return `${COI_BASE}/scholar/${encodeURIComponent(cwid)}`;
}
