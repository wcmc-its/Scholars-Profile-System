/**
 * GrantRecs Phase 2, Task 3 — GRANT# → opportunity ETL block wiring. Guards the
 * paged scan + idempotent upsert + non-research skip with a faked DocumentClient
 * and writer (the parse/coerce logic is covered by grant-opportunity-mapper).
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  FRESHNESS_METRIC_NAME,
  FRESHNESS_METRIC_NAMESPACE,
  emitOpportunityCorpusFreshnessMetric,
  projectGrantOpportunities,
} from "@/etl/dynamodb/grant-opportunity-etl";

function grant(id: string, over: Record<string, unknown> = {}) {
  return {
    PK: `GRANT#${id}`,
    SK: "META",
    opportunity_id: id,
    source: "grants_gov",
    source_url: "https://x",
    sponsor: "NIH",
    title: "T",
    synopsis: "S",
    status: "open",
    eligibility_raw: "Institutions of Higher Education",
    cfda_list: ["93.310"],
    topic_vector: [{ topic_id: "a", score: 0.9, rationale: "" }],
    appeal_by_stage: { grad: 0, postdoc: 0, early: 1, mid: 0.5, senior: 0 },
    is_research: true,
    taxonomy_version: "taxonomy_v2",
    ingested_at: "2026-06-19T12:00:00Z",
    ...over,
  };
}

const NOW = new Date("2026-06-20T00:00:00Z");

/** Writer fake; `held` = the unsuppressed rows already in the table. */
function fakeWriter(held: string[] = []) {
  return {
    opportunity: {
      upsert: vi.fn().mockResolvedValue({}),
      findMany: vi.fn().mockResolvedValue(held.map((opportunityId) => ({ opportunityId, title: "T" }))),
      deleteMany: vi.fn(async (a: { where: { opportunityId: { in: string[] } } }) => ({
        count: a.where.opportunityId.in.length,
      })),
    },
  };
}

describe("projectGrantOpportunities", () => {
  it("scans across pages and upserts one row per kept item, keyed on opportunityId", async () => {
    const ddb = {
      send: vi
        .fn()
        .mockResolvedValueOnce({ Items: [grant("grants_gov:1")], LastEvaluatedKey: { k: 1 } })
        .mockResolvedValueOnce({ Items: [grant("grants_gov:2")] }),
    };
    const writer = fakeWriter();
    const { upsert } = writer.opportunity;

    const res = await projectGrantOpportunities(ddb, writer, { table: "reciterai", now: NOW });

    expect(ddb.send).toHaveBeenCalledTimes(2); // two pages
    expect(res).toMatchObject({ scanned: 2, upserted: 2 });
    expect(upsert).toHaveBeenCalledTimes(2);
    const firstArg = upsert.mock.calls[0][0] as { where: { opportunityId: string }; create: Record<string, unknown> };
    expect(firstArg.where).toEqual({ opportunityId: "grants_gov:1" });
    expect(firstArg.create.lastRefreshedAt).toBe(NOW);
    // Only when the row is new: a nightly update must not move the day we first held it.
    expect(firstArg.create.firstSeen).toBe(NOW);
    expect((upsert.mock.calls[0][0] as { update: object }).update).not.toHaveProperty("firstSeen");
    // Written as null when absent, so a row whose limit is withdrawn does not keep the old one.
    expect(firstArg.create).toMatchObject({
      wcmInternalDeadline: null,
      wcmApplicationLimit: null,
      dueDateKind: null,
      lastConfirmed: null,
      isBiomedicalRelevant: null,
    });
  });

  it("skips non-research items and does not upsert them", async () => {
    const ddb = {
      send: vi.fn().mockResolvedValueOnce({
        Items: [grant("grants_gov:1"), grant("grants_gov:2", { is_research: false })],
      }),
    };
    const writer = fakeWriter();

    const res = await projectGrantOpportunities(ddb, writer, { table: "reciterai", now: NOW });

    expect(res.upserted).toBe(1);
    expect(res.skipped.nonResearch).toBe(1);
    expect(writer.opportunity.upsert).toHaveBeenCalledTimes(1);
  });

  const ids = (n: number) => Array.from({ length: n }, (_, i) => `grants_gov:${i}`);
  const scanOf = (items: unknown[]) => ({ send: vi.fn().mockResolvedValueOnce({ Items: items }) });

  it("removes rows whose GRANT# item is gone, keeping skipped items and suppressed rows", async () => {
    const present = ids(60);
    const writer = fakeWriter([...present, "funder_page:gone"]);
    const items = present.map((id, i) => grant(id, i === 0 ? { is_research: false } : {}));

    const res = await projectGrantOpportunities(scanOf(items), writer, { table: "reciterai", now: NOW });

    expect(res.removed).toBe(1);
    expect(writer.opportunity.findMany.mock.calls[0][0].where).toEqual({ suppressedAt: null });
    expect(writer.opportunity.deleteMany).toHaveBeenCalledExactlyOnceWith({
      where: { opportunityId: { in: ["funder_page:gone"] }, suppressedAt: null },
    });
  });

  it("removes nothing when the scan is empty or implausibly short", async () => {
    for (const n of [0, 60]) {
      const writer = fakeWriter(ids(200));
      const res = await projectGrantOpportunities(scanOf(ids(n).map((id) => grant(id))), writer, {
        table: "reciterai",
        now: NOW,
      });
      expect(res.removed).toBe(0);
      expect(writer.opportunity.deleteMany).not.toHaveBeenCalled();
    }
  });
});

describe("emitOpportunityCorpusFreshnessMetric", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  // NOW is 2026-06-20T00:00:00Z; ages below are exact day counts from it.
  const groupRow = (source: string, ingestedAt: Date | null) => ({
    source,
    _max: { ingestedAt },
  });

  it("emits one corpus-wide datapoint (min of per-source MAX ages) plus one per source", async () => {
    vi.stubEnv("SCHOLARS_ENV", "staging");
    const groupBy = vi.fn().mockResolvedValue([
      groupRow("grants_gov", new Date("2026-06-10T00:00:00Z")), // 10d old
      groupRow("nih_guide", new Date("2026-05-21T00:00:00Z")), // 30d old
      groupRow("epoch_only", new Date(0)), // epoch fallback -- huge age, per-source only
    ]);
    const send = vi.fn().mockResolvedValue({});

    await emitOpportunityCorpusFreshnessMetric(
      { opportunity: { groupBy } },
      { now: NOW, cloudwatch: { send } },
    );

    expect(groupBy).toHaveBeenCalledWith({ by: ["source"], _max: { ingestedAt: true } });
    expect(send).toHaveBeenCalledTimes(1);
    const input = (send.mock.calls[0][0] as { input: Record<string, unknown> }).input;
    expect(input.Namespace).toBe(FRESHNESS_METRIC_NAMESPACE);
    const data = input.MetricData as Array<{
      MetricName: string;
      Dimensions: Array<{ Name: string; Value: string }>;
      Value: number;
    }>;
    expect(data).toHaveLength(4); // corpus + 3 sources
    for (const d of data) expect(d.MetricName).toBe(FRESHNESS_METRIC_NAME);
    // Corpus-wide = age of the NEWEST ingest anywhere (10d), NOT dragged to
    // the epoch source's ~55y -- per-source MAX + min-over-sources is the
    // epoch-fallback-safe shape.
    const corpus = data.find((d) => d.Dimensions.length === 1);
    expect(corpus?.Dimensions).toEqual([{ Name: "Env", Value: "staging" }]);
    expect(corpus?.Value).toBeCloseTo(10, 6);
    const bySource = Object.fromEntries(
      data
        .filter((d) => d.Dimensions.length === 2)
        .map((d) => [d.Dimensions.find((x) => x.Name === "Source")?.Value, d.Value]),
    );
    expect(bySource.grants_gov).toBeCloseTo(10, 6);
    expect(bySource.nih_guide).toBeCloseTo(30, 6);
    expect(bySource.epoch_only).toBeGreaterThan(20000); // ~56 years
  });

  it("skips silently when SCHOLARS_ENV is unset (local prototype run)", async () => {
    vi.stubEnv("SCHOLARS_ENV", "");
    const groupBy = vi.fn();
    const send = vi.fn();

    await emitOpportunityCorpusFreshnessMetric(
      { opportunity: { groupBy } },
      { now: NOW, cloudwatch: { send } },
    );

    expect(groupBy).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("never throws: a groupBy failure logs a warning and the ETL continues", async () => {
    vi.stubEnv("SCHOLARS_ENV", "staging");
    const groupBy = vi.fn().mockRejectedValue(new Error("db went away"));
    const send = vi.fn();
    const log = vi.fn();

    await expect(
      emitOpportunityCorpusFreshnessMetric(
        { opportunity: { groupBy } },
        { now: NOW, cloudwatch: { send }, log },
      ),
    ).resolves.toBeUndefined();

    expect(send).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(expect.stringContaining("WARNING"));
  });

  it("never throws: a PutMetricData failure logs a warning and the ETL continues", async () => {
    vi.stubEnv("SCHOLARS_ENV", "staging");
    const groupBy = vi
      .fn()
      .mockResolvedValue([groupRow("grants_gov", new Date("2026-06-10T00:00:00Z"))]);
    const send = vi.fn().mockRejectedValue(new Error("cloudwatch down"));
    const log = vi.fn();

    await expect(
      emitOpportunityCorpusFreshnessMetric(
        { opportunity: { groupBy } },
        { now: NOW, cloudwatch: { send }, log },
      ),
    ).resolves.toBeUndefined();

    expect(log).toHaveBeenCalledWith(expect.stringContaining("WARNING"));
  });

  it("emits nothing on an empty table", async () => {
    vi.stubEnv("SCHOLARS_ENV", "staging");
    const groupBy = vi.fn().mockResolvedValue([]);
    const send = vi.fn();

    await emitOpportunityCorpusFreshnessMetric(
      { opportunity: { groupBy } },
      { now: NOW, cloudwatch: { send } },
    );

    expect(send).not.toHaveBeenCalled();
  });
});
