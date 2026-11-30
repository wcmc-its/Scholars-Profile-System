/**
 * Report 26's side-panel list route (`GET …/translational-portfolio/items`):
 * the report's gate, and for a scholar-scoped list (`cwid`) also the check
 * their portfolio link uses, since the report's gate is wider. The db is
 * mocked; the fixture CWIDs are invented.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  session: vi.fn(),
  canView: vi.fn(),
  access: vi.fn(),
  items: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ db: { read: {}, write: {} }, prisma: {} }));
vi.mock("@/lib/auth/effective-identity", () => ({ getEffectiveEditSession: h.session }));
vi.mock("@/lib/auth/partner-login", () => ({ getPartnerEditSession: async () => null }));
vi.mock("@/lib/edit/bibliometrics-access", () => ({ loadBibliometricsAccess: h.access }));
vi.mock("@/lib/edit/translational-portfolio-report", async (actual) => ({
  ...(await actual<typeof import("@/lib/edit/translational-portfolio-report")>()),
  isTranslationalPortfolioReportEnabled: () => true,
  canViewTranslationalPortfolioReport: h.canView,
  loadPortfolioItems: h.items,
}));

import { GET } from "@/app/api/edit/reports/translational-portfolio/items/route";

const get = (qs: string) => GET(new Request(`http://x/api/edit/reports/translational-portfolio/items?${qs}`));

beforeEach(() => {
  vi.clearAllMocks();
  h.session.mockResolvedValue({ cwid: "view001", isSuperuser: false, isCommsSteward: false });
  h.canView.mockResolvedValue(true);
  h.access.mockResolvedValue(new Set<string>());
  h.items.mockResolvedValue({ total: 0, pageSize: 25, rows: [] });
});

describe("the side panel's lists", () => {
  it("serves a page of the report's scope", async () => {
    const res = await get("unit=dept:N1&from=2021&to=2024&stage=T1&kind=papers&page=2");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(h.items.mock.calls[0][0]).toMatchObject({ units: ["dept:N1"], from: 2021, to: 2024, stages: ["T1"], page: 2, cwid: null });
    expect(h.items.mock.calls[0].slice(1)).toEqual(["papers", false, false]);
  });

  it("passes start=1 through: a Stage mix trial year counts the trials starting in it", async () => {
    await get("from=2022&to=2022&kind=trials&start=1");
    expect(h.items.mock.calls[0].slice(1)).toEqual(["trials", false, true]);
  });

  it("opens one scholar's list only for a viewer who may open their portfolio", async () => {
    expect((await get("cwid=abc1234&kind=grants")).status).toBe(403);
    expect(h.access).toHaveBeenCalledWith(["abc1234"]);
    expect(h.items).not.toHaveBeenCalled();
    h.access.mockResolvedValue(new Set(["abc1234"]));
    expect((await get("cwid=abc1234&kind=papers&staged=1")).status).toBe(200);
    expect(h.items.mock.calls[0].slice(1)).toEqual(["papers", true, false]);
  });

  it("is closed without report 26 and refuses an unknown list", async () => {
    expect((await get("kind=nope")).status).toBe(400);
    h.canView.mockResolvedValue(false);
    expect((await get("kind=papers")).status).toBe(403);
    expect(h.items).not.toHaveBeenCalled();
  });
});
