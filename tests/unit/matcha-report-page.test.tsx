/**
 * `/edit/matcha/report` — Matcha Phase 4, the printable scouting report (v2 coverage layout).
 *
 * Pinned here:
 *  - 404 unless BOTH `MATCHA` and `MATCHA_BRIEF` are on; the Matcha read gate, observers allowed;
 *  - the selection is checked against the SAVED result: unknown cwids are ignored, cap 50;
 *  - the rendered HTML never carries a brief note or a researcher email (the officer's own email
 *    on the cover is the only one), nor a score or `removedCount`;
 *  - edited text wins over generated; a PI with no brief renders records only, "No brief drafted."
 *  - the raw paste is never rendered; themes drive the coverage table, gaps callout and amber
 *    card, and all three are hidden when grouping fails (themes null);
 *  - v3 card: topics cite the numbered key papers as [n]; other sources go on an "Also:" line;
 *  - v4 layout: one stat line, "Coverage and fit" (Fit + Awards columns, a total), no shortlist,
 *    one section per tier (Strong = full profile with at most three funding lines; Good / Weak =
 *    compact card), the print stylesheet, and the AI disclaimer exactly once.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { NO_LAB_ANGLE, type BriefRecords } from "@/lib/edit/matcha-brief-types";

const {
  mockGetSession,
  mockSubFindUnique,
  mockSubFindMany,
  mockBriefFindMany,
  mockScholarFindMany,
  mockScholarFindUnique,
  mockPubFindMany,
  mockLoadRecords,
  mockDirectory,
  mockThemes,
  mockLoadFacts,
} = vi.hoisted(() => ({
  mockGetSession: vi.fn(),
  mockSubFindUnique: vi.fn(),
  mockSubFindMany: vi.fn(),
  mockBriefFindMany: vi.fn(),
  mockScholarFindMany: vi.fn(),
  mockScholarFindUnique: vi.fn(),
  mockPubFindMany: vi.fn(),
  mockLoadRecords: vi.fn(),
  mockDirectory: vi.fn(),
  mockThemes: vi.fn(),
  mockLoadFacts: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("__NOT_FOUND__");
  },
  redirect: (url: string) => {
    throw new Error(`__REDIRECT__:${url}`);
  },
}));
vi.mock("@/lib/db", () => ({
  db: {
    read: {
      sponsorMatchSubmission: { findUnique: mockSubFindUnique, findMany: mockSubFindMany },
      matchaBrief: { findMany: mockBriefFindMany },
      scholar: { findMany: mockScholarFindMany, findUnique: mockScholarFindUnique },
      publication: { findMany: mockPubFindMany },
    },
  },
}));
vi.mock("@/lib/auth/effective-identity", () => ({ getEffectiveEditSession: mockGetSession }));
vi.mock("@/lib/edit/authz", () => ({ logEditDenial: vi.fn() }));
vi.mock("@/lib/sources/ldap", () => ({ fetchDirectoryPeopleByCwid: mockDirectory }));
vi.mock("@/components/edit/forbidden-edit-page", () => ({
  ForbiddenEditPage: () => <p>__FORBIDDEN__</p>,
}));
vi.mock("@/lib/api/matcha-report-themes", () => ({ loadReportThemes: mockThemes }));
vi.mock("@/lib/api/matcha-brief", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/matcha-brief")>()),
  loadBriefRecords: mockLoadRecords,
}));

vi.mock("@/lib/api/matcha-person-facts", () => ({ loadMatchaPersonFacts: mockLoadFacts }));

import MatchaReportPage, { generateMetadata } from "@/app/edit/matcha/report/page";
import { briefingSubtitle, printCss, themeColWidth } from "@/components/edit/matcha-report";
import { curatedMethodPills } from "@/lib/api/matcha-report";

const OFFICER = { cwid: "off1", isSuperuser: false, isDeveloper: true };
const OFFICER_EMAIL = "officer@example.org";

const candidate = (cwid: string, fusedScore = 1) => ({
  cwid,
  name: `Cand ${cwid}`,
  profileSlug: `slug-${cwid}`,
  title: "Professor",
  department: "Medicine",
  fusedScore,
  contributions: [{ term: "widgets", rank: 1 }],
  technologyCount: 0,
});

const CONCEPTS = [
  { term: "widgets", kind: "concept", members: ["widgets", "widget assembly"], centrality: 1, weightFactor: 1 },
  { term: "sprockets", kind: "concept", members: ["sprockets"], centrality: 0.5, weightFactor: 1 },
];
const THEMES = [
  { label: "Widget biology", terms: ["widgets"] },
  { label: "Sprocket outcomes", terms: ["sprockets"] },
];

const records = (cwid: string) => ({
  funding: [
    {
      // "b" holds only a foundation award: no mechanism.
      mechanism: cwid === "b" ? null : "R01",
      funder: "NIH",
      title: `Award for ${cwid}`,
      endYear: 2029,
      applId: 111,
      roleLabel: "PI",
    },
  ],
  translation: [],
  secondaryAppointments: [],
  centers: [],
  methods: [],
  trialCount: 0,
});

function setup(opts: {
  candidates: string[];
  briefs?: Record<string, unknown>[];
  contributions?: Record<string, { term: string; rank: number }[]>;
  themes?: typeof THEMES | null;
  requester?: string;
  requesterOverride?: string | null;
  records?: Record<string, Partial<BriefRecords>>;
  /** Fused scores by cwid (default 10, 9, 8, …: every PI strong). */
  scores?: Record<string, number>;
  /** The search's stored purpose (default none: Industry). */
  purpose?: string;
  /** Each candidate's key-paper descriptors, one list per evidence row. */
  descriptorUis?: Record<string, string[][]>;
  scholars?: Record<
    string,
    { preferredName?: string; postnominal?: string | null; hasHeadshot?: boolean | null }
  >;
}) {
  mockThemes.mockResolvedValue(opts.themes === undefined ? THEMES : opts.themes);
  mockSubFindUnique.mockResolvedValue({
    descriptionHash: "h1",
    description: "We want widget collaborators.",
    title: "widget · generated",
    titleOverride: "Industry ask: wave 1",
    requesterOverride: opts.requesterOverride ?? null,
    purpose: opts.purpose ?? null,
  });
  mockSubFindMany.mockImplementation(async (args: { select: Record<string, boolean> }) =>
    args.select.resultKey
      ? [{ id: "r1", resultKey: "k1" }]
      : [
          {
            id: "r1",
            result: {
              ...(opts.requester ? { requester: opts.requester } : {}),
              concepts: CONCEPTS,
              candidates: opts.candidates.map((c, i) => ({
                ...candidate(c, opts.scores?.[c] ?? 10 - i),
                ...(opts.contributions?.[c] ? { contributions: opts.contributions[c] } : {}),
                ...(opts.descriptorUis?.[c]
                  ? {
                      searchEvidence: opts.descriptorUis[c].map((descriptorUis) => ({
                        keyPaper: { descriptorUis },
                      })),
                    }
                  : {}),
              })),
            },
          },
        ],
  );
  mockBriefFindMany.mockImplementation(async (args: { where: { cwid: { in: string[] } } }) =>
    (opts.briefs ?? []).filter((b) => args.where.cwid.in.includes(b.cwid as string)),
  );
  // The mock ignores `select`, so a row carrying an email proves the VIEW never reads it.
  mockScholarFindMany.mockImplementation(async (args: { where: { cwid: { in: string[] } } }) =>
    args.where.cwid.in.map((cwid) => ({
      cwid,
      preferredName: `Dr ${cwid}`,
      postnominal: null,
      primaryTitle: "Professor of Medicine",
      primaryDepartment: "Medicine",
      slug: `slug-${cwid}`,
      hasHeadshot: null,
      email: `${cwid}@researcher.example.org`,
      ...opts.scholars?.[cwid],
    })),
  );
  mockPubFindMany.mockResolvedValue([]);
  mockLoadRecords.mockImplementation(
    async (cwids: string[]) =>
      new Map(cwids.map((c) => [c, { ...records(c), ...opts.records?.[c] }])),
  );
}

const brief = (cwid: string, extra: Record<string, unknown> = {}) => ({
  cwid,
  generated: {
    why: `Generated why for ${cwid}. More.`,
    topics: [
      {
        concept: "widgets",
        text: `Generated topic ${cwid}`,
        sources: [{ kind: "pub", pmid: "999", year: 2024, title: "A cited paper" }],
      },
    ],
    removedCount: 7,
  },
  edited: null,
  note: "PRIVATE NOTE never exported",
  createdAt: new Date("2026-11-02T15:00:00Z"),
  ...extra,
});

async function renderPage(params: Record<string, string>) {
  const tree = await MatchaReportPage({ searchParams: Promise.resolve(params) });
  return renderToStaticMarkup(tree);
}

beforeEach(() => {
  vi.stubEnv("MATCHA", "on");
  vi.stubEnv("MATCHA_BRIEF", "on");
  mockGetSession.mockResolvedValue(OFFICER);
  mockDirectory.mockResolvedValue([
    {
      cwid: "off1",
      name: "Officer One",
      firstName: "Olive",
      lastName: "Officer",
      email: OFFICER_EMAIL,
      title: null,
      dept: "Information Technologies & Services",
    },
  ]);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("Matcha report page", () => {
  it("404s when MATCHA_BRIEF is off", async () => {
    vi.stubEnv("MATCHA_BRIEF", "off");
    setup({ candidates: ["a"] });
    await expect(renderPage({ submissionId: "s1", cwids: "a" })).rejects.toThrow("__NOT_FOUND__");
    expect(mockSubFindUnique).not.toHaveBeenCalled();
  });

  it("404s when MATCHA is off", async () => {
    vi.stubEnv("MATCHA", "off");
    setup({ candidates: ["a"] });
    await expect(renderPage({ submissionId: "s1", cwids: "a" })).rejects.toThrow("__NOT_FOUND__");
  });

  it("refuses a viewer outside the Matcha read gate, and lets an observer read", async () => {
    setup({ candidates: ["a"], briefs: [brief("a")] });
    mockGetSession.mockResolvedValue({ cwid: "x", isSuperuser: false, isDeveloper: false });
    expect(await renderPage({ submissionId: "s1", cwids: "a" })).toContain("__FORBIDDEN__");
    expect(mockSubFindUnique).not.toHaveBeenCalled();

    mockGetSession.mockResolvedValue({ cwid: "obs", isSuperuser: false, isObserver: true });
    const html = await renderPage({ submissionId: "s1", cwids: "a" });
    expect(html).toContain("Generated why for a.");
    // Scoped like Recent: a non-privileged viewer only reaches their own submission.
    expect(mockSubFindUnique.mock.calls[0][0].where).toEqual({ id: "s1", submittedBy: "obs", deletedAt: null });
  });

  it("lets Communications open briefing pages only while MATCHA_PURPOSES is on", async () => {
    setup({ candidates: ["a"], briefs: [brief("a")] });
    const comms = { cwid: "com1", isSuperuser: false, isDeveloper: false, isCommunications: true };
    mockGetSession.mockResolvedValue(comms);
    vi.stubEnv("MATCHA_PURPOSES", "off");
    expect(await renderPage({ submissionId: "s1", cwids: "a" })).toContain("__FORBIDDEN__");

    vi.stubEnv("MATCHA_PURPOSES", "on");
    expect(await renderPage({ submissionId: "s1", cwids: "a" })).toContain("Generated why for a.");
    expect(mockSubFindUnique.mock.calls[0][0].where).toEqual({ id: "s1", submittedBy: "com1", deletedAt: null });
  });

  it("reads only the briefs written in the style of the search's purpose", async () => {
    setup({ candidates: ["a"], briefs: [brief("a")] });
    await renderPage({ submissionId: "s1", cwids: "a" });
    expect(mockBriefFindMany.mock.calls[0][0].where.style).toBe("industry");
  });

  it("prints Donor interest as one briefing page per person, with facts and no fit", async () => {
    setup({ candidates: ["a", "b"], briefs: [brief("a")], purpose: "donor" });
    mockLoadFacts.mockResolvedValue(
      new Map([
        [
          "a",
          {
            leadershipTitles: ["Chief, Example Division"],
            namedProfessorship: null,
            honors: [
              { name: "Fellow", organization: "Example Society", year: 2025 },
              { name: "Member", organization: "Example Academy", year: 2019 },
            ],
            seesPatients: true,
            reach: {
              career: {
                guidelines: {
                  count: 7,
                  fromYear: 2008,
                  toYear: 2021,
                  papers: [{ pmid: "6161", title: "A guideline-cited paper", year: 2021 }],
                },
              },
              openTrials: [{ title: "An example trial", nctNumber: "NCT00000002" }],
              recentClip: {
                title: "An example clip",
                url: "https://example.org/n/1",
                outlet: "Example News",
                year: 2026,
              },
            },
          },
        ],
      ]),
    );
    const html = await renderPage({ submissionId: "s1", cwids: "a,b" });
    // The Donor set by name, with the lists, and each person's own on-topic descriptors (none
    // in this stored run).
    expect(mockLoadFacts).toHaveBeenCalledWith(["a", "b"], {
      parts: ["reach"],
      descriptorUisByCwid: new Map([
        ["a", []],
        ["b", []],
      ]),
      listPapers: true,
    });
    expect(mockBriefFindMany.mock.calls[0][0].where.style).toBe("donor");
    expect((html.match(/<article[^>]*data-report-pi="briefing"/g) ?? []).length).toBe(2);
    expect(html).toContain("Matcha briefing pages");
    expect(html).toContain("What they do, in plain language");
    expect(html).toContain("Generated why for a.");
    expect(html).toContain("Chief, Example Division");
    expect(html).toContain("Honors · 2");
    expect(html).toContain("Fellow, Example Society, 2025");
    expect(html).toContain("Sees patients");
    // Reach: the trials led, the count with its years and the papers it counts, the clip.
    expect(html).toContain("Open trials led · 1");
    expect(html).toContain("https://clinicaltrials.gov/study/NCT00000002");
    expect(html).toContain("7 papers cited in guidelines (2008 to 2021)");
    expect(html).toContain("https://pubmed.ncbi.nlm.nih.gov/6161/");
    expect(html).toContain("+6 more on Scholars");
    expect(html).toContain("An example clip");
    expect((html.match(/data-report-reach/g) ?? []).length).toBe(1);
    expect(html).toContain("Award for a");
    // Donor reads no clinical record, so prints no clinical section.
    expect(html).not.toMatch(/data-report-clinical|data-report-topic-trials/);
    // b has no brief and no facts: the page says so and lists nothing it does not know.
    expect(html).toContain("No brief drafted.");
    // No fit, coverage table, technology or angle.
    const body = html.split("</style>")[1];
    expect(body).not.toMatch(/Strong fit|Coverage and fit|data-report-coverage|data-report-angle/);
    expect(html).toContain("Matcha briefing pages · Weill Cornell Medicine");
  });

  it("reads only the reach record for General expertise briefing pages", async () => {
    setup({ candidates: ["a"], briefs: [brief("a")], purpose: "general" });
    mockLoadFacts.mockResolvedValue(new Map());
    const html = await renderPage({ submissionId: "s1", cwids: "a" });
    expect(mockLoadFacts.mock.calls[0][1].parts).toEqual(["reach"]);
    expect(html).not.toMatch(/data-report-clinical|data-report-topic-trials/);
  });

  it("prints Clinical expertise's profile and trials led on the topic, from each person's own descriptors", async () => {
    setup({
      candidates: ["a", "b"],
      briefs: [brief("a"), brief("b")],
      purpose: "clinical",
      descriptorUis: {
        a: [
          ["D001", "D002"],
          ["D002", "D003"],
        ],
        b: [["D009"]],
      },
    });
    mockLoadFacts.mockResolvedValue(
      new Map([
        [
          "a",
          {
            leadershipTitles: [],
            namedProfessorship: null,
            honors: [],
            seesPatients: true,
            clinicalProfile: {
              specialties: ["Example Cardiology", "Example Imaging"],
              boardCertifications: [
                { board: "American Board of Example Medicine", specialty: "Example Cardiology" },
              ],
              url: "https://clinical.example.org/doctors/a",
            },
            topicTrials: [
              {
                title: "A Randomized Study of an Example Stent",
                shortTitle: "Example Stent in Example Disease",
                nctNumber: "NCT00000003",
                phase: "Phase 3",
                status: "Recruiting",
                startYear: 2023,
                sponsor: "Acme Pharma",
              },
              { title: "An unregistered example trial", nctNumber: null },
            ],
          },
        ],
        // b: a clinical profile with only the link, and no trials on the topic.
        [
          "b",
          {
            leadershipTitles: [],
            namedProfessorship: null,
            honors: [],
            seesPatients: true,
            clinicalProfile: {
              specialties: [],
              boardCertifications: [],
              url: "https://clinical.example.org/doctors/b",
            },
            topicTrials: [],
          },
        ],
      ]),
    );
    const html = await renderPage({ submissionId: "s1", cwids: "a,b" });
    // The clinical record too, with each person's own de-duplicated descriptors.
    expect(mockLoadFacts).toHaveBeenCalledWith(["a", "b"], {
      parts: ["reach", "clinical"],
      descriptorUisByCwid: new Map([
        ["a", ["D001", "D002", "D003"]],
        ["b", ["D009"]],
      ]),
      listPapers: true,
    });
    expect(mockBriefFindMany.mock.calls[0][0].where.style).toBe("clinical");
    const body = html.split("</style>")[1];
    expect((body.match(/data-report-clinical/g) ?? []).length).toBe(2);
    // The specialty only, never the certifying board; other specialties exclude the boarded one.
    expect(body).toContain("Board certified in Example Cardiology");
    expect(body).not.toContain("American Board of Example Medicine");
    expect(body).toContain("Specialties: Example Imaging");
    expect(body).not.toContain("Specialties: Example Cardiology");
    expect(body).toContain('href="https://clinical.example.org/doctors/a"');
    expect(body).toContain('href="https://clinical.example.org/doctors/b"');
    expect(body).toContain("Clinical profile on weillcornell.org");
    // Trials led on the topic: the short title links to the registry, with phase, status, start.
    expect((body.match(/data-report-topic-trials/g) ?? []).length).toBe(1);
    expect(body).toContain("Trials led on this topic · 2");
    expect(body).toContain("Open, or completed in the last five years.");
    expect(body).toContain("https://clinicaltrials.gov/study/NCT00000003");
    expect(body).toContain("Example Stent in Example Disease");
    expect(body).toContain("Phase 3 · Recruiting · started 2023 · NCT00000003");
    expect(body).toContain("An unregistered example trial");
  });

  it("reads no person facts for the scouting report", async () => {
    setup({ candidates: ["a"], briefs: [brief("a")] });
    await renderPage({ submissionId: "s1", cwids: "a" });
    expect(mockLoadFacts).not.toHaveBeenCalled();
  });

  it("404s a Press comment search, which has no report", async () => {
    setup({ candidates: ["a"], briefs: [brief("a")], purpose: "press" });
    await expect(renderPage({ submissionId: "s1", cwids: "a" })).rejects.toThrow("__NOT_FOUND__");
    expect(mockLoadFacts).not.toHaveBeenCalled();
  });

  it("ignores cwids not in the stored result and caps at 50", async () => {
    const known = Array.from({ length: 60 }, (_, i) => `k${i + 1}`);
    setup({ candidates: known });
    const html = await renderPage({
      submissionId: "s1",
      cwids: ["ghost1", ...known, "ghost2"].join(","),
    });
    const asked = mockBriefFindMany.mock.calls[0][0].where.cwid.in as string[];
    expect(asked).toEqual(known.slice(0, 50));
    expect(mockLoadRecords).toHaveBeenCalledWith(known.slice(0, 50));
    expect(html).not.toContain("ghost");
    expect(html).toContain("Dr k50");
    expect(html).not.toContain("Dr k51");
    expect((html.match(/<article /g) ?? []).length).toBe(50);
  });

  it("renders no notes, no researcher emails, no scores and no removed count", async () => {
    setup({ candidates: ["a", "b"], briefs: [brief("a")] });
    const html = await renderPage({ submissionId: "s1", cwids: "a,b" });
    expect(html).not.toContain("PRIVATE NOTE");
    expect(html).not.toContain("researcher.example.org");
    const emails = html.match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g) ?? [];
    expect(new Set(emails)).toEqual(new Set([OFFICER_EMAIL]));
    expect(html).not.toMatch(/removed|fusedScore/i);
    // Header: the search's Rename, the officer's name. The raw paste is gone.
    expect(html).toContain("Industry ask: wave 1");
    expect(html).toContain("Olive Officer, Information Technologies &amp; Services");
    // The unit is the officer's own directory department, never a hard-coded CTL.
    expect(html).not.toContain("Center for Technology Licensing");
    expect(html).not.toMatch(/reviewed by/i);
    expect(html).toMatch(/<img src="data:image\/svg\+xml;base64,[^"]+" alt="Weill Cornell Medicine"/);
    expect(html).not.toContain("We want widget collaborators.");
    expect(html).toContain("Two Weill Cornell investigators whose published work");
  });

  it("uses edited text over generated, and marks a PI with no brief", async () => {
    setup({
      candidates: ["a", "b"],
      briefs: [
        brief("a", {
          edited: {
            why: "Officer edited why. Second.",
            topics: [{ concept: "", text: "Officer topic", sources: [] }],
          },
        }),
      ],
    });
    const html = await renderPage({ submissionId: "s1", cwids: "a,b" });
    expect(html).toContain("Officer edited why.");
    expect(html).toContain("Officer topic");
    expect(html).not.toContain("Generated why for a");
    expect(html).not.toContain("Generated topic a");
    // b has no brief: records only (its funding still renders), marked.
    expect(html).toContain("Award for b");
    expect(html).toContain("No brief drafted.");
    expect(html).toContain("https://reporter.nih.gov/project-details/111");
  });

  it("renders the coverage table, totals, gaps callout and amber card from the themes", async () => {
    setup({
      candidates: ["a", "b"],
      briefs: [brief("a")],
      contributions: {
        a: [{ term: "widgets", rank: 3 }],
        b: [
          { term: "widgets", rank: 25 },
          { term: "sprockets", rank: 40 },
        ],
      },
    });
    const html = await renderPage({ submissionId: "s1", cwids: "a,b" });
    expect(mockThemes).toHaveBeenCalledWith("h1", CONCEPTS);
    expect(html).toContain("Coverage and fit");
    expect(html).not.toContain("Coverage of your ask");
    expect(html).toContain("against your 3 search terms grouped into two themes.");
    expect((html.match(/data-report-mark="primary"/g) ?? []).length).toBe(1 + 1); // cell + legend
    expect((html.match(/data-report-mark="related"/g) ?? []).length).toBe(2 + 1);
    expect((html.match(/data-report-mark="none"/g) ?? []).length).toBe(1);
    // Totals row: 2 PIs on widgets, 1 on sprockets.
    const totals = /data-report-totals[^]*?<\/tr>/.exec(html)?.[0] ?? "";
    expect(totals).toMatch(/>2<\/td>[^]*>1<\/td>/);
    // Sprocket outcomes has no primary cell: it is the gap, and b is the closest.
    expect(html).toContain("data-report-gaps=");
    expect(html).toContain("works directly on Sprocket outcomes.");
    expect(html).toContain("Dr b&#x27;s work is the closest match on Sprocket outcomes.");
    // The gaps are one paragraph with a bold lead-in, and one amber stat on the stat line.
    expect(html).toMatch(
      /data-report-gaps[^>]*><strong[^>]*>Gaps in this report\.<\/strong> No investigator/,
    );
    expect(html).toMatch(
      /data-report-amber[^>]*><span[^>]*>1<\/span><span[^>]*>theme with no strong match/,
    );
    // Cover: every concept member, with the count; nothing in the footer.
    expect(html).toContain("Search terms (3)");
    expect(html).toContain("widgets, widget assembly, sprockets");
    expect(html).not.toContain("Full search terms");
    const doc = new DOMParser().parseFromString(html, "text/html");
    const cover = doc.querySelector("[data-report-cover]");
    expect(cover?.querySelector("[data-report-search-terms]")).not.toBeNull();
  });

  it("hides coverage, gaps and the amber card when themes are null", async () => {
    setup({ candidates: ["a"], briefs: [brief("a")], themes: null });
    const html = await renderPage({ submissionId: "s1", cwids: "a" });
    // The table still lists every PI with Fit and Awards, just no theme columns or marks.
    expect(html).toContain("Coverage and fit");
    expect(html).toContain("Investigators ranked by fit. Names jump to each profile.");
    expect(html).not.toContain("data-report-mark=");
    expect(html).toContain("data-report-coverage-row");
    expect(html).not.toContain("data-report-gaps=");
    expect(html).not.toContain("data-report-amber=");
    expect(html).not.toContain("Shortlist");
    expect(html).toContain("<article ");
  });

  it("hides the gaps callout and card when every theme has a primary cell", async () => {
    setup({
      candidates: ["a"],
      contributions: { a: [{ term: "widgets", rank: 1 }, { term: "sprockets", rank: 10 }] },
    });
    const html = await renderPage({ submissionId: "s1", cwids: "a" });
    expect(html).toContain("Coverage and fit");
    expect(html).not.toContain("data-report-gaps=");
  });

  it("drops the funding mechanism column for a PI whose awards have none", async () => {
    setup({ candidates: ["a", "b"], briefs: [brief("a"), brief("b")] });
    const html = await renderPage({ submissionId: "s1", cwids: "a,b" });
    expect(html.match(/grid-cols-\[56px_/g)).toHaveLength(1);
  });

  it("numbers key papers and cites them from topics; other sources go on an Also line", async () => {
    setup({
      candidates: ["a"],
      briefs: [
        brief("a", {
          generated: {
            why: "Why a.",
            topics: [
              {
                concept: "widgets",
                text: "Topic one",
                sources: [
                  { kind: "pub", pmid: "11", year: 2024, title: "Widget paper one" },
                  { kind: "pub", pmid: "12", year: 2023, title: "Widget paper two" },
                ],
              },
              {
                concept: "sprockets",
                text: "Topic two",
                sources: [
                  { kind: "pub", pmid: "13", year: 2022, title: "Sprocket paper three" },
                  {
                    kind: "pub",
                    pmid: "14",
                    year: 2025,
                    title: "Widget assembly kinetics in a randomized sprocket cohort of adults.",
                  },
                  { kind: "grant", mechanism: "R01", funder: "NIH", endYear: 2029, applId: 111 },
                ],
              },
              {
                concept: "widgets",
                text: "Topic three",
                sources: [{ kind: "pub", pmid: "12", year: 2023, title: "Widget paper two" }],
              },
              { concept: "widgets", text: "Topic four, unsourced", sources: [] },
            ],
            removedCount: 0,
          },
        }),
      ],
    });
    const html = await renderPage({ submissionId: "s1", cwids: "a" });
    // Key papers: the brief's own pubs, in order, numbered.
    for (const n of [1, 2, 3]) expect(html).toContain(`data-report-paper="${n}"`);
    expect(html).not.toContain('data-report-paper="4"');
    expect(html).toContain(">[1]</span>");
    expect(html).toMatch(
      /2024 · <a href="https:\/\/pubmed\.ncbi\.nlm\.nih\.gov\/11\/"[^>]*>PMID 11 ↗<\/a>/,
    );
    // Topic cites, sorted and de-duplicated.
    expect(html).toMatch(/Topic one <sup data-report-cite="[^"]*"[^>]*>\[1, 2\]<\/sup>/);
    expect(html).toMatch(/Topic two <sup data-report-cite="[^"]*"[^>]*>\[3\]<\/sup>/);
    expect(html).toMatch(/Topic three <sup data-report-cite="[^"]*"[^>]*>\[2\]<\/sup>/);
    // A pub beyond the key papers and a grant: the Also line, clipped, joined with "; ".
    const doc = new DOMParser().parseFromString(html, "text/html");
    const also = doc.querySelectorAll("[data-report-also]");
    expect(also).toHaveLength(1);
    const alsoText = also[0]?.textContent ?? "";
    expect(alsoText).toContain(
      "Also: 2025 · Widget assembly kinetics in a randomized…; R01 (through 2029)",
    );
    // The unsourced topic carries neither cites nor an Also line.
    expect(html).toMatch(/Topic four, unsourced<\/span><\/div>/);
  });

  it("caps funding at two rows (cited first, then latest end), groups stems, links the rest", async () => {
    const award = (
      applId: number,
      mechanism: string,
      funder: string,
      title: string,
      endYear = 2027,
    ) => ({
      mechanism,
      funder,
      title,
      endYear,
      applId,
      roleLabel: "PI",
    });
    // a's brief cites Core B: its group leads, ahead of the later-ending Beta study.
    const citesCoreB = brief("a", {
      generated: {
        ...brief("a").generated,
        topics: [
          {
            concept: "widgets",
            text: "Widget center work",
            sources: [
              { kind: "grant", mechanism: "P50", funder: "NIMHD", endYear: 2028, applId: 3 },
            ],
          },
        ],
      },
    });
    setup({
      candidates: ["a", "b"],
      briefs: [citesCoreB, brief("b")],
      records: {
        a: {
          funding: [
            award(1, "R01", "NIH", "Alpha study", 2028),
            award(2, "P50", "NIMHD", "Widget Center: Core A"),
            award(3, "P50", "NIMHD", "Widget Center: Core B", 2028),
            award(4, "P50", "NIMHD", "Widget Center: Supplement"),
            // Same stem, different funder: not grouped.
            award(5, "P50", "NIDDK", "Widget Center: Core C"),
            award(6, "R01", "NIH", "Beta study", 2029),
            award(7, "U01", "NIH", "Gamma study", 2026),
          ],
          translation: [
            {
              title: "Sprocket imaging device",
              patentStatus: null,
              url: "https://tech.example.org/1",
            },
          ],
        },
      },
    });
    const html = await renderPage({ submissionId: "s1", cwids: "a,b" });
    const cardA = /data-report-cwid="a"[^]*?<\/article>/.exec(html)?.[0] ?? "";
    const cardB = /data-report-cwid="b"[^]*?<\/article>/.exec(html)?.[0] ?? "";
    expect(cardA).toContain("Active funding · 7");
    const doc = new DOMParser().parseFromString(cardA, "text/html");
    const rows = [...doc.querySelectorAll("[data-report-funding-row]")].map((r) =>
      (r.textContent ?? "").replace(/\s+/g, " "),
    );
    expect(rows).toHaveLength(2);
    // Cited group first (its members by end year: Core B 2028, then Core A, Supplement), then
    // the latest-ending award, Beta (2029), ahead of Alpha (2028).
    expect(rows[0]).toContain("Widget Center: Core B, Core A and Supplement (3 awards)");
    expect(rows[1]).toContain("Beta study");
    // A grouped row has no single RePORTER link, and ends at the group's latest year.
    expect(cardA).not.toContain('project-details/2"');
    expect(rows[0]).toMatch(/\(3 awards\)[^]*?to 2028/);
    // The short sponsor rides the line.
    expect(cardA).toMatch(/\(3 awards\)<span[^>]*> · NIMHD<\/span>/);
    expect(rows.join(" ")).not.toContain("Alpha study");
    expect(rows.join(" ")).not.toContain("Core C");
    expect(rows.join(" ")).not.toContain("Gamma study");
    // 7 awards, 4 shown (3 + 1): three more, linked to the profile.
    expect(cardA).toMatch(/href="[^"]*slug-a"[^>]*>\+3 more on Scholars profile ↗<\/a>/);
    // The strip sits after the key-papers rail, full width.
    expect(cardA.indexOf("data-report-funding=")).toBeGreaterThan(cardA.indexOf("Key papers"));
    // Technology: a tinted, labelled box.
    expect(cardA).toContain("Licensable technology");
    expect(cardA).toContain("data-report-tech");
    expect(cardA).toContain("Sprocket imaging device");
    expect(html).not.toContain("Available technology");
    // b's single award fits: no "+N more".
    expect(cardB).toContain("Active funding · 1");
    expect(cardB).not.toContain("more on Scholars profile");
  });

  it("shows the partnership angle under the header (edited wins), and omits it when empty", async () => {
    setup({
      candidates: ["a", "b", "c"],
      briefs: [
        brief("a", {
          generated: { ...brief("a").generated, angle: "Generated angle for a." },
          edited: { angle: "Edited angle for a." },
        }),
        brief("b", { generated: { ...brief("b").generated, angle: "Trial lead with patient data." } }),
        // Drafted before angles existed: no angle at all.
        brief("c"),
      ],
    });
    const html = await renderPage({ submissionId: "s1", cwids: "a,b,c" });
    const card = (cwid: string) =>
      new RegExp(`data-report-cwid="${cwid}"[^]*?</article>`).exec(html)?.[0] ?? "";
    expect(card("a")).toContain("Partnership angle");
    expect(card("a")).toContain("Edited angle for a.");
    // Regular weight, no italics, in the tinted band with the red left border.
    expect(card("a")).toMatch(/data-report-angle[^>]*border-apollo-maroon[^>]*border-l-\[3px\]/);
    const angleP =
      /data-report-angle[^]*?<p class="([^"]*)">Edited angle/.exec(card("a"))?.[1] ?? "";
    expect(angleP).toContain("font-normal");
    expect(angleP).not.toContain("italic");
    expect(card("a")).not.toContain("Generated angle for a.");
    // Directly under the header: before the "Why this investigator" section.
    expect(card("a").indexOf("Edited angle for a.")).toBeLessThan(
      card("a").indexOf("Why this investigator"),
    );
    expect(card("b")).toContain("Trial lead with patient data.");
    expect(card("c")).not.toContain("Partnership angle");
    expect(card("c")).not.toContain("data-report-angle");
  });

  it("prints no angle band, and no role, for a brief whose draft found no laboratory angle", async () => {
    setup({
      candidates: ["a"],
      briefs: [
        brief("a", {
          generated: { ...brief("a").generated, angle: NO_LAB_ANGLE },
          edited: { angleRole: "Stray role" },
        }),
      ],
    });
    const html = await renderPage({ submissionId: "s1", cwids: "a" });
    const card = /data-report-cwid="a"[^]*?<\/article>/.exec(html)?.[0] ?? "";
    expect(card).toContain("Why this investigator");
    expect(card).not.toContain("Partnership angle");
    expect(card).not.toContain("data-report-angle");
    expect(html).not.toContain(NO_LAB_ANGLE);
    expect(html).not.toContain("Stray role");
  });

  it("lists methods as pills (merged, by papers, six then +N more) and omits the section when empty", async () => {
    const m = (name: string, papers: number) => ({ name, category: null, papers });
    setup({
      candidates: ["a", "b", "c"],
      briefs: [brief("a"), brief("b")],
      records: {
        a: {
          methods: [
            m("Mouse models", 14),
            m("Flow cytometry", 1),
            m("Widget assay", 9),
            m("Sprocket imaging", 8),
            m("widget  assay", 3), // exact duplicate by normalized name
            m("Gizmo-tracking", 7),
            m("Cohort design", 6),
            m("Survival analysis", 5),
            m("Gizmo tracking", 2), // punctuation-only duplicate
          ],
          trialCount: 3,
        },
        b: { methods: [], trialCount: 0 },
        c: { methods: [], trialCount: 1 },
      },
    });
    const html = await renderPage({ submissionId: "s1", cwids: "a,b,c" });
    const card = (cwid: string) =>
      new RegExp(`data-report-cwid="${cwid}"[^]*?</article>`).exec(html)?.[0] ?? "";
    const doc = new DOMParser().parseFromString(card("a"), "text/html");
    const row = doc.querySelector('[data-report-pill-row="Methods"]');
    expect(row).not.toBeNull();
    const pills = [...(row?.querySelectorAll("[data-report-pill]") ?? [])].map(
      (p) => p.textContent,
    );
    // 7 distinct methods, by paper count: six shown, one behind the expander.
    expect(pills).toEqual([
      "Mouse models",
      "Widget assay",
      "Sprocket imaging",
      "Gizmo-tracking",
      "Cohort design",
      "Survival analysis",
      "Flow cytometry",
    ]);
    const more = row?.querySelector("details[data-report-more-methods]");
    expect(more?.querySelector("summary")?.textContent).toBe("+1 more");
    expect(more?.querySelectorAll("[data-report-pill]")).toHaveLength(1);
    expect(card("a")).toContain("3 clinical trials on record");
    expect(card("a").indexOf("Suggested discussion topics")).toBeLessThan(
      card("a").indexOf("Methods and data"),
    );
    expect(card("b")).not.toContain("Methods and data");
    // Records, not the brief: shown for a PI with no brief; a single trial reads singular.
    expect(card("c")).toContain("1 clinical trial on record");
    expect(card("c")).not.toContain("data-report-pill-row");
  });

  it("bolds the angle role and splits data sources above methods when the brief labels them", async () => {
    const m = (name: string, papers: number) => ({ name, category: null, papers });
    setup({
      candidates: ["a", "b"],
      briefs: [
        brief("a", {
          generated: {
            ...brief("a").generated,
            angle: "Could lead a trial using the gizmo registry.",
            angleRole: "Clinical-trial lead",
            dataSources: ["Gizmo registry"],
          },
        }),
        brief("b", { generated: { ...brief("b").generated, angle: "Could advise on widgets." } }),
      ],
      records: {
        a: { methods: [m("Mouse models", 9), m("Gizmo registry", 4)], trialCount: 0 },
        b: { methods: [m("Mouse models", 9), m("Gizmo registry", 4)], trialCount: 0 },
      },
    });
    const html = await renderPage({ submissionId: "s1", cwids: "a,b" });
    const card = (cwid: string) =>
      new DOMParser().parseFromString(
        new RegExp(`data-report-cwid="${cwid}"[^]*?</article>`).exec(html)?.[0] ?? "",
        "text/html",
      );
    const pills = (d: Document, label: string) =>
      [...d.querySelectorAll(`[data-report-pill-row="${label}"] [data-report-pill]`)].map(
        (p) => p.textContent,
      );
    const a = card("a");
    // "<strong>Role.</strong> Sentence": the role gains its closing period.
    expect(a.querySelector("[data-report-angle] strong")?.textContent).toBe("Clinical-trial lead.");
    expect(a.querySelector("[data-report-angle] p")?.textContent).toBe(
      "Clinical-trial lead. Could lead a trial using the gizmo registry.",
    );
    expect(pills(a, "Data sources")).toEqual(["Gizmo registry"]);
    expect(pills(a, "Methods")).toEqual(["Mouse models"]);
    // An older brief: no bold role, every method under Methods.
    const b = card("b");
    expect(b.querySelector("[data-report-angle] strong")).toBeNull();
    expect(b.querySelector('[data-report-pill-row="Data sources"]')).toBeNull();
    expect(pills(b, "Methods")).toEqual(["Mouse models", "Gizmo registry"]);
  });

  it("renders one stat line with tier counts, awards, technologies and gaps", async () => {
    setup({
      candidates: ["a", "b", "c"],
      scores: { a: 10, b: 5, c: 4 },
      briefs: [brief("a"), brief("b"), brief("c")],
      contributions: { a: [{ term: "widgets", rank: 1 }] },
      records: {
        a: {
          translation: [
            { title: "Gizmo kit", patentStatus: null, url: "https://tech.example.org/1" },
          ],
        },
        c: { funding: [] },
      },
    });
    const html = await renderPage({ submissionId: "s1", cwids: "a,b,c" });
    const doc = new DOMParser().parseFromString(html, "text/html");
    const stats = doc.querySelectorAll("[data-report-stats]");
    expect(stats).toHaveLength(1);
    const text = [...stats[0].querySelectorAll("[data-report-stat]")].map((s) =>
      (s.textContent ?? "").replace(/\s+/g, " "),
    );
    expect(text).toEqual([
      "3investigators (1 strong, 2 good)",
      "2active awards",
      "1licensable technology",
      "1theme with no strong match",
    ]);
  });

  it("Coverage and fit: Fit pills, right-aligned Awards with a total, names jump to profiles", async () => {
    setup({
      candidates: ["a", "b", "c"],
      scores: { a: 10, b: 5, c: 9 },
      records: {
        b: {
          funding: [
            {
              mechanism: "R01",
              funder: "NIH",
              title: "B one",
              endYear: 2028,
              applId: null,
              roleLabel: "PI",
            },
            {
              mechanism: "R21",
              funder: "NIH",
              title: "B two",
              endYear: 2027,
              applId: null,
              roleLabel: "PI",
            },
          ],
        },
        c: { funding: [] },
      },
    });
    const html = await renderPage({ submissionId: "s1", cwids: "a,b,c" });
    expect(html).not.toContain("Shortlist");
    const doc = new DOMParser().parseFromString(html, "text/html");
    const table = doc.querySelector("[data-report-coverage-table]")!;
    const heads = [...table.querySelectorAll("thead th")].map((th) => th.textContent);
    expect(heads).toEqual(["Investigator", "Fit", "Widget biology", "Sprocket outcomes", "Awards"]);
    const rows = [...table.querySelectorAll("[data-report-coverage-row]")];
    expect(rows.map((r) => r.querySelector("[data-report-fit]")?.textContent)).toEqual([
      "Strong",
      "Good",
      "Strong",
    ]);
    expect(rows[0].querySelector("[data-report-fit]")?.className).toContain("bg-apollo-slate");
    expect(rows[1].querySelector("[data-report-fit]")?.className).toContain("bg-transparent");
    expect(rows.map((r) => r.querySelector("[data-report-awards]")?.textContent)).toEqual([
      "1",
      "2",
      "—",
    ]);
    expect(rows[0].querySelector("[data-report-awards]")?.className).toContain("text-right");
    expect(table.querySelector("[data-report-awards-total]")?.textContent).toBe("3");
    expect(rows[1].querySelector("a")?.getAttribute("href")).toBe("#pi-2");
    expect(doc.getElementById("pi-2")?.getAttribute("data-report-cwid")).toBe("b");
    // The table is not held at 820px when printed.
    expect(html).toContain("[data-report-coverage-table] { min-width: 0 !important; }");
  });

  it("groups profiles by tier: strong full profiles first, then compact good and weak cards", async () => {
    setup({
      candidates: ["a", "b", "c"],
      scores: { a: 10, b: 5, c: 1 },
      briefs: [brief("a"), brief("b"), brief("c")],
    });
    const html = await renderPage({ submissionId: "s1", cwids: "a,b,c" });
    const doc = new DOMParser().parseFromString(html, "text/html");
    const tiers = [...doc.querySelectorAll("[data-report-tier]")];
    expect(tiers.map((t) => t.getAttribute("data-report-tier"))).toEqual([
      "strong",
      "good",
      "weak",
    ]);
    expect(tiers.map((t) => t.querySelector("h2")?.textContent)).toEqual([
      "Strong fit · 1",
      "Good fit · 1",
      "Weak fit · 1",
    ]);
    expect(tiers[0].querySelector("article")?.hasAttribute("data-report-compact")).toBe(false);
    expect(tiers[1].querySelector("article")?.hasAttribute("data-report-compact")).toBe(true);
    // Weak uses the Good-fit compact layout.
    expect(tiers[2].querySelector("article")?.hasAttribute("data-report-compact")).toBe(true);
  });

  it("strong profile header: photo img, Name ↗ to the profile, pill; no funding → header line, no section", async () => {
    setup({
      candidates: ["a", "b"],
      briefs: [brief("a"), brief("b")],
      scholars: {
        a: { preferredName: "Jane Q Doe", postnominal: "MB,BS, MD, MD", hasHeadshot: true },
      },
      records: {
        a: { funding: [], centers: ["Invented Center"] },
      },
    });
    const html = await renderPage({ submissionId: "s1", cwids: "a,b" });
    const doc = new DOMParser().parseFromString(html, "text/html");
    const a = doc.querySelector('[data-report-cwid="a"]')!;
    const header = a.querySelector("[data-report-profile-header]")!;
    expect(header.querySelector("[data-report-avatar] img")).not.toBeNull();
    expect(header.querySelector("[style*=background]")).toBeNull();
    const nameLink = header.querySelector("h3 a")!;
    expect(nameLink.textContent).toBe("Jane Q. Doe, MB,BS, MD ↗");
    expect(nameLink.getAttribute("href")).toContain("slug-a");
    expect(header.querySelector('[data-report-fit="strong"]')?.textContent).toBe("Strong fit");
    expect(header.querySelector("[data-report-meta]")?.textContent).toBe(
      "Invented Center · No active funding on record",
    );
    expect(a.querySelector("[data-report-funding]")).toBeNull();
    expect(a.textContent).not.toContain("Scholars profile ↗");
    // b has an award: no "No active funding" line, and the funding section is there.
    const b = doc.querySelector('[data-report-cwid="b"]')!;
    expect(b.textContent).not.toContain("No active funding on record");
    expect(b.querySelector("[data-report-funding]")).not.toBeNull();
  });

  it("good-fit compact card: two Why sentences, Discuss, Technology, two papers, funding summary", async () => {
    setup({
      candidates: ["a", "b", "c"],
      scores: { a: 10, b: 5, c: 5 },
      briefs: [
        brief("a"),
        brief("b", {
          generated: {
            why: "First sentence for b. Second sentence for b. Third sentence for b.",
            topics: [
              {
                concept: "widgets",
                text: "Discuss widgets",
                sources: [{ kind: "pub", pmid: "21", year: 2024, title: "Paper one" }],
              },
              { concept: "sprockets", text: "Second topic, not shown", sources: [] },
            ],
            removedCount: 0,
          },
        }),
      ],
      records: {
        b: {
          translation: [
            { title: "Sprocket sensor", patentStatus: null, url: "https://tech.example.org/2" },
          ],
          funding: [
            {
              mechanism: "R01",
              funder: "NIDDK",
              title: "B one",
              endYear: 2028,
              applId: null,
              roleLabel: "PI",
            },
            {
              mechanism: "U54",
              funder: "National Institute on Aging via Invented University",
              title: "B two",
              endYear: 2027,
              applId: null,
              roleLabel: "PI",
            },
            {
              mechanism: null,
              funder: "Invented Pharma Co",
              title: "B three",
              endYear: 2027,
              applId: null,
              roleLabel: "PI",
              programType: "BioPharma Alliance Agreement",
            },
          ],
        },
        c: { funding: [] },
      },
    });
    mockPubFindMany.mockResolvedValue([
      { pmid: "22", title: "Paper two", year: 2023 },
      { pmid: "23", title: "Paper three", year: 2022 },
    ]);
    const html = await renderPage({ submissionId: "s1", cwids: "a,b,c" });
    const doc = new DOMParser().parseFromString(html, "text/html");
    const b = doc.querySelector('[data-report-cwid="b"]')!;
    expect(b.hasAttribute("data-report-compact")).toBe(true);
    expect(b.querySelector('[data-report-fit="good"]')?.textContent).toBe("Good fit");
    expect(b.querySelector("h3 a")?.textContent).toBe("Dr b ↗");
    expect(b.querySelector("[data-report-why]")?.textContent).toBe(
      "First sentence for b. Second sentence for b.",
    );
    const discuss = b.querySelector("[data-report-discuss]")!;
    expect(discuss.textContent).toContain("Discuss");
    expect(discuss.textContent).toContain("Discuss widgets");
    expect(discuss.querySelector("[data-report-cite]")?.textContent).toBe("[1]");
    expect(b.textContent).not.toContain("Second topic, not shown");
    expect(b.querySelector("[data-report-tech-line]")?.textContent).toContain("Sprocket sensor");
    // b's topic cites a paper, so the impact-ranked top-up never pads the list.
    expect(b.querySelectorAll("[data-report-paper]")).toHaveLength(1);
    expect(b.textContent).not.toContain("Paper two");
    expect(b.querySelector("[data-report-funding-summary]")?.textContent).toBe(
      "Funding3 active awards: R01 (NIDDK), U54 (NIA), Industry (Invented Pharma Co)",
    );
    // A good-fit PI with no brief, and no awards.
    const c = doc.querySelector('[data-report-cwid="c"]')!;
    expect(c.querySelector("[data-report-no-brief]")?.textContent).toBe("No brief drafted.");
    expect(c.querySelector("[data-report-funding-summary]")?.textContent).toBe(
      "FundingNone on record in Scholars.",
    );
  });

  it("print CSS sets US Letter, margins, the running footer and page breaks; disclaimer once", async () => {
    setup({ candidates: ["a", "b"], briefs: [brief("a")] });
    const html = await renderPage({ submissionId: "s1", cwids: "a,b" });
    const css = /<style>([^]*?)<\/style>/.exec(html)?.[1] ?? "";
    expect(css).toContain("size: letter;");
    expect(css).toContain("margin: 0.55in 0.6in 0.7in 0.6in;");
    expect(css).toMatch(
      /@bottom-left \{\s*content: "Matcha scouting report · Weill Cornell Medicine";/,
    );
    expect(css).toMatch(
      /@bottom-right \{\s*content: "Page " counter\(page\) " of " counter\(pages\);/,
    );
    expect(css).toContain("print-color-adjust: exact");
    expect(css).toContain("font-size: 14px;");
    expect(css).toContain("line-height: 1.5;");
    expect(css).toContain("[data-report-tier] { break-before: page;");
    expect(css).toContain(
      '[data-report-pi="strong"] + [data-report-pi="strong"] { break-before: page;',
    );
    expect(css).toContain("border-top: 2px solid #1a1a1a");
    expect(css).toContain(
      "[data-report-more-methods], [data-report-row-overflow] { display: none !important; }",
    );
    // Top margin boxes replace the browser's own date / URL header. No requester here: the
    // right box is still defined, empty. The title drops nothing (no requester to strip).
    expect(css).toMatch(/@top-left \{\s*content: "Industry ask: wave 1";[^}]*font-size: 8pt;/);
    expect(css).toMatch(/@top-right \{\s*content: "";[^}]*color: #555;/);
    // The AI disclaimer appears once, in the closing footer, and is never hidden in print.
    expect(html.match(/summaries were drafted with AI assistance\./g)).toHaveLength(1);
    expect(css).not.toContain("summaries were drafted");
    expect(css).not.toContain("[data-report-footer-text] { display: none");
    expect(html).not.toMatch(/reviewed by/i);
  });

  it("404s a submission outside the caller's scope", async () => {
    setup({ candidates: ["a"] });
    mockSubFindUnique.mockResolvedValue(null);
    await expect(renderPage({ submissionId: "s1", cwids: "a" })).rejects.toThrow("__NOT_FOUND__");
  });

  it("shows Prepared for only when there is a requester, before Prepared by; the override wins", async () => {
    setup({ candidates: ["a"] });
    expect(await renderPage({ submissionId: "s1", cwids: "a" })).not.toContain("Prepared for");

    setup({ candidates: ["a"], requester: "Northlake Therapeutics" });
    let html = await renderPage({ submissionId: "s1", cwids: "a" });
    expect(html).toContain("Prepared for");
    expect(html).toContain("Northlake Therapeutics");
    expect(html.indexOf("Prepared for")).toBeLessThan(html.indexOf("Prepared by"));

    setup({
      candidates: ["a"],
      requester: "Northlake Therapeutics",
      requesterOverride: "Quillfin Bio",
    });
    html = await renderPage({ submissionId: "s1", cwids: "a" });
    expect(html).toContain("Quillfin Bio");
    expect(html).not.toContain("Northlake Therapeutics");
  });

  it("prints the short title top-left and 'Prepared for' top-right, escaped as CSS strings", async () => {
    setup({ candidates: ["a"], requesterOverride: "Quillfin Bio" });
    const html = await renderPage({ submissionId: "s1", cwids: "a" });
    const css = /<style>([^]*?)<\/style>/.exec(html)?.[1] ?? "";
    expect(css).toMatch(/@top-right \{\s*content: "Prepared for Quillfin Bio";/);

    const raw = printCss({
      title: 'Quillfin Bio: the "widget" \\ sprocket search',
      requester: "Quillfin Bio",
    });
    // The requester is dropped from the title (it is on the right); quotes and backslashes escaped.
    expect(raw).toMatch(/@top-left \{\s*content: "the \\"widget\\" \\\\ sprocket search";/);
    expect(raw).toMatch(
      /@top-left \{[^}]*font-family: Inter, Helvetica, Arial, sans-serif;[^}]*font-size: 8pt;[^}]*color: #555;/,
    );
    // A long title is cut short.
    const long = printCss({ title: "Widget ".repeat(30).trim(), requester: null });
    const left = /@top-left \{\s*content: "([^"]*)";/.exec(long)?.[1] ?? "";
    expect(left.length).toBeLessThanOrEqual(71);
    expect(left.endsWith("…")).toBe(true);
    expect(long).toMatch(/@top-right \{\s*content: "";/);
  });

  it("caps method pills at six across Data sources and Methods, data sources first", async () => {
    const m = (name: string, papers: number) => ({ name, category: null, papers });
    const data = ["Gizmo registry", "Widget cohort", "Sprocket claims", "Doohickey biobank"];
    const more = ["Sprocket atlas", "Gadget survey", "Thingamajig trial data"];
    setup({
      candidates: ["a", "b"],
      briefs: [
        brief("a", { generated: { ...brief("a").generated, dataSources: data } }),
        brief("b", { generated: { ...brief("b").generated, dataSources: [...data, ...more] } }),
      ],
      records: {
        a: {
          methods: [
            ...data.map((n, i) => m(n, 20 - i)),
            m("Mouse models", 9),
            m("Widget assay", 8),
            m("Flow cytometry", 7),
            m("Cohort design", 6),
            m("Survival analysis", 5),
          ],
        },
        b: {
          methods: [...[...data, ...more].map((n, i) => m(n, 20 - i)), m("Mouse models", 1)],
        },
      },
    });
    const html = await renderPage({ submissionId: "s1", cwids: "a,b" });
    const card = (cwid: string) =>
      new DOMParser().parseFromString(
        new RegExp(`data-report-cwid="${cwid}"[^]*?</article>`).exec(html)?.[0] ?? "",
        "text/html",
      );
    // Pills that print: outside the hidden "+N more" expander and the overflow-only rows.
    const printed = (d: Document, label: string) => {
      const row = d.querySelector(`[data-report-pill-row="${label}"]`);
      if (!row || row.hasAttribute("data-report-row-overflow")) return [];
      return [...row.querySelectorAll("[data-report-pill]")]
        .filter((p) => !p.closest("[data-report-more-methods]"))
        .map((p) => p.textContent);
    };
    const a = card("a");
    expect(printed(a, "Data sources")).toEqual(data);
    expect(printed(a, "Methods")).toEqual(["Mouse models", "Widget assay"]);
    expect(
      a.querySelector('[data-report-pill-row="Methods"] [data-report-more-methods] summary')
        ?.textContent,
    ).toBe("+3 more");
    expect(printed(a, "Data sources").length + printed(a, "Methods").length).toBe(6);

    // Seven data sources: six print, the seventh and every method sit behind "+N more".
    const b = card("b");
    expect(printed(b, "Data sources")).toEqual([...data, ...more].slice(0, 6));
    expect(printed(b, "Methods")).toEqual([]);
    const bMethods = b.querySelector('[data-report-pill-row="Methods"]');
    expect(bMethods?.hasAttribute("data-report-row-overflow")).toBe(true);
    expect(bMethods?.querySelector("summary")?.textContent).toBe("+1 more");
  });

  it("builds the pill rows from curated methodPills, as given; malformed or absent falls back", async () => {
    const m = (name: string, papers: number) => ({ name, category: null, papers });
    const methods = [
      m("Gizmo registry", 4),
      m("scRNA-seq", 3),
      m("Single cell RNA seq", 11),
      m("Mouse models", 9),
    ];
    const pills = [
      { label: "mouse models", kind: "method", from: ["Mouse models"] },
      { label: "Gizmo registry data", kind: "data", from: ["Gizmo registry"] },
      {
        label: "Single-cell sequencing",
        kind: "method",
        from: ["scRNA seq", "Single-cell RNA-seq"],
      },
    ];
    setup({
      candidates: ["a", "b"],
      briefs: [
        brief("a", { generated: { ...brief("a").generated, methodPills: pills } }),
        brief("b", {
          generated: {
            ...brief("b").generated,
            dataSources: ["Gizmo registry"],
            methodPills: [...pills, { label: "Bad", kind: "tool", from: [] }],
          },
        }),
      ],
      records: { a: { methods }, b: { methods } },
    });
    const html = await renderPage({ submissionId: "s1", cwids: "a,b" });
    const card = (cwid: string) =>
      new DOMParser().parseFromString(
        new RegExp(`data-report-cwid="${cwid}"[^]*?</article>`).exec(html)?.[0] ?? "",
        "text/html",
      );
    const row = (d: Document, label: string) =>
      [...d.querySelectorAll(`[data-report-pill-row="${label}"] [data-report-pill]`)].map(
        (p) => p.textContent,
      );
    // Curated: labels verbatim (no recasing), in the brief's order within each row.
    const a = card("a");
    expect(row(a, "Data sources")).toEqual(["Gizmo registry data"]);
    expect(row(a, "Methods")).toEqual(["mouse models", "Single-cell sequencing"]);
    // Malformed (an unknown kind): the records split, ranked by papers.
    const b = card("b");
    expect(row(b, "Data sources")).toEqual(["Gizmo registry"]);
    expect(row(b, "Methods")).toEqual(["Single cell RNA seq", "Mouse models", "scRNA-seq"]);

    // Paper counts: the strongest normalized match among the `from` names; 0 when none match.
    expect(
      curatedMethodPills(
        {
          methodPills: [
            ...pills,
            { label: "Unmatched", kind: "method", from: ["Nothing like it"] },
          ],
        },
        methods,
      ),
    ).toEqual([
      { label: "mouse models", kind: "method", papers: 9 },
      { label: "Gizmo registry data", kind: "data", papers: 4 },
      { label: "Single-cell sequencing", kind: "method", papers: 11 },
      { label: "Unmatched", kind: "method", papers: 0 },
    ]);
    expect(curatedMethodPills({}, methods)).toBeNull();
    expect(curatedMethodPills({ methodPills: [] }, methods)).toBeNull();
    expect(curatedMethodPills({ methodPills: "Mouse models" }, methods)).toBeNull();
    expect(
      curatedMethodPills({ methodPills: [{ label: "", kind: "data", from: [] }] }, methods),
    ).toBeNull();
    expect(
      curatedMethodPills({ methodPills: [{ label: "X", kind: "data", from: [7] }] }, methods),
    ).toBeNull();
    expect(curatedMethodPills(null, methods)).toBeNull();
  });

  it("orders key papers by the topics' citations; impact never pads a brief that cites papers", async () => {
    const pub = (pmid: string, title: string) => ({ kind: "pub", pmid, year: 2024, title });
    setup({
      candidates: ["a", "b"],
      briefs: [
        brief("a", {
          generated: {
            ...brief("a").generated,
            topics: [
              { concept: "widgets", text: "Topic one", sources: [pub("32", "Second cited")] },
              {
                concept: "sprockets",
                text: "Topic two",
                sources: [pub("31", "First cited"), pub("32", "Second cited")],
              },
            ],
          },
        }),
        brief("b", {
          generated: {
            ...brief("b").generated,
            topics: [{ concept: "widgets", text: "Unsourced", sources: [] }],
          },
        }),
      ],
    });
    mockPubFindMany.mockResolvedValue([{ pmid: "41", title: "Highly cited paper", year: 2020 }]);
    const html = await renderPage({ submissionId: "s1", cwids: "a,b" });
    const doc = new DOMParser().parseFromString(html, "text/html");
    const papers = (cwid: string) =>
      [...doc.querySelectorAll(`[data-report-cwid="${cwid}"] [data-report-paper]`)].map(
        (p) => /PMID (\d+)/.exec(p.textContent ?? "")?.[1],
      );
    // Topic order, then citation order; the highly cited paper is not added.
    expect(papers("a")).toEqual(["32", "31"]);
    // A brief that cites no paper is still topped up from the record.
    expect(papers("b")).toEqual(["41"]);
  });

  it("good-fit funding summary: identical entries ×N (count matches), foundations by name only", async () => {
    const award = (mechanism: string | null, funder: string, title: string) => ({
      mechanism,
      funder,
      title,
      endYear: 2028,
      applId: null,
      roleLabel: "PI",
    });
    setup({
      candidates: ["a", "b"],
      scores: { a: 10, b: 5 },
      records: {
        b: {
          funding: [
            award("R01", "NIA", "One"),
            award("R01", "NIA", "Two"),
            award(null, "Invented Heart Foundation", "Three"),
            award("R01", "NIA", "Four"),
          ],
        },
      },
    });
    const html = await renderPage({ submissionId: "s1", cwids: "a,b" });
    const doc = new DOMParser().parseFromString(html, "text/html");
    expect(
      doc.querySelector('[data-report-cwid="b"] [data-report-funding-summary]')?.textContent,
    ).toBe("Funding4 active awards: R01 (NIA) ×3, Invented Heart Foundation");
    expect(html).not.toContain("Other (Invented Heart Foundation)");
  });

  it("sizes theme columns to the theme count; the Investigator column takes the rest", async () => {
    setup({ candidates: ["a"] });
    const two = new DOMParser().parseFromString(
      await renderPage({ submissionId: "s1", cwids: "a" }),
      "text/html",
    );
    const five = [1, 2, 3, 4, 5].map((i) => ({ label: `Theme ${i}`, terms: ["widgets"] }));
    setup({ candidates: ["a"], themes: five });
    const many = new DOMParser().parseFromString(
      await renderPage({ submissionId: "s1", cwids: "a" }),
      "text/html",
    );
    const widths = (d: Document) =>
      [...d.querySelectorAll('[data-report-coverage-table] col[data-report-col="theme"]')].map(
        (c) => (c as HTMLElement).style.width,
      );
    expect(widths(two)).toEqual(["13%", "13%"]);
    expect(widths(many)).toEqual(Array(5).fill("10.4%"));
    expect(themeColWidth(2)).not.toBe(themeColWidth(5));
    // Investigator: no width (the rest); Fit and Awards fixed.
    const col = (d: Document, k: string) =>
      d.querySelector(`col[data-report-col="${k}"]`) as HTMLElement | null;
    expect(col(two, "investigator")?.style.width).toBe("");
    expect(col(two, "fit")?.style.width).toBe("72px");
    expect(col(two, "awards")?.style.width).toBe("64px");
    // Two themes: no 820px floor; five keep it on screen.
    expect(two.querySelector("[data-report-coverage-table]")?.className).not.toContain(
      "min-w-[820px]",
    );
    expect(many.querySelector("[data-report-coverage-table]")?.className).toContain(
      "min-w-[820px]",
    );
  });

  it("shows a technology's patent status as a small pill, not trailing text", async () => {
    setup({
      candidates: ["a"],
      briefs: [brief("a")],
      records: {
        a: {
          translation: [
            {
              title: "Sprocket sensor",
              patentStatus: "Patent pending",
              url: "https://tech.example.org/9",
            },
            { title: "Widget kit", patentStatus: null, url: "https://tech.example.org/10" },
          ],
        },
      },
    });
    const html = await renderPage({ submissionId: "s1", cwids: "a" });
    const doc = new DOMParser().parseFromString(html, "text/html");
    const techs = [...doc.querySelectorAll("[data-report-tech]")];
    const pill = techs[0].querySelector("[data-report-patent-status]");
    expect(pill?.textContent).toBe("Patent pending");
    expect(pill?.className).toContain("rounded-full");
    expect(techs[0].textContent).not.toContain("·");
    expect(techs[1].querySelector("[data-report-patent-status]")).toBeNull();
  });
});

describe("Matcha report tab title", () => {
  it("names briefing pages under Donor interest, the scouting report otherwise", async () => {
    setup({ candidates: ["a"], purpose: "donor" });
    const meta = (p: Record<string, string>) => generateMetadata({ searchParams: Promise.resolve(p) });
    expect((await meta({ submissionId: "s1" })).title).toBe(
      "Faculty briefing pages — Scholars Console",
    );
    setup({ candidates: ["a"] });
    expect((await meta({ submissionId: "s1" })).title).toBe("Scouting report — Scholars Console");
    // No submission, or one out of scope: the scouting wording, and no lookup without an id.
    mockSubFindUnique.mockClear();
    expect((await meta({})).title).toBe("Scouting report — Scholars Console");
    expect(mockSubFindUnique).not.toHaveBeenCalled();
    mockSubFindUnique.mockResolvedValue(null);
    expect((await meta({ submissionId: "s2" })).title).toBe("Scouting report — Scholars Console");
  });
});

describe("briefingSubtitle", () => {
  it("says plain language for Donor's summaries only", () => {
    expect(briefingSubtitle(3)).toBe(
      "Three Weill Cornell faculty members whose work relates to this interest, one page each, with a plain-language summary of their work.",
    );
    expect(briefingSubtitle(1, false)).toBe(
      "One Weill Cornell faculty member whose work relates to this topic, one page each, with a summary of their work.",
    );
  });
});
