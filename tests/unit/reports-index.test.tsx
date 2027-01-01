/**
 * `components/edit/reports-index.tsx` — the Reports Index redesign
 * (2026-09-25): one list grouped by unit for every viewer, whole-row link
 * cards, a search box, scope segments with counts, the NCI 2A "In progress"
 * toggle, and the filters mirrored into the URL. Access is plain text: the
 * fixtures compute it with the REAL `accessSummary` (not mocked), as the page
 * does on the server — the same string the report header badge shows — and no
 * access popover renders on the index.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, within } from "@testing-library/react";

import type { ReportAccessPopoverProps } from "@/components/edit/report-access-popover";
import { accessSummary } from "@/lib/edit/report-access-summary";
import {
  dataLabel,
  ReportsIndex,
  type ReportsIndexReport,
  type ReportsIndexUnit,
} from "@/components/edit/reports-index";
import { parseReportsIndexScope } from "@/lib/edit/reports-index-scope";

const UNIT_ACCESS = { mode: "unit" } as const;
const grant = (cwid: string) => ({
  reportKey: "article-count",
  scopeKey: "*",
  cwid,
  granteeName: null,
  name: cwid,
  grantedBy: "adm0001",
  grantedAt: "2026-09-18T12:00:00.000Z",
});
const ARTICLE_ACCESS: ReportAccessPopoverProps = {
  mode: "person",
  reportKey: "article-count",
  initialRows: [grant("usr0001"), grant("usr0002")],
  scopeOptions: [["*", "Whole report"]],
  canManage: true,
  audience: "All unit administrators",
};
const PROGRAM_ACCESS: ReportAccessPopoverProps = {
  mode: "person",
  reportKey: "mentored-publications",
  initialRows: [],
  scopeOptions: [["*", "All programs"]],
  canManage: false,
};

const report = (
  n: ReportsIndexReport["n"],
  name: string,
  description: string,
  access = UNIT_ACCESS as ReportAccessPopoverProps,
) => ({
  n,
  slug: name.toLowerCase().replace(/\s+/g, "-"),
  name,
  description,
  accessText: accessSummary(access).text,
});

const INSTITUTION: ReportsIndexUnit = {
  code: "institution",
  kind: "institution",
  name: "Institution-wide",
  editHref: "/edit/reports/article-counts",
  reports: [report(8, "Article counts", "Distinct articles per year.", ARTICLE_ACCESS)],
  perReport: [{ n: 8, live: true, lastRefreshedAt: null }],
};
const PROGRAMS: ReportsIndexUnit = {
  code: "mentoring-programs",
  kind: "program",
  name: "Mentoring programs",
  editHref: "/edit/reports/mentored-publications",
  reports: [
    report(7, "Mentored publications", "Learner and mentor co-authorship.", PROGRAM_ACCESS),
  ],
  perReport: [{ n: 7, live: true, lastRefreshedAt: null }],
};
const MEYER: ReportsIndexUnit = {
  code: "meyer",
  kind: "center",
  name: "Meyer Cancer Center",
  editHref: "/edit/center/meyer",
  reports: [
    report(1, "Optimize membership", "People to consider adding."),
    report(2, "NCI Table 2a", "Funded projects of center members."),
    report(3, "Publications", "Publications by current members."),
    report(4, "Grants", "Active grants."),
  ],
  perReport: [
    { n: 1, live: true, lastRefreshedAt: "2026-09-20T16:00:00.000Z" },
    {
      n: 2,
      live: true,
      lastRefreshedAt: "2026-07-14T00:00:00.000Z",
      reportingCycle: "osra-2026-07-14",
      toReview: 58,
    },
    { n: 3, live: true, lastRefreshedAt: null },
    { n: 4, live: false, lastRefreshedAt: null },
  ],
};
const SURGERY: ReportsIndexUnit = {
  code: "surg",
  kind: "department",
  name: "Surgery",
  editHref: "/edit/department/surg",
  reports: [
    report(3, "Publications", "Publications by current members."),
    report(6, "NIH-funded pubs", "NIH-linked."),
  ],
  perReport: [
    { n: 3, live: true, lastRefreshedAt: null },
    { n: 6, live: true, lastRefreshedAt: null },
  ],
};

const ALL = [INSTITUTION, PROGRAMS, MEYER];

const replaceState = vi.spyOn(window.history, "replaceState");
beforeEach(() => {
  window.history.pushState(null, "", "/edit/reports");
  replaceState.mockClear();
});
afterEach(() => replaceState.mockClear());

const groupNames = (c: HTMLElement) =>
  Array.from(c.querySelectorAll("section h2")).map((h) => h.textContent);
const rowIds = (c: HTMLElement) =>
  Array.from(c.querySelectorAll("[data-testid^='reports-index-row-']")).map((r) =>
    r.getAttribute("data-testid"),
  );

describe("ReportsIndex — grouped list", () => {
  it("renders one section per unit, in the given order, each with an 'N reports' count", () => {
    const { container } = render(<ReportsIndex units={ALL} />);
    expect(groupNames(container)).toEqual([
      "Institution-wide",
      "Mentoring programs",
      "Meyer Cancer Center",
    ]);
    const meyer = within(
      container.querySelector("[data-testid='reports-index-group-meyer']") as HTMLElement,
    );
    expect(meyer.getByText("4 reports")).toBeTruthy();
    const inst = within(
      container.querySelector("[data-testid='reports-index-group-institution']") as HTMLElement,
    );
    expect(inst.getByText("1 report")).toBeTruthy();
  });

  it("a live row is ONE whole-row link carrying '#N', name, summary, meta line and chevron", () => {
    const { container } = render(<ReportsIndex units={ALL} />);
    const row = within(container).getByTestId("reports-index-row-meyer-3");
    expect(row.tagName).toBe("A");
    expect(row.getAttribute("href")).toBe("/edit/reports/publications?center=meyer");
    expect(row.textContent).toContain("#3");
    expect(row.textContent).toContain("Publications");
    expect(row.textContent).toContain("Publications by current members.");
    expect(within(row).getByTestId("reports-index-access").textContent).toBe(
      "Unit owners and curators",
    );
    expect(within(row).getByTestId("reports-index-data").textContent).toBe("Live data");
    expect(row.querySelector("svg.lucide-chevron-right")).not.toBeNull();
  });

  it("a pseudo-unit's row links without unit params; a department's carries &kind=", () => {
    const { container } = render(<ReportsIndex units={[...ALL, SURGERY]} />);
    const c = within(container);
    expect(c.getByTestId("reports-index-row-institution-8").getAttribute("href")).toBe(
      "/edit/reports/article-counts",
    );
    expect(c.getByTestId("reports-index-row-mentoring-programs-7").getAttribute("href")).toBe(
      "/edit/reports/mentored-publications",
    );
    expect(c.getByTestId("reports-index-row-surg-6").getAttribute("href")).toBe(
      "/edit/reports/nih-funded-pubs?center=surg&kind=department",
    );
  });

  it("a report with no data yet stays listed as a muted, non-link row reading 'No data yet' — never 'In progress'", () => {
    const { container } = render(<ReportsIndex units={ALL} />);
    const row = within(container).getByTestId("reports-index-row-meyer-4");
    expect(row.tagName).toBe("DIV");
    expect(row.getAttribute("aria-disabled")).toBe("true");
    // A disabled link: aria-disabled means nothing on a role-less div.
    expect(row.getAttribute("role")).toBe("link");
    expect(row.hasAttribute("href")).toBe(false);
    expect(row.hasAttribute("tabindex")).toBe(false);
    expect(row.querySelector("a")).toBeNull();
    expect(within(row).getByTestId("reports-index-data").textContent).toBe("No data yet");
    expect(row.textContent).not.toContain("In progress");
  });

  it("data labels: report 1 is a dated snapshot, report 2 names its cycle", () => {
    const { container } = render(<ReportsIndex units={ALL} />);
    const c = within(container);
    expect(
      within(c.getByTestId("reports-index-row-meyer-1")).getByTestId("reports-index-data")
        .textContent,
    ).toBe("Snapshot · refreshed Sep 20, 2026");
    expect(
      within(c.getByTestId("reports-index-row-meyer-2")).getByTestId("reports-index-data")
        .textContent,
    ).toBe("Cycle osra-2026-07-14");
  });

  it("access is plain text in the row: audience + '+ N others'; no popover trigger on the index", () => {
    const { container } = render(<ReportsIndex units={ALL} />);
    const c = within(container);
    expect(
      within(c.getByTestId("reports-index-row-institution-8")).getByTestId("reports-index-access")
        .textContent,
    ).toBe("All unit administrators + 2 others");
    expect(
      within(c.getByTestId("reports-index-row-mentoring-programs-7")).getByTestId(
        "reports-index-access",
      ).textContent,
    ).toBe("Superusers and comms stewards");
    expect(c.queryByTestId("report-access-trigger")).toBeNull();
    expect(container.querySelector("button[aria-label='Who can run this report']")).toBeNull();
  });

  it("keeps an 'Edit <kind> profile' link on a unit group, none on a pseudo-unit", () => {
    const { container } = render(<ReportsIndex units={[...ALL, SURGERY]} />);
    const c = within(container);
    expect(c.getByTestId("reports-index-edit-meyer").getAttribute("href")).toBe(
      "/edit/center/meyer",
    );
    expect(c.getByTestId("reports-index-edit-meyer").textContent).toBe("Edit center profile");
    expect(c.getByTestId("reports-index-edit-surg").textContent).toBe("Edit department profile");
    expect(c.queryByTestId("reports-index-edit-institution")).toBeNull();
    expect(c.queryByTestId("reports-index-edit-mentoring-programs")).toBeNull();
  });
});

describe("ReportsIndex — More reports fold", () => {
  const unitOf = (
    kind: ReportsIndexUnit["kind"],
    ns: ReadonlyArray<ReportsIndexReport["n"]>,
  ): ReportsIndexUnit => ({
    code: kind,
    kind,
    name: kind,
    editHref: "/edit",
    reports: ns.map((n) => report(n, `Report ${n}`, "About it.")),
    perReport: ns.map((n) => ({ n, live: true, lastRefreshedAt: null })),
  });
  const more = (c: HTMLElement) =>
    within(c).queryByTestId("reports-index-more") as HTMLDetailsElement | null;
  const foldedIds = (c: HTMLElement) => (more(c) ? rowIds(more(c)!) : []);

  it("a center opens with 2, 3, 29, 4; the rest fold, closed, and are named on the fold", () => {
    const { container } = render(
      <ReportsIndex units={[unitOf("center", [1, 2, 3, 4, 5, 6, 29])]} />,
    );
    expect(rowIds(container)).toEqual(
      [2, 3, 29, 4, 1, 5, 6].map((n) => `reports-index-row-center-${n}`),
    );
    expect(foldedIds(container)).toEqual([1, 5, 6].map((n) => `reports-index-row-center-${n}`));
    expect(more(container)!.open).toBe(false);
    expect(more(container)!.querySelector("summary")!.textContent).toBe(
      "More reports (3)Report 1, Report 5, Report 6",
    );
    expect(container.textContent).toContain("7 reports");
  });

  it("search and In progress skip the fold", () => {
    const { container } = render(
      <ReportsIndex units={[unitOf("center", [1, 2, 3, 4, 5, 6, 29])]} />,
    );
    fireEvent.change(within(container).getByTestId("reports-index-search"), {
      target: { value: "about it" },
    });
    expect(more(container)).toBeNull();
    expect(rowIds(container)).toHaveLength(7);

    const inProgress = render(<ReportsIndex units={[MEYER]} initialReview />);
    expect(more(inProgress.container)).toBeNull();
    expect(rowIds(inProgress.container)).toEqual(["reports-index-row-meyer-2"]);
  });

  it("no fold for one leftover row, a group with no main report, or a kind without a main list", () => {
    for (const unit of [
      unitOf("center", [1, 2, 3, 4]),
      unitOf("institution", [14, 15, 16]),
      unitOf("everyone", [8, 24, 25, 26, 27, 28]),
      unitOf("department", [3, 6, 29, 30]),
    ]) {
      const { container, unmount } = render(<ReportsIndex units={[unit]} />);
      expect(more(container)).toBeNull();
      expect(rowIds(container)).toHaveLength(unit.reports.length);
      unmount();
    }
  });
});

describe("ReportsIndex — search", () => {
  const search = (container: HTMLElement, value: string) =>
    fireEvent.change(within(container).getByTestId("reports-index-search"), { target: { value } });

  it("matches the report name, summary, unit name and number", () => {
    const { container } = render(<ReportsIndex units={ALL} />);
    search(container, "grants");
    expect(rowIds(container)).toEqual(["reports-index-row-meyer-4"]);
    search(container, "co-authorship");
    expect(rowIds(container)).toEqual(["reports-index-row-mentoring-programs-7"]);
    search(container, "meyer");
    expect(rowIds(container)).toHaveLength(4);
    search(container, "#8");
    expect(rowIds(container)).toEqual(["reports-index-row-institution-8"]);
  });

  it("no match → 'No reports match.' with a Clear filters button that restores the list", () => {
    const { container } = render(<ReportsIndex units={ALL} />);
    search(container, "zzz");
    const empty = within(container).getByTestId("reports-index-empty");
    expect(empty.textContent).toContain("No reports match.");
    fireEvent.click(within(empty).getByRole("button", { name: "Clear filters" }));
    expect(rowIds(container)).toHaveLength(6);
    expect((within(container).getByTestId("reports-index-search") as HTMLInputElement).value).toBe(
      "",
    );
  });

  it("no units at all → a plain empty line, no Clear filters", () => {
    const { container } = render(<ReportsIndex units={[]} />);
    const empty = within(container).getByTestId("reports-index-empty");
    expect(empty.textContent).toBe("No reports to show.");
    expect(within(empty).queryByRole("button")).toBeNull();
  });
});

describe("ReportsIndex — scope segments", () => {
  const seg = (container: HTMLElement, k: string) =>
    within(container).queryByTestId(`reports-index-scope-${k}`);

  it("All / Institution-wide / Programs / Centers with report counts; the optional kinds only when present", () => {
    const { container } = render(<ReportsIndex units={ALL} />);
    expect(seg(container, "all")?.textContent).toBe("All 6");
    expect(seg(container, "institution")?.textContent).toBe("Institution-wide 1");
    expect(seg(container, "program")?.textContent).toBe("Programs 1");
    expect(seg(container, "center")?.textContent).toBe("Centers 4");
    expect(seg(container, "department")).toBeNull();
    expect(seg(container, "division")).toBeNull();
    expect(seg(container, "core")).toBeNull();

    fireEvent.click(seg(container, "center")!);
    expect(seg(container, "center")?.getAttribute("aria-pressed")).toBe("true");
    expect(groupNames(container)).toEqual(["Meyer Cancer Center"]);
  });

  it("counts follow the search", () => {
    const { container } = render(<ReportsIndex units={ALL} />);
    fireEvent.change(within(container).getByTestId("reports-index-search"), {
      target: { value: "publications" },
    });
    expect(seg(container, "all")?.textContent).toBe("All 2");
    expect(seg(container, "center")?.textContent).toBe("Centers 1");
    expect(seg(container, "institution")?.textContent).toBe("Institution-wide 0");
  });

  it("scoped viewer (hideUnderAll off): departments show under All", () => {
    const { container } = render(<ReportsIndex units={[...ALL, SURGERY]} />);
    expect(seg(container, "department")?.textContent).toBe("Departments 2");
    expect(groupNames(container)).toContain("Surgery");
  });

  it("global viewer: departments are off under All, shown by their own segment, and reached by search", () => {
    const { container } = render(<ReportsIndex units={[...ALL, SURGERY]} hideUnderAll />);
    expect(groupNames(container)).not.toContain("Surgery");
    expect(seg(container, "all")?.textContent).toBe("All 6");
    expect(seg(container, "department")?.textContent).toBe("Departments 2");

    fireEvent.click(seg(container, "department")!);
    expect(groupNames(container)).toEqual(["Surgery"]);

    fireEvent.click(seg(container, "all")!);
    fireEvent.change(within(container).getByTestId("reports-index-search"), {
      target: { value: "surgery" },
    });
    expect(groupNames(container)).toEqual(["Surgery"]);
  });

  it("global viewer with ONLY departments / divisions / cores: All shows them rather than opening on 'No reports match'", () => {
    const { container } = render(<ReportsIndex units={[SURGERY]} hideUnderAll />);
    expect(within(container).queryByTestId("reports-index-empty")).toBeNull();
    expect(groupNames(container)).toEqual(["Surgery"]);
    expect(seg(container, "all")?.textContent).toBe("All 2");
  });
});

describe("ReportsIndex — In progress (NCI 2A review)", () => {
  it("the pill reads 'In progress · N to review' on report 2 only; the toggle counts and filters to it", () => {
    const { container } = render(<ReportsIndex units={ALL} />);
    const c = within(container);
    expect(c.getByTestId("reports-index-review-pill-meyer").textContent).toBe(
      "In progress · 58 to review",
    );
    expect(
      within(c.getByTestId("reports-index-row-meyer-2")).getByTestId(
        "reports-index-review-pill-meyer",
      ),
    ).toBeTruthy();
    const toggle = c.getByTestId("reports-index-review");
    expect(toggle.textContent).toBe("In progress 1");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(rowIds(container)).toEqual(["reports-index-row-meyer-2"]);
  });

  it("nothing left to review → no pill, toggle reads 0", () => {
    const reviewed: ReportsIndexUnit = {
      ...MEYER,
      perReport: MEYER.perReport.map((p) => (p.n === 2 ? { ...p, toReview: 0 } : p)),
    };
    const { container } = render(<ReportsIndex units={[reviewed]} />);
    expect(within(container).queryByTestId("reports-index-review-pill-meyer")).toBeNull();
    expect(within(container).getByTestId("reports-index-review").textContent).toBe("In progress 0");
  });

  it("no toggle for an NCI 2A report with no data yet (no 'In progress 0' beside 'No data yet')", () => {
    const noImport: ReportsIndexUnit = {
      ...MEYER,
      perReport: MEYER.perReport.map((p) =>
        p.n === 2 ? { n: 2, live: false, lastRefreshedAt: null, reportingCycle: null, toReview: 0 } : p,
      ),
    };
    const { container } = render(<ReportsIndex units={[noImport]} />);
    expect(within(container).queryByTestId("reports-index-review")).toBeNull();
  });

  it("no toggle at all for a viewer with no NCI 2A report", () => {
    const { container } = render(<ReportsIndex units={[INSTITUTION, SURGERY]} />);
    expect(within(container).queryByTestId("reports-index-review")).toBeNull();
  });
});

describe("ReportsIndex — URL params", () => {
  it("starts from the initial filters", () => {
    const { container } = render(
      <ReportsIndex
        units={ALL}
        initialQuery="grants"
        initialScope="center"
        initialReview={false}
      />,
    );
    expect(rowIds(container)).toEqual(["reports-index-row-meyer-4"]);
    expect(
      within(container).getByTestId("reports-index-scope-center").getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("an initial scope with no segment falls back to All", () => {
    const { container } = render(<ReportsIndex units={ALL} initialScope="core" />);
    expect(
      within(container).getByTestId("reports-index-scope-all").getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("mirrors q / scope / review into the URL, keeping ?center=", () => {
    window.history.pushState(null, "", "/edit/reports?center=meyer");
    const { container } = render(<ReportsIndex units={ALL} />);
    fireEvent.change(within(container).getByTestId("reports-index-search"), {
      target: { value: "nci" },
    });
    fireEvent.click(within(container).getByTestId("reports-index-scope-center"));
    fireEvent.click(within(container).getByTestId("reports-index-review"));
    expect(replaceState).toHaveBeenLastCalledWith(
      null,
      "",
      "?center=meyer&q=nci&scope=center&review=1",
    );
    fireEvent.click(within(container).getByTestId("reports-index-scope-all"));
    fireEvent.click(within(container).getByTestId("reports-index-review"));
    fireEvent.change(within(container).getByTestId("reports-index-search"), {
      target: { value: "" },
    });
    expect(replaceState).toHaveBeenLastCalledWith(null, "", "?center=meyer");
  });

  it("parseReportsIndexScope accepts the known segments only", () => {
    expect(parseReportsIndexScope("department")).toBe("department");
    expect(parseReportsIndexScope("bogus")).toBe("all");
    expect(parseReportsIndexScope(undefined)).toBe("all");
  });
});

describe("ReportsIndex — the Cores group's Viewing picker", () => {
  const CORE_REPORTS = [
    report(3, "Publications", "Publications citing the core."),
    report(11, "Core users", "Who used the core."),
  ];
  const coreOption = (code: string, name: string, live11: boolean) => ({
    code,
    name,
    editHref: `/edit/core/${code}`,
    perReport: [
      { n: 3 as const, live: true, lastRefreshedAt: null },
      { n: 11 as const, live: live11, lastRefreshedAt: null },
    ],
  });
  const OPTIONS = [
    coreOption("core-a", "Alpha Imaging Core", true),
    coreOption("core-b", "Beta Sequencing Core", false),
    coreOption("core-c", "Gamma Flow Core", true),
  ];
  // As the page builds it: the group IS the selected core, named "Cores".
  const cores = (selected = OPTIONS[0]): ReportsIndexUnit => ({
    ...selected,
    kind: "core",
    name: "Cores",
    reports: CORE_REPORTS,
    unitOptions: OPTIONS,
  });
  const select = (c: HTMLElement) =>
    within(c).getByTestId("reports-index-core-select") as HTMLSelectElement;

  it("N cores render as ONE group with a Viewing select listing every core", () => {
    const { container } = render(<ReportsIndex units={[MEYER, cores()]} />);
    expect(groupNames(container)).toEqual(["Meyer Cancer Center", "Cores"]);
    expect(container.querySelectorAll("[data-testid='reports-index-group-cores']")).toHaveLength(1);
    const group = within(
      container.querySelector("[data-testid='reports-index-group-cores']") as HTMLElement,
    );
    expect(group.getByLabelText("Viewing")).toBe(select(container));
    expect(Array.from(select(container).options).map((o) => o.textContent)).toEqual([
      "Alpha Imaging Core",
      "Beta Sequencing Core",
      "Gamma Flow Core",
    ]);
    expect(group.getByText("2 reports")).toBeTruthy();
    expect(within(container).getByTestId("reports-index-row-core-a-3").getAttribute("href")).toBe(
      "/edit/reports/publications?center=core-a&kind=core",
    );
  });

  it("picking a core rewrites the row hrefs, the Edit core profile link, liveness and the URL", () => {
    const { container } = render(<ReportsIndex units={[cores()]} />);
    const c = within(container);
    fireEvent.change(select(container), { target: { value: "core-c" } });
    expect(c.getByTestId("reports-index-row-core-c-3").getAttribute("href")).toBe(
      "/edit/reports/publications?center=core-c&kind=core",
    );
    expect(c.getByTestId("reports-index-edit-core-c").getAttribute("href")).toBe(
      "/edit/core/core-c",
    );
    expect(c.getByTestId("reports-index-edit-core-c").textContent).toBe("Edit core profile");
    expect(c.getByTestId("reports-index-row-core-c-11").tagName).toBe("A");
    expect(replaceState).toHaveBeenLastCalledWith(null, "", "?center=core-c&kind=core");

    // Core B has no Core users data yet: that row goes muted.
    fireEvent.change(select(container), { target: { value: "core-b" } });
    expect(c.getByTestId("reports-index-row-core-b-11").tagName).toBe("DIV");
    expect(c.queryByTestId("reports-index-row-core-c-3")).toBeNull();
    // Back to the default core: the URL still names it, not the last pick.
    fireEvent.change(select(container), { target: { value: "core-a" } });
    expect(replaceState).toHaveBeenLastCalledWith(null, "", "?center=core-a&kind=core");
  });

  it("opens on the core the page preselected; the default core leaves a bare URL alone", () => {
    const { container, unmount } = render(<ReportsIndex units={[cores(OPTIONS[1])]} />);
    expect(select(container).value).toBe("core-b");
    expect(within(container).getByTestId("reports-index-row-core-b-3")).toBeTruthy();
    unmount();
    replaceState.mockClear();
    render(<ReportsIndex units={[cores()]} />);
    expect(replaceState).toHaveBeenLastCalledWith(null, "", "/edit/reports");
  });

  it("the no-JS form GETs ?center=<coreId>&kind=core", () => {
    const { container } = render(<ReportsIndex units={[cores()]} />);
    const form = select(container).closest("form")!;
    expect(form.getAttribute("method")).toBe("get");
    expect(form.getAttribute("action")).toBe("/edit/reports");
    expect(select(container).getAttribute("name")).toBe("center");
    expect((form.querySelector("input[name='kind']") as HTMLInputElement).value).toBe("core");
  });

  it("an owner of one core sees its name and no select", () => {
    const only: ReportsIndexUnit = {
      ...OPTIONS[0],
      kind: "core",
      reports: CORE_REPORTS,
      unitOptions: [OPTIONS[0]],
    };
    const { container } = render(<ReportsIndex units={[only]} />);
    expect(groupNames(container)).toEqual(["Alpha Imaging Core"]);
    expect(within(container).queryByTestId("reports-index-core-select")).toBeNull();
    expect(within(container).getByTestId("reports-index-row-core-a-11").getAttribute("href")).toBe(
      "/edit/reports/core-users?center=core-a&kind=core",
    );
  });

  it("a superuser's 'All cores (N)': 3 and 6 hidden, 11–13 linked with center=all, no profile link", () => {
    const ALL = {
      code: "all",
      name: "All cores (3)",
      editHref: "",
      perReport: [{ n: 11 as const, live: true, lastRefreshedAt: null }],
      onlyReports: [11, 12, 13] as const,
    };
    const unit: ReportsIndexUnit = { ...cores(), unitOptions: [ALL, ...OPTIONS] };
    const { container } = render(<ReportsIndex units={[unit]} />);
    const c = within(container);
    expect(Array.from(select(container).options).map((o) => o.textContent)).toEqual([
      "All cores (3)",
      "Alpha Imaging Core",
      "Beta Sequencing Core",
      "Gamma Flow Core",
    ]);
    // The default stays the first core, not All.
    expect(select(container).value).toBe("core-a");
    fireEvent.change(select(container), { target: { value: "all" } });
    expect(c.queryByTestId("reports-index-row-all-3")).toBeNull();
    expect(c.getByTestId("reports-index-row-all-11").getAttribute("href")).toBe(
      "/edit/reports/core-users?center=all&kind=core",
    );
    expect(c.getByText("1 report")).toBeTruthy();
    expect(c.queryByText("Edit core profile")).toBeNull();
    expect(replaceState).toHaveBeenLastCalledWith(null, "", "?center=all&kind=core");
    // Back to one core: report 3 and the profile link return.
    fireEvent.change(select(container), { target: { value: "core-b" } });
    expect(c.getByTestId("reports-index-row-core-b-3")).toBeTruthy();
    expect(c.getByTestId("reports-index-edit-core-b")).toBeTruthy();
  });

  it("search reaches the picked core's name", () => {
    const { container } = render(<ReportsIndex units={[MEYER, cores()]} />);
    fireEvent.change(within(container).getByTestId("reports-index-search"), {
      target: { value: "alpha imaging" },
    });
    expect(groupNames(container)).toEqual(["Cores"]);
  });
});

describe.each([
  ["department", "Departments"],
  ["division", "Divisions"],
  ["center", "Centers"],
] as const)("ReportsIndex — the %s group's Viewing picker (#2856)", (kind, heading) => {
  const REPORTS = [
    report(3, "Publications", "Publications by current members."),
    report(6, "NIH-funded pubs", "NIH-linked."),
  ];
  const option = (code: string, name: string, live6: boolean) => ({
    code,
    name,
    editHref: `/edit/${kind}/${code}`,
    perReport: [
      { n: 3 as const, live: true, lastRefreshedAt: null },
      { n: 6 as const, live: live6, lastRefreshedAt: null },
    ],
  });
  const OPTIONS = [
    option("u-a", "Anesthesiology", true),
    option("u-b", "Biochemistry", false),
    option("u-c", "Cardiology", true),
  ];
  const group = (selected = OPTIONS[0]): ReportsIndexUnit => ({
    ...selected,
    kind,
    name: heading,
    reports: REPORTS,
    unitOptions: OPTIONS,
  });
  const testId = `reports-index-${kind}-select`;
  const select = (c: HTMLElement) => within(c).getByTestId(testId) as HTMLSelectElement;
  // Centers carry no `&kind=` on report links (bookmark compatibility).
  const href = (slug: string, code: string) =>
    kind === "center"
      ? `/edit/reports/${slug}?center=${code}`
      : `/edit/reports/${slug}?center=${code}&kind=${kind}`;

  it(`N units render as ONE group with a Viewing select listing every unit`, () => {
    const { container } = render(<ReportsIndex units={[INSTITUTION, group()]} />);
    expect(groupNames(container)).toEqual(["Institution-wide", heading]);
    const sections = container.querySelectorAll(`[data-testid='reports-index-group-${kind}s']`);
    expect(sections).toHaveLength(1);
    expect(within(sections[0] as HTMLElement).getByLabelText("Viewing")).toBe(select(container));
    expect(Array.from(select(container).options).map((o) => o.textContent)).toEqual([
      "Anesthesiology",
      "Biochemistry",
      "Cardiology",
    ]);
    expect(rowIds(container)).toEqual([
      "reports-index-row-institution-8",
      "reports-index-row-u-a-3",
      "reports-index-row-u-a-6",
    ]);
  });

  it("picking a unit rewrites the row hrefs, the Edit profile link, liveness and the URL", () => {
    const { container } = render(<ReportsIndex units={[group()]} />);
    const c = within(container);
    fireEvent.change(select(container), { target: { value: "u-c" } });
    expect(c.getByTestId("reports-index-row-u-c-3").getAttribute("href")).toBe(
      href("publications", "u-c"),
    );
    expect(c.getByTestId("reports-index-edit-u-c").getAttribute("href")).toBe(`/edit/${kind}/u-c`);
    expect(c.getByTestId("reports-index-edit-u-c").textContent).toBe(`Edit ${kind} profile`);
    expect(replaceState).toHaveBeenLastCalledWith(null, "", `?center=u-c&kind=${kind}`);
    // Biochemistry has no NIH-funded data yet: that row goes muted.
    fireEvent.change(select(container), { target: { value: "u-b" } });
    expect(c.getByTestId("reports-index-row-u-b-6").tagName).toBe("DIV");
    expect(c.queryByTestId("reports-index-row-u-c-3")).toBeNull();
  });

  it("opens on the unit the page preselected; the default leaves a bare URL alone", () => {
    const { container, unmount } = render(<ReportsIndex units={[group(OPTIONS[2])]} />);
    expect(select(container).value).toBe("u-c");
    expect(within(container).getByTestId("reports-index-row-u-c-6").getAttribute("href")).toBe(
      href("nih-funded-pubs", "u-c"),
    );
    unmount();
    replaceState.mockClear();
    render(<ReportsIndex units={[group()]} />);
    expect(replaceState).toHaveBeenLastCalledWith(null, "", "/edit/reports");
  });

  it("the no-JS form GETs ?center=<code>&kind=<kind>", () => {
    const { container } = render(<ReportsIndex units={[group()]} />);
    const form = select(container).closest("form")!;
    expect(form.getAttribute("method")).toBe("get");
    expect(form.getAttribute("action")).toBe("/edit/reports");
    expect(select(container).getAttribute("name")).toBe("center");
    expect((form.querySelector("input[name='kind']") as HTMLInputElement).value).toBe(kind);
  });

  it("a viewer with one unit of the kind sees its name and no select", () => {
    const only: ReportsIndexUnit = {
      ...OPTIONS[0],
      kind,
      reports: REPORTS,
      unitOptions: [OPTIONS[0]],
    };
    const { container } = render(<ReportsIndex units={[only]} />);
    expect(groupNames(container)).toEqual(["Anesthesiology"]);
    expect(within(container).queryByTestId(testId)).toBeNull();
    expect(within(container).getByTestId("reports-index-edit-u-a").textContent).toBe(
      `Edit ${kind} profile`,
    );
  });
});

describe("ReportsIndex — several per-kind pickers", () => {
  const unitOf = (kind: "department" | "division", code: string, name: string) => ({
    code,
    name,
    editHref: `/edit/${kind}/${code}`,
    perReport: [{ n: 3 as const, live: true, lastRefreshedAt: null }],
  });
  const REPORTS = [report(3, "Publications", "Publications by current members.")];
  const DEPTS = [unitOf("department", "d-1", "Dept One"), unitOf("department", "d-2", "Dept Two")];
  const DIVS = [unitOf("division", "v-1", "Div One"), unitOf("division", "v-2", "Div Two")];
  const units: ReportsIndexUnit[] = [
    { ...DEPTS[0], kind: "department", name: "Departments", reports: REPORTS, unitOptions: DEPTS },
    { ...DIVS[0], kind: "division", name: "Divisions", reports: REPORTS, unitOptions: DIVS },
  ];

  it("each group picks independently; the URL names the last pick", () => {
    const { container } = render(<ReportsIndex units={units} />);
    const c = within(container);
    fireEvent.change(c.getByTestId("reports-index-department-select"), {
      target: { value: "d-2" },
    });
    expect(replaceState).toHaveBeenLastCalledWith(null, "", "?center=d-2&kind=department");
    fireEvent.change(c.getByTestId("reports-index-division-select"), {
      target: { value: "v-2" },
    });
    expect(replaceState).toHaveBeenLastCalledWith(null, "", "?center=v-2&kind=division");
    // The department pick stays put.
    expect(c.getByTestId("reports-index-row-d-2-3")).toBeTruthy();
    expect(c.getByTestId("reports-index-row-v-2-3")).toBeTruthy();
  });
});

describe("dataLabel", () => {
  it("covers every state", () => {
    expect(dataLabel(3, undefined)).toBe("No data yet");
    expect(dataLabel(1, { n: 1, live: false, lastRefreshedAt: "2026-09-20T16:00:00.000Z" })).toBe(
      "No data yet",
    );
    expect(dataLabel(1, { n: 1, live: true, lastRefreshedAt: null })).toBe("Snapshot");
    expect(dataLabel(2, { n: 2, live: true, lastRefreshedAt: null, reportingCycle: null })).toBe(
      "Live data",
    );
    expect(dataLabel(9, { n: 9, live: true, lastRefreshedAt: null })).toBe("Live data");
  });
});
