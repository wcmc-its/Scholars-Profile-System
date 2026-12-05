/**
 * The two ORCID coverage tables — "By person type" and "By department" — with
 * the Summary / All columns switch they share, the department filter, click-to-
 * sort headers and the top-15 fold, and the two downloads beside the department
 * table: its aggregate CSV and the per-person one (`peopleHref`, or `peopleCapNote`
 * in its place when the population is over the cap).
 *
 * A client island for that view state only. The rows are the server's
 * `CoverageRow`s (aggregates, never a person), already filtered by the page's
 * GET form; nothing here fetches. The department rows arrive in the loader's
 * outreach order, which is the default sort — a click re-sorts, ties keep the
 * loader's order.
 *
 * Campus (`campus` prop; absent = WCM, unchanged): on Cornell Ithaca the eRA and
 * NIH columns are dropped — nothing feeds them there. On both campuses the
 * person-type table lists each campus under a heading row with a subtotal, the
 * department table gains a Campus column, and a Cornell Ithaca row shows "—" in
 * the WCM-only columns rather than a zero.
 *
 * `waiting` (the server has fresh open-authorship counts) appends one column to
 * both tables on every campus; absent, the tables are exactly as before.
 */
"use client";

import { Download } from "lucide-react";
import Link from "next/link";
import * as React from "react";

import { Input } from "@/components/ui/input";
// TYPE-only: `lib/edit/orcid-coverage` pulls `lib/edit/person-filter`, which
// imports the Prisma runtime — a value import here would drag it into the
// client bundle. The four one-line derivations it exports are mirrored below
// (tests/unit/edit-orcid-coverage-page.test.tsx renders these cells against
// the real `buildOrcidCoverage`, so a drift shows up there).
import type { CampusCoverage, CoverageRow } from "@/lib/edit/orcid-coverage";
import { cn } from "@/lib/utils";

/** `DEFAULT_ROLE` in lib/edit/orcid-coverage. */
const FULL_TIME_ROLE = "full_time_faculty";
const neither = (c: CoverageRow) => c.people - c.orcid - c.era + c.both;
const nihNoOrcid = (c: CoverageRow) => c.nihPeople - c.nihOrcid;
const piNoEra = (c: CoverageRow) => c.nihPi - c.nihPiEra;
const pct = (n: number, d: number) => (d === 0 ? "—" : `${((100 * n) / d).toFixed(1)}%`);

/** `CAMPUS_LABELS` in lib/edit/orcid-coverage. */
const CAMPUS_LABELS = { wcm: "Weill Cornell Medicine", ithaca: "Cornell Ithaca" } as const;
const campusLabel = (r: CoverageRow) => CAMPUS_LABELS[r.campus ?? "wcm"];

type ColKey =
  | "name"
  | "campus"
  | "people"
  | "bar"
  | "asserted"
  | "confirmed"
  | "pct"
  | "strong"
  | "weak"
  | "era"
  | "both"
  | "neither"
  | "nih"
  | "nihA"
  | "nihNo"
  | "pi"
  | "piNoEra"
  | "waiting";

type Col = { key: ColKey; label: string; tip?: string; width: string };

const NAME_COL: Col = { key: "name", label: "", width: "min-w-[150px]" };
const CAMPUS_COL: Col = { key: "campus", label: "Campus", width: "" };

/** Appended to either column set when the server sent open-authorship counts. */
const WAITING_COL: Col = {
  key: "waiting",
  label: "Open rows waiting",
  tip: "Open authorship rows carrying an ORCID iD these people have not yet confirmed",
  width: "w-[104px]",
};

/** Columns fed by WCM-only data (eRA accounts, NIH awards): absent from the
 *  Cornell Ithaca view, "—" on a Cornell Ithaca row of the two-campus view. */
const WCM_ONLY: ReadonlySet<ColKey> = new Set([
  "era",
  "both",
  "neither",
  "nih",
  "nihA",
  "nihNo",
  "pi",
  "piNoEra",
]);

const SUMMARY_COLS: Col[] = [
  NAME_COL,
  { key: "people", label: "People", width: "w-[72px]" },
  {
    key: "bar",
    label: "Coverage",
    tip: "Asserted, strong inference, weak inference, neither",
    width: "min-w-[140px] w-[24%]",
  },
  { key: "pct", label: "Asserted", tip: "Share with an asserted ORCID iD", width: "w-[80px]" },
  {
    key: "nih",
    label: "NIH-funded",
    tip: "Any NIH award on file, whatever its dates",
    width: "w-[90px]",
  },
  {
    key: "nihNo",
    label: "NIH-funded, no ORCID",
    tip: "The outreach list. In parentheses: the easy subset with a strong inference",
    width: "w-[130px]",
  },
  {
    key: "piNoEra",
    label: "NIH PI, no eRA",
    tip: "A miss in our RePORTER resolver, not in their account",
    width: "w-[84px]",
  },
];

const ALL_COLS: Col[] = [
  NAME_COL,
  { key: "people", label: "People", width: "" },
  { key: "asserted", label: "Asserted", width: "" },
  { key: "confirmed", label: "Confirmed", width: "" },
  { key: "pct", label: "Asserted %", width: "" },
  { key: "strong", label: "Inferred, strong", width: "" },
  { key: "weak", label: "Inferred, weak", width: "" },
  { key: "era", label: "eRA account", width: "" },
  { key: "both", label: "Both", tip: "ORCID and eRA", width: "" },
  { key: "neither", label: "Neither", width: "" },
  { key: "nih", label: "NIH-funded", width: "" },
  { key: "nihA", label: "NIH-funded, asserted", width: "" },
  {
    key: "nihNo",
    label: "NIH-funded, no ORCID",
    tip: "In parentheses: the easy subset with a strong inference",
    width: "",
  },
  { key: "pi", label: "NIH PI", width: "" },
  { key: "piNoEra", label: "NIH PI, no eRA", width: "" },
];

type ColSet = "summary" | "all";

/** The numeric value a column shows and sorts by. */
function value(r: CoverageRow, key: Exclude<ColKey, "name" | "campus">): number {
  switch (key) {
    case "people":
      return r.people;
    case "asserted":
      return r.orcid;
    case "confirmed":
      return r.confirmed;
    case "bar":
    case "pct":
      return r.people === 0 ? -1 : r.orcid / r.people;
    case "strong":
      return r.strong;
    case "weak":
      return r.weak;
    case "era":
      return r.era;
    case "both":
      return r.both;
    case "neither":
      return neither(r);
    case "nih":
      return r.nihPeople;
    case "nihA":
      return r.nihOrcid;
    case "nihNo":
      return nihNoOrcid(r);
    case "pi":
      return r.nihPi;
    case "piNoEra":
      return piNoEra(r);
    case "waiting":
      return r.waitingRows ?? 0;
  }
}

/** The asserted share at which a row's percentage is called out in slate. */
const HIGH_SHARE = 0.1;

const width = (n: number, d: number) => `${d === 0 ? 0 : (100 * n) / d}%`;

function CoverageBar({ r }: { r: CoverageRow }) {
  const tip = `${r.orcid.toLocaleString()} asserted · ${r.strong.toLocaleString()} strong · ${r.weak.toLocaleString()} weak · ${(r.people - r.orcid - r.strong - r.weak).toLocaleString()} neither`;
  return (
    <span
      className="bg-apollo-surface-2 flex h-2 flex-1 overflow-hidden rounded-full"
      title={tip}
      role="img"
      aria-label={tip}
    >
      <span className="bg-apollo-slate block h-full" style={{ width: width(r.orcid, r.people) }} />
      <span
        className="bg-apollo-slate/45 block h-full"
        style={{ width: width(r.strong, r.people) }}
      />
      <span
        className="bg-apollo-slate/20 block h-full"
        style={{ width: width(r.weak, r.people) }}
      />
    </span>
  );
}

function Cell({ r, col, isName }: { r: CoverageRow; col: Col; isName: boolean }) {
  if (isName) return <td className="py-2.5 pr-3 pl-[18px] font-medium break-words">{r.label}</td>;
  if (col.key === "campus")
    return <td className="px-3 py-2.5 whitespace-nowrap">{campusLabel(r)}</td>;
  const key = col.key as Exclude<ColKey, "name" | "campus">;
  if (key === "bar") {
    return (
      <td className="px-3 py-2.5">
        <span className="flex">
          <CoverageBar r={r} />
        </span>
      </td>
    );
  }
  const base = "px-3 py-2.5 text-right whitespace-nowrap tabular-nums last:pr-[18px]";
  if (r.campus === "ithaca" && WCM_ONLY.has(key)) {
    return (
      <td className={cn(base, "text-muted-foreground")} title="Not tracked for Cornell Ithaca">
        —
      </td>
    );
  }
  if (key === "pct") {
    const high = r.people > 0 && r.orcid / r.people >= HIGH_SHARE;
    return (
      <td className={cn(base, high && "text-apollo-slate font-semibold")}>
        {pct(r.orcid, r.people)}
      </td>
    );
  }
  if (key === "nihNo") {
    return (
      <td className={cn(base, "font-semibold")}>
        {nihNoOrcid(r).toLocaleString()}
        <span className="text-muted-foreground font-normal"> ({r.nihStrong.toLocaleString()})</span>
      </td>
    );
  }
  if (key === "nihA") {
    return (
      <td className={base}>
        {r.nihOrcid.toLocaleString()}
        <span className="text-muted-foreground"> ({pct(r.nihOrcid, r.nihPeople)})</span>
      </td>
    );
  }
  const v = value(r, key);
  return (
    <td
      className={cn(base, v === 0 ? "text-apollo-border-strong" : "text-foreground")}
      title={
        key === "waiting"
          ? `${v.toLocaleString()} open ${v === 1 ? "row" : "rows"} across ${(r.waitingPeople ?? 0).toLocaleString()} ${r.waitingPeople === 1 ? "person" : "people"}`
          : undefined
      }
    >
      {v.toLocaleString()}
    </td>
  );
}

const thBase =
  "text-muted-foreground px-3 py-2.5 align-bottom text-[11.5px] leading-tight font-medium tracking-[0.06em] uppercase";

/** One campus's block in the two-campus person-type table. */
type RowGroup = { label: string; rows: CoverageRow[]; subtotal: CoverageRow };

function Table({
  cols,
  minWidth,
  firstHeader,
  caption,
  rows,
  groups,
  testId,
  highlight,
  sort,
  onSort,
  empty,
}: {
  cols: Col[];
  minWidth: string;
  firstHeader: string;
  caption: string;
  rows: CoverageRow[];
  /** Two-campus view: `rows` split under a heading row each, with a subtotal. */
  groups?: RowGroup[];
  testId: string;
  highlight?: (r: CoverageRow) => boolean;
  sort?: { key: ColKey; dir: 1 | -1 };
  onSort?: (key: ColKey) => void;
  empty: React.ReactNode;
}) {
  return (
    <table className={cn("w-full border-collapse text-sm", minWidth)} data-testid={testId}>
      <caption className="sr-only">{caption}</caption>
      <thead className="bg-apollo-surface-2 border-apollo-border-strong border-b">
        <tr>
          {cols.map((col, i) => {
            const label = i === 0 ? firstHeader : col.label;
            const active = sort?.key === col.key;
            const align =
              i === 0 || col.key === "bar" || col.key === "campus" ? "text-left" : "text-right";
            return (
              <th
                key={col.key}
                scope="col"
                title={col.tip}
                aria-sort={
                  onSort === undefined
                    ? undefined
                    : active
                      ? sort!.dir === 1
                        ? "ascending"
                        : "descending"
                      : "none"
                }
                className={cn(thBase, align, col.width, i === 0 && "pl-[18px]", "last:pr-[18px]")}
              >
                {onSort === undefined ? (
                  label
                ) : (
                  <button
                    type="button"
                    onClick={() => onSort(col.key)}
                    className={cn(
                      "cursor-pointer uppercase",
                      align,
                      active ? "text-foreground font-semibold" : "hover:text-foreground",
                    )}
                  >
                    {label}
                    {active ? (
                      <span aria-hidden="true">{sort!.dir === -1 ? " ↓" : " ↑"}</span>
                    ) : null}
                  </button>
                )}
              </th>
            );
          })}
        </tr>
      </thead>
      {groups && rows.length > 0 ? (
        // One row group per campus, so its heading cell is a header for exactly
        // the rows beneath it.
        groups.map((g, gi) => (
          <tbody key={g.label}>
            <tr
              className={cn(
                "bg-apollo-surface-2",
                gi > 0 && "border-apollo-border-strong border-t",
              )}
            >
              <th
                scope="rowgroup"
                colSpan={cols.length}
                className="px-[18px] py-2 text-left text-[13px] font-semibold"
              >
                {g.label}
              </th>
            </tr>
            {[...g.rows, g.subtotal].map((r, i) => (
              <tr
                key={i === g.rows.length ? "__subtotal" : (r.key ?? "__null")}
                className={cn(
                  "border-apollo-border border-t",
                  i === g.rows.length ? "font-semibold" : "hover:bg-apollo-page",
                  i < g.rows.length && highlight?.(r) && "bg-apollo-page",
                )}
              >
                {cols.map((col, ci) => (
                  <Cell key={col.key} r={r} col={col} isName={ci === 0} />
                ))}
              </tr>
            ))}
          </tbody>
        ))
      ) : (
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td className="text-muted-foreground px-[18px] py-3" colSpan={cols.length}>
                {empty}
              </td>
            </tr>
          ) : (
            rows.map((r, i) => (
              <tr
                key={r.campus ? `${r.campus}:${r.key ?? "__null"}` : (r.key ?? "__null")}
                className={cn(
                  "hover:bg-apollo-page",
                  i > 0 && "border-apollo-border border-t",
                  highlight?.(r) && "bg-apollo-page",
                )}
              >
                {cols.map((col, ci) => (
                  <Cell key={col.key} r={r} col={col} isName={ci === 0} />
                ))}
              </tr>
            ))
          )}
        </tbody>
      )}
    </table>
  );
}

const TOP_DEPTS = 15;

/** Table min-widths, [without, with] the open-rows column. Wide enough to read;
 *  the table scrolls inside its own container below that. */
const MIN_WIDTH = {
  ithaca: {
    summary: ["min-w-[480px]", "min-w-[590px]"],
    all: ["min-w-[640px]", "min-w-[750px]"],
  },
  wcm: {
    summary: ["min-w-[760px]", "min-w-[870px]"],
    all: ["min-w-[1180px]", "min-w-[1290px]"],
  },
  /** The two-campus department table: one more (Campus) column. */
  bothDept: {
    summary: ["min-w-[920px]", "min-w-[1030px]"],
    all: ["min-w-[1340px]", "min-w-[1450px]"],
  },
} as const;

export function CoverageTables({
  byRole,
  byDept,
  roleCaption,
  deptCaption,
  deptScope,
  downloadHref,
  peopleHref,
  peopleCapNote,
  defaultSort,
  campus,
  campuses,
  waiting = false,
  hideDept = false,
}: {
  /** No department table: the people shown are an educational program's
   *  students, and a program is not a department. */
  hideDept?: boolean;
  byRole: CoverageRow[];
  byDept: CoverageRow[];
  /** "Every person type in …." — the person-type table's scope. */
  roleCaption: string;
  /** The department table's scope and default order, as one sentence. */
  deptCaption: string;
  /** "Full-time faculty only" — which person types the department table counts. */
  deptScope: string;
  downloadHref: string;
  /** The per-person CSV (same filters as the page). */
  peopleHref: string;
  /** Set when the people CSV would exceed its cap: shown instead of the button. */
  peopleCapNote?: string;
  /** The column the loader's order corresponds to (descending). */
  defaultSort: "nihNo" | "people";
  /** Absent = WCM. `ithaca` drops the WCM-only columns; `all` = both campuses. */
  campus?: "ithaca" | "all";
  /** `campus = "all"`: each campus's label and person-type subtotal. */
  campuses?: CampusCoverage[];
  /** The rows carry fresh open-authorship counts: show that column. */
  waiting?: boolean;
}) {
  // One row per person the department table counts. Over the cap the sentence
  // replaces the button: never a truncated file.
  const peopleDownload = peopleCapNote ? (
    <span className="text-muted-foreground text-[13px]" data-testid="orcid-coverage-people-cap">
      {peopleCapNote}
    </span>
  ) : (
    <Link
      href={peopleHref}
      className="text-apollo-slate inline-flex items-center gap-1.5 text-[13px] hover:underline"
      data-testid="orcid-coverage-download-people"
    >
      <Download className="size-[13px]" aria-hidden="true" />
      Download people (CSV)
    </Link>
  );
  const [colset, setColset] = React.useState<ColSet>("summary");
  const [sort, setSort] = React.useState<{ key: ColKey; dir: 1 | -1 }>({
    key: defaultSort,
    dir: -1,
  });
  const [query, setQuery] = React.useState("");
  const [showAll, setShowAll] = React.useState(false);
  const forCampus = (set: Col[]) => [
    ...(campus === "ithaca" ? set.filter((c) => !WCM_ONLY.has(c.key)) : set),
    ...(waiting ? [WAITING_COL] : []),
  ];
  const cols = forCampus(colset === "summary" ? SUMMARY_COLS : ALL_COLS);
  const deptCols = campus === "all" ? [cols[0], CAMPUS_COL, ...cols.slice(1)] : cols;
  const allCount = forCampus(ALL_COLS).length - 1;
  const w = waiting ? 1 : 0;
  const minWidth = MIN_WIDTH[campus === "ithaca" ? "ithaca" : "wcm"][colset][w];
  const deptMinWidth = campus === "all" ? MIN_WIDTH.bothDept[colset][w] : minWidth;

  // Full-time faculty first: it is the population the tiles and the default
  // department filter are about.
  const roleRows = [...byRole].sort(
    (a, b) => Number(b.key === FULL_TIME_ROLE) - Number(a.key === FULL_TIME_ROLE),
  );
  const roleGroups =
    campus === "all" && campuses
      ? campuses.map((c) => ({
          label: c.label,
          rows: roleRows.filter((r) => r.campus === c.campus),
          subtotal: { ...c.total, key: null, label: `${c.label} subtotal`, campus: c.campus },
        }))
      : undefined;

  const q = query.trim().toLowerCase();
  const filtered = byDept
    .map((r, i) => ({ r, i }))
    .filter(({ r }) => q === "" || r.label.toLowerCase().includes(q));
  const sorted = filtered
    .sort((a, b) => {
      if (sort.key === "name") return sort.dir * a.r.label.localeCompare(b.r.label) || a.i - b.i;
      if (sort.key === "campus")
        return sort.dir * campusLabel(a.r).localeCompare(campusLabel(b.r)) || a.i - b.i;
      const k = sort.key as Exclude<ColKey, "name" | "campus">;
      return sort.dir * (value(a.r, k) - value(b.r, k)) || a.i - b.i;
    })
    .map(({ r }) => r);
  const folded = q === "" && !showAll && sorted.length > TOP_DEPTS;
  const deptRows = folded ? sorted.slice(0, TOP_DEPTS) : sorted;

  const onSort = (key: ColKey) =>
    setSort((s) =>
      s.key === key
        ? { key, dir: s.dir === 1 ? -1 : 1 }
        : { key, dir: key === "name" || key === "campus" ? 1 : -1 },
    );

  return (
    <>
      <section className="flex flex-col gap-3" data-testid="orcid-coverage-by-role-section">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-2">
          <h2 className="m-0 text-lg font-semibold">By person type</h2>
          <span className="text-muted-foreground text-[13px]">{roleCaption}</span>
          <div className="flex items-center gap-2 sm:ml-auto">
            <span className="text-muted-foreground text-[13px]" id="orcid-coverage-columns-label">
              Columns
            </span>
            <div
              role="radiogroup"
              aria-labelledby="orcid-coverage-columns-label"
              className="border-apollo-border bg-apollo-surface-2 inline-flex rounded-lg border p-[3px]"
              data-testid="orcid-coverage-columns"
            >
              {(
                [
                  ["summary", "Summary"],
                  ["all", `All ${allCount}`],
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  role="radio"
                  aria-checked={colset === k}
                  onClick={() => setColset(k)}
                  data-testid={`orcid-coverage-columns-${k}`}
                  className={cn(
                    "rounded-md px-[11px] py-1 text-[13px] whitespace-nowrap",
                    colset === k
                      ? "bg-apollo-surface text-foreground shadow-xs"
                      : "text-muted-foreground",
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>
        <div className="border-apollo-border-strong bg-apollo-surface overflow-x-auto rounded-[13px] border">
          <Table
            cols={cols}
            minWidth={minWidth}
            firstHeader="Person type"
            caption={roleCaption}
            rows={roleRows}
            groups={roleGroups}
            testId="orcid-coverage-by-role"
            highlight={(r) => r.key === FULL_TIME_ROLE}
            empty="No one matches these filters."
          />
        </div>
        {colset === "summary" ? (
          <ul
            className="text-muted-foreground m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0 text-[12.5px]"
            data-testid="orcid-coverage-legend"
          >
            {(
              [
                ["bg-apollo-slate", "Asserted"],
                ["bg-apollo-slate/45", "Inferred, strong"],
                ["bg-apollo-slate/20", "Inferred, weak"],
                ["bg-apollo-surface-2 border border-apollo-border", "Neither"],
              ] as const
            ).map(([swatch, label]) => (
              <li key={label} className="inline-flex items-center gap-1.5">
                <span className={cn("size-2.5 rounded-[3px]", swatch)} aria-hidden="true" />
                {label}
              </li>
            ))}
          </ul>
        ) : null}
      </section>

      {hideDept ? (
        <div className="flex justify-end">{peopleDownload}</div>
      ) : (
      <section className="flex flex-col gap-3" data-testid="orcid-coverage-by-dept-section">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-2">
          <h2 className="m-0 text-lg font-semibold">By department</h2>
          <span className="text-muted-foreground text-[13px]">{deptCaption}</span>
          <Link
            href={downloadHref}
            className="text-apollo-slate inline-flex items-center gap-1.5 text-[13px] hover:underline sm:ml-auto"
            data-testid="orcid-coverage-download"
          >
            <Download className="size-[13px]" aria-hidden="true" />
            Download CSV
          </Link>
          {peopleDownload}
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <Input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter departments…"
            aria-label="Filter departments"
            className="border-apollo-border-strong h-[34px] w-[220px] text-[13.5px] md:text-[13.5px]"
            data-testid="orcid-coverage-dept-filter"
          />
          <span className="text-muted-foreground text-[13px]">{deptScope}</span>
        </div>
        <div className="border-apollo-border-strong bg-apollo-surface overflow-hidden rounded-[13px] border">
          <div className="overflow-x-auto">
            <Table
              cols={deptCols}
              minWidth={deptMinWidth}
              firstHeader="Department"
              caption={deptCaption}
              rows={deptRows}
              testId="orcid-coverage-by-dept"
              sort={sort}
              onSort={onSort}
              empty={
                byDept.length === 0 ? "No one matches these filters." : "No departments match."
              }
            />
          </div>
          {q === "" && sorted.length > TOP_DEPTS ? (
            <button
              type="button"
              onClick={() => setShowAll((v) => !v)}
              className="border-apollo-border bg-apollo-page text-apollo-slate w-full cursor-pointer border-t p-2.5 text-[13px]"
              data-testid="orcid-coverage-dept-more"
            >
              {showAll ? `Show top ${TOP_DEPTS}` : `Show all ${sorted.length}`}
            </button>
          ) : null}
        </div>
      </section>
      )}
    </>
  );
}
