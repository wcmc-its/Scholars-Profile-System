/**
 * `/edit/reports/4` — "Grants" active during a date window (report 4 of the
 * `/edit/reports/*` console, `components/edit/reports/grants-body.tsx`).
 *
 * One row per `Grant` row held by a Cancer Center member — NOT deduped into
 * multi-investigator "projects" the way `lib/api/unit-grant-projects.ts`
 * does for the public department/division Grants tabs. `Grant.externalId` is
 * `INFOED-{account}-{cwid}`, i.e. one row per (grant, investigator), so a
 * shared award with two center members already yields two rows here — which
 * is what this report wants (each member's own role on their own row), not
 * the public tabs' one-card-per-project collapse.
 *
 * Membership resolution reuses `loadActiveCenterMemberCwids` (the same § 3.3
 * active-date-window + non-deleted/`status='active'` gate every other center
 * surface — publications, top research areas, the collaboration network —
 * already applies) rather than re-querying `CenterMembership` here, so this
 * report's roster can never drift from what those surfaces call "this
 * center's members."
 *
 * `source: { not: "RePORTER" }` excludes the NIH RePORTER portfolio backfill
 * (#1307) — a scholar's prior-institution/history rows, not WCM-administered
 * awards — mirroring `buildAwards` (`lib/api/center-collaboration.ts`) and
 * the center roster's per-member grant count (`lib/api/centers.ts`).
 */
import type { PrismaClient } from "@/lib/generated/prisma/client";
import { loadActiveCenterMemberCwids } from "@/lib/api/centers";
import { coreProjectNum } from "@/lib/award-number";
import { isFundingActiveAsOf } from "@/lib/funding-active";
import { extractLastNameSort } from "@/lib/name-sort";
import { canonicalizeSponsor } from "@/lib/sponsor-canonicalize";

/** Minimal client surface for {@link loadCenterActiveGrants}. */
export type CenterActiveGrantsClient = Pick<PrismaClient, "grant" | "scholar">;

export type CenterActiveGrant = {
  cwid: string;
  /** The member's display name — the person this `Grant` row belongs to,
   *  regardless of `role` (a Co-I's row is still "theirs", not the PI's). */
  piName: string;
  title: string;
  /** Same fold the self-edit Funding panel uses (`lib/api/edit-context.ts`
   *  `funderLabel`): the structured `primeSponsor`, else a canonicalization
   *  of the raw sponsor string, else the legacy pre-rendered `funder`. */
  sponsor: string;
  role: string;
  startDate: Date;
  endDate: Date;
  /** Started inside the chosen window (`startDate` in `[from, to]`) AND is
   *  not a later record of an award this member already held — see
   *  {@link continuationKeys}. */
  isNew: boolean;
  /** Sponsor award number as InfoEd holds it (e.g. "5 R01 HL158965-04"). */
  awardNumber: string | null;
  /** Other center members on the same InfoEd account in this window, so a
   *  multi-investigator grant isn't counted once per member. */
  otherMembers: string[];
};

/** InfoEd account from `INFOED-{account}-{cwid}`; null for other sources. */
export function infoedAccount(externalId: string, cwid: string): string | null {
  const m = externalId.match(/^INFOED-(.+)-([^-]+)$/);
  return m && m[2] === cwid ? m[1] : null;
}

/** The report's date window; `from === to` is the old single "as of" date. */
export type GrantsWindow = { from: Date; to: Date };

/**
 * `Grant` rows active at any point in `window` for a Cancer Center's members, sorted
 * by the row's member's last name (then full name to break ties) — the DT2A
 * "alphabetical by principal investigator's last name" convention, applied
 * to whichever member the row belongs to since `Grant` carries no separate
 * "the PI" pointer distinct from the investigator each row already names.
 */
export async function loadCenterActiveGrants(
  centerCode: string,
  window: GrantsWindow,
  db: CenterActiveGrantsClient,
): Promise<CenterActiveGrant[]> {
  const memberCwids = await loadActiveCenterMemberCwids(centerCode);
  if (memberCwids.length === 0) return [];

  const grants = (await db.grant.findMany({
    where: { cwid: { in: memberCwids }, source: { not: "RePORTER" } },
    select: {
      cwid: true,
      title: true,
      role: true,
      funder: true,
      primeSponsor: true,
      primeSponsorRaw: true,
      startDate: true,
      endDate: true,
      awardNumber: true,
      externalId: true,
    },
  })) as Array<{
    cwid: string;
    externalId: string;
    title: string;
    role: string;
    funder: string;
    primeSponsor: string | null;
    primeSponsorRaw: string | null;
    startDate: Date;
    endDate: Date;
    awardNumber?: string | null;
  }>;

  // Earliest start per (member, continuation key), over ALL their records —
  // not just the window — so a 2022 segment of a 2019 award is not "new".
  const firstStart = new Map<string, number>();
  for (const g of grants) {
    for (const k of continuationKeys(g)) {
      const key = `${g.cwid}|${k}`;
      const t = g.startDate.getTime();
      const prev = firstStart.get(key);
      if (prev === undefined || t < prev) firstStart.set(key, t);
    }
  }
  const isContinuation = (g: (typeof grants)[number]) =>
    continuationKeys(g).some((k) => firstStart.get(`${g.cwid}|${k}`)! < g.startDate.getTime());

  const active = grants.filter((g) => isFundingActiveAsOf(g, window.from, window.to));
  if (active.length === 0) return [];

  const scholars = await db.scholar.findMany({
    where: { cwid: { in: [...new Set(active.map((g) => g.cwid))] } },
    select: { cwid: true, preferredName: true },
  });
  const nameByCwid = new Map(scholars.map((s) => [s.cwid, s.preferredName]));
  const cwidsByAccount = new Map<string, Set<string>>();
  for (const g of active) {
    const acct = infoedAccount(g.externalId, g.cwid);
    if (acct) cwidsByAccount.set(acct, (cwidsByAccount.get(acct) ?? new Set()).add(g.cwid));
  }

  return active
    .map((g) => ({
      cwid: g.cwid,
      piName: nameByCwid.get(g.cwid) ?? g.cwid,
      title: g.title,
      sponsor: g.primeSponsor ?? canonicalizeSponsor(g.primeSponsorRaw) ?? g.funder,
      role: g.role,
      startDate: g.startDate,
      endDate: g.endDate,
      isNew: g.startDate >= window.from && g.startDate <= window.to && !isContinuation(g),
      awardNumber: g.awardNumber ?? null,
      otherMembers: [...(cwidsByAccount.get(infoedAccount(g.externalId, g.cwid) ?? "") ?? [])]
        .filter((c) => c !== g.cwid)
        .map((c) => nameByCwid.get(c) ?? c)
        .sort((a, b) => extractLastNameSort(a).localeCompare(extractLastNameSort(b))),
    }))
    .sort(
      (a, b) =>
        extractLastNameSort(a.piName).localeCompare(extractLastNameSort(b.piName)) ||
        a.piName.localeCompare(b.piName),
    );
}

/** Keys that tie one InfoEd record to another of the SAME award: InfoEd
 *  often holds a project as several records (budget segments, amendments,
 *  renewals), each with its own start date. Two records of one member share
 *  an award when they share the NIH core project number (renewals change the
 *  type prefix, not the core), the normalized award number, or the normalized
 *  title. ponytail: title match can over-merge two distinct awards with an
 *  identical title; tighten to award number only if that shows up. */
export function continuationKeys(g: { title: string; awardNumber?: string | null }): string[] {
  const keys: string[] = [];
  const core = coreProjectNum(g.awardNumber);
  if (core) keys.push(`core:${core}`);
  const award = g.awardNumber?.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (award) keys.push(`award:${award}`);
  const title = g.title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  if (title) keys.push(`title:${title}`);
  return keys;
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export type GrantsParams = {
  from: Date;
  to: Date;
  fromIso: string;
  toIso: string;
  /** `?pi=<cwid>` (repeatable); empty = every member. */
  pis: Set<string>;
  /** `?new=1`: only grants that started inside the window. */
  newOnly: boolean;
};

function isoOr(raw: string | null, fallback: string): string {
  return raw && DATE_PATTERN.test(raw) && !Number.isNaN(Date.parse(raw)) ? raw : fallback;
}

/** Parse `?from=&to=` (or the legacy single `?asOf=`, which sets both) into
 *  UTC-midnight `Date`s matching how the `@db.Date` columns come back from
 *  Prisma. Missing or unparsable dates fall back to today — never a 400; a
 *  reversed window is swapped. Plus the `pi` and `new` filters. */
export function parseGrantsParams(sp: URLSearchParams): GrantsParams {
  const todayIso = new Date().toISOString().slice(0, 10);
  const asOf = isoOr(sp.get("asOf"), todayIso);
  let fromIso = isoOr(sp.get("from"), asOf);
  let toIso = isoOr(sp.get("to"), sp.get("from") && !sp.get("asOf") ? todayIso : asOf);
  if (fromIso > toIso) [fromIso, toIso] = [toIso, fromIso];
  return {
    from: new Date(`${fromIso}T00:00:00.000Z`),
    to: new Date(`${toIso}T00:00:00.000Z`),
    fromIso,
    toIso,
    pis: new Set(sp.getAll("pi").filter(Boolean)),
    newOnly: sp.get("new") === "1",
  };
}

/** The query string that reproduces `p` (download link, count links). */
export function grantsQuery(p: Pick<GrantsParams, "fromIso" | "toIso" | "pis" | "newOnly">): string {
  const q = new URLSearchParams({ from: p.fromIso, to: p.toIso });
  for (const pi of p.pis) q.append("pi", pi);
  if (p.newOnly) q.set("new", "1");
  return q.toString();
}

/** Apply the `pi` and `new` filters (page and download share this). */
export function filterGrants(
  grants: ReadonlyArray<CenterActiveGrant>,
  p: Pick<GrantsParams, "pis" | "newOnly">,
): CenterActiveGrant[] {
  return grants.filter((g) => (p.pis.size === 0 || p.pis.has(g.cwid)) && (!p.newOnly || g.isNew));
}
