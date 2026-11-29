/**
 * Report 27's page (`downstream-reach-body.tsx`): the flag and no-unit
 * backstops; the tiles, tabs and every table cell as links to the list they
 * count (THE RULE: no number without a link); a Publications cell opening the
 * publication modal at its section only when the modal lists exactly what the
 * cell counts, and the Citing documents view otherwise; the rail's filters
 * with no counts beside them; names through the scholar hover card with the
 * CWID in monospace; and the export link. The loaders are mocked; their SQL,
 * scoping and the count-equals-list checks are `downstream-reach-report.test.ts`.
 * Fixture people, papers and documents are invented.
 */
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  reach: vi.fn(),
  pubs: vi.fn(),
  docs: vi.fn(),
  hidden: vi.fn(),
  open: vi.fn(),
  scope: { value: null as string[] | null },
  access: vi.fn(),
  baseline: vi.fn(),
  footers: new Map<string, ScholarCardFooter | undefined>(),
}));

vi.mock("@/lib/db", () => ({ db: { read: {}, write: {} }, prisma: {} }));
vi.mock("@/lib/api/data-quality", () => ({
  loadDataQualityFacets: vi.fn(async () => ({
    roleCategories: [{ value: "full_time_faculty", label: "Full-time faculty", count: 1900 }],
    departments: [{ value: "dept:N1", label: "Department of Examples", count: 40, divisions: [] }],
    centers: [],
    institutions: [],
  })),
}));
vi.mock("@/lib/edit/downstream-reach-report", async (actual) => ({
  ...(await actual<typeof import("@/lib/edit/downstream-reach-report")>()),
  resolveReachParams: async (p: { docs: number[] }) => ({
    ...p,
    scope: h.scope.value,
    docRefs: p.docs.map((id) => ({ id, level: "guideline", type: "policy", dedupKey: `k${id}`, title: `Example guideline ${id}` })),
  }),
  loadReach: h.reach,
  withReachPublicationDetails: h.pubs,
  withReachDocDetails: h.docs,
  loadModalHidden: h.hidden,
  loadReachBaseline: h.baseline,
  loadReachAreas: async () => [{ id: "area_a", label: "Example area" }],
}));
vi.mock("@/lib/edit/policy-citations-report", async (actual) => ({
  ...(await actual<typeof import("@/lib/edit/policy-citations-report")>()),
  loadPersonNames: async (p: { people: string[] }, known: { cwid: string; name: string }[]) =>
    new Map([...known.map((r) => [r.cwid, r.name] as const), ...p.people.filter((c) => c === "abc1001").map((c) => [c, "Example Person"] as const)]),
}));
vi.mock("@/lib/edit/bibliometrics-access", async (actual) => ({
  ...(await actual<typeof import("@/lib/edit/bibliometrics-access")>()),
  loadBibliometricsAccess: h.access,
}));
// The card opens on hover only; the mock keeps each person's footer for the tests to render.
vi.mock("@/components/edit/scholar-hover-card", () => ({
  ScholarHoverCard: (p: { cwid: string; children: ReactNode; footer?: ScholarCardFooter }) => {
    h.footers.set(p.cwid, p.footer);
    return <span data-testid="hover-card" data-cwid={p.cwid}>{p.children}</span>;
  },
}));
// The public modal: only its trigger is under test here.
vi.mock("@/components/publication/publication-modal", () => ({
  PublicationModalProvider: (p: { children: ReactNode }) => <div data-testid="modal-provider">{p.children}</div>,
  usePublicationModal: () => ({ open: h.open, close: vi.fn(), state: null }),
}));

import type { ReactNode } from "react";

import { renderDownstreamReachReport } from "@/components/edit/reports/downstream-reach-body";
import type { ScholarCardFooter } from "@/components/edit/scholar-hover-card";
import {
  parseReachParams,
  REACH_DEFINITION,
  REACH_TYPE_DEFINITION,
  reachLinks,
  reachQueryString,
  type ReachData,
  type ReachDocRow,
  type ReachPersonRow,
  type ReachPubRow,
} from "@/lib/edit/downstream-reach-report";
import type { AdminReportProps } from "@/lib/edit/report-registry";

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

const BASE = "/edit/reports/downstream-reach";
const pub = (pmid: string, over: Partial<ReachPubRow> = {}): ReachPubRow => ({
  pmid,
  notable: null,
  year: 2021,
  stage: "T0",
  clinical: 0,
  trial: 0,
  policy: 0,
  review: 0,
  patent: 0,
  title: `An example study ${pmid}`,
  journal: "Journal of Examples",
  doi: null,
  authors: [{ cwid: "abc1001", name: "Example Person", position: "first" }],
  ...over,
});
/** 10000001: everything the modal can list. 10000002: what it cannot. */
const PUBS: ReachPubRow[] = [
  pub("10000001", { clinical: 12, trial: 2, policy: 3, review: 2, patent: 1 }),
  pub("10000002", { stage: "none", clinical: 7, trial: 60, policy: 140, review: 120, patent: 0 }),
];
const DOC: ReachDocRow = {
  docId: 4,
  level: "guideline",
  type: "policy",
  year: 2024,
  application: false,
  papers: 17,
  title: "Example guideline",
  url: "https://pubmed.ncbi.nlm.nih.gov/90000004/",
  kind: "Clinical guideline",
  source: "Journal of Examples",
};
const PERSON: ReachPersonRow = {
  cwid: "abc1001",
  name: "Example Person",
  orgUnit: "Department of Examples",
  personType: "Full-time faculty",
  institution: "Example Institution",
  papers: 9,
  clinical: 6,
  trial: 0,
  policy: 4,
  review: 3,
  patent: 2,
};
const data = (over: Partial<ReachData> = {}): ReachData => ({
  scopeTotal: 4210,
  typePapers: { clinical: 1300, trial: 210, policy: 640, review: 2222, patent: 95 },
  groups: { reach: 1200, reviews: 675, none: 2335 },
  pubTotal: 1875,
  pubMatched: 1875,
  pubs: PUBS,
  docTotal: null,
  docs: [],
  docsWithheld: null,
  people: null,
  peopleTotal: null,
  byYear: null,
  young: null,
  ...over,
});

async function page(query: Record<string, string | string[]> = {}) {
  const props = { n: "27", session: { cwid: "sup0001", isSuperuser: true }, searchParams: query, basePath: BASE };
  const out = await renderDownstreamReachReport(props as unknown as AdminReportProps);
  return render(
    <>
      <div data-testid="subtitle">{out.subtitle}</div>
      <div data-testid="aside">{out.aside}</div>
      {out.main}
    </>,
  );
}
/** The params the page parsed, for building the links it should have drawn. */
const paramsOf = (qs: string, scope: string[] | null = null) => ({ ...parseReachParams(new URLSearchParams(qs)), scope });
const queryOf = (href: string | null) => new URLSearchParams(href!.split("?")[1] ?? "");
const ON = ["POLICY_CITATION_BADGES", "TRIAL_CITATIONS_MODAL", "PATENT_CITATIONS_MODAL", "CLINICAL_CITATIONS_MODAL"];

/** Every text node holding a digit under `root` sits inside a link or a button. */
function expectEveryNumberLinked(root: HTMLElement) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let seen = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!/\d/.test(node.textContent ?? "")) continue;
    seen += 1;
    const parent = node.parentElement!;
    // A zero's screen-reader text stands for the dash, which counts nothing.
    if (parent.classList.contains("sr-only") && node.textContent === "0") continue;
    // A year or a window length counts nothing.
    if (parent.closest("[data-not-a-count]")) continue;
    // A share of two linked counts ("(45%)") counts nothing itself.
    if (/^\(?\d+%\)?$/.test(node.textContent ?? "")) continue;
    expect(parent.closest("a, button"), `"${node.textContent}" is not a link`).not.toBeNull();
  }
  return seen;
}

beforeEach(() => {
  h.footers.clear();
  h.open.mockReset();
  h.access.mockReset().mockResolvedValue(new Set());
  h.scope.value = null;
  h.reach.mockReset().mockResolvedValue(data());
  h.pubs.mockReset().mockResolvedValue(PUBS);
  h.docs.mockReset().mockResolvedValue([]);
  h.hidden.mockReset().mockResolvedValue(new Set());
  h.baseline.mockReset().mockResolvedValue(null);
  vi.stubEnv("DOWNSTREAM_REACH_REPORT", "on");
  for (const flag of ON) vi.stubEnv(flag, "on");
});

describe("report 27 page", () => {
  it("flag off: the body is not found, and loads nothing", async () => {
    vi.stubEnv("DOWNSTREAM_REACH_REPORT", "off");
    await expect(page()).rejects.toThrow(/NEXT_HTTP_ERROR_FALLBACK;404|NEXT_NOT_FOUND/);
    expect(h.reach).not.toHaveBeenCalled();
  });

  it("a viewer with no unit is not found", async () => {
    h.scope.value = [];
    await expect(page()).rejects.toThrow(/NEXT_HTTP_ERROR_FALLBACK;404|NEXT_NOT_FOUND/);
    expect(h.reach).not.toHaveBeenCalled();
  });

  it("the page loads its own tab only, one page of it", async () => {
    await page({ view: "people", page: "3" });
    expect(h.reach).toHaveBeenCalledTimes(1);
    expect(h.reach.mock.calls[0][1]).toEqual({ views: ["people"], limit: 50, offset: 100 });
  });

  it("the scope line: every active filter in one line, several values summarized; the definition is in About", async () => {
    const view = await page({
      unit: "dept:N1",
      area: "area_a",
      type: "full_time_faculty",
      own: "in",
      stage: "T2",
      person: ["abc1001", "zzz9999", "yyy8888"],
    });
    const line = view.getByTestId("downstream-reach-scope-line");
    const items = [...line.querySelectorAll("p > span")];
    const text = items.map((i) => i.textContent!.replace(/^ · /, ""));
    // Plain values, in the reference's order; several values summarized.
    expect(text).toEqual([
      "3 people",
      "full-time faculty",
      "Department of Examples",
      "stage T2",
      "Example area",
      "including the authors' own work",
    ]);
    // The summary's full values are its title.
    expect(items[0].getAttribute("title")).toBe("People: Example Person; Unknown person (zzz9999); Unknown person (yyy8888)");
    expect(items[3].getAttribute("title")).toBe("Stage of the cited paper: T2 · Clinical trials and efficacy");
    // One line of text: no chip row, no removable chips, and the definition is not the subtitle.
    expect(view.queryByTestId("downstream-reach-chips")).toBeNull();
    expect(line.textContent).not.toContain(REACH_DEFINITION);
    expect(line.querySelector("p")!.className).toContain("line-clamp-2");
    const how = view.getByTestId("downstream-reach-how-counted");
    expect(how.querySelector("dd")!.textContent).toBe(REACH_DEFINITION);
    // The Filters button counts the scope line's items.
    expect(view.getByTestId("downstream-reach-filters-sheet-trigger").textContent).toBe(`Filters (${items.length})`);
  });

  it("a research area or unit: the baseline without them, its N and M linked to their lists", async () => {
    h.baseline.mockResolvedValue({ reach: 3100, scope: 10000 });
    const view = await page({ area: "area_a", unit: "dept:N1", basis: "cy" });
    const base = view.getByTestId("downstream-reach-baseline");
    expect(base.textContent).toBe("WCM overall: 31% (3,100 of 10,000)");
    const links = reachLinks({ ...paramsOf("area=area_a&unit=dept:N1&basis=cy"), areas: [], units: [] });
    const [n, m] = within(base).getAllByRole("link");
    // The headline's rule: the first reach group.
    expect([n.getAttribute("href"), m.getAttribute("href")]).toEqual([`${BASE}?${links.group("reach")}`, `${BASE}?${links.scope()}`]);
    expect(queryOf(n.getAttribute("href")).get("area")).toBeNull();
    expect(queryOf(n.getAttribute("href")).getAll("unit")).toEqual([]);
    expectEveryNumberLinked(base);
    cleanup();
    h.scope.value = ["dept:N1"];
    expect((await page({ area: "area_a", basis: "cy" })).getByTestId("downstream-reach-baseline").textContent).toContain("All your units: 31%");
  });

  it("a citation window: the rail's pick, the scope line, the left-out papers linked, and the years behind a disclosure", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-06-01T12:00:00Z"));
    h.reach.mockResolvedValue(
      data({
        young: 12,
        byYear: [
          { year: 2022, scope: 200, reach: 90, reviews: 10 },
          { year: 2023, scope: 100, reach: 25, reviews: 0 },
        ],
      }),
    );
    const view = await page({ win: "3", basis: "cy" });
    vi.useRealTimers();
    expect((view.getAllByTestId("downstream-reach-window")[0] as HTMLSelectElement).value).toBe("3");
    expect(view.getByTestId("downstream-reach-scope-line").textContent).toContain("citations within 3 years");
    const young = view.getByTestId("downstream-reach-young");
    expect(young.textContent).toBe("12 papers published after 2023 are not counted: too young for the 3-year window.");
    const p = paramsOf("win=3&basis=cy");
    expect(within(young).getByRole("link").getAttribute("href")).toBe(`${BASE}?${reachLinks({ ...p, window: null, from: 2024 }).scope()}`);
    const strip = view.getByTestId("downstream-reach-strip");
    // Collapsed by default; each year its first group's share, and its reviews-only count.
    expect(strip.tagName).toBe("DETAILS");
    expect((strip as HTMLDetailsElement).open).toBe(false);
    expect(strip.textContent).toBe("By publication year202245% (90 of 200) · 10 reviews only202325% (25 of 100)");
    const yl = reachLinks({ ...p, from: 2022, to: 2022 });
    expect(within(strip).getAllByRole("link").slice(0, 3).map((a) => a.getAttribute("href"))).toEqual([
      `${BASE}?${yl.group("reach")}`,
      `${BASE}?${yl.scope()}`,
      `${BASE}?${yl.group("reviews")}`,
    ]);
    expectEveryNumberLinked(view.getByTestId("downstream-reach-headline"));
    // The window rides every link.
    expect(queryOf(view.getByTestId("downstream-reach-rate").getAttribute("href")).get("win")).toBe("3");
  });

  it("the headline: the first group's share of the papers in scope, then its count and the reviews-only count, each a link", async () => {
    const view = await page();
    const links = reachLinks(paramsOf(""));
    const headline = view.getByTestId("downstream-reach-headline");
    const rate = view.getByTestId("downstream-reach-rate");
    // 1,200 of 4,210, rounded.
    expect(rate.textContent).toBe("29%");
    expect(rate.getAttribute("href")).toBe(`${BASE}?${links.group("reach")}`);
    expect(view.getByTestId("downstream-reach-rate-text").textContent).toBe(
      "of 4,210 papers were cited by clinical studies, trials, guidelines or patents",
    );
    const scope = view.getByTestId("downstream-reach-scope-total");
    expect(scope.getAttribute("href")).toBe(`${BASE}?${links.scope()}`);
    expect(queryOf(scope.getAttribute("href")).get("show")).toBe("all");
    expect(view.getByTestId("downstream-reach-rate-sub").textContent).toBe("1,200 papers · 675 more cited only by systematic reviews");
    expect(view.getByTestId("downstream-reach-reach-count").getAttribute("href")).toBe(`${BASE}?${links.group("reach")}`);
    expect(view.getByTestId("downstream-reach-reviews-count").getAttribute("href")).toBe(`${BASE}?${links.group("reviews")}`);
    // The five type figures and their caption are gone.
    expect(headline.textContent).not.toContain("A paper can count under more than one type");
    expect(view.queryByTestId("downstream-reach-tile-clinical")).toBeNull();
    expect(view.queryByTestId("downstream-reach-baseline")).toBeNull();
    expect(h.baseline).toHaveBeenCalledTimes(1);
    expectEveryNumberLinked(headline);
    expect(rate.getAttribute("aria-label")).toBe("29%: 1,200 publications cited by clinical studies, trials, guidelines or patents");
  });

  it("the headline names the ticked types, and has no rate when only systematic reviews are ticked", async () => {
    const some = await page({ ctype: ["clinical", "patent"], basis: "cy" });
    expect(some.getByTestId("downstream-reach-rate-text").textContent).toBe("of 4,210 papers were cited by clinical studies or patents");
    // Reviews not ticked: no reviews-only count, and no reviews legend item.
    expect(some.getByTestId("downstream-reach-rate-sub").textContent).toBe("1,200 papers");
    expect(some.queryByTestId("downstream-reach-legend-reviews")).toBeNull();
    cleanup();
    const reviews = await page({ ctype: ["review"], basis: "cy" });
    expect(reviews.getByTestId("downstream-reach-rate").textContent).toBe("–");
    expect(reviews.getByTestId("downstream-reach-rate").tagName).not.toBe("A");
    expect(reviews.getByTestId("downstream-reach-rate-text").textContent).toBe(
      "Check a citing type other than systematic reviews to see a rate",
    );
    expect(reviews.getByTestId("downstream-reach-rate-sub").textContent).toBe("675 cited only by systematic reviews");
  });

  it("the reach bar: the three groups of the papers in scope; its legend items are toggles to each group", async () => {
    const view = await page();
    const links = reachLinks(paramsOf(""));
    const bar = view.getByTestId("downstream-reach-bar");
    expect(bar.getAttribute("role")).toBe("img");
    expect(bar.getAttribute("aria-label")).toBe(
      "Clinical studies, trials, guidelines or patents: 1,200, Systematic reviews only: 675, Not cited downstream: 2,335",
    );
    const widths = [...bar.querySelectorAll("span")].map((x) => Number.parseFloat((x as HTMLElement).style.width));
    expect(widths).toHaveLength(2);
    expect(widths[0]).toBeCloseTo((1200 / 4210) * 100, 2);
    expect(widths[1]).toBeCloseTo((675 / 4210) * 100, 2);
    const legend = view.getByTestId("downstream-reach-legend");
    expect(legend.getAttribute("role")).toBe("group");
    for (const [g, text] of [
      ["reach", "Clinical studies, trials, guidelines or patents 1,200"],
      ["reviews", "Systematic reviews only 675"],
      ["none", "Not cited downstream 2,335"],
    ] as const) {
      const item = view.getByTestId(`downstream-reach-legend-${g}`);
      expect(item.textContent).toBe(text);
      expect(item.getAttribute("href")).toBe(`${BASE}?${links.group(g)}`);
      expect(item.getAttribute("aria-current")).toBeNull();
    }
    expectEveryNumberLinked(legend);
    cleanup();
    // Active: pressed, its link clears it, and the toolbar names it.
    const on = await page({ grp: "reviews", basis: "cy" });
    const item = on.getByTestId("downstream-reach-legend-reviews");
    expect(item.getAttribute("aria-current")).toBe("true");
    expect(queryOf(item.getAttribute("href")).get("grp")).toBeNull();
    expect(on.getByTestId("downstream-reach-legend-none").getAttribute("aria-current")).toBeNull();
    const showing = on.getByTestId("downstream-reach-showing");
    expect(showing.textContent).toBe("Showing papers cited only by systematic reviews · Clear");
    expect(within(showing).getByRole("link").getAttribute("href")).toBe(item.getAttribute("href"));
  });

  it("the cited-by filters: one per ticked type in the type order, each the papers it cited, a toggle that sorts by it", async () => {
    const view = await page();
    const links = reachLinks(paramsOf(""));
    const row = view.getByTestId("downstream-reach-cited-by");
    expect(row.getAttribute("role")).toBe("group");
    const buttons = within(row).getAllByRole("link");
    expect(buttons.map((b) => b.textContent)).toEqual([
      "guidelines or policy640",
      "trials210",
      "clinical studies1,300",
      "patents95",
      "systematic reviews2,222",
    ]);
    for (const [t, b] of (["policy", "trial", "clinical", "patent", "review"] as const).map((t, i) => [t, buttons[i]] as const)) {
      expect(b.getAttribute("href")).toBe(`${BASE}?${links.citedBy(t)}`);
      expect([queryOf(b.getAttribute("href")).get("cby"), queryOf(b.getAttribute("href")).get("sort")]).toEqual([t, t]);
      // The type's definition, from the same text as About.
      expect(b.getAttribute("title")).toBe(REACH_TYPE_DEFINITION[t]);
    }
    expectEveryNumberLinked(row);
    cleanup();
    const on = await page({ cby: "trial", sort: "trial", basis: "cy" });
    const trial = on.getByTestId("downstream-reach-cited-by-trial");
    expect(trial.getAttribute("aria-current")).toBe("true");
    expect([queryOf(trial.getAttribute("href")).get("cby"), queryOf(trial.getAttribute("href")).get("sort")]).toEqual([null, null]);
    expect(on.getByTestId("downstream-reach-showing").textContent).toBe("Showing papers cited by trials · Clear");
    // A flat list: no group headers.
    expect(on.queryByTestId("downstream-reach-group-reach")).toBeNull();
    // The rail keeps the filter across a filter change.
    const form = on.getAllByTestId("downstream-reach-filters")[0];
    expect(form.querySelector<HTMLInputElement>('input[type="hidden"][name="cby"]')?.value).toBe("trial");
    cleanup();
    const one = await page({ ctype: "clinical", basis: "cy" });
    expect(within(one.getByTestId("downstream-reach-cited-by")).getAllByRole("link").map((b) => b.textContent)).toEqual(["clinical studies1,300"]);
  });

  it("the tabs: a count only on a view that was loaded, and each a link to that view", async () => {
    const view = await page();
    const tab = (v: string) => view.getByTestId(`downstream-reach-view-${v}`);
    expect(tab("publications").textContent).toBe("Publications (1,875)");
    expect(tab("publications").getAttribute("aria-current")).toBe("page");
    // Its count is both groups: the link unfolds the reviews-only one.
    expect(queryOf(tab("publications").getAttribute("href")).get("rev")).toBe("1");
    // Not loaded on this view: no number without its list.
    expect(tab("documents").textContent).toBe("Citing documents");
    expect(tab("people").textContent).toBe("People");
    expect(queryOf(tab("documents").getAttribute("href")).get("view")).toBe("documents");
  });

  it("a Publications row: the title opens the modal, then journal, year, the stage when one is assigned, the authors as text, the PMID", async () => {
    const view = await page();
    expect(view.getByTestId("modal-provider")).toBeTruthy();
    const rows = view.getAllByTestId("downstream-reach-pub-row");
    expect(rows).toHaveLength(2);
    expect(view.getByTestId("downstream-reach-publications").querySelector("table")).toBeNull();
    const first = within(rows[0]);
    fireEvent.click(first.getByTestId("downstream-reach-title"));
    expect(h.open).toHaveBeenLastCalledWith("10000001");
    expect(first.getByTestId("pub-row-stage").textContent).toBe("T0Basic research");
    // No stage: nothing, not "No stage".
    expect(within(rows[1]).queryByTestId("pub-row-stage")).toBeNull();
    expect(rows[1].textContent).not.toContain("No stage");
    // Authors as text, not headshots.
    expect(first.queryByTestId("hover-card")).toBeNull();
    expect(first.getByTestId("downstream-reach-authors").textContent).toBe("Person E (first)");
    // The PMID links to PubMed, with no copy button.
    const pmid = first.getByRole("link", { name: "PMID 10000001" });
    expect(pmid.getAttribute("href")).toBe("https://pubmed.ncbi.nlm.nih.gov/10000001/");
    expect(first.queryByRole("button", { name: /copy/i })).toBeNull();
  });

  it("a paper the public modal will not open: a plain title", async () => {
    h.hidden.mockResolvedValue(new Set(["10000001"]));
    const view = await page();
    const row = within(view.getAllByTestId("downstream-reach-pub-row")[0]);
    expect(row.queryByTestId("downstream-reach-title")).toBeNull();
    expect(row.getByText("An example study 10000001")).toBeTruthy();
  });

  it("count chips: one per ticked type with a count, in the type order, singular or plural; the cited-by type emphasized", async () => {
    const view = await page();
    const chips = (row: HTMLElement) => within(row).getByTestId("downstream-reach-chips-row");
    const [one, two] = view.getAllByTestId("downstream-reach-pub-row");
    expect([...chips(one).querySelectorAll("button")].map((b) => b.textContent)).toEqual([
      "3 guidelines or policy",
      "2 trials",
      "12 clinical studies",
      "1 patent",
      "2 systematic reviews",
    ]);
    // A zero has no chip.
    expect([...chips(two).querySelectorAll("button")].map((b) => b.textContent)).toEqual([
      "140 guidelines or policy",
      "60 trials",
      "7 clinical studies",
      "120 systematic reviews",
    ]);
    for (const b of chips(one).querySelectorAll("button")) {
      expect(b.getAttribute("aria-expanded")).toBe("false");
      expectEveryNumberLinked(b as HTMLElement);
    }
    cleanup();
    const ticked = await page({ ctype: ["clinical", "trial"], basis: "cy" });
    expect(
      [...within(ticked.getAllByTestId("downstream-reach-pub-row")[0]).getByTestId("downstream-reach-chips-row").querySelectorAll("button")].map(
        (b) => b.textContent,
      ),
    ).toEqual(["2 trials", "12 clinical studies"]);
    cleanup();
    const hot = await page({ cby: "trial", sort: "trial", basis: "cy" });
    const row = within(hot.getAllByTestId("downstream-reach-pub-row")[0]);
    expect(row.getByTestId("downstream-reach-chip-trial").className).toContain("bg-apollo-slate");
    expect(row.getByTestId("downstream-reach-chip-clinical").className).not.toContain("bg-apollo-slate");
  });

  it("a chip lists the paper's citing documents of its type in the row; another switches the list; the open one closes it", async () => {
    const fetchMock = vi.fn(async (u: string) => {
      const only = new URL(u, "https://x.example").searchParams.get("only");
      const group = (type: string, total: number) => ({
        type,
        total,
        docs: [{ kind: type === "trial" ? "Registered trial" : "Clinical study", source: "NCT01234567", facts: "Phase 2 · Completed", year: 2024, title: `A ${type} document`, url: "https://example.org/d" }],
      });
      return { ok: true, json: async () => ({ groups: only ? [group(only, only === "trial" ? 2 : 12)] : [group("trial", 2), group("clinical", 12)] }) };
    });
    vi.stubGlobal("fetch", fetchMock);
    const view = await page({ basis: "cy" });
    const p = paramsOf("basis=cy");
    const links = reachLinks(p);
    const row = within(view.getAllByTestId("downstream-reach-pub-row")[0]);
    const endpoint = `/api/edit/reports/downstream-reach/paper-docs?${reachQueryString(p, { view: "documents", pmid: "10000001", q: "", showAll: false })}`;
    const trial = row.getByTestId("downstream-reach-chip-trial");
    fireEvent.click(trial);
    expect(fetchMock).toHaveBeenLastCalledWith(`${endpoint}&only=trial`, expect.anything());
    expect(trial.getAttribute("aria-expanded")).toBe("true");
    expect(await row.findByText("A trial document")).toBeTruthy();
    const list = row.getByTestId("downstream-reach-row-docs");
    expect(within(list).getByRole("link", { name: "2 trials" }).getAttribute("href")).toBe(`${BASE}?${links.paperDocs("10000001", "trial")}`);
    expect(within(list).getByRole("link", { name: "Open in Citing documents" }).getAttribute("href")).toBe(
      `${BASE}?${links.paperDocs("10000001", "trial")}`,
    );
    expectEveryNumberLinked(list);
    // Another chip switches the list.
    fireEvent.click(row.getByTestId("downstream-reach-chip-clinical"));
    expect(trial.getAttribute("aria-expanded")).toBe("false");
    expect(await row.findByText("A clinical document")).toBeTruthy();
    expect(row.queryByText("A trial document")).toBeNull();
    // The open one closes it.
    fireEvent.click(row.getByTestId("downstream-reach-chip-clinical"));
    expect(row.queryByTestId("downstream-reach-row-docs")).toBeNull();
    // Show all: every type, grouped in the chips' order, and the drill-down for the paper.
    const all = row.getByTestId("downstream-reach-show-all-docs");
    expect(all.textContent).toBe("Show all 20");
    fireEvent.click(all);
    expect(fetchMock).toHaveBeenLastCalledWith(endpoint, expect.anything());
    expect(await row.findByText("A clinical document")).toBeTruthy();
    expect(all.getAttribute("aria-expanded")).toBe("true");
    expect(all.textContent).toBe("Hide list");
    expect(within(row.getByTestId("downstream-reach-row-docs")).getByRole("link", { name: "Open in Citing documents" }).getAttribute("href")).toBe(
      `${BASE}?${links.paperDocs("10000001", null)}`,
    );
    // Reopening a list fetches nothing new.
    fireEvent.click(trial);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    vi.unstubAllGlobals();
  });

  it("the citing-document line: the top document, its full title wrapping to two lines, then Show all N", async () => {
    const trial = { type: "trial" as const, kind: "Registered trial", id: "NCT01234567", facts: "Phase 2 · Completed", year: 2023, title: "A long <i>trial</i> title", url: "https://clinicaltrials.gov/study/NCT01234567" };
    h.pubs.mockResolvedValue([
      pub("10000001", { clinical: 2, trial: 1, notable: trial }),
      pub("10000002", { patent: 1, notable: { type: "patent", kind: "Patent", id: "US 9,000,001 B2", facts: null, year: 2020, title: "A method", url: "https://patents.google.com/patent/US9000001B2" } }),
    ]);
    const view = await page({ basis: "cy" });
    const [one, two] = view.getAllByTestId("downstream-reach-notable");
    expect(one.textContent).toBe("Registered trialNCT01234567 · Phase 2 · Completed · A long trial title");
    expect(one.className).toContain("line-clamp-2");
    const title = within(one).getByRole("link", { name: "A long trial title" });
    expect([title.getAttribute("href"), title.getAttribute("title"), title.getAttribute("target")]).toEqual([trial.url, "A long trial title", "_blank"]);
    // "Show all N" in place of "+N more".
    const rows = view.getAllByTestId("downstream-reach-pub-row");
    expect(within(rows[0]).getByTestId("downstream-reach-show-all-docs").textContent).toBe("Show all 3");
    expect(rows[0].textContent).not.toContain("more");
    // A patent shows its year; with one document there is nothing more to show.
    expect(two.textContent).toBe("PatentUS 9,000,001 B2 · 2020 · A method");
    expect(within(rows[1]).queryByTestId("downstream-reach-show-all-docs")).toBeNull();
  });

  it("groups: a header per group with its count; the reviews-only group folds into one bar at the end of the list", async () => {
    // The last page of the first group.
    h.reach.mockResolvedValue(data({ pubMatched: 2 }));
    const view = await page({ basis: "cy" });
    const links = reachLinks(paramsOf("basis=cy"));
    const head = view.getByTestId("downstream-reach-group-reach");
    expect(head.textContent).toBe("Cited by clinical studies, trials, guidelines or patents1,200 papers");
    expect(within(head).getByRole("link").getAttribute("href")).toBe(`${BASE}?${links.group("reach")}`);
    const fold = view.getByTestId("downstream-reach-reviews-fold");
    // 675 of the 1,875 cited, rounded.
    expect(fold.textContent).toBe("675 papers cited only by systematic reviews · 36% of the 1,875Show");
    const [group, cited, show] = within(fold).getAllByRole("link");
    expect([group.getAttribute("href"), cited.getAttribute("href")]).toEqual([`${BASE}?${links.group("reviews")}`, `${BASE}?${links.cited()}`]);
    expect(queryOf(show.getAttribute("href")).get("rev")).toBe("1");
    // Show opens the page the reviews-only group starts on: 1,200 first-group papers fill 24
    // pages of 50, so page 25 (spec F3: paging runs through the first group).
    expect(queryOf(show.getAttribute("href")).get("page")).toBe("25");
    expectEveryNumberLinked(fold);
    expectEveryNumberLinked(head);
    cleanup();
    // Paged: the bar is on the first group's last page, and Show carries on from there.
    h.reach.mockResolvedValue(data({ pubMatched: 1200 }));
    const paged = await page({ basis: "cy", page: "24" });
    expect(queryOf(paged.getByTestId("downstream-reach-reviews-show").getAttribute("href")).get("page")).toBe("25");
    // No live region around the whole list: only a row's opened chip list announces itself.
    expect(paged.getByTestId("downstream-reach-publications").getAttribute("aria-live")).toBeNull();
    cleanup();
    // Not the last page: the bar waits for the end of the first group.
    h.reach.mockResolvedValue(data({ pubMatched: 120 }));
    expect((await page({ basis: "cy" })).queryByTestId("downstream-reach-reviews-fold")).toBeNull();
    cleanup();
    // Unfolded: the reviews-only group under its own header, with Hide.
    h.reach.mockResolvedValue(data());
    h.pubs.mockResolvedValue([...PUBS, pub("10000003", { review: 4 })]);
    const unfolded = await page({ rev: "1", basis: "cy" });
    expect(unfolded.queryByTestId("downstream-reach-reviews-fold")).toBeNull();
    const reviews = unfolded.getByTestId("downstream-reach-group-reviews");
    expect(reviews.textContent).toBe("Cited only by systematic reviews675 papers · Hide");
    const hide = queryOf(within(reviews).getByRole("link", { name: "Hide" }).getAttribute("href"));
    expect(hide.get("rev")).toBeNull();
    // Hide goes back to the first group's last page, where the folded bar is.
    expect(hide.get("page")).toBe("24");
    const list = unfolded.getByTestId("downstream-reach-publications");
    const order = [...list.children].map((el) => el.getAttribute("data-testid"));
    expect(order).toEqual([
      "downstream-reach-group-reach",
      "downstream-reach-pub-row",
      "downstream-reach-pub-row",
      "downstream-reach-group-reviews",
      "downstream-reach-pub-row",
    ]);
  });

  it("Sort by: Furthest reach, Most citing documents, the ticked types in the type order, Newest, Oldest; no header sorting", async () => {
    const view = await page({ ctype: ["clinical", "trial"], basis: "cy" });
    const options = [...view.container.querySelectorAll<HTMLOptionElement>('select[name="sort"] option')].map((o) => [o.value, o.textContent]);
    expect(options).toEqual([
      ["reach", "Furthest reach"],
      ["cited", "Most citing documents"],
      ["trial", "Registered trials"],
      ["clinical", "Clinical studies"],
      ["year", "Newest"],
      ["oldest", "Oldest"],
    ]);
    expect((view.container.querySelector<HTMLSelectElement>('select[name="sort"]'))!.value).toBe("reach");
    expect(view.container.querySelector("[aria-sort]")).toBeNull();
    const form = view.getAllByTestId("downstream-reach-filters")[0];
    expect(form.querySelector('input[type="hidden"][name="order"]')).toBeNull();
  });

  it("authors: the ones that put the paper in scope, with positions, three then +N", async () => {
    const a = (cwid: string, name: string, position: "first" | "middle" | "last") => ({ cwid, name, position, roleCategory: "full_time_faculty" });
    h.pubs.mockResolvedValue([
      pub("10000001", {
        clinical: 1,
        authors: [a("m1", "Ana First", "first"), a("m2", "Bo Middle", "middle"), a("m3", "Cy Middle", "middle"), a("m4", "Di Other", "middle"), a("m5", "Eve Sample", "last")],
        matched: ["m5", "m3", "m1", "m2"],
      }),
    ]);
    const view = await page({ type: "full_time_faculty", basis: "cy" });
    const authors = within(view.getAllByTestId("downstream-reach-pub-row")[0]).getByTestId("downstream-reach-authors");
    expect(authors.textContent).toBe("First A (first), Sample E (last), Middle B (middle) +1");
    const more = within(authors).getByRole("button");
    expect([more.textContent, more.getAttribute("aria-expanded"), more.getAttribute("aria-label")]).toEqual(["+1", "false", "1 more author"]);
    fireEvent.click(more);
    expect(authors.textContent).toBe("First A (first), Sample E (last), Middle B (middle), Middle C (middle) less");
    expect(more.getAttribute("aria-expanded")).toBe("true");
    expect(authors.querySelector("span")!.getAttribute("title")).toBe("Ana First, first author");
  });

  it("the metadata line gives the journal's abbreviation, the full name on hover", async () => {
    h.pubs.mockResolvedValue([pub("10000001", { clinical: 1, journal: "Journal of Examples in Medicine", journalAbbrev: "J Ex Med" })]);
    const view = await page({ basis: "cy" });
    const row = view.getAllByTestId("downstream-reach-pub-row")[0];
    const meta = row.querySelector<HTMLElement>('[title="Journal of Examples in Medicine"]')!;
    expect(meta.textContent).toContain("J Ex Med");
    expect(meta.textContent).not.toContain("Journal of Examples in Medicine");
  });

  it("the every-publication listing says what it is and how to leave it", async () => {
    h.reach.mockResolvedValue(data({ pubMatched: 4210 }));
    const view = await page({ show: "all", stage: ["T0", "T1"], basis: "cy", from: "2020" });
    const note = view.getByTestId("downstream-reach-show-all");
    expect(note.textContent).toContain(
      "Every publication in scope: those cited downstream first, in the order chosen, then those not cited, newest first.",
    );
    expect(within(note).getByRole("link").textContent).toBe("Hide papers not cited downstream");
    expect(queryOf(within(note).getByRole("link").getAttribute("href")).get("show")).toBeNull();
    expect(view.getByTestId("downstream-reach-pager").textContent).toContain("1–50 of 4,210");
    expect(view.getByTestId("downstream-reach-scope-line").textContent).toContain("every publication in scope, cited or not");
  });

  it("the Citing documents view: the title links out, with type and year, and the count opens the papers it cites", async () => {
    h.reach.mockResolvedValue(data({ pubs: [], docTotal: 312, docs: [DOC] }));
    h.pubs.mockResolvedValue([]);
    h.docs.mockResolvedValue([DOC]);
    const view = await page({ view: "documents" });
    expect(view.getByTestId("downstream-reach-view-documents").textContent).toBe("Citing documents (312)");
    const row = within(view.getByTestId("downstream-reach-doc-row"));
    const title = row.getByRole("link", { name: "Example guideline" });
    expect(title.getAttribute("href")).toBe("https://pubmed.ncbi.nlm.nih.gov/90000004/");
    expect(title.getAttribute("target")).toBe("_blank");
    expect(row.getByText("Clinical guideline")).toBeTruthy();
    expect(row.getByText("2024")).toBeTruthy();
    const count = row.getByRole("link", { name: "17 papers cited by this document" });
    expect(count.textContent).toBe("17");
    expect(count.getAttribute("href")).toBe(`${BASE}?${reachLinks(paramsOf("view=documents")).docPapers(4)}`);
    const q = queryOf(count.getAttribute("href"));
    expect([q.get("view"), q.getAll("doc")]).toEqual([null, ["4"]]);
    expect(view.getByTestId("downstream-reach-pager").textContent).toContain("1–50 of 312");
  });

  it("a Citing documents count is withheld when the URL can carry no more document filters", async () => {
    h.reach.mockResolvedValue(data({ pubs: [], docTotal: 1, docs: [DOC] }));
    h.docs.mockResolvedValue([DOC]);
    const view = await page({ view: "documents", doc: ["11", "12", "13", "14", "15"], basis: "cy" });
    const row = view.getByTestId("downstream-reach-doc-row");
    expect(row.textContent).not.toContain("17");
    expect(row.textContent).toContain("Remove a “Cited by” filter to open");
    // Each filter is named in the scope line, with a link that removes it (the rail has no control for it).
    const line = view.getByTestId("downstream-reach-scope-line");
    expect(line.textContent).toContain("cited by “Example guideline 11”");
    const remove = within(line).getByRole("link", { name: "Remove cited by “Example guideline 11”" });
    expect(queryOf(remove.getAttribute("href")).getAll("doc")).toEqual(["12", "13", "14", "15"]);
  });

  it("the People view: resolved names in the hover card, the CWID in monospace, and every count a link to that person's papers", async () => {
    h.reach.mockResolvedValue(data({ pubs: [], people: [PERSON], peopleTotal: 1 }));
    h.pubs.mockResolvedValue([]);
    const view = await page({ view: "people" });
    expect(view.getByTestId("downstream-reach-view-people").textContent).toBe("People (1)");
    const row = view.getByTestId("downstream-reach-person-row");
    const card = within(row).getByTestId("hover-card");
    expect(card.getAttribute("data-cwid")).toBe("abc1001");
    expect(card.textContent).toBe("Example Person");
    const cwid = within(row).getByText("abc1001");
    expect(cwid.className).toContain("font-mono");
    expect([...view.getByTestId("downstream-reach-people").querySelectorAll("th")].map((th) => th.textContent)).toEqual([
      "Person",
      "Org unit",
      "Person type",
      "Papers cited downstream",
      "Papers cited by clinical studies",
      "Papers cited by registered trials",
      "Papers cited in guidelines or policy",
      "Papers cited in systematic reviews",
      "Papers cited in patents",
    ]);
    // Counts only: no percentages anywhere in the table.
    expect(view.getByTestId("downstream-reach-people").textContent).not.toContain("%");
    const links = reachLinks(paramsOf("view=people"));
    const hrefs = within(row).getAllByRole("link").map((a) => [a.textContent, a.getAttribute("href")]);
    expect(hrefs).toEqual([
      ["9", `${BASE}?${links.person("abc1001", null)}`],
      ["6", `${BASE}?${links.person("abc1001", "clinical")}`],
      ["4", `${BASE}?${links.person("abc1001", "policy")}`],
      ["3", `${BASE}?${links.person("abc1001", "review")}`],
      ["2", `${BASE}?${links.person("abc1001", "patent")}`],
    ]);
    // The link is the person as first or senior author, which is what was counted.
    const q = queryOf(hrefs[1][1]);
    expect([q.getAll("person"), q.getAll("pos"), q.getAll("ctype")]).toEqual([["abc1001"], ["first", "last"], ["clinical"]]);
    for (const cell of row.querySelectorAll("td.text-right")) expectEveryNumberLinked(cell as HTMLElement);
    // Each link says whose papers and which citing type it opens, not just a number.
    expect(within(row).getAllByRole("link").map((a) => a.getAttribute("aria-label"))).toEqual([
      "9 papers by Example Person cited downstream",
      "6 papers by Example Person cited by clinical studies",
      "4 papers by Example Person cited in guidelines or policy",
      "3 papers by Example Person cited in systematic reviews",
      "2 papers by Example Person cited in patents",
    ]);
  });

  it("the People tab counts everyone listed, not the search's matches, since the tab's link drops the search", async () => {
    h.reach.mockResolvedValue(data({ pubs: [], people: [PERSON], peopleTotal: 34 }));
    const view = await page({ view: "people", q: "example" });
    const tab = view.getByTestId("downstream-reach-view-people");
    expect(tab.textContent).toBe("People (34)");
    expect(queryOf(tab.getAttribute("href")).get("q")).toBeNull();
    // The pager runs over the matches.
    expect(view.getAllByTestId("downstream-reach-person-row")).toHaveLength(1);
    cleanup();
    // Not loaded: no count.
    h.reach.mockResolvedValue(data());
    expect((await page()).getByTestId("downstream-reach-view-people").textContent).toBe("People");
  });

  it("the People view pages in fifties and says when nobody qualifies", async () => {
    const many = Array.from({ length: 120 }, (_, i) => ({ ...PERSON, cwid: `zzz${1000 + i}`, name: `Person ${i}` }));
    h.reach.mockResolvedValue(data({ pubs: [], people: many }));
    const view = await page({ view: "people", page: "2" });
    expect(view.getAllByTestId("downstream-reach-person-row")).toHaveLength(50);
    expect(view.getByTestId("downstream-reach-pager").textContent).toContain("51–100 of 120");
    cleanup();
    h.reach.mockResolvedValue(data({ pubs: [], people: [] }));
    const empty = await page({ view: "people" });
    expect(empty.container.textContent).toContain(
      "No scholar has 3 or more first- or senior-author papers cited downstream for this combination.",
    );
  });

  it("the Person box with nobody chosen is the type-ahead alone: no tag, no person sent", async () => {
    const view = await page();
    const person = within(view.getAllByTestId("downstream-reach-rail")[0]).getByTestId("downstream-reach-person");
    expect(within(person).getByRole("combobox", { name: "Person" })).toBeTruthy();
    expect(within(person).queryAllByTestId("downstream-reach-person-tag")).toHaveLength(0);
    expect(person.querySelector('input[name="person"]')).toBeNull();
    // The box itself is not a filter: it has no name, so the form never sends what is typed.
    expect(within(person).getByRole("combobox").getAttribute("name")).toBeNull();
  });

  it("the rail: citing type, own work, stage and research area, and no counts beside any option", async () => {
    const view = await page({ person: ["abc1001"], area: ["area_a"], basis: "cy" });
    const rail = within(view.getAllByTestId("downstream-reach-rail")[0]);
    const boxes = (testId: string) =>
      [...rail.getByTestId(testId).querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].map((i) => [i.name, i.value, i.checked]);
    // Every option the filter includes is ticked: no "none = all" state (spec E2).
    expect(boxes("downstream-reach-ctype")).toEqual([
      ["", "on", true],
      ["ctype", "clinical", true],
      ["ctype", "trial", true],
      ["ctype", "policy", true],
      ["ctype", "review", true],
      ["ctype", "patent", true],
    ]);
    expect(rail.getByTestId<HTMLInputElement>("downstream-reach-own").checked).toBe(true);
    expect(boxes("downstream-reach-stage")).toEqual([
      ["", "on", false],
      ["stage", "T0", true],
      ["stage", "T1", true],
      ["stage", "T2", false],
      ["stage", "T3-4", false],
      ["stage", "none", false],
    ]);
    // Author position and person type are checkbox groups too, all ticked when unfiltered.
    expect(boxes("downstream-reach-position")).toEqual([
      ["", "on", true],
      ["pos", "first", true],
      ["pos", "last", true],
      ["pos", "middle", true],
    ]);
    // Person type's "All" box is sent while ticked: the parser cannot know every type.
    expect(boxes("downstream-reach-person-type")).toEqual([
      ["type", "any", true],
      ["type", "full_time_faculty", true],
    ]);
    const form = rail.getByTestId("downstream-reach-filters");
    const hidden = (name: string) =>
      [...form.querySelectorAll<HTMLInputElement>(`input[type="hidden"][name="${name}"]`)].map((i) => i.value);
    // The submitted form says so: no stage ticked is every stage, and own work is in unless the box is ticked.
    expect(hidden("stage")).toEqual(["any"]);
    expect(hidden("own")).toEqual(["in"]);
    // A chosen person and research area are tags, sent as hidden inputs.
    expect(hidden("person")).toEqual(["abc1001"]);
    expect(hidden("area")).toEqual(["area_a"]);
    // A chosen person is named, never shown as a bare CWID, and can be removed.
    const person = rail.getByTestId("downstream-reach-person");
    expect(within(person).getByTestId("downstream-reach-person-tag").textContent).toBe("Example Person");
    expect(within(person).getByRole("button", { name: "Remove Example Person" })).toBeTruthy();
    expect(within(rail.getByTestId("downstream-reach-area")).getByTestId("downstream-reach-area-tag").textContent).toBe("Example area");
    // No number beside any option: units and person types carry counts on reports 24 and 25.
    // (The stage group's digits are stage names: T0, T3-4.)
    for (const id of ["org-unit", "person-type", "ctype", "position", "area"]) {
      expect(rail.getByTestId(`downstream-reach-${id}`).textContent, id).not.toMatch(/\d/);
    }
  });

  it("own work included: the box is unticked and the scope line says so", async () => {
    const view = await page({ own: "in", stage: "any", basis: "cy" });
    const rail = within(view.getAllByTestId("downstream-reach-rail")[0]);
    expect(rail.getByTestId<HTMLInputElement>("downstream-reach-own").checked).toBe(false);
    expect(view.getByTestId("downstream-reach-scope-line").textContent).toContain("including the authors' own work");
    // Every stage: the stage group is all ticked, and the scope line names no stage (spec E2).
    const stage = rail.getByTestId("downstream-reach-stage");
    expect([...stage.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].every((i) => i.checked)).toBe(true);
    expect(view.getByTestId("downstream-reach-scope-line").textContent).not.toContain("Stage:");
    // Nor all five citing types.
    expect(view.getByTestId("downstream-reach-scope-line").textContent).not.toContain("Citing type");
  });

  it("the scope line summarizes several org units, and names one person's position plainly", async () => {
    const view = await page({ unit: ["dept:N1", "dept:N2", "dept:N3"], person: "abc1001", pos: ["first", "last"] });
    const text = view.getByTestId("downstream-reach-scope-line").textContent!;
    expect(text).toContain("Department of Examples and 2 more org units");
    expect(text).toContain("Example Person · first or last author");
  });

  it("a unit administrator's units are named, and offered alone", async () => {
    h.scope.value = ["dept:N1"];
    const view = await page();
    expect(view.getAllByTestId("downstream-reach-scope")[0].textContent).toContain("Department of Examples");
    expect(view.getByTestId("downstream-reach-scope-line").textContent).toContain("within Department of Examples");
  });

  it("the uncited toggle: the count of papers not cited, opening the list with them after the cited ones", async () => {
    const view = await page();
    const toggle = view.getByTestId("downstream-reach-uncited-toggle");
    // The not-cited group: 4,210 in scope less 1,875 cited.
    expect(toggle.textContent).toBe("Show papers not cited downstream");
    expect(toggle.parentElement!.textContent).toBe("Show papers not cited downstream (2,335)");
    expect(toggle.getAttribute("href")).toBe(`${BASE}?${reachLinks(paramsOf("")).scope()}`);
    // Its count opens exactly the papers it counts: those not cited, alone.
    const count = view.getByTestId("downstream-reach-uncited-count");
    expect(count.getAttribute("href")).toBe(`${BASE}?${reachLinks(paramsOf("")).group("none")}`);
    cleanup();
    h.reach.mockResolvedValue(data({ scopeTotal: 1875, groups: { reach: 1200, reviews: 675, none: 0 } }));
    expect((await page()).queryByTestId("downstream-reach-uncited-toggle")).toBeNull();
    cleanup();
    // A filter is active: the toolbar names it instead.
    h.reach.mockResolvedValue(data());
    const filtered = await page({ cby: "trial", basis: "cy" });
    expect(filtered.queryByTestId("downstream-reach-uncited-toggle")).toBeNull();
    cleanup();
    // The not-cited group alone: no search or sort, just what is shown and how to clear it.
    const none = await page({ grp: "none", basis: "cy" });
    expect(none.getByTestId("downstream-reach-showing").textContent).toBe("Showing papers not cited downstream, newest first · Clear");
    expect(none.container.querySelector('select[name="sort"]')).toBeNull();
  });

  it("each cited-by filter explains its type, from the same text as the definitions", async () => {
    const view = await page();
    for (const t of ["clinical", "trial", "policy", "review", "patent"] as const) {
      expect(view.getByTestId(`downstream-reach-cited-by-${t}`).getAttribute("title")).toBe(REACH_TYPE_DEFINITION[t]);
    }
    const how = view.getByTestId("downstream-reach-how-counted");
    expect(how.tagName).toBe("DETAILS");
    expect(how.textContent).toContain("How these numbers are counted");
    for (const t of ["clinical", "patent"] as const) expect(how.textContent).toContain(REACH_TYPE_DEFINITION[t]);
  });

  it("the export: the same filters, without the search; the uncited toggle rides along", async () => {
    const view = await page({ q: "kinase", show: "all", ctype: "patent", basis: "cy", own: "in" });
    const href = view.getByTestId("downstream-reach-download").getAttribute("href")!;
    expect(href.startsWith("/api/edit/reports/downstream-reach?")).toBe(true);
    const q = queryOf(href);
    // Every cited paper: the reviews-only group is never folded in the download.
    expect([q.getAll("ctype"), q.get("own"), q.get("q"), q.get("show"), q.get("rev")]).toEqual([["patent"], "in", null, "all", "1"]);
    expect(view.getByTestId("downstream-reach-download").textContent).toBe("Export");
    expect(view.getByTestId("downstream-reach-download-note").textContent).toBe(
      "Publications, Citing documents, People and Criteria sheets",
    );
  });

  it("the note states the counting rule, the people rule, the stage caveat and the sources", async () => {
    const view = await page();
    const note = view.getByTestId("downstream-reach-how-counted").textContent!;
    for (const said of [
      "Only ReCiter-confirmed authorships of active scholars count",
      "Every number opens the list of what it counts",
      "first or senior author",
      "A later stage is not a better one",
      "NIH iCite",
      "ClinicalTrials.gov",
      "Reliance on Science",
      "Guidelines and policy counts health-authority documents, clinical guidelines and consensus statements.",
      "Systematic reviews are counted on their own",
    ]) {
      expect(note).toContain(said);
    }
  });
});

describe("the rail's checkbox groups (spec E2)", () => {
  it('"All" ticks every option; the last option, or "All" with everything ticked, cannot be cleared', async () => {
    const { AtLeastOneChecklist } = await import("@/components/edit/reports/downstream-reach-client");
    const submits = vi.fn();
    const view = render(
      <form onChange={submits}>
        <AtLeastOneChecklist
          name="g"
          options={[
            { value: "a", label: "A" },
            { value: "b", label: "B" },
          ]}
          selected={["a"]}
        />
      </form>,
    );
    const [all, a, b] = view.getAllByRole("checkbox") as HTMLInputElement[];
    expect([all.checked, a.checked, b.checked]).toEqual([false, true, false]);
    // The last ticked option: the click is cancelled, nothing submits, and the note says why.
    fireEvent.click(a);
    expect(a.checked).toBe(true);
    expect(submits).not.toHaveBeenCalled();
    expect(view.getByRole("status").textContent).toBe("Choose at least one.");
    // "All" ticks the rest before the form hears the change.
    fireEvent.click(all);
    expect([all.checked, a.checked, b.checked]).toEqual([true, true, true]);
    expect(submits).toHaveBeenCalledTimes(1);
    // "All" again would clear everything: refused.
    fireEvent.click(all);
    expect([all.checked, a.checked, b.checked]).toEqual([true, true, true]);
    expect(submits).toHaveBeenCalledTimes(1);
  });
});
