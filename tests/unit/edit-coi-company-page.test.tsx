/**
 * `app/edit/coi/company/[key]/page.tsx` — the read-only COI company page.
 *
 * Access matrix through the REAL `canViewDashboard` / `canViewCoiItemLevel`:
 * 404 with nothing loaded for an observer, a content editor, an ad hoc
 * `dash:coi` grantee, and `coi_office` while `COI_OFFICE_ITEM_LEVEL` is off;
 * allowed for a superuser and for `coi_office` with it on. A malformed or
 * unknown key is a 404 too.
 *
 * Plus a render smoke test of `CoiCompanyView`, the Companies tab's company
 * link and count links, and the Suggestions row's company link. Synthetic
 * data only. Same unevaluated-JSX idiom as `edit-coi-scholar-page.test.tsx`.
 */
import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  session: vi.fn(),
  itemLevelFlag: vi.fn(() => false),
  registry: vi.fn(async () => false),
  disclosures: vi.fn(),
  header: vi.fn(),
  suggestions: vi.fn(),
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
vi.mock("@/lib/api/coi-office", () => ({ loadCoiSuggestions: h.suggestions }));
vi.mock("@/lib/api/coi-office-companies", () => ({
  loadCoiCompanyDisclosures: h.disclosures,
  loadCoiCompanyHeader: h.header,
  disclosuresFor: (all: { companyKey: string }[], key: string) =>
    all.filter((d) => d.companyKey.toLowerCase() === key.toLowerCase()),
}));
vi.mock("@/lib/db", () => ({ db: { read: {}, write: {} } }));

import EditCoiCompanyPage from "@/app/edit/coi/company/[key]/page";
import { CoiCompanies } from "@/components/edit/coi-office/coi-companies";
import { CoiCompanyView } from "@/components/edit/coi-office/coi-company-view";
import { CoiSuggestions } from "@/components/edit/coi-office/coi-suggestions";
import type { CoiSuggestionGroup } from "@/lib/api/coi-office";
import type { CoiCompanyDisclosure, CoiCompanyHeader } from "@/lib/api/coi-office-companies";
import { DEFAULT_COMPANY_PARAMS, DEFAULT_SUGGESTION_PARAMS } from "@/lib/edit/coi-office-params";

type El = { type: unknown; props: Record<string, unknown> };
const asEl = (v: unknown) => v as El;
const params = (key: string) => Promise.resolve({ key });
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

const HEADER: CoiCompanyHeader = {
  companyKey: "Examplecorp",
  name: "Examplecorp",
  canonical: true,
  variants: ["Examplecorp Inc.", "Samplegen"],
};

const DISCLOSURE: CoiCompanyDisclosure = {
  id: "d1",
  cwid: "zz0002",
  scholarName: "Test Scholar Two",
  deptName: "Department of Samples",
  entity: "Samplegen & Co",
  companyKey: "Examplecorp",
  activityType: "Consulting",
  activityGroup: null,
  value: "0-$4,999",
};

function group(over: Partial<CoiSuggestionGroup> = {}): CoiSuggestionGroup {
  return {
    cwid: "zz0001",
    hasDisclosures: false,
    scholarName: "Test Scholar One",
    scholarTitle: "Professor of Testing",
    deptName: "Department of Examples",
    companyKey: "Examplecorp",
    entities: ["Examplecorp Inc."],
    canonicalEntity: "Examplecorp",
    tier: "High",
    attribution: "scholar",
    status: "new",
    feedbackReasons: [],
    nearestDisclosedEntity: null,
    nearestDisclosedScore: null,
    daysOpen: 42,
    evidence: [
      {
        id: "e1",
        pmid: "100001",
        title: "A synthetic paper",
        year: 2025,
        pubDate: "2025-03-04",
        entity: "Examplecorp Inc.",
        tier: "High",
        status: "new",
        feedbackReason: null,
        sourceSentence: "The author reports fees from Examplecorp Inc.",
      },
    ],
    ...over,
  };
}

const NAMED = { groups: [group()], total: 1, page: 1, totalPages: 1 };

beforeEach(() => {
  vi.clearAllMocks();
  h.itemLevelFlag.mockReturnValue(false);
  h.registry.mockResolvedValue(false);
  h.disclosures.mockResolvedValue([DISCLOSURE]);
  h.header.mockResolvedValue(HEADER);
  h.suggestions.mockResolvedValue(NAMED);
});

function expectNothingLoaded() {
  expect(h.disclosures).not.toHaveBeenCalled();
  expect(h.header).not.toHaveBeenCalled();
  expect(h.suggestions).not.toHaveBeenCalled();
}

describe("access — refused unless canViewCoiItemLevel", () => {
  it.each([
    ["an observer", OBSERVER, false],
    ["a content editor", CONTENT_EDITOR, false],
    ["an ad hoc dash:coi grantee", GRANTEE, true],
    ["coi_office with COI_OFFICE_ITEM_LEVEL off", COI_OFFICE, false],
    ["someone with no COI access", GRANTEE, false],
  ])("%s → 404 and nothing is loaded", async (_label, session, granted) => {
    h.session.mockResolvedValue(session);
    h.registry.mockResolvedValue(granted);
    await expect(EditCoiCompanyPage({ params: params("Examplecorp") })).rejects.toThrow(
      "__NOT_FOUND__",
    );
    expectNothingLoaded();
  });

  it("signed out → SAML login, returning here (encoded)", async () => {
    h.session.mockResolvedValue(null);
    await expect(EditCoiCompanyPage({ params: params("foo%20and%20bar") })).rejects.toThrow(
      "__REDIRECT__:/api/auth/saml/login?return=/edit/coi/company/foo%20and%20bar",
    );
    expectNothingLoaded();
  });

  it.each([
    ["a superuser", SUPERUSER, false],
    ["coi_office with COI_OFFICE_ITEM_LEVEL on", COI_OFFICE, true],
  ])("%s gets it: open suggestions of any tier for exactly this key", async (_l, session, flag) => {
    h.session.mockResolvedValue(session);
    h.itemLevelFlag.mockReturnValue(flag);
    const shell = asEl(
      await EditCoiCompanyPage({ params: params("Examplecorp"), searchParams: sp({ page: "2" }) }),
    );
    const view = asEl(shell.props.children);
    expect(view.type).toBe(CoiCompanyView);
    expect(view.props.company).toBe(HEADER);
    expect(view.props.disclosures).toEqual([DISCLOSURE]);
    expect(h.header).toHaveBeenCalledWith(expect.anything(), "Examplecorp", [DISCLOSURE]);
    const [, p] = h.suggestions.mock.calls[0];
    expect(p).toMatchObject({
      companyKey: "Examplecorp",
      tier: "all",
      status: "new",
      includeStudents: false,
      page: 2,
    });
  });

  it("decodes an encoded key once", async () => {
    h.session.mockResolvedValue(SUPERUSER);
    await EditCoiCompanyPage({ params: params("foo%20%26%20bar") });
    expect(h.header).toHaveBeenCalledWith(expect.anything(), "foo & bar", expect.anything());
  });
});

describe("key", () => {
  it.each(["", "   ", "%E0%A4%A", "%00bad", "x".repeat(513)])(
    "malformed %j → 404 before any query",
    async (key) => {
      h.session.mockResolvedValue(SUPERUSER);
      await expect(EditCoiCompanyPage({ params: params(key) })).rejects.toThrow("__NOT_FOUND__");
      expectNothingLoaded();
    },
  );

  it("unknown (no in-scope suggestion or disclosure) → 404, suggestions never load", async () => {
    h.session.mockResolvedValue(SUPERUSER);
    h.header.mockResolvedValue(null);
    await expect(EditCoiCompanyPage({ params: params("nothing here") })).rejects.toThrow(
      "__NOT_FOUND__",
    );
    expect(h.suggestions).not.toHaveBeenCalled();
  });
});

describe("CoiCompanyView", () => {
  it("header with variants; both sections with counts that link to themselves; no buttons", () => {
    render(<CoiCompanyView company={HEADER} disclosures={[DISCLOSURE]} named={NAMED} />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Examplecorp");
    expect(screen.getByTestId("coi-company-variants").textContent).toBe(
      "Also written: Examplecorp Inc.; Samplegen",
    );

    const disclose = screen.getByTestId("coi-company-disclose");
    expect(disclose.id).toBe("coi-company-disclose");
    expect(within(disclose).getByText("(1 scholar)").getAttribute("href")).toBe(
      "/edit/coi/company/Examplecorp#coi-company-disclose",
    );
    const d = screen.getByTestId("coi-company-discloser");
    expect(within(d).getByText("Test Scholar Two").getAttribute("href")).toBe(
      "/edit/coi/scholar/zz0002",
    );
    expect(within(d).getByText("zz0002").className).toContain("font-mono");
    expect(within(d).getByText("Consulting")).toBeTruthy();
    expect(within(d).getByText("No group")).toBeTruthy();
    expect(within(d).getByText("0-$4,999")).toBeTruthy();

    const named = screen.getByTestId("coi-company-named");
    expect(within(named).getByText("(1 scholar)").getAttribute("href")).toBe(
      "/edit/coi?tab=suggestions&tier=all&ckey=Examplecorp",
    );
    const row = screen.getByTestId("coi-company-named-row");
    expect(within(row).getByText("Test Scholar One").getAttribute("href")).toBe(
      "/edit/coi/scholar/zz0001",
    );
    expect(within(row).getByTestId("coi-no-disclosures-badge")).toBeTruthy();
    expect(within(row).getByText("42")).toBeTruthy();
    expect(within(named).getByText("The author reports fees from Examplecorp Inc.")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("empty sections say so", () => {
    render(
      <CoiCompanyView
        company={HEADER}
        disclosures={[]}
        named={{ groups: [], total: 0, page: 1, totalPages: 1 }}
      />,
    );
    expect(screen.getByTestId("coi-company-disclose-empty")).toBeTruthy();
    expect(screen.getByTestId("coi-company-named-empty")).toBeTruthy();
  });
});

describe("links into the company page", () => {
  it("Companies tab: name → company page; counts → the list they count", () => {
    render(
      <CoiCompanies
        params={DEFAULT_COMPANY_PARAMS}
        result={{
          rows: [
            {
              companyKey: "foo and bar",
              name: "Foo & Bar",
              variants: ["FOO AND BAR LLC"],
              disclosers: 2,
              undisclosed: 3,
              highPapers: 5,
              highPairs: 3,
              mediumPapers: 0,
              newest: "2025-03-04",
              newestDate: null,
              newestYear: null,
              canonical: false,
            },
          ],
          total: 1,
          page: 1,
          totalPages: 1,
        }}
      />,
    );
    const row = screen.getByTestId("coi-company-row");
    expect(within(row).getByTestId("coi-company-name").getAttribute("href")).toBe(
      "/edit/coi/company/foo%20and%20bar",
    );
    expect(within(row).getByText("2").getAttribute("href")).toBe(
      "/edit/coi/company/foo%20and%20bar#coi-company-disclose",
    );
    expect(
      within(row).getByText("3", { selector: "a[title^='Scholars whose']" }).getAttribute("href"),
    ).toBe("/edit/coi?tab=suggestions&ckey=foo+and+bar");
    expect(within(row).getByText("5").getAttribute("href")).toBe(
      "/edit/coi?tab=suggestions&ckey=foo+and+bar",
    );
    // A zero is not a link.
    expect(within(row).getByText("0").tagName).toBe("SPAN");
    expect(within(row).getByText("Also written: FOO AND BAR LLC")).toBeTruthy();
  });

  it("Suggestions row: the company opens its company page", () => {
    render(
      <CoiSuggestions
        params={DEFAULT_SUGGESTION_PARAMS}
        result={{ groups: [group()], total: 1, page: 1, totalPages: 1 }}
        facets={{ departments: [] }}
        canIncludeStudents={false}
      />,
    );
    const link = screen.getByTestId("coi-company-link");
    expect(link.textContent).toBe("Examplecorp Inc.");
    expect(link.getAttribute("href")).toBe("/edit/coi/company/Examplecorp");
  });
});
