/**
 * ORCID queue, Confirmed view (`/edit/orcid-queue`, mode "Confirmed"): the iDs
 * already on file, for rechecking where the evidence is weak. The flag, the
 * vocabulary, the row and card types, and the pure rules (reasons to recheck,
 * filter, search, sort) the page, the routes and the loaders share.
 *
 * 🔴 CLIENT-BUNDLED, like `orcid-queue.ts`: `components/edit/orcid-queue/confirmed.tsx`
 * imports this at runtime. Never import `@/lib/db` or anything that builds a
 * Prisma client here. The loaders and writes are in `orcid-confirmed.server.ts`.
 */
import {
  bandLevel,
  isNameOnly,
  weakKind,
  type OrcidQueueBand,
  type OrcidQueueCard,
} from "@/lib/edit/orcid-queue";

/** `ORCID_CONFIRMED_VIEW`: exactly "on" shows the mode and opens its routes. */
export function isOrcidConfirmedViewEnabled(): boolean {
  return process.env.ORCID_CONFIRMED_VIEW === "on";
}

/** How the iD on file got there: `scholar.orcid_confirm_method`, with a queue
 *  confirm split into one at a time (`librarian`) and Bulk review (`bulk`, read
 *  from the confirm's audit row), and `identity` for a NULL method (a value WCM
 *  Identity's import wrote that nobody has confirmed in Scholars). */
export const ORCID_CONFIRMED_HOWS = [
  "self",
  "proxy",
  "authenticated",
  "librarian",
  "bulk",
  "unit_admin",
  "email_verified",
  "identity",
] as const;
export type OrcidConfirmedHow = (typeof ORCID_CONFIRMED_HOWS)[number];

/** The How confirmed filter's groups: a proxy's confirm is listed with the person's. */
export const ORCID_CONFIRMED_HOW_GROUPS = [
  "person",
  "authenticated",
  "librarian",
  "bulk",
  "unit_admin",
  "email_verified",
  "identity",
] as const;
export type OrcidConfirmedHowGroup = (typeof ORCID_CONFIRMED_HOW_GROUPS)[number];

export const ORCID_CONFIRMED_HOW_GROUP_LABEL: Record<OrcidConfirmedHowGroup, string> = {
  person: "By the person",
  authenticated: "Signed in to ORCID",
  librarian: "Librarian",
  bulk: "Bulk review",
  unit_admin: "Unit administrator",
  email_verified: "Verified email",
  identity: "WCM Identity, never confirmed",
};

export function howGroup(how: OrcidConfirmedHow): OrcidConfirmedHowGroup {
  return how === "self" || how === "proxy" ? "person" : how;
}

export function isOrcidConfirmedHowGroup(v: unknown): v is OrcidConfirmedHowGroup {
  return typeof v === "string" && (ORCID_CONFIRMED_HOW_GROUPS as readonly string[]).includes(v);
}

/** `orcid_confirm_method` values the Confirmed view may recheck and remove: a
 *  staff confirmation or the ETL's. NULL (an unconfirmed Identity value) too. */
export const ORCID_RECHECK_METHODS: readonly string[] = ["librarian", "unit_admin", "email_verified"];

/**
 * The Confirmed view never changes an iD the person vouched for (`self`, `proxy`,
 * or `authenticated` by signing in to ORCID): no Still correct, no Remove. An
 * unknown method is read as the person's (the safe side). The server enforces
 * this; the client only hides the buttons. Pure.
 */
export function isPersonConfirmedMethod(method: string | null): boolean {
  return method !== null && !ORCID_RECHECK_METHODS.includes(method);
}

/** Why a confirmed iD is worth a second look, in the order shown. */
export const ORCID_RECHECK_REASONS = [
  "contested",
  "other_strong",
  "weak",
  "name_only",
  "no_candidate",
] as const;
export type OrcidRecheckReason = (typeof ORCID_RECHECK_REASONS)[number];

/** The list chip for a row with one reason. */
export const ORCID_RECHECK_REASON_LABEL: Record<OrcidRecheckReason, string> = {
  contested: "contested",
  other_strong: "strong for someone else",
  weak: "evidence now weak",
  name_only: "found by name only",
  no_candidate: "no source left",
};

/** What the reasons are computed from. All of it is stored data: the on-file
 *  pair's evidence row (null fields = not scored yet), the pair's live
 *  `orcid_candidate` sources, and other scholars' evidence rows for the iD. */
export type OrcidRecheckFacts = {
  /** The on-file pair's band now; null = no evidence row. */
  band: string | null;
  competitor: boolean;
  /** `evidence_detail.nameOnly` when the pair was scored. */
  nameOnly: boolean;
  /** `evidence_detail.rpmRejected`. */
  rpmRejected: number;
  /** `evidence_detail.byline`: a rejected paper, another holder or another iD. */
  bylineContested: boolean;
  /** The pair's `orcid_candidate` sources now. */
  sources: readonly string[];
  /** Another scholar has an open Strong or Email verified pair for this iD. */
  otherStrong: boolean;
};

export function recheckReasons(f: OrcidRecheckFacts): OrcidRecheckReason[] {
  const on: Record<OrcidRecheckReason, boolean> = {
    contested: f.competitor || f.bylineContested || f.rpmRejected > 0,
    other_strong: f.otherStrong,
    weak: f.band === "weak",
    // Found by the name search and nothing else; or it was, and even that is gone.
    name_only: isNameOnly(f.sources) || (f.sources.length === 0 && f.nameOnly),
    no_candidate: f.sources.length === 0,
  };
  return ORCID_RECHECK_REASONS.filter((r) => on[r]);
}

/** One confirmed iD in the list. Kept small: "All confirmed" is every scholar
 *  with an iD on file. */
export type OrcidConfirmedRow = {
  cwid: string;
  name: string;
  /** For Name A–Z: the last word of the scholar's full name. */
  surname: string;
  department: string | null;
  orcid: string;
  how: OrcidConfirmedHow;
  /** ISO `orcid_confirmed_at`; null for an Identity value. */
  at: string | null;
  /** Evidence now; null = not scored yet. `competitor` and `nameAgrees` split a
   *  Weak band into Thin evidence and Conflicting, as the queue does. */
  band: OrcidQueueBand | null;
  competitor: boolean;
  nameAgrees: boolean;
  reasons: OrcidRecheckReason[];
  /** Marked Still correct, and the evidence has not changed since. */
  rechecked: boolean;
  /** Worth rechecking: can be acted on here (not the person's own confirm), has
   *  a reason, and is not `rechecked`. The default list. */
  worth: boolean;
};

export type OrcidConfirmedCounts = {
  /** Every iD on file in the viewer's scope. */
  total: number;
  worth: number;
  how: Record<OrcidConfirmedHowGroup, number>;
};

/** `recheck`: the Worth rechecking rows only. `all`: every row. */
export type OrcidConfirmedListView = "recheck" | "all";

export type OrcidConfirmedList = {
  view: OrcidConfirmedListView;
  rows: OrcidConfirmedRow[];
  /** Over every iD on file in scope, whichever `view` was asked for. */
  counts: OrcidConfirmedCounts;
};

/** The evidence the decision was made on, from its audit row. */
export type OrcidEvidenceThen = {
  band: OrcidQueueBand;
  /** `after_values.evidence`, on decisions made since it was recorded. */
  shared: number | null;
  nameAgrees: boolean | null;
  competitor: boolean | null;
};

/** One reason on the card; `other_strong` names the people. */
export type OrcidRecheckReasonDetail = {
  code: OrcidRecheckReason;
  others?: Array<{
    cwid: string;
    name: string;
    department: string | null;
    /** A unit administrator's card: this person is outside their units. */
    outOfScope?: true;
  }>;
};

/** The selected scholar: the queue's own card with the iD on file as its one
 *  row (none when it is not scored yet), and what the Confirmed view adds. */
export type OrcidConfirmedCard = {
  card: OrcidQueueCard;
  how: OrcidConfirmedHow;
  /** The person confirmed it: nothing can be changed here. */
  readOnly: boolean;
  then: OrcidEvidenceThen | null;
  /** ISO time the evidence now was computed; null = not scored yet. */
  scoredAt: string | null;
  reasons: OrcidRecheckReasonDetail[];
  rechecked: boolean;
  /** ISO; set even when the evidence has changed since (`rechecked` false). */
  recheckedAt: string | null;
  recheckedBy: string | null;
  recheckedByName: string | null;
  /** The scholar's other iDs open in the queue (each would Replace this one). */
  openCandidates: number;
};

/** Evidence now, as the filter names it: a band, or not scored yet. */
export type OrcidConfirmedEvidence = OrcidQueueBand | "none";
export const ORCID_CONFIRMED_NOT_SCORED = "Not scored yet";

export type OrcidConfirmedRecheckedFacet = "no" | "yes";

/** The browser's filter over the loaded rows. Empty arrays and null = any. */
export type OrcidConfirmedFilter = {
  q: string;
  hows: OrcidConfirmedHowGroup[];
  evidence: OrcidConfirmedEvidence[];
  rechecked: OrcidConfirmedRecheckedFacet | null;
};

export const EMPTY_ORCID_CONFIRMED_FILTER: OrcidConfirmedFilter = {
  q: "",
  hows: [],
  evidence: [],
  rechecked: null,
};

/** Name, CWID, or the iD with or without dashes. Pure. */
export function matchesConfirmedSearch(
  r: Pick<OrcidConfirmedRow, "name" | "cwid" | "orcid">,
  raw: string,
): boolean {
  const q = raw.trim().toLowerCase();
  if (!q) return true;
  if (r.name.toLowerCase().includes(q) || r.cwid.toLowerCase().includes(q)) return true;
  const bare = q.replace(/[-\s]/g, "");
  return bare.length > 0 && r.orcid.replace(/-/g, "").toLowerCase().includes(bare);
}

/** `skip` leaves one facet out, for that facet's own counts. Pure. */
export function matchesConfirmedFilter(
  r: OrcidConfirmedRow,
  f: OrcidConfirmedFilter,
  skip?: "hows" | "evidence" | "rechecked",
): boolean {
  if (!matchesConfirmedSearch(r, f.q)) return false;
  if (skip !== "hows" && f.hows.length > 0 && !f.hows.includes(howGroup(r.how))) return false;
  if (skip !== "evidence" && f.evidence.length > 0 && !f.evidence.includes(r.band ?? "none"))
    return false;
  if (skip !== "rechecked" && f.rechecked !== null && (f.rechecked === "yes") !== r.rechecked)
    return false;
  return true;
}

export const ORCID_CONFIRMED_SORTS = ["weakest", "recent", "dept", "name"] as const;
export type OrcidConfirmedSort = (typeof ORCID_CONFIRMED_SORTS)[number];

export const ORCID_CONFIRMED_SORT_LABEL: Record<OrcidConfirmedSort, { label: string; hint: string }> =
  {
    weakest: { label: "Weakest evidence first", hint: "The iDs most likely to be wrong" },
    recent: { label: "Recently confirmed", hint: "Latest confirmation first" },
    dept: { label: "Department, then name", hint: "Work one department at a time" },
    name: { label: "Name A–Z", hint: "By surname" },
  };

/** A row's strength for "Weakest evidence first": Conflicting, then Thin
 *  evidence, up to Email verified; an iD not scored yet sorts after all of them
 *  (nothing says it is weak). Pure. */
export function confirmedStrength(
  r: Pick<OrcidConfirmedRow, "band" | "competitor" | "nameAgrees">,
): number {
  if (r.band === null) return 99;
  return weakKind({ band: r.band, competitor: r.competitor, nameAgrees: r.nameAgrees }) ===
    "conflicting"
    ? 0
    : bandLevel(r.band);
}

/** The list's comparator. Ties fall back to the name, then the cwid. Pure. */
export function compareConfirmed(sort: OrcidConfirmedSort) {
  const byName = (a: OrcidConfirmedRow, b: OrcidConfirmedRow) =>
    a.surname.localeCompare(b.surname) || a.name.localeCompare(b.name) || a.cwid.localeCompare(b.cwid);
  return (a: OrcidConfirmedRow, b: OrcidConfirmedRow): number => {
    if (sort === "recent") {
      const x = a.at ?? "";
      const y = b.at ?? "";
      return (x < y ? 1 : x > y ? -1 : 0) || byName(a, b);
    }
    if (sort === "dept")
      return (a.department ?? "￿").localeCompare(b.department ?? "￿") || byName(a, b);
    if (sort === "name") return byName(a, b);
    return (
      confirmedStrength(a) - confirmedStrength(b) ||
      b.reasons.length - a.reasons.length ||
      byName(a, b)
    );
  };
}
