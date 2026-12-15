/**
 * `/edit/orcid-coverage` — what share of our people have an ORCID iD on file
 * in WCM Identity (and an eRA profile), by person type and by department, and
 * where the gaps are. NIH has required an ORCID iD linked to eRA Commons for
 * every SciENcv biosketch since May 2026; the department table sorted by
 * "NIH-funded without ORCID" is the outreach list.
 *
 * Standalone console page like `/edit/usage`, with its own gate (`canViewDashboard`:
 * the site-wide roles and every administrator of a unit that has people; not a
 * core-only admin, decision 2026-12-15), auth re-checked on every GET, aggregate
 * tables, two CSVs: the department table (aggregates) and one row per person the
 * table counts (`/edit/orcid-coverage/export/people`, capped at
 * `DATA_QUALITY_EXPORT_CAP`; over it the button gives way to a "Narrow the filters"
 * sentence).
 *
 * Access limits who a viewer can see (`loadOrcidCoverageScope`: everyone, or a
 * department / division / center / institution admin's own people). The selection
 * decides what the page shows: with the same units on screen, a superuser and the
 * unit's own administrator get the same tiles, breakdown and links. The one
 * exception is "How matching is performing" at the bottom (match sources and open
 * authorship rows), for the library (superusers) only.
 *
 * Order: filters, tiles, tables. Filters are one sticky bar of dropdowns
 * (`./filter-bar`): funding plus the shared who-filter facets (person type
 * / department-division / centers / institution, `type` + `unit` params,
 * `lib/edit/person-filter.ts`); each change navigates and the server recomputes.
 * Every number follows every filter, except that the person-type table always
 * lists every type. Each count of people in a tile opens that list in the Profiles
 * roster when one can equal it (`orcidCoverageRosterHref`).
 * Queue links (flag on + the viewer can open `/edit/orcid-queue`, the queue
 * page's own gate): a plain "Review suggested iDs" link under the intro, carrying
 * the page's `type` / `unit` filters (`orcidQueueFilterFromCoverage`), and a fourth
 * tile counting the people with a suggestion waiting (`countOrcidQueueWaiting`, the
 * queue's own predicate), left out under an NIH filter and on both campuses. The
 * count loads on its own: a failure logs and drops the tile, nothing else.
 * Coverage and facets load independently: no coverage → the "temporarily
 * unavailable" notice; no facets → the numbers still render (the URL's
 * filters still apply) and the bar becomes a one-line notice.
 * Campus (`?campus=`): absent = WCM; `ithaca` = Cornell Ithaca people (no eRA / NIH
 * columns or filters — nothing feeds them there); `all` = both, the tile groups
 * side by side (stacked on a phone), the person-type table under a heading row per
 * campus, a Campus column on the department table and in its CSV. A campus view and
 * a unit exclude each other.
 * No trend — there is no history table (a nightly snapshot row is the 10-line
 * ETL step if one is ever wanted).
 *
 * Unit lens (`orcidUnitLens`, units on screen): the department table becomes a
 * breakdown by what those units are (divisions, class years, center programs,
 * Cornell Ithaca colleges, or one row per unit for several; none for another
 * institution or a single division), with its own intro, default sort,
 * definitions and "Suggested iD waiting" column. The lens is read from the facets
 * before coverage loads (a facet failure = `department`).
 *
 * Client islands: `QueueIntro` (the "How we count" toggle), `./filter-bar`,
 * and `./coverage-tables` (Summary / All columns, department filter, sort and
 * the top-15 fold). Every number is computed here on the server.
 */
import { redirect } from "next/navigation";

import { ConsoleShell } from "@/components/edit/console-shell";
import { ForbiddenEditPage } from "@/components/edit/forbidden-edit-page";
import { QueueTerm as Definition } from "@/components/edit/queue-help";
import { QueueIntro } from "@/components/edit/queue-intro";
import Link from "next/link";

import {
  DATA_QUALITY_EXPORT_CAP,
  loadDataQualityFacets,
  type DataQualityFacets,
} from "@/lib/api/data-quality";
import { getEffectiveEditSession } from "@/lib/auth/effective-identity";
import { canViewDashboard, loadOrcidCoverageScope } from "@/lib/edit/dashboard-access";
import { FUNDING_FILTER_LABELS } from "@/lib/edit/funding-filter";
import { loadManageableUnits } from "@/lib/edit/manageable-units";
import {
  adminsPeopleUnit,
  isOrcidLibrarianQueueEnabled,
  isOrcidQueueTabVisible,
  orcidQueueHref,
  type OrcidQueueFilter,
  orcidQueueFilterFromCoverage,
} from "@/lib/edit/orcid-queue";
import { countOrcidQueueWaiting, orcidQueueScope } from "@/lib/edit/orcid-queue.server";
import type { DataQualityScope } from "@/lib/edit/data-quality";
import { db } from "@/lib/db";
import { logEditDenial } from "@/lib/edit/authz";
import { countPendingHonors, isHonorsQueueTabVisible } from "@/lib/edit/honor-queue";
import {
  type CoverageCounts,
  type InferenceSourceCounts,
  type OrcidCoverage,
  CAMPUS_LABELS,
  OPEN_AUTHORSHIP_MAX_AGE_HOURS,
  STRONG_MIN_ACCEPTED,
  SUGGEST_MIN_ACCEPTED,
  lensUnits,
  loadOrcidCoverage,
  orcidCoverageQuery,
  orcidCoverageRosterHref,
  orcidUnitLens,
  parseScopedOrcidCoverageParams,
  pct,
  unitInScope,
  type OrcidCoverageParams,
  type OrcidUnitLens,
} from "@/lib/edit/orcid-coverage";
import { orcidPeopleCapSentence } from "@/lib/edit/orcid-coverage-people";
import { STUDENT_PROGRAM_DEPT_NAMES } from "@/lib/non-academic-units";
import { unitLabels } from "@/lib/edit/person-filter";
import { ITHACA_ROLES } from "@/lib/eligibility";
import { formatRoleCategory } from "@/lib/role-display";
import { countPendingSlugRequests, isSlugRequestEnabled } from "@/lib/edit/slug-request";
import { cn } from "@/lib/utils";

import { CoverageTables } from "./coverage-tables";
import { CoverageFilterBar } from "./filter-bar";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "ORCID coverage — Scholars Console",
  robots: { index: false, follow: false },
};

/** The page's card surface — the same white, greige-edged panel as the mockups. */
const cardClass = "border-apollo-border-strong bg-apollo-surface rounded-[13px] border";

/** The headline: the people on screen under every filter, how many have an iD on
 *  file, how many confirmed it. Each count of people opens that list in the
 *  Profiles roster when one can equal it (`orcidCoverageRosterHref`). */
function SelectionTiles({
  c,
  who,
  hrefs,
  queue = null,
}: {
  c: Pick<CoverageCounts, "people" | "orcid" | "confirmed">;
  /** People with a suggestion waiting in the ORCID queue, and the queue under the same filters. */
  queue?: { count: number; href: string } | null;
  /** Whose people these are, as a sentence. */
  who: string;
  hrefs: { people: string | null; missing: string | null; unconfirmed: string | null };
}) {
  const card = cn(cardClass, "flex flex-col gap-2.5 px-[18px] py-4");
  const label = "text-muted-foreground text-xs font-medium tracking-[0.1em] uppercase";
  const big = "text-[32px] leading-none font-semibold tracking-[-0.01em] tabular-nums";
  const sub = "text-muted-foreground flex flex-col gap-0.5 text-[13px] tabular-nums";
  const count = (n: number, text: string, href: string | null, testId: string) =>
    href === null ? (
      <span data-testid={testId}>
        <span className="text-foreground font-medium">{n.toLocaleString()}</span> {text}
      </span>
    ) : (
      <Link href={href} className="text-apollo-slate hover:underline" data-testid={testId}>
        <span className="font-medium">{n.toLocaleString()}</span> {text}
      </Link>
    );
  return (
    <>
      <div className={card} data-testid="orcid-coverage-unit-people">
        <div className={label}>People</div>
        <span className={big}>{c.people.toLocaleString()}</span>
        <div className={sub}>
          <span>{who}</span>
          {hrefs.people === null ? null : (
            <Link
              href={hrefs.people}
              className="text-apollo-slate hover:underline"
              data-testid="orcid-coverage-unit-people-link"
            >
              Open these people in Profiles
            </Link>
          )}
        </div>
      </div>
      <div className={card} data-testid="orcid-coverage-unit-orcid">
        <div className={label}>With an ORCID iD</div>
        <span className={big}>{pct(c.orcid, c.people)}</span>
        <div className={sub}>
          <span>
            <span className="text-foreground font-medium">{c.orcid.toLocaleString()}</span> of{" "}
            {c.people.toLocaleString()} have an iD on file
          </span>
          {count(c.people - c.orcid, "without an iD", hrefs.missing, "orcid-coverage-unit-missing")}
        </div>
      </div>
      <div className={card} data-testid="orcid-coverage-unit-confirmed">
        <div className={label}>Confirmed</div>
        <span className={big}>{pct(c.confirmed, c.people)}</span>
        <div className={sub}>
          <span>
            <span className="text-foreground font-medium">{c.confirmed.toLocaleString()}</span> of{" "}
            {c.people.toLocaleString()} confirmed their iD here
          </span>
          {count(
            c.orcid - c.confirmed,
            "on file, not yet confirmed",
            hrefs.unconfirmed,
            "orcid-coverage-unit-unconfirmed",
          )}
        </div>
      </div>
      {queue === null ? null : (
        <div className={card} data-testid="orcid-coverage-unit-queue">
          <div className={label}>Suggested iDs waiting</div>
          <span className={big}>{queue.count.toLocaleString()}</span>
          <div className={sub}>
            <Link
              href={queue.href}
              className="text-apollo-slate hover:underline"
              data-testid="orcid-coverage-unit-queue-link"
            >
              <span className="font-medium">{queue.count.toLocaleString()}</span>{" "}
              {queue.count === 1 ? "person has" : "people have"} a suggestion to review
            </Link>
          </div>
        </div>
      )}
    </>
  );
}

/** The unit facets a scoped viewer may pick from: their own units. A division
 *  whose department is not theirs stands on its own (its label names the
 *  department). */
function scopeFacets(f: DataQualityFacets, scope: DataQualityScope): DataQualityFacets {
  const mine = (o: { value: string }) => unitInScope(o.value, scope);
  return {
    ...f,
    // The person types stay selectable, but their counts are site-wide: not shown.
    roleCategories: f.roleCategories.map((o) => ({ ...o, count: -1 })),
    departments: [
      ...f.departments.filter(mine).map((d) => ({ ...d, divisions: d.divisions.filter(mine) })),
      ...f.departments
        .filter((d) => !mine(d))
        .flatMap((d) => d.divisions.filter(mine))
        .map((d) => ({ ...d, divisions: [] })),
    ],
    centers: f.centers.filter(mine),
    institutions: f.institutions.filter(mine),
  };
}

/** `unit` values that are educational programs (`STUDENT_PROGRAM_DEPT_NAMES`
 *  and their divisions): students, grouped by program, never "departments". */
function programUnitValues(f: DataQualityFacets): Set<string> {
  return new Set(
    f.departments
      .filter((d) => STUDENT_PROGRAM_DEPT_NAMES.has(d.label))
      .flatMap((d) => [d.value, ...d.divisions.map((v) => v.value)]),
  );
}

/** The units on screen: the selection, else every unit the (scoped) facets offer. */
function shownUnits(params: OrcidCoverageParams, facets: DataQualityFacets | null): string[] {
  return params.units.length > 0 || !facets
    ? params.units
    : [
        ...facets.departments.flatMap((d) => [d, ...d.divisions]),
        ...facets.centers,
        ...facets.institutions,
      ].map((o) => o.value);
}

/** The units on screen as the lens reads them (`lensUnits`), labelled, from the full
 *  facets: a scoped viewer's own when none is picked. */
function unitsOnScreen(
  params: OrcidCoverageParams,
  all: DataQualityFacets,
  scope: DataQualityScope,
): { value: string; label: string }[] {
  const labels = unitLabels(all);
  return lensUnits(
    shownUnits(params, scope.all ? null : scopeFacets(all, scope)),
    programUnitValues(all),
    new Map(all.departments.flatMap((d) => d.divisions.map((v) => [v.value, d.value] as const))),
  ).map((value) => ({ value, label: labels.get(value) ?? value }));
}

/** How much curator review work is waiting on ORCID confirmations: open authorship
 *  rows carrying an iD the people on screen have not yet confirmed. */
function WaitingTile({
  rows,
  people,
  refreshedAt,
  scope,
  testId,
}: {
  rows: number;
  people: number;
  refreshedAt: Date;
  /** Who is counted, as a sentence. */
  scope: string;
  testId: string;
}) {
  return (
    <div className={cn(cardClass, "flex flex-col gap-2.5 px-[18px] py-4")} data-testid={testId}>
      <div className="text-muted-foreground text-xs font-medium tracking-[0.1em] uppercase">
        Open authorship rows waiting on an ORCID confirmation
      </div>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="text-[32px] leading-none font-semibold tracking-[-0.01em] tabular-nums">
          {rows.toLocaleString()}
        </span>
        <span className="text-muted-foreground text-sm">
          {rows === 1 ? "row" : "rows"} across{" "}
          <span className="text-foreground font-medium">{people.toLocaleString()}</span>{" "}
          {people === 1 ? "person" : "people"}
        </span>
      </div>
      <div className="text-muted-foreground flex flex-col gap-0.5 text-[13px]">
        <span>{scope}</span>
        <span>
          Publications awaiting review as of{" "}
          {refreshedAt.toLocaleDateString("en-US", {
            month: "short",
            day: "numeric",
            year: "numeric",
            timeZone: "America/New_York",
          })}
          .
        </span>
      </div>
    </div>
  );
}

function Definitions({ waiting, lens = null }: { waiting: boolean; lens?: OrcidUnitLens | null }) {
  return (
    <div className={cn(cardClass, "grid gap-x-8 gap-y-4 px-[22px] py-[18px] md:grid-cols-2")}>
      <Definition term="Asserted" swatch="bg-apollo-slate">
        Confirmed by the person (or someone editing for them) in this console, on file in WCM
        Identity, or entered by a Publication Manager administrator before that path was retired in
        April 2026. An iD the person removed counts nowhere.
      </Definition>
      <Definition term="Confirmed">
        The subset of asserted iDs confirmed by the person in this console.
      </Definition>
      <Definition term="Inferred, strong" swatch="bg-apollo-slate/45">
        Exactly one iD with strong support: a public WCM email on the registry record (orcid_email),{" "}
        {STRONG_MIN_ACCEPTED}+ shared works (orcid_works), the same iD on {STRONG_MIN_ACCEPTED}+ of the
        person&apos;s papers in Crossref (orcid_crossref), a record found by searching ORCID for the
        person&apos;s own DOIs that lists {STRONG_MIN_ACCEPTED}+ of them (orcid_doi_search), Publication Manager inference with{" "}
        {STRONG_MIN_ACCEPTED}+ accepted and no rejected articles, or both sources agreeing on the
        same iD. A rejected article vetoes an iD.
      </Definition>
      <Definition term="Inferred, weak" swatch="bg-apollo-slate/20">
        No single strong candidate: a name-only registry match, thin support, a contradiction, or
        two or more strong candidate iDs. Inferred iDs never appear on public profiles; they become
        the person&rsquo;s iD only when someone confirms one in this console.
      </Definition>
      <Definition term="&ldquo;Confirm your ORCID iD&rdquo;">
        The prompt in this console uses a lower bar than strong: {SUGGEST_MIN_ACCEPTED} accepted
        article at the person&rsquo;s own byline, none rejected, no competing iD. The person
        confirming it is the safeguard.
      </Definition>
      {lens === "college" ? null : (
        <>
          <Definition term="eRA account">
            Inferred from NIH RePORTER, where every listed PI necessarily holds one. RePORTER lists
            PIs only, so a Co-I or key person on someone else&rsquo;s award has an account we
            can&rsquo;t see. &ldquo;NIH PI, no eRA&rdquo; is a miss in our resolver, not in their
            account.
          </Definition>
          <Definition term="NIH-funded">
            Any NIH award on file for the person, whatever its dates. People add or confirm their iD
            in Scholars, under Identifiers &amp; profiles.
          </Definition>
        </>
      )}
      {lens === null ? null : (
        <Definition term="Suggested iD waiting">
          The ORCID queue holds a suggested iD for the person to confirm or dismiss, including a
          different iD for someone who already has one on file. Same count as the queue.
        </Definition>
      )}
      {lens === "program" ? (
        <Definition term="Class of">
          The student&rsquo;s expected graduation year in the program.
        </Definition>
      ) : null}
      {lens === "college" ? (
        <Definition term="College">The college on the person&rsquo;s Cornell record.</Definition>
      ) : null}
      {waiting ? (
        <Definition term="Open authorship rows waiting">
          Publications from Scopus or OpenAlex that are still awaiting review in Publication
          Manager, where the source lists an ORCID iD for the author and that iD is one we hold for
          the person but nobody has confirmed. Once the iD is confirmed, those rows can be settled
          quickly. A person whose iD is already confirmed counts zero. So does an iD that someone
          else has confirmed. Each row is counted once, even when two people hold its iD. Copied
          nightly; hidden when the copy is more than {OPEN_AUTHORSHIP_MAX_AGE_HOURS} hours old.
        </Definition>
      ) : null}
    </div>
  );
}

type SourceMethod = { key: string; rule: string; tier: "Strong" | "Weak"; n: number };

function SourceCard({
  title,
  cadence,
  description,
  alert,
  methods,
}: {
  title: string;
  cadence: string;
  description: string;
  /** A dated caveat on this source's numbers, e.g. an upstream row drop. */
  alert?: { head: string; text: string };
  methods: SourceMethod[];
}) {
  return (
    <div className={cn(cardClass, "overflow-hidden")} data-testid="orcid-coverage-source">
      <div className="flex flex-col gap-1 px-[18px] pt-3.5 pb-3">
        <div className="flex flex-wrap items-baseline gap-x-2.5">
          <h3 className="m-0 text-[15px] font-semibold">{title}</h3>
          <span className="text-muted-foreground text-[12.5px]">{cadence}</span>
        </div>
        <p className="text-muted-foreground m-0 text-[13px] leading-normal">{description}</p>
        {alert ? (
          <p
            className="bg-apollo-amber-tint m-0 mt-1.5 flex items-baseline gap-2 rounded-lg border-apollo-amber-tint-border border px-2.5 py-[7px] text-[13px]"
            data-testid="orcid-coverage-source-alert"
          >
            <span className="text-apollo-amber font-semibold whitespace-nowrap">{alert.head}</span>
            <span>{alert.text}</span>
          </p>
        ) : null}
      </div>
      {methods.map((m) => (
        <div
          key={`${m.key}-${m.tier}`}
          className="border-apollo-border grid grid-cols-[minmax(0,1fr)_64px_70px] items-start gap-3 border-t px-[18px] py-2.5"
        >
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="font-mono text-[12.5px] font-semibold">{m.key}</span>
            <span className="text-[13px] leading-[1.45] text-[color:var(--evidence-body)]">
              {m.rule}
            </span>
          </div>
          <span
            className={cn(
              "justify-self-start rounded-full px-2 py-px text-[11.5px] whitespace-nowrap",
              m.tier === "Strong"
                ? "bg-apollo-slate/20 text-apollo-slate"
                : "bg-apollo-slate/10 text-foreground",
            )}
          >
            {m.tier}
          </span>
          <span className="text-right text-sm font-medium tabular-nums">
            {m.n.toLocaleString()}
            <span className="text-muted-foreground block text-[11.5px] font-normal">people</span>
          </span>
        </div>
      ))}
    </div>
  );
}

/** Where the inferred tiers come from: the two pipelines that write
 *  `orcid_candidate`, and how many people each rule currently matches. */
function InferenceSources({ s }: { s: InferenceSourceCounts }) {
  return (
    <section className="flex flex-col gap-3" data-testid="orcid-coverage-sources">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 className="m-0 text-lg font-semibold">Where inferences come from</h2>
        <span className="text-muted-foreground text-[13px]">
          Both pipelines write to orcid_candidate; neither writes scholar.orcid. Each person gets
          one tier: asserted › strong › weak › none.
        </span>
      </div>
      <div className="grid items-start gap-3.5 lg:grid-cols-2">
        <SourceCard
          title="Publication Manager inference"
          cadence="Nightly · copied from ReCiter Publication Manager"
          description="PubMed author records often carry the author’s ORCID. For each WCM person, Publication Manager counts how many accepted and rejected articles carry a given iD at their byline; the nightly import copies those counts."
          // ponytail: static note on the 09-21 upstream refresh; delete once RPM's owner answers.
          alert={{
            head: "Sep 21",
            text: "Rows dropped from 12,553 to 7,303. Open question for Publication Manager’s owner.",
          }}
          methods={[
            {
              key: "rpm_inferred",
              rule: `${STRONG_MIN_ACCEPTED}+ accepted articles carry the iD and no rejected one`,
              tier: "Strong",
              n: s.rpmStrong,
            },
            {
              key: "rpm_inferred",
              rule: "Fewer accepted articles, or any rejected",
              tier: "Weak",
              n: s.rpmWeak,
            },
          ]}
        />
        <SourceCard
          title="ORCID registry sweep"
          cadence="Weekly · run by Scholars"
          description="Pulls every public ORCID record that mentions WCM by affiliation text, organization identifier, or a public WCM email, then matches each record to a scholar, strongest rule first. For people still unmatched, it reads the iDs publishers deposited in Crossref on their own papers, whatever their ORCID record lists. For people with no suggestion from any source, it searches ORCID for records that list their own DOIs."
          methods={[
            {
              key: "orcid_email",
              rule: "A public email on the record belongs to exactly one scholar",
              tier: "Strong",
              n: s.registryEmail,
            },
            {
              key: "orcid_works",
              rule: `Name and full first name agree, ${STRONG_MIN_ACCEPTED}+ shared PMIDs/DOIs, no other scholar shares as many`,
              tier: "Strong",
              n: s.registryWorks,
            },
            {
              key: "orcid_crossref",
              rule: `Not reached above: publishers deposited one iD on the person's own author slot in ${STRONG_MIN_ACCEPTED}+ of their papers (Crossref)`,
              tier: "Strong",
              n: s.registryCrossref,
            },
            {
              key: "orcid_doi_search",
              rule: `No suggestion from any source: a record found by searching ORCID for the person's own DOIs, name and full first name agree, it lists ${STRONG_MIN_ACCEPTED}+ of their papers`,
              tier: "Strong",
              n: s.registryDoiSearch,
            },
            {
              key: "orcid_name",
              rule: "Name match only, or weaker overlap. Kept as a near-miss",
              tier: "Weak",
              n: s.registryWeak,
            },
          ]}
        />
      </div>
      <p className="text-muted-foreground m-0 text-[12.5px] leading-normal">
        People per rule overlap: one person can match several, and still gets one tier. Rejected
        articles veto an iD: they usually mean it belongs to a homonym. An iD a Publication Manager
        administrator typed in (rpm_admin) counts as strong on its own until it is confirmed.
      </p>
    </section>
  );
}

/** "A, B or C" — selection criteria in a caption. */
const orList = (xs: string[]) =>
  xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} or ${xs[xs.length - 1]}`;

function Body({
  data,
  facets,
  ignoredLegacyDept,
  droppedUnit = false,
  view = null,
  rosterLinks,
  library,
  queueWaiting = null,
  queueHref = null,
}: {
  /** The ORCID queue under the page's filters; null = the viewer cannot open it. */
  queueHref?: string | null;
  /** The queue's waiting count and its link, null when not shown. */
  queueWaiting?: { count: number; href: string } | null;
  /** A scoped viewer's `unit` in the URL was not one of theirs. */
  droppedUnit?: boolean;
  data: OrcidCoverage;
  /** null = the facet load failed: numbers render, the filter panel does not. */
  facets: DataQualityFacets | null;
  ignoredLegacyDept: boolean;
  /** Set when units are on screen. `lens`: the department table's breakdown
   *  (`orcidUnitLens`); `oneRow`: there is nothing to break it down by; `own`: a
   *  scoped viewer's units (`facets` are then those units only). */
  view?: { lens: OrcidUnitLens; oneRow: boolean; own: boolean } | null;
  /** Whether Profiles shows this viewer the same people. */
  rosterLinks: boolean;
  /** The library's panel on how matching performs. */
  library: boolean;
}) {  const { params } = data;
  const ithaca = params.campus === "ithaca";
  const both = params.campus === "all";
  const typeLabels = new Map((facets?.roleCategories ?? []).map((o) => [o.value, o.label]));
  const units = facets ? unitLabels(facets) : new Map<string, string>();
  const roleLabel =
    params.types.length === 0
      ? "all person types"
      : orList(
          params.types.map(
            // The facet load is WCM's: a Cornell Ithaca type is named by its display label.
            (t) => typeLabels.get(t) ?? ((ithaca || both ? formatRoleCategory(t) : null) ?? t),
          ),
        );
  const RoleLabel = `${roleLabel[0].toUpperCase()}${roleLabel.slice(1)}`;
  const unitText =
    params.units.length > 0
      ? ` in ${orList(params.units.map((u) => units.get(u) ?? u))}`
      : view?.own
        ? " in your units"
        : "";
  const yourUnits = facets
    ? [...facets.departments, ...facets.centers, ...facets.institutions].map((o) => o.label)
    : [];
  const nihLabel = params.nih === "all" ? "" : ` · ${FUNDING_FILTER_LABELS[params.nih]}`;
  // On both campuses the funding filter narrows the WCM half only.
  const wcmOnlyNote =
    both && params.nih !== "all" ? ` The funding filter narrows ${CAMPUS_LABELS.wcm} only.` : "";
  const byPeople = ithaca || both || params.nih === "none" || params.nih === "unfunded";
  // A unit brought Cornell Ithaca rows into the WCM view (`inst:Cornell`): all
  // of them → no eRA / NIH columns; some → a Campus column, "—" in those cells.
  const ithacaRows = data.byRole.filter((r) => r.campus === "ithaca").length;
  const tableCampus =
    ithaca || both
      ? (params.campus as "ithaca" | "all")
      : ithacaRows === 0
        ? undefined
        : ithacaRows === data.byRole.length
          ? "ithaca"
          : "all";
  const { impact } = data;
  const lens = view?.lens;
  const who = `${params.types.length === 0 ? "Every person type" : RoleLabel}${unitText}${nihLabel}`;
  const listed = listedParams(params, lens);
  const roster = (orcid?: "missing" | "unconfirmed") =>
    rosterLinks ? orcidCoverageRosterHref(listed, orcid) : null;
  const deptCaption =
    lens === "program"
      ? `${RoleLabel}${unitText}${nihLabel}, by class year, earliest first.`
      : lens === "center" || lens === "college" || lens === "unit"
        ? `${RoleLabel}${unitText}${nihLabel}, sorted by people without an ORCID iD.`
        : `${RoleLabel}${unitText}${nihLabel}, ${
            byPeople
              ? "sorted by people."
              : "sorted by NIH-funded people without an asserted ORCID iD: the outreach list."
          }${wcmOnlyNote}`;
  const defaultSort =
    lens === "program"
      ? "name"
      : lens === "center" || lens === "college" || lens === "unit"
        ? "without"
        : byPeople
          ? "people"
          : "nihNo";
  return (
    <>
      {facets === null ? (
        <p
          className="text-muted-foreground m-0 text-xs"
          data-testid="orcid-coverage-filters-unavailable"
        >
          Filters are unavailable right now.
        </p>
      ) : (
        <CoverageFilterBar
          facets={facets}
          initial={params}
          scoped={view?.own ?? false}
          hideType={lens === "program"}
          hideNih={lens === "college"}
        />
      )}

      {ignoredLegacyDept && (
        <p className="text-muted-foreground m-0 text-xs" data-testid="orcid-coverage-legacy-dept">
          A department filter from an older link was ignored — pick it under Department.
        </p>
      )}

      {droppedUnit && (
        <p className="text-muted-foreground m-0 text-xs" data-testid="orcid-coverage-dropped-unit">
          That unit is not one you administer, so this shows your own units.
        </p>
      )}

      {both && data.campuses ? (
        <div className="grid gap-x-3.5 gap-y-6 md:grid-cols-2" data-testid="orcid-coverage-tiles">
          {data.campuses.map((c) => (
            <section
              key={c.campus}
              className="flex min-w-0 flex-col gap-3.5"
              aria-labelledby={`orcid-coverage-tiles-${c.campus}-heading`}
              data-testid={`orcid-coverage-tiles-${c.campus}`}
            >
              <h2
                id={`orcid-coverage-tiles-${c.campus}-heading`}
                className="m-0 text-[15px] font-semibold"
              >
                {c.label}
              </h2>
              <SelectionTiles
                c={c.selected}
                // The NIH filter narrows the WCM half only.
                who={`${params.types.length === 0 ? "Every person type" : RoleLabel}${c.campus === "ithaca" ? "" : nihLabel}.`}
                hrefs={{ people: null, missing: null, unconfirmed: null }}
              />
            </section>
          ))}
        </div>
      ) : (
        <div
          className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-3"
          data-testid="orcid-coverage-tiles"
        >
          <SelectionTiles
            c={data.selected}
            who={
              view?.own && params.units.length === 0 && yourUnits.length > 0
                ? `${who}: ${yourUnits.join(", ")}.`
                : `${who}.`
            }
            hrefs={{
              people: roster(),
              missing: roster("missing"),
              unconfirmed: roster("unconfirmed"),
            }}
            queue={queueWaiting}
          />
        </div>
      )}

      <CoverageTables
        byRole={data.byRole}
        byDept={data.byDept}
        roleCaption={
          both
            ? `Every person type${unitText}${nihLabel}, by campus.${wcmOnlyNote}`
            : `Every person type${unitText}${nihLabel}.`
        }
        deptCaption={deptCaption}
        deptScope={params.types.length === 0 ? "All person types" : `${RoleLabel} only`}
        downloadHref={`/edit/orcid-coverage/export${orcidCoverageQuery(params)}`}
        peopleHref={`/edit/orcid-coverage/export/people${orcidCoverageQuery(params)}`}
        {...(data.people.length > DATA_QUALITY_EXPORT_CAP
          ? { peopleCapNote: orcidPeopleCapSentence() }
          : {})}
        defaultSort={defaultSort}
        {...(tableCampus ? { campus: tableCampus } : {})}
        {...(both ? { campuses: data.campuses } : {})}
        {...(lens === "role" || view?.oneRow ? { hideDept: true } : {})}
        {...(lens === "college" ? { hideRole: true } : {})}
        {...(lens && lens !== "role"
          ? {
              lens,
              lensTotal: { key: null, label: "Total", ...data.selected },
              totalHrefs: {
                without: roster("missing"),
                suggested: queueHref,
              },
            }
          : {})}
      />

      {library ? (
        <details data-testid="orcid-coverage-matching">
          <summary className="w-fit cursor-pointer text-lg font-semibold">
            How matching is performing{" "}
            <span className="text-muted-foreground text-[13px] font-normal">(library only)</span>
          </summary>
          <div className="mt-3.5 flex flex-col gap-[26px]">
            {impact ? (
              <WaitingTile
                rows={impact.rows}
                people={impact.people}
                refreshedAt={impact.refreshedAt}
                scope={`${who}.${wcmOnlyNote}`}
                testId="orcid-coverage-waiting"
              />
            ) : null}
            <InferenceSources s={data.sources} />
          </div>
        </details>
      ) : null}
    </>
  );
}

/** The people on screen, as another page's filter: the college lens leaves Cornell
 *  Ithaca grad students out, so the lists it opens must too. */
function listedParams(params: OrcidCoverageParams, lens?: OrcidUnitLens | null): OrcidCoverageParams {
  return lens === "college" && params.types.length === 0
    ? { ...params, types: ITHACA_ROLES.filter((t) => t !== "ithaca_student_grad") }
    : params;
}

/** The queue page's own gate (flag, then `isOrcidQueueTabVisible` with the viewer's
 *  grants, read fresh): null = the viewer cannot open it. Otherwise `count` is the
 *  people with a suggestion waiting under `filter` (null = no count asked for, or
 *  it failed: logged, and only the tile goes). */
async function queueAccess(
  session: NonNullable<Awaited<ReturnType<typeof getEffectiveEditSession>>>,
  filter: OrcidQueueFilter | null,
): Promise<{ count: number | null } | null> {
  if (!isOrcidLibrarianQueueEnabled()) return null;
  const units = session.isSuperuser ? null : await loadManageableUnits(session.cwid, db.read);
  if (!isOrcidQueueTabVisible(session, units !== null && adminsPeopleUnit(units))) return null;
  if (filter === null) return { count: null };
  try {
    return {
      count: await countOrcidQueueWaiting(db.read, filter, orcidQueueScope(session, session.cwid)),
    };
  } catch (err) {
    console.error(
      JSON.stringify({
        event: "orcid_coverage_queue_count_failed",
        path: "/edit/orcid-coverage",
        error: err instanceof Error ? err.message : String(err),
      }),
    );
    return { count: null };
  }
}

export default async function EditOrcidCoveragePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await getEffectiveEditSession();
  if (!session) {
    redirect("/api/auth/saml/login?return=/edit/orcid-coverage");
  }
  if (!(await canViewDashboard(session, "orcid-coverage"))) {
    logEditDenial({
      actorCwid: session.cwid,
      targetCwid: "orcid-coverage",
      path: "/edit/orcid-coverage",
      reason: "not_superuser_or_unit_admin",
    });
    return (
      <ConsoleShell
        active="orcid-coverage"
        session={session}
        pendingSlugRequests={null}
        pendingHonors={null}
      >
        <ForbiddenEditPage session={session} />
      </ConsoleShell>
    );
  }

  // Subnav props mirror `/edit/usage`.
  const pendingSlugRequests =
    session.isSuperuser && isSlugRequestEnabled() ? await countPendingSlugRequests(db.read) : null;
  const pendingHonors = isHonorsQueueTabVisible(session) ? await countPendingHonors(db.read) : null;

  // Site-wide, or the viewer's own units: from the session, never the URL.
  const scope = await loadOrcidCoverageScope(session);
  const { ignoredLegacyDept, droppedUnit, ...params } = parseScopedOrcidCoverageParams(
    await searchParams,
    scope,
  );
  // Independent loads: a facet failure must not blank the numbers. Nothing here
  // is cached, so a degraded render never outlives this request.
  const unitsShown = !scope.all || params.units.length > 0;
  const facetsP = loadDataQualityFacets(db.read, {
    ithacaRoles: true,
    selection: { types: params.types, unitValues: params.units, scope },
  });
  // The lens decides what coverage reads, so it comes from the facets first. A
  // facet failure leaves the plain department table.
  const viewP: Promise<{
    lens: OrcidUnitLens;
    units: { value: string; label: string }[];
    allPrograms: boolean;
  } | null> = unitsShown
    ? facetsP.then(
        (f) => {
          const units = unitsOnScreen(params, f, scope);
          const programs = programUnitValues(f);
          const values = units.map((u) => u.value);
          return {
            lens: orcidUnitLens(values, programs),
            units,
            allPrograms: values.length > 0 && values.every((u) => programs.has(u)),
          };
        },
        () => ({ lens: "department" as const, units: [], allPrograms: false }),
      )
    : Promise.resolve(null);
  const queueFilterP = viewP.then((v) =>
    orcidQueueFilterFromCoverage(listedParams(params, v?.lens), unitsShown),
  );
  const [coverageR, facetsR, queueR] = await Promise.allSettled([
    viewP.then((v) =>
      v === null
        ? loadOrcidCoverage(db.read, params)
        : loadOrcidCoverage(db.read, params, scope, v.lens, v.units),
    ),
    facetsP,
    // One count cannot be split over two campuses.
    queueFilterP.then((f) => queueAccess(session, params.campus === "all" ? null : f)),
  ]);
  const view = await viewP;
  const lens = view?.lens ?? null;
  const logFailure = (event: string, err: unknown) =>
    console.error(
      JSON.stringify({
        event,
        path: "/edit/orcid-coverage",
        error: err instanceof Error ? err.message : String(err),
      }),
    );
  if (coverageR.status === "rejected") logFailure("orcid_coverage_read_failed", coverageR.reason);
  if (facetsR.status === "rejected") logFailure("orcid_coverage_facets_failed", facetsR.reason);
  if (queueR.status === "rejected") logFailure("orcid_coverage_queue_gate_failed", queueR.reason);
  // null = the viewer cannot open the queue (or the gate failed): no link, no tile.
  const queue = queueR.status === "fulfilled" ? queueR.value : null;
  const queueHref = orcidQueueHref("/edit/orcid-queue", await queueFilterP);
  const queueWaiting =
    queue && queue.count !== null ? { count: queue.count, href: queueHref } : null;
  const coverage = coverageR.status === "fulfilled" ? coverageR.value : null;
  const allFacets = facetsR.status === "fulfilled" ? facetsR.value : null;
  const facets = allFacets && !scope.all ? scopeFacets(allFacets, scope) : allFacets;
  // The intro's NIH sentence is for units that hold faculty awards.
  const noFacultyUnits =
    lens === "center" ||
    lens === "college" ||
    lens === "role" ||
    (lens === "unit" && view!.units.every((u) => !/^(dept|div):/.test(u.value)));

  return (
    <ConsoleShell
      active="orcid-coverage"
      session={session}
      pendingSlugRequests={pendingSlugRequests}
      pendingHonors={pendingHonors}
    >
      <div data-testid="orcid-coverage-page" className="flex flex-col gap-[26px]">
        <div className="flex flex-col gap-2.5">
          <h1 className="m-0 text-[30px] leading-tight font-semibold tracking-[-0.01em]">
            ORCID coverage
          </h1>
          <QueueIntro
            panelId="orcid-coverage-definitions"
            label="How we count"
            hideLabel="Hide how we count"
            toggleTestId="orcid-coverage-how-we-count"
            intro={
              view?.allPrograms ? (
                <>
                  How many students have an ORCID iD on file, and how many more we can match. NIH
                  requires an ORCID iD for anyone appointed on a training, fellowship or
                  career-development award (NOT-OD-19-109), so students without one are your list.
                </>
              ) : noFacultyUnits ? (
                <>
                  How many people have an ORCID iD on file, and how many more we can match.
                  {lens === "college" ? " College by college." : null}
                </>
              ) : (
                <>
                  How many people have an ORCID iD on file, and how many more we can infer. NIH
                  requires an ORCID iD linked to eRA Commons for every SciENcv biosketch, so
                  NIH-funded people without one are the outreach list.
                </>
              )
            }
          >
            <Definitions waiting={session.isSuperuser && coverage?.impact !== undefined} lens={lens} />
          </QueueIntro>
          {queue ? (
            <Link
              href={queueHref}
              className="text-apollo-slate w-fit text-sm hover:underline"
              data-testid="orcid-coverage-queue-link"
            >
              Review suggested iDs in the ORCID queue
            </Link>
          ) : null}
        </div>
        {coverage === null ? (
          <p className="text-muted-foreground m-0" data-testid="orcid-coverage-unavailable">
            Coverage data is temporarily unavailable. Please try again later or contact ITS Support
            if this persists.
          </p>
        ) : (
          <Body
            data={coverage}
            facets={facets}
            ignoredLegacyDept={ignoredLegacyDept}
            droppedUnit={droppedUnit}
            view={
              view && {
                lens: view.lens,
                // One division: its only row would repeat the tiles.
                oneRow: view.lens === "unit" && view.units.length === 1,
                own: !scope.all,
              }
            }
            // An ad hoc grantee sees everyone here, but not in Profiles.
            rosterLinks={!scope.all || session.isSuperuser || session.isCommsSteward}
            library={session.isSuperuser}
            queueWaiting={queueWaiting}
            queueHref={queue ? queueHref : null}
          />
        )}
      </div>
    </ConsoleShell>
  );
}
