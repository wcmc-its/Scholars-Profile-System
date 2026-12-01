/**
 * Patents citing one scholar's work, on the Bibliometrics tab: the count of
 * citing inventions the tab load adds, the Excel download (which papers it
 * covers, its sheets, its route's flag and access rule) and the link to report
 * 25. Every query must stay inside the scholar's visible PMIDs: access here is
 * the CV-export rule on one scholar, with no unit scope behind it. All people,
 * papers, patents and assignees are invented.
 */
import ExcelJS from "exceljs";
import { NextRequest } from "next/server";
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
  identity: vi.fn(),
  authz: vi.fn(),
  denial: vi.fn(),
  scholar: vi.fn(),
  authorships: vi.fn(),
  queryRaw: vi.fn(),
  links: vi.fn(),
  suppressions: vi.fn(),
}));
vi.mock("@/lib/db", () => ({
  db: {
    read: {
      scholar: { findUnique: h.scholar },
      publicationAuthor: { findMany: h.authorships },
      publicationCitingDocument: { findMany: h.links },
      $queryRaw: h.queryRaw,
    },
    write: {},
  },
}));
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
vi.mock("@/lib/edit/authz", () => ({ logEditDenial: h.denial }));
vi.mock("@/lib/api/manual-layer", () => ({
  loadPublicationSuppressions: h.suppressions,
  isAuthorHidden: (s: { hidden: Set<string> }, pmid: string) => s.hidden.has(pmid),
}));
vi.mock("@/lib/api/publication-detail", () => ({ readPolicyCitations: vi.fn(async () => null) }));
vi.mock("@/lib/edit/report-meta", () => ({ reportMetaFor: vi.fn(async () => ({ slug: "patent-citations" })) }));

import { GET } from "@/app/api/edit/bibliometrics/patents/route";
import { OWN_PATENTS_NOTE } from "@/lib/edit/bibliometrics";
import { loadBibliometricsReport, loadCitedNotable, loadCitingDocuments, loadPaperDocs } from "@/lib/edit/bibliometrics-loader";
import {
  buildScholarPatentWorkbook,
  loadScholarPatentCitations,
  patentReportHref,
} from "@/lib/edit/bibliometrics-patents";
import { Prisma } from "@/lib/generated/prisma/client";

const CWID = "zzz9001";
/** Rollup counts: two visible cited papers, three cited papers the tab does
 *  not show, one visible paper no patent cites. */
const PAPERS = [
  { pmid: "90000101", publicationType: "Academic Article", patentFamilyCount: 2, year: 2012, isLast: true },
  { pmid: "90000102", publicationType: "Review", patentFamilyCount: 1, year: 2015 },
  { pmid: "90000103", publicationType: "Academic Article", patentFamilyCount: 3 }, // the scholar hid it
  { pmid: "90000104", publicationType: "Academic Article", patentFamilyCount: 1 }, // taken down whole
  { pmid: "90000105", publicationType: "Erratum", patentFamilyCount: 1 }, // never displayed
  { pmid: "90000106", publicationType: "Academic Article", patentFamilyCount: 0 },
];
const VISIBLE_CITED = ["90000101", "90000102"];
const NOT_SHOWN = ["90000103", "90000104", "90000105"];

const authorship = (p: (typeof PAPERS)[number]) => ({
  position: 3,
  isFirst: false,
  isLast: p.isLast ?? false,
  publication: {
    pmid: p.pmid,
    title: `Invented <i>paper</i> ${p.pmid}`,
    authorsString: "Quill A, Marsh T, Vale J",
    journal: "Journal of Examples",
    year: p.year ?? 2010,
    volume: null,
    issue: null,
    pages: null,
    doi: null,
    publicationType: p.publicationType,
    citationCount: 5,
    citedByCount: 5,
    nihPercentile: null,
    relativeCitationRatio: null,
    dateAddedToEntrez: null,
    authorityBodies: null,
    authorityCount: 0,
    guidelineCount: 0,
    consensusCount: 0,
    reviewCount: 0,
    patentFamilyCount: p.patentFamilyCount,
  },
});

/** `rep`, as report 25's `REP_SQL` builds it: application flag, year, document id. */
const rep = (application: boolean, year: number, id: number) =>
  `${application ? 1 : 0}${year}${String(id).padStart(10, "0")}`;
const docRow = (id: number, external_id: string, details: object) => ({
  id,
  title: `Example composition ${id}`,
  url: `https://patents.example.org/${external_id}`,
  external_id,
  details: JSON.stringify(details),
});

/** Every `$queryRaw` call so far: one-spaced text plus bound values. */
const calls = () =>
  h.queryRaw.mock.calls.map((c) => {
    const [strings, ...values] = c as [TemplateStringsArray, ...unknown[]];
    const sql = Prisma.sql(strings, ...values);
    return { text: sql.sql.replace(/\s+/g, " "), values: sql.values };
  });
const linkQueries = () => calls().filter((c) => c.text.includes("publication_citing_document"));

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("EDIT_BIBLIOMETRICS", "on");
  h.identity.mockResolvedValue({ session: { cwid: CWID, isSuperuser: false }, realCwid: CWID, impersonatedCwid: null });
  h.authz.mockResolvedValue({ ok: true, viaUnitAdminUnit: null });
  h.scholar.mockResolvedValue({ cwid: CWID, preferredName: "Jordan Vale", hIndex: 9 });
  h.authorships.mockImplementation(async (args: { where: { cwid?: string } }) =>
    args.where.cwid ? PAPERS.map(authorship) : [],
  );
  h.suppressions.mockResolvedValue({ hidden: new Set(["90000103"]), darkPmids: new Set(["90000104"]) });
  h.queryRaw.mockImplementation(async (strings: TemplateStringsArray) => {
    const text = strings.join("?").replace(/\s+/g, " ");
    if (text.includes("GROUP BY ok.pmid, d.dedup_key")) {
      return [
        // One family of three documents cites both papers; an application cites the first alone.
        { pmid: "90000101", dedup_key: "15000001", docs: 3n, rep: rep(false, 2019, 2), latest: 2023, front: 1n, body: 1n },
        { pmid: "90000101", dedup_key: "17000002", docs: 1n, rep: rep(true, 2022, 1), latest: 2022, front: 0n, body: 1n },
        { pmid: "90000102", dedup_key: "15000001", docs: 1n, rep: rep(false, 2019, 2), latest: 2019, front: 1n, body: 0n },
      ];
    }
    if (text.includes("GROUP BY d.dedup_key")) {
      return [
        { dedup_key: "15000001", papers: 2n, docs: 3n, rep: rep(false, 2019, 2) },
        { dedup_key: "17000002", papers: 1n, docs: 1n, rep: rep(true, 2022, 1) },
      ];
    }
    if (text.includes("WHERE d.id IN")) {
      return [
        docRow(1, "us-2022000001-a1", { kind: "application", assignees: [], inventors: [{ first: "Ada", last: "Sample" }] }),
        docRow(2, "us-90000002-b2", { kind: "grant", assignees: ["Example Biotech, Inc."], inventors: [{ first: "Ben", last: "Fixture" }] }),
      ];
    }
    if (text.includes("AS n FROM")) return [{ n: 2n }];
    return [];
  });
});
afterEach(() => vi.unstubAllEnvs());

/** A stored patent document, as the tab's links read selects it. */
const patentDoc = (id: number, dedupKey: string, year: number, grant: boolean) => ({
  id,
  level: "patent",
  externalId: grant ? `us-9000000${id}-b2` : `us-202200000${id}-a1`,
  title: `Example composition ${id}`,
  year,
  url: `https://patents.google.com/patent/US9000000${id}B2/en`,
  dedupKey,
  details: grant
    ? { kind: "grant", grantDate: `${year}-01-02`, assignees: ["Example Biotech, Inc."], inventors: [{ first: "Ben", last: "Fixture" }] }
    : { kind: "application", publicationDate: `${year}-03-04`, assignees: [], inventors: [{ first: "Ada", last: "Sample" }] },
});
/** One family of three documents cites both papers; an application cites the first alone. */
const LINKS = [
  { pmid: "90000101", evidence: {}, citingDocument: patentDoc(2, "15000001", 2019, true) },
  { pmid: "90000101", evidence: {}, citingDocument: patentDoc(3, "15000001", 2020, true) },
  { pmid: "90000101", evidence: {}, citingDocument: patentDoc(4, "15000001", 2023, true) },
  { pmid: "90000101", evidence: {}, citingDocument: patentDoc(1, "17000002", 2022, false) },
  { pmid: "90000102", evidence: {}, citingDocument: patentDoc(2, "15000001", 2019, true) },
];
beforeEach(() => h.links.mockResolvedValue(LINKS));

describe("the tab load", () => {
  it("adds one count of citing inventions, over the research articles in scope only", async () => {
    const report = await loadBibliometricsReport(CWID, { authorship: "all", yearFrom: null, yearTo: null });
    expect(report!.patents).toMatchObject({
      papers: 1, // the review is left out on the tab; the Excel download still lists it
      inventions: 2,
      dataEnd: "31 December 2025", // nothing stored: the fallback
      reportHref: null,
    });
    expect(h.links).toHaveBeenCalledTimes(1);
    expect(h.links.mock.calls[0]![0].where).toEqual({ pmid: { in: ["90000101"] }, citingDocument: { level: "patent" } });
    expect(calls().filter((c) => c.text.includes("'patent'"))).toHaveLength(0);
    expect(report!.papers.rows.find((p) => p.pmid === "90000101")!.patents).toBe(2);
  });

  it("reads no patents for the tab when the filters leave no cited article", async () => {
    const report = await loadBibliometricsReport(CWID, { authorship: "all", yearFrom: 2013, yearTo: null });
    expect(report!.patents.papers).toBe(0);
    expect(h.links).not.toHaveBeenCalled();
  });

  it("counts distinct clinical studies and trials for the articles in scope, the authors' own left out", async () => {
    h.authorships.mockImplementation(async (args: { where: { cwid?: string } }) =>
      args.where.cwid
        ? PAPERS.map(authorship).map((a) =>
            a.publication.pmid === "90000101"
              ? { ...a, publication: { ...a.publication, clinicalCiteCount: 3, trialCount: 1 } }
              : a.publication.pmid === "90000106"
                ? { ...a, publication: { ...a.publication, clinicalCiteCount: 1 } }
                : a.publication.pmid === "90000102" // a review: not a research article
                  ? { ...a, publication: { ...a.publication, clinicalCiteCount: 9 } }
                  : a,
          )
        : [],
    );
    const base = h.queryRaw.getMockImplementation()!;
    h.queryRaw.mockImplementation(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const text = strings.join("?");
      // The links of both research articles: 501 cites both papers (counted
      // once), 502 is the authors' own clinical study, 503 a trial whose link
      // carries a clinical flag (not own for a trial), 504 the authors' own
      // trial (both flags, so only the trial flag can be what drops it), 505 a
      // guideline (another level).
      if (text.includes("AS ownWork")) {
        return [
          { id: 501, ownWork: 0, ownTrial: 0 },
          { id: 501, ownWork: 0, ownTrial: 0 },
          { id: 502, ownWork: 1, ownTrial: 0 },
          { id: 503, ownWork: 1, ownTrial: 0 },
          { id: 504, ownWork: 1, ownTrial: 1n },
          { id: 505, ownWork: 1, ownTrial: 1 },
        ];
      }
      if (text.includes("FORCE INDEX (citing_document_level_idx)")) {
        return [
          { id: 501, level: "clinical" },
          { id: 502, level: "clinical" },
          { id: 503, level: "trial" },
          { id: 504, level: "trial" },
        ];
      }
      return base(strings, ...values);
    });
    const report = await loadBibliometricsReport(CWID, { authorship: "all", yearFrom: null, yearTo: null });
    expect(report!.research).toEqual({ clinical: { papers: 2, documents: 1 }, trial: { papers: 1, documents: 1 } });
    const q = calls().find((c) => c.text.includes("AS ownWork"))!;
    expect(q.values).toEqual(expect.arrayContaining(["90000101", "90000106"]));
    expect(q.values).not.toContain("90000102");
    expect(q.text).toContain("$.ownWork");
    expect(q.text).toContain("$.ownTrial");
    // The level read is given the distinct ids once each, and never joins.
    const lv = calls().find((c) => c.text.includes("citing_document_level_idx"))!;
    expect(lv.values).toEqual([501, 502, 503, 504, 505]);
    expect(lv.text).not.toContain("JOIN");
  });

  it("lists the inventions newest first, with the papers each cites, for every viewer", async () => {
    const report = await loadBibliometricsReport(CWID, { authorship: "all", yearFrom: null, yearTo: null });
    expect(report!.patents.list.map((i) => [i.title, i.year, i.papers, i.pmids, i.granted, i.related])).toEqual([
      ["Example composition 1", 2022, 1, ["90000101"], false, 0],
      ["Example composition 2", 2019, 2, ["90000101", "90000102"], true, 2], // the family's earliest grant stands for it
    ]);
    expect(report!.patents.list[1]!.holder).toBe("Example Biotech, Inc.");
  });

  it("gives each listed paper its per-type counts for the chips, and no in-row patent list: the chips fetch theirs", async () => {
    const report = await loadBibliometricsReport(CWID, { authorship: "all", yearFrom: null, yearTo: null });
    const first = report!.papers.rows.find((p) => p.pmid === "90000101")!;
    expect(first.reach).toEqual({ policy: 0, trial: 0, clinical: 0, patent: 2, review: 0 });
    expect(first.furthest).toBe("patent");
    expect(first).not.toHaveProperty("citingPatents");
    expect(first).not.toHaveProperty("authority");
    // Both rankings are filled with the WCM authors.
    expect(report!.papers.reach.map((p) => p.pmid)).toEqual(["90000101", "90000106"]);
    // The patent links are read once, for the inventions panel only.
    expect(h.links).toHaveBeenCalledTimes(1);
  });

  it("asks nothing about patents when no visible paper is cited in one", async () => {
    h.authorships.mockImplementation(async (args: { where: { cwid?: string } }) =>
      args.where.cwid ? PAPERS.slice(2).map(authorship) : [],
    );
    const report = await loadBibliometricsReport(CWID, { authorship: "all", yearFrom: null, yearTo: null });
    expect(report!.patents).toMatchObject({ papers: 0, inventions: 0, list: [], dataEnd: null });
    expect(calls().filter((c) => c.text.includes("'patent'"))).toHaveLength(0);
    expect(h.links).not.toHaveBeenCalled();
  });
});

describe("the count panel's reads", () => {
  /** The scholar's papers with these rollup counts. */
  const withCounts = (over: Record<string, object>) =>
    h.authorships.mockImplementation(async (args: { where: { cwid?: string } }) =>
      args.where.cwid
        ? PAPERS.map(authorship).map((a) => (over[a.publication.pmid] ? { ...a, publication: { ...a.publication, ...over[a.publication.pmid] } } : a))
        : [],
    );
  const doc = (id: number, year: number | null, over: object = {}) => ({
    id,
    title: `Invented document ${id}`,
    url: `https://example.org/${id}`,
    year,
    external_id: `ext-${id}`,
    journal: "Journal of <i>Examples</i>",
    journal_abbrev: null,
    issuing_body: null,
    publisher: null,
    phase: null,
    status: null,
    ...over,
  });
  /** Answers each read of the citing documents by what it selects. */
  function answer(opts: {
    links: object[];
    ofLevel: number[];
    /** A document's level, where the read asks for several. */
    levels?: Record<number, string>;
    facts: Array<{ id: number; year: number | null; dk?: string; title?: string }>;
    rows: Array<ReturnType<typeof doc>>;
  }) {
    h.queryRaw.mockImplementation(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const text = Prisma.sql(strings, ...values).sql.replace(/\s+/g, " ");
      const ids = new Set(values.flatMap((v) => (v && typeof v === "object" && "values" in v ? (v as { values: unknown[] }).values : [v])));
      if (text.includes("AS own FROM publication_citing_document")) return opts.links;
      if (text.includes("citing_document_level_idx")) {
        return opts.ofLevel.filter((id) => ids.has(id)).map((id) => ({ id, level: opts.levels?.[id] ?? values.find((v) => typeof v === "string") }));
      }
      if (text.includes("dedup_key AS dk")) {
        return opts.facts
          .filter((f) => ids.has(f.id))
          .map((f) => ({ dk: `k${f.id}`, ...f, ...(text.includes(", title") ? {} : { title: undefined }) }));
      }
      if (text.includes("$.phase")) return opts.rows.filter((r) => ids.has(r.id));
      return [];
    });
  }

  it("lists one page of a level's documents, own work left out, each with the articles it cites, never joining", async () => {
    withCounts({ "90000101": { clinicalCiteCount: 3 }, "90000106": { clinicalCiteCount: 1 } });
    // 601 cites both papers; 602 is the authors' own (its only link); 603 cites
    // one; 604 is another level's document.
    answer({
      links: [
        { id: 601, pmid: "90000101", own: 0 },
        { id: 601n, pmid: "90000106", own: 0n },
        { id: 602, pmid: "90000101", own: 1 },
        { id: 603, pmid: "90000106", own: 0 },
        { id: 604, pmid: "90000101", own: 0 },
      ],
      ofLevel: [601, 602, 603],
      facts: [
        { id: 601, year: 2021 },
        { id: 603, year: 2023 },
      ],
      rows: [doc(601, 2021, { journal_abbrev: "J Ex" }), doc(603, 2023)],
    });
    const out = await loadCitingDocuments(CWID, { authorship: "all", yearFrom: null, yearTo: null }, "clinical");
    expect(out).toEqual({
      docs: [
        {
          id: 603,
          kind: "Clinical study",
          ref: "Journal of Examples",
          facts: null,
          year: 2023,
          title: "Invented document 603",
          url: "https://example.org/603",
          pmids: ["90000106"],
        },
        expect.objectContaining({ id: 601, ref: "J Ex", year: 2021, pmids: ["90000101", "90000106"] }),
      ],
      total: 2,
    });
    const reads = calls().filter((c) => c.text.includes("citing_document"));
    // The links: the research articles in scope only, and no wide row.
    expect(reads[0]!.values).toEqual(expect.arrayContaining(["90000101", "90000106"]));
    expect(reads[0]!.text).toContain("$.ownWork");
    for (const r of reads) expect(r.text).not.toContain("JOIN");
    // The level off its index, for every linked id once.
    expect(reads[1]!.text).toContain("FORCE INDEX (citing_document_level_idx)");
    expect(reads[1]!.values).toEqual(["clinical", 601, 602, 603, 604]);
    // Year and key for this level's counted documents only, no title without a search.
    expect(reads[2]!.values).toEqual([601, 603]);
    expect(reads[2]!.text).not.toContain(", title");
    // The full line for the page alone.
    expect(reads[3]!.values).toEqual([603, 601]);

    // The next page, the other order, a search (which reads titles).
    h.queryRaw.mockClear();
    const filters = { authorship: "all", yearFrom: null, yearTo: null } as const;
    expect((await loadCitingDocuments(CWID, filters, "clinical", { offset: 1 }))!.docs.map((d) => d.id)).toEqual([601]);
    expect((await loadCitingDocuments(CWID, filters, "clinical", { sort: "oldest" }))!.docs.map((d) => d.id)).toEqual([601, 603]);
    answer({
      links: [{ id: 601, pmid: "90000101", own: 0 }, { id: 603, pmid: "90000106", own: 0 }],
      ofLevel: [601, 603],
      facts: [
        { id: 601, year: 2021, title: "Heart <i>failure</i> outcomes" },
        { id: 603, year: 2023, title: "Kidney outcomes" },
      ],
      rows: [doc(601, 2021)],
    });
    const found = await loadCitingDocuments(CWID, filters, "clinical", { q: "HEART FAILURE" });
    expect(found!.docs.map((d) => d.id)).toEqual([601]);
    expect(found!.total).toBe(1);
    expect(calls().find((c) => c.text.includes("dedup_key AS dk") && c.text.includes(", title"))).toBeTruthy();
  });

  it("counts a policy document once per dedup key, with every article the group cites", async () => {
    withCounts({ "90000101": { authorityCount: 2 }, "90000106": { authorityCount: 1 } });
    answer({
      links: [
        { id: 701, pmid: "90000101", own: 0 },
        { id: 702, pmid: "90000106", own: 0 },
        { id: 703, pmid: "90000101", own: 0 },
      ],
      ofLevel: [701, 702, 703],
      // 701 and 702 are one WHO report printed twice; 703 is the CDC's.
      facts: [
        { id: 702, year: 2020, dk: "same" },
        { id: 701, year: 2022, dk: "same" },
        { id: 703, year: 2023, dk: "cdc" },
      ],
      rows: [doc(701, 2022, { issuing_body: "WHO" }), doc(703, 2023, { issuing_body: "CDC" })],
    });
    const filters = { authorship: "all", yearFrom: null, yearTo: null } as const;
    const all = await loadCitingDocuments(CWID, filters, "authority");
    expect(all!.total).toBe(2);
    expect(all!.docs.map((d) => [d.id, d.kind, d.ref])).toEqual([
      [703, "Health authority", "CDC"],
      [701, "Health authority", "WHO"],
    ]);
    // The newest of the group stands for it, and cites what any of its printings cites.
    expect(all!.docs[1]!.pmids.sort()).toEqual(["90000101", "90000106"]);
  });

  it("lists the Guidelines or policy row as its three levels together, once per level and dedup key, each with its own kind", async () => {
    withCounts({
      "90000101": { guidelineCount: 1, consensusCount: 1 },
      "90000106": { authorityCount: 1, reviewCount: 4 },
    });
    answer({
      links: [
        { id: 801, pmid: "90000101", own: 0 },
        { id: 802, pmid: "90000101", own: 0 },
        { id: 803, pmid: "90000106", own: 0 },
        { id: 804, pmid: "90000106", own: 0 }, // a systematic review: not this row
      ],
      ofLevel: [801, 802, 803],
      levels: { 801: "guideline", 802: "consensus", 803: "authority" },
      // A guideline and a consensus statement sharing a dedup key are two documents: one level each.
      facts: [
        { id: 801, year: 2021, dk: "shared" },
        { id: 802, year: 2022, dk: "shared" },
        { id: 803, year: 2023, dk: "who" },
      ],
      rows: [doc(801, 2021), doc(802, 2022), doc(803, 2023, { issuing_body: "WHO" })],
    });
    const out = await loadCitingDocuments(CWID, { authorship: "all", yearFrom: null, yearTo: null }, "policy");
    expect(out!.total).toBe(3);
    expect(out!.docs.map((d) => [d.id, d.kind])).toEqual([
      [803, "Health authority"],
      [802, "Consensus statement"],
      [801, "Clinical guideline"],
    ]);
    // Only papers a policy level cites are read, and the three levels off the index.
    const reads = calls().filter((c) => c.text.includes("citing_document"));
    expect(reads[1]!.text).toContain("FORCE INDEX (citing_document_level_idx)");
    expect(reads[1]!.values.slice(0, 3)).toEqual(["authority", "guideline", "consensus"]);
  });

  it("answers a paper's chip lists, report 27's paper-docs groups, only for the scholar's visible research articles in scope", async () => {
    withCounts({ "90000101": { trialCount: 1 } });
    h.queryRaw.mockImplementation(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const text = Prisma.sql(strings, ...values).sql.replace(/\s+/g, " ");
      // Report 27's grouped documents query (#3667): per-type window counts.
      if (text.includes("OVER () AS docs_trial")) {
        return [
          {
            level: "trial",
            unit: "NCT09000001",
            papers: 1n,
            rep: rep(false, 2024, 901),
            docs_clinical: 0n,
            docs_trial: 1n,
            docs_policy: 0n,
            docs_review: 0n,
            docs_patent: 0n,
          },
        ];
      }
      if (text.includes("d.external_id, d.journal")) {
        return [
          {
            id: 901,
            title: "An invented <i>trial</i>",
            url: "https://clinicaltrials.gov/study/NCT09000001",
            level: "trial",
            external_id: "NCT09000001",
            journal: null,
            journal_abbrev: null,
            issuing_body: null,
            phase: null,
            status: null,
          },
        ];
      }
      return [];
    });
    const filters = { authorship: "all", yearFrom: null, yearTo: null } as const;
    expect(await loadPaperDocs(CWID, filters, "90000101", "trial")).toEqual({
      groups: [
        {
          type: "trial",
          total: 1,
          docs: [
            {
              kind: "Registered trial",
              source: "NCT09000001",
              facts: null,
              year: 2024,
              title: "An invented trial",
              url: "https://clinicaltrials.gov/study/NCT09000001",
            },
          ],
        },
      ],
    });
    // Report 27's list pinned to the paper and the type: every stage and year,
    // own work left out, no unit scope (this tab's own gate has run).
    const groups = calls().find((c) => c.text.includes("OVER () AS docs_trial"))!;
    expect(groups.values).toContain("90000101");
    expect(groups.text).toContain("p.pmid = ?");
    expect(groups.text).not.toContain("1 = 0");
    expect(groups.text).not.toContain("translational_stage IN");
    expect(groups.text).toContain("$.ownTrial");
    // Any person type, not report 27's full-time faculty default: a postdoc's
    // paper keeps its chips.
    expect(groups.values).not.toContain("full_time_faculty");
    expect(groups.text).not.toContain("role_category IN");
    // Every type in report 27's order when no `only`; empty groups dropped.
    h.queryRaw.mockClear();
    await loadPaperDocs(CWID, filters, "90000101", null);
    expect(calls().filter((c) => c.text.includes("OVER () AS docs_trial"))).toHaveLength(5);

    // Outside the set the tab lists: no answer, and no read of citing documents.
    h.queryRaw.mockClear();
    expect(await loadPaperDocs(CWID, filters, "90000102", null)).toBeNull(); // a review
    expect(await loadPaperDocs(CWID, filters, "90000103", null)).toBeNull(); // hidden by the scholar
    expect(await loadPaperDocs(CWID, filters, "90000104", null)).toBeNull(); // taken down whole
    expect(await loadPaperDocs(CWID, { ...filters, yearFrom: 2013 }, "90000101", null)).toBeNull(); // outside the years
    expect(await loadPaperDocs(CWID, filters, "90009999", null)).toBeNull(); // not the scholar's
    expect(calls().filter((c) => c.text.includes("citing_document"))).toHaveLength(0);
  });

  it("names each listed article's most notable citing document of its row's type, report 27's pick", async () => {
    withCounts({ "90000101": { trialCount: 1 } });
    h.queryRaw.mockImplementation(async (strings: TemplateStringsArray) =>
      strings.join("?").includes("ROW_NUMBER()")
        ? [
            {
              pmid: "90000101",
              level: "trial",
              year: 2024,
              title: "An invented trial",
              url: "https://clinicaltrials.gov/study/NCT09000001",
              external_id: "NCT09000001",
              journal: null,
              journal_abbrev: null,
              issuing_body: null,
              phase: "PHASE3",
              status: "COMPLETED",
              kind: null,
            },
          ]
        : [],
    );
    // A paper the row does not list (90000106) and one not the scholar's are not asked about.
    const out = await loadCitedNotable(CWID, { authorship: "all", yearFrom: null, yearTo: null }, "trial", [
      "90000101",
      "90000106",
      "99999999",
    ]);
    expect(out).toEqual({
      "90000101": {
        kind: "Registered trial",
        ref: "NCT09000001",
        facts: "Phase 3 \u00b7 Completed",
        year: 2024,
        title: "An invented trial",
        url: "https://clinicaltrials.gov/study/NCT09000001",
      },
    });
    const q = calls().find((c) => c.text.includes("ROW_NUMBER()"))!;
    expect(q.values).toContain("90000101");
    expect(q.values).not.toContain("90000106");
    expect(q.values).not.toContain("99999999");
    // The row's type alone: registered trials.
    expect(q.text).toContain("AND d.level IN (?)");
    expect(q.values).toContain("trial");
    // No person type: the scholar's own papers, whatever their type (a guard:
    // `loadReachNotable` reads no person filter today).
    expect(q.values).not.toContain("full_time_faculty");
    expect(q.text).not.toContain("role_category");
    // Nothing to ask: no read.
    h.queryRaw.mockClear();
    expect(await loadCitedNotable(CWID, { authorship: "all", yearFrom: null, yearTo: null }, "trial", ["90000106"])).toEqual({});
    expect(h.queryRaw).not.toHaveBeenCalled();
  });
});

describe("loadScholarPatentCitations", () => {
  it("restricts every read of the citation links to the scholar's visible cited PMIDs", async () => {
    await loadScholarPatentCitations(CWID);
    const queries = linkQueries();
    expect(queries).toHaveLength(2);
    for (const q of queries) {
      // No unit scope stands behind these queries: the PMID list is the only restriction.
      expect(q.text).toContain("FROM (SELECT p.pmid FROM publication p WHERE p.pmid IN (?,?)) ok");
      expect(q.text).toContain("ON l.pmid = ok.pmid");
      expect(q.values).toEqual(VISIBLE_CITED);
    }
    // Papers the tab does not show never reach a query, of any kind.
    const bound = calls().flatMap((c) => c.values);
    for (const pmid of NOT_SHOWN) expect(bound).not.toContain(pmid);
  });

  it("reads no citation link for a scholar with no visible cited paper", async () => {
    h.authorships.mockImplementation(async (args: { where: { cwid?: string } }) =>
      args.where.cwid ? PAPERS.slice(2).map(authorship) : [],
    );
    const data = await loadScholarPatentCitations(CWID);
    expect(data).toMatchObject({ pubs: [], inventions: [] });
    expect(h.queryRaw).not.toHaveBeenCalled();
  });

  it("lists every publication type, each paper's inventions in full, and each invention once", async () => {
    const data = (await loadScholarPatentCitations(CWID))!;
    expect(data.scholar).toEqual({ cwid: CWID, name: "Jordan Vale" });
    // The review is covered too; most citing inventions first.
    expect(data.pubs.map((p) => [p.pmid, p.inventions, p.latest, p.position])).toEqual([
      ["90000101", 2, 2023, "Senior"],
      ["90000102", 1, 2019, "Co-author"],
    ]);
    expect(data.pubs[0]!.citing.map((d) => d.key)).toEqual(["17000002", "15000001"]);
    expect(data.inventions.map((r) => [r.key, r.papers, r.docs, r.number])).toEqual([
      ["15000001", 2, 3, "US90000002B2"],
      ["17000002", 1, 1, "US20220000001A1"],
    ]);
  });

  it("is null for a cwid with no scholar", async () => {
    h.scholar.mockResolvedValue(null);
    expect(await loadScholarPatentCitations("nobody1")).toBeNull();
    expect(h.queryRaw).not.toHaveBeenCalled();
  });
});

describe("buildScholarPatentWorkbook", () => {
  const open = async () => {
    const buffer = await buildScholarPatentWorkbook(
      (await loadScholarPatentCitations(CWID))!,
      new Date("2026-11-26T15:00:00Z"),
    );
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer as unknown as ArrayBuffer);
    return wb;
  };
  const rows = (ws: ExcelJS.Worksheet) => {
    const out: unknown[][] = [];
    ws.eachRow((r) => out.push((r.values as unknown[]).slice(1)));
    return out;
  };

  it("has the four sheets, with one Citations row per paper and invention", async () => {
    const wb = await open();
    expect(wb.worksheets.map((ws) => ws.name)).toEqual(["Citations", "Publications", "Inventions", "Criteria"]);
    const [header, ...pairs] = rows(wb.getWorksheet("Citations")!);
    expect(header).toEqual([
      "PMID",
      "Paper title",
      "Journal",
      "Year",
      "Author position",
      "Patent",
      "Patent title",
      "Assignees",
      "First inventor",
      "Granted or published",
      "Patent year",
      "Where cited",
      "Related patents",
      "Link",
    ]);
    expect(pairs).toHaveLength(3);
    // The paper's title as plain text; the family by its earliest granted patent.
    expect(pairs[1]).toEqual([
      "90000101",
      "Invented paper 90000101",
      "Journal of Examples",
      2012,
      "Senior",
      "US90000002B2",
      "Example composition 2",
      "Example Biotech, Inc.",
      "Ben Fixture",
      "Granted",
      2019,
      "cited in the text and on the front page",
      2,
      "https://patents.example.org/us-90000002-b2",
    ]);
    expect(pairs[0]!.slice(5, 10)).toEqual(["US20220000001A1", "Example composition 1", "", "Ada Sample", "Application published"]);
    expect(pairs[2]!.slice(0, 1)).toEqual(["90000102"]);
  });

  it("counts inventions per paper and papers per invention", async () => {
    const wb = await open();
    expect(rows(wb.getWorksheet("Publications")!)).toEqual([
      ["PMID", "Title", "Journal", "Year", "Author position", "Citing inventions", "Latest citing patent year"],
      ["90000101", "Invented paper 90000101", "Journal of Examples", 2012, "Senior", 2, 2023],
      ["90000102", "Invented paper 90000102", "Journal of Examples", 2015, "Co-author", 1, 2019],
    ]);
    const inventions = rows(wb.getWorksheet("Inventions")!);
    expect(inventions[0]![7]).toBe("Papers cited");
    expect(inventions.slice(1).map((r) => [r[0], r[6], r[7]])).toEqual([
      ["US90000002B2", 2, 2],
      ["US20220000001A1", 0, 1],
    ]);
  });

  it("names the scholar, the cut-off and the limit of the data, and no other person", async () => {
    const wb = await open();
    const criteria = new Map(rows(wb.getWorksheet("Criteria")!).map((r) => [r[0], r[1]] as [string, string]));
    expect(criteria.get("Scholar")).toBe("Jordan Vale");
    expect(criteria.get("Generated")).toBe("2026-11-26T15:00:00.000Z");
    expect(criteria.get("Reading the numbers")).toContain("The patent data ends at 31 December 2025.");
    expect(criteria.get("Sources")).toContain("Reliance on Science");
    expect(criteria.get("The scholar's own patents")).toBe(OWN_PATENTS_NOTE);
    // The paper's other authors are in the fixture; none of them is in the file.
    const everything = JSON.stringify(wb.worksheets.flatMap(rows));
    expect(everything).not.toContain("Quill");
    expect(everything).not.toContain("@");
  });
});

describe("GET /api/edit/bibliometrics/patents", () => {
  const get = (qs = "") => GET(new NextRequest(`http://localhost/api/edit/bibliometrics/patents?${qs}`));

  it("404s before any session or database work unless the flag is exactly on", async () => {
    for (const value of ["off", "true", ""]) {
      vi.stubEnv("EDIT_BIBLIOMETRICS", value);
      expect((await get()).status).toBe(404);
    }
    expect(h.identity).not.toHaveBeenCalled();
    expect(h.scholar).not.toHaveBeenCalled();
  });

  it("401s without a session", async () => {
    h.identity.mockResolvedValue(null);
    expect((await get()).status).toBe(401);
    expect(h.scholar).not.toHaveBeenCalled();
  });

  it("refuses a target the CV-export rule refuses, logs it and reads nothing", async () => {
    h.authz.mockResolvedValue({ ok: false, reason: "not_self" });
    const res = await get("cwid=zzz9002");
    expect(res.status).toBe(403);
    expect(h.authz.mock.calls[0]![0]).toMatchObject({ entityId: "zzz9002", realCwid: CWID });
    expect(h.denial).toHaveBeenCalledWith(
      expect.objectContaining({ targetCwid: "zzz9002", path: "/api/edit/bibliometrics/patents" }),
    );
    expect(h.scholar).not.toHaveBeenCalled();
    expect(h.queryRaw).not.toHaveBeenCalled();
  });

  it("gives the scholar their own workbook", async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(h.authz.mock.calls[0]![0]).toMatchObject({ entityId: CWID });
    expect(res.headers.get("Content-Type")).toContain("spreadsheetml");
    expect(res.headers.get("Content-Disposition")).toBe('attachment; filename="patents-citing-zzz9001.xlsx"');
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await res.arrayBuffer());
    expect(wb.getWorksheet("Citations")!.rowCount).toBe(4);
  });

  it("gives an authorized viewer another scholar's workbook, read for that scholar", async () => {
    const res = await get("cwid=zzz9002");
    expect(res.status).toBe(200);
    expect(h.scholar.mock.calls[0]![0]).toMatchObject({ where: { cwid: "zzz9002" } });
  });

  it("404s for a cwid with no scholar", async () => {
    h.scholar.mockResolvedValue(null);
    expect((await get()).status).toBe(404);
  });
});

describe("patentReportHref", () => {
  const SUPER = { cwid: "sup0001", isSuperuser: true, isCommsSteward: false };

  it("is report 25 filtered to the scholar, for a viewer who may open it", async () => {
    vi.stubEnv("PATENT_CITATIONS_REPORT", "on");
    expect(await patentReportHref(SUPER, CWID)).toBe("/edit/reports/patent-citations?type=any&person=zzz9001&basis=cy");
  });

  it("is null while report 25 is off", async () => {
    vi.stubEnv("PATENT_CITATIONS_REPORT", "off");
    expect(await patentReportHref(SUPER, CWID)).toBeNull();
  });
});
