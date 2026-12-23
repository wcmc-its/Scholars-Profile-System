/**
 * GrantRecs Phase 2, Task 6 — forward matcher ("Grants for me") scoring core.
 * The matcher emits DISTINCT per-axis sub-scores (topic / stage / mesh /
 * deadline); `defaultScore` is one blend OVER them, not a replacement — so a
 * caller can sort per axis or re-weight without re-running the match (spec §7.3,
 * the distinct-axis decision). These are pure functions — no DB / OpenSearch.
 */
import { describe, expect, it } from "vitest";

import {
  DEFAULT_WEIGHTS,
  candidateQueryFilters,
  combineScore,
  deadlineProximity,
  meshOverlap,
  rankCandidates,
  scholarTopicRowWeight,
  topicAffinity,
  type OpportunityCandidate,
} from "@/lib/api/match-opportunities";

const NOW = new Date("2026-06-20T00:00:00Z");

describe("axis: topicAffinity (cosine)", () => {
  it("is 1 for identical single-topic vectors and 0 for disjoint", () => {
    expect(topicAffinity(new Map([["a", 1]]), new Map([["a", 1]]))).toBeCloseTo(1);
    expect(topicAffinity(new Map([["a", 1]]), new Map([["b", 1]]))).toBe(0);
  });
  it("rewards overlap weighted by score", () => {
    const vs = new Map([["a", 0.9], ["b", 0.1]]);
    const strong = topicAffinity(vs, new Map([["a", 1]]));
    const weak = topicAffinity(vs, new Map([["b", 1]]));
    expect(strong).toBeGreaterThan(weak);
  });
  it("is 0 when either vector is empty", () => {
    expect(topicAffinity(new Map(), new Map([["a", 1]]))).toBe(0);
  });
});

describe("axis: meshOverlap (Jaccard)", () => {
  it("computes intersection over union; 0 when either side empty", () => {
    expect(meshOverlap(["D1", "D2"], ["D2", "D3"])).toBeCloseTo(1 / 3);
    expect(meshOverlap([], ["D1"])).toBe(0);
  });
});

describe("axis: deadlineProximity", () => {
  it("is 0 for past, ~1 for imminent, lower for far-out, baseline for continuous", () => {
    expect(deadlineProximity(new Date("2026-06-01"), NOW)).toBe(0); // past
    expect(deadlineProximity(new Date("2026-07-01"), NOW)).toBe(1); // ~11 days
    const far = deadlineProximity(new Date("2027-06-01"), NOW); // ~346 days
    expect(far).toBeGreaterThan(0);
    expect(far).toBeLessThan(1);
    expect(deadlineProximity(null, NOW)).toBe(0.5); // continuous baseline
  });
});

describe("combineScore — default blend over the axes", () => {
  it("stage multiplies topic so high-appeal-but-off-topic never floats up", () => {
    const onTopic = combineScore({ topicAffinity: 0.9, stageAppeal: 0.2, meshOverlap: 0, deadlineProximity: 0, prestige: 0 });
    const offTopic = combineScore({ topicAffinity: 0.05, stageAppeal: 1.0, meshOverlap: 0, deadlineProximity: 0, prestige: 0 });
    expect(onTopic).toBeGreaterThan(offTopic);
  });
  it("custom weights change the blend", () => {
    const axes = { topicAffinity: 0.5, stageAppeal: 1, meshOverlap: 1, deadlineProximity: 1, prestige: 0 };
    const dflt = combineScore(axes);
    const meshHeavy = combineScore(axes, { ...DEFAULT_WEIGHTS, mesh: 4 });
    expect(meshHeavy).toBeGreaterThan(dflt);
  });
});

describe("combineScore — prestige term (launch-gated, topic-gated)", () => {
  const base = { topicAffinity: 0.8, stageAppeal: 0.5, meshOverlap: 0.3, deadlineProximity: 0.4 };

  it("DEFAULT_WEIGHTS (prestige:0) — a candidate's prestige never moves the blend", () => {
    expect(combineScore({ ...base, prestige: 1 })).toBe(combineScore({ ...base, prestige: 0 }));
  });

  it("with prestige weight > 0, the term contributes weights.prestige * prestige * topicAffinity", () => {
    const W = 2;
    const weights = { ...DEFAULT_WEIGHTS, prestige: W };
    const lo = combineScore({ ...base, prestige: 0 }, weights);
    const hi = combineScore({ ...base, prestige: 1 }, weights);
    expect(hi - lo).toBeCloseTo(W * 1 * base.topicAffinity);
  });

  it("is gated by topicAffinity — prestige adds nothing when topicAffinity is 0", () => {
    const weights = { ...DEFAULT_WEIGHTS, prestige: 2 };
    const offTopic = { topicAffinity: 0, stageAppeal: 0, meshOverlap: 0, deadlineProximity: 0 };
    expect(combineScore({ ...offTopic, prestige: 1 }, weights)).toBe(
      combineScore({ ...offTopic, prestige: 0 }, weights),
    );
  });
});

function candidate(over: Partial<OpportunityCandidate> = {}): OpportunityCandidate {
  return {
    opportunityId: "grants_gov:1",
    title: "t",
    sponsor: "s",
    dueDate: new Date("2026-09-01"),
    status: "open",
    topicVector: [{ topic_id: "a", score: 0.9 }],
    appealByStage: { grad: 0.1, postdoc: 0.3, early: 0.9, mid: 0.7, senior: 0.4 },
    meshDescriptorUi: [],
    ...over,
  };
}

describe("rankCandidates — distinct axes + sortable", () => {
  const scholarVec = new Map([["a", 0.9], ["b", 0.2]]);

  it("returns each candidate's distinct axes plus a defaultScore", () => {
    const ranked = rankCandidates(scholarVec, "early", [], [candidate()], { now: NOW });
    expect(ranked).toHaveLength(1);
    expect(ranked[0].axes).toMatchObject({
      topicAffinity: expect.any(Number),
      stageAppeal: 0.9,
      meshOverlap: 0,
      deadlineProximity: expect.any(Number),
    });
    expect(ranked[0].defaultScore).toBeGreaterThan(0);
  });

  it("default sort (fit) ranks the on-topic opp above an off-topic high-appeal one", () => {
    const onTopic = candidate({ opportunityId: "on", topicVector: [{ topic_id: "a", score: 1 }] });
    const offTopic = candidate({
      opportunityId: "off",
      topicVector: [{ topic_id: "z", score: 1 }],
      appealByStage: { grad: 1, postdoc: 1, early: 1, mid: 1, senior: 1 },
    });
    const ranked = rankCandidates(scholarVec, "early", [], [offTopic, onTopic], { now: NOW });
    expect(ranked[0].opportunityId).toBe("on");
  });

  it("sort:'deadline' reorders by deadlineProximity independently of fit", () => {
    const soon = candidate({ opportunityId: "soon", dueDate: new Date("2026-07-01"), topicVector: [{ topic_id: "b", score: 0.3 }] });
    const later = candidate({ opportunityId: "later", dueDate: new Date("2027-06-01"), topicVector: [{ topic_id: "a", score: 1 }] });
    const byFit = rankCandidates(scholarVec, "early", [], [soon, later], { now: NOW });
    const byDeadline = rankCandidates(scholarVec, "early", [], [soon, later], { now: NOW, sort: "deadline" });
    expect(byFit[0].opportunityId).toBe("later"); // better topic fit
    expect(byDeadline[0].opportunityId).toBe("soon"); // nearer deadline
  });

  it("sort:'stage' reorders by stageAppeal independently", () => {
    const earlyFit = candidate({ opportunityId: "early-appeal", appealByStage: { grad: 0, postdoc: 0, early: 1, mid: 0, senior: 0 }, topicVector: [{ topic_id: "a", score: 0.5 }] });
    const seniorFit = candidate({ opportunityId: "senior-appeal", appealByStage: { grad: 0, postdoc: 0, early: 0.1, mid: 0, senior: 1 }, topicVector: [{ topic_id: "a", score: 1 }] });
    const ranked = rankCandidates(scholarVec, "early", [], [seniorFit, earlyFit], { now: NOW, sort: "stage" });
    expect(ranked[0].opportunityId).toBe("early-appeal");
  });

  it("drops candidates below the topicAffinity floor", () => {
    const offTopic = candidate({ opportunityId: "off", topicVector: [{ topic_id: "zzz", score: 1 }] });
    const ranked = rankCandidates(scholarVec, "early", [], [offTopic], { now: NOW, topicFloor: 0.01 });
    expect(ranked).toHaveLength(0);
  });

  it("custom weights change defaultScore ordering but never the axes", () => {
    const a = candidate({ opportunityId: "a", topicVector: [{ topic_id: "a", score: 1 }], meshDescriptorUi: [] });
    const b = candidate({ opportunityId: "b", topicVector: [{ topic_id: "a", score: 0.8 }], meshDescriptorUi: ["D1"] });
    const base = rankCandidates(scholarVec, "early", ["D1"], [a, b], { now: NOW });
    const meshHeavy = rankCandidates(scholarVec, "early", ["D1"], [a, b], { now: NOW, weights: { ...DEFAULT_WEIGHTS, mesh: 5 } });
    // axes identical across runs (same inputs); only the blend/order can move
    const baseB = base.find((r) => r.opportunityId === "b")!;
    const heavyB = meshHeavy.find((r) => r.opportunityId === "b")!;
    expect(heavyB.axes).toEqual(baseB.axes);
    expect(meshHeavy[0].opportunityId).toBe("b"); // mesh-heavy promotes b
  });

  it("sort:'prestige' orders by axes.prestige (== candidate.prestige.score) descending", () => {
    const flagship = candidate({ opportunityId: "flagship", prestige: { score: 0.9, label: "Flagship" } });
    const major = candidate({ opportunityId: "major", prestige: { score: 0.5, label: "Major" } });
    const none = candidate({ opportunityId: "none" }); // no prestige → axes.prestige 0, sorts last
    const ranked = rankCandidates(scholarVec, "early", [], [major, none, flagship], { now: NOW, sort: "prestige" });
    expect(ranked.map((r) => r.opportunityId)).toEqual(["flagship", "major", "none"]);
    expect(ranked[0].axes.prestige).toBe(0.9);
    expect(ranked[2].axes.prestige).toBe(0);
  });

  it("a candidate with prestige null/undefined yields axes.prestige 0 and prestige null (no crash)", () => {
    const ranked = rankCandidates(scholarVec, "early", [], [candidate({ prestige: null })], { now: NOW });
    expect(ranked).toHaveLength(1);
    expect(ranked[0].axes.prestige).toBe(0);
    expect(ranked[0].prestige).toBeNull();
  });
});

describe("rankCandidates — matchedTopics explanation chips (#1610)", () => {
  it("emits the top contributing SHARED topics as ids+pubCounts, strongest term first", () => {
    const vs = new Map([["a", 0.9], ["b", 0.2], ["c", 0.5]]);
    const c = candidate({
      topicVector: [
        { topic_id: "a", score: 0.1 }, // term 0.09
        { topic_id: "b", score: 0.9 }, // term 0.18 → leads
        { topic_id: "z", score: 1 }, // not shared → excluded
      ],
    });
    const ranked = rankCandidates(vs, "early", [], [c], {
      now: NOW,
      pubCountByTopic: new Map([["a", 7], ["b", 3]]),
    });
    expect(ranked[0].matchedTopics).toEqual([
      { topicId: "b", pubCount: 3 },
      { topicId: "a", pubCount: 7 },
    ]);
  });

  it("caps at 3 topics and defaults pubCount to 0 when the count map is absent", () => {
    const vs = new Map([["a", 1], ["b", 0.8], ["c", 0.6], ["d", 0.4]]);
    const c = candidate({
      topicVector: ["a", "b", "c", "d"].map((t) => ({ topic_id: t, score: 0.5 })),
    });
    const ranked = rankCandidates(vs, "early", [], [c], { now: NOW });
    expect(ranked[0].matchedTopics.map((t) => t.topicId)).toEqual(["a", "b", "c"]);
    expect(ranked[0].matchedTopics.every((t) => t.pubCount === 0)).toBe(true);
  });

  it("carries topic ids + counts ONLY — no per-topic score field (house rule)", () => {
    const vs = new Map([["a", 0.9]]);
    const ranked = rankCandidates(vs, "early", [], [candidate()], {
      now: NOW,
      pubCountByTopic: new Map([["a", 2]]),
    });
    for (const t of ranked[0].matchedTopics) {
      expect(Object.keys(t).sort()).toEqual(["pubCount", "topicId"]);
    }
  });
});

describe("scholarTopicRowWeight (vector weighting §2.1/§2.4)", () => {
  it("full weight for a current first/last-author paper", () => {
    expect(scholarTopicRowWeight(2, 2026, "first", 2026)).toBeCloseTo(2);
    expect(scholarTopicRowWeight(2, 2026, "last", 2026)).toBeCloseTo(2);
  });
  it("halves at one recency half-life (5y) and quarters at two", () => {
    expect(scholarTopicRowWeight(1, 2021, "first", 2026)).toBeCloseTo(0.5);
    expect(scholarTopicRowWeight(1, 2016, "first", 2026)).toBeCloseTo(0.25);
  });
  it("down-weights penultimate / middle vs first / last", () => {
    expect(scholarTopicRowWeight(1, 2026, "penultimate", 2026)).toBeCloseTo(0.5);
    expect(scholarTopicRowWeight(1, 2026, "middle", 2026)).toBeCloseTo(0.25); // unknown → middle
    expect(scholarTopicRowWeight(1, 2026, null, 2026)).toBeCloseTo(0.25);
  });
  it("future-dated papers cap at full weight; non-positive base is zero", () => {
    expect(scholarTopicRowWeight(1, 2030, "first", 2026)).toBeCloseTo(1); // age floored at 0
    expect(scholarTopicRowWeight(0, 2026, "first", 2026)).toBe(0);
    expect(scholarTopicRowWeight(-3, 2026, "first", 2026)).toBe(0);
  });
});

describe("candidateQueryFilters — honorific gate (§2.9)", () => {
  const has = (filters: unknown[], pred: (f: string) => boolean) => filters.some((f) => pred(JSON.stringify(f)));

  it("excludes upstream-flagged honorifics via the isHonorific data flag", () => {
    const filters = candidateQueryFilters("mid", new Date("2026-07-10T00:00:00Z"));
    expect(has(filters, (s) => s.includes('"must_not"') && s.includes('"isHonorific":true'))).toBe(true);
  });

  it("accepts grants.gov's word for open, not just the curated sources' word", () => {
    const filters = candidateQueryFilters("mid", NOW);
    expect(filters).toContainEqual({ terms: { status: expect.arrayContaining(["open", "posted"]) } });
  });

  it("stops at WCM's internal deadline, by day, so the deadline day still counts", () => {
    const filters = candidateQueryFilters("mid", new Date("2027-01-13T15:00:00Z"));
    expect(filters).toContainEqual({
      bool: { must_not: { range: { wcmInternalDeadline: { lt: "2027-01-13" } } } },
    });
  });

  it("keeps a grant on its due day", () => {
    const filters = candidateQueryFilters("mid", new Date("2027-01-13T15:00:00Z"));
    expect(has(filters, (s) => s.includes('"dueDate":{"gte":"2027-01-13"}'))).toBe(true);
  });

  it("keeps student-only opportunities out of non-grad stages", () => {
    const grad = candidateQueryFilters("grad", new Date("2026-07-10T00:00:00Z"));
    const mid = candidateQueryFilters("mid", new Date("2026-07-10T00:00:00Z"));
    expect(has(grad, (s) => s.includes("student_only"))).toBe(false);
    expect(has(mid, (s) => s.includes('"must_not"') && s.includes("student_only"))).toBe(true);
  });
});
