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
  type OrcidQueueRow,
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

/** Why a confirmed iD is worth a second look, in the order shown. `rejected`
 *  and `empty` are given only under `ORCID_COMPARE_VIEW` (`recheckReasons`). */
export const ORCID_RECHECK_REASONS = [
  "flagged",
  "contested",
  "other_strong",
  "weak",
  "name_only",
  "no_candidate",
  "rejected",
  "empty",
] as const;
export type OrcidRecheckReason = (typeof ORCID_RECHECK_REASONS)[number];

/** The list chip for a row with one reason. */
export const ORCID_RECHECK_REASON_LABEL: Record<OrcidRecheckReason, string> = {
  flagged: "flagged by a unit administrator",
  contested: "contested",
  other_strong: "strong for someone else",
  weak: "evidence now weak",
  name_only: "found by name only",
  no_candidate: "no source left",
  rejected: "rejected papers",
  empty: "no works on the record",
};

/** `ORCID_COMPARE_VIEW`: the order the reasons are given in. A row is listed
 *  under its first. */
export const ORCID_WHY_ORDER: readonly OrcidRecheckReason[] = [
  "flagged",
  "other_strong",
  "rejected",
  "empty",
  "name_only",
  "contested",
  "weak",
  "no_candidate",
];

/** `ORCID_COMPARE_VIEW`: the reasons with a "Why" chip and a group heading of
 *  their own. A row whose first reason is any other is under "Other reasons". */
export const ORCID_WHY_CHIPS = ["flagged", "other_strong", "rejected", "empty", "name_only"] as const;
export type OrcidWhyChip = (typeof ORCID_WHY_CHIPS)[number];
export const ORCID_WHY_LABEL: Record<OrcidWhyChip, string> = {
  flagged: "Flagged by a unit administrator",
  other_strong: "Works belong to another scholar",
  rejected: "ReCiter rejected its papers",
  empty: "No works on the record",
  name_only: "Found by name search only",
};
export const ORCID_WHY_OTHER_LABEL = "Other reasons";
export const isOrcidWhyChip = (v: unknown): v is OrcidWhyChip =>
  typeof v === "string" && (ORCID_WHY_CHIPS as readonly string[]).includes(v);

/** The reason a row is listed under: its first; null = no reason. Pure. */
export function primaryWhy(r: { reasons: readonly OrcidRecheckReason[] }): OrcidRecheckReason | null {
  return r.reasons[0] ?? null;
}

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
  /** `ORCID_COMPARE_VIEW`. The byline's other holders or other iDs: the part
   *  of `bylineContested` that is not a rejection. */
  bylineOthers?: boolean;
  /** The pair's `orcid_candidate` sources now. */
  sources: readonly string[];
  /** A unit administrator flagged the pair after it was confirmed
   *  (`flaggedSince`). Absent = no. */
  flagged?: boolean;
  /** Another scholar has an open Strong or Email verified pair for this iD. */
  otherStrong: boolean;
  /** `ORCID_COMPARE_VIEW`. `evidence_detail.byline.rejected`: the part of
   *  `bylineContested` that is ReCiter's rejections. */
  bylineRejected?: number;
  /** `ORCID_COMPARE_VIEW`. The record's works now (`works_total`); null or
   *  absent = not scored. */
  worksTotal?: number | null;
  /** `ORCID_COMPARE_VIEW`. The record's works when the iD was confirmed, from
   *  the confirm's audit row; null or absent = not kept. */
  worksThen?: number | null;
};

/**
 * The reasons to recheck. `compare` (`ORCID_COMPARE_VIEW`): ReCiter's
 * rejections are their own reason (`rejected`) and no longer make an iD
 * `contested`; an iD whose record has no works now is `empty`, unless it had
 * none when it was confirmed or a verified email is what holds it on file; and
 * the order is `ORCID_WHY_ORDER`. Pure.
 */
export function recheckReasons(f: OrcidRecheckFacts, compare = false): OrcidRecheckReason[] {
  // A flag is a request to look, not a source: it keeps no iD from "no source left".
  f = { ...f, sources: f.sources.filter((x) => x !== "unit_admin_flag") };
  const rejected = f.rpmRejected > 0 || (f.bylineRejected ?? 0) > 0;
  const on: Record<OrcidRecheckReason, boolean> = {
    flagged: !!f.flagged,
    contested: compare
      ? f.competitor || (f.bylineContested && !(f.bylineRejected ?? 0)) || !!f.bylineOthers
      : f.competitor || f.bylineContested || f.rpmRejected > 0,
    other_strong: f.otherStrong,
    weak: f.band === "weak",
    // Found by the name search and nothing else; or it was, and even that is gone.
    name_only: isNameOnly(f.sources) || (f.sources.length === 0 && f.nameOnly),
    no_candidate: f.sources.length === 0,
    rejected: compare && rejected,
    empty: compare && f.worksTotal === 0 && f.worksThen !== 0 && f.band !== "email_verified",
  };
  return (compare ? ORCID_WHY_ORDER : ORCID_RECHECK_REASONS).filter((r) => on[r]);
}

/** `ORCID_COMPARE_VIEW`: the facts behind a row's reasons, for its sentence. */
export type OrcidRecheckWhy = {
  /** Papers carrying the iD that ReCiter rejected for this person. */
  rejected?: number;
  /** The record's works now, when scored. */
  worksTotal?: number;
  /** The record's works when the iD was confirmed, when the audit row kept it. */
  worksThen?: number;
  /** The other scholar who shares most of the record's works, by full name,
   *  and how many more are a strong match. */
  other?: { name: string; shared: number; more: number };
  /** The note on the newest flag, when it has one. */
  flagNote?: string;
};

/**
 * The pair's newest "Flag for the library" made after the iD was confirmed: a
 * flag older than the confirm was already answered by it. Null = none. Pure.
 */
export function flaggedSince(
  rows: ReadonlyArray<{ source: string; syncedAt: Date; sourceDetail: string | null }>,
  confirmedAt: Date | null,
): { at: Date; note: string | null } | null {
  const flags = rows
    .filter((r) => r.source === "unit_admin_flag" && (!confirmedAt || r.syncedAt > confirmedAt))
    .sort((a, b) => b.syncedAt.getTime() - a.syncedAt.getTime());
  if (flags.length === 0) return null;
  const d = flags[0]!.sourceDetail;
  const i = d?.indexOf("|") ?? -1;
  return { at: flags[0]!.syncedAt, note: i < 0 ? null : d!.slice(i + 1) || null };
}

/**
 * `ORCID_COMPARE_VIEW`: one reason as the list row says it. `tier` is the
 * evidence label now ("Thin", "Conflicting"). Pure.
 */
export function recheckSentence(
  code: OrcidRecheckReason,
  why: OrcidRecheckWhy | undefined,
  tier: string | null,
): string {
  const n = (x: number) => x.toLocaleString("en-US");
  switch (code) {
    case "flagged":
      return why?.flagNote
        ? `A unit administrator flagged it: “${why.flagNote}”`
        : "A unit administrator asked a librarian to look at it";
    case "other_strong": {
      const o = why?.other;
      if (!o) return "Another scholar is a strong match for this iD";
      return (why?.worksTotal ?? 0) > 0
        ? `${n(o.shared)} of ${n(why!.worksTotal!)} works are ${o.name}’s`
        : `${o.name} is a strong match for this iD`;
    }
    case "rejected": {
      const r = why?.rejected ?? 0;
      return r === 1
        ? "1 rejected paper carries this iD"
        : r > 1
          ? `${n(r)} rejected papers carry this iD`
          : "Rejected papers carry this iD";
    }
    case "empty":
      return why?.worksThen
        ? `Had ${n(why.worksThen)} ${why.worksThen === 1 ? "work" : "works"} when confirmed, 0 now`
        : "0 works on the record now";
    case "name_only":
      return "Found by the ORCID name search and nothing else";
    case "contested":
      return "Another scholar or iD competes for its papers";
    case "weak":
      return `The evidence is now ${tier ?? "Thin"}`;
    default:
      return "No source suggests this iD any more";
  }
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
  /** `ORCID_COMPARE_VIEW`. Who confirmed it: a CWID (named in the list's
   *  `confirmers`), `ORCID_CONFIRMED_BY_PERSON` or `ORCID_CONFIRMED_BY_AUTO`. */
  by?: string;
  /** `ORCID_COMPARE_VIEW`. The facts behind `reasons`. */
  why?: OrcidRecheckWhy;
};

/** "Confirmed by" for an iD nobody at a keyboard confirmed: the ETL's verified
 *  email, or a WCM Identity value. */
export const ORCID_CONFIRMED_BY_AUTO = "auto";
/** "Confirmed by" for an iD the person confirmed or claimed themselves. */
export const ORCID_CONFIRMED_BY_PERSON = "person";
export const ORCID_CONFIRMED_BY_LABEL: Record<string, string> = {
  [ORCID_CONFIRMED_BY_AUTO]: "Automatic",
  [ORCID_CONFIRMED_BY_PERSON]: "The person",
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
  /** `ORCID_COMPARE_VIEW`. The full name of each CWID in a row's `by`; a
   *  confirmer with no scholar row maps to their CWID. */
  confirmers?: Record<string, string>;
};

/** The evidence the decision was made on, from its audit row. */
export type OrcidEvidenceThen = {
  band: OrcidQueueBand;
  /** `after_values.evidence`, on decisions made since it was recorded. */
  shared: number | null;
  nameAgrees: boolean | null;
  competitor: boolean | null;
  /** `after_values.evidence.worksTotal`: the record's works then. Absent when
   *  the row did not keep it. */
  worksTotal?: number;
};

/** `ORCID_COMPARE_VIEW`: another scholar who is a strong match for the iD on
 *  file, with their own evidence row for it. Only people the viewer may see. */
export type OrcidAlsoFits = {
  cwid: string;
  name: string;
  slug: string | null;
  department: string | null;
  /** Their confirmed publications. */
  reciterTotal: number;
  /** The iD they have on file, if any (never this one). */
  onFile: string | null;
  row: OrcidQueueRow;
};

/** One reason on the card; `other_strong` names the people. */
export type OrcidRecheckReasonDetail = {
  code: OrcidRecheckReason;
  others?: Array<{
    /** cwid, name and department are null with `outOfScope`. */
    cwid: string | null;
    name: string | null;
    department: string | null;
    /** A unit administrator's card: this person is outside their units. */
    outOfScope?: true;
  }>;
  /** `flagged`: the note on the newest flag, when it has one. */
  note?: string;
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
  /** `ORCID_COMPARE_VIEW`: the other scholars of the `other_strong` reason who
   *  are in the viewer's scope, strongest first. */
  alsoFits?: OrcidAlsoFits[];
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
  /** `ORCID_COMPARE_VIEW`. Who confirmed it: values of a row's `by`. */
  by: string[];
  /** `ORCID_COMPARE_VIEW`. The "Why" chip: rows listed under this reason. */
  why: OrcidWhyChip | "other" | null;
  /** `ORCID_COMPARE_VIEW`. The scholar's primary department, as the list row
   *  carries it (no division, center or institution: no read of its own). */
  departments: string[];
};

export const EMPTY_ORCID_CONFIRMED_FILTER: OrcidConfirmedFilter = {
  q: "",
  hows: [],
  evidence: [],
  rechecked: null,
  by: [],
  why: null,
  departments: [],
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
  skip?: "hows" | "evidence" | "rechecked" | "by" | "why" | "departments",
): boolean {
  if (!matchesConfirmedSearch(r, f.q)) return false;
  if (skip !== "hows" && f.hows.length > 0 && !f.hows.includes(howGroup(r.how))) return false;
  if (skip !== "evidence" && f.evidence.length > 0 && !f.evidence.includes(r.band ?? "none"))
    return false;
  if (skip !== "rechecked" && f.rechecked !== null && (f.rechecked === "yes") !== r.rechecked)
    return false;
  if (skip !== "by" && f.by.length > 0 && !f.by.includes(r.by ?? "")) return false;
  if (
    skip !== "departments" &&
    f.departments.length > 0 &&
    !f.departments.includes(r.department ?? "")
  )
    return false;
  if (skip !== "why" && f.why !== null) {
    const w = primaryWhy(r);
    // "other": a reason with no chip of its own (evidence now weak, no source left, …).
    if (f.why === "other" ? w === null || isOrcidWhyChip(w) : w !== f.why) return false;
  }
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

/** `ORCID_COMPARE_VIEW`: how the list is grouped. The three "None" options are
 *  the sorts the list had before it was grouped. */
export const ORCID_CONFIRMED_GROUPS = ["reason", "dept", "weakest", "recent", "name"] as const;
export type OrcidConfirmedGroup = (typeof ORCID_CONFIRMED_GROUPS)[number];

export const ORCID_CONFIRMED_GROUP_LABEL: Record<
  OrcidConfirmedGroup,
  { label: string; hint: string }
> = {
  reason: { label: "Reason", hint: "Why each iD is worth a second look" },
  dept: { label: "Department", hint: "Work one department at a time" },
  weakest: { label: "None, weakest evidence first", hint: "The iDs most likely to be wrong" },
  recent: { label: "None, recently confirmed", hint: "Latest confirmation first" },
  name: { label: "None, name A–Z", hint: "By surname" },
};

export type OrcidConfirmedGroupRows = {
  key: string;
  /** The heading; null = the list is not grouped. */
  label: string | null;
  rows: OrcidConfirmedRow[];
};

/**
 * `ORCID_COMPARE_VIEW`: the rows as the list shows them. By reason: one group
 * per "Why" chip in its order, each row under its first reason, then the rows
 * whose first reason has no chip, then the rows with none; weakest evidence
 * first inside a group. By department: one group per department. Otherwise one
 * unnamed group in that sort. Empty groups are left out. Pure.
 */
export function groupConfirmed(
  rows: readonly OrcidConfirmedRow[],
  group: OrcidConfirmedGroup,
): OrcidConfirmedGroupRows[] {
  if (group === "reason") {
    const weakest = compareConfirmed("weakest");
    const of = (key: string, label: string, keep: (r: OrcidConfirmedRow) => boolean) => ({
      key,
      label,
      rows: rows.filter(keep).sort(weakest),
    });
    return [
      ...ORCID_WHY_CHIPS.map((c) => of(c, ORCID_WHY_LABEL[c], (r) => primaryWhy(r) === c)),
      of("other", ORCID_WHY_OTHER_LABEL, (r) => {
        const w = primaryWhy(r);
        return w !== null && !isOrcidWhyChip(w);
      }),
      of("none", "No reason to recheck", (r) => primaryWhy(r) === null),
    ].filter((g) => g.rows.length > 0);
  }
  if (group === "dept") {
    const out: OrcidConfirmedGroupRows[] = [];
    for (const r of [...rows].sort(compareConfirmed("dept"))) {
      const label = r.department ?? "No department";
      const last = out[out.length - 1];
      if (last && last.label === label) last.rows.push(r);
      else out.push({ key: label, label, rows: [r] });
    }
    return out;
  }
  return rows.length === 0
    ? []
    : [{ key: group, label: null, rows: [...rows].sort(compareConfirmed(group)) }];
}
