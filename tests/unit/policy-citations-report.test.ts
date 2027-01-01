/** Report 24 (Guideline and policy citations): the param parser and its
 *  defaults, the ranked sort, what Type (`level`) lists, the rail's counts
 *  per type and per issuing body and where they come from, access (open to
 *  every unit: no query or route narrows to the viewer's units, which only
 *  pick the bare-URL landing), de-dup by
 *  `dedupKey`, excluded-study
 *  citations, edition grouping, the By citing document fold, and the
 *  workbook's sheets (People: no cap, no
 *  contact column; Citations; Criteria). Fixture people, units and documents
 *  are invented. */
import ExcelJS from "exceljs";
import { beforeEach, describe, expect, it, vi } from "vitest";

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

import { GET } from "@/app/api/edit/reports/policy-citations/route";
import { SCHOLAR_EXPORT_CAP } from "@/lib/api/export-scholars";
import { Prisma } from "@/lib/generated/prisma/client";
import { REPORTS, reportLandingHref } from "@/components/edit/reports/report-registry";
import {
  bodyPaperCounts,
  buildPolicyCitationWorkbook,
  canViewPolicyCitationsReport,
  citedSql,
  compareRanked,
  dedupeDocs,
  describePolicyCitationCriteria,
  editionTitle,
  groupDocLinks,
  groupEditions,
  howCited,
  isExcludedStudyCitation,
  isPolicyCitationDefault,
  listedAt,
  loadCitationPairs,
  loadCitingDocuments,
  loadDocLinks,
  loadPersonCounts,
  loadPersonNames,
  loadPolicyCitations,
  loadPolicyDocuments,
  loadPublicationCounts,
  papersByLevel,
  POLICY_CITATIONS_CAP,
  REVIEWS_SHOWN,
  searchPublications,
  sortDocGroups,
  yearRange,
  type DocLink,
  parsePolicyCitationParams,
  policyCitationChips,
  citationActiveFilters,
  policyCitationQueryString,
  policyScopeSql,
  policyCitationLanding,
  sortPublications,
  type PersonRow,
  type PolicyCitationData,
  type PubCounts,
} from "@/lib/edit/policy-citations-report";

const parse = (qs = "") => parsePolicyCitationParams(new URLSearchParams(qs));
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
/** A `Prisma.Sql` as one-spaced text plus its bound values. */
const flat = (sql: Prisma.Sql) => ({ text: sql.sql.replace(/\s+/g, " "), values: sql.values });
/** The n-th `$queryRaw` tagged-template call, re-composed. */
const call = (n: number) => {
  const [strings, ...values] = h.queryRaw.mock.calls[n] as [TemplateStringsArray, ...unknown[]];
  return flat(Prisma.sql(strings, ...values));
};

beforeEach(() => {
  h.queryRaw.mockReset().mockResolvedValue([]);
  h.manageable.mockReset().mockResolvedValue(units());
  h.session.mockReset();
});

describe("parsePolicyCitationParams", () => {
  it("a bare URL lists everything above systematic reviews published 2020 or later, by publication, ranked", () => {
    expect(parse()).toMatchObject({
      types: ["full_time_faculty"],
      units: [],
      people: [],
      positions: [],
      levels: ["authority", "guideline", "consensus"],
      bodies: [],
      hideExcluded: false,
      basis: "cy",
      from: 2020,
      to: null,
      cfrom: null,
      cto: null,
      view: "publications",
      sort: "ranked",
      docSort: "recent",
      q: "",
      page: 1,
    });
    // View state alone is still a bare URL.
    expect(parse("view=documents&sort=recent&dsort=papers&q=%20stroke%20&page=3")).toMatchObject({
      levels: ["authority", "guideline", "consensus"],
      from: 2020,
      view: "documents",
      sort: "recent",
      docSort: "papers",
      q: "stroke",
      page: 3,
    });
    expect(isPolicyCitationDefault(parse("view=people&q=abc&page=2&dsort=body"))).toBe(true);
  });

  it("Reset to defaults is 2020 or later: the same filters spelled out are the default, any year is not", () => {
    const spelled = "basis=cy&from=2020&level=authority&level=guideline&level=consensus";
    expect(isPolicyCitationDefault(parse(spelled))).toBe(true);
    // The canonical string of the default keeps the year, so a tab or sort link does not lose it.
    expect(policyCitationQueryString(parse())).toContain("from=2020");
    expect(parse(policyCitationQueryString(parse())).from).toBe(2020);
    // "Any" in the From select submits an empty `from` with the form: no default comes back.
    expect(parse("basis=cy&from=&level=authority&level=guideline&level=consensus").from).toBeNull();
    expect(isPolicyCitationDefault(parse("basis=cy&level=authority&level=guideline&level=consensus"))).toBe(false);
    expect(isPolicyCitationDefault(parse(`${spelled}&excl=1`))).toBe(false);
  });

  it("a submitted form is taken as-is: no level ticked means every level, not the default", () => {
    expect(parse("basis=cy").levels).toEqual([]);
    expect(parse("basis=cy").from).toBeNull();
    expect(parse("basis=cy&level=review&level=authority").levels).toEqual(["authority", "review"]);
    expect(isPolicyCitationDefault(parse("basis=cy"))).toBe(false);
  });

  it("drops what it does not know and keeps ranges in order", () => {
    const p = parse(
      "level=bogus&body=WHO&body=Nobody&pos=last&pos=senior&person=abc1234&person=x'--&basis=fy&from=2020&to=2010&cfrom=abc&cto=2025&sort=reviews&dsort=title&view=grid&excl=yes&page=-4",
    );
    expect(p).toMatchObject({
      levels: [],
      bodies: ["WHO"],
      positions: ["last"],
      people: ["abc1234"],
      basis: "fy",
      from: 2020,
      to: 2020,
      cfrom: null,
      cto: 2025,
      sort: "ranked",
      docSort: "recent",
      view: "publications",
      hideExcluded: false,
      page: 1,
    });
    expect(parse("basis=cy&excl=1").hideExcluded).toBe(true);
    expect(parse(`q=${"x".repeat(300)}`).q).toHaveLength(100);
  });

  it("takes the who-filter from the shared parser", () => {
    expect(parse("type=full_time_faculty&unit=dept:N1&unit=center:C9")).toMatchObject({
      types: ["full_time_faculty"],
      units: ["dept:N1", "center:C9"],
    });
  });

  it("person type: no `type` is full-time faculty whatever else is set, `type=any` or an empty submitted group every type", () => {
    expect(parse("basis=cy&unit=dept:N1").types).toEqual(["full_time_faculty"]);
    expect(parse("type=any&basis=cy").types).toEqual([]);
    expect(parse("type=&basis=cy").types).toEqual([]);
    expect(parse("type=&type=postdoc").types).toEqual(["postdoc"]);
    // The SQL follows: the default binds the type, every type has no type clause.
    expect(flat(policyScopeSql(parse("basis=cy"))).values).toEqual(["full_time_faculty"]);
    expect(flat(policyScopeSql(parse("type=any&basis=cy"))).text).not.toContain("role_category");
    // The query string always says which, so a tab, a pager or the download keeps the population.
    expect(new URLSearchParams(policyCitationQueryString(parse("basis=cy"), { page: 2 })).getAll("type")).toEqual(["full_time_faculty"]);
    expect(policyCitationQueryString(parse("type=any&basis=cy"))).toBe("type=any&basis=cy");
    expect(parse(policyCitationQueryString(parse("type=any&basis=cy"))).types).toEqual([]);
    // Every person type is a filter "Reset to defaults" clears; the default is not.
    expect(isPolicyCitationDefault(parse("view=people"))).toBe(true);
    expect(isPolicyCitationDefault({ ...parse(), types: [] })).toBe(false);
  });

  it("the who clause is the URL's selection alone: no viewer, and a stray `scope` param is ignored", () => {
    const p = parse("scope=dept:N9&unit=dept:N1");
    expect(p).not.toHaveProperty("scope");
    const { text, values } = flat(policyScopeSql(p));
    expect(text.match(/s\.dept_code IN \(\?\)/g)).toHaveLength(1);
    expect(values).toEqual(["full_time_faculty", "N1"]);
    // No unit in the URL: every unit, never "match nothing".
    const all = flat(policyScopeSql(parse()));
    expect(all.text).not.toMatch(/1 = 0|dept_code|center_membership/);
  });

  it("the query string round-trips, always carries basis, and carries page only when asked", () => {
    const p = parse("type=full_time_faculty&unit=div:N2&person=abc1234&pos=first&level=guideline&body=NICE&excl=1&basis=fy&from=2019&to=2024&cfrom=2023&view=documents&sort=recent&dsort=body&q=asthma");
    expect(parse(policyCitationQueryString(p))).toEqual(p);
    expect(policyCitationQueryString(parse())).toContain("basis=cy");
    // Any other change starts at page 1.
    expect(policyCitationQueryString(parse("basis=cy&page=4"))).not.toContain("page=");
    expect(policyCitationQueryString(parse(), { page: 4 })).toContain("page=4");
  });
});

describe("ranked sort", () => {
  const row = (pmid: string, a: number, g: number, c: number, r: number, year = 2020, latest = 2024): PubCounts => ({
    pmid,
    authority: a,
    guideline: g,
    consensus: c,
    review: r,
    year,
    latest,
  });

  it("authority first, then guidelines, then consensus, then reviews: a lower level only breaks a tie", () => {
    const rows = [
      row("reviews", 0, 0, 0, 500),
      row("consensus", 0, 0, 9, 0),
      row("guidelines", 0, 3, 0, 0),
      row("one-authority", 1, 0, 0, 0),
      row("authority-and-guideline", 1, 1, 0, 0),
      row("two-authorities", 2, 0, 0, 0),
    ];
    expect(sortPublications(rows, "ranked").map((r) => r.pmid)).toEqual([
      "two-authorities",
      "authority-and-guideline",
      "one-authority",
      "guidelines",
      "consensus",
      "reviews",
    ]);
    expect(compareRanked(rows[0], rows[1])).toBeGreaterThan(0);
  });

  it("a full tie goes to the newer publication, then the PMID", () => {
    const rows = [row("2", 1, 2, 0, 4, 2015), row("3", 1, 2, 0, 4, 2021), row("1", 1, 2, 0, 4, 2015)];
    expect(sortPublications(rows, "ranked").map((r) => r.pmid)).toEqual(["3", "1", "2"]);
  });

  it("the other sorts lead with their column and fall back to the ranked order", () => {
    const rows = [row("a", 5, 1, 0, 1, 2010, 2019), row("b", 0, 9, 0, 2, 2022, 2026), row("c", 1, 9, 0, 80, 2018, 2021)];
    expect(sortPublications(rows, "guidelines").map((r) => r.pmid)).toEqual(["c", "b", "a"]);
    expect(sortPublications(rows, "recent").map((r) => r.pmid)).toEqual(["b", "c", "a"]);
    expect(sortPublications(rows, "year").map((r) => r.pmid)).toEqual(["b", "c", "a"]);
  });

  it("Type picks what is listed; the rail's counts cover every type", () => {
    const rows = [row("a", 1, 0, 0, 3), row("b", 0, 2, 0, 0), row("c", 0, 0, 0, 7), row("d", 1, 1, 0, 0)];
    expect(listedAt(rows, ["authority", "guideline"]).map((r) => r.pmid)).toEqual(["a", "b", "d"]);
    expect(listedAt(rows, ["review"]).map((r) => r.pmid)).toEqual(["a", "c"]);
    expect(listedAt(rows, [])).toHaveLength(4);
    // One count per type; no "either".
    expect(papersByLevel(rows)).toEqual({ authority: 2, guideline: 2, consensus: 0, review: 2 });
  });
});

describe("where the per-publication counts come from", () => {
  const ROLLUP =
    "(SELECT pmid, latest_citing_year AS latest, authority_count AS authority, guideline_count AS guideline, consensus_count AS consensus, review_count AS review FROM publication WHERE authority_count > 0 OR guideline_count > 0 OR consensus_count > 0 OR review_count > 0) x";
  // The live aggregate: links and documents only, the document filters inside.
  const LIVE =
    /^\(SELECT l\.pmid, MAX\(d\.year\) AS latest, COUNT\(DISTINCT CASE WHEN d\.level = \? THEN d\.dedup_key END\) AS authority, .*? FROM publication_citing_document l JOIN citing_document d ON d\.id = l\.citing_document_id WHERE d\.level IN \(\?,\?,\?,\?\) .*GROUP BY l\.pmid\) x$/;
  const source = (qs: string) => flat(citedSql({ ...parse(qs) }));

  it("no filter on the documents: the rollup columns on publication, no link table", () => {
    for (const qs of ["", "basis=cy", "basis=fy&from=2020&to=2024&level=review&pos=first&person=abc1234&type=full_time_faculty&unit=dept:N1"]) {
      expect(source(qs).text, qs).toBe(ROLLUP);
      expect(source(qs).values).toEqual([]);
    }
  });

  it("an issuing body or a citing-document year: the live aggregate, filtered inside", () => {
    const body = source("basis=cy&body=WHO");
    expect(body.text).toMatch(LIVE);
    expect(body.text).toContain("AND d.issuing_body IN (?)");
    expect(body.values).toContain("WHO");
    expect(source("basis=cy&cfrom=2020").text).toMatch(LIVE);
    expect(source("basis=cy&cfrom=2020").text).toContain("AND d.year >= ?");
    expect(source("basis=cy&cto=2024").text).toContain("AND d.year <= ?");
    for (const qs of ["basis=cy&body=WHO", "basis=cy&cto=2024"]) {
      expect(source(qs).text).not.toMatch(/publication_author|scholar|authority_count/);
      expect(source(qs).text).not.toContain("JSON_SEARCH");
    }
  });

  it("hiding excluded-study citations: the rollups cannot answer, so the live aggregate, the links tested inside", () => {
    const excl = source("basis=cy&excl=1");
    expect(excl.text).toMatch(LIVE);
    expect(excl.text).toContain(
      "AND COALESCE(JSON_LENGTH(JSON_SEARCH(LOWER(CAST(l.locations AS CHAR)), 'all', '%excluded%', NULL, '$[*].label')) = JSON_LENGTH(l.locations), 0) = 0 GROUP BY l.pmid",
    );
    expect(excl.text).not.toMatch(/authority_count/);
  });
});

describe("query shape: counts per publication first, people attached afterwards", () => {
  const P = { ...parse("type=any&basis=fy&from=2020&to=2024&level=guideline&pos=first&person=abc1234") };

  it("publications: one pass, every level, grouped on the publication key, counts read off the rollup", async () => {
    await loadPublicationCounts(P);
    expect(h.queryRaw).toHaveBeenCalledTimes(1);
    const { text } = call(0);
    expect(text.trim()).toBe(
      "SELECT STRAIGHT_JOIN p.pmid AS pmid, MAX(p.year) AS year, MAX(p.latest_citing_year) AS latest, MAX(p.authority_count) AS authority, MAX(p.guideline_count) AS guideline, MAX(p.consensus_count) AS consensus, MAX(p.review_count) AS review FROM publication p JOIN publication_author pa ON pa.pmid = p.pmid JOIN scholar s ON s.cwid = pa.cwid WHERE (p.authority_count > 0 OR p.guideline_count > 0 OR p.consensus_count > 0 OR p.review_count > 0) AND pa.is_confirmed = 1 AND s.deleted_at IS NULL AND s.status = 'active' AND s.cwid IN (?) AND (pa.is_first = 1) AND YEAR(DATE_ADD(p.date_added_to_entrez, INTERVAL 6 MONTH)) BETWEEN ? AND ? GROUP BY p.pmid",
    );
    expect(text).not.toMatch(/DISTINCT|EXISTS|publication_citing_document/);
  });

  it("publications with a document filter: the live aggregate, grouped on its key", async () => {
    await loadPublicationCounts({ ...P, bodies: ["WHO"] });
    const { text } = call(0);
    expect(text.trim()).toMatch(
      /^SELECT STRAIGHT_JOIN x\.pmid AS pmid, MAX\(p\.year\) AS year, MAX\(x\.latest\) AS latest, MAX\(x\.authority\) AS authority, MAX\(x\.guideline\) AS guideline, MAX\(x\.consensus\) AS consensus, MAX\(x\.review\) AS review FROM \(SELECT l\.pmid, .* AND d\.issuing_body IN \(\?\) GROUP BY l\.pmid\) x JOIN publication p ON p\.pmid = x\.pmid JOIN publication_author pa ON pa\.pmid = x\.pmid JOIN scholar s ON s\.cwid = pa\.cwid WHERE pa\.is_confirmed = 1 .* GROUP BY x\.pmid$/,
    );
    expect(text).not.toMatch(/authority_count|SELECT STRAIGHT_JOIN DISTINCT/);
  });

  it("the rail's Type counts and the listing come from that one pass, whatever Type is ticked", async () => {
    const pub = (pmid: string, a: number, g: number, r: number) => ({ pmid, year: 2020, latest: 2024, authority: a, guideline: g, consensus: 0, review: r });
    h.queryRaw
      .mockResolvedValueOnce([pub("1", 1, 0, 2), pub("2", 0, 3, 0), pub("3", 0, 0, 9)]) // publications
      .mockResolvedValueOnce([]) // people
      .mockResolvedValue([]); // details
    const data = await loadPolicyCitations({ ...parse() }, 100);
    expect(data.levelPapers).toEqual({ authority: 1, guideline: 1, consensus: 0, review: 2 });
    // The default levels leave the review-only paper out of the listing.
    expect(data.pubTotal).toBe(2);
    expect(data.pubMatched).toBe(2);
    // The header's aside: what the listing would hold with reviews ticked too.
    expect(data.withReviews).toBe(3);
    expect(data.pubs.map((r) => r.pmid)).toEqual(["1", "2"]);
    // Publications + people, then authors + bodies for the listed rows: no second
    // pass over x, and no query of their own for the rail's counts.
    expect(h.queryRaw).toHaveBeenCalledTimes(4);

    // A facet does not count its own selection: one type ticked, the same counts.
    h.queryRaw
      .mockReset()
      .mockResolvedValueOnce([pub("1", 1, 0, 2), pub("2", 0, 3, 0), pub("3", 0, 0, 9)])
      .mockResolvedValue([]);
    const one = await loadPolicyCitations({ ...parse("basis=cy&level=guideline") }, 100);
    expect(one.levelPapers).toEqual(data.levelPapers);
    expect(one.pubTotal).toBe(1);
    expect(one.withReviews).toBe(3);
    // Reviews already listed: nothing to add.
    h.queryRaw
      .mockReset()
      .mockResolvedValueOnce([pub("1", 1, 0, 2), pub("2", 0, 3, 0), pub("3", 0, 0, 9)])
      .mockResolvedValue([]);
    const all = await loadPolicyCitations({ ...parse("basis=cy") }, 100);
    expect(all.withReviews).toBe(all.pubTotal);
  });

  it("the rail's Type counts are read off the rollup columns, under the who-filters, with no link table", async () => {
    await loadPolicyCitations(
      { ...parse("basis=cy&level=guideline&unit=dept:N2&type=full_time_faculty&person=abc1234&pos=last") },
      0,
    );
    // The pass the counts are folded from: each who-filter, and nothing about the viewer.
    const { text, values } = call(0);
    expect(text).toMatch(/^ ?SELECT STRAIGHT_JOIN p\.pmid AS pmid, .*MAX\(p\.authority_count\) AS authority, MAX\(p\.guideline_count\) AS guideline, MAX\(p\.consensus_count\) AS consensus, MAX\(p\.review_count\) AS review FROM publication p JOIN publication_author pa/);
    expect(text).not.toMatch(/publication_citing_document|citing_document/);
    expect(text.match(/s\.dept_code IN \(\?\)/g)).toHaveLength(1);
    expect(text).toContain("AND (pa.is_last = 1)");
    expect(values).toEqual(expect.arrayContaining(["N2", "full_time_faculty", "abc1234"]));
    // The facet's own selection is not in the query at all.
    expect(values).not.toContain("guideline");
    // No unit filter: every unit.
    h.queryRaw.mockClear();
    await loadPolicyCitations({ ...parse() }, 0);
    expect(call(0).text).not.toMatch(/1 = 0|dept_code/);
  });

  it("pages: `limit` rows from `offset`, details loaded for those rows only", async () => {
    const pub = (pmid: string, a: number) => ({ pmid, year: 2021, latest: 2024, authority: a, guideline: 0, consensus: 0, review: 0 });
    h.queryRaw.mockResolvedValueOnce([pub("1", 5), pub("2", 4), pub("3", 3), pub("4", 2), pub("5", 1)]).mockResolvedValue([]);
    const data = await loadPolicyCitations({ ...parse() }, 2, 2);
    expect(data.pubTotal).toBe(5);
    expect(data.pubs.map((r) => r.pmid)).toEqual(["3", "4"]);
    expect(call(2).values).toEqual(["3", "4"]);
  });

  it("the search narrows the listing, not the rail's counts: publications by one more filtered query, people in memory", async () => {
    const pub = (pmid: string) => ({ pmid, year: 2021, latest: 2024, authority: 1, guideline: 0, consensus: 0, review: 0 });
    const who = (cwid: string, preferred_name: string) => ({ cwid, preferred_name, primary_department: null, role_category: null, primary_org_code: null, authority: 1n, guideline: 0n, consensus: 0n, review: 0n });
    const people = [who("abc1234", "Example Person"), who("def5678", "Another Sample")];
    h.queryRaw
      .mockResolvedValueOnce([pub("1"), pub("2"), pub("3")])
      .mockResolvedValueOnce(people)
      .mockResolvedValueOnce([{ pmid: "2" }, { pmid: "999" }]) // the search; 999 is not listed
      .mockResolvedValue([]);
    const p = { ...parse("basis=cy&unit=dept:N1&q=50%25_off") };
    const data = await loadPolicyCitations(p, 50);
    expect(data.levelPapers.authority).toBe(3);
    expect(data.pubTotal).toBe(3);
    expect(data.pubMatched).toBe(1);
    expect(data.pubs.map((r) => r.pmid)).toEqual(["2"]);
    expect(data.people).toHaveLength(2);
    const { text, values } = call(2);
    expect(text.trim()).toMatch(
      /^SELECT STRAIGHT_JOIN p\.pmid FROM publication p JOIN publication_author pa ON pa\.pmid = p\.pmid JOIN scholar s ON s\.cwid = pa\.cwid WHERE \(p\.authority_count > 0 OR .*\) AND pa\.is_confirmed = 1 .* AND \(p\.pmid = \? OR p\.title LIKE \? OR s\.preferred_name LIKE \?\) GROUP BY p\.pmid$/,
    );
    // The unit filter is in the search too, and LIKE wildcards in the text are literal.
    expect(values).toEqual(expect.arrayContaining(["N1", "50%_off", "%50\\%\\_off%"]));

    // On the By person tab the same box filters people by name or CWID, with no query.
    h.queryRaw.mockReset().mockResolvedValueOnce([pub("1")]).mockResolvedValueOnce(people).mockResolvedValue([]);
    const byPerson = await loadPolicyCitations({ ...parse("basis=cy&view=people&q=SAMPLE") }, 0);
    expect(byPerson.people.map((r) => r.cwid)).toEqual(["def5678"]);
    expect(byPerson.pubMatched).toBe(1);
    expect(h.queryRaw).toHaveBeenCalledTimes(2);
    expect((await searchPublications({ ...parse() }, "x")).size).toBe(0);
    expect(call(2).text).not.toContain("1 = 0");
  });

  it("people: x joined to authorships, papers counted per level, the person filter left out", async () => {
    h.queryRaw.mockResolvedValue([
      { cwid: "abc1234", preferred_name: "Example Person", primary_department: null, role_category: null, primary_org_code: null, authority: 0n, guideline: 2n, consensus: 0n, review: 1n },
      { cwid: "def5678", preferred_name: "Another Person", primary_department: null, role_category: null, primary_org_code: null, authority: 1n, guideline: 0n, consensus: 0n, review: 0n },
    ]);
    const people = await loadPersonCounts(P);
    expect(people.map((r) => [r.cwid, r.authority, r.guideline])).toEqual([
      ["def5678", 1, 0],
      ["abc1234", 0, 2],
    ]);
    const { text, values } = call(0);
    expect(text).toContain("COUNT(CASE WHEN x.authority > 0 THEN 1 END) AS authority");
    expect(text.trim()).toMatch(/^SELECT STRAIGHT_JOIN s\.cwid/);
    expect(text).toMatch(/\) x JOIN publication p ON p\.pmid = x\.pmid JOIN publication_author pa ON pa\.pmid = x\.pmid JOIN scholar s ON s\.cwid = pa\.cwid WHERE pa\.is_confirmed = 1/);
    expect(values).not.toContain("abc1234");
  });

  it("citing documents: driven from the documents, never the reviews, the who clause behind an EXISTS", async () => {
    await loadDocLinks({ ...P, units: ["dept:N1"], bodies: ["WHO"], hideExcluded: true });
    expect(h.queryRaw).toHaveBeenCalledTimes(1);
    const { text, values } = call(0);
    expect(text.trim()).toMatch(
      /^SELECT STRAIGHT_JOIN d\.id, d\.dedup_key, d\.level, d\.year, d\.issuing_body, CASE WHEN d\.level = 'authority' THEN d\.title END AS title, l\.pmid FROM citing_document d JOIN publication_citing_document l ON l\.citing_document_id = d\.id JOIN publication p ON p\.pmid = l\.pmid WHERE d\.level IN \(\?,\?,\?\) AND d\.issuing_body IN \(\?\) AND COALESCE\(JSON_LENGTH\(JSON_SEARCH\(.*\) = 0 AND YEAR\(DATE_ADD\(p\.date_added_to_entrez, INTERVAL 6 MONTH\)\) BETWEEN \? AND \? AND EXISTS \(SELECT 1 FROM publication_author pa JOIN scholar s ON s\.cwid = pa\.cwid WHERE pa\.pmid = l\.pmid AND .*\)$/,
    );
    expect(text).not.toMatch(/guideline_count|JOIN publication_author pa ON/);
    expect(values.slice(0, 3)).toEqual(["authority", "guideline", "consensus"]);
    expect(values).not.toContain("review");
    expect(values).toEqual(expect.arrayContaining(["N1", "WHO", "abc1234"]));
  });
});

describe("access: open to every unit, landing on your own", () => {
  it("no viewer narrows the who clause: a unit administrator's own units are not in it", async () => {
    h.manageable.mockResolvedValue(units({ departments: [{ code: "N1" }], centers: [{ code: "C7" }] }));
    // Someone else's department in the URL is simply that department.
    const { text, values } = flat(policyScopeSql(parse("unit=dept:N2")));
    expect(text.match(/s\.dept_code IN \(\?\)/g)).toHaveLength(1);
    expect(values).toEqual(["full_time_faculty", "N2"]);
    expect(text).not.toContain("center_membership");
    // The Person facet's query (no `person` filter) keeps the unit filter.
    const facet = flat(policyScopeSql({ ...parse("unit=dept:N2"), people: ["zzz9999"] }, { people: false }));
    expect(facet.values).toEqual(["full_time_faculty", "N2"]);
    expect(h.manageable).not.toHaveBeenCalled();
  });

  it("the page gate is the Everyone gate: a site-wide role, or any unit administered", async () => {
    expect(await canViewPolicyCitationsReport(SUPER)).toBe(true);
    expect(await canViewPolicyCitationsReport({ ...ADMIN, isDeveloper: true })).toBe(true);
    expect(await canViewPolicyCitationsReport({ ...ADMIN, isCommsSteward: true })).toBe(true);
    expect(h.manageable).not.toHaveBeenCalled();
    expect(await canViewPolicyCitationsReport(ADMIN)).toBe(false);
    // A core administrator holds a console role, so the report is theirs too.
    h.manageable.mockResolvedValue(units({ cores: [{ code: "K1" }] }));
    expect(await canViewPolicyCitationsReport(ADMIN)).toBe(true);
    h.manageable.mockResolvedValue(units({ institutions: [{ code: "Q1" }] }));
    expect(await canViewPolicyCitationsReport(ADMIN)).toBe(true);
    const def = REPORTS["24"];
    expect(def.gate === "admin" && def.canView).toBe(canViewPolicyCitationsReport);
    expect(def.gate === "admin" && def.landing).toBe(policyCitationLanding);
  });

  it("the bare-URL landing: the report's defaults with `unit` set to every unit the viewer administers", async () => {
    // One unit.
    h.manageable.mockResolvedValue(units({ departments: [{ code: "N1" }] }));
    const one = await policyCitationLanding(ADMIN);
    expect(one).toBe("type=full_time_faculty&unit=dept%3AN1&level=authority&level=guideline&level=consensus&basis=cy&from=2020");
    // It is the bare URL's own defaults, plus the unit filter, and nothing else.
    expect(parse(one!)).toEqual({ ...parse(), units: ["dept:N1"] });

    // Several grants of the OR'd kinds: all of them together, one OR group.
    h.manageable.mockResolvedValue(
      units({ departments: [{ code: "N1" }], divisions: [{ code: "N5" }], centers: [{ code: "C7" }] }),
    );
    const many = parse((await policyCitationLanding(ADMIN))!);
    expect(many.units).toEqual(["dept:N1", "div:N5", "center:C7"]);
    const { text, values } = flat(policyScopeSql(many));
    expect(text).toMatch(/AND \(s\.dept_code IN \(\?\) OR .*\)/);
    expect(values).toEqual(expect.arrayContaining(["N1", "N5", "C7"]));

    // Institutions AND with the other units, so a viewer holding both kinds
    // has no "any of mine" selection: no landing (all of WCM).
    h.manageable.mockResolvedValue(
      units({ departments: [{ code: "N1" }], institutions: [{ code: "Q1" }, { code: "Q2" }] }),
    );
    expect(await policyCitationLanding(ADMIN)).toBeNull();

    // An institution grant alone.
    h.manageable.mockResolvedValue(units({ institutions: [{ code: "Q1" }] }));
    expect(parse((await policyCitationLanding(ADMIN))!).units).toEqual(["inst:Q1"]);
  });

  it("no units, no landing: a superuser, a comms steward, and someone who administers nothing", async () => {
    h.manageable.mockResolvedValue(units({ departments: [{ code: "N1" }] }));
    expect(await policyCitationLanding(SUPER)).toBeNull();
    expect(await policyCitationLanding({ ...ADMIN, isCommsSteward: true })).toBeNull();
    expect(h.manageable).not.toHaveBeenCalled();
    h.manageable.mockResolvedValue(units({ cores: [{ code: "K1" }] }));
    expect(await policyCitationLanding(ADMIN)).toBeNull();
  });

  it("only a truly bare URL lands: a query string, an explicit view or a link from elsewhere is taken as it is", async () => {
    h.manageable.mockResolvedValue(units({ departments: [{ code: "N1" }] }));
    const def = REPORTS["24"];
    const at = (qs: string) => reportLandingHref(def, "/edit/reports/policy-citations", new URLSearchParams(qs), ADMIN as never);
    expect(await at("")).toBe(
      "/edit/reports/policy-citations?type=full_time_faculty&unit=dept%3AN1&level=authority&level=guideline&level=consensus&basis=cy&from=2020",
    );
    // "Reset to defaults" (the body's link): the defaults over every unit, and it stays there.
    expect(await at("view=publications")).toBeNull();
    expect(parse("view=publications")).toEqual(parse());
    expect(parse("view=publications").units).toEqual([]);
    // Removing the unit chip, another unit, a person link from Bibliometrics, the landed URL itself.
    for (const qs of ["basis=cy", "unit=dept%3AN2&basis=cy", "person=abc1234&basis=cy", "page=2", "unit=dept%3AN1&basis=cy&from=2020"]) {
      expect(await at(qs), qs).toBeNull();
    }
    // Never asked for a viewer the URL already answers.
    expect(h.manageable).toHaveBeenCalledTimes(1);
    // A superuser's bare URL renders as it is.
    expect(await reportLandingHref(def, "/edit/reports/policy-citations", new URLSearchParams(), SUPER as never)).toBeNull();
  });

  it("the download route is open to every unit and still refuses someone who cannot open the report", async () => {
    h.session.mockResolvedValue(null);
    const url = "http://localhost/api/edit/reports/policy-citations?unit=dept:N2&level=review";
    expect((await GET(new Request(url))).status).toBe(401);

    h.session.mockResolvedValue(ADMIN);
    expect((await GET(new Request(url))).status).toBe(403);
    expect(h.queryRaw).not.toHaveBeenCalled();

    h.manageable.mockResolvedValue(units({ divisions: [{ code: "N5" }] }));
    const res = await GET(new Request(url));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    // Both aggregate queries (publications, people) carry the URL's unit and not the viewer's division.
    expect(h.queryRaw).toHaveBeenCalledTimes(2);
    for (const n of [0, 1]) {
      const { text, values } = call(n);
      expect(text).toContain("s.dept_code IN (?)");
      expect(text).not.toContain("s.div_code IN");
      expect(values).toContain("N2");
      expect(values).not.toContain("N5");
    }

    // With publications to list: the author chips and the Citations sheet are not narrowed either.
    h.queryRaw
      .mockReset()
      .mockResolvedValueOnce([{ pmid: "111", year: 2021, latest: 2024, authority: 0, guideline: 0, consensus: 0, review: 2 }])
      .mockResolvedValue([]);
    expect((await GET(new Request(url))).status).toBe(200);
    // Publications, people, authors, bodies, citation pairs.
    expect(h.queryRaw).toHaveBeenCalledTimes(5);
    for (const n of [0, 1, 2, 3, 4]) expect(call(n).values, String(n)).not.toContain("N5");
    expect(call(2).text).not.toMatch(/dept_code|div_code/);
    expect(call(4).values).toEqual(expect.arrayContaining(["N2", "111"]));

    // No unit in the URL: every unit, for a unit administrator too.
    h.queryRaw.mockReset().mockResolvedValue([]);
    expect((await GET(new Request("http://localhost/api/edit/reports/policy-citations?basis=cy"))).status).toBe(200);
    for (const n of [0, 1]) expect(call(n).text).not.toMatch(/1 = 0|dept_code|div_code/);
  });

  it("the route's lists: the same gate and filters, one page of rows as JSON, and a 400 for a list it does not have", async () => {
    const get = (qs: string) => GET(new Request(`http://localhost/api/edit/reports/policy-citations?${qs}`));
    h.session.mockResolvedValue(null);
    expect((await get("list=papers")).status).toBe(401);
    h.session.mockResolvedValue(ADMIN);
    expect((await get("list=papers")).status).toBe(403);
    h.session.mockResolvedValue(SUPER);
    for (const bad of ["list=people", "list=", "list=reviews", "list=reviews&pmid=1%3Bx", "list=doc-papers"]) {
      expect((await get(bad)).status, bad).toBe(400);
    }
    expect(h.queryRaw).not.toHaveBeenCalled();

    const json = async (qs: string, ...results: unknown[][]) => {
      h.queryRaw.mockReset();
      for (const r of results) h.queryRaw.mockResolvedValueOnce(r);
      h.queryRaw.mockResolvedValue([]);
      const res = await get(qs);
      expect(res.status, qs).toBe(200);
      expect(res.headers.get("content-type"), qs).toContain("application/json");
      expect(res.headers.get("cache-control"), qs).toBe("no-store");
      return (await res.json()) as { total: number; pageSize: number; rows: Record<string, unknown>[] };
    };
    const author = (pmid: string) => ({ pmid, title: `Paper ${pmid}`, journal: "Journal of Examples", journal_abbrev: null, doi: null, cwid: "abc1001", preferred_name: "Example Person", role_category: null, is_first: 1, is_last: 0 });

    // A By person count: that person's papers cited at that type, in the ranked order.
    const papers = await json(
      "unit=dept:N2&person=abc1001&level=guideline&list=papers",
      [
        { pmid: "111", year: 2021, latest: 2024, authority: 0, guideline: 1, consensus: 0, review: 2 },
        { pmid: "222", year: 2019, latest: 2023, authority: 0, guideline: 0, consensus: 0, review: 1 },
        { pmid: "333", year: 2018, latest: 2023, authority: 1, guideline: 3, consensus: 0, review: 0 },
      ],
      [author("111"), author("333")],
    );
    expect(papers).toEqual({
      total: 2,
      pageSize: 50,
      rows: [
        { kind: "pub", id: "333", title: "Paper 333", journal: "Journal of Examples", year: 2018 },
        { kind: "pub", id: "111", title: "Paper 111", journal: "Journal of Examples", year: 2021 },
      ],
    });
    expect(h.queryRaw).toHaveBeenCalledTimes(2);
    expect(call(0).values).toEqual(expect.arrayContaining(["N2", "abc1001"]));
    // No row names a person.
    expect(JSON.stringify(papers)).not.toMatch(/abc1001|Example Person/);

    // "The newest 20 of M systematic reviews": every review, not the row's first few.
    const cite = (id: number, level: string) => ({ pmid: "111", id, dedup_key: `k${id}`, level, title: `Citing ${id}`, year: 2020 + id, url: `https://pubmed.ncbi.nlm.nih.gov/${600 + id}/`, issuing_body: null, authors: null, journal: "Journal of Examples", journal_abbrev: "J Ex", volume: null, issue: null, pages: null, doi: null, publisher: null, source: "pubmed", external_id: String(600 + id), locations: null });
    const reviews = await json("unit=dept:N2&list=reviews&pmid=111", [cite(3, "review"), cite(2, "guideline"), cite(1, "review")]);
    expect(reviews).toEqual({
      total: 2,
      pageSize: 50,
      rows: [
        { kind: "doc", id: "3", title: "Citing 3", href: "https://pubmed.ncbi.nlm.nih.gov/603/", meta: "J Ex · 2023 · PMID 603" },
        { kind: "doc", id: "1", title: "Citing 1", href: "https://pubmed.ncbi.nlm.nih.gov/601/", meta: "J Ex · 2021 · PMID 601" },
      ],
    });
    expect(call(0).values).toEqual(expect.arrayContaining(["111", "N2"]));
    expect(call(0).values).not.toContain(REVIEWS_SHOWN);
    expect(call(0).text).toContain("EXISTS (SELECT 1 FROM publication_author pa");

    // A By citing document row's papers: the row's own pass over the links, then its papers, newest first.
    const link = (id: number, pmid: string) => ({ id, dedup_key: `k${id}`, level: "guideline", year: 2024, issuing_body: null, title: null, pmid });
    const ofDoc = await json(
      "unit=dept:N2&list=doc-papers&doc=k1",
      [link(1, "111"), link(1, "222"), link(2, "333")],
      [
        { pmid: "111", title: "Paper 111", journal: "Journal of Examples", year: 2019 },
        { pmid: "222", title: "Paper 222", journal: null, year: 2022 },
      ],
    );
    expect(ofDoc).toEqual({
      total: 2,
      pageSize: 50,
      rows: [
        { kind: "pub", id: "222", title: "Paper 222", journal: null, year: 2022 },
        { kind: "pub", id: "111", title: "Paper 111", journal: "Journal of Examples", year: 2019 },
      ],
    });
    expect(call(1).values).toEqual(expect.arrayContaining(["111", "222", "N2"]));
    expect(call(1).values).not.toContain("333");
    // A key the listing does not have: nothing, and no second query.
    expect((await json("list=doc-papers&doc=nope", [link(1, "111")])).total).toBe(0);
    expect(h.queryRaw).toHaveBeenCalledTimes(1);
  });

  it("the download's People sheet lists everyone past the 50-scholar cap, for a unit administrator outside their own units too", async () => {
    const over = SCHOLAR_EXPORT_CAP + 1;
    const person = (i: number) => ({
      cwid: `abc${1000 + i}`,
      preferred_name: `Example Person ${i}`,
      primary_department: null,
      role_category: null,
      primary_org_code: null,
      authority: 1n,
      guideline: 0n,
      consensus: 0n,
      review: 0n,
    });
    const download = async (qs: string) => {
      h.queryRaw
        .mockReset()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce(Array.from({ length: over }, (_, i) => person(i)))
        .mockResolvedValue([]);
      const res = await GET(new Request(`http://localhost/api/edit/reports/policy-citations?${qs}`));
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(await res.arrayBuffer());
      const criteria = Object.fromEntries(
        wb.getWorksheet("Criteria")!.getSheetValues().slice(2).map((r) => (r as unknown[]).slice(1, 3)),
      );
      return { rows: wb.getWorksheet("People")!.rowCount, note: String(criteria["People sheet"]) };
    };
    h.session.mockResolvedValue(ADMIN);
    h.manageable.mockResolvedValue(units({ departments: [{ code: "N1" }] }));
    // Every unit, another unit, their own unit: everyone, more than the cap (the owner, 2026-11-30).
    for (const qs of ["basis=cy", "basis=cy&unit=dept:N2", "basis=cy&unit=dept:N1"]) {
      const got = await download(qs);
      expect(got.rows, qs).toBe(over + 1);
      expect(got.note, qs).toContain(`Lists all ${over} people`);
      expect(got.note, qs).not.toContain("Left out");
    }
    // A superuser: everyone, whatever the selection.
    h.session.mockResolvedValue(SUPER);
    expect((await download("basis=cy")).rows).toBe(over + 1);
  });

  it("the Citations sheet's query: the listed publications re-tested against the filters, the ticked levels, capped", async () => {
    const pubs = [
      { pmid: "222", title: "Second <i>paper</i>" },
      { pmid: "111", title: "First paper" },
    ];
    const pair = (pmid: string, level: string, dedup_key: string, over: Record<string, unknown> = {}) => ({
      pmid,
      dedup_key,
      level,
      issuing_body: null,
      title: `Document ${dedup_key}`,
      authors: null,
      journal: null,
      volume: null,
      issue: null,
      pages: null,
      publisher: null,
      year: 2024,
      doi: null,
      url: `https://example.org/${dedup_key}`,
      locations: null,
      first_seen_at: new Date("2026-11-25T03:00:00Z"),
      ...over,
    });
    h.queryRaw.mockResolvedValue([
      pair("111", "authority", "a", { issuing_body: "WHO", publisher: "Geneva: World Health Organization; 2024 Jan.", locations: JSON.stringify([{ url: "https://www.ncbi.nlm.nih.gov/books/NBK000003/", label: "Chapter 4" }, { url: "https://www.ncbi.nlm.nih.gov/books/NBK000004/", label: "Annex 1" }]) }),
      pair("222", "guideline", "g"),
      pair("222", "guideline", "g"), // the same guideline in a second journal
      pair("111", "guideline", "g", { authors: "Doe J, Roe R", journal: "Example J", volume: "12", issue: "3", pages: "45-67", doi: "10.1000/example" }),
      pair("222", "review", "r"),
    ]);
    const p = { ...parse("basis=cy&unit=dept:N1&level=authority&level=guideline&excl=1") };
    const { rows, more } = await loadCitationPairs(p, pubs);
    expect(more).toBe(false);
    // The Publications sheet's order, then level; one row per paper and document.
    expect(rows.map((r) => [r.pmid, r.level, r.title])).toEqual([
      ["222", "guideline", "Document g"],
      ["222", "review", "Document r"],
      ["111", "authority", "Document a"],
      ["111", "guideline", "Document g"],
    ]);
    expect(rows[2]).toMatchObject({
      pubTitle: "First paper",
      body: "WHO",
      authors: null,
      source: "Geneva: World Health Organization; 2024 Jan.",
      where: "Chapter 4; Annex 1",
      url: "https://example.org/a",
      firstSeen: "2026-11-25",
    });
    expect(rows[3]).toMatchObject({ authors: "Doe J, Roe R", source: "Example J, 12(3):45-67", doi: "10.1000/example" });
    // A journal with no volume, issue or pages: the journal alone.
    expect(rows[0]).toMatchObject({ source: null, doi: null });
    const { text, values } = call(0);
    expect(text).toMatch(
      /FROM \(SELECT p\.pmid FROM publication p WHERE p\.pmid IN \(\?,\?\) AND EXISTS \(SELECT 1 FROM publication_author pa JOIN scholar s ON s\.cwid = pa\.cwid WHERE pa\.pmid = p\.pmid AND .*s\.dept_code IN \(\?\).*\)\) ok JOIN publication_citing_document l ON l\.pmid = ok\.pmid JOIN citing_document d ON d\.id = l\.citing_document_id WHERE d\.level IN \(\?,\?\) .*JSON_SEARCH.* ORDER BY FIELD\(d\.level, 'authority', 'guideline', 'consensus', 'review'\), ok\.pmid, d\.year DESC, d\.id LIMIT \?$/,
    );
    expect(values).toEqual(expect.arrayContaining(["222", "111", "N1", "authority", "guideline", POLICY_CITATIONS_CAP + 1]));
    expect(values).not.toContain("review");

    // One row past the cap comes back: cut, and said so.
    const cut = await loadCitationPairs(p, pubs, 2);
    expect(cut.rows).toHaveLength(2);
    expect(cut.more).toBe(true);
    // No publications listed: no query at all.
    h.queryRaw.mockClear();
    expect(await loadCitationPairs(p, [])).toEqual({ rows: [], more: false });
    expect(h.queryRaw).not.toHaveBeenCalled();
  });

  it("a unit is an ordinary chip that can be removed; there is no scope chip and no Access row", () => {
    const p = { ...parse("type=any&basis=cy&unit=dept:N1&unit=inst:Q1") };
    const labels = new Map([
      ["dept:N1", "Department of Examples"],
      ["inst:Q1", "Example Institution"],
    ]);
    const chips = policyCitationChips(p, labels);
    expect(chips).toEqual([
      { group: "Org unit", value: "Department of Examples", removeQuery: "type=any&unit=inst%3AQ1&basis=cy" },
      { group: "Primary institution", value: "Example Institution", removeQuery: "type=any&unit=dept%3AN1&basis=cy" },
    ]);
    // Removing the last unit leaves a URL that is not bare, so it does not land again.
    expect(policyCitationChips(parse("type=any&basis=cy&unit=dept:N1"), labels)[0].removeQuery).toBe("type=any&basis=cy");
    expect(policyCitationChips(parse("type=any&basis=cy"), labels)).toEqual([]);
    // The default person type is a chip; removing it is every type, said in the URL.
    expect(policyCitationChips(parse("basis=cy"), labels)).toEqual([
      { group: "Person type", value: "Full-time faculty", removeQuery: "type=any&basis=cy" },
    ]);
    const criteria = describePolicyCitationCriteria(p, new Date(0), labels);
    expect(criteria.map(([k]) => k)).not.toContain("Access");
    expect(criteria.flat().join(" ")).not.toMatch(/Limited to the units you administer/);
  });

  it("chips: several values of one filter are one chip, joined with '; ', removing the whole filter", () => {
    const p = { ...parse("basis=cy&type=full_time_faculty&type=postdoc&unit=dept:N1&unit=div:N2&level=guideline&level=review") };
    const labels = new Map([
      ["dept:N1", "Department of Examples"],
      ["div:N2", "Division of Samples"],
    ]);
    const chips = policyCitationChips(p, labels);
    expect(chips.filter((c) => c.group === "Person type")).toHaveLength(1);
    expect(chips.find((c) => c.group === "Person type")?.removeQuery).toBe(
      "type=any&unit=dept%3AN1&unit=div%3AN2&level=guideline&level=review&basis=cy",
    );
    expect(chips.find((c) => c.group === "Org unit")).toEqual({
      group: "Org unit",
      value: "Department of Examples; Division of Samples",
      removeQuery: "type=full_time_faculty&type=postdoc&level=guideline&level=review&basis=cy",
      n: 2,
    });
    // The phone's "Filters (N)" counts values, not chips: 2 types, 2 units, 2 document types.
    expect(citationActiveFilters(chips, p)).toBe(6);
    const levels = chips.filter((c) => c.group === "Citing document type");
    expect(levels).toHaveLength(1);
    expect(levels[0].value).toContain("; ");
    expect(levels[0].removeQuery).not.toContain("level=");
    // Every chip comes off; none says "selected" in place of the names.
    expect(chips.every((c) => c.removeQuery !== null && !/selected/.test(c.value))).toBe(true);
  });

  it("wording: the chips and the sort say type and health authorities, never level", () => {
    const p = { ...parse("basis=cy&level=guideline&body=WHO") };
    const chips = policyCitationChips(p);
    expect(chips).toContainEqual({ group: "Citing document type", value: "Clinical guidelines", removeQuery: "type=full_time_faculty&body=WHO&basis=cy" });
    expect(describePolicyCitationCriteria(p, new Date(0))).toContainEqual(["Order", "Health authorities first, then most documents"]);
    expect(JSON.stringify(chips.map((c) => [c.group, c.value]))).not.toMatch(/level/i);
  });
});

describe("de-dup by dedupKey", () => {
  it("keeps the first of each key, in order", () => {
    const docs = [
      { id: 1, dedupKey: "a" },
      { id: 2, dedupKey: "b" },
      { id: 3, dedupKey: "a" },
    ];
    expect(dedupeDocs(docs).map((d) => d.id)).toEqual([1, 2]);
  });

  it("a guideline printed in two journals is listed once; documents sort highest level first", async () => {
    const doc = (id: number, level: string, dedup_key: string, over: Record<string, unknown> = {}) => ({
      pmid: "12345",
      id,
      dedup_key,
      level,
      title: `Document ${id}`,
      year: 2024,
      url: `https://pubmed.ncbi.nlm.nih.gov/${id}/`,
      issuing_body: null,
      authors: "Example AB, Sample CD",
      journal: "Journal of Examples",
      journal_abbrev: "J Ex",
      volume: "83",
      issue: "4",
      pages: "500-510",
      doi: null,
      publisher: null,
      source: "pubmed",
      external_id: String(id),
      locations: null,
      ...over,
    });
    h.queryRaw.mockResolvedValue([
      doc(9, "review", "another paper's review", { pmid: "67890" }),
      doc(1, "review", "review 2024"),
      doc(2, "guideline", "same guideline 2024"),
      doc(3, "guideline", "same guideline 2024"),
      doc(4, "authority", "who report 2023", {
        source: "bookshelf",
        external_id: "NBK000001",
        issuing_body: "WHO",
        authors: null,
        journal: null,
        journal_abbrev: null,
        publisher: "Geneva: World Health Organization; 2023 Jan.",
        // MariaDB returns JSON as text through a raw query.
        locations: JSON.stringify([
          { url: "https://www.ncbi.nlm.nih.gov/books/NBK000002/", label: "Chapter 3" },
          { url: "https://example.org/elsewhere", label: "Not NCBI" },
        ]),
      }),
      doc(5, "unknown-level", "x"),
    ]);
    const byPmid = await loadCitingDocuments({ ...parse() }, ["12345"]);
    expect([...byPmid.keys()].sort()).toEqual(["12345", "67890"]);
    const docs = byPmid.get("12345")!;
    expect(docs.map((d) => d.id)).toEqual([4, 2, 1]);
    expect(docs[0]).toMatchObject({
      bookshelfId: "NBK000001",
      pmid: null,
      publisher: "Geneva: World Health Organization; 2023 Jan.",
      locations: [{ url: "https://www.ncbi.nlm.nih.gov/books/NBK000002/", label: "Chapter 3" }],
    });
    expect(docs[1]).toMatchObject({ pmid: "2", journal: "J Ex", cite: "2024;83(4):500-510" });
    expect(byPmid.get("67890")!.map((d) => d.id)).toEqual([9]);
  });

  it("one query for the page's rows, the filters tested again, reviews capped per paper", async () => {
    expect((await loadCitingDocuments({ ...parse() }, [])).size).toBe(0);
    expect(h.queryRaw).not.toHaveBeenCalled();
    await loadCitingDocuments({ ...parse("basis=cy&unit=dept:N1&excl=1&person=abc1234") }, ["111", "222"]);
    expect(h.queryRaw).toHaveBeenCalledTimes(1);
    const { text, values } = call(0);
    expect(text).toMatch(
      /ROW_NUMBER\(\) OVER \(PARTITION BY ok\.pmid, d\.level ORDER BY d\.year DESC, d\.id\) AS rn FROM \(SELECT p\.pmid FROM publication p WHERE p\.pmid IN \(\?,\?\) AND EXISTS \(SELECT 1 FROM publication_author pa JOIN scholar s ON s\.cwid = pa\.cwid WHERE pa\.pmid = p\.pmid AND .*s\.dept_code IN \(\?\).*\)\) ok JOIN publication_citing_document l ON l\.pmid = ok\.pmid JOIN citing_document d ON d\.id = l\.citing_document_id WHERE d\.level IN \(\?,\?,\?,\?\) .*JSON_SEARCH.*\) t WHERE t\.level <> 'review' OR t\.rn <= \? ORDER BY t\.year DESC, t\.id$/,
    );
    expect(values).toEqual(expect.arrayContaining(["111", "222", "N1", "abc1234", REVIEWS_SHOWN]));
    // No unit filter: every unit.
    await loadCitingDocuments({ ...parse() }, ["111"]);
    expect(call(1).text).not.toMatch(/1 = 0|dept_code/);
  });
});

describe("excluded-study citations", () => {
  const loc = (...labels: string[]) => labels.map((label) => ({ label }));

  it("a link is one when every location names an excluded-studies list, in any case", () => {
    expect(isExcludedStudyCitation(loc("Excluded Studies List"))).toBe(true);
    expect(isExcludedStudyCitation(loc("Appendix C. List of EXCLUDED studies", "excluded references"))).toBe(true);
    // Cited in a chapter as well: a real citation.
    expect(isExcludedStudyCitation(loc("Excluded Studies", "Chapter 3. Results"))).toBe(false);
    expect(isExcludedStudyCitation(loc("References"))).toBe(false);
    // No locations (every PubMed document): nothing says it was set aside.
    expect(isExcludedStudyCitation([])).toBe(false);
  });

  it("ticked, it is a chip that can be removed and a Criteria row; unticked, neither filter nor chip", () => {
    const on = { ...parse("basis=cy&excl=1") };
    expect(policyCitationChips(on)).toContainEqual({ group: "Excluded-study citations", value: "Hidden", removeQuery: "type=full_time_faculty&basis=cy" });
    expect(Object.fromEntries(describePolicyCitationCriteria(on, new Date(0)))["Excluded-study citations"]).toMatch(/^Hidden/);
    const off = { ...parse("basis=cy") };
    expect(policyCitationChips(off).map((c) => c.group)).not.toContain("Excluded-study citations");
    expect(Object.fromEntries(describePolicyCitationCriteria(off, new Date(0)))["Excluded-study citations"]).toBe("Counted");
  });

  it("how a document cites a paper, from its editions' locations", () => {
    const edition = (...labels: string[]) => ({ locations: loc(...labels) });
    expect(howCited([edition("Excluded Studies")])).toBe("listed as an excluded study.");
    expect(howCited([edition("Chapter 2"), edition("Chapter 2")])).toBe("cited in Chapter 2.");
    expect(howCited([edition("Evidence Summary", "Results")])).toBe("cited in Evidence Summary and Results.");
    expect(
      howCited([edition("Excluded Studies List"), edition("List of Excluded Studies"), edition("Report 1", "Report 2", "Report 3")]),
    ).toBe("listed as an excluded study in 2 editions, and cited in 3 chapters or sections.");
    expect(howCited([edition("Excluded Studies", "Results"), edition()])).toBe("cited in Results.");
    expect(howCited([edition()])).toBeNull();
  });
});

describe("editions", () => {
  it("the normalizer drops a trailing year or update phrase and folds case", () => {
    const same = [
      "Living Review of Example Treatments for Sample Pain",
      "Living Review of Example Treatments for Sample Pain: 2025 Update",
      "LIVING REVIEW OF EXAMPLE TREATMENTS FOR SAMPLE PAIN – Update 2019",
      "Living Review of Example  Treatments for Sample Pain: An Update",
      "Living Review of Example Treatments for Sample Pain (update)",
      "Living Review of Example Treatments for Sample Pain: Final Update.",
      "Living Review of Example Treatments for Sample Pain 2021",
      "Living review of example treatments for sample pain, 2022 Evidence Update",
    ];
    for (const t of same) expect(editionTitle(t), t).toBe("living review of example treatments for sample pain");
    // Only the tail goes: a year or "update" inside the title stays.
    expect(editionTitle("Update on 2020 Sample Guidance for Clinics")).toBe("update on 2020 sample guidance for clinics");
    expect(editionTitle("Sample Screening: An Updated Evidence Review")).toBe("sample screening: an updated evidence review");
    expect(editionTitle("Example Guidance, Part 2")).toBe("example guidance, part 2");
    expect(editionTitle("2020")).toBe("");
  });

  it("groups authority documents by body and normalized title, newest first; nothing else groups", () => {
    const d = (id: number, level: "authority" | "guideline", issuingBody: string | null, title: string, year: number | null) => ({
      id,
      level,
      issuingBody,
      title,
      year,
      dedupKey: `k${id}`,
    });
    const groups = groupEditions([
      d(1, "authority", "AHRQ", "Example Review: 2022 Update", 2022),
      d(2, "guideline", null, "Example Review", 2024),
      d(3, "authority", "AHRQ", "Example Review", 2021),
      d(4, "authority", "WHO", "Example Review: 2023 Update", 2023),
      d(5, "authority", "AHRQ", "Example Review: 2025 Update", 2025),
      d(6, "guideline", null, "Example Review", 2024),
      d(7, "authority", "AHRQ", "Another Example Review", null),
    ]);
    expect(groups.map((g) => g.map((x) => x.id))).toEqual([[5, 1, 3], [2], [4], [6], [7]]);
    expect(yearRange(2021, 2025)).toBe("2021–2025");
    expect(yearRange(2023, 2023)).toBe("2023");
    expect(yearRange(null, null)).toBe("");
  });
});

describe("by citing document", () => {
  const link = (id: number, pmid: string, over: Partial<DocLink> = {}): DocLink => ({
    id,
    dedupKey: `doc ${id}`,
    level: "guideline",
    year: 2024,
    issuingBody: null,
    title: null,
    pmid,
    ...over,
  });
  const authority = (id: number, pmid: string, title: string, year: number, issuingBody = "AHRQ") =>
    link(id, pmid, { level: "authority", issuingBody, title, year });
  const LINKS = [
    authority(1, "100", "Example Review", 2021),
    authority(2, "100", "Example Review: 2023 Update", 2023),
    authority(2, "200", "Example Review: 2023 Update", 2023),
    authority(3, "300", "A Different Report", 2022, "WHO"),
    link(4, "100"),
    // The same guideline printed in a second journal: one document.
    link(5, "200", { dedupKey: "doc 4" }),
    link(6, "100", { level: "consensus", year: 2020 }),
  ];

  it("one row per document, editions grouped, papers distinct over the editions", () => {
    const groups = groupDocLinks(LINKS);
    expect(groups.map((g) => [g.level, g.docs.map((d) => d.id), yearRange(g.yearMin, g.yearMax), g.pmids])).toEqual([
      ["authority", [2, 1], "2021–2023", ["100", "200"]],
      ["authority", [3], "2022", ["300"]],
      ["guideline", [4], "2024", ["100", "200"]],
      ["consensus", [6], "2020", ["100"]],
    ]);
    expect(sortDocGroups(groups, "recent").map((g) => g.docs[0].id)).toEqual([4, 2, 3, 6]);
    expect(sortDocGroups(groups, "papers").map((g) => g.docs[0].id)).toEqual([4, 2, 3, 6]);
    expect(sortDocGroups(groups, "body").map((g) => g.docs[0].id)).toEqual([2, 3, 4, 6]);
  });

  it("the rail's Issuing body counts: distinct papers per body, most first, health authority documents only", () => {
    // AHRQ: papers 100 and 200, over two editions, each paper once.
    expect(bodyPaperCounts(LINKS)).toEqual([
      { body: "AHRQ", papers: 2 },
      { body: "WHO", papers: 1 },
    ]);
    expect(bodyPaperCounts([link(4, "100"), authority(9, "100", "No body named", 2020, "")])).toEqual([]);
  });

  it("the Issuing body counts come from the tab's one filtered pass, with the body filter left out of it", async () => {
    const raw = LINKS.map((l) => ({ id: l.id, dedup_key: l.dedupKey, level: l.level, year: l.year, issuing_body: l.issuingBody, title: l.title, pmid: l.pmid }));
    h.queryRaw.mockResolvedValueOnce(raw);
    const p = {
      ...parse("basis=cy&body=WHO&excl=1&cfrom=2019&unit=dept:N2&type=full_time_faculty&person=abc1234&pos=first"),
    };
    const out = await loadPolicyDocuments(p);
    // No query of its own: one pass for the tab's count and the rail's counts.
    expect(h.queryRaw).toHaveBeenCalledTimes(1);
    const { text, values } = call(0);
    // Every who-filter, behind the EXISTS, never a join to authorships.
    expect(text).toMatch(/AND EXISTS \(SELECT 1 FROM publication_author pa JOIN scholar s ON s\.cwid = pa\.cwid WHERE pa\.pmid = l\.pmid AND pa\.is_confirmed = 1/);
    expect(text).not.toMatch(/JOIN publication_author pa ON/);
    expect(text.match(/s\.dept_code IN \(\?\)/g)).toHaveLength(1);
    expect(text).toContain("AND (pa.is_first = 1)");
    expect(values).toEqual(expect.arrayContaining(["N2", "full_time_faculty", "abc1234"]));
    // The other document filters count; the facet's own selection does not.
    expect(text).toContain("AND d.year >= ?");
    expect(text).toContain("JSON_SEARCH");
    expect(text).not.toContain("d.issuing_body IN");
    expect(values).not.toContain("WHO");
    expect(values).not.toContain("review");
    // So every body keeps its count while one is ticked...
    expect(out.bodyPapers).toEqual([
      { body: "AHRQ", papers: 2 },
      { body: "WHO", papers: 1 },
    ]);
    // ...and the tab still lists the ticked body's documents only.
    expect(out.docTotal).toBe(1);

    // No unit filter: the pass covers every unit.
    h.queryRaw.mockClear();
    await loadPolicyDocuments({ ...parse("basis=cy&body=WHO") });
    expect(call(0).text).not.toMatch(/1 = 0|dept_code/);
  });

  it("the tab lists the ticked levels, a page at a time, and loads titles and papers for that page only, filtered", async () => {
    const raw = LINKS.map((l) => ({ id: l.id, dedup_key: l.dedupKey, level: l.level, year: l.year, issuing_body: l.issuingBody, title: l.title, pmid: l.pmid }));
    h.queryRaw.mockResolvedValueOnce(raw);
    // Off the tab: the count and the rail's counts, no detail queries.
    const off = await loadPolicyDocuments({ ...parse("basis=cy&level=authority&level=review") });
    expect(off.docTotal).toBe(2);
    expect(off.docs).toEqual([]);
    expect(off.bodyPapers.map((b) => b.body)).toEqual(["AHRQ", "WHO"]);
    expect(h.queryRaw).toHaveBeenCalledTimes(1);

    h.queryRaw
      .mockReset()
      .mockResolvedValueOnce(raw)
      .mockResolvedValueOnce([{ id: 2, title: "Example Review: 2023 Update", url: "https://www.ncbi.nlm.nih.gov/books/NBK000002/", journal: null, journal_abbrev: null, source: "bookshelf" }])
      .mockResolvedValueOnce([
        { pmid: "200", title: "Paper two", journal: "J Ex", year: 2021 },
        { pmid: "100", title: "Paper one", journal: "J Ex", year: 2022 },
      ]);
    const on = await loadPolicyDocuments({ ...parse("basis=cy&unit=dept:N1&level=authority&view=documents&dsort=papers") });
    expect(on.docTotal).toBe(2);
    expect(on.docs[0]).toMatchObject({ title: "Example Review: 2023 Update", bookshelf: true, body: "AHRQ", yearMin: 2021, yearMax: 2023 });
    expect(on.docs[0].papers.map((r) => r.pmid)).toEqual(["100", "200"]);
    expect(on.docs[1].papers).toEqual([]);
    // Every query that reads publications carries the unit filter.
    for (const n of [0, 2]) {
      expect(call(n).text).toMatch(/EXISTS \(SELECT 1 FROM publication_author pa JOIN scholar s/);
      expect(call(n).values).toContain("N1");
    }
    expect(call(1).text.trim()).toBe("SELECT d.id, d.title, d.url, d.journal, d.journal_abbrev, d.source FROM citing_document d WHERE d.id IN (?,?)");
    expect(call(2).values).toEqual(expect.arrayContaining(["100", "200", "300"]));
  });
});

describe("the workbook", () => {
  const person = (i: number): PersonRow => ({
    cwid: `abc${String(1000 + i)}`,
    name: `Example Person ${i}`,
    orgUnit: "Department of Examples",
    personType: "Full-time faculty",
    institution: "Weill Cornell Medicine",
    authority: 2,
    guideline: 1,
    consensus: 0,
    review: 5,
  });
  const data = (people: number, pubTotal = 1): PolicyCitationData => ({
    levelPapers: { authority: 1, guideline: 1, consensus: 1, review: 1 },
    pubTotal,
    withReviews: pubTotal,
    pubMatched: pubTotal,
    pubs: [
      {
        pmid: "12345",
        title: "An <i>example</i> title",
        journal: "J Ex",
        doi: "10.1000/example",
        year: 2020,
        latest: 2024,
        authority: 3,
        guideline: 2,
        consensus: 1,
        review: 9,
        authors: [{ cwid: "abc1001", name: "Example Person 1", position: "first" }],
        bodies: [
          { body: "WHO", count: 2 },
          { body: "NICE", count: 1 },
        ],
      },
    ],
    people: Array.from({ length: people }, (_, i) => person(i + 1)),
    facetPeople: [],
  });
  const read = async (buffer: Buffer) => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer as unknown as ArrayBuffer);
    return wb;
  };

  it("Criteria states every filter, 'All' when unset, the who-filter rows from personFilterCriteria", async () => {
    // A bare URL's person type is stated; every type is "All".
    expect(Object.fromEntries(describePolicyCitationCriteria(parse("basis=cy"), new Date(0)))["Person type"]).toBe("Full-time faculty");
    const p = { ...parse("type=any&basis=cy") };
    const rows = describePolicyCitationCriteria(p, new Date("2026-11-25T00:00:00Z"));
    expect(rows.slice(0, 3)).toEqual([
      ["Report", "24. Guideline and policy citations"],
      ["Generated", "2026-11-25T00:00:00.000Z"],
      ["Person type", "All"],
    ]);
    for (const k of [
      "Person type",
      "Department / division / center / institution",
      "Person (CWID)",
      "Author position",
      "Citing document type",
      "Issuing body",
      "Publication years",
      "Citing document year",
    ]) {
      expect(rows.find(([label]) => label === k)?.[1], k).toBe("All");
    }
    const set = describePolicyCitationCriteria(
      { ...parse("type=full_time_faculty&unit=dept:N1&unit=center:C7&level=authority&body=WHO&pos=first&basis=fy&from=2020&cto=2025&person=abc1234") },
      new Date(0),
      new Map([["dept:N1", "Department of Examples"]]),
    );
    expect(Object.fromEntries(set)).toMatchObject({
      "Person type": "Full-time faculty",
      "Department / division / center / institution": "Any of: Department of Examples; center:C7",
      "Person (CWID)": "abc1234",
      "Author position": "First author",
      "Issuing body": "WHO (including IARC)",
      "Publication years": "2020 or later",
      "Citing document year": "2025 or earlier",
    });
    expect(Object.fromEntries(set)["Citing document type"]).toMatch(/^Health authorities \(lists the publications and people cited by these types of document/);
    // "Level" is gone from the sheet's labels and values.
    expect(set.flat().join(" ")).not.toMatch(/level/i);
    expect(Object.fromEntries(set)["Publication year basis"]).toMatch(/^Fiscal year/);

    const wb = await read(await buildPolicyCitationWorkbook(p, data(1), new Date(0)));
    expect(wb.worksheets.map((w) => w.name)).toEqual(["Publications", "People", "Citations", "Criteria"]);
    expect(wb.getWorksheet("Criteria")!.getRow(2).values).toEqual([
      undefined,
      "Report",
      "24. Guideline and policy citations",
    ]);
  });

  it("the People sheet lists everyone past the 50-scholar cap, with no contact column anywhere", async () => {
    const n = SCHOLAR_EXPORT_CAP + 25;
    const wb = await read(await buildPolicyCitationWorkbook({ ...parse() }, data(n), new Date(0)));
    const people = wb.getWorksheet("People")!;
    expect(people.getRow(1).values).toEqual([
      undefined,
      "Name",
      "CWID",
      "Org unit",
      "Person type",
      "Primary institution",
      "Papers cited by health authorities",
      "Papers cited in guidelines",
      "Papers cited in consensus statements",
      "Papers cited in reviews",
    ]);
    expect(people.rowCount).toBe(n + 1);
    expect(people.getRow(2).values).toEqual([
      undefined,
      "Example Person 1",
      "abc1001",
      "Department of Examples",
      "Full-time faculty",
      "Weill Cornell Medicine",
      2,
      1,
      0,
      5,
    ]);
    for (const ws of wb.worksheets) {
      ws.eachRow((row) => row.eachCell((cell) => expect(String(cell.value)).not.toMatch(/e-?mail|@/i)));
    }
    const criteria = Object.fromEntries(
      wb.getWorksheet("Criteria")!.getSheetValues().slice(2).map((r) => (r as unknown[]).slice(1, 3)),
    );
    expect(criteria["People sheet"]).toContain(`Lists all ${n} people`);
    expect(criteria["People sheet"]).toContain("2026-11-24");
  });

  it("the Publications sheet prints plain titles, bodies with counts, and says when it is cut", async () => {
    const wb = await read(await buildPolicyCitationWorkbook({ ...parse() }, data(1, 7000), new Date(0)));
    const pubs = wb.getWorksheet("Publications")!;
    expect(pubs.getRow(1).values).toEqual([
      undefined,
      "PMID",
      "Title",
      "Journal",
      "Year",
      "WCM authors",
      "Health authorities",
      "Health authority documents",
      "Clinical guidelines",
      "Consensus statements",
      "Systematic reviews",
      "DOI",
    ]);
    expect(pubs.getRow(2).values).toEqual([
      undefined,
      "12345",
      "An example title",
      "J Ex",
      2020,
      "Example Person 1 (first author)",
      "WHO (2); NICE (1)",
      3,
      2,
      1,
      9,
      "10.1000/example",
    ]);
    const criteria = Object.fromEntries(
      wb.getWorksheet("Criteria")!.getSheetValues().slice(2).map((r) => (r as unknown[]).slice(1, 3)),
    );
    expect(criteria["Publications sheet"]).toBe(
      "Lists the first 1 of 7,000 publications in the order above. Narrow the filters to list the rest.",
    );
  });

  it("the Citations sheet: one row per paper and citing document, plain titles, and the Criteria sheet states the cap", async () => {
    const p = { ...parse("basis=cy&level=authority") };
    const citations = {
      rows: [
        {
          pmid: "12345",
          pubTitle: "An <i>example</i> title",
          level: "authority" as const,
          body: "WHO",
          title: "Example <i>Guidance</i>: 2024 Update",
          authors: null,
          source: "Geneva: World Health Organization; 2024 Jan.",
          year: 2024,
          where: "Chapter 4; Annex 1",
          doi: null,
          url: "https://www.ncbi.nlm.nih.gov/books/NBK000001/",
          firstSeen: "2026-11-25",
        },
      ],
      more: false,
    };
    const wb = await read(await buildPolicyCitationWorkbook(p, data(1), new Date(0), undefined, citations));
    const sheet = wb.getWorksheet("Citations")!;
    expect(sheet.getRow(1).values).toEqual([
      undefined,
      "PMID",
      "Paper title",
      "Citing document type",
      "Issuing body",
      "Citing document",
      "Authors",
      "Journal or publisher",
      "Year",
      "Where cited",
      "DOI",
      "Link",
      "First seen",
    ]);
    expect(sheet.getRow(2).values).toEqual([
      undefined,
      "12345",
      "An example title",
      "Health authority",
      "WHO",
      "Example Guidance: 2024 Update",
      undefined,
      "Geneva: World Health Organization; 2024 Jan.",
      2024,
      "Chapter 4; Annex 1",
      undefined,
      "https://www.ncbi.nlm.nih.gov/books/NBK000001/",
      "2026-11-25",
    ]);
    const criteria = async (c: typeof citations) =>
      Object.fromEntries(
        (await read(await buildPolicyCitationWorkbook(p, data(1), new Date(0), undefined, c)))
          .getWorksheet("Criteria")!
          .getSheetValues()
          .slice(2)
          .map((r) => (r as unknown[]).slice(1, 3)),
      )["Citations sheet"];
    expect(await criteria(citations)).toBe(
      "One row per publication on the Publications sheet and citing document, of the types above. Lists all 1 rows (the limit is 20,000).",
    );
    expect(await criteria({ ...citations, more: true })).toMatch(/Lists the first 20,000 rows, health authorities first and systematic reviews last\./);
    // Without citations (an older caller): the sheet is there, empty.
    const bare = await read(await buildPolicyCitationWorkbook(p, data(1), new Date(0)));
    expect(bare.getWorksheet("Citations")!.rowCount).toBe(1);
  });
});

describe("several people at once (the hover card's \"Show only this person's papers\")", () => {
  it("papers by EITHER person, inside a unit filter: both clauses are in the listing's query", async () => {
    await loadPolicyCitations({ ...parse("basis=cy&unit=dept:N1&person=abc1001&person=abc1002") }, 0);
    const { text, values } = call(0);
    // One IN list, so an authorship by either person keeps the paper.
    expect(text).toContain("AND s.cwid IN (?,?)");
    expect(values).toEqual(expect.arrayContaining(["abc1001", "abc1002"]));
    // The unit filter is there too.
    expect(text).toContain("s.dept_code IN (?)");
    expect(values).toContain("N1");
    // The Person facet's counts drop the people, never the unit.
    const facet = call(1);
    expect(facet.values).toContain("N1");
    expect(facet.values).not.toContain("abc1001");
  });

  it("no unit at all: two people ticked are found in every unit", async () => {
    await loadPolicyCitations({ ...parse("basis=cy&person=abc1001&person=abc1002") }, 0);
    expect(call(0).text).not.toMatch(/1 = 0|dept_code/);
    expect(call(1).text).not.toMatch(/1 = 0|dept_code/);
  });

  it("chips: one per person however many, by name, each removing that person alone", () => {
    const p = { ...parse("basis=cy&person=abc1001&person=abc1002&person=abc1003&person=abc1004") };
    const names = new Map([
      ["abc1001", "Example Person"],
      ["abc1002", "Sample Author"],
      ["abc1003", "Invented Scholar"],
      ["abc1004", "Fixture Fellow"],
    ]);
    const chips = policyCitationChips(p, new Map(), names).filter((c) => c.group === "Person");
    expect(chips.map((c) => c.value)).toEqual(["Example Person", "Sample Author", "Invented Scholar", "Fixture Fellow"]);
    expect(chips.every((c) => c.mono === undefined)).toBe(true);
    expect(chips[1].removeQuery).toBe("type=full_time_faculty&person=abc1001&person=abc1003&person=abc1004&basis=cy");
  });

  it("chips: a CWID is never the name; one with no name says so, the CWID apart for monospace", () => {
    const p = { ...parse("basis=cy&person=abc1001&person=zzz9999") };
    const chips = policyCitationChips(p, new Map(), new Map([["abc1001", "Example Person"]]));
    expect(chips.filter((c) => c.group === "Person")).toEqual([
      { group: "Person", value: "Example Person", removeQuery: "type=full_time_faculty&person=zzz9999&basis=cy" },
      { group: "Person", value: "Unknown person", mono: "zzz9999", removeQuery: "type=full_time_faculty&person=abc1001&basis=cy" },
    ]);
    expect(chips.map((c) => c.value)).not.toContain("zzz9999");
  });

  it("names: the facet names everyone ticked, so nothing is read", async () => {
    const p = { ...parse("basis=cy&person=abc1001") };
    const names = await loadPersonNames(p, [{ cwid: "abc1001", name: "Example Person" }]);
    expect([...names]).toEqual([["abc1001", "Example Person"]]);
    expect(h.queryRaw).not.toHaveBeenCalled();
  });

  it("names: someone ticked beyond the facet is read from scholar, in any unit, active scholars only", async () => {
    h.queryRaw.mockResolvedValueOnce([{ cwid: "abc1002", preferred_name: "Sample Author" }]);
    const p = { ...parse("basis=cy&person=abc1001&person=abc1002&person=zzz9999") };
    const names = await loadPersonNames(p, [{ cwid: "abc1001", name: "Example Person" }]);
    expect(h.queryRaw).toHaveBeenCalledTimes(1);
    const { text, values } = call(0);
    // Active only, as every query of the report: a `person` in the URL names no one it could not list.
    expect(text).toContain("FROM scholar s WHERE s.cwid IN (?,?) AND s.deleted_at IS NULL AND s.status = 'active'");
    expect(text).not.toMatch(/dept_code|1 = 0/);
    expect(values).toEqual(["abc1002", "zzz9999"]);
    expect([...names.keys()].sort()).toEqual(["abc1001", "abc1002"]);
  });
});
