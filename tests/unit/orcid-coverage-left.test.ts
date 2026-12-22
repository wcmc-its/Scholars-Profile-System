import { describe, expect, it, vi } from "vitest";

import { orcidCoverageQuery, parseOrcidCoverageParams } from "@/lib/edit/orcid-coverage";
import {
  foldLeft,
  loadLeftPeople,
  searchedEarlyLeavers,
  type LeftPerson,
} from "@/lib/edit/orcid-coverage-left";
import {
  FORMER_GROUPS,
  parseStatus,
  statusInView,
  statusSentence,
  statusSummary,
} from "@/lib/edit/orcid-coverage-status";

const person = (p: Partial<LeftPerson> & { cwid: string }): LeftPerson => ({
  type: "full_time_faculty",
  year: 2023,
  deptCode: "D1",
  divCode: null,
  deptName: "Medicine",
  divName: null,
  orcid: false,
  review: false,
  ...p,
});
const ALL = { all: true } as const;
const OPTS = {
  since: 2020,
  types: null,
  affiliated: false,
  units: [],
  scope: ALL,
  picked: [...FORMER_GROUPS],
};

describe("foldLeft: people who left, under the page's filters", () => {
  const people = [
    person({ cwid: "a", orcid: true }),
    person({ cwid: "b", review: true, divCode: "V1", divName: "Cardiology", year: 2020 }),
    person({ cwid: "c", type: "postdoc", deptCode: "D2", deptName: "Surgery" }),
    person({ cwid: "d", type: "affiliated_faculty" }),
    person({ cwid: "e", type: "non_faculty_academic" }),
    person({ cwid: "f", type: "doctoral_student", deptCode: null, deptName: null, orcid: true }),
    person({ cwid: "g", type: "doctoral_student_md", deptCode: null, deptName: null, year: 2019 }),
    person({ cwid: "h", type: "some_new_type" }),
  ];
  const n = (o: Partial<Parameters<typeof foldLeft>[1]> = {}) => {
    const r = foldLeft(people, { ...OPTS, ...o });
    return FORMER_GROUPS.map((g) => r.groups[g].people);
  };
  it("counts each group apart; affiliated faculty stay out and are numbered", () => {
    const r = foldLeft(people, OPTS);
    expect(r.groups).toEqual({
      alumni: { people: 1, orcid: 1, review: 0 },
      faculty: { people: 2, orcid: 1, review: 1 },
      postdocs: { people: 1, orcid: 0, review: 0 },
      staff: { people: 1, orcid: 0, review: 0 },
    });
    expect(r.affiliatedOut).toBe(1);
    expect(r.byKey.get("dept:D1")?.people).toBe(3);
    expect(r.byKey.get("department=Medicine")?.people).toBe(3);
    expect(r.byKey.get("div:V1")?.people).toBe(1);
    expect(r.byKey.get("division=Cardiology")?.people).toBe(1);
  });
  it("the unit columns hold only the picked groups; every group keeps its count", () => {
    const r = foldLeft(people, { ...OPTS, picked: ["current", "staff"] });
    expect(r.byKey.get("dept:D1")?.people).toBe(1);
    expect(r.groups.faculty.people).toBe(2);
  });
  it("the year applies to every group", () => {
    expect(n({ since: 2019 })).toEqual([2, 2, 1, 1]);
    expect(n({ since: 2021 })).toEqual([1, 1, 1, 1]);
  });
  it("chosen person types narrow them; alumni are doctoral and MD students", () => {
    expect(n({ types: ["postdoc"] })).toEqual([0, 0, 1, 0]);
    expect(n({ types: ["doctoral_student"], since: 2019 })).toEqual([1, 0, 0, 0]);
    expect(n({ types: ["doctoral_student_md"], since: 2019 })).toEqual([1, 0, 0, 0]);
    expect(n({ types: ["doctoral_student_mdphd"] })).toEqual([1, 0, 0, 0]);
    expect(n({ types: ["affiliated_faculty"] })).toEqual([0, 1, 0, 0]);
  });
  it("affiliated faculty count when everyone is asked for, or where current ones do", () => {
    for (const o of [{ types: [] }, { types: ["any"] }, { affiliated: true }]) {
      expect(n(o)).toEqual([1, 3, 1, 1]);
      expect(foldLeft(people, { ...OPTS, ...o }).affiliatedOut).toBe(0);
    }
  });
  it("a picked department or division narrows them; alumni have neither", () => {
    expect(n({ units: ["dept:D2"] })).toEqual([0, 0, 1, 0]);
    expect(n({ units: ["div:V1"] })).toEqual([0, 1, 0, 0]);
    expect(n({ units: ["center:C1"] })).toEqual([0, 0, 0, 0]);
  });
  it("a unit administrator sees only their own units' people who left", () => {
    expect(n({ scope: { all: false, unitCodes: ["V1"], centerCodes: [] } })).toEqual([0, 1, 0, 0]);
    expect(n({ scope: { all: false, unitCodes: [], centerCodes: ["C1"] } })).toEqual([0, 0, 0, 0]);
  });
});

describe("loadLeftPeople: who is no longer here, once each, by the most recent record", () => {
  const day = (s: string) => new Date(`${s}T00:00:00Z`);
  const appt = (cwid: string, end: string | null, extra: object = {}) => ({
    cwid,
    personType: "full_time_faculty",
    deptCode: "D1",
    divCode: null,
    endDate: end === null ? null : day(end),
    isCurrent: false,
    ...extra,
  });
  const load = async (o: {
    appts?: object[];
    phds?: object[];
    programs?: object[];
    mds?: object[];
  }) => {
    const rows = (r: object[] = []) => ({ findMany: vi.fn(async () => r) });
    const db = {
      wcmAppointment: rows(o.appts),
      phdMentorRelationship: rows(o.phds),
      studentPhdProgram: rows(o.programs),
      aocMentee: rows(o.mds),
      scholar: {
        findMany: vi.fn(async (a: { where: { orcid?: unknown } }) =>
          a.where.orcid ? [{ cwid: "left1" }] : [{ cwid: "PROF1" }],
        ),
      },
      department: rows([{ code: "D1", name: "Medicine" }]),
      division: rows(),
      personOrcid: rows(),
      personOrcidCandidate: rows([
        { cwid: "dec1", orcid: "X" },
        { cwid: "sug1", orcid: "Y" },
      ]),
      personOrcidDismissal: rows([{ cwid: "dec1", orcid: "X" }]),
    };
    const out = await loadLeftPeople(db as never, 2020, 2026);
    return new Map(out.map((p) => [p.cwid, p]));
  };

  it("employees: every appointment ended, no active profile, by the latest one", async () => {
    const by = await load({
      appts: [
        appt("left1", "2023-06-30"),
        appt("left1", "2019-06-30", { personType: "postdoc" }),
        appt("here1", null, { isCurrent: true }),
        appt("prof1", "2022-01-01"), // still has an active profile
        appt("inst1", "2021-01-01", { personType: "instructor" }),
        appt("dec1", "2024-01-01"),
        appt("sug1", "2024-01-01"),
        // Two ending the same day: the more senior type counts, whichever row comes first.
        appt("tie1", "2022-06-30", { personType: "affiliated_faculty" }),
        appt("tie1", "2022-06-30"),
      ],
    });
    expect([...by.keys()].sort()).toEqual(["dec1", "inst1", "left1", "sug1", "tie1"]);
    expect(by.get("tie1")?.type).toBe("full_time_faculty");
    expect(by.get("left1")).toMatchObject({
      type: "full_time_faculty",
      year: 2023,
      deptName: "Medicine",
      orcid: true,
    });
    expect(by.get("inst1")?.type).toBe("full_time_faculty");
    // A dismissed suggestion is decided; an open one is to review.
    expect(by.get("dec1")).toMatchObject({ orcid: false, review: false });
    expect(by.get("sug1")).toMatchObject({ orcid: false, review: true });
  });

  it("alumni: graduates only, by conferral year, else the program's end; no future or missing year", async () => {
    const ended = (cwid: string, exitReason: string, end: string | null = "2022-05-01") => ({
      cwid,
      exitReason,
      endDate: end === null ? null : day(end),
    });
    const by = await load({
      phds: [
        { menteeCwid: "p1", conferralYear: 2021 },
        { menteeCwid: "p2", conferralYear: 2027 },
      ],
      programs: [
        ended("P1", "Graduated"), // the conferral year wins
        ended("g1", "Graduated"),
        ended("g2", "MD-PhD Grad from GSK/RU"),
        ended("w1", "Withdrawn"),
        ended("t1", "Transferred"),
        ended("n1", "Graduated", null),
      ],
      mds: [
        { menteeCwid: "m1", graduationYear: 2024 },
        { menteeCwid: "m2", graduationYear: 2027 },
        { menteeCwid: "m3", graduationYear: 2022, programType: "ECR" },
      ],
    });
    expect([...by].map(([c, p]) => [c, p.type, p.year])).toEqual([
      ["p1", "doctoral_student", 2021],
      ["g1", "doctoral_student", 2022],
      ["g2", "doctoral_student", 2022],
      ["m1", "doctoral_student_md", 2024],
    ]);
    expect(by.get("p1")).toMatchObject({ deptCode: null, deptName: null });
  });

  it("one person counts once by the most recent; anyone with a current appointment is not former", async () => {
    const by = await load({
      appts: [
        appt("a1", "2024-06-30", { personType: "postdoc" }),
        appt("a2", "2020-06-30", { personType: "non_faculty_academic" }),
        appt("a3", null, { isCurrent: true }),
      ],
      phds: ["a1", "a2", "a3", "prof1"].map((menteeCwid) => ({ menteeCwid, conferralYear: 2023 })),
    });
    expect([...by].map(([c, p]) => [c, p.type])).toEqual([
      ["a1", "postdoc"],
      ["a2", "doctoral_student"],
    ]);
  });
});

describe("the caution about people who left before 2020", () => {
  it("counts only employees of the picked groups who pass the filters", () => {
    const people = [
      person({ cwid: "a", year: 2012 }),
      person({ cwid: "b", year: 2012, type: "doctoral_student", deptCode: null }),
      person({ cwid: "c", year: 2022 }),
    ];
    const early = (o: object) => foldLeft(people, { ...OPTS, since: 0, ...o }).early;
    expect(early({})).toBe(1);
    expect(early({ units: ["dept:D2"] })).toBe(0);
    expect(early({ picked: ["alumni"] })).toBe(0);
    expect(early({ since: 2020 })).toBe(0);
  });

  const old = { isCurrent: false, endDate: new Date("2012-06-30") };
  const run = (matched: string[], appts: object[], profiles: string[] = []) => {
    const of = (rows: object[]) => ({ findMany: async () => rows });
    return searchedEarlyLeavers({
      personOrcidCandidate: of(matched.map((cwid) => ({ cwid }))),
      scholar: of(profiles.map((cwid) => ({ cwid }))),
      wcmAppointment: of(appts),
    } as never);
  };
  it("lifts only for a match that needed the wider search", async () => {
    expect(await run([], [])).toBe(false);
    // Left before 2020 once, and again since.
    const back = { cwid: "a1", isCurrent: false, endDate: new Date("2022-06-30") };
    expect(await run(["a1"], [{ cwid: "a1", ...old }, back])).toBe(false);
    // A hidden profile row was matched before the search widened.
    expect(await run(["A1"], [{ cwid: "a1", ...old }], ["a1"])).toBe(false);
    expect(await run(["A1"], [{ cwid: "a1", ...old }])).toBe(true);
  });
});

describe("status= and since= in the URL", () => {
  const parse = (o: Record<string, string | string[]>) => {
    const { status, since } = parseOrcidCoverageParams(o);
    return { status, since };
  };
  it("absent at the defaults, kept in links otherwise", () => {
    const none = { status: undefined, since: undefined };
    expect(parse({})).toEqual(none);
    expect(parse({ status: "current", since: "2020" })).toEqual(none);
    expect(parse({ status: "junk", since: "1998" })).toEqual(none);
    expect(parse({ since: "2004" }).since).toBe(2004);
    const any = parseOrcidCoverageParams({ status: "staff", since: "any" });
    expect(any.since).toBe(0);
    expect(orcidCoverageQuery(any)).toContain("&status=staff&since=any");
    const p = parseOrcidCoverageParams({ status: ["staff", "current", "alumni"], since: "2023" });
    expect(p.status).toEqual(["current", "alumni", "staff"]);
    expect(orcidCoverageQuery(p)).toBe(
      "?nih=all&status=current&status=alumni&status=staff&since=2023",
    );
    expect(parseOrcidCoverageParams(new URLSearchParams(orcidCoverageQuery(p)))).toEqual(p);
    expect(parseStatus({ status: [], since: "2027" }, 2026)).toEqual({});
  });
  it("an older left=1 link reads as Current and the three former-employee groups", () => {
    expect(parse({ left: "1" }).status).toEqual(["current", "faculty", "postdocs", "staff"]);
    expect(parse({ left: "1", status: "alumni" }).status).toEqual(["alumni"]);
  });
});

describe("statusInView: where a pick can count", () => {
  const EVERY = ["current", ...FORMER_GROUPS] as const;
  const at = (o: Parameters<typeof statusInView>[1]) => statusInView([...EVERY], o);
  it("both campuses and Weill Cornell Medicine: everything picked", () => {
    expect(at({ units: [] })).toEqual({ status: [...EVERY], noRecord: null, alumni: true });
    expect(at({ units: [], campus: "all" }).status).toEqual([...EVERY]);
  });
  it("a department, or a unit administrator: no alumni", () => {
    for (const o of [{ units: ["dept:D1"] }, { units: [], own: ["dept:D1", "inst:HSS"] }]) {
      expect(at(o)).toMatchObject({ noRecord: null, alumni: false });
      expect(at(o).status).toEqual(["current", "faculty", "postdocs", "staff"]);
    }
  });
  it("Cornell Ithaca, by campus or by college, says it keeps no record", () => {
    for (const o of [
      { units: [], campus: "ithaca" },
      { units: ["college:OTHER"] },
      { units: [], own: ["college:CVM"] },
      { units: [], own: ["inst:Cornell"] },
    ])
      expect(at(o)).toEqual({
        status: ["current"],
        noRecord: "Cornell Ithaca keeps no record of who left or graduated.",
        alumni: false,
      });
  });
  it("a center, or an institution beside a department: no record either", () => {
    for (const units of [["center:C1"], ["dept:D1", "inst:HSS"]])
      expect(at({ units })).toMatchObject({
        status: ["current"],
        noRecord: "Centers and institutions keep no record of who left or graduated.",
      });
    expect(at({ units: ["center:C1", "dept:D1"] }).noRecord).toBeNull();
  });
  it("nothing countable falls back to Current", () => {
    expect(statusInView(["alumni"], { units: ["dept:D1"] }).status).toEqual(["current"]);
    expect(statusInView(undefined, { units: [] }).status).toEqual(["current"]);
  });
});

describe("the status in words", () => {
  it("the line under the title: one iD total for what is ticked", () => {
    expect(statusSentence(["current"], 2020, 6172)).toBe("Current people: 6,172 iDs on file.");
    expect(statusSentence(["current", "alumni", "faculty"], 2022, 1)).toBe(
      "Current people, alumni and former faculty, since 2022: 1 iD on file.",
    );
    expect(statusSentence(["alumni"], 2020, null)).toBe("Alumni, since 2020.");
  });
  it("the button", () => {
    expect(statusSummary(["current"], 2020)).toBe("Current");
    expect(statusSummary(["alumni"], 2020)).toBe("Alumni since 2020");
    expect(statusSummary(["current", "alumni"], 0)).toBe("Current, Alumni, any year");
    expect(statusSentence(["alumni"], 0, 2)).toBe("Alumni, any year: 2 iDs on file.");
    expect(statusSummary(["current", "alumni"], 2020)).toBe("Current, Alumni since 2020");
    expect(statusSummary(["current", "alumni", "staff"], 2021)).toBe(
      "Current and 2 former groups since 2021",
    );
  });
});
