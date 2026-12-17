/**
 * @vitest-environment jsdom
 *
 * `/edit/scholar/[cwid]/translational-portfolio`: the gate's verdicts (login
 * redirect carrying the URL, one 404 for a refusal), the header (the scholar's
 * name as the h1, the CWID in monospace, the link back to the report under its
 * filters), and the body: a count per stage, each a link to the list it
 * counts, squares per paper or stacked bars past the threshold with the
 * counts in a table, the list's stage filter and paging, the area card, and no
 * percentage anywhere. The gate and loader are mocked (their rules are
 * `translational-portfolio-scholar.test.ts`); fixtures are invented.
 */
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  access: vi.fn(),
  data: vi.fn(),
  reach: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error("__NOT_FOUND__");
  }),
  redirect: vi.fn((url: string) => {
    throw new Error(`__REDIRECT__:${url}`);
  }),
}));

vi.mock("next/navigation", () => ({ notFound: h.notFound, redirect: h.redirect }));
vi.mock("@/lib/db", () => ({ db: { read: {}, write: {} }, prisma: {} }));
vi.mock("@/components/edit/console-shell", () => ({
  ConsoleShell: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="shell">{children}</div>
  ),
}));
vi.mock("@/lib/edit/report-meta", () => ({
  reportMetaFor: async () => ({
    key: "26",
    slug: "translational-portfolio",
    name: "Translational portfolio",
    summary: "",
    descriptionHtml: null,
  }),
}));
vi.mock("@/lib/edit/translational-portfolio-report", async (actual) => ({
  ...(await actual<typeof import("@/lib/edit/translational-portfolio-report")>()),
  loadPortfolioChoices: async () => ({
    facets: {},
    labels: new Map([["dept:N1", "Department of Examples"]]),
    areas: [],
  }),
}));
vi.mock("@/lib/edit/downstream-reach-entry", () => ({ loadPortfolioReachTile: h.reach }));
vi.mock("@/lib/edit/translational-portfolio-scholar", async (actual) => ({
  ...(await actual<typeof import("@/lib/edit/translational-portfolio-scholar")>()),
  resolveScholarPortfolioAccess: h.access,
  loadScholarPortfolio: h.data,
}));

import Page from "@/app/edit/scholar/[cwid]/translational-portfolio/page";
import { scholarPortfolioXlsxHref } from "@/components/edit/reports/translational-portfolio-scholar-body";
import {
  parseScholarPortfolioParams,
  type ScholarPaper,
  type ScholarPortfolio,
} from "@/lib/edit/translational-portfolio-scholar";
import { resolveSuspense } from "@/tests/util/resolve-suspense";

const SCHOLAR = {
  cwid: "abc1234",
  name: "Example Person, MD, PhD",
  preferredName: "Example Person",
  title: "Professor of Examples",
  department: "Examples",
  slug: "example-person",
};
const BASE = "/edit/scholar/abc1234/translational-portfolio";

const paper = (
  i: number,
  year: number,
  stage: ScholarPaper["stage"],
  role: ScholarPaper["role"] = "First",
  reach: Partial<ScholarPaper["reach"]> = {},
): ScholarPaper => ({
  pmid: String(90000 + i),
  title: `Example paper ${i}`,
  journal: "Journal of Examples",
  year,
  role,
  stage,
  areas: [],
  reach: { policy: 0, trial: 0, clinical: 0, patent: 0, review: 0, ...reach },
});
// 2021: 2 T0, 1 none; 2022: 1 T2 (senior), 1 T3-4 (middle).
const PAPERS = [
  paper(5, 2022, "T2", "Senior"),
  paper(4, 2022, "T3-4", "Middle"),
  paper(3, 2021, "T0"),
  paper(2, 2021, "T0"),
  paper(1, 2021, null),
];
const DATA: ScholarPortfolio = {
  papers: PAPERS,
  areaChoices: [{ id: "area_a", label: "Example area", n: 3 }],
  areaLabels: { area_a: "Example area" },
  areas: [
    {
      id: "area_a",
      label: "Example area",
      description: "What the example area studies.",
      n: 3,
      counts: { T0: 2, T1: 0, T2: 1, "T3-4": 0, none: 0 },
    },
  ],
  grants: [
    {
      key: "R01CA000001",
      title: "An example award",
      funder: "NCI",
      awardNumber: "5 R01 CA000001-03",
      start: "2021-04-01",
      end: "2026-03-31",
      years: [2021, 2022],
      people: [{ cwid: "abc1234", role: "PI" }],
      deptCodes: [],
      areas: [],
      stage: "T1",
    },
  ],
  trials: [
    {
      key: "NCT00000001",
      protocolNumber: "P-1",
      nct: "NCT00000001",
      title: "An example trial",
      trialPhase: "Phase 2",
      stage: "T2",
      status: "OPEN TO ACCRUAL",
      startYear: 2022,
      endYear: null,
      years: [2022],
      people: [{ cwid: "abc1234", role: "Principal Investigator" }],
      deptCodes: [],
      areas: [],
    },
  ],
};

async function open(query: Record<string, string | string[]> = { from: "2021", to: "2022" }) {
  const tree = await Page({
    params: Promise.resolve({ cwid: "abc1234" }),
    searchParams: Promise.resolve(query),
  });
  return render((await resolveSuspense(tree)) as React.ReactElement).container;
}

beforeEach(() => {
  vi.clearAllMocks();
  h.access.mockResolvedValue({
    kind: "ok",
    session: { cwid: "view001", isSuperuser: false },
    scholar: SCHOLAR,
  });
  h.data.mockResolvedValue(DATA);
  h.reach.mockResolvedValue(null);
});
afterEach(cleanup);

/** The link back (`r`) rides on every page link; these tests check the page's own scope. */
const R_PARAM = /&r=[^#]*/;
const noR = (href: string | null) => (href ?? "").replace(R_PARAM, "");

describe("the gate", () => {
  it("sends a visitor with no session to the login, returning to this exact URL", async () => {
    h.access.mockResolvedValue({ kind: "login" });
    await expect(open({ from: "2021", area: "area_a" })).rejects.toThrow(
      `__REDIRECT__:/api/auth/saml/login?return=${encodeURIComponent(`${BASE}?from=2021&area=area_a`)}`,
    );
    expect(h.data).not.toHaveBeenCalled();
  });

  it("404s a refused viewer or an unknown scholar, before loading anything", async () => {
    h.access.mockResolvedValue({ kind: "denied" });
    await expect(open()).rejects.toThrow("__NOT_FOUND__");
    expect(h.access).toHaveBeenCalledWith("abc1234", expect.any(String));
    expect(h.data).not.toHaveBeenCalled();
  });
});

describe("the header", () => {
  it("is the scholar's published name as the one h1, then title · department, the CWID in monospace and the profile", async () => {
    const c = await open();
    const h1s = c.querySelectorAll("h1");
    expect(h1s).toHaveLength(1);
    expect(h1s[0].textContent).toBe("Example Person, MD, PhD");
    expect(c.textContent).toContain("Professor of Examples · Examples");
    const id = within(c).getByTestId("portfolio-cwid");
    expect(id.textContent).toBe("abc1234");
    expect(id.className).toContain("font-mono");
    expect(within(c).getByRole("link", { name: "Open profile" }).getAttribute("href")).toBe(
      "/example-person",
    );
  });

  it("links back to the report under the filters it came with, named for the unit", async () => {
    const c = await open({
      unit: "dept:N1",
      from: "2021",
      to: "2022",
      area: "area_a",
      inst: "INST1",
      authorship: "all",
      stage: "T0",
    });
    const back = within(c).getByTestId("portfolio-back");
    expect(back.textContent).toContain("Back to Department of Examples");
    expect(back.getAttribute("href")).toBe(
      "/edit/reports/translational-portfolio?unit=dept%3AN1&type=full_time_faculty&from=2021&to=2022&area=area_a&inst=INST1",
    );
    cleanup();
    expect(within(await open()).getByTestId("portfolio-back").textContent).toContain(
      "Back to Translational portfolio",
    );
  });

  it("offers the spreadsheet for this scholar under the page's filters", async () => {
    const c = await open({ from: "2021", to: "2022", authorship: "all" });
    expect(within(c).getByTestId("portfolio-download")).toBeTruthy();
    const p = parseScholarPortfolioParams(
      new URLSearchParams("from=2021&to=2022&authorship=all&stage=T0&page=3"),
    );
    expect(scholarPortfolioXlsxHref("abc1234", p)).toBe(
      "/api/edit/reports/translational-portfolio-scholar?cwid=abc1234&from=2021&to=2022&authorship=all&stage=T0",
    );
  });
});

describe("the body", () => {
  it("counts each stage in the one stage key, No stage included, and each button filters the list", async () => {
    const c = await open();
    const key = within(c).getByTestId("scholar-portfolio-stage-key");
    expect(c.querySelectorAll('[role="group"][aria-label="Filter by stage"]')).toHaveLength(1);
    const btn = (k: string) => within(key).getByTestId(`scholar-portfolio-stage-key-${k}`);
    expect(["T0", "T1", "T2", "T3-4", "none"].map((k) => btn(k).textContent)).toEqual(["T02", "T1–", "T21", "T3–41", "No stage1"]);
    const submits = (b: HTMLElement) =>
      new URLSearchParams([...b.closest("form")!.querySelectorAll<HTMLInputElement>('input[type="hidden"]')].map((i) => [i.name, i.value]));
    expect(btn("T0").closest("form")!.getAttribute("action")).toBe(BASE);
    expect(btn("T0").getAttribute("aria-label")).toBe("T0 Basic research, 2 papers. Add it to the selection.");
    expect(submits(btn("T0")).getAll("stage")).toEqual(["T0"]);
    expect(submits(btn("none")).getAll("stage")).toEqual(["none"]);
    // A strip of the five papers under the key; no tiles, no percentages.
    expect(within(c).getByTestId("scholar-portfolio-strip").getAttribute("aria-label")).toBe(
      "5 publications: T0 2, T1 0, T2 1, T3–4 1, No stage 1",
    );
    expect(within(c).queryAllByTestId("summary-tile")).toHaveLength(0);
    expect(within(c).queryByTestId("scholar-portfolio-stage-filter")).toBeNull();
    expect(c.textContent).not.toMatch(/\d%/);
  });

  it("names each paper's research areas on its row, each a link that narrows the page to that area", async () => {
    h.data.mockResolvedValue({
      ...DATA,
      papers: [{ ...PAPERS[0], areas: ["area_a", "area_b"] }, PAPERS[1]],
      areaLabels: { area_a: "Example area", area_b: "Another area" },
    });
    const rows = within(await open()).getAllByTestId("scholar-portfolio-paper");
    const line = within(rows[0]).getByTestId("paper-areas");
    expect(line.textContent).toBe("Example area · Another area");
    expect([...line.querySelectorAll("a")].map((a) => new URLSearchParams(a.getAttribute("href")!.split("?")[1].split("#")[0]).getAll("area"))).toEqual([["area_a"], ["area_b"]]);
    expect(within(rows[1]).queryByTestId("paper-areas")).toBeNull();
  });

  it("puts the filter chips and About this page under the header, and no How to read this", async () => {
    const c = await open();
    const chips = [...within(c).getByTestId("scholar-portfolio-scope-line").querySelectorAll("li")];
    expect(chips.map((li) => li.textContent)).toEqual(["Published:2021 to 2022", "Authorship:First or senior author"]);
    const about = within(c).getByTestId("scholar-portfolio-about");
    expect(about.textContent).toContain("not for comparing people");
    expect(about.textContent).toContain("No stage: No stage is shown when the model is unsure");
    expect(c.textContent).not.toContain("How to read this");
    expect(c.textContent).not.toContain("Stages assigned by ReCiterAI");
  });

  it("shows a chip per filter that narrows, each removing only its own filter", async () => {
    const c = await open({ from: "2021", to: "2022", area: "area_a", stage: "T0" });
    const line = within(c).getByTestId("scholar-portfolio-scope-line");
    const chips = [...line.querySelectorAll("li")];
    expect(chips.map((li) => li.textContent)).toEqual([
      "Published:2021 to 2022",
      "Research area:Example area",
      "Authorship:First or senior author",
    ]);
    // No chip for the scholar: the header names them.
    expect(line.textContent).not.toContain("abc1234");
    const removed = (i: number) => {
      const a = chips[i].querySelector("a");
      return a ? new URLSearchParams(noR(a.getAttribute("href")).split("?")[1]) : null;
    };
    // Narrowed years go back to the default range; areas, authorship and the stage stay.
    const years = removed(0)!;
    expect(years.get("from")).toBe("2020");
    expect(years.get("to")).toBe(String(new Date().getUTCFullYear()));
    expect(years.getAll("area")).toEqual(["area_a"]);
    expect(years.getAll("stage")).toEqual(["T0"]);
    expect(removed(1)!.getAll("area")).toEqual([]);
    expect(removed(1)!.get("from")).toBe("2021");
    // The default authorship narrows, so it comes off to every author position.
    expect(removed(2)!.get("authorship")).toBe("all");
    expect(removed(2)!.getAll("area")).toEqual(["area_a"]);
  });

  it("greys the default years and drops the authorship chip at every author position", async () => {
    const y = new Date().getUTCFullYear();
    const c = await open({ from: "2020", to: String(y), authorship: "all" });
    const chips = [...within(c).getByTestId("scholar-portfolio-scope-line").querySelectorAll("li")];
    expect(chips.map((li) => li.textContent)).toEqual(["Published:2020 or later"]);
    expect(chips[0].querySelector("a")).toBeNull();
  });

  it("takes several stages, No stage among them, and says how many papers the selection keeps", async () => {
    const c = await open({ from: "2021", to: "2022", stage: ["T0", "none"] });
    expect(within(c).getAllByTestId("scholar-portfolio-paper")).toHaveLength(3);
    expect(within(c).getByTestId("scholar-portfolio-range").textContent).toContain("3 of 5 with the current focus (T0 + No stage).");
    expect(within(c).getByTestId("scholar-portfolio-stage-key-note").textContent).toBe("T0 + No stage selected");
  });

  it("filters the list to a stage, or to the papers without one", async () => {
    const t0 = await open({ from: "2021", to: "2022", stage: "T0" });
    expect(
      within(t0)
        .getAllByTestId("scholar-portfolio-paper")
        .map((li) => li.textContent?.match(/Example paper \d/)?.[0]),
    ).toEqual(["Example paper 3", "Example paper 2"]);
    cleanup();
    const none = await open({ from: "2021", to: "2022", stage: "none" });
    const rows = within(none).getAllByTestId("scholar-portfolio-paper");
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain("No stage");
    expect(within(none).queryByTestId("scholar-portfolio-unstaged")).toBeNull();
  });

  it("shows each paper's title (opens the publication modal), journal, year, role, PMID with its copy icon and a stage badge that focuses the stage", async () => {
    const c = await open();
    const [first, second] = within(c).getAllByTestId("scholar-portfolio-paper");
    expect(first.textContent).toContain("Journal of Examples");
    expect(first.textContent).toContain("Senior author");
    expect(second.textContent).toContain("Middle author");
    expect(within(first).getByRole("link", { name: "90005" }).getAttribute("href")).toBe(
      "https://pubmed.ncbi.nlm.nih.gov/90005/",
    );
    expect(within(first).getByRole("button", { name: "Copy PMID" })).toBeTruthy();
    expect(within(first).getByTestId("bibliometrics-title-90005").getAttribute("aria-haspopup")).toBe("dialog");
    expect(first.textContent).toContain("Clinical efficacy");
    const badge = within(first).getByTestId("paper-stage");
    expect(badge.getAttribute("aria-label")).toMatch(/^Focus the page on /);
    expect(noR(badge.getAttribute("href"))).toMatch(/[?&]stage=[^&#]+#p-pubs$/);
    expect(within(c).queryByTestId("scholar-portfolio-unstaged")).toBeNull();
  });

  it("gives a paper with downstream citations Report 27's count chips, each listing its documents in the row (K5)", async () => {
    h.data.mockResolvedValue({
      ...DATA,
      papers: [paper(5, 2022, "T2", "Senior", { policy: 2, clinical: 1 }), ...PAPERS.slice(1)],
    });
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ groups: [{ type: "clinical", total: 1, docs: [] }] }),
    }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const c = await open();
      const [first, second] = within(c).getAllByTestId("scholar-portfolio-paper");
      // The chips are labelled: they are what cites the paper.
      expect(within(first).getByTestId("scholar-portfolio-paper-reach").textContent).toMatch(/^Cited in/);
      expect(within(second).queryByTestId("scholar-portfolio-paper-reach")).toBeNull();
      // Report 27's type order: guidelines and policy before clinical studies.
      expect(within(first).getAllByRole("button", { expanded: false }).map((b) => b.textContent)).toEqual([
        "2 guidelines and policy",
        "1 clinical study",
      ]);
      fireEvent.click(within(first).getByTestId("downstream-reach-chip-clinical"));
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/edit/bibliometrics?cwid=abc1234&part=paper-docs&pmid=90005&only=clinical",
        expect.anything(),
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("draws the reach line from report 27 for this scholar, years and areas, and not with every author position (K3)", async () => {
    h.reach.mockResolvedValue({ cited: 9, total: 27, citedHref: "/r27?grp=reach", totalHref: "/r27?show=all", openHref: "/r27" });
    const c = await open({ from: "2021", to: "2022", area: "area_a" });
    const [want, session] = h.reach.mock.calls[0];
    expect(want).toMatchObject({ cwid: "abc1234", from: 2021, to: 2022, areas: ["area_a"], units: [], stages: [] });
    expect(session).toMatchObject({ cwid: "view001" });
    const line = within(c).getByTestId("scholar-portfolio-reach");
    expect(line.textContent).toBe(
      "T0 and T1 papers cited by guidelines and policy, registered trials, patents or clinical studies: 9 of 27 · Open in the Downstream reach report",
    );
    expect(within(line).getByTestId("scholar-portfolio-reach-cited").getAttribute("href")).toBe("/r27?grp=reach");
    expect(within(line).getByTestId("scholar-portfolio-reach-total").getAttribute("href")).toBe("/r27?show=all");
    expect(within(line).getByTestId("scholar-portfolio-reach-open").getAttribute("href")).toBe("/r27");
    cleanup();
    h.reach.mockClear();
    const all = await open({ from: "2021", to: "2022", authorship: "all" });
    expect(h.reach).not.toHaveBeenCalled();
    expect(within(all).queryByTestId("scholar-portfolio-reach")).toBeNull();
  });

  it("pages the list 25 at a time", async () => {
    h.data.mockResolvedValue({
      ...DATA,
      papers: Array.from({ length: 30 }, (_, i) => paper(i, 2022, "T1")),
    });
    const p1 = await open();
    expect(within(p1).getAllByTestId("scholar-portfolio-paper")).toHaveLength(25);
    expect(within(p1).getByTestId("scholar-portfolio-range").textContent).toContain(
      "1 to 25 of 30",
    );
    expect(noR(within(p1).getByRole("link", { name: "Next" }).getAttribute("href"))).toBe(
      `${BASE}?from=2021&to=2022&page=2#p-pubs`,
    );
    cleanup();
    const p2 = await open({ from: "2021", to: "2022", page: "2" });
    expect(within(p2).getAllByTestId("scholar-portfolio-paper")).toHaveLength(5);
  });

  it("draws a row per year, oldest first, one square per paper in stage order, with the counts in a table and each year a link to it", async () => {
    const c = await open();
    const chart = within(c).getByTestId("scholar-portfolio-years");
    const rows = within(chart).getAllByTestId("year-squares");
    expect(rows.map((r) => r.children.length)).toEqual([3, 2]);
    // T0 first, No stage last.
    expect(within(rows[0]).getAllByTestId("year-square").map((a) => a.getAttribute("aria-label")?.match(/\(2021, (.+)\)/)?.[1])).toEqual([
      "T0 Basic research",
      "T0 Basic research",
      "No stage",
    ]);
    // A square opens the publication modal, as a title does.
    expect(within(rows[0]).getAllByTestId("year-square")[0].getAttribute("aria-haspopup")).toBe("dialog");
    const table = within(c).getByTestId("scholar-portfolio-years-table");
    expect(
      [...table.querySelectorAll("tbody tr")].map((tr) =>
        [...tr.children].map((x) => x.textContent),
      ),
    ).toEqual([
      ["2021", "2", "0", "0", "0", "1", "3"],
      ["2022", "0", "0", "1", "1", "0", "2"],
    ]);
    const year = within(chart).getAllByTestId("year-label")[0];
    expect(noR(year.getAttribute("href"))).toBe(`${BASE}?from=2021&to=2021`);
    expect(year.getAttribute("aria-label")).toBe("2021: 3 publications. Narrow the page to 2021.");
  });

  it("clears a narrowed year from its own label", async () => {
    const c = await open({ from: "2021", to: "2021" });
    const year = within(within(c).getByTestId("scholar-portfolio-years")).getByTestId("year-label");
    expect(year.getAttribute("aria-current")).toBe("true");
    expect(year.getAttribute("aria-label")).toBe("2021: 3 publications. Show every year again.");
    expect(noR(year.getAttribute("href"))).not.toContain("from=2021&to=2021");
  });

  it("lists the areas with a definition card trigger, a count that narrows the page, and a stage strip", async () => {
    const c = await open();
    const row = within(c).getByTestId("scholar-portfolio-area");
    expect(within(row).getByTestId("area-term").textContent).toBe("Example area");
    expect(
      within(row)
        .getByRole("link", { name: "3 papers in Example area. Show only this area." })
        .getAttribute("href")?.replace(R_PARAM, ""),
    ).toBe(`${BASE}?from=2021&to=2022&area=area_a#p-pubs`);
    // A square per paper, one link per stage's run that focuses the stage.
    const runs = within(row).getAllByTestId("area-stage-run");
    expect(runs.map((a) => [a.getAttribute("aria-label"), a.children.length])).toEqual([
      ["Example area: 2 T0 papers. Focus T0.", 2],
      ["Example area: 1 T2 papers. Focus T2.", 1],
    ]);
    expect(noR(runs[1].getAttribute("href"))).toBe(`${BASE}?from=2021&to=2022&stage=T2#p-areas`);
    expect(row.textContent).not.toContain("Runs T0");
  });

  it("shows the top 5 areas and folds the rest", async () => {
    const areas = Array.from({ length: 7 }, (_, i) => ({ ...DATA.areas[0], id: `area_${i}`, label: `Area ${i}` }));
    h.data.mockResolvedValue({ ...DATA, areas });
    const c = await open();
    const more = within(c).getByTestId("scholar-portfolio-more-areas");
    expect(more.querySelector("summary")!.textContent).toContain("Show 2 more areas");
    expect(within(more).getAllByTestId("scholar-portfolio-area")).toHaveLength(2);
    expect(within(c).getAllByTestId("scholar-portfolio-area")).toHaveLength(7);
  });

  it("narrows to a year or an area and keeps the stage selection", async () => {
    const c = await open({ from: "2021", to: "2022", stage: "T0", authorship: "all" });
    const year = within(within(c).getByTestId("scholar-portfolio-years")).getAllByTestId(
      "year-label",
    )[0];
    expect(noR(year.getAttribute("href"))).toBe(`${BASE}?from=2021&to=2021&authorship=all&stage=T0`);
    const row = within(c).getByTestId("scholar-portfolio-area");
    expect(
      within(row)
        .getByRole("link", { name: "3 papers in Example area. Show only this area." })
        .getAttribute("href")?.replace(R_PARAM, ""),
    ).toBe(`${BASE}?from=2021&to=2022&area=area_a&authorship=all&stage=T0#p-pubs`);
  });

  it("keeps the rail's authorship toggle, areas and the report's filters in its form", async () => {
    const c = await open({
      unit: "dept:N1",
      inst: "INST1",
      from: "2021",
      to: "2022",
      authorship: "all",
    });
    const form = within(c).getAllByTestId("scholar-portfolio-filters")[0];
    expect((within(form).getByTestId("scholar-portfolio-middle") as HTMLInputElement).checked).toBe(
      true,
    );
    const hidden = [...form.querySelectorAll('input[type="hidden"]')].map(
      (i) => `${i.getAttribute("name")}=${i.getAttribute("value")}`,
    );
    // The report's filters ride in one `r`, apart from the page's own.
    expect(hidden).toEqual(["r=unit=dept%3AN1&type=full_time_faculty&from=2021&to=2022&inst=INST1"]);
    expect(form.textContent).toContain("Include middle-author papers");
  });
});

describe("the research area card", () => {
  it("opens on a tap or click with the area's description, count and page, and a bare name renders", async () => {
    const { AreaTerm } =
      await import("@/components/edit/reports/translational-portfolio-scholar-client");
    const { fireEvent } = await import("@testing-library/react");
    const c = render(
      <AreaTerm
        label="Example area"
        description="What the example area studies."
        count={3}
        countNote="of these papers score 0.3 or higher in this area."
        href="/topics/area_a"
      />,
    ).baseElement;
    const trigger = within(c).getByTestId("area-term");
    expect(trigger.textContent).toBe("Example area");
    expect(within(c).queryByTestId("area-card")).toBeNull();
    fireEvent.click(trigger);
    const card = within(c).getByTestId("area-card");
    expect(card.textContent).toContain("What the example area studies.");
    expect(card.textContent).toContain("3 of these papers score 0.3 or higher in this area.");
    expect(
      within(card).getByRole("link", { name: "Open the Example area page" }).getAttribute("href"),
    ).toBe("/topics/area_a");
  });

  it("makes the name a link that narrows the page to the area when given one, like its checkbox", async () => {
    const { AreaTerm } = await import("@/components/edit/reports/translational-portfolio-scholar-client");
    const c = render(
      <AreaTerm label="Example area" description={null} count={3} countNote="of these papers." href="/topics/area_a" filterHref="/p?area=area_a#p-pubs" />,
    ).baseElement;
    const name = within(c).getByTestId("area-term");
    expect([name.tagName, name.getAttribute("href"), name.getAttribute("aria-label")]).toEqual(["A", "/p?area=area_a#p-pubs", "Example area. Show only this area."]);
  });
});

describe("funding and clinical trials", () => {
  it("lists this scholar's awards and trials with role, years, identifiers and stage", async () => {
    const c = await open();
    const section = within(c).getByTestId("scholar-portfolio-funding");
    expect(section.querySelector("h2")!.textContent).toBe("Funding and clinical trials");
    const grants = within(c).getByTestId("scholar-portfolio-grants");
    // Folded: a summary line whose button opens the list in the side panel; the list itself prints only.
    // The fixture's award has a stage, so spec L is on: no "stages appear here" line.
    expect(grants.textContent).not.toContain("stages appear here");
    fireEvent.click(within(grants).getByTestId("scholar-portfolio-grants-open"));
    const panel = within(document.body).getByTestId("bibliometrics-panel");
    expect(panel.querySelector("h2")!.textContent).toMatch(/: awards$/);
    // The list is one scholar's: their headshot (or its initials fallback) leads the header.
    expect(panel.querySelector("[data-headshot-state]")).toBeTruthy();
    const item = within(panel).getByTestId("portfolio-panel-item");
    expect(item.textContent).toContain("Award 5 R01 CA000001-03".replace("Award ", ""));
    expect(item.textContent).toContain("PI");
    const g = within(grants).getByTestId("scholar-portfolio-grant");
    expect(g.parentElement!.parentElement!.className).toContain("print:block");
    expect(g.textContent).toContain("PI·2021–2026");
    expect(g.textContent).toContain("Award 5 R01 CA000001-03");
    expect(c.textContent).not.toMatch(/not yet assigned|no translational stage yet|no stage yet/i);
    expect(c.textContent).toContain("A grant's stage comes from ReciterAI's reading of its abstract; grants with only a title have no stage.");

    const trials = within(c).getByTestId("scholar-portfolio-trials");
    const t = within(trials).getByTestId("scholar-portfolio-trial");
    expect(t.textContent).toContain("Phase 2·Principal investigator·2022–·Open to accrual");
    expect(within(t).getByRole("link", { name: "NCT00000001" }).getAttribute("href")).toBe("https://clinicaltrials.gov/study/NCT00000001");
    // The scholar rows' counts on the report land here.
    expect(section.id).toBe("funding");
    expect(trials.id).toBe("trials");
    expect(trials.querySelector("p")!.textContent).toMatch(/^1 clinical trial · .+ · 2022– · Phase 2/);
  });

  it("says when there are none", async () => {
    h.data.mockResolvedValue({ ...DATA, grants: [], trials: [] });
    const c = await open();
    expect(within(c).getByTestId("scholar-portfolio-grants").textContent).toContain("No awards in these years.");
    expect(within(c).getByTestId("scholar-portfolio-trials").textContent).toContain("No clinical trials in these years.");
  });
});

describe("trial stages on the scholar page", () => {
  it("tags a trial with the stage from its trial phase, and an unphased one with No stage", async () => {
    const t = within(await open()).getByTestId("scholar-portfolio-trial");
    expect(t.textContent).toContain("T2");
    expect(t.textContent).not.toContain("Stage not yet assigned");
    cleanup();
    h.data.mockResolvedValue({ ...DATA, trials: [{ ...DATA.trials[0], stage: null, trialPhase: "Not applicable" }] });
    expect(within(await open()).getByTestId("scholar-portfolio-trial").textContent).toContain("No stage");
  });
});

describe("grant stages on the scholar page", () => {
  it("shows no grant stage until one of the scholar's awards has one (spec L)", async () => {
    h.data.mockResolvedValue({ ...DATA, grants: [{ ...DATA.grants[0], stage: null }] });
    const off = within(await open()).getByTestId("scholar-portfolio-grants");
    expect(off.textContent).toContain("1 award · stages appear here when grant staging ships");
    expect(within(off).getByTestId("scholar-portfolio-grant").textContent).not.toContain("No stage");
    expect(within(off).queryByTestId("scholar-portfolio-grant-stages")).toBeNull();
  });

  it("once an award has a stage, tags each award and counts them by stage, each count opening its awards (spec L)", async () => {
    h.data.mockResolvedValue({ ...DATA, grants: [DATA.grants[0], { ...DATA.grants[0], key: "R01CA000002", title: "An unstaged award", stage: null }] });
    const c = await open();
    const grants = within(c).getByTestId("scholar-portfolio-grants");
    expect(within(grants).getByTestId("scholar-portfolio-grants-open").getAttribute("aria-label")).toBe("Show the list: 2 awards");
    const [staged, bare] = within(grants).getAllByTestId("scholar-portfolio-grant");
    expect(staged.textContent).toContain("T1Early clinical research");
    expect(bare.textContent).toContain("No stage");
    const chips = within(grants).getByTestId("scholar-portfolio-grant-stages");
    expect(chips.textContent).toBe("T1 1No stage 1");
    fireEvent.click(within(chips).getByTestId("scholar-portfolio-grant-stage-T1"));
    const panel = within(document.body).getByTestId("bibliometrics-panel");
    expect(panel.querySelector("h2")!.textContent).toMatch(/: T1 awards$/);
    const item = within(panel).getByTestId("portfolio-panel-item");
    expect(item.textContent).toContain("An example award");
    // The panel row carries the grant's stage.
    expect(item.textContent).toContain("T1");
  });
});

describe("the T0 split (staff only)", () => {
  // 2021's two T0 papers: one Animal models, one Mechanism and discovery.
  const SPLIT: ScholarPortfolio = {
    ...DATA,
    papers: PAPERS.map((x) => (x.stage === "T0" ? { ...x, part: x.pmid === "90003" ? ("animal" as const) : ("mech" as const) } : { ...x, part: null })),
  };
  afterEach(() => vi.unstubAllEnvs());

  it("is off without the flag: the loader is asked for no parts and the page shows none", async () => {
    const c = await open();
    expect(h.data.mock.calls[0][2]).toBe(false);
    expect(within(c).queryByTestId("scholar-portfolio-t0-parts")).toBeNull();
  });

  it("is never shown to a partner sign-in, even with the flag on", async () => {
    vi.stubEnv("REPORT_T0_SUBSTAGE", "on");
    h.access.mockResolvedValue({ kind: "ok", session: { cwid: "abc1@cornell.edu", isSuperuser: false }, scholar: SCHOLAR });
    const c = await open();
    expect(h.data.mock.calls[0][2]).toBe(false);
    expect(within(c).queryByTestId("scholar-portfolio-t0-parts")).toBeNull();
  });

  it("counts T0's two parts under the strip, each opening its list, and tags each T0 paper with its part", async () => {
    vi.stubEnv("REPORT_T0_SUBSTAGE", "on");
    h.data.mockResolvedValue(SPLIT);
    const c = await open();
    expect(h.data.mock.calls[0][2]).toBe(true);
    const mech = within(c).getByTestId("scholar-portfolio-t0-part-mech");
    const animal = within(c).getByTestId("scholar-portfolio-t0-part-animal");
    expect(mech.textContent).toBe("T0Mechanism and discovery1");
    expect(animal.textContent).toBe("T0Animal models1");
    const qs = new URLSearchParams(animal.getAttribute("href")!.split("?")[1].split("#")[0]);
    expect(qs.getAll("stage")).toEqual(["T0"]);
    expect(qs.get("part")).toBe("animal");
    expect([...within(c).getByTestId("scholar-portfolio-strip").querySelectorAll("[data-part]")].map((e) => e.getAttribute("data-part"))).toEqual(["mech", "animal"]);
    expect(within(c).getAllByTestId("t0-part-tag").map((e) => e.textContent)).toEqual(["Animal models", "Mechanism and discovery"]);
  });

  it("narrows the list to one part", async () => {
    vi.stubEnv("REPORT_T0_SUBSTAGE", "on");
    h.data.mockResolvedValue(SPLIT);
    const c = await open({ from: "2021", to: "2022", stage: "T0", part: "animal" });
    const rows = within(c).getAllByTestId("scholar-portfolio-paper");
    expect(rows.map((li) => li.textContent?.match(/Example paper \d/)?.[0])).toEqual(["Example paper 3"]);
    expect(within(c).getByTestId("scholar-portfolio-range").textContent).toContain("(T0 · Animal models)");
  });

  it("keeps `part` only while the selection is exactly T0", () => {
    expect(parseScholarPortfolioParams(new URLSearchParams("stage=T0&part=animal")).part).toBe("animal");
    expect(parseScholarPortfolioParams(new URLSearchParams("stage=T0&stage=T1&part=animal")).part).toBeNull();
    expect(parseScholarPortfolioParams(new URLSearchParams("part=animal")).part).toBeNull();
    expect(parseScholarPortfolioParams(new URLSearchParams("stage=T0&part=bogus")).part).toBeNull();
  });
});
