/**
 * One ORCID coverage table, "By person type" or by the group that fits the
 * selection: people, share with an iD, needs asking, suggestion to review. Rendered
 * on the server; a count links only when the list it opens has the same number of
 * people (`hrefs`, null otherwise). On both campuses the person-type table lists
 * each campus under a heading row (`groups`).
 */
import Link from "next/link";
import * as React from "react";

import { type CoverageRow, pct } from "@/lib/edit/orcid-coverage";
import type { LeftCounts } from "@/lib/edit/orcid-coverage-left";
import { ANY_YEAR } from "@/lib/edit/orcid-coverage-status";
import { cn } from "@/lib/utils";

export type RowHrefs = { ask: string | null; review: string | null };

const th = "text-muted-foreground px-4 py-2.5 text-[13px] font-semibold";
const num = "px-4 py-2.5 text-right whitespace-nowrap tabular-nums";

/** A count, linked to its list when there is one and it is not empty. */
export function Count({ n, href }: { n: number; href: string | null }) {
  return href === null || n === 0 ? (
    <>{n.toLocaleString()}</>
  ) : (
    <Link href={href} className="text-apollo-slate underline underline-offset-2">
      {n.toLocaleString()}
    </Link>
  );
}

export function CoverageTable({
  title,
  header,
  note,
  rows,
  groups,
  hrefs,
  testId,
  left,
  since,
}: {
  title: string;
  header: string;
  note?: string;
  rows: CoverageRow[];
  groups?: { label: string; rows: CoverageRow[] }[];
  hrefs: (r: CoverageRow) => RowHrefs;
  testId: string;
  /** Former employees asked for (Status): a row's people who left, in two columns of
   *  their own, never in People or Have an iD. Absent = no such columns. */
  left?: (r: CoverageRow) => LeftCounts | null;
  /** The year those columns start from. */
  since?: number;
}) {
  const cols = left ? 7 : 5;
  const leftCell = cn(num, "bg-apollo-page border-apollo-border border-l");
  const body = (r: CoverageRow) => {
    const to = hrefs(r);
    return (
      <tr
        key={`${r.campus ?? ""}:${r.key ?? ""}`}
        className="border-apollo-border hover:bg-apollo-page border-t"
      >
        <th scope="row" className="px-4 py-2.5 text-left font-normal">
          {r.label}
        </th>
        <td className={num}>{r.people.toLocaleString()}</td>
        <td className={num}>{pct(r.orcid, r.people)}</td>
        <td className={num}>
          <Count n={r.ask ?? 0} href={to.ask} />
        </td>
        <td className={num}>
          <Count n={r.review ?? 0} href={to.review} />
        </td>
        {left
          ? (() => {
              // null: the row is a unit that keeps no record of who left (a center).
              const l = left(r);
              return (
                <>
                  <td className={leftCell}>{l ? l.people.toLocaleString() : "—"}</td>
                  <td className={cn(num, "bg-apollo-page")}>{l ? pct(l.orcid, l.people) : "—"}</td>
                </>
              );
            })()
          : null}
      </tr>
    );
  };
  return (
    <section className="flex flex-col gap-2.5" data-testid={`${testId}-section`}>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 className="m-0 text-lg font-semibold">{title}</h2>
        {note ? <span className="text-muted-foreground text-[13px]">{note}</span> : null}
      </div>
      <div
        className="border-apollo-border-strong bg-apollo-surface max-h-[640px] overflow-auto rounded-[13px] border"
        tabIndex={0}
        role="region"
        aria-label={title}
      >
        <table className="w-full min-w-[560px] border-collapse text-sm" data-testid={testId}>
          <thead className="bg-apollo-surface-2 sticky top-0">
            <tr>
              <th scope="col" className={cn(th, "text-left")}>
                {header}
              </th>
              {["People", "Have an iD", "Needs asking", "Suggestion to review"].map((h) => (
                <th key={h} scope="col" className={cn(th, "text-right")}>
                  {h}
                </th>
              ))}
              {left ? (
                <>
                  <th
                    scope="col"
                    className={cn(th, "bg-apollo-page border-apollo-border border-l text-right")}
                  >
                    Left{since === ANY_YEAR ? ", any year" : ` since ${since}`}
                  </th>
                  <th scope="col" className={cn(th, "bg-apollo-page text-right")}>
                    Left, have an iD
                  </th>
                </>
              ) : null}
            </tr>
          </thead>
          {rows.length === 0 ? (
            <tbody>
              <tr>
                <td className="text-muted-foreground px-4 py-3" colSpan={cols}>
                  No one matches these filters.
                </td>
              </tr>
            </tbody>
          ) : groups ? (
            groups.map((g) => (
              <tbody key={g.label}>
                <tr className="bg-apollo-page border-apollo-border border-t">
                  <th scope="rowgroup" colSpan={cols} className="px-4 py-2 text-left font-semibold">
                    {g.label}
                  </th>
                </tr>
                {g.rows.map(body)}
              </tbody>
            ))
          ) : (
            <tbody>{rows.map(body)}</tbody>
          )}
        </table>
      </div>
      {left ? (
        <p className="text-muted-foreground m-0 text-[13px]" data-testid={`${testId}-left-note`}>
          The last two columns are the former employees picked under Status. They are not in
          People or Have an iD.
        </p>
      ) : null}
    </section>
  );
}
