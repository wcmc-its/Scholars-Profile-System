/**
 * The three core-only report bodies render (reports 11–13): headline, tabs
 * that keep the core addressed (`center=<coreId>&kind=core`), the table /
 * bars, and report 13's non-NIH note. The download is the header's
 * (`ReportRender.aside`), not the view's: report 11's link, or over
 * `SCHOLAR_EXPORT_CAP` the refusal note with NO link. Report 11's full
 * body is rendered once with its loaders mocked, to pin the rail's hidden core
 * inputs. Assertions are scoped to the rendered container, never
 * `document.body`. Fixture data is invented.
 */
import { cleanup, render, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  pmids: vi.fn(),
  load: vi.fn(),
  role: vi.fn(async () => null),
  scholars: vi.fn(async () => []),
}));

vi.mock("@/lib/db", () => ({
  db: {
    read: { unitAdmin: { findUnique: h.role }, scholar: { findMany: h.scholars } },
    write: {},
  },
  prisma: {},
}));
vi.mock("@/lib/edit/core-report-common", async (orig) => ({
  ...(await orig<typeof import("@/lib/edit/core-report-common")>()),
  loadCoreConfirmedPmids: h.pmids,
}));
vi.mock("@/lib/edit/core-users-report", async (orig) => ({
  ...(await orig<typeof import("@/lib/edit/core-users-report")>()),
  loadCoreUsersReport: h.load,
}));

import { CoreGrantsView } from "@/components/edit/reports/core-grants-body";
import { CoreOutputView } from "@/components/edit/reports/core-output-over-time-body";
import {
  CoreUsersDownload,
  CoreUsersView,
  renderCoreUsersReport,
} from "@/components/edit/reports/core-users-body";
import { buildCoreOutput, parseCoreOutputParams } from "@/lib/edit/core-output-report";
import { filterAwards, parseCoreGrantsParams, type AwardRow } from "@/lib/edit/core-grants-report";
import {
  buildCoreUsers,
  parseCoreUsersParams,
  type CoreAuthorship,
} from "@/lib/edit/core-users-report";
import type { UnitReportProps } from "@/components/edit/reports/report-registry";

afterEach(cleanup);

const CORE = "14";

function authorships(n: number): CoreAuthorship[] {
  return Array.from({ length: n }, (_, i) => ({
    cwid: `u${i}`,
    name: `User ${i}`,
    deptCode: "MED",
    department: "Medicine",
    roleCategory: "full_time_faculty",
    pmid: String(i),
    year: 2024,
  }));
}

function users(n: number, clients: string[] = []) {
  return buildCoreUsers(authorships(n), {
    whoMatch: null,
    clientCwids: new Set(clients),
    params: { client: "any", minPapers: 0, from: null, to: null },
  });
}

describe("report 11 — CoreUsersView", () => {
  const BASE = "/edit/reports/core-users";

  it("lists people with the known-client marker; the download is the header's, not the view's", () => {
    const { container } = render(
      <CoreUsersView
        coreId={CORE}
        basePath={BASE}
        params={parseCoreUsersParams(new URLSearchParams())}
        result={users(2, ["u1"])}
        totalConfirmed={2}
      />,
    );
    const view = within(container);
    const table = view.getByTestId("core-users-table");
    expect(within(table).getAllByRole("row")).toHaveLength(3);
    expect(within(table).getAllByTestId("core-users-known-client")).toHaveLength(1);
    expect(view.queryByTestId("core-users-download")).toBeNull();
    expect(view.queryByTestId("core-users-download-note")).toBeNull();
    expect(view.getByTestId("core-users-view-departments").getAttribute("href")).toBe(
      `${BASE}?center=14&kind=core&view=departments`,
    );
  });

  it("below lg: stacked cards carry papers + active years; the table is desktop-only", () => {
    const { container } = render(
      <CoreUsersView
        coreId={CORE}
        basePath={BASE}
        params={parseCoreUsersParams(new URLSearchParams())}
        result={users(2, ["u1"])}
        totalConfirmed={2}
      />,
    );
    const view = within(container);
    const cards = view.getByTestId("core-users-cards");
    expect(cards.className).toContain("lg:hidden");
    expect(view.getByTestId("core-users-table").parentElement!.className).toContain("hidden");
    const items = within(cards).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(items[0].textContent).toMatch(/\d+ papers?/);
    expect(cards.textContent).toContain("Known client");
  });

  it("header download: a link scoped to the core, with the sheets it holds", () => {
    const { container } = render(
      <CoreUsersDownload
        coreId={CORE}
        params={parseCoreUsersParams(new URLSearchParams())}
        people={2}
      />,
    );
    const view = within(container);
    const link = view.getByTestId("core-users-download");
    expect(link.getAttribute("href")).toBe("/api/edit/reports/core-users?center=14&kind=core");
    expect(link.textContent).toBe("Download .xlsx");
    expect(view.getByTestId("core-users-download-note").textContent).toBe(
      "Includes the Criteria, People and Departments sheets.",
    );
  });

  it("header download over the scholar-list cap: no link, the amber note says why", () => {
    const { container } = render(
      <CoreUsersDownload
        coreId={CORE}
        params={parseCoreUsersParams(new URLSearchParams())}
        people={51}
      />,
    );
    const view = within(container);
    expect(view.queryByTestId("core-users-download")).toBeNull();
    const note = view.getByTestId("core-users-download-note");
    expect(note.textContent).toMatch(/51 people match.*50 or fewer/);
    expect(note.className).toContain("text-apollo-amber");
  });

  it("Email these users: hidden without a contact count (not an owner)", () => {
    const { container } = render(
      <CoreUsersView
        coreId={CORE}
        basePath={BASE}
        params={parseCoreUsersParams(new URLSearchParams())}
        result={users(2)}
        totalConfirmed={2}
      />,
    );
    expect(within(container).queryByTestId("core-users-contact-button")).toBeNull();
    expect(within(container).queryByTestId("core-users-contact-note")).toBeNull();
  });

  it("Email these users: a button carrying the count but no address, under the cap", () => {
    const { container } = render(
      <CoreUsersView
        coreId={CORE}
        basePath={BASE}
        params={parseCoreUsersParams(new URLSearchParams("client=yes"))}
        result={users(3)}
        totalConfirmed={3}
        contactCount={2}
      />,
    );
    const contact = within(container).getByTestId("core-users-contact");
    expect(within(contact).getByTestId("core-users-contact-button").textContent).toContain(
      "Email these users",
    );
    expect(contact.textContent).toContain("Copies the 2 addresses");
    expect(container.innerHTML).not.toContain("@");
  });

  it("Email these users: above CORE_CONTACT_CAP the note replaces the button", () => {
    const { container } = render(
      <CoreUsersView
        coreId={CORE}
        basePath={BASE}
        params={parseCoreUsersParams(new URLSearchParams())}
        result={users(250)}
        totalConfirmed={250}
        contactCount={201}
      />,
    );
    const view = within(container);
    expect(view.queryByTestId("core-users-contact-button")).toBeNull();
    expect(view.getByTestId("core-users-contact-note").textContent).toMatch(
      /201 people.*200 or fewer/,
    );
  });

  it("filter chips: one per narrowing filter, each removing only itself", () => {
    const params = parseCoreUsersParams(
      new URLSearchParams(
        "type=full_time_faculty&unit=dept:MED&client=yes&minp=2&from=2022&view=departments",
      ),
    );
    const { container } = render(
      <CoreUsersView
        coreId={CORE}
        basePath={BASE}
        params={params}
        result={users(2)}
        totalConfirmed={2}
      />,
    );
    const items = within(within(container).getByTestId("core-users-chips")).getAllByRole(
      "listitem",
    );
    expect(items.map((li) => li.textContent)).toEqual([
      "Person type:Full-time faculty",
      "Department:Medicine",
      "Known client:Known clients",
      "Confirmed papers:2+ papers",
      "Published:2022 onward",
    ]);
    const removed = items.map((li) => {
      const q = new URL(li.querySelector("a")!.getAttribute("href")!, "http://x").searchParams;
      return ["type", "unit", "client", "minp", "from"].filter((k) => q.has(k)).join(",");
    });
    expect(removed).toEqual([
      "unit,client,minp,from",
      "type,client,minp,from",
      "type,unit,minp,from",
      "type,unit,client,from",
      "type,unit,client,minp",
    ]);
    // The core and the tab stay addressed on every remove link.
    for (const li of items) {
      const q = new URL(li.querySelector("a")!.getAttribute("href")!, "http://x").searchParams;
      expect([q.get("center"), q.get("kind"), q.get("view")]).toEqual([
        CORE,
        "core",
        "departments",
      ]);
    }
  });

  it("filter chips: none when nothing narrows", () => {
    const { container } = render(
      <CoreUsersView
        coreId={CORE}
        basePath={BASE}
        params={parseCoreUsersParams(new URLSearchParams())}
        result={users(2)}
        totalConfirmed={2}
      />,
    );
    expect(within(container).queryByTestId("core-users-chips")).toBeNull();
  });

  it("Departments tab shows the roll-up bars", () => {
    const { container } = render(
      <CoreUsersView
        coreId={CORE}
        basePath={BASE}
        params={parseCoreUsersParams(new URLSearchParams("view=departments"))}
        result={users(3)}
        totalConfirmed={3}
      />,
    );
    const bars = within(container).getByTestId("core-users-departments");
    expect(bars.textContent).toContain("Medicine");
    expect(bars.textContent).toContain("3 · 3");
  });

  it("the full body's rail keeps the core addressed on submit", async () => {
    h.pmids.mockResolvedValue(["0", "1"]);
    h.load.mockResolvedValue(users(2));
    const out = await renderCoreUsersReport({
      n: "11",
      code: CORE,
      kind: "core",
      ctx: { unit: { name: "Research Informatics" } },
      session: {} as UnitReportProps["session"],
      searchParams: { center: CORE, kind: "core" },
      basePath: BASE,
    });
    const { container } = render(<>{out.main}</>);
    const form = within(container).getAllByTestId("core-users-filters")[0] as HTMLFormElement;
    expect((form.elements.namedItem("center") as HTMLInputElement).value).toBe(CORE);
    expect((form.elements.namedItem("kind") as HTMLInputElement).value).toBe("core");
    // The download is returned for the header (`aside`), and is not in the body.
    expect(within(container).queryByTestId("core-users-download")).toBeNull();
    const aside = render(<div>{out.aside}</div>);
    expect(
      within(aside.container).getByTestId("core-users-download").getAttribute("href"),
    ).toBe("/api/edit/reports/core-users?center=14&kind=core");
  });
});

describe("report 12 — CoreOutputView", () => {
  const NOW = new Date("2026-09-28T12:00:00Z");
  const params = parseCoreOutputParams(new URLSearchParams("from=2025&to=2026"), NOW);
  const result = buildCoreOutput(
    [
      { pmid: "1", title: "Paper one", journal: "J", year: 2025, dateAdded: null, evidence: "ack" },
      {
        pmid: "2",
        title: "Paper two",
        journal: "J",
        year: 2026,
        dateAdded: null,
        evidence: "manual",
      },
    ],
    params,
  );

  it("one bar per year, the current year tagged YTD, each opening to its papers", () => {
    const { container } = render(
      <CoreOutputView
        coreId={CORE}
        basePath="/edit/reports/core-output-over-time"
        params={params}
        result={result}
        now={NOW}
      />,
    );
    const bars = within(container).getByTestId("core-output-years");
    const items = within(bars)
      .getAllByRole("listitem")
      .filter((li) => li.querySelector("details"));
    expect(items).toHaveLength(2);
    expect(items[1].textContent).toContain("YTD");
    expect(items[1].textContent).toContain("Paper two");
    expect(items[1].textContent).toContain("Manually added");
    // The download is the header's (`ReportRender.aside`), not the view's.
    expect(within(container).queryByTestId("core-output-download")).toBeNull();
  });

  it("filter chips: the year window is grey at its default, removable back to it once narrowed", () => {
    const BASE = "/edit/reports/core-output-over-time";
    const at = (qs: string) =>
      within(
        within(
          render(
            <CoreOutputView
              coreId={CORE}
              basePath={BASE}
              params={parseCoreOutputParams(new URLSearchParams(qs), NOW)}
              result={result}
              now={NOW}
            />,
          ).container,
        ).getByTestId("core-output-chips"),
      ).getAllByRole("listitem");
    const dflt = at("");
    expect(dflt.map((li) => li.textContent)).toEqual(["Published:2018 or later"]);
    expect(dflt[0].querySelector("a")).toBeNull();
    cleanup();
    const narrowed = at("basis=added&from=2020&to=2024&evid=ack&evid=manual");
    expect(narrowed.map((li) => li.textContent)).toEqual([
      "Added to PubMed:2020 to 2024",
      "Evidence:Acknowledgment; Manually added",
    ]);
    const hrefs = narrowed.map((li) => li.querySelector("a")!.getAttribute("href"));
    expect(hrefs).toEqual([
      `${BASE}?center=14&kind=core&basis=added&from=2018&to=2026&evid=ack&evid=manual`,
      `${BASE}?center=14&kind=core&basis=added&from=2020&to=2024`,
    ]);
  });

  it("Publications tab lists the papers", () => {
    const { container } = render(
      <CoreOutputView
        coreId={CORE}
        basePath="/edit/reports/core-output-over-time"
        params={{ ...params, view: "publications" }}
        result={result}
        now={NOW}
      />,
    );
    expect(
      within(within(container).getByTestId("core-output-table")).getAllByRole("row"),
    ).toHaveLength(3);
  });

  it("Publications tab below lg: stacked cards carry year + evidence", () => {
    const { container } = render(
      <CoreOutputView
        coreId={CORE}
        basePath="/edit/reports/core-output-over-time"
        params={{ ...params, view: "publications" }}
        result={result}
        now={NOW}
      />,
    );
    const cards = within(container).getByTestId("core-output-cards");
    expect(cards.className).toContain("lg:hidden");
    const items = within(cards).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    const p = result.publications[0];
    expect(items[0].textContent).toContain(String(p.basisYear));
  });
});

describe("report 13 — CoreGrantsView", () => {
  const award: AwardRow = {
    key: "TR002384",
    awardNumber: "UL1TR002384",
    title: "Clinical and Translational Science Center",
    piCwid: "pi0001",
    piName: "Pat PI",
    funder: "NIH",
    mechanism: "UL1",
    start: "2019-07-01",
    end: "2029-06-30",
    active: true,
    papers: 24,
  };

  it("one row per award with the non-NIH note under the headline", () => {
    const { container } = render(
      <CoreGrantsView
        coreId={CORE}
        basePath="/edit/reports/core-grants"
        params={parseCoreGrantsParams(new URLSearchParams())}
        result={filterAwards([award], parseCoreGrantsParams(new URLSearchParams()))}
      />,
    );
    const view = within(container);
    expect(view.getAllByTestId("core-grants-row")).toHaveLength(1);
    expect(view.getByTestId("core-grants-row").textContent).toContain("Pat PI");
    expect(view.getByTestId("core-grants-nih-note").textContent).toBe(
      "Only NIH grants held by Weill Cornell investigators can be linked to papers. Other funding won't appear here.",
    );
    expect(view.getByTestId("core-grants-view-funders").getAttribute("href")).toBe(
      "/edit/reports/core-grants?center=14&kind=core&view=funders",
    );
  });

  it("filter chips: the default status narrows (removable to any time); funders join in one chip", () => {
    const BASE = "/edit/reports/core-grants";
    const chipsAt = (qs: string) => {
      const params = parseCoreGrantsParams(new URLSearchParams(qs));
      const { container } = render(
        <CoreGrantsView
          coreId={CORE}
          basePath={BASE}
          params={params}
          result={filterAwards([award], params)}
        />,
      );
      return within(container).queryByTestId("core-grants-chips");
    };
    const dflt = within(chipsAt("")!).getAllByRole("listitem");
    expect(dflt.map((li) => li.textContent)).toEqual(["Status:Active today"]);
    expect(dflt[0].querySelector("a")!.getAttribute("href")).toBe(
      `${BASE}?center=14&kind=core&status=any`,
    );
    cleanup();
    expect(chipsAt("status=any")).toBeNull();
    cleanup();
    const items = within(
      chipsAt("status=any&funder=NIH&funder=NSF&mech=UL1&view=funders")!,
    ).getAllByRole("listitem");
    expect(items.map((li) => li.textContent)).toEqual(["Funders:NIH; NSF", "Mechanism:UL1"]);
    expect(items.map((li) => li.querySelector("a")!.getAttribute("href"))).toEqual([
      `${BASE}?center=14&kind=core&status=any&mech=UL1&view=funders`,
      `${BASE}?center=14&kind=core&status=any&funder=NIH&funder=NSF&view=funders`,
    ]);
  });

  it("below lg: stacked cards keep period, status and papers on screen", () => {
    const { container } = render(
      <CoreGrantsView
        coreId={CORE}
        basePath="/edit/reports/core-grants"
        params={parseCoreGrantsParams(new URLSearchParams())}
        result={filterAwards([award], parseCoreGrantsParams(new URLSearchParams()))}
      />,
    );
    const view = within(container);
    const cards = view.getByTestId("core-grants-cards");
    expect(cards.className).toContain("lg:hidden");
    expect(view.getByTestId("core-grants-table").parentElement!.className).toContain("hidden");
    const card = within(cards).getByRole("listitem");
    expect(card.textContent).toContain("Pat PI");
    expect(card.textContent).toContain("Active");
    expect(card.textContent).toContain("24 papers");
  });
});
