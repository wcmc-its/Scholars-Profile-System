/** "Open, land on your own units" (reports 24 to 27): a bare first visit is
 *  redirected to the report filtered to the units the viewer administers, and
 *  nothing else is: any query string is taken as it is. Report 26's landing
 *  is here whole (its filters hold institutions apart), with report 27's
 *  institution cases, which follow it; reports 24, 25 and 27 have theirs
 *  beside their own tests. Fixture units are invented. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ manageable: vi.fn() }));
vi.mock("@/lib/db", () => ({ db: { read: {}, write: {} }, prisma: {} }));
vi.mock("@/lib/edit/manageable-units", () => ({ loadManageableUnits: h.manageable }));

import { parseReachParams, reachLanding } from "@/lib/edit/downstream-reach-report";
import { MAX_LANDING_QUERY_LENGTH, REPORTS, reportLandingHref } from "@/lib/edit/report-registry";
import {
  defaultYears,
  parsePortfolioReportParams,
  portfolioLanding,
  portfolioQueryString,
} from "@/lib/edit/translational-portfolio-report";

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
const parse = (qs: string) => parsePortfolioReportParams(new URLSearchParams(qs));
const YEARS = `from=${defaultYears().from}&to=${defaultYears().to}`;

beforeEach(() => {
  h.manageable.mockReset().mockResolvedValue(units());
});

describe("report 26's landing", () => {
  it("one unit, and several: `unit`, all of them together, under the report's default years", async () => {
    h.manageable.mockResolvedValue(units({ departments: [{ code: "N1" }] }));
    expect(await portfolioLanding(ADMIN)).toBe(`unit=dept%3AN1&${YEARS}`);
    h.manageable.mockResolvedValue(
      units({ departments: [{ code: "N1" }], divisions: [{ code: "D5" }], centers: [{ code: "C7" }] }),
    );
    const many = parse((await portfolioLanding(ADMIN))!);
    expect(many.units).toEqual(["dept:N1", "div:D5", "center:C7"]);
    expect(many.insts).toEqual([]);
    // Nothing else differs from the bare URL.
    expect({ ...many, units: [], by: parse("").by }).toEqual(parse(""));
    // The tab is the unit page's own default, so the URL does not carry one.
    expect(new URLSearchParams((await portfolioLanding(ADMIN))!).has("by")).toBe(false);
  });

  it("institution grants: `inst`, however many (they are OR-ed there)", async () => {
    h.manageable.mockResolvedValue(units({ institutions: [{ code: "Q1" }] }));
    expect(await portfolioLanding(ADMIN)).toBe(`${YEARS}&inst=Q1`);
    h.manageable.mockResolvedValue(units({ institutions: [{ code: "Q1" }, { code: "Q2" }] }));
    const p = parse((await portfolioLanding(ADMIN))!);
    expect(p.insts).toEqual(["Q1", "Q2"]);
    expect(p.units).toEqual([]);
  });

  it("an institution beside another unit: `unit` AND `inst` is not either-or, so everything", async () => {
    h.manageable.mockResolvedValue(units({ departments: [{ code: "N1" }], institutions: [{ code: "Q1" }] }));
    expect(await portfolioLanding(ADMIN)).toBeNull();
  });

  it("no units: a superuser, a comms steward, a by-name holder, a core's administrator", async () => {
    h.manageable.mockResolvedValue(units({ departments: [{ code: "N1" }] }));
    expect(await portfolioLanding(SUPER)).toBeNull();
    expect(await portfolioLanding({ ...ADMIN, isCommsSteward: true })).toBeNull();
    expect(h.manageable).not.toHaveBeenCalled();
    h.manageable.mockResolvedValue(units());
    expect(await portfolioLanding(ADMIN)).toBeNull();
    h.manageable.mockResolvedValue(units({ cores: [{ code: "K1" }] }));
    expect(await portfolioLanding(ADMIN)).toBeNull();
  });

  it("a value the report's parser would drop lands on everything, not on a narrower view", async () => {
    h.manageable.mockResolvedValue(units({ institutions: [{ code: "Q1" }, { code: "bad/code" }] }));
    expect(await portfolioLanding(ADMIN)).toBeNull();
  });
});

describe("report 27's landing holds institutions apart as report 26's does", () => {
  const reach = (qs: string) => parseReachParams(new URLSearchParams(qs));

  it("two institution grants: both, as repeated `inst` (they are OR-ed), not everything", async () => {
    h.manageable.mockResolvedValue(units({ institutions: [{ code: "Q1" }, { code: "Q2" }] }));
    const qs = await reachLanding(ADMIN);
    expect(qs).not.toBeNull();
    expect(new URLSearchParams(qs!).getAll("inst")).toEqual(["Q1", "Q2"]);
    expect(new URLSearchParams(qs!).getAll("unit")).toEqual([]);
    // Nothing else differs from the report's defaults.
    expect(reach(qs!)).toEqual({ ...reach(""), insts: ["Q1", "Q2"] });
  });

  it("an institution beside another unit: `unit` AND `inst` is not either-or, so everything", async () => {
    h.manageable.mockResolvedValue(units({ departments: [{ code: "N1" }], institutions: [{ code: "Q1" }] }));
    expect(await reachLanding(ADMIN)).toBeNull();
  });

  it("a value the report's parser would drop lands on everything, not on a narrower view", async () => {
    h.manageable.mockResolvedValue(units({ institutions: [{ code: "Q1" }, { code: "bad/code" }] }));
    expect(await reachLanding(ADMIN)).toBeNull();
  });
});

describe("only a truly bare URL lands", () => {
  const BASE = "/edit/reports/translational-portfolio";
  const at = (qs: string, who = ADMIN) => reportLandingHref(REPORTS["26"], BASE, new URLSearchParams(qs), who as never);

  it("the bare URL redirects to the unit filter; anything with a query string is taken as it is", async () => {
    h.manageable.mockResolvedValue(units({ departments: [{ code: "N1" }] }));
    expect(await at("")).toBe(`${BASE}?unit=dept%3AN1&${YEARS}`);
    for (const qs of [
      // "Clear all" and "All of WCM": the defaults spelled out.
      portfolioQueryString(parse("")),
      // Another unit, a research area, the landed URL itself, view state alone.
      `unit=dept%3AN2&${YEARS}`,
      `${YEARS}&area=area_a`,
      `unit=dept%3AN1&${YEARS}`,
      "view=activities",
    ]) {
      expect(await at(qs), qs).toBeNull();
    }
    // The explicit "everything" state is every unit.
    expect(parse(portfolioQueryString(parse(""))).units).toEqual([]);
    expect(parse(portfolioQueryString(parse(""))).insts).toEqual([]);
    // Asked once: only the bare request reads the viewer's units.
    expect(h.manageable).toHaveBeenCalledTimes(1);
  });

  it("a superuser's bare URL renders as it is, and a report with no landing never redirects", async () => {
    h.manageable.mockResolvedValue(units({ departments: [{ code: "N1" }] }));
    expect(await at("", SUPER)).toBeNull();
    for (const n of ["3", "7", "8", "15"] as const) {
      expect(await reportLandingHref(REPORTS[n], "/edit/reports/x", new URLSearchParams(), ADMIN as never), n).toBeNull();
    }
    expect(h.manageable).not.toHaveBeenCalled();
  });

  it("a landing too long for the edge's query-string limit is not redirected to: every unit", async () => {
    const def = (qs: string) => ({ ...REPORTS["24"], landing: async () => qs }) as (typeof REPORTS)["24"];
    const at = (qs: string) => reportLandingHref(def(qs), "/edit/reports/x", new URLSearchParams(), ADMIN as never);
    const fits = "a".repeat(MAX_LANDING_QUERY_LENGTH);
    expect(await at(fits)).toBe(`/edit/reports/x?${fits}`);
    expect(await at(`${fits}a`)).toBeNull();
    // Under the edge's 2,048 bytes, with room for what the page adds.
    expect(MAX_LANDING_QUERY_LENGTH).toBeLessThan(2048);
    // A real viewer with a great many units, through report 24's own landing.
    h.manageable.mockResolvedValue(units({ departments: Array.from({ length: 200 }, (_, i) => ({ code: `N${1000 + i}` })) }));
    expect(await reportLandingHref(REPORTS["24"], "/edit/reports/x", new URLSearchParams(), ADMIN as never)).toBeNull();
    h.manageable.mockResolvedValue(units({ departments: [{ code: "N1" }, { code: "N2" }] }));
    expect(await reportLandingHref(REPORTS["24"], "/edit/reports/x", new URLSearchParams(), ADMIN as never)).toContain(
      "unit=dept%3AN1&unit=dept%3AN2",
    );
  });

  it("reports 24 to 27 each have a landing, and no other report does", () => {
    const landed = Object.values(REPORTS)
      .filter((d) => d.gate === "admin" && d.landing)
      .map((d) => d.n);
    expect(landed).toEqual(["24", "25", "26", "27"]);
  });
});
