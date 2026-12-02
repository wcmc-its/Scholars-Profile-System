/**
 * The per-scholar Bibliometrics report (`EDIT_BIBLIOMETRICS`): one section
 * model, built here from plain rows, that the `/edit` tab and the Word
 * download both render, so the two cannot disagree.
 *
 * Pure on purpose: no database import, so the client island can import the
 * types and the tests need no mocks. The loader is `bibliometrics-loader.ts`.
 */
import type { PolicyCitingDoc } from "@/lib/api/publication-detail";
import type { ScholarInvention } from "@/lib/citations/trials-patents";
import { formatVolIssuePages } from "@/lib/citation";
// Types only: report 27's module is server code (`@/lib/db`); its rules reach
// this pure module through `ReachRules`, passed in by the loader.
import type { ReachCounts, ReachGroup, ReachType } from "@/lib/edit/downstream-reach-report";
import {
  displayStage,
  emptyCounts,
  STAGE_BUCKETS,
  TRANSLATIONAL_STAGES,
  stagedShares,
  type StageBucket,
  type StageCounts,
  type StageShares,
} from "@/lib/translational-stage";
import { htmlToPlainText } from "@/lib/utils";

/** EDIT_BIBLIOMETRICS — gates the "Bibliometrics" Tools rail item and its route. */
export function isBibliometricsEnabled(): boolean {
  return process.env.EDIT_BIBLIOMETRICS === "on";
}

/** Narrative sentences need at least this many research articles that have an
 *  NIH percentile; below it the figures still show (plan, open decision 3). */
export const BIBLIOMETRICS_MIN_RATED_ARTICLES = 10;
/** How many papers "Most impactful papers" lists. */
export const BIBLIOMETRICS_TOP_PAPERS = 10;
/** ReCiter's canonical type for original research; the report's population. */
const RESEARCH_ARTICLE = "Academic Article";
const TOP_DECILE = 90;
const YEARS_CHARTED = 10;

export type BibliometricsFilters = {
  /** `lead` keeps first- or senior-authored papers only. */
  authorship: "all" | "lead";
  yearFrom: number | null;
  yearTo: number | null;
};

/**
 * Whether a research article falls inside the filters. Every section but the
 * h-index and h5-index counts only these; the loader reads citing documents
 * and patents for the same set.
 */
export function inScope(
  p: Pick<BibliometricsPubRow, "year" | "isFirst" | "isLast">,
  f: BibliometricsFilters,
): boolean {
  return (
    (f.authorship === "all" || positionOf(p) !== "co") &&
    (f.yearFrom === null || (p.year !== null && p.year >= f.yearFrom)) &&
    (f.yearTo === null || (p.year !== null && p.year <= f.yearTo))
  );
}

export function parseBibliometricsFilters(params: URLSearchParams): BibliometricsFilters {
  const year = (key: string) => {
    const n = Number(params.get(key));
    return Number.isInteger(n) && n >= 1900 && n <= 2100 ? n : null;
  };
  return {
    authorship: params.get("authorship") === "lead" ? "lead" : "all",
    yearFrom: year("from"),
    yearTo: year("to"),
  };
}

/** One confirmed authorship of the scholar, joined to its publication. */
export type BibliometricsPubRow = {
  pmid: string;
  title: string;
  authorsString: string | null;
  journal: string | null;
  year: number | null;
  volume: string | null;
  issue: string | null;
  pages: string | null;
  doi: string | null;
  publicationType: string | null;
  /** Scopus, the count the public profile shows. */
  citationCount: number;
  /** NIH iCite. */
  citedByCount: number | null;
  nihPercentile: number | null;
  relativeCitationRatio: number | null;
  dateAddedToEntrez: Date | null;
  authorityBodies: unknown;
  authorityCount: number;
  guidelineCount: number;
  consensusCount: number;
  reviewCount: number;
  /** Distinct inventions (patent families) citing the paper: the stored rollup. */
  patentFamilyCount: number;
  /** Clinical articles (iCite) citing the paper, the authors' own left out: the stored rollup. */
  clinicalCiteCount?: number;
  /** ClinicalTrials.gov studies citing the paper, the authors' own left out: the stored rollup. */
  trialCount?: number;
  /** Raw ReCiterAI stage and confidence; `displayStage` decides what counts. */
  translationalStage?: string | null;
  translationalStageConfidence?: string | null;
  /** The scholar's 1-based place in the author list. */
  position: number;
  isFirst: boolean;
  isLast: boolean;
};

export type BibliometricsPosition = "first" | "senior" | "co";

export type BibliometricsPaper = {
  pmid: string;
  /** PubMed HTML, sanitized by the renderer. */
  title: string;
  /** First three authors; `bold` marks the scholar when among them. */
  authors: Array<{ name: string; bold: boolean }>;
  etAl: boolean;
  /** The scholar's byline name when it falls after the first three, shown
   *  bold after "et al." so the row always says whose position it is. */
  scholarAuthor: string | null;
  /** Authors on the byline. */
  authorCount: number;
  /** The paper's WCM authors in byline order, filled by the loader. */
  wcmAuthors: Array<{ cwid: string; name: string }>;
  journal: string | null;
  /** "2014;59(6):765-73" */
  dated: string;
  /** Publication year; the tab marks a percentile early for the last two. */
  year: number | null;
  doi: string | null;
  position: BibliometricsPosition;
  nihPercentile: number | null;
  relativeCitationRatio: number | null;
  citationCount: number;
  /** Health-authority documents citing the paper. */
  authorities: number;
  guidelines: number;
  consensus: number;
  reviews: number;
  /** Inventions (patent families) citing the paper. */
  patents: number;
  /** The paper's citing documents per report 27 type (the rollups, the
   *  authors' own clinical studies and trials left out): its count chips. */
  reach: ReachCounts;
  /** The first type in report 27's order that cites the paper (Furthest
   *  reach); null when nothing does. */
  furthest: ReachType | null;
  /** Guideline, policy and review documents, filled by the loader for the
   *  NIH-ranked papers that have any: the Word document lists them. */
  citing: PolicyCitingDoc[];
  reviewTotal: number;
};

export type BibliometricsPolicyLevel = {
  level: PolicyCitingDoc["level"];
  label: string;
  /** The scholar's research articles cited at this level. */
  papers: number;
  /** Distinct citing documents, filled by the loader. */
  documents: number;
};

/**
 * Report 27's counting rules (`lib/edit/downstream-reach-report.ts`), passed
 * in by the loader (`BIBLIOMETRICS_REACH_RULES`): that module is server code
 * and this one reaches the client, so the tab takes them by value, not by
 * import, and the two pages cannot disagree.
 */
export type ReachRules = {
  /** `REACH_TYPE_ORDER`: chips, table rows, Furthest reach. */
  order: readonly ReachType[];
  groupOf: (r: ReachCounts, types: readonly ReachType[]) => ReachGroup;
  rank: (r: ReachCounts, types: readonly ReachType[]) => number;
  total: (r: ReachCounts, types: readonly ReachType[]) => number;
  share: (cited: number, scope: number) => string;
  phrase: (types: readonly ReachType[]) => string;
  groupLabel: (g: ReachGroup, types: readonly ReachType[]) => string;
  groupShort: (g: ReachGroup, types: readonly ReachType[]) => string;
  noun: Readonly<Record<ReachType, readonly [string, string]>>;
  definition: Readonly<Record<ReachType, string>>;
  /** `REACH_STRIP_YEARS`: the years "By publication year" shows. */
  stripYears: number;
};

/** One year of "By publication year": its articles in scope and how many
 *  are in the first two reach groups. */
export type BibliometricsReachYear = { year: number; scope: number; reach: number; reviews: number; share: string };

/** Downstream reach, counted as report 27 counts it, over the research
 *  articles in scope (every citing type ticked). */
export type BibliometricsReach = {
  /** "guidelines and policy, registered trials, patents or clinical studies" (`reachPhrase`). */
  phrase: string;
  /** "39%": the first reach group's share of `scope` (`reachShare`). */
  share: string;
  /** The research articles in scope. */
  scope: number;
  /** Articles per reach group; they add up to `scope`. */
  groups: Record<ReachGroup, number>;
  /** The legend's labels (`reachGroupShort`) and the lists' (`reachGroupLabel`). */
  groupShort: Record<ReachGroup, string>;
  groupLabel: Record<ReachGroup, string>;
  /** Report 27's strip: the last years in scope, oldest first. */
  byYear: BibliometricsReachYear[];
  /** The citing types in report 27's order, each with its chip noun and definition. */
  types: Array<{ type: ReachType; noun: readonly [string, string]; definition: string }>;
};

/** Patents citing the scholar's research articles inside the filters. The
 *  Excel download still lists every visible publication of any type. */
export type BibliometricsPatents = {
  /** The scholar's papers cited in a patent. */
  papers: number;
  /** Distinct inventions citing them, filled by the loader. */
  inventions: number;
  /** The inventions, newest first (the first `TRIAL_PATENT_CAP`), filled by
   *  the loader. Shown to every viewer of the tab. */
  list: ScholarInvention[];
  /** Where the patent data ends ("31 December 2025"), filled by the loader. */
  dataEnd: string | null;
  /** Report 25 filtered to this scholar, filled by the route; null when the
   *  viewer may not open that report. */
  reportHref: string | null;
};

/** ReCiterAI stages Academic Articles from this publication year on
 *  (`articleYear >= 2020` in both its daily job and its wide backfill). */
export const STAGE_FIRST_YEAR = 2020;

/** Why a research article has no stage: published before ReCiterAI's years,
 *  a low-confidence call, outside the T0–T4 spectrum ("NA"), or from those
 *  years but not staged (no usable abstract, or not processed yet). */
export type UnstagedReason = "before" | "low" | "outside" | "pending";
export const UNSTAGED_REASONS: readonly UnstagedReason[] = ["before", "low", "outside", "pending"];

/** One paper in a stage's list; an unstaged one carries its reason. */
export type BibliometricsStagePaper = {
  pmid: string;
  title: string;
  journal: string | null;
  year: number | null;
  reason?: UnstagedReason;
};

/** The research articles matching the filters, by translational stage
 *  (report 26's rule). Each bucket lists the papers it counts, newest first. */
export type BibliometricsStages = {
  counts: StageCounts;
  /** Whole percents of the four T stages among papers WITH a stage, adding up
   *  to 100 (`stagedShares`, report 26's rule). No stage has no share. */
  shares: StageShares;
  papers: Record<StageBucket, BibliometricsStagePaper[]>;
  /** The unstaged ("none") papers by reason; adds up to `counts.none`. */
  unstaged: Record<UnstagedReason, number>;
  /** Report 26 for this scholar, filled by the route; null when the viewer may
   *  not open that report. */
  portfolioHref: string | null;
};

export type BibliometricsReport = {
  scholar: { cwid: string; name: string };
  /** ISO date the figures were calculated. */
  asOf: string;
  filters: BibliometricsFilters;
  /** Publication years of every research article (unfiltered), for the selects. */
  yearRange: { min: number; max: number } | null;
  /** Sentences that follow the scholar's name, each as text and counts that
   *  open their lists; empty below the minimum. `summaryText` gives the words. */
  summary: SummaryPart[][];
  metrics: {
    hIndex: number;
    h5Index: number;
    ratedArticles: number;
    unratedArticles: number;
    /** Rated articles at or above the 90th NIH percentile. */
    topDecileArticles: number;
    /** Share of rated articles at or above the 90th NIH percentile. */
    topDecilePct: number | null;
  };
  /** Research articles inside the filters: everything below except the
   *  h-index and h5-index counts only these. */
  output: {
    first: number;
    senior: number;
    coAuthor: number;
    total: number;
    /** Research articles per year, and the same split by author position. */
    byYear: Array<{ year: number; count: number; first: number; senior: number; co: number }>;
  };
  /** Most impactful papers: the top ten by NIH percentile (`rows`), and by
   *  Furthest reach (`reach`). */
  papers: { rows: BibliometricsPaper[]; reach: BibliometricsPaper[]; matching: number };
  reach: BibliometricsReach;
  /** Null while stage data is off (`SEARCH_PUBS_TRANSLATIONAL_STAGE_FACET`). */
  stages: BibliometricsStages | null;
  policy: BibliometricsPolicyLevel[];
  /** Clinical studies and registered trials citing the research articles in
   *  scope, the authors' own left out. `documents` is filled by the loader. */
  research: Record<"clinical" | "trial", { papers: number; documents: number }>;
  patents: BibliometricsPatents;
  /** The research articles in scope behind each "Articles cited" count of
   *  Downstream reach, newest first. */
  cited: Record<ImpactKey, BibliometricsStagePaper[]>;
  /** Every paper the other counts list, once, by PMID. */
  articles: Record<string, BibliometricsListPaper>;
  /** The PMIDs behind each count of the summary, the tiles and the author
   *  positions. The h-index lists are ranked by citations; the rest newest first. */
  lists: Record<ListKey, string[]>;
  definitions: Array<{ term: string | null; text: string }>;
};

/** The rows of Downstream reach, each an "Articles" list. `policy` is the
 *  combined Guidelines or policy row: its three levels together. */
export type ImpactKey = PolicyCitingDoc["level"] | "policy" | "clinical" | "trial" | "patent";

/** The Downstream reach levels whose Citing documents count lists its
 *  documents (on request: `part=citing`). Patents list as inventions instead. */
export const CITING_LEVELS = ["policy", "authority", "guideline", "consensus", "review", "clinical", "trial"] as const;
export type CitingLevel = (typeof CITING_LEVELS)[number];
export const isCitingLevel = (v: string | null): v is CitingLevel => (CITING_LEVELS as readonly string[]).includes(v ?? "");

/** A citing document in report 27's line format (`ReachNotable`, drawn by its
 *  `NotableLine`): the kind ("Clinical guideline", "Registered trial"), its
 *  reference (NCT number, patent number, issuing body or journal), a trial's
 *  phase and status, the year, and the title. */
export type BibliometricsDocLine = {
  kind: string;
  ref: string | null;
  facts: string | null;
  year: number | null;
  title: string;
  url: string | null;
};

/** One citing document behind a Citing documents count, with the research
 *  articles in scope it cites (`pmids`; titles from `report.articles`). */
export type BibliometricsCitingDoc = BibliometricsDocLine & { id: number; pmids: string[] };

/** Citing documents one `part=citing` page sends. */
export const CITING_PAGE_SIZE = 100;
/** Most PMIDs one `part=cited` request names: one page of a list. */
export const CITED_PMIDS_MAX = 100;

/** The count panel's orders. `cited` is the h-index lists' own (most cited first). */
export const PANEL_SORTS = ["newest", "oldest", "title"] as const;
export type PanelSort = (typeof PANEL_SORTS)[number] | "cited";
export const PANEL_SORT_LABEL: Record<PanelSort, string> = {
  newest: "Newest first",
  oldest: "Oldest first",
  title: "Title A to Z",
  cited: "Most cited first",
};
export const parsePanelSort = (v: string | null): (typeof PANEL_SORTS)[number] =>
  (PANEL_SORTS as readonly string[]).includes(v ?? "") ? (v as (typeof PANEL_SORTS)[number]) : "newest";

/** Report 27's citing type for each Downstream reach row, for its "most
 *  notable citing document" pick (`REACH_NOTABLE_ORDER`). Guidelines and
 *  policy are one type there: a health authority leads, then a guideline,
 *  then a consensus statement. */
export const IMPACT_REACH_TYPE: Record<ImpactKey, ReachType> = {
  policy: "policy",
  authority: "policy",
  guideline: "policy",
  consensus: "policy",
  review: "review",
  clinical: "clinical",
  trial: "trial",
  patent: "patent",
};
export const IMPACT_KEYS = Object.keys(IMPACT_REACH_TYPE) as ImpactKey[];
export const isImpactKey = (v: string | null): v is ImpactKey => (IMPACT_KEYS as readonly string[]).includes(v ?? "");

/** The other lists a count opens: every article in scope, the lead ones, each
 *  author position, the rated and top-decile ones, and the papers forming the
 *  h-index and h5-index (all publications, no filters, as the figures). */
export type ListKey =
  | "all"
  | "lead"
  | "first"
  | "senior"
  | "co"
  | "rated"
  | "topDecile"
  | "hCore"
  | "h5Core"
  | ReachListKey;
/** The lists of the three reach groups. */
export type ReachListKey = "reach" | "reviewsOnly" | "notCited";
export const REACH_GROUP_LIST: Record<ReachGroup, ReachListKey> = { reach: "reach", reviews: "reviewsOnly", none: "notCited" };
/** Anything a count on the tab can open: a list, or a Downstream reach row. */
export type CountKey = ListKey | ImpactKey;
/** A summary count, shown as its number. */
export type SummaryPart = string | { n: number; list: CountKey };

/** A listed paper; the h-index lists show its NIH iCite citations. */
export type BibliometricsListPaper = BibliometricsStagePaper & { nihCitations: number | null };

/** The summary as plain sentences, for the Word document. */
export function summaryText(r: Pick<BibliometricsReport, "summary">): string[] {
  return r.summary.map((parts) =>
    parts.map((p) => (typeof p === "string" ? p : p.n.toLocaleString("en-US"))).join(""),
  );
}

/** What the count panel heads each article list with: "15 articles cited by
 *  registered trials" (`noun`), and the one line under it (`note`). The reach
 *  groups' nouns are report 27's group labels (`listPanel`). */
export const LIST_PANEL: Record<Exclude<CountKey, ReachListKey>, { noun: readonly [string, string]; note: string }> = {
  all: { noun: ["research article in scope", "research articles in scope"], note: "Every research article inside the filters." },
  lead: {
    noun: ["article as first or senior author", "articles as first or senior author"],
    note: "Research articles in scope with the scholar as first or senior author.",
  },
  first: { noun: ["article as first author", "articles as first author"], note: "Research articles in scope with the scholar as first author." },
  senior: { noun: ["article as senior author", "articles as senior author"], note: "Research articles in scope with the scholar as senior (last) author." },
  co: { noun: ["article as co-author", "articles as co-author"], note: "Research articles in scope with the scholar neither first nor senior author." },
  rated: { noun: ["article with an NIH percentile", "articles with an NIH percentile"], note: "Research articles in scope that NIH iCite has rated." },
  topDecile: {
    noun: ["article in the NIH top 10%", "articles in the NIH top 10%"],
    note: "Rated research articles at or above the 90th NIH percentile for their field and year.",
  },
  hCore: {
    noun: ["publication forming the h-index", "publications forming the h-index"],
    note: "Every publication type, ranked by NIH iCite citations. Does not follow the filters.",
  },
  h5Core: {
    noun: ["publication forming the h5-index", "publications forming the h5-index"],
    note: "Publications added to PubMed in the last five years, ranked by NIH iCite citations. Does not follow the filters.",
  },
  policy: {
    noun: ["article cited in guidelines or policy", "articles cited in guidelines or policy"],
    note: "Research articles in scope cited in at least one clinical practice guideline, consensus statement, or health-authority or national academies document.",
  },
  authority: {
    noun: ["article cited by health authorities or national academies", "articles cited by health authorities or national academies"],
    note: "Research articles in scope cited in at least one health-authority or national academies document.",
  },
  guideline: {
    noun: ["article cited by clinical practice guidelines", "articles cited by clinical practice guidelines"],
    note: "Research articles in scope cited in at least one clinical practice guideline.",
  },
  consensus: {
    noun: ["article cited by consensus statements", "articles cited by consensus statements"],
    note: "Research articles in scope cited in at least one consensus statement.",
  },
  review: {
    noun: ["article cited by systematic reviews", "articles cited by systematic reviews"],
    note: "Research articles in scope cited in at least one systematic review or meta-analysis.",
  },
  clinical: {
    noun: ["article cited by clinical studies", "articles cited by clinical studies"],
    note: "Research articles in scope cited by at least one clinical study, the article's own authors left out.",
  },
  trial: {
    noun: ["article cited by registered trials", "articles cited by registered trials"],
    note: "Research articles in scope cited by at least one registered trial, the article's own authors left out.",
  },
  patent: { noun: ["article cited in patents", "articles cited in patents"], note: "Research articles in scope cited in at least one patent." },
};

const REACH_GROUP_NOTE: Record<ReachGroup, string> = {
  reach:
    "Research articles in scope cited by at least one clinical study, registered trial, guideline or policy document, or patent; clinical studies and trials by the article's own authors left out.",
  reviews: "Research articles in scope whose only downstream citations are systematic reviews and meta-analyses.",
  none: "Research articles in scope with no downstream citation of any type.",
};

/** The heading and note of any article list, a reach group's in report 27's words. */
export function listPanel(
  r: Pick<BibliometricsReport, "reach">,
  key: CountKey,
): { noun: readonly [string, string]; note: string } {
  const group = (Object.keys(REACH_GROUP_LIST) as ReachGroup[]).find((g) => REACH_GROUP_LIST[g] === key);
  if (!group) return LIST_PANEL[key as Exclude<CountKey, ReachListKey>];
  const label = r.reach.groupLabel[group];
  const words = label[0]!.toLowerCase() + label.slice(1);
  return { noun: [`article ${words}`, `articles ${words}`], note: REACH_GROUP_NOTE[group] };
}

/** What a Citing documents list counts: [one, many]. */
export const DOC_NOUN: Record<CitingLevel, readonly [string, string]> = {
  policy: ["guideline or policy document", "guideline or policy documents"],
  authority: ["health-authority document", "health-authority documents"],
  guideline: ["clinical practice guideline", "clinical practice guidelines"],
  consensus: ["consensus statement", "consensus statements"],
  review: ["systematic review or meta-analysis", "systematic reviews and meta-analyses"],
  clinical: ["clinical study", "clinical studies"],
  trial: ["registered trial", "registered trials"],
};

/** The line under a Citing documents list's title. */
export function citingDocsNote(level: CitingLevel): string {
  const own = level === "clinical" || level === "trial" ? " Those by the article's own authors are left out." : "";
  const once =
    level === "clinical" || level === "trial" ? "" : " A document printed in several journals counts once.";
  return `Documents citing the research articles in scope, each with the articles it cites.${own}${once}`;
}

/** "15 articles staged T1 Early clinical research": the stage lists' wording after the count. */
export const UNSTAGED_PANEL: Record<UnstagedReason, readonly [string, string]> = {
  before: [`article published before ${STAGE_FIRST_YEAR}`, `articles published before ${STAGE_FIRST_YEAR}`],
  low: ["article with a low-confidence stage", "articles with a low-confidence stage"],
  outside: ["article outside the T0\u2013T4 spectrum", "articles outside the T0\u2013T4 spectrum"],
  pending: ["article not yet staged", "articles not yet staged"],
};

/** The papers a count opens, in the list's order. */
export function papersFor(r: Pick<BibliometricsReport, "articles" | "lists" | "cited">, key: CountKey): BibliometricsListPaper[] {
  if (key in r.lists) return r.lists[key as ListKey].flatMap((pmid) => r.articles[pmid] ?? []);
  return r.cited[key as ImpactKey].map((p) => ({ ...p, nihCitations: null }));
}

export const POLICY_LEVEL_LABELS: ReadonlyArray<[PolicyCitingDoc["level"], string]> = [
  ["authority", "Health authorities and national academies"],
  ["guideline", "Clinical practice guidelines"],
  ["consensus", "Consensus statements"],
  ["review", "Systematic reviews and meta-analyses"],
];

/** The largest h such that h papers each have at least h citations. */
export function hIndexOf(citations: readonly number[]): number {
  const sorted = [...citations].sort((a, b) => b - a);
  let h = 0;
  while (h < sorted.length && sorted[h]! >= h + 1) h++;
  return h;
}

/**
 * h-index over papers added to PubMed in the five years before `now`, on NIH
 * iCite citation counts. This mirrors ReCiter's `h5indexNIH`, the sibling of
 * the `hindexNIH` that `Scholar.hIndex` carries, so the two figures on the
 * page share one basis. A row with no Entrez date falls back to 1 January of
 * its publication year.
 */
export function h5IndexOf(
  pubs: ReadonlyArray<Pick<BibliometricsPubRow, "citedByCount" | "dateAddedToEntrez" | "year">>,
  now: Date,
): number {
  return hIndexOf(lastFiveYears(pubs, now).map((p) => p.citedByCount ?? 0));
}

/** The papers the h5-index counts: added to PubMed in the five years before `now`. */
function lastFiveYears<T extends Pick<BibliometricsPubRow, "dateAddedToEntrez" | "year">>(
  pubs: readonly T[],
  now: Date,
): T[] {
  const cutoff = new Date(now);
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() - 5);
  return pubs.filter((p) => {
    const added = p.dateAddedToEntrez ?? (p.year ? new Date(Date.UTC(p.year, 0, 1)) : null);
    return added !== null && added > cutoff;
  });
}

/** The h papers forming an h-index: the most cited first, on NIH iCite counts. */
function coreOf(pubs: readonly BibliometricsPubRow[], h: number): BibliometricsPubRow[] {
  return [...pubs]
    .sort((a, b) => (b.citedByCount ?? 0) - (a.citedByCount ?? 0) || a.pmid.localeCompare(b.pmid))
    .slice(0, h);
}

export function positionOf(p: Pick<BibliometricsPubRow, "isFirst" | "isLast">): BibliometricsPosition {
  // A sole author is both; counted once, as first.
  return p.isFirst ? "first" : p.isLast ? "senior" : "co";
}

// Publication Manager sorts `authorPosition desc`: last, first, then the rest.
const POSITION_RANK: Record<BibliometricsPosition, number> = { senior: 0, first: 1, co: 2 };

/**
 * Publication Manager's order without the Mendeley tie-breaker: NIH
 * percentile, author position, citation ratio, citation count. Papers with no
 * percentile follow the rated ones.
 */
export function rankPapers<T extends BibliometricsPubRow>(pubs: readonly T[]): T[] {
  return [...pubs].sort(
    (a, b) =>
      (b.nihPercentile ?? -1) - (a.nihPercentile ?? -1) ||
      POSITION_RANK[positionOf(a)] - POSITION_RANK[positionOf(b)] ||
      (b.relativeCitationRatio ?? -1) - (a.relativeCitationRatio ?? -1) ||
      b.citationCount - a.citationCount ||
      a.pmid.localeCompare(b.pmid),
  );
}

const count = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** A research article's citing documents per report 27 type, off the
 *  rollups (own clinical studies and trials left out, as report 27 counts by
 *  default): guidelines or policy is its three levels together. */
export function reachCountsOf(
  p: Pick<
    BibliometricsPubRow,
    "authorityCount" | "guidelineCount" | "consensusCount" | "reviewCount" | "patentFamilyCount" | "clinicalCiteCount" | "trialCount"
  >,
): ReachCounts {
  return {
    policy: p.authorityCount + p.guidelineCount + p.consensusCount,
    trial: p.trialCount ?? 0,
    clinical: p.clinicalCiteCount ?? 0,
    patent: p.patentFamilyCount,
    review: p.reviewCount,
  };
}

/** The scholar's name on a byline when it is not among the first three: the
 *  name in their slot, else the first later name carrying their surname. */
function scholarAfterThree(names: readonly string[], position: number, surname: string): string | null {
  if (surname === "" || position <= 3) return null;
  const has = (n: string | undefined) => n !== undefined && n.toLowerCase().includes(surname);
  if (has(names[position - 1])) return names[position - 1]!;
  return names.slice(3).find(has) ?? null;
}

function toPaper(p: BibliometricsPubRow, surname: string, rules: ReachRules): BibliometricsPaper {
  // `authorsString` wraps WCM authors as "((Name))"; the markers never show.
  const names = (p.authorsString ?? "").replace(/\(\(|\)\)/g, "").split(", ").filter(Boolean);
  const reach = reachCountsOf(p);
  const rank = rules.rank(reach, rules.order);
  const locator = formatVolIssuePages(p.volume, p.issue, p.pages);
  return {
    pmid: p.pmid,
    title: p.title,
    // First three then "et al.", as the public modal lists citing documents.
    // The scholar is bold only when the name in their slot carries their surname.
    authors: names.slice(0, 3).map((name, i) => ({
      name,
      bold: i === p.position - 1 && surname !== "" && name.toLowerCase().includes(surname),
    })),
    etAl: names.length > 3,
    scholarAuthor: scholarAfterThree(names, p.position, surname),
    authorCount: names.length,
    wcmAuthors: [],
    journal: p.journal ? htmlToPlainText(p.journal, Number.POSITIVE_INFINITY) : null,
    dated: [p.year, locator].filter(Boolean).join(";"),
    year: p.year,
    doi: p.doi,
    position: positionOf(p),
    nihPercentile: p.nihPercentile,
    relativeCitationRatio: p.relativeCitationRatio,
    citationCount: p.citationCount,
    authorities: p.authorityCount,
    guidelines: p.guidelineCount,
    consensus: p.consensusCount,
    reviews: p.reviewCount,
    patents: p.patentFamilyCount,
    reach,
    furthest: rules.order[rank] ?? null,
    citing: [],
    reviewTotal: p.reviewCount,
  };
}

function summarySentences(args: {
  total: number;
  /** "since 2016", "from 2016 to 2020", or "" with no years at all. */
  span: string;
  /** True under "First or senior author only": every article counted is lead. */
  leadOnly: boolean;
  lead: number;
  rated: number;
  topDecile: number;
  topDecilePct: number | null;
  reach: BibliometricsReach;
}): SummaryPart[][] {
  // The minimum-paper rule: too few rated articles to say anything about them.
  if (args.rated < BIBLIOMETRICS_MIN_RATED_ARTICLES) return [];
  const span = args.span ? ` ${args.span}` : "";
  const c = (n: number, list: CountKey): SummaryPart => ({ n, list });
  const s = (n: number, one: string, many = `${one}s`) => ` ${n === 1 ? one : many}`;
  const { groups, share, phrase } = args.reach;
  return [
    args.leadOnly
      ? ["has published ", c(args.total, "all"), `${s(args.total, "research article")} as first or senior author${span}.`]
      : [
          "has published ",
          c(args.total, "all"),
          `${s(args.total, "research article")}${span}, `,
          c(args.lead, "lead"),
          " as first or senior author.",
        ],
    // Report 27's headline over the same articles: the first reach group, then
    // the reviews-only one, which is shown but not counted in the share.
    [
      c(groups.reach, "reach"),
      ` of them (${share}) ${groups.reach === 1 ? "was" : "were"} cited by ${phrase}, and `,
      c(groups.reviews, "reviewsOnly"),
      " more by reviews only.",
    ],
    // The count and the baseline: "11%" alone reads as average to anyone who
    // does not know 10% is expected.
    [
      "Of the ",
      c(args.rated, "rated"),
      `${s(args.rated, "article")} with an NIH percentile, `,
      c(args.topDecile, "topDecile"),
      ` (${args.topDecilePct}%) ${args.topDecile === 1 ? "is" : "are"} in the top 10% of NIH-funded papers ` +
        "for their field and year, where 10% is expected.",
    ],
  ];
}

/** "since 2016" or "from 2016 to 2020": the years the summary covers. */
function spanOf(filters: BibliometricsFilters, years: readonly number[], thisYear: number): string {
  if (years.length === 0) return "";
  const from = filters.yearFrom ?? Math.min(...years);
  const to = filters.yearTo;
  if (to !== null && to < thisYear) return from === to ? `in ${to}` : `from ${from} to ${to}`;
  return `since ${from}`;
}

const DEFINITIONS: BibliometricsReport["definitions"] = [
  {
    term: "Research articles",
    text: "Original research as PubMed and ReCiter classify it. Reviews, editorials, letters and other types are not counted, except in the h-index and h5-index.",
  },
  {
    term: "NIH percentile and citation ratio",
    text: "NIH iCite. Recent papers are rated too, but for their first two years or so the figures rest on few citations and can still move; the papers list marks those percentiles early.",
  },
  {
    term: "h-index and h5-index",
    text: "Calculated from NIH iCite citation counts across all publications. The h5-index counts only papers added to PubMed in the last five years. Neither follows the Authorship and year filters; every other figure does.",
  },
  { term: "Cited by", text: "Scopus, the count shown on the public profile." },
  {
    term: "Downstream reach",
    text: "Counted the same way as the Downstream reach report. Every research article in scope is in one group: cited by guidelines and policy, registered trials, patents or clinical studies; cited by reviews only; or not cited downstream. The share is the first group's. Systematic reviews are shown but not counted in it. Documents the sources do not index are not counted. Clinical studies and trials by the article's own authors are left out; patents on which the scholar is an inventor are not separated out.",
  },
  {
    term: null,
    text: "Corrections to the publication list are made in Publications. The figures here follow from it.",
  },
];

/** Each citing type's definition, report 27's words, after the Downstream reach entry. */
const typeDefinitions = (reach: BibliometricsReach): BibliometricsReport["definitions"] =>
  reach.types.map((t) => ({ term: reachTypeLabel(reach, t.type), text: t.definition }));
const capitalize = (s: string) => s[0]!.toUpperCase() + s.slice(1);

/** A citing type's name in the Downstream reach table and the definitions:
 *  "Guidelines or policy" (report 27's chip noun), "Registered trials", …. */
export function reachTypeLabel(reach: Pick<BibliometricsReach, "types">, t: ReachType): string {
  if (t === "policy") return capitalize(reach.types.find((x) => x.type === t)!.noun[1]);
  return { trial: "Registered trials", clinical: "Clinical studies", patent: "Patents", review: "Systematic reviews and meta-analyses" }[t];
}

/**
 * Build the report from the scholar's authorships.
 *
 * `visible` is what the profile shows (hidden and never-displayed papers
 * removed); `all` is every confirmed authorship, which the h5-index uses so it
 * sits on the same footing as the ReCiter h-index beside it. The loader fills
 * `papers.rows[].citing` and `policy[].documents` afterwards.
 */
export function buildBibliometricsReport(input: {
  scholar: { cwid: string; name: string; hIndex: number | null };
  visible: readonly BibliometricsPubRow[];
  all: readonly BibliometricsPubRow[];
  filters: BibliometricsFilters;
  now: Date;
  /** `resolveSearchPubsTranslationalStageFacet()`, read by the loader. */
  stagesEnabled?: boolean;
  /** Report 27's rules (`BIBLIOMETRICS_REACH_RULES`). */
  rules: ReachRules;
}): BibliometricsReport {
  const { scholar, filters, now, rules } = input;
  const allArticles = input.visible.filter((p) => p.publicationType === RESEARCH_ARTICLE);
  const allYears = allArticles.flatMap((p) => (p.year ? [p.year] : []));
  const yearRange = allYears.length > 0 ? { min: Math.min(...allYears), max: Math.max(...allYears) } : null;
  // Everything below but the h-index and h5-index counts these.
  const articles = allArticles.filter((p) => inScope(p, filters));

  const byPosition = { first: 0, senior: 0, co: 0 };
  for (const p of articles) byPosition[positionOf(p)]++;

  const years = articles.flatMap((p) => (p.year ? [p.year] : []));
  const positionsIn = (year: number) => {
    const n = { first: 0, senior: 0, co: 0 };
    for (const p of articles) if (p.year === year) n[positionOf(p)]++;
    return n;
  };
  // The campus calendar date: a late-evening load must not read as tomorrow.
  const asOf = now.toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  const thisYear = Number(asOf.slice(0, 4));
  // The ten years ending at the "to" year (this year by default), never
  // reaching back before the "from" year.
  const lastYear = Math.min(thisYear, filters.yearTo ?? thisYear);
  const firstYear = Math.max(lastYear - YEARS_CHARTED + 1, filters.yearFrom ?? -Infinity);
  const byYear = Array.from({ length: Math.max(0, lastYear - firstYear + 1) }, (_, i) => {
    const year = firstYear + i;
    return { year, count: years.filter((y) => y === year).length, ...positionsIn(year) };
  });

  const rated = articles.filter((p) => p.nihPercentile !== null);
  const topDecileArticles = rated.filter((p) => p.nihPercentile! >= TOP_DECILE).length;
  const topDecilePct = rated.length > 0 ? Math.round((topDecileArticles / rated.length) * 100) : null;

  const policy = POLICY_LEVEL_LABELS.map(([level, label]) => ({
    level,
    label,
    papers: articles.filter(
      (p) =>
        ({ authority: p.authorityCount, guideline: p.guidelineCount, consensus: p.consensusCount, review: p.reviewCount })[
          level
        ] > 0,
    ).length,
    documents: 0,
  }));
  const patentPapers = articles.filter((p) => p.patentFamilyCount > 0).length;
  const newestFirst = [...articles].sort((a, b) => (b.year ?? 0) - (a.year ?? 0) || b.pmid.localeCompare(a.pmid));
  const citedBy = (n: (p: BibliometricsPubRow) => number) => newestFirst.filter((p) => n(p) > 0).map(paperRef);
  const cited: Record<ImpactKey, BibliometricsStagePaper[]> = {
    policy: citedBy((p) => p.authorityCount + p.guidelineCount + p.consensusCount),
    authority: citedBy((p) => p.authorityCount),
    guideline: citedBy((p) => p.guidelineCount),
    consensus: citedBy((p) => p.consensusCount),
    review: citedBy((p) => p.reviewCount),
    clinical: citedBy((p) => p.clinicalCiteCount ?? 0),
    trial: citedBy((p) => p.trialCount ?? 0),
    patent: citedBy((p) => p.patentFamilyCount),
  };

  // The lists the other counts open; each paper sits once in `articles`.
  const hIndex = scholar.hIndex ?? hIndexOf(input.all.map((p) => p.citedByCount ?? 0));
  const h5Index = h5IndexOf(input.all, now);
  const hCore = coreOf(input.all, hIndex);
  const h5Core = coreOf(lastFiveYears(input.all, now), h5Index);
  const articleMap: Record<string, BibliometricsListPaper> = {};
  for (const p of [...newestFirst, ...hCore, ...h5Core]) {
    articleMap[p.pmid] ??= { ...paperRef(p), nihCitations: p.citedByCount };
  }
  const pmids = (pubs: readonly BibliometricsPubRow[]) => pubs.map((p) => p.pmid);
  // Report 27's reach groups, every type ticked, off the per-paper rollups.
  const groupOf = (p: BibliometricsPubRow) => rules.groupOf(reachCountsOf(p), rules.order);
  const inGroup = (g: ReachGroup) => newestFirst.filter((p) => groupOf(p) === g);
  const grouped = { reach: inGroup("reach"), reviews: inGroup("reviews"), none: inGroup("none") };
  const reach = reachOf(rules, articles, grouped);
  const lists: Record<ListKey, string[]> = {
    all: pmids(newestFirst),
    lead: pmids(newestFirst.filter((p) => positionOf(p) !== "co")),
    first: pmids(newestFirst.filter((p) => positionOf(p) === "first")),
    senior: pmids(newestFirst.filter((p) => positionOf(p) === "senior")),
    co: pmids(newestFirst.filter((p) => positionOf(p) === "co")),
    rated: pmids(newestFirst.filter((p) => p.nihPercentile !== null)),
    topDecile: pmids(newestFirst.filter((p) => p.nihPercentile !== null && p.nihPercentile >= TOP_DECILE)),
    hCore: pmids(hCore),
    h5Core: pmids(h5Core),
    reach: pmids(grouped.reach),
    reviewsOnly: pmids(grouped.reviews),
    notCited: pmids(grouped.none),
  };

  const matching = rankPapers(articles);
  // Furthest reach (report 27's order, `reachRank`), then citing documents in
  // all, then NIH percentile: every article in scope is ranked.
  const furthest = [...articles]
    .map((p) => ({ p, c: reachCountsOf(p) }))
    .sort(
      (a, b) =>
        rules.rank(a.c, rules.order) - rules.rank(b.c, rules.order) ||
        rules.total(b.c, rules.order) - rules.total(a.c, rules.order) ||
        (b.p.nihPercentile ?? -1) - (a.p.nihPercentile ?? -1) ||
        a.p.pmid.localeCompare(b.p.pmid),
    )
    .map((x) => x.p);
  const surname = (scholar.name.split(",")[0] ?? "").trim().split(/\s+/).pop()?.toLowerCase() ?? "";

  return {
    scholar: { cwid: scholar.cwid, name: scholar.name },
    asOf,
    filters,
    yearRange,
    summary: summarySentences({
      total: articles.length,
      span: spanOf(filters, years, thisYear),
      leadOnly: filters.authorship === "lead",
      lead: byPosition.first + byPosition.senior,
      rated: rated.length,
      topDecile: topDecileArticles,
      topDecilePct,
      reach,
    }),
    metrics: {
      // ReCiter's figure when Scholars has one (faculty); the same sum otherwise.
      hIndex,
      h5Index,
      ratedArticles: rated.length,
      unratedArticles: articles.length - rated.length,
      topDecileArticles,
      topDecilePct,
    },
    output: {
      first: byPosition.first,
      senior: byPosition.senior,
      coAuthor: byPosition.co,
      total: articles.length,
      byYear,
    },
    papers: {
      rows: matching.slice(0, BIBLIOMETRICS_TOP_PAPERS).map((p) => toPaper(p, surname, rules)),
      reach: furthest.slice(0, BIBLIOMETRICS_TOP_PAPERS).map((p) => toPaper(p, surname, rules)),
      matching: matching.length,
    },
    reach,
    stages: input.stagesEnabled ? stagesOf(matching) : null,
    policy,
    research: {
      clinical: { papers: cited.clinical.length, documents: 0 },
      trial: { papers: cited.trial.length, documents: 0 },
    },
    cited,
    articles: articleMap,
    lists,
    patents: {
      papers: patentPapers,
      inventions: 0,
      list: [],
      dataEnd: null,
      reportHref: null,
    },
    definitions: [
      ...DEFINITIONS.slice(0, -1),
      ...typeDefinitions(reach),
      ...(input.stagesEnabled ? [STAGE_DEFINITION] : []),
      DEFINITIONS.at(-1)!,
    ],
  };
}

/** Downstream reach over the articles in scope: report 27's headline, legend,
 *  strip and type order. */
function reachOf(
  rules: ReachRules,
  articles: readonly BibliometricsPubRow[],
  grouped: Record<ReachGroup, readonly BibliometricsPubRow[]>,
): BibliometricsReach {
  const types = rules.order;
  const groups = { reach: grouped.reach.length, reviews: grouped.reviews.length, none: grouped.none.length };
  const years = [...new Set(articles.flatMap((p) => (p.year === null ? [] : [p.year])))].sort((a, b) => a - b);
  const of = (g: ReachGroup, year: number) => grouped[g].filter((p) => p.year === year).length;
  const each = <T>(f: (g: ReachGroup) => T) => ({ reach: f("reach"), reviews: f("reviews"), none: f("none") });
  return {
    phrase: rules.phrase(types),
    share: rules.share(groups.reach, articles.length),
    scope: articles.length,
    groups,
    groupShort: each((g) => rules.groupShort(g, types)),
    groupLabel: each((g) => rules.groupLabel(g, types)),
    byYear: years.slice(-rules.stripYears).map((year) => {
      const scope = articles.filter((p) => p.year === year).length;
      return { year, scope, reach: of("reach", year), reviews: of("reviews", year), share: rules.share(of("reach", year), scope) };
    }),
    types: types.map((type) => ({ type, noun: rules.noun[type], definition: rules.definition[type] })),
  };
}

/** "39% of 120 articles were cited by guidelines and policy, registered
 *  trials, patents or clinical studies; 12 more by reviews only; 61 not cited downstream." */
export function reachHeadline(r: Pick<BibliometricsReport, "reach">): string {
  const { share, scope, groups, phrase } = r.reach;
  return (
    `${share} of ${count(scope, "article")} ${scope === 1 ? "was" : "were"} cited by ${phrase}; ` +
    `${groups.reviews.toLocaleString("en-US")} more by reviews only; ` +
    `${groups.none.toLocaleString("en-US")} not cited downstream.`
  );
}

/** One row of the Downstream reach table, the tab's and the downloads'. */
export type ReachTableRow =
  | {
      key: ImpactKey;
      /** The type it counts, for its definition; null on a sub-row. */
      type: ReachType | null;
      label: string;
      /** "excluding the article's own authors", "patent data through …". */
      note: string | null;
      /** A guidelines-or-policy subtype: indented and muted. */
      sub: boolean;
      papers: number;
      documents: number;
      /** What the Citing documents count lists; null for patents (inventions). */
      level: CitingLevel | null;
    }
  | { separator: string };

export const REACH_SEPARATOR = "Also cited by \u00b7 not counted in the share above";
export const OWN_AUTHORS_NOTE = "excluding the article\u2019s own authors";

/** The Downstream reach table in report 27's type order: Guidelines or policy
 *  (distinct articles and documents across its three levels) and its three
 *  levels, trials, patents, clinical studies, then systematic reviews below
 *  the separator. */
export function reachTableRows(r: Pick<BibliometricsReport, "policy" | "research" | "patents" | "cited" | "reach">): ReachTableRow[] {
  const level = (k: PolicyCitingDoc["level"]) => r.policy.find((l) => l.level === k)!;
  const sub = (k: "guideline" | "consensus" | "authority"): ReachTableRow => ({
    key: k,
    type: null,
    label: level(k).label,
    note: null,
    sub: true,
    papers: level(k).papers,
    documents: level(k).documents,
    level: k,
  });
  const rows: Record<ReachType, ReachTableRow[]> = {
    policy: [
      {
        key: "policy",
        type: "policy",
        label: reachTypeLabel(r.reach, "policy"),
        note: null,
        sub: false,
        papers: r.cited.policy.length,
        // A citing document has one level, so the three levels' distinct documents add up.
        documents: (["authority", "guideline", "consensus"] as const).reduce((n, k) => n + level(k).documents, 0),
        level: "policy",
      },
      sub("guideline"),
      sub("consensus"),
      sub("authority"),
    ],
    trial: [
      { key: "trial", type: "trial", label: reachTypeLabel(r.reach, "trial"), note: OWN_AUTHORS_NOTE, sub: false, ...r.research.trial, level: "trial" },
    ],
    clinical: [
      { key: "clinical", type: "clinical", label: reachTypeLabel(r.reach, "clinical"), note: OWN_AUTHORS_NOTE, sub: false, ...r.research.clinical, level: "clinical" },
    ],
    patent: [
      {
        key: "patent",
        type: "patent",
        label: reachTypeLabel(r.reach, "patent"),
        note: r.patents.dataEnd ? `patent data through ${r.patents.dataEnd}` : null,
        sub: false,
        papers: r.patents.papers,
        documents: r.patents.inventions,
        level: null,
      },
    ],
    review: [
      { separator: REACH_SEPARATOR },
      {
        key: "review",
        type: "review",
        label: reachTypeLabel(r.reach, "review"),
        note: null,
        sub: false,
        papers: level("review").papers,
        documents: level("review").documents,
        level: "review",
      },
    ],
  };
  return r.reach.types.flatMap((t) => rows[t.type]);
}

const paperRef = (p: BibliometricsPubRow): BibliometricsStagePaper => ({
  pmid: p.pmid,
  title: p.title,
  journal: p.journal ? htmlToPlainText(p.journal, Number.POSITIVE_INFINITY) : null,
  year: p.year,
});

const STAGE_DEFINITION = {
  term: "Translational stage",
  text: `Assigned by ReCiterAI from the abstract or summary, for research articles published ${STAGE_FIRST_YEAR} onward. Earlier articles, low-confidence calls and articles outside the T0\u2013T4 spectrum are left unstaged. Shares are among articles with a stage, so the four stages add up to 100%.`,
};

function unstagedReason(p: BibliometricsPubRow): UnstagedReason {
  // Before the years ReCiterAI stages first, whatever an older backfill left.
  if (p.year !== null && p.year < STAGE_FIRST_YEAR) return "before";
  if (p.translationalStageConfidence === "low") return "low";
  if (p.translationalStage === "NA") return "outside";
  return "pending";
}

function stagesOf(pubs: readonly BibliometricsPubRow[]): BibliometricsStages {
  const counts = emptyCounts();
  const unstaged: Record<UnstagedReason, number> = { before: 0, low: 0, outside: 0, pending: 0 };
  const papers = Object.fromEntries(STAGE_BUCKETS.map((k) => [k, []])) as unknown as BibliometricsStages["papers"];
  const newest = [...pubs].sort((a, b) => (b.year ?? 0) - (a.year ?? 0) || b.pmid.localeCompare(a.pmid));
  for (const p of newest) {
    const k = displayStage(p.translationalStage, p.translationalStageConfidence) ?? "none";
    counts[k]++;
    const reason = k === "none" ? unstagedReason(p) : undefined;
    if (reason) unstaged[reason]++;
    papers[k].push({
      pmid: p.pmid,
      title: p.title,
      journal: p.journal ? htmlToPlainText(p.journal, Number.POSITIVE_INFINITY) : null,
      year: p.year,
      ...(reason ? { reason } : {}),
    });
  }
  return { counts, shares: stagedShares(counts), papers, unstaged, portfolioHref: null };
}

/** Below this share of articles with a stage (among those published in the
 *  years ReCiterAI stages), the stage breakdown starts folded: the shares
 *  would claim more than the coverage supports. */
export const STAGE_FOLD_BELOW_PCT = 25;

/** The coverage line's figures: of the articles ReCiterAI could stage (all
 *  but the unstaged ones published before `STAGE_FIRST_YEAR`), how many have
 *  a stage. */
export function stageCoverage(s: BibliometricsStages): { staged: number; eligible: number; pct: number } {
  const staged = TRANSLATIONAL_STAGES.reduce((n, k) => n + s.counts[k], 0);
  const eligible = staged + s.counts.none - s.unstaged.before;
  return { staged, eligible, pct: eligible > 0 ? Math.round((staged / eligible) * 100) : 0 };
}

/** "published before 2020", "low-confidence", … for the coverage line. */
export const UNSTAGED_LABEL: Record<UnstagedReason, string> = {
  before: `published before ${STAGE_FIRST_YEAR}, outside the years ReCiterAI stages`,
  low: "low-confidence",
  outside: "outside the T0\u2013T4 spectrum, which is common for health services and informatics research",
  pending: "not yet staged by ReCiterAI (no usable abstract, or not yet processed)",
};

/** What the stage section counts, under its heading. */
export const STAGES_NOTE =
  "Research articles matching the Authorship and year filters above. Shares are among papers with a stage. Select a count to list its papers.";

/** "Senior", "First", "Co-author" */
export const POSITION_LABEL: Record<BibliometricsPosition, string> = {
  first: "First",
  senior: "Senior",
  co: "Co-author",
};

/** The query string that carries the on-screen filters to the route. */
export function bibliometricsQuery(cwid: string, f: BibliometricsFilters): string {
  const q = new URLSearchParams({ cwid });
  if (f.authorship === "lead") q.set("authorship", "lead");
  if (f.yearFrom !== null) q.set("from", String(f.yearFrom));
  if (f.yearTo !== null) q.set("to", String(f.yearTo));
  return q.toString();
}

// ── wording both renderings share ───────────────────────────────────────────

export const NO_SUMMARY_NOTE =
  `A written summary needs at least ${BIBLIOMETRICS_MIN_RATED_ARTICLES} research articles with an NIH percentile. ` +
  "The figures below are complete.";

export const TOP_DECILE_LABEL = "of rated articles in the top 10% by NIH percentile";

/** Null when every research article is rated. */
export function unratedNote(r: BibliometricsReport): string | null {
  const n = r.metrics.unratedArticles;
  if (n === 0) return null;
  return `${count(n, "article has", "articles have")} no NIH percentile, usually because ${
    n === 1 ? "it is" : "they are"
  } too recent, and ${n === 1 ? "is" : "are"} not counted in the NIH top 10% figure.`;
}

export function papersNote(r: BibliometricsReport): string {
  return (
    "Ranked by NIH percentile, then author position, citation ratio and citation count. " +
    `Showing ${r.papers.rows.length} of ${r.papers.matching.toLocaleString("en-US")}.`
  );
}

/** "First or senior author only · published 2015 to 2024", or null with no filter set. */
export function filtersNote(f: BibliometricsFilters): string | null {
  const parts = [
    f.authorship === "lead" ? "First or senior author only" : null,
    f.yearFrom !== null && f.yearTo !== null
      ? `published ${f.yearFrom} to ${f.yearTo}`
      : f.yearFrom !== null
        ? `published ${f.yearFrom} or later`
        : f.yearTo !== null
          ? `published ${f.yearTo} or earlier`
          : null,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : null;
}

/** "12 papers cited by 30 patented inventions"; null when no patent cites the work. */
export function patentsLine(p: BibliometricsPatents): string | null {
  // A stale rollup with no live links would read "cited by 0": say nothing.
  if (p.papers === 0 || p.inventions === 0) return null;
  return `${count(p.papers, "paper")} cited by ${count(p.inventions, "patented invention")}`;
}

/** The limit of the patent data, on the tab and in the download. */
export const OWN_PATENTS_NOTE =
  "Patents on which the scholar is an inventor are not separated out.";

/** The Excel download of every patent citing the scholar's work. */
export const PATENTS_DOWNLOAD_PATH = "/api/edit/bibliometrics/patents";
export const PATENTS_DOWNLOAD_LABEL = "Download patents citing any of the publications (Excel)";

/** Help text behind the tab's info marks, beside each metric's label. */
export const METRIC_HELP = {
  hIndex:
    "The largest h such that h of the scholar's publications each have at least h citations, on NIH iCite counts, across all publications. Does not follow the filters.",
  h5Index:
    "The h-index of the publications added to PubMed in the last five years, on NIH iCite counts. Does not follow the filters.",
  topDecile:
    "Rated research articles at or above the 90th NIH percentile for their field and year. By definition 10% of NIH-funded papers are, so 10% is the baseline.",
  percentile:
    "NIH iCite percentile among NIH-funded papers of the same field and year. Marked early for papers from this year and last: they rest on few citations and can still move.",
  citationRatio:
    "NIH iCite relative citation ratio: citations per year against NIH-funded papers in the same field. 1.0 matches the median NIH-funded paper.",
  citedBy: "Scopus citation count, the one the public profile shows. The h-index uses NIH iCite counts instead.",
} as const;

/** True for a paper from this year or last: its percentile is an early figure. */
export function isEarlyPercentile(p: Pick<BibliometricsPaper, "year" | "nihPercentile">, asOf: string): boolean {
  return p.nihPercentile !== null && p.year !== null && p.year >= Number(asOf.slice(0, 4)) - 1;
}

/** "98.4", or the label for a paper iCite has not rated. */
export function percentileText(p: Pick<BibliometricsPaper, "nihPercentile">): string {
  return p.nihPercentile === null ? "Not yet rated" : p.nihPercentile.toFixed(1);
}
