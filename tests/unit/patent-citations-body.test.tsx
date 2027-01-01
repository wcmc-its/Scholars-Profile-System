/**
 * Report 25's page (`patent-citations-body.tsx`): the header sentence and
 * export note, the lag notice, the rail's two groups with the Assignee
 * checklist open and counted, the table straight under the header (no tiles,
 * no assignee card, no chart), the link to report 24, the three tabs with
 * counts, a By
 * publication row and its expander (related patents, the no-assignee
 * fallback, a published application), the By invention and By person rows,
 * the pager, the sources line, and the flag backstop. The loaders are mocked;
 * their SQL and scoping are `patent-citations-report.test.ts`. Fixture
 * people, papers, patents and assignees are invented.
 */
import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  citations: vi.fn(),
  pubs: vi.fn(),
  inventions: vi.fn(),
  personInventions: vi.fn(),
  access: vi.fn(),
  canReach: vi.fn(),
  outside: vi.fn(),
  footers: new Map<string, ScholarCardFooter | undefined>(),
}));

vi.mock("@/lib/db", () => ({ db: { read: {}, write: {} }, prisma: {} }));
vi.mock("@/lib/api/data-quality", () => ({
  loadDataQualityFacets: vi.fn(async () => ({
    roleCategories: [],
    departments: [{ value: "dept:N1", label: "Department of Examples", count: 40, divisions: [] }],
    centers: [],
    institutions: [],
  })),
}));
vi.mock("@/lib/edit/report-meta", async (actual) => ({
  ...(await actual<typeof import("@/lib/edit/report-meta")>()),
  reportMetaFor: async (key: string) =>
    key === "27"
      ? { key, slug: "reach-renamed", name: "Downstream reach (renamed)" }
      : { key, slug: "policy-renamed", name: "Guideline and policy citations (renamed)" },
}));
vi.mock("@/lib/edit/downstream-reach-report", async (actual) => ({
  ...(await actual<typeof import("@/lib/edit/downstream-reach-report")>()),
  canViewDownstreamReachReport: h.canReach,
  loadPeopleOutsideTypes: h.outside,
}));
vi.mock("@/lib/edit/patent-citations-report", async (actual) => ({
  ...(await actual<typeof import("@/lib/edit/patent-citations-report")>()),
  loadPatentCitations: h.citations,
  withPublicationDetails: h.pubs,
  withInventionDetails: h.inventions,
  loadPersonInventions: h.personInventions,
}));
vi.mock("@/lib/edit/policy-citations-report", async (actual) => ({
  ...(await actual<typeof import("@/lib/edit/policy-citations-report")>()),
  // The facet's names and no more: anyone ticked beyond it stays unnamed.
  loadPersonNames: async (_p: object, known: { cwid: string; name: string }[]) =>
    new Map(known.map((r) => [r.cwid, r.name])),
}));
vi.mock("@/lib/edit/bibliometrics-access", async (actual) => ({
  ...(await actual<typeof import("@/lib/edit/bibliometrics-access")>()),
  loadBibliometricsAccess: h.access,
}));
// The card opens on hover only; the mock keeps each person's footer for the tests to render.
vi.mock("@/components/edit/scholar-hover-card", () => ({
  ScholarHoverCard: (p: { cwid: string; children: ReactNode; footer?: ScholarCardFooter }) => {
    h.footers.set(p.cwid, p.footer);
    return p.children;
  },
}));

import type { ReactNode } from "react";

import { PATENT_CITATIONS_DEFINITION, renderPatentCitationsReport } from "@/components/edit/reports/patent-citations-body";
import type { ScholarCardFooter } from "@/components/edit/scholar-hover-card";
import type {
  CitingInvention,
  InventionRow,
  PatentCitationData,
  PatentPersonRow,
  PatentPubRow,
} from "@/lib/edit/patent-citations-report";
import type { AdminReportProps } from "@/components/edit/reports/report-registry";

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const BASE = "/edit/reports/patent-citations";
const citing = (id: number, over: Partial<CitingInvention> = {}): CitingInvention => ({
  id,
  key: `1500000${id}`,
  title: `Example composition ${id}`,
  url: `https://patents.google.com/patent/US9000000${id}B2/en`,
  number: `US9000000${id}B2`,
  assignees: ["Example Biotech, Inc."],
  firstInventor: "Ada Sample",
  inventors: 3,
  year: 2019,
  application: false,
  docs: 1,
  where: "body",
  ...over,
});
const PUB: PatentPubRow = {
  pmid: "10000001",
  title: "An example study of sample binding",
  journal: "Journal of Examples",
  doi: null,
  year: 2004,
  inventions: 31,
  latest: 2024,
  authors: [{ cwid: "abc1001", name: "Example Person", position: "last" }],
  shown: [
    citing(1),
    citing(2, { docs: 4, where: "front", year: 2021 }),
    citing(3, {
      assignees: [],
      application: true,
      year: 2023,
      number: "US20230000003A1",
      url: "https://patents.google.com/patent/US20230000003A1/en",
      where: "both",
    }),
  ],
};
const INVENTION: InventionRow = {
  key: "15000001",
  docId: 1,
  year: 2019,
  application: false,
  docs: 6,
  papers: 40,
  title: "Example composition 1",
  url: "https://patents.google.com/patent/US90000001B2/en",
  number: "US90000001B2",
  assignees: ["Example Biotech, Inc."],
  firstInventor: "Ada Sample",
  inventors: 3,
  shown: [{ pmid: "10000001", title: "An example study of sample binding", journal: "Journal of Examples", year: 2004 }],
};
const PERSON: PatentPersonRow = {
  cwid: "abc1001",
  name: "Example Person",
  orgUnit: "Department of Examples",
  personType: "Full-time faculty",
  institution: "Weill Cornell Medicine",
  papers: 12,
  inventions: null,
};
const counts = (n: number) => Array.from({ length: n }, (_, i) => ({ pmid: String(10000001 + i), year: 2004, inventions: 1, latest: null }));
const data = (over: Partial<PatentCitationData> = {}): PatentCitationData => ({
  pubTotal: 24366,
  pubs: counts(120),
  inventionTotal: 68000,
  inventions: Array.from({ length: 70 }, (_, i) => ({ key: `k${i}`, docId: i + 1, year: 2019, application: false, docs: 1, papers: 1 })),
  assigneeOptions: [
    { name: "Example Biotech, Inc.", inventions: 630 },
    { name: "Sample University", inventions: 120 },
    ...Array.from({ length: 12 }, (_, i) => ({ name: `Invented Holdings ${i + 1}`, inventions: 100 - i })),
  ],
  peopleTotal: 2500,
  people: [PERSON],
  facetPeople: [PERSON],
  ...over,
});

async function page(query: Record<string, string | string[]> = {}) {
  const props = { n: "25", session: { cwid: "sup0001", isSuperuser: true }, searchParams: query, basePath: BASE };
  const out = await renderPatentCitationsReport(props as unknown as AdminReportProps);
  return render(
    <>
      <div data-testid="subtitle">{out.subtitle}</div>
      <div data-testid="aside">{out.aside}</div>
      <div data-testid="related">{out.related}</div>
      {out.main}
    </>,
  );
}


/** A person's hover-card footer, as the page built it, rendered on its own. */
function footerOf(cwid: string) {
  const footer = h.footers.get(cwid);
  expect(footer, `no card footer for ${cwid}`).toBeTruthy();
  // Scoped to its own container: a test may render two people's footers.
  return within(
    render(
      <div>
        <div data-testid="action">{footer!.action}</div>
        <div data-testid="link">{footer!.link}</div>
      </div>,
    ).container,
  );
}
const queryOf = (href: string | null) => new URLSearchParams(href!.split("?")[1] ?? "");
const API = "/api/edit/reports/patent-citations";
/** The route the count panel pages its lists from, answering with these rows. */
function stubLists(rows: object[] = []) {
  const fetchMock = vi.fn(async (_url: string) => ({ ok: true, json: async () => ({ rows, total: rows.length, pageSize: 50 }) }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}
/** A count that opens its list in the panel, not a link and not plain text. */
function expectTrigger(el: HTMLElement, text: string) {
  expect(el.tagName).toBe("BUTTON");
  expect(el.textContent).toBe(text);
  expect(el.hasAttribute("data-count-panel-trigger")).toBe(true);
  expect(el.getAttribute("aria-haspopup")).toBe("dialog");
}

beforeEach(() => {
  h.footers.clear();
  h.access.mockReset().mockResolvedValue(new Set());
  h.canReach.mockReset().mockResolvedValue(false);
  h.outside.mockReset().mockResolvedValue([]);
  vi.stubEnv("PATENT_CITATIONS_REPORT", "on");
  h.citations.mockReset().mockResolvedValue(data());
  h.pubs.mockReset().mockResolvedValue([PUB]);
  h.inventions.mockReset().mockResolvedValue([INVENTION]);
  h.personInventions.mockReset().mockResolvedValue(new Map([["abc1001", 57]]));
});

describe("report 25 page", () => {
  it("flag off: the body is not found, and loads nothing", async () => {
    vi.stubEnv("PATENT_CITATIONS_REPORT", "off");
    await expect(page()).rejects.toThrow(/NEXT_HTTP_ERROR_FALLBACK;404|NEXT_NOT_FOUND/);
    expect(h.citations).not.toHaveBeenCalled();
  });

  it("header: one static sentence, whatever the filters; the download in it, with the sheets and what is cut", async () => {
    const v = await page();
    expect(v.getByTestId("subtitle").textContent).toBe(PATENT_CITATIONS_DEFINITION);
    expect(PATENT_CITATIONS_DEFINITION).not.toMatch(/\d/);
    expect(v.getByTestId("patent-citations-download-note").textContent).toBe(
      "Publications, Inventions, People and Criteria sheets · Publications lists the first 5,000 of 24,366 · Inventions lists the first 20,000 of 68,000",
    );
    expect(v.getByTestId("patent-citations-download").getAttribute("href")).toBe(
      "/api/edit/reports/patent-citations?type=full_time_faculty&basis=cy",
    );
    // The download is the header's (`aside`), never the results card's.
    expect(within(v.getByTestId("aside")).getByRole("link", { name: "Download .xlsx" })).toBe(
      v.getByTestId("patent-citations-download"),
    );
    cleanup();

    h.citations.mockResolvedValue(data({ pubTotal: 12, inventionTotal: 30 }));
    const narrowed = await page({
      unit: "dept:N1",
      basis: "cy",
      from: "2001",
      cfrom: "2015",
      assignee: "Example Biotech, Inc.",
      where: "front",
      q: "sample",
    });
    // The filters are the chips below, never the header.
    expect(narrowed.getByTestId("subtitle").textContent).toBe(PATENT_CITATIONS_DEFINITION);
    expect(narrowed.getByTestId("patent-citations-download-note").textContent).toBe(
      "Publications, Inventions, People and Criteria sheets",
    );
    // The search stays on the page: the download is the filters, not the search box.
    expect(narrowed.getByTestId("patent-citations-download").getAttribute("href")).not.toContain("q=");
    // A unit is a filter like any other: no pinned block in the rail, and a chip that can be removed.
    expect(narrowed.queryByTestId("patent-citations-scope")).toBeNull();
    const chips = within(narrowed.getByTestId("patent-citations-chips")).getAllByRole("listitem");
    expect(chips.map((c) => c.textContent)).toEqual([
      "Person type:Full-time faculty",
      "Org unit:Department of Examples",
      "Published:2001 or later",
      "Patent year:2015 or later",
      "Assignee:Example Biotech, Inc.",
      "Where cited:Front page",
    ]);
    const removeUnit = within(chips[1]).getByRole("link").getAttribute("href")!;
    expect(queryOf(removeUnit).getAll("unit")).toEqual([]);
    // Not the bare URL, which would land a unit administrator on their units again.
    expect(queryOf(removeUnit).get("basis")).toBe("cy");
    // Reset to defaults: an explicit view, never the bare report URL.
    const reset = within(narrowed.getAllByTestId("patent-citations-rail")[0]).getByRole("link", { name: "Reset to defaults" });
    expect(reset.getAttribute("href")).toMatch(/\?view=publications$/);
    expect(within(chips[4]).getByRole("link").getAttribute("aria-label")).toBe("Remove Assignee: Example Biotech, Inc.");
  });

  it("the lag notice and the sources line are on the page", async () => {
    const v = await page();
    expect(v.getByTestId("patent-citations-lag-notice").textContent).toBe(
      "Patents usually cite a paper years after it is published: half of first citations come seven or more years later. Recent papers show few or none, so this report says little about the last five years of work.",
    );
    expect(v.getByTestId("patent-citations-sources").textContent).toContain(
      "Sources: Reliance on Science (Marx and Fuegi), CC BY-NC 4.0, with patent details from USPTO PatentsView. US patents only. A patent citing a paper does not mean the paper's authors hold the patent.",
    );
  });

  it("the rail: Citing patents, then Papers, publication year defaulting to Any; every control is labelled", async () => {
    const v = await page();
    const rail = v.getAllByTestId("patent-citations-rail")[0];
    expect([...rail.querySelectorAll("summary")].map((s) => s.textContent)).toEqual([
      "Year granted or publishedAny",
      "AssigneeAny",
      "Where citedFront page or text",
      "Publication yearAny · Calendar",
      "Org unitAll org units",
      // A bare URL is full-time faculty (the facets here carry no label for it).
      "Person typefull_time_faculty",
      "PersonAny",
      "Author positionAny",
    ]);
    expect(rail.textContent).toContain("Citing patentsWhich patents are counted, in every number.");
    expect(rail.textContent).toContain("PapersWhich authorships, and so which papers, are in scope.");
    expect(within(rail).getByLabelText("From patent year")).toBeTruthy();
    expect(within(rail).getByLabelText("To publication year")).toBeTruthy();
    expect((within(rail).getByLabelText("Front page or text") as HTMLInputElement).checked).toBe(true);
    expect(within(rail).getByLabelText(/Example Biotech, Inc\./)).toBeTruthy();
    // Nothing set: the reset link is disabled.
    expect(within(rail).queryByRole("link", { name: "Reset to defaults" })).toBeNull();
    for (const input of rail.querySelectorAll("input:not([type=hidden]), select")) {
      const labelled = input.closest("label") !== null || input.hasAttribute("aria-label") || input.id !== "";
      expect(labelled, input.outerHTML).toBe(true);
    }
  });

  it("no summary block: no tiles, no assignee card, no chart; the results card follows the chips", async () => {
    const v = await page();
    for (const id of ["patent-citations-tiles", "patent-citations-assignees", "patent-citations-years-chart"]) {
      expect(v.queryByTestId(id), id).toBeNull();
    }
    expect(v.queryByRole("img")).toBeNull();
    for (const gone of ["papers in scope", "By assignee", "Citing inventions by year granted"]) {
      expect(v.container.textContent, gone).not.toContain(gone);
    }
    // A bare URL's one chip is the default person type; removing it is every type (`type=any`).
    const dflt = within(v.getByTestId("patent-citations-chips")).getAllByRole("listitem");
    expect(dflt.map((li) => li.textContent)).toEqual(["Person type:Full-time faculty"]);
    expect(within(dflt[0]).getByRole("link").getAttribute("href")).toBe(`${BASE}?type=any&basis=cy`);
    cleanup();
    // Every person type and no other filter has no chips: the card is the first thing under the header.
    const any = await page({ type: "any" });
    expect(any.queryByTestId("patent-citations-chips")).toBeNull();
    // The rail's form says its Person type group was submitted, so unticking every box is every type.
    expect(
      any.getAllByTestId("patent-citations-filters")[0].querySelector('input[type="hidden"][name="type"]')?.getAttribute("value"),
    ).toBe("");
    cleanup();
    const filtered = await page({ where: "front", type: "any" });
    const chips = filtered.getByTestId("patent-citations-chips");
    // The tabs follow the chips, above the card, which is their panel.
    expect(chips.nextElementSibling).toBe(filtered.getByRole("tablist", { name: "View results by" }));
    expect(chips.nextElementSibling?.nextElementSibling).toBe(filtered.getByRole("tabpanel"));
  });

  it("the rail's Assignee checklist: open, the top names with their invention counts, the rest behind Show all", async () => {
    const v = await page({ assignee: ["Invented Holdings 12", "Not Offered LLC"] });
    const section = within(v.getAllByTestId("patent-citations-rail")[0]).getByTestId("patent-citations-assignee");
    expect(section.hasAttribute("open")).toBe(true);
    expect(section.querySelector('summary [data-slot="caret"]')?.getAttribute("class")).toContain("size-5");
    const shown = [...section.querySelectorAll("li")].filter((li) => !li.hidden).map((li) => li.textContent);
    // The ten with the most inventions, then whatever is ticked: one past the cut, one not offered at all.
    expect(shown.slice(0, 3)).toEqual(["Example Biotech, Inc.630", "Sample University120", "Invented Holdings 1100"]);
    expect(shown).toHaveLength(12);
    expect(shown.slice(10)).toEqual(["Invented Holdings 1289", "Not Offered LLC0"]);
    expect(section.textContent).toContain("Inventions");
    expect(within(section).getByRole("button", { name: "Show all 15" })).toBeTruthy();
    expect(section.textContent).toContain(
      "The 14 assignees with the most citing inventions. Names are as USPTO records them, so one company can appear under several spellings.",
    );
  });

  it("related: Guideline and policy citations beside All reports, by its current name and address, carrying the who-filters only", async () => {
    const v = await page({
      basis: "fy",
      from: "2001",
      cfrom: "2015",
      where: "front",
      assignee: "Example Biotech, Inc.",
      unit: ["dept:N1", "center:C7"],
      type: "full_time_faculty",
      person: ["abc1001", "abc1002"],
      pos: "last",
      q: "kinase",
      sort: "recent",
    });
    const related = v.getByTestId("patent-citations-related");
    expect(related.textContent).toBe("· Related: Guideline and policy citations (renamed)");
    const [path, query] = within(related).getByRole("link").getAttribute("href")!.split("?");
    expect(path).toBe("/edit/reports/policy-renamed");
    // The who-filters ride along; report 24 keeps its own defaults (its three types, 2020 or later) for the rest.
    expect(query).toBe(
      "type=full_time_faculty&unit=dept%3AN1&unit=center%3AC7&person=abc1001&person=abc1002&pos=last&level=authority&level=guideline&level=consensus&basis=cy&from=2020",
    );
    for (const gone of ["assignee", "where", "cfrom", "q=", "sort"]) expect(query, gone).not.toContain(gone);
  });

  it("tabs: three, with counts, the current one marked; fifty rows a page", async () => {
    const v = await page({ basis: "cy", page: "2" });
    const tabs = within(v.getByRole("tablist", { name: "View results by" })).getAllByRole("tab");
    expect(tabs.map((t) => t.textContent)).toEqual([
      "24,366Publications",
      "68,000Inventions",
      "2,500People",
    ]);
    expect(tabs.map((t) => t.getAttribute("aria-selected"))).toEqual(["true", "false", "false"]);
    expect(tabs.map((t) => t.getAttribute("aria-label"))).toEqual(["Publications, 24,366", "Inventions, 68,000", "People, 2,500"]);
    expect(tabs.map((t) => t.tabIndex)).toEqual([0, -1, -1]);
    expect(tabs[1].getAttribute("href")).toBe(`${BASE}?type=full_time_faculty&basis=cy&view=inventions`);
    // Page 2 of the 120 listed: rows 51 to 100 get their details.
    const asked = h.pubs.mock.calls[0][1] as { pmid: string }[];
    expect(asked).toHaveLength(50);
    expect(asked[0].pmid).toBe("10000051");
    expect(h.pubs.mock.calls[0][2]).toEqual({ inventions: true });
    expect(h.inventions).not.toHaveBeenCalled();
    const pager = v.getByTestId("patent-citations-pager");
    expect(pager.textContent).toContain("51–100 of 120");
    expect(within(pager).getByRole("link", { name: "Next" }).getAttribute("href")).toBe(`${BASE}?type=full_time_faculty&basis=cy&page=3`);
    const toolbar = v.getByTestId("patent-citations-toolbar");
    expect(within(toolbar).getByLabelText("Search title, PMID or author")).toBeTruthy();
    expect([...(within(toolbar).getByLabelText("Sort by") as HTMLSelectElement).options].map((o) => o.textContent)).toEqual([
      "Most citing inventions",
      "Most recently cited",
      "Publication year",
    ]);
  });

  it("a publication row: counts, the author with a hover card, and an expander over its citing inventions", async () => {
    const v = await page();
    const row = v.getByTestId("patent-citations-pub-row");
    expect(row.textContent).toContain("An example study of sample binding");
    expect(row.textContent).toContain("Journal of Examples · 2004 · PMID 10000001");
    expect(row.textContent).toContain("Example Person");
    expect(within(row).getByText("31")).toBeTruthy();
    expect(within(row).getByText("2024")).toBeTruthy();
    const expander = within(row).getByRole("button", { name: "31 citing inventions" });
    expect(expander.getAttribute("aria-expanded")).toBe("false");
    expect(within(row).queryByTestId("patent-citations-inventions")).toBeNull();

    fireEvent.click(expander);
    expect(within(row).getByRole("button", { name: "Hide citing inventions" }).getAttribute("aria-expanded")).toBe("true");
    const entries = within(row).getAllByTestId("patent-citations-invention");
    expect(entries.map((e) => e.textContent)).toEqual([
      "Example composition 1Example Biotech, Inc. · granted 2019 · US90000001B2 · cited in the patent's text",
      "Example composition 2Example Biotech, Inc. · granted 2021 · US90000002B2 · and 3 related patents · cited on the front page",
      "Example composition 3Ada Sample et al. · application published 2023 · US20230000003A1 · cited in the text and on the front page",
    ]);
    const link = within(entries[0]).getByRole("link");
    expect(link.getAttribute("href")).toBe("https://patents.google.com/patent/US90000001B2/en");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(within(row).getByTestId("patent-citations-inventions").textContent).toContain(
      "The newest 3 of 31 citing inventions.",
    );
  });

  it("By invention: one row per invention with its assignee, year and the papers it cites behind an expander", async () => {
    const v = await page({ basis: "cy", view: "inventions" });
    expect(h.pubs).not.toHaveBeenCalled();
    expect(h.inventions.mock.calls[0][2]).toEqual({ papers: true });
    const row = v.getByTestId("patent-citations-invention-row");
    expect(row.textContent).toContain("Example composition 1US90000001B2 · and 5 related patents");
    expect(row.textContent).toContain("Example Biotech, Inc.");
    expect(row.textContent).toContain("2019");
    const expander = within(row).getByRole("button", { name: "Show WCM papers cited (40)" });
    expect(expander.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(expander);
    expect(within(row).getAllByRole("listitem")[0].textContent).toContain(
      "An example study of sample bindingJournal of Examples · 2004 · PMID 10000001",
    );
    expect(row.textContent).toContain("The newest 1 of 40.");
    const toolbar = v.getByTestId("patent-citations-toolbar");
    expect(within(toolbar).getByLabelText("Search patent title, number or assignee")).toBeTruthy();
    expect(v.getByTestId("patent-citations-pager").textContent).toContain("1–50 of 70");
  });

  it("By person: papers cited and citing inventions per person, the CWID in mono", async () => {
    const v = await page({ basis: "cy", view: "people" });
    expect(h.personInventions.mock.calls[0][1]).toEqual(["abc1001"]);
    const row = v.getByTestId("patent-citations-person-row");
    expect([...row.children].map((c) => c.textContent)).toEqual([
      "Example Personabc1001",
      "Department of Examples",
      "Full-time faculty",
      "Weill Cornell Medicine",
      "12",
      "57",
    ]);
    expect(within(row).getByText("abc1001").className).toContain("font-mono");
    expect(within(v.getByTestId("patent-citations-toolbar")).getByLabelText("Search name or CWID")).toBeTruthy();
  });

  it("By person: each count opens that person's list in the panel, which links to the tab filtered to them", async () => {
    const fetchMock = stubLists([
      { kind: "doc", id: "15000001", title: "Example composition 1", href: "https://patents.google.com/patent/US90000001B2/en", meta: "Example Biotech, Inc. · granted 2019 · US90000001B2" },
    ]);
    const v = await page({ basis: "cy", view: "people", unit: "dept:N1", cfrom: "2015", q: "example" });
    const row = v.getByTestId("patent-citations-person-row");
    // Neither count is a link away from the page, and neither is plain text.
    expect(within(row).queryAllByRole("link")).toEqual([]);
    const papers = within(row).getByRole("button", { name: "Example Person: 12 papers cited in a patent" });
    expectTrigger(papers, "12");
    const inventions = within(row).getByRole("button", { name: "Example Person: 57 citing inventions" });
    expectTrigger(inventions, "57");

    fireEvent.click(inventions);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    // The page's who, year and patent filters and that person; not the tab or its search.
    expect(fetchMock.mock.calls[0][0]).toBe(`${API}?type=full_time_faculty&unit=dept%3AN1&person=abc1001&basis=cy&cfrom=2015&isort=recent&list=inventions&page=1`);
    let panel = v.getByTestId("bibliometrics-panel");
    expect(within(panel).getByRole("heading").textContent).toBe("Example Person: citing inventions");
    await waitFor(() => expect(within(panel).getAllByTestId("portfolio-panel-item")).toHaveLength(1));
    const patent = within(panel).getByRole("link", { name: "Example composition 1" });
    expect(patent.getAttribute("href")).toBe("https://patents.google.com/patent/US90000001B2/en");
    expect(panel.textContent).toContain("Example Biotech, Inc. · granted 2019 · US90000001B2");
    expect(within(panel).getByTestId("bibliometrics-panel-count").textContent).toBe("57 citing inventions");
    const tab = within(panel).getByTestId("bibliometrics-panel-link");
    expect(tab.textContent).toBe("Open in the Inventions tab");
    expect(tab.getAttribute("href")).toBe(`${BASE}?type=full_time_faculty&unit=dept%3AN1&person=abc1001&basis=cy&cfrom=2015&view=inventions&isort=recent`);

    // The other count replaces the list.
    fireEvent.click(papers);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(fetchMock.mock.calls[1][0]).toBe(`${API}?type=full_time_faculty&unit=dept%3AN1&person=abc1001&basis=cy&cfrom=2015&list=papers&page=1`);
    panel = v.getByTestId("bibliometrics-panel");
    expect(within(panel).getByRole("heading").textContent).toBe("Example Person: papers cited in a patent");
    const link = within(panel).getByTestId("bibliometrics-panel-link");
    expect(link.textContent).toBe("Open in the Publications tab");
    expect(link.getAttribute("href")).toBe(`${BASE}?type=full_time_faculty&unit=dept%3AN1&person=abc1001&basis=cy&cfrom=2015`);
    expect(inventions.getAttribute("aria-expanded")).toBe("false");
    expect(papers.getAttribute("aria-expanded")).toBe("true");
  });

  it("a publication row: the Inventions number, and the one in \"The newest N of M\", open every citing invention in the panel", async () => {
    const fetchMock = stubLists();
    const v = await page({ basis: "cy", where: "front" });
    const row = v.getByTestId("patent-citations-pub-row");
    expect(within(row).getAllByTestId("patent-citations-pub-inventions")).toHaveLength(1);
    expectTrigger(within(row).getByTestId("patent-citations-pub-inventions"), "31");
    fireEvent.click(within(row).getByRole("button", { name: "31 citing inventions" }));
    const triggers = within(row).getAllByTestId("patent-citations-pub-inventions");
    expect(triggers).toHaveLength(2);
    expectTrigger(triggers[1], "31");
    expect(triggers[1].parentElement!.textContent).toBe("The newest 3 of 31 citing inventions.");

    fireEvent.click(triggers[1]);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(fetchMock.mock.calls[0][0]).toBe(`${API}?type=full_time_faculty&where=front&basis=cy&list=pub-inventions&pmid=10000001&page=1`);
    const panel = v.getByTestId("bibliometrics-panel");
    expect(within(panel).getByRole("heading").textContent).toBe("Inventions citing this paper");
    expect(panel.textContent).toContain("An example study of sample binding");
  });

  it("By invention: the WCM papers number, and the one in \"The newest N of M\", open every paper in the panel", async () => {
    const fetchMock = stubLists([
      { kind: "pub", id: "10000001", title: "An example study of sample binding", journal: "Journal of Examples", year: 2004 },
    ]);
    const v = await page({ basis: "cy", view: "inventions", page: "2" });
    const row = v.getByTestId("patent-citations-invention-row");
    expect(within(row).getAllByTestId("patent-citations-invention-papers")).toHaveLength(1);
    expectTrigger(within(row).getByTestId("patent-citations-invention-papers"), "40");
    fireEvent.click(within(row).getByRole("button", { name: "Show WCM papers cited (40)" }));
    const triggers = within(row).getAllByTestId("patent-citations-invention-papers");
    expect(triggers).toHaveLength(2);
    expectTrigger(triggers[1], "40");

    fireEvent.click(triggers[0]);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    // Not the tab's page: the panel pages its own list.
    expect(fetchMock.mock.calls[0][0]).toBe(`${API}?type=full_time_faculty&basis=cy&list=invention-papers&inv=15000001&page=1`);
    const panel = v.getByTestId("bibliometrics-panel");
    expect(within(panel).getByRole("heading").textContent).toBe("WCM papers cited");
    await waitFor(() => expect(panel.textContent).toContain("Journal of Examples, 2004 · PMID 10000001"));
    expect(within(panel).getByTestId("bibliometrics-panel-count").textContent).toBe("40 papers");
  });

  it("related: Downstream reach after report 24, under the who-filters and publication years, only for a viewer who can open it", async () => {
    const query = { basis: "cy", from: "2001", cfrom: "2015", unit: "dept:N1", type: "full_time_faculty", person: "abc1001", pos: "last" };
    const closed = await page(query);
    expect(h.canReach).toHaveBeenCalledWith({ cwid: "sup0001", isSuperuser: true });
    expect(closed.queryByTestId("patent-citations-related-reach")).toBeNull();
    cleanup();

    h.canReach.mockResolvedValue(true);
    const v = await page(query);
    expect(v.getByTestId("related").textContent).toBe(
      "· Related: Guideline and policy citations (renamed)· Downstream reach (renamed)",
    );
    const [path, qs] = within(v.getByTestId("patent-citations-related-reach")).getByRole("link").getAttribute("href")!.split("?");
    expect(path).toBe("/edit/reports/reach-renamed");
    // Report 27's own defaults (stages T0 and T1) for the rest; the patent filters stay behind.
    expect(qs).toBe("type=full_time_faculty&unit=dept%3AN1&person=abc1001&pos=last&stage=T0&stage=T1&basis=cy&from=2001");
    cleanup();

    // Any publication year here is any year there, and the link opens the
    // people this page counts: full-time faculty on a bare URL, every type on `type=any`.
    const open = await page({ basis: "cy" });
    expect(within(open.getByTestId("patent-citations-related-reach")).getByRole("link").getAttribute("href")).toBe(
      "/edit/reports/reach-renamed?type=full_time_faculty&stage=T0&stage=T1&basis=cy",
    );
    cleanup();
    const any = await page({ basis: "cy", type: "any" });
    expect(within(any.getByTestId("patent-citations-related-reach")).getByRole("link").getAttribute("href")).toBe(
      "/edit/reports/reach-renamed?type=any&stage=T0&stage=T1&basis=cy",
    );
  });

  it("nothing matches: says so, by search or by filter", async () => {
    h.citations.mockResolvedValue(data({ pubs: [] }));
    h.pubs.mockResolvedValue([]);
    const v = await page({ basis: "cy", q: "nothing" });
    expect(v.getByText("No publications match the search.")).toBeTruthy();
    expect(v.getByTestId("patent-citations-pager").textContent).toContain("0 of 0");
  });

  it("person card: the name only opens the card; its button adds the person to those ticked and lands on By publication", async () => {
    const v = await page({ basis: "cy", where: "front", sort: "recent", person: "abc1002", q: "sample" });
    const pill = within(v.getByTestId("patent-citations-publications")).getByText("Example Person");
    expect(pill.closest("a")).toBeNull();
    expect(pill.closest("button")).toBeNull();
    const f = footerOf("abc1001");
    const button = within(f.getByTestId("action")).getByRole("link", { name: "Show only this person\u2019s papers" });
    const q = queryOf(button.getAttribute("href"));
    expect(button.getAttribute("href")!.split("?")[0]).toBe(BASE);
    // Added to whoever was ticked (papers by either); the other filters, the sort and the search stay.
    expect(q.getAll("person")).toEqual(["abc1002", "abc1001"]);
    expect([q.get("where"), q.get("sort"), q.get("q"), q.get("view")]).toEqual(["front", "recent", "sample", null]);
    expect(f.getByTestId("link").textContent).toBe("");
    cleanup();

    // From By person: back on By publication, the people search dropped.
    await page({ basis: "cy", view: "people", q: "exam" });
    const back = queryOf(within(footerOf("abc1001").getByTestId("action")).getByRole("link").getAttribute("href"));
    expect(back.getAll("person")).toEqual(["abc1001"]);
    expect([back.get("view"), back.get("q")]).toEqual([null, null]);
  });

  it("bibliometrics link, gate closed: asked once for the page's people, and offered for no one", async () => {
    const second = { ...PUB, pmid: "10000002", authors: [...PUB.authors, { cwid: "abc1002", name: "Sample Author", position: "first" as const }] };
    h.pubs.mockResolvedValue([PUB, second]);
    const v = await page({ basis: "cy" });
    expect(h.access).toHaveBeenCalledTimes(1);
    expect(h.access.mock.calls[0][0]).toEqual(["abc1001", "abc1002"]);
    expect(v.queryByText("Full bibliometrics report")).toBeNull();
    expect(footerOf("abc1001").queryByText("Full bibliometrics report")).toBeNull();
    cleanup();

    // By invention names no one: nobody to ask about.
    await page({ basis: "cy", view: "inventions" });
    expect(h.access.mock.calls[1][0]).toEqual([]);
  });

  it("bibliometrics link, gate open for one person: on their card and their By person row, not the other's", async () => {
    h.access.mockResolvedValue(new Set(["abc1001"]));
    const other = { ...PERSON, cwid: "abc1002", name: "Sample Author" };
    h.citations.mockResolvedValue(data({ people: [PERSON, other], facetPeople: [PERSON, other] }));
    const v = await page({ basis: "cy", view: "people" });
    expect(h.access).toHaveBeenCalledTimes(1);
    expect(h.access.mock.calls[0][0]).toEqual(["abc1001", "abc1002"]);
    const [mine, theirs] = v.getAllByTestId("patent-citations-person-row");
    expect(within(mine).getByRole("link", { name: "Full bibliometrics report" }).getAttribute("href")).toBe(
      "/edit/scholar/abc1001?attr=bibliometrics",
    );
    expect(within(theirs).queryByRole("link", { name: "Full bibliometrics report" })).toBeNull();
    const f = footerOf("abc1001");
    expect(within(f.getByTestId("link")).getByRole("link", { name: "Full bibliometrics report" }).getAttribute("href")).toBe(
      "/edit/scholar/abc1001?attr=bibliometrics",
    );
    expect(footerOf("abc1002").getByTestId("link").textContent).toBe("");
  });

  it('phone "Filters (N)": the person type default counts nothing; any other choice counts, every person type included', async () => {
    const trigger = async (query: Record<string, string | string[]>) => {
      const v = await page({ basis: "cy", ...query });
      const text = v.getByTestId("patent-citations-filters-sheet-trigger").textContent;
      cleanup();
      return text;
    };
    // No `type` is full-time faculty: its chip is on the page, and is not a change.
    expect(await trigger({})).toBe("Filters");
    expect(await trigger({ type: "full_time_faculty" })).toBe("Filters");
    expect(await trigger({ type: "any" })).toBe("Filters (1)");
    expect(await trigger({ type: "postdoc" })).toBe("Filters (1)");
    expect(await trigger({ type: ["full_time_faculty", "postdoc"] })).toBe("Filters (2)");
    expect(await trigger({ unit: "dept:N1" })).toBe("Filters (1)");
    // Centers alone open on every person type: that is the default there, and full-time faculty a choice.
    expect(await trigger({ unit: "center:C7" })).toBe("Filters (1)");
    expect(await trigger({ unit: "center:C7", type: "full_time_faculty" })).toBe("Filters (2)");
    expect(await trigger({ unit: ["center:C7", "dept:N1"] })).toBe("Filters (2)");
  });

  it("chips: one removable chip per ticked person, by name; an unnamed CWID is marked and in mono", async () => {
    const others = ["abc1002", "abc1003", "abc1004"].map((cwid, i) => ({ ...PERSON, cwid, name: `Sample Author ${i + 2}` }));
    h.citations.mockResolvedValue(data({ facetPeople: [PERSON, ...others] }));
    const v = await page({ basis: "cy", person: ["abc1001", "abc1002", "abc1003", "abc1004", "zzz9999"] });
    const chips = within(v.getByTestId("patent-citations-chips"))
      .getAllByRole("listitem")
      .filter((li) => li.textContent!.startsWith("Person:"));
    expect(chips.map((li) => li.textContent)).toEqual([
      "Person:Example Person",
      "Person:Sample Author 2",
      "Person:Sample Author 3",
      "Person:Sample Author 4",
      "Person:Unknown personzzz9999",
    ]);
    const remove = queryOf(within(chips[0]).getByRole("link", { name: "Remove Person: Example Person" }).getAttribute("href"));
    expect(remove.getAll("person")).toEqual(["abc1002", "abc1003", "abc1004", "zzz9999"]);
    expect(within(chips[4]).getByText("zzz9999").className).toContain("font-mono");
  });

  it("a picked person the person type filter leaves out is named, with a link to every person type; no note otherwise", async () => {
    // Everyone picked is of a ticked type: nothing to say.
    const none = await page({ basis: "cy", person: "abc1001" });
    expect(h.outside.mock.calls[0][0]).toMatchObject({ people: ["abc1001"], types: ["full_time_faculty"] });
    expect(none.queryByTestId("patent-citations-person-outside")).toBeNull();
    cleanup();
    const others = [2, 3, 4, 5, 6, 7].map((i) => ({ ...PERSON, cwid: `abc100${i}`, name: `Example Postdoc ${i}` }));
    h.citations.mockResolvedValue(data({ facetPeople: [PERSON, ...others] }));
    // One left out, and one no name resolves for: never a bare CWID.
    h.outside.mockResolvedValue(["abc1002", "zzz9999"]);
    const v = await page({ basis: "cy", person: ["abc1001", "abc1002", "zzz9999"] });
    const note = v.getByTestId("patent-citations-person-outside");
    expect(note.textContent).toBe(
      "Only picked people who are of the ticked person types are counted. Left out: Example Postdoc 2, Unknown person. Include every person type",
    );
    const any = queryOf(within(note).getByRole("link", { name: "Include every person type" }).getAttribute("href"));
    expect(any.getAll("type")).toEqual(["any"]);
    expect(any.getAll("person")).toEqual(["abc1001", "abc1002", "zzz9999"]);
    cleanup();
    // Many left out: the first five by name, the rest counted.
    h.citations.mockResolvedValue(data({ facetPeople: [PERSON, ...others] }));
    h.outside.mockResolvedValue(others.map((o) => o.cwid));
    const many = await page({ basis: "cy", person: others.map((o) => o.cwid) });
    expect(many.getByTestId("patent-citations-person-outside").textContent).toContain(
      "Left out: Example Postdoc 2, Example Postdoc 3, Example Postdoc 4, Example Postdoc 5, Example Postdoc 6 and 1 more.",
    );
  });
});
