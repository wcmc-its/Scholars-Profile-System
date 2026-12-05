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

import { FacetGroup, ResearchFacetGroup } from "@/components/edit/matcha-panel";
import { WeakMatchMark } from "@/components/edit/matcha/results-list";
import { ClickTip, TIP_DOT } from "@/components/ui/click-tip";
import type {
  CulledConcept,
  MatchaConcept,
  MatchaPreference,
  RecencyMode,
} from "@/lib/api/matcha-contract";
import type { PasteSegment } from "@/lib/matcha-paste-highlight";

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

/** Context kept either side of a concept's words in the request, at most. */
const SPAN_CONTEXT = 90;

/**
 * The request's own words around the first place `term` was marked: the sentence (or line) it
 * sits in, cut to `SPAN_CONTEXT` characters either side. Null when the request never names it.
 */
export function requestSpan(
  segments: readonly PasteSegment[],
  term: string,
): { before: string; words: string; after: string } | null {
  let at = -1;
  let offset = 0;
  for (const s of segments) {
    if (s.term === term) {
      at = offset;
      break;
    }
    offset += s.text.length;
  }
  if (at < 0) return null;
  const text = segments.map((s) => s.text).join("");
  const words = segments.find((s) => s.term === term)!.text;
  const end = at + words.length;
  // Back to the previous sentence end or line break; forward to the next, keeping its stop.
  let start = Math.max(
    text.lastIndexOf("\n", at - 1),
    ...[". ", "! ", "? "].map((p) => {
      const i = text.lastIndexOf(p, at - 1);
      return i < 0 ? -1 : i + 1;
    }),
  ) + 1;
  const stops = ["\n", ". ", "! ", "? "]
    .map((p) => text.indexOf(p, end))
    .filter((i) => i >= 0)
    .map((i) => (text[i] === "\n" ? i : i + 1));
  let stop = stops.length > 0 ? Math.min(...stops) : text.length;
  let lead = "";
  let tail = "";
  if (at - start > SPAN_CONTEXT) {
    start = text.indexOf(" ", at - SPAN_CONTEXT) + 1;
    lead = "…";
  }
  if (stop - end > SPAN_CONTEXT) {
    stop = text.lastIndexOf(" ", end + SPAN_CONTEXT);
    tail = "…";
  }
  return {
    before: lead + text.slice(start, at).trimStart(),
    words,
    after: text.slice(end, stop).trimEnd() + tail,
  };
}

const SPAN_MARK = {
  concept: "bg-[var(--color-facet-topic-fill)] text-[var(--color-facet-topic-text)]",
  method: "bg-[var(--color-facet-method-fill)] text-[var(--color-facet-method-text)]",
} as const;

/**
 * The (i) beside a concept: the request's words it came from, then the extractor's reading of
 * it. Opens on hover, focus and tap, beside the rail, so it never covers the other sliders.
 *
 * The extractor returns one string per concept (`gloss`, its own words for what the request
 * means by it), so that string is the "Why"; the "From the request" span is cut from the
 * request itself, never from the extractor.
 */
function ConceptSource({ c, segments }: { c: MatchaConcept; segments: readonly PasteSegment[] }) {
  // Clear the rail: open past its right edge on a wide screen, below the (i) on a narrow one.
  const [place, setPlace] = useState<{ side: "right" | "bottom"; offset: number }>({
    side: "right",
    offset: 10,
  });
  const measure = (el: HTMLElement) => {
    const rail = el.closest<HTMLElement>("[data-slot=matcha-rail]");
    if (!rail || window.innerWidth < 1024) {
      setPlace({ side: "bottom", offset: 6 });
      return;
    }
    const gap = rail.getBoundingClientRect().right - el.getBoundingClientRect().right;
    setPlace({ side: "right", offset: Math.max(10, Math.round(gap + 12)) });
  };
  const span = requestSpan(segments, c.term);
  const text = [
    span ? `From the request: ${span.before}${span.words}${span.after}` : null,
    c.gloss ? `Why this concept: ${c.gloss}` : null,
  ]
    .filter(Boolean)
    .join(" ") || "Detected in the request.";
  const CAP_TIP = "text-muted-foreground block text-[11px] font-semibold tracking-[0.06em] uppercase";
  return (
    <span
      className="ml-1.5 inline-flex align-middle"
      onPointerEnter={(e) => measure(e.currentTarget)}
      onFocusCapture={(e) => measure(e.currentTarget)}
    >
      <ClickTip
        card
        side={place.side}
        sideOffset={place.offset}
        label={`Where ${c.term} came from`}
        className={TIP_DOT}
        text={text}
        body={
          <span data-slot="matcha-concept-source" className="flex flex-col gap-2.5">
            {span ? (
              <span className="flex flex-col gap-0.5">
                <span className={CAP_TIP}>From the request</span>
                <span className="block">
                  {span.before}
                  <mark
                    className={`rounded-[3px] px-[3px] ${SPAN_MARK[c.kind === "method" ? "method" : "concept"]}`}
                  >
                    {span.words}
                  </mark>
                  {span.after}
                </span>
              </span>
            ) : null}
            {c.gloss ? (
              <span className="flex flex-col gap-0.5">
                <span className={CAP_TIP}>Why this concept</span>
                <span className="text-muted-foreground block">{c.gloss}</span>
              </span>
            ) : null}
            {!span && !c.gloss ? (
              <span className="text-muted-foreground block">Detected in the request.</span>
            ) : null}
            {c.members.length > 1 ? (
              <span className="flex flex-col gap-1">
                <span className={CAP_TIP}>One slider, merged forms</span>
                <span className="flex flex-wrap gap-1">
                  {c.members.map((m) => (
                    <span
                      key={m}
                      className={`rounded-full px-1.5 py-0.5 text-[11px] ${SPAN_MARK[c.kind === "method" ? "method" : "concept"]}`}
                    >
                      {m}
                    </span>
                  ))}
                </span>
              </span>
            ) : null}
          </span>
        }
      >
        i
      </ClickTip>
    </span>
  );
}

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
  factFacet = [],
  factSel = new Set(),
  onToggleFact = () => {},
  askSegments,
}: {
  /** Every searched concept, in the server's order (most central first). */
  concepts: readonly MatchaConcept[];
  /** The request with the searched concepts marked, for each concept's (i). */
  askSegments: readonly PasteSegment[];
  allSliders: boolean;
  onToggleAllSliders: () => void;
  onCentralityChange: (term: string, centrality: number) => void;
  /** The recency state, or null when the results carry no years (no control then). */
  recency: RecencyMode | null;
  /** A year hides people with nothing published since; null returns to the default ranking. */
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
  /** "For this purpose": the purpose's facts filters by label, with counts. Empty: no group. */
  factFacet?: FacetOptions;
  factSel?: ReadonlySet<string>;
  onToggleFact?: (label: string) => void;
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
                  {/* A concept with no subject heading carries no label here: the dashed ring in
                      its column and the legend say it. */}
                  {c.meshConfidence === "partial" ? (
                    <>
                      {" "}
                      <WeakMatchMark />
                    </>
                  ) : null}
                  <ConceptSource c={c} segments={askSegments} />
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
        {factFacet.length > 0 ? (
          <div data-slot="matcha-purpose-filters" className="-mt-1">
            <FacetGroup
              label="For this purpose"
              options={factFacet}
              selected={factSel}
              onToggle={onToggleFact}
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
