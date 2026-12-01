/**
 * `lib/auth/coi-office.ts` — the `coi_office` role — and the two gates it
 * feeds in `lib/edit/dashboard-access.ts`: the `"coi"` dashboard birthright
 * and `canViewCoiItemLevel`.
 *
 * Mirrors tests/unit/research-security-viewer.test.ts (same kill switch +
 * group-DN resolve + LDAP `compare` shape). Every predicate case is a
 * fail-closed case: a directory problem must never *grant* the role.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/sources/ldap", () => ({
  openLdap: vi.fn(),
  DEFAULT_SEARCH_BASE: "ou=people,dc=weill,dc=cornell,dc=edu",
}));
vi.mock("@/lib/db", () => ({ db: { read: {}, write: {} } }));

import {
  isCoiOffice,
  isCoiOfficeEnabled,
  isCoiOfficeItemLevelEnabled,
} from "@/lib/auth/coi-office";
import {
  canViewCoiItemLevel,
  dashboardBirthright,
  dashboardVisible,
} from "@/lib/edit/dashboard-access";
import { DASHBOARDS, type Dashboard } from "@/lib/edit/functional-roles";
import { openLdap } from "@/lib/sources/ldap";

// The cn wired in cdk/lib/app-stack.ts's SCHOLARS_COI_OFFICE_GROUP_CN.
const GROUP_CN = "ITS:Library:Scholars/coi-office-role";
const GROUPS_BASE = "ou=Groups,dc=weill,dc=cornell,dc=edu";
const GROUP_DN = `cn=${GROUP_CN},ou=application security,${GROUPS_BASE}`;

const mockedOpenLdap = vi.mocked(openLdap);

type SearchImpl = (
  base: string,
  options: { scope: string; filter: string; attributes: string[] },
) => Promise<{ searchEntries: unknown[] }>;
type CompareImpl = (dn: string, attr: string, value: string) => Promise<boolean>;

function fakeClient(opts: { search?: SearchImpl; compare?: CompareImpl } = {}) {
  return {
    search: vi.fn(
      opts.search ?? (async () => ({ searchEntries: [{ cn: GROUP_CN, dn: GROUP_DN }] })),
    ),
    compare: vi.fn(opts.compare ?? (async () => true)),
    unbind: vi.fn(async (): Promise<void> => {}),
  };
}
function asClient(c: ReturnType<typeof fakeClient>) {
  return c as unknown as Awaited<ReturnType<typeof openLdap>>;
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
  vi.stubEnv("COI_OFFICE_ENABLED", "on");
  vi.stubEnv("SCHOLARS_COI_OFFICE_GROUP_CN", GROUP_CN);
  vi.stubEnv("COI_OFFICE_ITEM_LEVEL", "off");
  vi.stubEnv("EDIT_DATA_QUALITY_DASHBOARD", "on");
  delete process.env.SCHOLARS_LDAP_SEARCH_BASE;
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("isCoiOfficeEnabled / isCoiOfficeItemLevelEnabled", () => {
  it("each is true only when its flag is exactly 'on'", () => {
    expect(isCoiOfficeEnabled()).toBe(true);
    for (const v of ["off", "ON", "true", ""]) {
      vi.stubEnv("COI_OFFICE_ENABLED", v);
      expect(isCoiOfficeEnabled()).toBe(false);
    }
    expect(isCoiOfficeItemLevelEnabled()).toBe(false);
    vi.stubEnv("COI_OFFICE_ITEM_LEVEL", "on");
    expect(isCoiOfficeItemLevelEnabled()).toBe(true);
    vi.stubEnv("COI_OFFICE_ITEM_LEVEL", "On");
    expect(isCoiOfficeItemLevelEnabled()).toBe(false);
  });
});

describe("isCoiOffice", () => {
  it("is true when the group lists the CWID as a member", async () => {
    const client = fakeClient({ compare: async () => true });
    mockedOpenLdap.mockResolvedValue(asClient(client));
    expect(await isCoiOffice("abc1234")).toBe(true);
    expect(client.compare).toHaveBeenCalledWith(
      GROUP_DN,
      "member",
      "uid=abc1234,ou=people,dc=weill,dc=cornell,dc=edu",
    );
  });

  it("is false when the group does not list the CWID", async () => {
    mockedOpenLdap.mockResolvedValue(asClient(fakeClient({ compare: async () => false })));
    expect(await isCoiOffice("abc1234")).toBe(false);
  });

  it("denies, with no LDAP, when the kill switch is off", async () => {
    vi.stubEnv("COI_OFFICE_ENABLED", "off");
    expect(await isCoiOffice("abc1234")).toBe(false);
    expect(mockedOpenLdap).not.toHaveBeenCalled();
  });

  it("denies, with no LDAP, when the group cn is missing", async () => {
    vi.stubEnv("SCHOLARS_COI_OFFICE_GROUP_CN", "");
    expect(await isCoiOffice("abc1234")).toBe(false);
    expect(mockedOpenLdap).not.toHaveBeenCalled();
  });

  it("denies, with no LDAP, for an empty CWID", async () => {
    expect(await isCoiOffice("")).toBe(false);
    expect(mockedOpenLdap).not.toHaveBeenCalled();
  });

  it("denies when the directory is unreachable", async () => {
    mockedOpenLdap.mockRejectedValue(new Error("ECONNREFUSED"));
    expect(await isCoiOffice("abc1234")).toBe(false);
  });

  it("denies when the group is not in the directory", async () => {
    const client = fakeClient({ search: async () => ({ searchEntries: [] }) });
    mockedOpenLdap.mockResolvedValue(asClient(client));
    expect(await isCoiOffice("abc1234")).toBe(false);
    expect(client.compare).not.toHaveBeenCalled();
  });

  it("denies (and unbinds) when the compare throws", async () => {
    const client = fakeClient({
      compare: async () => {
        throw new Error("LDAP timeout");
      },
    });
    mockedOpenLdap.mockResolvedValue(asClient(client));
    expect(await isCoiOffice("abc1234")).toBe(false);
    expect(client.unbind).toHaveBeenCalledTimes(1);
  });

  it("denies a CWID that is not DN-safe, before any compare", async () => {
    const client = fakeClient();
    mockedOpenLdap.mockResolvedValue(asClient(client));
    expect(await isCoiOffice("a*b)(uid=*")).toBe(false);
    expect(client.compare).not.toHaveBeenCalled();
  });
});

const base = { cwid: "coi0001", isSuperuser: false, isCommsSteward: false };
const coiOffice = { ...base, isCoiOffice: true };

describe("dashboardBirthright for coi_office", () => {
  it("admits coi_office to the coi dashboard", () => {
    expect(dashboardBirthright(coiOffice, "coi", false)).toBe(true);
    expect(dashboardBirthright(base, "coi", false)).toBe(false);
  });

  it("admits coi_office to no other dashboard", () => {
    for (const d of DASHBOARDS.filter((x) => x !== "coi")) {
      expect(dashboardBirthright(coiOffice, d, false, false), d).toBe(false);
    }
  });

  it("the tab predicate follows: coi only, and dark with the COI dashboard flag off", () => {
    const g = {
      viewerCanViewUsage: false,
      viewerAdminsScopedUnit: false,
      dashboards: new Set<Dashboard>(),
    };
    for (const d of DASHBOARDS) {
      expect(dashboardVisible(coiOffice, d, g), d).toBe(d === "coi");
    }
    vi.stubEnv("EDIT_DATA_QUALITY_DASHBOARD", "off");
    expect(dashboardVisible(coiOffice, "coi", g)).toBe(false);
  });
});

describe("canViewCoiItemLevel", () => {
  type S = Parameters<typeof canViewCoiItemLevel>[0] & {
    isObserver?: boolean;
    isContentEditor?: boolean;
  };
  const cases: Array<[string, S, string, boolean]> = [
    ["superuser, flag off", { isSuperuser: true }, "off", true],
    ["superuser, flag on", { isSuperuser: true }, "on", true],
    ["coi_office, flag off", { isSuperuser: false, isCoiOffice: true }, "off", false],
    ["coi_office, flag on", { isSuperuser: false, isCoiOffice: true }, "on", true],
    ["coi_office, flag 'ON'", { isSuperuser: false, isCoiOffice: true }, "ON", false],
    ["plain, flag off", { isSuperuser: false }, "off", false],
    ["plain, flag on", { isSuperuser: false }, "on", false],
    ["not coi_office, flag on", { isSuperuser: false, isCoiOffice: false }, "on", false],
    ["observer, flag on", { isSuperuser: false, isObserver: true }, "on", false],
    ["content editor, flag on", { isSuperuser: false, isContentEditor: true }, "on", false],
  ];
  for (const [name, s, flag, want] of cases) {
    it(`${name} → ${want}`, () => {
      vi.stubEnv("COI_OFFICE_ITEM_LEVEL", flag);
      expect(canViewCoiItemLevel(s)).toBe(want);
    });
  }
});
