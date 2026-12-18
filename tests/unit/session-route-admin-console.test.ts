/**
 * CONSOLE_OWN_TABS — the header probe gives every console role holder one
 * "Admin console" row, linking to `consoleHome` (console wayfinding, 2026-12-10).
 * The reported shape: Observer + Research security, no Scholar row.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const roles = vi.hoisted(() => ({ observer: false, rsv: false, proxy: false }));
vi.mock("@/lib/auth/session-server", () => ({
  getSession: async () => ({ cwid: "rsv1@cornell.edu", iat: 0, exp: 0 }),
}));
vi.mock("@/lib/auth/effective-identity", () => ({ impersonationActive: () => false }));
vi.mock("@/lib/db", () => ({
  db: {
    read: {
      scholar: { findUnique: async () => null, findMany: async () => [{ cwid: "s1", preferredName: "Sam Roe" }] },
      stewardDirectory: { findUnique: async () => ({ displayName: "Pat Doe" }) },
      scholarProxy: { findMany: async () => (roles.proxy ? [{ scholarCwid: "s1" }] : []) },
    },
  },
}));
vi.mock("@/lib/sources/ldap", () => ({ fetchDirectoryPeopleByCwid: async () => [] }));
vi.mock("@/lib/auth/superuser", async (orig) => ({
  ...(await orig<typeof import("@/lib/auth/superuser")>()),
  isSuperuser: async () => false,
}));
vi.mock("@/lib/auth/development", () => ({ isDeveloper: async () => false }));
vi.mock("@/lib/auth/content-editor", () => ({ isContentEditor: async () => false }));
vi.mock("@/lib/auth/observer", () => ({ isObserver: async () => roles.observer }));
vi.mock("@/lib/auth/comms-steward", () => ({ isCommsSteward: async () => false, isMethodsTabVisible: () => false }));
vi.mock("@/lib/auth/research-security-viewer", () => ({ isResearchSecurityViewer: async () => roles.rsv }));
vi.mock("@/lib/auth/honors-curator", () => ({ isHonorsCurator: async () => false }));
vi.mock("@/lib/auth/data-sharing-viewer", () => ({ isDataSharingViewer: async () => false }));
vi.mock("@/lib/auth/program-roster-editor", () => ({ isProgramRosterEditor: async () => false }));
vi.mock("@/lib/auth/coi-office", () => ({ isCoiOffice: async () => false }));
vi.mock("@/lib/auth/core-director", () => ({ isCoreDirector: async () => false }));
vi.mock("@/lib/auth/global-roles", async (orig) => ({
  ...(await orig<typeof import("@/lib/auth/global-roles")>()),
  resolveGlobalRole: async () => null,
}));
vi.mock("@/lib/edit/manageable-units", () => ({
  loadManageableUnits: async () => ({ departments: [], divisions: [], centers: [], cores: [], institutions: [], colleges: [], total: 0 }),
}));
vi.mock("@/lib/edit/console-tabs.server", async (orig) => ({
  ...(await orig<typeof import("@/lib/edit/console-tabs.server")>()),
  loadConsoleGrants: async () => ({
    ownerUnitCount: 0,
    manageableUnitCount: 0,
    reportableUnitCount: 0,
    viewerCanViewUsage: false,
    viewerAdminsScopedUnit: false,
    viewerAdminsPeopleUnit: false,
    reportAccessCount: 0,
    dashboards: new Set(),
  }),
}));

import { GET } from "@/app/api/auth/session/route";

beforeEach(() => {
  vi.stubEnv("EDIT_RESEARCH_SECURITY_DASHBOARD", "on");
  vi.stubEnv("COMMS_STEWARD_ENABLED", "on");
});
afterEach(() => {
  vi.unstubAllEnvs();
  Object.assign(roles, { observer: false, rsv: false, proxy: false });
});

it("flag on: an Observer + Research security viewer's Admin console row lands on the research security dashboard", async () => {
  vi.stubEnv("CONSOLE_OWN_TABS", "on");
  Object.assign(roles, { observer: true, rsv: true });
  const body = await (await GET()).json();
  expect(body.consoleLinks).toEqual([
    { id: "manage-profiles", label: "Admin console", href: "/edit/research-security" },
  ]);
});

it("flag on: Research security alone now gets the row", async () => {
  vi.stubEnv("CONSOLE_OWN_TABS", "on");
  roles.rsv = true;
  const body = await (await GET()).json();
  expect(body.consoleLinks.map((l: { href: string }) => l.href)).toEqual(["/edit/research-security"]);
});

it("flag on: a proxy-only editor gets their proxy row, no Admin console", async () => {
  vi.stubEnv("CONSOLE_OWN_TABS", "on");
  roles.proxy = true;
  const body = await (await GET()).json();
  expect(body.consoleLinks.map((l: { id: string }) => l.id)).toEqual(["proxy"]);
});

it("flag off: today's rows (Research security alone gets nothing)", async () => {
  roles.rsv = true;
  const body = await (await GET()).json();
  expect(body.consoleLinks).toEqual([]);
});
