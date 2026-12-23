/**
 * Reports 14 (grant attribution) and 22 (cross-campus duplicates) against the
 * report header standard (2026-12-02): the refresh date is the body's `asOf`
 * (the header prints "Data as of ..."), never part of the subtitle; report
 * 14's department CSV is the header's download (`aside`), labelled
 * "Download .csv", and no longer sits in the "By department" card. Loaders
 * are mocked at the module boundary; every name and number is invented.
 */
import { cleanup, render, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  grantReport: vi.fn(),
  identityReport: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  notFound: () => {
    throw new Error("__NOT_FOUND__");
  },
}));
vi.mock("@/lib/db", () => ({ db: { read: {}, write: {} } }));
vi.mock("@/lib/auth/session-server", () => ({ getSession: async () => null }));
vi.mock("@/lib/auth/effective-identity", () => ({ impersonationActive: () => false }));
vi.mock("@/lib/edit/grant-attribution-queue", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/edit/grant-attribution-queue")>()),
  isGrantAttributionQueueEnabled: () => true,
  isGrantAttributionQueueReadOnly: () => true,
}));
vi.mock("@/lib/edit/grant-attribution-report", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/edit/grant-attribution-report")>()),
  loadGrantAttributionReport: h.grantReport,
}));
vi.mock("@/lib/edit/identity-links-report", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/edit/identity-links-report")>()),
  loadIdentityLinkReport: h.identityReport,
}));
vi.mock("@/components/edit/auto-submit-form", () => ({
  AutoSubmitForm: ({ children }: { children: React.ReactNode }) => <form>{children}</form>,
}));
vi.mock("@/components/edit/scholar-hover-card", () => ({
  ScholarHoverCard: ({ children }: { children: React.ReactNode }) => children,
}));

import { renderGrantAttributionReport } from "@/components/edit/reports/grant-attribution-body";
import { renderIdentityLinksReport } from "@/components/edit/reports/identity-links-body";

const SESSION = { cwid: "zzz9001", isSuperuser: true, isCommsSteward: false };
const RUN = { ranAt: "2026-11-30T15:00:00Z", scholars: 12, show: 30, hide: 4, queue: 2, recovered: 1, cues: {} };

type GrantProps = Parameters<typeof renderGrantAttributionReport>[0];
type IdentityProps = Parameters<typeof renderIdentityLinksReport>[0];
const grant = (searchParams: Record<string, string> = {}) =>
  renderGrantAttributionReport({
    session: SESSION,
    searchParams,
    basePath: "/edit/reports/grant-attribution",
  } as unknown as GrantProps);
const identity = (searchParams: Record<string, string> = {}) =>
  renderIdentityLinksReport({ searchParams, basePath: "/edit/reports/identity-links" } as unknown as IdentityProps);

beforeEach(() => {
  vi.clearAllMocks();
  h.grantReport.mockResolvedValue({
    runs: [RUN],
    curatorDecisions: 3,
    depts: [{ name: "Example Department", scholars: 5, awards: 20, show: 17, hide: 2, queue: 1 }],
    rows: [],
    matched: 0,
  });
  h.identityReport.mockResolvedValue({
    byBand: { known: 1, strong: 2, possible: 3 },
    total: 6,
    dismissed: 4,
    matched: 0,
    computedAt: new Date("2026-11-29T17:00:00Z"),
    rows: [],
  });
});
afterEach(cleanup);

describe("report 14: grant attribution", () => {
  it("the run date is asOf, a bare date; no subtitle, so the header shows the report's summary", async () => {
    const out = await grant();
    expect(out.asOf).toBe("Nov 30, 2026");
    expect(out.subtitle).toBeUndefined();
  });

  it("the department CSV is the header's download, labelled Download .csv with a note; the By department card has no button", async () => {
    const out = await grant();
    const aside = within(render(<div>{out.aside}</div>).container);
    const button = aside.getByTestId("grant-attribution-download");
    expect(button.tagName).toBe("BUTTON");
    expect(button.textContent).toBe("Download .csv");
    expect(aside.getByTestId("grant-attribution-download-note").textContent).toBe(
      "The department table: counts only, no names.",
    );
    cleanup();
    const main = within(render(<div>{out.main}</div>).container);
    expect(main.getByRole("heading", { name: "By department" })).toBeTruthy();
    expect(main.getAllByText("Example Department").length).toBeGreaterThan(0);
    expect(main.queryByTestId("grant-attribution-download")).toBeNull();
    expect(main.queryByText(/Download/)).toBeNull();
  });

  it("no run yet → no download and no date", async () => {
    h.grantReport.mockResolvedValue({ runs: [], curatorDecisions: 0, depts: [], rows: [], matched: 0 });
    const out = await grant();
    expect(out.aside).toBeUndefined();
    expect(out.asOf).toBeUndefined();
  });
});

describe("report 22: cross-campus duplicates", () => {
  it("the subtitle is one static sentence with no date; the last refresh is asOf", async () => {
    const out = await identity();
    const subtitle = render(<p>{out.subtitle}</p>).container.textContent;
    expect(subtitle).toBe("WCM scholars who probably also hold a Cornell Ithaca NetID, refreshed weekly.");
    expect(out.asOf).toBe("Nov 29, 2026");
    // The same sentence whatever the filters.
    cleanup();
    const filtered = await identity({ band: "strong", q: "zz" });
    expect(render(<p>{filtered.subtitle}</p>).container.textContent).toBe(subtitle);
  });

  it("never refreshed → no asOf", async () => {
    h.identityReport.mockResolvedValue({
      byBand: { known: 0, strong: 0, possible: 0 },
      total: 0,
      dismissed: 0,
      matched: 0,
      computedAt: null,
      rows: [],
    });
    expect((await identity()).asOf).toBeUndefined();
  });

  it("no filter → no chips; each filter is a removable chip that clears only itself", async () => {
    expect(render(<div>{(await identity()).main}</div>).queryByTestId("identity-link-chips")).toBeNull();
    cleanup();
    const ul = render(<div>{(await identity({ band: "strong", q: "zz" })).main}</div>).getByTestId("identity-link-chips");
    const items = [...ul.querySelectorAll("li")].map((li) => [li.textContent, li.querySelector("a")?.getAttribute("href")]);
    expect(items).toEqual([
      ["Search:zz", "/edit/reports/identity-links?band=strong"],
      ["Evidence:Strong: shared ORCID or email", "/edit/reports/identity-links?q=zz"],
    ]);
  });

  const PAIR = {
    cwid: "zzz9002",
    wcmName: "Pat Example",
    wcmDepartment: null,
    leftWcm: false,
    netid: "pe99",
    cornellName: "Pat Example",
    cornellDepartment: null,
    cornellTitle: null,
    band: "possible",
    signals: { name: true },
    dismissal: null,
  };
  const withRows = (rows: unknown[]) =>
    h.identityReport.mockResolvedValue({
      byBand: { known: 1, strong: 2, possible: 3 },
      total: 6,
      dismissed: 4,
      matched: rows.length,
      computedAt: new Date("2026-11-29T17:00:00Z"),
      rows,
    });

  it("the marked count sits on the filter that opens them, and that view has its own chip", async () => {
    // In the rail, which the layout renders beside the card.
    const view = render(<div>{(await identity()).main}</div>);
    expect((view.getByRole("radio", { name: "Not the same person (4)" }) as HTMLInputElement).value).toBe("dismissed");
    cleanup();
    const chips = render(<div>{(await identity({ show: "dismissed" })).main}</div>).getByTestId("identity-link-chips");
    expect(chips.textContent).toBe("Show:Not the same person");
  });

  it("an open pair can be marked; a known one cannot; a marked one says who, when and why, with Undo", async () => {
    withRows([PAIR, { ...PAIR, cwid: "zzz9003", band: "known", signals: { ed: true } }]);
    let view = render(<div>{(await identity()).main}</div>);
    expect(view.getAllByRole("button", { name: /^Not the same person/ })).toHaveLength(1);
    cleanup();
    const dismissal = { by: "zzz9001", byName: "Sam Curator", at: new Date("2026-12-23T17:00:00Z"), note: "Different middle names" };
    withRows([{ ...PAIR, dismissal }]);
    view = render(<div>{(await identity({ show: "dismissed" })).main}</div>);
    expect(view.getByTestId("identity-link-dismissal").textContent).toBe(
      "Not the same person · Sam Curator zzz9001, Dec 23, 2026Different middle names",
    );
    expect(view.getByRole("button", { name: "Undo: Pat Example and pe99" })).toBeTruthy();
  });
});
