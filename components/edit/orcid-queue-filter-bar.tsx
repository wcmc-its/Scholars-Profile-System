"use client";

/**
 * The ORCID queue's filter bar (v3): search (name, CWID, ORCID iD), then
 * Confidence, Decision, Person type, Department, Institution, How discovered
 * and Different iD on file ("possible errors"), with every applied filter as one row of removable
 * pills and "Clear all". The `/edit/orcid-coverage` bar's popover.
 *
 * Two kinds of facet. Person type, department / division, institution and how
 * discovered (`lib/edit/person-filter.ts` values, `orcid_candidate.source`)
 * read the person tables, so a change navigates to the new
 * `?type=…&unit=…&source=…` and the server reloads the scholar list.
 * Search, Confidence (the best iD's band), Decision and Possible errors (a
 * different iD on file) run in the browser over the loaded summaries
 * (`matchesQueueView`); the Confidence and Decision counts follow the faceting
 * rule (every other browser filter applied, not the facet's own). The server
 * facets count the page's queue loaded without their own pick
 * (`facetSummaries`), through every browser filter; `facets` gives their options.
 *
 * Under `ORCID_COMPARE_VIEW` the Confidence options are the four-label scale:
 * one option per label, each covering the stored bands that read that way
 * (Strong: email verified and strong; Moderate: shared papers and moderate).
 * The filter still holds stored bands.
 *
 * Bulk review (`bulk`) hides Confidence and Decision (it works on unassigned
 * Strong matches only) and puts its rule controls (`children`) in the same row.
 */
import { Search, X } from "lucide-react";
import { useRouter } from "next/navigation";
import * as React from "react";

import { FacetPopover, type FacetDef } from "@/components/edit/facet-popover";
import { useCompareView } from "@/components/edit/orcid-queue/shared";
import type { DataQualityFacetOption, DataQualityFacets } from "@/lib/api/data-quality";
import {
  fundingApplies,
  type FundingFilter,
  fundingOptions,
  parseFunding,
} from "@/lib/edit/funding-filter";
import {
  EMPTY_ORCID_QUEUE_FILTER,
  ORCID_CANDIDATE_SOURCES,
  ORCID_EVIDENCE_LABEL,
  ORCID_QUEUE_BAND_LABEL,
  ORCID_QUEUE_BANDS,
  ORCID_QUEUE_CAMPUS_LABEL,
  ORCID_QUEUE_CAMPUSES,
  ORCID_SOURCE_LABEL,
  matchesQueueSearch,
  orcidQueueHref,
  type OrcidCandidateSource,
  type OrcidQueueBand,
  type OrcidQueueCampus,
  type OrcidQueueData,
  type OrcidQueueFacetGroup,
  type OrcidQueueFacetSummary,
  type OrcidQueueFilter,
  type OrcidQueueSummary,
} from "@/lib/edit/orcid-queue";
import { cn } from "@/lib/utils";

/** The facets that run in the browser. `decision`: open = no decision yet
 *  ("Unassigned"), email = the ETL confirmed an iD from a verified email,
 *  v3 B2 librarian / staff / scholar = a librarian confirmed an iD, or an iD
 *  was ruled out by staff or by the scholar; null = any. */
export type OrcidQueueClientFilter = {
  q: string;
  bands: OrcidQueueBand[];
  decision: OrcidQueueDecisionFacet | null;
  errorsOnly: boolean;
};

export type OrcidQueueDecisionFacet = "open" | "email" | "librarian" | "staff" | "scholar";

/** The summary has that decision. Pure; `open` is left to the caller (it also
 *  reads the decisions made on this page). */
export function hasDecision(s: OrcidQueueFacetSummary, d: Exclude<OrcidQueueDecisionFacet, "open">) {
  if (d === "email") return s.autoConfirmed;
  if (d === "librarian") return !!s.decisions?.librarian;
  if (d === "staff") return !!s.decisions?.byStaff;
  return !!s.decisions?.byScholar;
}

/** Unassigned, from the summary alone; the page adds the decisions made on it. */
const isUnassigned = (s: OrcidQueueFacetSummary) => !s.autoConfirmed && s.candidates.length > 0;

/** The scholar passes the browser filters. `skip` leaves one facet out, for that
 *  facet's own counts. Pure. */
export function matchesQueueView(
  s: OrcidQueueFacetSummary,
  view: OrcidQueueClientFilter,
  isOpen: (s: OrcidQueueFacetSummary) => boolean = isUnassigned,
  skip?: "bands" | "decision",
): boolean {
  if (!matchesQueueSearch(s, view.q)) return false;
  if (
    skip !== "bands" &&
    view.bands.length > 0 &&
    !(s.candidates[0] && view.bands.includes(s.candidates[0].band))
  )
    return false;
  if (view.errorsOnly && !s.conflict) return false;
  if (skip === "decision" || !view.decision) return true;
  return view.decision === "open" ? isOpen(s) : hasDecision(s, view.decision);
}

const SERVER_SCOPE = "Narrows the scholar list.";
const DECISION_LABEL: Record<OrcidQueueDecisionFacet, string> = {
  open: "Unassigned",
  email: "Confirmed by email",
  librarian: "Confirmed by a librarian or unit administrator",
  staff: "Ruled out by staff",
  scholar: "Ruled out by the scholar",
};
const DECISION_FACETS = Object.keys(DECISION_LABEL) as OrcidQueueDecisionFacet[];

export function OrcidQueueFilterBar({
  facets,
  scoped = false,
  filter,
  basePath,
  view,
  onView,
  summaries,
  facetSummaries,
  isOpen = isUnassigned,
  bulk = false,
  children,
  onLookup,
}: {
  /** `ORCID_LOOKUP`: Enter in the search box looks the text up in every tab. */
  onLookup?: (text: string) => void;
  /** A unit administrator's queue: `facets` holds their own units only, which
   *  may be educational programs or centers, so the unit facets are named for
   *  that. */
  scoped?: boolean;
  /** null = the facet load failed: only the source filter is offered. */
  facets: DataQualityFacets | null;
  filter: OrcidQueueFilter;
  basePath: string;
  view: OrcidQueueClientFilter;
  onView: (v: OrcidQueueClientFilter) => void;
  /** For the Confidence, Decision and Possible errors counts. */
  summaries: OrcidQueueSummary[];
  /** The server facets' counts: the queue loaded without that facet's own
   *  pick (`OrcidQueueData.facetSummaries`). Absent = nothing picked there, so
   *  `summaries` is that list already. */
  facetSummaries?: OrcidQueueData["facetSummaries"];
  /** Unassigned, counting the decisions made on this page. */
  isOpen?: (s: OrcidQueueFacetSummary) => boolean;
  /** Bulk review: no Confidence or Decision filter. */
  bulk?: boolean;
  /** Bulk review's rule controls, in the same row. */
  children?: React.ReactNode;
}) {
  const router = useRouter();
  const compare = useCompareView();
  // One Confidence option per label, over the stored bands that read that way:
  // one band each today, two for Strong and for Moderate on the four-label
  // scale. An option's value is its first band.
  const bandGroups: Array<{ label: string; bands: OrcidQueueBand[] }> = [];
  for (const b of ORCID_QUEUE_BANDS) {
    const label = (compare ? ORCID_EVIDENCE_LABEL : ORCID_QUEUE_BAND_LABEL)[b];
    const g = bandGroups.find((x) => x.label === label);
    if (g) g.bands.push(b);
    else bandGroups.push({ label, bands: [b] });
  }
  const bandsOn = bandGroups
    .filter((g) => g.bands.every((b) => view.bands.includes(b)))
    // In the order they were picked into `view.bands`, as before.
    .sort((a, b) => view.bands.indexOf(a.bands[0]!) - view.bands.indexOf(b.bands[0]!));
  const withoutGroup = (g: { bands: OrcidQueueBand[] }) =>
    view.bands.filter((b) => !g.bands.includes(b));
  const [sel, setSel] = React.useState<OrcidQueueFilter>(filter);
  const [, startTransition] = React.useTransition();

  const apply = (next: OrcidQueueFilter) => {
    setSel(next);
    startTransition(() => router.replace(orcidQueueHref(basePath, next), { scroll: false }));
  };

  const count = (pred: (s: OrcidQueueSummary) => boolean) => summaries.filter(pred).length;
  const forBands = summaries.filter((s) => matchesQueueView(s, view, isOpen, "bands"));
  const forDecision = summaries.filter((s) => matchesQueueView(s, view, isOpen, "decision"));
  // Each server facet counts its own unfiltered list, through every browser filter.
  const listFor = (g: OrcidQueueFacetGroup): OrcidQueueFacetSummary[] =>
    (facetSummaries?.[g] ?? summaries).filter((s) => matchesQueueView(s, view, isOpen));
  const forSource = listFor("source");
  const forCampus = listFor("campus");
  const tally = (list: OrcidQueueFacetSummary[], of: (s: OrcidQueueFacetSummary) => string[]) => {
    const n = new Map<string, number>();
    for (const s of list) for (const v of of(s)) n.set(v, (n.get(v) ?? 0) + 1);
    return n;
  };
  const typeCounts = tally(listFor("type"), (s) => (s.roleCategory ? [s.roleCategory] : []));
  const unitCounts = tally(listFor("unit"), (s) => s.unitValues ?? []);
  const instCounts = tally(listFor("inst"), (s) => s.unitValues ?? []);
  const counted = (options: DataQualityFacetOption[], n: Map<string, number>) =>
    options.map((o) => ({ ...o, count: n.get(o.value) ?? 0 }));
  const largestFirst = (options: DataQualityFacetOption[], n: Map<string, number>) =>
    counted(options, n).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  const deptOptions = facets
    ? [
        ...largestFirst(facets.departments, unitCounts),
        ...largestFirst(
          facets.departments.flatMap((d) => d.divisions),
          unitCounts,
        ),
      ]
    : [];
  const confidence: FacetDef = {
    key: "conf",
    label: "Confidence",
    options: bandGroups.map((g) => ({
      value: g.bands[0]!,
      label: g.label,
      count: forBands.filter((s) => s.candidates[0] && g.bands.includes(s.candidates[0].band))
        .length,
    })),
    scope: "The scholar's best iD.",
  };
  const decision: FacetDef = {
    key: "dec",
    label: "Decision",
    single: true,
    options: [
      { value: "all", label: "Any status", count: forDecision.length },
      { value: "open", label: DECISION_LABEL.open, count: forDecision.filter(isOpen).length },
      ...DECISION_FACETS.filter((d) => d !== "open").map((d) => ({
        value: d,
        label: DECISION_LABEL[d],
        count: forDecision.filter((s) =>
          hasDecision(s, d as Exclude<OrcidQueueDecisionFacet, "open">),
        ).length,
      })),
    ],
    scope: "Unassigned: no decision yet. Staff: a librarian, unit administrator or proxy.",
  };
  const serverDefs: FacetDef[] = [
    ...(facets
      ? [
          {
            key: "type",
            label: "Person type",
            options: counted(facets.roleCategories, typeCounts),
            scope: SERVER_SCOPE,
          },
          {
            key: "dept",
            label: scoped ? "Unit" : "Department",
            options: scoped
              ? [...deptOptions, ...largestFirst(facets.centers, unitCounts)]
              : deptOptions,
            search: scoped
              ? "Search your units"
              : `Search ${deptOptions.length} departments and divisions`,
            scope: SERVER_SCOPE,
          },
          {
            key: "inst",
            label: "Institution",
            options: largestFirst(facets.institutions, instCounts),
            search: `Search ${facets.institutions.length} institutions`,
            scope: SERVER_SCOPE,
          },
          // ponytail: colleges for site-wide viewers only until per-college access (plan Step 2).
          ...(!scoped && (facets.colleges?.length ?? 0) > 0
            ? [
                {
                  key: "college",
                  label: "College",
                  options: counted(facets.colleges ?? [], unitCounts),
                  scope: SERVER_SCOPE,
                  wide: true,
                },
              ]
            : []),
          // A unit administrator with no unit of a kind has nothing to pick there,
          // and one with a single unit has nothing to pick at all.
        ].filter(
          (d) =>
            !scoped ||
            (d.key === "type"
              ? d.options.length > 0
              : d.options.length > 0 &&
                deptOptions.length + facets.centers.length + facets.institutions.length > 1),
        )
      : []),
    ...(facets && fundingApplies(facets)
      ? [
          {
            key: "funding",
            label: "Funding",
            single: true,
            options: fundingOptions(sel.funding ?? "all").map((o) => ({ ...o, count: -1 })),
            scope: SERVER_SCOPE,
          },
        ]
      : []),
    {
      key: "source",
      label: "How discovered",
      options: ORCID_CANDIDATE_SOURCES.map((s) => ({
        value: s,
        label: ORCID_SOURCE_LABEL[s],
        count: forSource.filter((x) => x.candidates.some((c) => c.sources.includes(s))).length,
      })),
      scope: "Scholars with an iD found this way.",
    },
    {
      key: "campus",
      label: "Campus",
      options: ORCID_QUEUE_CAMPUSES.map((c) => ({
        value: c,
        label: ORCID_QUEUE_CAMPUS_LABEL[c],
        count: forCampus.filter((x) => (x.campus ?? "wcm") === c).length,
      })),
      scope: SERVER_SCOPE,
    },
  ];

  const serverSelected = (d: FacetDef): string[] =>
    d.key === "type"
      ? sel.types
      : d.key === "source"
        ? sel.sources
        : d.key === "campus"
          ? sel.campuses
          : d.key === "funding"
            ? sel.funding
              ? [sel.funding]
              : []
            : sel.units.filter((u) => d.options.some((o) => o.value === u));
  const flip = <T extends string>(xs: T[], v: T) =>
    (xs.includes(v) ? xs.filter((x) => x !== v) : [...xs, v]).sort();
  const setFunding = (f: FundingFilter) =>
    apply({ ...sel, funding: f === "all" ? undefined : f });
  const toggleServer = (d: FacetDef, value: string) => {
    if (d.key === "type") return apply({ ...sel, types: flip(sel.types, value) });
    if (d.key === "source")
      return apply({ ...sel, sources: flip(sel.sources, value as OrcidCandidateSource) });
    if (d.key === "campus")
      return apply({ ...sel, campuses: flip(sel.campuses, value as OrcidQueueCampus) });
    if (d.key === "funding") return setFunding(parseFunding(value));
    apply({ ...sel, units: flip(sel.units, value) });
  };
  const clearServer = (d: FacetDef) => {
    if (d.key === "type") return apply({ ...sel, types: [] });
    if (d.key === "source") return apply({ ...sel, sources: [] });
    if (d.key === "campus") return apply({ ...sel, campuses: [] });
    if (d.key === "funding") return setFunding("all");
    const mine = new Set(d.options.map((o) => o.value));
    apply({ ...sel, units: sel.units.filter((u) => !mine.has(u)) });
  };
  const labelOf = (d: FacetDef, v: string) => d.options.find((o) => o.value === v)?.label ?? v;

  const pills: Array<{ key: string; label: string; value: string; clear: () => void }> = [
    ...(view.q.trim()
      ? [
          {
            key: "q",
            label: "Search",
            value: `“${view.q.trim()}”`,
            clear: () => onView({ ...view, q: "" }),
          },
        ]
      : []),
    // The default (Unassigned) is already on the Decision button: no pill for it.
    ...(view.decision && view.decision !== "open"
      ? [
          {
            key: "dec",
            label: "Decision",
            value: DECISION_LABEL[view.decision],
            clear: () => onView({ ...view, decision: null }),
          },
        ]
      : []),
    ...bandsOn.map((g) => ({
      key: `conf:${g.bands[0]}`,
      label: "Confidence",
      value: g.label,
      clear: () => onView({ ...view, bands: withoutGroup(g) }),
    })),
    ...(view.errorsOnly
      ? [
          {
            key: "err",
            label: "Show",
            value: "Different iD on file",
            clear: () => onView({ ...view, errorsOnly: false }),
          },
        ]
      : []),
    ...serverDefs.flatMap((d) =>
      serverSelected(d).map((v) => ({
        key: `${d.key}:${v}`,
        label: d.label,
        value: labelOf(d, v),
        clear: () => toggleServer(d, v),
      })),
    ),
  ];
  const errors = count((s) => s.conflict);

  return (
    <div
      className="border-apollo-border -mx-6 flex flex-col gap-2.5 border-y px-6 py-3"
      data-testid="orcid-queue-filters"
    >
      <div className="flex flex-wrap items-center gap-2">
        <label className="border-apollo-border-strong bg-apollo-surface flex h-[34px] w-full max-w-[260px] items-center gap-2 rounded-lg border px-2.5">
          <Search className="text-muted-foreground size-3.5 shrink-0" aria-hidden />
          <input
            type="search"
            value={view.q}
            onChange={(e) => onView({ ...view, q: e.target.value })}
            onKeyDown={onLookup ? (e) => e.key === "Enter" && onLookup(view.q) : undefined}
            placeholder="Name, CWID or ORCID iD"
            aria-label="Search by name, CWID or ORCID iD"
            className="min-w-0 flex-1 bg-transparent text-[13.5px] outline-none"
            data-testid="orcid-queue-search"
          />
        </label>
        {bulk ? null : (
          <>
            <FacetPopover
              def={confidence}
              selected={bandsOn.map((g) => g.bands[0]!)}
              onToggle={(v) => {
                const g = bandGroups.find((x) => x.bands[0] === v);
                if (!g) return;
                onView({
                  ...view,
                  bands: bandsOn.includes(g)
                    ? withoutGroup(g)
                    : [...withoutGroup(g), ...g.bands].sort(),
                });
              }}
              onClear={() => onView({ ...view, bands: [] })}
              valueLabel={(v) => labelOf(confidence, v)}
              testIdPrefix="orcid-queue-filter"
            />
            <FacetPopover
              def={decision}
              selected={view.decision ? [view.decision] : []}
              onToggle={(v) =>
                onView({
                  ...view,
                  decision: (DECISION_FACETS as string[]).includes(v)
                    ? (v as OrcidQueueDecisionFacet)
                    : null,
                })
              }
              onClear={() => onView({ ...view, decision: null })}
              valueLabel={(v) => labelOf(decision, v)}
              testIdPrefix="orcid-queue-filter"
            />
          </>
        )}
        {serverDefs.map((d) => (
          <FacetPopover
            key={d.key}
            def={d}
            selected={serverSelected(d)}
            onToggle={(v) => toggleServer(d, v)}
            onClear={() => clearServer(d)}
            valueLabel={(v) => labelOf(d, v)}
            testIdPrefix="orcid-queue-filter"
          />
        ))}
        <button
          type="button"
          aria-pressed={view.errorsOnly}
          onClick={() => onView({ ...view, errorsOnly: !view.errorsOnly })}
          className={cn(
            "bg-apollo-surface inline-flex h-[34px] items-center rounded-lg border px-3 text-[13.5px] whitespace-nowrap",
            view.errorsOnly
              ? "border-apollo-slate"
              : errors > 0
                ? "border-apollo-amber-tint-border bg-apollo-amber-tint text-apollo-amber"
                : "border-apollo-border-strong",
          )}
          title="Scholars with a different iD already on file"
          data-testid="orcid-queue-filter-errors"
        >
          Different iD on file · {errors.toLocaleString("en-US")}
        </button>
        {children}
        {facets === null ? (
          <span className="text-muted-foreground text-xs">
            Person type, department and institution filters are unavailable right now.
          </span>
        ) : null}
      </div>
      {pills.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5" data-testid="orcid-queue-filter-chips">
          {pills.map((p) => (
            <span
              key={p.key}
              className="border-apollo-slate-tint-border bg-apollo-slate-tint inline-flex h-[28px] items-center gap-1.5 rounded-full border pr-1 pl-3 text-[13px] whitespace-nowrap"
            >
              <span className="text-muted-foreground">{p.label}</span>
              <span className="text-apollo-slate font-semibold">{p.value}</span>
              <button
                type="button"
                onClick={p.clear}
                aria-label={`Remove ${p.label}: ${p.value}`}
                className="text-muted-foreground hover:bg-apollo-surface hover:text-foreground flex size-5 items-center justify-center rounded-full"
              >
                <X className="size-[11px]" strokeWidth={2.6} aria-hidden />
              </button>
            </span>
          ))}
          <button
            type="button"
            onClick={() => {
              onView({ q: "", bands: [], decision: null, errorsOnly: false });
              if (
                pills.some(
                  (p) => !["q", "dec", "err"].includes(p.key) && !p.key.startsWith("conf:"),
                )
              )
                apply(EMPTY_ORCID_QUEUE_FILTER);
            }}
            className="text-foreground h-[28px] px-2 text-[13px]"
            data-testid="orcid-queue-clear-all"
          >
            Clear all
          </button>
        </div>
      ) : null}
    </div>
  );
}
