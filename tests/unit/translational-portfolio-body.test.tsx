/**
 * @vitest-environment jsdom
 *
 * Report 26's page (`translational-portfolio-body.tsx`): its door into report
 * 27 (the "T0 and T1 later cited by clinical studies" tile is drawn only when
 * its loader returns one, its two numbers are links to the lists they count,
 * and the page is what it was without it), and the redesign's rules — shares
 * among staged publications, Stage assigned beside them, gaps marked in their
 * cells, the table's first rows until "View all", "–" for a stage with no
 * papers, and no scholar list in a printout over the export cap. The loaders
 * are mocked; that the numbers equal the lists is
 * `downstream-reach-report.test.ts`. Fixture units, areas, people and counts
 * are invented.
 */
import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ portfolio: vi.fn(), tile: vi.fn(), access: vi.fn() }));

vi.mock("@/lib/db", () => ({ db: { read: {}, write: {} }, prisma: {} }));
vi.mock("@/lib/edit/translational-portfolio-report", async (actual) => ({
  ...(await actual<typeof import("@/lib/edit/translational-portfolio-report")>()),
  loadPortfolio: h.portfolio,
  loadPortfolioChoices: async () => ({
    facets: {
      roleCategories: [{ value: "full_time_faculty", label: "Full-time faculty", count: 30 }],
      departments: [{ value: "dept:N1", label: "Department of Examples", count: 40, divisions: [] }],
      centers: [],
      institutions: [],
    },
    labels: new Map([["dept:N1", "Department of Examples"]]),
    areas: [{ id: "area_a", label: "Example area" }],
  }),
}));
vi.mock("@/lib/edit/downstream-reach-entry", () => ({ loadPortfolioReachTile: h.tile }));
vi.mock("@/lib/edit/bibliometrics-access", () => ({ loadBibliometricsAccess: h.access }));

import { renderTranslationalPortfolioReport } from "@/components/edit/reports/translational-portfolio-body";
import { PaperAreas } from "@/components/edit/reports/translational-portfolio-parts";
import type { PortfolioReachTile } from "@/lib/edit/downstream-reach-entry";
import type { AdminReportProps } from "@/lib/edit/report-registry";
import { parsePortfolioParams, type PortfolioData } from "@/lib/edit/translational-portfolio-report";

const SESSION = { cwid: "sup0001", isSuperuser: true, isCommsSteward: false } as AdminReportProps["session"];
const BASE = "/edit/reports/translational-portfolio";
const counts = { T0: 40, T1: 30, T2: 20, "T3-4": 10, none: 25 };
const DATA: PortfolioData = {
  all: counts,
  grants: 12,
  trials: 3,
  byYear: [
    {
      year: 2020,
      counts,
      grants: 6,
      trials: 1,
      trialCounts: { T0: 0, T1: 1, T2: 0, "T3-4": 0, none: 0 },
      grantCounts: { T0: 1, T1: 1, T2: 1, "T3-4": 0, none: 3 },
      trialStarts: { T0: 0, T1: 1, T2: 0, "T3-4": 0, none: 0 },
    },
    {
      year: 2021,
      counts,
      grants: 8,
      trials: 2,
      trialCounts: { T0: 0, T1: 1, T2: 1, "T3-4": 0, none: 0 },
      grantCounts: { T0: 1, T1: 2, T2: 2, "T3-4": 1, none: 2 },
      trialStarts: { T0: 0, T1: 0, T2: 1, "T3-4": 0, none: 0 },
    },
  ],
  trialStages: { all: { T0: 0, T1: 1, T2: 1, "T3-4": 0, none: 1 }, baseline: { T0: 0, T1: 10, T2: 30, "T3-4": 5, none: 15 } },
  grantStages: { all: { T0: 1, T1: 2, T2: 2, "T3-4": 1, none: 6 }, baseline: { T0: 10, T1: 10, T2: 20, "T3-4": 10, none: 50 } },
  baseline: counts,
  baselineActivities: null,
  table: [],
  areaOrder: [],
  scholars: { total: 0, rows: [] },
  person: null,
  activities: { total: 0, pmids: [] },
  grantList: { total: 0, rows: [] },
  trialList: { total: 0, rows: [] },
  page: { state: { kind: "wcm" }, reference: null, leader: null, scholarCount: 0, overlap: [] },
};
const TILE: PortfolioReachTile = {
  cited: 1234,
  total: 5678,
  citedHref: "/edit/reports/27?unit=dept%3AN1&stage=T0&stage=T1&basis=cy&from=2020&to=2021&grp=reach",
  totalHref: "/edit/reports/27?unit=dept%3AN1&stage=T0&stage=T1&basis=cy&from=2020&to=2021&show=all",
  openHref: "/edit/reports/27?unit=dept%3AN1&stage=T0&stage=T1&basis=cy&from=2020&to=2021",
  parts: [
    {
      sub: "gtp",
      label: "cited by guidelines and policy, registered trials or patents",
      papers: 234,
      href: "/edit/reports/27?unit=dept%3AN1&stage=T0&stage=T1&basis=cy&from=2020&to=2021&grp=reach&sub=gtp",
    },
    {
      sub: "clinical",
      label: "cited by clinical studies only",
      papers: 1000,
      href: "/edit/reports/27?unit=dept%3AN1&stage=T0&stage=T1&basis=cy&from=2020&to=2021&grp=reach&sub=clinical",
    },
  ],
};
const SP = { unit: "dept:N1", from: "2020", to: "2021" };

async function page(searchParams: AdminReportProps["searchParams"] = SP) {
  const out = await renderTranslationalPortfolioReport({ n: "26", session: SESSION, searchParams, basePath: BASE });
  return render(<>{out.main}</>);
}
/** The header's slots (the definition, About, the download) above the body. */
async function pageWithHeader(searchParams: AdminReportProps["searchParams"] = SP) {
  const out = await renderTranslationalPortfolioReport({ n: "26", session: SESSION, searchParams, basePath: BASE });
  return render(
    <>
      <div data-testid="subtitle">{out.subtitle}</div>
      <div data-testid="about">{out.about}</div>
      <div data-testid="aside">{out.aside}</div>
      <div data-testid="main">{out.main}</div>
    </>,
  );
}
/** Each tile as [value, label, sub]: the number leads. */
const tiles = (root: HTMLElement) =>
  [...within(root).getByTestId("portfolio-tiles").children].map((t) => [...t.children].map((x) => x.textContent));
/** Each filter chip as [its text, its remove link's name or null, its background]. */
const chips = (root: HTMLElement) =>
  [...within(root).getByTestId("portfolio-scope-line").querySelectorAll("li")].map((li) => [
    li.textContent,
    li.querySelector("a")?.getAttribute("aria-label") ?? null,
    li.className.split(" ").find((c) => c.startsWith("bg-")),
  ]);
/** The filters a chip's remove link leaves on. */
const removes = (root: HTMLElement, name: string) =>
  new URLSearchParams(within(within(root).getByTestId("portfolio-scope-line")).getByRole("link", { name }).getAttribute("href")!.split("?")[1]);

beforeEach(() => {
  h.portfolio.mockReset().mockResolvedValue(DATA);
  h.tile.mockReset().mockResolvedValue(null);
  h.access.mockReset().mockResolvedValue(new Set());
});
afterEach(cleanup);

const THREE = [
  ["125", "Publications", "80% have a stage"],
  ["3", "Clinical trials", "67% have a stage"],
  ["12", "Grants", "50% have a stage"],
];

describe("report 26's Downstream reach tile", () => {

  it("is not drawn when its loader returns none, and the tiles are the three the page has (no areas tile)", async () => {
    const { container } = await page();
    expect(tiles(container)).toEqual(THREE);
    // One card holds every tile: the section is the card, a tile has no box of its own.
    const card = within(container).getByTestId("portfolio-tiles");
    expect(card.tagName).toBe("SECTION");
    for (const c of ["bg-apollo-surface", "border-apollo-border", "border", "rounded-xl"]) expect(card.className.split(" "), c).toContain(c);
    for (const t of card.children) expect(t.className, t.textContent ?? "").not.toMatch(/\bborder\b|rounded|bg-apollo/);
    expect(within(container).queryByTestId("portfolio-reach-cited")).toBeNull();
    expect(container.textContent).not.toContain("cited downstream");
    expect(container.textContent).not.toContain("Areas spanning");
    expect(container.innerHTML).not.toContain("/edit/reports/27");
  });

  it("asks for the tile under the page's own filters and the viewer's session", async () => {
    await page({ ...SP, area: "area_a", stage: "T2" });
    expect(h.tile).toHaveBeenCalledTimes(1);
    expect(h.tile).toHaveBeenCalledWith(
      parsePortfolioParams(new URLSearchParams("unit=dept:N1&from=2020&to=2021&area=area_a&stage=T2")),
      SESSION,
    );
  });

  it("draws N of M after the other tiles, each number a link to the list it counts", async () => {
    h.tile.mockResolvedValue(TILE);
    const { container } = await page();
    const all = tiles(container);
    expect(all.slice(0, 3)).toEqual(THREE);
    expect(all[3]).toEqual([
      "1,234 of 5,678 (22%)",
      "T0 and T1 cited downstream",
      "234 cited by guidelines and policy, registered trials or patents · 1,000 by clinical studies onlyOpen in Downstream reach",
    ]);
    // Report 27's split line: each number opens its part there (Paul, 2026-11-30).
    for (const x of TILE.parts) {
      const a = within(container).getByTestId(`portfolio-reach-split-${x.sub}`);
      expect(a.getAttribute("href")).toBe(x.href);
      expect(a.textContent).toBe(x.papers.toLocaleString());
    }
    // A person type picked on the page: the tile names no population.
    expect(within(container).getByTestId("portfolio-reach-open").getAttribute("href")).toBe(TILE.openHref);
    const cited = within(container).getByTestId("portfolio-reach-cited");
    const total = within(container).getByTestId("portfolio-reach-total");
    expect(cited.getAttribute("href")).toBe(TILE.citedHref);
    expect(cited.textContent).toBe("1,234");
    expect(total.getAttribute("href")).toBe(TILE.totalHref);
    expect(total.textContent).toBe("5,678");
    expect(cited.getAttribute("aria-label")).toBe(
      "1,234 T0 and T1 publications cited downstream, in the Downstream reach report",
    );
    // The same markup as the tiles beside it.
    const el = within(container).getByTestId("portfolio-tiles").children;
    expect(el[3].className).toBe(el[2].className);
    expect([...el[3].children].map((x) => x.className)).toEqual([...el[2].children].map((x) => x.className));
  });

  it("names no population of its own: the tile counts the page's person types, full-time faculty on a bare URL and every type on type=any", async () => {
    h.tile.mockResolvedValue(TILE);
    const { container } = await page();
    expect(h.tile.mock.calls[0][0].types).toEqual(["full_time_faculty"]);
    expect(within(container).queryByTestId("portfolio-reach-population")).toBeNull();
    expect(within(container).getByTestId("portfolio-tiles").textContent).not.toMatch(/full-time faculty/i);
    cleanup();
    h.tile.mockClear();
    await page({ ...SP, type: "any" });
    expect(h.tile.mock.calls[0][0].types).toEqual([]);
  });

  it("follows the stage pick on every tile: the count, a sub-line that describes it, and the list it opens", async () => {
    const fetchMock = vi.fn(async (_u: string) => ({ ok: true, json: async () => ({ rows: [], total: 3, pageSize: 25 }) }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const { container } = await page({ ...SP, stage: "T2" });
      // Each sub-line is the picked stage's share of the items with a stage, not how many have one.
      expect(tiles(container)).toEqual([
        ["20", "Publications in T2", "20% of publications with a stage"],
        ["1", "Clinical trials in T2", "50% of clinical trials with a stage"],
        ["2", "Grants in T2", "33% of grants with a stage"],
      ]);
      fireEvent.click(within(container).getByTestId("portfolio-tile-trials"));
      const panel = within(document.body).getByTestId("bibliometrics-panel");
      expect(panel.querySelector("h2")!.textContent).toBe("Clinical trials in T2");
      expect(within(panel).getByTestId("bibliometrics-panel-count").textContent).toBe("1 clinical trial");
      await waitFor(() => expect(fetchMock).toHaveBeenCalled());
      expect(fetchMock.mock.calls[0][0]).toBe("/api/edit/reports/translational-portfolio/items?unit=dept%3AN1&type=full_time_faculty&from=2020&to=2021&stage=T2&kind=trials&page=1");
      expect(within(panel).getByTestId("bibliometrics-panel-link").getAttribute("href")).toBe(`${BASE}?unit=dept%3AN1&type=full_time_faculty&from=2020&to=2021&stage=T2&view=trials#items`);
      // Publications keeps the stage pick, as its figure does.
      fireEvent.click(within(container).getByTestId("portfolio-tile-papers"));
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
      expect(new URL(fetchMock.mock.calls[1][0], "http://x").searchParams.getAll("stage")).toEqual(["T2"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("says grant stages are coming while no grant in scope has one (spec L)", async () => {
    h.portfolio.mockResolvedValue({
      ...DATA,
      grantStages: { all: { T0: 0, T1: 0, T2: 0, "T3-4": 0, none: 12 }, baseline: DATA.grantStages.baseline },
    });
    const { container } = await page();
    expect(tiles(container)[2]).toEqual(["12", "Grants", "Stages coming"]);
    cleanup();
    // Until then the Grants tile does not follow a stage pick: it would count none.
    expect(tiles((await page({ ...SP, stage: "T2" })).container)[2]).toEqual(["12", "Grants", "Stages coming"]);
  });

  it("leaves the rest of the page as it was", async () => {
    // The tile row gives the reach tile a wider column; nothing else may differ.
    const strip = (html: string) =>
      html.replace(/ id="[^"]*"| aria-labelledby="[^"]*"| aria-controls="[^"]*"| for="[^"]*"| lg:grid-cols-\[1fr_1fr_1fr_1\.6fr\]/g, "");
    const before = strip((await page()).container.innerHTML);
    cleanup();
    h.tile.mockResolvedValue(TILE);
    const { container } = await page();
    within(container).getByTestId("portfolio-tiles").children[3].remove();
    expect(strip(container.innerHTML)).toBe(before);
  });

  it("still draws the page when the tile fails to load", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    h.tile.mockRejectedValue(new Error("boom"));
    const { container } = await page();
    expect(tiles(container)).toEqual(THREE);
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});

type Row = PortfolioData["table"][number];
const row = (key: string, over: Partial<Row> = {}): Row => ({
  key,
  label: `Area ${key}`,
  href: `area=${key}`,
  note: "12 scholars",
  noteHref: `area=${key}`,
  gaps: [],
  counts: { T0: 50, T1: 30, T2: 15, "T3-4": 5, none: 100 },
  grants: 0,
  trials: 0,
  trialCounts: { T0: 0, T1: 0, T2: 0, "T3-4": 0, none: 0 },
  grantCounts: { T0: 0, T1: 0, T2: 0, "T3-4": 0, none: 0 },
  ...over,
});
const scholar = (i: number): PortfolioData["scholars"]["rows"][number] => ({
  cwid: `abc${1000 + i}`,
  name: `Example Person ${i}`,
  title: "Professor",
  department: "Examples",
  slug: null,
  n: 6,
  counts: { T0: 0, T1: 0, T2: 1, "T3-4": 5, none: 2 },
  works: [{ pmid: `9${i}`, title: "An example paper.", year: 2021, stage: "T3-4" }],
  grants: 0,
  trials: 0,
});

describe("report 26's redesigned page", () => {
  it("Clear all goes to full-time faculty across all of WCM spelled out, never the bare URL (a first visit lands a unit administrator on their units)", async () => {
    const view = await page();
    const hrefs = view.getAllByRole("link", { name: "Clear all" }).map((a) => a.getAttribute("href")!);
    expect(hrefs.length).toBeGreaterThan(0);
    for (const href of hrefs) {
      expect(href).not.toBe(BASE);
      const q = new URLSearchParams(href.split("?")[1]);
      expect([...q.keys()]).toEqual(["type", "from", "to"]);
      expect(q.get("type")).toBe("full_time_faculty");
      expect(q.get("from")).toBe("2020");
    }
  });

  it("reads each Stage mix row as its staged shares, Stage assigned beside them", async () => {
    const { container } = await page();
    const pubs = within(container).getByTestId("portfolio-activity-pubs");
    // 40/30/20/10 of the 100 staged; 25 more have no stage, so 80% are staged.
    expect(pubs.querySelector('[role="cell"][aria-label]')!.getAttribute("aria-label")).toBe("T0 40%, T1 30%, T2 20%, T3–4 10%; stage assigned 80%");
    expect(pubs.textContent).toContain("80%");
  });

  it("marks a gap under the area's name, naming the stage, and links the scholar count", async () => {
    h.portfolio.mockResolvedValue({ ...DATA, table: [row("a", { gaps: ["T3-4"], counts: { T0: 80, T1: 15, T2: 4, "T3-4": 1, none: 0 } })] });
    const { container } = await page({ ...SP, by: "area" });
    const table = within(container).getByTestId("portfolio-table");
    const th = within(table).getByTestId("portfolio-table-row").querySelector("th")!;
    expect(th.textContent).toContain("Gap T3–4");
    const people = within(table).getByRole("link", { name: "View 12 scholars in Area a" });
    expect(people.getAttribute("href")).toBe(`${BASE}?area=a#items`);
  });

  it("shows the first rows until View all, then every row", async () => {
    const ten = Array.from({ length: 10 }, (_, i) => row(String(i)));
    h.portfolio.mockResolvedValue({ ...DATA, table: ten });
    const short = await page();
    const unitRows = "tbody tr:not([data-testid^='portfolio-ref'])";
    expect(within(short.container).getByTestId("portfolio-table").querySelectorAll(unitRows)).toHaveLength(9);
    // A department's page lists its divisions (spec M).
    expect(within(short.container).getByTestId("portfolio-table-all").textContent).toBe("View all 10 divisions");
    cleanup();
    const full = await page({ ...SP, rows: "all" });
    expect(within(full.container).getByTestId("portfolio-table").querySelectorAll(unitRows)).toHaveLength(10);
  });

  it("draws a compact scholar row: stage counts (a dash for none) that open the scholar's papers at that stage, the name linking to their portfolio under the filters, recent papers folded", async () => {
    h.portfolio.mockResolvedValue({ ...DATA, scholars: { total: 1, rows: [scholar(1)] } });
    h.access.mockResolvedValue(new Set(["abc1001"]));
    const { container } = await page({ ...SP, area: "area_a", inst: "INST1", by: "dept" });
    const li = within(container).getByTestId("portfolio-scholar");
    expect(li.textContent).toContain("6 staged publications");
    expect(li.textContent).toMatch(/T0–T1–T21T3–45/);
    const link = within(li).getByRole("link", { name: "Example Person 1" });
    // Seeded from the report's years and area; the report's whole state rides in `r` for the way back.
    expect(link.getAttribute("href")).toBe(
      `/edit/scholar/abc1001/translational-portfolio?from=2020&to=2021&area=area_a&r=${encodeURIComponent("unit=dept%3AN1&type=full_time_faculty&from=2020&to=2021&area=area_a&inst=INST1")}`,
    );
    // The counts open the scholar's lists in the side panel, under the page's filters.
    const fetchMock = vi.fn(async (_u: string) => ({ ok: true, json: async () => ({ rows: [], total: 6, pageSize: 25 }) }));
    vi.stubGlobal("fetch", fetchMock);
    fireEvent.click(within(li).getByTestId("portfolio-scholar-papers"));
    const panel = within(document.body).getByTestId("bibliometrics-panel");
    expect(panel.querySelector("h2")!.textContent).toBe("Example Person 1: staged publications");
    // The drawer is about one scholar: their headshot leads its header.
    expect(panel.querySelector("h2")!.parentElement!.previousElementSibling).not.toBeNull();
    expect(within(panel).getByTestId("bibliometrics-panel-count").textContent).toBe("6 publications");
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const url = new URL(fetchMock.mock.calls[0][0], "http://x");
    expect(url.pathname).toBe("/api/edit/reports/translational-portfolio/items");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ cwid: "abc1001", area: "area_a", inst: "INST1", kind: "papers", staged: "1", page: "1" });
    fireEvent.click(within(li).getByRole("button", { name: "Example Person 1: 1 T2 publications" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(new URL(fetchMock.mock.calls[1][0], "http://x").searchParams.getAll("stage")).toEqual(["T2"]);
    expect(within(document.body).getByTestId("bibliometrics-panel").querySelector("h2")!.textContent).toBe("Example Person 1: T2 publications");
    vi.unstubAllGlobals();
    // No count button for a stage with none, no "Translational portfolio" or "Open profile" button.
    expect(within(li).queryByRole("button", { name: /: 0 T0 publications/ })).toBeNull();
    // A stage's label never wraps away from its count.
    expect(within(li).getByRole("button", { name: "Example Person 1: 5 T3–4 publications" }).firstElementChild!.className).toContain("whitespace-nowrap");
    expect(li.textContent).not.toMatch(/Translational portfolio|Open profile/);
    // Recent publications: closed until the toggle opens them.
    const toggle = within(li).getByTestId("portfolio-scholar-recent-toggle");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    const recent = within(li).getByTestId("portfolio-scholar-recent");
    expect(recent.parentElement!.hidden).toBe(true);
    // The publication count is the toggle; "View all" opens the full list in the side panel.
    expect(toggle.textContent).toBe("6 staged publications");
    expect(within(li).getByTestId("portfolio-scholar-papers").textContent).toBe("View all 6 staged publications");
    // The list spans the row, under the name and stage columns.
    expect(recent.parentElement!.className).toContain("col-start-2 -col-end-1");
    // A title opens the publication modal; the PMID links to PubMed and copies.
    const title = within(recent).getByRole("button", { name: "An example paper", hidden: true });
    expect(title.getAttribute("aria-haspopup")).toBe("dialog");
    expect(recent.textContent).toContain("PMID 91");
    expect(recent.querySelector("a")!.getAttribute("href")).toBe("https://pubmed.ncbi.nlm.nih.gov/91/");
    expect(within(recent).getByRole("button", { name: "Copy PMID", hidden: true })).toBeTruthy();
  });

  it("offers a grouped Sort by that keeps the page's state, with the selected-stages and staged-grants options disabled when they can't apply", async () => {
    // No grant in scope has a stage: Most staged grants waits (spec L).
    const NO_GRANT_STAGES = { all: { T0: 0, T1: 0, T2: 0, "T3-4": 0, none: 12 }, baseline: DATA.grantStages.baseline };
    h.portfolio.mockResolvedValue({ ...DATA, grantStages: NO_GRANT_STAGES, scholars: { total: 1, rows: [scholar(1)] } });
    const { container } = await page({ ...SP, sort: "trials" });
    const form = within(container).getByTestId("portfolio-scholar-sort");
    expect(form.getAttribute("action")).toMatch(/#items$/);
    const hidden = [...form.querySelectorAll('input[type="hidden"]')].map((i) => `${i.getAttribute("name")}=${i.getAttribute("value")}`);
    expect(hidden).toEqual(["unit=dept:N1", "type=full_time_faculty", "from=2020", "to=2021"]);
    const select = form.querySelector("select")!;
    expect(select.value).toBe("trials");
    expect([...select.querySelectorAll("optgroup")].map((g) => g.getAttribute("label"))).toEqual(["Publications", "Other activity, counted separately", "Name"]);
    expect((select.querySelector('option[value="selected"]') as HTMLOptionElement).disabled).toBe(true);
    expect([...select.options].find((o) => o.textContent?.startsWith("Most staged grants"))!.disabled).toBe(true);
    expect(container.textContent).toContain("the list still includes only scholars with 3 or more staged publications");
    cleanup();
    // A grant in scope has a stage: the option is live (spec L).
    h.portfolio.mockResolvedValue({ ...DATA, scholars: { total: 1, rows: [scholar(1)] } });
    const on = within((await page({ ...SP, sort: "sgrants" })).container).getByTestId("portfolio-scholar-sort").querySelector("select")!;
    expect(on.value).toBe("sgrants");
    expect([...on.options].find((o) => o.value === "sgrants")!.textContent).toBe("Most staged grants");
  });

  it("asks once for the whole page who may be opened, and offers no portfolio for a scholar outside it", async () => {
    h.portfolio.mockResolvedValue({ ...DATA, scholars: { total: 2, rows: [scholar(1), scholar(2)] } });
    h.access.mockResolvedValue(new Set(["abc1002"]));
    const { container } = await page();
    expect(h.access).toHaveBeenCalledTimes(1);
    expect(h.access).toHaveBeenCalledWith(["abc1001", "abc1002"]);
    const [one, two] = within(container).getAllByTestId("portfolio-scholar");
    expect(within(one).queryByRole("link", { name: /: \d+ T/ })).toBeNull();
    expect(within(one).queryByRole("link", { name: "Example Person 1" })).toBeNull();
    expect(one.textContent).toContain("Example Person 1");
    expect(one.innerHTML).not.toContain("translational-portfolio");
    expect(within(two).getByRole("link", { name: "Example Person 2" })).toBeTruthy();
  });

  it("looks scholars up in the rail as you type, not in a card on the page", async () => {
    const { container } = await page({ ...SP, q: "Example" });
    const rail = within(container).getAllByTestId("portfolio-rail-scholar")[0];
    const input = within(rail).getByTestId("portfolio-lookup-input");
    expect(input.getAttribute("role")).toBe("combobox");
    expect(input.getAttribute("name")).toBeNull(); // not a filter: the form never sends it
    expect(within(container).queryByTestId("portfolio-lookup")).toBeNull();
  });

  it("takes several org units, each a ticked box, so a rail change keeps them all", async () => {
    const { container } = await page({ ...SP, unit: ["dept:N1", "dept:N2"] });
    const rail = within(container).getAllByTestId("portfolio-rail-unit")[0];
    const ticked = [...rail.querySelectorAll<HTMLInputElement>('input[name="unit"]')].filter((i) => i.checked).map((i) => i.value);
    expect(ticked).toEqual(["dept:N1", "dept:N2"]);
    expect(rail.querySelector('input[name="unit"][type="radio"]')).toBeNull();
  });

  it("leaves the scholar list out of a printout over the export cap, and only then", async () => {
    h.portfolio.mockResolvedValue({ ...DATA, scholars: { total: 50, rows: [scholar(1)] } });
    const at = await page();
    expect(within(at.container).getByTestId("portfolio-scholars").querySelector("ul")!.className).not.toContain("print:hidden");
    cleanup();
    h.portfolio.mockResolvedValue({ ...DATA, scholars: { total: 51, rows: [scholar(1)] } });
    const over = await page();
    const list = within(over.container).getByTestId("portfolio-scholars");
    expect(list.querySelector("ul")!.className).toContain("print:hidden");
    expect(list.textContent).toContain("left out of printouts over 50 scholars");
  });
});

describe("report 26 with nothing to compare", () => {
  const WCM = { T0: 1, T1: 1, T2: 1, "T3-4": 97, none: 0 };
  it("compares a unit's publication segments with all of WCM in their tooltip, and has no All years row", async () => {
    h.portfolio.mockResolvedValue({ ...DATA, baseline: WCM });
    const unit = (await page()).container;
    fireEvent.focus(within(unit).getByTestId("portfolio-mix-pubs-all-T0"));
    // 40% here; all of WCM 1%.
    expect(within(document.body).getByRole("tooltip").textContent).toContain("All of WCM 1% (+39 points)");
    const card = within(unit).getByTestId("portfolio-by-activity");
    expect(card.textContent).not.toContain("All years");
    expect(card.textContent).not.toContain("All of WCM");
    cleanup();
    const all = (await page({ from: "2020", to: "2021" })).container;
    fireEvent.focus(within(all).getByTestId("portfolio-mix-pubs-all-T0"));
    expect(within(document.body).getByRole("tooltip").textContent).not.toContain("All of WCM");
  });

  it("never scopes the report to one scholar: that is the scholar's own page now", async () => {
    const { container } = await page({ ...SP, cwid: "abc1234" });
    expect(h.portfolio.mock.calls[0][0].cwid).toBeNull();
    expect(h.tile.mock.calls[0][0].cwid).toBeNull();
    expect(container.innerHTML).not.toContain("abc1234");
    expect(within(container).queryByTestId("portfolio-person")).toBeNull();
  });

  it("drops the reach tile when it counts nothing", async () => {
    h.tile.mockResolvedValue({ ...TILE, cited: 0, total: 0 });
    const { container } = await page();
    expect(tiles(container)).toEqual(THREE);
    expect(container.textContent).not.toContain("0 of 0");
  });
});

describe("report 26's primary institution filter", () => {
  it("names the institutions in the scope line and passes them to the reach tile loader", async () => {
    h.tile.mockResolvedValue(TILE);
    const { container } = await pageWithHeader({ ...SP, inst: ["HSS", "WCMC"] });
    const line = within(container).getByTestId("portfolio-scope-line");
    // Every institution by name, none summarized away; each chip here comes off (white).
    expect(line.tagName).toBe("UL");
    expect(chips(container)).toEqual([
      ["Org unit:Department of Examples", "Remove Org unit: Department of Examples", "bg-apollo-surface"],
      ["Person type:Full-time faculty", "Remove Person type: Full-time faculty", "bg-apollo-surface"],
      [
        "Primary institution:Hospital for Special Surgery; Weill Cornell Medicine",
        "Remove Primary institution: Hospital for Special Surgery; Weill Cornell Medicine",
        "bg-apollo-surface",
      ],
      ["Published:2020 to 2021", "Remove Published: 2020 to 2021", "bg-apollo-surface"],
    ]);
    // Its link takes the institutions off and keeps the rest.
    const off = removes(container, "Remove Primary institution: Hospital for Special Surgery; Weill Cornell Medicine");
    expect(off.getAll("inst")).toEqual([]);
    expect([off.getAll("unit"), off.getAll("type"), off.get("from"), off.get("to")]).toEqual([["dept:N1"], ["full_time_faculty"], "2020", "2021"]);
    expect(h.tile.mock.calls[0][0].insts).toEqual(["HSS", "WCMC"]);
  });
});

describe("report 26's person type filter", () => {
  it("offers the types in the rail, names the picked one in the scope line, and passes it to the reach tile loader", async () => {
    h.tile.mockResolvedValue(TILE);
    const { container } = await pageWithHeader({ ...SP, type: "full_time_faculty" });
    const rail = within(container).getByTestId("portfolio-rail-type");
    const box = rail.querySelector<HTMLInputElement>('input[name="type"][value="full_time_faculty"]');
    expect(box?.checked).toBe(true);
    expect(chips(container)).toEqual([
      ["Org unit:Department of Examples", "Remove Org unit: Department of Examples", "bg-apollo-surface"],
      ["Person type:Full-time faculty", "Remove Person type: Full-time faculty", "bg-apollo-surface"],
      ["Published:2020 to 2021", "Remove Published: 2020 to 2021", "bg-apollo-surface"],
    ]);
    // Taking the person type off is every type, spelled out (a bare URL is full-time faculty again).
    expect(removes(container, "Remove Person type: Full-time faculty").getAll("type")).toEqual(["any"]);
    // Narrowed years go back to the default range, not to no years.
    const years = removes(container, "Remove Published: 2020 to 2021");
    expect([years.get("from"), years.get("to")]).toEqual(["2020", String(new Date().getUTCFullYear())]);
    expect(h.tile.mock.calls[0][0].types).toEqual(["full_time_faculty"]);
  });
  it("is full-time faculty, ticked, without a type; the form says its group was submitted", async () => {
    const { container } = await pageWithHeader();
    const rail = within(container).getByTestId("portfolio-rail-type");
    expect(rail.textContent).not.toContain("Everyone");
    expect(rail.querySelector<HTMLInputElement>('input[type="checkbox"][name="type"][value="full_time_faculty"]')?.checked).toBe(true);
    // Unticking every box then sends `type=`, which is every type, not the default again.
    expect(rail.querySelector<HTMLInputElement>('input[type="hidden"][name="type"]')?.value).toBe("");
    expect(chips(container).map((c) => c[0])).toEqual(["Org unit:Department of Examples", "Person type:Full-time faculty", "Published:2020 to 2021"]);
  });
  it("is everyone, and unticked, on type=any, which every link, the sort form and the download keep", async () => {
    const { container } = await pageWithHeader({ ...SP, type: "any" });
    const rail = within(container).getByTestId("portfolio-rail-type");
    expect(rail.textContent).toContain("Everyone");
    expect(rail.querySelector<HTMLInputElement>('input[type="checkbox"][name="type"]')?.checked).toBe(false);
    // Every type is no filter: no Person type chip.
    expect(chips(container).map((c) => c[0])).toEqual(["Org unit:Department of Examples", "Published:2020 to 2021"]);
    // Not the default: Clear all is offered, and goes back to full-time faculty.
    const clear = within(container).getAllByRole("link", { name: "Clear all" })[0].getAttribute("href")!;
    expect(new URLSearchParams(clear.split("?")[1]).getAll("type")).toEqual(["full_time_faculty"]);
    const sort = within(container).getByTestId("portfolio-scholar-sort");
    expect(sort.querySelector<HTMLInputElement>('input[type="hidden"][name="type"]')?.value).toBe("any");
  });
});

describe("report 26's grants and clinical trials", () => {
  const names = new Map([["abc1001", "Example Person 1"], ["abc1002", "Example Person 2"]]);
  const GRANT = {
    key: "R01CA000001",
    title: "An example award",
    funder: "NCI",
    awardNumber: "5 R01 CA000001-03",
    start: "2019-04-01",
    end: "2024-03-31",
    years: [2020, 2021],
    people: [{ cwid: "abc1001", role: "PI" }, { cwid: "abc1002", role: "Co-PI" }],
    deptCodes: ["N1"],
    areas: [],
    stage: "T1" as const,
    names,
  };
  const TRIAL = {
    key: "NCT00000001",
    protocolNumber: "P-1",
    nct: "NCT00000001",
    title: "An example trial",
    trialPhase: "Phase 2",
    stage: "T2" as const,
    status: "OPEN TO ACCRUAL",
    startYear: 2021,
    endYear: null,
    years: [2021],
    people: [{ cwid: "abc1001", role: "Principal Investigator" }],
    deptCodes: ["N1"],
    areas: [],
    names,
  };

  it("lists the grants, each award once with its investigators and its stage, under the stage key", async () => {
    const bare = { ...GRANT, key: "INFOED-2", title: "A title-only award", stage: null };
    h.portfolio.mockResolvedValue({ ...DATA, grantList: { total: 2, rows: [GRANT, bare] } });
    const { container } = await page({ ...SP, view: "grants" });
    const [item, other] = within(container).getAllByTestId("portfolio-grant");
    expect(item.textContent).toContain("An example award");
    expect(item.textContent).toContain("NCI· 5 R01 CA000001-03· 2019–2024");
    expect(item.textContent).toContain("Example Person 1 (PI), Example Person 2 (Co-PI)");
    expect(item.textContent).toContain("T1Early clinical research");
    expect(other.textContent).toContain("No stage");
    expect(within(container).getByTestId("portfolio-stage-key")).toBeTruthy();
    expect(container.textContent).toContain("1 to 2 of 2");
  });

  it("names the stage pick in the grants list's heading and its empty line", async () => {
    const { container } = await page({ ...SP, view: "grants", stage: "T2" });
    expect(container.textContent).toContain("Grants in T2, Department of Examples");
    expect(within(container).getByTestId("portfolio-grants").textContent).toBe("No grants in T2 were active in this scope, 2020 to 2021.");
  });

  it("lists the trials with their NCT link and the trial's own phase", async () => {
    h.portfolio.mockResolvedValue({ ...DATA, trialList: { total: 1, rows: [TRIAL] } });
    const { container } = await page({ ...SP, view: "trials" });
    const item = within(container).getByTestId("portfolio-trial");
    expect(within(item).getByRole("link", { name: "NCT00000001" }).getAttribute("href")).toBe("https://clinicaltrials.gov/study/NCT00000001");
    expect(item.textContent).toContain("Phase 2");
    expect(item.textContent).toContain("Open to accrual");
    expect(item.textContent).toContain("Principal investigator: Example Person 1");
  });

  it("opens a segment's items in the side panel: its stage and year, trials by start year", async () => {
    const fetchMock = vi.fn(async (_u: string) => ({ ok: true, json: async () => ({ rows: [], total: 1, pageSize: 25 }) }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const { container } = await page();
      fireEvent.click(within(container).getByTestId("portfolio-mix-pubs-all-T0"));
      let panel = within(document.body).getByTestId("bibliometrics-panel");
      expect(panel.querySelector("h2")!.textContent).toBe("Publications, 2020 to 2021: T0 Basic research");
      expect(within(panel).getByTestId("bibliometrics-panel-count").textContent).toBe("40 publications");
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      expect(fetchMock.mock.calls[0][0]).toBe("/api/edit/reports/translational-portfolio/items?unit=dept%3AN1&type=full_time_faculty&from=2020&to=2021&stage=T0&kind=papers&page=1");
      expect(within(panel).getByTestId("bibliometrics-panel-link").getAttribute("href")).toBe(`${BASE}?unit=dept%3AN1&type=full_time_faculty&from=2020&to=2021&stage=T0&view=activities#items`);
      // A trial year: the trials starting in it, and no Trials tab link (that lists trials active in the year).
      fireEvent.click(within(container).getByTestId("portfolio-mix-trials-2021-T2"));
      panel = within(document.body).getByTestId("bibliometrics-panel");
      expect(panel.querySelector("h2")!.textContent).toBe("Clinical trials, 2021: T2 (Phase 2 and 3)");
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
      expect(fetchMock.mock.calls[1][0]).toBe("/api/edit/reports/translational-portfolio/items?unit=dept%3AN1&type=full_time_faculty&from=2021&to=2021&stage=T2&kind=trials&start=1&page=1");
      expect(within(panel).queryByTestId("bibliometrics-panel-link")).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("opens an activity's Stage mix row count in the side panel: every stage, as the tile lists", async () => {
    const fetchMock = vi.fn(async (_u: string) => ({ ok: true, json: async () => ({ rows: [], total: 1, pageSize: 25 }) }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const { container } = await page({ ...SP, stage: "T0" });
      const count = within(container).getByTestId("portfolio-mix-total-pubs");
      expect(count.tagName).toBe("BUTTON");
      expect(count.textContent).toBe("125");
      fireEvent.click(count);
      const panel = within(document.body).getByTestId("bibliometrics-panel");
      expect(panel.querySelector("h2")!.textContent).toBe("Publications");
      expect(within(panel).getByTestId("bibliometrics-panel-count").textContent).toBe("125 publications");
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      expect(fetchMock.mock.calls[0][0]).toBe("/api/edit/reports/translational-portfolio/items?unit=dept%3AN1&type=full_time_faculty&from=2020&to=2021&kind=papers&page=1");
      expect(within(panel).getByTestId("bibliometrics-panel-link").getAttribute("href")).toBe(`${BASE}?unit=dept%3AN1&type=full_time_faculty&from=2020&to=2021&view=activities#items`);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("shows a paper's further areas in the line from a +N more button, named in its accessible name", () => {
    const { getByTestId } = render(<PaperAreas areas={[1, 2, 3, 4, 5].map((i) => ({ id: `a${i}`, label: `Area ${i}` }))} />);
    const more = getByTestId("paper-areas-more");
    expect(more.tagName).toBe("BUTTON");
    expect(more.getAttribute("aria-label")).toBe("2 more research areas: Area 4 · Area 5");
    expect(more.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(more);
    expect(getByTestId("paper-areas").textContent).toBe("Area 1 · Area 2 · Area 3 · Area 4 · Area 5 · less");
    expect(getByTestId("paper-areas-more").getAttribute("aria-expanded")).toBe("true");
  });

  it("links each table count to its list", async () => {
    h.portfolio.mockResolvedValue({ ...DATA, table: [row("N9", { grants: 4, trials: 0 })] });
    const { container } = await page();
    // Under a page unit a row's query string drops it, so its counts keep the list-tab link.
    const unitTable = within(container).getByTestId("portfolio-table");
    expect(within(unitTable).getByRole("link", { name: "4 grants, Area N9" }).getAttribute("href")).toBe(`${BASE}?area=N9&view=grants#items`);
    expect(within(unitTable).getByRole("link", { name: "200 publications, Area N9" }).getAttribute("href")).toBe(`${BASE}?area=N9&view=activities#items`);
    cleanup();
    const wcm = (await page({ from: "2020", to: "2021" })).container;
    const table = within(wcm).getByTestId("portfolio-table");
    // All of WCM: a table count opens its list in the side panel; every stage, as the count is.
    const fetchMock = vi.fn(async (_u: string) => ({ ok: true, json: async () => ({ rows: [{ kind: "grant", id: "g1", title: "An award", meta: "NCI · 2021–2025", people: "A Person (PI)" }], total: 4, pageSize: 25 }) }));
    vi.stubGlobal("fetch", fetchMock);
    fireEvent.click(within(table).getByRole("button", { name: "4 grants, Area N9" }));
    const panel = within(document.body).getByTestId("bibliometrics-panel");
    expect(panel.querySelector("h2")!.textContent).toBe("Area N9: grants");
    expect(await within(panel).findByText("An award")).toBeTruthy();
    expect(fetchMock.mock.calls[0][0]).toBe("/api/edit/reports/translational-portfolio/items?area=N9&kind=grants&page=1");
    expect(within(panel).getByTestId("bibliometrics-panel-link").getAttribute("href")).toBe(`${BASE}?area=N9&view=grants#items`);
    vi.unstubAllGlobals();
    expect(within(table).queryByRole("button", { name: /clinical trials, Area N9/ })).toBeNull();
  });

  it("counts a scholar's grants and trials only where the count opens their page", async () => {
    const one = { ...scholar(1), grants: 2, trials: 1 };
    const two = { ...scholar(2), grants: 3, trials: 0 };
    h.portfolio.mockResolvedValue({ ...DATA, scholars: { total: 2, rows: [one, two] } });
    h.access.mockResolvedValue(new Set(["abc1001"]));
    const { container } = await page();
    const [a, b] = within(container).getAllByTestId("portfolio-scholar");
    expect(within(a).getByTestId("portfolio-scholar-grants").textContent).toBe("2 grants");
    expect(within(a).getByTestId("portfolio-scholar-grants").tagName).toBe("BUTTON");
    expect(within(a).getByTestId("portfolio-scholar-trials").textContent).toBe("1 trial");
    expect(within(b).queryByTestId("portfolio-scholar-grants")).toBeNull();
    expect(b.textContent).not.toContain("3 grants");
  });
});

describe("report 26's trial stages", () => {
  it("sets each activity's stages side by side, trials by trial phase with a legend", async () => {
    const { container } = await page();
    const panel = within(container).getByTestId("portfolio-by-activity");
    expect(within(panel).getByRole("heading").textContent).toBe("Stage mix, 2020 to 2021");
    const trials = within(panel).getByTestId("portfolio-activity-trials");
    const grants = within(panel).getByTestId("portfolio-activity-grants");
    expect(trials.querySelector('[role="cell"]')!.getAttribute("aria-label")).toBe("T0 0%, T1 50%, T2 50%, T3–4 0%; stage assigned 67%");
    // One legend for the card, above the rows; none under the trial years.
    expect(within(panel).getByTestId("portfolio-mix-legend").textContent).toBe("T0 Basic researchT1 Early clinical researchT2 Clinical efficacyT3–4 Practice and population health");
    expect(within(panel).queryByTestId("portfolio-trial-legend")).toBeNull();
    expect(within(panel).getByTestId("portfolio-mix-selected-pubs-all").textContent).toBe("All stages");
    // Grants: 6 of the 12 staged (1/2/2/1).
    expect(grants.querySelector('[role="cell"]')!.getAttribute("aria-label")).toBe("T0 17%, T1 33%, T2 33%, T3–4 17%; stage assigned 50%");
    // No activity switch in the card: the table's "Show" is the only one.
    expect(within(container).queryByRole("navigation", { name: "Show stages of" })).toBeNull();
  });

  it("shows a dashed pending row for grants until one has a stage, with no year rows", async () => {
    h.portfolio.mockResolvedValue({
      ...DATA,
      grantStages: { all: { T0: 0, T1: 0, T2: 0, "T3-4": 0, none: 12 }, baseline: DATA.grantStages.baseline },
    });
    const { container } = await page();
    const grants = within(container).getByTestId("portfolio-activity-grants");
    expect(within(grants).getByTestId("portfolio-mix-pending-grants").textContent).toBe("Grant stages are on the way");
    expect(grants.textContent).toContain("By year opens here too once stages arrive.");
    expect(within(grants).queryByTestId("portfolio-years-toggle-grants")).toBeNull();
  });

  it("folds each activity's year rows under By year, oldest first, each year label narrowing the page", async () => {
    const { container } = await page();
    // Both years are full and the mix held, so the rows start closed and no trend line shows.
    expect(within(container).queryByTestId("portfolio-trend-pubs")).toBeNull();
    const toggle = within(container).getByTestId("portfolio-years-toggle-pubs");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.textContent).toBe("By year");
    const years = within(container).getByTestId("portfolio-years-pubs");
    expect(years.hidden).toBe(true);
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.textContent).toBe("Hide years");
    expect(years.hidden).toBe(false);
    const labels = within(years).getAllByRole("rowheader").map((r) => r.querySelector("a")!);
    expect(labels.map((a) => a.textContent)).toEqual(["2020", "2021"]);
    expect(labels[0].getAttribute("href")).toBe(`${BASE}?unit=dept%3AN1&type=full_time_faculty&from=2020&to=2020`);
    sessionStorage.clear();
    cleanup();
    // Narrowed to a year, its label clears back to the default years.
    const one = (await page({ ...SP, from: "2021", to: "2021" })).container;
    h.portfolio.mockResolvedValue(DATA);
    const label = [...within(one).getByTestId("portfolio-years-pubs").querySelectorAll("a")].find((a) => a.textContent === "2021")!;
    expect(label.getAttribute("aria-current")).toBe("true");
    expect(label.getAttribute("href")).not.toContain("from=2021&to=2021");
  });

  it("never says grants have no stage yet, and states the grant stage rule in About", async () => {
    const { container } = await pageWithHeader();
    expect(container.textContent).not.toMatch(/no stage yet|stage not yet|not yet assigned/i);
    expect(container.textContent).toContain(
      "A grant's stage comes from ReciterAI's reading of its abstract; grants with only a title have no stage.",
    );
    expect(container.textContent).not.toContain("—");
  });

  it("under act=trials, draws the trials' stages in the table, and a segment opens the row's trials at that stage", async () => {
    h.portfolio.mockResolvedValue({
      ...DATA,
      table: [row("N9", { gaps: ["T3-4"], trials: 2, trialCounts: { T0: 0, T1: 0, T2: 2, "T3-4": 0, none: 0 } })],
    });
    const { container } = await page({ ...SP, act: "trials", by: "area" });
    const table = within(container).getByTestId("portfolio-table");
    const t2 = within(table).getByRole("link", { name: "Area N9: 2 T2 clinical trials, 100%" });
    expect(t2.getAttribute("href")).toBe(`${BASE}?area=N9&stage=T2&view=trials#items`);
    // Gaps are a publication rule: none in trial mode.
    expect(table.textContent).not.toContain("Gap");
  });

  it("keeps act=trials through a rail change", async () => {
    const { container } = await page({ ...SP, act: "trials" });
    const form = within(container).getAllByTestId("portfolio-filters")[0];
    expect(form.querySelector('input[type="hidden"][name="act"]')?.getAttribute("value")).toBe("trials");
  });

  it("tags each listed trial with its stage, or No stage, under the stage key", async () => {
    const mk = (key: string, stage: "T2" | null) => ({
      key, protocolNumber: key, nct: null, title: `Trial ${key}`, trialPhase: stage ? "Phase 2" : "Not applicable", stage, status: null,
      startYear: 2021, endYear: 2022, years: [2021], people: [], deptCodes: [], areas: [], names: new Map<string, string>(),
    });
    h.portfolio.mockResolvedValue({ ...DATA, trialList: { total: 2, rows: [mk("P-1", "T2"), mk("P-2", null)] } });
    const { container } = await page({ ...SP, view: "trials" });
    const [a, b] = within(container).getAllByTestId("portfolio-trial");
    expect(a.textContent).toContain("T2Clinical efficacy");
    expect(b.textContent).toContain("No stage");
    expect(within(container).getByTestId("portfolio-stage-key")).toBeTruthy();
  });
});

describe("report 26's grant stages", () => {
  it("draws the grants' stages by year, and under act=grants in the table, a segment opening the row's grants", async () => {
    h.portfolio.mockResolvedValue({
      ...DATA,
      table: [row("N9", { gaps: ["T3-4"], grants: 4, grantCounts: { T0: 1, T1: 0, T2: 3, "T3-4": 0, none: 0 } })],
    });
    const { container } = await page({ ...SP, act: "grants", by: "area" });
    const years = within(container).getByTestId("portfolio-years-grants");
    // 2020: 1/1/1/0 of 3 staged, 3 of 6 with a stage.
    expect(years.querySelector('[role="cell"][aria-label]')!.getAttribute("aria-label")).toBe("T0 34%, T1 33%, T2 33%, T3–4 0%; stage assigned 50%");
    const table = within(container).getByTestId("portfolio-table");
    const t2 = within(table).getByRole("link", { name: "Area N9: 3 T2 grants, 75%" });
    expect(t2.getAttribute("href")).toBe(`${BASE}?area=N9&stage=T2&view=grants#items`);
    // Gaps are a publication rule: none in grant mode.
    expect(table.textContent).not.toContain("Gap");
    const nav = within(container).getByRole("navigation", { name: "Show" });
    expect(within(nav).getByRole("link", { name: "Grants" }).getAttribute("aria-current")).toBe("page");
  });

  it("offers Grants in the table's Show switch and keeps act=grants through a rail change", async () => {
    const { container } = await page({ ...SP, act: "grants" });
    const form = within(container).getAllByTestId("portfolio-filters")[0];
    expect(form.querySelector('input[type="hidden"][name="act"]')?.getAttribute("value")).toBe("grants");
    const nav = within(container).getByRole("navigation", { name: "Show" });
    expect(within(nav).getAllByRole("link").map((a) => a.textContent)).toEqual(["Publications", "Clinical trials", "Grants"]);
  });

  it("says only grants with a research area count under an area filter, beside their stage share", async () => {
    const { container } = await page({ ...SP, area: "area_a" });
    expect(tiles(container).slice(1)).toEqual([
      ["3", "Clinical trials", "67% have a stage. Only trials with a research area"],
      ["12", "Grants", "50% have a stage. Only grants with a research area"],
    ]);
  });
});

describe("report 26's revision PR 1: header, About and the one stage key (spec J1, J2)", () => {
  /** The query string a key button's form submits. */
  const submits = (btn: HTMLElement) =>
    new URLSearchParams([...btn.closest("form")!.querySelectorAll<HTMLInputElement>('input[type="hidden"]')].map((i) => [i.name, i.value]));

  it("reads the default scope in plain words, with every definition in About and no How to read this", async () => {
    const { container } = await pageWithHeader({});
    const year = new Date().getUTCFullYear();
    // The default years always have a value: their chip stays (grey, no remove link). The person type comes off (white).
    expect(chips(container)).toEqual([
      ["Person type:Full-time faculty", "Remove Person type: Full-time faculty", "bg-apollo-surface"],
      [year === 2020 ? "Published:2020" : "Published:2020 or later", null, "bg-apollo-surface-2"],
    ]);
    // Each chip is "Group:" then its value.
    const first = within(container).getByTestId("portfolio-scope-line").querySelector("li")!;
    expect([...first.children].slice(0, 2).map((x) => x.textContent)).toEqual(["Person type:", "Full-time faculty"]);
    // The header's definition is one static sentence: no filter, no year.
    const subtitle = within(container).getByTestId("subtitle");
    expect(subtitle.textContent).toBe(
      "Where publications, clinical trials and grants sit between basic research and population health, and who does the work.",
    );
    // The filters are in the body, directly above the headline numbers; the download is the header's.
    const main = within(container).getByTestId("main");
    const line = within(main).getByTestId("portfolio-scope-line");
    const tilesEl = within(main).getByTestId("portfolio-tiles");
    expect(line.nextElementSibling).toBe(tilesEl);
    expect(within(main).queryByTestId("portfolio-download")).toBeNull();
    expect(within(within(container).getByTestId("aside")).getByTestId("portfolio-download")).toBeTruthy();
    // Every definition is in the header's About drawer (`about`), not a disclosure in the page.
    const about = within(within(container).getByTestId("about")).getByTestId("portfolio-about");
    expect(about.tagName).toBe("DL");
    expect(main.querySelector("details#about")).toBeNull();
    for (const term of ["Scholar list", "Stage definitions", "Stages", "Clinical trials", "Grants", "Counting", "Research areas", "Units"]) {
      expect([...about.querySelectorAll("dt")].map((d) => d.textContent)).toContain(term);
    }
    expect(about.textContent).toContain("T0 Basic research: Lab work using cells, molecules or animal models.");
    expect(about.textContent).toContain("A later stage is not a better one.");
    expect(container.textContent).not.toContain("How to read this");
    expect(within(container).queryByTestId("portfolio-chips")).toBeNull();
  });

  it("has exactly one stage control, which toggles each stage on its own and clears when every stage is picked", async () => {
    const { container } = await page();
    expect(container.querySelectorAll('[role="group"][aria-label="Filter by stage"]')).toHaveLength(1);
    expect(within(container).queryByTestId("portfolio-stage-focus")).toBeNull();
    expect(within(container).queryByTestId("portfolio-list-stages")).toBeNull();
    const t0 = within(container).getByTestId("portfolio-stage-key-T0");
    expect(t0.getAttribute("aria-pressed")).toBe("false");
    expect(submits(t0).getAll("stage")).toEqual(["T0"]);
    cleanup();

    const picked = (await page({ ...SP, stage: ["T0", "T2", "T3-4"] })).container;
    const t1 = within(picked).getByTestId("portfolio-stage-key-T1");
    // Adding the last one is every stage: no pick.
    expect(submits(t1).getAll("stage")).toEqual([]);
    expect(submits(t1).get("unit")).toBe("dept:N1");
    expect(submits(within(picked).getByTestId("portfolio-stage-key-T2")).getAll("stage")).toEqual(["T0", "T3-4"]);
    expect(within(picked).getByTestId("portfolio-stage-key-note").textContent).toBe(
      "T0 + T2 + T3–4 selected · not adjacent, so no combined share",
    );
    expect(submits(within(picked).getByTestId("portfolio-stage-key-clear")).getAll("stage")).toEqual([]);
  });

  it("reads every stage in the URL as no pick", async () => {
    expect(parsePortfolioParams(new URLSearchParams("stage=T0&stage=T1&stage=T2&stage=T3-4")).stages).toEqual([]);
  });

  it("moves an unbroken pick to the left end of each bar with one combined label, and gives a broken one none", async () => {
    const order = (bar: HTMLElement) => [...bar.querySelectorAll("[data-testid^='portfolio-mix-pubs-all-']")].map((x) => x.getAttribute("data-testid")!.replace("portfolio-mix-pubs-all-", ""));
    const run = (await page({ ...SP, stage: ["T0", "T1"] })).container;
    const bar = within(within(run).getByTestId("portfolio-activity-pubs")).getAllByTestId("mix-bar")[0];
    expect(order(bar)).toEqual(["T0", "T1", "T2", "T3-4"]);
    // 40% + 30% of the staged.
    // 40% + 30% of the staged, in the row's own column: nothing sits over the bar.
    expect(within(bar).queryByTestId("mix-bar-pick")).toBeNull();
    expect(within(run).getByTestId("portfolio-mix-selected-pubs-all").textContent).toBe("T0 + T1 70%");
    expect(within(run).getByTestId("portfolio-mix-legend-unselected").textContent).toContain("Not selected");
    // An unselected segment: the neutral fill, its own stage's colour along the foot, no opacity.
    const off = within(bar).getByTestId("portfolio-mix-pubs-all-T2").firstElementChild as HTMLElement;
    expect(off.style.background).toBe("var(--apollo-rail)");
    expect(off.style.boxShadow).toContain("-3px");
    expect(run.querySelector("[data-testid='portfolio-by-activity'] [class*='opacity-']")).toBeNull();
    expect(within(run).getByTestId("portfolio-stage-key-note").textContent).toBe("T0 + T1 selected");
    cleanup();

    const gap = (await page({ ...SP, stage: ["T1", "T3-4"] })).container;
    const bar2 = within(within(gap).getByTestId("portfolio-activity-pubs")).getAllByTestId("mix-bar")[0];
    expect(order(bar2)).toEqual(["T1", "T3-4", "T0", "T2"]);
    expect(within(bar2).queryByTestId("mix-bar-pick")).toBeNull();
    // A pick that skips a stage names its stages and sums nothing.
    expect(within(gap).getByTestId("portfolio-mix-selected-pubs-all").textContent).toBe("T1 + T3–4");
  });

  it("gives a pick that skips a stage no combined label in Stage mix either, and keeps the scroll on a key press", async () => {
    const { container } = await page({ ...SP, stage: ["T0", "T3-4"] });
    expect(within(within(container).getByTestId("portfolio-by-activity")).queryByTestId("mix-bar-pick")).toBeNull();
    expect(within(container).getByTestId("portfolio-stage-key").hasAttribute("data-keep-scroll")).toBe(true);
    expect(within(container).getByTestId("portfolio-stage-key-T1").getAttribute("aria-label")).toBe(
      "T1 Early clinical research. Add it to the selection.",
    );
  });

  it("puts the filters in People and Papers sections, the scholar lookup on top", async () => {
    const { container } = await page();
    const form = within(container).getAllByTestId("portfolio-filters")[0];
    const order = [...form.querySelectorAll("[data-testid]")]
      .map((x) => x.getAttribute("data-testid"))
      .filter((t) => ["portfolio-rail-scholar", "portfolio-section-people", "portfolio-section-papers"].includes(t ?? ""));
    expect(order).toEqual(["portfolio-rail-scholar", "portfolio-section-people", "portfolio-section-papers"]);
    // The rail's help is one sentence; what the counts mean is said on People, where they are.
    const railEl = within(container).getAllByTestId("portfolio-rail")[0];
    expect(railEl.textContent).toContain("Filters apply automatically.");
    expect(railEl.textContent).not.toContain("Numbers next to options");
    const people = within(form).getByTestId("portfolio-section-people-toggle");
    const papers = within(form).getByTestId("portfolio-section-papers-toggle");
    expect(people.textContent).toContain("Counts beside options are active people.");
    expect(papers.textContent).not.toContain("Counts beside options");
    // A group's title is a heading in the rail's own type, not an uppercase eyebrow.
    for (const t of [people, papers]) {
      const title = t.querySelector("span > span")!;
      expect(title.className.split(" ")).toEqual(expect.arrayContaining(["text-foreground", "text-[15px]", "font-medium"]));
      expect(title.className).not.toMatch(/uppercase|tracking-/);
    }
    expect(people.querySelector("span > span")!.textContent).toBe("People");
    // Open, a group's sections say its values: the summary line is hidden until it is closed.
    const summary = within(form).getByTestId("portfolio-section-people-summary");
    expect(people.getAttribute("aria-expanded")).toBe("true");
    expect(summary.className.split(" ")).toContain("hidden");
    fireEvent.click(people);
    expect(people.getAttribute("aria-expanded")).toBe("false");
    expect(summary.className.split(" ")).not.toContain("hidden");
    expect(summary.textContent).not.toBe("");
    // The group's sections are set in from its title, full bleed on the right.
    expect(within(form).getByTestId("portfolio-rail-type").parentElement!.className).toBe("-mr-[18px] -mb-4 -ml-1.5");
    expect(within(form).getByTestId("portfolio-rail-area").parentElement!.className).toBe("-mr-[18px] -mb-4 -ml-1.5");
  });
});

describe("report 26's page states (spec M)", () => {
  const REF = { pubs: { T0: 100, T1: 50, T2: 25, "T3-4": 25, none: 50 }, grants: { T0: 0, T1: 0, T2: 0, "T3-4": 0, none: 900 }, trials: { T0: 0, T1: 3, T2: 6, "T3-4": 1, none: 10 } };
  async function heading(searchParams: AdminReportProps["searchParams"]) {
    const out = await renderTranslationalPortfolioReport({ n: "26", session: SESSION, searchParams, basePath: BASE });
    return render(
      <>
        <h1 data-testid="t">{out.heading?.title}</h1>
        <div data-testid="h">{out.heading?.below}</div>
        <div data-testid="r">{out.related}</div>
        {out.main}
      </>,
    ).container;
  }

  it("gives one department its own header, breadcrumb, leader, and the unit then all of WCM pinned over its divisions", async () => {
    h.portfolio.mockResolvedValue({
      ...DATA,
      scholars: { total: 38, rows: [] },
      page: { state: { kind: "unit", unit: "dept:N1", type: "dept" }, reference: REF, leader: { cwid: "lead001", name: "Example Chair", label: "Chair" }, scholarCount: 38, overlap: [] },
    });
    h.access.mockResolvedValue(new Set(["lead001"]));
    const c = await heading(SP);
    const head = within(c).getByTestId("portfolio-unit-heading");
    // The name alone is the title: the header renders the h1 and the eyebrow naming the report.
    expect(within(c).getByTestId("t").textContent).toBe("Department of Examples");
    expect(head.querySelector("h1")).toBeNull();
    expect(head.textContent).not.toContain("Report 26");
    expect(within(head).getByTestId("portfolio-unit-meta").textContent).toBe("Department · 38 scholars with 3 or more staged publications");
    const lead = within(head).getByTestId("portfolio-unit-leader");
    expect(lead.textContent).toContain("Chair");
    expect(within(lead).getByRole("link", { name: "Example Chair" }).getAttribute("href")).toMatch(/^\/edit\/scholar\/lead001\/translational-portfolio\?/);
    const crumb = within(c).getByTestId("portfolio-breadcrumb");
    expect(within(crumb).getByRole("link", { name: "All of WCM" }).getAttribute("href")).toBe(`${BASE}?type=full_time_faculty&from=2020&to=2021`);
    expect(crumb.querySelector('[aria-current="page"]')!.textContent).toBe("Department of Examples");
    // The table: the unit, then all of WCM, then its divisions; Departments has nothing under it.
    expect(within(c).getByRole("heading", { name: "By division" })).toBeTruthy();
    expect(within(c).getByTestId("portfolio-ref-scope").textContent).toContain("Department of Examples");
    const wcm = within(c).getByTestId("portfolio-ref-wcm");
    expect(wcm.textContent).toContain("All of WCMFor comparison");
    // Both pinned rows' counts open their lists in the side panel, the list tab as the panel's link.
    const fetchMock = vi.fn(async (_u: string) => ({ ok: true, json: async () => ({ rows: [], total: 1, pageSize: 25 }) }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      fireEvent.click(within(wcm).getByRole("button", { name: "250 publications, All of WCM" }));
      let panel = within(document.body).getByTestId("bibliometrics-panel");
      expect(panel.querySelector("h2")!.textContent).toBe("All of WCM: publications");
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      expect(fetchMock.mock.calls[0][0]).toBe("/api/edit/reports/translational-portfolio/items?type=full_time_faculty&from=2020&to=2021&kind=papers&page=1");
      expect(within(panel).getByTestId("bibliometrics-panel-link").getAttribute("href")).toBe(`${BASE}?type=full_time_faculty&from=2020&to=2021&view=activities#items`);
      fireEvent.click(within(within(c).getByTestId("portfolio-ref-scope")).getByRole("button", { name: "12 grants, Department of Examples" }));
      panel = within(document.body).getByTestId("bibliometrics-panel");
      expect(panel.querySelector("h2")!.textContent).toBe("Department of Examples: grants");
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
      expect(fetchMock.mock.calls[1][0]).toBe("/api/edit/reports/translational-portfolio/items?unit=dept%3AN1&type=full_time_faculty&from=2020&to=2021&kind=grants&page=1");
      expect(within(panel).getByTestId("bibliometrics-panel-link").getAttribute("href")).toBe(`${BASE}?unit=dept%3AN1&type=full_time_faculty&from=2020&to=2021&view=grants#items`);
    } finally {
      vi.unstubAllGlobals();
    }
    const tabs = within(c).getByRole("navigation", { name: "Break down by" });
    expect(within(tabs).getByText("Departments").getAttribute("aria-disabled")).toBe("true");
    expect(within(tabs).getByRole("link", { name: "Divisions" }).getAttribute("aria-current")).toBe("page");
    expect(within(c).queryByTestId("portfolio-small-unit")).toBeNull();
    // The unit the page is about stays on it: its chip is grey with no remove link; the others come off.
    expect(chips(c)).toEqual([
      ["Org unit:Department of Examples", null, "bg-apollo-surface-2"],
      ["Person type:Full-time faculty", "Remove Person type: Full-time faculty", "bg-apollo-surface"],
      ["Published:2020 to 2021", "Remove Published: 2020 to 2021", "bg-apollo-surface"],
    ]);
  });

  it("gives one research area its header, overlap chips, breadcrumb and Most active in; Research areas is off", async () => {
    h.portfolio.mockResolvedValue({
      ...DATA,
      all: { T0: 10, T1: 5, T2: 3, "T3-4": 2, none: 5 },
      scholars: { total: 4, rows: [] },
      page: { state: { kind: "area", area: "area_a" }, reference: REF, leader: null, scholarCount: 4, overlap: [{ id: "area_b", label: "Other area", share: 61 }] },
    });
    const c = await heading({ area: "area_a", from: "2020", to: "2021" });
    const head = within(c).getByTestId("portfolio-area-heading");
    expect(within(c).getByTestId("t").textContent).toBe("Example area");
    expect(head.querySelector("h1")).toBeNull();
    expect(within(head).getByTestId("portfolio-area-meta").textContent).toBe(
      "Research area · 25 publications · 4 scholars with 3 or more staged publications · assigned by ReCiterAI",
    );
    // The overlap chips are a card at the bottom of the main column, not in the header.
    expect(within(head).queryByTestId("portfolio-area-overlap")).toBeNull();
    const overlap = within(c).getByTestId("portfolio-area-overlap");
    expect(overlap.tagName).toBe("SECTION");
    expect(overlap.parentElement!.lastElementChild).toBe(overlap);
    expect(overlap.textContent).toContain("Publications here are often also in");
    const chip = within(overlap).getByRole("link", { name: /Other area/ });
    expect(chip.textContent).toBe("Other area 61%");
    expect(chip.getAttribute("href")).toBe(`${BASE}?type=full_time_faculty&from=2020&to=2021&area=area_b`);
    expect(within(c).getByTestId("portfolio-breadcrumb").textContent).toContain("All of WCM›Research areas›Example area");
    expect(within(c).getByTestId("portfolio-small-unit").textContent).toBe("Fewer than 50 staged publications; shares are unstable.");
    expect(c.textContent).toContain("Most active in Example area");
    expect(c.textContent).toContain("A publication counts in every department of its WCM authors");
    const tabs = within(c).getByRole("navigation", { name: "Break down by" });
    expect(within(tabs).getByText("Research areas").getAttribute("aria-disabled")).toBe("true");
    // The area the page is about stays on it.
    expect(chips(c)).toEqual([
      ["Person type:Full-time faculty", "Remove Person type: Full-time faculty", "bg-apollo-surface"],
      ["Published:2020 to 2021", "Remove Published: 2020 to 2021", "bg-apollo-surface"],
      ["Research area:Example area", null, "bg-apollo-surface-2"],
    ]);
  });

  it("names an institution filter on the pinned row, never All of WCM, and an area within a unit by both", async () => {
    h.portfolio.mockResolvedValue({ ...DATA, page: { ...DATA.page, reference: REF } });
    const inst = await heading({ inst: "HSS", from: "2020", to: "2021" });
    expect(within(inst).getByTestId("portfolio-ref-scope").textContent).toContain("Hospital for Special Surgery");
    expect(within(inst).getByTestId("portfolio-ref-wcm").textContent).toContain("All of WCM");
    cleanup();
    h.portfolio.mockResolvedValue({ ...DATA, page: { ...DATA.page, state: { kind: "area", area: "area_a" }, reference: REF } });
    const both = await heading({ area: "area_a", unit: "dept:N1", from: "2020", to: "2021" });
    expect(within(both).getByTestId("portfolio-ref-scope").querySelector("th span")!.textContent).toBe("Department of Examples · Example area");
  });

  it("keeps the report's own title and no breadcrumb on all of WCM, with all of WCM pinned alone", async () => {
    const c = await heading({ from: "2020", to: "2021" });
    expect(within(c).getByTestId("h").textContent).toBe("");
    expect(within(c).queryByTestId("portfolio-breadcrumb")).toBeNull();
    expect(within(c).getByTestId("portfolio-ref-scope").textContent).toContain("All of WCM");
    expect(within(c).queryByTestId("portfolio-ref-wcm")).toBeNull();
  });
});

describe("report 26's unit table (spec J6)", () => {
  const rows = [row("A", { grants: 1, trials: 9 }), row("B", { grants: 5, trials: 0, counts: { T0: 10, T1: 10, T2: 10, "T3-4": 10, none: 0 } })];

  it("has one stage-mix bar per row and sortable count headers, Publications by default", async () => {
    h.portfolio.mockResolvedValue({ ...DATA, table: rows });
    const { container } = await page();
    const table = within(container).getByTestId("portfolio-table");
    expect([...table.querySelectorAll("thead th")].map((t) => t.textContent)).toEqual(["Division", "Publications", "Grants", "Trials", "Stage mix", "Stage assigned"]);
    expect(within(table).getByTestId("portfolio-table-sort-pubs").closest("th")!.getAttribute("aria-sort")).toBe("descending");
    expect(within(table).getByTestId("portfolio-table-sort-trials").getAttribute("href")).toBe(`${BASE}?unit=dept%3AN1&type=full_time_faculty&from=2020&to=2021&tsort=trials#units`);
    expect(within(table).getAllByTestId("portfolio-table-row").map((r) => within(r).getAllByTestId("mix-bar").length)).toEqual([1, 1]);
  });

  it("sorts by the focused stages' share until a column is picked, which keeps the focus", async () => {
    h.portfolio.mockResolvedValue({ ...DATA, table: rows });
    const focused = (await page({ ...SP, stage: "T0" })).container;
    const head = within(focused).getByTestId("portfolio-table").querySelectorAll("thead th")[4]!;
    expect(head.textContent).toBe("Stage mix · sorted by T0");
    expect(head.getAttribute("aria-sort")).toBe("descending");
    cleanup();
    const col = (await page({ ...SP, stage: "T0", tsort: "grants" })).container;
    const t = within(col).getByTestId("portfolio-table");
    expect(within(t).getByTestId("portfolio-table-sort-grants").closest("th")!.getAttribute("aria-sort")).toBe("descending");
    // Back to the stage sort, focus kept.
    expect(within(t).getByRole("link", { name: "sort by T0" }).getAttribute("href")).toBe(`${BASE}?unit=dept%3AN1&type=full_time_faculty&from=2020&to=2021&stage=T0#units`);
    expect(parsePortfolioParams(new URLSearchParams("tsort=grants")).tsort).toBe("grants");
    expect(parsePortfolioParams(new URLSearchParams("tsort=nope")).tsort).toBeNull();
  });

  it("marks the page scope's combined share on every bar for an unbroken focus, and none for a broken one", async () => {
    h.portfolio.mockResolvedValue({ ...DATA, table: rows });
    const run = (await page({ ...SP, stage: ["T0", "T1"] })).container;
    const table = within(run).getByTestId("portfolio-table");
    expect(within(table).getAllByTestId("mix-bar-notch").length).toBeGreaterThanOrEqual(2);
    // 40% + 30% of the page's staged publications.
    expect(within(table).getAllByTestId("mix-bar-notch")[0].getAttribute("style")).toContain("calc(70% - 1px)");
    cleanup();
    const gap = (await page({ ...SP, stage: ["T0", "T2"] })).container;
    expect(within(within(gap).getByTestId("portfolio-table")).queryAllByTestId("mix-bar-notch")).toHaveLength(0);
  });

  it("fades a row with fewer than 50 staged papers and says why", async () => {
    h.portfolio.mockResolvedValue({ ...DATA, table: [row("S", { counts: { T0: 10, T1: 10, T2: 10, "T3-4": 9, none: 40 } }), rows[0]] });
    const { container } = await page();
    const [small, big] = within(container).getAllByTestId("portfolio-table-row");
    expect(small.className).toContain("opacity-60");
    expect(within(small).getByTestId("portfolio-table-small").textContent).toBe("Fewer than 50 staged publications; shares are unstable");
    expect(big.className).not.toContain("opacity-60");
  });

  it("opens a segment's papers in the side panel on All of WCM, compared with All of WCM in its tooltip", async () => {
    h.portfolio.mockResolvedValue({ ...DATA, table: [rows[0]] });
    const fetchMock = vi.fn(async (_u: string) => ({ ok: true, json: async () => ({ rows: [], total: 50, pageSize: 25 }) }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const { container } = await page({ from: "2020", to: "2021" });
      const seg = within(container).getByTestId("portfolio-table-seg-A-T0");
      fireEvent.focus(seg);
      // 50 of 100 staged; the page's own all is 40%.
      expect(within(document.body).getByRole("tooltip").textContent).toContain("50% of 100 staged publications are T0All of WCM 40% (+10 points)");
      fireEvent.click(seg);
      const panel = within(document.body).getByTestId("bibliometrics-panel");
      expect(panel.querySelector("h2")!.textContent).toBe("Area A: T0 publications");
      await waitFor(() => expect(fetchMock).toHaveBeenCalled());
      expect(fetchMock.mock.calls[0][0]).toBe("/api/edit/reports/translational-portfolio/items?area=A&kind=papers&stage=T0&page=1");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("puts the unit switch before Show, and disables Grants in Show until a grant has a stage", async () => {
    h.portfolio.mockResolvedValue({
      ...DATA,
      grantStages: { all: { T0: 0, T1: 0, T2: 0, "T3-4": 0, none: 12 }, baseline: DATA.grantStages.baseline },
    });
    const { container } = await page();
    const navs = within(container).getAllByRole("navigation").map((n) => n.getAttribute("aria-label"));
    expect(navs.indexOf("Break down by")).toBeLessThan(navs.indexOf("Show"));
    const show = within(container).getByRole("navigation", { name: "Show" });
    expect(within(show).getByText("Grants").getAttribute("aria-disabled")).toBe("true");
  });
});

describe("report 26's UI review fixes", () => {
  it("states the list's own rule and order under a stage pick, and orders by the pick unless a sort is asked for", async () => {
    h.portfolio.mockResolvedValue({ ...DATA, scholars: { total: 1, rows: [scholar(1)] } });
    const { container } = await page({ ...SP, stage: "T1" });
    // The minimum is counted in the picked stage: that is why the list is shorter.
    expect(container.textContent).toContain("First or senior author, at least 3 T1 publications, most T1 publications first. 1 to 1 of 1.");
    expect(h.portfolio.mock.calls[0][0].sort).toBe("selected");
    const select = within(container).getByTestId("portfolio-scholar-sort").querySelector("select")!;
    expect(select.value).toBe("selected");
    expect([...select.options].slice(0, 2).map((o) => o.textContent)).toEqual(["Most staged publications", "Most publications in the selected stages"]);
    cleanup();
    // Every staged publication stays a choice under a pick.
    const asked = (await page({ ...SP, stage: "T1", sort: "staged" })).container;
    expect(asked.textContent).toContain("at least 3 T1 publications, most staged publications first.");
    cleanup();
    expect((await page()).container.textContent).toContain("at least 3 staged publications, most staged publications first.");
  });

  it("keeps the list's tab strip on its own row in every view, and says a publication list's range and order once", async () => {
    const strip = (c: HTMLElement) => within(c).getByRole("navigation", { name: "List" });
    const scholars = (await page()).container;
    const row = strip(scholars).parentElement!;
    expect(row.parentElement!.id).toBe("items");
    expect(row.previousElementSibling!.querySelector("h2")).not.toBeNull();
    cleanup();
    const pubs = (await page({ ...SP, view: "activities" })).container;
    expect(strip(pubs).parentElement!.className).toBe(row.className);
    const items = pubs.querySelector("#items")!;
    expect(items.textContent).not.toContain("Newest first");
    // The range (here "No publications match") is the list's own line, not the heading's as well.
    expect(items.textContent).not.toContain("No publications match");
    expect(pubs.textContent).toContain("No publications match");
    expect(within(pubs).getAllByTestId("article-range")).toHaveLength(1);
  });

  it("labels the stage key as a filter and names a trial's stage with its trial phase", async () => {
    const { container } = await page();
    expect(within(container).getByTestId("portfolio-stage-key").firstElementChild!.textContent).toBe("Filter by stage");
    // The key is in the Stage mix card's header row, beside its heading: not pinned, and no box of its own.
    const key = within(container).getByTestId("portfolio-stage-key");
    expect(within(container).getAllByTestId("portfolio-stage-key")).toHaveLength(1);
    expect(key.parentElement!.className).toBe("print:hidden");
    expect(key.closest("[class*='sticky']")).toBeNull();
    expect(key.className).not.toMatch(/\bborder\b|bg-apollo|rounded/);
    const card = key.closest("section")!;
    expect(card.getAttribute("data-testid")).toMatch(/^portfolio-by-act/);
    const row = key.parentElement!.parentElement!;
    expect(row.firstElementChild).toBe(card.querySelector("h2#activity-h"));
    expect(row.firstElementChild!.textContent).toMatch(/^Stage mix, /);
    expect(row.lastElementChild).toBe(key.parentElement);
    expect(within(container).getByTestId("portfolio-tile-trials").closest("[data-testid='portfolio-tiles'] > *")!.textContent).toContain("67% have a stage");
  });

  it("keeps a picked share off the Stage mix bar, in the Selected stages column", async () => {
    const cell = async (stage: string) => {
      const c = (await page({ ...SP, stage })).container;
      expect(within(within(c).getByTestId("portfolio-by-activity")).queryByTestId("mix-bar-pick")).toBeNull();
      return within(c).getByTestId("portfolio-mix-selected-pubs-all").textContent;
    };
    expect(await cell("T0")).toBe("T0 40%");
    cleanup();
    expect(await cell("T3-4")).toBe("T3–4 10%");
  });

  it("does not repeat an About entry's term or the trial stage rule", async () => {
    const { container } = await pageWithHeader();
    const about = within(container).getByTestId("portfolio-about");
    const def = (term: string) => [...about.querySelectorAll("dt")].find((d) => d.textContent === term)!.nextElementSibling!.textContent!;
    expect(def("Clinical trials")).toMatch(/^Studies where the scholar is the principal investigator/);
    expect(def("Clinical trials").match(/stage comes from its/g)).toHaveLength(1);
    expect(def("Grants")).toMatch(/^Awards where the scholar is PI/);
  });

  it("does not offer Centers on a center's page, and lists its departments", async () => {
    h.portfolio.mockResolvedValue({ ...DATA, page: { ...DATA.page, state: { kind: "unit", unit: "center:C1", type: "center" } } });
    const { container } = await page({ unit: "center:C1", from: "2020", to: "2021", by: "center" });
    const nav = within(container).getByRole("navigation", { name: "Break down by" });
    const centers = [...nav.children].find((x) => x.textContent!.startsWith("Centers"))!;
    expect(centers.getAttribute("aria-disabled")).toBe("true");
    expect(within(nav).getByRole("link", { current: "page" }).textContent).toBe("Departments");
    expect(h.portfolio.mock.calls[0][0].by).toBe("dept");
  });

  it("keeps the reach tile's total and share on one line", async () => {
    h.tile.mockResolvedValue(TILE);
    const { container } = await page();
    expect(within(container).getByTestId("portfolio-reach-total").parentElement!.className).toContain("whitespace-nowrap");
  });
});
