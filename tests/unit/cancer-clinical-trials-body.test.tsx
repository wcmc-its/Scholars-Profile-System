/**
 * Report 30's page: not found while its flag is off or under a "View as" a
 * non-superuser started; five tabs (Physicians behind its own switch); every count a
 * link to its list; people by name, never by CWID. Every person, trial and
 * count here is invented.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";

const h = vi.hoisted(() => ({ load: vi.fn(), portfolio: vi.fn(), summary: vi.fn(), accrual: vi.fn() }));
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
vi.mock("@/lib/edit/cancer-open-trials", async (orig) => ({
  ...(await orig<typeof import("@/lib/edit/cancer-open-trials")>()),
  loadOpenTrials: h.portfolio,
}));

vi.mock("@/lib/edit/cancer-trials-summary", async (orig) => ({
  ...(await orig<typeof import("@/lib/edit/cancer-trials-summary")>()),
  loadSummaryData: h.summary,
}));

vi.mock("@/lib/edit/cancer-trials-accrual", async (orig) => ({
  ...(await orig<typeof import("@/lib/edit/cancer-trials-accrual")>()),
  loadAccrualData: h.accrual,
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
  render(
    <>
      {r.aside}
      {r.main}
    </>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("REPORT_CANCER_TRIALS", "on");
  vi.stubEnv("REPORT_CANCER_TRIALS_PHYSICIANS", "on");
  h.load.mockResolvedValue(TRIALS);
  h.portfolio.mockResolvedValue(null);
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
    await show({ view: "openings" });
    expect(h.load).toHaveBeenCalledWith("department", "D1");
    expect(screen.getByTestId("cancer-trials-years")).toBeTruthy();
  });
});

describe("Cancer clinical trials page — tabs", () => {
  it("five tabs that keep the unit; Summary is the default", async () => {
    await show();
    expect(h.summary).toHaveBeenCalled();
    expect(h.load).not.toHaveBeenCalled();
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((t) => t.textContent?.trim())).toEqual(["Summary", "Accrual", "Physicians", "Open trials", "Openings"]);
    expect(tabs.map((t) => t.getAttribute("aria-selected"))).toEqual(["true", "false", "false", "false", "false"]);
    // The default tab has the Download button; Openings does not.
    expect(screen.getByTestId("cancer-trials-download-note")).toBeTruthy();
    cleanup();
    await show({ view: "openings" });
    expect(screen.queryByTestId("cancer-trials-download-note")).toBeNull();
    cleanup();
    await show();
    expect(screen.getByTestId("cancer-trials-tab-accrual").getAttribute("href")).toBe(
      `${BASE}?center=D1&kind=department&view=accrual`,
    );
  });

  it("a center's links carry no kind", async () => {
    await show({ view: "openings" }, { kind: "center" });
    expect(h.load).toHaveBeenCalledWith("center", "D1");
    expect(screen.getByTestId("cancer-trials-tab-summary").getAttribute("href")).toBe(`${BASE}?center=D1&view=summary`);
  });

  it("open-trials says its data is not loaded, and reads no openings", async () => {
    await show({ view: "open-trials" });
    expect(screen.getByTestId("cancer-trials-not-loaded").textContent).toMatch(/not loaded yet\.$/);
    expect(screen.queryByTestId("cancer-trials-years")).toBeNull();
    expect(h.load).not.toHaveBeenCalled();
  });

  it.each(["accrual", "physicians"])("%s with nothing loaded says so", async (view) => {
    h.accrual.mockResolvedValue({ accrual: null, team: null, faculty: [], people: new Map(), facts: new Map() });
    await show({ view });
    expect(screen.getByRole("tabpanel").textContent).toMatch(/not loaded yet\.$/);
  });

  it.each(["off", ""])("REPORT_CANCER_TRIALS_PHYSICIANS %j: no Physicians tab, and the view is not found before any read", async (flag) => {
    vi.stubEnv("REPORT_CANCER_TRIALS_PHYSICIANS", flag);
    await show();
    expect(screen.getAllByRole("tab").map((t) => t.textContent?.trim())).toEqual(["Summary", "Accrual", "Open trials", "Openings"]);
    cleanup();
    await expect(show({ view: "physicians" })).rejects.toThrow("__NOT_FOUND__");
    expect(h.accrual).not.toHaveBeenCalled();
  });
});

describe("Cancer clinical trials page — Openings", () => {
  const OPEN = `${BASE}?center=D1&kind=department&view=openings&open=`;

  it("each count is a link to its list; a zero is not", async () => {
    await show({ view: "openings" });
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
    await show({ view: "openings", open: "all~sponsor~industry" });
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
    await show({ view: "openings", open: "2022" });
    const list = within(screen.getByTestId("cancer-trials-list"));
    expect(list.getByText("B study").closest("a")).toBeNull();
  });

  it("no trials: one line, no chart", async () => {
    h.load.mockResolvedValue([]);
    await show({ view: "openings" });
    expect(screen.getByTestId("cancer-trials-no-data")).toBeTruthy();
    expect(screen.queryByTestId("cancer-trials-years")).toBeNull();
  });
});

describe("Cancer clinical trials page — Open trials", () => {
  const base = { nctId: null, sponsorType: "Industry", div: null, target: null, total: 0, m12: 0, m6: 0, m1: 0 };
  const PORTFOLIO = {
    dataDate: "2026-10-14",
    trials: [
      { ...base, protocolNumber: "T-1", title: "Alpha", type: "Treatment", team: "Breast", dept: "Alchemy", div: "Potions",
        pi: { name: "Ada Anders", cwid: "aaa1001" }, opened: "2021-02-01", target: 10, total: 9, m12: 4, m6: 2, m1: 1 },
      { ...base, protocolNumber: "T-2", title: "Beta", type: "Treatment", team: "Lymphoma", dept: "Alchemy",
        pi: { name: "Bo Brandt", cwid: null }, opened: "2026-03-01" },
      { ...base, protocolNumber: "T-3", title: "Gamma", type: "Basic Science", team: "Breast", dept: "Alchemy",
        pi: null, opened: "2019-05-05", m12: 7 },
      { ...base, protocolNumber: "T-4", title: "Delta", type: "Treatment", team: "Breast", dept: "Astronomy",
        pi: null, opened: "2020-01-01", m12: 50 },
    ],
  };

  it("a department sees its own trials, Treatment by default, each count a link", async () => {
    h.portfolio.mockResolvedValue(PORTFOLIO);
    await show({ view: "open-trials" });
    const rows = screen.getAllByTestId("open-trials-row");
    expect(rows.map((r) => r.querySelector("td span")?.textContent)).toEqual(["Alpha", "Beta"]);
    expect(rows[0].textContent).toContain("at or near target");
    expect(rows[0].textContent).not.toContain("aaa1001");
    expect(rows[1].textContent).toContain("Bo Brandt");
    expect(screen.getByLabelText("Subjects, last 12 months: 4").getAttribute("href")).toBe(
      `${BASE}?center=D1&kind=department&view=open-trials#open-trials-list`,
    );
    expect(screen.getByLabelText("At or near target: 1").getAttribute("href")).toBe(
      `${BASE}?center=D1&kind=department&view=open-trials&flag=near#open-trials-list`,
    );
    expect(screen.getByTestId("open-trials-data-date").textContent).toContain("October 14, 2026");
  });

  it("no portfolio load: says so", async () => {
    await show({ view: "open-trials" });
    expect(screen.getByTestId("cancer-trials-not-loaded")).toBeTruthy();
  });
});

describe("Cancer clinical trials page — Summary", () => {
  const ot = { nctId: null, sponsorType: null, team: "Breast", pi: null, target: null, total: 0, m6: 0, m1: 0 };
  const alchemy = { cwid: "aaa1001", name: "Ada Anders", deptName: "Alchemy", deptCode: "D1", divCode: null };
  const astro = { cwid: "bbb2002", name: "Bo Brandt", deptName: "Astronomy", deptCode: "D2", divCode: null };
  const award = { core: "R01CA111111", sponsor: "National Cancer Institute", kind: "nih", pct: 40, reviewed: false, title: "Lanterns", endYear: "2028" };
  const DATA = {
    portfolio: {
      dataDate: "2026-10-14",
      trials: [
        { ...ot, protocolNumber: "T-1", title: "Alpha", type: "Treatment", dept: "Alchemy", div: null, opened: "2019-01-01", m12: 0 },
        { ...ot, protocolNumber: "T-2", title: "Beta", type: "Supportive Care", dept: "Alchemy", div: null, opened: "2026-01-01", m12: 6 },
        { ...ot, protocolNumber: "T-3", title: "Gamma", type: "Treatment", dept: "Astronomy", div: null, opened: "2022-01-01", m12: 9 },
      ],
    },
    accrual: { dataDate: "2026-11-30", rows: [{ cwid: "aaa1001", name: null, year: 2024, subjects: 5 }] },
    awards: { cycle: "c1", asOf: "2026-12-14", list: [{ ...award, cwid: "aaa1001" }, { ...award, core: "R01CA222222", cwid: "bbb2002" }] },
    faculty: [alchemy, astro],
    people: new Map([["aaa1001", alchemy], ["bbb2002", astro]]),
  };

  it("a department: its tiles link to Open trials; awards by name; other departments' totals do not link", async () => {
    h.summary.mockResolvedValue(DATA);
    await show({ view: "summary" });
    const D = `${BASE}?center=D1&kind=department`;
    expect(screen.getByLabelText("Open cancer trials: 2").getAttribute("href")).toBe(`${D}&view=open-trials&protocol=all#open-trials-list`);
    expect(screen.getByLabelText("Other trials: 1").getAttribute("href")).toBe(`${D}&view=open-trials&protocol=other#open-trials-list`);
    expect(screen.getByLabelText("Stalled treatment trials: 1").getAttribute("href")).toBe(`${D}&view=open-trials&flag=stall#open-trials-list`);
    const awards = screen.getAllByTestId("summary-award-row");
    expect(awards).toHaveLength(1);
    expect(awards[0].textContent).toContain("Ada Anders");
    expect(awards[0].textContent).not.toContain("aaa1001");
    expect(awards[0].textContent).toContain("not yet reviewed");
    const [mine, other] = screen.getAllByTestId("summary-department-row");
    expect(mine.textContent).toContain("Alchemy");
    expect(mine.querySelectorAll("a").length).toBeGreaterThan(0);
    expect(other.textContent).toContain("Astronomy");
    expect(other.querySelectorAll("a")).toHaveLength(0);
    expect(screen.getByTestId("summary-accrual").textContent).toContain("2026 through November 30, 2026");
  });

  it("nothing loaded: says so per section", async () => {
    h.summary.mockResolvedValue({ portfolio: null, accrual: null, awards: null, faculty: [], people: new Map() });
    await show({ view: "summary" });
    expect(screen.getByTestId("summary-accrual").textContent).toContain("not loaded yet");
    expect(screen.getByTestId("summary-tiles").textContent).toContain("portfolio not loaded");
  });
});

describe("Cancer clinical trials page — Accrual and Physicians", () => {
  const ada = { cwid: "aaa1001", name: "Ada Anders", deptName: "Alchemy", deptCode: "D1", divCode: null };
  const bo = { cwid: "bbb2002", name: "Bo Brandt", deptName: "Alchemy", deptCode: "D1", divCode: null };
  const cy = { cwid: "ccc3003", name: "Cy Coll", deptName: "Astronomy", deptCode: "D2", divCode: null };
  const fact = (o: object) => ({ arrived: 2010, md: true, title: "Professor", divName: null, left: null, ended: null, ...o });
  const DATA = {
    portfolio: null,
    awards: null,
    accrual: {
      dataDate: "2026-11-30",
      rows: [
        { cwid: "aaa1001", name: null, year: 2025, subjects: 7 },
        { cwid: "aaa1001", name: null, year: 2010, subjects: 1 },
        { cwid: "ccc3003", name: null, year: 2026, subjects: 2 },
        { cwid: null, name: "Doe, Dee", year: 2025, subjects: 1 },
        { cwid: null, name: null, year: 2025, subjects: 9 },
      ],
    },
    team: {
      dataDate: "2026-11-30",
      rows: [
        { team: "BREAST", cwid: "aaa1001", name: null, year: 2025, subjects: 5 },
        { team: "GU", cwid: "ccc3003", name: null, year: 2026, subjects: 2 },
      ],
    },
    faculty: [ada, bo],
    people: new Map([["aaa1001", ada], ["bbb2002", bo], ["ccc3003", cy]]),
    facts: new Map([
      ["aaa1001", fact({})],
      ["bbb2002", fact({ arrived: 2026 })],
      ["ccc3003", fact({ left: "2026-06" })],
    ]),
  };
  const D = `${BASE}?center=D1&kind=department`;

  it("Accrual, a department: its physicians only; the rest of the all-treatment count is its own row; counts open physician rows", async () => {
    h.accrual.mockResolvedValue(DATA);
    await show({ view: "accrual", lt: "none" });
    const table = screen.getByTestId("accrual-by-team");
    expect(table.textContent).toContain("Breast");
    expect(table.textContent).not.toContain("Genitourinary");
    expect(screen.getByLabelText("Subjects in no team table: 2").getAttribute("href")).toBe(
      `${D}&view=accrual&lt=none#accrual-list`,
    );
    expect(screen.getByTestId("accrual-no-team").textContent).toContain("no gynecologic oncology table");
    const list = screen.getByTestId("accrual-list");
    expect(list.textContent).toContain("Ada Anders");
    expect(list.textContent).toContain("2 subjects in 1 row");
    expect(list.textContent).not.toContain("aaa1001");
    expect(screen.getAllByLabelText("All disease teams, 2025: 7")[0].getAttribute("href")).toBe(
      `${D}&view=accrual&lt=all&ly=2025#accrual-list`,
    );
  });

  it("Accrual, leave out: a second figure without the physician", async () => {
    h.accrual.mockResolvedValue(DATA);
    await show({ view: "accrual", leave: "aaa1001" }, { kind: "center" });
    expect(screen.getAllByLabelText("All disease teams, 2025, leaving out Ada Anders: 1")[0].getAttribute("href")).toContain("&lw=1");
  });

  it("Physicians, a department: rows by name, never-enrolled shares, other departments' totals do not link", async () => {
    h.accrual.mockResolvedValue(DATA);
    await show({ view: "physicians", names: "ever~any" });
    const rows = screen.getByTestId("physicians-table").textContent!;
    expect(rows).toContain("Ada Anders");
    expect(rows).not.toContain("Cy Coll");
    expect(rows).not.toContain("aaa1001");
    expect(screen.getByLabelText("No enrollment ever: 1").getAttribute("href")).toBe(
      `${D}&view=physicians&names=ever%7Eany#physicians-names`,
    );
    expect(screen.getByTestId("physicians-names").textContent).toContain("Bo Brandt");
    const all = screen.getByTestId("physicians-all-departments");
    const [astronomy] = within(all).getAllByRole("row").filter((r) => r.textContent?.includes("Astronomy"));
    expect(astronomy.querySelectorAll("a")).toHaveLength(0);
  });

  it("Physicians, the center: unmatched names and leavers are marked, no never-enrolled shares until a department is picked", async () => {
    h.accrual.mockResolvedValue(DATA);
    await show({ view: "physicians" }, { kind: "center" });
    const rows = screen.getByTestId("physicians-table").textContent!;
    expect(rows).toContain("Dee Doe");
    expect(rows).toContain("name not matched");
    expect(rows).toContain("full-time appointment ended Jun 2026");
    expect(screen.getByTestId("physicians-never-pick")).toBeTruthy();
    expect(screen.queryByTestId("physicians-never")).toBeNull();
  });
});
