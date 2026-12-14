/**
 * Two doors into report 27 ("Downstream reach"): a block on a scholar's
 * Bibliometrics tab and a tile on report 26 (Translational portfolio). Neither
 * has a number of its own. Each number is counted by report 27's loader under
 * the params its link carries, so it is the length of the list the link opens
 * (the plan's rule: no number without its list).
 *
 * How that is kept true:
 *   - the params are built, written as a query string (`reachQueryString`) and
 *     parsed back (`parseReachParams`); the count runs under what came back.
 *     A filter the URL cannot carry (`expressible`) means no block or tile;
 *   - the report is open to every unit for anyone who can open it, so the
 *     count under the link's params is the same for every viewer;
 *   - nothing is shown unless the viewer can open the report
 *     (`canViewDownstreamReachReport`: the flag, and report 24's gate).
 *
 * Server-only (`@/lib/db`).
 */
import { db } from "@/lib/db";
import {
  canViewDownstreamReachReport,
  hasReachSplit,
  listedFor,
  loadReach,
  loadReachCounts,
  papersByType,
  parseReachParams,
  REACH_TYPE_LABEL,
  REACH_SUBS,
  REACH_TYPES,
  reachGroupOf,
  reachInstSql,
  reachLinks,
  reachPubSql,
  reachQueryString,
  reachSubLabel,
  resolveReachParams,
  tickedTypes,
  type ReachParams,
  type ReachSub,
  type ReachType,
} from "@/lib/edit/downstream-reach-report";
import { policyScopeSql } from "@/lib/edit/policy-citations-report";
import { canSeeT0Substage, T0_SUBSTAGE_LABELS, T0_SUBSTAGE_STAGE_KEYS, T0_SUBSTAGES } from "@/lib/edit/t0-substage";
import type { PortfolioParams } from "@/lib/edit/translational-portfolio-report";

type SessionLike = Parameters<typeof canViewDownstreamReachReport>[0];

/** Report 27 by its number, the permanent link: the page redirects to the
 *  report's current address and keeps the query string. */
export const REACH_REPORT_PATH = "/edit/reports/27";
const reachHref = (qs: string) => `${REACH_REPORT_PATH}?${qs}`;

/** The params as the report will read them off the link, or null when the
 *  link cannot carry them (a value the report's parser drops). */
function expressible(want: ReachParams): ReachParams | null {
  const qs = reachQueryString(want);
  const got = parseReachParams(new URLSearchParams(qs));
  return reachQueryString(got) === qs ? got : null;
}

/** The report's own defaults for everything a door does not set. */
const base = (): ReachParams => parseReachParams(new URLSearchParams());

// ---------------------------------------------------------------------------
// The Bibliometrics tab's block
// ---------------------------------------------------------------------------

export type ScholarReachLine = {
  type: ReachType;
  /** "Clinical studies", "Registered trials"…. */
  label: string;
  /** The scholar's publications cited by at least one document of this type. */
  papers: number;
  /** Report 27's Publications view listing exactly those publications. */
  href: string;
};

export type ScholarReach = {
  /** One line per citing type, in the report's order; a zero is a line too. */
  lines: ScholarReachLine[];
  /** What the block counts, in the words the tab shows. */
  note: string;
};

/** The block's scope, stated: it is what every link in it carries. */
export const SCHOLAR_REACH_NOTE =
  "Counts every publication this scholar is a confirmed author of: any publication type, translational stage, author position and year. A publication counts when at least one document of that kind cites it. Clinical studies and registered trials by the publication's own authors are not counted. Each number opens its list in the Downstream reach report.";

/** The scope of the block: one scholar of any person type (`type=any`, not
 *  the report's full-time faculty default, so a postdoc's links are not
 *  empty), every stage, any author position, all years, the authors' own work
 *  left out (the report's default). */
export function scholarReachParams(cwid: string): ReachParams | null {
  return expressible({ ...base(), types: [], people: [cwid], stages: [], from: null, to: null });
}

/**
 * The block for one scholar: a line per citing type (`REACH_TYPES`, five), so
 * "nothing cites this work" (all zeros, each still a link to its empty list,
 * as the report's own tiles are) reads differently from "not shown to you".
 * null only when the flag is off or the viewer cannot open report 27.
 */
export async function loadScholarReach(cwid: string, session: SessionLike): Promise<ScholarReach | null> {
  if (!(await canViewDownstreamReachReport(session))) return null;
  const want = scholarReachParams(cwid);
  if (!want) return null;
  const params = await resolveReachParams(want);
  const papers = papersByType(await loadReachCounts(params));
  const links = reachLinks(params);
  const lines = REACH_TYPES.map((t) => ({
    type: t,
    label: REACH_TYPE_LABEL[t],
    papers: papers[t],
    href: reachHref(links.type(t)),
  }));
  return { lines, note: SCHOLAR_REACH_NOTE };
}

// ---------------------------------------------------------------------------
// The portfolio report's tile
// ---------------------------------------------------------------------------

/** One part of the tile's `cited` (report 27's headline split line). */
export type PortfolioReachPart = {
  sub: ReachSub;
  /** "cited by guidelines and policy, registered trials or patents", "cited by clinical studies only". */
  label: string;
  papers: number;
  /** Report 27's Publications view listing exactly those papers (`sub`). */
  href: string;
};

export type PortfolioReachTile = {
  /** T0 and T1 publications in the page's filters cited downstream: report
   *  27's reach group (clinical studies, trials, guidelines or patents; a
   *  paper cited only by systematic reviews is not in it). */
  cited: number;
  /** `cited` in report 27's two parts (Paul, 2026-11-30), guidelines, trials
   *  or patents first; they sum to `cited`. */
  parts: PortfolioReachPart[];
  /** Every T0 and T1 publication in the page's filters. */
  total: number;
  /** Report 27's Publications view listing the `cited` ones (the reach group). */
  citedHref: string;
  /** Report 27's listing of every publication in scope: the `total` ones. */
  totalHref: string;
  /** Report 27 under the same filters, as it opens (spec J3's "Open in Downstream reach"). */
  openHref: string;
  /** `cited` and `total` by T0 part, then T1: only when asked for (`byPart`)
   *  and the viewer can see the T0 split. The rows sum to the headline. */
  byPart?: PortfolioReachStageRow[];
};

/** One row under the tile's headline: a T0 part or T1, cited of total, each a
 *  list in report 27 (`stage=T0-mech`, `stage=T0-animal`, `stage=T1`). */
export type PortfolioReachStageRow = {
  key: "mech" | "animal" | "T1";
  /** "T0 Mechanism and discovery", "T0 Animal models", "T1". */
  label: string;
  cited: number;
  total: number;
  citedHref: string;
  totalHref: string;
};

/**
 * Report 26's filters as report 27 params: the same units, years and research
 * area, stages T0 and T1, every citing type (report 27's rule). Each portfolio filter has a
 * report 27 form:
 *   - `type` (person type): the same values, and none picked is every type
 *     on both (`type=any`); both reports open on full-time faculty, so the
 *     tile counts the people the page does. One scholar (`cwid`, the scholar
 *     page's line) is every type, as on the Bibliometrics block, so a
 *     postdoc's line is not empty;
 *   - `unit` (department, division, center): the same who-filter vocabulary;
 *   - `from` / `to`: calendar year of publication (`basis=cy`);
 *   - `area` (several): the same clause on `publication_topic`, a paper in
 *     any of them;
 *   - `inst` (several): the primary affiliation, the same clause on the
 *     scholar, any of them, ANDed with the units as on report 26;
 *   - `cwid`: that scholar's first- or senior-author publications
 *     (`person` plus `pos=either`);
 *   - record type: both reports count publications only.
 * The page's stage pick is not carried: the tile is about T0 and T1 whatever
 * is picked, as the page's own totals ignore the pick. null when the link
 * cannot carry a value (`expressible`).
 */
export function portfolioReachParams(p: PortfolioParams): ReachParams | null {
  return expressible({
    ...base(),
    types: p.cwid ? [] : p.types,
    units: p.units,
    people: p.cwid ? [p.cwid] : [],
    positions: p.cwid ? ["first", "last"] : [],
    basis: "cy",
    from: p.from,
    to: p.to,
    areas: p.areas,
    insts: p.insts,
    stages: ["T0", "T1"],
  });
}

/**
 * The tile for the page's filters, or null: the flag is off, the viewer
 * cannot open report 27, or a filter has no report 27 form. Both reports show
 * every unit to anyone who can open them, so the tile counts what the page
 * around it does.
 *
 * `byPart` (report 26's own page): also the three rows under the headline, for
 * a viewer who can see the T0 split (`canSeeT0Substage`); for anyone else, and
 * without it, the tile and its queries are as before. A T0 publication with no
 * label counts with Mechanism and discovery, as on Stage mix, so the two T0
 * rows add up to T0 and report 27's `stage=T0-mech` must list them too.
 */
export async function loadPortfolioReachTile(
  p: PortfolioParams,
  session: SessionLike,
  opts: { byPart?: boolean } = {},
): Promise<PortfolioReachTile | null> {
  if (!(await canViewDownstreamReachReport(session))) return null;
  const want = portfolioReachParams(p);
  if (!want) return null;
  const params = await resolveReachParams(want);
  const split = opts.byPart === true && canSeeT0Substage(session);
  const t0 = { ...params, stages: ["T0" as const] };
  // ponytail: with the split, the cited rows are read a second time (`loadReach` reads them too and
  // returns only their totals). One exported per-stage fold in the report's loader would save the query.
  const [data, cited, animal] = await Promise.all([
    loadReach(params, { views: [], limit: 0 }),
    split ? loadReachCounts(params) : null,
    // Every T0 publication in scope (`loadScopeTotal`'s query, one row each) with its in-vivo label.
    split
      ? db.read.$queryRaw<{ pmid: string; a: unknown }[]>`
    SELECT STRAIGHT_JOIN p.pmid AS pmid, MAX(p.in_vivo) AS a
      FROM publication p
      JOIN publication_author pa ON pa.pmid = p.pmid
      JOIN scholar s ON s.cwid = pa.cwid
     WHERE ${policyScopeSql(t0)} ${reachInstSql(t0)}
       ${reachPubSql(t0)}
     GROUP BY p.pmid`
      : null,
  ]);
  const links = reachLinks(params);
  const types = tickedTypes(params);
  let byPart: PortfolioReachStageRow[] | undefined;
  if (cited && animal) {
    const isAnimal = new Set(animal.filter((r) => r.a != null && Number(r.a) === 1).map((r) => r.pmid));
    // The headline's own fold (`loadReach`): the reach group of the cited rows.
    const reach = listedFor(cited, types).filter((r) => reachGroupOf(r, types) === "reach");
    const keyOf = (r: (typeof reach)[number]) => (r.stage === "T0" ? (isAnimal.has(r.pmid) ? "animal" : "mech") : r.stage === "T1" ? "T1" : null);
    const total = { mech: animal.length - isAnimal.size, animal: isAnimal.size, T1: Math.max(0, data.scopeTotal - animal.length) };
    // The headline's links with the row's stage in place of T0 and T1.
    const staged = (qs: string, stage: string) => {
      const q = new URLSearchParams(qs);
      q.delete("stage");
      q.append("stage", stage);
      return reachHref(q.toString());
    };
    byPart = ([...T0_SUBSTAGES, "T1"] as const).map((key) => {
      const stage = key === "T1" ? "T1" : T0_SUBSTAGE_STAGE_KEYS[key];
      return {
        key,
        label: key === "T1" ? "T1" : `T0 ${T0_SUBSTAGE_LABELS[key]}`,
        cited: reach.filter((r) => keyOf(r) === key).length,
        total: total[key],
        citedHref: staged(links.group("reach"), stage),
        totalHref: staged(links.scope(), stage),
      };
    });
  }
  return {
    ...(byPart ? { byPart } : {}),
    cited: data.groups.reach,
    // Every citing type is ticked here, so the split always has both parts.
    parts: hasReachSplit(types)
      ? REACH_SUBS.map((s) => ({
          sub: s,
          label: reachSubLabel(s, types),
          papers: data.subs[s],
          href: reachHref(links.subgroup(s)),
        }))
      : [],
    total: data.scopeTotal,
    citedHref: reachHref(links.group("reach")),
    totalHref: reachHref(links.scope()),
    openHref: reachHref(links.cited()),
  };
}
