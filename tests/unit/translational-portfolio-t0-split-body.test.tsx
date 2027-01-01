/**
 * @vitest-environment jsdom
 *
 * Report 26's page and the T0 split. Flag off, or a Cornell Ithaca partner
 * session with it on: the page asks its loaders for nothing more and draws
 * what it drew. A WCM sign-in with the flag on: T0 in two parts on every bar
 * that has the counts, two legend entries, the "Tests a therapy" line under
 * the publications and grants rows, the About entries, and the tile's three
 * rows. The loaders are mocked; fixture units and counts are invented.
 */
import { cleanup, render, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ portfolio: vi.fn(), tile: vi.fn() }));

vi.mock("@/lib/db", () => ({ db: { read: {}, write: {} }, prisma: {} }));
vi.mock("@/lib/edit/translational-portfolio-report", async (actual) => ({
  ...(await actual<typeof import("@/lib/edit/translational-portfolio-report")>()),
  loadPortfolio: h.portfolio,
  loadPortfolioChoices: async () => ({
    facets: { roleCategories: [], departments: [{ value: "dept:N1", label: "Department of Examples", count: 40, divisions: [] }], centers: [], institutions: [] },
    labels: new Map([["dept:N1", "Department of Examples"]]),
    areas: [],
  }),
}));
vi.mock("@/lib/edit/downstream-reach-entry", () => ({ loadPortfolioReachTile: h.tile }));
vi.mock("@/lib/edit/bibliometrics-access", () => ({ loadBibliometricsAccess: async () => new Set<string>() }));

import { renderTranslationalPortfolioReport } from "@/components/edit/reports/translational-portfolio-body";
import type { PortfolioReachTile } from "@/lib/edit/downstream-reach-entry";
import type { AdminReportProps } from "@/components/edit/reports/report-registry";
import type { PortfolioData, T0Pair } from "@/lib/edit/translational-portfolio-report";

const WCM = { cwid: "sup0001", isSuperuser: true, isCommsSteward: false } as AdminReportProps["session"];
const PARTNER = { ...WCM, cwid: "net1@cornell.edu" } as AdminReportProps["session"];
const BASE = "/edit/reports/translational-portfolio";
const counts = { T0: 40, T1: 30, T2: 20, "T3-4": 10, none: 25 };
const grantCounts = { T0: 4, T1: 2, T2: 2, "T3-4": 2, none: 6 };
const none = { T0: 0, T1: 1, T2: 1, "T3-4": 0, none: 0 };
const T0: T0Pair = {
  pubs: { parts: { mech: 20, animal: 15, unlabelled: 5 }, therapy: { T0: 9, T1: 6 } },
  grants: { parts: { mech: 1, animal: 3, unlabelled: 0 }, therapy: { T0: 2, T1: 0 } },
};
const year = (y: number) => ({ year: y, counts, grants: 6, trials: 1, trialCounts: none, grantCounts, trialStarts: none });
const PLAIN: PortfolioData = {
  all: counts,
  grants: 16,
  trials: 2,
  byYear: [year(2020), year(2021)],
  trialStages: { all: none, baseline: none },
  grantStages: { all: grantCounts, baseline: grantCounts },
  baseline: counts,
  baselineActivities: null,
  table: [
    { key: "N1", label: "Department of Examples", href: "unit=dept%3AN1&from=2020&to=2021", note: "", noteHref: null, gaps: [], counts, grants: 16, trials: 2, trialCounts: none, grantCounts },
  ],
  areaOrder: [],
  scholars: { total: 0, rows: [] },
  person: null,
  activities: { total: 0, pmids: [] },
  grantList: { total: 0, rows: [] },
  trialList: { total: 0, rows: [] },
  page: { state: { kind: "wcm" }, reference: null, leader: null, scholarCount: 0, overlap: [] },
};
const SPLIT: PortfolioData = {
  ...PLAIN,
  t0: { ...T0, baseline: null },
  byYear: PLAIN.byYear.map((y) => ({ ...y, t0: T0 })),
  table: PLAIN.table.map((r) => ({ ...r, t0: T0 })),
};
const href = (stage: string, tail: string) => `/edit/reports/27?stage=${stage}&basis=cy&from=2020&to=2021&${tail}`;
const TILE: PortfolioReachTile = {
  cited: 30,
  total: 70,
  citedHref: href("T0&stage=T1", "grp=reach"),
  totalHref: href("T0&stage=T1", "show=all"),
  openHref: href("T0&stage=T1", ""),
  parts: [{ sub: "gtp", label: "cited by guidelines and policy, registered trials or patents", papers: 30, href: href("T0&stage=T1", "grp=reach&sub=gtp") }],
};
const BY_PART: PortfolioReachTile["byPart"] = [
  { key: "mech", label: "T0 Mechanism and discovery", cited: 8, total: 25, citedHref: href("T0-mech", "grp=reach"), totalHref: href("T0-mech", "show=all") },
  { key: "animal", label: "T0 Animal models", cited: 10, total: 15, citedHref: href("T0-animal", "grp=reach"), totalHref: href("T0-animal", "show=all") },
  { key: "T1", label: "T1", cited: 12, total: 30, citedHref: href("T1", "grp=reach"), totalHref: href("T1", "show=all") },
];
const SP = { from: "2020", to: "2021" };

async function page(session = WCM, searchParams: AdminReportProps["searchParams"] = SP) {
  const out = await renderTranslationalPortfolioReport({ n: "26", session, searchParams, basePath: BASE });
  return render(
    <>
      <div data-testid="about">{out.about}</div>
      <div data-testid="main">{out.main}</div>
    </>,
  );
}

beforeEach(() => {
  h.portfolio.mockReset().mockResolvedValue(PLAIN);
  h.tile.mockReset().mockResolvedValue(TILE);
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("without the split", () => {
  it("flag off: the loaders are asked as before and nothing of the split is drawn", async () => {
    vi.stubEnv("REPORT_T0_SUBSTAGE", "off");
    const { container } = await page();
    expect(h.portfolio.mock.calls[0]).toHaveLength(2);
    expect(h.tile.mock.calls[0]).toHaveLength(2);
    // ("animal models", lower case, is in T0's own long-standing definition.)
    expect(container.textContent).not.toMatch(/Animal models|Mechanism and discovery|Tests a therapy|[Nn]ot labelled|two parts/);
    expect(container.querySelector("[data-part], [data-testid^='portfolio-therapy'], [data-testid='portfolio-reach-parts']")).toBeNull();
    expect(within(container).getByTestId("portfolio-reach-split")).toBeTruthy();
  });

  it("a partner session with the flag on gets the same page, byte for byte", async () => {
    vi.stubEnv("REPORT_T0_SUBSTAGE", "off");
    const off = (await page()).container.innerHTML;
    cleanup();
    vi.stubEnv("REPORT_T0_SUBSTAGE", "on");
    const partner = await page(PARTNER);
    expect(h.portfolio.mock.calls[1]).toHaveLength(2);
    expect(h.tile.mock.calls[1]).toHaveLength(2);
    // React's generated ids differ between renders; nothing else may.
    const stable = (html: string) => html.replace(/(_r_|:r)[0-9a-z]+_?:?/g, "ID").replace(/radix-[^"]+/g, "ID");
    expect(stable(partner.container.innerHTML)).toBe(stable(off));
  });
});

describe("with the split (a WCM sign-in, the flag on)", () => {
  beforeEach(() => {
    vi.stubEnv("REPORT_T0_SUBSTAGE", "on");
    h.portfolio.mockResolvedValue(SPLIT);
    h.tile.mockResolvedValue({ ...TILE, byPart: BY_PART });
  });

  it("asks both loaders for it", async () => {
    await page();
    expect(h.portfolio.mock.calls[0][2]).toEqual({ split: true });
    expect(h.tile.mock.calls[0][2]).toEqual({ byPart: true });
  });

  it("draws T0 in two parts inside T0's own width, each part its own count and list", async () => {
    const { container } = await page();
    const mech = within(container).getByTestId("portfolio-mix-pubs-all-T0-mech");
    const animal = within(container).getByTestId("portfolio-mix-pubs-all-T0-animal");
    // Not labelled is drawn with Mechanism and discovery: 20 + 5 of 40, and 15 of 40.
    expect(mech.getAttribute("aria-label")).toBe("T0 Mechanism and discovery, 2020 to 2021: 25 publications, 25%");
    expect(animal.getAttribute("aria-label")).toBe("T0 Animal models, 2020 to 2021: 15 publications, 15%");
    const group = mech.closest("[data-stage='T0']") as HTMLElement;
    expect(group.contains(animal)).toBe(true);
    // 40 of 100 staged; the parts share that width 25 : 15, and their labels add up to T0's.
    expect(group.style.width).toBe("40%");
    expect([mech.parentElement!.style.width, animal.parentElement!.style.width]).toEqual(["62.5%", "37.5%"]);
    expect([mech.textContent, animal.textContent]).toEqual(["25%", "15%"]);
    // The hatch is on the Animal models part only, over T0's colour.
    expect((animal.querySelector("span") as HTMLElement).style.background).toContain("repeating-linear-gradient");
    expect((mech.querySelector("span") as HTMLElement).style.background).not.toContain("gradient");
    // The other stages are one segment each, as before; the whole T0 segment is gone.
    expect(within(container).getByTestId("portfolio-mix-pubs-all-T1")).toBeTruthy();
    expect(within(container).queryByTestId("portfolio-mix-pubs-all-T0")).toBeNull();
    // Grants too; trials have no parts.
    expect(within(container).getByTestId("portfolio-mix-grants-all-T0-animal").getAttribute("aria-label")).toBe("T0 Animal models, 2020 to 2021: 3 grants, 30%");
    expect(container.querySelector("[data-testid^='portfolio-mix-trials-all-T0']")).toBeNull();
    // By year rows and the unit table's bars.
    expect(within(container).getByTestId("portfolio-mix-pubs-2021-T0-animal")).toBeTruthy();
    expect(within(container).getByTestId("portfolio-table-seg-N1-T0-mech").getAttribute("aria-label")).toBe(
      "Department of Examples: 25 T0 Mechanism and discovery publications, 25%",
    );
    expect(within(container).getByTestId("portfolio-ref-scope").querySelectorAll("[data-part]")).toHaveLength(2);
  });

  it("names the two parts in the legend in place of T0's one entry", async () => {
    const { container } = await page();
    const legend = within(container).getByTestId("portfolio-mix-legend");
    expect([...legend.children].map((x) => x.textContent)).toEqual([
      "T0 Basic research: Mechanism and discovery",
      "T0 Basic research: Animal models",
      "T1 Early clinical research",
      "T2 Clinical efficacy",
      "T3–4 Practice and population health",
    ]);
    expect(within(container).getByTestId("portfolio-by-activity").textContent).toContain("T0 is shown in two parts.");
  });

  it("puts Tests a therapy under the publications and grants rows, each count a list", async () => {
    const { container } = await page();
    expect(within(container).getByTestId("portfolio-therapy-pubs").textContent).toBe("Tests a therapy9 of 40 T0 publications·6 of 30 T1");
    expect(within(container).getByTestId("portfolio-therapy-grants").textContent).toBe("Tests a therapy2 of 4 T0 grants·0 of 2 T1");
    expect(within(container).queryByTestId("portfolio-therapy-trials")).toBeNull();
    for (const id of ["portfolio-therapy-pubs-T0", "portfolio-therapy-pubs-T1", "portfolio-therapy-grants-T0"]) {
      expect(within(container).getByTestId(id).tagName, id).toBe("BUTTON");
    }
    // A zero has no list to open.
    expect(within(container).queryByTestId("portfolio-therapy-grants-T1")).toBeNull();
  });

  it("lists the tile's three rows in place of the split line, each number a link into report 27", async () => {
    const { container } = await page();
    expect(within(container).queryByTestId("portfolio-reach-split")).toBeNull();
    expect(within(container).getByTestId("portfolio-reach-cited").textContent).toBe("30");
    expect(within(container).getByTestId("portfolio-reach-parts").textContent).toBe(
      "T0 Mechanism and discovery8 of 2532%T0 Animal models10 of 1567%T112 of 3040%",
    );
    for (const r of BY_PART!) {
      expect(within(container).getByTestId(`portfolio-reach-part-${r.key}-cited`).getAttribute("href")).toBe(r.citedHref);
      expect(within(container).getByTestId(`portfolio-reach-part-${r.key}-total`).getAttribute("href")).toBe(r.totalHref);
    }
    expect(within(container).getByTestId("portfolio-reach-open")).toBeTruthy();
  });

  it("explains the parts in About, with the known limit and that they are for staff", async () => {
    const { container } = await page();
    const about = within(container).getByTestId("about").textContent ?? "";
    for (const text of [
      "Mechanism and discovery: T0 work with no experiment in a living animal",
      "Animal models: T0 work that includes an experiment in a living animal.",
      "Tests a therapy: The work tests a drug, device, procedure or other intervention, at any stage.",
      "Animal work the abstract does not mention is missed.",
      "For staff use. These labels are not shown on public pages.",
    ])
      expect(about).toContain(text);
  });
});
