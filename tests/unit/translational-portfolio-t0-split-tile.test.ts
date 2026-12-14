/**
 * Report 26's "T0 and T1 cited downstream" tile and the T0 split: three rows
 * under the headline (T0 Mechanism and discovery, T0 Animal models, T1), each
 * counted by report 27 under the params its links carry. Only when the page
 * asks (`byPart`) and the viewer can see the split; otherwise the tile and its
 * reads are as before. Report 27's loaders are mocked (their counts are
 * `downstream-reach-t0-substage.test.tsx`'s); fixture values are invented.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ reach: vi.fn(), citedOfTotal: vi.fn() }));

vi.mock("@/lib/db", () => ({ db: { read: {}, write: {} }, prisma: {} }));
vi.mock("@/lib/edit/downstream-reach-report", async (actual) => {
  const real = await actual<typeof import("@/lib/edit/downstream-reach-report")>();
  return {
    ...real,
    canViewDownstreamReachReport: async () => true,
    resolveReachParams: async (p: unknown) => p,
    loadReach: h.reach,
    loadReachCitedOfTotal: h.citedOfTotal,
  };
});

import { loadPortfolioReachTile } from "@/lib/edit/downstream-reach-entry";
import { parseReachParams } from "@/lib/edit/downstream-reach-report";
import { parsePortfolioParams } from "@/lib/edit/translational-portfolio-report";

const WCM = { cwid: "view001", isSuperuser: true, isCommsSteward: false } as Parameters<typeof loadPortfolioReachTile>[1];
const PARTNER = { ...WCM, cwid: "net1@cornell.edu" };
const P = parsePortfolioParams(new URLSearchParams("unit=dept:N1&from=2020&to=2024"));
const qsOf = (href: string) => new URLSearchParams(href.slice(href.indexOf("?") + 1));

beforeEach(() => {
  vi.clearAllMocks();
  h.reach.mockResolvedValue({ groups: { reach: 30, reviews: 0, none: 70 }, subs: { gtp: 10, clinical: 20 }, scopeTotal: 100 });
  // Counted under the row's own params: T0 with a part, or T1.
  h.citedOfTotal.mockImplementation(async (p: { stages: string[]; substage?: { part: string | null } }) =>
    p.stages[0] === "T1" ? { cited: 12, total: 30 } : p.substage?.part === "animal" ? { cited: 10, total: 25 } : { cited: 8, total: 45 },
  );
});
afterEach(() => vi.unstubAllEnvs());

describe("the tile's rows by T0 part", () => {
  it("are absent, and nothing more is read, with the flag off, for a partner session, or when the page does not ask", async () => {
    vi.stubEnv("REPORT_T0_SUBSTAGE", "off");
    const off = await loadPortfolioReachTile(P, WCM, { byPart: true });
    vi.stubEnv("REPORT_T0_SUBSTAGE", "on");
    const partner = await loadPortfolioReachTile(P, PARTNER, { byPart: true });
    const notAsked = await loadPortfolioReachTile(P, WCM);
    for (const t of [off, partner, notAsked]) {
      expect(t).toMatchObject({ cited: 30, total: 100 });
      expect(t && "byPart" in t).toBe(false);
    }
    expect(partner).toEqual(off);
    expect(h.citedOfTotal).not.toHaveBeenCalled();
  });

  it("are the three rows, each number report 27's count under the link it carries", async () => {
    vi.stubEnv("REPORT_T0_SUBSTAGE", "on");
    const t = (await loadPortfolioReachTile(P, WCM, { byPart: true }))!;
    // The headline is what it was.
    expect(t).toMatchObject({ cited: 30, total: 100 });
    expect(t.byPart!.map((r) => [r.key, r.label, r.cited, r.total])).toEqual([
      ["mech", "T0 Mechanism and discovery", 8, 45],
      ["animal", "T0 Animal models", 10, 25],
      ["T1", "T1", 12, 30],
    ]);
    expect(t.byPart!.reduce((n, r) => n + r.cited, 0)).toBe(t.cited);
    expect(t.byPart!.reduce((n, r) => n + r.total, 0)).toBe(t.total);
    expect(t.byPart!.map((r) => qsOf(r.citedHref).getAll("stage"))).toEqual([["T0-mech"], ["T0-animal"], ["T1"]]);
    for (const r of t.byPart!) {
      expect(r.citedHref.startsWith("/edit/reports/27?")).toBe(true);
      expect(qsOf(r.citedHref).get("grp")).toBe("reach");
      expect(qsOf(r.totalHref).get("show")).toBe("all");
      expect(qsOf(r.totalHref).getAll("stage")).toEqual(qsOf(r.citedHref).getAll("stage"));
      // The page's own filters ride on every link.
      expect(qsOf(r.citedHref).getAll("unit")).toEqual(["dept:N1"]);
      expect([qsOf(r.citedHref).get("from"), qsOf(r.citedHref).get("to")]).toEqual(["2020", "2024"]);
    }
    // Each T0 count was taken under what its link parses back to, for a viewer
    // who can see the split; T1 is the headline less the two parts, not a third read.
    const counted = h.citedOfTotal.mock.calls.map((c) => c[0]);
    expect(counted.map((p) => [p.stages, p.substage?.part ?? null])).toEqual([
      [["T0"], "mech"],
      [["T0"], "animal"],
    ]);
    const back = parseReachParams(qsOf(t.byPart![1].citedHref), { t0Substage: true });
    expect([back.stages, back.substage?.part]).toEqual([["T0"], "animal"]);
  });
});
