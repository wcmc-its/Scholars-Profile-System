/**
 * ORCID iDs page, look-up: the loader `GET /api/edit/orcid-queue/lookup` reads.
 * Server-only and read-only; the client imports the pure sibling
 * `orcid-lookup.ts`. Nothing is fetched from ORCID: every fact is already stored.
 *
 * SCOPE. Every list of scholars is cut with `scopedCwids` (the queue's own
 * rule) BEFORE it is counted or capped, so a unit administrator's totals are
 * their own and a person outside their units is in no field of the response.
 * For a unit administrator the iD look-up also keeps to the queue's population
 * (`inQueuePopulation`), as the On file and To review routes do; only an
 * unscoped viewer is told of a holder whose profile is not active.
 * People not in Scholars are read only when `opts.nis` is set (an unscoped
 * viewer with the tab's flag on); otherwise the key is null.
 *
 * A name or CWID searches the population the To review and On file tabs list
 * (`QUEUE_SCHOLAR_WHERE`) and the Not in Scholars list. An iD is looked up in
 * `scholar.orcid`, the open evidence rows (through `loadQueueState`, so "open"
 * means exactly what the queue means), `orcid_dismissal` and
 * `person_orcid_candidate`.
 */
import { buildScholarNameClauses } from "@/lib/api/scholar-name-search";

import { linkedNetids } from "./linked-records";
import { ORCID_RECHECK_METHODS } from "./orcid-confirmed";
import {
  ORCID_LOOKUP_CAP,
  parseLookupQuery,
  type OrcidLookupDest,
  type OrcidLookupId,
  type OrcidLookupPeople,
  type OrcidLookupPerson,
  type OrcidLookupResult,
} from "./orcid-lookup";
import { notInScholarsWhoLine, ORCID_PERSON_BAND_LABEL, type OrcidNotInScholarsRow } from "./orcid-not-in-scholars";
import { loadOrcidNotInScholars } from "./orcid-not-in-scholars.server";
import {
  EMPTY_ORCID_QUEUE_FILTER,
  isNameOnly,
  ORCID_DISMISS_REASON_LABEL,
  tierLabel,
  type OrcidDismissReason,
} from "./orcid-queue";
import {
  inQueuePopulation,
  loadQueueState,
  OPEN_EVIDENCE,
  type OrcidQueueScope,
  publishedName,
  QUEUE_SCHOLAR_WHERE,
  SCHOLAR_SELECT,
  scopedCwids,
} from "./orcid-queue.server";

type Client = Parameters<typeof loadQueueState>[0] &
  Parameters<typeof loadOrcidNotInScholars>[0];

export type OrcidLookupOpts = {
  /** Offer people not in Scholars: an unscoped viewer, `ORCID_NOT_IN_SCHOLARS_VIEW` on. */
  nis: boolean;
  /** `ORCID_CONFIRMED_VIEW` is on: the On file tab exists to send people to. */
  onFileTab: boolean;
  /** `ORCID_COMPARE_VIEW`: the four-label evidence scale. */
  compare: boolean;
};

const plural = (n: number, one: string) => `${n.toLocaleString("en-US")} ${one}${n === 1 ? "" : "s"}`;
const day = (d: Date) =>
  d.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "America/New_York",
  });
const pairKey = (cwid: string, orcid: string) => `${cwid}|${orcid}`;

/** How the iD on file got there, in the status line's words. */
function howOnFile(method: string | null): string {
  if (method === null) return "from WCM Identity, not confirmed";
  // Entered by someone acting for the scholar: the On file card says the same.
  if (method === "proxy") return "confirmed by a proxy for the person";
  if (!ORCID_RECHECK_METHODS.includes(method)) return "confirmed by the person";
  return method === "librarian"
    ? "confirmed by a librarian"
    : method === "unit_admin"
      ? "confirmed by a unit administrator"
      : "confirmed from a verified email";
}

export const HOLDER_SELECT = {
  ...SCHOLAR_SELECT,
  orcid: true,
  orcidConfirmMethod: true,
  orcidConfirmedAt: true,
  status: true,
  deletedAt: true,
} as const;

/** One entry per person not in Scholars, by name. */
function nisPeople(rows: OrcidNotInScholarsRow[]): OrcidLookupPerson[] {
  const by = new Map<string, OrcidNotInScholarsRow[]>();
  for (const r of rows) by.set(r.cwid, [...(by.get(r.cwid) ?? []), r]);
  return [...by.values()]
    .map((g) => ({
      cwid: g[0]!.cwid,
      name: g[0]!.name,
      sub: notInScholarsWhoLine(g[0]!),
      // Step 7: a confirmed iD ends the search; ruled-out ones are not candidates.
      status: g.some((r) => r.decided?.kind === "confirmed")
        ? "iD on file (not in Scholars)"
        : plural(g.filter((r) => !r.decided).length, "name-only candidate"),
      dest: "nis" as const,
    }))
    .sort((a, b) => (a.name ?? "￿").localeCompare(b.name ?? "￿") || a.cwid.localeCompare(b.cwid));
}

async function lookupPeople(
  client: Client,
  scope: OrcidQueueScope,
  text: string,
  opts: OrcidLookupOpts,
): Promise<OrcidLookupPeople> {
  const [matched, nisList, links] = await Promise.all([
    // Ids only: the columns have no index, so this is a scan; the shown 25 are
    // hydrated below.
    client.scholar.findMany({
      where: { ...QUEUE_SCHOLAR_WHERE, AND: buildScholarNameClauses(text) },
      select: { cwid: true },
      orderBy: [{ preferredName: "asc" }, { cwid: "asc" }],
    }),
    opts.nis ? loadOrcidNotInScholars(client, { light: true }) : null,
    linkedNetids(client),
  ]);
  // Scope first, then count, then cap: the total is the viewer's own.
  const ids = matched.map((s) => s.cwid);
  const reach = await scopedCwids(client, scope, [
    ...new Set([...ids, ...ids.flatMap((c) => links.get(c) ?? [])]),
  ]);
  const reached = (c: string) => !reach || reach.has(c);
  // A NetID is answered with the person's CWID, where their iD is kept. A viewer who
  // does not reach the CWID sees the Cornell record, and that it is kept elsewhere.
  const mine = [
    ...new Set(
      ids.map((c) => {
        const cwid = links.get(c);
        return cwid && reached(cwid) ? cwid : c;
      }),
    ),
  ].filter(reached);
  const netidOf = new Map([...links].map(([netid, cwid]) => [cwid, netid]));
  const shown = mine.slice(0, ORCID_LOOKUP_CAP);

  const [scholars, st, dismissals] =
    shown.length === 0
      ? [[], null, []]
      : await Promise.all([
          client.scholar.findMany({ where: { cwid: { in: shown } }, select: HOLDER_SELECT }),
          loadQueueState(client, scope, EMPTY_ORCID_QUEUE_FILTER, shown),
          client.orcidDismissal.findMany({
            where: { cwid: { in: shown } },
            select: { cwid: true, orcid: true },
          }),
        ]);
  const scholarOf = new Map(scholars.map((s) => [s.cwid, s]));
  const rows = shown.flatMap((cwid): OrcidLookupPerson[] => {
    const s = scholarOf.get(cwid);
    if (!s) return [];
    const open = (st?.open ?? []).filter((p) => p.cwid === cwid);
    const ruledOut = dismissals.filter((d) => d.cwid === cwid).length;
    const nameOnly =
      open.length > 0 && open.every((p) => isNameOnly(st!.sources.get(pairKey(cwid, p.orcid)) ?? []));
    const [status, dest]: [string, OrcidLookupDest] = links.has(cwid)
      ? ["Reviewed under this person's WCM record", null]
      : open.length > 0
        ? [
            s.orcid
              ? `iD on file · ${plural(open.length, "competing iD")} to review`
              : nameOnly
                ? plural(open.length, "name-only candidate")
                : `${plural(open.length, "candidate")} to review`,
            "review",
          ]
        : s.orcid
          ? [`iD on file, ${howOnFile(s.orcidConfirmMethod)}`, opts.onFileTab ? "onfile" : null]
          : ruledOut > 0
            ? [`No iD on file · ${plural(ruledOut, "iD")} ruled out`, "review"]
            : ["No iD on file · not in the queue", "none"];
    const netid = netidOf.get(cwid);
    return [
      {
        cwid,
        ...(netid ? { netid } : {}),
        name: publishedName(s, cwid),
        sub: s.primaryDepartment,
        status,
        dest,
      },
    ];
  });

  const tokens = text.toLowerCase().split(/\s+/).filter(Boolean);
  const nis = nisList
    ? nisPeople(
        nisList.rows.filter((r) =>
          tokens.every(
            (t) => (r.name ?? "").toLowerCase().includes(t) || r.cwid.toLowerCase().includes(t),
          ),
        ),
      )
    : null;
  return {
    kind: "people",
    q: text,
    total: mine.length + (nis?.length ?? 0),
    inScholars: { total: mine.length, rows },
    notInScholars: nis ? { total: nis.length, rows: nis.slice(0, ORCID_LOOKUP_CAP) } : null,
  };
}

async function lookupId(
  client: Client,
  scope: OrcidQueueScope,
  orcid: string,
  opts: OrcidLookupOpts,
): Promise<OrcidLookupId> {
  const [holders, evidence, dismissals, nisList, records, personHolder] = await Promise.all([
    // Any live row, as the confirm's own "held by another" test reads it.
    client.scholar.findMany({ where: { orcid, deletedAt: null }, select: HOLDER_SELECT }),
    client.orcidCandidateEvidence.findMany({
      where: { orcid, ...OPEN_EVIDENCE },
      select: { cwid: true },
    }),
    client.orcidDismissal.findMany({
      where: { orcid },
      select: { cwid: true, dismissedAt: true, dismissedBy: true, reason: true },
    }),
    opts.nis ? loadOrcidNotInScholars(client, { orcid, light: true }) : null,
    client.orcidRegistryRecord.findMany({
      where: { orcid: { in: [orcid] } },
      select: { orcid: true, givenNames: true, familyNames: true, creditName: true },
    }),
    // Step 7: confirmed for a person with no scholar row.
    client.personOrcid.findUnique({
      where: { orcid },
      select: { cwid: true, confirmedAt: true },
    }),
  ]);
  const nisRows = nisList?.rows ?? [];
  const others = [...new Set([...evidence, ...dismissals].map((r) => r.cwid))];
  const by = [
    ...new Set([
      ...dismissals.flatMap((d) => (d.dismissedBy ? [d.dismissedBy] : [])),
      ...nisRows.flatMap((r) => (r.decided?.kind === "dismissed" ? [r.decided.by] : [])),
    ]),
  ];
  const [reach, st, scholars] = await Promise.all([
    scopedCwids(client, scope, [...new Set([...holders.map((h) => h.cwid), ...others])]),
    // The queue's own rule for an open pair, scope included.
    evidence.length === 0
      ? null
      : loadQueueState(
          client,
          scope,
          EMPTY_ORCID_QUEUE_FILTER,
          evidence.map((e) => e.cwid),
        ),
    others.length + by.length === 0
      ? []
      : client.scholar.findMany({
          where: { cwid: { in: [...new Set([...others, ...by])] } },
          select: HOLDER_SELECT,
        }),
  ]);
  const scholarOf = new Map(scholars.map((s) => [s.cwid, s]));
  const inScope = (cwid: string) => !reach || reach.has(cwid);
  const listed = (s: { status: string; campus: string; deletedAt: Date | null }) =>
    inQueuePopulation(s, EMPTY_ORCID_QUEUE_FILTER);
  const person = (s: (typeof scholars)[number]) => ({
    cwid: s.cwid,
    name: publishedName(s, s.cwid),
    sub: s.primaryDepartment,
  });

  // A unit administrator is shown the people the tabs list and no one else: a
  // scholar in their unit whose profile is not active is in no queue route.
  const shown = (s: Parameters<typeof listed>[0] & { cwid: string }) =>
    inScope(s.cwid) && (scope.all || listed(s));

  const onFileFor = holders
    .filter(shown)
    .map((h): OrcidLookupPerson => {
      const how = `On file, ${howOnFile(h.orcidConfirmMethod)}${
        h.orcidConfirmedAt ? ` · ${day(h.orcidConfirmedAt)}` : ""
      }`;
      return listed(h)
        ? { ...person(h), status: how, dest: opts.onFileTab ? "onfile" : null }
        : {
            ...person(h),
            status: `${how} · their profile is not active, so they are in no tab`,
            dest: null,
          };
    });

  const candidateFor = (st?.open ?? [])
    .filter((p) => p.orcid === orcid && scholarOf.has(p.cwid))
    .map((p) => ({
      ...person(scholarOf.get(p.cwid)!),
      status:
        p.state === "conflict"
          ? "To review · a different iD is on file"
          : isNameOnly(st!.sources.get(pairKey(p.cwid, orcid)) ?? [])
            ? "To review · name-only candidate"
            : "To review",
      dest: "review" as const,
      evidence: tierLabel(p, opts.compare),
    }));

  const ruledOutFor = dismissals.flatMap((d): OrcidLookupId["ruledOutFor"] => {
    const s = scholarOf.get(d.cwid);
    if (!s || s.deletedAt || !shown(s)) return [];
    const who = d.dismissedBy ? scholarOf.get(d.dismissedBy) : undefined;
    return [
      {
        ...person(s),
        // `belongs_to_other` names nobody here: the other person may be outside scope.
        status: ORCID_DISMISS_REASON_LABEL[d.reason as OrcidDismissReason] ?? "Ruled out",
        // The queue lists every such scholar under Decision: Any.
        dest: listed(s) ? "review" : null,
        by:
          d.dismissedBy === null
            ? null
            : d.dismissedBy === d.cwid
              ? "self"
              : { cwid: d.dismissedBy, name: who ? publishedName(who, who.cwid) : null },
        on: day(d.dismissedAt),
      },
    ];
  });

  // A librarian sees who holds it; anyone else only that it is held (below).
  if (personHolder && scope.all) {
    const r = nisRows.find((x) => x.cwid === personHolder.cwid);
    onFileFor.push({
      cwid: personHolder.cwid,
      name: r?.name ?? null,
      sub: r ? notInScholarsWhoLine(r) : null,
      status: `On file, not in Scholars · confirmed by a librarian · ${day(personHolder.confirmedAt)}`,
      dest: r ? "nis" : null,
    });
  }
  for (const r of nisRows) {
    if (r.decided?.kind !== "dismissed") continue;
    const who = scholarOf.get(r.decided.by);
    ruledOutFor.push({
      cwid: r.cwid,
      name: r.name,
      sub: notInScholarsWhoLine(r),
      status: "Not them (not in Scholars)",
      dest: "nis",
      by: { cwid: r.decided.by, name: who ? publishedName(who, who.cwid) : null },
      on: day(new Date(r.decided.at)),
    });
  }

  const fitsNotInScholars = nisList
    ? nisRows.filter((r) => !r.decided).map(
        (r): OrcidLookupPerson => ({
          cwid: r.cwid,
          name: r.name,
          sub: notInScholarsWhoLine(r),
          status: r.rating ? `Rated ${ORCID_PERSON_BAND_LABEL[r.rating.band]}` : "Not rated yet",
          dest: "nis",
        }),
      )
    : null;

  const record = records[0];
  // Said, never who: the holder is outside a unit administrator's units.
  const outside = holders.some((h) => !inScope(h.cwid)) || (!!personHolder && !scope.all);
  const any =
    outside ||
    onFileFor.length + candidateFor.length + ruledOutFor.length + (fitsNotInScholars?.length ?? 0) >
      0;
  return {
    kind: "orcid",
    orcid,
    // Kept back from a unit administrator with no line to show, so an iD known
    // only as someone else's candidate outside their units reads as unknown.
    recordName:
      record && (scope.all || any)
        ? record.creditName?.trim() ||
          [record.givenNames, record.familyNames].map((x) => x?.trim()).filter(Boolean).join(" ") ||
          null
        : null,
    onFileFor,
    candidateFor,
    ruledOutFor,
    fitsNotInScholars,
    ...(outside ? { onFileOutside: true as const } : {}),
  };
}

/** `q`: the trimmed text, already checked by the route (`isLookupQuery`). */
export async function loadOrcidLookup(
  client: Client,
  scope: OrcidQueueScope,
  q: string,
  opts: OrcidLookupOpts,
): Promise<OrcidLookupResult> {
  const parsed = parseLookupQuery(q);
  return parsed.kind === "orcid"
    ? lookupId(client, scope, parsed.orcid, opts)
    : lookupPeople(client, scope, parsed.text, opts);
}
