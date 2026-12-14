import { describe, expect, it } from "vitest";

import {
  buildAreaSignalWrites,
  planAreaSignalPrune,
  projectAreaSignals,
  readSubareas,
  type AreaSignalWriter,
} from "@/etl/dynamodb/area-signal-mapper";
import { Prisma } from "@/lib/generated/prisma/client";
import { partitionRecords } from "@/etl/dynamodb/partition";

const K1 = "a".repeat(32);
const K2 = "b".repeat(32);
const TOPICS = new Set(["cardio_example", "onc_example"]);

const rec = (key: string, over: Record<string, unknown> = {}) => ({
  PK: `AREASIGNAL#grant:${key}`,
  SK: "META",
  synopsis: "Synthetic synopsis",
  synopsis_model: "example-model",
  taxonomy_version: "taxonomy_v2",
  scored_at: "2026-10-15T09:00:00Z",
  topic_scores: [
    { topic_id: "cardio_example", score: 0.8123456 },
    { topic_id: "onc_example", score: 0.4 },
  ],
  ...over,
});

describe("partitionRecords routes AREASIGNAL# and never AREAINPUT", () => {
  it("buckets AREASIGNAL# items and drops our own queue", () => {
    const b = partitionRecords([
      rec(K1),
      { PK: "AREAINPUT", SK: `grant#${K1}`, status: "pending" },
      { PK: "TOPIC#cardio_example", SK: "x" },
    ]);
    expect(b.areaSignals).toHaveLength(1);
    expect(b.topics).toHaveLength(1);
  });
});

describe("buildAreaSignalWrites", () => {
  it("maps text and per-area scores", () => {
    const m = buildAreaSignalWrites([rec(K1)], TOPICS);
    expect(m.texts).toEqual([
      {
        textKey: K1,
        kind: "grant",
        synopsis: "Synthetic synopsis",
        synopsisModel: "example-model",
        taxonomyVersion: "taxonomy_v2",
        scoredAt: new Date("2026-10-15T09:00:00Z"),
      },
    ]);
    expect(m.topics.map((t) => [t.textKey, t.parentTopicId, t.score.toString()])).toEqual([
      [K1, "cardio_example", "0.8123"],
      [K1, "onc_example", "0.4"],
    ]);
  });

  it("FK-guards unknown topics and drops bad scores without dropping the text", () => {
    const m = buildAreaSignalWrites(
      [
        rec(K1, {
          topic_scores: [
            { topic_id: "retired_area", score: 0.9 },
            { topic_id: "cardio_example", score: "nope" },
            { topic_id: "onc_example", score: 1.5 },
            { score: 0.5 },
          ],
        }),
      ],
      TOPICS,
    );
    expect(m.texts).toHaveLength(1);
    expect(m.topics).toEqual([]);
    expect(m.skippedUnknownTopic).toBe(1);
    expect(m.skippedBadScore).toBe(3);
  });

  it("drops malformed keys and non-META items", () => {
    const m = buildAreaSignalWrites(
      [
        { PK: "AREASIGNAL#paper:abcdefgh12", SK: "META" },
        { PK: "AREASIGNAL#grant:", SK: "META" },
        rec(K2, { SK: "OTHER" }),
        { PK: `AREASIGNAL#trial:${K2}`, SK: "META", topic_scores: [] },
      ],
      TOPICS,
    );
    expect(m.skippedBadKey).toBe(3);
    expect(m.texts.map((t) => [t.kind, t.textKey])).toEqual([["trial", K2]]);
  });
});

describe("subarea fields (S7)", () => {
  const entry = (over: Record<string, unknown>) => ({ topic_id: "cardio_example", score: 0.8, ...over });
  const one = (over: Record<string, unknown>) =>
    buildAreaSignalWrites([rec(K1, { topic_scores: [entry(over)] })], TOPICS);

  it("maps all three fields when present and well formed", () => {
    const m = one({
      primary_subtopic_id: "sub_a",
      subtopic_ids: ["sub_a", "sub_b"],
      subtopic_confidences: { sub_a: 0.9, sub_b: 0.4 },
    });
    expect(m.topics[0]).toMatchObject({
      primarySubtopicId: "sub_a",
      subtopicIds: ["sub_a", "sub_b"],
      subtopicConfidences: { sub_a: 0.9, sub_b: 0.4 },
    });
    expect(m.withPrimarySubarea).toBe(1);
  });

  it("absent fields are SQL NULL (DbNull, not JsonNull) and not counted", () => {
    const m = one({});
    expect(m.topics[0].primarySubtopicId).toBeNull();
    expect(m.topics[0].subtopicIds).toBe(Prisma.DbNull);
    expect(m.topics[0].subtopicConfidences).toBe(Prisma.DbNull);
    expect(m.topics[0].subtopicIds).not.toBe(Prisma.JsonNull);
    expect(m.withPrimarySubarea).toBe(0);
    // The area score itself still lands.
    expect(m.topics[0].score.toString()).toBe("0.8");
  });

  it('"none fits" (null primary, empty list) stays unassigned', () => {
    const r = readSubareas(entry({ primary_subtopic_id: null, subtopic_ids: [], subtopic_confidences: {} }));
    expect(r).toEqual({
      primarySubtopicId: null,
      subtopicIds: Prisma.DbNull,
      subtopicConfidences: Prisma.DbNull,
    });
  });

  it("a non-object entry has no subareas", () => {
    for (const e of [null, undefined, "sub_a", 3]) {
      const r = readSubareas(e);
      expect(r.primarySubtopicId).toBeNull();
      expect(r.subtopicIds).toBe(Prisma.DbNull);
      expect(r.subtopicConfidences).toBe(Prisma.DbNull);
    }
  });

  it("drops a primary that is not in subtopic_ids, or not a string", () => {
    expect(readSubareas(entry({ primary_subtopic_id: "sub_c", subtopic_ids: ["sub_a"] })).primarySubtopicId).toBeNull();
    expect(readSubareas(entry({ primary_subtopic_id: "sub_a" })).primarySubtopicId).toBeNull();
    expect(readSubareas(entry({ primary_subtopic_id: 7, subtopic_ids: ["sub_a"] })).primarySubtopicId).toBeNull();
    expect(readSubareas(entry({ primary_subtopic_id: "", subtopic_ids: ["sub_a"] })).primarySubtopicId).toBeNull();
    // The list survives a bad primary.
    expect(readSubareas(entry({ primary_subtopic_id: "sub_c", subtopic_ids: ["sub_a"] })).subtopicIds).toEqual([
      "sub_a",
    ]);
  });

  it("malformed lists and maps are NULL, each field on its own", () => {
    const bad = readSubareas(
      entry({ primary_subtopic_id: "sub_a", subtopic_ids: "sub_a", subtopic_confidences: ["sub_a"] }),
    );
    expect(bad).toEqual({ primarySubtopicId: null, subtopicIds: Prisma.DbNull, subtopicConfidences: Prisma.DbNull });
    expect(readSubareas(entry({ subtopic_ids: ["sub_a", 3] })).subtopicIds).toBe(Prisma.DbNull);
    expect(readSubareas(entry({ subtopic_ids: ["x".repeat(129)] })).subtopicIds).toBe(Prisma.DbNull);
    expect(readSubareas(entry({ subtopic_confidences: { sub_a: "0.9" } })).subtopicConfidences).toBe(Prisma.DbNull);
    expect(readSubareas(entry({ subtopic_confidences: { sub_a: Number.NaN } })).subtopicConfidences).toBe(
      Prisma.DbNull,
    );
    // A bad confidence map does not cost a good primary.
    const mixed = readSubareas(
      entry({ primary_subtopic_id: "sub_a", subtopic_ids: ["sub_a"], subtopic_confidences: "high" }),
    );
    expect(mixed.primarySubtopicId).toBe("sub_a");
    expect(mixed.subtopicConfidences).toBe(Prisma.DbNull);
  });

  it("keeps the existing guards and takes subareas from the best-scoring duplicate entry", () => {
    const m = buildAreaSignalWrites(
      [
        rec(K1, {
          topic_scores: [
            entry({ score: 0.5, primary_subtopic_id: "sub_low", subtopic_ids: ["sub_low"] }),
            entry({ score: 0.9, primary_subtopic_id: "sub_high", subtopic_ids: ["sub_high"] }),
            { topic_id: "unknown_area", score: 0.9, primary_subtopic_id: "x", subtopic_ids: ["x"] },
            { topic_id: "onc_example", score: "bad", primary_subtopic_id: "y", subtopic_ids: ["y"] },
          ],
        }),
      ],
      TOPICS,
    );
    expect(m.topics).toHaveLength(1);
    expect(m.topics[0]).toMatchObject({ parentTopicId: "cardio_example", primarySubtopicId: "sub_high" });
    expect(m.topics[0].score.toString()).toBe("0.9");
    expect(m.skippedUnknownTopic).toBe(1);
    expect(m.skippedBadScore).toBe(1);
    expect(m.withPrimarySubarea).toBe(1);
  });

  it("the writer passes the subarea fields through to createMany", async () => {
    const db = fakeDb();
    let written: unknown[] = [];
    const create = db.client.areaSignalTopic.createMany;
    db.client.areaSignalTopic.createMany = async (args) => {
      written = args.data;
      return create(args);
    };
    await projectAreaSignals(
      buildAreaSignalWrites(
        [rec(K1, { topic_scores: [entry({ primary_subtopic_id: "sub_a", subtopic_ids: ["sub_a"] })] })],
        TOPICS,
      ),
      db.client,
    );
    expect(written).toEqual([
      expect.objectContaining({
        primarySubtopicId: "sub_a",
        subtopicIds: ["sub_a"],
        subtopicConfidences: Prisma.DbNull,
      }),
    ]);
  });
});

describe("planAreaSignalPrune (populated-guard)", () => {
  const keys = (n: number) => Array.from({ length: n }, (_, i) => `k${i}`);

  it("never prunes from an empty scan of a populated table", () => {
    const p = planAreaSignalPrune([], keys(300));
    expect(p.prune).toBe(false);
    expect(p.stale).toEqual([]);
  });

  it("refuses an implausible shrink", () => {
    expect(planAreaSignalPrune(keys(100), keys(300)).prune).toBe(false);
  });

  it("prunes keys absent from a full scan", () => {
    const p = planAreaSignalPrune(keys(299), keys(300));
    expect(p).toEqual({ prune: true, stale: ["k299"] });
  });
});

/** A recording in-memory stand-in for the Prisma surface the writer uses. */
function fakeDb(existing: string[] = []) {
  const texts = new Map<string, unknown>(existing.map((k) => [k, {}]));
  const topics: { textKey: string; parentTopicId: string }[] = existing.map((k) => ({
    textKey: k,
    parentTopicId: "old_area",
  }));
  const client: AreaSignalWriter = {
    areaSignalText: {
      findMany: async () => [...texts.keys()].map((textKey) => ({ textKey })),
      upsert: async ({ where, create }) => {
        texts.set(where.textKey, create);
        return create;
      },
      deleteMany: async ({ where }) => {
        let n = 0;
        for (const k of where.textKey.in) {
          if (texts.delete(k)) n += 1;
          // FK cascade
          for (let i = topics.length - 1; i >= 0; i--) if (topics[i].textKey === k) topics.splice(i, 1);
        }
        return { count: n };
      },
    },
    areaSignalTopic: {
      deleteMany: async ({ where }) => {
        const before = topics.length;
        for (let i = topics.length - 1; i >= 0; i--) {
          if (where.textKey.in.includes(topics[i].textKey)) topics.splice(i, 1);
        }
        return { count: before - topics.length };
      },
      createMany: async ({ data }) => {
        topics.push(...data.map((d) => ({ textKey: d.textKey, parentTopicId: d.parentTopicId })));
        return { count: data.length };
      },
    },
    $transaction: async (fn) => fn(client),
  };
  return { client, texts, topics };
}

describe("projectAreaSignals", () => {
  it("replaces each text's areas rather than accumulating them", async () => {
    const db = fakeDb([K1]);
    const res = await projectAreaSignals(buildAreaSignalWrites([rec(K1)], TOPICS), db.client);
    expect(res).toMatchObject({ texts: 1, topics: 2, pruned: 0 });
    expect(db.topics.map((t) => t.parentTopicId).sort()).toEqual(["cardio_example", "onc_example"]);
  });

  it("keeps every row when the scan comes back empty", async () => {
    const existing = Array.from({ length: 120 }, (_, i) => String(i).padStart(32, "0"));
    const db = fakeDb(existing);
    const res = await projectAreaSignals(buildAreaSignalWrites([], TOPICS), db.client);
    expect(res.pruned).toBe(0);
    expect(res.pruneSkipped).toMatch(/below floor/);
    expect(db.texts.size).toBe(120);
  });
});

describe("translational stage on AREASIGNAL# (grant texts)", () => {
  const one = (over: Record<string, unknown>) => buildAreaSignalWrites([rec(K1, over)], TOPICS);

  it("carries T0 substage labels when both are booleans, and leaves the keys out otherwise", () => {
    const m = one({ in_vivo: true, therapeutic_intervention: false, substage_confidence: "high" });
    expect(m.texts[0]).toMatchObject({
      inVivo: true,
      therapeuticIntervention: false,
      substageConfidence: "high",
    });
    expect(one({ in_vivo: "true" }).texts[0]).not.toHaveProperty("inVivo");
    expect(one({}).texts[0]).not.toHaveProperty("therapeuticIntervention");
  });

  it("writes a valid stage and confidence as a pair", () => {
    const m = one({ translational_stage: "T3-4", translational_stage_confidence: "medium" });
    expect(m.texts[0]).toMatchObject({ translationalStage: "T3-4", translationalStageConfidence: "medium" });
    expect(m.withStage).toBe(1);
    expect(m.skippedBadStage).toBe(0);
  });

  it("a stage with no confidence writes confidence NULL, so a stale one cannot outlive it", () => {
    const m = one({ translational_stage: "NA" });
    expect(m.texts[0]).toMatchObject({ translationalStage: "NA", translationalStageConfidence: null });
  });

  it("an item with no stage leaves both fields absent (the stored stage is kept)", () => {
    const m = one({});
    expect("translationalStage" in m.texts[0]).toBe(false);
    expect("translationalStageConfidence" in m.texts[0]).toBe(false);
    expect(m.withStage).toBe(0);
    expect(m.skippedBadStage).toBe(0);
  });

  it("skips and counts an unrecognized stage or confidence, writing neither", () => {
    const m = buildAreaSignalWrites(
      [
        rec(K1, { translational_stage: "T5", translational_stage_confidence: "high" }),
        rec(K2, { translational_stage: "T1", translational_stage_confidence: "certain" }),
      ],
      TOPICS,
    );
    for (const t of m.texts) {
      expect("translationalStage" in t).toBe(false);
      expect("translationalStageConfidence" in t).toBe(false);
    }
    expect(m.texts).toHaveLength(2); // the text and its areas still land
    expect(m.topics).toHaveLength(4);
    expect(m.skippedBadStage).toBe(2);
  });

  it("skips and counts a confidence with no stage", () => {
    const m = one({ translational_stage_confidence: "high" });
    expect("translationalStage" in m.texts[0]).toBe(false);
    expect("translationalStageConfidence" in m.texts[0]).toBe(false);
    expect(m.skippedBadStage).toBe(1);
  });

  it("the writer's update omits the stage when the item has none", async () => {
    const db = fakeDb();
    const updates: Record<string, unknown>[] = [];
    const upsert = db.client.areaSignalText.upsert;
    db.client.areaSignalText.upsert = async (args) => {
      updates.push(args.update as Record<string, unknown>);
      return upsert(args);
    };
    await projectAreaSignals(
      buildAreaSignalWrites(
        [rec(K1, { translational_stage: "T1", translational_stage_confidence: "high" }), rec(K2)],
        TOPICS,
      ),
      db.client,
    );
    expect(updates[0]).toMatchObject({ translationalStage: "T1", translationalStageConfidence: "high" });
    expect("translationalStage" in updates[1]).toBe(false);
    expect("translationalStageConfidence" in updates[1]).toBe(false);
  });
});
