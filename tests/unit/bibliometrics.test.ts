/**
 * The Bibliometrics report (`EDIT_BIBLIOMETRICS`): the h-index sums, the
 * minimum-paper rule for the written summary, the ranking and filters, and the
 * flag gate on the rail item and on the route. All people and papers invented.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ queryRaw: vi.fn(), identity: vi.fn(), authz: vi.fn(), load: vi.fn(), docx: vi.fn(), patentHref: vi.fn(), reach: vi.fn(), shared: vi.fn(), citing: vi.fn(), cited: vi.fn(), paperDocs: vi.fn() }));
vi.mock("@/lib/edit/request", async () => {
  const { NextResponse } = await import("next/server");
  return {
    resolveEditIdentity: h.identity,
    editOk: (payload: Record<string, unknown>) => NextResponse.json({ ok: true, ...payload }),
    editError: (status: number, error: string) => NextResponse.json({ ok: false, error }, { status }),
    logEditFailure: vi.fn(),
  };
});
vi.mock("@/lib/edit/overview-authz", () => ({ authorizeCvExport: h.authz }));
vi.mock("@/lib/edit/authz", () => ({ logEditDenial: vi.fn() }));
vi.mock("@/lib/edit/bibliometrics-loader", () => ({
  loadBibliometricsReport: h.load,
  loadCitingDocuments: h.citing,
  loadCitedNotable: h.cited,
  loadPaperDocs: h.paperDocs,
}));
vi.mock("@/lib/edit/bibliometrics-docx", () => ({ buildBibliometricsDocx: h.docx }));
vi.mock("@/lib/edit/bibliometrics-patents", () => ({ patentReportHref: h.patentHref }));
vi.mock("@/lib/edit/downstream-reach-entry", () => ({ loadScholarReach: h.reach, loadScholarSharedReach: h.shared }));
vi.mock("@/lib/db", () => ({ db: { read: { $queryRaw: h.queryRaw } } }));

import { GET } from "@/app/api/edit/bibliometrics/route";
import { visibleAttrKeys } from "@/components/edit/edit-page";
import {
  BIBLIOMETRICS_MIN_RATED_ARTICLES,
  BIBLIOMETRICS_TOP_PAPERS,
  buildBibliometricsReport,
  h5IndexOf,
  hIndexOf,
  parseBibliometricsFilters,
  patentsLine,
  listPanel,
  papersFor,
  rankPapers,
  reachTableRows,
  summaryText,
  unratedNote,
  type BibliometricsFilters,
  type BibliometricsPubRow,
} from "@/lib/edit/bibliometrics";
import { BIBLIOMETRICS_REACH_RULES } from "@/lib/edit/bibliometrics-reach-rules";
import {
  REACH_TYPE_DEFINITION,
  REACH_TYPES,
  listedFor,
  loadReachCounts,
  papersByType,
  parseReachParams,
  reachBeyondTypes,
  reachGroupOf,
  reachShare,
} from "@/lib/edit/downstream-reach-report";
import { Prisma } from "@/lib/generated/prisma/client";

const NOW = new Date("2026-11-25T12:00:00Z");
const NO_FILTERS: BibliometricsFilters = { authorship: "all", yearFrom: null, yearTo: null };

let seq = 0;
function pub(over: Partial<BibliometricsPubRow> = {}): BibliometricsPubRow {
  seq += 1;
  return {
    pmid: String(90000000 + seq),
    title: `Invented paper ${seq}`,
    authorsString: "Quill A, Vale J, Marsh T, Okafor N",
    journal: "Journal of Examples",
    year: 2020,
    volume: "12",
    issue: "3",
    pages: "100-9",
    doi: null,
    publicationType: "Academic Article",
    citationCount: 10,
    citedByCount: 8,
    nihPercentile: 50,
    relativeCitationRatio: 1,
    dateAddedToEntrez: new Date("2020-06-01T00:00:00Z"),
    authorityBodies: null,
    authorityCount: 0,
    guidelineCount: 0,
    consensusCount: 0,
    reviewCount: 0,
    patentFamilyCount: 0,
    position: 2,
    isFirst: false,
    isLast: false,
    ...over,
  };
}
const build = (visible: BibliometricsPubRow[], filters = NO_FILTERS, all = visible) =>
  buildBibliometricsReport({
    scholar: { cwid: "zzz9001", name: "Jordan Vale", hIndex: null },
    visible,
    all,
    filters,
    now: NOW,
    rules: BIBLIOMETRICS_REACH_RULES,
  });

describe("hIndexOf", () => {
  it("is the largest h with h papers cited at least h times", () => {
    expect(hIndexOf([])).toBe(0);
    expect(hIndexOf([0, 0])).toBe(0);
    expect(hIndexOf([10, 8, 5, 4, 3])).toBe(4);
    expect(hIndexOf([3, 3, 3])).toBe(3);
    expect(hIndexOf([1, 100])).toBe(1);
    expect(hIndexOf([25, 8, 5, 3, 3])).toBe(3);
  });
});

describe("h5IndexOf", () => {
  const at = (iso: string | null, citedByCount: number | null, year: number | null = null) => ({
    dateAddedToEntrez: iso ? new Date(iso) : null,
    citedByCount,
    year,
  });

  it("counts only papers added to PubMed in the five years before now", () => {
    const pubs = [
      at("2025-01-10T00:00:00Z", 9),
      at("2023-03-01T00:00:00Z", 7),
      at("2021-11-26T00:00:00Z", 5), // one day inside the window
      at("2021-11-25T00:00:00Z", 50), // on the cutoff day: out
      at("2015-05-05T00:00:00Z", 400),
    ];
    expect(h5IndexOf(pubs, NOW)).toBe(3);
    expect(hIndexOf(pubs.map((p) => p.citedByCount ?? 0))).toBe(5);
  });

  it("uses iCite counts, treating an unrated paper as uncited", () => {
    expect(h5IndexOf([at("2024-01-01T00:00:00Z", null), at("2024-01-01T00:00:00Z", 1)], NOW)).toBe(1);
  });

  it("falls back to 1 January of the publication year without an Entrez date", () => {
    expect(h5IndexOf([at(null, 4, 2022), at(null, 4, 2021), at(null, 4, null)], NOW)).toBe(1);
  });
});

describe("buildBibliometricsReport — the minimum-paper rule", () => {
  const rated = (n: number) => Array.from({ length: n }, () => pub({ nihPercentile: 95, isLast: true }));

  it("drops the summary below the minimum but keeps every figure", () => {
    const r = build([...rated(BIBLIOMETRICS_MIN_RATED_ARTICLES - 1), pub({ nihPercentile: null })]);
    expect(r.summary).toEqual([]);
    expect(r.output.total).toBe(BIBLIOMETRICS_MIN_RATED_ARTICLES);
    expect(r.metrics.ratedArticles).toBe(BIBLIOMETRICS_MIN_RATED_ARTICLES - 1);
    expect(r.metrics.topDecilePct).toBe(100);
    expect(r.papers.rows).toHaveLength(BIBLIOMETRICS_TOP_PAPERS);
  });

  it("writes the summary at the minimum, counting rated research articles only", () => {
    const r = build([
      ...rated(BIBLIOMETRICS_MIN_RATED_ARTICLES - 1),
      pub({ nihPercentile: 20, year: 2011, guidelineCount: 2 }),
      pub({ nihPercentile: 99, publicationType: "Review" }), // not a research article
    ]);
    expect(summaryText(r)).toEqual([
      "has published 10 research articles since 2011, 9 as first or senior author.",
      "1 of them (10%) was cited by clinical studies, trials, guidelines or patents, and 0 more only by systematic reviews.",
      "Of the 10 articles with an NIH percentile, 9 (90%) are in the top 10% of NIH-funded papers for their field and year, where 10% is expected.",
    ]);
  });

  it("says report 27's headline after the authorship clause: the reach group's share, then the reviews-only articles", () => {
    const r = build([
      ...rated(8),
      pub({ nihPercentile: 95, authorityCount: 3 }), // guidelines or policy
      pub({ nihPercentile: 95, trialCount: 1, reviewCount: 2 }), // a trial: the reviews do not matter
      pub({ nihPercentile: 95, reviewCount: 5 }), // systematic reviews only
      pub({ nihPercentile: 95, reviewCount: 1 }),
    ]);
    expect(summaryText(r)[1]).toBe(
      "2 of them (17%) were cited by clinical studies, trials, guidelines or patents, and 2 more only by systematic reviews.",
    );
    expect(r.summary[1]!.filter((p) => typeof p !== "string")).toEqual([
      { n: 2, list: "reach" },
      { n: 2, list: "reviewsOnly" },
    ]);
    // Nothing cites the work: still the sentence, at zero.
    expect(summaryText(build(rated(10)))[1]).toBe(
      "0 of them (0%) were cited by clinical studies, trials, guidelines or patents, and 0 more only by systematic reviews.",
    );
  });
});

describe("buildBibliometricsReport — figures", () => {
  it("counts output by position and by year, over research articles only", () => {
    const r = build([
      pub({ isFirst: true, position: 1, year: 2026 }),
      pub({ isFirst: true, isLast: true, position: 1, year: 2026 }), // sole author: first
      pub({ isLast: true, year: 2017 }),
      pub({ year: 2016 }), // before the ten charted years
      pub({ publicationType: "Editorial", year: 2026 }),
    ]);
    expect(r.output).toMatchObject({ first: 2, senior: 1, coAuthor: 1, total: 4 });
    expect(r.output.byYear).toHaveLength(10);
    expect(r.output.byYear[0]).toEqual({ year: 2017, count: 1, first: 0, senior: 1, co: 0 });
    expect(r.output.byYear[9]).toEqual({ year: 2026, count: 2, first: 2, senior: 0, co: 0 });
    // Each year's split adds up to its count.
    for (const y of r.output.byYear) expect(y.first + y.senior + y.co).toBe(y.count);
    expect(r.yearRange).toEqual({ min: 2016, max: 2026 });
  });

  it("reports unrated articles apart from the top-decile share", () => {
    const r = build([pub({ nihPercentile: 90 }), pub({ nihPercentile: 89.9 }), pub({ nihPercentile: null })]);
    expect(r.metrics).toMatchObject({ ratedArticles: 2, unratedArticles: 1, topDecilePct: 50 });
    expect(unratedNote(r)).toContain("1 article has no NIH percentile");
    // Beside the reach share, the note names the figure it is left out of.
    expect(unratedNote(r)).toMatch(/not counted in the NIH top 10% figure\.$/);
    expect(unratedNote(build([pub()]))).toBeNull();
  });

  it("takes the stored h-index when there is one and sums it otherwise; h5 uses every authorship", () => {
    const hidden = pub({ citedByCount: 30, dateAddedToEntrez: new Date("2025-01-01T00:00:00Z") });
    const shown = pub({ citedByCount: 30, dateAddedToEntrez: new Date("2025-01-01T00:00:00Z") });
    const r = build([shown], NO_FILTERS, [shown, hidden]);
    expect(r.metrics.hIndex).toBe(2);
    expect(r.metrics.h5Index).toBe(2);
    expect(r.output.total).toBe(1);
    const stored = buildBibliometricsReport({
      scholar: { cwid: "zzz9001", name: "Jordan Vale", hIndex: 41 },
      visible: [shown],
      all: [shown],
      filters: NO_FILTERS,
      now: NOW,
      rules: BIBLIOMETRICS_REACH_RULES,
    });
    expect(stored.metrics.hIndex).toBe(41);
  });

  it("counts papers cited per level", () => {
    const r = build([
      pub({ guidelineCount: 2, reviewCount: 5 }),
      pub({ reviewCount: 1, consensusCount: 1 }),
      pub({ authorityCount: 1, authorityBodies: [{ body: "NICE", count: 1 }] }),
    ]);
    expect(r.policy.map((l) => [l.level, l.papers])).toEqual([
      ["authority", 1],
      ["guideline", 1],
      ["consensus", 1],
      ["review", 2],
    ]);
  });
});

describe("patents citing the work", () => {
  it("counts the research articles in scope a patent cites, and carries each paper's count", () => {
    const article = pub({ patentFamilyCount: 14, nihPercentile: 99 });
    const review = pub({ patentFamilyCount: 1, publicationType: "Review" });
    const hidden = pub({ patentFamilyCount: 7 });
    const r = build([article, review, pub()], NO_FILTERS, [article, review, hidden]);
    // The loader fills the inventions, the cut-off and the link.
    // The review is not a research article: the summary and the card leave it out.
    expect(r.patents).toEqual({ papers: 1, inventions: 0, list: [], dataEnd: null, reportHref: null });
    expect(r.papers.rows.map((p) => p.patents)).toEqual([14, 0]);
  });

  it("words the line with its singulars, and has none when no patent cites the work", () => {
    const line = (papers: number, inventions: number) =>
      patentsLine({ papers, inventions, list: [], dataEnd: null, reportHref: null });
    expect(line(12, 1030)).toBe("12 papers cited by 1,030 patented inventions");
    expect(line(1, 1)).toBe("1 paper cited by 1 patented invention");
    expect(line(0, 0)).toBeNull();
    expect(build([pub()]).patents.papers).toBe(0);
  });
});

describe("most impactful papers", () => {
  it("ranks by percentile, then senior before first before co-author, then ratio, then citations", () => {
    const a = pub({ nihPercentile: 99, relativeCitationRatio: 1 });
    const b = pub({ nihPercentile: 98, isFirst: true, position: 1, relativeCitationRatio: 9 });
    const c = pub({ nihPercentile: 98, isLast: true, relativeCitationRatio: 2 });
    const d = pub({ nihPercentile: 98, isLast: true, relativeCitationRatio: 2, citationCount: 500 });
    const e = pub({ nihPercentile: 98, isLast: true, relativeCitationRatio: 3 });
    const unrated = pub({ nihPercentile: null, citationCount: 9000 });
    expect(rankPapers([unrated, c, b, a, d, e]).map((p) => p.pmid)).toEqual(
      [a, e, d, c, b, unrated].map((p) => p.pmid),
    );
  });

  it("filters by authorship and year, and reports how many matched", () => {
    const pubs = [
      pub({ year: 2012, isLast: true }),
      pub({ year: 2018, isFirst: true, position: 1 }),
      pub({ year: 2018 }),
      pub({ year: 2024 }),
    ];
    const lead = build(pubs, { authorship: "lead", yearFrom: null, yearTo: null });
    expect(lead.papers.matching).toBe(2);
    const window = build(pubs, { authorship: "all", yearFrom: 2015, yearTo: 2020 });
    expect(window.papers.rows.map((p) => p.dated.slice(0, 4))).toEqual(["2018", "2018"]);
    // Every section follows the filters but the h-index and h5-index.
    expect(window.output.total).toBe(2);
    expect(lead.output).toMatchObject({ first: 1, senior: 1, coAuthor: 0, total: 2 });
    const all = build(pubs);
    expect([window.metrics.hIndex, window.metrics.h5Index]).toEqual([all.metrics.hIndex, all.metrics.h5Index]);
    // The selects still offer every year, and the chart stops at the "to" year.
    expect(window.yearRange).toEqual({ min: 2012, max: 2024 });
    expect(window.output.byYear.map((y) => y.year)).toEqual([2015, 2016, 2017, 2018, 2019, 2020]);
  });

  it("says the years and the authorship the summary covers, and ends with patents when any cite the work", () => {
    const rated = (o: Partial<BibliometricsPubRow>) =>
      Array.from({ length: 12 }, (_, i) => pub({ nihPercentile: 50, year: 2010 + i, ...o }));
    const pubs = [...rated({ isLast: true }), pub({ year: 2015, guidelineCount: 1, patentFamilyCount: 3, nihPercentile: 95 })];
    const all = summaryText(build(pubs)).join(" ");
    expect(all).toMatch(/^has published 13 research articles since 2010, 12 as first or senior author\./);
    expect(all).toContain("1 of them (8%) was cited by clinical studies, trials, guidelines or patents");
    const lead = summaryText(build(pubs, { authorship: "lead", yearFrom: 2010, yearTo: 2021 })).join(" ");
    expect(lead).toMatch(/^has published 12 research articles as first or senior author from 2010 to 2021\./);
    // The co-authored paper the patents cite is out of scope: the share follows.
    expect(lead).toContain("0 of them (0%) were cited by");
  });

  it("lists the first three authors and bolds the scholar only in their own slot", () => {
    const [second, late, other] = build([
      pub({ nihPercentile: 99, position: 2 }),
      pub({ nihPercentile: 98, position: 4, authorsString: "Quill A, Marsh T, Okafor N, Vale J" }),
      pub({ nihPercentile: 97, position: 2, authorsString: "Quill A, Marsh T, Okafor N" }),
    ]).papers.rows;
    expect(second!.authors).toEqual([
      { name: "Quill A", bold: false },
      { name: "Vale J", bold: true },
      { name: "Marsh T", bold: false },
    ]);
    expect(second!.etAl).toBe(true);
    expect(second!.dated).toBe("2020;12(3):100-9");
    expect(late!.authors.some((a) => a.bold)).toBe(false);
    // Past the first three, the scholar is named after "et al." so the row says whose position it is.
    expect(late!.scholarAuthor).toBe("Vale J");
    expect(late!.authorCount).toBe(4);
    expect(second!.scholarAuthor).toBeNull();
    // The name in the scholar's slot is someone else's: no bold.
    expect(other!.authors.some((a) => a.bold)).toBe(false);
    expect(other!.etAl).toBe(false);
  });

  it("drops the ((…)) markers the stored author string puts around WCM authors", () => {
    const [marked] = build([
      pub({ nihPercentile: 99, position: 2, authorsString: "((Quill A)), ((Vale J)), Marsh T" }),
    ]).papers.rows;
    expect(marked!.authors).toEqual([
      { name: "Quill A", bold: false },
      { name: "Vale J", bold: true },
      { name: "Marsh T", bold: false },
    ]);
  });
});

describe("every count opens its list", () => {
  it("lists the papers behind the summary counts, the tiles and the author positions", () => {
    const first = pub({ isFirst: true, year: 2021, nihPercentile: 95, guidelineCount: 1 });
    const senior = pub({ isLast: true, year: 2019, nihPercentile: 40, patentFamilyCount: 2 });
    const co = pub({ year: 2022, nihPercentile: null });
    const r = build([first, senior, co]);
    expect(r.lists.all).toEqual([co.pmid, first.pmid, senior.pmid]);
    expect(r.lists.lead).toEqual([first.pmid, senior.pmid]);
    expect([r.lists.first, r.lists.senior, r.lists.co]).toEqual([[first.pmid], [senior.pmid], [co.pmid]]);
    expect(r.lists.rated).toEqual([first.pmid, senior.pmid]);
    expect(r.lists.topDecile).toEqual([first.pmid]);
    expect(papersFor(r, "topDecile").map((p) => p.title)).toEqual([first.title]);
    // A Downstream impact key reads its Articles cited list.
    expect(papersFor(r, "patent").map((p) => p.pmid)).toEqual([senior.pmid]);
    // Each paper is sent once, whatever the number of lists it is on.
    expect(Object.keys(r.articles).sort()).toEqual([first.pmid, senior.pmid, co.pmid].sort());
  });

  it("lists the h papers forming the h-index and h5-index, most cited first, from all publications and no filters", () => {
    const cited = (n: number, over: Partial<BibliometricsPubRow> = {}) => pub({ citedByCount: n, ...over });
    const old = cited(9, { year: 2012, dateAddedToEntrez: new Date("2012-03-01T00:00:00Z") });
    const review = cited(7, { publicationType: "Review", year: 2023, dateAddedToEntrez: new Date("2023-03-01T00:00:00Z") });
    const recent = [5, 3, 1].map((n) => cited(n, { year: 2024, dateAddedToEntrez: new Date("2024-03-01T00:00:00Z") }));
    const hidden = cited(4, { year: 2024, dateAddedToEntrez: new Date("2024-05-01T00:00:00Z") });
    const visible = [old, review, ...recent];
    const r = build(visible, { authorship: "lead", yearFrom: 2020, yearTo: null }, [...visible, hidden]);
    expect(r.metrics.hIndex).toBe(4);
    expect(r.lists.hCore).toEqual([old.pmid, review.pmid, recent[0]!.pmid, hidden.pmid]);
    expect(r.metrics.h5Index).toBe(3);
    expect(r.lists.h5Core).toEqual([review.pmid, recent[0]!.pmid, hidden.pmid]);
    expect(papersFor(r, "hCore").map((p) => p.nihCitations)).toEqual([9, 7, 5, 4]);
  });

  it("marks each summary count with the list it opens; summaryText gives the Word document's words", () => {
    const rated = Array.from({ length: 10 }, (_, i) => pub({ nihPercentile: 95, isLast: i < 4, guidelineCount: i === 0 ? 1 : 0 }));
    const r = build(rated);
    const counts = r.summary.flat().filter((p) => typeof p !== "string");
    expect(counts).toEqual([
      { n: 10, list: "all" },
      { n: 4, list: "lead" },
      { n: 1, list: "reach" },
      { n: 0, list: "reviewsOnly" },
      { n: 10, list: "rated" },
      { n: 10, list: "topDecile" },
    ]);
    expect(summaryText(r)[0]).toBe("has published 10 research articles since 2020, 4 as first or senior author.");
  });
});

describe("Downstream reach — report 27's counting", () => {
  // Invented articles, one per shape: each type alone, reviews only, nothing,
  // and a paper cited by two policy levels and a trial.
  const shapes = () => [
    pub({ nihPercentile: 70, year: 2021, guidelineCount: 6, consensusCount: 2, authorityCount: 1, trialCount: 1, reviewCount: 29 }),
    pub({ nihPercentile: 99, year: 2022, consensusCount: 1 }),
    pub({ nihPercentile: 60, year: 2022, trialCount: 2 }),
    pub({ nihPercentile: 50, year: 2023, clinicalCiteCount: 3 }),
    pub({ nihPercentile: 40, year: 2023, patentFamilyCount: 1, reviewCount: 3 }),
    pub({ nihPercentile: 98, year: 2024, reviewCount: 5 }),
    pub({ nihPercentile: 97, year: 2024 }),
    pub({ nihPercentile: 20, year: 2024, reviewCount: 1, publicationType: "Review" }), // not a research article
  ];

  it("gives the same share and per-type article counts as report 27's own counts query over the same articles", async () => {
    const pubs = shapes();
    const r = build(pubs);
    // Report 27's rollup counts query, answered from the same rollup columns.
    h.queryRaw.mockImplementation(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const text = Prisma.sql(strings, ...values).sql;
      expect(text).toContain("MAX((p.authority_count + p.guideline_count + p.consensus_count)) AS n_policy");
      expect(text).toContain("MAX(p.trial_count) AS n_trial");
      expect(text).toContain("MAX(p.clinical_cite_count) AS n_clinical");
      expect(text).toContain("MAX(p.patent_family_count) AS n_patent");
      expect(text).toContain("MAX(p.review_count) AS n_review");
      return pubs
        .filter((p) => p.publicationType === "Academic Article")
        .map((p) => ({
          pmid: p.pmid,
          year: p.year,
          stage: null,
          confidence: null,
          n_policy: p.authorityCount + p.guidelineCount + p.consensusCount,
          n_trial: p.trialCount ?? 0,
          n_clinical: p.clinicalCiteCount ?? 0,
          n_patent: p.patentFamilyCount,
          n_review: p.reviewCount,
        }))
        .filter((x) => x.n_policy + x.n_trial + x.n_clinical + x.n_patent + x.n_review > 0);
    });
    const rows = await loadReachCounts({ ...parseReachParams(new URLSearchParams()), stages: [], from: null, to: null, scope: null });
    const scope = r.output.total;
    const reach = listedFor(rows, reachBeyondTypes(REACH_TYPES)).length;
    expect(r.reach.groups).toEqual({
      reach,
      reviews: rows.filter((x) => reachGroupOf(x, REACH_TYPES) === "reviews").length,
      none: scope - rows.length,
    });
    expect(r.reach.groups).toEqual({ reach: 5, reviews: 1, none: 1 });
    expect(r.reach.share).toBe(reachShare(reach, scope));
    expect(r.reach.share).toBe("71%");
    expect(r.reach.phrase).toBe("clinical studies, trials, guidelines or patents");
    // Every type's Articles count is report 27's cited-by count.
    const byType = papersByType(rows);
    const rowOf = (key: string) => reachTableRows(r).find((x) => "key" in x && x.key === key) as { papers: number };
    expect(rowOf("policy").papers).toBe(byType.policy);
    expect(rowOf("trial").papers).toBe(byType.trial);
    expect(rowOf("clinical").papers).toBe(byType.clinical);
    expect(rowOf("patent").papers).toBe(byType.patent);
    expect(rowOf("review").papers).toBe(byType.review);
    // The groups' lists are the counts.
    expect(papersFor(r, "reach")).toHaveLength(5);
    expect(papersFor(r, "reviewsOnly")).toHaveLength(1);
    expect(papersFor(r, "notCited")).toHaveLength(1);
  });

  it("counts guidelines or policy as distinct articles across its three levels, never fewer than the largest", () => {
    const r = build([
      pub({ guidelineCount: 1, consensusCount: 1, authorityCount: 1 }),
      pub({ guidelineCount: 2 }),
      pub({ consensusCount: 1 }),
      pub({ authorityCount: 4 }),
      pub({ reviewCount: 3 }),
    ]);
    r.policy.find((l) => l.level === "guideline")!.documents = 3;
    r.policy.find((l) => l.level === "consensus")!.documents = 2;
    r.policy.find((l) => l.level === "authority")!.documents = 5;
    const rows = reachTableRows(r).filter((x): x is Extract<typeof x, { key: string }> => "key" in x);
    const policy = rows.find((x) => x.key === "policy")!;
    expect(policy.papers).toBe(4);
    expect(policy.papers).toBeGreaterThanOrEqual(Math.max(...rows.filter((x) => x.sub).map((x) => x.papers)));
    expect(papersFor(r, "policy")).toHaveLength(4);
    // A citing document has one level: the combined row's documents are the three levels' together.
    expect(policy.documents).toBe(10);
    expect(policy.level).toBe("policy");
  });

  it("lays the table out in report 27's type order, the subtypes under guidelines or policy, reviews below the line", () => {
    const r = build([pub()]);
    r.patents.dataEnd = "31 December 2025";
    expect(
      reachTableRows(r).map((x) => ("separator" in x ? `-- ${x.separator}` : `${x.sub ? "  " : ""}${x.label}${x.note ? ` (${x.note})` : ""}`)),
    ).toEqual([
      "Guidelines or policy",
      "  Clinical practice guidelines",
      "  Consensus statements",
      "  Health authorities and national academies",
      "Registered trials (excluding the article\u2019s own authors)",
      "Patents (patent data through 31 December 2025)",
      "Clinical studies (excluding the article\u2019s own authors)",
      "-- Also cited by \u00b7 not counted in the share above",
      "Systematic reviews and meta-analyses",
    ]);
    // Each type defined in report 27's words, in the Definitions too.
    for (const t of REACH_TYPES) expect(r.definitions.map((d) => d.text)).toContain(REACH_TYPE_DEFINITION[t]);
    // Patents above clinical studies (Paul, 2026-11-30), as report 27.
    expect(r.reach.types.map((t) => t.type)).toEqual(["policy", "trial", "patent", "clinical", "review"]);
  });

  it("ranks every article by Furthest reach, then citing documents, then NIH percentile, and tags its furthest type", () => {
    const r = build(shapes());
    const order = r.papers.reach.map((p) => [p.furthest, p.nihPercentile]);
    expect(order).toEqual([
      ["policy", 70], // 39 citing documents in all
      ["policy", 99],
      ["trial", 60],
      ["patent", 40],
      ["clinical", 50],
      ["review", 98],
      [null, 97],
    ]);
    // The NIH ranking is untouched, and the first paper's chips carry every type.
    expect(r.papers.rows.map((p) => p.nihPercentile)).toEqual([99, 98, 97, 70, 60, 50, 40]);
    expect(r.papers.reach[0]!.reach).toEqual({ policy: 9, trial: 1, clinical: 0, patent: 0, review: 29 });
    expect(r.papers.reach[0]).toMatchObject({ guidelines: 6, consensus: 2, authorities: 1 });
  });

  it("keeps the top ten under Furthest reach too, ranking articles nothing cites last", () => {
    const pubs = Array.from({ length: 14 }, (_, i) => pub({ nihPercentile: 90 - i, reviewCount: i === 13 ? 1 : 0 }));
    const r = build(pubs);
    expect(r.papers.reach).toHaveLength(10);
    expect(r.papers.reach[0]!.furthest).toBe("review");
    expect(r.papers.reach.slice(1).map((p) => p.nihPercentile)).toEqual([90, 89, 88, 87, 86, 85, 84, 83, 82]);
  });

  it("shows a scholar nothing cites downstream at 0%, all in the not-cited group, with zeros in the table", () => {
    const r = build([pub(), pub({ year: 2021 })]);
    expect(r.reach).toMatchObject({ share: "0%", scope: 2, groups: { reach: 0, reviews: 0, none: 2 } });
    for (const x of reachTableRows(r)) if ("key" in x) expect([x.papers, x.documents]).toEqual([0, 0]);
    expect(r.papers.reach.every((p) => p.furthest === null)).toBe(true);
    // No articles at all: 0% of nothing.
    expect(build([]).reach).toMatchObject({ share: "0%", scope: 0, groups: { reach: 0, reviews: 0, none: 0 }, byYear: [] });
  });

  it("gives each year in scope its share and reviews-only count, report 27's strip, the last ten years oldest first", () => {
    const r = build([...shapes(), ...Array.from({ length: 12 }, (_, i) => pub({ year: 2005 + i }))]);
    expect(r.reach.byYear).toHaveLength(10);
    expect(r.reach.byYear.at(-1)).toEqual({ year: 2024, scope: 2, reach: 0, reviews: 1, share: "0%" });
    expect(r.reach.byYear.find((y) => y.year === 2022)).toEqual({ year: 2022, scope: 2, reach: 2, reviews: 0, share: "100%" });
  });

  it("writes the Word document's Downstream reach with the tab's headline, rows and labels", async () => {
    const { buildBibliometricsDocx } = await vi.importActual<typeof import("@/lib/edit/bibliometrics-docx")>(
      "@/lib/edit/bibliometrics-docx",
    );
    const JSZip = (await import("jszip")).default;
    const r = build([...Array.from({ length: 10 }, () => pub({ nihPercentile: 95 })), ...shapes()]);
    const xml = await (await JSZip.loadAsync(await buildBibliometricsDocx(r))).file("word/document.xml")!.async("string");
    // The document's text: its <w:t> runs, joined.
    const text = [...xml.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map((m) => m[1]).join("");
    expect(text).toContain("Downstream reach");
    expect(text).not.toContain("Downstream impact");
    expect(text).toContain("29% of 17 articles were cited by clinical studies, trials, guidelines or patents; 1 more only by systematic reviews; 11 not cited downstream.");
    expect(text).toContain("5 of them (29%) were cited by clinical studies, trials, guidelines or patents, and 1 more only by systematic reviews.");
    for (const label of ["Guidelines or policy", "Clinical practice guidelines", "Registered trials", "Also cited by \u00b7 not counted in the share above"]) {
      expect(text).toContain(label);
    }
  });

  it("names each reach group's list in report 27's words", () => {
    const r = build([pub()]);
    expect(listPanel(r, "reach").noun[1]).toBe("articles cited by clinical studies, trials, guidelines or patents");
    expect(listPanel(r, "reviewsOnly").noun[1]).toBe("articles cited only by systematic reviews");
    expect(listPanel(r, "notCited").noun[1]).toBe("articles not cited downstream");
    expect(listPanel(r, "policy").noun[1]).toBe("articles cited in guidelines or policy");
  });
});

describe("parseBibliometricsFilters", () => {
  it("reads the three filters and ignores junk", () => {
    expect(parseBibliometricsFilters(new URLSearchParams("authorship=lead&from=2015&to=2024"))).toEqual({
      authorship: "lead",
      yearFrom: 2015,
      yearTo: 2024,
    });
    expect(parseBibliometricsFilters(new URLSearchParams("authorship=x&from=abc&to=99999"))).toEqual(NO_FILTERS);
  });
});

describe("EDIT_BIBLIOMETRICS — the rail item", () => {
  type Mode = Parameters<typeof visibleAttrKeys>[0];
  const MODES: Mode[] = ["self", "superuser", "comms_steward", "proxy", "unit-admin", "read-only"];
  // cvEnabled (7th) and bibliometricsEnabled (16th, last) set together.
  const keys = (mode: Mode, on: boolean) =>
    visibleAttrKeys(mode, false, false, false, false, false, on, false, false, false, false, false, false, false, false, on);

  it("is absent with the flag off, on every surface", () => {
    for (const mode of MODES) expect(keys(mode, false)).not.toContain("bibliometrics");
    expect(visibleAttrKeys("self", false)).not.toContain("bibliometrics");
  });

  it("is offered wherever the CV export is, with the flag on", () => {
    for (const mode of MODES) {
      const k = keys(mode, true);
      expect(k).toContain("bibliometrics");
      expect(k).toContain("cv");
    }
  });
});

describe("GET /api/edit/bibliometrics", () => {
  const get = (qs = "") => GET(new NextRequest(`http://localhost/api/edit/bibliometrics?${qs}`));
  const SESSION = { cwid: "zzz9001", isSuperuser: false };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("EDIT_BIBLIOMETRICS", "on");
    h.identity.mockResolvedValue({ session: SESSION, realCwid: "zzz9001", impersonatedCwid: null });
    h.authz.mockResolvedValue({ ok: true, viaUnitAdminUnit: null });
    h.load.mockImplementation(async () => ({
      scholar: { cwid: "zzz9001", name: "Jordan Vale" },
      patents: { papers: 0, inventions: 0, dataEnd: null, reportHref: null },
    }));
    h.patentHref.mockResolvedValue("/edit/reports/patent-citations?person=zzz9002");
    h.docx.mockResolvedValue(Buffer.from("docx"));
    h.reach.mockResolvedValue(null);
    h.shared.mockResolvedValue(null);
    h.citing.mockResolvedValue({ docs: [DOC], total: 1 });
    h.cited.mockResolvedValue({ "90000101": LINE });
  });
  const LINE = { kind: "Health authority report", ref: "WHO", facts: null, year: 2023, title: "An invented guideline", url: null };
  const DOC = { id: 7, ...LINE, pmids: ["90000101"] };
  const FIRST_PAGE = { offset: 0, sort: "newest", q: "" };

  it("part=citing answers one level's citing documents, inside the filters, and never loads the report", async () => {
    const res = await get("cwid=zzz9002&part=citing&level=authority&authorship=lead&from=2018");
    expect(await res.json()).toEqual({ ok: true, docs: [DOC], total: 1 });
    expect(h.citing).toHaveBeenCalledWith("zzz9002", { authorship: "lead", yearFrom: 2018, yearTo: null }, "authority", FIRST_PAGE);
    expect(h.load).not.toHaveBeenCalled();
    await get("part=citing&level=trial");
    expect(h.citing).toHaveBeenLastCalledWith("zzz9001", { authorship: "all", yearFrom: null, yearTo: null }, "trial", FIRST_PAGE);
    // The Guidelines or policy row: its three levels in one list.
    await get("part=citing&level=policy");
    expect(h.citing).toHaveBeenLastCalledWith("zzz9001", expect.anything(), "policy", FIRST_PAGE);
  });

  it("part=citing passes the page, order and search on, and drops a stray value", async () => {
    await get("part=citing&level=review&offset=200&sort=title&q=%20heart%20");
    expect(h.citing).toHaveBeenLastCalledWith("zzz9001", expect.anything(), "review", { offset: 200, sort: "title", q: "heart" });
    await get("part=citing&level=review&offset=-5&sort=bogus");
    expect(h.citing).toHaveBeenLastCalledWith("zzz9001", expect.anything(), "review", FIRST_PAGE);
    await get("part=citing&level=review&offset=1.5");
    expect(h.citing).toHaveBeenLastCalledWith("zzz9001", expect.anything(), "review", FIRST_PAGE);
  });

  it("part=cited answers each article's Cited by line, for one row and one page of PMIDs", async () => {
    const res = await get("cwid=zzz9002&part=cited&level=trial&pmids=90000101,90000102&authorship=lead");
    expect(await res.json()).toEqual({ ok: true, notable: { "90000101": LINE } });
    expect(h.cited).toHaveBeenCalledWith("zzz9002", { authorship: "lead", yearFrom: null, yearTo: null }, "trial", [
      "90000101",
      "90000102",
    ]);
    expect(h.load).not.toHaveBeenCalled();
    // Patents too: their row lists articles.
    await get("part=cited&level=patent&pmids=90000101,x1");
    expect(h.cited).toHaveBeenLastCalledWith("zzz9001", expect.anything(), "patent", ["90000101"]);
  });

  it("part=cited refuses an unknown row, no PMIDs or more than a page, behind the same target check", async () => {
    const many = Array.from({ length: 101 }, (_, i) => String(90000000 + i)).join(",");
    for (const qs of ["part=cited&pmids=1", "part=cited&level=bogus&pmids=1", "part=cited&level=trial", `part=cited&level=trial&pmids=${many}`]) {
      expect((await get(qs)).status).toBe(400);
    }
    h.authz.mockResolvedValue({ ok: false, reason: "not_self" });
    expect((await get("cwid=zzz9002&part=cited&level=trial&pmids=1")).status).toBe(403);
    expect(h.cited).not.toHaveBeenCalled();
    h.authz.mockResolvedValue({ ok: true, viaUnitAdminUnit: null });
    h.cited.mockResolvedValueOnce(null);
    expect((await get("part=cited&level=trial&pmids=1")).status).toBe(404);
    h.cited.mockRejectedValueOnce(new Error("boom"));
    expect((await get("part=cited&level=trial&pmids=1")).status).toBe(500);
  });

  it("part=paper-docs answers a paper's chip lists under this tab's own gate, report 27's shape, no-store", async () => {
    const GROUPS = { groups: [{ type: "trial", total: 1, docs: [] }] };
    h.paperDocs.mockResolvedValue(GROUPS);
    const res = await get("cwid=zzz9002&part=paper-docs&pmid=90000101&only=trial&authorship=lead&from=2018");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(GROUPS);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(h.paperDocs).toHaveBeenCalledWith("zzz9002", { authorship: "lead", yearFrom: 2018, yearTo: null }, "90000101", "trial");
    expect(h.load).not.toHaveBeenCalled();
    // Every type without `only`.
    await get("part=paper-docs&pmid=90000101");
    expect(h.paperDocs).toHaveBeenLastCalledWith("zzz9001", expect.anything(), "90000101", null);
    // A bad PMID or type is refused; a paper outside the scholar's visible articles in scope is a 404.
    expect((await get("part=paper-docs")).status).toBe(400);
    expect((await get("part=paper-docs&pmid=abc")).status).toBe(400);
    expect((await get("part=paper-docs&pmid=90000101&only=bogus")).status).toBe(400);
    h.paperDocs.mockResolvedValueOnce(null);
    expect((await get("part=paper-docs&pmid=90000199")).status).toBe(404);
    h.paperDocs.mockRejectedValueOnce(new Error("boom"));
    expect((await get("part=paper-docs&pmid=90000101")).status).toBe(500);
    // The CV-export rule runs first: a refused viewer reads nothing.
    h.paperDocs.mockClear();
    h.authz.mockResolvedValue({ ok: false, reason: "not_self" });
    expect((await get("cwid=zzz9002&part=paper-docs&pmid=90000101")).status).toBe(403);
    expect(h.paperDocs).not.toHaveBeenCalled();
  });

  it("part=citing refuses an unknown level, and sits behind the same target check", async () => {
    for (const qs of ["part=citing", "part=citing&level=patent", "part=citing&level=bogus"]) {
      expect((await get(qs)).status).toBe(400);
    }
    h.authz.mockResolvedValue({ ok: false, reason: "not_self" });
    expect((await get("cwid=zzz9002&part=citing&level=guideline")).status).toBe(403);
    expect(h.citing).not.toHaveBeenCalled();
  });

  it("part=citing 404s for a cwid with no scholar and 500s when the read fails", async () => {
    h.citing.mockResolvedValueOnce(null);
    expect((await get("part=citing&level=review")).status).toBe(404);
    h.citing.mockRejectedValueOnce(new Error("boom"));
    expect((await get("part=citing&level=review")).status).toBe(500);
  });

  it("404s before any session or database work unless the flag is exactly on", async () => {
    for (const value of ["off", "true", ""]) {
      vi.stubEnv("EDIT_BIBLIOMETRICS", value);
      expect((await get()).status).toBe(404);
    }
    expect(h.identity).not.toHaveBeenCalled();
    expect(h.load).not.toHaveBeenCalled();
  });

  it("401s without a session", async () => {
    h.identity.mockResolvedValue(null);
    expect((await get()).status).toBe(401);
  });

  it("refuses a target the CV-export rule refuses, and reads nothing", async () => {
    h.authz.mockResolvedValue({ ok: false, reason: "not_self" });
    const res = await get("cwid=zzz9002");
    expect(res.status).toBe(403);
    expect(h.authz.mock.calls[0]![0]).toMatchObject({ entityId: "zzz9002", realCwid: "zzz9001" });
    expect(h.load).not.toHaveBeenCalled();
  });

  it("defaults to the session's own report and passes the filters through", async () => {
    const res = await get("authorship=lead&from=2015");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, report: { scholar: { cwid: "zzz9001" } } });
    expect(h.load).toHaveBeenCalledWith("zzz9001", { authorship: "lead", yearFrom: 2015, yearTo: null });
    expect(h.docx).not.toHaveBeenCalled();
  });

  it("returns the same report as a Word attachment with format=docx", async () => {
    const res = await get("format=docx&to=2020");
    expect(res.headers.get("Content-Type")).toContain("wordprocessingml");
    expect(res.headers.get("Content-Disposition")).toBe('attachment; filename="bibliometrics-zzz9001.docx"');
    expect(h.docx).toHaveBeenCalledWith(await h.load.mock.results[0]!.value);
    expect(h.load).toHaveBeenCalledWith("zzz9001", { authorship: "all", yearFrom: null, yearTo: 2020 });
  });

  it("adds the link to report 25, decided for this viewer, only when a patent cites the work", async () => {
    await get();
    expect(h.patentHref).not.toHaveBeenCalled();

    h.load.mockImplementation(async () => ({
      scholar: { cwid: "zzz9002", name: "Rowan Marsh" },
      patents: { papers: 3, inventions: 5, dataEnd: "31 December 2025", reportHref: null },
    }));
    const { report } = await (await get("cwid=zzz9002")).json();
    expect(report.patents.reportHref).toBe("/edit/reports/patent-citations?person=zzz9002");
    expect(h.patentHref).toHaveBeenCalledWith(SESSION, "zzz9002");

    // A viewer who may not open report 25 gets no link.
    h.patentHref.mockResolvedValue(null);
    expect((await (await get("cwid=zzz9002")).json()).report.patents.reportHref).toBeNull();
  });

  it("404s for a cwid with no scholar", async () => {
    h.load.mockResolvedValue(null);
    expect((await get()).status).toBe(404);
  });

  it("the report request answers exactly as before and never loads the Downstream reach block", async () => {
    expect(await (await get()).json()).toEqual({ ok: true, report: await h.load.mock.results[0]!.value });
    await get("authorship=lead&from=2020");
    await get("format=docx");
    expect(h.reach).not.toHaveBeenCalled();
  });

  it("part=reach answers the block alone, for the target scholar and the viewer's session", async () => {
    const reach = { lines: [{ type: "clinical", label: "Clinical studies", papers: 3, href: "/edit/reports/27?person=zzz9002" }], note: "n" };
    h.reach.mockResolvedValue(reach);
    expect(await (await get("cwid=zzz9002&part=reach")).json()).toEqual({ ok: true, reach });
    expect(h.reach).toHaveBeenCalledWith("zzz9002", SESSION);
    // The report is not loaded for it.
    expect(h.load).not.toHaveBeenCalled();
  });

  it("part=reach sits behind the same flag, session and target check as the report", async () => {
    h.authz.mockResolvedValue({ ok: false, reason: "not_self" });
    expect((await get("cwid=zzz9002&part=reach")).status).toBe(403);
    h.identity.mockResolvedValue(null);
    expect((await get("part=reach")).status).toBe(401);
    vi.stubEnv("EDIT_BIBLIOMETRICS", "off");
    expect((await get("part=reach")).status).toBe(404);
    expect(h.reach).not.toHaveBeenCalled();
  });

  it("part=reach carries the Shared reach box inside the block, loaded beside it for the same scholar and session", async () => {
    const reach = { lines: [], note: "n" };
    const shared = { definition: "d", minShared: 1, rows: [], tooWide: false, href: "/edit/reports/27?person=zzz9002&view=shared" };
    h.reach.mockResolvedValue(reach);
    h.shared.mockResolvedValue(shared);
    expect(await (await get("cwid=zzz9002&part=reach")).json()).toEqual({ ok: true, reach: { ...reach, shared } });
    expect(h.shared).toHaveBeenCalledWith("zzz9002", SESSION);
    // No box for this viewer (or it failed): the block alone. No block: no box either.
    h.shared.mockResolvedValue(null);
    expect(await (await get("cwid=zzz9002&part=reach")).json()).toEqual({ ok: true, reach });
    h.shared.mockRejectedValue(new Error("boom"));
    expect(await (await get("cwid=zzz9002&part=reach")).json()).toEqual({ ok: true, reach });
    h.reach.mockResolvedValue(null);
    h.shared.mockResolvedValue(shared);
    expect(await (await get("cwid=zzz9002&part=reach")).json()).toEqual({ ok: true, reach: null });
  });

  it("part=reach answers null when there is no block, or it fails to load", async () => {
    expect(await (await get("part=reach")).json()).toEqual({ ok: true, reach: null });
    h.reach.mockRejectedValue(new Error("boom"));
    const res = await get("part=reach");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, reach: null });
  });
});

describe("translational stage section", () => {
  const staged = (stage: string | null, confidence: string | null, over: Partial<BibliometricsPubRow> = {}) =>
    pub({ translationalStage: stage, translationalStageConfidence: confidence, ...over });
  const withStages = (visible: BibliometricsPubRow[], filters = NO_FILTERS) =>
    buildBibliometricsReport({
      scholar: { cwid: "zzz9001", name: "Jordan Vale", hIndex: null },
      visible,
      all: visible,
      filters,
      now: NOW,
      rules: BIBLIOMETRICS_REACH_RULES,
      stagesEnabled: true,
    });

  it("is absent, with no stage definition, while stage data is off", () => {
    const r = build([staged("T0", "high")]);
    expect(r.stages).toBeNull();
    expect(r.definitions.some((d) => d.term === "Translational stage")).toBe(false);
  });

  it("counts by report 26's rule, adds up, and lists each bucket's papers newest first", () => {
    const pubs = [
      staged("T0", "high", { year: 2019 }),
      staged("T0", null, { year: 2022 }),
      staged("T2", "medium"),
      staged("T1", "low"), // unsure: No stage
      staged("NA", "high"), // outside the spectrum: No stage
      staged(null, null),
      staged("T2", "high", { publicationType: "Review" }), // not a research article
    ];
    const s = withStages(pubs).stages!;
    expect(s.counts).toEqual({ T0: 2, T1: 0, T2: 1, "T3-4": 0, none: 3 });
    // Shares are among the 3 staged papers only (No stage is not in the denominator).
    expect(s.shares).toEqual({ T0: 67, T1: 0, T2: 33, "T3-4": 0 });
    expect(s.papers.T0.map((p) => p.year)).toEqual([2022, 2019]);
    expect(Object.values(s.papers).flat()).toHaveLength(6);
    expect(s.portfolioHref).toBeNull();
    expect(withStages(pubs).definitions.at(-2)?.term).toBe("Translational stage");
  });

  it("follows the Authorship and year filters", () => {
    const pubs = [
      staged("T0", "high", { isFirst: true, year: 2021 }),
      staged("T0", "high", { year: 2021 }), // co-author
      staged("T1", "high", { isLast: true, year: 2015 }),
    ];
    expect(withStages(pubs, { authorship: "lead", yearFrom: null, yearTo: null }).stages!.counts).toEqual({
      T0: 1, T1: 1, T2: 0, "T3-4": 0, none: 0,
    });
    expect(withStages(pubs, { authorship: "all", yearFrom: 2020, yearTo: null }).stages!.counts.T0).toBe(2);
    expect(withStages(pubs, { authorship: "all", yearFrom: 2020, yearTo: null }).stages!.counts.T1).toBe(0);
  });

  it("the Word document carries the table only when the section is on", async () => {
    const { buildBibliometricsDocx } = await vi.importActual<typeof import("@/lib/edit/bibliometrics-docx")>(
      "@/lib/edit/bibliometrics-docx",
    );
    const JSZip = (await import("jszip")).default;
    const xml = async (r: ReturnType<typeof build>) =>
      (await JSZip.loadAsync(await buildBibliometricsDocx(r))).file("word/document.xml")!.async("string");
    const pubs = [staged("T2", "high")];
    expect(await xml(withStages(pubs))).toContain("Translational stage");
    expect(await xml(build(pubs))).not.toContain("Translational stage");
  });
});
