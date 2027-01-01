/** Report 25 (Patent citations): the param parser and its defaults, the flag
 *  gate (index, page, download), where the counts come from, access (open
 *  to every unit: the who-filter in every query, never the viewer's units,
 *  which only pick the bare-URL landing),
 *  grouping patent documents into inventions with the "related patents"
 *  label and the no-assignee fallback, and the workbook's sheets and caps
 *  (People: no cap, no contact column). Fixture people, units, papers, patents
 *  and assignees are invented. */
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
  manageable: vi.fn(),
  session: vi.fn(),
}));
vi.mock("@/lib/db", () => ({ db: { read: { $queryRaw: h.queryRaw }, write: {} } }));
vi.mock("@/lib/edit/manageable-units", () => ({ loadManageableUnits: h.manageable }));
vi.mock("@/lib/auth/effective-identity", () => ({ getEffectiveEditSession: h.session }));
vi.mock("@/lib/api/data-quality", () => ({
  loadDataQualityFacets: vi.fn(async () => ({ roleCategories: [], departments: [], centers: [], institutions: [] })),
}));

import { GET } from "@/app/api/edit/reports/patent-citations/route";
import { SCHOLAR_EXPORT_CAP } from "@/lib/api/export-scholars";
import {
  buildPatentCitationWorkbook,
  canViewPatentCitationsReport,
  describePatentCitationCriteria,
  INVENTIONS_SHOWN,
  isPatentCitationDefault,
  isPatentCitationsReportEnabled,
  loadAssigneeCounts,
  loadCitingInventions,
  loadInventionCounts,
  loadPatentCitations,
  loadPatentDocs,
  loadPatentPersonCounts,
  loadPatentPublicationCounts,
  loadPersonInventions,
  parsePatentCitationParams,
  PATENT_INVENTIONS_CAP,
  PATENT_LIST_CAP,
  patentCitationChips,
  patentCitationQueryString,
  patentHolder,
  patentYearLabel,
  relatedPatentsLabel,
  patentCitationLanding,
  searchInventions,
  sortInventions,
  sortPatentPublications,
  withInventionDetails,
  withPublicationDetails,
  type InventionCounts,
  type InventionRow,
  type PatentPersonRow,
  type PatentPubRow,
} from "@/lib/edit/patent-citations-report";
import { POLICY_CITATIONS_ACCESS_RULE } from "@/lib/edit/policy-citations-report";
import { REPORT_META_DEFAULTS } from "@/lib/edit/report-meta";
import { REPORTS, reportLandingHref } from "@/components/edit/reports/report-registry";
import { Prisma } from "@/lib/generated/prisma/client";

const parse = (qs = "") => parsePatentCitationParams(new URLSearchParams(qs));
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
/** Every `$queryRaw` tagged-template call so far, re-composed: one-spaced text plus bound values. */
const calls = () =>
  h.queryRaw.mock.calls.map((c) => {
    const [strings, ...values] = c as [TemplateStringsArray, ...unknown[]];
    const sql = Prisma.sql(strings, ...values);
    return { text: sql.sql.replace(/\s+/g, " "), values: sql.values };
  });
const call = (n: number) => calls()[n];
/** A query that names a person, an authorship or a publication. */
const readsPeopleOrPapers = (text: string) => /\b(scholar|publication_author|publication) [a-z]+\b/.test(text);
/** `rep`, as `REP_SQL` builds it: application flag, year, document id. */
const rep = (application: boolean, year: number, id: number) =>
  `${application ? 1 : 0}${year}${String(id).padStart(10, "0")}`;

beforeEach(() => {
  h.queryRaw.mockReset().mockResolvedValue([]);
  h.manageable.mockReset().mockResolvedValue(units());
  h.session.mockReset();
  vi.stubEnv("PATENT_CITATIONS_REPORT", "on");
});
afterEach(() => vi.unstubAllEnvs());

describe("parsePatentCitationParams", () => {
  it("a bare URL is full-time faculty's papers of any year, by publication, most citing inventions first", () => {
    expect(parse()).toEqual({
      types: ["full_time_faculty"],
      units: [],
      people: [],
      positions: [],
      basis: "cy",
      from: null,
      to: null,
      cfrom: null,
      cto: null,
      assignees: [],
      where: "any",
      view: "publications",
      sort: "inventions",
      inventionSort: "papers",
      q: "",
      page: 1,
    });
    expect(isPatentCitationDefault(parse())).toBe(true);
    // View state is not a filter.
    expect(isPatentCitationDefault(parse("view=people&sort=recent&isort=recent&q=abc&page=3"))).toBe(true);
    expect(isPatentCitationDefault(parse("from=2010"))).toBe(false);
    expect(isPatentCitationDefault(parse("where=front"))).toBe(false);
  });

  it("reads each filter, drops what it does not know, and keeps ranges in order", () => {
    const p = parse(
      "type=full_time_faculty&unit=dept:N1&person=abc1001&person=bad%20one&pos=last&pos=nope&basis=fy" +
        "&from=2012&to=2001&cfrom=2018&cto=2021&assignee=%20Example%20Biotech%2C%20Inc.%20&assignee=Example%20Biotech%2C%20Inc." +
        "&assignee=&where=front&view=inventions&sort=year&isort=recent&q=%20kinase%20&page=4",
    );
    expect(p).toMatchObject({
      types: ["full_time_faculty"],
      units: ["dept:N1"],
      people: ["abc1001"],
      positions: ["last"],
      basis: "fy",
      from: 2012,
      to: 2012,
      cfrom: 2018,
      cto: 2021,
      assignees: ["Example Biotech, Inc."],
      where: "front",
      view: "inventions",
      sort: "year",
      inventionSort: "recent",
      q: "kinase",
      page: 4,
    });
    expect(parse("where=sideways&view=documents&sort=ranked&isort=x&page=-2&cfrom=abc")).toMatchObject({
      where: "any",
      view: "publications",
      sort: "inventions",
      inventionSort: "papers",
      page: 1,
      cfrom: null,
    });
  });

  it("person type: no `type` is full-time faculty whatever else is set, `type=any` or an empty submitted group every type", () => {
    expect(parse("basis=cy&from=2001").types).toEqual(["full_time_faculty"]);
    expect(parse("type=any").types).toEqual([]);
    expect(parse("type=&basis=cy").types).toEqual([]);
    expect(parse("type=&type=postdoc").types).toEqual(["postdoc"]);
    // Every person type is a filter the reset link clears, and the query string says it.
    expect(isPatentCitationDefault(parse("type=any"))).toBe(false);
    expect(patentCitationQueryString(parse("type=any"))).toBe("type=any&basis=cy");
    expect(parse(patentCitationQueryString(parse("type=any"), { page: 2 }))).toEqual({ ...parse("type=any"), page: 2 });
  });

  it("a stray `scope` param is not a filter", () => {
    expect(parse("scope=dept:N1")).toEqual(parse());
    expect(parse("scope=dept:N1")).not.toHaveProperty("scope");
  });

  it("the query string round-trips, always carries basis, and carries page only when asked", () => {
    const qs = "type=full_time_faculty&unit=dept%3AN1&person=abc1001&assignee=Example+Biotech%2C+Inc.&where=body&basis=cy&from=2001&cfrom=2015&view=inventions&sort=recent&isort=recent&q=kinase";
    const p = parse(`${qs}&page=3`);
    expect(patentCitationQueryString(p)).toBe(qs);
    expect(patentCitationQueryString(p, { page: 3 })).toBe(`${qs}&page=3`);
    expect(parse(patentCitationQueryString(p, { page: 3 }))).toEqual(p);
    expect(patentCitationQueryString(parse())).toBe("type=full_time_faculty&basis=cy");
  });
});

describe("the flag", () => {
  it("is on only at exactly 'on'", () => {
    for (const v of ["off", "ON", "true", "1", ""]) {
      vi.stubEnv("PATENT_CITATIONS_REPORT", v);
      expect(isPatentCitationsReportEnabled()).toBe(false);
    }
    vi.stubEnv("PATENT_CITATIONS_REPORT", "on");
    expect(isPatentCitationsReportEnabled()).toBe(true);
  });

  it("off: nobody can view it, so the index omits it and the page 404s, a superuser included", async () => {
    vi.stubEnv("PATENT_CITATIONS_REPORT", "off");
    expect(await canViewPatentCitationsReport(SUPER)).toBe(false);
    h.manageable.mockResolvedValue(units({ departments: [{ code: "N1" }] }));
    expect(await canViewPatentCitationsReport(ADMIN)).toBe(false);
    expect(h.manageable).not.toHaveBeenCalled();
  });

  it("off: the download route 404s before it looks at the session", async () => {
    vi.stubEnv("PATENT_CITATIONS_REPORT", "off");
    h.session.mockResolvedValue(SUPER);
    const res = await GET(new Request("http://localhost/api/edit/reports/patent-citations"));
    expect(res.status).toBe(404);
    expect(h.session).not.toHaveBeenCalled();
    expect(h.queryRaw).not.toHaveBeenCalled();
  });

  it("on: report 24's access rule, and report 25 is registered with this gate", async () => {
    expect(await canViewPatentCitationsReport(SUPER)).toBe(true);
    expect(await canViewPatentCitationsReport({ ...ADMIN, isCommsSteward: true })).toBe(true);
    expect(await canViewPatentCitationsReport(ADMIN)).toBe(false);
    // A core administrator holds a console role, so the report is theirs too.
    h.manageable.mockResolvedValue(units({ cores: [{ code: "K1" }] }));
    expect(await canViewPatentCitationsReport(ADMIN)).toBe(true);
    h.manageable.mockResolvedValue(units({ centers: [{ code: "C7" }] }));
    expect(await canViewPatentCitationsReport(ADMIN)).toBe(true);
    const def = REPORTS["25"];
    expect(def.gate).toBe("admin");
    expect(def.gate === "admin" && def.canView).toBe(canViewPatentCitationsReport);
    expect(def.gate === "admin" && def.accessRule).toBe(POLICY_CITATIONS_ACCESS_RULE);
    expect(REPORT_META_DEFAULTS["25"]).toMatchObject({ slug: "patent-citations", name: "Patent citations" });
  });
});

describe("where the per-publication counts come from", () => {
  it("no filter on the patents: the rollup column on publication, the link table not read", async () => {
    await loadPatentPublicationCounts({ ...parse("from=2010&unit=dept:N1") });
    const { text } = call(0);
    expect(text).toContain("MAX(p.patent_family_count) AS inventions");
    expect(text).toContain("WHERE p.patent_family_count > 0");
    expect(text).not.toContain("publication_citing_document");
    expect(text).toContain("GROUP BY p.pmid");
  });

  it.each<[string, string, RegExp, unknown[]]>([
    ["a patent year", "cfrom=2018", /d\.year >= \?/, [2018]],
    ["an assignee", "assignee=Example+Biotech", /JSON_CONTAINS\(d\.details, JSON_QUOTE\(\?\), '\$\.assignees'\)/, ["Example Biotech"]],
    ["where cited", "where=front", /JSON_EXTRACT\(l\.evidence, '\$\.where'\)\) IN \(\?, 'both'\)/, ["front"]],
  ])("%s: the live aggregate over patent links, filtered inside", async (_what, qs, clause, bound) => {
    await loadPatentPublicationCounts({ ...parse(qs) });
    const { text, values } = call(0);
    expect(text).toContain("COUNT(DISTINCT d.dedup_key) AS inventions, MAX(d.year) AS latest");
    expect(text).toContain("WHERE d.level = 'patent'");
    expect(text).toMatch(clause);
    expect(values).toEqual(expect.arrayContaining(bound));
    expect(text).toContain("GROUP BY l.pmid) x");
    expect(text).not.toContain("patent_family_count");
  });

  it("the latest patent year needs the links: the Most recently cited sort and the download ask for it", async () => {
    await loadPatentPublicationCounts({ ...parse() }, { latest: true });
    expect(call(0).text).toContain("MAX(d.year) AS latest");
    h.queryRaw.mockClear();
    await loadPatentCitations({ ...parse("sort=recent") });
    expect(calls().filter((c) => c.text.includes("MAX(x.latest) AS latest"))).toHaveLength(1);
    h.queryRaw.mockClear();
    // The default page: nothing counts per publication over the links.
    await loadPatentCitations({ ...parse() });
    expect(calls().filter((c) => c.text.includes("GROUP BY l.pmid"))).toHaveLength(0);
  });

  it("every count is of patent documents only, grouped into inventions by dedup_key", async () => {
    const p = { ...parse("cfrom=2001") };
    await Promise.all([
      loadPatentPublicationCounts(p),
      loadPatentPersonCounts(p),
      loadInventionCounts(p),
      loadAssigneeCounts(p),
      loadPersonInventions(p, ["abc1001"]),
      loadCitingInventions(p, ["111"]),
    ]);
    for (const { text } of calls()) {
      expect(text).toContain("d.level = 'patent'");
      expect(text).toContain("d.dedup_key");
    }
  });

  it("sorts: most inventions, most recently cited, publication year; ties go to the newer paper", () => {
    const rows = [
      { pmid: "1", year: 2001, inventions: 5, latest: 2010 },
      { pmid: "2", year: 2015, inventions: 5, latest: 2024 },
      { pmid: "3", year: 1999, inventions: 9, latest: 2005 },
    ];
    expect(sortPatentPublications(rows, "inventions").map((r) => r.pmid)).toEqual(["3", "2", "1"]);
    expect(sortPatentPublications(rows, "recent").map((r) => r.pmid)).toEqual(["2", "1", "3"]);
    expect(sortPatentPublications(rows, "year").map((r) => r.pmid)).toEqual(["2", "1", "3"]);
  });
});

describe("access: open to every unit, landing on your own", () => {
  /** The URL's own unit filter (a division); the viewer plays no part in any query. */
  const filtered = (qs = "") => parse(`unit=div:N5${qs ? `&${qs}` : ""}`);
  /** Every query either carries the URL's division, or reads patent facts alone. */
  const expectEveryQueryFiltered = (expected: { filtered: number; patentFactsOnly: number }) => {
    const seen = { filtered: 0, patentFactsOnly: 0 };
    for (const { text, values } of calls()) {
      if (readsPeopleOrPapers(text)) {
        expect(text, text).toContain("s.div_code IN (?)");
        expect(values, text).toContain("N5");
        seen.filtered += 1;
      } else {
        // Nothing but the patent table: no link, no paper, no person.
        expect(text, text).toMatch(/ FROM citing_document d WHERE /);
        expect(text, text).not.toContain("publication_citing_document");
        seen.patentFactsOnly += 1;
      }
    }
    expect(seen).toEqual(expected);
  };

  it("no viewer narrows a query: the unit in the URL is the only unit clause", async () => {
    await loadPatentPublicationCounts(parse("unit=dept:N2"));
    expect(call(0).text.match(/s\.dept_code IN/g)).toHaveLength(1);
    expect(call(0).text).not.toMatch(/div_code|1 = 0/);
    expect(h.manageable).not.toHaveBeenCalled();
  });

  it("no unit in the URL is every unit, never nothing", async () => {
    await loadPatentPublicationCounts(parse());
    expect(call(0).text).not.toMatch(/1 = 0|dept_code|div_code/);
  });

  it("the bare-URL landing: `unit` set to every unit the viewer administers, institutions included", async () => {
    h.manageable.mockResolvedValue(units({ divisions: [{ code: "N5" }] }));
    const one = await patentCitationLanding(ADMIN);
    expect(one).toBe("type=full_time_faculty&unit=div%3AN5&basis=cy");
    expect(parse(one!)).toEqual({ ...parse(), units: ["div:N5"] });

    h.manageable.mockResolvedValue(units({ departments: [{ code: "N1" }], centers: [{ code: "C7" }] }));
    const many = parse((await patentCitationLanding(ADMIN))!);
    expect(many.units).toEqual(["dept:N1", "center:C7"]);
    // One OR group over all of them.
    await loadPatentPublicationCounts(many);
    expect(call(0).text).toMatch(/AND \(s\.dept_code IN \(\?\) OR .*\)/);
    expect(call(0).values).toEqual(expect.arrayContaining(["N1", "C7"]));

    // Institutions AND with the other units, so a viewer holding both kinds
    // has no "any of mine" selection: no landing (all of WCM).
    h.manageable.mockResolvedValue(
      units({ departments: [{ code: "N1" }], institutions: [{ code: "Q1" }, { code: "Q2" }] }),
    );
    expect(await patentCitationLanding(ADMIN)).toBeNull();

    h.manageable.mockResolvedValue(units({ institutions: [{ code: "Q1" }] }));
    expect(parse((await patentCitationLanding(ADMIN))!).units).toEqual(["inst:Q1"]);
  });

  it("no units, no landing; and only a truly bare URL lands", async () => {
    h.manageable.mockResolvedValue(units({ divisions: [{ code: "N5" }] }));
    expect(await patentCitationLanding(SUPER)).toBeNull();
    expect(await patentCitationLanding({ ...ADMIN, isCommsSteward: true })).toBeNull();
    expect(h.manageable).not.toHaveBeenCalled();

    const def = REPORTS["25"];
    expect(def.gate === "admin" && def.landing).toBe(patentCitationLanding);
    const at = (qs: string, who = ADMIN) =>
      reportLandingHref(def, "/edit/reports/patent-citations", new URLSearchParams(qs), who as never);
    expect(await at("")).toBe("/edit/reports/patent-citations?type=full_time_faculty&unit=div%3AN5&basis=cy");
    // "Reset to defaults" (an explicit view), a removed unit chip, a link from Bibliometrics.
    for (const qs of ["view=publications", "basis=cy", "person=abc1001&basis=cy", "unit=dept%3AN2&basis=cy"]) {
      expect(await at(qs), qs).toBeNull();
    }
    expect(parse("view=publications")).toEqual(parse());
    expect(await at("", SUPER)).toBeNull();
    // Someone who administers no unit this report filters by.
    h.manageable.mockResolvedValue(units({ cores: [{ code: "K1" }] }));
    expect(await at("")).toBeNull();
  });

  it("the counts: every query of the default page carries the unit filter", async () => {
    await loadPatentCitations(filtered());
    // Publications, people, inventions, and the rail's assignee counts.
    expectEveryQueryFiltered({ filtered: 4, patentFactsOnly: 0 });
  });

  it("with patent filters, a search and the recent sort: still every query", async () => {
    const qs = "cfrom=2015&where=body&assignee=Example+Biotech&sort=recent";
    await loadPatentCitations(filtered(`${qs}&q=kinase`));
    // The four above (the assignee counts are one query, filter or no filter) and the publication search.
    expectEveryQueryFiltered({ filtered: 5, patentFactsOnly: 0 });
    h.queryRaw.mockClear();
    await loadPatentCitations(filtered(`${qs}&q=kinase&view=inventions`));
    // The invention search reads patent titles, numbers and assignees, and nothing else.
    expectEveryQueryFiltered({ filtered: 4, patentFactsOnly: 1 });
    expect(calls().filter((c) => !readsPeopleOrPapers(c.text))[0].text).toContain("SELECT DISTINCT d.dedup_key");
  });

  it("several people at once: papers by either, and every query still carries the unit filter", async () => {
    const p = filtered("person=abc1001&person=abc1002");
    await loadPatentCitations(p);
    expectEveryQueryFiltered({ filtered: 4, patentFactsOnly: 0 });
    // The listing keeps a paper by either person; the Person facet's own counts leave them out.
    const withPeople = calls().filter((c) => c.text.includes("AND s.cwid IN (?,?)"));
    expect(withPeople).toHaveLength(3);
    for (const c of withPeople) expect(c.values).toEqual(expect.arrayContaining(["N5", "abc1001", "abc1002"]));
    // One chip per person, by name, each removing that person alone; no bare CWID.
    const chips = patentCitationChips(p, new Map(), new Map([["abc1001", "Example Person"]])).filter(
      (c) => c.group === "Person",
    );
    expect(chips).toEqual([
      { group: "Person", value: "Example Person", removeQuery: "type=full_time_faculty&unit=div%3AN5&person=abc1002&basis=cy" },
      { group: "Person", value: "Unknown person", mono: "abc1002", removeQuery: "type=full_time_faculty&unit=div%3AN5&person=abc1001&basis=cy" },
    ]);
  });

  it("the Person facet's counts keep the unit filter and leave the person filter out", async () => {
    await loadPatentPersonCounts(filtered("person=zzz9999"));
    expect(call(0).values).toContain("N5");
    expect(call(0).values).not.toContain("zzz9999");
  });

  it("one page's details: the rows are tested against the filters again", async () => {
    const p = filtered("unit=dept:N2");
    h.queryRaw.mockImplementation(async (strings: TemplateStringsArray) =>
      strings.join("?").includes("GROUP BY ok.pmid, d.dedup_key")
        ? [{ pmid: "111", dedup_key: "15000001", docs: 1, rep: rep(false, 2020, 7), latest: 2020, front: 1, body: 0 }]
        : [],
    );
    await withPublicationDetails(p, [{ pmid: "111", year: 2001, inventions: 1, latest: null }], { inventions: true });
    // The citing inventions carry the filters; the authors and the patent's own facts are read by id.
    const inventionsQuery = calls().filter((c) => c.text.includes("GROUP BY ok.pmid, d.dedup_key"));
    expect(inventionsQuery).toHaveLength(1);
    expect(inventionsQuery[0].values).toEqual(expect.arrayContaining(["N5", "N2", "111"]));
    expect(calls()).toHaveLength(3);
    expect(calls().filter((c) => readsPeopleOrPapers(c.text)).every((c) => c.values.includes("111"))).toBe(true);

    h.queryRaw.mockReset().mockResolvedValue([]);
    const invention: InventionCounts = { key: "15000001", docId: 7, year: 2020, application: false, docs: 1, papers: 3 };
    await withInventionDetails(p, [invention], { papers: true });
    expectEveryQueryFiltered({ filtered: 1, patentFactsOnly: 1 });
    const papers = calls().find((c) => readsPeopleOrPapers(c.text))!;
    expect(papers.text).toContain("d.dedup_key IN (?)");
    expect(papers.values).toEqual(expect.arrayContaining(["15000001", "N5", "N2"]));

    h.queryRaw.mockReset().mockResolvedValue([]);
    await loadPersonInventions(p, ["abc1001"]);
    await loadPersonInventions(p, null);
    expectEveryQueryFiltered({ filtered: 2, patentFactsOnly: 0 });
    expect(call(0).values).toContain("abc1001");
    // Nobody on the page: no query at all.
    h.queryRaw.mockClear();
    expect(await loadPersonInventions(p, [])).toEqual(new Map());
    expect(h.queryRaw).not.toHaveBeenCalled();
  });

  it("the rail's assignee counts: under the who-filters and the other patent filters, never the assignee filter", async () => {
    const p = filtered("unit=dept:N2&type=full_time_faculty&person=abc1001&pos=last&cfrom=2015&where=front&assignee=Example+Biotech");
    await loadAssigneeCounts(p);
    expect(h.queryRaw).toHaveBeenCalledTimes(1);
    expectEveryQueryFiltered({ filtered: 1, patentFactsOnly: 0 });
    const { text, values } = call(0);
    // Driven from the cited papers in scope (the rollup), then their links: the who-filter sits in that subquery.
    expect(text).toMatch(/FROM \(SELECT STRAIGHT_JOIN p\.pmid FROM publication p JOIN publication_author pa ON pa\.pmid = p\.pmid JOIN scholar s ON s\.cwid = pa\.cwid WHERE p\.patent_family_count > 0 AND pa\.is_confirmed = 1 .*s\.div_code IN \(\?\).* GROUP BY p\.pmid\) ok JOIN publication_citing_document l ON l\.pmid = ok\.pmid/);
    expect(text).toContain("AND (pa.is_last = 1)");
    expect(values).toEqual(expect.arrayContaining(["N5", "N2", "full_time_faculty", "abc1001", 2015, "front"]));
    // The facet's own selection is not in the query.
    expect(text).not.toContain("JSON_CONTAINS");
    expect(values).not.toContain("Example Biotech");
    // No unit filter: every unit.
    h.queryRaw.mockClear();
    await loadAssigneeCounts({ ...parse() });
    expect(call(0).text).not.toMatch(/1 = 0|div_code/);
  });

  it("the download route is open to every unit and still refuses someone who cannot open the report", async () => {
    const url = "http://localhost/api/edit/reports/patent-citations?unit=dept:N2&cfrom=2015";
    h.session.mockResolvedValue(null);
    expect((await GET(new Request(url))).status).toBe(401);

    h.session.mockResolvedValue(ADMIN);
    expect((await GET(new Request(url))).status).toBe(403);
    expect(h.queryRaw).not.toHaveBeenCalled();

    h.manageable.mockResolvedValue(units({ divisions: [{ code: "N5" }] }));
    const people = { n: 1 };
    h.queryRaw.mockImplementation(async (strings: TemplateStringsArray) => {
      const text = strings.join("?");
      if (text.includes("MAX(x.inventions) AS inventions")) return [{ pmid: "111", year: 2001, inventions: 2, latest: 2020 }];
      if (text.includes("MIN(") && text.includes("GROUP BY d.dedup_key")) {
        return [{ dedup_key: "15000001", papers: 1, docs: 2, rep: rep(false, 2020, 7) }];
      }
      if (text.includes("COUNT(*) AS papers")) {
        return Array.from({ length: people.n }, (_, i) => ({ cwid: `abc${1001 + i}`, preferred_name: `Example Person ${i}`, primary_department: null, role_category: null, primary_org_code: null, papers: 1 }));
      }
      return [];
    });
    const res = await GET(new Request(url));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="Patent citations \d{4}-\d{2}-\d{2}\.xlsx"$/);
    // Counts (4), then authors and everyone's inventions; the patent facts by id.
    expect(calls()).toHaveLength(7);
    // The URL's department is the only unit: the viewer's division is in no query.
    for (const c of calls()) {
      expect(c.text, c.text).not.toContain("s.div_code IN");
      expect(c.values, c.text).not.toContain("N5");
    }
    expect(calls().filter((c) => c.values.includes("N2"))).toHaveLength(5);
    // The Publications sheet's latest year comes from the links.
    expect(calls().some((c) => c.text.includes("MAX(x.latest) AS latest"))).toBe(true);

    // The People sheet: everyone past the 50-scholar cap, outside the viewer's own unit too (the owner, 2026-11-30).
    people.n = SCHOLAR_EXPORT_CAP + 1;
    const sheet = async (qs: string) => {
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(await (await GET(new Request(`http://localhost/api/edit/reports/patent-citations?${qs}`))).arrayBuffer());
      const criteria = Object.fromEntries(
        wb.getWorksheet("Criteria")!.getSheetValues().slice(2).map((r) => (r as unknown[]).slice(1, 3)),
      );
      return { rows: wb.getWorksheet("People")!.rowCount, note: String(criteria["People sheet"]) };
    };
    for (const qs of ["unit=dept:N2", "basis=cy", "unit=div:N5"]) {
      const got = await sheet(qs);
      expect(got.rows, qs).toBe(people.n + 1);
      expect(got.note, qs).toContain("Lists all 51 people");
      expect(got.note, qs).not.toContain("Left out");
    }
    h.session.mockResolvedValue(SUPER);
    expect((await sheet("basis=cy")).rows).toBe(people.n + 1);
  });

  it("the route's lists: the same gate and filters, one page of rows as JSON, and a 400 for a list it does not have", async () => {
    const get = (qs: string) => GET(new Request(`http://localhost/api/edit/reports/patent-citations?${qs}`));
    h.session.mockResolvedValue(null);
    expect((await get("list=papers")).status).toBe(401);
    h.session.mockResolvedValue(ADMIN);
    expect((await get("list=papers")).status).toBe(403);
    vi.stubEnv("PATENT_CITATIONS_REPORT", "off");
    h.session.mockResolvedValue(SUPER);
    expect((await get("list=papers")).status).toBe(404);
    vi.stubEnv("PATENT_CITATIONS_REPORT", "on");
    for (const bad of ["list=people", "list=", "list=pub-inventions", "list=pub-inventions&pmid=1%3Bx", "list=invention-papers"]) {
      expect((await get(bad)).status, bad).toBe(400);
    }
    expect(h.queryRaw).not.toHaveBeenCalled();

    const doc = (id: number) => ({
      id,
      title: `Example composition ${id}`,
      url: `https://patents.google.com/patent/US900000${id}B2/en`,
      external_id: `us-900000${id}-b2`,
      details: { kind: "grant", assignees: ["Example Biotech, Inc."], inventors: [] },
    });
    h.queryRaw.mockImplementation(async (strings: TemplateStringsArray) => {
      const text = strings.join("?");
      // One person's papers, off the rollup.
      if (text.includes("MAX(p.patent_family_count) AS inventions")) {
        return [
          { pmid: "111", year: 2001, inventions: 2, latest: null },
          { pmid: "222", year: 2010, inventions: 5, latest: null },
        ];
      }
      if (text.includes("p.journal_abbrev")) {
        return ["111", "222"].map((pmid) => ({ pmid, title: `Paper ${pmid}`, journal: "Journal of Examples", journal_abbrev: null, doi: null, cwid: "abc1001", preferred_name: "Example Person", role_category: null, is_first: 1, is_last: 0 }));
      }
      // Every invention citing one paper: more than a row shows.
      if (text.includes("GROUP BY ok.pmid, d.dedup_key")) {
        return Array.from({ length: INVENTIONS_SHOWN + 5 }, (_, i) => ({ pmid: "111", dedup_key: `k${i}`, docs: 1, rep: rep(false, 2000 + i, i + 1), latest: 2000 + i, front: 1, body: 0 }));
      }
      // The By invention listing.
      if (text.includes("GROUP BY d.dedup_key") && text.includes("MIN(")) {
        return [
          { dedup_key: "15000001", papers: 1, docs: 2, rep: rep(false, 2015, 7) },
          { dedup_key: "15000002", papers: 3, docs: 1, rep: rep(true, 2022, 8) },
        ];
      }
      if (text.includes("GROUP BY d.dedup_key, p.pmid")) {
        return [
          { dedup_key: "15000001", pmid: "111", year: 2001, title: "Paper 111", journal: "Journal of Examples" },
          { dedup_key: "15000001", pmid: "222", year: 2010, title: "Paper 222", journal: null },
        ];
      }
      if (text.includes("d.external_id, d.details")) return Array.from({ length: 30 }, (_, i) => doc(i + 1));
      return [];
    });
    const json = async (qs: string) => {
      h.queryRaw.mockClear();
      const res = await get(qs);
      expect(res.status, qs).toBe(200);
      expect(res.headers.get("content-type"), qs).toContain("application/json");
      expect(res.headers.get("cache-control"), qs).toBe("no-store");
      return (await res.json()) as { total: number; pageSize: number; rows: Record<string, unknown>[] };
    };

    // A By person count: that person's papers under the URL's filters, in the tab's order.
    const papers = await json("unit=dept:N2&person=abc1001&list=papers");
    expect(papers).toEqual({
      total: 2,
      pageSize: 50,
      rows: [
        { kind: "pub", id: "222", title: "Paper 222", journal: "Journal of Examples", year: 2010 },
        { kind: "pub", id: "111", title: "Paper 111", journal: "Journal of Examples", year: 2001 },
      ],
    });
    expect(call(0).values).toEqual(expect.arrayContaining(["N2", "abc1001"]));
    // No row names a person, and the viewer is in no query.
    expect(JSON.stringify(papers)).not.toMatch(/abc1001|Example Person/);
    expect((await json("person=abc1001&list=papers&page=2")).rows).toEqual([]);

    // A By person count: the inventions citing that person's papers, newest first as asked.
    const inventions = await json("person=abc1001&cfrom=2015&isort=recent&list=inventions");
    expect(inventions.total).toBe(2);
    expect(inventions.rows).toEqual([
      { kind: "doc", id: "15000002", title: "Example composition 8", href: "https://patents.google.com/patent/US9000008B2/en", meta: expect.stringContaining("application published 2022") },
      { kind: "doc", id: "15000001", title: "Example composition 7", href: "https://patents.google.com/patent/US9000007B2/en", meta: expect.stringMatching(/^Example Biotech, Inc\. · granted 2015 · .+ · and 1 related patent$/) },
    ]);
    expect(call(0).values).toEqual(expect.arrayContaining(["abc1001", 2015]));
    // The patent facts only: the papers each cites are not read.
    expect(calls().some((c) => c.text.includes("GROUP BY d.dedup_key, p.pmid"))).toBe(false);

    // "The newest 20 of M": all M, past what the row shows, newest first, a page at a time.
    const cited = await json("unit=dept:N2&where=front&list=pub-inventions&pmid=111");
    expect(cited.total).toBe(INVENTIONS_SHOWN + 5);
    expect(cited.rows).toHaveLength(INVENTIONS_SHOWN + 5);
    expect(cited.rows[0]).toMatchObject({ kind: "doc", id: `k${INVENTIONS_SHOWN + 4}`, meta: expect.stringContaining("cited on the front page") });
    expect(call(0).values).toEqual(expect.arrayContaining(["111", "N2", "front"]));
    expect(call(0).text).toContain("EXISTS (SELECT 1 FROM publication_author pa");

    // The papers one invention cites, under the who-filter, newest first.
    const ofInvention = await json("unit=dept:N2&list=invention-papers&inv=15000001");
    expect(ofInvention).toEqual({
      total: 2,
      pageSize: 50,
      rows: [
        { kind: "pub", id: "222", title: "Paper 222", journal: null, year: 2010 },
        { kind: "pub", id: "111", title: "Paper 111", journal: "Journal of Examples", year: 2001 },
      ],
    });
    expect(calls()).toHaveLength(1);
    expect(call(0).values).toEqual(expect.arrayContaining(["15000001", "N2"]));
    expect((await json("list=invention-papers&inv=nope")).total).toBe(0);
  });

  it("chips: two assignees are one chip, joined with '; ', removing both", () => {
    const p = filtered("assignee=Example+Biotech&assignee=Sample+Pharma");
    const chips = patentCitationChips(p).filter((c) => c.group === "Assignee");
    expect(chips).toHaveLength(1);
    expect(chips[0].value).toBe("Example Biotech; Sample Pharma");
    expect(new URLSearchParams(chips[0].removeQuery).getAll("assignee")).toEqual([]);
    expect(new URLSearchParams(chips[0].removeQuery).getAll("unit")).toEqual(["div:N5"]);
  });

  it("a unit is an ordinary chip that can be removed; there is no scope chip and no Access row", async () => {
    const p = filtered("cfrom=2015&cto=2020&assignee=Example+Biotech&where=front&from=2001");
    const chips = patentCitationChips(p, new Map([["div:N5", "Division of Examples"]]));
    // The default person type is a chip too; removing it is every type, said in the URL.
    expect(chips[0]).toEqual({
      group: "Person type",
      value: "Full-time faculty",
      removeQuery: "type=any&unit=div%3AN5&assignee=Example+Biotech&where=front&basis=cy&from=2001&cfrom=2015&cto=2020",
    });
    expect(chips[1]).toEqual({
      group: "Org unit",
      value: "Division of Examples",
      // Not bare: removing the unit does not land the viewer on their units again.
      removeQuery: "type=full_time_faculty&assignee=Example+Biotech&where=front&basis=cy&from=2001&cfrom=2015&cto=2020",
    });
    expect(chips.slice(2).map((c) => `${c.group}: ${c.value}`)).toEqual([
      "Published: 2001 or later",
      "Patent year: 2015 to 2020",
      "Assignee: Example Biotech",
      "Where cited: Front page",
    ]);
    expect(chips[4].removeQuery).not.toContain("assignee=");
    expect(chips[5].removeQuery).not.toContain("where=");
    const criteria = new Map(describePatentCitationCriteria(p, new Date("2026-11-26T12:00:00Z"), new Map([["div:N5", "Division of Examples"]])));
    expect(criteria.get("Report")).toBe("25. Patent citations");
    expect(criteria.has("Access")).toBe(false);
    expect(criteria.get("Department / division / center / institution")).toBe("Division of Examples");
    expect(criteria.get("Patent year granted or published")).toBe("2015 to 2020");
    expect(criteria.get("Assignee")).toBe("Example Biotech");
    expect(criteria.get("Where cited")).toBe("Front page");
    expect(criteria.get("Publication years")).toBe("2001 or later");
    expect(describePatentCitationCriteria({ ...parse() }, new Date(0))).toEqual(
      expect.arrayContaining([
        ["Department / division / center / institution", "All"],
        ["Publication years", "All"],
        ["Patent year granted or published", "All"],
        ["Assignee", "All"],
        ["Where cited", "Front page or text"],
      ]),
    );
  });
});

describe("inventions: patent documents grouped by family", () => {
  const P = { ...parse() };
  const docRow = (id: number, over: Record<string, unknown> = {}) => ({
    id,
    title: `Example composition ${id}`,
    url: `https://patents.google.com/patent/US9000000${id}B2/en`,
    external_id: `us-9000000${id}-b2`,
    details: { kind: "grant", assignees: ["Example Biotech, Inc."], inventors: [{ first: "Ada", last: "Sample" }, { first: "Ben", last: "Fixture" }] },
    ...over,
  });

  it("the related-patents label counts the group's other documents", () => {
    expect(relatedPatentsLabel(1)).toBe("");
    expect(relatedPatentsLabel(2)).toBe("and 1 related patent");
    expect(relatedPatentsLabel(4)).toBe("and 3 related patents");
    expect(relatedPatentsLabel(1492)).toBe("and 1,491 related patents");
  });

  it("the holder is the assignee, or the first inventor et al. when the document names none", () => {
    expect(patentHolder({ assignees: ["Example Biotech, Inc.", "Sample University"], firstInventor: "Ada Sample", inventors: 3 })).toBe(
      "Example Biotech, Inc.; Sample University",
    );
    expect(patentHolder({ assignees: [], firstInventor: "Ada Sample", inventors: 3 })).toBe("Ada Sample et al.");
    expect(patentHolder({ assignees: [], firstInventor: "Ada Sample", inventors: 1 })).toBe("Ada Sample");
    expect(patentHolder({ assignees: [], firstInventor: null, inventors: 0 })).toBe("");
  });

  it("a granted patent says granted, a published application says so", () => {
    expect(patentYearLabel(2019, false)).toBe("granted 2019");
    expect(patentYearLabel(2021, true)).toBe("application published 2021");
    expect(patentYearLabel(null, false)).toBe("granted");
  });

  it("patent facts: the display number, assignees and first inventor, from JSON as text (MariaDB) or an object (MySQL)", async () => {
    h.queryRaw.mockResolvedValueOnce([
      docRow(1, { details: JSON.stringify({ kind: "grant", assignees: [], inventors: [{ first: "Ada", last: "Sample" }] }) }),
      docRow(2),
      docRow(3, { external_id: "us-2021000003-a1", details: null }),
    ]);
    const docs = await loadPatentDocs([1, 2, 3]);
    expect(docs.get(1)).toMatchObject({ number: "US90000001B2", assignees: [], firstInventor: "Ada Sample", inventors: 1 });
    expect(docs.get(2)).toMatchObject({ assignees: ["Example Biotech, Inc."], firstInventor: "Ada Sample", inventors: 2 });
    // The dataset's ten-digit application number gets its zero back.
    expect(docs.get(3)).toMatchObject({ number: "US20210000003A1", assignees: [], firstInventor: null, inventors: 0 });
    expect(call(0).text).toMatch(/FROM citing_document d WHERE d\.id IN \(\?,\?,\?\)$/);
  });

  it("under a publication: one entry per invention, shown by the document `rep` names, newest first", async () => {
    h.queryRaw
      .mockResolvedValueOnce([
        // Three documents of one family; the earliest granted one stands for it.
        { pmid: "111", dedup_key: "15000001", docs: 3n, rep: rep(false, 2019, 2), latest: 2023, front: 1n, body: 1n },
        // No granted patent, and no assignee on the application.
        { pmid: "111", dedup_key: "17000002", docs: 1n, rep: rep(true, 2022, 1), latest: 2022, front: 0n, body: 1n },
        { pmid: "222", dedup_key: "15000001", docs: 1n, rep: rep(false, 2019, 2), latest: 2019, front: 1n, body: 0n },
      ])
      .mockResolvedValueOnce([
        docRow(1, { external_id: "us-2022000001-a1", details: { kind: "application", assignees: [], inventors: [{ first: "Ada", last: "Sample" }, { first: "Ben", last: "Fixture" }] } }),
        docRow(2),
      ]);
    const out = await loadCitingInventions(P, ["111", "222"]);
    expect(call(0).text).toContain("GROUP BY ok.pmid, d.dedup_key");
    expect(call(1).values).toEqual([1, 2]);
    const first = out.get("111")!;
    expect(first.total).toBe(2);
    expect(first.latest).toBe(2023);
    expect(first.shown.map((d) => d.key)).toEqual(["17000002", "15000001"]);
    const [application, family] = first.shown;
    expect(application).toMatchObject({ id: 1, year: 2022, application: true, docs: 1, where: "body", number: "US20220000001A1" });
    expect(patentHolder(application)).toBe("Ada Sample et al.");
    expect(relatedPatentsLabel(application.docs)).toBe("");
    expect(family).toMatchObject({ id: 2, year: 2019, application: false, docs: 3, where: "both", title: "Example composition 2" });
    expect(patentHolder(family)).toBe("Example Biotech, Inc.");
    expect(relatedPatentsLabel(family.docs)).toBe("and 2 related patents");
    expect(out.get("222")!.shown[0]).toMatchObject({ key: "15000001", docs: 1, where: "front" });
  });

  it("a heavily cited paper lists its newest inventions only; the total is the full number", async () => {
    const many = Array.from({ length: INVENTIONS_SHOWN + 5 }, (_, i) => ({
      pmid: "111",
      dedup_key: `k${i}`,
      docs: 1,
      rep: rep(false, 1990 + i, i + 1),
      latest: 1990 + i,
      front: 1,
      body: 0,
    }));
    h.queryRaw.mockResolvedValueOnce(many).mockResolvedValueOnce([]);
    const pub = (await loadCitingInventions(P, ["111"])).get("111")!;
    expect(pub.total).toBe(INVENTIONS_SHOWN + 5);
    expect(pub.shown).toHaveLength(INVENTIONS_SHOWN);
    expect(pub.shown[0].year).toBe(1990 + INVENTIONS_SHOWN + 4);
    // Patent facts are asked for the shown documents alone.
    expect(call(1).values).toHaveLength(INVENTIONS_SHOWN);
  });

  it("a row with no latest year of its own takes it from its citing inventions", async () => {
    h.queryRaw.mockImplementation(async (strings: TemplateStringsArray) => {
      const text = strings.join("?");
      if (text.includes("GROUP BY ok.pmid, d.dedup_key")) {
        return [{ pmid: "111", dedup_key: "15000001", docs: 1, rep: rep(false, 2019, 2), latest: 2021, front: 1, body: 0 }];
      }
      if (text.includes("pa.is_first")) {
        return [{ pmid: "111", title: "An example paper", journal: "J Ex", doi: null, cwid: "abc1001", preferred_name: "Example Person", is_first: 1, is_last: 0 }];
      }
      return [];
    });
    const [row] = await withPublicationDetails(P, [{ pmid: "111", year: 2001, inventions: 1, latest: null }], { inventions: true });
    expect(row).toMatchObject({ title: "An example paper", latest: 2021, authors: [{ cwid: "abc1001", position: "first" }] });
    expect(row.shown).toHaveLength(1);
    // The sheet's rows: no citing inventions loaded.
    h.queryRaw.mockClear();
    await withPublicationDetails(P, [{ pmid: "111", year: 2001, inventions: 1, latest: 2020 }], { inventions: false });
    expect(calls().some((c) => c.text.includes("citing_document"))).toBe(false);
  });

  it("the invention listing: one row per dedup_key, sorted", async () => {
    h.queryRaw.mockResolvedValueOnce([
      { dedup_key: "15000001", papers: 4n, docs: 3n, rep: rep(false, 2019, 2) },
      { dedup_key: "17000002", papers: 9n, docs: 1n, rep: rep(true, 2022, 1) },
      { dedup_key: "09000003", papers: 4n, docs: 1n, rep: rep(false, 2025, 5) },
      { dedup_key: "08000004", papers: 1n, docs: 1n, rep: rep(false, 2001, 6) },
    ]);
    const rows = await loadInventionCounts(P);
    expect(call(0).text).toContain("GROUP BY d.dedup_key");
    expect(rows[1]).toEqual({ key: "17000002", docId: 1, year: 2022, application: true, docs: 1, papers: 9 });
    expect(sortInventions(rows, "papers").map((r) => r.key)).toEqual(["17000002", "09000003", "15000001", "08000004"]);
    expect(sortInventions(rows, "recent").map((r) => r.key)).toEqual(["09000003", "17000002", "15000001", "08000004"]);
  });

  it("an invention's papers: the newest 25, each paper once", async () => {
    const invention: InventionCounts = { key: "15000001", docId: 2, year: 2019, application: false, docs: 3, papers: 30 };
    h.queryRaw.mockImplementation(async (strings: TemplateStringsArray) =>
      strings.join("?").includes("GROUP BY d.dedup_key, p.pmid")
        ? Array.from({ length: 30 }, (_, i) => ({ dedup_key: "15000001", pmid: String(100 + i), year: 1990 + i, title: `Paper ${i}`, journal: "J Ex" }))
        : [docRow(2)],
    );
    const [row] = await withInventionDetails(P, [invention], { papers: true });
    expect(row).toMatchObject({ key: "15000001", docs: 3, papers: 30, number: "US90000002B2", assignees: ["Example Biotech, Inc."] });
    expect(row.shown).toHaveLength(25);
    expect(row.shown[0]).toEqual({ pmid: "129", year: 2019, title: "Paper 29", journal: "J Ex" });
  });

  it("the invention search matches a title, a patent number however it is typed, or an assignee", async () => {
    h.queryRaw.mockResolvedValueOnce([{ dedup_key: "15000001" }]);
    expect(await searchInventions("US 9,000,001 B2")).toEqual(new Set(["15000001"]));
    expect(call(0).values).toEqual(["%US 9,000,001 B2%", "%9000001%", "%us 9,000,001 b2%"]);
    await searchInventions("Example Biotech");
    expect(call(1).text).not.toContain("d.external_id LIKE");
  });

  it("the rail's assignee options count inventions per printed name, most first, and ignore the assignee filter", async () => {
    h.queryRaw.mockResolvedValue([
      { name: "Example Biotech, Inc.", inventions: 12n },
      { name: null, inventions: 1n },
    ]);
    const p = { ...parse("assignee=Example+Biotech%2C+Inc.") };
    expect(await loadAssigneeCounts(p)).toEqual([{ name: "Example Biotech, Inc.", inventions: 12 }]);
    expect(call(0).text).toContain("JSON_TABLE(d.details, '$.assignees[*]'");
    expect(call(0).text).toContain("COUNT(DISTINCT d.dedup_key) AS inventions");
    expect(call(0).text).toContain("ORDER BY inventions DESC, a.name LIMIT ?");
    expect(call(0).text).not.toContain("JSON_CONTAINS");
    // The listing itself still applies the filter.
    await loadInventionCounts(p);
    expect(call(1).text).toContain("JSON_CONTAINS");
  });
});

describe("the workbook", () => {
  const P = { ...parse("cfrom=2015") };
  const person = (i: number): PatentPersonRow => ({
    cwid: `abc${String(1000 + i)}`,
    name: `Example Person ${i}`,
    orgUnit: "Department of Examples",
    personType: "Full-time faculty",
    institution: "Weill Cornell Medicine",
    papers: 3,
    inventions: 7,
  });
  const pub: PatentPubRow = {
    pmid: "12345",
    title: "An <i>example</i> title",
    journal: "J Ex",
    doi: "10.1000/example",
    year: 2004,
    inventions: 6,
    latest: 2021,
    authors: [{ cwid: "abc1001", name: "Example Person 1", position: "last" }],
    shown: [],
  };
  const invention: InventionRow = {
    key: "15000001",
    docId: 2,
    year: 2019,
    application: false,
    docs: 3,
    papers: 4,
    title: "Example composition",
    url: "https://patents.google.com/patent/US90000002B2/en",
    number: "US90000002B2",
    assignees: ["Example Biotech, Inc.", "Sample University"],
    firstInventor: "Ada Sample",
    inventors: 2,
    shown: [],
  };
  const build = (over: Partial<Parameters<typeof buildPatentCitationWorkbook>[1]> = {}) =>
    buildPatentCitationWorkbook(
      P,
      { pubs: [pub], pubTotal: 1, inventions: [invention], inventionTotal: 1, people: [person(1)], ...over },
      new Date("2026-11-26T12:00:00Z"),
    );
  const read = async (buffer: Buffer) => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer as unknown as ArrayBuffer);
    return wb;
  };
  const rowValues = (ws: ExcelJS.Worksheet, n: number) => (ws.getRow(n).values as unknown[]).slice(1);
  const criteria = (wb: ExcelJS.Workbook) => {
    const out = new Map<string, string>();
    wb.getWorksheet("Criteria")!.eachRow((r) => out.set(String(r.getCell(1).value), String(r.getCell(2).value)));
    return out;
  };

  it("four sheets, in order, with plain titles and one row per invention", async () => {
    const wb = await read(await build());
    expect(wb.worksheets.map((ws) => ws.name)).toEqual(["Publications", "Inventions", "People", "Criteria"]);
    const pubs = wb.getWorksheet("Publications")!;
    expect(rowValues(pubs, 1)).toEqual([
      "PMID",
      "Title",
      "Journal",
      "Year",
      "WCM authors",
      "Citing inventions",
      "Latest citing patent year",
      "DOI",
    ]);
    expect(rowValues(pubs, 2)).toEqual([
      "12345",
      "An example title",
      "J Ex",
      2004,
      "Example Person 1 (last author)",
      6,
      2021,
      "10.1000/example",
    ]);
    const inventions = wb.getWorksheet("Inventions")!;
    expect(rowValues(inventions, 1)).toEqual([
      "Patent",
      "Title",
      "Assignees",
      "First inventor",
      "Granted or published",
      "Year",
      "Related patents",
      "WCM papers cited",
      "Link",
    ]);
    expect(rowValues(inventions, 2)).toEqual([
      "US90000002B2",
      "Example composition",
      "Example Biotech, Inc.; Sample University",
      "Ada Sample",
      "Granted",
      2019,
      2,
      4,
      "https://patents.google.com/patent/US90000002B2/en",
    ]);
  });

  it("the People sheet lists everyone past the 50-scholar cap, with report 24's columns and no contact column", async () => {
    const n = SCHOLAR_EXPORT_CAP + 25;
    const wb = await read(await build({ people: Array.from({ length: n }, (_, i) => person(i + 1)) }));
    const people = wb.getWorksheet("People")!;
    expect(people.rowCount).toBe(n + 1);
    expect(rowValues(people, 1)).toEqual([
      "Name",
      "CWID",
      "Org unit",
      "Person type",
      "Primary institution",
      "Papers cited in a patent",
      "Citing inventions",
    ]);
    expect(rowValues(people, 2)).toEqual([
      "Example Person 1",
      "abc1001",
      "Department of Examples",
      "Full-time faculty",
      "Weill Cornell Medicine",
      3,
      7,
    ]);
    for (const ws of wb.worksheets) {
      ws.eachRow((r) => expect(JSON.stringify(r.values)).not.toMatch(/e-?mail|phone|@/i));
    }
    expect(criteria(wb).get("People sheet")).toBe(
      `Lists all ${n} people, with no contact details. This report follows report 24's exemption from the 50-person limit on downloads of scholar lists.`,
    );
  });

  it("Criteria states the filters, the caveat, the sources and each sheet's cap", async () => {
    const all = criteria(await read(await build()));
    expect(all.get("Report")).toBe("25. Patent citations");
    expect(all.get("Patent year granted or published")).toBe("2015 or later");
    expect(all.get("Counting rule")).toContain("related patents (one patent family) count once");
    expect(all.get("Reading the numbers")).toContain("seven or more years later");
    expect(all.get("Reading the numbers")).toContain("The patent data ends at 31 December 2025.");
    expect(all.get("Sources")).toContain("Reliance on Science (Marx and Fuegi), CC BY-NC 4.0");
    expect(all.get("Publications sheet")).toBe("Lists all 1 publications (the limit is 5,000).");
    expect(all.get("Inventions sheet")).toBe(
      "One row per invention, shown by its earliest granted patent. Lists all 1 inventions (the limit is 20,000).",
    );

    const cut = criteria(await read(await build({ pubTotal: 24366, inventionTotal: 68730 })));
    expect(cut.get("Publications sheet")).toBe(
      "Lists the first 1 of 24,366 publications in the order above (the limit is 5,000). Narrow the filters to list the rest.",
    );
    expect(cut.get("Inventions sheet")).toContain("Lists the first 1 of 68,730 inventions in the order above (the limit is 20,000).");
  });

  it("the download cuts each sheet at its cap and still lists every person", async () => {
    h.session.mockResolvedValue(SUPER);
    h.queryRaw.mockImplementation(async (strings: TemplateStringsArray) => {
      const text = strings.join("?");
      if (text.includes("MAX(x.inventions) AS inventions")) {
        return Array.from({ length: PATENT_LIST_CAP + 10 }, (_, i) => ({ pmid: String(100000 + i), year: 2001, inventions: 1, latest: 2020 }));
      }
      if (text.includes("MIN(") && text.includes("GROUP BY d.dedup_key")) {
        return Array.from({ length: PATENT_INVENTIONS_CAP + 10 }, (_, i) => ({ dedup_key: `k${i}`, papers: 1, docs: 1, rep: rep(false, 2020, i + 1) }));
      }
      if (text.includes("COUNT(*) AS papers")) {
        return Array.from({ length: SCHOLAR_EXPORT_CAP + 5 }, (_, i) => ({
          cwid: `abc${1000 + i}`,
          preferred_name: `Example Person ${i}`,
          primary_department: null,
          role_category: null,
          primary_org_code: null,
          papers: 1,
        }));
      }
      return [];
    });
    const res = await GET(new Request("http://localhost/api/edit/reports/patent-citations"));
    expect(res.status).toBe(200);
    const wb = await read(Buffer.from(await res.arrayBuffer()));
    expect(wb.getWorksheet("Publications")!.rowCount).toBe(PATENT_LIST_CAP + 1);
    expect(wb.getWorksheet("Inventions")!.rowCount).toBe(PATENT_INVENTIONS_CAP + 1);
    expect(wb.getWorksheet("People")!.rowCount).toBe(SCHOLAR_EXPORT_CAP + 5 + 1);
    const notes = criteria(wb);
    expect(notes.get("Publications sheet")).toContain(`Lists the first 5,000 of ${(PATENT_LIST_CAP + 10).toLocaleString()} publications`);
    expect(notes.get("Inventions sheet")).toContain(`Lists the first 20,000 of ${(PATENT_INVENTIONS_CAP + 10).toLocaleString()} inventions`);
    // Authors are asked for the listed publications alone.
    const authors = calls().find((c) => c.text.includes("pa.is_first"))!;
    expect(authors.values).toHaveLength(PATENT_LIST_CAP);
  }, 30_000);
});
