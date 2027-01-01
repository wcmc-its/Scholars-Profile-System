"use client";

/**
 * CTL sponsor match — paste a commercial sponsor's description (an email or a
 * call transcript), rank WCM researchers on topical fit ALONE. One POST to
 * `/api/edit/matcha`; no stage axis, no ESI, no intake queue — those axes belong
 * to the Funding matcher, whose URL-scrape intake cannot take a sponsor's email
 * in the first place, which is why this is a separate surface at all.
 *
 * THE SLIDERS DO NOT TALK TO THE SERVER. The response carries the decomposed score
 * inputs — each concept's editable `centrality` and fixed `weightFactor`, and each candidate's
 * per-concept `rank` — so a slider move re-ranks the ALREADY-FETCHED candidates with
 * `rerankCandidates`, in a `useMemo`, in the browser. That is the UI ⇄ ranker contract's
 * central invariant (`lib/api/sponsor-match-contract.ts`), and it is why there is no
 * "Re-rank" button here: re-ranking is not an action, it is a render.
 *
 * PR #1673 did the opposite — it re-POSTed the description with edited concepts on every
 * drag, so each drag re-ran up to 8 concepts × paged `searchPeople` (seconds, not live).
 * If you find yourself adding a fetch inside a slider handler, re-read the contract.
 *
 * Rows are a deliberately minimal cut of the Funding-matcher row (that markup is not
 * exported and carries stage/ESI/CSV machinery this surface rejects): linked name →
 * public profile, title/department, a fit tier, the concepts the person actually matched,
 * and a CTL-IP badge when they already hold licensable IP. On top of that:
 *  - client-side FACETS (department / matched concept / CTL-IP) over the long server list
 *    — narrowing never re-queries, and each row keeps its live rank so "#7 overall" stays
 *    legible under a filter;
 *  - a search HISTORY that is now SERVER-SIDE and shared (#6d). It used to live in the
 *    officer's own localStorage, on the stated grounds that descriptions are commercially
 *    sensitive and the server never persisted them. That rule turned out to rest on nothing but
 *    the comment asserting it, and the cost of keeping it was high: the λ preference weighting
 *    cannot be tuned without REAL sponsor text, and a private per-browser list could not tell an
 *    officer that a colleague had already run this sponsor. Searches are now retained, the panel
 *    SAYS SO where they are listed, and any of them can be deleted — which erases the text for
 *    good, because the result cache deliberately holds none of it.
 *
 * VISUAL: skinned to `sponsor-match-scholars.html`, but to that mockup's INFORMATION design and
 * token values only — not its chrome. The mockup is drawn as the PUBLIC Scholars site (Cornell-red
 * header, serif title, a white card per candidate); this is an `/edit` console surface that sits
 * next to `/edit/grant-matcha` under the Apollo bar, so it keeps the console's h1, its list
 * rows, and its two-column shell. The mockup's palette needed no translation: it was authored from
 * this app's own tokens (its `--accent #2C4F6E` IS `--color-accent-slate`, its shadow IS
 * `--apollo-shadow-card`), so the reskin adds no new CSS.
 *
 * TWO MOCKUP ELEMENTS ARE DELIBERATELY NOT BUILT, because the contract forbids them:
 *  - the fit METER (a bar of `fusedScore / topScore`) — that is the raw fused score, drawn. The
 *    score never reaches the DOM; the tier pill is the sanctioned abstraction for it.
 *  - the rarity badge's NUMBER and the word "common" — `weightFactor` is a claim about the
 *    RANKING and must not be shown, and "common" is unsayable because absent ≠ zero for the 40%
 *    of descriptors with no coverage row.
 * Career stage and clinician status HAVE a producer (#1654) and render as the mockup's two
 * remaining facet groups; each hides itself when no ranked row carries the measure, so an absent
 * signal still shows nothing rather than a lie.
 *
 * SPONSOR PREFERENCES (#1654) are the one thing here that touches the ranking rather than the
 * view. The route ships the non-topical asks it read out of the paste ("early-career
 * physician-scientists"); this panel feeds the active ones to the contract's `preferenceBoost`
 * and re-ranks live, on the same code path as a slider. They are a NUDGE, bounded by
 * `PREFERENCE_LAMBDA` — a preference can lift a near-miss over a marginally better topical
 * match, never a weak match over a strong one. Every detected ask is checked by default and can
 * be unchecked, because an extractor that reads an ask the sponsor never made must not be able
 * to skew a ranking with no way for the officer to say so.
 */
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  Download,
  ExternalLink,
  FileText,
  Info,
  Lock,
  Mail,
  Loader2,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Trash2,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { exampleGroups } from "@/lib/edit/matcha-examples";
import { ClickTip, TIP_DOT } from "@/components/ui/click-tip";
import { HoverTooltip } from "@/components/ui/hover-tooltip";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  conceptWeight,
  assessMatchSignal,
  candidateFitTier,
  fitAnchorScore,
  fitTier,
  hasMatchEvidence,
  matchedConcepts,
  preferenceBoost,
  PREFERENCE_LAMBDA,
  rareTerms,
  staleBefore,
  hiddenBefore,
  TIER_GOOD,
  rerankCandidates,
  askTitleFrom,
  TITLE_ORG_JOIN,
  type CulledConcept,
  type RecencyMode,
  type MatchaCandidate,
  type MatchaConcept,
  type MatchaEmergingWork,
  type MatchaResponse,
  type MatchaPreference,
  type MatchSignal,
  type MatchaMeasures,
  RESEARCHER_TYPE_LABEL,
  type GrantCandidate,
} from "@/lib/api/matcha-contract";
import type { CareerStage } from "@/lib/career-stage";
import {
  RESEARCH_TYPE_LABELS,
  RESEARCH_TYPE_MIN_PUBS,
  RESEARCH_TYPE_YEARS,
  isResearchTypeChecked,
  toggleResearchTypeValue,
} from "@/lib/research-type";
import {
  briefExportFields,
  matchaExportFilename,
  sheetBriefFields,
  sheetEmergingWork,
  type MatchaExportRow,
  type MatchaSheetRow,
} from "@/lib/edit/matcha-export";
import { methodologyHref } from "@/lib/methodology-anchors";
import {
  briefAngle,
  requestMethodLabels,
  briefWhy,
  firstSentence,
  type BriefRecords,
  type BriefWire,
} from "@/lib/edit/matcha-brief-types";
import {
  MAILTO_SOFT_LIMIT,
  addressList,
  buildGroupEmail,
  buildMailto,
  emailFocus,
} from "@/lib/edit/matcha-email";
import { TargetedEmailDialog, type TargetedPerson } from "@/components/edit/matcha-targeted-dialog";
import {
  formatBriefDate,
  type BriefPatch,
  type BriefRowProps,
  type BriefState,
  type CompactBriefLine,
} from "@/components/edit/matcha/brief-panel";
import { CompactRow } from "@/components/edit/matcha/compact-row";
import { DetailPanel } from "@/components/edit/matcha/detail-panel";
import { EmergingOnAsk, EmergingOnAskBody } from "@/components/edit/matcha/evidence-blocks";
import { VerdictBar, useFeedbackKeys, useMatchaFeedback } from "@/components/edit/matcha/feedback";
import {
  ConfirmDeleteSearch,
  RecentSearchesTable,
  type Submission,
} from "@/components/edit/matcha/recent-searches-table";
import { RequestStrip, topicTitle } from "@/components/edit/matcha/request-strip";
import { ResearcherRow } from "@/components/edit/matcha/researcher-row";
import { ResultsList } from "@/components/edit/matcha/results-list";
import { ResultsRail } from "@/components/edit/matcha/results-rail";
import { ResultsToolbar } from "@/components/edit/matcha/results-toolbar";
import { SelectionBar } from "@/components/edit/matcha/selection-bar";
import {
  GRANT_TABLE_COLUMNS,
  PurposeContext,
  RevisedListContext,
  TIER_CLASS,
  TIER_LABEL,
  candidateTitleLine,
  formatSubmittedDate,
  type EligBadge,
} from "@/components/edit/matcha/shared";
import { readOverviewStream } from "@/lib/edit/overview-stream";
import type { EligibilityRequirements } from "@/lib/funding/screening";
import {
  careerStageLabel,
  roleCategoryLabel,
  deadlineLabel,
  dueUrgency,
  formatUsd,
} from "@/lib/match-display";
import { extractLastNameSort } from "@/lib/name-sort";
import { profilePath } from "@/lib/profile-url";
import {
  DEFAULT_MATCHA_PURPOSE,
  MATCHA_PURPOSES,
  type MatchaBriefStyle,
  type MatchaPurpose,
  type MatchaPurposeAccess,
  factPartsFor,
  rowFactPartsFor,
} from "@/lib/edit/matcha-purposes";
import {
  clinicalBacking,
  MATCHA_FACT_FILTERS,
  type MatchaFactFilter,
  type MatchaPersonFacts,
  newestPaperLine,
  translationalFlag,
} from "@/lib/edit/matcha-person-facts";
import { markPaste, markedConceptCount } from "@/lib/matcha-paste-highlight";
import { Caret } from "@/components/ui/caret";

/** What a people search answered, for a caller that acts on the search it just ran. */
type SearchAnswer = {
  /** Null when the search could not be stored. */
  submissionId: string | null;
  concepts: MatchaConcept[];
  preferences: MatchaPreference[];
  titleSummary: string | undefined;
  requester: string | undefined;
  titleOverride: string | null;
  requesterOverride: string | null;
};

type Status =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "ok" }
  | { kind: "error"; message: string };

/** Whose retained searches this list holds — the SERVER's verdict, not a second one derived from
 *  the page's session (§9). `"all"` only for a superuser; everything else is the viewer's own. */
type HistoryScope = "all" | "own";

/** Facet groups stay scannable: top-N by researcher coverage. As a vertical checkbox panel
 *  (rather than the old wrapping chip row) an uncapped department list runs to ~20 rows on a
 *  broad paste and swamps the rail — and the tail is all count-1 departments, which are the
 *  least useful thing to filter by. Both groups cap the same way. */
/** #1780 Phase 2 — total-term ceiling once the officer manually adds culled terms. Mirrors the
 *  spine's `MAX_TERMS_WITH_INCLUDES`; the chips disable when the searched set reaches it. */
const MAX_TERMS_WITH_INCLUDES = 12;
const CONCEPT_FACET_MAX = 12;
const DEPT_FACET_MAX = 12;

/** A RENDER cap, and nothing else. It is applied to the FILTERED rows (see `visible`), so it
 *  bounds how many rows we mount — never which candidates a filter or a facet can see.
 *
 *  It used to sit inside `ranked`, which silently made it all three: every facet counted, and
 *  every filter searched, only the top 100 of a pool that runs to ~800. "Holds a licensed technology:
 *  9" meant 9 of the top 100, not 9 of the pool, and a CTL holder at rank 101 was unreachable
 *  by the one filter this console exists for. Facet over the pool; cap what you paint. */
const RESULT_MAX = 100;

/** What the tool does (round-2 §3, user-authored 2026-07-17 — "people will not understand the full
 *  scope"). It names the input shapes and says the output is ranked people with openable evidence
 *  you can re-weight. The always-visible subtitle was removed in the warm-palette redesign — this
 *  copy now backs the h1's hover `ⓘ` (the "on the page" explainer; the nav-tab hover serves the
 *  "before you land" moment). Keep it verbatim: §5 of the redesign handoff quotes this exact text.
 *  ⚠ "Recommendations, not endorsements" was dropped DELIBERATELY (user, 2026-07-17), not lost —
 *  do not re-add it here on the assumption that its absence is an oversight. (It last stood on the
 *  Funding matcher, retired by the find-researchers sunset.) */
const MATCHA_BLURB =
  "Paste any ask — a funding call, a request for collaborators, an email, a few bullet points. Matcha pulls out the topics and methods it's really asking for, weighs how much each one matters, and ranks scholars by fit across all of them. Every recommendation comes with the evidence behind it, and you can adjust the weights to re-rank on the spot.";

/** Three numbers, and they are three DIFFERENT things: how many rows we painted, how many the
 *  filters matched, how many are in the pool. The old header printed two of them as if they
 *  were one ("100 of 100 researchers", while the history row beside it said 430). Say all
 *  three, or say the one that is true.
 *
 *  `gateHidden` (Grant Matcha) is what the hard eligibility gate dropped from `matched` — and
 *  `matched` is the POST-gate count. The header once passed the pre-gate count there, which put
 *  two pipelines in one phrase: a postdoc-only gate over a faculty pool rendered "Top 0 of 77"
 *  above an empty list. When the gate is hiding anyone, `matched` is named "eligible" and the
 *  hidden count is said out loud, so every number in the phrase comes from one stage. */
export function resultsSummary(
  shown: number,
  matched: number,
  pool: number,
  gateHidden = 0,
): string {
  const head = shown < matched ? `Top ${shown} of ${matched}` : `${matched}`;
  if (gateHidden > 0) {
    // `matched + gateHidden` is the pre-gate filter-match count, so `< pool` still means "an
    // earlier stage (the year window or the facet filters) is ALSO narrowing" — the only case
    // that earns naming the pool.
    const base =
      matched + gateHidden < pool ? `${head} matching · ${pool} ranked` : `${head} eligible`;
    return `${base} · ${gateHidden} filtered by eligibility`;
  }
  if (matched < pool) return `${head} matching · ${pool} ranked`;
  return `${head} researcher${matched === 1 ? "" : "s"}`;
}

/** Coverage 7.17e-4 → "about 1 in 1,400 papers". Reads better than a fraction in a tooltip. */
function oneInN(coverage: number): string {
  return `about 1 in ${Math.round(1 / coverage).toLocaleString()} Weill Cornell papers`;
}

/** Sort is presentation only — it reorders the rows, it never changes a rank. The mockup's
 *  `Seniority` option is now producible (#1654) but deliberately not added here: the two
 *  shipped sorts answer "who fits" and "find a name", and a seniority SORT would bury the
 *  best match under the most senior one. Career stage is a FILTER instead — it narrows the
 *  pool without reordering fit. */
const SORT_TABS = [
  { key: "fit", label: "Fit" },
  { key: "name", label: "Name" },
] as const;
type SortKey = (typeof SORT_TABS)[number]["key"];

/** D8 — Detailed (the full evidence card) vs Compact (one scannable row per scholar). */
type Density = "detailed" | "compact";
const DENSITY_KEY = "sponsor-match-density";
/** The last purpose used (`localStorage`). */
export const PURPOSE_KEY = "matcha-purpose";

/** Grant-path reskin (Matcha Redesign.dc.html) — the artboard's segmented pill: greige track,
 *  white active segment with a shadow. CHROME ONLY: every control keeps its role/aria wiring,
 *  and `/edit/matcha` (no `eligibility`) keeps its detached-pill chrome verbatim. */
const SEG_TRACK =
  "border-apollo-border bg-apollo-surface-2 inline-flex items-center rounded-lg border p-[3px]";
const segClass = (active: boolean) =>
  `rounded-md px-2.5 py-1 text-[12.5px] transition-colors ${
    active
      ? "bg-white font-semibold text-foreground shadow-[0_1px_2px_rgba(34,30,28,0.1)]"
      : "text-foreground/80 hover:text-foreground"
  }`;

/** D3 — the recency dial. Stays DETACHED pills: it is a three-mode dial with a year sub-control, not
 *  a clean binary, so it does not conjoin the way the density and sort pairs now do (see the header).
 *  "Since" carries a year, so it opens on a sensible cutoff and offers a span back from today. */
const RECENCY_TABS = [
  { key: "any", label: "Any" },
  { key: "recent", label: "Prefer recent" },
  { key: "since", label: "Since" },
] as const;
const RECENCY_SINCE_DEFAULT_AGE = 5;
const RECENCY_SINCE_SPAN = 15;

/** Facet order is the career ladder, not a count ranking — a stage list that reordered itself
 *  per search would be unreadable. */
const CAREER_STAGE_ORDER: readonly CareerStage[] = ["grad", "postdoc", "early", "mid", "senior"];

function toggled<T extends string>(set: ReadonlySet<T>, value: T): Set<T> {
  const next = new Set(set);
  if (next.has(value)) next.delete(value);
  else next.add(value);
  return next;
}

/** The sponsor console's default person-type selection (a `roleCategoryLabel` value). */
const DEFAULT_PERSON_TYPE = roleCategoryLabel("full_time_faculty");

/** "Funded, kind unclear": a research award as PI, but too few first/last-author papers of
 *  either kind to say which (archetype `funded_investigator`). Also the export's Research kind
 *  cell for that person. */
const KIND_FUNDED = "Funded, kind unclear";
const KIND_NONE = "No research activity found";

/**
 * The Research filter: one nested group in place of the old flat "Researcher type" and "Research
 * kind" groups. Keys, not labels, because "Physician-scientist" sits under both parents.
 *
 * A parent selects everyone with that kind; a child narrows to physicians (`isPhysician`) or
 * non-physicians within it. A person with both kinds counts under both parents. The per-person
 * label (`researcherType`) is untouched: it stays on the card, the brief and the export.
 */
type ResearchKey =
  | "lab"
  | "lab:physician"
  | "lab:other"
  | "clinical"
  | "clinical:physician"
  | "clinical:other"
  | "funded"
  | "none";

const RESEARCH_PARENTS: readonly {
  key: ResearchKey;
  label: string;
  children: readonly { key: ResearchKey; label: string }[];
}[] = [
  {
    key: "lab",
    label: RESEARCH_TYPE_LABELS.lab,
    children: [
      { key: "lab:physician", label: RESEARCHER_TYPE_LABEL.physician_scientist },
      { key: "lab:other", label: RESEARCHER_TYPE_LABEL.basic_scientist },
    ],
  },
  {
    key: "clinical",
    label: RESEARCH_TYPE_LABELS.clinical,
    children: [
      { key: "clinical:physician", label: RESEARCHER_TYPE_LABEL.physician_scientist },
      { key: "clinical:other", label: RESEARCHER_TYPE_LABEL.clinical_researcher },
    ],
  },
  { key: "funded", label: KIND_FUNDED, children: [] },
  { key: "none", label: KIND_NONE, children: [] },
];

/** Chip text: "Laboratory researcher" or "Laboratory researcher: Physician-scientist". */
const RESEARCH_CHIP_LABEL: ReadonlyMap<string, string> = new Map(
  RESEARCH_PARENTS.flatMap((p) => [
    [p.key, p.label] as const,
    ...p.children.map((c) => [c.key, `${p.label}: ${c.label}`] as const),
  ]),
);

/** The sponsor console's default: laboratory research only. Funded-but-kind-unknown is left out
 *  because on a staging run it admitted clinical chiefs at the top of an industry ask; it and
 *  clinical research stay one click away. */
const DEFAULT_RESEARCH: ReadonlySet<string> = new Set<ResearchKey>(["lab"]);

/** The Research keys this candidate matches. Empty when `researchKinds` is absent (an older
 *  stored run): not computed, so it can satisfy no Research filter. A missing `isPhysician`
 *  matches the parent only. */
function researchKeys(m: MatchaMeasures | undefined): ResearchKey[] {
  if (!m?.researchKinds) return [];
  const keys: ResearchKey[] = [];
  for (const k of m.researchKinds) {
    keys.push(k);
    if (m.isPhysician === true) keys.push(`${k}:physician`);
    else if (m.isPhysician === false) keys.push(`${k}:other`);
  }
  if (m.researchKinds.length === 0)
    keys.push(m.researcherType === "funded_investigator" ? "funded" : "none");
  return keys;
}

/** Toggle one Research box (`toggleResearchTypeValue`): a ticked parent reads as both children
 *  ticked, unticking one child leaves the other, ticking both children is the parent. */
function toggledResearch(set: ReadonlySet<string>, key: string): Set<string> {
  return new Set(toggleResearchTypeValue([...set], key));
}

/** The export's Research kind cell: the kinds a person shows, joined with "; ". */
function researchKindLabels(m: MatchaMeasures | undefined): string[] {
  if (!m?.researchKinds) return [];
  return [
    ...(m.researchKinds.includes("lab") ? [RESEARCH_TYPE_LABELS.lab] : []),
    ...(m.researchKinds.includes("clinical") ? [RESEARCH_TYPE_LABELS.clinical] : []),
    ...(m.researcherType === "funded_investigator" ? [KIND_FUNDED] : []),
  ];
}

/** The one count line over the revised list. `inScope` is everyone ranked for the ticked person
 *  types; `shown` is what the other filters leave. */
export function peopleSummary(shown: number, inScope: number, fullTimeOnly: boolean): string {
  const noun = fullTimeOnly ? "full-time faculty" : inScope === 1 ? "person" : "people";
  return shown < inScope ? `${shown} of ${inScope} ${noun}` : `${inScope} ${noun}`;
}

/** The detail panel's rank. With a filter on it gives both: where the person stands among the
 *  rows shown (the row's own number) and among everyone in scope. `numbered` is false under the
 *  A to Z sort, where rows carry no number. */
/** The detail panel's two lines about where the person sits: `nav` between its previous and
 *  next buttons ("1 of 26 shown" when a filter hides some of the scope, else "4 of 89"), and
 *  `rank` on the fit row ("Ranked 4 of 89 full-time faculty"). */
export function detailPosition(
  position: number | null,
  shown: number,
  rank: number | null,
  inScope: number,
  noun: string,
): { nav: string | null; rank: string } {
  return {
    nav: position == null ? null : `${position} of ${shown}${shown < inScope ? " shown" : ""}`,
    rank: rank == null ? "Not in the list shown" : `Ranked ${rank} of ${inScope} ${noun}`,
  };
}

/** The copy list (`purposeCfg.copyList`): per person the name, the title line and the write-up,
 *  as plain text, a blank line between people. A missing line is left out. */
export function copyListText(
  people: readonly {
    name: string;
    titleLine?: string | null;
    /** Press: the newest paper on the topic (`newestPaperLine`). */
    hook?: string | null;
    summary?: string | null;
  }[],
): string {
  return people
    .map((p) =>
      [p.name, p.titleLine, p.hook, p.summary]
        .map((l) => l?.trim())
        .filter(Boolean)
        .join("\n"),
    )
    .join("\n\n");
}

/**
 * A–Z by SURNAME — the only order an officer scanning for a name expects, and the one this sort
 * did not have: it compared `name`, so "Name" meant by FIRST name.
 *
 * `lastNameSort` is the ETL's own key (lowercased, suffix-stripped), not a split of `name`. Do not
 * be tempted back to `name.split(" ").pop()`: that lands on the suffix for "… Jr", on the
 * postnominals for "… MD, PhD", and on the wrong half of a particle surname — and it would fail
 * exactly on the names it is hardest to notice failing on.
 *
 * ONE KEY PER ROW, ALWAYS — this comparator must be TOTAL, and a keyed-vs-unkeyed split is not.
 * An earlier shape compared surnames only when BOTH rows carried the key and fell back to the full
 * name otherwise; that is two comparators over one list, and it admits a real 3-cycle: given
 * `Zoe Abbott`(abbott), `Bob Unindexed`(none), `Alice Zephyr`(zephyr) you get abbott<zephyr,
 * "Alice Zephyr"<"Bob Unindexed", "Bob Unindexed"<"Zoe Abbott" — so a single UNKEYED row silently
 * inverts the A–Z order of two fully KEYED ones, differently depending on the fit order it arrived
 * in. `Array.prototype.sort` on an inconsistent comparator is implementation-defined, so the same
 * pool could order differently run to run.
 *
 * So an absent key is re-derived with `extractLastNameSort` — the ETL's OWN function
 * (`search-index-docs.ts` builds the field with it), not a guess. That is the whole reason this
 * helper is dependency-free and shared. It is a reindex-window fallback: normally the key is on
 * the wire and this never fires.
 *
 * ⚠ Note `extractLastNameSort` returns "" (never null) for a blank name, so an emptiness check
 * cannot be `!= null` — "" is a live string that sorts AHEAD of every real surname. Falsy-check it.
 *
 * Equal surnames tie-break on the full name, so siblings order deterministically instead of by
 * whatever order the ranker happened to fuse them in.
 *
 * Two consequences of the re-derivation, both wanted:
 *   - The BESPOKE engine ships no `lastNameSort` at all (`bespokeToCandidate` in the route emits
 *     `name` only), so under a keyed-only comparator that whole engine silently reverted to
 *     first-name order with nothing in the UI to say so. It re-keys off `name`, which IS the
 *     `preferredName` the ETL itself feeds `extractLastNameSort`, so it now sorts correctly too.
 *   - This orders with `localeCompare`, while the PUBLIC People search sorts server-side on
 *     `{ lastNameSort: "asc" }` — OpenSearch keyword BYTE order. Same field, different collation:
 *     an accented surname sorts near its unaccented neighbour here and after "zzz" there. That is
 *     a real divergence and this side is the better behaviour; do not "fix" it into byte order.
 */
function surnameKey(c: MatchaCandidate): string {
  const key = c.lastNameSort?.trim();
  return key ? key : extractLastNameSort(c.name);
}

function compareByName(a: MatchaCandidate, b: MatchaCandidate): number {
  return surnameKey(a).localeCompare(surnameKey(b)) || a.name.localeCompare(b.name);
}

/** Save a Blob under `filename` (the export route's response). */
function downloadBlob(filename: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

// `EligibilityRequirements` moved to `lib/funding/screening.ts` beside `requirementsFrom`
// (browse data-wiring 2026-08 — the list route derives eligibility labels server-side and must
// not import a client component). Re-exported so this panel's consumers keep importing it here.
export type { EligibilityRequirements };

/** Copy for the ask card's thin-match caution, keyed on `assessMatchSignal`'s `reason` — see
 *  `MatchSignal`'s doc comment in matcha-contract.ts for what each case means. */
const THIN_SIGNAL_COPY: Record<Extract<MatchSignal, { thin: true }>["reason"], string> = {
  "single-broad-concept":
    "This match is based on a single broad concept — it may surface anyone who touches the general category, not the funder's specific target.",
  "single-bare-method":
    "This match is based on a single method with nothing to narrow it — it may surface anyone using that method, regardless of disease or population.",
};

export function MatchaPanel({
  initialDescription,
  autoRun,
  grantMatcha = false,
  eligibility,
  allowEditPaste = true,
  sourceUrl,
  matchaBrief = false,
  purposes,
  feedbackUser,
}: {
  /** Grant Matcha — seed the ask from an opportunity's title + synopsis so the officer lands on
   *  the extracted concepts + ranked researchers instead of a blank textarea. */
  initialDescription?: string;
  /** Run the seeded ask once on mount (opportunity → people). No-op without initialDescription. */
  autoRun?: boolean;
  /** Grant Matcha (increment 3) — show the people|grants target toggle. Server-computed from
   *  `GRANT_MATCHA`; the API route re-checks the flag as the real boundary. */
  grantMatcha?: boolean;
  /** Grant Matcha — THIS opportunity's eligibility requirements. Presence is the whole gate:
   *  absent ⇒ `/edit/matcha`, which renders no eligibility axes, filters nobody, and does not
   *  ask the route for signals. The rail is RELEVANCE-DRIVEN — an axis renders only when the
   *  opportunity actually carries that requirement, so most opportunities show 0–2 axes. */
  eligibility?: EligibilityRequirements;
  /** Default true (`/edit/matcha`, search): the ask IS user-typed, so editing it back is the
   *  point. Grant Matcha seeds the ask from the opportunity record — source-originated data,
   *  not user input — so `grant-matcha-panel.tsx` passes `false` and drops "Edit paste"
   *  (redesign 2026-08, owner: "editing the paste doesn't make sense" for that case).
   *  `/edit/matcha`'s own paste-an-email flow is unaffected either way. */
  allowEditPaste?: boolean;
  /** Grant Matcha — the opportunity's own landing page, off the SAME detail fetch that seeds
   *  the ask (`grant-matcha-panel.tsx`). Read ONLY by the nothing-extracted empty state (the
   *  NIGMS RM1 case), where the FOA's full text is the recovery path and this is the link to
   *  it. Absent — the email path, or an opportunity without one — renders exactly as before. */
  sourceUrl?: string | null;
  /** Matcha Phase 3 — per-PI briefs + search Rename. Server-computed from `MATCHA_BRIEF` (the
   *  brief route re-checks it). Off ⇒ the panel renders exactly as before. */
  matchaBrief?: boolean;
  /** The purposes this sign-in may use and the one it opens on (`matchaPurposesFor`, computed
   *  on the server from `MATCHA_PURPOSES`; the data route re-checks). Absent, or one purpose:
   *  no picker, and the panel renders exactly as before. */
  purposes?: MatchaPurposeAccess;
  /** Matcha feedback: who the on/off choice is remembered for. Server-computed, present only
   *  while `MATCHA_FEEDBACK` is not off (the feedback route re-checks it and says whether this
   *  person is offered it). Absent: the panel renders exactly as before. */
  feedbackUser?: string;
} = {}) {
  const [purpose, setPurpose] = useState<MatchaPurpose>(
    purposes?.opensOn ?? DEFAULT_MATCHA_PURPOSE,
  );
  const purposeCfg = MATCHA_PURPOSES[purpose];
  // The last purpose used, remembered in this browser (Paul, 12-05): the Development group opens
  // on Industry, so a gift officer would otherwise land on the wrong tab every visit. Restored
  // after mount (the idle page is server-rendered with `opensOn`), only to a purpose this sign-in
  // may use, and not when the page opens straight into a search (`initialDescription`).
  // ponytail: per browser, not per person; a stored preference if staff use several machines.
  const purposeRestoredRef = useRef(false);
  useEffect(() => {
    if (!purposes || purposes.available.length < 2) return;
    if (!purposeRestoredRef.current) {
      purposeRestoredRef.current = true;
      const saved = window.localStorage.getItem(PURPOSE_KEY);
      const usable = purposes.available.find((p) => p === saved);
      if (usable && usable !== purpose && !initialDescription) {
        setPurpose(usable);
        return;
      }
    }
    window.localStorage.setItem(PURPOSE_KEY, purpose);
  }, [purpose, purposes, initialDescription]);
  // Sign-in permissions (the server refuses the same); absent `purposes` is Matcha as it was.
  const canDownload = purposes?.canDownload ?? true;
  const canEmail = purposes?.canEmail ?? true;
  const canReport = purposes?.canReport ?? true;
  const [description, setDescription] = useState(initialDescription ?? "");
  // "Try an example": a menu over the box, grouped by purpose (the current one open, the others
  // one click away). Picking one fills the box and never searches: Press and Technical draft
  // write-ups on their own once results show. `loadedExample` is the picked topic, for the
  // "Example loaded" note; emptying the box drops it.
  const [examplesOpen, setExamplesOpen] = useState(false);
  const [examplesGroup, setExamplesGroup] = useState<MatchaPurpose | null>(null);
  const [loadedExample, setLoadedExample] = useState<string | null>(null);
  const descriptionRef = useRef<HTMLTextAreaElement>(null);
  // Grant Matcha — which corpus this ask searches. "grants" POSTs `{ target: "grants" }` and
  // renders GrantCandidate cards; "people" is the original sponsor→researcher path. Toggle is only
  // reachable when `grantMatcha`, so this is pinned to "people" on the dark surface.
  const [target, setTarget] = useState<"people" | "grants">("people");
  const [grantCandidates, setGrantCandidates] = useState<GrantCandidate[]>([]);
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  // The paste is EDITABLE until a search commits, then the ask (title + read-only, highlighted
  // request + Edit/Re-run) takes its place — the mockup's "THE ASK" section. "Edit paste"
  // flips this back to the textarea. Starts true (nothing searched yet).
  const [editing, setEditing] = useState(true);
  // D11 — the read-only paste clamps to ~4 lines until the officer asks for the rest. Reset per
  // search so a new paste always starts clamped.
  const [showFullText, setShowFullText] = useState(false);
  // Grant-path reskin — the highlighted source text sits behind a collapsed-by-default
  // disclosure ("Show source text with matched concepts"). Reset per search like the clamp
  // above; unused (always false, nothing reads it) on `/edit/matcha`, where the paste stays
  // inline.
  const [showSource, setShowSource] = useState(false);
  const [history, setHistory] = useState<Submission[]>([]);
  /** Defaults to `"own"` so a response without a `scope` never renders a submitter column the
   *  server did not authorise — the same fail-closed direction the route's `where` takes. */
  const [historyScope, setHistoryScope] = useState<HistoryScope>("own");
  // Recent-searches drawer (Matcha.dc.html) — one controlled Sheet, opened from every path.
  // Its search, scope and per-row menu/confirm state touch nothing else on the page.
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerQuery, setDrawerQuery] = useState("");
  const [drawerScope, setDrawerScope] = useState<"everyone" | "mine">("everyone");
  const [recentMenuFor, setRecentMenuFor] = useState<string | null>(null);
  const [recentConfirmFor, setRecentConfirmFor] = useState<string | null>(null);
  const [deptSel, setDeptSel] = useState<ReadonlySet<string>>(new Set());
  const [conceptSel, setConceptSel] = useState<ReadonlySet<string>>(new Set());
  const [ctlOnly, setCtlOnly] = useState(false);
  // "For this purpose" (`purposeCfg.factFilters`). They read the per-person facts (and the
  // on-topic year), hide people and never re-rank. Null = the purpose's defaults
  // (`defaultFactFilters`), which a new run and a purpose switch return to.
  const [factSel, setFactSel] = useState<ReadonlySet<MatchaFactFilter> | null>(null);
  const factSelEffective = useMemo<ReadonlySet<MatchaFactFilter>>(
    () => factSel ?? new Set(purposeCfg.defaultFactFilters),
    [factSel, purposeCfg],
  );
  // #1654 — selection is keyed by the DISPLAY label (what FacetGroup renders and toggles),
  // so the filter compares labels too. One vocabulary, no id↔label map to drift.
  const [stageSel, setStageSel] = useState<ReadonlySet<string>>(new Set());
  // Research (nested; `ResearchKey`s). `null` = untouched, which means the DEFAULT selection on
  // the sponsor path (see `researchSelEffective`); an explicit empty set means "show everyone".
  const [researchSel, setResearchSel] = useState<ReadonlySet<string> | null>(null);
  // The .xlsx export is a server round trip; say so when it fails rather than download nothing.
  const [exportState, setExportState] = useState<"idle" | "pending" | "error">("idle");
  // What the last "Copy list" did, said once under the toolbar.
  const [copyNote, setCopyNote] = useState<string | null>(null);
  // Grant Matcha — the officer owns the predicate. The hard career-stage axis defaults ON (it IS
  // the opportunity's own rule); unchecking RELAXES it, interleaving the dropped people back into
  // the ranking by fit, badged — a client-side toggle over already-fetched candidates, never a
  // re-query (the Matcha invariant). The ESI boost is soft and hides nobody.
  const [stageGateOn, setStageGateOn] = useState(true);
  const [esiBoostOn, setEsiBoostOn] = useState(true);
  // Person type. `null` = untouched ⇒ the sponsor-path default (see `roleSelEffective`).
  const [roleSel, setRoleSel] = useState<ReadonlySet<string> | null>(null);
  const [sort, setSort] = useState<SortKey>("fit");
  // D8 — density, remembered across visits. Warm-palette redesign flipped the DEFAULT to compact:
  // officers land on the scannable list, and a compact row expands to its full card in place, so
  // nothing is lost. The initializer reads compact UNLESS localStorage pins detailed. Reading
  // localStorage here is safe — results only render after a client fetch (no server render reaches
  // this; the idle page has no list).
  const [density, setDensity] = useState<Density>(() =>
    typeof window !== "undefined" && window.localStorage.getItem(DENSITY_KEY) === "detailed"
      ? "detailed"
      : "compact",
  );
  useEffect(() => {
    if (typeof window !== "undefined") window.localStorage.setItem(DENSITY_KEY, density);
  }, [density]);
  // D3 — how much recency counts for THIS ask. NOT remembered like density: it is a property of the
  // sponsor's request, not of the officer, and carrying one ask's dial onto the next would silently
  // re-rank a fresh search. Default "recent" = D1's curve = what the server fused with, so the list
  // opens exactly as the ranker sent it; moving this re-ranks the already-fetched candidates in the
  // browser, like the centrality slider — no re-query.
  const [recency, setRecency] = useState<RecencyMode>("recent");
  // Revised rail: only "Published since" moves this (a year, or back to the default). The
  // Any / Prefer recent pair was removed: it weighs a person's latest paper on any subject,
  // which is this year for most people, so it barely moved the order.
  // Revised list: the one person open in the detail panel. Cleared by a new search, by the
  // person leaving the list, and by the panel's close button.
  const [detailCwid, setDetailCwid] = useState<string | null>(null);
  // The open person's brief or note has unsaved edits; moving on asks before discarding them.
  // The ref is for handlers, which must read it without waiting for a render; the state keeps
  // the panel open when the person leaves the list mid-edit.
  const detailDirtyRef = useRef(false);
  const [detailDirty, setDetailDirty] = useState(false);
  const onDetailDirty = useCallback((dirty: boolean) => {
    detailDirtyRef.current = dirty;
    setDetailDirty(dirty);
  }, []);
  /** What the officer was doing when asked about unsaved edits: opening another person (or
   *  closing), or something that replaces the results. */
  const [discardPrompt, setDiscardPrompt] = useState<
    { next: string | null } | { action: () => void; onKeep?: () => void } | null
  >(null);
  /** "Keep editing": the prompt goes and whoever asked is told nothing was discarded. */
  function keepEditing() {
    if (discardPrompt && "action" in discardPrompt) discardPrompt.onKeep?.();
    setDiscardPrompt(null);
  }
  /** Runs `action` now, or after the officer agrees to discard the open person's unsaved edits.
   *  Only the revised detail panel ever reports unsaved edits. */
  function guardUnsaved(action: () => void) {
    if (detailDirtyRef.current) setDiscardPrompt({ action });
    else action();
  }
  const currentYear = useMemo(() => new Date().getUTCFullYear(), []);
  // D8 — cwids force-expanded to the detailed card while in Compact mode (a row click). Cleared on
  // each new search: a previous run's expansions do not carry to different people.
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  // The shortlist — the people the officer picked out of THIS ask, and the default export.
  // Per-ask for the same reason `expanded` is, and it is the stronger case of the two: a cwid set
  // carried onto the next sponsor would export people that sponsor never asked about, under the
  // new ask's title, with the new ask's ranks. Cleared in `runSearch` beside `expanded`.
  //
  // Uncapped. The earlier design capped picks at 5–6, which was never a fact about shortlisting —
  // it was Compare's column budget. Compare is parked, and a spreadsheet has no columns to run out of.
  const [shortlist, setShortlist] = useState<ReadonlySet<string>>(new Set());
  // The two halves of the contract payload. `candidates` is fetched ONCE per search and
  // never refetched by a slider; `concepts` is the editable rail. Everything below is
  // derived from them.
  const [candidates, setCandidates] = useState<MatchaCandidate[]>([]);
  const [concepts, setConcepts] = useState<MatchaConcept[]>([]);
  // #1780 Phase 2 — the extractor's terms the cut did NOT search, offered as click-to-include
  // chips, and the terms the officer has clicked to add back. `included` is threaded into the NEXT
  // `runSearch` so the server force-pins them; both reset on a fresh paste (not on an add re-run).
  const [culled, setCulled] = useState<CulledConcept[]>([]);
  /** Emerging work matched to the ask (display only; recomputed on every response). */
  const [emerging, setEmerging] = useState<MatchaEmergingWork | undefined>(undefined);
  const [included, setIncluded] = useState<string[]>([]);
  // The extractor's essence title (org + focus). Stable across slider/preference edits — only
  // a new search replaces it — so the header does not churn as the officer tunes the ranking.
  const [titleSummary, setTitleSummary] = useState<string | undefined>(undefined);
  // Who is asking: the extractor's requester (same call as the title) and the officer's
  // correction of it (PATCH `{ submissionId, requester }`). The title reads "{requester} — {focus}".
  const [requester, setRequester] = useState<string | undefined>(undefined);
  const [requesterOverride, setRequesterOverride] = useState<string | null>(null);
  const [editingRequester, setEditingRequester] = useState(false);
  const [requesterDraft, setRequesterDraft] = useState("");
  const [requesterError, setRequesterError] = useState(false);
  // Revised "Edit request": the search with the new text ran, but the title or requester typed
  // with it could not be saved onto it.
  const [requestEditFailed, setRequestEditFailed] = useState(false);
  /** When the server answered from a persisted earlier run: that run's ISO timestamp. Undefined
   *  ⇒ computed for this request. Labels the results; Re-run forces a fresh computation. */
  const [asOf, setAsOf] = useState<string | undefined>(undefined);
  // #1654 — the sponsor's non-topical asks, and which of them the officer is honouring.
  // Keyed by label: an extractor that fires twice on the same ask would emit one entry.
  const [preferences, setPreferences] = useState<MatchaPreference[]>([]);
  const [activePrefs, setActivePrefs] = useState<ReadonlySet<string>>(new Set());
  // #6a — the text THAT WAS SEARCHED, snapshotted at submit. Not `description`: the textarea
  // stays mounted and editable while results are on screen, so highlighting the live value
  // would mark words that never produced these concepts (and, after a history replay, a
  // different paste entirely).
  const [matchedText, setMatchedText] = useState("");
  // #1696 — THE RANKING RUN'S IDENTITY. Bumped once per successful search, and threaded down to
  // each row as the reset key for its per-card `claimedPmids` set + its evidence-block keys.
  //
  // A COUNTER, not `matchedText`. The rows are keyed by cwid (`<li key={c.cwid}>`), so a scholar
  // who appears in two consecutive runs keeps the SAME mounted `ResearcherRow` — the run key is
  // the only thing that tells that row a new run happened. Re-running the IDENTICAL paste (the
  // history list's replay button does exactly this) is still a new run whose blocks must re-fetch
  // from a clean slate, and `matchedText` cannot see that: it would be unchanged.
  const [runId, setRunId] = useState(0);

  // ── Matcha Phase 3: briefs + Rename (MATCHA_BRIEF) ──
  // The retained row this run wrote (null: grant path, or the retention write failed). Briefs and
  // the Rename key off it; the server re-resolves everything else from the saved search.
  const [submissionId, setSubmissionId] = useState<string | null>(null);
  const [titleOverride, setTitleOverride] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [renameError, setRenameError] = useState(false);
  const [briefMap, setBriefMap] = useState<ReadonlyMap<string, BriefWire>>(new Map());
  const [briefRecords, setBriefRecords] = useState<Readonly<Record<string, BriefRecords>>>({});
  const [briefDrafting, setBriefDrafting] = useState<ReadonlySet<string>>(new Set());
  const [briefFailed, setBriefFailed] = useState<ReadonlySet<string>>(new Set());
  // Fail closed: no Draft/Edit controls until the GET says this viewer may write.
  const [briefCanEdit, setBriefCanEdit] = useState(false);
  /** The oldest saved brief's date when briefs were LOADED (a replay), else null. */
  const [briefsSavedAt, setBriefsSavedAt] = useState<string | null>(null);
  // `${submissionId}|${style}` once that search's saved briefs in that style are on screen: the
  // signal `autoDraft` waits for, so it never redrafts a write-up that was already saved.
  const [briefsLoadedKey, setBriefsLoadedKey] = useState<string | null>(null);
  // `${submissionId}|${style}` set by a search that just finished under an `autoDraft` purpose:
  // the only thing that lets `autoDraft` fire. A purpose switch or an "Open results" replay never
  // arms it, so neither spends a draft without a click.
  const autoDraftArmedRef = useRef<string | null>(null);
  // Matcha Phase 4 — the missing-brief prompt in front of "Report (PDF)". Null = closed.
  const [reportPrompt, setReportPrompt] = useState<ReportPrompt | null>(null);
  // Matcha contact — the "Email selected (BCC)" dialog. Null = closed.
  const [emailDialog, setEmailDialog] = useState<EmailDialogState | null>(null);
  // Matcha targeted messages — the "Email individually" queue: its people, snapshotted on open.
  const [targetedPeople, setTargetedPeople] = useState<TargetedPerson[] | null>(null);
  // The submission a draft belongs to — a result landing after a new search is dropped.
  const briefSubRef = useRef<string | null>(null);
  // The style the loaded briefs are written in (the search's purpose names it). A reply for
  // another style, such as a draft started before a purpose switch, is dropped the same way.
  const briefStyleRef = useRef<MatchaBriefStyle>(purposeCfg.briefStyle);
  const briefLive = (sid: string, style: MatchaBriefStyle) =>
    briefSubRef.current === sid && briefStyleRef.current === style;
  const briefQueueRef = useRef<{ cwid: string; sid: string; style: MatchaBriefStyle }[]>([]);
  const briefActiveRef = useRef(0);
  const briefInflightRef = useRef<Set<string>>(new Set());
  const pending = status.kind === "loading";
  // The loading block sits under the (tall) ask form, often below the fold: bring it into view
  // when a search starts. `nearest` leaves the page alone when it is already visible.
  const loadingRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (pending) loadingRef.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
  }, [pending]);
  // What this ask ranks — drives the submit/loading/empty copy so grant mode never says "researchers".
  const targetNoun = target === "grants" ? "opportunities" : "researchers";
  // The grant-path reskin gate (Matcha Redesign.dc.html). `eligibility` presence is already this
  // file's grant-vs-email boundary (see the prop's doc comment), so the re-chrome hangs off the
  // same fact rather than a second flag that could drift from it. `/edit/matcha` passes no
  // `eligibility` and must render exactly as before.
  const grantPath = eligibility != null;

  // The per-person facts of the run on screen (the parts `factPartsFor` names for the purpose),
  // read live and tagged with the run and purpose they belong to, so a newer run, or a switch to
  // another purpose, never shows the older one's.
  const [personFactsRun, setPersonFactsRun] = useState<{
    key: string;
    facts: ReadonlyMap<string, MatchaPersonFacts>;
  } | null>(null);
  const factsRequestedRef = useRef("");
  // Industry's facts only while purposes are on: with them off the facts route is dark and the
  // page is Matcha as it was.
  const factParts = useMemo(
    () =>
      !grantPath &&
      target === "people" &&
      (purpose !== DEFAULT_MATCHA_PURPOSE || (purposes?.available.length ?? 0) > 1)
        ? new Set(factPartsFor(purposeCfg))
        : null,
    [grantPath, target, purpose, purposes, purposeCfg],
  );
  // On-topic counts (cited papers, the newest on-topic paper) and the method terms, by part. The
  // whole list reads only what its rows show (`rowFactPartsFor`); the open person every section's.
  const rowParts = factParts ? new Set(rowFactPartsFor(purposeCfg)) : null;
  const factsNeedOnTopic =
    rowParts != null &&
    (["translational", "reach", "pressRecord", "clinical"] as const).some((p) => rowParts.has(p));
  const factsNeedMethods = rowParts?.has("tools") === true;
  const detailNeedsMethods = factParts?.has("tools") === true;
  const factsKey = `${runId}:${factParts ? purpose : null}`;
  // Industry, Donor and Press: each person's on-topic descriptors, for the cited papers' on-topic
  // counts (and Press's newest on-topic paper): only the concepts THAT person matched on, never the run's union (MeSH Biomarkers
  // alone carries every CD antigen, which made colitis papers "on topic" for liver fibrosis).
  // None (keyword-only concepts, an older stored run) = unknown.
  const factOnTopic = useMemo(() => {
    const sets: string[][] = [];
    const seen = new Map<string, number>();
    const byCwid: Record<string, number[]> = {};
    for (const c of candidates) {
      for (const e of c.searchEvidence ?? []) {
        const uis = e.keyPaper.descriptorUis;
        if (uis.length === 0) continue;
        const key = uis.join(",");
        if (!seen.has(key)) seen.set(key, sets.push(uis) - 1);
        (byCwid[c.cwid] ??= []).push(seen.get(key)!);
      }
    }
    return { sets, byCwid };
  }, [candidates]);
  // Technical: the terms each person's tools are matched against. The run's method concepts, their
  // merged members, then their MeSH synonyms; with no method concept, every concept's (an ask that
  // names only the topic). Synonyms last so the 60-term cap drops them first, and only from a
  // verbatim or entry-term match: a "partial" one is a broader heading ("two-photon microscopy"
  // resolved to Microscopy, whose synonyms matched every microscope).
  const factMethods = useMemo(() => {
    const methods = concepts.filter((c) => c.kind === "method");
    const from = methods.length > 0 ? methods : concepts;
    return [
      ...new Set([
        ...from.flatMap((c) => [c.term, ...c.members]),
        ...from.flatMap((c) => (c.meshConfidence === "partial" ? [] : (c.synonyms ?? []))),
      ]),
    ].slice(0, 60);
  }, [concepts]);
  useEffect(() => {
    if (!factParts || candidates.length === 0 || factsRequestedRef.current === factsKey) return;
    factsRequestedRef.current = factsKey;
    const key = factsKey;
    void (async () => {
      try {
        const r = await fetch("/api/edit/matcha/facts", {
          method: "POST",
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({
            cwids: candidates.map((c) => c.cwid),
            purpose,
            ...(factsNeedOnTopic ? { onTopic: factOnTopic } : {}),
            ...(factsNeedMethods ? { methods: factMethods } : {}),
          }),
        });
        if (!r.ok) return;
        const data = (await r.json()) as { facts?: Record<string, MatchaPersonFacts> };
        setPersonFactsRun({ key, facts: new Map(Object.entries(data.facts ?? {})) });
      } catch {
        /* an add-on: without facts the rows show none, and a facts filter matches no one */
      }
    })();
    // The method terms are fixed by the run (`factsKey`).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [factParts, factsKey, candidates, purpose, factOnTopic]);
  const personFacts = personFactsRun?.key === factsKey ? personFactsRun.facts : null;

  // #6d — the retained searches, from the SERVER. This REPLACES the old localStorage history
  // outright rather than sitting beside it: the server list does everything the private one did
  // (read back a past paste, re-run it) and adds the thing it could not — a delete that actually
  // erases the sponsor's words rather than clearing one browser. Two histories would have been
  // two sources of truth for the same question.
  //
  // §9 — THE LIST IS SCOPED SERVER-SIDE. It once carried every officer's searches to anyone on
  // this surface; a superuser still sees that, and everybody else now gets only their own. The
  // client does not filter — it renders what the route decided it may see, and `scope` says
  // which of the two lists this is.
  const loadHistory = useCallback(async () => {
    try {
      const r = await fetch("/api/edit/matcha", { credentials: "same-origin" });
      if (!r.ok) return; // a failed history load must never disturb the matcher
      const data = (await r.json()) as { submissions?: Submission[]; scope?: HistoryScope };
      setHistory(data.submissions ?? []);
      setHistoryScope(data.scope === "all" ? "all" : "own");
    } catch {
      /* offline / transient — the list is a convenience, not the product. */
    }
  }, []);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  // Grant Matcha — when seeded with an opportunity's text, run the ask once on mount so the
  // officer lands on the extracted concepts + ranked researchers. Mount-only by design: the
  // find-researchers MatchedView remounts this per opportunity (via its `key`), so a fresh
  // opportunity is a fresh mount and the empty dep array is intended, not a missing dependency.
  useEffect(() => {
    if (autoRun && (initialDescription ?? "").trim().length > 0) {
      void runSearch(initialDescription as string);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function deleteSubmission(id: string) {
    try {
      const r = await fetch("/api/edit/matcha", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ submissionId: id }),
      });
      if (r.ok) setHistory((prev) => prev.filter((h) => h.id !== id));
    } catch {
      /* ignore — the row stays listed, and the next load will show the truth. */
    }
  }

  /** A new run: forget the last run's briefs and drafts, then (flag on) load the paste's saved
   *  briefs — a replay from Recent shows them with no click. Briefs are keyed on the PASTE, so
   *  a fresh paste simply comes back empty. */
  function startBriefsFor(
    sid: string | null,
    style: MatchaBriefStyle = purposeCfg.briefStyle,
    load = true,
  ) {
    briefSubRef.current = sid;
    briefStyleRef.current = style;
    briefQueueRef.current = [];
    setBriefMap(new Map());
    setBriefRecords({});
    setBriefDrafting(new Set());
    setBriefFailed(new Set());
    setBriefCanEdit(false);
    setBriefsSavedAt(null);
    setBriefsLoadedKey(null);
    autoDraftArmedRef.current = null;
    setReportPrompt(null);
    setRenaming(false);
    if (matchaBrief && sid && load) void loadBriefs(sid);
  }

  async function loadBriefs(sid: string) {
    const style = briefStyleRef.current;
    try {
      const r = await fetch(`/api/edit/matcha/brief?submissionId=${encodeURIComponent(sid)}`, {
        credentials: "same-origin",
      });
      if (!r.ok || !briefLive(sid, style)) return;
      const data = (await r.json()) as {
        briefs?: BriefWire[];
        records?: Record<string, BriefRecords>;
        canEdit?: boolean;
        style?: MatchaBriefStyle;
      };
      // A reply in another style (the server had not yet seen a purpose switch) shows nothing.
      if (!briefLive(sid, style) || (data.style !== undefined && data.style !== style)) return;
      const list = data.briefs ?? [];
      // Merge, never replace: a draft the officer started before this GET returned must survive it.
      setBriefMap((prev) => {
        const next = new Map(list.map((b) => [b.cwid, b] as const));
        for (const [k, v] of prev) next.set(k, v);
        return next;
      });
      setBriefRecords((prev) => ({ ...(data.records ?? {}), ...prev }));
      setBriefCanEdit(data.canEdit === true);
      setBriefsSavedAt(
        list.length > 0 ? list.map((b) => b.draftedAt).reduce((a, b) => (a < b ? a : b)) : null,
      );
      setBriefsLoadedKey(`${sid}|${style}`);
    } catch {
      /* the briefs are an add-on; a failed load leaves the results untouched */
    }
  }

  /** Queue PIs for drafting. One POST per PI, `BRIEF_CONCURRENCY` in flight across every caller
   *  (toolbar and per-card), each row filling in as its own stream's result lands. */
  function enqueueBriefs(cwids: readonly string[]) {
    const sid = submissionId;
    if (!sid || !briefCanEdit) return;
    const queued = new Set(briefQueueRef.current.map((j) => j.cwid));
    const fresh = cwids.filter((c) => !briefInflightRef.current.has(c) && !queued.has(c));
    if (fresh.length === 0) return;
    setBriefDrafting((prev) => new Set([...prev, ...fresh]));
    setBriefFailed((prev) => new Set([...prev].filter((c) => !fresh.includes(c))));
    const style = briefStyleRef.current;
    briefQueueRef.current.push(...fresh.map((cwid) => ({ cwid, sid, style })));
    pumpBriefs();
  }

  function pumpBriefs() {
    while (briefActiveRef.current < BRIEF_CONCURRENCY && briefQueueRef.current.length > 0) {
      const job = briefQueueRef.current.shift()!;
      briefActiveRef.current += 1;
      briefInflightRef.current.add(job.cwid);
      void draftOneBrief(job).finally(() => {
        briefActiveRef.current -= 1;
        briefInflightRef.current.delete(job.cwid);
        pumpBriefs();
      });
    }
  }

  async function draftOneBrief({
    cwid,
    sid,
    style,
  }: {
    cwid: string;
    sid: string;
    style: MatchaBriefStyle;
  }) {
    let ok = false;
    try {
      const r = await fetch("/api/edit/matcha/brief", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ submissionId: sid, cwids: [cwid] }),
      });
      if (r.ok) {
        // NDJSON (`editOkStream`): progress lines, padded heartbeats, then one result line. The
        // overview generator's reader skips blanks and returns the result line.
        const result = await readOverviewStream(r, () => {});
        if (result?.ok && briefLive(sid, style)) {
          const brief = (result.briefs as BriefWire[] | undefined)?.find((b) => b.cwid === cwid);
          const records = (result.records as Record<string, BriefRecords> | undefined)?.[cwid];
          if (brief) {
            ok = true;
            setBriefMap((prev) => new Map(prev).set(cwid, brief));
            if (records) setBriefRecords((prev) => ({ ...prev, [cwid]: records }));
          }
        }
      }
    } catch {
      /* reported as failed below */
    }
    if (!briefLive(sid, style)) return;
    setBriefDrafting((prev) => {
      const next = new Set(prev);
      next.delete(cwid);
      return next;
    });
    if (!ok) setBriefFailed((prev) => new Set(prev).add(cwid));
  }

  async function patchBrief(cwid: string, patch: BriefPatch): Promise<boolean> {
    const sid = submissionId;
    if (!sid) return false;
    const style = briefStyleRef.current;
    try {
      const r = await fetch("/api/edit/matcha/brief", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ submissionId: sid, cwid, ...patch }),
      });
      if (!r.ok) return false;
      const data = (await r.json()) as { brief?: BriefWire };
      if (!data.brief || !briefLive(sid, style)) return false;
      const brief = data.brief;
      setBriefMap((prev) => new Map(prev).set(cwid, brief));
      return true;
    } catch {
      return false;
    }
  }

  /** Rename the search (PATCH /api/edit/matcha). Empty reverts to the generated title (with the
   *  officer's requester, when they set one — the server composes it). */
  async function saveTitle(generated: string) {
    const sid = submissionId;
    if (!sid) return;
    const trimmed = titleDraft.trim();
    const title = trimmed === generated ? "" : trimmed;
    setRenameError(false);
    try {
      const r = await fetch("/api/edit/matcha", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ submissionId: sid, title }),
      });
      if (!r.ok) {
        setRenameError(true);
        return;
      }
      const data = (await r.json()) as { title?: string | null; titleOverride?: string | null };
      setTitleOverride(data.titleOverride ?? null);
      setRenaming(false);
      relabelHistory(sid, data.title ?? null);
    } catch {
      setRenameError(true);
    }
  }

  /** Recent lists one entry per paste; relabel the one this run belongs to. */
  function relabelHistory(sid: string, title: string | null) {
    setHistory((prev) =>
      prev.map((h) => (h.id === sid || h.description === matchedText ? { ...h, title } : h)),
    );
  }

  /** Correct who is asking (PATCH /api/edit/matcha `{ submissionId, requester }`). Empty reverts
   *  to the model's requester. The server keeps the visible title in step unless it was Renamed. */
  async function saveRequester() {
    const sid = submissionId;
    if (!sid) return;
    const trimmed = requesterDraft.trim();
    setRequesterError(false);
    try {
      const r = await fetch("/api/edit/matcha", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          submissionId: sid,
          requester: trimmed === requester ? "" : trimmed,
        }),
      });
      if (!r.ok) {
        setRequesterError(true);
        return;
      }
      const data = (await r.json()) as {
        title?: string | null;
        titleOverride?: string | null;
        requester?: string | null;
        requesterOverride?: string | null;
      };
      setTitleOverride(data.titleOverride ?? null);
      setRequesterOverride(data.requesterOverride ?? null);
      setEditingRequester(false);
      relabelHistory(sid, data.title ?? null);
    } catch {
      setRequesterError(true);
    }
  }

  /** Saves an "Edit request" title and requester onto the search `at` describes: the requester
   *  first, then the title, because the requester PATCH can rewrite the title. `next.title` is
   *  the topic as the strip shows it, without the "<requester> — " lead, so a new requester never
   *  leaves the old one's name in the stored title. A field left out is left alone, and only what
   *  changed is sent, so an untouched title is never frozen as a rename. Never runs a search. */
  async function applyRequestEdit(
    at: {
      sid: string;
      /** The requester read from the request, and the one in force (the officer's, else that). */
      requester: string | undefined;
      effectiveRequester: string | undefined;
      /** The title in force: the rename, else the generated one. */
      storedTitle: string;
      /** The generated title under a given requester: what shows when there is no rename. */
      generatedFor: (requester: string) => string;
    },
    next: { title?: string; requester?: string },
  ): Promise<boolean> {
    const { sid, requester, effectiveRequester, storedTitle } = at;
    const patch = async (body: Record<string, unknown>) => {
      const r = await fetch("/api/edit/matcha", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ submissionId: sid, ...body }),
      });
      if (!r.ok) throw new Error(`patch ${r.status}`);
      return (await r.json()) as {
        title?: string | null;
        titleOverride?: string | null;
        requesterOverride?: string | null;
      };
    };
    // A reply that lands after another search has taken the screen still relabels its own
    // entry under Recent, but never writes its title or requester onto the newer search.
    const live = () => briefSubRef.current === sid;
    try {
      const nextRequester =
        next.requester === undefined ? (effectiveRequester ?? "") : next.requester.trim();
      const hadLead = topicTitle(storedTitle, effectiveRequester) !== storedTitle;
      // Who is asking once this saves: an emptied field returns to the one read from the request.
      const requesterAfter = nextRequester || requester || "";
      const generatedAfter = at.generatedFor(requesterAfter);
      // The title as it stands after each PATCH, from the response and not from this render.
      let titleNow = storedTitle;
      if (nextRequester !== (effectiveRequester ?? "")) {
        const data = await patch({ requester: nextRequester === requester ? "" : nextRequester });
        if (live()) {
          setTitleOverride(data.titleOverride ?? null);
          setRequesterOverride(data.requesterOverride ?? null);
        }
        relabelHistory(sid, data.title ?? null);
        titleNow = data.titleOverride ?? generatedAfter;
      }
      const nextTopic = next.title?.trim();
      if (nextTopic !== undefined && nextTopic !== topicTitle(titleNow, requesterAfter)) {
        const full =
          nextTopic && hadLead && requesterAfter
            ? `${requesterAfter}${TITLE_ORG_JOIN}${nextTopic}`
            : nextTopic;
        const data = await patch({ title: full === generatedAfter ? "" : full });
        if (live()) setTitleOverride(data.titleOverride ?? null);
        relabelHistory(sid, data.title ?? null);
      }
      return true;
    } catch {
      return false;
    }
  }

  /** The revised strip's "Edit request" with the text left as it was: the title and requester of
   *  the search on screen. */
  async function saveRequestEdit(next: { title: string; requester: string }): Promise<boolean> {
    if (!submissionId) return false;
    return applyRequestEdit(
      {
        sid: submissionId,
        requester,
        effectiveRequester,
        storedTitle: titleOverride ?? ask?.title ?? "",
        generatedFor: (r) =>
          askTitleFrom(
            concepts,
            preferences.filter((p) => activePrefs.has(p.label)),
            titleSummary,
            r,
          )?.title ?? "",
      },
      next,
    );
  }

  /** The revised strip's "Edit request" with the text changed: the same search the request box
   *  runs, asked about unsaved brief edits first. A title or requester the officer also changed
   *  is then saved onto the search that comes back, with no second search. Resolves true once the
   *  search starts, false when the officer chose to keep their unsaved edits. */
  function searchEditedRequest(next: {
    text: string;
    title?: string;
    requester?: string;
  }): Promise<boolean> {
    return new Promise((resolve) => {
      const go = () => {
        resolve(true);
        setDescription(next.text);
        void runSearch(next.text).then(async (answer) => {
          if (next.title === undefined && next.requester === undefined) return;
          if (!answer?.submissionId) {
            // The search failed (its own message shows), or it was not stored: nothing to save to.
            if (answer) setRequestEditFailed(true);
            return;
          }
          const inForce = answer.requesterOverride ?? answer.requester;
          const generatedFor = (r: string | undefined) =>
            askTitleFrom(answer.concepts, answer.preferences, answer.titleSummary, r)?.title ?? "";
          const ok = await applyRequestEdit(
            {
              sid: answer.submissionId,
              requester: answer.requester,
              effectiveRequester: inForce,
              storedTitle: answer.titleOverride ?? generatedFor(inForce),
              generatedFor,
            },
            next,
          );
          if (!ok && briefSubRef.current === answer.submissionId) setRequestEditFailed(true);
        });
      };
      if (detailDirtyRef.current) setDiscardPrompt({ action: go, onKeep: () => resolve(false) });
      else go();
    });
  }

  function clearFilters() {
    setDeptSel(new Set());
    setConceptSel(new Set());
    setCtlOnly(false);
    setFactSel(new Set());
    setStageSel(new Set());
    setResearchSel(new Set());
    setRoleSel(new Set());
  }

  /** The ONLY network call. A search — never a re-rank. The ask card always opens Full (the
   *  read-only paste with its highlighted terms + actions) — fresh, re-run, AND replay. It never
   *  collapses: an already-read ask is still the officer's context, and hiding it was the gripe. */
  async function runSearch(
    text: string,
    opts: {
      include?: readonly string[];
      fresh?: boolean;
      purpose?: MatchaPurpose;
      /** Revised "Add a concept": the slider positions (by term) to carry onto the new concept
       *  list, and to keep the ticked rows that are still in the new results. */
      keepWeights?: ReadonlyMap<string, number>;
    } = {},
  ): Promise<SearchAnswer | null> {
    if (pending || text.trim().length === 0) return null;
    // A replay from Recent comes back under the purpose it was last viewed for, when this
    // sign-in may still use it.
    const runPurpose =
      opts.purpose && purposes?.available.includes(opts.purpose) ? opts.purpose : purpose;
    if (runPurpose !== purpose) setPurpose(runPurpose);
    setRequestEditFailed(false);
    setDetailCwid(null);
    setDiscardPrompt(null);
    setStatus({ kind: "loading" });
    // #1991 — THE ASK IS SNAPSHOTTED AT SUBMIT, NOT AT RESOLVE. The card above the results answers
    // "what are we ranking?", and it was answering with the last thing FOUND: everything below moved
    // only inside `r.ok`, so for the whole in-flight window a replay from Recent left the previous
    // sponsor's prose, handle and highlights standing over a skeletoned list.
    //
    // The response-derived halves travel with the text because each is a fact about the run that
    // just ENDED — carried onto new text they would mark words that never produced them, or (for
    // `included`) force-pin the previous sponsor's concept into a ranking of this one's.
    //
    // Guarded on the text actually CHANGING, which leaves the re-run paths byte-identical: the
    // Re-run button and an added culled chip both pass `matchedText` straight back in, so the guard
    // is false and cannot clobber the `included` set `addCulled` has just written.
    //
    // Not done by gating `showAskCard` on `pending`: that swaps a committed ask back to the
    // textarea mid-run and back again, a layout jump for a paste nobody asked to edit.
    if (text !== matchedText) {
      setMatchedText(text);
      setConcepts([]);
      setCulled([]);
      setEmerging(undefined);
      setIncluded([]);
      setTitleSummary(undefined);
      setRequester(undefined);
      setRequesterOverride(null);
      setEditingRequester(false);
      setAsOf(undefined);
      setPreferences([]);
      setActivePrefs(new Set());
      setShowFullText(false); // D11 — a new paste starts clamped
      setShowSource(false); // grant path — a new paste starts with the source text collapsed
    }
    try {
      const r = await fetch("/api/edit/matcha", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        // #1780 Phase 2 — force-include the officer's culled picks. Absent opt ⇒ a fresh search ⇒ [].
        // `target` selects the corpus; the route ignores anything but "grants" (→ people path).
        body: JSON.stringify({
          description: text,
          include: opts.include ?? [],
          target,
          // Re-run: skip the persisted answer and compute now. Omitted on every other path so a
          // replay from Recent is served from the stored run when one exists.
          ...(opts.fresh ? { fresh: true } : {}),
          // Sent only when purposes are on, so the request is otherwise unchanged.
          ...(purposes ? { purpose: runPurpose } : {}),
          // Grant Matcha — ask the spine to hydrate `measures.esiEligible`. Sent ONLY when this
          // panel was handed an opportunity's requirements; the route re-checks GRANT_MATCHA as
          // the real boundary, and omitting the key leaves `/edit/matcha` byte-unchanged.
          ...(eligibility ? { eligibilitySignals: true } : {}),
        }),
      });
      if (r.ok) {
        // Grant Matcha (increment 3) — the funding-opportunities corpus. The route's grant branch
        // ships a DIFFERENT candidate shape (GrantCandidate[]) and no preferences/retention, so this
        // parses + fans out separately from the people path below. `concepts`/`titleSummary` are the
        // same extraction, so the ask card (derived from them) renders unchanged.
        if (target === "grants") {
          const data = (await r.json()) as {
            concepts?: MatchaConcept[];
            candidates?: GrantCandidate[];
            titleSummary?: string;
            requester?: string;
            culled?: CulledConcept[];
          };
          clearFilters();
          setCandidates([]); // the people list stays empty in grant mode
          setGrantCandidates(data.candidates ?? []);
          setEmerging(undefined); // people-path only
          setConcepts(data.concepts ?? []);
          setCulled(data.culled ?? []);
          if (!opts.include) setIncluded([]);
          setTitleSummary(data.titleSummary);
          setRequester(data.requester);
          setRequesterOverride(null); // nothing retained ⇒ nothing to correct
          setAsOf(undefined); // the grant branch never serves a stored run
          setMatchedText(text);
          setEditing(false);
          setShowFullText(false);
          setShowSource(false);
          setRunId((n) => n + 1);
          setPreferences([]); // grant path ships none — never surface stale people prefs in the ask
          setActivePrefs(new Set());
          if (matchaBrief) {
            setSubmissionId(null); // the grant branch retains nothing to brief or rename
            setTitleOverride(null);
            startBriefsFor(null);
          }
          setStatus({ kind: "ok" });
          return null;
        }
        // Typed as the CONTRACT's response, not an anonymous shape. The contract's headline
        // promise is that a drift between ranker and panel is a compile error; an inline
        // `{candidates?; concepts?}` opted the envelope out of exactly that.
        const data = (await r.json()) as Partial<MatchaResponse> & {
          /** Matcha Phase 3 — the retained row (null if the retention write failed). */
          submissionId?: string | null;
          titleOverride?: string | null;
          requesterOverride?: string | null;
        };
        setGrantCandidates([]); // toggling back to people clears any prior grant results
        clearFilters(); // stale facet selections must not silently hide fresh results
        setResearchSel(null); // ...except Research, person type and the purpose's filters, which
        setRoleSel(null); // return to their defaults
        setFactSel(null);
        setExpanded(new Set()); // D8 — previous run's per-row expansions don't carry to new people
        setCopyNote(null);
        const keepWeights = opts.keepWeights;
        if (keepWeights) {
          // Same request with one more concept: the ticks that still name someone stay.
          const present = new Set((data.candidates ?? []).map((c) => c.cwid));
          setShortlist((prev) => new Set([...prev].filter((cwid) => present.has(cwid))));
        } else {
          setShortlist(new Set()); // the shortlist is per-ask: last sponsor's picks are not this one's
        }
        void loadHistory(); // the row the server just retained
        setCandidates(data.candidates ?? []);
        setConcepts(
          keepWeights
            ? (data.concepts ?? []).map((c) =>
                keepWeights.has(c.term) ? { ...c, centrality: keepWeights.get(c.term)! } : c,
              )
            : (data.concepts ?? []),
        );
        setEmerging(data.emergingWork);
        setCulled(data.culled ?? []); // #1780 Phase 2 — the latest tail (excludes anything now searched)
        // Reset the officer's include picks ONLY on a fresh search. An add re-run passes `include`,
        // and the click handler already set `included` to the new set — don't clobber it.
        if (!opts.include) setIncluded([]);
        setTitleSummary(data.titleSummary);
        setRequester(data.requester);
        setRequesterOverride(data.requesterOverride ?? null);
        setEditingRequester(false);
        setAsOf(data.asOf);
        setMatchedText(text);
        setEditing(false); // a committed search → show the read-only ask, not the textarea
        setShowFullText(false); // D11 — new paste starts clamped
        setShowSource(false); // grant path — the source-text disclosure starts collapsed
        setRecency("recent"); // D3 — the dial is per-ask; a new sponsor starts at the ranker's default
        setRunId((n) => n + 1); // #1696 — a new run: every row's claimed-pmid set starts empty
        // #1654 — detected preferences arrive ACTIVE. The sponsor said it; the default is to
        // honour it. Deselecting is the officer's override, not their opt-in.
        const prefs = data.preferences ?? [];
        setPreferences(prefs);
        setActivePrefs(new Set(prefs.map((p) => p.label)));
        if (matchaBrief) {
          setSubmissionId(data.submissionId ?? null);
          setTitleOverride(data.titleOverride ?? null);
          startBriefsFor(data.submissionId ?? null, MATCHA_PURPOSES[runPurpose].briefStyle);
          // A search that finished (new, or run again) drafts its top write-ups; opening a saved
          // one from Recent (`purpose` given, not `fresh`) does not.
          if (
            data.submissionId &&
            MATCHA_PURPOSES[runPurpose].autoDraft &&
            (!opts.purpose || opts.fresh)
          ) {
            autoDraftArmedRef.current = `${data.submissionId}|${MATCHA_PURPOSES[runPurpose].briefStyle}`;
          }
        }
        setStatus({ kind: "ok" });
        return {
          submissionId: data.submissionId ?? null,
          concepts: data.concepts ?? [],
          preferences: prefs,
          titleSummary: data.titleSummary,
          requester: data.requester,
          titleOverride: data.titleOverride ?? null,
          requesterOverride: data.requesterOverride ?? null,
        };
      }
      setStatus({
        kind: "error",
        message:
          r.status === 403
            ? "You don't have access to Matcha."
            : `Couldn't rank ${targetNoun}. Please try again.`,
      });
    } catch {
      setStatus({ kind: "error", message: `Couldn't rank ${targetNoun}. Please try again.` });
    }
    return null;
  }

  /** #1780 Phase 2 — the officer clicks a culled chip to add it. Unlike a slider, adding a term
   *  cannot be a client-only re-rank (a new term has no contributions in any candidate yet), so it
   *  force-includes and RE-RUNS. Additive: the term joins the searched set (up to the ceiling), it
   *  does not displace an existing concept. */
  function addCulled(term: string) {
    if (pending) return;
    guardUnsaved(() => {
      const next = [...included, term];
      setIncluded(next);
      void runSearch(matchedText, {
        include: next,
        // Revised: the officer's slider positions and ticked rows survive the added concept.
        ...(revised ? { keepWeights: new Map(concepts.map((c) => [c.term, c.centrality])) } : {}),
      });
    });
  }

  /** THE HINGE. A slider writes `centrality` here; the `ranked` memo below recomputes the
   *  whole ordering from data already in the browser. No fetch, no loading state. */
  function setCentrality(term: string, centrality: number) {
    setConcepts((prev) => prev.map((c) => (c.term === term ? { ...c, centrality } : c)));
  }

  // Live re-rank. This is the contract's promise, and it is one line: the decomposed
  // inputs are all here, so re-ranking is pure arithmetic over state.
  //
  // `candidates` is the ranker's FULL fused pool (up to ~800), not its top-100 — it has to
  // be, or sliding a concept up could not surface that concept's own best people, because
  // they would have been truncated away at default weights before the response was written
  // (see `sponsor-match-spine-run.ts`). We re-rank the whole pool and show the head of it,
  // so the visible list is the true top-N under the CURRENT weights, recomputed live.
  // #1654 — the preference nudge rides the SAME live re-rank. Only the preferences the
  // officer left active count, so unchecking one re-ranks instantly, exactly like a slider.
  // `preferenceBoost` is the contract's reference predicate, not a local copy: the ranking
  // eval scores through the same function, so what we measure is what an officer sees.
  const activePreferences = useMemo(() => {
    const base = preferences.filter((p) => activePrefs.has(p.label));
    // Grant Matcha — ESI rides the SAME soft machinery as the extractor's preferences (λ=0.25),
    // so an ESI-targeted opportunity nudges early-stage investigators up without hiding anyone.
    if (!eligibility?.esiTargeted || !esiBoostOn) return base;
    return [
      ...base,
      {
        label: "Early-stage investigator",
        evidence: "from this opportunity's eligibility",
        importance: 1,
        measure: "esiEligible",
      } as const,
    ];
  }, [preferences, activePrefs, eligibility?.esiTargeted, esiBoostOn]);

  // Zero-evidence candidates are excluded from the RESULT set entirely — not collapsed under the
  // floor. `hasMatchEvidence` keeps only the scholars the spine shipped a research-match block for;
  // the rest ranked into a concept's top-100 on an identity-tail hit and answer "who is this", not
  // "why did they match". A card with an empty strip is noise. We keep the raw pool count for an
  // honest "N with no evidence hidden" note, but everything downstream ranks over `results`.
  const results = useMemo(() => candidates.filter(hasMatchEvidence), [candidates]);
  const excludedCount = candidates.length - results.length;
  const noEvidence = useMemo(
    () => candidates.filter((c) => !hasMatchEvidence(c)),
    [candidates],
  );

  const ranked = useMemo(
    () =>
      rerankCandidates(results, concepts, {
        // D3 — the officer's dial. "recent" (the default) is the server's own weighting, so an
        // untouched control reproduces the shipped order; anything else is a deliberate re-rank.
        recency,
        ...(activePreferences.length > 0
          ? {
              prefBoost: (c) => preferenceBoost(c, activePreferences),
              lambda: PREFERENCE_LAMBDA,
            }
          : {}),
      }),
    [results, concepts, activePreferences, recency],
  );

  // D4 — the hard cutoff. Only `{ since }` hides (see `hiddenBefore`); the default dial position
  // never removes anyone. A candidate with NO year is KEPT: absent is not old, and a missing
  // `mostRecentYear` means the flag is off or nobody curated their publications — neither is a
  // fact about the scholar, and we do not delete people for a gap in our own data.
  //
  // Why this is filtered here and not fused into the score: D1's demotion is bounded (the ×0.5
  // floor), so a stale scholar still ranks and the officer can see and judge them. Removal is
  // unbounded and unnoticeable — you cannot spot the expert who is not on the page — so it stays
  // OUT of the ranking function and lives here, where it is an explicit officer action with a
  // count attached.
  // It REDEFINES THE POOL rather than filtering the painted rows, and that is the whole of it:
  // facets count it, the facet filters search it, the rank is stamped from it, and the export
  // exports it. Hiding only at the render layer would leave a "Neurology · 12" facet that filters
  // down to 9, and would export scholars the officer had just excluded.
  const yearCutoff = hiddenBefore(recency);
  // Clinical's fit reads the facts; every other purpose's list never re-derives when they load.
  const clinicalFacts =
    purposeCfg.showFit && purposeCfg.fitRule === "clinical" ? personFacts : undefined;
  const rankedInYear = useMemo(() => {
    const kept =
      yearCutoff == null
        ? ranked
        : ranked.filter((c) => c.mostRecentYear == null || c.mostRecentYear >= yearCutoff);
    // Clinical expertise: a "strong" fit needs a trial or a guideline-cited paper on the topic.
    // Set here, once, so every fit label downstream (rows, panel, export) reads the same rule.
    return clinicalFacts !== undefined
      ? kept.map((c) => ({ ...c, clinicalBacked: clinicalBacking(clinicalFacts?.get(c.cwid)) }))
      : kept;
  }, [ranked, yearCutoff, clinicalFacts]);
  const hiddenByYear = ranked.length - rankedInYear.length;

  // D3 — the dial only means anything when the payload carries years (MATCHA_RECENCY on).
  // Absent ⇒ every weight is 1 and the control would be a lie, so it does not render.
  const hasRecencyData = useMemo(() => results.some((c) => c.mostRecentYear != null), [results]);
  // D8 — the boundary the compact row's year is flagged against, derived from the ACTIVE mode
  // (see `staleBefore`): the officer's own cutoff under "Since", one half-life under "Prefer
  // recent", and null under "Any" — where nothing is weighing recency, so nothing claims stale.
  const staleYear = useMemo(() => staleBefore(recency, currentYear), [recency, currentYear]);


  // Grant Matcha — the denominator fed to `fitTier` for grant cards. Server returns them sorted, so
  // `[0]` is usually the max, but reduce to be robust to an unsorted response.
  const grantTopScore = useMemo(
    () => grantCandidates.reduce((m, c) => Math.max(m, c.fusedScore), 0),
    [grantCandidates],
  );

  // The revised results layout (request strip, rail, toolbar, compact list, detail panel): on
  // wherever the purpose picker is. Its pieces live in `components/edit/matcha/`.
  const revised = !grantPath && purposes != null && purposes.available.length > 1;
  // Revised rail: every slider shown, or only the first few.
  const [allSliders, setAllSliders] = useState(false);
  const conceptPanels = useMemo(
    () => ({
      concept: concepts.filter((c) => c.kind === "concept"),
      method: concepts.filter((c) => c.kind === "method"),
    }),
    [concepts],
  );

  // Rarity is judged across the WHOLE ask, not per panel — a method is scarce relative to
  // the other concepts the sponsor named, not just to the other methods.
  const rare = useMemo(() => rareTerms(concepts), [concepts]);

  // Self-awareness for a thin extraction — see `assessMatchSignal`'s doc comment. Render-only:
  // the officer gets a caution up front rather than discovering the scatter in the ranking.
  const matchSignal = useMemo(() => assessMatchSignal(concepts), [concepts]);

  // #1780 Phase 2 — culled chips still worth offering: the extractor's tail minus anything now in
  // the searched set (a just-added term drops off). `atCap` disables adds once the searched set
  // reaches the ceiling — the officer can add culled terms, but not without bound.
  const culledVisible = useMemo(() => {
    const searched = new Set(concepts.map((c) => c.term.trim().toLowerCase()));
    return culled.filter((c) => !searched.has(c.term.trim().toLowerCase()));
  }, [culled, concepts]);
  // The server enforces the ceiling on the PRE-cluster term set (`extracted`), but the wire
  // `concepts` are POST-cluster — MeSH-equivalent terms merge, so `concepts.length` under-counts
  // and would never reach the cap once any merge happens (letting the officer add past what the
  // server honours, which `applyIncludes` then silently truncates). `members` carries every term
  // that merged into a cluster, so their sum IS the server's real searched-term count.
  const searchedTermCount = useMemo(
    () => concepts.reduce((n, c) => n + c.members.length, 0),
    [concepts],
  );
  const atCap = searchedTermCount >= MAX_TERMS_WITH_INCLUDES;

  // The search's handle. DERIVED HERE, not taken from `response.ask`, for the same reason the
  // ranking is: the officer can DESELECT a preference the extractor got wrong, and a title
  // frozen at submit would go on asserting "· Early career" after they had said the sponsor
  // never asked for that — the header contradicting the ranking directly beneath it. The
  // server still ships `ask` (it is the canonical handle for a caller that does not re-rank),
  // but the console owns what it displays, exactly as it owns the preference predicate.
  //
  // `ask` is what the header shows: composed with the officer's requester when they corrected it.
  // `generatedAsk` is the model's (what the server stored as `title`): Rename compares against it,
  // so typing back the generated title clears the override rather than freezing a copy of it.
  const effectiveRequester = requesterOverride ?? requester;
  const ask = useMemo(
    () =>
      askTitleFrom(
        concepts,
        preferences.filter((p) => activePrefs.has(p.label)),
        titleSummary,
        effectiveRequester,
      ),
    [concepts, preferences, activePrefs, titleSummary, effectiveRequester],
  );
  const generatedAsk = useMemo(
    () =>
      askTitleFrom(
        concepts,
        preferences.filter((p) => activePrefs.has(p.label)),
        titleSummary,
        requester,
      ),
    [concepts, preferences, activePrefs, titleSummary, requester],
  );


  // The committed request, with the pulled-out terms marked — the mockup's read-only ask quote.
  // `matchedText` (not `description`) so an in-progress textarea edit can't desync the marks.
  const askSegments = useMemo(
    () => markPaste(matchedText, concepts, effectiveRequester ? [effectiveRequester] : []),
    [matchedText, concepts, effectiveRequester],
  );
  const askMarked = useMemo(() => markedConceptCount(askSegments), [askSegments]);
  // Show the read-only ask once a search has committed and the officer is not editing the paste.
  const showAskCard = !editing && matchedText.length > 0;

  // The committed paste with its marks, the D11 clamp, and the honest-lower-bound explainer —
  // ONE block with two homes: inline on `/edit/matcha`, behind the grant path's collapsed
  // "Show source text" disclosure (Matcha Redesign.dc.html). Extracted so the two cannot drift.
  const askQuote = (
    <>
      {/* The pasted request, read-only, each pulled-out term marked. `break-words` for the
          300-char Outlook SafeLinks URL that carries no break opportunity. D11 — clamped to
          ~4 lines until "Show full text". The marks are facet-blue: the highlights ARE the
          provenance ("what we read"), the one place this console reaches for that accent. */}
      <p
        data-slot="matcha-ask-quote"
        className={`text-muted-foreground mt-3 text-[13px] leading-[1.6] break-words whitespace-pre-wrap ${
          showFullText ? "" : "line-clamp-4"
        }`}
      >
        {askSegments.map((s, i) =>
          s.term ? (
            // The wrapper span is `inline-flex`, so a marked RUN can no longer break across
            // lines — it wraps as a unit. Accepted: a mark spans one canonicalised term (a
            // word or two), never the 300-char SafeLinks URL `break-words` above exists for.
            // If a long term ever wraps badly here, that is this trade, not a mystery.
            (() => {
              // #1780 — method marks take the rail's purple (facet-method) token, concepts the
              // blue (facet-topic) one, so the paste read-back matches the Concept/Method rail.
              const mark = (
                <mark
                  data-slot="matcha-ask-mark"
                  data-term={s.term}
                  data-kind={s.kind}
                  className={`rounded-[3px] px-[3px] ${
                    s.kind === "method"
                      ? "bg-[var(--color-facet-method-fill)] text-[var(--color-facet-method-text)]"
                      : "bg-[var(--color-facet-topic-fill)] text-[var(--color-facet-topic-text)]"
                  }`}
                >
                  {s.text}
                </mark>
              );
              return (
                <HoverTooltip key={i} text={s.term}>
                  {mark}
                </HoverTooltip>
              );
            })()
          ) : (
            <span key={i}>{s.text}</span>
          ),
        )}
      </p>
      {/* D11 — expand the clamped paste. */}
      <div className="mt-1.5 flex items-center gap-3.5">
        <button
          type="button"
          onClick={() => setShowFullText((v) => !v)}
          className="text-xs text-[var(--color-facet-topic-count)] underline-offset-4 hover:underline"
        >
          {showFullText ? "Show less" : "Show full text"}
          <Caret dropdown open={showFullText} className="ml-0.5 inline-block align-[-2px]" />
        </button>
      </div>
      {/* Honest lower bound: a concept goes unmarked when the matcher canonicalised it to a
          form not verbatim in the paste — never because it was ignored. Shown only when
          something is actually unmarked; sits at the card foot, ruled off, per the mockup.
          ⚠ THE SECOND SENTENCE EXISTS BECAUSE THE FIRST ANSWERS THE WRONG QUESTION. This
          note explains why a CONCEPT is unmarked. A reader who notices unhighlighted PROSE
          is looking at text that was never elected a concept at all, and reads this line as
          the explanation for THAT — so "unmarked never means ignored" reassured about
          something they had not asked. Observed live (#1780): a reader asked why "induced
          pluripotent stem cell models" was unhighlighted; it was not a concept. Whether it
          SHOULD have been is extractor coverage, and is not this sentence's job — but the
          sentence must not imply the highlight is a complete account of the paste. */}
      {concepts.length > 0 && askMarked < concepts.length ? (
        <p className="text-muted-foreground border-border mt-3 border-t pt-2.5 text-[11px] leading-[1.5]">
          {askMarked} of {concepts.length} concepts are highlighted — a concept goes unmarked
          when the matcher wrote it in standard terms (an abbreviation expanded, a brand
          resolved). Unmarked never means ignored. Highlighting marks the concepts and methods
          above, so other wording in the paste going unmarked does not mean it was read — it
          means it is not one of them.
        </p>
      ) : null}
    </>
  );

  // Person type. Same discipline as the two above: only rows that CARRY a role are counted, so
  // a candidate with no Scholar row is absent from the facet rather than invented into one.
  // Ordered by count — unlike career stage there is no natural ladder to preserve.
  const roleFacet = useMemo(() => {
    const counts = new Map<string, number>();
    for (const c of ranked) {
      const label = roleCategoryLabel(c.measures?.roleCategory);
      if (label) counts.set(label, (counts.get(label) ?? 0) + 1);
    }
    return [...counts].sort((a, b) => b[1] - a[1]);
  }, [ranked]);
  // Sponsor-path default: the purpose's person types (full-time faculty for every purpose today).
  // Only the ones the run actually has (else it would hide every row), and never on Grant Matcha,
  // whose opportunities can target postdocs and trainees.
  const defaultRoleKey = purposeCfg.defaultPersonTypes
    .map(roleCategoryLabel)
    .filter((l) => roleFacet.some(([x]) => x === l))
    .join("\n");
  const roleSelEffective = useMemo<ReadonlySet<string>>(
    () =>
      roleSel ?? (!grantPath && defaultRoleKey ? new Set(defaultRoleKey.split("\n")) : new Set()),
    [roleSel, grantPath, defaultRoleKey],
  );

  // Tiers are a share of the top of the POOL the officer is actually looking at, so they re-tier
  // against a year-restricted pool the same way D2 re-tiers against a re-ranked one. Reading
  // `ranked[0]` would let a hidden scholar set the bar for a list they are not in — and if the top
  // match were filtered out, every remaining row could read "weak" against someone the officer
  // cannot see. Identical under "any"/"recent", where nothing is hidden.
  // `fitAnchorScore`: the third best, so one or two outliers at the top do not make everyone Weak.
  // The pool is also cut to the ticked person types: on the PSMA trial-site ask (staging, 12-14)
  // the third best overall was affiliated faculty, hidden by the full-time default, and only 3 of
  // 167 full-time faculty cleared Weak (28 against the full-time third best). The gold-set
  // calibration above `FIT_ANCHOR_RANK` was measured on full-time faculty too.
  // ponytail: person type only, not every facet — a department or fact filter does not re-tier.
  const topScore = useMemo(
    () =>
      fitAnchorScore(
        rankedInYear
          .filter(
            (c) =>
              roleSelEffective.size === 0 ||
              roleSelEffective.has(roleCategoryLabel(c.measures?.roleCategory)),
          )
          .map((c) => c.fusedScore),
      ),
    [rankedInYear, roleSelEffective],
  );

  // Revised list: the other groups count the people in scope, so no count can exceed the list.
  // These pools set each group's options; the numbers shown are `facetCounts` (below).
  const facetPool = useMemo(
    () =>
      revised && roleSelEffective.size > 0
        ? ranked.filter((c) => roleSelEffective.has(roleCategoryLabel(c.measures?.roleCategory)))
        : ranked,
    [ranked, revised, roleSelEffective],
  );
  const facetPoolInYear = useMemo(
    () =>
      revised && roleSelEffective.size > 0
        ? rankedInYear.filter((c) => roleSelEffective.has(roleCategoryLabel(c.measures?.roleCategory)))
        : rankedInYear,
    [rankedInYear, revised, roleSelEffective],
  );

  // Facet over the POOL (see RESULT_MAX) — which under a year cutoff IS the year-restricted pool.
  // A facet offering "Neurology · 12" that filters down to 9 because 3 were hidden by the cutoff
  // would be lying about its own result set.
  const deptFacet = useMemo(() => {
    const counts = new Map<string, number>();
    for (const c of facetPoolInYear)
      if (c.department) counts.set(c.department, (counts.get(c.department) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1]).slice(0, DEPT_FACET_MAX);
  }, [facetPoolInYear]);

  // Facet over the concepts people actually MATCHED (their contributions), not the whole
  // rail — a concept nobody ranked under is not a useful filter. Counts are over the full
  // re-ranked pool, pre-filter — `ranked` is the whole pool now, which is what makes that
  // sentence true. It was written when it was not.
  const conceptFacet = useMemo(() => {
    const label = new Map(concepts.map((c) => [c.term, c]));
    const counts = new Map<string, number>();
    for (const c of facetPool)
      for (const term of new Set(c.contributions.map((x) => x.term)))
        if (label.has(term)) counts.set(term, (counts.get(term) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1]).slice(0, CONCEPT_FACET_MAX);
  }, [facetPool, concepts]);

  // The "For this purpose" rows, by label (what the facet toggles), with their counts.
  const factFacet = useMemo(() => {
    // "Has this method on file" matches tool names against the request's methods (or, when
    // it names none, its topic terms). Offered only when it matches someone: a filter that
    // keeps nobody is a dead end, and the extractor can call a topic ("translational
    // research") a method.
    return purposeCfg.factFilters
      .map((k) => {
        const n = facetPool.filter((c) =>
          MATCHA_FACT_FILTERS[k].test(personFacts?.get(c.cwid), c),
        ).length;
        return [k, MATCHA_FACT_FILTERS[k].label, n] as const;
      })
      .filter(([k, , n]) => k !== "hasMethod" || n > 0)
      .map(([, label, n]) => [label, n] as const);
  }, [purposeCfg, facetPool, personFacts]);

  // #1654 — the mockup's two remaining groups, now that `measures` has a producer. Both
  // count only rows that actually CARRY the measure: a candidate with no Scholar row is
  // absent from the facet rather than silently counted as "not a clinician" / unstaged.
  const stageFacet = useMemo(() => {
    const counts = new Map<CareerStage, number>();
    for (const c of facetPool) {
      const s = c.measures?.careerStage;
      if (s) counts.set(s, (counts.get(s) ?? 0) + 1);
    }
    return CAREER_STAGE_ORDER.filter((s) => counts.has(s)).map(
      (s) => [careerStageLabel(s), counts.get(s)!] as const,
    );
  }, [facetPool]);

  // Research. Offered only when the run carries `researchKinds`; a stored run from before the
  // field has none, so it gets no group and no default (a default there would hide every row).
  // A person with both kinds counts under both parents, so counts can sum past the total.
  const researchCounts = useMemo(() => {
    const counts = new Map<string, number>();
    let carried = false;
    for (const c of facetPool) {
      if (!c.measures?.researchKinds) continue;
      carried = true;
      for (const k of researchKeys(c.measures)) counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    return carried ? counts : null;
  }, [facetPool]);
  // An ask that singles out clinicians is not looking for a laboratory: no default then.
  const clinicianAsk = preferences.some(
    (p) =>
      p.measure === "isClinician" ||
      (p.measure === "researcherType" && p.types.includes("clinician")),
  );
  // Like the Person type default: applied only when it would leave someone to look at. Grant
  // Matcha states its own eligibility, so it starts unfiltered.
  const defaultResearchLeavesSomeone = (researchCounts?.get("lab") ?? 0) > 0;
  const researchSelEffective = useMemo<ReadonlySet<string>>(
    () =>
      researchSel ??
      (!grantPath &&
      purposeCfg.defaultLaboratoryOnly &&
      defaultResearchLeavesSomeone &&
      !clinicianAsk
        ? DEFAULT_RESEARCH
        : new Set()),
    [researchSel, grantPath, purposeCfg, defaultResearchLeavesSomeone, clinicianAsk],
  );

  // The rail's filters as one predicate; `skip` leaves one group out, for that group's counts.
  // `filtered` below reads it with no skip, so the counts and the list cannot disagree.
  const passesFacets = useCallback(
    (c: (typeof ranked)[number], skip?: MatchaFacetGroup) =>
      (skip === "dept" ||
        deptSel.size === 0 ||
        (c.department != null && deptSel.has(c.department))) &&
      (skip === "concept" ||
        conceptSel.size === 0 ||
        c.contributions.some((x) => conceptSel.has(x.term))) &&
      (skip === "ctl" || !ctlOnly || c.technologyCount > 0) &&
      // A person whose facts have not loaded fails a facts filter, like a missing measure.
      (skip === "fact" ||
        [...factSelEffective].every((k) =>
          MATCHA_FACT_FILTERS[k].test(personFacts?.get(c.cwid), c),
        )) &&
      // A row with no measure fails a measure filter — it cannot be shown to satisfy a
      // constraint we have no evidence it meets.
      (skip === "stage" ||
        stageSel.size === 0 ||
        (c.measures?.careerStage != null &&
          stageSel.has(careerStageLabel(c.measures.careerStage)))) &&
      (skip === "research" ||
        researchSelEffective.size === 0 ||
        researchKeys(c.measures).some((k) => researchSelEffective.has(k))) &&
      (skip === "role" ||
        roleSelEffective.size === 0 ||
        roleSelEffective.has(roleCategoryLabel(c.measures?.roleCategory))),
    [
      deptSel,
      conceptSel,
      ctlOnly,
      factSelEffective,
      personFacts,
      stageSel,
      researchSelEffective,
      roleSelEffective,
    ],
  );
  // Disjunctive counts: each group counts the rows that pass every OTHER group's selection (over
  // the same pool as above), so an unticked option says who ticking it would add. The options and
  // their order stay those of the facets above, so a ticked option never drops out of the rail;
  // only the numbers change.
  const facetCounts = useMemo(() => {
    type Row = (typeof ranked)[number];
    const tally = <K,>(rows: readonly Row[], keys: (c: Row) => Iterable<K>) => {
      const counts = new Map<K, number>();
      for (const c of rows) for (const k of keys(c)) counts.set(k, (counts.get(k) ?? 0) + 1);
      return counts;
    };
    const pool = (rows: readonly Row[], g: MatchaFacetGroup) =>
      rows.filter((c) => passesFacets(c, g));
    const factPool = pool(facetPool, "fact");
    return {
      role: tally(pool(ranked, "role"), (c) => [roleCategoryLabel(c.measures?.roleCategory)]),
      dept: tally(pool(facetPoolInYear, "dept"), (c) => (c.department ? [c.department] : [])),
      concept: tally(
        pool(facetPool, "concept"),
        (c) => new Set(c.contributions.map((x) => x.term)),
      ),
      ctl: pool(facetPool, "ctl").filter((c) => c.technologyCount > 0).length,
      // Facts are ALL-of within the group, so a fact counts under the other ticked facts too.
      fact: new Map(
        purposeCfg.factFilters.map((k) => [
          MATCHA_FACT_FILTERS[k].label,
          factPool.filter((c) =>
            [...factSelEffective, k].every((f) =>
              MATCHA_FACT_FILTERS[f].test(personFacts?.get(c.cwid), c),
            ),
          ).length,
        ]),
      ),
      stage: tally(pool(facetPool, "stage"), (c) =>
        c.measures?.careerStage ? [careerStageLabel(c.measures.careerStage)] : [],
      ),
      research: tally<string>(pool(facetPool, "research"), (c) =>
        c.measures?.researchKinds ? researchKeys(c.measures) : [],
      ),
    };
  }, [ranked, facetPool, facetPoolInYear, passesFacets, purposeCfg, factSelEffective, personFacts]);
  const recount = <T extends readonly (readonly [string, number])[]>(
    facet: T,
    counts: ReadonlyMap<string, number>,
  ) => facet.map(([v]) => [v, counts.get(v) ?? 0] as const);
  const roleFacetShown = recount(roleFacet, facetCounts.role);
  const deptFacetShown = recount(deptFacet, facetCounts.dept);
  const conceptFacetShown = recount(conceptFacet, facetCounts.concept);
  const factFacetShown = recount(factFacet, facetCounts.fact);
  const stageFacetShown = recount(stageFacet, facetCounts.stage);
  const researchCountsShown = researchCounts ? facetCounts.research : null;

  const hasFilters =
    deptSel.size > 0 ||
    conceptSel.size > 0 ||
    ctlOnly ||
    factSelEffective.size > 0 ||
    stageSel.size > 0 ||
    researchSelEffective.size > 0 ||
    roleSelEffective.size > 0;

  // Active filters, as removable chips above the results (mockup) — the rail's checkboxes are how
  // you SET a filter; the chips are what is currently ON, one click to drop. Keyed and labelled by
  // the same display value the facet toggles, so a chip's ✕ is exactly the checkbox's toggle.
  const filterChips: { key: string; label: string; onRemove: () => void }[] = [
    ...[...deptSel].map((v) => ({
      key: `dept:${v}`,
      label: v,
      onRemove: () => setDeptSel(toggled(deptSel, v)),
    })),
    ...[...conceptSel].map((v) => ({
      key: `concept:${v}`,
      label: v,
      onRemove: () => setConceptSel(toggled(conceptSel, v)),
    })),
    ...[...stageSel].map((v) => ({
      key: `stage:${v}`,
      label: v,
      onRemove: () => setStageSel(toggled(stageSel, v)),
    })),
    ...[...roleSelEffective].map((v) => ({
      key: `role:${v}`,
      label: v,
      onRemove: () => setRoleSel(toggled(roleSelEffective, v)),
    })),
    ...[...researchSelEffective].map((v) => ({
      key: `research:${v}`,
      label: RESEARCH_CHIP_LABEL.get(v) ?? v,
      onRemove: () => setResearchSel(toggled(researchSelEffective, v)),
    })),
    ...(ctlOnly
      ? [{ key: "ctl", label: "Holds a licensed technology", onRemove: () => setCtlOnly(false) }]
      : []),
    ...[...factSelEffective].map((k) => ({
      key: `fact:${k}`,
      label: MATCHA_FACT_FILTERS[k].label,
      onRemove: () => setFactSel(toggled(factSelEffective, k)),
    })),
  ];

  // Live rank travels with the row, so a filtered view still reads "this person is #7 overall",
  // not "#1 of the filtered three". It re-derives as sliders move. Ranks are POOL ranks — a
  // CTL-filtered view can legitimately read #137, because the filter now searches the pool.
  //
  // The rank is stamped from the FIT order and then carried, never recomputed — so sorting by
  // Name reorders the rows while each row keeps the rank it holds in the ranking. A sort that
  // renumbered rows would be claiming Alice is the best match because her name comes first.
  //
  // Stamped ONCE, here, and read by both consumers below: the facet-filtered view and the
  // shortlist. They must agree on what "#7" means, and they can only do that by numbering the
  // same list — a second `.map((c, i) => …)` further down would be a second, silently different
  // ranking the moment anything upstream of it filtered.
  //
  // Revised list: the rank counts against the people in scope (the ticked person types), so it is
  // recounted only when that scope is widened, never when another filter hides someone.
  const rankedRows = useMemo(
    () =>
      (revised && roleSelEffective.size > 0
        ? rankedInYear.filter((c) => roleSelEffective.has(roleCategoryLabel(c.measures?.roleCategory)))
        : rankedInYear
      ).map((c, i) => ({ c, rank: i + 1 })),
    [rankedInYear, revised, roleSelEffective],
  );
  const briefsStale = Boolean(briefsSavedAt && asOf && new Date(briefsSavedAt) < new Date(asOf));
  const fullTimeOnly = roleSelEffective.size === 1 && roleSelEffective.has(DEFAULT_PERSON_TYPE);
  // Revised: the default person type is a scope, not a filter; "include them" already says it.
  const shownChips =
    revised && fullTimeOnly
      ? filterChips.filter((c) => c.key !== `role:${DEFAULT_PERSON_TYPE}`)
      : filterChips;

  const personTypeGroup =
    roleFacet.length > 0 ? (
      <FacetGroup
        label="Person type"
        options={roleFacetShown}
        selected={roleSelEffective}
        onToggle={(v) => setRoleSel(toggled(roleSelEffective, v))}
        title="The Enterprise Directory's person type — faculty, postdoc, doctoral student, and so on."
      />
    ) : null;

  // Uncapped, and deliberately: this is every candidate that matches the filters, and it is
  // what the export sends. `visible` below is the same list with the render cap applied.
  const filtered = useMemo(
    () => rankedRows.filter(({ c }) => passesFacets(c)),
    [rankedRows, passesFacets],
  );

  // Grant Matcha — the HARD eligibility gate, applied CLIENT-SIDE over already-fetched
  // candidates so relaxing an axis costs no round-trip. No requirements (or a relaxed toggle)
  // ⇒ `stageGate` is null ⇒ `eligibleRows === filtered`, so `/edit/matcha` gets the identical
  // list and an empty floor. A candidate with no career stage FAILS the gate rather than being
  // waved through — the same "absent is not zero" posture the measure filters above take — and
  // lands in the floor, recoverable by unchecking the axis.
  const stageGate = stageGateOn ? (eligibility?.careerStages ?? null) : null;
  const [eligibleRows, ineligibleRows] = useMemo(() => {
    if (!stageGate) return [filtered, [] as typeof filtered];
    const ok: typeof filtered = [];
    const no: typeof filtered = [];
    for (const row of filtered) {
      const stage = row.c.measures?.careerStage;
      (stage != null && stageGate.includes(stage) ? ok : no).push(row);
    }
    return [ok, no];
  }, [filtered, stageGate]);

  // Badging is INDEPENDENT of the toggle: it answers "does this candidate meet the opportunity's
  // STATED rule?", which is exactly what makes a row legible once the officer relaxes the gate and
  // ineligible people interleave back in by fit. Null ⇒ the opportunity states no rule ⇒ no badge
  // renders anywhere, which is the `/edit/matcha` case.
  const meetsStageRule = useMemo(() => {
    const stages = eligibility?.careerStages ?? null;
    if (!stages) return null;
    return (c: MatchaCandidate) => {
      const stage = c.measures?.careerStage;
      return stage != null && stages.includes(stage);
    };
  }, [eligibility?.careerStages]);

  // The cap lands on the FIT-ordered rows, then Name reorders that hundred. Slicing after the
  // name sort would paint the alphabetically-first 100 and call them the best matches.
  const visible = useMemo(() => {
    const rows = eligibleRows.slice(0, RESULT_MAX);
    return sort === "name" ? [...rows].sort((a, b) => compareByName(a.c, b.c)) : rows;
  }, [eligibleRows, sort]);

  /** The ineligible floor's painted rows — the SINGLE source for what the expanded list renders, so
   *  the truncation notice beside it can never disagree with it (the `shortlistRows` rule, applied
   *  to a fold instead of an export). `ineligibleRows` runs to the filtered pool's size (~800), not
   *  to `RESULT_MAX`, so above 100 this genuinely bites. */
  const ineligibleShown = useMemo(() => ineligibleRows.slice(0, RESULT_MAX), [ineligibleRows]);

  // The relevance floor. Full cards for strong/good; the weak tier collapses under one bar the
  // officer can expand. Relative BY CONSTRUCTION — `fitTier` buckets each row against the TOP hit
  // (the #1 always scores share 1.0 → "strong", so this never collapses everything), so the floor
  // tracks the result set's own distribution rather than an absolute cutoff. Only meaningful in fit
  // order: a name sort mixes tiers alphabetically, so it stays a flat list with no floor.
  const [showWeak, setShowWeak] = useState(false);
  // Grant Matcha — the eligibility floor's own collapse, independent of the relevance floor.
  const [showIneligible, setShowIneligible] = useState(false);
  const aboveFloor = useMemo(
    () =>
      sort === "fit" && (purposeCfg.showFit || revised)
        ? visible.filter((r) => candidateFitTier(r.c, topScore) !== "weak")
        : visible,
    [visible, sort, topScore, purposeCfg, revised],
  );
  // The fold reads past RESULT_MAX so head + fold add up to the headline count (101 = 19 + 82,
  // not 19 + 81). It renders only when opened.
  // ponytail: the head stays capped at RESULT_MAX; a run with >100 above the floor still drops
  // strong rows past 100 — page the head if that ever happens.
  const belowFloor = useMemo(
    () =>
      sort === "fit" && (purposeCfg.showFit || revised)
        ? (revised ? eligibleRows : visible).filter((r) => candidateFitTier(r.c, topScore) === "weak")
        : [],
    [visible, eligibleRows, sort, topScore, purposeCfg, revised],
  );

  // Never strand a collapse bar over an empty list. If nothing cleared the floor — a facet that
  // isolated only weak matches, or a weak top hit — there is no floor to draw, so show what we
  // have as flat cards. The bar appears only when there is genuinely a head above a tail.
  const primaryRows = useMemo(
    () => (aboveFloor.length > 0 ? aboveFloor : belowFloor.slice(0, RESULT_MAX)),
    [aboveFloor, belowFloor],
  );
  /** The grid's columns: the same order `conceptCoverage` gives every row. */
  const gridConcepts = useMemo(
    () => concepts.filter((c) => conceptWeight(c) > 0).sort((a, b) => conceptWeight(b) - conceptWeight(a)),
    [concepts],
  );
  const collapsedWeak = useMemo(
    () => (aboveFloor.length > 0 ? belowFloor : []),
    [aboveFloor, belowFloor],
  );

  /** The shortlist AS ROWS, and the single source for both the bar's count and the file it
   *  downloads — so the count can never promise rows the export does not write.
   *
   *  Read off `rankedRows`: the pool AFTER the year cutoff, BEFORE the facets. That split is not
   *  arbitrary, it is the one this whole file already draws — the cutoff REDEFINES the pool (see
   *  `rankedInYear`: facets count it, the rank is stamped from it), while a facet is a VIEW. A
   *  view must not quietly drop a person the officer picked by hand: shortlist three people, then
   *  narrow to one department to look for a fourth, and the other two are still shortlisted,
   *  because they were CHOSEN rather than matched. */
  const shortlistRows = useMemo(
    () => rankedRows.filter(({ c }) => shortlist.has(c.cwid)),
    [rankedRows, shortlist],
  );

  // ── Matcha Phase 3: briefs ──
  // On only for the email path's people results with a retained run to key on. Off ⇒ every row is
  // handed no brief props and the toolbar/title render exactly as master.
  const briefsOn = matchaBrief && !grantPath && target === "people" && submissionId != null;

  /** What "Draft briefs" drafts: the CURRENT view (sliders + filters applied), rows without a
   *  brief, or with one drafted before partnership angles existed (POST always redrafts, which
   *  adds the angle and keeps the officer's edits), and not already drafting. Ticked rows win
   *  (the shortlist, capped at the server's 20); otherwise the top 10 of the filtered,
   *  fit-ordered view. */
  const briefTargets = useMemo(() => {
    const lacks = (cwid: string) => {
      const b = briefMap.get(cwid);
      // A purpose with no angle never redrafts for one.
      return (
        (!b || (purposeCfg.angle && b.generated.angle === undefined)) && !briefDrafting.has(cwid)
      );
    };
    if (shortlistRows.length > 0) {
      return shortlistRows
        .map(({ c }) => c.cwid)
        .filter(lacks)
        .slice(0, BRIEF_SHORTLIST_MAX);
    }
    // `autoDraft`: the top of the view drafts itself, so the button ("Draft more") takes the next
    // people shown without a write-up.
    if (purposeCfg.autoDraft) {
      return eligibleRows
        .map(({ c }) => c.cwid)
        .filter(lacks)
        .slice(0, BRIEF_TOP_N);
    }
    return eligibleRows
      .slice(0, BRIEF_TOP_N)
      .map(({ c }) => c.cwid)
      .filter(lacks);
  }, [shortlistRows, eligibleRows, briefMap, briefDrafting, purposeCfg]);

  // `autoDraft` (Press comment): once a search that just finished has its results and saved
  // write-ups on screen, draft the top `BRIEF_TOP_N` shown that have none, for a sign-in that may
  // draft. Only a finished search arms it (`autoDraftArmedRef`), and firing disarms it, so a
  // purpose switch or a replay shows "Draft more" and drafts nothing until clicked.
  useEffect(() => {
    if (!purposeCfg.autoDraft || !briefsOn || !briefCanEdit || eligibleRows.length === 0) return;
    const key = `${submissionId}|${purposeCfg.briefStyle}`;
    if (briefsLoadedKey !== key || autoDraftArmedRef.current !== key) return;
    autoDraftArmedRef.current = null;
    enqueueBriefs(
      eligibleRows
        .slice(0, BRIEF_TOP_N)
        .map(({ c }) => c.cwid)
        .filter((c) => !briefMap.has(c)),
    );
    // Fires on the loaded-briefs signal; `enqueueBriefs` and the rows are read as they stand then.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [purposeCfg, briefsOn, briefCanEdit, briefsLoadedKey, submissionId, eligibleRows.length]);

  function briefStateFor(cwid: string): BriefState {
    if (briefDrafting.has(cwid)) return { kind: "drafting" };
    const brief = briefMap.get(cwid);
    if (brief) return { kind: "ready", brief };
    if (briefFailed.has(cwid)) return { kind: "failed" };
    return { kind: "none" };
  }

  function briefPropsFor(cwid: string): BriefRowProps {
    return {
      state: briefStateFor(cwid),
      records: briefRecords[cwid],
      canEdit: briefCanEdit,
      ...(contactOn ? { onEmail: () => emailOne(cwid) } : {}),
      onDraft: () => enqueueBriefs([cwid]),
      onPatch: (patch) => patchBrief(cwid, patch),
    };
  }

  function compactBriefLineFor(cwid: string): CompactBriefLine | undefined {
    const state = briefStateFor(cwid);
    if (state.kind === "drafting") return { kind: "drafting" };
    if (state.kind === "failed") return { kind: "failed" };
    if (state.kind === "ready") return { kind: "text", text: firstSentence(briefWhy(state.brief)) };
    return undefined;
  }

  const briefFailedCount = [...briefFailed].filter(
    (c) => !briefMap.has(c) && !briefDrafting.has(c),
  ).length;

  // ── Matcha Phase 4: the printable report ──
  /** Who "Report (PDF)" covers: the shortlist when anything is ticked (briefed or not — the
   *  prompt below says who lacks one), else every PI in the current view that HAS a brief.
   *  Capped at `REPORT_MAX`, in the view's rank order. */
  /** Every PI in the current view that has a brief: the report with nothing ticked, and the
   *  revised Export menu's "everyone with a brief" whatever is ticked. */
  const briefedReportCwids = useMemo(
    () =>
      briefsOn
        ? eligibleRows
            .filter(({ c }) => briefMap.has(c.cwid))
            .slice(0, REPORT_MAX)
            .map(({ c }) => c.cwid)
        : [],
    [briefsOn, eligibleRows, briefMap],
  );
  const reportCwids = useMemo(() => {
    if (!briefsOn) return [];
    return shortlistRows.length > 0
      ? shortlistRows.slice(0, REPORT_MAX).map(({ c }) => c.cwid)
      : briefedReportCwids;
  }, [briefsOn, shortlistRows, briefedReportCwids]);

  /** "Report (PDF)": straight to the new tab when every selected PI has a brief (synchronously,
   *  inside the click, so no popup blocker objects); otherwise the in-page prompt first. */
  function openReport(everyoneBriefed = false) {
    const cwids = everyoneBriefed ? briefedReportCwids : reportCwids;
    if (!submissionId || cwids.length === 0) return;
    // A brief drafted before partnership angles counts as missing: drafting it again (POST always
    // redrafts) adds the angle. A brief whose draft found no laboratory angle (`NO_LAB_ANGLE`) is
    // current: redrafting it would not add one.
    const missing = cwids.filter((c) => {
      const b = briefMap.get(c);
      return !b || (purposeCfg.angle && !briefAngle(b));
    });
    if (missing.length === 0) {
      window.open(reportHref(submissionId, cwids), "_blank", "noopener");
      return;
    }
    setReportPrompt({
      cwids,
      missing,
      outdated: missing.filter((c) => briefMap.has(c)).length,
      noun: !everyoneBriefed && shortlistRows.length > 0 ? "shortlisted" : "selected",
      phase: "ask",
      blocked: false,
    });
  }

  /** "Open report without them": still a click, so the tab opens synchronously. */
  function openReportAnyway() {
    if (!submissionId || !reportPrompt) return;
    window.open(reportHref(submissionId, reportPrompt.cwids), "_blank", "noopener");
    setReportPrompt(null);
  }

  /** "Draft N briefs, then open report": the SAME queue as the toolbar (one POST per PI,
   *  `BRIEF_CONCURRENCY` in flight), for the missing PIs only. */
  function draftThenReport() {
    if (!reportPrompt || !briefCanEdit) return;
    enqueueBriefs(reportPrompt.missing);
    setReportPrompt({ ...reportPrompt, phase: "drafting" });
  }

  // ── Matcha contact ──
  // Drafters with the email permission only (the contacts route checks `canEmail`; observers and
  // Communications never see these).
  const contactOn = briefsOn && briefCanEdit && canEmail;
  /** The search's focus for the outreach text: the title without its "{requester} — " prefix and
   *  without the preference suffix ("· Early career" describes the sponsor's ask, not the topic). */
  const contactFocus = titleOverride
    ? emailFocus(titleOverride, effectiveRequester)
    : (askTitleFrom(concepts, [], titleSummary, null)?.title ?? "");

  /** Addresses for `cwids`, resolved on CLICK by the gated route — never at render, never stored. */
  async function fetchContacts(cwids: readonly string[]): Promise<ContactsResult> {
    const r = await fetch("/api/edit/matcha/contacts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "same-origin",
      cache: "no-store",
      body: JSON.stringify({ submissionId, cwids }),
    });
    const body = (await r.json().catch(() => null)) as
      | (Partial<ContactsResult> & { ok?: boolean; error?: string })
      | null;
    if (!r.ok || !body?.ok) {
      throw new Error(
        CONTACT_ERRORS[body?.error ?? ""] ?? "Couldn't load the email addresses. Please try again.",
      );
    }
    return {
      contacts: body.contacts ?? [],
      missing: body.missing ?? [],
      officer: body.officer ?? { name: "", email: null },
    };
  }

  /** "Email selected (BCC)": resolve the ticked rows' addresses, then the editable dialog. */
  async function openEmailDialog() {
    if (!contactOn || shortlistRows.length === 0) return;
    const cwids = shortlistRows.map(({ c }) => c.cwid);
    setEmailDialog({ kind: "loading" });
    try {
      const res = await fetchContacts(cwids);
      const { subject, body } = buildGroupEmail({
        focus: contactFocus,
        requester: effectiveRequester,
        officerName: res.officer.name,
        officerDept: res.officer.dept,
      });
      setEmailDialog({ kind: "ready", ...res, subject, body, copied: null });
    } catch (err) {
      setEmailDialog({
        kind: "error",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /** One person for the targeted dialog; the brief's `updatedAt` versions their cached lines. */
  function targetedPerson(cwid: string, name: string): TargetedPerson {
    const b = briefMap.get(cwid);
    return { cwid, name, hasBrief: b != null, briefVersion: b?.updatedAt ?? "" };
  }

  /** "Email individually": the ticked rows in rank order. */
  function openTargetedDialog() {
    if (!contactOn || shortlistRows.length === 0 || shortlistRows.length > CONTACT_MAX) return;
    setTargetedPeople(
      shortlistRows.map(({ c }) => targetedPerson(c.cwid, c.name)),
    );
  }

  /** The pitch and subject, drafted by the gated route from the SAVED search. */
  async function draftPitch(): Promise<{ pitch: string; subject: string }> {
    const body = await postPitch({ submissionId });
    return { pitch: body.pitch ?? "", subject: body.subject ?? "" };
  }

  /** One researcher's second-person bullets and idea, drafted from their saved brief. */
  async function draftLines(cwid: string): Promise<{ bullets: string[]; idea: string }> {
    const body = await postPitch({ submissionId, cwid });
    return { bullets: body.bullets ?? [], idea: body.idea ?? "" };
  }

  /** Per-person "Email": the review dialog for that one person, so the message is the same
   *  second-person one as "Email individually" (never the brief's third-person angle). */
  function emailOne(cwid: string) {
    const row = shortlistRows.find(({ c }) => c.cwid === cwid) ?? eligibleRows.find(({ c }) => c.cwid === cwid);
    setTargetedPeople([targetedPerson(cwid, row?.c.name ?? "")]);
  }


  /** Missing PIs whose draft has landed (brief) or failed. An outdated brief is already in the
   *  map, so for it only leaving the drafting set counts (enqueueing adds it there at once). */
  const reportSettled = reportPrompt
    ? reportPrompt.missing.filter(
        (c) => !briefDrafting.has(c) && (briefMap.has(c) || briefFailed.has(c)),
      )
    : [];
  const reportFailed = reportPrompt ? reportSettled.filter((c) => briefFailed.has(c)) : [];

  // Every missing PI settled ⇒ open the report. This runs after an async wait, so a popup blocker
  // may refuse the tab: then the prompt stays up with an "Open report" link (a click) instead. A
  // failed PI is listed and still included, records only.
  useEffect(() => {
    if (!reportPrompt || reportPrompt.phase !== "drafting" || !submissionId) return;
    if (reportSettled.length < reportPrompt.missing.length) return;
    const tab = window.open(reportHref(submissionId, reportPrompt.cwids), "_blank");
    if (tab) tab.opener = null;
    if (tab && reportFailed.length === 0) setReportPrompt(null);
    else setReportPrompt({ ...reportPrompt, phase: "done", blocked: !tab });
  }, [reportPrompt, reportSettled.length, reportFailed.length, submissionId]);

  const nameOf = (cwid: string) => rankedRows.find(({ c }) => c.cwid === cwid)?.c.name ?? cwid;

  /** One mapping, both exports. Two copies of it would drift, and the file would then depend on
   *  which button the officer pressed — the rows are the same rows either way.
   *
   *  The rows are built HERE, from the officer's re-ranked, filtered list (a server re-run would
   *  only know the default ranking), and posted to the export route, which writes the `.xlsx`.
   *  ExcelJS stays out of the browser bundle. */
  async function exportXlsx(rows: readonly { c: MatchaCandidate; rank: number }[], shortlist: boolean) {
    const exportRows: MatchaExportRow[] = rows.map(({ c, rank }) => ({
      rank,
      cwid: c.cwid,
      name: c.name,
      title: c.title,
      department: c.department,
      fit: TIER_LABEL[candidateFitTier(c, topScore)],
      matchedConcepts: matchedConcepts(c, concepts).map((m) => m.concept.term),
      // Blank = the measure is absent, never "no stage" / "not a clinician" (#1654).
      careerStage: c.measures?.careerStage ? careerStageLabel(c.measures.careerStage) : "",
      clinician:
        c.measures?.isClinician === undefined ? "" : c.measures.isClinician ? "Yes" : "No",
      personType: roleCategoryLabel(c.measures?.roleCategory),
      researcherType: c.measures?.researcherType
        ? RESEARCHER_TYPE_LABEL[c.measures.researcherType]
        : "",
      // Blank = not computed (an older stored run); computed-and-empty says so.
      researchKind: c.measures?.researchKinds
        ? researchKindLabels(c.measures).join("; ") || "None evident"
        : "",
      technologyCount: c.technologyCount,
      profileUrl: new URL(profilePath(c.profileSlug), window.location.origin).toString(),
      // The export deliberately carries the PRE-gate set (an officer's outreach list), so
      // each row must say whether the page's gate shows it. `meetsStageRule` is the SAME
      // predicate the gate and the badges use — the stated rule, not the toggle — and it is
      // null on `/edit/matcha`, where the column (see the option below) does not exist.
      ...(meetsStageRule ? { eligible: meetsStageRule(c) ? "Yes" : "No" } : {}),
      // Matcha Phase 3 — the brief's why + topics (edited text when present). Never the note.
      ...(briefsOn ? briefExportFields(briefMap.get(c.cwid)) : {}),
    }));
    const title = titleOverride ?? ask?.title ?? null;
    setExportState("pending");
    try {
      const r = await fetch("/api/edit/matcha/export", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          rows: exportRows,
          eligibility: meetsStageRule != null,
          brief: briefsOn,
          // General: no Fit and no angle on screen, so none in the file.
          neutral: !purposeCfg.showFit && !purposeCfg.angle,
          shortlist,
          title,
        }),
      });
      if (!r.ok) throw new Error(`export ${r.status}`);
      downloadBlob(matchaExportFilename(title, shortlist, new Date()), await r.blob());
      setExportState("idle");
    } catch {
      setExportState("error");
    }
  }

  /** The compact sheet: the shortlist when there is one, else the filtered view, limited to
   *  people with a drafted brief. One row each; "Next step" is left blank for the officer. */
  const sheetRows = useMemo(
    () =>
      (shortlistRows.length > 0 ? shortlistRows : filtered).filter(({ c }) => briefMap.has(c.cwid)),
    [shortlistRows, filtered, briefMap],
  );
  async function exportSheet() {
    const sheet: MatchaSheetRow[] = sheetRows.map(({ c }) => ({
      name: c.name,
      profileUrl: new URL(profilePath(c.profileSlug), window.location.origin).toString(),
      fit: TIER_LABEL[candidateFitTier(c, topScore)],
      researcherType: c.measures?.researcherType
        ? RESEARCHER_TYPE_LABEL[c.measures.researcherType]
        : "",
      title: [c.title, c.department].filter(Boolean).join("\n"),
      ...sheetBriefFields(briefMap.get(c.cwid)!),
      // The row flag's text, once the Industry facts are loaded (blank: nothing to show).
      ...(rowParts?.has("translational") && personFacts
        ? { translationalRecord: translationalFlag(personFacts.get(c.cwid)) ?? "" }
        : {}),
      // Blank = emerging work was not computed for this run; computed-and-empty says so.
      emergingWork: emerging
        ? sheetEmergingWork(emerging.byCwid[c.cwid]) || "None found in the last 2 years."
        : "",
    }));
    const title = titleOverride ?? ask?.title ?? null;
    const shortlisted = shortlistRows.length > 0;
    setExportState("pending");
    try {
      const r = await fetch("/api/edit/matcha/export", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sheet, shortlist: shortlisted, title }),
      });
      if (!r.ok) throw new Error(`export ${r.status}`);
      downloadBlob(matchaExportFilename(title, shortlisted, new Date(), true), await r.blob());
      setExportState("idle");
    } catch {
      setExportState("error");
    }
  }

  /** Exports every row the filters matched — current sliders, current filters — NOT just the
   *  hundred we painted. An officer who filters to the CTL portfolio and gets 180 hits must
   *  download 180, not the first 100 with no warning that the rest exist.
   *
   *  Still REACHABLE once a shortlist exists, just no longer the unqualified "Export" — see the
   *  button, which renames itself rather than disappearing. Dropping it would strand the officer
   *  who ticked one row and still wanted the whole filtered list. */
  function exportFiltered() {
    void exportXlsx(filtered, false);
  }

  /** The default export once anything is ticked. Its own filename: these two files have the same
   *  columns and wildly different meanings, and a shortlist landing in Downloads under the name of
   *  the 400-row list is how the wrong one gets sent to a sponsor. */
  function exportShortlist() {
    void exportXlsx(shortlistRows, true);
  }

  /** "Copy list": names, title lines and write-ups of `rows`, as plain text. */
  async function copyList(rows: readonly { c: MatchaCandidate }[]) {
    const text = copyListText(
      rows.map(({ c }) => {
        const b = briefMap.get(c.cwid);
        // The name with degrees, as published; Press: the newest paper on the topic.
        const f = personFacts?.get(c.cwid);
        return {
          name: f?.publishedName ?? c.name,
          titleLine: candidateTitleLine(c),
          hook: newestPaperLine(f),
          // Donor: the outcomes line follows the summary. Never the questions (internal only).
          summary: b
            ? [briefWhy(b), b.generated.outcomes].filter((l) => l?.trim()).join("\n")
            : null,
        };
      }),
    );
    try {
      await navigator.clipboard.writeText(text);
      setCopyNote(
        `Copied ${rows.length} ${rows.length === 1 ? "person" : "people"} to the clipboard.`,
      );
    } catch {
      setCopyNote("Couldn't copy to the clipboard.");
    }
  }

  // #6d retained searches — the "Recent searches" drawer (Matcha.dc.html). ONE controlled shadcn
  // Sheet (no hand-rolled overlay/focus-trap), opened from a "Recent searches (N)" button on every
  // path: the page header while idle, the read-only ask card once a search has committed (grant
  // and email paths), and the idle inline list's "Show all N searches". The retention notice lives
  // in the drawer header, where #6d requires it be said.
  function closeRecentDrawer() {
    setDrawerOpen(false);
    setRecentMenuFor(null);
    setRecentConfirmFor(null);
  }

  /** Open results / Run again — the existing replay: set the textarea, run it. Open results is
   *  served from the stored run when one exists; Run again forces a fresh computation. Either way
   *  the drawer closes so the results are visible (D10 — the ask opens Full). */
  function replayRecent(h: Submission, opts: { fresh?: boolean } = {}) {
    guardUnsaved(() => {
      closeRecentDrawer();
      setDescription(h.description);
      setLoadedExample(null);
      void runSearch(h.description, { purpose: h.purpose, ...(opts.fresh ? { fresh: true } : {}) });
    });
  }

  /** Switch purpose on the open search: filters return to the new purpose's defaults and the
   *  labels change at once. The ranking is the same under every purpose, so nothing is re-run.
   *  Saved on the search (fire-and-forget: a failed save costs only the remembered tab). */
  function switchPurpose(next: MatchaPurpose) {
    if (next === purpose) return;
    const style = MATCHA_PURPOSES[next].briefStyle;
    // Another brief style shows other write-ups: the open editors go with the current ones.
    const restyle = matchaBrief && submissionId != null && style !== briefStyleRef.current;
    const go = () => {
      setPurpose(next);
      setResearchSel(null);
      setRoleSel(null);
      setFactSel(null);
      if (!submissionId) return;
      const sid = submissionId;
      // The briefs of the new style load once the saved purpose names it (the brief route reads
      // the style from it); until then the list shows none and nothing can be drafted.
      if (restyle) startBriefsFor(sid, style, false);
      void fetch("/api/edit/matcha", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ submissionId: sid, purpose: next }),
      })
        .then((r) => {
          if (restyle && r.ok && briefLive(sid, style)) void loadBriefs(sid);
        })
        .catch(() => undefined);
    };
    if (restyle) guardUnsaved(go);
    else go();
  }

  /** Edit ask and re-run — the paste goes back in the textarea, on the idle view, unrun. */
  function editRecent(h: Submission) {
    guardUnsaved(() => {
      closeRecentDrawer();
      setDescription(h.description);
      setLoadedExample(null);
      setEditing(true);
      setStatus({ kind: "idle" });
    });
  }

  const recentButton =
    history.length > 0 ? (
      // Grant path — the artboard sits this beside the icon re-run in the summary card's corner,
      // at the small control scale. Same drawer either way.
      <Button
        type="button"
        variant="outline"
        {...(grantPath ? { size: "sm" as const } : {})}
        onClick={() => setDrawerOpen(true)}
      >
        Recent searches ({history.length})
      </Button>
    ) : null;

  // The drawer's own filters. Search covers the title and the pasted text everywhere, and the
  // submitter's name only in the admin view (§10 — elsewhere the name is never shown, so matching
  // on it would surface rows for a reason the officer cannot see). Mine is offered only when the
  // server says this list holds other people's searches.
  const drawerQ = drawerQuery.trim().toLowerCase();
  const drawerRows = history.filter((h) => {
    if (historyScope === "all" && drawerScope === "mine" && h.mine !== true) return false;
    if (!drawerQ) return true;
    const hay = [h.title ?? "", h.description, historyScope === "all" ? h.submittedByName : ""]
      .join(" ")
      .toLowerCase();
    return hay.includes(drawerQ);
  });

  const historyDrawer = (
    <Sheet open={drawerOpen} onOpenChange={(o) => (o ? setDrawerOpen(true) : closeRecentDrawer())}>
      <SheetContent data-slot="matcha-history" className="gap-0">
        <SheetHeader className="border-apollo-border gap-3 border-b">
          <SheetTitle>Recent searches ({history.length})</SheetTitle>
          {/* The retention notice, and it must track §9's scope or it is a lie in whichever
              direction it is left. Each branch states exactly who can read THIS list, and it
              leads: who can see this is what the reader needs BEFORE they paste, not after. */}
          <SheetDescription className="pr-6">
            {historyScope === "all"
              ? "You are seeing every user's searches."
              : "Only you, developers, and console administrators can see your searches."}{" "}
            They&rsquo;re saved — including the description you pasted — so we can measure and
            improve match quality against real opportunity text. Delete any search to remove its
            text for good.
          </SheetDescription>
          <Input
            type="search"
            aria-label="Search recent searches"
            placeholder={
              historyScope === "all"
                ? "Search titles, pasted text, people…"
                : "Search titles and pasted text…"
            }
            value={drawerQuery}
            onChange={(e) => {
              setDrawerQuery(e.target.value);
              setRecentMenuFor(null);
            }}
          />
          {historyScope === "all" ? (
            <div
              role="group"
              aria-label="Whose searches"
              className="bg-apollo-surface-2 inline-flex self-start rounded-lg p-[3px]"
            >
              {(
                [
                  ["everyone", "Everyone"],
                  ["mine", "Mine"],
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  aria-pressed={drawerScope === k}
                  onClick={() => {
                    setDrawerScope(k);
                    setRecentMenuFor(null);
                    setRecentConfirmFor(null);
                  }}
                  className={`rounded-md px-3 py-1 text-[13px] ${
                    drawerScope === k
                      ? "bg-apollo-surface text-foreground shadow-sm"
                      : "text-muted-foreground"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          ) : null}
        </SheetHeader>
        <ul className="min-h-0 flex-1 overflow-y-auto">
          {drawerRows.map((h) => {
            const title = h.title ?? "Untitled search";
            const runs = h.runCount ?? 1;
            const menuOpen = recentMenuFor === h.id;
            const confirming = recentConfirmFor === h.id;
            const menuItems: { label: string; onSelect: () => void; destructive?: boolean }[] = [
              { label: "Open results", onSelect: () => replayRecent(h) },
              { label: "Run again", onSelect: () => replayRecent(h, { fresh: true }) },
              // The grant path's ask is the opportunity's own text (allowEditPaste=false) —
              // there is no textarea to put it back into.
              ...(allowEditPaste
                ? [{ label: "Edit ask and re-run", onSelect: () => editRecent(h) }]
                : []),
              {
                // The server erases EVERY run of the paste in the viewer's scope (DELETE), so a
                // grouped row says so before the officer confirms.
                label: runs > 1 ? `Delete all ${runs} runs…` : "Delete…",
                destructive: true,
                onSelect: () => {
                  setRecentMenuFor(null);
                  setRecentConfirmFor(h.id);
                },
              },
            ];
            return (
              <li
                key={h.id}
                data-slot="matcha-history-row"
                className="border-apollo-border relative flex flex-col gap-2 border-b px-4 py-3.5 sm:px-[22px]"
              >
                <div className="flex items-start gap-2.5">
                  {/* The row itself is Open results — the replayed request re-renders as the
                      read-only ask, so the row needs no request preview beyond its meta. */}
                  <button
                    type="button"
                    onClick={() => replayRecent(h)}
                    className="flex min-w-0 flex-1 flex-col gap-0.5 text-left"
                  >
                    <span className="text-foreground/90 text-[15px] leading-snug font-medium break-words hover:underline">
                      {title}
                    </span>
                    {/* §10 — SUPERUSER VIEW ONLY, and the name rather than the cwid. Once the
                        list is scoped (§9) a normal user's rows are ALL their own, so the name
                        would be a constant repeated down the list. `submittedByName` is resolved
                        server-side with a cwid fallback — never blank, never "Unknown". */}
                    <span className="text-muted-foreground text-[12.5px]">
                      {formatSubmittedDate(h.createdAt)}
                      {historyScope === "all" ? ` · ${h.submittedByName}` : null}
                    </span>
                  </button>
                  <span className="text-muted-foreground shrink-0 pt-0.5 text-[12.5px] whitespace-nowrap">
                    {h.candidateCount} matched
                  </span>
                  <button
                    type="button"
                    aria-label={`Actions for search: ${title}`}
                    aria-haspopup="menu"
                    aria-expanded={menuOpen}
                    onClick={() => {
                      setRecentMenuFor(menuOpen ? null : h.id);
                      setRecentConfirmFor(null);
                    }}
                    className={`border-apollo-border text-foreground flex size-7 shrink-0 items-center justify-center rounded-md border ${
                      menuOpen ? "bg-apollo-surface-2" : "bg-apollo-surface"
                    }`}
                  >
                    <MoreHorizontal className="size-4" aria-hidden />
                  </button>
                </div>
                {runs > 1 ? (
                  <span className="bg-apollo-surface-2 text-foreground self-start rounded-full px-2.5 py-0.5 text-[12px]">
                    {runs} runs
                  </span>
                ) : null}
                {menuOpen ? (
                  <div
                    role="menu"
                    aria-label={`Actions for ${title}`}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") {
                        e.stopPropagation(); // close the menu, not the whole drawer
                        setRecentMenuFor(null);
                      }
                    }}
                    className="border-apollo-border-strong bg-apollo-surface absolute top-12 right-4 z-10 flex min-w-[190px] flex-col rounded-[10px] border p-1 shadow-lg sm:right-[22px]"
                  >
                    {menuItems.map((m) => (
                      <button
                        key={m.label}
                        type="button"
                        role="menuitem"
                        onClick={m.onSelect}
                        className={`hover:bg-apollo-surface-2 rounded-md px-2.5 py-2 text-left text-[13.5px] ${
                          m.destructive
                            ? "text-destructive border-apollo-border mt-1 border-t"
                            : "text-foreground"
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                ) : null}
                {confirming ? (
                  <ConfirmDeleteSearch
                    title={title}
                    runs={runs}
                    onCancel={() => setRecentConfirmFor(null)}
                    onConfirm={() => {
                      setRecentConfirmFor(null);
                      void deleteSubmission(h.id);
                    }}
                  />
                ) : null}
              </li>
            );
          })}
          {drawerRows.length === 0 ? (
            <li className="text-muted-foreground px-[22px] py-8 text-center text-sm">
              {history.length === 0 ? "No saved searches." : "No searches match."}
            </li>
          ) : null}
        </ul>
      </SheetContent>
    </Sheet>
  );

  // Matcha Empty State redesign — retained searches, inline, below the idle ask card. Idle has
  // nothing to cover, so the newest searches are on the page rather than behind a click; the full
  // list (with search, scope and the per-row menu) is the drawer, which "Show all N searches"
  // opens. Same data (`history`/`historyScope`), same replay + delete handlers, no new fetch.
  const recentSearchesSection =
    history.length > 0 ? (
      <div data-slot="matcha-recent" className="mt-4">
        <div className="mb-2 flex items-center justify-between gap-3">
          <h2 className="text-[15px] font-semibold">
            Recent searches <span className="font-normal text-[#8b857b]">· {history.length}</span>
          </h2>
          {/* §9 — this note (and the drawer's own retention notice) only needs to say WHO can see
              the list when that list is bigger than "just you", i.e. the superuser view. */}
          {historyScope === "all" ? (
            <div className="text-muted-foreground flex items-center gap-1 text-[11px]">
              <Lock className="size-[11px]" aria-hidden />
              <span>Admin view: all users&rsquo; searches.</span>
              <HoverTooltip
                wide
                text="Searches are saved, including the description pasted, so match quality can be measured against real opportunity text. Deleting a search removes its text for good."
              >
                <span tabIndex={0} className="cursor-help underline decoration-dotted underline-offset-2">
                  Why?
                </span>
              </HoverTooltip>
            </div>
          ) : null}
        </div>
        <div className="border-apollo-border bg-apollo-surface overflow-hidden rounded-xl border shadow-[var(--apollo-shadow-card)]">
          {history.slice(0, 7).map((h) => (
            <div key={h.id} className="group relative">
              {/* Same replay as the drawer row: set the textarea, run it — the read-only ask
                  card renders once the response lands (D10). */}
              <button
                type="button"
                onClick={() => {
                  setDescription(h.description);
                  setLoadedExample(null);
                  void runSearch(h.description, { purpose: h.purpose });
                }}
                className="border-apollo-border hover:bg-apollo-rail block w-full border-b px-5 py-[13px] pr-10 text-left transition-colors last:border-b-0"
              >
                <div className="flex items-baseline gap-3">
                  <span className="min-w-0 flex-1 text-[13.5px] font-semibold">
                    {h.title ?? "Untitled search"}
                  </span>
                  {(h.runCount ?? 1) > 1 ? (
                    <span className="bg-apollo-surface-2 text-foreground shrink-0 rounded-full px-2 py-0.5 text-[11.5px]">
                      {h.runCount} runs
                    </span>
                  ) : null}
                  <span className="text-muted-foreground shrink-0 text-[12px] whitespace-nowrap">
                    {h.candidateCount} matched
                  </span>
                </div>
                {/* §10 — SUPERUSER VIEW ONLY, same rule the drawer applies. */}
                <div className="text-muted-foreground mt-1 text-[12px]">
                  {formatSubmittedDate(h.createdAt)}
                  {historyScope === "all" ? ` · ${h.submittedByName}` : null}
                </div>
              </button>
              {/* Hover-revealed, and a SIBLING of the row button (not nested inside it) — a
                  button-in-a-button is invalid HTML and would make this un-clickable in some
                  browsers. */}
              <button
                type="button"
                aria-label={`Delete search: ${h.title ?? h.description.slice(0, 60)}`}
                title="Delete: removes the saved text for good"
                onClick={(e) => {
                  e.stopPropagation();
                  void deleteSubmission(h.id);
                }}
                className="text-muted-foreground hover:bg-apollo-red-tint hover:text-apollo-maroon absolute top-2 right-2 rounded-md p-1.5 opacity-0 transition-colors group-hover:opacity-100 group-focus-within:opacity-100"
              >
                <Trash2 className="size-3.5" aria-hidden />
              </button>
            </div>
          ))}
          {history.length > 7 ? (
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              className="block w-full px-5 py-2.5 text-center text-[12.5px] font-medium text-[var(--color-accent-slate)] hover:underline"
            >
              Show all {history.length} searches
            </button>
          ) : null}
        </div>
      </div>
    ) : null;

  // D8 — a result row is the detailed card when density is Detailed OR the officer expanded it from
  // Compact; otherwise the one-line CompactRow, which expands in place on click. Used for both the
  // primary rows and the below-floor weak rows, so the floor and the density toggle compose.
  const renderResult = ({
    c,
    rank,
    eligBadge,
  }: {
    c: MatchaCandidate;
    rank: number;
    /** Explicit verdict for the eligibility floor. Omitted elsewhere ⇒ derived from the
     *  opportunity's stated rule, so the ordinary call sites need no change and
     *  `/edit/matcha` (no rule) gets `undefined` and renders no pill. */
    eligBadge?: EligBadge;
  }) => {
    const badge = eligBadge ?? (meetsStageRule ? (meetsStageRule(c) ? "eligible" : "relaxed") : undefined);
    // THE ONLY STATE A COLLAPSE MEANS ANYTHING IN. `toggled` was always a correct toggle, but it
    // hung solely off CompactRow — so the instant it ADDED a cwid the row it lived on unmounted,
    // and the expanded card that replaced it offered no way to fire it in the delete direction.
    // The toggle could only ever add; nothing but a new search emptied the set.
    //
    // Under Detailed the card IS the density: there is nothing to collapse TO, so the control must
    // not render — an affordance that puts a row back into a mode the officer is not in is worse
    // than the bug.
    const expandedFromCompact = density !== "detailed" && expanded.has(c.cwid);
    return density === "detailed" || expandedFromCompact ? (
      <ResearcherRow
        candidate={c}
        rank={rank}
        concepts={concepts}
        topScore={topScore}
        runId={runId}
        {...(expandedFromCompact
          ? { onCollapse: () => setExpanded((s) => toggled(s, c.cwid)) }
          : {})}
        selected={shortlist.has(c.cwid)}
        onSelect={() => setShortlist((s) => toggled(s, c.cwid))}
        {...(badge ? { eligBadge: badge } : {})}
        {...(briefsOn ? { brief: briefPropsFor(c.cwid) } : {})}
        emergingItems={emerging?.byCwid[c.cwid]}
      />
    ) : (
      <CompactRow
        candidate={c}
        rank={rank}
        concepts={concepts}
        topScore={topScore}
        staleYear={staleYear}
        onExpand={() => setExpanded((s) => toggled(s, c.cwid))}
        selected={shortlist.has(c.cwid)}
        onSelect={() => setShortlist((s) => toggled(s, c.cwid))}
        table={grantTable}
        {...(badge ? { eligBadge: badge } : {})}
        {...(briefsOn ? { briefsOn: true, briefLine: compactBriefLineFor(c.cwid) } : {})}
      />
    );
  };

  // Grant path × compact density = the artboard's results TABLE: header row + grid rows in one
  // card. Detailed keeps its card list untouched (spec), and `/edit/matcha` keeps everything.
  const grantTable = grantPath && density === "compact";

  /** The relevance floor, in either chrome. Grant path: the artboard's full-width greige toggle
   *  bar (label inline, slate Show/Hide right, revealed rows dimmed); email path: the dashed
   *  divider + rounded bar, verbatim. Numbers come from what the code computes today — no
   *  threshold or predicate moved. */
  const weakFloorSection =
    collapsedWeak.length > 0 ? (
      <div data-slot="matcha-floor">
        {grantPath ? (
          <button
            type="button"
            onClick={() => setShowWeak((v) => !v)}
            aria-expanded={showWeak}
            className={`bg-apollo-surface-2 hover:bg-apollo-rail flex w-full items-center justify-between gap-3 px-[18px] py-[11px] text-left text-[12.5px] transition-colors ${
              grantTable ? "border-apollo-border border-t" : "my-4 rounded-lg"
            }`}
          >
            <span className="text-muted-foreground">
              Relevance floor · {collapsedWeak.length} weaker match
              {collapsedWeak.length === 1 ? "" : "es"}, below {Math.round(TIER_GOOD * 100)}% of
              the third-best result
            </span>
            <span className="text-apollo-slate shrink-0 font-medium">
              {showWeak ? "Hide" : "Show"}
            </span>
          </button>
        ) : (
          <>
            <div className="my-4 flex items-center gap-3" aria-hidden="true">
              <div className="border-border h-0 flex-1 border-t border-dashed" />
              <span className="text-muted-foreground text-[11px] tracking-[0.04em]">
                RELEVANCE FLOOR
              </span>
              <div className="border-border h-0 flex-1 border-t border-dashed" />
            </div>
            <button
              type="button"
              onClick={() => setShowWeak((v) => !v)}
              aria-expanded={showWeak}
              className="bg-muted/40 hover:bg-muted/60 flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2.5 text-left text-sm transition-colors"
            >
              <span className="text-muted-foreground">
                {`${collapsedWeak.length} weaker match${
                  collapsedWeak.length === 1 ? "" : "es"
                } — below ${Math.round(TIER_GOOD * 100)}% of the third-best result`}
              </span>
              <span className="shrink-0 font-medium text-[var(--color-accent-slate)]">
                {showWeak ? "Hide ↑" : "Show ↓"}
              </span>
            </button>
          </>
        )}
        {showWeak ? (
          /* Artboard: revealed floor rows render dimmed — they are below the floor for a
             reason, and 0.65 says so without hiding them. */
          <ul className={grantPath ? (grantTable ? "opacity-65" : "mt-4 opacity-65") : "mt-4"}>
            {collapsedWeak.map(({ c, rank }) => (
              <li key={c.cwid}>{renderResult({ c, rank })}</li>
            ))}
          </ul>
        ) : null}
      </div>
    ) : null;

  /** Grant Matcha — the ELIGIBILITY floor, distinct from the relevance floor above. Everyone the
   *  hard axis dropped stays reachable behind a toggle: a matcher that silently buries a
   *  well-matched researcher teaches the officer to distrust it. Empty (so absent) on
   *  `/edit/matcha`, which has no hard axis — the non-grant chrome branch below survives only
   *  for that impossibility's sake (this floor cannot render without `eligibility`). */
  const eligFloorSection =
    ineligibleRows.length > 0 ? (
      <div data-slot="matcha-elig-floor">
        {grantPath ? (
          <button
            type="button"
            onClick={() => setShowIneligible((v) => !v)}
            aria-expanded={showIneligible}
            className={`bg-apollo-surface-2 hover:bg-apollo-rail flex w-full items-center justify-between gap-3 px-[18px] py-[11px] text-left text-[12.5px] transition-colors ${
              grantTable ? "border-apollo-border border-t" : "my-4 rounded-lg"
            }`}
          >
            <span className="text-muted-foreground">
              Filtered by eligibility · {ineligibleRows.length} researcher
              {ineligibleRows.length === 1 ? "" : "s"}, well-matched but ineligible
            </span>
            <span className="text-apollo-slate shrink-0 font-medium">
              {showIneligible ? "Hide" : "Show"}
            </span>
          </button>
        ) : (
          <>
            <div className="my-4 flex items-center gap-3" aria-hidden="true">
              <div className="border-border h-0 flex-1 border-t border-dashed" />
              <span className="text-muted-foreground text-[11px] tracking-[0.04em]">
                FILTERED BY ELIGIBILITY
              </span>
              <div className="border-border h-0 flex-1 border-t border-dashed" />
            </div>
            <button
              type="button"
              onClick={() => setShowIneligible((v) => !v)}
              aria-expanded={showIneligible}
              className="bg-muted/40 hover:bg-muted/60 flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2.5 text-left text-sm transition-colors"
            >
              <span className="text-muted-foreground">
                {ineligibleRows.length} researcher
                {ineligibleRows.length === 1 ? "" : "s"} filtered out — well-matched but
                ineligible for this opportunity
              </span>
              <span className="shrink-0 font-medium text-[var(--color-accent-slate)]">
                {showIneligible ? "Hide ↑" : "Show ↓"}
              </span>
            </button>
          </>
        )}
        {showIneligible ? (
          <>
            <ul className={grantPath ? (grantTable ? "opacity-65" : "mt-4 opacity-65") : "mt-4"}>
              {ineligibleShown.map(({ c, rank }) => (
                <li key={c.cwid}>{renderResult({ c, rank, eligBadge: "filtered" })}</li>
              ))}
            </ul>
            {/* The bar counts the whole exclusion (that IS the number the officer
                needs); the list is capped by the same render bound as the main one.
                Say so when it bites, or the bar promises N and delivers 100. */}
            {ineligibleRows.length > ineligibleShown.length ? (
              <p
                className={`text-muted-foreground text-[11px] ${
                  grantTable ? "px-[18px] py-3" : "mt-4"
                }`}
              >
                Showing the first {ineligibleShown.length} of {ineligibleRows.length} — narrow
                the results to see the rest
              </p>
            ) : null}
          </>
        ) : null}
      </div>
    ) : null;

  const titleRenamed = Boolean(titleOverride && titleOverride !== ask?.title);
  const renameButton = (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      aria-label="Rename this search"
      onClick={() => {
        setTitleDraft(titleOverride ?? ask?.title ?? "");
        setRenameError(false);
        setRenaming(true);
      }}
    >
      Rename
    </Button>
  );
  const asOfLabel = asOf
    ? new Date(asOf).toLocaleDateString(undefined, { month: "short", day: "numeric" })
    : null;
  const asOfEarlierDay =
    asOf != null && new Date(asOf).toDateString() !== new Date().toDateString();
  const searchAgainButton = (
    <Button
      type="button"
      disabled={pending}
      onClick={() =>
        guardUnsaved(() => void runSearch(matchedText, { include: included, fresh: true }))
      }
      {...(revised
        ? // The lesser action beside Edit request: a text button, read with its date.
          {
            variant: "link" as const,
            size: "sm" as const,
            className: "h-8 px-0 text-[13px] text-[var(--color-accent-slate)]",
          }
        : {
            className:
              "bg-[var(--color-accent-slate)] text-white hover:bg-[var(--color-accent-slate)]/90",
          })}
    >
      {pending ? <RankingLabel /> : revised ? "Refresh" : "Re-run match"}
    </Button>
  );

  // ── Revised list + detail panel ──
  /** Every row the revised list can paint: the head, then the weaker-matches fold. */
  const listRows = useMemo(() => [...primaryRows, ...collapsedWeak], [primaryRows, collapsedWeak]);
  /** The open person's row; undefined once they leave the list, which closes the panel. */
  const detailRow = detailCwid ? listRows.find(({ c }) => c.cwid === detailCwid) : undefined;

  // ── Feedback (MATCHA_FEEDBACK) ──
  /** The rows the list shows under Fit order, whatever the sort, each with the fit label shown
   *  for it. A mark stores the person's place here, never their A to Z place. */
  const feedbackRows = useMemo(() => {
    if (!feedbackUser || !revised) return [];
    let rows = listRows;
    // Where the head ends and the "Weaker matches" fold begins, under Fit order.
    let head = primaryRows.length;
    if (sort !== "fit") {
      const weak = ({ c }: (typeof listRows)[number]) => candidateFitTier(c, topScore) === "weak";
      const above = eligibleRows.slice(0, RESULT_MAX).filter((r) => !weak(r));
      const below = eligibleRows.filter(weak);
      rows = above.length > 0 ? [...above, ...below] : below.slice(0, RESULT_MAX);
      head = above.length > 0 ? above.length : rows.length;
    }
    return rows.map(({ c }, i) => ({
      cwid: c.cwid,
      tier: purposeCfg.showFit ? TIER_LABEL[candidateFitTier(c, topScore)] : "none",
      folded: i >= head,
    }));
  }, [feedbackUser, revised, listRows, primaryRows, sort, eligibleRows, topScore, purposeCfg]);
  const feedback = useMatchaFeedback({
    user: revised ? feedbackUser : undefined,
    submissionId,
    purpose,
    weights: {
      centrality: Object.fromEntries(concepts.map((c) => [c.term, c.centrality])),
      recency,
    },
    fitRows: feedbackRows,
  });
  const feedbackOn = feedback?.on ? feedback : null;
  /** Everyone this search ranked, for "in results at rank N" on a person named as missing. */
  const rankedByCwid = useMemo(
    () => new Map(rankedRows.map((r) => [r.c.cwid, { rank: r.rank, name: r.c.name }])),
    [rankedRows],
  );
  useFeedbackKeys(feedbackOn != null, (k) => {
    const i = detailRow ? listRows.indexOf(detailRow) : -1;
    if (k === "j" || k === "k") {
      const next = listRows[k === "j" ? i + 1 : i - 1];
      if (next) requestDetail(next.c.cwid);
    } else if (detailRow) {
      feedbackOn?.answer(detailRow.c.cwid, k === "y" ? "yes" : k === "m" ? "maybe" : "no");
    }
  });
  /** "Next unmarked": the next person down the list without an answer, wrapping at the end. */
  function openNextUnmarked() {
    const i = detailRow ? listRows.indexOf(detailRow) : -1;
    for (let d = 1; d <= listRows.length; d++) {
      const r = listRows[(i + d) % listRows.length];
      if (!feedback?.marks.has(r.c.cwid)) return requestDetail(r.c.cwid);
    }
  }
  /** The open person after a filter, sort or purpose change took them out of the list while
   *  their brief or note has unsaved edits: the panel stays until the edit is saved or dropped. */
  const heldRaw =
    detailCwid && !detailRow && detailDirty
      ? candidates.find((c) => c.cwid === detailCwid)
      : undefined;
  // Read under the same fit rule as the rows (`clinicalBacked`, set on the ranked list).
  const detailHeld =
    heldRaw && clinicalFacts !== undefined
      ? { ...heldRaw, clinicalBacked: clinicalBacking(clinicalFacts?.get(heldRaw.cwid)) }
      : heldRaw;
  const detailCandidate = detailRow?.c ?? detailHeld;
  // Every purpose: the open person's facts again, this time with the papers each
  // cited-papers count counts (Press: and the clips), and the parts only its sections read. The
  // run's facts carry what the rows show (the lists are too large for a whole pool); these
  // replace them in the detail panel once they arrive.
  const [detailFacts, setDetailFacts] = useState<{ key: string; facts: MatchaPersonFacts } | null>(
    null,
  );
  const detailFactsCwid = factParts ? (detailCandidate?.cwid ?? null) : null;
  const detailFactsKey = `${factsKey}:${detailFactsCwid}`;
  useEffect(() => {
    if (!detailFactsCwid) return;
    const key = detailFactsKey;
    void (async () => {
      try {
        const r = await fetch("/api/edit/matcha/facts", {
          method: "POST",
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({
            cwids: [detailFactsCwid],
            purpose,
            onTopic: factOnTopic,
            ...(detailNeedsMethods ? { methods: factMethods } : {}),
            papers: true,
          }),
        });
        if (!r.ok) return;
        const data = (await r.json()) as { facts?: Record<string, MatchaPersonFacts> };
        const facts = data.facts?.[detailFactsCwid];
        if (facts) setDetailFacts({ key, facts });
      } catch {
        /* the counts stay; reopening the person asks again */
      }
    })();
    // `purpose` and the descriptors are fixed by `factsKey` (the run and its purpose).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detailFactsKey]);
  useEffect(() => {
    if (detailCwid && !detailRow && !detailDirty) setDetailCwid(null);
  }, [detailCwid, detailRow, detailDirty]);
  /** Open another person, or close (null). Unsaved brief or note edits are asked about first. */
  function requestDetail(next: string | null) {
    if (next === detailCwid) return;
    if (detailDirtyRef.current) setDiscardPrompt({ next });
    else setDetailCwid(next);
  }
  const briefedCwids = useMemo(() => new Set(briefMap.keys()), [briefMap]);
  // Technical: each drafted person's methods for the request, shown on their row.
  const rowMethods = useMemo(
    () =>
      purposeCfg.rowFlags.includes("method")
        ? new Map([...briefMap].map(([cwid, b]) => [cwid, requestMethodLabels(b)] as const))
        : null,
    [purposeCfg, briefMap],
  );
  /** The list numbers its rows by position among those shown; the detail panel gives the rank
   *  among everyone in scope (the ticked person types), which no other filter recounts. */
  const rankNoun = fullTimeOnly ? "full-time faculty" : "people";

  /** What the no-evidence fold opens to, under either layout. */
  const noEvidenceBody = (
    <>
                        <p className="mt-1">
                          Ranked on the request but with no publication, grant or trial to show.
                        </p>
                        <ul className="mt-1 columns-1 gap-6 sm:columns-2">
                          {noEvidence.map((c) => (
                            <li key={c.cwid} className="break-inside-avoid py-0.5">
                              <a
                                href={profilePath(encodeURIComponent(c.profileSlug))}
                                className="text-foreground underline-offset-4 hover:underline"
                              >
                                {c.name}
                              </a>
                              {c.title ? ` · ${c.title}` : ""}{/* pub-html-ok: person job title */}
                            </li>
                          ))}
                        </ul>
    </>
  );

  /** The dialogs the output actions open (individual email, BCC email, the report prompt). One
   *  block, rendered beside whichever toolbar is on the page. */
  const outputDialogs = (
    <>
                    {targetedPeople && submissionId ? (
                      <TargetedEmailDialog
                        submissionId={submissionId}
                        people={targetedPeople}
                        focus={contactFocus}
                        requester={effectiveRequester ?? null}
                        loadContacts={() => fetchContacts(targetedPeople.map((p) => p.cwid))}
                        draftPitch={draftPitch}
                        draftLines={draftLines}
                        onClose={() => setTargetedPeople(null)}
                      />
                    ) : null}
                    {emailDialog ? (
                      <EmailSelectedDialog
                        state={emailDialog}
                        onChange={setEmailDialog}
                        onClose={() => setEmailDialog(null)}
                      />
                    ) : null}
                    {reportPrompt ? (
                      <Dialog
                        open
                        onOpenChange={(open) => {
                          if (!open) setReportPrompt(null);
                        }}
                      >
                        <DialogContent data-slot="matcha-report-prompt">
                          <DialogHeader>
                            <DialogTitle className="leading-snug">
                              {reportPromptTitle(reportPrompt)}
                            </DialogTitle>
                            <DialogDescription>
                              {reportPrompt.outdated === 0
                                ? 'Their sections will show records only (funding, appointments, key papers), with no "Why this PI" or discussion topics.'
                                : reportPrompt.outdated === reportPrompt.missing.length
                                  ? "Their sections will print without a partnership angle. Redrafting adds one and keeps your edits."
                                  : 'Researchers with no brief show records only, with no "Why this PI" or discussion topics; older briefs print without a partnership angle.'}
                            </DialogDescription>
                          </DialogHeader>
                          {!briefCanEdit ? (
                            <p className="text-sm">Ask a Scholars admin to draft them.</p>
                          ) : null}
                          {reportPrompt.phase === "drafting" ? (
                            <p className="text-sm" role="status">
                              Drafting{" "}
                              {Math.min(reportSettled.length + 1, reportPrompt.missing.length)} of{" "}
                              {reportPrompt.missing.length}…
                            </p>
                          ) : null}
                          {reportPrompt.phase === "done" && !reportPrompt.blocked ? (
                            <p className="text-sm" role="status">
                              The report opened in a new tab.
                            </p>
                          ) : null}
                          {reportFailed.length > 0 && reportPrompt.phase !== "ask" ? (
                            <p className="text-destructive text-sm">
                              Could not draft: {reportFailed.map(nameOf).join(", ")}. They stay in
                              the report
                              {reportFailed.some((c) => briefMap.has(c))
                                ? " as they were"
                                : ", records only"}
                              .
                            </p>
                          ) : null}
                          <DialogFooter>
                            {reportPrompt.phase === "ask" ? (
                              <>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => setReportPrompt(null)}
                                >
                                  Cancel
                                </Button>
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  onClick={openReportAnyway}
                                >
                                  {reportPrompt.outdated === 0
                                    ? "Open report without them"
                                    : "Open report as is"}
                                </Button>
                                {briefCanEdit ? (
                                  <Button
                                    type="button"
                                    variant="apollo"
                                    size="sm"
                                    onClick={draftThenReport}
                                  >
                                    {reportPrompt.outdated === reportPrompt.missing.length
                                      ? "Redraft"
                                      : "Draft"}{" "}
                                    {reportPrompt.missing.length} brief
                                    {reportPrompt.missing.length === 1 ? "" : "s"}, then open report
                                  </Button>
                                ) : null}
                              </>
                            ) : reportPrompt.phase === "done" ? (
                              <>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => setReportPrompt(null)}
                                >
                                  Close
                                </Button>
                                {reportPrompt.blocked && submissionId ? (
                                  <Button asChild variant="apollo" size="sm">
                                    <a
                                      href={reportHref(submissionId, reportPrompt.cwids)}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      onClick={() => setReportPrompt(null)}
                                    >
                                      Open report
                                    </a>
                                  </Button>
                                ) : null}
                              </>
                            ) : (
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                onClick={() => setReportPrompt(null)}
                              >
                                Cancel
                              </Button>
                            )}
                          </DialogFooter>
                        </DialogContent>
                      </Dialog>
                    ) : null}
    </>
  );

  /** Revised results: the page's one primary button. Ticked rows win, else the top of the view. */
  const draftBriefsButton =
    briefsOn && briefCanEdit && ranked.length > 0 ? (
      <Button
        type="button"
        variant="apollo"
        size="sm"
        disabled={briefTargets.length === 0}
        onClick={() => enqueueBriefs(briefTargets)}
      >
        {shortlistRows.length > 0
          ? `Draft briefs (${Math.min(shortlistRows.length, BRIEF_SHORTLIST_MAX)} selected)`
          : purposeCfg.autoDraft
            ? "Draft more"
            : `Draft briefs (top ${BRIEF_TOP_N})`}
      </Button>
    ) : null;

  /** The purpose control with its description line, under the request on the home page (the
   *  results page has the request strip's select). `action` is the one primary button beside
   *  it. Radios, so the arrow keys move between segments. One purpose means no control. */
  const purposeBlock = (action: React.ReactNode, tail: React.ReactNode) =>
    !grantPath && purposes && purposes.available.length > 1 ? (
      <fieldset
        data-slot="matcha-purpose"
        disabled={pending}
        className="border-apollo-border mt-4 border-t pt-3"
      >
        <legend className="sr-only">Purpose</legend>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <span aria-hidden="true" className="text-[13px] font-semibold">
            Purpose
          </span>
          <div className="border-border inline-flex flex-wrap rounded-md border p-0.5 text-sm">
            {purposes.available.map((p) => (
              <label key={p} className="cursor-pointer">
                <input
                  type="radio"
                  name="matcha-purpose"
                  value={p}
                  checked={purpose === p}
                  onChange={() => switchPurpose(p)}
                  className="peer sr-only"
                />
                <span className="block rounded px-3 py-1 transition-colors peer-checked:bg-[var(--color-accent-slate)] peer-checked:font-medium peer-checked:text-white peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--color-accent-slate)] peer-focus-visible:ring-offset-1">
                  {MATCHA_PURPOSES[p].label}
                </span>
              </label>
            ))}
          </div>
          {action}
        </div>
        <p role="status" className="text-muted-foreground mt-2 text-[13px] leading-relaxed">
          <b className="text-foreground font-semibold">{purposeCfg.lead}</b>
          {` ${purposeCfg.blurb}`}
          {tail}
        </p>
      </fieldset>
    ) : null;

  return (
    <PurposeContext.Provider value={purposeCfg}>
    <RevisedListContext.Provider value={revised}>
    <div data-slot="matcha-panel">
      <div className="mb-5 flex items-center gap-2">
        {/* The SCOPE copy rides the hover `ⓘ` beside the h1 — the "on the page" explainer. The
            nav-tab hover (`admin-subnav`) keeps the "before you land here" moment; the name is
            opaque until then, which is why BOTH hovers exist rather than one. (The idle-only
            subtitle below is different copy — paste-flow HOW-TO, not scope — per the Matcha
            Empty State artboard; it disappears once a search commits, the ⓘ never does.) */}
        <h1 className="text-2xl font-bold tracking-tight">
          {revised ? "Matcha" : "Matcha: Open search"}
        </h1>
        <HoverTooltip wide text={MATCHA_BLURB}>
          {/* tabIndex so the ⓘ is keyboard-reachable: this hover now carries the tool's scope copy
              that used to live in an always-visible subtitle, so focus-to-open + Radix's
              aria-describedby are what keep it accessible to keyboard/SR users. */}
          <span
            tabIndex={0}
            aria-label="About Matcha"
            className="text-muted-foreground inline-flex size-[18px] cursor-help items-center justify-center rounded-full border border-apollo-border-strong text-xs font-medium"
          >
            i
          </span>
        </HoverTooltip>
        {/* Recent searches (N) — the idle page's trigger (Matcha.dc.html header). Once a search
            commits, the same button moves into the read-only ask card beside Re-run. */}
        {!showAskCard && recentButton && !revised ? (
          <div className="ml-auto">{recentButton}</div>
        ) : null}
        {/* Revised results: these lead to other searches, so they sit on the title row, not in
            the request strip. New request goes back to an empty box (where "Try an example"
            lives), keeping the purpose, as editRecent does with a recent search's text. */}
        {showAskCard && revised ? (
          <div className="ml-auto flex items-center gap-1">
            {history.length > 0 ? (
              <Button type="button" variant="ghost" size="sm" onClick={() => setDrawerOpen(true)}>
                Recent searches ({history.length})
              </Button>
            ) : null}
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={pending}
              onClick={() =>
                guardUnsaved(() => {
                  setDescription("");
                  setLoadedExample(null);
                  setEditing(true);
                  setStatus({ kind: "idle" });
                })
              }
            >
              <Plus aria-hidden />
              New request
            </Button>
          </div>
        ) : null}
      </div>

      {/* Matcha Empty State — the artboard's maroon title rule + subtitle. Idle-only (the same
          `!showAskCard` condition the ask form below renders on): once a search commits, the
          ask card takes over as the page's headline element and this chrome steps back. */}
      {!showAskCard && revised ? (
        <p className="text-muted-foreground -mt-3 mb-4 text-[14px]">
          Find Weill Cornell researchers who match a request.
        </p>
      ) : null}
      {!showAskCard && !revised ? (
        <>
          <div aria-hidden="true" className="bg-apollo-maroon mt-2 mb-2.5 h-[3px] w-8 rounded-[2px]" />
          {/* Grant Matcha's corpus toggle changes what this surface ranks, so the paste-flow /
              researcher-ranking prose below would misdescribe it — subtitle is people-path only. */}
          {!grantMatcha ? (
            <p className="text-muted-foreground mb-4 max-w-[620px] text-[13.5px] leading-[1.55] text-pretty">
              Paste an opportunity description, an email from a sponsor, or a few phrases. Matcha
              reads it, extracts the concepts, and ranks Weill Cornell researchers against them.
            </p>
          ) : null}
        </>
      ) : null}

      {showAskCard && revised ? (
        <RequestStrip
          // A new request starts with its original text closed.
          key={matchedText}
          requester={effectiveRequester}
          title={titleOverride ?? ask?.title}
          titleEdited={titleRenamed}
          requesterEdited={requesterOverride != null}
          text={matchedText}
          segments={askSegments}
          purposes={purposes?.available ?? []}
          purpose={purpose}
          onPurpose={switchPurpose}
          pending={pending}
          {...(matchaBrief && submissionId ? { onSaveEdit: saveRequestEdit } : {})}
          // A changed text searches again from the same dialog. The results and any open person
          // stay until that search runs.
          onSearchText={searchEditedRequest}
          notice={
            <>
              {requestEditFailed ? (
                <p role="alert" data-slot="matcha-request-edit-failed" className="text-destructive mt-2 text-xs">
                  The search ran with the new text, but the title and requester changes
                  couldn&apos;t be saved. Use Edit request to try again.
                </p>
              ) : null}
              {matchSignal.thin ? (
                <div
                  role="status"
                  data-testid="matcha-thin-signal"
                  className="mt-3 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200"
                >
                  <span className="font-medium">Thin match.</span>{" "}
                  {THIN_SIGNAL_COPY[matchSignal.reason]}
                </div>
              ) : null}
            </>
          }
          asOf={asOfEarlierDay ? asOfLabel : null}
          searchAgain={
            asOfLabel ? (
              <HoverTooltip
                wide
                text={`Results are from ${asOfLabel}. Refresh runs the same search on current records.`}
              >
                {searchAgainButton}
              </HoverTooltip>
            ) : (
              searchAgainButton
            )
          }
        />
      ) : showAskCard ? (
        /* The mockup's "THE ASK": once a search commits, the textarea is replaced by the request
           shown READ-ONLY with its pulled-out terms highlighted, titled by the extractor's essence
           handle, with Edit paste / Re-run. (Title stays the console's sans, not the mockup's
           serif chrome — the panel deliberately keeps console chrome; see the file header.) */
        <div className="mb-4">
            <section
              data-slot="matcha-ask-card"
              className={`border-apollo-border bg-apollo-surface border px-5 py-4 shadow-[var(--apollo-shadow-card)] ${
                grantPath ? "rounded-[var(--apollo-radius-card)]" : "rounded-xl"
              }`}
            >
              {/* The mockup's header row: eyebrow + title on the left, the actions on the right —
                  ONE continuous padded card, no rule between header and body. Grant path
                  (Matcha Redesign.dc.html): the eyebrow names the SOURCE ("…from the opportunity
                  text" — the ask is the opportunity's own words, not something the officer
                  typed), the summary line is the extracted concepts, and the re-run is the
                  circular-arrows icon. NO "parsed …/scored …" dates ride this label: no data
                  source exists for them, and the artboard's dates are fiction. */}
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  {grantPath ? (
                    <span className="block text-[11px] font-semibold tracking-[0.06em] text-[#6f6a5e] uppercase">
                      Matcha · what we read from the opportunity text
                    </span>
                  ) : (
                    <span className="text-muted-foreground block text-[11px] tracking-[0.05em] uppercase">
                      What we read from the ask
                    </span>
                  )}
                  {grantPath ? (
                    concepts.length > 0 ? (
                      /* The artboard's 16px/600 summary: every extracted concept, joined — with
                         the active non-topical asks as a muted suffix, live under the officer's
                         checkboxes exactly as `ask.title` is on the email path. text-[16px], not
                         text-base — this theme remaps text-base to 15px (globals.css --text-base)
                         and the artboard's one exact headline value for this card is 16px. */
                      <h2 data-slot="matcha-ask" className="mt-1 text-[16px] font-semibold">
                        {concepts.map((c) => c.term).join(", ")}
                        {(() => {
                          const suffix = preferences
                            .filter((p) => activePrefs.has(p.label))
                            .map((p) => p.label);
                          return suffix.length > 0 ? (
                            <span className="font-normal text-[#8b857b]">
                              {" · "}
                              {suffix.join(" · ")}
                            </span>
                          ) : null;
                        })()}
                      </h2>
                    ) : null
                  ) : matchaBrief && submissionId && (titleOverride ?? ask?.title) ? (
                    // Matcha Phase 3 — the officer can rename the search (an industry ask's
                    // generated handle can be wrong, or a wave name is wanted). The generated
                    // title is never overwritten; display = override ?? generated.
                    renaming ? (
                      <div className="mt-1 flex flex-wrap items-center gap-1.5">
                        <Input
                          value={titleDraft}
                          maxLength={120}
                          aria-label="Search title"
                          onChange={(e) => setTitleDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") void saveTitle(generatedAsk?.title ?? "");
                            if (e.key === "Escape") setRenaming(false);
                          }}
                          className="bg-apollo-surface min-w-0 flex-[1_1_320px] text-base font-semibold"
                        />
                        <Button
                          type="button"
                          variant="apollo"
                          size="sm"
                          onClick={() => void saveTitle(generatedAsk?.title ?? "")}
                        >
                          Save
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => setRenaming(false)}
                        >
                          Cancel
                        </Button>
                        {renameError ? (
                          <span className="text-destructive w-full text-xs">
                            Couldn&apos;t rename. Please try again.
                          </span>
                        ) : null}
                      </div>
                    ) : (
                      <div className="mt-1 flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
                        <h2 data-slot="matcha-ask" className="text-base font-medium">
                          {titleOverride ?? ask?.title}
                        </h2>
                        {/* A title the server composed from the officer's requester is still
                            the generated one, not a Rename. */}
                        <span data-slot="matcha-title-tag" className="text-muted-foreground text-xs">
                          {titleRenamed ? "Renamed by you" : "Generated title"}
                        </span>
                        {renameButton}
                        {/* Who is asking — the model's guess, correctable. Same gate as Rename. */}
                        <div
                          data-slot="matcha-requester"
                          className="text-muted-foreground flex flex-wrap items-center gap-1.5 text-xs w-full"
                        >
                          {editingRequester ? (
                            <>
                              <Input
                                value={requesterDraft}
                                maxLength={120}
                                aria-label="Requester (who is asking)"
                                placeholder="Organization asking"
                                onChange={(e) => setRequesterDraft(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") void saveRequester();
                                  if (e.key === "Escape") setEditingRequester(false);
                                }}
                                className="bg-apollo-surface h-7 min-w-0 flex-[0_1_260px] text-xs"
                              />
                              <Button
                                type="button"
                                variant="apollo"
                                size="xs"
                                onClick={() => void saveRequester()}
                              >
                                Save
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="xs"
                                onClick={() => setEditingRequester(false)}
                              >
                                Cancel
                              </Button>
                              {requesterError ? (
                                <span className="text-destructive w-full">
                                  Couldn&apos;t save the requester. Please try again.
                                </span>
                              ) : null}
                            </>
                          ) : (
                            <>
                              {effectiveRequester ? (
                                <span>
                                  Requester:{" "}
                                  <span className="text-foreground font-medium">
                                    {effectiveRequester}
                                  </span>
                                  {" · "}
                                </span>
                              ) : null}
                              <Button
                                type="button"
                                variant="ghost"
                                size="xs"
                                aria-label={effectiveRequester ? "Edit requester" : "Add requester"}
                                onClick={() => {
                                  setRequesterDraft(effectiveRequester ?? "");
                                  setRequesterError(false);
                                  setEditingRequester(true);
                                }}
                              >
                                {effectiveRequester ? "Edit" : "Add requester"}
                              </Button>
                            </>
                          )}
                        </div>
                      </div>
                    )
                  ) : ask ? (
                    <h2
                      data-slot="matcha-ask"
                      className="mt-1 text-base font-medium"
                    >
                      {ask.title}
                    </h2>
                  ) : null}
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                  {/* Served from a persisted earlier run — say so, next to the button that
                      forces a fresh one. */}
                  {asOfLabel ? (
                    <span
                      data-slot="matcha-as-of"
                      className="text-muted-foreground mr-1 text-[12px] whitespace-nowrap"
                    >
                      Results from {asOfLabel}
                    </span>
                  ) : null}
                  {allowEditPaste ? (
                    <Button type="button" variant="outline" onClick={() => setEditing(true)}>
                      Edit paste
                    </Button>
                  ) : null}
                  {grantPath ? (
                    <>
                      {recentButton}
                      {/* The artboard's circular-arrows re-run. Same handler as "Re-run match";
                          `title` + `aria-label` because the visible content is an icon. */}
                      <Button
                        type="button"
                        variant="outline"
                        size="icon"
                        disabled={pending}
                        onClick={() =>
                          void runSearch(matchedText, { include: included, fresh: true })
                        }
                        title="Match researchers again"
                        aria-label="Match researchers again"
                      >
                        <RefreshCw className="size-4" aria-hidden />
                      </Button>
                    </>
                  ) : (
                    <>
                      {searchAgainButton}
                      {recentButton}
                    </>
                  )}
                </div>
              </div>

              {/* Self-awareness caveat for a thin extraction — read BEFORE the highlighted terms
                  below, so it caveats the ask rather than trailing the ranking it explains. */}
              {matchSignal.thin ? (
                <div
                  role="status"
                  data-testid="matcha-thin-signal"
                  className="mb-3 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200"
                >
                  <span className="font-medium">Thin match.</span>{" "}
                  {THIN_SIGNAL_COPY[matchSignal.reason]}
                </div>
              ) : null}

              {/* The committed paste (see `askQuote`). Grant path: collapsed behind the
                  artboard's disclosure — the opportunity's own synopsis is already on the page
                  above this card, so its highlighted copy is a reveal, not the headline. The
                  existing highlight markup and its explainer render unchanged inside. */}
              {grantPath ? (
                <div className="mt-3">
                  <button
                    type="button"
                    onClick={() => setShowSource((v) => !v)}
                    aria-expanded={showSource}
                    className="text-xs font-medium text-[var(--apollo-slate)] underline-offset-4 hover:underline"
                  >
                    {showSource
                      ? "Hide source text with matched concepts"
                      : "Show source text with matched concepts"}
                      <Caret dropdown open={showSource} className="ml-0.5 inline-block align-[-2px]" />
                  </button>
                  {showSource ? askQuote : null}
                </div>
              ) : (
                askQuote
              )}

            </section>
          </div>
      ) : (
        <>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            guardUnsaved(() => void runSearch(description));
          }}
          className="mb-4"
        >
          {/* Matcha Empty State — the artboard's ask card. Wraps the whole idle ask block (label,
              corpus toggle, textarea, footer) in the file's standard apollo card chrome; the
              recents section below stays a SIBLING, outside this card. */}
          <div className="border-apollo-border bg-apollo-surface rounded-xl border px-[22px] py-5 shadow-[var(--apollo-shadow-card)]">
            <div className="mb-1.5 flex items-center justify-between gap-3">
              <label htmlFor="matcha-description" className="block text-[13px] font-semibold">
                {revised ? "Request" : "The ask"}
              </label>
              <div className="flex items-center gap-3">
                {revised && description.length > 0 && !pending && !loadedExample ? (
                  <button
                    type="button"
                    onClick={() => setDescription("")}
                    className="text-xs text-[var(--color-accent-slate)] underline-offset-4 hover:underline"
                  >
                    Clear
                  </button>
                ) : null}
                {!grantPath && target === "people" ? (
                  <button
                    type="button"
                    aria-expanded={examplesOpen}
                    aria-controls="matcha-examples"
                    onClick={() => {
                      setExamplesOpen((o) => !o);
                      setExamplesGroup(null);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-md border border-[#d5e0ec] bg-[#ecf1f6] px-2.5 py-1 text-[13px] font-medium text-[var(--color-accent-slate)] hover:bg-[#dfe8f1] focus-visible:ring-2 focus-visible:ring-[var(--color-accent-slate)] focus-visible:outline-none"
                  >
                    Try an example
                    <Caret dropdown open={examplesOpen} />
                  </button>
                ) : null}
              </div>
            </div>
            {/* Grant Matcha (increment 3) — the corpus toggle, mirroring the increment-1 engine
                toggle chrome. Switching clears results back to the editable textarea so the officer
                re-runs the ask under the new target rather than reading a stale cross-target list. */}
            {grantMatcha ? (
              <div
                role="tablist"
                aria-label="Search target"
                className="mb-3 inline-flex rounded-md border border-[var(--color-border)] p-0.5 text-sm"
              >
                {(["people", "grants"] as const).map((t) => {
                  const isActive = target === t;
                  return (
                    <button
                      key={t}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      onClick={() => {
                        if (t === target) return;
                        setTarget(t);
                        setStatus({ kind: "idle" });
                        setEditing(true);
                      }}
                      data-testid={`matcha-target-${t}`}
                      className={[
                        "rounded px-3 py-1 transition-colors",
                        isActive
                          ? "bg-[var(--color-accent-slate)] font-medium text-white"
                          : "text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]",
                      ].join(" ")}
                    >
                      {t === "people" ? "Researchers" : "Opportunities"}
                    </button>
                  );
                })}
              </div>
            ) : null}
            <div className="relative">
              <textarea
                id="matcha-description"
                ref={descriptionRef}
                value={description}
                onChange={(e) => {
                  setDescription(e.target.value);
                  if (!e.target.value) setLoadedExample(null);
                }}
                rows={revised ? 5 : 6}
                disabled={revised && pending}
                onKeyDown={(e) => {
                  // Ctrl or Cmd plus Enter runs the search, like the button.
                  if (revised && e.key === "Enter" && (e.metaKey || e.ctrlKey) && description.trim()) {
                    e.preventDefault();
                    guardUnsaved(() => void runSearch(description));
                  }
                }}
                placeholder={
                  revised
                    ? "Paste an email or a description of what you are looking for."
                    : target === "grants"
                      ? "Describe the research to find matching funding opportunities…"
                      : "Paste the opportunity's description of their interest…"
                }
                className="border-border w-full rounded-md border bg-background px-3 py-2 text-sm focus:border-[var(--color-accent-slate)] focus:outline-none focus:ring-1 focus:ring-[var(--color-accent-slate)]"
                spellCheck={false}
              />
              {examplesOpen && !grantPath && target === "people" ? (
                <div
                  id="matcha-examples"
                  role="group"
                  aria-label="Examples"
                  onKeyDown={(e) => {
                    if (e.key === "Escape") setExamplesOpen(false);
                  }}
                  className="border-border absolute top-[-2px] right-0 z-20 w-[480px] max-w-full overflow-hidden rounded-xl border bg-background shadow-[0_12px_32px_rgba(42,36,33,0.16),0_2px_6px_rgba(42,36,33,0.08)]"
                >
                  {(() => {
                    const groups = exampleGroups(purposes?.available ?? [purpose], purpose);
                    const several = groups.length > 1;
                    return (
                      <>
                        <div className="border-apollo-border flex items-center justify-between gap-3 border-b px-4 py-2.5">
                          <span className="text-sm font-medium">Examples</span>
                          {several ? (
                            <span className="text-muted-foreground text-xs">
                              Picking one also sets the purpose
                            </span>
                          ) : null}
                        </div>
                        <div className="max-h-[420px] overflow-y-auto pt-1.5 pb-2">
                          {groups.map((g) =>
                            g.purpose === purpose || g.purpose === examplesGroup ? (
                              <div key={g.purpose}>
                                <div className="flex items-center gap-2 px-4 pt-2 pb-1">
                                  <span className="text-muted-foreground text-xs font-medium tracking-wide uppercase">
                                    {MATCHA_PURPOSES[g.purpose].label}
                                  </span>
                                  {several && g.purpose === purpose ? (
                                    <span className="rounded-full border border-[#d5e0ec] bg-[#ecf1f6] px-2 text-xs text-[var(--color-accent-slate)]">
                                      Current purpose
                                    </span>
                                  ) : null}
                                </div>
                                <ul aria-label={MATCHA_PURPOSES[g.purpose].label}>
                                  {/* Each example opens its own purpose, or the fallback this
                                      sign-in has. Not switchPurpose: nothing has run, so there is
                                      no saved search to re-label. */}
                                  {g.items.map(({ example, topic, role, preview }) => (
                                    <li key={example.label}>
                                      <button
                                        type="button"
                                        aria-label={example.label}
                                        onClick={() => {
                                          setDescription(example.text);
                                          setLoadedExample(topic);
                                          if (g.purpose !== purpose) setPurpose(g.purpose);
                                          setExamplesOpen(false);
                                          descriptionRef.current?.focus();
                                        }}
                                        className="group mx-2 flex w-[calc(100%-16px)] flex-col gap-0.5 rounded-lg px-2.5 py-2 text-left hover:bg-[#f4f1ed] focus-visible:bg-[#f4f1ed] focus-visible:ring-2 focus-visible:ring-[var(--color-accent-slate)] focus-visible:outline-none"
                                      >
                                        <span className="flex w-full items-baseline justify-between gap-3">
                                          <span className="text-sm">{topic}</span>
                                          <span className="text-muted-foreground text-xs whitespace-nowrap">
                                            {role}
                                          </span>
                                        </span>
                                        {/* ponytail: preview on hover/focus only, so the list stays scannable */}
                                        <span className="text-muted-foreground hidden text-xs leading-snug group-hover:block group-focus-visible:block">
                                          {`\u201c${preview}\u201d`}
                                        </span>
                                      </button>
                                    </li>
                                  ))}
                                </ul>
                                <div className="bg-apollo-border mx-4 my-1.5 h-px" />
                              </div>
                            ) : (
                              <button
                                key={g.purpose}
                                type="button"
                                aria-expanded={false}
                                onClick={() => setExamplesGroup(g.purpose)}
                                className="mx-2 flex w-[calc(100%-16px)] items-center justify-between rounded-lg px-2.5 py-2 text-left text-[13px] hover:bg-[#f4f1ed] focus-visible:bg-[#f4f1ed] focus-visible:ring-2 focus-visible:ring-[var(--color-accent-slate)] focus-visible:outline-none"
                              >
                                <span>{MATCHA_PURPOSES[g.purpose].label}</span>
                                <span className="text-muted-foreground" aria-hidden="true">
                                  ›
                                </span>
                              </button>
                            ),
                          )}
                        </div>
                      </>
                    );
                  })()}
                </div>
              ) : null}
            </div>
            {loadedExample && description ? (
              <div
                role="status"
                className="mt-2 flex flex-wrap items-center gap-3 rounded-md border border-[#d5e0ec] bg-[#ecf1f6] px-3.5 py-2 text-[13px] text-[var(--color-accent-slate)]"
              >
                <Info className="size-3.5 shrink-0" aria-hidden />
                <span className="flex-[1_1_300px]">
                  Example loaded: <span className="font-medium">{loadedExample}</span>. Edit it to
                  fit your real request, or run it as is to see how Matcha reads it.
                </span>
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => {
                    setDescription("");
                    setLoadedExample(null);
                    descriptionRef.current?.focus();
                  }}
                  className="underline underline-offset-2"
                >
                  Clear
                </button>
              </div>
            ) : null}
            {/* Slate, not `variant="apollo"` (maroon) — the whole matcher family (find-researchers,
                opportunity intake, and the mockup) is slate. */}
            {revised ? (
              <>
                <p className="text-muted-foreground mt-2 text-[13px]">
                  Paste it as it is. Matcha picks out the concepts and methods, and you can adjust
                  their weights on the next page.
                </p>
                {purposeBlock(
                  <Button
                    type="submit"
                    variant="apollo"
                    className="ml-auto max-[480px]:w-full"
                    disabled={pending || description.trim().length === 0}
                    aria-describedby={
                      description.trim().length === 0 ? "matcha-find-disabled" : undefined
                    }
                  >
                    {pending ? <RankingLabel /> : "Find researchers"}
                  </Button>,
                  <>
                    {" "}
                    You can switch purpose on the results page without searching again.
                    <span id="matcha-find-disabled" className="sr-only">
                      Paste a request to search.
                    </span>
                  </>,
                )}
              </>
            ) : (
              <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
                {/* Matcha Empty State — the idle hint. Empty paste: what nothing-typed-yet means
                    (and, since nothing is sent until submit, that nothing is retained yet either).
                    Non-empty: a live word count, so the officer has some sense of what they pasted
                    before running it. */}
                <span className="text-muted-foreground text-[12px]">
                  {description.trim().length === 0
                    ? "Paste text to enable matching. Nothing is saved until you run it"
                    : `${description.trim().split(/\s+/).length} words read`}
                </span>
                <Button
                  type="submit"
                  disabled={pending || description.trim().length === 0}
                  className="bg-[var(--color-accent-slate)] text-white hover:bg-[var(--color-accent-slate)]/90"
                >
                  {pending ? (
                    <RankingLabel />
                  ) : target === "grants"
                      ? "Rank opportunities"
                      : "Rank researchers"}
                </Button>
              </div>
            )}
          </div>
        </form>
        {/* Hidden while a search runs: the loading state below would otherwise sit under the
            whole list, out of view. */}
        {status.kind === "loading" ? null : revised ? (
          <RecentSearchesTable
            history={history}
            scopeAll={historyScope === "all"}
            onOpen={(h) =>
              guardUnsaved(() => {
                setDescription(h.description);
                setLoadedExample(null);
                void runSearch(h.description, { purpose: h.purpose });
              })
            }
            onDelete={(h) => void deleteSubmission(h.id)}
          />
        ) : (
          recentSearchesSection
        )}
        </>
      )}

      {status.kind === "loading" ? (
        <div aria-busy="true" ref={loadingRef} className="scroll-mt-4 scroll-mb-24">
          <p
            role="status"
            data-slot="matcha-loading"
            className="text-muted-foreground flex items-center gap-2 py-3 text-sm"
          >
            <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden />
            Ranking {targetNoun}…
          </p>
          <div className="space-y-3">
            {Array.from({ length: 4 }, (_, i) => (
              <div key={i} className="border-apollo-border bg-apollo-surface rounded-lg border p-4">
                <Skeleton className="h-3 w-1/4" />
                <Skeleton className="mt-2 h-4 w-2/3" />
              </div>
            ))}
          </div>
        </div>
      ) : status.kind === "error" ? (
        <p role="alert" className="text-muted-foreground py-4 text-sm">
          {status.message}
        </p>
      ) : status.kind === "ok" ? (
        target === "grants" ? (
          <GrantResults candidates={grantCandidates} topScore={grantTopScore} />
        ) : (
        <>
          {/* The ask (title + read-only, highlighted request) renders in the ask card above,
              in place of the textarea — see `showAskCard`. */}
          {ranked.length === 0 ? (
            /* #1919 — a bare "no researchers matched" reads as "Weill Cornell has nobody for
               this", which is rarely what happened. The concepts are already in state and are
               the only evidence of WHY nothing ranked, so the empty state names them: either
               the ask yielded no research concept at all (a mechanism or eligibility rules
               rather than a subject — the NIGMS RM1 case), or it yielded concepts that no
               profile matched. The officer can tell those apart at a glance; nothing here
               predicts the outcome, it reports it. */
            <div className="text-muted-foreground py-4 text-sm">
              <p>No researchers matched this description.</p>
              {concepts.length === 0 ? (
                <>
                  <p className="mt-1">
                    Nothing was extracted to search on — the ask may describe a funding mechanism or
                    its eligibility rules rather than a research area.
                  </p>
                  {/* The recovery path (grant path only — the email path's ask is already the
                      officer's own paste): the synopsis this ask was seeded from is often pure
                      mechanism prose, while the FOA's research-strategy section carries the
                      science the extractor needs. The grant ask itself is READ-ONLY
                      (allowEditPaste={false}, owner-ruled), so the paste has to happen on
                      /edit/matcha — the copy names that page. Extraction, seeding and the
                      auto-run are deliberately untouched — this is advice, not behavior. */}
                  {grantPath ? (
                    <p className="mt-1">
                      Pasting the FOA&rsquo;s research-strategy or program-description section into
                      a new ask on the Matcha page usually finds the research area.
                    </p>
                  ) : null}
                  {/* Same idiom as the synopsis header's More-information link (grant-matcha-panel):
                      the officer needs the FOA's full text to do the recovery above, and this is
                      where it lives. Absent `sourceUrl` — today's render, byte-identical. */}
                  {sourceUrl ? (
                    <a
                      href={sourceUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mt-2 inline-flex items-center gap-1 text-sm text-[var(--color-accent-slate)] hover:underline"
                    >
                      More information <ExternalLink className="size-3.5" aria-hidden />
                    </a>
                  ) : null}
                </>
              ) : (
                <p className="mt-1">
                  Searched on {concepts.map((c) => c.term).join(", ")} — no Weill Cornell
                  researcher matched {concepts.length === 1 ? "it" : "any of them"}.
                </p>
              )}
            </div>
          ) : (
            /* Two-column shell, matching the mockup's rail + results split and
               `/edit/find-researchers`'s idiom. lg:w-80 (not find-researchers' w-64) because
               this rail carries sliders and member chips. */
            <div className="flex flex-col gap-x-8 gap-y-6 lg:flex-row">
              {/* Warm-palette redesign — the rail is ONE greige unit (bg-apollo-rail + hairline
                  border), and the inner groups drop their own boxes: `divide-y` draws a single
                  hairline between whichever groups actually render (adjacent-sibling, so a hidden
                  group leaves no orphan rule). `p-1.5` is the mockup's 6px rail inset. */}
              {revised ? (
                <ResultsRail
                  concepts={concepts}
                  askSegments={askSegments}
                  allSliders={allSliders}
                  onToggleAllSliders={() => setAllSliders((v) => !v)}
                  onCentralityChange={setCentrality}
                  recency={hasRecencyData ? recency : null}
                  onPublishedSince={(year) =>
                    setRecency(year == null ? "recent" : { since: year })
                  }
                  recencyYears={Array.from(
                    { length: RECENCY_SINCE_SPAN },
                    (_, i) => currentYear - i,
                  )}
                  culled={culledVisible}
                  pending={pending}
                  atCap={atCap}
                  onAddCulled={addCulled}
                  preferences={preferences}
                  activePrefs={activePrefs}
                  onTogglePref={(label) => setActivePrefs(toggled(activePrefs, label))}
                  hasFilters={hasFilters}
                  onClearFilters={clearFilters}
                  roleFacet={roleFacetShown}
                  roleSel={roleSelEffective}
                  onToggleRole={(v) => setRoleSel(toggled(roleSelEffective, v))}
                  researchCounts={researchCountsShown}
                  researchSel={researchSelEffective}
                  onToggleResearch={(k) =>
                    setResearchSel(toggledResearch(researchSelEffective, k))
                  }
                  stageFacet={stageFacetShown}
                  stageSel={stageSel}
                  onToggleStage={(v) => setStageSel(toggled(stageSel, v))}
                  deptFacet={deptFacetShown}
                  deptSel={deptSel}
                  onToggleDept={(v) => setDeptSel(toggled(deptSel, v))}
                  ctlHolderCount={facetCounts.ctl}
                  ctlOnly={ctlOnly}
                  onToggleCtl={() => setCtlOnly(!ctlOnly)}
                  factFacet={factFacetShown}
                  factSel={
                    new Set([...factSelEffective].map((k) => MATCHA_FACT_FILTERS[k].label))
                  }
                  onToggleFact={(label) => {
                    const k = purposeCfg.factFilters.find(
                      (f) => MATCHA_FACT_FILTERS[f].label === label,
                    );
                    if (k) setFactSel(toggled(factSelEffective, k));
                  }}
                />
              ) : (
              <aside className="w-full shrink-0 divide-y divide-apollo-border rounded-xl border border-apollo-rail-border bg-apollo-rail p-1.5 lg:w-80 lg:self-start">
                {conceptPanels.concept.length > 0 ? (
                  <ConceptRail
                    title="Concepts"
                    concepts={conceptPanels.concept}
                    rare={rare}
                    onCentralityChange={setCentrality}
                  />
                ) : null}
                {conceptPanels.method.length > 0 ? (
                  <ConceptRail
                    title="Methods"
                    concepts={conceptPanels.method}
                    rare={rare}
                    onCentralityChange={setCentrality}
                  />
                ) : null}

                {/* #1780 Phase 2 — the extractor pulled these from the paste but the cut did NOT
                    search them. Click one to include it: unlike a slider, adding a term has to
                    RE-RUN (a new term has no scores in the browser yet). Additive up to the term
                    ceiling; kind-coloured to match the rail and the paste marks (blue concept /
                    purple method). Disappears once nothing is left to add. */}
                {culledVisible.length > 0 ? (
                  <div data-slot="matcha-culled" className="p-3">
                    <h2 className="text-base font-semibold">Also detected</h2>
                    <p className="text-muted-foreground mt-0.5 text-xs leading-relaxed">
                      Read from the request but not searched. Add one to include it; this runs the search again.
                    </p>
                    <ul className="mt-2 flex flex-wrap gap-1.5">
                      {culledVisible.map((c) => (
                        <li key={c.term}>
                          <button
                            type="button"
                            disabled={pending || atCap}
                            onClick={() => addCulled(c.term)}
                            aria-label={`Add ${c.term} to the search`}
                            className={`rounded-full border px-2 py-0.5 text-xs font-medium transition hover:brightness-95 disabled:cursor-not-allowed disabled:opacity-50 ${
                              c.kind === "method"
                                ? "border-[var(--color-facet-method-border)] bg-[var(--color-facet-method-fill)] text-[var(--color-facet-method-text)]"
                                : "border-[var(--color-facet-topic-border)] bg-[var(--color-facet-topic-fill)] text-[var(--color-facet-topic-text)]"
                            }`}
                          >
                            <span aria-hidden="true">+ </span>
                            {c.term}
                          </button>
                        </li>
                      ))}
                    </ul>
                    {atCap ? (
                      <p className="text-muted-foreground mt-2 text-xs italic">
                        Maximum terms reached.
                      </p>
                    ) : null}
                  </div>
                ) : null}

                {/* #1654 — the sponsor's non-topical asks, renamed "Eligibility" in the warm-palette
                    redesign and given the teal THIRD accent (blue/purple are the concept/method kinds,
                    green/amber the fit tiers — see the ELIGIBILITY role in globals.css). It stays a
                    NUDGE, not a filter: it reweights the ranking and hides no one, which is why it sits
                    apart from Filter. Each is checked by default — the sponsor said it — and unchecking
                    re-ranks live, the escape hatch when the extractor reads an ask that was never there.
                    ⚠ Open product Q for review: "Eligibility" reads like a hard gate but this only
                    NUDGES; keep the nudge sub-note, or change it to actually gate (a behaviour change,
                    not a rename). Default here: keep it a nudge. */}
                {preferences.length > 0 || eligibility ? (
                  <div data-slot="matcha-preferences" className="p-3">
                    <h2 className="flex items-center gap-2 text-base font-semibold text-elig-text">
                      <span
                        aria-hidden
                        className="inline-block size-2 shrink-0 rounded-full bg-elig-border"
                      />
                      Eligibility
                    </h2>
                    {/* Grant Matcha — the HARD axes, rendered RELEVANCE-DRIVEN: an axis appears only
                        when THIS opportunity carries that requirement, so most opportunities show
                        0–2. Absent on `/edit/matcha`, which keeps the nudge-only section verbatim. */}
                    {eligibility?.careerStages ? (
                      <div data-slot="matcha-elig-hard" className="mt-2">
                        <p className="text-muted-foreground text-xs leading-relaxed">
                          Hard filters from the opportunity. <b>Uncheck to reveal researchers
                          who&rsquo;d otherwise be filtered out</b> — you own the predicate, not the
                          extractor.
                        </p>
                        <label className="mt-2 flex cursor-pointer items-start gap-2 text-sm">
                          <input
                            type="checkbox"
                            className="mt-[3px] size-3.5 shrink-0 accent-elig-border"
                            checked={stageGateOn}
                            onChange={() => setStageGateOn((v) => !v)}
                          />
                          <span className="min-w-0">
                            <span className="font-medium">Career stage</span>
                            <span className="text-muted-foreground block text-xs leading-snug">
                              {stageGateOn
                                ? `Required: ${eligibility.careerStages
                                    .map((s) => careerStageLabel(s))
                                    .join(" · ")}`
                                : "Relaxed — ineligible researchers are shown, badged"}
                            </span>
                            {/* A checked hard filter that removes nobody is indistinguishable from
                                a broken one: the pool reads "160 → 160", every row badges Eligible,
                                and nothing says whether the gate ran. It usually HAS run and found
                                nothing to drop — most ranked pools are faculty, and this axis only
                                excludes students. Say so, rather than leaving the officer to guess.
                                (The gate itself is covered by the floor tests: absent or
                                out-of-set stages ARE dropped.) */}
                            {stageGateOn && ineligibleRows.length === 0 ? (
                              <span className="text-muted-foreground/80 block text-xs leading-snug">
                                Nobody in these results is excluded by it.
                              </span>
                            ) : null}
                            {/* Cite the sponsor, not just our mapping of it. The stage list is
                                SPS's vocabulary; this is the text it was derived from, and it is
                                usually absent from the synopsis on screen — so without it the axis
                                reads as a requirement nobody stated. */}
                            {eligibility.stageSource ? (
                              <span
                                className="text-muted-foreground/80 mt-0.5 block line-clamp-2 text-xs italic leading-snug"
                                title={eligibility.stageSource}
                              >
                                Opportunity&rsquo;s eligibility: &ldquo;{eligibility.stageSource}
                                &rdquo;
                              </span>
                            ) : null}
                          </span>
                        </label>
                      </div>
                    ) : null}
                    {/* US is DISPLAY-ONLY by design: only 4.2% of opportunities require person-level
                        citizenship and SPS holds no scholar citizenship field, so a toggle here would
                        either filter nothing or imply data we do not have. */}
                    {eligibility?.usRequired ? (
                      <p
                        data-slot="matcha-elig-us"
                        className="text-muted-foreground mt-2 text-xs leading-relaxed"
                      >
                        Requires US citizenship or permanent residency — confirm per candidate. Not
                        filterable here: the directory carries no citizenship field.
                      </p>
                    ) : null}
                    {preferences.length > 0 || eligibility?.esiTargeted ? (
                      <>
                    <p className="text-muted-foreground mt-0.5 text-xs leading-relaxed">
                      Requirements detected in the ask. These nudge the ranking — they don&rsquo;t hide
                      anyone.
                    </p>
                    <ul className="mt-2 space-y-2">
                      {/* ESI is SOFT on purpose — the extractor's `esi_targeted` is a priority, not a
                          gate — so it rides the same λ=0.25 preference boost and hides nobody. */}
                      {eligibility?.esiTargeted ? (
                        <li>
                          <label className="flex cursor-pointer items-start gap-2 text-sm">
                            <input
                              type="checkbox"
                              className="mt-[3px] size-3.5 shrink-0 accent-elig-border"
                              checked={esiBoostOn}
                              onChange={() => setEsiBoostOn((v) => !v)}
                            />
                            <span className="min-w-0">
                              <span className="font-medium">Early-stage investigator</span>
                              <span className="text-muted-foreground block text-xs italic leading-snug">
                                from this opportunity&rsquo;s eligibility — nudges ESI researchers up,
                                hides no one
                              </span>
                            </span>
                          </label>
                        </li>
                      ) : null}
                      {preferences.map((p) => (
                        <li key={p.label}>
                          <label className="flex cursor-pointer items-start gap-2 text-sm">
                            <input
                              type="checkbox"
                              className="mt-[3px] size-3.5 shrink-0 accent-elig-border"
                              checked={activePrefs.has(p.label)}
                              onChange={() => setActivePrefs(toggled(activePrefs, p.label))}
                            />
                            <span className="min-w-0">
                              <span className="font-medium">{p.label}</span>
                              <span className="text-muted-foreground block text-xs italic leading-snug">
                                from the ask: &ldquo;{p.evidence}&rdquo;
                              </span>
                            </span>
                          </label>
                        </li>
                      ))}
                    </ul>
                      </>
                    ) : null}
                  </div>
                ) : null}

                {/* The mockup's five groups. `Career stage` and `Clinician` were held back until
                    `measures` had a producer (#1654) — a filter that cannot filter is worse than
                    no filter. Both now render only when at least one ranked row carries the
                    measure, so they still disappear rather than lie. */}
                <div data-slot="matcha-facets" className="p-3">
                  <div className="flex items-baseline justify-between gap-2">
                    <h2 className="text-base font-semibold">Filter</h2>
                    <span className="text-muted-foreground text-xs tabular-nums">
                      {ranked.length} → {filtered.length}
                    </span>
                  </div>
                  {deptFacet.length > 0 ? (
                    <FacetGroup
                      label="Department"
                      options={deptFacetShown}
                      selected={deptSel}
                      onToggle={(v) => setDeptSel(toggled(deptSel, v))}
                    />
                  ) : null}
                  {conceptFacet.length > 0 ? (
                    <FacetGroup
                      label="Matched concept"
                      options={conceptFacetShown}
                      selected={conceptSel}
                      onToggle={(v) => setConceptSel(toggled(conceptSel, v))}
                    />
                  ) : null}
                  {stageFacet.length > 0 ? (
                    <FacetGroup
                      label="Career stage"
                      options={stageFacetShown}
                      selected={stageSel}
                      onToggle={(v) => setStageSel(toggled(stageSel, v))}
                      title="Years since terminal degree, bucketed — the same derivation the funding matcher ranks on."
                    />
                  ) : null}
                  {personTypeGroup}
                  {researchCountsShown ? (
                    <ResearchFacetGroup
                      counts={researchCountsShown}
                      selected={researchSelEffective}
                      onToggle={(k) => setResearchSel(toggledResearch(researchSelEffective, k))}
                    />
                  ) : null}
                  <FacetGroup
                    label="CTL portfolio"
                    title="Only researchers who already hold licensable technology in the CTL portfolio."
                    options={[["Holds a licensed technology", facetCounts.ctl]]}
                    selected={ctlOnly ? new Set(["Holds a licensed technology"]) : new Set()}
                    onToggle={() => setCtlOnly(!ctlOnly)}
                  />

                  <p className="text-muted-foreground mt-3 text-xs leading-relaxed">
                    Any within a group · all across groups. Filtering keeps each row’s original rank.
                  </p>
                  {hasFilters ? (
                    <button
                      type="button"
                      onClick={clearFilters}
                      className="text-muted-foreground mt-2 text-xs underline-offset-4 hover:underline"
                    >
                      Clear filters
                    </button>
                  ) : null}
                </div>
              </aside>
              )}

              <main className="min-w-0 flex-1">
                {revised ? (
                  <>
                    <ResultsToolbar
                      summary={peopleSummary(eligibleRows.length, rankedRows.length, fullTimeOnly)}
                      chips={shownChips}
                      sort={sort}
                      onSort={setSort}
                      fitLabel={purposeCfg.showFit ? "Fit" : "Rank"}
                      exports={
                        purposeCfg.outputs
                          ? [
                              ...(canDownload && purposeCfg.download && filtered.length > 0
                                ? [
                                    {
                                      key: "xlsx",
                                      label: `All ${filtered.length} shown (.xlsx)`,
                                      onSelect: exportFiltered,
                                    },
                                  ]
                                : []),
                              ...(canDownload &&
                              purposeCfg.download &&
                              briefsOn &&
                              purposeCfg.angle &&
                              sheetRows.length > 0
                                ? [
                                    {
                                      key: "sheet",
                                      label: `Compact sheet (${sheetRows.length})`,
                                      onSelect: () => void exportSheet(),
                                    },
                                  ]
                                : []),
                              // The whole-list report; the selection bar has the ticked rows'.
                              ...(canReport && purposeCfg.report && briefedReportCwids.length > 0
                                ? [
                                    {
                                      key: "report",
                                      label:
                                        purposeCfg.report === "briefing"
                                          ? "Briefing pages: everyone with a write-up"
                                          : "Report (PDF): everyone with a brief",
                                      onSelect: () => openReport(true),
                                    },
                                  ]
                                : []),
                              ...(purposeCfg.copyList && filtered.length > 0
                                ? [
                                    {
                                      key: "copy",
                                      label: `Copy list: all ${filtered.length} shown`,
                                      onSelect: () => void copyList(filtered),
                                    },
                                  ]
                                : []),
                            ]
                          : null
                      }
                      exportPending={exportState === "pending"}
                      exportError={exportState === "error"}
                      briefs={
                        briefsOn
                          ? {
                              drafted: briefMap.size,
                              draftedInTop: eligibleRows
                                .slice(0, BRIEF_TOP_N)
                                .filter(({ c }) => briefMap.has(c.cwid)).length,
                              // Counted from the people shown, so a brief a filter hides is
                              // never reported as sitting below the top of this list.
                              draftedBelowTop: eligibleRows
                                .slice(BRIEF_TOP_N)
                                .filter(({ c }) => briefMap.has(c.cwid)).length,
                              topN: BRIEF_TOP_N,
                              drafting: briefDrafting.size,
                              failed: briefFailedCount,
                              tip: briefsSavedAt
                                ? `Drafted ${formatBriefDate(briefsSavedAt, true)}.${
                                    briefsStale
                                      ? " That is before these results, so records may have changed."
                                      : ""
                                  }`
                                : null,
                              stale: briefsStale,
                            }
                          : null
                      }
                      draftButton={draftBriefsButton}
                      {...(feedback
                        ? { feedback: { on: feedback.on, onToggle: feedback.toggle } }
                        : {})}
                    />
                    {feedbackOn ? (
                      <VerdictBar
                        key={feedbackOn.key}
                        feedback={feedbackOn}
                        openCwid={detailRow?.c.cwid ?? null}
                        inResults={(cwid) => rankedByCwid.get(cwid)}
                      />
                    ) : null}
                    <SelectionBar
                      count={shortlistRows.length}
                      {...(contactOn
                        ? {
                            email: {
                              // Over the policy cap the server refuses; so does the page.
                              refusal:
                                shortlistRows.length > CONTACT_MAX
                                  ? `Email addresses are available for ${CONTACT_MAX} or fewer people. Untick some rows.`
                                  : null,
                              bccPending: emailDialog?.kind === "loading",
                              individuallyOpen: targetedPeople != null,
                              onBcc: () => void openEmailDialog(),
                              onIndividually: openTargetedDialog,
                            },
                          }
                        : {})}
                      {...(briefsOn && canReport && purposeCfg.outputs && purposeCfg.report
                        ? { onReport: () => openReport() }
                        : {})}
                      {...(purposeCfg.report === "briefing" ? { reportLabel: "Briefing pages" } : {})}
                      {...(purposeCfg.outputs && purposeCfg.download && canDownload
                        ? { onExport: exportShortlist }
                        : {})}
                      {...(purposeCfg.outputs && purposeCfg.copyList
                        ? { onCopy: () => void copyList(shortlistRows) }
                        : {})}
                      exportPending={exportState === "pending"}
                      onClear={() => setShortlist(new Set())}
                    />
                    {copyNote ? (
                      <p
                        role="status"
                        data-slot="matcha-copy-note"
                        className="text-muted-foreground -mt-1 mb-3 text-xs"
                      >
                        {copyNote}
                      </p>
                    ) : null}
                    {outputDialogs}
                  </>
                ) : (
                  <>
                <div className="mb-3 flex flex-wrap items-center gap-3">
                  {/* Grant path — the artboard's 15px/600 header; the email path keeps 16px. */}
                  <h2 className={grantPath ? "text-[15px] font-semibold" : "text-base font-semibold"}>
                    {/* `eligibleRows`, not `filtered` — the header must count the post-gate stage
                        it paints, with the gate's own count named beside it (see resultsSummary).
                        No gate ⇒ eligibleRows === filtered and the fourth argument is 0, so
                        `/edit/matcha` renders byte-identically. */}
                    {resultsSummary(
                      visible.length,
                      eligibleRows.length,
                      ranked.length,
                      ineligibleRows.length,
                    )}
                  </h2>
                  {/* gap-4 BETWEEN groups, tighter WITHIN: three adjacent pill groups with a
                      near-equal gap read as one long undifferentiated row (the D3 dial made it
                      seven pills), and the officer can no longer see which pill answers which
                      question. The container wraps, so the extra width costs nothing.
                      Within-group spacing is gap-1 for the recency dial and the density toggle, and
                      ZERO for the sort pair, which is conjoined into one segmented control — a
                      tighter bond than the other two, not a fourth idiom. The three-group read is
                      what gap-4 protects; do not flatten it. */}
                  <div className="ml-auto flex flex-wrap items-center gap-4">
                    {/* D3 — recency dial. Stays DETACHED pills — a three-mode dial with a year
                        sub-control, not a clean binary, so it does NOT conjoin the way the density and
                        sort pairs now do. Hidden entirely when the payload carries no years, because a
                        dial that cannot move anything is worse than no dial. "Since" reveals a native
                        year picker — a soft cutoff that down-weights older evidence to the floor,
                        never hides it (D4). */}
                    {hasRecencyData ? (
                      <div role="group" aria-label="Recency" className="flex items-center gap-1">
                        {/* Grant path — the three modes ride ONE artboard segmented pill (the
                            year sub-control stays a detached select beside it); the email path
                            keeps its detached pills. Same buttons, same handlers, either way. */}
                        <div className={grantPath ? SEG_TRACK : "contents"}>
                          {RECENCY_TABS.map((t) => {
                            const active =
                              t.key === "since" ? typeof recency === "object" : recency === t.key;
                            return (
                              <button
                                key={t.key}
                                type="button"
                                aria-pressed={active}
                                onClick={() =>
                                  setRecency(
                                    t.key === "since"
                                      ? { since: currentYear - RECENCY_SINCE_DEFAULT_AGE }
                                      : t.key,
                                  )
                                }
                                className={
                                  grantPath
                                    ? segClass(active)
                                    : `rounded-full border px-2.5 py-0.5 text-xs transition-colors ${
                                        active
                                          ? "border-[var(--color-accent-slate)] bg-[var(--color-accent-slate)] text-white"
                                          : "border-border text-foreground/80 hover:border-[var(--color-accent-slate)]"
                                      }`
                                }
                              >
                                {grantPath && t.key === "since" ? "Since…" : t.label}
                              </button>
                            );
                          })}
                        </div>
                        {typeof recency === "object" ? (
                          <select
                            aria-label="Recency cutoff year"
                            value={recency.since}
                            onChange={(e) => setRecency({ since: Number(e.target.value) })}
                            className="border-border bg-background text-foreground/80 rounded-full border px-1.5 py-0.5 text-xs"
                          >
                            {Array.from({ length: RECENCY_SINCE_SPAN }, (_, i) => currentYear - i).map(
                              (y) => (
                                <option key={y} value={y}>
                                  {y}
                                </option>
                              ),
                            )}
                          </select>
                        ) : null}
                      </div>
                    ) : null}
                    {/* D8 — density toggle, CONJOINED like the Sort pair (warm-palette redesign): one
                        shared border, radius on the outer edges only, `-ml-px` seam laps the second
                        segment's border onto the first, `z-10` on the active segment lifts its slate
                        edge over that seam. Density is ONE axis with two mutually-exclusive positions —
                        exactly the criterion the Sort comment uses to justify conjoining — so it should
                        read as a control with a position, not two independent pills that happen to
                        disagree. Recency stays detached: three-mode dial + year sub-control, not a
                        clean binary. The gap-4 between the three groups still does the grouping. */}
                    <div
                      role="group"
                      aria-label="Result density"
                      className={grantPath ? SEG_TRACK : "flex items-center"}
                    >
                      {(["detailed", "compact"] as const).map((d, i, arr) => (
                        <button
                          key={d}
                          type="button"
                          aria-pressed={density === d}
                          onClick={() => setDensity(d)}
                          className={
                            grantPath
                              ? `${segClass(density === d)} capitalize`
                              : `relative border px-2.5 py-0.5 text-xs capitalize transition-colors ${
                                  i === 0 ? "rounded-l-full" : "-ml-px"
                                } ${i === arr.length - 1 ? "rounded-r-full" : ""} ${
                                  density === d
                                    ? "z-10 border-[var(--color-accent-slate)] bg-[var(--color-accent-slate)] text-white"
                                    : "border-border text-foreground/80 hover:border-[var(--color-accent-slate)]"
                                }`
                          }
                        >
                          {d}
                        </button>
                      ))}
                    </div>
                    {/* Fit/Name are CONJOINED into one segmented control — no gap, one shared
                        border, radius on the pair's outer edges only. They are not two questions
                        like the groups either side of them; they are two positions of ONE, and
                        mutually exclusive, so the control should look like something with a
                        position rather than like two independent toggles that happen to disagree.
                        This TIGHTENS the pair within the three-group header — the gap-4 between
                        groups above still does the grouping, and must stay. `-ml-px` laps the
                        second pill's border onto the first's so the seam is one line, not two;
                        `z-10` on the active pill lifts its slate edge over that seam. */}
                    {/* Fit/Name is NOT on the artboard — artboard omission is not a removal
                        decision, so it stays, restyled to the same segmented idiom. */}
                    <div
                      role="group"
                      aria-label="Sort researchers"
                      className={grantPath ? SEG_TRACK : "flex items-center"}
                    >
                      {SORT_TABS.map((t, i) => (
                        <button
                          key={t.key}
                          type="button"
                          aria-pressed={sort === t.key}
                          onClick={() => setSort(t.key)}
                          className={
                            grantPath
                              ? segClass(sort === t.key)
                              : `relative border px-2.5 py-0.5 text-xs transition-colors ${
                                  i === 0 ? "rounded-l-full" : "-ml-px"
                                } ${i === SORT_TABS.length - 1 ? "rounded-r-full" : ""} ${
                                  sort === t.key
                                    ? "z-10 border-[var(--color-accent-slate)] bg-[var(--color-accent-slate)] text-white"
                                    : "border-border text-foreground/80 hover:border-[var(--color-accent-slate)]"
                                }`
                          }
                        >
                          {t.label}
                        </button>
                      ))}
                    </div>
                    {/* Once a shortlist exists this button RENAMES rather than disappears: the
                        unqualified "Export" is then the shortlist's, in the bar below, and this
                        one has to say out loud that it is the wider list. An officer who ticks
                        three rows and presses a button still labelled "Export (400)" gets 400
                        rows — and would have no reason to look at the filename to find out. */}
                    {briefsOn ? (
                      <div
                        data-slot="matcha-brief-toolbar"
                        className="flex flex-wrap items-center gap-2"
                      >
                        <span className="text-muted-foreground text-[12.5px]">
                          <b className="text-foreground font-semibold">Briefs</b>{" "}
                          {`${briefMap.size} drafted`}
                          {briefDrafting.size > 0 ? ` · ${briefDrafting.size} drafting` : ""}
                          {briefFailedCount > 0 ? ` · ${briefFailedCount} failed` : ""}
                          {briefsSavedAt
                            ? ` · drafted ${formatBriefDate(briefsSavedAt, true)}` +
                              " · records may have changed"
                            : ""}
                        </span>
                        {briefCanEdit ? (
                          <Button
                            type="button"
                            variant="apollo"
                            size="sm"
                            disabled={briefTargets.length === 0}
                            onClick={() => enqueueBriefs(briefTargets)}
                          >
                            {shortlistRows.length > 0
                              ? `Draft briefs (${Math.min(
                                  shortlistRows.length,
                                  BRIEF_SHORTLIST_MAX,
                                )} shortlisted)`
                              : `Draft briefs (top ${BRIEF_TOP_N})`}
                          </Button>
                        ) : null}
                      </div>
                    ) : null}
                    {purposeCfg.outputs && canDownload ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={exportFiltered}
                      disabled={filtered.length === 0 || exportState === "pending"}
                    >
                      <Download className="size-3.5" />
                      {shortlistRows.length > 0
                        ? `Export all (${filtered.length})`
                        : `Export (${filtered.length})`}
                    </Button>
                    ) : null}
                    {exportState === "error" ? (
                      <span role="alert" className="text-destructive text-xs">
                        Export failed. Try again.
                      </span>
                    ) : null}
                    {/* The compact sheet: people with a drafted brief, one row each. */}
                    {briefsOn && purposeCfg.angle && sheetRows.length > 0 ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => void exportSheet()}
                        disabled={exportState === "pending"}
                      >
                        <Download className="size-3.5" />
                        Compact sheet ({sheetRows.length})
                      </Button>
                    ) : null}
                    {/* Matcha Phase 4 — the printable report. Same flag as the briefs. */}
                    {briefsOn && purposeCfg.outputs && canReport ? (
                      reportCwids.length > 0 ? (
                        <Button type="button" variant="outline" size="sm" onClick={() => openReport()}>
                          <FileText className="size-3.5" />
                          Report (PDF)
                        </Button>
                      ) : (
                        <HoverTooltip
                          wide
                          text="Shortlist researchers, or draft briefs, to build a report."
                        >
                          <Button type="button" variant="outline" size="sm" disabled>
                            <FileText className="size-3.5" />
                            Report (PDF)
                          </Button>
                        </HoverTooltip>
                      )
                    ) : null}
                    {/* Matcha contact — drafters only; the ticked rows are the recipients. */}
                    {contactOn ? (
                      shortlistRows.length > CONTACT_MAX ? (
                        <HoverTooltip
                          wide
                          text={`Email addresses are available for ${CONTACT_MAX} or fewer people. Untick some rows.`}
                        >
                          <Button type="button" variant="outline" size="sm" disabled>
                            <Mail className="size-3.5" />
                            Email selected (BCC)
                          </Button>
                        </HoverTooltip>
                      ) : (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          data-slot="matcha-email-selected"
                          disabled={shortlistRows.length === 0 || emailDialog?.kind === "loading"}
                          onClick={() => void openEmailDialog()}
                        >
                          <Mail className="size-3.5" />
                          Email selected (BCC)
                        </Button>
                      )
                    ) : null}
                    {/* Matcha targeted messages — same audience and cap as the Bcc action. */}
                    {contactOn ? (
                      shortlistRows.length > CONTACT_MAX ? (
                        <HoverTooltip
                          wide
                          text={`Email addresses are available for ${CONTACT_MAX} or fewer people. Untick some rows.`}
                        >
                          <Button type="button" variant="outline" size="sm" disabled>
                            <Mail className="size-3.5" />
                            Email individually
                          </Button>
                        </HoverTooltip>
                      ) : (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          data-slot="matcha-email-individually"
                          disabled={shortlistRows.length === 0 || targetedPeople != null}
                          onClick={openTargetedDialog}
                        >
                          <Mail className="size-3.5" />
                          Email individually
                        </Button>
                      )
                    ) : null}
                    {outputDialogs}
                  </div>
                </div>

                {shownChips.length > 0 ? (
                  <div
                    data-slot="matcha-active-filters"
                    className="mb-3 flex flex-wrap items-center gap-1.5"
                  >
                    {shownChips.map((chip) => (
                      <span
                        key={chip.key}
                        className="border-apollo-border bg-apollo-surface-2 inline-flex items-center gap-1 rounded-full border py-0.5 pr-1 pl-2 text-xs"
                      >
                        <span className="max-w-[16rem] truncate">{chip.label}</span>
                        <button
                          type="button"
                          aria-label={`Remove ${chip.label} filter`}
                          onClick={chip.onRemove}
                          className="text-muted-foreground hover:text-foreground leading-none"
                        >
                          &times;
                        </button>
                      </span>
                    ))}
                    <button
                      type="button"
                      onClick={clearFilters}
                      className="text-muted-foreground ml-1 text-xs underline-offset-4 hover:underline"
                    >
                      Clear all
                    </button>
                  </div>
                ) : null}

                {/* The shortlist bar. It carries exactly ONE action, because exactly one exists:
                    Compare and "Draft sponsor intro" are parked (2026-07-16, decisions 4/5) and
                    are not stubbed here — a disabled button for an unbuilt feature is a promise
                    the surface cannot keep, and this console has shipped enough inert controls.
                    The count is `shortlistRows`, not `shortlist.size`, so it counts what Export
                    will actually write rather than what the Set remembers. */}
                {shortlistRows.length > 0 && purposeCfg.outputs && canDownload ? (
                  <div
                    data-slot="matcha-shortlist"
                    className="border-apollo-border bg-apollo-surface-2 mb-3 flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2"
                  >
                    <span className="text-sm font-medium">
                      {shortlistRows.length} shortlisted
                    </span>
                    <span className="text-muted-foreground text-sm" aria-hidden="true">
                      ·
                    </span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={exportShortlist}
                      disabled={exportState === "pending"}
                    >
                      <Download className="size-3.5" />
                      Export shortlist ({shortlistRows.length})
                    </Button>
                  </div>
                ) : null}

                  </>
                )}

                {revised ? (
                  <div className="flex items-start gap-4">
                    <ResultsList
                      rows={primaryRows}
                      weakRows={collapsedWeak}
                      concepts={concepts}
                      gridConcepts={gridConcepts}
                      topScore={topScore}
                      showRank={sort !== "name"}
                      conceptSel={conceptSel}
                      onToggleConcept={(term) => setConceptSel(toggled(conceptSel, term))}
                      ticked={shortlist}
                      onTick={(cwid) => setShortlist((prev) => toggled(prev, cwid))}
                      briefed={briefsOn ? briefedCwids : null}
                      marks={feedbackOn ? feedbackOn.marks : null}
                      topLine={feedbackOn != null && sort === "fit"}
                      methods={briefsOn ? rowMethods : null}
                      facts={factParts ? personFacts : null}
                      detailCwid={detailRow?.c.cwid ?? null}
                      onOpen={requestDetail}
                      emerging={
                        emerging && emerging.onAsk.length > 0
                          ? {
                              count: emerging.onAsk.length,
                              body: <EmergingOnAskBody items={emerging.onAsk} />,
                            }
                          : null
                      }
                      noEvidence={
                        excludedCount > 0 ? { count: excludedCount, body: noEvidenceBody } : null
                      }
                      footNote={
                        hiddenByYear > 0 ? (
                          <p className="text-muted-foreground text-[11px]">
                            {hiddenByYear} hidden · no publication since {yearCutoff}. Set
                            Published since to “Any year” to include them.
                          </p>
                        ) : null
                      }
                    />
                    {detailCandidate ? (
                      <DetailPanel
                        candidate={detailCandidate}
                        position={detailPosition(
                          detailRow ? listRows.indexOf(detailRow) + 1 : null,
                          listRows.length,
                          detailRow?.rank ?? null,
                          rankedRows.length,
                          rankNoun,
                        )}
                        onStep={(by) => {
                          const i = detailRow ? listRows.indexOf(detailRow) : -1;
                          const next = i < 0 ? undefined : listRows[i + by];
                          if (next) requestDetail(next.c.cwid);
                        }}
                        canStep={{
                          prev: detailRow != null && listRows.indexOf(detailRow) > 0,
                          next:
                            detailRow != null &&
                            listRows.indexOf(detailRow) < listRows.length - 1,
                        }}
                        concepts={concepts}
                        topScore={topScore}
                        runId={runId}
                        {...(briefsOn ? { brief: briefPropsFor(detailCandidate.cwid) } : {})}
                        emergingItems={emerging?.byCwid[detailCandidate.cwid]}
                        {...(factParts
                          ? {
                              facts:
                                (detailFacts?.key === detailFactsKey
                                  ? detailFacts.facts
                                  : personFacts?.get(detailCandidate.cwid)) ?? null,
                            }
                          : {})}
                        {...(feedbackOn && detailRow
                          ? { feedback: { state: feedbackOn, onNext: openNextUnmarked } }
                          : {})}
                        onClose={() => requestDetail(null)}
                        onDirtyChange={onDetailDirty}
                      />
                    ) : null}
                    {discardPrompt ? (
                      <Dialog
                        open
                        onOpenChange={(open) => {
                          if (!open) keepEditing();
                        }}
                      >
                        <DialogContent data-slot="matcha-discard-prompt">
                          <DialogHeader>
                            <DialogTitle className="leading-snug">Discard unsaved edits?</DialogTitle>
                            <DialogDescription>
                              Your edits for {detailCandidate?.name ?? "this person"} have not
                              been saved.
                            </DialogDescription>
                          </DialogHeader>
                          <DialogFooter>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={keepEditing}
                            >
                              Keep editing
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => {
                                onDetailDirty(false);
                                setDiscardPrompt(null);
                                if ("next" in discardPrompt) setDetailCwid(discardPrompt.next);
                                else discardPrompt.action();
                              }}
                            >
                              Discard edits
                            </Button>
                          </DialogFooter>
                        </DialogContent>
                      </Dialog>
                    ) : null}
                  </div>
                ) : (
                  <>
                {visible.length === 0 && ineligibleRows.length === 0 ? (
                  /* Genuinely empty — the facets matched nobody and the gate hid nobody. The
                     gate-hid-everyone case is NOT this branch: it renders below, where the
                     eligibility fold can come with it. */
                  <p className="text-muted-foreground py-4 text-sm">
                    No researchers match the selected filters.
                  </p>
                ) : (
                  <>
                    {(() => {
                      /* Zero-results fix (2026-08-21): when the hard career-stage gate hides
                         EVERY match (a postdoc-only K99 against a faculty-dominant pool), the
                         old empty-state branch swallowed the eligibility fold with the rows —
                         "No researchers match the selected filters" over nothing, with every
                         match one unreachable click away. Say what happened, in the rail's own
                         vocabulary (the "Career stage" axis under "Eligibility"), and keep the
                         fold on screen. NO predicate moved: the gate still hides exactly the
                         same rows, and the fold's own show/hide behavior is unchanged. */
                      const gateHidAll = visible.length === 0;
                      const explain = gateHidAll ? (
                        <div
                          data-slot="matcha-gate-empty"
                          className="text-muted-foreground py-4 text-sm"
                        >
                          <p>
                            All {ineligibleRows.length} matched researcher
                            {ineligibleRows.length === 1 ? " is" : "s are"} hidden by the Career
                            stage filter.
                          </p>
                          <p className="mt-1">
                            Uncheck Career stage under Eligibility in the rail to reveal them,
                            badged as ineligible.
                          </p>
                        </div>
                      ) : null;
                      const primaryList = gateHidAll ? null : (
                        <ul>
                          {primaryRows.map(({ c, rank }) => (
                            <li key={c.cwid}>{renderResult({ c, rank })}</li>
                          ))}
                        </ul>
                      );
                      // Grant path × compact — the artboard's TABLE: one card (its own x-scroll,
                      // so a narrow console never squeezes the grid), header row on greige, the
                      // rows + both floor bars inside so their columns and rules line up. The
                      // header's leading spacer mirrors the row's checkbox cell (w-[44px]).
                      if (!grantTable) {
                        return (
                          <>
                            {explain}
                            {primaryList}
                            {weakFloorSection}
                            {eligFloorSection}
                            {emerging && emerging.onAsk.length > 0 ? (
                              <EmergingOnAsk items={emerging.onAsk} />
                            ) : null}
                          </>
                        );
                      }
                      return (
                        <>
                          {explain}
                          <div className="border-apollo-border bg-apollo-surface overflow-x-auto rounded-[var(--apollo-radius-card)] border shadow-[var(--apollo-shadow-card)]">
                            <div className="min-w-[660px]">
                              {/* The header row stays even when the gate hid every row — it is
                                  what labels the columns the fold reveals. */}
                              <div className="bg-apollo-surface-2 flex items-center text-[10.5px] font-semibold tracking-[0.06em] text-[#6f6a5e] uppercase">
                                <span className="w-[44px] shrink-0" aria-hidden />
                                <div
                                  className="grid flex-1 items-center gap-3 py-[11px] pr-[18px]"
                                  style={{ gridTemplateColumns: GRANT_TABLE_COLUMNS }}
                                >
                                  <span className="text-right">#</span>
                                  <span>Researcher</span>
                                  <span>Match</span>
                                  <span>Evidence · concepts hit</span>
                                  <span>Latest work</span>
                                  <span aria-hidden />
                                </div>
                              </div>
                              {primaryList}
                              {weakFloorSection}
                              {eligFloorSection}
                            </div>
                          </div>
                        </>
                      );
                    })()}

                    {/* Excluded entirely (not collapsed): scholars the spine ranked but shipped no
                        research-match evidence for. A count, not names — a results view names people
                        it is FOR, not the ones it rejected. */}
                    {excludedCount > 0 ? (
                      <details data-slot="matcha-no-evidence" className="text-muted-foreground mt-4 text-[11px]">
                        <summary className="cursor-pointer font-medium text-[var(--color-accent-slate)] underline-offset-4 hover:underline">
                          {excludedCount} with no evidence hidden
                        </summary>
                        {noEvidenceBody}
                      </details>
                    ) : null}

                    {/* D4 — removed by the officer's own year cutoff. This count is the ONLY thing
                        standing between the filter and a silent wrong answer: an absent scholar is
                        unnoticeable (you cannot spot the expert who is not on the page), and the
                        year it filters on is `mostRecentPubDate`, which counts CURATED pubs only —
                        so an uncurated backlog reads as dormancy and removes a live expert. Naming
                        the escape ("Any") in the copy matters for the same reason: the officer has
                        to be told the door exists to think of opening it. Same count-not-names rule
                        as above. */}
                    {hiddenByYear > 0 ? (
                      <p className="text-muted-foreground mt-4 text-[11px]">
                        {hiddenByYear} hidden · no publication since {yearCutoff} — set recency to
                        “Any” to include them
                      </p>
                    ) : null}
                  </>
                )}
                  </>
                )}
              </main>
            </div>
          )}
        </>
        )
      ) : null}
      {historyDrawer}
    </div>
    </RevisedListContext.Provider>
    </PurposeContext.Provider>
  );
}

/**
 * Grant Matcha (increment 3) — the query→grants results view. A lean ranked list of the
 * opportunities the spine matched, reusing the forward matcher's at-a-glance fact line
 * (sponsor · mechanism · deadline · ceiling) and THIS panel's own fit-tier vocabulary so grant
 * tiers read identically to person tiers. No rail / facets / centrality sliders yet — letting the
 * officer relax an eligibility or centrality predicate is a later increment.
 */
function GrantResults({ candidates, topScore }: { candidates: GrantCandidate[]; topScore: number }) {
  if (candidates.length === 0) {
    return (
      <p className="text-muted-foreground py-4 text-sm">
        No opportunities matched this description.
      </p>
    );
  }
  return (
    <section aria-label="Ranked opportunities">
      <p className="text-muted-foreground py-3 text-sm">
        {candidates.length} matching opportunit{candidates.length === 1 ? "y" : "ies"}
      </p>
      <ul className="space-y-3">
        {candidates.map((c) => (
          <li key={c.opportunityId}>
            <GrantResultCard candidate={c} topScore={topScore} />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** One opportunity card: title + fit tier, the at-a-glance fact line, and the concepts it ranked
 *  under as explanation chips (the same "Ranks here" pill idiom as the people rows). */
function GrantResultCard({
  candidate,
  topScore,
}: {
  candidate: GrantCandidate;
  topScore: number;
}) {
  const tier = fitTier(candidate.fusedScore, topScore);
  const urgency = dueUrgency(candidate.dueDate, Date.now());
  const facts = [candidate.sponsor, candidate.mechanism].filter((x): x is string => Boolean(x));
  // Distinct concept terms this opportunity ranked under — the "why it matched" chips.
  const terms = Array.from(new Set(candidate.contributions.map((c) => c.term)));
  return (
    <div
      data-slot="grant-result-card"
      className="border-apollo-border bg-apollo-surface rounded-lg border p-4"
    >
      <div className="flex items-start justify-between gap-3">
        <h3 className="text-foreground font-medium">
          {candidate.title ?? "Untitled opportunity"}
        </h3>
        <span
          className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-semibold ${TIER_CLASS[tier]}`}
        >
          {TIER_LABEL[tier]}
        </span>
      </div>
      <div className="text-muted-foreground mt-0.5 text-sm">
        {facts.length > 0 ? `${facts.join(" · ")} · ` : ""}
        <span
          className={
            urgency === "soon" ? "font-medium text-apollo-amber" : undefined
          }
        >
          {deadlineLabel(candidate.dueDate, candidate.status)}
        </span>
        {candidate.awardCeiling ? ` · up to ${formatUsd(candidate.awardCeiling)}` : null}
      </div>
      {terms.length > 0 ? (
        <p className="text-muted-foreground mt-2 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs">
          <span className="text-foreground rounded bg-[var(--color-accent-slate)]/30 px-1.5 py-0.5 text-[10px] font-semibold tracking-[0.02em]">
            Matches
          </span>
          {terms.join(" · ")}
        </p>
      ) : null}
    </div>
  );
}

/** The ⓘ beside a concept: where it came from in the request, and any merged forms. */
export function ConceptInfo({ c }: { c: MatchaConcept }) {
  return (
    <>
                {/* Warm-palette redesign — provenance `ⓘ` on EVERY concept/method, replacing the old
                    inline gloss paragraph AND the inline member chips. Reuses the SAME `HoverTooltip`
                    primitive `·rare` uses (no Radix-in-server-component hazard). Leads with "From the
                    ask": the gloss quote when present, else a plain provenance line so the tooltip is
                    never empty; and when a concept merged multiple forms, they follow as kind-coloured
                    chips under "One slider · merged forms" — so it is clear e.g. IPF rides the fibrosis
                    slider. The marker's mere presence signals "pulled from the ask"; its chips-vs-none
                    signals multi-form vs single term. */}
                <HoverTooltip
                  wide
                  triggerClassName="ml-1.5 align-middle"
                  text={c.gloss ? `From the ask: “${c.gloss}”` : "Detected in the paste."}
                  body={
                    <span className="block space-y-1.5 text-left">
                      <span className="block text-[10px] font-medium tracking-[0.05em] text-white/60 uppercase">
                        From the ask
                      </span>
                      {c.gloss ? (
                        <span className="block italic">&ldquo;{c.gloss}&rdquo;</span>
                      ) : (
                        <span className="block text-white/80">Detected in the paste.</span>
                      )}
                      {c.members.length > 1 ? (
                        <>
                          <span className="block text-[10px] font-medium tracking-[0.05em] text-white/60 uppercase">
                            One slider · merged forms
                          </span>
                          <span className="flex flex-wrap gap-1">
                            {c.members.map((m) => (
                              <span
                                key={m}
                                className={`rounded-full border px-1.5 py-0.5 text-[11px] ${
                                  c.kind === "method"
                                    ? "border-[var(--color-facet-method-border)] bg-[var(--color-facet-method-fill)] text-[var(--color-facet-method-text)]"
                                    : "border-[var(--color-facet-topic-border)] bg-[var(--color-facet-topic-fill)] text-[var(--color-facet-topic-text)]"
                                }`}
                              >
                                {m}
                              </span>
                            ))}
                          </span>
                        </>
                      ) : null}
                    </span>
                  }
                >
                  {/* tabIndex so the ⓘ is keyboard-reachable: it now carries the gloss + merged-form
                      provenance that used to render as always-visible DOM, so focus-to-open + Radix's
                      aria-describedby keep it accessible to keyboard/SR users. */}
                  <span
                    tabIndex={0}
                    aria-label={`Where “${c.term}” came from`}
                    className="text-muted-foreground inline-flex size-[15px] cursor-help items-center justify-center rounded-full border border-apollo-border-strong text-[10px] font-medium"
                  >
                    i
                  </span>
                </HoverTooltip>
    </>
  );
}

/**
 * The editable rail: one range slider per merged concept.
 *
 * The floor is 0, not 0.05. Under #1673 a 0 round-tripped through the server's
 * `sanitizeConcepts`, which rewrote any non-positive centrality to 0.3 — so a 0 stop
 * silently snapped back and "mute this concept" was impossible to express. Now that the
 * re-rank is client-side there is no sanitize hop, and 0 means exactly what it looks like:
 * the concept's fusion weight goes to zero and it stops contributing, without being
 * dropped from the rail (slide it back up and its candidates return).
 *
 * Rows are NOT removable and keep their server order (most-central first) — the console
 * reweights, it never drops a concept. Native `<input type=range>` keeps it accessible
 * and on-idiom (no custom slider).
 */
function ConceptRail({
  title,
  concepts,
  rare,
  onCentralityChange,
}: {
  title: string;
  concepts: MatchaConcept[];
  /** Terms to badge, computed once across the whole ask by `rareTerms`. */
  rare: ReadonlySet<string>;
  onCentralityChange: (term: string, centrality: number) => void;
}) {
  return (
    <div data-slot="matcha-concepts" className="p-3">
      <h2 className="text-base font-semibold">{title}</h2>
      {/* The mockup's caption here read "Rarity (fixed) rewards experts in areas few at WCM
          cover." That is now FALSE and must not ship: rarity is a bounded ±15% tiebreaker, and
          centrality is what drives the ranking (see the IDF-inversion finding). Describing the
          slider is also more useful than describing a multiplicand nobody can edit. */}
      <p className="text-muted-foreground mt-0.5 text-xs leading-relaxed">
        How central each concept is to the ask. Drag to reweight — the ranking updates live, with no new search.
      </p>
      <ul className="mt-3 space-y-3">
        {concepts.map((c) => (
          <li key={c.term} className="flex flex-col gap-1">
            <div className="flex items-baseline justify-between gap-2">
              <span className="min-w-0 ">
                <span className="text-sm font-medium">{c.term}</span>
                <span className="contents">
                {/* Reads `corpusCoverage`, never `weightFactor` — the badge is a claim about
                    the LITERATURE, not about the ranking. The tooltip states the measured
                    fact and stops there; it deliberately does NOT say "so it counts for
                    more", which is what made the old badge misleading. */}
                {rare.has(c.term) && c.corpusCoverage != null ? (
                  <HoverTooltip
                    wide
                    triggerClassName="ml-1.5"
                    text={`Scarce at Weill Cornell relative to the other concepts in this request — ${oneInN(
                      c.corpusCoverage,
                    )}.`}
                  >
                    <span className="rounded-full bg-[var(--color-facet-method-fill)] px-1.5 py-0.5 text-xs text-[var(--color-facet-method-count)] whitespace-nowrap">
                      ·rare
                    </span>
                  </HoverTooltip>
                ) : null}
                {/* #1972 side-finding — the ranker already weights on MeSH resolution confidence
                    internally (a 10x difference between `exact` and `partial` in the fusion), but
                    until now nothing on the wire said so. Surface only the uncertain case: `exact`/
                    `entry-term` are the default, unremarkable path and would just be noise on every
                    row. Absent `meshConfidence` (never resolved to a descriptor at all) is not this
                    case either — that concept still searches on bare text, just without the MeSH
                    boost, and is not what this badge is warning about. */}
                {c.meshConfidence === "partial" ? (
                  <HoverTooltip
                    wide
                    triggerClassName="ml-1.5"
                    text="This concept only matched a MeSH term via a partial (word-window) resolution, not a verbatim one — the topical boost behind it is weaker and less certain."
                  >
                    <span className="border-apollo-amber-tint-border bg-apollo-amber-tint text-apollo-amber rounded-full border px-1.5 py-0.5 text-xs whitespace-nowrap">
                      ·weak match
                    </span>
                  </HoverTooltip>
                ) : null}
                </span>
                <ConceptInfo c={c} />
              </span>
              <span className="text-muted-foreground shrink-0 font-mono text-xs tabular-nums">
                {c.centrality.toFixed(2)}
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={c.centrality}
              onChange={(e) => onCentralityChange(c.term, Number(e.target.value))}
              aria-label={`${c.term} centrality`}
              className="w-full accent-[var(--color-accent-slate)]"
            />
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A filter group of the rail, for `passesFacets`' skip. */
type MatchaFacetGroup = "dept" | "concept" | "ctl" | "fact" | "stage" | "research" | "role";

/**
 * One checkbox facet group — the mockup's `.facet` shape.
 *
 * Local to this file rather than reusing `RosterFacet` (center-roster / data-quality) on purpose:
 * that component hardcodes the PUBLIC Cornell-red accent, and re-theming it to slate would bleed
 * into the two surfaces that already depend on it. `find-researchers` sets the same precedent of
 * keeping its facet UI local.
 *
 * Counts are over the currently-ranked rows, so a count is exactly how many rows selecting it
 * will leave you with — not a number from a pool you cannot see. They move as sliders move,
 * which is correct: the ranking moved.
 */
export function FacetGroup({
  label,
  options,
  selected,
  onToggle,
  title,
  adds = false,
}: {
  /** Unticked rows show "+N": the people ticking would add, not people now shown. */
  adds?: boolean;
  /** Absent for a single option that names itself. */
  label?: string;
  options: readonly (readonly [string, number])[];
  selected: ReadonlySet<string>;
  onToggle: (value: string) => void;
  /** What the GROUP measures. Hung on the group's heading, which is the thing it describes. */
  title?: string;
}) {
  return (
    <div className="mt-3">
      {/* The hover moved from every option row to the heading, and the anchor is the correction:
          the text describes the GROUP ("Years since terminal degree, bucketed"), so hanging it on
          each option asserted it of that option, and a group of five stamped the identical
          tooltip five times. It cannot go back on the `<label>` regardless — the tooltip wrapper
          becomes the flex item, and the row's `flex-1 truncate` value and `shrink-0` count would
          collapse to their natural widths, unaligning every count in the rail. */}
      {title ? (
        <HoverTooltip wide text={title}>
          <h3 className="text-muted-foreground decoration-muted-foreground/40 text-[11px] font-semibold tracking-[0.08em] uppercase underline decoration-dotted underline-offset-4">
            {label}
          </h3>
        </HoverTooltip>
      ) : label ? (
        <h3 className="text-muted-foreground text-[11px] font-semibold tracking-[0.08em] uppercase">
          {label}
        </h3>
      ) : null}
      <ul className="mt-1.5 space-y-1">
        {options.map(([value, n]) => (
          <li key={value}>
            <label className="flex cursor-pointer items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={selected.has(value)}
                onChange={() => onToggle(value)}
                className="size-3.5 shrink-0 accent-[var(--color-accent-slate)]"
              />
              <span className="min-w-0 flex-1 truncate">{value}</span>
              <span className="text-muted-foreground shrink-0 text-xs tabular-nums">
                {adds && !selected.has(value) ? `+${n}` : n}
              </span>
            </label>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The Research group's hover. Matcha-only behaviour lives here; the shared definitions live on
 *  /about (`methodologyHref("researchType")`), linked under the group. */
const RESEARCH_FACET_TITLE = `Laboratory researcher and Clinical researcher come from a person's own papers: ${RESEARCH_TYPE_MIN_PUBS}+ first/last-author papers of that kind in the last ${RESEARCH_TYPE_YEARS} years. A person can show both, so counts can add up to more than the total. Physician-scientist means a medical degree on file. "${KIND_FUNDED}" is a PI on a research award whose papers show neither kind. "${KIND_NONE}" is everyone else. Laboratory researcher is selected by default. Each person's own label is on their card.`;

/**
 * The nested Research group. Same row shape as `FacetGroup`, children indented under their
 * parent. A child's accessible name carries its parent ("Laboratory researcher: Physician-scientist")
 * because "Physician-scientist" appears under both parents.
 */
export function ResearchFacetGroup({
  counts,
  selected,
  onToggle,
}: {
  counts: ReadonlyMap<string, number>;
  selected: ReadonlySet<string>;
  onToggle: (key: string) => void;
}) {
  const revised = useContext(RevisedListContext);
  const row = (key: string, label: string, ariaLabel?: string) => (
    <label className="flex cursor-pointer items-center gap-2 text-sm">
      <input
        type="checkbox"
        checked={isResearchTypeChecked([...selected], key)}
        onChange={() => onToggle(key)}
        aria-label={ariaLabel}
        className="size-3.5 shrink-0 accent-[var(--color-accent-slate)]"
      />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <span className="text-muted-foreground shrink-0 text-xs tabular-nums">
        {counts.get(key) ?? 0}
      </span>
    </label>
  );
  return (
    <div className="mt-3" data-slot="matcha-research-facet">
      {revised ? (
        <div className="flex items-center gap-1.5">
          <h3 className="text-muted-foreground text-[11px] font-semibold tracking-[0.08em] uppercase">
            Researcher type
          </h3>
          <ClickTip
            label="How researcher types are defined"
            className={TIP_DOT}
            text={RESEARCH_FACET_TITLE}
          >
            i
          </ClickTip>
        </div>
      ) : (
      <HoverTooltip wide text={RESEARCH_FACET_TITLE}>
        <h3 className="text-muted-foreground decoration-muted-foreground/40 text-[11px] font-semibold tracking-[0.08em] uppercase underline decoration-dotted underline-offset-4">
          Researcher type
        </h3>
      </HoverTooltip>
      )}
      <ul className="mt-1.5 space-y-1">
        {RESEARCH_PARENTS.map((p) => (
          <li key={p.key}>
            {row(p.key, p.label)}
            {p.children.length > 0 ? (
              <ul className="mt-1 space-y-1 pl-5">
                {p.children.map((c) => (
                  <li key={c.key}>{row(c.key, c.label, `${p.label}: ${c.label}`)}</li>
                ))}
              </ul>
            ) : null}
          </li>
        ))}
      </ul>
      {revised ? null : (
      <a
        href={methodologyHref("researchType")}
        target="_blank"
        rel="noopener noreferrer"
        className="text-muted-foreground mt-1.5 inline-block text-xs underline underline-offset-4 hover:text-foreground"
      >
        How research and researcher types are defined
      </a>
      )}
    </div>
  );
}

/**
 * Matcha contact — the "Email selected (BCC)" dialog: editable Subject and Body prefilled from the
 * standard template (`lib/edit/matcha-email.ts`), then "Open in mail app" (a `mailto:` with the
 * officer as To, so clients accept it, and the researchers in Bcc) or "Copy addresses" (for long
 * lists). Addresses live only in this dialog's state; nothing is sent from Scholars.
 */
function EmailSelectedDialog({
  state,
  onChange,
  onClose,
}: {
  state: EmailDialogState;
  onChange: (next: EmailDialogState) => void;
  onClose: () => void;
}) {
  const emails = state.kind === "ready" ? state.contacts.map((c) => c.email) : [];
  const mailto =
    state.kind === "ready" && emails.length > 0
      ? buildMailto({
          to: state.officer.email,
          bcc: emails,
          subject: state.subject,
          body: state.body,
        })
      : "";
  const tooLong = mailto.length > MAILTO_SOFT_LIMIT;

  async function copyAddresses() {
    if (state.kind !== "ready") return;
    try {
      await navigator.clipboard.writeText(addressList(emails));
      onChange({ ...state, copied: "ok" });
    } catch {
      onChange({ ...state, copied: "manual" });
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent data-slot="matcha-email-dialog" className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Email selected researchers</DialogTitle>
          <DialogDescription>
            {state.kind === "ready"
              ? `${state.contacts.length} ${state.contacts.length === 1 ? "address" : "addresses"} in Bcc. Edit the message, then open it in your mail app.`
              : "Addresses are looked up when you ask and are not saved."}
          </DialogDescription>
        </DialogHeader>
        {state.kind === "loading" ? (
          <p className="text-sm" role="status">
            Looking up addresses…
          </p>
        ) : state.kind === "error" ? (
          <p className="text-destructive text-sm" role="alert">
            {state.message}
          </p>
        ) : (
          <div className="flex flex-col gap-3">
            {state.missing.length > 0 ? (
              <p className="text-muted-foreground text-sm" data-slot="matcha-email-missing">
                {state.missing.length} without an email on record:{" "}
                {state.missing.map((m) => m.name).join(", ")}
              </p>
            ) : null}
            <label className="flex flex-col gap-1 text-sm font-medium">
              Subject
              <Input
                value={state.subject}
                onChange={(e) => onChange({ ...state, subject: e.target.value })}
              />
            </label>
            <label className="flex flex-col gap-1 text-sm font-medium">
              Body
              <Textarea
                rows={10}
                value={state.body}
                onChange={(e) => onChange({ ...state, body: e.target.value })}
              />
            </label>
            {tooLong ? (
              <p className="text-sm" data-slot="matcha-email-too-long">
                This message is long for some mail apps to open with every address. If it does
                not open, copy the addresses and paste them into Bcc.
              </p>
            ) : null}
            {state.copied === "ok" ? (
              <p className="text-sm" role="status">
                Copied {emails.length} {emails.length === 1 ? "address" : "addresses"}. Paste them
                into Bcc.
              </p>
            ) : state.copied === "manual" ? (
              <textarea
                readOnly
                rows={3}
                value={addressList(emails)}
                aria-label="Email addresses"
                className="border-border w-full rounded border p-2 text-xs"
                onFocus={(e) => e.currentTarget.select()}
                autoFocus
              />
            ) : null}
          </div>
        )}
        <DialogFooter>
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>
            Cancel
          </Button>
          {state.kind === "ready" && emails.length > 0 ? (
            <>
              <Button type="button" variant="outline" size="sm" onClick={() => void copyAddresses()}>
                Copy addresses
              </Button>
              <Button asChild variant="apollo" size="sm">
                <a href={mailto} data-slot="matcha-email-open">
                  Open in mail app
                </a>
              </Button>
            </>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The run buttons' busy label: a spinner where the officer just clicked. */
function RankingLabel() {
  return (
    <>
      <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden />
      Ranking…
    </>
  );
}

/** What `/api/edit/matcha/contacts` returns. Held only in the open dialog's state. */
type ContactsResult = {
  contacts: { cwid: string; name: string; email: string }[];
  missing: { cwid: string; name: string }[];
  officer: { name: string; email: string | null; dept?: string | null };
};

/** POST to the gated pitch route; throws on any failure. */
async function postPitch(payload: { submissionId: string | null; cwid?: string }): Promise<{
  pitch?: string;
  subject?: string;
  bullets?: string[];
  idea?: string;
}> {
  const r = await fetch("/api/edit/matcha/pitch", {
    method: "POST",
    headers: { "content-type": "application/json" },
    credentials: "same-origin",
    cache: "no-store",
    body: JSON.stringify(payload),
  });
  const body = (await r.json().catch(() => null)) as
    | ({ ok?: boolean } & Record<string, unknown>)
    | null;
  if (!r.ok || !body?.ok) throw new Error("pitch_unavailable");
  return body as never;
}

type EmailDialogState =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | (ContactsResult & {
      kind: "ready";
      subject: string;
      body: string;
      /** After "Copy addresses": "ok", or "manual" when the clipboard refused (shown to select). */
      copied: "ok" | "manual" | null;
    });

const CONTACT_ERRORS: Record<string, string> = {
  over_contact_cap: "Email addresses are available for 50 or fewer people at a time.",
  not_developer_contact: "Only Matcha drafters can email researchers.",
  impersonation_readonly: "Emailing is not available while viewing as someone else.",
};

/** The policy cap the contacts route enforces (`SCHOLAR_EXPORT_CAP`); this copy disables the
 *  button rather than letting the server refuse. */
const CONTACT_MAX = 50;

/** Draft requests in flight at once (one POST per PI, rows fill in as each lands). */
const BRIEF_CONCURRENCY = 4;
const BRIEF_TOP_N = 10;
/** The server's per-request cap, which the shortlisted draft also honours. */
const BRIEF_SHORTLIST_MAX = 20;
/** Matcha Phase 4 — the printable report's selection cap. The page enforces it too
 *  (`MATCHA_REPORT_CAP`, the scholar-export policy cap); this copy keeps the URL honest. */
const REPORT_MAX = 50;

/** The report page for `cwids` on this search. Opened in a new tab; printed by the browser. */
function reportHref(submissionId: string, cwids: readonly string[]): string {
  return (
    `/edit/matcha/report?submissionId=${encodeURIComponent(submissionId)}` +
    `&cwids=${cwids.map(encodeURIComponent).join(",")}`
  );
}

/** "2 of 3 selected researchers have no brief yet." / "…have briefs drafted before partnership
 *  angles." / "…have no brief or one drafted before partnership angles." */
function reportPromptTitle(p: ReportPrompt): string {
  const n = p.missing.length;
  const verb = n === 1 ? "has" : "have";
  const what =
    p.outdated === 0
      ? "no brief yet"
      : p.outdated === n
        ? `${n === 1 ? "a brief" : "briefs"} drafted before partnership angles`
        : "no brief or one drafted before partnership angles";
  return `${n} of ${p.cwids.length} ${p.noun} researcher${p.cwids.length === 1 ? "" : "s"} ${verb} ${what}.`;
}

/** The missing-brief prompt's state: who the report covers, who lacks a brief, and how far the
 *  "Draft N briefs, then open report" run has got. */
type ReportPrompt = {
  cwids: string[];
  /** No brief, or a brief drafted before partnership angles (empty `briefAngle`). */
  missing: string[];
  /** How many of `missing` HAVE a brief, one that predates partnership angles. */
  outdated: number;
  /** "shortlisted" when the ticked rows are the selection, else "selected". */
  noun: string;
  phase: "ask" | "drafting" | "done";
  /** The tab could not be opened after drafting (popup blocker): offer a link instead. */
  blocked: boolean;
};
