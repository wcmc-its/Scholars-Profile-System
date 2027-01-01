"use client";

/**
 * The Funding Opportunities dashboard (`/edit/funding-insights`). Every grant arrives with the
 * page, so the filters run here and stay in the address. Every number opens the list it counts.
 * Mockup approved 2026-12-29.
 */
import Link from "next/link";
import { type ReactNode, useState } from "react";

import { DownloadAnswers, DownloadMatches } from "@/components/edit/funding-download";
import { GrantBestPeople, useGrantPeople } from "@/components/edit/grant-best-people";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  BOXES,
  byDeadline,
  daysBetween,
  DEADLINE_BANDS,
  FILTERS,
  type FundingUse,
  GRANT_STATES,
  type GrantState,
  type InsightGrant,
  type InsightParams,
  onTime,
  passes,
  reachOf,
  type UseItem,
  weekOf,
  weeksTo,
} from "@/lib/funding/insights";
import { formatDue, formatUsd } from "@/lib/match-display";

const LINK = "text-[var(--color-accent-slate)] hover:underline";
const MUTED = "text-muted-foreground";
const CARD =
  "border-apollo-border bg-apollo-surface mb-[18px] rounded-[var(--apollo-radius-card)] border px-5 py-5 shadow-[var(--apollo-shadow-card)]";
const TH =
  "text-muted-foreground border-apollo-border-strong border-b py-1.5 pr-3 text-left align-bottom font-medium";
const TD = "border-apollo-border border-b py-2 pr-3 align-top";
const NUM = "text-right whitespace-nowrap";
const TABLE = "w-full border-collapse text-[13px] tabular-nums";
const NOTE = "bg-apollo-surface-2 max-w-[78ch] rounded-lg px-3.5 py-3 text-sm";

/** Gray where we can't say if a grant was on time. Checked for color blindness. */
const ON_TIME = "#2f74b5";
const LATE = "#c07a1a";
const UNKNOWN = "#a39c93";

/** The one-time first read of funders' own pages, not normal weeks. */
const FIRST_LOAD = new Set(["2026-12-14", "2026-12-21"]);

type List = { title: string; grants?: InsightGrant[]; items?: UseItem[] };
const sizeOf = (l: List) => (l.grants ?? l.items ?? []).length;
const fmt = (n: number) => n.toLocaleString("en-US");
const shortDay = (d: string) =>
  new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

export function FundingInsights({
  grants,
  use,
  pipeline,
  superuser = false,
  viewAs = false,
  today,
  initial,
}: {
  grants: InsightGrant[];
  use: FundingUse | null;
  /** The viewer may see Pipeline health. The server sends its grants only then. */
  pipeline: boolean;
  /** May download the whole school's matches. The route checks again. */
  superuser?: boolean;
  /** Answers can't be downloaded then. */
  viewAs?: boolean;
  today: string;
  initial: InsightParams;
}) {
  const [params, setParams] = useState<InsightParams>(initial);
  const [list, setList] = useState<List | null>(null);
  const weeks = weeksTo(today);
  // The latest full week.
  const [week, setWeek] = useState(weeks[weeks.length - 2]);
  const onPipeline = pipeline && params.tab === "pipeline";

  function set(key: string, value: string) {
    const next = Object.fromEntries(
      Object.entries({ ...params, [key]: value }).filter(([, v]) => v),
    );
    setParams(next);
    const q = new URLSearchParams(next).toString();
    window.history.replaceState(null, "", q ? `?${q}` : window.location.pathname);
  }
  function clear() {
    const tab: InsightParams = params.tab ? { tab: params.tab } : {};
    setParams(tab);
    window.history.replaceState(
      null,
      "",
      params.tab ? `?tab=${params.tab}` : window.location.pathname,
    );
  }

  const base = grants.filter((g) => (onPipeline ? isNew(g, weeks) : g.live));
  const shown = base.filter((g) => passes(g, params, today));

  const areas = [...new Set(grants.flatMap((g) => (g.area ? [g.area] : [])))].sort();
  const menus = [
    ...FILTERS,
    {
      key: "area",
      label: "Research area",
      options: areas.map((a) => ({ value: a, label: a, test: (g: InsightGrant) => g.area === a })),
    },
  ];
  const filtered = Object.keys(params).some((k) => k !== "tab");

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <h1 className="text-[30px] leading-tight font-semibold tracking-[-.01em]">
          Funding Opportunities
        </h1>
        {superuser ? (
          <div className="flex flex-wrap gap-2">
            <DownloadMatches />
            {viewAs ? null : <DownloadAnswers />}
          </div>
        ) : null}
      </div>
      <p className={`${MUTED} mt-1 mb-4 text-sm`}>
        Are open grants reaching the right faculty while there is still time to apply? To look for a
        grant, use{" "}
        <Link href="/edit/funding" className={LINK}>
          Browse grants
        </Link>
        .
      </p>

      {pipeline ? (
        <nav
          aria-label="Sections"
          className="border-apollo-border-strong mb-4 flex gap-6 border-b text-sm"
        >
          {[
            ["", "Reach and deadlines"],
            ["pipeline", "Pipeline health"],
          ].map(([value, label]) => {
            const active = onPipeline === (value === "pipeline");
            return (
              <button
                key={label}
                type="button"
                aria-current={active ? "page" : undefined}
                onClick={() => set("tab", value)}
                className={`py-2 ${active ? "font-semibold shadow-[inset_0_-2px_var(--apollo-maroon)]" : MUTED}`}
              >
                {label}
              </button>
            );
          })}
        </nav>
      ) : null}

      <div
        role="group"
        aria-label="Filters"
        className="mb-5 flex flex-wrap items-end gap-x-2.5 gap-y-2"
      >
        {menus.map(({ key, label, options }) => {
          const pool = base.filter((g) => passes(g, params, today, key));
          return (
            <label key={key} className={`${MUTED} text-xs`}>
              {label}
              <select
                value={params[key] ?? ""}
                onChange={(e) => set(key, e.target.value)}
                className={`text-foreground block h-8 w-[132px] rounded-md border px-1.5 text-[13px] ${params[key] ? "bg-apollo-slate-tint border-[var(--color-accent-slate)]" : "bg-apollo-surface border-apollo-border-strong"}`}
              >
                <option value="">{key === "added" ? "Any time" : "All"}</option>
                {options.map((o) => {
                  const n = pool.filter((g) => o.test(g, today)).length;
                  return n > 0 || params[key] === o.value ? (
                    <option key={o.value} value={o.value}>
                      {o.label} ({fmt(n)})
                    </option>
                  ) : null;
                })}
              </select>
            </label>
          );
        })}
        <div className="flex flex-wrap gap-x-3">
          {BOXES.map(([key, label]) => (
            <label
              key={key}
              className="flex h-8 items-center gap-1.5 text-[13px] whitespace-nowrap"
            >
              <input
                type="checkbox"
                checked={Boolean(params[key])}
                onChange={(e) => set(key, e.target.checked ? "1" : "")}
                className="size-4 accent-[var(--color-accent-slate)]"
              />
              {label}
            </label>
          ))}
        </div>
        {filtered ? (
          <button type="button" onClick={clear} className={`${LINK} h-8 text-[13px]`}>
            Clear filters
          </button>
        ) : null}
      </div>

      {onPipeline ? (
        <Pipeline
          grants={shown}
          today={today}
          weeks={weeks}
          week={week}
          setWeek={setWeek}
          open={setList}
        />
      ) : (
        <>
          <Reach grants={shown} today={today} prizes={Boolean(params.prizes)} open={setList} />
          {use ? <Use use={use} open={setList} /> : null}
        </>
      )}

      <Dialog open={list !== null} onOpenChange={(o) => (o ? null : setList(null))}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-5xl">
          <DialogTitle className="pr-8 leading-snug">{list?.title}</DialogTitle>
          <DialogDescription>{list ? `${fmt(sizeOf(list))} in this list` : ""}</DialogDescription>
          {list?.grants ? (
            <GrantTable grants={list.grants} today={today} posted={onPipeline} />
          ) : null}
          {list?.items ? (
            <table className={TABLE}>
              <tbody>
                {list.items.map((x, i) => (
                  <tr key={i}>
                    <td className={TD}>{x.label}</td>
                    <td className={`${TD} ${NUM}`}>{formatDue(x.day)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}

const isNew = (g: InsightGrant, weeks: string[]) => g.seen !== null && g.seen >= weeks[0];

type Open = (l: List) => void;

/** A count that opens what it counts. */
function Count({ list, open, big }: { list: List; open: Open; big?: boolean }) {
  const n = sizeOf(list);
  const size = big ? "block text-[34px] leading-tight font-semibold tabular-nums" : "tabular-nums";
  if (n === 0) return <span className={size}>0</span>;
  return (
    <button
      type="button"
      aria-label={`${list.title}: ${fmt(n)}, open list`}
      onClick={() => open(list)}
      className={`${LINK} ${size}`}
    >
      {fmt(n)}
    </button>
  );
}

function Due({ g, today }: { g: InsightGrant; today: string }) {
  if (!g.due) return <>{g.allYear ? "Open all year" : "No date given"}</>;
  const n = daysBetween(today, g.due);
  const when = !g.live ? "Closed" : n <= 0 ? "today" : n === 1 ? "tomorrow" : `in ${fmt(n)} days`;
  return (
    <>
      <b className="font-semibold">{formatDue(g.due)}</b>
      <span className={`${MUTED} block`}>{when}</span>
    </>
  );
}

const Tag = ({ children }: { children: ReactNode }) => (
  <span className="border-apollo-amber-tint-border bg-apollo-amber-tint text-apollo-amber ml-1.5 rounded-md border px-1.5 text-xs whitespace-nowrap">
    {children}
  </span>
);

function GrantName({ g }: { g: InsightGrant }) {
  return (
    <>
      {g.url ? (
        <a href={g.url} target="_blank" rel="noopener noreferrer" className={LINK}>
          {g.title}
        </a>
      ) : (
        g.title
      )}
      <span className={`${MUTED} block`}>
        {g.sponsor}
        {g.limited ? <Tag>Limited submission</Tag> : null}
        {g.forecast ? <Tag>Not open yet</Tag> : null}
      </span>
    </>
  );
}

function FitPeople({ id }: { id: string }) {
  const result = useGrantPeople(id);
  if (result === null) return <p className={`${MUTED} text-sm`}>Loading people…</p>;
  if (result === "failed" || result.state === "unread")
    return <p className="text-sm">The people didn&rsquo;t load. Close this and try again.</p>;
  return <GrantBestPeople opportunityId={id} result={result} />;
}

/** How many people fit, opening who they are over the list it sits in. */
function Fits({ g }: { g: InsightGrant }) {
  const label = g.strong
    ? `${fmt(g.strong)} strong ${g.strong === 1 ? "fit" : "fits"}`
    : "Worth a look only";
  return (
    <Dialog>
      <DialogTrigger aria-label={`${g.title}: ${label}, open people`} className={`${LINK} block`}>
        {label}
      </DialogTrigger>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-3xl">
        <DialogTitle className="pr-8 leading-snug">{g.title}</DialogTitle>
        <DialogDescription>{g.sponsor}</DialogDescription>
        <div>
          <FitPeople id={g.id} />
        </div>
      </DialogContent>
    </Dialog>
  );
}

function GrantTable({
  grants,
  today,
  posted,
}: {
  grants: InsightGrant[];
  today: string;
  posted?: boolean;
}) {
  return (
    <div className="overflow-x-auto">
      <table className={`${TABLE} min-w-[760px]`}>
        <thead>
          <tr>
            <th className={TH}>Deadline</th>
            <th className={TH}>Grant</th>
            <th className={TH}>Who can apply</th>
            <th className={`${TH} ${NUM}`}>Up to</th>
            <th className={TH}>On our list</th>
            <th className={TH}>Status</th>
          </tr>
        </thead>
        <tbody>
          {grants.map((g) => (
            <tr key={g.id}>
              <td className={`${TD} whitespace-nowrap`}>
                <Due g={g} today={today} />
              </td>
              <td className={`${TD} [overflow-wrap:anywhere]`}>
                <GrantName g={g} />
              </td>
              <td className={TD}>
                {g.who.join(", ") || <span className={MUTED}>Not stated</span>}
              </td>
              <td className={`${TD} ${NUM}`}>
                {g.amount ? formatUsd(g.amount) : <span className={MUTED}>Not given</span>}
              </td>
              <td className={`${TD} whitespace-nowrap`}>
                {formatDue(g.seen) ?? <span className={MUTED}>Not known</span>}
                {posted && g.posted ? (
                  <span className={`${MUTED} block`}>Posted {formatDue(g.posted)}</span>
                ) : null}
              </td>
              <td className={`${TD} whitespace-nowrap`}>
                {GRANT_STATES[g.state]}
                {g.state === "matched" ? <Fits g={g} /> : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The first rows, with the rest one click away. */
function ShortTable({
  list,
  today,
  open,
  posted,
}: {
  list: List & { grants: InsightGrant[] };
  today: string;
  open: Open;
  posted?: boolean;
}) {
  const { grants } = list;
  if (grants.length === 0) return <p className={NOTE}>None with these filters.</p>;
  return (
    <>
      <GrantTable grants={grants.slice(0, 10)} today={today} posted={posted} />
      {grants.length > 10 ? (
        <button type="button" onClick={() => open(list)} className={`${LINK} mt-3 text-sm`}>
          Show all {fmt(grants.length)}
        </button>
      ) : null}
    </>
  );
}

function Lead({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="px-[18px] py-4">
      <h2 className="text-[13px] font-medium">{title}</h2>
      {children}
    </div>
  );
}

function Reach({
  grants,
  today,
  prizes,
  open,
}: {
  grants: InsightGrant[];
  today: string;
  prizes: boolean;
  open: Open;
}) {
  const r = reachOf(grants, today);
  const compared = r.people.length - r.ready.length;
  const unreadSoon = r.attention.filter((g) => g.state === "unread");
  const soonest = r.attention.filter((g) => g.due !== null && daysBetween(today, g.due) <= 14);
  const share = r.people.length ? (r.matched.length / r.people.length) * 100 : 0;
  const states = (Object.keys(GRANT_STATES) as GrantState[]).filter((s) => s !== "prize" || prizes);
  const most = Math.max(1, ...states.map((s) => grants.filter((g) => g.state === s).length));
  const small = `${MUTED} mt-1 text-[13px]`;
  return (
    <>
      <div className="border-apollo-border bg-apollo-surface divide-apollo-border mb-[18px] grid divide-y rounded-[var(--apollo-radius-card)] border shadow-[var(--apollo-shadow-card)] sm:grid-cols-2 lg:grid-cols-4 lg:divide-x lg:divide-y-0">
        <Lead title="Live grants our faculty can apply for">
          <Count
            big
            open={open}
            list={{ title: "Live grants our faculty can apply for", grants: r.canApply }}
          />
          <p className={small}>
            Another <Count open={open} list={{ title: "Open to any field", grants: r.anyField }} />{" "}
            are open to any field, so we don&rsquo;t match them to people.
          </p>
          {r.unread.length > 0 ? (
            <p className={small}>
              Not counted: <Count open={open} list={{ title: "Not processed", grants: r.unread }} />{" "}
              not processed yet, so we can&rsquo;t say who can apply.
            </p>
          ) : null}
        </Lead>
        <Lead title="Matched to faculty">
          <Count big open={open} list={{ title: "Matched to faculty", grants: r.matched }} />
          <p className={small}>
            {r.people.length > 0
              ? `${share > 0 && share < 10 ? share.toFixed(1) : Math.round(share)}% of ${fmt(r.people.length)}.`
              : ""}
            {compared < (r.people.length + r.unread.length) / 2
              ? " Most grants have not been compared with our faculty yet."
              : ""}
          </p>
        </Lead>
        <Lead title="Due within 30 days, not matched">
          <Count
            big
            open={open}
            list={{ title: "Due within 30 days, not matched", grants: r.attention }}
          />
          <p className={small}>
            <Count
              open={open}
              list={{ title: "Due within 14 days, not matched", grants: soonest }}
            />{" "}
            of them are due within 14 days.
          </p>
          {unreadSoon.length > 0 ? (
            <p className={small}>
              <Count
                open={open}
                list={{ title: "Due within 30 days, not processed", grants: unreadSoon }}
              />{" "}
              {unreadSoon.length === 1 ? "is" : "are"} not processed yet, so some may be closed to
              us.
            </p>
          ) : null}
        </Lead>
        <Lead title="Closed before we matched them">
          <span className={`${MUTED} block py-1.5 text-xl font-semibold`}>Not counted yet</span>
          <p className={small}>Counting starts the day matching goes live.</p>
        </Lead>
      </div>

      <section className={CARD}>
        <h2 className="text-[17px] font-semibold">Needs attention</h2>
        <p className={`${MUTED} mt-0.5 mb-3 text-sm`}>
          Not matched to anyone yet, soonest deadline first.
          {r.forecasts.length > 0 ? (
            <>
              {" "}
              Not shown:{" "}
              <Count
                open={open}
                list={{ title: "Federal forecasts due within 30 days", grants: r.forecasts }}
              />{" "}
              federal {r.forecasts.length === 1 ? "forecast" : "forecasts"}, not open yet, with
              estimated dates.
            </>
          ) : null}
        </p>
        <ShortTable
          list={{ title: "Needs attention", grants: r.attention }}
          today={today}
          open={open}
        />
      </section>

      <section className={`${CARD} grid gap-8 md:grid-cols-2`}>
        <div className="min-w-0">
          <h2 className="mb-3 text-[17px] font-semibold">Where live grants stand</h2>
          {states.map((s) => {
            const rows = grants.filter((g) => g.state === s).sort(byDeadline);
            return (
              <div key={s} className="grid grid-cols-[150px_1fr] items-center gap-2.5 py-1 text-sm">
                <span>{GRANT_STATES[s]}</span>
                <span className="flex items-center gap-2">
                  {rows.length > 0 ? (
                    <span
                      aria-hidden="true"
                      className="h-4 min-w-0.5 rounded-r bg-[var(--color-accent-slate)]"
                      style={{ width: `${(rows.length / most) * 78}%` }}
                    />
                  ) : null}
                  <Count
                    open={open}
                    list={{ title: `Live grants: ${GRANT_STATES[s]}`, grants: rows }}
                  />
                </span>
              </div>
            );
          })}
        </div>
        <div className="min-w-0 overflow-x-auto">
          <h2 className="mb-1.5 text-[17px] font-semibold">Coverage by deadline</h2>
          <table className={TABLE}>
            <thead>
              <tr>
                {[
                  "Deadline",
                  "Can apply",
                  "Matched",
                  "No fit found",
                  "Ready to match",
                  "Not processed",
                ].map((h, i) => (
                  <th key={h} className={`${TH} ${i ? "text-right" : ""}`}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {DEADLINE_BANDS.map(([label, test]) => {
                const pick = (rows: InsightGrant[]) => rows.filter((g) => test(g, today));
                return (
                  <tr key={label}>
                    <td className={TD}>{label}</td>
                    {(
                      [
                        ["can apply", r.people],
                        ["matched", r.matched],
                        ["no fit found", r.people.filter((g) => g.state === "none")],
                        ["ready to match", r.ready],
                        ["not processed", r.unread],
                      ] as const
                    ).map(([what, rows]) => (
                      <td key={what} className={`${TD} ${NUM}`}>
                        <Count
                          open={open}
                          list={{ title: `${label}, ${what}`, grants: pick(rows) }}
                        />
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <Limited grants={r.limited} today={today} open={open} />

      <section className={CARD}>
        <h2 className="mb-2.5 text-[17px] font-semibold">Reach by department and career stage</h2>
        <p className={NOTE}>
          This will show which departments and career stages have strong matches, and who has none.
          It needs most grants to be compared with our faculty first; until then a share would
          mislead.
        </p>
      </section>
    </>
  );
}

function Limited({ grants, today, open }: { grants: InsightGrant[]; today: string; open: Open }) {
  return (
    <section className={CARD}>
      <h2 className="text-[17px] font-semibold">Limited submissions</h2>
      <p className={`${MUTED} mt-0.5 mb-3 text-sm`}>
        The funder caps how many applications Weill Cornell can send, so we choose who applies.{" "}
        <Count open={open} list={{ title: "Limited submissions", grants }} /> are live.
      </p>
      {grants.length === 0 ? (
        <p className={NOTE}>None with these filters.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className={`${TABLE} min-w-[760px]`}>
            <thead>
              <tr>
                <th className={TH}>Our deadline</th>
                <th className={TH}>Funder&rsquo;s deadline</th>
                <th className={TH}>Grant</th>
                <th className={TH}>Our limit</th>
                <th className={`${TH} ${NUM}`}>Up to</th>
              </tr>
            </thead>
            <tbody>
              {grants.map((g) => (
                <tr key={g.id}>
                  <td className={`${TD} whitespace-nowrap`}>
                    {formatDue(g.wcmDeadline) ?? <span className={MUTED}>Not recorded</span>}
                  </td>
                  <td className={`${TD} whitespace-nowrap`}>
                    <Due g={g} today={today} />
                  </td>
                  <td className={TD}>
                    <GrantName g={{ ...g, limited: false }} />
                  </td>
                  <td className={`${TD} first-letter:uppercase`}>
                    {g.wcmLimit ?? <span className={MUTED}>Not recorded</span>}
                  </td>
                  <td className={`${TD} ${NUM}`}>
                    {g.amount ? formatUsd(g.amount) : <span className={MUTED}>Not given</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function Use({ use, open }: { use: FundingUse; open: Open }) {
  return (
    <section className={CARD}>
      <h2 className="text-[17px] font-semibold">Who uses Browse grants</h2>
      <p className={`${MUTED} mt-0.5 mb-3 text-sm`}>
        Last 90 days. The filters above don&rsquo;t change this section.
      </p>
      <div className="grid gap-8 md:grid-cols-2">
        <table className={`${TABLE} self-start`}>
          <thead>
            <tr>
              {["Name", "Visits", "Grants opened", "Funder pages", "Last visit"].map((h, i) => (
                <th key={h} className={`${TH} ${i ? "text-right" : ""}`}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {use.people.map((p) => {
              const who = p.name ?? `Name not found (${p.cwid})`;
              return (
                <tr key={p.cwid}>
                  <td className={TD}>
                    {p.name ?? (
                      <>
                        Name not found (<span className="font-mono">{p.cwid}</span>)
                      </>
                    )}
                  </td>
                  <td className={`${TD} ${NUM}`}>
                    <Count open={open} list={{ title: `${who}: visits`, items: p.visits }} />
                  </td>
                  <td className={`${TD} ${NUM}`}>
                    <Count open={open} list={{ title: `${who}: grants opened`, items: p.opened }} />
                  </td>
                  <td className={`${TD} ${NUM}`}>
                    <Count open={open} list={{ title: `${who}: funder pages`, items: p.funder }} />
                  </td>
                  <td className={`${TD} ${NUM}`}>{formatDue(p.last)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <table className={`${TABLE} self-start`}>
          <thead>
            <tr>
              <th className={TH}>Grant</th>
              <th className={`${TH} text-right`}>Opened</th>
              <th className={`${TH} text-right`}>Funder page</th>
            </tr>
          </thead>
          <tbody>
            {use.grants.map((g) => (
              <tr key={g.id}>
                <td className={TD}>{g.title}</td>
                <td className={`${TD} ${NUM}`}>
                  <Count open={open} list={{ title: `Opened: ${g.title}`, items: g.opened }} />
                </td>
                <td className={`${TD} ${NUM}`}>
                  <Count open={open} list={{ title: `Funder page: ${g.title}`, items: g.funder }} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Pipeline({
  grants,
  today,
  weeks,
  week,
  setWeek,
  open,
}: {
  grants: InsightGrant[];
  today: string;
  weeks: string[];
  week: string;
  setWeek: (w: string) => void;
  open: Open;
}) {
  const rows = [...grants].sort(byDeadline);
  const federal = rows.filter((g) => g.grantsGov);
  const other = rows.filter((g) => !g.grantsGov);
  const parts = [
    {
      label: "On our list within a week of posting",
      color: ON_TIME,
      rows: federal.filter((g) => onTime(g) === true),
    },
    { label: "Later than a week", color: LATE, rows: federal.filter((g) => onTime(g) === false) },
    { label: "No posting date", color: UNKNOWN, rows: federal.filter((g) => onTime(g) === null) },
  ].filter((p, i) => i < 2 || p.rows.length > 0);
  const picked = rows.filter((g) => g.seen && weekOf(g.seen) === week);
  const start = formatDue(weeks[0]);
  return (
    <>
      <section className={CARD}>
        <h2 className="text-[17px] font-semibold">Did federal grants reach our list in time?</h2>
        <p className={`${MUTED} mt-0.5 mb-3 text-sm`}>
          <Count
            open={open}
            list={{ title: `New federal grants since ${start}`, grants: federal }}
          />{" "}
          new since {start}. The goal is a week from posting. Only federal grants give a posting
          date.
        </p>
        {federal.length > 0 ? (
          <div aria-hidden="true" className="mb-3 flex h-8 gap-0.5 overflow-hidden rounded">
            {parts.map((p) =>
              p.rows.length > 0 ? (
                <span
                  key={p.label}
                  title={`${p.label}: ${p.rows.length}`}
                  style={{ flex: p.rows.length, background: p.color }}
                />
              ) : null,
            )}
          </div>
        ) : null}
        <table className={`${TABLE} max-w-[560px]`}>
          <tbody>
            {parts.map((p) => (
              <tr key={p.label}>
                <td className={TD}>
                  <Swatch color={p.color} />
                  {p.label}
                </td>
                <td className={`${TD} ${NUM}`}>
                  <Count open={open} list={{ title: p.label, grants: p.rows }} />
                </td>
                <td className={`${TD} ${NUM}`}>
                  {federal.length ? `${Math.round((p.rows.length / federal.length) * 100)}%` : ""}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className={`${NOTE} mt-4`}>
          A late grant may have been seen on time and turned away by our own checks. The nightly job
          doesn&rsquo;t save what it turns away, so this page can&rsquo;t tell the two apart yet.
        </p>
      </section>

      <section className={CARD}>
        <h2 className="text-[17px] font-semibold">New each week</h2>
        <p className={`${MUTED} mt-0.5 mb-3 text-sm`}>
          Pick a week to see its grants. The two charts have different scales.
        </p>
        <div className="grid gap-8 md:grid-cols-2">
          <Weeks
            title="Federal"
            note={parts.map((p) => (
              <span key={p.label}>
                <Swatch color={p.color} />
                {p.label}
              </span>
            ))}
            weeks={weeks}
            week={week}
            setWeek={setWeek}
            parts={parts}
          />
          <Weeks
            title="Every other source"
            note={<span>No posting date, so we can&rsquo;t say if these were on time</span>}
            weeks={weeks}
            week={week}
            setWeek={setWeek}
            parts={[{ label: "New", color: UNKNOWN, rows: other }]}
            firstLoad
          />
        </div>
        <h3 className="mt-6 mb-1.5 text-sm font-semibold">
          Week of {shortDay(week)}:{" "}
          <Count
            open={open}
            list={{
              title: `Open, week of ${shortDay(week)}`,
              grants: picked.filter((g) => g.live),
            }}
          />{" "}
          open,{" "}
          <Count
            open={open}
            list={{
              title: `Closed, week of ${shortDay(week)}`,
              grants: picked.filter((g) => !g.live),
            }}
          />{" "}
          closed
        </h3>
        <ShortTable
          list={{ title: `Week of ${shortDay(week)}`, grants: picked }}
          today={today}
          open={open}
          posted
        />
      </section>
    </>
  );
}

const Swatch = ({ color }: { color: string }) => (
  <span
    aria-hidden="true"
    className="mr-1.5 inline-block size-2.5 rounded-xs"
    style={{ background: color }}
  />
);

function Weeks({
  title,
  note,
  weeks,
  week,
  setWeek,
  parts,
  firstLoad,
}: {
  title: string;
  note: ReactNode;
  weeks: string[];
  week: string;
  setWeek: (w: string) => void;
  parts: { label: string; color: string; rows: InsightGrant[] }[];
  firstLoad?: boolean;
}) {
  const counts = weeks.map((w) =>
    parts.map((p) => p.rows.filter((g) => g.seen && weekOf(g.seen) === w).length),
  );
  const totals = counts.map((c) => c.reduce((a, b) => a + b, 0));
  const most = Math.max(1, ...totals);
  const picked = weeks.indexOf(week);
  return (
    <div className="flex min-w-0 flex-col">
      <h3 className="text-sm font-semibold">{title}</h3>
      <div className={`${MUTED} mt-1 mb-2 flex flex-wrap gap-x-4 gap-y-1 text-xs`}>{note}</div>
      <div
        role="group"
        aria-label={`${title}, new each week`}
        className="border-apollo-border-strong mt-auto flex h-[180px] items-end border-b"
      >
        {weeks.map((w, i) => (
          <button
            key={w}
            type="button"
            aria-pressed={w === week}
            aria-label={`${title}, week of ${shortDay(w)}: ${totals[i]} new`}
            title={[
              `Week of ${shortDay(w)}: ${totals[i]} new`,
              ...(parts.length > 1 ? parts.map((p, j) => `${p.label}: ${counts[i][j]}`) : []),
            ].join("\n")}
            onClick={() => setWeek(w)}
            className="hover:bg-apollo-surface-2 aria-pressed:bg-apollo-surface-2 flex h-full flex-1 flex-col items-center justify-end gap-0.5 rounded-t"
          >
            {firstLoad && FIRST_LOAD.has(w) && totals[i] > 0 ? (
              <small className={`${MUTED} text-[11px] leading-tight`}>First load</small>
            ) : null}
            <span className="text-xs font-medium tabular-nums">{totals[i]}</span>
            {/* The first part sits at the bottom of the bar. */}
            {parts
              .map((p, j) =>
                counts[i][j] > 0 ? (
                  <span
                    key={p.label}
                    className="block w-3/5 max-w-6"
                    style={{
                      height: Math.max(2, (counts[i][j] / most) * 128),
                      background: p.color,
                    }}
                  />
                ) : null,
              )
              .reverse()}
          </button>
        ))}
      </div>
      <div aria-hidden="true" className={`${MUTED} mt-1 flex text-[11px]`}>
        {weeks.map((w, i) => (
          <span
            key={w}
            className={`flex-1 text-center whitespace-nowrap ${i === picked ? "text-foreground font-semibold" : ""}`}
          >
            {i === picked || (i % 3 === 0 && Math.abs(i - picked) > 1) ? shortDay(w) : ""}
          </span>
        ))}
      </div>
    </div>
  );
}
