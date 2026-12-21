/**
 * CTL sponsor match — a pasted sponsor description ranked on topical fit alone
 * (no stage axis, no ESI demotion, unlike the Funding matcher):
 *  - the (cwid, pmid) dedupe — `publication_topic` keys on (pmid, cwid,
 *    parentTopicId), so one paper yields one row PER PARENT TOPIC and must be
 *    credited once (max-`score` row), never once per topic;
 *  - relevance actually WEIGHTS the ranking (not just gates the pool);
 *  - empty/whitespace/control-char input short-circuits with NO OpenSearch call;
 *  - route wiring: 404 while MATCHA is off, 403 + denial log for a
 *    non-developer, 400 on a missing description, 200 happy-path shape;
 *  - BOTH engines answer in the UI contract's `{ concepts, candidates }` shape (bespoke
 *    maps into it with no decomposition: empty concepts + empty contributions, but real
 *    measures/evidence);
 *  - there is NO `concepts` request field any more — #1673's server-side override is gone,
 *    because the console re-ranks client-side over the already-fetched candidates.
 * Mocks db + relevanceScoresForQuery — never live OpenSearch/MySQL.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

const {
  mockRelevanceScoresForQuery,
  mockPublicationTopicFindMany,
  mockScholarFindMany,
  mockTechnologyGroupBy,
  mockPublicationFindMany,
  mockTopicFindMany,
  mockReadEditRequest,
  mockLogEditDenial,
  mockRankForDescription,
  mockRankSpine,
  mockSubmissionCreate,
  mockSubmissionDeleteMany,
  mockSubmissionFindMany,
  mockSubmissionFindUnique,
  mockSubmissionFindFirst,
  mockGetEffectiveEditSession,
  mockIsObserver,
  mockCachedReasonAgg,
  mockSubmissionCount,
  mockSubmissionUpdateMany,
  mockBriefDeleteMany,
  mockBriefGroupBy,
  mockUnitAdminFindFirst,
  mockFeedbackMarkDeleteMany,
  mockFeedbackSearchDeleteMany,
  mockParticipantFindMany,
  mockFieldOverrideFindMany,
} = vi.hoisted(() => ({
  mockFieldOverrideFindMany: vi.fn(async (): Promise<{ entityId: string }[]> => []),
  mockFeedbackMarkDeleteMany: vi.fn(),
  mockFeedbackSearchDeleteMany: vi.fn(),
  mockParticipantFindMany: vi.fn(),
  mockUnitAdminFindFirst: vi.fn(),
  mockSubmissionCount: vi.fn(),
  mockSubmissionUpdateMany: vi.fn(),
  mockBriefDeleteMany: vi.fn(),
  mockBriefGroupBy: vi.fn(),
  mockRelevanceScoresForQuery: vi.fn(),
  mockPublicationTopicFindMany: vi.fn(),
  mockScholarFindMany: vi.fn(),
  mockTechnologyGroupBy: vi.fn(),
  mockPublicationFindMany: vi.fn(),
  mockTopicFindMany: vi.fn(),
  mockReadEditRequest: vi.fn(),
  mockLogEditDenial: vi.fn(),
  mockRankForDescription: vi.fn(),
  mockRankSpine: vi.fn(),
  mockSubmissionCreate: vi.fn(),
  mockSubmissionDeleteMany: vi.fn(),
  mockSubmissionFindMany: vi.fn(),
  mockSubmissionFindUnique: vi.fn(),
  mockSubmissionFindFirst: vi.fn(),
  mockGetEffectiveEditSession: vi.fn(),
  mockIsObserver: vi.fn(),
  // #1780 Phase 2 — the real `cachedReasonAgg` BYPASSES its cache under VITEST (returns `load()`
  // directly), so the route's cache KEY is never exercised by default. This capturing stub keeps
  // that pass-through behaviour (every existing test still runs the loader) while recording each
  // key argument, so the include-namespacing logic can actually be asserted.
  mockCachedReasonAgg: vi.fn(async (_key: string, load: () => Promise<unknown>) => load()),
}));

vi.mock("@/lib/api/search", () => ({
  relevanceScoresForQuery: mockRelevanceScoresForQuery,
}));
vi.mock("@/lib/db", () => {
  const write = {
    sponsorMatchSubmission: {
      create: mockSubmissionCreate,
      deleteMany: mockSubmissionDeleteMany,
      updateMany: mockSubmissionUpdateMany,
      count: mockSubmissionCount,
    },
    matchaBrief: { deleteMany: mockBriefDeleteMany },
    matchaFeedbackMark: { deleteMany: mockFeedbackMarkDeleteMany },
    matchaFeedbackSearch: { deleteMany: mockFeedbackSearchDeleteMany },
    matchaFeedbackParticipant: { findMany: mockParticipantFindMany },
    // The interactive transaction runs against the same write client (tx === write here).
    $transaction: async (fn: (tx: unknown) => unknown) => fn(write),
  };
  return {
    db: {
      read: {
        publicationTopic: { findMany: mockPublicationTopicFindMany },
        scholar: { findMany: mockScholarFindMany },
        scholarTechnology: { groupBy: mockTechnologyGroupBy },
        fundableWork: { findMany: async () => [] },
        fieldOverride: { findMany: mockFieldOverrideFindMany },
        publication: { findMany: mockPublicationFindMany },
        topic: { findMany: mockTopicFindMany },
        sponsorMatchSubmission: {
          findMany: mockSubmissionFindMany,
          findUnique: mockSubmissionFindUnique,
          findFirst: mockSubmissionFindFirst,
        },
        matchaBrief: { groupBy: mockBriefGroupBy },
        unitAdmin: { findFirst: mockUnitAdminFindFirst },
      },
      write,
    },
  };
});
vi.mock("@/lib/edit/request", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/edit/request")>()),
  readEditRequest: mockReadEditRequest,
}));
vi.mock("@/lib/edit/authz", () => ({ logEditDenial: mockLogEditDenial }));
vi.mock("@/lib/auth/effective-identity", () => ({
  getEffectiveEditSession: mockGetEffectiveEditSession,
}));
vi.mock("@/lib/auth/observer", () => ({ isObserver: mockIsObserver }));
// The route consumes the mocked engine; the engine tests reach the real one
// via `vi.importActual` below (its db/search imports stay mocked either way).
vi.mock("@/lib/api/matcha", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/matcha")>()),
  rankResearchersForDescription: mockRankForDescription,
}));
// The spine engine is mocked whole for the route tests (engine SELECTION is what
// they cover); its composition is tested in `sponsor-match-spine-run.test.ts`.
vi.mock("@/lib/api/matcha-spine-run", () => ({
  rankResearchersForDescriptionSpine: mockRankSpine,
}));
vi.mock("@/lib/api/reason-agg-cache", () => ({
  cachedReasonAgg: mockCachedReasonAgg,
}));

import { candidateFitTier, type MatchaCandidate } from "@/lib/api/matcha-contract";
import { DELETE, GET, PATCH, POST } from "@/app/api/edit/matcha/route";

const { rankResearchersForDescription } =
  await vi.importActual<typeof import("@/lib/api/matcha")>("@/lib/api/matcha");

const NOW = new Date("2026-07-01T00:00:00Z");

/** One publication_topic row: same scholar+paper fields, varying (topic, score). */
function row(cwid: string, pmid: string, parentTopicId: string, score: number) {
  return {
    cwid,
    pmid,
    parentTopicId,
    score,
    year: 2024,
    authorPosition: "last",
    scholar: { cwid, slug: `slug-${cwid}`, preferredName: cwid.toUpperCase() },
    publication: {
      pmid,
      publicationType: "Academic Article",
      dateAddedToEntrez: new Date("2025-06-01T00:00:00Z"),
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.MATCHA = "on";
  process.env.MATCHA_SPINE = "off";
  mockScholarFindMany.mockResolvedValue([]);
  mockTechnologyGroupBy.mockResolvedValue([]);
  mockPublicationFindMany.mockResolvedValue([]);
  mockTopicFindMany.mockResolvedValue([]);
  mockRankForDescription.mockResolvedValue([]);
  mockRankSpine.mockResolvedValue({ concepts: [], candidates: [] });
  mockSubmissionFindFirst.mockResolvedValue(null); // no persisted answer unless a test plants one
  mockIsObserver.mockResolvedValue(false);
  mockSubmissionCreate.mockResolvedValue({ id: "sub-new" });
  mockSubmissionCount.mockResolvedValue(0);
  mockSubmissionUpdateMany.mockResolvedValue({ count: 1 });
  mockBriefDeleteMany.mockResolvedValue({ count: 0 });
  mockBriefGroupBy.mockResolvedValue([]);
  mockUnitAdminFindFirst.mockResolvedValue(null);
  delete process.env.MATCHA_FEEDBACK;
  mockParticipantFindMany.mockResolvedValue([]);
  mockFeedbackMarkDeleteMany.mockResolvedValue({ count: 0 });
  mockFeedbackSearchDeleteMany.mockResolvedValue({ count: 0 });
});

describe("rankResearchersForDescription (engine)", () => {
  it("dedupes to one row per (cwid, pmid) — a multi-topic paper is credited once, at its max score", async () => {
    mockRelevanceScoresForQuery.mockResolvedValue(
      new Map([
        ["p1", 1],
        ["p2", 1],
      ]),
    );
    // Scholar a's ONE paper carries two parent-topic rows (scores 2 and 5);
    // scholar b's identical paper carries one row (score 5). Equal topicFit
    // proves the max-score row was kept: summing would put a ahead (7), and
    // keeping the min would put a behind (2).
    mockPublicationTopicFindMany.mockResolvedValue([
      row("a", "p1", "t1", 2),
      row("a", "p1", "t2", 5),
      row("b", "p2", "t1", 5),
    ]);

    const ranked = await rankResearchersForDescription("gene therapy vectors", { now: NOW });
    expect(ranked).toHaveLength(2);
    const a = ranked.find((r) => r.cwid === "a")!;
    const b = ranked.find((r) => r.cwid === "b")!;
    expect(a.axes.topicFit).toBeGreaterThan(0);
    expect(a.axes.topicFit).toBeCloseTo(b.axes.topicFit, 10);
    // The evidence counts the paper once too.
    expect(a.topicContributions).toHaveLength(1);
    expect(a.topicContributions[0]).toMatchObject({ topicId: "__sponsor_match__", pubCount: 1 });
  });

  it("weights by relevance — a more relevant paper outranks an otherwise identical one", async () => {
    mockRelevanceScoresForQuery.mockResolvedValue(
      new Map([
        ["p1", 0.2],
        ["p2", 1],
      ]),
    );
    mockPublicationTopicFindMany.mockResolvedValue([row("a", "p1", "t1", 5), row("b", "p2", "t1", 5)]);

    const ranked = await rankResearchersForDescription("oncolytic viruses", { now: NOW });
    expect(ranked.map((r) => r.cwid)).toEqual(["b", "a"]);
    expect(ranked[0].defaultScore).toBeCloseTo(ranked[1].defaultScore * 5, 10);
  });

  it("attaches title/department + technologyCount post-ranking", async () => {
    mockRelevanceScoresForQuery.mockResolvedValue(new Map([["p1", 1]]));
    mockPublicationTopicFindMany.mockResolvedValue([row("a", "p1", "t1", 5)]);
    mockScholarFindMany.mockResolvedValue([
      { cwid: "a", primaryTitle: "Professor", primaryDepartment: "Medicine" },
    ]);
    mockTechnologyGroupBy.mockResolvedValue([{ cwid: "a", _count: { _all: 3 } }]);

    const [r] = await rankResearchersForDescription("crispr", { now: NOW });
    expect(r).toMatchObject({ title: "Professor", department: "Medicine", technologyCount: 3 });
  });

  it("attaches top-paper + matched-topic evidence post-ranking, ordered by contribution/coverage", async () => {
    mockRelevanceScoresForQuery.mockResolvedValue(
      new Map([
        ["p1", 1],
        ["p2", 0.2],
      ]),
    );
    // Scholar a: p1 carries topics t1+t2 (dedup credits it once, but the topic
    // EVIDENCE counts it under both); p2 carries t1 only.
    mockPublicationTopicFindMany.mockResolvedValue([
      row("a", "p1", "t1", 5),
      row("a", "p1", "t2", 3),
      row("a", "p2", "t1", 5),
    ]);
    mockPublicationFindMany.mockResolvedValue([
      { pmid: "p1", title: "Paper One", year: 2024, journal: "Blood" },
      { pmid: "p2", title: "Paper Two", year: 2023, journal: "Cell" },
    ]);
    mockTopicFindMany.mockResolvedValue([
      { id: "t1", label: "Topic One" },
      { id: "t2", label: "Topic Two" },
    ]);

    const [r] = await rankResearchersForDescription("car t exhaustion", { now: NOW });
    // p1 (rel 1) contributed more than p2 (rel 0.2) — evidence sorts by contribution.
    expect(r.topPapers.map((p) => p.pmid)).toEqual(["p1", "p2"]);
    expect(r.topPapers[0]).toMatchObject({
      title: "Paper One",
      journal: "Blood",
      year: 2024,
      relevance: 1,
    });
    // t1 covers 2 papers, t2 covers 1 — ordered by coverage, labeled from the topic table.
    expect(r.matchedTopics).toEqual([
      { topicId: "t1", label: "Topic One", pubCount: 2 },
      { topicId: "t2", label: "Topic Two", pubCount: 1 },
    ]);
  });

  it("returns [] for empty/whitespace/control-char input WITHOUT an OpenSearch call", async () => {
    expect(await rankResearchersForDescription("")).toEqual([]);
    expect(await rankResearchersForDescription("   \n\t  ")).toEqual([]);
    // Control chars strip to whitespace (built at runtime; no literal control
    // bytes in source -- the #1602 binary-diff trap).
    expect(await rankResearchersForDescription(String.fromCharCode(0, 7, 27, 127))).toEqual([]);
    expect(mockRelevanceScoresForQuery).not.toHaveBeenCalled();
    expect(mockPublicationTopicFindMany).not.toHaveBeenCalled();
  });

  it("returns [] when the relevance set is empty, without querying the pool", async () => {
    mockRelevanceScoresForQuery.mockResolvedValue(new Map());
    expect(await rankResearchersForDescription("no corpus overlap")).toEqual([]);
    expect(mockPublicationTopicFindMany).not.toHaveBeenCalled();
  });
});

describe("POST /api/edit/matcha (route)", () => {
  const developerCtx = {
    session: { cwid: "dev1", isSuperuser: false, isDeveloper: true },
    effective: { cwid: "dev1", isSuperuser: false, isDeveloper: true },
    realCwid: "dev1",
    impersonatedCwid: null,
    requestId: "req-1",
    body: {} as Record<string, unknown>,
  };

  // Own-scoped on history (not a superuser or developer) but admitted to write via isObserver.
  const observerCtx = {
    ...developerCtx,
    session: { cwid: "obs1", isSuperuser: false, isDeveloper: false },
    effective: { cwid: "obs1", isSuperuser: false, isDeveloper: false },
    realCwid: "obs1",
  };

  function postRequest(ctx: typeof developerCtx, body: Record<string, unknown>) {
    mockReadEditRequest.mockResolvedValue({ ok: true, ctx: { ...ctx, body } });
    return {} as NextRequest;
  }

  it("404s while the flag is off", async () => {
    process.env.MATCHA = "off";
    const resp = await POST(postRequest(developerCtx, { description: "x" }));
    expect(resp.status).toBe(404);
    expect(mockReadEditRequest).not.toHaveBeenCalled();
  });

  it("403s + logs a denial for a non-developer", async () => {
    const nonDev = {
      ...developerCtx,
      session: { cwid: "x1", isSuperuser: false, isDeveloper: false },
      effective: { cwid: "x1", isSuperuser: false, isDeveloper: false },
      realCwid: "x1",
    };
    const resp = await POST(postRequest(nonDev, { description: "x" }));
    expect(resp.status).toBe(403);
    expect(mockLogEditDenial).toHaveBeenCalledWith(
      expect.objectContaining({ path: "/api/edit/matcha", reason: "not_developer_post" }),
    );
    expect(mockRankForDescription).not.toHaveBeenCalled();
  });

  it("admits an observer: the write session has the flag stripped, so the directory is asked", async () => {
    const observer = {
      ...developerCtx,
      session: { cwid: "obs1", isSuperuser: false, isDeveloper: false },
      effective: { cwid: "obs1", isSuperuser: false, isDeveloper: false },
      realCwid: "obs1",
    };
    mockIsObserver.mockResolvedValue(true);
    const resp = await POST(postRequest(observer, { description: "x" }));
    expect(resp.status).toBe(200);
    expect(mockIsObserver).toHaveBeenCalledWith("obs1");
    expect(mockLogEditDenial).not.toHaveBeenCalled();
  });

  it("400s on a missing/blank description", async () => {
    expect((await POST(postRequest(developerCtx, {}))).status).toBe(400);
    expect((await POST(postRequest(developerCtx, { description: "  " }))).status).toBe(400);
    expect(mockRankForDescription).not.toHaveBeenCalled();
  });

  it("maps the bespoke engine into the contract shape (no decomposition ⇒ empty concepts)", async () => {
    // Both engines answer in ONE response shape, so the console has one type to consume.
    // Bespoke does no concept decomposition, so `concepts` and every `contributions` are
    // empty — the rail hides itself and the client re-rank is a no-op, which is the honest
    // rendering of an engine with no per-concept signal to edit. It DOES carry the
    // measures + evidence the spine's headless retrieval cannot produce.
    mockRankForDescription.mockResolvedValue([
      {
        cwid: "a",
        slug: "slug-a",
        preferredName: "Ada L",
        title: "Prof",
        department: "Medicine",
        careerStage: "senior",
        defaultScore: 4.2,
        technologyCount: 1,
        matchedTopics: [{ topicId: "t1", label: "Oncology", pubCount: 7 }],
        topPapers: [
          { pmid: "1", title: "P", year: 2020, journal: "J", relevance: 0.8 },
        ],
      },
    ]);
    const resp = await POST(postRequest(developerCtx, { description: "gene therapy" }));
    expect(resp.status).toBe(200);
    expect(await resp.json()).toEqual({
      submissionId: "sub-new",
      titleOverride: null,
      requesterOverride: null,
      ok: true,
      concepts: [],
      candidates: [
        {
          cwid: "a",
          name: "Ada L",
          profileSlug: "slug-a",
          title: "Prof",
          department: "Medicine",
          fusedScore: 4.2,
          contributions: [],
          technologyCount: 1,
          // Producer #2 of the headshot (the spine is producer #1, asserted in
          // `sponsor-match-spine-run.test.ts`). Derived SERVER-SIDE from the cwid: the field is
          // OPTIONAL on the contract, so only a test stops a producer quietly dropping it — and
          // a card that silently falls back to initials is indistinguishable from a scholar who
          // has no photo. It cannot be derived in the panel: `identityImageEndpoint` reads
          // `process.env.SCHOLARS_HEADSHOT_BASE`, which does not exist in a client component.
          identityImageEndpoint:
            "https://directory.weill.cornell.edu/api/v1/person/profile/a.png?returnGenericOn404=false",
          measures: { careerStage: "senior" },
          evidence: {
            topics: [{ label: "Oncology", pubCount: 7 }],
            papers: [{ pmid: "1", title: "P", year: 2020, journal: "J", relevance: 0.8 }],
          },
        },
      ],
      // "gene therapy" is a purely topical paste — no non-topical ask to extract (#1654).
      preferences: [],
    });
    expect(mockRankForDescription).toHaveBeenCalledWith("gene therapy");
  });

  it("ships the non-topical asks it read out of the paste, on either engine (#1654)", async () => {
    // The extractor is engine-independent — it reads the paste, not the ranking — and the
    // ORDER is deliberately not pre-nudged here: the response carries the preferences and the
    // console applies the boost, so the officer can uncheck one the extractor got wrong.
    const resp = await POST(
      postRequest(developerCtx, {
        description: "We fund fibrosis work by early-career physician-scientists.",
      }),
    );
    expect(resp.status).toBe(200);
    const body = await resp.json();
    expect(body.preferences.map((p: { label: string }) => p.label)).toEqual([
      "Early-career",
      "Physician-scientist",
    ]);
    expect(body.preferences[0]).toMatchObject({ measure: "careerStage", stages: ["early"] });
  });

  describe("engine selection (MATCHA_SPINE)", () => {
    it("spine flag OFF: always bespoke, and any `engine` field is ignored", async () => {
      process.env.MATCHA_SPINE = "off";
      const resp = await POST(postRequest(developerCtx, { description: "x", engine: "spine" }));
      expect(resp.status).toBe(200);
      expect(mockRankForDescription).toHaveBeenCalledWith("x");
      expect(mockRankSpine).not.toHaveBeenCalled();
    });

    it("spine flag ON: defaults to the spine engine (no engine field)", async () => {
      process.env.MATCHA_SPINE = "on";
      const resp = await POST(postRequest(developerCtx, { description: "x" }));
      expect(resp.status).toBe(200);
      expect(mockRankSpine).toHaveBeenCalledWith("x", { include: [] });
      expect(mockRankForDescription).not.toHaveBeenCalled();
    });

    it("spine flag ON: `engine: \"bespoke\"` forces the bespoke engine", async () => {
      process.env.MATCHA_SPINE = "on";
      const resp = await POST(postRequest(developerCtx, { description: "x", engine: "bespoke" }));
      expect(resp.status).toBe(200);
      expect(mockRankForDescription).toHaveBeenCalledWith("x");
      expect(mockRankSpine).not.toHaveBeenCalled();
    });

    it("spine flag ON: `engine: \"spine\"` forces the spine engine", async () => {
      process.env.MATCHA_SPINE = "on";
      const resp = await POST(postRequest(developerCtx, { description: "x", engine: "spine" }));
      expect(resp.status).toBe(200);
      expect(mockRankSpine).toHaveBeenCalledWith("x", { include: [] });
      expect(mockRankForDescription).not.toHaveBeenCalled();
    });

    it("spine flag ON: an unrecognized `engine` value → 400, neither engine called", async () => {
      process.env.MATCHA_SPINE = "on";
      const resp = await POST(postRequest(developerCtx, { description: "x", engine: "turbo" }));
      expect(resp.status).toBe(400);
      expect(await resp.json()).toMatchObject({ ok: false, error: "invalid_engine", field: "engine" });
      expect(mockRankForDescription).not.toHaveBeenCalled();
      expect(mockRankSpine).not.toHaveBeenCalled();
    });

    it("spine flag ON: ships the spine's decomposed concepts + candidates verbatim", async () => {
      process.env.MATCHA_SPINE = "on";
      const concepts = [
        {
          term: "cancer metabolism",
          kind: "concept",
          members: ["cancer metabolism"],
          centrality: 0.9,
          weightFactor: 3.2,
          corpusCoverage: 4.1e-4,
        },
      ];
      const candidates = [
        {
          cwid: "a",
          name: "Ada L",
          profileSlug: "slug-a",
          title: null,
          department: null,
          fusedScore: 1,
          contributions: [{ term: "cancer metabolism", rank: 1 }],
          technologyCount: 0,
        },
      ];
      mockRankSpine.mockResolvedValue({ concepts, candidates });
      const resp = await POST(postRequest(developerCtx, { description: "x" }));
      expect(resp.status).toBe(200);
      // The decomposed inputs must reach the client INTACT — both weight factors and
      // every per-concept rank. Anything the route drops here, the console cannot
      // re-rank over, and the sliders fall back to re-querying.
      // `preferences: []` — the paste stated no non-topical ask. Empty, not absent: the
      // route always answers the question, so a client can tell "no asks" from "this server
      // does not extract asks" (#1654).
      // `ask` is DERIVED from those concepts, not generated by a second LLM call — see
      // `askTitleFrom`. It names the search after its top concepts so the officer (and, later,
      // a submissions list) has a handle that costs no Bedrock tokens and cannot fail.
      expect(await resp.json()).toEqual({
        submissionId: "sub-new",
        titleOverride: null,
        requesterOverride: null,
        ok: true,
        concepts,
        candidates,
        preferences: [],
        ask: { title: "Cancer metabolism" },
      });
    });
  });

  // #1673 accepted a client-supplied `concepts` override and re-retrieved + re-fused on
  // every slider drag. That is the "re-query on every drag" degradation the UI contract
  // rejects, and removing it also removed a client-controlled trust boundary. Re-ranking
  // is now client-side (`rerankCandidates`) over the already-fetched candidates.
  describe("no concept override (the contract's hinge)", () => {
    beforeEach(() => {
      process.env.MATCHA_SPINE = "on";
    });

    it("ignores a `concepts` body field entirely — it is not an input any more", async () => {
      const resp = await POST(
        postRequest(developerCtx, {
          description: "x",
          concepts: [{ term: "injected", centrality: 1 }],
        }),
      );
      expect(resp.status).toBe(200);
      // Not passed through, not validated, not 400 — simply not a parameter. The spine is
      // called with the description and an empty include set (#1780 Phase 2's `include[]` is the
      // ONLY term input the client has, and this body did not send it).
      expect(mockRankSpine).toHaveBeenCalledWith("x", { include: [] });
    });

    it("does not 400 on a garbage `concepts` field (there is no such trust boundary now)", async () => {
      const resp = await POST(postRequest(developerCtx, { description: "x", concepts: "nope" }));
      expect(resp.status).toBe(200);
      expect(mockRankSpine).toHaveBeenCalledWith("x", { include: [] });
    });
  });

  // #1780 Phase 2 — the culled-term include[] path: sanitized at the route, threaded to the spine,
  // and its tail shipped back. The trust-boundary sanitization itself is unit-tested on
  // `sanitizeIncludeTerms`; here we prove the ROUTE actually wires it to the engine (the
  // "declared but never connected" failure mode) — and does not resurrect a scoring override.
  describe("include[] wiring (#1780 Phase 2)", () => {
    beforeEach(() => {
      process.env.MATCHA_SPINE = "on";
    });

    it("sanitizes include[] and passes the term strings to the spine", async () => {
      const resp = await POST(
        postRequest(developerCtx, {
          description: "x",
          include: ["  iPSC  ", "", 42, "iPSC", "organoids"],
        }),
      );
      expect(resp.status).toBe(200);
      // Trimmed, empties/non-strings dropped, de-duped, sorted — never the raw array.
      expect(mockRankSpine).toHaveBeenCalledWith("x", { include: ["iPSC", "organoids"] });
    });

    it("ships the spine's culled tail back to the client", async () => {
      mockRankSpine.mockResolvedValueOnce({
        concepts: [],
        candidates: [
          {
            cwid: "a",
            name: "A",
            profileSlug: "a",
            title: null,
            department: null,
            fusedScore: 0.1,
            contributions: [],
            technologyCount: 0,
          },
        ],
        culled: [{ term: "organoids", kind: "method", centrality: 0.5 }],
      });
      // A unique paste — the route's result cache is module-level and not reset between tests, so a
      // shared "x" would risk serving (or being served) a neighbour's cached ranking.
      const resp = await POST(postRequest(developerCtx, { description: "phase2 culled probe" }));
      expect(resp.status).toBe(200);
      const body = await resp.json();
      expect(body.culled).toEqual([{ term: "organoids", kind: "method", centrality: 0.5 }]);
    });
  });

  // #1780 Phase 2 — the include set must give the RESULT CACHE its own namespace, or a click-to-add
  // would be served the base (no-include) ranking. Asserted on the KEY (via `mockCachedReasonAgg`)
  // because the real cache bypasses under VITEST, so a loader-call assertion cannot catch a key bug.
  describe("cache key namespacing (#1780 Phase 2)", () => {
    beforeEach(() => {
      process.env.MATCHA_SPINE = "on";
    });
    const keyOf = (n: number) => String(mockCachedReasonAgg.mock.calls[n][0]);

    it("a base search and an include search of the same paste get DIFFERENT keys", async () => {
      await POST(postRequest(developerCtx, { description: "x" }));
      await POST(postRequest(developerCtx, { description: "x", include: ["organoids"] }));
      expect(keyOf(0)).not.toBe(keyOf(1));
      // Structurally namespaced under the base key ⇒ no base paste can ever collide with it.
      expect(keyOf(1).startsWith(`${keyOf(0)}:inc:`)).toBe(true);
    });

    it("different include sets get different keys; the same set is stable and order-independent", async () => {
      await POST(postRequest(developerCtx, { description: "x", include: ["a"] })); // 0
      await POST(postRequest(developerCtx, { description: "x", include: ["b"] })); // 1
      await POST(postRequest(developerCtx, { description: "x", include: ["a"] })); // 2
      await POST(postRequest(developerCtx, { description: "x", include: ["a", "b"] })); // 3
      await POST(postRequest(developerCtx, { description: "x", include: ["b", "a"] })); // 4
      expect(keyOf(0)).not.toBe(keyOf(1)); // ["a"] ≠ ["b"]
      expect(keyOf(0)).toBe(keyOf(2)); // ["a"] === ["a"]
      expect(keyOf(0)).not.toBe(keyOf(3)); // ["a"] ≠ ["a","b"]
      expect(keyOf(3)).toBe(keyOf(4)); // ["a","b"] === ["b","a"] (sanitize sorts to one key)
    });
  });

  describe("persisted results (replay without re-running the engine)", () => {
    const concept = {
      term: "cancer metabolism",
      kind: "concept",
      members: [],
      centrality: 0.9,
      weightFactor: 1,
    };
    const candidate = {
      cwid: "a",
      name: "A",
      profileSlug: "a",
      title: null,
      department: null,
      fusedScore: 0.1,
      contributions: [],
      technologyCount: 0,
    };
    beforeEach(() => {
      process.env.MATCHA_SPINE = "on";
      mockRankSpine.mockResolvedValue({
        concepts: [concept],
        candidates: [candidate],
        titleSummary: "Cancer metabolism — Acme",
      });
    });

    it("persists the engine's answer with the run, under the route's full cache key", async () => {
      await POST(postRequest(developerCtx, { description: "x", include: ["organoids"] }));
      const { data } = mockSubmissionCreate.mock.calls[0][0];
      expect(data.result).toEqual({
        concepts: [concept],
        candidates: [candidate],
        titleSummary: "Cancer metabolism — Acme",
      });
      // The SAME key the in-RAM cache used — include/eligibility variants stay distinct.
      expect(data.resultKey).toBe(String(mockCachedReasonAgg.mock.calls[0][0]));
      expect(data.resultKey).toMatch(/^sponsor:spine:v\d+:[0-9a-f]{64}:inc:[0-9a-f]{64}$/);
      // The lookup that preceded it asked for exactly that key on this paste's hash.
      expect(mockSubmissionFindFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { descriptionHash: data.descriptionHash, resultKey: data.resultKey, deletedAt: null },
          orderBy: { createdAt: "desc" },
        }),
      );
    });

    it("never persists an EMPTY answer — the same rule as the in-RAM cache", async () => {
      mockRankSpine.mockResolvedValue({ concepts: [], candidates: [] });
      await POST(postRequest(developerCtx, { description: "x" }));
      const { data } = mockSubmissionCreate.mock.calls[0][0];
      expect(data.result).toBeUndefined();
      expect(data.resultKey).toBeUndefined();
    });

    it("never persists a DEGRADED (dictionary-fallback) answer, even one with candidates", async () => {
      // A Bedrock blip makes the spine answer from the dictionary extractor. That ranking can be
      // non-empty, so the empty check passes — but stored with no expiry it would be the answer
      // for every later replay of this paste. The RAM cache forgets it in 30 min; the row must not
      // remember it at all.
      mockRankSpine.mockResolvedValue({
        concepts: [concept],
        candidates: [candidate],
        degraded: true,
      });
      const resp = await POST(postRequest(developerCtx, { description: "x" }));
      expect(resp.status).toBe(200);
      expect((await resp.json()).candidates).toEqual([candidate]); // still served
      const { data } = mockSubmissionCreate.mock.calls[0][0];
      expect(data.result).toBeUndefined();
      expect(data.resultKey).toBeUndefined();
    });

    it("serves a persisted answer WITHOUT running the engine, labelled with its date", async () => {
      // Two reads: the newest matching row's id (narrow columns only, so MySQL never sorts the
      // multi-MB JSON — 1038 "Out of sort memory"), then its answer by id.
      mockSubmissionFindFirst.mockImplementation(async (args: { where: object }) =>
        "resultKey" in args.where ? { id: "stored-1" } : null,
      );
      mockSubmissionFindUnique.mockResolvedValue({
        result: { concepts: [concept], candidates: [candidate], titleSummary: "Stored — Acme" },
        createdAt: new Date("2026-09-04T16:30:38Z"),
      });
      const resp = await POST(postRequest(developerCtx, { description: "x" }));
      expect(resp.status).toBe(200);
      const body = await resp.json();
      expect(body.candidates).toEqual([candidate]);
      expect(body.titleSummary).toBe("Stored — Acme");
      expect(body.asOf).toBe("2026-09-04T16:30:38.000Z");
      const sortQuery = mockSubmissionFindFirst.mock.calls.find((c) => "resultKey" in c[0].where)!;
      expect(sortQuery[0].select).toEqual({ id: true });
      expect(mockSubmissionFindUnique).toHaveBeenCalledWith({
        where: { id: "stored-1", deletedAt: null },
        select: { result: true, createdAt: true },
      });
      expect(mockRankSpine).not.toHaveBeenCalled();
      expect(mockCachedReasonAgg).not.toHaveBeenCalled();
      // The ask is still recorded — but this row carries no answer of its own.
      expect(mockSubmissionCreate).toHaveBeenCalledTimes(1);
      const { data } = mockSubmissionCreate.mock.calls[0][0];
      expect(data.candidateCount).toBe(1);
      expect(data.result).toBeUndefined();
      expect(data.resultKey).toBeUndefined();
    });

    describe("a scholar who hides Available technologies", () => {
      const measures = { researcherType: "basic_scientist", researchKinds: ["lab"] };
      const holder = (cwid: string) => ({ ...candidate, cwid, technologyCount: 2, measures });
      const none = { ...candidate, cwid: "none", measures };
      const plantStored = () => {
        mockSubmissionFindFirst.mockImplementation(async (args: { where: object }) =>
          "resultKey" in args.where ? { id: "stored-1" } : null,
        );
        mockSubmissionFindUnique.mockResolvedValue({
          result: { concepts: [concept], candidates: [holder("hider"), holder("shower"), none] },
          createdAt: new Date("2026-09-04T16:30:38Z"),
        });
      };
      const run = async () => {
        const resp = await POST(postRequest(developerCtx, { description: "x" }));
        expect(resp.status).toBe(200);
        const { candidates } = (await resp.json()) as { candidates: MatchaCandidate[] };
        const by = new Map(candidates.map((c) => [c.cwid, c]));
        return (cwid: string) => ({
          count: by.get(cwid)!.technologyCount,
          tier: candidateFitTier(by.get(cwid)!, 0.1),
        });
      };

      it("gets no count, even on a stored answer, and keeps the fit label", async () => {
        plantStored();
        mockFieldOverrideFindMany.mockResolvedValueOnce([{ entityId: "hider" }]);
        const of = await run();
        expect(of("hider")).toEqual({ count: 0, tier: "strong" });
        expect(of("shower")).toEqual({ count: 2, tier: "strong" });
        expect(of("none")).toEqual({ count: 0, tier: "good" });
        // Asked about technology holders only.
        expect(mockFieldOverrideFindMany).toHaveBeenCalledWith(
          expect.objectContaining({
            where: {
              entityType: "scholar",
              fieldName: "hideTechnologies",
              value: "true",
              entityId: { in: ["hider", "shower"] },
            },
          }),
        );
      });

      it("withholds every count when the switch cannot be read, and still answers", async () => {
        plantStored();
        mockFieldOverrideFindMany.mockRejectedValueOnce(new Error("replica down"));
        const of = await run();
        expect(of("hider")).toEqual({ count: 0, tier: "strong" });
        expect(of("shower")).toEqual({ count: 0, tier: "strong" });
      });

      it("persists the engine's own count, so un-hiding brings it back", async () => {
        mockRankSpine.mockResolvedValue({ concepts: [concept], candidates: [holder("hider")] });
        mockFieldOverrideFindMany.mockResolvedValueOnce([{ entityId: "hider" }]);
        const of = await run();
        expect(of("hider").count).toBe(0);
        expect(mockSubmissionCreate.mock.calls[0][0].data.result.candidates[0].technologyCount).toBe(2);
      });
    });

    it("`fresh: true` skips the stored answer, runs the engine, and persists the new run", async () => {
      mockSubmissionFindFirst.mockResolvedValue({
        result: { concepts: [], candidates: [candidate] },
        createdAt: new Date("2026-09-04T16:30:38Z"),
      });
      const resp = await POST(postRequest(developerCtx, { description: "x", fresh: true }));
      const body = await resp.json();
      // The STORED-ANSWER lookup (keyed on `resultKey`) is skipped; the Rename inheritance read
      // (keyed on `titleOverride`) still runs, and is not a stored answer.
      const storedLookups = mockSubmissionFindFirst.mock.calls.filter((c) => "resultKey" in c[0].where);
      expect(storedLookups).toHaveLength(0);
      expect(mockRankSpine).toHaveBeenCalledTimes(1);
      expect(body.asOf).toBeUndefined();
      expect(mockSubmissionCreate.mock.calls[0][0].data.resultKey).toMatch(/^sponsor:spine:/);
    });

    it("looks stored answers up under a VERSIONED key, so a result-shape change retires old rows", async () => {
      // Persisted answers never expire. Without the version segment, a saved search would keep
      // replaying a result missing whatever field the console now reads (#3235's researcher type).
      mockSubmissionFindFirst.mockResolvedValue(null);
      await POST(postRequest(developerCtx, { description: "x" }));
      const key = mockSubmissionFindFirst.mock.calls[0][0].where.resultKey as string;
      expect(key).toMatch(/^sponsor:spine:v\d+:[0-9a-f]{64}$/);
    });

    it("a failed lookup is a cold run, not an error", async () => {
      mockSubmissionFindFirst.mockRejectedValue(new Error("replica down"));
      const resp = await POST(postRequest(developerCtx, { description: "x" }));
      expect(resp.status).toBe(200);
      expect(mockRankSpine).toHaveBeenCalledTimes(1);
      expect((await resp.json()).asOf).toBeUndefined();
    });
  });

  // ── Retention (#6d) ───────────────────────────────────────────────────────
  describe("purposes and External Affairs Communications", () => {
    // A Communications grant only: no development role, not an observer.
    const commsSession = { cwid: "com1", isSuperuser: false, isDeveloper: false, isCommunications: true };
    const commsCtx = { ...developerCtx, session: commsSession, effective: commsSession, realCwid: "com1" };

    afterEach(() => {
      delete process.env.MATCHA_PURPOSES;
    });

    it("admits Communications only while MATCHA_PURPOSES is on, own rows only", async () => {
      process.env.MATCHA_PURPOSES = "on";
      expect((await POST(postRequest(commsCtx, { description: "x", purpose: "press" }))).status).toBe(200);
      expect(mockIsObserver).not.toHaveBeenCalled();
      // No Industry for External Affairs alone, named or reached by leaving the purpose out.
      expect((await POST(postRequest(commsCtx, { description: "x", purpose: "industry" }))).status).toBe(400);
      expect((await POST(postRequest(commsCtx, { description: "x" }))).status).toBe(400);
      mockGetEffectiveEditSession.mockResolvedValue(commsSession);
      mockSubmissionFindMany.mockResolvedValue([]);
      const listed = await GET();
      expect(listed.status).toBe(200);
      expect(mockSubmissionFindMany.mock.calls[0][0].where).toEqual({ submittedBy: "com1", deletedAt: null });
      expect(await listed.json()).toMatchObject({ scope: "own" });

      process.env.MATCHA_PURPOSES = "off";
      expect((await POST(postRequest(commsCtx, { description: "x" }))).status).toBe(403);
      expect((await GET()).status).toBe(403);
      expect((await PATCH(postRequest(commsCtx, { submissionId: "s1", title: "y" }))).status).toBe(403);
      expect((await DELETE(postRequest(commsCtx, { submissionId: "s1" }))).status).toBe(403);
    });

    it("refuses Grant Matcha and eligibility signals to a Communications-only sign-in", async () => {
      process.env.MATCHA_PURPOSES = "on";
      for (const extra of [{ target: "grants" }, { eligibilitySignals: true }]) {
        const resp = await POST(postRequest(commsCtx, { description: "x", purpose: "press", ...extra }));
        expect(resp.status).toBe(403);
        expect(await resp.json()).toEqual({ ok: false, error: "not_grant_matcha_post", field: "target" });
      }
      expect(mockSubmissionCreate).not.toHaveBeenCalled();
      // A plain people search is still theirs.
      expect((await POST(postRequest(commsCtx, { description: "x", purpose: "press" }))).status).toBe(200);
    });

    it("POST refuses a purpose the sign-in may not use (invalid_purpose), never swapping it", async () => {
      process.env.MATCHA_PURPOSES = "off";
      const general = await POST(postRequest(developerCtx, { description: "x", purpose: "general" }));
      expect(general.status).toBe(400);
      expect(await general.json()).toEqual({ ok: false, error: "invalid_purpose", field: "purpose" });

      process.env.MATCHA_PURPOSES = "on";
      const unknown = await POST(postRequest(developerCtx, { description: "x", purpose: "toString" }));
      expect(unknown.status).toBe(400);
      expect(mockSubmissionCreate).not.toHaveBeenCalled();

      expect((await POST(postRequest(developerCtx, { description: "x", purpose: "general" }))).status).toBe(200);
      expect(mockSubmissionCreate.mock.calls[0][0].data.purpose).toBe("general");
    });

    it("GET counts only the briefs written in the style of each search's purpose", async () => {
      mockGetEffectiveEditSession.mockResolvedValue({ cwid: "dev1", isSuperuser: false, isDeveloper: true });
      mockSubmissionFindMany.mockResolvedValue([
        { id: "r1", descriptionHash: "h1", purpose: "general", submittedBy: "dev1" },
        { id: "r2", descriptionHash: "h2", purpose: null, submittedBy: "dev1" },
      ]);
      mockBriefGroupBy.mockResolvedValue([
        { descriptionHash: "h1", style: "industry", _count: { _all: 3 } },
        { descriptionHash: "h1", style: "other", _count: { _all: 9 } },
        { descriptionHash: "h2", style: "other", _count: { _all: 4 } },
      ]);
      const body = await (await GET()).json();
      expect(mockBriefGroupBy.mock.calls[0][0].by).toEqual(["descriptionHash", "style"]);
      expect(body.submissions.map((r: { briefCount: number }) => r.briefCount)).toEqual([3, 0]);
    });

    it("PATCH refuses an unknown purpose (invalid_purpose) before touching a row", async () => {
      process.env.MATCHA_PURPOSES = "on";
      const resp = await PATCH(postRequest(developerCtx, { submissionId: "s1", purpose: "toString" }));
      expect(resp.status).toBe(400);
      expect(await resp.json()).toMatchObject({ error: "invalid_purpose" });
      expect(mockSubmissionUpdateMany).not.toHaveBeenCalled();
    });
  });

  describe("unit administrators (MATCHA_UNIT_ADMINS)", () => {
    // A unit_admin grant only: no development role, not an observer, no External Affairs grant.
    const unitSession = { cwid: "ua1", isSuperuser: false, isDeveloper: false };
    const unitCtx = { ...developerCtx, session: unitSession, effective: unitSession, realCwid: "ua1" };

    beforeEach(() => {
      process.env.MATCHA_PURPOSES = "on";
      process.env.MATCHA_UNIT_ADMINS = "on";
      mockUnitAdminFindFirst.mockResolvedValue({ cwid: "ua1" });
    });
    afterEach(() => {
      delete process.env.MATCHA_PURPOSES;
      delete process.env.MATCHA_UNIT_ADMINS;
    });

    it("admits a unit administrator under General, own rows only, never Industry", async () => {
      expect((await POST(postRequest(unitCtx, { description: "x", purpose: "general" }))).status).toBe(200);
      expect(mockUnitAdminFindFirst).toHaveBeenCalledWith({
        where: { cwid: "ua1", entityType: { not: "college" } },
        select: { cwid: true },
      });
      expect(mockSubmissionCreate.mock.calls[0][0].data.purpose).toBe("general");
      const industry = await POST(postRequest(unitCtx, { description: "x", purpose: "industry" }));
      expect(industry.status).toBe(400);
      expect(await industry.json()).toEqual({ ok: false, error: "invalid_purpose", field: "purpose" });
      // Leaving the purpose out is checked as Industry.
      expect((await POST(postRequest(unitCtx, { description: "x" }))).status).toBe(400);
      expect((await POST(postRequest(unitCtx, { description: "x", purpose: "press" }))).status).toBe(400);

      mockGetEffectiveEditSession.mockResolvedValue(unitSession);
      mockSubmissionFindMany.mockResolvedValue([]);
      const listed = await GET();
      expect(listed.status).toBe(200);
      expect(mockSubmissionFindMany.mock.calls[0][0].where).toEqual({ submittedBy: "ua1", deletedAt: null });
    });

    it("refuses Grant Matcha and eligibility signals to a unit administrator", async () => {
      for (const extra of [{ target: "grants" }, { eligibilitySignals: true }]) {
        const resp = await POST(postRequest(unitCtx, { description: "x", purpose: "general", ...extra }));
        expect(resp.status).toBe(403);
        expect(await resp.json()).toEqual({ ok: false, error: "not_grant_matcha_post", field: "target" });
      }
      expect(mockSubmissionCreate).not.toHaveBeenCalled();
    });

    it("refuses a unit administrator while either flag is off, or with no grant", async () => {
      process.env.MATCHA_UNIT_ADMINS = "off";
      expect((await POST(postRequest(unitCtx, { description: "x", purpose: "general" }))).status).toBe(403);
      expect(mockUnitAdminFindFirst).not.toHaveBeenCalled();
      mockGetEffectiveEditSession.mockResolvedValue(unitSession);
      expect((await GET()).status).toBe(403);

      process.env.MATCHA_UNIT_ADMINS = "on";
      process.env.MATCHA_PURPOSES = "off";
      expect((await POST(postRequest(unitCtx, { description: "x" }))).status).toBe(403);

      process.env.MATCHA_PURPOSES = "on";
      mockUnitAdminFindFirst.mockResolvedValue(null);
      expect((await POST(postRequest(unitCtx, { description: "x", purpose: "general" }))).status).toBe(403);
      // A failed read fails closed.
      mockUnitAdminFindFirst.mockRejectedValue(new Error("replica down"));
      expect((await POST(postRequest(unitCtx, { description: "x", purpose: "general" }))).status).toBe(403);
    });

    it("keeps every purpose for an observer who also administers a unit", async () => {
      mockIsObserver.mockResolvedValue(true);
      expect((await POST(postRequest(unitCtx, { description: "x", purpose: "industry" }))).status).toBe(200);
    });
  });

  describe("Matcha Phase 3: submissionId, Rename, briefs on DELETE", () => {
    it("POST returns the retained row's id (briefs and Rename key off it)", async () => {
      const resp = await POST(postRequest(developerCtx, { description: "x" }));
      expect(await resp.json()).toMatchObject({ submissionId: "sub-new", titleOverride: null });
    });

    it("POST inherits the paste's Rename onto the new run, so a replay keeps the name", async () => {
      mockSubmissionFindFirst.mockImplementation(async (args: { where: Record<string, unknown> }) =>
        "titleOverride" in args.where && args.where.submittedBy === "dev1"
          ? { titleOverride: "Wave 1 scouting" }
          : null,
      );
      const resp = await POST(postRequest(developerCtx, { description: "x" }));
      expect(mockSubmissionCreate.mock.calls[0][0].data.titleOverride).toBe("Wave 1 scouting");
      expect(await resp.json()).toMatchObject({ titleOverride: "Wave 1 scouting" });
    });

    it("DELETE removes the paste's briefs only when NO run of it remains", async () => {
      mockSubmissionFindUnique.mockResolvedValue({ descriptionHash: "h-abc" });
      mockSubmissionDeleteMany.mockResolvedValue({ count: 1 });

      // A colleague still has runs of this paste: their briefs (and notes) survive.
      mockSubmissionCount.mockResolvedValue(2);
      mockIsObserver.mockResolvedValue(true);
      expect((await DELETE(postRequest(observerCtx, { submissionId: "s1" }))).status).toBe(200);
      expect(mockSubmissionCount).toHaveBeenCalledWith({
        where: { descriptionHash: "h-abc", deletedAt: null },
      });
      expect(mockBriefDeleteMany).not.toHaveBeenCalled();

      // The last run goes: so do the briefs.
      mockSubmissionCount.mockResolvedValue(0);
      expect((await DELETE(postRequest(observerCtx, { submissionId: "s1" }))).status).toBe(200);
      expect(mockBriefDeleteMany).toHaveBeenCalledWith({ where: { descriptionHash: "h-abc" } });
    });

    it("PATCH renames every run of the paste in the caller's scope; empty clears it", async () => {
      mockIsObserver.mockResolvedValue(true);
      mockSubmissionFindUnique.mockResolvedValue({ descriptionHash: "h-abc", title: "generated" });

      const renamed = await PATCH(postRequest(observerCtx, { submissionId: "s1", title: "  Wave 1  " }));
      expect(renamed.status).toBe(200);
      expect(await renamed.json()).toMatchObject({ title: "Wave 1", titleOverride: "Wave 1" });
      expect(mockSubmissionFindUnique.mock.calls[0][0].where).toEqual({ id: "s1", submittedBy: "obs1", deletedAt: null });
      expect(mockSubmissionUpdateMany).toHaveBeenCalledWith({
        where: { descriptionHash: "h-abc", submittedBy: "obs1", deletedAt: null },
        data: { titleOverride: "Wave 1" },
      });

      const cleared = await PATCH(postRequest(observerCtx, { submissionId: "s1", title: "   " }));
      expect(await cleared.json()).toMatchObject({ title: "generated", titleOverride: null });
      expect(mockSubmissionUpdateMany).toHaveBeenLastCalledWith({
        where: { descriptionHash: "h-abc", submittedBy: "obs1", deletedAt: null },
        data: { titleOverride: null },
      });
    });

    it("PATCH rename: 400 on a non-string or >120-char title, 404 out of scope, 403 without Matcha", async () => {
      expect((await PATCH(postRequest(developerCtx, { submissionId: "s1", title: 5 }))).status).toBe(400);
      expect(
        (await PATCH(postRequest(developerCtx, { submissionId: "s1", title: "x".repeat(121) }))).status,
      ).toBe(400);
      mockSubmissionFindUnique.mockResolvedValue(null);
      expect((await PATCH(postRequest(developerCtx, { submissionId: "s1", title: "y" }))).status).toBe(404);
      expect(mockSubmissionUpdateMany).not.toHaveBeenCalled();
      const outsider = {
        ...developerCtx,
        session: { cwid: "x1", isSuperuser: false, isDeveloper: false },
        effective: { cwid: "x1", isSuperuser: false, isDeveloper: false },
        realCwid: "x1",
      };
      expect((await PATCH(postRequest(outsider, { submissionId: "s1", title: "y" }))).status).toBe(403);
    });

    // ── Requester (who is asking) ──
    const GENERATED = "Northlake Therapeutics — Metabolic disease and obesity · Early career";
    /** The paste's stored answer, as `loadStoredResult` reads it (keys first, then the JSON). */
    function storedRequester(requester?: string) {
      mockSubmissionFindMany.mockImplementation(
        async (args: { select: Record<string, boolean> }) =>
          args.select.resultKey
            ? [{ id: "r1", resultKey: "sponsor:spine:v4:h" }]
            : [
                {
                  id: "r1",
                  result: { concepts: [], candidates: [], ...(requester ? { requester } : {}) },
                },
              ],
      );
    }
    function row(extra: Record<string, unknown> = {}) {
      mockSubmissionFindUnique.mockResolvedValue({
        descriptionHash: "h-abc",
        title: GENERATED,
        titleOverride: null,
        requesterOverride: null,
        ...extra,
      });
    }

    it("PATCH requester: sets the override on every run in scope and re-composes an un-renamed title", async () => {
      mockIsObserver.mockResolvedValue(true);
      storedRequester("Northlake Therapeutics");
      row();
      const resp = await PATCH(
        postRequest(observerCtx, { submissionId: "s1", requester: "  Quillfin  Bio " }),
      );
      expect(resp.status).toBe(200);
      const want = "Quillfin Bio — Metabolic disease and obesity · Early career";
      expect(await resp.json()).toMatchObject({
        title: want,
        titleOverride: want,
        requester: "Northlake Therapeutics",
        requesterOverride: "Quillfin Bio",
      });
      expect(mockSubmissionFindUnique.mock.calls[0][0].where).toEqual({
        id: "s1",
        submittedBy: "obs1",
        deletedAt: null,
      });
      expect(mockSubmissionUpdateMany).toHaveBeenCalledWith({
        where: { descriptionHash: "h-abc", submittedBy: "obs1", deletedAt: null },
        data: { requesterOverride: "Quillfin Bio", titleOverride: want },
      });
    });

    it("PATCH requester: empty or null reverts to the model's requester and clears the composed title", async () => {
      storedRequester("Northlake Therapeutics");
      for (const requester of ["", null, "Northlake Therapeutics"]) {
        row({
          requesterOverride: "Quillfin Bio",
          titleOverride: "Quillfin Bio — Metabolic disease and obesity · Early career",
        });
        const resp = await PATCH(postRequest(developerCtx, { submissionId: "s1", requester }));
        expect(await resp.json()).toMatchObject({
          title: GENERATED,
          titleOverride: null,
          requester: "Northlake Therapeutics",
          requesterOverride: null,
        });
        expect(mockSubmissionUpdateMany).toHaveBeenLastCalledWith({
          where: { descriptionHash: "h-abc", deletedAt: null },
          data: { requesterOverride: null, titleOverride: null },
        });
      }
    });

    it("PATCH requester: leaves a manual Rename alone", async () => {
      storedRequester("Northlake Therapeutics");
      row({ titleOverride: "Wave 1 scouting" });
      const resp = await PATCH(
        postRequest(developerCtx, { submissionId: "s1", requester: "Quillfin Bio" }),
      );
      expect(await resp.json()).toMatchObject({
        title: "Wave 1 scouting",
        titleOverride: "Wave 1 scouting",
        requesterOverride: "Quillfin Bio",
      });
    });

    it("PATCH requester: an OLD row whose title carries its org is re-prefixed, never double-prefixed", async () => {
      storedRequester(undefined); // stored before `requester` existed
      row({ title: "Acme Bio — cardiac fibrosis reversal" });
      const set = await PATCH(
        postRequest(developerCtx, { submissionId: "s1", requester: "Quillfin Bio" }),
      );
      expect(await set.json()).toMatchObject({
        title: "Quillfin Bio — cardiac fibrosis reversal",
        requester: null,
      });
      // A run with no stored answer at all composes from the title the same way.
      mockSubmissionFindMany.mockResolvedValue([]);
      row({ title: "Cardiac fibrosis" });
      const fresh = await PATCH(
        postRequest(developerCtx, { submissionId: "s1", requester: "Quillfin Bio" }),
      );
      expect((await fresh.json()).title).toBe("Quillfin Bio — Cardiac fibrosis");
    });

    it("PATCH requester: 400 on non-string or >120 chars, 404 out of scope, 403 without Matcha", async () => {
      storedRequester("Northlake Therapeutics");
      expect(
        (await PATCH(postRequest(developerCtx, { submissionId: "s1", requester: 5 }))).status,
      ).toBe(400);
      expect(
        (await PATCH(postRequest(developerCtx, { submissionId: "s1", requester: "x".repeat(121) })))
          .status,
      ).toBe(400);
      mockSubmissionFindUnique.mockResolvedValue(null);
      expect(
        (await PATCH(postRequest(developerCtx, { submissionId: "s1", requester: "y" }))).status,
      ).toBe(404);
      expect(mockSubmissionUpdateMany).not.toHaveBeenCalled();
      const outsider = {
        ...developerCtx,
        session: { cwid: "x1", isSuperuser: false, isDeveloper: false },
        effective: { cwid: "x1", isSuperuser: false, isDeveloper: false },
        realCwid: "x1",
      };
      expect(
        (await PATCH(postRequest(outsider, { submissionId: "s1", requester: "y" }))).status,
      ).toBe(403);
    });

    it("PATCH rename: clearing it restores the generated title WITH the officer's requester", async () => {
      storedRequester("Northlake Therapeutics");
      row({ requesterOverride: "Quillfin Bio", titleOverride: "Wave 1" });
      const resp = await PATCH(postRequest(developerCtx, { submissionId: "s1", title: "" }));
      const want = "Quillfin Bio — Metabolic disease and obesity · Early career";
      expect(await resp.json()).toMatchObject({ title: want, titleOverride: want });
    });

    it("POST ships the model's requester and inherits the paste's requester override", async () => {
      process.env.MATCHA_SPINE = "on";
      mockRankSpine.mockResolvedValue({
        concepts: [
          { term: "obesity", kind: "concept", members: [], centrality: 1, weightFactor: 1 },
        ],
        candidates: [],
        titleSummary: "Metabolic disease and obesity",
        requester: "Northlake Therapeutics",
      });
      mockSubmissionFindFirst.mockImplementation(
        async (args: { where: Record<string, unknown> }) =>
          "requesterOverride" in args.where && args.where.submittedBy === "dev1"
            ? { requesterOverride: "Quillfin Bio" }
            : null,
      );
      const resp = await POST(postRequest(developerCtx, { description: "x" }));
      const body = await resp.json();
      expect(body).toMatchObject({
        requester: "Northlake Therapeutics",
        requesterOverride: "Quillfin Bio",
        ask: { title: "Northlake Therapeutics — Metabolic disease and obesity" },
      });
      const { data } = mockSubmissionCreate.mock.calls[0][0];
      expect(data.requesterOverride).toBe("Quillfin Bio");
      // The stored `title` stays the GENERATED one (model's requester): reverting restores it.
      expect(data.title).toBe("Northlake Therapeutics — Metabolic disease and obesity");
    });
  });

  describe("retained searches", () => {
    it("retains the search — the paste IN FULL, its handle, engine, count and actor", async () => {
      process.env.MATCHA_SPINE = "on";
      mockRankSpine.mockResolvedValue({
        concepts: [
          { term: "cancer metabolism", kind: "concept", members: [], centrality: 0.9, weightFactor: 1 },
        ],
        candidates: [
          {
            cwid: "a",
            name: "A",
            profileSlug: "a",
            title: null,
            department: null,
            fusedScore: 0.1,
            contributions: [],
            technologyCount: 0,
          },
        ],
      });

      const resp = await POST(postRequest(developerCtx, { description: "  Cancer metabolism.  " }));
      expect(resp.status).toBe(200);

      expect(mockSubmissionCreate).toHaveBeenCalledTimes(1);
      const { data } = mockSubmissionCreate.mock.calls[0][0];
      // THE PASTE, VERBATIM — not the engine's normalised/truncated view of it. Keeping the
      // real text is the entire reason this row exists (the λ gold set needs REAL sponsor
      // prose, not our reconstruction of it).
      expect(data.description).toBe("  Cancer metabolism.  ");
      expect(data.title).toBe("Cancer metabolism");
      expect(data.engine).toBe("spine");
      expect(data.candidateCount).toBe(1);
      expect(data.submittedBy).toBe("dev1");
      // A 64-char hex digest — the same key the result cache uses, so a row and its cached
      // result identify the same search.
      expect(data.descriptionHash).toMatch(/^[0-9a-f]{64}$/);
    });

    it("STILL SERVES THE RANKING when the retention write fails — the archive is a by-product", async () => {
      // A retention failure must never cost the officer their answer. If this ever regresses,
      // a DB blip takes down the matcher itself.
      process.env.MATCHA_SPINE = "on";
      mockRankSpine.mockResolvedValue({ concepts: [], candidates: [] });
      mockSubmissionCreate.mockRejectedValue(new Error("db down"));

      const resp = await POST(postRequest(developerCtx, { description: "x" }));
      expect(resp.status).toBe(200);
      expect(await resp.json()).toMatchObject({ ok: true });
    });

    it("DELETE erases EVERY RUN of that paste — the console's promise, made true", async () => {
      // THE BUG THIS REPLACES, and the test that used to enshrine it:
      //   expect(mockSubmissionDeleteMany).toHaveBeenCalledWith({ where: { id: "s1" } })
      //
      // The console says, verbatim: "Delete any search to remove its text for good." It was not
      // true. `descriptionHash` is deliberately NON-UNIQUE — every re-run of a paste is its own
      // row, because the record of WHEN a result changed is the reason the table exists. So a
      // paste run three times had THREE rows carrying the sponsor's prose in full, and deleting
      // by `id` erased one and left the text sitting in the other two.
      //
      // Staging had exactly this: one paste, four rows. A retention promise that holds only for
      // pastes run exactly once is not a retention promise. The unit of erasure is the PASTE.
      mockIsObserver.mockResolvedValue(true);
      mockSubmissionFindUnique.mockResolvedValue({ descriptionHash: "h-abc" });
      mockSubmissionDeleteMany.mockResolvedValue({ count: 3 }); // three runs of the same paste

      const resp = await DELETE(postRequest(observerCtx, { submissionId: "s1" }));

      expect(resp.status).toBe(200);
      expect(await resp.json()).toEqual({ ok: true, deleted: "s1", count: 3 });
      // BY HASH, NOT BY ID. Revert this to `{ where: { id: "s1" } }` and the sponsor's words
      // survive their own deletion.
      expect(mockSubmissionDeleteMany).toHaveBeenCalledWith({
        where: { descriptionHash: "h-abc", submittedBy: "obs1" },
      });
    });

    it("DELETE is scoped like GET (#1776): out-of-scope 404s and erases nothing; own row erases", async () => {
      // An observer's GET shows them only their own rows. DELETE must apply
      // the SAME predicate — otherwise they could erase a paste they are not allowed to read.
      // Out of scope: the scoped lookup finds nothing (a real DB would not match another
      // officer's row under `submittedBy: "dev1"`).
      mockIsObserver.mockResolvedValue(true);
      mockSubmissionFindUnique.mockResolvedValue(null);
      const denied = await DELETE(postRequest(observerCtx, { submissionId: "theirs" }));
      expect(denied.status).toBe(404);
      expect(mockSubmissionFindUnique.mock.calls[0][0].where).toEqual({
        id: "theirs",
        submittedBy: "obs1",
        deletedAt: null,
      });
      expect(mockSubmissionDeleteMany).not.toHaveBeenCalled();

      // In scope: the same observer deleting their own row succeeds, and the erase is bounded
      // by the same scope so a colleague's run of an identical paste survives.
      mockSubmissionFindUnique.mockResolvedValue({ descriptionHash: "h-mine" });
      mockSubmissionDeleteMany.mockResolvedValue({ count: 1 });
      const ok = await DELETE(postRequest(observerCtx, { submissionId: "mine" }));
      expect(ok.status).toBe(200);
      expect(mockSubmissionFindUnique.mock.calls[1][0].where).toEqual({
        id: "mine",
        submittedBy: "obs1",
        deletedAt: null,
      });
      expect(mockSubmissionDeleteMany).toHaveBeenCalledWith({
        where: { descriptionHash: "h-mine", submittedBy: "obs1" },
      });
    });

    it("DELETE by a DEVELOPER is unscoped, like their GET (widened 2026-10-27)", async () => {
      mockSubmissionFindUnique.mockResolvedValue({ descriptionHash: "h-any" });
      mockSubmissionDeleteMany.mockResolvedValue({ count: 1 });
      const resp = await DELETE(postRequest(developerCtx, { submissionId: "theirs" }));
      expect(resp.status).toBe(200);
      expect(mockSubmissionFindUnique.mock.calls[0][0].where).toEqual({ id: "theirs", deletedAt: null });
    });

    it("DELETE by a SUPERUSER is unscoped — erasure on behalf of any officer", async () => {
      const superCtx = {
        ...developerCtx,
        session: { cwid: "su1", isSuperuser: true, isDeveloper: false },
      };
      mockSubmissionFindUnique.mockResolvedValue({ descriptionHash: "h-any" });
      mockSubmissionDeleteMany.mockResolvedValue({ count: 2 });
      const resp = await DELETE(postRequest(superCtx, { submissionId: "theirs" }));
      expect(resp.status).toBe(200);
      expect(mockSubmissionFindUnique.mock.calls[0][0].where).toEqual({ id: "theirs", deletedAt: null });
      expect(mockSubmissionDeleteMany).toHaveBeenCalledWith({
        where: { descriptionHash: "h-any" },
      });
    });

    it("DELETE 404s when the row is already gone", async () => {
      // Unchanged behaviour: two officers clicking the same button, or a retry. The lookup finds
      // nothing, so there is no hash to erase by — 404, not a 500.
      mockSubmissionFindUnique.mockResolvedValue(null);
      const resp = await DELETE(postRequest(developerCtx, { submissionId: "nope" }));
      expect(resp.status).toBe(404);
      expect(mockSubmissionDeleteMany).not.toHaveBeenCalled();
    });

    describe("DELETE and the feedback study (MATCHA_FEEDBACK)", () => {
      beforeEach(() => {
        mockIsObserver.mockResolvedValue(true);
        mockSubmissionFindUnique.mockResolvedValue({ descriptionHash: "h-abc" });
        mockSubmissionDeleteMany.mockResolvedValue({ count: 2 });
        mockSubmissionCount.mockResolvedValue(1);
      });

      it("someone outside the study: runs erased as before, and their feedback on the paste with them", async () => {
        for (const mode of [undefined, "on", "participants"]) {
          vi.clearAllMocks();
          if (mode) process.env.MATCHA_FEEDBACK = mode;
          const resp = await DELETE(postRequest(observerCtx, { submissionId: "s1" }));
          expect(await resp.json()).toEqual({ ok: true, deleted: "s1", count: 2 });
          expect(mockSubmissionDeleteMany).toHaveBeenCalledWith({
            where: { descriptionHash: "h-abc", submittedBy: "obs1" },
          });
          // Their own answers only: a colleague's feedback on the same paste is not theirs to erase.
          const theirs = { where: { descriptionHash: "h-abc", markedBy: "obs1" } };
          expect(mockFeedbackMarkDeleteMany).toHaveBeenCalledWith(theirs);
          expect(mockFeedbackSearchDeleteMany).toHaveBeenCalledWith(theirs);
          // Nothing is hidden: no row gets a deletedAt.
          expect(mockSubmissionUpdateMany).not.toHaveBeenCalled();
        }
      });

      it("the participant table decides, not the flag: a participant's delete hides with the flag off", async () => {
        for (const mode of [undefined, "off"]) {
          vi.clearAllMocks();
          if (mode) process.env.MATCHA_FEEDBACK = mode;
          else delete process.env.MATCHA_FEEDBACK;
          mockParticipantFindMany.mockResolvedValue([{ cwid: "obs1" }]);
          mockSubmissionUpdateMany.mockResolvedValue({ count: 2 });
          mockSubmissionDeleteMany.mockResolvedValue({ count: 0 });
          const resp = await DELETE(postRequest(observerCtx, { submissionId: "s1" }));
          expect(await resp.json()).toEqual({ ok: true, deleted: "s1", count: 2 });
          expect(mockSubmissionUpdateMany).toHaveBeenCalledWith({
            where: { descriptionHash: "h-abc", submittedBy: { in: ["obs1"] }, deletedAt: null },
            data: { deletedAt: expect.any(Date) },
          });
          // Neither their runs (hidden earlier or now) nor their answers match any erase.
          const notTheirs = { NOT: { submittedBy: { in: ["obs1"] } } };
          expect(mockSubmissionDeleteMany.mock.calls[0][0].where).toMatchObject(notTheirs);
          const kept = { where: { descriptionHash: "h-abc", markedBy: "obs1", NOT: { markedBy: { in: ["obs1"] } } } };
          expect(mockFeedbackMarkDeleteMany).toHaveBeenCalledWith(kept);
          expect(mockFeedbackSearchDeleteMany).toHaveBeenCalledWith(kept);
        }
      });

      it("an enrolled participant: runs are hidden, not erased, and the feedback stays", async () => {
        process.env.MATCHA_FEEDBACK = "participants";
        mockParticipantFindMany.mockResolvedValue([{ cwid: "obs1" }]);
        mockSubmissionUpdateMany.mockResolvedValue({ count: 3 });
        mockSubmissionDeleteMany.mockResolvedValue({ count: 0 });

        const resp = await DELETE(postRequest(observerCtx, { submissionId: "s1" }));

        expect(await resp.json()).toEqual({ ok: true, deleted: "s1", count: 3 });
        // Only people still in the study, and only the caller in an own-rows scope.
        expect(mockParticipantFindMany.mock.calls[0][0].where).toEqual({
          withdrawnAt: null,
          cwid: "obs1",
        });
        expect(mockSubmissionUpdateMany).toHaveBeenCalledWith({
          where: { descriptionHash: "h-abc", submittedBy: { in: ["obs1"] }, deletedAt: null },
          data: { deletedAt: expect.any(Date) },
        });
        // Every erase in the transaction excludes the participant, so it matches none of their rows.
        expect(mockSubmissionDeleteMany).toHaveBeenCalledWith({
          where: {
            descriptionHash: "h-abc",
            submittedBy: "obs1",
            NOT: { submittedBy: { in: ["obs1"] } },
          },
        });
        const notTheirs = {
          where: { descriptionHash: "h-abc", markedBy: "obs1", NOT: { markedBy: { in: ["obs1"] } } },
        };
        expect(mockFeedbackMarkDeleteMany).toHaveBeenCalledWith(notTheirs);
        expect(mockFeedbackSearchDeleteMany).toHaveBeenCalledWith(notTheirs);
      });

      it("a participant's hidden run no longer keeps the paste's briefs alive", async () => {
        process.env.MATCHA_FEEDBACK = "on";
        mockParticipantFindMany.mockResolvedValue([{ cwid: "obs1" }]);
        mockSubmissionUpdateMany.mockResolvedValue({ count: 1 });
        mockSubmissionDeleteMany.mockResolvedValue({ count: 0 });
        mockSubmissionCount.mockResolvedValue(0);
        await DELETE(postRequest(observerCtx, { submissionId: "s1" }));
        expect(mockSubmissionCount).toHaveBeenCalledWith({
          where: { descriptionHash: "h-abc", deletedAt: null },
        });
        expect(mockBriefDeleteMany).toHaveBeenCalledWith({ where: { descriptionHash: "h-abc" } });
      });

      it("a participant who withdrew is outside the study again: erased", async () => {
        process.env.MATCHA_FEEDBACK = "participants";
        mockParticipantFindMany.mockResolvedValue([]); // `withdrawnAt: null` matched nobody
        await DELETE(postRequest(observerCtx, { submissionId: "s1" }));
        expect(mockSubmissionUpdateMany).not.toHaveBeenCalled();
        expect(mockSubmissionDeleteMany).toHaveBeenCalledWith({
          where: { descriptionHash: "h-abc", submittedBy: "obs1" },
        });
      });

      it("an unscoped delete hides every participant's runs and erases everyone else's", async () => {
        process.env.MATCHA_FEEDBACK = "on";
        mockParticipantFindMany.mockResolvedValue([{ cwid: "par1" }, { cwid: "par2" }]);
        mockSubmissionUpdateMany.mockResolvedValue({ count: 1 });
        mockSubmissionDeleteMany.mockResolvedValue({ count: 4 });

        const resp = await DELETE(postRequest(developerCtx, { submissionId: "s1" }));

        expect(await resp.json()).toMatchObject({ count: 5 });
        expect(mockParticipantFindMany.mock.calls[0][0].where).toEqual({ withdrawnAt: null });
        const kept = { in: ["par1", "par2"] };
        expect(mockSubmissionUpdateMany.mock.calls[0][0].where).toEqual({
          descriptionHash: "h-abc",
          submittedBy: kept,
          deletedAt: null,
        });
        expect(mockSubmissionDeleteMany).toHaveBeenCalledWith({
          where: { descriptionHash: "h-abc", NOT: { submittedBy: kept } },
        });
        expect(mockFeedbackMarkDeleteMany).toHaveBeenCalledWith({
          where: { descriptionHash: "h-abc", NOT: { markedBy: kept } },
        });
      });

      it("a hidden search cannot be deleted again, renamed or re-purposed: the lookup skips it", async () => {
        mockSubmissionFindUnique.mockResolvedValue(null);
        expect((await DELETE(postRequest(observerCtx, { submissionId: "s1" }))).status).toBe(404);
        expect((await PATCH(postRequest(observerCtx, { submissionId: "s1", title: "x" }))).status).toBe(404);
        expect((await PATCH(postRequest(observerCtx, { submissionId: "s1", requester: "x" }))).status).toBe(404);
        expect((await PATCH(postRequest(observerCtx, { submissionId: "s1", purpose: "industry" }))).status).toBe(404);
        for (const call of mockSubmissionFindUnique.mock.calls) {
          expect(call[0].where).toMatchObject({ id: "s1", deletedAt: null });
        }
        expect(mockSubmissionFindUnique).toHaveBeenCalledTimes(4);
      });

      it("POST never serves, or inherits a name from, a hidden run", async () => {
        await POST(postRequest(developerCtx, { description: "x" }));
        expect(mockSubmissionFindFirst).toHaveBeenCalledTimes(3); // stored answer, Rename, requester
        for (const call of mockSubmissionFindFirst.mock.calls) {
          expect(call[0].where).toMatchObject({ deletedAt: null });
        }
      });
    });

    it("DELETE 403s for a non-developer, with a denial log", async () => {
      const ctx = {
        ...developerCtx,
        session: { cwid: "usr1", isSuperuser: false, isDeveloper: false },
      };
      const resp = await DELETE(postRequest(ctx, { submissionId: "s1" }));
      expect(resp.status).toBe(403);
      expect(mockLogEditDenial).toHaveBeenCalled();
      expect(mockSubmissionDeleteMany).not.toHaveBeenCalled();
      // Authorisation precedes the lookup — a denied caller learns nothing, not even whether
      // the row exists.
      expect(mockSubmissionFindUnique).not.toHaveBeenCalled();
    });

    it("DELETE 400s on a missing submissionId", async () => {
      const resp = await DELETE(postRequest(developerCtx, {}));
      expect(resp.status).toBe(400);
      expect(mockSubmissionDeleteMany).not.toHaveBeenCalled();
    });

    it("GET lists ONE ROW PER PASTE — four runs of the same paste are not four searches", async () => {
      // Reported from staging as "the search history is a duplicate": one paste, run four times,
      // rendered as four identical rows. They are not a bug in the TABLE — `descriptionHash` is
      // deliberately non-unique so a re-run after a nightly reindex stays its own record (the
      // real rows read 438 candidates on 7/13 and 430 on 7/14; that delta is why runs are kept).
      //
      // But the LIST answers three per-PASTE questions — has a colleague run this sponsor, can I
      // re-run it, can I erase it — and answering them four times reads as breakage. The rows
      // stay in the DB for measurement; the console shows the newest run of each paste.
      mockGetEffectiveEditSession.mockResolvedValue({
        cwid: "dev1",
        isSuperuser: false,
        isDeveloper: true,
      });
      mockSubmissionFindMany.mockResolvedValue([
        { id: "r4", descriptionHash: "h-adc", candidateCount: 430, description: "ADC", submittedBy: "dev1" },
        { id: "r3", descriptionHash: "h-adc", candidateCount: 430, description: "ADC", submittedBy: "dev1" },
        { id: "r2", descriptionHash: "h-adc", candidateCount: 438, description: "ADC", submittedBy: "dev1" },
        { id: "r1", descriptionHash: "h-other", candidateCount: 12, description: "other", submittedBy: "dev1" },
      ]);

      const body = await (await GET()).json();

      // Two PASTES, not four runs — and the ADC row is the NEWEST run (r4/430), because that is
      // the one whose id the Delete button carries and whose count is current.
      expect(body.submissions.map((x: { id: string }) => x.id)).toEqual(["r4", "r1"]);
      expect(body.submissions[0].candidateCount).toBe(430);
      // The join key is internal — it must not reach the client, or something will depend on it.
      expect(body.submissions[0]).not.toHaveProperty("descriptionHash");
      // The scan window must exceed the page size, or a heavily re-run paste starves the list.
      expect(mockSubmissionFindMany.mock.calls[0][0].take).toBe(500);
    });

    it("GET ships each paste's run count and whether the viewer ran it — never the hash", async () => {
      // The Recent searches drawer groups runs per paste ("3 runs") and filters Everyone/Mine.
      // Both are derived server-side from the hash so the hash itself stays off the wire.
      mockGetEffectiveEditSession.mockResolvedValue({
        cwid: "su1",
        isSuperuser: true,
        isDeveloper: false,
      });
      mockSubmissionFindMany.mockResolvedValue([
        { id: "r5", descriptionHash: "h-a", candidateCount: 9, description: "A", submittedBy: "chair9" },
        { id: "r4", descriptionHash: "h-a", candidateCount: 9, description: "A", submittedBy: "su1" },
        { id: "r3", descriptionHash: "h-a", candidateCount: 8, description: "A", submittedBy: "chair9" },
        { id: "r2", descriptionHash: "h-b", candidateCount: 4, description: "B", submittedBy: "chair9" },
        { id: "r1", descriptionHash: "h-c", candidateCount: 2, description: "C", submittedBy: "su1" },
      ]);

      const body = await (await GET()).json();

      expect(
        body.submissions.map((x: { id: string; runCount: number; mine: boolean }) => [
          x.id,
          x.runCount,
          x.mine,
        ]),
      ).toEqual([
        ["r5", 3, true], // newest run is a colleague's, but the viewer ran it too
        ["r2", 1, false],
        ["r1", 1, true],
      ]);
      for (const s of body.submissions) expect(s).not.toHaveProperty("descriptionHash");
    });
  });

  /**
   * §9/§10 — WHO CAN READ THE PASTES, and whose name is on them.
   *
   * The db is mocked, so a mocked `findMany` returns its fixture no matter what `where` it is
   * handed — asserting on the RESPONSE could never catch a dropped filter. These tests assert on
   * the ARGUMENT the route passes, which is the only thing that is actually the route's decision.
   * Each one has been mutation-tested: revert the `where` line and it goes red.
   */
  describe("history scope (§9) and the submitter's name (§10)", () => {
    function historyRows() {
      return [
        { id: "r1", descriptionHash: "h1", candidateCount: 5, description: "mine", submittedBy: "dev1" },
        { id: "r2", descriptionHash: "h2", candidateCount: 7, description: "theirs", submittedBy: "chair9" },
      ];
    }

    it("a DEVELOPER sees every officer's rows (widened 2026-10-27, owner decision)", async () => {
      mockGetEffectiveEditSession.mockResolvedValue({
        cwid: "dev1",
        isSuperuser: false,
        isDeveloper: true,
      });
      mockSubmissionFindMany.mockResolvedValue(historyRows());

      const body = await (await GET()).json();

      expect(mockSubmissionFindMany.mock.calls[0][0].where).toEqual({ deletedAt: null });
      expect(body.scope).toBe("all");
    });

    it("an OBSERVER reaches GET and sees ONLY THEIR OWN rows", async () => {
      mockGetEffectiveEditSession.mockResolvedValue({
        cwid: "obs1",
        isSuperuser: false,
        isCommsSteward: true, // the observer's synthetic read grant — must not widen the scope
        isObserver: true,
      });
      mockSubmissionFindMany.mockResolvedValue(historyRows());

      expect((await GET()).status).toBe(200);
      expect(mockSubmissionFindMany.mock.calls[0][0].where).toEqual({ submittedBy: "obs1", deletedAt: null });
    });

    it("a SUPERUSER sees every officer's rows — an unfiltered read", async () => {
      mockGetEffectiveEditSession.mockResolvedValue({
        cwid: "su1",
        isSuperuser: true,
        isDeveloper: false,
      });
      mockSubmissionFindMany.mockResolvedValue(historyRows());

      const body = await (await GET()).json();

      expect(mockSubmissionFindMany.mock.calls[0][0].where).toEqual({ deletedAt: null });
      expect(body.scope).toBe("all");
      expect(body.submissions).toHaveLength(2);
    });

    it("FAILS CLOSED: a session with NO isSuperuser field degrades to own-rows-only", async () => {
      // `EditSession.isSuperuser` is required by the type, but the synthetic session shapes this
      // codebase builds elsewhere have already proved a field can go missing at runtime
      // (`isDeveloper` is literally optional on the same interface). The ternary's TRUE leg is the
      // privileged one precisely so that absent ⇒ falsy ⇒ own rows. Invert it — write
      // `!session.isSuperuser ? { submittedBy } : undefined` and then drop the flag — and an
      // undefined flag silently unlocks everyone's pastes.
      mockGetEffectiveEditSession.mockResolvedValue({ cwid: "who1", isObserver: true });
      mockSubmissionFindMany.mockResolvedValue(historyRows());

      const body = await (await GET()).json();

      expect(mockSubmissionFindMany.mock.calls[0][0].where).toEqual({ submittedBy: "who1", deletedAt: null });
      expect(body.scope).toBe("own");
    });

    it("resolves the submitter's NAME at read time, and never ships the raw cwid", async () => {
      mockGetEffectiveEditSession.mockResolvedValue({
        cwid: "su1",
        isSuperuser: true,
        isDeveloper: false,
      });
      mockSubmissionFindMany.mockResolvedValue(historyRows());
      mockScholarFindMany.mockResolvedValue([
        { cwid: "dev1", preferredName: "Dana Ellis" },
        { cwid: "chair9", preferredName: "Chris Hale" },
      ]);

      const body = await (await GET()).json();

      expect(body.submissions.map((s: { submittedByName: string }) => s.submittedByName)).toEqual([
        "Dana Ellis",
        "Chris Hale",
      ]);
      // Read-time, not denormalised: the lookup is keyed on the cwid the ROW stores, so a
      // preferred-name change is picked up by the next read with no backfill.
      expect(mockScholarFindMany.mock.calls[0][0].where).toEqual({ cwid: { in: ["dev1", "chair9"] } });
      // The stored identity stays server-side; nothing renders a cwid at a chair.
      expect(body.submissions[0]).not.toHaveProperty("submittedBy");
    });

    it("FALLS BACK TO THE CWID when the submitter has no Scholar row — not '' and not 'Unknown'", async () => {
      // Superusers and developers reach `/edit` without being affiliated scholars, so a miss is
      // the NORMAL case, not an error. Both an empty cell and the word "Unknown" read as data
      // loss for an actor we can name perfectly well.
      mockGetEffectiveEditSession.mockResolvedValue({
        cwid: "su1",
        isSuperuser: true,
        isDeveloper: false,
      });
      mockSubmissionFindMany.mockResolvedValue(historyRows());
      mockScholarFindMany.mockResolvedValue([{ cwid: "dev1", preferredName: "Dana Ellis" }]); // chair9 absent

      const body = await (await GET()).json();

      const names = body.submissions.map((s: { submittedByName: string }) => s.submittedByName);
      expect(names).toEqual(["Dana Ellis", "chair9"]);
      expect(names).not.toContain("");
      expect(names).not.toContain("Unknown");
    });

    it("treats a BLANK preferredName as a miss — a NOT NULL column can still hold ''", async () => {
      // `preferred_name` is `String @db.VarChar(255)` — NOT NULL — so `?? cwid` alone would let a
      // blank row through as a name and render the empty cell this fallback exists to prevent.
      mockGetEffectiveEditSession.mockResolvedValue({
        cwid: "su1",
        isSuperuser: true,
        isDeveloper: false,
      });
      mockSubmissionFindMany.mockResolvedValue([historyRows()[1]]);
      mockScholarFindMany.mockResolvedValue([{ cwid: "chair9", preferredName: "   " }]);

      const body = await (await GET()).json();

      expect(body.submissions[0].submittedByName).toBe("chair9");
    });

    it("scopes BEFORE the cap, so `Recent (N)` counts only what the viewer can see", async () => {
      // `take` is applied to the SCOPED set, not to a global list that is then filtered — the
      // difference between a cap over your own rows and a cap over everyone's that leaves you
      // three. And N is `submissions.length`, so it can never count rows this viewer cannot open
      // (`reference_funding_tagged_count_counts_the_or` is that bug, already shipped once).
      mockGetEffectiveEditSession.mockResolvedValue({
        cwid: "dev1",
        isSuperuser: false,
        isObserver: true,
      });
      mockSubmissionFindMany.mockResolvedValue(historyRows());

      const body = await (await GET()).json();
      const args = mockSubmissionFindMany.mock.calls[0][0];

      // ONE query carries BOTH — the scope is delegated to SQL where the cap applies to the
      // scoped set, rather than the cap running over a global list that JS then filters (which
      // would leave a heavy user three rows and call it their history).
      expect(args.where).toEqual({ submittedBy: "dev1", deletedAt: null });
      expect(args.take).toBe(500);
      // And the route does NOT re-filter in JS: every row the scoped query returns is shipped,
      // so `submissions.length` — the N the drawer renders — is exactly the query's answer for
      // this viewer. A JS post-filter here would mean N counted rows the SQL had already refused.
      expect(body.submissions).toHaveLength(2);
      expect(body.scope).toBe("own");
    });
  });
});
