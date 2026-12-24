/**
 * `ORCID_COMPARE_VIEW` on the ORCID queue (`/edit/orcid-queue`): the four-label
 * evidence scale and the compare card.
 *
 *   - Labels: a rename over the same stored bands. Strong covers email verified
 *     and strong, Moderate covers shared papers and moderate, Weak splits into
 *     Thin and Conflicting. The Confidence filter offers one option per label
 *     and still filters on stored bands. Off (the default), every name is
 *     today's.
 *   - Compare card: a scholar with exactly one open candidate iD and no iD on
 *     file gets the side-by-side card (What we know beside the candidate,
 *     Scored rows, Context, Where it came from, the five-way works bar). A unit
 *     administrator gets the same card. C / X / Z work as before.
 *   - Several candidates, or a different iD on file: the same card with a
 *     candidate table above it, one row tagged Comparing, and the iD on file as
 *     a column of its own. The flag off, an email auto-confirmed iD, or nothing
 *     left open: today's card.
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
  ids: {
    [ORCID]: {
      sharedConfirmed: 7,
      firstQueuedAt: "2026-09-01T12:00:00.000Z",
      scoredAt: "2026-11-29T12:00:00.000Z",
    },
  },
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
    /** `ORCID_LOOKUP` (with the tabs it needs). */
    lookup?: boolean;
    readOnly?: boolean;
    scoped?: boolean;
    pmBaseUrl?: string | null;
    summaries?: OrcidQueueSummary[];
    /** The decide route refuses with this. */
    refuse?: { status: number; error: string };
  } = {},
) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      if (opts.refuse && url.endsWith("/decide"))
        return Response.json({ error: opts.refuse.error }, { status: opts.refuse.status });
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
      tabs={opts.lookup ?? false}
      lookup={opts.lookup ?? false}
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

  it("an email auto-confirmed scholar keeps today's layout under the new names", async () => {
    mount([
      CARD(
        {
          onFile: {
            orcid: "0000-0003-0000-0044",
            how: "email_verified",
            at: null,
            by: "ETL",
            byName: null,
            name: null,
          },
        },
        [
          {
            ...ROW,
            orcid: "0000-0003-0000-0044",
            band: "email_verified",
            state: "auto_confirmed",
            autoConfirmed: true,
            emailVerified: true,
            detail: null,
          },
          { ...ROW, state: "conflict", band: "shared_only", instMatch: false, historyMatch: false },
          {
            ...ROW,
            state: "conflict",
            orcid: OTHER,
            band: "weak",
            shared: 0,
            nameAgrees: false,
            detail: null,
          },
        ],
      ),
    ]);
    // Decided already, so listed once the Decision filter is cleared.
    fireEvent.click(screen.getByTestId("orcid-queue-filter-dec"));
    fireEvent.click(await screen.findByRole("button", { name: "Clear" }));
    const box = within(await screen.findByTestId("orcid-queue-evidence"));
    expect(screen.queryByTestId("orcid-compare")).toBeNull();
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

  it("a pair sent from the look-up says its evidence is a first look, beside the label, and names its source", async () => {
    mount([
      CARD({}, [{ ...ROW, sources: ["librarian_lookup"], detail: { ...DETAIL, firstLook: true } }]),
    ]);
    const table = await compare();
    const note = table.getByTestId("orcid-queue-first-look");
    expect(note.textContent).toBe("First look from look-up. The weekly run will rate it.");
    // Beside the evidence label, in the candidate's column head.
    expect(note.parentElement!.textContent).toContain("Strong");
    fireEvent.click(screen.getByTestId("orcid-compare-origin"));
    expect(screen.getByTestId("orcid-compare-origin-body").textContent).toContain(
      "Found by Added by a librarian from look-up",
    );
  });

  it("a pair the weekly run scored has no first-look line", async () => {
    mount([CARD()]);
    await compare();
    expect(screen.queryByTestId("orcid-queue-first-look")).toBeNull();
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

  it("lists every degree and job on the record, ticks ours, and says who added one", async () => {
    const entry = { name: "Example Clinic", kind: "employment" as const, start: 2001, end: 2002, title: null, department: null };
    mount([
      CARD({}, [
        {
          ...ROW,
          band: "moderate",
          detail: {
            ...DETAIL,
            affiliations: {
              total: 12,
              entries: [
                { name: "Example State University", kind: "education", start: 2008, end: 2012, title: "PhD", department: "Biology" },
                { name: "Example College", kind: "education", start: 2004, end: 2008, title: "BS", department: "Chemistry" },
                { ...entry, added: { by: "Example University", on: "2024-01-29" } },
                ...Array.from({ length: 7 }, () => entry),
              ],
            },
          },
        },
      ]),
    ]);
    await compare();
    expect(cells("orcid-compare-row-degrees")[1]).toBe(
      "PhD, Biology · Example State University 2008–2012BS, Chemistry · Example College 2004–2008",
    );
    // Only the institution that is also ours is ticked.
    expect(screen.getByTestId("orcid-compare-row-degrees").querySelectorAll("svg")).toHaveLength(1);
    const jobs = cells("orcid-compare-row-jobs")[1]!;
    expect(jobs).toContain("Example Clinic 2001–2002Added by Example University on 2024-01-29");
    expect(jobs).toContain("Show 2 more");
    expect(jobs).toContain("The record has 2 more jobs, not stored");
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
      CARD(
        {
          reciterTotal,
          facts: { ...FACTS, ids: { [ORCID]: { ...FACTS.ids[ORCID]!, sharedConfirmed } } },
        },
        [{ ...ROW, shared: 14, worksTotal: 14, newWorks: 0, newWorksSample: [] }],
      );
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

  const named = (given: string, detail: Partial<OrcidEvidenceDetail> = {}) =>
    CARD({}, [
      {
        ...ROW,
        nameAgrees: false,
        detail: {
          ...DETAIL,
          names: {
            orcid: { credit: null, given, family: "Quill", other: [] },
            givenAgrees: false,
            surnameRule: "same",
          },
          ...detail,
        },
      },
    ]);

  it("another first name: the bar says so, and one Confirm or C is not enough", async () => {
    const { posts } = mount([named("Julio"), NEXT]);
    await compare();
    const warning = () => screen.getByTestId("orcid-queue-name-clash").textContent;
    const button = () => screen.getByTestId("orcid-queue-confirm");
    expect(warning()).toBe("The first name differs: Julio on ORCID, Mara here.");
    // C asks, however often it is pressed, and leaves the answer to the button.
    fireEvent.keyDown(window, { key: "c" });
    fireEvent.keyDown(window, { key: "c" });
    expect(button().textContent).toBe("Confirm anyway");
    expect(document.activeElement).toBe(button());
    expect(warning()).toContain("If this is still the same person, choose Confirm anyway.");
    // The second click of a double click is not an answer either.
    fireEvent.click(button(), { detail: 2 });
    expect(posts()).toHaveLength(0);
    fireEvent.click(button(), { detail: 1 });
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]!.body).toEqual({ cwid: "mq0001", orcid: ORCID, decision: "confirm" });
  });

  it.each([
    ["an initial", "M.", {}],
    ["the scholar's verified email on the record", "Julio", { email: "mq0001@example.edu" }],
    ["a NetID that fits the record", "Julio", { netidFits: true as const }],
  ])("no name warning with %s: one Confirm decides", async (_, given, detail) => {
    const { posts } = mount([named(given, detail)]);
    await compare();
    expect(screen.queryByTestId("orcid-queue-name-clash")).toBeNull();
    fireEvent.click(screen.getByTestId("orcid-queue-confirm"));
    await waitFor(() => expect(posts()).toHaveLength(1));
  });

  const degree = (detail: Partial<OrcidEvidenceDetail>) =>
    CARD({}, [
      {
        ...ROW,
        detail: {
          ...DETAIL,
          affiliations: {
            total: 1,
            entries: [
              { name: "Sample University", kind: "education", start: 1991, end: 1995, title: "MD", department: null },
            ],
          },
          ...detail,
        },
      },
    ]);
  const pair = {
    orcid: { name: "Sample University", title: "MD", end: 1995 },
    ours: { degree: "MD", institution: "Example State University", year: 2008 },
  };

  it("a doctorate that is not ours: both are named, and Confirm asks once more", async () => {
    const { posts } = mount([degree({ degrees: { conflict: pair } }), NEXT]);
    await compare();
    expect(cells("orcid-compare-row-degrees")[1]).toContain(
      "Ours: MD, Example State University, 2008",
    );
    expect(screen.getByTestId("orcid-queue-name-clash").textContent).toBe(
      "The degree differs: MD, Sample University, 1995 on ORCID; MD, Example State University, 2008 here.",
    );
    fireEvent.click(screen.getByTestId("orcid-queue-confirm"), { detail: 1 });
    expect(posts()).toHaveLength(0);
    fireEvent.click(screen.getByTestId("orcid-queue-confirm"), { detail: 1 });
    await waitFor(() => expect(posts()).toHaveLength(1));
  });

  it.each([
    ["a matching degree", { degrees: { match: pair } }],
    ["a verified email on the record", { degrees: { conflict: pair }, email: "mq0001@example.edu" }],
    ["a verified email and early works", { earlyWorks: { year: 1995, before: "doctorate" as const }, email: "mq0001@example.edu" }],
  ])("no degree warning with %s", async (_, detail) => {
    mount([degree(detail)]);
    await compare();
    expect(screen.queryByTestId("orcid-queue-name-clash")).toBeNull();
  });

  it.each([
    ["first_degree" as const, "more than 5 years before the first degree"],
    ["doctorate" as const, "more than 10 years before the doctorate"],
  ])("works too early for the %s: a warning, and Confirm asks once more", async (before, words) => {
    const { posts } = mount([degree({ earlyWorks: { year: 1995, before } }), NEXT]);
    await compare();
    expect(screen.getByTestId("orcid-queue-name-clash").textContent).toBe(
      `The dates look early: works on ORCID from 1995, ${words} here.`,
    );
    fireEvent.click(screen.getByTestId("orcid-queue-confirm"), { detail: 1 });
    expect(posts()).toHaveLength(0);
    fireEvent.click(screen.getByTestId("orcid-queue-confirm"), { detail: 1 });
    await waitFor(() => expect(posts()).toHaveLength(1));
  });

  it("a matching degree is among the scored facts, where the rating is explained", async () => {
    mount([degree({ degrees: { match: pair } })]);
    await compare();
    expect(cells("orcid-compare-row-institutions")[1]).toContain(
      "Same school, degree and year as ours: MD, Example State University, 2008",
    );
  });

  it("a department match with no title on the record is not called a different title", async () => {
    const titles = {
      orcid: { title: null, department: "Medicine", organization: "Example Medical College" },
      ours: { title: "Professor of Medicine", department: "Medicine" },
      result: null,
    };
    // The degree conflict opens Context, where the row is.
    mount([degree({ titles, unitMatch: "Medicine", degrees: { conflict: pair } })]);
    await compare();
    expect(cells("orcid-compare-row-title")[1]).toMatch(/Same department$/);
  });

  it("a Cornell Ithaca department spelled two ways is a scored fact that names both", async () => {
    const theirs = "Biological and Environmental Engineering";
    const titles = {
      orcid: { title: "Postdoctoral Fellow", department: theirs, organization: "Cornell University" },
      ours: { title: "Postdoctoral Associate", department: "Bio & Env Engr" },
      result: null,
    };
    const unit = {
      unitMatch: "CALS Biological & Environmental Engr",
      unitEntry: { kind: "employment" as const, department: theirs },
    };
    mount([degree({ titles, ...unit, degrees: { conflict: pair } })]);
    await compare();
    expect(cells("orcid-compare-row-institutions")[1]).toContain(
      "Same department as ours: CALS Biological & Environmental Engr",
    );
    expect(cells("orcid-compare-row-title")[1]).toContain(
      "Same department as ours: CALS Biological & Environmental Engr, different title",
    );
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

describe("ORCID_COMPARE_VIEW: several candidates, or a different iD on file", () => {
  const FILED = "0000-0003-0000-0432";
  const THIN = "0000-0003-0000-0011";
  const AWAY = "0000-0003-0000-0029";
  const SECOND: OrcidQueueRow = {
    ...ROW,
    orcid: OTHER,
    band: "moderate",
    shared: 3,
    worksTotal: 9,
    instMatch: false,
    historyMatch: false,
    detail: {
      ...DETAIL,
      names: {
        orcid: { credit: null, given: "Mara T.", family: "Quill", other: [] },
        givenAgrees: true,
        surnameRule: "same",
      },
      institutions: [],
    },
  };
  const WEAK: OrcidQueueRow[] = [
    { ...ROW, orcid: THIN, band: "weak", shared: 0, worksTotal: 4, detail: null },
    {
      ...ROW,
      orcid: AWAY,
      band: "weak",
      shared: 0,
      worksTotal: 0,
      nameAgrees: false,
      detail: null,
    },
  ];
  const facts = (...ids: string[]): OrcidCompareFacts => ({
    ...FACTS,
    ids: Object.fromEntries(
      ids.map((o, i) => [o, { sharedConfirmed: i + 1, firstQueuedAt: null, scoredAt: null }]),
    ),
  });
  const TWO = () => CARD({ facts: facts(ORCID, OTHER) }, [ROW, SECOND]);
  const FOUR = () => CARD({ facts: facts(ORCID, OTHER, THIN, AWAY) }, [ROW, SECOND, ...WEAK]);
  const ON_FILE = {
    orcid: FILED,
    how: "librarian" as const,
    at: "2026-03-02T12:00:00.000Z",
    by: "lb0009",
    byName: "Lee Librarian",
    name: "M Quill",
  };
  /** A different iD on file, with one candidate or two; scored or not. */
  const HELD = (over: Partial<OrcidQueueCard> = {}, rows: OrcidQueueRow[] = [ROW]) =>
    CARD(
      { onFile: ON_FILE, facts: facts(...rows.map((r) => r.orcid), FILED), ...over },
      rows.map((r) => ({ ...r, state: "conflict" as const, onFileOrcid: FILED })),
    );
  const FILED_ROW: OrcidQueueRow = {
    ...ROW,
    orcid: FILED,
    state: "on_file",
    band: "weak",
    instMatch: false,
    historyMatch: false,
    shared: 1,
    worksTotal: 3,
    newWorks: 2,
    newWorksSample: [
      {
        title: "A paper the on-file record lists",
        year: 2021,
        doi: null,
        pmid: "777",
        source: null,
        status: "rejected",
      },
    ],
    onFileOrcid: FILED,
    detail: {
      ...DETAIL,
      names: {
        orcid: { credit: null, given: "M", family: "Quill", other: [] },
        givenAgrees: true,
        surnameRule: "same",
      },
      institutions: [],
      shared: [{ pmid: "101", doi: null, title: "A shared paper", year: 2020, journal: null }],
      byline: { papers: [], total: 0, rejected: 0, otherHolders: [], otherIds: [] },
      workStatus: { ...DETAIL.workStatus!, counts: { rejected: 1, not_retrieved: 1 } },
    },
  };
  const NEXT = CARD({ cwid: "nx0002", slug: "noor-next", name: "Noor Next, PhD" }, [
    { ...ROW, band: "moderate", orcid: "0000-0001-5109-3700" },
  ]);
  const ready = async (cwid = "mq0001") => {
    await screen.findByTestId(`orcid-queue-card-${cwid}`);
    return screen.getByTestId("orcid-compare");
  };
  const cand = (orcid: string) => screen.getByTestId(`orcid-compare-candidate-${orcid}`);
  const cells = (testId: string) =>
    [...screen.getByTestId(testId).querySelectorAll('[role="cell"]')].map((c) => c.textContent);
  const heads = () =>
    within(screen.getByTestId("orcid-compare"))
      .getAllByRole("columnheader")
      .map((c) => c.textContent);

  it("flag off: today's card for two candidates and for an iD on file", async () => {
    mount([TWO(), HELD({ cwid: "hd0003", name: "Hal Held" })], { compare: false });
    fireEvent.click(screen.getByTestId("orcid-queue-item-mq0001"));
    const card = await screen.findByTestId("orcid-queue-card-mq0001");
    expect(within(card).getByTestId("orcid-queue-evidence")).toBeTruthy();
    expect(within(card).getByTestId(`orcid-queue-row-mq0001-${OTHER}`)).toBeTruthy();
    expect(within(card).getByTestId("orcid-queue-others-as")).toBeTruthy();
    expect(screen.queryByTestId("orcid-compare")).toBeNull();
    expect(screen.queryByTestId("orcid-compare-candidates")).toBeNull();
    fireEvent.click(screen.getByTestId("orcid-queue-item-hd0003"));
    const second = await screen.findByTestId("orcid-queue-card-hd0003");
    expect(within(second).getByTestId("orcid-queue-on-file")).toBeTruthy();
    expect(screen.queryByTestId("orcid-compare")).toBeNull();
  });

  it("an email auto-confirmed iD, or nothing left open: today's card", async () => {
    const auto = CARD({ cwid: "au0006", name: "Ann Auto" }, [
      { ...ROW, band: "email_verified", state: "auto_confirmed", autoConfirmed: true },
    ]);
    const decidedOnly = CARD({ cwid: "dn0007", name: "Dee Done", onFile: ON_FILE }, []);
    mount([auto, decidedOnly], {
      summaries: [
        summaryOf(auto),
        summaryOf(decidedOnly, {
          decisions: { byScholar: false, byStaff: true, librarian: true, at: null },
        }),
      ],
    });
    fireEvent.click(screen.getByTestId("orcid-queue-filter-dec"));
    fireEvent.click(await screen.findByRole("button", { name: "Clear" }));
    fireEvent.click(await screen.findByTestId("orcid-queue-item-au0006"));
    const card = await screen.findByTestId("orcid-queue-card-au0006");
    expect(within(card).getByTestId("orcid-queue-evidence")).toBeTruthy();
    expect(screen.queryByTestId("orcid-compare")).toBeNull();
    fireEvent.click(screen.getByTestId("orcid-queue-item-dn0007"));
    const done = await screen.findByTestId("orcid-queue-card-dn0007");
    expect(within(done).getByTestId("orcid-queue-on-file")).toBeTruthy();
    expect(screen.queryByTestId("orcid-compare")).toBeNull();
  });

  it("two candidates: a table with the best one Comparing and the other with Compare and Not this person", async () => {
    mount([TWO()]);
    const compare = await ready();
    expect(screen.getByTestId("orcid-compare-case").textContent).toBe(
      "2 candidates · no iD on file",
    );
    const table = within(screen.getByTestId("orcid-compare-candidates"));
    expect(table.getAllByRole("columnheader").map((c) => c.textContent)).toEqual([
      "Candidate iD",
      "Evidence",
      "Name on ORCID",
      "Shared works",
      "Compare or reject",
    ]);
    // iD, evidence, name on the record, shared works, then the row's actions.
    expect(cells(`orcid-compare-candidate-${ORCID}`)).toEqual([
      `${ORCID} ↗Best match`,
      "Strong",
      "Mara QuillAgrees: same surname, full given name",
      "7 of 12",
      "Comparing",
    ]);
    expect(cells(`orcid-compare-candidate-${OTHER}`)).toEqual([
      `${OTHER} ↗`,
      "Moderate",
      "Mara T. QuillAgrees: same surname, full given name",
      "3 of 9",
      "CompareNot this person",
    ]);
    expect(cand(ORCID).getAttribute("aria-current")).toBe("true");
    expect(cand(OTHER).getAttribute("aria-current")).toBeNull();
    expect(screen.getAllByTestId("orcid-compare-comparing")).toHaveLength(1);
    // No radio buttons, no scrolling box, and never the word "picked".
    const card = screen.getByTestId("orcid-queue-card-mq0001");
    expect(card.querySelector('input[type="radio"], [role="radio"]')).toBeNull();
    expect(screen.getByTestId("orcid-compare-candidates").className).not.toMatch(
      /overflow-(x|y|auto|scroll)|max-h/,
    );
    expect(card.textContent!.toLowerCase()).not.toContain("picked");
    expect(card.textContent).not.toContain("onflicting");
    // The bar sits under the table and above the compare.
    const bar = screen.getByTestId("orcid-queue-decision-bar");
    const after = (a: Element, b: Element) =>
      !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(after(screen.getByTestId("orcid-compare-candidates"), bar)).toBe(true);
    expect(after(bar, compare)).toBe(true);
    expect(bar.className).toContain("sticky");
    expect(screen.getByTestId("orcid-queue-target").textContent).toBe(ORCID);
    expect(screen.getByTestId("orcid-queue-confirm").textContent).toBe("ConfirmC");
    expect(screen.getByTestId("orcid-compare-bar-hint").textContent).toBe(
      "C and X act on the candidate being compared · J / K to move · Z to undo",
    );
    // What we know, then the candidate: three columns, no iD on file.
    expect(heads()).toHaveLength(3);
    expect(heads()[1]).toContain("The person every iD is checked against");
    expect(heads()[2]).toContain("Comparing · candidate 1 of 2");
    expect(heads()[2]).toContain(`Mara Quill · ${ORCID}`);
    for (const row of within(compare).getAllByRole("row")) expect(row.children).toHaveLength(3);
  });

  it("Compare switches the compared candidate, the compare columns and the works", async () => {
    mount([TWO()]);
    await ready();
    expect(cells("orcid-compare-row-works")[1]).toContain("7 of 12 accepted in ReCiter");
    expect(cells("orcid-compare-row-institutions")[1]).toContain("Example Medical College");
    fireEvent.click(screen.getByTestId(`orcid-compare-switch-${OTHER}`));
    expect(cand(OTHER).getAttribute("aria-current")).toBe("true");
    expect(cells(`orcid-compare-candidate-${OTHER}`)[4]).toBe("Comparing");
    expect(cells(`orcid-compare-candidate-${ORCID}`)[4]).toBe("CompareNot this person");
    expect(screen.getByTestId("orcid-queue-target").textContent).toBe(OTHER);
    expect(heads()[2]).toContain("Comparing · candidate 2 of 2");
    expect(heads()[2]).toContain(`Mara T. Quill · ${OTHER}`);
    expect(heads()[2]).toContain("Moderate");
    expect(cells("orcid-compare-row-name")[1]).toContain("Mara T. Quill");
    expect(cells("orcid-compare-row-works")[1]).toContain("3 of 9 accepted in ReCiter");
    // 3 of the record's 9; 2 of the scholar's 20 confirmed publications.
    expect(screen.getByTestId("orcid-compare-shares").textContent).toBe(
      "33% of the record is theirs · 10% of their papers are on it",
    );
    expect(cells("orcid-compare-row-institutions")[1]).toBe(
      "No matching institution on the record",
    );
    expect(screen.getByTestId("orcid-compare-works-candidate").textContent).toContain(
      `Compared candidate · ${OTHER}`,
    );
    expect(screen.getByTestId("orcid-compare-works-candidate").textContent).toContain(
      "The record’s 9 works",
    );
    // The table's shared count compares that row and lists the works it counts.
    fireEvent.click(within(cand(ORCID)).getByRole("button", { name: /7 shared/ }));
    expect(screen.getByTestId("orcid-queue-target").textContent).toBe(ORCID);
    expect(document.activeElement).toBe(screen.getByTestId("orcid-compare-list-accepted"));
  });

  it("an iD on file adds the on-file column and the replace wording", async () => {
    const { posts } = mount([HELD(), NEXT]);
    const compare = await ready();
    expect(screen.getByTestId("orcid-compare-case").textContent).toBe(
      "1 candidate · different iD on file",
    );
    // One candidate is still a table: its row is the one compared.
    expect(cells(`orcid-compare-candidate-${ORCID}`)[4]).toBe("Comparing");
    expect(heads()).toHaveLength(4);
    for (const row of within(compare).getAllByRole("row")) expect(row.children).toHaveLength(4);
    const onFile = screen.getByTestId("orcid-compare-onfile-head");
    expect(onFile.textContent).toContain(
      `On fileM Quill · ${FILED} ↗Not scored yet by the weekly evidence runConfirmed by a librarian (Lee Librarian lb0009) on Mar 2, 2026`,
    );
    // How the iD got on file is always in view, above the replace.
    expect(screen.getByTestId("orcid-compare-onfile-how").querySelectorAll(".font-mono")).toHaveLength(
      1,
    );
    expect(onFile.querySelector("a")!.getAttribute("href")).toBe(`https://orcid.org/${FILED}`);
    // Not scored: every on-file cell says so in place; nothing is invented.
    expect(cells("orcid-compare-row-name")[1]).toBe("M QuillNot scored yet");
    for (const row of ["institutions", "works", "byline", "title", "degrees", "years"])
      expect(cells(`orcid-compare-row-${row}`)[1]).toBe("Not scored yet");
    expect(screen.getByTestId("orcid-compare-onfile-unscored").textContent).toContain(
      "not scored yet by the weekly evidence run",
    );
    expect(screen.queryByTestId("orcid-compare-works-onfile")).toBeNull();
    // Contested: Context is open, and says why.
    const context = screen.getByTestId("orcid-compare-context");
    expect(context.getAttribute("aria-expanded")).toBe("true");
    expect(context.textContent).toBe(
      "Context3 fields, not scored. Open because a different iD is on file",
    );
    // Not scored: no stored sources, so Where it came from has no on-file line.
    fireEvent.click(screen.getByTestId("orcid-compare-origin"));
    expect(screen.queryByTestId("orcid-compare-origin-onfile")).toBeNull();
    // The existing replace wording and write; a replace cannot be undone here.
    expect(screen.getByTestId("orcid-queue-confirm").textContent).toBe("Replace with this iDC");
    expect(screen.queryByTestId("orcid-queue-also-dismiss")).toBeNull();
    expect(screen.queryByTestId("orcid-queue-none")).toBeNull();
    expect(screen.getByTestId("orcid-compare-bar-hint").textContent).toContain(
      "A replace, and any rejections made with it, cannot be undone with Z.",
    );
    fireEvent.click(screen.getByTestId("orcid-queue-confirm"));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]!.body).toEqual({
      cwid: "mq0001",
      orcid: ORCID,
      decision: "confirm",
      replace: true,
    });
    await screen.findByTestId("orcid-queue-card-nx0002");
    expect(screen.getByTestId("orcid-queue-status").textContent).toContain("Replaced.");
    expect(screen.queryByTestId("orcid-queue-status-undo")).toBeNull();
    fireEvent.keyDown(window, { key: "z" });
    expect(posts()).toHaveLength(1);
    // Back on the scholar: what was decided, in the replace wording.
    fireEvent.click(screen.getByTestId("orcid-queue-item-mq0001"));
    expect((await screen.findByTestId("orcid-queue-resolved")).textContent).toBe(
      `Replaced with ${ORCID}. Reaches WCM Identity overnight.`,
    );
    expect(cells(`orcid-compare-candidate-${ORCID}`)[4]).toBe("Replaced the iD on file");
  });

  it("a scored iD on file: its own facts in each row, and a works bar of its own", async () => {
    mount([HELD({ onFileRow: FILED_ROW })]);
    await ready();
    const onFile = screen.getByTestId("orcid-compare-onfile-head");
    expect(onFile.textContent).toContain(`On fileM Quill · ${FILED} ↗ThinConfirmed by a librarian (Lee Librarian lb0009) on Mar 2, 2026`);
    expect(cells("orcid-compare-row-name")[1]).toBe("M QuillSame surname, full given name");
    expect(cells("orcid-compare-row-institutions")[1]).toBe(
      "No matching institution on the record",
    );
    const [, held, theirs] = cells("orcid-compare-row-works");
    expect(held).toContain("1 of 3 accepted in ReCiter");
    expect(held).toContain("1 rejected· 1 not retrieved, in PubMed");
    expect(theirs).toContain("7 of 12 accepted in ReCiter");
    // Both percentages, for each iD: the on-file iD's 1 shared paper, both confirmed
    // counts over the scholar's 20.
    expect(screen.getByTestId("orcid-compare-shares-onfile").textContent).toBe(
      "33% of the record is theirs · 10% of their papers are on it",
    );
    expect(screen.getByTestId("orcid-compare-shares").textContent).toBe(
      "58% of the record is theirs · 5% of their papers are on it",
    );
    expect(cells("orcid-compare-row-byline")[1]).toBe("No accepted paper prints this iD");
    // What the run does not keep is said so, never "not on the record".
    expect(cells("orcid-compare-row-title")[1]).toBe("Not stored from the ORCID record");
    expect(cells("orcid-compare-row-years")[1]).toBe("Not stored from the ORCID record");
    // One bar per iD, each with its own chips; both rejected lists are always
    // shown, with the re-review link.
    const mine = within(screen.getByTestId("orcid-compare-works-candidate"));
    const theirsBar = within(screen.getByTestId("orcid-compare-works-onfile"));
    expect(screen.getByTestId("orcid-compare-works-onfile").textContent).toContain(
      `On file · ${FILED}`,
    );
    expect(mine.getByTestId("orcid-compare-chip-accepted").textContent).toBe("Accepted7");
    expect(theirsBar.getByTestId("orcid-compare-chip-accepted-onfile").textContent).toBe(
      "Accepted1",
    );
    expect(mine.getByTestId("orcid-compare-list-rejected").textContent).toContain(
      "A rejected paper",
    );
    const filedRejected = theirsBar.getByTestId("orcid-compare-list-rejected-onfile");
    expect(filedRejected.getAttribute("aria-label")).toBe("On file: Rejected in ReCiter, 1");
    expect(filedRejected.textContent).toContain("A paper the on-file record lists");
    expect(within(filedRejected).getByTestId("orcid-compare-rejected-pm").textContent).toBe(
      "Re-review it in Publication Manager ↗",
    );
    // A chip filters its own iD's list only.
    fireEvent.click(theirsBar.getByTestId("orcid-compare-chip-accepted-onfile"));
    expect(theirsBar.getByTestId("orcid-compare-list-accepted-onfile")).toBeTruthy();
    expect(screen.queryByTestId("orcid-compare-list-accepted")).toBeNull();
    fireEvent.click(screen.getByTestId("orcid-compare-shared"));
    expect(screen.getByTestId("orcid-compare-list-accepted")).toBeTruthy();
    expect(screen.queryByTestId("orcid-compare-list-accepted-onfile")).toBeNull();
  });

  it("a scored iD on file whose evidence stores no name: the name ORCID gave, in the header and the Name row", async () => {
    mount([
      HELD({
        onFile: { ...ON_FILE, name: "Hal Held" },
        onFileRow: { ...FILED_ROW, detail: null },
      }),
    ]);
    await ready();
    expect(screen.getByTestId("orcid-compare-onfile-head").textContent).toContain("Hal Held");
    expect(cells("orcid-compare-row-name")[1]).toBe("Hal HeldSame surname, full given name");
    // The on-file iD is not in the queue: scored date only, and where it was found.
    fireEvent.click(screen.getByTestId("orcid-compare-origin"));
    expect(screen.getByTestId("orcid-compare-origin-onfile").textContent).toMatch(
      new RegExp(`^On file ${FILED} · Found by `),
    );
  });

  it("the other candidates can be rejected as the scholar's duplicate records, as on today's card", async () => {
    const { posts } = mount([TWO()]);
    await ready();
    const as = screen.getByTestId("orcid-queue-others-as") as HTMLSelectElement;
    expect(as.value).toBe("not_me");
    expect(screen.getByTestId("orcid-queue-also-dismiss").parentElement!.textContent).toBe(
      "Reject the other candidateas not this personas duplicate records of this scholar",
    );
    fireEvent.change(as, { target: { value: "retire" } });
    fireEvent.click(screen.getByTestId("orcid-queue-confirm"));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]!.body).toEqual({
      cwid: "mq0001",
      orcid: ORCID,
      decision: "confirm",
      dismissOthers: [OTHER],
      retireOthers: true,
    });
    expect((await screen.findByTestId("orcid-queue-resolved")).textContent).toBe(
      `Confirmed ${ORCID}. Reaches WCM Identity overnight. 1 other candidate retired as a duplicate record of this scholar.`,
    );
    expect(cells(`orcid-compare-candidate-${OTHER}`)[4]).toBe("Retired: duplicate record");
    expect(screen.getByTestId("orcid-queue-status").textContent).toContain(
      "The other iD is retired as duplicate records.",
    );
  });

  it("weaker candidates wait behind Show N weaker; with nothing Moderate or better, all are listed", async () => {
    const allWeak = CARD({ cwid: "wk0008", name: "Wes Weak", facts: facts(THIN, AWAY) }, WEAK);
    mount([FOUR(), allWeak]);
    fireEvent.click(screen.getByTestId("orcid-queue-item-mq0001"));
    await ready();
    const listed = () =>
      [
        ...screen
          .getByTestId("orcid-compare-candidates")
          .querySelectorAll('[data-testid^="orcid-compare-candidate-"]'),
      ].map((x) => x.getAttribute("data-testid")!.replace("orcid-compare-candidate-", ""));
    expect(listed()).toEqual([ORCID, OTHER]);
    const more = screen.getByTestId("orcid-compare-weaker");
    expect(more.textContent).toBe("Show 2 weaker: 1 Thin, 1 Conflicting");
    expect(more.getAttribute("aria-expanded")).toBe("false");
    // The folded ones are still among "the other 3".
    expect(screen.getByTestId("orcid-queue-also-dismiss").parentElement!.textContent).toBe(
      "Reject the other 3 candidatesas not this personas duplicate records of this scholar",
    );
    fireEvent.click(more);
    expect(listed()).toEqual([ORCID, OTHER, THIN, AWAY]);
    expect(cells(`orcid-compare-candidate-${THIN}`).slice(1, 4)).toEqual([
      "Thin",
      // An earlier run's row stores no name.
      "Name not publicAgrees: same surname, full given name",
      "0 of 4",
    ]);
    expect(cells(`orcid-compare-candidate-${AWAY}`)[3]).toBe("No works on the record");
    expect(more.textContent).toBe("Hide the weaker candidates");
    fireEvent.click(more);
    expect(listed()).toEqual([ORCID, OTHER]);
    fireEvent.click(screen.getByTestId("orcid-queue-item-wk0008"));
    await ready("wk0008");
    expect(listed()).toEqual([THIN, AWAY]);
    expect(screen.queryByTestId("orcid-compare-weaker")).toBeNull();
  });

  it("the primary acts on the compared candidate; ticked, Reject the other N rules out the rest in the same write, and Z undoes all of it", async () => {
    const { posts } = mount([FOUR(), NEXT]);
    await ready();
    const box = screen.getByTestId("orcid-queue-also-dismiss") as HTMLInputElement;
    expect(box.checked).toBe(true);
    fireEvent.click(screen.getByTestId(`orcid-compare-switch-${OTHER}`));
    fireEvent.click(screen.getByTestId("orcid-queue-confirm"));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]).toEqual({
      url: "/api/edit/orcid-queue/decide",
      body: {
        cwid: "mq0001",
        orcid: OTHER,
        decision: "confirm",
        dismissOthers: [ORCID, THIN, AWAY],
      },
    });
    await screen.findByTestId("orcid-queue-card-nx0002");
    expect(screen.getByTestId("orcid-queue-status").textContent).toContain(
      "The other 3 iDs are marked not this person.",
    );
    // One undo takes back the confirm and every rejection made with it.
    fireEvent.keyDown(window, { key: "z" });
    await waitFor(() => expect(posts()).toHaveLength(2));
    expect(posts()[1]).toEqual({
      url: "/api/edit/orcid-queue/undo",
      body: { items: [{ cwid: "mq0001", confirmed: OTHER, dismissed: [ORCID, THIN, AWAY] }] },
    });
    await ready();
    expect(screen.getByTestId("orcid-queue-decision-bar")).toBeTruthy();
    expect(cells(`orcid-compare-candidate-${ORCID}`)[4]).toBe("Comparing");
  });

  it("unticked, the other candidates are left open", async () => {
    const { posts } = mount([FOUR()]);
    await ready();
    fireEvent.click(screen.getByTestId("orcid-queue-also-dismiss"));
    fireEvent.click(screen.getByTestId("orcid-queue-confirm"));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]!.body).toEqual({ cwid: "mq0001", orcid: ORCID, decision: "confirm" });
    expect((await screen.findByTestId("orcid-queue-resolved")).textContent).toBe(
      `Confirmed ${ORCID}. Reaches WCM Identity overnight.`,
    );
    expect(cells(`orcid-compare-candidate-${ORCID}`)[4]).toBe("Confirmed");
    // The other row is undecided, and shown as such.
    expect(cells(`orcid-compare-candidate-${OTHER}`)[4]).toBe("Compare");
  });

  it("an iD another record holds: the banner opens the look-up for that iD", async () => {
    mount([FOUR(), NEXT], { lookup: true, refuse: { status: 409, error: "held_by_other" } });
    await ready();
    fireEvent.click(screen.getByTestId("orcid-queue-confirm"));
    fireEvent.click(await screen.findByTestId("orcid-queue-error-held-lookup"));
    expect(screen.queryByTestId("orcid-queue-error")).toBeNull();
    expect((screen.getByTestId("orcid-lookup-box") as HTMLInputElement).value).toBe(ORCID);
  });

  it("a refused write is reported and nothing is marked decided", async () => {
    const { posts } = mount([FOUR(), NEXT], {
      refuse: { status: 404, error: "other_not_in_queue" },
    });
    await ready();
    fireEvent.click(screen.getByTestId("orcid-queue-confirm"));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]!.body.dismissOthers).toEqual([OTHER, THIN, AWAY]);
    expect((await screen.findByTestId("orcid-queue-error")).textContent).toContain(
      "One of this scholar's other iDs left the queue since the page loaded. Reload and try again.",
    );
    // One request, refused whole: no toast, no undo, still on the scholar, every row open.
    expect(screen.queryByTestId("orcid-queue-status")).toBeNull();
    expect(screen.queryByTestId("orcid-queue-resolved")).toBeNull();
    expect(screen.getByTestId("orcid-queue-card-mq0001")).toBeTruthy();
    expect(screen.getByTestId("orcid-queue-decision-bar")).toBeTruthy();
    expect(cells(`orcid-compare-candidate-${ORCID}`)[4]).toBe("Comparing");
    expect(cells(`orcid-compare-candidate-${OTHER}`)[4]).toBe("CompareNot this person");
    expect(posts()).toHaveLength(1);
  });

  it("more than 20 others: the box is off with the reason, and nothing is split into several writes", async () => {
    const many = Array.from({ length: 22 }, (_, i) => ({
      ...ROW,
      orcid: `0000-0003-0000-1${String(i).padStart(3, "0")}`,
      band: "moderate" as const,
    }));
    const { posts } = mount([CARD({ facts: facts(...many.map((r) => r.orcid)) }, many)]);
    await ready();
    const box = screen.getByTestId("orcid-queue-also-dismiss") as HTMLInputElement;
    expect(box.checked).toBe(false);
    expect(box.disabled).toBe(true);
    expect(box.parentElement!.textContent).toBe(
      "Reject the other 21 candidates (more than 20 cannot be rejected in one step: use Not this person on each)",
    );
    fireEvent.click(screen.getByTestId("orcid-queue-confirm"));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]!.body).toEqual({
      cwid: "mq0001",
      orcid: many[0]!.orcid,
      decision: "confirm",
    });
  });

  it("C and X act on the compared candidate; N is None of these", async () => {
    const { posts } = mount([TWO(), NEXT]);
    await ready();
    fireEvent.click(screen.getByTestId(`orcid-compare-switch-${OTHER}`));
    fireEvent.keyDown(window, { key: "x" });
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]!.body).toEqual({ cwid: "mq0001", orcid: OTHER, decision: "dismiss" });
    // One left open: still on the scholar, and the compare falls to it.
    await waitFor(() =>
      expect(cells(`orcid-compare-candidate-${OTHER}`)[4]).toBe("Not this person"),
    );
    expect(cand(OTHER).querySelector("button")).toBeNull();
    expect(screen.getByTestId("orcid-queue-target").textContent).toBe(ORCID);
    expect(cells(`orcid-compare-candidate-${ORCID}`)[4]).toBe("Comparing");
    // Nothing else is open: no box, no None of these, and N does nothing.
    expect(screen.queryByTestId("orcid-queue-also-dismiss")).toBeNull();
    expect(screen.queryByTestId("orcid-queue-none")).toBeNull();
    fireEvent.keyDown(window, { key: "n" });
    fireEvent.keyDown(window, { key: "c" });
    await waitFor(() => expect(posts()).toHaveLength(2));
    expect(posts()[1]!.body).toEqual({ cwid: "mq0001", orcid: ORCID, decision: "confirm" });
    await screen.findByTestId("orcid-queue-card-nx0002");
    cleanup();

    const again = mount([TWO(), NEXT]);
    await ready();
    expect(screen.getByTestId("orcid-queue-none").textContent).toBe("None of these N");
    fireEvent.keyDown(window, { key: "n" });
    await waitFor(() => expect(again.posts()).toHaveLength(1));
    expect(again.posts()[0]!.body).toEqual({
      cwid: "mq0001",
      orcid: ORCID,
      decision: "dismiss",
      dismissOthers: [OTHER],
      noneOfThese: true,
    });
    await screen.findByTestId("orcid-queue-card-nx0002");
    fireEvent.click(screen.getByTestId("orcid-queue-item-mq0001"));
    expect((await screen.findByTestId("orcid-queue-resolved")).textContent).toBe(
      "All 2 candidate iDs marked Not this person. They won't be suggested again.",
    );
  });

  it("a row's Not this person rules out that candidate alone", async () => {
    const { posts } = mount([FOUR()]);
    await ready();
    fireEvent.click(screen.getByTestId(`orcid-compare-reject-${OTHER}`));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]!.body).toEqual({ cwid: "mq0001", orcid: OTHER, decision: "dismiss" });
    await waitFor(() =>
      expect(cells(`orcid-compare-candidate-${OTHER}`)[4]).toBe("Not this person"),
    );
    expect(screen.getByTestId("orcid-queue-target").textContent).toBe(ORCID);
    expect(screen.getByTestId("orcid-queue-also-dismiss").parentElement!.textContent).toBe(
      "Reject the other 2 candidatesas not this personas duplicate records of this scholar",
    );
  });

  it("Context is open when the decision is contested", async () => {
    // Two Strong candidates with no competitor: still open.
    mount([CARD({ facts: facts(ORCID, OTHER) }, [ROW, { ...ROW, orcid: OTHER }])]);
    await ready();
    const context = screen.getByTestId("orcid-compare-context");
    expect(context.getAttribute("aria-expanded")).toBe("true");
    expect(context.textContent).toBe(
      "Context3 fields, not scored. Open because more than one candidate competes",
    );
    expect(screen.getByTestId("orcid-compare-row-years")).toBeTruthy();
    fireEvent.click(context);
    expect(context.textContent).toBe("Context3 fields, not scored");
  });

  it("a competing scholar's name opens them in this page; one outside the viewer's units is not named", async () => {
    const rival: OrcidQueueRow = {
      ...ROW,
      band: "moderate",
      competitor: true,
      competitors: [
        { cwid: "ot0005", name: "Ola Other", shared: 4, reason: "same_surname" },
        { cwid: null, name: null, shared: 5, reason: "same_surname", outOfScope: true },
      ],
    };
    mount([CARD({ facts: facts(ORCID) }, [rival])], { lookup: true });
    await ready();
    const callout = within(screen.getByTestId("orcid-queue-competitor"));
    const link = callout.getByTestId("orcid-queue-open-scholar-ot0005");
    expect(link.textContent).toBe("Ola Other");
    expect(callout.getByText("ot0005").className).toContain("font-mono");
    // Not named, no link.
    expect(screen.getByTestId("orcid-queue-competitor").textContent).toContain(
      "Someone outside your units",
    );
    // Not in the To review list: the look-up says where they are.
    fireEvent.click(link);
    expect((screen.getByTestId("orcid-lookup-box") as HTMLInputElement).value).toBe("ot0005");
    expect(screen.getByTestId("orcid-lookup")).toBeTruthy();
  });

  it("without the look-up a competing scholar is a name, as before", async () => {
    const rival: OrcidQueueRow = {
      ...ROW,
      band: "moderate",
      competitor: true,
      competitors: [{ cwid: "ot0005", name: "Ola Other", shared: 4, reason: "same_surname" }],
    };
    mount([CARD({ facts: facts(ORCID) }, [rival])]);
    await ready();
    expect(screen.queryByTestId("orcid-queue-open-scholar-ot0005")).toBeNull();
    expect(screen.getByTestId("orcid-queue-competitor").textContent).toContain("Ola Other ot0005");
  });

  it("a competitor of the compared candidate: Compare on the other iD, Belongs to only in scope", async () => {
    const rival: OrcidQueueRow = {
      ...ROW,
      band: "moderate",
      competitor: true,
      competitorOrcids: [{ orcid: OTHER, shared: 3 }],
      competitors: [
        { cwid: null, name: null, shared: 5, reason: "same_id", outOfScope: true },
      ],
    };
    const { posts } = mount([CARD({ facts: facts(ORCID, OTHER) }, [rival, SECOND])], {
      scoped: true,
    });
    await ready();
    expect(cells(`orcid-compare-candidate-${ORCID}`)[0]).toBe(
      `${ORCID} ↗Best matchCompetitor: another plausible iD; iD shared with another scholar`,
    );
    const callout = within(screen.getByTestId("orcid-queue-competitor"));
    expect(screen.getByTestId("orcid-queue-competitor").textContent).toContain(
      "Someone outside your units",
    );
    expect(screen.getByTestId("orcid-queue-competitor").textContent).toContain(
      "A librarian decides an iD shared with this person.",
    );
    expect(callout.queryByRole("button", { name: /Belongs to/ })).toBeNull();
    expect(callout.queryByRole("button", { name: "Not either" })).toBeNull();
    fireEvent.click(callout.getByRole("button", { name: "Compare" }));
    expect(screen.getByTestId("orcid-queue-target").textContent).toBe(OTHER);
    expect(posts()).toHaveLength(0);
  });

  it("a unit administrator gets the same card", async () => {
    const card = () => HELD({ onFileRow: FILED_ROW }, [ROW, SECOND]);
    mount([card()]);
    await ready();
    const full = screen.getByTestId("orcid-queue-card-mq0001").innerHTML;
    cleanup();
    const { posts } = mount([card()], { scoped: true });
    await ready();
    expect(screen.queryByTestId("orcid-queue-mode-bulk")).toBeNull();
    expect(screen.getByTestId("orcid-queue-card-mq0001").innerHTML).toBe(full);
    // The same write as a superuser's.
    fireEvent.click(screen.getByTestId("orcid-queue-confirm"));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]!.body).toEqual({
      cwid: "mq0001",
      orcid: ORCID,
      decision: "confirm",
      replace: true,
      dismissOthers: [OTHER],
    });
  });

  it("read-only under View as: Compare still works; no decision bar, no Not this person, no shortcuts", async () => {
    const { posts } = mount([TWO()], { readOnly: true });
    await ready();
    expect(screen.queryByTestId("orcid-queue-decision-bar")).toBeNull();
    expect(screen.queryByTestId("orcid-queue-also-dismiss")).toBeNull();
    expect(cells(`orcid-compare-candidate-${OTHER}`)[4]).toBe("Compare");
    fireEvent.click(screen.getByTestId(`orcid-compare-switch-${OTHER}`));
    expect(heads()[2]).toContain("Comparing · candidate 2 of 2");
    expect(cells(`orcid-compare-candidate-${ORCID}`)[4]).toBe("Compare");
    for (const key of ["c", "x", "n"]) fireEvent.keyDown(window, { key });
    expect(posts()).toHaveLength(0);
  });
});
