/**
 * GET /edit/orcid-coverage/export — unit labels are cosmetic (criteria block +
 * filename). A facet-load failure must not fail the download the page still
 * offers: the CSV prints the raw unit values instead.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  session: vi.fn(),
  facets: vi.fn(),
  load: vi.fn(),
  scope: vi.fn(),
}));

vi.mock("@/lib/auth/effective-identity", () => ({ getEffectiveEditSession: h.session }));
vi.mock("@/lib/edit/dashboard-access", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/edit/dashboard-access")>()),
  loadOrcidCoverageScope: h.scope,
}));
vi.mock("@/lib/api/data-quality", () => ({ loadDataQualityFacets: h.facets }));
vi.mock("@/lib/db", () => ({
  db: { read: { unitAdmin: { findFirst: async () => ({ cwid: "abc1234" }) } } },
}));
vi.mock("@/lib/edit/orcid-coverage", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/edit/orcid-coverage")>()),
  loadOrcidCoverage: h.load,
}));

import { GET } from "@/app/edit/orcid-coverage/export/route";

const req = (qs: string) => new Request(`http://localhost/edit/orcid-coverage/export${qs}`);

/** The loader: `data`, beside the params it was asked for with the person types settled. */
const loads = (data: object) =>
  h.load.mockImplementation(async (_db: unknown, { defaultTypes, ...params }: { defaultTypes?: true }) => ({
    ...data,
    params: defaultTypes ? { ...params, types: ["postdoc"] } : params,
  }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "log").mockImplementation(() => {});
  h.session.mockResolvedValue({ cwid: "abc1234", isSuperuser: true });
  loads({ byDept: [] });
  h.scope.mockResolvedValue({ all: true });
});

describe("GET /edit/orcid-coverage/export — unit labels", () => {
  it("uses facet labels when they load", async () => {
    h.facets.mockResolvedValue({
      departments: [{ value: "dept:N1234", label: "Medicine", divisions: [] }],
      centers: [],
      institutions: [],
    });
    const res = await GET(req("?unit=dept:N1234"));
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Medicine");
  });

  it("falls back to raw unit values when the facet load fails — still 200", async () => {
    h.facets.mockRejectedValue(new Error("db down"));
    const res = await GET(req("?unit=dept:N1234"));
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toMatch(/text\/csv/);
    expect(await res.text()).toContain("dept:N1234");
  });

  it("campus=all leads the table with a Campus column; no campus and ithaca keep theirs", async () => {
    const row = { people: 1, orcid: 0, confirmed: 0, strong: 0, weak: 0, era: 0, both: 0 };
    const nih = { nihPeople: 0, nihOrcid: 0, nihStrong: 0, nihPi: 0, nihPiEra: 0 };
    // A one-campus fold does not tag its rows; only `campus=all` (or a unit that
    // brought Cornell Ithaca rows in, below) does.
    loads({ byDept: [{ key: "Physics", label: "Physics", ...row, ...nih }] });
    const table = async (qs: string) => (await (await GET(req(qs))).text()).split("\r\n\r\n")[1];
    const header = (await table("")).split("\r\n")[0];
    expect(header.startsWith("Department,People,")).toBe(true);
    expect((await table("?campus=ithaca")).split("\r\n")[0]).toBe(header);
    expect((await table("?campus=mars")).split("\r\n")[0]).toBe(header);
    loads({
      byDept: [{ key: "Physics", label: "Physics", campus: "ithaca", ...row, ...nih }],
    });
    const both = (await table("?campus=all")).split("\r\n");
    expect(both[0]).toBe(`Campus,${header}`);
    expect(both[1]).toBe("Cornell Ithaca,Physics,1,0,0,0.0,0,0,,,,,,,,,");
    const res = await GET(req("?campus=all"));
    expect(res.headers.get("Content-Disposition")).toMatch(/both-campuses/);
  });

  it("adds the open-authorship column and its date only when the loader returns impact", async () => {
    const row = { people: 1, orcid: 0, confirmed: 0, strong: 0, weak: 0, era: 0, both: 0 };
    const nih = { nihPeople: 0, nihOrcid: 0, nihStrong: 0, nihPi: 0, nihPiEra: 0 };
    const byDept = [
      { key: "Dept A", label: "Dept A", ...row, ...nih, waitingRows: 7, waitingPeople: 2 },
    ];
    const parts = async () => (await (await GET(req("?nih=all"))).text()).split("\r\n\r\n");

    loads({ byDept });
    const [criteria, table] = await parts();
    expect(criteria).not.toContain("Open authorship rows");
    expect(table.split("\r\n")[0].endsWith("NIH PI without eRA account")).toBe(true);
    expect(table.split("\r\n")[1]).toBe("Dept A,1,0,0,0.0,0,0,0,0,1,0,0,0,0,0,0");

    loads({
      byDept,
      impact: { refreshedAt: new Date("2026-11-17T15:00:00Z"), rows: 7, people: 2 },
    });
    const [criteria2, table2] = await parts();
    expect(criteria2).toContain("Open authorship rows as of,2026-11-17T15:00:00.000Z");
    expect(table2.split("\r\n")[0]).toBe(
      `${table.split("\r\n")[0]},Open authorship rows waiting on ORCID confirmation`,
    );
    expect(table2.split("\r\n")[1]).toBe("Dept A,1,0,0,0.0,0,0,0,0,1,0,0,0,0,0,0,7");
  });

  it("says which person types the default settled on, not All", async () => {
    expect(await (await GET(req(""))).text()).toContain("Person type,Postdoc");
    expect(await (await GET(req("?type=any"))).text()).toContain("Person type,All");
  });

  it("skips the facet load when no unit is selected", async () => {
    const res = await GET(req(""));
    expect(res.status).toBe(200);
    expect(h.facets).not.toHaveBeenCalled();
  });
});

describe("GET /edit/orcid-coverage/export — unit mode", () => {
  it("a unit admin's download is scoped like the page: clamped units, the scope to the loader, and it says so", async () => {
    const scope = { all: false, unitCodes: ["N1234"], centerCodes: [], institutionCodes: [] };
    h.session.mockResolvedValue({ cwid: "abc1234", isSuperuser: false });
    h.scope.mockResolvedValue(scope);
    h.facets.mockRejectedValue(new Error("unused"));
    const res = await GET(req("?unit=dept:N1234&unit=dept:N9999&campus=all"));
    expect(res.status).toBe(200);
    expect(h.load).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ units: ["dept:N1234"], types: [], nih: "all" }),
      scope,
    );
    expect(h.load.mock.calls[0][1].campus).toBeUndefined();
    const text = await res.text();
    expect(text).toContain("Scope,Only the units you administer");
    expect(text).not.toContain("N9999");
    // With no unit in the URL the scope still reaches the loader.
    await GET(req(""));
    expect(h.load).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ units: [] }), scope);
  });

  it("Cornell Ithaca rows a unit brought in: a Campus column, their eRA / NIH cells blank", async () => {
    const row = { people: 1, orcid: 0, confirmed: 0, strong: 0, weak: 0, era: 0, both: 0 };
    const nih = { nihPeople: 0, nihOrcid: 0, nihStrong: 0, nihPi: 0, nihPiEra: 0 };
    loads({
      byDept: [
        { key: "Physics", label: "Physics", campus: "ithaca", ...row, ...nih },
        { key: "Physics", label: "Physics", campus: "wcm", ...row, ...nih },
      ],
    });
    h.facets.mockRejectedValue(new Error("unused"));
    const table = (await (await GET(req("?unit=inst:Cornell"))).text()).split("\r\n\r\n")[1].split("\r\n");
    expect(table[0].startsWith("Campus,Department,People,")).toBe(true);
    expect(table[1]).toBe("Cornell Ithaca,Physics,1,0,0,0.0,0,0,,,,,,,,,");
    expect(table[2]).toBe("Weill Cornell Medicine,Physics,1,0,0,0.0,0,0,0,0,1,0,0,0,0,0,0");
  });

  it("a site-wide viewer's call and CSV are what they were", async () => {
    const res = await GET(req("?unit=dept:N9999"));
    expect(h.load.mock.calls[0]).toHaveLength(2);
    expect(await res.text()).not.toContain("Scope,");
  });
});
