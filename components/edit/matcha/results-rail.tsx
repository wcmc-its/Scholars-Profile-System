"use client";

/**
 * The left rail of the revised Matcha results: Rank by, Add a concept, Filter.
 *
 * Nothing here talks to the server except adding a concept, which searches again. A slider
 * writes its value straight through `onCentralityChange` with the range and step it always had;
 * the ranking is recomputed by the panel from data already in the browser.
 */
import { useState } from "react";
import { ChevronRight } from "lucide-react";

import {
  ConceptInfo,
  ConceptMarkGlyph,
  FacetGroup,
  ResearchFacetGroup,
} from "@/components/edit/matcha-panel";
import { ClickTip } from "@/components/ui/click-tip";
import type {
  CulledConcept,
  MatchaConcept,
  MatchaPreference,
  RecencyMode,
} from "@/lib/api/matcha-contract";

/** Sliders shown before "N more concepts, weighted lower". */
const RAIL_SLIDERS = 4;
/** Person types shown before "Other (N types)". */
const PERSON_TYPES_SHOWN = 4;

const SECTION = "border-apollo-border-strong border-t pt-3.5";
const HEADING = "text-[15px] font-semibold";
const CAP = "text-muted-foreground text-[11px] font-semibold tracking-[0.08em] uppercase";
const LINK =
  "text-xs font-medium text-[var(--color-accent-slate)] underline-offset-4 hover:underline";

/** A native range input drawn with a thin track. The control itself is unchanged. */
const THIN_RANGE =
  "h-4 w-full cursor-pointer appearance-none bg-transparent " +
  "[&::-webkit-slider-runnable-track]:h-[3px] [&::-webkit-slider-runnable-track]:rounded-full [&::-webkit-slider-runnable-track]:bg-[var(--apollo-border-strong)] " +
  "[&::-webkit-slider-thumb]:mt-[-5px] [&::-webkit-slider-thumb]:size-[13px] [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-[var(--range-thumb)] " +
  "[&::-moz-range-track]:h-[3px] [&::-moz-range-track]:rounded-full [&::-moz-range-track]:bg-[var(--apollo-border-strong)] " +
  "[&::-moz-range-thumb]:size-[13px] [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-[var(--range-thumb)]";

type FacetOptions = readonly (readonly [string, number])[];

/** A filter group that stays closed until asked for, its row showing what is ticked. */
function FacetDisclosure({
  label,
  title,
  options,
  selected,
  onToggle,
}: {
  label: string;
  /** What the group measures. */
  title?: string;
  options: FacetOptions;
  selected: ReadonlySet<string>;
  onToggle: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="border-apollo-border-strong border-t pt-2.5">
      <button
        type="button"
        aria-expanded={open}
        title={title}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-2 text-left"
      >
        <span className={CAP}>{label}</span>
        <span className="text-muted-foreground flex min-w-0 items-center gap-1 text-xs">
          <span className="truncate">{selected.size > 0 ? [...selected].join(", ") : "Any"}</span>
          <ChevronRight
            aria-hidden
            className={`size-3.5 shrink-0 transition-transform ${open ? "rotate-90" : ""}`}
          />
        </span>
      </button>
      {open ? (
        <div className="-mt-1.5">
          <FacetGroup options={options} selected={selected} onToggle={onToggle} />
        </div>
      ) : null}
    </div>
  );
}

export function ResultsRail({
  concepts,
  allSliders,
  onToggleAllSliders,
  onCentralityChange,
  recency,
  onRecency,
  onPublishedSince,
  recencyYears,
  culled,
  pending,
  atCap,
  onAddCulled,
  preferences,
  activePrefs,
  onTogglePref,
  hasFilters,
  onClearFilters,
  roleFacet,
  roleSel,
  onToggleRole,
  researchCounts,
  researchSel,
  onToggleResearch,
  stageFacet,
  stageSel,
  onToggleStage,
  deptFacet,
  deptSel,
  onToggleDept,
  ctlHolderCount,
  ctlOnly,
  onToggleCtl,
}: {
  /** Every searched concept, in the server's order (most central first). */
  concepts: readonly MatchaConcept[];
  allSliders: boolean;
  onToggleAllSliders: () => void;
  onCentralityChange: (term: string, centrality: number) => void;
  /** The recency state, or null when the results carry no years (no control then). */
  recency: RecencyMode | null;
  /** The Any / Prefer recent pair. */
  onRecency: (next: "any" | "recent") => void;
  /** A year hides people with nothing published since; null returns to the pair's value. */
  onPublishedSince: (year: number | null) => void;
  /** The years "Published since" offers, newest first. */
  recencyYears: readonly number[];
  /** Detected in the request but not searched. */
  culled: readonly CulledConcept[];
  pending: boolean;
  /** The search already holds as many terms as it may. */
  atCap: boolean;
  onAddCulled: (term: string) => void;
  /** What the request asks for beyond a topic; each nudges the order and can be switched off. */
  preferences: readonly MatchaPreference[];
  activePrefs: ReadonlySet<string>;
  onTogglePref: (label: string) => void;
  hasFilters: boolean;
  onClearFilters: () => void;
  roleFacet: FacetOptions;
  roleSel: ReadonlySet<string>;
  onToggleRole: (value: string) => void;
  /** Null when the run carries no researcher types. */
  researchCounts: ReadonlyMap<string, number> | null;
  researchSel: ReadonlySet<string>;
  onToggleResearch: (key: string) => void;
  stageFacet: FacetOptions;
  stageSel: ReadonlySet<string>;
  onToggleStage: (value: string) => void;
  deptFacet: FacetOptions;
  deptSel: ReadonlySet<string>;
  onToggleDept: (value: string) => void;
  ctlHolderCount: number;
  ctlOnly: boolean;
  onToggleCtl: () => void;
}) {
  const [otherTypes, setOtherTypes] = useState(false);
  // Server order, never re-sorted on drag, so a slider cannot move while it is being dragged.
  const shown = allSliders ? concepts : concepts.slice(0, RAIL_SLIDERS);
  const hidden = Math.max(0, concepts.length - RAIL_SLIDERS);
  const since = recency != null && typeof recency === "object" ? recency.since : null;
  const moreTypes = roleFacet.slice(PERSON_TYPES_SHOWN);

  return (
    <aside
      aria-label="Ranking and filters"
      data-slot="matcha-rail"
      className="border-apollo-rail-border bg-apollo-rail flex w-full shrink-0 flex-col gap-4 rounded-xl border p-4 lg:sticky lg:top-[4.5rem] lg:max-h-[calc(100vh-5.5rem)] lg:w-64 lg:self-start lg:overflow-y-auto"
    >
      <div data-slot="matcha-concepts" className="flex flex-col gap-3">
        <h2 className={HEADING}>Rank by</h2>
        <ul className="flex flex-col gap-3">
          {shown.map((c) => (
            <li key={c.term} className="flex flex-col gap-1">
              <div className="flex items-baseline justify-between gap-2">
                <span className={`min-w-0 ${c.centrality === 0 ? "opacity-50" : ""}`}>
                  <span className="text-[13px] font-medium">{c.term}</span>
                  <ConceptInfo c={c} />
                  <span className="mt-1 flex flex-wrap gap-1.5 empty:hidden">
                    {c.meshConfidence === "partial" ? (
                      <ClickTip
                        className="border-apollo-amber-tint-border bg-apollo-amber-tint text-apollo-amber rounded-full border px-1.5 py-0.5 text-xs whitespace-nowrap"
                        text="Only part of this wording matched a subject heading, so its matches are less certain."
                      >
                        weak match
                      </ClickTip>
                    ) : null}
                    {c.meshConfidence == null ? (
                      <ClickTip
                        className="text-muted-foreground flex items-center gap-1 text-[11px] whitespace-nowrap"
                        text="No subject heading matches this concept, so it can only match on keyword mentions. Its column shows a dashed ring for almost everyone; lower its weight if that does not help."
                      >
                        <ConceptMarkGlyph mark="keyword" />
                        keyword only
                      </ClickTip>
                    ) : null}
                  </span>
                </span>
                {c.centrality === 0 ? (
                  <span className="text-muted-foreground shrink-0 text-xs">not used</span>
                ) : null}
              </div>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={c.centrality}
                onChange={(e) => onCentralityChange(c.term, Number(e.target.value))}
                aria-label={`${c.term} centrality`}
                style={
                  {
                    "--range-thumb":
                      c.kind === "method"
                        ? "var(--color-facet-method-count)"
                        : "var(--color-accent-slate)",
                  } as React.CSSProperties
                }
                className={THIN_RANGE}
              />
            </li>
          ))}
        </ul>
        {hidden > 0 ? (
          <button
            type="button"
            aria-expanded={allSliders}
            onClick={onToggleAllSliders}
            className={`${LINK} self-start text-left`}
          >
            {allSliders
              ? "Show fewer"
              : `${hidden} more concept${hidden === 1 ? "" : "s"}, weighted lower`}
          </button>
        ) : null}
        {recency != null ? (
          <div className="flex flex-col gap-1.5">
            <span className="text-[13px] font-medium">Recent work</span>
            <div
              role="group"
              aria-label="Recent work"
              className="border-border bg-apollo-surface inline-flex self-start rounded-md border p-0.5 text-xs"
            >
              {(
                [
                  ["any", "Any"],
                  ["recent", "Prefer recent"],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={recency === key}
                  onClick={() => onRecency(key)}
                  className={`rounded px-2.5 py-1 transition-colors ${
                    recency === key
                      ? "bg-[var(--color-accent-slate)] font-medium text-white"
                      : "text-foreground/80 hover:text-foreground"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            {since != null ? (
              <span className="text-muted-foreground text-xs">
                Set by Published since {since}, under Filter.
              </span>
            ) : null}
          </div>
        ) : null}
        {preferences.length > 0 ? (
          <div data-slot="matcha-preferences" className="flex flex-col gap-1.5">
            <span className="text-[13px] font-medium">
              <ClickTip
                className="decoration-muted-foreground/40 underline decoration-dotted underline-offset-4"
                text="Requirements detected in the request. These nudge the ranking and do not hide anyone."
              >
                Eligibility
              </ClickTip>
            </span>
            <ul className="flex flex-col gap-2">
              {preferences.map((p) => (
                <li key={p.label}>
                  <label className="flex cursor-pointer items-start gap-2 text-[13px]">
                    <input
                      type="checkbox"
                      className="accent-elig-border mt-[3px] size-3.5 shrink-0"
                      checked={activePrefs.has(p.label)}
                      onChange={() => onTogglePref(p.label)}
                    />
                    <span className="min-w-0">
                      <span className="font-medium">{p.label}</span>
                      <span className="text-muted-foreground block text-xs leading-snug italic">
                        from the request: &ldquo;{p.evidence}&rdquo;
                      </span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>

      {culled.length > 0 ? (
        <div data-slot="matcha-culled" className={`${SECTION} flex flex-col gap-2`}>
          <div>
            <h2 className={HEADING}>Add a concept</h2>
            <p className="text-muted-foreground mt-0.5 text-xs leading-relaxed">
              Detected in the request, not searched yet. Adding one searches again and takes about
              15 seconds.
            </p>
          </div>
          <ul className="flex flex-wrap gap-1.5">
            {culled.map((c) => (
              <li key={c.term}>
                <button
                  type="button"
                  disabled={pending || atCap}
                  onClick={() => onAddCulled(c.term)}
                  aria-label={`Add ${c.term} to the search`}
                  className={`rounded-full border px-2 py-0.5 text-xs font-medium transition hover:brightness-95 disabled:cursor-not-allowed disabled:opacity-50 ${
                    c.kind === "method"
                      ? "border-[var(--color-facet-method-border)] bg-[var(--color-facet-method-fill)] text-[var(--color-facet-method-text)]"
                      : "border-[var(--color-facet-topic-border)] bg-[var(--color-facet-topic-fill)] text-[var(--color-facet-topic-text)]"
                  }`}
                >
                  <span aria-hidden="true">+ </span>
                  {c.term}
                </button>
              </li>
            ))}
          </ul>
          {atCap ? (
            <p className="text-muted-foreground text-xs italic">Maximum terms reached.</p>
          ) : null}
        </div>
      ) : null}

      <div data-slot="matcha-facets" className={`${SECTION} flex flex-col gap-2.5`}>
        <div className="flex items-baseline justify-between gap-2">
          <h2 className={HEADING}>Filter</h2>
          {hasFilters ? (
            <button type="button" aria-label="Clear filters" onClick={onClearFilters} className={LINK}>
              Clear
            </button>
          ) : null}
        </div>
        {roleFacet.length > 0 ? (
          <div className="-mt-3">
            <FacetGroup
              label="Person type"
              options={roleFacet.slice(0, PERSON_TYPES_SHOWN)}
              adds
              selected={roleSel}
              onToggle={onToggleRole}
              title="The Enterprise Directory's person type — faculty, postdoc, doctoral student, and so on."
            />
            {moreTypes.length > 0 ? (
              <>
                <button
                  type="button"
                  aria-expanded={otherTypes}
                  onClick={() => setOtherTypes((v) => !v)}
                  className={`${LINK} mt-1.5 flex items-center gap-1`}
                >
                  <ChevronRight
                    aria-hidden
                    className={`size-3.5 transition-transform ${otherTypes ? "rotate-90" : ""}`}
                  />
                  Other ({moreTypes.length} type{moreTypes.length === 1 ? "" : "s"})
                </button>
                {otherTypes ? (
                  <div className="-mt-1.5">
                    <FacetGroup
                      options={moreTypes}
                      adds
                      selected={roleSel}
                      onToggle={onToggleRole}
                    />
                  </div>
                ) : null}
              </>
            ) : null}
          </div>
        ) : null}
        {researchCounts ? (
          <div className="-mt-1">
            <ResearchFacetGroup
              counts={researchCounts}
              selected={researchSel}
              onToggle={onToggleResearch}
            />
          </div>
        ) : null}
        {stageFacet.length > 0 ? (
          <FacetDisclosure
            label="Career stage"
            title="Years since terminal degree, bucketed — the same derivation the funding matcher ranks on."
            options={stageFacet}
            selected={stageSel}
            onToggle={onToggleStage}
          />
        ) : null}
        {deptFacet.length > 0 ? (
          <FacetDisclosure
            label="Department"
            options={deptFacet}
            selected={deptSel}
            onToggle={onToggleDept}
          />
        ) : null}
        <div className="border-apollo-border-strong -mt-0.5 border-t">
          <FacetGroup
            options={[["Holds a licensed technology", ctlHolderCount]]}
            selected={ctlOnly ? new Set(["Holds a licensed technology"]) : new Set()}
            onToggle={onToggleCtl}
          />
        </div>
        {recency != null ? (
          <label className="border-apollo-border-strong flex items-center justify-between gap-2 border-t pt-2.5">
            <span className={CAP}>Published since</span>
            <select
              data-slot="matcha-published-since"
              value={since ?? ""}
              onChange={(e) =>
                onPublishedSince(e.target.value === "" ? null : Number(e.target.value))
              }
              className="border-apollo-border-strong bg-apollo-surface rounded-md border px-1.5 py-0.5 text-xs"
            >
              <option value="">Any year</option>
              {recencyYears.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </div>
    </aside>
  );
}
