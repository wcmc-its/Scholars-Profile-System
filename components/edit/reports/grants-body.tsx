/**
 * Report 4 — Grants. Server-rendered only — the From/To pickers are native
 * `<input type="date">`s and the investigator list is native checkboxes inside
 * a plain `method="GET"` form, so applying is a normal navigation to
 * `?from=&to=&pi=<cwid>&new=1&center=<code>` (legacy `?asOf=` still works),
 * no client component.
 *
 * Data comes from `loadCenterActiveGrants` (`lib/edit/cancer-center-grants-
 * report.ts`) — one row per `Grant` row held by a center member, active at any
 * point in the chosen window (`isFundingActiveAsOf`, `lib/funding-active.ts`).
 *
 * The body of what was `app/edit/reports/4/page.tsx`, moved verbatim into the
 * registry shape (`components/edit/reports/report-registry.ts`): the session / gate / shell /
 * header frame is the dynamic page's; this owns only the report. Unit-gated,
 * center-only (`REPORT_NUMBERS_BY_KIND`). The static subtitle `<p>` is
 * returned as `subtitle` (the header's children).
 */
import Link from "next/link";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { db } from "@/lib/db";
import {
  filterGrants,
  grantsQuery,
  loadCenterActiveGrants,
  parseGrantsParams,
} from "@/lib/edit/cancer-center-grants-report";
import { ReportDownload } from "@/components/edit/reports/report-ui";
import { toSearchParams } from "@/lib/edit/core-report-common";
import type { ReportRender, UnitReportProps } from "@/components/edit/reports/report-registry";
import { fundingRoleLabel } from "@/lib/funding-roles";
import { extractLastNameSort } from "@/lib/name-sort";
import { ScholarHoverCard } from "@/components/edit/scholar-hover-card";

/** UTC-safe date display — avoids the off-by-one a bare `toLocaleDateString()`
 *  risks on a UTC-midnight `@db.Date` value when the server's local zone is
 *  west of UTC. */
function formatDate(d: Date): string {
  return d.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });
}

/** Report 4's body: the window + investigator form, counts, and the grants. */
export async function renderGrantsReport({ code, searchParams }: UnitReportProps): Promise<ReportRender> {
  const p = parseGrantsParams(toSearchParams(searchParams));
  const inWindow = await loadCenterActiveGrants(code, p, db.read);
  const byPi = filterGrants(inWindow, { pis: p.pis, newOnly: false });
  const grants = p.newOnly ? byPi.filter((g) => g.isNew) : byPi;
  const newCount = byPi.filter((g) => g.isNew).length;
  const investigators = [...new Map(inWindow.map((g) => [g.cwid, g.piName])).entries()].sort(
    ([, a], [, b]) => extractLastNameSort(a).localeCompare(extractLastNameSort(b)) || a.localeCompare(b),
  );
  const single = p.fromIso === p.toIso;
  const span = single ? `as of ${formatDate(p.from)}` : `between ${formatDate(p.from)} and ${formatDate(p.to)}`;
  const href = (newOnly: boolean) =>
    `?center=${encodeURIComponent(code)}&${grantsQuery({ ...p, newOnly })}`;

  return {
    subtitle: <p>This center’s members’ grants active during the chosen dates.</p>,
    aside: (
      <ReportDownload
        href={`/api/edit/reports/grants?center=${encodeURIComponent(code)}&${grantsQuery(p)}`}
        note="The grants shown, with a New in period column and a Criteria sheet."
        testId="grants-report"
      />
    ),
    main: (
      <>
        <form method="GET" className="mb-4 flex flex-wrap items-end gap-2">
          <input type="hidden" name="center" value={code} />
          {p.newOnly && <input type="hidden" name="new" value="1" />}
          <div>
            <label htmlFor="from" className="text-muted-foreground mb-1 block text-xs font-medium">
              Active from
            </label>
            <Input id="from" type="date" name="from" defaultValue={p.fromIso} className="h-9 w-44" />
          </div>
          <div>
            <label htmlFor="to" className="text-muted-foreground mb-1 block text-xs font-medium">
              to
            </label>
            <Input id="to" type="date" name="to" defaultValue={p.toIso} className="h-9 w-44" />
          </div>
          {investigators.length > 0 && (
            <details className="relative">
              <summary className="border-input flex h-9 cursor-pointer items-center rounded-md border px-3 text-sm">
                {p.pis.size === 0 ? "All investigators" : `${p.pis.size} investigator${p.pis.size === 1 ? "" : "s"}`}
              </summary>
              <fieldset className="bg-background absolute z-10 mt-1 max-h-80 w-72 overflow-y-auto rounded-md border p-2 shadow-md">
                <legend className="sr-only">Investigators</legend>
                {investigators.map(([cwid, name]) => (
                  <label key={cwid} className="flex items-center gap-2 py-0.5 text-sm">
                    <input type="checkbox" name="pi" value={cwid} defaultChecked={p.pis.has(cwid)} />
                    {name}
                  </label>
                ))}
              </fieldset>
            </details>
          )}
          <Button type="submit" size="sm" variant="outline">
            Apply
          </Button>
        </form>

        {byPi.length > 0 && (
          <p className="text-sm" data-testid="grants-counts">
            <Link href={href(false)} className={p.newOnly ? "underline" : "font-semibold"}>
              {byPi.length.toLocaleString()} grant{byPi.length === 1 ? "" : "s"}
            </Link>{" "}
            active {span}
            {!single && (
              <>
                {" · "}
                <Link href={href(true)} className={p.newOnly ? "font-semibold" : "underline"}>
                  {newCount.toLocaleString()} new
                </Link>{" "}
                (started in this period)
              </>
            )}
          </p>
        )}

        {grants.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            No {p.newOnly ? "new " : ""}grants for {p.pis.size === 0 ? "this center’s members" : "the chosen investigators"}{" "}
            {span}.
          </p>
        ) : (
          <div className="border-apollo-border bg-apollo-surface mt-4 overflow-x-auto rounded-md border">
            <table className="w-full min-w-[1100px] border-collapse text-sm">
              <thead className="bg-apollo-surface-2">
                <tr className="border-apollo-border border-b text-left text-xs uppercase tracking-wide text-muted-foreground">
                  <th className="py-1.5 pr-2">PI</th>
                  <th className="py-1.5 pr-2">Award number</th>
                  <th className="py-1.5 pr-2">Project title</th>
                  <th className="py-1.5 pr-2">Sponsor</th>
                  <th className="py-1.5 pr-2">Role</th>
                  <th className="py-1.5 pr-2">Start date</th>
                  <th className="py-1.5 pr-2">End date</th>
                  <th className="py-1.5 pr-2">New in period</th>
                  <th className="py-1.5 pr-2">Also on this grant</th>
                </tr>
              </thead>
              <tbody>
                {grants.map((g, i) => (
                  <tr key={`${g.cwid}-${i}`} className="border-apollo-border border-b align-top">
                    <td className="py-1.5 pr-2">
                      <ScholarHoverCard cwid={g.cwid}>
                        <span className="hover:underline">{g.piName}</span>
                      </ScholarHoverCard>
                    </td>
                    <td className="whitespace-nowrap py-1.5 pr-2">{g.awardNumber ?? ""}</td>
                    <td className="py-1.5 pr-2">{g.title}</td>
                    <td className="py-1.5 pr-2">{g.sponsor}</td>
                    <td className="py-1.5 pr-2">{fundingRoleLabel(g.role)}</td>
                    <td className="py-1.5 pr-2">{formatDate(g.startDate)}</td>
                    <td className="py-1.5 pr-2">{formatDate(g.endDate)}</td>
                    <td className="py-1.5 pr-2">{g.isNew ? "New" : ""}</td>
                    <td className="py-1.5 pr-2">{g.otherMembers.join("; ")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </>
    ),
  };
}
