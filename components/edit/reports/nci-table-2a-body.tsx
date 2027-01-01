/**
 * Report 2 — "NCI Table 2a" body (reports redesign, 2026-09-25; mockup
 * `NCI Table 2a Redesign.dc.html`). Unit-gated, center-only
 * (`REPORT_NUMBERS_BY_KIND`); the page's unit gate (`loadReportsContext`)
 * admits the same actors as the API's `canEditUnit`, plus (LEADER_REPORT_ACCESS)
 * the center's leaders, view-only unless they lead a program.
 *
 * Top card: cycle-wide review progress, the banner, the headline numbers and
 * the CSV button. Results card: the status segments (All / Needs review /
 * Reviewed), the program and peer-reviewed selects and the search box — all
 * URL params, so the numbers, the table and the CSV follow the same filters —
 * then the chips and the table (`nci-2a-table.tsx`, the client half: paging,
 * inline percent edit, Accept).
 *
 * Filters sit inline, not in a rail (fewer than four facets, plan D4).
 * Loader: `lib/edit/nci-2a-report.server.ts`; filters, numbers, chips and the
 * CSV: `lib/edit/nci-2a-report.ts`.
 */
import Link from "next/link";

import { AutoSubmitForm } from "@/components/edit/auto-submit-form";
import { diseaseLabel } from "@/lib/cancer-center-disease-labels";
import { Nci2aDownloadButton, Nci2aTable } from "@/components/edit/reports/nci-2a-table";
import {
  AboutEntries,
  FilterChips,
  ReportCard,
  ReportDownload,
  ReportStats,
} from "@/components/edit/reports/report-ui";
import { Progress } from "@/components/ui/progress";
import {
  cycleDate,
  filterNci2a,
  NCI2A_UNASSIGNED,
  nci2aCsvFilename,
  nci2aFiltered,
  nci2aHref,
  nci2aUnitQuery,
  nci2aChips,
  nci2aDownloadNote,
  nci2aQueryString,
  nci2aStatTiles,
  nci2aStats,
  parseNci2aParams,
  diseaseBasis,
  diseasesIn,
  reviewProgress,
  sortQuery,
  type Nci2aParams,
  type Nci2aSortKey,
  type Nci2aStatusFilter,
} from "@/lib/edit/nci-2a-report";
import { db } from "@/lib/db";
import { loadNci2aReport } from "@/lib/edit/nci-2a-report.server";
import type { ReportRender, UnitReportProps } from "@/components/edit/reports/report-registry";
import { isCenterProgramLeader } from "@/lib/edit/unit-leader-access";
import { cn } from "@/lib/utils";

const SELECT =
  "border-apollo-border-strong bg-apollo-surface h-[34px] min-w-0 rounded-md border px-2 text-sm";

export const NCI2A_BANNER =
  "Cancer-Relevant Percent follows MCC's rubric: 100, 50, 25 or 0, read from the project title, abstract and Public Health Relevance statement. NCI awards (an NCI subcontract included), Lynch syndrome and HPV are 100 by rule (MCC rule); the rest marked AI-suggested is a Bedrock proposal. Confirming or correcting it here is what makes it defensible in peer-review — review before this leaves the building.";

function toSearchParams(sp: UnitReportProps["searchParams"]): URLSearchParams {
  const out = new URLSearchParams();
  for (const [k, v] of Object.entries(sp)) {
    for (const x of Array.isArray(v) ? v : v === undefined ? [] : [v]) out.append(k, x);
  }
  return out;
}

/** Hidden inputs carrying the unit and the params a form doesn't own, defaults left out. */
function Carry({
  unitQuery,
  params,
  omit,
}: {
  unitQuery: string;
  params: Nci2aParams;
  omit: Array<keyof Nci2aParams>;
}) {
  const q = new URLSearchParams(nci2aQueryString(params));
  return (
    <>
      {[...new URLSearchParams(unitQuery).entries()].map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v} />
      ))}
      {[...q.entries()]
        .filter(([k]) => !omit.includes(k as keyof Nci2aParams))
        .map(([k, v]) => (
          <input key={`${k}=${v}`} type="hidden" name={k} value={v} />
        ))}
    </>
  );
}

/** The body's definitions, for the header's About drawer (`ReportRender.about`). */
function QueryAndAssumptions({ cycle }: { cycle: string }) {
  return (
    <AboutEntries
      testId="nci-2a-assumptions"
      entries={[
        [
          "Rows",
          <>
            Every funded project in this center&apos;s latest OSRA import ({cycle}). Figures are
            annual direct costs. &ldquo;Active on&rdquo; keeps the projects whose start and end
            dates cover that day; it can only narrow this import, so a project that had already
            ended when the import was taken is not in it.
          </>,
        ],
        [
          "Cancer-relevant %",
          <>
            MCC&apos;s rubric, in bands of 100, 50, 25 or 0, from the project title, abstract and
            Public Health Relevance statement. An NCI award (or a subcontract whose prime sponsor is
            NCI), or a project naming Lynch syndrome or HPV, is 100 by rule (MCC rule; it needs no
            review and bulk Accept skips it). Any other project is proposed by Bedrock and marked
            AI-suggested until a reviewer accepts it (Confirmed) or saves a different value
            (Corrected, which names what the AI said). Review progress counts the projects that have
            an AI-suggested percentage. A project with no proposed percentage is Not inferred: it
            counts as Needs review and is left out of the Cancer-relevant dollar figure.
          </>,
        ],
        [
          "Program",
          <>
            The PI&apos;s current program in the center roster; if the PI has none, the program
            recorded at import.
          </>,
        ],
        [
          "Peer-reviewed",
          <>
            An NIH (including NCI) award, or a funder on NCI&apos;s list of peer-reviewing
            organizations.
          </>,
        ],
        [
          "The CSV",
          <>
            Holds the rows these filters select (its name ends in -filtered when that is not the
            whole cycle), one line per program, with a Review Status column (Confirmed, Corrected or
            Needs review). A 25 or 50 percent row&apos;s Notes give the relevance reason after any
            reviewer note. Training awards (T, F, K12, KL2, R25 and D43 activity codes) follow in a
            separate section labeled T, with a Trainee Slots column a reviewer fills in under the
            project. It is award-level NCI submission data, so it is exempt from the 50-person limit
            on scholar exports: it names PIs but has no CWID column.
          </>,
        ],
      ]}
    />
  );
}

export async function renderNciTable2aReport({
  code,
  kind,
  ctx,
  session,
  searchParams,
  basePath,
}: UnitReportProps): Promise<ReportRender> {
  const params = parseNci2aParams(toSearchParams(searchParams));
  // A leader-only viewer (`ctx.viewOnly`, LEADER_REPORT_ACCESS) may write 2A
  // only as a program leader of this center (`authorizeNci2aWrite` is the
  // real gate); anyone else of them gets the table without edit controls.
  const [data, readOnly] = await Promise.all([
    loadNci2aReport(code),
    ctx.viewOnly === true
      ? isCenterProgramLeader(session, code, db.read).then((leader) => !leader)
      : Promise.resolve(false),
  ]);
  const unitQuery = nci2aUnitQuery(code, kind);
  const href = (q: string) => nci2aHref(basePath, unitQuery, q);

  if (!data.cycle || data.awards.length === 0) {
    return {
      main: (
        <ReportCard className="mt-7">
          <p className="text-muted-foreground text-sm" data-testid="nci-2a-no-cycle">
            No import cycle found yet. Run the OSRA workbook import (
            <code>scripts/backfills/2026-08-08-cancer-center-nci-2a-import.ts</code>) to populate
            this report.
          </p>
        </ReportCard>
      ),
    };
  }

  const cycle = data.cycle;
  const { rows, counts } = filterNci2a(data.awards, params);
  const stats = nci2aStats(rows);
  const progress = reviewProgress(data.awards);
  const filtered = nci2aFiltered(params);
  const note = nci2aDownloadNote(cycle, stats, filtered);
  const basis = diseaseBasis(data.awards, params);
  const chips = nci2aChips(params, data.programs, basis);
  const narrowed =
    params.program !== "" ||
    params.peer !== "" ||
    params.q !== "" ||
    params.disease.length > 0 ||
    params.asOf !== "";
  const pulled = cycleDate(cycle);
  const sortHrefs = Object.fromEntries(
    (["pi", "dc", "pct", "rel"] as Nci2aSortKey[]).map((k) => [k, href(sortQuery(params, k))]),
  ) as Record<Nci2aSortKey, string>;
  const segments: Array<[Nci2aStatusFilter, string, number]> = [
    ["all", "All", counts.all],
    ["needs", "Needs review", counts.needs],
    ["done", "Reviewed", counts.done],
  ];
  const emptyMessage =
    params.status === "needs" && !narrowed
      ? "Nothing left to review. Every percentage is confirmed or corrected."
      : "No projects match these filters.";
  // Every disease area in the cycle (the grants' or their PIs'), with its grant
  // count; a code in the URL that no grant carries still shows, so it can be unticked.
  const diseaseCounts = new Map<string, { label: string; count: number }>();
  const pi = basis === "pi";
  for (const a of data.awards)
    for (const d of diseasesIn(a, basis, params.diseaseScope)) {
      const e = diseaseCounts.get(d.code) ?? { label: d.label, count: 0 };
      e.count++;
      diseaseCounts.set(d.code, e);
    }
  for (const c of params.disease)
    if (!diseaseCounts.has(c)) diseaseCounts.set(c, { label: diseaseLabel(c), count: 0 });
  const diseaseOptions = [...diseaseCounts]
    .map(([code, e]) => ({ code, ...e }))
    .sort((a, b) => a.label.localeCompare(b.label));
  const programKnown =
    params.program === "" ||
    params.program === NCI2A_UNASSIGNED ||
    data.programs.some((p) => p.code === params.program);

  return {
    // The CSV is built in the browser from the server's filtered rows (a prop,
    // not client state), so the button sits in the header like any download.
    aside: (
      <>
        <Nci2aDownloadButton filename={nci2aCsvFilename(cycle, filtered)} rows={rows} />
        <ReportDownload href={null} note={note.text} warn={note.pending} testId="nci-2a" />
      </>
    ),
    about: <QueryAndAssumptions cycle={cycle} />,
    main: (
      <div className="mt-7 flex min-w-0 flex-col gap-5">
        <p className="text-muted-foreground -mb-2 text-sm" data-testid="nci-2a-cycle-date">
          {pulled ? `${cycle.startsWith("infoed-") ? "InfoEd" : "OSRA"} active awards as of ${pulled}` : `Import cycle ${cycle}`}
          {params.asOf ? `, narrowed to those active on ${params.asOf}` : ""}.
        </p>
        <ReportCard className="grid gap-x-10 gap-y-7 md:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-2.5" data-testid="nci-2a-progress">
            <div className="flex flex-wrap items-baseline gap-2">
              <span className="text-[32px] leading-none font-bold tabular-nums">
                {progress.reviewed.toLocaleString()} of {progress.total.toLocaleString()}
              </span>
              <span className="text-muted-foreground text-[15px]">
                AI-suggested percentages reviewed
              </span>
            </div>
            <Progress value={progress.pct} aria-label="Review progress" />
            <p
              className="text-muted-foreground text-[13px] leading-normal"
              data-testid="nci-2a-banner"
            >
              {NCI2A_BANNER}
            </p>
            {progress.needsReview > 0 && (
              <div>
                <Link
                  href={href(
                    nci2aQueryString(parseNci2aParams(new URLSearchParams()), { status: "needs" }),
                  )}
                  className="border-apollo-border-strong hover:bg-apollo-surface-2 inline-flex h-8 items-center rounded-md border px-3 text-sm font-medium"
                  data-testid="nci-2a-review-link"
                >
                  Review {progress.needsReview.toLocaleString()}{" "}
                  {progress.needsReview === 1 ? "row" : "rows"}
                </Link>
              </div>
            )}
          </div>
          <ReportStats
            stats={nci2aStatTiles(stats)}
            testId="nci-2a-stats"
          />
        </ReportCard>

        <section className="bg-apollo-surface border-apollo-border min-w-0 rounded-[var(--apollo-radius-card)] border">
          <div className="border-apollo-border flex flex-col gap-3 border-b px-5 py-4">
            <div className="flex flex-wrap items-center gap-3">
              <nav
                aria-label="Review status"
                className="bg-apollo-surface-2 border-apollo-border-strong flex flex-wrap gap-0.5 rounded-lg border p-[3px]"
                data-testid="nci-2a-status-filter"
              >
                {segments.map(([k, label, n]) => {
                  const on = params.status === k;
                  return (
                    <Link
                      key={k}
                      href={href(nci2aQueryString(params, { status: k }))}
                      aria-current={on ? "page" : undefined}
                      className={cn(
                        "rounded-md px-3 py-1.5 text-[13px] whitespace-nowrap tabular-nums no-underline",
                        on
                          ? "bg-apollo-surface text-foreground font-semibold shadow-sm"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {label} {n.toLocaleString()}
                    </Link>
                  );
                })}
              </nav>
              <AutoSubmitForm
                action={basePath}
                className="group flex flex-wrap items-center gap-3"
                data-testid="nci-2a-filters"
              >
                <Carry
                  unitQuery={unitQuery}
                  params={params}
                  omit={["program", "peer", "disease", "diseaseScope", "diseaseBy", "asOf"]}
                />
                <select
                  name="program"
                  defaultValue={params.program}
                  aria-label="Program"
                  className={SELECT}
                >
                  <option value="">All programs</option>
                  {data.programs.map((p) => (
                    <option key={p.code} value={p.code}>
                      {p.code} — {p.label}
                    </option>
                  ))}
                  <option value={NCI2A_UNASSIGNED}>Unassigned</option>
                  {!programKnown && <option value={params.program}>{params.program}</option>}
                </select>
                <select
                  name="peer"
                  defaultValue={params.peer}
                  aria-label="Peer-reviewed"
                  className={SELECT}
                >
                  <option value="">Peer-reviewed or not</option>
                  <option value="yes">Peer-reviewed only</option>
                  <option value="no">Not peer-reviewed only</option>
                </select>
                <details
                  className="relative"
                  open={params.disease.length > 0 || undefined}
                  data-testid="nci-2a-disease"
                >
                  <summary className={`${SELECT} cursor-pointer list-none`}>
                    {params.disease.length === 0
                      ? "All disease areas"
                      : `Disease areas (${params.disease.length})`}
                  </summary>
                  <div className="border-apollo-border bg-apollo-surface absolute z-10 mt-1 flex max-h-80 w-72 flex-col gap-1 overflow-y-auto rounded-md border p-2 text-sm shadow">
                    <fieldset
                      className="flex flex-col gap-0.5 border-b pb-1"
                      data-testid="nci-2a-disease-by"
                    >
                      <legend className="text-muted-foreground text-xs">Based on</legend>
                      <label className="flex items-center gap-2">
                        <input type="radio" name="diseaseBy" value="grant" defaultChecked={!pi} />
                        The grant&rsquo;s own areas
                      </label>
                      <label className="flex items-center gap-2">
                        <input type="radio" name="diseaseBy" value="pi" defaultChecked={pi} />
                        The PI&rsquo;s areas
                      </label>
                    </fieldset>
                    <p className="text-muted-foreground text-xs">
                      Ticking several shows grants matching any.
                      {params.diseaseScope === "" && " A grant with several areas counts under each."}
                    </p>
                    <fieldset
                      className="flex flex-col gap-0.5 border-b pb-1"
                      data-testid="nci-2a-disease-scope"
                    >
                      <legend className="sr-only">Which disease areas</legend>
                      <label className="flex items-center gap-2">
                        <input
                          type="radio"
                          name="diseaseScope"
                          value=""
                          defaultChecked={params.diseaseScope === ""}
                        />
                        {pi ? "Any of the PI\u2019s areas" : "Any of the grant\u2019s areas"}
                      </label>
                      <label className="flex items-center gap-2">
                        <input
                          type="radio"
                          name="diseaseScope"
                          value="primary"
                          defaultChecked={params.diseaseScope === "primary"}
                        />
                        {pi ? "PI\u2019s primary area only" : "Grant\u2019s primary area only"}
                      </label>
                    </fieldset>
                    {diseaseOptions.map((d) => (
                      <label key={d.code} className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          name="disease"
                          value={d.code}
                          defaultChecked={params.disease.includes(d.code)}
                        />
                        <span className="flex-1">{d.label}</span>
                        <span className="text-muted-foreground tabular-nums">{d.count}</span>
                      </label>
                    ))}
                  </div>
                </details>
                <label className="text-muted-foreground flex items-center gap-1.5 text-sm">
                  Active on
                  <input
                    type="date"
                    name="asOf"
                    defaultValue={params.asOf}
                    className={SELECT}
                    data-testid="nci-2a-as-of"
                  />
                </label>
                <button
                  type="submit"
                  className="border-foreground/40 hover:bg-apollo-surface-2 rounded border px-3 py-1.5 text-sm group-data-[hydrated=true]:hidden"
                >
                  Apply
                </button>
              </AutoSubmitForm>
              {/* Its own form: typing must not submit per keystroke; Enter does. */}
              <form
                method="get"
                action={basePath}
                role="search"
                className="w-full sm:w-64"
                data-testid="nci-2a-search"
              >
                <Carry unitQuery={unitQuery} params={params} omit={["q"]} />
                <input
                  type="search"
                  name="q"
                  defaultValue={params.q}
                  placeholder="Search PI, funder or project"
                  aria-label="Search PI, CWID, funder, project number or title"
                  className="border-apollo-border-strong bg-apollo-surface h-[34px] w-full rounded-md border px-2.5 text-sm"
                />
              </form>
            </div>
            <FilterChips
              chips={chips.map((c) => ({
                group: c.group,
                value: c.value,
                removeHref: href(c.removeQuery),
              }))}
              testId="nci-2a-chips"
            />
          </div>
          <Nci2aTable
            centerCode={code}
            readOnly={readOnly}
            showRosterLink={ctx.viewOnly !== true}
            rows={rows}
            resetKey={nci2aQueryString(params)}
            sort={params.sort}
            dir={params.dir}
            sortHrefs={sortHrefs}
            emptyMessage={emptyMessage}
          />
        </section>

        <p className="text-muted-foreground max-w-[760px] text-[13px]" role="note">
          Relevant DC = direct costs × cancer-relevant %. Program is set by each person&apos;s
          center membership and can&apos;t be changed here
          {ctx.viewOnly === true ? (
            "."
          ) : (
            <>
              ;{" "}
              <Link href={`/edit/center/${encodeURIComponent(code)}`}>
                edit it in the center roster
              </Link>
              .
            </>
          )}
          {!readOnly && (
            <>
              {" "}
              Press Enter or leave the field to save a percentage; Esc undoes. &ldquo;Accept …
              shown suggestions&rdquo; confirms the AI-suggested rows on screen, up to 50 at a time.
            </>
          )}
        </p>
      </div>
    ),
  };
}
