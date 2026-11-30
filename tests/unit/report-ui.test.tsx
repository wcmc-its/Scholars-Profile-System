/**
 * `components/edit/reports/report-ui.tsx` and `report-show-more.ts` — the
 * shared pieces of the redesigned report bodies. Protects: a rail section is
 * a native <details> whose inputs stay in the DOM when collapsed (so a GET
 * form still submits them); the reset link is disabled with nothing to
 * reset; chips link to the URL without their filter, and a chip with no
 * removeHref has no remove control; the stats render value + label pairs;
 * useShowMore pages by `step` and resets when the rows change.
 */
import { act, cleanup, render, renderHook, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { FiltersSheet } from "@/components/edit/filters-sheet";
import { ReportTab } from "@/components/edit/reports/citation-report-parts";
import { FilterChips, RailSection, ReportLayout, ReportRail, ReportStats } from "@/components/edit/reports/report-ui";
import { useShowMore } from "@/components/edit/reports/report-show-more";

afterEach(cleanup);

describe("report-ui", () => {
  it("the rail is pinned with its own scroll area unless a report asks for it to scroll with the page (report 27)", () => {
    const pinned = render(<ReportLayout rail={<aside>rail</aside>}>body</ReportLayout>);
    expect(pinned.getByTestId("report-layout-rail").className).toBe(
      "hidden lg:sticky lg:top-[4.5rem] lg:block lg:max-h-[calc(100vh-5.5rem)] lg:overflow-y-auto",
    );
    cleanup();
    const inPage = render(
      <ReportLayout rail={<aside>rail</aside>} railScrollsWithPage>
        body
      </ReportLayout>,
    );
    const cls = inPage.getByTestId("report-layout-rail").className;
    expect(cls).toBe("hidden lg:block");
    for (const c of ["sticky", "max-h", "overflow"]) expect(cls).not.toContain(c);
  });

  it("a tab is as reports 24 and 25 have it unless asked to be prominent (report 27, report 8's tab type)", () => {
    const view = render(
      <>
        <ReportTab href="/a" current testId="open">A</ReportTab>
        <ReportTab href="/b" current={false} testId="other">B</ReportTab>
        <ReportTab href="/c" current prominent testId="big-open">C</ReportTab>
        <ReportTab href="/d" current={false} prominent testId="big-other">D</ReportTab>
      </>,
    );
    const cls = (id: string) => view.getByTestId(id).className;
    expect(cls("open")).toBe("-mb-px border-b-2 px-0.5 pt-3.5 pb-3 font-medium whitespace-nowrap border-apollo-maroon text-foreground");
    expect(cls("other")).toBe("-mb-px border-b-2 px-0.5 pt-3.5 pb-3 font-medium whitespace-nowrap text-muted-foreground hover:text-foreground border-transparent");
    expect(cls("big-open")).toBe("-mb-px border-b-2 py-2.5 text-base whitespace-nowrap border-apollo-maroon text-foreground font-semibold");
    expect(cls("big-other")).toBe("-mb-px border-b-2 py-2.5 text-base whitespace-nowrap text-muted-foreground hover:text-foreground border-transparent");
    expect(view.getByTestId("big-open").getAttribute("aria-current")).toBe("page");
  });

  it("the phone filters sheet starts closed and keeps nothing, unless a report gives it a key to stay open across reloads (report 27)", () => {
    const KEY = "example-sheet-open";
    sessionStorage.clear();
    try {
      // No key: whatever is stored, it starts closed, and opening it stores nothing.
      sessionStorage.setItem(KEY, "1");
      const plain = render(
        <FiltersSheet activeCount={0} testId="plain">
          <p>the rail</p>
        </FiltersSheet>,
      );
      expect(plain.queryByRole("dialog")).toBeNull();
      act(() => plain.getByTestId("plain").click());
      expect(plain.getByRole("dialog")).toBeTruthy();
      expect(sessionStorage.length).toBe(1);
      cleanup();
      sessionStorage.clear();
      // A key: opening is remembered, so the sheet is open again on the next page, until it is closed.
      const first = render(
        <FiltersSheet activeCount={2} testId="keyed" rememberKey={KEY}>
          <p>the rail</p>
        </FiltersSheet>,
      );
      expect(first.queryByRole("dialog")).toBeNull();
      expect(first.getByTestId("keyed").textContent).toBe("Filters (2)");
      act(() => first.getByTestId("keyed").click());
      expect(sessionStorage.getItem(KEY)).toBe("1");
      cleanup();
      const reloaded = render(
        <FiltersSheet activeCount={2} testId="keyed" rememberKey={KEY}>
          <p>the rail</p>
        </FiltersSheet>,
      );
      expect(within(reloaded.getByRole("dialog")).getByText("the rail")).toBeTruthy();
      act(() => (within(reloaded.getByRole("dialog")).getByRole("button", { name: /close/i }) as HTMLButtonElement).click());
      expect(sessionStorage.getItem(KEY)).toBeNull();
      cleanup();
      expect(
        render(
          <FiltersSheet activeCount={2} testId="keyed" rememberKey={KEY}>
            <p>the rail</p>
          </FiltersSheet>,
        ).queryByRole("dialog"),
      ).toBeNull();
      cleanup();
      // On desktop the sheet's content is hidden: it is never reopened there.
      sessionStorage.setItem(KEY, "1");
      const matchMedia = window.matchMedia;
      window.matchMedia = ((q: string) => ({ matches: q === "(min-width: 1024px)" })) as typeof window.matchMedia;
      try {
        expect(
          render(
            <FiltersSheet activeCount={0} testId="keyed" rememberKey={KEY}>
              <p>the rail</p>
            </FiltersSheet>,
          ).queryByRole("dialog"),
        ).toBeNull();
      } finally {
        window.matchMedia = matchMedia;
      }
    } finally {
      sessionStorage.clear();
    }
  });

  it("a collapsed rail section keeps its inputs in the form", () => {
    const { container } = render(
      <form data-testid="f">
        <ReportRail resetHref={null}>
          <RailSection label="Years" summary="2022–2026 · Calendar" testId="years">
            <input name="from" defaultValue="2022" />
          </RailSection>
        </ReportRail>
      </form>,
    );
    const q = within(container);
    const section = q.getByTestId("years");
    expect(section.tagName).toBe("DETAILS");
    expect(section.hasAttribute("open")).toBe(false);
    expect(new FormData(q.getByTestId("f") as HTMLFormElement).get("from")).toBe("2022");
    expect(section.querySelector("summary")?.textContent).toContain("2022–2026 · Calendar");
  });

  it("the reset link: disabled with nothing to reset, a link otherwise", () => {
    const { container, rerender } = render(<ReportRail resetHref={null}>x</ReportRail>);
    expect(within(container).queryByRole("link", { name: "Reset to defaults" })).toBeNull();
    rerender(<ReportRail resetHref="/edit/reports/article-count">x</ReportRail>);
    expect(within(container).getByRole("link", { name: "Reset to defaults" }).getAttribute("href")).toBe(
      "/edit/reports/article-count",
    );
  });

  it("chips link to the URL without their filter; a fixed chip has no remove", () => {
    const { container } = render(
      <FilterChips
        chips={[
          { group: "Years", value: "2026", removeHref: null },
          { group: "Author", value: "First or last author", removeHref: "/r?from=2026" },
        ]}
      />,
    );
    const q = within(container);
    expect(q.getByRole("link", { name: "Remove Author: First or last author" }).getAttribute("href")).toBe(
      "/r?from=2026",
    );
    expect(q.queryByRole("link", { name: "Remove Years: 2026" })).toBeNull();
    expect(render(<FilterChips chips={[]} />).container.innerHTML).toBe("");
  });

  it("stats render value + label pairs", () => {
    const { container } = render(<ReportStats stats={[{ value: "69", label: "scholars" }]} />);
    const dd = container.querySelector("dd");
    expect(dd?.textContent).toBe("69");
    expect(container.querySelector("dt")?.textContent).toBe("scholars");
  });

  it("useShowMore pages by step and resets when the rows change", () => {
    const rows = Array.from({ length: 60 }, (_, i) => i);
    const { result, rerender } = renderHook(({ r }) => useShowMore(r, 25), { initialProps: { r: rows } });
    expect(result.current.visible).toHaveLength(25);
    expect(result.current.rangeLabel).toBe("Showing 25 of 60");
    act(() => result.current.showMore());
    act(() => result.current.showMore());
    expect(result.current.visible).toHaveLength(60);
    expect(result.current.hasMore).toBe(false);
    rerender({ r: rows.slice(0, 40) });
    expect(result.current.visible).toHaveLength(25);
  });

  it("useShowMore with a resetKey keeps its page across new row arrays and resets on a new key", () => {
    const rows = Array.from({ length: 60 }, (_, i) => i);
    const { result, rerender } = renderHook(({ r, k }) => useShowMore(r, 25, k), {
      initialProps: { r: rows, k: "a" },
    });
    act(() => result.current.showMore());
    expect(result.current.visible).toHaveLength(50);
    rerender({ r: [...rows], k: "a" }); // a refresh: same filters, new array
    expect(result.current.visible).toHaveLength(50);
    rerender({ r: [...rows], k: "b" }); // a new filter
    expect(result.current.visible).toHaveLength(25);
  });
});
