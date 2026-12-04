/**
 * `lib/api/coi-office-followthrough.ts` — the three Follow-through lists'
 * definitions (Ignored, Later disclosed, Reopened), their order, the row
 * mapping, and that each list is counted, grouped and paged in the database.
 * Synthetic data only.
 */
import { describe, expect, it, vi } from "vitest";

import {
  followThroughFromSql,
  followThroughOrderSql,
  followThroughWhereSql,
  loadCoiFollowThrough,
  REOPEN_MIN_GAP_HOURS,
  toFollowThroughRow,
} from "@/lib/api/coi-office-followthrough";
import { DEFAULT_FOLLOW_THROUGH_PARAMS } from "@/lib/edit/coi-office-params";
import type { Prisma } from "@/lib/generated/prisma/client";

const NOW = new Date("2026-12-01T12:00:00Z");
const DAY = 86_400_000;

function fakeClient(dispatch: (sql: string, values: unknown[]) => unknown[]) {
  const calls: { sql: string; values: unknown[] }[] = [];
  const $queryRaw = vi.fn(async (q: Prisma.Sql) => {
    calls.push({ sql: q.sql, values: q.values });
    return dispatch(q.sql, q.values);
  });
  return { client: { $queryRaw } as never, calls };
}

describe("definitions", () => {
  it("Ignored: open High, no response, open longer than N days (bound cutoff)", () => {
    const w = followThroughWhereSql("ignored", 90, NOW);
    expect(w.sql).toContain("c.status = 'new' AND c.tier = 'High'");
    expect(w.sql).toContain("c.feedback_reason IS NULL AND c.reviewed_at IS NULL");
    expect(w.sql).toContain("COALESCE(c.opened_at, c.first_seen_at) < ?");
    expect(w.values).toContainEqual(new Date(NOW.getTime() - 90 * DAY));
    expect(w.values).toContain("doctoral_student");
    // A "will disclose" response is a response: the scholar is not ignoring it,
    // and nothing counts it as done either.
    expect(w.sql).not.toContain("acknowledged");
  });

  it("reads candidates first; Reopened through (opened_at, first_seen_at) alone", () => {
    for (const list of ["ignored", "disclosed"] as const) {
      const f = followThroughFromSql(list).sql;
      expect(f).toContain("FROM coi_gap_candidate c STRAIGHT_JOIN scholar s ON s.cwid = c.cwid");
      expect(f).not.toContain("FORCE INDEX");
    }
    expect(followThroughFromSql("reopened").sql).toMatch(
      /FROM coi_gap_candidate c FORCE INDEX \(coi_gap_candidate_opened_at_first_seen_at_idx\)\s+STRAIGHT_JOIN scholar s ON s\.cwid = c\.cwid/,
    );
  });

  it("Ignored: the threshold moves the cutoff", () => {
    const w = followThroughWhereSql("ignored", 365, NOW);
    expect(w.values).toContainEqual(new Date(NOW.getTime() - 365 * DAY));
  });

  it("Later disclosed: resolved because the company now matches a disclosure", () => {
    const w = followThroughWhereSql("disclosed", 90, NOW);
    expect(w.sql).toContain("c.status = 'resolved' AND c.resolved_by_disclosure = TRUE");
    expect(w.sql).not.toContain("first_seen_at");
  });

  it("Reopened: opened again after first seen, any current status", () => {
    const w = followThroughWhereSql("reopened", 90, NOW);
    expect(w.sql).toContain("c.opened_at IS NOT NULL");
    expect(w.sql).toContain("c.opened_at > c.first_seen_at + INTERVAL ? HOUR");
    expect(w.values).toContain(REOPEN_MIN_GAP_HOURS);
    expect(w.sql).not.toContain("c.status =");
  });

  it("orders: longest ignored, latest resolve, latest reopen first; stable ties", () => {
    expect(followThroughOrderSql("ignored").sql).toMatch(/^ORDER BY g\.openSince ASC, /);
    expect(followThroughOrderSql("disclosed").sql).toMatch(/^ORDER BY g\.lastSeen DESC, /);
    expect(followThroughOrderSql("reopened").sql).toMatch(/^ORDER BY g\.reopenedAt DESC, /);
    expect(followThroughOrderSql("ignored").sql).toContain("g.cwid ASC, g.companyKey ASC");
  });
});

describe("toFollowThroughRow", () => {
  it("maps a grouped row: canonical name, tier, status, days open only while open", () => {
    const r = toFollowThroughRow(
      {
        cwid: "zz0001",
        companyKey: "Examplecorp",
        scholarName: "Test Scholar One",
        deptName: null,
        canonical: "Examplecorp",
        entity: "Examplecorp Inc.",
        papers: BigInt(3),
        tierRank: 2,
        statusRank: 0,
        openNow: "2",
        openSince: new Date(NOW.getTime() - 120 * DAY),
        lastSeen: new Date("2026-11-30T00:00:00Z"),
        firstSeen: new Date("2026-01-02T00:00:00Z"),
        reopenedAt: new Date("2026-08-01T00:00:00Z"),
      },
      new Set(),
      NOW,
    );
    expect(r).toMatchObject({
      scholarName: "Test Scholar One",
      companyName: "Examplecorp",
      papers: 3,
      tier: "High",
      status: "new",
      daysOpen: 120,
      firstSeen: "2026-01-02",
      reopened: "2026-08-01",
      hasDisclosures: false,
    });
    const closed = toFollowThroughRow(
      {
        cwid: "zz0002",
        companyKey: "widgetworks",
        entity: "Widgetworks",
        tierRank: 1,
        statusRank: 3,
        openNow: 0,
        openSince: null,
      },
      new Set(["zz0002"]),
      NOW,
    );
    expect(closed).toMatchObject({
      scholarName: "zz0002",
      companyName: "Widgetworks",
      tier: "Medium",
      status: "resolved",
      daysOpen: null,
      hasDisclosures: true,
    });
  });
});

describe("loadCoiFollowThrough", () => {
  it("counts and pages each list in the database; one disclosure read for the page scholars", async () => {
    const { client, calls } = fakeClient((sql) => {
      if (sql.includes("SUM(t.n) AS papers")) {
        if (sql.includes("c.tier = 'High'")) return [{ pairs: BigInt(60), papers: "75" }];
        if (sql.includes("resolved_by_disclosure")) return [{ pairs: 0, papers: null }];
        return [{ pairs: BigInt(2), papers: "2" }];
      }
      if (sql.includes("FROM coi_activity a")) return [{ cwid: "zz0001" }];
      if (sql.includes("ORDER BY g.openSince ASC")) {
        return [
          { cwid: "zz0001", companyKey: "Examplecorp", tierRank: 2, statusRank: 0, papers: 1 },
        ];
      }
      if (sql.includes("ORDER BY g.reopenedAt DESC")) {
        return [
          { cwid: "zz0002", companyKey: "widgetworks", tierRank: 1, statusRank: 1, papers: 2 },
        ];
      }
      throw new Error(`unexpected SQL: ${sql}`);
    });
    const r = await loadCoiFollowThrough(
      client,
      { days: 180, pages: { ignored: 9, disclosed: 1, reopened: 1 } },
      NOW,
      25,
    );
    expect(r.ignored).toMatchObject({ total: 60, papers: 75, totalPages: 3, page: 3 });
    expect(r.disclosed).toMatchObject({ total: 0, papers: 0, rows: [] });
    expect(r.reopened.rows[0]).toMatchObject({
      cwid: "zz0002",
      status: "acknowledged",
      hasDisclosures: false,
    });
    expect(r.ignored.rows[0].hasDisclosures).toBe(true);

    const ignoredPage = calls.find((c) => c.sql.includes("ORDER BY g.openSince ASC"))!;
    expect(ignoredPage.sql).toContain("GROUP BY c.cwid, c.company_key");
    expect(ignoredPage.sql).toContain("FROM coi_gap_candidate c STRAIGHT_JOIN scholar s");
    expect(ignoredPage.sql).toContain("LIMIT ? OFFSET ?");
    expect(ignoredPage.values.slice(-2)).toEqual([25, 50]);
    expect(ignoredPage.values).toContainEqual(new Date(NOW.getTime() - 180 * DAY));
    // An empty list never reads rows.
    expect(calls.some((c) => c.sql.includes("ORDER BY g.lastSeen DESC"))).toBe(false);
    expect(calls.filter((c) => c.sql.includes("FROM coi_activity a"))).toHaveLength(1);
  });

  it("defaults are 90 days", () => {
    expect(DEFAULT_FOLLOW_THROUGH_PARAMS.days).toBe(90);
  });
});
