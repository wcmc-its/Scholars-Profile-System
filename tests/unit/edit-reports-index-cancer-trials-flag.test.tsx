/**
 * `/edit/reports` and report 30's flag: the card shows only while
 * REPORT_CANCER_TRIALS is on, so it never shows and then 404s. The page is the
 * real one over the real `reportNumbersForUnit`, drawn by the real index; only
 * the session, the unit roster and the reads are stubbed (the scaffold of
 * `edit-reports-index-page-mode.test.tsx`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const h = vi.hoisted(() => ({ session: vi.fn(), units: vi.fn() }));

vi.mock("next/navigation", () => ({
  notFound: vi.fn(() => {
    throw new Error("__NOT_FOUND__");
  }),
  redirect: vi.fn(),
}));
vi.mock("@/lib/auth/effective-identity", () => ({ getEffectiveEditSession: h.session }));
vi.mock("@/lib/edit/cancer-center-reports", async (orig) => {
  const real = await orig<typeof import("@/lib/edit/cancer-center-reports")>();
  return {
    ...real,
    loadReportableUnitsForActor: h.units,
    // Every report the unit gets is live, so each card is a link.
    loadReportLiveness: async (units: ReadonlyArray<{ code: string; kind: "department" }>) =>
      new Map(
        units.map((u) => {
          const perReport = real.reportNumbersForUnit(u.kind).map((n) => ({ n, live: true, lastRefreshedAt: null }));
          return [u.code, { perReport, liveCount: perReport.length, totalCount: perReport.length, lastRefreshedAt: null }];
        }),
      ),
  };
});
vi.mock("@/components/edit/console-shell", () => ({
  ConsoleShell: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/lib/edit/honor-queue", () => ({
  isHonorsQueueTabVisible: () => false,
  countPendingHonors: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/edit/slug-request", () => ({
  isSlugRequestEnabled: () => false,
  countPendingSlugRequests: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/edit/manageable-units", () => ({
  unitEditHref: (kind: string, code: string) => `/edit/${kind}/${code}`,
}));
vi.mock("@/lib/edit/report-access", () => ({
  getReportScopes: vi.fn().mockResolvedValue(new Set()),
  listReportAccess: vi.fn().mockResolvedValue([]),
  canManageReportAccess: () => false,
  MENTORED_PUBS_REPORT: "mentored-publications",
  MENTORED_PUBS_SCOPE_OPTIONS: [["*", "All programs"]],
  ARTICLE_COUNT_REPORT: "article-count",
  HIGH_IMPACT_PUBS_REPORT: "high-impact-publications",
}));
vi.mock("@/lib/edit/article-count-report", () => ({
  canViewArticleCountReport: vi.fn().mockResolvedValue(false),
}));
vi.mock("@/lib/edit/policy-citations-report", () => ({
  canViewPolicyCitationsReport: vi.fn().mockResolvedValue(false),
  POLICY_CITATIONS_ACCESS_RULE: "",
}));
vi.mock("@/lib/db", () => ({
  db: { read: { reportMeta: { findMany: vi.fn().mockResolvedValue([]) } }, write: {} },
}));

import EditReportsIndexPage from "@/app/edit/reports/page";

const ROW = "reports-index-row-alch-";

async function showIndex() {
  render(<>{await EditReportsIndexPage({ searchParams: Promise.resolve({}) })}</>);
}

beforeEach(() => {
  h.session.mockResolvedValue({ cwid: "own0001", isSuperuser: false, isCommsSteward: false });
  h.units.mockResolvedValue([{ code: "alch", name: "Alchemy", kind: "department", centerType: null }]);
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("/edit/reports — the Cancer clinical trials card", () => {
  it("flag on: the department's card links to the report", async () => {
    vi.stubEnv("REPORT_CANCER_TRIALS", "on");
    await showIndex();
    expect(screen.getByTestId(`${ROW}29`)).toBeTruthy();
    expect(screen.getByTestId(`${ROW}30`).getAttribute("href")).toBe(
      "/edit/reports/cancer-clinical-trials?center=alch&kind=department",
    );
  });

  it.each(["off", ""])("flag %j: no card, the unit's other reports unchanged", async (flag) => {
    vi.stubEnv("REPORT_CANCER_TRIALS", flag);
    await showIndex();
    expect(screen.getByTestId(`${ROW}3`)).toBeTruthy();
    expect(screen.getByTestId(`${ROW}29`)).toBeTruthy();
    expect(screen.queryByTestId(`${ROW}30`)).toBeNull();
    expect(screen.queryByText("Cancer clinical trials")).toBeNull();
  });
});
