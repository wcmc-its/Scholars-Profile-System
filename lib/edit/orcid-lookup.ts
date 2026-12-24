/**
 * ORCID iDs page, look-up (`/edit/orcid-queue`, flag `ORCID_LOOKUP`): find one
 * person, or one iD, across the page's three tabs. Read-only: the flag, the
 * query parser and the response types of `GET /api/edit/orcid-queue/lookup`.
 *
 * 🔴 CLIENT-BUNDLED: `components/edit/orcid-queue/lookup.tsx` imports this at
 * runtime. Never import `@/lib/db` or anything that builds a Prisma client
 * here. The loader is in `orcid-lookup.server.ts`.
 */
import type {
  OrcidInstitutionPair,
  OrcidQueueBand,
  OrcidSharedPaper,
  OrcidSurnameRule,
} from "./orcid-queue";

/** `ORCID_LOOKUP`: exactly "on" shows the look-up box and opens its route. It
 *  has effect only with `ORCID_IDS_TABS` on. */
export function isOrcidLookupEnabled(): boolean {
  return process.env.ORCID_LOOKUP === "on";
}

/** `ORCID_LOOKUP_SEARCH`: exactly "on" gives each In Scholars row a person card
 *  that searches ORCID for them, and opens `lookup/person`. It has effect only
 *  with `ORCID_LOOKUP` in effect. The card's decisions, "Confirm", "Not this
 *  person" and "Send to the queue", ride on this flag too. */
export function isOrcidLookupSearchEnabled(): boolean {
  return process.env.ORCID_LOOKUP_SEARCH === "on";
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
  /** The person's linked Cornell NetID, when they have one: one line for both records. */
  netid?: string;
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
  /** On file for someone outside a unit administrator's units, never named. */
  onFileOutside?: true;
};

export type OrcidLookupResult = OrcidLookupPeople | OrcidLookupId;

/* ── The person card (`ORCID_LOOKUP_SEARCH`): `GET …/lookup/person` ── */

/** ORCID records listed per person, and how many of them are read in full. */
export const ORCID_SEARCH_LIST_CAP = 25;
export const ORCID_SEARCH_READ_CAP = 10;

/** What a first look leaves out, in the card's words. */
export const ORCID_FIRST_LOOK_NOT_CHECKED =
  "A first look does not check ReCiter Identity institutions, the iD on paper bylines, other scholars with the same surname or with this iD among their candidates, records listed here but not read, or works matched only by title, by PubMed or in ReCiter's own data. The weekly run does.";

/** Shared papers that make one record a rival of the person's other records
 *  (the weekly run's `MIN_SHARED`, competitor rule 2). */
export const ORCID_FIRST_LOOK_RIVAL_SHARED = 3;

/** Another scholar the iD is stored for. Only people the viewer may see. */
export type OrcidFirstLookOther = {
  cwid: string;
  name: string | null;
  sub: string | null;
  how: "on_file" | "candidate" | "ruled_out";
  /** The tab that lists them, so their name can open them there: To review for
   *  an open candidate, On file for a holder that tab lists. Absent = no tab
   *  does (ruled out, or a holder outside the tab's population). */
  dest?: "review" | "onfile";
};

/** The facts behind a first look: the queue's evidence detail, as far as one
 *  request can reach. */
export type OrcidFirstLookFacts = {
  names: {
    credit: string | null;
    given: string | null;
    family: string | null;
    other: string[];
    givenAgrees: boolean;
    surnameRule: OrcidSurnameRule | null;
  };
  /** The scholar's own email, when the record lists it as verified. */
  email: string | null;
  /** A cornell.edu address on the record. */
  institutionEmail: string | null;
  /** WCM / Cornell (`wcm`), degrees (`education`) and outside appointments. */
  institutions: OrcidInstitutionPair[];
  /** The scholar's papers the record also lists; `confirmed`: ReCiter accepted. */
  shared: Array<OrcidSharedPaper & { confirmed: boolean }>;
  /** Publications on the record (figures, data sets and the like dropped). */
  worksTotal: number;
};

/**
 * One ORCID record against one scholar.
 *   - `read`: the record was read; `look` rates it unless `here` is `ruled_out`.
 *   - `unread`: listed from the search result only ("Open to check").
 *   - `failed`: ORCID did not answer for this record just now.
 *   - `deprecated`: ORCID merged this iD into `primary` (null when not named).
 *   - `not_found`: no public record under this iD.
 */
export type OrcidSearchRow = {
  orcid: string;
  status: "read" | "unread" | "failed" | "deprecated" | "not_found";
  primary?: string | null;
  /** The name on ORCID: from the record once read, else from the search result. */
  name: string | null;
  /** Organizations on ORCID, as spelled there (the first few). */
  institutions: string[];
  /** Found by the search that asks for a Cornell or WCM affiliation. */
  affiliated: boolean;
  /** Stored for THIS scholar: the iD on file, an open candidate, or ruled out. */
  here: "on_file" | "candidate" | "ruled_out" | null;
  /** Stored for other scholars the viewer may see. */
  others: OrcidFirstLookOther[];
  /** On file for someone outside a unit administrator's units, never named:
   *  the card offers "Flag for the library" in place of Confirm. */
  heldOutside?: true;
  /**
   * The first-look rating; null when not read, ruled out for this scholar, or
   * `nameDiffers`. `band` is the rating with no rival record; `contested` the
   * rating when another record of the same person competes (`firstLookRivals`).
   */
  look: {
    band: OrcidQueueBand;
    contested: OrcidQueueBand;
    nameAgrees: boolean;
    shared: number;
  } | null;
  /** Read and not rated: the name on ORCID shares neither a full given name nor
   *  the surname with the scholar, and nothing is stored for the pair. The
   *  weekly run gives such a record no row (a coauthor's iD). */
  nameDiffers?: true;
  facts: OrcidFirstLookFacts | null;
};

export type OrcidPersonCard = {
  cwid: string;
  /** The viewer may decide this person's iDs: not a View-as session, and
   *  `queueWriteAccess` passes. The server's fact; the card never infers it. */
  canDecide: boolean;
  /** The person has an iD on file, whichever it is: the card offers no Confirm. */
  onFile: boolean;
  title: string | null;
  slug: string | null;
  /**
   * `failed`: ORCID did not answer the name search. `no_name`: the names held
   * have no full given name with a family name, so ORCID was not asked.
   * Otherwise `total` is how
   * many records ORCID returned (the largest count over the searches sent) and
   * `rows` the ones listed, at most `ORCID_SEARCH_LIST_CAP`. `incomplete`: one
   * of the searches failed, so the list may be short.
   */
  search:
    | { state: "failed" }
    | { state: "no_name" }
    | { state: "ok"; total: number; incomplete: boolean; rows: OrcidSearchRow[] };
};

/** `GET …/lookup/person?cwid=&orcid=`: one iD checked against the scholar. */
export type OrcidPersonCheck = {
  cwid: string;
  canDecide: boolean;
  onFile: boolean;
  row: OrcidSearchRow;
};

/**
 * "Not this person" is offered on a row: the iD is not on file for the person
 * (the write refuses that) or already ruled out, and it names a record ORCID
 * has, or one of the person's open candidates. Pure.
 */
export function canRuleOut(r: Pick<OrcidSearchRow, "here" | "status">): boolean {
  if (r.here === "on_file" || r.here === "ruled_out") return false;
  return r.here === "candidate" || (r.status !== "not_found" && r.status !== "deprecated");
}

/**
 * "Send to the queue" is offered on a row: the record was read and has a first
 * look (so it is not ruled out for the person, and its name does not differ),
 * and nothing is stored for the pair yet: not on file, not already an open
 * candidate. The server checks all of it again. Pure.
 */
export function canQueue(r: Pick<OrcidSearchRow, "here" | "status" | "look">): boolean {
  return r.status === "read" && r.look !== null && r.here === null;
}

/**
 * "Confirm" is offered on a row: the person has no iD on file (replacing one
 * is the compare card's), the record was read and has a first look (so it is
 * not ruled out for the person), nothing but an open candidate is stored for
 * the pair, and the name on ORCID does not differ (a stored candidate is rated
 * even when it does; the server refuses that one as `name_differs`), and the
 * iD is not on file for someone else (one iD, one person: the server refuses
 * that as `held_by_other` or `on_linked_record`). The server checks all of it
 * again. Pure.
 */
export function canConfirm(
  r: Pick<OrcidSearchRow, "here" | "status" | "look" | "facts" | "others" | "heldOutside">,
  personOnFile: boolean,
): boolean {
  if (personOnFile || r.status !== "read" || r.look === null || r.heldOutside) return false;
  if (r.here !== null && r.here !== "candidate") return false;
  if (r.others.some((o) => o.how === "on_file")) return false;
  const n = r.facts?.names;
  const named = !!n && (!!n.credit || !!n.given || !!n.family || n.other.length > 0);
  return !(named && !n.givenAgrees && n.surnameRule === null);
}

/** The other rated records on the card that share enough of the person's papers
 *  to compete with `orcid`: what "Send to the queue" names for the server to
 *  check (`alongside`). Pure. */
export function rivalsOf(rows: readonly OrcidSearchRow[], orcid: string): string[] {
  return rows
    .filter((r) => r.orcid !== orcid && r.look && r.look.shared >= ORCID_FIRST_LOOK_RIVAL_SHARED)
    .map((r) => r.orcid);
}

/**
 * The iDs, among the records rated for ONE person, that have a rival: another
 * rated record that shares `ORCID_FIRST_LOOK_RIVAL_SHARED` or more of the
 * person's papers. Two iDs for one person compete, and the weekly run rates
 * neither above Moderate; such a row shows `look.contested`. Pure.
 */
export function firstLookRivals(rows: readonly OrcidSearchRow[]): Set<string> {
  const heavy = new Set(
    rows
      .filter((r) => r.look && r.look.shared >= ORCID_FIRST_LOOK_RIVAL_SHARED)
      .map((r) => r.orcid),
  );
  return new Set(
    rows
      .filter((r) => r.look && [...heavy].some((o) => o !== r.orcid))
      .map((r) => r.orcid),
  );
}
