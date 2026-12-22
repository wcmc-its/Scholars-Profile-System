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
 * Status (`?status=`, `?since=`, `lib/edit/orcid-coverage-status.ts`): Current unless
 * someone ticks a former group. The four numbers and the other tables are always
 * current people; "By status" gives each group its own rate and no combined one.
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
import { formatRoleCategory } from "@/lib/role-display";
import { countPendingSlugRequests, isSlugRequestEnabled } from "@/lib/edit/slug-request";
import { cn } from "@/lib/utils";

import {
  type Status,
  DEFAULT_SINCE,
  FORMER_GROUPS,
  NO_ALUMNI_HERE,
  STATUS_LABELS,
  statusInView,
  statusSentence,
} from "@/lib/edit/orcid-coverage-status";
import {
  foldLeft,
  loadLeftPeople,
  searchedEarlyLeavers,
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

/** The queue's Former and alumni tab. */
const FORMER_QUEUE_HREF = "/edit/orcid-queue?tab=nis";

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

type StatusRow = LeftCounts & {
  label: string;
  /** The list its suggestions are in; null = plain number. */
  reviewHref: string | null;
};

/** One row per status, each with its own rate, and a total without one. */
function StatusTable({
  rows,
  notes,
}: {
  /** null = the people who left could not be read. */
  rows: StatusRow[] | null;
  notes: string[];
}) {
  const td = "px-4 py-2.5";
  const num = cn(td, "text-right whitespace-nowrap tabular-nums");
  const line = (r: LeftCounts, review: React.ReactNode, rate: string) => (
    <>
      <td className={num}>{r.people.toLocaleString()}</td>
      <td className={num}>{r.orcid.toLocaleString()}</td>
      <td className={num}>{rate}</td>
      <td className={num}>{review}</td>
      <td className={num}>{(r.people - r.orcid - r.review).toLocaleString()}</td>
    </>
  );
  const sum = (k: keyof LeftCounts) => (rows ?? []).reduce((n, r) => n + r[k], 0);
  const total = { people: sum("people"), orcid: sum("orcid"), review: sum("review") };
  return (
    <section className="flex flex-col gap-2.5" data-testid="orcid-coverage-by-status-section">
      <h2 className="m-0 text-lg font-semibold">By status</h2>
      {rows === null ? (
        <p className="text-muted-foreground m-0 text-sm">
          Counts of people who are no longer here are unavailable right now.
        </p>
      ) : (
        <div
          className={cn(cardClass, "overflow-x-auto")}
          tabIndex={0}
          role="region"
          aria-label="By status"
        >
          <table
            className="w-full min-w-[640px] border-collapse text-sm"
            data-testid="orcid-coverage-by-status"
          >
            <thead className="bg-apollo-surface-2">
              <tr>
                {["Status", "People", "Have an iD", "%", "Suggestion to review", "No match"].map(
                  (h, i) => (
                    <th
                      key={h}
                      scope="col"
                      className={cn(
                        "text-muted-foreground px-4 py-2.5 text-[13px] font-semibold",
                        i === 0 ? "text-left" : "text-right",
                      )}
                    >
                      {h}
                    </th>
                  ),
                )}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.label} className="border-apollo-border border-t">
                  <th scope="row" className={cn(td, "text-left font-normal")}>
                    {r.label}
                  </th>
                  {line(r, <Count n={r.review} href={r.reviewHref} />, pct(r.orcid, r.people))}
                </tr>
              ))}
              {rows.length > 1 ? (
                <tr className="border-apollo-border-strong border-t-2 font-semibold">
                  <th scope="row" className={cn(td, "text-left font-semibold")}>
                    All of these
                  </th>
                  {line(total, total.review.toLocaleString(), "")}
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      )}
      <div className="text-muted-foreground flex flex-col gap-1 text-[13px]">
        {notes.map((n) => (
          <p key={n} className="m-0">
            {n}
          </p>
        ))}
      </div>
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

function Definitions({
  urgent,
  college,
  former,
}: {
  urgent: UrgentGroup | null;
  college: boolean;
  /** People who are no longer here are counted too. */
  former: boolean;
}) {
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
          The college on the person&rsquo;s Cornell record.
        </Definition>
      ) : null}
      {former ? (
        <Definition term="Alumni and former people">
          People at Weill Cornell Medicine with no active profile and no current appointment, each
          counted once, by the most recent of their appointments and degrees. Alumni are PhD and MD
          graduates.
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
  status,
  since,
  noRecord,
  left,
  notSearched,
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
  /** What counts in this view (`statusInView`). */
  status: Status[];
  since: number;
  /** Why nobody who left can count in this view; null = they can. */
  noRecord: string | null;
  /** null = not read, or the read failed. */
  left: LeftCoverage | null;
  /** Employees who left before 2020 count, and no search has covered them yet. */
  notSearched: boolean;
}) {
  const { params, impact, selected } = data;
  const both = params.campus === "all";
  const urgent = data.urgent ?? null;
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
    const p = { ...params, ...to };
    return {
      ask: roster(p, "ask"),
      // The queue also lists people who hold an iD and have another suggested.
      review: r.suggested === r.review ? queueHref(p) : null,
    };
  };
  const current = status.includes("current");
  const former = FORMER_GROUPS.filter((g) => status.includes(g));
  // A unit row's former employees (alumni have no unit). A center, an institution and
  // Cornell Ithaca keep no record of who left: a dash, not a zero.
  const leftOf =
    left && former.some((g) => g !== "alumni")
      ? (r: CoverageRow): LeftCounts | null =>
          r.campus === "ithaca" || (r.key !== null && /^(center|inst|college):/.test(r.key))
            ? null
            : (r.key !== null &&
                (left.byKey.get(r.key) ??
                  left.byKey.get(`${lens === "division" ? "division" : "department"}=${r.key}`))) || {
                people: 0,
                orcid: 0,
                review: 0,
              }
      : undefined;
  const counts = (c: SelectionCounts): LeftCounts => ({
    people: c.people,
    orcid: c.orcid,
    review: c.review ?? 0,
  });
  const statusRows: StatusRow[] | null = left && [
    ...(!current
      ? []
      : both && data.campuses
        ? data.campuses.map((c) => ({
            label: `Current, ${c.label}`,
            ...counts(c.selected),
            reviewHref: null,
          }))
        : [
            {
              label: unitsShown ? "Current" : `Current, ${CAMPUS_LABELS.wcm}`,
              ...counts(selected),
              // The queue also lists people who hold an iD and have another suggested.
              reviewHref: selected.suggested === selected.review ? queueHref(params) : null,
            },
          ]),
    ...former.map((g) => ({
      label: STATUS_LABELS[g],
      ...left.groups[g],
      reviewHref: queue ? FORMER_QUEUE_HREF : null,
    })),
  ];
  const statusNotes = [
    ...(notSearched
      ? [
          "We have not looked for iDs of faculty, postdocs or staff who left before 2020, so these percentages read low.",
        ]
      : []),
    ...(former.includes("alumni")
      ? [
          `${since < 2018 ? "PhD graduates go back to 2011 and MD graduates to 2018. " : ""}MD graduates are only those with a research mentor on file.`,
        ]
      : []),
    ...((params.units.length > 0 ? params.units : ownUnits).some((u) => !/^(dept|div):/.test(u))
      ? [
          "Centers and institutions keep no record of who left, so former people are counted for departments and divisions only.",
        ]
      : []),
    ...(params.nih !== "all" ? ["Funding does not narrow people who are no longer here."] : []),
    ...(queue && left && former.some((g) => left.groups[g].review > 0)
      ? [
          "Suggestions for people who are no longer here are in the queue’s Former and alumni tab, which groups people differently, so its numbers do not match these.",
        ]
      : []),
    `${
      statusRows && statusRows.length > 1
        ? "No combined percentage: it would mostly reflect people who are no longer here. "
        : ""
    }Someone in two groups counts once, by the most recent.`,
  ];
  /** With former people on the page, the current-only parts say so. */
  const currentOnly = former.length > 0 ? ", current people" : "";
  // One row would only repeat the numbers above.
  const byType = data.byRole.length < 2 ? null : (
    <CoverageTable
      title={`By person type${currentOnly}`}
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
        since={since}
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
            statusCounts={{
              current: selected.people,
              ...(left
                ? Object.fromEntries(FORMER_GROUPS.map((g) => [g, left.groups[g].people]))
                : {}),
            }}
          />
        )}
        {ignoredLegacyDept && (
          <p className="text-muted-foreground m-0 text-xs" data-testid="orcid-coverage-legacy-dept">
            A department filter from an older link was ignored. Pick it under Department.
          </p>
        )}
        {FORMER_GROUPS.some((g) => chosen.status?.includes(g) && !status.includes(g)) && (
          <p className="text-muted-foreground m-0 text-xs" data-testid="orcid-coverage-status-dropped">
            {noRecord ?? NO_ALUMNI_HERE}
          </p>
        )}
        {droppedUnit && (
          <p className="text-muted-foreground m-0 text-xs" data-testid="orcid-coverage-dropped-unit">
            That unit is not one you administer, so this shows your own units.
          </p>
        )}
      </div>

      {current ? (
        <div className="flex flex-col gap-5" data-testid="orcid-coverage-numbers">
          {former.length > 0 && !both ? (
            <h2 className="m-0 -mb-2.5 text-[15px] font-semibold">Current people</h2>
          ) : null}
          {both && data.campuses ? (
            data.campuses.map((c) => (
              <section key={c.campus} className="flex flex-col gap-2.5">
                <h2 className="m-0 text-[15px] font-semibold">
                  {c.label}
                  {currentOnly}
                </h2>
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
                people: roster(params),
                ask: roster(params, "ask"),
                queue: queueHref(params),
                // Every current NIH award passes every funding choice but the two "no award"
                // ones, where this number is zero and not linked.
                urgent:
                  urgent?.kind === "class"
                    ? "#start"
                    : roster({ ...params, nih: "current" }, "missing"),
              }}
            />
          )}
        </div>
      ) : null}

      {former.length > 0 ? <StatusTable rows={statusRows} notes={statusNotes} /> : null}

      {current ? (
        <>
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
            allHref={roster(params, "missing")}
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
      ) : null}
    </>
  );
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
  // A scoped viewer's units, as the filter bar has them when none is picked.
  const own = scope.all
    ? undefined
    : [
        ...scope.unitCodes.map((c) => `dept:${c}`),
        ...scope.centerCodes.map((c) => `center:${c}`),
        ...(scope.institutionCodes ?? []).map((c) => `inst:${c}`),
        ...(scope.collegeCodes ?? []).map((c) => `college:${c}`),
      ];
  const { status, noRecord } = statusInView(params.status, {
    campus: params.campus,
    units: params.units,
    own,
  });
  const former = status.some((s) => s !== "current");
  const since = params.since ?? DEFAULT_SINCE;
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
    // Read whatever is ticked: the Status list shows each group's count.
    noRecord === null ? loadLeftPeople(db.read, since) : Promise.resolve(null),
  ]);
  const view = await viewP;
  if (leftR.status === "rejected") logFailure("orcid_coverage_left_failed", leftR.reason);
  if (coverageR.status === "rejected") logFailure("orcid_coverage_read_failed", coverageR.reason);
  if (facetsR.status === "rejected") logFailure("orcid_coverage_facets_failed", facetsR.reason);
  if (queueR.status === "rejected") logFailure("orcid_coverage_queue_gate_failed", queueR.reason);
  const coverage = coverageR.status === "fulfilled" ? coverageR.value : null;
  // Under the chosen person types, the units and the viewer's scope. Nobody chose a
  // type: affiliated and emeritus faculty count only where current ones do.
  const leftPeople = leftR.status === "fulfilled" ? leftR.value : null;
  // A failed check keeps the caution.
  const notSearched =
    leftPeople !== null &&
    since < DEFAULT_SINCE &&
    status.some((s) => s !== "current" && s !== "alumni") &&
    !(await searchedEarlyLeavers(db.read, leftPeople).catch((err: unknown) => {
      logFailure("orcid_coverage_searched_failed", err);
      return false;
    }));
  const left =
    coverage && leftR.status === "fulfilled" && leftR.value
      ? foldLeft(leftR.value, {
          since,
          types: params.defaultTypes ? null : params.types,
          affiliated: coverage.data.affiliatedByDefault === true,
          units: params.units,
          scope,
          picked: status,
        })
      : null;
  const allFacets = facetsR.status === "fulfilled" ? facetsR.value : null;
  const facets = allFacets && !scope.all ? scopeFacets(allFacets, scope) : allFacets;
  const where = !unitsShown
    ? null
    : view.shown.length === 0
      ? ["your units"]
      : view.shown.map((u) => u.label);
  const current = status.includes("current");
  const onScreen = coverage
    ? whoThisCounts({
        // The settled types are the current people's.
        types: current || !params.defaultTypes ? coverage.data.params.types : [],
        campus: params.campus,
        where,
        // Funding narrows current people only.
        nih: current ? params.nih : "all",
      }).replace(/^Everyone in/, current ? "$&" : "In")
    : !unitsShown
    ? params.campus === "all"
      ? `${CAMPUS_LABELS.wcm} and ${CAMPUS_LABELS.ithaca}`
      : `Everyone at ${CAMPUS_LABELS[params.campus ?? "wcm"]}`
    : view.shown.length === 0
      ? "Your units"
      : view.shown.length > NAMED_UNITS
        ? `${view.shown.length} units`
        : view.shown.map((u) => u.label).join(", ");
  /** Every iD in the ticked groups; null = a group could not be read. */
  const ids =
    !coverage || (former && !left)
      ? null
      : (current ? coverage.data.selected.orcid : 0) +
        FORMER_GROUPS.reduce(
          (n, g) => n + (status.includes(g) ? (left?.groups[g].orcid ?? 0) : 0),
          0,
        );
  const leftOut = [
    ...(current ? (coverage?.data.leftOut ?? []) : []),
    ...(status.includes("faculty") && left && left.affiliatedOut > 0
      ? [{ label: "Former affiliated and emeritus faculty", people: left.affiliatedOut }]
      : []),
  ];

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
          <p className="m-0 font-semibold" data-testid="orcid-coverage-status-line">
            {statusSentence(status, since, ids)}
          </p>
          {/* Only former groups, nothing narrowed: the line above says it all. */}
          {current || unitsShown || !params.defaultTypes ? (
            <p className="m-0" data-testid="orcid-coverage-scope">
              {onScreen}
            </p>
          ) : null}
          {leftOut.length > 0 ? (
            <p
              className="text-muted-foreground m-0 text-[13.5px]"
              data-testid="orcid-coverage-left-out"
            >
              Not counted: {leftOutSentence(leftOut)}.{" "}
              <Link
                href={`/edit/orcid-coverage${orcidCoverageQuery({ ...params, types: [], defaultTypes: undefined })}`}
                className={linkClass}
              >
                Include them
              </Link>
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
            <Definitions urgent={coverage?.data.urgent ?? null} college={view.lens === "college"} former={former} />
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
            status={status}
            since={since}
            noRecord={noRecord}
            left={left}
            notSearched={notSearched}
          />
        )}
      </div>
    </ConsoleShell>
  );
}
