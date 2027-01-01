/**
 * #4151 — byte-level pin on people search: every OpenSearch request and DB lookup it
 * sends, and the result it returns, for a fixed probe set under each flag state.
 *
 * Strings, not objects: a vitest object snapshot sorts keys, and the relevance contract
 * (docs/search-relevance-contract.md, R3) asks for byte-identical bodies. Bodies are
 * serialized at dispatch, so a later mutation cannot rewrite what was recorded.
 *
 * Full text for the prod flag state; sha256 for code defaults and each flag on its own. An intended ranking change updates this with `vitest -u`; a refactor must not.
 */
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  sent: [] as string[],
  lexicalTotal: 500,
  lookupsEmpty: false,
  toolsFail: false,
  /** Hits with nothing to show but their concept tag. */
  tagOnlyHits: false,
}));

const CWIDS = ["aaa1001", "bbb1002", "ccc1003", "ddd1004"];
const ROOT = "D000001";
const CHILD = "D000002";

const source = (i: number) => ({
  cwid: CWIDS[i],
  slug: `person-${i}`,
  preferredName: `Person ${i}`,
  primaryTitle: "Professor",
  primaryDepartment: "Medicine",
  deptName: i === 1 ? null : "Medicine",
  divisionName: i === 0 ? "Cardiology" : null,
  ...(i === 2 ? { primaryOrgCode: "MSK" } : {}),
  personType: "full_time_faculty",
  publicationCount: [40, 12, 3, 0][i],
  grantCount: i,
  hasActiveGrants: i % 2 === 1,
  hasHeadshot: [true, false, null, undefined][i],
  mostRecentPubDate: i === 3 ? null : `202${i}-05-01`,
  ...(i === 3 ? {} : { lastNameSort: `person${i}` }),
  publicationMeshUi: [[ROOT, CHILD], [CHILD], ["D999999"], undefined][i],
  publicationMeshUiBelowThreshold: i === 1 ? [ROOT] : undefined,
  areasOfInterest: ["heart_failure gene_therapy", "gene_therapy", "unknown_area", ""][i],
  topMeshTerms: [[{ ui: ROOT, label: "Concept" }], ["Old label"], [], undefined][i],
  meshSubtreeCounts: [{ [ROOT]: 9, D000003: 4 }, { [ROOT]: 30 }, {}, undefined][i],
  methodFamilyCounts: i === 0 ? { "Gene Editing": 7 } : undefined,
  trialMesh: i === 0 ? [{ ui: [ROOT] }, { ui: ["D999999"] }] : undefined,
  clinicalSpecialties: i < 2 ? ["Cardiology"] : undefined,
  clinicalBoardSet: i === 0 ? ["Cardiology"] : undefined,
  clinicalExpertise: i === 2 ? ["Heart Failure", "Cardiology"] : undefined,
  clinicalAnchors:
    i < 2 ? [{ specialty: "Cardiology", boardCertified: i === 0, tree: ["C14"] }] : undefined,
  clinicalOnTopicCounts: i === 0 ? { Cardiology: 11 } : undefined,
  meshTaggedPubCount: i === 0 ? 33 : undefined,
});

const buckets = (...keys: string[]) => ({
  keys: { buckets: keys.map((key, i) => ({ key, doc_count: 10 - i })) },
});

function peopleResponse(body: { size: number; aggs?: object }, raw: string) {
  const escalated = raw.includes('"_name":"lexicalAdmit"');
  const total = { value: state.lexicalTotal + (escalated ? 5 : 0) };
  if (body.size === 0) return { hits: { total, hits: [] } };
  return {
    hits: {
      total,
      hits: CWIDS.map((_, i) => ({
        _score: 9 - i,
        _source: state.tagOnlyHits
          ? {
              ...source(i),
              areasOfInterest: "",
              topMeshTerms: [],
              clinicalSpecialties: [],
              clinicalExpertise: [],
              clinicalAnchors: [],
              publicationMeshUi: [ROOT, CHILD],
            }
          : source(i),
        ...(escalated
          ? { matched_queries: [["lexicalAdmit", "meshAdmit"], ["meshAdmit"], [], undefined][i] }
          : {}),
        ...(state.tagOnlyHits
          ? {}
          : i === 0
            ? { highlight: { preferredName: ["<mark>Person</mark> 0"] } }
            : i === 1
              ? { highlight: { overview: ["Studies <mark>heart</mark> failure."] } }
              : {}),
      })),
    },
    ...(body.aggs
      ? {
          aggregations: Object.fromEntries(
            Object.keys(body.aggs).map((name, i) => [
              name,
              name === "deptDivs"
                ? buckets("N100", "centerProgram:x", "N200")
                : name === "researchTypes"
                  ? {
                      keys: {
                        buckets: [
                          {
                            key: "lab",
                            doc_count: 6,
                            physician: { doc_count: 2 },
                            other: { doc_count: 4 },
                          },
                          { key: "clinical", doc_count: 3 },
                        ],
                      },
                    }
                  : ["personTypes", "professorialRanks", "institutions"].includes(name)
                    ? buckets("a", "b")
                    : { doc_count: i + 1 },
            ]),
          ),
        }
      : {}),
  };
}

const topHits = (pmid: string) => ({
  hits: { hits: [{ _source: { pmid, title: `Title ${pmid}`, year: 2024 } }] },
});

vi.mock("@/lib/search", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/search")>()),
  searchClient: () => ({
    async search(req: { index: string; body: { size: number; aggs?: Record<string, unknown> } }) {
      const raw = JSON.stringify(req.body);
      state.sent.push(`${req.index} ${raw}`);
      if (req.index === "scholars-people") return { body: peopleResponse(req.body, raw) };
      if (req.body.aggs?.cwids) {
        const key = req.index === "scholars-funding" ? CWIDS[3] : CWIDS[0];
        const found = state.lookupsEmpty ? [] : [{ key }];
        return { body: { aggregations: { cwids: { buckets: found, sum_other_doc_count: 0 } } } };
      }
      return {
        body: {
          aggregations: {
            byAuthor: {
              buckets: CWIDS.slice(0, 3).map((key, i) => ({
                key,
                ...(raw.includes('"tagged"')
                  ? {
                      tagged: { doc_count: 5 - i, maxYear: { value: 2025 }, top: topHits(`1${i}`) },
                    }
                  : {}),
                mention: {
                  doc_count: state.tagOnlyHits ? 0 : i,
                  maxYear: { value: i ? 2023 : null },
                  top: topHits(`2${i}`),
                },
              })),
            },
          },
        },
      };
    },
  }),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    publicationTopic: {
      groupBy: async (args: { by: string[]; where: { parentTopicId: unknown } }) => {
        state.sent.push(`publicationTopic.groupBy ${JSON.stringify(args)}`);
        if (args.where.parentTopicId === "nobody") return [];
        return args.by.length === 2
          ? [
              { cwid: CWIDS[0], parentTopicId: "gene_therapy", _count: { pmid: 6 } },
              { cwid: CWIDS[1], parentTopicId: "gene_therapy", _count: { pmid: 99 } },
            ]
          : [{ cwid: CWIDS[0] }, { cwid: CWIDS[1] }];
      },
    },
    topic: {
      findMany: async () => [
        { id: "heart_failure", label: "Heart Failure" },
        { id: "gene_therapy", label: "Gene Therapy" },
      ],
    },
    scholarFamily: {
      findMany: async (args: unknown) => {
        state.sent.push(`scholarFamily.findMany ${JSON.stringify(args)}`);
        return ["CRISPR-Cas9", "duplicate row, first wins"].map((tool) => ({
          cwid: CWIDS[0],
          supercategory: "molecular",
          familyLabel: "Gene Editing",
          exemplarTools: [tool, "TALEN"],
          pmids: ["1", "2", "3"],
        }));
      },
    },
  },
}));
vi.mock("@/lib/api/methods-overlay", () => ({
  loadFamilyOverlayGate: async () => ({}),
  isFamilyPubliclyVisible: () => true,
}));
vi.mock("@/lib/api/matcha-tools", () => ({
  loadMatchaTools: async (cwids: string[], terms: string[]) => {
    if (state.toolsFail) throw new Error("tools lookup down");
    state.sent.push(`loadMatchaTools ${JSON.stringify([cwids, terms])}`);
    return new Map(
      cwids.slice(-2).map((c) => [c, { methodTools: [{ name: "Two-photon", papers: 2 }] }]),
    );
  },
}));
vi.mock("@/lib/api/search-funding", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/search-funding")>()),
  // The argument is part of the contract, so it is recorded like a request.
  investigatorGrantMatchCounts: async (args: unknown) => {
    state.sent.push(`investigatorGrantMatchCounts ${JSON.stringify(args)}`);
    return new Map([
      [CWIDS[0], { count: 2, taggedCount: 1, indexedCount: 4 }],
      [CWIDS[1], { count: 0, taggedCount: 0, indexedCount: 1 }],
    ]);
  },
}));
vi.mock("@/lib/api/search-taxonomy", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/search-taxonomy")>()),
  descriptorLabelsForUis: async (uis: string[]) => new Map(uis.map((ui) => [ui, `Label ${ui}`])),
}));

import { searchPeople, type SearchPeopleOpts } from "@/lib/api/search";

const concept: Partial<SearchPeopleOpts> = {
  shape: "topic",
  meshDescendantUis: [ROOT, CHILD],
  meshDescriptorUi: ROOT,
  meshDescriptorName: "Concept",
  meshMatchTier: "anchored-entry",
  meshMatchedFormLength: 9,
  clinicalMeshTreeClosure: ["C14", "C14.280"],
  matchExplain: true,
};
const allFilters: SearchPeopleOpts["filters"] = {
  deptDiv: ["N100"],
  personType: ["full_time_faculty"],
  activity: ["has_grants", "recent_pub"],
  pi: "multi",
  piMin: 99,
  isClinical: true,
  professorialRank: ["Professor"],
  earlyStageInvestigator: true,
  institution: ["MSK"],
  researchType: ["lab:physician", "clinical"],
};
const matchAware: SearchPeopleOpts["matchAwareContext"] = {
  methodFamily: { supercategory: "molecular", familyLabel: "Gene Editing" },
  topics: [{ slug: "gene_therapy", label: "Gene Therapy" }],
};

type Probe = SearchPeopleOpts & Partial<Omit<typeof state, "sent">>;
const probes: Record<string, Probe> = {
  browse: { q: " ", shape: "empty", letter: "K", sort: "lastname" },
  "browse, every filter": { q: "", filters: allFilters, sort: "recentPub", page: 2 },
  "sparse filter, PI any": {
    q: "cardiology",
    shape: "topic",
    filters: { includeIncomplete: false, pi: "any", activity: ["has_grants"] },
  },
  "topic page": {
    q: "heart",
    shape: "unclassified",
    topic: "gene_therapy",
    filters: { pi: "active" },
  },
  "topic page, nobody": { q: "heart", shape: "topic", topic: "nobody" },
  cwid: { q: "AAA1001", shape: "cwid" },
  name: { q: "Jane Doe", shape: "name", matchExplain: true },
  department: { q: "Medicine", shape: "department" },
  "department, leadership": { q: "Medicine", shape: "department", deptLeadershipBoost: true },
  hybrid: {
    q: "doe cardiology research",
    shape: "hybrid",
    contentQuery: "doe cardiology",
    genericDemote: true,
    areaConcentration: [
      { cwid: CWIDS[0], total: 10 },
      { cwid: CWIDS[1], total: 3 },
      { cwid: CWIDS[2], total: 1 },
    ],
  },
  "hybrid, not demoted": { q: "doe cardiology", shape: "hybrid", matchExplain: true },
  legacy: {
    q: "electronic health records",
    shape: "topic",
    relevanceMode: "legacy",
    matchExplain: true,
  },
  "free text": {
    q: "heart failure",
    shape: "topic",
    matchExplain: true,
    representativePub: true,
    matchAwareContext: matchAware,
  },
  "free text, demoted": {
    q: "heart failure research",
    shape: "topic",
    contentQuery: "heart failure",
    genericDemote: true,
    matchExplain: true,
  },
  concept: {
    ...concept,
    q: "cardiology",
    representativePub: true,
    includeAttributionTelemetry: true,
    includeMostRecentPub: true,
    includeLastName: true,
    matchAwareContext: matchAware,
    conceptDepth: { alpha: 1 },
  },
  "concept, counts from doc": {
    ...concept,
    q: "cardiology",
    reasonFromDoc: true,
    meshSecondary: { descriptorUi: "D000003", name: "Second" },
    meshProvenanceUis: [ROOT],
  },
  "concept, sparse": { ...concept, q: "tylenol", lexicalTotal: 3 },
  "concept, sparse, counts from doc": {
    ...concept,
    q: "tylenol",
    reasonFromDoc: true,
    lexicalTotal: 3,
  },
  "concept, sparse, tag is the only evidence": {
    ...concept,
    q: "tylenol",
    lexicalTotal: 3,
    tagOnlyHits: true,
  },
  "concept, sparse, ambiguous": { ...concept, q: "tylenol", meshAmbiguous: true, lexicalTotal: 3 },
  "concept scope": {
    ...concept,
    q: "cardiology",
    scope: "concept",
    filters: { deptDiv: ["N200"] },
  },
  "exact scope": { q: "gun violence", shape: "topic", scope: "exact", matchExplain: true },
  "exact scope, nothing literal": {
    q: "gun violence",
    shape: "topic",
    scope: "exact",
    filters: { activity: ["recent_pub"] },
    lookupsEmpty: true,
    toolsFail: true,
  },
  // Not reachable from /search today (exact scope sends no descendants), but both steps
  // rewrite the same clause, so their order is pinned.
  "exact scope, sparse concept": { ...concept, q: "gun violence", scope: "exact", lexicalTotal: 3 },
  "count only": { q: "heart failure", shape: "topic", countOnly: true },
  "count only, sparse concept": { ...concept, q: "tylenol", countOnly: true, lexicalTotal: 3 },
  "fast first paint": { ...concept, q: "cardiology", reasonFromDoc: true, skipReasonAgg: true },
  "matcha spine": {
    ...concept,
    q: "cardiology",
    pageSize: 100,
    rescoreQuery: " gene editing ",
    rescoreWeight: 0.5,
    rescoreWindow: 50,
    skipFacetAggs: true,
    facultyProminence: false,
    grantProminence: false,
    pubcountProminence: false,
    pubCountDampen: "off",
  },
  "rescore on legacy body": { q: "cardiology", rescoreQuery: "gene" },
  "typo fallback": { q: "cardiolgy", shape: "topic", typoFallback: "on", lexicalTotal: 0 },
  "typo fallback, names": { q: "jnae doe", shape: "name", typoFallback: "names", lexicalTotal: 0 },
};

/** What cdk/lib/app-stack.ts sets in prod, for the flags this path reads. */
const PROD_FLAGS = {
  SEARCH_PEOPLE_METHOD_FAMILY: "on",
  SEARCH_PEOPLE_METHOD_FAMILY_TIER: "on",
  SEARCH_PEOPLE_METHOD_CONTEXT: "on",
  SEARCH_PEOPLE_METHOD_TOOLS: "phrase-20",
  SEARCH_PEOPLE_CLINICAL_BOARD_OVER_TAGGED: "6",
  SEARCH_PEOPLE_CLINICAL_SPECIALTY_OVER_TAGGED: "4",
  SEARCH_PEOPLE_CLINICAL_FN: "on",
  SEARCH_PEOPLE_CLINICAL_MESH_ANCHOR: "on",
  SEARCH_PEOPLE_CLINICAL_RANK_FACETS: "on",
  SEARCH_PEOPLE_ESI_FACET: "on",
  SEARCH_PEOPLE_INSTITUTION_FACET: "on",
  SEARCH_PEOPLE_RESEARCH_TYPE_FACET: "on",
  SEARCH_PEOPLE_RESEARCH_TYPE_NESTED: "on",
  SEARCH_PEOPLE_TRIAL_EVIDENCE: "on",
  SEARCH_PEOPLE_TRIAL_MESH_WEIGHT: "1.2",
  SEARCH_PEOPLE_AREA_BOOST_GRADED: "on",
  SEARCH_AREA_BOOST_W_HI: "20",
  SEARCH_PEOPLE_PHRASE_BOOST: "on",
  SEARCH_PEOPLE_PUBCOUNT_DAMPEN: "capped",
  SEARCH_PEOPLE_CONCEPT_HINT: "on",
  SEARCH_FUNDING_MESH_GATE: "fundedPubMeshUi",
  SEARCH_PEOPLE_CONCEPT_PRECOUNT: "off",
  SEARCH_PEOPLE_CONCEPT_GRANT_AXIS: "on",
};
const flagStates: Record<string, Record<string, string>> = {
  "none (code defaults)": {},
  SEARCH_PEOPLE_METHOD_TOOLS_LADDER: { SEARCH_PEOPLE_METHOD_TOOLS: "2" },
  SEARCH_PEOPLE_CONCEPT_PRECOUNT: { SEARCH_PEOPLE_CONCEPT_PRECOUNT: "on" },
  SEARCH_FUNDING_CONCEPT_GRANTS: { SEARCH_FUNDING_CONCEPT_GRANTS: "on" },
  CLINICAL_WITH_MESH: {
    SEARCH_PEOPLE_CLINICAL_FN: "on",
    SEARCH_PEOPLE_CLINICAL_MESH_ANCHOR: "on",
  },
  RESEARCH_TYPE_NESTED: {
    SEARCH_PEOPLE_RESEARCH_TYPE_FACET: "on",
    SEARCH_PEOPLE_RESEARCH_TYPE_NESTED: "on",
  },
  ...Object.fromEntries(
    Object.entries(PROD_FLAGS)
      .filter(([, v]) => v !== "off")
      .map(([k, v]) => [k, { [k]: v }]),
  ),
};

async function run({
  lexicalTotal = 500,
  lookupsEmpty = false,
  toolsFail = false,
  tagOnlyHits = false,
  ...opts
}: Probe) {
  Object.assign(state, { sent: [], lexicalTotal, lookupsEmpty, toolsFail, tagOnlyHits });
  // Cloned so a mutated input could not leak between runs.
  const result = JSON.stringify(await searchPeople(structuredClone(opts)));
  return { requests: state.sent, result };
}
const stub = (env: Record<string, string>) => {
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
};
const sha = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);

beforeEach(() => {
  for (const k of Object.keys(process.env)) if (k.startsWith("SEARCH_")) vi.stubEnv(k, undefined);
  // "Published in the last 2 years" is relative to now.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-06-15T12:00:00.000Z") });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("people search — pinned requests and results (#4151)", () => {
  for (const [name, probe] of Object.entries(probes)) {
    it(`prod flags: ${name}`, async () => {
      stub(PROD_FLAGS);
      expect(await run(probe)).toMatchSnapshot();
    });
  }

  for (const [flag, env] of Object.entries(flagStates)) {
    it(`flag on its own: ${flag}`, async () => {
      stub(env);
      const out: Record<string, string> = {};
      for (const [name, probe] of Object.entries(probes)) {
        const { requests, result } = await run(probe);
        out[name] = `requests ${sha(requests.join("\n"))} result ${sha(result)}`;
      }
      expect(out).toMatchSnapshot();
    });
  }
});
