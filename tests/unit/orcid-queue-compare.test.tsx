/**
 * `ORCID_COMPARE_VIEW` on the ORCID queue (`/edit/orcid-queue`): the four-label
 * evidence scale and the one-candidate compare card.
 *
 *   - Labels: a rename over the same stored bands. Strong covers email verified
 *     and strong, Moderate covers shared papers and moderate, Weak splits into
 *     Thin and Conflicting. The Confidence filter offers one option per label
 *     and still filters on stored bands. Off (the default), every name is
 *     today's.
 *   - Compare card: a scholar with exactly one open candidate iD and no iD on
 *     file gets the side-by-side card (What we know beside the candidate,
 *     Scored rows, Context, Where it came from, the five-way works bar). Two
 *     candidates, an iD on file, or the flag off: today's card. A unit
 *     administrator gets the same card. C / X / Z work as before.
 *
 * Fixture people and iDs are invented.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), replace: vi.fn() }),
}));

import { OrcidQueue } from "@/components/edit/orcid-queue";
import { OrcidQueueGuide } from "@/components/edit/queue-guides";
import {
  bandLabel,
  EMPTY_ORCID_QUEUE_FILTER,
  isOrcidCompareViewEnabled,
  ORCID_QUEUE_BANDS,
  tierLabel,
  type OrcidCompareFacts,
  type OrcidEvidenceDetail,
  type OrcidQueueCard,
  type OrcidQueueRow,
  type OrcidQueueSummary,
} from "@/lib/edit/orcid-queue";

const ORCID = "0000-0002-1825-0097";
const OTHER = "0000-0000-0000-001X";

const DETAIL: OrcidEvidenceDetail = {
  names: {
    orcid: { credit: null, given: "Mara", family: "Quill", other: ["Mara T. Quill"] },
    givenAgrees: true,
    surnameRule: "same",
  },
  institutions: [
    {
      orcid: { name: "Example Medical College", kind: "employment", start: 2019, end: null },
      ours: { name: "Example Medical College", source: "wcm" },
    },
    {
      orcid: { name: "Example State University", kind: "education", start: 2008, end: 2012 },
      ours: { name: "Example State University", source: "education" },
    },
  ],
  institutionEmail: null,
  email: null,
  shared: [
    { pmid: "101", doi: "10.1/a", title: "A shared paper", year: 2020, journal: "J Example" },
    { pmid: "102", doi: null, title: "Another shared paper", year: 2019, journal: null },
  ],
  byline: {
    papers: [
      { pmid: "101", doi: "10.1/a", title: "A shared paper", year: 2020, journal: "J Example" },
    ],
    total: 1,
    rejected: 0,
    otherHolders: [],
    otherIds: [],
  },
  competitors: { cwids: [], orcids: [] },
  sources: ["orcid_works", "rpm_inferred"],
  worksDropped: 0,
  workStatus: {
    counts: { pending: 1, rejected: 1, not_retrieved: 1, not_in_pubmed: 2 },
    unknown: 0,
    reciterRead: true,
    acceptedInReciter: 0,
    resolvedByDoi: 0,
    resolvedByTitle: 0,
  },
};

const ROW: OrcidQueueRow = {
  cwid: "mq0001",
  orcid: ORCID,
  band: "strong",
  state: "queue",
  instMatch: true,
  historyMatch: true,
  emailVerified: false,
  nameAgrees: true,
  shared: 7,
  competitor: false,
  competitors: [],
  competitorOrcids: [],
  worksTotal: 12,
  newWorks: 5,
  newWorksSample: [
    {
      title: "A pending paper",
      year: 2025,
      doi: "10.9/p",
      pmid: "901",
      source: "Crossref",
      status: "pending",
    },
    {
      title: "A rejected paper",
      year: 2024,
      doi: null,
      pmid: "902",
      source: null,
      status: "rejected",
    },
    {
      title: "A paper PubMed lacks",
      year: 2023,
      doi: "10.9/n",
      pmid: null,
      source: null,
      status: "not_in_pubmed",
    },
    {
      title: "A paper never retrieved",
      year: 2022,
      doi: null,
      pmid: "903",
      source: null,
      status: "not_retrieved",
    },
  ],
  sources: ["orcid_works", "rpm_inferred"],
  detail: DETAIL,
  onFileOrcid: null,
  autoConfirmed: false,
};

const FACTS: OrcidCompareFacts = {
  since: 2019,
  earlier: ["Example State University", "Example Clinic"],
  degrees: [
    { degree: "MD", institution: "Example State University", year: 2008 },
    { degree: "PhD", institution: "Example State University", year: 2012 },
  ],
  pubYears: [2009, 2026],
  sharedConfirmed: 7,
  firstQueuedAt: "2026-09-01T12:00:00.000Z",
  scoredAt: "2026-11-29T12:00:00.000Z",
};

const CARD = (
  over: Partial<OrcidQueueCard> = {},
  rows: OrcidQueueRow[] = [ROW],
): OrcidQueueCard => ({
  cwid: "mq0001",
  slug: "mara-quill",
  name: "Mara Quill, MD",
  scholarNames: ["Mara T Quill", "Mara Quill"],
  title: "Professor of Medicine",
  department: "Medicine",
  onFile: null,
  reciterTotal: 20,
  candidates: rows.map((r) => ({ ...r, cwid: over.cwid ?? r.cwid })),
  ruledOut: [],
  facts: FACTS,
  ...over,
});

const summaryOf = (
  c: OrcidQueueCard,
  over: Partial<OrcidQueueSummary> = {},
): OrcidQueueSummary => ({
  cwid: c.cwid,
  name: c.name,
  surname: c.name.split(",")[0]!.split(" ").pop()!.toLowerCase(),
  department: c.department,
  candidates: c.candidates.map(
    ({ orcid, band, shared, worksTotal, nameAgrees, competitor, sources }) => ({
      orcid,
      band,
      shared,
      worksTotal,
      nameAgrees,
      competitor,
      sources,
    }),
  ),
  conflict: c.candidates.some((r) => r.state === "conflict"),
  autoConfirmed: c.candidates.some((r) => r.autoConfirmed),
  firstQueuedAt: null,
  lastQueuedAt: null,
  decisions: null,
  ...over,
});

type FetchCall = [string, RequestInit | undefined];

/** Renders the queue over `cards`: GET serves the card, POST succeeds. */
function mount(
  cards: OrcidQueueCard[],
  opts: {
    compare?: boolean;
    readOnly?: boolean;
    scoped?: boolean;
    pmBaseUrl?: string | null;
    summaries?: OrcidQueueSummary[];
  } = {},
) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      const body = JSON.parse(init.body as string) as {
        items?: Array<{ cwid: string }>;
        pairs?: Array<{ cwid: string; orcid: string }>;
      };
      if (url.endsWith("/undo"))
        return Response.json({ results: body.items!.map((i) => ({ cwid: i.cwid, ok: true })) });
      if (url.endsWith("/bulk-confirm"))
        return Response.json({ results: body.pairs!.map((p) => ({ ...p, ok: true })) });
      return Response.json({ ok: true });
    }
    const cwid = new URL(url, "http://x").searchParams.get("cwid");
    const c = cards.find((x) => x.cwid === cwid);
    return c ? Response.json(c) : new Response(null, { status: 404 });
  });
  vi.stubGlobal("fetch", fetchMock);
  render(
    <OrcidQueue
      data={{
        summaries: opts.summaries ?? cards.map((c) => summaryOf(c)),
        filter: EMPTY_ORCID_QUEUE_FILTER,
        ...(opts.scoped ? { scoped: true as const } : {}),
      }}
      basePath="/edit/orcid-queue"
      readOnly={opts.readOnly ?? false}
      pmBaseUrl={opts.pmBaseUrl === undefined ? "https://pm.example.org" : opts.pmBaseUrl}
      compare={opts.compare ?? true}
    />,
  );
  const posts = () =>
    (fetchMock.mock.calls as unknown as FetchCall[])
      .filter(([, i]) => i?.method === "POST")
      .map(([u, i]) => ({ url: u, body: JSON.parse(i!.body as string) as Record<string, unknown> }))
      .filter((p) => p.body.dryRun !== true);
  return { posts };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const person = (cwid: string, name: string, row: Partial<OrcidQueueRow>) =>
  CARD({ cwid, name }, [{ ...ROW, ...row }]);

describe("ORCID_COMPARE_VIEW: the four-label evidence scale", () => {
  it("the flag reads exactly on", () => {
    expect(isOrcidCompareViewEnabled()).toBe(false);
    vi.stubEnv("ORCID_COMPARE_VIEW", "true");
    expect(isOrcidCompareViewEnabled()).toBe(false);
    vi.stubEnv("ORCID_COMPARE_VIEW", "on");
    expect(isOrcidCompareViewEnabled()).toBe(true);
  });

  it("a rename over the stored bands; without the flag every name is today's", () => {
    const c = { competitor: false, nameAgrees: true };
    expect(ORCID_QUEUE_BANDS.map((band) => tierLabel({ band, ...c }, true))).toEqual([
      "Strong",
      "Strong",
      "Moderate",
      "Moderate",
      "Thin",
    ]);
    expect(tierLabel({ band: "weak", competitor: true, nameAgrees: true }, true)).toBe(
      "Conflicting",
    );
    expect(tierLabel({ band: "weak", competitor: false, nameAgrees: false }, true)).toBe(
      "Conflicting",
    );
    // A competitor or a differing name only splits Weak.
    expect(tierLabel({ band: "moderate", competitor: true, nameAgrees: false }, true)).toBe(
      "Moderate",
    );
    // Where only the band is known, the two that share a label carry their reason.
    expect(ORCID_QUEUE_BANDS.map((b) => bandLabel(b, true))).toEqual([
      "Strong (verified email)",
      "Strong",
      "Moderate (shared papers, no institution)",
      "Moderate",
      "Thin or Conflicting",
    ]);
    expect(ORCID_QUEUE_BANDS.map((band) => tierLabel({ band, ...c }))).toEqual([
      "Email verified",
      "Strong",
      "Shared papers",
      "Moderate",
      "Thin evidence",
    ]);
    expect(ORCID_QUEUE_BANDS.map((b) => bandLabel(b))).toEqual([
      "Email verified",
      "Strong",
      "Shared papers",
      "Moderate",
      "Weak",
    ]);
  });

  const PEOPLE = [
    person("ev0001", "Eve Verified", { band: "email_verified", emailVerified: true }),
    person("st0001", "Sam Strong", { band: "strong" }),
    person("so0001", "Sol Shared", { band: "shared_only" }),
    person("mo0001", "Mo Moderate", { band: "moderate" }),
    person("tn0001", "Tia Thin", { band: "weak", shared: 1, worksTotal: 1 }),
    person("cf0001", "Cal Conflict", { band: "weak", nameAgrees: false }),
  ];
  const chip = (cwid: string) =>
    screen.getByTestId(`orcid-queue-item-${cwid}`).querySelector("span.rounded-full")!;

  it("list chips: four labels, a reason on the two that got there another way", () => {
    mount(PEOPLE);
    expect(PEOPLE.map((p) => chip(p.cwid).textContent)).toEqual([
      "Strong",
      "Strong",
      "Moderate",
      "Moderate",
      "Thin",
      "Conflicting",
    ]);
    expect(PEOPLE.map((p) => chip(p.cwid).getAttribute("title"))).toEqual([
      "verified email",
      null,
      "shared papers, no institution",
      null,
      null,
      null,
    ]);
  });

  it("a card with two candidates keeps today's layout under the new names", async () => {
    mount([
      CARD({}, [
        { ...ROW, band: "shared_only", instMatch: false, historyMatch: false },
        { ...ROW, orcid: OTHER, band: "weak", shared: 0, nameAgrees: false, detail: null },
      ]),
    ]);
    const box = within(await screen.findByTestId("orcid-queue-evidence"));
    expect(box.getByTestId("orcid-queue-meter").getAttribute("aria-label")).toBe(
      "Moderate (shared papers, no institution), 3 of 5",
    );
    expect(box.getByTestId("orcid-queue-tier-reason").textContent).toBe(
      "shared papers, no institution",
    );
    expect(screen.getByTestId("orcid-queue-evidence").textContent).toContain(
      "Next best is Conflicting (0 of 12 ORCID works in ReCiter, name differs).",
    );
    const tiers = [ORCID, OTHER].map(
      (o) =>
        screen.getByTestId(`orcid-queue-row-mq0001-${o}`).querySelector("span.rounded-full")!
          .textContent,
    );
    expect(tiers).toEqual(["Moderate", "Conflicting"]);
  });

  it("flag off: the list chips are today's", () => {
    mount(PEOPLE, { compare: false });
    expect(PEOPLE.map((p) => chip(p.cwid).textContent)).toEqual([
      "Email verified",
      "Strong",
      "Shared papers",
      "Moderate",
      "Thin evidence",
      "Conflicting",
    ]);
    expect(chip("ev0001").hasAttribute("title")).toBe(false);
  });

  it("the Confidence filter: one option per label, each over its stored bands", async () => {
    mount(PEOPLE);
    const listed = () =>
      within(screen.getByTestId("orcid-queue-list"))
        .getAllByRole("option")
        .map((o) => o.getAttribute("data-testid")!.replace("orcid-queue-item-", ""))
        .sort();
    fireEvent.click(screen.getByTestId("orcid-queue-filter-conf"));
    const boxes = await screen.findAllByRole("checkbox");
    expect(boxes.map((b) => b.textContent)).toEqual([
      "Strong2",
      "Moderate2",
      "Thin or Conflicting2",
    ]);
    // Moderate covers shared_only and moderate.
    fireEvent.click(boxes[1]!);
    expect(listed()).toEqual(["mo0001", "so0001"]);
    expect(screen.getByTestId("orcid-queue-filter-chips").textContent).toContain(
      "ConfidenceModerate",
    );
    // Adding Strong brings in both of its bands.
    fireEvent.click(screen.getAllByRole("checkbox")[0]!);
    expect(listed()).toEqual(["ev0001", "mo0001", "so0001", "st0001"]);
    // One pill per label; removing it drops both stored bands.
    fireEvent.click(screen.getByRole("button", { name: "Remove Confidence: Moderate" }));
    expect(listed()).toEqual(["ev0001", "st0001"]);
  });

  it("Bulk review speaks of Strong alone, and names why the rest wait", async () => {
    const ithaca = PEOPLE.map((p) => summaryOf(p, { campus: "ithaca" }));
    mount(PEOPLE, { summaries: ithaca });
    fireEvent.click(screen.getByTestId("orcid-queue-mode-bulk"));
    expect((await screen.findByTestId("orcid-bulk-heading")).textContent).toBe(
      "Confirm Strong matches that meet the settings above",
    );
    expect(screen.getByTestId("orcid-bulk-count").textContent).toContain("of 2 Strong scholars");
    const bulk = screen.getByTestId("orcid-bulk").textContent!;
    expect(bulk).not.toContain("Email verified");
    expect(bulk).toContain("Moderate (shared papers, no institution): reviewed one at a time");
    expect(bulk).toContain("Thin: reviewed one at a time");
    expect(bulk).toContain("Conflicting: reviewed one at a time");
  });

  it("How this works names the four labels, and without the flag the five bands", () => {
    const terms = () =>
      [...document.querySelectorAll("span.font-semibold")].map((d) => d.textContent).slice(0, 5);
    const { unmount } = render(<OrcidQueueGuide compare />);
    expect(terms()).toEqual(["Strong", "Moderate", "Thin", "Conflicting", "iD on byline"]);
    unmount();
    render(<OrcidQueueGuide />);
    expect(terms()).toEqual(["Email verified", "Strong", "Shared papers", "Moderate", "Weak"]);
  });
});

describe("ORCID_COMPARE_VIEW: the one-candidate compare card", () => {
  const NEXT = CARD({ cwid: "nx0002", slug: "noor-next", name: "Noor Next, PhD" }, [
    { ...ROW, band: "moderate", orcid: "0000-0001-5109-3700" },
  ]);
  const compare = async (cwid = "mq0001") => {
    await screen.findByTestId(`orcid-queue-card-${cwid}`);
    return within(screen.getByTestId("orcid-compare"));
  };
  const cells = (testId: string) =>
    [...screen.getByTestId(testId).querySelectorAll('[role="cell"]')].map((c) => c.textContent);

  it("flag off: today's card", async () => {
    mount([CARD()], { compare: false });
    const card = await screen.findByTestId("orcid-queue-card-mq0001");
    expect(within(card).getByTestId("orcid-queue-evidence")).toBeTruthy();
    expect(within(card).getByTestId(`orcid-queue-row-mq0001-${ORCID}`)).toBeTruthy();
    expect(within(card).getByTestId("orcid-queue-none")).toBeTruthy();
    expect(screen.queryByTestId("orcid-compare")).toBeNull();
    expect(card.querySelector("h2")!.className).toContain("font-serif");
  });

  it("flag on, two candidates or an iD on file: today's card", async () => {
    const two = CARD({}, [ROW, { ...ROW, orcid: OTHER, band: "weak", shared: 0, detail: null }]);
    const held = CARD(
      {
        cwid: "hd0003",
        name: "Hal Held",
        facts: undefined,
        onFile: { orcid: OTHER, how: "identity", at: null, by: null, byName: null, name: null },
      },
      [{ ...ROW, state: "conflict", onFileOrcid: OTHER }],
    );
    mount([two, held]);
    fireEvent.click(screen.getByTestId("orcid-queue-item-mq0001"));
    const card = await screen.findByTestId("orcid-queue-card-mq0001");
    expect(within(card).getByTestId("orcid-queue-evidence")).toBeTruthy();
    expect(screen.queryByTestId("orcid-compare")).toBeNull();
    fireEvent.click(screen.getByTestId("orcid-queue-item-hd0003"));
    const second = await screen.findByTestId("orcid-queue-card-hd0003");
    expect(within(second).getByTestId("orcid-queue-on-file")).toBeTruthy();
    expect(within(second).getByTestId("orcid-queue-confirm").textContent).toContain("Replace");
    expect(screen.queryByTestId("orcid-compare")).toBeNull();
  });

  it("the header, the decision bar under the name, and the What we know column", async () => {
    mount([CARD()]);
    const table = await compare();
    const card = screen.getByTestId("orcid-queue-card-mq0001");
    // Sans serif, 20px semibold.
    const h2 = card.querySelector("h2")!;
    expect(h2.textContent).toBe("Mara Quill, MD");
    expect(h2.className).toContain("text-[20px]");
    expect(h2.className).toContain("font-semibold");
    expect(h2.className).not.toContain("font-serif");
    expect(card.querySelector(".font-mono")!.textContent).toBe("mq0001");
    expect(screen.getByTestId("orcid-compare-case").textContent).toBe(
      "1 candidate · no iD on file",
    );
    // The publication count opens the profile's list.
    const pubs = screen.getByTestId("orcid-compare-pubs-link");
    expect(pubs.textContent).toBe("20 publications");
    expect(pubs.getAttribute("href")).toBe("/mara-quill");
    // The bar sits between the name and the compare; no candidate table, no None of these.
    const bar = screen.getByTestId("orcid-queue-decision-bar");
    expect(h2.compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(
      bar.compareDocumentPosition(screen.getByTestId("orcid-compare")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(bar.textContent).toContain(`Candidate ${ORCID}`);
    expect(bar.textContent).toContain("Moves to the next scholar · J / K to move · Z to undo");
    expect(screen.queryByTestId("orcid-queue-none")).toBeNull();
    expect(screen.queryByTestId(`orcid-queue-row-mq0001-${ORCID}`)).toBeNull();
    expect(screen.queryByTestId("orcid-queue-evidence")).toBeNull();

    // Three column headers, as every row has three cells.
    const [corner, ...heads] = table.getAllByRole("columnheader").map((c) => c.textContent);
    expect(corner).toBe("Fact");
    expect(heads).toHaveLength(2);
    for (const row of table.getAllByRole("row")) expect(row.children).toHaveLength(3);
    expect(heads[0]).toBe(
      "What we know · WCM Identity and ReCiterMara Quill, MDThe person the iD is checked against",
    );
    expect(heads[1]).toContain("The candidate");
    expect(heads[1]).toContain(`Mara Quill · ${ORCID}`);
    expect(heads[1]).toContain("Strong");
    // The iD, then an arrow: no "Open record" text, the label on the arrow.
    const link = table.getByTestId("orcid-queue-record-link");
    expect(link.textContent).toBe("↗");
    expect(link.getAttribute("aria-label")).toBe(`Open the ORCID record for ${ORCID}`);
    expect(link.getAttribute("href")).toBe(`https://orcid.org/${ORCID}`);
  });

  it("four scored rows: name, institutions, works with both percentages, iD on byline", async () => {
    mount([CARD()]);
    const table = await compare();
    expect(table.getAllByRole("rowheader").map((r) => r.textContent)).toEqual([
      "Name",
      "Institutions",
      "Works",
      "iD on byline",
    ]);
    expect(cells("orcid-compare-row-name")).toEqual([
      "Mara T QuillAlso: Mara Quill",
      "Mara QuillSame surname, full given name · Also known as Mara T. Quill",
    ]);
    expect(cells("orcid-compare-row-institutions")).toEqual([
      "Weill Cornell Medicine, 2019–Before: Example State University; Example Clinic",
      "Example Medical College, 2019–presentMatches WCMExample State University, 2008–2012Matches Education (ASMS)",
    ]);
    const [ours, theirs] = cells("orcid-compare-row-works");
    expect(ours).toBe("20 accepted in ReCiter");
    expect(screen.getByTestId("orcid-compare-accepted-link").getAttribute("href")).toBe(
      "https://pm.example.org/curate/mq0001",
    );
    expect(theirs).toContain("7 of 12 accepted in ReCiter");
    expect(theirs).toContain(
      "1 suggested, not reviewed· 1 rejected· 1 not retrieved, in PubMed· 2 not in PubMed",
    );
    // 7 of 12 on the record, 7 of the scholar's 20.
    expect(screen.getByTestId("orcid-compare-shares").textContent).toBe(
      "58% of the record is theirs · 35% of their papers are on it",
    );
    expect(cells("orcid-compare-row-byline")).toEqual(["Not applicable", "1 accepted paper"]);
    // Trimmed: no verdict banner, percentage tiles, coauthors, country or record-changed rows.
    const text = screen.getByTestId("orcid-queue-card-mq0001").textContent!;
    for (const gone of ["Match evidence", "Coauthors", "Country", "last changed", "ORCID iD"])
      expect(text).not.toContain(gone);
  });

  it("a missing fact is said in place; empty denominators have their own words", async () => {
    mount([
      CARD(
        {
          department: null,
          reciterTotal: 0,
          facts: { ...FACTS, since: null, earlier: [], degrees: [], pubYears: null },
        },
        [
          {
            ...ROW,
            band: "weak",
            instMatch: false,
            historyMatch: false,
            nameAgrees: false,
            shared: 0,
            worksTotal: 0,
            newWorks: 0,
            newWorksSample: [],
            detail: {
              ...DETAIL,
              names: { ...DETAIL.names, givenAgrees: false },
              institutions: [],
              shared: [],
              byline: undefined,
              workStatus: undefined,
            },
          },
        ],
      ),
    ]);
    await compare();
    expect(cells("orcid-compare-row-name")[1]).toContain("Differs: given name");
    expect(cells("orcid-compare-row-institutions")).toEqual([
      "Weill Cornell MedicineNo start date in WCM Identity",
      "No matching institution on the record",
    ]);
    expect(cells("orcid-compare-row-works")).toEqual([
      "No confirmed publications in Scholars",
      "No works on the ORCID record",
    ]);
    expect(cells("orcid-compare-row-byline")[1]).toBe("Not checked on the last run");
    // Conflicting: Context is open. Only the row with a value on a side is there.
    expect(screen.getByTestId("orcid-compare-context").getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByTestId("orcid-compare-context").textContent).toBe(
      "Context1 field, not scored",
    );
    expect(cells("orcid-compare-row-title")).toEqual([
      "Professor of MedicineNo department in WCM Identity",
      "Not stored from the ORCID record",
    ]);
    expect(screen.queryByTestId("orcid-compare-row-degrees")).toBeNull();
    expect(screen.queryByTestId("orcid-compare-row-years")).toBeNull();
    expect(screen.getByTestId("orcid-compare-pubs").textContent).toContain(
      "No works on the ORCID record.",
    );
  });

  it("Context is closed for a Strong match with no competitor and opens on demand", async () => {
    mount([
      CARD({}, [
        {
          ...ROW,
          detail: {
            ...DETAIL,
            titles: {
              orcid: {
                title: "Professor of Medicine",
                department: "Medicine",
                organization: "Example Medical College",
              },
              ours: { title: "Professor of Medicine", department: "Medicine" },
              result: "title_dept",
            },
          },
        },
      ]),
    ]);
    await compare();
    const toggle = screen.getByTestId("orcid-compare-context");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.textContent).toBe(
      "Context3 fields, not scored. Closed because the match is Strong with no competitor",
    );
    expect(screen.queryByTestId("orcid-compare-row-title")).toBeNull();
    fireEvent.click(toggle);
    // Once open, the header no longer says why it was closed.
    expect(toggle.textContent).toBe("Context3 fields, not scored");
    // The two sides stay named while scrolling: the header row is pinned.
    expect(
      screen.getByTestId("orcid-compare").querySelector('[role="row"]')?.className,
    ).toContain("sticky");
    expect(cells("orcid-compare-row-title")).toEqual([
      "Professor of MedicineMedicine",
      "Professor of Medicine, MedicineExample Medical College. Title and department match",
    ]);
    expect(cells("orcid-compare-row-degrees")).toEqual([
      "MD, 2008 · Example State UniversityPhD, 2012 · Example State University",
      "Example State University 2008–2012Education on the record that matches ours. The degree is not stored.",
    ]);
    expect(cells("orcid-compare-row-years")).toEqual([
      "2009–2026",
      "Not stored from the ORCID record",
    ]);
  });

  it("Context is open otherwise: a Moderate match, or a competitor", async () => {
    mount([
      CARD({}, [{ ...ROW, band: "moderate" }]),
      CARD({ cwid: "cp0004", name: "Cy Competed" }, [
        {
          ...ROW,
          band: "moderate",
          competitor: true,
          competitors: [{ cwid: "ot0005", name: "Ola Other", shared: 4, reason: "same_surname" }],
        },
      ]),
    ]);
    fireEvent.click(screen.getByTestId("orcid-queue-item-mq0001"));
    await compare();
    expect(screen.getByTestId("orcid-compare-context").getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByTestId("orcid-compare-context").textContent).toBe(
      "Context3 fields, not scored",
    );
    expect(screen.queryByTestId("orcid-queue-competitor")).toBeNull();
    fireEvent.click(screen.getByTestId("orcid-queue-item-cp0004"));
    await compare("cp0004");
    expect(screen.getByTestId("orcid-compare-context").getAttribute("aria-expanded")).toBe("true");
    // The competitor is still named, with the rule that fired.
    const callout = screen.getByTestId("orcid-queue-competitor");
    expect(callout.textContent).toContain("Rule 1 · Same-surname scholar");
    expect(callout.textContent).toContain("Ola Other ot0005");
  });

  it("Where it came from is closed, and opens to Found by and History", async () => {
    mount([
      CARD(
        {
          ruledOut: [
            {
              orcid: OTHER,
              reason: "not_this_person",
              keptOrcid: null,
              otherCwid: null,
              otherName: null,
              by: "lb0009",
              byName: "Lee Librarian",
              at: "2026-10-03T12:00:00.000Z",
            },
          ],
        },
        [{ ...ROW, detail: { ...DETAIL, nameOnly: true } }],
      ),
    ]);
    await compare();
    const toggle = screen.getByTestId("orcid-compare-origin");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.textContent).toBe("Where it came fromFound by and history");
    expect(screen.queryByTestId("orcid-compare-origin-body")).toBeNull();
    // Earlier dismissals are not in the header any more.
    expect(screen.queryByTestId("orcid-queue-ruled-out")).toBeNull();
    fireEvent.click(toggle);
    const body = screen.getByTestId("orcid-compare-origin-body").textContent!;
    expect(body).toContain("Found by ORCID shared works, Publication Manager inference");
    expect(body).toContain("Found by name search only");
    expect(body).toContain("In the queue since Sep 1, 2026");
    expect(body).toContain("Evidence last scored Nov 29, 2026");
    expect(screen.getByTestId("orcid-queue-ruled-out").textContent).toContain(
      `${OTHER} · Not this person by Lee Librarian lb0009`,
    );
  });

  it("one bar split five ways; the chips list the works; rejected ones are always listed first", async () => {
    mount([CARD()]);
    await compare();
    const pubs = within(screen.getByTestId("orcid-compare-pubs"));
    expect(screen.getByTestId("orcid-compare-pubs").textContent).toContain(
      "The record’s 12 works, by what ReCiter says about each",
    );
    const chips = ["accepted", "pending", "rejected", "not_retrieved", "not_in_pubmed"].map(
      (k) => pubs.getByTestId(`orcid-compare-chip-${k}`).textContent,
    );
    expect(chips).toEqual([
      "Accepted7",
      "Suggested, not reviewed1",
      "Rejected1",
      "Not retrieved, in PubMed1",
      "Not in PubMed2",
    ]);
    expect(pubs.queryByTestId("orcid-compare-chip-other")).toBeNull();
    expect(screen.getByTestId("orcid-compare-pubs-note").textContent).toBe(
      "7 of their 20 confirmed publications are on the record. Click a count to list those works.",
    );
    // Before any chip is pressed: the rejected paper, with its re-review link.
    const lists = () =>
      [
        ...screen
          .getByTestId("orcid-compare-pubs")
          .querySelectorAll('[data-testid^="orcid-compare-list-"]'),
      ]
        .map((l) => l.getAttribute("data-testid"))
        .filter((t) => !t!.endsWith("-short"));
    expect(lists()).toEqual(["orcid-compare-list-rejected"]);
    const rejected = within(pubs.getByTestId("orcid-compare-list-rejected"));
    expect(rejected.getByText("A rejected paper")).toBeTruthy();
    const review = rejected.getByTestId("orcid-queue-work-pm");
    expect(review.textContent).toBe("Re-review in Publication Manager ↗");
    expect(review.getAttribute("href")).toBe("https://pm.example.org/curate/mq0001");

    // A chip lists its works under the rejected ones; pressing it again closes the list.
    fireEvent.click(pubs.getByTestId("orcid-compare-chip-not_in_pubmed"));
    expect(pubs.getByTestId("orcid-compare-chip-not_in_pubmed").getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(lists()).toEqual(["orcid-compare-list-rejected", "orcid-compare-list-not_in_pubmed"]);
    const lacks = within(pubs.getByTestId("orcid-compare-list-not_in_pubmed"));
    expect(lacks.getByText("A paper PubMed lacks")).toBeTruthy();
    expect(lacks.getByTestId("orcid-queue-work-pm").getAttribute("href")).toBe(
      "https://pm.example.org/curate/mq0001?add=external&doi=10.9%2Fn",
    );
    // The count is 2 and one work is stored: the list says so.
    expect(pubs.getByTestId("orcid-compare-list-not_in_pubmed-short").textContent).toContain(
      "Showing 1 of 2",
    );
    fireEvent.click(pubs.getByTestId("orcid-compare-chip-not_in_pubmed"));
    expect(lists()).toEqual(["orcid-compare-list-rejected"]);

    // The counts in the compare open their lists too, and focus goes to the list.
    const sharedCount = screen.getByTestId("orcid-compare-shared");
    expect(sharedCount.getAttribute("aria-expanded")).toBe("false");
    expect(sharedCount.getAttribute("aria-controls")).toBeNull();
    fireEvent.click(sharedCount);
    expect(sharedCount.getAttribute("aria-expanded")).toBe("true");
    expect(sharedCount.getAttribute("aria-controls")).toBe("orcid-compare-list-accepted");
    expect(document.activeElement).toBe(pubs.getByTestId("orcid-compare-list-accepted"));
    expect(document.activeElement!.getAttribute("aria-label")).toBe("Accepted in ReCiter, 7");
    const accepted = within(pubs.getByTestId("orcid-compare-list-accepted"));
    expect(accepted.getByText("A shared paper")).toBeTruthy();
    // The paper that prints the iD is tagged.
    expect(pubs.getByTestId("orcid-compare-list-accepted").textContent).toContain(
      "A shared paperiD on byline",
    );
    expect(pubs.getByTestId("orcid-compare-list-accepted-short").textContent).toContain(
      "Showing 2 of 7",
    );
    fireEvent.click(screen.getByTestId("orcid-compare-byline"));
    expect(lists()).toEqual(["orcid-compare-list-rejected", "orcid-compare-list-byline"]);
    expect(document.activeElement).toBe(pubs.getByTestId("orcid-compare-list-byline"));
  });

  it("a rejected count always has a way to Publication Manager, listed or not", async () => {
    // Three rejected works, none among the stored newest few.
    mount([
      CARD({}, [
        {
          ...ROW,
          newWorksSample: ROW.newWorksSample.filter((w) => w.status !== "rejected"),
          detail: {
            ...DETAIL,
            workStatus: { ...DETAIL.workStatus!, counts: { pending: 1, rejected: 3 } },
          },
        },
      ]),
    ]);
    await compare();
    const rejected = within(screen.getByTestId("orcid-compare-list-rejected"));
    expect(rejected.queryByTestId("orcid-queue-work-pm")).toBeNull();
    const link = rejected.getByTestId("orcid-compare-rejected-pm");
    expect(link.textContent).toBe("Re-review all 3 in Publication Manager ↗");
    expect(link.getAttribute("href")).toBe("https://pm.example.org/curate/mq0001");
    expect(screen.getByTestId("orcid-compare-list-rejected-short").textContent).toBe(
      "None of the 3 can be listed here: the weekly evidence run stores only the record's newest few works that are not accepted. Publication Manager lists every rejected paper.",
    );
  });

  it("the second percentage divides the confirmed shared papers by the confirmed publications, or is left out", async () => {
    // 14 shared by the run's count, 10 of them confirmed, of 10 confirmed publications.
    const wide = (sharedConfirmed: number | null, reciterTotal = 10) =>
      CARD({ reciterTotal, facts: { ...FACTS, sharedConfirmed } }, [
        { ...ROW, shared: 14, worksTotal: 14, newWorks: 0, newWorksSample: [] },
      ]);
    mount([wide(10)]);
    await compare();
    expect(screen.getByTestId("orcid-compare-shares").textContent).toBe(
      "100% of the record is theirs · 100% of their papers are on it",
    );
    expect(screen.getByTestId("orcid-compare-pubs-note").textContent).toContain(
      "10 of their 10 confirmed publications are on the record.",
    );
    expect(screen.getByTestId("orcid-compare-shared-wider").textContent).toBe(
      "Accepted here includes papers Scholars does not hold as confirmed yet.",
    );
    cleanup();
    // The stored list is capped, so the confirmed part is unknown: no ratio at all.
    mount([wide(null)]);
    await compare();
    expect(screen.getByTestId("orcid-compare-shares").textContent).toBe(
      "100% of the record is theirs",
    );
    expect(screen.getByTestId("orcid-compare-pubs-note").textContent).not.toContain("of their");
    expect(screen.queryByTestId("orcid-compare-shared-wider")).toBeNull();
    cleanup();
    // No confirmed publications: neither cell claims a share of them.
    mount([wide(0, 0)]);
    await compare();
    expect(cells("orcid-compare-row-works")[0]).toBe("No confirmed publications in Scholars");
    expect(screen.getByTestId("orcid-compare-shares").textContent).toBe(
      "100% of the record is theirs",
    );
  });

  it("without the status split the bar says so instead of showing zeros", async () => {
    mount([CARD({}, [{ ...ROW, detail: { ...DETAIL, workStatus: undefined } }])]);
    await compare();
    const pubs = within(screen.getByTestId("orcid-compare-pubs"));
    expect(pubs.getByTestId("orcid-compare-chip-accepted").textContent).toBe("Accepted7");
    expect(pubs.getByTestId("orcid-compare-chip-other").textContent).toBe(
      "Not accepted, status not read5",
    );
    expect(pubs.queryByTestId("orcid-compare-chip-rejected")).toBeNull();
    expect(pubs.getByTestId("orcid-compare-no-split").textContent).toContain(
      "was not read on the last run",
    );
  });

  it("C confirms and the queue moves on; Z undoes it; X marks Not this person; N does nothing", async () => {
    const { posts } = mount([CARD(), NEXT]);
    await compare();
    fireEvent.keyDown(window, { key: "n" });
    fireEvent.keyDown(window, { key: "c" });
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]).toEqual({
      url: "/api/edit/orcid-queue/decide",
      body: { cwid: "mq0001", orcid: ORCID, decision: "confirm" },
    });
    expect(await screen.findByTestId("orcid-queue-card-nx0002")).toBeTruthy();
    fireEvent.keyDown(window, { key: "z" });
    await waitFor(() => expect(posts()).toHaveLength(2));
    expect(posts()[1]).toEqual({
      url: "/api/edit/orcid-queue/undo",
      body: { items: [{ cwid: "mq0001", confirmed: ORCID, dismissed: [] }] },
    });
    expect(await screen.findByTestId("orcid-queue-card-mq0001")).toBeTruthy();
    expect(screen.getByTestId("orcid-queue-confirm")).toBeTruthy();
    fireEvent.keyDown(window, { key: "x" });
    await waitFor(() => expect(posts()).toHaveLength(3));
    expect(posts()[2]!.body).toEqual({ cwid: "mq0001", orcid: ORCID, decision: "dismiss" });
  });

  it("the buttons decide; the last scholar stays, with what was decided", async () => {
    const { posts } = mount([CARD()]);
    await compare();
    fireEvent.click(screen.getByTestId("orcid-queue-confirm"));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect((await screen.findByTestId("orcid-queue-resolved")).textContent).toBe(
      `Confirmed ${ORCID}. Reaches WCM Identity overnight.`,
    );
    expect(screen.queryByTestId("orcid-queue-decision-bar")).toBeNull();
    // Decided: the keys are off.
    fireEvent.keyDown(window, { key: "x" });
    expect(posts()).toHaveLength(1);
  });

  it("read-only under View as: the compare, no decision bar, no shortcuts", async () => {
    const { posts } = mount([CARD()], { readOnly: true });
    await compare();
    expect(screen.queryByTestId("orcid-queue-decision-bar")).toBeNull();
    fireEvent.keyDown(window, { key: "c" });
    expect(posts()).toHaveLength(0);
  });

  it("a unit administrator gets the same card", async () => {
    const superuser = () => {
      mount([CARD()]);
      return compare().then(() => screen.getByTestId("orcid-queue-card-mq0001").innerHTML);
    };
    const full = await superuser();
    cleanup();
    mount([CARD()], { scoped: true });
    await compare();
    expect(screen.queryByTestId("orcid-queue-mode-bulk")).toBeNull();
    expect(screen.getByTestId("orcid-queue-card-mq0001").innerHTML).toBe(full);
  });

  it("no Publication Manager base: the counts fall back to the profile, and works carry no PM link", async () => {
    mount([CARD()], { pmBaseUrl: null });
    await compare();
    expect(screen.getByTestId("orcid-compare-accepted-link").getAttribute("href")).toBe(
      "/mara-quill",
    );
    expect(screen.queryByTestId("orcid-queue-work-pm")).toBeNull();
  });
});
