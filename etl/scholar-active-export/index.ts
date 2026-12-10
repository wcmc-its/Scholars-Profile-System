/**
 * Scholars' active people → reciterdb `scholar_active`, for Publication Manager.
 *
 * Scholars is the ORCID authority for everyone with an active record
 * (Roadmap/orcid-scholars-authority-plan.md, SPS PR 3). PM reads this table to
 * decide whether its ORCID field is read-only, with a "Change in Scholars" link.
 * PM shows the iD in WCM Identity, which `etl/orcid-push` keeps equal to
 * `scholar.orcid`, and `has_confirmed_orcid = 0` tells PM to label that value
 * "not confirmed in Scholars" (Identity can still hold an iD Scholars has not
 * confirmed).
 *
 * One row per non-deleted scholar, the set `etl/orcid-push` writes Identity for:
 *   cwid, has_confirmed_orcid (`orcid` set AND `orcid_confirmed_at` set), refreshed_at,
 *   and, once reciterdb has them (ReCiterDB setup v3.16), `orcid` (the CONFIRMED iD,
 *   else NULL) and `campus`. reciterdb jobs read confirmed iDs from here, never from
 *   Identity (Ithaca ORCID plan 2026-11-11, section 6). Until v3.16 is applied the
 *   export writes the three original columns, so the two repos deploy in either order.
 * Every row of a run carries the same `refreshed_at`; PM treats the table as
 * missing when MAX(refreshed_at) is older than its threshold (48 h).
 *
 * Write: DELETE + INSERT in one transaction, so a reader sees the old set or the
 * new one, never half. Grants needed on reciterdb: SELECT, INSERT, DELETE on
 * `scholar_active` (table DDL: ReCiterDB setup/table_scholar_active_v3.1.sql).
 *
 * Guards:
 *   - Prod only. Staging and prod share one reciterdb, so a staging run would
 *     overwrite prod's set with staging's. Any other `SCHOLARS_ENV` is a dry run.
 *   - Refuses an empty set, and a set that shrinks by more than
 *     MAX_SHRINK of the rows already there (a truncated scholar read is an
 *     outage, not a mass departure). `--force` overrides the shrink guard.
 *
 * Not in Scholars decisions → reciterdb `scholars_person_orcid` (RPM byline ORCID
 * plan, step 4), in the same run after `scholar_active`: EVERY `person_orcid`
 * (status `confirmed`) and `person_orcid_dismissal` (status `dismissed`) row, not
 * only the pairs RPM sent, so the byline matcher can use alumni confirmations too.
 * Also the To review decisions on pairs RPM sent for a live scholar (the iD
 * confirmed on the scholar row, an `orcid_dismissal`), so RPM sees a scholar-side
 * dismissal and a Cornell Ithaca scholar's decision (`scholar_active` is WCM only).
 * Prod only, full replace (DELETE + INSERT in one transaction). Its own shrink
 * guard: refused when the table held 100 or more rows and the new set is more than
 * 10% smaller, or when more than 50 rows would disappear; `--force` overrides. The
 * write needs only INSERT and DELETE (the DELETE's affected-row count is the
 * previous size). The table not there yet (ReCiterDB v3.23 not applied): logged,
 * skipped, and `scholar_active` is unaffected either way.
 *
 * Usage: `npm run etl:scholar-active-export` [-- --dry-run] [-- --force]
 * Needs `SCHOLARS_RECITERDB_*` (the sources task family).
 */
import { db } from "../../lib/db";
import { closeReciterPool, withReciterConnection } from "@/lib/sources/reciterdb";
import { withEtlRun } from "@/lib/etl-run";

export const TABLE = "scholar_active";
/** reciterdb, ReCiterDB setup v3.23. Read by RPM and the ReCiterDB byline matcher. */
export const DECISIONS_TABLE = "scholars_person_orcid";
/** The decisions guard: a percentage only once the table is this big… */
export const DECISIONS_SHRINK_FLOOR = 100;
/** …and never more than this many rows gone at once, whatever the size. */
export const DECISIONS_MAX_GONE = 50;
/** ponytail: a fixed 10% bound; make it a flag if a real re-org ever trips it. */
export const MAX_SHRINK = 0.1;
const BATCH = 1000;

export type ActiveRow = {
  cwid: string;
  hasConfirmedOrcid: boolean;
  /** The confirmed iD; null when `hasConfirmedOrcid` is false. */
  orcid: string | null;
  campus: string;
};

/** Pure: the INSERT and one row's values, with or without the v3.16 columns. */
export function insertFor(withOrcid: boolean): {
  sql: string;
  values: (r: ActiveRow, now: Date) => unknown[];
} {
  return withOrcid
    ? {
        sql: `INSERT INTO ${TABLE} (cwid, has_confirmed_orcid, orcid, campus, refreshed_at) VALUES (?, ?, ?, ?, ?)`,
        values: (r, now) => [r.cwid, r.hasConfirmedOrcid ? 1 : 0, r.orcid, r.campus, now],
      }
    : {
        sql: `INSERT INTO ${TABLE} (cwid, has_confirmed_orcid, refreshed_at) VALUES (?, ?, ?)`,
        values: (r, now) => [r.cwid, r.hasConfirmedOrcid ? 1 : 0, now],
      };
}

/** Pure: the shrink guard. Null when the write may go ahead, else the reason. */
export function refuseReason(next: number, current: number, force: boolean): string | null {
  if (next === 0) return "0 active scholars read — refusing to empty the table";
  if (!force && current > 0 && next < current * (1 - MAX_SHRINK))
    return `active set shrank from ${current} to ${next} (more than ${MAX_SHRINK * 100}%) — rerun with --force if real`;
  return null;
}

export type DecisionRow = {
  cwid: string;
  orcid: string;
  status: "confirmed" | "dismissed";
  decidedAt: Date;
  decidedBy: string | null;
};

const bareOrcid = (o: string) =>
  o
    .trim()
    .replace(/^https?:\/\/orcid\.org\//i, "")
    .toUpperCase();

/** Scholar-side (To review) decisions on the pairs RPM sent (Scholars'
 *  `person_orcid_proposal` mirror) for a live scholar: the iD confirmed on the
 *  scholar row as `confirmed`, a "Not them" in `orcid_dismissal` as `dismissed`.
 *  RPM's panel reads only `scholars_person_orcid` and `scholar_active`, which is
 *  WCM only, so without these a scholar-side dismissal, and any Cornell Ithaca
 *  scholar's decision, would never reach it. Only RPM-sent pairs, not every To
 *  review decision. Confirmed wins over a dismissal of the same pair. Pure. */
export function proposalDecisionRows(
  proposals: Array<{ cwid: string; orcid: string }>,
  scholars: Array<{
    cwid: string;
    orcid: string | null;
    orcidConfirmedAt: Date | null;
    orcidConfirmedBy: string | null;
  }>,
  dismissals: Array<{ cwid: string; orcid: string; dismissedAt: Date; dismissedBy: string | null }>,
): DecisionRow[] {
  const sent = new Set(proposals.map((p) => `${p.cwid.trim().toLowerCase()}|${p.orcid}`));
  const out = new Map<string, DecisionRow>();
  for (const d of dismissals) {
    const cwid = d.cwid.trim().toLowerCase();
    const k = `${cwid}|${d.orcid}`;
    if (!sent.has(k)) continue;
    out.set(k, {
      cwid,
      orcid: d.orcid,
      status: "dismissed",
      decidedAt: d.dismissedAt,
      decidedBy: d.dismissedBy?.slice(0, 64) ?? null,
    });
  }
  for (const sc of scholars) {
    if (!sc.orcid || !sc.orcidConfirmedAt) continue;
    const cwid = sc.cwid.trim().toLowerCase();
    const orcid = bareOrcid(sc.orcid);
    const k = `${cwid}|${orcid}`;
    if (!sent.has(k)) continue;
    out.set(k, {
      cwid,
      orcid,
      status: "confirmed",
      decidedAt: sc.orcidConfirmedAt,
      decidedBy: sc.orcidConfirmedBy?.slice(0, 64) ?? null,
    });
  }
  return [...out.values()];
}

/** Every Not in Scholars decision, one row per pair (cwid lowercased), plus the
 *  scholar-side decisions on RPM-sent pairs (`proposalDecisionRows`; a Not in
 *  Scholars decision for the same pair wins). A pair is never both confirmed and
 *  dismissed on the list (the decide route refuses that); if it were, confirmed
 *  wins. Pure. */
export function decisionRows(
  confirmed: Array<{ cwid: string; orcid: string; confirmedAt: Date; confirmedBy: string | null }>,
  dismissed: Array<{ cwid: string; orcid: string; dismissedAt: Date; dismissedBy: string | null }>,
  scholarSide: DecisionRow[] = [],
): DecisionRow[] {
  const out = new Map<string, DecisionRow>();
  for (const r of scholarSide) out.set(`${r.cwid}|${r.orcid}`, r);
  for (const d of dismissed) {
    const cwid = d.cwid.trim().toLowerCase();
    out.set(`${cwid}|${d.orcid}`, {
      cwid,
      orcid: d.orcid,
      status: "dismissed",
      decidedAt: d.dismissedAt,
      decidedBy: d.dismissedBy?.slice(0, 64) ?? null,
    });
  }
  for (const c of confirmed) {
    const cwid = c.cwid.trim().toLowerCase();
    out.set(`${cwid}|${c.orcid}`, {
      cwid,
      orcid: c.orcid,
      status: "confirmed",
      decidedAt: c.confirmedAt,
      decidedBy: c.confirmedBy?.slice(0, 64) ?? null,
    });
  }
  return [...out.values()].sort(
    (a, b) => a.cwid.localeCompare(b.cwid) || a.orcid.localeCompare(b.orcid),
  );
}

/** Pure: the decisions shrink guard. Null when the write may go ahead. An empty
 *  set is allowed (nobody has decided yet); a small table can't trip the
 *  percentage with a couple of undos. */
export function decisionsRefuseReason(
  next: number,
  previous: number,
  force: boolean,
): string | null {
  if (force) return null;
  const gone = previous - next;
  if (previous >= DECISIONS_SHRINK_FLOOR && next < previous * (1 - MAX_SHRINK))
    return `${DECISIONS_TABLE} shrank from ${previous} to ${next} (more than ${MAX_SHRINK * 100}%) — rerun with --force if real`;
  if (gone > DECISIONS_MAX_GONE)
    return `${DECISIONS_TABLE} would lose ${gone} rows (more than ${DECISIONS_MAX_GONE}) — rerun with --force if real`;
  return null;
}

/** MySQL / MariaDB "no such table" (1146). */
const isNoSuchTable = (err: unknown) => (err as { errno?: unknown } | null)?.errno === 1146;

type Conn = {
  query(sql: string, values?: unknown): Promise<unknown>;
  batch(sql: string, values: unknown[][]): Promise<unknown>;
  beginTransaction(): Promise<void>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
};

/** Writes `scholars_person_orcid`. Returns rows written, or null when skipped (dry
 *  run, table absent). Throws when the guard refuses (nothing written). */
export async function exportDecisions(
  conn: Conn,
  rows: DecisionRow[],
  { dryRun, force }: { dryRun: boolean; force: boolean },
): Promise<number | null> {
  const [{ t }] = (await conn.query(
    `SELECT COUNT(*) AS t FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = ?`,
    [DECISIONS_TABLE],
  )) as Array<{ t: number | bigint }>;
  if (Number(t) === 0) {
    console.warn(
      `${DECISIONS_TABLE} not there (ReCiterDB v3.23 not applied, or no grant); decisions not exported.`,
    );
    return null;
  }
  const confirmed = rows.filter((r) => r.status === "confirmed").length;
  if (dryRun) {
    console.log(
      `Dry run: would replace ${DECISIONS_TABLE} with ${rows.length} decision(s) (${confirmed} confirmed, ${rows.length - confirmed} dismissed). Only prod writes.`,
    );
    return null;
  }
  await conn.beginTransaction();
  try {
    let previous: number;
    try {
      // The affected-row count is the previous size: no SELECT grant needed.
      previous = Number(
        ((await conn.query(`DELETE FROM ${DECISIONS_TABLE}`)) as { affectedRows?: number })
          .affectedRows ?? 0,
      );
    } catch (err) {
      if (!isNoSuchTable(err)) throw err;
      await conn.rollback();
      console.warn(`${DECISIONS_TABLE} not there; decisions not exported.`);
      return null;
    }
    const refused = decisionsRefuseReason(rows.length, previous, force);
    if (refused) throw new Error(refused);
    for (let i = 0; i < rows.length; i += BATCH) {
      await conn.batch(
        `INSERT INTO ${DECISIONS_TABLE} (cwid, orcid, status, decided_at, decided_by) VALUES (?, ?, ?, ?, ?)`,
        rows.slice(i, i + BATCH).map((r) => [r.cwid, r.orcid, r.status, r.decidedAt, r.decidedBy]),
      );
    }
    await conn.commit();
    console.log(
      `${DECISIONS_TABLE}: replaced ${previous} row(s) with ${rows.length} (${confirmed} confirmed, ${rows.length - confirmed} dismissed).`,
    );
    return rows.length;
  } catch (err) {
    await conn.rollback();
    throw err;
  }
}

async function main(): Promise<number> {
  const dryRun = process.argv.includes("--dry-run") || process.env.SCHOLARS_ENV !== "prod";
  const force = process.argv.includes("--force");
  const rows: ActiveRow[] = (
    await db.write.scholar.findMany({
      // WCM only: downstream ReCiter jobs and PM read this as the WCM roster. The
      // campus column exists (v3.16), but Ithaca rows go in only after each reader
      // filters on it (listed in the v3.16 migration).
      where: { deletedAt: null, campus: "wcm" },
      select: { cwid: true, orcid: true, orcidConfirmedAt: true, campus: true },
      orderBy: { cwid: "asc" },
    })
  ).map((s) => {
    const hasConfirmedOrcid = s.orcid !== null && s.orcidConfirmedAt !== null;
    return {
      cwid: s.cwid.toLowerCase(),
      hasConfirmedOrcid,
      orcid: hasConfirmedOrcid ? s.orcid : null,
      campus: s.campus,
    };
  });
  const confirmed = rows.filter((r) => r.hasConfirmedOrcid).length;
  console.log(`${rows.length} active scholar(s), ${confirmed} with a confirmed ORCID iD.`);

  return withReciterConnection(async (conn) => {
    const [{ n }] = (await conn.query(`SELECT COUNT(*) AS n FROM ${TABLE}`)) as Array<{
      n: number;
    }>;
    const refused = refuseReason(rows.length, Number(n), force);
    if (refused) throw new Error(refused);
    const [{ c }] = (await conn.query(
      `SELECT COUNT(*) AS c FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ? AND column_name IN ('orcid', 'campus')`,
      [TABLE],
    )) as Array<{ c: number }>;
    const insert = insertFor(Number(c) === 2);
    if (Number(c) !== 2)
      console.warn(
        `${TABLE} has no orcid/campus columns (ReCiterDB v3.16 not applied); writing without the iD.`,
      );
    if (dryRun) {
      console.log(
        `Dry run (SCHOLARS_ENV=${process.env.SCHOLARS_ENV ?? "unset"}): would replace ${n} row(s) with ${rows.length}. Only prod writes.`,
      );
      await exportDecisions(conn, await loadDecisions(), { dryRun, force });
      return 0;
    }
    const now = new Date();
    await conn.beginTransaction();
    try {
      await conn.query(`DELETE FROM ${TABLE}`);
      for (let i = 0; i < rows.length; i += BATCH) {
        await conn.batch(
          insert.sql,
          rows.slice(i, i + BATCH).map((r) => insert.values(r, now)),
        );
      }
      await conn.commit();
    } catch (err) {
      await conn.rollback();
      throw err;
    }
    console.log(`${TABLE}: replaced ${n} row(s) with ${rows.length}.`);
    // Step 4: a refusal throws (the run fails loud); scholar_active is already in.
    await exportDecisions(conn, await loadDecisions(), { dryRun, force });
    return rows.length;
  });
}

async function loadDecisions(): Promise<DecisionRow[]> {
  const sent = await db.write.personOrcidProposal.findMany({ select: { cwid: true, orcid: true } });
  const cwids = [...new Set(sent.map((p) => p.cwid))];
  const [confirmed, dismissed, scholars, scholarDismissals] = await Promise.all([
    db.write.personOrcid.findMany({
      select: { cwid: true, orcid: true, confirmedAt: true, confirmedBy: true },
    }),
    db.write.personOrcidDismissal.findMany({
      select: { cwid: true, orcid: true, dismissedAt: true, dismissedBy: true },
    }),
    cwids.length === 0
      ? []
      : db.write.scholar.findMany({
          where: { cwid: { in: cwids }, deletedAt: null },
          select: { cwid: true, orcid: true, orcidConfirmedAt: true, orcidConfirmedBy: true },
        }),
    cwids.length === 0
      ? []
      : db.write.orcidDismissal.findMany({
          where: { cwid: { in: cwids }, scholar: { deletedAt: null } },
          select: { cwid: true, orcid: true, dismissedAt: true, dismissedBy: true },
        }),
  ]);
  return decisionRows(
    confirmed,
    dismissed,
    proposalDecisionRows(sent, scholars, scholarDismissals),
  );
}

const isDirectInvocation =
  typeof process !== "undefined" &&
  process.argv[1] !== undefined &&
  import.meta.url === `file://${process.argv[1]}`;
if (isDirectInvocation) {
  withEtlRun("Scholar-active-export", main)
    .catch((err) => {
      console.error(err);
      process.exit(1);
    })
    .finally(async () => {
      await db.write.$disconnect();
      await closeReciterPool();
    });
}
