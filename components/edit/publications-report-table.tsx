"use client";

import * as React from "react";

import { RosterFacet, type FacetOption } from "@/components/center/center-roster-facets";
import { HoverTooltip } from "@/components/ui/hover-tooltip";
import { PubAbstract, PubTitle } from "@/components/publication/pub-html";
import { StageBadge } from "@/components/publication/stage-badge";
import { byCareerStage, formatRoleCategory } from "@/lib/role-display";
import type { PublicationsReportRow } from "@/lib/edit/cancer-center-publications-report";
import { TRANSLATIONAL_STAGES, translationalStageDisplay } from "@/lib/translational-stage";

/**
 * `/edit/reports/3` ("Publications") — the client-island table + Person-type
 * filter rail. Org-unit publications reports plan (2026-08-16): all rows load
 * server-side in one shot (`components/edit/reports/publications-body.tsx`); filtering is
 * in-memory, no fetch — the SAME client-island shape `components/edit/
 * reports-index.tsx`'s own `ReportsTable` already proves out (checkboxes,
 * `React.useMemo` filter, `RosterFacet` for the checkbox list), reused rather
 * than the URL-navigating pattern `profiles-filters.tsx` uses elsewhere.
 *
 * "Prominent" (per the plan): Person type sits alone at the top of a rail the
 * same visual weight report `2a`'s "Unit type" rail gets — not tucked behind
 * an overflow toggle.
 *
 * Person type = `Scholar.roleCategory` on a row's CONFIRMED unit-member
 * authors (`PublicationsReportRow.authorRoleCategories`, computed server-side
 * — see that module). A row with no selected role category among its authors
 * is filtered out; with nothing selected, every row shows. The table opens
 * with Full-time faculty selected. Options use the
 * shared label (`formatRoleCategory`) and career-stage order (`byCareerStage`)
 * the Profiles / report 8 facets use.
 *
 * Translational stage (`stageEnabled`, SEARCH_PUBS_TRANSLATIONAL_STAGE_FACET):
 * a second facet under Person type, in fixed T0..T3-4 order plus "No stage"
 * (NA, low confidence, or not yet classified, which is most papers), and a
 * Stage column. Facets AND together; values within one facet OR.
 */

/** The Person type facet's starting pick: full-time faculty, the reports'
 *  default (`DEFAULT_PERSON_TYPES`, `lib/edit/person-filter.ts`; not imported,
 *  as that module is server-side). */
const DEFAULT_ROLE = "full_time_faculty";

/** The "No stage" facet value. */
const NO_STAGE = "none";

/** A row's Year facet key ("none" when the paper has no year). */
const yearKey = (y: number | null) => (y === null ? NO_STAGE : String(y));

const thClass = "px-3 py-2 font-medium";
const tdClass = "px-3 py-2";

function fmtScore(n: number | null, digits = 1): string {
  return n === null ? "—" : n.toFixed(digits);
}

export function PublicationsReportTable({
  rows,
  stageEnabled = false,
  everyone = false,
  authorsLabel = "Investigators",
}: {
  rows: ReadonlyArray<PublicationsReportRow>;
  stageEnabled?: boolean;
  /** A center's or a core's report: its people are of any person type. */
  everyone?: boolean;
  /** Header of the column listing each row's unit authors. */
  authorsLabel?: string;
}) {
  // Opens on full-time faculty, when a row has one among its authors (else
  // the pick would name no option, and could not be unticked).
  const [selectedRoles, setSelectedRoles] = React.useState<ReadonlySet<string>>(
    () => new Set(!everyone && rows.some((r) => r.authorRoleCategories.includes(DEFAULT_ROLE)) ? [DEFAULT_ROLE] : []),
  );
  const [selectedStages, setSelectedStages] = React.useState<ReadonlySet<string>>(new Set());
  const [selectedYears, setSelectedYears] = React.useState<ReadonlySet<string>>(new Set());

  // Newest first; "No year" last.
  const yearOptions: FacetOption[] = React.useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of rows) counts.set(yearKey(r.year), (counts.get(yearKey(r.year)) ?? 0) + 1);
    return Array.from(counts.entries())
      .map(([value, count]) => ({ value, label: value === NO_STAGE ? "No year" : value, count }))
      .sort((a, b) => (a.value === NO_STAGE ? 1 : b.value === NO_STAGE ? -1 : b.value.localeCompare(a.value)));
  }, [rows]);

  const roleOptions: FacetOption[] = React.useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of rows) {
      for (const role of new Set(r.authorRoleCategories)) {
        counts.set(role, (counts.get(role) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .map(([value, count]) => ({ value, label: formatRoleCategory(value) ?? value, count }))
      .sort(byCareerStage);
  }, [rows]);

  const stageOptions: FacetOption[] = React.useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of rows) {
      const key = r.translationalStage ?? NO_STAGE;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return [
      ...TRANSLATIONAL_STAGES.map((st) => ({
        value: st,
        label: translationalStageDisplay(st),
        count: counts.get(st) ?? 0,
      })),
      { value: NO_STAGE, label: "No stage", count: counts.get(NO_STAGE) ?? 0 },
    ];
  }, [rows]);

  const toggler = (set: React.Dispatch<React.SetStateAction<ReadonlySet<string>>>) => (value: string) =>
    set((prev) => {
      const next = new Set(prev);
      if (next.has(value)) next.delete(value);
      else next.add(value);
      return next;
    });
  const toggleStage = toggler(setSelectedStages);
  const toggleRole = toggler(setSelectedRoles);
  const toggleYear = toggler(setSelectedYears);

  const filteredRows = React.useMemo(() => {
    if (selectedRoles.size === 0 && selectedStages.size === 0 && selectedYears.size === 0) return rows;
    return rows.filter(
      (r) =>
        (selectedRoles.size === 0 || r.authorRoleCategories.some((rc) => selectedRoles.has(rc))) &&
        (selectedStages.size === 0 || selectedStages.has(r.translationalStage ?? NO_STAGE)) &&
        (selectedYears.size === 0 || selectedYears.has(yearKey(r.year))),
    );
  }, [rows, selectedRoles, selectedStages, selectedYears]);

  return (
    <div className="mt-4 grid grid-cols-[220px_1fr] items-start gap-5" data-testid="pubs-report-body">
      <div className="border-apollo-rail-border bg-apollo-rail flex flex-col gap-4 rounded-xl border p-3">
        <RosterFacet
          title="Person type"
          options={roleOptions}
          selected={selectedRoles}
          onToggle={toggleRole}
          collapseAfter={10}
        />
        <RosterFacet
          title="Year"
          options={yearOptions}
          selected={selectedYears}
          onToggle={toggleYear}
          collapseAfter={10}
        />
        {stageEnabled ? (
          <RosterFacet
            title="Translational stage"
            options={stageOptions}
            selected={selectedStages}
            onToggle={toggleStage}
          />
        ) : null}
      </div>

      <div className="flex flex-col gap-2">
        <p className="text-muted-foreground text-xs" data-testid="pubs-report-filtered-count">
          Showing {filteredRows.length.toLocaleString()} of {rows.length.toLocaleString()} matched publications.
        </p>
        <div className="border-apollo-border bg-apollo-surface overflow-x-auto rounded-md border">
          <table className="w-full text-sm" data-testid="pubs-report-table">
            <thead className="bg-apollo-surface-2 text-muted-foreground text-left">
              <tr className="border-apollo-border border-b">
                <th className={thClass}>Publication</th>
                <th className={thClass}>{authorsLabel}</th>
                <th className={thClass}>Journal</th>
                {stageEnabled ? <th className={thClass}>Stage</th> : null}
                <th className={thClass}>Impact score</th>
                <th className={thClass}>Journal IF</th>
                <th className={thClass}>5-yr IF</th>
                <th className={thClass}>Quartile</th>
              </tr>
            </thead>
            <tbody>
              {filteredRows.map((r) => (
                <tr
                  key={r.pmid}
                  className="border-apollo-border border-b align-top"
                  data-testid={`pubs-report-row-${r.pmid}`}
                >
                  <td className={tdClass}>
                    <a
                      href={`https://pubmed.ncbi.nlm.nih.gov/${encodeURIComponent(r.pmid)}/`}
                      target="_blank"
                      rel="noreferrer"
                      className="hover:underline"
                    >
                      <PubTitle value={r.title} />
                    </a>
                    {r.year === null ? null : (
                      <span className="text-muted-foreground ml-1">({r.year})</span>
                    )}
                    <PubAbstract
                      as="p"
                      className="text-muted-foreground mt-1 text-xs"
                      data-testid={`pubs-report-synopsis-${r.pmid}`}
                      value={r.synopsis}
                    />
                  </td>
                  <td className={tdClass} data-testid={`pubs-report-authors-${r.pmid}`}>
                    {r.unitAuthors.map((a, i) => (
                      <React.Fragment key={a.cwid}>
                        {i > 0 ? ", " : null}
                        <a href={`/scholars/${a.slug}`} className="whitespace-nowrap hover:underline">
                          {a.name}
                        </a>
                      </React.Fragment>
                    ))}
                  </td>
                  <td className={tdClass}>{r.matchedJournalTitle}</td>
                  {stageEnabled ? (
                    <td className={`${tdClass} whitespace-nowrap`} data-testid={`pubs-report-stage-${r.pmid}`}>
                      {r.translationalStage ? <StageBadge stage={r.translationalStage} /> : "—"}
                    </td>
                  ) : null}
                  <td className={`${tdClass} whitespace-nowrap`}>
                    {r.impactScore === null ? (
                      "—"
                    ) : r.impactJustification ? (
                      <HoverTooltip text={r.impactJustification} wide>
                        <span className="cursor-default underline decoration-dotted">
                          {fmtScore(r.impactScore, 0)}
                        </span>
                      </HoverTooltip>
                    ) : (
                      fmtScore(r.impactScore, 0)
                    )}
                  </td>
                  <td className={`${tdClass} whitespace-nowrap`}>{fmtScore(r.impactScore1)}</td>
                  <td className={`${tdClass} whitespace-nowrap`}>{fmtScore(r.impactScore2)}</td>
                  <td className={`${tdClass} whitespace-nowrap`}>{r.quartile ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {filteredRows.length === 0 ? (
          <p className="text-muted-foreground text-sm" data-testid="pubs-report-no-rows">
            No matched publications for the selected filters.
          </p>
        ) : null}
      </div>
    </div>
  );
}
