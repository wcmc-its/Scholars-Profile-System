/**
 * `app/edit/coi/scholar/[cwid]/page.tsx` — the read-only COI scholar view.
 *
 * Access matrix through the REAL `canViewDashboard` / `canViewCoiItemLevel`
 * (`lib/edit/dashboard-access.ts`): 404 with nothing loaded for an observer,
 * a content editor, an ad hoc `dash:coi` grantee, and `coi_office` while
 * `COI_OFFICE_ITEM_LEVEL` is off; allowed for a superuser and for `coi_office`
 * with it on. A malformed or unknown CWID is a 404 too.
 *
 * Plus a render smoke test of `CoiScholarView` (header, both columns, the
 * empty-disclosures state, reviewed groups collapsed, no action buttons) and
 * the Suggestions tab's scholar-name link. Synthetic data only. Same
 * unevaluated-JSX idiom as `tests/unit/edit-coi-tabs-page.test.tsx`.
 */
import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  session: vi.fn(),
  itemLevelFlag: vi.fn(() => false),
  registry: vi.fn(async () => false),
  header: vi.fn(),
  disclosures: vi.fn(),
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
vi.mock("@/lib/api/coi-office-scholar", () => ({
  loadCoiScholarHeader: h.header,
  loadCoiScholarDisclosures: h.disclosures,
  loadCoiScholarSuggestions: h.suggestions,
}));
vi.mock("@/lib/db", () => ({ db: { read: {}, write: {} } }));

import EditCoiScholarPage from "@/app/edit/coi/scholar/[cwid]/page";
import { CoiScholarView } from "@/components/edit/coi-office/coi-scholar-view";
import { CoiSuggestions } from "@/components/edit/coi-office/coi-suggestions";
import type { CoiSuggestionGroup } from "@/lib/api/coi-office";
import type { CoiScholarHeader } from "@/lib/api/coi-office-scholar";
import { DEFAULT_SUGGESTION_PARAMS } from "@/lib/edit/coi-office-params";

type El = { type: unknown; props: Record<string, unknown> };
const asEl = (v: unknown) => v as El;
const params = (cwid: string) => Promise.resolve({ cwid });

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

const HEADER: CoiScholarHeader = {
  cwid: "zz0001",
  name: "Test Scholar One",
  title: "Professor of Testing",
  dept: "Department of Examples",
  slug: "test-scholar-one",
};

function group(over: Partial<CoiSuggestionGroup> = {}): CoiSuggestionGroup {
  return {
    cwid: "zz0001",
    hasDisclosures: true,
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
    nearestDisclosedEntity: "Examplecorp Holdings",
    nearestDisclosedScore: 0.81,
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

beforeEach(() => {
  vi.clearAllMocks();
  h.itemLevelFlag.mockReturnValue(false);
  h.registry.mockResolvedValue(false);
  h.header.mockResolvedValue(HEADER);
  h.disclosures.mockResolvedValue([]);
  h.suggestions.mockResolvedValue({ open: [], reviewed: [] });
});

function expectNothingLoaded() {
  expect(h.header).not.toHaveBeenCalled();
  expect(h.disclosures).not.toHaveBeenCalled();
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
    await expect(EditCoiScholarPage({ params: params("zz0001") })).rejects.toThrow("__NOT_FOUND__");
    expectNothingLoaded();
  });

  it("signed out → SAML login, returning here", async () => {
    h.session.mockResolvedValue(null);
    await expect(EditCoiScholarPage({ params: params("zz0001") })).rejects.toThrow(
      "__REDIRECT__:/api/auth/saml/login?return=/edit/coi/scholar/zz0001",
    );
    expectNothingLoaded();
  });

  it("a superuser gets it, students in scope", async () => {
    h.session.mockResolvedValue(SUPERUSER);
    const shell = asEl(await EditCoiScholarPage({ params: params("zz0001") }));
    const view = asEl(shell.props.children);
    expect(view.type).toBe(CoiScholarView);
    expect(view.props.scholar).toBe(HEADER);
    expect(h.header).toHaveBeenCalledWith(expect.anything(), "zz0001", true);
    expect(h.disclosures).toHaveBeenCalledWith(expect.anything(), "zz0001");
    expect(h.suggestions).toHaveBeenCalledWith(expect.anything(), HEADER);
  });

  it("coi_office with COI_OFFICE_ITEM_LEVEL on gets it, students out of scope", async () => {
    h.session.mockResolvedValue(COI_OFFICE);
    h.itemLevelFlag.mockReturnValue(true);
    const view = asEl(asEl(await EditCoiScholarPage({ params: params("zz0001") })).props.children);
    expect(view.type).toBe(CoiScholarView);
    expect(h.header).toHaveBeenCalledWith(expect.anything(), "zz0001", false);
  });
});

describe("CWID", () => {
  it.each(["a", "zz 0001", "zz0001;drop", "../etc", "x".repeat(33)])(
    "malformed %j → 404 before any query",
    async (cwid) => {
      h.session.mockResolvedValue(SUPERUSER);
      await expect(EditCoiScholarPage({ params: params(cwid) })).rejects.toThrow("__NOT_FOUND__");
      expectNothingLoaded();
    },
  );

  it("unknown (or out of scope) → 404, the columns never load", async () => {
    h.session.mockResolvedValue(SUPERUSER);
    h.header.mockResolvedValue(null);
    await expect(EditCoiScholarPage({ params: params("zz9999") })).rejects.toThrow("__NOT_FOUND__");
    expect(h.disclosures).not.toHaveBeenCalled();
    expect(h.suggestions).not.toHaveBeenCalled();
  });
});

describe("CoiScholarView", () => {
  it("header: full name, CWID in mono, title · dept, profile link, back to Suggestions", () => {
    render(
      <CoiScholarView scholar={HEADER} disclosures={[]} suggestions={{ open: [], reviewed: [] }} />,
    );
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Test Scholar One");
    expect(screen.getByText("zz0001").className).toContain("font-mono");
    expect(screen.getByText("Professor of Testing · Department of Examples")).toBeTruthy();
    expect(screen.getByTestId("coi-scholar-profile-link").getAttribute("href")).toBe(
      "/scholars/test-scholar-one",
    );
    expect(screen.getByText("← COI Suggestions").closest("a")?.getAttribute("href")).toBe(
      "/edit/coi?tab=suggestions",
    );
  });

  it("empty disclosures say so plainly; no profile link without a slug", () => {
    render(
      <CoiScholarView
        scholar={{ ...HEADER, slug: null }}
        disclosures={[]}
        suggestions={{ open: [], reviewed: [] }}
      />,
    );
    expect(screen.getByTestId("coi-disclosures-empty").textContent).toBe("No disclosures on file");
    expect(screen.queryByTestId("coi-scholar-profile-link")).toBeNull();
  });

  it("both columns: disclosure fields, NULL group as No group, groups open then reviewed collapsed, no buttons", () => {
    render(
      <CoiScholarView
        scholar={HEADER}
        disclosures={[
          {
            id: "d1",
            entity: "Samplebio LLC",
            activityType: "Consulting",
            activityGroup: null,
            value: "0-$4,999",
            relatesTo: "Self",
            chairApproval: "Yes",
            wcmFacilities: "No",
            purchasingProcurement: null,
          },
        ]}
        suggestions={{
          open: [group()],
          reviewed: [
            group({
              companyKey: "Otherco",
              entities: ["Otherco"],
              canonicalEntity: null,
              tier: "Medium",
              status: "dismissed",
              feedbackReasons: ["historical"],
              daysOpen: null,
              evidence: [
                {
                  ...group().evidence[0],
                  id: "o1",
                  entity: "Otherco",
                  tier: "Medium",
                  status: "dismissed",
                  feedbackReason: "historical",
                },
              ],
            }),
          ],
        }}
      />,
    );
    const d = screen.getByTestId("coi-disclosure");
    expect(within(d).getByText("Samplebio LLC")).toBeTruthy();
    expect(within(d).getByText("Consulting")).toBeTruthy();
    expect(within(d).getByText("No group")).toBeTruthy();
    expect(within(d).getByText("0-$4,999")).toBeTruthy();

    const open = screen.getByTestId("coi-scholar-open");
    expect(within(open).getByText("Examplecorp Inc.")).toBeTruthy();
    expect(within(open).getByText("Examplecorp Holdings (score 0.81)")).toBeTruthy();
    expect(within(open).getByText("42")).toBeTruthy();
    expect(within(open).getByText("PMID 100001").getAttribute("href")).toBe(
      "https://pubmed.ncbi.nlm.nih.gov/100001/",
    );
    expect(within(open).getByText("The author reports fees from Examplecorp Inc.")).toBeTruthy();

    const reviewed = screen.getByTestId("coi-scholar-reviewed");
    expect(reviewed.tagName).toBe("DETAILS");
    expect(reviewed.hasAttribute("open")).toBe(false);
    expect(within(reviewed).getByText("Dismissed (Historical)")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    expect(within(open).getByText("Scholar")).toBeTruthy();
    expect(within(reviewed).getByText("Scholar")).toBeTruthy();
  });

  it("unattributed groups say so", () => {
    render(
      <CoiScholarView
        scholar={HEADER}
        disclosures={[]}
        suggestions={{ open: [group({ attribution: "unattributed" })], reviewed: [] }}
      />,
    );
    const open = screen.getByTestId("coi-scholar-open");
    expect(within(open).getByText("Unattributed")).toBeTruthy();
    expect(within(open).queryByText("Scholar")).toBeNull();
  });

  it("a mixed-status group shows each paper's status and keeps reasons off the open status", () => {
    const base = group().evidence[0];
    render(
      <CoiScholarView
        scholar={HEADER}
        disclosures={[]}
        suggestions={{
          open: [
            group({
              tier: "High",
              status: "new",
              feedbackReasons: ["historical"],
              evidence: [
                { ...base, id: "a", pmid: "200001", tier: "Medium", status: "new" },
                {
                  ...base,
                  id: "b",
                  pmid: "200002",
                  tier: "High",
                  status: "dismissed",
                  feedbackReason: "historical",
                },
                {
                  ...base,
                  id: "c",
                  pmid: "200003",
                  tier: "Medium",
                  status: "dismissed",
                  feedbackReason: "historical",
                },
              ],
            }),
          ],
          reviewed: [],
        }}
      />,
    );
    const open = screen.getByTestId("coi-scholar-open");
    expect(within(open).getByText("Open; 2 papers dismissed (Historical)")).toBeTruthy();
    expect(within(open).queryByText("Open (Historical)")).toBeNull();
    const lines = within(open)
      .getAllByTestId("coi-scholar-paper-status")
      .map((el) => el.textContent);
    expect(lines).toEqual([
      "As written: Examplecorp Inc. · Medium · Open",
      "As written: Examplecorp Inc. · High · Dismissed (Historical)",
      "As written: Examplecorp Inc. · Medium · Dismissed (Historical)",
    ]);
  });
});

describe("Suggestions tab links the scholar name here", () => {
  it("the name opens /edit/coi/scholar/[cwid]", () => {
    render(
      <CoiSuggestions
        params={DEFAULT_SUGGESTION_PARAMS}
        result={{ groups: [group()], total: 1, page: 1, totalPages: 1 }}
        facets={{ departments: [] }}
        canIncludeStudents={false}
      />,
    );
    const link = screen.getByTestId("coi-scholar-link");
    expect(link.textContent).toBe("Test Scholar One");
    expect(link.getAttribute("href")).toBe("/edit/coi/scholar/zz0001");
  });
});
