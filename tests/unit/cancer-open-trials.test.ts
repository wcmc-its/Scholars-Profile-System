/** Report 30 Open trials logic. Every trial, name and number here is invented. */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: { read: {} } }));

import {
  buildOpenTrialsView,
  givenFirst,
  openTrialsQuery,
  openYearCut,
  parseOpenTrialsParams,
  scopeTrials,
  splitDepartment,
  teamLabel,
  type OpenTrial,
} from "@/lib/edit/cancer-open-trials";

const t = (o: Partial<OpenTrial>): OpenTrial => ({
  protocolNumber: "P",
  nctId: null,
  title: "x",
  type: "Treatment",
  sponsorType: null,
  team: "Breast",
  dept: "Alchemy",
  div: null,
  pi: null,
  opened: "2022-01-01",
  target: null,
  total: 0,
  m12: 0,
  m6: 0,
  m1: 0,
  ...o,
});
const TRIALS = [
  t({ protocolNumber: "1", opened: "2019-03-01", m12: 0, target: 20, total: 18 }), // old, stalled, near
  t({ protocolNumber: "2", opened: "2025-09-30", m12: 5, total: 5 }), // old (before cut), not stalled
  t({ protocolNumber: "3", opened: "2025-10-01", m12: 0 }), // on the cut: not old
  t({ protocolNumber: "4", opened: "2026-02-01", m12: 3, team: "Lymphoma", div: "Potions" }),
  t({ protocolNumber: "5", type: "Basic Science", m12: 9 }),
  t({ protocolNumber: "6", dept: "Astronomy", m12: 100 }),
];
const P = parseOpenTrialsParams(new URLSearchParams());

describe("parsing the file's strings", () => {
  it("splits department-division, flips names, maps teams", () => {
    expect(splitDepartment("Alchemy-Potions and Brews")).toEqual({
      dept: "Alchemy",
      div: "Potions and Brews",
    });
    expect(splitDepartment("Astronomy")).toEqual({ dept: "Astronomy", div: null });
    expect(givenFirst("Anders, Ada, B")).toBe("Ada B Anders");
    expect(teamLabel("GI UPPER")).toBe("Upper GI");
    expect(teamLabel("NEW TEAM")).toBe("NEW TEAM");
    expect(teamLabel(null)).toBe("No disease team recorded");
  });
  it("cut is the first of the month a year before the data date", () => {
    expect(openYearCut("2026-10-14")).toBe("2025-10-01");
  });
  it("params round-trip, defaults left out", () => {
    expect(P).toMatchObject({ type: "Treatment", sort: "m12", flag: null, year: null });
    expect(openTrialsQuery(P)).toBe("");
    const p = parseOpenTrialsParams(
      new URLSearchParams("protocol=all&flag=stall&year=before-2020&sort=opened&team=Breast"),
    );
    expect(parseOpenTrialsParams(new URLSearchParams(openTrialsQuery(p)))).toEqual(p);
    expect(
      parseOpenTrialsParams(new URLSearchParams("flag=bogus&year=20x&sort=bogus")),
    ).toMatchObject({ flag: null, year: null, sort: "m12" });
  });
});

describe("counts equal the lists their links open", () => {
  const center = scopeTrials(TRIALS, "center", "Cancer Center");
  const view = (o: Partial<typeof P>) =>
    buildOpenTrialsView(center.trials, center.unitOf, { ...P, ...o }, "2026-10-14");

  it("treatment by default; flags over the year-filtered set", () => {
    const v = view({});
    expect(v.list.map((x) => x.protocolNumber)).toEqual(["6", "2", "4", "1", "3"]);
    expect(v.sums.m12).toBe(108);
    expect([v.near, v.old, v.stall]).toEqual([1, 3, 1]);
    expect(v.byYear.find((y) => y.year === "before-2020")?.count).toBe(1);
    expect(v.byYear.at(-1)).toEqual({ year: "2026", count: 1 });
  });

  it("every flag count is the length of the flag's list", () => {
    const v = view({});
    expect(view({ flag: "near" }).list).toHaveLength(v.near);
    expect(view({ flag: "old" }).list).toHaveLength(v.old);
    expect(view({ flag: "stall" }).list).toHaveLength(v.stall);
    for (const y of v.byYear) expect(view({ year: y.year }).list).toHaveLength(y.count);
    for (const r of v.byTeam) {
      const L = view({ team: r.team }).list;
      expect(L).toHaveLength(r.count);
      expect(L.reduce((s, x) => s + x.m12, 0)).toBe(r.m12);
    }
  });

  it("department and division views keep the trial's recorded unit", () => {
    const d = scopeTrials(TRIALS, "department", "alchemy");
    expect(d.trials).toHaveLength(5);
    expect(buildOpenTrialsView(d.trials, d.unitOf, P, "2026-10-14").unitOptions).toEqual([
      "No division recorded",
      "Potions",
    ]);
    const dv = scopeTrials(TRIALS, "division", "Potions");
    expect(dv.trials.map((x) => x.protocolNumber)).toEqual(["4"]);
    expect(dv.unitOf).toBeNull();
  });
});
