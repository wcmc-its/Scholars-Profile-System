/**
 * `app/edit/reports/[report]/page.tsx` — the routing contract of the one
 * dynamic report page (registry plan, 2026-09-20), the part no per-report
 * suite covers. Protects: no session → SSO redirect carrying the segment,
 * before any read; a NUMBER segment → a plain `redirect` (never
 * `permanentRedirect` — the slug is renameable) to the CURRENT slug with the
 * query string carried over, and no gate or loader runs; the slug resolves
 * through `report_meta` (a renamed row wins, the default slug then 404s);
 * an unknown slug → 404; the unit gate hands `resolveNumberedReportCenterCode`
 * the kinds `REPORT_NUMBERS_BY_KIND` allows for THAT report (so `?kind=core`
 * is honoured on report 3 and ignored on report 4); the "← All reports" link
 * carries `center` + `kind` for a non-center unit and is bare for the
 * person-gated report; `generateMetadata` resolves the same way.
 *
 * Collaborators are mocked at the module boundary; `report_meta` is the
 * `reportMeta.findMany` seam on the db mock so the real `loadReportMeta`
 * merges rows over defaults. Each test awaits the page and renders the tree
 * (the mocked `ReportHeader` prints its `n`, the real `Link` prints its href).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const h = vi.hoisted(() => ({
  mockGetEditSession: vi.fn(),
  mockPartnerSession: vi.fn(),
  mockNotFound: vi.fn(() => {
    throw new Error("__NOT_FOUND__");
  }),
  mockRedirect: vi.fn((url: string) => {
    throw new Error(`__REDIRECT__:${url}`);
  }),
  mockPermanentRedirect: vi.fn((url: string) => {
    throw new Error(`__PERMANENT_REDIRECT__:${url}`);
  }),
  mockReportMetaFindMany: vi.fn(),
  mockResolveNumbered: vi.fn(),
  mockLoadReportsContext: vi.fn(),
  mockGetReportScopes: vi.fn(),
  mockListReportAccess: vi.fn(),
  mockLoadPubsReport: vi.fn(),
  mockLoadMentoredReport: vi.fn(),
  mockLoadGradYears: vi.fn(),
  mockCanView24: vi.fn(),
  mockLanding24: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  notFound: h.mockNotFound,
  redirect: h.mockRedirect,
  permanentRedirect: h.mockPermanentRedirect,
}));
vi.mock("@/lib/auth/effective-identity", () => ({ getEffectiveEditSession: h.mockGetEditSession }));
vi.mock("@/lib/auth/partner-login", () => ({
  getPartnerEditSession: h.mockPartnerSession,
  PARTNER_HOME: "/edit/cornell",
}));
vi.mock("@/lib/db", () => ({
  db: { read: { reportMeta: { findMany: h.mockReportMetaFindMany } }, write: {} },
}));
vi.mock("@/lib/edit/cancer-center-reports", () => ({
  PROGRAM_TAXONOMY_REPORTS: [1, 2, 17, 18, 19, 20],
  // Every report: no unit in these fixtures is narrowed by the taxonomy gate.
  reportNumbersForUnit: () => [1, 2, 3, 4, 5, 6, 11, 12, 13, 17, 18, 19, 20, 21],
  loadReportsContext: h.mockLoadReportsContext,
  resolveNumberedReportCenterCode: h.mockResolveNumbered,
  // The core header (`?kind=core`) lists the viewer's cores.
  loadReportableUnitsForActor: vi.fn().mockResolvedValue([]),
  REPORT_NUMBERS_BY_KIND: {
    center: [1, 2, 3, 4, 5, 6],
    department: [3, 6],
    division: [3, 6],
    core: [3, 6],
  },
}));
vi.mock("@/lib/edit/report-access", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/edit/report-access")>();
  return {
    ...actual,
    getReportScopes: h.mockGetReportScopes,
    listReportAccess: h.mockListReportAccess,
  };
});
// Every report loader at its empty state — the bodies are covered elsewhere.
vi.mock("@/lib/edit/cancer-center-publications-report", () => ({
  HIGH_IMPACT_THRESHOLD: 10,
  loadUnitPublicationsReport: h.mockLoadPubsReport,
}));
vi.mock("@/lib/edit/cancer-center-grants-report", async (orig) => ({
  ...(await orig<typeof import("@/lib/edit/cancer-center-grants-report")>()),
  loadCenterActiveGrants: vi.fn().mockResolvedValue([]),
}));
vi.mock("@/lib/center-collaboration/clinical-trials-report", () => ({
  loadClinicalTrialsReport: vi.fn().mockResolvedValue([]),
}));
vi.mock("@/lib/center-collaboration/collab-report-rows", () => ({
  loadCollabReportRows: vi.fn().mockResolvedValue({ rows: [], lastRefreshedAt: null }),
}));
vi.mock("@/lib/edit/nih-funded-publications-report", () => ({
  loadNihFundedPublicationsReport: vi.fn().mockResolvedValue({ totalPublications: 0, rows: [] }),
}));
// Report 7's rail lists the mentor's-unit options (`loadDataQualityFacets`).
vi.mock("@/lib/api/data-quality", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/data-quality")>();
  return {
    ...actual,
    loadDataQualityFacets: vi.fn().mockResolvedValue({ roleCategories: [], departments: [], centers: [], institutions: [] }),
  };
});
vi.mock("@/lib/edit/mentored-publications-report", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/edit/mentored-publications-report")>();
  return {
    ...actual,
    loadMentoredGradYears: h.mockLoadGradYears,
    loadMentoredPublicationsReport: h.mockLoadMentoredReport,
  };
});
// Report 24's body hands back a `related` link (to report 25); its gate opens.
vi.mock("@/lib/edit/policy-citations-report", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/edit/policy-citations-report")>()),
  canViewPolicyCitationsReport: h.mockCanView24,
  policyCitationLanding: h.mockLanding24,
}));
vi.mock("@/components/edit/reports/policy-citations-body", () => ({
  renderPolicyCitationsReport: async () => ({
    related: <a href="/edit/reports/sister?unit=dept%3AN1">Sister report</a>,
    main: <div data-testid="body-24" />,
  }),
}));
// Report 27's body hands back a download, its own About content and a refresh
// date, and no subtitle; its gate opens.
vi.mock("@/lib/edit/downstream-reach-report", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/edit/downstream-reach-report")>()),
  canViewDownstreamReachReport: async () => true,
}));
vi.mock("@/components/edit/reports/downstream-reach-body", () => ({
  renderDownstreamReachReport: async () => ({
    aside: <a href="/export" data-testid="download-27">Download .xlsx</a>,
    asOf: "Nov 30, 2026",
    about: <div data-testid="downstream-reach-how-counted">How these numbers are counted</div>,
    main: <div data-testid="body-27" />,
  }),
}));
vi.mock("@/lib/edit/honor-queue", () => ({
  isHonorsQueueTabVisible: () => false,
  countPendingHonors: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/edit/slug-request", () => ({
  isSlugRequestEnabled: () => false,
  countPendingSlugRequests: vi.fn().mockResolvedValue(null),
}));
// Chrome and report bodies, reduced to what the routing contract needs.
vi.mock("@/components/edit/console-shell", () => ({
  ConsoleShell: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="page-under-test">{children}</div>
  ),
}));
vi.mock("@/components/edit/forbidden-edit-page", () => ({
  ForbiddenEditPage: () => <div data-testid="forbidden" />,
}));
vi.mock("@/components/edit/report-header", () => ({
  ReportHeader: ({ n, children }: { n: string; children?: React.ReactNode }) => (
    <>
      <h1 data-testid="report-header" data-n={n}>
        Report {n}
      </h1>
      {children}
    </>
  ),
}));
vi.mock("@/components/edit/report-access-popover", () => ({
  ReportAccessPopover: ({ mode }: { mode: string }) => (
    <span data-testid="popover" data-mode={mode} />
  ),
}));
vi.mock("@/components/edit/cancer-center-collab-report-card", () => ({
  CancerCenterCollabReportCard: () => null,
}));
vi.mock("@/lib/edit/nci-2a-report.server", () => ({
  loadNci2aReport: vi.fn().mockResolvedValue({ cycle: null, programs: [], awards: [] }),
}));
vi.mock("@/components/edit/publications-report-table", () => ({
  PublicationsReportTable: () => null,
}));
vi.mock("@/components/edit/mentored-publications-table", () => ({
  MentoredPublicationsTable: () => null,
}));
vi.mock("@/components/edit/auto-submit-form", () => ({ AutoSubmitForm: () => null }));
vi.mock("@/components/ui/hover-tooltip", () => ({
  HoverTooltip: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/components/funding/expanded-grant", () => ({ LowerConfidenceBadge: () => null }));

import EditReportPage, { generateMetadata } from "@/app/edit/reports/[report]/page";
import { ReportHeader } from "@/components/edit/report-header";
import { REPORT_META_DEFAULTS } from "@/lib/edit/report-meta";
import { resolveSuspense } from "@/tests/util/resolve-suspense";

const OWNER = { cwid: "owner01", isSuperuser: false, isCommsSteward: false };
const SUPERUSER = { cwid: "adm0001", isSuperuser: true, isCommsSteward: false };

const EMPTY_PUBS = {
  totalPublications: 0,
  matchedPublications: 0,
  matchRatePct: 0,
  highImpactCount: 0,
  highImpactRatePct: 0,
  rows: [],
};

/** The page at `segment` with `query`. */
const page = (segment: string, query: Record<string, string | string[]> = {}) =>
  EditReportPage({
    params: Promise.resolve({ report: segment }),
    searchParams: Promise.resolve(query),
  }).then((t) => resolveSuspense(t));

/** Render the awaited tree and return the "← All reports" link's href. */
function renderBackHref(tree: unknown): string | null {
  render(tree as React.ReactElement);
  return screen.getByText("← All reports").getAttribute("href");
}

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  h.mockGetEditSession.mockResolvedValue(OWNER);
  h.mockCanView24.mockResolvedValue(true);
  h.mockLanding24.mockResolvedValue(null);
  h.mockPartnerSession.mockResolvedValue(null);
  h.mockReportMetaFindMany.mockResolvedValue([]);
  h.mockResolveNumbered.mockResolvedValue({ code: "meyer", kind: "center" });
  h.mockLoadReportsContext.mockResolvedValue({ unit: { name: "Meyer Cancer Center" } });
  h.mockGetReportScopes.mockResolvedValue(new Set(["*"]));
  h.mockListReportAccess.mockResolvedValue([]);
  h.mockLoadPubsReport.mockResolvedValue(EMPTY_PUBS);
  h.mockLoadGradYears.mockResolvedValue([2026, 2025]);
  h.mockLoadMentoredReport.mockResolvedValue({
    summary: [],
    detail: [],
    publications: [],
    generatedAt: new Date("2026-09-20T00:00:00Z"),
    // The loader always echoes its filters; report 7's body reads the set from them.
    filters: { scopes: ["md"], types: ["aoc"], gradYears: null, tail: 1, pubs: "mentored" },
    allPubsLoaded: null,
    droppedUnresolved: 0,
    droppedNoCwid: 0,
    droppedNoCwidMentees: [],
  });
});

describe("/edit/reports/[report] — session", () => {
  it("no session → SSO login with the segment as the return path, before any read", async () => {
    h.mockGetEditSession.mockResolvedValue(null);
    await expect(page("mentors-and-mentees")).rejects.toThrow(
      "__REDIRECT__:/api/auth/saml/login?return=/edit/reports/mentors-and-mentees",
    );
    await expect(page("7")).rejects.toThrow(
      "__REDIRECT__:/api/auth/saml/login?return=/edit/reports/7",
    );
    expect(h.mockReportMetaFindMany).not.toHaveBeenCalled();
    expect(h.mockResolveNumbered).not.toHaveBeenCalled();
    expect(h.mockGetReportScopes).not.toHaveBeenCalled();
  });

  it("no session → the query string rides along, so a link into a report does not come back bare", async () => {
    h.mockGetEditSession.mockResolvedValue(null);
    await expect(page("policy-citations", { person: "abc1234", unit: ["dept:N1", "dept:N2"] })).rejects.toThrow(
      `__REDIRECT__:/api/auth/saml/login?return=/edit/reports/policy-citations${encodeURIComponent("?person=abc1234&unit=dept%3AN1&unit=dept%3AN2")}`,
    );
    expect(h.mockReportMetaFindMany).not.toHaveBeenCalled();
  });
});

describe("/edit/reports/[report] — a bare first visit lands on the viewer's units (reports 24 to 27)", () => {
  const SLUG = REPORT_META_DEFAULTS["24"].slug;
  const LANDED = "unit=dept%3AN1&unit=inst%3AQ1&basis=cy";

  it("the bare URL redirects to the report's landing, asked with the viewer's session", async () => {
    h.mockLanding24.mockResolvedValue(LANDED);
    await expect(page(SLUG)).rejects.toThrow(`__REDIRECT__:/edit/reports/${SLUG}?${LANDED}`);
    expect(h.mockLanding24).toHaveBeenCalledWith(OWNER);
    // The number form reaches it through the slug: bare stays bare.
    await expect(page("24")).rejects.toThrow(`__REDIRECT__:/edit/reports/${SLUG}`);
  });

  it("any query string is taken as it is: the landing is never asked, and the report renders", async () => {
    h.mockLanding24.mockResolvedValue(LANDED);
    const queries: Record<string, string | string[]>[] = [
      { view: "publications" },
      { person: "abc1234", basis: "cy" },
      { unit: ["dept:N1", "inst:Q1"], basis: "cy" },
    ];
    for (const q of queries) {
      render((await page(SLUG, q)) as React.ReactElement);
      expect(screen.getByTestId("body-24")).toBeTruthy();
      cleanup();
    }
    expect(h.mockLanding24).not.toHaveBeenCalled();
    expect(h.mockRedirect).not.toHaveBeenCalled();
  });

  it("a viewer with no units of their own (the landing answers null) gets the bare URL rendered", async () => {
    render((await page(SLUG)) as React.ReactElement);
    expect(screen.getByTestId("body-24")).toBeTruthy();
    expect(h.mockLanding24).toHaveBeenCalledTimes(1);
    expect(h.mockRedirect).not.toHaveBeenCalled();
  });

  it("the gate comes first: someone who cannot open the report gets a 404 and no landing", async () => {
    h.mockCanView24.mockResolvedValue(false);
    h.mockLanding24.mockResolvedValue(LANDED);
    await expect(page(SLUG)).rejects.toThrow("__NOT_FOUND__");
    expect(h.mockLanding24).not.toHaveBeenCalled();
    expect(h.mockRedirect).not.toHaveBeenCalled();
  });
});

describe("/edit/reports/[report] — number → slug", () => {
  it("a number 307s to the CURRENT slug with the query string carried, via redirect (never permanentRedirect), and no gate or loader runs", async () => {
    await expect(page("7", { years: "2025" })).rejects.toThrow(
      "__REDIRECT__:/edit/reports/mentors-and-mentees?years=2025",
    );
    expect(h.mockRedirect).toHaveBeenCalledWith("/edit/reports/mentors-and-mentees?years=2025");
    expect(h.mockPermanentRedirect).not.toHaveBeenCalled();
    expect(h.mockGetReportScopes).not.toHaveBeenCalled();
    expect(h.mockResolveNumbered).not.toHaveBeenCalled();
    expect(h.mockLoadMentoredReport).not.toHaveBeenCalled();
    expect(h.mockLoadPubsReport).not.toHaveBeenCalled();

    // A unit report: `center` + `kind` ride along; no query → no `?`.
    await expect(page("3", { center: "14", kind: "core" })).rejects.toThrow(
      "__REDIRECT__:/edit/reports/publications?center=14&kind=core",
    );
    await expect(page("4")).rejects.toThrow("__REDIRECT__:/edit/reports/grants");
    expect(h.mockResolveNumbered).not.toHaveBeenCalled();
  });

  it("a renamed slug: the number follows the report_meta row, not the default", async () => {
    h.mockReportMetaFindMany.mockResolvedValue([
      { reportKey: "3", slug: "papers", name: "Papers", summary: "s", descriptionHtml: null },
    ]);
    await expect(page("3")).rejects.toThrow("__REDIRECT__:/edit/reports/papers");
  });
});

describe("/edit/reports/[report] — slug resolution", () => {
  it("a report_meta row renaming report 3 to 'papers': 'papers' resolves to report 3; the old default 'publications' → 404", async () => {
    h.mockReportMetaFindMany.mockResolvedValue([
      { reportKey: "3", slug: "papers", name: "Papers", summary: "s", descriptionHtml: null },
    ]);
    const result = await page("papers", { center: "meyer" });
    render(result as React.ReactElement);
    expect(screen.getByTestId("report-header").getAttribute("data-n")).toBe("3");
    expect(h.mockLoadPubsReport).toHaveBeenCalledWith("center", "meyer", { stage: false });

    cleanup();
    await expect(page("publications", { center: "meyer" })).rejects.toThrow("__NOT_FOUND__");
    expect(h.mockNotFound).toHaveBeenCalledTimes(1);
    // The 404 fires before any gate.
    expect(h.mockResolveNumbered).toHaveBeenCalledTimes(1);
  });

  it("an unknown slug → 404, before any gate", async () => {
    await expect(page("no-such-report")).rejects.toThrow("__NOT_FOUND__");
    expect(h.mockResolveNumbered).not.toHaveBeenCalled();
    expect(h.mockGetReportScopes).not.toHaveBeenCalled();
  });

  it("every default slug resolves to its report", async () => {
    const expected: Array<[slug: string, n: string]> = [
      ["optimize-membership", "1"],
      ["nci-table-2a", "2"],
      ["publications", "3"],
      ["grants", "4"],
      ["clinical-trials", "5"],
      ["nih-funded-pubs", "6"],
      ["mentors-and-mentees", "7"],
    ];
    for (const [slug, n] of expected) {
      cleanup();
      render((await page(slug)) as React.ReactElement);
      expect(screen.getByTestId("report-header").getAttribute("data-n")).toBe(n);
    }
  });
});

describe("/edit/reports/[report] — the unit gate's kinds", () => {
  it("report 4 (center-only): ?kind=core is ignored — allowedKinds ['center'], requestedKind undefined", async () => {
    await page("grants", { center: "X", kind: "core" });
    expect(h.mockResolveNumbered).toHaveBeenCalledWith(OWNER, expect.anything(), "X", {
      allowedKinds: ["center"],
      requestedKind: undefined,
      allowProgramless: true,
    });
    expect(h.mockLoadReportsContext).toHaveBeenCalledWith(
      "meyer",
      OWNER,
      expect.anything(),
      "center",
    );
  });

  it("report 3 (all four kinds): ?kind=core is honoured — allowedKinds from REPORT_NUMBERS_BY_KIND, requestedKind 'core'", async () => {
    h.mockResolveNumbered.mockResolvedValue({ code: "14", kind: "core" });
    h.mockLoadReportsContext.mockResolvedValue({ unit: { name: "Biomedical Imaging" } });
    await page("publications", { center: "14", kind: "core" });
    expect(h.mockResolveNumbered).toHaveBeenCalledWith(OWNER, expect.anything(), "14", {
      allowedKinds: ["center", "department", "division", "core"],
      requestedKind: "core",
      allowProgramless: true,
    });
    expect(h.mockLoadReportsContext).toHaveBeenCalledWith("14", OWNER, expect.anything(), "core");
    expect(h.mockLoadPubsReport).toHaveBeenCalledWith("core", "14", { stage: false });
  });

  it("a taxonomy report (2, NCI Table 2a) keeps the CenterProgram gate: allowProgramless false", async () => {
    await page("nci-table-2a", { center: "X" });
    expect(h.mockResolveNumbered).toHaveBeenCalledWith(
      OWNER,
      expect.anything(),
      "X",
      expect.objectContaining({ allowProgramless: false }),
    );
  });

  it("a denied actor gets the 403 page with the unit popover never rendered, and no loader runs", async () => {
    h.mockLoadReportsContext.mockResolvedValue(null);
    render((await page("publications", { center: "meyer" })) as React.ReactElement);
    expect(screen.getByTestId("forbidden")).toBeTruthy();
    expect(screen.queryByTestId("report-header")).toBeNull();
    expect(h.mockLoadPubsReport).not.toHaveBeenCalled();
  });
});

describe("/edit/reports/[report] — the person gate", () => {
  it("an empty scope set → 404 before any data read; a holder gets the person popover and the report", async () => {
    h.mockGetReportScopes.mockResolvedValue(new Set());
    await expect(page("mentors-and-mentees")).rejects.toThrow("__NOT_FOUND__");
    expect(h.mockListReportAccess).not.toHaveBeenCalled();
    expect(h.mockLoadMentoredReport).not.toHaveBeenCalled();

    h.mockGetReportScopes.mockResolvedValue(new Set(["md"]));
    render((await page("mentors-and-mentees")) as React.ReactElement);
    expect(h.mockGetReportScopes).toHaveBeenLastCalledWith(OWNER, "mentored-publications");
    expect(h.mockListReportAccess).toHaveBeenCalledWith("mentored-publications");
    expect(h.mockLoadMentoredReport).toHaveBeenCalledTimes(1);
    expect(h.mockResolveNumbered).not.toHaveBeenCalled();
  });
});

describe("/edit/reports/[report] — the back link", () => {
  it("a division report: center AND kind; a center report: center only; report 7: bare", async () => {
    h.mockResolveNumbered.mockResolvedValue({ code: "n001", kind: "division" });
    h.mockLoadReportsContext.mockResolvedValue({ unit: { name: "Cardiology" } });
    expect(renderBackHref(await page("publications", { center: "n001", kind: "division" }))).toBe(
      "/edit/reports?center=n001&kind=division",
    );

    cleanup();
    h.mockResolveNumbered.mockResolvedValue({ code: "meyer", kind: "center" });
    expect(renderBackHref(await page("grants", { center: "meyer" }))).toBe(
      "/edit/reports?center=meyer",
    );

    cleanup();
    h.mockGetEditSession.mockResolvedValue(SUPERUSER);
    expect(renderBackHref(await page("mentors-and-mentees"))).toBe("/edit/reports");
  });

  it("a body's related link sits on the back link's row, after it; a body without one adds nothing", async () => {
    const tree = await page(REPORT_META_DEFAULTS["24"].slug, { unit: "dept:N1" });
    expect(renderBackHref(tree)).toBe("/edit/reports");
    const back = screen.getByText("← All reports");
    const related = screen.getByRole("link", { name: "Sister report" });
    expect(related.getAttribute("href")).toBe("/edit/reports/sister?unit=dept%3AN1");
    expect(related.parentElement).toBe(back.parentElement);
    expect(back.compareDocumentPosition(related) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Above the header, not in the body.
    expect(related.compareDocumentPosition(screen.getByTestId("report-header")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    cleanup();
    h.mockGetEditSession.mockResolvedValue(SUPERUSER);
    render((await page("mentors-and-mentees")) as React.ReactElement);
    expect(screen.getByText("← All reports").parentElement!.textContent).toBe("← All reports");
  });
});

describe("/edit/reports/[report] — the header's slots", () => {
  /** The props the page hands the (mocked) `ReportHeader`, each slot already
   *  resolved (`resolveSuspense` walks element props). */
  function headerProps(tree: unknown): Record<string, unknown> {
    const walk = (node: unknown): Record<string, unknown> | null => {
      if (Array.isArray(node)) return node.map(walk).find(Boolean) ?? null;
      if (typeof node !== "object" || node === null || !("props" in node)) return null;
      const el = node as { type: unknown; props: Record<string, unknown> };
      if (el.type === ReportHeader) return el.props;
      return walk(el.props.children);
    };
    return walk(tree)!;
  }
  /** One slot, rendered on its own; its text. */
  function slotText(slot: unknown): string {
    cleanup();
    return render(<>{slot as React.ReactNode}</>).container.textContent ?? "";
  }

  it("one layout for every report: the page hands the header no variant flag and no menu", async () => {
    for (const key of ["24", "27"] as const) {
      const props = headerProps(await page(REPORT_META_DEFAULTS[key].slug, { unit: "dept:N1" }));
      expect(props.n).toBe(key);
      expect("compact" in props).toBe(false);
      expect("menu" in props).toBe(false);
      expect(props.underCoreHeader).toBe(false);
    }
  });

  it("the body's download, About content and refresh date reach the header; the date prints as 'Data as of'", async () => {
    const p27 = headerProps(await page(REPORT_META_DEFAULTS["27"].slug, { unit: "dept:N1" }));
    render(<>{p27.aside as React.ReactNode}</>);
    expect(screen.getByTestId("download-27").getAttribute("href")).toBe("/export");
    cleanup();
    render(<>{p27.about as React.ReactNode}</>);
    expect(screen.getByTestId("downstream-reach-how-counted")).toBeTruthy();
    cleanup();
    render(<>{p27.asOf as React.ReactNode}</>);
    expect(screen.getByTestId("report-header-as-of").textContent).toBe("Data as of Nov 30, 2026");
  });

  it("a body without a slot leaves it empty: no download, no About content, no 'Data as of'", async () => {
    const p24 = headerProps(await page(REPORT_META_DEFAULTS["24"].slug, { unit: "dept:N1" }));
    expect(slotText(p24.aside)).toBe("");
    expect(slotText(p24.about)).toBe("");
    expect(slotText(p24.asOf)).toBe("");
    expect(slotText(p24.below)).toBe("");
  });

  it("the definition is the body's subtitle; with none it falls back to the report_meta summary", async () => {
    // Neither mocked body returns a subtitle.
    for (const key of ["24", "27"] as const) {
      const props = headerProps(await page(REPORT_META_DEFAULTS[key].slug, { unit: "dept:N1" }));
      expect(slotText(props.children)).toBe(REPORT_META_DEFAULTS[key].summary);
    }
    // Report 7's real body returns its own sentence.
    h.mockGetEditSession.mockResolvedValue(SUPERUSER);
    const p7 = headerProps(await page("mentors-and-mentees"));
    const own = slotText(p7.children);
    expect(own).toContain("Publications each learner co-authored with one of their mentors");
    expect(own).not.toBe(REPORT_META_DEFAULTS["7"].summary);
  });

  it("no drill-down heading → the eyebrow is 'Report N' and the title the report's name", async () => {
    const p24 = headerProps(await page(REPORT_META_DEFAULTS["24"].slug, { unit: "dept:N1" }));
    expect(slotText(p24.eyebrow)).toBe("Report 24");
    expect(slotText(p24.title)).toBe(REPORT_META_DEFAULTS["24"].name);
  });
});

describe("/edit/reports/[report] — generateMetadata", () => {
  it("resolves a slug or a number to the report's title; anything else gets the console's generic noindex title", async () => {
    h.mockReportMetaFindMany.mockResolvedValue([
      { reportKey: "3", slug: "papers", name: "Papers", summary: "s", descriptionHtml: null },
    ]);
    const meta = (segment: string) =>
      generateMetadata({ params: Promise.resolve({ report: segment }) });
    expect(await meta("papers")).toEqual({
      title: "Papers — Scholars Console",
      robots: { index: false, follow: false },
    });
    expect(await meta("3")).toEqual({
      title: "Papers — Scholars Console",
      robots: { index: false, follow: false },
    });
    expect(await meta("mentors-and-mentees")).toEqual({
      title: "Mentors and mentees — Scholars Console",
      robots: { index: false, follow: false },
    });
    expect(await meta("publications")).toEqual({
      title: "Reports — Scholars Console",
      robots: { index: false, follow: false },
    });
  });
});

describe("/edit/reports/[report] — Cornell Ithaca partner session", () => {
  const PARTNER = { cwid: "zq99@cornell.edu", isSuperuser: false, isCommsSteward: false };
  beforeEach(() => {
    h.mockGetEditSession.mockResolvedValue(null);
    h.mockPartnerSession.mockResolvedValue(PARTNER);
  });

  it("404s every report outside PARTNER_REPORT_KEYS before its gate runs (7 is learner data)", async () => {
    for (const slug of ["mentors-and-mentees", "grant-attribution", "optimize-membership"]) {
      await expect(page(slug)).rejects.toThrow("__NOT_FOUND__");
    }
    expect(h.mockGetReportScopes).not.toHaveBeenCalled();
    expect(h.mockResolveNumbered).not.toHaveBeenCalled();
  });

  it("runs report 9 on the partner session, without the console shell or the grantee list", async () => {
    // The body (unresolved here) needs a DB; the page tree is the contract.
    const tree = (await EditReportPage({
      params: Promise.resolve({ report: "high-impact-publications" }),
      searchParams: Promise.resolve({}),
    })) as React.ReactElement<{ children: React.ReactElement<{ children: React.ReactElement[] }> }>;
    expect(h.mockGetReportScopes).toHaveBeenCalledWith(PARTNER, "high-impact-publications");
    expect(h.mockListReportAccess).not.toHaveBeenCalled();
    expect(tree.type).toBe("main"); // not ConsoleShell
    // The back link's row: the link, then the body's related link (none here).
    const row = tree.props.children.props.children[0] as React.ReactElement<{ children: React.ReactElement[] }>;
    const back = row.props.children[0] as React.ReactElement<{ href: string }>;
    expect(back.props.href).toBe("/edit/cornell");
  });

  it("a WCM session never takes the partner path", async () => {
    h.mockGetEditSession.mockResolvedValue(OWNER);
    await EditReportPage({
      params: Promise.resolve({ report: "high-impact-publications" }),
      searchParams: Promise.resolve({}),
    });
    expect(h.mockPartnerSession).not.toHaveBeenCalled();
  });
});

describe("/edit/reports/[report] — report 26 with one scholar", () => {
  it("hands ?cwid= to the scholar's own page with the report's filters, before the report's gate", async () => {
    const q = { cwid: "abc1234", unit: "dept:N1", from: "2021", to: "2024", area: "area_a", inst: "INST1", stage: "T2", view: "activities" };
    await expect(page("translational-portfolio", q)).rejects.toThrow(
      `__REDIRECT__:/edit/scholar/abc1234/translational-portfolio?from=2021&to=2024&area=area_a&r=${encodeURIComponent("unit=dept%3AN1&type=full_time_faculty&from=2021&to=2024&area=area_a&inst=INST1&stage=T2&view=activities")}`,
    );
    // The number form gets there too, through the slug.
    await expect(page("26", { cwid: "abc1234" })).rejects.toThrow("__REDIRECT__:/edit/reports/translational-portfolio?cwid=abc1234");
  });

  it("does not hand off without a (valid) cwid", async () => {
    // Report 26 is off here, so its own gate answers: 404, not a redirect.
    await expect(page("translational-portfolio", { unit: "dept:N1" })).rejects.toThrow("__NOT_FOUND__");
    await expect(page("translational-portfolio", { cwid: "not a cwid!" })).rejects.toThrow("__NOT_FOUND__");
    expect(h.mockRedirect).not.toHaveBeenCalled();
  });
});
