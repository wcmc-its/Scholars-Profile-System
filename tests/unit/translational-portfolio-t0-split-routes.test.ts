/**
 * Report 26's T0 split at its two routes: the side panel's lists
 * (`…/translational-portfolio/items`) and the `.xlsx` download. The split's
 * narrowing (`part`, `therapy`) and labels reach the loaders only for a viewer
 * who can see the split: the flag on and a WCM sign-in. A Cornell Ithaca
 * partner session, and anyone while the flag is off, gets the call the route
 * made before, whatever the URL asks. The loaders are mocked; fixture
 * identifiers are invented.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ session: vi.fn(), partner: vi.fn(), items: vi.fn(), load: vi.fn(), build: vi.fn() }));

vi.mock("@/lib/db", () => ({ db: { read: {}, write: {} }, prisma: {} }));
vi.mock("@/lib/auth/effective-identity", () => ({ getEffectiveEditSession: h.session }));
vi.mock("@/lib/auth/partner-login", () => ({ getPartnerEditSession: h.partner }));
vi.mock("@/lib/edit/bibliometrics-access", () => ({ loadBibliometricsAccess: async () => new Set<string>() }));
vi.mock("@/lib/edit/translational-portfolio-report", async (actual) => ({
  ...(await actual<typeof import("@/lib/edit/translational-portfolio-report")>()),
  isTranslationalPortfolioReportEnabled: () => true,
  canViewTranslationalPortfolioReport: async () => true,
  loadPortfolioChoices: async () => ({ facets: {}, labels: new Map(), areas: [] }),
  loadPortfolioItems: h.items,
  loadPortfolio: h.load,
  buildPortfolioWorkbook: h.build,
}));

import { GET as items } from "@/app/api/edit/reports/translational-portfolio/items/route";
import { GET as download } from "@/app/api/edit/reports/translational-portfolio/route";

const WCM = { cwid: "view001", isSuperuser: false, isCommsSteward: false };
const PARTNER = { cwid: "net1@cornell.edu", isSuperuser: false, isCommsSteward: false };
const getItems = (qs: string) => items(new Request(`http://x/api/edit/reports/translational-portfolio/items?${qs}`));
const getXlsx = () => download(new Request("http://x/api/edit/reports/translational-portfolio?from=2021&to=2024"));

beforeEach(() => {
  vi.clearAllMocks();
  h.session.mockResolvedValue(WCM);
  h.partner.mockResolvedValue(null);
  h.items.mockResolvedValue({ total: 0, pageSize: 25, rows: [] });
  h.load.mockResolvedValue({});
  h.build.mockResolvedValue(Buffer.from("xlsx"));
});
afterEach(() => vi.unstubAllEnvs());

describe("the side panel's lists and the T0 split", () => {
  it("flag off: part and therapy do nothing, and the loader is called as before", async () => {
    vi.stubEnv("REPORT_T0_SUBSTAGE", "off");
    expect((await getItems("stage=T0&kind=papers&part=animal&therapy=1")).status).toBe(200);
    expect(h.items.mock.calls[0].slice(1)).toEqual(["papers", false, false]);
  });

  it("a partner session with the flag on: the same, never the labels", async () => {
    vi.stubEnv("REPORT_T0_SUBSTAGE", "on");
    h.session.mockResolvedValue(null);
    h.partner.mockResolvedValue(PARTNER);
    expect((await getItems("stage=T0&kind=grants&part=mech&therapy=1")).status).toBe(200);
    expect(h.items.mock.calls[0].slice(1)).toEqual(["grants", false, false]);
  });

  it("a WCM sign-in with the flag on: the part or the marker narrows the list, and the rows may carry labels", async () => {
    vi.stubEnv("REPORT_T0_SUBSTAGE", "on");
    await getItems("stage=T0&kind=papers&part=animal");
    await getItems("stage=T1&kind=grants&therapy=1");
    await getItems("kind=papers&part=unlabelled&therapy=yes");
    expect(h.items.mock.calls.map((c) => c.slice(1))).toEqual([
      ["papers", false, false, { part: "animal", therapy: false }],
      ["grants", false, false, { part: null, therapy: true }],
      // A value the route does not know narrows nothing.
      ["papers", false, false, { part: null, therapy: false }],
    ]);
  });
});

describe("the download and the T0 split", () => {
  it("asks for the split only for a WCM sign-in with the flag on", async () => {
    vi.stubEnv("REPORT_T0_SUBSTAGE", "off");
    await getXlsx();
    vi.stubEnv("REPORT_T0_SUBSTAGE", "on");
    h.session.mockResolvedValue(null);
    h.partner.mockResolvedValue(PARTNER);
    await getXlsx();
    h.session.mockResolvedValue(WCM);
    await getXlsx();
    expect(h.load.mock.calls.map((c) => c[2])).toEqual([{ forExport: true }, { forExport: true }, { forExport: true, split: true }]);
  });
});
