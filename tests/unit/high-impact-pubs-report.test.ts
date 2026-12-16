/** Report 9: the awards defaults, the year basis, the people summary, the
 *  shortened byline (and which authors it bolds), the chips, the reset test,
 *  the download note and the workbook's Publications header. Fixture people
 *  are invented. */
import ExcelJS from "exceljs";
import { describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ queryRaw: vi.fn() }));
vi.mock("@/lib/db", () => ({ db: { read: { $queryRaw: h.queryRaw }, write: {} } }));

import { SCHOLAR_EXPORT_CAP } from "@/lib/api/export-scholars";
import { Prisma } from "@/lib/generated/prisma/client";
import {
  authorSegments,
  buildHighImpactWorkbook,
  describeHighImpactCriteria,
  HIGH_IMPACT_LIST_CAP,
  highImpactChips,
  highImpactDownloadNote,
  highImpactQueryString,
  isHighImpactDefault,
  JOURNAL_FAMILIES,
  loadHighImpactList,
  parseHighImpactParams,
  summarizePeople,
  type HighImpactRow,
} from "@/lib/edit/high-impact-pubs-report";

describe("parseHighImpactParams", () => {
  const year = new Date().getFullYear();

  it("a bare URL gets the awards defaults: FT faculty, original research, first or last author, this year, every journal", () => {
    const p = parseHighImpactParams(new URLSearchParams());
    expect(p).toMatchObject({
      types: ["full_time_faculty"],
      atypes: ["Academic Article"],
      pos: "either",
      basis: "cy",
      from: year,
      to: year,
      view: "summary",
    });
    expect(p.journals).toEqual(JOURNAL_FAMILIES.map((f) => f.key));
    // `view` alone is still a bare URL.
    expect(parseHighImpactParams(new URLSearchParams("view=publications"))).toMatchObject({
      types: ["full_time_faculty"],
      view: "publications",
    });
  });

  it("a submitted form is taken as-is; unknown journals are dropped; none left → every family", () => {
    const p = parseHighImpactParams(new URLSearchParams("pos=any&from=2024&to=2025&journal=nejm&journal=bogus"));
    expect(p).toMatchObject({ types: [], atypes: [], pos: "any", from: 2024, to: 2025, journals: ["nejm"] });
    expect(parseHighImpactParams(new URLSearchParams("pos=any&journal=bogus")).journals).toHaveLength(
      JOURNAL_FAMILIES.length,
    );
  });

  it("the query string round-trips through the parser, on either year basis", () => {
    const p = parseHighImpactParams(new URLSearchParams());
    expect(parseHighImpactParams(new URLSearchParams(highImpactQueryString(p, "publications")))).toEqual({
      ...p,
      view: "publications",
    });
    const fy = parseHighImpactParams(new URLSearchParams("basis=fy&from=2025&to=2026&pos=first"));
    expect(fy).toMatchObject({ basis: "fy", from: 2025, to: 2026 });
    expect(parseHighImpactParams(new URLSearchParams(highImpactQueryString(fy)))).toEqual(fy);
  });

  it("links made before the fiscal option keep their meaning: no basis = calendar, and calendar adds no param", () => {
    const old = parseHighImpactParams(new URLSearchParams("type=full_time_faculty&pos=either&from=2025&to=2025"));
    expect(old.basis).toBe("cy");
    expect(new URLSearchParams(highImpactQueryString(old)).has("basis")).toBe(false);
    // A minimum impact factor belongs to report 8: ignored here, never emitted.
    expect(parseHighImpactParams(new URLSearchParams("pos=any&jif=20")).jif).toBe(0);
    expect(new URLSearchParams(highImpactQueryString(old)).has("jif")).toBe(false);
  });

  it("report 9 is unchanged by report 8's person type default: a filtered URL with no `type` is every type, and none is written", () => {
    const every = parseHighImpactParams(new URLSearchParams("pos=either&from=2025&to=2025"));
    expect(every.types).toEqual([]);
    // Report 8's builder writes `type=any` for every type; report 9's own drops it.
    expect(new URLSearchParams(highImpactQueryString(every)).has("type")).toBe(false);
    expect(parseHighImpactParams(new URLSearchParams(highImpactQueryString(every))).types).toEqual([]);
    // The bare URL keeps its own full-time faculty default.
    expect(parseHighImpactParams(new URLSearchParams()).types).toEqual(["full_time_faculty"]);
  });

  it("isHighImpactDefault: the bare URL is the default; any changed filter is not", () => {
    expect(isHighImpactDefault(parseHighImpactParams(new URLSearchParams("view=publications")))).toBe(true);
    const d = parseHighImpactParams(new URLSearchParams());
    expect(isHighImpactDefault(parseHighImpactParams(new URLSearchParams(highImpactQueryString(d))))).toBe(true);
    expect(isHighImpactDefault({ ...d, pos: "any" })).toBe(false);
    expect(isHighImpactDefault({ ...d, basis: "fy" })).toBe(false);
    expect(isHighImpactDefault({ ...d, journals: ["nejm"] })).toBe(false);
    expect(isHighImpactDefault({ ...d, units: ["dept:MED"] })).toBe(false);
  });
});

describe("summarizePeople", () => {
  const person = (cwid: string, position: "first" | "last" | "middle") => ({
    cwid,
    name: cwid.toUpperCase(),
    department: "Medicine",
    personType: "Full-time faculty",
    position,
  });
  const article = (pmid: string, journal: string, citations: number | null, people: ReturnType<typeof person>[]) =>
    ({ pmid, journal, citations, people }) as unknown as HighImpactRow;

  it("one row per person: articles, first/last counts, citations, journals by frequency; most articles first", () => {
    const rows = summarizePeople([
      article("1", "Nature", 10, [person("aaa", "first"), person("bbb", "last")]),
      article("2", "JAMA", null, [person("bbb", "first")]),
      article("3", "JAMA", 5, [person("bbb", "last")]),
    ]);
    expect(rows.map((r) => r.cwid)).toEqual(["bbb", "aaa"]);
    expect(rows[0]).toMatchObject({ articles: 3, firstAuthor: 1, lastAuthor: 2, citations: 15, journals: ["JAMA", "Nature"] });
    // Each person's own articles and position, for the page's expanded row.
    expect(rows[0].pubs).toEqual([
      { pmid: "1", position: "last" },
      { pmid: "2", position: "first" },
      { pmid: "3", position: "last" },
    ]);
    expect(rows[1]).toMatchObject({ articles: 1, firstAuthor: 1, lastAuthor: 0, citations: 10, journals: ["Nature"] });
  });

  it("a person listed twice on one article counts that article once", () => {
    const [row] = summarizePeople([article("1", "Cell", 2, [person("aaa", "first"), person("aaa", "last")])]);
    expect(row).toMatchObject({ articles: 1, firstAuthor: 1, lastAuthor: 1, citations: 2 });
    expect(row.pubs).toEqual([{ pmid: "1", position: "first" }]);
  });
});

describe("authorSegments", () => {
  const names = (n: number) => Array.from({ length: n }, (_, i) => `Author${i + 1} A`);

  it("a short byline is kept whole, the matching authors marked", () => {
    expect(authorSegments(names(3), new Set([1]))).toEqual([
      { text: "Author1 A" },
      { text: "Author2 A", wcm: true },
      { text: "Author3 A" },
    ]);
  });

  it("a long byline keeps the first three, every matching author and the last, with gaps between", () => {
    const out = authorSegments(names(400), new Set([199]));
    expect(out.map((s) => s.text)).toEqual(["Author1 A", "Author2 A", "Author3 A", "…", "Author200 A", "…", "Author400 A"]);
    expect(out.filter((s) => s.wcm).map((s) => s.text)).toEqual(["Author200 A"]);
    expect(out.filter((s) => s.gap)).toHaveLength(2);
  });

  it("an out-of-range rank is ignored; adjacent kept authors get no gap", () => {
    const out = authorSegments(names(12), new Set([3, 99]));
    expect(out.map((s) => s.text)).toEqual(["Author1 A", "Author2 A", "Author3 A", "Author4 A", "…", "Author12 A"]);
  });

  it("given ranks mapped to CWIDs, each matching segment carries its scholar's CWID", () => {
    expect(authorSegments(names(3), new Map([[2, "zzq9001"]]))).toEqual([
      { text: "Author1 A" },
      { text: "Author2 A" },
      { text: "Author3 A", wcm: true, cwid: "zzq9001" },
    ]);
  });
});

describe("loadHighImpactList byline", () => {
  const raw = (over: Record<string, unknown>) => ({
    pmid: "901",
    title: "T",
    journal: "Cell",
    year: 2026,
    publication_type: "Academic Article",
    jif: 40,
    date_added_to_entrez: new Date("2026-03-04T00:00:00Z"),
    cited_by_count: 1,
    doi: null,
    volume: null,
    issue: null,
    pages: null,
    full_authors_string: "Aaa A, Bbb B, Ccc C",
    authors_string: "Aaa A, ((Bbb B)), Ccc C",
    position: 2,
    preferred_name: "Pat Testperson",
    cwid: "zzq9001",
    primary_department: "Medicine",
    role_category: "full_time_faculty",
    is_first: 0,
    is_last: 0,
    ...over,
  });

  it("the full author string bolds the matching author by rank, carrying the CWID", async () => {
    h.queryRaw.mockResolvedValueOnce([raw({})]);
    const [row] = await loadHighImpactList(parseHighImpactParams(new URLSearchParams()));
    expect(row.byline).toEqual([
      { text: "Aaa A" },
      { text: "Bbb B", wcm: true, cwid: "zzq9001" },
      { text: "Ccc C" },
    ]);
  });

  it("on the truncated fallback string the ranks no longer line up, so nobody is bolded", async () => {
    h.queryRaw.mockResolvedValueOnce([
      raw({ full_authors_string: null, authors_string: "Aaa A, ((Bbb B)), Ccc C", position: 3 }),
    ]);
    const [row] = await loadHighImpactList(parseHighImpactParams(new URLSearchParams()));
    expect(row.byline.map((s) => s.text)).toEqual(["Aaa A", "Bbb B", "Ccc C"]);
    expect(row.byline.filter((s) => s.wcm)).toEqual([]);
  });
});

describe("highImpactChips", () => {
  const labels = new Map([
    ["dept:MED", "Medicine"],
    ["center:CC", "Cancer Center"],
  ]);
  const q = (s: string | null) => (s === null ? null : parseHighImpactParams(new URLSearchParams(s)));

  it("the defaults: this year unremovable; every journal family is no chip; person type, article type and position removable", () => {
    const chips = highImpactChips(parseHighImpactParams(new URLSearchParams()));
    const year = String(new Date().getFullYear());
    expect(chips.map((c) => [c.group, c.value, c.removeQuery !== null])).toEqual([
      ["Years", year, false],
      ["Person type", "Full-time faculty", true],
      ["Article type", "Academic Article", true],
      ["Author", "First or last author", true],
    ]);
  });

  it("removing a chip drops only that value and never yields a bare URL (the defaults would come back)", () => {
    const p = parseHighImpactParams(
      new URLSearchParams("unit=dept:MED&unit=center:CC&pos=first&from=2024&to=2026&basis=fy&journal=nejm"),
    );
    const chips = highImpactChips(p, labels);
    const by = (g: string) => chips.find((c) => c.group === g)!;
    expect(by("Years").value).toBe("FY2024–FY2026");
    expect(by("Department / division").value).toBe("Medicine");
    expect(q(by("Department / division").removeQuery)).toMatchObject({ units: ["center:CC"], pos: "first", basis: "fy" });
    expect(q(by("Centers").removeQuery)).toMatchObject({ units: ["dept:MED"] });
    // The last journal family removed → every family (none checked = all).
    expect(q(by("Journals").removeQuery)!.journals).toHaveLength(JOURNAL_FAMILIES.length);
    expect(q(by("Author").removeQuery)).toMatchObject({ pos: "any", units: ["dept:MED", "center:CC"] });
    for (const c of chips) if (c.group !== "Years") expect(c.removeQuery).toContain("from=2024");
    // Years moved off the default come off, back to this calendar year; the rest stays.
    const year = new Date().getFullYear();
    expect(q(by("Years").removeQuery)).toMatchObject({ basis: "cy", from: year, to: year, units: ["dept:MED", "center:CC"], pos: "first" });
  });

  it("several values of one facet are one chip naming each, joined with '; ', that clears the facet", () => {
    const p = parseHighImpactParams(
      new URLSearchParams("pos=any&atype=A&atype=B&atype=C&atype=D&journal=jama&journal=nejm"),
    );
    const chips = highImpactChips(p);
    const at = chips.filter((c) => c.group === "Article type");
    expect(at).toEqual([{ group: "Article type", value: "A; B; C; D", removeQuery: expect.any(String) }]);
    expect(q(at[0].removeQuery)!.atypes).toEqual([]);
    const journals = chips.filter((c) => c.group === "Journals");
    expect(journals.map((c) => c.value)).toEqual(["JAMA (all JAMA journals); NEJM (all NEJM journals)"]);
    expect(q(journals[0].removeQuery)!.journals).toHaveLength(JOURNAL_FAMILIES.length);
    expect(chips.some((c) => c.group === "Author")).toBe(false);
  });
});

describe("highImpactDownloadNote", () => {
  it("all three sheets within the caps", () => {
    expect(highImpactDownloadNote({ articles: 10, scholars: SCHOLAR_EXPORT_CAP })).toEqual({
      text: "Includes the Criteria, People and Publications sheets.",
      warning: null,
    });
  });

  it("above the scholar export cap the People sheet is withheld, and the note says why", () => {
    const n = highImpactDownloadNote({ articles: 86, scholars: SCHOLAR_EXPORT_CAP + 19 });
    expect(n.text).toBe("Includes the Criteria and Publications sheets.");
    expect(n.warning).toBe(`People sheet left out (${SCHOLAR_EXPORT_CAP + 19} people, over ${SCHOLAR_EXPORT_CAP}). Narrow the filters to include it.`);
  });

  it("above the list cap only the Criteria sheet is left", () => {
    const n = highImpactDownloadNote({ articles: HIGH_IMPACT_LIST_CAP + 1, scholars: 3 });
    expect(n.text).toBe("Includes the Criteria sheet only.");
    expect(n.warning).toMatch(/^People and Publications sheets left out/);
  });
});

describe("describeHighImpactCriteria", () => {
  it("Science and Cell: the named journals, not other publishers' look-alike titles", () => {
    const fam = (k: string) => JOURNAL_FAMILIES.find((f) => f.key === k)!.abbrevs;
    expect(fam("science")).toEqual(["Science", "Sci Immunol", "Sci Robot"]);
    expect(fam("cell")).toEqual(expect.arrayContaining(["Cell", "Cell Metab", "Cell Stem Cell", "Cell Rep"]));
    for (const other of ["Sci Rep", "Sci Adv", "Cell Death Dis", "Cell Res", "Heliyon", "iScience"]) {
      expect([...fam("science"), ...fam("cell")]).not.toContain(other);
    }
  });

  it("names the report, the journals and the year basis; no impact-factor row", () => {
    const rows = new Map(
      describeHighImpactCriteria(
        parseHighImpactParams(new URLSearchParams("basis=fy&pos=any&journal=cell")),
        new Date("2026-09-24T00:00:00Z"),
      ),
    );
    expect(rows.get("Report")).toBe("9. Top clinical and high-impact journal publications");
    expect(rows.get("Journals")).toBe("Cell (all Cell journals)");
    expect(rows.get("Year basis")).toMatch(/^Fiscal year/);
    expect(rows.has("Minimum Journal Impact Factor")).toBe(false);
  });
});

describe("buildHighImpactWorkbook", () => {
  it("the Publications sheet's date column says PubMed, as the page does", async () => {
    const buf = await buildHighImpactWorkbook(
      parseHighImpactParams(new URLSearchParams()),
      0,
      [],
      new Date("2026-09-24T00:00:00Z"),
    );
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as unknown as ArrayBuffer);
    const header = (wb.getWorksheet("Publications")!.getRow(1).values as unknown[]).slice(1);
    expect(header).toContain("Date added to PubMed");
    expect(header).not.toContain("Date added to Entrez");
  });
});

describe("translational stage (SEARCH_PUBS_TRANSLATIONAL_STAGE_FACET)", () => {
  const parse = (q: string) => parseHighImpactParams(new URLSearchParams(q), { stage: true });

  it("parser: off → undefined; on → report 8's rule (known stages only), and the bare URL keeps the awards defaults", () => {
    expect(parseHighImpactParams(new URLSearchParams("stage=T2&pos=any")).stages).toBeUndefined();
    expect(parse("stage=T2&stage=bogus&stage=T0&pos=any").stages).toEqual(["T0", "T2"]);
    const bare = parse("");
    expect(bare.stages).toEqual([]);
    expect(bare.types).toEqual(["full_time_faculty"]);
    expect(isHighImpactDefault(bare)).toBe(true);
    expect(isHighImpactDefault({ ...bare, stages: ["T2"] })).toBe(false);
  });

  it("the query string round-trips the stages; one chip names the stages and removes them all", () => {
    const p = parse("stage=T2&stage=T3-4&pos=any");
    expect(parse(highImpactQueryString(p)).stages).toEqual(["T2", "T3-4"]);
    const chips = highImpactChips(p).filter((c) => c.group === "Translational stage");
    expect(chips.map((c) => c.value)).toEqual(["T2 · Clinical efficacy; T3–4 · Practice and population health"]);
    expect(new URLSearchParams(chips[0].removeQuery!).getAll("stage")).toEqual([]);
  });

  it("SQL: the shared scope carries the stage clause (bound, NULL confidence matches) and no by-year split", async () => {
    h.queryRaw.mockReset().mockResolvedValue([]);
    await loadHighImpactList(parse("stage=T2&pos=any&journal=cell&from=2025&to=2025"));
    const [strings, ...values] = h.queryRaw.mock.calls[0] as [TemplateStringsArray, ...unknown[]];
    const sql = Prisma.sql(strings, ...values);
    const text = sql.sql.replace(/\s+/g, " ");
    expect(text).toContain(
      "AND p.translational_stage IN (?) AND (p.translational_stage_confidence IS NULL OR p.translational_stage_confidence <> 'low')",
    );
    expect(sql.values).toContain("T2");
    expect(text).not.toContain("GROUP BY");
    expect(text).not.toContain(" AS st");
  });

  it("workbook: a stage column on Publications and a Criteria row (All when unset); neither while off", async () => {
    const row: HighImpactRow = {
      pmid: "1", title: "T", journal: "Cell", year: 2025, articleType: "Review", stage: "T1", jif: null, dateAdded: null,
      citations: null, doi: null, cite: "", id: { label: "PMID", value: "1", href: null }, byline: [], authors: [], people: [],
    };
    const load = async (p: ReturnType<typeof parseHighImpactParams>) => {
      const wb = new ExcelJS.Workbook();
      const buf = await buildHighImpactWorkbook(p, 2, [row, { ...row, pmid: "2", stage: null }], new Date("2026-09-24T00:00:00Z"));
      await wb.xlsx.load(buf as unknown as ArrayBuffer);
      return wb.getWorksheet("Publications")!;
    };
    const on = await load(parse("stage=T1&pos=any"));
    expect((on.getRow(1).values as unknown[]).slice(-2)).toEqual(["DOI", "Translational stage"]);
    expect(on.getRow(2).getCell(11).value).toBe("T1 · Early clinical research");
    expect(on.getRow(3).getCell(11).value).toBeNull();
    const off = await load(parseHighImpactParams(new URLSearchParams("stage=T1&pos=any")));
    expect(off.getRow(1).values).not.toContain("Translational stage");

    const at = new Date("2026-09-24T00:00:00Z");
    expect(new Map(describeHighImpactCriteria(parse("stage=T1&pos=any"), at)).get("Translational stage")).toMatch(/^T1 · Early clinical research \(/);
    expect(new Map(describeHighImpactCriteria(parse("pos=any"), at)).get("Translational stage")).toBe("All");
    expect(new Map(describeHighImpactCriteria(parseHighImpactParams(new URLSearchParams("pos=any")), at)).has("Translational stage")).toBe(false);
  });
});
