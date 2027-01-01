/**
 * Report 30 — "Cancer clinical trials" (`lib/edit/cancer-clinical-trials-report.ts`).
 * Five tabs on `?view=`; a tab whose data is not loaded says so in one line.
 * Physicians shows only while REPORT_CANCER_TRIALS_PHYSICIANS is on. Server-rendered: every count is a link (`?open=`) to the list it
 * counts, shown under the tables.
 *
 * Not found while REPORT_CANCER_TRIALS is off, and for a "View as" session a
 * non-superuser started (`sensitiveDashboardsBlocked`, as the Research
 * security dashboard). Unit-gated (center, department, division); the frame
 * is the dynamic page's (`components/edit/reports/report-registry.ts`).
 */
import Link from "next/link";
import { notFound } from "next/navigation";

import { ReportCard, ReportDownload } from "@/components/edit/reports/report-ui";
import { StatTabs } from "@/components/edit/reports/stat-tabs";
import { OpenTrialsTab } from "@/components/edit/reports/cancer-open-trials-tab";
import { SummaryTab } from "@/components/edit/reports/cancer-trials-summary-tab";
import { AccrualTab } from "@/components/edit/reports/cancer-trials-accrual-tab";
import { PhysiciansTab } from "@/components/edit/reports/cancer-trials-physicians-tab";
import { ScholarHoverCard } from "@/components/edit/scholar-hover-card";
import { SCHOLAR_EXPORT_CAP } from "@/lib/api/export-scholars";
import { isCancerTrialsReportEnabled } from "@/lib/edit/cancer-center-reports";
import {
  CANCER_TRIALS_VIEWS,
  loadTrialOpenings,
  openingsOpenValue,
  openingsSelectionLabel,
  parseCancerClinicalTrialsParams,
  selectOpenings,
  summarizeOpenings,
  type CancerTrialsView,
  type OpenedTrial,
  type OpeningsSelection,
  type OpeningsSplitRow,
} from "@/lib/edit/cancer-clinical-trials-report";
import { loadOpenTrials, parseOpenTrialsParams } from "@/lib/edit/cancer-open-trials";
import { loadSummaryData, parseSummaryParams } from "@/lib/edit/cancer-trials-summary";
import {
  isCancerTrialsPhysiciansEnabled,
  loadAccrualData,
  parseAccrualParams,
  parsePhysiciansParams,
} from "@/lib/edit/cancer-trials-accrual";
import { phaseLabel, sponsorTypeLabel, trialStatusLabel } from "@/lib/edit/clinical-trials-report";
import type { ReportRender, UnitReportProps } from "@/components/edit/reports/report-registry";

const PANEL = "cancer-trials-panel";
const LIST = "cancer-trials-list";
const fmt = (v: number) => v.toLocaleString("en-US");


function toSearchParams(sp: UnitReportProps["searchParams"]): URLSearchParams {
  const out = new URLSearchParams();
  for (const [k, v] of Object.entries(sp)) {
    for (const x of Array.isArray(v) ? v : v === undefined ? [] : [v]) out.append(k, x);
  }
  return out;
}

/** A count that opens its list; a zero has no list, so it is plain text. */
function Count({ n, href, label }: { n: number; href: string; label: string }) {
  if (n === 0) return <span className="text-muted-foreground">0</span>;
  return (
    <Link href={href} prefetch={false} aria-label={`${label}: ${fmt(n)}`} className="underline-offset-2 hover:underline">
      {fmt(n)}
    </Link>
  );
}

function SplitTable({
  caption,
  rows,
  years,
  by,
  openHref,
  testId,
}: {
  caption: string;
  rows: readonly OpeningsSplitRow[];
  years: readonly number[];
  by: "sponsor" | "phase";
  openHref: (s: OpeningsSelection) => string;
  testId: string;
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm" data-testid={testId}>
        <caption className="mb-2 text-left text-sm font-semibold">{caption}</caption>
        <thead>
          <tr className="border-apollo-border text-muted-foreground border-b text-right">
            <th scope="col" className="py-1.5 pr-3 text-left font-medium">
              {by === "sponsor" ? "Sponsor type" : "Phase"}
            </th>
            {years.map((y) => (
              <th key={y} scope="col" className="px-2 py-1.5 font-medium tabular-nums">
                {y}
              </th>
            ))}
            <th scope="col" className="py-1.5 pl-2 font-medium">
              All
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className="border-apollo-border border-b text-right tabular-nums last:border-0">
              <th scope="row" className="py-1.5 pr-3 text-left font-normal">
                {r.label}
              </th>
              {years.map((y) => (
                <td key={y} className="px-2 py-1.5">
                  <Count
                    n={r.byYear[y] ?? 0}
                    href={openHref({ year: y, by, key: r.key })}
                    label={`${r.label}, ${y}`}
                  />
                </td>
              ))}
              <td className="py-1.5 pl-2 font-medium">
                <Count n={r.total} href={openHref({ year: "all", by, key: r.key })} label={`${r.label}, all years`} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function TrialList({ trials }: { trials: readonly OpenedTrial[] }) {
  return (
    <ul className="space-y-3 text-sm">
      {trials.map((t) => (
        <li key={t.protocolNumber} data-testid="cancer-trials-list-row">
          {t.nctNumber ? (
            <a
              href={`https://clinicaltrials.gov/study/${encodeURIComponent(t.nctNumber)}`}
              target="_blank"
              rel="noreferrer"
              className="hover:underline"
            >
              {t.title}
            </a>
          ) : (
            t.title
          )}
          <br />
          <span className="text-muted-foreground">
            {[
              t.protocolNumber,
              t.nctNumber,
              phaseLabel(t.phaseKey),
              t.sponsor ? `${t.sponsor} (${sponsorTypeLabel(t.sponsorType)})` : sponsorTypeLabel(t.sponsorType),
              trialStatusLabel(t.status),
              t.opened ? `opened ${t.opened}` : "no opening date on file",
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
          <br />
          <span className="text-muted-foreground">Principal Investigator: </span>
          {t.pis.map((p, i) => (
            <span key={p.cwid}>
              {i > 0 ? "; " : ""}
              <ScholarHoverCard cwid={p.cwid}>
                <span className="cursor-default underline decoration-dotted underline-offset-2">{p.name}</span>
              </ScholarHoverCard>
            </span>
          ))}
        </li>
      ))}
    </ul>
  );
}

export async function renderCancerClinicalTrialsReport({
  code,
  kind,
  ctx,
  session,
  searchParams,
  basePath,
}: UnitReportProps): Promise<ReportRender> {
  if (!isCancerTrialsReportEnabled() || session.sensitiveDashboardsBlocked === true) notFound();

  const sp = toSearchParams(searchParams);
  const { view, open } = parseCancerClinicalTrialsParams(sp);
  const physiciansOn = isCancerTrialsPhysiciansEnabled();
  if (view === "physicians" && !physiciansOn) notFound();
  const unitQuery = `center=${encodeURIComponent(code)}${kind === "center" ? "" : `&kind=${kind}`}`;
  const viewHref = (v: CancerTrialsView) => `${basePath}?${unitQuery}&view=${v}`;
  const openHref = (s: OpeningsSelection) =>
    `${viewHref("openings")}&open=${encodeURIComponent(openingsOpenValue(s))}#${LIST}`;

  const trials = view === "openings" ? await loadTrialOpenings(kind, code) : [];
  const summary = summarizeOpenings(trials);
  const years = summary.years.map((y) => y.year);
  const max = Math.max(1, ...summary.years.map((y) => y.count));
  const listed = open ? selectOpenings(trials, open) : [];
  const portfolio = view === "open-trials" ? await loadOpenTrials() : null;
  const summaryData = view === "summary" ? await loadSummaryData() : null;
  const accrualData = view === "accrual" || view === "physicians" ? await loadAccrualData() : null;
  const tabProps = { kind, code, unitName: ctx.unit.name, basePath, unitQuery };
  const download = new URLSearchParams(sp);
  download.delete("open");
  download.set("center", code);
  if (kind === "center") download.delete("kind");
  else download.set("kind", kind);

  return {
    subtitle: (
      <p>
        {view === "summary"
          ? `Cancer trials and federal cancer awards of ${ctx.unit.name}. Each table says whose unit it counts by.`
          : view === "accrual"
          ? `Subjects on treatment trials by the subject's disease team, for the treating physicians of ${ctx.unit.name}.`
          : view === "physicians"
          ? `Treating physicians of ${ctx.unit.name} and their subjects on treatment trials, by year.`
          : view === "open-trials"
          ? `Open cancer center protocols of ${ctx.unit.name}: a trial counts for the department and division the portfolio records.`
          : `Clinical trials led from ${ctx.unit.name}: a trial counts for the unit of its Principal Investigator.`}
      </p>
    ),
    // The workbook is the Open trials, Summary, Accrual and Physicians tabs; Openings is report 5's shape.
    aside:
      view === "openings" ? undefined : (
        <ReportDownload
          href={`/api/edit/reports/cancer-clinical-trials?${download.toString()}`}
          note={`Open trials, unit totals, departments and accrual by disease team, with a Criteria sheet that names each table's unit.${physiciansOn ? ` Named physicians only for ${SCHOLAR_EXPORT_CAP} or fewer.` : ""}`}
          testId="cancer-trials"
        />
      ),
    main: (
      <div className="mt-7">
        <StatTabs
          panelId={PANEL}
          label="Cancer clinical trials views"
          tabs={CANCER_TRIALS_VIEWS.filter((v) => physiciansOn || v.key !== "physicians").map((v) => ({
            key: v.key,
            label: v.label,
            // No count on a tab: a tab is not a list, and a count must open one.
            count: null,
            href: viewHref(v.key),
            current: v.key === view,
            testId: `cancer-trials-tab-${v.key}`,
          }))}
        />
        <ReportCard id={PANEL} role="tabpanel" aria-labelledby={`${PANEL}-tab-${view}`}>
          {summaryData ? (
            <SummaryTab
              data={summaryData}
              params={parseSummaryParams(sp)}
              kind={kind}
              code={code}
              unitName={ctx.unit.name}
              basePath={basePath}
              unitQuery={unitQuery}
            />
          ) : view === "open-trials" && portfolio ? (
            <OpenTrialsTab
              data={portfolio}
              params={parseOpenTrialsParams(sp)}
              kind={kind}
              unitName={ctx.unit.name}
              basePath={basePath}
              unitQuery={unitQuery}
            />
          ) : accrualData && view === "accrual" ? (
            <AccrualTab data={accrualData} params={parseAccrualParams(sp)} {...tabProps} />
          ) : accrualData ? (
            <PhysiciansTab data={accrualData} params={parsePhysiciansParams(sp)} {...tabProps} />
          ) : view === "open-trials" ? (
            <p className="text-muted-foreground text-sm" data-testid="cancer-trials-not-loaded">
              The open trial portfolio is not loaded yet.
            </p>
          ) : trials.length === 0 ? (
            <p className="text-muted-foreground text-sm" data-testid="cancer-trials-no-data">
              No clinical trials found with a Principal Investigator in this unit.
            </p>
          ) : (
            <div className="space-y-8">
              <p className="max-w-[88ch] text-sm" data-testid="cancer-trials-total">
                <Count n={summary.total} href={openHref({ year: "all", by: null, key: null })} label="All trials" />{" "}
                {summary.total === 1 ? "trial" : "trials"} with a Principal Investigator{" "}
                {kind === "center" ? "in this unit" : "in this unit who is a current cancer center member"}, by the year
                each first opened to accrual. Click a number to see the trials it counts.
              </p>

              <section aria-label="Trials opened per year" data-testid="cancer-trials-years">
                <h2 className="mb-2 text-sm font-semibold">Trials opened per year</h2>
                <ul className="max-w-[640px] space-y-1 text-sm">
                  {summary.years.map((y) => (
                    <li key={y.year} className="grid grid-cols-[3rem_1fr_3rem] items-center gap-2">
                      <span className="text-muted-foreground tabular-nums">{y.year}</span>
                      <span className="bg-apollo-surface-2 h-4 rounded-sm" aria-hidden="true">
                        <span
                          className="bg-apollo-maroon block h-4 rounded-sm"
                          style={{ width: `${(y.count / max) * 100}%` }}
                        />
                      </span>
                      <span className="text-right tabular-nums">
                        <Count
                          n={y.count}
                          href={openHref({ year: y.year, by: null, key: null })}
                          label={`Trials opened in ${y.year}`}
                        />
                      </span>
                    </li>
                  ))}
                </ul>
                {summary.undated > 0 ? (
                  <p className="text-muted-foreground mt-2 text-sm" data-testid="cancer-trials-undated">
                    <Count
                      n={summary.undated}
                      href={openHref({ year: "undated", by: null, key: null })}
                      label="Trials with no opening date on file"
                    />{" "}
                    more with no opening date on file, in no year above.
                  </p>
                ) : null}
              </section>

              <SplitTable
                caption="By sponsor type"
                rows={summary.bySponsor}
                years={years}
                by="sponsor"
                openHref={openHref}
                testId="cancer-trials-by-sponsor"
              />
              <SplitTable
                caption="By phase"
                rows={summary.byPhase}
                years={years}
                by="phase"
                openHref={openHref}
                testId="cancer-trials-by-phase"
              />

              {open ? (
                <section id={LIST} className="scroll-mt-24" data-testid={LIST}>
                  <h2 className="mb-3 text-sm font-semibold">
                    {openingsSelectionLabel(open)}: {fmt(listed.length)} {listed.length === 1 ? "trial" : "trials"}{" "}
                    <Link href={viewHref("openings")} prefetch={false} className="text-muted-foreground ml-2 font-normal hover:underline">
                      Close list
                    </Link>
                  </h2>
                  {listed.length === 0 ? <p className="text-muted-foreground text-sm">None.</p> : <TrialList trials={listed} />}
                </section>
              ) : null}

              <p className="text-muted-foreground max-w-[760px] text-[13px]" role="note">
                Trials come from the WCM clinical trials management system, matched to people by CWID. Each trial
                is listed under its current Principal Investigator only, and only when that person has a Scholars
                profile. The &ldquo;All&rdquo; column includes trials with no opening date on file.
                {kind === "center"
                  ? ""
                  : " Trials do not yet carry a disease team, so cancer center membership of the Principal Investigator stands in for a cancer trial: a member's trial outside cancer is counted, and a cancer trial led by someone who is not a member is not."}
              </p>
            </div>
          )}
        </ReportCard>
      </div>
    ),
  };
}
