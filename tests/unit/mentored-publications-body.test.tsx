/**
 * Report 7's page body (`mentored-publications-body.tsx`): the filter chips,
 * to report 26's rules — directly above the headline numbers, one chip per
 * filter with every value by name, the defaults grey. Loaders are stubbed;
 * the fixture has no people.
 */
import { cleanup, render, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: { read: {}, write: {} }, prisma: {} }));
vi.mock("@/lib/api/data-quality", async (orig) => ({
  ...(await orig<typeof import("@/lib/api/data-quality")>()),
  loadDataQualityFacets: vi.fn(async () => ({ roleCategories: [], departments: [], centers: [], institutions: [] })),
}));
vi.mock("@/lib/edit/mentored-publications-report", async (orig) => ({
  ...(await orig<typeof import("@/lib/edit/mentored-publications-report")>()),
  loadUnitMentorCwids: vi.fn(async () => null),
  loadMentoredGradYears: vi.fn(async () => [2026, 2025, 2024]),
  loadMentoredPublicationsReport: vi.fn(async () => ({
    summary: [],
    detail: [],
    publications: [],
    generatedAt: new Date(0),
    filters: { pubs: "mentored" },
    allPubsLoaded: null,
    droppedUnresolved: 0,
    droppedNoCwid: 0,
    droppedNoCwidMentees: [],
  })),
}));

import { renderMentoredPublicationsReport } from "@/components/edit/reports/mentored-publications-body";
import type { PersonReportProps } from "@/components/edit/reports/report-registry";

afterEach(cleanup);

const BASE = "/edit/reports/mentored-publications";

async function renderBody(searchParams: Record<string, string | string[]> = {}) {
  const { main } = await renderMentoredPublicationsReport({
    scopes: new Set(["*"]),
    searchParams,
    basePath: BASE,
  } as unknown as PersonReportProps);
  return render(<>{main}</>);
}

const hrefOf = (el: HTMLElement) => new URL(el.getAttribute("href")!, "http://x");

describe("report 7 body — filter chips", () => {
  it("the defaults are grey; several values are one chip by name, removing the whole filter; the chips sit above the numbers", async () => {
    const bare = await renderBody();
    const grey = bare.getByTestId("mentored-pubs-chips");
    // The graduation years, types, window and publication set always have a value: nothing comes off.
    expect(within(grey).queryByRole("link")).toBeNull();
    expect(grey.compareDocumentPosition(bare.getByTestId("mentored-pubs-stats")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    cleanup();

    const q = await renderBody({ mtype: "aoc,thesis,postdoc", pubyear: "2023,2024,2025", position: ["first", "last"] });
    const chips = q.getByTestId("mentored-pubs-chips");
    expect(chips.textContent).toContain("Mentorship:MD; PhD / MD-PhD thesis advisor; Postdoc supervisor");
    expect(chips.textContent).toContain("Publication year:2023; 2024; 2025");
    expect(chips.textContent).not.toMatch(/\d+ (types|years)/);
    const years = hrefOf(within(chips).getByRole("link", { name: /^Remove Publication year/ }));
    expect(years.searchParams.getAll("pubyear")).toEqual([]);
    expect(years.searchParams.toString()).toMatch(/position/);
    const types = hrefOf(within(chips).getByRole("link", { name: /^Remove Mentorship/ }));
    expect(types.searchParams.getAll("mtype")).toEqual([]);
    expect(types.searchParams.toString()).toMatch(/pubyear/);
    expect(within(chips).getAllByText(/^Author position:?$/)).toHaveLength(1);
  });
});
