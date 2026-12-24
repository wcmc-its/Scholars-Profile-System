/**
 * ORCID queue, Confirmed view: the loaders `GET /api/edit/orcid-queue/confirmed`
 * and `.../confirmed/scholar` read, and the two writes
 * `POST /api/edit/orcid-queue/recheck` makes. Server-only; the client imports
 * the pure sibling `orcid-confirmed.ts`. Every function takes the Prisma client
 * (or the transaction client) as a parameter.
 *
 * WHO: the queue's own scope (`OrcidQueueScope`, `orcid-queue.server.ts`). A
 * superuser sees every iD on file; an org-unit administrator the iDs of the
 * people their units cover and nobody else's. The routes gate first; the
 * loaders then return nothing outside the scope.
 *
 * WHAT IS READ. "Evidence now" is the on-file pair's `orcid_candidate_evidence`
 * row: written with `on_file = true` by etl/orcid-evidence while
 * `ORCID_EVIDENCE_ON_FILE` is on, or the candidate row a recent confirm was made
 * from, until the next weekly run. No row = "Not scored yet". The reasons to
 * recheck come from that row, the pair's live `orcid_candidate` rows, and other
 * scholars' open evidence rows for the same iD: stored data only, never a call
 * to ORCID (the card's name on the record is the one live read, as in the queue).
 * How it was confirmed splits a queue confirm into one at a time and Bulk review
 * from the confirm's audit row; "Evidence then" is read from the same row.
 *
 * WRITES. Still correct stamps `orcid_rechecked_at` / `_by`. Remove is the
 * scholar editor's own Remove (`writeScholarOrcid`): the iD comes off file and
 * gets an `orcid_dismissal` with reason `removed`. Both refuse an iD the person
 * confirmed themselves (`isPersonConfirmedMethod`).
 *
 * UNDO (`ORCID_COMPARE_VIEW`; `undoOnFileDecision`, through
 * `POST /api/edit/orcid-queue/undo`). The actor's own Still correct or Remove,
 * within `ORCID_UNDO_WINDOW_MS`, while nothing has changed since. What to put
 * back is read from the decision's own audit row, which records it only while
 * the flag is on (`RecheckMeta.undoable`). The writer role cannot read the audit
 * table (INSERT only), so the route reads the rows on the reader
 * (`loadOnFileDecisions`) and the transaction matches one of them to the live
 * state by the decision's time: a row the replica does not have yet is "not
 * ready", never a guess.
 *
 * MOVE (`ORCID_COMPARE_VIEW`; `moveOnFile`, through the `recheck` route's
 * `action: "move"`). Remove for this person and the queue's confirm for another
 * scholar who is a strong match for the iD, in one transaction; undone as one
 * (`undoOnFileDecision`, kind `move`).
 */
import { appendAuditRow } from "@/lib/edit/audit";
import { linkedNetids } from "@/lib/edit/linked-records";
import type { Prisma, PrismaClient } from "@/lib/generated/prisma/client";

import {
  howGroup,
  isPersonConfirmedMethod,
  ORCID_CONFIRMED_BY_AUTO,
  ORCID_CONFIRMED_BY_PERSON,
  ORCID_CONFIRMED_HOW_GROUPS,
  flaggedSince,
  recheckReasons,
  type OrcidAlsoFits,
  type OrcidConfirmedCard,
  type OrcidConfirmedCounts,
  type OrcidConfirmedHow,
  type OrcidConfirmedList,
  type OrcidConfirmedListView,
  type OrcidConfirmedRow,
  type OrcidEvidenceThen,
  type OrcidRecheckFacts,
  type OrcidRecheckReasonDetail,
} from "./orcid-confirmed";
import {
  bandRank,
  EMPTY_ORCID_QUEUE_FILTER,
  ORCID_UNDO_WINDOW_MS,
  isOrcidCandidateSource,
  isOrcidQueueBand,
  ORCID_DISMISS_REASONS,
  type OrcidCandidateSource,
  type OrcidDismissReason,
  type OrcidOnFileHow,
} from "./orcid-queue";
import {
  asDetail,
  assertOrcidFree,
  asStrings,
  confirmPair,
  evidenceQueueRow,
  fetchOrcidName,
  inQueuePopulation,
  ON_FILE_HOWS,
  OPEN_EVIDENCE,
  ORCID_QUEUE_ALL,
  OrcidQueueRefused,
  publishedName,
  QUEUE_SCHOLAR_WHERE,
  SCHOLAR_SELECT,
  scopedCwids,
  namedByEvidence,
  ruledOutOther,
  assertLibrarianFor,
  onFileLock,
  viaAudit,
  undoLibrarianDecision,
  type OrcidQueueScope,
  type WriteMeta,
} from "./orcid-queue.server";
import { writeScholarOrcid, OrcidWriteStale, type OrcidWriteResult } from "./orcid-write.server";
import { publicProfileSlug } from "@/lib/eligibility";

type Client = Pick<
  PrismaClient,
  | "$queryRaw"
  | "orcidCandidateEvidence"
  | "orcidCandidate"
  | "orcidDismissal"
  | "publicationAuthor"
  | "scholar"
>;
type Tx = Prisma.TransactionClient;

const pairKey = (cwid: string, orcid: string) => `${cwid}|${orcid}`;

/** Bands another scholar's open pair must reach to be a reason to recheck. */
const STRONG_BANDS = ["strong", "email_verified"];

/** A raw-query boolean: TINYINT comes back as a number, a JSON scalar as text. */
const yes = (v: unknown) => v === true || v === 1 || v === BigInt(1) || v === "1" || v === "true";
const num = (v: unknown) => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) && n > 0 ? n : 0;
};
const asDate = (v: unknown): Date | null => {
  if (v instanceof Date) return v;
  if (typeof v !== "string" || !v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
};

type OnFileEvidence = {
  band: string;
  competitor: boolean;
  nameAgrees: boolean;
  nameOnly: boolean;
  rpmRejected: number;
  bylineContested: boolean;
  bylineRejected: number;
  bylineOthers: boolean;
  worksTotal: number;
  changedAt: Date | null;
  computedAt: Date | null;
};

/** `ORCID_COMPARE_VIEW` is on (the routes read it): the list and the card carry
 *  what the redesigned On file tab shows. Off, both are as they were. */
export type OrcidConfirmedOpts = {
  compare?: boolean;
  /** Enterprise Directory names for confirmers with no scholar row (staff),
   *  keyed by lowercased CWID. Passed in by the route; never throws. */
  directory?: (cwids: string[]) => Promise<Map<string, { name: string }>>;
};

/**
 * The evidence row of every iD on file, keyed `cwid|orcid`, with only the
 * scalars the list needs. One query: `evidence_detail` is the table's heaviest
 * column and "All confirmed" is thousands of rows, so the four facts are
 * extracted in SQL instead of loading the JSON.
 */
async function loadOnFileEvidence(client: Client): Promise<Map<string, OnFileEvidence>> {
  const rows = await client.$queryRaw<Array<Record<string, unknown>>>`
    SELECT e.cwid, e.orcid, e.band, e.competitor, e.name_agrees AS nameAgrees,
           e.works_total AS worksTotal,
           e.changed_at AS changedAt, e.computed_at AS computedAt,
           JSON_UNQUOTE(JSON_EXTRACT(e.evidence_detail, '$.nameOnly'))        AS nameOnly,
           JSON_UNQUOTE(JSON_EXTRACT(e.evidence_detail, '$.rpmRejected'))     AS rpmRejected,
           JSON_UNQUOTE(JSON_EXTRACT(e.evidence_detail, '$.byline.rejected')) AS bylineRejected,
           JSON_LENGTH(e.evidence_detail, '$.byline.otherHolders')            AS bylineHolders,
           JSON_LENGTH(e.evidence_detail, '$.byline.otherIds')                AS bylineIds
      FROM orcid_candidate_evidence e
      JOIN scholar s ON s.cwid = e.cwid AND s.orcid = e.orcid
     WHERE s.deleted_at IS NULL`;
  return new Map(
    rows.map((r) => [
      pairKey(String(r.cwid), String(r.orcid)),
      {
        band: String(r.band),
        competitor: yes(r.competitor),
        nameAgrees: yes(r.nameAgrees),
        nameOnly: yes(r.nameOnly),
        rpmRejected: num(r.rpmRejected),
        bylineContested:
          num(r.bylineRejected) > 0 || num(r.bylineHolders) > 0 || num(r.bylineIds) > 0,
        bylineRejected: num(r.bylineRejected),
        bylineOthers: num(r.bylineHolders) > 0 || num(r.bylineIds) > 0,
        worksTotal: num(r.worksTotal),
        changedAt: asDate(r.changedAt),
        computedAt: asDate(r.computedAt),
      },
    ]),
  );
}

/**
 * The queue confirms made in Bulk review (or by `etl:bulk-confirm-strong`), as
 * `cwid|orcid`: `after_values.bulk` on the `orcid_librarian_confirm` audit row,
 * or the script's request id. Never throws: when the audit table cannot be read
 * (no SELECT grant for this role) the result is empty and every such confirm is
 * listed under Librarian.
 */
async function loadBulkConfirmed(client: Client): Promise<Set<string>> {
  try {
    const rows = await client.$queryRaw<Array<{ cwid: string; orcid: string | null }>>`
      SELECT target_entity_id AS cwid,
             JSON_UNQUOTE(JSON_EXTRACT(after_values, '$.orcid')) AS orcid
        FROM scholars_audit.manual_edit_audit
       WHERE target_entity_type = 'scholar'
         AND action = 'orcid_librarian_confirm'
         AND (JSON_UNQUOTE(JSON_EXTRACT(after_values, '$.bulk')) = 'true'
              OR request_id LIKE 'bulk-strong-%')`;
    return new Set(rows.filter((r) => r.orcid).map((r) => pairKey(r.cwid, r.orcid!)));
  } catch (err) {
    console.error(
      JSON.stringify({
        event: "orcid_confirmed_bulk_audit_failed",
        error: err instanceof Error ? err.message : String(err),
      }),
    );
    return new Set();
  }
}

/**
 * `ORCID_COMPARE_VIEW`: how many works each record had when its iD was
 * confirmed in the queue, as `cwid|orcid`: `after_values.evidence.worksTotal`
 * on the confirm's audit row (kept on decisions made since it was recorded).
 * The latest confirm of a pair wins. Never throws: an unreadable audit table
 * gives none, and "No works on the record" then says only what the record has now.
 */
async function loadWorksThen(client: Client): Promise<Map<string, number>> {
  try {
    const rows = await client.$queryRaw<
      Array<{ cwid: string; orcid: string | null; worksTotal: unknown }>
    >`
      SELECT target_entity_id AS cwid,
             JSON_UNQUOTE(JSON_EXTRACT(after_values, '$.orcid')) AS orcid,
             JSON_UNQUOTE(JSON_EXTRACT(after_values, '$.evidence.worksTotal')) AS worksTotal
        FROM scholars_audit.manual_edit_audit
       WHERE target_entity_type = 'scholar'
         AND action = 'orcid_librarian_confirm'
         AND JSON_EXTRACT(after_values, '$.evidence.worksTotal') IS NOT NULL
       ORDER BY ts, id`;
    return new Map(
      rows
        .filter((r) => r.orcid && Number.isFinite(Number(r.worksTotal)))
        .map((r) => [pairKey(r.cwid, r.orcid!), Number(r.worksTotal)]),
    );
  } catch (err) {
    console.error(
      JSON.stringify({
        event: "orcid_confirmed_works_then_audit_failed",
        error: err instanceof Error ? err.message : String(err),
      }),
    );
    return new Map();
  }
}

function howOf(method: string | null, bulk: boolean): OrcidConfirmedHow {
  if (method === null) return "identity";
  if (method === "librarian") return bulk ? "bulk" : "librarian";
  // An unknown method is read as the person's own: listed, and read-only.
  return ON_FILE_HOWS.includes(method) ? (method as OrcidConfirmedHow) : "self";
}

/** A recheck stands for the iD it was made on: one stamped before the iD was
 *  (re)confirmed is void, whatever the writers cleared. */
function recheckStands(recheckedAt: Date | null, confirmedAt: Date | null): recheckedAt is Date {
  return !!recheckedAt && (!confirmedAt || recheckedAt >= confirmedAt);
}

type OtherStrong = {
  cwid: string;
  changedAt: Date | null;
  shared: number;
  band: string;
  /** Their full name: a claimant is always a scholar in the queue's population. */
  name: string;
};

/** Other scholars' open Strong (or Email verified) pairs for iDs on file:
 *  iD → the claimants, each with when their row's facts last changed. A
 *  dismissed pair, or one of a scholar outside the queue's population, is not a
 *  claim. */
async function loadOtherStrong(
  client: Client,
  heldBy: ReadonlyMap<string, string>,
  only?: string,
): Promise<Map<string, OtherStrong[]>> {
  const open = (
    await client.orcidCandidateEvidence.findMany({
      where: { ...OPEN_EVIDENCE, band: { in: STRONG_BANDS }, ...(only ? { orcid: only } : {}) },
      select: { cwid: true, orcid: true, changedAt: true, shared: true, band: true },
    })
  ).filter((r) => heldBy.has(r.orcid) && heldBy.get(r.orcid) !== r.cwid);
  const out = new Map<string, OtherStrong[]>();
  if (open.length === 0) return out;
  const cwids = [...new Set(open.map((r) => r.cwid))];
  const [dismissals, live] = await Promise.all([
    client.orcidDismissal.findMany({
      where: { cwid: { in: cwids } },
      select: { cwid: true, orcid: true },
    }),
    client.scholar.findMany({
      where: { cwid: { in: cwids }, ...QUEUE_SCHOLAR_WHERE },
      select: {
        cwid: true,
        preferredName: true,
        fullName: true,
        postnominal: true,
        roleCategory: true,
      },
    }),
  ]);
  const dismissed = new Set(dismissals.map((d) => pairKey(d.cwid, d.orcid)));
  const alive = new Map(live.map((s) => [s.cwid, s]));
  for (const r of open) {
    const s = alive.get(r.cwid);
    if (dismissed.has(pairKey(r.cwid, r.orcid)) || !s) continue;
    out.set(r.orcid, [
      ...(out.get(r.orcid) ?? []),
      {
        cwid: r.cwid,
        changedAt: r.changedAt,
        shared: r.shared ?? 0,
        band: r.band,
        name: publishedName(s, r.cwid),
      },
    ]);
  }
  // Strongest first: the band, then the works they share with the record.
  for (const list of out.values())
    list.sort((a, b) => bandRank(a.band) - bandRank(b.band) || b.shared - a.shared);
  return out;
}

const latest = (dates: Array<Date | null>): Date | null =>
  dates.reduce<Date | null>((m, d) => (d && (!m || d > m) ? d : m), null);

/**
 * The Confirmed list: every scholar in the queue's population with an iD on
 * file, inside `scope`. `view: "recheck"` returns only the rows worth
 * rechecking (the default, a few hundred); `"all"` returns every row. The
 * counts cover every iD on file in scope either way.
 */
export async function loadOrcidConfirmed(
  client: Client,
  scope: OrcidQueueScope = ORCID_QUEUE_ALL,
  view: OrcidConfirmedListView = "recheck",
  opts: OrcidConfirmedOpts = {},
): Promise<OrcidConfirmedList> {
  const compare = opts.compare === true;
  const everyone = await client.scholar.findMany({
    where: { orcid: { not: null }, ...QUEUE_SCHOLAR_WHERE },
    select: {
      cwid: true,
      preferredName: true,
      fullName: true,
      postnominal: true,
      roleCategory: true,
      primaryDepartment: true,
      orcid: true,
      orcidConfirmMethod: true,
      orcidConfirmedAt: true,
      orcidConfirmedBy: true,
      orcidRecheckedAt: true,
    },
  });
  const reach = await scopedCwids(
    client,
    scope,
    everyone.map((s) => s.cwid),
  );
  const scholars = everyone.filter((s) => !reach || reach.has(s.cwid));
  const counts: OrcidConfirmedCounts = {
    total: scholars.length,
    worth: 0,
    how: Object.fromEntries(ORCID_CONFIRMED_HOW_GROUPS.map((g) => [g, 0])) as Record<
      (typeof ORCID_CONFIRMED_HOW_GROUPS)[number],
      number
    >,
  };
  if (scholars.length === 0) return { view, rows: [], counts };

  const cwids = scholars.map((s) => s.cwid);
  // iD → its holder among the scholars listed (one iD, one person).
  const heldBy = new Map(scholars.map((s) => [s.orcid!, s.cwid]));
  const [evidence, candidates, otherStrong, bulk, worksThen] = await Promise.all([
    loadOnFileEvidence(client),
    client.orcidCandidate.findMany({
      where: { cwid: { in: cwids } },
      select: { cwid: true, orcid: true, source: true, syncedAt: true, sourceDetail: true },
    }),
    loadOtherStrong(client, heldBy),
    loadBulkConfirmed(client),
    compare ? loadWorksThen(client) : new Map<string, number>(),
  ]);
  const sources = new Map<string, string[]>();
  const rowsOf = new Map<string, typeof candidates>();
  for (const c of candidates) {
    const k = pairKey(c.cwid, c.orcid);
    sources.set(k, [...(sources.get(k) ?? []), c.source]);
    rowsOf.set(k, [...(rowsOf.get(k) ?? []), c]);
  }
  // `ORCID_COMPARE_VIEW`: a row names a claimant, with the works they share,
  // only when the viewer may open them. One outside a unit administrator's
  // units is still a reason to recheck, and is named on the card alone.
  const claimReach =
    compare && reach
      ? await scopedCwids(client, scope, [
          ...new Set([...otherStrong.values()].flatMap((l) => l.map((o) => o.cwid))),
        ])
      : null;

  const rows: OrcidConfirmedRow[] = scholars.map((s) => {
    const orcid = s.orcid!;
    const k = pairKey(s.cwid, orcid);
    const e = evidence.get(k);
    const others = otherStrong.get(orcid) ?? [];
    const then = worksThen.get(k);
    const nameable = claimReach ? others.filter((o) => claimReach.has(o.cwid)) : others;
    const flag = flaggedSince(rowsOf.get(k) ?? [], s.orcidConfirmedAt);
    const reasons = recheckReasons(
      {
        band: e?.band ?? null,
        competitor: e?.competitor ?? false,
        nameOnly: e?.nameOnly ?? false,
        rpmRejected: e?.rpmRejected ?? 0,
        bylineContested: e?.bylineContested ?? false,
        sources: sources.get(k) ?? [],
        flagged: !!flag,
        otherStrong: others.length > 0,
        ...(compare
          ? {
              bylineRejected: e?.bylineRejected ?? 0,
              bylineOthers: e?.bylineOthers ?? false,
              worksTotal: e?.worksTotal ?? null,
              worksThen: then ?? null,
            }
          : {}),
      },
      compare,
    );
    const how = howOf(s.orcidConfirmMethod, bulk.has(k));
    // A flag made after Still correct opens the row again.
    const changed = latest([
      e?.changedAt ?? null,
      flag?.at ?? null,
      ...others.map((o) => o.changedAt),
    ]);
    const rechecked =
      recheckStands(s.orcidRecheckedAt, s.orcidConfirmedAt) &&
      !(changed && changed > s.orcidRecheckedAt);
    const worth =
      !isPersonConfirmedMethod(s.orcidConfirmMethod) && reasons.length > 0 && !rechecked;
    counts.how[howGroup(how)] += 1;
    if (worth) counts.worth += 1;
    return {
      cwid: s.cwid,
      name: publishedName(s, s.cwid),
      surname: (s.fullName ?? s.cwid).trim().split(/\s+/).pop()!.toLowerCase(),
      department: s.primaryDepartment ?? null,
      orcid,
      how,
      at: s.orcidConfirmedAt?.toISOString() ?? null,
      band: e && isOrcidQueueBand(e.band) ? e.band : null,
      competitor: e?.competitor ?? false,
      nameAgrees: e?.nameAgrees ?? true,
      reasons,
      rechecked,
      worth,
      ...(compare
        ? {
            by: confirmedByKey(s.cwid, how, s.orcidConfirmedBy),
            why: {
              ...((e?.rpmRejected || e?.bylineRejected)
                ? { rejected: e.rpmRejected || e.bylineRejected }
                : {}),
              ...(e ? { worksTotal: e.worksTotal } : {}),
              ...(then !== undefined ? { worksThen: then } : {}),
              ...(flag?.note ? { flagNote: flag.note } : {}),
              ...(nameable[0]
                ? {
                    other: {
                      name: nameable[0].name,
                      shared: nameable[0].shared,
                      more: nameable.length - 1,
                    },
                  }
                : {}),
            },
          }
        : {}),
    };
  });
  const shown = view === "all" ? rows : rows.filter((r) => r.worth);
  if (!compare) return { view, rows: shown, counts };
  // Who confirmed the iDs listed, by full name: one read for all of them.
  const by = [...new Set(shown.map((r) => r.by!))].filter(
    (c) => c !== ORCID_CONFIRMED_BY_AUTO && c !== ORCID_CONFIRMED_BY_PERSON,
  );
  const named =
    by.length === 0
      ? []
      : await client.scholar.findMany({
          where: { cwid: { in: by } },
          select: {
            cwid: true,
            preferredName: true,
            fullName: true,
            postnominal: true,
            roleCategory: true,
          },
        });
  const nameOf = new Map(named.map((s) => [s.cwid, publishedName(s, s.cwid)]));
  // Staff who confirm iDs usually have no scholar row: name them from the
  // Enterprise Directory. Whoever it does not know stays a CWID.
  const unnamed = by.filter((c) => !nameOf.has(c));
  if (opts.directory && unnamed.length > 0) {
    const ed = await opts.directory(unnamed);
    for (const c of unnamed) {
      const p = ed.get(c.toLowerCase());
      if (p) nameOf.set(c, p.name);
    }
  }
  return {
    view,
    rows: shown,
    counts,
    confirmers: Object.fromEntries(by.map((c) => [c, nameOf.get(c) ?? c])),
  };
}

/** A row's "Confirmed by": the person themselves, nobody at a keyboard (the
 *  ETL's verified email, a WCM Identity value, a confirm that kept no name),
 *  or the CWID of the librarian, unit administrator or proxy who did. */
function confirmedByKey(cwid: string, how: OrcidConfirmedHow, by: string | null): string {
  if (how === "self" || how === "authenticated" || by === cwid) return ORCID_CONFIRMED_BY_PERSON;
  if (how === "email_verified" || how === "identity" || !by || by === "ETL")
    return ORCID_CONFIRMED_BY_AUTO;
  return by;
}

type AuditRow = { action: string; after_values: unknown };

/** JSON columns come back parsed (MySQL) or as text (MariaDB's JSON alias). */
function asObject(v: unknown): Record<string, unknown> | null {
  let x = v;
  if (typeof x === "string") {
    try {
      x = JSON.parse(x);
    } catch {
      return null;
    }
  }
  return x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : null;
}

/**
 * The decision that put `orcid` on file for `cwid`, from its audit row: whether
 * it was a Bulk review confirm, and the evidence it was made on (`band` always
 * on a queue confirm; `evidence` on decisions made since it was recorded).
 * `then` is null when the row carries no band (the person's own confirm, the
 * ETL's email confirm, an Identity value). Never throws: an unreadable audit
 * table shows nothing.
 */
export async function loadConfirmDecision(
  client: Pick<PrismaClient, "$queryRaw">,
  cwid: string,
  orcid: string,
): Promise<{ bulk: boolean; then: OrcidEvidenceThen | null }> {
  try {
    const rows = await client.$queryRaw<AuditRow[]>`
      SELECT action, after_values
        FROM scholars_audit.manual_edit_audit
       WHERE target_entity_type = 'scholar'
         AND target_entity_id   = ${cwid}
         AND action IN ('orcid_librarian_confirm', 'orcid_email_autoconfirm', 'orcid_set')
       ORDER BY ts DESC, id DESC
       LIMIT 50`;
    for (const r of rows) {
      const after = asObject(r.after_values);
      if (!after || after.orcid !== orcid) continue;
      const evidence = asObject(after.evidence);
      const flag = (v: unknown) => (typeof v === "boolean" ? v : null);
      return {
        bulk: after.bulk === true,
        then: isOrcidQueueBand(after.band)
          ? {
              band: after.band,
              shared: typeof evidence?.shared === "number" ? evidence.shared : null,
              nameAgrees: flag(evidence?.nameAgrees),
              competitor: flag(evidence?.competitor),
              ...(typeof evidence?.worksTotal === "number"
                ? { worksTotal: evidence.worksTotal }
                : {}),
            }
          : null,
      };
    }
  } catch (err) {
    console.error(
      JSON.stringify({
        event: "orcid_confirmed_decision_audit_failed",
        error: err instanceof Error ? err.message : String(err),
      }),
    );
  }
  return { bulk: false, then: null };
}

/**
 * One scholar's card in the Confirmed view, or null when they have no iD on
 * file, are outside the queue's population, or are outside `scope` (the route
 * has already answered 403 for that; this is the second check). The queue's own
 * card shape with the iD on file as its one row, so the evidence renders with
 * the queue's components; no row when the iD is not scored yet.
 */
export async function loadOrcidConfirmedCard(
  client: Client,
  cwid: string,
  scope: OrcidQueueScope = ORCID_QUEUE_ALL,
  opts: OrcidConfirmedOpts = {},
): Promise<OrcidConfirmedCard | null> {
  const compare = opts.compare === true;
  if (!scope.all && !(await scopedCwids(client, scope, [cwid]))?.has(cwid)) return null;
  const me = await client.scholar.findUnique({
    where: { cwid },
    select: {
      ...SCHOLAR_SELECT,
      orcid: true,
      orcidConfirmMethod: true,
      orcidConfirmedAt: true,
      orcidConfirmedBy: true,
      orcidRecheckedAt: true,
      orcidRecheckedBy: true,
      status: true,
      deletedAt: true,
    },
  });
  if (!me || !me.orcid || !inQueuePopulation(me, EMPTY_ORCID_QUEUE_FILTER)) return null;
  const orcid = me.orcid;
  const [evidence, mine, candidates, dismissals, otherStrong, reciterTotal, orcidName, decision] =
    await Promise.all([
      client.orcidCandidateEvidence.findUnique({ where: { cwid_orcid: { cwid, orcid } } }),
      client.orcidCandidateEvidence.findMany({
        where: { ...OPEN_EVIDENCE, cwid },
        select: { orcid: true },
      }),
      client.orcidCandidate.findMany({
        where: { cwid, orcid },
        select: { source: true, sourceDetail: true, syncedAt: true },
      }),
      client.orcidDismissal.findMany({ where: { cwid }, orderBy: { dismissedAt: "desc" } }),
      loadOtherStrong(client, new Map([[orcid, cwid]]), orcid),
      client.publicationAuthor.count({ where: { cwid, isConfirmed: true } }),
      fetchOrcidName(orcid),
      loadConfirmDecision(client, cwid, orcid),
    ]);
  const others = otherStrong.get(orcid) ?? [];
  const detail = asDetail(evidence?.evidenceDetail);
  const bylineOthers =
    !!detail?.byline &&
    (detail.byline.otherHolders.length > 0 || detail.byline.otherIds.length > 0);
  const flag = flaggedSince(candidates, me.orcidConfirmedAt);
  const facts: OrcidRecheckFacts = {
    band: evidence?.band ?? null,
    competitor: evidence?.competitor ?? false,
    nameOnly: detail?.nameOnly === true,
    rpmRejected: detail?.rpmRejected ?? 0,
    bylineContested: (detail?.byline?.rejected ?? 0) > 0 || bylineOthers,
    sources: candidates.map((c) => c.source),
    flagged: !!flag,
    otherStrong: others.length > 0,
    ...(compare
      ? {
          bylineRejected: detail?.byline?.rejected ?? 0,
          bylineOthers,
          worksTotal: evidence?.worksTotal ?? null,
          worksThen: decision.then?.worksTotal ?? null,
        }
      : {}),
  };

  // `ORCID_COMPARE_VIEW`: the other claimants' own evidence rows for this iD.
  const otherRows = compare
    ? await client.orcidCandidateEvidence.findMany({
        where: { ...OPEN_EVIDENCE, orcid, cwid: { in: others.map((o) => o.cwid) } },
      })
    : [];

  // Everyone the card names: competitors, other claimants (and theirs), who
  // confirmed, who rechecked, who ruled an iD out.
  const people = new Set<string>([
    ...(evidence ? namedByEvidence(evidence) : []),
    ...others.map((o) => o.cwid),
    ...otherRows.flatMap(namedByEvidence),
    ...dismissals.flatMap((d) => (d.otherCwid ? [d.otherCwid] : [])),
  ]);
  const reach = await scopedCwids(client, scope, [...people]);
  for (const by of [me.orcidConfirmedBy, me.orcidRecheckedBy])
    if (by && by !== "ETL") people.add(by);
  for (const d of dismissals) if (d.dismissedBy) people.add(d.dismissedBy);
  const named = new Map(
    people.size === 0
      ? []
      : (
          await client.scholar.findMany({
            where: { cwid: { in: [...people] } },
            select: { ...SCHOLAR_SELECT, orcid: true },
          })
        ).map((s) => [s.cwid, s]),
  );

  // Staff who decide usually have no scholar row: name them from the
  // Enterprise Directory, as the list's "Confirmed by" facet does.
  const staff = [me.orcidConfirmedBy, me.orcidRecheckedBy, ...dismissals.map((d) => d.dismissedBy)].filter(
    (c): c is string => !!c && c !== "ETL" && !named.has(c),
  );
  const ed = opts.directory && staff.length > 0 ? await opts.directory(staff) : null;
  const staffName = (c: string) => ed?.get(c.toLowerCase())?.name ?? publishedName(named.get(c), c);

  // `ORCID_COMPARE_VIEW`: the claimants the viewer may see, as the card's
  // second column. One outside a unit administrator's units is left out; the
  // `other_strong` reason still counts them, unnamed.
  const fits = otherRows.filter((r) => !reach || reach.has(r.cwid));
  const [fitSources, fitTotals] = await Promise.all([
    fits.length === 0
      ? []
      : client.orcidCandidate.findMany({
          where: { cwid: { in: fits.map((r) => r.cwid) }, orcid },
          select: { cwid: true, source: true, sourceDetail: true },
        }),
    Promise.all(
      fits.map((r) => client.publicationAuthor.count({ where: { cwid: r.cwid, isConfirmed: true } })),
    ),
  ]);
  const alsoFits: OrcidAlsoFits[] = fits
    .map((r, i) => {
      const s = named.get(r.cwid);
      const mine = fitSources.filter((c) => c.cwid === r.cwid);
      return {
        cwid: r.cwid,
        name: publishedName(s, r.cwid),
        slug: s ? publicProfileSlug(s) : null,
        department: s?.primaryDepartment ?? null,
        reciterTotal: fitTotals[i]!,
        onFile: s?.orcid ?? null,
        row: evidenceQueueRow({
          cwid: r.cwid,
          orcid,
          band: "weak",
          state: s?.orcid ? "conflict" : "queue",
          onFile: s?.orcid ?? null,
          evidence: r,
          named,
          reach,
          sources: [
            ...new Set(mine.map((c) => c.source).filter(isOrcidCandidateSource)),
          ].sort() as OrcidCandidateSource[],
          sourceNote: mine.find((c) => c.source === "authorship_byline")?.sourceDetail ?? null,
        }),
      };
    })
    // As `others`: strongest first.
    .sort(
      (a, b) =>
        others.findIndex((o) => o.cwid === a.cwid) - others.findIndex((o) => o.cwid === b.cwid),
    );

  const reasons: OrcidRecheckReasonDetail[] = recheckReasons(facts, compare).map((code) =>
    code === "other_strong"
      ? {
          code,
          others: others.map((o) =>
            reach && !reach.has(o.cwid)
              ? { cwid: null, name: null, department: null, outOfScope: true as const }
              : {
                  cwid: o.cwid,
                  name: publishedName(named.get(o.cwid), o.cwid),
                  department: named.get(o.cwid)?.primaryDepartment ?? null,
                },
          ),
        }
      : code === "flagged" && flag?.note
        ? { code, note: flag.note }
        : { code },
  );
  const how = howOf(me.orcidConfirmMethod, decision.bulk);
  const by = me.orcidConfirmedBy ?? null;
  const changed = latest([
    evidence?.changedAt ?? null,
    flag?.at ?? null,
    ...others.map((o) => o.changedAt),
  ]);
  const stands = recheckStands(me.orcidRecheckedAt, me.orcidConfirmedAt);
  const dismissedIds = new Set(dismissals.map((d) => d.orcid));
  const liveSources = [
    ...new Set(candidates.map((c) => c.source).filter(isOrcidCandidateSource)),
  ].sort() as OrcidCandidateSource[];
  // No live candidate row: the sources recorded when the pair was scored.
  const scoredSources = (detail?.sources ?? []).filter(isOrcidCandidateSource);

  return {
    card: {
      cwid,
      slug: publicProfileSlug(me),
      name: publishedName(me, cwid),
      scholarNames: [...new Set([me.fullName, me.preferredName].filter((n): n is string => !!n))],
      title: me.primaryTitle ?? null,
      department: me.primaryDepartment ?? null,
      onFile: {
        orcid,
        how: (me.orcidConfirmMethod && ON_FILE_HOWS.includes(me.orcidConfirmMethod)
          ? me.orcidConfirmMethod
          : "identity") as OrcidOnFileHow,
        at: me.orcidConfirmedAt?.toISOString() ?? null,
        by,
        byName: by && by !== "ETL" ? staffName(by) : null,
        name: orcidName,
        ...onFileLock(me.orcidConfirmMethod, scope),
      },
      reciterTotal,
      candidates: evidence
        ? [
            evidenceQueueRow({
              cwid,
              orcid,
              band: "weak",
              state: "on_file",
              onFile: orcid,
              evidence,
              named,
              reach,
              sources: liveSources.length > 0 ? liveSources : scoredSources,
              sourceNote:
                candidates.find((c) => c.source === "authorship_byline")?.sourceDetail ?? null,
            }),
          ]
        : [],
      ruledOut: dismissals.map((d) => ({
        orcid: d.orcid,
        reason: (ORCID_DISMISS_REASONS as readonly string[]).includes(d.reason ?? "")
          ? (d.reason as OrcidDismissReason)
          : null,
        keptOrcid: d.keptOrcid,
        ...ruledOutOther(d.otherCwid, named, reach),
        by: d.dismissedBy,
        byName: d.dismissedBy ? staffName(d.dismissedBy) : null,
        at: d.dismissedAt.toISOString(),
      })),
    },
    how,
    readOnly: isPersonConfirmedMethod(me.orcidConfirmMethod),
    then: decision.then,
    scoredAt: evidence?.computedAt?.toISOString() ?? null,
    reasons,
    rechecked: stands && !(changed && changed > me.orcidRecheckedAt!),
    recheckedAt: stands ? me.orcidRecheckedAt!.toISOString() : null,
    recheckedBy: stands ? (me.orcidRecheckedBy ?? null) : null,
    recheckedByName:
      stands && me.orcidRecheckedBy
        ? staffName(me.orcidRecheckedBy)
        : null,
    openCandidates: mine.filter((r) => r.orcid !== orcid && !dismissedIds.has(r.orcid)).length,
    ...(compare ? { alsoFits } : {}),
  };
}

type RecheckMeta = Pick<
  WriteMeta,
  "actor" | "impersonatedCwid" | "requestId" | "ts" | "via" | "viaOther"
> & {
  /** `ORCID_COMPARE_VIEW`: the decision can be undone, so its audit row records
   *  what an Undo puts back and the time it is matched by. */
  undoable?: boolean;
  /** `moveOnFile`: this Remove is one half of a Move to that scholar. */
  movedTo?: string;
};

const iso = (d: Date | null) => d?.toISOString() ?? null;

/** The iD on file as the writer sees it; refuses a scholar that is gone, an iD
 *  that is no longer the one on file, and an iD the person confirmed. */
async function readRecheckable(tx: Tx, pair: { cwid: string; orcid: string }) {
  const held = await tx.scholar.findUnique({
    where: { cwid: pair.cwid },
    select: {
      orcid: true,
      orcidConfirmMethod: true,
      orcidConfirmedAt: true,
      orcidConfirmedBy: true,
      orcidRecheckedAt: true,
      orcidRecheckedBy: true,
    },
  });
  if (!held) throw new OrcidQueueRefused(404, "scholar_not_found");
  if (held.orcid !== pair.orcid) throw new OrcidQueueRefused(409, "state_changed");
  if (isPersonConfirmedMethod(held.orcidConfirmMethod))
    throw new OrcidQueueRefused(409, "confirmed_by_person");
  const evidence = await tx.orcidCandidateEvidence.findUnique({
    where: { cwid_orcid: { cwid: pair.cwid, orcid: pair.orcid } },
    select: { band: true },
  });
  return { held, band: evidence?.band ?? null };
}

/** "Still correct": stamp who rechecked the iD on file and when. Nothing else
 *  changes. The row leaves "Worth rechecking" until its evidence changes. */
export async function markStillCorrect(
  tx: Tx,
  pair: { cwid: string; orcid: string },
  meta: RecheckMeta,
): Promise<void> {
  const { held, band } = await readRecheckable(tx, pair);
  const { count } = await tx.scholar.updateMany({
    where: { cwid: pair.cwid, orcid: pair.orcid },
    data: { orcidRecheckedAt: meta.ts, orcidRecheckedBy: meta.actor },
  });
  if (count !== 1) throw new OrcidQueueRefused(409, "state_changed");
  await appendAuditRow(tx, {
    actorCwid: meta.actor,
    impersonatedCwid: meta.impersonatedCwid,
    targetEntityType: "scholar",
    targetEntityId: pair.cwid,
    action: "orcid_librarian_recheck",
    fieldsChanged: null,
    beforeValues: {
      orcid: pair.orcid,
      method: held.orcidConfirmMethod,
      rechecked_at: held.orcidRecheckedAt?.toISOString() ?? null,
      ...(meta.undoable ? { rechecked_by: held.orcidRecheckedBy } : {}),
    },
    afterValues: {
      orcid: pair.orcid,
      method: held.orcidConfirmMethod,
      band,
      still_correct: true,
      ...(meta.undoable ? { decided_at: meta.ts.toISOString() } : {}),
      ...viaAudit(meta),
    },
    ts: meta.ts,
    requestId: meta.requestId,
  });
}

/** "Remove: not this person": the scholar editor's Remove, made from the
 *  Confirmed view. The iD and its confirmation come off file and the pair gets a
 *  dismissal with reason `removed`, so no source offers it again. Returns the
 *  ORCID sign-in tokens to revoke after commit (none, in practice: a signed-in
 *  iD is the person's own and refused above). */
export async function removeOnFile(
  tx: Tx,
  pair: { cwid: string; orcid: string },
  meta: RecheckMeta,
): Promise<OrcidWriteResult> {
  const { held, band } = await readRecheckable(tx, pair);
  assertLibrarianFor(held.orcidConfirmMethod, meta);
  try {
    return await writeScholarOrcid(tx, {
      cwid: pair.cwid,
      orcid: null,
      actor: meta.actor,
      impersonatedCwid: meta.impersonatedCwid,
      requestId: meta.requestId,
      via: meta.via ?? null,
      expectHeld: pair.orcid,
      // A confirm by the person landing after the read above must win.
      expectMethod: held.orcidConfirmMethod,
      audit: {
        recheck_remove: true,
        method: held.orcidConfirmMethod,
        band,
        ...(meta.undoable ? { decided_at: meta.ts.toISOString() } : {}),
        ...(meta.movedTo ? { movedTo: meta.movedTo } : {}),
      },
      // What an Undo puts back; the dismissal is stamped with the same time.
      ...(meta.undoable
        ? {
            at: meta.ts,
            auditBefore: {
              method: held.orcidConfirmMethod,
              confirmed_by: held.orcidConfirmedBy,
              confirmed_at: iso(held.orcidConfirmedAt),
              rechecked_at: iso(held.orcidRecheckedAt),
              rechecked_by: held.orcidRecheckedBy,
            },
          }
        : {}),
    });
  } catch (err) {
    if (err instanceof OrcidWriteStale) throw new OrcidQueueRefused(409, "state_changed");
    throw err;
  }
}

/**
 * "Move to <the other scholar>" (`ORCID_COMPARE_VIEW`): Remove for this person
 * (`removeOnFile`), then the queue's confirm of the same iD for the other
 * (`confirmPair`), in the caller's ONE transaction. Nothing of either is
 * repeated here, so every refusal of the two applies, and a confirm refused
 * after the Remove throws and takes the Remove back with it.
 *
 * `to` is whatever the request named, so it is checked here, on the writer: a
 * live scholar in the queue's population with an open Strong (or Email
 * verified) evidence row for this iD, which is what makes someone an "Also
 * fits" scholar on the card (`loadOtherStrong`). Anyone else is 404
 * `other_not_claimant`. That they are inside the actor's scope is the route's
 * check (`queueWriteAccess`), as for this person. `confirmPair` then refuses an
 * iD on file for them (`other_on_file`: never a Replace), the iD ruled out for
 * them (`other_dismissed`), and an iD another record holds. A destination that
 * is this person's own Cornell record is refused before anything is written
 * (409 `other_linked_record`): their iD is kept on the CWID. Moving it from the
 * Cornell record to the CWID is allowed.
 *
 * Two audit rows, the Remove's (`orcid_set`, `movedTo`) and the confirm's
 * (`orcid_librarian_confirm`, `movedFrom`), with the same `decided_at`; the
 * Remove's keeps what an Undo puts back, as any undoable Remove does.
 */
export async function moveOnFile(
  tx: Tx,
  move: { cwid: string; orcid: string; to: string },
  meta: RecheckMeta,
): Promise<OrcidWriteResult> {
  const { cwid, orcid, to } = move;
  const them = await tx.scholar.findUnique({
    where: { cwid: to },
    select: { status: true, campus: true, deletedAt: true },
  });
  const theirs = await tx.orcidCandidateEvidence.findUnique({
    where: { cwid_orcid: { cwid: to, orcid } },
    select: { band: true, onFile: true },
  });
  if (
    to === cwid ||
    !them ||
    !inQueuePopulation(them, EMPTY_ORCID_QUEUE_FILTER) ||
    !theirs ||
    theirs.onFile ||
    !STRONG_BANDS.includes(theirs.band)
  )
    throw new OrcidQueueRefused(404, "other_not_claimant");
  // The same human's Cornell record: the iD stays on the CWID. The other way, from
  // the Cornell record to the CWID, is where it belongs (`linked-records.ts`).
  if ((await linkedNetids(tx, [to])).get(to) === cwid)
    throw new OrcidQueueRefused(409, "other_linked_record");
  const removed = await removeOnFile(tx, { cwid, orcid }, { ...meta, undoable: true, movedTo: to });
  try {
    await confirmPair(
      tx,
      { cwid: to, orcid },
      {
        actor: meta.actor,
        impersonatedCwid: meta.impersonatedCwid,
        requestId: meta.requestId,
        ts: meta.ts,
        // The unit that gives the actor THAT scholar: their method and audit row.
        via: meta.viaOther,
        movedFrom: cwid,
      },
    );
  } catch (err) {
    // The confirm's refusals, said of the other scholar.
    if (err instanceof OrcidQueueRefused) {
      if (err.code === "on_file_differs" || err.code === "already_on_file")
        throw new OrcidQueueRefused(409, "other_on_file");
      if (err.code === "dismissed") throw new OrcidQueueRefused(409, "other_dismissed");
      if (err.code === "not_in_queue") throw new OrcidQueueRefused(404, "other_not_claimant");
    }
    throw err;
  }
  return removed;
}

/** One of the actor's own On file decisions on a scholar, as its audit row has it. */
export type OnFileDecisionRow = {
  before: Record<string, unknown>;
  after: Record<string, unknown>;
};
export type OnFileDecisionKind = "still_correct" | "remove" | "move";

/**
 * The actor's own recent Still correct (`orcid_librarian_recheck`) or Remove
 * (`orcid_set`) audit rows for one scholar, latest first. Read on the READER:
 * the application's writer role has INSERT only on the audit table. Throws when
 * the table cannot be read; the route answers `write_failed`.
 */
export async function loadOnFileDecisions(
  client: Pick<PrismaClient, "$queryRaw">,
  cwid: string,
  actor: string,
  kind: OnFileDecisionKind,
): Promise<OnFileDecisionRow[]> {
  const action = kind === "still_correct" ? "orcid_librarian_recheck" : "orcid_set";
  const rows = await client.$queryRaw<Array<{ before_values: unknown; after_values: unknown }>>`
    SELECT before_values, after_values
      FROM scholars_audit.manual_edit_audit
     WHERE target_entity_type = 'scholar'
       AND target_entity_id   = ${cwid}
       AND actor_cwid         = ${actor}
       AND action             = ${action}
     ORDER BY ts DESC, id DESC
     LIMIT 20`;
  return rows.map((r) => ({
    before: asObject(r.before_values) ?? {},
    after: asObject(r.after_values) ?? {},
  }));
}

/** A value an audit row kept: a CWID or method (text or null), or a time. */
const kept = (v: unknown): v is string | null => v === null || typeof v === "string";
const keptDate = (v: unknown): Date | null | undefined =>
  v === null ? null : typeof v === "string" ? (asDate(v) ?? undefined) : undefined;

/**
 * Undo the actor's own Still correct or Remove on the On file tab, within
 * `ORCID_UNDO_WINDOW_MS`. `decisions`: `loadOnFileDecisions` for this scholar,
 * actor and kind. Every refusal of a Still correct or a Remove is thrown before
 * the first write; a Move's second half can refuse after its first, inside the
 * caller's one transaction, which then writes nothing.
 *
 *  - still_correct: the recheck stamp goes back to the one the decision
 *    replaced (its audit row's `before_values`), or to none when that row kept
 *    no earlier stamp. Refused unless the stamp on file is still this decision's.
 *  - remove: the iD goes back on file through `writeScholarOrcid` (`restore`)
 *    with the method, confirmer, confirmed-at date and recheck stamp Remove's
 *    audit row kept, and the dismissal Remove wrote is deleted. Refused when the
 *    person has an iD on file again (`on_file_now`), another record holds the
 *    iD (`held_by_other` / `on_linked_record`), or the row kept no values
 *    (`undo_unavailable`).
 *  - move (`to`): the Undo of `moveOnFile`, both halves or neither. The iD comes
 *    off the other scholar through `undoLibrarianDecision` (the queue's own Undo
 *    of a confirm: this actor's, method `librarian` or `unit_admin`, inside the
 *    window), only while it is there exactly as the Move put it; then the Remove
 *    is undone as above. `state_changed` when the other scholar's iD is not that
 *    (changed, removed, confirmed again, rechecked), or when the decision is not
 *    a Move to `to` (and a Move is never undone as a plain Remove). Two
 *    `orcid_librarian_undo` rows, one per person, each naming the other.
 * All: `not_your_decision` when the actor made no such decision, `undo_expired`
 * past the window, `state_changed` when anything was decided since, and
 * `undo_not_ready` when the reader does not have the decision's row yet (try
 * again). One `orcid_librarian_undo` audit row per person. Returns the ORCID sign-in
 * tokens to revoke after commit (none, in practice).
 */
export async function undoOnFileDecision(
  tx: Tx,
  item: { cwid: string; orcid: string; kind: OnFileDecisionKind; to?: string },
  decisions: readonly OnFileDecisionRow[],
  meta: RecheckMeta,
): Promise<OrcidWriteResult["dropped"]> {
  const { cwid, orcid } = item;
  const since = new Date(meta.ts.getTime() - ORCID_UNDO_WINDOW_MS);
  const held = await tx.scholar.findUnique({
    where: { cwid },
    select: {
      orcid: true,
      orcidConfirmMethod: true,
      orcidRecheckedAt: true,
      orcidRecheckedBy: true,
    },
  });
  if (!held) throw new OrcidQueueRefused(404, "scholar_not_found");
  const notMine = (rows: readonly OnFileDecisionRow[]) =>
    new OrcidQueueRefused(409, rows.length > 0 ? "state_changed" : "not_your_decision");
  /** The decision's own row, by its time; one written before rows kept a time
   *  only when it is the latest. */
  const rowAt = (rows: readonly OnFileDecisionRow[], at: Date) =>
    rows.find((r) => r.after.decided_at === at.toISOString()) ??
    (rows[0] && rows[0].after.decided_at === undefined ? rows[0] : null);

  if (item.kind === "still_correct") {
    const mine = decisions.filter((r) => r.after.orcid === orcid && r.after.still_correct === true);
    const at = held.orcidRecheckedAt;
    if (held.orcid !== orcid || held.orcidRecheckedBy !== meta.actor || !at) throw notMine(mine);
    if (at < since) throw new OrcidQueueRefused(409, "undo_expired");
    const row = rowAt(mine, at);
    if (!row) throw new OrcidQueueRefused(409, "undo_not_ready");
    // The stamp it replaced; a row that did not keep who made it restores none.
    const prevAt = keptDate(row.before.rechecked_at);
    const prevBy = row.before.rechecked_by;
    const prev =
      prevAt && typeof prevBy === "string"
        ? { orcidRecheckedAt: prevAt, orcidRecheckedBy: prevBy }
        : { orcidRecheckedAt: null, orcidRecheckedBy: null };
    const { count } = await tx.scholar.updateMany({
      where: { cwid, orcid, orcidRecheckedBy: meta.actor, orcidRecheckedAt: at },
      data: prev,
    });
    if (count !== 1) throw new OrcidQueueRefused(409, "state_changed");
    await appendAuditRow(tx, {
      actorCwid: meta.actor,
      impersonatedCwid: meta.impersonatedCwid,
      targetEntityType: "scholar",
      targetEntityId: cwid,
      action: "orcid_librarian_undo",
      fieldsChanged: null,
      beforeValues: {
        orcid,
        method: held.orcidConfirmMethod,
        rechecked_at: at.toISOString(),
        rechecked_by: meta.actor,
      },
      afterValues: {
        orcid,
        method: held.orcidConfirmMethod,
        undid: "still_correct",
        rechecked_at: iso(prev.orcidRecheckedAt),
        rechecked_by: prev.orcidRecheckedBy,
        ...viaAudit(meta),
      },
      ts: meta.ts,
      requestId: meta.requestId,
    });
    return [];
  }

  const mine = decisions.filter((r) => r.before.orcid === orcid && r.after.recheck_remove === true);
  if (held.orcid !== null) throw new OrcidQueueRefused(409, "on_file_now");
  const dismissal = await tx.orcidDismissal.findUnique({
    where: { cwid_orcid: { cwid, orcid } },
    select: { dismissedBy: true, dismissedAt: true, reason: true },
  });
  if (!dismissal || dismissal.dismissedBy !== meta.actor || dismissal.reason !== "removed")
    throw notMine(mine);
  if (dismissal.dismissedAt < since) throw new OrcidQueueRefused(409, "undo_expired");
  // Another iD confirmed and removed since: not the state Remove left.
  const later = await tx.orcidDismissal.count({
    where: { cwid, reason: "removed", dismissedAt: { gt: dismissal.dismissedAt } },
  });
  if (later > 0) throw new OrcidQueueRefused(409, "state_changed");
  const row = mine.find((r) => r.after.decided_at === dismissal.dismissedAt.toISOString());
  if (!row)
    throw new OrcidQueueRefused(
      409,
      // A Remove made before its row kept the values cannot be put back here.
      mine[0] && mine[0].after.decided_at === undefined ? "undo_unavailable" : "undo_not_ready",
    );
  const was = row.before;
  const confirmedAt = keptDate(was.confirmed_at);
  const recheckedAt = keptDate(was.rechecked_at);
  if (
    !kept(was.method) ||
    !kept(was.confirmed_by) ||
    !kept(was.rechecked_by) ||
    confirmedAt === undefined ||
    recheckedAt === undefined
  )
    throw new OrcidQueueRefused(409, "undo_unavailable");
  // A Move is undone as a Move, to the scholar it moved the iD to; a Remove as a Remove.
  const to = item.kind === "move" ? item.to : undefined;
  if (row.after.movedTo !== to) throw new OrcidQueueRefused(409, "state_changed");
  if (to) {
    // The other half first: the iD comes off the other scholar, only while it
    // is there exactly as the Move put it (its time, and not rechecked since).
    // Who confirmed it, how, and the window are `undoLibrarianDecision`'s checks.
    const theirs = await tx.scholar.findUnique({
      where: { cwid: to },
      select: { orcid: true, orcidConfirmedAt: true, orcidRecheckedAt: true },
    });
    if (
      !theirs ||
      theirs.orcid !== orcid ||
      theirs.orcidConfirmedAt?.getTime() !== dismissal.dismissedAt.getTime() ||
      theirs.orcidRecheckedAt
    )
      throw new OrcidQueueRefused(409, "state_changed");
    await undoLibrarianDecision(
      tx,
      { cwid: to, confirmed: orcid, dismissed: [] },
      {
        actor: meta.actor,
        impersonatedCwid: meta.impersonatedCwid,
        requestId: meta.requestId,
        ts: meta.ts,
        via: meta.viaOther,
        movedFrom: cwid,
      },
    );
  }
  await assertOrcidFree(tx, cwid, orcid);
  const restore = {
    method: was.method,
    confirmedBy: was.confirmed_by,
    confirmedAt,
    recheckedAt,
    recheckedBy: was.rechecked_by,
  };
  try {
    const { dropped } = await writeScholarOrcid(tx, {
      cwid,
      orcid,
      actor: meta.actor,
      impersonatedCwid: meta.impersonatedCwid,
      requestId: meta.requestId,
      via: meta.via ?? null,
      expectHeld: null,
      restore,
      at: meta.ts,
      action: "orcid_librarian_undo",
      audit: {
        undid: to ? "move" : "remove",
        ...(to ? { movedTo: to } : {}),
        method: restore.method,
        confirmed_by: restore.confirmedBy,
        confirmed_at: iso(confirmedAt),
        rechecked_at: iso(recheckedAt),
        rechecked_by: restore.recheckedBy,
        undismissed: [orcid],
      },
    });
    return dropped;
  } catch (err) {
    if (err instanceof OrcidWriteStale) throw new OrcidQueueRefused(409, "state_changed");
    throw err;
  }
}
