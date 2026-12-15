/**
 * GET /edit/orcid-coverage/export/people — gate order, the 413 over the cap, and
 * that a crafted query string cannot widen a unit administrator's scope.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  session: vi.fn(),
  canView: vi.fn(),
  scope: vi.fn(),
  load: vi.fn(),
  rows: vi.fn(),
}));

vi.mock("@/lib/auth/effective-identity", () => ({ getEffectiveEditSession: h.session }));
vi.mock("@/lib/edit/dashboard-access", () => ({
  canViewDashboard: h.canView,
  loadOrcidCoverageScope: h.scope,
}));
vi.mock("@/lib/db", () => ({ db: { read: {} } }));
vi.mock("@/lib/edit/orcid-coverage", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/edit/orcid-coverage")>()),
  loadOrcidCoverage: h.load,
}));
vi.mock("@/lib/edit/orcid-coverage-people", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/edit/orcid-coverage-people")>()),
  loadOrcidPeopleRows: h.rows,
}));

import { GET } from "@/app/edit/orcid-coverage/export/people/route";
import { DATA_QUALITY_EXPORT_CAP } from "@/lib/api/data-quality";

const req = (qs = "") => new Request(`http://localhost/edit/orcid-coverage/export/people${qs}`);
const people = (n: number) => Array.from({ length: n }, (_, i) => ({ cwid: `p${i}` }));

/** The loader: `data`, beside the params it was asked for with the person types settled. */
const loads = (data: object) =>
  h.load.mockImplementation(async (_db: unknown, { defaultTypes, ...params }: { defaultTypes?: true }) => ({
    ...data,
    params: defaultTypes ? { ...params, types: ["postdoc"] } : params,
  }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "log").mockImplementation(() => {});
  h.session.mockResolvedValue({ cwid: "abc0001", isSuperuser: true });
  h.canView.mockResolvedValue(true);
  h.scope.mockResolvedValue({ all: true });
  loads({ people: people(2) });
  h.rows.mockResolvedValue([]);
});

describe("gate", () => {
  it("no session: 401, nothing read", async () => {
    h.session.mockResolvedValue(null);
    expect((await GET(req())).status).toBe(401);
    expect(h.load).not.toHaveBeenCalled();
  });

  it("not allowed to view the dashboard: 404, nothing read", async () => {
    h.canView.mockResolvedValue(false);
    expect((await GET(req())).status).toBe(404);
    expect(h.canView).toHaveBeenCalledWith(expect.anything(), "orcid-coverage");
    expect(h.load).not.toHaveBeenCalled();
  });
});

describe("response", () => {
  it("200: dated csv attachment, no-store, one log event", async () => {
    const res = await GET(req("?type=full_time_faculty"));
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toMatch(/text\/csv/);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(res.headers.get("Content-Disposition")).toMatch(
      /^attachment; filename="orcid-people-\d{4}-\d{2}-\d{2}\.csv"$/,
    );
    expect((await res.text()).split("\r\n")[0]).toMatch(/^Name,CWID,/);
    const events = vi.mocked(console.log).mock.calls.map((c) => JSON.parse(String(c[0])));
    expect(events).toEqual([
      expect.objectContaining({ event: "export_orcid_people", cwid: "abc0001", scope: "all", rows: 0 }),
    ]);
  });

  it("exactly the cap is served; one over is a 413 with the sentence and no row read", async () => {
    loads({ people: people(DATA_QUALITY_EXPORT_CAP) });
    expect((await GET(req())).status).toBe(200);

    h.rows.mockClear();
    loads({ people: people(DATA_QUALITY_EXPORT_CAP + 1) });
    const res = await GET(req());
    expect(res.status).toBe(413);
    expect(res.headers.get("Content-Type")).toMatch(/text\/plain/);
    expect(await res.text()).toBe(`Narrow the filters (limit ${DATA_QUALITY_EXPORT_CAP} people)`);
    expect(h.rows).not.toHaveBeenCalled();
  });
});

describe("scope", () => {
  const scope = { all: false, unitCodes: ["N100"], centerCodes: [], institutionCodes: [] };

  it("a crafted unit outside the viewer's units is dropped, and the scope reaches the loader", async () => {
    h.session.mockResolvedValue({ cwid: "abc0002", isSuperuser: false });
    h.scope.mockResolvedValue(scope);
    await GET(req("?unit=dept:N999&unit=dept:N100&campus=all&nih=all"));
    const [, params, passedScope] = h.load.mock.calls[0];
    expect(params.units).toEqual(["dept:N100"]);
    expect(params.campus).toBeUndefined();
    expect(passedScope).toBe(scope);
    // Rows are read only for the people the scoped loader returned.
    expect(h.rows.mock.calls[0][1]).toEqual(["p0", "p1"]);
    expect(h.rows.mock.calls[0][3]).toBe(scope);
  });

  it("only a crafted unit: falls back to the viewer's own units, never everyone", async () => {
    h.session.mockResolvedValue({ cwid: "abc0002", isSuperuser: false });
    h.scope.mockResolvedValue(scope);
    await GET(req("?unit=dept:N999"));
    const [, params, passedScope] = h.load.mock.calls[0];
    expect(params.units).toEqual([]);
    expect(passedScope).toEqual(scope);
  });
});
