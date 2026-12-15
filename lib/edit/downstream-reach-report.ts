/**
 * Report 27 — "Downstream reach": how publications, especially basic (T0) and
 * early-translation (T1) ones, were taken up downstream. "Downstream" is five
 * citing types, all stored in `citing_document`: clinical studies (level
 * `clinical`), registered trials (`trial`), guidelines and policy (levels
 * `authority`, `guideline`, `consensus`), systematic reviews (`review`) and
 * patents (`patent`); `REACH_LEVELS` is the one place that says so. Reads what
 * the citation imports maintain; writes nothing. Behind
 * `DOWNSTREAM_REACH_REPORT`.
 *
 * Built on report 24 (`policy-citations-report.ts`): the same who-filter and
 * the same access rule: open to every unit, landing on the viewer's own
 * (`reachLanding`). No query here knows who the viewer is.
 *
 * THE RULE this report is built on: a count is shown only where the reader can
 * open the list of exactly the records it counts. So every count here is
 * defined as the length of a listing this module can produce:
 *   - the headline, a reach group (`groups`), its two parts on the split
 *     line (`subs`, the `sub` filter), a cited-by filter
 *     (`typePapers`), a tab and a People cell count rows of the Publications
 *     view under a stated query string (`reachLinks`, `reachQueryString`);
 *   - a Citing documents row counts the Publications view filtered to that
 *     document (`doc`), and its "Cites" line names exactly those papers,
 *     each the Publications view filtered to that paper (`pmid`); a type's
 *     header counts the Citing documents view under that cited-by filter;
 *   - a People row's papers in scope, papers cited beyond reviews and chips
 *     count the Publications view filtered to that person and to every
 *     paper (`show=all`), the first reach group (`grp`) or a type (`cby`);
 *     the `person-papers` route lists a chip's papers in the row;
 *   - a Publications row's count chip counts citing documents: the Citing
 *     documents view filtered to that paper (`pmid`) and type, which pages to
 *     the end, and which the `paper-docs` route lists in the row.
 *
 * What is counted, per paper and type (one "citing document" each):
 *   - clinical: one per article (`citing_document.id`), as
 *     `publication.clinical_cite_count` has it;
 *   - trial, patent: one per `dedup_key` (a patent family is one invention);
 *   - policy: one per level and `dedup_key`, the sum of report 24's counts at
 *     its three levels;
 *   - review: one per `dedup_key`, report 24's review count.
 *
 * Own work is what the rollups leave out and nothing else: a `clinical` link
 * flagged `ownWork`, or a `trial` link flagged `ownTrial` (`ownLinkSql`). A
 * flag on a link at any other level is not own work: the policy, review and
 * patent rollups count every link.
 *
 * Where the counts come from. With the authors' own work left out (the
 * default) every per-paper count is a rollup column on `publication`
 * (`clinical_cite_count`, `trial_count`, the four ranked-level counts,
 * `patent_family_count`), so no query for the Publications or People view
 * reads the link table. Two things cannot use the rollups and say so here:
 *   - "Include the authors' own work" (`own=in`): the rollups do not count own
 *     work, so the per-paper counts are a live aggregate over the links of the
 *     publications in scope (`loadReachCounts`). It runs ONCE per request: the
 *     People view is folded from its rows in Node, and the Citing documents
 *     view does not need it.
 *   - The Citing documents view: one row per citing document has no rollup, so
 *     it reads the links of the publications in scope, by the link table's
 *     primary key (`pmid` first), once per request (`loadReachDocs`).
 * Both start from `ok` (`okSql`), the publications in scope with the
 * authorship test done once per publication, and never from the links. No
 * query starts from `publication_citing_document` or `citing_document` except
 * the two keyed lookups for a `doc` filter.
 *
 * Every query that tests authorship is driven from `publication` under
 * `STRAIGHT_JOIN` (the scope total included, `loadScopeTotal`), so it is as
 * selective as the publication filters are. The Citing documents view is not
 * computed for a selection wider than `REACH_DOCS_PAPER_CEILING` cited papers
 * (`docsTooWide`): the tab and the download's sheet then say so, and show no
 * count of citing documents.
 *
 * Server-only (`@/lib/db`).
 */
import ExcelJS from "exceljs";

import { parsePatentId } from "@/etl/patent-citations/shape";
import { loadPublicationSuppressions, resolveDarkPmids } from "@/lib/api/manual-layer";
import { TOPIC_ACTIVITY_SCORE_FLOOR } from "@/lib/api/topic-activity";
import type { EditSession } from "@/lib/auth/superuser";
import { issuingBody } from "@/lib/citations/issuing-bodies";
import { trialDisplay } from "@/lib/citations/trials-patents";
import { db } from "@/lib/db";
import { NO_STAGE_LABEL, STAGE_NOT_LOW, type AuthorPosition } from "@/lib/edit/article-count-report";
import {
  T0_SUBSTAGE_DEFINITIONS,
  T0_SUBSTAGE_INTERNAL_NOTE,
  T0_SUBSTAGE_LABELS,
  T0_SUBSTAGE_LIMIT,
  T0_SUBSTAGE_STAGE_KEYS,
  T0_SUBSTAGES,
  t0PartOf,
  THERAPY_DEFINITION,
  THERAPY_LABEL,
  THERAPY_PARAM,
  type T0Part,
  type T0Substage,
} from "@/lib/edit/t0-substage";
import { parseRep } from "@/lib/edit/patent-citations-report";
import {
  appendPersonTypes,
  DEFAULT_PERSON_TYPES,
  defaultPersonTypes,
  PERSON_TYPE_ANY,
  PERSON_TYPE_SENT,
  personFilterSql,
  reportPersonTypes,
} from "@/lib/edit/person-filter";
import {
  citationParamReader,
  DEFAULT_FROM,
  facetChips,
  fiscalLabel,
  LEVEL_ONE,
  likeArg,
  canViewPolicyCitationsReport,
  loadViewerUnits,
  loadPublicationDetails,
  policyScopeSql,
  POSITION_LABEL,
  pubYearCriteria,
  pubYearSql,
  searchPublications,
  whoChips,
  whoCriteria,
  yearSpan,
  type Level,
  type PolicyChip,
  type Position,
  type PubDetails,
  type WhoParams,
} from "@/lib/edit/policy-citations-report";
import { addCriteriaSheet, boldRow, workbookBuffer } from "@/lib/edit/report-xlsx";
import { Prisma } from "@/lib/generated/prisma/client";
import { institutionDisplayName } from "@/lib/institutions";
import { formatRoleCategory } from "@/lib/role-display";
import {
  displayStage,
  TRANSLATIONAL_STAGES,
  translationalStageDisplay,
  type TranslationalStage,
} from "@/lib/translational-stage";
import { htmlToPlainText } from "@/lib/utils";

/** DOWNSTREAM_REACH_REPORT — off: the report is absent from the index, its
 *  page and download route 404, and no query runs. */
export function isDownstreamReachReportEnabled(): boolean {
  return process.env.DOWNSTREAM_REACH_REPORT === "on";
}

// ---------------------------------------------------------------------------
// Citing types and stages
// ---------------------------------------------------------------------------

/** Decision 10 of the plan (2026-11-28): systematic reviews are a type of
 *  their own, so "Guidelines and policy" counts what the publication modal's
 *  tab of that name counts, which leaves reviews out. */
export const REACH_TYPES = ["clinical", "trial", "policy", "review", "patent"] as const;
export type ReachType = (typeof REACH_TYPES)[number];
export type ReachCounts = Record<ReachType, number>;

export const REACH_TYPE_LABEL: Record<ReachType, string> = {
  clinical: "Clinical studies",
  trial: "Registered trials",
  policy: "Guidelines and policy",
  review: "Systematic reviews",
  patent: "Patents",
};
export const REACH_TYPE_ONE: Record<ReachType, string> = {
  clinical: "Clinical study",
  trial: "Registered trial",
  policy: "Guideline or policy document",
  review: "Systematic review",
  patent: "Patent",
};
/** A tile's and a People column's wording: "papers …". */
export const REACH_TYPE_CITED: Record<ReachType, string> = {
  clinical: "cited by clinical studies",
  trial: "cited by registered trials",
  policy: "cited by guidelines and policy",
  review: "cited by systematic reviews",
  patent: "cited by patents",
};

/** The `citing_document.level` values behind each type: the one list every
 *  reader takes them from (the headline filters, the count chips, the rollup
 *  and live counts, own work, the Citing documents view, the download, and the two
 *  doors in `downstream-reach-entry.ts`). Between them `policy` and `review`
 *  cover report 24's four ranked levels (`POLICY_LEVELS`). */
export const REACH_LEVELS = {
  clinical: ["clinical"],
  trial: ["trial"],
  policy: ["authority", "guideline", "consensus"],
  review: ["review"],
  patent: ["patent"],
} as const satisfies Record<ReachType, readonly string[]>;
const levelsOf = (t: ReachType): readonly string[] => REACH_LEVELS[t];
const ALL_LEVELS = REACH_TYPES.flatMap(levelsOf);

export function reachTypeOfLevel(level: string): ReachType | null {
  return REACH_TYPES.find((t) => levelsOf(t).includes(level)) ?? null;
}

/**
 * The issuer or journal a guideline, policy or review document is labelled
 * with. A Bookshelf review (an AHRQ evidence review) has no issuing body,
 * since only an authority document carries one, and no journal, so its
 * publication statement names the issuer: "AHRQ", else the statement itself.
 */
export function citingSource(r: {
  issuing_body: string | null;
  journal_abbrev: string | null;
  journal: string | null;
  publisher?: string | null;
}): string | null {
  return (
    r.issuing_body ??
    r.journal_abbrev ??
    r.journal ??
    (r.publisher ? (issuingBody(r.publisher) ?? r.publisher) : null)
  );
}

/** Which section of the publication modal lists a type. */
export const MODAL_SECTION: Record<ReachType, "trials" | "policy"> = {
  clinical: "trials",
  trial: "trials",
  policy: "policy",
  // The modal lists reviews in the same section, under their own heading.
  review: "policy",
  patent: "trials",
};

/** The stage filter's values: the four displayed stages and "No stage". */
export const STAGE_KEYS = [...TRANSLATIONAL_STAGES, "none"] as const;
export type StageKey = (typeof STAGE_KEYS)[number];
/** What the stage filter starts at (decision 4 of the plan). */
export const DEFAULT_STAGES: readonly StageKey[] = ["T0", "T1"];
/** The rail's hidden `stage` value: the form was submitted, so no stage ticked
 *  means every stage, not the default. */
export const STAGE_ANY = "any";

export const stageKeyLabel = (k: StageKey): string => (k === "none" ? NO_STAGE_LABEL : translationalStageDisplay(k));

/** The one part of T0 the stage filter is narrowed to; null = all of T0, T0
 *  not picked, or a viewer who cannot see the split. */
export const reachT0Part = (p: Pick<ReachParams, "stages" | "substage">): T0Substage | null =>
  p.stages.includes("T0") ? (p.substage?.part ?? null) : null;
/** A picked stage as the chips and the Criteria sheet name it: T0 narrowed to
 *  a part is "T0 Animal models". */
export const reachStageLabel = (p: Pick<ReachParams, "stages" | "substage">, k: StageKey): string => {
  const part = reachT0Part(p);
  return k === "T0" && part ? `T0 ${T0_SUBSTAGE_LABELS[part]}` : stageKeyLabel(k);
};

/** A paper's stage key under the display rule: a stage counts only under
 *  `displayStage`; everything else is "none". */
export function stageKeyOf(stage: string | null | undefined, confidence: string | null | undefined): StageKey {
  return displayStage(stage, confidence) ?? "none";
}

/** The ticked types; none ticked = all five. */
export function tickedTypes(p: Pick<ReachParams, "ctypes">): readonly ReachType[] {
  return p.ctypes.length > 0 ? p.ctypes : REACH_TYPES;
}

/**
 * THE type order (spec C and F1), the one place Paul reorders the types:
 * which citing document a row quotes (`loadReachNotable`), the Furthest reach
 * sort, the order of a row's count chips, of the cited-by filters and of the
 * Sort by options. Guidelines and policy first, then trials, patents, clinical
 * studies, and systematic reviews last. Patents moved above clinical studies
 * (Paul, 2026-11-30): use outside academia ranks with guidelines and trials,
 * the three the reach group's first part counts (`REACH_SUB_TYPES`).
 */
export const REACH_TYPE_ORDER: readonly ReachType[] = ["policy", "trial", "patent", "clinical", "review"];

/** The ticked types in THE type order: every list of types a reader sees. */
export const inTypeOrder = (types: readonly ReachType[]): ReachType[] => REACH_TYPE_ORDER.filter((t) => types.includes(t));

/** A type inside a sentence, a pill or a count chip, one and many: the type's
 *  one name (`REACH_TYPE_LABEL`), lowercased. "9 clinical studies", "1
 *  registered trial"; the first type is a category, so one of it is a
 *  "guidelines and policy document". */
export const REACH_TYPE_NOUN: Record<ReachType, readonly [string, string]> = {
  policy: ["guidelines and policy document", "guidelines and policy"],
  trial: ["registered trial", "registered trials"],
  clinical: ["clinical study", "clinical studies"],
  patent: ["patent", "patents"],
  review: ["systematic review", "systematic reviews"],
};
export const reachTypeCount = (t: ReachType, n: number): string =>
  `${n.toLocaleString()} ${REACH_TYPE_NOUN[t][n === 1 ? 0 : 1]}`;

/** "a, b or c". */
const orList = (names: readonly string[]): string =>
  names.length > 1 ? `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}` : (names[0] ?? "");

/**
 * The reach groups (spec F1). Every paper in scope is in exactly one:
 *   - `reach`: at least one counted citing document of a ticked type other
 *     than systematic reviews (clinical studies, trials, guidelines or
 *     policy, patents). The headline rate is this group's share.
 *   - `reviews`: its only counted citing documents are systematic reviews.
 *   - `none`: no counted citing document of a ticked type.
 * An unticked type places a paper in no group.
 */
export const REACH_GROUPS = ["reach", "reviews", "none"] as const;
export type ReachGroup = (typeof REACH_GROUPS)[number];

export function reachGroupOf(r: ReachCounts, types: readonly ReachType[]): ReachGroup {
  if (types.some((t) => t !== "review" && r[t] > 0)) return "reach";
  return types.includes("review") && r.review > 0 ? "reviews" : "none";
}

/** The ticked types the headline counts: every one but systematic reviews. */
export const reachBeyondTypes = (types: readonly ReachType[]): ReachType[] => types.filter((t) => t !== "review");

/** "guidelines and policy, registered trials, patents or clinical studies":
 *  the ticked types the headline counts, by their one name and in the type
 *  order. "" when none is ticked. The headline's sentence is the one place
 *  the first reach group is spelled out; everywhere else it goes by its name
 *  (`reachGroupLabel`). */
export function reachPhrase(types: readonly ReachType[]): string {
  return orList(inTypeOrder(reachBeyondTypes(types)).map((t) => REACH_TYPE_NOUN[t][1]));
}

/** A group's one name: the legend, the group headers, the split line, the
 *  People tab and the download's Reach group column all say it. The same
 *  whatever is ticked (`_types` is kept for the callers). */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function reachGroupLabel(g: ReachGroup, _types?: readonly ReachType[]): string {
  return g === "reviews" ? "Cited by reviews only" : g === "none" ? "Not cited downstream" : "Cited beyond reviews";
}

/**
 * The reach group in two parts (Paul, 2026-11-30): the headline's papers split
 * into those cited by a guideline or policy document, a trial or a patent
 * (`gtp`), and those cited by clinical studies only (`clinical`). Each is
 * the `sub` filter's list (`reachLinks.subgroup`). Ticked types only: a paper
 * whose only guideline is unticked is in `clinical` if a clinical study cites
 * it. Shown only when both parts have a ticked type (`hasReachSplit`).
 */
export const REACH_SUBS = ["gtp", "clinical"] as const;
export type ReachSub = (typeof REACH_SUBS)[number];
/** The types that put a reach-group paper in the first part, in the type order. */
export const REACH_SUB_TYPES: readonly ReachType[] = ["policy", "trial", "patent"];

const subTypes = (types: readonly ReachType[]): ReachType[] =>
  REACH_TYPE_ORDER.filter((t) => REACH_SUB_TYPES.includes(t) && types.includes(t));

/** Both parts can hold a paper: clinical studies and at least one of the others ticked. */
export const hasReachSplit = (types: readonly ReachType[]): boolean =>
  types.includes("clinical") && subTypes(types).length > 0;

/** A reach-group paper's part; null outside the reach group. */
export function reachSubOf(r: ReachCounts, types: readonly ReachType[]): ReachSub | null {
  if (reachGroupOf(r, types) !== "reach") return null;
  return subTypes(types).some((t) => r[t] > 0) ? "gtp" : "clinical";
}

/** "cited by guidelines and policy, registered trials or patents" (the ticked
 *  ones, in the type order), "cited by clinical studies only". */
export function reachSubLabel(s: ReachSub, types: readonly ReachType[]): string {
  if (s === "clinical") return "cited by clinical studies only";
  return `cited by ${orList(subTypes(types).map((t) => REACH_TYPE_NOUN[t][1]))}`;
}

/** A group's legend label: its one name. */
export function reachGroupShort(g: ReachGroup, types?: readonly ReachType[]): string {
  return reachGroupLabel(g, types);
}

// ---------------------------------------------------------------------------
// Params
// ---------------------------------------------------------------------------

/** The People view lists a scholar with at least this many qualifying papers
 *  (the portfolio report's rule, `MIN_SCHOLAR_ACTIVITIES`). */
export const MIN_REACH_PAPERS = 3;
/** Rows per page, on every tab. */
export const REACH_PAGE_SIZE = 50;
/** The download's Publications sheet carries at most this many rows. */
export const REACH_LIST_CAP = 5000;
/** The download's Citing documents sheet carries at most this many rows. */
export const REACH_DOCS_CAP = 20_000;
/**
 * The Citing documents view is listed only while the selection covers at most
 * this many cited papers (the Publications tab's count: papers in scope cited
 * by a ticked type). Above it the grouped query (`docGroupsSql`) is not run:
 * the tab and the download's sheet say the selection is too wide, and no count
 * of citing documents is shown, since a number is only shown with its list.
 *
 * Why. The view groups every link of the cited papers into one row per citing
 * document, and that cost grows with the links read, whatever the indexes.
 * Measured on staging (about 205,000 publications, 1.3 million citing links):
 *   - the default selection (T0 and T1 from 2020; 3,732 cited papers): about
 *     0.9 s;
 *   - every stage and every year (111,360 cited papers): 17 to 35 s, and the
 *     connection was closed before an answer came back, so the page errored;
 *   - the same grouping cut down to clinical documents alone, with no own-work
 *     test: still 6 to 10 s. So this is the cost of grouping about a million
 *     links, not a missing index.
 * 20,000 is a starting value between the two measured ends, not a tuned one.
 * The check is free: the cited papers are already loaded for the Publications
 * tab (`loadReachCounts`). A view filtered to one paper (`pmid`) or one person
 * is far below it.
 *
 * Upgrade path: a precomputed table of each citing document's paper count
 * (one row per document and cited paper, or the count per document under the
 * default own-work rule), maintained by the citation imports, so the listing
 * reads rows instead of grouping links. With it the ceiling can go.
 */
export const REACH_DOCS_PAPER_CEILING = 20_000;
/** Whether a selection covering this many cited papers is too wide to list
 *  its citing documents. */
export const docsTooWide = (citedPapers: number): boolean => citedPapers > REACH_DOCS_PAPER_CEILING;
/** What the tab and the sheet both tell the reader to do about it. */
export const REACH_DOCS_NARROW_HINT = "Narrow it by unit, years, stage, research area or person.";

/** Citing documents a Publications row lists inline per type (the
 *  `paper-docs` route); the row links to the drill-down for the rest. */
export const REACH_PAPER_DOCS_LIMIT = 50;

/** One type's group in the `paper-docs` route's answer. */
export type ReachPaperDocsGroup = {
  type: ReachType;
  /** The paper's counted citing documents of this type, in all: the chip's count. */
  total: number;
  docs: { kind: string; source: string | null; facts: string | null; year: number | null; title: string; url: string }[];
};

/** Papers a People row's chip lists inline (the `person-papers` route); the
 *  list links to the Publications view for the rest. */
export const REACH_PERSON_PAPERS_LIMIT = 50;

/** The `person-papers` route's answer: one person's papers a type cites. */
export type ReachPersonPapers = {
  /** All of them: the chip's count, and the rows "Open in Publications" lists. */
  total: number;
  papers: { pmid: string; title: string; year: number | null }[];
};

/** Citing-document filters one URL can carry (each narrows the papers further). */
export const MAX_DOC_FILTERS = 5;

/** The Publications order (spec F3, the Sort by dropdown): Furthest reach
 *  (the default), the Total, one per type, then by publication year. The
 *  dropdown's order is `REACH_SORT_ORDER`, not this key order. */
export const REACH_SORT_LABEL = {
  reach: "Furthest reach",
  cited: "Most citing documents",
  policy: "Guidelines and policy",
  trial: "Registered trials",
  clinical: "Clinical studies",
  patent: "Patents",
  review: "Systematic reviews",
  year: "Newest",
  oldest: "Oldest",
} as const;
export type ReachSort = keyof typeof REACH_SORT_LABEL;
/** The Sort by dropdown's order: the type options follow `REACH_TYPE_ORDER`. */
export const REACH_SORT_ORDER: readonly ReachSort[] = ["reach", "cited", ...REACH_TYPE_ORDER, "year", "oldest"];

/** The Citing documents order (spec G1): most WCM papers cited (the
 *  default), then by the document's year. `recent` keeps its old URL value. */
export const REACH_DOC_SORT_LABEL = {
  papers: "Most WCM papers cited",
  recent: "Newest",
  oldest: "Oldest",
} as const;
export type ReachDocSort = keyof typeof REACH_DOC_SORT_LABEL;

/** A share is shown for a person with at least this many papers in scope
 *  (spec G2); below it the row gives the count alone, and Highest share sorts
 *  them last. */
export const REACH_SHARE_MIN_PAPERS = 10;

/** The People order (spec G2, `psort`): papers cited beyond reviews (the
 *  default), the share of papers in scope, one per type, then by name. The
 *  dropdown's order is `REACH_PEOPLE_SORT_ORDER`. */
export const REACH_PEOPLE_SORT_LABEL = {
  beyond: "Most papers cited beyond reviews",
  share: `Highest share (${REACH_SHARE_MIN_PAPERS}+ papers in scope)`,
  policy: "Guidelines and policy",
  trial: "Registered trials",
  clinical: "Clinical studies",
  patent: "Patents",
  review: "Systematic reviews",
  name: "Name",
} as const;
export type ReachPeopleSort = keyof typeof REACH_PEOPLE_SORT_LABEL;
export const REACH_PEOPLE_SORT_ORDER: readonly ReachPeopleSort[] = ["beyond", "share", ...REACH_TYPE_ORDER, "name"];

export type ReachView = "publications" | "documents" | "people";
export const REACH_VIEWS: readonly ReachView[] = ["publications", "documents", "people"];

/** A `doc` filter, resolved: which citing document (or invention, or deduped
 *  document) the id stands for. */
export type ReachDocRef = { id: number; level: string; type: ReachType; dedupKey: string; title: string };

export type ReachParams = WhoParams & {
  /** `stage`; empty = every stage. */
  stages: StageKey[];
  /** The T0 split (`lib/edit/t0-substage.ts`), INTERNAL ONLY. Present only
   *  for a viewer who can see it (`parseReachParams`' `t0Substage`); absent,
   *  the report is exactly as it was. `part` (`stage=T0-mech` or
   *  `stage=T0-animal`) narrows T0 to one part and counts only while `stages`
   *  holds T0 (`reachT0Part`); `therapy` (`therapy=1`) narrows whatever
   *  stages are picked to papers that test a therapy. */
  substage?: { part: T0Substage | null; therapy: boolean };
  /** `ctype`; empty = all five. An old link's `ctype=policy` alone now means
   *  guidelines and policy without systematic reviews (decision 10). */
  ctypes: ReachType[];
  /** `own=in`: count the authors' own work too. Off by default. */
  includeOwn: boolean;
  /** `area`, repeated: research areas (topic ids); a paper matches if it is
   *  in ANY of them. Empty = any. An old link's single `area` is a list of one. */
  areas: string[];
  /** `inst`, repeated: the scholar's primary affiliation (institution codes,
   *  the `inst:` unit without its prefix), any of them, ANDed with the other
   *  people filters as on report 26; empty = any. An old link's single
   *  `inst=CODE` is a list of one, and its `unit=inst:CODE` is read as this. */
  insts: string[];
  /** `pmid`: one paper only (a Publications cell's link into Citing documents). */
  pmid: string | null;
  /** `doc`: papers cited by each of these citing documents (their ids). */
  docs: number[];
  /** `show=all`: the Publications view lists every publication in scope, cited
   *  or not (the list behind the headline's "of N"). Never with `cby` or
   *  `grp`, which win: the list is then theirs. */
  showAll: boolean;
  view: ReachView;
  sort: ReachSort;
  /** `cby`: the cited-by filter (spec F2, G): every paper with at least one
   *  counted citing document of this type; on Citing documents, the
   *  documents of that type alone; on People, the people with a paper it
   *  cites. Ticked types only; never with `grp`. Publications, Citing
   *  documents and People views. */
  cby: ReachType | null;
  /** `grp`: the reach-group filter (spec F1): that group's papers only.
   *  Never with `cby`. Publications view only. */
  grp: ReachGroup | null;
  /** `sub`: one part of the reach group (`REACH_SUBS`, Paul, 2026-11-30):
   *  the headline split line's two numbers. Only with `grp=reach`, on
   *  Publications, while both parts have a ticked type (`hasReachSplit`). */
  sub: ReachSub | null;
  /** `rev=1`: the reviews-only group (Publications), or the systematic
   *  reviews (Citing documents), are listed after the rest instead of folded
   *  into one bar. Those two views only. */
  showReviews: boolean;
  /** The Citing documents tab's order (`dsort`). */
  docSort: ReachDocSort;
  /** The People tab's order (`psort`). A type's order needs the type ticked. */
  peopleSort: ReachPeopleSort;
  /** The current tab's search (`q`); "" = none. */
  q: string;
  /** 1-based (`page`). */
  page: number;
  /** `docs`, resolved (`resolveReachParams`). null = not resolved: a `doc`
   *  filter then matches nothing. Never from the URL. */
  docRefs: ReachDocRef[] | null;
  /** `win`: count only citing documents dated within this many years of the
   *  paper, and leave out papers too young to have had the whole window
   *  (spec D4). null = any time. */
  window: ReachWindow | null;
};

/** The citation windows the rail offers, in years. */
export const REACH_WINDOWS = [3, 5] as const;
export type ReachWindow = (typeof REACH_WINDOWS)[number];
export const reachWindowLabel = (w: ReachWindow | null): string => (w === null ? "Any time" : `Within ${w} years`);

/**
 * The last year a paper can have and still have had the whole window: the
 * current year in the year basis, less the window. The paper's year is the
 * basis year throughout (`windowPaperYear`), both here and in the window
 * itself. Citing documents carry a year only, so the window is counted in
 * whole years. A paper with no year is out of scope under a window.
 */
export function reachWindowCutoff(p: Pick<ReachParams, "basis" | "window">, now = new Date()): number | null {
  if (p.window === null) return null;
  return reachCurrentYear(p.basis, now) - p.window;
}

/** The current year in the year basis: the last one the rail's Published
 *  selects offer. A fiscal year starts 1 July: `YEAR(date + INTERVAL 6 MONTH)` in SQL. */
export const reachCurrentYear = (basis: ReachParams["basis"], now = new Date()): number =>
  now.getUTCFullYear() + (basis === "fy" && now.getUTCMonth() >= 6 ? 1 : 0);

/** A paper's year for the window, in the year basis, on the `publication`
 *  alias given (`articleYearExpr`'s rule). */
const windowPaperYear = (p: Pick<ReachParams, "basis">, alias: string): Prisma.Sql =>
  p.basis === "fy"
    ? Prisma.sql`YEAR(DATE_ADD(${Prisma.raw(alias)}.date_added_to_entrez, INTERVAL 6 MONTH))`
    : Prisma.sql`${Prisma.raw(alias)}.year`;

/** A counted link, under the window: the citing document `d` dated no later
 *  than the paper's year plus the window. The paper's year is `ok.wyear`
 *  where the `ok` derived table carries it (`OK_WYEAR`; twice as fast on
 *  staging, every stage: 8 s against 13 to 18 s), else looked up from the
 *  link alias given. */
const windowLinkSql = (
  p: Pick<ReachParams, "window" | "basis">,
  d = "d",
  paperYear: Prisma.Sql | string = "l",
): Prisma.Sql =>
  p.window === null
    ? Prisma.empty
    : Prisma.sql` AND ${Prisma.raw(d)}.year IS NOT NULL AND ${Prisma.raw(d)}.year <= ${
        typeof paperYear === "string"
          ? Prisma.sql`(SELECT ${windowPaperYear(p, "pw")} FROM publication pw WHERE pw.pmid = ${Prisma.raw(paperYear)}.pmid)`
          : paperYear
      } + ${p.window}`;
const OK_WYEAR = Prisma.sql`ok.wyear`;
/** `ok`'s column for `OK_WYEAR`, when a window is set. */
const okWindowCol = (p: Pick<ReachParams, "window" | "basis">): Prisma.Sql =>
  p.window === null ? Prisma.empty : Prisma.sql`, MAX(${windowPaperYear(p, "p")}) AS wyear`;

/** Research areas one URL can carry (report 26's cap). */
export const MAX_REACH_AREAS = 50;
/** Every person type: what the rail's Person type list means with none
 *  ticked, and what older links (its retired "All" box) say. The canonical
 *  query string carries it whenever no type is picked, since a URL with no
 *  `type` gets `DEFAULT_REACH_TYPES`. The reports' shared convention
 *  (`reportPersonTypes`, `lib/edit/person-filter.ts`). */
export const TYPE_ANY = PERSON_TYPE_ANY;
/** The value of the hidden `type` input the rail always sends beside the
 *  Person type boxes: empty, so the type filter drops it, but the key says the
 *  group was submitted (`parseReachParams`). */
export const TYPE_SENT = PERSON_TYPE_SENT;
/** Person type when the URL names none (Paul, 2026-11-29): full-time
 *  faculty, on every report (2026-12-01). Every door that means anyone
 *  (one scholar's block or line) says `type=any` (`downstream-reach-entry.ts`,
 *  `reachQueryString`). */
export const DEFAULT_REACH_TYPES = DEFAULT_PERSON_TYPES;
/**
 * Author position is report 9's radio (`POSITION_LABEL` in
 * `article-count-report.ts`, 2026-11-29): any, first, last, or first or last
 * (`either`). `positions` holds its meaning as the positions that count:
 * none (any), `first`, `last`, or both.
 */
export const REACH_POS_POSITIONS: Record<AuthorPosition, Position[]> = {
  any: [],
  first: ["first"],
  last: ["last"],
  either: ["first", "last"],
};
/** The radio choice `positions` stands for. */
export const reachPos = (positions: readonly Position[]): AuthorPosition =>
  positions.includes("middle") || positions.length === 0
    ? "any"
    : positions.includes("first") && positions.includes("last")
      ? "either"
      : positions[0] === "first"
        ? "first"
        : "last";
const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
/** A primary-affiliation code: report 26's rule, since codes can hold a space
 *  (`primary_org_code` is VarChar(32)). */
const INST_RE = /^[A-Za-z0-9 _-]{1,32}$/;
const INST_PREFIX = "inst:";
/** Report 26's limit on how many a URL may carry. */
const MAX_REACH_INSTS = 50;

/** View state, not filters: a URL with nothing else is bare. */
// `with` and `dir` are the retired Connections view's, and `min`, `focus`, `fp`
// and `xsort` the retired Shared reach view's (Paul, 2026-11-30): an old link
// may still carry them, so they are ignored, and still not filters.
const VIEW_KEYS = new Set([
  "view", "sort", "order", "dsort", "psort", "q", "page", "show", "with", "dir", "cby", "grp", "sub", "rev",
  "min", "focus", "fp", "xsort",
]);

/**
 * Every param is optional; a stray value is dropped. Defaults that do not
 * depend on the rest of the URL, so a link that carries only a person or a
 * unit still gets them: stages T0 and T1 unless a `stage` is given (`any` for
 * every stage), full-time faculty unless a `type` is given (`any` for every
 * person type), all five citing types, own work left out unless `own=in`.
 * The person type default changed what a URL with no `type` means (it was
 * every type): accepted, as the report has only run on staging; a URL that
 * named its types keeps its meaning.
 * The publication years start at `DEFAULT_FROM` on a bare URL only, as on
 * report 24.
 *
 * `own` is the rail's hidden-plus-checkbox pair: the form always sends `in`,
 * and the ticked "Leave out the authors' own work" box adds `out`, which wins.
 * `pos` is report 9's radio value (`any`, `first`, `last`, `either`); an old
 * link's list of positions (`pos=first&pos=last&pos=middle`, the checkboxes
 * it replaced) is read as the narrowest choice that keeps every paper it
 * listed: first and last alone is `either`, and any list with `middle` in it
 * is `any`, as is every position, so a middle-author link widens rather than
 * loses papers. `type=any` is every person type, as an empty submitted group
 * is. `area` and `inst` repeat (any of them); an old link's `unit=inst:CODE`
 * becomes an `inst`.
 */
export function parseReachParams(sp: URLSearchParams, opts: { t0Substage?: boolean } = {}): ReachParams {
  const bare = ![...sp.keys()].some((k) => !VIEW_KEYS.has(k));
  const { among, one, range, units: unitsGiven, people, basis, q, page } = citationParamReader(sp);
  const [from, to] = range("from", "to");
  // Every option ticked is the same as no filter (spec E2): one URL, no chips.
  const full = <T>(xs: T[], all: readonly T[]): T[] => (xs.length === all.length ? [] : xs);
  // The T0 split, only for a viewer who can see it (`opts.t0Substage`, the
  // caller's `canSeeT0Substage(session)`): otherwise `stage=T0-mech`,
  // `stage=T0-animal` and `therapy` are stray values, dropped like any other.
  // One part alone narrows T0; plain `T0`, or both parts, is all of T0, so
  // the canonical URL never carries `T0` beside a part.
  const staged = among("stage", STAGE_KEYS);
  const partsAsked = T0_SUBSTAGES.filter((s) => sp.getAll("stage").includes(T0_SUBSTAGE_STAGE_KEYS[s]));
  // Both parts together are plain T0 for anyone (the rail's own default URL,
  // opened by a viewer who cannot see the split): that reveals nothing.
  const partsGiven = opts.t0Substage || partsAsked.length === T0_SUBSTAGES.length ? partsAsked : [];
  const part = partsGiven.length === 1 && !staged.includes("T0") ? partsGiven[0] : null;
  const withT0 = partsGiven.length > 0 ? STAGE_KEYS.filter((k) => k === "T0" || staged.includes(k)) : staged;
  // Every stage with T0 narrowed to a part is still a filter.
  const stages = part ? withT0 : full(withT0, STAGE_KEYS);
  const positions = REACH_POS_POSITIONS[
    reachPos(
      sp.getAll("pos").flatMap((v): Position[] =>
        v === "any" ? ["first", "last", "middle"] : v === "either" ? ["first", "last"] : Object.hasOwn(POSITION_LABEL, v) ? [v as Position] : [],
      ),
    )
  ].slice();
  // `types` is the reports' shared reading (`reportPersonTypes`): a `type`
  // key with no value is the rail's marker that its Person type group was
  // submitted (`TYPE_SENT`), so a no-JS form with every box unticked means
  // every type, as an empty stage group does, not the default.
  // The primary affiliation is its own filter (several are ORed, and the
  // filter is ANDed with the rest, as on report 26); an old link's
  // `unit=inst:CODE` is read as it, and no `inst:` stays among the units.
  // That changes what an old link means, in two ways: an institution beside
  // a unit used to be ORed with it and is now ANDed; and an institution alone
  // no longer shows the D3 baseline, which keeps the affiliation and would
  // equal the selection.
  // Accepted: the report had only run on staging when this changed
  // (production turned it on 2026-12-01), so no long-lived link carries the
  // old reading.
  const units = unitsGiven.filter((u) => !u.startsWith(INST_PREFIX));
  // No `type`: full-time faculty, or every type for centers alone.
  const types = reportPersonTypes(sp, units);
  const legacyInsts = unitsGiven.filter((u) => u.startsWith(INST_PREFIX)).map((u) => u.slice(INST_PREFIX.length));
  const insts = [...new Set([...sp.getAll("inst"), ...legacyInsts].map((c) => c.trim()))]
    .filter((c) => INST_RE.test(c))
    .slice(0, MAX_REACH_INSTS);
  const own = sp.getAll("own");
  const areas = [...new Set(sp.getAll("area").map((a) => a.trim()))].filter((a) => ID_RE.test(a)).slice(0, MAX_REACH_AREAS);
  const pmid = sp.get("pmid")?.trim() ?? "";
  const docs = [...new Set(sp.getAll("doc").map((v) => (/^[1-9]\d{0,9}$/.test(v) ? Number(v) : 0)))]
    .filter((n) => n > 0)
    .slice(0, MAX_DOC_FILTERS);
  // The Connections view, and Shared reach after it, are retired (Paul,
  // 2026-11-30): an old `view=connections` or `view=shared` link is not a view
  // and opens Publications, under the rest of its filters.
  const view = one("view", REACH_VIEWS, "publications");
  const ctypes = full(among("ctype", REACH_TYPES), REACH_TYPES);
  const ticked = tickedTypes({ ctypes });
  // A type's sort needs the type: a type not ticked sorts by Furthest reach.
  const sortGiven = one("sort", Object.keys(REACH_SORT_LABEL) as ReachSort[], "reach");
  const sort = (REACH_TYPES as readonly string[]).includes(sortGiven) && !ticked.includes(sortGiven as ReachType) ? "reach" : sortGiven;
  // The cited-by filter applies on every view: Publications, Citing
  // documents and People (spec G); the group filter on Publications alone. One at a
  // time: a cited-by filter wins, and one for a type not ticked is dropped.
  const pubsView = view === "publications";
  const cby = ticked.find((t) => t === sp.get("cby")) ?? null;
  const grp = pubsView && cby === null ? (REACH_GROUPS.find((g) => g === sp.get("grp")) ?? null) : null;
  const sub = grp === "reach" && hasReachSplit(ticked) ? (REACH_SUBS.find((s) => s === sp.get("sub")) ?? null) : null;
  const psortGiven = one("psort", Object.keys(REACH_PEOPLE_SORT_LABEL) as ReachPeopleSort[], "beyond");
  const peopleSort =
    (REACH_TYPES as readonly string[]).includes(psortGiven) && !ticked.includes(psortGiven as ReachType) ? "beyond" : psortGiven;
  return {
    types,
    units,
    people,
    positions,
    basis,
    from: bare ? DEFAULT_FROM : from,
    to,
    stages:
      stages.length > 0 || sp.getAll("stage").some((v) => v === STAGE_ANY || (STAGE_KEYS as readonly string[]).includes(v))
        ? stages
        : [...DEFAULT_STAGES],
    ...(opts.t0Substage ? { substage: { part, therapy: sp.get(THERAPY_PARAM) === "1" } } : {}),
    ctypes,
    includeOwn: own.includes("in") && !own.includes("out"),
    areas,
    insts,
    pmid: /^\d{1,16}$/.test(pmid) ? pmid : null,
    docs,
    // A cited-by or group filter lists its own papers, so it wins over `show=all`.
    showAll: sp.get("show") === "all" && cby === null && grp === null,
    view,
    sort,
    cby,
    grp,
    sub,
    showReviews: (pubsView || view === "documents") && sp.get("rev") === "1",
    docSort: one("dsort", Object.keys(REACH_DOC_SORT_LABEL) as ReachDocSort[], "papers"),
    peopleSort,
    q,
    page,
    docRefs: null,
    window: REACH_WINDOWS.find((w) => String(w) === sp.get("win")) ?? null,
  };
}

/** The canonical query string: the download link, the scope line, the tabs,
 *  the headline filters and every count's link build on it. Always carries `type`,
 *  `basis` and `stage`, so it is never bare, and every person type is
 *  `type=any` (no `type` is the full-time faculty default). `page` rides only
 *  when asked for: any other change starts at page 1. */
export function reachQueryString(p: ReachParams, over: Partial<ReachParams> = {}): string {
  const x = { ...p, page: 1, ...over };
  const q = new URLSearchParams();
  appendPersonTypes(q, x.types);
  for (const u of x.units) q.append("unit", u);
  for (const c of x.people) q.append("person", c);
  if (reachPos(x.positions) !== "any") q.set("pos", reachPos(x.positions));
  if (x.stages.length === 0) q.set("stage", STAGE_ANY);
  const part = reachT0Part(x);
  for (const s of x.stages) q.append("stage", s === "T0" && part ? T0_SUBSTAGE_STAGE_KEYS[part] : s);
  if (x.substage?.therapy) q.set(THERAPY_PARAM, "1");
  for (const t of x.ctypes) q.append("ctype", t);
  if (x.includeOwn) q.set("own", "in");
  for (const a of x.areas) q.append("area", a);
  for (const i of x.insts) q.append("inst", i);
  if (x.window !== null) q.set("win", String(x.window));
  q.set("basis", x.basis);
  for (const k of ["from", "to"] as const) if (x[k] !== null) q.set(k, String(x[k]));
  if (x.pmid) q.set("pmid", x.pmid);
  for (const d of x.docs) q.append("doc", String(d));
  // A cited-by or group filter wins over `show=all` (`parseReachParams`).
  if (x.showAll && !(x.view === "publications" && (x.cby || x.grp))) q.set("show", "all");
  if (x.view !== "publications") q.set("view", x.view);
  // The cited-by filter rides on every view, the group filter on
  // Publications alone, the unfolded reviews on Publications and Citing
  // documents; at most one filter (`parseReachParams`).
  if (x.cby) q.set("cby", x.cby);
  else if (x.view === "publications" && x.grp) {
    q.set("grp", x.grp);
    if (x.grp === "reach" && x.sub && hasReachSplit(tickedTypes(x))) q.set("sub", x.sub);
  }
  if ((x.view === "publications" || x.view === "documents") && x.showReviews) q.set("rev", "1");
  if (x.sort !== "reach") q.set("sort", x.sort);
  if (x.docSort !== "papers") q.set("dsort", x.docSort);
  if (x.peopleSort !== "beyond") q.set("psort", x.peopleSort);
  if (x.q) q.set("q", x.q);
  if (x.page > 1) q.set("page", String(x.page));
  return q.toString();
}

/** Nothing set beyond what a bare URL gets (the "Reset to defaults" test). */
export function isReachDefault(p: ReachParams): boolean {
  const filters = (x: ReachParams) =>
    reachQueryString(x, {
      view: "publications",
      sort: "reach",
      docSort: "papers",
      peopleSort: "beyond",
      q: "",
      showAll: false,
      cby: null,
      grp: null,
      sub: null,
      showReviews: false,
    });
  return filters(p) === filters(parseReachParams(new URLSearchParams()));
}

/**
 * The query string behind every number on the page: the list of exactly the
 * records that number counts. The body builds each link from these and the
 * tests load each one and compare its length with the count
 * (`downstream-reach-report.test.ts`). A link into a list drops the search and
 * `show=all`, neither of which any count is taken under.
 */
export function reachLinks(p: ReachParams) {
  // A count of cited papers opens them all: no cited-by or group filter, and
  // the reviews-only group unfolded (`rev=1`). So the Publications tab and
  // "Hide papers not cited downstream" open with it unfolded, where spec F3
  // and the reference page keep it folded: a decision, because the tab's
  // count is every cited paper and a count opens exactly the list it counts.
  // The folded default is a bare URL, Clear and Reset; the fold's own counts
  // (`group("reviews")`) open the reviews-only papers.
  const qs = (over: Partial<ReachParams>) =>
    reachQueryString(p, { q: "", showAll: false, cby: null, grp: null, sub: null, showReviews: true, ...over });
  // The header's filters keep the order the reader chose. A cited-by filter
  // brings its type's order only over the default, or over the order the
  // filter it replaces brought (`byFilter`); leaving a filter takes that one
  // back to the default and keeps any other.
  const byFilter = p.cby !== null && p.sort === p.cby;
  const sortUnder = (t: ReachType): ReachSort => (p.sort === "reach" || byFilter ? t : p.sort);
  const sortWithout: ReachSort = byFilter ? "reach" : p.sort;
  const peopleSortUnder = (t: ReachType): ReachPeopleSort =>
    p.peopleSort === "beyond" || p.peopleSort === p.cby ? t : p.peopleSort;
  return {
    /** The Publications tab: papers cited by a ticked type. */
    cited: () => qs({ view: "publications" }),
    /** The headline's N: every publication in scope. */
    scope: () => qs({ view: "publications", showAll: true }),
    /** Papers cited by that type, with only that type ticked (the
     *  Bibliometrics block's lines). */
    type: (t: ReachType) => qs({ view: "publications", ctypes: [t] }),
    /** A cited-by filter (spec F2): every paper with a counted citing
     *  document of that type, sorted by it unless another order was chosen. */
    citedBy: (t: ReachType) => qs({ view: "publications", cby: t, sort: sortUnder(t), showReviews: false }),
    /** The header's cited-by filter on the open tab (spec G: it applies on
     *  every tab): on Citing documents, that type's documents alone; on
     *  People, the people with a paper it cites, sorted by it unless another
     *  order was chosen; on Publications, `citedBy`. Its count is that list's: `docTypes[t]`,
     *  `peopleByType[t]` or `typePapers[t]`. */
    citedByHere: (t: ReachType) =>
      p.view === "documents"
        ? qs({ view: "documents", cby: t, showReviews: false })
        : p.view === "people"
          ? qs({ view: "people", cby: t, peopleSort: peopleSortUnder(t) })
          : qs({ view: "publications", cby: t, sort: sortUnder(t), showReviews: false }),
    /** One paper on the Publications view (a Citing documents row's "Cites"
     *  line): the `pmid` filter, so the list is exactly that paper. */
    paper: (pmid: string) => qs({ view: "publications", pmid }),
    /** A Publications row's research area: the list the row is on, narrowed
     *  to that one area in place of any ticked (the search, the cited-by or
     *  group filter and `show=all` stay; page 1). */
    area: (id: string) => reachQueryString(p, { view: "publications", areas: [id] }),
    /** A Citing documents group header and the folded reviews bar (spec G1):
     *  the documents of that type, one flat list. */
    docType: (t: ReachType) => qs({ view: "documents", cby: t }),
    /** A reach group (spec F1): the reach bar's legend and the headline. */
    group: (g: ReachGroup) => qs({ view: "publications", grp: g, sort: sortWithout, showReviews: false }),
    /** One part of the reach group (the headline's split line, Paul,
     *  2026-11-30): `ReachData.subs[s]`'s list. */
    subgroup: (s: ReachSub) => qs({ view: "publications", grp: "reach", sub: s, sort: sortWithout, showReviews: false }),
    /** A Publications row's drill-down (a count chip's list, and "Show all
     *  N"'s): that paper's citing documents of one type (the cited-by filter,
     *  so the rail's Citing type stays as the reader set it; a type not
     *  ticked has no cited-by filter, and is ticked alone instead); with no
     *  type, of every ticked type. */
    paperDocs: (pmid: string, t: ReachType | null) =>
      qs({ view: "documents", pmid, ...(t === null ? {} : tickedTypes(p).includes(t) ? { cby: t, showReviews: false } : { ctypes: [t] }) }),
    /** A Citing documents row: the listed papers it cites. null when the URL
     *  can carry no more `doc` filters; the count is then not shown. */
    docPapers: (docId: number) =>
      p.docs.includes(docId) || p.docs.length < MAX_DOC_FILTERS
        ? qs({ view: "publications", docs: [...new Set([...p.docs, docId])] })
        : null,
    /** A People row's papers in scope (spec G2): every first- or senior-author
     *  paper of theirs under the filters, cited or not. */
    personScope: (cwid: string) =>
      qs({ view: "publications", people: [cwid], positions: peoplePositions(p) ?? [], showAll: true, showReviews: false }),
    /** A People row's papers cited beyond reviews: their first reach group. */
    personBeyond: (cwid: string) =>
      qs({ view: "publications", people: [cwid], positions: peoplePositions(p) ?? [], grp: "reach", sort: "reach", showReviews: false }),
    /** A People row's chip (spec G2): their papers a type cites, sorted by it
     *  ("Open in Publications"); the `person-papers` route lists the same. */
    personCitedBy: (cwid: string, t: ReachType) =>
      qs({ view: "publications", people: [cwid], positions: peoplePositions(p) ?? [], cby: t, sort: t, showReviews: false }),
    /** A tab. The cited-by filter applies on every tab, so it rides along;
     *  the search does not (it means a different thing on each tab). */
    view: (v: ReachView) =>
      qs({
        view: v,
        cby: p.cby,
        // As on Publications, the tab's count is every citing document, so
        // the tab opens with the systematic reviews unfolded. A cited-by
        // filter's list is flat: nothing to unfold.
        showReviews: p.cby === null && (v === "publications" || v === "documents"),
      }),
  };
}

/** The author positions the People view counts: first or senior (last), and
 *  within the `pos` filter when one is set. null = the filter leaves neither. */
export function peoplePositions(p: Pick<ReachParams, "positions">): Position[] | null {
  const firstOrSenior: Position[] = ["first", "last"];
  if (p.positions.length === 0) return firstOrSenior;
  const both = firstOrSenior.filter((k) => p.positions.includes(k));
  return both.length > 0 ? both : null;
}

// ---------------------------------------------------------------------------
// Access: report 24's rule, behind the flag.
// ---------------------------------------------------------------------------

type SessionLike = Pick<EditSession, "cwid" | "isSuperuser" | "isCommsSteward" | "isDeveloper">;

/** The gate, for the page and the index: the flag on, and report 24's gate.
 *  With the flag off nothing is read. */
export async function canViewDownstreamReachReport(session: EditSession): Promise<boolean> {
  return isDownstreamReachReportEnabled() && (await canViewPolicyCitationsReport(session));
}

/**
 * Where a bare first visit lands (report 24's `policyCitationLanding`): the
 * report's defaults narrowed to the units the viewer administers, as a query
 * string, or null to render the bare URL as it is (every unit).
 *
 * This report holds institutions apart from the other units, as report 26
 * does (`portfolioLanding`): `unit` (departments, divisions, centers, OR-ed)
 * AND `inst` (OR-ed). So the viewer's units are one filter state when they
 * are all departments, divisions and centers (`unit`), or all institutions
 * (`inst`, however many). A viewer with both has no filter state that means
 * "any of mine" (the two would be AND-ed): they land on every unit, not on a
 * narrower or an empty view. So does a value the parser would drop.
 */
export async function reachLanding(session: SessionLike): Promise<string | null> {
  const mine = await loadViewerUnits(session);
  if (mine === null || mine.length === 0) return null;
  const insts = mine.filter((u) => u.startsWith(INST_PREFIX)).map((u) => u.slice(INST_PREFIX.length));
  const units = mine.filter((u) => !u.startsWith(INST_PREFIX));
  if (units.length > 0 && insts.length > 0) return null;
  // The person type the viewer's units open on: every type for centers alone.
  const qs = reachQueryString({ ...parseReachParams(new URLSearchParams()), units, types: defaultPersonTypes(units), insts });
  const got = parseReachParams(new URLSearchParams(qs));
  return got.units.length === units.length && got.insts.length === insts.length ? qs : null;
}

/** The citing documents a `doc` filter names, by id (a public fact about the
 *  document, so there is nothing to scope). An id that is not a citing
 *  document of a known type is left out, and the filter then matches nothing. */
export async function loadReachDocRefs(ids: readonly number[]): Promise<ReachDocRef[]> {
  if (ids.length === 0) return [];
  const raw = await db.read.$queryRaw<{ id: number; level: string; dedup_key: string; title: string }[]>`
    SELECT d.id, d.level, d.dedup_key, d.title
      FROM citing_document d
     WHERE d.id IN (${Prisma.join([...ids])})`;
  const byId = new Map(raw.map((r) => [Number(r.id), r]));
  return ids.flatMap((id) => {
    const r = byId.get(id);
    const type = r ? reachTypeOfLevel(r.level) : null;
    return r && type ? [{ id, level: r.level, type, dedupKey: r.dedup_key, title: r.title }] : [];
  });
}

/** What the page and the download both do after parsing: resolve the `doc`
 *  filters. */
export async function resolveReachParams(p: ReachParams): Promise<ReachParams> {
  return { ...p, docRefs: await loadReachDocRefs(p.docs) };
}

// ---------------------------------------------------------------------------
// SQL
// ---------------------------------------------------------------------------

/** The link flag that marks own work, per level. No other level has one: a
 *  flag left on a link whose document was since retyped (a clinical article
 *  that PubMed now types as a guideline keeps `ownWork`) is not own work,
 *  because the rollup for its new level counts it. */
export const OWN_FLAG: Record<string, "ownWork" | "ownTrial"> = { clinical: "ownWork", trial: "ownTrial" };

export const ownFlagSql = (l: string, flag: "ownWork" | "ownTrial"): Prisma.Sql =>
  Prisma.sql`COALESCE(JSON_CONTAINS(${Prisma.raw(l)}.evidence, 'true', ${Prisma.raw(`'$.${flag}'`)}), 0) = 1`;

/** A link that is the authors' own work, exactly as the rollups test it
 *  (`CLINICAL_COUNT_SQL`, and `trial_count` in etl/policy-citations): a
 *  clinical article sharing a confirmed author with the paper, or a trial one
 *  of the paper's authors is an investigator on. The level leads each test, so
 *  the JSON is read only on links that can carry the flag. */
const ownLinkSql = (l: string, d: string): Prisma.Sql =>
  Prisma.sql`(${Prisma.join(
    Object.entries(OWN_FLAG).map(
      ([level, flag]) => Prisma.sql`(${Prisma.raw(d)}.level = '${Prisma.raw(level)}' AND ${ownFlagSql(l, flag)})`,
    ),
    " OR ",
  )})`;

/** Which links count, on the link alias `l` and its document `d`: all of
 *  them, or all but own work. */
const countedLinkSql = (p: Pick<ReachParams, "includeOwn">, l = "l", d = "d"): Prisma.Sql =>
  p.includeOwn ? Prisma.empty : Prisma.sql`AND NOT ${ownLinkSql(l, d)}`;

/** `MIN()` of this over a citing document's rows names the one that stands
 *  for it, in report 25's layout (`REP_SQL`, read by `parseRep`): granted
 *  before application, then earliest year, then lowest id. Only a patent has
 *  a kind, so `details` is read for patents alone. */
const DOC_REP_SQL = Prisma.sql`CONCAT(IF(d.level = 'patent' AND JSON_UNQUOTE(JSON_EXTRACT(d.details, '$.kind')) = 'application', '1', '0'), LPAD(COALESCE(d.year, 9999), 4, '0'), LPAD(d.id, 10, '0'))`;

/** What one "citing document" is, within a level (`d` = `citing_document`):
 *  the article for a clinical study, the `dedup_key` for everything else. */
const UNIT_SQL = Prisma.sql`IF(d.level = 'clinical', CAST(d.id AS CHAR), d.dedup_key)`;

/** The SQL form of `stageKeyOf(…) !== "none"`, on `p`; never NULL. */
const stagedSql = (): Prisma.Sql =>
  Prisma.sql`COALESCE(p.translational_stage IN (${Prisma.join([...TRANSLATIONAL_STAGES])}) AND ${STAGE_NOT_LOW}, 0)`;

/** The stage filter, on `p`. Every key ticked is no filter at all. With the
 *  T0 split (`substage`, internal only): T0 narrowed to a part reads the
 *  paper's label, an unlabelled T0 paper (NULL: not labelled, never "no")
 *  going with Mechanism and discovery as the page draws it; and "tests a
 *  therapy" narrows whatever stages are picked. */
function stageSql(p: Pick<ReachParams, "stages" | "substage">): Prisma.Sql {
  const therapy = p.substage?.therapy ? Prisma.sql`AND p.therapeutic_intervention = 1` : Prisma.empty;
  const part = reachT0Part(p);
  const { stages } = p;
  if (stages.length === 0 || (part === null && STAGE_KEYS.every((k) => stages.includes(k)))) return therapy;
  const shown = stages.filter((s): s is TranslationalStage => s !== "none" && !(part !== null && s === "T0"));
  const parts: Prisma.Sql[] = [];
  if (shown.length > 0) {
    parts.push(Prisma.sql`(p.translational_stage IN (${Prisma.join(shown)}) AND ${STAGE_NOT_LOW})`);
  }
  if (part !== null) {
    parts.push(
      Prisma.sql`(p.translational_stage = ${"T0"} AND ${STAGE_NOT_LOW} AND ${
        part === "animal" ? Prisma.sql`p.in_vivo = 1` : Prisma.sql`(p.in_vivo = 0 OR p.in_vivo IS NULL)`
      })`,
    );
  }
  if (stages.includes("none")) parts.push(Prisma.sql`${stagedSql()} = 0`);
  const stage = Prisma.sql`AND (${Prisma.join(parts, " OR ")})`;
  return p.substage?.therapy ? Prisma.sql`${stage} ${therapy}` : stage;
}

/** The paper's T0 label columns, aggregated on `alias`, under neutral names:
 *  only for a viewer who can see the split (`substage`), else nothing. */
const substageCols = (p: Pick<ReachParams, "substage">, alias: "p" | "ok" = "p"): Prisma.Sql =>
  !p.substage
    ? Prisma.empty
    : alias === "p"
      ? Prisma.sql`, MAX(p.in_vivo) AS t0_animal, MAX(p.therapeutic_intervention) AS therapy`
      : Prisma.sql`, MAX(ok.t0_animal) AS t0_animal, MAX(ok.therapy) AS therapy`;
type SubstageCols = { t0_animal?: Num | boolean | null; therapy?: Num | boolean | null };
/** A row's part and therapy marker, for that viewer only. */
const substageOf = (
  p: Pick<ReachParams, "substage">,
  stage: StageKey,
  r: SubstageCols,
): Pick<ReachPubCounts, "part" | "therapy"> => {
  if (!p.substage) return {};
  const flag = (v: Num | boolean | null | undefined) => (v === null || v === undefined ? null : Boolean(Number(v)));
  return { part: t0PartOf(stage, flag(r.t0_animal)), therapy: flag(r.therapy) };
};

/** One `doc` filter, on `p`: the papers that citing document cites, under the
 *  own-work rule (`ownLinkSql`). A clinical study is found by the links' index on its id; any
 *  other document by its level (indexed) and `dedup_key`. */
function docFilterSql(p: Pick<ReachParams, "includeOwn" | "window" | "basis">, ref: ReachDocRef): Prisma.Sql {
  // The level is known here, so the own-work test is that level's flag, or
  // nothing for a level that has none.
  const flag = OWN_FLAG[ref.level];
  const counted = p.includeOwn || !flag ? Prisma.empty : Prisma.sql`AND NOT (${ownFlagSql("l2", flag)})`;
  // Under the window the document's year is needed, so a clinical study joins its row too.
  if (ref.level === "clinical" && p.window === null) {
    return Prisma.sql`AND p.pmid IN (SELECT l2.pmid FROM publication_citing_document l2
                    WHERE l2.citing_document_id = ${ref.id} ${counted})`;
  }
  const doc = ref.level === "clinical" ? Prisma.sql`d2.id = ${ref.id}` : Prisma.sql`d2.level = ${ref.level} AND d2.dedup_key = ${ref.dedupKey}`;
  return Prisma.sql`AND p.pmid IN (SELECT l2.pmid FROM citing_document d2
                     JOIN publication_citing_document l2 ON l2.citing_document_id = d2.id
                    WHERE ${doc} ${counted}${windowLinkSql(p, "d2", "l2")})`;
}

/** The paper's own filters, as conditions on `p` (`publication`): years,
 *  stage and research area. */
export function citedPaperSql(
  p: Pick<ReachParams, "basis" | "from" | "to" | "stages" | "areas" | "substage">,
): Prisma.Sql {
  return Prisma.sql`${pubYearSql(p)}
       ${stageSql(p)}
       ${
         p.areas.length > 0
           ? Prisma.sql`AND p.pmid IN (SELECT pt_a.pmid FROM publication_topic pt_a WHERE pt_a.parent_topic_id IN (${Prisma.join(p.areas)}) AND pt_a.score >= ${TOPIC_ACTIVITY_SCORE_FLOOR})`
           : Prisma.empty
       }`;
}

/** The primary affiliation, on a `scholar` alias: report 26's clause (any of
 *  the institutions), ANDed with the rest of the people filters. */
export const reachInstSql = (p: Pick<ReachParams, "insts">, scholar = "s"): Prisma.Sql =>
  p.insts.length > 0
    ? personFilterSql({ types: [], unitValues: p.insts.map((c) => `${INST_PREFIX}${c}`) }, { scholar })
    : Prisma.empty;

/** The authorship half of the scope (`policyScopeSql`, on `pa` and `s`), and
 *  the primary affiliation. */
const reachScopeSql = (p: ReachParams): Prisma.Sql => Prisma.sql`${policyScopeSql(p)} ${reachInstSql(p)}`;

/** Which publications are in scope, as conditions on `p` (`publication`):
 *  years, stage, research area, one paper, and the citing-document filters.
 *  The authorship half of the scope is `reachScopeSql`. */
export function reachPubSql(p: ReachParams): Prisma.Sql {
  const docs =
    p.docs.length === 0
      ? Prisma.empty
      : p.docRefs === null || p.docRefs.length !== p.docs.length
        ? Prisma.sql`AND 1 = 0`
        : Prisma.join(p.docRefs.map((ref) => docFilterSql(p, ref)), " ");
  const cutoff = reachWindowCutoff(p);
  return Prisma.sql`${citedPaperSql(p)}
       ${cutoff === null ? Prisma.empty : Prisma.sql`AND ${windowPaperYear(p, "p")} <= ${cutoff}`}
       ${p.pmid ? Prisma.sql`AND p.pmid = ${p.pmid}` : Prisma.empty}
       ${docs}`;
}

/** Whether every count can be read off the rollup columns: only while own
 *  work is left out, since that is what the rollups count, and with no
 *  citation window, which the rollups cannot apply. */
export const usesRollups = (p: Pick<ReachParams, "includeOwn" | "window">): boolean => !p.includeOwn && p.window === null;

/** The rollup column on `publication` for each ranked level (report 24's). */
const RANKED_ROLLUP: Record<"authority" | "guideline" | "consensus" | "review", string> = {
  authority: "p.authority_count",
  guideline: "p.guideline_count",
  consensus: "p.consensus_count",
  review: "p.review_count",
};
/** The sum of the ranked-level rollups behind a type, from `REACH_LEVELS`. */
const rankedRollup = (levels: readonly (keyof typeof RANKED_ROLLUP)[]): Prisma.Sql =>
  Prisma.raw(levels.length === 1 ? RANKED_ROLLUP[levels[0]] : `(${levels.map((l) => RANKED_ROLLUP[l]).join(" + ")})`);

const ROLLUP_COL: Record<ReachType, Prisma.Sql> = {
  clinical: Prisma.sql`p.clinical_cite_count`,
  trial: Prisma.sql`p.trial_count`,
  policy: rankedRollup(REACH_LEVELS.policy),
  review: rankedRollup(REACH_LEVELS.review),
  patent: Prisma.sql`p.patent_family_count`,
};

/** One per level and `dedup_key` among a type's ranked levels: the sum of
 *  their rollups. */
const rankedLive = (levels: readonly string[]): Prisma.Sql =>
  Prisma.sql`COUNT(DISTINCT CASE WHEN d.level IN (${Prisma.join([...levels])}) THEN CONCAT(d.level, '|', d.dedup_key) END)`;

/** Citing documents of one type among the joined links, as the rollups count
 *  them (see the module comment). */
const LIVE_COUNT: Record<ReachType, Prisma.Sql> = {
  clinical: Prisma.sql`COUNT(DISTINCT CASE WHEN d.level = 'clinical' THEN d.id END)`,
  trial: Prisma.sql`COUNT(DISTINCT CASE WHEN d.level = 'trial' THEN d.dedup_key END)`,
  policy: rankedLive(REACH_LEVELS.policy),
  review: rankedLive(REACH_LEVELS.review),
  patent: Prisma.sql`COUNT(DISTINCT CASE WHEN d.level = 'patent' THEN d.dedup_key END)`,
};

/**
 * `ok`: the publications in scope, one row each. The authorship test runs
 * here, once per publication (`GROUP BY` folds a paper with several matching
 * authors), so a query that goes on to read links never tests it per link.
 * `STRAIGHT_JOIN` pins the order as written: the publications, then each
 * one's authorships by index. `cited` narrows to papers the rollups say are
 * cited; `cols` adds columns of `p`, aggregated.
 */
function okSql(p: ReachParams, opts: { cited?: Prisma.Sql; cols?: Prisma.Sql } = {}): Prisma.Sql {
  return Prisma.sql`(SELECT STRAIGHT_JOIN p.pmid${opts.cols ?? Prisma.empty}
              FROM publication p
              JOIN publication_author pa ON pa.pmid = p.pmid
              JOIN scholar s ON s.cwid = pa.cwid
             WHERE ${opts.cited ? Prisma.sql`${opts.cited} AND` : Prisma.empty} ${reachScopeSql(p)}
               ${reachPubSql(p)}
             GROUP BY p.pmid) ok`;
}

/** "Cited by at least one document of these types". */
const citedSql = (col: Record<ReachType, Prisma.Sql>, types: readonly ReachType[]): Prisma.Sql =>
  Prisma.sql`(${Prisma.join(types.map((t) => Prisma.sql`${col[t]} > 0`), " OR ")})`;

type Num = bigint | number;
const num = (v: Num | null): number | null => (v === null ? null : Number(v));
type CountCols = Record<`n_${ReachType}`, Num>;
const toCounts = (r: CountCols): ReachCounts =>
  Object.fromEntries(REACH_TYPES.map((t) => [t, Number(r[`n_${t}`])])) as ReachCounts;
const NO_COUNTS: ReachCounts = Object.fromEntries(REACH_TYPES.map((t) => [t, 0])) as ReachCounts;
const NO_COUNT_COLS: CountCols = Object.fromEntries(REACH_TYPES.map((t) => [`n_${t}`, 0])) as CountCols;

// ---------------------------------------------------------------------------
// Publications
// ---------------------------------------------------------------------------

export type ReachPubCounts = ReachCounts & {
  pmid: string;
  year: number | null;
  /** The displayed stage, or "none". */
  stage: StageKey;
  /** A T0 paper's part (null for any other stage), and whether the paper
   *  tests a therapy (null: not labelled). Internal only: set only for a
   *  viewer who can see the T0 split (`ReachParams.substage`). */
  part?: T0Part | null;
  therapy?: boolean | null;
};

/**
 * One row per publication in scope cited by at least one document of ANY of
 * the five types, with its five counts, unsorted: fetched once, and the reach
 * groups, the cited-by filters, the tab count and the listed rows are all
 * folded from it in Node (as report 24 does), so a count and the list it
 * opens cannot disagree.
 *
 * Rollups (own work left out): `publication p`, the counts are its columns,
 * and the link table is not read. `STRAIGHT_JOIN` pins the order as written:
 * the publications, then each one's authorships by index; `GROUP BY` folds a
 * paper with several matching authors back to one row.
 *
 * Live (own work included): the aggregate over the links of `ok`, read by
 * primary key. The join is the "cited" test: a paper with no link at a known
 * level makes no row. This is the only place the aggregate is evaluated; the
 * other loaders take its rows (`loadReachPeople`) or do not need it
 * (`docGroupsSql`).
 */
export async function loadReachCounts(p: ReachParams): Promise<ReachPubCounts[]> {
  type Row = CountCols & SubstageCols & { pmid: string; year: Num | null; stage: string | null; confidence: string | null };
  const raw = usesRollups(p)
    ? await db.read.$queryRaw<Row[]>`
    SELECT STRAIGHT_JOIN p.pmid AS pmid, MAX(p.year) AS year, MAX(p.translational_stage) AS stage,
           MAX(p.translational_stage_confidence) AS confidence${substageCols(p)},
           ${Prisma.join(REACH_TYPES.map((t) => Prisma.sql`MAX(${ROLLUP_COL[t]}) AS ${Prisma.raw(`n_${t}`)}`), ", ")}
      FROM publication p
      JOIN publication_author pa ON pa.pmid = p.pmid
      JOIN scholar s ON s.cwid = pa.cwid
     WHERE ${citedSql(ROLLUP_COL, REACH_TYPES)}
       AND ${reachScopeSql(p)}
       ${reachPubSql(p)}
     GROUP BY p.pmid`
    : await db.read.$queryRaw<Row[]>`
    SELECT STRAIGHT_JOIN ok.pmid AS pmid, MAX(ok.year) AS year, MAX(ok.stage) AS stage,
           MAX(ok.confidence) AS confidence${substageCols(p, "ok")},
           ${Prisma.join(REACH_TYPES.map((t) => Prisma.sql`${LIVE_COUNT[t]} AS ${Prisma.raw(`n_${t}`)}`), ", ")}
      FROM ${okSql(p, {
        cols: Prisma.sql`, MAX(p.year) AS year, MAX(p.translational_stage) AS stage, MAX(p.translational_stage_confidence) AS confidence${substageCols(p)}${okWindowCol(p)}`,
      })}
      JOIN publication_citing_document l ON l.pmid = ok.pmid
      JOIN citing_document d ON d.id = l.citing_document_id
     WHERE d.level IN (${Prisma.join(ALL_LEVELS)})
       ${countedLinkSql(p)}
       ${windowLinkSql(p, "d", OK_WYEAR)}
     GROUP BY ok.pmid`;
  return raw.map((r) => {
    const stage = stageKeyOf(r.stage, r.confidence);
    return { pmid: r.pmid, year: num(r.year), stage, ...substageOf(p, stage, r), ...toCounts(r) };
  });
}

/** The rows cited by a document of one of these types: what the Publications
 *  view lists, and what a tile counts. */
export function listedFor<T extends ReachCounts>(rows: readonly T[], types: readonly ReachType[]): T[] {
  return rows.filter((r) => types.some((t) => r[t] > 0));
}

/** Papers cited by each type, whatever is ticked: the cited-by filters. Each
 *  equals `listedFor(rows, [type]).length`, the list its link opens. */
export function papersByType(rows: readonly ReachCounts[]): ReachCounts {
  return Object.fromEntries(REACH_TYPES.map((t) => [t, listedFor(rows, [t]).length])) as ReachCounts;
}

/** A row's Total: its citing documents of the ticked types (spec B2). No
 *  document is stored under two types (#3608), so the sum double counts
 *  nothing; it equals the Citing documents view for the paper and those types. */
export const reachTotal = (r: ReachCounts, types: readonly ReachType[]): number =>
  types.reduce((n, t) => n + r[t], 0);

/** A row's place in the Furthest reach order: the first ticked type in
 *  `REACH_TYPE_ORDER` that cites it; past the end when none does. */
export function reachRank(r: ReachCounts, types: readonly ReachType[]): number {
  const order = REACH_TYPE_ORDER.filter((t) => types.includes(t));
  const i = order.findIndex((t) => r[t] > 0);
  return i < 0 ? order.length : i;
}

/** Furthest reach (the default, spec F1) orders by `reachRank`; a count sort
 *  by that count, highest first. Either breaks ties by the Total, highest
 *  first, then the newest. "Newest" and "Oldest" order by year, then the
 *  Total. Then the PMID, so the order is stable. `types` are the ticked ones:
 *  the Total adds up those columns only. */
export function sortReachPublications<T extends ReachPubCounts>(
  rows: readonly T[],
  sort: ReachSort,
  types: readonly ReachType[],
): T[] {
  const total = (r: T) => reachTotal(r, types);
  const byTotal = (a: T, b: T) => total(b) - total(a);
  const newest = (a: T, b: T) => (b.year ?? 0) - (a.year ?? 0);
  const keys: ((a: T, b: T) => number)[] =
    sort === "year"
      ? [newest, byTotal]
      : sort === "oldest"
        ? [(a, b) => (a.year ?? 9999) - (b.year ?? 9999), byTotal]
        : sort === "reach"
          ? [(a, b) => reachRank(a, types) - reachRank(b, types), byTotal, newest]
          : sort === "cited"
            ? [byTotal, newest]
            : [(a, b) => b[sort] - a[sort], byTotal, newest];
  return [...rows].sort((a, b) => {
    for (const k of keys) {
      const d = k(a, b);
      if (d) return d;
    }
    return a.pmid.localeCompare(b.pmid);
  });
}

// ---------------------------------------------------------------------------
// Baseline (spec D3)
// ---------------------------------------------------------------------------

/** The baseline's params: every filter but research area and org unit, so it
 *  answers "is this area or unit above or below the rest?" */
export const reachBaselineParams = (p: ReachParams): ReachParams => ({ ...p, areas: [], units: [] });
/** Shown only when it differs from the selection: a research area or unit is set. */
export const hasReachBaseline = (p: Pick<ReachParams, "areas" | "units">): boolean => p.areas.length > 0 || p.units.length > 0;

/** `reach`: the baseline's first reach group (the headline's rule, spec F1). */
export type ReachBaseline = { reach: number; scope: number };

/** The baseline's N of M: a second counts query and scope total (about 1 s
 *  at T0 and T1 on staging; 3 to 5 s at every stage with no year limit). Its
 *  links are `reachLinks(reachBaselineParams(p))`: `group("reach")` and
 *  `scope()`. null when not shown. */
export async function loadReachBaseline(p: ReachParams): Promise<ReachBaseline | null> {
  if (!hasReachBaseline(p)) return null;
  const { cited, total } = await loadReachCitedOfTotal(reachBaselineParams(p));
  return { reach: cited, scope: total };
}

/** "Cited / total" under exactly these params: the papers cited beyond
 *  reviews (the headline's rule) of the papers in scope. For one stage key,
 *  give it `reachStageParams`. */
export async function loadReachCitedOfTotal(p: ReachParams): Promise<{ cited: number; total: number }> {
  const [counts, total] = await Promise.all([loadReachCounts(p), loadScopeTotal(p)]);
  return { cited: listedFor(counts, reachBeyondTypes(tickedTypes(p))).length, total };
}

/** The params narrowed to one stage-filter value: a stage key, or one part of
 *  T0 (`T0_SUBSTAGE_STAGE_KEYS`, which needs a viewer who can see the split:
 *  parse the link back with `t0Substage`). */
export function reachStageParams(
  p: ReachParams,
  key: StageKey | (typeof T0_SUBSTAGE_STAGE_KEYS)[T0Substage],
): ReachParams {
  const part = T0_SUBSTAGES.find((s) => T0_SUBSTAGE_STAGE_KEYS[s] === key) ?? null;
  if (part) return { ...p, stages: ["T0"], substage: { part, therapy: p.substage?.therapy ?? false } };
  return { ...p, stages: [key as StageKey], ...(p.substage ? { substage: { ...p.substage, part: null } } : {}) };
}

/** "39%": a share of a selection, rounded; "0%" of nothing. */
export const reachShare = (cited: number, scope: number): string =>
  `${scope > 0 ? Math.round((cited / scope) * 100) : 0}%`;

/** Whose baseline it is: WCM. The baseline keeps the primary affiliation and
 *  the person type (`reachBaselineParams`), so the label names them when set:
 *  the default view's reads "WCM overall, full-time faculty". One or two
 *  institutions by name, more by how many (report 26's summary). */
export const reachBaselineLabel = (p: Pick<ReachParams, "insts"> & { types?: readonly string[] }): string => {
  const who =
    p.insts.length === 0
      ? "WCM overall"
      : `${p.insts.length <= 2 ? p.insts.map(institutionDisplayName).join(" and ") : `${p.insts.length} institutions`} overall`;
  const types = p.types ?? [];
  if (types.length === 0) return who;
  if (types.length > 1) return `${who}, ${types.length} person types`;
  const label = formatRoleCategory(types[0]) ?? types[0];
  return `${who}, ${/^\p{Lu}\p{Ll}/u.test(label) ? label[0].toLowerCase() + label.slice(1) : label}`;
};

/** Every publication in scope, cited or not: the headline's "of N".
 *  The same scope as `loadScopePage`, which lists them.
 *
 *  `STRAIGHT_JOIN` pins the order as written, as in `okSql`: the publications
 *  under their own filters, then each one's authorships by index. It changes
 *  the plan and not the result. Left to itself MySQL drove this from a full
 *  scan of `publication_author` (measured on staging: `pa` type ALL, 299,227
 *  rows; 3.0 to 5.2 s for T0 and T1 with no year filter, 4.3 to 6.9 s for
 *  every stage), while the counts query beside it, driven from `publication`,
 *  answered the default view in under a second. Do not rewrite the authorship
 *  test as `EXISTS` or `IN (subquery)`: the optimizer turns either into a
 *  semi-join that scans `publication_author` first again (6 to 13 s). */
/** The papers a window leaves out as too young (spec D4): every paper in
 *  scope published after the cutoff, with no window. Their list is
 *  `reachLinks(reachYoungParams(p)).scope()`. null with no window. */
export function reachYoungParams(p: ReachParams): ReachParams | null {
  const cutoff = reachWindowCutoff(p);
  if (cutoff === null || (p.to !== null && p.to <= cutoff)) return null;
  return { ...p, window: null, from: Math.max(p.from ?? cutoff + 1, cutoff + 1) };
}

/** Papers in scope per calendar publication year, the strip under the
 *  headline (spec D4). Calendar basis only: the counts rows carry the
 *  calendar year. ponytail: a second scope query; fold it into
 *  `loadScopeTotal` (sum the years) if the page gets slow. */
export async function loadScopeByYear(p: ReachParams): Promise<Map<number, number>> {
  const raw = await db.read.$queryRaw<{ y: Num | null; n: Num }[]>`
    SELECT STRAIGHT_JOIN p.year AS y, COUNT(DISTINCT p.pmid) AS n
      FROM publication p
      JOIN publication_author pa ON pa.pmid = p.pmid
      JOIN scholar s ON s.cwid = pa.cwid
     WHERE ${reachScopeSql(p)}
       ${reachPubSql(p)}
     GROUP BY p.year`;
  return new Map(raw.filter((r) => r.y != null).map((r) => [Number(r.y), Number(r.n)]));
}

/** The strip shows at most this many years, the most recent. */
export const REACH_STRIP_YEARS = 10;

export async function loadScopeTotal(p: ReachParams): Promise<number> {
  const raw = await db.read.$queryRaw<{ n: Num }[]>`
    SELECT STRAIGHT_JOIN COUNT(DISTINCT p.pmid) AS n
      FROM publication p
      JOIN publication_author pa ON pa.pmid = p.pmid
      JOIN scholar s ON s.cwid = pa.cwid
     WHERE ${reachScopeSql(p)}
       ${reachPubSql(p)}`;
  return Number(raw[0]?.n ?? 0);
}

/** The chosen people (`person`) whose person type the Person type filter
 *  leaves out: the type-ahead suggests anyone, and the full-time faculty
 *  default would otherwise list nothing for a postdoc added by name, with
 *  nothing to say why. The rail names them, with a link to every type. No
 *  query without both a person and a type. */
export async function loadPeopleOutsideTypes(p: Pick<ReachParams, "people" | "types">): Promise<string[]> {
  if (p.people.length === 0 || p.types.length === 0) return [];
  const rows = await db.read.$queryRaw<{ cwid: string }[]>`
    SELECT s.cwid
      FROM scholar s
     WHERE s.cwid IN (${Prisma.join(p.people)})
       AND s.deleted_at IS NULL AND s.status = 'active'
       AND (s.role_category IS NULL OR s.role_category NOT IN (${Prisma.join(p.types)}))`;
  const outside = new Set(rows.map((r) => r.cwid));
  return p.people.filter((c) => outside.has(c));
}

/** One Person type-ahead match (spec E4). */
export type ReachScholarMatch = { cwid: string; name: string; title: string | null; department: string | null };

/** One page of every publication in scope, newest first (`show=all`). Paged in
 *  SQL: this list can be several times the cited one. Counts are attached by
 *  the caller from `loadReachCounts`; a paper not in it has none. */
/** "Not cited by a ticked type", on `p`: the papers `show=all` lists after
 *  the cited ones. The same test as the counts: the rollups when they apply,
 *  else the counted links (own work, window). */
function notCitedSql(p: ReachParams): Prisma.Sql {
  const types = tickedTypes(p);
  if (usesRollups(p)) return Prisma.sql`AND NOT ${citedSql(ROLLUP_COL, types)}`;
  return Prisma.sql`AND NOT EXISTS (SELECT 1 FROM publication_citing_document l
                     JOIN citing_document d ON d.id = l.citing_document_id
                    WHERE l.pmid = p.pmid AND d.level IN (${Prisma.join(types.flatMap(levelsOf))})
                      ${countedLinkSql(p)}${windowLinkSql(p, "d", "l")})`;
}

export async function loadScopePage(
  p: ReachParams,
  limit: number,
  offset: number,
  /** Only the papers not cited by a ticked type (`notCitedSql`). */
  uncited = false,
): Promise<Pick<ReachPubCounts, "pmid" | "year" | "stage" | "part" | "therapy">[]> {
  const raw = await db.read.$queryRaw<
    (SubstageCols & { pmid: string; year: Num | null; stage: string | null; confidence: string | null })[]
  >`
    SELECT STRAIGHT_JOIN p.pmid AS pmid, MAX(p.year) AS year, MAX(p.translational_stage) AS stage,
           MAX(p.translational_stage_confidence) AS confidence${substageCols(p)}
      FROM publication p
      JOIN publication_author pa ON pa.pmid = p.pmid
      JOIN scholar s ON s.cwid = pa.cwid
     WHERE ${reachScopeSql(p)}
       ${reachPubSql(p)}
       ${uncited ? notCitedSql(p) : Prisma.empty}
     GROUP BY p.pmid
     ORDER BY year DESC, p.pmid DESC
     LIMIT ${limit} OFFSET ${offset}`;
  return raw.map((r) => {
    const stage = stageKeyOf(r.stage, r.confidence);
    return { pmid: r.pmid, year: num(r.year), stage, ...substageOf(p, stage, r) };
  });
}

/**
 * Each row's most notable citing document (spec C): the one line an
 * administrator can quote. Paul reorders the pick here and nowhere else:
 *   - `REACH_TYPE_ORDER`: which type wins (the same order as the Furthest
 *     reach sort and the chips).
 *   - `NOTABLE_WITHIN`: the order inside a type, highest first. Trials: phase
 *     (4, 3, 2, 1, early 1, none), then completed, recruiting or active over
 *     anything else, over withdrawn, terminated or suspended. Guidelines and
 *     policy: health authority, guideline, consensus. Patents: granted over
 *     applications. Clinical studies and reviews: none (no publication type is
 *     stored for them, so "randomized controlled trial first" is not possible).
 *   - Then the most recent, then the highest id.
 * Only documents the row's counts take: the ticked types, under the own-work rule.
 */
const detail = (key: string) => Prisma.sql`JSON_UNQUOTE(JSON_EXTRACT(d.details, ${`$.${key}`}))`;
const NOTABLE_WITHIN: Record<ReachType, Prisma.Sql> = {
  policy: Prisma.sql`CASE d.level WHEN 'authority' THEN 3 WHEN 'guideline' THEN 2 ELSE 1 END`,
  trial: Prisma.sql`(CASE WHEN ${detail("phase")} LIKE '%PHASE4%' THEN 5 WHEN ${detail("phase")} LIKE '%PHASE3%' THEN 4
      WHEN ${detail("phase")} LIKE '%PHASE2%' THEN 3 WHEN ${detail("phase")} LIKE '%EARLY%' THEN 1
      WHEN ${detail("phase")} LIKE '%PHASE1%' THEN 2 ELSE 0 END) * 3
    + CASE WHEN ${detail("status")} IN ('COMPLETED', 'RECRUITING', 'ACTIVE_NOT_RECRUITING', 'ENROLLING_BY_INVITATION') THEN 2
      WHEN ${detail("status")} IN ('WITHDRAWN', 'TERMINATED', 'SUSPENDED') THEN 0 ELSE 1 END`,
  clinical: Prisma.sql`0`,
  review: Prisma.sql`0`,
  patent: Prisma.sql`IF(${detail("kind")} = 'application', 0, 1)`,
};
const levelCase = (pick: (t: ReachType, i: number) => Prisma.Sql): Prisma.Sql =>
  Prisma.sql`CASE ${Prisma.join(
    REACH_TYPE_ORDER.map((t, i) => Prisma.sql`WHEN d.level IN (${Prisma.join([...levelsOf(t)])}) THEN ${pick(t, i)}`),
    " ",
  )} END`;
/** The notable order itself, on `d`: the type, the rule within it, the most
 *  recent, the highest id. A row's pick sorts by it. */
const NOTABLE_ORDER = Prisma.sql`${levelCase((_t, i) => Prisma.sql`${i}`)}, ${levelCase((t) => NOTABLE_WITHIN[t])} DESC,
                          d.year DESC, d.id DESC`;

export type ReachNotable = {
  type: ReachType;
  /** "Clinical guideline", "Patent application": `docKind`. */
  kind: string;
  /** NCT number, patent number, or the journal or issuing body. */
  id: string | null;
  /** Trials: "Phase 2 · Completed". */
  facts: string | null;
  year: number | null;
  title: string;
  url: string;
};

/** The pick per PMID (`REACH_TYPE_ORDER`), one query per chunk of rows.
 *  `type`: pick among that type's documents only (a cited-by filter's rows
 *  quote a document of the type they were listed for). */
export async function loadReachNotable(
  p: ReachParams,
  pmids: readonly string[],
  type: ReachType | null = null,
): Promise<Map<string, ReachNotable>> {
  const out = new Map<string, ReachNotable>();
  const levels = (type ? [type] : tickedTypes(p)).flatMap(levelsOf);
  for (let i = 0; i < pmids.length; i += 500) {
    const raw = await db.read.$queryRaw<
      {
        pmid: string;
        level: string;
        year: Num | null;
        title: string;
        url: string;
        external_id: string;
        journal: string | null;
        journal_abbrev: string | null;
        issuing_body: string | null;
        publisher: string | null;
        phase: string | null;
        status: string | null;
        kind: string | null;
      }[]
    >`
      SELECT x.* FROM (
        SELECT l.pmid, d.level, d.year, d.title, d.url, d.external_id, d.journal, d.journal_abbrev, d.issuing_body, d.publisher,
               ${detail("phase")} AS phase, ${detail("status")} AS status, ${detail("kind")} AS kind,
               ROW_NUMBER() OVER (PARTITION BY l.pmid ORDER BY ${NOTABLE_ORDER}) AS rn
          FROM publication_citing_document l
          JOIN citing_document d ON d.id = l.citing_document_id
         WHERE l.pmid IN (${Prisma.join(pmids.slice(i, i + 500))})
           AND d.level IN (${Prisma.join(levels)})
           ${countedLinkSql(p)}
           ${windowLinkSql(p)}
      ) x WHERE x.rn = 1`;
    for (const r of raw) {
      const type = reachTypeOfLevel(r.level);
      if (!type) continue;
      // JSON_UNQUOTE of a JSON null is the string "null" (staging: 2,538 trials have no phase).
      const val = (v: string | null) => (v === null || v === "null" ? null : v);
      const trial = type === "trial" ? trialDisplay({ phase: val(r.phase), status: val(r.status) }) : null;
      out.set(r.pmid, {
        type,
        kind: docKind({ type, level: r.level, application: val(r.kind) === "application" }),
        id:
          type === "patent"
            ? (parsePatentId(r.external_id)?.display ?? r.external_id.toUpperCase())
            : type === "trial"
              ? r.external_id
              : citingSource(r),
        facts: trial ? [trial.phase, trial.status].filter(Boolean).join(" · ") || null : null,
        year: num(r.year),
        title: r.title,
        url: r.url,
      });
    }
  }
  return out;
}

export type ReachPubRow = ReachPubCounts &
  PubDetails & {
    notable: ReachNotable | null;
    /** The CWIDs whose authorship put the paper in scope under a person,
     *  person type or unit filter (`loadMatchedAuthors`); absent or null with
     *  none of those set. */
    matched?: string[] | null;
    /** The paper's research areas, highest score first (`loadPubAreas`). */
    areas?: ReachPubArea[];
  };

export type ReachPubArea = { id: string; label: string };

/** Per PMID, the paper's research areas, highest score first: the area
 *  filter's own rule (`citedPaperSql`: a `publication_topic` row at
 *  `TOPIC_ACTIVITY_SCORE_FLOOR` or above), so a paper listed under an area
 *  always shows it. One keyed query per page; in chunks, for the download. */
export async function loadPubAreas(pmids: readonly string[]): Promise<Map<string, ReachPubArea[]>> {
  const scored = new Map<string, (ReachPubArea & { score: number })[]>();
  for (let i = 0; i < pmids.length; i += 5000) {
    // One row per author in `publication_topic`: the area's best score.
    const raw = await db.read.$queryRaw<{ pmid: string; id: string; label: string; score: unknown }[]>`
      SELECT pt.pmid AS pmid, pt.parent_topic_id AS id, t.label AS label, MAX(pt.score) AS score
        FROM publication_topic pt
        JOIN topic t ON t.id = pt.parent_topic_id
       WHERE pt.pmid IN (${Prisma.join(pmids.slice(i, i + 5000))})
         AND pt.score >= ${TOPIC_ACTIVITY_SCORE_FLOOR}
       GROUP BY pt.pmid, pt.parent_topic_id, t.label`;
    for (const r of raw) scored.set(r.pmid, [...(scored.get(r.pmid) ?? []), { id: r.id, label: r.label, score: Number(r.score) }]);
  }
  return new Map(
    [...scored].map(([pmid, list]) => [
      pmid,
      list.sort((a, b) => b.score - a.score || a.label.localeCompare(b.label)).map(({ id, label }) => ({ id, label })),
    ]),
  );
}

/** Whether a filter picks the authors (spec F3): person, person type, or a
 *  unit (org unit, center, primary institution). */
export const picksAuthors = (p: Pick<ReachParams, "people" | "types" | "units" | "insts">): boolean =>
  p.people.length > 0 || p.types.length > 0 || p.units.length > 0 || p.insts.length > 0;

/** Per PMID, the authors whose authorship matches the filters: the scope's own
 *  authorship test (`policyScopeSql`), so exactly the authors that put each
 *  paper in scope. One keyed query per page. */
export async function loadMatchedAuthors(p: ReachParams, pmids: readonly string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (pmids.length === 0) return out;
  const raw = await db.read.$queryRaw<{ pmid: string; cwid: string }[]>`
    SELECT pa.pmid AS pmid, pa.cwid AS cwid
      FROM publication_author pa
      JOIN scholar s ON s.cwid = pa.cwid
     WHERE pa.pmid IN (${Prisma.join([...pmids])})
       AND ${reachScopeSql(p)}`;
  for (const r of raw) out.set(r.pmid, [...(out.get(r.pmid) ?? []), r.cwid]);
  return out;
}

const NAME_SUFFIX = /^(jr|sr|ii|iii|iv|v)\.?$/i;
/** "Example A": a citation-style name, the surname and initials, from a
 *  preferred name ("Ada Example"). A trailing "Jr" or "III" is left out. */
export function reachAuthorName(name: string): string {
  const parts = name.trim().replace(/,/g, " ").split(/\s+/).filter(Boolean);
  while (parts.length > 1 && NAME_SUFFIX.test(parts[parts.length - 1])) parts.pop();
  if (parts.length < 2) return parts[0] ?? "";
  const surname = parts.pop()!;
  const initials = parts.map((w) => (w.match(/\p{L}/u)?.[0] ?? "").toUpperCase()).join("");
  return initials ? `${surname} ${initials}` : surname;
}

const POSITION_RANK: Record<Position, number> = { first: 0, last: 1, middle: 2 };

/**
 * A row's authors as text (spec F3), each with their position: "Example A
 * (last)". Under a person, person-type or unit filter, the authors that put
 * the paper in scope (`matched`); otherwise every WCM author. Either way first author, then senior author, then byline order (spec
 * B1's pick); the page shows three, then "+N". With one person selected
 * (`onePerson`, their CWID) and that person the one match, just their
 * position: "Last author".
 */
export function reachAuthorList(
  r: Pick<ReachPubRow, "authors" | "matched">,
  onePerson: string | null = null,
): { short: string; full: string }[] {
  const matched = r.matched ? r.authors.filter((a) => r.matched!.includes(a.cwid)) : [];
  const list = matched.length > 0 ? matched : r.authors;
  const justPosition = onePerson !== null && matched.length === 1 && matched[0].cwid === onePerson;
  return [...list]
    .sort((a, b) => POSITION_RANK[a.position] - POSITION_RANK[b.position])
    .map((a) => ({
      short: justPosition ? POSITION_LABEL[a.position] : `${reachAuthorName(a.name)} (${a.position})`,
      full: `${a.name}, ${a.position} author`,
    }));
}

/** The rows of one page, or one sheet, with each publication's own columns,
 *  its WCM authors (`loadPublicationDetails`, report 24's),
 *  those that put it in scope (`loadMatchedAuthors`, when a filter picks
 *  them), its research areas (`loadPubAreas`), and its most notable citing document (`loadReachNotable`; under a
 *  cited-by filter, of that type). */
export async function withReachPublicationDetails(
  p: ReachParams,
  rows: readonly ReachPubCounts[],
): Promise<ReachPubRow[]> {
  const types = p.cby ? [p.cby] : tickedTypes(p);
  const pmids = rows.map((r) => r.pmid);
  const [pubs, areas, notable, matched] = await Promise.all([
    loadPublicationDetails(pmids),
    loadPubAreas(pmids),
    loadReachNotable(
      p,
      rows.filter((r) => types.some((t) => r[t] > 0)).map((r) => r.pmid),
      p.cby,
    ),
    picksAuthors(p) ? loadMatchedAuthors(p, pmids) : null,
  ]);
  return rows.map((r) => ({
    ...r,
    ...(pubs.get(r.pmid) ?? { title: "", journal: null, doi: null, authors: [] }),
    notable: notable.get(r.pmid) ?? null,
    matched: matched ? (matched.get(r.pmid) ?? []) : null,
    areas: areas.get(r.pmid) ?? [],
  }));
}

/** The papers on a page the publication modal will not open: a publication
 *  taken down, or one whose every confirmed WCM author hid it. The public
 *  read answers these as unknown (`getPublicationDetail`), so their titles do
 *  not open the modal and their counts link to the Citing documents view. */
export async function loadModalHidden(pmids: readonly string[]): Promise<Set<string>> {
  if (pmids.length === 0) return new Set();
  return resolveDarkPmids(pmids, await loadPublicationSuppressions(pmids, db.read), db.read);
}

// ---------------------------------------------------------------------------
// People
// ---------------------------------------------------------------------------

export type ReachPersonRow = ReachCounts & {
  cwid: string;
  name: string;
  /** Their primary title: the People row's second line, before the org unit. */
  title: string | null;
  orgUnit: string | null;
  personType: string;
  institution: string;
  /** Their first- or senior-author papers in scope cited by a ticked type. */
  papers: number;
  /** Their first- or senior-author papers in scope, cited or not (spec G2). */
  scope: number;
  /** Of `papers`, those cited beyond reviews: the headline's rule, at least
   *  one ticked type other than systematic reviews (`reachGroupOf` = reach). */
  beyond: number;
};

type PersonCols = {
  cwid: string;
  preferred_name: string;
  primary_title: string | null;
  primary_department: string | null;
  role_category: string | null;
  primary_org_code: string | null;
};
const PERSON_COLS = Prisma.sql`s.cwid, s.preferred_name, s.primary_title, s.primary_department, s.role_category, s.primary_org_code`;

/**
 * One row per scholar with at least `MIN_REACH_PAPERS` first- or
 * senior-author papers in scope cited by a ticked type, most papers cited
 * beyond reviews first (the portfolio report's inclusion rule).
 *
 * `(pmid, cwid)` is unique among confirmed authorships, so counting rows is
 * counting papers. Each count is the length of the Publications view under
 * the same params narrowed to that person and `peoplePositions` (and, for a
 * type's chip, to that type; for `beyond`, to the first reach group; for
 * `scope`, to every paper in scope): the same scope clause builds both.
 *
 * Rollups (own work left out): one grouped query off the rollup columns,
 * over every first- or senior-author paper in scope, so the papers in scope
 * (`scope`) come from the same pass as the cited counts.
 *
 * Live (own work included, or a window): `scope` from one grouped query;
 * the rest folded in Node from `counts`, the rows `loadReachCounts` already
 * fetched for this request, and one query for the first- and senior-author
 * authorships of the papers in scope that have a link (the links are not
 * aggregated a second time). `counts` is loaded here when the caller has
 * none.
 */
export async function loadReachPeople(
  p: ReachParams,
  counts?: readonly ReachPubCounts[],
): Promise<ReachPersonRow[]> {
  const positions = peoplePositions(p);
  if (positions === null) return [];
  const types = tickedTypes(p);
  const beyondTypes = reachBeyondTypes(types);
  let raw: (PersonCols & CountCols & { papers: Num; scope: Num; n_beyond: Num })[];
  if (usesRollups(p)) {
    const cited = citedSql(ROLLUP_COL, types);
    raw = await db.read.$queryRaw<typeof raw>`
    SELECT STRAIGHT_JOIN ${PERSON_COLS},
           COUNT(*) AS scope,
           COUNT(CASE WHEN ${cited} THEN 1 END) AS papers,
           ${beyondTypes.length > 0 ? Prisma.sql`COUNT(CASE WHEN ${citedSql(ROLLUP_COL, beyondTypes)} THEN 1 END)` : Prisma.sql`0`} AS n_beyond,
           ${Prisma.join(
             REACH_TYPES.map(
               (t) => Prisma.sql`COUNT(CASE WHEN ${ROLLUP_COL[t]} > 0 THEN 1 END) AS ${Prisma.raw(`n_${t}`)}`,
             ),
             ", ",
           )}
      FROM publication p
      JOIN publication_author pa ON pa.pmid = p.pmid
      JOIN scholar s ON s.cwid = pa.cwid
     WHERE ${reachScopeSql({ ...p, positions })}
       ${reachPubSql(p)}
     GROUP BY ${PERSON_COLS}
    HAVING COUNT(CASE WHEN ${cited} THEN 1 END) >= ${MIN_REACH_PAPERS}`;
  } else {
    const [listed, scope, authorships] = await Promise.all([
      counts ?? loadReachCounts(p),
      db.read.$queryRaw<(PersonCols & { scope: Num })[]>`
    SELECT STRAIGHT_JOIN ${PERSON_COLS}, COUNT(*) AS scope
      FROM publication p
      JOIN publication_author pa ON pa.pmid = p.pmid
      JOIN scholar s ON s.cwid = pa.cwid
     WHERE ${reachScopeSql({ ...p, positions })}
       ${reachPubSql(p)}
     GROUP BY ${PERSON_COLS}`,
      // Only the authorships of papers with a link at all: the rest add to
      // `scope` alone, which the grouped query above counts.
      db.read.$queryRaw<{ cwid: string; pmid: string }[]>`
    SELECT STRAIGHT_JOIN s.cwid AS cwid, p.pmid AS pmid
      FROM publication p
      JOIN publication_author pa ON pa.pmid = p.pmid
      JOIN scholar s ON s.cwid = pa.cwid
     WHERE EXISTS (SELECT 1 FROM publication_citing_document l WHERE l.pmid = p.pmid)
       AND ${reachScopeSql({ ...p, positions })}
       ${reachPubSql(p)}`,
    ]);
    const byPmid = new Map(listedFor(listed, types).map((r) => [r.pmid, r]));
    const rows = new Map<string, PersonCols & CountCols & { papers: number; scope: number; n_beyond: number }>(
      scope.map((r) => [r.cwid, { ...r, scope: Number(r.scope), papers: 0, n_beyond: 0, ...NO_COUNT_COLS }]),
    );
    for (const a of authorships) {
      const r = rows.get(a.cwid);
      const c = byPmid.get(a.pmid);
      if (!r || !c) continue;
      r.papers += 1;
      if (reachGroupOf(c, types) === "reach") r.n_beyond += 1;
      for (const t of REACH_TYPES) if (c[t] > 0) r[`n_${t}`] = Number(r[`n_${t}`]) + 1;
    }
    raw = [...rows.values()].filter((r) => r.papers >= MIN_REACH_PAPERS);
  }
  return sortReachPeople(
    raw.map((r) => ({
      cwid: r.cwid,
      name: r.preferred_name,
      title: r.primary_title,
      orgUnit: r.primary_department,
      personType: formatRoleCategory(r.role_category) ?? "",
      institution: r.primary_org_code ? institutionDisplayName(r.primary_org_code) : "",
      papers: Number(r.papers),
      scope: Number(r.scope),
      beyond: Number(r.n_beyond),
      ...toCounts(r),
    })),
    "beyond",
  );
}

/** A person's share of papers in scope cited beyond reviews, or null under
 *  `REACH_SHARE_MIN_PAPERS` papers in scope (no share is shown). */
export const reachPersonShare = (r: Pick<ReachPersonRow, "beyond" | "scope">): number | null =>
  r.scope >= REACH_SHARE_MIN_PAPERS ? r.beyond / r.scope : null;

/** The People order (spec G2): papers cited beyond reviews, highest first
 *  (the default); Highest share, with everyone under
 *  `REACH_SHARE_MIN_PAPERS` papers in scope last; a type's papers; or by
 *  name. Ties: papers cited beyond reviews, papers in scope, then the name
 *  and the CWID, so the order is stable. */
export function sortReachPeople<T extends ReachPersonRow>(rows: readonly T[], sort: ReachPeopleSort): T[] {
  const share = (r: T) => reachPersonShare(r) ?? -1;
  const byName = (a: T, b: T) => a.name.localeCompare(b.name) || a.cwid.localeCompare(b.cwid);
  const byBeyond = (a: T, b: T) => b.beyond - a.beyond || b.scope - a.scope;
  return [...rows].sort((a, b) =>
    sort === "name"
      ? byName(a, b)
      : (sort === "share"
          ? share(b) - share(a) || byBeyond(a, b)
          : sort === "beyond"
            ? byBeyond(a, b)
            : b[sort] - a[sort] || byBeyond(a, b)) || byName(a, b),
  );
}

// ---------------------------------------------------------------------------
// Citing documents
// ---------------------------------------------------------------------------

export type ReachDocCounts = {
  /** The document that stands for the row, and what a `doc` filter carries. */
  docId: number;
  level: string;
  /** What one row is within its level (`UNIT_SQL`): the article id for a
   *  clinical study, else the `dedup_key`. */
  unit: string;
  type: ReachType;
  /** Its year: published, registered, or granted. */
  year: number | null;
  /** A patent row that is a published application, not a grant. */
  application: boolean;
  /** The listed papers in scope it cites. */
  papers: number;
  /** Those papers, newest first (the "Cites" line, spec G1): loaded for the
   *  page's rows only (`loadReach`'s `docCites`). */
  cites?: ReachDocCite[];
};

/** A paper a citing document cites, as its "Cites" line names it. */
export type ReachDocCite = { pmid: string; title: string; year: number | null };

/** `g`: one row per citing document of a ticked type citing a listed paper.
 *  `ok` is the papers in scope, one row each; their links are read by primary
 *  key. A document's `papers` is the length of the Publications view with that
 *  document added to `doc`.
 *
 *  With own work left out, `ok` is cut to the papers the rollups say a ticked
 *  type cites, so an uncited paper costs no link read. With own work counted
 *  the rollups cannot say, and need not: every link counts, so a paper in
 *  scope with a link at a ticked level is a listed paper, and the level test
 *  below is the whole "cited" test. Neither case evaluates the live counts. */
function docGroupsSql(p: ReachParams, q = ""): Prisma.Sql {
  const types = tickedTypes(p);
  const levels = types.flatMap(levelsOf);
  return Prisma.sql`SELECT STRAIGHT_JOIN d.level AS level, ${UNIT_SQL} AS unit, COUNT(DISTINCT l.pmid) AS papers,
           MIN(${DOC_REP_SQL}) AS rep${q ? Prisma.sql`, MAX(${docSearchSql(q)}) AS hit` : Prisma.empty}
      FROM ${okSql(p, {
        // The rollups count own work left out; a window only narrows what they call cited.
        ...(!p.includeOwn ? { cited: citedSql(ROLLUP_COL, types) } : {}),
        ...(p.window === null ? {} : { cols: okWindowCol(p) }),
      })}
      JOIN publication_citing_document l ON l.pmid = ok.pmid
      JOIN citing_document d ON d.id = l.citing_document_id
     WHERE d.level IN (${Prisma.join(levels)})
       ${countedLinkSql(p)}
       ${windowLinkSql(p, "d", OK_WYEAR)}
     GROUP BY d.level, unit`;
}

/**
 * An upper bound on the citing documents of these cited papers, counted no
 * further than one past the download's cap: what a tab that does not list
 * them needs to say the Citing documents sheet may be cut. The link table
 * alone, by the papers' ids, which the caller already holds; neither the scope
 * nor `citing_document` (wide rows, slow cold) is read. A distinct link id is
 * at least one listed row: the levels, the own-work rule and the window only
 * drop links, and a `dedup_key` only folds several records into one row.
 * `LIMIT` stops the read at the cap.
 *
 * Measured on staging (2026-11-30): 20,000 papers, the most the ceiling lets
 * through, 0.27 to 0.42 s; the same with no `LIMIT` to stop it early, 0.65 to
 * 0.74 s; the default selection's 2,200 papers, 0.03 s.
 *
 * Not guarded here: `loadReach` calls it only at or under the ceiling
 * (`docsTooWide`), which also caps the ids bound, and only when the counts it
 * holds do not already settle it.
 */
export async function loadReachDocsAtMost(pmids: readonly string[]): Promise<number> {
  const [row] = await db.read.$queryRaw<{ n: Num }[]>`
    SELECT COUNT(*) AS n
      FROM (SELECT DISTINCT l.citing_document_id
              FROM publication_citing_document l
             WHERE l.pmid IN (${Prisma.join(pmids)})
             LIMIT ${REACH_DOCS_CAP + 1}) x`;
  return Number(row?.n ?? 0);
}

/** The ids a typed id may stand for (`citing_document.external_id`): the text
 *  itself (a PMID, an NCT number, a Bookshelf id), with a leading "PMID"
 *  dropped; and a patent number as the page shows it ("US90000001B2", with or
 *  without spaces, hyphens or commas) as the dataset writes it
 *  ("us-90000001-b2"). A pre-grant publication is shown with eleven digits and
 *  stored with ten (`parsePatentId`), so both are tried. */
export function docIdForms(q: string): string[] {
  const text = q.trim().replace(/^pmid:?\s*/i, "");
  const m = /^us[\s-]?(re|d|h|pp)?(\d+)[\s-]?([a-z]\d?)$/i.exec(text.replace(/,/g, ""));
  if (!m) return [text];
  const [, prefix = "", digits, code] = m;
  return [...new Set([text, ...patentStems(prefix, digits).map((s) => `${s}-${code.toLowerCase()}`)])];
}

/** A patent number as the dataset writes it, up to its kind code:
 *  "us-90000001", and for a pre-grant publication the ten-digit form too. */
const patentStems = (prefix: string, digits: string): string[] =>
  [digits, ...(prefix === "" && digits.length === 11 && digits[4] === "0" ? [digits.slice(0, 4) + digits.slice(5)] : [])].map(
    (n) => `us-${prefix}${n}`.toLowerCase(),
  );

/** A patent number typed without its kind code, as the start of the stored id
 *  ("us-90000001-", whatever kind code follows): "US90000001", with or without
 *  spaces, hyphens or commas, or the digits alone when there are seven or
 *  more. Empty for anything else, a number with its kind code included
 *  (`docIdForms` has that one exactly). Digits alone are still tried as an id
 *  of their own there, so a PMID is found as before. */
export function docIdPrefixes(q: string): string[] {
  const m = /^(us[\s-]?(re|d|h|pp)?)?(\d+)$/i.exec(q.trim().replace(/,/g, ""));
  if (!m || (!m[1] && m[3].length < 7)) return [];
  return patentStems(m[2] ?? "", m[3]).map((s) => `${s}-`);
}

/** The Citing documents search, as a test on one `citing_document` row `d`:
 *  the text anywhere in its title, or its id exactly, or a patent number
 *  typed without its kind code (`docIdPrefixes`). A row of the list is
 *  one document however many records carry it (a guideline printed in several
 *  journals, a patent family), and it matches when any of its records does:
 *  so a family member's number finds the invention. */
const docSearchSql = (q: string): Prisma.Sql =>
  Prisma.sql`(${Prisma.join(
    [
      Prisma.sql`d.title LIKE ${likeArg(q.trim())}`,
      Prisma.sql`d.external_id IN (${Prisma.join(docIdForms(q))})`,
      // `likeArg` escapes the wildcards; its leading "%" is dropped, so the id starts with the number.
      ...docIdPrefixes(q).map((s) => Prisma.sql`d.external_id LIKE ${likeArg(s).slice(1)}`),
    ],
    " OR ",
  )})`;

/** A type's levels as SQL literals, for the listing's outer query: the
 *  constants of `REACH_LEVELS`, never input, so the bound values stay those
 *  of the selection (`docGroupsSql`). */
const levelList = (t: ReachType): Prisma.Sql => Prisma.raw(levelsOf(t).map((l) => `'${l}'`).join(", "));

/** A grouped row's type, as its place in `REACH_TYPE_ORDER` (`x.trank`). */
const docRankSql = (col: string): Prisma.Sql =>
  Prisma.raw(
    `CASE ${REACH_TYPE_ORDER.map((t, i) => `WHEN ${col} IN (${levelList(t).sql}) THEN ${i}`).join(" ")} END`,
  );

/** How many citing documents of each type the view lists, on their own: only
 *  for a page with no row to carry them (`loadReachDocs`). */
export async function loadReachDocTypeCounts(p: ReachParams): Promise<ReachCounts> {
  return (await docTypeCounts(p, "")).byType;
}

/** The same, and under a search (`q`) how many of each type match it. */
async function docTypeCounts(p: ReachParams, q: string): Promise<{ byType: ReachCounts; matched: ReachCounts | null }> {
  const raw = await db.read.$queryRaw<{ level: string; n: Num; hits?: Num | null }[]>`
    SELECT g.level AS level, COUNT(*) AS n${q ? Prisma.sql`, SUM(g.hit) AS hits` : Prisma.empty} FROM (${docGroupsSql(p, q)}) g GROUP BY g.level`;
  const byType = { ...NO_COUNTS };
  const matched = { ...NO_COUNTS };
  for (const r of raw) {
    const t = reachTypeOfLevel(r.level);
    if (!t) continue;
    byType[t] += Number(r.n);
    matched[t] += Number(r.hits ?? 0);
  }
  return { byType, matched: q ? matched : null };
}

/**
 * One page (or one sheet) of the citing documents in the chosen order, how
 * many the listing holds (`total`), and how many there are of each ticked
 * type (`byType`, whatever is listed: the group headers and the folded
 * reviews bar), all from ONE evaluation of the grouping: each row carries the
 * per-type counts (window sums, taken over every group before the type
 * filter and the `LIMIT`). Paged in SQL: the list can run to hundreds of
 * thousands of clinical articles. Characters 2 to 5 of `rep` are the year
 * ("9999" for none, which sorts last either way).
 *
 * `list`: the types listed (default every ticked type); a page lists none of
 * the others, and its `total` is theirs alone. `grouped`: the rows come in
 * `REACH_TYPE_ORDER`, each type in the chosen order (spec G1); otherwise one
 * flat list in the chosen order. `q`: the tab's search (`docSearchSql`); the
 * listing and `total` are then the matches alone, `matched` counts them by
 * type, and `byType` still counts every document, since the cited-by filters'
 * links drop the search.
 *
 * Not guarded here: a caller checks `docsTooWide` against the cited papers
 * first, as `loadReach` does, and does not call this above the ceiling.
 */
export async function loadReachDocs(
  p: ReachParams,
  limit: number,
  offset: number,
  opts: { list?: readonly ReachType[]; grouped?: boolean; q?: string } = {},
): Promise<{ total: number; byType: ReachCounts; matched: ReachCounts | null; rows: ReachDocCounts[] }> {
  const ticked = tickedTypes(p);
  const list = (opts.list ?? ticked).filter((t) => ticked.includes(t));
  const q = opts.q?.trim() ?? "";
  if (list.length === 0) return { total: 0, ...(await docTypeCounts(p, q)), rows: [] };
  const year = Prisma.sql`NULLIF(SUBSTRING(x.rep, 2, 4), '9999')`;
  const within =
    p.docSort === "recent"
      ? Prisma.sql`${year} DESC, x.papers DESC, x.rep`
      : p.docSort === "oldest"
        ? Prisma.sql`SUBSTRING(x.rep, 2, 4), x.papers DESC, x.rep`
        : Prisma.sql`x.papers DESC, ${year} DESC, x.rep`;
  const ranks = Prisma.raw(
    list
      .map((t) => REACH_TYPE_ORDER.indexOf(t))
      .sort((a, b) => a - b)
      .join(","),
  );
  const raw = await db.read.$queryRaw<
    ({ level: string; unit: string; papers: Num; rep: string } & Record<`docs_${ReachType}`, Num> &
      Partial<Record<`hits_${ReachType}`, Num>>)[]
  >`
    SELECT x.level, x.unit, x.papers, x.rep, ${Prisma.join(REACH_TYPES.map((t) => Prisma.raw(`x.docs_${t}`)), ", ")}${
      q ? Prisma.raw(REACH_TYPES.map((t) => `, x.hits_${t}`).join("")) : Prisma.empty
    }
      FROM (SELECT g.level, g.unit, g.papers, g.rep, ${docRankSql("g.level")} AS trank,
                   ${Prisma.join(
                     REACH_TYPES.map(
                       (t) =>
                         Prisma.sql`SUM(CASE WHEN g.level IN (${levelList(t)}) THEN 1 ELSE 0 END) OVER () AS ${Prisma.raw(`docs_${t}`)}`,
                     ),
                     ", ",
                   )}${
                     q
                       ? Prisma.sql`, g.hit, ${Prisma.join(
                           REACH_TYPES.map(
                             (t) =>
                               Prisma.sql`SUM(CASE WHEN g.hit = 1 AND g.level IN (${levelList(t)}) THEN 1 ELSE 0 END) OVER () AS ${Prisma.raw(`hits_${t}`)}`,
                           ),
                           ", ",
                         )}`
                       : Prisma.empty
                   }
              FROM (${docGroupsSql(p, q)}) g) x
     WHERE x.trank IN (${ranks})${q ? Prisma.sql` AND x.hit = 1` : Prisma.empty}
     ORDER BY ${opts.grouped ? Prisma.sql`x.trank, ` : Prisma.empty}${within}
     LIMIT ${limit} OFFSET ${offset}`;
  const rows = raw.flatMap((r) => {
    const type = reachTypeOfLevel(r.level);
    if (!type) return [];
    const rep = parseRep(String(r.rep));
    return [
      {
        docId: rep.id,
        level: r.level,
        unit: String(r.unit),
        type,
        year: rep.year,
        application: rep.application,
        papers: Number(r.papers),
      },
    ];
  });
  // No row, no counts: nothing matches, or the page is past the end, or
  // only unlisted types have documents.
  const first = raw[0];
  const { byType, matched } = first
    ? {
        byType: Object.fromEntries(REACH_TYPES.map((t) => [t, Number(first[`docs_${t}`])])) as ReachCounts,
        matched: q ? (Object.fromEntries(REACH_TYPES.map((t) => [t, Number(first[`hits_${t}`] ?? 0)])) as ReachCounts) : null,
      }
    : await docTypeCounts(p, q);
  return { total: reachTotal(matched ?? byType, list), byType, matched, rows };
}

/** Each page row's "Cites" line (spec G1): the listed papers it cites, at
 *  most two keyed queries for the page, under the own-work rule and the
 *  window, as the grouping counts them; then cut in Node to the page's rows
 *  and the listed papers (`listed`), which is what the grouping's `ok` holds,
 *  so each row's list is its `papers`.
 *
 *  A clinical study by its id: its own links, by index. Any other document is
 *  a `dedup_key`, which has no index, so it is never looked up by key: the
 *  pairs come off the grouping's own path (`docGroupsSql`), the papers in
 *  scope, cut by the rollups to those the page's other types cite, then each
 *  one's links by primary key, at the page's levels only. That reads the rows
 *  the grouping has just read, and never a document that cites nothing in
 *  scope. */
export async function loadReachDocCites(
  p: ReachParams,
  rows: readonly ReachDocCounts[],
  listed: ReadonlySet<string>,
): Promise<Map<string, ReachDocCite[]>> {
  const out = new Map<string, ReachDocCite[]>();
  if (rows.length === 0) return out;
  const clinical = rows.filter((r) => r.level === "clinical");
  const other = rows.filter((r) => r.level !== "clinical");
  const want = new Set(rows.map((r) => `${r.level}|${r.unit}`));
  type Pair = { level: string; unit: string; pmid: string; title: string; year: Num | null };
  const [byId, byPath] = await Promise.all([
    clinical.length === 0
      ? []
      : db.read.$queryRaw<Pair[]>`
    SELECT d.level AS level, ${UNIT_SQL} AS unit, l.pmid AS pmid, p.title AS title, p.year AS year
      FROM citing_document d
      JOIN publication_citing_document l ON l.citing_document_id = d.id
      JOIN publication p ON p.pmid = l.pmid
     WHERE d.id IN (${Prisma.join(clinical.map((r) => Number(r.unit)))})
       ${countedLinkSql(p)}
       ${windowLinkSql(p, "d", windowPaperYear(p, "p"))}`,
    other.length === 0
      ? []
      : db.read.$queryRaw<Pair[]>`
    SELECT STRAIGHT_JOIN d.level AS level, d.dedup_key AS unit, ok.pmid AS pmid, pt.title AS title, ok.year AS year
      FROM ${okSql(p, {
        ...(!p.includeOwn ? { cited: citedSql(ROLLUP_COL, [...new Set(other.map((r) => r.type))]) } : {}),
        cols: Prisma.sql`, MAX(p.year) AS year${okWindowCol(p)}`,
      })}
      JOIN publication_citing_document l ON l.pmid = ok.pmid
      JOIN citing_document d ON d.id = l.citing_document_id
      JOIN publication pt ON pt.pmid = ok.pmid
     WHERE d.level IN (${Prisma.join([...new Set(other.map((r) => r.level))])})
       AND d.dedup_key IN (${Prisma.join([...new Set(other.map((r) => r.unit))])})
       ${countedLinkSql(p)}
       ${windowLinkSql(p, "d", OK_WYEAR)}`,
  ]);
  const seen = new Set<string>();
  for (const r of [...byId, ...byPath]) {
    const key = `${r.level}|${r.unit}`;
    if (!want.has(key) || !listed.has(r.pmid) || seen.has(`${key}|${r.pmid}`)) continue;
    seen.add(`${key}|${r.pmid}`);
    out.set(key, [...(out.get(key) ?? []), { pmid: r.pmid, title: r.title, year: num(r.year) }]);
  }
  for (const list of out.values()) list.sort((a, b) => (b.year ?? 0) - (a.year ?? 0) || b.pmid.localeCompare(a.pmid));
  return out;
}

export type ReachDocRow = ReachDocCounts & {
  title: string;
  url: string;
  /** "Clinical guideline", "Registered trial", "Patent application"…. */
  kind: string;
  /** The journal, issuing body, registry id or patent number. */
  source: string | null;
  /** Trials: "Phase 2 · Completed"; null otherwise. */
  facts?: string | null;
};

/** What a row's type line says. */
export function docKind(d: Pick<ReachDocCounts, "type" | "level" | "application">): string {
  if (d.type === "policy" || d.type === "review") return LEVEL_ONE[d.level as Level] ?? REACH_TYPE_ONE[d.type];
  if (d.type === "patent" && d.application) return "Patent application";
  return REACH_TYPE_ONE[d.type];
}

/** The rows' own facts, for ids a scoped listing produced: nothing here
 *  depends on who the viewer is. In chunks, for the download. */
export async function withReachDocDetails(rows: readonly ReachDocCounts[]): Promise<ReachDocRow[]> {
  const facts = new Map<number, { title: string; url: string; source: string | null; facts: string | null }>();
  for (let i = 0; i < rows.length; i += 5000) {
    const raw = await db.read.$queryRaw<
      {
        id: number;
        title: string;
        url: string;
        level: string;
        external_id: string;
        journal: string | null;
        journal_abbrev: string | null;
        issuing_body: string | null;
        publisher: string | null;
        phase?: string | null;
        status?: string | null;
      }[]
    >`
      SELECT d.id, d.title, d.url, d.level, d.external_id, d.journal, d.journal_abbrev, d.issuing_body, d.publisher,
             ${detail("phase")} AS phase, ${detail("status")} AS status
        FROM citing_document d
       WHERE d.id IN (${Prisma.join(rows.slice(i, i + 5000).map((r) => r.docId))})`;
    for (const r of raw) {
      // JSON_UNQUOTE of a JSON null is the string "null".
      const val = (v: string | null | undefined) => (v == null || v === "null" ? null : v);
      const trial = r.level === "trial" ? trialDisplay({ phase: val(r.phase), status: val(r.status) }) : null;
      facts.set(Number(r.id), {
        title: r.title,
        url: r.url,
        facts: trial ? [trial.phase, trial.status].filter(Boolean).join(" · ") || null : null,
        source:
          r.level === "patent"
            ? (parsePatentId(r.external_id)?.display ?? r.external_id.toUpperCase())
            : r.level === "trial"
              ? r.external_id
              : citingSource(r),
      });
    }
  }
  return rows.map((r) => ({
    ...r,
    kind: docKind(r),
    ...(facts.get(r.docId) ?? { title: "", url: "", source: null, facts: null }),
  }));
}

// ---------------------------------------------------------------------------
// The one loader the page and the download share
// ---------------------------------------------------------------------------

export type ReachData = {
  /** Every publication in scope, cited or not. */
  scopeTotal: number;
  /** Papers cited by each type, whatever is ticked: a ticked type's count is
   *  its cited-by filter's list (`reachLinks.citedBy`). */
  typePapers: ReachCounts;
  /** Papers in each reach group (spec F1), from the full counts, never the
   *  page; they sum to `scopeTotal`. Each is `reachLinks.group`'s list. */
  groups: Record<ReachGroup, number>;
  /** The reach group's two parts (`reachSubOf`, Paul, 2026-11-30), from the
   *  full counts: they sum to `groups.reach`. Each is `reachLinks.subgroup`'s
   *  list. */
  subs: Record<ReachSub, number>;
  /** Papers cited by a ticked type (the first two groups): the Publications
   *  tab, whose link lists them all. */
  pubTotal: number;
  /** What the pager runs over: the rows the listing holds (`loadReach`). */
  pubMatched: number;
  /** Under a search, the listing's rows in each of the first two groups: what
   *  a group header counts then, and the length of the same search narrowed
   *  to that group (`grp`). null with no search applied. */
  pubGroupsMatched: Record<Exclude<ReachGroup, "none">, number> | null;
  /** `limit` of them from `offset`, counts only (no row details). */
  pubs: ReachPubCounts[];
  /** Citing documents the listing holds (the pager: the folded reviews and,
   *  under a cited-by filter, the other types left out); null when the view
   *  was not asked for, or was withheld (`docsWithheld`): no list, so no
   *  count. */
  docTotal: number | null;
  /** Citing documents of each ticked type, whatever is listed (spec G1's
   *  group headers and folded bar; each is `reachLinks.docType`'s list).
   *  null when `docTotal` is. */
  docTypes: ReachCounts | null;
  /** Under the Citing documents search, the documents of each ticked type
   *  that match it: what a group header counts then, and the length of the
   *  same search narrowed to that type (`cby`). null with no search applied. */
  docTypesMatched: ReachCounts | null;
  /** Every citing document of a ticked type: the tab, whose link lists them
   *  all (`reachLinks.view("documents")`). null when `docTotal` is. */
  docAll: number | null;
  /** The Citing documents tab's count on any view (`tabCounts`): the documents
   *  of each type and of the ticked types together. null when not asked for,
   *  or when the listing is withheld. */
  tabDocTypes: ReachCounts | null;
  tabDocAll: number | null;
  docs: ReachDocCounts[];
  /** Set when the Citing documents view was asked for and not computed because
   *  the selection is too wide (`docsTooWide`): the cited papers it covers,
   *  which is `pubTotal`. null otherwise. */
  docsWithheld: number | null;
  /** When the Citing documents view was not asked for: a number the download's
   *  Citing documents sheet cannot hold more rows than, counted no further
   *  than one past `REACH_DOCS_CAP` (`loadReachDocsAtMost`). An upper bound,
   *  never shown as a count. null when the view was asked for (`docTotal` is
   *  then exact), or when the selection is too wide (`docsTooWide`). */
  docsAtMost: number | null;
  /** Every listed person, the search and a cited-by filter applied, in the
   *  People order (spec G2); null when not asked for. */
  people: ReachPersonRow[] | null;
  /** Every listed person, whatever the search or cited-by filter: what the
   *  People tab counts, since its link drops both. null when not asked for. */
  peopleTotal: number | null;
  /** Of those, the people with a paper each type cites: the header's cited-by
   *  filter on the People tab counts them, since there it opens that list
   *  (`reachLinks.citedByHere`). null when not asked for. */
  peopleByType: ReachCounts | null;
  /** Per calendar year, newest last: papers in scope, and those in the first
   *  two reach groups (the strip). null in the fiscal-year basis or when not
   *  asked for. */
  byYear: { year: number; scope: number; reach: number; reviews: number }[] | null;
  /** How many calendar years hold a paper in scope: more than `byYear` lists
   *  when the strip was cut to `REACH_STRIP_YEARS`. null when `byYear` is. */
  byYearTotal: number | null;
  /** Papers in scope too young for the window, left out; null with no window. */
  young: number | null;
};

/**
 * Counts and listings, with no row details: the caller loads those for the
 * rows it shows. The page asks for its own tab (`views: [p.view]`); the
 * download for all three. `q` searches the tab it was typed on: publications
 * by title, PMID or author; citing documents by title or id; people by name
 * or CWID.
 *
 * The Citing documents and People listings each cost a query of their own, so
 * a view that is not asked for is not loaded, and its tab then carries no
 * count (a number is only shown with its list).
 *
 * The Citing documents listing waits for the counts: above
 * `REACH_DOCS_PAPER_CEILING` cited papers its query is not run at all
 * (`docsWithheld`).
 *
 * The Publications listing (spec F3), each part in the Sort by order:
 *   - a cited-by filter (`cby`): every paper with a counted citing document
 *     of that type, one flat list;
 *   - a group filter (`grp`): that group alone; `none` is paged in SQL
 *     (`loadScopePage`), newest first;
 *   - otherwise the first group, then the reviews-only group when it is
 *     unfolded (`rev=1`), searched, or under `show=all`, then under `show=all`
 *     the papers not cited. The page is cut across the parts.
 */
export async function loadReach(
  p: ReachParams,
  opts: {
    views: readonly ReachView[];
    limit: number;
    offset?: number;
    docLimit?: number;
    /** Load each listed citing document's "Cites" line (the page's rows). */
    docCites?: boolean;
    /** Count the Citing documents and People tabs whatever view is listed
     *  (the page's stat tabs): one grouped query each, no rows. */
    tabCounts?: boolean;
  },
): Promise<ReachData> {
  const offset = opts.offset ?? 0;
  const want = (v: ReachView) => opts.views.includes(v);
  const types = tickedTypes(p);
  // The Citing documents listing (spec G1): a cited-by filter's type alone,
  // one flat list; otherwise grouped by type, the systematic reviews folded
  // on the tab itself while another type is ticked, unless unfolded (`rev=1`).
  // A search lists its matches of every type, as the Publications search does.
  const docQ = p.view === "documents" ? p.q.trim() : "";
  const foldDocReviews = p.view === "documents" && !p.showReviews && !docQ && types.some((t) => t !== "review");
  const docList = p.cby ? [p.cby] : types.filter((t) => t !== "review" || !foldDocReviews);
  // Fetched once: the People view, with own work counted, is folded from it,
  // and the Citing documents view is run only if these are few enough.
  const loadingCounts = loadReachCounts(p);
  const loadingDocs = !want("documents")
    ? null
    : loadingCounts.then(async (rows) => {
        const cited = listedFor(rows, types);
        if (docsTooWide(cited.length)) return null;
        const page = await loadReachDocs(p, opts.docLimit ?? opts.limit, opts.docLimit ? 0 : offset, {
          list: docList,
          grouped: p.cby === null,
          q: docQ,
        });
        if (!opts.docCites) return page;
        const cites = await loadReachDocCites(p, page.rows, new Set(cited.map((r) => r.pmid)));
        return { ...page, rows: page.rows.map((r) => ({ ...r, cites: cites.get(`${r.level}|${r.unit}`) ?? [] })) };
      });
  // A tab that does not list the citing documents still says when a download
  // from it may cut their sheet (`docsAtMost`). The sheet is the cited-by
  // filter's type alone, or every ticked type. Each paper's count of them is
  // already held, and their sum is at least the documents listed (one citing
  // several papers is summed once per paper): at or under the cap that settles
  // it, and no query is run.
  const loadingDocsAtMost = want("documents") || opts.views.length === 0
    ? null
    : loadingCounts.then((rows) => {
        if (docsTooWide(listedFor(rows, types).length)) return null;
        const sheetTypes = p.cby ? [p.cby] : types;
        const cited = listedFor(rows, sheetTypes);
        const pairs = cited.reduce((n, r) => n + reachTotal(r, sheetTypes), 0);
        return pairs <= REACH_DOCS_CAP ? pairs : loadReachDocsAtMost(cited.map((r) => r.pmid));
      });
  const loadingTabDocs =
    want("documents") || !opts.tabCounts
      ? null
      : loadingCounts.then(async (rows) => (docsTooWide(listedFor(rows, types).length) ? null : (await docTypeCounts(p, "")).byType));
  const youngParams = reachYoungParams(p);
  const strip = want("publications") && p.basis === "cy";
  const [counts, scopeTotal, hits, docPage, docsAtMost, people, scopeByYear, young, tabDocs] = await Promise.all([
    loadingCounts,
    loadScopeTotal(p),
    p.q && p.view === "publications" && !p.showAll && p.grp !== "none"
      ? searchPublications(p, p.q, !p.includeOwn ? citedSql(ROLLUP_COL, types) : Prisma.sql`1 = 1`)
      : null,
    loadingDocs,
    loadingDocsAtMost,
    !want("people") && !opts.tabCounts
      ? null
      : usesRollups(p)
        ? loadReachPeople(p)
        : loadingCounts.then((rows) => loadReachPeople(p, rows)),
    strip ? loadScopeByYear(p) : null,
    p.window === null ? null : youngParams ? loadScopeTotal(youngParams) : 0,
    loadingTabDocs,
  ]);
  const tabDocTypes = docPage?.byType ?? tabDocs ?? null;
  const listed = sortReachPublications(listedFor(counts, types), p.sort, types);
  const groupOf = (r: ReachCounts) => reachGroupOf(r, types);
  const inGroup = (g: ReachGroup) => (r: ReachCounts) => groupOf(r) === g;
  const groups = {
    reach: listed.filter(inGroup("reach")).length,
    reviews: listed.filter(inGroup("reviews")).length,
    none: 0,
  };
  groups.none = Math.max(0, scopeTotal - groups.reach - groups.reviews);
  const inSub = (s: ReachSub) => (r: ReachCounts) => reachSubOf(r, types) === s;
  const subs = { gtp: listed.filter(inSub("gtp")).length, clinical: listed.filter(inSub("clinical")).length };
  const matched = hits ? listed.filter((r) => hits.has(r.pmid)) : listed;
  // The listing's parts held in memory, and whether the papers not cited
  // (paged in SQL, newest first) follow them.
  const cby = p.cby;
  const [inMemory, uncited]: [ReachPubCounts[], boolean] = cby
    ? [matched.filter((r) => r[cby] > 0), false]
    : p.grp === "none"
      ? [[], true]
      : p.grp
        ? [matched.filter(p.grp === "reach" && p.sub ? inSub(p.sub) : inGroup(p.grp)), false]
        : [
            [
              ...matched.filter(inGroup("reach")),
              ...(p.showReviews || p.showAll || p.q ? matched.filter(inGroup("reviews")) : []),
            ],
            p.showAll,
          ];
  const head = want("publications") ? inMemory.slice(offset, offset + opts.limit) : [];
  const tail =
    want("publications") && uncited && head.length < opts.limit
      ? await loadScopePage(p, opts.limit - head.length, Math.max(0, offset - inMemory.length), true)
      : [];
  const byPmid = new Map(counts.map((r) => [r.pmid, r]));
  const needle = p.view === "people" ? p.q.toLowerCase() : "";
  const cbyPeople = p.cby;
  const personMatches = (r: ReachPersonRow) =>
    (!needle || r.name.toLowerCase().includes(needle) || r.cwid.toLowerCase() === needle) &&
    (cbyPeople === null || r[cbyPeople] > 0);
  return {
    scopeTotal,
    typePapers: papersByType(counts),
    groups,
    subs,
    pubTotal: listed.length,
    pubMatched: inMemory.length + (uncited ? groups.none : 0),
    pubGroupsMatched: hits
      ? { reach: inMemory.filter(inGroup("reach")).length, reviews: inMemory.filter(inGroup("reviews")).length }
      : null,
    pubs: [...head, ...tail.map((r) => ({ ...NO_COUNTS, ...byPmid.get(r.pmid), ...r }))],
    docTotal: docPage?.total ?? null,
    docTypes: docPage?.byType ?? null,
    docTypesMatched: docPage?.matched ?? null,
    docAll: docPage ? reachTotal(docPage.byType, types) : null,
    tabDocTypes,
    tabDocAll: tabDocTypes ? reachTotal(tabDocTypes, types) : null,
    docs: docPage?.rows ?? [],
    docsWithheld: want("documents") && docPage === null ? listed.length : null,
    docsAtMost,
    people: people === null || !want("people") ? null : sortReachPeople(people.filter(personMatches), p.peopleSort),
    peopleTotal: people?.length ?? null,
    peopleByType:
      people === null
        ? null
        : (Object.fromEntries(REACH_TYPES.map((t) => [t, people.filter((r) => r[t] > 0).length])) as ReachCounts),
    byYear:
      scopeByYear === null
        ? null
        : [...scopeByYear]
            .sort(([a], [b]) => a - b)
            .slice(-REACH_STRIP_YEARS)
            .map(([year, scope]) => ({
              year,
              scope,
              reach: listed.filter((r) => r.year === year && groupOf(r) === "reach").length,
              reviews: listed.filter((r) => r.year === year && groupOf(r) === "reviews").length,
            })),
    byYearTotal: scopeByYear?.size ?? null,
    young,
  };
}

// ---------------------------------------------------------------------------
// Chips, criteria, workbook
// ---------------------------------------------------------------------------

export type ReachArea = { id: string; label: string; count: number };

/**
 * The research areas the rail offers, most papers first: each with its count
 * of distinct papers in the area at the score the filter uses
 * (`TOPIC_ACTIVITY_SCORE_FLOOR`, `citedPaperSql`). Given the report's params,
 * the papers in its scope (`okSql`: people, types, units, institutions, years,
 * stage, citing documents) under every filter but the area one, so an
 * unticked area shows the papers ticking it would add. Without them (the
 * download's labels), WCM-wide.
 */
export async function loadReachAreas(p?: ReachParams): Promise<ReachArea[]> {
  // ponytail: one grouped query per page load (67 areas), joined to the same scope `loadScopeTotal` counts; cache it if it shows up in timings.
  const [topics, counts] = await Promise.all([
    db.read.topic.findMany({ select: { id: true, label: true } }),
    db.read.$queryRaw<{ id: string; n: Num }[]>`
      SELECT pt.parent_topic_id AS id, COUNT(DISTINCT pt.pmid) AS n
        FROM publication_topic pt
        ${p ? Prisma.sql`JOIN ${okSql({ ...p, areas: [] })} ON ok.pmid = pt.pmid` : Prisma.empty}
       WHERE pt.score >= ${TOPIC_ACTIVITY_SCORE_FLOOR}
       GROUP BY pt.parent_topic_id`,
  ]);
  const n = new Map(counts.map((r) => [r.id, Number(r.n)]));
  return topics
    .map((t) => ({ ...t, count: n.get(t.id) ?? 0 }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

/** The active filters as chips. */
export function reachChips(
  p: ReachParams,
  unitLabel: ReadonlyMap<string, string> = new Map(),
  personName: ReadonlyMap<string, string> = new Map(),
  areaLabel: ReadonlyMap<string, string> = new Map(),
): PolicyChip[] {
  const qs = (next: Partial<ReachParams>) => reachQueryString(p, next);
  const chips = whoChips(p, qs, unitLabel, personName);
  chips.push(
    ...(p.stages.length > 0
      ? facetChips("Stage", p.stages, (k) => reachStageLabel(p, k), (keep) => qs({ stages: p.stages.filter(keep) }))
      : []),
    ...(p.substage?.therapy
      ? [{ group: THERAPY_LABEL, value: "Only", removeQuery: qs({ substage: { ...p.substage, therapy: false } }) }]
      : []),
    ...facetChips("Citing type", inTypeOrder(p.ctypes), (t) => REACH_TYPE_LABEL[t], (keep) => qs({ ctypes: p.ctypes.filter(keep) })),
  );
  if (p.includeOwn) {
    chips.push({ group: "Authors' own work", value: "Included", removeQuery: qs({ includeOwn: false }) });
  }
  if (p.window !== null) {
    chips.push({ group: "Cited within", value: `${p.window} years of publication`, removeQuery: qs({ window: null }) });
  }
  for (const a of p.areas) {
    chips.push({ group: "Research area", value: areaLabel.get(a) ?? a, removeQuery: qs({ areas: p.areas.filter((x) => x !== a) }) });
  }
  for (const i of p.insts) {
    chips.push({
      group: "Primary affiliation",
      value: unitLabel.get(`${INST_PREFIX}${i}`) ?? institutionDisplayName(i),
      removeQuery: qs({ insts: p.insts.filter((x) => x !== i) }),
    });
  }
  const published = yearSpan(p.from, p.to, fiscalLabel(p));
  if (published) chips.push({ group: "Published", value: published, removeQuery: qs({ from: null, to: null }) });
  if (p.pmid) chips.push({ group: "Paper", value: `PMID ${p.pmid}`, removeQuery: qs({ pmid: null }) });
  for (const id of p.docs) {
    const ref = p.docRefs?.find((r) => r.id === id);
    chips.push({
      group: "Cited by",
      value: ref ? htmlToPlainText(ref.title, 80) : "Unknown citing document",
      removeQuery: qs({ docs: p.docs.filter((d) => d !== id) }),
    });
  }
  if (p.showAll) {
    chips.push({ group: "Listing", value: "Every paper in scope", removeQuery: qs({ showAll: false }) });
  }
  return chips;
}

/** What the report is: the first entry of the About panel
 *  (spec F2 moved it there from the subtitle). */
export const REACH_DEFINITION =
  "WCM papers and the guidelines and policy, registered trials, patents, clinical studies and systematic reviews that cite them.";

/** Each citing type in one line: its cited-by filter's title and its entry in
 *  the About panel, from this one place so they cannot drift. */
export const REACH_TYPE_DEFINITION: Record<ReachType, string> = {
  clinical: "Clinical articles that cite the paper (NIH iCite's clinical flag), one per article.",
  trial: "ClinicalTrials.gov registrations that cite the paper, one per trial however many records carry it.",
  policy:
    "Health-authority documents (NCBI Bookshelf: National Academies, not their workshop proceedings; AHRQ, NICE, WHO, CDC), clinical guidelines and consensus statements (PubMed) that cite the paper.",
  review: "PubMed systematic reviews and meta-analyses that cite the paper.",
  patent: "US patents that cite the paper (Reliance on Science), one per invention: related patents are one.",
};

export const REACH_GROUP_RULE = `Every paper in scope is in exactly one reach group. Cited beyond reviews: at least one counted citing document of a checked type other than systematic reviews (${reachPhrase(REACH_TYPES)}). Cited by reviews only: its only counted citing documents are systematic reviews. Not cited downstream: no counted citing document of a checked type. The headline rate is the share of papers cited beyond reviews. Under it, that group splits in two: papers ${reachSubLabel("gtp", REACH_TYPES)}, and papers ${reachSubLabel("clinical", REACH_TYPES)}; a paper's highlighted citing document is shown only for the first of these. The cited-by filters overlap: a paper cited by a registered trial and a patent is listed under both. Furthest reach, the default order, ranks a paper by the first type that cites it in this order: ${REACH_TYPE_ORDER.map((t) => REACH_TYPE_NOUN[t][1]).join(", ")}; then by its citing documents in all, then the newest.`;

export const REACH_COUNTING_RULE =
  "A paper is cited downstream when at least one citing document of a checked type cites it. A guidelines and policy document, a registered trial, a patent and a systematic review count once however many records or journals carry them, and related patents (one patent family) are one invention; a clinical study counts once per article. Only ReCiter-confirmed authorships of active scholars count; person type, department, division, institution and center membership are the scholar's current values.";

/** What the two ranked types hold (decision 10): the sentence the About text
 *  and the Criteria sheet share. */
export const REACH_REVIEW_RULE =
  "Guidelines and policy counts health-authority documents, clinical guidelines and consensus statements. Systematic reviews are counted on their own: PubMed articles typed Systematic Review or Meta-Analysis (by publication type), as the policy import classifies them; one PubMed also types as a guideline or consensus statement counts under Guidelines and policy instead.";

export const REACH_OWN_WORK_RULE =
  "The authors' own work is a registered trial one of the paper's authors is an investigator on, or a clinical study that shares a confirmed WCM author with the paper it cites.";

export const REACH_STAGE_RULE =
  "ReCiterAI assigns a translational stage from the abstract or summary, and nobody reviews the stages by hand. A stage counts only when the model was not unsure; everything else is under No stage. A later stage is not a better one.";

/** The T0 split, for the Criteria sheet of a download that carries it
 *  (internal only): the About panel's entries in one line. */
export const REACH_T0_SUBSTAGE_RULE = `${T0_SUBSTAGES.map((s) => `${T0_SUBSTAGE_LABELS[s]}: ${T0_SUBSTAGE_DEFINITIONS[s]}`).join(" ")} ${THERAPY_LABEL}: ${THERAPY_DEFINITION} A T0 paper with no label is listed as Not labelled, and filtered with ${T0_SUBSTAGE_LABELS.mech}. ${T0_SUBSTAGE_LIMIT} ${T0_SUBSTAGE_INTERNAL_NOTE}`;

export const REACH_PEOPLE_RULE = `The People tab counts papers where the person is first or senior author, and lists only people with at least ${MIN_REACH_PAPERS} such papers cited downstream by a checked type. Papers in scope are all their first- or senior-author papers under the filters, cited or not. Cited beyond reviews is the headline's rule: at least one guidelines and policy document, registered trial, patent or clinical study cites the paper. The share is those papers out of the papers in scope, shown only with ${REACH_SHARE_MIN_PAPERS} or more papers in scope; Highest share lists everyone else last.`;

export const REACH_SOURCES =
  "Sources: NCBI Bookshelf and PubMed (guidelines and policy), ClinicalTrials.gov (registered trials), Reliance on Science (Marx and Fuegi), CC BY-NC 4.0, with patent details from USPTO PatentsView (patents, US only), NIH iCite's clinical flag with article details from PubMed (clinical studies), and PubMed (systematic reviews). A patent citing a paper does not mean the paper's authors hold the patent.";

const list = (xs: string[]) => (xs.length > 0 ? xs.join("; ") : "All");

/** The Criteria sheet, verbatim: every filter, "All" when unset. */
export function describeReachCriteria(
  p: ReachParams,
  generatedAt: Date,
  labels: ReadonlyMap<string, string> = new Map(),
  areaLabel: ReadonlyMap<string, string> = new Map(),
): [string, string][] {
  return [
    ["Report", "27. Downstream reach"],
    ["Generated", generatedAt.toISOString()],
    ...whoCriteria(p, labels),
    [
      "Primary affiliation",
      // One by name, several as the research areas read: "Any of: A; B".
      `${p.insts.length > 1 ? "Any of: " : ""}${list(p.insts.map((i) => labels.get(`${INST_PREFIX}${i}`) ?? institutionDisplayName(i)))}`,
    ],
    ...pubYearCriteria(p),
    ["Translational stage of the cited paper", list(p.stages.map((k) => reachStageLabel(p, k)))],
    ...(p.substage ? ([[THERAPY_LABEL, p.substage.therapy ? "Only papers that test a therapy" : "All"]] as [string, string][]) : []),
    ["Citing type", list(inTypeOrder(p.ctypes).map((t) => REACH_TYPE_LABEL[t]))],
    ["Authors' own work", p.includeOwn ? "Counted" : "Left out"],
    [
      "Citation window",
      p.window === null
        ? "Any time"
        : `${reachWindowLabel(p.window)} of publication: a citing document counts only if dated no later than the paper's year plus ${p.window}, and papers published after ${reachWindowCutoff(p)} are left out (too young for the whole window), as are papers with no publication year`,
    ],
    [
      "Research area",
      p.areas.length > 1
        ? `Any of: ${list(p.areas.map((a) => areaLabel.get(a) ?? a))}`
        : list(p.areas.map((a) => areaLabel.get(a) ?? a)),
    ],
    ["Paper (PMID)", p.pmid ?? "All"],
    [
      "Cited by (citing document)",
      list(p.docs.map((id) => p.docRefs?.find((r) => r.id === id)?.title ?? `Unknown citing document ${id}`)),
    ],
    [
      "Showing",
      p.cby
        ? `Papers cited by ${REACH_TYPE_NOUN[p.cby][1]}; ${REACH_TYPE_NOUN[p.cby][1]} alone (citing documents); people with a paper ${REACH_TYPE_CITED[p.cby]} (people)`
        : p.grp
          ? p.grp === "reach" && p.sub
            ? `Papers ${reachSubLabel(p.sub, tickedTypes(p))}`
            : reachGroupLabel(p.grp, tickedTypes(p))
          : "Every paper cited by a citing type above",
    ],
    [
      "Order",
      `${REACH_SORT_LABEL[p.sort]} (papers); ${REACH_DOC_SORT_LABEL[p.docSort].toLowerCase()} (citing documents); ${REACH_PEOPLE_SORT_LABEL[p.peopleSort].toLowerCase()} (people)`,
    ],
    ...(p.q
      ? ([
          [
            p.view === "people" ? "Search (people)" : p.view === "documents" ? "Search (citing documents)" : "Search (papers)",
            p.q,
          ],
        ] as [string, string][])
      : []),
    ["Counting rule", REACH_COUNTING_RULE],
    ["Reach groups", REACH_GROUP_RULE],
    ["Citing types", REACH_REVIEW_RULE],
    ["Own work", REACH_OWN_WORK_RULE],
    ["Stage rule", REACH_STAGE_RULE],
    ...(p.substage ? ([["T0 parts", REACH_T0_SUBSTAGE_RULE]] as [string, string][]) : []),
    ["People rule", REACH_PEOPLE_RULE],
    ["Sources", REACH_SOURCES.replace(/^Sources: /, "")],
  ];
}

const plain = (s: string) => htmlToPlainText(s, Number.POSITIVE_INFINITY);
const sheetNote = (shown: number, total: number, what: string, cap: number) =>
  total > shown
    ? `Lists the first ${shown.toLocaleString()} of ${total.toLocaleString()} ${what} in the order above (the limit is ${cap.toLocaleString()}). Narrow the filters to list the rest.`
    : `Lists all ${total.toLocaleString()} ${what} (the limit is ${cap.toLocaleString()}).`;

/** The one line the Citing documents sheet, and its Criteria row, carry when
 *  the listing was withheld. */
export const docsWithheldNote = (citedPapers: number): string =>
  `Not listed: this selection is too wide to list citing documents. It covers ${citedPapers.toLocaleString()} cited papers (the Publications sheet), and citing documents are listed for at most ${REACH_DOCS_PAPER_CEILING.toLocaleString()}. ${REACH_DOCS_NARROW_HINT}`;

/**
 * The workbook: Publications, Citing documents, People, Criteria.
 *
 * Above `REACH_DOCS_PAPER_CEILING` the Citing documents sheet carries one note
 * and no rows (`docsWithheldNote`), and the Criteria sheet says the same.
 *
 * The People sheet lists EVERY matching person. This is report 24's decided,
 * named exception to the 50-scholar export cap (`SCHOLAR_EXPORT_CAP`,
 * `lib/api/export-scholars.ts`, which is left as it is), extended to this
 * report's People view by the report owner on 2026-11-26 (plan decision 3:
 * "a named exception on this route only; the shared cap is unchanged"). The
 * sheet carries name, CWID, org unit, person type, primary institution and
 * the counts, and no contact details. The exception covers every unit, for
 * any viewer who can open the report (decided by the owner, 2026-11-30).
 */
export async function buildReachWorkbook(
  p: ReachParams,
  data: {
    pubs: ReachPubRow[];
    pubTotal: number;
    docs: ReachDocRow[];
    docTotal: number;
    /** `ReachData.docsWithheld`: the sheet then carries a note and no rows. */
    docsWithheld?: number | null;
    /** `loadReachBaseline`: a Criteria row when a research area or unit is set. */
    baseline?: ReachBaseline | null;
    people: ReachPersonRow[];
  },
  generatedAt: Date,
  labels?: ReadonlyMap<string, string>,
  areaLabel?: ReadonlyMap<string, string>,
): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  // The type columns in the type order, as the page lists the types.
  const types = inTypeOrder(tickedTypes(p));
  const sheet = (name: string, header: string[], widths: number[]) => {
    const ws = wb.addWorksheet(name);
    ws.addRow(header);
    boldRow(ws, 1);
    ws.views = [{ state: "frozen", ySplit: 1 }];
    for (const [i, w] of widths.entries()) ws.getColumn(i + 1).width = w;
    return ws;
  };

  // The reach group's part (the headline's split line, Paul, 2026-11-30),
  // when both parts have a ticked type.
  const split = hasReachSplit(types);
  // The T0 part and the therapy marker: internal only, for a viewer who can see the split.
  const sub = p.substage !== undefined;
  const pubs = sheet(
    "Publications",
    [
      "PMID",
      "Title",
      "Journal",
      "Year",
      "Stage",
      ...(sub ? ["T0 part", THERAPY_LABEL] : []),
      "Research areas",
      "WCM authors",
      "Cited downstream",
      "Reach group",
      ...(split ? ["Reach group part"] : []),
      "Total",
      ...types.map((t) => REACH_TYPE_LABEL[t]),
      "Top citing document",
      "DOI",
    ],
    [12, 70, 30, 8, 30, ...(sub ? [26, 14] : []), 36, 40, 10, 36, ...(split ? [36] : []), 10, ...types.map(() => 14), 60, 28],
  );
  const part = (r: ReachCounts) => {
    const s = reachSubOf(r, types);
    return s ? `${reachSubLabel(s, types)[0].toUpperCase()}${reachSubLabel(s, types).slice(1)}` : null;
  };
  for (const r of data.pubs) {
    pubs.addRow([
      r.pmid,
      plain(r.title),
      r.journal ? plain(r.journal) : r.journal,
      r.year,
      stageKeyLabel(r.stage),
      ...(sub
        ? [
            r.part ? (r.part === "unlabelled" ? "Not labelled" : T0_SUBSTAGE_LABELS[r.part]) : null,
            r.therapy == null ? null : r.therapy ? "Y" : "N",
          ]
        : []),
      // Every area, highest score first (`loadPubAreas`).
      (r.areas ?? []).map((a) => a.label).join("; ") || null,
      r.authors.map((a) => `${a.name} (${a.position} author)`).join("; "),
      reachTotal(r, types) > 0 ? "Y" : "N",
      reachGroupLabel(reachGroupOf(r, types), types),
      ...(split ? [part(r)] : []),
      reachTotal(r, types),
      ...types.map((t) => r[t]),
      r.notable ? [r.notable.kind, r.notable.id, plain(r.notable.title)].filter(Boolean).join(" · ") : null,
      r.doi,
    ]);
  }
  pubs.getColumn(2).alignment = { wrapText: true, vertical: "top" };
  pubs.getColumn(sub ? 9 : 7).alignment = { wrapText: true, vertical: "top" };

  const docs = sheet(
    "Citing documents",
    ["Citing document", "Type", "Journal, body or number", "Year", "WCM papers cited", "Link"],
    [70, 26, 36, 8, 14, 46],
  );
  const withheld = data.docsWithheld ?? null;
  if (withheld !== null) {
    // No rows and no count of them: one line saying why.
    docs.addRow([docsWithheldNote(withheld)]);
  } else {
    for (const d of data.docs) {
      docs.addRow([plain(d.title), d.kind, d.source ? plain(d.source) : d.source, d.year, d.papers, d.url]);
    }
  }
  docs.getColumn(1).alignment = { wrapText: true, vertical: "top" };

  const people = sheet(
    "People",
    [
      "Name",
      "CWID",
      "Org unit",
      "Person type",
      "Primary institution",
      "Papers in scope",
      "Papers cited downstream",
      "Papers cited beyond reviews",
      "Share",
      ...types.map((t) => `Papers ${REACH_TYPE_CITED[t]}`),
    ],
    [28, 10, 30, 22, 28, 14, 16, 16, 18, ...types.map(() => 16)],
  );
  for (const r of data.people) {
    const share = reachPersonShare(r);
    people.addRow([
      r.name,
      r.cwid,
      r.orgUnit,
      r.personType,
      r.institution,
      r.scope,
      r.papers,
      r.beyond,
      // A number, shown as a percentage; under the floor, why there is none.
      share ?? `under ${REACH_SHARE_MIN_PAPERS} in scope`,
      ...types.map((t) => r[t]),
    ]);
  }
  people.getColumn(9).numFmt = "0%";

  addCriteriaSheet(wb, [
    ...describeReachCriteria(p, generatedAt, labels, areaLabel),
    ...(data.baseline
      ? ([
          [
            `Baseline (${reachBaselineLabel(p)})`,
            `${reachShare(data.baseline.reach, data.baseline.scope)}: ${data.baseline.reach.toLocaleString()} of ${data.baseline.scope.toLocaleString()} papers ${reachGroupLabel("reach", types).toLowerCase()}, under every filter above except research area and org unit.`,
          ],
        ] as [string, string][])
      : []),
    ["Publications sheet", sheetNote(data.pubs.length, data.pubTotal, "papers", REACH_LIST_CAP)],
    [
      "Citing documents sheet",
      withheld !== null
        ? docsWithheldNote(withheld)
        : `One row per citing document of the types above. ${sheetNote(data.docs.length, data.docTotal, "citing documents", REACH_DOCS_CAP)}`,
    ],
    [
      "People sheet",
      `Lists all ${data.people.length.toLocaleString()} people, with no contact details. This report follows report 24's exemption from the 50-person limit on people downloads (extended to this report 2026-11-26).`,
    ],
  ]);

  return workbookBuffer(wb);
}
