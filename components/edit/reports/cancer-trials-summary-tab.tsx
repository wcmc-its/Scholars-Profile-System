/**
 * Report 30, Summary tab (`lib/edit/cancer-trials-summary.ts`). Server
 * rendered. A trial count opens its list on the Open trials tab; an award
 * count opens the award list below. The all-departments table carries totals
 * only; outside the center view only the reader's own row links.
 */
import Link from "next/link";
import type { ReactNode } from "react";

import { AutoSubmitForm } from "@/components/edit/auto-submit-form";
import { longDate, N, Pill } from "@/components/edit/reports/cancer-open-trials-tab";
import { ScholarHoverCard } from "@/components/edit/scholar-hover-card";
import type { ReportableUnitKind } from "@/lib/edit/cancer-center-reports";
import {
  OTHER_TYPES,
  openTrialsQuery,
  parseOpenTrialsParams,
  TREATMENT,
  type OpenTrialsParams,
} from "@/lib/edit/cancer-open-trials";
import {
  awardFilterMatches,
  buildSummary,
  departmentRows,
  summaryScope,
  type AwardFilter,
  type SummaryData,
} from "@/lib/edit/cancer-trials-summary";

const AWARDS = "summary-awards";
const SELECT =
  "border-apollo-border-strong bg-apollo-surface h-[34px] min-w-0 rounded-md border px-2 text-sm";
const fmt = (v: number) => v.toLocaleString("en-US");
const KIND_LABEL = {
  nih: "NIH",
  via: "federal through another institution",
  other: "other federal",
} as const;
const FILTER_LABEL: Record<AwardFilter, string> = {
  ...KIND_LABEL,
  partial: "counting only in part",
};
const TH = "px-3 py-2 font-semibold";

/** A count that opens a list; zero has none. */
function C({ n, href, label }: { n: number; href: string | null; label: string }) {
  if (n === 0 || href === null) return <>{fmt(n)}</>;
  return <N n={n} href={href} label={label} />;
}

export function SummaryTab({
  data: d,
  params: p,
  kind,
  code,
  unitName,
  basePath,
  unitQuery,
}: {
  data: SummaryData;
  params: { subunit: string; award: AwardFilter | null };
  kind: ReportableUnitKind;
  code: string;
  unitName: string;
  basePath: string;
  unitQuery: string;
}) {
  const sub = kind === "center" ? p.subunit : "";
  const scope = summaryScope(kind, code, unitName, sub);
  const v = buildSummary(d, scope, kind === "center" && !sub);
  const rows = departmentRows(d);
  const here = sub || unitName;

  const trialsHref = (over: Partial<OpenTrialsParams>, subunit = sub) =>
    `${basePath}?${unitQuery}&view=open-trials&${openTrialsQuery({
      ...parseOpenTrialsParams(new URLSearchParams()),
      unit: subunit,
      ...over,
    })}#open-trials-list`;
  const summaryHref = (subunit: string, award: AwardFilter | "" | null, anchor: string) =>
    `${basePath}?${unitQuery}&view=summary${subunit ? `&subunit=${encodeURIComponent(subunit)}` : ""}${award ? `&award=${award}` : ""}${anchor}`;
  const awardsHref = (f: AwardFilter | null) => summaryHref(sub, f, `#${AWARDS}`);

  const T = v.trials;
  const A = v.awards;
  const year = d.portfolio?.dataDate.slice(0, 4) ?? "";
  const listed = A ? A.list.filter((a) => awardFilterMatches(p.award, a)) : [];
  const max = Math.max(1, ...(v.accrual ?? []).map((y) => y.n));
  const accrualYear = d.accrual ? Number(d.accrual.dataDate.slice(0, 4)) : 0;

  return (
    <div className="space-y-7" data-testid="trials-summary">
      {kind === "center" ? (
        <AutoSubmitForm
          action={basePath}
          className="group flex flex-wrap items-end gap-3"
          data-testid="summary-department"
        >
          {[...new URLSearchParams(`${unitQuery}&view=summary`).entries()].map(([k, val]) => (
            <input key={k} type="hidden" name={k} value={val} />
          ))}
          <label className="text-muted-foreground flex flex-col gap-1 text-[13px]">
            Department
            <select name="subunit" defaultValue={sub} className={SELECT}>
              <option value="">Whole cancer center</option>
              {rows.map((r) => (
                <option key={r.dept}>{r.dept}</option>
              ))}
            </select>
          </label>
          <button
            type="submit"
            className="border-foreground/40 hover:bg-apollo-surface-2 rounded border px-3 py-1.5 text-sm group-data-[hydrated=true]:hidden"
          >
            Show
          </button>
        </AutoSubmitForm>
      ) : null}

      <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4" data-testid="summary-tiles">
        <Tile
          big={
            T ? <C n={T.open} href={trialsHref({ type: "" })} label="Open cancer trials" /> : "–"
          }
          title="Open cancer trials"
          sub={
            T ? (
              <>
                <C n={T.tx} href={trialsHref({})} label="Treatment trials" /> treatment,{" "}
                <C n={T.other} href={trialsHref({ type: OTHER_TYPES })} label="Other trials" />{" "}
                other
              </>
            ) : (
              "portfolio not loaded"
            )
          }
        />
        <Tile
          big={
            T ? (
              <C
                n={T.txM12}
                href={trialsHref({})}
                label="Subjects on treatment trials, 12 months"
              />
            ) : (
              "–"
            )
          }
          title="Subjects on treatment trials"
          sub="last 12 months, trials still open"
        />
        <Tile
          big={
            T ? (
              <C
                n={T.otherM12}
                href={trialsHref({ type: OTHER_TYPES })}
                label="Subjects on other trials, 12 months"
              />
            ) : (
              "–"
            )
          }
          title="Subjects on other trials"
          sub="screening, prevention, supportive care and others"
        />
        <Tile
          big={
            A ? (
              <>
                <C
                  n={A.leaders}
                  href={awardsHref(null)}
                  label="Faculty leading a federal cancer award"
                />{" "}
                <span className="text-muted-foreground text-base font-normal">
                  of {fmt(v.faculty)}
                </span>
              </>
            ) : (
              "–"
            )
          }
          title="Faculty leading a federal cancer award"
          sub={
            A ? (
              <>
                <C n={A.awards} href={awardsHref(null)} label="Awards" /> awards:{" "}
                <C n={A.nih} href={awardsHref("nih")} label="NIH awards" /> NIH,{" "}
                <C
                  n={A.via}
                  href={awardsHref("via")}
                  label="Federal awards through another institution"
                />{" "}
                federal through another institution,{" "}
                <C n={A.other} href={awardsHref("other")} label="Other federal awards" /> other
                federal
              </>
            ) : (
              "awards not loaded"
            )
          }
        />
      </div>
      <p className="text-muted-foreground text-[13px]">
        Trials and their subjects are counted by the department that leads the trial. The faculty
        count (current full-time faculty of {here}) does not open a list.
      </p>

      {T ? (
        <div
          className="bg-apollo-surface-2 flex flex-wrap gap-x-8 gap-y-2 rounded-md px-4 py-3 text-sm"
          data-testid="summary-flags"
        >
          {T.tx === 0 ? (
            <span>No treatment trial is open in {here}.</span>
          ) : (
            <>
              <span>
                <b>
                  <C
                    n={T.stall}
                    href={trialsHref({ flag: "stall" })}
                    label="Stalled treatment trials"
                  />
                </b>{" "}
                of{" "}
                <C
                  n={T.old}
                  href={trialsHref({ flag: "old" })}
                  label="Treatment trials open a year or more"
                />{" "}
                treatment trials open a year or more had no accrual in 12 months
              </span>
              <span>
                <b>
                  <C
                    n={T.openedThisYear}
                    href={trialsHref({ year })}
                    label={`Treatment trials opened in ${year}`}
                  />
                </b>{" "}
                treatment trials opened in {year} (through {longDate(d.portfolio!.dataDate)})
              </span>
            </>
          )}
        </div>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-2">
        <section aria-label="Subjects on treatment trials by year" data-testid="summary-accrual">
          <h2 className="text-sm font-semibold">Subjects on treatment trials, by year</h2>
          <p className="text-muted-foreground mb-3 text-[13px]">
            Counted by the treating physician&rsquo;s department or division (the last one, for
            people who left), which can differ from the unit that leads the trial.
          </p>
          {!v.accrual ? (
            <p className="text-muted-foreground text-sm">Accrual data is not loaded yet.</p>
          ) : v.accrual.every((y) => y.n === 0) ? (
            <p className="text-sm">
              No physician in {here} has enrolled a subject on a treatment trial since 2019.
            </p>
          ) : (
            <>
              <ul className="max-w-[560px] space-y-1 text-sm">
                {v.accrual.map((y) => (
                  <li key={y.year} className="grid grid-cols-[3.5rem_1fr_3rem] items-center gap-2">
                    <span className="text-muted-foreground tabular-nums">
                      {y.year}
                      {y.year === accrualYear ? "*" : ""}
                    </span>
                    <span className="bg-apollo-surface-2 h-4 rounded-sm" aria-hidden="true">
                      <span
                        className={`block h-4 rounded-sm ${y.year === accrualYear ? "bg-apollo-maroon/50" : "bg-apollo-maroon"}`}
                        style={{ width: `${(y.n / max) * 100}%` }}
                      />
                    </span>
                    <span className="text-right tabular-nums">{fmt(y.n)}</span>
                  </li>
                ))}
              </ul>
              <p className="text-muted-foreground mt-2 text-[13px]">
                * {accrualYear} through {longDate(d.accrual!.dataDate)}. Treatment trials only. The
                year counts do not open a list: the source file holds a count per physician per
                year, not the subjects.
                {v.noPhysician > 0
                  ? ` Not shown: ${fmt(v.noPhysician)} subjects with no treating physician recorded.`
                  : ""}
              </p>
            </>
          )}
        </section>

        {T ? (
          <div className="border-apollo-border self-start overflow-x-auto rounded-lg border">
            <table className="w-full text-sm" data-testid="summary-by-type">
              <thead>
                <tr className="bg-apollo-surface-2 text-muted-foreground text-[13px]">
                  <th scope="col" className={`${TH} text-left`}>
                    Open trials by type
                  </th>
                  <th scope="col" className={`${TH} text-right`}>
                    Trials
                  </th>
                  <th scope="col" className={`${TH} text-right`}>
                    Subjects, 12 months
                  </th>
                </tr>
              </thead>
              <tbody>
                {T.byType.length === 0 ? (
                  <tr className="border-apollo-border border-t">
                    <td colSpan={3} className="text-muted-foreground px-3 py-2">
                      No open cancer trial is led from {here}.
                    </td>
                  </tr>
                ) : null}
                {T.byType.map((r) => (
                  <tr key={r.type} className="border-apollo-border border-t tabular-nums">
                    <th scope="row" className="px-3 py-1.5 text-left font-normal">
                      {r.type}
                    </th>
                    <td className="px-3 py-1.5 text-right">
                      <C n={r.n} href={trialsHref({ type: r.type })} label={`${r.type} trials`} />
                    </td>
                    <td className="px-3 py-1.5 text-right">
                      <C
                        n={r.m12}
                        href={trialsHref({ type: r.type })}
                        label={`${r.type} subjects, 12 months`}
                      />
                    </td>
                  </tr>
                ))}
                {T.byDivision.length > 1 ? (
                  <>
                    <tr className="bg-apollo-surface-2 text-muted-foreground border-apollo-border border-t text-[13px]">
                      <th scope="colgroup" colSpan={3} className={`${TH} text-left`}>
                        By division of the trial
                      </th>
                    </tr>
                    {T.byDivision.map((r) => (
                      <tr key={r.div} className="border-apollo-border border-t tabular-nums">
                        <th scope="row" className="px-3 py-1.5 text-left font-normal">
                          {r.div}
                        </th>
                        <td className="px-3 py-1.5 text-right">
                          <C
                            n={r.n}
                            href={trialsHref({ type: "" }, r.div)}
                            label={`${r.div} trials`}
                          />
                        </td>
                        <td className="text-muted-foreground px-3 py-1.5 text-right">
                          <C
                            n={r.tx}
                            href={trialsHref({}, r.div)}
                            label={`${r.div} treatment trials`}
                          />{" "}
                          treatment
                        </td>
                      </tr>
                    ))}
                  </>
                ) : null}
              </tbody>
            </table>
          </div>
        ) : null}
      </div>

      {A ? (
        <section id={AWARDS} className="scroll-mt-24 space-y-2" data-testid={AWARDS}>
          <h2 className="text-sm font-semibold">
            Active federal cancer awards{p.award ? `: ${FILTER_LABEL[p.award]}` : ""} (
            {fmt(new Set(listed.map((a) => a.core)).size)})
          </h2>
          <p className="text-muted-foreground text-[13px]">
            Awards of cancer center members whose cancer-relevant share is above 0%, led by current
            full-time faculty. One row per award and leader: an award shared by two faculty appears
            twice and is counted once.{" "}
            <C n={A.partial} href={awardsHref("partial")} label="Awards counting only in part" /> of
            the <C n={A.awards} href={awardsHref(null)} label="Awards" /> count only in part.
            {p.award ? (
              <>
                {" "}
                <Link href={awardsHref(null)} prefetch={false} className="hover:underline">
                  Show all {fmt(A.awards)}
                </Link>
              </>
            ) : null}
          </p>
          <div className="border-apollo-border overflow-x-auto rounded-lg border">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-apollo-surface-2 text-muted-foreground text-[13px]">
                  <th scope="col" className={`${TH} text-left`}>
                    Award, leader
                  </th>
                  <th scope="col" className={`${TH} text-left`}>
                    Title, sponsor
                  </th>
                  <th scope="col" className={`${TH} text-right`}>
                    Cancer-relevant
                  </th>
                  <th scope="col" className={`${TH} text-right`}>
                    Ends
                  </th>
                </tr>
              </thead>
              <tbody>
                {listed.length === 0 ? (
                  <tr className="border-apollo-border border-t">
                    <td colSpan={4} className="text-muted-foreground px-3 py-2">
                      None.
                    </td>
                  </tr>
                ) : null}
                {listed.map((a) => (
                  <tr
                    key={`${a.core}|${a.cwid}`}
                    className="border-apollo-border border-t align-top"
                    data-testid="summary-award-row"
                  >
                    <td className="px-3 py-2 whitespace-nowrap">
                      {a.core}
                      <div>
                        <ScholarHoverCard cwid={a.cwid}>
                          <span className="cursor-default underline decoration-dotted underline-offset-2">
                            {d.people.get(a.cwid)?.name}
                          </span>
                        </ScholarHoverCard>
                      </div>
                    </td>
                    <td className="px-3 py-2">
                      {a.title}
                      <div className="text-muted-foreground text-[13px]">
                        {a.sponsor}
                        {a.kind === "via" ? <Pill>federal award</Pill> : null}
                      </div>
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      {a.pct}%{a.reviewed ? null : <Pill>not yet reviewed</Pill>}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">{a.endYear}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      <section className="space-y-2" data-testid="summary-departments">
        <h2 className="text-sm font-semibold">All departments</h2>
        <p className="text-muted-foreground text-[13px]">
          Totals only, no names.{" "}
          {kind === "center"
            ? "A number picks that department and opens the list it counts."
            : "Only your own department's numbers open a list."}{" "}
          Departments with no open cancer trial, no qualifying award and no subject on a treatment
          trial since 2019 are not listed. The Faculty column does not open a list.
        </p>
        <div className="border-apollo-border overflow-x-auto rounded-lg border">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-apollo-surface-2 text-muted-foreground text-right text-[13px]">
                <th scope="col" className={`${TH} text-left`}>
                  Department
                </th>
                <th scope="col" className={TH}>
                  Open trials
                </th>
                <th scope="col" className={TH}>
                  Treatment
                </th>
                <th scope="col" className={TH}>
                  Other
                </th>
                <th scope="col" className={TH}>
                  Subjects, treatment, 12 mo
                </th>
                <th scope="col" className={TH}>
                  Subjects, other, 12 mo
                </th>
                <th scope="col" className={TH}>
                  Faculty
                </th>
                <th scope="col" className={TH}>
                  Leading a federal cancer award
                </th>
                <th scope="col" className={TH}>
                  Awards
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const mine =
                  kind === "department" && r.dept.toLowerCase() === unitName.trim().toLowerCase();
                // Center view: the row's department; own department: no subunit; others: no link.
                const pick = kind === "center" ? r.dept : mine ? "" : null;
                const t = (over: Partial<OpenTrialsParams>) =>
                  pick === null ? null : trialsHref(over, pick);
                const g = pick === null ? null : summaryHref(pick, null, `#${AWARDS}`);
                const selected = kind === "center" ? r.dept === sub : mine;
                return (
                  <tr
                    key={r.dept}
                    className={`border-apollo-border border-t text-right tabular-nums ${selected ? "bg-apollo-surface-2 font-semibold" : ""}`}
                    data-testid="summary-department-row"
                  >
                    <th scope="row" className="px-3 py-1.5 text-left font-normal">
                      {kind === "center" ? (
                        <Link
                          href={summaryHref(r.dept, null, "")}
                          prefetch={false}
                          className="hover:underline"
                        >
                          {r.dept}
                        </Link>
                      ) : (
                        r.dept
                      )}
                    </th>
                    <td className="px-3 py-1.5">
                      <C n={r.open} href={t({ type: "" })} label={`${r.dept}, open trials`} />
                    </td>
                    <td className="px-3 py-1.5">
                      <C
                        n={r.tx}
                        href={t({ type: TREATMENT })}
                        label={`${r.dept}, treatment trials`}
                      />
                    </td>
                    <td className="px-3 py-1.5">
                      <C
                        n={r.other}
                        href={t({ type: OTHER_TYPES })}
                        label={`${r.dept}, other trials`}
                      />
                    </td>
                    <td className="px-3 py-1.5">
                      <C
                        n={r.txM12}
                        href={t({ type: TREATMENT })}
                        label={`${r.dept}, treatment subjects`}
                      />
                    </td>
                    <td className="px-3 py-1.5">
                      <C
                        n={r.otherM12}
                        href={t({ type: OTHER_TYPES })}
                        label={`${r.dept}, other subjects`}
                      />
                    </td>
                    <td className="px-3 py-1.5">{fmt(r.faculty)}</td>
                    <td className="px-3 py-1.5">
                      <C n={r.leaders} href={g} label={`${r.dept}, faculty leading an award`} />
                    </td>
                    <td className="px-3 py-1.5">
                      <C n={r.awards} href={g} label={`${r.dept}, awards`} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <p
        className="text-muted-foreground max-w-[880px] text-[13px]"
        role="note"
        data-testid="summary-sources"
      >
        Sources. Trials and 12-month accrual: the cancer center&rsquo;s active protocol portfolio
        {d.portfolio ? `, data through ${longDate(d.portfolio.dataDate)}` : ""}, open protocols
        only, so the 12-month figure cannot be compared with a calendar year. Accrual by year:
        subjects by treating physician, treatment trials
        {d.accrual ? `, data through ${longDate(d.accrual.dataDate)}` : ""}. Awards: the cancer
        center funding table
        {d.awards
          ? ` (Table 2A review, cycle ${d.awards.cycle}), active on ${longDate(d.awards.asOf)}`
          : ""}
        , cancer-relevant share above 0%; a share the cancer center has not reviewed is marked.
        Federal means paid by NIH, DoD, AHRQ, CDC, NSF, ARPA-H or the Administration for Community
        Living, or an NIH or DoD award that reaches Weill Cornell through another institution.
        Training grants, NSF graduate fellowships and center core grants are left out. A cancer grant held by a faculty member who is
        not a cancer center member is not counted.
      </p>
    </div>
  );
}

export function Tile({ big, title, sub }: { big: ReactNode; title: string; sub: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-3xl font-semibold tabular-nums">{big}</span>
      <b className="text-sm">{title}</b>
      <span className="text-muted-foreground text-[13px]">{sub}</span>
    </div>
  );
}
