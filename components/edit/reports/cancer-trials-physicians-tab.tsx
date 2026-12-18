/**
 * Report 30, Physicians tab (`lib/edit/cancer-trials-accrual.ts`): one row per
 * treating physician by year, and the share of current full-time faculty who
 * never enrolled a subject on a treatment trial. Behind its own switch
 * (REPORT_CANCER_TRIALS_PHYSICIANS): per-physician counts wait for an answer
 * on who may see them.
 */
import Link from "next/link";
import type { ReactNode } from "react";

import { AutoSubmitForm } from "@/components/edit/auto-submit-form";
import {
  accrualDepartments,
  DepartmentPicker,
  monthYear,
  PersonName,
} from "@/components/edit/reports/cancer-trials-accrual-tab";
import { longDate, N, Pill } from "@/components/edit/reports/cancer-open-trials-tab";
import { Tile } from "@/components/edit/reports/cancer-trials-summary-tab";
import { SCHOLAR_EXPORT_CAP } from "@/lib/api/export-scholars";
import type { ReportableUnitKind } from "@/lib/edit/cancer-center-reports";
import {
  facultyRows,
  firstFileYear,
  FIRST_YEAR,
  lastYear,
  physicianRows,
  type AccrualData,
  type ArrivalKey,
  type FacultyRow,
  type NeverKey,
  type PhysiciansParams,
} from "@/lib/edit/cancer-trials-accrual";
import { summaryScope } from "@/lib/edit/cancer-trials-summary";

const LIST = "physicians-list";
const NAMES = "physicians-names";
const SELECT =
  "border-apollo-border-strong bg-apollo-surface h-[34px] min-w-0 rounded-md border px-2 text-sm";
const TH = "px-3 py-2 font-semibold";
const fmt = (v: number) => v.toLocaleString("en-US");
const pct = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}%` : "");
const SMALL_UNIT = 10;

export function PhysiciansTab({
  data: d,
  params: p,
  kind,
  code,
  unitName,
  basePath,
  unitQuery,
}: {
  data: AccrualData;
  params: PhysiciansParams;
  kind: ReportableUnitKind;
  code: string;
  unitName: string;
  basePath: string;
  unitQuery: string;
}) {
  if (!d.accrual)
    return <p className="text-muted-foreground text-sm">Treating physician data is not loaded yet.</p>;

  const sub = kind === "center" ? p.subunit : "";
  const scope = summaryScope(kind, code, unitName, sub);
  const here = sub || unitName;
  const last = lastYear(d);
  const first = firstFileYear(d);
  const years = Array.from({ length: last - FIRST_YEAR + 1 }, (_, i) => FIRST_YEAR + i);
  const yl = (y: number) => (y === last ? `${y}*` : String(y));
  const arrive = p.arrive !== null && p.arrive >= FIRST_YEAR && p.arrive <= last ? p.arrive : last - 1;

  const q = (over: Record<string, string>, anchor: string, subunit = sub) => {
    const s = new URLSearchParams(`${unitQuery}&view=physicians`);
    if (subunit) s.set("subunit", subunit);
    if (p.who === "all") s.set("who", "all");
    if (arrive !== last - 1) s.set("arrive", String(arrive));
    for (const [k, v] of Object.entries(over)) if (v) s.set(k, v);
    return `${basePath}?${s.toString()}${anchor}`;
  };
  const physHref = (f: string) => q({ phys: f }, `#${LIST}`);
  const namesHref = (k: NeverKey, a: ArrivalKey, subunit = sub) =>
    q({ names: `${k}~${a}` }, `#${NAMES}`, subunit);

  const all = physicianRows(d, scope);
  const named = all.filter((r) => r.cwid);
  const unmatched = all.filter((r) => !r.cwid);
  const left = named.filter((r) => r.left);
  const totals = years.map((_, i) => all.reduce((s, r) => s + r.years[i], 0));
  const active = (i: number) => all.filter((r) => r.years[i] > 0).length;
  const yi = /^\d{4}$/.test(p.phys) ? Number(p.phys) - FIRST_YEAR : -1;
  const shown = all.filter((r) =>
    p.phys === "left" ? !!r.left : p.phys === "um" ? !r.cwid : yi >= 0 ? (r.years[yi] ?? 0) > 0 : true,
  );
  if (yi >= 0) shown.sort((a, b) => b.years[yi] - a.years[yi] || b.total - a.total);
  const shownTotals = years.map((_, i) => shown.reduce((s, r) => s + r.years[i], 0));
  const L = years.length - 1;
  const listLabel =
    p.phys === "left"
      ? "Treating physicians whose full-time appointment ended"
      : p.phys === "um"
        ? "Names not matched to a person"
        : yi >= 0
          ? `Treating physicians with a subject in ${yl(years[yi])}`
          : "Treating physicians";

  return (
    <div className="space-y-7" data-testid="trials-physicians">
      {kind === "center" ? (
        <DepartmentPicker
          departments={accrualDepartments(d)}
          value={sub}
          basePath={basePath}
          hidden={`${unitQuery}&view=physicians`}
        />
      ) : null}

      <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4" data-testid="physicians-tiles">
        <Tile
          big={named.length ? <N n={named.length} href={physHref("")} label="Treating physicians" /> : "0"}
          title="Treating physicians"
          sub={
            <>
              with a subject on a treatment trial, {FIRST_YEAR} to {last}
              {unmatched.length > 0 ? (
                <>
                  , plus{" "}
                  <Link href={physHref("um")} prefetch={false} className="underline-offset-2 hover:underline">
                    {unmatched.length} {unmatched.length === 1 ? "name" : "names"} not matched
                  </Link>
                </>
              ) : null}
            </>
          }
        />
        {[L - 1, L].map((i) => (
          <Tile
            key={i}
            big={totals[i] ? <N n={totals[i]} href={physHref(String(years[i]))} label={`Subjects in ${years[i]}`} /> : "0"}
            title={`Subjects in ${years[i]}`}
            sub={`${i === L ? `through ${longDate(d.accrual!.dataDate)}, ` : ""}with ${active(i)} ${active(i) === 1 ? "physician" : "physicians"}`}
          />
        ))}
        <Tile
          big={left.length ? <N n={left.length} href={physHref("left")} label="Full-time appointment ended" /> : "0"}
          title="Full-time appointment ended"
          sub="people who left stay in the counts"
        />
      </div>

      <p className="rounded-lg border border-dashed border-amber-300 bg-amber-50 px-4 py-3 text-sm">
        Goal: about 10% of new patients on a treatment trial. Share of new patients: waiting for new
        patient counts. No share is shown until they arrive.
      </p>

      {kind === "center" && !sub ? (
        <p className="text-muted-foreground text-sm" data-testid="physicians-never-pick">
          Faculty with no enrollment: pick a department above, or read the table of all departments
          at the end of this tab.
        </p>
      ) : (
        <Never
          rows={facultyRows(d, scope)}
          p={p}
          arrive={arrive}
          first={first}
          last={last}
          here={here}
          namesHref={namesHref}
          form={{ basePath, hidden: `${unitQuery}&view=physicians${sub ? `&subunit=${encodeURIComponent(sub)}` : ""}` }}
        />
      )}

      <section aria-label="Subjects by year" data-testid="physicians-years">
        <h2 className="text-sm font-semibold">
          Subjects on treatment trials by year, by the treating physician&rsquo;s department or division
        </h2>
        <p className="text-muted-foreground mb-3 text-[13px]">
          {here}. The treating physician&rsquo;s unit can differ from the unit that leads the trial and
          from the subject&rsquo;s disease team. Each number opens the physicians behind it.
        </p>
        {totals.every((n) => n === 0) ? (
          <p className="text-sm">No physician recorded in this unit has enrolled a subject on a treatment trial since {FIRST_YEAR}.</p>
        ) : (
          <ul className="max-w-[560px] space-y-1 text-sm">
            {years.map((y, i) => (
              <li key={y} className="grid grid-cols-[3.5rem_1fr_3rem] items-center gap-2">
                <span className="text-muted-foreground tabular-nums">{yl(y)}</span>
                <span className="bg-apollo-surface-2 h-4 rounded-sm" aria-hidden="true">
                  <span
                    className={`block h-4 rounded-sm ${y === last ? "bg-apollo-maroon/50" : "bg-apollo-maroon"}`}
                    style={{ width: `${(totals[i] / Math.max(1, ...totals)) * 100}%` }}
                  />
                </span>
                <span className="text-right tabular-nums">
                  {totals[i] ? <N n={totals[i]} href={physHref(String(y))} label={`Subjects in ${y}`} /> : "0"}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section id={LIST} className="scroll-mt-24" data-testid={LIST}>
        <h2 className="text-sm font-semibold">
          {listLabel} ({fmt(shown.length)}), by the treating physician&rsquo;s department and division
          {p.phys ? (
            <Link href={physHref("")} prefetch={false} className="text-muted-foreground ml-2 font-normal hover:underline">
              Show all {all.length}
            </Link>
          ) : null}
        </h2>
        <p className="text-muted-foreground mb-3 text-[13px]">
          One row per treating physician, not per trial PI and not per disease team. Unit is
          today&rsquo;s appointment, or the last one for people who left. A departure shows timing,
          not cause. The numbers in a row do not open a list: the source file holds a count per
          physician per year, not the subjects.
        </p>
        <p className="text-muted-foreground mb-3 text-[13px]" data-testid="physicians-export-note">
          Export: a sheet of named physicians is withheld above {SCHOLAR_EXPORT_CAP} people, never cut
          short. This unit names {all.length}, so the sheet is{" "}
          {all.length > SCHOLAR_EXPORT_CAP ? "withheld and the names read on screen only" : "included"}.
        </p>
        <div className="border-apollo-border overflow-x-auto rounded-lg border">
          <table className="w-full text-sm" data-testid="physicians-table">
            <thead>
              <tr className="bg-apollo-surface-2 text-muted-foreground text-[13px]">
                <th scope="col" className={`${TH} text-left`}>Treating physician</th>
                <th scope="col" className={`${TH} text-left`}>Department, division</th>
                {years.map((y) => (
                  <th key={y} scope="col" className="px-2 py-2 text-right font-semibold">{yl(y)}</th>
                ))}
                <th scope="col" className={`${TH} text-right`}>Total</th>
                <th scope="col" className={`${TH} text-left`}>
                  Share of new patients
                  <br />
                  <span className="font-normal">goal about 10%</span>
                </th>
              </tr>
            </thead>
            <tbody className="tabular-nums">
              <tr className="border-apollo-border border-t bg-amber-50">
                <td colSpan={years.length + 3} className="text-muted-foreground px-3 py-2 text-[13px]">
                  The share of new patients on a treatment trial, with the 10% goal marked, will appear
                  in the last column.
                </td>
                <td className="text-muted-foreground px-3 py-2 text-[13px]">waiting for new patient counts</td>
              </tr>
              {shown.length === 0 ? (
                <tr className="border-apollo-border border-t">
                  <td colSpan={years.length + 4} className="px-3 py-2">None.</td>
                </tr>
              ) : (
                shown.map((r) => (
                  <tr key={r.key} className="border-apollo-border border-t">
                    <td className="px-3 py-2">
                      <PersonName cwid={r.cwid} name={r.name} />
                      {r.cwid ? null : <Pill>name not matched</Pill>}
                      {r.left ? <Pill>full-time appointment ended {monthYear(r.left)}</Pill> : null}
                      {r.ended ? <Pill>not full-time; appointment ended {monthYear(r.ended)}</Pill> : null}
                    </td>
                    <td className="px-3 py-2">
                      {r.cwid ? [r.dept ?? "No department on file", r.div].filter(Boolean).join(", ") : "Not placed"}
                    </td>
                    {r.years.map((n, i) => (
                      <td key={i} className={`px-2 py-2 text-right ${i === yi ? "font-semibold" : ""}`}>{n || ""}</td>
                    ))}
                    <td className="px-3 py-2 text-right">{r.total}</td>
                    <td className="px-3 py-2" />
                  </tr>
                ))
              )}
              {shown.length > 0 ? (
                <tr className="border-apollo-border border-t font-semibold">
                  <th scope="row" colSpan={2} className="px-3 py-2 text-left">Total of the rows shown</th>
                  {shownTotals.map((n, i) => (
                    <td key={i} className="px-2 py-2 text-right">
                      {n ? <N n={n} href={physHref(p.phys || String(years[i]))} label={`Subjects in ${years[i]}`} /> : ""}
                    </td>
                  ))}
                  <td className="px-3 py-2 text-right">{fmt(shownTotals.reduce((a, b) => a + b, 0))}</td>
                  <td />
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </section>

      <AllDepartments d={d} kind={kind} unitName={unitName} p={p} namesHref={namesHref} last={last} />

      <p className="text-muted-foreground max-w-[760px] text-[13px]" role="note">
        * {last} through {longDate(d.accrual.dataDate)}. Sources: subjects by treating physician,
        treatment trials only. Unit: the treating physician&rsquo;s department and division in
        Scholars today, or the last one held by people who left. Enrollment ever: the same file back
        to {first}. Faculty counted: current full-time Weill Cornell Medicine faculty by primary
        department or division. Arrival is the earliest appointment start Scholars holds for the
        person. Medical degree: MD, DO, or a Bachelor of Medicine (MB, BM, MBBS, MBBCh) in the
        degrees shown after the name. New patient counts are not in any file loaded.
      </p>
    </div>
  );
}

const KEY_LABEL: Record<NeverKey, string> = {
  all: "Faculty counted",
  ever: "No enrollment ever",
  recent: "No enrollment in the last four years",
  year: "No enrollment this year",
};
const keyTest: Record<NeverKey, (f: FacultyRow) => boolean> = {
  all: () => true,
  ever: (f) => !f.ever,
  recent: (f) => !f.recent,
  year: (f) => !f.thisYear,
};

function Never({
  rows,
  p,
  arrive,
  first,
  last,
  here,
  namesHref,
  form,
}: {
  rows: readonly FacultyRow[];
  p: PhysiciansParams;
  arrive: number;
  first: number;
  last: number;
  here: string;
  namesHref: (k: NeverKey, a: ArrivalKey) => string;
  form: { basePath: string; hidden: string };
}) {
  const G = rows.filter((f) => p.who === "all" || f.md);
  const arr: Record<ArrivalKey, (f: FacultyRow) => boolean> = {
    any: () => true,
    new: (f) => (f.arrived ?? 0) >= arrive,
    old: (f) => (f.arrived ?? 0) < arrive,
  };
  const arrLabel: Record<ArrivalKey, string> = {
    any: "All",
    new: `Arrived in ${arrive} or later`,
    old: `Arrived before ${arrive}`,
  };
  const C = (k: NeverKey, a: ArrivalKey) => {
    const n = G.filter(arr[a]).filter(keyTest[k]).length;
    return n ? <N n={n} href={namesHref(k, a)} label={`${KEY_LABEL[k]}, ${arrLabel[a]}`} /> : <>0</>;
  };
  const count = (k: NeverKey, a: ArrivalKey = "any") => G.filter(arr[a]).filter(keyTest[k]).length;
  const listed = p.names ? G.filter(arr[p.names.arrival]).filter(keyTest[p.names.key]) : [];
  const yn = (b: boolean) => (b ? "Yes" : "No");

  return (
    <section className="space-y-4" data-testid="physicians-never">
      <div>
        <h2 className="text-sm font-semibold">
          Faculty with no enrollment on a treatment trial, {here}
        </h2>
        <p className="text-muted-foreground text-[13px]">
          Counted here: current full-time faculty{p.who === "md" ? " with a medical degree" : ""} whose
          primary department or division is {here}. Enrollment means a subject on a treatment trial
          with this person as treating physician, {first} to {last}.
        </p>
      </div>
      {rows.length < SMALL_UNIT ? (
        <p className="rounded-lg border border-dashed border-amber-300 bg-amber-50 px-4 py-3 text-sm">
          Fewer than ten faculty. Division records are unreliable for small units: read these shares
          with care until someone keeps a roster.
        </p>
      ) : null}
      <AutoSubmitForm action={form.basePath} className="group flex flex-wrap items-end gap-4">
        {[...new URLSearchParams(form.hidden).entries()].map(([k, v]) => (
          <input key={k} type="hidden" name={k} value={v} />
        ))}
        <label className="text-muted-foreground flex flex-col gap-1 text-[13px]">
          Faculty counted
          <select name="who" defaultValue={p.who} className={SELECT}>
            <option value="md">With a medical degree</option>
            <option value="all">All current full-time faculty</option>
          </select>
        </label>
        <label className="text-muted-foreground flex flex-col gap-1 text-[13px]">
          Split by arrival before or after
          <select name="arrive" defaultValue={String(arrive)} className={SELECT}>
            {Array.from({ length: last - FIRST_YEAR + 1 }, (_, i) => FIRST_YEAR + i).map((y) => (
              <option key={y}>{y}</option>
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

      <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4" data-testid="physicians-never-tiles">
        <Tile big={C("all", "any")} title="Faculty counted" sub={`current, full-time${p.who === "md" ? ", medical degree" : ""}`} />
        {(
          [
            ["ever", "No enrollment ever", `${first} to ${last}`],
            ["recent", `None since ${last - 3}`, `${last - 3} to ${last}`],
            ["year", `None in ${last}`, `${last} so far`],
          ] as const
        ).map(([k, t, s]) => (
          <Tile
            key={k}
            big={count(k) ? <N n={count(k)} href={namesHref(k, "any")} label={t} /> : "0"}
            title={t}
            sub={
              <>
                {pct(count(k), G.length)} of {C("all", "any")}, {s}
              </>
            }
          />
        ))}
      </div>

      <div className="border-apollo-border overflow-x-auto rounded-lg border">
        <table className="w-full text-sm" data-testid="physicians-arrival">
          <thead>
            <tr className="bg-apollo-surface-2 text-muted-foreground text-[13px]">
              <th scope="col" className={`${TH} text-left`}>Arrival</th>
              <th scope="col" className={`${TH} text-right`}>Faculty</th>
              <th scope="col" className={`${TH} text-right`}>No enrollment ever</th>
              <th scope="col" className={`${TH} text-right`}>None since {last - 3}</th>
              <th scope="col" className={`${TH} text-right`}>None in {last}*</th>
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {(["new", "old", "any"] as const).map((a) => (
              <tr key={a} className="border-apollo-border border-t">
                <th scope="row" className="px-3 py-2 text-left font-normal">{arrLabel[a]}</th>
                <td className="px-3 py-2 text-right">{C("all", a)}</td>
                {(["ever", "recent", "year"] as const).map((k) => (
                  <td key={k} className="px-3 py-2 text-right">
                    {C(k, a)}{" "}
                    <span className="text-muted-foreground">{pct(count(k, a), count("all", a))}</span>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {p.names ? (
        <div id={NAMES} className="scroll-mt-24" data-testid={NAMES}>
          <h3 className="mb-2 text-sm font-semibold">
            {KEY_LABEL[p.names.key]}
            {p.names.arrival === "any" ? "" : `, ${arrLabel[p.names.arrival].toLowerCase()}`} ({listed.length})
          </h3>
          <div className="border-apollo-border overflow-x-auto rounded-lg border">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-apollo-surface-2 text-muted-foreground text-[13px]">
                  <th scope="col" className={`${TH} text-left`}>Name, title</th>
                  <th scope="col" className={`${TH} text-right`}>Arrived</th>
                  <th scope="col" className={`${TH} text-left`}>Enrolled ever</th>
                  <th scope="col" className={`${TH} text-left`}>Since {last - 3}</th>
                  <th scope="col" className={`${TH} text-left`}>In {last}*</th>
                </tr>
              </thead>
              <tbody>
                {listed.length === 0 ? (
                  <tr className="border-apollo-border border-t"><td colSpan={5} className="px-3 py-2">None.</td></tr>
                ) : (
                  listed.map((f) => (
                    <tr key={f.cwid} className="border-apollo-border border-t">
                      <td className="px-3 py-2">
                        <PersonName cwid={f.cwid} name={f.name} />
                        {f.title ? (
                          <>
                            <br />
                            <span className="text-muted-foreground text-[13px]">{f.title}</span>
                          </>
                        ) : null}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums">{f.arrived ?? ""}</td>
                      <td className="px-3 py-2">{yn(f.ever)}</td>
                      <td className="px-3 py-2">{yn(f.recent)}</td>
                      <td className="px-3 py-2">{yn(f.thisYear)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
    </section>
  );
}

/** Every department with a treating physician since FIRST_YEAR. Totals only;
 *  outside the center view only the reader's own row links. */
function AllDepartments({
  d,
  kind,
  unitName,
  p,
  namesHref,
  last,
}: {
  d: AccrualData;
  kind: ReportableUnitKind;
  unitName: string;
  p: PhysiciansParams;
  namesHref: (k: NeverKey, a: ArrivalKey, subunit?: string) => string;
  last: number;
}) {
  const rows = accrualDepartments(d).map((dept) => {
    const G = facultyRows(d, summaryScope("center", "", "", dept)).filter((f) => p.who === "all" || f.md);
    return { dept, n: G.length, ever: G.filter((f) => !f.ever).length, recent: G.filter((f) => !f.recent).length, year: G.filter((f) => !f.thisYear).length };
  });
  const links = (dept: string) => kind === "center" || (kind === "department" && dept === unitName);
  const cell = (dept: string, k: NeverKey, n: number, of: number): ReactNode => (
    <>
      {n && links(dept) ? (
        <N n={n} href={namesHref(k, "any", kind === "center" ? dept : "")} label={`${dept}, ${KEY_LABEL[k]}`} />
      ) : (
        fmt(n)
      )}
      {k === "all" ? null : <span className="text-muted-foreground"> {pct(n, of)}</span>}
    </>
  );
  return (
    <section data-testid="physicians-all-departments">
      <h2 className="text-sm font-semibold">All departments, by the faculty member&rsquo;s primary department</h2>
      <p className="text-muted-foreground mb-3 text-[13px]">
        Totals only, departments with a treating physician since {FIRST_YEAR}. Follows the
        &ldquo;Faculty counted&rdquo; choice above{p.who === "md" ? " (with a medical degree)" : ""}.
      </p>
      <div className="border-apollo-border overflow-x-auto rounded-lg border">
        <table className="w-full text-sm">
          <thead>
            <tr className="bg-apollo-surface-2 text-muted-foreground text-[13px]">
              <th scope="col" className={`${TH} text-left`}>Department</th>
              <th scope="col" className={`${TH} text-right`}>Faculty counted</th>
              <th scope="col" className={`${TH} text-right`}>No enrollment ever</th>
              <th scope="col" className={`${TH} text-right`}>None since {last - 3}</th>
              <th scope="col" className={`${TH} text-right`}>None in {last}*</th>
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {rows.map((r) => (
              <tr key={r.dept} className={`border-apollo-border border-t ${r.dept === (p.subunit || unitName) ? "bg-sky-50" : ""}`}>
                <th scope="row" className="px-3 py-2 text-left font-normal">{r.dept}</th>
                <td className="px-3 py-2 text-right">{cell(r.dept, "all", r.n, r.n)}</td>
                <td className="px-3 py-2 text-right">{cell(r.dept, "ever", r.ever, r.n)}</td>
                <td className="px-3 py-2 text-right">{cell(r.dept, "recent", r.recent, r.n)}</td>
                <td className="px-3 py-2 text-right">{cell(r.dept, "year", r.year, r.n)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
