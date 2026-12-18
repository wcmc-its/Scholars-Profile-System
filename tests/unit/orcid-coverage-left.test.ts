import { describe, expect, it, vi } from "vitest";

import { parseOrcidCoverageParams, orcidCoverageQuery } from "@/lib/edit/orcid-coverage";
import { foldLeft, loadLeftPeople, type LeftPerson } from "@/lib/edit/orcid-coverage-left";

const person = (p: Partial<LeftPerson> & { cwid: string }): LeftPerson => ({
  type: "full_time_faculty",
  deptCode: "D1",
  divCode: null,
  deptName: "Medicine",
  divName: null,
  orcid: false,
  review: false,
  ...p,
});
const ALL = { all: true } as const;

describe("foldLeft: people who left, under the page's filters", () => {
  const people = [
    person({ cwid: "a", orcid: true }),
    person({ cwid: "b", review: true, divCode: "V1", divName: "Cardiology" }),
    person({ cwid: "c", type: "postdoc", deptCode: "D2", deptName: "Surgery" }),
    person({ cwid: "d", type: "affiliated_faculty" }),
  ];
  it("counts iD, suggestion and the rest; keys every table row they belong to", () => {
    const r = foldLeft(people, { types: [], units: [], scope: ALL });
    expect([r.people, r.orcid, r.review]).toEqual([4, 1, 1]);
    expect(r.byKey.get("full_time_faculty")).toEqual({ people: 2, orcid: 1, review: 1 });
    expect(r.byKey.get("dept:D1")?.people).toBe(3);
    expect(r.byKey.get("Medicine")?.people).toBe(3);
    expect(r.byKey.get("div:V1")?.people).toBe(1);
    expect(r.byKey.get("Cardiology")?.people).toBe(1);
  });
  it("the settled person types narrow them, as they narrow current people", () => {
    const types = ["full_time_faculty", "postdoc"];
    expect(foldLeft(people, { types, units: [], scope: ALL }).people).toBe(3);
    expect(foldLeft(people, { types: ["any"], units: [], scope: ALL }).people).toBe(4);
  });
  it("a picked department or division narrows them; a center or institution matches nobody", () => {
    expect(foldLeft(people, { types: [], units: ["dept:D2"], scope: ALL }).people).toBe(1);
    expect(foldLeft(people, { types: [], units: ["div:V1"], scope: ALL }).people).toBe(1);
    expect(foldLeft(people, { types: [], units: ["center:C1"], scope: ALL }).people).toBe(0);
  });
  it("a unit administrator sees only their own units' people who left", () => {
    const scope = { all: false as const, unitCodes: ["V1"], centerCodes: [] };
    expect(foldLeft(people, { types: [], units: [], scope }).people).toBe(1);
    const centers = { all: false as const, unitCodes: [], centerCodes: ["C1"] };
    expect(foldLeft(people, { types: [], units: [], scope: centers }).people).toBe(0);
  });
});

describe("loadLeftPeople: report 29's rule over every person type", () => {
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
  it("all appointments ended, the latest in 2020 or later, no active profile", async () => {
    const db = {
      wcmAppointment: {
        findMany: vi.fn(async () => [
          appt("left1", "2023-06-30"),
          appt("left1", "2019-06-30", { personType: "postdoc" }),
          appt("old1", "2019-12-31"),
          appt("here1", null, { isCurrent: true }),
          appt("prof1", "2022-01-01"), // still has an active profile
          appt("inst1", "2021-01-01", { personType: "instructor" }),
          appt("dec1", "2024-01-01"),
          appt("sug1", "2024-01-01"),
          // Two ending the same day: the more senior type counts, whichever row comes first.
          appt("tie1", "2022-06-30", { personType: "affiliated_faculty" }),
          appt("tie1", "2022-06-30"),
        ]),
      },
      scholar: {
        findMany: vi.fn(async (a: { where: { orcid?: unknown } }) =>
          a.where.orcid ? [{ cwid: "left1" }] : [{ cwid: "PROF1" }],
        ),
      },
      department: { findMany: vi.fn(async () => [{ code: "D1", name: "Medicine" }]) },
      division: { findMany: vi.fn(async () => []) },
      personOrcid: { findMany: vi.fn(async () => []) },
      personOrcidCandidate: {
        findMany: vi.fn(async () => [
          { cwid: "dec1", orcid: "X" },
          { cwid: "sug1", orcid: "Y" },
        ]),
      },
      personOrcidDismissal: { findMany: vi.fn(async () => [{ cwid: "dec1", orcid: "X" }]) },
    };
    const out = await loadLeftPeople(db as never);
    const by = new Map(out.map((p) => [p.cwid, p]));
    expect([...by.keys()].sort()).toEqual(["dec1", "inst1", "left1", "sug1", "tie1"]);
    expect(by.get("tie1")?.type).toBe("full_time_faculty");
    // The latest appointment names the type; rank types fold into full-time faculty.
    expect(by.get("left1")).toMatchObject({
      type: "full_time_faculty",
      deptName: "Medicine",
      orcid: true,
    });
    expect(by.get("inst1")?.type).toBe("full_time_faculty");
    // A dismissed suggestion is decided; an open one is to review.
    expect(by.get("dec1")).toMatchObject({ orcid: false, review: false });
    expect(by.get("sug1")).toMatchObject({ orcid: false, review: true });
  });
});

describe("left=1: WCM only, and carried in links", () => {
  it("parses on WCM, is dropped on Cornell Ithaca and Both", () => {
    expect(parseOrcidCoverageParams({ left: "1" }).left).toBe(true);
    expect(parseOrcidCoverageParams({})).not.toHaveProperty("left");
    expect(parseOrcidCoverageParams({ left: "1", campus: "ithaca" })).not.toHaveProperty("left");
    expect(parseOrcidCoverageParams({ left: "1", campus: "all" })).not.toHaveProperty("left");
    expect(orcidCoverageQuery(parseOrcidCoverageParams({ left: "1", nih: "all" }))).toBe(
      "?nih=all&left=1",
    );
  });
});
