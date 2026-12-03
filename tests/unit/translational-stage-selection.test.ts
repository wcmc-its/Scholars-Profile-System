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
  const text = (qs: string) => portfolioScopeItems(parsePortfolioParams(new URLSearchParams(qs)), labels, now).map((i) => i.text).join(" · ");
  it("gives a chip only to a filter that narrows, and a remove link to each one that can come off", () => {
    const items = (qs: string) =>
      portfolioScopeItems(parsePortfolioParams(new URLSearchParams(qs)), labels, now, (over) => JSON.stringify(over));
    // The default years always have a value: a chip, no remove link.
    expect(items("type=full_time_faculty&from=2020&to=2026")).toEqual([
      { text: "Full-time faculty", title: "Person types: Full-time faculty", removeHref: '{"types":[]}' },
      { text: "Published 2020 or later", title: "Published: 2020–2026" },
    ]);
    // Narrowed years go back to the default range; every person type has no chip.
    const narrowed = items("type=any&unit=dept:N1&from=2023&to=2023");
    expect(narrowed.map((i) => i.removeHref)).toEqual(['{"units":[]}', '{"from":2020,"to":2026}']);
  });

  it("reads as the spec's line", () => {
    expect(text("type=full_time_faculty&from=2020&to=2026")).toBe("Full-time faculty · Published 2020 or later");
  });
  it("names one unit, summarizes several, and states a closed year range", () => {
    expect(text("type=any&unit=dept:N1&from=2021&to=2023&area=area_a")).toBe("Medicine · Published 2021 to 2023 · Example area");
    expect(text("type=any&unit=dept:N1&unit=dept:N2&from=2023&to=2023")).toBe("Medicine and 1 more org unit · Published 2023");
    // No `type` in the URL is full-time faculty, and the line says so.
    expect(text("unit=dept:N1&from=2021&to=2023")).toBe("Medicine · Full-time faculty · Published 2021 to 2023");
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
