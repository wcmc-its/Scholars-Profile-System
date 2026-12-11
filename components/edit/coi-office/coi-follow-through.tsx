/**
 * `/edit/coi` Follow-through tab: three lists of (scholar, company) pairs —
 * No response (`ignored` in the code), Later disclosed, Reopened (definitions in
 * `lib/api/coi-office-followthrough.ts`). ITEM-LEVEL: the page renders this
 * only for `canViewCoiItemLevel` and 404s the tab for anyone else.
 *
 * A plain server component. The URL is the only state: the "ignored after"
 * control is a GET form, each list pages on its own parameter, and each
 * section's count links to that section.
 */
import Link from "next/link";
import type { ReactNode } from "react";

import type {
  CoiFollowThrough,
  CoiFollowThroughRow,
  CoiFollowThroughSection,
} from "@/lib/api/coi-office-followthrough";
import {
  COI_BASE,
  COI_STATUS_LABEL,
  coiCompanyHref,
  coiScholarHref,
  followThroughHref,
  IGNORED_DAYS,
  type CoiFollowThroughParams,
  type FollowThroughList,
} from "@/lib/edit/coi-office-params";
import { cn } from "@/lib/utils";

const cardClass = "border-apollo-border-strong bg-apollo-surface rounded-[13px] border";
const thClass = "px-3 py-2.5 font-medium";
const tdClass = "px-3 py-2 align-top";
const inputClass =
  "border-apollo-border-strong bg-apollo-surface h-8 rounded-md border px-2 text-[13px]";

export type CoiFollowThroughProps = {
  params: CoiFollowThroughParams;
  data: CoiFollowThrough;
};

type Column = {
  label: string;
  right?: boolean;
  cell: (r: CoiFollowThroughRow) => ReactNode;
};

function statusLabel(s: string): string {
  return (COI_STATUS_LABEL as Record<string, string>)[s] ?? s;
}

const SCHOLAR: Column = {
  label: "Scholar",
  cell: (r) => (
    <>
      <div className="font-medium">
        <Link href={coiScholarHref(r.cwid)} className="text-apollo-slate hover:underline">
          {r.scholarName}
        </Link>
      </div>
      {!r.hasDisclosures && (
        <span
          className="bg-apollo-amber-tint text-apollo-amber border-apollo-amber-tint-border mt-0.5 inline-block rounded-full border px-2 py-px text-[11.5px] whitespace-nowrap"
          title="This scholar has no disclosure at all on file in WRG"
          data-testid="coi-no-disclosures-badge"
        >
          No disclosures on file
        </span>
      )}
      <div className="text-muted-foreground font-mono text-xs">{r.cwid}</div>
      {r.deptName && <div className="text-muted-foreground text-xs">{r.deptName}</div>}
    </>
  ),
};

const COMPANY: Column = {
  label: "Company",
  cell: (r) => (
    <Link href={coiCompanyHref(r.companyKey)} className="text-apollo-slate hover:underline">
      {r.companyName}
    </Link>
  ),
};

/** The count opens the scholar's page, where this company's card lists the
 *  papers it counts (open ones up top, reviewed ones under "reviewed"). */
const PAPERS: Column = {
  label: "Papers",
  right: true,
  cell: (r) => (
    <Link
      href={coiScholarHref(r.cwid)}
      className="text-apollo-slate hover:underline"
      aria-label={`${r.papers} ${r.papers === 1 ? "paper" : "papers"} of ${r.scholarName} naming ${r.companyName}`}
      data-testid="coi-ft-papers"
    >
      {r.papers.toLocaleString("en-US")}
    </Link>
  ),
};
const TIER: Column = { label: "Tier", cell: (r) => r.tier };

const COLUMNS: Record<FollowThroughList, Column[]> = {
  ignored: [
    SCHOLAR,
    COMPANY,
    PAPERS,
    { label: "First seen", cell: (r) => r.firstSeen ?? "—" },
    { label: "Days open", right: true, cell: (r) => r.daysOpen ?? "—" },
  ],
  disclosed: [
    SCHOLAR,
    COMPANY,
    TIER,
    PAPERS,
    { label: "First seen", cell: (r) => r.firstSeen ?? "—" },
    { label: "Resolved", cell: (r) => r.lastSeen ?? "—" },
  ],
  reopened: [
    SCHOLAR,
    COMPANY,
    TIER,
    PAPERS,
    { label: "First seen", cell: (r) => r.firstSeen ?? "—" },
    { label: "Reopened", cell: (r) => r.reopened ?? "—" },
    { label: "Status now", cell: (r) => statusLabel(r.status) },
  ],
};

const SECTION: Record<FollowThroughList, { title: string; note: (days: number) => string }> = {
  ignored: {
    title: "No response",
    note: (days) =>
      `Open High suggestions the scholar has not responded to, open more than ${days} days. Days open counts from when the suggestion last opened.`,
  },
  disclosed: {
    title: "Later disclosed",
    note: () =>
      "Suggestions closed because the company now matches one of the scholar's disclosures in WRG. Closures before this was recorded aren't counted.",
  },
  reopened: {
    title: "Reopened",
    note: () =>
      "Suggestions that were resolved and then came back on a later run: last opened at least an hour after first seen. Reopens from before open dates were recorded can't be told apart and aren't listed.",
  },
};

function Section({
  list,
  section,
  params,
}: {
  list: FollowThroughList;
  section: CoiFollowThroughSection;
  params: CoiFollowThroughParams;
}) {
  const cols = COLUMNS[list];
  const { title, note } = SECTION[list];
  const hrefAt = (page: number) =>
    followThroughHref({ days: params.days, pages: { ...params.pages, [list]: page } }, list);
  return (
    <section id={`coi-ft-${list}`} className="mb-8" data-testid={`coi-ft-${list}`}>
      <h2 className="mb-1 text-base font-semibold">
        {title}{" "}
        <Link
          href={hrefAt(1)}
          className="text-apollo-slate text-sm font-normal hover:underline"
          data-testid={`coi-ft-${list}-count`}
        >
          ({section.total.toLocaleString("en-US")}{" "}
          {section.total === 1 ? "scholar-company pair" : "scholar-company pairs"},{" "}
          {section.papers.toLocaleString("en-US")} {section.papers === 1 ? "paper" : "papers"})
        </Link>
      </h2>
      <p className="text-muted-foreground mb-2 max-w-[86ch] text-[13px]">{note(params.days)}</p>
      {section.rows.length === 0 ? (
        <p className={`${cardClass} text-muted-foreground p-4 text-sm`}>None.</p>
      ) : (
        <div className={`${cardClass} overflow-x-auto`}>
          <table className="w-full min-w-[720px] text-sm">
            <thead className="bg-apollo-surface-2 text-muted-foreground text-left text-[11.5px] tracking-[.06em] uppercase">
              <tr>
                {cols.map((c) => (
                  <th key={c.label} className={cn(thClass, c.right && "text-right")}>
                    {c.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {section.rows.map((r, i) => {
                // Same scholar as the row above: the identity block is not
                // repeated (the name stays for screen readers).
                const sameScholar = i > 0 && section.rows[i - 1].cwid === r.cwid;
                return (
                  <tr
                    key={`${r.cwid}|${r.companyKey}`}
                    className={cn(
                      "border-t",
                      sameScholar ? "border-apollo-border/50" : "border-apollo-border",
                    )}
                    data-testid={`coi-ft-${list}-row`}
                  >
                    {cols.map((c) => (
                      <td
                        key={c.label}
                        className={cn(tdClass, c.right && "text-right tabular-nums")}
                      >
                        {c === SCHOLAR && sameScholar ? (
                          <span className="sr-only">{r.scholarName}</span>
                        ) : (
                          c.cell(r)
                        )}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {section.totalPages > 1 && (
        <div className="mt-3 flex items-center justify-between text-[13px]">
          {section.page > 1 ? (
            <Link href={hrefAt(section.page - 1)} className="text-apollo-slate hover:underline">
              ← Previous
            </Link>
          ) : (
            <span />
          )}
          <span className="text-muted-foreground">
            Page {section.page} of {section.totalPages}
          </span>
          {section.page < section.totalPages ? (
            <Link href={hrefAt(section.page + 1)} className="text-apollo-slate hover:underline">
              Next →
            </Link>
          ) : (
            <span />
          )}
        </div>
      )}
    </section>
  );
}

export function CoiFollowThroughView({ params, data }: CoiFollowThroughProps) {
  return (
    <div data-testid="coi-follow-through">
      <form
        method="get"
        action={COI_BASE}
        className={`${cardClass} mb-6 flex flex-wrap items-end gap-3 p-4`}
        data-testid="coi-ft-filters"
      >
        <input type="hidden" name="tab" value="followthrough" />
        <label className="flex flex-col gap-1 text-[12.5px]">
          <span className="text-muted-foreground">No response after</span>
          <select name="days" defaultValue={String(params.days)} className={inputClass}>
            {IGNORED_DAYS.map((d) => (
              <option key={d} value={d}>
                {d} days
              </option>
            ))}
          </select>
        </label>
        <button
          type="submit"
          className="bg-apollo-slate h-8 rounded-md px-3 text-[13px] font-medium text-white"
        >
          Apply
        </button>
      </form>
      <Section list="ignored" section={data.ignored} params={params} />
      <Section list="disclosed" section={data.disclosed} params={params} />
      <Section list="reopened" section={data.reopened} params={params} />
    </div>
  );
}
