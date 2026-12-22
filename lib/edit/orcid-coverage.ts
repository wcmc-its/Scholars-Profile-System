/**
 * `/edit/orcid-coverage` — ORCID iD and eRA-profile coverage by person type
 * and by department, over active scholars. This module's tables are aggregates;
 * the per-person CSV lives in `lib/edit/orcid-coverage-people.ts` (see below).
 *
 * Definitions, because the copy on the page repeats them:
 *  - "Asserted ORCID" = `scholar.orcid` is set (confirmed in Scholars, or an
 *    unconfirmed value WCM Identity's import wrote before Scholars became the
 *    authority). An iD a Publication Manager administrator typed in
 *    (`orcid_candidate.source = rpm_admin`) is a candidate, not asserted.
 *    "Confirmed" is the subset confirmed in Scholars: `scholar.orcid_confirmed_at`
 *    set; the rest of asserted is the legacy Identity import.
 *  - Dismissed (cwid, iD) pairs (`orcid_dismissal`: Remove in `/edit`) count
 *    nowhere — not as a candidate row (the mirrors re-create them nightly) and
 *    not as `scholar.orcid` (a contradiction `etl:orcid-push` also refuses).
 *  - "Inferred" = a candidate ORCID in `orcid_candidate` from either mirror:
 *    the ReCiter Publication Manager saw it on the person's PubMed author
 *    record across articles they accepted (`source = rpm_inferred`, nightly),
 *    or the public ORCID registry sweep matched a WCM-affiliated record to the
 *    person (`etl/orcid-registry`, weekly): by a public WCM email on the record
 *    (`orcid_email`), by name plus ≥3 works shared with the person's own
 *    publications and no other scholar sharing ≥3 (`orcid_works`,
 *    `articles_accepted` = the shared count), or by name alone with 0–2 shared
 *    works or an ambiguous overlap (`orcid_name`); or, for people the
 *    WCM-affiliated pool missed, by the iD publishers deposited in Crossref on
 *    ≥3 of the person's papers (`orcid_crossref`, `articles_accepted` = papers),
 *    or by a registry record found by searching for the person's own DOIs, whose
 *    name agrees and which lists ≥3 of their papers (`orcid_doi_search`,
 *    `articles_accepted` = papers).
 *    `articles_rejected` is 0 on
 *    every registry row. STRONG = exactly one distinct strong-eligible ORCID
 *    across the person's rows, where strong-eligible is: any `orcid_email` row;
 *    any `infoed_biosketch` row (the iD on the person's NIH biosketch in InfoEd);
 *    an `infoed_biosketch_name` row (the same, but the biosketch was matched to the
 *    person by name) only when another non-name-only source names the same iD;
 *    an `orcid_works`, `orcid_crossref` or `orcid_doi_search` row with ≥ STRONG_MIN_ACCEPTED papers; the SOLE
 *    `rpm_inferred` row when it has ≥ STRONG_MIN_ACCEPTED accepted articles and
 *    no rejected one; any `rpm_admin` or `identity` row (an iD already on file in
 *    Publication Manager or WCM Identity, so the scholar is asked to confirm it);
 *    or an ORCID that an `rpm_*` row with NO rejected article
 *    and an `orcid_*` row agree on (two independent sources, so the accepted
 *    counts no longer matter — but an RPM row with rejections saw the iD on
 *    articles the person REJECTED, a homonym's iD, and a registry name hit on
 *    that same iD is the same homonym, not a second witness). An
 *    `authorship_byline` row (the iD is printed on publications still waiting for
 *    review, etl/orcid-candidates) is never strong-eligible and backs up no other
 *    row; its `articles_accepted` is always 0. WEAK =
 *    no single strong candidate: a name-only registry match, thin support, a
 *    contradiction, or two or more strong candidate ORCIDs (a second candidate
 *    that is NOT strong-eligible — a homonym's name-only iD beside a
 *    well-supported RPM one — does not demote). Tiers are exclusive:
 *    asserted > strong > weak > none. Inferred ORCIDs never reach the public
 *    profile; the outreach ask is "is this yours? confirm it".
 *    `orcid_candidate`'s key is (cwid, orcid, source): the RPM and registry
 *    mirrors write disjoint rows, so one iD seen by both is two rows for the
 *    cwid — that is what the agreement rule reads.
 *  - "eRA account" = a preferred `person_nih_profile` row: the RePORTER
 *    `profile_id`. Inferred, and the inference is one-directional — nobody is
 *    listed as a PI in RePORTER without an eRA Commons account, but RePORTER
 *    lists PIs only, so a Co-I / key person on someone else's award has an
 *    account we can never see. That is why the gap column is "NIH PI, no eRA
 *    account" (a resolver miss, #2651 — actionable) rather than every
 *    NIH-funded person. The eRA Commons *username* has no source anywhere
 *    (Identity, InfoEd, RePORTER all probed 2026-09-18) and is not a column.
 *  - "NIH-funded" = any `grant` row for the cwid with `nih_ic` set (`nihIc` is
 *    populated only for NIH awards). The funding FILTER (`nih=`) is wider and is
 *    `fundingScholarWhere` (`lib/edit/funding-filter.ts`), shared with Profiles
 *    and the ORCID queue.
 *
 * Who is counted: the shared person filter (`lib/edit/person-filter.ts`) —
 * repeated `type` (raw roleCategory) and repeated `unit` (`dept:` / `div:` /
 * `center:` / `inst:` + CODE), the Profiles roster's vocabulary. `unit`
 * narrows BOTH tables and is resolved by the roster's own where-builder
 * (`resolveCandidateWhere`, one extra cwid read, only when set), so a unit
 * means the same people here and on `/edit/profiles`: `inst:Cornell` is the
 * Cornell Ithaca rows, a division includes its hand-added members, a center
 * its current members. `type` narrows the department table only — the
 * person-type table IS the type breakdown. The department table still groups
 * by `scholar.primary_department` (the NAME); only the filter changed.
 *
 * Campus (`?campus=`): absent = WCM, and a WCM parse, fold, page and CSV are
 * exactly what they were before the campus steps. `ithaca` = Cornell Ithaca rows
 * only (`scholar.campus = 'ithaca'`, `status = 'external'`, the six
 * `ITHACA_ROLES`; etl/ithaca-roster writes the Cornell department NAME to
 * `primary_department`, so the department table groups on it unchanged). `all`
 * = both, side by side: every row carries its `campus`, `campuses` holds each
 * campus's counts. Anything else is read as WCM.
 * The NIH filter, the `unit` filter, the eRA and the NIH counts are WCM
 * concepts (no Cornell award, eRA or org-unit data is loaded): they never
 * narrow or count Cornell Ithaca rows. On `ithaca` the parser drops `nih` /
 * `unit`; on `all`, `nih` narrows the WCM half only. A `unit` selection names
 * its own people, so `all` beside one is dropped (2026-12-15): the same units
 * show the same page to everyone who can see them. `type` is literal on every
 * campus (a WCM-only selection leaves no Ithaca department), which is why the
 * filter bar starts Both with no person type selected (`campusSwitch`).
 *
 * "Open authorship rows waiting" (`waitingRows`): reciterdb's `authorship_review`
 * holds candidate authorships from Scopus and OpenAlex awaiting a curator, and a
 * row can carry the ORCID iD the source attaches to that byline author.
 * `etl/orcid-authorship-impact` copies, nightly, how many OPEN rows carry each
 * iD (`orcid_open_authorship`: iD and count, no person). For each counted person
 * the fold takes the person's iDs that are NOT yet confirmed in Scholars: their
 * non-dismissed `orcid_candidate` iDs, plus `scholar.orcid` when it is set but
 * unconfirmed. Each (person, iD) counts once, however many candidate sources
 * name the iD. A person whose iD is already confirmed contributes 0: nothing is
 * waiting on a confirmation. An iD that ANYONE has confirmed in Scholars is
 * waiting on nobody, so it counts for no one: not for a namesake who holds it as
 * a candidate, and not for the same person's row on the other campus (the loader
 * reads every confirmed iD, not only the counted people's). `waitingRows` counts
 * rows, not (person, row) pairs: an iD that is a candidate for two people in one
 * table row, subtotal or total adds its open rows there ONCE. So a total can be
 * less than the sum of the rows above it, and is never more than the open rows
 * that exist. `waitingPeople` = people with at least one such row (both
 * namesakes count). `impact` is the selection's total (every filter, `type`
 * included). When the table is empty or its `refreshed_at` is older
 * than `OPEN_AUTHORSHIP_MAX_AGE_HOURS`, the fold is given no impact data and the
 * tile and the CSV column are both absent (never a zero that looks like data).
 *
 * `selected` (the tiles) and `sources` count the same people as the department
 * tables: campus + `unit` + `type` + `nih`. No `type` in the URL = everyone but
 * affiliated and emeritus faculty (`defaultCoverageTypes`), settled by the loader.
 *
 * Unit mode (`loadOrcidCoverage`'s `scope`, from `loadOrcidCoverageScope`): a
 * department / division / center / institution administrator sees only the
 * people the Profiles roster lists for them. The scope is applied to the rows
 * BEFORE the fold, so every number on the page and in the CSV (tiles, tables,
 * the sources panel) is about those people; `unit` then narrows within them.
 *
 * People CSV (`/edit/orcid-coverage/export/people`, `lib/edit/orcid-coverage-people.ts`):
 * one row per person the department table counts (`OrcidCoverage.people`, taken from
 * the same fold), so its row count equals the table's people total for the same URL.
 * This module still only aggregates; the per-person rows are built there, capped at
 * `DATA_QUALITY_EXPORT_CAP` (the Profiles export's cap), and carry no email.
 *
 * Lens (`orcidUnitLens`): what the second table groups by. The selection decides it,
 * never the viewer's role: departments with no unit on screen, the divisions of one
 * department, one program's class years, one center's programs, Cornell Ithaca's
 * colleges, or one row per unit for several (`lensUnits`). With a lens, every row and
 * total splits its people three ways: an iD on file (`orcid`), `ask` (no iD, nothing in
 * the ORCID queue) and `review` (no iD, a suggestion in the queue); `urgent` overlaps
 * them. A person in two units counts in both rows and once in the total. Without one
 * (the CSVs) the fold is the department table alone.
 *
 * Six flat reads + one pure fold (`buildOrcidCoverage`), so the fold is
 * testable on a fixture with no DB. ~11k scholar rows; no cache.
 */
import {
  COUNTED_STATUS_WHERE,
  asksForIthaca,
  foldRankType,
  resolveCandidateWhere,
} from "@/lib/api/data-quality";
import type { PrismaClient } from "@/lib/generated/prisma/client";
import { toCsv } from "@/lib/csv";
import type { DataQualityScope } from "@/lib/edit/data-quality";
import {
  FUNDING_FILTER_LABELS,
  type FundingFilter,
  fundingScholarWhere,
  parseFunding,
} from "@/lib/edit/funding-filter";
import type { OrcidQueueFilter } from "@/lib/edit/orcid-queue";
import { loadBestOpenSuggestions } from "@/lib/edit/orcid-queue.server";
import {
  MANUAL_DIVISION_SOURCE,
  UNIT_KINDS,
  decodeUnitValues,
  isCurrentCenterMembership,
  parsePersonFilter,
  parseUnitValue,
  personFilterCriteria,
  unitCodes,
  utcToday,
  PERSON_TYPE_ANY,
} from "@/lib/edit/person-filter";
import { ITHACA_ROLES, isEnrolledDoctoralStudent } from "@/lib/eligibility";
import { PI_ROLES } from "@/lib/funding-roles";
import {
  ITHACA_INSTITUTION_CODE,
  NO_COLLEGE,
  NO_COLLEGE_LABEL,
  cornellCollegeName,
  foldCollege,
} from "@/lib/institutions";
import { lastNameKey } from "@/lib/last-name-key";
import { byCareerStage, formatRoleCategory } from "@/lib/role-display";

/** `defaultCoverageTypes` leaves these out. Both spellings of emeritus are stored. */
const LEFT_OUT_BY_DEFAULT: ReadonlySet<string> = new Set([
  "affiliated_faculty",
  "emeritus",
  "faculty_emeritus",
  "ithaca_emeritus",
]);

/** A scholar row's campus. */
export type Campus = "wcm" | "ithaca";
/** The `?campus=` views: one campus, or `all` = both side by side. */
export type CampusView = Campus | "all";

export const CAMPUS_LABELS: Record<Campus, string> = {
  wcm: "Weill Cornell Medicine",
  ithaca: "Cornell Ithaca",
};

/** A person type as a plural noun mid-sentence. Labels a sentence cannot simply
 *  pluralise are listed; anything else is lowercased as is. */
const TYPE_PLURALS: Record<string, string> = {
  "Faculty emeritus": "emeritus faculty",
  "Non-faculty academic": "non-faculty academics",
  "Non-academic": "non-academic staff",
  "Research staff": "research staff",
  "Affiliate alumni": "affiliate alumni",
  "Cornell Ithaca faculty": "faculty",
  "Cornell Ithaca RTE faculty": "RTE faculty",
  "Cornell Ithaca emeritus": "emeriti",
  "Cornell Ithaca postdoc": "postdocs",
  "Cornell Ithaca research staff": "research staff",
  "Cornell Ithaca grad student": "graduate students",
};
const FUNDING_PHRASES: Record<FundingFilter, string | null> = {
  all: null,
  federal: "with a current federal award",
  current: "with a current NIH award",
  ever: "with any NIH award, past or current",
  any: "with any current award",
  unfunded: "with no current award",
  none: "with no NIH award on file",
};
const listed = (xs: string[]) =>
  xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`;

/**
 * Who the page counts, in one sentence (Paul, 12-18): the person types, where, the
 * funding choice, and that people who left are not in it. `types` are the settled
 * ones (empty = every type); `where` is the units on screen, or null for a whole
 * campus view. Pure.
 */
export function whoThisCounts({
  types,
  campus,
  where,
  nih,
  left = false,
}: {
  types: string[];
  campus?: CampusView;
  where: string[] | null;
  nih: FundingFilter;
  /** Status "Left since 2020" is on: they are counted, apart. */
  left?: boolean;
}): string {
  const labels = types
    // Never counted (plan decision 7), so never named.
    .filter((t) => t !== "any" && t !== "ithaca_student_grad")
    .map((t) => ({ t, label: formatRoleCategory(t) ?? t }))
    // WCM types by career stage, then Cornell Ithaca's in roster order.
    .sort((a, b) => {
      const ia = (ITHACA_ROLES as readonly string[]).indexOf(a.t);
      const ib = (ITHACA_ROLES as readonly string[]).indexOf(b.t);
      return ia === -1 && ib === -1 ? byCareerStage(a, b) : ia - ib;
    })
    .map((o) => o.label);
  const plural = (l: string) => {
    // One campus: its own name says Cornell Ithaca, so its types need not.
    if (l.startsWith("Cornell Ithaca ")) {
      const noun = TYPE_PLURALS[l] ?? l.slice("Cornell Ithaca ".length);
      return campus === "all" ? `Cornell Ithaca ${noun}` : noun;
    }
    return (
      TYPE_PLURALS[l] ??
      (/^[A-Z]{2}/.test(l) ? `${l}s` : `${l.charAt(0).toLowerCase()}${l.slice(1)}s`)
    );
  };
  // "Full-time and part-time faculty": the WCM faculty types share their noun.
  const faculty = labels.filter((l) => / faculty$/.test(l) && !l.startsWith("Cornell Ithaca"));
  const parts = [
    ...(faculty.length > 0
      ? [`${listed(faculty.map((l) => l.toLowerCase().replace(/ faculty$/, "")))} faculty`]
      : []),
    ...labels.filter((l) => !faculty.includes(l)).map(plural),
  ];
  let who = parts.length === 0 ? "Everyone" : listed(parts);
  who = who.charAt(0).toUpperCase() + who.slice(1);
  const at =
    where && where.length > 0
      ? `in ${where.length > 8 ? `${where.length} units` : listed(where)}`
      : campus === "all"
        ? `at ${CAMPUS_LABELS.wcm} and ${CAMPUS_LABELS.ithaca}`
        : `at ${CAMPUS_LABELS[campus ?? "wcm"]}`;
  const funding = campus === "ithaca" ? null : FUNDING_PHRASES[nih];
  const status = left
    ? "current people, with people who left since 2020 counted apart"
    : "current people only";
  return `${[who, at, funding].filter(Boolean).join(" ")}, ${status}.`;
}

export type OrcidCoverageParams = {
  /** Raw roleCategory values (`type`); empty = every person type. */
  types: string[];
  /** Nobody chose a person type: `loadOrcidCoverage` settles `types`
   *  (`defaultCoverageTypes`) and returns params without this. */
  defaultTypes?: true;
  /** Raw `unit` values (`dept:CODE` / `div:CODE` / `center:CODE` / `inst:CODE`);
   *  empty = everyone. Undecodable-only values match nothing (`personFilterWhere`). */
  units: string[];
  nih: FundingFilter;
  /** `scholar.campus`: WCM (absent = WCM), Cornell Ithaca, or `all` = both. */
  campus?: CampusView;
  /** `left=1`: also count people who left since 2020, beside the numbers and never
   *  in them (`lib/edit/orcid-coverage-left.ts`). WCM only. */
  left?: true;
};

/** `type` / `unit` via `parsePersonFilter`; an unknown `nih` falls back to `all`.
 *  No `type` = the default person types, settled from the people on screen;
 *  `type=any` (`PERSON_TYPE_ANY`) = every type. Legacy links: a single `role=X`
 *  reads as `type=X` (`role=all` = every type) when no `type` is given; `dept=` (a
 *  department NAME) is ignored — use `unit=dept:CODE` — and `ignoredLegacyDept`
 *  says so, for the page's one-line notice. */
export function parseOrcidCoverageParams(
  raw: Record<string, string | string[] | undefined> | URLSearchParams,
): OrcidCoverageParams & { ignoredLegacyDept: boolean } {
  const first = (k: string) => {
    const v = raw instanceof URLSearchParams ? raw.get(k) : raw[k];
    const s = Array.isArray(v) ? v[0] : v;
    return s?.trim() || undefined;
  };
  const person = parsePersonFilter(raw);
  const role = first("role");
  // Absent or unknown = WCM, so a WCM parse is exactly what it was before the Ithaca step.
  const rawCampus = first("campus");
  const campus = rawCampus === "ithaca" || rawCampus === "all" ? rawCampus : undefined;
  // `nih` and `unit` are WCM concepts: an Ithaca-only view drops them.
  const wcmFilters = campus !== "ithaca";
  // Units name their own people: "both campuses" beside them is dropped.
  const units = wcmFilters ? person.unitValues : [];
  const view = campus === "all" && units.length > 0 ? undefined : campus;
  const asked = person.types.length > 0 ? person.types : role === undefined ? [] : [role];
  const every = asked.includes(PERSON_TYPE_ANY) || (person.types.length === 0 && role === "all");
  return {
    types: every ? [] : asked,
    ...(asked.length === 0 ? { defaultTypes: true as const } : {}),
    units,
    nih: wcmFilters ? parseFunding(first("nih")) : "all",
    ...(view ? { campus: view } : {}),
    // No record of who left Cornell Ithaca.
    ...(view === undefined && first("left") === "1" ? { left: true as const } : {}),
    ignoredLegacyDept: first("dept") !== undefined,
  };
}

/** Whether a scoped viewer administers the unit a `unit` value names
 *  (departments already expanded to their divisions in `scope.unitCodes`). */
export function unitInScope(value: string, scope: DataQualityScope): boolean {
  if (scope.all) return true;
  const u = parseUnitValue(value);
  if (u === null) return false;
  if (u.kind === "center") return scope.centerCodes.includes(u.code);
  if (u.kind === "institution") return (scope.institutionCodes ?? []).includes(u.code);
  // A college is Cornell University's: its administrators hold every college. A
  // college administrator holds their own college, never "No college on file".
  if (u.kind === "college") {
    return (
      (scope.institutionCodes ?? []).includes(ITHACA_INSTITUTION_CODE) ||
      (u.code !== NO_COLLEGE && (scope.collegeCodes ?? []).includes(foldCollege(u.code)))
    );
  }
  return scope.unitCodes.includes(u.code);
}

/**
 * `parseOrcidCoverageParams` for a viewer with `scope`. Site-wide (`all`): the
 * plain parse. Unit mode: `unit` values outside the viewer's units are dropped
 * (none left = all their units) and `campus` is ignored (their Cornell Ithaca
 * people, if any, arrive through the Cornell University institution). This only
 * shapes the captions and links; the population is bound to the scope in `loadOrcidCoverage`.
 */
export function parseScopedOrcidCoverageParams(
  raw: Record<string, string | string[] | undefined> | URLSearchParams,
  scope: DataQualityScope,
): OrcidCoverageParams & {
  ignoredLegacyDept: boolean;
  /** Unit mode: a requested `unit` was not one of the viewer's and was dropped. */
  droppedUnit?: boolean;
} {
  if (scope.all) return parseOrcidCoverageParams(raw);
  const src = new URLSearchParams();
  for (const [k, v] of raw instanceof URLSearchParams ? raw : Object.entries(raw)) {
    if (k === "campus") continue;
    for (const one of Array.isArray(v) ? v : v === undefined ? [] : [v]) src.append(k, one);
  }
  const parsed = parseOrcidCoverageParams(src);
  const units = parsed.units.filter((u) => unitInScope(u, scope));
  return { ...parsed, units, droppedUnit: units.length < parsed.units.length };
}

/**
 * The Profiles roster list behind a count: the same units and person types
 * (`students=1`: the roster hides doctoral students by default, coverage counts
 * them) and no suppressed profile (`visibility=visible`:
 * coverage counts active profiles only). `orcid`: `missing` for "without an
 * iD", `ask` for "no iD and no suggestion", absent for everyone counted.
 * With no `unit` the roster falls back to the viewer's own scope, which is the
 * scope coverage used (an ad hoc `dash:` grantee's is not: the page gives them no
 * links). Coverage never lists people; the roster does, under its
 * own access rules.
 *
 * The funding filter is the roster's own too (`lib/edit/funding-filter.ts`).
 *
 * Null when the list could not equal the count: a campus view is on (the roster
 * has no campus filter). Where they can still differ:
 *  - a person who removed the very iD still in `scholar.orcid` (a dismissal the
 *    nightly push has not yet cleared) counts as without an iD here, and is
 *    listed there as holding one;
 *  - the two pages are separate reads, so an edit in between shows in one only.
 */
export function orcidCoverageRosterHref(
  params: Pick<OrcidCoverageParams, "types" | "units" | "nih" | "campus">,
  orcid?: "missing" | "ask",
): string | null {
  if (params.campus === "ithaca" || params.campus === "all") return null;
  const q = new URLSearchParams();
  for (const t of params.types) q.append("type", t);
  for (const u of params.units) q.append("unit", u);
  if (params.nih !== "all") q.set("nih", params.nih);
  if (orcid) q.set("orcid", orcid);
  q.set("students", "1");
  q.set("visibility", "visible");
  return `/edit/profiles?${q.toString()}`;
}

/**
 * `/edit/orcid-coverage` carrying a queue filter's people (the queue page's
 * "See ORCID coverage for these people" link). `type` / `unit` are the shared
 * who-filter, identical on both pages, as is `nih` (funding); no type there means
 * every type here too (`type=any`), not this page's default.
 * `unit` values outside `scope` are dropped here, as the coverage page would
 * drop them (`parseScopedOrcidCoverageParams`), so the link never names a unit
 * the viewer does not administer. Campus: a unit administrator's coverage has
 * no campus view; site-wide, one queue campus is that campus (WCM = absent) and
 * none or both is `all`, or absent beside units, as the parser reads it. Pure.
 */
export function orcidCoverageHrefFromQueue(
  filter: Pick<OrcidQueueFilter, "types" | "units" | "campuses" | "funding">,
  scope: DataQualityScope,
): string {
  const one = filter.campuses.length === 1 ? filter.campuses[0] : "all";
  const units = filter.units.filter((u) => unitInScope(u, scope));
  // Colleges are Cornell Ithaca units: the Ithaca view would drop them, the WCM view reads them.
  const colleges = units.length > 0 && units.every((u) => u.startsWith("college:"));
  const campus: CampusView | undefined =
    !scope.all || one === "wcm" || (one === "all" && units.length > 0) || colleges ? undefined : one;
  return `/edit/orcid-coverage${orcidCoverageQuery({
    types: filter.types,
    units,
    nih: filter.funding ?? "all",
    ...(campus ? { campus } : {}),
  })}`;
}

/** `?type=…&unit=…&nih=…` — the page and its CSV routes share it. Every type goes
 *  as `type=any`; a type nobody chose is left out, so it stays the default. */
export function orcidCoverageQuery(params: OrcidCoverageParams): string {
  const q = new URLSearchParams();
  if (!params.defaultTypes)
    for (const t of params.types.length > 0 ? params.types : [PERSON_TYPE_ANY]) q.append("type", t);
  for (const u of params.units) q.append("unit", u);
  q.set("nih", params.nih);
  if (params.campus === "ithaca" || params.campus === "all") q.set("campus", params.campus);
  if (params.left) q.set("left", "1");
  return `?${q.toString()}`;
}

/** The views whose population never holds Cornell Ithaca grad students (plan decision 7). */
const leavesOutGradStudents = (lens: string | undefined, campus: CampusView | undefined) =>
  lens === "college" || campus === "all";

/**
 * The person types counted when nobody chose any: all that are present except
 * affiliated and emeritus faculty, who hold few iDs and would mostly measure how
 * many of them a unit has (decision 2026-12-15). Where those two are most of a
 * unit's people (`unit`), everyone counts (`types` empty). `leftOut` is what the
 * page must name. Pure.
 */
export function defaultCoverageTypes(
  people: readonly Pick<ScholarRow, "roleCategory">[],
  unit: boolean,
): { types: string[]; leftOut: { label: string; people: number }[] } {
  const n = new Map<string | null, number>();
  for (const { roleCategory } of people) n.set(roleCategory, (n.get(roleCategory) ?? 0) + 1);
  const out = [...n].filter(([t]) => t === null || LEFT_OUT_BY_DEFAULT.has(t));
  const left = out.reduce((sum, [, c]) => sum + c, 0);
  if (left === 0 || (unit && left * 2 > people.length) || left === people.length)
    return { types: [], leftOut: [] };
  return {
    types: [...n.keys()].filter((t): t is string => t !== null && !LEFT_OUT_BY_DEFAULT.has(t)).sort(),
    leftOut: out
      .map(([t, c]) => ({ label: roleLabel(t), people: c }))
      .sort((a, b) => b.people - a.people),
  };
}

export type ScholarRow = {
  cwid: string;
  roleCategory: string | null;
  primaryDepartment: string | null;
  orcid: string | null;
  /** Set when the person confirmed `orcid` in `/edit`; null for an Identity value. */
  orcidConfirmedAt: Date | null;
  /** Read only for a unit lens (`isSuggestionWaiting`). */
  orcidConfirmMethod?: string | null;
  /** Read only for the division and unit lenses. */
  divCode?: string | null;
  /** Read only for the unit lens. */
  deptCode?: string | null;
  primaryOrgCode?: string | null;
  /** Read only for the college lens. */
  collegeCode?: string | null;
  /** `scholar.campus`. Read only for `campus=all`, where the fold splits on it
   *  (`ithaca` vs everything else); a one-campus fold takes it from the params. */
  campus?: string;
};
export type CandidateRow = {
  cwid: string;
  /** The candidate iD itself — the fold counts DISTINCT iDs and cross-references
   *  the RPM and registry sources on it. `(cwid, orcid, source)` is the table's PK,
   *  so an `rpm_*` row and an `orcid_*` row can carry the same iD for one cwid. */
  orcid: string;
  source: string;
  /** RPM: accepted articles carrying the iD. Registry (`orcid_works` / `orcid_name`):
   *  works shared between the record and the person's publications. */
  articlesAccepted: number;
  articlesRejected: number;
};
/** One `orcid_dismissal` row: the person removed this iD, or said it is not theirs. */
export type DismissalRow = { cwid: string; orcid: string };

/** Drops every row whose (cwid, iD) pair the person dismissed. THE choke point for
 *  "a dismissed iD never comes back": the RPM mirror re-creates an `rpm_admin` row
 *  from `admin_orcid` every morning and the registry sweep re-finds its matches
 *  weekly, so every `orcid_candidate` reader (the `/edit` loader, this console)
 *  filters here rather than trusting the mirrors to forget. Pure; cwid compared
 *  lowercase like the ETLs. */
export function withoutDismissed<T extends { cwid: string; orcid: string }>(
  rows: readonly T[],
  dismissals: readonly DismissalRow[],
): T[] {
  if (dismissals.length === 0) return [...rows];
  const key = (cwid: string, orcid: string) => `${cwid.toLowerCase()}\u0000${orcid}`;
  const dismissed = new Set(dismissals.map((d) => key(d.cwid, d.orcid)));
  return rows.filter((r) => !dismissed.has(key(r.cwid, r.orcid)));
}
/** The breakdown the department table becomes when units are on screen
 *  (`orcidUnitLens`). `unit` = one row per unit; `role` = no breakdown table. */
export type OrcidUnitLens =
  | "division"
  | "department"
  | "program"
  | "center"
  | "college"
  | "unit"
  | "role";

/**
 * The separate units on screen: `shown` less each division whose department is
 * there too. When everything shown is an educational program, a school (the
 * Graduate School) stands for the programs in it; the MD-PhD program, which also
 * has divisions, is one program. `programs` = the educational-program `unit`
 * values; `deptOfDivision` = each `div:` value's `dept:` value; `schools` = the
 * `dept:` values that hold separate programs. Pure.
 */
export function lensUnits(
  shown: readonly string[],
  programs: ReadonlySet<string>,
  deptOfDivision: ReadonlyMap<string, string>,
  schools: ReadonlySet<string>,
): string[] {
  const all = new Set(shown);
  const tops = [...all].filter((u) => !all.has(deptOfDivision.get(u) ?? ""));
  if (!tops.every((u) => programs.has(u))) return tops;
  return tops.flatMap((u) => {
    if (!schools.has(u)) return [u];
    const inside = [...deptOfDivision].filter(([, dept]) => dept === u).map(([div]) => div);
    return inside.length > 1 ? inside : [u];
  });
}

/**
 * The lens for `units` (`lensUnits`). Two or more → `unit`, one row each,
 * whatever their kinds. One: a program → `program` (class years); a center →
 * `center` (its programs); Cornell Ithaca (the institution `asksForIthaca`
 * admits) → `college`; another institution → `role`; a department → `division`;
 * a division → `unit` (nothing to break it down by, so the page shows no table).
 * None → `department`. Pure.
 */
export function orcidUnitLens(
  units: readonly string[],
  programs: ReadonlySet<string>,
): OrcidUnitLens {
  if (units.length === 0) return "department";
  const [one] = units;
  // Colleges alone: one row per college, or one college by Cornell department.
  if (units.every((u) => u.startsWith("college:"))) return "college";
  if (units.length > 1) return "unit";
  if (programs.has(one)) return "program";
  if (one.startsWith("center:")) return "center";
  if (one === `inst:${ITHACA_INSTITUTION_CODE}`) return "college";
  if (one.startsWith("inst:")) return "role";
  return one.startsWith("dept:") ? "division" : "unit";
}

/** What the fold needs for a unit lens with a breakdown table. */
export type OrcidLensInput = {
  kind: Exclude<OrcidUnitLens, "role">;
  /** The row for people with no key, when not the lens's own (`LENS_EMPTY_LABEL`). */
  emptyLabel?: string;
  /** The breakdown row label per cwid; absent = the lens's empty-key row. Unused by
   *  `department`, which groups on `primaryDepartment` as site-wide does, and by `unit`. */
  keyOf: ReadonlyMap<string, string>;
  /** One row per unit (`unit`, and `department` / `division` when their units are
   *  known), each with its people. One person can be in several. `partial`: the unit
   *  also has people outside the selection, so its Profiles list would be longer. */
  groups?: readonly {
    value: string;
    label: string;
    cwids: ReadonlySet<string>;
    partial?: boolean;
  }[];
  /** cwids with an open suggestion in the ORCID queue (`loadBestOpenSuggestions`). */
  suggestions: ReadonlySet<string>;
  /** The group to reach first, and who is in it (with or without an iD). */
  urgent?: { group: UrgentGroup; cwids: ReadonlySet<string> } | null;
  /** Everyone at WCM outside the selection, for the comparison line. Absent = none. */
  elsewhere?: readonly ScholarRow[];
};

/** A current NIH award, or for students the next class to graduate. */
export type UrgentGroup = { kind: "nih" } | { kind: "class"; year: string };

/** The next class to graduate: the earliest of `years` whose June has not passed. Pure. */
export function nextClassYear(years: Iterable<number>, now: Date): number | null {
  const from = now.getUTCFullYear() + (now.getUTCMonth() > 5 ? 1 : 0);
  const ahead = [...years].filter((y) => y >= from);
  return ahead.length === 0 ? null : Math.min(...ahead);
}

/** Each lens's row for people with no key. */
export const LENS_EMPTY_LABEL: Record<OrcidLensInput["kind"], string> = {
  division: "Department level (no division)",
  department: "No department",
  program: "No class year",
  center: "No program",
  college: "No college on file",
  unit: "None of these units",
};

/** Whether the ORCID queue lists this person's open suggestion to review: they have
 *  one (`hasSuggestion`, from `loadBestOpenSuggestions`), and their iD is not one
 *  confirmed by a verified email (outside the queue's "To review"). `orcid` is the
 *  asserted iD (null when dismissed); a held iD with a competing suggestion still
 *  counts. THE rule for the people CSV's Suggested iD and the unit table's
 *  `suggested` count, so the two cannot disagree. Pure. */
export function isSuggestionWaiting(
  p: { orcid: string | null; orcidConfirmedAt: Date | null; orcidConfirmMethod: string | null },
  hasSuggestion: boolean,
): boolean {
  const emailConfirmed =
    p.orcid !== null && p.orcidConfirmedAt !== null && p.orcidConfirmMethod === "email_verified";
  return hasSuggestion && !emailConfirmed;
}

/** A Cornell college as the college lens and the people CSV name it (Dyson and the
 *  Hotel School folded into Johnson, plan decision 8). */
export const lensCollegeName = (code: string) => cornellCollegeName(foldCollege(code));

/** Each `unit` value's people among `scholars`, by the Profiles roster's unit rule
 *  (`personFilterWhere`): the scholar column, plus a manual division's hand-added
 *  members; a center's current members. Read once for all units rather than once
 *  per unit: some administrators hold dozens. */
async function loadLensGroups(
  db: Pick<PrismaClient, "division" | "divisionMembership" | "centerMembership">,
  units: readonly { value: string; label: string }[],
): Promise<(scholars: readonly ScholarRow[]) => NonNullable<OrcidLensInput["groups"]>> {
  const decoded = decodeUnitValues(units.map((u) => u.value));
  const divisions = unitCodes(decoded, "division");
  const centers = unitCodes(decoded, "center");
  const [rosters, members] = await Promise.all([
    divisions.length === 0
      ? []
      : db.division
          .findMany({
            where: { code: { in: divisions }, source: MANUAL_DIVISION_SOURCE },
            select: { code: true },
          })
          .then((manual) =>
            manual.length === 0
              ? []
              : db.divisionMembership.findMany({
                  where: { divisionCode: { in: manual.map((d) => d.code) } },
                  select: { divisionCode: true, cwid: true },
                }),
          ),
    centers.length === 0
      ? []
      : db.centerMembership.findMany({
          where: { centerCode: { in: centers } },
          select: {
            centerCode: true,
            cwid: true,
            startDate: true,
            endDate: true,
            membershipRoleKey: true,
          },
        }),
  ]);
  const today = utcToday();
  const listed = new Map<string, Set<string>>();
  const add = (unit: string, cwid: string) => {
    const set = listed.get(unit);
    if (set) set.add(cwid);
    else listed.set(unit, new Set([cwid]));
  };
  for (const r of rosters) add(`div:${r.divisionCode}`, r.cwid);
  for (const m of members)
    if (isCurrentCenterMembership(m, today)) add(`center:${m.centerCode}`, m.cwid);
  return (scholars) =>
    units.map(({ value, label }) => {
      const u = parseUnitValue(value);
      const column = u === null || u.kind === "college" ? null : UNIT_KINDS[u.kind].prisma;
      const inCollege = (s: ScholarRow) =>
        u?.kind === "college" &&
        s.campus === "ithaca" &&
        (s.collegeCode ? foldCollege(s.collegeCode) === u.code : u.code === NO_COLLEGE);
      return {
        value,
        label,
        cwids: new Set(
          scholars
            .filter(
              (s) =>
                (column !== null && s[column] === u?.code) ||
                inCollege(s) ||
                listed.get(value)?.has(s.cwid) === true,
            )
            .map((s) => s.cwid),
        ),
      };
    });
}

/** The centers a center lens and the people CSV read memberships in: the `unit`
 *  filter's centers, else a scoped viewer's own. */
export function lensCenterCodes(units: readonly string[], scope: DataQualityScope): string[] {
  const picked = unitCodes(decodeUnitValues([...units]), "center");
  return picked.length > 0 ? picked : scope.all ? [] : scope.centerCodes;
}

/** Each person's current membership (`isCurrentCenterMembership`) in `centers`, the
 *  first by center code; `cwids` narrows the read. One pick for the people CSV's
 *  center columns and the center lens's rows. No read for no center. */
export async function loadCurrentCenterMemberships(
  db: Pick<PrismaClient, "centerMembership">,
  centers: readonly string[],
  cwids?: readonly string[],
): Promise<Map<string, { programCode: string | null; membershipType: string | null }>> {
  const out = new Map<string, { programCode: string | null; membershipType: string | null }>();
  if (centers.length === 0) return out;
  const members = await db.centerMembership.findMany({
    where: { centerCode: { in: [...centers] }, ...(cwids ? { cwid: { in: [...cwids] } } : {}) },
    select: {
      centerCode: true,
      cwid: true,
      programCode: true,
      membershipType: true,
      startDate: true,
      endDate: true,
      membershipRoleKey: true,
    },
    orderBy: { centerCode: "asc" },
  });
  const today = utcToday();
  for (const m of members) {
    if (out.has(m.cwid) || !isCurrentCenterMembership(m, today)) continue;
    out.set(m.cwid, { programCode: m.programCode, membershipType: m.membershipType });
  }
  return out;
}

/** Support for an inference to count as strong: 3+ accepted articles carrying the
 *  ORCID (RPM), or 3+ shared works in the ORCID registry (`orcid_works`), or a
 *  public WCM email on the registry record (`orcid_email` — no count needed). */
export const STRONG_MIN_ACCEPTED = 3;
/** The self-edit home board's "Confirm your ORCID iD" row suggests at a lower bar
 *  than the console's strong tier: one accepted article carrying the iD at the
 *  scholar's own byline position (and none rejected, and no competing iD) is enough
 *  to ask, because the scholar is the one confirming. The console keeps 3. */
export const SUGGEST_MIN_ACCEPTED = 1;
export type OrcidTier = "asserted" | "strong" | "weak" | "none";

// rpm_proposal is a curator's "Send to Scholars", not accepted-article evidence:
// it carries no accepted/rejected counts, so it must not grade a pair.
const isRpmSource = (source: string) => source.startsWith("rpm_") && source !== "rpm_proposal";
const isRegistrySource = (source: string) => source.startsWith("orcid_");

/** What one scholar's candidate rows add up to. `orcid` is the iD to show: the
 *  sole strong-eligible iD when strong, else null. Never `asserted`: only
 *  `scholar.orcid` is, and the caller folds it in.
 *  `accepted` is the RPM accepted-article count behind that iD (0 when the strength
 *  came from the registry alone), for the "seen on N of your accepted publications"
 *  line on the self-edit home board. `scholar.orcid` is folded in by the caller. */
export type OrcidVerdict = { tier: OrcidTier; orcid: string | null; accepted: number };

/** One tier per cwid from the candidate rows; `scholar.orcid` is folded in by the caller. */
export function orcidTiers(candidates: CandidateRow[]): Map<string, OrcidTier> {
  const byCwid = new Map<string, CandidateRow[]>();
  for (const c of candidates) {
    const b = byCwid.get(c.cwid);
    if (b) b.push(c);
    else byCwid.set(c.cwid, [c]);
  }
  const out = new Map<string, OrcidTier>();
  for (const [cwid, rows] of byCwid) out.set(cwid, orcidVerdict(rows).tier);
  return out;
}

/** The per-cwid fold behind `orcidTiers`, shared with the self-edit home board so
 *  the console and the "Confirm your ORCID iD" row can never disagree. `rows` are
 *  one scholar's candidate rows; empty → `none`. `minAccepted` is the support a
 *  sole RPM iD (or an `orcid_works` overlap) needs to be strong-eligible: the console
 *  passes the default (`STRONG_MIN_ACCEPTED`), the home row `SUGGEST_MIN_ACCEPTED`. */
export function orcidVerdict(
  rows: CandidateRow[],
  minAccepted: number = STRONG_MIN_ACCEPTED,
): OrcidVerdict {
  // A unit administrator's flag asks a librarian to look; it is never evidence.
  rows = rows.filter((r) => r.source !== "unit_admin_flag");
  const rpmAccepted = (orcid: string) =>
    Math.max(0, ...rows.filter((r) => isRpmSource(r.source) && r.orcid === orcid).map((r) => r.articlesAccepted));
  if (rows.length === 0) return { tier: "none", orcid: null, accepted: 0 };
  // The RPM rule is unchanged: only a SOLE rpm_inferred row can be strong on
  // its own counts. The fold does not trust the ETL's thresholds either — an
  // orcid_works row under STRONG_MIN_ACCEPTED (which the sweep never writes)
  // still grades weak here.
  const inferred = rows.filter((r) => r.source === "rpm_inferred");
  const soleInferred = inferred.length === 1 ? inferred[0] : null;
  // Only rejection-free RPM rows take part in the agreement rule: an rpm_inferred
  // row with rejections means the iD also sat on articles the person REJECTED (a
  // homonym's iD), and a name-only registry hit on the same iD is that same
  // homonym, not independent evidence. rpm_admin rows carry 0 rejections anyway.
  const rpmOrcids = new Set(
    rows.filter((r) => isRpmSource(r.source) && r.articlesRejected === 0).map((r) => r.orcid),
  );
  const registryOrcids = new Set(
    rows.filter((r) => isRegistrySource(r.source)).map((r) => r.orcid),
  );
  const strongEligible = (r: CandidateRow) =>
    r.source === "orcid_email" ||
    // Typed in by a Publication Manager administrator, or held in WCM Identity: an iD
    // a person or system already put on file elsewhere, so the scholar is asked to
    // confirm it. Neither is on file in Scholars by itself.
    r.source === "rpm_admin" ||
    r.source === "identity" ||
    // The iD on the person's own NIH biosketch (SciENcv fills it from their linked
    // ORCID account), tied to them by the SF424 profile email — etl/infoed-biosketch
    // writes only email-attributed rows.
    r.source === "infoed_biosketch" ||
    // Cornell's library mapped the NetID to the iD (Affiliation Manager): an
    // institutional assertion, so the Ithaca person is asked to confirm it.
    r.source === "cornell_affiliation_manager" ||
    // Cornell Ithaca web-page inference (ReCiterDB webPageOrcid.py): papers on the
    // person's own Cornell page, their name on each, and at least one publisher-
    // deposited iD among the votes. Confirmed individually, never bulk.
    r.source === "web_page_seed" ||
    // Matched to the person by name only, so a namesake's biosketch is possible: strong
    // only when another source names the same iD — not another name-only match, and not
    // an RPM row that also sat on articles the person rejected.
    (r.source === "infoed_biosketch_name" &&
      rows.some(
        (o) =>
          o.orcid === r.orcid &&
          o.source !== "infoed_biosketch_name" &&
          o.source !== "orcid_name" &&
          // An iD printed on unreviewed publications is a lead, not a second witness.
          o.source !== "authorship_byline" &&
          // Nor is a librarian's add from the look-up: a person's first look, unscored.
          o.source !== "librarian_lookup" &&
          !(isRpmSource(o.source) && o.articlesRejected > 0),
      )) ||
    ((r.source === "orcid_works" || r.source === "orcid_crossref" || r.source === "orcid_doi_search") &&
      r.articlesAccepted >= minAccepted) ||
    (r === soleInferred && r.articlesRejected === 0 && r.articlesAccepted >= minAccepted) ||
    // Two independent sources agreeing on one iD outweighs either one's accepted counts.
    (rpmOrcids.has(r.orcid) && registryOrcids.has(r.orcid));
  const strongOrcids = new Set(rows.filter(strongEligible).map((r) => r.orcid));
  if (strongOrcids.size !== 1) return { tier: "weak", orcid: null, accepted: 0 };
  const [orcid] = strongOrcids;
  return { tier: "strong", orcid, accepted: rpmAccepted(orcid) };
}

/** One `orcid_open_authorship` row: how many open authorship rows carry this iD. */
export type OpenAuthorshipRow = { orcid: string; openRows: number; refreshedAt: Date };
/** Open rows per iD (bare, upper-case), and when the copy was taken. */
export type OpenAuthorshipImpact = { byOrcid: ReadonlyMap<string, number>; refreshedAt: Date };

/** Older than this, the open-row counts are not shown at all. */
export const OPEN_AUTHORSHIP_MAX_AGE_HOURS = 48;

/** Bare, upper-case iD: `https://orcid.org/0000-…-000x` → `0000-…-000X`. */
const bareOrcid = (orcid: string) =>
  orcid
    .trim()
    .replace(/^https?:\/\/orcid\.org\//i, "")
    .toUpperCase();

/** The open-row counts the fold may use, or null when there is nothing to show:
 *  the table is empty, or its newest `refreshedAt` is more than
 *  `OPEN_AUTHORSHIP_MAX_AGE_HOURS` before `now`. `confirmed` = iDs already
 *  confirmed in Scholars by anyone: nothing waits on those, so they are left out
 *  (the fold does the same for the people it is given; this covers everyone
 *  else). Pure. */
export function openAuthorshipImpact(
  rows: readonly OpenAuthorshipRow[],
  now: Date,
  confirmed: Iterable<string> = [],
): OpenAuthorshipImpact | null {
  if (rows.length === 0) return null;
  const refreshedAt = new Date(Math.max(...rows.map((r) => r.refreshedAt.getTime())));
  if (now.getTime() - refreshedAt.getTime() > OPEN_AUTHORSHIP_MAX_AGE_HOURS * 3_600_000)
    return null;
  const byOrcid = new Map<string, number>();
  for (const r of rows) {
    const k = bareOrcid(r.orcid);
    byOrcid.set(k, (byOrcid.get(k) ?? 0) + r.openRows);
  }
  for (const orcid of confirmed) byOrcid.delete(bareOrcid(orcid));
  return { byOrcid, refreshedAt };
}

/** One row per NIH-funded cwid; `pi` = PI on any of those awards. */
export type NihRow = { cwid: string; pi: boolean };

export type CoverageCounts = {
  people: number;
  /** Asserted ORCID (confirmed in `/edit`, Identity, or RPM admin). */
  orcid: number;
  /** …of which confirmed in `/edit` (`orcid_confirmed_at`); `orcid - confirmed` is
   *  the Identity / RPM-admin remainder. */
  confirmed: number;
  /** Strong inference (RPM or ORCID registry), no asserted ORCID. */
  strong: number;
  /** Weak inference (RPM or ORCID registry), no asserted ORCID. */
  weak: number;
  /** Preferred eRA profile_id on file (= eRA Commons account, inferred). */
  era: number;
  both: number;
  nihPeople: number;
  nihOrcid: number;
  /** NIH-funded, no asserted ORCID, but a strong inference — the easy outreach. */
  nihStrong: number;
  /** NIH-funded as a PI (`PI_ROLES`) — the population RePORTER can resolve. */
  nihPi: number;
  /** …of whom with an eRA account. `nihPi - nihPiEra` is the resolver gap. */
  nihPiEra: number;
};
/** Set on table rows and totals only when the fold was given open-row counts. */
export type WaitingCounts = {
  /** Open authorship rows carrying an iD these people hold and nobody has
   *  confirmed. Rows, not (person, row) pairs: an iD two of them hold counts once. */
  waitingRows?: number;
  /** …and how many of these people have at least one such row. */
  waitingPeople?: number;
};
/** Set on rows and totals only when the fold was given a lens. Have an iD (`orcid`),
 *  `ask` and `review` add up to `people`. */
export type LensCounts = {
  /** People the ORCID queue lists (`isSuggestionWaiting`): `review`, plus people who
   *  hold an iD and have a competing suggestion. */
  suggested?: number;
  /** No iD, and the queue holds a suggestion. */
  review?: number;
  /** No iD and no suggestion: someone has to ask. */
  ask?: number;
  /** In the urgent group without an iD. Overlaps `ask` and `review`. */
  urgent?: number;
};
export type CoverageRow = CoverageCounts &
  WaitingCounts &
  LensCounts & {
    key: string | null;
    label: string;
    /** Set on every row of a `campus=all` fold, and only there. */
    campus?: Campus;
    /** The unit also has people outside the selection: its list would not match. */
    partial?: boolean;
  };
export type SelectionCounts = CoverageCounts & WaitingCounts & LensCounts;
/** One campus of a `campus=all` fold. */
export type CampusCoverage = {
  campus: Campus;
  label: string;
  /** The campus's people under every filter, like the top-level `selected`. */
  selected: SelectionCounts;
};

export type OrcidCoverage = {
  params: OrcidCoverageParams;
  /** The people on screen under every filter (`people`, counted once each): the
   *  tiles, and the breakdown table's total row. */
  selected: SelectionCounts;
  /** Filtered by `type` + `unit` + `nih`; people desc. Cornell Ithaca:
   *  `ITHACA_ROLES` order. `campus=all`: WCM's rows, then Cornell Ithaca's. */
  byRole: CoverageRow[];
  /** Filtered by `type` + `unit` + `nih`; NIH-funded-without-ORCID desc (the action list).
   *  `campus=all`: both campuses' departments, people desc. */
  byDept: CoverageRow[];
  /** The people the department table counts (its rows' `people` sum to this length,
   *  except on the `unit` lens, where one person can be in two rows): the same
   *  predicate, so the people CSV and the page cannot drift. */
  people: ScholarRow[];
  /** `campus=all` only: WCM then Cornell Ithaca. */
  campuses?: CampusCoverage[];
  /** Present only when open-row counts are fresh enough to show: `selected`'s. */
  impact?: { refreshedAt: Date; rows: number; people: number };
  /** The people on screen behind each inference rule, for the "Where
   *  inferences come from" panel. Counts overlap — one person can match several
   *  rules — and are NOT tiers: the fold still gives each person one tier. */
  sources: InferenceSourceCounts;
  /** Lens only: the group to reach first; null = none here. */
  urgent?: UrgentGroup | null;
  /** Lens only: the people without an iD, and which of them are in that group. */
  missing?: {
    cwid: string;
    urgent: boolean;
    review: boolean;
    /** The queue's evidence (`orcidTiers`): what "Start with these" ranks on. */
    tier: OrcidTier;
    /** Most sources naming one iD for this person. */
    sources: number;
    /** Most accepted articles on any of their candidate rows. */
    accepted: number;
  }[];
  /** The rest of WCM under the same person types and funding. Absent = not shown. */
  elsewhere?: { people: number; orcid: number };
  /** Set by the loader: what the default person types leave out. */
  leftOut?: { label: string; people: number }[];
  /** Set by the loader: Cornell Ithaca grad students among the people on screen, whom
   *  no person type brings in (plan decision 7). 0 when a person type was picked. */
  neverCounted?: number;
};

/** Distinct people with a (non-dismissed) candidate row matching each rule. */
export type InferenceSourceCounts = {
  /** `rpm_inferred` with `STRONG_MIN_ACCEPTED`+ accepted articles and none rejected. */
  rpmStrong: number;
  /** `rpm_inferred`, but no row meeting the strong rule. */
  rpmWeak: number;
  /** `orcid_email`: a public email on the registry record belongs to the person. */
  registryEmail: number;
  /** `orcid_works` with `STRONG_MIN_ACCEPTED`+ shared works. */
  registryWorks: number;
  /** `orcid_crossref` with `STRONG_MIN_ACCEPTED`+ papers carrying the iD in Crossref. */
  registryCrossref: number;
  /** `orcid_doi_search` with `STRONG_MIN_ACCEPTED`+ of the person's papers on the record. */
  registryDoiSearch: number;
  /** `orcid_name`, or an `orcid_works` row under the strong bar, and no strong registry row. */
  registryWeak: number;
};

/** Pure: the per-rule people counts behind {@link OrcidCoverage.sources}. */
export function inferenceSourceCounts(
  candidates: readonly CandidateRow[],
  population: ReadonlySet<string>,
): InferenceSourceCounts {
  const sets = {
    rpmStrong: new Set<string>(),
    rpmAny: new Set<string>(),
    registryEmail: new Set<string>(),
    registryWorks: new Set<string>(),
    registryCrossref: new Set<string>(),
    registryDoiSearch: new Set<string>(),
    registryAny: new Set<string>(),
  };
  for (const c of candidates) {
    if (!population.has(c.cwid)) continue;
    if (c.source === "rpm_inferred") {
      sets.rpmAny.add(c.cwid);
      if (c.articlesAccepted >= STRONG_MIN_ACCEPTED && c.articlesRejected === 0)
        sets.rpmStrong.add(c.cwid);
    } else if (isRegistrySource(c.source)) {
      sets.registryAny.add(c.cwid);
      if (c.source === "orcid_email") sets.registryEmail.add(c.cwid);
      else if (c.source === "orcid_works" && c.articlesAccepted >= STRONG_MIN_ACCEPTED)
        sets.registryWorks.add(c.cwid);
      else if (c.source === "orcid_crossref" && c.articlesAccepted >= STRONG_MIN_ACCEPTED)
        sets.registryCrossref.add(c.cwid);
      else if (c.source === "orcid_doi_search" && c.articlesAccepted >= STRONG_MIN_ACCEPTED)
        sets.registryDoiSearch.add(c.cwid);
    }
  }
  const registryStrong = new Set([
    ...sets.registryEmail,
    ...sets.registryWorks,
    ...sets.registryCrossref,
    ...sets.registryDoiSearch,
  ]);
  return {
    rpmStrong: sets.rpmStrong.size,
    rpmWeak: [...sets.rpmAny].filter((c) => !sets.rpmStrong.has(c)).length,
    registryEmail: sets.registryEmail.size,
    registryWorks: sets.registryWorks.size,
    registryCrossref: sets.registryCrossref.size,
    registryDoiSearch: sets.registryDoiSearch.size,
    registryWeak: [...sets.registryAny].filter((c) => !registryStrong.has(c)).length,
  };
}

export const neither = (c: CoverageCounts) => c.people - c.orcid - c.era + c.both;
export const nihNoOrcid = (c: CoverageCounts) => c.nihPeople - c.nihOrcid;
export const piNoEra = (c: CoverageCounts) => c.nihPi - c.nihPiEra;
export const pct = (n: number, d: number) => (d === 0 ? "—" : `${((100 * n) / d).toFixed(1)}%`);

const roleLabel = (key: string | null) => formatRoleCategory(key) ?? "Unclassified";

export function buildOrcidCoverage(
  allScholars: ScholarRow[],
  nih: NihRow[],
  eraCwids: Iterable<string>,
  params: OrcidCoverageParams,
  /** cwids the funding filter keeps (`fundingScholarWhere`); null = no filter. */
  funded: ReadonlySet<string> | null = null,
  candidates: CandidateRow[] = [],
  dismissals: DismissalRow[] = [],
  /** cwids the `unit` selection (and a scoped viewer's scope) matches; null = neither. */
  unitMatch: ReadonlySet<string> | null = null,
  /** Open authorship rows per iD (`openAuthorshipImpact`); null = show nothing. */
  impact: OpenAuthorshipImpact | null = null,
  /** Unit lens: `byDept` groups on it and every row gains `LensCounts`; null = as site-wide. */
  lens: OrcidLensInput | null = null,
): OrcidCoverage {
  // Cornell Ithaca grad students stay out of coverage's population for now (plan
  // decision 7): the college lens and the Both view alike.
  const scholars = leavesOutGradStudents(lens?.kind, params.campus)
    ? allScholars.filter((s) => s.roleCategory !== "ithaca_student_grad")
    : allScholars;
  const liveCandidates = withoutDismissed(candidates, dismissals);
  const tiers = orcidTiers(liveCandidates);
  const rowsOf = new Map<string, CandidateRow[]>();
  for (const c of liveCandidates) rowsOf.set(c.cwid, [...(rowsOf.get(c.cwid) ?? []), c]);
  const evidenceOf = (cwid: string) => {
    const rows = (rowsOf.get(cwid) ?? []).filter((r) => r.source !== "unit_admin_flag");
    const perId = new Map<string, Set<string>>();
    for (const r of rows) perId.set(r.orcid, (perId.get(r.orcid) ?? new Set()).add(r.source));
    return {
      sources: Math.max(0, ...[...perId.values()].map((x) => x.size)),
      accepted: Math.max(0, ...rows.map((r) => r.articlesAccepted)),
    };
  };
  // `scholar.orcid` counts unless the person dismissed that very iD.
  const heldOrcid = new Set(
    withoutDismissed(
      scholars.flatMap((s) => (s.orcid === null ? [] : [{ cwid: s.cwid, orcid: s.orcid }])),
      dismissals,
    ).map((s) => s.cwid),
  );
  const elsewhere = lens?.elsewhere?.filter(
    (s) =>
      s.campus !== "ithaca" &&
      (params.types.length === 0 || params.types.includes(s.roleCategory ?? "")) &&
      (funded === null || funded.has(s.cwid)),
  );
  const heldElsewhere = withoutDismissed(
    (elsewhere ?? []).flatMap((s) => (s.orcid === null ? [] : [{ cwid: s.cwid, orcid: s.orcid }])),
    dismissals,
  ).length;
  const tierOf = (s: ScholarRow): OrcidTier =>
    heldOrcid.has(s.cwid) ? "asserted" : (tiers.get(s.cwid) ?? "none");
  const isConfirmed = (s: ScholarRow) => heldOrcid.has(s.cwid) && s.orcidConfirmedAt !== null;
  // Open rows waiting on a confirmation: per person, the unconfirmed iDs that
  // carry open rows (a Set, so an iD several sources name counts once). An iD
  // somebody here has confirmed is waiting on nobody, whoever else holds it.
  const waitingIds = new Map<string, Set<string>>();
  if (impact !== null) {
    const confirmedIds = new Set(
      scholars.flatMap((s) => (s.orcid !== null && isConfirmed(s) ? [bareOrcid(s.orcid)] : [])),
    );
    const add = (cwid: string, orcid: string) => {
      const id = bareOrcid(orcid);
      if (confirmedIds.has(id) || !((impact.byOrcid.get(id) ?? 0) > 0)) return;
      const k = cwid.toLowerCase();
      const set = waitingIds.get(k);
      if (set) set.add(id);
      else waitingIds.set(k, new Set([id]));
    };
    for (const c of liveCandidates) add(c.cwid, c.orcid);
    for (const s of scholars)
      if (s.orcid !== null && heldOrcid.has(s.cwid) && s.orcidConfirmedAt === null)
        add(s.cwid, s.orcid);
  }
  // A confirmed iD means nothing is waiting on this person, whatever else is on file.
  const waitingIdsOf = (s: ScholarRow) =>
    isConfirmed(s) ? undefined : waitingIds.get(s.cwid.toLowerCase());
  const nihAny = new Set(nih.map((r) => r.cwid));
  const nihPi = new Set(nih.filter((r) => r.pi).map((r) => r.cwid));
  const era = new Set(eraCwids);
  // A Cornell Ithaca row in a WCM fold is there through the unit selection alone
  // (`inst:Cornell`): it counts everywhere but the eRA / NIH columns. When any are
  // present the table rows are tagged by campus, so a Cornell row's eRA / NIH
  // cells read "not tracked" rather than zero and a department name the two
  // campuses share stays two rows.
  const notIthaca = (s: ScholarRow) => s.campus !== "ithaca";
  const isNih = (s: ScholarRow) => notIthaca(s) && nihAny.has(s.cwid);
  const nihOk = (s: ScholarRow) => funded === null || funded.has(s.cwid);

  // `wcmFacts` = count the eRA and NIH columns; false for Cornell Ithaca rows, where
  // nothing feeds them (a cwid string shared with an old WCM grant must not either).
  const count = (
    rows: ScholarRow[],
    wcmFacts = true,
  ): SelectionCounts => {
    let waitingRows = 0;
    let waitingPeople = 0;
    let suggested = 0;
    let review = 0;
    let urgent = 0;
    // Rows, not (person, row) pairs: an iD two of these people hold counts once.
    const counted = new Set<string>();
    const c = {
      people: 0,
      orcid: 0,
      confirmed: 0,
      strong: 0,
      weak: 0,
      era: 0,
      both: 0,
      nihPeople: 0,
      nihOrcid: 0,
      nihStrong: 0,
      nihPi: 0,
      nihPiEra: 0,
    };
    for (const s of rows) {
      const t = tierOf(s);
      const o = t === "asserted";
      const e = wcmFacts && notIthaca(s) && era.has(s.cwid);
      const ids = waitingIdsOf(s);
      if (ids) {
        waitingPeople++;
        for (const id of ids) {
          if (counted.has(id)) continue;
          counted.add(id);
          waitingRows += impact?.byOrcid.get(id) ?? 0;
        }
      }
      c.people++;
      if (o) {
        c.orcid++;
        if (isConfirmed(s)) c.confirmed++;
      } else if (t === "strong") c.strong++;
      else if (t === "weak") c.weak++;
      if (e) c.era++;
      if (o && e) c.both++;
      if (wcmFacts && isNih(s)) {
        c.nihPeople++;
        if (o) c.nihOrcid++;
        else if (t === "strong") c.nihStrong++;
        if (nihPi.has(s.cwid)) {
          c.nihPi++;
          if (e) c.nihPiEra++;
        }
      }
      if (lens !== null) {
        const held = {
          orcid: o ? s.orcid : null,
          orcidConfirmedAt: s.orcidConfirmedAt,
          orcidConfirmMethod: s.orcidConfirmMethod ?? null,
        };
        if (isSuggestionWaiting(held, lens.suggestions.has(s.cwid))) {
          suggested++;
          if (!o) review++;
        }
        if (!o && lens.urgent?.cwids.has(s.cwid)) urgent++;
      }
    }
    return {
      ...c,
      ...(impact === null ? {} : { waitingRows, waitingPeople }),
      ...(lens === null
        ? {}
        : { suggested, review, ask: c.people - c.orcid - review, urgent }),
    };
  };
  const types = new Set(params.types);
  const ithacaRank = (key: string | null) => {
    const i = (ITHACA_ROLES as readonly string[]).indexOf(key ?? "");
    return i === -1 ? ITHACA_ROLES.length : i;
  };

  /** One campus's counts and tables. `tag` stamps `campus` on every row (`campus=all`). */
  const foldCampus = (campus: Campus, pop: ScholarRow[], tag: boolean) => {
    const wcm = campus === "wcm";
    const groupOne = (
      rows: ScholarRow[],
      key: (s: ScholarRow) => string | null,
      label: (k: string | null) => string,
      rowCampus: Campus | null,
    ): CoverageRow[] => {
      const buckets = new Map<string | null, ScholarRow[]>();
      for (const s of rows) {
        const k = key(s);
        const b = buckets.get(k);
        if (b) b.push(s);
        else buckets.set(k, [s]);
      }
      return [...buckets].map(([k, b]) => ({
        key: k,
        label: label(k),
        ...count(b, rowCampus === null ? wcm : rowCampus === "wcm"),
        ...(rowCampus === null ? {} : { campus: rowCampus }),
      }));
    };
    // Cornell Ithaca rows inside the WCM fold: each campus groups on its own.
    const mixed = wcm && !tag && pop.some((s) => !notIthaca(s));
    const group = (
      rows: ScholarRow[],
      key: (s: ScholarRow) => string | null,
      label: (k: string | null) => string,
    ): CoverageRow[] =>
      mixed
        ? [
            ...groupOne(rows.filter(notIthaca), key, label, "wcm"),
            ...groupOne(rows.filter((s) => !notIthaca(s)), key, label, "ithaca"),
          ]
        : groupOne(rows, key, label, tag ? campus : null);
    // The NIH and unit filters are WCM concepts: they never narrow Cornell Ithaca.
    const filtered = wcm
      ? pop.filter((s) => nihOk(s) && (unitMatch === null || unitMatch.has(s.cwid)))
      : pop;
    // The population, kept whole: the people CSV lists exactly these.
    const deptPeople = filtered.filter(
      (s) => types.size === 0 || (s.roleCategory !== null && types.has(s.roleCategory)),
    );
    const byRole = group(deptPeople, (s) => s.roleCategory, roleLabel).sort(
      (a, b) =>
        (wcm ? 0 : ithacaRank(a.key) - ithacaRank(b.key)) ||
        b.people - a.people ||
        a.label.localeCompare(b.label),
    );
    const kind = lens?.kind ?? "department";
    const without = (r: CoverageRow) => r.people - r.orcid;
    const groups = lens?.groups ?? null;
    const byDept = (
      groups !== null
        ? [
            ...groups.flatMap((g) =>
              group(
                deptPeople.filter((s) => g.cwids.has(s.cwid)),
                () => g.value,
                () => g.label,
              ).map((row) => (g.partial ? { ...row, partial: true } : row)),
            ),
            ...group(
              deptPeople.filter((s) => !groups.some((g) => g.cwids.has(s.cwid))),
              () => null,
              () => lens?.emptyLabel ?? LENS_EMPTY_LABEL[kind],
            ),
          ]
        : group(
            deptPeople,
            lens === null || kind === "department"
              ? (s) => s.primaryDepartment
              : (s) => lens.keyOf.get(s.cwid) ?? null,
            (k) => k ?? lens?.emptyLabel ?? LENS_EMPTY_LABEL[kind],
          )
    ).sort(
      kind === "program"
        ? // Class year, earliest first; no class year last.
          (a, b) =>
            Number(a.key === null) - Number(b.key === null) || a.label.localeCompare(b.label)
        : lens !== null
          ? (a, b) =>
              without(b) - without(a) || b.people - a.people || a.label.localeCompare(b.label)
          : (a, b) =>
              nihNoOrcid(b) - nihNoOrcid(a) ||
              b.people - a.people ||
              a.label.localeCompare(b.label),
    );
    return {
      selected: count(deptPeople, wcm),
      deptPeople,
      byRole,
      byDept,
    };
  };
  const rest = (people: ScholarRow[], selected: SelectionCounts) => ({
    selected,
    people,
    sources: inferenceSourceCounts(liveCandidates, new Set(people.map((s) => s.cwid))),
    ...(lens === null
      ? {}
      : {
          urgent: lens.urgent?.group ?? null,
          missing: people
            .filter((s) => !heldOrcid.has(s.cwid))
            .map(({ cwid }) => ({
              cwid,
              urgent: lens.urgent?.cwids.has(cwid) ?? false,
              review: lens.suggestions.has(cwid),
              tier: tiers.get(cwid) ?? "none",
              ...evidenceOf(cwid),
            })),
        }),
    ...(elsewhere && elsewhere.length > 0
      ? { elsewhere: { people: elsewhere.length, orcid: heldElsewhere } }
      : {}),
    ...(impact === null
      ? {}
      : {
          impact: {
            refreshedAt: impact.refreshedAt,
            rows: selected.waitingRows ?? 0,
            people: selected.waitingPeople ?? 0,
          },
        }),
  });

  if (params.campus === "all") {
    const isIthaca = (s: ScholarRow) => s.campus === "ithaca";
    const parts = (["wcm", "ithaca"] as const).map((campus) => ({
      campus,
      label: CAMPUS_LABELS[campus],
      ...foldCampus(
        campus,
        scholars.filter((s) => isIthaca(s) === (campus === "ithaca")),
        true,
      ),
    }));
    const people = parts.flatMap((p) => p.deptPeople);
    return {
      params,
      byRole: parts.flatMap((p) => p.byRole),
      // One list across campuses: the outreach column is WCM-only, so people desc.
      byDept: parts
        .flatMap((p) => p.byDept)
        .sort(
          (a, b) =>
            b.people - a.people ||
            a.label.localeCompare(b.label) ||
            Number(a.campus === "ithaca") - Number(b.campus === "ithaca"),
        ),
      campuses: parts.map(({ campus, label, selected }) => ({ campus, label, selected })),
      // Counted over both campuses at once, not summed: an iD held on both counts once.
      ...rest(people, count(people)),
    };
  }

  const one = foldCampus(params.campus === "ithaca" ? "ithaca" : "wcm", scholars, false);
  return {
    params,
    byRole: one.byRole,
    byDept: one.byDept,
    ...rest(one.deptPeople, one.selected),
  };
}

export type OrcidCoverageClient = Pick<
  PrismaClient,
  | "scholar"
  | "grant"
  | "personNihProfile"
  | "orcidCandidate"
  | "orcidDismissal"
  | "orcidOpenAuthorship"
  | "division"
  | "divisionMembership"
  | "centerMembership"
  // The unit lens's reads: program class years and the ORCID queue's open suggestions.
  | "studentPhdProgram"
  | "orcidCandidateEvidence"
  | "orcidPairSeen"
  | "publicationAuthor"
  | "unitAdmin"
>;

/** The open-row counts, and every iD confirmed in Scholars (any campus, any
 *  status: the counted population is one campus's active people, but an iD
 *  confirmed on any row is waiting on nobody). The second read happens only when
 *  there are counts to show. Garnish on this page: a failed read (the table not
 *  yet migrated, say) hides the tile and columns, it does not blank the coverage. */
async function readOpenAuthorship(
  db: OrcidCoverageClient,
): Promise<{ rows: OpenAuthorshipRow[]; confirmed: string[] }> {
  try {
    const rows = await db.orcidOpenAuthorship.findMany({
      select: { orcid: true, openRows: true, refreshedAt: true },
    });
    if (rows.length === 0) return { rows, confirmed: [] };
    const confirmed = await db.scholar.findMany({
      where: { deletedAt: null, orcid: { not: null }, orcidConfirmedAt: { not: null } },
      select: { orcid: true },
    });
    return { rows, confirmed: confirmed.flatMap((s) => (s.orcid === null ? [] : [s.orcid])) };
  } catch (err) {
    console.warn(
      JSON.stringify({
        event: "orcid_coverage_open_authorship_read_failed",
        error: err instanceof Error ? err.message : String(err),
      }),
    );
    return { rows: [], confirmed: [] };
  }
}

export async function loadOrcidCoverage(
  db: OrcidCoverageClient,
  params: OrcidCoverageParams,
  /** Unit mode: only the people the Profiles roster lists for this scope. */
  scope: DataQualityScope = { all: true },
  /** The page's lens (`orcidUnitLens`). Absent (the CSVs) = the department table alone. */
  lens?: OrcidUnitLens,
  /** The units the table lists, with their labels: `unit`'s, or the departments /
   *  divisions of those lenses. */
  units: readonly { value: string; label: string }[] = [],
  /** `students`: the urgent group is the next class. `compare`: count the rest of WCM. */
  { students = false, compare = false }: { students?: boolean; compare?: boolean } = {},
): Promise<OrcidCoverage> {
  // The WCM view reads Cornell Ithaca rows only when the unit selection (or the
  // viewer's scope) is the Cornell University institution, and marks them.
  const ithacaUnit = params.campus === undefined && asksForIthaca(scope, params.units);
  // Lens inputs: only what the lens in use groups on.
  const fundingWhere = fundingScholarWhere(params.nih);
  // `role` has no second table; its counts are the department lens's.
  const kind = lens === undefined ? null : lens === "role" ? "department" : lens;
  const byClass = students || kind === "program";
  const grouped = units.length > 0 && (kind === "unit" || kind === "division" || kind === "department");
  /** One college picked: its rows are Cornell departments (by name; they have no code). */
  const oneCollege =
    kind === "college" && params.units.length === 1 && params.units[0].startsWith("college:");
  const [readScholars, nih, era, candidates, dismissals, unitRows, openAuthorship, lensReads, fundedRows, nihNow] = await Promise.all([
    // Same population the Identity ETL writes to (`etl/identity/index.ts`),
    // narrowed to status=active like every other console aggregate.
    db.scholar.findMany({
      where:
        params.campus === "ithaca"
          ? { deletedAt: null, campus: "ithaca", status: "external" }
          : params.campus === "all"
            ? {
                deletedAt: null,
                OR: [{ status: "active" }, { campus: "ithaca", status: "external" }],
              }
            : ithacaUnit
              ? { deletedAt: null, ...COUNTED_STATUS_WHERE }
              : { deletedAt: null, status: "active" },
      select: {
        cwid: true,
        roleCategory: true,
        primaryDepartment: true,
        orcid: true,
        orcidConfirmedAt: true,
        // Only the two-campus fold splits on it; the one-campus reads are unchanged.
        ...(params.campus === "all" || ithacaUnit ? { campus: true } : {}),
        ...(kind === null ? {} : { orcidConfirmMethod: true }),
        ...(kind === "division" || grouped ? { divCode: true } : {}),
        ...(grouped ? { deptCode: true, primaryOrgCode: true } : {}),
        ...(kind === "college" || grouped ? { collegeCode: true } : {}),
      },
    }),
    db.grant.groupBy({
      by: ["cwid", "role"],
      where: { nihIc: { not: null } },
    }),
    db.personNihProfile.findMany({ where: { isPreferred: true }, select: { cwid: true } }),
    db.orcidCandidate.findMany({
      select: {
        cwid: true,
        orcid: true,
        source: true,
        articlesAccepted: true,
        articlesRejected: true,
      },
    }),
    db.orcidDismissal.findMany({ select: { cwid: true, orcid: true } }),
    // The unit selection and the viewer's scope, resolved by the Profiles
    // roster's own rule (scope AND units), over the people counted here. The
    // type filter is a plain role_category IN, applied in the fold (the
    // person-type table must not see it).
    params.units.length > 0 || !scope.all
      ? resolveCandidateWhere({ scope, unitValues: params.units }, db).then((where) =>
          db.scholar.findMany({
            where: { AND: [where, COUNTED_STATUS_WHERE] },
            select: { cwid: true },
          }),
        )
      : Promise.resolve(null),
    readOpenAuthorship(db),
    kind === null
      ? null
      : Promise.all([
          loadBestOpenSuggestions(db),
          kind === "division" ? db.division.findMany({ select: { code: true, name: true } }) : [],
          byClass
            ? db.studentPhdProgram.findMany({
                where: { status: "student:active" },
                select: { cwid: true, expectedGradYear: true },
              })
            : [],
          kind === "center"
            ? loadCurrentCenterMemberships(db, lensCenterCodes(params.units, scope))
            : new Map<string, { programCode: string | null }>(),
          grouped ? loadLensGroups(db, units) : null,
        ]),
    fundingWhere === null
      ? null
      : db.scholar.findMany({
          where: { AND: [{ deletedAt: null }, COUNTED_STATUS_WHERE, fundingWhere] },
          select: { cwid: true },
        }),
    kind === null || byClass
      ? []
      : db.scholar.findMany({
          where: { AND: [{ deletedAt: null }, COUNTED_STATUS_WHERE, fundingScholarWhere("current")!] },
          select: { cwid: true },
        }),
  ]);
  // No Rank facet here: instructor / lecturer count as full-time faculty (Paul, 12-18).
  const allScholars = readScholars.map((s) => ({ ...s, roleCategory: foldRankType(s.roleCategory) }));
  const unitMatch = unitRows === null ? null : new Set(unitRows.map((r) => r.cwid));
  // Nothing outside the scope and the units reaches the fold, so no tile, table or
  // source count can be site-wide.
  const scholars =
    unitMatch === null
      ? allScholars
      : allScholars.filter((s) => unitMatch.has(s.cwid));
  const now = new Date();
  // (cwid, role) rows → one NihRow per cwid.
  const byCwid = new Map<string, NihRow>();
  for (const r of nih) {
    const cur = byCwid.get(r.cwid) ?? { cwid: r.cwid, pi: false };
    if ((PI_ROLES as readonly string[]).includes(r.role)) cur.pi = true;
    byCwid.set(r.cwid, cur);
  }
  let lensInput: OrcidLensInput | null = null;
  if (kind !== null && lensReads !== null) {
    const [suggestions, divisions, programs, centers, groupsOf] = lensReads;
    const inSelection = new Set(scholars.map((s) => s.cwid));
    const divName = new Map(divisions.map((d) => [d.code, d.name]));
    const gradYear = new Map(programs.map((p) => [p.cwid, p.expectedGradYear]));
    const yearOf = (s: ScholarRow) =>
      isEnrolledDoctoralStudent(s.roleCategory) ? (gradYear.get(s.cwid) ?? null) : null;
    const next = nextClassYear(scholars.flatMap((s) => yearOf(s) ?? []), now);
    const keyOf = new Map<string, string>();
    for (const s of scholars) {
      const year = yearOf(s);
      const k =
        kind === "division"
          ? s.divCode
            ? (divName.get(s.divCode) ?? s.divCode)
            : null
          : kind === "college"
            ? oneCollege
              ? s.primaryDepartment
              : s.collegeCode
                ? lensCollegeName(s.collegeCode)
                : // Its own row, named as the College filter names it, so it links to `college:NONE`.
                  s.campus === "ithaca"
                  ? NO_COLLEGE_LABEL
                  : null
            : kind === "program"
              ? // The people CSV's rule: an active program row, enrolled doctoral students only.
                year === null
                ? null
                : String(year)
              : kind === "center"
                ? (centers.get(s.cwid)?.programCode ?? null)
                : null;
      if (k !== null) keyOf.set(s.cwid, k);
    }
    lensInput = {
      kind,
      keyOf,
      ...(oneCollege ? { emptyLabel: LENS_EMPTY_LABEL.department } : {}),
      suggestions: new Set(suggestions.keys()),
      ...(groupsOf
        ? {
            groups: groupsOf(allScholars).map((g) => ({
              ...g,
              partial: [...g.cwids].some((c) => !inSelection.has(c)),
            })),
          }
        : {}),
      urgent: byClass
        ? next === null
          ? null
          : {
              group: { kind: "class", year: String(next) },
              cwids: new Set(scholars.filter((s) => yearOf(s) === next).map((s) => s.cwid)),
            }
        : kind === "college"
          ? null
          : { group: { kind: "nih" }, cwids: new Set(nihNow.map((s) => s.cwid)) },
      ...(compare && unitMatch !== null
        ? { elsewhere: allScholars.filter((s) => !unitMatch.has(s.cwid)) }
        : {}),
    };
  }
  // Settled from the selection before funding, so a funding choice never moves them.
  const { types, leftOut } = params.defaultTypes
    ? defaultCoverageTypes(scholars, unitMatch !== null)
    : { types: params.types, leftOut: [] };
  const settled: OrcidCoverageParams = { ...params, types };
  delete settled.defaultTypes;
  const coverage = buildOrcidCoverage(
    scholars,
    [...byCwid.values()],
    era.map((r) => r.cwid),
    settled,
    fundedRows === null ? null : new Set(fundedRows.map((r) => r.cwid)),
    candidates,
    dismissals,
    unitMatch,
    openAuthorshipImpact(openAuthorship.rows, now, openAuthorship.confirmed),
    lensInput,
  );
  const neverCounted =
    params.types.length === 0 && leavesOutGradStudents(lensInput?.kind, params.campus)
      ? scholars.filter((s) => s.roleCategory === "ithaca_student_grad").length
      : 0;
  return { ...coverage, leftOut, neverCounted };
}

/** How many names "Start with these" lists. */
export const START_WITH = 10;

const TIER_RANK: Record<OrcidTier, number> = { asserted: 0, strong: 0, weak: 1, none: 2 };

/** Strongest evidence first (the queue's tier, then sources agreeing on one iD, then
 *  accepted articles); the urgent group only breaks ties (Paul's call pending, 12-18). */
export function byEvidence(
  a: Pick<NonNullable<OrcidCoverage["missing"]>[number], "tier" | "sources" | "accepted" | "urgent">,
  b: typeof a,
): number {
  return (
    TIER_RANK[a.tier] - TIER_RANK[b.tier] ||
    b.sources - a.sources ||
    b.accepted - a.accepted ||
    Number(b.urgent) - Number(a.urgent)
  );
}

/** The first people to reach: strongest evidence first (`byEvidence`), then class
 *  year (students), then surname. */
export async function loadStartWith(
  db: Pick<PrismaClient, "scholar" | "studentPhdProgram">,
  data: Pick<OrcidCoverage, "missing" | "urgent">,
  byClass = false,
): Promise<
  {
    cwid: string;
    name: string;
    roleCategory: string | null;
    home: string | null;
    year: number | null;
    urgent: boolean;
    review: boolean;
    tier: OrcidTier;
    sources: number;
    accepted: number;
  }[]
> {
  const missing = data.missing ?? [];
  // ponytail: names read for the top 30 only; more than 30 tied at the cut breaks ties by read order.
  const pool = new Map([...missing].sort(byEvidence).slice(0, START_WITH * 3).map((m) => [m.cwid, m]));
  if (pool.size === 0) return [];
  const cwids = [...pool.keys()];
  const [people, years] = await Promise.all([
    db.scholar.findMany({
      where: { cwid: { in: cwids } },
      select: {
        cwid: true,
        preferredName: true,
        roleCategory: true,
        primaryDepartment: true,
        division: { select: { name: true } },
      },
    }),
    byClass
      ? db.studentPhdProgram.findMany({
          where: { cwid: { in: cwids }, status: "student:active" },
          select: { cwid: true, expectedGradYear: true },
        })
      : [],
  ]);
  const yearOf = new Map(years.map((y) => [y.cwid, y.expectedGradYear]));
  return people
    .map((p) => ({
      ...pool.get(p.cwid)!,
      name: p.preferredName,
      roleCategory: p.roleCategory,
      home: p.division?.name ?? p.primaryDepartment,
      year: isEnrolledDoctoralStudent(p.roleCategory) ? (yearOf.get(p.cwid) ?? null) : null,
    }))
    .sort(
      (a, b) =>
        byEvidence(a, b) ||
        (a.year ?? Infinity) - (b.year ?? Infinity) ||
        lastNameKey(a.name).localeCompare(lastNameKey(b.name)) ||
        a.name.localeCompare(b.name),
    )
    .slice(0, START_WITH);
}

export const CSV_HEADERS = [
  "Department",
  "People",
  "Asserted ORCID",
  "Confirmed ORCID",
  "Asserted %",
  "Inferred ORCID (strong)",
  "Inferred ORCID (weak)",
  "eRA account (inferred)",
  "Both",
  "Neither",
  "NIH-funded",
  "NIH-funded with asserted ORCID",
  "NIH-funded without asserted ORCID",
  "NIH-funded without asserted but strong inference",
  "NIH PI",
  "NIH PI without eRA account",
] as const;

/** The last CSV column, present only when open-row counts are shown on the page. */
export const CSV_WAITING_HEADER = "Open authorship rows waiting on ORCID confirmation";

/** The department table as CSV — aggregates only, no per-person rows. "Confirmed
 *  ORCID" is the confirmed-in-`/edit` subset of "Asserted ORCID". `campusColumn`
 *  (`campus=all`) leads with a Campus column, and leaves a Cornell Ithaca row's
 *  eRA and NIH cells blank: not tracked there, which is not the same as zero.
 *  `waitingColumn` (the page shows open-row counts) appends `CSV_WAITING_HEADER`;
 *  without it the CSV is exactly what it was before that column existed. */
export function orcidCoverageCsv(
  rows: CoverageRow[],
  campusColumn = false,
  waitingColumn = false,
): string {
  const cells = (r: CoverageRow) => {
    const wcmOnly = (n: number) => (campusColumn && r.campus === "ithaca" ? "" : n);
    return [
      r.label,
      r.people,
      r.orcid,
      r.confirmed,
      r.people === 0 ? "" : ((100 * r.orcid) / r.people).toFixed(1),
      r.strong,
      r.weak,
      wcmOnly(r.era),
      wcmOnly(r.both),
      wcmOnly(neither(r)),
      wcmOnly(r.nihPeople),
      wcmOnly(r.nihOrcid),
      wcmOnly(nihNoOrcid(r)),
      wcmOnly(r.nihStrong),
      wcmOnly(r.nihPi),
      wcmOnly(piNoEra(r)),
      ...(waitingColumn ? [r.waitingRows ?? 0] : []),
    ];
  };
  const headers = waitingColumn ? [...CSV_HEADERS, CSV_WAITING_HEADER] : CSV_HEADERS;
  return campusColumn
    ? toCsv(
        ["Campus", ...headers],
        rows.map((r) => [CAMPUS_LABELS[r.campus ?? "wcm"], ...cells(r)]),
      )
    : toCsv(headers, rows.map(cells));
}

/** The export's criteria block: every filter the table reflects, "All" when
 *  unset (the shared who-filter rows, `personFilterCriteria`). `labels` names
 *  each `unit` value (`unitLabels`); an unknown one prints raw. */
export function orcidCoverageCriteria(
  params: OrcidCoverageParams,
  generatedAt: Date,
  labels: ReadonlyMap<string, string> = new Map(),
  /** `OrcidCoverage.impact`: adds the open-row counts' date. Absent = no such row. */
  impact?: { refreshedAt: Date },
): [string, string][] {
  return [
    ["Report", "ORCID coverage by department"],
    ["Generated", generatedAt.toISOString()],
    ...personFilterCriteria({ types: params.types, unitValues: params.units }, labels, (t) => roleLabel(t)),
    ["Funding", FUNDING_FILTER_LABELS[params.nih]],
    ...(params.campus === "ithaca" ? [["Campus", "Cornell Ithaca"] as [string, string]] : []),
    ...(params.campus === "all"
      ? ([
          ["Campus", `Both: ${CAMPUS_LABELS.wcm} and ${CAMPUS_LABELS.ithaca}`],
          [
            "Campus note",
            "Unit and funding filters narrow Weill Cornell Medicine only; eRA and NIH columns are blank for Cornell Ithaca (not tracked)",
          ],
        ] as [string, string][])
      : []),
    ...(impact
      ? [["Open authorship rows as of", impact.refreshedAt.toISOString()] as [string, string]]
      : []),
  ];
}

/** The download: a two-column `Filter,Value` criteria block, ONE blank line,
 *  then the department table exactly as `orcidCoverageCsv` writes it. */
export function orcidCoverageExportCsv(
  rows: CoverageRow[],
  criteria: [string, string][],
  campusColumn = false,
  waitingColumn = false,
): string {
  return `${toCsv(["Filter", "Value"], criteria)}\r\n${orcidCoverageCsv(rows, campusColumn, waitingColumn)}`;
}

const FILENAME_SUMMARY_MAX = 60;
const FUNDING_SLUG: Record<FundingFilter, string> = {
  all: "",
  federal: "federal-award",
  current: "nih-current",
  ever: "nih-ever",
  any: "current-award",
  unfunded: "no-current-award",
  none: "no-nih",
};

/** `orcid-coverage-by-department-<filter summary>-<YYYY-MM-DD>.csv`. The
 *  summary (person types, units, NIH filter; "all" when none) is reduced to
 *  `[a-z0-9-]` and capped at 60 chars — safe inside the quoted
 *  Content-Disposition filename. */
export function orcidCoverageFilename(
  params: OrcidCoverageParams,
  generatedAt: Date,
  labels: ReadonlyMap<string, string> = new Map(),
): string {
  const parts = [
    ...params.types.map((t) => roleLabel(t)),
    ...params.units.map((u) => labels.get(u) ?? u),
    ...(params.nih === "all" ? [] : [FUNDING_SLUG[params.nih]]),
    ...(params.campus === "ithaca" ? ["cornell-ithaca"] : []),
    ...(params.campus === "all" ? ["both-campuses"] : []),
  ];
  const summary =
    parts
      .join("-")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .slice(0, FILENAME_SUMMARY_MAX)
      .replace(/^-+|-+$/g, "") || "all";
  return `orcid-coverage-by-department-${summary}-${generatedAt.toISOString().slice(0, 10)}.csv`;
}
