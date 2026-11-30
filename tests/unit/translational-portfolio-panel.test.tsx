/**
 * The side panel's `items` lists (report 26): a `url` list loads a page at a
 * time and stops at a short page, even when the count it opened from is
 * higher (the nightly counts can run ahead of the live rows); inline rows
 * page locally.
 */
import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CountPanelProvider, PAGE, PanelCount } from "@/components/edit/bibliometrics-count-panel";
import type { PortfolioItemRow } from "@/lib/edit/translational-portfolio-report";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const paper = (i: number): PortfolioItemRow => ({ kind: "paper", id: String(i), title: `Paper ${i}`, journal: null, year: 2024, stage: "T1", href: null });

const open = (spec: Parameters<typeof PanelCount>[0]["spec"], n: number) => {
  render(
    <CountPanelProvider query="" articles={{}}>
      <PanelCount n={n} spec={spec} testId="count" />
    </CountPanelProvider>,
  );
  fireEvent.click(document.querySelector('[data-testid="count"]')!);
  return within(document.body).getByTestId("bibliometrics-panel");
};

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
