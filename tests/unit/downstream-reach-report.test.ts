/** Report 27 (Downstream reach): the param parser and its defaults, the flag
 *  gate (index, page, download; no query with the flag off), where the counts
 *  come from (rollups by default, the links only when asked), the scope
 *  narrowing for a unit administrator in every query and through the download
 *  route, and THE RULE: for every tile, tab and column, the count equals the
 *  number of rows its link lists.
 *
 *  The rule is tested against an in-memory dataset. `$queryRaw` is answered by
 *  a small model of the tables (`answer`), which reads the params the loader
 *  was called with and returns what the database would; the loaders, the Node
 *  folding and the link builders (`reachLinks`) are the real ones. The SQL
 *  text itself is asserted separately; nothing here runs it.
 *
 *  Fixture people, units, papers, trials, guidelines and patents are invented. */
import ExcelJS from "exceljs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The "Everyone" gate (lib/edit/report-audience.ts) has its own test; here it is a stand-in:
// A site-wide role, or any unit the file's own `loadManageableUnits` mock returns.
type GateSession = { cwid: string; isSuperuser?: boolean; isCommsSteward?: boolean; isDeveloper?: boolean };
vi.mock("@/lib/edit/report-audience", () => ({
  canRunEveryoneReports: async (s: GateSession) => {
    if (s.isSuperuser || s.isCommsSteward || s.isDeveloper) return true;
    const { loadManageableUnits } = await import("@/lib/edit/manageable-units");
    const { db } = await import("@/lib/db");
    const mine = (await loadManageableUnits(s.cwid, db?.read as never)) as unknown as Record<string, unknown> | undefined;
    return Object.values(mine ?? {}).some((v) => Array.isArray(v) && v.length > 0);
  },
  EVERYONE_AUDIENCE: "Everyone with a console role",
  EVERYONE_RULE: "everyone rule",
}));

const h = vi.hoisted(() => ({
  queryRaw: vi.fn(),
  topics: vi.fn(),
  suppressions: vi.fn(),
  hiddenAuthors: vi.fn(),
  manageable: vi.fn(),
  session: vi.fn(),
}));
vi.mock("@/lib/db", () => ({
  db: {
    read: {
      $queryRaw: h.queryRaw,
      topic: { findMany: h.topics },
      suppression: { findMany: h.suppressions },
      publicationAuthor: { findMany: h.hiddenAuthors },
    },
    write: {},
  },
}));
vi.mock("@/lib/edit/manageable-units", () => ({ loadManageableUnits: h.manageable }));
vi.mock("@/lib/auth/effective-identity", () => ({ getEffectiveEditSession: h.session }));
vi.mock("@/lib/api/data-quality", () => ({
  loadDataQualityFacets: vi.fn(async () => ({ roleCategories: [], departments: [], centers: [], institutions: [] })),
}));

import { GET as PAPER_DOCS } from "@/app/api/edit/reports/downstream-reach/paper-docs/route";
import { GET as PAPERS } from "@/app/api/edit/reports/downstream-reach/papers/route";
import { GET as PERSON_PAPERS } from "@/app/api/edit/reports/downstream-reach/person-papers/route";
import { GET } from "@/app/api/edit/reports/downstream-reach/route";
import { SCHOLAR_EXPORT_CAP } from "@/lib/api/export-scholars";
import {
  buildReachWorkbook,
  canViewDownstreamReachReport,
  loadPeopleOutsideTypes,
  DEFAULT_STAGES,
  describeReachCriteria,
  isDownstreamReachReportEnabled,
  isReachDefault,
  listedFor,
  loadModalHidden,
  loadReach,
  loadReachAreas,
  loadReachCounts,
  loadReachDocs,
  loadReachDocTypeCounts,
  loadReachPeople,
  reachPersonShare,
  REACH_PEOPLE_SORT_ORDER,
  REACH_PAGE_SIZE,
  sortReachPeople,
  loadScopePage,
  loadScopeTotal,
  MAX_DOC_FILTERS,
  MIN_REACH_PAPERS,
  REACH_PEOPLE_SORT_LABEL,
  REACH_STRIP_YEARS,
  papersByType,
  parseReachParams,
  peoplePositions,
  REACH_LEVELS,
  REACH_REVIEW_RULE,
  REACH_SOURCES,
  REACH_GROUP_RULE,
  REACH_SORT_LABEL,
  REACH_SORT_ORDER,
  REACH_TYPE_NOUN,
  REACH_TYPE_LABEL,
  REACH_TYPES,
  STAGE_KEYS,
  reachChips,
  reachLinks,
  reachPubSql,
  reachInstSql,
  reachLanding,
  reachPos,
  reachQueryString,
  reachTypeOfLevel,
  resolveReachParams,
  sortReachPublications,
  hasReachBaseline,
  loadPubAreas,
  reachWindowCutoff,
  reachYoungParams,
  loadReachBaseline,
  reachBaselineParams,
  reachBaselineLabel,
  REACH_GROUPS,
  REACH_PAPER_DOCS_LIMIT,
  REACH_PERSON_PAPERS_LIMIT,
  REACH_TYPE_ORDER,
  reachAuthorList,
  reachAuthorName,
  reachBeyondTypes,
  reachGroupOf,
  hasReachSplit,
  REACH_SUBS,
  reachPhrase,
  reachRank,
  reachSubLabel,
  reachSubOf,
  stageKeyOf,
  tickedTypes,
  usesRollups,
  withReachDocDetails,
  withReachPublicationDetails,
  type ReachCounts,
  type ReachData,
  type ReachParams,
  type ReachPersonRow,
  type ReachPubRow,
  type ReachType,
  type ReachView,
  reachGroupLabel,
  reachGroupShort,
  reachTypeCount,
  REACH_TYPE_CITED,
  REACH_DEFINITION,
  REACH_COUNTING_RULE,
  REACH_PEOPLE_RULE,
  REACH_OWN_WORK_RULE,
  docIdForms,
  docIdPrefixes,
} from "@/lib/edit/downstream-reach-report";
import { BIBLIOMETRICS_REACH_RULES } from "@/lib/edit/bibliometrics-reach-rules";
import {
  loadPortfolioReachTile,
  loadScholarReach,
  portfolioReachParams,
  REACH_REPORT_PATH,
  SCHOLAR_REACH_NOTE,
  scholarReachParams,
} from "@/lib/edit/downstream-reach-entry";
import { POLICY_LEVELS } from "@/lib/citations/policy-rollup";
import { TOPIC_ACTIVITY_SCORE_FLOOR } from "@/lib/api/topic-activity";
import { PATENT_SOURCES } from "@/lib/edit/patent-citations-report";
import { POLICY_CITATIONS_ACCESS_RULE, policyScopeSql } from "@/lib/edit/policy-citations-report";
import { REPORT_META_DEFAULTS } from "@/lib/edit/report-meta";
import { REPORTS, reportLandingHref } from "@/components/edit/reports/report-registry";
import { parsePortfolioParams } from "@/lib/edit/translational-portfolio-report";
import { Prisma } from "@/lib/generated/prisma/client";

const parse = (qs = "") => parseReachParams(new URLSearchParams(qs));
const SUPER = { cwid: "sup0001", isSuperuser: true, isCommsSteward: false };
const ADMIN = { cwid: "adm0001", isSuperuser: false, isCommsSteward: false };
const units = (over: Record<string, { code: string }[]> = {}) => ({
  departments: [],
  divisions: [],
  centers: [],
  cores: [],
  institutions: [],
  total: 0,
  ...over,
});

// ---------------------------------------------------------------------------
// The in-memory dataset
// ---------------------------------------------------------------------------

/** `org`: the primary affiliation (`primary_org_code`). */
/** `role` is the person type (`role_category`); full-time faculty when absent. */
type Scholar = { cwid: string; name: string; dept: string; org?: string; role?: string; active: boolean };
type Doc = { id: number; level: string; dedupKey: string; year: number | null; title: string; application?: boolean };
type Pub = {
  pmid: string;
  year: number;
  stage: string | null;
  confidence: string | null;
  area?: string;
  authors: { cwid: string; position: "first" | "last" | "middle"; confirmed?: boolean }[];
  links: { doc: number; own?: boolean }[];
};

const SCHOLARS: Scholar[] = [
  { cwid: "aaa1001", name: "Ada Example", dept: "N1", active: true },
  { cwid: "bbb1002", name: "Ben Sample", dept: "N2", org: "INST2", active: true },
  { cwid: "ccc1003", name: "Cy Former", dept: "N1", active: false },
  { cwid: "ddd1004", name: "Di Placeholder", dept: "N2", active: true },
  // A postdoc: outside the report's full-time faculty default.
  { cwid: "eee1005", name: "Eve Postdoc", dept: "N2", role: "postdoc", active: true },
];
const DOCS: Doc[] = [
  { id: 1, level: "clinical", dedupKey: "trial of an example 2022", year: 2022, title: "A trial of an example" },
  { id: 2, level: "clinical", dedupKey: "follow up of an example 2023", year: 2023, title: "A follow-up of an example" },
  { id: 3, level: "trial", dedupKey: "nct90000001", year: 2023, title: "Example registered study" },
  // One guideline printed in two journals: two rows, one `dedup_key`.
  { id: 4, level: "guideline", dedupKey: "example guideline 2024", year: 2024, title: "Example guideline" },
  { id: 5, level: "guideline", dedupKey: "example guideline 2024", year: 2024, title: "Example guideline" },
  { id: 6, level: "review", dedupKey: "example review 2023", year: 2023, title: "Example systematic review" },
  // One invention: a grant and its published application.
  { id: 7, level: "patent", dedupKey: "fam-1", year: 2024, title: "Example method" },
  { id: 8, level: "patent", dedupKey: "fam-1", year: 2022, title: "Example method", application: true },
  { id: 9, level: "patent", dedupKey: "fam-2", year: 2025, title: "Example composition" },
  { id: 10, level: "clinical", dedupKey: "third example 2024", year: 2024, title: "A third example" },
];
const PUBS: Pub[] = [
  // Clinical twice (one the authors' own), a trial, one invention in two documents.
  { pmid: "101", year: 2021, stage: "T0", confidence: "high", area: "area_a", authors: [{ cwid: "aaa1001", position: "first" }], links: [{ doc: 1 }, { doc: 2, own: true }, { doc: 3 }, { doc: 7 }, { doc: 8 }] },
  // A guideline in two journals and a review; a second author in another department.
  { pmid: "102", year: 2022, stage: "T1", confidence: "medium", authors: [{ cwid: "aaa1001", position: "last" }, { cwid: "bbb1002", position: "middle" }], links: [{ doc: 1 }, { doc: 4 }, { doc: 5 }, { doc: 6 }] },
  // Cited only by the authors' own article.
  { pmid: "103", year: 2022, stage: "T0", confidence: null, authors: [{ cwid: "aaa1001", position: "first" }], links: [{ doc: 2, own: true }] },
  // The authors' own trial, and a patent.
  { pmid: "104", year: 2023, stage: "T1", confidence: "high", area: "area_a", authors: [{ cwid: "aaa1001", position: "first" }], links: [{ doc: 3, own: true }, { doc: 9 }] },
  // A low-confidence stage: No stage.
  { pmid: "105", year: 2021, stage: "T0", confidence: "low", authors: [{ cwid: "aaa1001", position: "first" }], links: [{ doc: 1 }] },
  // A later stage, another department.
  { pmid: "106", year: 2023, stage: "T2", confidence: "high", authors: [{ cwid: "bbb1002", position: "first" }], links: [{ doc: 4 }, { doc: 10 }] },
  // Before the default years.
  { pmid: "107", year: 2019, stage: "T0", confidence: "high", authors: [{ cwid: "aaa1001", position: "first" }], links: [{ doc: 1 }] },
  // In scope, cited by nothing.
  { pmid: "108", year: 2022, stage: "T0", confidence: "high", authors: [{ cwid: "aaa1001", position: "first" }], links: [] },
  // A middle authorship only: in scope, never in the People view.
  { pmid: "109", year: 2022, stage: "T1", confidence: "high", authors: [{ cwid: "aaa1001", position: "middle" }], links: [{ doc: 1 }] },
  // Its only author is no longer active: out of scope.
  { pmid: "110", year: 2022, stage: "T0", confidence: "high", authors: [{ cwid: "ccc1003", position: "first" }], links: [{ doc: 1 }] },
  { pmid: "111", year: 2022, stage: "T1", confidence: "high", authors: [{ cwid: "aaa1001", position: "last" }], links: [{ doc: 6 }, { doc: 9 }] },
  // An unconfirmed authorship: out of scope.
  { pmid: "112", year: 2022, stage: "T0", confidence: "high", authors: [{ cwid: "ddd1004", position: "first", confirmed: false }], links: [{ doc: 1 }] },
  // Three first-author papers for a second person, two of them cited.
  { pmid: "113", year: 2022, stage: "T0", confidence: "high", authors: [{ cwid: "bbb1002", position: "first" }], links: [{ doc: 10 }] },
  { pmid: "114", year: 2024, stage: "T1", confidence: "high", authors: [{ cwid: "bbb1002", position: "last" }], links: [{ doc: 10 }, { doc: 3 }] },
  // A postdoc's paper: in the default stages and years, out of the default person type.
  { pmid: "115", year: 2025, stage: "T1", confidence: "high", authors: [{ cwid: "eee1005", position: "first" }], links: [{ doc: 10 }] },
];

const fx = { scholars: SCHOLARS, docs: DOCS, pubs: PUBS };
const doc = (id: number) => fx.docs.find((d) => d.id === id)!;
const unitKey = (d: Doc) => `${d.level}|${d.level === "clinical" ? d.id : d.dedupKey}`;
const repOf = (d: Doc) => `${d.application ? 1 : 0}${String(d.year ?? 9999).padStart(4, "0")}${String(d.id).padStart(10, "0")}`;

/** The params of the loader call being answered. */
let cur: ReachParams = parse();

/** Own work is a flagged link to a clinical article or a trial, as the rollups have it: a flag on a
 *  link at any other level (a clinical article since retyped as a guideline keeps its flag) is not. */
const isOwn = (l: Pub["links"][number]) => l.own === true && ["clinical", "trial"].includes(doc(l.doc).level);
const counted = (pub: Pub, p: ReachParams) =>
  pub.links.filter(
    (l) =>
      (p.includeOwn || !isOwn(l)) &&
      // The citation window: dated no later than the paper's year plus the window.
      (p.window === null || (doc(l.doc).year !== null && doc(l.doc).year! <= pub.year + p.window)),
  );
function countsOf(pub: Pub, p: ReachParams): ReachCounts {
  const keys = (t: ReachType) =>
    new Set(counted(pub, p).map((l) => doc(l.doc)).filter((d) => (REACH_LEVELS[t] as readonly string[]).includes(d.level)).map(unitKey)).size;
  return Object.fromEntries(REACH_TYPES.map((t) => [t, keys(t)])) as ReachCounts;
}
const inUnits = (s: Scholar, values: readonly string[]) => values.some((v) => v === `dept:${s.dept}`);
function matchingAuthors(pub: Pub, p: ReachParams, positions = p.positions, people = p.people) {
  return pub.authors.filter((a) => {
    const s = fx.scholars.find((x) => x.cwid === a.cwid);
    if (!s || !s.active || a.confirmed === false) return false;
    if (p.units.length > 0 && !inUnits(s, p.units)) return false;
    if (p.insts.length > 0 && !p.insts.includes(s.org ?? "INST1")) return false;
    if (p.types.length > 0 && !p.types.includes(s.role ?? "full_time_faculty")) return false;
    if (people.length > 0 && !people.includes(a.cwid)) return false;
    return positions.length === 0 || positions.includes(a.position);
  });
}
function pubLevel(pub: Pub, p: ReachParams): boolean {
  if (p.from !== null && pub.year < p.from) return false;
  if (p.to !== null && pub.year > p.to) return false;
  const cutoff = reachWindowCutoff(p);
  if (cutoff !== null && pub.year > cutoff) return false;
  if (p.stages.length > 0 && !p.stages.includes(stageKeyOf(pub.stage, pub.confidence))) return false;
  if (p.areas.length > 0 && !(pub.area && p.areas.includes(pub.area))) return false;
  if (p.pmid && pub.pmid !== p.pmid) return false;
  if (p.docs.length > 0) {
    if (!p.docRefs || p.docRefs.length !== p.docs.length) return false;
    for (const ref of p.docRefs) {
      const key = `${ref.level}|${ref.level === "clinical" ? ref.id : ref.dedupKey}`;
      if (!counted(pub, p).some((l) => unitKey(doc(l.doc)) === key)) return false;
    }
  }
  return true;
}
const inScope = (p: ReachParams, positions = p.positions) =>
  fx.pubs.filter((pub) => pubLevel(pub, p) && matchingAuthors(pub, p, positions).length > 0);
const citedBy = (c: ReachCounts, types: readonly ReachType[]) => types.some((t) => c[t] > 0);
const countCols = (c: ReachCounts) => Object.fromEntries(REACH_TYPES.map((t) => [`n_${t}`, c[t]]));
const zeros = (): ReachCounts => Object.fromEntries(REACH_TYPES.map((t) => [t, 0])) as ReachCounts;

/** The Citing documents search (`docSearchSql`): the text in a record's title, or its id (`x<id>` here) exactly. */
const docHit = (d: Doc, q: string) => d.title.toLowerCase().includes(q.trim().toLowerCase()) || docIdForms(q).includes(`x${d.id}`);

/** The Citing documents listing, as `docGroupsSql` defines it; `hit`: a record of the row matches the search. */
function docGroups(p: ReachParams, q = "") {
  const types = tickedTypes(p);
  const groups = new Map<string, { level: string; unit: string; pmids: Set<string>; rep: string; hit: number }>();
  for (const pub of inScope(p).filter((x) => citedBy(countsOf(x, p), types))) {
    for (const l of counted(pub, p)) {
      const d = doc(l.doc);
      const type = reachTypeOfLevel(d.level);
      if (!type || !types.includes(type)) continue;
      const key = unitKey(d);
      const g = groups.get(key) ?? { level: d.level, unit: key.split("|")[1], pmids: new Set<string>(), rep: repOf(d), hit: 0 };
      groups.set(key, g);
      g.pmids.add(pub.pmid);
      if (q && docHit(d, q)) g.hit = 1;
      if (repOf(d) < g.rep) g.rep = repOf(d);
    }
  }
  const year = (rep: string) => (rep.slice(1, 5) === "9999" ? -1 : Number(rep.slice(1, 5)));
  return [...groups.values()]
    .map((g) => ({ level: g.level, unit: g.unit, papers: g.pmids.size, rep: g.rep, hit: g.hit }))
    .sort((a, b) =>
      p.docSort === "recent"
        ? year(b.rep) - year(a.rep) || b.papers - a.papers || a.rep.localeCompare(b.rep)
        : p.docSort === "oldest"
          ? a.rep.slice(1, 5).localeCompare(b.rep.slice(1, 5)) || b.papers - a.papers || a.rep.localeCompare(b.rep)
          : b.papers - a.papers || year(b.rep) - year(a.rep) || a.rep.localeCompare(b.rep),
    );
}

/** What the database would return for one `$queryRaw`, under `cur`. */
function answer(text: string, values: unknown[]): unknown[] {
  const p = cur;
  const lastTwo = () => values.slice(-2).map(Number) as [number, number];
  // The most notable citing document per paper: the type order, then the newest, then the highest id.
  if (text.includes("ROW_NUMBER() OVER (PARTITION BY l.pmid")) {
    // Under a cited-by filter, the pick is of that type (`loadReachNotable`'s `type`).
    const types = p.cby ? [p.cby] : tickedTypes(p);
    return fx.pubs
      .filter((pub) => values.includes(pub.pmid))
      .flatMap((pub) => {
        const rank = (d: Doc) => REACH_TYPE_ORDER.indexOf(reachTypeOfLevel(d.level)!);
        const [best] = counted(pub, p)
          .map((l) => doc(l.doc))
          .filter((d) => types.includes(reachTypeOfLevel(d.level)!))
          .sort((a, b) => rank(a) - rank(b) || (b.year ?? 0) - (a.year ?? 0) || b.id - a.id);
        if (!best) return [];
        return [{ pmid: pub.pmid, level: best.level, year: best.year, title: best.title, url: `https://example.org/doc/${best.id}`, external_id: best.level === "trial" ? "NCT00000003" : `x${best.id}`, journal: "Journal of Examples", journal_abbrev: null, issuing_body: null, phase: best.level === "trial" ? "PHASE2" : "null", status: best.level === "trial" ? "COMPLETED" : "null", kind: best.application ? "application" : null }];
      });
  }
  if (text.includes("SELECT d.id, d.level, d.dedup_key, d.title FROM citing_document d WHERE d.id IN")) {
    return fx.docs.filter((d) => values.includes(d.id)).map((d) => ({ id: d.id, level: d.level, dedup_key: d.dedupKey, title: d.title }));
  }
  if (text.includes("d.external_id, d.journal")) {
    return fx.docs
      .filter((d) => values.includes(d.id))
      .map((d) => ({ id: d.id, title: d.title, url: `https://example.org/doc/${d.id}`, level: d.level, external_id: `x${d.id}`, journal: "Journal of Examples", journal_abbrev: null, issuing_body: null }));
  }
  // A page's research areas: one row per paper and area at the floor or above.
  if (text.includes("MAX(pt.score) AS score")) {
    return fx.pubs
      .filter((pub) => values.includes(pub.pmid) && pub.area)
      .map((pub) => ({ pmid: pub.pmid, id: pub.area, label: "Example area", score: "0.8000" }));
  }
  // The authors that put each paper in scope: the scope's own authorship test.
  if (text.includes("SELECT pa.pmid AS pmid, pa.cwid AS cwid")) {
    return fx.pubs
      .filter((pub) => values.includes(pub.pmid))
      .flatMap((pub) => matchingAuthors(pub, p).map((a) => ({ pmid: pub.pmid, cwid: a.cwid })));
  }
  if (text.includes("SELECT p.pmid, p.title, p.journal, p.journal_abbrev, p.doi, s.cwid")) {
    return fx.pubs
      .filter((pub) => values.includes(pub.pmid))
      .flatMap((pub) =>
        matchingAuthors(pub, { ...p, units: [], people: [], positions: [] }).map((a) => ({
          pmid: pub.pmid,
          title: `Paper ${pub.pmid}`,
          journal: "Journal of Examples",
          doi: null,
          cwid: a.cwid,
          preferred_name: fx.scholars.find((s) => s.cwid === a.cwid)!.name,
          is_first: a.position === "first",
          is_last: a.position === "last",
        })),
      );
  }
  // Own work counted: the People view's authorships in scope, folded in Node with the counts.
  // Each person's papers in scope, grouped.
  if (text.includes("s.primary_org_code, COUNT(*) AS scope FROM publication p")) {
    const positions = peoplePositions(p)!;
    const scope = new Map<string, number>();
    for (const pub of inScope(p, positions)) for (const a of matchingAuthors(pub, p, positions)) scope.set(a.cwid, (scope.get(a.cwid) ?? 0) + 1);
    return [...scope].map(([cwid, n]) => {
      const s = fx.scholars.find((x) => x.cwid === cwid)!;
      return { cwid, preferred_name: s.name, primary_title: null, primary_department: `Department ${s.dept}`, role_category: null, primary_org_code: null, scope: n };
    });
  }
  // And their authorships of papers with a link at all.
  if (text.includes("SELECT STRAIGHT_JOIN s.cwid AS cwid, p.pmid AS pmid")) {
    const positions = peoplePositions(p)!;
    return inScope(p, positions)
      .filter((pub) => pub.links.length > 0)
      .flatMap((pub) => matchingAuthors(pub, p, positions).map((a) => ({ cwid: a.cwid, pmid: pub.pmid })));
  }
  // The People view off the rollups: every first- or senior-author paper in scope, cited or not.
  if (text.includes("HAVING COUNT(CASE WHEN")) {
    const positions = peoplePositions(p)!;
    const types = tickedTypes(p);
    const rows = new Map<string, ReachCounts & { papers: number; scope: number; beyond: number }>();
    for (const pub of inScope(p, positions)) {
      const c = countsOf(pub, p);
      for (const a of matchingAuthors(pub, p, positions)) {
        const r = rows.get(a.cwid) ?? { papers: 0, scope: 0, beyond: 0, ...zeros() };
        rows.set(a.cwid, r);
        r.scope += 1;
        if (!citedBy(c, types)) continue;
        r.papers += 1;
        if (citedBy(c, reachBeyondTypes(types))) r.beyond += 1;
        for (const t of REACH_TYPES) if (c[t] > 0) r[t] += 1;
      }
    }
    return [...rows]
      .filter(([, r]) => r.papers >= MIN_REACH_PAPERS)
      .map(([cwid, r]) => {
        const s = fx.scholars.find((x) => x.cwid === cwid)!;
        return { cwid, preferred_name: s.name, primary_title: null, primary_department: `Department ${s.dept}`, role_category: null, primary_org_code: null, papers: r.papers, scope: r.scope, n_beyond: r.beyond, ...countCols(r) };
      });
  }
  // A Citing documents page's "Cites" lines. Clinical studies by id: every
  // counted link of the named articles, in scope or not.
  if (text.includes("p.title AS title, p.year AS year FROM citing_document d")) {
    if (text.includes("d.dedup_key IN")) throw new Error("a dedup_key lookup by key has no index");
    return fx.pubs.flatMap((pub) =>
      counted(pub, p).flatMap((l) => {
        const d = doc(l.doc);
        const named = d.level === "clinical" && values.includes(d.id);
        return named ? [{ level: d.level, unit: unitKey(d).split("|")[1], pmid: pub.pmid, title: `Paper ${pub.pmid}`, year: pub.year }] : [];
      }),
    );
  }
  // Any other document: off the grouping's path, the counted links of the
  // papers in scope at the named levels and keys.
  if (text.includes("d.dedup_key AS unit, ok.pmid AS pmid, pt.title AS title")) {
    return inScope(p).flatMap((pub) =>
      counted(pub, p).flatMap((l) => {
        const d = doc(l.doc);
        const named = d.level !== "clinical" && values.includes(d.level) && values.includes(d.dedupKey);
        return named ? [{ level: d.level, unit: d.dedupKey, pmid: pub.pmid, title: `Paper ${pub.pmid}`, year: pub.year }] : [];
      }),
    );
  }
  // The listing's per-type counts, on their own (a page with no row to carry them).
  // The search rides in the grouping itself, bound: the text for LIKE, then the ids it may stand for.
  const searched = text.includes("MAX((d.title LIKE ? OR d.external_id IN (");
  const docQ = searched ? p.q : "";
  if (searched && values[0] !== `%${p.q.trim()}%`) throw new Error("the search is not bound as typed");
  if (text.includes("SELECT g.level AS level, COUNT(*) AS n")) {
    if (searched !== text.includes(", SUM(g.hit) AS hits FROM (")) throw new Error("matches are counted only under a search");
    const n = new Map<string, { n: number; hits: number }>();
    for (const g of docGroups(p, docQ)) {
      const c = n.get(g.level) ?? { n: 0, hits: 0 };
      n.set(g.level, { n: c.n + 1, hits: c.hits + g.hit });
    }
    return [...n].map(([level, c]) => ({ level, n: c.n, ...(searched ? { hits: c.hits } : {}) }));
  }
  if (text.includes("SELECT x.level, x.unit, x.papers, x.rep")) {
    const [limit, offset] = lastTwo();
    const ranks = text.match(/x\.trank IN \(([\d,]+)\)/)![1].split(",").map(Number);
    const rank = (level: string) => REACH_TYPE_ORDER.indexOf(reachTypeOfLevel(level)!);
    if (searched !== text.includes("AND x.hit = 1")) throw new Error("the listing is cut to the matches only under a search");
    const all = docGroups(p, docQ);
    const byType = {
      ...Object.fromEntries(REACH_TYPES.map((t) => [`docs_${t}`, all.filter((g) => reachTypeOfLevel(g.level) === t).length])),
      ...(searched ? Object.fromEntries(REACH_TYPES.map((t) => [`hits_${t}`, all.filter((g) => g.hit === 1 && reachTypeOfLevel(g.level) === t).length])) : {}),
    };
    const listed = all.filter((g) => ranks.includes(rank(g.level)) && (!searched || g.hit === 1));
    // Grouped: by the type order first (a stable sort keeps the chosen order within each type).
    if (text.includes("ORDER BY x.trank,")) listed.sort((a, b) => rank(a.level) - rank(b.level));
    return listed.slice(offset, offset + limit).map((g) => ({ ...g, ...byType }));
  }
  if (text.includes("GROUP BY p.year")) {
    const years = new Map<number, number>();
    for (const pub of inScope(p)) years.set(pub.year, (years.get(pub.year) ?? 0) + 1);
    return [...years].map(([y, n]) => ({ y, n }));
  }
  if (text.includes("COUNT(DISTINCT p.pmid) AS n")) return [{ n: inScope(p).length }];
  if (text.includes("ORDER BY year DESC, p.pmid DESC")) {
    const [limit, offset] = lastTwo();
    // `notCitedSql`: only the papers no ticked type cites.
    const uncited = text.includes("AND NOT (p.") || text.includes("AND NOT EXISTS (SELECT 1 FROM publication_citing_document");
    return inScope(p)
      .filter((pub) => !uncited || !citedBy(countsOf(pub, p), tickedTypes(p)))
      .sort((a, b) => b.year - a.year || b.pmid.localeCompare(a.pmid))
      .slice(offset, offset + limit)
      .map((pub) => ({ pmid: pub.pmid, year: pub.year, stage: pub.stage, confidence: pub.confidence }));
  }
  if (text.includes("MAX(p.translational_stage) AS stage")) {
    return inScope(p)
      .map((pub) => ({ pub, c: countsOf(pub, p) }))
      .filter(({ c }) => citedBy(c, REACH_TYPES))
      .map(({ pub, c }) => ({ pmid: pub.pmid, year: pub.year, stage: pub.stage, confidence: pub.confidence, ...countCols(c) }));
  }
  if (text.includes("p.title LIKE")) return inScope(p).filter((pub) => pub.pmid === p.q).map((pub) => ({ pmid: pub.pmid }));
  throw new Error(`unmodelled query: ${text.slice(0, 160)}`);
}

/** Every `$queryRaw` tagged-template call so far, re-composed: one-spaced text plus bound values. */
const calls = () =>
  h.queryRaw.mock.calls.map((c) => {
    const [strings, ...values] = c as [TemplateStringsArray, ...unknown[]];
    const sql = Prisma.sql(strings, ...values);
    return { text: sql.sql.replace(/\s+/g, " "), values: sql.values };
  });
const flat = (sql: Prisma.Sql) => ({ text: sql.sql.replace(/\s+/g, " "), values: sql.values });
/** A query that names a person, an authorship or a publication. */
const readsPeopleOrPapers = (text: string) => /\b(scholar|publication_author|publication) [a-z]+\b/.test(text);

const EVERYTHING = 100_000;
/** Resolve a query string and load one view of it, whole. The viewer plays no
 *  part: the report is open to every unit for anyone who can open it. */
async function open(qs: string, views?: readonly ReachView[]): Promise<{ p: ReachParams; data: ReachData }> {
  // `doc` filters are resolved under the params being resolved.
  cur = parse(qs);
  const p = await resolveReachParams(parse(qs));
  cur = p;
  return { p, data: await loadReach(p, { views: views ?? [p.view], limit: EVERYTHING }) };
}
/** How many rows the list at this query string holds: what a count must equal. */
async function listLength(qs: string): Promise<number> {
  const { p, data } = await open(qs);
  if (p.view === "documents") {
    expect(data.docs).toHaveLength(data.docTotal!);
    return data.docs.length;
  }
  if (p.view === "people") return data.people!.length;
  expect(data.pubs).toHaveLength(data.pubMatched);
  return data.pubs.length;
}

beforeEach(() => {
  cur = parse();
  h.queryRaw.mockReset().mockImplementation(async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const sql = Prisma.sql(strings, ...values);
    return answer(sql.sql.replace(/\s+/g, " "), sql.values);
  });
  h.topics.mockReset().mockResolvedValue([{ id: "area_a", label: "Example area" }]);
  h.suppressions.mockReset().mockResolvedValue([]);
  h.hiddenAuthors.mockReset().mockResolvedValue([]);
  h.manageable.mockReset().mockResolvedValue(units());
  h.session.mockReset();
  vi.stubEnv("DOWNSTREAM_REACH_REPORT", "on");
});
afterEach(() => vi.unstubAllEnvs());

// ---------------------------------------------------------------------------

describe("parseReachParams", () => {
  it("a bare URL: full-time faculty, T0 and T1 papers since 2020, all five citing types, own work left out", () => {
    expect(parse()).toEqual({
      types: ["full_time_faculty"],
      units: [],
      people: [],
      positions: [],
      basis: "cy",
      from: 2020,
      to: null,
      stages: ["T0", "T1"],
      ctypes: [],
      includeOwn: false,
      areas: [],
      insts: [],
      pmid: null,
      docs: [],
      showAll: false,
      view: "publications",
      sort: "reach",
      cby: null,
      grp: null,
      sub: null,
      showReviews: false,
      docSort: "papers",
      peopleSort: "beyond",
      q: "",
      page: 1,
      docRefs: null,
      window: null,
    });
    expect(DEFAULT_STAGES).toEqual(["T0", "T1"]);
    expect(isReachDefault(parse())).toBe(true);
    // View state, and the every-publication listing, are not filters.
    expect(isReachDefault(parse("view=people&sort=year&dsort=recent&psort=name&q=abc&page=3"))).toBe(true);
    expect(isReachDefault(parse("stage=T0&stage=T1&from=2020&basis=cy&show=all"))).toBe(true);
    expect(isReachDefault(parse("stage=T2&from=2020"))).toBe(false);
    expect(isReachDefault(parse("ctype=patent&from=2020"))).toBe(false);
    expect(isReachDefault(parse("own=in&from=2020"))).toBe(false);
  });

  it("the stage and own-work defaults hold on a link that carries only a person", () => {
    const p = parse("person=aaa1001");
    expect(p.stages).toEqual(["T0", "T1"]);
    expect(p.includeOwn).toBe(false);
    expect(p.ctypes).toEqual([]);
    // The years default belongs to a bare URL, as on report 24.
    expect(p.from).toBeNull();
  });

  it("stage: a stage counts by name, No stage is its own value, and `any` (the submitted form) means every stage", () => {
    expect(parse("stage=T2&stage=none&stage=T9").stages).toEqual(["T2", "none"]);
    expect(parse("stage=any").stages).toEqual([]);
    expect(parse("stage=any&stage=T3-4").stages).toEqual(["T3-4"]);
    expect(parse("stage=nope").stages).toEqual(["T0", "T1"]);
  });

  it("every option ticked is no filter: the same URL and no chips as the bare filter (spec E2)", () => {
    const every = (k: string, xs: readonly string[]) => xs.map((x) => `${k}=${x}`).join("&");
    expect(parse(every("stage", STAGE_KEYS)).stages).toEqual([]);
    expect(parse(`stage=any&${every("stage", STAGE_KEYS)}`).stages).toEqual([]);
    expect(parse(every("ctype", REACH_TYPES)).ctypes).toEqual([]);
    expect(parse("ctype=clinical&ctype=trial").ctypes).toEqual(["clinical", "trial"]);
  });

  it("own work: the hidden `in` alone includes it; the ticked box adds `out`, which wins", () => {
    expect(parse("own=in").includeOwn).toBe(true);
    expect(parse("own=in&own=out").includeOwn).toBe(false);
    expect(parse("own=out").includeOwn).toBe(false);
    expect(parse("own=yes").includeOwn).toBe(false);
  });

  it("reads each filter, drops what it does not know, and keeps ranges in order", () => {
    const p = parse(
      "type=full_time_faculty&unit=dept:N1&person=aaa1001&person=bad%20one&pos=last&pos=nope&basis=fy&from=2012&to=2001" +
        "&stage=T0&ctype=patent&ctype=clinical&ctype=reviews&own=in&area=area_a&pmid=101&doc=7&doc=7&doc=abc&doc=0" +
        "&show=all&view=documents&sort=year&dsort=recent&q=%20kinase%20&page=4",
    );
    expect(p).toMatchObject({
      types: ["full_time_faculty"],
      units: ["dept:N1"],
      people: ["aaa1001"],
      positions: ["last"],
      basis: "fy",
      from: 2012,
      to: 2012,
      stages: ["T0"],
      ctypes: ["clinical", "patent"],
      includeOwn: true,
      areas: ["area_a"],
      pmid: "101",
      docs: [7],
      showAll: true,
      view: "documents",
      sort: "year",
      docSort: "recent",
      q: "kinase",
      page: 4,
    });
    expect(parse("area=bad%20area&pmid=12a&view=inventions&sort=ranked&dsort=x&page=-2")).toMatchObject({
      areas: [],
      pmid: null,
      view: "publications",
      sort: "reach",
      docSort: "papers",
      page: 1,
    });
    expect(parse(Array.from({ length: 9 }, (_, i) => `doc=${i + 1}`).join("&")).docs).toHaveLength(MAX_DOC_FILTERS);
  });

  it("never reads a resolved document from the URL (an unresolved one matches nothing), and a stray `scope` is no filter", () => {
    const p = parse("scope=dept:N1&docRefs=1&doc=7");
    expect(p).not.toHaveProperty("scope");
    expect(p.units).toEqual([]);
    expect(p.docRefs).toBeNull();
    expect(flat(reachPubSql(p)).text).toContain("AND 1 = 0");
  });

  it("the query string round-trips, always carries type, basis and stage, and carries page only when asked", () => {
    const qs =
      "type=postdoc&unit=dept%3AN1&person=aaa1001&pos=first&stage=T0&stage=none&ctype=clinical&own=in&area=area_a&basis=cy&from=2015" +
      "&pmid=101&doc=7&doc=3&show=all&view=documents&sort=year&dsort=recent&q=kinase";
    const p = parse(`${qs}&page=3`);
    expect(reachQueryString(p)).toBe(qs);
    expect(reachQueryString(p, { page: 3 })).toBe(`${qs}&page=3`);
    expect(parse(reachQueryString(p, { page: 3 }))).toEqual(p);
    // Never bare: a link built here does not fall back to the bare-URL years.
    expect(reachQueryString(parse())).toBe("type=full_time_faculty&stage=T0&stage=T1&basis=cy&from=2020");
    expect(reachQueryString(parse("stage=any"))).toBe("type=full_time_faculty&stage=any&basis=cy");
    expect(parse(reachQueryString(parse("stage=any"))).stages).toEqual([]);
    // Every person type is said out loud, so it does not read back as the default.
    expect(reachQueryString(parse("type=any&stage=any"))).toBe("type=any&stage=any&basis=cy");
    expect(parse(reachQueryString(parse("type=any&stage=any"))).types).toEqual([]);
  });

  it("person type defaults to full-time faculty; type=any is every type; a URL that names types keeps them", () => {
    // No `type` at all, bare or not: the default.
    expect(parse().types).toEqual(["full_time_faculty"]);
    expect(parse("unit=dept%3AN1&basis=cy").types).toEqual(["full_time_faculty"]);
    expect(parse("person=aaa1001").types).toEqual(["full_time_faculty"]);
    // type=any (older links: the retired All box), alone or with the boxes it ticked.
    expect(parse("type=any").types).toEqual([]);
    expect(parse("type=any&type=postdoc&type=full_time_faculty").types).toEqual([]);
    // Old links that named their types.
    expect(parse("type=postdoc").types).toEqual(["postdoc"]);
    expect(parse("type=postdoc&type=voluntary_faculty").types).toEqual(["postdoc", "voluntary_faculty"]);
    expect(parse("type=full_time_faculty").types).toEqual(["full_time_faculty"]);
    // The rail's empty marker (`TYPE_SENT`): an emptied group (no JS) is every
    // type; beside ticked boxes it is dropped.
    expect(parse("type=&stage=any&basis=cy").types).toEqual([]);
    expect(parse("type=&type=postdoc").types).toEqual(["postdoc"]);
    // The default is the default; every type is not.
    expect(isReachDefault(parse())).toBe(true);
    expect(isReachDefault(parse("type=full_time_faculty&stage=T0&stage=T1&basis=cy&from=2020"))).toBe(true);
    expect(isReachDefault(parse("type=any&stage=T0&stage=T1&basis=cy&from=2020"))).toBe(false);
    expect(isReachDefault(parse("type=postdoc&stage=T0&stage=T1&basis=cy&from=2020"))).toBe(false);
    // The scope narrows by it: the person filter's role-category clause.
    expect(flat(policyScopeSql(parse())).values).toContain("full_time_faculty");
    expect(flat(policyScopeSql(parse("type=any"))).values).not.toContain("full_time_faculty");
  });

  it("the D3 baseline keeps the person type, default or picked", () => {
    expect(reachBaselineParams(parse("area=area_a")).types).toEqual(["full_time_faculty"]);
    expect(reachBaselineParams(parse("area=area_a&type=postdoc")).types).toEqual(["postdoc"]);
    expect(reachBaselineParams(parse("area=area_a&type=any")).types).toEqual([]);
  });

  it("a stage counts only under the display rule; everything else is No stage", () => {
    expect(stageKeyOf("T0", "high")).toBe("T0");
    expect(stageKeyOf("T3-4", null)).toBe("T3-4");
    expect(stageKeyOf("T0", "low")).toBe("none");
    expect(stageKeyOf("NA", "high")).toBe("none");
    expect(stageKeyOf(null, null)).toBe("none");
  });
});

describe("the flag", () => {
  it("is on only at exactly 'on'", () => {
    for (const v of ["", "true", "1", "ON", "off"]) {
      vi.stubEnv("DOWNSTREAM_REACH_REPORT", v);
      expect(isDownstreamReachReportEnabled()).toBe(false);
    }
    vi.stubEnv("DOWNSTREAM_REACH_REPORT", "on");
    expect(isDownstreamReachReportEnabled()).toBe(true);
  });

  it("off: nobody can view it (so no index entry and a 404 page), and nothing is read to find that out", async () => {
    vi.stubEnv("DOWNSTREAM_REACH_REPORT", "off");
    expect(await canViewDownstreamReachReport(SUPER)).toBe(false);
    h.manageable.mockResolvedValue(units({ departments: [{ code: "N1" }] }));
    expect(await canViewDownstreamReachReport(ADMIN)).toBe(false);
    expect(h.manageable).not.toHaveBeenCalled();
    expect(h.queryRaw).not.toHaveBeenCalled();
  });

  it("off: the download route 404s before it looks at the session or runs a query", async () => {
    vi.stubEnv("DOWNSTREAM_REACH_REPORT", "off");
    h.session.mockResolvedValue(SUPER);
    const res = await GET(new Request("https://scholars.example/api/edit/reports/downstream-reach"));
    expect(res.status).toBe(404);
    expect(h.session).not.toHaveBeenCalled();
    expect(h.queryRaw).not.toHaveBeenCalled();
    expect(h.topics).not.toHaveBeenCalled();
  });

  it("on: report 24's access rule, and report 27 is registered with this gate", async () => {
    expect(await canViewDownstreamReachReport(SUPER)).toBe(true);
    expect(await canViewDownstreamReachReport({ ...ADMIN, isCommsSteward: true })).toBe(true);
    expect(await canViewDownstreamReachReport(ADMIN)).toBe(false);
    // A core administrator holds a console role, so the report is theirs too.
    h.manageable.mockResolvedValue(units({ cores: [{ code: "9" }] }));
    expect(await canViewDownstreamReachReport(ADMIN)).toBe(true);
    h.manageable.mockResolvedValue(units({ departments: [{ code: "N1" }] }));
    expect(await canViewDownstreamReachReport(ADMIN)).toBe(true);
    const def = REPORTS["27"];
    expect(def.gate).toBe("admin");
    expect(def.gate === "admin" && def.canView).toBe(canViewDownstreamReachReport);
    expect(def.gate === "admin" && def.accessRule).toBe(POLICY_CITATIONS_ACCESS_RULE);
    expect(REPORT_META_DEFAULTS["27"]).toMatchObject({ slug: "downstream-reach", name: "Downstream reach" });
  });

  it("About this report says what each type is, where it comes from, and the two caveats", () => {
    const about = REPORT_META_DEFAULTS["27"].descriptionHtml!;
    for (const said of [
      "NIH iCite",
      "PubMed",
      "ClinicalTrials.gov",
      "NCBI Bookshelf",
      "Reliance on Science",
      "own work is left out",
      "Nobody reviews the stages by hand",
      "A later stage is not a better one",
    ]) {
      expect(about).toContain(said);
    }
    // Guidelines and policy no longer takes in systematic reviews; they have a line of their own.
    const policyLine = about.match(/<li><strong>Guidelines and policy<\/strong>[^]*?<\/li>/)![0];
    expect(policyLine).not.toMatch(/review/i);
    expect(about).toMatch(/<li><strong>Systematic reviews<\/strong>: PubMed articles typed Systematic Review or Meta-Analysis \(by publication type\), as the policy import classifies them/);
    expect(REACH_REVIEW_RULE).toContain("Systematic reviews are counted on their own");
    const criteria = new Map(describeReachCriteria({ ...parse() }, new Date(0)));
    expect(criteria.get("Citing types")).toBe(REACH_REVIEW_RULE);
    expect(criteria.get("Sources")).toContain("PubMed (systematic reviews)");
  });
});

describe("the patent source", () => {
  it("carries report 25's credit, licence and caveat, on the page, in the Criteria sheet and in About", () => {
    const about = REPORT_META_DEFAULTS["27"].descriptionHtml!;
    for (const said of [
      "Reliance on Science (Marx and Fuegi), CC BY-NC 4.0",
      "USPTO PatentsView",
      "A patent citing a paper does not mean the paper's authors hold the patent.",
    ]) {
      expect(PATENT_SOURCES).toContain(said);
      expect(REACH_SOURCES).toContain(said);
      expect(about).toContain(said);
    }
    const criteria = new Map(describeReachCriteria({ ...parse() }, new Date(0)));
    expect(criteria.get("Sources")).toBe(REACH_SOURCES.replace(/^Sources: /, ""));
  });
});

describe("where the counts come from", () => {
  it("a citation window reads the links, dated within the window, and leaves out papers too young for it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-06-01T12:00:00Z"));
    const { p } = await open("stage=any&win=5");
    vi.useRealTimers();
    expect(usesRollups(p)).toBe(false);
    const counts = calls().find((c) => c.text.includes("AS n_clinical"))!;
    // The paper's year from `ok`, not a lookup per link.
    expect(counts.text).toContain("AND d.year IS NOT NULL AND d.year <= ok.wyear + ?");
    expect(counts.text).toContain("MAX(p.year) AS wyear");
    // Own work is still left out on the links.
    expect(counts.text).toContain("AND NOT ((d.level = 'clinical'");
    expect(counts.text).toContain("p.year <= ?");
    expect(counts.values).toContain(2021);
    expect(counts.values).toContain(5);
    // The fiscal-year basis measures the cutoff and the window from the same year: the Entrez date's FY.
    const fy = flat(reachPubSql({ ...parse("stage=any&win=3&basis=fy") }));
    expect(fy.text).toContain("AND YEAR(DATE_ADD(p.date_added_to_entrez, INTERVAL 6 MONTH)) <= ?");
    // A fiscal year turns over on 1 July, as `INTERVAL 6 MONTH` has it.
    const at = (iso: string) => reachWindowCutoff({ basis: "fy", window: 3 }, new Date(iso));
    expect([at("2026-06-30T23:00:00Z"), at("2026-07-01T00:00:00Z")]).toEqual([2023, 2024]);
    expect(reachWindowCutoff({ basis: "cy", window: 5 }, new Date("2026-07-01T00:00:00Z"))).toBe(2021);
    // Every view carries it.
    expect(parse("win=5&view=people").window).toBe(5);
    expect(reachLinks(p).view("people")).toContain("win=");
  });

  it("the default view reads the rollup columns and never the link table", async () => {
    const { p } = await open("");
    expect(usesRollups(p)).toBe(true);
    const texts = calls().map((c) => c.text);
    // The counts, the scope total and the scope by year (the strip).
    expect(texts).toHaveLength(3);
    for (const text of texts) {
      expect(text).not.toContain("publication_citing_document");
      expect(text).not.toContain("citing_document");
      expect(text).toContain("FROM publication p JOIN publication_author pa ON pa.pmid = p.pmid JOIN scholar s ON s.cwid = pa.cwid");
    }
    const counts = texts.find((t) => t.includes("AS n_clinical"))!;
    expect(counts).toContain("MAX(p.clinical_cite_count) AS n_clinical");
    expect(counts).toContain("MAX(p.trial_count) AS n_trial");
    expect(counts).toContain("MAX((p.authority_count + p.guideline_count + p.consensus_count)) AS n_policy");
    expect(counts).toContain("MAX(p.review_count) AS n_review");
    expect(counts).toContain("MAX(p.patent_family_count) AS n_patent");
    expect(counts).toContain(
      "WHERE (p.clinical_cite_count > 0 OR p.trial_count > 0 OR (p.authority_count + p.guideline_count + p.consensus_count) > 0 OR p.review_count > 0 OR p.patent_family_count > 0)",
    );
    expect(counts).toContain("GROUP BY p.pmid");
  });

  it("the People view reads the rollups too, papers in scope in the same grouped query", async () => {
    await open("view=people");
    const people = calls().filter((c) => c.text.includes("HAVING COUNT(CASE WHEN"));
    // One grouped query for everyone: no query per person.
    expect(people).toHaveLength(1);
    const [q] = people;
    expect(q.text).not.toContain("citing_document");
    expect(q.text).toContain("COUNT(CASE WHEN p.clinical_cite_count > 0 THEN 1 END) AS n_clinical");
    // Every first- or senior-author paper in scope (no "cited" condition in WHERE), counted.
    expect(q.text).toContain("COUNT(*) AS scope,");
    expect(q.text).toMatch(/FROM publication p JOIN publication_author pa ON pa\.pmid = p\.pmid JOIN scholar s ON s\.cwid = pa\.cwid WHERE pa\.is_confirmed = 1/);
    // Cited beyond reviews: the four non-review types.
    expect(q.text).toContain(
      "COUNT(CASE WHEN (p.clinical_cite_count > 0 OR p.trial_count > 0 OR (p.authority_count + p.guideline_count + p.consensus_count) > 0 OR p.patent_family_count > 0) THEN 1 END) AS n_beyond",
    );
    expect(q.text).toContain("(pa.is_first = 1 OR pa.is_last = 1)");
    expect(q.text).toContain("GROUP BY s.cwid, s.preferred_name, s.primary_title, s.primary_department, s.role_category, s.primary_org_code HAVING COUNT(CASE WHEN");
    expect(q.values).toContain(MIN_REACH_PAPERS);
  });

  it("the stage filter is the display rule in SQL, and every stage ticked is no filter", () => {
    const sql = (qs: string) => flat(reachPubSql({ ...parse(qs) }));
    const dflt = sql("");
    expect(dflt.text).toContain(
      "AND ((p.translational_stage IN (?,?) AND (p.translational_stage_confidence IS NULL OR p.translational_stage_confidence <> 'low')))",
    );
    expect(dflt.values).toEqual(expect.arrayContaining(["T0", "T1", 2020]));
    // No stage: not a displayed stage, NULLs included.
    const none = sql("stage=none&stage=T2");
    expect(none.text).toMatch(/OR COALESCE\(p\.translational_stage IN \(\?,\?,\?,\?\) AND \(.*?\), 0\) = 0\)/);
    expect(sql("stage=any").text).not.toContain("translational_stage");
    expect(sql("stage=T0&stage=T1&stage=T2&stage=T3-4&stage=none").text).not.toContain("translational_stage");
  });

  it("research area is report 26's rule: the area score floor on publication_topic", () => {
    const { text, values } = flat(reachPubSql({ ...parse("area=area_a") }));
    expect(text).toContain("pt_a.parent_topic_id IN (?) AND pt_a.score >= ?");
    expect(values).toEqual(expect.arrayContaining(["area_a", 0.3]));
  });

  it("several research areas: a paper in any of them", () => {
    const { text, values } = flat(reachPubSql({ ...parse("area=area_a&area=area_b&area=area_a") }));
    expect(text).toContain("pt_a.parent_topic_id IN (?,?) AND pt_a.score >= ?");
    expect(values).toEqual(expect.arrayContaining(["area_a", "area_b"]));
  });

  it("the primary affiliation is ANDed with the org units, on the scholar; an old unit=inst: link is read as it", async () => {
    expect(parse("unit=dept:N1&unit=inst:INST2")).toMatchObject({ units: ["dept:N1"], insts: ["INST2"] });
    // An old link's single `inst=CODE` is a list of one, and writes back as it was.
    expect(parse("inst=INST2").insts).toEqual(["INST2"]);
    expect(new URLSearchParams(reachQueryString(parse("inst=INST2"))).getAll("inst")).toEqual(["INST2"]);
    // The rail's old "Any" radio sent an empty value: no institution.
    expect(parse("inst=").insts).toEqual([]);
    // Report 26's code rule: a code may hold a space, and round-trips.
    expect(parse("inst=AB%20CD").insts).toEqual(["AB CD"]);
    expect(parse("unit=inst:AB%20CD").insts).toEqual(["AB CD"]);
    expect(parse(reachQueryString(parse("inst=AB%20CD"))).insts).toEqual(["AB CD"]);
    expect(parse("inst=AB%3BCD").insts).toEqual([]);
    cur = { ...parse("unit=dept:N1&inst=INST2") };
    await loadScopeTotal(cur);
    const { text, values } = calls().at(-1)!;
    // Two clauses, not one OR: a scholar of N1 AND at INST2.
    expect(text).toContain("AND (s.dept_code IN (?)) AND (s.primary_org_code IN (?))");
    expect(values).toEqual(expect.arrayContaining(["N1", "INST2"]));
  });

  it("several primary affiliations: repeated `inst`, any of them, still ANDed with the org units", async () => {
    // Repeated, deduped, in the order given; an old `unit=inst:` joins them.
    const p = parse("inst=INST1&inst=INST2&inst=INST1&unit=inst:INST3&unit=dept:N1");
    expect(p).toMatchObject({ units: ["dept:N1"], insts: ["INST1", "INST2", "INST3"] });
    // Round-trips as repeated `inst`, never as `unit=inst:`.
    const qs = reachQueryString(p);
    expect(new URLSearchParams(qs).getAll("inst")).toEqual(["INST1", "INST2", "INST3"]);
    expect(new URLSearchParams(qs).getAll("unit")).toEqual(["dept:N1"]);
    expect(parse(qs)).toEqual(p);
    cur = { ...parse("unit=dept:N1&unit=dept:N2&inst=INST1&inst=INST2") };
    await loadScopeTotal(cur);
    const { text, values } = calls().at(-1)!;
    // The institutions are OR-ed in one clause, and that clause is AND-ed with the units'.
    expect(text).toContain("AND (s.dept_code IN (?,?)) AND (s.primary_org_code IN (?,?))");
    expect(values).toEqual(expect.arrayContaining(["N1", "N2", "INST1", "INST2"]));
    // In the fixture: either institution is everyone in both, each alone is fewer.
    const total = async (q: string) => (await open(`${q}&stage=any&type=any`)).data.scopeTotal;
    const [one, two, both] = [await total("inst=INST1"), await total("inst=INST2"), await total("inst=INST1&inst=INST2")];
    expect(both).toBeGreaterThanOrEqual(Math.max(one, two));
    expect(both).toBe(await total("view=publications"));
  });

  it("the chosen people a person type leaves out: one query, in any unit, none without a person and a type", async () => {
    h.queryRaw.mockClear();
    expect(await loadPeopleOutsideTypes({ ...parse() })).toEqual([]);
    expect(await loadPeopleOutsideTypes({ ...parse("person=aaa1001&type=any") })).toEqual([]);
    expect(calls()).toHaveLength(0);
    h.queryRaw.mockImplementationOnce(async () => [{ cwid: "aaa1002" }]);
    const p = { ...parse("person=aaa1001&person=aaa1002") };
    expect(await loadPeopleOutsideTypes(p)).toEqual(["aaa1002"]);
    const { text, values } = calls().at(-1)!;
    expect(text).toContain("s.role_category IS NULL OR s.role_category NOT IN (?)");
    expect(text).toContain("s.deleted_at IS NULL AND s.status = 'active'");
    expect(values).toEqual(["aaa1001", "aaa1002", "full_time_faculty"]);
    expect(text).not.toMatch(/dept_code|1 = 0/);
  });

  it("the baseline keeps the primary affiliation, and its label names it", () => {
    const p = { ...parse("area=area_a&inst=INST2") };
    expect(reachBaselineParams(p)).toMatchObject({ areas: [], units: [], insts: ["INST2"] });
    // The default person type rides along, and the label names it too.
    expect(reachBaselineLabel(p)).toBe("INST2 overall, full-time faculty");
    expect(reachBaselineLabel({ ...p, types: [] })).toBe("INST2 overall");
    expect(reachBaselineLabel({ insts: [], types: ["full_time_faculty", "postdoc"] })).toBe(
      "WCM overall, 2 person types",
    );
    expect(reachBaselineLabel({ insts: [] })).toBe("WCM overall");
    // The baseline is WCM (or the affiliation) for every viewer: no "your units".
    expect(reachBaselineLabel({ insts: ["INST2"] })).toBe("INST2 overall");
    // Several: two by name, more by how many.
    expect(reachBaselineLabel({ insts: ["INST1", "INST2"] })).toBe("INST1 and INST2 overall");
    expect(reachBaselineLabel({ insts: ["INST1", "INST2", "INST3"] })).toBe("3 institutions overall");
    // An affiliation alone: the baseline would be the selection itself, so none is shown.
    expect(hasReachBaseline(parse("inst=INST2"))).toBe(false);
  });

  it("own work included: a live aggregate, driven from the publications in scope, never from the links", async () => {
    const { p } = await open("own=in");
    expect(usesRollups(p)).toBe(false);
    const counts = calls().find((c) => c.text.includes("AS n_clinical"))!;
    expect(counts.text).toContain("COUNT(DISTINCT CASE WHEN d.level = 'clinical' THEN d.id END) AS n_clinical");
    expect(counts.text).toContain("COUNT(DISTINCT CASE WHEN d.level = 'trial' THEN d.dedup_key END) AS n_trial");
    expect(counts.text).toContain("COUNT(DISTINCT CASE WHEN d.level = 'patent' THEN d.dedup_key END) AS n_patent");
    expect(counts.text).toContain("COUNT(DISTINCT CASE WHEN d.level IN (?,?,?) THEN CONCAT(d.level, '|', d.dedup_key) END) AS n_policy");
    expect(counts.text).toContain("COUNT(DISTINCT CASE WHEN d.level IN (?) THEN CONCAT(d.level, '|', d.dedup_key) END) AS n_review");
    // The publications lead: `ok` is one row per publication in scope, with the authorship test and
    // the publication filters inside it, so neither is evaluated per link.
    expect(counts.text).toMatch(
      /FROM \(SELECT STRAIGHT_JOIN p\.pmid, MAX\(p\.year\) AS year.* FROM publication p JOIN publication_author pa ON pa\.pmid = p\.pmid JOIN scholar s ON s\.cwid = pa\.cwid WHERE pa\.is_confirmed = 1 .*p\.translational_stage IN \(\?,\?\).* GROUP BY p\.pmid\) ok JOIN publication_citing_document l ON l\.pmid = ok\.pmid JOIN citing_document d ON d\.id = l\.citing_document_id WHERE d\.level IN \(\?,\?,\?,\?,\?,\?,\?\) GROUP BY ok\.pmid$/,
    );
    expect(counts.text).not.toContain("EXISTS");
    expect(counts.text).not.toContain("clinical_cite_count");
    expect(counts.text).not.toContain("ownWork");
  });

  it("own work included: the live aggregate is evaluated once per request, on every tab and in the download", async () => {
    const aggregates = () => calls().filter((c) => c.text.includes("COUNT(DISTINCT CASE WHEN d.level = 'clinical'"));
    for (const views of [["publications"], ["documents"], ["people"], ["publications", "documents", "people"]] as const) {
      h.queryRaw.mockClear();
      await open(`own=in&stage=any&view=${views[0]}`, views);
      expect(aggregates(), views.join()).toHaveLength(1);
    }
    // The People view takes the rows already fetched, plus the first- and senior-author authorships
    // in scope (their papers in scope, cited or not): not a second pass over the links.
    // Papers in scope come grouped, one row per person; the authorships only of papers with a link.
    const scope = calls().find((c) => c.text.includes("s.primary_org_code, COUNT(*) AS scope FROM publication p"))!;
    expect(scope.text).toContain("FROM publication p JOIN publication_author pa ON pa.pmid = p.pmid JOIN scholar s ON s.cwid = pa.cwid WHERE pa.is_confirmed = 1");
    expect(scope.text).toMatch(/GROUP BY s\.cwid, s\.preferred_name, s\.primary_title, s\.primary_department, s\.role_category, s\.primary_org_code$/);
    expect(scope.text).not.toContain("publication_citing_document");
    const people = calls().find((c) => c.text.includes("SELECT STRAIGHT_JOIN s.cwid AS cwid, p.pmid AS pmid"))!;
    expect(people.text).toContain("FROM publication p JOIN publication_author pa ON pa.pmid = p.pmid JOIN scholar s ON s.cwid = pa.cwid WHERE EXISTS (SELECT 1 FROM publication_citing_document l WHERE l.pmid = p.pmid)");
    for (const q of [scope, people]) {
      expect(q.text).toContain("(pa.is_first = 1 OR pa.is_last = 1)");
      expect(q.text).not.toContain("citing_document d");
    }
    // Asked for on its own, it loads the counts itself: the same rows either way.
    const p = { ...parse("own=in&stage=any") };
    cur = p;
    expect(await loadReachPeople(p)).toEqual(await loadReachPeople(p, await loadReachCounts(p)));
    expect((await loadReachPeople(p)).map((r) => r.cwid)).toEqual(["aaa1001", "bbb1002"]);
  });

  it("a page's Cites lines: clinical studies by id, any other document off the grouping's path, never by dedup_key alone", async () => {
    cur = parse("view=documents&rev=1");
    const p = await resolveReachParams(parse("view=documents&rev=1"));
    cur = p;
    h.queryRaw.mockClear();
    const data = await loadReach(p, { views: ["documents"], limit: EVERYTHING, docCites: true });
    expect(data.docs.some((d) => d.level === "clinical")).toBe(true);
    expect(data.docs.some((d) => d.level !== "clinical")).toBe(true);
    const byId = calls().find((c) => c.text.includes("p.title AS title, p.year AS year FROM citing_document d"))!;
    expect(byId.text).toMatch(/WHERE d\.id IN \([?,]+\) AND NOT/);
    expect(byId.text).not.toContain("dedup_key IN");
    const byPath = calls().find((c) => c.text.includes("d.dedup_key AS unit, ok.pmid AS pmid"))!;
    // The papers in scope cut by the rollups to those the page's other types cite, then their links by key.
    expect(byPath.text).toMatch(/FROM \(SELECT STRAIGHT_JOIN p\.pmid, MAX\(p\.year\) AS year FROM publication p .* GROUP BY p\.pmid\) ok JOIN publication_citing_document l ON l\.pmid = ok\.pmid JOIN citing_document d ON d\.id = l\.citing_document_id JOIN publication pt ON pt\.pmid = ok\.pmid WHERE d\.level IN/);
    expect(byPath.text).not.toContain("clinical_cite_count >");
  });

  it("the Citing documents view starts from the listed publications and reads their links once, own work left out", async () => {
    await open("view=documents&ctype=clinical&ctype=trial");
    // One evaluation: the page's rows carry the total.
    const docs = calls().filter((c) => c.text.includes("GROUP BY d.level, unit"));
    expect(docs).toHaveLength(1);
    const [{ text, values }] = docs;
    // The page's rows carry each type's count, summed over every group before the type filter.
    expect(text).toContain("SELECT x.level, x.unit, x.papers, x.rep, x.docs_clinical, x.docs_trial, x.docs_policy, x.docs_review, x.docs_patent FROM (SELECT g.level, g.unit, g.papers, g.rep, CASE WHEN g.level IN ('authority', 'guideline', 'consensus') THEN 0 WHEN g.level IN ('trial') THEN 1 WHEN g.level IN ('patent') THEN 2 WHEN g.level IN ('clinical') THEN 3 WHEN g.level IN ('review') THEN 4 END AS trank,");
    expect(text).toContain("SUM(CASE WHEN g.level IN ('authority', 'guideline', 'consensus') THEN 1 ELSE 0 END) OVER () AS docs_policy");
    // Grouped in the type order, the two ticked types listed.
    expect(text).toContain("WHERE x.trank IN (1,3) ORDER BY x.trank, x.papers DESC");
    expect(text).toContain("FROM (SELECT STRAIGHT_JOIN p.pmid FROM publication p JOIN publication_author pa");
    expect(text).toContain("WHERE (p.clinical_cite_count > 0 OR p.trial_count > 0) AND");
    expect(text).toContain("GROUP BY p.pmid) ok JOIN publication_citing_document l ON l.pmid = ok.pmid JOIN citing_document d ON d.id = l.citing_document_id WHERE d.level IN (?,?)");
    expect(values).toEqual(expect.arrayContaining(["clinical", "trial"]));
    // Own work is the rollups' rule and no wider: the flag counts only at its own level, and the
    // level is tested first, so the JSON is read on clinical and trial links alone.
    expect(text).toContain(
      "AND NOT ((d.level = 'clinical' AND COALESCE(JSON_CONTAINS(l.evidence, 'true', '$.ownWork'), 0) = 1) OR (d.level = 'trial' AND COALESCE(JSON_CONTAINS(l.evidence, 'true', '$.ownTrial'), 0) = 1)) GROUP BY d.level, unit",
    );
    // A clinical study is one article; everything else one `dedup_key`.
    expect(text).toContain("IF(d.level = 'clinical', CAST(d.id AS CHAR), d.dedup_key) AS unit, COUNT(DISTINCT l.pmid) AS papers");
    // Only a patent has a kind: `details` is read for patents alone.
    expect(text).toContain("MIN(CONCAT(IF(d.level = 'patent' AND JSON_UNQUOTE(JSON_EXTRACT(d.details, '$.kind')) = 'application', '1', '0'),");
    h.queryRaw.mockClear();
    // Own work counted: every link counts, so the level test is the whole "cited" test. No rollup
    // is consulted and the live counts are not evaluated a second time here.
    await open("view=documents&own=in");
    const live = calls().filter((c) => c.text.includes("GROUP BY d.level, unit"));
    expect(live).toHaveLength(1);
    expect(live[0].text).not.toContain("JSON_CONTAINS(l.evidence");
    expect(live[0].text).not.toContain("clinical_cite_count");
    expect(live[0].text).not.toContain("AS n_clinical");
    expect(live[0].text).toContain("FROM (SELECT STRAIGHT_JOIN p.pmid FROM publication p JOIN publication_author pa ON pa.pmid = p.pmid JOIN scholar s ON s.cwid = pa.cwid WHERE pa.is_confirmed = 1");
  });

  it("a view that was not asked for is not loaded, and so has no count to show", async () => {
    const { data } = await open("");
    expect(data.docTotal).toBeNull();
    expect(data.people).toBeNull();
    expect(calls().some((c) => c.text.includes("GROUP BY d.level, unit") || c.text.includes("HAVING COUNT"))).toBe(false);
  });

  it("a citing-document filter: a clinical study by its id, anything else by level and dedup_key, under the own-work rule", async () => {
    const { p } = await open("doc=1&doc=7");
    expect(p.docRefs).toEqual([
      { id: 1, level: "clinical", type: "clinical", dedupKey: "trial of an example 2022", title: "A trial of an example" },
      { id: 7, level: "patent", type: "patent", dedupKey: "fam-1", title: "Example method" },
    ]);
    const { text, values } = flat(reachPubSql(p));
    expect(text).toContain(
      "AND p.pmid IN (SELECT l2.pmid FROM publication_citing_document l2 WHERE l2.citing_document_id = ? AND NOT (COALESCE(JSON_CONTAINS(l2.evidence, 'true', '$.ownWork'), 0) = 1))",
    );
    // A patent link has no own-work flag: nothing is left out, as `patent_family_count` leaves nothing out.
    expect(text).toContain("JOIN publication_citing_document l2 ON l2.citing_document_id = d2.id WHERE d2.level = ? AND d2.dedup_key = ? )");
    expect(values).toEqual(expect.arrayContaining([1, "patent", "fam-1"]));
    // A trial by its own flag; a guideline by none, whatever its links carry.
    const other = flat(reachPubSql((await open("doc=3&doc=4")).p)).text;
    expect(other).toContain("WHERE d2.level = ? AND d2.dedup_key = ? AND NOT (COALESCE(JSON_CONTAINS(l2.evidence, 'true', '$.ownTrial'), 0) = 1))");
    expect(other.match(/JSON_CONTAINS/g)).toHaveLength(1);
    // An id that is no citing document: the filter matches nothing.
    const missing = await open("doc=999");
    expect(missing.p.docRefs).toEqual([]);
    expect(flat(reachPubSql(missing.p)).text).toContain("AND 1 = 0");
    expect(missing.data.pubTotal).toBe(0);
  });

  it("the most notable citing document: one ranked query per page, under the ticked types and the own-work rule", async () => {
    const { p, data } = await open("stage=any");
    const rows = await withReachPublicationDetails(p, data.pubs);
    const row = (pmid: string) => rows.find((r) => r.pmid === pmid)!;
    // 102: a guideline beats a review; 104: the patent, as its own trial is left out.
    // A JSON null reads back as the string "null": no facts, not "Null".
    expect(row("102").notable).toMatchObject({ type: "policy", facts: null });
    expect(row("104").notable).toMatchObject({ type: "patent" });
    // 101's own clinical article is not counted; its trial outranks the clinical study.
    expect(row("101").notable).toMatchObject({ type: "trial", id: "NCT00000003", facts: "Phase 2 · Completed" });
    const sql = calls().find((c) => c.text.includes("ROW_NUMBER() OVER (PARTITION BY l.pmid"))!;
    expect(sql.text).toContain("AND NOT ((d.level = 'clinical'");
    // The type order is the constant's, levels and all: patents before clinical
    // studies (Paul, 2026-11-30), systematic reviews last (spec F1).
    expect(REACH_TYPE_ORDER).toEqual(["policy", "trial", "patent", "clinical", "review"]);
    const order = REACH_TYPE_ORDER.flatMap((t) => [...REACH_LEVELS[t]]);
    expect(sql.values.filter((v) => typeof v === "string" && order.includes(v as never)).slice(0, order.length)).toEqual(order);
    // Only the ticked types are picked from.
    const clinical = await open("stage=any&ctype=clinical");
    const only = await withReachPublicationDetails(clinical.p, clinical.data.pubs);
    expect(only.find((r) => r.pmid === "101")!.notable).toMatchObject({ type: "clinical" });
    // A cited-by filter quotes a document of its type: 101's patent, not its trial.
    const byPatent = await open("stage=any&cby=patent");
    const pats = await withReachPublicationDetails(byPatent.p, byPatent.data.pubs);
    expect(pats.find((r) => r.pmid === "101")!.notable).toMatchObject({ type: "patent" });
    const sqls = calls().filter((c) => c.text.includes("ROW_NUMBER() OVER (PARTITION BY l.pmid"));
    expect(sqls.at(-1)!.text).toContain("AND d.level IN (?)");
    expect(sqls.at(-1)!.values).toContain("patent");
  });

  it("sorts: furthest reach by the type order, most citing documents over the ticked types, or publication year", () => {
    const row = (pmid: string, year: number, c: Partial<ReachCounts>) => ({
      pmid,
      year,
      stage: "T0" as const,
      ...zeros(),
      ...c,
    });
    const rows = [row("1", 2021, { clinical: 2, patent: 9 }), row("2", 2023, { clinical: 5 }), row("3", 2022, { clinical: 5 })];
    expect(sortReachPublications(rows, "cited", REACH_TYPES).map((r) => r.pmid)).toEqual(["1", "2", "3"]);
    expect(sortReachPublications(rows, "cited", ["clinical"]).map((r) => r.pmid)).toEqual(["2", "3", "1"]);
    expect(sortReachPublications(rows, "year", REACH_TYPES).map((r) => r.pmid)).toEqual(["2", "3", "1"]);
    // A type's option: by that count, ties by the Total, then the newest.
    expect(sortReachPublications(rows, "clinical", REACH_TYPES).map((r) => r.pmid)).toEqual(["2", "3", "1"]);
    expect(sortReachPublications(rows, "patent", REACH_TYPES).map((r) => r.pmid)).toEqual(["1", "2", "3"]);
    expect(sortReachPublications(rows, "oldest", REACH_TYPES).map((r) => r.pmid)).toEqual(["1", "3", "2"]);
  });

  it("Furthest reach: the first type in the order that cites a paper, then the Total, then the newest", () => {
    const row = (pmid: string, year: number, c: Partial<ReachCounts>) => ({ pmid, year, stage: "T0" as const, ...zeros(), ...c });
    // The capture's case (spec F1): 9 reviews and 13 patents sort below a guideline and a trial, and,
    // since patents moved above clinical studies (Paul, 2026-11-30), above 9 clinical studies.
    const rows = [
      row("p", 2022, { review: 9, patent: 13 }),
      row("g", 2021, { policy: 1, trial: 1, clinical: 9 }),
      row("t", 2023, { trial: 1, clinical: 2 }),
      row("c-old", 2020, { clinical: 4 }),
      row("c-new", 2024, { clinical: 4 }),
      row("c-big", 2019, { clinical: 6 }),
      row("r", 2024, { review: 30 }),
      row("none", 2024, {}),
    ];
    expect(sortReachPublications(rows, "reach", REACH_TYPES).map((r) => r.pmid)).toEqual([
      "g", "t", "p", "c-big", "c-new", "c-old", "r", "none",
    ]);
    expect(rows.map((r) => reachRank(r, REACH_TYPES))).toEqual([2, 0, 1, 3, 3, 3, 4, 5]);
    // An unticked type does not affect the order: with guidelines unticked, "g" is a trial paper.
    expect(reachRank(rows[1], ["trial", "clinical", "patent", "review"])).toBe(0);
    expect(reachRank(rows[0], ["clinical", "review"])).toBe(1);
    expect(sortReachPublications(rows, "reach", ["clinical", "review"]).map((r) => r.pmid)).toEqual([
      "g", "c-big", "c-new", "c-old", "t", "r", "p", "none",
    ]);
  });

  it("Furthest reach is the default; the header sort order is gone; a type not ticked sorts by Furthest reach", () => {
    expect(parse().sort).toBe("reach");
    expect(reachQueryString(parse())).not.toContain("sort=");
    expect(reachQueryString(parse("sort=cited"))).toContain("sort=cited");
    expect(reachQueryString(parse("sort=trial&order=asc"))).not.toContain("order");
    expect(parse("sort=trial&ctype=patent")).toMatchObject({ sort: "reach" });
    expect(parse("sort=trial&ctype=trial&ctype=patent")).toMatchObject({ sort: "trial" });
  });

  it("cby and grp: one at a time, a cited-by type must be ticked, and only on the Publications view", () => {
    expect(parse("cby=trial")).toMatchObject({ cby: "trial", grp: null });
    expect(parse("grp=reviews")).toMatchObject({ cby: null, grp: "reviews" });
    // Both in one URL: the cited-by filter wins.
    expect(parse("cby=trial&grp=none")).toMatchObject({ cby: "trial", grp: null });
    // A cited-by type not ticked is dropped, and the group then stands.
    expect(parse("cby=trial&ctype=clinical")).toMatchObject({ cby: null });
    expect(parse("cby=trial&grp=none&ctype=clinical")).toMatchObject({ cby: null, grp: "none" });
    expect(parse("cby=nope&grp=nope")).toMatchObject({ cby: null, grp: null });
    // The cited-by filter also applies on Citing documents and People (spec G); the group filter on
    // Publications alone; the unfolded reviews on Publications and Citing documents.
    expect(parse("view=documents&cby=trial&grp=none&rev=1")).toMatchObject({ cby: "trial", grp: null, showReviews: true });
    expect(parse("view=people&cby=trial&grp=none&rev=1")).toMatchObject({ cby: "trial", grp: null, showReviews: false });
    expect(parse("view=people&grp=none")).toMatchObject({ cby: null, grp: null });
    for (const qs of ["view=documents&cby=trial&rev=1", "view=people&cby=patent&psort=patent", "view=people&psort=share"]) {
      const p = parse(`stage=any&basis=cy&${qs}`);
      expect(parse(reachQueryString(p))).toEqual(p);
    }
    // A type's People order needs the type ticked.
    expect(parse("view=people&psort=trial&ctype=clinical").peopleSort).toBe("beyond");
    expect(parse("view=people&psort=nope").peopleSort).toBe("beyond");
    // A cited-by or group filter wins over show=all, in the parser and in the query string.
    expect(parse("show=all&cby=trial")).toMatchObject({ cby: "trial", showAll: false });
    expect(parse("show=all&grp=reviews")).toMatchObject({ grp: "reviews", showAll: false });
    expect(parse("show=all")).toMatchObject({ showAll: true });
    expect(new URLSearchParams(reachQueryString({ ...parse(""), showAll: true, cby: "trial" })).get("show")).toBeNull();
    expect(new URLSearchParams(reachQueryString({ ...parse(""), showAll: true })).get("show")).toBe("all");
    // The query string carries at most one, and round-trips.
    const both = { ...parse("cby=trial"), grp: "none" as const };
    expect(new URLSearchParams(reachQueryString(both)).get("grp")).toBeNull();
    for (const qs of ["cby=patent&sort=patent", "grp=reviews", "grp=none", "rev=1"]) {
      const p = parse(`stage=any&basis=cy&${qs}`);
      expect(parse(reachQueryString(p))).toEqual(p);
    }
    // A link sets one and clears the other; a cited-by link sorts by its type.
    const links = reachLinks(parse("grp=reviews"));
    expect(parse(links.citedBy("patent"))).toMatchObject({ cby: "patent", grp: null, sort: "patent" });
    expect(parse(reachLinks(parse("cby=trial")).group("none"))).toMatchObject({ cby: null, grp: "none", sort: "reach" });
    // A count of cited papers opens all of them: no filter, reviews unfolded.
    for (const link of [links.cited(), links.scope(), links.view("publications"), links.type("trial")]) {
      expect(parse(link)).toMatchObject({ cby: null, grp: null, showReviews: true });
    }
    // Every option ticked is not a filter, so no reach group or cited-by count changes.
    expect(REACH_GROUPS).toEqual(["reach", "reviews", "none"]);
  });

  it("the reach group's two parts (Paul, 2026-11-30): guidelines, trials or patents, else clinical studies only; ticked types only", () => {
    const c = (over: Partial<ReachCounts>): ReachCounts => ({ ...zeros(), ...over });
    expect(REACH_SUBS).toEqual(["gtp", "clinical"]);
    expect(reachSubOf(c({ clinical: 9, patent: 1 }), REACH_TYPES)).toBe("gtp");
    expect(reachSubOf(c({ clinical: 9, review: 4 }), REACH_TYPES)).toBe("clinical");
    expect(reachSubOf(c({ trial: 1 }), REACH_TYPES)).toBe("gtp");
    // Outside the reach group: no part.
    expect(reachSubOf(c({ review: 4 }), REACH_TYPES)).toBeNull();
    expect(reachSubOf(c({}), REACH_TYPES)).toBeNull();
    // An unticked guideline does not lift a clinically cited paper.
    expect(reachSubOf(c({ clinical: 2, policy: 1 }), ["clinical", "trial"])).toBe("clinical");
    // The split needs clinical studies and at least one of the other three ticked.
    expect(hasReachSplit(REACH_TYPES)).toBe(true);
    expect(hasReachSplit(["clinical", "patent"])).toBe(true);
    expect(hasReachSplit(["clinical", "review"])).toBe(false);
    expect(hasReachSplit(["trial", "policy"])).toBe(false);
    // The labels name the ticked types in the type order.
    expect(reachSubLabel("gtp", REACH_TYPES)).toBe("cited by guidelines and policy, registered trials or patents");
    expect(reachSubLabel("gtp", ["patent", "clinical", "trial"])).toBe("cited by registered trials or patents");
    expect(reachSubLabel("gtp", ["clinical", "patent"])).toBe("cited by patents");
    expect(reachSubLabel("clinical", REACH_TYPES)).toBe("cited by clinical studies only");
  });

  it("the sub param: only with grp=reach on Publications while the split applies; round-trips; links set and clear it", () => {
    expect(parse("grp=reach&sub=gtp")).toMatchObject({ grp: "reach", sub: "gtp" });
    expect(parse("grp=reach&sub=clinical")).toMatchObject({ grp: "reach", sub: "clinical" });
    // Not without grp=reach, not on another view, not a stray value, not when the split does not apply.
    expect(parse("sub=gtp").sub).toBeNull();
    expect(parse("grp=reviews&sub=gtp").sub).toBeNull();
    expect(parse("view=documents&grp=reach&sub=gtp").sub).toBeNull();
    expect(parse("grp=reach&sub=nope").sub).toBeNull();
    expect(parse("grp=reach&sub=gtp&ctype=clinical&ctype=review").sub).toBeNull();
    expect(parse("cby=trial&grp=reach&sub=gtp")).toMatchObject({ cby: "trial", grp: null, sub: null });
    for (const qs of ["grp=reach&sub=gtp", "grp=reach&sub=clinical", "grp=reach&sub=clinical&ctype=clinical&ctype=trial"]) {
      const p = parse(`stage=any&basis=cy&${qs}`);
      expect(parse(reachQueryString(p)), qs).toEqual(p);
      expect(new URLSearchParams(reachQueryString(p)).get("sub"), qs).toBe(p.sub);
    }
    // View state, not a filter: Reset is not offered for it alone.
    expect(isReachDefault(parse("grp=reach&sub=gtp"))).toBe(true);
    const links = reachLinks(parse("grp=reach&sub=gtp"));
    expect(parse(links.subgroup("clinical"))).toMatchObject({ grp: "reach", sub: "clinical", sort: "reach", showReviews: false });
    // Every other link drops it.
    for (const link of [links.group("reach"), links.cited(), links.citedBy("trial"), links.scope()]) {
      expect(parse(link).sub).toBeNull();
    }
  });

  it("the reach groups: reach beats reviews, an unticked type places a paper nowhere, and the phrase names the ticked types", () => {
    const c = (over: Partial<ReachCounts>): ReachCounts => ({ ...zeros(), ...over });
    expect(reachGroupOf(c({ review: 9, patent: 1 }), REACH_TYPES)).toBe("reach");
    expect(reachGroupOf(c({ review: 9 }), REACH_TYPES)).toBe("reviews");
    expect(reachGroupOf(c({}), REACH_TYPES)).toBe("none");
    expect(reachGroupOf(c({ review: 9, patent: 1 }), ["clinical", "review"])).toBe("reviews");
    expect(reachGroupOf(c({ review: 9 }), ["clinical"])).toBe("none");
    // The headline's one long sentence: each type by its one name, in the type order.
    expect(reachPhrase(REACH_TYPES)).toBe("guidelines and policy, registered trials, patents or clinical studies");
    expect(reachPhrase(["patent", "review", "clinical"])).toBe("patents or clinical studies");
    expect(reachPhrase(["review"])).toBe("");
    // One name per reach group, whatever is ticked: legend, headers and download say the same.
    for (const types of [REACH_TYPES, ["patent"], ["review"]] as const) {
      expect(REACH_GROUPS.map((g) => reachGroupLabel(g, types))).toEqual(["Cited beyond reviews", "Cited by reviews only", "Not cited downstream"]);
      expect(REACH_GROUPS.map((g) => reachGroupShort(g, types))).toEqual(["Cited beyond reviews", "Cited by reviews only", "Not cited downstream"]);
    }
    // One name per type: the label, lowercased in a sentence, a pill or a chip; singular and plural.
    expect(REACH_TYPE_ORDER.map((t) => REACH_TYPE_LABEL[t])).toEqual(["Guidelines and policy", "Registered trials", "Patents", "Clinical studies", "Systematic reviews"]);
    for (const t of REACH_TYPE_ORDER) expect(REACH_TYPE_NOUN[t][1]).toBe(REACH_TYPE_LABEL[t].toLowerCase());
    expect(REACH_TYPE_ORDER.map((t) => reachTypeCount(t, 3))).toEqual(["3 guidelines and policy", "3 registered trials", "3 patents", "3 clinical studies", "3 systematic reviews"]);
    expect(REACH_TYPE_ORDER.map((t) => reachTypeCount(t, 1))).toEqual(["1 guidelines and policy document", "1 registered trial", "1 patent", "1 clinical study", "1 systematic review"]);
    for (const t of REACH_TYPE_ORDER) expect(REACH_TYPE_CITED[t]).toBe(`cited by ${REACH_TYPE_NOUN[t][1]}`);
    expect([REACH_SORT_LABEL.policy, REACH_PEOPLE_SORT_LABEL.policy]).toEqual(["Guidelines and policy", "Guidelines and policy"]);
    // No rule text falls back on an old name.
    for (const text of [REACH_DEFINITION, REACH_GROUP_RULE, REACH_COUNTING_RULE, REACH_PEOPLE_RULE, REACH_OWN_WORK_RULE, REPORT_META_DEFAULTS["27"].descriptionHtml!]) {
      expect(text).not.toMatch(/guidelines? or policy|only by systematic reviews|\bpublications?\b(?! type)/i);
    }
    // Bibliometrics' Downstream reach box and report 26 say the same words: they read these names, and no others are kept.
    expect([BIBLIOMETRICS_REACH_RULES.phrase(REACH_TYPES), BIBLIOMETRICS_REACH_RULES.noun]).toEqual([reachPhrase(REACH_TYPES), REACH_TYPE_NOUN]);
    expect(REACH_GROUPS.map((g) => BIBLIOMETRICS_REACH_RULES.groupLabel(g, REACH_TYPES))).toEqual(REACH_GROUPS.map((g) => reachGroupLabel(g)));
    expect(REACH_GROUPS.map((g) => BIBLIOMETRICS_REACH_RULES.groupShort(g, REACH_TYPES))).toEqual(REACH_GROUPS.map((g) => reachGroupLabel(g)));
  });

  it("the Sort by options and the About text follow REACH_TYPE_ORDER, the one type order", () => {
    expect(REACH_SORT_ORDER.filter((k) => (REACH_TYPES as readonly string[]).includes(k))).toEqual([...REACH_TYPE_ORDER]);
    expect([...REACH_SORT_ORDER].sort()).toEqual(Object.keys(REACH_SORT_LABEL).sort());
    expect(REACH_GROUP_RULE).toContain(REACH_TYPE_ORDER.map((t) => REACH_TYPE_NOUN[t][1]).join(", "));
  });

  it("authors as text: the ones that put the paper in scope, else first, senior, then byline; citation-style names", () => {
    const a = (cwid: string, name: string, position: "first" | "middle" | "last") => ({ cwid, name, position });
    const authors = [a("m1", "Ada Middle", "middle"), a("l1", "Eve Sample", "last"), a("f1", "Cy Placeholder", "first"), a("m2", "Bo Other", "middle")];
    expect(reachAuthorList({ authors, matched: null }).map((x) => x.short)).toEqual([
      "Placeholder C (first)", "Sample E (last)", "Middle A (middle)", "Other B (middle)",
    ]);
    expect(reachAuthorList({ authors, matched: ["l1", "m2"] }).map((x) => x.short)).toEqual(["Sample E (last)", "Other B (middle)"]);
    expect(reachAuthorList({ authors, matched: ["l1"] })[0].full).toBe("Eve Sample, last author");
    // A filter that matched none of the authors the viewer may see falls back to them all.
    expect(reachAuthorList({ authors, matched: [] })).toHaveLength(4);
    // One person selected and matched: just their position (spec F3).
    expect(reachAuthorList({ authors, matched: ["l1"] }, "l1").map((x) => x.short)).toEqual(["Last author"]);
    expect(reachAuthorList({ authors, matched: ["l1"] }, "l1")[0].full).toBe("Eve Sample, last author");
    // Not that person's match (another filter matched the rest): names as before.
    expect(reachAuthorList({ authors, matched: ["l1", "m2"] }, "l1").map((x) => x.short)).toEqual(["Sample E (last)", "Other B (middle)"]);
    expect(reachAuthorList({ authors, matched: [] }, "l1")[0].short).toBe("Placeholder C (first)");
    expect(["Jo Ann Example", "Ann-Marie O'Neil", "John Smith Jr.", "Cher", "Mary Ellen Smith, III"].map(reachAuthorName)).toEqual([
      "Example JA", "O'Neil A", "Smith J", "Cher", "Smith ME",
    ]);
  });
});

describe("the fixture, read through the loaders", () => {
  it("the default view: T0 and T1 papers since 2020 by confirmed, active authors", async () => {
    const { data } = await open("");
    // 101, 102, 103, 104, 108, 109, 111, 113, 114 are in scope; 103 and 108 are not cited (103 only by own work).
    expect(data.scopeTotal).toBe(9);
    expect(data.pubs.map((r) => r.pmid).sort()).toEqual(["101", "102", "104", "109", "111", "113", "114"]);
    const byPmid = new Map(data.pubs.map((r) => [r.pmid, r]));
    // One clinical study (the other is the authors' own), one trial, one invention in two documents.
    expect(byPmid.get("101")).toMatchObject({ stage: "T0", clinical: 1, trial: 1, policy: 0, review: 0, patent: 1 });
    // A guideline printed twice counts once; the review is a type of its own.
    expect(byPmid.get("102")).toMatchObject({ stage: "T1", clinical: 1, policy: 1, review: 1 });
    // Cited by a systematic review and no guideline: under Systematic reviews only.
    expect(byPmid.get("111")).toMatchObject({ policy: 0, review: 1, patent: 1 });
    // The authors' own trial is not counted.
    expect(byPmid.get("104")).toMatchObject({ trial: 0, patent: 1 });
    expect(data.typePapers).toEqual({ clinical: 5, trial: 2, policy: 1, review: 2, patent: 3 });
  });

  it("own work included: the own article and the own trial count", async () => {
    const { data } = await open("own=in");
    const byPmid = new Map(data.pubs.map((r) => [r.pmid, r]));
    expect(byPmid.get("101")).toMatchObject({ clinical: 2 });
    expect(byPmid.get("103")).toMatchObject({ clinical: 1 });
    expect(byPmid.get("104")).toMatchObject({ trial: 1 });
  });

  it("the People view: first or senior author only, at least three such papers, by count", async () => {
    const { data } = await open("view=people");
    // Ada: 101, 102, 104, 111 (109 is a middle authorship). Ben has two cited first/senior papers.
    expect(data.people!.map((r) => [r.cwid, r.papers])).toEqual([["aaa1001", 4]]);
    expect(data.people![0]).toMatchObject({ name: "Ada Example", clinical: 2, trial: 1, policy: 1, review: 2, patent: 3 });
    expect(peoplePositions(parse())).toEqual(["first", "last"]);
    expect(peoplePositions(parse("pos=last"))).toEqual(["last"]);
    // An old link's list with middle in it is read as any position (`reachPos`).
    expect(peoplePositions(parse("pos=last&pos=middle"))).toEqual(["first", "last"]);
    // Middle authors only (no URL says it now): nobody qualifies, and no query is needed to say so.
    expect(peoplePositions({ positions: ["middle"] })).toBeNull();
    h.queryRaw.mockClear();
    expect(await loadReachPeople({ ...parse(), positions: ["middle"] })).toEqual([]);
    expect(h.queryRaw).not.toHaveBeenCalled();
  });

  it("the Citing documents view: one row per article, per deduplicated document and per invention", async () => {
    const { data } = await open("view=documents&stage=any");
    const docs = await withReachDocDetails(data.docs);
    const row = (title: string) => docs.filter((d) => d.title === title);
    // The guideline printed in two journals is one row; so is the invention with two documents.
    expect(row("Example guideline")).toHaveLength(1);
    expect(row("Example method")).toHaveLength(1);
    // The invention is shown by its granted patent, not the earlier application.
    expect(row("Example method")[0]).toMatchObject({ docId: 7, kind: "Patent", year: 2024, application: false });
    expect(row("Example guideline")[0]).toMatchObject({ kind: "Clinical guideline", papers: 2 });
    expect(row("Example registered study")[0]).toMatchObject({ kind: "Registered trial", source: "x3" });
  });
});

// ---------------------------------------------------------------------------
// THE RULE: a count equals the number of rows its link lists.
// ---------------------------------------------------------------------------

describe.each<[string, string, Record<string, { code: string }[]>]>([
  ["the default view", "", {}],
  ["own work included", "own=in&stage=T0&stage=T1&from=2020", {}],
  ["every stage, any year", "stage=any", {}],
  ["two citing types", "ctype=clinical&ctype=patent&from=2020", {}],
  ["one research area", "area=area_a&stage=any", {}],
  ["two research areas, a paper in either", "area=area_a&area=area_b&stage=any", {}],
  ["a primary affiliation", "inst=INST2&stage=any", {}],
  ["every person type and author position ticked: no filter", "type=any&type=full_time_faculty&pos=first&pos=last&pos=middle&stage=any", {}],
  ["a 3-year citation window", "stage=any&win=3", {}],
  ["a 5-year window, own work included", "stage=any&win=5&own=in", {}],
  ["one unit", "unit=dept:N2&stage=any", {}],
  ["one unit, own work included", "unit=dept:N1&own=in&stage=any", {}],
  // A unit administrator's view is anyone's: their units narrow nothing.
  ["a unit administrator, every unit", "stage=any", { departments: [{ code: "N2" }] }],
  ["a unit administrator, another unit", "unit=dept:N1&own=in&stage=any", { departments: [{ code: "N2" }] }],
  ["a person filter and last authors", "person=aaa1001&pos=last&stage=any", {}],
  // 111 is cited only by a systematic review once patents are unticked: a reviews-only group.
  ["clinical studies and systematic reviews", "ctype=clinical&ctype=review&stage=any", {}],
])("every count equals the list its link opens: %s", (_name, qs, managed) => {
  beforeEach(() => {
    h.manageable.mockResolvedValue(units(managed));
    // The window's cutoff reads the clock: 2026, so a 3-year window ends at 2023 papers.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-06-01T12:00:00Z"));
  });
  afterEach(() => vi.useRealTimers());

  it("the strip: each year's papers in scope, its first group and its reviews-only papers, each its list", async () => {
    const { p, data } = await open(qs);
    expect(data.byYear).not.toBeNull();
    for (const y of data.byYear!) {
      const links = reachLinks({ ...p, from: y.year, to: y.year });
      expect(await listLength(links.scope()), `${y.year} scope`).toBe(y.scope);
      expect(await listLength(links.group("reach")), `${y.year} reach`).toBe(y.reach);
      expect(await listLength(links.group("reviews")), `${y.year} reviews`).toBe(y.reviews);
    }
    expect(data.byYear!.reduce((n, y) => n + y.scope, 0)).toBe(data.scopeTotal);
  });

  it("the window's left-out papers: their list, and none of them counted", async () => {
    const { p, data } = await open(qs);
    if (p.window === null) return expect(data.young).toBeNull();
    const young = reachYoungParams(p)!;
    // The model answers under `cur`, so the left-out count is loaded under its own params here.
    cur = young;
    const n = await loadScopeTotal(young);
    expect(await listLength(reachLinks(young).scope())).toBe(n);
    expect(n).toBeGreaterThan(0);
    // Counted and left out together are everything in scope with no window.
    const { data: all } = await open(reachQueryString({ ...p, window: null }));
    expect(data.scopeTotal + n).toBe(all.scopeTotal);
  });

  it("the baseline: N and M without research area and unit, each its list", async () => {
    const { p } = await open(qs);
    // The model answers under `cur`: the params the baseline's own queries carry.
    cur = reachBaselineParams(p);
    const base = await loadReachBaseline(p);
    if (!hasReachBaseline(p)) return expect(base).toBeNull();
    const links = reachLinks(reachBaselineParams(p));
    // The headline's rule: the first reach group, not "any ticked type".
    expect(await listLength(links.group("reach"))).toBe(base!.reach);
    expect(await listLength(links.scope())).toBe(base!.scope);
  });

  it("the headline: the first group's N of the M in scope; the three groups sum to M, each its list", async () => {
    const { p, data } = await open(qs);
    const links = reachLinks(p);
    expect(await listLength(links.scope())).toBe(data.scopeTotal);
    for (const g of REACH_GROUPS) expect(await listLength(links.group(g)), g).toBe(data.groups[g]);
    expect(data.groups.reach + data.groups.reviews + data.groups.none).toBe(data.scopeTotal);
    // The rate counts the first group only: a paper cited only by reviews is not in it.
    expect(data.groups.reach + data.groups.reviews).toBe(data.pubTotal);
    const beyond = reachBeyondTypes(tickedTypes(p));
    const reach = await open(links.group("reach"));
    expect(reach.data.pubs.every((r) => beyond.some((t) => r[t] > 0))).toBe(true);
    const reviews = await open(links.group("reviews"));
    expect(reviews.data.pubs.every((r) => r.review > 0 && beyond.every((t) => r[t] === 0))).toBe(true);
  });

  it("the split line: the reach group's two parts sum to it, each its list, under the ticked types (Paul, 2026-11-30)", async () => {
    const { p, data } = await open(qs);
    const links = reachLinks(p);
    const types = tickedTypes(p);
    expect(data.subs.gtp + data.subs.clinical).toBe(data.groups.reach);
    for (const sub of REACH_SUBS) {
      const list = await open(links.subgroup(sub));
      if (!hasReachSplit(types)) {
        // No split: the param is dropped and the link is the whole group.
        expect(list.p.sub).toBeNull();
        continue;
      }
      expect(list.data.pubs, sub).toHaveLength(data.subs[sub]);
      expect(list.data.pubMatched, sub).toBe(data.subs[sub]);
      expect(list.data.pubs.every((r) => reachSubOf(r, types) === sub), sub).toBe(true);
    }
  });

  it("the Publications tab: every cited paper, both groups", async () => {
    const { p, data } = await open(qs);
    expect(await listLength(reachLinks(p).cited())).toBe(data.pubTotal);
  });

  it("the cited-by filters: each ticked type's count is the rows its filter lists, overlapping by design", async () => {
    const { p, data } = await open(qs);
    for (const t of tickedTypes(p)) {
      const { p: q, data: list } = await open(reachLinks(p).citedBy(t));
      expect(list.pubs, t).toHaveLength(data.typePapers[t]);
      expect(list.pubMatched, t).toBe(data.typePapers[t]);
      expect(list.pubs.every((r) => r[t] > 0), t).toBe(true);
      // Sorted by that type's count, highest first.
      expect(q.sort).toBe(t);
      expect(list.pubs.map((r) => r[t])).toEqual([...list.pubs.map((r) => r[t])].sort((a, b) => b - a));
    }
  });

  it.each(REACH_TYPES)("papers cited by %s with only that type ticked (the Bibliometrics block's link)", async (t) => {
    const { p, data } = await open(qs);
    expect(await listLength(reachLinks(p).type(t))).toBe(data.typePapers[t]);
  });

  it("the three tabs", async () => {
    const { p, data } = await open(qs, ["publications", "documents", "people"]);
    const links = reachLinks(p);
    expect(await listLength(links.view("publications"))).toBe(data.pubTotal);
    expect(await listLength(links.view("documents"))).toBe(data.docAll);
    expect(await listLength(links.view("people"))).toBe(data.peopleTotal);
  });

  it("a Publications cell: the paper's citing documents of that type", async () => {
    const { p, data } = await open(`${qs}${qs ? "&" : ""}rev=1`);
    const types = tickedTypes(p);
    let checked = 0;
    for (const r of data.pubs) {
      for (const t of types) {
        if (r[t] === 0) continue;
        expect(await listLength(reachLinks(p).paperDocs(r.pmid, t)), `${r.pmid} ${t}`).toBe(r[t]);
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  it("a Publications Total: the paper's citing documents of every ticked type", async () => {
    const { p, data } = await open(`${qs}${qs ? "&" : ""}rev=1`);
    const types = tickedTypes(p);
    let checked = 0;
    for (const r of data.pubs) {
      const total = types.reduce((n, t) => n + r[t], 0);
      expect(await listLength(reachLinks(p).paperDocs(r.pmid, null)), r.pmid).toBe(total);
      checked += 1;
    }
    expect(checked).toBeGreaterThan(0);
  });

  it("a Citing documents row: the papers it cites", async () => {
    const { p, data } = await open(`${qs}${qs ? "&" : ""}view=documents`);
    expect(data.docs.length).toBeGreaterThan(0);
    for (const d of data.docs) {
      const link = reachLinks(p).docPapers(d.docId);
      expect(link).not.toBeNull();
      expect(await listLength(link!), `document ${d.docId}`).toBe(d.papers);
    }
  });

  it("Citing documents (spec G1): each type's header count is its list; the tab folds the reviews and lists the rest", async () => {
    const { p, data } = await open(`${qs}${qs ? "&" : ""}view=documents`);
    const types = tickedTypes(p);
    for (const t of types) {
      expect(await listLength(reachLinks(p).docType(t)), t).toBe(data.docTypes![t]);
      // A cited-by filter's list: that type alone.
      const { data: only } = await open(reachLinks(p).docType(t));
      expect(only.docs.every((d) => d.type === t), t).toBe(true);
    }
    expect(data.docAll).toBe(types.reduce((n, t) => n + data.docTypes![t], 0));
    // Folded while another type is ticked: no review listed, the others in the type order.
    const fold = types.includes("review") && types.some((t) => t !== "review");
    expect(data.docTotal).toBe(data.docAll! - (fold ? data.docTypes!.review : 0));
    expect(data.docs.some((d) => d.type === "review")).toBe(!fold && data.docTypes!.review > 0);
    const ranks = data.docs.map((d) => REACH_TYPE_ORDER.indexOf(d.type));
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
    // Unfolded (`rev=1`, the tab's link): every document.
    const { data: all } = await open(`${qs}${qs ? "&" : ""}view=documents&rev=1`);
    expect(all.docTotal).toBe(data.docAll);
  });

  it("Citing documents (spec G1): a row's Cites line names exactly the papers it counts, each opening that paper alone", async () => {
    const { p } = await open(`${qs}${qs ? "&" : ""}view=documents&rev=1`);
    const data = await loadReach(p, { views: ["documents"], limit: EVERYTHING, docCites: true });
    expect(data.docs.length).toBeGreaterThan(0);
    for (const d of data.docs) {
      expect(d.cites, `document ${d.docId}`).toHaveLength(d.papers);
      for (const c of d.cites!) {
        const { data: one } = await open(reachLinks(p).paper(c.pmid));
        expect(one.pubs.map((r) => r.pmid), `${d.docId} ${c.pmid}`).toEqual([c.pmid]);
      }
    }
  });

  it("People (spec G2): papers in scope, papers cited beyond reviews and each chip are the lists their links open", async () => {
    const { p, data } = await open(`${qs}${qs ? "&" : ""}view=people`);
    for (const r of data.people!) {
      expect(await listLength(reachLinks(p).personScope(r.cwid)), `${r.cwid} in scope`).toBe(r.scope);
      expect(await listLength(reachLinks(p).personBeyond(r.cwid)), `${r.cwid} beyond`).toBe(r.beyond);
      expect(r.beyond).toBeLessThanOrEqual(r.papers);
      expect(r.papers).toBeLessThanOrEqual(r.scope);
      for (const t of tickedTypes(p)) {
        if (r[t] === 0) continue;
        expect(await listLength(reachLinks(p).personCitedBy(r.cwid, t)), `${r.cwid} ${t}`).toBe(r[t]);
      }
    }
    // A cited-by filter lists only the people with a paper that type cites.
    for (const t of tickedTypes(p)) {
      const { data: only } = await open(`${qs}${qs ? "&" : ""}view=people&cby=${t}`);
      expect(only.people!.map((r) => r.cwid), t).toEqual(data.people!.filter((r) => r[t] > 0).map((r) => r.cwid));
      expect(only.peopleTotal).toBe(data.peopleTotal);
    }
  });

  it("the header's cited-by filters on Citing documents and People count the list they open there", async () => {
    for (const view of ["documents", "people"] as const) {
      const { p, data } = await open(`${qs}${qs ? "&" : ""}view=${view}`);
      for (const t of tickedTypes(p)) {
        const n = view === "documents" ? data.docTypes![t] : data.peopleByType![t];
        expect(await listLength(reachLinks(p).citedByHere(t)), `${view} ${t}`).toBe(n);
      }
    }
  });

  it("a People row: papers cited downstream, and one count per type", async () => {
    // The threshold of three would leave some of these views with nobody.
    const { p, data } = await open(`${qs}${qs ? "&" : ""}view=people`);
    for (const r of data.people!) {
      expect(r.papers).toBeGreaterThanOrEqual(MIN_REACH_PAPERS);
      expect(r.papers).toBeLessThanOrEqual(r.scope);
      for (const t of tickedTypes(p)) {
        expect(await listLength(reachLinks(p).personCitedBy(r.cwid, t)), `${r.cwid} ${t}`).toBe(r[t]);
      }
    }
  });
});

describe("the rule's edges", () => {
  it("the People columns are checked on a view where two people qualify", async () => {
    const { p, data } = await open("view=people&stage=any&own=in");
    expect(data.people!.map((r) => r.cwid)).toEqual(["aaa1001", "bbb1002"]);
    for (const r of data.people!) {
      expect(await listLength(reachLinks(p).personScope(r.cwid))).toBe(r.scope);
      expect(await listLength(reachLinks(p).personBeyond(r.cwid))).toBe(r.beyond);
      for (const t of REACH_TYPES) expect(await listLength(reachLinks(p).personCitedBy(r.cwid, t))).toBe(r[t]);
    }
  });

  it("a count's link drops the search and the every-publication listing, which no count is taken under", () => {
    const links = reachLinks(parse("q=kinase&show=all&stage=T0"));
    for (const link of [links.cited(), links.type("clinical"), links.personBeyond("aaa1001"), links.personCitedBy("aaa1001", "trial"), links.paperDocs("101", "trial")]) {
      expect(link).not.toContain("q=");
      expect(link).not.toContain("show=all");
    }
    expect(links.scope()).toContain("show=all");
  });

  it("a Citing documents count keeps the filters it was counted under, and is withheld when the URL can carry no more", async () => {
    // Under an existing document filter the count is of papers cited by both.
    const { p, data } = await open("view=documents&stage=any&doc=1");
    for (const d of data.docs) {
      const link = reachLinks(p).docPapers(d.docId)!;
      expect(parse(link).docs).toEqual([...new Set([1, d.docId])]);
      expect(await listLength(link)).toBe(d.papers);
    }
    const full = parse(Array.from({ length: MAX_DOC_FILTERS }, (_, i) => `doc=${i + 1}`).join("&"));
    expect(reachLinks(full).docPapers(1)).not.toBeNull();
    expect(reachLinks(full).docPapers(99)).toBeNull();
  });

  it("the tiles are folded from the rows the list is cut from", () => {
    const rows: ReachCounts[] = [
      { ...zeros(), clinical: 3 },
      { ...zeros(), policy: 1, patent: 2 },
      { ...zeros(), clinical: 1, trial: 1, review: 4 },
    ];
    const tiles = papersByType(rows);
    for (const t of REACH_TYPES) expect(tiles[t]).toBe(listedFor(rows, [t]).length);
    expect(tiles).toEqual({ clinical: 2, trial: 1, policy: 1, review: 1, patent: 1 });
    expect(listedFor(rows, ["trial", "patent"])).toHaveLength(2);
  });

  it("the every-publication listing: the cited ones first, in the chosen order, then the rest newest first, paged across both", async () => {
    const { data } = await open("show=all");
    expect(data.pubs).toHaveLength(data.scopeTotal);
    expect(data.pubs.find((r) => r.pmid === "108")).toMatchObject(zeros());
    expect(data.pubs.find((r) => r.pmid === "101")).toMatchObject({ clinical: 1, patent: 1 });
    const cited = data.pubs.slice(0, data.pubTotal);
    expect(cited.every((r) => tickedTypes(cur).some((t) => r[t] > 0))).toBe(true);
    expect(data.pubs.slice(data.pubTotal).every((r) => tickedTypes(cur).every((t) => r[t] === 0))).toBe(true);
    const page = calls().find((c) => c.text.includes("ORDER BY year DESC, p.pmid DESC"))!;
    expect(page.text).toContain("LIMIT ? OFFSET ?");
    expect(page.text).toContain("AND NOT (p.clinical_cite_count > 0");
    // A page across the seam: the last cited paper, then the first uncited ones.
    const { data: all } = await open("show=all");
    for (const [offset, limit] of [[0, 2], [all.pubTotal - 1, 3], [all.pubTotal + 1, 50]] as const) {
      const { p } = await open("show=all");
      const page = await loadReach(p, { views: ["publications"], limit, offset });
      expect(page.pubs.map((r) => r.pmid), `${offset}`).toEqual(all.pubs.slice(offset, offset + limit).map((r) => r.pmid));
    }
    h.queryRaw.mockClear();
    cur = { ...parse("show=all") };
    // Newest first, then the higher PMID: 114, 104, then 113 and 111.
    expect((await loadScopePage(cur, 2, 2)).map((r) => r.pmid)).toEqual(["113", "111"]);
    expect(await loadScopeTotal(cur)).toBe(9);
  });

  it("the Citing documents listing pages in SQL, total, per-type counts and page from one evaluation of the grouping", async () => {
    cur = { ...parse("view=documents&stage=any") };
    const first = await loadReachDocs(cur, 3, 0);
    const rest = await loadReachDocs(cur, EVERYTHING, 3);
    expect(first.rows).toHaveLength(3);
    expect(rest.total).toBe(first.total);
    expect(rest.byType).toEqual(first.byType);
    expect(first.rows.length + rest.rows.length).toBe(first.total);
    expect(new Set([...first.rows, ...rest.rows].map((d) => `${d.level}:${d.docId}`)).size).toBe(first.total);
    // Each type's count is its rows; the total is theirs summed.
    for (const t of REACH_TYPES) expect([...first.rows, ...rest.rows].filter((d) => d.type === t), t).toHaveLength(first.byType[t]);
    // Two pages, two queries: the counts rode on the rows.
    expect(calls()).toHaveLength(2);
    const page = calls()[0];
    expect(page.text).toContain("SELECT x.level, x.unit, x.papers, x.rep, x.docs_clinical");
    expect(page.text).toContain("WHERE x.trank IN (0,1,2,3,4) ORDER BY x.papers DESC, NULLIF(SUBSTRING(x.rep, 2, 4), '9999') DESC, x.rep LIMIT ? OFFSET ?");
    // A page past the end has no row to carry the counts, so they are counted on their own.
    h.queryRaw.mockClear();
    expect(await loadReachDocs(cur, 3, 9000)).toEqual({ total: first.total, byType: first.byType, matched: null, rows: [] });
    expect(calls().map((c) => c.text.trim().slice(0, 24))).toEqual(["SELECT x.level, x.unit, ", "SELECT g.level AS level,"]);
    expect(await loadReachDocTypeCounts(cur)).toEqual(first.byType);
    // Listing some types: the others are left out of the page and the total, not of the counts.
    const some = await loadReachDocs(cur, EVERYTHING, 0, { list: ["clinical", "patent"] });
    expect(some.byType).toEqual(first.byType);
    expect(some.total).toBe(first.byType.clinical + first.byType.patent);
    expect(some.rows.every((d) => d.type === "clinical" || d.type === "patent")).toBe(true);
    // Grouped: the types in REACH_TYPE_ORDER, each in the chosen order.
    const grouped = await loadReachDocs(cur, EVERYTHING, 0, { grouped: true });
    const ranks = grouped.rows.map((d) => REACH_TYPE_ORDER.indexOf(d.type));
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
    for (const t of REACH_TYPES) {
      const papers = grouped.rows.filter((d) => d.type === t).map((d) => d.papers);
      expect(papers, t).toEqual([...papers].sort((a, b) => b - a));
    }
    // Newest and Oldest by the document's year.
    for (const [docSort, dir] of [["recent", -1], ["oldest", 1]] as const) {
      cur = { ...parse(`view=documents&stage=any&dsort=${docSort}`) };
      const years = (await loadReachDocs(cur, EVERYTHING, 0)).rows.map((d) => d.year ?? 0);
      expect(years, docSort).toEqual([...years].sort((a, b) => dir * (a - b)));
    }
    // Nothing matches: one more query for the counts, all zero.
    h.queryRaw.mockClear();
    cur = { ...parse("view=documents&from=2090") };
    expect(await loadReachDocs(cur, 3, 0)).toEqual({ total: 0, byType: { clinical: 0, trial: 0, policy: 0, review: 0, patent: 0 }, matched: null, rows: [] });
    expect(calls()).toHaveLength(2);
  });

  it("the Citing documents search: the title or the id exactly, in the same one evaluation; it narrows the list and its total, not the types' own counts", async () => {
    const all = (await open("view=documents&stage=any&rev=1")).data;
    expect(all.docTypesMatched).toBeNull();
    h.queryRaw.mockClear();
    // A title match, whatever the case: the guideline (one row for its two journals) and the registered study.
    const { p, data } = await open("view=documents&stage=any&q=EXAMPLE+g");
    expect(data.docs.map((d) => d.type)).toEqual(["policy"]);
    expect(data.docTotal).toBe(1);
    expect(data.docTypesMatched).toEqual({ clinical: 0, trial: 0, policy: 1, review: 0, patent: 0 });
    // The cited-by filters' counts and the tab's own link drop the search: they stay every document's.
    expect(data.docTypes).toEqual(all.docTypes);
    expect(data.docAll).toBe(all.docAll);
    // Still one evaluation of the grouping, the search bound, never spliced.
    const grouped = calls().filter((c) => c.text.includes("FROM publication_citing_document") || c.text.includes("JOIN publication_citing_document l ON l.pmid = ok.pmid"));
    const listing = calls().filter((c) => c.text.includes("SELECT x.level, x.unit, x.papers, x.rep"));
    expect(listing).toHaveLength(1);
    expect(listing[0].text).not.toContain("EXAMPLE");
    expect(listing[0].values).toContain("%EXAMPLE g%");
    expect(listing[0].text).toContain("AND x.hit = 1 ORDER BY");
    expect(grouped.length).toBeGreaterThan(0);
    // A matching row keeps every paper it cites: the search narrows rows, not what a row counts.
    const guideline = all.docs.find((d) => d.type === "policy")!;
    expect(data.docs[0].papers).toBe(guideline.papers);
    expect(await listLength(reachLinks(p).docPapers(data.docs[0].docId)!)).toBe(data.docs[0].papers);
    // A search lists its matches of every type: the systematic reviews are not folded away.
    const reviews = (await open("view=documents&stage=any&q=systematic")).data;
    expect(reviews.docs.map((d) => d.type)).toEqual(["review"]);
    expect(reviews.docTotal).toBe(1);
    // The id exactly, not a part of it: x9 is the second invention, and "x" alone is nobody's id.
    const byId = (await open("view=documents&stage=any&q=x9")).data;
    expect(byId.docs.map((d) => [d.type, d.docId])).toEqual([["patent", 9]]);
    expect((await open("view=documents&stage=any&q=x")).data.docs.map((d) => d.type).sort()).toEqual(
      all.docs.filter((d) => /x/i.test(fx.docs.find((f) => f.id === d.docId)!.title)).map((d) => d.type).sort(),
    );
    // A family member's number finds the invention: x8 is the application of the grant the row shows.
    const family = (await open("view=documents&stage=any&q=x8")).data;
    expect(family.docs).toHaveLength(1);
    expect(family.docs[0].unit).toBe("fam-1");
    // With a cited-by filter the matches are that type's alone, and the header's link under a search is this list.
    for (const t of REACH_TYPES) {
      const typed = await open(`view=documents&stage=any&q=example&cby=${t}`);
      expect(typed.data.docs.every((d) => d.type === t), t).toBe(true);
      expect(typed.data.docTotal, t).toBe((await open("view=documents&stage=any&q=example")).data.docTypesMatched![t]);
      expect(typed.data.docs, t).toHaveLength(typed.data.docTotal!);
    }
    // Nothing matches: no row, the types' counts counted on their own, the matches all zero.
    const none = (await open("view=documents&stage=any&q=zzzz")).data;
    expect(none.docs).toEqual([]);
    expect(none.docTotal).toBe(0);
    expect(none.docTypesMatched).toEqual({ clinical: 0, trial: 0, policy: 0, review: 0, patent: 0 });
    expect(none.docTypes).toEqual(all.docTypes);
    // A page past the end still knows how many match.
    cur = { ...parse("view=documents&stage=any&q=example") };
    const past = await loadReachDocs(cur, 3, 9000, { q: "example" });
    expect(past.rows).toEqual([]);
    expect(past.total).toBe((await loadReachDocs(cur, EVERYTHING, 0, { q: "example" })).rows.length);
    expect(past.total).toBeGreaterThan(0);
    // The search is the Citing documents tab's: typed on another tab it does not touch this listing.
    const other = (await open("stage=any&q=101", ["publications", "documents"])).data;
    expect(other.docTypesMatched).toBeNull();
    expect(other.docTotal).toBe(all.docTotal);
  });

  it("the ids a typed id may stand for: itself, a PMID with its prefix, a patent number as the page shows it", () => {
    expect(docIdForms(" NCT00000003 ")).toEqual(["NCT00000003"]);
    expect(docIdForms("PMID: 90000001")).toEqual(["90000001"]);
    expect(docIdForms("US90000001B2")).toEqual(["US90000001B2", "us-90000001-b2"]);
    expect(docIdForms("US 90,000,001 B2")).toEqual(["US 90,000,001 B2", "us-90000001-b2"]);
    expect(docIdForms("USRE90001E1")).toEqual(["USRE90001E1", "us-re90001-e1"]);
    // A pre-grant publication: eleven digits shown, ten stored.
    expect(docIdForms("US20240123456A1")).toEqual(["US20240123456A1", "us-20240123456-a1", "us-2024123456-a1"]);
    expect(docIdForms("us-90000001-b2")).toEqual(["us-90000001-b2"]);
    // Digits alone are still an id of their own, exactly: a PMID is found as before.
    expect(docIdForms("90000001")).toEqual(["90000001"]);
  });

  it("a patent number typed without its kind code matches the start of the stored id; anything else stays exact", async () => {
    expect(docIdPrefixes("US90000001")).toEqual(["us-90000001-"]);
    expect(docIdPrefixes(" us 90,000,001 ")).toEqual(["us-90000001-"]);
    expect(docIdPrefixes("US-90000001")).toEqual(["us-90000001-"]);
    expect(docIdPrefixes("USRE90001")).toEqual(["us-re90001-"]);
    // Without "US": seven digits or more.
    expect(docIdPrefixes("90000001")).toEqual(["us-90000001-"]);
    expect(docIdPrefixes("9000001")).toEqual(["us-9000001-"]);
    expect(docIdPrefixes("900001")).toEqual([]);
    // A pre-grant publication: eleven digits typed, ten stored.
    expect(docIdPrefixes("US20240123456")).toEqual(["us-20240123456-", "us-2024123456-"]);
    // With its kind code it is matched exactly (`docIdForms`), and nothing else is a patent number.
    for (const q of ["US90000001B2", "us-90000001-b2", "NCT00000003", "PMID: 90000001", "NBK90001", "kinase", "x9", ""]) {
      expect(docIdPrefixes(q), q).toEqual([]);
    }
    // The search binds each start as a LIKE pattern after the exact ids; with none, the test is as it was.
    const searchOf = async (q: string) => {
      h.queryRaw.mockClear();
      await open(`view=documents&stage=any&q=${encodeURIComponent(q)}`);
      const c = calls().find((x) => x.text.includes("d.title LIKE ?"))!;
      return { test: /MAX\(\(d\.title.*?\)\)(?= AS hit\b)/.exec(c.text)![0], values: c.values.slice(0, 4) };
    };
    expect((await searchOf("US90000001")).test).toBe("MAX((d.title LIKE ? OR d.external_id IN (?) OR d.external_id LIKE ?))");
    expect((await searchOf("US90000001")).values.slice(0, 3)).toEqual(["%US90000001%", "US90000001", "us-90000001-%"]);
    expect((await searchOf("90000001")).values.slice(0, 3)).toEqual(["%90000001%", "90000001", "us-90000001-%"]);
    expect((await searchOf("US20240123456")).values).toEqual(["%US20240123456%", "US20240123456", "us-20240123456-%", "us-2024123456-%"]);
    for (const q of ["US90000001B2", "NCT00000003", "PMID: 90000001", "x9"]) {
      expect((await searchOf(q)).test, q).toMatch(/^MAX\(\(d\.title LIKE \? OR d\.external_id IN \((\?,?)+\)\)\)$/);
    }
  });

  it("the Criteria sheet names the search by the tab it was typed on", () => {
    const row = (qs: string) => describeReachCriteria({ ...parse(qs) }, new Date(0)).filter(([k]) => k.startsWith("Search"));
    expect(row("q=kinase")).toEqual([["Search (papers)", "kinase"]]);
    expect(row("view=documents&q=NCT00000003")).toEqual([["Search (citing documents)", "NCT00000003"]]);
    expect(row("view=people&q=example")).toEqual([["Search (people)", "example"]]);
    expect(row("view=documents")).toEqual([]);
    // The Order row says "papers" too: the tab is Publications, the rows are papers.
    const order = describeReachCriteria({ ...parse("") }, new Date(0)).find(([k]) => k === "Order")![1];
    expect(order).toMatch(/^[^;]+ \(papers\); [^;]+ \(citing documents\); [^;]+ \(people\)$/);
  });

  it("a stale own-work flag on a ranked document is not own work: the policy count, its list and the document's papers agree", async () => {
    // A clinical article sharing an author with the paper was flagged, then PubMed typed it as a
    // guideline: the document moved level and the link kept its flag. `guideline_count` counts it.
    fx.pubs = [...PUBS, { pmid: "115", year: 2022, stage: "T0", confidence: "high", authors: [{ cwid: "aaa1001", position: "first" }], links: [{ doc: 4, own: true }] }];
    try {
      for (const own of ["", "&own=in"]) {
        const { p, data } = await open(`stage=T0&stage=T1&from=2020${own}`);
        const row = data.pubs.find((r) => r.pmid === "115")!;
        expect(row.policy).toBe(1);
        // The cell's fallback list, the document's own row, and the papers that row opens.
        expect(await listLength(reachLinks(p).paperDocs("115", "policy"))).toBe(row.policy);
        const docs = await open(`view=documents&stage=T0&stage=T1&from=2020&ctype=policy${own}`);
        const guideline = docs.data.docs.find((d) => d.level === "guideline")!;
        expect(guideline.papers).toBe(2);
        expect(await listLength(reachLinks(docs.p).docPapers(guideline.docId)!)).toBe(guideline.papers);
      }
      // Counting own work changes nothing at a level that has none.
      const out = await open("view=documents&ctype=policy&stage=any");
      const incl = await open("view=documents&ctype=policy&stage=any&own=in");
      expect(incl.data.docTotal).toBe(out.data.docTotal);
    } finally {
      fx.pubs = PUBS;
    }
  });

  it("People sorts (spec G2): beyond reviews by default, Highest share with under 10 in scope last, a type, the name", () => {
    const row = (cwid: string, scope: number, beyond: number, over: Partial<ReachPersonRow> = {}): ReachPersonRow => ({
      cwid,
      name: `Person ${cwid}`,
      title: null,
      orgUnit: null,
      personType: "",
      institution: "",
      papers: beyond + 1,
      scope,
      beyond,
      ...zeros(),
      ...over,
    });
    const rows = [row("a", 40, 8), row("b", 9, 9), row("c", 12, 6, { trial: 3 }), row("d", 10, 2, { trial: 5 })];
    const order = (sort: Parameters<typeof sortReachPeople>[1]) => sortReachPeople(rows, sort).map((r) => r.cwid);
    expect(order("beyond")).toEqual(["b", "a", "c", "d"]);
    // c 50%, a 20%, d 20% (ties by papers beyond reviews), then b with 9 in scope, though all 9 are.
    expect(order("share")).toEqual(["c", "a", "d", "b"]);
    expect(order("trial")).toEqual(["d", "c", "b", "a"]);
    expect(order("name")).toEqual(["a", "b", "c", "d"]);
    expect(reachPersonShare(rows[1])).toBeNull();
    expect(reachPersonShare(rows[3])).toBe(0.2);
    expect(REACH_PEOPLE_SORT_ORDER).toEqual(["beyond", "share", ...REACH_TYPE_ORDER, "name"]);
  });

  // Shared reach, and Connections before it, are retired (Paul, 2026-11-30); links to them still land.
  it("an old Shared reach or Connections link opens Publications, and its retired params are dropped", () => {
    const retired = ["view", "min", "focus", "fp", "xsort", "with", "dir"];
    for (const view of ["shared", "connections"]) {
      const p = parse(
        `view=${view}&person=aaa1001&stage=any&cby=trial&min=2&focus=bbb1002&fp=aaa1001&xsort=clinical&with=bbb1002&dir=cites`,
      );
      expect(p, view).toMatchObject({ view: "publications", people: ["aaa1001"], stages: [], cby: "trial" });
      const qs = new URLSearchParams(reachQueryString(p));
      expect(retired.filter((k) => qs.has(k)), view).toEqual([]);
      expect(parse(qs.toString()), view).toEqual(p);
    }
    // Only retired view state on the URL: still bare, so the bare URL's defaults apply.
    expect(parse("view=shared&xsort=trial&min=3")).toEqual(parse(""));
    expect(parse("view=connections&with=bbb1002")).toEqual(parse(""));
    // A stray `xsort` on a live view is ignored.
    expect(parse("view=people&xsort=trial")).toEqual(parse("view=people"));
    expect(parse("stage=T2&xsort=shared")).toEqual(parse("stage=T2"));
  });

  it("the People view sorts by psort, and a cited-by link from People sorts by its type unless an order was chosen", async () => {
    const { p, data } = await open("view=people&stage=any&own=in&psort=name");
    expect(data.people!.map((r) => r.name)).toEqual([...data.people!.map((r) => r.name)].sort((a, b) => a.localeCompare(b)));
    // A chosen order stays; the default, or the order the last filter brought, gives way to the type's.
    expect(parse(reachLinks(p).citedByHere("trial"))).toMatchObject({ view: "people", cby: "trial", peopleSort: "name" });
    expect(parse(reachLinks(parse("view=people")).citedByHere("trial"))).toMatchObject({ view: "people", cby: "trial", peopleSort: "trial" });
    expect(parse(reachLinks(parse("view=people&cby=patent&psort=patent")).citedByHere("trial")).peopleSort).toBe("trial");
    expect(parse(reachLinks(parse("view=documents")).citedByHere("trial"))).toMatchObject({ view: "documents", cby: "trial", showReviews: false });
    expect(parse(reachLinks(parse("view=publications")).citedByHere("trial"))).toMatchObject({ view: "publications", cby: "trial", sort: "trial" });
    // A cited-by filter on Citing documents: one flat list, not grouped.
    h.queryRaw.mockClear();
    await open("view=documents&stage=any&cby=clinical");
    const listing = calls().find((c) => c.text.includes("SELECT x.level, x.unit"))!;
    expect(listing.text).toContain("WHERE x.trank IN (3) ORDER BY x.papers DESC");
  });

  it("the header's filters keep a chosen Publications order; only the order a cited-by filter brought goes with it", () => {
    // Chosen: kept by a group, a part of the group and a cited-by filter.
    const chosen = reachLinks(parse("sort=year"));
    for (const link of [chosen.group("reviews"), chosen.subgroup("gtp"), chosen.citedBy("trial"), chosen.citedByHere("trial")]) {
      expect(parse(link).sort, link).toBe("year");
    }
    // A type's order chosen with no filter on is a choice too.
    expect(parse(reachLinks(parse("sort=patent")).citedBy("trial")).sort).toBe("patent");
    expect(parse(reachLinks(parse("sort=patent")).group("reach")).sort).toBe("patent");
    // The default gives way to the filter's type, and that order moves with the filter and leaves with it.
    expect(parse(reachLinks(parse("")).citedBy("trial")).sort).toBe("trial");
    const filtered = reachLinks(parse("cby=trial&sort=trial"));
    expect(parse(filtered.citedBy("patent")).sort).toBe("patent");
    expect(parse(filtered.group("reach")).sort).toBe("reach");
    expect(parse(reachLinks(parse("cby=trial&sort=year")).group("reach")).sort).toBe("year");
  });

  it("a tab link keeps the cited-by filter and drops the search, and still opens the list its tab counts", async () => {
    for (const view of ["publications", "documents", "people"] as const) {
      const { p, data } = await open(`view=${view}&stage=any&own=in&cby=clinical&q=101`, ["publications", "documents", "people"]);
      const links = reachLinks(p);
      for (const v of ["publications", "documents", "people"] as const) {
        expect(parse(links.view(v)), `${view} to ${v}`).toMatchObject({ view: v, cby: "clinical", q: "", showReviews: false });
      }
      // What each tab shows under the filter: the papers it cites, its documents, the people with one.
      expect(await listLength(links.view("publications"))).toBe(data.typePapers.clinical);
      expect(await listLength(links.view("documents"))).toBe(data.docTypes!.clinical);
      expect(await listLength(links.view("people"))).toBe(data.peopleByType!.clinical);
    }
    // The open Publications tab is the list on the page: the pager's total, folded or not.
    for (const qs of ["stage=any", "stage=any&rev=1", "stage=any&grp=reviews", "stage=any&show=all", "stage=any&cby=review&sort=review"]) {
      const { p, data } = await open(qs);
      expect(await listLength(reachQueryString(p)), qs).toBe(data.pubMatched);
    }
    const folded = (await open("stage=any&ctype=policy&ctype=review")).data;
    expect(folded.pubMatched).toBe(folded.groups.reach);
    expect(folded.pubTotal).toBe(folded.groups.reach + folded.groups.reviews);
    expect(folded.groups.reviews).toBeGreaterThan(0);
  });

  it("a row's citing documents of one type: narrowed by the cited-by filter, the Citing type filter untouched, the same documents", async () => {
    const { p, data } = await open("stage=any&rev=1");
    let checked = 0;
    for (const r of data.pubs) {
      for (const t of tickedTypes(p)) {
        if (r[t] === 0) continue;
        const link = reachLinks(p).paperDocs(r.pmid, t);
        expect(parse(link)).toMatchObject({ view: "documents", pmid: r.pmid, cby: t, ctypes: p.ctypes });
        const byFilter = (await open(link)).data.docs.map((d) => `${d.level}|${d.unit}`).sort();
        // What the link used to do: that type ticked alone.
        const byType = (await open(reachQueryString(p, { view: "documents", pmid: r.pmid, ctypes: [t], q: "" }))).data.docs.map((d) => `${d.level}|${d.unit}`).sort();
        expect(byFilter, `${r.pmid} ${t}`).toEqual(byType);
        expect(byFilter, `${r.pmid} ${t}`).toHaveLength(r[t]);
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(0);
    // A narrower Citing type filter stays as the reader set it.
    const narrow = parse("stage=any&ctype=trial&ctype=clinical");
    expect(parse(reachLinks(narrow).paperDocs("101", "trial"))).toMatchObject({ cby: "trial", ctypes: ["clinical", "trial"] });
  });

  it("under a search each group's matched count is the length of the search narrowed to that group", async () => {
    const { p, data } = await open("stage=any&rev=1&q=101");
    expect(data.pubGroupsMatched).not.toBeNull();
    const matched = data.pubGroupsMatched!;
    expect(matched.reach + matched.reviews).toBe(data.pubMatched);
    expect(matched.reach + matched.reviews).toBeLessThan(data.groups.reach + data.groups.reviews);
    for (const g of ["reach", "reviews"] as const) {
      expect(await listLength(reachQueryString(p, { grp: g, showReviews: false })), g).toBe(matched[g]);
    }
    // No search: the headers keep the group totals.
    expect((await open("stage=any&rev=1")).data.pubGroupsMatched).toBeNull();
  });

  it("the strip reports how many years the selection holds, so a cut can be said", async () => {
    const { data } = await open("stage=any&basis=cy");
    expect(data.byYear!.length).toBeGreaterThan(1);
    expect(data.byYearTotal).toBe(data.byYear!.length);
    expect((await open("stage=any&basis=fy")).data.byYearTotal).toBeNull();
    // Fourteen years in scope: the strip keeps the last ten, and says how many there were.
    const saved = fx.pubs;
    fx.pubs = Array.from({ length: 14 }, (_, i) => ({ ...PUBS[0], pmid: String(900 + i), year: 2010 + i }));
    const cut = (await open("stage=any&basis=cy")).data;
    fx.pubs = saved;
    expect([cut.byYear!.length, cut.byYearTotal, cut.byYear![0].year]).toEqual([REACH_STRIP_YEARS, 14, 2014]);
  });

  it("the About text's People sentence states the lib's threshold and default order", () => {
    const about = REPORT_META_DEFAULTS["27"].descriptionHtml!;
    expect(MIN_REACH_PAPERS).toBe(3);
    expect(about).toContain(
      "lists people with at least three of them cited downstream by a checked type, those with the most papers cited beyond reviews first.",
    );
    expect(about).not.toContain("ordered by count");
    expect(parse("view=people").peopleSort).toBe("beyond");
    expect(REACH_PEOPLE_SORT_LABEL.beyond).toBe("Most papers cited beyond reviews");
  });

  it("the People tab counts everyone listed, whatever the search, because its link drops the search", async () => {
    const { p, data } = await open("view=people&stage=any&own=in&q=ben");
    expect(data.people!.map((r) => r.cwid)).toEqual(["bbb1002"]);
    expect(data.peopleTotal).toBe(2);
    expect(reachLinks(p).view("people")).not.toContain("q=");
    expect(await listLength(reachLinks(p).view("people"))).toBe(data.peopleTotal);
    expect((await open("stage=any")).data.peopleTotal).toBeNull();
  });
});

describe("the publication modal", () => {
  it("a publication taken down is one the modal will not open", async () => {
    expect((await loadModalHidden([])).size).toBe(0);
    expect(h.suppressions).not.toHaveBeenCalled();
    expect([...(await loadModalHidden(["101", "102"]))]).toEqual([]);
    h.suppressions.mockResolvedValue([{ entityId: "102", contributorCwid: null }]);
    expect([...(await loadModalHidden(["101", "102"]))]).toEqual(["102"]);
  });
});

describe("systematic reviews are a citing type of their own (plan decision 10)", () => {
  it("the two ranked types split report 24's four levels between them, with nothing in both", () => {
    expect(REACH_LEVELS.policy).toEqual(["authority", "guideline", "consensus"]);
    expect(REACH_LEVELS.review).toEqual(["review"]);
    expect([...REACH_LEVELS.policy, ...REACH_LEVELS.review].sort()).toEqual([...POLICY_LEVELS].sort());
    expect(REACH_TYPES).toEqual(["clinical", "trial", "policy", "review", "patent"]);
    expect(REACH_TYPE_LABEL.review).toBe("Systematic reviews");
    expect(reachTypeOfLevel("review")).toBe("review");
    for (const l of REACH_LEVELS.policy) expect(reachTypeOfLevel(l)).toBe("policy");
  });

  it("Guidelines and policy counts no systematic review, and Systematic reviews counts nothing else", async () => {
    for (const own of ["", "&own=in"]) {
      for (const [t, levels] of [["policy", REACH_LEVELS.policy], ["review", REACH_LEVELS.review]] as const) {
        const { data } = await open(`view=documents&stage=any&ctype=${t}${own}`);
        expect(data.docs.length, t).toBeGreaterThan(0);
        for (const d of data.docs) {
          expect(levels as readonly string[], `${t} ${d.level}`).toContain(d.level);
          expect(d.type).toBe(t);
        }
      }
    }
    // The per-paper counts, against the fixture: 102 has one guideline (in two journals) and one review.
    const { data } = await open("stage=any");
    const r102 = data.pubs.find((r) => r.pmid === "102")!;
    expect([r102.policy, r102.review]).toEqual([1, 1]);
  });

  it("a paper cited only by a systematic review is under Systematic reviews and not under Guidelines and policy", async () => {
    // Reviews alone ticked: every cited paper is in the reviews-only group, listed once unfolded.
    const reviews = await open("ctype=review&rev=1");
    const policy = await open("ctype=policy");
    expect(reviews.data.pubs.map((r) => r.pmid)).toContain("111");
    expect(policy.data.pubs.map((r) => r.pmid)).not.toContain("111");
    expect(reviews.data.typePapers).toEqual(policy.data.typePapers);
    expect(reviews.data.typePapers).toMatchObject({ policy: 1, review: 2 });
    // Its Systematic reviews cell opens a list of one review; no Guidelines and policy cell has a count.
    const row = reviews.data.pubs.find((r) => r.pmid === "111")!;
    expect(row).toMatchObject({ policy: 0, review: 1 });
    expect(await listLength(reachLinks(reviews.p).paperDocs("111", "review"))).toBe(1);
    expect(await listLength(reachLinks(reviews.p).paperDocs("111", "policy"))).toBe(0);
  });

  it("an old link's ctype=policy still opens, and now means guidelines and policy without reviews", async () => {
    const old = parse("ctype=policy&stage=T0&stage=T1&from=2020");
    expect(old.ctypes).toEqual(["policy"]);
    expect(tickedTypes(old)).toEqual(["policy"]);
    expect(reachQueryString(old)).toBe("type=full_time_faculty&stage=T0&stage=T1&ctype=policy&basis=cy&from=2020");
    const { data } = await open("ctype=policy&stage=T0&stage=T1&from=2020");
    expect(data.pubs.map((r) => r.pmid)).toEqual(["102"]);
    // `review` is a value of its own and round-trips; no ctype is all five.
    const both = parse("ctype=review&ctype=policy");
    expect(both.ctypes).toEqual(["policy", "review"]);
    expect(parse(reachQueryString(both))).toEqual(both);
    expect(tickedTypes(parse())).toEqual(REACH_TYPES);
    expect(reachChips({ ...parse("ctype=review") }).find((c) => c.group === "Citing type")).toMatchObject({
      value: "Systematic reviews",
    });
  });

  it("every Systematic reviews link round-trips, and its count is the length of its list", async () => {
    for (const qs of ["", "stage=any", "stage=any&own=in", "ctype=review&stage=any", "view=people&stage=any&own=in"]) {
      const { p, data } = await open(qs);
      const links = reachLinks(p);
      const roundTrips = (link: string) => expect(reachQueryString(parse(link))).toBe(link);
      roundTrips(links.type("review"));
      expect(parse(links.type("review")).ctypes).toEqual(["review"]);
      expect(await listLength(links.type("review")), `${qs} tile`).toBe(data.typePapers.review);
      if (p.view === "publications") {
        for (const r of data.pubs.filter((x) => x.review > 0)) {
          roundTrips(links.paperDocs(r.pmid, "review"));
          expect(await listLength(links.paperDocs(r.pmid, "review")), `${qs} ${r.pmid}`).toBe(r.review);
        }
      } else {
        for (const r of data.people!) {
          roundTrips(links.personCitedBy(r.cwid, "review"));
          expect(await listLength(links.personCitedBy(r.cwid, "review")), `${qs} ${r.cwid}`).toBe(r.review);
        }
      }
    }
    // A systematic review's Citing documents row, and the papers it opens.
    const { p, data } = await open("view=documents&stage=any&ctype=review");
    const review = data.docs.find((d) => d.level === "review")!;
    expect(review.papers).toBe(2);
    expect((await withReachDocDetails([review]))[0].kind).toBe("Systematic review");
    const link = reachLinks(p).docPapers(review.docId)!;
    expect(reachQueryString(parse(link))).toBe(link);
    expect(await listLength(link)).toBe(review.papers);
  });

  it("reads the review rollup on its own, and the review level alone, in SQL", async () => {
    await open("view=documents&ctype=review");
    const docs = calls().find((c) => c.text.includes("GROUP BY d.level, unit"))!;
    expect(docs.text).toContain("WHERE (p.review_count > 0) AND");
    expect(docs.text).toContain("WHERE d.level IN (?)");
    expect(docs.values).toContain("review");
    expect(docs.values).not.toContain("guideline");
    h.queryRaw.mockClear();
    await open("view=documents&ctype=policy");
    const policy = calls().find((c) => c.text.includes("GROUP BY d.level, unit"))!;
    expect(policy.text).toContain("WHERE ((p.authority_count + p.guideline_count + p.consensus_count) > 0) AND");
    expect(policy.text).not.toContain("review_count");
    expect(policy.values).not.toContain("review");
  });
});

describe("access: open to every unit, landing on your own", () => {
  /** A unit filter in the URL (the fixture's department N1); the viewer plays no part. */
  const filtered = async (qs = "") => {
    cur = await resolveReachParams(parse(`unit=dept:N1${qs ? `&${qs}` : ""}`));
    return cur;
  };
  /** Every query either carries the URL's department, or reads citing-document facts alone, or
   *  reads by PMID the papers (their authors, links, areas) already listed under the filters. */
  const expectEveryQueryFiltered = (listed: readonly string[] = []) => {
    let filteredQueries = 0;
    for (const { text, values } of calls()) {
      if (
        text.includes("ROW_NUMBER() OVER (PARTITION BY l.pmid") ||
        text.includes("MAX(pt.score) AS score") ||
        text.includes("ORDER BY p.pmid, pa.position")
      ) {
        const pmids = values.filter((v) => typeof v === "string" && /^\d+$/.test(v));
        expect(pmids.length, text).toBeGreaterThan(0);
        for (const v of pmids) expect(listed, text).toContain(v);
      } else if (readsPeopleOrPapers(text)) {
        expect(text, text).toContain("s.dept_code IN (?)");
        expect(values, text).toContain("N1");
        filteredQueries += 1;
      } else {
        expect(text, text).toMatch(/ FROM citing_document d WHERE d\.id IN /);
        expect(text, text).not.toContain("publication_citing_document");
      }
    }
    return filteredQueries;
  };

  it("no viewer narrows a query: a unit administrator's bare view reads every unit", async () => {
    h.manageable.mockResolvedValue(units({ departments: [{ code: "N2" }] }));
    await open("");
    for (const { text } of calls()) expect(text).not.toMatch(/dept_code|1 = 0/);
    expect(h.manageable).not.toHaveBeenCalled();
  });

  it("a unit in the URL is that unit, whoever asks: another department's papers and people are listed", async () => {
    h.manageable.mockResolvedValue(units({ departments: [{ code: "N1" }] }));
    const { data, p } = await open("unit=dept:N2&stage=any&view=people&own=in", ["publications", "people"]);
    // Ben's papers only: 102 (middle), 106, 113, 114.
    expect(data.pubs.map((r) => r.pmid).sort()).toEqual(["102", "106", "113", "114"]);
    expect(data.people!.map((r) => r.cwid)).toEqual(["bbb1002"]);
    // On a shared paper every WCM author is read; the unit filter picks the matched ones.
    const rows = await withReachPublicationDetails(p, data.pubs);
    const shared = rows.find((r) => r.pmid === "102")!;
    expect(shared.authors.map((a) => a.cwid).sort()).toEqual(["aaa1001", "bbb1002"]);
    expect(shared.matched).toEqual(["bbb1002"]);
  });

  it.each([
    ["the default page", ""],
    ["all three views with a search", "q=101&stage=any"],
    ["own work included", "own=in"],
    ["a paper and a citing document", "pmid=101&doc=1&stage=any"],
    ["every publication in scope", "show=all"],
  ])("every query carries the unit filter: %s", async (_what, qs) => {
    const p = await filtered(qs);
    h.queryRaw.mockClear();
    const data = await loadReach(p, { views: ["publications", "documents", "people"], limit: EVERYTHING });
    await withReachPublicationDetails(p, data.pubs);
    expect(expectEveryQueryFiltered(data.pubs.map((r) => r.pmid))).toBeGreaterThanOrEqual(5);
  });

  it("the bare-URL landing: departments, divisions and centers as `unit`, all of them together", async () => {
    h.manageable.mockResolvedValue(units({ departments: [{ code: "N1" }] }));
    const one = await reachLanding(ADMIN);
    // The report's own defaults (never bare again), plus the unit.
    expect(one).toBe(reachQueryString({ ...parse(), units: ["dept:N1"] }));
    expect(new URLSearchParams(one!).getAll("unit")).toEqual(["dept:N1"]);
    expect(parse(one!)).toEqual({ ...parse(), units: ["dept:N1"] });

    h.manageable.mockResolvedValue(
      units({ departments: [{ code: "N1" }, { code: "N2" }], divisions: [{ code: "D5" }], centers: [{ code: "C7" }] }),
    );
    const many = parse((await reachLanding(ADMIN))!);
    expect(many.units).toEqual(["dept:N1", "dept:N2", "div:D5", "center:C7"]);
    expect(many.insts).toEqual([]);
    // OR-ed: the fixture's two departments together are everyone in either.
    const both = await open(reachQueryString({ ...many, units: ["dept:N1", "dept:N2"], stages: [] }));
    const n1 = await open("unit=dept:N1&stage=any");
    const n2 = await open("unit=dept:N2&stage=any");
    expect(both.data.scopeTotal).toBeGreaterThan(Math.max(n1.data.scopeTotal, n2.data.scopeTotal));
  });

  it("the bare-URL landing, institution grants: `inst`, however many (they are OR-ed)", async () => {
    h.manageable.mockResolvedValue(units({ institutions: [{ code: "INST2" }] }));
    const qs = await reachLanding(ADMIN);
    expect(new URLSearchParams(qs!).getAll("inst")).toEqual(["INST2"]);
    expect(new URLSearchParams(qs!).getAll("unit")).toEqual([]);
    const p = parse(qs!);
    expect(p).toEqual({ ...parse(), insts: ["INST2"] });
    // The people the old pinned scope selected: that institution's.
    expect(flat(reachInstSql(p)).text).toContain("s.primary_org_code IN (?)");
    expect(flat(reachInstSql(p)).values).toEqual(["INST2"]);

    // An institution and its affiliate: both, as one filter.
    h.manageable.mockResolvedValue(units({ institutions: [{ code: "INST1" }, { code: "INST2" }] }));
    const two = parse((await reachLanding(ADMIN))!);
    expect(two).toEqual({ ...parse(), insts: ["INST1", "INST2"] });
    expect(flat(reachInstSql(two)).text).toContain("s.primary_org_code IN (?,?)");
    expect(flat(reachInstSql(two)).values).toEqual(["INST1", "INST2"]);
  });

  it("the bare-URL landing: a union this report cannot express lands on everything, never a narrower view", async () => {
    // `unit` AND `inst`: an institution beside a department would be the overlap, not the union.
    h.manageable.mockResolvedValue(units({ departments: [{ code: "N1" }], institutions: [{ code: "INST2" }] }));
    expect(await reachLanding(ADMIN)).toBeNull();
    h.manageable.mockResolvedValue(
      units({ centers: [{ code: "C7" }], institutions: [{ code: "INST1" }, { code: "INST2" }] }),
    );
    expect(await reachLanding(ADMIN)).toBeNull();
  });

  it("no units, no landing; and only a truly bare URL lands", async () => {
    h.manageable.mockResolvedValue(units({ departments: [{ code: "N1" }] }));
    expect(await reachLanding(SUPER)).toBeNull();
    expect(await reachLanding({ ...ADMIN, isCommsSteward: true })).toBeNull();
    expect(h.manageable).not.toHaveBeenCalled();

    const def = REPORTS["27"];
    expect(def.gate === "admin" && def.landing).toBe(reachLanding);
    const at = (qs: string, who = ADMIN) =>
      reportLandingHref(def, "/edit/reports/downstream-reach", new URLSearchParams(qs), who as never);
    expect(await at("")).toBe(`/edit/reports/downstream-reach?${reachQueryString({ ...parse(), units: ["dept:N1"] })}`);
    for (const qs of [
      // "Reset to defaults": the defaults over every unit, under an explicit view.
      "view=publications",
      // The unit removed in the rail (the form always sends these).
      reachQueryString(parse()),
      // Report 26's tile, a Bibliometrics line, the landed URL itself.
      reachQueryString({ ...parse(), units: ["dept:N2"], stages: ["T0", "T1"] }),
      reachQueryString({ ...parse(), types: [], people: ["aaa1001"], stages: [], from: null }),
      reachQueryString({ ...parse(), units: ["dept:N1"] }),
    ]) {
      expect(await at(qs), qs).toBeNull();
    }
    expect(parse("view=publications")).toEqual(parse());
    expect(await at("", SUPER)).toBeNull();
    h.manageable.mockResolvedValue(units());
    expect(await at("")).toBeNull();
  });

  it("the download route is open to every unit, and refuses a viewer with no session or who cannot open the report", async () => {
    const url = "https://scholars.example/api/edit/reports/downstream-reach?unit=dept:N2&stage=any";
    h.session.mockResolvedValue(null);
    expect((await GET(new Request(url))).status).toBe(401);
    h.session.mockResolvedValue(ADMIN);
    h.manageable.mockResolvedValue(units());
    expect((await GET(new Request(url))).status).toBe(403);

    // Administers N1, asks for N2: N2's papers, and N1 in no query.
    h.manageable.mockResolvedValue(units({ departments: [{ code: "N1" }] }));
    cur = await resolveReachParams({ ...parse("unit=dept:N2&stage=any"), showReviews: true });
    h.queryRaw.mockClear();
    const res = await GET(new Request(url));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="Downstream reach \d{4}-\d{2}-\d{2}\.xlsx"$/);
    for (const c of calls()) expect(c.values, c.text).not.toContain("N1");
    expect(calls().filter((c) => c.values.includes("N2")).length).toBeGreaterThanOrEqual(4);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await res.arrayBuffer());
    expect(wb.getWorksheet("Publications")!.rowCount).toBeGreaterThan(1);
    expect(wb.getWorksheet("People")!.rowCount).toBeGreaterThan(1);
  });

  it("the download's People sheet lists a unit administrator's other unit", async () => {
    h.session.mockResolvedValue(ADMIN);
    h.manageable.mockResolvedValue(units({ departments: [{ code: "N1" }] }));
    cur = await resolveReachParams({ ...parse("unit=dept:N2&stage=any&own=in"), showReviews: true });
    const res = await GET(new Request("https://scholars.example/api/edit/reports/downstream-reach?unit=dept:N2&stage=any&own=in"));
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await res.arrayBuffer());
    expect(wb.getWorksheet("People")!.rowCount).toBe(2);
    expect(wb.getWorksheet("People")!.getRow(2).getCell(2).value).toBe("bbb1002");
  });

  it("a unit is an ordinary chip that can be removed; there is no scope chip and no Access row", async () => {
    const p = await filtered("stage=T0&ctype=patent&own=in&area=area_a&pmid=101&doc=7&show=all");
    const labels = new Map([["dept:N1", "Department of Examples"]]);
    const chips = reachChips(p, labels, new Map(), new Map([["area_a", "Example area"]]));
    const unit = chips.find((c) => c.group === "Org unit")!;
    expect(unit.value).toBe("Department of Examples");
    // Removing it leaves a URL that is not bare, so it does not land on the viewer's units again.
    expect(parse(unit.removeQuery).units).toEqual([]);
    expect(unit.removeQuery).toContain("basis=cy");
    expect(chips.some((c) => c.group === "Unit")).toBe(false);
    expect(chips.map((c) => `${c.group}: ${c.value}`)).toEqual([
      "Person type: Full-time faculty",
      "Org unit: Department of Examples",
      "Stage: T0 · Basic research",
      "Citing type: Patents",
      "Authors' own work: Included",
      "Research area: Example area",
      "Paper: PMID 101",
      "Cited by: Example method",
      "Listing: Every paper in scope",
    ]);
    // Removing a chip removes that filter and nothing else.
    const own = chips.find((c) => c.group === "Authors' own work")!;
    expect(parse(own.removeQuery!)).toMatchObject({ includeOwn: false, ctypes: ["patent"], pmid: "101", docs: [7] });
    const criteria = new Map(describeReachCriteria(p, new Date("2026-11-26T12:00:00Z"), labels));
    expect(criteria.has("Access")).toBe(false);
    expect(criteria.get("Department / division / center / institution")).toBe("Department of Examples");
    expect(criteria.get("Translational stage of the cited paper")).toBe("T0 · Basic research");
    expect(criteria.get("Citing type")).toBe("Patents");
    expect(criteria.get("Authors' own work")).toBe("Counted");
    expect(criteria.get("Cited by (citing document)")).toBe("Example method");
  });

  it("several research areas and a primary affiliation: a chip each, and the Criteria sheet names them all", () => {
    const p = { ...parse("type=any&area=area_a&area=area_b&inst=INST2&stage=any") };
    const labels = new Map([["inst:INST2", "Example Institution"]]);
    const areas = new Map([["area_a", "Example area"], ["area_b", "Second area"]]);
    const chips = reachChips(p, labels, new Map(), areas);
    expect(chips.map((c) => `${c.group}: ${c.value}`)).toEqual([
      "Research area: Example area",
      "Research area: Second area",
      "Primary affiliation: Example Institution",
    ]);
    // Removing one area keeps the other.
    expect(parse(chips[0].removeQuery!)).toMatchObject({ areas: ["area_b"], insts: ["INST2"] });
    const criteria = new Map(describeReachCriteria(p, new Date(0), labels, areas));
    expect(criteria.get("Research area")).toBe("Any of: Example area; Second area");
    expect(criteria.get("Primary affiliation")).toBe("Example Institution");
    expect(new Map(describeReachCriteria({ ...parse() }, new Date(0))).get("Primary affiliation")).toBe("All");
    // Several primary affiliations: a chip each, removed one at a time, and the Criteria sheet names them all.
    const two = { ...parse("type=any&inst=INST2&inst=INST1&stage=any") };
    const both = reachChips(two, labels, new Map(), areas);
    expect(both.map((c) => `${c.group}: ${c.value}`)).toEqual([
      "Primary affiliation: Example Institution",
      "Primary affiliation: INST1",
    ]);
    expect(parse(both[0].removeQuery!).insts).toEqual(["INST1"]);
    expect(parse(both[1].removeQuery!).insts).toEqual(["INST2"]);
    expect(new Map(describeReachCriteria(two, new Date(0), labels, areas)).get("Primary affiliation")).toBe(
      "Any of: Example Institution; INST1",
    );
  });

  it("every person type or author position ticked is no filter: the same URL as none", () => {
    expect(parse("type=any&type=full_time_faculty").types).toEqual([]);
    expect(parse("type=full_time_faculty").types).toEqual(["full_time_faculty"]);
    expect(parse("pos=first&pos=last&pos=middle").positions).toEqual([]);
    expect(isReachDefault(parse("pos=first&pos=last&pos=middle&type=full_time_faculty&stage=T0&stage=T1&basis=cy&from=2020"))).toBe(true);
    // Every person type is a choice now: the default is full-time faculty.
    expect(isReachDefault(parse("pos=first&pos=last&pos=middle&type=any&stage=T0&stage=T1&basis=cy&from=2020"))).toBe(false);
  });

  it("author position is report 9's radio; an old list of positions reads as the narrowest choice that keeps its papers", () => {
    const pos = (qs: string) => [parse(qs).positions, reachPos(parse(qs).positions), reachQueryString(parse(qs)).match(/pos=[a-z]+/g)];
    // The radio's four values.
    expect(pos("")).toEqual([[], "any", null]);
    expect(pos("pos=any")).toEqual([[], "any", null]);
    expect(pos("pos=first")).toEqual([["first"], "first", ["pos=first"]]);
    expect(pos("pos=last")).toEqual([["last"], "last", ["pos=last"]]);
    expect(pos("pos=either")).toEqual([["first", "last"], "either", ["pos=either"]]);
    // Old checkbox lists: first and last is `either`; any list with middle is any position.
    expect(pos("pos=first&pos=last")).toEqual([["first", "last"], "either", ["pos=either"]]);
    expect(pos("pos=last&pos=first")).toEqual([["first", "last"], "either", ["pos=either"]]);
    expect(pos("pos=middle")).toEqual([[], "any", null]);
    expect(pos("pos=first&pos=middle")).toEqual([[], "any", null]);
    expect(pos("pos=first&pos=last&pos=middle")).toEqual([[], "any", null]);
    // `any` wins; a stray value is dropped.
    expect(pos("pos=any&pos=first")).toEqual([[], "any", null]);
    expect(pos("pos=first&pos=nope&pos=toString")).toEqual([["first"], "first", ["pos=first"]]);
    // The canonical form round-trips.
    expect(parse(reachQueryString(parse("pos=either&stage=any"))).positions).toEqual(["first", "last"]);
  });
});

describe("the Publications listing (spec F3)", () => {
  // 111 is reviews-only here, 104 (a patent alone) is not cited by a ticked type.
  const QS = "stage=any&ctype=clinical&ctype=review";

  it("folded: the first group alone, in Sort by order; unfolded: then the reviews-only group; group counts from the full counts", async () => {
    const { p, data } = await open(QS);
    const types = tickedTypes(p);
    expect(data.groups).toMatchObject({ reach: expect.any(Number), reviews: 1 });
    expect(data.pubs.every((r) => reachGroupOf(r, types) === "reach")).toBe(true);
    expect(data.pubMatched).toBe(data.groups.reach);
    expect(data.pubs.map((r) => r.pmid)).toEqual(sortReachPublications(data.pubs, "reach", types).map((r) => r.pmid));
    const { data: unfolded } = await open(`${QS}&rev=1`);
    const groups = unfolded.pubs.map((r) => reachGroupOf(r, types));
    expect(groups).toEqual([...groups].sort((a, b) => REACH_GROUPS.indexOf(a) - REACH_GROUPS.indexOf(b)));
    expect(unfolded.pubs.at(-1)!.pmid).toBe("111");
    expect(unfolded.pubMatched).toBe(unfolded.groups.reach + unfolded.groups.reviews);
    // A search finds a reviews-only paper while the group is folded.
    const { data: search } = await open(`${QS}&q=111`);
    expect(search.pubs.map((r) => r.pmid)).toEqual(["111"]);
  });

  it("the group and cited-by counts are the same on every page; paging runs through the first group, then the next", async () => {
    const { p, data: all } = await open(`${QS}&rev=1&show=all`);
    const seen: string[] = [];
    for (let offset = 0; offset < all.pubMatched + 2; offset += 2) {
      const page = await loadReach(p, { views: ["publications"], limit: 2, offset });
      expect(page.groups, `${offset}`).toEqual(all.groups);
      expect(page.typePapers, `${offset}`).toEqual(all.typePapers);
      expect(page.pubMatched).toBe(all.pubMatched);
      seen.push(...page.pubs.map((r) => r.pmid));
    }
    expect(seen).toEqual(all.pubs.map((r) => r.pmid));
    // Every paper in scope, each once, in the three groups in order.
    expect(all.pubs).toHaveLength(all.scopeTotal);
    const g = all.pubs.map((r) => reachGroupOf(r, tickedTypes(p)));
    expect(g).toEqual([...g].sort((a, b) => REACH_GROUPS.indexOf(a) - REACH_GROUPS.indexOf(b)));
    expect(g.filter((x) => x === "none")).toHaveLength(all.groups.none);
  });

  it("a cited-by filter: one flat list of every paper that type cites, overlapping the groups", async () => {
    const { data } = await open(`${QS}&cby=review&sort=review`);
    expect(data.pubs.map((r) => r.pmid).sort()).toEqual(["102", "111"]);
    expect(data.pubMatched).toBe(data.typePapers.review);
    // 102 is in the first group and 111 in the second: one list, both of them.
    expect(new Set(data.pubs.map((r) => reachGroupOf(r, ["clinical", "review"])))).toEqual(new Set(["reach", "reviews"]));
  });

  it("the not-cited group lists the papers no ticked type cites, newest first, paged in SQL", async () => {
    const { data } = await open(`${QS}&grp=none`);
    expect(data.pubs.length).toBe(data.groups.none);
    expect(data.pubs.every((r) => r.clinical === 0 && r.review === 0)).toBe(true);
    expect(data.pubs.map((r) => r.pmid)).toContain("104");
    expect(calls().some((c) => c.text.includes("ORDER BY year DESC, p.pmid DESC"))).toBe(true);
  });

  it("the download's Publications sheet never folds the reviews-only group, from any tab, and names each row's group", async () => {
    h.session.mockResolvedValue(SUPER);
    for (const qs of [QS, `${QS}&view=documents`, `${QS}&view=people`]) {
      cur = await resolveReachParams(parse(qs));
      const res = await GET(new Request(`https://scholars.example/api/edit/reports/downstream-reach?${qs}`));
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(await res.arrayBuffer());
      const sheet = wb.getWorksheet("Publications")!;
      const rows = (sheet.getSheetValues() as unknown[][]).filter(Boolean).slice(1);
      const group = new Map(rows.map((r) => [String(r[1]), String(r[9])]));
      // The row's research areas, beside its stage.
      expect(new Map(rows.map((r) => [String(r[1]), r[6]])).get("101"), qs).toBe("Example area");
      expect(group.get("111"), qs).toBe("Cited by reviews only");
      expect(group.get("101"), qs).toBe("Cited beyond reviews");
    }
  });

  it("the authors that put a paper in scope: the scope's own authorship test, read for one page", async () => {
    const { p, data } = await open("person=bbb1002&stage=any");
    const rows = await withReachPublicationDetails(p, data.pubs);
    // 102 has Ada as last author and Ben as a middle author: Ben put it in scope.
    expect(rows.find((r) => r.pmid === "102")!.matched).toEqual(["bbb1002"]);
    expect(reachAuthorList(rows.find((r) => r.pmid === "102")!).map((a) => a.short)).toEqual(["Sample B (middle)"]);
    const sql = calls().find((c) => c.text.includes("SELECT pa.pmid AS pmid, pa.cwid AS cwid"))!;
    expect(sql.text).toContain("pa.is_confirmed = 1");
    // No person, type or unit filter (every person type): no such query, and every author the viewer may see.
    h.queryRaw.mockClear();
    const plain = await open("type=any&stage=any");
    const all = await withReachPublicationDetails(plain.p, plain.data.pubs);
    expect(calls().some((c) => c.text.includes("SELECT pa.pmid AS pmid, pa.cwid AS cwid"))).toBe(false);
    expect(all.find((r) => r.pmid === "102")!.matched).toBeNull();
    expect(reachAuthorList(all.find((r) => r.pmid === "102")!).map((a) => a.short)).toEqual(["Example A (last)", "Sample B (middle)"]);
  });
});

describe("the paper-docs route (a row's count chips)", () => {
  const url = (qs: string) => `https://scholars.example/api/edit/reports/downstream-reach/paper-docs?${qs}`;

  it("off: 404 before it looks at the session or runs a query", async () => {
    vi.stubEnv("DOWNSTREAM_REACH_REPORT", "off");
    h.session.mockResolvedValue(SUPER);
    expect((await PAPER_DOCS(new Request(url("pmid=101")))).status).toBe(404);
    expect(h.session).not.toHaveBeenCalled();
    expect(h.queryRaw).not.toHaveBeenCalled();
  });

  it("the download route's checks: no session 401, cannot open the report 403; and no paper 400", async () => {
    h.session.mockResolvedValue(null);
    expect((await PAPER_DOCS(new Request(url("pmid=101")))).status).toBe(401);
    h.session.mockResolvedValue(ADMIN);
    h.manageable.mockResolvedValue(units());
    expect((await PAPER_DOCS(new Request(url("pmid=101")))).status).toBe(403);
    expect(h.queryRaw).not.toHaveBeenCalled();
    h.session.mockResolvedValue(SUPER);
    expect((await PAPER_DOCS(new Request(url("stage=any")))).status).toBe(400);
  });

  it("each group's total is the row's chip count, its documents that list, newest first", async () => {
    h.session.mockResolvedValue(SUPER);
    const { p, data } = await open("stage=any&rev=1");
    let checked = 0;
    for (const r of data.pubs) {
      for (const t of REACH_TYPE_ORDER.filter((x) => r[x] > 0)) {
        const qs = reachQueryString(p, { view: "documents", pmid: r.pmid });
        // The model answers under `cur`: the params the route's query carries.
        cur = { ...(await resolveReachParams(parse(qs))), ctypes: [t], docSort: "recent" };
        const res = await PAPER_DOCS(new Request(url(`${qs}&only=${t}`)));
        expect(res.status).toBe(200);
        expect(res.headers.get("cache-control")).toBe("no-store");
        const body = (await res.json()) as { groups: { type: string; total: number; docs: { year: number | null }[] }[] };
        expect(body.groups.map((g) => [g.type, g.total]), `${r.pmid} ${t}`).toEqual([[t, r[t]]]);
        expect(body.groups[0].docs).toHaveLength(Math.min(r[t], REACH_PAPER_DOCS_LIMIT));
        const years = body.groups[0].docs.map((d) => d.year ?? -1);
        expect(years).toEqual([...years].sort((a, b) => b - a));
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(3);
  });

  it("without `only`, one group per ticked type it has; an unticked type is not listed", async () => {
    h.session.mockResolvedValue(SUPER);
    const qs = "stage=any&ctype=trial&pmid=101&view=documents";
    cur = { ...(await resolveReachParams(parse(qs))), docSort: "recent" };
    const body = await (await PAPER_DOCS(new Request(url(qs)))).json();
    expect(body.groups.map((g: { type: string; total: number }) => [g.type, g.total])).toEqual([["trial", 1]]);
    expect(body.groups[0].docs[0]).toMatchObject({ kind: "Registered trial", source: "x3" });
    expect((await (await PAPER_DOCS(new Request(url(`${qs}&only=patent`)))).json()).groups).toEqual([]);
  });

  it("\"Show all N\": the groups come in the chips' order (REACH_TYPE_ORDER), not REACH_TYPES'", async () => {
    h.session.mockResolvedValue(SUPER);
    const qs = "stage=any&pmid=101&view=documents";
    cur = { ...(await resolveReachParams(parse(qs))), docSort: "recent" };
    const body = await (await PAPER_DOCS(new Request(url(qs)))).json();
    const got = body.groups.map((g: { type: ReachType }) => g.type);
    // 101 is cited by a clinical study, a trial and a patent: REACH_TYPES would list clinical first.
    expect(got.length).toBeGreaterThan(1);
    expect(got).toEqual(REACH_TYPE_ORDER.filter((t) => got.includes(t)));
    expect(got.indexOf("trial")).toBeLessThan(got.indexOf("clinical"));
  });

  it("a unit administrator gets a paper outside their units like anyone; a unit filter in the URL still applies", async () => {
    h.session.mockResolvedValue(ADMIN);
    h.manageable.mockResolvedValue(units({ departments: [{ code: "N2" }] }));
    // Paper 101 has no author in N2: open, so its citing documents are listed.
    const open101 = "stage=any&pmid=101&view=documents";
    cur = { ...(await resolveReachParams(parse(open101))), docSort: "recent" };
    h.queryRaw.mockClear();
    const body = await (await PAPER_DOCS(new Request(url(open101)))).json();
    expect(body.groups.length).toBeGreaterThan(0);
    for (const c of calls()) expect(c.text).not.toMatch(/dept_code|1 = 0/);

    // The same paper under `unit=dept:N2`: a filter, so nothing, and it rides in every grouped query.
    const qs = "unit=dept:N2&stage=any&pmid=101&view=documents";
    cur = { ...(await resolveReachParams(parse(qs))), docSort: "recent" };
    h.queryRaw.mockClear();
    expect((await (await PAPER_DOCS(new Request(url(qs)))).json()).groups).toEqual([]);
    const grouped = calls().filter((c) => c.text.includes("SELECT g.level, g.unit, g.papers, g.rep"));
    expect(grouped.length).toBeGreaterThan(0);
    for (const c of grouped) {
      expect(c.text).toContain("s.dept_code IN (?)");
      expect(c.values).toContain("N2");
    }
  });
});

describe("the person-papers route (a People row's chips)", () => {
  const url = (qs: string) => `https://scholars.example/api/edit/reports/downstream-reach/person-papers?${qs}`;

  it("off: 404 before it looks at the session or runs a query", async () => {
    vi.stubEnv("DOWNSTREAM_REACH_REPORT", "off");
    h.session.mockResolvedValue(SUPER);
    expect((await PERSON_PAPERS(new Request(url("person=aaa1001&cby=trial")))).status).toBe(404);
    expect(h.session).not.toHaveBeenCalled();
    expect(h.queryRaw).not.toHaveBeenCalled();
  });

  it("the download route's checks: no session 401, cannot open the report 403; not one person or no type 400", async () => {
    h.session.mockResolvedValue(null);
    expect((await PERSON_PAPERS(new Request(url("person=aaa1001&cby=trial")))).status).toBe(401);
    h.session.mockResolvedValue(ADMIN);
    h.manageable.mockResolvedValue(units());
    expect((await PERSON_PAPERS(new Request(url("person=aaa1001&cby=trial")))).status).toBe(403);
    expect(h.queryRaw).not.toHaveBeenCalled();
    h.session.mockResolvedValue(SUPER);
    expect((await PERSON_PAPERS(new Request(url("cby=trial")))).status).toBe(400);
    expect((await PERSON_PAPERS(new Request(url("person=aaa1001&person=bbb1002&cby=trial")))).status).toBe(400);
    expect((await PERSON_PAPERS(new Request(url("person=aaa1001")))).status).toBe(400);
    expect(h.queryRaw).not.toHaveBeenCalled();
  });

  it("each chip's total is its count and the length of what Open in Publications lists; titles, years, PMIDs", async () => {
    h.session.mockResolvedValue(SUPER);
    let checked = 0;
    for (const qs of ["view=people&stage=any&own=in", "view=people"]) {
      const { p, data } = await open(qs);
      for (const r of data.people!) {
        for (const t of REACH_TYPE_ORDER.filter((x) => r[x] > 0)) {
          const link = reachLinks(p).personCitedBy(r.cwid, t);
          cur = await resolveReachParams(parse(link));
          const res = await PERSON_PAPERS(new Request(url(link)));
          expect(res.status).toBe(200);
          expect(res.headers.get("cache-control")).toBe("no-store");
          const body = (await res.json()) as { total: number; papers: { pmid: string; title: string; year: number }[] };
          expect(body.total, `${r.cwid} ${t}`).toBe(r[t]);
          expect(body.papers).toHaveLength(Math.min(r[t], REACH_PERSON_PAPERS_LIMIT));
          const { data: list } = await open(link);
          expect(body.papers.map((x) => x.pmid)).toEqual(list.pubs.slice(0, REACH_PERSON_PAPERS_LIMIT).map((x) => x.pmid));
          expect(body.papers.every((x) => x.title === `Paper ${x.pmid}` && typeof x.year === "number")).toBe(true);
          checked += 1;
        }
      }
    }
    expect(checked).toBeGreaterThan(5);
  });

  it("a unit administrator gets a person outside their units like anyone", async () => {
    const qs = "stage=any&person=aaa1001&pos=first&pos=last&cby=clinical";
    cur = await resolveReachParams({ ...parse(qs), view: "publications", page: 1, q: "", showAll: false });
    h.session.mockResolvedValue(SUPER);
    const forSuper = await (await PERSON_PAPERS(new Request(url(qs)))).json();
    expect(forSuper.total).toBeGreaterThan(0);
    h.session.mockResolvedValue(ADMIN);
    h.manageable.mockResolvedValue(units({ departments: [{ code: "N2" }] }));
    expect(await (await PERSON_PAPERS(new Request(url(qs)))).json()).toEqual(forSuper);
  });
});

describe("the papers route (the count panel's lists)", () => {
  const url = (qs: string) => `https://scholars.example/api/edit/reports/downstream-reach/papers?${qs}`;

  it("off: 404 before it looks at the session or runs a query", async () => {
    vi.stubEnv("DOWNSTREAM_REACH_REPORT", "off");
    h.session.mockResolvedValue(SUPER);
    expect((await PAPERS(new Request(url("stage=any")))).status).toBe(404);
    expect(h.session).not.toHaveBeenCalled();
    expect(h.queryRaw).not.toHaveBeenCalled();
  });

  it("the download route's checks: no session 401, cannot open the report 403", async () => {
    h.session.mockResolvedValue(null);
    expect((await PAPERS(new Request(url("stage=any")))).status).toBe(401);
    h.session.mockResolvedValue(ADMIN);
    h.manageable.mockResolvedValue(units());
    expect((await PAPERS(new Request(url("stage=any")))).status).toBe(403);
    expect(h.queryRaw).not.toHaveBeenCalled();
  });

  it("a count's link, as a list: its total is the list's length, its rows the Publications view's, a page at a time", async () => {
    h.session.mockResolvedValue(SUPER);
    const { p, data } = await open("stage=any&unit=dept:N1");
    const year = data.byYear!.find((y) => y.reach > 0)!;
    const yearLinks = reachLinks({ ...p, from: year.year, to: year.year });
    const baseline = reachLinks({ ...p, areas: [], units: [] });
    const cases: [string, number | null][] = [
      [yearLinks.group("reach"), year.reach],
      [yearLinks.scope(), year.scope],
      [baseline.group("reach"), null],
      [baseline.scope(), null],
    ];
    for (const [link, n] of cases) {
      const { data: list } = await open(link);
      const res = await PAPERS(new Request(url(link)));
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("no-store");
      const body = (await res.json()) as { total: number; pageSize: number; rows: { kind: string; id: string; title: string; stage: string | null }[] };
      expect(body.total, link).toBe(list.pubMatched);
      if (n !== null) expect(body.total, link).toBe(n);
      expect(body.pageSize).toBe(REACH_PAGE_SIZE);
      expect(body.rows.map((r) => r.id)).toEqual(list.pubs.slice(0, REACH_PAGE_SIZE).map((r) => r.pmid));
      expect(body.rows.every((r) => r.kind === "paper" && r.title === `Paper ${r.id}` && r.stage !== "none")).toBe(true);
      // The panel's next page: the same list, further on (none past its end).
      const next = (await (await PAPERS(new Request(url(`${link}&page=2`)))).json()) as { rows: { id: string }[] };
      expect(next.rows.map((r) => r.id)).toEqual(list.pubs.slice(REACH_PAGE_SIZE, 2 * REACH_PAGE_SIZE).map((r) => r.pmid));
    }
  });
});

describe("the workbook", () => {
  const pub = (over: Partial<ReachPubRow> = {}): ReachPubRow => ({
    pmid: "101",
    notable: null,
    year: 2021,
    stage: "T0",
    clinical: 4,
    trial: 1,
    policy: 0,
    review: 3,
    patent: 2,
    title: "A <i>paper</i> about examples",
    journal: "Journal of Examples",
    doi: "10.1000/example.101",
    authors: [{ cwid: "aaa1001", name: "Ada Example", position: "first" }],
    ...over,
  });
  const person = (i: number): ReachPersonRow => ({
    cwid: `zzz${String(i).padStart(4, "0")}`,
    name: `Person ${String(i).padStart(3, "0")}`,
    title: "Professor of Examples",
    orgUnit: "Department of Examples",
    personType: "Full-time faculty",
    institution: "Example Institution",
    papers: 3 + (i % 4),
    scope: 6 + i,
    beyond: 2,
    clinical: 2,
    trial: 0,
    policy: 1,
    review: 2,
    patent: 1,
  });
  const read = async (buffer: Buffer) => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer as unknown as ArrayBuffer);
    return wb;
  };
  const AT = new Date("2026-11-26T12:00:00Z");

  it("four sheets, in order, with plain titles and one column per ticked type", async () => {
    const p = { ...parse("ctype=clinical&ctype=patent") };
    // Every area of the paper, in the order loaded (highest score first), with no cap.
    const areas = [
      { id: "area_b", label: "Second area" },
      { id: "area_a", label: "Example area" },
      { id: "area_c", label: "Third area" },
    ];
    const wb = await read(
      await buildReachWorkbook(
        p,
        {
          pubs: [pub({ areas }), pub({ pmid: "102", areas: [] })],
          pubTotal: 1,
          docs: [{ docId: 7, level: "patent", unit: "fam-1", type: "patent", year: 2024, application: false, papers: 2, title: "Example method", url: "https://example.org/doc/7", kind: "Patent", source: "US90000001B2" }],
          docTotal: 1,
          people: [person(1)],
        },
        AT,
      ),
    );
    expect(wb.worksheets.map((w) => w.name)).toEqual(["Publications", "Citing documents", "People", "Criteria"]);
    const pubs = wb.getWorksheet("Publications")!;
    expect(pubs.getRow(1).values).toEqual([undefined, "PMID", "Title", "Journal", "Year", "Stage", "Research areas", "WCM authors", "Cited downstream", "Reach group", "Reach group part", "Total", "Patents", "Clinical studies", "Top citing document", "DOI"]);
    // The reach group's part (the headline's split line, Paul, 2026-11-30): patents ticked and citing it.
    expect(pubs.getRow(2).values).toEqual([undefined, "101", "A paper about examples", "Journal of Examples", 2021, "T0 · Basic research", "Second area; Example area; Third area", "Ada Example (first author)", "Y", "Cited beyond reviews", "Cited by patents", 6, 2, 4, undefined, "10.1000/example.101"]);
    // A paper with no area: an empty cell.
    expect(pubs.getRow(3).getCell(6).value).toBeNull();
    expect(pubs.getRow(3).getCell(7).value).toBe("Ada Example (first author)");
    expect(wb.getWorksheet("Citing documents")!.getRow(2).values).toEqual([undefined, "Example method", "Patent", "US90000001B2", 2024, 2, "https://example.org/doc/7"]);
    expect(wb.getWorksheet("People")!.getRow(1).values).toEqual([
      undefined,
      "Name",
      "CWID",
      "Org unit",
      "Person type",
      "Primary institution",
      "Papers in scope",
      "Papers cited downstream",
      "Papers cited beyond reviews",
      "Share",
      "Papers cited by patents",
      "Papers cited by clinical studies",
    ]);
  });

  it("the Criteria sheet records the baseline and the filters it leaves out", async () => {
    const p = { ...parse("area=area_a") };
    const wb = await read(
      await buildReachWorkbook(p, { pubs: [], pubTotal: 0, docs: [], docTotal: 0, people: [], baseline: { reach: 31, scope: 100 } }, AT),
    );
    const criteria = new Map(
      (wb.getWorksheet("Criteria")!.getSheetValues() as unknown[][]).filter(Boolean).map((r) => [String(r[1]), String(r[2])]),
    );
    expect(criteria.get("Baseline (WCM overall, full-time faculty)")).toBe(
      "31%: 31 of 100 papers cited beyond reviews, under every filter above except research area and org unit.",
    );
  });

  it("all five types: a Systematic reviews column after Guidelines and policy on every sheet with per-type counts", async () => {
    const p = { ...parse() };
    const wb = await read(await buildReachWorkbook(p, { pubs: [pub()], pubTotal: 1, docs: [], docTotal: 0, people: [person(1)] }, AT));
    const pubs = wb.getWorksheet("Publications")!;
    expect((pubs.getRow(1).values as unknown[]).slice(8)).toEqual([
      "Cited downstream",
      "Reach group",
      "Reach group part",
      "Total",
      "Guidelines and policy",
      "Registered trials",
      "Patents",
      "Clinical studies",
      "Systematic reviews",
      "Top citing document",
      "DOI",
    ]);
    expect((pubs.getRow(2).values as unknown[]).slice(8)).toEqual([
      "Y",
      "Cited beyond reviews",
      "Cited by guidelines and policy, registered trials or patents",
      10,
      0,
      1,
      2,
      4,
      3,
      undefined,
      "10.1000/example.101",
    ]);
    const people = wb.getWorksheet("People")!;
    expect((people.getRow(1).values as unknown[]).slice(6, 10)).toEqual(["Papers in scope", "Papers cited downstream", "Papers cited beyond reviews", "Share"]);
    // person(1): 7 in scope, under the floor of 10: no share, and the sheet says why.
    expect((people.getRow(2).values as unknown[]).slice(6, 10)).toEqual([7, 4, 2, "under 10 in scope"]);
    expect((people.getRow(1).values as unknown[]).slice(10)).toEqual([
      "Papers cited by guidelines and policy",
      "Papers cited by registered trials",
      "Papers cited by patents",
      "Papers cited by clinical studies",
      "Papers cited by systematic reviews",
    ]);
    expect((people.getRow(2).values as unknown[]).slice(10)).toEqual([1, 0, 1, 2, 2]);
    // Ten or more in scope: the share, a number shown as a percentage.
    const ten = await read(await buildReachWorkbook(p, { pubs: [], pubTotal: 0, docs: [], docTotal: 0, people: [person(4)] }, AT));
    expect(ten.getWorksheet("People")!.getRow(2).getCell(9).value).toBe(0.2);
    expect(ten.getWorksheet("People")!.getRow(2).getCell(9).numFmt).toBe("0%");
    // Only the ticked type, when one is ticked.
    const only = await read(
      await buildReachWorkbook({ ...parse("ctype=review") }, { pubs: [pub()], pubTotal: 1, docs: [], docTotal: 0, people: [person(1)] }, AT),
    );
    // No split with reviews alone: no part column.
    expect((only.getWorksheet("Publications")!.getRow(1).values as unknown[]).slice(8)).toEqual(["Cited downstream", "Reach group", "Total", "Systematic reviews", "Top citing document", "DOI"]);
    // With reviews alone ticked, a paper they cite is in the reviews-only group.
    expect((only.getWorksheet("Publications")!.getRow(2).values as unknown[])[9]).toBe("Cited by reviews only");
    expect((only.getWorksheet("People")!.getRow(1).values as unknown[]).slice(10)).toEqual(["Papers cited by systematic reviews"]);
    const criteria = new Map(
      (only.getWorksheet("Criteria")!.getSheetValues() as unknown[][]).filter(Boolean).map((r) => [String(r[1]), String(r[2])]),
    );
    expect(criteria.get("Citing type")).toBe("Systematic reviews");
    expect(criteria.get("Citing types")).toBe(REACH_REVIEW_RULE);
  });

  it("the People sheet lists everyone past the 50-scholar cap: the named exception, and no contact column", async () => {
    // The shared cap itself is untouched.
    expect(SCHOLAR_EXPORT_CAP).toBe(50);
    const everyone = Array.from({ length: SCHOLAR_EXPORT_CAP + 37 }, (_, i) => person(i));
    const wb = await read(
      await buildReachWorkbook({ ...parse() }, { pubs: [], pubTotal: 0, docs: [], docTotal: 0, people: everyone }, AT),
    );
    const people = wb.getWorksheet("People")!;
    expect(people.rowCount).toBe(everyone.length + 1);
    const header = (people.getRow(1).values as unknown[]).filter(Boolean).map(String);
    expect(header.some((x) => /e-?mail|phone|contact/i.test(x))).toBe(false);
    for (let r = 2; r <= people.rowCount; r++) {
      for (const cell of people.getRow(r).values as unknown[]) expect(String(cell ?? "")).not.toContain("@");
    }
    const criteria = new Map(
      (wb.getWorksheet("Criteria")!.getSheetValues() as unknown[][]).filter(Boolean).map((r) => [String(r[1]), String(r[2])]),
    );
    expect(criteria.get("People sheet")).toBe(
      `Lists all ${everyone.length} people, with no contact details. This report follows report 24's exemption from the 50-person limit on people downloads (extended to this report 2026-11-26).`,
    );
    expect(criteria.get("Report")).toBe("27. Downstream reach");
    expect(criteria.get("Authors' own work")).toBe("Left out");
    expect(criteria.get("Translational stage of the cited paper")).toBe("T0 · Basic research; T1 · Early clinical research");
    expect(criteria.get("Citing type")).toBe("All");
  });

  it("the download lists every person through the route too, for a unit administrator outside their units as well, and says where a sheet was cut", async () => {
    // Sixty first authors with three cited papers each, alongside the fixture.
    const extra = Array.from({ length: 60 }, (_, i) => ({ cwid: `yyy${String(i).padStart(4, "0")}`, name: `Extra ${String(i).padStart(2, "0")}`, dept: "N3", active: true }));
    const extraPubs: Pub[] = extra.flatMap((s, i) =>
      [0, 1, 2].map((k) => ({ pmid: String(9000 + i * 3 + k), year: 2022, stage: "T0", confidence: "high", authors: [{ cwid: s.cwid, position: "first" as const }], links: [{ doc: 1 }] })),
    );
    fx.scholars = [...SCHOLARS, ...extra];
    fx.pubs = [...PUBS, ...extraPubs];
    try {
      // A superuser, then an administrator of N1 alone asking for every unit
      // (the sixty are in N3): the same sheet (the owner, 2026-11-30).
      for (const who of [SUPER, ADMIN]) {
        h.session.mockResolvedValue(who);
        h.manageable.mockResolvedValue(units({ departments: [{ code: "N1" }] }));
        cur = await resolveReachParams(parse("view=people"));
        const res = await GET(new Request("https://scholars.example/api/edit/reports/downstream-reach?view=people"));
        expect(res.status).toBe(200);
        const wb = await read(Buffer.from(await res.arrayBuffer()));
        const people = wb.getWorksheet("People")!;
        // Ada and the sixty: all of them, past the cap of 50.
        expect(people.rowCount - 1).toBe(61);
        expect(people.rowCount - 1).toBeGreaterThan(SCHOLAR_EXPORT_CAP);
        const criteria = new Map(
          (wb.getWorksheet("Criteria")!.getSheetValues() as unknown[][]).filter(Boolean).map((r) => [String(r[1]), String(r[2])]),
        );
        expect(criteria.get("Publications sheet")).toMatch(/^Lists all 187 papers/);
        expect(criteria.get("People sheet")).toMatch(/^Lists all 61 people, with no contact details\./);
      }
    } finally {
      fx.scholars = SCHOLARS;
      fx.pubs = PUBS;
    }
  });
});

// ---------------------------------------------------------------------------
// The two doors into the report (`downstream-reach-entry.ts`): the scholar's
// Bibliometrics block and the portfolio report's tile. Same rule: each number
// equals the row count of the list its link opens.
// ---------------------------------------------------------------------------

/** A door's link, as the query string the report page would parse. */
const qsOf = (href: string) => {
  expect(href.startsWith(`${REACH_REPORT_PATH}?`)).toBe(true);
  return href.slice(REACH_REPORT_PATH.length + 1);
};
const N2_ADMIN = () => h.manageable.mockResolvedValue(units({ departments: [{ code: "N2" }] }));

describe("the Bibliometrics tab's Downstream reach block", () => {
  async function block(cwid: string, session = SUPER) {
    const want = scholarReachParams(cwid);
    if (want) cur = await resolveReachParams(want);
    return loadScholarReach(cwid, session);
  }

  it("each line's number is the row count of the list its link opens", async () => {
    const reach = (await block("aaa1001"))!;
    expect(reach.lines.map((l) => [l.type, l.papers])).toEqual([
      // 101, 102, 105 (No stage), 107 (2019) and 109 (middle author); 103 is cited only by the authors' own article.
      ["clinical", 5],
      // 101; 104's trial is the authors' own.
      ["trial", 1],
      // 102's guideline; 106's is another scholar's.
      ["policy", 1],
      // 102 and 111: 111 is cited by a systematic review and no guideline.
      ["review", 2],
      ["patent", 3],
    ]);
    for (const l of reach.lines) expect(await listLength(qsOf(l.href)), l.type).toBe(l.papers);
    expect(reach.note).toBe(SCHOLAR_REACH_NOTE);
  });

  it("covers every stage, year and author position, and its links say so", async () => {
    const reach = (await block("aaa1001"))!;
    for (const l of reach.lines) {
      const p = parse(qsOf(l.href));
      expect(p).toMatchObject({
        people: ["aaa1001"],
        ctypes: [l.type],
        stages: [],
        positions: [],
        units: [],
        types: [],
        from: null,
        to: null,
        basis: "cy",
        includeOwn: false,
        areas: [],
        insts: [],
        view: "publications",
        showAll: false,
      });
      expect(qsOf(l.href)).toContain("stage=any");
    }
    // The report's default (T0 and T1, 2020 on) would list fewer.
    const clinical = reach.lines.find((l) => l.type === "clinical")!;
    expect(await listLength("person=aaa1001&ctype=clinical&stage=T0&stage=T1&from=2020")).toBeLessThan(clinical.papers);
  });

  it("always has one line per citing type: a zero is a line, and a link to its empty list", async () => {
    const reach = (await block("bbb1002"))!;
    expect(reach.lines.map((l) => l.type)).toEqual([...REACH_TYPES]);
    expect(reach.lines.find((l) => l.type === "patent")!.papers).toBe(0);
    for (const l of reach.lines) expect(await listLength(qsOf(l.href)), l.type).toBe(l.papers);
    // Their only authorship is unconfirmed: nothing cites their work, and the
    // block says so in a zero per type instead of going missing.
    const none = (await block("ddd1004"))!;
    expect(none.lines.map((l) => [l.type, l.papers])).toEqual(REACH_TYPES.map((t) => [t, 0]));
    for (const l of none.lines) expect(await listLength(qsOf(l.href)), l.type).toBe(0);
  });

  it("is absent with the flag off, and reads nothing", async () => {
    vi.stubEnv("DOWNSTREAM_REACH_REPORT", "off");
    expect(await loadScholarReach("aaa1001", SUPER)).toBeNull();
    expect(h.queryRaw).not.toHaveBeenCalled();
    expect(h.manageable).not.toHaveBeenCalled();
  });

  it("is absent for a viewer who cannot open the report, and reads no publication", async () => {
    // Administers nothing: report 27 is not theirs to open.
    expect(await loadScholarReach("aaa1001", ADMIN)).toBeNull();
    expect(h.queryRaw).not.toHaveBeenCalled();
  });

  it("gives a unit administrator the report's own numbers for any scholar, inside their units or not", async () => {
    N2_ADMIN();
    for (const cwid of ["aaa1001", "bbb1002"]) {
      const reach = (await block(cwid, ADMIN))!;
      expect(reach, cwid).toEqual(await block(cwid, SUPER));
      expect(reach.lines.map((l) => l.type)).toEqual([...REACH_TYPES]);
      for (const l of reach.lines) expect(await listLength(qsOf(l.href)), l.type).toBe(l.papers);
      // The viewer's unit is in no link (so none is re-landed: each carries a query string) and no query.
      for (const l of reach.lines) expect(l.href).not.toContain("N2");
    }
    expect(calls().every((c) => !c.values.includes("N2"))).toBe(true);
  });

  it("shows nothing for an identifier the report's link cannot carry", async () => {
    expect(scholarReachParams("x".repeat(17))).toBeNull();
    expect(await loadScholarReach("x".repeat(17), SUPER)).toBeNull();
    expect(h.queryRaw).not.toHaveBeenCalled();
  });
});

describe("the portfolio report's Downstream reach tile", () => {
  const portfolio = (qs: string) => parsePortfolioParams(new URLSearchParams(qs));
  async function tile(qs: string, session = SUPER) {
    const want = portfolioReachParams(portfolio(qs));
    if (want) cur = await resolveReachParams(want);
    return loadPortfolioReachTile(portfolio(qs), session);
  }

  it("N and M are the row counts of the lists their links open, for each filter state", async () => {
    for (const qs of [
      "from=2020&to=2024",
      "from=2019&to=2022",
      "unit=dept:N1&from=2020&to=2024",
      "unit=dept:N2&from=2020&to=2024",
      "area=area_a&from=2020&to=2024",
      "cwid=aaa1001&from=2020&to=2024",
      "unit=dept:N1&area=area_a&cwid=aaa1001&from=2021&to=2023",
      // A stage pick on the page is not carried: the tile stays T0 and T1.
      "stage=T2&from=2020&to=2024",
    ]) {
      const t = (await tile(qs))!;
      expect(await listLength(qsOf(t.citedHref)), `N ${qs}`).toBe(t.cited);
      expect(await listLength(qsOf(t.totalHref)), `M ${qs}`).toBe(t.total);
      expect(t.cited).toBeLessThanOrEqual(t.total);
      // The split line's two numbers (Paul, 2026-11-30): each its list's length, together N.
      expect(t.parts.map((x) => x.sub), qs).toEqual(["gtp", "clinical"]);
      for (const x of t.parts) expect(await listLength(qsOf(x.href)), `${x.sub} ${qs}`).toBe(x.papers);
      expect(t.parts[0].papers + t.parts[1].papers, qs).toBe(t.cited);
    }
    // Seven of the nine T0 and T1 papers of 2020 to 2024 in scope are in report 27's reach
    // group (cited by a clinical study, trial, guideline or patent; 103 is cited only by its
    // authors' own article). With clinical studies alone it was five.
    expect(await tile("from=2020&to=2024")).toMatchObject({ cited: 7, total: 9 });
    // Of the seven, five have a guideline, trial or patent citation; the other two only
    // clinical studies (three of the five clinical-cited papers also have one).
    const parts = (await tile("from=2020&to=2024"))!.parts;
    expect(parts.map((x) => [x.label, x.papers])).toEqual([
      ["cited by guidelines and policy, registered trials or patents", 5],
      ["cited by clinical studies only", 2],
    ]);
  });

  it("the links carry the page's unit, years and area, stage T0 and T1, every citing type (report 27's rule)", async () => {
    const t = (await tile("unit=dept:N1&area=area_a&from=2021&to=2023&stage=T2&by=area&view=scholars&page=3"))!;
    const open = parse(qsOf(t.openHref));
    expect(open).toMatchObject({
      units: ["dept:N1"],
      areas: ["area_a"],
      insts: [],
      from: 2021,
      to: 2023,
      basis: "cy",
      stages: ["T0", "T1"],
      ctypes: [],
      people: [],
      positions: [],
      // No `type` in report 26's URL: full-time faculty on both reports.
      types: ["full_time_faculty"],
      includeOwn: false,
      view: "publications",
      showAll: false,
      page: 1,
    });
    // N: the same filters, the reach group. M: every publication in scope.
    expect(parse(qsOf(t.citedHref))).toMatchObject({ ...open, grp: "reach", showReviews: false, sort: "reach" });
    expect(parse(qsOf(t.totalHref))).toEqual({ ...open, showAll: true });
    // The split's numbers: the reach group's two parts.
    expect(t.parts.map((x) => parse(qsOf(x.href)))).toEqual([
      { ...open, grp: "reach", sub: "gtp", showReviews: false, sort: "reach" },
      { ...open, grp: "reach", sub: "clinical", showReviews: false, sort: "reach" },
    ]);
  });

  it("one scholar in scope is that scholar's first- or senior-author papers, as on the page", async () => {
    const t = (await tile("cwid=aaa1001&from=2020&to=2024"))!;
    expect(parse(qsOf(t.citedHref))).toMatchObject({ people: ["aaa1001"], positions: ["first", "last"] });
    // 109 is a middle authorship: in the unfiltered tile, not in this one.
    const all = (await tile("from=2020&to=2024"))!;
    expect(t.total).toBeLessThan(all.total);
  });

  it("is absent with the flag off, and reads nothing", async () => {
    vi.stubEnv("DOWNSTREAM_REACH_REPORT", "off");
    expect(await loadPortfolioReachTile(portfolio("from=2020&to=2024"), SUPER)).toBeNull();
    expect(h.queryRaw).not.toHaveBeenCalled();
    expect(h.manageable).not.toHaveBeenCalled();
  });

  it("is absent for a viewer who cannot open the report", async () => {
    expect(await loadPortfolioReachTile(portfolio("from=2020&to=2024"), ADMIN)).toBeNull();
    expect(h.queryRaw).not.toHaveBeenCalled();
  });

  it("is shown to a unit administrator whatever the page is filtered to: all of WCM, another unit, their own", async () => {
    // Report 27 no longer narrows to the viewer's units, so the tile counts what the page does.
    for (const qs of ["from=2020&to=2024", "unit=dept:N1&from=2020&to=2024", "unit=dept:N1&unit=dept:N2&from=2020&to=2024", "unit=dept:N2&from=2020&to=2024"]) {
      N2_ADMIN();
      const t = (await tile(qs, ADMIN))!;
      expect(t, qs).not.toBeNull();
      expect(await listLength(qsOf(t.citedHref)), qs).toBe(t.cited);
      expect(await listLength(qsOf(t.totalHref)), qs).toBe(t.total);
      // The same numbers and links a superuser gets.
      expect(await tile(qs, SUPER), qs).toEqual(t);
      // Every link carries a query string, so report 27 takes it as it is and never re-lands it.
      for (const href of [t.citedHref, t.totalHref, t.openHref]) expect(qsOf(href).length, href).toBeGreaterThan(0);
    }
    expect(calls().every((c) => !c.values.includes("N2") || c.text.includes("s.dept_code IN"))).toBe(true);
  });

  it("is absent for a filter the report's link cannot carry", async () => {
    // The portfolio page accepts a longer identifier than report 27's `person`.
    const long = `cwid=${"x".repeat(20)}&from=2020&to=2024`;
    expect(portfolio(long).cwid).toHaveLength(20);
    expect(portfolioReachParams(portfolio(long))).toBeNull();
    expect(await loadPortfolioReachTile(portfolio(long), SUPER)).toBeNull();
    expect(h.queryRaw).not.toHaveBeenCalled();
  });

  it("carries several research areas, as report 27 takes several (a paper in any)", async () => {
    const two = "area=area_a&area=area_b&from=2020&to=2024";
    expect(portfolio(two).areas).toEqual(["area_a", "area_b"]);
    const t = (await tile(two))!;
    expect(parse(qsOf(t.citedHref)).areas).toEqual(["area_a", "area_b"]);
    expect(await listLength(qsOf(t.citedHref))).toBe(t.cited);
    expect(await listLength(qsOf(t.totalHref))).toBe(t.total);
    // area_b has no paper: the same as area_a alone.
    expect(t).toMatchObject({ cited: (await tile("area=area_a&from=2020&to=2024"))!.cited });
  });

  it("carries a person type to report 27, which takes the same type filter", () => {
    expect(portfolioReachParams(portfolio("unit=dept:N1&type=full_time_faculty&from=2020&to=2024"))?.types).toEqual(["full_time_faculty"]);
  });

  it("carries one primary institution as report 27's primary affiliation, ANDed with the unit", async () => {
    const inst = "unit=dept:N2&inst=INST2&from=2020&to=2024";
    const t = (await tile(inst))!;
    expect(parse(qsOf(t.citedHref))).toMatchObject({ units: ["dept:N2"], insts: ["INST2"] });
    expect(await listLength(qsOf(t.citedHref))).toBe(t.cited);
    expect(await listLength(qsOf(t.totalHref))).toBe(t.total);
    // N2's papers are Ben Sample's, and he is at INST2: the affiliation narrows nothing here.
    const n2 = (await tile("unit=dept:N2&from=2020&to=2024"))!;
    expect(t).toEqual({
      ...n2,
      citedHref: t.citedHref,
      totalHref: t.totalHref,
      openHref: t.openHref,
      parts: n2.parts.map((x, i) => ({ ...x, href: t.parts[i].href })),
    });
    // Another institution: nobody in N2 is there.
    expect(await tile("unit=dept:N2&inst=INST1&from=2020&to=2024")).toMatchObject({ cited: 0, total: 0 });
  });

  it("carries several primary institutions straight through, as report 27 takes several (any of them)", async () => {
    const two = "inst=INST1&inst=INST2&from=2020&to=2024";
    expect(portfolioReachParams(portfolio(two))?.insts).toEqual(["INST1", "INST2"]);
    const t = (await tile(two))!;
    expect(t).not.toBeNull();
    for (const href of [t.citedHref, t.totalHref, t.openHref]) {
      expect(new URLSearchParams(qsOf(href)).getAll("inst"), href).toEqual(["INST1", "INST2"]);
    }
    expect(await listLength(qsOf(t.citedHref))).toBe(t.cited);
    expect(await listLength(qsOf(t.totalHref))).toBe(t.total);
    // Everyone in the fixture is at one of the two: the same as no institution filter.
    const all = (await tile("from=2020&to=2024"))!;
    expect([t.cited, t.total]).toEqual([all.cited, all.total]);
    // And more than either alone.
    const one = (await tile("inst=INST2&from=2020&to=2024"))!;
    expect(t.total).toBeGreaterThan(one.total);
  });
});

// ---------------------------------------------------------------------------
// The person type default (full-time faculty, 2026-11-29): every door that
// pins a person or a set says `type=any`, so a postdoc's links are not empty.
// ---------------------------------------------------------------------------

describe("the full-time faculty default and the links that mean any person type", () => {
  const POSTDOC = "eee1005";
  const pmidsOf = async (qs: string) => (await open(qs)).data.pubs.map((r) => r.pmid);
  /** The same link with no `type`: what it would mean without `type=any`. */
  const withoutType = (qs: string) => {
    const sp = new URLSearchParams(qs);
    sp.delete("type");
    return sp.toString();
  };

  it("a bare URL leaves out a postdoc's paper; type=any lists it, under the same stages and years", async () => {
    expect(await pmidsOf("")).not.toContain("115");
    expect(await pmidsOf("type=any&stage=T0&stage=T1&from=2020")).toContain("115");
    expect(await pmidsOf("type=postdoc&stage=T0&stage=T1&from=2020")).toEqual(["115"]);
  });

  it("the Bibliometrics block's links say type=any, and a postdoc's open their papers", async () => {
    cur = await resolveReachParams(scholarReachParams(POSTDOC)!);
    const reach = (await loadScholarReach(POSTDOC, SUPER))!;
    const clinical = reach.lines.find((l) => l.type === "clinical")!;
    expect(clinical.papers).toBe(1);
    for (const l of reach.lines) {
      expect(new URLSearchParams(qsOf(l.href)).getAll("type"), l.type).toEqual(["any"]);
      expect(await listLength(qsOf(l.href)), l.type).toBe(l.papers);
    }
    // Without it, the default person type would open nothing.
    expect(await listLength(withoutType(qsOf(clinical.href)))).toBe(0);
  });

  it("the portfolio tile: the page's person types (full-time faculty on a bare URL, every type on type=any), any type for one scholar", async () => {
    const portfolio = (qs: string) => parsePortfolioParams(new URLSearchParams(qs));
    const qs = `cwid=${POSTDOC}&from=2020&to=2025`;
    cur = await resolveReachParams(portfolioReachParams(portfolio(qs))!);
    const t = (await loadPortfolioReachTile(portfolio(qs), SUPER))!;
    expect(t).toMatchObject({ cited: 1, total: 1 });
    for (const href of [t.citedHref, t.totalHref]) {
      expect(new URLSearchParams(qsOf(href)).getAll("type")).toEqual(["any"]);
    }
    expect(await listLength(qsOf(t.citedHref))).toBe(1);
    expect(await listLength(withoutType(qsOf(t.citedHref)))).toBe(0);
    // The scholar page hands the report's bare defaults with the scholar: still any type.
    expect(portfolioReachParams({ ...portfolio(""), cwid: POSTDOC })!.types).toEqual([]);
    const typed = portfolioReachParams(portfolio("type=postdoc&from=2020&to=2025"))!;
    expect(new URLSearchParams(reachQueryString(typed)).getAll("type")).toEqual(["postdoc"]);
    // No type and no scholar (report 26's own page): full-time faculty on both
    // reports, so the postdoc's paper is not counted and the link opens
    // report 27 with Full-time faculty ticked.
    const page = "from=2020&to=2025";
    expect(portfolio(page).types).toEqual(["full_time_faculty"]);
    cur = await resolveReachParams(portfolioReachParams(portfolio(page))!);
    const dflt = (await loadPortfolioReachTile(portfolio(page), SUPER))!;
    for (const href of [dflt.citedHref, dflt.totalHref, dflt.openHref, ...dflt.parts.map((x) => x.href)]) {
      expect(new URLSearchParams(qsOf(href)).getAll("type")).toEqual(["full_time_faculty"]);
    }
    expect(await pmidsOf(qsOf(dflt.totalHref))).not.toContain("115");
    expect(await listLength(qsOf(dflt.totalHref))).toBe(dflt.total);
    // Every person type on report 26 (`type=any`) is every person type here:
    // the tile counts the postdoc's paper, as the page around it does.
    const any = `type=any&${page}`;
    cur = await resolveReachParams(portfolioReachParams(portfolio(any))!);
    const all = (await loadPortfolioReachTile(portfolio(any), SUPER))!;
    for (const href of [all.citedHref, all.totalHref, all.openHref]) {
      expect(new URLSearchParams(qsOf(href)).getAll("type")).toEqual(["any"]);
    }
    expect(await pmidsOf(qsOf(all.totalHref))).toContain("115");
  });

  it("People-row links keep the page's person type: any on an any-type page, the default on the default page", async () => {
    // The links a People row would carry (one paper is under the tab's
    // minimum, so the row itself is not listed here).
    const { p } = await open("view=people&type=any&stage=any");
    const links = reachLinks(p);
    for (const q of [links.personScope(POSTDOC), links.personBeyond(POSTDOC), links.personCitedBy(POSTDOC, "clinical")]) {
      expect(new URLSearchParams(q).getAll("type")).toEqual(["any"]);
      expect(await listLength(q)).toBe(1);
    }
    const dflt = await open("view=people");
    expect(new URLSearchParams(reachLinks(dflt.p).personScope("aaa1001")).getAll("type")).toEqual(["full_time_faculty"]);
  });

  it("the person-papers and paper-docs routes read the page's type=any: a postdoc's chip lists their paper", async () => {
    h.session.mockResolvedValue(SUPER);
    const { p } = await open("type=any&stage=any");
    const person = reachLinks(p).personCitedBy(POSTDOC, "clinical");
    cur = await resolveReachParams(parse(person));
    const people = await PERSON_PAPERS(
      new Request(`https://scholars.example/api/edit/reports/downstream-reach/person-papers?${person}`),
    );
    expect(((await people.json()) as { total: number }).total).toBe(1);
    const docs = reachQueryString(p, { view: "documents", pmid: "115", q: "", showAll: false, cby: null, showReviews: false });
    expect(new URLSearchParams(docs).getAll("type")).toEqual(["any"]);
    cur = { ...(await resolveReachParams(parse(docs))), ctypes: ["clinical"], docSort: "recent" };
    const res = await PAPER_DOCS(
      new Request(`https://scholars.example/api/edit/reports/downstream-reach/paper-docs?${docs}&only=clinical`),
    );
    const body = (await res.json()) as { groups: { type: string; total: number }[] };
    expect(body.groups.map((g) => [g.type, g.total])).toEqual([["clinical", 1]]);
  });

  it("the export carries the page's person type: type=any lists the postdoc's paper, the default does not", async () => {
    h.session.mockResolvedValue(SUPER);
    const sheetPmids = async (qs: string) => {
      cur = await resolveReachParams(parse(qs));
      const res = await GET(new Request(`https://scholars.example/api/edit/reports/downstream-reach?${qs}`));
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(await res.arrayBuffer());
      return (wb.getWorksheet("Publications")!.getSheetValues() as unknown[][]).filter(Boolean).slice(1).map((r) => String(r[1]));
    };
    const any = await open("type=any&stage=T0&stage=T1&from=2020");
    expect(await sheetPmids(reachQueryString(any.p, { q: "", showReviews: true }))).toContain("115");
    const dflt = await open("");
    expect(await sheetPmids(reachQueryString(dflt.p, { q: "", showReviews: true }))).not.toContain("115");
  });
});

describe("a Publications row's research areas", () => {
  const row = (pmid: string, id: string, label: string, score: string) => ({ pmid, id, label, score });

  it("loadPubAreas: the filter's rule, one keyed query, each paper's areas by score, highest first", async () => {
    h.queryRaw.mockImplementationOnce(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const text = strings.join("?").replace(/\s+/g, " ");
      expect(text).toContain("FROM publication_topic pt JOIN topic t ON t.id = pt.parent_topic_id");
      expect(text).toContain("pt.score >= ?");
      expect(text).toContain("GROUP BY pt.pmid, pt.parent_topic_id");
      const sql = Prisma.sql(strings, ...values);
      expect(sql.values).toEqual(["901", "902", "903", TOPIC_ACTIVITY_SCORE_FLOOR]);
      return [
        row("901", "area_low", "Low area", "0.4000"),
        row("901", "area_top", "Top area", "0.9000"),
        row("901", "area_mid", "Mid area", "0.6000"),
        // A tie: by name.
        row("902", "area_z", "Zeta area", "0.5000"),
        row("902", "area_b", "Beta area", "0.5000"),
      ];
    });
    const areas = await loadPubAreas(["901", "902", "903"]);
    expect(h.queryRaw).toHaveBeenCalledTimes(1);
    expect(areas.get("901")).toEqual([
      { id: "area_top", label: "Top area" },
      { id: "area_mid", label: "Mid area" },
      { id: "area_low", label: "Low area" },
    ]);
    expect(areas.get("902")!.map((a) => a.label)).toEqual(["Beta area", "Zeta area"]);
    // No area at the floor: no entry.
    expect(areas.has("903")).toBe(false);
  });

  it("no rows: no query; the download's rows: in chunks, never one query per row", async () => {
    h.queryRaw.mockClear();
    expect((await loadPubAreas([])).size).toBe(0);
    expect(h.queryRaw).not.toHaveBeenCalled();
    h.queryRaw.mockResolvedValue([]);
    await loadPubAreas(Array.from({ length: 5001 }, (_, i) => String(900_000 + i)));
    expect(h.queryRaw).toHaveBeenCalledTimes(2);
  });

  it("the page's rows carry their areas from ONE extra query on the page's pmids, not from the listing", async () => {
    const { p, data } = await open("stage=any");
    h.queryRaw.mockClear();
    const rows = await withReachPublicationDetails(p, data.pubs);
    const areaQueries = calls().filter((c) => c.text.includes("publication_topic"));
    expect(areaQueries).toHaveLength(1);
    expect(areaQueries[0].values).toEqual([...data.pubs.map((r) => r.pmid), TOPIC_ACTIVITY_SCORE_FLOOR]);
    expect(rows.find((r) => r.pmid === "101")!.areas).toEqual([{ id: "area_a", label: "Example area" }]);
    // No area: an empty list.
    expect(rows.find((r) => r.pmid === "102")!.areas).toEqual([]);
    // A paper listed under an area filter always shows that area.
    const under = await open("area=area_a&stage=any");
    const listed = await withReachPublicationDetails(under.p, under.data.pubs);
    expect(listed.length).toBeGreaterThan(0);
    for (const r of listed) expect(r.areas!.map((a) => a.id)).toContain("area_a");
  });

  it("an area's link: the same list with that one area in place of any ticked, the other filters kept, page 1", () => {
    const p = parse("area=area_a&area=area_b&unit=dept%3AN1&stage=T2&cby=patent&sort=year&q=example&page=3");
    const q = parse(reachLinks(p).area("area_c"));
    expect(q).toMatchObject({ ...p, areas: ["area_c"], page: 1 });
    // From another tab's params it still opens Publications.
    expect(parse(reachLinks({ ...p, view: "people" }).area("area_c")).view).toBe("publications");
  });
});

describe("loadReachAreas: the rail's research areas", () => {
  it("counts distinct papers per area at the filter's score floor, most papers first, unscored areas last", async () => {
    h.topics.mockResolvedValueOnce([
      { id: "area_a", label: "Alpha area" },
      { id: "area_b", label: "Beta area" },
      { id: "area_c", label: "Gamma area" },
      { id: "area_d", label: "Delta area" },
    ]);
    h.queryRaw.mockImplementationOnce(async (strings: TemplateStringsArray, ...vals: unknown[]) => {
      const sql = Prisma.sql(strings, ...vals);
      const text = sql.sql.replace(/\s+/g, " ");
      expect(text).toContain("COUNT(DISTINCT pt.pmid)");
      expect(text).toContain("pt.score >= ?");
      expect(text).not.toContain("JOIN");
      expect(sql.values).toEqual([TOPIC_ACTIVITY_SCORE_FLOOR]);
      return [
        { id: "area_a", n: 5n },
        { id: "area_b", n: 40n },
        { id: "area_c", n: 5n },
      ];
    });
    expect(await loadReachAreas()).toEqual([
      { id: "area_b", label: "Beta area", count: 40 },
      { id: "area_a", label: "Alpha area", count: 5 },
      { id: "area_c", label: "Gamma area", count: 5 },
      { id: "area_d", label: "Delta area", count: 0 },
    ]);
  });

  it("given the params, counts over the report's scope (people, years, stage) but never the area filter itself", async () => {
    h.topics.mockResolvedValueOnce([{ id: "area_a", label: "Alpha area" }]);
    let text = "";
    let values: unknown[] = [];
    h.queryRaw.mockImplementationOnce(async (strings: TemplateStringsArray, ...vals: unknown[]) => {
      const sql = Prisma.sql(strings, ...vals);
      text = sql.sql.replace(/\s+/g, " ");
      values = sql.values;
      return [{ id: "area_a", n: 3n }];
    });
    const p = parse("area=area_b&unit=dept%3AN1&from=2020&stage=T2");
    expect(await loadReachAreas(p)).toEqual([{ id: "area_a", label: "Alpha area", count: 3 }]);
    expect(text).toContain("FROM publication_topic pt JOIN (SELECT STRAIGHT_JOIN p.pmid");
    expect(text).toContain("ON ok.pmid = pt.pmid");
    expect(text).toContain("JOIN scholar s ON s.cwid = pa.cwid");
    expect(text).toContain("p.translational_stage IN (?)");
    expect(values).toEqual(expect.arrayContaining(["N1", 2020, "T2"]));
    expect(text).not.toContain("pt_a.parent_topic_id");
    expect(values).not.toContain("area_b");
  });
});
