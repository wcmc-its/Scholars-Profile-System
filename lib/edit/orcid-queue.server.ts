/**
 * ORCID librarian queue — the loaders the page and the scholar route read,
 * and the writes the decide route makes (`app/api/edit/orcid-queue/*`).
 * Server-only: the client component imports the pure sibling
 * `orcid-queue.ts`. Every function takes the Prisma client (or the
 * transaction client) as a parameter. The page and routes gate first; the
 * loaders then take the viewer's `OrcidQueueScope` and return nothing outside
 * it, and the routes call `queueWriteAccess` / `scopedCwids` before any write.
 *
 * A confirm is the same write `POST /api/edit/orcid` makes (`scholar.orcid`,
 * `orcid_confirmed_at`, the pair's dismissal deleted) plus method `librarian`
 * (a superuser) or `unit_admin` (an org-unit administrator, `meta.via`) and
 * `orcid_confirmed_by` = the real person. A dismiss is an
 * `orcid_dismissal` row; on an iD the ETL email-confirmed it is also the Undo,
 * which clears `scholar.orcid` (the Remove write). Each runs inside the
 * caller's transaction with its audit row.
 *
 * v3 (Roadmap/orcid-queue-v3-redesign-plan.md, PR A): the page lists every
 * scholar in the queue as a summary (`loadOrcidQueue`, under the person and
 * source filter), and the selected scholar's card loads on its own
 * (`loadOrcidQueueCard`). The sample gate and bulk confirm are gone.
 */
import type { Prisma, PrismaClient } from "@/lib/generated/prisma/client";
import { loadEntitySuppressions } from "@/lib/api/manual-layer";
import { appendAuditRow } from "@/lib/edit/audit";
import { candidatesByPerson, linkedNetids } from "@/lib/edit/linked-records";
import { fundingScholarWhere } from "@/lib/edit/funding-filter";
import {
  MANUAL_DIVISION_SOURCE,
  decodeUnitValues,
  isCurrentCenterMembership,
  loadSelectedDivisionRosterCwids,
  personFilterWhere,
  unitCodes,
  utcToday,
} from "@/lib/edit/person-filter";
import { NO_COLLEGE, foldCollege } from "@/lib/institutions";
import {
  resolveEditableUnitViaUnitAdmin,
  scholarsEditableViaUnitAdmin,
  type CollegeUnit,
  type EditableUnit,
  type UnitScholarBatchLookup,
  type UnitScholarLookup,
} from "@/lib/edit/unit-scholar-authz";
import { formatPublishedName } from "@/lib/postnominal";
import { roleCategoryLabel } from "@/lib/role-display";

import {
  bulkBylinePapers,
  bulkRoutes,
  compareCandidates,
  EMPTY_ORCID_QUEUE_FILTER,
  isAuthorshipBylineOnly,
  isIthacaBulkSource,
  isOrcidCandidateSource,
  isReciterWorkStatus,
  ORCID_BULK_MIN_SHARED,
  ORCID_FLAG_SOURCE,
  ORCID_LOOKUP_SOURCE,
  ORCID_QUEUE_BANDS,
  ORCID_UNDO_WINDOW_MS,
  OUTSIDE_UNITS,
  type OrcidRuledOut,
  pairState,
  type OrcidCandidateSource,
  type OrcidBulkBlocker,
  type OrcidBulkRule,
  type OrcidBylineContests,
  type OrcidBylineDetail,
  isCompareCard,
  type OrcidCompareFacts,
  type OrcidEvidenceDetail,
  type OrcidIdentity,
  type OrcidDegreeDetail,
  type OrcidDegreePair,
  type OrcidRecordAffiliations,
  type OrcidTitleDetail,
  type OrcidOnFile,
  type OrcidOnFileHow,
  ORCID_DISMISS_REASONS,
  type OrcidDismissReason,
  type OrcidQueueBand,
  type OrcidQueueCard,
  type OrcidQueueData,
  type OrcidQueueFilter,
  type OrcidQueueRow,
  type OrcidQueueSummary,
  type OrcidQueueWork,
  type OrcidWorkStatusDetail,
} from "./orcid-queue";
import { publicProfileSlug } from "@/lib/eligibility";
import { isPersonConfirmedMethod } from "./orcid-confirmed";

type Client = Pick<
  PrismaClient,
  | "orcidCandidateEvidence"
  | "publicationAuthor"
  | "orcidDismissal"
  | "orcidPairSeen"
  | "scholar"
  | "scholarIdentityLink"
  | "orcidCandidate"
  | "division"
  | "divisionMembership"
  | "centerMembership"
  | "unitAdmin"
>;
/** The tables behind the compare card's facts (`loadCompareFacts`). */
type CompareClient = Pick<
  PrismaClient,
  | "appointment"
  | "education"
  | "profileAppointment"
  | "publication"
  | "publicationAuthor"
  | "orcidPairSeen"
  | "fieldOverride"
  | "suppression"
>;
/** The tables behind the identity drawer (`loadIdentity`). */
type IdentityClient = Pick<
  PrismaClient,
  | "scholar"
  | "appointment"
  | "education"
  | "training"
  | "topicAssignment"
  | "topic"
  | "grant"
  | "fieldOverride"
  | "suppression"
>;
type Tx = Prisma.TransactionClient;
type ReadClient = Client | Tx;

/**
 * Whose scholars a viewer may see and decide. A superuser: all of them. Anyone
 * else: the scholars `actor` reaches as Owner or Curator of one of their units
 * (`lib/edit/unit-scholar-authz.ts`, the one definition of that reach), which
 * is nobody for a viewer with no unit grant. `actor` on a read is the session's
 * cwid; on a write it is the REAL cwid (the routes refuse View as first).
 */
export type OrcidQueueScope = { all: true } | { all: false; actor: string };

export const ORCID_QUEUE_ALL: OrcidQueueScope = { all: true };

export function orcidQueueScope(
  session: { isSuperuser: boolean },
  actor: string,
): OrcidQueueScope {
  return session.isSuperuser ? ORCID_QUEUE_ALL : { all: false, actor };
}

/** The unit that lets a non-superuser decide a person: a profile-edit unit, or
 *  their college (ORCID-only reach). */
export type QueueVia = EditableUnit | CollegeUnit;

/** The scholars among `cwids` inside `scope`; null = no narrowing (a superuser). */
export async function scopedCwids(
  client: unknown,
  scope: OrcidQueueScope,
  cwids: readonly string[],
): Promise<Set<string> | null> {
  if (scope.all) return null;
  return scholarsEditableViaUnitAdmin(scope.actor, cwids, client as UnitScholarBatchLookup, {
    colleges: true,
  });
}

/**
 * May `scope` write to `cwid`? The write-path check: the forward resolver, so
 * `via` is the unit that confers the authority (recorded on the audit row and
 * as method `unit_admin`). A superuser passes with no `via`.
 */
export async function queueWriteAccess(
  client: unknown,
  scope: OrcidQueueScope,
  cwid: string,
): Promise<{ ok: true; via?: QueueVia } | { ok: false }> {
  if (scope.all) return { ok: true };
  const via = await resolveEditableUnitViaUnitAdmin(
    scope.actor,
    cwid,
    client as UnitScholarLookup,
    { colleges: true },
  );
  return via ? { ok: true, via } : { ok: false };
}

/** Step 6: an email auto-confirm (`email_verified`) is a librarian's to undo,
 *  replace or remove; a unit administrator (`meta.via`) is refused. */
export function assertLibrarianFor(method: string | null, meta: { via?: unknown }): void {
  if (meta.via && method === "email_verified") throw new OrcidQueueRefused(409, "librarian_only");
}

/** `OrcidOnFile.lockedTo`, as `confirmPair` / `removeOnFile` enforce it. */
export function onFileLock(
  method: string | null | undefined,
  scope: OrcidQueueScope,
): Pick<OrcidOnFile, "lockedTo"> {
  if (isPersonConfirmedMethod(method ?? null)) return { lockedTo: "person" };
  if (!scope.all && method === "email_verified") return { lockedTo: "librarian" };
  return {};
}

/** A refused write: the route maps it to `editError(status, code)`. */
export class OrcidQueueRefused extends Error {
  constructor(
    readonly status: 404 | 409,
    readonly code:
      | "not_in_queue"
      | "scholar_not_found"
      | "already_on_file"
      | "on_file_differs"
      | "on_file"
      | "dismissed"
      | "state_changed"
      | "other_not_in_queue"
      | "held_by_other"
      | "on_linked_record"
      // The row is a Cornell record whose person's iD is kept on their CWID.
      | "kept_on_cwid"
      | "not_bulk_eligible"
      | "undo_expired"
      | "confirmed_by_person"
      // An email auto-confirm, which only a librarian may undo, replace or remove.
      | "librarian_only"
      | "already_candidate"
      // Undo of an On file decision (`undoOnFileDecision`).
      | "not_your_decision"
      | "on_file_now"
      | "undo_unavailable"
      | "undo_not_ready"
      // Move to the other scholar (`moveOnFile`).
      | "other_not_claimant"
      | "other_on_file"
      | "other_linked_record"
      | "other_dismissed"
      // Step 7, Not in Scholars: another of the person's iDs is still open.
      | "competing",
    /** `not_bulk_eligible` only: the first floor check that failed. */
    readonly blocker?: OrcidBulkBlocker,
  ) {
    super(code);
  }
}

const pairKey = (cwid: string, orcid: string) => `${cwid}|${orcid}`;

/**
 * The evidence rows that are open candidates. A row scored for the iD on file
 * (`on_file`, written by etl/orcid-evidence with `ORCID_EVIDENCE_ON_FILE` on) is
 * evidence for the Confirmed view only (`orcid-confirmed.server.ts`): every
 * queue read filters with this, and every single-row read treats such a row as
 * absent (`openEvidence`), so it is never listed, counted, confirmed or ruled
 * out as a candidate, even after the iD it was scored for has left the file.
 */
export const OPEN_EVIDENCE = { onFile: false } as const;
const openEvidence = <T extends { onFile?: boolean }>(row: T | null): T | null =>
  row && row.onFile !== true ? row : null;

/** One scholar's on-file state read on the writer: `scholar.orcid` and every
 *  iD they dismissed. */
async function readOnFile(tx: Tx, cwid: string) {
  const held = await tx.scholar.findUnique({
    where: { cwid },
    select: { orcid: true, orcidConfirmMethod: true },
  });
  if (!held) throw new OrcidQueueRefused(404, "scholar_not_found");
  const dismissed = new Set(
    (await tx.orcidDismissal.findMany({ where: { cwid }, select: { orcid: true } })).map(
      (d) => d.orcid,
    ),
  );
  return { held, dismissed };
}

export function asWorks(v: unknown): OrcidQueueWork[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((w): w is Record<string, unknown> => !!w && typeof w === "object")
    .map((w) => ({
      title: typeof w.title === "string" ? w.title : null,
      year: typeof w.year === "number" ? w.year : null,
      doi: typeof w.doi === "string" ? w.doi : null,
      pmid: typeof w.pmid === "string" ? w.pmid : null,
      source: typeof w.source === "string" ? w.source : null,
      url: typeof w.url === "string" ? w.url : null,
      // v2.1: absent on rows an earlier run wrote; null = ReCiter not read.
      ...(w.status === null || isReciterWorkStatus(w.status) ? { status: w.status } : {}),
    }));
}

export const asStrings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];

/** An open pair: a candidate of an active scholar, not dismissed, not on file. */
type OpenPair = {
  cwid: string;
  orcid: string;
  band: OrcidQueueBand;
  shared: number;
  worksTotal: number;
  /** Works on the record not in the scholar's publications ("only on ORCID"). */
  newWorks: number;
  nameAgrees: boolean;
  competitor: boolean;
  instMatch: boolean;
  state: "queue" | "conflict";
  onFile: string | null;
};

/** Everything the queue rules read, in one pass: every evidence row, the open
 *  pairs (unfiltered), each pair's live sources, and which scholars the
 *  person filter keeps (null = no person filter). */
type QueueState = {
  open: OpenPair[];
  sources: Map<string, OrcidCandidateSource[]>;
  /** `cwid|orcid` → an authorship_byline row's `source_detail`. */
  notes: Map<string, string>;
  /** `cwid|orcid` → the note of a unit administrator's flag ("" = none). */
  flags: Map<string, string>;
  people: Set<string> | null;
  /** CWID → the person's linked Cornell NetID (`linkedNetids`). */
  netids: Map<string, string>;
  filter: OrcidQueueFilter;
};

/** The scholars among `cwids` the person filter keeps (`personFilterWhere`, the
 *  Prisma form `/edit` rosters use; a division also matches its hand-added
 *  roster). null when the filter has no person facet. */
async function matchPeople(
  client: ReadClient,
  cwids: string[],
  filter: OrcidQueueFilter,
): Promise<Set<string> | null> {
  const funding = fundingScholarWhere(filter.funding ?? "all");
  if (filter.types.length === 0 && filter.units.length === 0 && !funding) return null;
  if (cwids.length === 0) return new Set();
  const roster = await loadSelectedDivisionRosterCwids(client, filter.units);
  const centers = unitCodes(decodeUnitValues(filter.units), "center");
  const today = utcToday();
  const members =
    centers.length === 0
      ? []
      : (
          await client.centerMembership.findMany({
            where: { centerCode: { in: centers }, cwid: { in: cwids } },
            select: { cwid: true, startDate: true, endDate: true, membershipRoleKey: true },
          })
        )
          .filter((m) => isCurrentCenterMembership(m, today))
          .map((m) => m.cwid);
  const w = personFilterWhere({ types: filter.types, unitValues: filter.units }, members, roster);
  const rows = await client.scholar.findMany({
    where: {
      cwid: { in: cwids },
      ...(w.roleCategory ? { roleCategory: w.roleCategory } : {}),
      AND: [...(w.unit ? [w.unit] : []), ...(funding ? [funding] : [])],
    },
    select: { cwid: true },
  });
  return new Set(rows.map((r) => r.cwid));
}

/**
 * Who the queue curates: active WCM scholars and Cornell Ithaca rows (`status
 * 'external'`, Ithaca ORCID plan step 2). Ithaca rows only reach the queue once
 * etl/orcid-evidence scores them (ITHACA_ORCID_CURATION).
 */
export const QUEUE_SCHOLAR_WHERE = {
  deletedAt: null,
  OR: [{ status: "active" }, { status: "external", campus: "ithaca" }],
} satisfies Prisma.ScholarWhereInput;

export function inQueuePopulation(
  s: { status: string; campus: string; deletedAt: Date | null },
  filter: OrcidQueueFilter,
): boolean {
  if (s.deletedAt) return false;
  if (s.status !== "active" && !(s.status === "external" && s.campus === "ithaca")) return false;
  return filter.campuses.length === 0 || (filter.campuses as string[]).includes(s.campus);
}

/** `only`: one scholar's pairs (the card route) or several scholars' (the
 *  look-up), else every evidence row.
 *  `scope`: a pair of a scholar outside it is never open.
 *  A Cornell Ithaca row linked to an active WCM row has no open pairs: the person
 *  is in the queue once, under the CWID, with both rows' candidate sources. */
export async function loadQueueState(
  client: ReadClient,
  scope: OrcidQueueScope,
  filter: OrcidQueueFilter = EMPTY_ORCID_QUEUE_FILTER,
  only?: string | string[],
): Promise<QueueState> {
  const all = await client.orcidCandidateEvidence.findMany({
    where: {
      ...OPEN_EVIDENCE,
      ...(only ? { cwid: Array.isArray(only) ? { in: only } : only } : {}),
    },
    select: {
      cwid: true,
      orcid: true,
      band: true,
      shared: true,
      worksTotal: true,
      newWorks: true,
      nameAgrees: true,
      competitor: true,
      instMatch: true,
    },
  });
  const links = await linkedNetids(
    client,
    only === undefined ? undefined : Array.isArray(only) ? only : [only],
  );
  const cwids = [...new Set(all.map((r) => r.cwid))].filter((c) => !links.has(c));
  const shownIds = new Set(cwids);
  const netids = new Map(
    [...links].filter(([, cwid]) => shownIds.has(cwid)).map(([netid, cwid]) => [cwid, netid]),
  );
  // The linked NetIDs' rows are read too: their sources and dismissals.
  const withNetids = [...cwids, ...netids.values()];
  const [scholars, dismissals, stored, people, reach] = await Promise.all([
    cwids.length === 0
      ? Promise.resolve([])
      : client.scholar.findMany({
          where: { cwid: { in: cwids } },
          select: { cwid: true, orcid: true, status: true, campus: true, deletedAt: true },
        }),
    cwids.length === 0
      ? Promise.resolve([])
      : client.orcidDismissal.findMany({
          where: { cwid: { in: withNetids } },
          select: { cwid: true, orcid: true },
        }),
    cwids.length === 0
      ? Promise.resolve([])
      : client.orcidCandidate.findMany({
          where: { cwid: { in: withNetids } },
          select: { cwid: true, orcid: true, source: true, sourceDetail: true },
        }),
    matchPeople(client, cwids, filter),
    scopedCwids(client, scope, cwids),
  ]);
  const held = new Map(
    scholars
      .filter((s) => inQueuePopulation(s, filter) && (!reach || reach.has(s.cwid)))
      .map((s) => [s.cwid, s.orcid]),
  );
  const dismissed = new Set(dismissals.map((d) => pairKey(d.cwid, d.orcid)));
  const candidates = candidatesByPerson(stored, links, dismissed);
  const sources = new Map<string, OrcidCandidateSource[]>();
  const notes = new Map<string, string>();
  const flags = new Map<string, string>();
  for (const c of candidates) {
    const k = pairKey(c.cwid, c.orcid);
    if (c.source === "authorship_byline" && c.sourceDetail) notes.set(k, c.sourceDetail);
    if (c.source === ORCID_FLAG_SOURCE)
      flags.set(k, c.sourceDetail?.slice(c.sourceDetail.indexOf("|") + 1) ?? "");
    if (isOrcidCandidateSource(c.source) && !(sources.get(k) ?? []).includes(c.source))
      sources.set(k, [...(sources.get(k) ?? []), c.source]);
  }
  for (const [k, v] of sources) sources.set(k, [...v].sort());
  const open: OpenPair[] = [];
  for (const r of all) {
    if (!held.has(r.cwid)) continue;
    if (!(ORCID_QUEUE_BANDS as readonly string[]).includes(r.band)) continue;
    const onFile = held.get(r.cwid) ?? null;
    const state = pairState(r.orcid, onFile, dismissed.has(pairKey(r.cwid, r.orcid)));
    if (state !== "queue" && state !== "conflict") continue;
    open.push({
      cwid: r.cwid,
      orcid: r.orcid,
      band: r.band as OrcidQueueBand,
      shared: r.shared,
      worksTotal: r.worksTotal,
      newWorks: r.newWorks,
      nameAgrees: r.nameAgrees,
      competitor: r.competitor,
      instMatch: r.instMatch,
      state,
      onFile: state === "conflict" ? onFile : null,
    });
  }
  return { open, sources, notes, flags, people, netids, filter };
}

/** The pair passes the filter: its scholar the person facets, and (when
 *  sources are selected) one of its sources. */
function pairInFilter(st: QueueState, cwid: string, orcid: string): boolean {
  if (st.people && !st.people.has(cwid)) return false;
  if (st.filter.sources.length === 0) return true;
  const mine = st.sources.get(pairKey(cwid, orcid)) ?? [];
  return mine.some((x) => st.filter.sources.includes(x));
}

export type WriteMeta = {
  actor: string;
  impersonatedCwid: string | null;
  requestId: string | null;
  ts: Date;
  /** A dismissal made with a confirm of this iD (`dismissOthers`). */
  alongside?: string;
  /** v3: a dismissal made by "None of these". */
  noneOfThese?: boolean;
  /** v3 B2: with `alongside`, the others are the scholar's own duplicate
   *  ORCID records, retired (reason duplicate_retired) rather than not theirs. */
  retire?: boolean;
  /** v3 B2: the iD was confirmed for this other scholar (belongs_to_other). */
  otherCwid?: string;
  /** A bulk confirm: the rule the librarian set, recorded on each confirm. */
  bulkRule?: Record<string, number | boolean | string>;
  /** The actor is an org-unit administrator, not a superuser: the unit that
   *  gives them this scholar (`queueWriteAccess`). */
  via?: QueueVia;
  /** `decideSharedId` and `moveOnFile`: the unit that gives them the OTHER scholar. */
  viaOther?: QueueVia;
  /** `moveOnFile`: the confirm (or its Undo) is one half of a Move from this
   *  scholar. Recorded on the audit row, with the Move's time. */
  movedFrom?: string;
};

/** The audit values that mark a unit administrator's write (as `/api/edit/orcid`). */
export const viaAudit = (meta: Pick<WriteMeta, "via">) =>
  meta.via
    ? { edited_via: "unit_admin", via_unit_type: meta.via.kind, via_unit_code: meta.via.code }
    : {};

/** A recheck vouches for one iD: every write that changes or removes
 *  `scholar.orcid` clears who rechecked it and when. */
export const RECHECK_CLEARED = { orcidRecheckedAt: null, orcidRecheckedBy: null } as const;

/** `orcid_confirm_method` values a queue confirm writes; the actor's own can be undone. */
const QUEUE_CONFIRM_METHODS = ["librarian", "unit_admin"];

/** The `orcid_dismissal` who/why columns for a dismissal made with `meta`. */
function dismissalWhy(meta: WriteMeta) {
  if (meta.noneOfThese) return { reason: "none_of_these", keptOrcid: null, otherCwid: null };
  if (meta.otherCwid)
    return { reason: "belongs_to_other", keptOrcid: null, otherCwid: meta.otherCwid };
  if (meta.alongside)
    return {
      reason: meta.retire ? "duplicate_retired" : "other_confirmed",
      keptOrcid: meta.alongside,
      otherCwid: null,
    };
  return { reason: "not_this_person", keptOrcid: null, otherCwid: null };
}

/** Confirm one pair (method `librarian`, or `unit_admin` with `meta.via`). The pair must be in the evidence
 *  table and not dismissed (a librarian never overrides the scholar's own
 *  Remove or an earlier Not this person). "On file" is `scholar.orcid` alone (an
 *  `rpm_admin` or `identity` iD is a candidate). An iD already on file is refused; a
 *  DIFFERENT iD on file (a possible error) is replaced only with `replace`, and
 *  every replaced iD is dismissed. Optimistic: the update re-checks what was read. */
/**
 * One iD, one person: refuse an iD another live row, or another person's
 * `person_orcid` row, already holds. When the holder
 * is the same human's record on the other campus (report 22's `known` band: ED or
 * Cornell's directory asserts the CWID↔NetID pair), the code says so; the iD stays
 * where it is, on the WCM row (Ithaca ORCID plan). `except`: a holder this same
 * transaction is about to clear ("Belongs to X" on an auto-confirmed iD).
 * ponytail: read-then-write, no lock; two librarians confirming one iD on two rows
 * in the same instant can still both land. Add SELECT … FOR UPDATE if that happens.
 */
export async function assertOrcidFree(
  tx: Tx,
  cwid: string,
  orcid: string,
  except?: string,
): Promise<void> {
  const holders = (
    await tx.scholar.findMany({
      where: { orcid, deletedAt: null, cwid: { not: cwid } },
      select: { cwid: true },
    })
  ).filter((h) => h.cwid !== except);
  // Step 7: an iD confirmed for a person with no scholar row (`person_orcid`) is
  // held too. The same CWID is not another holder: an alum who came back.
  if (
    holders.length === 0 &&
    (await tx.personOrcid.count({ where: { orcid, cwid: { not: cwid } } })) > 0
  )
    throw new OrcidQueueRefused(409, "held_by_other");
  if (holders.length === 0) return;
  const linked = await linkedRecords(tx, [cwid, ...holders.map((h) => h.cwid)]);
  throw new OrcidQueueRefused(409, linked ? "on_linked_record" : "held_by_other");
}

/** Whether two of these rows are one human's records on the two campuses
 *  (`linkedNetids`, in either direction). */
export async function linkedRecords(tx: Tx, ids: string[]): Promise<boolean> {
  return [...(await linkedNetids(tx, ids))].some(
    ([netid, cwid]) => ids.includes(netid) && ids.includes(cwid),
  );
}

/**
 * The iD being confirmed for a CWID, when the person's own linked Cornell row holds
 * it: it comes off that row in the same transaction, with its own audit row, so the
 * person still has one iD in one place. No dismissal: the iD IS theirs. An iD the
 * person confirmed themselves stays put (`confirmed_by_person`).
 * Undo of the confirm does not put it back on the Cornell row: the person is then
 * undecided, in the queue under their CWID.
 */
async function takeFromCornellRow(
  tx: Tx,
  pair: { cwid: string; orcid: string },
  links: ReadonlyMap<string, string>,
  meta: WriteMeta,
): Promise<void> {
  const netids = [...links].filter(([, cwid]) => cwid === pair.cwid).map(([netid]) => netid);
  if (netids.length === 0) return;
  const holder = await tx.scholar.findFirst({
    where: { cwid: { in: netids }, orcid: pair.orcid, deletedAt: null },
    select: {
      cwid: true,
      orcidConfirmMethod: true,
      orcidConfirmedAt: true,
      orcidConfirmedBy: true,
    },
  });
  if (!holder) return;
  if (isPersonConfirmedMethod(holder.orcidConfirmMethod))
    throw new OrcidQueueRefused(409, "confirmed_by_person");
  const { count } = await tx.scholar.updateMany({
    where: {
      cwid: holder.cwid,
      orcid: pair.orcid,
      orcidConfirmMethod: holder.orcidConfirmMethod,
    },
    data: {
      orcid: null,
      orcidConfirmedAt: null,
      orcidConfirmMethod: null,
      orcidConfirmedBy: null,
      ...RECHECK_CLEARED,
    },
  });
  if (count !== 1) throw new OrcidQueueRefused(409, "state_changed");
  await appendAuditRow(tx, {
    actorCwid: meta.actor,
    impersonatedCwid: meta.impersonatedCwid,
    targetEntityType: "scholar",
    targetEntityId: holder.cwid,
    action: "orcid_set",
    fieldsChanged: ["orcid"],
    beforeValues: {
      orcid: pair.orcid,
      method: holder.orcidConfirmMethod,
      confirmed_by: holder.orcidConfirmedBy,
      confirmed_at: holder.orcidConfirmedAt?.toISOString() ?? null,
    },
    afterValues: { orcid: null, kept_on_cwid: pair.cwid, ...viaAudit(meta) },
    ts: meta.ts,
    requestId: meta.requestId,
  });
}

/** What a decision reads from `orcid_candidate_evidence`: the band and the scored facts. */
const DECISION_EVIDENCE_SELECT = {
  band: true,
  shared: true,
  worksTotal: true,
  newWorks: true,
  nameAgrees: true,
  competitor: true,
  instMatch: true,
  historyMatch: true,
  emailVerified: true,
  evidenceDetail: true,
} as const;
type DecisionEvidence = {
  band: string;
  shared: number;
  worksTotal: number;
  newWorks: number;
  nameAgrees: boolean;
  competitor: boolean;
  instMatch: boolean;
  historyMatch: boolean;
  emailVerified: boolean;
  evidenceDetail: unknown;
};

/** The evidence a decision was made on, for its audit row (`after_values.evidence`).
 *  The evidence table is full-replaced weekly and drops decided pairs, so this is
 *  the only copy later tuning can read. Counts and flags only: no paper lists, no
 *  names, no emails. `sources` is the pair's live `orcid_candidate` rows (one read).
 *  `bylinePapers` is left out when the row has no stored byline detail.
 *  `firstLook`: the row was the look-up's first look, not the weekly run's rating. */
async function evidenceSnapshot(
  tx: Tx,
  pair: { cwid: string; orcid: string },
  e: DecisionEvidence,
): Promise<Record<string, unknown>> {
  const candidates = await tx.orcidCandidate.findMany({
    where: { cwid: pair.cwid, orcid: pair.orcid },
    select: { source: true },
  });
  const byline = asByline((e.evidenceDetail as { byline?: unknown } | null)?.byline);
  return {
    shared: e.shared,
    worksTotal: e.worksTotal,
    newWorks: e.newWorks,
    nameAgrees: e.nameAgrees,
    competitor: e.competitor,
    instMatch: e.instMatch,
    historyMatch: e.historyMatch,
    emailVerified: e.emailVerified,
    sources: [...new Set(candidates.map((c) => c.source))].sort(),
    ...(byline ? { bylinePapers: bulkBylinePapers(byline) } : {}),
    ...(asDetail(e.evidenceDetail)?.firstLook ? { firstLook: true } : {}),
  };
}

export async function confirmPair(
  tx: Tx,
  pair: { cwid: string; orcid: string; replace?: boolean },
  meta: WriteMeta & { allowHolder?: string },
): Promise<void> {
  const evidence = openEvidence(
    await tx.orcidCandidateEvidence.findUnique({
      where: { cwid_orcid: { cwid: pair.cwid, orcid: pair.orcid } },
      select: { ...DECISION_EVIDENCE_SELECT, onFile: true },
    }),
  );
  if (!evidence) throw new OrcidQueueRefused(404, "not_in_queue");
  const links = await linkedNetids(tx, [pair.cwid]);
  if (links.has(pair.cwid)) throw new OrcidQueueRefused(409, "kept_on_cwid");
  const { held, dismissed } = await readOnFile(tx, pair.cwid);
  const onFile = held.orcid;
  if (onFile === pair.orcid) throw new OrcidQueueRefused(409, "already_on_file");
  if (dismissed.has(pair.orcid)) throw new OrcidQueueRefused(409, "dismissed");
  if (onFile !== null && !pair.replace) throw new OrcidQueueRefused(409, "on_file_differs");
  // Replace never overwrites an iD the person vouched for, for anyone (as Remove).
  if (onFile !== null && isPersonConfirmedMethod(held.orcidConfirmMethod))
    throw new OrcidQueueRefused(409, "confirmed_by_person");
  if (onFile !== null) assertLibrarianFor(held.orcidConfirmMethod, meta);
  await takeFromCornellRow(tx, pair, links, meta);
  await assertOrcidFree(tx, pair.cwid, pair.orcid, meta.allowHolder);
  const replaced = held.orcid !== null && held.orcid !== pair.orcid ? [held.orcid] : [];
  const method = meta.via ? "unit_admin" : "librarian";
  const { count } = await tx.scholar.updateMany({
    where: { cwid: pair.cwid, orcid: held.orcid },
    data: {
      orcid: pair.orcid,
      orcidConfirmedAt: meta.ts,
      orcidConfirmMethod: method,
      orcidConfirmedBy: meta.actor,
      ...RECHECK_CLEARED,
    },
  });
  if (count !== 1) throw new OrcidQueueRefused(409, "state_changed");
  // The /api/edit/orcid confirm write; a no-op here, since a dismissed pair is refused above.
  await tx.orcidDismissal.deleteMany({ where: { cwid: pair.cwid, orcid: pair.orcid } });
  for (const r of replaced) {
    await tx.orcidDismissal.upsert({
      where: { cwid_orcid: { cwid: pair.cwid, orcid: r } },
      create: {
        cwid: pair.cwid,
        orcid: r,
        dismissedBy: meta.actor,
        reason: "other_confirmed",
        keptOrcid: pair.orcid,
      },
      update: {},
    });
  }
  await appendAuditRow(tx, {
    actorCwid: meta.actor,
    impersonatedCwid: meta.impersonatedCwid,
    targetEntityType: "scholar",
    targetEntityId: pair.cwid,
    action: "orcid_librarian_confirm",
    fieldsChanged: ["orcid"],
    beforeValues: { orcid: held.orcid ?? onFile, method: held.orcidConfirmMethod },
    afterValues: {
      orcid: pair.orcid,
      method,
      band: evidence.band,
      evidence: await evidenceSnapshot(tx, pair, evidence),
      ...(replaced.length > 0 ? { dismissed: replaced } : {}),
      ...(meta.bulkRule ? { bulk: true, bulk_rule: meta.bulkRule } : {}),
      ...(meta.movedFrom
        ? { movedFrom: meta.movedFrom, decided_at: meta.ts.toISOString() }
        : {}),
      ...viaAudit(meta),
    },
    ts: meta.ts,
    requestId: meta.requestId,
  });
}

/** "Not this person": an `orcid_dismissal` row. On the iD on file it is the
 *  Undo of an email auto-confirm, which also clears `scholar.orcid` and its
 *  confirmation; any other iD on file is refused
 *  (that is Remove on /edit). */
export async function dismissPair(
  tx: Tx,
  pair: { cwid: string; orcid: string },
  meta: WriteMeta,
): Promise<{ undid: boolean }> {
  const { held } = await readOnFile(tx, pair.cwid);
  let undid = false;
  if (held.orcid === pair.orcid) {
    if (held.orcid !== pair.orcid || held.orcidConfirmMethod !== "email_verified")
      throw new OrcidQueueRefused(409, "on_file");
    assertLibrarianFor(held.orcidConfirmMethod, meta);
    const { count } = await tx.scholar.updateMany({
      where: { cwid: pair.cwid, orcid: pair.orcid },
      data: {
        orcid: null,
        orcidConfirmedAt: null,
        orcidConfirmMethod: null,
        orcidConfirmedBy: null,
        ...RECHECK_CLEARED,
      },
    });
    if (count !== 1) throw new OrcidQueueRefused(409, "state_changed");
    undid = true;
  }
  const evidence = await tx.orcidCandidateEvidence.findUnique({
    where: { cwid_orcid: { cwid: pair.cwid, orcid: pair.orcid } },
    select: DECISION_EVIDENCE_SELECT,
  });
  await tx.orcidDismissal.upsert({
    where: { cwid_orcid: { cwid: pair.cwid, orcid: pair.orcid } },
    create: { cwid: pair.cwid, orcid: pair.orcid, dismissedBy: meta.actor, ...dismissalWhy(meta) },
    update: {},
  });
  await appendAuditRow(tx, {
    actorCwid: meta.actor,
    impersonatedCwid: meta.impersonatedCwid,
    targetEntityType: "scholar",
    targetEntityId: pair.cwid,
    action: "orcid_librarian_dismiss",
    fieldsChanged: undid ? ["orcid"] : null,
    beforeValues: { orcid: held.orcid, method: held.orcidConfirmMethod },
    afterValues: {
      orcid: undid ? null : held.orcid,
      dismissed: [pair.orcid],
      band: evidence?.band ?? null,
      ...(evidence ? { evidence: await evidenceSnapshot(tx, pair, evidence) } : {}),
      ...(undid ? { undo_email_autoconfirm: true } : {}),
      ...(meta.alongside ? { with_confirm_of: meta.alongside } : {}),
      ...(meta.noneOfThese ? { none_of_these: true } : {}),
      ...(meta.retire && meta.alongside ? { duplicate_retired: true } : {}),
      ...(meta.otherCwid ? { belongs_to: meta.otherCwid } : {}),
      ...viaAudit(meta),
    },
    ts: meta.ts,
    requestId: meta.requestId,
  });
  return { undid };
}

/** v3 B2, an iD that is a candidate for two scholars. "Belongs to X"
 *  (`belongsTo`): confirm it for X (`confirmPair`, so X's pair must be queued
 *  and X must have no other iD on file) and rule it out here as
 *  belongs_to_other. "Not either": Not this person for both. The other
 *  scholar's pair must be in the evidence table (404 `other_not_in_queue`). */
export async function decideSharedId(
  tx: Tx,
  pair: { cwid: string; orcid: string },
  other: { cwid: string; belongs: boolean },
  meta: WriteMeta,
): Promise<{ undid: boolean }> {
  const theirs = openEvidence(
    await tx.orcidCandidateEvidence.findUnique({
      where: { cwid_orcid: { cwid: other.cwid, orcid: pair.orcid } },
      select: { band: true, onFile: true },
    }),
  );
  if (!theirs || other.cwid === pair.cwid) throw new OrcidQueueRefused(404, "other_not_in_queue");
  // The other scholar's rows carry the unit that gives the actor THAT scholar.
  const theirMeta = { ...meta, via: meta.viaOther };
  if (other.belongs) {
    // `pair.cwid` may hold the iD (an email auto-confirm); the dismiss below clears it.
    await confirmPair(
      tx,
      { cwid: other.cwid, orcid: pair.orcid },
      { ...theirMeta, allowHolder: pair.cwid },
    );
    return dismissPair(tx, pair, { ...meta, otherCwid: other.cwid });
  }
  await dismissPair(tx, { cwid: other.cwid, orcid: pair.orcid }, theirMeta);
  return dismissPair(tx, pair, meta);
}

/** v2 item 5: "Not this person" on the scholar's OTHER candidate iDs, in the
 *  same transaction as the decision on `decided` that precedes it: a confirm,
 *  or (v3, `meta.noneOfThese`) the first iD of "None of these". Each must be a candidate
 *  in the evidence table for this scholar (404 `other_not_in_queue`
 *  otherwise, which rolls the whole decision back); each gets its own
 *  dismissal and `orcid_librarian_dismiss` audit row (`dismissPair`). */
export async function dismissOthers(
  tx: Tx,
  cwid: string,
  decided: string,
  others: readonly string[],
  meta: WriteMeta,
): Promise<string[]> {
  const done: string[] = [];
  for (const orcid of [...new Set(others)].filter((o) => o !== decided)) {
    const evidence = openEvidence(
      await tx.orcidCandidateEvidence.findUnique({
        where: { cwid_orcid: { cwid, orcid } },
        select: { band: true, onFile: true },
      }),
    );
    if (!evidence) throw new OrcidQueueRefused(404, "other_not_in_queue");
    await dismissPair(
      tx,
      { cwid, orcid },
      meta.noneOfThese ? meta : { ...meta, alongside: decided },
    );
    done.push(orcid);
  }
  return done;
}

/**
 * The server's floor for a bulk confirm: whatever rule the librarian set in the
 * browser, a pair is only confirmed in bulk when it passes this. Common to both
 * campuses: nothing on file and no dismissal of any kind; Strong, the only open
 * candidate, no competitor (flag or lists), name agrees; an iD that no other
 * scholar holds or is a candidate for. Then per campus:
 *  - WCM (active): one of two routes (`bulkRoutes`): the ORCID record, i.e.
 *    `etl:bulk-confirm-strong`'s verified rule (etl/bulk-confirm-strong/sql/orcid.sql:
 *    >= 3 shared works and an institution match), or the bylines (the iD printed on
 *    2 or more of the scholar's accepted papers with nothing contesting it, in
 *    PubMed or Crossref, read from the stored `evidence_detail.byline`:
 *    `bulkBylinePapers`). Either way: a ReCiter read with
 *    zero rejected works, no rejected RPM pair.
 *  - Cornell Ithaca (external): a Cornell Affiliation Manager or web-page pair
 *    (`isIthacaBulkSource`), or an email-verified one. Ithaca rows
 *    have no SPS publications, so the work checks can't apply; their iDs are
 *    never pushed to Identity.
 * Anything else is refused (`not_bulk_eligible`) and stays in the queue.
 * `rule` loosens one WCM check, and only when the request says so:
 * `allowMultiple` takes the scholar's best open iD when they have several. A
 * name that does not agree is always refused.
 */
type BulkFloorRule = Pick<OrcidBulkRule, "allowMultiple">;
export async function assertBulkConfirmable(
  tx: Tx,
  pair: { cwid: string; orcid: string },
  rule: BulkFloorRule = {},
): Promise<void> {
  const refused = (await bulkConfirmableMany(tx, [pair], rule)).get(`${pair.cwid}|${pair.orcid}`);
  if (refused) throw refused;
}

/**
 * `assertBulkConfirmable` for many pairs in six queries instead of ~7 per pair
 * (Bulk review dry-runs ~3,000 pairs per page load). Same checks, same order,
 * same codes: `cwid|orcid` -> null (passes) or the refusal it would throw.
 */
export async function bulkConfirmableMany(
  tx: Tx,
  pairs: ReadonlyArray<{ cwid: string; orcid: string }>,
  rule: BulkFloorRule = {},
): Promise<Map<string, OrcidQueueRefused | null>> {
  const cwids = [...new Set(pairs.map((p) => p.cwid))];
  const orcids = [...new Set(pairs.map((p) => p.orcid))];
  const [evidence, scholars, dismissals, sameOrcid, holders, candidates] = await Promise.all([
    tx.orcidCandidateEvidence.findMany({
      where: { ...OPEN_EVIDENCE, cwid: { in: cwids } },
      select: {
        cwid: true,
        orcid: true,
        band: true,
        competitor: true,
        competitorCwids: true,
        competitorOrcids: true,
        nameAgrees: true,
        shared: true,
        instMatch: true,
        evidenceDetail: true,
      },
    }),
    tx.scholar.findMany({
      where: { cwid: { in: cwids } },
      select: { cwid: true, orcid: true, campus: true, status: true, deletedAt: true },
    }),
    tx.orcidDismissal.findMany({
      where: { cwid: { in: cwids } },
      select: { cwid: true, orcid: true },
    }),
    tx.orcidCandidateEvidence.findMany({
      where: { ...OPEN_EVIDENCE, orcid: { in: orcids } },
      select: { cwid: true, orcid: true },
    }),
    tx.scholar.findMany({ where: { orcid: { in: orcids } }, select: { orcid: true } }),
    tx.orcidCandidate.findMany({
      where: { cwid: { in: cwids }, orcid: { in: orcids } },
      select: { cwid: true, orcid: true, source: true, articlesRejected: true },
    }),
  ]);
  const group = <T>(rows: T[], key: (r: T) => string) => {
    const m = new Map<string, T[]>();
    for (const r of rows) m.set(key(r), [...(m.get(key(r)) ?? []), r]);
    return m;
  };
  const evidenceBy = group(evidence, (r) => r.cwid);
  const scholarBy = new Map(scholars.map((s) => [s.cwid, s]));
  const dismissedBy = group(dismissals, (r) => r.cwid);
  const sameOrcidBy = group(sameOrcid, (r) => r.orcid);
  const heldOrcids = new Set(holders.map((h) => h.orcid));
  const candidatesBy = group(candidates, (r) => `${r.cwid}|${r.orcid}`);
  const emptyList = (v: unknown) => !Array.isArray(v) || v.length === 0;
  // The list's order (`pairsByScholar`), so "best" is the iD Bulk review shows.
  const byBest = compareCandidates as (a: (typeof evidence)[0], b: (typeof evidence)[0]) => number;
  const notEligible = (blocker?: OrcidBulkBlocker) =>
    new OrcidQueueRefused(409, "not_bulk_eligible", blocker);

  const verdict = (pair: { cwid: string; orcid: string }): OrcidQueueRefused | null => {
    const scholar = scholarBy.get(pair.cwid);
    if (!scholar) return new OrcidQueueRefused(404, "scholar_not_found");
    const dismissed = new Set((dismissedBy.get(pair.cwid) ?? []).map((d) => d.orcid));
    const open = (evidenceBy.get(pair.cwid) ?? []).filter((r) => !dismissed.has(r.orcid));
    const mine = open.find((r) => r.orcid === pair.orcid);
    if (!mine) return new OrcidQueueRefused(404, "not_in_queue");
    const wcm = scholar.campus === "wcm" && scholar.status === "active";
    const ithaca = scholar.campus === "ithaca" && scholar.status === "external";
    if ((!wcm && !ithaca) || scholar.deletedAt) return notEligible();
    // Cornell Ithaca also takes an email-verified pair (the ORCID record lists the
    // scholar's verified email): Ithaca is never auto-confirmed, so without this its
    // strongest evidence could only be confirmed one at a time (Paul, 2026-11-23).
    const ithacaEmail = ithaca && mine.band === "email_verified";
    if (mine.band !== "strong" && !ithacaEmail) return notEligible("band");
    // A first look from the look-up is not the weekly run's rating: no other
    // scholar and no stored candidate was compared. One at a time until it is.
    if ((mine.evidenceDetail as { firstLook?: unknown } | null)?.firstLook === true)
      return notEligible("first_look");
    if (scholar.orcid !== null) return notEligible("on_file");
    if (dismissed.size > 0) return notEligible("decided");
    if (
      open.length !== 1 &&
      !(wcm && rule.allowMultiple && [...open].sort(byBest)[0]!.orcid === pair.orcid)
    )
      return notEligible("multiple");
    if (
      mine.competitor ||
      !emptyList(mine.competitorCwids) ||
      !emptyList(mine.competitorOrcids)
    )
      return notEligible("competitor");
    if (!mine.nameAgrees) return notEligible("name");
    if (wcm) {
      const detail = mine.evidenceDetail as {
        workStatus?: { reciterRead?: unknown; counts?: { rejected?: unknown } };
        byline?: unknown;
      } | null;
      const work = detail?.workStatus;
      const routes = bulkRoutes({
        shared: mine.shared,
        instMatch: mine.instMatch,
        bylinePapers: bulkBylinePapers(asByline(detail?.byline)),
      });
      if (!routes.record && !routes.byline)
        return notEligible(mine.shared < ORCID_BULK_MIN_SHARED ? "shared" : "institution");
      if (work?.reciterRead !== true) return notEligible("reciter_unread");
      if (Number(work.counts?.rejected ?? 0) !== 0) return notEligible("reciter_rejected");
    }
    const cands = candidatesBy.get(`${pair.cwid}|${pair.orcid}`) ?? [];
    if (
      (sameOrcidBy.get(pair.orcid) ?? []).some((r) => r.cwid !== pair.cwid) ||
      heldOrcids.has(pair.orcid)
    )
      return notEligible("other_scholar");
    if (cands.some((c) => c.articlesRejected > 0)) return notEligible("reciter_rejected");
    // No live candidate row (the nightly mirror withdrew it, or the pair was moved
    // off a merged iD): judge by the sources recorded when the pair was scored.
    const scored = (mine.evidenceDetail as { sources?: unknown } | null)?.sources;
    if (
      isAuthorshipBylineOnly(
        cands.length > 0 ? cands.map((c) => c.source) : Array.isArray(scored) ? scored : [],
      )
    )
      return notEligible("review_only");
    // A Strong Ithaca pair needs a bulk source; an email-verified one stands alone.
    if (ithaca && !ithacaEmail && !cands.some((c) => isIthacaBulkSource(c.source)))
      return notEligible("ithaca_source");
    return null;
  };
  return new Map(pairs.map((p) => [`${p.cwid}|${p.orcid}`, verdict(p)]));
}

/**
 * A first look ready to store: one ORCID record against one scholar, as the
 * look-up's person card rates it (`loadFirstLookEvidence`, which reads the
 * record itself; nothing here comes from the browser). `band` is the rating
 * with no rival record, `contested` the rating with one. `rivals`: the other
 * records read in the same request that share enough of the scholar's papers
 * to compete (`firstLookRivals`).
 */
export type OrcidFirstLookEvidence = {
  band: OrcidQueueBand;
  contested: OrcidQueueBand;
  instMatch: boolean;
  historyMatch: boolean;
  emailVerified: boolean;
  nameAgrees: boolean;
  shared: number;
  worksTotal: number;
  newWorks: number;
  newWorksSample: OrcidQueueWork[];
  recordModifiedAt: Date | null;
  detail: Pick<
    OrcidEvidenceDetail,
    "names" | "institutions" | "affiliations" | "institutionEmail" | "email" | "shared" | "worksDropped"
  >;
  rivals: Array<{ orcid: string; shared: number }>;
};

/**
 * "Send to the queue" from the look-up's person card: the pair becomes an open
 * candidate at once. One `orcid_candidate` row (source `librarian_lookup`; who
 * and when in `source_detail` and `synced_at`), the first look as the pair's
 * `orcid_candidate_evidence` row (marked `firstLook`), its `orcid_pair_seen`
 * row if it has none, and one audit row. The next weekly evidence run scores
 * the pair like any other and replaces the evidence row.
 *
 * Refused, with nothing written: the iD is on file for the scholar
 * (`already_on_file`), was ruled out for them (`dismissed`; Undo that first),
 * or is already an open candidate (`already_candidate`). A repeat of the same
 * add (the look-up's own candidate row and a first-look evidence row are
 * there) writes nothing and answers `already`.
 * ponytail: read-then-write, no lock. Two requests for one pair in the same
 * instant each write the rows once (their primary keys) and may each write an
 * audit row. The card sends one write at a time.
 */
export async function queueFromLookup(
  tx: Tx,
  pair: { cwid: string; orcid: string },
  look: OrcidFirstLookEvidence,
  meta: WriteMeta,
): Promise<{ already: boolean; band: OrcidQueueBand }> {
  const { held, dismissed } = await readOnFile(tx, pair.cwid);
  if (held.orcid === pair.orcid) throw new OrcidQueueRefused(409, "already_on_file");
  if (dismissed.has(pair.orcid)) throw new OrcidQueueRefused(409, "dismissed");
  const where = { cwid_orcid: { cwid: pair.cwid, orcid: pair.orcid } };
  const existing = openEvidence(
    await tx.orcidCandidateEvidence.findUnique({
      where,
      select: { band: true, onFile: true, evidenceDetail: true },
    }),
  );
  const candidates = await tx.orcidCandidate.findMany({
    where: { cwid: pair.cwid, orcid: pair.orcid },
    select: { source: true },
  });
  if (existing) {
    if (
      asDetail(existing.evidenceDetail)?.firstLook &&
      candidates.some((c) => c.source === ORCID_LOOKUP_SOURCE)
    )
      return { already: true, band: existing.band as OrcidQueueBand };
    throw new OrcidQueueRefused(409, "already_candidate");
  }
  // A record ruled out for this scholar is no rival, as on the card.
  const rivals = look.rivals.filter((r) => !dismissed.has(r.orcid));
  const competitor = rivals.length > 0;
  const band = competitor ? look.contested : look.band;
  const sources = [...new Set([...candidates.map((c) => c.source), ORCID_LOOKUP_SOURCE])].sort();
  const detail: OrcidEvidenceDetail = {
    ...look.detail,
    competitors: { cwids: [], orcids: rivals },
    sources,
    nameOnly: false,
    firstLook: true,
  };
  const facts = {
    instMatch: look.instMatch,
    historyMatch: look.historyMatch,
    emailVerified: look.emailVerified,
    nameAgrees: look.nameAgrees,
    shared: look.shared,
    competitor,
    worksTotal: look.worksTotal,
    newWorks: look.newWorks,
  };
  const row = {
    band,
    ...facts,
    competitorCwids: [],
    competitorOrcids: rivals.map((r) => r.orcid),
    newWorksSample: look.newWorksSample as unknown as Prisma.InputJsonValue,
    evidenceDetail: detail as unknown as Prisma.InputJsonValue,
    recordModifiedAt: look.recordModifiedAt,
    computedAt: meta.ts,
    onFile: false,
  };
  const key = { cwid: pair.cwid, orcid: pair.orcid, source: ORCID_LOOKUP_SOURCE };
  await tx.orcidCandidate.upsert({
    where: { cwid_orcid_source: key },
    create: { ...key, sourceDetail: meta.actor, syncedAt: meta.ts },
    update: { sourceDetail: meta.actor, syncedAt: meta.ts },
  });
  await tx.orcidCandidateEvidence.upsert({ where, create: { ...pair, ...row }, update: row });
  // Queue age: the first sighting only, as the weekly run writes it.
  await tx.orcidPairSeen.createMany({
    data: [{ ...pair, firstQueuedAt: meta.ts }],
    skipDuplicates: true,
  });
  await appendAuditRow(tx, {
    actorCwid: meta.actor,
    impersonatedCwid: meta.impersonatedCwid,
    targetEntityType: "scholar",
    targetEntityId: pair.cwid,
    action: "orcid_librarian_queue_add",
    fieldsChanged: null,
    beforeValues: { orcid: held.orcid, method: held.orcidConfirmMethod },
    afterValues: {
      orcid: held.orcid,
      queued: pair.orcid,
      source: ORCID_LOOKUP_SOURCE,
      band,
      first_look: true,
      evidence: { ...facts, sources },
      ...viaAudit(meta),
    },
    ts: meta.ts,
    requestId: meta.requestId,
  });
  return { already: false, band };
}

/**
 * "Flag for the library": a unit administrator asks the librarians to look at
 * an iD tied to someone outside their units. One `orcid_candidate` row for the
 * in-unit person (source `unit_admin_flag`, `source_detail` `<actor>|<note>`,
 * `synced_at` when) and one audit row; nothing is written for anyone else.
 * The librarians see it on the To review card's sources (a pair the weekly run
 * has not scored yet joins To review with its next run) and, for the iD on
 * file, as the On file reason `flagged`. Refused: the iD was ruled out for the
 * person (`dismissed`). A repeat by the same person updates the note and time.
 */
export async function flagForLibrary(
  tx: Tx,
  pair: { cwid: string; orcid: string; note: string | null },
  meta: WriteMeta,
): Promise<void> {
  const { held, dismissed } = await readOnFile(tx, pair.cwid);
  if (dismissed.has(pair.orcid)) throw new OrcidQueueRefused(409, "dismissed");
  const key = { cwid: pair.cwid, orcid: pair.orcid, source: ORCID_FLAG_SOURCE };
  // ponytail: one row per pair; a second administrator's flag replaces the first's.
  const sourceDetail = `${meta.actor}|${pair.note ?? ""}`;
  await tx.orcidCandidate.upsert({
    where: { cwid_orcid_source: key },
    create: { ...key, sourceDetail, syncedAt: meta.ts },
    update: { sourceDetail, syncedAt: meta.ts },
  });
  await appendAuditRow(tx, {
    actorCwid: meta.actor,
    impersonatedCwid: meta.impersonatedCwid,
    targetEntityType: "scholar",
    targetEntityId: pair.cwid,
    action: "orcid_unit_admin_flag",
    fieldsChanged: null,
    beforeValues: { orcid: held.orcid, method: held.orcidConfirmMethod },
    afterValues: {
      orcid: held.orcid,
      flagged: pair.orcid,
      note: pair.note,
      ...viaAudit(meta),
    },
    ts: meta.ts,
    requestId: meta.requestId,
  });
}

/**
 * "Confirm" on the look-up's person card: `queueFromLookup` when the pair is
 * not yet an open candidate, then `confirmPair`, in the caller's ONE
 * transaction. Nothing of either is repeated here, so every refusal of the two
 * applies, and a confirm refused after the send (a different iD on file, an iD
 * another scholar holds) throws and takes the send's rows back with it. Never a
 * Replace: a person with an iD on file is decided on the compare card.
 * `queued`: this call added the pair to the queue, so its Undo removes that too
 * (`undoLibrarianDecision` with both `confirmed` and `queued`).
 */
export async function confirmFromLookup(
  tx: Tx,
  pair: { cwid: string; orcid: string },
  look: OrcidFirstLookEvidence,
  meta: WriteMeta,
): Promise<{ queued: boolean }> {
  const candidate = openEvidence(
    await tx.orcidCandidateEvidence.findUnique({
      where: { cwid_orcid: { cwid: pair.cwid, orcid: pair.orcid } },
      select: { onFile: true },
    }),
  );
  if (!candidate) await queueFromLookup(tx, pair, look, meta);
  await confirmPair(tx, pair, meta);
  return { queued: !candidate };
}

/**
 * Undo the actor's own recent queue decision on one scholar, within
 * `ORCID_UNDO_WINDOW_MS`: clear the iD they confirmed (only a queue confirm,
 * method `librarian` or `unit_admin`, by this actor, still on file) and delete the dismissals they wrote
 * (only rows by this actor). The scholar is back where they were: undecided,
 * in the queue. A Replace is not undoable here (the replaced iD would not come
 * back on file), and an email auto-confirm Undo is not either; the client
 * offers neither. Nothing matching, or past the window, is a 409.
 *
 * `queued`: iDs the actor sent to the queue from the look-up (`queueFromLookup`).
 * Each loses exactly what that write added: its `librarian_lookup` candidate row
 * (only one this actor wrote), the evidence row when it is still the first look
 * (a row the weekly run has since written stays), and the `orcid_pair_seen` row
 * when it dates from the same write. Any other source's candidate row stays.
 */
export async function undoLibrarianDecision(
  tx: Tx,
  pair: {
    cwid: string;
    confirmed: string | null;
    dismissed: readonly string[];
    queued?: readonly string[];
    /** iDs the actor flagged for the library (`flagForLibrary`): the flag row goes. */
    flagged?: readonly string[];
  },
  meta: WriteMeta,
): Promise<void> {
  const since = new Date(meta.ts.getTime() - ORCID_UNDO_WINDOW_MS);
  const scholar = await tx.scholar.findUnique({
    where: { cwid: pair.cwid },
    select: {
      orcid: true,
      orcidConfirmMethod: true,
      orcidConfirmedBy: true,
      orcidConfirmedAt: true,
    },
  });
  if (!scholar) throw new OrcidQueueRefused(404, "scholar_not_found");
  if (pair.confirmed) {
    if (
      scholar.orcid !== pair.confirmed ||
      !QUEUE_CONFIRM_METHODS.includes(scholar.orcidConfirmMethod ?? "") ||
      scholar.orcidConfirmedBy !== meta.actor
    )
      throw new OrcidQueueRefused(409, "state_changed");
    if (!scholar.orcidConfirmedAt || scholar.orcidConfirmedAt < since)
      throw new OrcidQueueRefused(409, "undo_expired");
    const { count } = await tx.scholar.updateMany({
      where: {
        cwid: pair.cwid,
        orcid: pair.confirmed,
        orcidConfirmMethod: scholar.orcidConfirmMethod,
        orcidConfirmedBy: meta.actor,
      },
      data: {
        orcid: null,
        orcidConfirmedAt: null,
        orcidConfirmMethod: null,
        orcidConfirmedBy: null,
        ...RECHECK_CLEARED,
      },
    });
    if (count !== 1) throw new OrcidQueueRefused(409, "state_changed");
  }
  const ids = [...new Set(pair.dismissed)];
  if (ids.length > 0) {
    const mine = await tx.orcidDismissal.findMany({
      where: { cwid: pair.cwid, orcid: { in: ids }, dismissedBy: meta.actor },
      select: { orcid: true, dismissedAt: true },
    });
    if (mine.length !== ids.length) throw new OrcidQueueRefused(409, "state_changed");
    if (mine.some((d) => d.dismissedAt < since)) throw new OrcidQueueRefused(409, "undo_expired");
    await tx.orcidDismissal.deleteMany({
      where: { cwid: pair.cwid, orcid: { in: ids }, dismissedBy: meta.actor },
    });
  }
  const added = [...new Set(pair.queued ?? [])];
  if (added.length > 0) {
    const mine = {
      cwid: pair.cwid,
      orcid: { in: added },
      source: ORCID_LOOKUP_SOURCE,
      sourceDetail: meta.actor,
    };
    const rows = await tx.orcidCandidate.findMany({
      where: mine,
      select: { orcid: true, syncedAt: true },
    });
    if (rows.length !== added.length) throw new OrcidQueueRefused(409, "state_changed");
    if (rows.some((c) => c.syncedAt < since)) throw new OrcidQueueRefused(409, "undo_expired");
    await tx.orcidCandidate.deleteMany({ where: mine });
    for (const c of rows) {
      const at = { cwid: pair.cwid, orcid: c.orcid };
      const evidence = await tx.orcidCandidateEvidence.findUnique({
        where: { cwid_orcid: at },
        select: { evidenceDetail: true },
      });
      if (asDetail(evidence?.evidenceDetail)?.firstLook)
        await tx.orcidCandidateEvidence.deleteMany({ where: at });
      await tx.orcidPairSeen.deleteMany({ where: { ...at, firstQueuedAt: c.syncedAt } });
    }
  }
  const flagged = [...new Set(pair.flagged ?? [])];
  if (flagged.length > 0) {
    const mine = {
      cwid: pair.cwid,
      orcid: { in: flagged },
      source: ORCID_FLAG_SOURCE,
      sourceDetail: { startsWith: `${meta.actor}|` },
    };
    const rows = await tx.orcidCandidate.findMany({ where: mine, select: { syncedAt: true } });
    if (rows.length !== flagged.length) throw new OrcidQueueRefused(409, "state_changed");
    if (rows.some((c) => c.syncedAt < since)) throw new OrcidQueueRefused(409, "undo_expired");
    await tx.orcidCandidate.deleteMany({ where: mine });
  }
  await appendAuditRow(tx, {
    actorCwid: meta.actor,
    impersonatedCwid: meta.impersonatedCwid,
    targetEntityType: "scholar",
    targetEntityId: pair.cwid,
    action: "orcid_librarian_undo",
    fieldsChanged: pair.confirmed ? ["orcid"] : null,
    beforeValues: { orcid: scholar.orcid, method: scholar.orcidConfirmMethod },
    afterValues: {
      orcid: pair.confirmed ? null : scholar.orcid,
      ...(pair.confirmed ? { unconfirmed: pair.confirmed } : {}),
      ...(ids.length > 0 ? { undismissed: ids } : {}),
      ...(added.length > 0 ? { unqueued: added } : {}),
      ...(flagged.length > 0 ? { unflagged: flagged } : {}),
      ...(meta.movedFrom ? { undid: "move", movedFrom: meta.movedFrom } : {}),
      ...viaAudit(meta),
    },
    ts: meta.ts,
    requestId: meta.requestId,
  });
}

/** Bulk review's extra columns for pairs that passed the dry run: the name on
 *  the ORCID record (credit name, else given + family; null = not public),
 *  whether the record lists the scholar's email as verified, and whether Scholars
 *  holds any publication of theirs to compare the record's works with. Two queries. */
type BulkPairFacts = {
  orcidName: string | null;
  verifiedEmail: boolean;
  hasPublications: boolean;
};
export async function bulkPairFacts(
  client: ReadClient,
  pairs: Array<{ cwid: string; orcid: string }>,
): Promise<Map<string, BulkPairFacts>> {
  const out = new Map<string, BulkPairFacts>();
  if (pairs.length === 0) return out;
  const [rows, authors] = await Promise.all([
    client.orcidCandidateEvidence.findMany({
      where: { ...OPEN_EVIDENCE, OR: pairs.map((p) => ({ cwid: p.cwid, orcid: p.orcid })) },
      select: { cwid: true, orcid: true, evidenceDetail: true },
    }),
    client.publicationAuthor.groupBy({
      by: ["cwid"],
      where: { cwid: { in: pairs.map((p) => p.cwid) }, isConfirmed: true },
    }),
  ]);
  const withPublications = new Set(authors.map((a) => a.cwid));
  for (const r of rows) {
    const d = asDetail(r.evidenceDetail);
    const n = d?.names.orcid;
    const full = [n?.given, n?.family].filter(Boolean).join(" ").trim();
    out.set(pairKey(r.cwid, r.orcid), {
      orcidName: n?.credit?.trim() || full || null,
      verifiedEmail: !!d?.email,
      hasPublications: withPublications.has(r.cwid),
    });
  }
  return out;
}

/** The ETL's `evidence_detail`, or null (a v1 row, or a shape we do not know). */
export function asDetail(v: unknown): OrcidEvidenceDetail | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const d = v as Partial<OrcidEvidenceDetail>;
  if (!d.names || !Array.isArray(d.institutions) || !Array.isArray(d.shared)) return null;
  return {
    names: d.names,
    institutions: d.institutions,
    institutionEmail: d.institutionEmail ?? null,
    email: d.email ?? null,
    shared: d.shared,
    ...(asByline(d.byline) ? { byline: asByline(d.byline)! } : {}),
    competitors: {
      cwids: Array.isArray(d.competitors?.cwids) ? d.competitors.cwids : [],
      orcids: Array.isArray(d.competitors?.orcids) ? d.competitors.orcids : [],
    },
    sources: Array.isArray(d.sources) ? d.sources : [],
    worksDropped: typeof d.worksDropped === "number" ? d.worksDropped : 0,
    ...(asWorkStatus(d.workStatus) ? { workStatus: asWorkStatus(d.workStatus)! } : {}),
    ...(typeof d.nameOnly === "boolean" ? { nameOnly: d.nameOnly } : {}),
    ...(typeof d.rpmRejected === "number" && Number.isFinite(d.rpmRejected) && d.rpmRejected >= 0
      ? { rpmRejected: d.rpmRejected }
      : {}),
    ...(asTitles(d.titles) ? { titles: asTitles(d.titles)! } : {}),
    ...(typeof d.unitMatch === "string" && d.unitMatch ? { unitMatch: d.unitMatch } : {}),
    ...(typeof d.unitEntry?.department === "string" &&
    (d.unitEntry.kind === "employment" || d.unitEntry.kind === "education")
      ? { unitEntry: { kind: d.unitEntry.kind, department: d.unitEntry.department } }
      : {}),
    ...(d.netidFits === true ? { netidFits: true as const } : {}),
    ...(asAffiliations(d.affiliations) ? { affiliations: asAffiliations(d.affiliations)! } : {}),
    ...(asDegrees(d.degrees) ? { degrees: asDegrees(d.degrees)! } : {}),
    ...(typeof d.earlyWorks?.year === "number" &&
    (d.earlyWorks.before === "first_degree" || d.earlyWorks.before === "doctorate")
      ? { earlyWorks: { year: d.earlyWorks.year, before: d.earlyWorks.before } }
      : {}),
    ...(d.firstLook === true ? { firstLook: true as const } : {}),
  };
}

/** `evidence_detail.degrees`, or null when the row has none. */
function asDegrees(v: unknown): OrcidDegreeDetail | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const { match, conflict } = v as OrcidDegreeDetail;
  const ok = (p: OrcidDegreePair | undefined) => !!p?.orcid?.name && !!p.ours?.institution;
  return ok(match) || ok(conflict)
    ? { ...(ok(match) ? { match } : {}), ...(ok(conflict) ? { conflict } : {}) }
    : null;
}

/** `evidence_detail.affiliations`, or null on an earlier run's row. */
function asAffiliations(v: unknown): OrcidRecordAffiliations | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const a = v as Partial<OrcidRecordAffiliations>;
  if (!Array.isArray(a.entries)) return null;
  return {
    entries: a.entries,
    total: typeof a.total === "number" ? a.total : a.entries.length,
  };
}

/** `evidence_detail.titles`, or null on an earlier run's row. */
function asTitles(v: unknown): OrcidTitleDetail | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const t = v as { orcid?: Record<string, unknown>; ours?: Record<string, unknown>; result?: unknown };
  if (!t.orcid || typeof t.orcid !== "object" || !t.ours || typeof t.ours !== "object") return null;
  const str = (x: unknown) => (typeof x === "string" && x.trim() ? x : null);
  return {
    orcid: {
      title: str(t.orcid.title),
      department: str(t.orcid.department),
      organization: str(t.orcid.organization),
    },
    ours: { title: str(t.ours.title), department: str(t.ours.department) },
    result: t.result === "title_dept" || t.result === "title" ? t.result : null,
  };
}

/** `evidence_detail.byline`, or null on an earlier run's row. */
function asByline(v: unknown): OrcidBylineDetail | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const b = v as Partial<OrcidBylineDetail>;
  if (!Array.isArray(b.papers)) return null;
  const n = (x: unknown) => (typeof x === "number" && Number.isFinite(x) && x >= 0 ? x : 0);
  const contests = (c: Partial<OrcidBylineContests>): OrcidBylineContests => ({
    rejected: n(c.rejected),
    otherHolders: asStrings(c.otherHolders),
    otherIds: asStrings(c.otherIds),
  });
  const u = b.uncountedContests;
  return {
    papers: b.papers,
    total: n(b.total),
    ...(n(b.uncounted) > 0 ? { uncounted: n(b.uncounted) } : {}),
    ...(u && typeof u === "object" ? { uncountedContests: contests(u) } : {}),
    ...contests(b),
  };
}

/** `evidence_detail.workStatus` (v2.1), or null on an earlier run's row. */
function asWorkStatus(v: unknown): OrcidWorkStatusDetail | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const w = v as Record<string, unknown>;
  const n = (x: unknown) => (typeof x === "number" && Number.isFinite(x) && x >= 0 ? x : 0);
  const counts: OrcidWorkStatusDetail["counts"] = {};
  if (w.counts && typeof w.counts === "object")
    for (const [k, c] of Object.entries(w.counts as Record<string, unknown>))
      if (isReciterWorkStatus(k) && n(c) > 0) counts[k] = n(c);
  return {
    counts,
    unknown: n(w.unknown),
    reciterRead: w.reciterRead === true,
    acceptedInReciter: n(w.acceptedInReciter),
    resolvedByDoi: n(w.resolvedByDoi),
    resolvedByTitle: n(w.resolvedByTitle),
    pubmedUnknown: n(w.pubmedUnknown),
  };
}

type ScholarRow = {
  cwid: string;
  slug: string;
  preferredName: string;
  fullName: string;
  postnominal: string | null;
  roleCategory: string | null;
  primaryTitle: string | null;
  primaryDepartment: string | null;
  status?: string | null;
  deletedAt?: Date | null;
};

export const SCHOLAR_SELECT = {
  cwid: true,
  slug: true,
  preferredName: true,
  fullName: true,
  postnominal: true,
  roleCategory: true,
  primaryTitle: true,
  primaryDepartment: true,
  campus: true,
  status: true,
  deletedAt: true,
} as const;

/** `scholar` columns behind a summary's `unitValues`. */
const UNIT_SELECT = {
  deptCode: true,
  divCode: true,
  primaryOrgCode: true,
  collegeCode: true,
} as const;

/** `unit` filter values from the memberships the scholar row does not hold: the
 *  hand-added rosters of manual divisions and (`centers`) current center members.
 *  The rules of `resolveCandidateWhere`, read for the people listed. */
async function loadMemberUnits(
  client: Client,
  cwids: string[],
  centers: boolean,
): Promise<Map<string, string[]>> {
  const manual = await client.division.findMany({
    where: { source: MANUAL_DIVISION_SOURCE },
    select: { code: true },
  });
  const [divs, ctrs] = await Promise.all([
    manual.length > 0
      ? client.divisionMembership.findMany({
          where: { divisionCode: { in: manual.map((d) => d.code) }, cwid: { in: cwids } },
          select: { cwid: true, divisionCode: true },
        })
      : [],
    centers
      ? client.centerMembership.findMany({
          where: { cwid: { in: cwids } },
          select: {
            cwid: true,
            centerCode: true,
            startDate: true,
            endDate: true,
            membershipRoleKey: true,
          },
        })
      : [],
  ]);
  const out = new Map<string, string[]>();
  const add = (cwid: string, v: string) => out.set(cwid, [...(out.get(cwid) ?? []), v]);
  for (const d of divs) add(d.cwid, `div:${d.divisionCode}`);
  const today = utcToday();
  for (const c of ctrs) if (isCurrentCenterMembership(c, today)) add(c.cwid, `center:${c.centerCode}`);
  return out;
}

export const publishedName = (
  s: Pick<ScholarRow, "preferredName" | "fullName" | "postnominal" | "roleCategory"> | undefined,
  cwid: string,
) =>
  formatPublishedName(
    s?.preferredName ?? s?.fullName ?? cwid,
    s?.postnominal ?? null,
    s?.roleCategory ?? null,
  );

/** A scholar's pairs as the card and the list see them: their open pairs plus
 *  the iD the ETL email-confirmed (state `auto_confirmed`), best first. */
type CardPair = Pick<
  OpenPair,
  "orcid" | "band" | "shared" | "worksTotal" | "nameAgrees" | "competitor" | "onFile"
> & { state: OrcidQueueRow["state"]; newWorks?: number; instMatch?: boolean };

/** The candidate sources recorded when a pair was scored. */
const scoredSourcesOf = (evidenceDetail: unknown): OrcidCandidateSource[] =>
  (asDetail(evidenceDetail)?.sources ?? []).filter(isOrcidCandidateSource).sort();

function pairsByScholar(
  st: QueueState,
  auto: Awaited<ReturnType<typeof loadAutoConfirmed>>,
): Map<string, CardPair[]> {
  const byCwid = new Map<string, CardPair[]>();
  const add = (cwid: string, p: CardPair) => byCwid.set(cwid, [...(byCwid.get(cwid) ?? []), p]);
  for (const p of st.open) add(p.cwid, p);
  for (const a of auto) {
    if (!a.orcid) continue;
    const e = a.evidence;
    const k = pairKey(a.cwid, a.orcid);
    // `loadQueueState` reads the sources of scholars with an open pair only.
    if (e && !st.sources.has(k)) st.sources.set(k, scoredSourcesOf(e.evidenceDetail));
    add(a.cwid, {
      orcid: a.orcid,
      band: "email_verified",
      shared: e?.shared ?? 0,
      worksTotal: e?.worksTotal ?? 0,
      nameAgrees: e?.nameAgrees ?? false,
      competitor: e?.competitor ?? false,
      ...(e ? { newWorks: e.newWorks, instMatch: e.instMatch } : {}),
      state: "auto_confirmed",
      onFile: a.orcid,
    });
  }
  for (const ps of byCwid.values()) ps.sort(compareCandidates);
  return byCwid;
}

/** The best open suggestion per scholar: the pairs the queue would list, strongest
 *  first (`compareCandidates`), read through the queue's own rules (`loadQueueState`:
 *  dismissed pairs, the queue population and unscored bands are already out). Site-wide
 *  on purpose; the caller looks up only the people it was already allowed to list. */
export async function loadBestOpenSuggestions(
  client: Client,
): Promise<Map<string, { orcid: string; band: OrcidQueueBand }>> {
  const st = await loadQueueState(client, ORCID_QUEUE_ALL);
  const best = new Map<string, OpenPair>();
  for (const p of st.open) {
    const cur = best.get(p.cwid);
    if (!cur || compareCandidates(p, cur) < 0) best.set(p.cwid, p);
  }
  const out = new Map([...best].map(([cwid, p]) => [cwid, { orcid: p.orcid, band: p.band }]));
  // The person's Cornell row has no open pair of its own: the CWID's counts for it.
  for (const [cwid, netid] of st.netids) if (out.has(cwid)) out.set(netid, out.get(cwid)!);
  return out;
}

/** Scholars whose iD the ETL confirmed from a verified email, each with that iD's
 *  evidence row. The iD is on file, so its row is read by its key: `OPEN_EVIDENCE`
 *  leaves it out. */
async function loadAutoConfirmed(client: ReadClient, cwid?: string) {
  const held = await client.scholar.findMany({
    where: {
      ...(cwid ? { cwid } : {}),
      orcidConfirmMethod: "email_verified",
      orcid: { not: null },
      deletedAt: null,
      campus: "wcm",
    },
    select: { cwid: true, orcid: true },
  });
  if (held.length === 0) return [];
  const rows = await client.orcidCandidateEvidence.findMany({
    where: { cwid: { in: held.map((h) => h.cwid) } },
  });
  const evidence = new Map(rows.map((r) => [pairKey(r.cwid, r.orcid), r]));
  return held.map((h) => ({
    ...h,
    evidence: h.orcid ? evidence.get(pairKey(h.cwid, h.orcid)) : undefined,
  }));
}

/**
 * v3: every scholar in the queue under `filter`, as list summaries. A scholar
 * is in when any of their pairs passes the filter; their summary still carries
 * every pair, so the score and "Clearest winner" read the full set.
 * `bylines: false` skips the byline read (`evidence_detail`, the table's
 * heaviest column) for a caller that only counts scholars.
 */
export async function loadOrcidQueue(
  client: Client,
  filter: OrcidQueueFilter = EMPTY_ORCID_QUEUE_FILTER,
  {
    bylines = true,
    scope = ORCID_QUEUE_ALL,
  }: { bylines?: boolean; scope?: OrcidQueueScope } = {},
): Promise<OrcidQueueData> {
  const [st, allAutoConfirmed] = await Promise.all([
    loadQueueState(client, scope, filter),
    loadAutoConfirmed(client),
  ]);
  // Every scholar listed below comes from one of three sets, each cut to the
  // scope: open pairs (`loadQueueState`), email-confirmed rows (here), and
  // decided-only scholars (`outside`, further down).
  const autoReach = await scopedCwids(
    client,
    scope,
    allAutoConfirmed.map((a) => a.cwid),
  );
  const autoConfirmed = allAutoConfirmed.filter((a) => !autoReach || autoReach.has(a.cwid));
  const byCwid = pairsByScholar(
    st,
    autoConfirmed.filter((a) => !st.people || st.people.has(a.cwid)),
  );
  const inQueue: Array<[string, CardPair[]]> = [...byCwid].filter(([cwid, ps]) =>
    ps.some((p) => pairInFilter(st, cwid, p.orcid)),
  );
  // v3 B2: decisions (every dismissal, every librarian confirm), so a scholar
  // with nothing left open still lists under the Decision filter. And Bulk
  // review's byline route: the stored byline facts of the Strong pairs of the
  // scholars listed (not every Strong row in the table).
  const strongCwids = bylines
    ? inQueue.filter(([, ps]) => ps.some((p) => p.band === "strong")).map(([cwid]) => cwid)
    : [];
  const [dismissals, librarian, strong] = await Promise.all([
    client.orcidDismissal.findMany({
      select: { cwid: true, dismissedBy: true, dismissedAt: true },
    }),
    client.scholar.findMany({
      where: {
        orcidConfirmMethod: { in: QUEUE_CONFIRM_METHODS },
        orcid: { not: null },
        ...QUEUE_SCHOLAR_WHERE,
        ...(filter.campuses.length > 0 ? { campus: { in: filter.campuses } } : {}),
      },
      select: { cwid: true, orcidConfirmedAt: true },
    }),
    strongCwids.length > 0
      ? client.orcidCandidateEvidence.findMany({
          where: { ...OPEN_EVIDENCE, band: "strong", cwid: { in: strongCwids } },
          select: { cwid: true, orcid: true, evidenceDetail: true },
        })
      : [],
  ]);
  const bylinePapers = new Map(
    strong.map((r) => [
      pairKey(r.cwid, r.orcid),
      bulkBylinePapers(asByline((r.evidenceDetail as { byline?: unknown } | null)?.byline)),
    ]),
  );
  // A Strong pair with no live candidate row is judged by the sources recorded
  // when it was scored, so a withdrawn review-only match is not offered for bulk.
  const scoredSources = new Map(
    strong.map((r) => {
      const s = (r.evidenceDetail as { sources?: unknown } | null)?.sources;
      return [pairKey(r.cwid, r.orcid), Array.isArray(s) ? s.filter(isOrcidCandidateSource) : []];
    }),
  );
  const decided = new Map<
    string,
    { byScholar: boolean; byStaff: boolean; librarian: boolean; at: string | null }
  >();
  const mark = (cwid: string, at: Date | null, f: "byScholar" | "byStaff" | "librarian") => {
    const d = decided.get(cwid) ?? { byScholar: false, byStaff: false, librarian: false, at: null };
    const iso = at?.toISOString() ?? null;
    decided.set(cwid, { ...d, [f]: true, at: iso && (!d.at || iso > d.at) ? iso : d.at });
  };
  for (const d of dismissals)
    mark(d.cwid, d.dismissedAt, d.dismissedBy === d.cwid ? "byScholar" : "byStaff");
  for (const l of librarian) mark(l.cwid, l.orcidConfirmedAt, "librarian");
  // Decided-only scholars: active, in the person filter; a source filter keeps
  // none of them (they have no live candidate to match it).
  const outside = [...decided.keys()].filter((c) => !byCwid.has(c));
  const [activeOutside, peopleOutside, reachOutside] =
    outside.length === 0 || filter.sources.length > 0
      ? [[], null, null]
      : await Promise.all([
          client.scholar.findMany({
            where: {
              cwid: { in: outside },
              ...QUEUE_SCHOLAR_WHERE,
              ...(filter.campuses.length > 0 ? { campus: { in: filter.campuses } } : {}),
            },
            select: { cwid: true },
          }),
          matchPeople(client, outside, filter),
          scopedCwids(client, scope, outside),
        ]);
  const shown: Array<[string, CardPair[]]> = [
    ...inQueue,
    ...activeOutside
      .filter((s) => !peopleOutside || peopleOutside.has(s.cwid))
      .filter((s) => !reachOutside || reachOutside.has(s.cwid))
      .map((s): [string, CardPair[]] => [s.cwid, []]),
  ];
  const shownCwids = shown.map(([c]) => c);
  const [scholarRows, seenRows, memberUnits] =
    shown.length === 0
      ? [[], [], new Map<string, string[]>()]
      : await Promise.all([
          client.scholar.findMany({
            where: { cwid: { in: shownCwids } },
            select: { ...SCHOLAR_SELECT, ...UNIT_SELECT },
          }),
          client.orcidPairSeen.findMany({ where: { cwid: { in: shownCwids } } }),
          loadMemberUnits(client, shownCwids, !scope.all),
        ]);
  const scholars = new Map(scholarRows.map((s) => [s.cwid, s]));
  const seenAt = new Map(seenRows.map((r) => [pairKey(r.cwid, r.orcid), r.firstQueuedAt]));
  const summaries: OrcidQueueSummary[] = shown.map(([cwid, ps]) => {
    const s = scholars.get(cwid);
    const queued = ps
      .map((p) => seenAt.get(pairKey(cwid, p.orcid))?.toISOString())
      .filter((t): t is string => !!t)
      .sort();
    return {
      cwid,
      ...(st.netids.has(cwid) ? { netid: st.netids.get(cwid) } : {}),
      campus: s?.campus === "ithaca" ? "ithaca" : "wcm",
      name: publishedName(s, cwid),
      surname: (s?.fullName ?? cwid).trim().split(/\s+/).pop()!.toLowerCase(),
      department: s?.primaryDepartment ?? null,
      roleCategory: s?.roleCategory ?? null,
      unitValues: [
        ...new Set([
          ...(s?.deptCode ? [`dept:${s.deptCode}`] : []),
          ...(s?.divCode ? [`div:${s.divCode}`] : []),
          ...(s?.primaryOrgCode ? [`inst:${s.primaryOrgCode}`] : []),
          ...(s?.collegeCode
            ? [`college:${foldCollege(s.collegeCode)}`]
            : s?.campus === "ithaca"
              ? [`college:${NO_COLLEGE}`]
              : []),
          ...(memberUnits.get(cwid) ?? []),
        ]),
      ],
      candidates: ps.map(
        ({ orcid, band, shared, worksTotal, newWorks, nameAgrees, competitor, instMatch }) => ({
          orcid,
          band,
          shared,
          worksTotal,
          ...(newWorks !== undefined ? { newWorks } : {}),
          nameAgrees,
          competitor,
          sources:
            st.sources.get(pairKey(cwid, orcid)) ?? scoredSources.get(pairKey(cwid, orcid)) ?? [],
          ...(instMatch !== undefined ? { instMatch } : {}),
          ...(bylinePapers.get(pairKey(cwid, orcid))
            ? { bylinePapers: bylinePapers.get(pairKey(cwid, orcid)) }
            : {}),
        }),
      ),
      conflict: ps.some((p) => p.state === "conflict"),
      autoConfirmed: ps.some((p) => p.state === "auto_confirmed"),
      firstQueuedAt: queued[0] ?? null,
      lastQueuedAt: queued.at(-1) ?? null,
      decisions: decided.get(cwid) ?? null,
    };
  });
  return { summaries, filter, ...(scope.all ? {} : { scoped: true as const }) };
}

/** The public name on an ORCID record (credit name, else given + family), or
 *  null: private, or pub.orcid.org didn't answer in 3s. Never throws. The on-file
 *  iD has no evidence row (the ETL scores candidates only), so it's read live. */
export async function fetchOrcidName(orcid: string): Promise<string | null> {
  try {
    const res = await fetch(`https://pub.orcid.org/v3.0/${orcid}/personal-details`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return null;
    const n = (
      (await res.json()) as {
        name?: {
          "credit-name"?: { value?: string } | null;
          "given-names"?: { value?: string } | null;
          "family-name"?: { value?: string } | null;
        } | null;
      }
    ).name;
    const full = [n?.["given-names"]?.value, n?.["family-name"]?.value].filter(Boolean).join(" ");
    return n?.["credit-name"]?.value?.trim() || full.trim() || null;
  } catch {
    return null;
  }
}

/** Unassigned scholars (no decision yet), for the Queues menu pill. Memoized
 *  5 min like the Titles pill (a full queue load); null on failure, never throws.
 *  🔴 The SITE-WIDE count in a module-global memo: only for a superuser's pill
 *  (components/edit/console-shell.tsx). A unit administrator gets no pill. */
const ORCID_PENDING_TTL_MS = 5 * 60 * 1000;
let pendingMemo: { value: number; at: number } | null = null;
let pendingInFlight: Promise<number> | null = null;
export async function countOrcidQueueUnassigned(client: Client): Promise<number | null> {
  const now = Date.now();
  if (pendingMemo && now - pendingMemo.at < ORCID_PENDING_TTL_MS) return pendingMemo.value;
  const p = (pendingInFlight ??= loadOrcidQueue(client, undefined, { bylines: false }).then(
    (d) => d.summaries.filter((s) => !s.autoConfirmed && s.candidates.length > 0).length,
  ));
  try {
    const value = await p;
    pendingMemo = { value, at: now };
    return value;
  } catch (err) {
    console.error(
      JSON.stringify({
        event: "orcid_queue_pending_count_failed",
        error: err instanceof Error ? err.message : String(err),
      }),
    );
    return null;
  } finally {
    if (pendingInFlight === p) pendingInFlight = null;
  }
}

export const ON_FILE_HOWS: readonly string[] = [
  "self",
  "proxy",
  "librarian",
  "unit_admin",
  "email_verified",
  "authenticated",
];

/** The stored evidence columns a card row is built from. */
type EvidenceForRow = {
  band: string;
  instMatch: boolean;
  historyMatch: boolean;
  emailVerified: boolean;
  nameAgrees: boolean;
  shared: number;
  competitor: boolean;
  competitorCwids: unknown;
  competitorOrcids: unknown;
  worksTotal: number;
  newWorks: number;
  newWorksSample: unknown;
  evidenceDetail: unknown;
};

/** Every cwid an evidence row names: its competitors and the byline's other
 *  holders. What a loader passes to `scopedCwids` to build `reach`. */
export function namedByEvidence(e: {
  competitorCwids: unknown;
  evidenceDetail: unknown;
}): string[] {
  const b = asDetail(e.evidenceDetail)?.byline;
  return [
    ...asStrings(e.competitorCwids),
    ...(b?.otherHolders ?? []),
    ...(b?.uncountedContests?.otherHolders ?? []),
  ];
}

/** `detail` as a viewer with `reach` may see it: nobody outside it named, counts
 *  kept. Null `reach` (a superuser) = unchanged. */
function withinReach(
  detail: OrcidEvidenceDetail | null,
  reach: ReadonlySet<string> | null,
): OrcidEvidenceDetail | null {
  if (!detail || !reach) return detail;
  const lower = new Set([...reach].map((c) => c.toLowerCase()));
  const holders = (hs: string[]) => hs.map((h) => (lower.has(h.toLowerCase()) ? h : OUTSIDE_UNITS));
  const b = detail.byline;
  return {
    ...detail,
    competitors: {
      ...detail.competitors,
      cwids: detail.competitors.cwids.filter((c) => reach.has(c.cwid)),
    },
    ...(b
      ? {
          byline: {
            ...b,
            otherHolders: holders(b.otherHolders),
            ...(b.uncountedContests
              ? {
                  uncountedContests: {
                    ...b.uncountedContests,
                    otherHolders: holders(b.uncountedContests.otherHolders),
                  },
                }
              : {}),
          },
        }
      : {}),
  };
}

/** A ruled-out iD's other scholar (belongs_to_other), unnamed when outside `reach`. */
export function ruledOutOther(
  otherCwid: string | null,
  named: ReadonlyMap<string, ScholarRow>,
  reach: ReadonlySet<string> | null,
): Pick<OrcidRuledOut, "otherCwid" | "otherName" | "otherOutOfScope"> {
  if (!otherCwid) return { otherCwid: null, otherName: null };
  if (reach && !reach.has(otherCwid))
    return { otherCwid: null, otherName: null, otherOutOfScope: true };
  return { otherCwid, otherName: publishedName(named.get(otherCwid), otherCwid) };
}

/** One iD on a scholar's card, from its evidence row (absent = an email
 *  auto-confirmed iD the ETL has since stopped scoring). `named`: the people the
 *  row names, already loaded. `reach`: the viewer's scope over them (null = all).
 *  Shared by the queue's card and the Confirmed view's. */
export function evidenceQueueRow(a: {
  cwid: string;
  orcid: string;
  /** The band when there is no evidence row. */
  band: OrcidQueueBand;
  state: OrcidQueueRow["state"];
  onFile: string | null;
  evidence: EvidenceForRow | undefined;
  named: ReadonlyMap<string, ScholarRow>;
  reach: ReadonlySet<string> | null;
  sources: OrcidCandidateSource[];
  sourceNote: string | null;
  /** A unit administrator's flag on the pair: its note ("" = none). */
  flagNote?: string;
}): OrcidQueueRow {
  const d = a.evidence;
  const detail = withinReach(asDetail(d?.evidenceDetail), a.reach);
  const band = d?.band ?? a.band;
  const competitorShared = new Map(
    (asDetail(d?.evidenceDetail)?.competitors.cwids ?? []).map((c) => [c.cwid, c] as const),
  );
  const orcidShared = new Map(
    (detail?.competitors.orcids ?? []).map((o) => [o.orcid, o.shared] as const),
  );
  return {
    cwid: a.cwid,
    orcid: a.orcid,
    band: (ORCID_QUEUE_BANDS as readonly string[]).includes(band)
      ? (band as OrcidQueueBand)
      : "weak",
    state: a.state,
    instMatch: d?.instMatch ?? false,
    historyMatch: d?.historyMatch ?? false,
    emailVerified: d?.emailVerified ?? a.state === "auto_confirmed",
    nameAgrees: d?.nameAgrees ?? false,
    shared: d?.shared ?? 0,
    competitor: d?.competitor ?? false,
    competitors: asStrings(d?.competitorCwids).map((c) => ({
      ...(a.reach && !a.reach.has(c)
        ? { cwid: null, name: null, outOfScope: true as const }
        : { cwid: c, name: publishedName(a.named.get(c), c) }),
      // Read from the raw detail: `detail` has already dropped those out of reach.
      shared: competitorShared.get(c)?.shared ?? null,
      reason: competitorShared.get(c)?.reason ?? null,
    })),
    competitorOrcids: asStrings(d?.competitorOrcids).map((o) => ({
      orcid: o,
      shared: orcidShared.get(o) ?? null,
    })),
    worksTotal: d?.worksTotal ?? 0,
    newWorks: d?.newWorks ?? 0,
    newWorksSample: asWorks(d?.newWorksSample),
    sources: a.sources,
    sourceNote: a.sourceNote,
    ...(a.flagNote !== undefined ? { flagged: { note: a.flagNote || null } } : {}),
    detail,
    onFileOrcid: a.state === "queue" ? null : a.onFile,
    autoConfirmed: a.state === "auto_confirmed",
  };
}

/**
 * `ORCID_COMPARE_VIEW`: what Scholars holds about the scholar, for the compare
 * card's "What we know" column. Scholars' own tables only, about this scholar
 * only, and only what their profile already shows: hidden appointments are
 * left out, and education passes the profile's three gates (`hideEducation`
 * drops it, `hideEducationYears` drops the years, a suppressed entry drops).
 * The caller has already checked the scope.
 *
 * `ids`: every iD the card shows. `sharedPmids` is every shared paper the
 * evidence run stored for it, or null when its list is capped short of the
 * count: the confirmed ones among them are counted so the card can put them
 * over the scholar's confirmed publications. One read for all the iDs.
 */
async function loadCompareFacts(
  client: CompareClient,
  cwid: string,
  ids: Array<{
    orcid: string;
    computedAt: Date | null;
    sharedPmids: string[] | null;
    /** The iD on file: not in the queue, so it gets no queued date. */
    onFile?: boolean;
  }>,
): Promise<OrcidCompareFacts> {
  const pmids = [...new Set(ids.flatMap((i) => i.sharedPmids ?? []))];
  const [first, allEducation, external, years, seen, hides, confirmedRows] = await Promise.all([
    client.appointment.findFirst({
      where: {
        cwid,
        startDate: { not: null },
        // As the profile: `showOnProfile` gates only historical rows.
        OR: [{ source: { not: "ED-HISTORICAL" } }, { showOnProfile: true }],
      },
      orderBy: { startDate: "asc" },
      select: { startDate: true },
    }),
    client.education.findMany({
      where: { cwid },
      orderBy: [{ year: "asc" }, { degree: "asc" }],
      select: { degree: true, institution: true, year: true, externalId: true },
    }),
    client.profileAppointment.findMany({
      where: { cwid, category: "EXTERNAL", showOnProfile: true },
      orderBy: { sortOrder: "asc" },
      select: { organization: true },
    }),
    client.publication.aggregate({
      where: { authors: { some: { cwid, isConfirmed: true } } },
      _min: { year: true },
      _max: { year: true },
    }),
    client.orcidPairSeen.findMany({
      // `orcid_pair_seen` rows are never deleted: an iD on file that was once a
      // candidate still has one.
      where: { cwid, orcid: { in: ids.filter((i) => !i.onFile).map((i) => i.orcid) } },
      select: { orcid: true, firstQueuedAt: true },
    }),
    // Only a "true" row hides, as on the profile.
    client.fieldOverride.findMany({
      where: {
        entityType: "scholar",
        entityId: cwid,
        fieldName: { in: ["hideEducation", "hideEducationYears"] },
        value: "true",
      },
      select: { fieldName: true },
    }),
    pmids.length === 0
      ? []
      : client.publicationAuthor.findMany({
          where: { cwid, isConfirmed: true, pmid: { in: pmids } },
          select: { pmid: true },
        }),
  ]);
  const confirmed = new Set(confirmedRows.map((r) => r.pmid));
  const queued = new Map(seen.map((r) => [r.orcid, r.firstQueuedAt]));
  const hidden = new Set(hides.map((h) => h.fieldName));
  const suppressed = hidden.has("hideEducation")
    ? null
    : await loadEntitySuppressions(
        "education",
        allEducation.map((e) => e.externalId),
        client,
      );
  const education = suppressed
    ? allEducation
        .filter((e) => !suppressed.has(e.externalId))
        .map((e) => ({
          degree: e.degree,
          institution: e.institution,
          year: hidden.has("hideEducationYears") ? null : e.year,
        }))
    : [];
  const min = years._min.year;
  const max = years._max.year;
  return {
    since: first?.startDate?.getUTCFullYear() ?? null,
    earlier: [
      ...new Set([...education.map((e) => e.institution), ...external.map((a) => a.organization)]),
    ],
    degrees: education,
    pubYears: min !== null && max !== null ? [min, max] : null,
    ids: Object.fromEntries(
      ids.map((i) => [
        i.orcid,
        {
          sharedConfirmed:
            i.sharedPmids === null
              ? null
              : new Set(i.sharedPmids.filter((p) => confirmed.has(p))).size,
          firstQueuedAt: queued.get(i.orcid)?.toISOString() ?? null,
          scoredAt: i.computedAt?.toISOString() ?? null,
        },
      ]),
    ),
  };
}

/**
 * `ORCID_IDENTITY_DRAWER`: who the scholar is, for the identity drawer beside
 * the compare card. Degrees, earlier institutions and publishing years are
 * already in `facts`; this adds the rest. Appointments as the profile shows
 * them (every active row, a historical one only when `showOnProfile`, suppressions
 * dropped); training under the education
 * gates, as on the profile (`hideEducation` drops it, `hideEducationYears` the
 * years, a suppressed row drops). The caller has already checked the scope.
 */
export async function loadIdentity(client: IdentityClient, cwid: string): Promise<OrcidIdentity> {
  const now = new Date();
  const [me, appts, trainings, topics, activeGrants, hides, apptRead, eduRead] =
    await Promise.all([
      client.scholar.findUnique({
        where: { cwid },
        select: { preferredName: true, fullName: true, email: true, roleCategory: true },
      }),
      client.appointment.findMany({
        // As the profile: an active appointment always shows; `showOnProfile`
        // gates only the historical (`ED-HISTORICAL`) rows.
        where: { cwid, OR: [{ source: { not: "ED-HISTORICAL" } }, { showOnProfile: true }] },
        select: {
          title: true,
          organization: true,
          startDate: true,
          endDate: true,
          isPrimary: true,
          externalId: true,
        },
      }),
      client.training.findMany({
        where: { cwid },
        orderBy: [{ yearFrom: "asc" }],
        select: {
          type: true,
          institution: true,
          specialty: true,
          yearFrom: true,
          yearTo: true,
          externalId: true,
        },
      }),
      client.topicAssignment.findMany({
        where: { cwid },
        orderBy: { score: "desc" },
        take: 3,
        select: { topic: true },
      }),
      client.grant.count({ where: { cwid, endDate: { gte: now } } }),
      client.fieldOverride.findMany({
        where: {
          entityType: "scholar",
          entityId: cwid,
          fieldName: { in: ["hideEducation", "hideEducationYears"] },
          value: "true",
        },
        select: { fieldName: true },
      }),
      client.appointment.aggregate({ where: { cwid }, _max: { lastRefreshedAt: true } }),
      client.education.aggregate({ where: { cwid }, _max: { lastRefreshedAt: true } }),
    ]);
  const hidden = new Set(hides.map((h) => h.fieldName));
  const [suppressedAppts, suppressedTraining, labels] = await Promise.all([
    loadEntitySuppressions(
      "appointment",
      appts.map((a) => a.externalId),
      client,
    ),
    // Training rows hide under the `education` type, as on the profile.
    hidden.has("hideEducation")
      ? null
      : loadEntitySuppressions(
          "education",
          trainings.map((t) => t.externalId),
          client,
        ),
    topics.length === 0
      ? []
      : client.topic.findMany({
          where: { id: { in: topics.map((t) => t.topic) } },
          select: { id: true, label: true },
        }),
  ]);
  const label = new Map(labels.map((t) => [t.id, t.label]));
  const year = (d: Date | null) => d?.getUTCFullYear() ?? null;
  const hideYears = hidden.has("hideEducationYears");
  const read = [apptRead._max.lastRefreshedAt, eduRead._max.lastRefreshedAt]
    .filter((d): d is Date => !!d)
    .sort((a, b) => b.getTime() - a.getTime())[0];
  return {
    roleLabel: roleCategoryLabel(me?.roleCategory) || null,
    preferredName: me?.preferredName ?? "",
    fullName: me?.fullName ?? "",
    email: me?.email ?? null,
    appointments: appts
      .filter((a) => !suppressedAppts.has(a.externalId))
      // As the profile: an end date still ahead is an active appointment ("2015–").
      .map((a) => ({ ...a, endDate: a.endDate && a.endDate > now ? null : a.endDate }))
      .sort(
        (a, b) =>
          Number(a.endDate !== null) - Number(b.endDate !== null) ||
          Number(b.isPrimary) - Number(a.isPrimary) ||
          (b.startDate?.getTime() ?? 0) - (a.startDate?.getTime() ?? 0),
      )
      .map((a) => ({
        title: a.title,
        organization: a.organization,
        startYear: year(a.startDate),
        endYear: year(a.endDate),
        isPrimary: a.isPrimary,
      })),
    training: suppressedTraining
      ? trainings
          .filter((t) => !suppressedTraining.has(t.externalId))
          .map((t) => ({
            type: t.type,
            institution: t.institution,
            specialty: t.specialty,
            yearFrom: hideYears ? null : t.yearFrom,
            yearTo: hideYears ? null : t.yearTo,
          }))
      : [],
    topics: topics.map((t) => label.get(t.topic) ?? t.topic),
    activeGrants,
    identityChangedAt: read?.toISOString() ?? null,
  };
}

/**
 * v3: one scholar's card (every candidate iD, best first, with the ETL's
 * evidence, the iD on file and where it came from, and their publication
 * count), or null when the scholar has no open pair and no email-confirmed iD,
 * or is outside `scope` (the route has already refused that with a 403; this is
 * the second check). For a unit administrator each competitor outside their
 * units is `outOfScope` and unnamed (no name or cwid, anywhere in the card),
 * and nothing can be decided for them.
 */
export async function loadOrcidQueueCard(
  client: Client & CompareClient & IdentityClient,
  cwid: string,
  scope: OrcidQueueScope = ORCID_QUEUE_ALL,
  /** `compare` (`ORCID_COMPARE_VIEW`): also load `facts`, and the evidence row
   *  of the iD on file, for a card the compare view takes (`isCompareCard`).
   *  `identity` (`ORCID_IDENTITY_DRAWER`): on those same cards, also `identity`. */
  opts: { compare?: boolean; identity?: boolean } = {},
): Promise<OrcidQueueCard | null> {
  if (!scope.all && !(await scopedCwids(client, scope, [cwid]))?.has(cwid)) return null;
  const [st, autoConfirmed] = await Promise.all([
    loadQueueState(client, scope, EMPTY_ORCID_QUEUE_FILTER, cwid),
    loadAutoConfirmed(client, cwid),
  ]);
  const ps = pairsByScholar(st, autoConfirmed).get(cwid) ?? [];

  const onFileGuess = ps.find((p) => p.onFile)?.onFile ?? null;
  const [details, me, reciterTotal, onFileName, dismissals] = await Promise.all([
    client.orcidCandidateEvidence.findMany({ where: { ...OPEN_EVIDENCE, cwid } }),
    client.scholar.findUnique({
      where: { cwid },
      select: {
        ...SCHOLAR_SELECT,
        orcid: true,
        orcidConfirmMethod: true,
        orcidConfirmedAt: true,
        orcidConfirmedBy: true,
        status: true,
        campus: true,
        deletedAt: true,
      },
    }),
    client.publicationAuthor.count({ where: { cwid, isConfirmed: true } }),
    onFileGuess ? fetchOrcidName(onFileGuess) : Promise.resolve(null),
    client.orcidDismissal.findMany({ where: { cwid }, orderBy: { dismissedAt: "desc" } }),
  ]);
  // v3 B2: nothing open, but decided (a dismissal or a librarian confirm): a card
  // with no candidates, for the Decision filter's decided scholars.
  const decidedOnly =
    !!me &&
    inQueuePopulation(me, EMPTY_ORCID_QUEUE_FILTER) &&
    (dismissals.length > 0 ||
      (QUEUE_CONFIRM_METHODS.includes(me.orcidConfirmMethod ?? "") && !!me.orcid));
  if (ps.length === 0 && !decidedOnly) return null;
  const autoEvidence = autoConfirmed.flatMap((a) => (a.evidence ? [a.evidence] : []));
  const detailBy = new Map([...details, ...autoEvidence].map((d) => [d.orcid, d]));
  const onFileOrcid = ps.find((p) => p.onFile)?.onFile ?? me?.orcid ?? null;
  const compare = !!opts.compare && isCompareCard({ candidates: ps });
  // The compare card's on-file column: the iD's own evidence row, read by its
  // key and never by the `on_file` flag, which can lag a decision by a week.
  // Absent until the weekly run has scored the iD on file.
  const onFileEvidence =
    compare && onFileOrcid
      ? await client.orcidCandidateEvidence.findUnique({
          where: { cwid_orcid: { cwid, orcid: onFileOrcid } },
        })
      : null;
  const people = new Set<string>();
  for (const d of [...detailBy.values(), ...(onFileEvidence ? [onFileEvidence] : [])])
    for (const c of namedByEvidence(d)) people.add(c);
  for (const d of dismissals) if (d.otherCwid) people.add(d.otherCwid);
  const reach = await scopedCwids(client, scope, [...people]);
  if (me?.orcidConfirmedBy && me.orcidConfirmedBy !== "ETL") people.add(me.orcidConfirmedBy);
  for (const d of dismissals) if (d.dismissedBy) people.add(d.dismissedBy);
  const named = new Map(
    people.size === 0
      ? []
      : (
          await client.scholar.findMany({
            where: { cwid: { in: [...people] } },
            select: SCHOLAR_SELECT,
          })
        ).map((s) => [s.cwid, s]),
  );

  let onFile: OrcidOnFile | null = null;
  if (onFileOrcid) {
    const method = me?.orcidConfirmMethod;
    const how: OrcidOnFileHow =
      method && ON_FILE_HOWS.includes(method) ? (method as OrcidOnFileHow) : "identity";
    const by = me?.orcidConfirmedBy ?? null;
    onFile = {
      orcid: onFileOrcid,
      how,
      at: me?.orcidConfirmedAt?.toISOString() ?? null,
      by,
      byName: by && by !== "ETL" ? publishedName(named.get(by), by) : null,
      name: onFileOrcid === onFileGuess ? onFileName : await fetchOrcidName(onFileOrcid),
      ...onFileLock(method, scope),
    };
  }

  const candidates: OrcidQueueRow[] = ps.map((p) =>
    evidenceQueueRow({
      cwid,
      orcid: p.orcid,
      band: p.band,
      state: p.state,
      onFile: p.onFile,
      evidence: detailBy.get(p.orcid),
      named,
      reach,
      sources: st.sources.get(pairKey(cwid, p.orcid)) ?? [],
      sourceNote: st.notes.get(pairKey(cwid, p.orcid)) ?? null,
      flagNote: st.flags.get(pairKey(cwid, p.orcid)),
    }),
  );

  const onFileKey = onFileOrcid ? pairKey(cwid, onFileOrcid) : "";
  const liveSources = st.sources.get(onFileKey) ?? [];
  // Built as the candidates are, so a competitor outside a unit administrator's
  // units is flagged the same way.
  const onFileRow =
    onFileEvidence && onFileOrcid
      ? evidenceQueueRow({
          cwid,
          orcid: onFileOrcid,
          band: "weak",
          state: "on_file",
          onFile: onFileOrcid,
          evidence: onFileEvidence,
          named,
          reach,
          // No live candidate row: the sources recorded when the pair was scored.
          sources:
            liveSources.length > 0
              ? liveSources
              : scoredSourcesOf(onFileEvidence.evidenceDetail),
          sourceNote: st.notes.get(onFileKey) ?? null,
          flagNote: st.flags.get(onFileKey),
        })
      : undefined;

  const facts = compare
    ? await loadCompareFacts(
        client,
        cwid,
        [...candidates, ...(onFileRow ? [onFileRow] : [])].map((r) => {
          const stored = r.detail?.shared;
          return {
            orcid: r.orcid,
            ...(r === onFileRow ? { onFile: true } : {}),
            computedAt:
              (r === onFileRow ? onFileEvidence : detailBy.get(r.orcid))?.computedAt ?? null,
            sharedPmids: stored && stored.length === r.shared ? stored.map((p) => p.pmid) : null,
          };
        }),
      )
    : undefined;
  const identity = facts && opts.identity ? await loadIdentity(client, cwid) : undefined;

  return {
    ...(facts ? { facts } : {}),
    ...(identity ? { identity } : {}),
    ...(onFileRow ? { onFileRow } : {}),
    cwid,
    ...(st.netids.has(cwid) ? { netid: st.netids.get(cwid) } : {}),
    slug: me ? publicProfileSlug(me) : null,
    name: publishedName(me ?? undefined, cwid),
    scholarNames: [...new Set([me?.fullName, me?.preferredName].filter((n): n is string => !!n))],
    title: me?.primaryTitle ?? null,
    department: me?.primaryDepartment ?? null,
    onFile,
    reciterTotal,
    candidates,
    ruledOut: dismissals.map((d) => ({
      orcid: d.orcid,
      reason: (ORCID_DISMISS_REASONS as readonly string[]).includes(d.reason ?? "")
        ? (d.reason as OrcidDismissReason)
        : null,
      keptOrcid: d.keptOrcid,
      ...ruledOutOther(d.otherCwid, named, reach),
      by: d.dismissedBy,
      byName: d.dismissedBy ? publishedName(named.get(d.dismissedBy), d.dismissedBy) : null,
      at: d.dismissedAt.toISOString(),
    })),
  };
}
