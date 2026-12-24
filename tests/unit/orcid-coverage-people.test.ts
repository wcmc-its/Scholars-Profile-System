/**
 * The people CSV (`lib/edit/orcid-coverage-people.ts`): status derivation, the row
 * builder, the column rules, and that its row set is the department table's people
 * (one predicate, `OrcidCoverage.people`).
 */
import { describe, expect, it, vi } from "vitest";

const q = vi.hoisted(() => ({ best: vi.fn() }));
vi.mock("@/lib/edit/orcid-queue.server", () => ({ loadBestOpenSuggestions: q.best }));


import {
  loadOrcidPeopleRows,
  buildOrcidPersonRow,
  orcidPeopleCapSentence,
  orcidPeopleCsv,
  orcidPersonStatus,
  type PersonFacts,
  type PersonScholar,
} from "@/lib/edit/orcid-coverage-people";
import {
  buildOrcidCoverage,
  parseOrcidCoverageParams,
  type ScholarRow,
} from "@/lib/edit/orcid-coverage";

const ORIGIN = "https://scholars.example.test";
const ID = "0000-0002-1825-0097";
const OTHER = "0000-0001-5109-3700";

const scholar = (over: Partial<PersonScholar> = {}): PersonScholar => ({
  cwid: "abc0001",
  slug: "test-person",
  preferredName: "Test Person",
  roleCategory: "full_time_faculty",
  primaryTitle: "Professor",
  primaryDepartment: "Test Medicine",
  orcid: null,
  orcidConfirmedAt: null,
  orcidConfirmMethod: null,
  status: "active",
  campus: "wcm",
  collegeCode: null,
  ...over,
});
const facts = (over: Partial<PersonFacts> = {}): PersonFacts => ({
  dismissedOrcid: false,
  nih: false,
  ...over,
});
const row = (s: Partial<PersonScholar> = {}, f: Partial<PersonFacts> = {}) =>
  buildOrcidPersonRow(scholar(s), facts(f), ORIGIN);

describe("orcidPersonStatus", () => {
  const at = new Date("2026-01-01");
  it("is exactly one of the four statuses", () => {
    expect(orcidPersonStatus(ID, at, false)).toBe("Confirmed here");
    expect(orcidPersonStatus(ID, at, true)).toBe("Confirmed here");
    expect(orcidPersonStatus(ID, null, false)).toBe("On file, not confirmed");
    expect(orcidPersonStatus(ID, null, true)).toBe("On file, not confirmed");
    expect(orcidPersonStatus(null, null, true)).toBe("Suggestion waiting");
    expect(orcidPersonStatus(null, null, false)).toBe("None");
  });
});

describe("buildOrcidPersonRow", () => {
  it("confirmed: how in words; a competing suggestion still shows, as the queue lists it", () => {
    const r = row(
      { orcid: ID, orcidConfirmedAt: new Date(), orcidConfirmMethod: "librarian" },
      { suggestion: { orcid: OTHER, band: "strong" } },
    );
    expect(r).toMatchObject({
      status: "Confirmed here",
      how: "Librarian",
      suggested: OTHER,
      strength: "Strong",
      orcid: ID,
    });
    expect(row({ orcid: ID, orcidConfirmedAt: new Date() })).toMatchObject({ suggested: "", strength: "" });
  });

  it("email-confirmed: no suggestion columns (outside the queue's To review)", () => {
    const r = row(
      { orcid: ID, orcidConfirmedAt: new Date(), orcidConfirmMethod: "email_verified" },
      { suggestion: { orcid: OTHER, band: "strong" } },
    );
    expect(r).toMatchObject({ status: "Confirmed here", suggested: "", strength: "" });
  });

  it("on file, not confirmed: the waiting suggestion shows", () => {
    const r = row({ orcid: ID }, { suggestion: { orcid: OTHER, band: "weak" } });
    expect(r).toMatchObject({ status: "On file, not confirmed", suggested: OTHER });
  });

  it.each([
    ["self", "Self (confirmed on profile)"],
    ["email_verified", "Email match"],
    ["librarian", "Librarian"],
    ["unit_admin", "Unit administrator"],
    [null, ""],
    ["something_new", ""],
  ])("how confirmed %s -> %j; never an actor", (method, words) => {
    const r = row({ orcid: ID, orcidConfirmedAt: new Date(), orcidConfirmMethod: method });
    expect(r.how).toBe(words);
    expect(Object.values(r)).not.toContain("zzz9999");
  });

  it("on file, not confirmed: how stays blank", () => {
    const r = row({ orcid: ID, orcidConfirmMethod: "librarian" });
    expect(r).toMatchObject({ status: "On file, not confirmed", how: "" });
  });

  it("waiting: the iD and the queue's own band label", () => {
    const r = row({}, { suggestion: { orcid: OTHER, band: "shared_only" } });
    expect(r).toMatchObject({ status: "Suggestion waiting", suggested: OTHER, strength: "Shared papers" });
  });

  it("a dismissed iD is not asserted: None, or waiting when a suggestion exists", () => {
    expect(row({ orcid: ID }, { dismissedOrcid: true }).status).toBe("None");
    expect(row({ orcid: ID }, { dismissedOrcid: true }).orcid).toBe("");
    expect(
      row({ orcid: ID }, { dismissedOrcid: true, suggestion: { orcid: OTHER, band: "weak" } }).status,
    ).toBe("Suggestion waiting");
  });

  it("profile URL only for a public profile", () => {
    expect(row().profileUrl).toBe(`${ORIGIN}/test-person`);
    expect(row({ status: "suspended" }).profileUrl).toBe("");
    expect(row({ roleCategory: "doctoral_student" }).profileUrl).toBe("");
    expect(row({ campus: "ithaca", status: "external", roleCategory: "ithaca_faculty" }).profileUrl).toBe("");
  });

  it("NIH is blank for Cornell Ithaca; college is the name, an office is Other Cornell units", () => {
    expect(row({}, { nih: true }).nih).toBe("yes");
    expect(row({}, { nih: false }).nih).toBe("no");
    const ith = { campus: "ithaca", status: "external", roleCategory: "ithaca_faculty" };
    expect(row({ ...ith, collegeCode: "CAS" }, { nih: true })).toMatchObject({
      nih: "",
      college: "College of Arts and Sciences",
    });
    expect(row({ ...ith, collegeCode: "ZZZ" }).college).toBe("Other Cornell units");
    // Dyson and the Hotel School read as Johnson, as in the college table.
    expect(row({ ...ith, collegeCode: "AEM" }).college).toBe(row({ ...ith, collegeCode: "JCB" }).college);
    expect(row({ ...ith, collegeCode: "SHA" }).college).toBe(row({ ...ith, collegeCode: "JCB" }).college);
    expect(row({ collegeCode: "CAS" }).college).toBe("");
  });
});

describe("orcidPeopleCsv", () => {
  const header = (csv: string) => csv.split("\r\n")[0];
  const BASE =
    "Name,CWID,Title,Unit,Person type,ORCID iD,Status,How confirmed,Suggested iD,Suggestion strength,Profile URL";

  it("base columns in order; no email and no lens column when no row has a value", () => {
    const csv = orcidPeopleCsv([row({ campus: "ithaca", status: "external", collegeCode: null })]);
    expect(header(csv)).toBe(BASE);
    expect(csv.toLowerCase()).not.toContain("email");
  });

  it("lens columns appear only when a row has a value", () => {
    const wcm = row({}, { nih: true });
    expect(header(orcidPeopleCsv([wcm]))).toBe(`${BASE},NIH-funded`);
    const csv = orcidPeopleCsv([
      wcm,
      row(
        { cwid: "abc0002", campus: "ithaca", status: "external", collegeCode: "EN" },
        { center: { programCode: "P1", membershipType: "research" }, student: { program: "Test Program", gradYear: 2030 } },
      ),
    ]);
    expect(header(csv)).toBe(
      `${BASE},NIH-funded,College,Center program,Membership type,Program,Graduation year`,
    );
    const ithaca = csv.split("\r\n")[2];
    expect(ithaca).toContain(",College of Engineering,P1,Research,Test Program,2030");
  });

  it("Campus column only for campus=all", () => {
    const rows = [row(), row({ cwid: "abc0002", campus: "ithaca", status: "external" })];
    expect(header(orcidPeopleCsv(rows))).not.toContain("Campus");
    const csv = orcidPeopleCsv(rows, true);
    expect(header(csv)).toContain("Campus");
    expect(csv).toContain("Cornell Ithaca");
  });

  it("neutralises a formula in a name (lib/csv guard)", () => {
    const csv = orcidPeopleCsv([row({ preferredName: "=HYPERLINK(1)" })]);
    expect(csv.split("\r\n")[1].startsWith("'=HYPERLINK(1)")).toBe(true);
  });
});

describe("the CSV's people are the department table's people", () => {
  const sc = (cwid: string, over: Partial<ScholarRow> = {}): ScholarRow => ({
    cwid,
    roleCategory: "full_time_faculty",
    primaryDepartment: "Dept A",
    orcid: null,
    orcidConfirmedAt: null,
    campus: "wcm",
    ...over,
  });
  const pop: ScholarRow[] = [
    sc("a1"),
    sc("a2", { primaryDepartment: "Dept B" }),
    sc("a3", { roleCategory: "postdoc" }),
    sc("a4", { orcid: ID }),
    sc("i1", { campus: "ithaca", roleCategory: "ithaca_faculty", primaryDepartment: "Cornell Dept" }),
    sc("i2", { campus: "ithaca", roleCategory: "ithaca_staff", primaryDepartment: "Cornell Dept" }),
  ];
  const nih = [{ cwid: "a1", pi: true }];
  const fundedFor = (f: string) =>
    f === "all" ? null : new Set(f === "none" ? ["a2", "a3", "a4"] : ["a1"]);

  it.each([
    "",
    "type=full_time_faculty&nih=all",
    "nih=ever",
    "nih=none&type=postdoc",
    "campus=all&nih=all",
    "campus=ithaca&nih=all",
    "campus=all&nih=current&type=full_time_faculty",
  ])("%s: people.length === sum of the table's people", (qs) => {
    const params = parseOrcidCoverageParams(new URLSearchParams(qs));
    const unitMatch = new Set(["a1", "a2", "i1"]);
    for (const um of [null, unitMatch]) {
      const c = buildOrcidCoverage(pop, nih, [], params, fundedFor(params.nih), [], [], um);
      expect(c.people.length).toBe(c.byDept.reduce((n, r) => n + r.people, 0));
    }
  });

  it("the unit and nih filters narrow it the way they narrow the table", () => {
    const params = parseOrcidCoverageParams(new URLSearchParams("nih=ever&type=full_time_faculty"));
    const c = buildOrcidCoverage(pop, nih, [], params, fundedFor(params.nih));
    expect(c.people.map((p) => p.cwid)).toEqual(["a1"]);
  });
});

describe("Suggested iD waiting = the CSV's rows with a Suggested iD", () => {
  it("one rule: the unit table's total equals the people CSV's count for the same people", () => {
    const at = new Date("2026-01-01");
    const people: Array<[Partial<PersonScholar>, boolean, boolean]> = [
      // [scholar, has an open suggestion, iD dismissed]
      [{ cwid: "abc0001" }, true, false],
      [{ cwid: "abc0002" }, false, false],
      [{ cwid: "abc0003", orcid: ID }, true, false],
      [{ cwid: "abc0004", orcid: ID, orcidConfirmedAt: at, orcidConfirmMethod: "librarian" }, true, false],
      [{ cwid: "abc0005", orcid: ID, orcidConfirmedAt: at, orcidConfirmMethod: "email_verified" }, true, false],
      [{ cwid: "abc0006", orcid: OTHER, orcidConfirmedAt: at, orcidConfirmMethod: "email_verified" }, true, true],
    ];
    const csvCount = people.filter(
      ([sc, sug, dismissed]) =>
        row(sc, { dismissedOrcid: dismissed, ...(sug ? { suggestion: { orcid: OTHER, band: "strong" } } : {}) })
          .suggested !== "",
    ).length;
    const c = buildOrcidCoverage(
      people.map(([sc]) => {
        const p = scholar(sc);
        return {
          cwid: p.cwid,
          roleCategory: p.roleCategory,
          primaryDepartment: p.primaryDepartment,
          orcid: p.orcid,
          orcidConfirmedAt: p.orcidConfirmedAt,
          orcidConfirmMethod: p.orcidConfirmMethod,
        };
      }),
      [],
      [],
      parseOrcidCoverageParams(new URLSearchParams("nih=all")),
      null,
      [],
      people.flatMap(([sc, , dismissed]) => (dismissed ? [{ cwid: sc.cwid!, orcid: sc.orcid! }] : [])),
      null,
      null,
      {
        kind: "department",
        keyOf: new Map(),
        suggestions: new Set(people.flatMap(([sc, sug]) => (sug ? [sc.cwid!] : []))),
      },
    );
    expect(csvCount).toBe(4);
    expect(c.selected.suggested).toBe(csvCount);
    expect(c.people.length).toBe(people.length);
  });
});

describe("cap sentence", () => {
  it("names the limit", () => {
    expect(orcidPeopleCapSentence(5000)).toBe("Narrow the filters (limit 5000 people)");
  });
});

describe("loadOrcidPeopleRows", () => {
  const fake = () => {
    const centerFind = vi.fn(async () => [
      { centerCode: "C1", cwid: "abc0001", programCode: "P1", membershipType: "clinical", startDate: null, endDate: null, membershipRoleKey: null },
      { centerCode: "C1", cwid: "abc0002", programCode: "P2", membershipType: "research", startDate: null, endDate: new Date("2000-01-01"), membershipRoleKey: null },
    ]);
    // abc0001 is faculty with a leftover program row: it must not get the student lens.
    const studentFind = vi.fn(async () => [
      { cwid: "abc0002", program: "Test Program", expectedGradYear: 2029 },
      { cwid: "abc0001", program: "Old Program", expectedGradYear: 2015 },
    ]);
    const db = {
      scholar: {
        findMany: vi.fn(async () => [
          scholar({ cwid: "abc0002", preferredName: "Another Person", roleCategory: "doctoral_student" }),
          scholar({ cwid: "abc0001", orcid: ID, orcidConfirmedAt: new Date(), orcidConfirmMethod: "librarian" }),
          scholar({ cwid: "abc0003", preferredName: "Third Person", orcid: OTHER }),
        ]),
      },
      scholarIdentityLink: { findMany: vi.fn(async () => []) },
      orcidDismissal: { findMany: vi.fn(async () => [{ cwid: "abc0003", orcid: OTHER }]) },
      grant: { groupBy: vi.fn(async () => [{ cwid: "abc0001" }]) },
      centerMembership: { findMany: centerFind },
      studentPhdProgram: { findMany: studentFind },
    };
    return { db: db as never, centerFind, studentFind };
  };

  it("joins the facts per person, sorted by name; reads centers only when one applies", async () => {
    q.best.mockResolvedValue(new Map([["abc0002", { orcid: OTHER, band: "email_verified" }]]));
    const { db, centerFind, studentFind } = fake();
    const rows = await loadOrcidPeopleRows(db, ["abc0001", "abc0002", "abc0003"], { units: ["center:C1"] }, { all: true });
    // Sorted by name; abc0003's iD was dismissed, so it is not on file.
    expect(rows.map((r) => [r.cwid, r.status])).toEqual([
      ["abc0002", "Suggestion waiting"],
      ["abc0001", "Confirmed here"],
      ["abc0003", "None"],
    ]);
    const by = Object.fromEntries(rows.map((r) => [r.cwid, r]));
    expect(by.abc0001).toMatchObject({ how: "Librarian", nih: "yes", centerProgram: "P1", membershipType: "Clinical", program: "", gradYear: "" });
    // an expired membership is not current
    expect(by.abc0002).toMatchObject({ centerProgram: "", program: "Test Program", gradYear: "2029", strength: "Email verified" });
    expect(centerFind).toHaveBeenCalledTimes(1);
    // only active program rows are read
    expect(studentFind).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ status: "student:active" }) }),
    );

    const none = fake();
    await loadOrcidPeopleRows(none.db, ["abc0001"], { units: [] }, { all: true });
    expect(none.centerFind).not.toHaveBeenCalled();
  });

  it("a scoped viewer with a center and no unit filter gets that center's columns", async () => {
    q.best.mockResolvedValue(new Map());
    const { db, centerFind } = fake();
    await loadOrcidPeopleRows(db, ["abc0001"], { units: [] }, { all: false, unitCodes: [], centerCodes: ["C1"] });
    expect(centerFind).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ centerCode: { in: ["C1"] } }) }),
    );
  });

  it("no people: no reads", async () => {
    const { db } = fake();
    expect(await loadOrcidPeopleRows(db, [], { units: [] }, { all: true })).toEqual([]);
  });
});
