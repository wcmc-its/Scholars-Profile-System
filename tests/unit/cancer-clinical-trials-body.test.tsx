/**
 * Report 30's page: not found while its flag is off or under a "View as" a
 * non-superuser started; five tabs, only Openings with data; every count a
 * link to its list; people by name, never by CWID. Every person, trial and
 * count here is invented.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";

const h = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock("next/navigation", () => ({
  notFound: vi.fn(() => {
    throw new Error("__NOT_FOUND__");
  }),
}));
vi.mock("@/lib/db", () => ({ db: { read: {}, write: {} } }));
vi.mock("@/lib/edit/cancer-clinical-trials-report", async (orig) => ({
  ...(await orig<typeof import("@/lib/edit/cancer-clinical-trials-report")>()),
  loadTrialOpenings: h.load,
}));

import { renderCancerClinicalTrialsReport } from "@/components/edit/reports/cancer-clinical-trials-body";
import type { OpenedTrial } from "@/lib/edit/cancer-clinical-trials-report";

const BASE = "/edit/reports/cancer-clinical-trials";
const VIEWER = { cwid: "zzz9009", isSuperuser: false };

function trial(over: Partial<OpenedTrial>): OpenedTrial {
  return {
    protocolNumber: "P-1",
    nctNumber: "NCT00000001",
    title: "A study",
    sponsor: "Acme Pharma",
    sponsorType: "industry",
    phaseKey: "2",
    status: "OPEN TO ACCRUAL",
    opened: "2024-03-05",
    year: 2024,
    pis: [{ cwid: "aaa1001", name: "Ada Anders" }],
    ...over,
  };
}
const TRIALS = [
  trial({}),
  trial({ protocolNumber: "P-2", nctNumber: null, title: "B study", sponsorType: "nih", phaseKey: "1", opened: "2022-11-30", year: 2022 }),
  trial({ protocolNumber: "P-3", title: "C study", opened: null, year: null }),
];

async function show(sp: Record<string, string> = {}, o: { kind?: string; session?: object } = {}) {
  const r = await renderCancerClinicalTrialsReport({
    n: "30",
    code: "D1",
    kind: o.kind ?? "department",
    ctx: { unit: { name: "Alchemy" } },
    session: o.session ?? VIEWER,
    searchParams: sp,
    basePath: BASE,
  } as never);
  render(<>{r.main}</>);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("REPORT_CANCER_TRIALS", "on");
  h.load.mockResolvedValue(TRIALS);
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("Cancer clinical trials page — who gets it", () => {
  it.each(["off", ""])("not found while REPORT_CANCER_TRIALS is %j, before any read", async (flag) => {
    vi.stubEnv("REPORT_CANCER_TRIALS", flag);
    await expect(show({}, { session: { cwid: "adm0001", isSuperuser: true } })).rejects.toThrow("__NOT_FOUND__");
    expect(h.load).not.toHaveBeenCalled();
  });

  it("not found under a View as a non-superuser started, before any read", async () => {
    await expect(show({}, { session: { ...VIEWER, sensitiveDashboardsBlocked: true } })).rejects.toThrow(
      "__NOT_FOUND__",
    );
    expect(h.load).not.toHaveBeenCalled();
  });

  it("opens for the unit gate's viewer with the flag on", async () => {
    await show();
    expect(h.load).toHaveBeenCalledWith("department", "D1");
    expect(screen.getByTestId("cancer-trials-years")).toBeTruthy();
  });
});

describe("Cancer clinical trials page — tabs", () => {
  it("five tabs that keep the unit; Openings is the default", async () => {
    await show();
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((t) => t.textContent?.trim())).toEqual(["Summary", "Accrual", "Physicians", "Open trials", "Openings"]);
    expect(tabs.map((t) => t.getAttribute("aria-selected"))).toEqual(["false", "false", "false", "false", "true"]);
    expect(screen.getByTestId("cancer-trials-tab-accrual").getAttribute("href")).toBe(
      `${BASE}?center=D1&kind=department&view=accrual`,
    );
  });

  it("a center's links carry no kind", async () => {
    await show({}, { kind: "center" });
    expect(h.load).toHaveBeenCalledWith("center", "D1");
    expect(screen.getByTestId("cancer-trials-tab-summary").getAttribute("href")).toBe(`${BASE}?center=D1&view=summary`);
  });

  it.each(["summary", "accrual", "physicians", "open-trials"])("%s says its data is not loaded, and reads nothing", async (view) => {
    await show({ view });
    expect(screen.getByTestId("cancer-trials-not-loaded").textContent).toMatch(/not loaded yet\.$/);
    expect(screen.queryByTestId("cancer-trials-years")).toBeNull();
    expect(h.load).not.toHaveBeenCalled();
  });
});

describe("Cancer clinical trials page — Openings", () => {
  const OPEN = `${BASE}?center=D1&kind=department&view=openings&open=`;

  it("each count is a link to its list; a zero is not", async () => {
    await show();
    expect(screen.getByLabelText("All trials: 3").getAttribute("href")).toBe(`${OPEN}all#cancer-trials-list`);
    expect(screen.getByLabelText("Trials opened in 2024: 1").getAttribute("href")).toBe(`${OPEN}2024#cancer-trials-list`);
    expect(screen.getByLabelText("Trials with no opening date on file: 1").getAttribute("href")).toBe(
      `${OPEN}undated#cancer-trials-list`,
    );
    const years = within(screen.getByTestId("cancer-trials-years"));
    expect(years.getByText("2023")).toBeTruthy();
    expect(years.queryByLabelText(/Trials opened in 2023/)).toBeNull();
    const sponsor = within(screen.getByTestId("cancer-trials-by-sponsor"));
    expect(sponsor.getByLabelText("Industry, 2024: 1").getAttribute("href")).toBe(
      `${OPEN}2024~sponsor~industry#cancer-trials-list`,
    );
    expect(sponsor.getByLabelText("Industry, all years: 2").getAttribute("href")).toBe(
      `${OPEN}all~sponsor~industry#cancer-trials-list`,
    );
    const phase = within(screen.getByTestId("cancer-trials-by-phase"));
    expect(phase.getByLabelText("Phase 1, 2022: 1").getAttribute("href")).toBe(
      `${OPEN}2022~phase~1#cancer-trials-list`,
    );
    // No list until a count is clicked.
    expect(screen.queryByTestId("cancer-trials-list")).toBeNull();
  });

  it("an opened count lists its trials, the PI by name and never by CWID", async () => {
    await show({ open: "all~sponsor~industry" });
    const list = within(screen.getByTestId("cancer-trials-list"));
    expect(list.getByRole("heading").textContent).toContain("All years, Industry: 2 trials");
    const rows = list.getAllByTestId("cancer-trials-list-row");
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain("A study");
    expect(rows[0].textContent).toContain("Phase 2");
    expect(rows[0].textContent).toContain("Acme Pharma (Industry)");
    expect(rows[0].textContent).toContain("opened 2024-03-05");
    expect(rows[0].textContent).toContain("Principal Investigator: Ada Anders");
    expect(rows[0].textContent).not.toContain("aaa1001");
    expect(rows[1].textContent).toContain("no opening date on file");
    expect(list.getByText("A study").getAttribute("href")).toBe("https://clinicaltrials.gov/study/NCT00000001");
    expect(list.getByText("Close list").getAttribute("href")).toBe(`${BASE}?center=D1&kind=department&view=openings`);
  });

  it("a trial with no registration is not a link", async () => {
    await show({ open: "2022" });
    const list = within(screen.getByTestId("cancer-trials-list"));
    expect(list.getByText("B study").closest("a")).toBeNull();
  });

  it("no trials: one line, no chart", async () => {
    h.load.mockResolvedValue([]);
    await show();
    expect(screen.getByTestId("cancer-trials-no-data")).toBeTruthy();
    expect(screen.queryByTestId("cancer-trials-years")).toBeNull();
  });
});
