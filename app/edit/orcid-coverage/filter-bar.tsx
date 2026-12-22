/**
 * The ORCID coverage filter bar: one sticky row of dropdown filters (NIH
 * funding, person type, department, center, institution), the active
 * selections as removable chips beneath it, and "Clear all".
 *
 * A client island for the popovers only. Every change navigates to the new
 * `?type=…&unit=…&nih=…` and the server recomputes. No type = the server's default
 * person types; `type=any` = every type (`orcidCoverageQuery` in
 * lib/edit/orcid-coverage — mirrored here because that module pulls Prisma into
 * the client bundle).
 *
 * Campus is a three-way choice: Weill Cornell Medicine (the default, no
 * `campus` param), Cornell Ithaca, or Both (`campus=all`; the option's own value
 * is "both" because `FacetPopover` reads a single-select "all" as "nothing
 * selected"). Funding and the unit facets are WCM concepts: hidden on
 * Cornell Ithaca. On Both, funding narrows the WCM half only, and picking a
 * unit leaves Both: a unit names its own people (`pickUnits`). Person type offers
 * the six Cornell Ithaca roles whenever Ithaca people are in view. A person-type
 * selection belongs to the campus it was made on, so a switch to Both starts
 * with none (`campusSwitch`).
 */
"use client";

import { X } from "lucide-react";
import { useRouter } from "next/navigation";
import * as React from "react";

import { FacetPopover, type FacetDef } from "@/components/edit/facet-popover";
import type { DataQualityFacets } from "@/lib/api/data-quality";
import { type FundingFilter, fundingOptions } from "@/lib/edit/funding-filter";
import type { CampusView } from "@/lib/edit/orcid-coverage";
import {
  type Status,
  type StatusParams,
  ANY_YEAR,
  DEFAULT_SINCE,
  FIRST_SINCE,
  FORMER_GROUPS,
  NO_ALUMNI_HERE,
  STATUS_LABELS,
  appendStatus,
  normalStatus,
  onlyIthacaUnits,
  statusInView,
  statusSummary,
} from "@/lib/edit/orcid-coverage-status";
import { ITHACA_ROLES } from "@/lib/eligibility";
import { formatRoleCategory } from "@/lib/role-display";

type Sel = StatusParams & {
  nih: FundingFilter;
  types: string[];
  units: string[];
  campus?: CampusView;
};

const STATUS_NOTES: Partial<Record<Status, string>> = {
  alumni: "PhD and MD graduates",
  faculty: "Full-time and part-time",
  staff: "The “Non-faculty academic” person type",
};

const BOTH = "Narrows every number on the page.";
const WCM_HALF = "Narrows Weill Cornell Medicine only.";

const isIthacaRole = (t: string) => (ITHACA_ROLES as readonly string[]).includes(t);
/** The Cornell Ithaca person types, in roster order. */
const ITHACA_TYPE_OPTIONS = ITHACA_ROLES.map((value) => ({
  value,
  label: formatRoleCategory(value) ?? value,
  count: -1,
}));

/** The Person type options for a campus view. They count the page's population, so
 *  they add up to its total: the facet load already holds exactly the rows the view
 *  reads (Cornell Ithaca rows only when shown). Cornell Ithaca lists all six roles.
 *  Pure. */
export function typeOptions(roles: DataQualityFacets["roleCategories"], campus?: CampusView) {
  if (campus !== "ithaca") return roles;
  const count = new Map(roles.map((r) => [r.value, r.count]));
  return ITHACA_TYPE_OPTIONS.map((o) => ({
    ...o,
    count: count.get(o.value) ?? 0,
  }));
}

/** `PERSON_TYPE_ANY` in lib/edit/person-filter: every type, the default's left-out ones too. */
const ANY = "any";

/** A campus switch keeps only the selections that still mean something there.
 *  To Both from one campus, the person types are dropped: they are that campus's
 *  roles and would leave the other campus empty. The units go too: they name their
 *  own people. Same as opening `?campus=all`. To Weill Cornell Medicine, Cornell
 *  Ithaca's own units go. Pure. */
export function campusSwitch(sel: Sel, campus: CampusView): Sel {
  if (campus === "ithaca")
    return { ...sel, nih: "all", units: [], types: sel.types.filter(isIthacaRole), campus };
  if (campus === "wcm")
    return {
      ...sel,
      types: sel.types.filter((t) => !isIthacaRole(t)),
      units: onlyIthacaUnits(sel.units) ? [] : sel.units,
      campus,
    };
  return sel.campus === "all" ? sel : { ...sel, types: [], units: [], campus };
}

/** The selection with `units`. The first unit leaves the two-campus view. Pure. */
export function pickUnits(sel: Sel, units: string[]): Sel {
  if (units.length === 0 || sel.units.length > 0) return { ...sel, units };
  // A college picked on the Cornell Ithaca view keeps its person types.
  if (sel.campus === "ithaca" && units.every((u) => u.startsWith("college:")))
    return { ...sel, campus: "wcm", units };
  return { ...campusSwitch(sel, "wcm"), units };
}

function query(s: Sel) {
  const q = new URLSearchParams();
  for (const t of s.types) q.append("type", t);
  for (const u of s.units) q.append("unit", u);
  q.set("nih", s.nih);
  if (s.campus === "ithaca" || s.campus === "all") q.set("campus", s.campus);
  appendStatus(q, s);
  return `?${q.toString()}`;
}

export function CoverageFilterBar({
  facets,
  initial,
  scoped = false,
  hideType = false,
  hideNih = false,
  ownUnits = [],
  statusCounts = {},
}: {
  /** People per status under the other filters; a missing one shows no number. */
  statusCounts?: Partial<Record<Status, number>>;
  /** A scoped viewer's own units, shown as chosen when none is picked, the way the
   *  default campus is (Paul, 12-18). Not removable: they are what the page counts. */
  ownUnits?: string[];
  /** Cornell Ithaca colleges: no NIH data, so no NIH filter unless one is already on. */
  hideNih?: boolean;
  /** An educational program: all students, so no person-type filter unless one is
   *  already on (it must stay removable). */
  hideType?: boolean;
  facets: DataQualityFacets;
  /** Unit mode: `facets` are the viewer's own units, and there is no campus
   *  choice (the server ignores `campus` for them). */
  scoped?: boolean;
  initial: Sel;
}) {
  const router = useRouter();
  const [sel, setSel] = React.useState<Sel>(initial);
  const [, startTransition] = React.useTransition();

  const apply = (next: Sel) => {
    setSel(next);
    startTransition(() => router.replace(`/edit/orcid-coverage${query(next)}`, { scroll: false }));
  };

  const units = new Set(sel.units);
  // Departments largest-first, THEN divisions (a division's label names its parent).
  const deptOptions = [
    ...facets.departments,
    ...facets.departments
      .flatMap((d) => d.divisions)
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)),
  ];
  const ithaca = sel.campus === "ithaca";
  // A college is Cornell Ithaca's, though it leaves the campus view (`pickUnits`).
  const colleges = onlyIthacaUnits(sel.units);
  const view = statusInView(sel.status, {
    campus: sel.campus,
    units: sel.units,
    own: scoped ? ownUnits : undefined,
  });
  const since = sel.since ?? DEFAULT_SINCE;
  const years = Array.from(
    { length: new Date().getUTCFullYear() - FIRST_SINCE + 1 },
    (_, i) => FIRST_SINCE + i,
  ).reverse();
  const former = FORMER_GROUPS.filter(
    (g) => view.noRecord === null && (g !== "alumni" || view.alumni),
  );
  const allDefs: FacetDef[] = [
    {
      key: "campus",
      label: "Campus",
      single: true,
      options: [
        { value: "wcm", label: "Weill Cornell Medicine", count: -1 },
        { value: "ithaca", label: "Cornell Ithaca", count: -1 },
        { value: "both", label: "Both", count: -1 },
      ],
      scope: BOTH,
    },
    {
      key: "nih",
      label: "Funding",
      single: true,
      options: fundingOptions(sel.nih).map((o) => ({ ...o, count: -1 })),
      scope: sel.campus === "all" ? WCM_HALF : BOTH,
    },
    {
      key: "type",
      label: "Person type",
      options: typeOptions(facets.roleCategories, sel.campus),
      scope: BOTH,
    },
    {
      key: "status",
      label: "Status",
      options: [
        { value: "current", label: STATUS_LABELS.current, count: statusCounts.current ?? -1 },
        ...former.map((g, i) => ({
          value: g,
          label: STATUS_LABELS[g],
          count: statusCounts[g] ?? -1,
          // "Include them" adds the former affiliated and emeritus faculty here.
          note:
            g === "faculty" && sel.types.includes(ANY)
              ? "Full-time, part-time, affiliated and emeritus"
              : STATUS_NOTES[g],
          ...(i === 0
            ? {
                heading: `No longer here${sel.campus === "all" ? " (Weill Cornell Medicine only)" : ""}`,
              }
            : {}),
        })),
      ],
      summary: statusSummary(view.status, since),
      extra:
        view.noRecord === null ? (
          <label className="border-apollo-border flex items-center justify-between gap-2 border-t px-3 py-2 text-[13.5px]">
            Left or graduated since
            <select
              value={since}
              onChange={(e) => apply({ ...sel, since: Number(e.target.value) })}
              className="border-apollo-border-strong bg-apollo-surface rounded-md border px-2 py-1"
              data-testid="orcid-coverage-since"
            >
              {years.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
              <option value={ANY_YEAR}>Any year</option>
            </select>
          </label>
        ) : null,
      scope:
        view.noRecord ??
        `The figures at the top count current people only.${view.alumni ? "" : ` ${NO_ALUMNI_HERE}`}`,
    },
    {
      key: "dept",
      label: "Department",
      options: deptOptions,
      search: `Search ${deptOptions.length} departments and divisions`,
      scope: BOTH,
    },
    {
      key: "center",
      label: "Center",
      // A memberless center can only return zero — hidden unless already selected.
      options: facets.centers.filter((c) => c.count > 0 || units.has(c.value)),
      search: `Search ${facets.centers.length} centers`,
      scope: BOTH,
    },
    {
      key: "inst",
      label: "Institution",
      options: facets.institutions,
      search: `Search ${facets.institutions.length} institutions`,
      scope: BOTH,
    },
    {
      key: "college",
      label: "College",
      options: facets.colleges ?? [],
      scope: "Cornell Ithaca people by college. SC Johnson includes Dyson and the Hotel School.",
      wide: true,
    },
  ];
  // NIH awards and WCM org units do not exist for Cornell Ithaca people.
  const defs = allDefs.filter(
    (d) =>
      !(scoped && d.key === "campus") &&
      !(ithaca && !["campus", "type", "status", "college"].includes(d.key)) &&
      !(d.key === "college" && d.options.length === 0) &&
      !(hideType && d.key === "type" && sel.types.length === 0) &&
      !(hideNih && d.key === "nih" && sel.nih === "all"),
  );

  // Nothing picked: the viewer's own units are what the page counts.
  const shownUnits = sel.units.length > 0 ? sel.units : ownUnits;
  const selected = (d: FacetDef): string[] =>
    d.key === "campus"
      ? sel.campus === "ithaca" || colleges
        ? ["ithaca"]
        : sel.campus === "all"
          ? ["both"]
          : ["wcm"] // The default, shown as chosen (Paul, 12-18).
      : d.key === "nih"
        ? sel.nih === "all"
          ? []
          : [sel.nih]
        : d.key === "status"
          ? view.status
          : d.key === "type"
            ? sel.types
            : shownUnits.filter((u) => d.options.some((o) => o.value === u));
  const toCampus = (campus: CampusView): Sel => campusSwitch(sel, campus);
  // Without its last college, the page goes back to the Cornell Ithaca view.
  const withUnits = (next: string[]): Sel =>
    !scoped && colleges && next.length === 0 ? toCampus("ithaca") : pickUnits(sel, next);
  const toggle = (d: FacetDef, value: string) => {
    if (d.key === "campus")
      return apply(toCampus(value === "ithaca" ? "ithaca" : value === "both" ? "all" : "wcm"));
    if (d.key === "nih") return apply({ ...sel, nih: value as FundingFilter });
    if (d.key === "status") {
      if (view.noRecord !== null) return; // Current is the only choice.
      const s = value as Status;
      // A pick this view cannot count (alumni, for a unit) is kept for when it can.
      const hidden = (sel.status ?? []).filter(
        (v) => v !== "current" && !former.some((g) => g === v),
      );
      const next = view.status.includes(s)
        ? view.status.filter((v) => v !== s)
        : [...view.status, s];
      // Nothing left ticked falls back to Current.
      return apply({ ...sel, status: normalStatus([...next, ...hidden]) });
    }
    // Unticking one of the viewer's own units keeps the rest.
    const list =
      d.key === "type"
        ? sel.types
        : sel.units.length === 0 && ownUnits.includes(value)
          ? ownUnits
          : sel.units;
    const next = list.includes(value)
      ? list.filter((v) => v !== value)
      : [...list.filter((v) => v !== ANY), value];
    apply(d.key === "type" ? { ...sel, types: next } : withUnits(next));
  };
  const clear = (d: FacetDef) => {
    if (d.key === "campus") return apply(toCampus("wcm"));
    if (d.key === "nih") return apply({ ...sel, nih: "all" });
    if (d.key === "type") return apply({ ...sel, types: [] });
    if (d.key === "status") return apply({ ...sel, status: undefined, since: undefined });
    const mine = new Set(d.options.map((o) => o.value));
    apply(withUnits(sel.units.filter((u) => !mine.has(u))));
  };

  const labelOf = (d: FacetDef, v: string) =>
    d.key === "type" && v === ANY ? "Everyone" : d.options.find((o) => o.value === v)?.label ?? v;
  // The default campus is shown on its button, not as a removable chip.
  const chips = defs.flatMap((d) =>
    selected(d)
      .filter(
        (v) =>
          !(d.key === "campus" && v === "wcm") &&
          !(d.key === "status" && v === "current") &&
          !(sel.units.length === 0 && ownUnits.includes(v)),
      )
      .map((v) => ({ d, v, label: labelOf(d, v) })),
  );

  return (
    <div
      className="bg-apollo-page border-apollo-border sticky top-14 z-20 -mx-6 flex flex-col gap-2.5 border-y px-6 py-3"
      data-testid="orcid-coverage-filters"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-muted-foreground mr-0.5 text-[13px]">Filter</span>
        {defs.map((d) => (
          <FacetPopover
            key={d.key}
            def={d}
            selected={selected(d)}
            onToggle={(v) => toggle(d, v)}
            onClear={() => clear(d)}
            valueLabel={(v) => labelOf(d, v)}
          />
        ))}
        {chips.length > 0 ? (
          <button
            type="button"
            onClick={() => apply({ nih: "all", types: [], units: [] })}
            className="text-apollo-slate h-[34px] px-1.5 text-[13px]"
            data-testid="orcid-coverage-clear-all"
          >
            Clear all
          </button>
        ) : null}
      </div>
      {chips.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5" data-testid="orcid-coverage-chips">
          {chips.map(({ d, v, label }) => (
            <span
              key={`${d.key}:${v}`}
              className="border-apollo-border-strong bg-apollo-surface inline-flex h-[26px] items-center gap-1 rounded-full border pr-1 pl-2.5 text-[12.5px] whitespace-nowrap"
            >
              <span className="text-muted-foreground">{d.label}</span> {label}
              <button
                type="button"
                onClick={() => (d.single ? clear(d) : toggle(d, v))}
                aria-label={`Remove ${d.label}: ${label}`}
                className="text-muted-foreground hover:bg-apollo-surface-2 hover:text-foreground flex size-5 items-center justify-center rounded-full"
              >
                <X className="size-[11px]" strokeWidth={2.6} aria-hidden />
              </button>
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}
