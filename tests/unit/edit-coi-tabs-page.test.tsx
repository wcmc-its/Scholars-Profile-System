/**
 * `app/edit/coi/page.tsx` — the Overview · Suggestions · Scholars tabs.
 *
 * Access matrix for the item-level Suggestions tab, through the REAL
 * `canViewDashboard` / `canViewCoiItemLevel` (`lib/edit/dashboard-access.ts`):
 * refused (404, data never loaded) for an observer, a content editor, an ad
 * hoc `dash:coi` grantee, and `coi_office` while `COI_OFFICE_ITEM_LEVEL` is
 * off; allowed for a superuser and for `coi_office` with it on. Overview and
 * Scholars stay open to every current viewer.
 *
 * Same unevaluated-JSX inspection idiom as `tests/unit/edit-coi-page.test.tsx`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  session: vi.fn(),
  itemLevelFlag: vi.fn(() => false),
  registry: vi.fn(async () => false),
  overview: vi.fn(),
  suggestions: vi.fn(),
  companies: vi.fn(),
  followThrough: vi.fn(),
  dataQuality: vi.fn(),
  roster: vi.fn(),
  facets: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error("__NOT_FOUND__");
  }),
  redirect: vi.fn((url: string) => {
    throw new Error(`__REDIRECT__:${url}`);
  }),
}));

vi.mock("next/navigation", () => ({ redirect: h.redirect, notFound: h.notFound }));
vi.mock("@/lib/auth/effective-identity", () => ({ getEffectiveEditSession: h.session }));
vi.mock("@/lib/auth/coi-office", () => ({
  isCoiOfficeItemLevelEnabled: h.itemLevelFlag,
  isCoiOfficeEnabled: () => true,
  isCoiOffice: async () => false,
}));
vi.mock("@/lib/auth/functional-role-authz", () => ({ registryAdmitsDashboard: h.registry }));
vi.mock("@/lib/edit/data-quality", () => ({
  isDataQualityDashboardEnabled: () => true,
  loadDataQualityScope: vi.fn(),
}));
vi.mock("@/lib/api/coi-office", () => ({
  loadCoiOverview: h.overview,
  loadCoiSuggestions: h.suggestions,
}));
vi.mock("@/lib/api/coi-office-companies", () => ({ loadCoiCompanies: h.companies }));
vi.mock("@/lib/api/coi-office-followthrough", () => ({ loadCoiFollowThrough: h.followThrough }));
vi.mock("@/lib/api/coi-office-data-quality", () => ({ loadCoiDataQuality: h.dataQuality }));
vi.mock("@/lib/api/data-quality", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/api/data-quality")>();
  return { ...actual, loadDataQualityRoster: h.roster, loadDataQualityFacets: h.facets };
});
vi.mock("@/lib/db", () => ({ db: { read: {}, write: {} } }));

import EditCoiPage from "@/app/edit/coi/page";
import { CoiRoster } from "@/components/edit/coi-roster";
import { CoiCompanies } from "@/components/edit/coi-office/coi-companies";
import { CoiDataQualityView } from "@/components/edit/coi-office/coi-data-quality";
import { CoiExportLink } from "@/components/edit/coi-office/coi-export-link";
import { CoiFollowThroughView } from "@/components/edit/coi-office/coi-follow-through";
import { CoiOverviewView } from "@/components/edit/coi-office/coi-overview";
import { CoiSuggestions } from "@/components/edit/coi-office/coi-suggestions";
import { CoiTabs } from "@/components/edit/coi-office/coi-tabs";
import { CoiHeader } from "@/components/edit/coi-office/coi-header";

type El = { type: unknown; props: Record<string, unknown> };
const asEl = (v: unknown) => v as El;
const sp = (o: Record<string, string> = {}) => Promise.resolve(o);

const SUPERUSER = { cwid: "su0001", isSuperuser: true, isCommsSteward: false };
const OBSERVER = { cwid: "ob0001", isSuperuser: false, isCommsSteward: false, isObserver: true };
const CONTENT_EDITOR = {
  cwid: "ce0001",
  isSuperuser: false,
  isCommsSteward: false,
  isContentEditor: true,
};
const GRANTEE = { cwid: "gr0001", isSuperuser: false, isCommsSteward: false };
const COI_OFFICE = { cwid: "co0001", isSuperuser: false, isCommsSteward: false, isCoiOffice: true };

const EMPTY_OVERVIEW = {
  open: {
    High: { rows: 0, pairs: 0, scholars: 0 },
    Medium: { rows: 0, pairs: 0, scholars: 0 },
    any: { rows: 0, pairs: 0, scholars: 0 },
  },
  outcomes: {
    acknowledged: 0,
    dismissed: { historical: 0, invalid: 0, none: 0, other: 0 },
    resolved: { disclosure: 0, other: 0, unknown: 0 },
  },
  departments: [],
  ages: [],
};

const EMPTY_LIST = { total: 0, page: 1, totalPages: 1, rows: [] };
const EMPTY_DATA_QUALITY = {
  checked: 0,
  noGroup: { total: 0, types: [] },
  blanktype: EMPTY_LIST,
  lawfirm: EMPTY_LIST,
};

/** The page's body element and its children (heading, note, tabs, content). */
function parts(result: unknown) {
  const body = asEl(asEl(result).props.children);
  const kids = (body.props.children as unknown[]).map(asEl);
  // The header carries the tab bar (`nav`) and the download (`aside`).
  const header = kids.find((k) => k.type === CoiHeader);
  const tabs = header ? asEl(header.props.nav) : undefined;
  return { body, tabs: tabs?.type === CoiTabs ? tabs : undefined, content: kids.at(-1)! };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.itemLevelFlag.mockReturnValue(false);
  h.registry.mockResolvedValue(false);
  h.overview.mockResolvedValue(EMPTY_OVERVIEW);
  h.suggestions.mockResolvedValue({ groups: [], total: 0, page: 1, totalPages: 1 });
  h.companies.mockResolvedValue({ rows: [], total: 0, page: 1, totalPages: 1 });
  h.followThrough.mockResolvedValue({});
  h.dataQuality.mockResolvedValue(EMPTY_DATA_QUALITY);
  h.roster.mockResolvedValue({
    entries: [],
    total: 0,
    counts: { inScope: 0, missingHeadshot: 0, missingOverview: 0, withCoi: 0 },
  });
  h.facets.mockResolvedValue({
    roleCategories: [],
    departments: [],
    centers: [],
    institutions: [],
  });
});

describe("Suggestions tab — refused unless canViewCoiItemLevel", () => {
  it.each([
    ["an observer", OBSERVER, false],
    ["a content editor", CONTENT_EDITOR, false],
    ["an ad hoc dash:coi grantee", GRANTEE, true],
    ["coi_office with COI_OFFICE_ITEM_LEVEL off", COI_OFFICE, false],
  ])("%s → 404 and the suggestions are never loaded", async (_label, session, granted) => {
    h.session.mockResolvedValue(session);
    h.registry.mockResolvedValue(granted);
    await expect(EditCoiPage({ searchParams: sp({ tab: "suggestions" }) })).rejects.toThrow(
      "__NOT_FOUND__",
    );
    expect(h.suggestions).not.toHaveBeenCalled();
  });

  it("the grantee does reach the page itself (Overview), so the 404 is the tab gate", async () => {
    h.session.mockResolvedValue(GRANTEE);
    h.registry.mockResolvedValue(true);
    const { tabs, content } = parts(await EditCoiPage({ searchParams: sp() }));
    expect(content.type).toBe(CoiOverviewView);
    expect(tabs?.props.tabs).toEqual(["overview", "scholars", "dataquality"]);
  });

  it("a superuser gets it (bypasses the flag)", async () => {
    h.session.mockResolvedValue(SUPERUSER);
    const { tabs, content } = parts(
      await EditCoiPage({ searchParams: sp({ tab: "suggestions" }) }),
    );
    expect(content.type).toBe(CoiSuggestions);
    expect(tabs?.props.tabs).toEqual([
      "overview",
      "suggestions",
      "scholars",
      "companies",
      "followthrough",
      "dataquality",
    ]);
    expect(h.suggestions).toHaveBeenCalledOnce();
  });

  it("coi_office with COI_OFFICE_ITEM_LEVEL on gets it", async () => {
    h.session.mockResolvedValue(COI_OFFICE);
    h.itemLevelFlag.mockReturnValue(true);
    const { content } = parts(await EditCoiPage({ searchParams: sp({ tab: "suggestions" }) }));
    expect(content.type).toBe(CoiSuggestions);
  });

  it("students & alumni stay out for a non-superuser even when asked for", async () => {
    h.session.mockResolvedValue(COI_OFFICE);
    h.itemLevelFlag.mockReturnValue(true);
    const { content } = parts(
      await EditCoiPage({ searchParams: sp({ tab: "suggestions", students: "1" }) }),
    );
    const [, params] = h.suggestions.mock.calls[0];
    expect(params.includeStudents).toBe(false);
    expect(content.props.canIncludeStudents).toBe(false);
  });

  it("a superuser may include them; filters thread through", async () => {
    h.session.mockResolvedValue(SUPERUSER);
    await EditCoiPage({
      searchParams: sp({
        tab: "suggestions",
        students: "1",
        tier: "Medium",
        unit: "dept:D1",
        company: "acme",
      }),
    });
    const [, params] = h.suggestions.mock.calls[0];
    expect(params).toMatchObject({
      includeStudents: true,
      tier: "Medium",
      unitValues: ["dept:D1"],
      company: "acme",
    });
  });
});

describe("Overview and Scholars — every current viewer", () => {
  it.each([
    ["an observer", OBSERVER],
    ["coi_office (item level off)", COI_OFFICE],
  ])(
    "%s gets the Overview by default, without the Suggestions tab, links not item-level",
    async (_l, session) => {
      h.session.mockResolvedValue(session);
      const { tabs, content } = parts(await EditCoiPage({ searchParams: sp() }));
      expect(content.type).toBe(CoiOverviewView);
      expect(content.props.itemLevel).toBe(false);
      expect(tabs?.props.tabs).toEqual(["overview", "scholars", "dataquality"]);
      expect(h.overview).toHaveBeenCalledOnce();
      expect(h.roster).not.toHaveBeenCalled();
    },
  );

  it("a superuser's Overview links to Suggestions", async () => {
    h.session.mockResolvedValue(SUPERUSER);
    const { content } = parts(await EditCoiPage({ searchParams: sp() }));
    expect(content.props.itemLevel).toBe(true);
  });

  it("Scholars is today's roster, with the tab bar handed in", async () => {
    h.session.mockResolvedValue(OBSERVER);
    const roster = asEl(
      asEl(await EditCoiPage({ searchParams: sp({ tab: "scholars" }) })).props.children,
    );
    expect(roster.type).toBe(CoiRoster);
    expect(asEl(roster.props.nav).type).toBe(CoiTabs);
    expect(asEl(roster.props.nav).props.active).toBe("scholars");
    expect(h.overview).not.toHaveBeenCalled();
    expect(h.suggestions).not.toHaveBeenCalled();
  });

  it("a person with no COI access still 404s on every tab", async () => {
    h.session.mockResolvedValue(GRANTEE); // no grant
    for (const tab of [
      "overview",
      "suggestions",
      "scholars",
      "companies",
      "followthrough",
      "dataquality",
    ]) {
      await expect(EditCoiPage({ searchParams: sp({ tab }) })).rejects.toThrow("__NOT_FOUND__");
    }
    expect(h.overview).not.toHaveBeenCalled();
    expect(h.roster).not.toHaveBeenCalled();
    expect(h.companies).not.toHaveBeenCalled();
    expect(h.followThrough).not.toHaveBeenCalled();
    expect(h.dataQuality).not.toHaveBeenCalled();
  });
});

describe("Data quality — every current viewer; scholar links only item-level", () => {
  it.each([
    ["an observer", OBSERVER, false, false, false],
    ["a content editor", CONTENT_EDITOR, false, false, false],
    ["an ad hoc dash:coi grantee", GRANTEE, true, false, false],
    ["coi_office with COI_OFFICE_ITEM_LEVEL off", COI_OFFICE, false, false, false],
    ["coi_office with COI_OFFICE_ITEM_LEVEL on", COI_OFFICE, false, true, true],
    ["a superuser", SUPERUSER, false, false, true],
  ])("%s gets the tab", async (_label, session, granted, flag, itemLevel) => {
    h.session.mockResolvedValue(session);
    h.registry.mockResolvedValue(granted);
    h.itemLevelFlag.mockReturnValue(flag);
    const { tabs, content } = parts(
      await EditCoiPage({ searchParams: sp({ tab: "dataquality", lp: "3", bp: "x" }) }),
    );
    expect(content.type).toBe(CoiDataQualityView);
    expect(content.props.itemLevel).toBe(itemLevel);
    expect(tabs?.props.tabs).toContain("dataquality");
    expect(h.dataQuality).toHaveBeenCalledOnce();
    const [, params] = h.dataQuality.mock.calls[0];
    expect(params).toEqual({ pages: { blanktype: 1, lawfirm: 3 } });
  });
});

describe("Companies and Follow-through — refused unless canViewCoiItemLevel", () => {
  it.each([
    ["an observer", OBSERVER, false],
    ["a content editor", CONTENT_EDITOR, false],
    ["an ad hoc dash:coi grantee", GRANTEE, true],
    ["coi_office with COI_OFFICE_ITEM_LEVEL off", COI_OFFICE, false],
  ])("%s → 404 on both, and neither loads", async (_label, session, granted) => {
    h.session.mockResolvedValue(session);
    h.registry.mockResolvedValue(granted);
    for (const tab of ["companies", "followthrough"]) {
      await expect(EditCoiPage({ searchParams: sp({ tab }) })).rejects.toThrow("__NOT_FOUND__");
    }
    expect(h.companies).not.toHaveBeenCalled();
    expect(h.followThrough).not.toHaveBeenCalled();
  });

  it.each([
    ["a superuser", SUPERUSER, false],
    ["coi_office with COI_OFFICE_ITEM_LEVEL on", COI_OFFICE, true],
  ])("%s gets both, filters parsed and allowlisted", async (_label, session, flag) => {
    h.session.mockResolvedValue(session);
    h.itemLevelFlag.mockReturnValue(flag);

    const companies = parts(
      await EditCoiPage({
        searchParams: sp({ tab: "companies", q: "examplecorp", tier: "all", sort: "evil" }),
      }),
    );
    expect(companies.content.type).toBe(CoiCompanies);
    const [, cp] = h.companies.mock.calls[0];
    expect(cp).toMatchObject({ q: "examplecorp", tier: "all", sort: "undisclosed" });

    const ft = parts(
      await EditCoiPage({ searchParams: sp({ tab: "followthrough", days: "45", ip: "2" }) }),
    );
    expect(ft.content.type).toBe(CoiFollowThroughView);
    const [, fp] = h.followThrough.mock.calls[0];
    expect(fp).toMatchObject({ days: 90, pages: { ignored: 2, disclosed: 1, reopened: 1 } });
  });
});

describe("Export to Excel link — only for viewers who pass the export gate", () => {
  /** The `CoiExportLink` element's `href` (null = no link rendered). */
  function exportHref(result: unknown): string | null {
    const body = asEl(asEl(result).props.children);
    const header = (body.props.children as unknown[]).map(asEl).find((k) => k.type === CoiHeader);
    const link = header ? asEl(header.props.aside) : undefined;
    expect(link?.type).toBe(CoiExportLink);
    expect(link).toBeDefined();
    return link!.props.href as string | null;
  }

  it.each([
    ["an observer", OBSERVER, false],
    ["a content editor", CONTENT_EDITOR, false],
    ["an ad hoc dash:coi grantee", GRANTEE, true],
  ])("%s sees Data quality but no export link", async (_l, session, granted) => {
    h.session.mockResolvedValue(session);
    h.registry.mockResolvedValue(granted);
    h.itemLevelFlag.mockReturnValue(true);
    expect(exportHref(await EditCoiPage({ searchParams: sp({ tab: "dataquality" }) }))).toBeNull();
  });

  it("coi_office gets the Data quality link even with item level off", async () => {
    h.session.mockResolvedValue(COI_OFFICE);
    expect(
      exportHref(await EditCoiPage({ searchParams: sp({ tab: "dataquality", lp: "2" }) })),
    ).toBe("/edit/coi/export?tab=dataquality");
  });

  it("no link on the Overview", async () => {
    h.session.mockResolvedValue(SUPERUSER);
    expect(exportHref(await EditCoiPage({ searchParams: sp() }))).toBeNull();
  });

  it("Suggestions: the link carries the current filters, not the page", async () => {
    h.session.mockResolvedValue(COI_OFFICE);
    h.itemLevelFlag.mockReturnValue(true);
    const href = exportHref(
      await EditCoiPage({
        searchParams: sp({
          tab: "suggestions",
          tier: "Medium",
          company: "ex",
          page: "3",
          students: "1",
        }),
      }),
    );
    // Students dropped for a non-superuser, as on the page.
    expect(href).toBe("/edit/coi/export?tab=suggestions&tier=Medium&company=ex");
  });

  it("Companies and Follow-through carry theirs", async () => {
    h.session.mockResolvedValue(SUPERUSER);
    expect(
      exportHref(
        await EditCoiPage({ searchParams: sp({ tab: "companies", q: "ex", undisclosed: "1" }) }),
      ),
    ).toBe("/edit/coi/export?tab=companies&q=ex&undisclosed=1");
    expect(
      exportHref(
        await EditCoiPage({ searchParams: sp({ tab: "followthrough", days: "30", ip: "2" }) }),
      ),
    ).toBe("/edit/coi/export?tab=followthrough&days=30");
  });
});
