/**
 * Sponsor-match Bedrock concept extractor (`sponsor-match-extract.ts`):
 *  - happy path returns the model's concepts with hygiene applied — centrality >1
 *    clamped to 1, a non-finite (NaN/±Infinity) OR non-positive score floored to the
 *    incidental 0.3, terms trimmed, empty/whitespace terms dropped, case-insensitive
 *    dedupe (first wins), capped at 15;
 *  - the model id defaults to the pinned Sonnet profile and honours the
 *    `MATCHA_EXTRACT_MODEL` override (runtime rollback lever);
 *  - the Sonnet 5.5 request shape reaches the call (no temperature, effort low; temperature 0
 *    and no effort only on a Sonnet 4.x rollback; a structured schema; a bounded budget);
 *  - an empty/whitespace paste short-circuits WITHOUT calling the model;
 *  - a Bedrock error OR an unparseable (no-object) result returns [] — NEVER throws,
 *    so the spine can fall back to the dictionary extractor.
 * Mocks `ai` (generateObject), the Bedrock provider, and the credential chain — NEVER
 * invokes Bedrock or AWS. `modelAcceptsTemperature` (`@/lib/llm/models`) is
 * dependency-free, so it runs for real rather than needing a stub.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockGenerateObject, capturedModelIds, mockCachedReasonAgg } = vi.hoisted(() => ({
  mockGenerateObject: vi.fn(),
  capturedModelIds: [] as string[],
  // Capturing pass-through stub (same idiom as matcha.test.ts): the real cache BYPASSES under
  // VITEST anyway, so this both preserves pass-through (every existing test still runs the loader)
  // and records the (key, load, shouldCache) args so the memo key + empty-guard are assertable.
  // Signature takes only (key, load) — mock.calls still records the 3rd `shouldCache` arg for the guard assertion.
  mockCachedReasonAgg: vi.fn(async (_key: string, load: () => Promise<unknown>) => load()),
}));

vi.mock("ai", () => ({ generateObject: mockGenerateObject }));
vi.mock("@/lib/api/reason-agg-cache", () => ({ cachedReasonAgg: mockCachedReasonAgg }));
// The provider + credential chain are constructed but never exercised (generateObject
// is mocked) — dummy them so nothing reaches AWS at construction time. The model-id
// factory records its argument so the default/override lever is observable.
vi.mock("@ai-sdk/amazon-bedrock", () => ({
  createAmazonBedrock: () => (modelId: string) => {
    capturedModelIds.push(modelId);
    return {};
  },
}));
vi.mock("@aws-sdk/credential-providers", () => ({
  fromNodeProviderChain: () => () => ({}),
}));

import {
  EXTRACT_SYSTEM_PROMPT,
  extractMatchaConcepts,
  sanitizeConcepts,
  sanitizeRequester,
} from "@/lib/api/matcha-extract";

/** Shape a mocked generateObject success — it returns `{ object }`. */
/** `kind` is optional here on purpose: the LLM's zod schema requires it, but
 *  `sanitizeConcepts` also cleans the dictionary-fallback path, which supplies none — so
 *  the tests must be able to hand it a concept with an absent or garbage kind. */
function objectWith(
  concepts: { term: string; kind?: string; centrality: number; gloss?: unknown }[],
) {
  return { object: { concepts } };
}

beforeEach(() => {
  vi.clearAllMocks();
  capturedModelIds.length = 0;
  mockGenerateObject.mockResolvedValue(objectWith([]));
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("extractMatchaConcepts", () => {
  it("applies hygiene: clamp-high, non-finite/non-positive → 0.3 floor, trim, drop-empty, case-insensitive dedupe", async () => {
    mockGenerateObject.mockResolvedValue(
      objectWith([
        { term: "systemic sclerosis", kind: "concept", centrality: 1.0 },
        { term: "  Raynaud phenomenon ", kind: "concept", centrality: 0.5 }, // trimmed
        { term: "Systemic Sclerosis", kind: "concept", centrality: 0.9 }, // case-insensitive dup → dropped
        { term: "", kind: "concept", centrality: 0.4 }, // empty → dropped
        { term: "   ", kind: "concept", centrality: 0.4 }, // whitespace → dropped
        { term: "pulmonary fibrosis", kind: "concept", centrality: 1.4 }, // clamp high → 1
        { term: "vasculopathy", kind: "concept", centrality: -0.2 }, // non-positive → incidental floor 0.3
        { term: "background mention", kind: "concept", centrality: 0 }, // zero → incidental floor 0.3 (never 0 weight)
        { term: "infinite score", kind: "concept", centrality: Number.POSITIVE_INFINITY }, // non-finite → 0.3, NOT 1
        { term: "unscored concept", kind: "concept", centrality: Number.NaN }, // non-finite → 0.3
      ]),
    );

    const out = await extractMatchaConcepts("some sponsor prose");

    expect(out.concepts).toEqual([
      { term: "systemic sclerosis", kind: "concept", centrality: 1.0 },
      { term: "Raynaud phenomenon", kind: "concept", centrality: 0.5 },
      { term: "pulmonary fibrosis", kind: "concept", centrality: 1 },
      { term: "vasculopathy", kind: "concept", centrality: 0.3 },
      { term: "background mention", kind: "concept", centrality: 0.3 },
      { term: "infinite score", kind: "concept", centrality: 0.3 },
      { term: "unscored concept", kind: "concept", centrality: 0.3 },
    ]);
  });

  it("carries the LLM's kind through, and defaults an absent/garbage one to concept", async () => {
    // `kind` splits the rail's Concept and Method panels. The schema constrains the LLM to
    // the two values, but `sanitizeConcepts` also serves the dictionary fallback (which has
    // no LLM and supplies no kind) — so an absent kind must land on "concept", never
    // undefined, or the rail would drop the row from both panels.
    mockGenerateObject.mockResolvedValue(
      objectWith([
        { term: "CRISPR screening", kind: "method", centrality: 0.9 },
        { term: "systemic sclerosis", kind: "concept", centrality: 0.8 },
        { term: "no kind at all", centrality: 0.7 },
        { term: "garbage kind", kind: "wibble", centrality: 0.6 },
      ]),
    );

    const out = await extractMatchaConcepts("some sponsor prose");

    expect(out.concepts.map((c) => c.kind)).toEqual(["method", "concept", "concept", "concept"]);
  });

  it("carries a GLOSS through, cleaned — trims/collapses whitespace, drops a trailing period; omits absent/empty/over-long", async () => {
    mockGenerateObject.mockResolvedValue(
      objectWith([
        {
          term: "lysosomes",
          kind: "concept",
          centrality: 0.4,
          gloss: "  lysosomal processing of ADC\n linkers. ",
        },
        { term: "HER2-low breast cancer", kind: "concept", centrality: 1.0 }, // no gloss ⇒ key omitted
        { term: "systemic sclerosis", kind: "concept", centrality: 0.8, gloss: "   " }, // empty ⇒ omitted
        { term: "prose dump", kind: "concept", centrality: 0.3, gloss: "x".repeat(200) }, // over-long ⇒ omitted
      ]),
    );

    const out = await extractMatchaConcepts("some sponsor prose");

    // Absent stays absent (no `gloss` key), so a concept that stood alone never invents context.
    expect(out.concepts).toEqual([
      {
        term: "lysosomes",
        kind: "concept",
        centrality: 0.4,
        gloss: "lysosomal processing of ADC linkers",
      },
      { term: "HER2-low breast cancer", kind: "concept", centrality: 1.0 },
      { term: "systemic sclerosis", kind: "concept", centrality: 0.8 },
      { term: "prose dump", kind: "concept", centrality: 0.3 },
    ]);
  });

  it("caps the returned concepts at 15", async () => {
    mockGenerateObject.mockResolvedValue(
      objectWith(Array.from({ length: 18 }, (_, i) => ({ term: `concept-${i}`, centrality: 0.5 }))),
    );

    const out = await extractMatchaConcepts("a long call touching many topics");

    expect(out.concepts).toHaveLength(15);
    expect(out.concepts[0].term).toBe("concept-0"); // order preserved (most-central-first from the model)
  });

  it("sends the Sonnet 5.5 request shape — no temperature, effort low, a schema, a bounded budget", async () => {
    mockGenerateObject.mockResolvedValue(objectWith([{ term: "cystic fibrosis", centrality: 1 }]));

    await extractMatchaConcepts("cystic fibrosis research");

    const args = mockGenerateObject.mock.calls[0][0];
    // Sonnet 5.5 400s on an explicit temperature (gate → false).
    expect(args.temperature).toBeUndefined();
    // Thinks by default: keep it short. Structured output stays on the provider's `auto`.
    expect(args.providerOptions).toEqual({
      bedrock: { reasoningConfig: { maxReasoningEffort: "low" } },
    });
    expect(args.schema).toBeDefined();
    expect(typeof args.maxOutputTokens).toBe("number");
    expect(args.system).toContain("CENTRALITY");
  });

  it("a MATCHA_EXTRACT_MODEL rollback to Sonnet 4.5 gets temperature 0 back and no effort", async () => {
    mockGenerateObject.mockResolvedValue(objectWith([{ term: "cystic fibrosis", centrality: 1 }]));
    const orig = process.env.MATCHA_EXTRACT_MODEL;
    process.env.MATCHA_EXTRACT_MODEL = "us.anthropic.claude-sonnet-4-5-20250929-v1:0";
    try {
      await extractMatchaConcepts("cystic fibrosis research");
    } finally {
      if (orig === undefined) delete process.env.MATCHA_EXTRACT_MODEL;
      else process.env.MATCHA_EXTRACT_MODEL = orig;
    }
    const args = mockGenerateObject.mock.calls[0][0];
    expect(args.temperature).toBe(0);
    expect(args.providerOptions).toBeUndefined(); // Sonnet 4.5 400s on output_config.effort
  });

  it("defaults to the pinned Sonnet profile and honours the MATCHA_EXTRACT_MODEL override", async () => {
    mockGenerateObject.mockResolvedValue(objectWith([{ term: "cystic fibrosis", centrality: 1 }]));

    await extractMatchaConcepts("some sponsor prose");
    expect(capturedModelIds.at(-1)).toBe("us.anthropic.claude-sonnet-5-5");

    const orig = process.env.MATCHA_EXTRACT_MODEL;
    process.env.MATCHA_EXTRACT_MODEL = "us.anthropic.claude-sonnet-4-6-v1:0";
    try {
      await extractMatchaConcepts("some sponsor prose");
      expect(capturedModelIds.at(-1)).toBe("us.anthropic.claude-sonnet-4-6-v1:0");
    } finally {
      if (orig === undefined) delete process.env.MATCHA_EXTRACT_MODEL;
      else process.env.MATCHA_EXTRACT_MODEL = orig;
    }
  });

  it("short-circuits an empty/whitespace paste WITHOUT calling the model", async () => {
    expect(await extractMatchaConcepts("")).toEqual({ concepts: [] });
    expect(await extractMatchaConcepts("   \n\t ")).toEqual({ concepts: [] });
    expect(mockGenerateObject).not.toHaveBeenCalled();
  });

  it("returns no concepts when Bedrock errors — never throws", async () => {
    mockGenerateObject.mockRejectedValue(new Error("bedrock 500"));
    await expect(extractMatchaConcepts("cancer immunotherapy")).resolves.toEqual({ concepts: [] });
  });

  it("returns no concepts when the model produces no valid object (unparseable output)", async () => {
    const err = new Error("no object generated");
    err.name = "AI_NoObjectGeneratedError";
    mockGenerateObject.mockRejectedValue(err);
    await expect(extractMatchaConcepts("cancer immunotherapy")).resolves.toEqual({ concepts: [] });
  });

  it("carries a titleSummary through, cleaned — trims, collapses whitespace, drops a trailing period", async () => {
    mockGenerateObject.mockResolvedValue({
      object: {
        concepts: [{ term: "cystic fibrosis", kind: "concept", centrality: 1 }],
        titleSummary: "  Gene editing\nfor cystic fibrosis.  ",
      },
    });

    const out = await extractMatchaConcepts("some sponsor prose");

    expect(out.titleSummary).toBe("Gene editing for cystic fibrosis");
  });

  it("capitalises the first letter of a lowercase titleSummary, and lowercases nothing", async () => {
    const titleOf = async (titleSummary: string) => {
      mockGenerateObject.mockResolvedValueOnce({
        object: { concepts: [{ term: "t", centrality: 1, kind: "topic" }], titleSummary },
      });
      return (await extractMatchaConcepts(`ask ${titleSummary}`)).titleSummary;
    };
    expect(await titleOf("gene editing for Cystic Fibrosis")).toBe(
      "Gene editing for Cystic Fibrosis",
    );
    // A first word with a capital already in it is a deliberate casing.
    expect(await titleOf("mRNA vaccines for RSV")).toBe("mRNA vaccines for RSV");
    expect(await titleOf("HER2-low breast cancer")).toBe("HER2-low breast cancer");
    expect(await titleOf("p53 signalling in glioma")).toBe("p53 signalling in glioma");
    expect(await titleOf("α-synuclein aggregation")).toBe("α-synuclein aggregation");
  });

  it("drops a titleSummary that is absent or runs to prose (never becomes a header)", async () => {
    mockGenerateObject.mockResolvedValue({
      object: {
        concepts: [{ term: "cystic fibrosis", kind: "concept", centrality: 1 }],
        titleSummary: "x".repeat(200), // over the length cap → rejected
      },
    });
    expect((await extractMatchaConcepts("prose")).titleSummary).toBeUndefined();

    mockGenerateObject.mockResolvedValue(objectWith([{ term: "cystic fibrosis", centrality: 1 }]));
    expect((await extractMatchaConcepts("prose")).titleSummary).toBeUndefined(); // omitted by model
  });

  it("carries a requester through, cleaned the same way as the title", async () => {
    mockGenerateObject.mockResolvedValue({
      object: {
        concepts: [{ term: "cystic fibrosis", kind: "concept", centrality: 1 }],
        titleSummary: "Gene editing for cystic fibrosis",
        requester: "  Quillfin\n Bio.  ",
      },
    });
    expect((await extractMatchaConcepts("signed, Quillfin Bio")).requester).toBe("Quillfin Bio");

    mockGenerateObject.mockResolvedValue({
      object: {
        concepts: [{ term: "cystic fibrosis", kind: "concept", centrality: 1 }],
        requester: null, // no cue in the paste
      },
    });
    expect((await extractMatchaConcepts("prose")).requester).toBeUndefined();
  });

  // Memoization seam — the Bedrock call is wrapped in cachedReasonAgg so the #1780 Phase-2
  // add-a-term re-runs don't re-extract the (unchanged) paste. The real cache bypasses under
  // VITEST, so — as with matcha.test.ts — we assert on the KEY + the empty-guard, not on hit counts.
  describe("asks once more when a long request comes back nearly empty", () => {
    const long = "gene and cell therapy ".repeat(20);
    const n = (k: number) =>
      objectWith(Array.from({ length: k }, (_, i) => ({ term: `concept ${i}`, centrality: 1 })));

    it.each([
      ["a stub, then a full answer", 1, 14, 14],
      ["only the 'x' placeholder, then a full answer", 0, 14, 14],
      ["a second answer that is shorter", 3, 1, 3],
    ])("%s keeps the longer one", async (_name, first, second, kept) => {
      mockGenerateObject
        .mockResolvedValueOnce(first === 0 ? objectWith([{ term: "x", centrality: 0 }]) : n(first))
        .mockResolvedValueOnce(n(second));
      expect((await extractMatchaConcepts(long)).concepts).toHaveLength(kept);
      expect(mockGenerateObject).toHaveBeenCalledTimes(2);
    });

    it("keeps the first answer when the second call fails", async () => {
      mockGenerateObject.mockResolvedValueOnce(n(2)).mockRejectedValueOnce(new Error("throttled"));
      expect((await extractMatchaConcepts(long)).concepts).toHaveLength(2);
    });

    it("asks once for a full answer, for a short request, and after an error", async () => {
      mockGenerateObject.mockResolvedValueOnce(n(4));
      await extractMatchaConcepts(long);
      mockGenerateObject.mockResolvedValueOnce(n(1));
      await extractMatchaConcepts("cystic fibrosis");
      mockGenerateObject.mockRejectedValueOnce(new Error("down"));
      expect((await extractMatchaConcepts(long)).concepts).toEqual([]);
      expect(mockGenerateObject).toHaveBeenCalledTimes(3);
    });
  });

  describe("extraction memo (cache key + fail-soft guard)", () => {
    it("keys on the model id + a hash of the TRIMMED paste (same paste ⇒ same key, whitespace-normalized)", async () => {
      mockGenerateObject.mockResolvedValue(objectWith([{ term: "als", centrality: 1 }]));
      await extractMatchaConcepts("cystic fibrosis gene therapy");
      await extractMatchaConcepts("  cystic fibrosis gene therapy  "); // trims to the same input
      const key0 = String(mockCachedReasonAgg.mock.calls[0][0]);
      const key1 = String(mockCachedReasonAgg.mock.calls[1][0]);
      // `matcha:extract:<modelId>:<sha256>`.
      expect(key0).toMatch(/^matcha:extract:us\.anthropic\.claude-sonnet-5-5:[0-9a-f]{64}$/);
      expect(key1).toBe(key0);
    });

    it("puts the resolved MATCHA_EXTRACT_MODEL override in the key (a repoint can't serve stale extractions)", async () => {
      mockGenerateObject.mockResolvedValue(objectWith([{ term: "als", centrality: 1 }]));
      await extractMatchaConcepts("same paste");
      process.env.MATCHA_EXTRACT_MODEL = "us.anthropic.claude-opus-4-8-v1:0";
      await extractMatchaConcepts("same paste");
      delete process.env.MATCHA_EXTRACT_MODEL;
      const [k0, k1] = mockCachedReasonAgg.mock.calls.map((c) => String(c[0]));
      expect(k1).not.toBe(k0);
      expect(k1).toContain("claude-opus-4-8");
    });

    it("shouldCache REFUSES an empty extraction (a Bedrock-outage [] must not stick) and accepts a non-empty one", async () => {
      mockGenerateObject.mockResolvedValue(objectWith([{ term: "als", centrality: 1 }]));
      await extractMatchaConcepts("prose");
      // The stub's declared arity is 2, but mock.calls records the real 3rd arg — read it via unknown[].
      const shouldCache = (mockCachedReasonAgg.mock.calls[0] as unknown[])[2] as (
        d: { concepts: unknown[] },
      ) => boolean;
      expect(shouldCache({ concepts: [] })).toBe(false);
      expect(shouldCache({ concepts: [{ term: "als" }] })).toBe(true);
    });
  });

  // #1984 — the model intermittently serialises `concepts` as a JSON STRING rather than an array
  // (measured: 6 of 10 draws on one paste shape). Before the preprocess, zod rejected an otherwise
  // complete answer, generateObject threw, and the caller fell through to the v1 dictionary
  // extractor — a 200 with quietly worse matching. These assert the REAL schema, pulled off the
  // captured call args, because `generateObject` is mocked and never validates anything itself.
  describe("the response schema tolerates a stringified `concepts` (#1984)", () => {
    const capturedSchema = async () => {
      mockGenerateObject.mockResolvedValue(objectWith([{ term: "als", centrality: 1 }]));
      await extractMatchaConcepts("prose");
      return mockGenerateObject.mock.calls[0][0].schema as {
        parse: (v: unknown) => { concepts: { term: string }[] };
        safeParse: (v: unknown) => { success: boolean };
      };
    };

    it("shape 1: unwraps a quoted ARRAY into the array it should have been", async () => {
      const schema = await capturedSchema();
      const parsed = schema.parse({
        concepts: JSON.stringify([
          { term: "clinical decision support systems", kind: "method", centrality: 1 },
          { term: "machine learning", kind: "method", centrality: 0.75, gloss: "clinical prediction" },
        ]),
        titleSummary: "machine learning for clinical decision support",
      });
      expect(parsed.concepts.map((c) => c.term)).toEqual([
        "clinical decision support systems",
        "machine learning",
      ]);
    });

    // The shape that made the first fix only half a fix. Verbatim structure of a live Bedrock
    // response: the model put the whole object BODY inside the string, so the string is not valid
    // JSON on its own — only as the tail of an object. Handling shape 1 alone measured 4/10 -> 6/10
    // against real Bedrock; both shapes took it to 10/10.
    it("shape 2: re-wraps a quoted object BODY, recovering titleSummary too", async () => {
      const schema = await capturedSchema();
      const parsed = schema.parse({
        concepts:
          '[\n  {\n    "term": "clinical decision support systems",\n    "kind": "method",\n    "centrality": 1.0\n  }\n],\n"titleSummary": "machine learning and AI for clinical decision support"',
      }) as { concepts: { term: string }[]; titleSummary?: string };
      expect(parsed.concepts.map((c) => c.term)).toEqual(["clinical decision support systems"]);
      expect(parsed.titleSummary).toBe("machine learning and AI for clinical decision support");
    });

    it("still accepts a plain array — the normal path is untouched", async () => {
      const schema = await capturedSchema();
      expect(
        schema.parse({ concepts: [{ term: "als", kind: "concept", centrality: 1 }] }).concepts,
      ).toHaveLength(1);
    });

    it("does NOT widen the contract: unparseable, or valid JSON of the wrong shape, still fails", async () => {
      const schema = await capturedSchema();
      // Not JSON at all — returned unchanged, so the array check rejects it as before.
      expect(schema.safeParse({ concepts: "not json at all" }).success).toBe(false);
      // Parses, but a concept is missing the required `kind`.
      expect(
        schema.safeParse({ concepts: JSON.stringify([{ term: "als", centrality: 1 }]) }).success,
      ).toBe(false);
      // Parses to a non-array.
      expect(schema.safeParse({ concepts: JSON.stringify({ term: "als" }) }).success).toBe(false);
    });
  });
});

describe("sanitizeRequester", () => {
  it("trims, collapses whitespace and drops a trailing period", () => {
    expect(sanitizeRequester("  Northlake\n  Therapeutics. ")).toBe("Northlake Therapeutics");
  });
  it("drops empty, non-string, over-long, and spelled-out 'no value' answers", () => {
    expect(sanitizeRequester("")).toBeUndefined();
    expect(sanitizeRequester("   ")).toBeUndefined();
    expect(sanitizeRequester(null)).toBeUndefined();
    expect(sanitizeRequester(42)).toBeUndefined();
    expect(sanitizeRequester("x".repeat(61))).toBeUndefined();
    expect(sanitizeRequester("x".repeat(60))).toBe("x".repeat(60));
    expect(sanitizeRequester("null")).toBeUndefined();
    expect(sanitizeRequester("None")).toBeUndefined();
  });
});

describe("EXTRACT_SYSTEM_PROMPT title rules", () => {
  it("asks for a focus-only, sentence-case titleSummary and a grounded requester", () => {
    expect(EXTRACT_SYSTEM_PROMPT).toContain("Sentence case");
    expect(EXTRACT_SYSTEM_PROMPT).toContain("`requester`");
    expect(EXTRACT_SYSTEM_PROMPT).toContain("If there is none, return null");
    expect(EXTRACT_SYSTEM_PROMPT).not.toMatch(/Lowercase, EXCEPT/);
  });
});

describe("sanitizeConcepts drops a degenerate one-character term", () => {
  it("keeps real terms, including two-letter ones, and drops 'x'", () => {
    const out = sanitizeConcepts([
      { term: "x", centrality: 0.3 },
      { term: "HIV", centrality: 1 },
      { term: "CF", centrality: 0.5 },
    ]);
    expect(out.map((c) => c.term)).toEqual(["HIV", "CF"]);
  });
});
