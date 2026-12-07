/**
 * `components/edit/publications-report-table.tsx` — the report-3 client
 * island: Person-type filter rail (in-memory, no fetch) + the publications
 * table with the new Impact score / synopsis fields.
 */
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";

// `HoverTooltip` wraps Radix, which PORTALS the bubble and only mounts it on
// hover — mocked to surface its `text` prop as an attribute, matching
// `tests/unit/dept-grant-card.test.tsx`'s convention.
vi.mock("@/components/ui/hover-tooltip", () => ({
  HoverTooltip: ({ text, children }: { text: string; children: React.ReactNode }) => (
    <span data-tooltip={text}>{children}</span>
  ),
}));

import { PublicationsReportTable } from "@/components/edit/publications-report-table";
import type { PublicationsReportRow } from "@/lib/edit/cancer-center-publications-report";

function row(overrides: Partial<PublicationsReportRow> & { pmid: string }): PublicationsReportRow {
  return {
    title: "A publication",
    journal: "Journal X",
    journalAbbrev: "J X",
    year: 2024,
    matchedJournalTitle: "Journal X",
    impactScore1: 5.5,
    impactScore2: 5.1,
    categoryName: "ONCOLOGY",
    quartile: "Q1",
    categoryRank: "1/100",
    impactScore: 60,
    impactJustification: null,
    synopsis: null,
    authorRoleCategories: [],
    unitAuthors: [],
    translationalStage: null,
    ...overrides,
  };
}

describe("PublicationsReportTable — rows", () => {
  it("renders one row per publication", () => {
    render(
      <PublicationsReportTable
        rows={[row({ pmid: "1" }), row({ pmid: "2" })]}
      />,
    );
    expect(screen.getByTestId("pubs-report-row-1")).toBeTruthy();
    expect(screen.getByTestId("pubs-report-row-2")).toBeTruthy();
  });

  it("shows a synopsis line under the title only when present", () => {
    render(
      <PublicationsReportTable
        rows={[
          row({ pmid: "1", synopsis: "Plain-language summary." }),
          row({ pmid: "2", synopsis: null }),
        ]}
      />,
    );
    expect(screen.getByTestId("pubs-report-synopsis-1").textContent).toBe("Plain-language summary.");
    expect(screen.queryByTestId("pubs-report-synopsis-2")).toBeNull();
  });

  it("renders PubMed inline markup in the title and synopsis instead of literal tags", () => {
    render(
      <PublicationsReportTable
        rows={[
          row({
            pmid: "1",
            title: "<i>BRCA1</i> loss &amp; H<sub>2</sub>O",
            synopsis: "Role of <i>TP53</i><script>x</script>",
          }),
        ]}
      />,
    );
    const r = screen.getByTestId("pubs-report-row-1");
    expect(r.querySelector("a i")?.textContent).toBe("BRCA1");
    expect(r.querySelector("a sub")?.textContent).toBe("2");
    expect(r.querySelector("a")?.textContent).toBe("BRCA1 loss & H2O");
    const syn = screen.getByTestId("pubs-report-synopsis-1");
    expect(syn.querySelector("i")?.textContent).toBe("TP53");
    expect(syn.querySelector("script")).toBeNull();
    expect(syn.textContent).not.toContain("<i>");
  });

  it("shows — for a null impact score, and the score itself otherwise", () => {
    render(
      <PublicationsReportTable
        rows={[row({ pmid: "1", impactScore: null }), row({ pmid: "2", impactScore: 77 })]}
      />,
    );
    const row1 = screen.getByTestId("pubs-report-row-1");
    const row2 = screen.getByTestId("pubs-report-row-2");
    expect(within(row1).getByText("—")).toBeTruthy();
    expect(row2.textContent).toContain("77");
  });

  it("shows the Journal IF / 5-yr IF / Quartile columns unchanged from before", () => {
    render(<PublicationsReportTable rows={[row({ pmid: "1", impactScore1: 12.3, impactScore2: 10.1, quartile: "Q2" })]} />);
    const r = screen.getByTestId("pubs-report-row-1");
    expect(r.textContent).toContain("12.3");
    expect(r.textContent).toContain("10.1");
    expect(r.textContent).toContain("Q2");
  });

  it("wraps the impact score in a tooltip carrying impactJustification when present", () => {
    render(
      <PublicationsReportTable
        rows={[row({ pmid: "1", impactScore: 88, impactJustification: "Novel mechanism, high relevance." })]}
      />,
    );
    const r = screen.getByTestId("pubs-report-row-1");
    const tooltip = within(r).getByText("88");
    expect(tooltip.closest("[data-tooltip]")?.getAttribute("data-tooltip")).toBe(
      "Novel mechanism, high relevance.",
    );
  });

  it("renders the impact score with no tooltip wrapper when impactJustification is null", () => {
    render(<PublicationsReportTable rows={[row({ pmid: "1", impactScore: 42, impactJustification: null })]} />);
    const r = screen.getByTestId("pubs-report-row-1");
    expect(r.textContent).toContain("42");
    expect(r.querySelector("[data-tooltip]")).toBeNull();
  });
});

describe("PublicationsReportTable — Year filter and investigators", () => {
  it("year options run newest first, and ticking one filters the rows", () => {
    render(
      <PublicationsReportTable
        everyone
        rows={[row({ pmid: "1", year: 2023 }), row({ pmid: "2", year: 2025 }), row({ pmid: "3", year: null })]}
      />,
    );
    const years = screen
      .getAllByRole("button")
      .map((b) => (b.textContent ?? "").replace(/\d+$/, "").trim())
      .filter((t) => /^(20\d\d|No year)/.test(t));
    expect(years).toEqual(["2025", "2023", "No year"]);
    fireEvent.click(screen.getAllByRole("button").find((b) => b.textContent?.startsWith("2025"))!);
    expect(screen.getByTestId("pubs-report-row-2")).toBeTruthy();
    expect(screen.queryByTestId("pubs-report-row-1")).toBeNull();
    expect(screen.queryByTestId("pubs-report-row-3")).toBeNull();
  });

  it("lists each row's unit authors as profile links", () => {
    render(
      <PublicationsReportTable
        everyone
        rows={[
          row({
            pmid: "1",
            unitAuthors: [
              { cwid: "a1", name: "Amy Postdoc", slug: "amy-postdoc" },
              { cwid: "z1", name: "Zed Faculty", slug: "zed-faculty" },
            ],
          }),
        ]}
      />,
    );
    const cell = screen.getByTestId("pubs-report-authors-1");
    expect(cell.textContent).toBe("Amy Postdoc, Zed Faculty");
    expect(within(cell).getByText("Zed Faculty").getAttribute("href")).toBe("/scholars/zed-faculty");
  });
});

describe("PublicationsReportTable — Person type filter", () => {
  it("options use the shared label and career-stage order, not headcount", () => {
    render(
      <PublicationsReportTable
        rows={[
          row({ pmid: "1", authorRoleCategories: ["postdoc"] }),
          row({ pmid: "2", authorRoleCategories: ["postdoc"] }),
          row({ pmid: "3", authorRoleCategories: ["doctoral_student_md", "postdoc"] }),
          row({ pmid: "4", authorRoleCategories: ["full_time_faculty"] }),
        ]}
      />,
    );
    const names = screen
      .getAllByRole("button")
      .map((b) => b.textContent ?? "")
      .filter((t) => /faculty|Postdoc|student/.test(t));
    expect(names.map((t) => t.replace(/\d+$/, "").trim())).toEqual([
      "Full-time faculty",
      "Postdoc",
      "MD student",
    ]);
  });

  it("opens on full-time faculty; with nothing selected, every row shows", () => {
    render(
      <PublicationsReportTable
        rows={[
          row({ pmid: "1", authorRoleCategories: ["full_time_faculty"] }),
          row({ pmid: "2", authorRoleCategories: ["postdoc"] }),
        ]}
      />,
    );
    expect(screen.getByTestId("pubs-report-row-1")).toBeTruthy();
    expect(screen.queryByTestId("pubs-report-row-2")).toBeNull();
    expect(screen.getByTestId("pubs-report-filtered-count").textContent).toContain("Showing 1 of 2");
    // Unticking the default is every row, not the default again.
    fireEvent.click(screen.getByRole("button", { name: /Full-time faculty/ }));
    expect(screen.getByTestId("pubs-report-row-1")).toBeTruthy();
    expect(screen.getByTestId("pubs-report-row-2")).toBeTruthy();
  });

  it("with no full-time faculty among the authors, opens with nothing selected: every row", () => {
    render(
      <PublicationsReportTable
        rows={[
          row({ pmid: "1", authorRoleCategories: ["postdoc"] }),
          row({ pmid: "2", authorRoleCategories: [] }),
        ]}
      />,
    );
    expect(screen.getByTestId("pubs-report-row-1")).toBeTruthy();
    expect(screen.getByTestId("pubs-report-row-2")).toBeTruthy();
  });

  it("a center's or a core's report opens on every person type", () => {
    render(
      <PublicationsReportTable
        everyone
        rows={[
          row({ pmid: "1", authorRoleCategories: ["full_time_faculty"] }),
          row({ pmid: "2", authorRoleCategories: ["postdoc"] }),
        ]}
      />,
    );
    expect(screen.getByTestId("pubs-report-row-1")).toBeTruthy();
    expect(screen.getByTestId("pubs-report-row-2")).toBeTruthy();
  });

  it("selecting a person type hides rows with no author of that type", () => {
    render(
      <PublicationsReportTable
        rows={[
          row({ pmid: "1", authorRoleCategories: ["full_time_faculty"] }),
          row({ pmid: "2", authorRoleCategories: ["postdoc"] }),
        ]}
      />,
    );
    // Full-time faculty off, Postdoc on.
    fireEvent.click(screen.getByRole("button", { name: /Full-time faculty/ }));
    fireEvent.click(screen.getByRole("button", { name: /Postdoc/ }));
    expect(screen.queryByTestId("pubs-report-row-1")).toBeNull();
    expect(screen.getByTestId("pubs-report-row-2")).toBeTruthy();
  });

  it("a row with multiple author role categories shows under either facet", () => {
    render(
      <PublicationsReportTable
        rows={[row({ pmid: "1", authorRoleCategories: ["full_time_faculty", "postdoc"] })]}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Postdoc/ }));
    expect(screen.getByTestId("pubs-report-row-1")).toBeTruthy();
  });

  it("selecting a role only shows rows carrying it — a row with no author of that role never matches", () => {
    render(
      <PublicationsReportTable
        rows={[
          row({ pmid: "1", authorRoleCategories: ["full_time_faculty"] }),
          row({ pmid: "2", authorRoleCategories: [] }),
        ]}
      />,
    );
    // Full-time faculty is the opening selection.
    expect(screen.getByTestId("pubs-report-row-1")).toBeTruthy();
    expect(screen.queryByTestId("pubs-report-row-2")).toBeNull();
  });

  it("shows a 'no rows' message when there are zero matched publications to begin with (no facet to filter by)", () => {
    render(<PublicationsReportTable rows={[]} />);
    expect(screen.getByTestId("pubs-report-no-rows")).toBeTruthy();
    expect(screen.queryByTestId("pubs-report-table")).toBeTruthy(); // header still renders, just no body rows
  });
});

describe("PublicationsReportTable — translational stage", () => {
  const rows = [
    row({ pmid: "1", translationalStage: "T2", authorRoleCategories: ["full_time_faculty"] }),
    row({ pmid: "2", translationalStage: "T0", authorRoleCategories: ["postdoc"] }),
    row({ pmid: "3", translationalStage: null, authorRoleCategories: ["full_time_faculty"] }),
  ];

  it("flag off: no Stage column and no stage facet", () => {
    render(<PublicationsReportTable rows={rows} />);
    expect(screen.queryByRole("columnheader", { name: "Stage" })).toBeNull();
    expect(screen.queryByText("Translational stage")).toBeNull();
  });

  it("shows a Stage column: a badge, or a dash when the paper has none", () => {
    render(<PublicationsReportTable rows={rows} stageEnabled />);
    expect(screen.getByRole("columnheader", { name: "Stage" })).toBeTruthy();
    expect(screen.getByTestId("pubs-report-stage-1").textContent).toBe("T2 Clinical efficacy");
    expect(screen.getByTestId("pubs-report-stage-3").textContent).toBe("\u2014");
  });

  it("the stage facet lists every stage in order plus No stage, with counts", () => {
    render(<PublicationsReportTable rows={rows} stageEnabled />);
    const text = screen.getByText("Translational stage").closest("div")!.parentElement!.textContent!;
    const order = ["T0 \u00b7 Basic research", "T1 \u00b7 Early clinical research", "T2 \u00b7 Clinical", "T3\u20134", "No stage"].map((t) => text.indexOf(t));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("filters by stage, including No stage, and ANDs with Person type", () => {
    render(<PublicationsReportTable rows={rows} stageEnabled />);
    fireEvent.click(screen.getByRole("button", { name: /^T2 · Clinical efficacy/ }));
    expect(screen.queryByTestId("pubs-report-row-1")).toBeTruthy();
    expect(screen.queryByTestId("pubs-report-row-2")).toBeNull();
    expect(screen.queryByTestId("pubs-report-row-3")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^No stage/ }));
    expect(screen.queryByTestId("pubs-report-row-3")).toBeTruthy();
    // Person type: the opening Full-time faculty off, Postdoc on.
    fireEvent.click(screen.getByRole("button", { name: /Full-time faculty/ }));
    fireEvent.click(screen.getByRole("button", { name: /Postdoc/ }));
    expect(screen.queryByTestId("pubs-report-row-1")).toBeNull();
    expect(screen.queryByTestId("pubs-report-row-3")).toBeNull();
    expect(screen.getByTestId("pubs-report-no-rows")).toBeTruthy();
  });
});
