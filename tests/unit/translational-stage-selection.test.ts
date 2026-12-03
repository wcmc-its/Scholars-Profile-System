/**
 * Report 26's stage key (revision spec J2): one press toggles a stage on its
 * own, the selection stays in stage order, and every stage is no selection;
 * only an unbroken run gets a combined share.
 */
import { describe, expect, it } from "vitest";

import {
  defaultUnitTab,
  disabledUnitTabs,
  portfolioQueryString,
  portfolioScopeItems,
  portfolioState,
  parsePortfolioParams,
} from "@/lib/edit/translational-portfolio-report";
import { isAdjacentRun, STAGE_BUCKETS, toggleInSelection, TRANSLATIONAL_STAGES } from "@/lib/translational-stage";

describe("toggleInSelection", () => {
  it("adds and removes one stage, keeping stage order", () => {
    expect(toggleInSelection([], "T1", TRANSLATIONAL_STAGES)).toEqual(["T1"]);
    expect(toggleInSelection(["T1"], "T0", TRANSLATIONAL_STAGES)).toEqual(["T0", "T1"]);
    expect(toggleInSelection(["T0", "T1"], "T0", TRANSLATIONAL_STAGES)).toEqual(["T1"]);
  });
  it("clears when the press would select every stage", () => {
    expect(toggleInSelection(["T0", "T1", "T2"], "T3-4", TRANSLATIONAL_STAGES)).toEqual([]);
    expect(toggleInSelection(["T0", "T1", "T2", "T3-4"], "none", STAGE_BUCKETS)).toEqual([]);
    expect(toggleInSelection(["T0", "T1", "T2"], "T3-4", STAGE_BUCKETS)).toEqual(["T0", "T1", "T2", "T3-4"]);
  });
});

describe("isAdjacentRun", () => {
  it("is true for one stage or an unbroken run, false for a gap or nothing", () => {
    expect(isAdjacentRun(["T2"], TRANSLATIONAL_STAGES)).toBe(true);
    expect(isAdjacentRun(["T0", "T1"], TRANSLATIONAL_STAGES)).toBe(true);
    expect(isAdjacentRun(["T2", "T3-4"], TRANSLATIONAL_STAGES)).toBe(true);
    expect(isAdjacentRun(["T0", "T3-4"], TRANSLATIONAL_STAGES)).toBe(false);
    expect(isAdjacentRun(["T0", "T1", "T3-4"], TRANSLATIONAL_STAGES)).toBe(false);
    expect(isAdjacentRun([], TRANSLATIONAL_STAGES)).toBe(false);
  });
});

describe("portfolioScopeItems", () => {
  const labels = {
    units: new Map([
      ["dept:N1", "Medicine"],
      ["dept:N2", "Pediatrics"],
    ]),
    areas: new Map([["area_a", "Example area"]]),
    type: (t: string) => (t === "full_time_faculty" ? "Full-time faculty" : t),
    inst: (c: string) => c,
  };
  const now = new Date("2026-11-29T12:00:00Z");
  const text = (qs: string) =>
    portfolioScopeItems(parsePortfolioParams(new URLSearchParams(qs)), labels, now)
      .map((i) => `${i.group}: ${i.value}`)
      .join(" · ");
  const items = (qs: string, locked: "units" | "areas" | null = null) =>
    portfolioScopeItems(parsePortfolioParams(new URLSearchParams(qs)), labels, now, (over) => JSON.stringify(over), locked);
  it("gives a chip only to a filter that narrows, and a remove link to each one that can come off", () => {
    // The default years always have a value: a chip, no remove link.
    expect(items("type=full_time_faculty&from=2020&to=2026")).toEqual([
      { group: "Person type", value: "Full-time faculty", removeHref: '{"types":[]}' },
      { group: "Published", value: "2020 or later", removeHref: null },
    ]);
    // Narrowed years go back to the default range; every person type has no chip.
    expect(items("type=any&unit=dept:N1&from=2023&to=2023")).toEqual([
      { group: "Org unit", value: "Medicine", removeHref: '{"units":[]}' },
      { group: "Published", value: "2023", removeHref: '{"from":2020,"to":2026}' },
    ]);
    // Every filter set: one chip each, in this order, each with its own remove link.
    expect(items("unit=dept:N1&unit=dept:N2&type=full_time_faculty&inst=HSS&inst=WCMC&from=2021&to=2023&area=area_a")).toEqual([
      { group: "Org units", value: "Medicine; Pediatrics", removeHref: '{"units":[]}' },
      { group: "Person type", value: "Full-time faculty", removeHref: '{"types":[]}' },
      { group: "Primary institution", value: "HSS; WCMC", removeHref: '{"insts":[]}' },
      { group: "Published", value: "2021 to 2023", removeHref: '{"from":2020,"to":2026}' },
      { group: "Research area", value: "Example area", removeHref: '{"areas":[]}' },
    ]);
    // Without `href` a chip that can come off still has a link (a string), one that cannot has null.
    expect(
      portfolioScopeItems(parsePortfolioParams(new URLSearchParams("type=full_time_faculty&from=2020&to=2026")), labels, now).map((i) => i.removeHref),
    ).toEqual(["", null]);
  });
  it("keeps the chip of the unit or research area a page is about: no remove link on the locked group, the others as before", () => {
    const qs = "type=full_time_faculty&unit=dept:N1&from=2021&to=2023&area=area_a";
    const hrefs = (locked: "units" | "areas" | null) => items(qs, locked).map((i) => [i.group, i.removeHref]);
    expect(hrefs(null)).toEqual([
      ["Org unit", '{"units":[]}'],
      ["Person type", '{"types":[]}'],
      ["Published", '{"from":2020,"to":2026}'],
      ["Research area", '{"areas":[]}'],
    ]);
    // A unit page: its unit stays, the rest come off.
    expect(hrefs("units")).toEqual([
      ["Org unit", null],
      ["Person type", '{"types":[]}'],
      ["Published", '{"from":2020,"to":2026}'],
      ["Research area", '{"areas":[]}'],
    ]);
    // An area page: its area stays; a unit narrowing its people comes off.
    expect(hrefs("areas")).toEqual([
      ["Org unit", '{"units":[]}'],
      ["Person type", '{"types":[]}'],
      ["Published", '{"from":2020,"to":2026}'],
      ["Research area", null],
    ]);
    // Locking changes only the link: the chips and their words are the same.
    expect(items(qs, "units").map((i) => [i.group, i.value])).toEqual(items(qs).map((i) => [i.group, i.value]));
    // A locked group with no filter set adds no chip.
    expect(items("type=any&from=2020&to=2026", "units")).toEqual([{ group: "Published", value: "2020 or later", removeHref: null }]);
  });

  it("reads as the spec's line", () => {
    expect(text("type=full_time_faculty&from=2020&to=2026")).toBe("Person type: Full-time faculty · Published: 2020 or later");
  });
  it("names one unit, lists several in full, and states a closed year range", () => {
    expect(text("type=any&unit=dept:N1&from=2021&to=2023&area=area_a")).toBe("Org unit: Medicine · Published: 2021 to 2023 · Research area: Example area");
    expect(text("type=any&unit=dept:N1&unit=dept:N2&from=2023&to=2023")).toBe("Org units: Medicine; Pediatrics · Published: 2023");
    // No `type` in the URL is full-time faculty, and the line says so.
    expect(text("unit=dept:N1&from=2021&to=2023")).toBe("Org unit: Medicine · Person type: Full-time faculty · Published: 2021 to 2023");
  });
});

describe("the page states (spec M)", () => {
  const p = (qs: string) => parsePortfolioParams(new URLSearchParams(qs));
  it("is one unit, one area (a unit then narrows its people), several, or all of WCM", () => {
    expect(portfolioState(p(""))).toEqual({ kind: "wcm" });
    expect(portfolioState(p("unit=dept:N1"))).toEqual({ kind: "unit", unit: "dept:N1", type: "dept" });
    expect(portfolioState(p("area=a1"))).toEqual({ kind: "area", area: "a1" });
    expect(portfolioState(p("area=a1&unit=dept:N1"))).toEqual({ kind: "area", area: "a1" });
    expect(portfolioState(p("unit=dept:N1&unit=dept:N2"))).toEqual({ kind: "several" });
    expect(portfolioState(p("area=a1&area=a2"))).toEqual({ kind: "several" });
  });
  it("lists one level down by default, disables what has nothing under it, and round-trips", () => {
    expect([defaultUnitTab(p("")), defaultUnitTab(p("unit=dept:N1")), defaultUnitTab(p("unit=div:V1")), defaultUnitTab(p("unit=center:C1")), defaultUnitTab(p("area=a1"))]).toEqual([
      "dept",
      "div",
      "area",
      "dept",
      "dept",
    ]);
    expect(disabledUnitTabs(p("unit=div:V1"))).toEqual(["dept", "div"]);
    // A disabled tab in a link falls back to the page's default.
    expect(p("unit=dept:N1&by=dept").by).toBe("div");
    expect(p("area=a1&by=area").by).toBe("dept");
    expect(p("unit=dept:N1&by=center").by).toBe("center");
    // A center's page never lists the other centers beside it: Centers is off, Departments the default.
    expect(disabledUnitTabs(p("unit=center:C1"))).toEqual(["center"]);
    expect(p("unit=center:C1&by=center").by).toBe("dept");
    expect(p("unit=center:C1&by=area").by).toBe("area");
    expect(portfolioQueryString(p("unit=dept:N1&from=2020&to=2021"))).toBe("unit=dept%3AN1&type=full_time_faculty&from=2020&to=2021");
    expect(portfolioQueryString(p("unit=dept:N1&from=2020&to=2021&by=area"))).toBe("unit=dept%3AN1&type=full_time_faculty&from=2020&to=2021&by=area");
  });
});
