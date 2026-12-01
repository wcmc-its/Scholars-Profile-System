/**
 * Reports 15 and 16: the People section's hidden empty `type` input. It says
 * the Person type group was submitted, so a form sent with every box unticked
 * means every person type, not the full-time faculty default a URL with no
 * `type` gets (`reportPersonTypes`, `lib/edit/person-filter.ts`). Loaders are
 * mocked at the module boundary.
 */
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: { read: {}, write: {} } }));
vi.mock("@/lib/api/data-quality", () => ({
  loadDataQualityFacets: async () => ({
    roleCategories: [
      { value: "full_time_faculty", label: "Full-time faculty", count: 3 },
      { value: "postdoc", label: "Postdoc", count: 2 },
    ],
    departments: [],
    centers: [{ value: "center:C7", label: "Sample Center", count: 2 }],
    institutions: [],
  }),
}));
vi.mock("@/lib/edit/nih-biosketch-report", async (orig) => ({
  ...(await orig<typeof import("@/lib/edit/nih-biosketch-report")>()),
  loadNihBiosketchReport: async () => ({
    totals: { scholars: 0, biosketches: 0, withOrcid: 0, withMyncbi: 0, flagged: 0 },
    scholars: [],
    matched: 0,
  }),
}));
vi.mock("@/lib/edit/myncbi-discrepancy-report", async (orig) => ({
  ...(await orig<typeof import("@/lib/edit/myncbi-discrepancy-report")>()),
  loadMyncbiDiscrepancyReport: async () => ({
    totals: {
      scholars: 0,
      listed: 0,
      matched: 0,
      missing: 0,
      withMissing: 0,
      byReciter: { pending: 0, rejected: 0, none: 0 },
      notAuthored: 0,
      suspect: 0,
      extra: 0,
    },
    scholars: [],
    matched: 0,
  }),
}));

import { renderMyncbiDiscrepanciesReport } from "@/components/edit/reports/myncbi-discrepancies-body";
import { renderNihBiosketchesReport } from "@/components/edit/reports/nih-biosketches-body";
import { reportPersonTypes } from "@/lib/edit/person-filter";

const requestSubmit = HTMLFormElement.prototype.requestSubmit;
beforeEach(() => {
  // A tick submits the form (`PersonFilterFacets`); nothing to navigate to here.
  HTMLFormElement.prototype.requestSubmit = vi.fn();
});
afterEach(() => {
  HTMLFormElement.prototype.requestSubmit = requestSubmit;
  cleanup();
});

const REPORTS = {
  "15": { body: renderNihBiosketchesReport, form: "nih-biosketch-filters" },
  "16": { body: renderMyncbiDiscrepanciesReport, form: "myncbi-discrepancy-filters" },
} as const;

describe.each(Object.keys(REPORTS) as (keyof typeof REPORTS)[])("report %s: the People form", (n) => {
  const form = async (searchParams: Record<string, string | string[]>) => {
    const out = await REPORTS[n].body({ searchParams, basePath: "/edit/reports/x" } as never);
    return render(<>{out.main}</>).getByTestId(REPORTS[n].form) as HTMLFormElement;
  };
  /** What the form would send as `type`, as the report's parser reads it. */
  const sent = (f: HTMLFormElement) => {
    const q = new URLSearchParams();
    for (const v of new FormData(f).getAll("type")) q.append("type", String(v));
    return reportPersonTypes(q);
  };

  it("opens on full-time faculty, and sends the empty `type` marker beside it", async () => {
    const f = await form({});
    expect(new FormData(f).getAll("type")).toEqual(["", "full_time_faculty"]);
    expect(sent(f)).toEqual(["full_time_faculty"]);
  });

  it("the last person type unticked is sent as every person type, not as the default", async () => {
    const f = await form({});
    fireEvent.click(within(f).getByRole("button", { name: /Full-time faculty/ }));
    expect(new FormData(f).getAll("type")).toEqual([""]);
    expect(sent(f)).toEqual([]);
  });

  it("a center alone opens on every person type: none ticked", async () => {
    const f = await form({ unit: "center:C7" });
    expect(new FormData(f).getAll("type")).toEqual([""]);
    expect(new FormData(f).getAll("unit")).toEqual(["center:C7"]);
  });
});
