/**
 * `components/edit/report-header.tsx`: the shared header of every
 * `/edit/reports/[report]` page, ONE layout (report header standard,
 * 2026-12-02). An async Server Component: each test awaits the element and
 * renders it. Protects: the "Report N" eyebrow (or the body's own) above the
 * h1 (the `report_meta` name, or the body's title); the access badge
 * (`ReportAccessPopover`, mocked to a marker) and "Edit details"
 * (`ReportDetailsSheet`, mocked) beside the h1, for a superuser with the meta
 * and the request record, for a comms steward who manages a row-granted
 * report's grants (no request record), and for no one else; under a core's
 * header no h1, the name an sr-only h2; the definition line (`children`, else
 * the `report_meta` summary); the body's download (`aside`) at the right of
 * the title row; `below`; "About this report", a button that opens a drawer
 * (nothing of it in the DOM until then) holding the summary, the stored
 * description re-sanitized on read, and the body's `about`; and `asOf` beside
 * that button. Fixture meta is invented.
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  mockReportMetaFor: vi.fn(),
  mockLoadRequest: vi.fn(),
  mockSheet: vi.fn((props: { n: string; canEditMeta: boolean }) => (
    <span data-testid="details-sheet" data-n={props.n} data-edit-meta={String(props.canEditMeta)} />
  )),
  mockBadge: vi.fn((props: { mode: string }) => <span data-testid="badge" data-mode={props.mode} />),
}));

vi.mock("@/lib/edit/report-meta", () => ({
  reportMetaFor: h.mockReportMetaFor,
  loadReportRequestRecord: h.mockLoadRequest,
}));
vi.mock("@/components/edit/report-details-sheet", () => ({ ReportDetailsSheet: h.mockSheet }));
vi.mock("@/components/edit/report-access-popover", () => ({ ReportAccessPopover: h.mockBadge }));

import { ReportHeader } from "@/components/edit/report-header";

const SUPERUSER = { isSuperuser: true };
const PLAIN = { isSuperuser: false };

const META = {
  key: "3" as const,
  slug: "publications",
  name: "Publications",
  summary: "This unit's publications.",
  descriptionHtml: "<p>Joined to <strong>JIF</strong>.</p><ul><li>one</li></ul>",
};

const REQUEST = { requestedBy: "Radiology", requestedOn: "2026-09-01", requestMemo: "Quarterly", updatedAt: null };

const PERSON_ACCESS = {
  mode: "person" as const,
  reportKey: "high-impact-publications",
  initialRows: [],
  scopeOptions: [["*", "All"] as const],
  canManage: true,
};

async function renderHeader(props: Parameters<typeof ReportHeader>[0]) {
  const el = await ReportHeader(props);
  const { container } = render(el);
  return within(container);
}

beforeEach(() => {
  vi.clearAllMocks();
  h.mockReportMetaFor.mockResolvedValue(META);
  h.mockLoadRequest.mockResolvedValue(REQUEST);
});
afterEach(cleanup);

describe("ReportHeader", () => {
  it("the eyebrow is 'Report N' and the h1 the plain name from report_meta, eyebrow first", async () => {
    const q = await renderHeader({ n: "3", session: PLAIN });
    expect(h.mockReportMetaFor).toHaveBeenCalledWith("3");
    const root = q.getByTestId("report-header");
    const h1 = q.getByRole("heading", { level: 1 });
    expect(h1.textContent).toBe("Publications");
    const eyebrow = q.getByText("Report 3");
    expect(root.contains(eyebrow)).toBe(true);
    expect(eyebrow.compareDocumentPosition(h1) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("a body's eyebrow and title replace the defaults", async () => {
    const q = await renderHeader({
      n: "26",
      session: PLAIN,
      eyebrow: "Publications · Report 26",
      title: "An invented unit",
    });
    expect(q.getByRole("heading", { level: 1 }).textContent).toBe("An invented unit");
    expect(q.getByText("Publications · Report 26")).toBeTruthy();
    expect(q.queryByText("Report 26")).toBeNull();
  });

  it("under the core header → no h1; the name is an sr-only h2, the eyebrow, badge and definition stay", async () => {
    const q = await renderHeader({
      n: "11",
      session: PLAIN,
      access: { mode: "unit" },
      underCoreHeader: true,
      title: "Never shown",
      children: <p data-testid="subtitle">Subtitle</p>,
    });
    expect(q.queryByRole("heading", { level: 1 })).toBeNull();
    const h2 = q.getByRole("heading", { level: 2 });
    expect(h2.textContent).toBe("Publications");
    expect(h2.className).toContain("sr-only");
    expect(q.getAllByText("Report 11")).toHaveLength(1);
    expect(q.getByTestId("badge")).toBeTruthy();
    expect(q.getByTestId("subtitle")).toBeTruthy();
  });

  it("access props → the badge beside the h1, before the definition", async () => {
    const q = await renderHeader({
      n: "3",
      session: PLAIN,
      access: { mode: "unit" },
      children: <p data-testid="subtitle">Subtitle</p>,
    });
    const h1 = q.getByRole("heading", { level: 1 });
    const wrap = q.getByTestId("report-header-access");
    const badge = q.getByTestId("badge");
    expect(wrap.contains(badge)).toBe(true);
    expect(badge.getAttribute("data-mode")).toBe("unit");
    expect(wrap.parentElement).toBe(h1.parentElement);
    expect(
      wrap.compareDocumentPosition(q.getByTestId("subtitle")) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("no access → no badge, no Edit details", async () => {
    const q = await renderHeader({ n: "3", session: SUPERUSER });
    expect(q.queryByTestId("report-header-access")).toBeNull();
    expect(q.queryByTestId("details-sheet")).toBeNull();
  });

  it("superuser → Edit details with the meta and the request record", async () => {
    const q = await renderHeader({ n: "3", session: SUPERUSER, access: { mode: "unit" } });
    expect(q.getByTestId("details-sheet").getAttribute("data-edit-meta")).toBe("true");
    expect(h.mockLoadRequest).toHaveBeenCalledWith("3");
    expect(h.mockSheet).toHaveBeenCalledWith(
      expect.objectContaining({
        n: "3",
        canEditMeta: true,
        request: REQUEST,
        access: { mode: "unit" },
        meta: {
          slug: META.slug,
          name: META.name,
          summary: META.summary,
          descriptionHtml: META.descriptionHtml,
        },
      }),
      undefined,
    );
  });

  it("Edit details sits beside the access badge and the h1, not in the right-hand column with the body's download", async () => {
    const q = await renderHeader({
      n: "3",
      session: SUPERUSER,
      access: { mode: "unit" },
      aside: <a data-testid="export">Download .xlsx</a>,
    });
    const sheet = q.getByTestId("details-sheet");
    const wrap = q.getByTestId("report-header-access");
    expect(sheet.parentElement).toBe(q.getByRole("heading", { level: 1 }).parentElement);
    expect(wrap.nextElementSibling).toBe(sheet);
    expect(q.getByTestId("report-header-aside").contains(sheet)).toBe(false);

    // Under a core's header the badge rides the eyebrow, and the link with it.
    const core = await renderHeader({ n: "11", session: SUPERUSER, access: { mode: "unit" }, underCoreHeader: true });
    expect(core.getByTestId("report-header-access").nextElementSibling).toBe(core.getByTestId("details-sheet"));
  });

  it("a comms steward managing a row-granted report → the sheet for access only; the request record is never read", async () => {
    const q = await renderHeader({ n: "9", session: PLAIN, access: PERSON_ACCESS });
    expect(q.getByTestId("details-sheet").getAttribute("data-edit-meta")).toBe("false");
    expect(h.mockLoadRequest).not.toHaveBeenCalled();
    expect(h.mockSheet).toHaveBeenCalledWith(expect.objectContaining({ request: null }), undefined);
  });

  it("a viewer who can neither edit nor manage → no sheet, no request record read", async () => {
    const q = await renderHeader({ n: "9", session: PLAIN, access: { ...PERSON_ACCESS, canManage: false } });
    expect(q.queryByTestId("details-sheet")).toBeNull();
    const unit = await renderHeader({ n: "3", session: PLAIN, access: { mode: "unit" } });
    expect(unit.queryByTestId("details-sheet")).toBeNull();
    expect(h.mockLoadRequest).not.toHaveBeenCalled();
  });

  it("the definition is the body's sentence, after the h1; with none, the report_meta summary", async () => {
    const own = await renderHeader({
      n: "3",
      session: PLAIN,
      children: <p data-testid="subtitle">Every publication with a confirmed author.</p>,
    });
    const line = own.getByTestId("report-header-rendered");
    expect(line.textContent).toBe("Every publication with a confirmed author.");
    expect(
      own.getByRole("heading", { level: 1 }).compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    const fallback = await renderHeader({ n: "3", session: PLAIN });
    expect(fallback.getByTestId("report-header-rendered").textContent).toBe(META.summary);
  });

  it("aside → the body's download in its own right column beside title and definition; none → no wrapper", async () => {
    const q = await renderHeader({
      n: "3",
      session: PLAIN,
      aside: <a data-testid="export">Download .xlsx</a>,
      children: <p data-testid="subtitle">Subtitle</p>,
    });
    const aside = q.getByTestId("report-header-aside");
    const h1 = q.getByRole("heading", { level: 1 });
    expect(aside.contains(q.getByTestId("export"))).toBe(true);
    // A column of the header grid, beside the one holding the title and the definition,
    // so the download's note never pushes the definition down.
    const header = q.getByTestId("report-header");
    expect(aside.parentElement).toBe(header);
    expect(header.className).toContain("sm:grid-cols-[minmax(0,1fr)_auto]");
    const left = h1.closest("[data-testid=report-header] > div")!;
    expect(left.contains(q.getByTestId("subtitle"))).toBe(true);
    expect(left.contains(aside)).toBe(false);
    // The file is not part of a printed report.
    expect(aside.className).toContain("print:hidden");

    const none = await renderHeader({ n: "3", session: PLAIN });
    expect(none.queryByTestId("report-header-aside")).toBeNull();
  });

  it("below sits under the definition, before About this report", async () => {
    const q = await renderHeader({ n: "26", session: PLAIN, below: <p data-testid="below">Facts</p> });
    const below = q.getByTestId("below");
    expect(
      q.getByTestId("report-header-rendered").compareDocumentPosition(below) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      below.compareDocumentPosition(q.getByTestId("report-about-toggle")) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("About this report is a button under the definition; the drawer is not in the DOM until it is pressed", async () => {
    const q = await renderHeader({
      n: "3",
      session: PLAIN,
      about: <dl data-testid="own-about">Method</dl>,
      children: <p data-testid="subtitle">Subtitle</p>,
    });
    const toggle = q.getByTestId("report-about-toggle");
    expect(toggle.tagName).toBe("BUTTON");
    expect(toggle.textContent).toBe("About this report");
    expect(
      q.getByTestId("subtitle").compareDocumentPosition(toggle) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.queryByTestId("report-description")).toBeNull();
    expect(document.querySelector("details")).toBeNull();
    expect(document.querySelector("strong")).toBeNull();

    fireEvent.click(toggle);
    const drawer = within(screen.getByTestId("report-description"));
    // The report's name heads the drawer; then the summary, the stored description, the body's own.
    expect(drawer.getByRole("heading", { level: 2 }).textContent).toBe("Publications");
    expect(drawer.getByText("What it shows")).toBeTruthy();
    const summary = drawer.getByText(META.summary);
    const strong = screen.getByTestId("report-description").querySelector("strong")!;
    expect(strong.textContent).toBe("JIF");
    expect(screen.getByTestId("report-description").querySelector("ul > li")?.textContent).toBe("one");
    // The body's `about` renders twice: in the drawer and in the print-only copy.
    const own = screen.getAllByTestId("own-about").find((el) => screen.getByTestId("report-description").contains(el))!;
    expect(summary.compareDocumentPosition(strong) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(strong.compareDocumentPosition(own) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("description null → the drawer still opens, with the summary and the body's about", async () => {
    h.mockReportMetaFor.mockResolvedValue({ ...META, descriptionHtml: null });
    const q = await renderHeader({ n: "3", session: SUPERUSER, about: <dl data-testid="own-about">Method</dl> });
    fireEvent.click(q.getByTestId("report-about-toggle"));
    const drawer = screen.getByTestId("report-description");
    expect(within(drawer).getByText(META.summary)).toBeTruthy();
    expect(within(drawer).getByTestId("own-about")).toBeTruthy();
    expect(drawer.querySelector("strong")).toBeNull();
  });

  it("a closed drawer prints nothing, so the body's about has a print-only copy; none without an about", async () => {
    const q = await renderHeader({ n: "3", session: PLAIN, about: <dl data-testid="own-about">Method</dl> });
    const copy = q.getByTestId("own-about").parentElement!;
    expect(copy.className).toContain("hidden");
    expect(copy.className).toContain("print:block");
    expect(q.getByTestId("report-about-toggle").className).toContain("print:hidden");

    cleanup();
    const none = await renderHeader({ n: "3", session: PLAIN });
    expect(none.getByTestId("report-header").querySelector(".print\\:block")).toBeNull();
  });

  it("asOf sits beside About this report", async () => {
    const q = await renderHeader({
      n: "3",
      session: PLAIN,
      asOf: <span data-testid="as-of">Data as of Dec 1, 2026</span>,
    });
    const asOf = q.getByTestId("as-of");
    const toggle = q.getByTestId("report-about-toggle");
    expect(asOf.parentElement).toBe(toggle.parentElement);
    expect(toggle.compareDocumentPosition(asOf) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("re-sanitizes the stored description on read (defense in depth)", async () => {
    h.mockReportMetaFor.mockResolvedValue({
      ...META,
      descriptionHtml: '<p>ok</p><script>alert(1)</script><img src=x onerror="alert(2)"><h2>t</h2>',
    });
    const q = await renderHeader({ n: "3", session: PLAIN });
    fireEvent.click(q.getByTestId("report-about-toggle"));
    const drawer = screen.getByTestId("report-description");
    expect(drawer.querySelector("script")).toBeNull();
    expect(drawer.querySelector("img")).toBeNull();
    // The drawer's own title is the only h2: the stored one is stripped to text.
    expect(drawer.querySelectorAll("h2")).toHaveLength(1);
    expect(drawer.textContent).toContain("ok");
    expect(drawer.textContent).toContain("t");
    expect(drawer.innerHTML).not.toContain("alert(");
  });
});
