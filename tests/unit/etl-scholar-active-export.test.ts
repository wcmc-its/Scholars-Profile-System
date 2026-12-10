import { describe, expect, it, vi } from "vitest";

import {
  decisionRows,
  decisionsRefuseReason,
  exportDecisions,
  insertFor,
  proposalDecisionRows,
  refuseReason,
} from "@/etl/scholar-active-export/index";

describe("scholar-active-export shrink guard", () => {
  it("refuses an empty set, even with --force", () => {
    expect(refuseReason(0, 0, false)).toMatch(/0 active/);
    expect(refuseReason(0, 100, true)).toMatch(/0 active/);
  });
  it("refuses a shrink past 10% unless forced; a first run or growth is fine", () => {
    expect(refuseReason(89, 100, false)).toMatch(/shrank/);
    expect(refuseReason(89, 100, true)).toBeNull();
    expect(refuseReason(90, 100, false)).toBeNull();
    expect(refuseReason(500, 0, false)).toBeNull();
    expect(refuseReason(120, 100, false)).toBeNull();
  });
});

describe("scholar-active-export insert", () => {
  const now = new Date(0);
  const confirmed = {
    cwid: "abc1234",
    hasConfirmedOrcid: true,
    orcid: "0000-0002-1825-0097",
    campus: "wcm",
  };
  it("writes the iD and campus once reciterdb has the v3.16 columns", () => {
    const { sql, values } = insertFor(true);
    expect(sql).toContain("(cwid, has_confirmed_orcid, orcid, campus, refreshed_at)");
    expect(values(confirmed, now)).toEqual(["abc1234", 1, "0000-0002-1825-0097", "wcm", now]);
    expect(values({ ...confirmed, hasConfirmedOrcid: false, orcid: null }, now)[2]).toBeNull();
  });
  it("writes the v3.1 columns when they are absent", () => {
    const { sql, values } = insertFor(false);
    expect(sql).toContain("(cwid, has_confirmed_orcid, refreshed_at)");
    expect(values(confirmed, now)).toEqual(["abc1234", 1, now]);
  });
});

describe("scholars_person_orcid: Not in Scholars decisions", () => {
  const A = "0000-0000-0000-087X";
  const B = "0000-0000-0000-0511";
  const t = new Date("2026-12-10T12:00:00Z");

  it("every confirmed and dismissed pair, cwid lowercased; confirmed wins a clash", () => {
    expect(
      decisionRows(
        [{ cwid: "ALU0001", orcid: A, confirmedAt: t, confirmedBy: "lib0001" }],
        [
          { cwid: "alu0001", orcid: A, dismissedAt: t, dismissedBy: "lib0002" },
          { cwid: "alu0002", orcid: B, dismissedAt: t, dismissedBy: "lib0002" },
        ],
      ),
    ).toEqual([
      { cwid: "alu0001", orcid: A, status: "confirmed", decidedAt: t, decidedBy: "lib0001" },
      { cwid: "alu0002", orcid: B, status: "dismissed", decidedAt: t, decidedBy: "lib0002" },
    ]);
  });

  it("RPM-sent pairs decided on the To review side: a scholar's dismissal and confirmed iD (Ithaca too)", () => {
    const sent = [
      { cwid: "sch0001", orcid: A }, // WCM scholar, dismissed in To review
      { cwid: "ith0001", orcid: B }, // Cornell Ithaca scholar, confirmed
      { cwid: "sch0002", orcid: A }, // still undecided
    ];
    const side = proposalDecisionRows(
      sent,
      [
        {
          cwid: "ITH0001",
          orcid: `https://orcid.org/${B}`,
          orcidConfirmedAt: t,
          orcidConfirmedBy: "lib0003",
        },
        // A confirmed iD RPM never sent for this person: not exported.
        { cwid: "sch0003", orcid: B, orcidConfirmedAt: t, orcidConfirmedBy: "sch0003" },
        // An iD on file but not confirmed: not a decision.
        { cwid: "sch0002", orcid: A, orcidConfirmedAt: null, orcidConfirmedBy: null },
      ],
      [
        { cwid: "sch0001", orcid: A, dismissedAt: t, dismissedBy: "lib0004" },
        // A To review dismissal of a pair RPM never sent: not exported.
        { cwid: "sch0004", orcid: B, dismissedAt: t, dismissedBy: "lib0004" },
      ],
    );
    expect(decisionRows([], [], side)).toEqual([
      { cwid: "ith0001", orcid: B, status: "confirmed", decidedAt: t, decidedBy: "lib0003" },
      { cwid: "sch0001", orcid: A, status: "dismissed", decidedAt: t, decidedBy: "lib0004" },
    ]);
    // A Not in Scholars decision for the same pair wins over the scholar side.
    const later = new Date("2026-12-11T12:00:00Z");
    expect(
      decisionRows(
        [{ cwid: "sch0001", orcid: A, confirmedAt: later, confirmedBy: "lib0001" }],
        [],
        side,
      ),
    ).toContainEqual({
      cwid: "sch0001",
      orcid: A,
      status: "confirmed",
      decidedAt: later,
      decidedBy: "lib0001",
    });
  });

  it("the shrink guard: a percentage only from 100 rows, never more than 50 gone; --force overrides", () => {
    // Small table: a couple of undos, or even emptying 40 rows, can't trip it.
    expect(decisionsRefuseReason(0, 40, false)).toBeNull();
    expect(decisionsRefuseReason(97, 99, false)).toBeNull();
    // From 100 rows, more than 10% smaller is refused.
    expect(decisionsRefuseReason(89, 100, false)).toMatch(/shrank/);
    expect(decisionsRefuseReason(90, 100, false)).toBeNull();
    // More than 50 rows gone is refused at any size.
    expect(decisionsRefuseReason(950, 1000, false)).toBeNull();
    expect(decisionsRefuseReason(1000 - 51, 1000, false)).toMatch(/lose 51/);
    expect(decisionsRefuseReason(0, 1000, true)).toBeNull();
    // Growth and a first run are fine.
    expect(decisionsRefuseReason(5, 0, false)).toBeNull();
  });

  function fakeConn({ table = true, previous = 0 } = {}) {
    const calls: string[] = [];
    const conn = {
      calls,
      query: vi.fn(async (sql: string) => {
        calls.push(sql.split(" ").slice(0, 2).join(" "));
        if (sql.includes("information_schema.tables")) return [{ t: table ? 1 : 0 }];
        if (sql.startsWith("DELETE")) return { affectedRows: previous };
        return [];
      }),
      batch: vi.fn(async () => undefined),
      beginTransaction: vi.fn(async () => void calls.push("BEGIN")),
      commit: vi.fn(async () => void calls.push("COMMIT")),
      rollback: vi.fn(async () => void calls.push("ROLLBACK")),
    };
    return conn;
  }
  const rows = [
    { cwid: "alu0001", orcid: A, status: "confirmed" as const, decidedAt: t, decidedBy: "lib0001" },
  ];

  it("table not there yet: skipped, nothing written", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const conn = fakeConn({ table: false });
    expect(await exportDecisions(conn, rows, { dryRun: false, force: false })).toBeNull();
    expect(conn.beginTransaction).not.toHaveBeenCalled();
  });

  it("dry run: nothing written", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const conn = fakeConn();
    expect(await exportDecisions(conn, rows, { dryRun: true, force: false })).toBeNull();
    expect(conn.beginTransaction).not.toHaveBeenCalled();
  });

  it("full replace in one transaction", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const conn = fakeConn({ previous: 3 });
    expect(await exportDecisions(conn, rows, { dryRun: false, force: false })).toBe(1);
    expect(conn.calls).toEqual(["SELECT COUNT(*)", "BEGIN", "DELETE FROM", "COMMIT"]);
    expect(conn.batch).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO scholars_person_orcid"),
      [["alu0001", A, "confirmed", t, "lib0001"]],
    );
  });

  it("a refused shrink rolls back: the old set stays", async () => {
    const conn = fakeConn({ previous: 200 });
    await expect(exportDecisions(conn, rows, { dryRun: false, force: false })).rejects.toThrow(
      /shrank/,
    );
    expect(conn.calls).toContain("ROLLBACK");
    expect(conn.calls).not.toContain("COMMIT");
    expect(conn.batch).not.toHaveBeenCalled();
  });
});
