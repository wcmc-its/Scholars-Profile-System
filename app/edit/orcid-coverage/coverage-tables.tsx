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
 *
 * `lens` (unit mode, `orcidUnitLens`): the department table becomes the lens's
 * breakdown (title, first header, filter), gains "Without an iD" and "Suggested
 * iD waiting" (program: "On file, not confirmed"; college: no iD by Cornell
 * Ithaca role) and a total row, and its aggregate CSV link goes unless the lens
 * is `department` (the export groups by department). Division / department: the
 * NIH-funded-without-iD parenthetical counts suggestions waiting, not strong
 * inferences. Absent (site-wide), nothing here changes.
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
import type { CampusCoverage, CoverageRow, OrcidUnitLens } from "@/lib/edit/orcid-coverage";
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
  | "waiting"
  | "without"
  | "suggested"
  | "unconfirmed"
  | "noIdFaculty"
  | "noIdPostdoc"
  | "noIdStaff"
  | "noIdEmeritus";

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

/** The unit lens's breakdown: section title, first header, filter noun, total label. */
type LensKind = Exclude<OrcidUnitLens, "role">;
const LENS_TEXT: Record<LensKind, { title: string; header: string; noun: string; total: string }> =
  {
    division: {
      title: "By division",
      header: "Division",
      noun: "divisions",
      total: "All divisions",
    },
    department: {
      title: "By department",
      header: "Department",
      noun: "departments",
      total: "All departments",
    },
    program: {
      title: "By graduation year",
      header: "Class of",
      noun: "classes",
      total: "All classes",
    },
    center: { title: "By program", header: "Program", noun: "programs", total: "All programs" },
    college: { title: "By college", header: "College", noun: "colleges", total: "All colleges" },
  };

/** Inserted after the share column of the unit lens's table. */
const LENS_COLS: Col[] = [
  {
    key: "without",
    label: "Without an iD",
    tip: "People with no ORCID iD on file",
    width: "w-[90px]",
  },
  {
    key: "suggested",
    label: "Suggested iD waiting",
    tip: "People with a suggested iD to confirm or dismiss in the ORCID queue",
    width: "w-[100px]",
  },
];
const PROGRAM_COLS: Col[] = [
  { key: "unconfirmed", label: "On file, not confirmed", width: "w-[100px]" },
];
const COLLEGE_COLS: Col[] = (
  [
    ["noIdFaculty", "faculty"],
    ["noIdPostdoc", "postdocs"],
    ["noIdStaff", "staff"],
    ["noIdEmeritus", "emeriti"],
  ] as const
).map(([key, who]) => ({
  key,
  label: `No iD: ${who}`,
  tip: "Without an iD, by Cornell Ithaca role. The four add up to Without an iD.",
  width: "w-[84px]",
}));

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
    case "without":
      return r.people - r.orcid;
    case "suggested":
      return r.suggested ?? 0;
    case "unconfirmed":
      return r.orcid - r.confirmed;
    case "noIdFaculty":
      return r.ithacaNoId?.faculty ?? 0;
    case "noIdPostdoc":
      return r.ithacaNoId?.postdoc ?? 0;
    case "noIdStaff":
      return r.ithacaNoId?.staff ?? 0;
    case "noIdEmeritus":
      return r.ithacaNoId?.emeritus ?? 0;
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

function Cell({
  r,
  col,
  isName,
  nihParen = "strong",
  href,
}: {
  r: CoverageRow;
  col: Col;
  isName: boolean;
  /** The NIH-funded-without-iD parenthetical: strong inferences, or suggestions waiting. */
  nihParen?: "strong" | "waiting";
  /** The list this count opens (the total row's). */
  href?: string;
}) {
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
        {nihParen === "waiting" ? (
          <span className="text-muted-foreground font-normal">
            {` (${(r.nihNoSuggested ?? 0).toLocaleString()} waiting)`}
          </span>
        ) : (
          <span className="text-muted-foreground font-normal"> ({r.nihStrong.toLocaleString()})</span>
        )}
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
      {href === undefined ? (
        v.toLocaleString()
      ) : (
        <Link href={href} className="text-apollo-slate hover:underline">
          {v.toLocaleString()}
        </Link>
      )}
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
  nihParen,
  total,
  totalHrefs,
}: {
  nihParen?: "strong" | "waiting";
  /** A total row under the rows, in a footer. */
  total?: CoverageRow;
  /** The lists the total row's counts open. */
  totalHrefs?: Partial<Record<ColKey, string>>;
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
                  <Cell key={col.key} r={r} col={col} isName={ci === 0} nihParen={nihParen} />
                ))}
              </tr>
            ))
          )}
        </tbody>
      )}
      {total ? (
        <tfoot className="bg-apollo-surface-2 border-apollo-border-strong border-t font-semibold">
          <tr data-testid={`${testId}-total`}>
            {cols.map((col, ci) => (
              <Cell
                key={col.key}
                r={total}
                col={col}
                isName={ci === 0}
                nihParen={nihParen}
                href={totalHrefs?.[col.key]}
              />
            ))}
          </tr>
        </tfoot>
      ) : null}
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
  hideRole = false,
  lens,
  lensTotal,
  totalHrefs,
}: {
  /** No person-type table (the college lens: its columns already split by role). */
  hideRole?: boolean;
  /** Unit mode: the department table is this lens's breakdown. */
  lens?: LensKind;
  /** The breakdown's total row (`OrcidCoverage.byDeptTotal`). */
  lensTotal?: CoverageRow;
  /** The lists the total row's "Without an iD" and "Suggested iD waiting" open; per-row
   *  counts stay plain: a row's group (a division by `div_code`, a class year, a center
   *  program, a college) is not a filter the Profiles roster or the queue can express. */
  totalHrefs?: { without: string | null; suggested: string | null };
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
  /** The column the loader's order corresponds to (descending; `name` ascending). */
  defaultSort: "nihNo" | "people" | "without" | "name";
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
    dir: defaultSort === "name" ? 1 : -1,
  });
  const [query, setQuery] = React.useState("");
  const [showAll, setShowAll] = React.useState(false);
  const forCampus = (set: Col[]) => [
    ...(campus === "ithaca" ? set.filter((c) => !WCM_ONLY.has(c.key)) : set),
    ...(waiting ? [WAITING_COL] : []),
  ];
  const nihParen = lens === "division" || lens === "department" ? "waiting" : "strong";
  // Both tables pass `nihParen`, so both carry the tip that matches it.
  const cols = forCampus(colset === "summary" ? SUMMARY_COLS : ALL_COLS).map((c) =>
    c.key === "nihNo" && nihParen === "waiting"
      ? {
          ...c,
          tip: (c.tip ?? "").replace(
            /In parentheses:.*$/,
            "In parentheses: how many of them have a suggested iD waiting",
          ),
        }
      : c,
  );
  const at = cols.findIndex((c) => c.key === "pct") + 1;
  const lensCols = lens
    ? [
        ...LENS_COLS,
        ...(lens === "program" ? PROGRAM_COLS : []),
        ...(lens === "college" ? COLLEGE_COLS : []),
      ]
    : [];
  const tableCols = lens ? [...cols.slice(0, at), ...lensCols, ...cols.slice(at)] : cols;
  const deptCols = campus === "all" ? [tableCols[0], CAMPUS_COL, ...tableCols.slice(1)] : tableCols;
  const text = lens ? LENS_TEXT[lens] : LENS_TEXT.department;
  const allCount = forCampus(ALL_COLS).length - 1;
  const w = waiting ? 1 : 0;
  const minWidth = MIN_WIDTH[campus === "ithaca" ? "ithaca" : "wcm"][colset][w];
  const deptMinWidth = lens
    ? colset === "summary"
      ? "min-w-[1040px]"
      : "min-w-[1500px]"
    : campus === "all"
      ? MIN_WIDTH.bothDept[colset][w]
      : minWidth;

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

  const columnsSwitch = (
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
  );
  const legend =
    colset === "summary" ? (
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
    ) : null;

  return (
    <>
      {hideRole ? null : (
      <section className="flex flex-col gap-3" data-testid="orcid-coverage-by-role-section">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-2">
          <h2 className="m-0 text-lg font-semibold">By person type</h2>
          <span className="text-muted-foreground text-[13px]">{roleCaption}</span>
          {columnsSwitch}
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
            nihParen={nihParen}
          />
        </div>
        {legend}
      </section>
      )}

      {hideDept ? (
        <div className="flex justify-end">{peopleDownload}</div>
      ) : (
      <section className="flex flex-col gap-3" data-testid="orcid-coverage-by-dept-section">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-2">
          <h2 className="m-0 text-lg font-semibold">{text.title}</h2>
          <span className="text-muted-foreground text-[13px]">{deptCaption}</span>
          {lens === undefined || lens === "department" ? (
            <Link
              href={downloadHref}
              className="text-apollo-slate inline-flex items-center gap-1.5 text-[13px] hover:underline sm:ml-auto"
              data-testid="orcid-coverage-download"
            >
              <Download className="size-[13px]" aria-hidden="true" />
              Download CSV
            </Link>
          ) : hideRole ? (
            columnsSwitch
          ) : (
            <span className="sm:ml-auto" />
          )}
          {peopleDownload}
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <Input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={`Filter ${text.noun}…`}
            aria-label={`Filter ${text.noun}`}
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
              firstHeader={text.header}
              caption={deptCaption}
              rows={deptRows}
              testId="orcid-coverage-by-dept"
              sort={sort}
              onSort={onSort}
              empty={
                byDept.length === 0 ? "No one matches these filters." : `No ${text.noun} match.`
              }
              nihParen={nihParen}
              {...(lens && lensTotal
                ? {
                    total: { ...lensTotal, label: text.total },
                    totalHrefs: {
                      ...(totalHrefs?.without ? { without: totalHrefs.without } : {}),
                      ...(totalHrefs?.suggested ? { suggested: totalHrefs.suggested } : {}),
                    },
                  }
                : {})}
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
        {hideRole ? legend : null}
      </section>
      )}
    </>
  );
}
