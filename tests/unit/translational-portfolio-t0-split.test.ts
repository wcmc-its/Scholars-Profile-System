/**
 * Report 26's T0 split (T0 in two parts, and "Tests a therapy"): the loaders.
 * Without `split` (the flag off, or a Cornell Ithaca partner session) every
 * query's text and every result are what they were; with it, the same queries
 * also carry the two labels and the result gains the split counts. A NULL
 * label is "not labelled", never "no". The db is mocked; fixture people,
 * awards and counts are invented.
 */
import ExcelJS from "exceljs";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: { read: {} }, prisma: {} }));
vi.mock("@/lib/sources/ldap", () => ({ fetchDirectoryPeopleByCwid: async () => [] }));

import { db } from "@/lib/db";
import { addToT0Split, emptyT0Split, loadPortfolioGrants, t0Tally } from "@/lib/edit/translational-portfolio-activities";
import {
  buildPortfolioWorkbook,
  loadPortfolio,
  loadPortfolioItems,
  parsePortfolioParams,
  parseT0Part,
  type PortfolioChoices,
} from "@/lib/edit/translational-portfolio-report";

const LABELS = /in_vivo|therapeutic_intervention/;
const choices: PortfolioChoices = {
  facets: { roleCategories: [], departments: [], centers: [], institutions: [] },
  labels: new Map(),
  areas: [],
};
const params = (qs: string) => parsePortfolioParams(new URLSearchParams(qs));
const c = (T0: number, T1: number, T2: number, T34: number, none: number) => ({ T0, T1, T2, "T3-4": T34, none });

/** One grant row per project; `iv` / `ti` are the grant text's labels. */
const grantRow = (n: number, st: string | null, iv: number | null, ti: number | null, over: Record<string, unknown> = {}) => ({
  id: String(n),
  cwid: "aaa1001",
  title: `Award ${n}`,
  role: "PI",
  funder: "NCI",
  award_number: `1 R01 CA00000${n}-01`,
  external_id: `INFOED-${n}-aaa1001`,
  intake_type: "Grant",
  start_date: new Date("2023-01-01T00:00:00Z"),
  end_date: new Date("2025-12-31T00:00:00Z"),
  area_text_key: `k${n}`,
  stage: st,
  stage_confidence: "high",
  dc: "a",
  iv,
  ti,
  ...over,
});
const GRANTS = [
  grantRow(1, "T0", 1, 1), // animal, tests a therapy
  grantRow(2, "T0", 0, 0), // mechanism
  grantRow(3, "T0", null, null), // not labelled
  grantRow(4, "T1", 1, 1), // T1: no part, tests a therapy
  grantRow(5, "T2", 0, 1), // T2: the marker is not counted
];
/** The counting query's rows: (grouping, key, stage, in vivo, tests a therapy, publications). */
const pub = (k: string, g: string | number, st: string | null, iv: number | null, ti: number | null, n: number) => ({ k, g, st, iv, ti, n: BigInt(n) });
const PUBS = [
  pub("all", "all", "T0", 1, 1, 4),
  pub("all", "all", "T0", 1, 0, 6),
  pub("all", "all", "T0", 0, 1, 5),
  pub("all", "all", "T0", 0, null, 20),
  pub("all", "all", "T0", null, null, 3),
  pub("all", "all", "T1", 0, 1, 7),
  pub("all", "all", "T1", null, null, 2),
  pub("all", "all", "T2", 1, 1, 9),
  pub("all", "all", null, 1, 1, 8),
  pub("year", 2024, "T0", 1, 1, 4),
  pub("year", 2024, "T0", null, null, 3),
  pub("dept", "a", "T0", 1, 0, 6),
  pub("dept", "a", "T0", 0, 1, 5),
];

let calls: { sql: string; values: unknown[] }[];
/** `tables`: the nightly tables answer (the fast path); else the live path. */
function mock(opts: { tables?: boolean; pubs?: unknown[]; grants?: unknown[]; pmids?: string[] } = {}) {
  const reads = db.read as unknown as Record<string, unknown>;
  reads.suppression = { findMany: vi.fn(async () => []) };
  reads.areaSignalTopic = { findMany: vi.fn(async () => []) };
  reads.scholar = { findMany: vi.fn(async () => []) };
  reads.topic = { findMany: vi.fn(async () => []) };
  calls = [];
  reads.$queryRaw = vi.fn(async (q: { sql?: string; values?: unknown[] } | string[], ...rest: unknown[]) => {
    // A tagged call's nested fragments are values: fold their text and values in.
    let text = Array.isArray(q) ? q[0] : String(q.sql);
    const values: unknown[] = Array.isArray(q) ? [] : (q.values ?? []);
    if (Array.isArray(q))
      rest.forEach((v, i) => {
        const frag = v as { sql?: string; values?: unknown[] } | null;
        if (frag && typeof frag === "object" && typeof frag.sql === "string") values.push(...(frag.values ?? []));
        else values.push(v);
        text += (frag && typeof frag === "object" && typeof frag.sql === "string" ? frag.sql : "?") + q[i + 1];
      });
    calls.push({ sql: text, values });
    if (text.includes("translational_portfolio_author_pub LIMIT 1")) return opts.tables ? [{ a: 1, b: 1 }] : [];
    if (text.includes("FROM `grant` g")) return opts.grants ?? [];
    // Only the groupings the query asks for (each is a bound value), as the database would.
    if (text.includes("WITH x AS")) return ((opts.pubs ?? []) as { k: string }[]).filter((r) => values.includes(r.k));
    if (text.includes("FROM publication q")) return (opts.pmids ?? []).map((pmid) => ({ pmid }));
    // Report 8's list rows for the page's papers (both T0).
    if (text.includes("p.full_authors_string"))
      return (opts.pmids ?? []).map((pmid) => ({
        pmid, y: 2047, title: `Paper ${pmid}.`, journal: null, year: 2047, volume: null, issue: null, pages: null,
        full_authors_string: "Doe J", authors_string: null, publication_type: "Academic Article", date_added_to_entrez: null, doi: null,
        translational_stage: "T0", translational_stage_confidence: "high", jif: null,
        preferred_name: "Jordan Doe", cwid: "aaa1001", role_category: null, primary_department: null, primary_org_code: null,
        is_first: 1, is_last: 0, position: 1,
      }));
    if (/^\s*SELECT pmid, in_vivo AS iv/.test(text))
      return [
        { pmid: "101", iv: 1, ti: 1 },
        { pmid: "102", iv: null, ti: 0 },
      ];
    return [];
  });
}
const sqlOf = (marker: string) => calls.filter((q) => q.sql.includes(marker)).map((q) => q.sql);
/** The split's SQL with what it added taken out again: the text without it. */
const strip = (sql: string) =>
  sql
    .replace(/, p\.in_vivo AS iv, p\.therapeutic_intervention AS ti/g, "")
    .replace(/, pa\.in_vivo AS iv, pa\.therapeutic_intervention AS ti/g, "")
    .replace(/, ast\.in_vivo AS iv, ast\.therapeutic_intervention AS ti/g, "")
    .replace(/, NULL AS iv, NULL AS ti/g, "")
    .replace(/, x\.iv, x\.ti/g, "")
    .replace(/, iv, ti/g, "");

beforeEach(() => vi.clearAllMocks());

describe("the split's counting rule", () => {
  it("counts a NULL label as not labelled, never as no, and the marker at T0 and T1 only", () => {
    const s = emptyT0Split();
    addToT0Split(s, "T0", 1, 1, 4);
    addToT0Split(s, "T0", 0, null, 5);
    addToT0Split(s, "T0", null, null, 3);
    addToT0Split(s, "T1", true, 1n, 2);
    addToT0Split(s, "T2", 1, 1, 9);
    addToT0Split(s, null, 1, 1, 8);
    expect(s).toEqual({ parts: { mech: 5, animal: 4, unlabelled: 3 }, therapy: { T0: 4, T1: 2 } });
  });

  it("tallies grants by the part and marker each carries", () => {
    const g = (stage: "T0" | "T1" | "T2" | null, part: "mech" | "animal" | "unlabelled" | null, therapy: boolean) => ({ stage, part, therapy, years: [2024, 2025] });
    const out = t0Tally([g("T0", "animal", true), g("T0", "unlabelled", false), g("T1", null, true), g("T2", null, true), g(null, null, true)], (x) => x.years);
    expect(out.get("2024")).toEqual({ parts: { mech: 0, animal: 1, unlabelled: 1 }, therapy: { T0: 1, T1: 1 } });
    expect(out.get("2025")).toEqual(out.get("2024"));
  });

  it("reads part= as one of the two parts, else none", () => {
    expect([parseT0Part("mech"), parseT0Part("animal"), parseT0Part("unlabelled"), parseT0Part("x"), parseT0Part(null)]).toEqual(["mech", "animal", null, null, null]);
  });
});

describe("loadPortfolioGrants", () => {
  const SCOPE = { from: 2023, to: 2025, units: [], insts: [], areas: [] };

  it("without split: the query names no label and the grants carry none", async () => {
    mock({ grants: GRANTS });
    const plain = await loadPortfolioGrants(SCOPE);
    const [off] = sqlOf("FROM `grant` g");
    expect(off).not.toMatch(LABELS);
    for (const g of plain) expect(Object.keys(g)).not.toEqual(expect.arrayContaining(["part"]));
    expect(plain.some((g) => "therapy" in g)).toBe(false);

    mock({ grants: GRANTS });
    await loadPortfolioGrants(SCOPE, { split: true });
    const [on] = sqlOf("FROM `grant` g");
    expect(on).toMatch(/ast\.in_vivo AS iv, ast\.therapeutic_intervention AS ti/);
    // The only difference between the two texts is the two label columns.
    expect(strip(on)).toBe(off);
  });

  it("with split: each project's part and marker, a missing label not labelled", async () => {
    mock({ grants: GRANTS });
    const out = await loadPortfolioGrants(SCOPE, { split: true });
    expect(Object.fromEntries(out.map((g) => [g.title, [g.stage, g.part, g.therapy]]))).toEqual({
      "Award 1": ["T0", "animal", true],
      "Award 2": ["T0", "mech", false],
      "Award 3": ["T0", "unlabelled", false],
      "Award 4": ["T1", null, true],
      "Award 5": ["T2", null, true],
    });
  });

  it("takes the labels from the row the project's stage came from", async () => {
    // One project, two rows: the newer row is low confidence, so the older row's stage wins, and its labels with it.
    const same = { award_number: "1 R01 CA000009-01" };
    mock({
      grants: [
        grantRow(8, "T0", 1, 0, { ...same, start_date: new Date("2021-01-01T00:00:00Z"), end_date: new Date("2023-12-31T00:00:00Z") }),
        grantRow(9, "T1", 0, 1, { ...same, stage_confidence: "low", start_date: new Date("2024-01-01T00:00:00Z"), end_date: new Date("2025-12-31T00:00:00Z") }),
      ],
    });
    const [g, ...rest] = await loadPortfolioGrants(SCOPE, { split: true });
    expect(rest).toEqual([]);
    expect([g.stage, g.part, g.therapy]).toEqual(["T0", "animal", false]);
  });
});

describe("loadPortfolio", () => {
  for (const tables of [false, true]) {
    it(`without split, the ${tables ? "nightly-table" : "live"} queries and the result are as before; with it, only the labels are added`, async () => {
      // Windows no other test uses: the grouped counts are cached by their SQL.
      const qs = `from=${tables ? 2050 : 2040}&to=${tables ? 2051 : 2041}`;
      mock({ tables, pubs: [{ k: "all", g: "all", st: "T0", n: 3n }], grants: GRANTS });
      const plain = await loadPortfolio(params(qs), choices);
      const off = [...sqlOf("WITH x AS"), ...sqlOf("FROM `grant` g")];
      for (const sql of off) expect(sql).not.toMatch(LABELS);
      expect(plain.t0).toBeUndefined();
      expect(plain.byYear.some((y) => "t0" in y)).toBe(false);
      expect(plain.grantList.rows.some((g) => "part" in g || "therapy" in g)).toBe(false);

      mock({ tables, pubs: PUBS, grants: GRANTS });
      await loadPortfolio(params(qs), choices, { split: true });
      const on = [...sqlOf("WITH x AS"), ...sqlOf("FROM `grant` g")];
      expect(on).toHaveLength(off.length);
      expect(on[0]).toMatch(tables ? /pa\.in_vivo AS iv, pa\.therapeutic_intervention AS ti/ : /p\.in_vivo AS iv, p\.therapeutic_intervention AS ti/);
      expect(on[0]).toMatch(/GROUP BY g, x\.st, x\.iv, x\.ti/);
      // A different text, so a different cache key: the two viewers never share counts.
      expect(on[0]).not.toBe(off[0]);
      expect(on.map(strip)).toEqual(off);
    });
  }

  it("with split: T0 by part, not labelled apart, and the therapy counts at T0 and T1, for the scope, each year and each row", async () => {
    mock({ pubs: PUBS, grants: GRANTS });
    const d = await loadPortfolio(params("from=2024&to=2025&view=grants"), choices, { split: true });
    // The stage counts themselves are what they would be without the split.
    expect(d.all).toEqual(c(38, 9, 9, 0, 8));
    expect(d.t0!.pubs).toEqual({ parts: { mech: 25, animal: 10, unlabelled: 3 }, therapy: { T0: 9, T1: 7 } });
    const { parts } = d.t0!.pubs;
    expect(parts.mech + parts.animal + parts.unlabelled).toBe(d.all.T0);
    expect(d.t0!.grants).toEqual({ parts: { mech: 1, animal: 1, unlabelled: 1 }, therapy: { T0: 1, T1: 1 } });
    expect(d.t0!.baseline).toBeNull();
    expect(d.byYear.map((y) => [y.year, y.t0!.pubs.parts])).toEqual([
      [2024, { mech: 0, animal: 4, unlabelled: 3 }],
      [2025, { mech: 0, animal: 0, unlabelled: 0 }],
    ]);
    expect(d.table.map((r) => [r.key, r.t0!.pubs, r.t0!.grants.parts])).toEqual([
      ["a", { parts: { mech: 5, animal: 6, unlabelled: 0 }, therapy: { T0: 5, T1: 0 } }, { mech: 1, animal: 1, unlabelled: 1 }],
    ]);
    // The Grants list's rows carry their part and marker.
    expect(d.grantList.rows.map((g) => [g.title, g.part, g.therapy]).slice(0, 2)).toEqual([
      ["Award 1", "animal", true],
      ["Award 2", "mech", false],
    ]);
  });

  it("with split, the download also gets all of WCM's split for its baseline row", async () => {
    mock({ pubs: PUBS, grants: GRANTS });
    const d = await loadPortfolio(params("unit=dept:a&from=2023&to=2024"), choices, { forExport: true, split: true });
    expect(d.t0!.baseline!.pubs.parts).toEqual({ mech: 25, animal: 10, unlabelled: 3 });
    expect(d.t0!.baseline!.grants.therapy).toEqual({ T0: 1, T1: 1 });
  });
});

describe("loadPortfolioItems", () => {
  it("without split: no narrowing, no label, the queries as before", async () => {
    mock({ pubs: PUBS, pmids: ["101", "102"], grants: GRANTS });
    const papers = await loadPortfolioItems(params("from=2045&to=2046&stage=T0"), "papers");
    expect(papers.total).toBe(38);
    for (const q of calls) expect(q.sql).not.toMatch(LABELS);
    const grants = await loadPortfolioItems(params("from=2023&to=2025&stage=T0"), "grants");
    expect(grants.total).toBe(3);
    expect(grants.rows.some((r) => "part" in r || "therapy" in r)).toBe(false);
    for (const q of calls) expect(q.sql).not.toMatch(LABELS);
  });

  it("narrows publications to a part: Mechanism and discovery keeps the not-labelled T0, as the bar draws it", async () => {
    mock({ pubs: PUBS, pmids: ["101", "102"] });
    // A part is within T0 whatever stage the link carries.
    const animal = await loadPortfolioItems(params("from=2047&to=2048&stage=T2"), "papers", false, false, { part: "animal" });
    expect(animal.total).toBe(10);
    const page = sqlOf("FROM publication q")[0];
    expect(page).toMatch(/AND p\.in_vivo = 1/);
    expect(calls.find((q) => q.sql.includes("FROM publication q"))!.values).toContain("T0");
    expect(calls.find((q) => q.sql.includes("FROM publication q"))!.values).not.toContain("T2");

    mock({ pubs: PUBS, pmids: ["101", "102"] });
    const mech = await loadPortfolioItems(params("from=2047&to=2048"), "papers", false, false, { part: "mech" });
    expect(mech.total).toBe(28);
    expect(sqlOf("FROM publication q")[0]).toMatch(/AND \(p\.in_vivo = 0 OR p\.in_vivo IS NULL\)/);
    expect(animal.total + mech.total).toBe(38);
  });

  it("narrows publications to those that test a therapy, at T0, at T1 or at both", async () => {
    for (const [qs, total] of [
      ["stage=T0", 9],
      ["stage=T1", 7],
      ["", 16],
      ["stage=T2", 16],
    ] as const) {
      mock({ pubs: PUBS, pmids: [] });
      const r = await loadPortfolioItems(params(`from=2047&to=2048&${qs}`), "papers", false, false, { therapy: true });
      expect(r.total, qs).toBe(total);
      expect(sqlOf("FROM publication q")[0]).toMatch(/AND p\.therapeutic_intervention = 1/);
    }
  });

  it("narrows grants the same way, and never trials", async () => {
    const run = async (kind: "grants" | "trials", split: Parameters<typeof loadPortfolioItems>[4], qs = "") => {
      mock({ grants: GRANTS });
      return loadPortfolioItems(params(`from=2023&to=2025&${qs}`), kind, false, false, split);
    };
    expect((await run("grants", { part: "animal" })).rows.map((r) => r.title)).toEqual(["Award 1"]);
    expect((await run("grants", { part: "mech" })).rows.map((r) => r.title)).toEqual(["Award 2", "Award 3"]);
    expect((await run("grants", { therapy: true })).rows.map((r) => r.title)).toEqual(["Award 1", "Award 4"]);
    expect((await run("grants", { therapy: true }, "stage=T1")).rows.map((r) => r.title)).toEqual(["Award 4"]);
    // A part wins over the marker.
    expect((await run("grants", { part: "mech", therapy: true })).total).toBe(2);
    expect((await run("trials", { part: "animal" })).total).toBe(0);
  });

  it("with split, a paper's row carries its part and marker, read for the page's papers only", async () => {
    mock({ pubs: PUBS, pmids: ["101", "102"] });
    const r = await loadPortfolioItems(params("from=2047&to=2048&stage=T0"), "papers", false, false, {});
    expect(r.rows.map((x) => (x.kind === "paper" ? [x.id, x.stage, x.part, x.therapy] : null))).toEqual([
      ["102", "T0", "unlabelled", false],
      ["101", "T0", "animal", true],
    ].sort((a, b) => Number(a[0]) - Number(b[0])));
    expect(calls.find((q) => /^\s*SELECT pmid, in_vivo AS iv/.test(q.sql))!.values).toEqual(["101", "102"]);

    mock({ pubs: PUBS, pmids: ["101", "102"] });
    const plain = await loadPortfolioItems(params("from=2047&to=2048&stage=T0"), "papers");
    expect(plain.rows).toHaveLength(2);
    expect(plain.rows.some((x) => "part" in x || "therapy" in x)).toBe(false);
    for (const q of calls) expect(q.sql).not.toMatch(LABELS);
  });

  it("with split, a grant's row carries its part and marker", async () => {
    mock({ grants: GRANTS });
    const grants = await loadPortfolioItems(params("from=2023&to=2025"), "grants", false, false, {});
    expect(grants.total).toBe(5);
    expect(grants.rows.map((r) => (r.kind === "grant" ? [r.title, r.part, r.therapy] : null))).toEqual([
      ["Award 1", "animal", true],
      ["Award 2", "mech", false],
      ["Award 3", "unlabelled", false],
      ["Award 4", null, true],
      ["Award 5", null, true],
    ]);
  });
});

describe("the download", () => {
  const t0 = { pubs: { parts: { mech: 5, animal: 4, unlabelled: 3 }, therapy: { T0: 6, T1: 2 } }, grants: { parts: { mech: 1, animal: 2, unlabelled: 0 }, therapy: { T0: 1, T1: 1 } } };
  const data = (split: boolean) =>
    ({
      all: c(12, 3, 2, 1, 0),
      grants: 7,
      trials: 2,
      byYear: [{ year: 2025, counts: c(12, 3, 2, 1, 0), grants: 7, trials: 2, trialCounts: c(0, 1, 1, 0, 0), grantCounts: c(3, 2, 0, 1, 1), trialStarts: c(0, 1, 1, 0, 0), ...(split ? { t0 } : {}) }],
      trialStages: { all: c(0, 1, 1, 0, 0), baseline: c(0, 5, 10, 2, 3) },
      grantStages: { all: c(3, 2, 0, 1, 1), baseline: c(10, 20, 15, 5, 20) },
      baseline: c(12, 3, 2, 1, 0),
      baselineActivities: { grants: 70, trials: 20 },
      page: { state: { kind: "wcm" }, reference: null, leader: null, scholarCount: 0, overlap: [] },
      table: [],
      areaOrder: [],
      scholars: { total: 0, rows: [] },
      person: null,
      activities: { total: 10, pmids: [] },
      grantList: { total: 0, rows: [] },
      trialList: { total: 0, rows: [] },
      ...(split ? { t0: { ...t0, baseline: t0 } } : {}),
    }) as Parameters<typeof buildPortfolioWorkbook>[2];
  const book = async (split: boolean) => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(new Uint8Array(await buildPortfolioWorkbook(params(""), choices, data(split), new Date("2026-12-14T00:00:00Z"))).buffer);
    return wb;
  };
  const cells = (wb: ExcelJS.Workbook, name: string) => {
    const out: unknown[][] = [];
    wb.getWorksheet(name)!.eachRow((r) => out.push((r.values as unknown[]).slice(1)));
    return out;
  };

  it("has no column and no criteria row for the split unless the data carries it", async () => {
    const [plain, split] = [await book(false), await book(true)];
    const text = JSON.stringify([cells(plain, "By year"), cells(plain, "Departments"), cells(plain, "Criteria")]);
    expect(text).not.toMatch(/Animal models|Mechanism and discovery|Tests a therapy|not labelled/i);
    // The split's columns come last: every other cell is where it was.
    const width = cells(plain, "By year")[0].length;
    expect(cells(split, "By year").map((r) => r.slice(0, width))).toEqual(cells(plain, "By year"));
    expect(cells(split, "Criteria").slice(0, cells(plain, "Criteria").length)).toEqual(cells(plain, "Criteria"));
  });

  it("with the split: T0 by part and the therapy counts, publications then grants, on every row", async () => {
    const wb = await book(true);
    const years = cells(wb, "By year");
    expect(years[0].slice(-10)).toEqual([
      "Publications: T0 Mechanism and discovery",
      "Publications: T0 Animal models",
      "Publications: T0 not labelled",
      "Publications: T0 Tests a therapy",
      "Publications: T1 Tests a therapy",
      "Grants: T0 Mechanism and discovery",
      "Grants: T0 Animal models",
      "Grants: T0 not labelled",
      "Grants: T0 Tests a therapy",
      "Grants: T1 Tests a therapy",
    ]);
    for (const row of years.slice(1)) expect(row.slice(-10)).toEqual([5, 4, 3, 6, 2, 1, 2, 0, 1, 1]);
    // The baseline row of the unit table.
    expect(cells(wb, "Departments")[1].slice(-10)).toEqual([5, 4, 3, 6, 2, 1, 2, 0, 1, 1]);
    const criteria = cells(wb, "Criteria").map((r) => String(r[0]));
    expect(criteria).toEqual(expect.arrayContaining(["T0: Mechanism and discovery", "T0: Animal models", "Tests a therapy", "T0 parts and Tests a therapy"]));
  });
});
