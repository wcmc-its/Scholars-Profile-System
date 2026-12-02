/**
 * The side panel's `items` lists (report 26): a `url` list loads a page at a
 * time and stops at a short page, even when the count it opened from is
 * higher (the nightly counts can run ahead of the live rows); inline rows
 * page locally.
 */
import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CountPanelProvider, PAGE, PanelCount } from "@/components/edit/bibliometrics-count-panel";
import { HoverTooltip } from "@/components/ui/hover-tooltip";
import type { PortfolioItemRow } from "@/lib/edit/translational-portfolio-report";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const paper = (i: number, stage: "T1" | null = "T1"): PortfolioItemRow => ({ kind: "paper", id: String(i), title: `Paper ${i}`, journal: null, year: 2024, stage, href: null });

const open = (spec: Parameters<typeof PanelCount>[0]["spec"], n: number) => {
  render(
    <CountPanelProvider query="" articles={{}}>
      <PanelCount n={n} spec={spec} testId="count" />
    </CountPanelProvider>,
  );
  fireEvent.click(document.querySelector('[data-testid="count"]')!);
  return within(document.body).getByTestId("bibliometrics-panel");
};

describe("the panel's item rows and header", () => {
  it("draws a paper with a title that opens the publication modal, its PMID with the copy icon, and the stage pill", () => {
    const panel = open({ key: "k", title: "T", note: "", kind: "items", n: 2, noun: ["paper", "papers"], rows: [paper(7), paper(8, null)] }, 2);
    const [staged, bare] = within(panel).getAllByTestId("portfolio-panel-item");
    expect(within(staged).getByTestId("bibliometrics-title-7").getAttribute("aria-haspopup")).toBe("dialog");
    expect(within(staged).getByRole("link", { name: "7" }).getAttribute("href")).toBe("https://pubmed.ncbi.nlm.nih.gov/7/");
    expect(within(staged).getByRole("button", { name: "Copy PMID" })).toBeTruthy();
    expect(staged.textContent).toContain("T1Early clinical research");
    expect(bare.textContent).toContain("No stage");
  });

  it("links a trial's NCT number to its ClinicalTrials.gov record, and shows none where there is none", () => {
    const trial = (id: string, nct: string | null): PortfolioItemRow => ({ kind: "trial", id, title: `Trial ${id}`, nct, meta: nct ? "Phase 2" : "Protocol P-2 · Phase 2", people: "", href: null });
    const panel = open({ key: "k", title: "T", note: "", kind: "items", n: 2, noun: ["trial", "trials"], rows: [trial("a", "NCT00000001"), trial("b", null)] }, 2);
    const [withNct, without] = within(panel).getAllByTestId("portfolio-panel-item");
    expect(within(withNct).getByRole("link", { name: "NCT00000001" }).getAttribute("href")).toBe("https://clinicaltrials.gov/study/NCT00000001");
    expect(within(without).queryByRole("link")).toBeNull();
    expect(without.textContent).toContain("Protocol P-2");
  });

  it("says a range the title already carries once, and shows the headshot of the scholar a list is about", () => {
    const rows = [paper(1)];
    const base = { key: "k", kind: "items" as const, n: 1, noun: ["paper", "papers"] as [string, string], rows };
    const repeated = open({ ...base, title: "Publications, 2020 to 2026: T0 Basic research", note: "2020 to 2026" }, 1);
    expect(repeated.querySelector("h2 + p")).toBeNull();
    expect(repeated.querySelector("[data-headshot-state]")).toBeNull();
    cleanup();
    const scholar = open({ ...base, title: "Example Person: T2 papers", note: "First or senior author, 2020 to 2026", who: { cwid: "abc1001", name: "Example Person" } }, 1);
    expect(scholar.querySelector("h2 + p")!.textContent).toBe("First or senior author, 2020 to 2026");
    expect(scholar.querySelector("[data-headshot-state]")).toBeTruthy();
  });

  it("returns focus to the count on close without reopening its tooltip", async () => {
    render(
      <CountPanelProvider query="" articles={{}}>
        <HoverTooltip text="Click for the list">
          <PanelCount n={1} spec={{ key: "k", title: "T", note: "", kind: "items", n: 1, noun: ["paper", "papers"], rows: [paper(1)] }} testId="count" />
        </HoverTooltip>
        <HoverTooltip text="Another tip">
          <button type="button">other</button>
        </HoverTooltip>
      </CountPanelProvider>,
    );
    const count = within(document.body).getByTestId("count");
    fireEvent.click(count);
    fireEvent.click(within(document.body).getByRole("button", { name: "Close list" }));
    expect(document.activeElement).toBe(count);
    await new Promise((r) => setTimeout(r, 50));
    expect(within(document.body).queryByRole("tooltip")).toBeNull();
    // Focus that is not the panel's hand-back still opens a tooltip.
    within(document.body).getByRole("button", { name: "other" }).focus();
    await waitFor(() => expect(within(document.body).getByRole("tooltip").textContent).toBe("Another tip"));
  });
});

describe("the panel's items lists", () => {
  it("loads page after page and stops at a short one, whatever the total says", async () => {
    const pages = [Array.from({ length: 25 }, (_, i) => paper(i)), Array.from({ length: 5 }, (_, i) => paper(25 + i))];
    const fetchMock = vi.fn(async (u: string) => {
      const page = Number(new URL(u, "http://x").searchParams.get("page"));
      return { ok: true, json: async () => ({ rows: pages[page - 1] ?? [], total: 60, pageSize: 25 }) };
    });
    vi.stubGlobal("fetch", fetchMock);
    const panel = open({ key: "k", title: "T", note: "", kind: "items", n: 60, noun: ["paper", "papers"], url: "/items?kind=papers" }, 60);
    await waitFor(() => expect(within(panel).getAllByTestId("portfolio-panel-item")).toHaveLength(25));
    fireEvent.click(within(panel).getByRole("button", { name: "Show more" }));
    await waitFor(() => expect(within(panel).getAllByTestId("portfolio-panel-item")).toHaveLength(30));
    expect(fetchMock.mock.calls.map((c) => new URL(c[0], "http://x").searchParams.get("page"))).toEqual(["1", "2"]);
    // 30 of the 60 counted, but the short page was the last: no more loading.
    expect(within(panel).queryByRole("button", { name: "Show more" })).toBeNull();
    expect(within(panel).getByTestId("bibliometrics-panel-count").textContent).toBe("60 papers");
  });

  it("pages inline rows without a request", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const n = PAGE + 5;
    const rows = Array.from({ length: n }, (_, i) => paper(i));
    const panel = open({ key: "k", title: "T", note: "", kind: "items", n, noun: ["paper", "papers"], rows }, n);
    expect(within(panel).getAllByTestId("portfolio-panel-item")).toHaveLength(PAGE);
    fireEvent.click(within(panel).getByRole("button", { name: "Show more" }));
    expect(within(panel).getAllByTestId("portfolio-panel-item")).toHaveLength(n);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
