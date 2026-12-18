/**
 * View as parity: under an active overlay the probe's console rows come from
 * the TARGET's roles, so the impersonator sees exactly the target's menu. The
 * real cwid still decides isSuperuser / canImpersonate.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const REAL = "su001";
const TARGET = "tgt001";
vi.mock("@/lib/auth/session-server", () => ({
  getSession: async () => ({ cwid: REAL, iat: 0, exp: 0, impersonating: { targetCwid: TARGET, startedAt: 0 } }),
}));
vi.mock("@/lib/auth/effective-identity", () => ({ impersonationActive: () => true }));
vi.mock("@/lib/db", () => ({
  db: {
    read: {
      scholar: {
        findUnique: async ({ where }: { where: { cwid: string } }) =>
          where.cwid === TARGET
            ? { slug: "tara-get", preferredName: "Tara Get", primaryDepartment: "Library" }
            : { slug: "su-per", preferredName: "Su Per" },
        findMany: async () => [{ cwid: "s1", preferredName: "Thomas Campion" }],
      },
      stewardDirectory: { findUnique: async () => null },
      scholarProxy: {
        findMany: async ({ where }: { where: { proxyCwid: string } }) =>
          where.proxyCwid === TARGET ? [{ scholarCwid: "s1" }] : [],
      },
    },
  },
}));
vi.mock("@/lib/sources/ldap", () => ({ fetchDirectoryPeopleByCwid: async () => [] }));
vi.mock("@/lib/auth/superuser", async (orig) => ({
  ...(await orig<typeof import("@/lib/auth/superuser")>()),
  isSuperuser: async (cwid: string) => cwid === REAL,
}));
vi.mock("@/lib/auth/development", () => ({ isDeveloper: async () => false }));
vi.mock("@/lib/auth/content-editor", () => ({ isContentEditor: async () => false }));
vi.mock("@/lib/auth/observer", () => ({ isObserver: async () => false }));
vi.mock("@/lib/auth/comms-steward", () => ({ isCommsSteward: async () => false, isMethodsTabVisible: () => false }));
vi.mock("@/lib/auth/communications", () => ({ isCommunications: async () => false }));
vi.mock("@/lib/auth/core-director", () => ({ isCoreDirector: async () => false }));
vi.mock("@/lib/edit/impersonation-display", async (orig) => ({
  ...(await orig<typeof import("@/lib/edit/impersonation-display")>()),
  resolveImpersonationDisplay: async () => ({ role: "curator", unitKind: "department", unit: "Library" }),
}));
vi.mock("@/lib/edit/manageable-units", () => ({
  loadManageableUnits: async (cwid: string) => {
    const departments = cwid === TARGET ? [{ id: "lib" }] : [];
    return { departments, divisions: [], centers: [], cores: [], institutions: [], total: departments.length };
  },
}));

import { GET } from "@/app/api/auth/session/route";

beforeEach(() => {
  vi.stubEnv("IMPERSONATION_ENABLED", "true");
  vi.stubEnv("MATCHA_PURPOSES", "on");
  vi.stubEnv("MATCHA_UNIT_ADMINS", "on");
});
afterEach(() => vi.unstubAllEnvs());

it("console rows are the target's (unit admin + Matcha + proxy), not the superuser's Admin console", async () => {
  const body = await (await GET()).json();
  expect(body.consoleLinks.map((l: { id: string }) => l.id)).toEqual(["profiles", "units", "matcha", "proxy"]);
  expect(body.consoleLinks.at(-1).label).toBe("Edit Thomas Campion's profile");
  // The human is still the real superuser.
  expect(body.isSuperuser).toBe(true);
  expect(body.canImpersonate).toBe(true);
  expect(body.impersonating.targetCwid).toBe(TARGET);
});
