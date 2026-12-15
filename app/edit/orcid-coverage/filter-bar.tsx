/**
 * The ORCID coverage filter bar: one sticky row of dropdown filters (NIH
 * funding, person type, department, center, institution), the active
 * selections as removable chips beneath it, and "Clear all".
 *
 * A client island for the popovers only. Every change navigates to the new
 * `?type=…&unit=…&nih=…` and the server recomputes; `nih` is always sent, so
 * an empty type selection means "every type", not the bare-visit default
 * (`orcidCoverageQuery` in lib/edit/orcid-coverage — mirrored here because
 * that module pulls Prisma into the client bundle).
 *
 * Campus is a three-way choice: Weill Cornell Medicine (the default, no
 * `campus` param), Cornell Ithaca, or Both (`campus=all`; the option's own value
 * is "both" because `FacetPopover` reads a single-select "all" as "nothing
 * selected"). NIH funding and the unit facets are WCM concepts: hidden on
 * Cornell Ithaca. On Both, NIH funding narrows the WCM half only, and picking a
 * unit leaves Both: a unit names its own people (`pickUnits`). Person type offers
 * the six Cornell Ithaca roles whenever Ithaca people are in view. A person-type
 * selection belongs to the campus it was made on, so a switch to Both starts
 * with none (`campusSwitch`): the department table then lists both campuses.
 */
"use client";

import { X } from "lucide-react";
import { useRouter } from "next/navigation";
import * as React from "react";

import { FacetPopover, type FacetDef } from "@/components/edit/facet-popover";
import type { DataQualityFacets } from "@/lib/api/data-quality";
import type { CampusView, NihFilter } from "@/lib/edit/orcid-coverage";
import { ITHACA_ROLES } from "@/lib/eligibility";
import { formatRoleCategory } from "@/lib/role-display";

type Sel = { nih: NihFilter; types: string[]; units: string[]; campus?: CampusView };

const BOTH = "Narrows every number on the page.";
const WCM_HALF = "Narrows Weill Cornell Medicine only.";

const isIthacaRole = (t: string) => (ITHACA_ROLES as readonly string[]).includes(t);
/** The Cornell Ithaca person types, in roster order. No counts: the facet load is WCM's. */
const ITHACA_TYPE_OPTIONS = ITHACA_ROLES.map((value) => ({
  value,
  label: formatRoleCategory(value) ?? value,
  count: -1,
}));

/** A campus switch keeps only the selections that still mean something there.
 *  To Both from one campus, the person types are dropped: they are that campus's
 *  roles (the bare visit's full-time faculty among them) and would leave the
 *  other campus with no department at all. The units go too: they name their own
 *  people. Same as opening `?campus=all`. Pure. */
export function campusSwitch(sel: Sel, campus: CampusView): Sel {
  if (campus === "ithaca")
    return { nih: "all", units: [], types: sel.types.filter(isIthacaRole), campus };
  if (campus === "wcm") return { ...sel, types: sel.types.filter((t) => !isIthacaRole(t)), campus };
  return sel.campus === "all" ? sel : { ...sel, types: [], units: [], campus };
}

/** `DEFAULT_ROLE` in lib/edit/orcid-coverage: a bare visit's only person type. */
const BARE_VISIT_TYPE = "full_time_faculty";

/** The selection with `units`. The first unit leaves the two-campus view, and drops
 *  the bare visit's person type: it stands for "nobody chose", and would empty a
 *  program of students. Pure. */
export function pickUnits(sel: Sel, units: string[]): Sel {
  if (units.length === 0 || sel.units.length > 0) return { ...sel, units };
  const wcm = campusSwitch(sel, "wcm");
  const bare = wcm.types.length === 1 && wcm.types[0] === BARE_VISIT_TYPE;
  return { ...wcm, units, types: bare ? [] : wcm.types };
}

function query(s: Sel) {
  const q = new URLSearchParams();
  for (const t of s.types) q.append("type", t);
  for (const u of s.units) q.append("unit", u);
  q.set("nih", s.nih);
  if (s.campus === "ithaca" || s.campus === "all") q.set("campus", s.campus);
  return `?${q.toString()}`;
}

export function CoverageFilterBar({
  facets,
  initial,
  nihOptions,
  scoped = false,
  hideType = false,
  hideNih = false,
}: {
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
  /** NIH filter values and labels, "all" first. */
  nihOptions: Array<{ value: NihFilter; label: string }>;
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
      label: "NIH funding",
      single: true,
      options: nihOptions.map(({ value, label }) => ({ value, label, count: -1 })),
      scope: sel.campus === "all" ? WCM_HALF : BOTH,
    },
    {
      key: "type",
      label: "Person type",
      options: ithaca
        ? ITHACA_TYPE_OPTIONS
        : sel.campus === "all"
          ? [...facets.roleCategories, ...ITHACA_TYPE_OPTIONS]
          : facets.roleCategories,
      scope: "Narrows every number except the person-type table, which lists every type.",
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
  ];
  // NIH awards and WCM org units do not exist for Cornell Ithaca people.
  const defs = allDefs.filter(
    (d) =>
      !(scoped && d.key === "campus") &&
      !(ithaca && d.key !== "campus" && d.key !== "type") &&
      !(hideType && d.key === "type" && sel.types.length === 0) &&
      !(hideNih && d.key === "nih" && sel.nih === "all"),
  );

  const selected = (d: FacetDef): string[] =>
    d.key === "campus"
      ? sel.campus === "ithaca"
        ? ["ithaca"]
        : sel.campus === "all"
          ? ["both"]
          : []
      : d.key === "nih"
        ? sel.nih === "all"
          ? []
          : [sel.nih]
        : d.key === "type"
          ? sel.types
          : sel.units.filter((u) => d.options.some((o) => o.value === u));
  const toCampus = (campus: CampusView): Sel => campusSwitch(sel, campus);
  const toggle = (d: FacetDef, value: string) => {
    if (d.key === "campus")
      return apply(toCampus(value === "ithaca" ? "ithaca" : value === "both" ? "all" : "wcm"));
    if (d.key === "nih") return apply({ ...sel, nih: value as NihFilter });
    const list = d.key === "type" ? sel.types : sel.units;
    const next = list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
    apply(d.key === "type" ? { ...sel, types: next } : pickUnits(sel, next));
  };
  const clear = (d: FacetDef) => {
    if (d.key === "campus") return apply(toCampus("wcm"));
    if (d.key === "nih") return apply({ ...sel, nih: "all" });
    if (d.key === "type") return apply({ ...sel, types: [] });
    const mine = new Set(d.options.map((o) => o.value));
    apply({ ...sel, units: sel.units.filter((u) => !mine.has(u)) });
  };

  const labelOf = (d: FacetDef, v: string) => d.options.find((o) => o.value === v)?.label ?? v;
  const chips = defs.flatMap((d) => selected(d).map((v) => ({ d, v, label: labelOf(d, v) })));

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
          <span className="text-muted-foreground ml-1.5 min-w-0 flex-[1_1_260px] text-[12.5px]">
            The person-type table always lists every type.
          </span>
        </div>
      ) : null}
    </div>
  );
}
