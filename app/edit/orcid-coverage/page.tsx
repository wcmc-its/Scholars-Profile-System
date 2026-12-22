/**
 * `/edit/orcid-coverage` — one person's part of the organization: how many of their
 * people have an ORCID iD, how many still need one, and where the gaps are.
 *
 * Its own gate (`canViewDashboard`: the site-wide roles and every administrator of a
 * unit that has people; not a core-only admin, decision 2026-12-15), re-checked on
 * every GET. Access limits who a viewer can see (`loadOrcidCoverageScope`); the
 * selection decides what the page shows, so with the same units on screen a superuser
 * and the unit's own administrator get the same numbers, tables and links. Two
 * exceptions: "How matching is performing" is for the library (superusers), and the
 * comparison line is left out for institution administrators.
 *
 * Order: units on screen, filters, four numbers, by person type, by the group that
 * fits the selection (`orcidUnitLens`; only with two or more groups), ten names.
 * Every number follows every filter (`type`, `unit`, `nih`). "Have an iD", "Needs
 * asking" and "Suggestion to review" add up to everyone; the fourth, the urgent group,
 * overlaps them. A count links to Profiles or the ORCID queue only when that list has
 * the same number of people. This is not a second Profiles: ten names, no paging or
 * search.
 *
 * Nobody chose a person type → affiliated and emeritus faculty are left out
 * (`defaultCoverageTypes`), and the page says how many that is, with a link to
 * include them.
 *
 * Campus (`?campus=`): absent = WCM; `ithaca` = Cornell Ithaca, by college, no NIH
 * numbers (nothing feeds them there); `all` = both, the four numbers once per campus.
 * A campus view and a unit exclude each other.
 *
 * Coverage and facets load independently: no coverage → the "temporarily unavailable"
 * notice; no facets → the numbers still render and the bar becomes a one-line notice.
 * No trend: there is no history table.
 *
 * Client islands: `QueueIntro` (the "How we count" toggle) and `./filter-bar`.
 */
import { redirect } from "next/navigation";

import { ConsoleShell } from "@/components/edit/console-shell";
import { ForbiddenEditPage } from "@/components/edit/forbidden-edit-page";
import { QueueTerm as Definition } from "@/components/edit/queue-help";
import { QueueIntro } from "@/components/edit/queue-intro";
import Link from "next/link";

import {
  DATA_QUALITY_EXPORT_CAP,
  asksForIthaca,
  loadDataQualityFacets,
  type DataQualityFacets,
} from "@/lib/api/data-quality";
import { getEffectiveEditSession } from "@/lib/auth/effective-identity";
import { canViewDashboard, loadOrcidCoverageScope } from "@/lib/edit/dashboard-access";
import { loadManageableUnits } from "@/lib/edit/manageable-units";
import {
  adminsPeopleUnit,
  isOrcidLibrarianQueueEnabled,
  isOrcidQueueTabVisible,
  orcidQueueHref,
  orcidQueueFilterFromCoverage,
} from "@/lib/edit/orcid-queue";
import type { DataQualityScope } from "@/lib/edit/data-quality";
import { db } from "@/lib/db";
import { logEditDenial } from "@/lib/edit/authz";
import { countPendingHonors, isHonorsQueueTabVisible } from "@/lib/edit/honor-queue";
import {
  type CoverageRow,
  type InferenceSourceCounts,
  type OrcidCoverage,
  type SelectionCounts,
  type UrgentGroup,
  CAMPUS_LABELS,
  whoThisCounts,
  OPEN_AUTHORSHIP_MAX_AGE_HOURS,
  STRONG_MIN_ACCEPTED,
  lensUnits,
  loadOrcidCoverage,
  loadStartWith,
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
import { PERSON_TYPE_ANY, unitLabels } from "@/lib/edit/person-filter";
import { ORCID_TAB_URL } from "@/lib/edit/request-a-change";
import { ITHACA_ROLES } from "@/lib/eligibility";
import { formatRoleCategory } from "@/lib/role-display";
import { countPendingSlugRequests, isSlugRequestEnabled } from "@/lib/edit/slug-request";
import { cn } from "@/lib/utils";

import {
  foldLeft,
  loadLeftPeople,
  type LeftCounts,
  type LeftCoverage,
} from "@/lib/edit/orcid-coverage-left";

import { Count, CoverageTable } from "./coverage-tables";
import { CoverageFilterBar } from "./filter-bar";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "ORCID coverage — Scholars Console",
  robots: { index: false, follow: false },
};

/** The page's card surface — the same white, greige-edged panel as the mockups. */
const cardClass = "border-apollo-border-strong bg-apollo-surface rounded-[13px] border";

const linkClass = "text-apollo-slate underline underline-offset-2";

/** The four numbers. The first three add up to everyone; the urgent group overlaps. */
function FourNumbers({
  c,
  urgent,
  elsewhere,
  hrefs,
}: {
  c: SelectionCounts;
  /** null = no urgent group for these people. */
  urgent: UrgentGroup | null;
  /** The rest of WCM under the same filters; absent = no comparison line. */
  elsewhere?: { people: number; orcid: number };
  hrefs: { people: string | null; ask: string | null; queue: string | null; urgent: string | null };
}) {
  const cell =
    "border-apollo-border flex flex-col gap-0.5 border-r border-b px-5 py-4 -mr-px -mb-px";
  const big = "text-[32px] leading-[1.15] font-semibold tabular-nums";
  const sub = "text-muted-foreground text-[13.5px]";
  const review = c.review ?? 0;
  const alsoQueued = (c.suggested ?? 0) - review;
  return (
    <div
      className={cn(
        cardClass,
        "grid overflow-hidden sm:grid-cols-2",
        urgent ? "lg:grid-cols-4" : "lg:grid-cols-3",
      )}
    >
      <div className={cell} data-testid="orcid-coverage-have">
        <span className={big}>{pct(c.orcid, c.people)}</span>
        <b className="font-semibold">Have an iD</b>
        <span className={sub}>
          {c.orcid.toLocaleString()} of <Count n={c.people} href={hrefs.people} />{" "}
          {c.people === 1 ? "person" : "people"}
        </span>
        {elsewhere ? (
          <span className={sub} data-testid="orcid-coverage-elsewhere">
            Rest of Weill Cornell Medicine, same filters: {pct(elsewhere.orcid, elsewhere.people)}
          </span>
        ) : null}
      </div>
      <div className={cell} data-testid="orcid-coverage-ask">
        <span className={big}>{(c.ask ?? 0).toLocaleString()}</span>
        <b className="font-semibold">Needs asking</b>
        <span className={sub}>No iD, and we found no match</span>
        {hrefs.ask && c.ask ? (
          <Link href={hrefs.ask} className={cn(linkClass, "text-[13.5px]")}>
            See them in Profiles
          </Link>
        ) : null}
      </div>
      <div className={cell} data-testid="orcid-coverage-review">
        <span className={big}>{review.toLocaleString()}</span>
        <b className="font-semibold">Suggestion to review</b>
        <span className={sub}>No iD, but we found a likely one</span>
        {hrefs.queue && review + alsoQueued > 0 ? (
          <Link
            href={hrefs.queue}
            className={cn(linkClass, "text-[13.5px]")}
            data-testid="orcid-coverage-queue-link"
          >
            {alsoQueued === 0
              ? "Review in the queue"
              : `Review ${(review + alsoQueued).toLocaleString()} in the queue`}
          </Link>
        ) : null}
        {hrefs.queue && alsoQueued > 0 ? (
          <span className={sub} data-testid="orcid-coverage-also-queued">
            {alsoQueued.toLocaleString()} of them already{" "}
            {alsoQueued === 1 ? "has" : "have"} an iD, with another suggested
          </span>
        ) : null}
      </div>
      {urgent ? (
        <div className={cell} data-testid="orcid-coverage-urgent">
          <span className={big}>{(c.urgent ?? 0).toLocaleString()}</span>
          <b className="font-semibold">
            {urgent.kind === "nih" ? "Current NIH award, no iD" : `Class of ${urgent.year}, no iD`}
          </b>
          <span className={sub}>
            {urgent.kind === "nih" ? "The most urgent to reach" : "The next class to graduate"}
          </span>
          {hrefs.urgent && c.urgent ? (
            <Link href={hrefs.urgent} className={cn(linkClass, "text-[13.5px]")}>
              {urgent.kind === "nih" ? "See them in Profiles" : "First in the list below"}
            </Link>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** "4,896 affiliated faculty, 824 Cornell Ithaca emeritus and 177 faculty emeritus".
 *  A type's label is lowercased mid-sentence unless it starts with a name. Pure. */
export function leftOutSentence(out: { label: string; people: number }[]): string {
  const parts = out.map(
    (o) =>
      `${o.people.toLocaleString()} ${/^(Cornell|[A-Z]{2})/.test(o.label) ? o.label : o.label.toLowerCase()}`,
  );
  return parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

/** Status "Left since 2020": people who left, counted apart from every number above
 *  (Paul, 12-18, decision 4). `left` null = the read failed. */
function LeftBand({
  left,
  funding,
  queueHref,
}: {
  left: LeftCoverage | null;
  funding: boolean;
  queueHref: string | null;
}) {
  const n = (x: number) => (
    <b className="mr-1 text-[22px] font-semibold tabular-nums">{x.toLocaleString()}</b>
  );
  return (
    <section
      className="border-apollo-border-strong bg-apollo-page flex flex-col gap-2 rounded-[13px] border border-dashed px-5 py-3.5"
      data-testid="orcid-coverage-left"
    >
      <h2 className="m-0 text-[15px] font-semibold">
        People who left since 2020: not in the percentages above
      </h2>
      {left === null ? (
        <p className="text-muted-foreground m-0 text-[13.5px]">
          Counts of people who left are unavailable right now.
        </p>
      ) : (
        <>
          <p className="m-0 flex flex-wrap items-baseline gap-x-8 gap-y-1 text-[14px]">
            <span>
              {n(left.people)}
              left
            </span>
            <span>
              {n(left.orcid)}
              have an iD on file
            </span>
            <span>
              {n(left.review)}
              {queueHref && left.review > 0 ? (
                <Link href={queueHref} className={linkClass}>
                  suggestions to review in Former and alumni
                </Link>
              ) : (
                "suggestions to review"
              )}
            </span>
            <span>
              {n(left.people - left.orcid - left.review)}
              no iD and no match
            </span>
          </p>
          <p className="text-muted-foreground m-0 text-[13px]">
            Counted by their last WCM appointment: its person type, department and division.
            {funding ? " Funding does not narrow them." : ""} Centers and institutions keep no
            record of who left.
          </p>
        </>
      )}
    </section>
  );
}

type Start = Awaited<ReturnType<typeof loadStartWith>>;

/** Up to ten names, strongest evidence first. Everyone else is a link away. */
function StartWith({
  people,
  urgent,
  missing,
  allHref,
  canOpen,
}: {
  /** null = the names could not be read. */
  people: Start | null;
  urgent: UrgentGroup | null;
  /** Everyone on screen without an iD. */
  missing: number;
  allHref: string | null;
  /** Whether the viewer can open these people's pages. */
  canOpen: boolean;
}) {
  const byClass = people?.some((p) => p.year !== null) ?? false;
  const cols = ["Name", "Person type", byClass ? "Class of" : "Home unit", "Why", "Next step"];
  const shown = canOpen ? cols : cols.slice(0, 4);
  const td = "px-4 py-2.5 align-top";
  return (
    <section id="start" className="flex scroll-mt-40 flex-col gap-2.5" data-testid="orcid-coverage-start">
      <h2 className="m-0 text-lg font-semibold">Start with these</h2>
      {people === null ? (
        <p className="text-muted-foreground m-0 text-sm">Names are unavailable right now.</p>
      ) : people.length === 0 ? (
        <p className="text-muted-foreground m-0 text-sm">Everyone in this selection has an iD.</p>
      ) : (
        <div className={cn(cardClass, "overflow-x-auto")}>
          <table className="w-full min-w-[640px] border-collapse text-sm">
            <thead className="bg-apollo-surface-2">
              <tr>
                {shown.map((h) => (
                  <th
                    key={h}
                    scope="col"
                    className="text-muted-foreground px-4 py-2.5 text-left text-[13px] font-semibold"
                  >
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {people.map((p) => (
                <tr key={p.cwid} className="border-apollo-border border-t">
                  <th scope="row" className={cn(td, "text-left font-semibold")}>
                    {p.name}{" "}
                    <span className="text-muted-foreground font-mono text-[12.5px] font-normal">
                      {p.cwid}
                    </span>
                  </th>
                  <td className={td}>{formatRoleCategory(p.roleCategory) ?? "—"}</td>
                  <td className={td}>{(byClass ? p.year : p.home) ?? "—"}</td>
                  <td className={td}>
                    {[
                      p.tier === "strong" ? "Strong match" : p.tier === "weak" ? "Possible match" : null,
                      p.urgent && urgent?.kind === "nih"
                        ? "Current NIH award"
                        : p.urgent
                          ? "Next class to graduate"
                          : null,
                    ]
                      .filter(Boolean)
                      .join(" · ") || "No iD on file"}
                  </td>
                  {canOpen ? (
                    <td className={td}>
                      <Link
                        // A suggestion opens in the queue, evidence shown; `q` sends a
                        // viewer without queue rights to the ORCID tab instead.
                        href={
                          p.review
                            ? `/edit/orcid-queue?${new URLSearchParams({ q: p.cwid, lookup: p.cwid, open: p.cwid })}`
                            : ORCID_TAB_URL.replace("{cwid}", encodeURIComponent(p.cwid))
                        }
                        className={linkClass}
                        aria-label={`${p.review ? "Review suggestion" : "Add iD"} for ${p.name}`}
                      >
                        {p.review ? "Review suggestion" : "Add iD"}
                      </Link>
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {allHref && missing > 0 ? (
        <p className="m-0 text-sm">
          <Link href={allHref} className={linkClass} data-testid="orcid-coverage-see-all">
            See all {missing.toLocaleString()} without an iD in Profiles
          </Link>
        </p>
      ) : null}
    </section>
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
    colleges: f.colleges?.filter(mine),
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
function shownUnits(
  params: OrcidCoverageParams,
  facets: DataQualityFacets | null,
  collegeCodes: readonly string[] = [],
): string[] {
  return params.units.length > 0 || !facets
    ? params.units
    : [
        ...facets.departments.flatMap((d) => [d, ...d.divisions]),
        ...facets.centers,
        ...facets.institutions,
        // The colleges granted directly; a Cornell institution admin keeps the
        // institution's own view rather than one row per college.
        ...(facets.colleges ?? []).filter((c) => collegeCodes.includes(c.value.slice("college:".length))),
      ].map((o) => o.value);
}

/** The one department whose divisions are separate programs. */
const GRADUATE_SCHOOL = "Graduate School";

/** The units on screen as the lens reads them (`lensUnits`), labelled, from the full
 *  facets: a scoped viewer's own when none is picked. */
function unitsOnScreen(
  params: OrcidCoverageParams,
  all: DataQualityFacets,
  scope: DataQualityScope,
): { value: string; label: string }[] {
  const labels = unitLabels(all);
  return lensUnits(
    shownUnits(params, scope.all ? null : scopeFacets(all, scope), scope.all ? [] : (scope.collegeCodes ?? [])),
    programUnitValues(all),
    new Map(all.departments.flatMap((d) => d.divisions.map((v) => [v.value, d.value] as const))),
    new Set(all.departments.filter((d) => d.label === GRADUATE_SCHOOL).map((d) => d.value)),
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

function Definitions({ urgent, college }: { urgent: UrgentGroup | null; college: boolean }) {
  return (
    <div className={cn(cardClass, "grid gap-x-8 gap-y-4 px-[22px] py-[18px] md:grid-cols-2")}>
      <Definition term="Have an iD">
        An ORCID iD is on file: confirmed in this console, recorded by WCM Identity, or entered by a
        Publication Manager administrator before April 2026. An iD the person removed does not count.
      </Definition>
      <Definition term="Needs asking">
        No iD on file, and nothing in the ORCID queue for them. Someone has to ask.
      </Definition>
      <Definition term="Suggestion to review">
        No iD on file, but the ORCID queue holds a likely one. The queue can list more people than
        this, because it also has a different iD suggested for some who already have one.
      </Definition>
      {urgent?.kind === "nih" ? (
        <Definition term="Current NIH award">
          On an NIH award, in any role, that ends today or later. These people are also counted in
          one of the other numbers.
        </Definition>
      ) : null}
      {urgent?.kind === "class" ? (
        <Definition term="Class of">
          The student&rsquo;s expected graduation year. These students are also counted in one of the
          other numbers.
        </Definition>
      ) : null}
      {college ? (
        <Definition term="College">
          The college on the person&rsquo;s Cornell record. Graduate students are not counted here.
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

/** How the second table reads, per lens. */
const GROUP_TEXT: Record<OrcidUnitLens, { title: string; header: string }> = {
  division: { title: "By division", header: "Division" },
  department: { title: "By department", header: "Department" },
  program: { title: "By class year", header: "Class of" },
  center: { title: "By center program", header: "Center program" },
  college: { title: "By college", header: "College" },
  unit: { title: "By unit", header: "Unit" },
  role: { title: "", header: "" },
};

/** Units named under the title; more than this and the line gives their number. */
const NAMED_UNITS = 8;

function Body({
  data,
  chosen,
  facets,
  ignoredLegacyDept,
  droppedUnit,
  lens,
  unitsShown,
  own,
  ownUnits,
  start,
  rosterLinks,
  library,
  queue,
  leftAsked,
  left,
}: {
  data: OrcidCoverage;
  /** The URL's filters, before the default person types were settled. */
  chosen: OrcidCoverageParams;
  /** null = the facet load failed: numbers render, the filter bar does not. */
  facets: DataQualityFacets | null;
  ignoredLegacyDept: boolean;
  /** A scoped viewer's `unit` in the URL was not one of theirs. */
  droppedUnit: boolean;
  lens: OrcidUnitLens;
  /** Units are on screen, picked or administered. */
  unitsShown: boolean;
  /** A scoped viewer: `facets` are their own units only. */
  own: boolean;
  /** A scoped viewer's own units on screen, shown as chosen when none is picked. */
  ownUnits: string[];
  start: Start | null;
  /** Whether Profiles shows this viewer the same people. */
  rosterLinks: boolean;
  /** The library's panel on how matching performs. */
  library: boolean;
  /** Whether the viewer can open the ORCID queue. */
  queue: boolean;
  /** Status "Left since 2020" was asked for; `left` null then = the read failed. */
  leftAsked: boolean;
  left: LeftCoverage | null;
}) {
  const { params, impact, selected } = data;
  const both = params.campus === "all";
  const urgent = data.urgent ?? null;
  const listed = listedParams(params, lens);
  const roster = (p: OrcidCoverageParams, orcid?: "missing" | "ask") =>
    rosterLinks ? orcidCoverageRosterHref(p, orcid) : null;
  const queueHref = (p: OrcidCoverageParams) =>
    queue && !both
      ? orcidQueueHref(
          "/edit/orcid-queue",
          orcidQueueFilterFromCoverage(p, unitsShown || p.units.length > 0),
        )
      : null;
  /** A row's lists: the page's filters, narrowed to the row. */
  const rowHrefs = (narrow: (key: string) => Partial<OrcidCoverageParams> | null) => (r: CoverageRow) => {
    const to = r.key === null || r.partial ? null : narrow(r.key);
    if (to === null) return { ask: null, review: null };
    const p = { ...listed, ...to };
    return {
      ask: roster(p, "ask"),
      // The queue also lists people who hold an iD and have another suggested.
      review: r.suggested === r.review ? queueHref(p) : null,
    };
  };
  // Status "Left since 2020": a row's people who left. A center or institution keeps
  // no record of who left, so its row gets a dash, not a zero.
  const leftOf = left
    ? (r: CoverageRow): LeftCounts | null =>
        r.key !== null && /^(center|inst|college):/.test(r.key)
          ? null
          : (r.key !== null && left.byKey.get(r.key)) || { people: 0, orcid: 0, review: 0 }
    : undefined;
  // One row would only repeat the numbers above.
  const byType = data.byRole.length < 2 ? null : (
    <CoverageTable
      title="By person type"
      header="Person type"
      rows={data.byRole}
      {...(both && data.campuses
        ? {
            groups: data.campuses.map((c) => ({
              label: c.label,
              rows: data.byRole.filter((r) => r.campus === c.campus),
            })),
          }
        : {})}
      hrefs={rowHrefs((key) => ({ types: [key] }))}
      testId="orcid-coverage-by-role"
      left={leftOf}
    />
  );
  const perUnit = data.byDept.some(
    (r) => r.key !== null && /^(dept|div|center|inst|college):/.test(r.key),
  );
  // College rows are keyed by the college's name: link each to its `college:` unit.
  const collegeUnit = new Map((facets?.colleges ?? []).map((c) => [c.label, c.value]));
  // One college picked: its rows are Cornell departments.
  const groupText =
    lens === "college" && params.units.length === 1 && params.units[0].startsWith("college:")
      ? GROUP_TEXT.department
      : GROUP_TEXT[lens];
  const overlap = perUnit && data.byDept.reduce((n, r) => n + r.people, 0) > selected.people;
  // Both campuses: a department name they share is two rows.
  const groupRows = data.byDept.map((r) =>
    both && r.campus === "ithaca" ? { ...r, label: `${r.label} (Cornell Ithaca)` } : r,
  );
  const byGroup =
    lens === "role" || groupRows.length < 2 ? null : (
      <CoverageTable
        title={groupText.title}
        header={groupText.header}
        {...(overlap
          ? { note: "Someone in two of these counts in both, and once in the numbers above." }
          : {})}
        rows={groupRows}
        hrefs={rowHrefs((key) =>
          /^(dept|div|center|inst|college):/.test(key)
            ? { units: [key] }
            : collegeUnit.has(key)
              ? { units: [collegeUnit.get(key)!] }
              : null,
        )}
        testId="orcid-coverage-by-dept"
        left={lens === "department" || lens === "division" || lens === "unit" ? leftOf : undefined}
      />
    );
  const missing = selected.people - selected.orcid;
  return (
    <>
      <div className="flex flex-col gap-2.5">
        {facets === null ? (
          <p
            className="text-muted-foreground m-0 text-xs"
            data-testid="orcid-coverage-filters-unavailable"
          >
            Filters are unavailable right now.
          </p>
        ) : (
          <CoverageFilterBar
            // "Include them" is a link: remount, so the bar picks the change up.
            key={String(chosen.defaultTypes !== true && chosen.types.length === 0)}
            facets={facets}
            initial={{
              ...chosen,
              types:
                chosen.defaultTypes || chosen.types.length > 0 ? chosen.types : [PERSON_TYPE_ANY],
            }}
            scoped={own}
            ownUnits={ownUnits}
            hideType={lens === "program"}
            hideNih={lens === "college"}
          />
        )}
        {ignoredLegacyDept && (
          <p className="text-muted-foreground m-0 text-xs" data-testid="orcid-coverage-legacy-dept">
            A department filter from an older link was ignored. Pick it under Department.
          </p>
        )}
        {droppedUnit && (
          <p className="text-muted-foreground m-0 text-xs" data-testid="orcid-coverage-dropped-unit">
            That unit is not one you administer, so this shows your own units.
          </p>
        )}
      </div>

      <div className="flex flex-col gap-5" data-testid="orcid-coverage-numbers">
        {both && data.campuses ? (
          data.campuses.map((c) => (
            <section key={c.campus} className="flex flex-col gap-2.5">
              <h2 className="m-0 text-[15px] font-semibold">{c.label}</h2>
              <FourNumbers
                c={c.selected}
                urgent={c.campus === "ithaca" ? null : urgent}
                hrefs={{ people: null, ask: null, queue: null, urgent: null }}
              />
            </section>
          ))
        ) : (
          <FourNumbers
            c={selected}
            urgent={urgent}
            elsewhere={data.elsewhere}
            hrefs={{
              people: roster(listed),
              ask: roster(listed, "ask"),
              queue: queueHref(listed),
              // Every current NIH award passes every funding choice but the two "no award"
              // ones, where this number is zero and not linked.
              urgent:
                urgent?.kind === "class"
                  ? "#start"
                  : roster({ ...listed, nih: "current" }, "missing"),
            }}
          />
        )}
      </div>

      {leftAsked ? (
        <LeftBand
          left={left}
          funding={params.nih !== "all"}
          queueHref={queue ? "/edit/orcid-queue?tab=nis" : null}
        />
      ) : null}

      {unitsShown ? (
        <>
          {byType}
          {byGroup}
        </>
      ) : (
        <>
          {byGroup}
          {byType}
        </>
      )}

      <StartWith
        people={start}
        urgent={urgent}
        missing={missing}
        allHref={roster(listed, "missing")}
        canOpen={rosterLinks}
      />

      <div className="text-muted-foreground flex flex-col gap-2 text-[13.5px]">
        <p className="m-0 flex flex-wrap gap-x-5 gap-y-1">
          {data.people.length > DATA_QUALITY_EXPORT_CAP ? (
            <span data-testid="orcid-coverage-people-cap">{orcidPeopleCapSentence()}</span>
          ) : (
            <a
              href={`/edit/orcid-coverage/export/people${orcidCoverageQuery(params)}`}
              className={linkClass}
              data-testid="orcid-coverage-download-people"
            >
              Download people (CSV)
            </a>
          )}
          {lens === "department" ? (
            <a
              href={`/edit/orcid-coverage/export${orcidCoverageQuery(params)}`}
              className={linkClass}
              data-testid="orcid-coverage-download"
            >
              Download departments (CSV)
            </a>
          ) : null}
        </p>
        {lens === "college" ? null : (
          <p className="m-0" data-testid="orcid-coverage-era-note">
            An iD on file here does not show that it is linked to eRA Commons, which is what NIH
            checks.
          </p>
        )}
      </div>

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
                scope={`Scopus and OpenAlex publications awaiting review that carry an iD one of the people on screen holds but nobody has confirmed. Hidden when the nightly copy is more than ${OPEN_AUTHORSHIP_MAX_AGE_HOURS} hours old.`}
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
function listedParams(params: OrcidCoverageParams, lens: OrcidUnitLens): OrcidCoverageParams {
  if (lens !== "college") return params;
  const types = params.types.length > 0 ? params.types : [...ITHACA_ROLES];
  return { ...params, types: types.filter((t) => t !== "ithaca_student_grad") };
}

/** The queue page's own gate: flag, then `isOrcidQueueTabVisible` with the viewer's
 *  grants, read fresh. */
async function canOpenQueue(
  session: NonNullable<Awaited<ReturnType<typeof getEffectiveEditSession>>>,
): Promise<boolean> {
  if (!isOrcidLibrarianQueueEnabled()) return false;
  const units = session.isSuperuser ? null : await loadManageableUnits(session.cwid, db.read);
  return isOrcidQueueTabVisible(session, units !== null && adminsPeopleUnit(units));
}

/** What the page shows for the units on screen. */
type View = {
  lens: OrcidUnitLens;
  /** The units on screen, labelled. */
  shown: { value: string; label: string }[];
  /** The second table's rows, when they are units. */
  rows: { value: string; label: string }[];
  /** Every unit on screen is an educational program. */
  students: boolean;
};

function viewOf(
  params: OrcidCoverageParams,
  facets: DataQualityFacets,
  scope: DataQualityScope,
): View {
  if (scope.all && params.units.length === 0)
    return {
      lens: params.campus === "ithaca" ? "college" : "department",
      shown: [],
      // Both campuses: a Cornell Ithaca department is a name, not a unit.
      rows: params.campus === undefined ? facets.departments : [],
      students: false,
    };
  const shown = unitsOnScreen(params, facets, scope);
  const programs = programUnitValues(facets);
  const lens = orcidUnitLens(shown.map((u) => u.value), programs);
  return {
    lens,
    shown,
    rows:
      lens === "unit"
        ? shown
        : lens === "division"
          ? (facets.departments.find((d) => d.value === shown[0].value)?.divisions ?? [])
          : [],
    students: shown.length > 0 && shown.every((u) => programs.has(u.value)),
  };
}

function logFailure(event: string, err: unknown) {
  console.error(
    JSON.stringify({
      event,
      path: "/edit/orcid-coverage",
      error: err instanceof Error ? err.message : String(err),
    }),
  );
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
    // Person-type counts read exactly the population the total does: Cornell Ithaca
    // rows only when the view includes them (`loadOrcidCoverage`).
    ithacaRoles: params.campus !== undefined || asksForIthaca(scope, params.units),
    foldRankTypes: true,
    selection: { types: params.types, unitValues: params.units, scope },
  });
  // The view decides what coverage reads, so it comes from the facets first. A facet
  // failure leaves the plain department table.
  const viewP: Promise<View> = facetsP.then(
    (f) => viewOf(params, f, scope),
    () => ({ lens: "department", shown: [], rows: [], students: false }),
  );
  // Site-wide figures stay off an institution administrator's page, and off the same
  // institutions' page for anyone else.
  const compare =
    unitsShown &&
    (scope.all ||
      ((scope.institutionCodes ?? []).length === 0 && (scope.collegeCodes ?? []).length === 0)) &&
    !params.units.some((u) => u.startsWith("inst:") || u.startsWith("college:"));
  const [coverageR, facetsR, queueR, leftR] = await Promise.allSettled([
    viewP.then(async (v) => {
      const data = await loadOrcidCoverage(db.read, params, scope, v.lens, v.rows, {
        students: v.students,
        compare,
      });
      const start = await loadStartWith(db.read, data, v.students).catch((err: unknown) => {
        logFailure("orcid_coverage_names_failed", err);
        return null;
      });
      return { data, start };
    }),
    facetsP,
    canOpenQueue(session),
    params.left ? loadLeftPeople(db.read) : Promise.resolve(null),
  ]);
  const view = await viewP;
  if (leftR.status === "rejected") logFailure("orcid_coverage_left_failed", leftR.reason);
  if (coverageR.status === "rejected") logFailure("orcid_coverage_read_failed", coverageR.reason);
  if (facetsR.status === "rejected") logFailure("orcid_coverage_facets_failed", facetsR.reason);
  if (queueR.status === "rejected") logFailure("orcid_coverage_queue_gate_failed", queueR.reason);
  const coverage = coverageR.status === "fulfilled" ? coverageR.value : null;
  // Under the page's settled person types, units and the viewer's scope.
  const left =
    coverage && leftR.status === "fulfilled" && leftR.value
      ? foldLeft(leftR.value, { types: coverage.data.params.types, units: params.units, scope })
      : null;
  const allFacets = facetsR.status === "fulfilled" ? facetsR.value : null;
  const facets = allFacets && !scope.all ? scopeFacets(allFacets, scope) : allFacets;
  const where = !unitsShown
    ? null
    : view.shown.length === 0
      ? ["your units"]
      : view.shown.map((u) => u.label);
  const onScreen = coverage
    ? whoThisCounts({
        types: coverage.data.params.types,
        campus: params.campus,
        where,
        nih: params.nih,
        left: params.left === true,
      })
    : !unitsShown
    ? params.campus === "all"
      ? `${CAMPUS_LABELS.wcm} and ${CAMPUS_LABELS.ithaca}`
      : `Everyone at ${CAMPUS_LABELS[params.campus ?? "wcm"]}`
    : view.shown.length === 0
      ? "Your units"
      : view.shown.length > NAMED_UNITS
        ? `${view.shown.length} units`
        : view.shown.map((u) => u.label).join(", ");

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
          <p className="m-0 font-semibold" data-testid="orcid-coverage-scope">
            {onScreen}
          </p>
          {coverage && ((coverage.data.leftOut?.length ?? 0) > 0 || coverage.data.neverCounted) ? (
            <p
              className="text-muted-foreground m-0 text-[13.5px]"
              data-testid="orcid-coverage-left-out"
            >
              {coverage.data.leftOut && coverage.data.leftOut.length > 0 ? (
                <>
                  Not counted: {leftOutSentence(coverage.data.leftOut)}.{" "}
                  <Link
                    href={`/edit/orcid-coverage${orcidCoverageQuery({ ...params, types: [], defaultTypes: undefined })}`}
                    className={linkClass}
                  >
                    Include them
                  </Link>
                  {coverage.data.neverCounted ? "." : null}
                </>
              ) : null}
              {coverage.data.neverCounted
                ? ` Cornell Ithaca graduate students (${coverage.data.neverCounted.toLocaleString()}) are never counted here.`
                : null}
            </p>
          ) : null}
          {scope.all ? null : (
            <p
              className="text-muted-foreground m-0 text-[13.5px]"
              data-testid="orcid-coverage-access"
            >
              This page shows only the units you administer.
            </p>
          )}
          <QueueIntro
            panelId="orcid-coverage-definitions"
            label="How we count"
            hideLabel="Hide how we count"
            toggleTestId="orcid-coverage-how-we-count"
            intro={
              view.students
                ? "NIH requires an ORCID iD for anyone appointed on a training, fellowship or career-development award (NOT-OD-19-109)."
                : view.lens === "college"
                  ? "Who has an ORCID iD on file, and who still needs one."
                  : "NIH requires an ORCID iD, linked to eRA Commons, for every SciENcv biosketch."
            }
          >
            <Definitions urgent={coverage?.data.urgent ?? null} college={view.lens === "college"} />
          </QueueIntro>
        </div>
        {coverage === null ? (
          <p className="text-muted-foreground m-0" data-testid="orcid-coverage-unavailable">
            Coverage data is temporarily unavailable. Please try again later or contact ITS Support
            if this persists.
          </p>
        ) : (
          <Body
            data={coverage.data}
            chosen={params}
            facets={facets}
            ignoredLegacyDept={ignoredLegacyDept}
            droppedUnit={droppedUnit ?? false}
            lens={view.lens}
            unitsShown={unitsShown}
            own={!scope.all}
            ownUnits={scope.all ? [] : view.shown.map((u) => u.value)}
            start={coverage.start}
            // An ad hoc grantee sees everyone here, but not in Profiles.
            rosterLinks={!scope.all || session.isSuperuser || session.isCommsSteward}
            library={session.isSuperuser}
            queue={queueR.status === "fulfilled" && queueR.value}
            leftAsked={params.left === true}
            left={left}
          />
        )}
      </div>
    </ConsoleShell>
  );
}
