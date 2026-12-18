/**
 * Who sees `/edit/orcid-coverage` site-wide and who sees only their own units
 * (`loadOrcidCoverageScope`), and the gate that now admits institution admins
 * to that page alone (`canViewDashboard`). Synthetic ids only.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Grant = { cwid: string; entityType: string; entityId: string };

const h = vi.hoisted(() => ({ grants: [] as Grant[], registry: vi.fn() }));

vi.mock("@/lib/db", () => ({
  db: {
    read: {
      unitAdmin: {
        findFirst: async ({ where }: { where: { cwid: string; entityType: { in: string[] } } }) =>
          h.grants.find((g) => g.cwid === where.cwid && where.entityType.in.includes(g.entityType)) ??
          null,
        findMany: async ({ where }: { where: { cwid: string } }) =>
          h.grants.filter((g) => g.cwid === where.cwid),
      },
      // Department N1000 has one division, N1001.
      division: {
        findMany: async ({ where }: { where: { deptCode: { in: string[] } } }) =>
          where.deptCode.in.includes("N1000") ? [{ code: "N1001" }] : [],
      },
    },
    write: {},
  },
}));
vi.mock("@/lib/auth/functional-role-authz", () => ({ registryAdmitsDashboard: h.registry }));

import {
  canViewDashboard,
  dashboardVisible,
  loadOrcidCoverageScope,
} from "@/lib/edit/dashboard-access";
import type { EditSession } from "@/lib/auth/superuser";

const session = (over: Partial<EditSession> = {}) =>
  ({ cwid: "abc1234", isSuperuser: false, isCommsSteward: false, ...over }) as EditSession;
const grant = (entityType: string, entityId: string): Grant => ({ cwid: "abc1234", entityType, entityId });

beforeEach(() => {
  h.grants = [];
  h.registry.mockReset().mockResolvedValue(false);
});

describe("loadOrcidCoverageScope", () => {
  it("site-wide roles keep the whole page, whatever units they also administer", async () => {
    h.grants = [grant("department", "N1000")];
    for (const role of [
      { isSuperuser: true },
      { isCommsSteward: true },
      { isObserver: true },
      { isContentEditor: true },
    ]) {
      expect(await loadOrcidCoverageScope(session(role))).toEqual({ all: true });
    }
    h.registry.mockResolvedValue(true); // an ad hoc `dash:orcid-coverage` grant
    expect(await loadOrcidCoverageScope(session())).toEqual({ all: true });
    expect(h.registry).toHaveBeenCalledWith("abc1234", "orcid-coverage");
  });

  it("a department admin is scoped to the department and its divisions", async () => {
    h.grants = [grant("department", "N1000")];
    expect(await loadOrcidCoverageScope(session())).toEqual({
      all: false,
      unitCodes: ["N1000", "N1001"],
      centerCodes: [],
      institutionCodes: [],
      collegeCodes: [],
    });
  });

  it("division, center and institution admins are scoped to exactly those", async () => {
    h.grants = [grant("division", "N2001"), grant("center", "C1"), grant("institution", "HMC")];
    expect(await loadOrcidCoverageScope(session())).toEqual({
      all: false,
      unitCodes: ["N2001"],
      centerCodes: ["C1"],
      institutionCodes: ["HMC"],
      collegeCodes: [],
    });
  });

  it("a core grant adds nothing: alone it is the empty scope, beside a unit it does not widen it", async () => {
    h.grants = [grant("core", "7")];
    expect(await loadOrcidCoverageScope(session())).toEqual({
      all: false,
      unitCodes: [],
      centerCodes: [],
      institutionCodes: [],
      collegeCodes: [],
    });
    h.grants = [grant("core", "7"), grant("center", "C1")];
    expect(await loadOrcidCoverageScope(session())).toMatchObject({ all: false, centerCodes: ["C1"] });
  });

  it("fails closed: no people-scoped unit is the empty scope, never site-wide", async () => {
    expect(await loadOrcidCoverageScope(session())).toEqual({
      all: false,
      unitCodes: [],
      centerCodes: [],
      institutionCodes: [],
      collegeCodes: [],
    });
  });
});

describe("loadOrcidCoverageScope — college admins", () => {
  it("a college grant is its own scope list, never an institution", async () => {
    h.grants = [grant("college", "CVM")];
    expect(await loadOrcidCoverageScope(session())).toEqual({
      all: false,
      unitCodes: [],
      centerCodes: [],
      institutionCodes: [],
      collegeCodes: ["CVM"],
    });
  });
});

describe("canViewDashboard — institution admins", () => {
  it("an institution grant opens ORCID coverage, and still not Usage", async () => {
    h.grants = [grant("institution", "HMC")];
    expect(await canViewDashboard(session(), "orcid-coverage")).toBe(true);
    expect(await canViewDashboard(session(), "usage")).toBe(false);
  });

  it("the tab predicate agrees: the ORCID coverage tab shows for an institution admin, Usage does not", () => {
    const g = {
      viewerCanViewUsage: false,
      viewerAdminsScopedUnit: false,
      viewerAdminsInstitution: true,
      dashboards: new Set<never>(),
    };
    expect(dashboardVisible(session(), "orcid-coverage", g)).toBe(true);
    expect(dashboardVisible(session(), "usage", g)).toBe(false);
    expect(dashboardVisible(session(), "orcid-coverage", { ...g, viewerAdminsInstitution: false })).toBe(false);
  });

  it("a core-only admin keeps Usage and not ORCID coverage, page and tab (decision 2026-12-15)", async () => {
    h.grants = [grant("core", "7")];
    expect(await canViewDashboard(session(), "orcid-coverage")).toBe(false);
    expect(await canViewDashboard(session(), "usage")).toBe(true);
    const g = { viewerCanViewUsage: true, viewerAdminsScopedUnit: false, dashboards: new Set<never>() };
    expect(dashboardVisible(session(), "orcid-coverage", g)).toBe(false);
    expect(dashboardVisible(session(), "usage", g)).toBe(true);
    // A center beside the core opens it again; so does a site-wide role or an ad hoc grant.
    h.grants = [grant("core", "7"), grant("center", "C1")];
    expect(await canViewDashboard(session(), "orcid-coverage")).toBe(true);
    h.grants = [grant("core", "7")];
    expect(await canViewDashboard(session({ isObserver: true }), "orcid-coverage")).toBe(true);
    h.registry.mockResolvedValue(true);
    expect(await canViewDashboard(session(), "orcid-coverage")).toBe(true);
  });

  it("no grant opens neither; a department grant opens both", async () => {
    expect(await canViewDashboard(session(), "orcid-coverage")).toBe(false);
    h.grants = [grant("department", "N1000")];
    expect(await canViewDashboard(session(), "orcid-coverage")).toBe(true);
    expect(await canViewDashboard(session(), "usage")).toBe(true);
  });
});
