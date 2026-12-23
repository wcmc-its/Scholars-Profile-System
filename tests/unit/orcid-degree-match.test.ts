import { describe, expect, it } from "vitest";

import { degreeDetailOf, degreeLevels } from "@/etl/orcid-evidence/degree-match";
import { historyMatches, type OrcidAffiliation } from "@/etl/orcid-evidence/institution-match";
import { isDegreeStrong } from "@/etl/orcid-evidence/index";

const edu = (name: string, title: string | null, end: number | null): OrcidAffiliation => ({
  name, title, end, start: null, ror: null, kind: "education",
});
const own = (degree: string, institution: string, year: number | null) => ({ degree, institution, year });

describe("degreeLevels", () => {
  it.each([
    ["M.D., Ph.D.", ["md", "phd"]],
    ["Doctor of Philosophy in Biology", ["phd"]],
    ["D.Phil.", ["phd"]],
    ["M.B.,B.S.", ["md"]],
    ["MBBS", ["md"]],
    ["M.B.,B.Ch., B.A.O.", ["md"]],
    ["M.B.,Ch.B.", ["md"]],
    ["Bachelor of Medicine, Bachelor of Surgery", ["bachelor", "md"]],
    ["D.O.", ["md"]],
    ["Mestrado do curso", []],
    ["Master of Public Health", ["mph"]],
    ["M.S., M.P.H.", ["master", "mph"]],
    ["Master of Pharmacy", ["master"]],
    ["B.S., M.S.", ["bachelor", "master"]],
    ["Bachelor's degree", ["bachelor"]],
    ["MD, Surgery Residency", []],
    ["Postdoctoral PhD fellow", []],
    [null, []],
  ])("%s", (text, levels) => expect([...degreeLevels(text)].sort()).toEqual(levels));
});

describe("degreeDetailOf", () => {
  const ours = [own("Ph.D.", "University of Waterloo (Canada)", 2010)];

  it("matches on school, level and year, whatever country our school name carries", () => {
    expect(degreeDetailOf([edu("University of Waterloo", "PhD", 2011)], ours)).toEqual({
      match: {
        orcid: { name: "University of Waterloo", title: "PhD", end: 2011 },
        ours: ours[0],
      },
    });
  });

  it.each([
    ["another level", edu("University of Waterloo", "BSc", 2010)],
    ["years too far apart", edu("University of Waterloo", "PhD", 2012)],
    ["no year on the record", edu("University of Waterloo", "PhD", null)],
    ["a job", { ...edu("University of Waterloo", "PhD", 2010), kind: "employment" as const }],
    ["another school in a nearby year", edu("Example University", "PhD", 2012)],
    ["another school with no year", edu("Example University", "PhD", null)],
  ])("says nothing on %s", (_, entry) => expect(degreeDetailOf([entry], ours)).toBeNull());

  it("leaves Cornell degrees to inst_match", () => {
    expect(
      degreeDetailOf([edu("Cornell University", "PhD", 2010)], [own("Ph.D.", "Cornell University", 2010)]),
    ).toBeNull();
  });

  it("conflicts when the doctorate is from another school in other years", () => {
    const d = degreeDetailOf([edu("Example University", "PhD", 1995)], ours);
    expect(d?.conflict?.orcid.name).toBe("Example University");
    expect(d?.match).toBeUndefined();
    // One entry that could be ours is enough to stay quiet.
    expect(
      degreeDetailOf([edu("Example University", "PhD", 1995), edu("Sample College", "PhD", 2011)], ours),
    ).toBeNull();
    // A bachelor's elsewhere is a second degree, not a conflict.
    expect(
      degreeDetailOf([edu("Example University", "BA", 1995)], [own("B.A.", "Sample College", 2010)]),
    ).toBeNull();
  });
});

it("historyMatches ignores the country on a degree, and only there", () => {
  const h = (source: "education" | "identity") =>
    historyMatches([edu("University of Waterloo", null, null)], [
      { name: "University of Waterloo (Canada)", source },
    ]);
  expect(h("education")).toHaveLength(1);
  expect(h("education")[0]!.ours.name).toBe("University of Waterloo (Canada)");
  expect(h("identity")).toHaveLength(0);
});

describe("isDegreeStrong", () => {
  const p = {
    orcid: { name: "Example University", title: "PhD", end: 2010 },
    ours: own("Ph.D.", "Example University", 2010),
  };
  const row = (over: object, detail: object) =>
    ({ nameAgrees: true, competitor: false, ...over, evidenceDetail: detail }) as unknown as Parameters<
      typeof isDegreeStrong
    >[0];
  it("needs the name, no rival, no rejection and no conflict", () => {
    expect(isDegreeStrong(row({}, { degrees: { match: p } }))).toBe(true);
    expect(isDegreeStrong(row({}, {}))).toBe(false);
    expect(isDegreeStrong(row({}, { degrees: { match: p, conflict: p } }))).toBe(false);
    expect(isDegreeStrong(row({}, { degrees: { match: p }, rpmRejected: 1 }))).toBe(false);
    expect(isDegreeStrong(row({ nameAgrees: false }, { degrees: { match: p } }))).toBe(false);
    expect(isDegreeStrong(row({ competitor: true }, { degrees: { match: p } }))).toBe(false);
  });
});
