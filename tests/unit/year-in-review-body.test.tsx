/**
 * Report 29's page: the Count switch, the year-by-year table's links, the papers
 * of people who have left first, and the notes that say what is missing. Every
 * person here is invented.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";

const h = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock("@/lib/db", () => ({ db: { read: {}, write: {} } }));
vi.mock("@/lib/edit/year-in-review-report", async (orig) => ({
  ...(await orig<typeof import("@/lib/edit/year-in-review-report")>()),
  loadYearInReview: h.load,
}));

import { renderYearInReviewReport } from "@/components/edit/reports/year-in-review-body";

const ada = { cwid: "aaa1001", name: "Ada Lovelace" };
const grace = { cwid: "bbb2002", name: "Grace Hopper", left: 2024 };
const paper = (pmid: string, people: object[]) => ({
  pmid,
  title: `Paper ${pmid}`,
  journal: "J",
  people,
});
const Y = new Date().getUTCFullYear() - 1;

const page = (o: object = {}) => ({
  count: "then",
  hasSwitch: true,
  undated: 0,
  formerMissing: [],
  byYear: [Y - 1, Y].map((year) => ({
    year,
    faculty: 2,
    publications: 3,
    highImpact: 0,
    awards: 0,
    nih: 10,
    press: 0,
    newsroom: 0,
  })),
  selected: {
    year: Y,
    faculty: [ada],
    leftYearBefore: 1,
    publications: [paper("1", [ada, grace]), paper("SCOPUS:2", [grace])],
    topJournals: [],
    highImpact: [],
    awards: [],
    sponsors: [],
    nih: { fiscalYear: Y, total: 10, awards: [], loaded: true },
    press: [],
    topOutlets: [],
    newsroom: [],
    undated: [],
    pendingMentions: 0,
  },
  ...o,
});

async function show(data: object, sp: Record<string, string> = {}, kind = "department") {
  h.load.mockResolvedValue(data);
  const r = await renderYearInReviewReport({
    code: "D1",
    kind,
    ctx: { unit: { name: "Alchemy" } },
    searchParams: { year: String(Y), ...sp },
  } as never);
  render(<>{r.main}</>);
}

describe("Year in review page", () => {
  beforeEach(() => vi.clearAllMocks());

  it("opens on the faculty of the time; each table number opens its list in its year", async () => {
    await show(page(), { open: "publications" });
    expect(h.load).toHaveBeenCalledWith("department", "D1", Y, "then");
    const count = within(screen.getByTestId("yir-count"));
    expect(count.getByText("Faculty at the time").getAttribute("aria-current")).toBe("true");
    expect(count.getByText("Current faculty").getAttribute("href")).toContain("count=now");
    expect(screen.getByLabelText(`Publications, ${Y - 1}: 3`).getAttribute("href")).toBe(
      `?center=D1&kind=department&year=${Y - 1}&open=publications#yir-publications`,
    );
    expect(screen.getByTestId("yir-publications").querySelector("details")!.open).toBe(true);
    expect(screen.getByTestId("yir-awards").querySelector("details")!.open).toBe(false);
  });

  it("lists papers only by people who left first, says when they left, and links only PubMed ids", async () => {
    await show(page());
    const t = screen.getByTestId("yir-publications");
    expect(t.textContent).toContain("Only by people who have since left (1)");
    expect(t.textContent!.indexOf("Paper SCOPUS:2")).toBeLessThan(
      t.textContent!.indexOf("Paper 1"),
    );
    expect(t.textContent).toContain("Grace Hopper (bbb2002), left 2024");
    expect([...t.querySelectorAll("li a")].map((a) => a.getAttribute("href"))).toEqual([
      "https://pubmed.ncbi.nlm.nih.gov/1/",
    ]);
    expect(t.textContent).toContain("Paper 1, J");
    expect(screen.getByTestId("yir-who").textContent).toContain(
      "the 1 whose appointment ended the year before",
    );
  });

  it("says what is missing: papers not loaded, people without dates, a division's leavers", async () => {
    await show(page({ undated: 2, formerMissing: ["papers", "NIH funding"] }), {}, "division");
    expect(screen.getByTestId("yir-former-missing").textContent).toContain("left: papers, NIH funding.");
    expect(screen.getByTestId("yir-undated-people").textContent).toContain(
      "2 on today’s roster have",
    );
    expect(screen.getByTestId("yir-division-note")).toBeTruthy();
  });

  it("a title that ends its own sentence takes no comma before the journal", async () => {
    const p = page();
    p.selected.publications = [{ ...paper("3", [ada]), title: "A full stop." }];
    await show(p);
    expect(screen.getByTestId("yir-publications").textContent).toContain("A full stop. J");
  });

  it("top-tier papers and journals by count are separate tiles, each with its own number", async () => {
    const p = page();
    Object.assign(p.selected, {
      highImpact: [{ ...paper("1", [ada]), journal: "Nature" }],
      topJournals: [
        { journal: "Alchemy Today", count: 13 },
        { journal: "Nature", count: 1 },
      ],
    });
    await show(p);
    expect(screen.getByTestId("yir-journals-value").textContent).toBe("1");
    expect(screen.getByTestId("yir-journals").textContent).not.toContain("Alchemy Today");
    expect(screen.getByTestId("yir-all-journals-value").textContent).toBe("2");
    expect(screen.getByTestId("yir-all-journals").textContent).toContain("Alchemy Today: 13");
    expect(screen.getByTestId("yir-all-journals-sentence").textContent).toContain(
      "most often in Alchemy Today (13 papers) and Nature (1 paper).",
    );
  });

  it("current faculty carries no note about people who left; a unit with no dates has no switch", async () => {
    await show(page({ count: "now", hasSwitch: false }), { count: "now" });
    expect(screen.queryByTestId("yir-count")).toBeNull();
    expect(screen.getByTestId("yir-press").textContent).not.toContain("have left");
    expect(screen.getByTestId("yir-who").textContent).toContain(
      "current full-time and part-time faculty",
    );
  });
});
