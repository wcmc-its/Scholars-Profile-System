/**
 * `ReportHeader`'s compact title row (`compact`, report 27 only, 2026-11-29):
 * the h1, a small muted "Report N · About" whose About shows and hides the
 * description (no eyebrow line, no "About this report" disclosure line), the
 * body's `aside` at the right, and a ⋯ menu holding the access badge, "Edit
 * details" and the body's `menu`. The menu is keyboard reachable, says it is
 * open (`aria-expanded`), closes on Escape (focus back on the button) and on a
 * press outside it, and stays open for a press inside it or inside something
 * opened from it (a popover or sheet, portalled). Off by default: the plain
 * header is the same markup with `compact` omitted or false. Fixture meta is
 * invented.
 */
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { createPortal } from "react-dom";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  mockReportMetaFor: vi.fn(),
  mockLoadRequest: vi.fn(),
}));

vi.mock("@/lib/edit/report-meta", () => ({
  reportMetaFor: h.mockReportMetaFor,
  loadReportRequestRecord: h.mockLoadRequest,
}));
vi.mock("@/components/edit/report-details-sheet", () => ({
  ReportDetailsSheet: (props: { canEditMeta: boolean }) => (
    <button type="button" data-testid="details-sheet">
      {props.canEditMeta ? "Edit details" : "Manage access"}
    </button>
  ),
}));
vi.mock("@/components/edit/report-access-popover", () => ({
  ReportAccessPopover: (props: { mode: string }) => (
    <button type="button" data-testid="badge" data-mode={props.mode}>
      All unit administrators
    </button>
  ),
}));

import { ReportHeader } from "@/components/edit/report-header";

const SUPERUSER = { isSuperuser: true };
const PLAIN = { isSuperuser: false };
const META = {
  key: "27" as const,
  slug: "example-report",
  name: "Example report",
  summary: "An invented report.",
  descriptionHtml: "<p>What the report <strong>counts</strong>.</p>",
};

async function renderHeader(props: Parameters<typeof ReportHeader>[0]) {
  const el = await ReportHeader(props);
  const view = render(el);
  return { ...view, q: within(view.container) };
}

/** Something a menu item opens elsewhere in the DOM (a popover, a sheet). */
function Portalled() {
  return createPortal(
    <button type="button" data-testid="portalled">
      Inside a popover
    </button>,
    document.body,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  h.mockReportMetaFor.mockResolvedValue(META);
  h.mockLoadRequest.mockResolvedValue(null);
});
afterEach(cleanup);

describe("ReportHeader compact", () => {
  it("one title row: the h1, 'Report N · About', then the aside and the ⋯ button at the right; no eyebrow, no About line", async () => {
    const { q, container } = await renderHeader({
      n: "27",
      session: SUPERUSER,
      access: { mode: "unit" },
      compact: true,
      aside: <a data-testid="export">Export</a>,
      menu: <span data-testid="sheets">Export sheets</span>,
      children: <p data-testid="subtitle">Scope line</p>,
    });
    const h1 = q.getByRole("heading", { level: 1 });
    expect(h1.textContent).toBe("Example report");
    const row = h1.parentElement!;
    const label = h1.nextElementSibling!;
    expect(label.textContent).toBe("Report 27 · About");
    expect(label.className).toContain("text-muted-foreground");
    expect(row.contains(q.getByTestId("export"))).toBe(true);
    expect(row.contains(q.getByTestId("report-header-menu-trigger"))).toBe(true);
    // Export comes before the ⋯ button.
    expect(
      q.getByTestId("export").compareDocumentPosition(q.getByTestId("report-header-menu-trigger")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // No eyebrow line and no <details> line: "Report 27" appears once, in the row.
    expect(q.getAllByText(/Report 27/)).toHaveLength(1);
    expect(q.queryByText("About this report")).toBeNull();
    expect(container.querySelector("details")).toBeNull();
    // The subtitle (the scope line) sits under the row.
    expect(row.contains(q.getByTestId("subtitle"))).toBe(false);
    expect(
      h1.compareDocumentPosition(q.getByTestId("subtitle")) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("About toggles the description (closed to start, shown without a script), sanitized as on every report", async () => {
    h.mockReportMetaFor.mockResolvedValue({
      ...META,
      descriptionHtml: "<p>ok</p><script>alert(1)</script>",
    });
    const { q } = await renderHeader({ n: "27", session: PLAIN, compact: true });
    const about = q.getByRole("button", { name: "About" });
    const panel = q.getByTestId("report-description");
    expect(about.getAttribute("aria-expanded")).toBe("false");
    expect(about.getAttribute("aria-controls")).toBe(panel.id);
    expect(panel.className.split(" ")).toEqual(
      expect.arrayContaining(["hidden", "noscript:block"]),
    );
    expect(about.className).toContain("noscript:hidden");
    expect(panel.querySelector("script")).toBeNull();
    expect(panel.textContent).toBe("ok");
    fireEvent.click(about);
    expect(about.getAttribute("aria-expanded")).toBe("true");
    expect(panel.className.split(" ")).not.toContain("hidden");
    fireEvent.click(about);
    expect(panel.className.split(" ")).toContain("hidden");
  });

  it("no description: 'Report N' alone, no About", async () => {
    h.mockReportMetaFor.mockResolvedValue({ ...META, descriptionHtml: null });
    const { q } = await renderHeader({ n: "27", session: PLAIN, compact: true });
    expect(q.getByRole("heading", { level: 1 }).nextElementSibling!.textContent).toBe("Report 27");
    expect(q.queryByRole("button", { name: "About" })).toBeNull();
    expect(q.queryByTestId("report-description")).toBeNull();
    // Nothing for the menu to hold: no ⋯ button.
    expect(q.queryByTestId("report-header-menu-trigger")).toBeNull();
  });

  it("the body's About (`about`, report 27's one About, 2026-11-30): in the panel after the description, and About shows even without one", async () => {
    const about = <dl data-testid="body-about">How it is counted</dl>;
    const { q } = await renderHeader({ n: "27", session: PLAIN, compact: true, about });
    const panel = q.getByTestId("report-description");
    expect(panel.textContent).toBe("What the report counts.How it is counted");
    expect(panel.lastElementChild).toBe(q.getByTestId("body-about"));
    const toggle = q.getByRole("button", { name: "About" });
    expect(panel.className.split(" ")).toContain("hidden");
    fireEvent.click(toggle);
    expect(panel.className.split(" ")).not.toContain("hidden");
    cleanup();
    h.mockReportMetaFor.mockResolvedValue({ ...META, descriptionHtml: null });
    const bare = await renderHeader({ n: "27", session: PLAIN, compact: true, about });
    expect(bare.q.getByRole("button", { name: "About" })).toBeTruthy();
    expect(bare.q.getByTestId("report-description").textContent).toBe("How it is counted");
  });

  it("the ⋯ menu holds the access badge, Edit details and the body's items; it opens and closes on the button", async () => {
    const { q } = await renderHeader({
      n: "27",
      session: SUPERUSER,
      access: { mode: "unit" },
      compact: true,
      menu: <span data-testid="sheets">Export sheets</span>,
    });
    const trigger = q.getByRole("button", { name: "More report actions" });
    const panel = q.getByTestId("report-header-menu-panel");
    expect(trigger.getAttribute("aria-haspopup")).toBe("dialog");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(trigger.getAttribute("aria-controls")).toBe(panel.id);
    expect(panel.hidden).toBe(true);
    // The badge, the sheet and the items live in the panel, not in the title row.
    for (const id of ["badge", "details-sheet", "sheets"])
      expect(panel.contains(q.getByTestId(id)), id).toBe(true);
    expect(q.getByTestId("report-header-access").contains(q.getByTestId("badge"))).toBe(true);
    expect(q.getByTestId("badge").getAttribute("data-mode")).toBe("unit");
    fireEvent.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(panel.hidden).toBe(false);
    expect(panel.getAttribute("role")).toBe("dialog");
    expect(panel.getAttribute("aria-label")).toBe("Report actions");
    fireEvent.click(trigger);
    expect(panel.hidden).toBe(true);
  });

  it("Escape closes it from the button or the panel and puts focus back on the button", async () => {
    const { q } = await renderHeader({
      n: "27",
      session: SUPERUSER,
      access: { mode: "unit" },
      compact: true,
    });
    const trigger = q.getByRole("button", { name: "More report actions" });
    const panel = q.getByTestId("report-header-menu-panel");
    fireEvent.click(trigger);
    const badge = q.getByTestId("badge");
    badge.focus();
    fireEvent.keyDown(badge, { key: "Escape" });
    expect(panel.hidden).toBe(true);
    expect(document.activeElement).toBe(trigger);
    fireEvent.click(trigger);
    fireEvent.keyDown(trigger, { key: "Escape" });
    expect(panel.hidden).toBe(true);
    // Another key does nothing.
    fireEvent.click(trigger);
    fireEvent.keyDown(trigger, { key: "Enter" });
    expect(panel.hidden).toBe(false);
  });

  it("a press outside closes it; a press inside, or inside a popover opened from it, keeps it open", async () => {
    const { q } = await renderHeader({
      n: "27",
      session: SUPERUSER,
      access: { mode: "unit" },
      compact: true,
      menu: <Portalled />,
    });
    const trigger = q.getByRole("button", { name: "More report actions" });
    const panel = q.getByTestId("report-header-menu-panel");
    fireEvent.click(trigger);
    act(() => {
      fireEvent.pointerDown(q.getByTestId("badge"));
    });
    expect(panel.hidden).toBe(false);
    const portalled = document.querySelector<HTMLButtonElement>('[data-testid="portalled"]')!;
    expect(panel.contains(portalled)).toBe(false);
    act(() => {
      fireEvent.pointerDown(portalled);
    });
    expect(panel.hidden).toBe(false);
    // An Escape inside the popover is the popover's own: the menu stays open.
    fireEvent.keyDown(portalled, { key: "Escape" });
    expect(panel.hidden).toBe(false);
    act(() => {
      fireEvent.pointerDown(document.body);
    });
    expect(panel.hidden).toBe(true);
  });

  it("focus moving outside closes it; focus inside, or in a popover opened from it, keeps it open; the panel takes focus itself", async () => {
    const { q } = await renderHeader({
      n: "27",
      session: SUPERUSER,
      access: { mode: "unit" },
      compact: true,
      menu: <Portalled />,
      aside: <a href="#x" data-testid="export">Export</a>,
    });
    const trigger = q.getByRole("button", { name: "More report actions" });
    const panel = q.getByTestId("report-header-menu-panel");
    // A click on the panel's plain text leaves focus in it, so Escape still closes it.
    expect(panel.tabIndex).toBe(-1);
    fireEvent.click(trigger);
    act(() => q.getByTestId("badge").focus());
    expect(panel.hidden).toBe(false);
    act(() => document.querySelector<HTMLButtonElement>('[data-testid="portalled"]')!.focus());
    expect(panel.hidden).toBe(false);
    act(() => panel.focus());
    fireEvent.keyDown(panel, { key: "Escape" });
    expect(panel.hidden).toBe(true);
    // Tab out of it: closed.
    fireEvent.click(trigger);
    act(() => q.getByTestId("export").focus());
    expect(panel.hidden).toBe(true);
  });

  it("without a script: the ⋯ button hides and the body's items show in a native disclosure (server HTML only)", async () => {
    const html = renderToStaticMarkup(
      await ReportHeader({
        n: "27",
        session: SUPERUSER,
        access: { mode: "unit" },
        compact: true,
        menu: <span data-testid="sheets">Export sheets</span>,
      }),
    );
    const doc = new DOMParser().parseFromString(html, "text/html");
    expect(doc.querySelector('[data-testid="report-header-menu-trigger"]')!.className).toContain("noscript:hidden");
    const fallback = doc.querySelector("noscript")!;
    expect(fallback.innerHTML).toContain("<details");
    expect(fallback.innerHTML).toContain("Export sheets");
    // Only the body's items: the badge and the sheet need a script.
    expect(fallback.innerHTML).not.toContain('data-testid="badge"');
  });

  it("under a core's header the compact row does not apply", async () => {
    const { q } = await renderHeader({
      n: "11",
      session: PLAIN,
      access: { mode: "unit" },
      compact: true,
      underCoreHeader: true,
    });
    expect(q.queryByRole("heading", { level: 1 })).toBeNull();
    expect(q.queryByTestId("report-header-compact")).toBeNull();
    expect(q.queryByTestId("report-header-menu-trigger")).toBeNull();
    expect(q.getByTestId("badge")).toBeTruthy();
  });

  it("off by default: compact false or omitted is the same markup, with none of the compact row's parts", async () => {
    const props = {
      n: "24" as const,
      session: SUPERUSER,
      access: { mode: "unit" as const },
      aside: <a>Export</a>,
      menu: <span data-testid="sheets">Export sheets</span>,
      children: <p>Subtitle</p>,
    };
    const omitted = renderToStaticMarkup(await ReportHeader(props));
    const off = renderToStaticMarkup(await ReportHeader({ ...props, compact: false }));
    expect(off).toBe(omitted);
    for (const id of [
      "report-header-compact",
      "report-header-menu",
      "report-about-toggle",
      "sheets",
    ]) {
      expect(omitted, id).not.toContain(`data-testid="${id}"`);
    }
    expect(omitted).toContain("About this report");
  });
});
