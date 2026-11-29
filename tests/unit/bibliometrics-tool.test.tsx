/**
 * @vitest-environment jsdom
 *
 * The `/edit` Bibliometrics panel: it renders the section model the route
 * returns, opens a paper's citing documents behind "More", and carries the
 * on-screen filters to the Word download. All people and papers invented.
 */
import * as React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/components/edit/scholar-hover-card", () => ({
  ScholarHoverCard: ({ cwid, children }: { cwid: string; children: React.ReactNode }) => (
    <span data-hover-cwid={cwid}>{children}</span>
  ),
}));

import { BibliometricsTool } from "@/components/edit/bibliometrics-tool";
import { buildBibliometricsReport, type BibliometricsPubRow } from "@/lib/edit/bibliometrics";
import type { ScholarReach } from "@/lib/edit/downstream-reach-entry";

const pub = (i: number, over: Partial<BibliometricsPubRow> = {}): BibliometricsPubRow => ({
  pmid: String(90000100 + i),
  title: `Invented paper ${i}`,
  authorsString: "Vale J, Quill A",
  journal: "Journal of Examples",
  year: 2019,
  volume: "4",
  issue: null,
  pages: "1-9",
  doi: "10.5555/example." + i,
  publicationType: "Academic Article",
  citationCount: 40 - i,
  citedByCount: 30,
  nihPercentile: 95 - i,
  relativeCitationRatio: 3.25,
  dateAddedToEntrez: new Date("2019-02-01T00:00:00Z"),
  authorityBodies: null,
  authorityCount: 0,
  guidelineCount: 0,
  consensusCount: 0,
  reviewCount: 0,
  patentFamilyCount: 0,
  position: 1,
  isFirst: true,
  isLast: false,
  ...over,
});

/** `patents[i]` is paper i's count of citing inventions. */
function report(n: number, patents: number[] = []) {
  const pubs = Array.from({ length: n }, (_, i) =>
    pub(i, {
      ...(i === 0 ? { guidelineCount: 1, authorityCount: 1, authorityBodies: [{ body: "WHO", count: 1 }] } : {}),
      patentFamilyCount: patents[i] ?? 0,
    }),
  );
  const r = buildBibliometricsReport({
    scholar: { cwid: "zzz9001", name: "Jordan Vale", hIndex: 12 },
    visible: pubs,
    all: pubs,
    filters: { authorship: "all", yearFrom: null, yearTo: null },
    now: new Date("2026-11-25T12:00:00Z"),
  });
  r.papers.rows[0]!.citing = [
    {
      id: 1,
      level: "guideline",
      title: "An invented guideline",
      year: 2022,
      url: "https://pubmed.ncbi.nlm.nih.gov/90000999/",
      issuingBody: null,
      authors: "Marsh T, Okafor N",
      journal: "Guideline J",
      volume: "9",
      issue: null,
      pages: "10-20",
      doi: null,
      publisher: null,
      pmid: "90000999",
      bookshelfId: null,
      locations: [],
    },
  ];
  return r;
}

const fetchMock = vi.fn();
const respond = (n: number) =>
  fetchMock.mockResolvedValue({ ok: true, json: async () => ({ ok: true, report: report(n) }) });
/** Papers 0, 1 and 2 are cited by 14, 1 and 0 inventions; the loader's fields filled in. */
const respondWithPatents = (reportHref: string | null) => {
  const r = report(12, [14, 1]);
  r.patents = { ...r.patents, inventions: 15, dataEnd: "31 December 2025", reportHref };
  fetchMock.mockResolvedValue({ ok: true, json: async () => ({ ok: true, report: r }) });
};

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** The count panel, when open. */
const panel = () => screen.getByTestId("bibliometrics-panel");
const panelTitle = () => within(panel()).getByRole("heading", { level: 2 }).textContent;
const panelTitles = () => within(panel()).queryAllByTestId(/^bibliometrics-title-/).map((b) => b.textContent);
/** Every URL fetched so far. */
const fetched = () => fetchMock.mock.calls.map((c) => c[0] as string);
/** The report for the report's request, `extra(url)` for anything it answers, `{}` else. */
function respondWith(r: ReturnType<typeof report>, extra: (url: string) => object | null = () => null) {
  fetchMock.mockImplementation(async (url: string) => {
    const other = extra(url);
    return {
      ok: true,
      json: async () =>
        other ? { ok: true, ...other } : url.includes("part=") ? { ok: true, reach: null, notable: {} } : { ok: true, report: r },
    };
  });
}

describe("BibliometricsTool", () => {
  it("states coverage first, splits the unstaged by reason, and every count opens its papers", async () => {
    const stagesReport = (pubs: BibliometricsPubRow[]) =>
      buildBibliometricsReport({
        scholar: { cwid: "zzz9001", name: "Jordan Vale", hIndex: 12 },
        visible: pubs,
        all: pubs,
        filters: { authorship: "all", yearFrom: null, yearTo: null },
        now: new Date("2026-11-25T12:00:00Z"),
        stagesEnabled: true,
      });
    const r = stagesReport([
      pub(1, { year: 2021, translationalStage: "T2", translationalStageConfidence: "high", title: "A staged paper" }),
      pub(2, { year: 2018, translationalStage: null, title: "An older paper" }),
      pub(3, { year: 2022, translationalStage: "T1", translationalStageConfidence: "low", title: "An unsure paper" }),
      pub(4, { year: 2022, translationalStage: "NA", translationalStageConfidence: "high" }),
      pub(5, { year: 2023, translationalStage: null }),
    ]);
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ ok: true, report: r }) });
    render(<BibliometricsTool entityId="zzz9001" />);
    const section = await screen.findByTestId("bibliometrics-stages");
    // Coverage is among the articles from 2020 on, in one line; the reasons,
    // and the years before, wait behind "Why some aren't staged".
    expect(screen.getByTestId("bibliometrics-stage-coverage").textContent).toBe(
      "Staged: 1 of 4 articles published since 2020 (25%). Shares below are of the 1. " +
        "Why some aren\u2019t staged \u25b8 Not staged: 1 low-confidence; " +
        "1 outside the T0\u2013T4 spectrum, which is common for health services and informatics research; " +
        "1 not yet staged by ReCiterAI (no usable abstract, or not yet processed). " +
        "1 article published before 2020 isn't staged.",
    );
    const why = screen.getByTestId("bibliometrics-stage-why") as HTMLDetailsElement;
    expect(why.open).toBe(false);
    expect(why.querySelector("summary")!.textContent).toBe("Why some aren\u2019t staged \u25b8");
    // Each count opens its own papers in the panel, never under the section.
    const open = (k: string) => fireEvent.click(screen.getByTestId(`bibliometrics-stage-count-${k}`));
    open("before");
    expect(panelTitle()).toBe("1 article published before 2020");
    expect(panelTitles()).toEqual(["An older paper"]);
    expect(within(section).queryByRole("button", { name: "An older paper" })).toBeNull();
    open("low");
    expect(panelTitle()).toBe("1 article with a low-confidence stage");
    expect(panelTitles()).toEqual(["An unsure paper"]);
    // At 25% coverage the breakdown shows; bars are as long as shares.
    expect(screen.queryByTestId("bibliometrics-stage-fold")).toBeNull();
    open("T2");
    expect(panelTitle()).toBe("1 article staged T2 Clinical trials and efficacy");
    expect(panelTitles()).toEqual(["A staged paper"]);
    // No translational profile for this viewer: no link in the footer.
    expect(within(panel()).queryByTestId("bibliometrics-panel-link")).toBeNull();
    const bars = [...section.querySelectorAll<HTMLElement>(".bg-apollo-slate.h-2")].map((b) => b.style.width);
    expect(bars).toEqual(["0%", "0%", "100%", "0%"]);
    expect(screen.queryByText("Full translational profile", { exact: false })).toBeNull();

    cleanup();
    const wide = stagesReport([
      pub(1, { year: 2021, translationalStage: "T2", translationalStageConfidence: "high" }),
      pub(2, { year: 2021, translationalStage: "T0", translationalStageConfidence: "high" }),
      pub(3, { year: 2021, translationalStage: "NA" }),
    ]);
    wide.stages!.portfolioHref = "/edit/scholar/zzz9001/translational-portfolio";
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ ok: true, report: wide }) });
    render(<BibliometricsTool entityId="zzz9001" />);
    expect((await screen.findByTestId("bibliometrics-stage-coverage")).textContent).toBe(
      "Staged: 2 of 3 articles published since 2020 (67%). Shares below are of the 2. Why some aren\u2019t staged \u25b8 Not staged: " +
        "1 outside the T0\u2013T4 spectrum, which is common for health services and informatics research.",
    );
    expect(screen.queryByTestId("bibliometrics-stage-fold")).toBeNull();
    // A zero stays plain text, never a button.
    // (Folding is tested below, with coverage counted among 2020-on articles.)
    expect(screen.queryByTestId("bibliometrics-stage-count-T1")).toBeNull();
    expect(screen.getByText("Full translational profile", { exact: false }).getAttribute("href")).toBe(
      "/edit/scholar/zzz9001/translational-portfolio",
    );
    // The stage lists' panel links the full profile.
    fireEvent.click(screen.getByTestId("bibliometrics-stage-count-T0"));
    const link = within(panel()).getByTestId("bibliometrics-panel-link");
    expect(link.textContent).toBe("Open the full translational profile");
    expect(link.getAttribute("href")).toBe("/edit/scholar/zzz9001/translational-portfolio");
  });

  it("folds the breakdown on low coverage of the 2020-on articles, not on the years before", async () => {
    const stagesOf = (pubs: BibliometricsPubRow[]) =>
      buildBibliometricsReport({
        scholar: { cwid: "zzz9001", name: "Jordan Vale", hIndex: 12 },
        visible: pubs,
        all: pubs,
        filters: { authorship: "all", yearFrom: null, yearTo: null },
        now: new Date("2026-11-25T12:00:00Z"),
        stagesEnabled: true,
      });
    // Mostly older work: one staged paper of one since 2020, so 100%, shown open.
    const older = stagesOf([
      pub(1, { year: 2022, translationalStage: "T1", translationalStageConfidence: "high" }),
      ...[2, 3, 4, 5, 6].map((i) => pub(i, { year: 2010 + i, translationalStage: null })),
    ]);
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ ok: true, report: older }) });
    render(<BibliometricsTool entityId="zzz9001" />);
    expect((await screen.findByTestId("bibliometrics-stage-coverage")).textContent).toBe(
      "Staged: 1 of 1 article published since 2020 (100%). Shares below are of the 1. " +
        "Why some aren\u2019t staged \u25b8 5 articles published before 2020 aren't staged.",
    );
    expect(screen.queryByTestId("bibliometrics-stage-fold")).toBeNull();

    // One of five since 2020: 20%, folded and closed.
    cleanup();
    const thin = stagesOf([
      pub(1, { year: 2022, translationalStage: "T1", translationalStageConfidence: "high" }),
      ...[2, 3, 4, 5].map((i) => pub(i, { year: 2023, translationalStage: null })),
    ]);
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ ok: true, report: thin }) });
    render(<BibliometricsTool entityId="zzz9001" />);
    const fold = (await screen.findByTestId("bibliometrics-stage-fold")) as HTMLDetailsElement;
    expect(fold.open).toBe(false);
  });

  it("has no stage section while stage data is off", async () => {
    respond(3);
    render(<BibliometricsTool entityId="zzz9001" />);
    await screen.findByTestId("bibliometrics-report");
    expect(screen.queryByTestId("bibliometrics-stages")).toBeNull();
  });

  it("renders the report for the scholar it was given", async () => {
    respond(12);
    render(<BibliometricsTool entityId="zzz9001" />);
    const summary = await screen.findByTestId("bibliometrics-summary");
    expect(fetchMock.mock.calls[0]![0]).toBe("/api/edit/bibliometrics?cwid=zzz9001");
    expect(summary.textContent).toContain("Jordan Vale has published 12 research articles since 2019");
    expect(summary.querySelector('[data-hover-cwid="zzz9001"]')?.textContent).toBe("Jordan Vale");
    expect(screen.getByText("h-index, all publications").previousSibling?.textContent).toBe("12");
    // Five tiles, in the Summary section: no separate Citation metrics card.
    expect(screen.getByTestId("bibliometrics-tiles").children).toHaveLength(5);
    expect(screen.getByText("Showing 5 of the top 10 · 12 articles in scope")).toBeTruthy();
    expect(screen.getByText("Updated November 25, 2026.", { exact: false })).toBeTruthy();
    // The scholar is bold in the author list; the other author is not.
    expect(document.querySelectorAll("strong")[0]?.textContent).toBe("Vale J");
  });

  it("drops the summary below the minimum and says why", async () => {
    respond(3);
    render(<BibliometricsTool entityId="zzz9001" />);
    expect(await screen.findByTestId("bibliometrics-no-summary")).toBeTruthy();
    expect(screen.queryByTestId("bibliometrics-summary")).toBeNull();
    expect(screen.getByText("h5-index, all publications, last 5 years")).toBeTruthy();
  });

  it("opens one count's citing documents at a time, counts in a fixed order", async () => {
    const r = report(12);
    const row0 = r.papers.rows[0]!;
    const doc = row0.citing[0]!;
    row0.guidelines = 4;
    row0.citing = [1, 2, 3, 4].map((i) => ({ ...doc, id: i, title: `An invented guideline ${i}` }));
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ ok: true, report: r }) });
    render(<BibliometricsTool entityId="zzz9001" />);
    const row = await screen.findByTestId("bibliometrics-paper-90000100");
    const counts = within(screen.getByTestId("bibliometrics-signals-90000100")).getAllByRole("button");
    // Guidelines before the health authorities; policy sources bold.
    expect(counts.map((b) => b.textContent)).toEqual(["Guidelines 4", "WHO 1"]);
    expect(counts[0]!.className).toContain("font-semibold");
    // A paper with no citing documents says so; a zero count never shows.
    expect(screen.getByTestId("bibliometrics-signals-90000101").textContent).toBe(
      "No guideline, policy or review citations yet",
    );

    fireEvent.click(counts[0]!);
    expect(counts[0]!.getAttribute("aria-expanded")).toBe("true");
    expect(within(row).getByText("4 clinical practice guidelines citing this paper")).toBeTruthy();
    expect(within(row).getAllByRole("link", { name: /An invented guideline/ })).toHaveLength(3);
    expect(within(row).getAllByText("Guideline J · 2022 · guideline")).toHaveLength(3);
    fireEvent.click(within(row).getByRole("button", { name: "See all 4" }));
    expect(within(row).getAllByRole("link", { name: /An invented guideline/ })).toHaveLength(4);

    // Another count replaces the open list; the same count, or ×, closes it.
    fireEvent.click(counts[1]!);
    expect(within(row).queryByRole("link", { name: /An invented guideline/ })).toBeNull();
    expect(within(row).getByText("1 WHO guideline citing this paper")).toBeTruthy();
    fireEvent.click(counts[1]!);
    expect(within(row).queryByText("1 WHO guideline citing this paper")).toBeNull();
    fireEvent.click(counts[0]!);
    fireEvent.click(within(row).getByRole("button", { name: "Close list" }));
    expect(within(row).queryByText(/citing this paper/)).toBeNull();
  });

  it("shows five papers, then all ten, in three columns; position, PMID, DOI and Scopus count in the lines; co-authors behind a toggle", async () => {
    const r = report(12);
    r.papers.rows[0]!.wcmAuthors = [
      { cwid: "zzz9001", name: "Jordan Vale" },
      ...["Avery Marsh", "Blake Okafor", "Casey Quill", "Devon Reyes", "Emery Stone"].map((name, i) => ({
        cwid: `zzz900${i + 2}`,
        name,
      })),
    ];
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ ok: true, report: r }) });
    render(<BibliometricsTool entityId="zzz9001" />);
    await screen.findByTestId("bibliometrics-paper-90000100");
    const rows = () => document.querySelectorAll('[data-testid^="bibliometrics-paper-"]');
    expect(rows()).toHaveLength(5);
    fireEvent.click(screen.getByRole("button", { name: "Show all 10" }));
    expect(rows()).toHaveLength(10);
    expect(screen.getByRole("button", { name: "Show top 5" })).toBeTruthy();

    const row = screen.getByTestId("bibliometrics-paper-90000100");
    // Position rides the author line; PMID, DOI and the Scopus count the reference line.
    expect(screen.getByTestId("bibliometrics-authors-90000100").textContent).toMatch(/ \u00b7 first author$/);
    const ref = screen.getByTestId("bibliometrics-ref-90000100");
    expect(within(ref).getByRole("link", { name: "PMID 90000100" }).getAttribute("href")).toBe(
      "https://pubmed.ncbi.nlm.nih.gov/90000100/",
    );
    expect(within(ref).getByRole("link", { name: "DOI" }).getAttribute("href")).toBe("https://doi.org/10.5555/example.0");
    expect(ref.textContent).toMatch(/ \u00b7 \d[\d,]* citations? \(Scopus\)$/);
    expect(within(row).queryByRole("button", { name: "Copy PMID" })).toBeNull();
    // Co-authors: a toggle, closed, naming every colleague but the scholar when open.
    const toggle = within(row).getByRole("button", { name: "5 WCM co-authors" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(within(row).queryByText(/WCM co-authors:/)).toBeNull();
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(within(row).getByText(/WCM co-authors:/).textContent).toBe(
      "WCM co-authors: Avery Marsh, Blake Okafor, Casey Quill, Devon Reyes, Emery Stone",
    );
    // Three columns: Paper, NIH pctl, Citation ratio.
    const head = row.closest("table")!;
    expect(within(head).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Paper", "NIH pctl", "Citation ratio"]);
    expect(within(row).getAllByRole("cell")).toHaveLength(3);
  });

  it("marks a percentile early for papers from this year and last, and explains each metric", async () => {
    const r = report(12);
    r.papers.rows[0]!.year = 2025; // asOf is 2026-11-25
    r.papers.rows[1]!.year = 2024;
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ ok: true, report: r }) });
    render(<BibliometricsTool entityId="zzz9001" />);
    const pctl = async (pmid: string) => within(await screen.findByTestId(`bibliometrics-paper-${pmid}`)).getAllByRole("cell")[1]!;
    expect((await pctl("90000100")).textContent).toBe("95.0early");
    expect((await pctl("90000101")).textContent).toBe("94.0");

    // The column labels are dotted buttons; their definition shows on focus
    // (and hover), with no info icon.
    expect(screen.queryByText(/NIH-funded papers in the same field/)).toBeNull();
    act(() => screen.getByRole("button", { name: "Citation ratio" }).focus());
    expect((await screen.findAllByText(/NIH-funded papers in the same field/)).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "About NIH percentile" })).toBeNull();
    expect(screen.queryByRole("button", { name: "About citation ratio" })).toBeNull();
    for (const name of ["About h-index, all publications", "About h5-index, all publications, last 5 years"]) {
      expect(screen.getByRole("button", { name })).toBeTruthy();
    }
  });

  it("opens a paper's publication modal from its title, so every citing source is one click away", async () => {
    const r = report(12);
    // The modal's own read answers 404 here: the test is that the title opens
    // it for this paper, not what the public payload renders.
    fetchMock.mockImplementation(async (url: string) =>
      url.startsWith("/api/publications/")
        ? { ok: false, status: 404, json: async () => ({}) }
        : { ok: true, json: async () => ({ ok: true, report: r }) },
    );
    render(<BibliometricsTool entityId="zzz9001" />);
    await screen.findByTestId("bibliometrics-report");
    const row = screen.getAllByTestId(/^bibliometrics-paper-/)[0]!;
    const pmid = row.dataset.testid!.replace("bibliometrics-paper-", "");
    const title = within(row).getByTestId(`bibliometrics-title-${pmid}`);
    expect(title.tagName).toBe("BUTTON");
    expect(title.getAttribute("aria-haspopup")).toBe("dialog");
    fireEvent.click(title);
    await waitFor(() => expect(fetchMock.mock.calls.map((c) => c[0])).toContain(`/api/publications/${pmid}`));
    expect(await screen.findByRole("dialog")).toBeTruthy();
  });

  it("refetches on a filter change and points the Word and spreadsheet downloads at the same filters", async () => {
    respond(12);
    render(<BibliometricsTool entityId="zzz9001" />);
    await screen.findByTestId("bibliometrics-report");
    fireEvent.click(screen.getByLabelText("First or senior author only"));
    await waitFor(() =>
      expect(fetchMock.mock.calls.at(-1)![0]).toBe("/api/edit/bibliometrics?cwid=zzz9001&authorship=lead"),
    );
    fireEvent.click(screen.getByTestId("bibliometrics-download"));
    expect(screen.getByTestId("bibliometrics-download-docx").getAttribute("href")).toBe(
      "/api/edit/bibliometrics?cwid=zzz9001&authorship=lead&format=docx",
    );
    expect(screen.getByTestId("bibliometrics-download-xlsx").getAttribute("href")).toBe(
      "/api/edit/bibliometrics?cwid=zzz9001&authorship=lead&format=xlsx",
    );
    expect(screen.getByText("Every file uses the current filters and notes the date.")).toBeTruthy();
  });

  it("prints the page for the PDF, with every fold open while it prints", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const print = vi.fn();
    vi.stubGlobal("print", print);
    try {
      respond(12);
      render(<BibliometricsTool entityId="zzz9001" />);
      await screen.findByTestId("bibliometrics-report");
      fireEvent.click(screen.getByTestId("bibliometrics-download"));
      fireEvent.click(screen.getByTestId("bibliometrics-download-pdf"));
      // The menu closes first, so it is not printed.
      expect(screen.queryByTestId("bibliometrics-download-pdf")).toBeNull();
      act(() => vi.runAllTimers());
      expect(print).toHaveBeenCalledOnce();

      const folds = [...document.querySelectorAll<HTMLDetailsElement>('[data-slot="bibliometrics-tool"] details')];
      expect(folds.length).toBeGreaterThan(0);
      expect(folds.every((d) => !d.open)).toBe(true);
      act(() => void window.dispatchEvent(new Event("beforeprint")));
      expect(folds.every((d) => d.open)).toBe(true);
      act(() => void window.dispatchEvent(new Event("afterprint")));
      expect(folds.every((d) => !d.open)).toBe(true);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it("carries no Filtered badges: one note under the filters, and the figures that ignore them say so", async () => {
    respond(12);
    render(<BibliometricsTool entityId="zzz9001" />);
    await screen.findByTestId("bibliometrics-report");
    expect(screen.queryByText("Filtered")).toBeNull();
    expect(
      screen.getByText("Every section follows these settings, except figures labelled \u201call publications\u201d."),
    ).toBeTruthy();
    expect(screen.getByText("h-index, all publications")).toBeTruthy();
    expect(screen.getByText("h5-index, all publications, last 5 years")).toBeTruthy();
    // The filters and Download share the bar above the sections.
    const bar = screen.getByRole("heading", { level: 2, name: "Bibliometrics" }).closest("header")!;
    expect(within(bar).getByLabelText("First or senior author only")).toBeTruthy();
    expect(within(bar).getByTestId("bibliometrics-download")).toBeTruthy();
  });

  it("stacks each year's bar by author position, senior at the base, with each part named on hover", async () => {
    const r = report(3);
    r.output.byYear = r.output.byYear.map((y, i) => (i === 9 ? { ...y, count: 6, first: 1, senior: 3, co: 2 } : { ...y, count: 0, first: 0, senior: 0, co: 0 }));
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ ok: true, report: r }) });
    render(<BibliometricsTool entityId="zzz9001" />);
    const bar = await screen.findByTestId(`bibliometrics-year-${r.output.byYear[9]!.year}`);
    const y = r.output.byYear[9]!.year;
    expect(bar.getAttribute("title")).toBe(`${y}: 6 (first 1, senior 3, co-author 2)`);
    // DOM order is base first (column-reverse): senior, co-author, first.
    expect([...bar.children].map((c) => c.getAttribute("title"))).toEqual([`${y}, senior author: 3`, `${y}, co-author: 2`, `${y}, first author: 1`]);
    expect([...bar.children].map((c) => (c as HTMLElement).style.flexGrow)).toEqual(["3", "2", "1"]);
    // An empty year draws no segment.
    expect(screen.getByTestId(`bibliometrics-year-${r.output.byYear[0]!.year}`).children).toHaveLength(0);
    // Amber first author, two blues (the validated set).
    expect([...bar.children].map((c) => (c as HTMLElement).style.backgroundColor)).toEqual([
      "rgb(45, 92, 158)",
      "rgb(111, 154, 214)",
      "rgb(166, 112, 18)",
    ]);
    // An even axis top (6 here), every year labelled, this year starred and explained.
    expect(bar.style.height).toBe("100%");
    expect(screen.getByTestId("bibliometrics-year-labels").textContent).toBe(
      "2017201820192020202120222023202420252026*",
    );
    expect(screen.getByText("2026* is year to date.")).toBeTruthy();
  });

  it("puts an odd peak under an even axis top, and stars no year when the chart stops before this one", async () => {
    const r = report(3);
    r.output.byYear = r.output.byYear.map((y, i) => ({ ...y, count: i === 4 ? 5 : 0, first: i === 4 ? 5 : 0, senior: 0, co: 0 }));
    r.output.byYear = r.output.byYear.slice(0, 5); // 2017 to 2021, as a "to 2021" filter draws it
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ ok: true, report: r }) });
    render(<BibliometricsTool entityId="zzz9001" />);
    const bar = await screen.findByTestId("bibliometrics-year-2021");
    expect(parseFloat(bar.style.height)).toBeCloseTo((5 / 6) * 100, 2);
    expect(screen.getByTestId("bibliometrics-year-labels").textContent).not.toContain("*");
    expect(screen.queryByText(/is year to date/)).toBeNull();
  });

  it("puts policy, research and invention citations in one Downstream impact table; each Articles cited count lists its articles", async () => {
    const pubs = [
      pub(0, {
        title: "A guideline paper",
        guidelineCount: 1,
        authorityCount: 1,
        authorityBodies: [{ body: "WHO", count: 1 }],
        clinicalCiteCount: 3,
      }),
      pub(1, { title: "A trial paper", year: 2021, trialCount: 2, clinicalCiteCount: 1 }),
      pub(2),
    ];
    const r = buildBibliometricsReport({
      scholar: { cwid: "zzz9001", name: "Jordan Vale", hIndex: 12 },
      visible: pubs,
      all: pubs,
      filters: { authorship: "all", yearFrom: null, yearTo: null },
      now: new Date("2026-11-25T12:00:00Z"),
    });
    r.policy[0]!.bodies = [{ body: "WHO", count: 4 }];
    r.research.clinical.documents = 5; // the loader's distinct count
    // Report 27's pick for one article; none for the other.
    const notable = {
      "90000101": {
        kind: "Registered trial",
        ref: "NCT09000001",
        facts: "Phase 3 \u00b7 Completed",
        year: 2024,
        title: "An invented <i>trial</i>",
        url: "https://clinicaltrials.gov/study/NCT09000001",
      },
    };
    respondWith(r, (url) => (url.includes("part=cited") ? { notable } : null));
    render(<BibliometricsTool entityId="zzz9001" />);
    const impact = await screen.findByTestId("bibliometrics-impact");
    expect([...impact.querySelectorAll('th[scope="colgroup"]')].map((th) => th.textContent)).toEqual([
      "Policy and practice",
      "Research by others",
      "Invention",
    ]);
    const line = (label: string) =>
      [...impact.querySelectorAll('tbody th[scope="row"]')].find((th) => th.textContent!.startsWith(label))!.closest("tr")!;
    expect(line("Health authorities").textContent).toContain("WHO 4");
    expect(line("Clinical studies").textContent).toBe("Clinical studies (excluding the article\u2019s own authors)25");
    // A zero is plain, muted text, never a button.
    expect(within(line("Consensus statements")).queryByRole("button")).toBeNull();
    expect(within(line("Consensus statements")).getAllByText("0")[0]!.className).toContain("text-apollo-ink-2");

    fireEvent.click(screen.getByTestId("bibliometrics-cited-clinical"));
    expect(panelTitle()).toBe("2 articles cited by clinical studies");
    expect(panelTitles()).toEqual(["A trial paper", "A guideline paper"]); // newest first
    expect(within(impact).queryByRole("button", { name: "A trial paper" })).toBeNull();
    fireEvent.click(screen.getByTestId("bibliometrics-cited-trial"));
    expect(panelTitle()).toBe("1 article cited by registered trials");
    expect(panelTitles()).toEqual(["A trial paper"]);
    // Each article's "Cited by" line, asked for the articles on screen, in report 27's line format.
    const cited = await within(panel()).findByTestId("bibliometrics-panel-cited-by");
    expect(cited.textContent).toBe("Cited by Registered trial NCT09000001 · Phase 3 · Completed · An invented trial");
    expect(within(cited).getByRole("link").getAttribute("href")).toBe("https://clinicaltrials.gov/study/NCT09000001");
    expect(fetched()).toContain("/api/edit/bibliometrics?cwid=zzz9001&part=cited&level=trial&pmids=90000101");
    // No reach block for this viewer: no link to report 27.
    expect(within(panel()).queryByTestId("bibliometrics-panel-link")).toBeNull();
    // Nothing of the three old sections is left.
    expect(screen.queryByText("Guideline and policy citations")).toBeNull();
    expect(screen.queryByText("Patents citing this work")).toBeNull();
  });

  it("opens the papers behind a summary count, a tile and an author position, one list at a time", async () => {
    respond(12);
    render(<BibliometricsTool entityId="zzz9001" />);
    fireEvent.click(await screen.findByTestId("bibliometrics-summary-count-all"));
    expect(panelTitle()).toBe("12 research articles in scope");
    expect(within(panel()).getByText("Every research article inside the filters.")).toBeTruthy();
    expect(panelTitles()).toHaveLength(12);
    expect(within(panel()).getByTestId("bibliometrics-panel-count").textContent).toBe("12 articles");
    // The Publications tab of the page the tab is on.
    expect(within(panel()).getByTestId("bibliometrics-panel-link").getAttribute("href")).toBe("?attr=publications");
    // Article lines only: no "Cited by" outside Downstream impact, and nothing asked for it.
    expect(within(panel()).queryByTestId("bibliometrics-panel-cited-by")).toBeNull();

    // A tile's list replaces the sentence's: one panel.
    fireEvent.click(screen.getByTestId("bibliometrics-tiles-count-topDecile"));
    expect(screen.getAllByTestId("bibliometrics-panel")).toHaveLength(1);
    expect(panelTitle()).toBe("6 articles in the NIH top 10%");
    expect(panelTitles()).toHaveLength(6);
    expect(screen.getByTestId("bibliometrics-summary-count-all").getAttribute("aria-expanded")).toBe("false");

    // The h-index list keeps its own order and shows each paper's NIH iCite citations.
    fireEvent.click(screen.getByTestId("bibliometrics-tiles-count-hCore"));
    expect(panelTitle()).toBe("12 publications forming the h-index");
    expect((within(panel()).getByLabelText("Sort this list") as HTMLSelectElement).value).toBe("cited");
    expect(panel().textContent).toContain("30 citations");
    // The same count again closes it.
    fireEvent.click(screen.getByTestId("bibliometrics-tiles-count-hCore"));
    expect(screen.queryByTestId("bibliometrics-panel")).toBeNull();

    // Author positions: each count lists its articles; a zero stays plain.
    fireEvent.click(screen.getByTestId("bibliometrics-output-count-first"));
    expect(panelTitle()).toBe("12 articles as first author");
    expect(panelTitles()).toHaveLength(12);
    expect(screen.queryByTestId("bibliometrics-output-count-senior")).toBeNull();
    expect(fetched().some((u) => u.includes("part=cited"))).toBe(false);
  });

  it("lists a Citing documents count's documents when opened, asked for inside the filters", async () => {
    const r = report(12);
    r.policy[0]!.documents = 4;
    r.policy[0]!.bodies = [{ body: "WHO", count: 4 }];
    const docs = [2024, 2023, 2022, 2021].map((year, i) => ({
      id: i + 1,
      kind: "Health authority",
      ref: "WHO",
      facts: null,
      year,
      title: `Invented WHO report ${i + 1}`,
      url: `https://example.org/${i}`,
      // Report 1 cites four of the scholar's articles, the rest one each.
      pmids: i === 0 ? ["90000100", "90000101", "90000102", "90000103"] : ["90000100"],
    }));
    respondWith(r, (url) => (url.includes("part=citing") ? { docs, total: 4 } : null));
    render(<BibliometricsTool entityId="zzz9001" />);
    fireEvent.click(await screen.findByTestId("bibliometrics-docs-count-authority-WHO"));
    expect(panelTitle()).toBe("4 WHO documents");
    expect(fetched()).toContain("/api/edit/bibliometrics?cwid=zzz9001&part=citing&level=authority&body=WHO");
    const items = await within(panel()).findAllByRole("listitem");
    expect(items).toHaveLength(4);
    // The document in its line format, linking to the document itself, not the modal.
    expect(items[0]!.querySelector("a")!.getAttribute("href")).toBe("https://example.org/0");
    expect(items[0]!.textContent).toContain("Health authority WHO · 2024 · Invented WHO report 1");
    // Then which of the scholar's articles it cites, each opening the publication modal.
    const cites = within(items[0]!).getByTestId("bibliometrics-panel-cites");
    expect(cites.textContent).toBe("Cites Invented paper 0; Invented paper 1; Invented paper 2 and 1 more article");
    expect(within(cites).getAllByRole("button")).toHaveLength(3);
    expect(within(items[1]!).getByTestId("bibliometrics-panel-cites").textContent).toBe("Cites Invented paper 0");
    expect(within(panel()).getByTestId("bibliometrics-panel-count").textContent).toBe("4 documents");

    // The level's own count asks without a body; × closes.
    fireEvent.click(screen.getByTestId("bibliometrics-docs-count-authority"));
    expect(panelTitle()).toBe("4 health-authority documents");
    expect(fetched()).toContain("/api/edit/bibliometrics?cwid=zzz9001&part=citing&level=authority");
    fireEvent.click(within(panel()).getByRole("button", { name: "Close list" }));
    expect(screen.queryByTestId("bibliometrics-panel")).toBeNull();
  });

  it("pages citing documents 100 at a time, and asks the route again for a new order or search", async () => {
    const r = report(12);
    r.research.trial = { papers: 1, documents: 150 };
    const doc = (id: number) => ({
      id,
      kind: "Registered trial",
      ref: `NCT0${9000000 + id}`,
      facts: null,
      year: 2020,
      title: `Invented trial ${id}`,
      url: null,
      pmids: ["90000100"],
    });
    respondWith(r, (url) => {
      if (!url.includes("part=citing")) return null;
      const q = new URLSearchParams(url.split("?")[1]);
      const offset = Number(q.get("offset") ?? 0);
      if (q.get("q")) return { docs: [doc(7)], total: 1 };
      return { docs: Array.from({ length: Math.min(100, 150 - offset) }, (_, i) => doc(offset + i + 1)), total: 150 };
    });
    render(<BibliometricsTool entityId="zzz9001" />);
    fireEvent.click(await screen.findByTestId("bibliometrics-docs-count-trial"));
    expect(panelTitle()).toBe("150 registered trials");
    expect(await within(panel()).findAllByRole("listitem")).toHaveLength(100);
    fireEvent.click(within(panel()).getByRole("button", { name: "Show more" }));
    await waitFor(() => expect(within(panel()).getAllByRole("listitem")).toHaveLength(150));
    expect(fetched()).toContain("/api/edit/bibliometrics?cwid=zzz9001&part=citing&level=trial&offset=100");
    expect(within(panel()).queryByRole("button", { name: "Show more" })).toBeNull();

    fireEvent.change(within(panel()).getByLabelText("Sort this list"), { target: { value: "oldest" } });
    await waitFor(() => expect(fetched()).toContain("/api/edit/bibliometrics?cwid=zzz9001&part=citing&level=trial&sort=oldest"));
    fireEvent.change(within(panel()).getByLabelText("Search this list"), { target: { value: "trial 7" } });
    await waitFor(() => expect(within(panel()).getAllByRole("listitem")).toHaveLength(1));
    expect(fetched()).toContain("/api/edit/bibliometrics?cwid=zzz9001&part=citing&level=trial&sort=oldest&q=trial+7");
    expect(within(panel()).getByTestId("bibliometrics-panel-count").textContent).toBe("1 of 150 documents");
  });

  it("says so when a Citing documents list cannot be loaded", async () => {
    const r = report(12);
    r.policy[1]!.documents = 2;
    fetchMock.mockImplementation(async (url: string) =>
      url.includes("part=citing")
        ? { ok: false, json: async () => ({}) }
        : { ok: true, json: async () => (url.includes("part=reach") ? { ok: true, reach: null } : { ok: true, report: r }) },
    );
    vi.spyOn(console, "error").mockImplementation(() => {});
    render(<BibliometricsTool entityId="zzz9001" />);
    fireEvent.click(await screen.findByTestId("bibliometrics-docs-count-guideline"));
    expect(await within(panel()).findByTestId("bibliometrics-docs-failed")).toBeTruthy();
  });

  it("opens the citing inventions in the panel from the Patents count, each with the paper it cites", async () => {
    const r = report(12, [14, 1]);
    const inv = (id: number, title: string, papers: number, pmids: string[] = []) => ({
      id,
      title,
      url: `https://patents.google.com/patent/US9000000${id}B2/en`,
      holder: "Example Biotech, Inc.",
      year: 2020 + id,
      granted: true,
      number: `US 9000000${id} B2`,
      related: 0,
      papers,
      pmids,
    });
    const list = [
      inv(5, "Sensor housing", 1, ["90000101"]),
      inv(4, "Assay kit", 1, ["90000101"]),
      inv(3, "Dosing regimen", 1, ["90000100"]),
      inv(2, "Compound and uses", 1, ["90000101"]),
      inv(1, "Widget calibration", 2, ["90000100", "90000101"]),
    ];
    r.patents = { ...r.patents, inventions: 5, dataEnd: "31 December 2025", reportHref: null, list };
    r.papers.rows[1]!.citingPatents = { items: [inv(2, "Compound and uses", 1)], total: 1 };
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ ok: true, report: r }) });
    render(<BibliometricsTool entityId="zzz9001" />);
    const impact = await screen.findByTestId("bibliometrics-impact");
    expect(impact.textContent).toContain("Patents (patent data through 31 December 2025)");
    // No separate toggle: the count itself opens the inventions.
    expect(screen.queryByTestId("bibliometrics-inventions-toggle")).toBeNull();
    const count = screen.getByTestId("bibliometrics-patents-count");
    expect(count.textContent).toBe("5 inventions");
    fireEvent.click(count);
    expect(panelTitle()).toBe("5 inventions (patent families)");
    const items = within(panel()).getAllByRole("listitem");
    expect(items.map((li) => li.querySelector("a")!.textContent)).toEqual([
      "Sensor housing",
      "Assay kit",
      "Dosing regimen",
      "Compound and uses",
      "Widget calibration",
    ]);
    const widget = items[4]!;
    expect(widget.querySelector("a")!.getAttribute("href")).toBe("https://patents.google.com/patent/US90000001B2/en");
    expect(widget.textContent).toBe(
      "Widget calibrationExample Biotech, Inc. · granted 2021 · US 90000001 B2Cites Invented paper 0 and Invented paper 1",
    );
    expect(within(items[2]!).getByTestId("bibliometrics-panel-cites").textContent).toBe("Cites Invented paper 0");
    // The download for every viewer, in the panel's footer; report 25 only for one who may open it.
    expect(within(panel()).getByTestId("bibliometrics-patents-download").getAttribute("href")).toBe(
      "/api/edit/bibliometrics/patents?cwid=zzz9001",
    );
    expect(within(panel()).queryByTestId("bibliometrics-patents-report")).toBeNull();
    // A paper row's own count still opens under the paper, not in the panel.
    const row = screen.getByTestId("bibliometrics-paper-90000101");
    fireEvent.click(within(row).getByRole("button", { name: "Patents 1" }));
    const below = document.getElementById("bibliometrics-citing-90000101")!;
    expect(within(below).getByText("1 patented invention citing this paper")).toBeTruthy();
    expect(within(below).getByText("Compound and uses")).toBeTruthy();
    expect(within(below).getByText("Example Biotech, Inc. · granted 2022 · US 90000002 B2")).toBeTruthy();
  });

  it("links report 25 from the inventions for a viewer who may open it", async () => {
    respondWithPatents("/edit/reports/patent-citations?person=zzz9001");
    render(<BibliometricsTool entityId="zzz9001" />);
    fireEvent.click(await screen.findByTestId("bibliometrics-patents-count"));
    expect(within(panel()).getByTestId("bibliometrics-patents-report").getAttribute("href")).toBe(
      "/edit/reports/patent-citations?person=zzz9001",
    );
    // Each paper's count is in its impact line, absent for none.
    const signals = (i: number) => screen.getByTestId(`bibliometrics-signals-${90000100 + i}`).textContent ?? "";
    expect(signals(0)).toContain("Patents 14");
    expect(signals(1)).toBe("Patents 1");
    expect(signals(2)).not.toContain("Patents");
  });

  it("shows zero inventions, plain, and no download when no patent cites the work", async () => {
    respond(12);
    render(<BibliometricsTool entityId="zzz9001" />);
    const impact = await screen.findByTestId("bibliometrics-impact");
    expect(impact.textContent).toContain("0 inventions");
    expect(screen.queryByTestId("bibliometrics-patents-count")).toBeNull();
    expect(screen.queryByTestId("bibliometrics-patents-download")).toBeNull();
  });

  it("is a non-modal dialog named by its title; the count says it opens one and stays marked", async () => {
    respond(12);
    render(<BibliometricsTool entityId="zzz9001" />);
    const count = await screen.findByTestId("bibliometrics-summary-count-lead");
    expect(count.getAttribute("aria-haspopup")).toBe("dialog");
    expect(count.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(count);
    const dialog = screen.getByRole("dialog", { name: "12 articles as first or senior author" });
    expect(dialog).toBe(panel());
    expect(dialog.getAttribute("aria-modal")).toBe("false");
    expect(document.getElementById(dialog.getAttribute("aria-labelledby")!)!.textContent).toBe(
      "12 articles as first or senior author",
    );
    expect(count.getAttribute("aria-expanded")).toBe("true");
    expect(count.getAttribute("aria-controls")).toBe(dialog.id);
    expect(count.className).toContain("bg-apollo-slate-tint");
    expect(screen.getByTestId("bibliometrics-panel-scrim")).toBeTruthy();
    // Focus moves into the panel, to its close button.
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Close list" }));
  });

  it("closes on Esc, the close button or a click outside, and gives focus back to the count", async () => {
    respond(12);
    render(<BibliometricsTool entityId="zzz9001" />);
    const count = await screen.findByTestId("bibliometrics-tiles-count-topDecile");
    const reopen = () => {
      fireEvent.click(count);
      expect(screen.getByTestId("bibliometrics-panel")).toBeTruthy();
    };
    const closed = () => {
      expect(screen.queryByTestId("bibliometrics-panel")).toBeNull();
      expect(count.getAttribute("aria-expanded")).toBe("false");
      expect(document.activeElement).toBe(count);
    };
    reopen();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    closed();
    reopen();
    fireEvent.click(within(panel()).getByRole("button", { name: "Close list" }));
    closed();
    reopen();
    // A click inside the panel keeps it; one on the page behind closes it.
    fireEvent.pointerDown(within(panel()).getByLabelText("Search this list"));
    expect(screen.getByTestId("bibliometrics-panel")).toBeTruthy();
    fireEvent.pointerDown(screen.getByTestId("bibliometrics-summary"));
    closed();
  });

  it("searches titles and sorts newest, oldest or A to Z", async () => {
    const pubs = [
      pub(1, { year: 2019, title: "Beta trial of a widget" }),
      pub(2, { year: 2023, title: "Alpha study of a widget" }),
      pub(3, { year: 2021, title: "Gamma <i>in vitro</i> work" }),
    ];
    const r = buildBibliometricsReport({
      scholar: { cwid: "zzz9001", name: "Jordan Vale", hIndex: 12 },
      visible: pubs,
      all: pubs,
      filters: { authorship: "all", yearFrom: null, yearTo: null },
      now: new Date("2026-11-25T12:00:00Z"),
    });
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ ok: true, report: r }) });
    render(<BibliometricsTool entityId="zzz9001" />);
    fireEvent.click(await screen.findByTestId("bibliometrics-output-count-first"));
    const sort = within(panel()).getByLabelText("Sort this list") as HTMLSelectElement;
    expect([...sort.options].map((o) => o.textContent)).toEqual(["Newest first", "Oldest first", "Title A to Z"]);
    expect(panelTitles()).toEqual(["Alpha study of a widget", "Gamma in vitro work", "Beta trial of a widget"]);
    fireEvent.change(sort, { target: { value: "oldest" } });
    expect(panelTitles()).toEqual(["Beta trial of a widget", "Gamma in vitro work", "Alpha study of a widget"]);
    fireEvent.change(sort, { target: { value: "title" } });
    expect(panelTitles()).toEqual(["Alpha study of a widget", "Beta trial of a widget", "Gamma in vitro work"]);
    // The search reads the title as shown, markup aside.
    fireEvent.change(within(panel()).getByLabelText("Search this list"), { target: { value: "VITRO WORK" } });
    expect(panelTitles()).toEqual(["Gamma in vitro work"]);
    expect(within(panel()).getByTestId("bibliometrics-panel-count").textContent).toBe("1 of 3 articles");
    fireEvent.change(within(panel()).getByLabelText("Search this list"), { target: { value: "nothing like it" } });
    expect(panelTitles()).toEqual([]);
    expect(panel().textContent).toContain("No titles match \u201cnothing like it\u201d.");
    // Another count starts afresh: no search, its own order.
    fireEvent.click(screen.getByTestId("bibliometrics-output-count-all"));
    expect((within(panel()).getByLabelText("Search this list") as HTMLInputElement).value).toBe("");
    expect(panelTitles()).toHaveLength(3);
  });

  it("renders a list over 100 in pages of 100, the title counting them all", async () => {
    respond(150);
    render(<BibliometricsTool entityId="zzz9001" />);
    fireEvent.click(await screen.findByTestId("bibliometrics-summary-count-all"));
    expect(panelTitle()).toBe("150 research articles in scope");
    expect(panelTitles()).toHaveLength(100);
    fireEvent.click(within(panel()).getByRole("button", { name: "Show more" }));
    expect(panelTitles()).toHaveLength(150);
    expect(within(panel()).queryByRole("button", { name: "Show more" })).toBeNull();
  });

  it("opens a paper's publication modal from a title in the panel, which Esc closes alone", async () => {
    const r = report(12);
    fetchMock.mockImplementation(async (url: string) =>
      url.startsWith("/api/publications/")
        ? { ok: false, status: 404, json: async () => ({}) }
        : { ok: true, json: async () => ({ ok: true, report: r }) },
    );
    render(<BibliometricsTool entityId="zzz9001" />);
    fireEvent.click(await screen.findByTestId("bibliometrics-summary-count-all"));
    fireEvent.click(within(panel()).getByTestId("bibliometrics-title-90000105"));
    const modal = await screen.findByTestId("publication-modal-backdrop");
    expect(fetched()).toContain("/api/publications/90000105");
    // A click in the modal is the modal's; the panel stays.
    fireEvent.pointerDown(modal);
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("publication-modal-backdrop")).toBeNull());
    expect(screen.getByTestId("bibliometrics-panel")).toBeTruthy();
  });

  const headings = () => [...document.querySelectorAll("h3")].map((x) => x.textContent);
  // In the mockup's order; Definitions and sources is the closing <details>, not an h3.
  const SECTIONS = ["Summary", "Output", "Downstream impact", "Most impactful papers"];
  const REACH: ScholarReach = {
    note: "What the block counts.",
    lines: [
      { type: "clinical", label: "Clinical studies", papers: 1204, href: "/edit/reports/27?person=zzz9001&stage=any&ctype=clinical&basis=cy" },
    ],
  };

  const REACH_URL = "/api/edit/bibliometrics?cwid=zzz9001&part=reach";
  /** The report for the report's request, and this for the block's own. */
  function respondWithReach(reach: ScholarReach | null | "fails") {
    fetchMock.mockImplementation(async (url: string) =>
      url !== REACH_URL
        ? { ok: true, json: async () => ({ ok: true, report: report(12) }) }
        : reach === "fails"
          ? { ok: false, status: 500 }
          : { ok: true, json: async () => ({ ok: true, reach }) },
    );
  }
  const reachRequests = () => fetchMock.mock.calls.filter((c) => c[0] === REACH_URL).length;
  const CONNECTIONS = {
    colleagues: 2,
    people: [
      { cwid: "yyy8001", name: "Ada Tie", papers: 4, citing: ["71", "72", "73", "74"].map((pmid) => ({ pmid, title: `Citing paper ${pmid}` })) },
      { cwid: "yyy8002", name: "Bea Sample", papers: 3, citing: ["81", "82", "83"].map((pmid) => ({ pmid, title: `Citing paper ${pmid}` })) },
    ],
    minPapers: 3,
  };

  it("draws the same sections, and no report 27 lines, whatever the route sends", async () => {
    respondWithReach(REACH);
    render(<BibliometricsTool entityId="zzz9001" />);
    await screen.findByTestId("bibliometrics-report");
    await waitFor(() => expect(reachRequests()).toBe(1));
    expect(headings()).toEqual(SECTIONS);
    expect(document.querySelector("details:not([open]) > summary")?.textContent).toContain("Definitions and sources");
    // The counts are the table's own now: report 27 lines would count other publication types.
    expect(screen.queryByText("1,204")).toBeNull();
  });

  it("draws the Connections line in its own Within WCM group: its number opens who, the rule stated", async () => {
    respondWithReach({ ...REACH, connections: CONNECTIONS });
    render(<BibliometricsTool entityId="zzz9001" />);
    const line = await screen.findByTestId("bibliometrics-reach-connections");
    const block = screen.getByTestId("bibliometrics-connections");
    expect(block.closest('[data-testid="bibliometrics-impact"]')).toBeTruthy();
    expect(within(block).getByRole("heading", { level: 4 }).textContent).toBe("Within WCM");
    expect(line.textContent).toBe("WCM colleagues citing this work who have never co-authored with this scholar: 2");
    expect(block.textContent).toContain("in at least 3 papers, and the two share no publication.");
    // Report 27 has no Connections view any more (spec G3): nothing links there.
    expect(within(block).queryByRole("link", { name: "Open in the Downstream reach report" })).toBeNull();
    expect(screen.queryByText("Ada Tie")).toBeNull();
    fireEvent.click(screen.getByTestId("bibliometrics-connections-count"));
    expect(panelTitle()).toBe("2 WCM colleagues citing this work");
    const counts = ["yyy8001", "yyy8002"].map((c) => within(panel()).getByTestId(`bibliometrics-colleague-${c}`));
    expect(counts.map((x) => x.textContent?.trim())).toEqual(["· 4 citing papers", "· 3 citing papers"]);
    // Each colleague's count opens exactly the papers it counts (no bare counts).
    for (const [x, n] of [[counts[0], 4], [counts[1], 3]] as const) {
      expect(x.tagName).toBe("SUMMARY");
      expect(x.parentElement!.querySelectorAll("ul > li > a")).toHaveLength(n);
    }
    expect(within(panel()).queryByTestId("bibliometrics-panel-link")).toBeNull();
    // People are searched by name, in the view's order: no sort.
    expect(within(panel()).queryByLabelText("Sort this list")).toBeNull();
    fireEvent.change(within(panel()).getByLabelText("Search this list"), { target: { value: "bea" } });
    expect(within(panel()).queryByTestId("bibliometrics-colleague-yyy8001")).toBeNull();
    expect(within(panel()).getByTestId("bibliometrics-colleague-yyy8002")).toBeTruthy();
    expect(line.textContent).not.toMatch(/stage/i);
  });

  it("links report 27 from a Downstream impact list for a viewer with the reach block", async () => {
    respondWithReach(REACH);
    render(<BibliometricsTool entityId="zzz9001" />);
    await waitFor(() => expect(reachRequests()).toBe(1));
    // The report's clinical count is 0 in `report(12)`; the guideline row has one article.
    fireEvent.click(await screen.findByTestId("bibliometrics-cited-guideline"));
    // Report 27 has no guideline line in this block: no link.
    expect(within(panel()).queryByTestId("bibliometrics-panel-link")).toBeNull();
    cleanup();
    fetchMock.mockClear();
    const r = report(12);
    r.research.clinical = { papers: 1, documents: 2 };
    r.cited.clinical = [r.cited.guideline[0]!];
    fetchMock.mockImplementation(async (url: string) => ({
      ok: true,
      json: async () =>
        url === REACH_URL ? { ok: true, reach: REACH } : url.includes("part=") ? { ok: true, docs: [], total: 0 } : { ok: true, report: r },
    }));
    render(<BibliometricsTool entityId="zzz9001" />);
    await screen.findByTestId("bibliometrics-impact");
    await waitFor(() => expect(reachRequests()).toBe(1));
    fireEvent.click(screen.getByTestId("bibliometrics-cited-clinical"));
    expect(within(panel()).getByTestId("bibliometrics-panel-link").getAttribute("href")).toBe(REACH.lines[0]!.href);
    fireEvent.click(screen.getByTestId("bibliometrics-docs-count-clinical"));
    expect(within(panel()).getByTestId("bibliometrics-panel-link").getAttribute("href")).toBe(
      `${REACH.lines[0]!.href}&view=documents`,
    );
  });

  it("asks for the Connections line once per scholar: a filter change reloads the report and leaves it alone", async () => {
    respondWithReach({ ...REACH, connections: CONNECTIONS });
    render(<BibliometricsTool entityId="zzz9001" />);
    await screen.findByTestId("bibliometrics-reach-connections");
    fireEvent.click(screen.getByLabelText("First or senior author only"));
    await waitFor(() =>
      expect(fetchMock.mock.calls.at(-1)![0]).toBe("/api/edit/bibliometrics?cwid=zzz9001&authorship=lead"),
    );
    expect(reachRequests()).toBe(1);
    expect(screen.getByTestId("bibliometrics-reach-connections")).toBeTruthy();
  });

  it("draws the report without the block when the block's request fails", async () => {
    respondWithReach("fails");
    render(<BibliometricsTool entityId="zzz9001" />);
    await screen.findByTestId("bibliometrics-report");
    await waitFor(() => expect(reachRequests()).toBe(1));
    expect(screen.queryByTestId("bibliometrics-reach-connections")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says so when the report cannot be loaded", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    fetchMock.mockResolvedValue({ ok: false, status: 500 });
    render(<BibliometricsTool entityId="zzz9001" />);
    expect(await screen.findByTestId("bibliometrics-error")).toBeTruthy();
  });
});
