/**
 * Report 22 — Cross-campus duplicates: loader + params. Reads
 * `scholar_identity_link` (etl/identity-links, weekly): WCM scholars that are
 * probably also a Cornell (Ithaca) person under a NetID. Superusers only, no
 * download (a list of people falls under SCHOLAR_EXPORT_CAP). A pair marked "Not
 * the same person" (`identity_link_dismissal`, `POST /api/edit/identity-links`)
 * leaves the list and every count, and is listed under `show=dismissed`.
 */
import { resolveDirectoryNames } from "@/lib/edit/directory-names";
import type { Prisma, PrismaClient } from "@/lib/generated/prisma/client";

type Client = Pick<PrismaClient, "scholarIdentityLink" | "identityLinkDismissal" | "scholar">;

export const IDENTITY_LINK_BANDS = ["known", "strong", "possible"] as const;
export type IdentityLinkBand = (typeof IDENTITY_LINK_BANDS)[number];
export const IDENTITY_LINK_BAND_LABEL: Record<IdentityLinkBand, string> = {
  known: "Known: in the directory",
  strong: "Strong: shared ORCID or email",
  possible: "Possible: same name only",
};
/** Pairs listed at most; the band counts always cover everyone. */
export const IDENTITY_LINK_LIST_CAP = 500;

/** Longest "why" kept with a "Not the same person" (`identity_link_dismissal.note`). */
export const IDENTITY_LINK_NOTE_MAX = 500;

export type IdentityLinkParams = {
  q: string;
  band: IdentityLinkBand | "all";
  /** true: the pairs marked "Not the same person" instead of the open ones. */
  dismissed: boolean;
};

export function parseIdentityLinkParams(
  sp: Record<string, string | string[] | undefined>,
): IdentityLinkParams {
  const one = (k: string) => {
    const v = sp[k];
    return (Array.isArray(v) ? v[0] : v)?.trim() ?? "";
  };
  const band = one("band");
  return {
    q: one("q").slice(0, 100),
    band: (IDENTITY_LINK_BANDS as readonly string[]).includes(band)
      ? (band as IdentityLinkBand)
      : "all",
    dismissed: one("show") === "dismissed",
  };
}

/**
 * The pairs a dismissal hides, as a `where`: the same two ids with evidence no
 * stronger than when it was made, so a pair rated higher since then is open again.
 */
export function hiddenPairs(
  dismissals: ReadonlyArray<{ cwid: string; netid: string; band: string }>,
): Prisma.ScholarIdentityLinkWhereInput[] {
  const strongestFirst: readonly string[] = IDENTITY_LINK_BANDS;
  return dismissals.map((d) => ({
    cwid: d.cwid,
    netid: d.netid,
    band: { in: strongestFirst.slice(strongestFirst.indexOf(d.band)) },
  }));
}

/** The report's URL with these filters. */
function identityLinkHref(p: IdentityLinkParams, basePath: string): string {
  const q = new URLSearchParams();
  if (p.q) q.set("q", p.q);
  if (p.band !== "all") q.set("band", p.band);
  if (p.dismissed) q.set("show", "dismissed");
  const s = q.toString();
  return s ? `${basePath}?${s}` : basePath;
}

/** The filter chips: one per filter that narrows the list (none for "All pairs"). */
export function identityLinkChips(
  p: IdentityLinkParams,
  basePath: string,
): { group: string; value: string; removeHref: string | null }[] {
  const href = (over: Partial<IdentityLinkParams>) => identityLinkHref({ ...p, ...over }, basePath);
  const out: { group: string; value: string; removeHref: string | null }[] = [];
  if (p.q) out.push({ group: "Search", value: p.q, removeHref: href({ q: "" }) });
  if (p.band !== "all") out.push({ group: "Evidence", value: IDENTITY_LINK_BAND_LABEL[p.band], removeHref: href({ band: "all" }) });
  if (p.dismissed) out.push({ group: "Show", value: "Not the same person", removeHref: href({ dismissed: false }) });
  return out;
}

export type IdentityLinkSignals = {
  ed?: boolean;
  cornell?: boolean;
  orcid?: string;
  email?: string;
  name?: boolean;
};

export type IdentityLinkRow = {
  cwid: string;
  wcmName: string;
  wcmDepartment: string | null;
  leftWcm: boolean;
  netid: string;
  cornellName: string | null;
  cornellDepartment: string | null;
  cornellTitle: string | null;
  band: IdentityLinkBand;
  signals: IdentityLinkSignals;
  /** Who marked it "Not the same person", when and why; null on an open pair. */
  dismissal: { by: string; byName: string | null; at: Date; note: string | null } | null;
};

export async function loadIdentityLinkReport(client: Client, p: IdentityLinkParams) {
  const q = p.q.toLowerCase();
  // ponytail: one OR arm per dismissal, fine for hundreds; join in SQL if it
  // grows to thousands.
  const dismissals = await client.identityLinkDismissal.findMany();
  // Nothing marked is spelled out: Prisma reads `AND: { OR: [] }` as "every row".
  const none = dismissals.length === 0;
  const hidden = none ? { id: { in: [] } } : { OR: hiddenPairs(dismissals) };
  const open = none ? {} : { NOT: hidden };
  const where = {
    AND: p.dismissed ? hidden : open,
    ...(p.band !== "all" ? { band: p.band } : {}),
    ...(q
      ? {
          OR: [
            { cwid: { contains: q } },
            { netid: { contains: q } },
            { cornellName: { contains: q } },
            { scholar: { fullName: { contains: q } } },
          ],
        }
      : {}),
  };
  const [counts, dismissed, matched, rows, computed] = await Promise.all([
    client.scholarIdentityLink.groupBy({ by: ["band"], where: open, _count: { _all: true } }),
    client.scholarIdentityLink.count({ where: hidden }),
    client.scholarIdentityLink.count({ where }),
    client.scholarIdentityLink.findMany({
      where,
      // etl/identity-links inserts in band order (known, strong, possible), so id
      // order is band order and the cap trims the weakest pairs first.
      orderBy: { id: "asc" },
      take: IDENTITY_LINK_LIST_CAP,
      select: {
        cwid: true,
        netid: true,
        band: true,
        signals: true,
        cornellName: true,
        cornellDepartment: true,
        cornellTitle: true,
        scholar: { select: { preferredName: true, primaryDepartment: true, deletedAt: true } },
      },
    }),
    client.scholarIdentityLink.aggregate({ _max: { computedAt: true } }),
  ]);
  const byBand = Object.fromEntries(IDENTITY_LINK_BANDS.map((b) => [b, 0])) as Record<
    IdentityLinkBand,
    number
  >;
  for (const c of counts) if (c.band in byBand) byBand[c.band as IdentityLinkBand] = c._count._all;
  // The deciders' names, only when the marked pairs are on screen.
  const madeFor = new Map(dismissals.map((d) => [`${d.cwid} ${d.netid}`, d]));
  const names = p.dismissed ? await deciderNames(client, dismissals.map((d) => d.dismissedBy)) : null;
  const dismissalOf = (cwid: string, netid: string): IdentityLinkRow["dismissal"] => {
    const d = names && madeFor.get(`${cwid} ${netid}`);
    if (!d) return null;
    const byName = names.get(d.dismissedBy.toLowerCase()) ?? null;
    return { by: d.dismissedBy, byName, at: d.dismissedAt, note: d.note };
  };
  return {
    byBand,
    dismissed,
    total: IDENTITY_LINK_BANDS.reduce((n, b) => n + byBand[b], 0),
    matched,
    computedAt: computed._max.computedAt,
    rows: rows.map((r): IdentityLinkRow => ({
      cwid: r.cwid,
      wcmName: r.scholar.preferredName,
      wcmDepartment: r.scholar.primaryDepartment,
      leftWcm: r.scholar.deletedAt !== null,
      netid: r.netid,
      cornellName: r.cornellName,
      cornellDepartment: r.cornellDepartment,
      cornellTitle: r.cornellTitle,
      band: r.band as IdentityLinkBand,
      signals: (r.signals ?? {}) as IdentityLinkSignals,
      dismissal: dismissalOf(r.cwid, r.netid),
    })),
  };
}

/** Names by lower-cased CWID: the profile's, else the directory's (staff have none). */
async function deciderNames(client: Client, cwids: string[]): Promise<Map<string, string>> {
  const all = [...new Set(cwids)];
  const scholars = await client.scholar.findMany({
    where: { cwid: { in: all } },
    select: { cwid: true, preferredName: true },
  });
  const names = new Map(scholars.map((s) => [s.cwid.toLowerCase(), s.preferredName]));
  const missing = all.filter((c) => !names.has(c.toLowerCase()));
  if (missing.length === 0) return names;
  return new Map([...(await resolveDirectoryNames(missing)), ...names]);
}
