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
}: {
  title: string;
  header: string;
  note?: string;
  rows: CoverageRow[];
  groups?: { label: string; rows: CoverageRow[] }[];
  hrefs: (r: CoverageRow) => RowHrefs;
  testId: string;
}) {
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
            </tr>
          </thead>
          {rows.length === 0 ? (
            <tbody>
              <tr>
                <td className="text-muted-foreground px-4 py-3" colSpan={5}>
                  No one matches these filters.
                </td>
              </tr>
            </tbody>
          ) : groups ? (
            groups.map((g) => (
              <tbody key={g.label}>
                <tr className="bg-apollo-page border-apollo-border border-t">
                  <th scope="rowgroup" colSpan={5} className="px-4 py-2 text-left font-semibold">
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
    </section>
  );
}
