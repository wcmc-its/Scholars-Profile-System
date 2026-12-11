/**
 * `components/edit/coi-office/*` render smoke tests: the Overview's counts
 * open their lists (Suggestions for an item-level viewer, Scholars where one
 * exists otherwise, plain text where none does), and the Suggestions table
 * shows one row per scholar + company with the papers as evidence, a full
 * name with the CWID in mono, and no action buttons. Synthetic data only.
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { CoiOverviewView } from "@/components/edit/coi-office/coi-overview";
import { CoiSuggestions } from "@/components/edit/coi-office/coi-suggestions";
import { CoiTabs } from "@/components/edit/coi-office/coi-tabs";
import type { CoiOverview, CoiSuggestionGroup } from "@/lib/api/coi-office";
import { DEFAULT_SUGGESTION_PARAMS } from "@/lib/edit/coi-office-params";

const OVERVIEW: CoiOverview = {
  open: {
    High: { rows: 12, pairs: 5, scholars: 3 },
    Medium: { rows: 40, pairs: null, scholars: 9 },
    any: { rows: 52, pairs: null, scholars: 10 },
  },
  noDisclosures: { rows: 7, pairs: 3, scholars: 2 },
  outcomes: {
    acknowledged: 2,
    dismissed: { historical: 1, invalid: 4, none: 0, other: 0 },
    resolved: { disclosure: 6, other: 7, unknown: 8 },
  },
  departments: [{ code: "D1", name: "Department of Examples", rows: 9, pairs: 4, scholars: 2 }],
  ages: [
    { bucket: "0-30", rows: 1, pairs: 1 },
    { bucket: "31-90", rows: 2, pairs: 1 },
    { bucket: "91-365", rows: 0, pairs: 0 },
    { bucket: "gt365", rows: 9, pairs: 3 },
  ],
};

const hrefOf = (label: string) =>
  screen.getByLabelText(label).closest("a")?.getAttribute("href") ?? null;

describe("CoiOverviewView", () => {
  it("item-level: every non-zero count links to the filtered Suggestions tab", () => {
    render(<CoiOverviewView overview={OVERVIEW} itemLevel />);
    expect(hrefOf("12 open High papers")).toBe("/edit/coi?tab=suggestions");
    expect(hrefOf("40 open Medium papers")).toBe("/edit/coi?tab=suggestions&tier=Medium");
    expect(hrefOf("4 Dismissed: invalid")).toBe(
      "/edit/coi?tab=suggestions&tier=all&status=dismissed&reason=invalid",
    );
    expect(hrefOf("6 Resolved: later disclosed")).toBe(
      "/edit/coi?tab=suggestions&tier=all&status=resolved&resolved=disclosure",
    );
    expect(hrefOf("9 open High papers in Department of Examples")).toBe(
      "/edit/coi?tab=suggestions&unit=dept%3AD1",
    );
    expect(hrefOf("9 papers open Over 365 days")).toBe("/edit/coi?tab=suggestions&age=gt365");
    // Every link in the Overview goes to a list; none is a bare action.
    const links = screen.getAllByRole("link");
    expect(links.length).toBeGreaterThan(15);
    for (const a of links) {
      expect(a.getAttribute("href")).toMatch(/^\/edit\/coi\?tab=(suggestions|scholars)/);
    }
    // A count of scholars opens scholars, not pairs.
    expect(hrefOf("3 scholars with open High suggestions")).toBe(
      "/edit/coi?tab=scholars&gap=has-coi&hidden=0",
    );
    expect(hrefOf("2 scholars in Department of Examples")).toBe(
      "/edit/coi?tab=scholars&gap=has-coi&unit=dept%3AD1&hidden=0",
    );
    // The department's name opens what its papers count opens.
    expect(screen.getByRole("link", { name: "Department of Examples" }).getAttribute("href")).toBe(
      "/edit/coi?tab=suggestions&unit=dept%3AD1",
    );
    expect(screen.getAllByTestId("coi-headline")).toHaveLength(3);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("counts-only viewer: High and department counts open the Scholars tab, others are plain text", () => {
    render(<CoiOverviewView overview={OVERVIEW} itemLevel={false} />);
    expect(hrefOf("3 scholars with open High suggestions")).toBe(
      "/edit/coi?tab=scholars&gap=has-coi&hidden=0",
    );
    expect(hrefOf("2 scholars in Department of Examples")).toBe(
      "/edit/coi?tab=scholars&gap=has-coi&unit=dept%3AD1&hidden=0",
    );
    // No Scholars list exists for these: plain numbers, not links.
    expect(screen.queryByLabelText("40 open Medium papers")).toBeNull();
    expect(screen.queryByLabelText("4 Dismissed: invalid")).toBeNull();
    for (const a of screen.getAllByRole("link")) {
      expect(a.getAttribute("href")).not.toContain("tab=suggestions");
    }
  });

  it("no disclosures on file: the filtered Suggestions tab for item-level viewers", () => {
    render(<CoiOverviewView overview={OVERVIEW} itemLevel />);
    const want = "/edit/coi?tab=suggestions&disclosures=none";
    // Scholars: the same pairs, in scholar order (the roster has no disclosure filter).
    expect(hrefOf("2 scholars with open High suggestions and no disclosures on file")).toBe(
      `${want}&sort=scholar`,
    );
    expect(hrefOf("7 open High papers of scholars with no disclosures on file")).toBe(want);
    expect(hrefOf("3 open High pairs of scholars with no disclosures on file")).toBe(want);
  });

  it("no disclosures on file: plain text for counts-only viewers (the roster can't list it)", () => {
    render(<CoiOverviewView overview={OVERVIEW} itemLevel={false} />);
    const table = screen.getByTestId("coi-overview-no-disclosures");
    expect(within(table).queryByRole("link")).toBeNull();
    expect(within(table).getByText("2")).toBeTruthy();
    expect(within(table).getByText("7")).toBeTruthy();
  });

  it("Medium and any-tier pairs are not counted: a dash, never a link or a zero", () => {
    render(<CoiOverviewView overview={OVERVIEW} itemLevel />);
    for (const label of ["open Medium pairs", "open Any tier pairs"]) {
      // The dash is hidden from screen readers; visually hidden text names it.
      const sr = screen.getByText(`${label}: not counted.`, { exact: false });
      expect(sr.className).toContain("sr-only");
      const cell = sr.parentElement!;
      expect(cell.querySelector('[aria-hidden="true"]')!.textContent).toBe("—");
      expect(cell.closest("a")).toBeNull();
    }
    expect(hrefOf("5 open High pairs")).toBe("/edit/coi?tab=suggestions");
  });

  it("a zero count is never a link", () => {
    render(<CoiOverviewView overview={OVERVIEW} itemLevel />);
    const ages = screen.getByTestId("coi-overview-ages");
    const row = within(ages).getByText("91–365 days").closest("tr")!;
    expect(within(row).queryByRole("link")).toBeNull();
  });
});

const GROUP: CoiSuggestionGroup = {
  cwid: "zz0001",
  scholarName: "Test Scholar One",
  scholarTitle: "Professor of Testing",
  deptName: "Department of Examples",
  companyKey: "Examplecorp",
  entities: ["Examplecorp Inc."],
  canonicalEntity: "Examplecorp Holdings",
  tier: "High",
  attribution: "scholar",
  status: "new",
  feedbackReasons: [],
  nearestDisclosedEntity: "Examplecorp Labs",
  nearestDisclosedScore: 0.612,
  hasDisclosures: true,
  daysOpen: 120,
  evidence: [
    {
      id: "e1",
      pmid: "100002",
      title: "Second synthetic paper",
      year: 2025,
      pubDate: "2025-02-01",
      entity: "Examplecorp Inc.",
      tier: "High",
      status: "new",
      feedbackReason: null,
      sourceSentence: "The author reports consulting fees from Examplecorp Inc.",
    },
    {
      id: "e2",
      pmid: "100001",
      title: "First synthetic paper",
      year: 2023,
      pubDate: null,
      entity: "Examplecorp Inc.",
      tier: "High",
      status: "new",
      feedbackReason: null,
      sourceSentence: "Honoraria from Examplecorp Inc.",
    },
  ],
};

describe("CoiSuggestions", () => {
  const facets = {
    departments: [{ value: "dept:D1", label: "Department of Examples", count: 3, divisions: [] }],
  };

  it("one row per scholar + company with the papers as evidence", () => {
    render(
      <CoiSuggestions
        params={DEFAULT_SUGGESTION_PARAMS}
        result={{ groups: [GROUP], total: 1, page: 1, totalPages: 1 }}
        facets={facets as never}
        canIncludeStudents={false}
      />,
    );
    const rows = screen.getAllByTestId("coi-suggestion-row");
    expect(rows).toHaveLength(1);
    const row = rows[0];
    expect(within(row).getByText("Test Scholar One")).toBeTruthy();
    expect(within(row).getByText("zz0001").className).toContain("font-mono");
    expect(within(row).getByText("Professor of Testing · Department of Examples")).toBeTruthy();
    expect(within(row).getByText("Canonical: Examplecorp Holdings")).toBeTruthy();
    expect(within(row).getByText("Examplecorp Labs")).toBeTruthy();
    expect(within(row).getByText("Name match 0.61")).toBeTruthy();
    expect(within(row).getByText("120")).toBeTruthy();
    // The papers count opens the evidence list.
    expect(within(row).getByText("2").closest("a")?.getAttribute("href")).toBe("#coi-evidence-0");

    const ev = screen.getByTestId("coi-evidence") as HTMLDetailsElement;
    expect(ev.id).toBe("coi-evidence-0");
    // A fragment link alone scrolls to a closed <details> without opening it;
    // clicking the count opens the list it counts.
    expect(ev.open).toBe(false);
    Element.prototype.scrollIntoView ??= () => {};
    fireEvent.click(within(row).getByText("2"));
    expect(ev.open).toBe(true);
    expect(within(ev).getByText("2 papers naming this company")).toBeTruthy();
    const pmid = within(ev).getByText("PMID 100002");
    expect(pmid.getAttribute("href")).toBe("https://pubmed.ncbi.nlm.nih.gov/100002/");
    expect(
      within(ev).getByText("The author reports consulting fees from Examplecorp Inc."),
    ).toBeTruthy();
    expect(within(ev).getByText("2025-02-01")).toBeTruthy();
  });

  it("is read-only: the only button is the filter form's Apply", () => {
    render(
      <CoiSuggestions
        params={DEFAULT_SUGGESTION_PARAMS}
        result={{ groups: [GROUP], total: 1, page: 1, totalPages: 1 }}
        facets={facets as never}
        canIncludeStudents
      />,
    );
    const buttons = screen.getAllByRole("button");
    expect(buttons.map((b) => b.textContent)).toEqual(["Apply"]);
    // "Dismissed" exists only as a status-filter option, never as an action.
    expect(screen.queryByRole("button", { name: /dismiss|restore|feedback/i })).toBeNull();
    expect(screen.queryByRole("link", { name: /dismiss|restore|feedback/i })).toBeNull();
    expect(document.querySelectorAll("form")).toHaveLength(1);
    expect(document.querySelector("form")?.getAttribute("method")).toBe("get");
    expect(screen.getByText(/Include students/)).toBeTruthy();
  });

  it("every column sorts; the active one reverses on click", () => {
    render(
      <CoiSuggestions
        params={DEFAULT_SUGGESTION_PARAMS}
        result={{ groups: [], total: 0, page: 1, totalPages: 1 }}
        facets={facets as never}
        canIncludeStudents={false}
      />,
    );
    for (const k of [
      "scholar",
      "dept",
      "company",
      "tier",
      "attribution",
      "papers",
      "newest",
      "nearest",
      "status",
      "days",
    ]) {
      expect(screen.getByTestId(`coi-sort-${k}`)).toBeTruthy();
    }
    expect(screen.getByTestId("coi-sort-newest").getAttribute("href")).toBe(
      "/edit/coi?tab=suggestions&dir=asc",
    );
    expect(screen.getByTestId("coi-sort-scholar").getAttribute("href")).toBe(
      "/edit/coi?tab=suggestions&sort=scholar",
    );
    expect(screen.queryByText(/Include students/)).toBeNull();
    expect(screen.getByText("No suggestions match these filters.")).toBeTruthy();
  });

  it("badges a scholar with no disclosures on file, and only that scholar", () => {
    render(
      <CoiSuggestions
        params={DEFAULT_SUGGESTION_PARAMS}
        result={{
          groups: [
            GROUP,
            { ...GROUP, cwid: "zz0002", scholarName: "Test Scholar Two", hasDisclosures: false },
          ],
          total: 2,
          page: 1,
          totalPages: 1,
        }}
        facets={facets as never}
        canIncludeStudents={false}
      />,
    );
    const [withDisc, without] = screen.getAllByTestId("coi-suggestion-row");
    expect(within(withDisc).queryByTestId("coi-no-disclosures-badge")).toBeNull();
    const badge = within(without).getByTestId("coi-no-disclosures-badge");
    expect(badge.textContent).toBe("No disclosures on file");
    // Next to the name, in the scholar cell.
    expect(badge.closest("td")?.textContent).toContain("Test Scholar Two");
  });

  it("the disclosures filter has a control and a removable chip", () => {
    render(
      <CoiSuggestions
        params={{ ...DEFAULT_SUGGESTION_PARAMS, disclosures: "none" }}
        result={{ groups: [], total: 0, page: 1, totalPages: 1 }}
        facets={facets as never}
        canIncludeStudents={false}
      />,
    );
    const select = screen.getByTestId("coi-disclosures-select") as HTMLSelectElement;
    expect(select.name).toBe("disclosures");
    expect(select.value).toBe("none");
    expect([...select.options].map((o) => o.value)).toEqual(["", "none", "some"]);
    expect(
      screen
        .getByText(/No disclosures on file/)
        .closest("a")
        ?.getAttribute("href"),
    ).toBe("/edit/coi?tab=suggestions");
  });

  it("the disclosures select reads Any when unset, with no chip", () => {
    render(
      <CoiSuggestions
        params={DEFAULT_SUGGESTION_PARAMS}
        result={{ groups: [], total: 0, page: 1, totalPages: 1 }}
        facets={facets as never}
        canIncludeStudents={false}
      />,
    );
    expect((screen.getByTestId("coi-disclosures-select") as HTMLSelectElement).value).toBe("");
    expect(screen.queryByLabelText("Other filters")).toBeNull();
  });

  it("filters set from the Overview show as removable chips", () => {
    render(
      <CoiSuggestions
        params={{ ...DEFAULT_SUGGESTION_PARAMS, status: "dismissed", reason: "invalid" }}
        result={{ groups: [], total: 0, page: 1, totalPages: 1 }}
        facets={facets as never}
        canIncludeStudents={false}
      />,
    );
    expect(
      screen
        .getByText(/Reason: Invalid/)
        .closest("a")
        ?.getAttribute("href"),
    ).toBe("/edit/coi?tab=suggestions&status=dismissed");
  });
});

describe("CoiSuggestions long lists", () => {
  const facets = { departments: [] };
  const paper = (i: number) => ({ ...GROUP.evidence[0], id: `p${i}`, pmid: String(200000 + i) });

  it("a scholar's second row in a run does not repeat their name block", () => {
    const second = { ...GROUP, companyKey: "Otherco", entities: ["Otherco"] };
    const other = { ...GROUP, cwid: "zz0002", scholarName: "Test Scholar Two" };
    render(
      <CoiSuggestions
        params={DEFAULT_SUGGESTION_PARAMS}
        result={{ groups: [GROUP, second, other], total: 3, page: 1, totalPages: 1 }}
        facets={facets as never}
        canIncludeStudents={false}
      />,
    );
    const rows = screen.getAllByTestId("coi-suggestion-row");
    expect(within(rows[0]).getByTestId("coi-scholar-link")).toBeTruthy();
    expect(within(rows[1]).queryByTestId("coi-scholar-link")).toBeNull();
    expect(within(rows[1]).getByTestId("coi-scholar-repeat").className).toContain("sr-only");
    expect(within(rows[2]).getByTestId("coi-scholar-link").textContent).toBe("Test Scholar Two");
  });

  it("lists ten papers and keeps the rest behind Show N more", () => {
    const many = { ...GROUP, evidence: Array.from({ length: 13 }, (_, i) => paper(i)) };
    render(
      <CoiSuggestions
        params={DEFAULT_SUGGESTION_PARAMS}
        result={{ groups: [many], total: 1, page: 1, totalPages: 1 }}
        facets={facets as never}
        canIncludeStudents={false}
      />,
    );
    const more = screen.getByTestId("coi-evidence-more");
    expect(within(more).getByText("Show 3 more papers")).toBeTruthy();
    expect(within(more).getAllByRole("listitem")).toHaveLength(3);
    expect(screen.getAllByRole("listitem")).toHaveLength(13);
  });
});

describe("CoiSuggestions status select under an age filter", () => {
  const facets = { departments: [] };

  it("is disabled and reads Open while an age chip is set", () => {
    render(
      <CoiSuggestions
        params={{ ...DEFAULT_SUGGESTION_PARAMS, status: "dismissed", age: "gt365" }}
        result={{ groups: [], total: 0, page: 1, totalPages: 1 }}
        facets={facets as never}
        canIncludeStudents={false}
      />,
    );
    const select = screen.getByTestId("coi-status-select") as HTMLSelectElement;
    expect(select.disabled).toBe(true);
    expect(select.value).toBe("new");
    expect(screen.getByTestId("coi-status-age-note").textContent).toMatch(/age filter/);
  });

  it("is editable without an age chip", () => {
    render(
      <CoiSuggestions
        params={{ ...DEFAULT_SUGGESTION_PARAMS, status: "dismissed" }}
        result={{ groups: [], total: 0, page: 1, totalPages: 1 }}
        facets={facets as never}
        canIncludeStudents={false}
      />,
    );
    const select = screen.getByTestId("coi-status-select") as HTMLSelectElement;
    expect(select.disabled).toBe(false);
    expect(select.value).toBe("dismissed");
    expect(screen.queryByTestId("coi-status-age-note")).toBeNull();
  });
});

describe("CoiTabs", () => {
  it("marks the active tab and lists only the tabs it is given", () => {
    render(<CoiTabs active="scholars" tabs={["overview", "scholars"]} />);
    const links = screen.getAllByRole("link");
    expect(links.map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["Overview", "/edit/coi"],
      ["Scholars", "/edit/coi?tab=scholars&gap=has-coi&hidden=0"],
    ]);
    expect(links[1].getAttribute("aria-current")).toBe("page");
  });
});
