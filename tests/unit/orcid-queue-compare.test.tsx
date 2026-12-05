/**
 * `ORCID_COMPARE_VIEW` on the ORCID queue (`/edit/orcid-queue`): the four-label
 * evidence scale and the one-candidate compare card.
 *
 *   - Labels: a rename over the same stored bands. Strong covers email verified
 *     and strong, Moderate covers shared papers and moderate, Weak splits into
 *     Thin and Conflicting. The Confidence filter offers one option per label
 *     and still filters on stored bands. Off (the default), every name is
 *     today's.
 *
 * Fixture people and iDs are invented.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";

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
      orcid: { name: "Northfield University", kind: "education", start: 2008, end: 2012 },
      ours: { name: "Northfield University", source: "education" },
    },
  ],
  institutionEmail: null,
  email: null,
  shared: [
    { pmid: "101", doi: "10.1/a", title: "A shared paper", year: 2020, journal: "J Example" },
    { pmid: "102", doi: null, title: "Another shared paper", year: 2019, journal: null },
  ],
  byline: {
    papers: [{ pmid: "101", doi: "10.1/a", title: "A shared paper", year: 2020, journal: "J Example" }],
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
    { title: "A pending paper", year: 2025, doi: "10.9/p", pmid: "901", source: "Crossref", status: "pending" },
    { title: "A rejected paper", year: 2024, doi: null, pmid: "902", source: null, status: "rejected" },
    { title: "A paper PubMed lacks", year: 2023, doi: "10.9/n", pmid: null, source: null, status: "not_in_pubmed" },
    { title: "A paper never retrieved", year: 2022, doi: null, pmid: "903", source: null, status: "not_retrieved" },
  ],
  sources: ["orcid_works", "rpm_inferred"],
  detail: DETAIL,
  onFileOrcid: null,
  autoConfirmed: false,
};

const CARD = (over: Partial<OrcidQueueCard> = {}, rows: OrcidQueueRow[] = [ROW]): OrcidQueueCard => ({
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
  ...over,
});

const summaryOf = (c: OrcidQueueCard, over: Partial<OrcidQueueSummary> = {}): OrcidQueueSummary => ({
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
    expect(tierLabel({ band: "weak", competitor: true, nameAgrees: true }, true)).toBe("Conflicting");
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
