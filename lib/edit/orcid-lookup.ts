/**
 * ORCID iDs page, look-up (`/edit/orcid-queue`, flag `ORCID_LOOKUP`): find one
 * person, or one iD, across the page's three tabs. Read-only: the flag, the
 * query parser and the response types of `GET /api/edit/orcid-queue/lookup`.
 *
 * 🔴 CLIENT-BUNDLED: `components/edit/orcid-queue/lookup.tsx` imports this at
 * runtime. Never import `@/lib/db` or anything that builds a Prisma client
 * here. The loader is in `orcid-lookup.server.ts`.
 */

/** `ORCID_LOOKUP`: exactly "on" shows the look-up box and opens its route. It
 *  has effect only with `ORCID_IDS_TABS` on. */
export function isOrcidLookupEnabled(): boolean {
  return process.env.ORCID_LOOKUP === "on";
}

/** People shown per group. Bulk export is a policy no-go: the server sends no
 *  more, and the page offers no download. */
export const ORCID_LOOKUP_CAP = 25;
export const ORCID_LOOKUP_MIN = 2;
export const ORCID_LOOKUP_MAX = 100;

export type OrcidLookupQuery = { kind: "orcid"; orcid: string } | { kind: "people"; text: string };

const ORCID_IN_TEXT = /(?<!\d)(\d{4})-?(\d{4})-?(\d{4})-?(\d{3}[\dXx])(?![\dXx])/;

/**
 * An ORCID iD (bare, dashed, or inside an orcid.org link) reads as an iD, in
 * the stored form: 19 characters, dashed, upper-case X. Anything else is a name
 * or CWID; the SQL `LIKE` wildcards are dropped from it. Pure.
 */
export function parseLookupQuery(raw: string): OrcidLookupQuery {
  const m = ORCID_IN_TEXT.exec(raw);
  if (m) return { kind: "orcid", orcid: `${m[1]}-${m[2]}-${m[3]}-${m[4]!.toUpperCase()}` };
  return { kind: "people", text: raw.replace(/[%_\\]/g, " ").replace(/\s+/g, " ").trim() };
}

/**
 * The text can be looked up: an iD, or 2 characters or more of name or CWID
 * once the wildcards are dropped. The route and the page both ask this, so
 * "%%" or "a%" is refused instead of matching everyone. Pure.
 */
export function isLookupQuery(raw: string): boolean {
  const p = parseLookupQuery(raw);
  return p.kind === "orcid" || p.text.length >= ORCID_LOOKUP_MIN;
}

/**
 * Where a person is handled today: the To review tab (their card), the On file
 * tab, or the Not in Scholars tab. `none`: no iD on file and not in the queue,
 * so there is nowhere to send them yet. null: the tab that would hold them is
 * not offered to this viewer.
 */
export type OrcidLookupDest = "review" | "onfile" | "nis" | "none" | null;

export type OrcidLookupPerson = {
  cwid: string;
  /** The fully resolved name; null when no table names them (never the CWID). */
  name: string | null;
  /** Department, or the kind of person (PhD alum, program, year). */
  sub: string | null;
  status: string;
  dest: OrcidLookupDest;
};

export type OrcidLookupGroup = { total: number; rows: OrcidLookupPerson[] };

export type OrcidLookupPeople = {
  kind: "people";
  q: string;
  /** Both groups, before the cap. The viewer's own count: people outside a
   *  unit administrator's units are not in it. */
  total: number;
  inScholars: OrcidLookupGroup;
  /** null = not offered to this viewer (a unit administrator, or the tab's flag is off). */
  notInScholars: OrcidLookupGroup | null;
};

export type OrcidLookupId = {
  kind: "orcid";
  orcid: string;
  /** The name on the stored registry record; null when none is kept. */
  recordName: string | null;
  onFileFor: OrcidLookupPerson[];
  /** `evidence`: Strong / Moderate / Thin / Conflicting (or the band names). */
  candidateFor: Array<OrcidLookupPerson & { evidence: string }>;
  /** `by`: who ruled it out ("self" = the person), null when not stored. `on`: the date. */
  ruledOutFor: Array<
    OrcidLookupPerson & { by: { cwid: string; name: string | null } | "self" | null; on: string }
  >;
  /** null = not offered to this viewer. */
  fitsNotInScholars: OrcidLookupPerson[] | null;
};

export type OrcidLookupResult = OrcidLookupPeople | OrcidLookupId;
