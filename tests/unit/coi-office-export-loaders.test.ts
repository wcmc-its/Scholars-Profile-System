/**
 * The export loaders behind `/edit/coi/export` (Excel): every row under the
 * filters, or a refusal that reads nothing more once the count is over the
 * ceiling. `loadAllCoiSuggestions` (all keys, evidence in batches),
 * `loadAllCoiCompanies` (no detail read when refused), `loadCoiFollowThrough`
 * with `maxTotal` (no rows read for a list over it), and `coiExportHref`.
 * Synthetic data only.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/sponsor-canonicalize", () => ({
  canonicalizeSponsor: (raw: string | null | undefined) =>
    (raw ?? "").trim().toLowerCase() === "examplecorp" ? "Examplecorp" : null,
}));

import { loadAllCoiSuggestions, SUGGESTION_EXPORT_BATCH } from "@/lib/api/coi-office";
import { loadAllCoiCompanies } from "@/lib/api/coi-office-companies";
import { loadCoiFollowThrough } from "@/lib/api/coi-office-followthrough";
import {
  coiExportHref,
  companiesHref,
  DEFAULT_COMPANY_PARAMS,
  DEFAULT_SUGGESTION_PARAMS,
  followThroughHref,
  suggestionsHref,
} from "@/lib/edit/coi-office-params";
import type { Prisma } from "@/lib/generated/prisma/client";

const NOW = new Date("2026-12-01T12:00:00Z");

function fakeClient(dispatch: (sql: string, values: unknown[]) => unknown[]) {
  const calls: { sql: string; values: unknown[] }[] = [];
  const $queryRaw = vi.fn(async (q: Prisma.Sql) => {
    calls.push({ sql: q.sql, values: q.values });
    return dispatch(q.sql, q.values);
  });
  return { client: { $queryRaw } as never, calls };
}

describe("loadAllCoiSuggestions", () => {
  it("over the ceiling: the count only, no groups, nothing else read", async () => {
    const { client, calls } = fakeClient(() => [{ n: BigInt(11) }]);
    const r = await loadAllCoiSuggestions(client, DEFAULT_SUGGESTION_PARAMS, 10, NOW);
    expect(r).toEqual({ total: 11, groups: null });
    expect(calls).toHaveLength(1);
  });

  it("reads every key unpaged, then the evidence in batches, in key order", async () => {
    const n = SUGGESTION_EXPORT_BATCH + 2;
    const keys = Array.from({ length: n }, (_, i) => ({
      cwid: `zz${String(i).padStart(4, "0")}`,
      companyKey: "Examplecorp",
      scholarName: `Test Scholar ${i}`,
      scholarTitle: null,
      deptName: null,
      papers: BigInt(1),
    }));
    const { client, calls } = fakeClient((sql, values) => {
      if (sql.includes("SELECT COUNT(*) AS n FROM (")) return [{ n: BigInt(n) }];
      if (sql.includes("SELECT g.* FROM (")) return keys;
      if (sql.includes("FROM coi_activity")) return [];
      // Evidence: one paper per key in this batch, matched by cwid.
      const batch = keys.filter((k) => values.includes(k.cwid));
      return batch.map((k, i) => ({
        id: `p-${k.cwid}`,
        cwid: k.cwid,
        pmid: `9${k.cwid.slice(2)}`,
        entity: "Examplecorp",
        normalized_entity: "examplecorp",
        canonical_entity: "Examplecorp",
        tier: "High",
        attribution: "scholar",
        source_sentence: "s",
        status: "new",
        feedback_reason: null,
        nearest_disclosed_entity: null,
        nearest_disclosed_score: null,
        opened_at: NOW,
        first_seen_at: NOW,
        title: null,
        year: 2026,
        date_added_to_entrez: null,
        page_idx: BigInt(i),
      }));
    });
    const r = await loadAllCoiSuggestions(client, DEFAULT_SUGGESTION_PARAMS, n, NOW);
    expect(r.total).toBe(n);
    expect(r.groups).toHaveLength(n);
    expect(r.groups!.map((g) => g.cwid)).toEqual(keys.map((k) => k.cwid));
    const keyRead = calls.find((c) => c.sql.includes("SELECT g.* FROM ("))!;
    expect(keyRead.sql).not.toContain("LIMIT");
    // Two batches, each a coi_activity read and an evidence read.
    const evidenceReads = calls.filter((c) => c.sql.includes("AS page_idx"));
    expect(evidenceReads).toHaveLength(2);
  });

  it("nothing matches: no key read", async () => {
    const { client, calls } = fakeClient(() => [{ n: BigInt(0) }]);
    expect(await loadAllCoiSuggestions(client, DEFAULT_SUGGESTION_PARAMS, 10, NOW)).toEqual({
      total: 0,
      groups: [],
    });
    expect(calls).toHaveLength(1);
  });
});

describe("loadAllCoiCompanies", () => {
  const agg = (k: string) => ({
    companyKey: k,
    undisclosed: BigInt(1),
    highRows: BigInt(1),
    highPairs: BigInt(1),
    mediumRows: BigInt(0),
  });

  it("over the ceiling: the count, no detail read", async () => {
    const { client, calls } = fakeClient((sql) =>
      sql.includes("FROM coi_activity") ? [] : [agg("alpha"), agg("beta"), agg("gamma")],
    );
    const r = await loadAllCoiCompanies(client, DEFAULT_COMPANY_PARAMS, 2);
    expect(r).toEqual({ total: 3, rows: null });
    expect(calls).toHaveLength(2); // aggregate + disclosures
  });

  it("within it: every company, detail read for all of them", async () => {
    const { client, calls } = fakeClient((sql) => {
      if (sql.includes("FROM coi_activity")) return [];
      if (sql.includes("GROUP BY COALESCE(c.canonical_entity, c.normalized_entity), c.entity"))
        return [];
      if (sql.includes("c.tier = 'Medium' AND")) return [];
      return [agg("alpha"), agg("beta"), agg("gamma")];
    });
    const r = await loadAllCoiCompanies(client, DEFAULT_COMPANY_PARAMS, 3);
    expect(r.total).toBe(3);
    expect(r.rows!.map((x) => x.companyKey)).toHaveLength(3);
    const detail = calls.find((c) => c.sql.includes(", c.entity"))!;
    expect(detail.values).toEqual(expect.arrayContaining(["alpha", "beta", "gamma"]));
  });
});

describe("loadCoiFollowThrough with maxTotal", () => {
  it("a list over maxTotal keeps its count and reads no rows", async () => {
    const { client, calls } = fakeClient((sql) => {
      if (sql.includes("COUNT(*) AS pairs")) return [{ pairs: BigInt(5), papers: BigInt(9) }];
      return [];
    });
    const r = await loadCoiFollowThrough(
      client,
      { days: 90, pages: { ignored: 1, disclosed: 1, reopened: 1 } },
      NOW,
      4,
      4,
    );
    expect(r.ignored.total).toBe(5);
    expect(r.ignored.rows).toEqual([]);
    expect(calls.filter((c) => c.sql.includes("SELECT g.* FROM ("))).toHaveLength(0);
  });
});

describe("coiExportHref", () => {
  it("keeps the tab and filters, drops paging and the fragment", () => {
    expect(
      coiExportHref(
        suggestionsHref({ ...DEFAULT_SUGGESTION_PARAMS, tier: "Medium", company: "ex", page: 4 }),
      ),
    ).toBe("/edit/coi/export?tab=suggestions&tier=Medium&company=ex");
    expect(coiExportHref(companiesHref({ q: "a b", page: 2 }))).toBe(
      "/edit/coi/export?tab=companies&q=a+b",
    );
    expect(coiExportHref(followThroughHref({ days: 180, pages: { ignored: 3 } }, "ignored"))).toBe(
      "/edit/coi/export?tab=followthrough&days=180",
    );
  });

  it("refuses a URL that isn't /edit/coi", () => {
    expect(() => coiExportHref("/elsewhere?tab=x")).toThrow();
  });
});
