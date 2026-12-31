import { afterEach, describe, expect, it, vi } from "vitest";

import {
  CONSOLE_GRANT,
  CONSOLE_ROLE,
  CONSOLE_TAB_IDS,
  TAB_PREDICATES,
  consoleHome,
  isConsoleRoleHolder,
  type ConsoleGrants,
} from "@/lib/edit/console-tabs.server";
import { composeEditSession, type EditSession, type RoleKey } from "@/lib/auth/superuser";
import { buildConsoleLinks } from "@/lib/auth/console-links";

/**
 * Console wayfinding (plan 2026-12-10, Part D): every console role and grant
 * has a home, the "Admin console" row links to it, and the home is a page the
 * person's own tabs admit. The tables are `Record`s over keys DERIVED from
 * `EditSession` and `ConsoleGrants`, so a new role or grant fails to compile
 * here until it is placed.
 */

const FLAGS: Record<string, string> = {
  HONORS_APPROVAL_QUEUE: "on",
  NEWS_APPROVAL_QUEUE: "on",
  SELF_EDIT_ADMINISTRATORS_TAB: "on",
  COMMS_STEWARD_ENABLED: "on",
  EDIT_DATA_QUALITY_DASHBOARD: "on",
  EDIT_DATA_SHARING_DASHBOARD: "on",
  EDIT_RESEARCH_SECURITY_DASHBOARD: "on",
  EDIT_PROGRAM_ROSTER: "on",
  CORE_PAGES: "on",
  MATCHA: "on",
  MATCHA_PURPOSES: "on",
};
const flagsOn = () => Object.entries(FLAGS).forEach(([k, v]) => vi.stubEnv(k, v));
afterEach(() => vi.unstubAllEnvs());

const NO_GRANTS: ConsoleGrants = {
  ownerUnitCount: 0,
  manageableUnitCount: 0,
  reportableUnitCount: 0,
  viewerCanViewUsage: false,
  viewerAdminsScopedUnit: false,
  viewerAdminsPeopleUnit: false,
  viewerAdminsInstitution: false,
  reportAccessCount: 0,
  dashboards: new Set(),
};

const ROLE_KEYS = Object.keys(CONSOLE_ROLE) as RoleKey[];
function only(...roles: RoleKey[]): EditSession {
  const raw = Object.fromEntries(ROLE_KEYS.map((k) => [k, roles.includes(k)])) as Record<RoleKey, boolean>;
  return composeEditSession("x", raw);
}

/** Where each role alone lands with every flag on. A row per `RoleKey`. */
const ROLE_ALONE_HOME: Record<RoleKey, string | null> = {
  isSuperuser: "/edit/profiles",
  isCommsSteward: "/edit/profiles",
  isObserver: "/edit/profiles",
  isContentEditor: "/edit/profiles",
  isDeveloper: "/edit/matcha",
  isCoreDirector: "/edit/core",
  isHonorsCurator: "/edit/honors-queue",
  isDataSharingViewer: "/edit/data-sharing",
  isResearchSecurityViewer: "/edit/research-security",
  isProgramRosterEditor: "/edit/center/meyer_cancer_center/program-roster",
  isCoiOffice: "/edit/coi",
  isCommunications: null,
};

describe("console wayfinding: every role has a home", () => {
  for (const role of ROLE_KEYS) {
    it(`${role} alone`, () => {
      flagsOn();
      const s = only(role);
      expect(isConsoleRoleHolder(s, NO_GRANTS)).toBe(CONSOLE_ROLE[role]);
      const home = consoleHome(s, NO_GRANTS, []);
      expect(home).toBe(ROLE_ALONE_HOME[role]);
      if (home) {
        // The home is one of the person's own tabs' pages: some tab admits them.
        expect(CONSOLE_TAB_IDS.some((t) => TAB_PREDICATES[t](s, NO_GRANTS))).toBe(true);
        // And the account menu links it, as "Admin console".
        const links = buildConsoleLinks({
          isSuperuser: s.isSuperuser,
          isCommsSteward: s.isCommsSteward,
          managesUnits: false,
          isDeveloper: s.isDeveloper === true,
          home: s.isSuperuser ? undefined : home,
        });
        expect(links.find((l) => l.label === "Admin console")?.href).toBe(home);
      }
    });
  }
});

describe("console wayfinding: every grant has a home", () => {
  const ALONE: Record<keyof ConsoleGrants, Partial<ConsoleGrants> | null> = {
    manageableUnitCount: { manageableUnitCount: 1 },
    reportableUnitCount: { reportableUnitCount: 1 },
    reportAccessCount: { reportAccessCount: 1 },
    dashboards: { dashboards: new Set(["coi"]) },
    // Subsets of manageableUnitCount: never held alone.
    ownerUnitCount: null,
    viewerCanViewUsage: null,
    viewerAdminsScopedUnit: null,
    viewerAdminsPeopleUnit: null,
    viewerAdminsInstitution: null,
    viewerRunsFundingUnit: null,
        collegeCount: null,
  };
  for (const key of Object.keys(ALONE) as (keyof ConsoleGrants)[]) {
    const grants = ALONE[key];
    if (!grants) {
      it(`${key} is a subset read`, () => expect(CONSOLE_GRANT[key]).toBeNull());
      continue;
    }
    it(`${key} alone`, () => {
      flagsOn();
      const g = { ...NO_GRANTS, ...grants };
      const s = only();
      expect(isConsoleRoleHolder(s, g)).toBe(true);
      expect(consoleHome(s, g, [{ href: "/edit/department/X" }])).not.toBeNull();
    });
  }
});

describe("consoleHome", () => {
  it("Observer + Research security → the dashboard, not Profiles", () => {
    flagsOn();
    expect(consoleHome(only("isObserver", "isResearchSecurityViewer"), NO_GRANTS, [])).toBe(
      "/edit/research-security",
    );
  });

  it("a dark role page is passed over", () => {
    flagsOn();
    vi.stubEnv("EDIT_RESEARCH_SECURITY_DASHBOARD", "off");
    expect(consoleHome(only("isObserver", "isResearchSecurityViewer"), NO_GRANTS, [])).toBe("/edit/profiles");
  });

  it("a one-off dashboard grant never outranks a unit", () => {
    flagsOn();
    const g = { ...NO_GRANTS, manageableUnitCount: 2, dashboards: new Set(["coi"]) } as ConsoleGrants;
    expect(consoleHome(only(), g, [{ href: "/a" }, { href: "/b" }])).toBe("/edit/units");
    expect(consoleHome(only(), g, [{ href: "/a" }])).toBe("/a");
  });

  it("a plain scholar has no home and no row", () => {
    flagsOn();
    expect(consoleHome(only(), NO_GRANTS, [])).toBeNull();
    expect(
      buildConsoleLinks({ isSuperuser: false, isCommsSteward: false, managesUnits: false, isDeveloper: false, home: null }),
    ).toEqual([]);
  });

  it("a developer's home is Matcha: one row, not Admin console + Matcha twice", () => {
    const links = buildConsoleLinks({
      isSuperuser: false,
      isCommsSteward: false,
      managesUnits: false,
      isDeveloper: true,
      home: "/edit/matcha",
    });
    expect(links).toEqual([{ id: "manage-profiles", label: "Admin console", href: "/edit/matcha" }]);
  });
});
