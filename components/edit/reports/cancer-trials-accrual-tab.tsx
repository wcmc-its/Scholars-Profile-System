/**
 * Report 30, Accrual tab (`lib/edit/cancer-trials-accrual.ts`): subjects on
 * treatment trials by year by the subject's disease team. Every count opens
 * the treating physician rows behind it. "Leave out" drops up to three
 * physicians from a second figure; the hand files carry no protocol, so it
 * works by physician, not by trial.
 */
import Link from "next/link";
import { AutoSubmitForm } from "@/components/edit/auto-submit-form";
import { longDate, N, Pill } from "@/components/edit/reports/cancer-open-trials-tab";
import { Tile } from "@/components/edit/reports/cancer-trials-summary-tab";
import { ScholarHoverCard } from "@/components/edit/scholar-hover-card";
import type { ReportableUnitKind } from "@/lib/edit/cancer-center-reports";
import { teamLabel } from "@/lib/edit/cancer-open-trials";
import {
  accrualCells,
  FIRST_YEAR,
  lastYear,
  NO_TEAM_TABLE,
  physicianName,
  sumCells,
  topPhysicians,
  type AccrualData,
  type AccrualParams,
  type Cell,
} from "@/lib/edit/cancer-trials-accrual";
import { summaryScope } from "@/lib/edit/cancer-trials-summary";

const LIST = "accrual-list";
const SELECT =
  "border-apollo-border-strong bg-apollo-surface h-[34px] min-w-0 rounded-md border px-2 text-sm";
const TH = "px-3 py-2 font-semibold";
const fmt = (v: number) => v.toLocaleString("en-US");

/** Departments with a treating physician who has a subject since FIRST_YEAR. */
export function accrualDepartments(d: AccrualData): string[] {
  const s = new Set<string>();
  for (const r of d.accrual?.rows ?? []) {
    const n = r.cwid && r.year >= FIRST_YEAR && r.subjects > 0 ? d.people.get(r.cwid)?.deptName : null;
    if (n) s.add(n);
  }
  return [...s].sort();
}

/** The center view's department picker, shared with the Physicians tab. */
export function DepartmentPicker({
  departments,
  value,
  basePath,
  hidden,
}: {
  departments: readonly string[];
  value: string;
  basePath: string;
  hidden: string;
}) {
  return (
    <AutoSubmitForm action={basePath} className="group flex flex-wrap items-end gap-3">
      {[...new URLSearchParams(hidden).entries()].map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v} />
      ))}
      <label className="text-muted-foreground flex flex-col gap-1 text-[13px]">
        Treating physician&rsquo;s department
        <select name="subunit" defaultValue={value} className={SELECT}>
          <option value="">Whole cancer center</option>
          {departments.map((x) => (
            <option key={x}>{x}</option>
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
  );
}

export function PersonName({ cwid, name }: { cwid: string | null; name: string }) {
  return cwid ? (
    <ScholarHoverCard cwid={cwid}>
      <span className="cursor-default underline decoration-dotted underline-offset-2">{name}</span>
    </ScholarHoverCard>
  ) : (
    <>{name}</>
  );
}

const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
export const monthYear = (ym: string) => `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;

export function AccrualTab({
  data: d,
  params: p,
  kind,
  code,
  unitName,
  basePath,
  unitQuery,
}: {
  data: AccrualData;
  params: AccrualParams;
  kind: ReportableUnitKind;
  code: string;
  unitName: string;
  basePath: string;
  unitQuery: string;
}) {
  if (!d.accrual || !d.team)
    return <p className="text-muted-foreground text-sm">Accrual data is not loaded yet.</p>;

  const sub = kind === "center" ? p.subunit : "";
  const cells = accrualCells(d, summaryScope(kind, code, unitName, sub));
  const last = lastYear(d);
  const years = Array.from({ length: last - FIRST_YEAR + 1 }, (_, i) => FIRST_YEAR + i);
  const yl = (y: number) => (y === last ? `${y}*` : String(y));
  const range = `${FIRST_YEAR} to ${last} (through ${longDate(d.accrual.dataDate)})`;
  const top = topPhysicians(cells);
  const leave = new Set(p.leave.filter((k) => top.some((t) => t.key === k)));
  const who = [...leave].map((k) => physicianName(d, k)).join(" and ");
  const kept = (c: Cell) => !leave.has(c.key);

  const base = `${basePath}?${unitQuery}&view=accrual${sub ? `&subunit=${encodeURIComponent(sub)}` : ""}${[...leave].map((k) => `&leave=${encodeURIComponent(k)}`).join("")}`;
  const listHref = (team: string | null, y: number | null, key: string | null, without: boolean) =>
    `${base}&lt=${encodeURIComponent(team ?? "all")}${y ? `&ly=${y}` : ""}${key ? `&lp=${encodeURIComponent(key)}` : ""}${without ? "&lw=1" : ""}#${LIST}`;
  const match = (team: string | null, y: number | null) => (c: Cell) =>
    (team === null || c.team === team) && (y === null || c.year === y);

  /** A count, and when someone is left out a second figure without them. */
  const fig = (team: string | null, y: number | null) => {
    const a = sumCells(cells, match(team, y));
    const b = sumCells(cells, (c) => match(team, y)(c) && kept(c));
    const label = `${team ? teamLabel(team) : "All disease teams"}, ${y ?? "all years"}`;
    return (
      <>
        {a === 0 ? "0" : <N n={a} href={listHref(team, y, null, false)} label={label} />}
        {leave.size > 0 && a !== b ? (
          <span className="text-muted-foreground">
            {" / "}
            {b === 0 ? "0" : <N n={b} href={listHref(team, y, null, true)} label={`${label}, leaving out ${who}`} />}
          </span>
        ) : null}
      </>
    );
  };

  const teamTotals = new Map<string, number>();
  for (const c of cells) teamTotals.set(c.team, (teamTotals.get(c.team) ?? 0) + c.n);
  const teams = [...teamTotals]
    .filter(([t]) => t !== NO_TEAM_TABLE)
    .sort((a, b) => b[1] - a[1] || teamLabel(a[0]).localeCompare(teamLabel(b[0])))
    .map(([t]) => t);
  const tablesLoaded = new Set(d.team.rows.map((r) => r.team));
  const gynSent = [...tablesLoaded].some((t) => /GYN/i.test(t));
  const none = teamTotals.get(NO_TEAM_TABLE) ?? 0;
  const byYear = years.map((y) => sumCells(cells, match(null, y)));
  const peak = years[byYear.indexOf(Math.max(...byYear))];

  return (
    <div className="space-y-7" data-testid="trials-accrual">
      {kind === "center" ? (
        <DepartmentPicker
          departments={accrualDepartments(d)}
          value={sub}
          basePath={basePath}
          hidden={`${unitQuery}&view=accrual`}
        />
      ) : null}

      <div className="border-apollo-border space-y-2 rounded-lg border p-4 text-sm">
        <p>
          <b>Group by</b> the subject&rsquo;s disease team.{" "}
          <Pill>department, division, campus and sponsor type are not available until the feed</Pill>
        </p>
        <p>
          <b>Protocol type</b> Treatment. <Pill>other types are not available until the feed</Pill>
        </p>
        {top.length > 0 ? (
          <AutoSubmitForm action={basePath} className="group flex flex-wrap items-baseline gap-x-5 gap-y-1">
            {[...new URLSearchParams(`${unitQuery}&view=accrual${sub ? `&subunit=${encodeURIComponent(sub)}` : ""}`).entries()].map(
              ([k, v]) => (
                <input key={k} type="hidden" name={k} value={v} />
              ),
            )}
            <b>Leave out</b>
            {top.map((t) => (
              <span key={t.key}>
                <label>
                  <input type="checkbox" name="leave" value={t.key} defaultChecked={leave.has(t.key)} />{" "}
                  {physicianName(d, t.key)}
                </label>{" "}
                <span className="text-muted-foreground">
                  (<N n={t.n} href={listHref(null, null, t.key, false)} label={`${physicianName(d, t.key)}, all years`} /> subjects)
                </span>
              </span>
            ))}
            <button
              type="submit"
              className="border-foreground/40 hover:bg-apollo-surface-2 rounded border px-3 py-1 text-sm group-data-[hydrated=true]:hidden"
            >
              Show
            </button>
          </AutoSubmitForm>
        ) : null}
        <p className="text-muted-foreground text-[13px]">
          The files carry no protocol, so trials cannot be left out yet: this leaves out a treating
          physician instead, from the three with the most subjects in view. Where two figures appear,
          the first counts everyone and the second leaves out the physicians ticked here.
        </p>
      </div>

      <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4" data-testid="accrual-tiles">
        <Tile big={fig(null, last - 1)} title={`Subjects on treatment trials, ${last - 1}`} sub="the last full year" />
        <Tile big={fig(null, last)} title={`Subjects on treatment trials, ${last}`} sub={`through ${longDate(d.accrual.dataDate)}`} />
        <Tile big={fig(null, peak)} title={`Highest year, ${peak}`} sub={`of ${range}`} />
        <Tile
          big={<Pill>waiting for new patient counts</Pill>}
          title="Share of new patients on a treatment trial"
          sub="the goal is about 10%; the share will appear here"
        />
      </div>

      {none > 0 ? (
        <p className="rounded-lg border border-dashed border-amber-300 bg-amber-50 px-4 py-3 text-sm" data-testid="accrual-no-team">
          <b className="mr-1 text-lg tabular-nums">
            <N n={none} href={listHref(NO_TEAM_TABLE, null, null, false)} label="Subjects in no team table" />
          </b>
          subjects from {range} are in the all-treatment file and in none of the{" "}
          <Link href="#accrual-teams" className="underline-offset-2 hover:underline">
            {tablesLoaded.size}
          </Link>{" "}
          team tables loaded{gynSent ? "" : "; no gynecologic oncology table was loaded"}. They are
          counted in the totals and shown as their own row.
        </p>
      ) : null}

      <section aria-label="Subjects by year, all disease teams" data-testid="accrual-years">
        <h2 className="text-sm font-semibold">Subjects on treatment trials by year, all disease teams together</h2>
        <p className="text-muted-foreground mb-3 text-[13px]">
          {kind === "center" && !sub
            ? "Every treating physician."
            : `Treating physicians in ${sub || unitName} (today's department or division, or the last one for people who left).`}
          {leave.size > 0 ? ` The light part of each bar is ${who}, left out of the second figure.` : ""}
        </p>
        <ul className="max-w-[640px] space-y-1 text-sm">
          {years.map((y, i) => {
            const max = Math.max(1, ...byYear);
            const b = sumCells(cells, (c) => c.year === y && kept(c));
            return (
              <li key={y} className="grid grid-cols-[3.5rem_1fr_6rem] items-center gap-2">
                <span className="text-muted-foreground tabular-nums">{yl(y)}</span>
                <span className="bg-apollo-surface-2 flex h-4 rounded-sm" aria-hidden="true">
                  <span className={`block h-4 rounded-l-sm ${y === last ? "bg-apollo-maroon/50" : "bg-apollo-maroon"}`} style={{ width: `${(b / max) * 100}%` }} />
                  <span className="block h-4 bg-slate-400" style={{ width: `${((byYear[i] - b) / max) * 100}%` }} />
                </span>
                <span className="text-right tabular-nums">
                  {fig(null, y)}
                </span>
              </li>
            );
          })}
        </ul>
      </section>

      <section id="accrual-teams" className="scroll-mt-24">
        <h2 className="text-sm font-semibold">By the subject&rsquo;s disease team</h2>
        <p className="text-muted-foreground mb-3 text-[13px]">
          The disease team belongs to the subject. It is not the treating physician&rsquo;s department
          or division, and not the trial&rsquo;s. Each number opens the treating physician rows behind it.
        </p>
        <div className="border-apollo-border overflow-x-auto rounded-lg border">
          <table className="w-full text-sm" data-testid="accrual-by-team">
            <thead>
              <tr className="bg-apollo-surface-2 text-muted-foreground text-[13px]">
                <th scope="col" className={`${TH} text-left`}>Subject&rsquo;s disease team</th>
                {years.map((y) => (
                  <th key={y} scope="col" className={`${TH} text-right`}>{yl(y)}</th>
                ))}
                <th scope="col" className={`${TH} text-right`}>Total</th>
              </tr>
            </thead>
            <tbody className="tabular-nums">
              {[...teams, ...(none > 0 ? [NO_TEAM_TABLE] : [])].map((t) => (
                <tr key={t} className={`border-apollo-border border-t ${p.list?.team === t ? "bg-sky-50" : ""}`}>
                  <th scope="row" className="px-3 py-2 text-left font-normal">
                    {t === NO_TEAM_TABLE ? "In no team table" : teamLabel(t)}
                  </th>
                  {years.map((y) => (
                    <td key={y} className="px-3 py-2 text-right">{fig(t, y)}</td>
                  ))}
                  <td className="px-3 py-2 text-right font-medium">{fig(t, null)}</td>
                </tr>
              ))}
              <tr className="border-apollo-border border-t font-semibold">
                <th scope="row" className="px-3 py-2 text-left">All treatment trials</th>
                {years.map((y) => (
                  <td key={y} className="px-3 py-2 text-right">{fig(null, y)}</td>
                ))}
                <td className="px-3 py-2 text-right">{fig(null, null)}</td>
              </tr>
              <tr className="border-apollo-border border-t">
                <th scope="row" className="px-3 py-2 text-left font-normal">
                  Share of new patients on a treatment trial
                  <br />
                  <span className="text-muted-foreground text-[13px]">goal: about 10%</span>
                </th>
                <td colSpan={years.length + 1} className="text-muted-foreground px-3 py-2 text-[13px]">
                  <Pill>waiting for new patient counts</Pill> The share for each team and year, with the
                  10% mark, will appear here once the feed carries new patients per treating physician.
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      {p.list ? <PhysicianList d={d} cells={cells} list={p.list} leave={leave} years={years} yl={yl} last={last} closeHref={base} who={who} /> : null}

      <p className="text-muted-foreground max-w-[760px] text-[13px]" role="note">
        * {last} through {longDate(d.accrual.dataDate)}. Sources: subjects by treating physician on
        treatment trials, one export per disease team (the subject&rsquo;s Oncology Group, data through{" "}
        {longDate(d.team.dataDate)}) and one for all treatment trials. Counts are subjects who went on
        a treatment trial, not patients seen. The files do not separate Manhattan, Brooklyn and
        Queens, and carry no protocol, department or sponsor, which is why only the disease team
        grouping works here. Rows with no treating physician recorded are left out.
      </p>
    </div>
  );
}

function PhysicianList({
  d,
  cells,
  list,
  leave,
  years,
  yl,
  last,
  closeHref,
  who,
}: {
  d: AccrualData;
  cells: readonly Cell[];
  list: NonNullable<AccrualParams["list"]>;
  leave: ReadonlySet<string>;
  years: readonly number[];
  yl: (y: number) => string;
  last: number;
  closeHref: string;
  who: string;
}) {
  const team = list.team === "all" ? null : list.team;
  const without = list.without && leave.size > 0;
  const rows = new Map<string, { key: string; team: string; y: Map<number, number>; total: number }>();
  for (const c of cells) {
    if ((team !== null && c.team !== team) || (list.year !== null && c.year !== list.year)) continue;
    if ((list.key !== null && c.key !== list.key) || (without && leave.has(c.key))) continue;
    const k = `${c.key}|${c.team}`;
    const r = rows.get(k) ?? { key: c.key, team: c.team, y: new Map(), total: 0 };
    r.y.set(c.year, (r.y.get(c.year) ?? 0) + c.n);
    r.total += c.n;
    rows.set(k, r);
  }
  const L = [...rows.values()].sort(
    (a, b) => b.total - a.total || physicianName(d, a.key).localeCompare(physicianName(d, b.key)),
  );
  const ys = list.year !== null ? [list.year] : years;
  const total = L.reduce((s, r) => s + r.total, 0);
  const label = [
    list.key ? physicianName(d, list.key) : null,
    team === NO_TEAM_TABLE ? "In no team table" : team ? teamLabel(team) : "All disease teams",
    list.year !== null ? (list.year === last ? `${last} (partial year)` : String(list.year)) : `${FIRST_YEAR} to ${last}`,
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <section id={LIST} className="scroll-mt-24" data-testid={LIST}>
      <h2 className="text-sm font-semibold">
        {label}
        {without ? `, leaving out ${who}` : ""}: {fmt(total)} subjects in {fmt(L.length)}{" "}
        {L.length === 1 ? "row" : "rows"}{" "}
        <Link href={closeHref} prefetch={false} className="text-muted-foreground ml-2 font-normal hover:underline">
          Close list
        </Link>
      </h2>
      <p className="text-muted-foreground mb-3 text-[13px]">
        One row per treating physician within the subject&rsquo;s disease team. A count opens
        physician rows, never subjects: the files hold a count per physician per year.
      </p>
      <div className="border-apollo-border overflow-x-auto rounded-lg border">
        <table className="w-full text-sm">
          <thead>
            <tr className="bg-apollo-surface-2 text-muted-foreground text-[13px]">
              <th scope="col" className={`${TH} text-left`}>Treating physician</th>
              <th scope="col" className={`${TH} text-left`}>Subject&rsquo;s disease team</th>
              {ys.map((y) => (
                <th key={y} scope="col" className={`${TH} text-right`}>{yl(y)}</th>
              ))}
              {ys.length > 1 ? <th scope="col" className={`${TH} text-right`}>Total</th> : null}
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {L.length === 0 ? (
              <tr><td colSpan={ys.length + 3} className="px-3 py-2">No rows.</td></tr>
            ) : (
              L.map((r) => {
                const cwid = r.key.startsWith("name:") ? null : r.key;
                const f = cwid ? d.facts.get(cwid) : undefined;
                return (
                  <tr key={`${r.key}|${r.team}`} className="border-apollo-border border-t">
                    <td className="px-3 py-2 whitespace-nowrap">
                      <PersonName cwid={cwid} name={physicianName(d, r.key)} />
                      {cwid ? null : <Pill>name not matched</Pill>}
                      {f?.left ? <Pill>full-time to {monthYear(f.left)}</Pill> : null}
                    </td>
                    <td className="px-3 py-2">{r.team === NO_TEAM_TABLE ? "In no team table" : teamLabel(r.team)}</td>
                    {ys.map((y) => (
                      <td key={y} className="px-3 py-2 text-right">{r.y.get(y) || ""}</td>
                    ))}
                    {ys.length > 1 ? <td className="px-3 py-2 text-right">{r.total}</td> : null}
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

