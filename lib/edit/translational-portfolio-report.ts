/**
 * Report 26 — "Translational portfolio": where WCM publications sit on the
 * translational spectrum (T0 → T3–4), how that changed over the years, by
 * department / division / center / research area, and who does the work.
 * Grants and clinical trials are counted beside publications (tiles, unit
 * table, scholar rows, their own lists; rules in
 * `translational-portfolio-activities.ts`). Trials carry a stage from their
 * trial phase and grants one from ReciterAI's reading of their abstract, each
 * kept as a separate series: `act=trials` / `act=grants` switches the stage
 * charts and the table's stage columns to it, never mixing it into
 * publication shares.
 *
 * Scope: report 8's own (`scopeSql`, `lib/edit/article-count-report.ts`) —
 * ReCiter-confirmed authorships of active scholars, the unit rule
 * (`personFilterSql`: department / division incl. a manual division's
 * hand-added members / current center members), calendar year of
 * publication, research articles only (`PORTFOLIO_ARTICLE_TYPES`). So a year's
 * stage split here equals report 8's for the same unit and years with
 * `atype=Academic Article`. On top: a research area (`publication_topic`, the topic
 * pages' 0.3 score floor) and a scholar (that person's first- or
 * senior-author papers).
 *
 * Stage rule: `displayStage` — a T stage, confidence not "low". Everything
 * else is "No stage", computed as the remainder. Shares (and gaps) are among
 * STAGED publications only (`stagedShares`), so falling coverage (#3610) does
 * not read as a shift between stages; how many have a stage is its own figure,
 * "Stage assigned".
 *
 * People are described, never ranked by share: the Scholars list counts each
 * scholar's first- or senior-author publications (`is_first` / `is_last`, the
 * people ranking's `firstOrLast`), lists only those with at least
 * `MIN_SCHOLAR_ACTIVITIES`, and sorts by count.
 *
 * URL (all optional; a bad value falls back, never a 400): `unit` and `type`
 * (the shared who-filter vocabulary, `parsePersonFilter`; no `type` = full-time
 * faculty and `type=any` = every person type, `reportPersonTypes`; the
 * baseline keeps the type), `from` / `to`, `area` (topic
 * id, repeated), `gaps=1` (Research areas tab: gapped areas only), `rows=all`
 * (the whole unit table), `stage` (repeated), `cwid` (scope to one scholar),
 * `q` (name / CWID lookup), `by` (table tab), `view` (`scholars`, the default,
 * | `activities` | `grants` | `trials`), `act` (`trials` | `grants`: whose
 * stages the charts and table show), `page`.
 *
 * Gate: report 8's audience (`canViewArticleCountReport`), and only while
 * REPORT_TRANSLATIONAL_PORTFOLIO and SEARCH_PUBS_TRANSLATIONAL_STAGE_FACET are
 * both "on". Server-only (`@/lib/db`).
 */
import ExcelJS from "exceljs";

import { loadDataQualityFacets, type DataQualityFacets } from "@/lib/api/data-quality";
import { SCHOLAR_EXPORT_CAP } from "@/lib/api/export-scholars";
import { cachedRead } from "@/lib/api/swr-cache";
import { resolveSearchPubsTranslationalStageFacet } from "@/lib/api/search-flags";
import { TOPIC_ACTIVITY_SCORE_FLOOR } from "@/lib/api/topic-activity";
import type { EditSession } from "@/lib/auth/superuser";
import { db } from "@/lib/db";
import {
  articleCountDefaultUnits,
  canViewArticleCountReport,
  loadArticleList,
  NO_STAGE_LABEL,
  scopeSql,
  type ArticleCountParams,
} from "@/lib/edit/article-count-report";
import { PORTFOLIO_ARTICLE_TYPES, stageCase } from "@/lib/edit/translational-stage-sql";
import {
  appendPersonTypes,
  currentCenterMembershipSql,
  defaultPersonTypes,
  MANUAL_DIVISION_SOURCE,
  parsePersonFilter,
  personFilterCriteria,
  personFilterSql,
  reportPersonTypes,
  unitLabels,
  utcToday,
} from "@/lib/edit/person-filter";
import { addCriteriaSheet, boldRow, workbookBuffer } from "@/lib/edit/report-xlsx";
import {
  T0_SUBSTAGE_DEFINITIONS,
  T0_SUBSTAGE_INTERNAL_NOTE,
  T0_SUBSTAGE_LABELS,
  T0_SUBSTAGE_LIMIT,
  T0_SUBSTAGES,
  t0PartOf,
  THERAPY_DEFINITION,
  THERAPY_LABEL,
  type T0Part,
  type T0Substage,
} from "@/lib/edit/t0-substage";
import { institutionDisplayName } from "@/lib/institutions";
import { extractLastNameSort } from "@/lib/name-sort";
import {
  ACTIVITY_AREA_RULE,
  addToT0Split,
  emptyT0Split,
  GRANT_RULE,
  loadPortfolioGrants,
  loadPortfolioTrials,
  loadUnitMemberships,
  peopleOf,
  stageCountsOfItems,
  stageTally,
  substageFlag,
  t0Tally,
  tally,
  TRIAL_RULE,
  unitKeys,
  type ActivityScope,
  type PortfolioGrant,
  type PortfolioTrial,
  type T0Split,
} from "@/lib/edit/translational-portfolio-activities";
import { Prisma } from "@/lib/generated/prisma/client";
import { loadUnitFieldOverrides } from "@/lib/api/manual-layer";
import { resolveUnitLeader } from "@/lib/api/unit-leader";
import { departmentLeaderRoleKey, DIVISION_CHIEF_ROLE_KEY } from "@/lib/org-unit-roles";
import { formatRoleCategory } from "@/lib/role-display";
import { fetchDirectoryPeopleByCwid } from "@/lib/sources/ldap";
import {
  countsIn,
  countsTotal,
  emptyCounts,
  exactStagedShares,
  isTranslationalStage,
  STAGE_BUCKETS,
  STAGE_RULE,
  stageAssignedShare,
  stagedShares,
  stagedTotal,
  GRANT_STAGE_RULE,
  TRIAL_STAGE_RULE,
  TRANSLATIONAL_STAGES,
  translationalStageDisplay,
  type StageCounts,
  type TranslationalStage,
} from "@/lib/translational-stage";

/** A research area's stage under this share of its STAGED publications is
 *  called out as a gap… */
export const GAP_SHARE = 3;
/** …but only for an area with at least this many staged publications (noise). */
export const MIN_AREA_SIZE = 50;
/** The unit table shows this many rows until "View all". */
export const TABLE_PREVIEW_ROWS = 9;
/** The Scholars list leaves out anyone with fewer qualifying publications. */
export const MIN_SCHOLAR_ACTIVITIES = 3;
/** Rows per page, both lists. */
export const PORTFOLIO_PAGE_SIZE = 25;

export function isTranslationalPortfolioReportEnabled(): boolean {
  return process.env.REPORT_TRANSLATIONAL_PORTFOLIO === "on" && resolveSearchPubsTranslationalStageFacet();
}

export async function canViewTranslationalPortfolioReport(session: EditSession): Promise<boolean> {
  return isTranslationalPortfolioReportEnabled() && canViewArticleCountReport(session);
}

export const UNIT_TABS = {
  dept: { label: "Departments", head: "Department" },
  div: { label: "Divisions", head: "Division" },
  center: { label: "Centers", head: "Center or institute" },
  area: { label: "Research areas", head: "Research area" },
} as const;
export type UnitTab = keyof typeof UNIT_TABS;

/** Under this many staged publications a unit's shares are unstable: its row
 *  fades and its page says so (revision spec J6, M). */
export const MIN_STABLE_STAGED = 50;

/**
 * Which page the filters make (revision spec M): one template, five states.
 * One unit (no area) is that unit's page; one research area (with at most
 * one unit, which then narrows its people) is the area's page; two or more
 * units or areas are "several"; no unit and no area is all of WCM.
 */
export type PortfolioState =
  | { kind: "wcm" }
  | { kind: "unit"; unit: string; type: "dept" | "div" | "center" }
  | { kind: "area"; area: string }
  | { kind: "several" };

export function portfolioState(p: Pick<PortfolioParams, "units" | "areas">): PortfolioState {
  if (p.areas.length === 1 && p.units.length <= 1) return { kind: "area", area: p.areas[0] };
  if (p.units.length === 1 && p.areas.length === 0) {
    const type = p.units[0].split(":")[0];
    if (type === "dept" || type === "div" || type === "center") return { kind: "unit", unit: p.units[0], type };
  }
  return p.units.length + p.areas.length === 0 ? { kind: "wcm" } : { kind: "several" };
}

/** The table one level down from the page: a department's divisions, a
 *  center's members' departments, a division's research areas (it has no
 *  units below it), an area's departments. */
export function defaultUnitTab(p: Pick<PortfolioParams, "units" | "areas">): UnitTab {
  const st = portfolioState(p);
  return st.kind === "unit" ? ({ dept: "div", div: "area", center: "dept" } as const)[st.type] : "dept";
}

/** Tabs the page has nothing under: a department's own Departments, a
 *  division's Departments and Divisions, a center's Centers, an area's
 *  Research areas. */
export function disabledUnitTabs(p: Pick<PortfolioParams, "units" | "areas">): UnitTab[] {
  const st = portfolioState(p);
  if (st.kind === "area") return ["area"];
  if (st.kind !== "unit") return [];
  // A center's page never lists the other centers beside it.
  return st.type === "dept" ? ["dept"] : st.type === "div" ? ["dept", "div"] : ["center"];
}

/** The list under the table: scholars (the default), publications
 *  (`activities`), grants or clinical trials. */
export const PORTFOLIO_VIEWS = ["scholars", "activities", "grants", "trials"] as const;

/** The Scholars list's Sort by (spec J7). Trials and grants are their own
 *  options, never added to papers; "Most staged grants" (`sgrants`) is offered
 *  once a grant in scope has a stage (spec L). */
export const SCHOLAR_SORTS = ["staged", "selected", "trials", "grants", "sgrants", "name"] as const;
export type ScholarSort = (typeof SCHOLAR_SORTS)[number];

/** The unit table's column sorts (spec J6), largest first; with none, a stage
 *  focus sorts by the focused stages' share, else Publications. */
export const TABLE_SORTS = ["pubs", "grants", "trials", "assigned"] as const;
export type TableSort = (typeof TABLE_SORTS)[number];

/** A unit table row (or a unit page) with fewer staged papers than this is
 *  faded, with a caution that its shares are unstable (spec J6, M). */
export const SMALL_UNIT_STAGED = 50;
export type PortfolioView = (typeof PORTFOLIO_VIEWS)[number];

/** Whose stages the charts and table show (`act`): publications, clinical trials or grants. */
export const STAGE_ACTIVITIES = ["pubs", "trials", "grants"] as const;
export type StageActivity = (typeof STAGE_ACTIVITIES)[number];
export const STAGE_ACTIVITY_LABELS: Record<StageActivity, string> = {
  pubs: "Publications",
  trials: "Clinical trials",
  grants: "Grants",
};

export type PortfolioParams = {
  /** Encoded unit values (`dept:` / `div:` / `center:` + CODE). The rail sends
   *  one; the parser keeps accepting several, as report 8's links do. */
  units: string[];
  /** Person types (repeated `type`, `role_category`); none = everyone
   *  (`type=any` in the URL: no `type` is full-time faculty, as in report 8). */
  types: string[];
  from: number;
  to: number;
  /** Research area topic ids (repeated `area`); a publication in ANY counts. */
  areas: string[];
  /** Primary institution codes (repeated `inst`, `Scholar.primaryOrgCode`): a
   *  scholar at ANY counts, and the filter narrows the unit (AND), unlike report
   *  8's `unit=inst:`, which ORs with the other units. */
  insts: string[];
  /** Research areas tab: only the areas with a gap (`gaps=1`). */
  gaps: boolean;
  /** The unit table in full instead of its first `TABLE_PREVIEW_ROWS` (`rows=all`). */
  allRows: boolean;
  stages: TranslationalStage[];
  cwid: string | null;
  q: string;
  by: UnitTab;
  view: PortfolioView;
  /** `act=trials` / `act=grants`: the stage charts and table columns show that series' stages. */
  act: StageActivity;
  /** The Scholars list's order (`sort`); "selected" when absent: most
   *  publications in the picked stages, which with no pick is every staged one. */
  sort: ScholarSort;
  /** The unit table's column sort (`tsort`); null = by stage focus, else Publications. */
  tsort: TableSort | null;
  page: number;
};

/** The first publication year with stages: ReciterAI staged almost nothing
 *  earlier (49 publications across 2016–2019, staging 2026-11-27), so a
 *  window starting before it reads as a shift that is only missing data. */
export const FIRST_STAGED_YEAR = 2020;

export { PORTFOLIO_ARTICLE_TYPES, stageCase };

/** The default window: `FIRST_STAGED_YEAR` through the current year. The
 *  current year is partial, but shares are within each year and its staging
 *  keeps pace (2026: 44% staged, 2025: 47%, staging 2026-11-28), so it reads
 *  like any other year; only its counts are smaller. */
export function defaultYears(now = new Date()): { from: number; to: number } {
  const y = now.getUTCFullYear();
  return { from: FIRST_STAGED_YEAR, to: Math.max(FIRST_STAGED_YEAR, y) };
}

export function parsePortfolioParams(sp: URLSearchParams): PortfolioParams {
  const d = defaultYears();
  const int = (k: string, dflt: number, lo: number, hi: number) => {
    const n = Number.parseInt(sp.get(k) ?? "", 10);
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
  };
  const from = int("from", d.from, 1900, 2100);
  const to = Math.max(from, int("to", d.to, 1900, 2100));
  const cwid = sp.get("cwid")?.trim() ?? "";
  const { unitValues } = parsePersonFilter(sp);
  const units = unitValues.filter((u) => !u.startsWith("inst:"));
  // No `type`: full-time faculty, or every type for centers alone.
  const types = reportPersonTypes(sp, units);
  const areas = [...new Set(sp.getAll("area").map((a) => a.trim()))].filter((a) => /^[A-Za-z0-9_-]{1,128}$/.test(a)).slice(0, 50);
  // A tab the page has nothing under falls back to the page's own default.
  const byParam = sp.get("by");
  const by =
    byParam && byParam in UNIT_TABS && !disabledUnitTabs({ units, areas }).includes(byParam as UnitTab)
      ? (byParam as UnitTab)
      : defaultUnitTab({ units, areas });
  return {
    units,
    types: [...new Set(types)].filter((t) => /^[A-Za-z0-9_-]{1,64}$/.test(t)).slice(0, 20),
    from,
    to,
    areas,
    // A report 8 link's `unit=inst:X` lands here too, as a filter on the scope.
    insts: [...new Set([...sp.getAll("inst"), ...unitValues.filter((u) => u.startsWith("inst:")).map((u) => u.slice(5))].map((c) => c.trim()))]
      .filter((c) => /^[A-Za-z0-9 _-]{1,32}$/.test(c))
      .slice(0, 50),
    gaps: sp.get("gaps") === "1",
    allRows: sp.get("rows") === "all",
    // Every stage picked is no pick (the stage key clears itself the same way).
    stages: ((s) => (s.length === TRANSLATIONAL_STAGES.length ? [] : s))(
      TRANSLATIONAL_STAGES.filter((s) => sp.getAll("stage").includes(s)),
    ),
    cwid: /^[A-Za-z0-9]{2,32}$/.test(cwid) ? cwid : null,
    q: (sp.get("q") ?? "").trim().slice(0, 100),
    by,
    // The Scholars list is the default; `view=activities` is the publication list.
    view: (PORTFOLIO_VIEWS as readonly string[]).includes(sp.get("view") ?? "") ? (sp.get("view") as PortfolioView) : "scholars",
    act: (STAGE_ACTIVITIES as readonly string[]).includes(sp.get("act") ?? "") ? (sp.get("act") as StageActivity) : "pubs",
    // "selected" is the default: with no stage picked it is every staged
    // publication, which is what "staged" is, so the two are one there.
    sort: ((s) => (s === "staged" && !TRANSLATIONAL_STAGES.some((k) => sp.getAll("stage").includes(k)) ? "selected" : s))(
      (SCHOLAR_SORTS as readonly string[]).includes(sp.get("sort") ?? "") ? (sp.get("sort") as ScholarSort) : "selected",
    ),
    tsort: (TABLE_SORTS as readonly string[]).includes(sp.get("tsort") ?? "") ? (sp.get("tsort") as TableSort) : null,
    page: int("page", 1, 1, 10_000),
  };
}

/** The params the report page and its `.xlsx` read: never one scholar. One
 *  scholar is their own page (`/edit/scholar/[cwid]/translational-portfolio`),
 *  gated by `authorizeCvExport`; the report's gate is wider, so `?cwid=` must
 *  not scope anything here (the page redirects it, the download ignores it). */
export function parsePortfolioReportParams(sp: URLSearchParams): PortfolioParams {
  return { ...parsePortfolioParams(sp), cwid: null };
}

/**
 * Where a bare first visit lands (the registry's `landing`, asked only for
 * the report URL with no query string at all): the report's defaults narrowed
 * to the units the viewer administers, as a query string, or null to render
 * the bare URL as it is (all of WCM). The report is open either way; this
 * only picks the first view, as an ordinary filter the rail can clear.
 *
 * The viewer's units are report 8's default (`articleCountDefaultUnits`:
 * direct grants on departments, divisions, centers and institutions; none for
 * a superuser, a comms steward or someone who holds the report by name).
 * This report holds institutions apart: `unit` (OR-ed) AND `inst` (OR-ed). So
 * the viewer's units are one filter state when they are all departments,
 * divisions and centers (`unit`), or all institutions (`inst`, however
 * many). A viewer with both has no filter state that means "any of mine" (the
 * two would be AND-ed): they land on all of WCM, not on a narrower view. So
 * does a value the parser would drop.
 */
export async function portfolioLanding(
  session: Pick<EditSession, "cwid" | "isSuperuser" | "isCommsSteward">,
): Promise<string | null> {
  const mine = await articleCountDefaultUnits(session);
  const insts = mine.filter((u) => u.startsWith("inst:")).map((u) => u.slice(5));
  const units = mine.filter((u) => !u.startsWith("inst:"));
  if (mine.length === 0 || (units.length > 0 && insts.length > 0)) return null;
  // The unit page's own default tab, not all-of-WCM's (`by` is view state).
  const by = defaultUnitTab({ units, areas: [] });
  // The person type the viewer's units open on: every type for centers alone.
  const types = defaultPersonTypes(units);
  const qs = portfolioQueryString({ ...parsePortfolioReportParams(new URLSearchParams()), units, types, insts, by });
  const got = parsePortfolioReportParams(new URLSearchParams(qs));
  return got.units.length === units.length && got.insts.length === insts.length ? qs : null;
}

/** The canonical query string: every selection, so a view round-trips.
 *  Always carries `type` (`type=any` for every person type). */
export function portfolioQueryString(p: PortfolioParams): string {
  const q = new URLSearchParams();
  for (const u of p.units) q.append("unit", u);
  appendPersonTypes(q, p.types);
  q.set("from", String(p.from));
  q.set("to", String(p.to));
  for (const a of p.areas) q.append("area", a);
  for (const i of p.insts) q.append("inst", i);
  if (p.gaps) q.set("gaps", "1");
  if (p.allRows) q.set("rows", "all");
  for (const s of p.stages) q.append("stage", s);
  if (p.cwid) q.set("cwid", p.cwid);
  if (p.q) q.set("q", p.q);
  if (p.by !== defaultUnitTab(p)) q.set("by", p.by);
  if (p.view !== "scholars") q.set("view", p.view);
  if (p.act !== "pubs") q.set("act", p.act);
  if (p.sort !== "selected") q.set("sort", p.sort);
  if (p.tsort) q.set("tsort", p.tsort);
  if (p.page > 1) q.set("page", String(p.page));
  return q.toString();
}

/** One chip above the headline numbers (`FilterChip`'s shape): the filter's
 *  name, its value, and the link that takes it off (null: it stays). */
export type PortfolioScopeItem = { group: string; value: string; removeHref: string | null };

/**
 * The filter chips: one per filter that narrows the report ("Person type:
 * Full-time faculty", "Published: 2020 or later"). No chip for a filter that
 * is not set (all of WCM, every person type, every research area). A chip
 * that can be taken off carries the link that does it. One that cannot has
 * none and shows grey: the default years (they always have a value; narrowed
 * years go back to the default range) and `locked`, the unit or research
 * area a page is about. Stages are not here: the stage key shows them.
 */
export function portfolioScopeItems(
  p: PortfolioParams,
  labels: { units: ReadonlyMap<string, string>; areas: ReadonlyMap<string, string>; type: (t: string) => string; inst: (c: string) => string },
  now = new Date(),
  href: (over: Partial<PortfolioParams>) => string = () => "",
  locked: "units" | "areas" | null = null,
): PortfolioScopeItem[] {
  const out: PortfolioScopeItem[] = [];
  const add = (group: string, value: string, over: Partial<PortfolioParams> | null) =>
    out.push({ group, value, removeHref: over ? href(over) : null });
  if (p.units.length > 0) {
    add(p.units.length === 1 ? "Org unit" : "Org units", p.units.map((u) => labels.units.get(u) ?? u).join("; "), locked === "units" ? null : { units: [] });
  }
  if (p.types.length > 0) add("Person type", p.types.map(labels.type).join("; "), { types: [] });
  if (p.insts.length > 0) add("Primary institution", p.insts.map(labels.inst).join("; "), { insts: [] });
  const d = defaultYears(now);
  const years = p.from === p.to ? String(p.from) : p.to === d.to ? `${p.from} or later` : `${p.from} to ${p.to}`;
  add("Published", years, p.from === d.from && p.to === d.to ? null : d);
  if (p.areas.length > 0) {
    add(p.areas.length === 1 ? "Research area" : "Research areas", p.areas.map((a) => labels.areas.get(a) ?? a).join("; "), locked === "areas" ? null : { areas: [] });
  }
  return out;
}

/** "T0 + T2" — the selection as the page names it. */
export function stagesLabel(stages: readonly TranslationalStage[]): string {
  return stages.map((s) => s.replace("-", "–")).join(" + ");
}

// ---------------------------------------------------------------------------
// Counts and shares (pure).
// ---------------------------------------------------------------------------

// Moved to `@/lib/translational-stage` (client-safe); re-exported for this report's callers.
export {
  countsIn,
  countsTotal,
  emptyCounts,
  exactStagedShares,
  STAGE_BUCKETS,
  stageAssignedShare,
  stagedShares,
  stagedTotal,
  STAGE_RULE,
  type StageBucket,
  type StageCounts,
  type StageShares,
} from "@/lib/translational-stage";
/** The T stages an area is thin at: under `GAP_SHARE` of its STAGED
 *  publications (No stage is not in the denominator, matching the shares the
 *  page shows), for an area with at least `MIN_AREA_SIZE` staged publications
 *  (else none). */
export function gapStages(c: StageCounts): TranslationalStage[] {
  if (stagedTotal(c) < MIN_AREA_SIZE) return [];
  const ex = exactStagedShares(c);
  return TRANSLATIONAL_STAGES.filter((s) => ex[s] < GAP_SHARE);
}

export type TableRow = { key: string; counts: StageCounts; grants?: number; trials?: number };

/** The unit table's order (spec J6), largest first: by the column sort; with
 *  none and stages focused, by the share in the focused stages; else by
 *  publications. Ties: publications, then the key. */
export function sortTableRows<T extends TableRow>(
  rows: T[],
  stages: readonly TranslationalStage[],
  /** The stage counts the bar shows (a row's trials or grants under `act`). */
  countsOf: (r: T) => StageCounts = (r) => r.counts,
  col: TableSort | null = null,
): T[] {
  const key: (r: T) => number =
    col === null && stages.length > 0
      ? (r) => stages.reduce((n, s) => n + exactStagedShares(countsOf(r))[s], 0)
      : col === "grants"
        ? (r) => r.grants ?? 0
        : col === "trials"
          ? (r) => r.trials ?? 0
          : col === "assigned"
            ? (r) => stageAssignedShare(countsOf(r))
            : (r) => countsTotal(r.counts);
  return [...rows].sort((a, b) => key(b) - key(a) || countsTotal(b.counts) - countsTotal(a.counts) || a.key.localeCompare(b.key));
}

/** The Scholars list: each scholar's count in the picked stages (all four T
 *  stages when none is picked), at least `MIN_SCHOLAR_ACTIVITIES`, in `sort`
 *  order: staged papers (the default), papers in the picked stages, trials,
 *  grants (each with staged papers as the tiebreak), or surname. */
export function rankScholars(
  byCwid: ReadonlyMap<string, StageCounts>,
  stages: readonly TranslationalStage[],
  sort: ScholarSort = "staged",
  by: {
    grants?: ReadonlyMap<string, number>;
    stagedGrants?: ReadonlyMap<string, number>;
    trials?: ReadonlyMap<string, number>;
    names?: ReadonlyMap<string, string>;
  } = {},
): { cwid: string; n: number; counts: StageCounts }[] {
  const pick = stages.length > 0 ? stages : TRANSLATIONAL_STAGES;
  const staged = (c: StageCounts) => countsIn(c, TRANSLATIONAL_STAGES);
  const rows = [...byCwid]
    .map(([cwid, counts]) => ({ cwid, n: countsIn(counts, pick), counts }))
    .filter((r) => r.n >= MIN_SCHOLAR_ACTIVITIES);
  if (sort === "name") {
    const key = (cwid: string) => extractLastNameSort(by.names?.get(cwid) ?? cwid);
    return rows.sort((a, b) => key(a.cwid).localeCompare(key(b.cwid)) || a.cwid.localeCompare(b.cwid));
  }
  const first = (r: (typeof rows)[number]) =>
    sort === "selected" ? r.n : sort === "trials" ? (by.trials?.get(r.cwid) ?? 0) : sort === "grants" ? (by.grants?.get(r.cwid) ?? 0) : sort === "sgrants" ? (by.stagedGrants?.get(r.cwid) ?? 0) : staged(r.counts);
  return rows.sort((a, b) => first(b) - first(a) || staged(b.counts) - staged(a.counts) || a.cwid.localeCompare(b.cwid));
}

// ---------------------------------------------------------------------------
// Queries.
// ---------------------------------------------------------------------------


/** Report 8's params for this view. A scholar scope is that scholar's first-
 *  or senior-author papers (`pos: "either"` plus the cwid clause). */
function articleScope(p: PortfolioParams, opts: { stages?: TranslationalStage[]; units?: string[] } = {}): ArticleCountParams {
  return {
    types: p.types,
    units: opts.units ?? p.units,
    atypes: [...PORTFOLIO_ARTICLE_TYPES],
    stages: opts.stages ?? [],
    jif: 0,
    pos: p.cwid ? "either" : "any",
    basis: "cy",
    from: p.from,
    to: p.to,
    added: null,
    list: null,
    listData: null,
  };
}

/** The area, institution and scholar clauses on top of report 8's scope.
 *  `insts: false` leaves the institution out (the all-of-WCM baseline). */
function extraSql(p: PortfolioParams, opts: { insts?: boolean } = {}): Prisma.Sql {
  return Prisma.sql`${
    p.insts.length > 0 && opts.insts !== false
      ? personFilterSql({ types: [], unitValues: p.insts.map((c) => `inst:${c}`) }, { scholar: "s" })
      : Prisma.empty
  } ${
    p.areas.length > 0
      ? Prisma.sql`AND pa.pmid IN (SELECT pt_a.pmid FROM publication_topic pt_a WHERE pt_a.parent_topic_id IN (${Prisma.join(p.areas)}) AND pt_a.score >= ${TOPIC_ACTIVITY_SCORE_FLOOR})`
      : Prisma.empty
  } ${p.cwid ? Prisma.sql`AND pa.cwid = ${p.cwid}` : Prisma.empty}`;
}

/** The scoped (publication, author, year, department, stage) rows — the one
 *  set every count below groups. `byYear` drives the join from the year window
 *  (`publication(year)`) instead of a full `publication_author` scan: about 2x
 *  faster on staging (3.4 s → 1.6 s), the same rows. Off when the scope is a
 *  handful of CWIDs, where the `publication_author(cwid)` index wins. */
function scopedSelect(ac: ArticleCountParams, extra: Prisma.Sql, byYear = true, table = false, split = false): Prisma.Sql {
  if (table) return tableSelect(ac, extra, split);
  const { fromWhere } = scopeSql(ac, extra);
  const hint = byYear ? Prisma.raw("/*+ JOIN_PREFIX(p) */") : Prisma.empty;
  return Prisma.sql`SELECT ${hint} DISTINCT pa.pmid, pa.cwid, p.year AS y, s.dept_code AS dc, ${stageCase()} AS st${
    split ? Prisma.sql`, p.in_vivo AS iv, p.therapeutic_intervention AS ti` : Prisma.empty
  } ${fromWhere}`;
}

/** Whether the nightly tables hold this scope: what report 26 asks for
 *  (research articles, calendar year, no impact-factor, date-added or list
 *  filter). Anything else reads live. */
function tableHolds(ac: ArticleCountParams): boolean {
  return (
    ac.basis === "cy" &&
    !ac.added &&
    !ac.list &&
    ac.jif === 0 &&
    ac.atypes.length === PORTFOLIO_ARTICLE_TYPES.length &&
    ac.atypes.every((t) => PORTFOLIO_ARTICLE_TYPES.includes(t))
  );
}

/** `scopedSelect` off `translational_portfolio_author_pub` (etl:translational-portfolio):
 *  the table already holds confirmed authorships of research articles with their
 *  displayed stage, so only `scopeSql`'s who, stage, position and year clauses
 *  remain, on its columns. Same rows (staging parity probe, 11-28: 0 differences
 *  over 11 views), about 0.26 s instead of about 1.6 s to build. */
function tableSelect(ac: ArticleCountParams, extra: Prisma.Sql, split = false): Prisma.Sql {
  const pos = {
    any: Prisma.empty,
    first: Prisma.sql`AND pa.is_first = 1`,
    last: Prisma.sql`AND pa.is_last = 1`,
    either: Prisma.sql`AND (pa.is_first = 1 OR pa.is_last = 1)`,
  }[ac.pos];
  return Prisma.sql`SELECT DISTINCT pa.pmid, pa.cwid, pa.year AS y, s.dept_code AS dc, pa.stage AS st${
    split ? Prisma.sql`, pa.in_vivo AS iv, pa.therapeutic_intervention AS ti` : Prisma.empty
  }
      FROM translational_portfolio_author_pub pa
      JOIN scholar s ON s.cwid = pa.cwid
     WHERE s.deleted_at IS NULL AND s.status = 'active'
       ${personFilterSql({ types: ac.types, unitValues: ac.units }, { scholar: "s", centerMembership: "cm" })}
       ${ac.stages && ac.stages.length > 0 ? Prisma.sql`AND pa.stage IN (${Prisma.join(ac.stages)})` : Prisma.empty}
       ${pos}
       ${extra}
       AND pa.year BETWEEN ${ac.from} AND ${ac.to}`;
}

/** Both nightly tables have rows. Before their first fill in an environment
 *  (or if either is ever empty), counts read live: correct, only slower.
 *  Two indexed LIMIT 1 reads per call, so not cached. */
async function tablesReady(): Promise<boolean> {
  try {
    const [r] = await db.read.$queryRaw<{ a: unknown; b: unknown }[]>`
      SELECT (SELECT 1 FROM translational_portfolio_author_pub LIMIT 1) AS a,
             (SELECT 1 FROM translational_portfolio_pub_area LIMIT 1) AS b`;
    return r?.a != null && r?.b != null;
  } catch {
    return false;
  }
}

function scopedRows(ac: ArticleCountParams, extra: Prisma.Sql, byYear = true): Prisma.Sql {
  return Prisma.sql`(${scopedSelect(ac, extra, byYear)}) x`;
}

/** `areaPeople`: per research area, the scholars the Scholars list would show
 *  for that area (run over the list's first / senior scope, at least
 *  `MIN_SCHOLAR_ACTIVITIES` papers in the picked stages), so the area table's
 *  "N scholars" link opens a list of N; its count lands in the `none` bucket. */
type Grouping = "all" | "year" | "cwid" | "areaPeople" | UnitTab;

/** How each grouping maps a scoped row to its group: the unit rule
 *  `personFilterSql` applies, as a join instead of a filter. */
function groupSql(g: Grouping): { key: Prisma.Sql; join: Prisma.Sql } {
  const today = utcToday();
  switch (g) {
    case "all":
      return { key: Prisma.sql`'all'`, join: Prisma.empty };
    case "year":
      return { key: Prisma.sql`x.y`, join: Prisma.empty };
    case "cwid":
      return { key: Prisma.sql`x.cwid`, join: Prisma.empty };
    case "dept":
      return { key: Prisma.sql`x.dc`, join: Prisma.sql`WHERE x.dc IS NOT NULL` };
    case "div":
      return {
        key: Prisma.sql`m.g`,
        join: Prisma.sql`JOIN (
            SELECT cwid, div_code AS g FROM scholar WHERE div_code IS NOT NULL
            UNION
            SELECT dm.cwid, dm.division_code FROM division_membership dm
              JOIN division d ON d.code = dm.division_code
             WHERE d.source = ${Prisma.raw(`'${MANUAL_DIVISION_SOURCE}'`)}
          ) m ON m.cwid = x.cwid`,
      };
    case "center":
      return {
        key: Prisma.sql`cm.center_code`,
        join: Prisma.sql`JOIN center_membership cm ON cm.cwid = x.cwid AND ${currentCenterMembershipSql("cm", today)}`,
      };
    case "areaPeople":
    case "area":
      // `v`: the scope's distinct (publication, area) pairs, built in `stageCounts`.
      return { key: Prisma.sql`v.g`, join: Prisma.sql`JOIN v ON v.pmid = x.pmid` };
  }
}

/** Distinct publications per group, split by displayed stage, for several
 *  groupings in ONE query: the scoped set is built once (CTE `x`) and each
 *  grouping is a `UNION ALL` branch over it. The read replica runs parallel
 *  scans no faster than serial ones, so one scan instead of one per grouping is
 *  the win (default view: 4 queries ~18 s → 1 query ~3 s on staging). An article
 *  has one stage, so a group's buckets are disjoint and sum to its count.
 *  Cached (`cachedRead`, keyed by the SQL itself): aggregates only, the data
 *  changes nightly, and paging re-asks the same counts.
 *
 *  `t0` (a viewer who can see the T0 split, `canSeeT0Substage`): the same query
 *  also carries the two substage labels, and each group's T0 parts and "Tests a
 *  therapy" counts are added to it under `grouping:key`. A publication has one
 *  pair of labels, so the finer groups are still disjoint. Without it the SQL,
 *  and so the cache key, is exactly as before. */
async function stageCounts<G extends Grouping>(
  ac: ArticleCountParams,
  extra: Prisma.Sql,
  gs: readonly G[],
  byYear = true,
  /** `areaPeople` only: the stages a scholar's papers must be in (`rankScholars`). */
  pick: readonly TranslationalStage[] = TRANSLATIONAL_STAGES,
  t0?: Map<string, T0Split>,
): Promise<Map<G, Map<string, StageCounts>>> {
  const labels = t0 ? Prisma.sql`, x.iv, x.ti` : Prisma.empty;
  const branches = gs.map((g) => {
    const { key, join } = groupSql(g);
    if (g === "areaPeople")
      return Prisma.sql`SELECT ${g} AS k, t.g, NULL AS st${t0 ? Prisma.sql`, NULL AS iv, NULL AS ti` : Prisma.empty}, COUNT(*) AS n FROM (
          SELECT ${key} AS g, x.cwid FROM x ${join}
           WHERE x.st IN (${Prisma.join([...pick])})
           GROUP BY ${key}, x.cwid
          HAVING COUNT(DISTINCT x.pmid) >= ${MIN_SCHOLAR_ACTIVITIES}
        ) t GROUP BY t.g`;
    // Area counts publications: the distinct (pmid, stage) set `u`, not every authorship.
    const from = g === "area" ? Prisma.sql`u x` : Prisma.sql`x`;
    return Prisma.sql`SELECT ${g} AS k, ${key} AS g, x.st${labels}, COUNT(DISTINCT x.pmid) AS n FROM ${from} ${join} GROUP BY g, x.st${labels}`;
  });
  // publication_topic has a row per (pmid, author, area): dedupe it to `v` once,
  // or read the pairs the nightly fill already deduplicated.
  const table = tableHolds(ac) && (await tablesReady());
  const v = table
    ? Prisma.sql`SELECT a.pmid, a.area AS g FROM u JOIN translational_portfolio_pub_area a ON a.pmid = u.pmid`
    : Prisma.sql`SELECT DISTINCT pt.pmid, pt.parent_topic_id AS g FROM u JOIN publication_topic pt ON pt.pmid = u.pmid AND pt.score >= ${TOPIC_ACTIVITY_SCORE_FLOOR}`;
  const sql = Prisma.sql`WITH x AS (${scopedSelect(ac, extra, byYear, table, t0 !== undefined)}),
    u AS (SELECT DISTINCT pmid, st${t0 ? Prisma.sql`, iv, ti` : Prisma.empty} FROM x),
    v AS (${v})
    ${Prisma.join(branches, " UNION ALL ")}`;
  const raw = await cachedRead(`tp26:${sql.sql}:${JSON.stringify(sql.values)}`, () =>
    db.read.$queryRaw<{ k: string; g: string | number | null; st: string | null; iv?: unknown; ti?: unknown; n: bigint | number }[]>(sql),
  );
  const out = new Map<G, Map<string, StageCounts>>(gs.map((g) => [g, new Map()]));
  for (const r of raw) {
    if (r.g === null) continue;
    const m = out.get(r.k as G)!;
    const k = String(r.g);
    const c = m.get(k) ?? emptyCounts();
    c[isTranslationalStage(r.st) ? r.st : "none"] += Number(r.n);
    m.set(k, c);
    if (t0 && r.k !== "areaPeople") {
      const s = t0.get(`${r.k}:${k}`) ?? emptyT0Split();
      addToT0Split(s, r.st, r.iv, r.ti, Number(r.n));
      t0.set(`${r.k}:${k}`, s);
    }
  }
  return out;
}

/** Current members and their departments, per center. */
async function centerSizes(): Promise<Map<string, { members: number; departments: number }>> {
  const raw = await db.read.$queryRaw<{ g: string; m: bigint | number; d: bigint | number }[]>`
    SELECT cm.center_code AS g, COUNT(DISTINCT cm.cwid) AS m, COUNT(DISTINCT s.dept_code) AS d
      FROM center_membership cm
      JOIN scholar s ON s.cwid = cm.cwid AND s.deleted_at IS NULL AND s.status = 'active'
     WHERE ${currentCenterMembershipSql("cm", utcToday())}
     GROUP BY cm.center_code`;
  return new Map(raw.map((r) => [r.g, { members: Number(r.m), departments: Number(r.d) }]));
}

export type PortfolioScholar = {
  cwid: string;
  name: string;
  title: string | null;
  department: string | null;
  slug: string | null;
};

export type RecentWork = { pmid: string; title: string; year: number; stage: TranslationalStage; areas?: PaperArea[] };

/** A research area a paper sits in, for the line on its row. */
export type PaperArea = { id: string; label: string };

/** Each paper's research areas under the report's rule (an area score at or over
 *  `TOPIC_ACTIVITY_SCORE_FLOOR`), highest score first. A row's line is extra: a
 *  failed read leaves the rows without it. */
export async function loadPaperAreas(pmids: string[]): Promise<Map<string, PaperArea[]>> {
  const out = new Map<string, PaperArea[]>();
  if (pmids.length === 0) return out;
  try {
    const rows = await db.read.$queryRaw<{ pmid: string; g: string }[]>`
      SELECT pt.pmid, pt.parent_topic_id AS g FROM publication_topic pt
       WHERE pt.pmid IN (${Prisma.join(pmids)}) AND pt.score >= ${TOPIC_ACTIVITY_SCORE_FLOOR}
       GROUP BY pt.pmid, pt.parent_topic_id
       ORDER BY MAX(pt.score) DESC, pt.parent_topic_id`;
    const topics = await db.read.topic.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.g))] } }, select: { id: true, label: true } });
    const label = new Map(topics.map((t) => [t.id, t.label]));
    for (const r of rows) out.set(r.pmid, [...(out.get(r.pmid) ?? []), { id: r.g, label: label.get(r.g) ?? r.g }]);
  } catch (err) {
    console.error("[translational-portfolio] paper areas failed", err);
  }
  return out;
}

async function loadScholars(cwids: string[]): Promise<Map<string, PortfolioScholar>> {
  if (cwids.length === 0) return new Map();
  const rows = await db.read.scholar.findMany({
    where: { cwid: { in: cwids } },
    select: { cwid: true, preferredName: true, primaryTitle: true, primaryDepartment: true, slug: true },
  });
  return new Map(
    rows.map((r) => [
      r.cwid,
      { cwid: r.cwid, name: r.preferredName, title: r.primaryTitle, department: r.primaryDepartment, slug: r.slug },
    ]),
  );
}

/** Investigator names for the Grants and Clinical trials lists, keyed by
 *  lower-cased CWID: the scholar row, else the enterprise directory. Fail-soft
 *  like core-queue's: an LDAP error leaves a name unresolved and the list shows
 *  the CWID, the only case it does.
 *  ponytail: one uncached directory call per list page, for the rare CWID with no
 *  scholar row; cache it if the directory gets slow. */
async function loadListNames(cwids: string[]): Promise<Map<string, string>> {
  const out = new Map([...(await loadScholars(cwids)).values()].map((s) => [s.cwid.toLowerCase(), s.name]));
  const missing = cwids.filter((c) => !out.has(c.toLowerCase()));
  if (missing.length > 0) {
    try {
      for (const d of await fetchDirectoryPeopleByCwid(missing)) out.set(d.cwid.toLowerCase(), d.name);
    } catch (err) {
      console.error("[translational-portfolio] directory name lookup failed", err);
    }
  }
  return out;
}

/** Each scholar's most recent staged papers in scope (picked stages, else any
 *  T stage), first or senior author, up to `n` each. */
async function recentWorks(
  p: PortfolioParams,
  cwids: string[],
  n: number,
): Promise<Map<string, RecentWork[]>> {
  if (cwids.length === 0) return new Map();
  const ac = { ...articleScope(p, { stages: p.stages.length > 0 ? p.stages : [...TRANSLATIONAL_STAGES] }), pos: "either" as const };
  const raw = await db.read.$queryRaw<{ cwid: string; pmid: string; title: string; y: number; st: string }[]>`
    SELECT x.cwid, x.pmid, pub.title, x.y, x.st
      FROM ${scopedRows(ac, Prisma.sql`${extraSql(p)} AND pa.cwid IN (${Prisma.join(cwids)})`, false)}
      JOIN publication pub ON pub.pmid = x.pmid
     ORDER BY x.y DESC, x.pmid DESC`;
  const out = new Map<string, RecentWork[]>();
  for (const r of raw) {
    const list = out.get(r.cwid) ?? [];
    if (list.length < n && isTranslationalStage(r.st)) {
      list.push({ pmid: r.pmid, title: r.title, year: Number(r.y), stage: r.st });
      out.set(r.cwid, list);
    }
  }
  const areas = await loadPaperAreas([...new Set([...out.values()].flatMap((l) => l.map((w) => w.pmid)))]);
  for (const list of out.values()) for (const w of list) w.areas = areas.get(w.pmid) ?? [];
  return out;
}

export type UnitTableRow = TableRow & {
  label: string;
  href: string;
  /** The second line (division count, parent, members, scholars). */
  note: string;
  /** Research areas tab: the note ("169 scholars") links to the Scholars list
   *  filtered to the area; this is that list's query string. */
  noteHref: string | null;
  gaps: TranslationalStage[];
  /** Grant projects and clinical trials with an investigator in this row. */
  grants: number;
  trials: number;
  /** This row's trials and grants by stage (`act=trials`, `act=grants`). */
  trialCounts: StageCounts;
  grantCounts: StageCounts;
  /** This row's T0 parts and "Tests a therapy" counts; only with `split`. */
  t0?: T0Pair;
};

/** Publications' and grants' T0 parts and "Tests a therapy" counts for one scope
 *  (trials have none: ReciterAI does not read them). Internal
 *  (`lib/edit/t0-substage.ts`): present only for a viewer who can see the split. */
export type T0Pair = { pubs: T0Split; grants: T0Split };
export type { T0Split };

/** One page of the Grants or Clinical trials list, with its investigators' names. */
export type ActivityListPage<T> = { total: number; rows: (T & { names: Map<string, string> })[] };

export type PortfolioData = {
  /** Every stage bucket in scope (the stage pick does not narrow it). */
  all: StageCounts;
  /** Grant projects and trials active in the window (every stage: the pick narrows only their lists). */
  grants: number;
  trials: number;
  byYear: {
    year: number;
    counts: StageCounts;
    grants: number;
    trials: number;
    trialCounts: StageCounts;
    grantCounts: StageCounts;
    /** Trials by stage counted by START year, each trial once (spec J4's year rows). */
    trialStarts: StageCounts;
    t0?: T0Pair;
  }[];
  /** The scope's T0 parts and "Tests a therapy" counts, and all of WCM's for the
   *  download's baseline row; only with `split`. */
  t0?: T0Pair & { baseline: T0Pair | null };
  /** Trials by stage in scope, and for all of WCM (the baseline; filled on a unit view under
   *  `act=trials` and for the download, else the scope's own). */
  trialStages: { all: StageCounts; baseline: StageCounts };
  /** The same for grants (`act=grants`). */
  grantStages: { all: StageCounts; baseline: StageCounts };
  /** All of WCM for the same years / area / scholar (the table's baseline). */
  baseline: StageCounts;
  /** The same for grants and trials; only filled for the download (the page shows no baseline counts). */
  baselineActivities: { grants: number; trials: number } | null;
  /** Every row, sorted (the page shows the first `TABLE_PREVIEW_ROWS` until
   *  "View all"; the Download has them all). With `gaps`, only gapped areas. */
  table: UnitTableRow[];
  /** Research area ids in scope, most publications first (the rail's order). */
  areaOrder: string[];
  scholars: {
    total: number;
    rows: (PortfolioScholar & { n: number; counts: StageCounts; works: RecentWork[]; grants: number; trials: number })[];
  };
  /** The scoped scholar (`cwid`), with their recent staged papers. */
  person: (PortfolioScholar & { works: RecentWork[] }) | null;
  /** The Activities list's page of pmids, newest first, and its total. */
  activities: { total: number; pmids: string[] };
  /** The page's state and what its header and pinned rows need (spec M). */
  page: PortfolioPage;
  grantList: ActivityListPage<PortfolioGrant>;
  trialList: ActivityListPage<PortfolioTrial>;
};

export type PortfolioLeader = { cwid: string; name: string; label: string };

export type PortfolioPage = {
  state: PortfolioState;
  /** All of WCM (no unit, institution or research area; same people types
   *  and years) for the table's second pinned row; null on the WCM page with
   *  no institution filter, where the scope is all of WCM already. */
  reference: { pubs: StageCounts; grants: StageCounts; trials: StageCounts; t0?: T0Pair } | null;
  /** One unit's chair, chief or director, when they have a scholar row. */
  leader: PortfolioLeader | null;
  /** Scholars with `MIN_SCHOLAR_ACTIVITIES` or more staged papers in scope,
   *  whatever stages are picked (the header's count). */
  scholarCount: number;
  /** One area's page: the three areas sharing most of its papers in scope,
   *  with the share of its papers each holds (0–100, whole). */
  overlap: { id: string; label: string; share: number }[];
};

/** A unit's leader as its own page shows them (#2542 precedence:
 *  `field_override` first, then `OrgUnitRoleAssignment`; a center's first
 *  leadership-group holder). Null with no leader, or none with a scholar row. */
async function loadUnitLeader(unit: string): Promise<PortfolioLeader | null> {
  const [type, code] = unit.split(":");
  let found: { cwid: string; label: string } | null = null;
  if (type === "dept" || type === "div") {
    const entityType = type === "dept" ? "department" : "division";
    // Async thunks: a synchronous throw in one becomes a rejection Promise.all handles, never an orphan.
    const [overrides, dept] = await Promise.all([
      (async () => loadUnitFieldOverrides(entityType, code, db.read))(),
      (async () => (type === "dept" ? db.read.department.findUnique({ where: { code }, select: { category: true } }) : null))(),
    ]);
    const leader = await resolveUnitLeader({
      entityType,
      entityId: code,
      roleKey: type === "dept" ? departmentLeaderRoleKey(dept?.category ?? "clinical") : DIVISION_CHIEF_ROLE_KEY,
      overrides,
      fallbackLabel: type === "dept" ? "Chair" : "Chief",
      client: db.read,
    });
    if (leader) found = { cwid: leader.cwid, label: leader.interim ? `Interim ${leader.roleLabel.toLowerCase()}` : leader.roleLabel };
  } else if (type === "center") {
    const a = await db.read.orgUnitRoleAssignment.findFirst({
      where: { entityType: "center", entityId: code, role: { roleGroup: "leadership", profileTitle: true } },
      select: { cwid: true, interim: true, role: { select: { label: true } } },
      orderBy: [{ role: { sortOrder: "asc" } }, { sortOrder: "asc" }, { cwid: "asc" }],
    });
    if (a) found = { cwid: a.cwid, label: a.interim ? `Interim ${a.role.label.toLowerCase()}` : a.role.label };
  }
  if (!found) return null;
  const s = (await loadScholars([found.cwid])).get(found.cwid);
  // Never a bare CWID as a name: no scholar row, no leader line.
  return s ? { cwid: s.cwid, name: s.name, label: found.label } : null;
}

export type PortfolioChoices = {
  facets: DataQualityFacets;
  labels: Map<string, string>;
  areas: { id: string; label: string }[];
};

/** `selection` narrows each person facet's counts by the other groups (the
 *  report's rail); omit it for labels only. */
export async function loadPortfolioChoices(
  selection?: { types: readonly string[]; unitValues: readonly string[]; insts: readonly string[] },
): Promise<PortfolioChoices> {
  const [facets, areas] = await Promise.all([
    loadDataQualityFacets(db.read, { selection }),
    db.read.topic.findMany({ select: { id: true, label: true }, orderBy: { label: "asc" } }),
  ]);
  return { facets, labels: unitLabels(facets), areas };
}

/** Scholars matching the lookup text: exact CWID, or a name containing it.
 *  The rail's type-ahead (`/api/edit/reports/translational-portfolio/scholars`). */
export async function lookupScholars(q: string): Promise<PortfolioScholar[]> {
  if (q.length < 2) return [];
  const rows = await db.read.scholar.findMany({
    where: {
      deletedAt: null,
      status: "active",
      OR: [{ cwid: q.toLowerCase() }, { preferredName: { contains: q } }],
    },
    select: { cwid: true, preferredName: true, primaryTitle: true, primaryDepartment: true, slug: true },
    orderBy: { preferredName: "asc" },
    take: 8,
  });
  return rows.map((r) => ({
    cwid: r.cwid,
    name: r.preferredName,
    title: r.primaryTitle,
    department: r.primaryDepartment,
    slug: r.slug,
  }));
}

/** Everything the page draws, in one parallel batch. `forExport` skips the
 *  page-only parts (lookup, the Activities page, the person card). `split`
 *  (the caller's `canSeeT0Substage(session)`): also T0 in two parts and the
 *  "Tests a therapy" counts; off, every query and the result are as before. */
export async function loadPortfolio(
  p: PortfolioParams,
  choices: PortfolioChoices,
  opts: { forExport?: boolean; split?: boolean } = {},
): Promise<PortfolioData> {
  const split = opts.split === true;
  // Filled by `stageCounts` under `grouping:key`: the scope, all of WCM for the
  // download's baseline row, and the table's All of WCM row.
  const pubT0 = split ? new Map<string, T0Split>() : undefined;
  const baseT0 = split && opts.forExport ? new Map<string, T0Split>() : undefined;
  const refT0 = split ? new Map<string, T0Split>() : undefined;
  const grantOpts = split ? { split } : undefined;
  const extra = extraSql(p);
  const ac = articleScope(p);
  const acPicked = articleScope(p, { stages: p.stages });
  // The Scholars list is first / senior authorship, whatever the scope.
  const acScholars = { ...articleScope(p), pos: "either" as const };
  const showScholars = !p.cwid && (opts.forExport || p.view === "scholars");
  // A unit's or area's header counts its scholars whatever list is open.
  const pageState = portfolioState(p);
  const countScholars = showScholars || (!p.cwid && (pageState.kind === "unit" || pageState.kind === "area"));

  // One scholar's or one area's papers: their own index beats driving from the year window.
  const byYear = !p.cwid && p.areas.length === 0;
  // The Scholars list's groupings share one query over its first / senior scope.
  const scholarGroups = [...(countScholars ? (["cwid"] as const) : []), ...(p.by === "area" ? (["areaPeople"] as const) : [])];
  const activityScope: ActivityScope = { from: p.from, to: p.to, types: p.types, units: p.units, insts: p.insts, areas: p.areas };
  const wcmScope: ActivityScope = { ...activityScope, units: [], insts: [] };
  const wcmTrialsWanted = p.units.length > 0 && (opts.forExport || p.act === "trials");
  const wcmGrantsWanted = p.units.length > 0 && (opts.forExport || p.act === "grants");
  const state = pageState;
  // The table's All of WCM row (spec M): every unit, institution and area.
  // An institution narrows "all of WCM" too, so it gets the reference row.
  const needRef = (state.kind !== "wcm" || p.insts.length > 0) && !opts.forExport;
  /** The reference row is a comparison: its failure leaves the page without it. */
  const soft = <T>(x: Promise<T>) =>
    x.catch((err: unknown) => {
      console.error("[translational-portfolio] all-of-WCM reference row failed", err);
      return null;
    });
  const refP = { ...p, units: [], insts: [], areas: [] };
  const refScope: ActivityScope = { ...wcmScope, areas: [] };
  const refGrants = needRef ? soft(loadPortfolioGrants(refScope, grantOpts)) : Promise.resolve(null);
  const refTrials = needRef ? soft(loadPortfolioTrials(refScope)) : Promise.resolve(null);
  const [counts, baselineMap, centers, scholarCounts, person, grants, trials, wcmGrants, wcmTrials, refPubs, refG, refT, leader] = await Promise.all([
    stageCounts(ac, extra, ["all", "year", "area", ...(p.by === "area" ? [] : [p.by])], byYear, undefined, pubT0),
    p.units.length > 0
      ? stageCounts(articleScope(p, { units: [] }), extraSql(p, { insts: false }), ["all"], byYear, undefined, baseT0).then((m) => m.get("all")!)
      : Promise.resolve(null),
    p.by === "center" ? centerSizes() : Promise.resolve(new Map<string, { members: number; departments: number }>()),
    scholarGroups.length > 0
      ? stageCounts(acScholars, extra, scholarGroups, byYear, p.stages.length > 0 ? p.stages : TRANSLATIONAL_STAGES)
      : Promise.resolve(new Map<"cwid" | "areaPeople", Map<string, StageCounts>>()),
    p.cwid && !opts.forExport ? loadScholars([p.cwid]) : Promise.resolve(new Map<string, PortfolioScholar>()),
    loadPortfolioGrants(activityScope, grantOpts),
    loadPortfolioTrials(activityScope),
    // All of WCM: the download's baseline row, and the stage-mix baseline on a unit view
    // (the reference row's own load when no area is set: the same scope).
    // (The reference loads drop institutions as well; the baseline keeps none either.)
    wcmGrantsWanted ? loadPortfolioGrants(wcmScope, grantOpts) : Promise.resolve(null),
    wcmTrialsWanted ? loadPortfolioTrials(wcmScope) : Promise.resolve(null),
    needRef
      ? soft(stageCounts(articleScope(refP), extraSql(refP), ["all"], true, undefined, refT0).then((m) => m.get("all")!.get("all") ?? emptyCounts()))
      : Promise.resolve(null),
    refGrants,
    refTrials,
    // A header nicety: its failure leaves the page without a leader line.
    state.kind === "unit" && !opts.forExport
      ? Promise.resolve()
          .then(() => loadUnitLeader(state.unit))
          .catch((err: unknown) => {
          console.error("[translational-portfolio] unit leader failed", err);
          return null;
        })
      : Promise.resolve(null),
  ]);
  const all = counts.get("all")!;
  const byYearMap = counts.get("year")!;
  const areaMap = counts.get("area")!;
  const tableMap = p.by === "area" ? null : counts.get(p.by)!;
  const byCwid = scholarCounts.get("cwid") ?? new Map<string, StageCounts>();
  // ponytail: with an area filter set, a row's count is within that filter while its link replaces it; rare, left as is.
  const areaPeople = scholarCounts.get("areaPeople") ?? new Map<string, StageCounts>();

  const allCounts = all.get("all") ?? emptyCounts();
  const grantsByYear = stageTally(grants, (g) => g.years);
  const trialsByYear = stageTally(trials, (t) => t.years);
  const trialsByStart = stageTally(trials, (t) => [t.startYear]);
  // The T0 split of one group: publications from the counting query, grants tallied like their stages.
  const grantT0ByYear = split ? t0Tally(grants, (g) => g.years) : null;
  const t0Of = (pubKey: string, grantT0: Map<string, T0Split> | null, key: string): { t0?: T0Pair } =>
    pubT0 && grantT0 ? { t0: { pubs: pubT0.get(pubKey) ?? emptyT0Split(), grants: grantT0.get(key) ?? emptyT0Split() } } : {};
  const years = [];
  for (let y = p.from; y <= p.to; y++)
    years.push({
      year: y,
      counts: byYearMap.get(String(y)) ?? emptyCounts(),
      grants: countsTotal(grantsByYear.get(String(y)) ?? emptyCounts()),
      trials: countsTotal(trialsByYear.get(String(y)) ?? emptyCounts()),
      trialCounts: trialsByYear.get(String(y)) ?? emptyCounts(),
      grantCounts: grantsByYear.get(String(y)) ?? emptyCounts(),
      trialStarts: trialsByStart.get(String(y)) ?? emptyCounts(),
      ...t0Of(`year:${y}`, grantT0ByYear, String(y)),
    });
  const memberships =
    p.by === "div" || p.by === "center"
      ? await loadUnitMemberships(p.by, [...grants, ...trials].flatMap(peopleOf))
      : new Map<string, string[]>();
  const grantsByUnit = stageTally(grants, (g) => unitKeys(g, p.by, memberships));
  const trialsByUnit = stageTally(trials, (t) => unitKeys(t, p.by, memberships));
  const grantT0ByUnit = split ? t0Tally(grants, (g) => unitKeys(g, p.by, memberships)) : null;
  const grantsByCwid = tally(grants, peopleOf);
  const stagedGrantsByCwid = tally(grants.filter((g) => g.stage !== null), peopleOf);
  const trialsByCwid = tally(trials, peopleOf);

  // The unit table.
  const { facets, labels } = choices;
  const parentOf = new Map(facets.departments.flatMap((d) => d.divisions.map((v) => [v.value, d.label] as const)));
  const divCount = new Map(facets.departments.map((d) => [d.value, d.divisions.length]));
  const areaLabel = new Map(choices.areas.map((a) => [a.id, a.label]));
  // ponytail: rows are the units with publications in scope; a unit with only grants or trials is left out (rare).
  const source = p.by === "area" ? areaMap : (tableMap ?? new Map());
  // A row opens that unit's or area's own page: its default tab, its first rows.
  const base = new URLSearchParams(portfolioQueryString({ ...p, page: 1 }));
  for (const k of ["by", "rows", "gaps"]) base.delete(k);
  const table: UnitTableRow[] = [...source].map(([code, counts]) => {
    const href = new URLSearchParams(base);
    let label: string;
    let note = "";
    let noteHref: string | null = null;
    if (p.by === "area") {
      href.delete("area");
      href.append("area", code);
      label = areaLabel.get(code) ?? code;
      const n = countsTotal(areaPeople.get(code) ?? emptyCounts());
      note = `${n.toLocaleString()} scholar${n === 1 ? "" : "s"}`;
      const people = new URLSearchParams(href);
      people.delete("view");
      noteHref = people.toString();
    } else {
      const value = `${p.by}:${code}`;
      href.delete("unit");
      href.append("unit", value);
      label = labels.get(value) ?? code;
      if (p.by === "dept") {
        const n = divCount.get(value) ?? 0;
        note = n > 0 ? `${n} division${n === 1 ? "" : "s"}` : "";
      } else if (p.by === "div") {
        // The facet label is "Division (Department)"; the department goes on the second line.
        note = parentOf.get(value) ?? "";
        if (note) label = label.replace(` (${note})`, "");
      }
      else {
        const c = centers.get(code);
        if (c) note = `${c.members.toLocaleString()} members across ${c.departments} departments`;
      }
    }
    // Gaps are marked in the stage cells, not in the note.
    const gaps = p.by === "area" ? gapStages(counts) : [];
    return {
      key: code,
      counts,
      label,
      href: href.toString(),
      note,
      noteHref,
      gaps,
      grants: countsTotal(grantsByUnit.get(code) ?? emptyCounts()),
      trials: countsTotal(trialsByUnit.get(code) ?? emptyCounts()),
      trialCounts: trialsByUnit.get(code) ?? emptyCounts(),
      grantCounts: grantsByUnit.get(code) ?? emptyCounts(),
      ...t0Of(`${p.by}:${code}`, grantT0ByUnit, code),
    };
  });
  const shownTable = p.by === "area" && p.gaps ? table.filter((r) => r.gaps.length > 0) : table;

  const areaOrder = [...areaMap]
    .sort((a, b) => countsTotal(b[1]) - countsTotal(a[1]) || a[0].localeCompare(b[0]))
    .map(([id]) => id);

  // The Scholars list (unless one scholar is in scope).
  // A surname sort needs every listed scholar's name, not just the page's.
  const sortNames =
    p.sort === "name" && (p.view === "scholars" || opts.forExport)
      ? new Map([...(await loadScholars(rankScholars(byCwid, p.stages).map((r) => r.cwid))).values()].map((s) => [s.cwid, s.name]))
      : undefined;
  const ranked = rankScholars(byCwid, p.stages, p.sort, { grants: grantsByCwid, stagedGrants: stagedGrantsByCwid, trials: trialsByCwid, names: sortNames });
  const pageCwids = opts.forExport
    ? ranked.length <= SCHOLAR_EXPORT_CAP
      ? ranked.map((r) => r.cwid)
      : []
    : showScholars
      ? ranked.slice((p.page - 1) * PORTFOLIO_PAGE_SIZE, p.page * PORTFOLIO_PAGE_SIZE).map((r) => r.cwid)
      : [];
  const listPage = <T>(items: T[]) =>
    opts.forExport ? [] : items.slice((p.page - 1) * PORTFOLIO_PAGE_SIZE, p.page * PORTFOLIO_PAGE_SIZE);
  // The Grants and Trials lists follow the stage pick, as the Publications list does.
  const inPick = <T extends { stage: TranslationalStage | null }>(items: T[]) =>
    p.stages.length > 0 ? items.filter((x) => x.stage !== null && p.stages.includes(x.stage)) : items;
  const listedGrants = inPick(grants);
  const listedTrials = inPick(trials);
  const grantPage = p.view === "grants" ? listPage(listedGrants) : [];
  const trialPage = p.view === "trials" ? listPage(listedTrials) : [];
  const [people, works, personWorks, activities, listPeople] = await Promise.all([
    loadScholars(pageCwids),
    opts.forExport ? Promise.resolve(new Map<string, RecentWork[]>()) : recentWorks(p, pageCwids, 3),
    p.cwid && !opts.forExport ? recentWorks(p, [p.cwid], 3) : Promise.resolve(new Map<string, RecentWork[]>()),
    opts.forExport || p.view !== "activities" || p.cwid ? Promise.resolve([]) : activityPage(p, acPicked, extra),
    loadListNames([...new Set([...grantPage, ...trialPage].flatMap(peopleOf))]),
  ]);
  const withNames = <T extends { people: { cwid: string }[] }>(rows: T[]) =>
    rows.map((r) => ({ ...r, names: new Map(r.people.map((x) => [x.cwid, listPeople.get(x.cwid.toLowerCase()) ?? x.cwid])) }));
  const rankedPage = ranked.filter((r) => pageCwids.includes(r.cwid));
  const personRow = p.cwid ? person.get(p.cwid) : undefined;
  // One area's neighbours: the area counts are already within its papers.
  const areaTotal = countsTotal(allCounts);
  const overlap =
    state.kind === "area" && areaTotal > 0
      ? [...areaMap]
          .filter(([id]) => id !== state.area)
          .map(([id, c]) => ({ id, label: areaLabel.get(id) ?? id, n: countsTotal(c) }))
          .sort((a, b) => b.n - a.n || a.label.localeCompare(b.label))
          .slice(0, 3)
          .map(({ id, label, n }) => ({ id, label, share: Math.round((n / areaTotal) * 100) }))
      : [];

  const allT0 = (items: PortfolioGrant[]) => t0Tally(items, () => ["all"]).get("all") ?? emptyT0Split();
  const scopeT0: T0Pair | null = pubT0 ? { pubs: pubT0.get("all:all") ?? emptyT0Split(), grants: allT0(grants) } : null;
  return {
    all: allCounts,
    grants: grants.length,
    trials: trials.length,
    byYear: years,
    ...(scopeT0
      ? {
          t0: {
            ...scopeT0,
            // As `baseline` and `baselineActivities` below: all of WCM on a unit view, else the scope's own.
            baseline: opts.forExport
              ? { pubs: baselineMap ? (baseT0?.get("all:all") ?? emptyT0Split()) : scopeT0.pubs, grants: wcmGrants ? allT0(wcmGrants) : scopeT0.grants }
              : null,
          },
        }
      : {}),
    baseline: baselineMap ? (baselineMap.get("all") ?? emptyCounts()) : allCounts,
    baselineActivities: opts.forExport ? { grants: (wcmGrants ?? grants).length, trials: (wcmTrials ?? trials).length } : null,
    trialStages: { all: stageCountsOfItems(trials), baseline: stageCountsOfItems(wcmTrials ?? trials) },
    grantStages: { all: stageCountsOfItems(grants), baseline: stageCountsOfItems(wcmGrants ?? grants) },
    table: sortTableRows(
      shownTable,
      p.stages,
      p.act === "trials" ? (r) => r.trialCounts : p.act === "grants" ? (r) => r.grantCounts : undefined,
      p.tsort,
    ),
    areaOrder,
    scholars: {
      total: ranked.length,
      rows: rankedPage.flatMap((r) => {
        const s = people.get(r.cwid);
        return s
          ? [
              {
                ...s,
                n: r.n,
                counts: r.counts,
                works: works.get(r.cwid) ?? [],
                grants: grantsByCwid.get(r.cwid) ?? 0,
                trials: trialsByCwid.get(r.cwid) ?? 0,
              },
            ]
          : [];
      }),
    },
    person: personRow ? { ...personRow, works: personWorks.get(personRow.cwid) ?? [] } : null,
    page: {
      state,
      reference:
        refPubs && refG && refT
          ? {
              pubs: refPubs,
              grants: stageCountsOfItems(refG),
              trials: stageCountsOfItems(refT),
              ...(refT0 ? { t0: { pubs: refT0.get("all:all") ?? emptyT0Split(), grants: allT0(refG) } } : {}),
            }
          : null,
      leader,
      scholarCount: rankScholars(byCwid, []).length,
      overlap,
    },
    activities: {
      total: p.stages.length > 0 ? countsIn(allCounts, p.stages) : countsTotal(allCounts),
      pmids: activities,
    },
    grantList: { total: listedGrants.length, rows: withNames(grantPage) },
    trialList: { total: listedTrials.length, rows: withNames(trialPage) },
  };
}

/** One page of the Activities list's pmids, newest first. Walks publications
 *  down the `(year)` index and probes the scope per row (a correlated EXISTS,
 *  NO_SEMIJOIN so it isn't materialized), stopping once the page is full:
 *  ~3 ms instead of ~3 s for grouping the whole scope (staging). */
async function activityPage(p: PortfolioParams, ac: ArticleCountParams, extra: Prisma.Sql): Promise<string[]> {
  const { fromWhere } = scopeSql(ac, extra);
  const raw = await db.read.$queryRaw<{ pmid: string }[]>`
    SELECT q.pmid FROM publication q
     WHERE q.year BETWEEN ${p.from} AND ${p.to}
       AND EXISTS (SELECT /*+ NO_SEMIJOIN() */ 1 ${fromWhere} AND pa.pmid = q.pmid)
     ORDER BY q.year DESC, q.pmid DESC
     LIMIT ${PORTFOLIO_PAGE_SIZE} OFFSET ${(p.page - 1) * PORTFOLIO_PAGE_SIZE}`;
  return raw.map((r) => r.pmid);
}

/** Report 8's params for the Activities rows (`loadArticleList`): the stage
 *  pick plus the area / scholar clauses and the page's pmids. */
export function activityListScope(
  p: PortfolioParams,
  pmids: string[],
): { params: ArticleCountParams; extra: Prisma.Sql } {
  return {
    params: articleScope(p, { stages: p.stages }),
    extra: Prisma.sql`${extraSql(p)} AND p.pmid IN (${Prisma.join(pmids.length > 0 ? pmids : [""])})`,
  };
}

// ---------------------------------------------------------------------------
// Side panel lists (revision spec, Hover and click).
// ---------------------------------------------------------------------------

export const PORTFOLIO_ITEM_KINDS = ["papers", "grants", "trials"] as const;
export type PortfolioItemKind = (typeof PORTFOLIO_ITEM_KINDS)[number];

/** One row of a side-panel list: what the panel draws, nothing more. */
export type PortfolioItemRow =
  | { kind: "paper"; id: string; title: string; journal: string | null; year: number; stage: TranslationalStage | null; href: string | null; areas?: PaperArea[] } & ItemLabels
  | { kind: "grant"; id: string; title: string; meta: string; people: string; stage: TranslationalStage | null } & ItemLabels
  | { kind: "trial"; id: string; title: string; nct: string | null; meta: string; people: string; href: string | null };

/** A T0 item's part and the "Tests a therapy" marker: only on rows served to a
 *  viewer who can see the T0 split (`PortfolioItemSplit`). */
type ItemLabels = { part?: T0Part | null; therapy?: boolean };

/**
 * What the items route passes for a viewer who can see the T0 split
 * (`canSeeT0Substage`), and only for them: the rows then carry their part and
 * marker, and the list can be narrowed to one T0 part (`part`; "mech" keeps the
 * T0 items with no label, as the bar draws them) or to the T0 and T1 items that
 * test a therapy (`therapy`). One at a time: a part wins. Trials have neither.
 */
export type PortfolioItemSplit = { part?: T0Substage | null; therapy?: boolean };

/** `part=` as the items route reads it. */
export const parseT0Part = (v: string | null): T0Substage | null => T0_SUBSTAGES.find((k) => k === v) ?? null;

const span = (a: number | string, b: number | string | null) => `${a}–${b ?? ""}`;

/** A grant as a panel row; `people` is the investigators line. */
export function grantItemRow(g: PortfolioGrant, people: string): PortfolioItemRow {
  return {
    kind: "grant",
    id: g.key,
    title: g.title,
    meta: [g.funder, g.awardNumber, span(g.start.slice(0, 4), g.end.slice(0, 4))].filter(Boolean).join(" · "),
    people,
    stage: g.stage,
    ...(g.part !== undefined ? { part: g.part, therapy: g.therapy } : {}),
  };
}

/** A trial as a panel row; `people` is the principal investigators line. */
export function trialItemRow(t: PortfolioTrial, people: string): PortfolioItemRow {
  const status = t.status ? t.status.charAt(0) + t.status.slice(1).toLowerCase() : null;
  return {
    kind: "trial",
    id: t.key,
    title: t.title,
    nct: t.nct,
    // The NCT number is drawn as a link, ahead of this line.
    meta: [t.nct ? null : `Protocol ${t.protocolNumber}`, t.trialPhase, status, span(t.startYear, t.endYear)].filter(Boolean).join(" · "),
    people,
    href: t.nct ? `https://clinicaltrials.gov/study/${t.nct}` : null,
  };
}

/** "Name (PI), Name (Co-PI)": each investigator once, their first role. */
function investigatorLine(people: { cwid: string; role: string }[], names: ReadonlyMap<string, string>, roles: boolean): string {
  const seen = new Map<string, string>();
  for (const x of people) if (!seen.has(x.cwid)) seen.set(x.cwid, x.role);
  return [...seen].map(([cwid, role]) => {
    const name = names.get(cwid.toLowerCase()) ?? cwid;
    return roles ? `${name} (${role})` : name;
  }).join(", ");
}

/** A stage's share moving this many points between the first and last full
 *  year opens its year rows and says so (spec M). */
export const MIX_MOVE_POINTS = 8;

/**
 * Stage mix's one-line trend (spec J4) over the FULL years (before
 * `thisYear`) with something staged: the stages that moved `MIX_MOVE_POINTS`
 * or more between the first and last of them ("Moving: …"), else the range
 * each stage and the stage-assigned share kept ("Steady each year: …").
 * Neutral wording: a later stage is not a better one. null under two full years.
 */
export function mixTrend(
  rows: readonly { year: number; counts: StageCounts }[],
  thisYear: number,
  label: (k: TranslationalStage) => string,
  opts: { steady: string; assigned: string },
): { text: string; moving: boolean } | null {
  const full = rows.filter((r) => r.year < thisYear && stagedTotal(r.counts) > 0);
  if (full.length < 2) return null;
  const keys = TRANSLATIONAL_STAGES.filter((k) => full.some((r) => r.counts[k] > 0));
  const share = (r: (typeof full)[number], k: TranslationalStage) => Math.round(exactStagedShares(r.counts)[k]);
  const [a, b] = [full[0]!, full[full.length - 1]!];
  const moved = keys.filter((k) => Math.abs(share(b, k) - share(a, k)) >= MIX_MOVE_POINTS);
  if (moved.length > 0)
    return {
      moving: true,
      text: `Moving: ${moved
        .map((k, i) => (i === 0 ? `${label(k)} ${share(a, k)}% in ${a.year} to ${share(b, k)}% in ${b.year}` : `${label(k)} ${share(a, k)}% to ${share(b, k)}%`))
        .join(", ")} (full years)`,
    };
  const range = (xs: number[]) => {
    const [lo, hi] = [Math.min(...xs), Math.max(...xs)];
    return lo === hi ? `${lo}%` : `${lo}–${hi}%`;
  };
  return {
    moving: false,
    text: `${opts.steady}: ${[
      ...keys.map((k) => `${label(k)} ${range(full.map((r) => share(r, k)))}`),
      `${opts.assigned} ${range(full.map((r) => Math.round(stageAssignedShare(r.counts))))}`,
    ].join(", ")}`,
  };
}

/**
 * One page of the list a count opens: the papers, grants or trials of `p`'s
 * scope, in the picked stages (with `staged` and no pick, the four T stages:
 * a "staged papers" count). With `p.cwid`, that scholar's first- or
 * senior-author papers, and the grants and trials they are on. `total` is
 * the count the clicked number shows, from the same scope. `byStart`: trials
 * that START in the years, as Stage mix's trial year rows count them.
 * `split`: see `PortfolioItemSplit`; absent, the queries and rows are as before.
 */
export async function loadPortfolioItems(
  p: PortfolioParams,
  kind: PortfolioItemKind,
  staged = false,
  byStart = false,
  split?: PortfolioItemSplit,
): Promise<{ total: number; pageSize: number; rows: PortfolioItemRow[] }> {
  const pageSize = PORTFOLIO_PAGE_SIZE;
  const part = split?.part ?? null;
  const therapy = !part && split?.therapy === true;
  // A part is within T0; the marker is counted at T0 and T1 (the picked ones of the two, else both).
  const narrowStages: TranslationalStage[] | null = part
    ? ["T0"]
    : therapy
      ? ((own) => (own.length > 0 ? own : (["T0", "T1"] as TranslationalStage[])))(p.stages.filter((k) => k === "T0" || k === "T1"))
      : null;
  if (kind === "papers") {
    const stages = narrowStages ?? (p.stages.length > 0 ? p.stages : staged ? [...TRANSLATIONAL_STAGES] : []);
    const q = { ...p, stages };
    const extra = extraSql(q);
    const narrow =
      part === "animal"
        ? Prisma.sql`${extra} AND p.in_vivo = 1`
        : part === "mech"
          ? Prisma.sql`${extra} AND (p.in_vivo = 0 OR p.in_vivo IS NULL)`
          : therapy
            ? Prisma.sql`${extra} AND p.therapeutic_intervention = 1`
            : extra;
    const t0 = split ? new Map<string, T0Split>() : undefined;
    const [counts, pmids] = await Promise.all([
      stageCounts(articleScope(q), extra, ["all"], !q.cwid && q.areas.length === 0, undefined, t0),
      activityPage(q, articleScope(q, { stages }), narrow),
    ]);
    const all = counts.get("all")!.get("all") ?? emptyCounts();
    const allT0 = t0?.get("all:all") ?? emptyT0Split();
    // The labels of the page's papers, for their tags (`loadArticleList` is report 8's and has none).
    const labels = new Map(
      (split && pmids.length > 0
        ? await db.read.$queryRaw<{ pmid: string; iv: unknown; ti: unknown }[]>`
            SELECT pmid, in_vivo AS iv, therapeutic_intervention AS ti FROM publication WHERE pmid IN (${Prisma.join(pmids)})`
        : []
      ).map((r) => [r.pmid, r]),
    );
    const { params, extra: listExtra } = activityListScope(q, pmids);
    const order = new Map(pmids.map((id, i) => [id, i]));
    const rows = pmids.length === 0 ? [] : (await loadArticleList(params, { extra: listExtra })).sort((a, b) => (order.get(a.pmid) ?? 0) - (order.get(b.pmid) ?? 0));
    const areas = await loadPaperAreas(rows.map((a) => a.pmid));
    return {
      total:
        part === "animal"
          ? allT0.parts.animal
          : part === "mech"
            ? allT0.parts.mech + allT0.parts.unlabelled
            : therapy
              ? stages.reduce((n, k) => n + (k === "T0" || k === "T1" ? allT0.therapy[k] : 0), 0)
              : stages.length > 0
                ? countsIn(all, stages)
                : countsTotal(all),
      pageSize,
      rows: rows.map((a) => ({
        kind: "paper" as const,
        id: a.pmid,
        title: (a.title ?? "").trim().replace(/\.+$/, ""),
        journal: a.journal,
        year: a.year,
        stage: a.stage,
        href: a.id.href,
        areas: areas.get(a.pmid) ?? [],
        ...(split ? { part: t0PartOf(a.stage, substageFlag(labels.get(a.pmid)?.iv)), therapy: substageFlag(labels.get(a.pmid)?.ti) === true } : {}),
      })),
    };
  }
  const scope: ActivityScope = { from: p.from, to: p.to, types: p.types, units: p.units, insts: p.insts, areas: p.areas };
  const all: (PortfolioGrant | PortfolioTrial)[] =
    kind === "grants" ? await loadPortfolioGrants(scope, split ? { split: true } : undefined) : await loadPortfolioTrials(scope);
  const who = p.cwid?.toLowerCase();
  // Grants only: a trial has no part and no marker.
  const grantStages = kind === "grants" ? narrowStages : null;
  const kept = all.filter(
    (x) =>
      (!who || peopleOf(x).some((c) => c.toLowerCase() === who)) &&
      (grantStages
        ? x.stage !== null &&
          grantStages.includes(x.stage) &&
          (part ? ((x as PortfolioGrant).part === "animal") === (part === "animal") : (x as PortfolioGrant).therapy === true)
        : p.stages.length === 0 || (x.stage !== null && p.stages.includes(x.stage))) &&
      (!byStart || kind !== "trials" || ((x as PortfolioTrial).startYear >= p.from && (x as PortfolioTrial).startYear <= p.to)),
  );
  const page = kept.slice((p.page - 1) * pageSize, p.page * pageSize);
  const names = await loadListNames([...new Set(page.flatMap(peopleOf))]);
  return {
    total: kept.length,
    pageSize,
    rows: page.map((x) =>
      kind === "grants"
        ? grantItemRow(x as PortfolioGrant, investigatorLine(x.people, names, true))
        : trialItemRow(x as PortfolioTrial, investigatorLine(x.people, names, false)),
    ),
  };
}

// ---------------------------------------------------------------------------
// Download.
// ---------------------------------------------------------------------------

export const COUNTING_RULE =
  "Research articles only: reviews, editorials, letters, book chapters and errata are left out. Each publication counts once, however many matching authors it has. Only ReCiter-confirmed authorships of active scholars count; department, division (including hand-added division members) and center membership are the scholar's current values, the rule report 8 uses. A research area is a publication's ReciterAI area score of 0.3 or more, as on the research area pages.";


export const GAP_RULE = `A research area has a gap at a stage that holds under ${GAP_SHARE}% of its publications with a stage. Only areas with at least ${MIN_AREA_SIZE} publications with a stage are checked.`;

export const SCHOLAR_RULE = `The Scholars list counts publications where the scholar is first or senior author and lists only scholars with at least ${MIN_SCHOLAR_ACTIVITIES}, ordered by count.`;

export function describePortfolioCriteria(
  p: PortfolioParams,
  choices: PortfolioChoices,
  generatedAt: Date,
  /** The download carries the T0 split (its viewer can see it): say what the extra columns are. */
  split = false,
): [string, string][] {
  const areas = p.areas.length > 0 ? p.areas.map((id) => choices.areas.find((a) => a.id === id)?.label ?? id).join("; ") : "All";
  return [
    ["Report", "26. Translational portfolio"],
    ["Generated", generatedAt.toISOString()],
    ...personFilterCriteria({ types: p.types, unitValues: p.units }, choices.labels, (r) => formatRoleCategory(r) ?? ""),
    ["Years", `${p.from}–${p.to} (calendar year of publication)`],
    ["Research area", areas],
    ["Primary institution", p.insts.length > 0 ? p.insts.map(institutionDisplayName).join("; ") : "All"],
    ...(p.gaps && p.by === "area" ? ([["Research areas listed", "Only areas with a gap"]] as [string, string][]) : []),
    ["Gap rule", GAP_RULE],
    ["Translational stage", p.stages.length > 0 ? p.stages.map(translationalStageDisplay).join("; ") : "All"],
    ["Scholar", p.cwid ?? "All (first or senior author when one scholar is chosen)"],
    ["Record type", "Research articles, grants and clinical trials. Each has its own stages, and the stage filter applies to all three lists."],
    ["Stages shown on the page", STAGE_ACTIVITY_LABELS[p.act]],
    ["Counting rule", COUNTING_RULE],
    ["Stage rule", `${STAGE_RULE} How many have a stage is shown separately, as Stage assigned.`],
    ["Scholars rule", SCHOLAR_RULE],
    ["Grant rule", GRANT_RULE],
    ["Trial rule", TRIAL_RULE],
    ["Trial stage rule", TRIAL_STAGE_RULE],
    ["Grant stage rule", GRANT_STAGE_RULE],
    ...(p.areas.length > 0 ? ([["Grants and trials under an area", ACTIVITY_AREA_RULE]] as [string, string][]) : []),
    ...(split
      ? ([
          ...T0_SUBSTAGES.map((k) => [`T0: ${T0_SUBSTAGE_LABELS[k]}`, T0_SUBSTAGE_DEFINITIONS[k]]),
          [THERAPY_LABEL, THERAPY_DEFINITION],
          ["T0 parts and Tests a therapy", `${T0_SUBSTAGE_LIMIT} A T0 item with no label is counted as not labelled. ${T0_SUBSTAGE_INTERNAL_NOTE}`],
        ] as [string, string][])
      : []),
  ];
}

const bucketHeads = () => STAGE_BUCKETS.map((k) => (k === "none" ? NO_STAGE_LABEL : translationalStageDisplay(k)));
/** Trials, then grants, by stage, after their counts: separate series, never in the publication shares. */
const seriesHeads = (series: string) => STAGE_BUCKETS.map((k) => `${series}: ${k === "none" ? NO_STAGE_LABEL : k.replace("-", "–")}`);
const trialHeads = () => seriesHeads("Trials");
const grantHeads = () => seriesHeads("Grants");
/** The page's figures beside the counts: Stage assigned, then each stage's
 *  share of the staged publications (whole percents, as the page rounds them). */
const shareHeads = () => ["Stage assigned (%)", ...TRANSLATIONAL_STAGES.map((k) => `${k.replace("-", "–")} share of staged (%)`)];
const shareCells = (c: StageCounts) => {
  const s = stagedShares(c);
  return [Math.round(stageAssignedShare(c)), ...TRANSLATIONAL_STAGES.map((k) => s[k])];
};
/** The T0 split's columns, last on a row and only in a download whose viewer can
 *  see the split: T0 by part (not labelled apart, so the three add up to T0), then
 *  the "Tests a therapy" counts at T0 and T1; publications, then grants. */
const t0Heads = () =>
  ["Publications", "Grants"].flatMap((series) => [
    ...T0_SUBSTAGES.map((k) => `${series}: T0 ${T0_SUBSTAGE_LABELS[k]}`),
    `${series}: T0 not labelled`,
    `${series}: T0 ${THERAPY_LABEL}`,
    `${series}: T1 ${THERAPY_LABEL}`,
  ]);
const t0Cells = (t: T0Pair | null | undefined): (number | string)[] =>
  [t?.pubs, t?.grants].flatMap<number | string>((s) => (s ? [s.parts.mech, s.parts.animal, s.parts.unlabelled, s.therapy.T0, s.therapy.T1] : ["", "", "", "", ""]));

export async function buildPortfolioWorkbook(
  p: PortfolioParams,
  choices: PortfolioChoices,
  data: PortfolioData,
  generatedAt: Date,
): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const counts = (c: StageCounts) => STAGE_BUCKETS.map((k) => c[k]);
  // Empty unless the data carries the T0 split: the sheets are then exactly as before.
  const split = data.t0 !== undefined;
  const t0Head = split ? t0Heads() : [];
  const t0Row = (t: T0Pair | null | undefined) => (split ? t0Cells(t) : []);

  const years = wb.addWorksheet("By year");
  years.addRow(["Year", "Publications", ...bucketHeads(), ...shareHeads(), "Grants", "Clinical trials", ...trialHeads(), ...grantHeads(), ...t0Head]);
  boldRow(years, 1);
  for (const r of data.byYear)
    years.addRow([
      r.year,
      countsTotal(r.counts),
      ...counts(r.counts),
      ...shareCells(r.counts),
      r.grants,
      r.trials,
      ...counts(r.trialCounts),
      ...counts(r.grantCounts),
      ...t0Row(r.t0),
    ]);
  // A grant or trial active in several years counts once in the total.
  years.addRow([
    "Total",
    countsTotal(data.all),
    ...counts(data.all),
    ...shareCells(data.all),
    data.grants,
    data.trials,
    ...counts(data.trialStages.all),
    ...counts(data.grantStages.all),
    ...t0Row(data.t0),
  ]);
  boldRow(years, years.rowCount);

  const table = wb.addWorksheet(UNIT_TABS[p.by].label);
  table.addRow([
    UNIT_TABS[p.by].head,
    "Note",
    "Gaps",
    "Publications",
    ...bucketHeads(),
    ...shareHeads(),
    "Grants",
    "Clinical trials",
    ...trialHeads(),
    ...grantHeads(),
    ...t0Head,
  ]);
  boldRow(table, 1);
  table.addRow([
    "All of Weill Cornell Medicine",
    "Baseline",
    "",
    countsTotal(data.baseline),
    ...counts(data.baseline),
    ...shareCells(data.baseline),
    data.baselineActivities?.grants ?? "",
    data.baselineActivities?.trials ?? "",
    ...counts(data.trialStages.baseline),
    ...counts(data.grantStages.baseline),
    ...t0Row(data.t0?.baseline),
  ]);
  for (const r of data.table)
    table.addRow([
      r.label,
      r.note,
      r.gaps.map((s) => s.replace("-", "–")).join(", "),
      countsTotal(r.counts),
      ...counts(r.counts),
      ...shareCells(r.counts),
      r.grants,
      r.trials,
      ...counts(r.trialCounts),
      ...counts(r.grantCounts),
      ...t0Row(r.t0),
    ]);
  table.getColumn(1).width = 44;
  table.getColumn(2).width = 40;

  const people = wb.addWorksheet("Scholars");
  if (p.cwid) {
    people.addRow(["One scholar is in scope; the Scholars list does not apply."]);
  } else if (data.scholars.total > SCHOLAR_EXPORT_CAP) {
    // Policy: a scholar list over the cap is not exported at all, never cut.
    people.addRow([
      `Omitted: ${data.scholars.total.toLocaleString()} scholars is more than the ${SCHOLAR_EXPORT_CAP} a download may list. Narrow the filters to include them.`,
    ]);
  } else {
    people.addRow(["Name", "CWID", "Title", "Department", "Count", ...TRANSLATIONAL_STAGES.map(translationalStageDisplay), "Grants", "Clinical trials"]);
    boldRow(people, 1);
    for (const r of data.scholars.rows)
      people.addRow([r.name, r.cwid, r.title, r.department, r.n, ...TRANSLATIONAL_STAGES.map((s) => r.counts[s]), r.grants, r.trials]);
  }
  people.getColumn(1).width = 34;

  addCriteriaSheet(wb, split ? describePortfolioCriteria(p, choices, generatedAt, true) : describePortfolioCriteria(p, choices, generatedAt));
  return workbookBuffer(wb);
}
