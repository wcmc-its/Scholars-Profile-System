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

// The "Everyone" gate (lib/edit/report-audience.ts) has its own test; here it is a stand-in:
// A site-wide role, or any unit the file's own `loadManageableUnits` mock returns.
type GateSession = { cwid: string; isSuperuser?: boolean; isCommsSteward?: boolean; isDeveloper?: boolean };
vi.mock("@/lib/edit/report-audience", () => ({
  canRunEveryoneReports: async (s: GateSession) => {
    if (s.isSuperuser || s.isCommsSteward || s.isDeveloper) return true;
    const { loadManageableUnits } = await import("@/lib/edit/manageable-units");
    const { db } = await import("@/lib/db");
    const mine = (await loadManageableUnits(s.cwid, db?.read as never)) as unknown as Record<string, unknown> | undefined;
    return Object.values(mine ?? {}).some((v) => Array.isArray(v) && v.length > 0);
  },
  EVERYONE_AUDIENCE: "Everyone with a console role",
  EVERYONE_RULE: "everyone rule",
}));

const h = vi.hoisted(() => ({
  reach: vi.fn(),
  pubs: vi.fn(),
  docs: vi.fn(),
  hidden: vi.fn(),
  open: vi.fn(),
  access: vi.fn(),
  baseline: vi.fn(),
  outside: vi.fn(async (): Promise<string[]> => []),
  portfolio: vi.fn(async () => true),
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
    docRefs: p.docs.map((id) => ({ id, level: "guideline", type: "policy", dedupKey: `k${id}`, title: `Example guideline ${id}` })),
  }),
  loadReach: h.reach,
  withReachPublicationDetails: h.pubs,
  withReachDocDetails: h.docs,
  loadModalHidden: h.hidden,
  loadReachBaseline: h.baseline,
  loadPeopleOutsideTypes: h.outside,
  loadReachAreas: async () => [{ id: "area_a", label: "Example area", count: 12 }],
}));
vi.mock("@/lib/edit/policy-citations-report", async (actual) => ({
  ...(await actual<typeof import("@/lib/edit/policy-citations-report")>()),
  loadPersonNames: async (p: { people: string[] }, known: { cwid: string; name: string }[]) =>
    new Map([...known.map((r) => [r.cwid, r.name] as const), ...p.people.filter((c) => c === "abc1001").map((c) => [c, "Example Person"] as const)]),
}));
// The sister reports' names and addresses: the defaults, no table read.
vi.mock("@/lib/edit/report-meta", async (actual) => {
  const real = await actual<typeof import("@/lib/edit/report-meta")>();
  return { ...real, reportMetaFor: async (key: keyof typeof real.REPORT_META_DEFAULTS) => ({ key, ...real.REPORT_META_DEFAULTS[key] }) };
});
vi.mock("@/lib/edit/translational-portfolio-report", async (actual) => ({
  ...(await actual<typeof import("@/lib/edit/translational-portfolio-report")>()),
  canViewTranslationalPortfolioReport: h.portfolio,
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
import { REACH_SHEET_OPEN_KEY } from "@/components/edit/reports/downstream-reach-rail";
import type { ScholarCardFooter } from "@/components/edit/scholar-hover-card";
import {
  DEFAULT_REACH_TYPES,
  DEFAULT_STAGES,
  parseReachParams,
  REACH_DEFINITION,
  REACH_TYPE_DEFINITION,
  REACH_TYPES,
  reachLinks,
  reachQueryString,
  type ReachData,
  type ReachDocRow,
  type ReachPersonRow,
  type ReachPubRow,
} from "@/lib/edit/downstream-reach-report";
import { bibliometricsHref } from "@/lib/edit/bibliometrics-access";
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
  unit: "example guideline 2024",
  type: "policy",
  year: 2024,
  application: false,
  papers: 17,
  title: "Example guideline",
  url: "https://pubmed.ncbi.nlm.nih.gov/90000004/",
  kind: "Clinical guideline",
  source: "Example Society",
  cites: [
    { pmid: "10000001", title: "An example study 10000001", year: 2022 },
    { pmid: "10000002", title: "An example study 10000002", year: 2021 },
    { pmid: "10000003", title: "An example study 10000003", year: 2020 },
    { pmid: "10000004", title: "An example study 10000004", year: 2019 },
  ],
};
const PERSON: ReachPersonRow = {
  cwid: "abc1001",
  name: "Example Person",
  title: "Professor of Examples",
  orgUnit: "Department of Examples",
  personType: "Full-time faculty",
  institution: "Example Institution",
  papers: 9,
  scope: 20,
  beyond: 7,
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
  subs: { gtp: 300, clinical: 900 },
  pubTotal: 1875,
  pubMatched: 1875,
  pubGroupsMatched: null,
  pubs: PUBS,
  docTotal: null,
  docTypes: null,
  docTypesMatched: null,
  docAll: null,
  docs: [],
  docsWithheld: null,
  docsAtMost: null,
  people: null,
  peopleTotal: null,
  peopleByType: null,
  byYear: null,
  byYearTotal: null,
  young: null,
  // The tab counts follow the listing's own unless a test sets them apart.
  tabDocTypes: over.docTypes ?? null,
  tabDocAll: over.docAll ?? null,
  ...over,
});

async function page(query: Record<string, string | string[]> = {}) {
  const props = { n: "27", session: { cwid: "sup0001", isSuperuser: true }, searchParams: query, basePath: BASE };
  const out = await renderDownstreamReachReport(props as unknown as AdminReportProps);
  return render(
    <>
      <div data-testid="subtitle">{out.subtitle}</div>
      <div data-testid="aside">{out.aside}</div>
      <div data-testid="about">{out.about}</div>
      <div data-testid="related">{out.related}</div>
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

/** A count that opens its papers in the side panel: a panel trigger, not a
 *  link. Opens it, checks the list it asks for and its "Open in the report"
 *  link (both the query string the count was counted under), and closes it. */
async function expectPanelCount(button: HTMLElement, query: string) {
  expect(button.tagName).toBe("BUTTON");
  expect(button.hasAttribute("data-count-panel-trigger")).toBe(true);
  expect(button.getAttribute("aria-haspopup")).toBe("dialog");
  const fetched = vi.fn(async (_url: string, _init?: RequestInit) => ({ ok: true, json: async () => ({ rows: [], total: 0, pageSize: 50 }) }));
  vi.stubGlobal("fetch", fetched);
  fireEvent.click(button);
  const panel = within(document.body).getByRole("dialog");
  expect(within(panel).getByTestId("bibliometrics-panel-link").getAttribute("href")).toBe(`${BASE}?${query}`);
  expect(within(panel).getByTestId("bibliometrics-panel-link").textContent).toBe("Open in the report");
  await vi.waitFor(() => expect(fetched).toHaveBeenCalled());
  expect(fetched.mock.calls[0][0]).toBe(`/api/edit/reports/downstream-reach/papers?${query}&page=1`);
  fireEvent.click(button);
  expect(within(document.body).queryByRole("dialog")).toBeNull();
  vi.unstubAllGlobals();
}

beforeEach(() => {
  h.footers.clear();
  h.open.mockReset();
  h.access.mockReset().mockResolvedValue(new Set());
  h.reach.mockReset().mockResolvedValue(data());
  h.pubs.mockReset().mockResolvedValue(PUBS);
  h.docs.mockReset().mockResolvedValue([]);
  h.hidden.mockReset().mockResolvedValue(new Set());
  h.baseline.mockReset().mockResolvedValue(null);
  h.portfolio.mockReset().mockResolvedValue(true);
  vi.stubEnv("DOWNSTREAM_REACH_REPORT", "on");
  for (const flag of ON) vi.stubEnv(flag, "on");
});

describe("report 27 page", () => {
  it("flag off: the body is not found, and loads nothing", async () => {
    vi.stubEnv("DOWNSTREAM_REACH_REPORT", "off");
    await expect(page()).rejects.toThrow(/NEXT_HTTP_ERROR_FALLBACK;404|NEXT_NOT_FOUND/);
    expect(h.reach).not.toHaveBeenCalled();
  });

  it("the page loads its own tab only, one page of it", async () => {
    await page({ view: "people", page: "3" });
    expect(h.reach).toHaveBeenCalledTimes(1);
    expect(h.reach.mock.calls[0][1]).toEqual({ views: ["people"], limit: 50, offset: 100, docCites: true, tabCounts: true });
  });

  it("the filter chips: one labelled chip per active filter, several values in one, each removable; the definition is in About", async () => {
    const view = await page({
      unit: "dept:N1",
      area: "area_a",
      type: "full_time_faculty",
      own: "in",
      stage: "T2",
      person: ["abc1001", "zzz9999", "yyy8888"],
    });
    const line = view.getByTestId("downstream-reach-scope-line");
    const items = [...line.querySelectorAll("li")];
    // Labelled, in the reference's order; several values of one filter in one chip.
    expect(items.map((i) => i.textContent)).toEqual([
      // A CWID is never in the value: the unresolved ones follow the names, in monospace.
      "People:Example Person; Unknown person; Unknown personzzz9999; yyy8888",
      "Person type:Full-time faculty",
      "Org unit:Department of Examples",
      "Stage:T2 · Clinical efficacy",
      "Research area:Example area",
      "Authors' own work:Included",
    ]);
    // Each is white with a remove link that clears that filter alone; none is grey.
    for (const i of items) {
      expect(i.className).toContain("bg-apollo-surface ");
      expect(i.className).not.toContain("bg-apollo-surface-2");
    }
    const removeOf = (name: string) => queryOf(within(line).getByRole("link", { name }).getAttribute("href"));
    expect(removeOf("Remove Stage: T2 · Clinical efficacy").get("stage")).toBe("any");
    expect(removeOf("Remove Stage: T2 · Clinical efficacy").get("unit")).toBe("dept:N1");
    expect(removeOf("Remove Person type: Full-time faculty").get("type")).toBe("any");
    expect(removeOf("Remove Org unit: Department of Examples").get("unit")).toBeNull();
    expect(removeOf("Remove Org unit: Department of Examples").getAll("person")).toEqual(["abc1001", "zzz9999", "yyy8888"]);
    // A row of chips at the top of the body, never in the header.
    expect(view.queryByTestId("downstream-reach-chips")).toBeNull();
    expect(within(view.getByTestId("subtitle")).queryByTestId("downstream-reach-scope-line")).toBeNull();
    expect(line.compareDocumentPosition(view.getByTestId("downstream-reach-headline")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    for (const i of items) expect(i.className).toContain("rounded-full");
    expect(line.className).toContain("flex-wrap");
    // The header's sentence is the static definition: no filter, no date.
    expect(line.textContent).not.toContain(REACH_DEFINITION);
    expect(view.getByTestId("subtitle").textContent).toBe(REACH_DEFINITION);
    const how = view.getByTestId("downstream-reach-how-counted");
    // Said once: the header has it, so About does not repeat it.
    expect(how.textContent).not.toContain(REACH_DEFINITION);
    // The Filters button counts the filters that differ from the defaults: people, unit, stage,
    // area, own work, and the years (a URL with filters has no default start year). The person
    // type is the default, so it is on the scope line and not in the count.
    expect(view.getByTestId("downstream-reach-filters-sheet-trigger").textContent).toBe("Filters (6)");
  });

  it("the Filters button and Reset agree: no number and nothing to reset at the defaults; a cited-by or group filter is one", async () => {
    const reset = (view: Awaited<ReturnType<typeof page>>) =>
      within(view.getAllByTestId("downstream-reach-rail")[0]).getByText("Reset to defaults");
    const bare = await page();
    // The scope line still names the default filters; the button does not count them.
    expect(bare.getByTestId("downstream-reach-scope-line").querySelectorAll("li").length).toBeGreaterThan(0);
    expect(bare.getByTestId("downstream-reach-filters-sheet-trigger").textContent).toBe("Filters");
    expect(reset(bare).tagName).toBe("SPAN");
    cleanup();
    for (const filter of [{ cby: "trial" }, { grp: "reviews" }] as Record<string, string>[]) {
      const view = await page(filter);
      expect(view.getByTestId("downstream-reach-filters-sheet-trigger").textContent).toBe("Filters (1)");
      // Never the bare URL (a first visit, which lands a unit administrator on their units): an explicit view.
      expect(reset(view).getAttribute("href")).toBe(`${BASE}?view=publications`);
      cleanup();
    }
    // View state alone (a sort, a search, the unfolded reviews) is not a filter.
    const sorted = await page({ sort: "year", rev: "1", q: "example" });
    expect(sorted.getByTestId("downstream-reach-filters-sheet-trigger").textContent).toBe("Filters");
    expect(reset(sorted).tagName).toBe("SPAN");
    cleanup();
    // Emptying a default is a change: every person type.
    expect((await page({ type: "any", stage: ["T0", "T1"], from: "2020", basis: "cy" })).getByTestId("downstream-reach-filters-sheet-trigger").textContent).toBe("Filters (1)");
  });

  it("a research area or unit: the baseline without them, its N and M each opening its list in the side panel", async () => {
    h.baseline.mockResolvedValue({ reach: 3100, scope: 10000 });
    const view = await page({ area: "area_a", unit: "dept:N1", basis: "cy" });
    const base = view.getByTestId("downstream-reach-baseline");
    // The baseline keeps the person type, and its label says so.
    expect(base.textContent).toBe("WCM overall, full-time faculty: 31% (3,100 of 10,000)");
    const links = reachLinks({ ...paramsOf("area=area_a&unit=dept:N1&basis=cy"), areas: [], units: [] });
    // Another selection than the page's: its lists open beside the page, which keeps its filters.
    expect(within(base).queryAllByRole("link")).toEqual([]);
    const [n, m] = within(base).getAllByRole("button");
    expect([n.getAttribute("aria-label"), m.getAttribute("aria-label")]).toEqual([
      "3,100 papers cited beyond reviews, any research area or unit",
      "10,000 papers in scope, any research area or unit",
    ]);
    // The headline's rule: the first reach group.
    await expectPanelCount(n, links.group("reach"));
    await expectPanelCount(m, links.scope());
    expect(queryOf(`?${links.group("reach")}`).get("area")).toBeNull();
    expect(queryOf(`?${links.group("reach")}`).getAll("unit")).toEqual([]);
    expectEveryNumberLinked(base);
    cleanup();
    // A baseline with nothing cited: a zero has no list to open, and is not a button.
    h.baseline.mockResolvedValue({ reach: 0, scope: 10000 });
    const none = (await page({ area: "area_a", unit: "dept:N1", basis: "cy" })).getByTestId("downstream-reach-baseline");
    expect(none.textContent).toBe("WCM overall, full-time faculty: 0% (0 of 10,000)");
    expect(within(none).getAllByRole("button")).toHaveLength(1);
    expectEveryNumberLinked(none);
    // The baseline is WCM for every viewer: there is no "your units" baseline.
    expect(base.textContent).not.toContain("your units");
  });

  it("a citation window: the rail's pick, the scope line, the left-out papers and each year's counts opening in the side panel", async () => {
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
    expect(view.getByTestId("downstream-reach-scope-line").textContent).toContain("Cited within:3 years of publication");
    const young = view.getByTestId("downstream-reach-young");
    expect(young.textContent).toBe("12 papers published after 2023 are not counted: too young for the 3-year window.");
    const p = paramsOf("win=3&basis=cy");
    await expectPanelCount(within(young).getByRole("button"), reachLinks({ ...p, window: null, from: 2024 }).scope());
    const strip = view.getByTestId("downstream-reach-strip");
    // Collapsed by default; each year its first group's share, and its reviews-only count.
    expect(strip.tagName).toBe("DETAILS");
    expect((strip as HTMLDetailsElement).open).toBe(false);
    expect(strip.textContent).toBe("By publication year202245% (90 of 200) · 10 cited by reviews only202325% (25 of 100)");
    const yl = reachLinks({ ...p, from: 2022, to: 2022 });
    expect(within(strip).queryAllByRole("link")).toEqual([]);
    const counts = within(strip).getAllByRole("button");
    // 2022: cited beyond reviews, in scope, reviews only; 2023: the first two (no reviews-only papers).
    expect(counts).toHaveLength(5);
    expect(counts.map((b) => b.getAttribute("aria-label")).slice(0, 3)).toEqual([
      "90 papers from 2022 cited beyond reviews",
      "200 papers from 2022 in scope",
      "10 papers from 2022 cited by reviews only",
    ]);
    await expectPanelCount(counts[0], yl.group("reach"));
    await expectPanelCount(counts[1], yl.scope());
    await expectPanelCount(counts[2], yl.group("reviews"));
    expectEveryNumberLinked(view.getByTestId("downstream-reach-headline"));
    // Every year of the selection is shown: no note.
    expect(view.queryByTestId("downstream-reach-strip-note")).toBeNull();
    // The window rides every link.
    expect(queryOf(view.getByTestId("downstream-reach-rate").getAttribute("href")).get("win")).toBe("3");
  });

  it("related: reports 24, 25 and 26 beside All reports, each only when the viewer may open it, carrying who, units and years", async () => {
    vi.stubEnv("PATENT_CITATIONS_REPORT", "on");
    const view = await page({ unit: "dept:N1", person: "abc1001", pos: "first", from: "2021", to: "2023", basis: "cy", stage: "T2" });
    const related = view.getByTestId("downstream-reach-related");
    expect(related.textContent).toBe("· Related: Guideline and policy citations, Patent citations, Translational portfolio");
    const [policy, patents, portfolio] = within(related).getAllByRole("link").map((a) => a.getAttribute("href")!);
    expect(policy.split("?")[0]).toBe("/edit/reports/policy-citations");
    expect(patents.split("?")[0]).toBe("/edit/reports/patent-citations");
    expect(portfolio.split("?")[0]).toBe("/edit/reports/translational-portfolio");
    for (const q of [queryOf(policy), queryOf(patents)]) {
      expect([q.getAll("type"), q.getAll("unit"), q.getAll("person"), q.getAll("pos"), q.get("from"), q.get("to"), q.get("basis")]).toEqual([
        ["full_time_faculty"], ["dept:N1"], ["abc1001"], ["first"], "2021", "2023", "cy",
      ]);
      // This report's own filters stay here: the sister keeps its defaults for the rest.
      expect(q.get("stage")).toBeNull();
    }
    // Report 26 is never one person's: who is the person type and the unit.
    const q = queryOf(portfolio);
    expect([q.getAll("type"), q.getAll("unit"), q.get("from"), q.get("to"), q.get("person"), q.get("cwid")]).toEqual([
      ["full_time_faculty"], ["dept:N1"], "2021", "2023", null, null,
    ]);
    cleanup();
    // Report 25's flag off, and report 26 not the viewer's to open: report 24 alone.
    vi.stubEnv("PATENT_CITATIONS_REPORT", "off");
    h.portfolio.mockResolvedValue(false);
    const one = await page();
    expect(one.getByTestId("downstream-reach-related").textContent).toBe("· Related: Guideline and policy citations");
    expect(one.getByTestId("downstream-reach-defaults-note").textContent).toContain("lower than Guideline and policy citations for the same unit: that report starts from");
  });

  it("the defaults note: why this report counts fewer than reports 24 and 25 for the same unit, the two named as links", async () => {
    vi.stubEnv("PATENT_CITATIONS_REPORT", "on");
    // The note's words are the parser's defaults.
    expect([[...DEFAULT_STAGES], [...DEFAULT_REACH_TYPES]]).toEqual([["T0", "T1"], ["full_time_faculty"]]);
    const view = await page({ unit: "dept:N1", basis: "cy" });
    // In the About drawer (`ReportRender.about`), not the header's sentence.
    expect(within(view.getByTestId("subtitle")).queryByTestId("downstream-reach-defaults-note")).toBeNull();
    const note = within(view.getByTestId("about")).getByTestId("downstream-reach-defaults-note");
    expect(note.textContent).toBe(
      "This report starts from T0 and T1 papers, and its People tab counts a person’s papers only where they are first or senior author. So its counts are lower than Guideline and policy citations and Patent citations for the same unit: those start from every stage and any author position.",
    );
    // The person type is no part of the difference: reports 24 and 25 open on
    // full-time faculty too, and the links carry this page's.
    expect(note.textContent).not.toMatch(/everyone|full-time faculty/);
    expect(note.textContent).not.toMatch(/—/);
    const related = within(view.getByTestId("related")).getAllByRole("link");
    expect(within(note).getAllByRole("link").map((a) => [a.textContent, a.getAttribute("href")])).toEqual(
      related.slice(0, 2).map((a) => [a.textContent, a.getAttribute("href")]),
    );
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
      "of 4,210 papers were cited by guidelines and policy, registered trials, patents or clinical studies",
    );
    const scope = view.getByTestId("downstream-reach-scope-total");
    expect(scope.getAttribute("href")).toBe(`${BASE}?${links.scope()}`);
    expect(queryOf(scope.getAttribute("href")).get("show")).toBe("all");
    // The split line (Paul, 2026-11-30): the group's count, then its two parts, each a link to its list.
    const split = view.getByTestId("downstream-reach-split");
    expect(split.textContent).toBe("1,200 papers cited beyond reviews: 300 by guidelines and policy, registered trials or patents · 900 by clinical studies only");
    expect(within(split).getByTestId("downstream-reach-reach-count").getAttribute("href")).toBe(`${BASE}?${links.group("reach")}`);
    expect(view.getByTestId("downstream-reach-split-gtp").getAttribute("href")).toBe(`${BASE}?${links.subgroup("gtp")}`);
    expect(view.getByTestId("downstream-reach-split-clinical").getAttribute("href")).toBe(`${BASE}?${links.subgroup("clinical")}`);
    expect(view.getByTestId("downstream-reach-split-gtp").getAttribute("aria-label")).toBe("300 papers cited by guidelines and policy, registered trials or patents");
    expectEveryNumberLinked(split);
    // The line under it no longer repeats the group's count.
    expect(view.getByTestId("downstream-reach-rate-sub").textContent).toBe("675 more cited by reviews only");
    expect(view.getByTestId("downstream-reach-reviews-count").getAttribute("href")).toBe(`${BASE}?${links.group("reviews")}`);
    // The five type figures and their caption are gone.
    expect(headline.textContent).not.toContain("A paper can count under more than one type");
    expect(view.queryByTestId("downstream-reach-tile-clinical")).toBeNull();
    expect(view.queryByTestId("downstream-reach-baseline")).toBeNull();
    expect(h.baseline).toHaveBeenCalledTimes(1);
    expectEveryNumberLinked(headline);
    expect(rate.getAttribute("aria-label")).toBe("29%: 1,200 papers cited beyond reviews");
  });

  it("the headline names the ticked types, and has no rate when only systematic reviews are ticked", async () => {
    const some = await page({ ctype: ["clinical", "patent"], basis: "cy" });
    expect(some.getByTestId("downstream-reach-rate-text").textContent).toBe("of 4,210 papers were cited by patents or clinical studies");
    // Reviews not ticked: no reviews-only count, and no reviews legend item.
    // The split names only the ticked types; 0 and 1 read naturally.
    expect(some.getByTestId("downstream-reach-split").textContent).toBe("1,200 papers cited beyond reviews: 300 by patents · 900 by clinical studies only");
    expect(some.getByTestId("downstream-reach-rate-sub").textContent).toBe("");
    expect(some.queryByTestId("downstream-reach-legend-reviews")).toBeNull();
    cleanup();
    h.reach.mockResolvedValue(data({ groups: { reach: 1, reviews: 675, none: 3534 }, subs: { gtp: 0, clinical: 1 } }));
    const tiny = await page({ basis: "cy" });
    expect(tiny.getByTestId("downstream-reach-split").textContent).toBe("1 paper cited beyond reviews: 0 by guidelines and policy, registered trials or patents · 1 by clinical studies only");
    cleanup();
    h.reach.mockResolvedValue(data());
    // No split without clinical studies, or with clinical studies alone: the count stays on the line under the rate.
    const noClinical = await page({ ctype: ["trial", "patent"], basis: "cy" });
    expect(noClinical.queryByTestId("downstream-reach-split")).toBeNull();
    expect(noClinical.getByTestId("downstream-reach-rate-sub").textContent).toBe("1,200 papers cited beyond reviews");
    cleanup();
    const reviews = await page({ ctype: ["review"], basis: "cy" });
    expect(reviews.getByTestId("downstream-reach-rate").textContent).toBe("–");
    expect(reviews.getByTestId("downstream-reach-rate").tagName).not.toBe("A");
    expect(reviews.getByTestId("downstream-reach-rate-text").textContent).toBe(
      "Check a citing type other than systematic reviews to see a rate",
    );
    expect(reviews.getByTestId("downstream-reach-rate-sub").textContent).toBe("675 cited by reviews only");
  });

  it("a split-line part (sub): the scope line names it with a remove link, the list says what it shows, the header counts the part", async () => {
    h.reach.mockResolvedValue(data({ pubMatched: 2 }));
    const view = await page({ grp: "reach", sub: "gtp", basis: "cy" });
    const p = paramsOf("grp=reach&sub=gtp&basis=cy");
    expect(p.sub).toBe("gtp");
    const items = [...view.getByTestId("downstream-reach-scope-line").querySelectorAll("li")];
    expect(items.map((i) => i.textContent)).toContain("Showing:Papers cited by guidelines and policy, registered trials or patents");
    const item = items.find((i) => i.textContent!.startsWith("Showing:"))!;
    const remove = within(item as HTMLElement).getByRole("link", { name: "Remove Showing: Papers cited by guidelines and policy, registered trials or patents" });
    // Removing it keeps the whole reach group.
    expect(queryOf(remove.getAttribute("href")).get("sub")).toBeNull();
    expect(queryOf(remove.getAttribute("href")).get("grp")).toBe("reach");
    expect(view.getByTestId("downstream-reach-showing").textContent).toBe("Showing papers cited by guidelines and policy, registered trials or patents · Clear");
    expect(queryOf(within(view.getByTestId("downstream-reach-showing")).getByRole("link").getAttribute("href")).get("sub")).toBeNull();
    // The group header names the part and counts it: the split line's number.
    const header = view.getByTestId("downstream-reach-group-reach");
    expect(header.textContent).toBe("Cited by guidelines and policy, registered trials or patents300 papers");
    expect(within(header).getByRole("link").getAttribute("href")).toBe(`${BASE}?${reachLinks(p).subgroup("gtp")}`);
    expect(view.getByTestId("downstream-reach-split-gtp").getAttribute("aria-current")).toBe("true");
    // The reach legend item is not the list shown: it widens to the whole group.
    const legendReach = view.getByTestId("downstream-reach-legend-reach");
    expect(legendReach.getAttribute("aria-current")).toBeNull();
    expect(legendReach.getAttribute("href")).toBe(`${BASE}?${reachLinks(p).group("reach")}`);
    expect(queryOf(legendReach.getAttribute("href")).get("sub")).toBeNull();
    expect(legendReach.getAttribute("aria-label")!.startsWith("Show the ")).toBe(true);
    // The rail keeps it across a filter change.
    const form = view.getAllByTestId("downstream-reach-filters")[0];
    expect(form.querySelector<HTMLInputElement>('input[type="hidden"][name="sub"]')?.value).toBe("gtp");
  });

  it("the reach bar: the three groups of the papers in scope; its legend items are toggles to each group", async () => {
    const view = await page();
    const links = reachLinks(paramsOf(""));
    const bar = view.getByTestId("downstream-reach-bar");
    expect(bar.getAttribute("role")).toBe("img");
    expect(bar.getAttribute("aria-label")).toBe(
      "Cited beyond reviews: 1,200, Cited by reviews only: 675, Not cited downstream: 2,335",
    );
    const widths = [...bar.querySelectorAll("span")].map((x) => Number.parseFloat((x as HTMLElement).style.width));
    expect(widths).toHaveLength(2);
    expect(widths[0]).toBeCloseTo((1200 / 4210) * 100, 2);
    expect(widths[1]).toBeCloseTo((675 / 4210) * 100, 2);
    const legend = view.getByTestId("downstream-reach-legend");
    expect(legend.getAttribute("role")).toBe("group");
    for (const [g, text] of [
      ["reach", "Cited beyond reviews 1,200"],
      ["reviews", "Cited by reviews only 675"],
      ["none", "Not cited downstream 2,335"],
    ] as const) {
      const item = view.getByTestId(`downstream-reach-legend-${g}`);
      expect(item.textContent).toBe(text);
      expect(item.getAttribute("href")).toBe(`${BASE}?${links.group(g)}`);
      expect(item.getAttribute("aria-current")).toBeNull();
      // The count reads as the link it is, like the headline's numbers.
      expect(item.querySelector("b")!.className).toContain("text-apollo-slate");
      expect(item.querySelector("b")!.className).toContain("group-hover/legend:underline");
      expect(item.className).toContain("group/legend");
    }
    expect(view.getByTestId("downstream-reach-reach-count").className).toContain("text-apollo-slate");
    expectEveryNumberLinked(legend);
    cleanup();
    // A chosen order stays through a legend item, a cited-by filter and Clear.
    const sorted = await page({ sort: "year", basis: "cy" });
    expect(queryOf(sorted.getByTestId("downstream-reach-legend-reviews").getAttribute("href")).get("sort")).toBe("year");
    expect(queryOf(sorted.getByTestId("downstream-reach-cited-by-trial").getAttribute("href")).get("sort")).toBe("year");
    cleanup();
    for (const filter of [{ cby: "trial" }, { grp: "reviews" }] as Record<string, string>[]) {
      const kept = await page({ ...filter, sort: "year", basis: "cy" });
      const clear = queryOf(within(kept.getByTestId("downstream-reach-showing")).getByRole("link").getAttribute("href"));
      expect([clear.get("cby"), clear.get("grp"), clear.get("sort")]).toEqual([null, null, "year"]);
      cleanup();
    }
    // Active: pressed, its link clears it, and the toolbar names it.
    const on = await page({ grp: "reviews", basis: "cy" });
    const item = on.getByTestId("downstream-reach-legend-reviews");
    expect(item.getAttribute("aria-current")).toBe("true");
    expect(queryOf(item.getAttribute("href")).get("grp")).toBeNull();
    expect(on.getByTestId("downstream-reach-legend-none").getAttribute("aria-current")).toBeNull();
    const showing = on.getByTestId("downstream-reach-showing");
    expect(showing.textContent).toBe("Showing papers cited by reviews only · Clear");
    expect(within(showing).getByRole("link").getAttribute("href")).toBe(item.getAttribute("href"));
  });

  it("the cited-by filters: one per ticked type in the type order, each the papers it cited, a toggle that sorts by it", async () => {
    const view = await page();
    const links = reachLinks(paramsOf(""));
    const row = view.getByTestId("downstream-reach-cited-by");
    expect(row.getAttribute("role")).toBe("group");
    const buttons = within(row).getAllByRole("link");
    // Patents above clinical studies (Paul, 2026-11-30).
    expect(buttons.map((b) => b.textContent)).toEqual([
      "guidelines and policy640",
      "registered trials210",
      "patents95",
      "clinical studies1,300",
      "systematic reviews2,222",
    ]);
    for (const [t, b] of (["policy", "trial", "patent", "clinical", "review"] as const).map((t, i) => [t, buttons[i]] as const)) {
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
    expect(on.getByTestId("downstream-reach-showing").textContent).toBe("Showing papers cited by registered trials · Clear");
    // A flat list: no group headers.
    expect(on.queryByTestId("downstream-reach-group-reach")).toBeNull();
    // The rail keeps the filter across a filter change.
    const form = on.getAllByTestId("downstream-reach-filters")[0];
    expect(form.querySelector<HTMLInputElement>('input[type="hidden"][name="cby"]')?.value).toBe("trial");
    cleanup();
    const one = await page({ ctype: "clinical", basis: "cy" });
    expect(within(one.getByTestId("downstream-reach-cited-by")).getAllByRole("link").map((b) => b.textContent)).toEqual(["clinical studies1,300"]);
  });

  it("the tabs: every tab carries its count whatever view is open, and each is a link to that view", async () => {
    // The reviews-only group folded: the list pages through the first group alone.
    h.reach.mockResolvedValue(data({ pubMatched: 1200, tabDocAll: 5119, peopleTotal: 75 }));
    const view = await page();
    const tab = (v: string) => view.getByTestId(`downstream-reach-view-${v}`);
    // The open tab counts every cited paper, the list its link opens (the reviews-only
    // group unfolded); the pager counts the list on the page.
    expect(tab("publications").textContent).toBe("1,875Publications");
    expect(view.getByTestId("downstream-reach-pager").textContent).toContain("of 1,200");
    expect(tab("publications").getAttribute("aria-selected")).toBe("true");
    expect(tab("publications").getAttribute("href")).toBe(`${BASE}?${reachLinks(paramsOf("")).view("publications")}`);
    expect(queryOf(tab("publications").getAttribute("href")).get("rev")).toBe("1");
    // The other tabs are counted too, though their lists are not loaded.
    expect(tab("documents").textContent).toBe("5,119Citing documents");
    expect(tab("people").textContent).toBe("75People");
    expect(queryOf(tab("documents").getAttribute("href")).get("view")).toBe("documents");
  });

  it("the Publications tab counts the same list on every tab: every cited paper, or the cited-by filter's, never the page's own list", async () => {
    for (const [query, count] of [
      [{}, 1875],
      [{ rev: "1" }, 1875],
      [{ grp: "reviews" }, 1875],
      [{ cby: "trial", sort: "trial" }, 210],
      [{ show: "all" }, 1875],
      [{ q: "example" }, 1875],
    ] as const) {
      const label = JSON.stringify(query);
      const tabs: (string | null)[][] = [];
      for (const v of ["publications", "documents", "people"]) {
        // The page's own list is some other length: the pager's count, not the tab's.
        h.reach.mockResolvedValue(data({ pubMatched: 7 }));
        const view = await page({ ...query, view: v, basis: "cy" });
        const tab = view.getByTestId("downstream-reach-view-publications");
        expect(tab.textContent, `${label} on ${v}`).toBe(`${count.toLocaleString()}Publications`);
        if (v === "publications") expect(view.getByTestId("downstream-reach-pager").textContent, label).toContain("of 7");
        tabs.push([tab.textContent, tab.getAttribute("href")]);
        cleanup();
      }
      // One number and one link, whatever tab is open: the link drops the
      // search, the group filter and show=all, and keeps the cited-by filter.
      expect(new Set(tabs.map(([text]) => text)).size, label).toBe(1);
      const q = queryOf(tabs[0][1]);
      expect([q.get("q"), q.get("grp"), q.get("show"), q.get("cby")], label).toEqual([null, null, null, "cby" in query ? "trial" : null]);
      expect(q.get("rev"), label).toBe("cby" in query ? null : "1");
      for (const [, link] of tabs) expect(queryOf(link).toString(), label).toBe(q.toString());
    }
  });

  it("switching tabs keeps the cited-by filter and drops the search; each tab counts the list its link opens", async () => {
    const view = await page({ cby: "trial", sort: "trial", q: "example", basis: "cy" });
    for (const v of ["documents", "people"]) {
      const q = queryOf(view.getByTestId(`downstream-reach-view-${v}`).getAttribute("href"));
      expect([q.get("view"), q.get("cby"), q.get("q")], v).toEqual([v, "trial", null]);
    }
    // The open tab keeps it too.
    expect(queryOf(view.getByTestId("downstream-reach-view-publications").getAttribute("href")).get("cby")).toBe("trial");
    cleanup();
    // From Citing documents: Publications counts the papers that type cites, its own tab that type's documents.
    h.reach.mockResolvedValue(data({ pubs: [], docTotal: 2, docAll: 74, docTypes: { policy: 7, trial: 2, clinical: 40, patent: 0, review: 25 }, docs: [] }));
    const docs = await page({ view: "documents", cby: "trial", basis: "cy" });
    const pubsTab = docs.getByTestId("downstream-reach-view-publications");
    expect(pubsTab.textContent).toBe("210Publications");
    expect([queryOf(pubsTab.getAttribute("href")).get("cby"), queryOf(pubsTab.getAttribute("href")).get("view")]).toEqual(["trial", null]);
    const docsTab = docs.getByTestId("downstream-reach-view-documents");
    expect(docsTab.textContent).toBe("2Citing documents");
    expect(queryOf(docsTab.getAttribute("href")).get("cby")).toBe("trial");
    expect(queryOf(docs.getByTestId("downstream-reach-view-people").getAttribute("href")).get("cby")).toBe("trial");
    cleanup();
    // No filter: Publications counts every cited paper, and its link unfolds the reviews-only group.
    h.reach.mockResolvedValue(data({ pubs: [], docTotal: 49, docAll: 74, docTypes: { policy: 7, trial: 2, clinical: 40, patent: 0, review: 25 }, docs: [] }));
    const plain = await page({ view: "documents", basis: "cy" });
    expect(plain.getByTestId("downstream-reach-view-publications").textContent).toBe("1,875Publications");
    expect(queryOf(plain.getByTestId("downstream-reach-view-publications").getAttribute("href")).get("rev")).toBe("1");
  });

  it("the cited-by row says what its pills count on each tab", async () => {
    expect((await page()).getByTestId("downstream-reach-cited-by-label").textContent).toBe("Papers cited by");
    cleanup();
    h.reach.mockResolvedValue(data({ pubs: [], docTotal: 49, docAll: 74, docTypes: { policy: 7, trial: 2, clinical: 40, patent: 0, review: 25 }, docs: [] }));
    expect((await page({ view: "documents" })).getByTestId("downstream-reach-cited-by-label").textContent).toBe("Citing documents");
    cleanup();
    h.reach.mockResolvedValue(data({ pubs: [], people: [PERSON], peopleTotal: 1, peopleByType: { policy: 1, trial: 0, clinical: 1, patent: 1, review: 1 } }));
    const people = await page({ view: "people" });
    expect(people.getByTestId("downstream-reach-cited-by-label").textContent).toBe("People with papers cited by");
    // The pills themselves are unchanged.
    expect(people.getByTestId("downstream-reach-cited-by-patent").textContent).toBe("patents1");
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
    // The PMID links to PubMed, with the copy button (Paul, 2026-11-30), as on report 24.
    const pmid = first.getByRole("link", { name: "PMID 10000001" });
    expect(pmid.getAttribute("href")).toBe("https://pubmed.ncbi.nlm.nih.gov/10000001/");
    expect(first.getByRole("button", { name: "Copy PMID" })).toBeTruthy();
  });

  it("a Publications row names the paper's research areas on the meta line after the stage: two, then +N naming the rest; none, nothing", async () => {
    const areas = [
      { id: "area_a", label: "Example area" },
      { id: "area_b", label: "Second area" },
      { id: "area_c", label: "Third area" },
      { id: "area_d", label: "Fourth area" },
    ];
    h.pubs.mockResolvedValue([pub("10000001", { clinical: 1, areas }), pub("10000002", { clinical: 1, areas: [] }), pub("10000003", { stage: "none", clinical: 1, areas: areas.slice(0, 2) })]);
    const view = await page({ unit: "dept:N1", stage: "T0", cby: "clinical", q: "example", page: "2" });
    const [many, none, two] = view.getAllByTestId("downstream-reach-pub-row");
    const line = within(many).getByTestId("paper-areas");
    // Plain text links in score order, not chips; the rest behind "+2".
    expect(line.textContent).toBe("Example area · Second area +2");
    const more = within(line).getByTestId("paper-areas-more");
    // "+2" is a button that shows the rest in place, each a link like the first two.
    expect(more.tagName).toBe("BUTTON");
    expect(more.getAttribute("aria-label")).toBe("2 more research areas");
    expect(more.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(more);
    expect(line.textContent).toBe("Example area · Second area · Third area · Fourth area less");
    expect(line.querySelectorAll("a")).toHaveLength(4);
    expect(more.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(more);
    // On the existing meta line, after the stage tag and before the authors and the PMID: no line of its own.
    const meta = line.parentElement!;
    expect(meta.contains(within(many).getByTestId("pub-row-stage"))).toBe(true);
    expect(meta.textContent).toBe("Journal of Examples · 2021 · T0Basic research · Example area · Second area +2 · Person E (first) · PMID 10000001");
    // Each name opens the same list narrowed to that one area: the other filters kept, page 1.
    const links = reachLinks(paramsOf("unit=dept%3AN1&stage=T0&cby=clinical&q=example&page=2"));
    const anchors = [...line.querySelectorAll("a")];
    expect(anchors.map((a) => a.getAttribute("href"))).toEqual([`${BASE}?${links.area("area_a")}`, `${BASE}?${links.area("area_b")}`]);
    expect(queryOf(anchors[1].getAttribute("href")).getAll("area")).toEqual(["area_b"]);
    expect(queryOf(anchors[1].getAttribute("href")).get("unit")).toBe("dept:N1");
    expect(queryOf(anchors[1].getAttribute("href")).get("cby")).toBe("clinical");
    expect(queryOf(anchors[1].getAttribute("href")).get("page")).toBeNull();
    expect(anchors[1].getAttribute("aria-label")).toBe("Second area. Show only this area.");
    // No area: nothing, and no stray separator.
    expect(within(none).queryByTestId("paper-areas")).toBeNull();
    expect(within(none).getByTestId("pub-row-stage").parentElement!.textContent).toBe("Journal of Examples · 2021 · T0Basic research · Person E (first) · PMID 10000002");
    // Two areas and no stage: both, no "+N", no leading separator.
    expect(within(two).getByTestId("paper-areas").textContent).toBe("Example area · Second area");
    expect(within(two).queryByTestId("paper-areas-more")).toBeNull();
    expect(within(two).getByTestId("paper-areas").parentElement!.textContent).toBe("Journal of Examples · 2021 · Example area · Second area · Person E (first) · PMID 10000003");
  });

  it("research areas ticked in the rail come first on a row, then the rest by score; a link replaces the ticked areas", async () => {
    const areas = [
      { id: "area_a", label: "Example area" },
      { id: "area_b", label: "Second area" },
      { id: "area_c", label: "Third area" },
      { id: "area_d", label: "Fourth area" },
    ];
    h.pubs.mockResolvedValue([pub("10000001", { clinical: 1, areas })]);
    const view = await page({ area: ["area_d", "area_c"] });
    const line = within(view.getByTestId("downstream-reach-pub-row")).getByTestId("paper-areas");
    // The ticked ones in score order (Third before Fourth), then the others.
    expect(line.textContent).toBe("Third area · Fourth area +2");
    fireEvent.click(within(line).getByTestId("paper-areas-more"));
    expect(line.textContent).toBe("Third area · Fourth area · Example area · Second area less");
    fireEvent.click(within(line).getByTestId("paper-areas-more"));
    expect([...line.querySelectorAll("a")].map((a) => queryOf(a.getAttribute("href")).getAll("area"))).toEqual([["area_c"], ["area_d"]]);
    cleanup();
    // One ticked, low in the score order: it leads.
    const one = await page({ area: "area_c" });
    expect(within(one.getByTestId("downstream-reach-pub-row")).getByTestId("paper-areas").textContent).toBe("Third area · Example area +2");
  });

  it("no research areas on Citing documents or People rows", async () => {
    h.reach.mockResolvedValue(data({ pubs: [], docTotal: 1, docAll: 1, docTypes: { policy: 1, trial: 0, clinical: 0, patent: 0, review: 0 }, docs: [DOC] }));
    h.docs.mockResolvedValue([DOC]);
    h.pubs.mockResolvedValue([]);
    const docs = await page({ view: "documents" });
    expect(docs.getAllByTestId("downstream-reach-doc-row")).toHaveLength(1);
    expect(docs.queryByTestId("paper-areas")).toBeNull();
    cleanup();
    h.reach.mockResolvedValue(data({ pubs: [], people: [PERSON], peopleTotal: 1, peopleByType: { clinical: 1, trial: 0, policy: 1, review: 1, patent: 1 } }));
    const people = await page({ view: "people" });
    expect(people.getAllByTestId("downstream-reach-person-row")).toHaveLength(1);
    expect(people.queryByTestId("paper-areas")).toBeNull();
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
    const chipButtons = (row: HTMLElement) => [...chips(row).querySelectorAll("button:not([data-testid='downstream-reach-show-all-docs'])")];
    expect(chipButtons(one).map((b) => b.textContent)).toEqual([
      "3 guidelines and policy",
      "2 registered trials",
      "1 patent",
      "12 clinical studies",
      "2 systematic reviews",
    ]);
    // A zero has no chip.
    expect(chipButtons(two).map((b) => b.textContent)).toEqual([
      "140 guidelines and policy",
      "60 registered trials",
      "7 clinical studies",
      "120 systematic reviews",
    ]);
    for (const b of chips(one).querySelectorAll("button")) {
      expect(b.getAttribute("aria-expanded")).toBe("false");
      expectEveryNumberLinked(b as HTMLElement);
    }
    cleanup();
    const ticked = await page({ ctype: ["clinical", "trial"], basis: "cy" });
    expect(chipButtons(ticked.getAllByTestId("downstream-reach-pub-row")[0]).map((b) => b.textContent)).toEqual(["2 registered trials", "12 clinical studies"]);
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
    expect(within(list).getByRole("link", { name: "2 registered trials" }).getAttribute("href")).toBe(`${BASE}?${links.paperDocs("10000001", "trial")}`);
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
    // "All N citing documents ›", the chip row's last item: every type, grouped in the chips' order, and the drill-down for the paper.
    const all = row.getByTestId("downstream-reach-show-all-docs");
    expect(all.textContent).toBe("All 20 citing documents ›");
    // The chevron is aria-hidden: not part of the button's name.
    expect(row.getByRole("button", { name: "All 20 citing documents" })).toBe(all);
    expect(all.parentElement).toBe(row.getByTestId("downstream-reach-chips-row"));
    expect(all.parentElement!.lastElementChild).toBe(all);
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

  it("the citing-document line: the top document, its full title wrapping to two lines; All N on the chip row", async () => {
    const trial = { type: "trial" as const, kind: "Registered trial", id: "NCT01234567", facts: "Phase 2 · Completed", year: 2023, title: "A long <i>trial</i> title", url: "https://clinicaltrials.gov/study/NCT01234567" };
    const clinical = { type: "clinical" as const, kind: "Clinical study", id: "Journal of Examples", facts: null, year: 2022, title: "A clinical study", url: "https://pubmed.ncbi.nlm.nih.gov/10000009/" };
    h.pubs.mockResolvedValue([
      pub("10000001", { clinical: 2, trial: 1, notable: trial }),
      pub("10000002", { patent: 1, notable: { type: "patent", kind: "Patent", id: "US 9,000,001 B2", facts: null, year: 2020, title: "A method", url: "https://patents.google.com/patent/US9000001B2" } }),
      // Cited by clinical studies and reviews only: no line (Paul, 2026-11-30); the chips open the lists.
      pub("10000003", { clinical: 3, review: 2, notable: clinical }),
    ]);
    const view = await page({ basis: "cy" });
    const [one, two] = view.getAllByTestId("downstream-reach-notable");
    expect(one.textContent).toBe("Registered trialNCT01234567 · Phase 2 · Completed · A long trial title");
    expect(one.className).toContain("line-clamp-2");
    const title = within(one).getByRole("link", { name: "A long trial title" });
    expect([title.getAttribute("href"), title.getAttribute("title"), title.getAttribute("target")]).toEqual([trial.url, "A long trial title", "_blank"]);
    // "All N citing documents ›" ends the chip row, not the line.
    const rows = view.getAllByTestId("downstream-reach-pub-row");
    const all = within(rows[0]).getByTestId("downstream-reach-show-all-docs");
    expect(all.textContent).toBe("All 3 citing documents ›");
    expect(all.parentElement).toBe(within(rows[0]).getByTestId("downstream-reach-chips-row"));
    expect(one.contains(all)).toBe(false);
    expect(rows[0].textContent).not.toContain("Show all");
    // A patent shows its year; with one chip, All N adds nothing.
    expect(two.textContent).toBe("PatentUS 9,000,001 B2 · 2020 · A method");
    expect(within(rows[1]).queryByTestId("downstream-reach-show-all-docs")).toBeNull();
    // Clinical studies and reviews only: two chips and All 5, no highlighted line.
    expect(within(rows[2]).queryByTestId("downstream-reach-notable")).toBeNull();
    expect(within(rows[2]).getByTestId("downstream-reach-show-all-docs").textContent).toBe("All 5 citing documents ›");
    expect(view.getAllByTestId("downstream-reach-notable")).toHaveLength(2);
  });

  it("while a chip's list or the All list is open, the citing-document line hides: it would repeat the list's first entry", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ groups: [] }) })));
    const trial = { type: "trial" as const, kind: "Registered trial", id: "NCT01234567", facts: null, year: 2023, title: "A trial", url: "https://clinicaltrials.gov/study/NCT01234567" };
    h.pubs.mockResolvedValue([pub("10000001", { clinical: 2, trial: 1, notable: trial })]);
    const view = await page({ basis: "cy" });
    const row = within(view.getByTestId("downstream-reach-pub-row"));
    expect(row.getByTestId("downstream-reach-notable")).toBeTruthy();
    fireEvent.click(row.getByTestId("downstream-reach-chip-trial"));
    expect(row.queryByTestId("downstream-reach-notable")).toBeNull();
    fireEvent.click(row.getByTestId("downstream-reach-chip-trial"));
    expect(row.getByTestId("downstream-reach-notable")).toBeTruthy();
    fireEvent.click(row.getByTestId("downstream-reach-show-all-docs"));
    expect(row.queryByTestId("downstream-reach-notable")).toBeNull();
    expect(row.getByTestId("downstream-reach-show-all-docs").getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(row.getByTestId("downstream-reach-show-all-docs"));
    expect(row.getByTestId("downstream-reach-notable")).toBeTruthy();
    vi.unstubAllGlobals();
  });

  it("under a search a group header counts the group's matches, linked to the search narrowed to the group", async () => {
    h.reach.mockResolvedValue(data({ pubMatched: 2, pubGroupsMatched: { reach: 2, reviews: 0 } }));
    const view = await page({ q: "example", basis: "cy" });
    const head = view.getByTestId("downstream-reach-group-reach");
    expect(head.textContent).toBe("Cited beyond reviews2 matching papers");
    expect(head.textContent).not.toContain("1,200");
    const link = within(head).getByRole("link");
    expect(link.getAttribute("href")).toBe(`${BASE}?${reachQueryString(paramsOf("q=example&basis=cy"), { grp: "reach" })}`);
    expect([queryOf(link.getAttribute("href")).get("q"), queryOf(link.getAttribute("href")).get("grp")]).toEqual(["example", "reach"]);
    expect(link.getAttribute("aria-label")).toBe("2 papers matching the search, cited beyond reviews");
    expectEveryNumberLinked(head);
  });

  it("groups: a header per group with its count; the reviews-only group folds into one bar at the end of the list", async () => {
    // The last page of the first group.
    h.reach.mockResolvedValue(data({ pubMatched: 2 }));
    const view = await page({ basis: "cy" });
    const links = reachLinks(paramsOf("basis=cy"));
    const head = view.getByTestId("downstream-reach-group-reach");
    expect(head.textContent).toBe("Cited beyond reviews1,200 papers");
    expect(within(head).getByRole("link").getAttribute("href")).toBe(`${BASE}?${links.group("reach")}`);
    const fold = view.getByTestId("downstream-reach-reviews-fold");
    // 675 of the 1,875 cited, rounded.
    expect(fold.textContent).toBe("675 papers cited by reviews only · 36% of the 1,875Show");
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
    expect(reviews.textContent).toBe("Cited by reviews only675 papers · Hide");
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
      "Every paper in scope: those cited downstream first, in the order chosen, then those not cited, newest first.",
    );
    expect(within(note).getByRole("link").textContent).toBe("Hide papers not cited downstream");
    expect(queryOf(within(note).getByRole("link").getAttribute("href")).get("show")).toBeNull();
    expect(view.getByTestId("downstream-reach-pager").textContent).toContain("1–50 of 4,210");
    expect(view.getByTestId("downstream-reach-scope-line").textContent).toContain("Listing:Every paper in scope, cited or not");
  });

  it("the Citing documents view (spec G1): rows grouped by type in the type order, each header's count its list", async () => {
    const trial: ReachDocRow = { ...DOC, docId: 3, level: "trial", unit: "nct90000001", type: "trial", year: 2023, kind: "Registered trial", source: "NCT90000001", facts: "Phase 2 · Completed", title: "Example registered study", url: "https://clinicaltrials.gov/study/NCT90000001", papers: 1, cites: [{ pmid: "10000002", title: "An example study 10000002", year: 2021 }] };
    const docTypes = { policy: 7, trial: 2, clinical: 40, patent: 0, review: 25 };
    h.reach.mockResolvedValue(data({ pubs: [], docTotal: 49, docAll: 74, docTypes, docs: [DOC, trial] }));
    h.pubs.mockResolvedValue([]);
    h.docs.mockResolvedValue([DOC, trial]);
    const view = await page({ view: "documents", basis: "cy" });
    const p = paramsOf("view=documents&basis=cy");
    const links = reachLinks(p);
    // The tab counts every citing document, and its link lists them all (the reviews unfolded).
    const tab = view.getByTestId("downstream-reach-view-documents");
    expect(tab.textContent).toBe("74Citing documents");
    expect(queryOf(tab.getAttribute("href")).get("rev")).toBe("1");
    // Rows, not a table; a header per type with its count from the query, not the page.
    const list = view.getByTestId("downstream-reach-documents");
    expect(list.querySelector("table")).toBeNull();
    const policy = view.getByTestId("downstream-reach-doc-group-policy");
    expect(policy.textContent).toBe("Guidelines and policy7 documents");
    expect(within(policy).getByRole("link").getAttribute("href")).toBe(`${BASE}?${links.docType("policy")}`);
    expect(queryOf(within(policy).getByRole("link").getAttribute("href")).get("cby")).toBe("policy");
    expect(view.getByTestId("downstream-reach-doc-group-trial").textContent).toBe("Registered trials2 documents");
    expect([...list.querySelectorAll("[data-testid^='downstream-reach-doc-group-']")].map((e) => e.getAttribute("data-testid"))).toEqual([
      "downstream-reach-doc-group-policy",
      "downstream-reach-doc-group-trial",
    ]);
    // The systematic reviews fold into one bar at the end, its count their list, Show unfolding them.
    const fold = view.getByTestId("downstream-reach-doc-reviews-fold");
    expect(fold.textContent).toContain("25 systematic reviews · folded so the other types lead");
    expect(within(fold).getByRole("link", { name: "25 systematic reviews, listed alone" }).getAttribute("href")).toBe(`${BASE}?${links.docType("review")}`);
    const show = view.getByTestId("downstream-reach-doc-reviews-show");
    expect(show.textContent).toBe("Show");
    expect([queryOf(show.getAttribute("href")).get("rev"), queryOf(show.getAttribute("href")).get("view")]).toEqual(["1", "documents"]);
    // Sort by: Most WCM papers cited, Newest, Oldest.
    const sort = view.getByTestId("downstream-reach-toolbar").querySelector<HTMLSelectElement>('select[name="dsort"]')!;
    expect([...sort.options].map((o) => o.textContent)).toEqual(["Most WCM papers cited", "Newest", "Oldest"]);
    expect(view.getByTestId("downstream-reach-pager").textContent).toContain("of 49");
    expectEveryNumberLinked(list);
  });

  it("a Citing documents row (spec G1): the title links out, the year at the right, the C line, and Cites naming each paper", async () => {
    const trial: ReachDocRow = { ...DOC, docId: 3, level: "trial", unit: "nct90000001", type: "trial", year: 2023, kind: "Registered trial", source: "NCT90000001", facts: "Phase 2 · Completed", title: "Example registered study", url: "https://clinicaltrials.gov/study/NCT90000001", papers: 1, cites: [{ pmid: "10000002", title: "An example study 10000002", year: 2021 }] };
    h.reach.mockResolvedValue(data({ pubs: [], docTotal: 2, docAll: 2, docTypes: { policy: 1, trial: 1, clinical: 0, patent: 0, review: 0 }, docs: [DOC, trial] }));
    h.docs.mockResolvedValue([DOC, trial]);
    const view = await page({ view: "documents", basis: "cy" });
    const links = reachLinks(paramsOf("view=documents&basis=cy"));
    const [g, t] = view.getAllByTestId("downstream-reach-doc-row");
    const row = within(g);
    const title = row.getByRole("link", { name: "Example guideline" });
    expect(title.getAttribute("href")).toBe("https://pubmed.ncbi.nlm.nih.gov/90000004/");
    expect(title.getAttribute("target")).toBe("_blank");
    expect(row.getByText("2024")).toBeTruthy();
    // A guideline: its tag and issuing body; a trial: its NCT ID, phase and status.
    expect(g.textContent).toContain("Clinical guidelineExample Society");
    expect(t.textContent).toContain("Registered trialNCT90000001 · Phase 2 · Completed");
    // Cites: the first three papers by name, each opening that paper alone; then all N, the document's papers.
    const cites = within(row.getByTestId("downstream-reach-doc-cites"));
    const named = cites.getAllByRole("link");
    expect(named.map((a) => a.textContent)).toEqual(["An example study 10000001", "An example study 10000002", "An example study 10000003", "all 17"]);
    expect(named[0].getAttribute("href")).toBe(`${BASE}?${links.paper("10000001")}`);
    expect(queryOf(named[0].getAttribute("href")).get("pmid")).toBe("10000001");
    expect(queryOf(named[0].getAttribute("href")).get("view")).toBeNull();
    expect(named[3].getAttribute("href")).toBe(`${BASE}?${links.docPapers(4)}`);
    expect(named[3].getAttribute("aria-label")).toBe("17 papers cited by this document");
    // A document citing one paper: its name, no "all".
    expect(within(within(t).getByTestId("downstream-reach-doc-cites")).getAllByRole("link").map((a) => a.textContent)).toEqual(["An example study 10000002"]);
    expectEveryNumberLinked(view.getByTestId("downstream-reach-documents"));
  });

  it("a cited-by filter on Citing documents: that type alone, one flat list, and the header keeps the tab", async () => {
    h.reach.mockResolvedValue(data({ pubs: [], docTotal: 1, docAll: 74, docTypes: { policy: 1, trial: 2, clinical: 40, patent: 0, review: 25 }, docs: [DOC] }));
    h.docs.mockResolvedValue([DOC]);
    const view = await page({ view: "documents", cby: "policy", basis: "cy" });
    expect(view.queryByTestId("downstream-reach-doc-group-policy")).toBeNull();
    expect(view.queryByTestId("downstream-reach-doc-reviews-fold")).toBeNull();
    expect(view.getByTestId("downstream-reach-showing").textContent).toBe("Showing guidelines and policy only · Clear");
    expect(queryOf(within(view.getByTestId("downstream-reach-showing")).getByRole("link").getAttribute("href")).get("cby")).toBeNull();
    // The header's cited-by filters stay on this tab; the reach bar legend switches to Publications.
    const trial = view.getByTestId("downstream-reach-cited-by-trial");
    expect([queryOf(trial.getAttribute("href")).get("view"), queryOf(trial.getAttribute("href")).get("cby")]).toEqual(["documents", "trial"]);
    expect(view.getByTestId("downstream-reach-cited-by-policy").getAttribute("aria-current")).toBe("true");
    expect(queryOf(view.getByTestId("downstream-reach-legend-reach").getAttribute("href")).get("view")).toBeNull();
    // Each one counts the list it opens here: that type's documents, not the papers it cites.
    expect(trial.textContent).toBe("registered trials2");
    expect(trial.getAttribute("aria-label")).toBe("Show registered trials only (2 registered trials)");
    expect(view.getByTestId("downstream-reach-cited-by-clinical").textContent).toBe("clinical studies40");
  });

  it("the header's cited-by filters carry no count while the Citing documents are withheld", async () => {
    h.reach.mockResolvedValue(data({ pubs: [], docsWithheld: 1875 }));
    const view = await page({ view: "documents", basis: "cy" });
    const trial = view.getByTestId("downstream-reach-cited-by-trial");
    expect(trial.textContent).toBe("registered trials");
    expect(trial.getAttribute("aria-label")).toBe("Show registered trials only");
  });

  it("a Citing documents row's all N is withheld when the URL can carry no more document filters", async () => {
    h.reach.mockResolvedValue(data({ pubs: [], docTotal: 1, docAll: 1, docTypes: { policy: 1, trial: 0, clinical: 0, patent: 0, review: 0 }, docs: [DOC] }));
    h.docs.mockResolvedValue([DOC]);
    const view = await page({ view: "documents", doc: ["11", "12", "13", "14", "15"], basis: "cy" });
    const row = view.getByTestId("downstream-reach-doc-row");
    expect(row.textContent).not.toContain("17");
    expect(row.textContent).toContain("remove a “Cited by” filter to open them all");
    // Each filter is named in the scope line, with a link that removes it (the rail has no control for it).
    const line = view.getByTestId("downstream-reach-scope-line");
    expect(line.textContent).toContain("Cited by:Example guideline 11");
    const remove = within(line).getByRole("link", { name: "Remove Cited by: Example guideline 11" });
    expect(queryOf(remove.getAttribute("href")).getAll("doc")).toEqual(["12", "13", "14", "15"]);
  });

  it("the People view (spec G2): a row shaped as report 26's, with headshot, title and org unit, linked counts, a bar and the citing types; no table", async () => {
    h.reach.mockResolvedValue(data({ pubs: [], people: [PERSON], peopleTotal: 1 }));
    h.pubs.mockResolvedValue([]);
    // Every person type: the row names its person type (spec G2 leaves it out
    // only while the scope line names one type, as the default does).
    const view = await page({ view: "people", type: "any", basis: "cy" });
    expect(view.getByTestId("downstream-reach-view-people").textContent).toBe("1People");
    // The tab says what its rows count, which is narrower than the headline.
    expect(view.getByTestId("downstream-reach-people-rule").textContent).toBe(
      "Each row counts the papers the person is first or senior author of, and lists only people with at least 3 of them cited downstream. The headline counts papers at any author position.",
    );
    expect(view.getByTestId("downstream-reach-people").querySelector("table, th")).toBeNull();
    const row = view.getByTestId("downstream-reach-person-row");
    // No bibliometrics access: the name opens the hover card, which has the CWID; the row does not show it.
    const card = within(row).getByTestId("hover-card");
    expect(card.getAttribute("data-cwid")).toBe("abc1001");
    expect(card.textContent).toBe("Example Person");
    expect(row.textContent).not.toContain("abc1001");
    // The headshot leads the row (initials until the photo loads), as on report 26.
    expect(row.firstElementChild!.getAttribute("data-slot")).toBe("avatar");
    // Line 2: title, then org unit, on one truncated line.
    const sub = within(row).getByTestId("downstream-reach-person-sub");
    expect(sub.textContent).toBe("Professor of Examples · Department of Examples");
    expect(sub.className).toContain("truncate");
    const links = reachLinks(paramsOf("view=people&type=any&basis=cy"));
    // Line 3: 7 of 20 is 35%; each count a link to its list.
    expect(within(row).getByTestId("downstream-reach-person-counts").textContent).toBe("20 papers in scope · 7 cited beyond reviews (35%)");
    const label = (name: string) => within(row).getByRole("link", { name });
    expect(label("7 papers by Example Person cited beyond reviews").getAttribute("href")).toBe(`${BASE}?${links.personBeyond("abc1001")}`);
    expect(label("20 papers by Example Person in scope").getAttribute("href")).toBe(`${BASE}?${links.personScope("abc1001")}`);
    const beyondQ = queryOf(label("7 papers by Example Person cited beyond reviews").getAttribute("href"));
    expect([beyondQ.getAll("person"), beyondQ.getAll("pos"), beyondQ.get("grp")]).toEqual([["abc1001"], ["either"], "reach"]);
    expect(within(row).getByTestId("downstream-reach-person-bar").getAttribute("aria-label")).toBe(
      "7 papers cited beyond reviews, 2 cited by reviews only, 11 not cited downstream, of 20 in scope",
    );
    // Under the bar, in the right column: every ticked citing type by its name, in the type order; a dash for none.
    const chips = within(row).getByTestId("downstream-reach-person-chips");
    expect(chips.parentElement!.contains(within(row).getByTestId("downstream-reach-person-bar"))).toBe(true);
    // Below 768px the right column takes the full width under the left one.
    expect(chips.parentElement!.className).toContain("col-span-2 ");
    expect(chips.parentElement!.className).toContain("md:col-span-1");
    expect(row.className).toContain("md:grid-cols-[40px_minmax(0,1fr)_320px]");
    expect([...chips.children].map((c) => c.textContent)).toEqual([
      "Guidelines and policy4",
      "Registered trials–0",
      "Patents2",
      "Clinical studies6",
      "Systematic reviews3",
    ]);
    // A count opens its list; the dash opens nothing.
    expect(within(chips).getAllByRole("button").map((b) => b.getAttribute("aria-expanded"))).toEqual(["false", "false", "false", "false"]);
    expect(within(row).getByTestId("downstream-reach-person-chip-trial").tagName).toBe("SPAN");
    expectEveryNumberLinked(row);
    // Sort by: beyond reviews, the share, the ticked types in the type order, the name.
    const sort = view.getByTestId("downstream-reach-toolbar").querySelector<HTMLSelectElement>('select[name="psort"]')!;
    expect([...sort.options].map((o) => o.textContent)).toEqual([
      "Most papers cited beyond reviews",
      "Highest share (10+ papers in scope)",
      "Guidelines and policy",
      "Registered trials",
      "Patents",
      "Clinical studies",
      "Systematic reviews",
      "Name",
    ]);
  });

  it("People: under 10 in scope, the count without a share; the name links to the bibliometrics report; no title, the org unit alone", async () => {
    const small = { ...PERSON, scope: 8, beyond: 5, title: null };
    h.reach.mockResolvedValue(data({ pubs: [], people: [small], peopleTotal: 1 }));
    h.access.mockResolvedValue(new Set(["abc1001"]));
    const view = await page({ view: "people", type: "full_time_faculty", basis: "cy" });
    const row = view.getByTestId("downstream-reach-person-row");
    expect(row.textContent).not.toContain("%");
    expect(within(row).getByTestId("downstream-reach-person-counts").textContent).toBe("8 papers in scope · 5 cited beyond reviews");
    expect(within(row).getByRole("link", { name: "5 papers by Example Person cited beyond reviews" }).textContent).toBe("5 cited beyond reviews");
    const name = within(row).getByTestId("downstream-reach-person-name");
    expect(name.tagName).toBe("A");
    expect(name.getAttribute("href")).toBe(bibliometricsHref("abc1001"));
    // The hover card stays on the name, the link inside it.
    expect(within(row).getByTestId("hover-card").getAttribute("data-cwid")).toBe("abc1001");
    expect(within(row).getByTestId("hover-card").contains(name)).toBe(true);
    expect(within(row).getByTestId("downstream-reach-person-sub").textContent).toBe("Department of Examples");
    expectEveryNumberLinked(row);
  });

  it("a People chip lists that person's papers of its type in the row, its count the list's length, with Open in Publications", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ total: 4, papers: [{ pmid: "10000001", title: "An example study 10000001", year: 2022 }] }),
    }));
    vi.stubGlobal("fetch", fetchMock);
    h.reach.mockResolvedValue(data({ pubs: [], people: [PERSON], peopleTotal: 1 }));
    const view = await page({ view: "people", basis: "cy" });
    const links = reachLinks(paramsOf("view=people&basis=cy"));
    const row = within(view.getByTestId("downstream-reach-person-row"));
    const chip = row.getByTestId("downstream-reach-person-chip-policy");
    expect(chip.getAttribute("aria-label")).toBe("4 papers by Example Person cited by guidelines and policy");
    fireEvent.click(chip);
    expect(fetchMock).toHaveBeenLastCalledWith(
      `/api/edit/reports/downstream-reach/person-papers?${links.personCitedBy("abc1001", "policy")}`,
      expect.anything(),
    );
    expect(chip.getAttribute("aria-expanded")).toBe("true");
    expect(await row.findByText("An example study 10000001")).toBeTruthy();
    const list = row.getByTestId("downstream-reach-person-papers");
    expect(within(list).getByRole("link", { name: "PMID 10000001" }).getAttribute("href")).toBe("https://pubmed.ncbi.nlm.nih.gov/10000001/");
    // The PMID's copy button, as on the Publications rows (Paul, 2026-11-30).
    expect(within(list).getAllByRole("button", { name: "Copy PMID" }).length).toBeGreaterThan(0);
    const open = within(list).getByTestId("downstream-reach-person-open");
    expect(open.textContent).toBe("Open in Publications");
    expect(open.getAttribute("href")).toBe(`${BASE}?${links.personCitedBy("abc1001", "policy")}`);
    const q = queryOf(open.getAttribute("href"));
    expect([q.getAll("person"), q.get("cby"), q.get("sort")]).toEqual([["abc1001"], "policy", "policy"]);
    expect(within(list).getByRole("link", { name: "4 papers" }).getAttribute("href")).toBe(open.getAttribute("href"));
    expect(list.textContent).toContain("The first 1 of 4");
    expectEveryNumberLinked(list);
    // The open one closes it; reopening fetches nothing new.
    fireEvent.click(chip);
    expect(row.queryByTestId("downstream-reach-person-papers")).toBeNull();
    fireEvent.click(chip);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });

  it("a People chip whose papers did not load tries again when reopened", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({}) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ total: 4, papers: [{ pmid: "10000001", title: "An example study 10000001", year: 2022 }] }) });
    vi.stubGlobal("fetch", fetchMock);
    h.reach.mockResolvedValue(data({ pubs: [], people: [PERSON], peopleTotal: 1 }));
    const view = await page({ view: "people", basis: "cy" });
    const row = within(view.getByTestId("downstream-reach-person-row"));
    const chip = row.getByTestId("downstream-reach-person-chip-policy");
    fireEvent.click(chip);
    expect(await row.findByText(/The papers did not load/)).toBeTruthy();
    fireEvent.click(chip);
    fireEvent.click(chip);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(await row.findByText("An example study 10000001")).toBeTruthy();
    vi.unstubAllGlobals();
  });

  it("a cited-by filter on People: the people with a paper that type cites, sorted by it, the header keeping the tab", async () => {
    h.reach.mockResolvedValue(
      data({ pubs: [], people: [PERSON], peopleTotal: 30, peopleByType: { policy: 12, trial: 1, clinical: 25, patent: 4, review: 19 } }),
    );
    const view = await page({ view: "people", cby: "patent", psort: "patent", basis: "cy" });
    expect(view.getByTestId("downstream-reach-showing").textContent).toBe("Showing people with papers cited by patents · Clear");
    const clear = queryOf(within(view.getByTestId("downstream-reach-showing")).getByRole("link").getAttribute("href"));
    expect([clear.get("cby"), clear.get("psort"), clear.get("view")]).toEqual([null, null, "people"]);
    expect(view.getByTestId("downstream-reach-person-chip-patent").className).toContain("bg-apollo-slate");
    const trial = queryOf(view.getByTestId("downstream-reach-cited-by-trial").getAttribute("href"));
    expect([trial.get("view"), trial.get("cby"), trial.get("psort")]).toEqual(["people", "trial", "trial"]);
    // The tab keeps the filter, so it counts the people the filter lists.
    expect(view.getByTestId("downstream-reach-view-people").textContent).toBe("4People");
    expect(queryOf(view.getByTestId("downstream-reach-view-people").getAttribute("href")).get("cby")).toBe("patent");
    // A chosen order stays when the filter changes.
    cleanup();
    const named = await page({ view: "people", cby: "patent", psort: "name", basis: "cy" });
    expect(queryOf(named.getByTestId("downstream-reach-cited-by-trial").getAttribute("href")).get("psort")).toBe("name");
    expect(queryOf(within(named.getByTestId("downstream-reach-showing")).getByRole("link").getAttribute("href")).get("psort")).toBe("name");
    cleanup();
    const view2 = await page({ view: "people", cby: "patent", psort: "patent", basis: "cy" });
    // Each one counts the people it lists here, not the papers.
    const chip = view2.getByTestId("downstream-reach-cited-by-trial");
    expect(chip.textContent).toBe("registered trials1");
    expect(chip.getAttribute("aria-label")).toBe("Show people with papers cited by registered trials (1 person)");
  });

  it("the People tab counts everyone listed, not the search's matches, since the tab's link drops the search", async () => {
    h.reach.mockResolvedValue(data({ pubs: [], people: [PERSON], peopleTotal: 34 }));
    const view = await page({ view: "people", q: "example" });
    const tab = view.getByTestId("downstream-reach-view-people");
    expect(tab.textContent).toBe("34People");
    expect(queryOf(tab.getAttribute("href")).get("q")).toBeNull();
    // The pager runs over the matches.
    expect(view.getAllByTestId("downstream-reach-person-row")).toHaveLength(1);
    cleanup();
    // Not loaded: no count.
    h.reach.mockResolvedValue(data());
    expect((await page()).getByTestId("downstream-reach-view-people").textContent).toBe("\u00a0People");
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
      "No one has 3 or more first- or senior-author papers cited downstream for this combination.",
    );
  });

  it("the People tab's rule follows the Author position filter, and says nothing of the headline once both count the same", async () => {
    h.reach.mockResolvedValue(data({ pubs: [], people: [PERSON], peopleTotal: 1 }));
    const view = await page({ view: "people", pos: "first", basis: "cy" });
    expect(view.getByTestId("downstream-reach-people-rule").textContent).toBe(
      "Each row counts the papers the person is first author of, and lists only people with at least 3 of them cited downstream.",
    );
  });

  it("a hover card's 'Show only this person's papers' replaces the people already chosen", async () => {
    h.reach.mockResolvedValue(data({ pubs: [], people: [PERSON], peopleTotal: 1 }));
    await page({ view: "people", person: ["zzz9999", "yyy8888"], q: "example", basis: "cy" });
    const footer = h.footers.get("abc1001")!;
    const card = render(<div data-testid="card">{footer.action}</div>);
    const q = queryOf(within(card.getByTestId("card")).getByRole("link").getAttribute("href"));
    expect(q.getAll("person")).toEqual(["abc1001"]);
    expect([q.get("view"), q.get("q")]).toEqual([null, null]);
  });

  it("By publication year says so when the selection holds more years than it shows", async () => {
    const byYear = Array.from({ length: 10 }, (_, i) => ({ year: 2017 + i, scope: 100, reach: 40, reviews: 5 }));
    h.reach.mockResolvedValue(data({ byYear, byYearTotal: 14 }));
    const cut = await page({ basis: "cy", from: "2000" });
    expect(cut.getByTestId("downstream-reach-strip-note").textContent).toBe("Shows the most recent 10 years of the selection.");
    expectEveryNumberLinked(cut.getByTestId("downstream-reach-strip"));
    cleanup();
    h.reach.mockResolvedValue(data({ byYear, byYearTotal: 10 }));
    expect((await page({ basis: "cy", from: "2017" })).queryByTestId("downstream-reach-strip-note")).toBeNull();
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

  it("the rail: citing type, own work, report 9's stage, position and person facets, and research area", async () => {
    const view = await page({ person: ["abc1001"], area: ["area_a"], basis: "cy" });
    const rail = within(view.getAllByTestId("downstream-reach-rail")[0]);
    const boxes = (testId: string) =>
      [...rail.getByTestId(testId).querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].map((i) => [i.name, i.value, i.checked]);
    // Every option the filter includes is ticked: no "none = all" state (spec E2).
    expect(boxes("downstream-reach-ctype")).toEqual([
      ["", "on", true],
      // The type order, as everywhere the types are listed.
      ["ctype", "policy", true],
      ["ctype", "trial", true],
      ["ctype", "patent", true],
      ["ctype", "clinical", true],
      ["ctype", "review", true],
    ]);
    expect([...rail.getByTestId("downstream-reach-ctype").querySelectorAll("label")].map((l) => l.textContent)).toEqual([
      "All",
      "Guidelines and policy",
      "Registered trials",
      "Patents",
      "Clinical studies",
      "Systematic reviews",
    ]);
    expect(rail.getByTestId<HTMLInputElement>("downstream-reach-own").checked).toBe(true);
    // Report 9's facets: no "All" box, none checked = all.
    expect(boxes("downstream-reach-stage")).toEqual([
      ["stage", "T0", true],
      ["stage", "T1", true],
      ["stage", "T2", false],
      ["stage", "T3-4", false],
      ["stage", "none", false],
    ]);
    // Author position is report 9's radio group; the default is any position.
    expect(
      [...rail.getByTestId("downstream-reach-position").querySelectorAll<HTMLInputElement>('input[type="radio"]')].map(
        (i) => [i.name, i.value, i.checked],
      ),
    ).toEqual([
      ["pos", "any", true],
      ["pos", "first", false],
      ["pos", "last", false],
      ["pos", "either", false],
    ]);
    // Person type: the full-time faculty default ticked.
    expect(boxes("downstream-reach-person-type")).toEqual([["type", "full_time_faculty", true]]);
    const form = rail.getByTestId("downstream-reach-filters");
    const hidden = (name: string) =>
      [...form.querySelectorAll<HTMLInputElement>(`input[type="hidden"][name="${name}"]`)].map((i) => i.value);
    // The submitted form says so: no stage ticked is every stage, and own work is in unless the box is ticked.
    expect(hidden("stage")).toEqual(["any"]);
    expect(hidden("own")).toEqual(["in"]);
    // A chosen person is a tag, sent as a hidden input; a chosen research area is a ticked box.
    expect(hidden("person")).toEqual(["abc1001"]);
    expect(boxes("downstream-reach-area")).toEqual([["area", "area_a", true]]);
    // A chosen person is named, never shown as a bare CWID, and can be removed.
    const person = rail.getByTestId("downstream-reach-person");
    expect(within(person).getByTestId("downstream-reach-person-tag").textContent).toBe("Example Person");
    expect(within(person).getByRole("button", { name: "Remove Example Person" })).toBeTruthy();
    // Report 9's counts of active people beside the person facets' options, under "People";
    // papers per area beside the research areas, under "Papers"; none beside citing type or
    // author position. (The stage group's digits are stage names: T0, T3-4.)
    for (const id of ["org-unit", "person-type"]) {
      expect(rail.getByTestId(`downstream-reach-${id}`).textContent, id).toMatch(/People.*\d/);
    }
    expect(rail.getByTestId("downstream-reach-area").textContent).toMatch(/Papers.*Example area.*12/);
    for (const id of ["ctype", "position"]) {
      expect(rail.getByTestId(`downstream-reach-${id}`).textContent, id).not.toMatch(/\d/);
    }
  });

  it("own work included: the box is unticked and the scope line says so", async () => {
    const view = await page({ own: "in", stage: "any", basis: "cy" });
    const rail = within(view.getAllByTestId("downstream-reach-rail")[0]);
    expect(rail.getByTestId<HTMLInputElement>("downstream-reach-own").checked).toBe(false);
    expect(view.getByTestId("downstream-reach-scope-line").textContent).toContain("Authors' own work:Included");
    // Every stage: report 9's "none checked = all", and the scope line names no stage.
    const stage = rail.getByTestId("downstream-reach-stage");
    expect([...stage.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].some((i) => i.checked)).toBe(false);
    expect(view.getByTestId("downstream-reach-scope-line").textContent).not.toContain("Stage:");
    // Nor all five citing types.
    expect(view.getByTestId("downstream-reach-scope-line").textContent).not.toContain("Citing type");
  });

  it("the chips put several org units in one, and name one person's position", async () => {
    const view = await page({ unit: ["dept:N1", "dept:N2", "dept:N3"], person: "abc1001", pos: ["first", "last"] });
    const text = view.getByTestId("downstream-reach-scope-line").textContent!;
    // One chip for the three (the fixture names only the first).
    expect(text).toContain("Org units:Department of Examples; ");
    expect(text).toContain("Person:Example PersonAuthor position:First or last author");
  });

  it("a unit is a filter like any other: named on the scope line, no pinned block, and Reset leaves it", async () => {
    const view = await page({ unit: "dept:N1", basis: "cy", stage: "any", type: "any" });
    expect(view.queryByTestId("downstream-reach-scope")).toBeNull();
    const line = view.getByTestId("downstream-reach-scope-line").textContent!;
    expect(line).toContain("Department of Examples");
    expect(line).not.toContain("within ");
    const reset = within(view.getAllByTestId("downstream-reach-rail")[0]).getByText("Reset to defaults");
    expect(reset.getAttribute("href")).toBe(`${BASE}?view=publications`);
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
    // One About (Paul, 2026-11-30): the definitions ride the title row's About
    // (`ReportRender.about`), not a "How these numbers are counted" disclosure at the bottom.
    const how = within(view.getByTestId("about")).getByTestId("downstream-reach-how-counted");
    expect(how.tagName).toBe("DL");
    expect(view.container.textContent).not.toContain("How these numbers are counted");
    expect(view.container.querySelector("details[data-testid='downstream-reach-how-counted']")).toBeNull();
    for (const t of REACH_TYPES) expect(how.textContent).toContain(REACH_TYPE_DEFINITION[t]);
    // Every term the bottom disclosure held.
    expect([...how.querySelectorAll("dt")].map((d) => d.textContent)).toEqual([
      "Cited downstream",
      "Reach groups",
      "Guidelines and policy",
      "Registered trials",
      "Patents",
      "Clinical studies",
      "Systematic reviews",
      "Types",
      "Authors' own work",
      "People tab",
      "Stages",
      "Lower counts than other reports",
      "Sources",
    ]);
  });

  it("the download: the same filters and the open tab's search, so the file is what is on screen; the uncited toggle rides along", async () => {
    const view = await page({ q: "kinase", show: "all", ctype: "patent", basis: "cy", own: "in" });
    const href = view.getByTestId("downstream-reach-download").getAttribute("href")!;
    expect(href.startsWith("/api/edit/reports/downstream-reach?")).toBe(true);
    const q = queryOf(href);
    // Every cited paper: the reviews-only group is never folded in the download.
    expect([q.getAll("ctype"), q.get("own"), q.get("q"), q.get("show"), q.get("rev")]).toEqual([["patent"], "in", "kinase", "all", "1"]);
    // The header's download, labelled as on every report (report header standard, 2026-12-02).
    expect(view.getByTestId("downstream-reach-download").textContent).toBe("Download .xlsx");
    // One muted line under the button lists the sheets. Nothing is cut here, so no warning.
    const note = within(view.getByTestId("aside")).getByTestId("downstream-reach-download-note");
    expect(note.textContent).toBe("Publications, Citing documents, People and Criteria sheets");
    expect(note.className).toContain("text-muted-foreground");
    expect(view.getByTestId("aside").textContent).toBe(
      "Download .xlsxPublications, Citing documents, People and Criteria sheets",
    );
    expect(view.queryByTestId("downstream-reach-download-warning")).toBeNull();
    // No ⋯ menu, and no second download in the body.
    expect(view.queryByTestId("downstream-reach-export-menu")).toBeNull();
    expect(view.getAllByText(/^Download/)).toHaveLength(1);
    // "Download", never "export", anywhere a reader looks.
    expect(view.container.textContent).not.toMatch(/export/i);
    for (const el of view.container.querySelectorAll("[aria-label], [title]")) {
      expect(`${el.getAttribute("aria-label") ?? ""} ${el.getAttribute("title") ?? ""}`).not.toMatch(/export/i);
    }
    // The download carries the page's person type: the default, or every type said out loud.
    expect(q.getAll("type")).toEqual(["full_time_faculty"]);
    cleanup();
    const any = await page({ type: "any", basis: "cy" });
    expect(queryOf(any.getByTestId("downstream-reach-download").getAttribute("href")).getAll("type")).toEqual(["any"]);
    cleanup();
    // The search of the tab that is open: Citing documents and People carry theirs, with the tab.
    h.reach.mockResolvedValue(data({ pubs: [], docTotal: 1, docAll: 74, docTypes: { policy: 7, trial: 2, clinical: 40, patent: 0, review: 25 }, docTypesMatched: { policy: 1, trial: 0, clinical: 0, patent: 0, review: 0 }, docs: [DOC] }));
    const docs = queryOf((await page({ view: "documents", q: "NCT01234567", basis: "cy" })).getByTestId("downstream-reach-download").getAttribute("href"));
    expect([docs.get("view"), docs.get("q")]).toEqual(["documents", "NCT01234567"]);
  });

  it("a download that will be cut says so in the note under the button, in amber", async () => {
    // Under the limits: nothing beside the button.
    expect((await page({ basis: "cy" })).queryByTestId("downstream-reach-download-warning")).toBeNull();
    cleanup();
    // More cited papers than the Publications sheet holds.
    h.reach.mockResolvedValue(data({ pubTotal: 6200, pubMatched: 5000, groups: { reach: 5000, reviews: 1200, none: 0 } }));
    const cut = await page({ basis: "cy" });
    const warning = cut.getByTestId("downstream-reach-download-warning");
    // The sheet unfolds the reviews-only group, so it is the 6,200, not the 5,000 the folded page lists.
    expect(warning.textContent).toBe("The Publications sheet lists the first 5,000 of these 6,200 papers.");
    // The whole note turns amber: the file is not what the page counts.
    const cutNote = within(cut.getByTestId("aside")).getByTestId("downstream-reach-download-note");
    expect(cutNote.className).toContain("text-apollo-amber");
    expect(within(cutNote).getByTestId("downstream-reach-download-warning")).toBe(warning);
    expect(cut.getByTestId("downstream-reach-download-note").textContent).toBe(
      "Publications, Citing documents, People and Criteria sheets · The Publications sheet lists the first 5,000 of these 6,200 papers.",
    );
    cleanup();
    // Under a search the sheet is the matches: 40 of them is not cut, whatever the selection holds.
    h.reach.mockResolvedValue(data({ pubTotal: 6200, pubMatched: 40, pubGroupsMatched: { reach: 30, reviews: 10 } }));
    expect((await page({ q: "kinase", basis: "cy" })).queryByTestId("downstream-reach-download-warning")).toBeNull();
    cleanup();
    // More citing documents than their sheet holds: known on the tab that counts them.
    h.reach.mockResolvedValue(data({ pubs: [], docTotal: 100, docAll: 31000, docTypes: { policy: 7, trial: 2, clinical: 30000, patent: 0, review: 991 }, docs: [DOC] }));
    expect((await page({ view: "documents", basis: "cy" })).getByTestId("downstream-reach-download-warning").textContent).toBe(
      "The Citing documents sheet lists the first 20,000 of these 31,000 citing documents.",
    );
    cleanup();
    // On the other tabs they are not counted, only bounded: the note gives the limit and no count of documents.
    for (const view of ["publications", "people"]) {
      h.reach.mockResolvedValue(data({ docsAtMost: 20_001, people: [PERSON], peopleTotal: 1, peopleByType: { policy: 1, trial: 0, clinical: 1, patent: 1, review: 1 } }));
      const bounded = await page({ view, basis: "cy" });
      const note = "The Citing documents sheet holds at most 20,000 rows, and this selection may have more.";
      expect(bounded.getByTestId("downstream-reach-download-warning").textContent, view).toBe(note);
      expect(bounded.getByTestId("downstream-reach-download-note").className).toContain("text-apollo-amber");
      expect(bounded.getByTestId("downstream-reach-download-note").textContent, view).toBe(
        `Publications, Citing documents, People and Criteria sheets · ${note}`,
      );
      cleanup();
      // At the limit the sheet is whole.
      h.reach.mockResolvedValue(data({ docsAtMost: 20_000, people: [PERSON], peopleTotal: 1, peopleByType: { policy: 1, trial: 0, clinical: 1, patent: 1, review: 1 } }));
      expect((await page({ view, basis: "cy" })).queryByTestId("downstream-reach-download-warning"), view).toBeNull();
      cleanup();
    }
  });

  it("the tabs are stat tabs above the results card: a tablist, the open one selected under the maroon rule", async () => {
    const view = await page({ basis: "cy" });
    const list = view.getByRole("tablist", { name: "View results by" });
    const open = view.getByTestId("downstream-reach-view-publications");
    const other = view.getByTestId("downstream-reach-view-documents");
    expect(within(list).getAllByRole("tab").map((x) => x.getAttribute("aria-selected"))).toEqual(["true", "false", "false"]);
    expect(open.className).toContain("border-apollo-maroon");
    expect(other.className).toContain("border-transparent");
    // The card is the tabs' panel and no longer holds them.
    const panel = view.getByRole("tabpanel");
    expect(list.nextElementSibling).toBe(panel);
    expect(panel.contains(list)).toBe(false);
  });

  it("the rail scrolls with the page: not pinned, no scroll area of its own; the phone sheet remembers it is open", async () => {
    const view = await page({ basis: "cy" });
    const rail = view.getByTestId("report-layout-rail");
    expect(rail.className).toBe("hidden lg:block");
    expect(within(rail).getByTestId("downstream-reach-section-citations")).toBeTruthy();
    // The sheet reopens after the rail's reload (`FiltersSheet`'s `rememberKey`).
    cleanup();
    sessionStorage.setItem(REACH_SHEET_OPEN_KEY, "1");
    try {
      const again = await page({ basis: "cy" });
      expect(await again.findByRole("dialog")).toBeTruthy();
    } finally {
      sessionStorage.removeItem(REACH_SHEET_OPEN_KEY);
    }
  });

  it("the Citing documents search: a box like the Publications one; headers, the tab and the pager count the matches", async () => {
    const trial: ReachDocRow = { ...DOC, docId: 78, level: "trial", unit: "nct01234567", type: "trial", title: "An example registered study", kind: "Registered trial", source: "NCT01234567", papers: 1, cites: [{ pmid: "10000001", title: "Paper one", year: 2021 }] };
    const docTypes = { policy: 7, trial: 2, clinical: 40, patent: 0, review: 25 };
    h.docs.mockImplementation(async (rows: ReachDocRow[]) => rows);
    // No search: the box is there, empty, and the headers count every document of the type.
    h.reach.mockResolvedValue(data({ pubs: [], docTotal: 49, docAll: 74, docTypes, docs: [DOC, trial] }));
    const plain = await page({ view: "documents", basis: "cy" });
    const box = within(plain.getByTestId("downstream-reach-toolbar")).getByLabelText<HTMLInputElement>("Search title or ID");
    expect([box.name, box.type, box.value]).toEqual(["q", "search", ""]);
    expect(plain.getByTestId("downstream-reach-doc-group-policy").textContent).toBe("Guidelines and policy7 documents");
    // Sorting keeps the search; searching starts at page 1 with the form's own inputs, not hidden copies.
    const hidden = [...plain.getByTestId("downstream-reach-toolbar").querySelectorAll<HTMLInputElement>('input[type="hidden"]')].map((i) => i.name);
    expect(hidden).not.toContain("q");
    expect(hidden).not.toContain("dsort");
    expect(hidden).not.toContain("page");
    cleanup();
    // A search: one match of each of two types.
    h.reach.mockResolvedValue(
      data({ pubs: [], docTotal: 2, docAll: 74, docTypes, docTypesMatched: { policy: 1, trial: 1, clinical: 0, patent: 0, review: 0 }, docs: [DOC, trial] }),
    );
    const view = await page({ view: "documents", q: "example", basis: "cy" });
    const p = paramsOf("view=documents&q=example&basis=cy");
    expect(within(view.getByTestId("downstream-reach-toolbar")).getByLabelText<HTMLInputElement>("Search title or ID").value).toBe("example");
    // The loader was asked for the tab's search.
    expect(h.reach.mock.calls.at(-1)![0]).toMatchObject({ view: "documents", q: "example" });
    // A header counts the type's matches, and opens the same search narrowed to the type.
    const head = view.getByTestId("downstream-reach-doc-group-trial");
    expect(head.textContent).toBe("Registered trials1 matching document");
    const link = within(head).getByRole("link");
    expect(link.getAttribute("aria-label")).toBe("1 registered trial matching the search, listed alone");
    expect(link.getAttribute("href")).toBe(`${BASE}?${reachQueryString(p, { cby: "trial" })}`);
    expect([queryOf(link.getAttribute("href")).get("q"), queryOf(link.getAttribute("href")).get("cby")]).toEqual(["example", "trial"]);
    expect(view.getByTestId("downstream-reach-doc-group-policy").textContent).toBe("Guidelines and policy1 matching document");
    // The open tab counts the list on the page and links to it; the others drop the search.
    const tab = view.getByTestId("downstream-reach-view-documents");
    expect(tab.textContent).toBe("2Citing documents");
    expect(queryOf(tab.getAttribute("href")).get("q")).toBe("example");
    expect(queryOf(view.getByTestId("downstream-reach-view-publications").getAttribute("href")).get("q")).toBeNull();
    expect(queryOf(view.getByTestId("downstream-reach-view-people").getAttribute("href")).get("q")).toBeNull();
    expect(view.getByTestId("downstream-reach-pager").textContent).toContain("of 2");
    // The cited-by filters still count every document of their type, since their links drop the search.
    const pill = view.getByTestId("downstream-reach-cited-by-trial");
    expect(pill.textContent).toBe("registered trials2");
    expect(queryOf(pill.getAttribute("href")).get("q")).toBeNull();
    // A search lists its matches of every type: no folded reviews bar, whatever the reviews count.
    expect(view.queryByTestId("downstream-reach-doc-reviews-fold")).toBeNull();
    expectEveryNumberLinked(view.getByTestId("downstream-reach-documents"));
    cleanup();
    // Nothing matches: the empty state names the search.
    h.reach.mockResolvedValue(data({ pubs: [], docTotal: 0, docAll: 74, docTypes, docTypesMatched: { policy: 0, trial: 0, clinical: 0, patent: 0, review: 0 }, docs: [] }));
    const none = await page({ view: "documents", q: "zzzz", basis: "cy" });
    expect(none.getByText("No citing documents match the search “zzzz”.")).toBeTruthy();
    expect(none.getByTestId("downstream-reach-view-documents").textContent).toBe("0Citing documents");
    expect(none.queryByTestId("downstream-reach-doc-reviews-fold")).toBeNull();
  });

  it("the default person type: the scope line names it, Reset is offered only away from it, and People rows leave it out", async () => {
    h.reach.mockResolvedValue(data({ pubs: [], people: [PERSON], peopleTotal: 1 }));
    h.pubs.mockResolvedValue([]);
    const view = await page({ view: "people" });
    expect(view.getByTestId("downstream-reach-scope-line").textContent).toContain("Person type:Full-time faculty");
    // The row names the title and org unit, never the person type (the scope line and the hover card have it).
    expect(view.getByTestId("downstream-reach-person-sub").textContent).toBe("Professor of Examples · Department of Examples");
    expect(view.queryByRole("link", { name: "Reset to defaults" })).toBeNull();
    cleanup();
    const any = await page({ view: "people", type: "any", basis: "cy" });
    expect(any.getByTestId("downstream-reach-scope-line").textContent).not.toContain("Full-time faculty");
    expect(any.getAllByRole("link", { name: "Reset to defaults" }).length).toBeGreaterThan(0);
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
