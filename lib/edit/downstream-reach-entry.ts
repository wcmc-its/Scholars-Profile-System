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
 *   - the viewer's scope is pinned exactly as the report pins it
 *     (`resolveReachParams`), so a count never covers a scholar the report
 *     would not list for this viewer;
 *   - nothing is shown unless the viewer can open the report
 *     (`canViewDownstreamReachReport`: the flag, and something to see).
 *
 * Server-only (`@/lib/db`, through the report's loader).
 */
import { db } from "@/lib/db";
import type { BibliometricsDocLine } from "@/lib/edit/bibliometrics";
import {
  canViewDownstreamReachReport,
  DEFAULT_REACH_TYPES,
  hasReachSplit,
  loadReach,
  loadReachCounts,
  loadScopeTotal,
  papersByType,
  parseReachParams,
  REACH_TYPE_LABEL,
  REACH_TYPES,
  reachLinks,
  reachQueryString,
  reachSubLabel,
  reachTypeCount,
  resolveReachParams,
  tickedTypes,
  type ReachParams,
  type ReachSub,
  type ReachType,
} from "@/lib/edit/downstream-reach-report";
import {
  listSharedPairs,
  loadSharedPage,
  loadSharedReach,
  sharedReachDefinition,
  sharedReachPapers,
  sharedReachTooWide,
  type SharedDoc,
} from "@/lib/edit/downstream-reach-shared";
import { viewerScopeSql } from "@/lib/edit/policy-citations-report";
import type { PortfolioParams } from "@/lib/edit/translational-portfolio-report";
import { Prisma } from "@/lib/generated/prisma/client";
import { profilePath } from "@/lib/profile-url";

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
  /** The Shared reach box (`loadScholarSharedReach`); absent when the viewer
   *  gets no box. */
  shared?: ScholarSharedReach;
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
 * The block for one scholar as this viewer may see it: a line per citing type
 * (`REACH_TYPES`, five), so "nothing cites this work" (all zeros, each still a link to its empty list,
 * as the report's own tiles are) reads differently from "not shown to you".
 * null only when the flag is off, the viewer cannot open report 27, or the
 * report would list no publication of this scholar for a viewer limited to
 * their units (the scholar is outside them).
 */
export async function loadScholarReach(cwid: string, session: SessionLike): Promise<ScholarReach | null> {
  if (!(await canViewDownstreamReachReport(session))) return null;
  const want = scholarReachParams(cwid);
  if (!want) return null;
  const params = await resolveReachParams(want, session);
  const papers = papersByType(await loadReachCounts(params));
  const links = reachLinks(params);
  if (params.scope !== null && REACH_TYPES.every((t) => papers[t] === 0) && (await loadScopeTotal(params)) === 0) {
    return null;
  }
  const lines = REACH_TYPES.map((t) => ({
    type: t,
    label: REACH_TYPE_LABEL[t],
    papers: papers[t],
    href: reachHref(links.type(t)),
  }));
  return { lines, note: SCHOLAR_REACH_NOTE };
}

// ---------------------------------------------------------------------------
// The Bibliometrics tab's Shared reach box
// ---------------------------------------------------------------------------

/** One of the two scholars' papers a shared document cites. */
export type ScholarSharedPaper = { pmid: string; title: string };

/** A shared document in report 27's line format (the tab's `DocLine`), with
 *  the papers it cites by this scholar (`mine`) and by the colleague. */
export type ScholarSharedDoc = BibliometricsDocLine & {
  key: string;
  mine: ScholarSharedPaper[];
  theirs: ScholarSharedPaper[];
};

/** A type chip: "2 trials", or "also 3 systematic reviews"; `docs.length` is
 *  its number. */
export type ScholarSharedGroup = { type: ReachType; label: string; docs: ScholarSharedDoc[] };

/** One colleague, as a row of report 27's Shared reach tab lists the pair. */
export type ScholarSharedRow = {
  cwid: string;
  name: string;
  orgUnit: string | null;
  /** Their public profile. */
  profileHref: string | null;
  /** Shared documents of the counted types: the chips' documents together. */
  shared: number;
  /** The counted types the two share, in report 27's type order. */
  groups: ScholarSharedGroup[];
  /** Shared systematic reviews: shown, never counted. */
  reviews: ScholarSharedGroup | null;
  /** Report 27's example pick (spec C). */
  example: ScholarSharedDoc | null;
};

export type ScholarSharedReach = {
  /** Report 27's G3 definition, the threshold and the scope it is counted over. */
  definition: string;
  minShared: number;
  /** Every colleague at the threshold, in report 27's order: the colleague
   *  count is `rows.length`; the box shows the first three. Empty when
   *  `tooWide`. */
  rows: ScholarSharedRow[];
  /** Report 27's guard refused the selection (`sharedReachTooWide`): no
   *  colleague is counted, and the box says so. */
  tooWide: boolean;
  /** Report 27's Shared reach tab with this scholar selected: it lists
   *  exactly `rows`. */
  href: string;
};

/** The box's scope: report 27's defaults (its stages and years, every citing
 *  type, the "At least" threshold) but any person type (`type=any`, not the
 *  report's full-time faculty default, so a colleague of any type counts, as
 *  the block's own links do), this scholar as the Person filter, on the
 *  Shared reach view. Not every stage and year: pairs are found from every
 *  WCM paper in scope (who can be a partner), and report 27 refuses that
 *  above `SHARED_REACH_PAPER_CEILING`, which every stage and year is far over. */
export function scholarSharedParams(cwid: string): ReachParams | null {
  return expressible({ ...base(), types: [], people: [cwid], view: "shared" });
}

/** "T0 or T1", "every stage"; "2020 or later", "any year". */
function sharedScopeText(p: Pick<ReachParams, "stages" | "from" | "to">): string {
  const stages = p.stages.length === 0 ? "at any stage" : `staged ${p.stages.join(" or ")}`;
  const years =
    p.from !== null && p.to !== null
      ? `published ${p.from} to ${p.to}`
      : p.from !== null
        ? `published ${p.from} or later`
        : p.to !== null
          ? `published ${p.to} or earlier`
          : "published in any year";
  return `Counted over papers ${stages}, ${years}.`;
}

/**
 * The box for one scholar as this viewer may see it: report 27's Shared reach
 * pairs that include this scholar, each pair as the colleague's row, counted
 * by report 27's own loader (`loadSharedReach`, `listSharedPairs`,
 * `loadSharedPage`) under the params its link carries, so the colleague count
 * is the length of the list the link opens. null when the flag is off, the
 * viewer cannot open report 27, or the scholar is inactive or outside the
 * viewer's units (the box names colleagues).
 *
 * Cost: report 27's at its default scope (spec G0 note: about 3 s warm, the
 * link read about 9 s cold), plus its guard's counts query. Run beside
 * `loadScholarReach`, so the block's other lines do not wait on it.
 */
export async function loadScholarSharedReach(cwid: string, session: SessionLike): Promise<ScholarSharedReach | null> {
  if (!(await canViewDownstreamReachReport(session))) return null;
  const want = scholarSharedParams(cwid);
  if (!want) return null;
  const params = await resolveReachParams(want, session);
  if (params.scope !== null && params.scope.length === 0) return null;
  const found = await db.read.$queryRaw<{ cwid: string; slug: string }[]>`
    SELECT s.cwid, s.slug FROM scholar s
     WHERE s.cwid = ${cwid} AND s.deleted_at IS NULL AND s.status = 'active'
       ${viewerScopeSql(params)}`;
  if (found.length === 0) return null;
  const types = tickedTypes(params);
  const counted = sharedReachDefinition(types);
  if (!counted) return null;
  const n = params.minShared;
  const definition = `${counted} At least ${n} shared ${n === 1 ? "document" : "documents"}. ${sharedScopeText(params)}`;
  const box = { definition, minShared: n, href: reachHref(reachQueryString(params)) };
  // Report 27's guard, read before any pair query; `headline` is unused with a Person filter.
  if (sharedReachTooWide(await sharedReachPapers(params, 0))) return { ...box, rows: [], tooWide: true };
  const all = await loadSharedReach(params);
  const listed = listSharedPairs(all, params);
  if (listed.length === 0) return { ...box, rows: [], tooWide: false };
  const [{ rows, titles }, slugs] = await Promise.all([
    loadSharedPage(listed, params),
    db.read.$queryRaw<{ cwid: string; slug: string }[]>`
      SELECT s.cwid, s.slug FROM scholar s WHERE s.cwid IN (${Prisma.join(listed.map((x) => x.b))})`,
  ]);
  const slugOf = new Map(slugs.map((r) => [r.cwid, r.slug]));
  const papers = (pmids: string[]) => pmids.map((pmid) => ({ pmid, title: titles.get(pmid) ?? `PMID ${pmid}` }));
  const line = (d: SharedDoc): ScholarSharedDoc => ({
    key: d.key,
    kind: d.kind,
    ref: d.source,
    facts: d.facts ?? null,
    year: d.year,
    title: d.title,
    url: d.url,
    mine: papers(d.aPapers),
    theirs: papers(d.bPapers),
  });
  return {
    ...box,
    tooWide: false,
    rows: rows.map(({ pair: x, groups, example }) => {
      const person = all.people.get(x.b);
      const slug = slugOf.get(x.b);
      const reviews = groups.find((g) => g.type === "review");
      return {
        cwid: x.b,
        name: person?.name ?? x.b,
        orgUnit: person?.orgUnit ?? null,
        profileHref: slug ? profilePath(slug) : null,
        shared: x.shared,
        groups: groups
          .filter((g) => g.type !== "review")
          .map((g) => ({ type: g.type, label: reachTypeCount(g.type, g.docs.length), docs: g.docs.map(line) })),
        reviews: reviews
          ? {
              type: "review" as const,
              label: `also ${reachTypeCount("review", reviews.docs.length)}`,
              docs: reviews.docs.map(line),
            }
          : null,
        example: example ? line(example) : null,
      };
    }),
  };
}

// ---------------------------------------------------------------------------
// The portfolio report's tile
// ---------------------------------------------------------------------------

/** One part of the tile's `cited` (report 27's headline split line). */
export type PortfolioReachPart = {
  sub: ReachSub;
  /** "cited by guidelines, trials or patents", "cited by clinical studies only". */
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
  /** The page has no person type picked, so the tile counts report 27's
   *  default, full-time faculty (Paul, 2026-11-30): the tile says so. */
  fullTimeFaculty: boolean;
  /** Every T0 and T1 publication in the page's filters. */
  total: number;
  /** Report 27's Publications view listing the `cited` ones (the reach group). */
  citedHref: string;
  /** Report 27's listing of every publication in scope: the `total` ones. */
  totalHref: string;
  /** Report 27 under the same filters, as it opens (spec J3's "Open in Downstream reach"). */
  openHref: string;
};

/**
 * Report 26's filters as report 27 params: the same units, years and research
 * area, stages T0 and T1, every citing type (report 27's rule). Each portfolio filter has a
 * report 27 form:
 *   - `type` (person type): the same values; none picked is report 27's
 *     default, full-time faculty (`DEFAULT_REACH_TYPES`; Paul, 2026-11-30:
 *     person type defaults to full-time faculty everywhere), so the link
 *     opens report 27 with that box ticked. One scholar (`cwid`, the scholar
 *     page's line) is every type (`type=any`), as on the Bibliometrics block,
 *     so a postdoc's line is not empty;
 *   - `unit` (department, division, center): the same who-filter vocabulary;
 *   - `from` / `to`: calendar year of publication (`basis=cy`);
 *   - `area` (several): the same clause on `publication_topic`, a paper in
 *     any of them;
 *   - `inst` (one): the primary affiliation, the same clause on the scholar,
 *     ANDed with the units as on report 26;
 *   - `cwid`: that scholar's first- or senior-author publications
 *     (`person` plus `pos=either`);
 *   - record type: both reports count publications only.
 * The page's stage pick is not carried: the tile is about T0 and T1 whatever
 * is picked, as the page's own totals ignore the pick. null when the link
 * cannot carry a value (`expressible`).
 */
export function portfolioReachParams(p: PortfolioParams): ReachParams | null {
  // Report 27 takes one primary affiliation; several have no form there.
  if (p.insts.length > 1) return null;
  return expressible({
    ...base(),
    types: p.types.length > 0 ? p.types : p.cwid ? [] : [...DEFAULT_REACH_TYPES],
    units: p.units,
    people: p.cwid ? [p.cwid] : [],
    positions: p.cwid ? ["first", "last"] : [],
    basis: "cy",
    from: p.from,
    to: p.to,
    areas: p.areas,
    inst: p.insts[0] ?? null,
    stages: ["T0", "T1"],
  });
}

/**
 * The tile for the page's filters as this viewer may see it, or null: the
 * flag is off, the viewer cannot open report 27, a filter has no report 27
 * form, or report 27 would narrow the page's scope for this viewer.
 *
 * That last case: report 26 shows every unit to anyone who can open it, while
 * report 27 limits a unit administrator to their units. The two agree only
 * when every unit the page is filtered to is one of the viewer's own; with no
 * unit filter, or a unit outside them, the tile would count less than the page
 * around it, so it is not shown.
 */
export async function loadPortfolioReachTile(p: PortfolioParams, session: SessionLike): Promise<PortfolioReachTile | null> {
  if (!(await canViewDownstreamReachReport(session))) return null;
  const want = portfolioReachParams(p);
  if (!want) return null;
  const params = await resolveReachParams(want, session);
  const { scope } = params;
  if (scope !== null && !(p.units.length > 0 && p.units.every((u) => scope.includes(u)))) return null;
  const data = await loadReach(params, { views: [], limit: 0 });
  const links = reachLinks(params);
  const types = tickedTypes(params);
  return {
    cited: data.groups.reach,
    // Every citing type is ticked here, so the split always has both parts.
    parts: hasReachSplit(types)
      ? (["gtp", "clinical"] as const).map((s) => ({
          sub: s,
          label: reachSubLabel(s, types),
          papers: data.subs[s],
          href: reachHref(links.subgroup(s)),
        }))
      : [],
    fullTimeFaculty: p.types.length === 0 && !p.cwid,
    total: data.scopeTotal,
    citedHref: reachHref(links.group("reach")),
    totalHref: reachHref(links.scope()),
    openHref: reachHref(links.cited()),
  };
}
