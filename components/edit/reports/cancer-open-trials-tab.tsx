/**
 * Report 30, Open trials tab (`lib/edit/cancer-open-trials.ts`). Server
 * rendered: the filters are one GET form, every count a link to the list it
 * counts (the list sits below, sorted by the column a subject count came from).
 */
import Link from "next/link";
import type { ReactNode } from "react";

import { AutoSubmitForm } from "@/components/edit/auto-submit-form";
import { ScholarHoverCard } from "@/components/edit/scholar-hover-card";
import type { ReportableUnitKind } from "@/lib/edit/cancer-center-reports";
import {
  buildOpenTrialsView,
  nearTarget,
  openTrialsQuery,
  openYearCut,
  scopeTrials,
  OTHER_TYPES,
  TREATMENT,
  type OpenTrialsData,
  type OpenTrialsParams,
  type OpenTrialsSort,
} from "@/lib/edit/cancer-open-trials";

const LIST = "open-trials-list";
const SELECT =
  "border-apollo-border-strong bg-apollo-surface h-[34px] min-w-0 rounded-md border px-2 text-sm";
const fmt = (v: number) => v.toLocaleString("en-US");
export const longDate = (iso: string) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });

export function N({ n, href, label }: { n: number; href: string; label: string }) {
  return (
    <Link
      href={href}
      prefetch={false}
      aria-label={`${label}: ${fmt(n)}`}
      className="underline-offset-2 hover:underline"
    >
      {fmt(n)}
    </Link>
  );
}

export function OpenTrialsTab({
  data,
  params: p,
  kind,
  unitName,
  basePath,
  unitQuery,
}: {
  data: OpenTrialsData;
  params: OpenTrialsParams;
  kind: ReportableUnitKind;
  unitName: string;
  basePath: string;
  unitQuery: string;
}) {
  const { trials, unitOf } = scopeTrials(data.trials, kind, unitName);
  const v = buildOpenTrialsView(trials, unitOf, p, data.dataDate);
  const href = (over: Partial<OpenTrialsParams>, anchor = true) => {
    const q = openTrialsQuery({ ...p, ...over });
    return `${basePath}?${unitQuery}&view=open-trials${q ? `&${q}` : ""}${anchor ? `#${LIST}` : ""}`;
  };
  const sortHref = (sort: OpenTrialsSort) => href({ sort });
  const what = p.type === TREATMENT ? "treatment trials" : p.type === OTHER_TYPES ? "trials other than treatment" : p.type ? `${p.type} trials` : "trials";
  const flagText =
    p.flag === "near"
      ? "at or near target"
      : p.flag === "stall"
        ? "open a year or more, none in 12 months"
        : p.flag === "old"
          ? "open a year or more"
          : "";
  const lastYear = data.dataDate.slice(0, 4);
  const yearText = !p.year
    ? ""
    : p.year === "before-2020"
      ? "opened before 2020"
      : `opened in ${p.year}${p.year === lastYear ? ` (through ${longDate(data.dataDate)})` : ""}`;
  const picked = [flagText, yearText].filter(Boolean).join(", ");
  const max = Math.max(1, ...v.byYear.map((y) => y.count));
  const unitLabel = kind === "department" ? "Division of the trial" : "Department of the trial";

  return (
    <div className="space-y-6" data-testid="open-trials">
      <p className="text-muted-foreground text-sm" data-testid="open-trials-data-date">
        Active protocol portfolio, data through {longDate(data.dataDate)}. Open protocols only: a
        trial that has closed is not in the file.
      </p>

      <AutoSubmitForm
        action={basePath}
        className="group flex flex-wrap items-end gap-x-5 gap-y-3"
        data-testid="open-trials-filters"
      >
        {[...new URLSearchParams(`${unitQuery}&view=open-trials`).entries()].map(([k, val]) => (
          <input key={k} type="hidden" name={k} value={val} />
        ))}
        {p.sort !== "m12" ? <input type="hidden" name="sort" value={p.sort} /> : null}
        {unitOf ? (
          <label className="text-muted-foreground flex flex-col gap-1 text-[13px]">
            {unitLabel}
            <select name="subunit" defaultValue={p.unit} className={SELECT}>
              <option value="">
                {kind === "department" ? "All divisions" : "All departments"}
              </option>
              {v.unitOptions.map((o) => (
                <option key={o}>{o}</option>
              ))}
            </select>
          </label>
        ) : null}
        <label className="text-muted-foreground flex flex-col gap-1 text-[13px]">
          Disease team of the trial
          <select name="team" defaultValue={p.team} className={SELECT}>
            <option value="">All disease teams</option>
            {v.teamOptions.map((o) => (
              <option key={o}>{o}</option>
            ))}
          </select>
        </label>
        <label className="text-muted-foreground flex flex-col gap-1 text-[13px]">
          Protocol type
          <select name="protocol" defaultValue={p.type || "all"} className={SELECT}>
            <option value={TREATMENT}>Treatment</option>
            <option value="all">All protocol types</option>
            <option value={OTHER_TYPES}>All but treatment</option>
            {v.typeOptions.map((o) => (
              <option key={o}>{o}</option>
            ))}
          </select>
        </label>
        <button
          type="submit"
          className="border-foreground/40 hover:bg-apollo-surface-2 rounded border px-3 py-1.5 text-sm group-data-[hydrated=true]:hidden"
        >
          Apply
        </button>
      </AutoSubmitForm>

      <p className="text-muted-foreground max-w-[88ch] text-[13px]">
        Everything on this tab is counted by the trial and its PI. The department and division are
        the trial&rsquo;s, as the portfolio records them, and the disease team is the trial&rsquo;s
        primary team. The PI is not the treating physician, so these counts will not match counts by
        the subject&rsquo;s disease team or the treating physician&rsquo;s department.
      </p>

      <div
        className="border-apollo-border grid grid-cols-2 overflow-hidden rounded-lg border lg:grid-cols-4"
        data-testid="open-trials-numbers"
      >
        <div className="border-apollo-border flex flex-col gap-0.5 border-r p-4">
          <span className="text-3xl font-semibold tabular-nums">
            <N n={v.list.length} href={href({})} label={`Open ${what}`} />
          </span>
          <b className="text-sm">Open {what}</b>
          <span className="text-muted-foreground text-[13px]">
            {picked ? (
              <>
                {picked}, of{" "}
                <N
                  n={v.filtered}
                  href={href({ flag: null, year: null })}
                  label="Under the filters above"
                />{" "}
                under the filters above
              </>
            ) : (
              "under the filters above"
            )}
          </span>
        </div>
        <div className="border-apollo-border flex flex-col gap-0.5 border-r p-4">
          <span className="text-3xl font-semibold tabular-nums">
            <N n={v.sums.m12} href={sortHref("m12")} label="Subjects, last 12 months" />
          </span>
          <b className="text-sm">Subjects, last 12 months</b>
          <span className="text-muted-foreground text-[13px]">
            on trials still open; total to date{" "}
            <N n={v.sums.total} href={sortHref("total")} label="Total to date" />
          </span>
        </div>
        <div className="border-apollo-border flex flex-col gap-0.5 border-r p-4">
          <span className="text-3xl font-semibold tabular-nums">
            <N n={v.sums.m6} href={sortHref("m6")} label="Subjects, last 6 months" />
          </span>
          <b className="text-sm">Subjects, last 6 months</b>
          <span className="text-muted-foreground text-[13px]">
            <N n={v.sums.m1} href={sortHref("m1")} label="Subjects, last month" /> in the last month
          </span>
        </div>
        <div className="flex flex-col gap-0.5 p-4">
          <span className="text-3xl">&nbsp;</span>
          <b className="text-sm">Share of new patients on a treatment trial</b>
          <span className="text-muted-foreground text-[13px]">
            Waiting for new patient counts. The goal is about 10%; the share will appear here.
          </span>
        </div>
      </div>

      <div
        className="flex flex-wrap items-baseline gap-x-8 gap-y-2 rounded-lg border border-dashed border-amber-300 bg-amber-50 px-5 py-3 text-sm"
        data-testid="open-trials-flags"
      >
        <span>
          <b className="mr-1 text-xl tabular-nums">
            <N n={v.near} href={href({ flag: "near" })} label="At or near target" />
          </b>
          of <N n={v.inYear} href={href({ flag: null })} label={`Open ${what}`} /> {what}
          {yearText ? ` ${yearText}` : ""} at or near target (total accrual at 90% or more of
          target)
        </span>
        <span>
          <b className="mr-1 text-xl tabular-nums">
            <N
              n={v.stall}
              href={href({ flag: "stall" })}
              label="Open a year or more, none in 12 months"
            />
          </b>
          of <N n={v.old} href={href({ flag: "old" })} label="Open a year or more" /> {what}
          {yearText ? ` ${yearText}` : ""} open a year or more had no accrual in 12 months
        </span>
        {p.flag || p.year ? (
          <Link
            href={href({ flag: null, year: null })}
            prefetch={false}
            className="hover:underline"
          >
            Clear
          </Link>
        ) : null}
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <section
          className="border-apollo-border space-y-3 rounded-lg border p-4"
          aria-label="By year opened"
          data-testid="open-trials-years"
        >
          <h2 className="text-sm font-semibold">Open {what} by year opened</h2>
          <p className="text-muted-foreground text-[13px]">
            Trials still open, by the year they opened to accrual here.
            {flagText ? ` Only trials ${flagText}.` : ""}
          </p>
          <div className="flex h-40 items-end gap-2 pt-5">
            {v.byYear.map((y) => (
              <div
                key={y.year}
                className="flex h-full flex-1 flex-col items-center justify-end gap-1 text-[13px] tabular-nums"
              >
                {y.count > 0 ? (
                  <N
                    n={y.count}
                    href={href({ year: y.year })}
                    label={y.year === "before-2020" ? "Opened before 2020" : `Opened in ${y.year}`}
                  />
                ) : (
                  <span className="text-muted-foreground">0</span>
                )}
                <span
                  className={`block w-full max-w-16 rounded-t ${y.year === lastYear ? "bg-apollo-maroon/60" : "bg-apollo-maroon"}`}
                  style={{ height: `${(y.count / max) * 100}%`, minHeight: 1 }}
                  aria-hidden="true"
                />
                <small className="text-muted-foreground">
                  {y.year === "before-2020"
                    ? "Before 2020"
                    : y.year === lastYear
                      ? `${y.year}*`
                      : y.year}
                </small>
              </div>
            ))}
          </div>
          <p className="text-muted-foreground text-[13px]">
            * {lastYear} through {longDate(data.dataDate)}.
          </p>
        </section>

        <section
          className="border-apollo-border overflow-x-auto rounded-lg border"
          aria-label="By disease team"
          data-testid="open-trials-teams"
        >
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-apollo-surface-2 text-muted-foreground text-[13px]">
                <th scope="col" className="px-3 py-2 text-left font-semibold">
                  By disease team of the trial
                </th>
                <th scope="col" className="px-3 py-2 text-right font-semibold">
                  Trials
                </th>
                <th scope="col" className="px-3 py-2 text-right font-semibold">
                  Subjects, 12 months
                </th>
                <th scope="col" className="px-3 py-2 text-right font-semibold">
                  Share of new patients
                </th>
              </tr>
            </thead>
            <tbody>
              {v.byTeam.map((r) => (
                <tr
                  key={r.team}
                  className={`border-apollo-border border-t ${r.team === p.team ? "bg-apollo-surface-2" : ""}`}
                >
                  <th scope="row" className="px-3 py-2 text-left font-normal">
                    {r.team}
                  </th>
                  <td className="px-3 py-2 text-right tabular-nums">
                    {r.count > 0 ? (
                      <N n={r.count} href={href({ team: r.team })} label={`${r.team}, trials`} />
                    ) : (
                      <span className="text-muted-foreground">0</span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">
                    {r.count > 0 ? (
                      <N
                        n={r.m12}
                        href={href({ team: r.team, sort: "m12" })}
                        label={`${r.team}, subjects in 12 months`}
                      />
                    ) : (
                      <span className="text-muted-foreground">0</span>
                    )}
                  </td>
                  <td className="px-3 py-2" />
                </tr>
              ))}
              <tr className="border-apollo-border border-t">
                <td colSpan={4} className="text-muted-foreground px-3 py-2 text-[13px]">
                  Waiting for new patient counts: the last column will show subjects on treatment
                  trials as a share of new patients, with the 10% goal marked. A subject count opens
                  the trials it adds up.
                  {picked ? ` Counts here are only for trials ${picked}.` : ""}
                  {p.team ? (
                    <>
                      {" "}
                      <Link href={href({ team: "" })} prefetch={false} className="hover:underline">
                        Show all teams
                      </Link>
                    </>
                  ) : null}
                </td>
              </tr>
            </tbody>
          </table>
        </section>
      </div>

      <section id={LIST} className="scroll-mt-24 space-y-2" data-testid={LIST}>
        <h2 className="text-sm font-semibold">
          {p.type === TREATMENT
            ? "Open treatment trials"
            : p.type === OTHER_TYPES
              ? "Open trials other than treatment"
              : p.type
              ? `Open trials: ${p.type}`
              : "All open trials"}
          {p.team ? `, ${p.team}` : ""}
          {picked ? `, ${picked}` : ""} ({fmt(v.list.length)}), by trial PI
        </h2>
        <p className="text-muted-foreground text-[13px]">
          One row per open protocol. Subjects are everyone on the protocol, whoever treated them.
          The file has no list of subjects, so a subject count on this tab opens the trials it adds
          up, sorted by that column.
          {p.flag || p.year ? (
            <>
              {" "}
              <Link
                href={href({ flag: null, year: null })}
                prefetch={false}
                className="hover:underline"
              >
                Show all {fmt(v.filtered)}
              </Link>
            </>
          ) : null}
        </p>
        <div className="border-apollo-border overflow-x-auto rounded-lg border">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-apollo-surface-2 text-muted-foreground text-[13px]">
                <th scope="col" className="px-3 py-2 text-left font-semibold">
                  Trial, protocol
                </th>
                <th scope="col" className="px-3 py-2 text-left font-semibold">
                  Type, sponsor type
                </th>
                <th scope="col" className="px-3 py-2 text-left font-semibold">
                  Disease team
                </th>
                <th scope="col" className="px-3 py-2 text-left font-semibold">
                  PI, department
                </th>
                {(
                  [
                    ["opened", "Opened"],
                    ["target", "Target"],
                    ["total", "Total"],
                    ["m12", "12 months"],
                    ["m6", "6 months"],
                    ["m1", "1 month"],
                  ] as const
                ).map(([k, label]) => (
                  <th
                    key={k}
                    scope="col"
                    aria-sort={p.sort === k ? "descending" : undefined}
                    className={`px-3 py-2 font-semibold ${k === "opened" ? "text-left" : "text-right"}`}
                  >
                    <Link
                      href={sortHref(k)}
                      prefetch={false}
                      className={p.sort === k ? "text-foreground underline" : "hover:underline"}
                    >
                      {label}
                    </Link>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {v.list.length === 0 ? (
                <tr className="border-apollo-border border-t">
                  <td colSpan={10} className="text-muted-foreground px-3 py-2">
                    No open protocol matches.
                  </td>
                </tr>
              ) : (
                v.list.map((t) => (
                  <tr
                    key={t.protocolNumber}
                    className="border-apollo-border border-t align-top"
                    data-testid="open-trials-row"
                  >
                    <td className="px-3 py-2">
                      <span className="line-clamp-2" title={t.title}>
                        {t.nctId ? (
                          <a
                            href={`https://clinicaltrials.gov/study/${encodeURIComponent(t.nctId)}`}
                            target="_blank"
                            rel="noreferrer"
                            className="hover:underline"
                          >
                            {t.title}
                          </a>
                        ) : (
                          t.title
                        )}
                      </span>
                      {nearTarget(t) ? <Pill>at or near target</Pill> : null}
                      {t.opened !== null && t.opened < openYearCut(data.dataDate) && t.m12 === 0 ? (
                        <Pill>none in 12 months</Pill>
                      ) : null}
                      <div className="text-muted-foreground text-[13px]">{t.protocolNumber}</div>
                    </td>
                    <td className="px-3 py-2">
                      {t.type}
                      <div className="text-muted-foreground text-[13px]">{t.sponsorType ?? ""}</div>
                    </td>
                    <td className="px-3 py-2">{t.team}</td>
                    <td className="px-3 py-2">
                      {t.pi?.cwid ? (
                        <ScholarHoverCard cwid={t.pi.cwid}>
                          <span className="cursor-default underline decoration-dotted underline-offset-2">
                            {t.pi.name}
                          </span>
                        </ScholarHoverCard>
                      ) : (
                        (t.pi?.name ?? (
                          <span className="text-muted-foreground">No PI recorded</span>
                        ))
                      )}
                      <div className="text-muted-foreground text-[13px]">
                        {t.dept}
                        {t.div ? `, ${t.div}` : ""}
                      </div>
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap tabular-nums">{t.opened ?? ""}</td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      {t.target ? fmt(t.target) : ""}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">{fmt(t.total)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{fmt(t.m12)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{fmt(t.m6)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{fmt(t.m1)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      <p className="text-muted-foreground max-w-[760px] text-[13px]" role="note">
        Source: the cancer center&rsquo;s active protocol portfolio, data through{" "}
        {longDate(data.dataDate)}, open protocols only, so this tab cannot show trials that closed.
        The 12, 6 and 1-month windows end near that date and cannot be compared with a calendar
        year. A multi-site trial&rsquo;s total may include subjects at other sites. &ldquo;Open a
        year or more&rdquo; means opened before {longDate(openYearCut(data.dataDate))}. A blank
        target means the file gives none, and such a trial is never counted as near target. Accrual
        files from the cancer center count treatment trials only. New patient counts are not in
        hand, so no share of new patients is shown.
        {kind === "center"
          ? ""
          : ` This ${kind} view keeps the trials whose recorded ${kind} is ${unitName}.`}
      </p>
    </div>
  );
}

export function Pill({ children }: { children: ReactNode }) {
  return (
    <span className="border-apollo-border text-muted-foreground ml-1 inline-block rounded-full border px-2 text-xs whitespace-nowrap">
      {children}
    </span>
  );
}
