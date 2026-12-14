/**
 * etl:translational-portfolio: the nightly fill of report 26's scoped row set.
 * It keeps report 26's predicates (confirmed, research articles, displayed
 * stage), and it refuses to commit an empty or more than half shrunk fill.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: { read: {}, write: {} }, prisma: {}, disconnect: async () => {} }));

import { AREA_FILL_SQL, fill, FILL_SQL, MIN_KEEP, shrinkRefusal } from "@/etl/translational-portfolio/index";

describe("shrinkRefusal", () => {
  it("passes a first fill and a fill that keeps at least half", () => {
    expect(shrinkRefusal("t", 0, 1000, false)).toBeNull();
    expect(shrinkRefusal("t", 1000, 1000 * MIN_KEEP, false)).toBeNull();
    expect(shrinkRefusal("t", 1000, 1200, false)).toBeNull();
  });
  it("refuses an empty fill and one under half, unless --allow-shrink", () => {
    expect(shrinkRefusal("t", 0, 0, false)).toMatch(/0 rows/);
    expect(shrinkRefusal("t", 1000, 499, false)).toMatch(/under 50%/);
    expect(shrinkRefusal("t", 1000, 0, true)).toBeNull();
    expect(shrinkRefusal("t", 1000, 10, true)).toBeNull();
  });
});

describe("fill", () => {
  /** `counts[table]` = [current rows, rows the INSERT writes]. */
  const tx = (counts: Record<string, [number, number]>) => {
    const sql: string[] = [];
    const text = (q: { sql?: string } | TemplateStringsArray, vals: unknown[]) =>
      "sql" in q && typeof q.sql === "string" ? q.sql : (q as TemplateStringsArray).reduce((a, s, i) => a + String((vals[i - 1] as { sql?: string })?.sql ?? "") + s);
    const tableOf = (t: string) => t.match(/(?:INTO|FROM) (\w+)/)![1];
    return {
      sql,
      t: {
        $queryRaw: vi.fn(async (q: TemplateStringsArray, ...vals: unknown[]) => [{ n: BigInt(counts[tableOf(text(q, vals))][0]) }]),
        $executeRaw: vi.fn(async (q: { sql?: string } | TemplateStringsArray, ...vals: unknown[]) => {
          const t = text(q, vals);
          sql.push(t.replace(/\s+/g, " ").trim());
          return t.includes("INSERT") ? counts[tableOf(t)][1] : 0;
        }),
      },
    };
  };
  const A = "translational_portfolio_author_pub";
  const P = "translational_portfolio_pub_area";
  it("rebuilds the authorships, then the area pairs, and returns the authorship count", async () => {
    const { t, sql } = tx({ [A]: [1000, 1100], [P]: [500, 520] });
    await expect(fill(t as never, false)).resolves.toBe(1100);
    expect(sql.map((x) => x.slice(0, 45))).toEqual([
      `DELETE FROM ${A}`.slice(0, 45),
      `INSERT INTO ${A} (cwid, pmid, year, stage, is_fi`.slice(0, 45),
      `DELETE FROM ${P}`,
      `INSERT INTO ${P} (pmid, area) SELECT DISTINCT pt.`.slice(0, 45),
    ]);
  });
  it("throws inside the transaction (so it rolls back) when either fill is refused", async () => {
    await expect(fill(tx({ [A]: [1000, 400], [P]: [500, 520] }).t as never, false)).rejects.toThrow(/refusing/);
    await expect(fill(tx({ [A]: [1000, 1000], [P]: [500, 0] }).t as never, false)).rejects.toThrow(new RegExp(P));
    await expect(fill(tx({ [A]: [1000, 400], [P]: [500, 10] }).t as never, true)).resolves.toBe(400);
  });
});

describe("FILL_SQL", () => {
  it("copies confirmed authorships of research articles with the displayed stage", () => {
    const text = FILL_SQL.sql.replace(/\s+/g, " ");
    expect(text).toContain("pa.is_confirmed = 1");
    expect(text).toContain("p.publication_type IN (?)");
    expect(text).toContain("p.translational_stage_confidence <> 'low'");
    expect(text).toContain("MAX(pa.is_first), MAX(pa.is_last)");
    expect(text).toContain("is_last, in_vivo, therapeutic_intervention)");
    expect(text).toContain("MAX(p.in_vivo), MAX(p.therapeutic_intervention)");
    expect(FILL_SQL.values).toEqual(["T0", "T1", "T2", "T3-4", "Academic Article"]);
  });
});

describe("AREA_FILL_SQL", () => {
  it("keeps the distinct area pairs at or over the floor for the filled publications", () => {
    const text = AREA_FILL_SQL.sql.replace(/\s+/g, " ");
    expect(text).toContain("SELECT DISTINCT pt.pmid, pt.parent_topic_id");
    expect(text).toContain("pt.score >= ?");
    expect(text).toContain("FROM translational_portfolio_author_pub t");
    expect(AREA_FILL_SQL.values).toEqual([0.3]);
  });
});
