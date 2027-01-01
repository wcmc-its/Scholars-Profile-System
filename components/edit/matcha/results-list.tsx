"use client";

/**
 * The ranked list on the revised Matcha results page: one compact row per person, every row the
 * same height, with a sticky header and the folds (weaker matches, emerging research, people
 * with no evidence) after the rows. A row opens the person in the detail panel; nothing expands
 * in place.
 *
 * The list is not wrapped in a horizontal scroll container, so it shows as many concept columns
 * as fit its width (fewer while the detail panel is open beside it) and none below `lg`. The
 * columns that do not fit are counted in the "+N more" column with the rest.
 */
import { Fragment, useContext, useEffect, useRef, useState } from "react";
import { ChevronRight, FileText, TriangleAlert } from "lucide-react";

import {
  CONCEPT_MARK_LABEL,
  CONCEPT_MARK_SHORT,
  ConceptMarkGlyph,
  PurposeContext,
  TIER_CLASS_REVISED,
  candidateTitleLine,
  conceptMarks,
  gridColumnCount,
  researcherTypeReason,
  showsResearcherType,
} from "@/components/edit/matcha/shared";
import { MARK_LABEL, MarkGlyph } from "@/components/edit/matcha/feedback";
import { HeadshotAvatar } from "@/components/scholar/headshot-avatar";
import { ClickTip, TIP_TEXT } from "@/components/ui/click-tip";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import {
  RESEARCHER_TYPE_LABEL,
  candidateFitTier,
  type MatchaCandidate,
  type MatchaConcept,
} from "@/lib/api/matcha-contract";
import type { FeedbackMarkVerdict } from "@/lib/edit/matcha-feedback";
import { personFlags, type MatchaPersonFacts } from "@/lib/edit/matcha-person-facts";

export const WEAK_MATCH_LABEL = "Weak concept match";
const WEAK_MATCH_TIP =
  "Only part of this wording matched a subject heading, so its matches are less certain.";

/** The small amber triangle after a concept whose wording only partly matched a subject heading.
 *  `tip` off inside a button (the column header), where the legend explains it instead. */
export function WeakMatchMark({ tip = true }: { tip?: boolean }) {
  const glyph = (
    <TriangleAlert
      role="img"
      aria-label={WEAK_MATCH_LABEL}
      data-slot="matcha-weak-match"
      className="text-apollo-amber inline-block size-3 align-[-1px]"
    />
  );
  return tip ? <ClickTip text={WEAK_MATCH_TIP}>{glyph}</ClickTip> : glyph;
}

/** A column header: the concept without any qualifier after a comma ("drug resistance, neoplasm"
 *  heads its column as "drug resistance"). The full term is the header's tooltip.
 *  ponytail: a display cut; a `shortLabel` from the request decomposition would replace it. */
export function columnLabel(term: string): string {
  return term.split(",")[0].trim() || term;
}

/** `rank` is the rank among everyone in scope; the list numbers its rows by position. */
export type ListRow = { c: MatchaCandidate; rank: number };

/** The concept columns show at `lg` and up; the count stands in below that. */
const WIDE = "hidden lg:flex";
const NARROW = "lg:hidden";

const COL_RANK = "w-6 shrink-0";
/** Method labels shown on a Technical row before "+N". */
const ROW_METHODS = 3;
/** The user's own feedback mark, beside the rank; only while feedback is on. */
const COL_MARK = "w-3.5 shrink-0";
const MARK_PX = 22;
const TOP_LINE_AFTER = 10;
const COL_AVATAR = "w-8 shrink-0";
const COL_FIT = "w-14 shrink-0";
const COL_CONCEPT = "w-[72px] shrink-0";
const COL_OTHERS = "w-11 shrink-0";
const COL_CHEVRON = "w-3.5 shrink-0";

/** What a row takes before any concept column, in px: its padding, the checkbox, rank, avatar,
 *  150 for the name, the chevron and the gaps between them. The fit pill adds its own. */
const ROW_BASE_PX = 298;
const FIT_PX = 64;
/** One concept column with its gap, and the "+N more" column with its gap. */
const CONCEPT_PX = 80;
const OTHERS_PX = 52;

/** How many of the `want` concept columns fit in a list `width` px wide. An unmeasured list
 *  (before the first layout) keeps them all. */
export function fittingColumns(
  want: number,
  total: number,
  width: number | null,
  showFit: boolean,
): number {
  if (!width) return want;
  const room = width - ROW_BASE_PX - (showFit ? FIT_PX : 0);
  let k = want;
  while (k > 0 && k * CONCEPT_PX + (total > k ? OTHERS_PX : 0) > room) k--;
  return k;
}

/** One disclosure style for every fold under the rows: chevron, label, count. */
function Fold({
  slot,
  label,
  count,
  open,
  onToggle,
  children,
}: {
  slot: string;
  label: string;
  count: number;
  open: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  return (
    <div data-slot={slot} className="border-apollo-border border-t">
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="hover:bg-apollo-surface-2 flex w-full items-center gap-2 px-3 py-2.5 text-left text-[13px] transition-colors"
      >
        <ChevronRight
          aria-hidden
          className={`text-muted-foreground size-3.5 shrink-0 transition-transform ${
            open ? "rotate-90" : ""
          }`}
        />
        <span>{label}</span>
        <span className="text-muted-foreground text-xs tabular-nums">{count}</span>
      </button>
      {open ? children : null}
    </div>
  );
}

function Row({
  row,
  position,
  concepts,
  topScore,
  showRank,
  maxCols,
  ticked,
  onTick,
  briefed,
  mark,
  facts,
  methods,
  open,
  panelOpen,
  onOpen,
}: {
  row: ListRow;
  /** Where the row sits among the rows shown, from 1. `row.rank` is the rank among everyone in
   *  scope, which the detail panel shows. */
  position: number;
  concepts: readonly MatchaConcept[];
  topScore: number;
  showRank: boolean;
  /** The concept columns the list has room for. */
  maxCols: number;
  ticked: boolean;
  onTick: () => void;
  briefed: boolean;
  /** Feedback on: the user's own answer on this person, null for none. Absent: no column. */
  mark?: FeedbackMarkVerdict | null;
  /** The purpose's per-person facts for this person, shown as flags; absent shows none. */
  facts?: MatchaPersonFacts;
  /** Technical, with a drafted brief: its methods for the request, in place of the type and
   *  title. Empty: none bears on it. Absent: no brief, or another purpose. */
  methods?: readonly string[];
  /** This person is the one in the detail panel. */
  open: boolean;
  /** The detail panel is open beside the list, so the row has no room for a title. */
  panelOpen: boolean;
  onOpen: () => void;
}) {
  const purposeCfg = useContext(PurposeContext);
  const { c } = row;
  const tier = candidateFitTier(c, topScore);
  const type = c.measures?.researcherType;
  const typeShown = Boolean(type && c.measures && showsResearcherType(purposeCfg, type));
  // Beside the open panel the subtitle is the researcher type alone; the title would truncate to
  // a few characters. A person with no type shown keeps the title.
  const titleLine = panelOpen && typeShown ? null : candidateTitleLine(c);
  const marks = conceptMarks(c, concepts);
  const cols = Math.min(maxCols, gridColumnCount(marks.length));
  const top = marks.slice(0, cols);
  const rest = marks.slice(cols);
  const restHit = rest.filter((r) => r.mark !== "none").length;
  const covered = marks.filter((m) => m.mark !== "none").length;
  // Facts, not a ranking, each cut to fit (`purposeCfg.rowFlags`).
  const flags = personFlags(purposeCfg.rowFlags, facts, c);
  return (
    <li
      data-slot="matcha-compact-row"
      data-selected={open ? "true" : undefined}
      className={`border-apollo-border flex items-center gap-2 border-b px-3 py-2 transition-colors ${
        open ? "bg-[var(--apollo-slate-tint)]" : "hover:bg-apollo-surface-2"
      }`}
    >
      {/* A sibling of the row button, never inside it. */}
      <input
        type="checkbox"
        checked={ticked}
        onChange={onTick}
        aria-label={`Select ${c.name}`}
        className="size-3.5 shrink-0 accent-[var(--color-accent-slate)]"
      />
      <button
        type="button"
        data-detail-row={c.cwid}
        // Named by its content, so the rank, brief, fit and concept marks are all read out.
        aria-current={open ? "true" : undefined}
        onClick={onOpen}
        className="flex min-w-0 flex-1 items-center gap-2 text-left"
      >
        <span className={`${COL_RANK} text-muted-foreground text-right text-xs tabular-nums`}>
          {showRank ? position : null}
        </span>
        {mark !== undefined ? (
          <span
            data-slot="matcha-row-mark"
            title={mark ? MARK_LABEL[mark] : undefined}
            className={`${COL_MARK} inline-flex`}
          >
            {mark ? <MarkGlyph verdict={mark} /> : null}
          </span>
        ) : null}
        <HeadshotAvatar
          size="roster"
          className="size-8"
          cwid={c.cwid}
          preferredName={c.name}
          identityImageEndpoint={c.identityImageEndpoint ?? ""}
        />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-1.5">
            <span title={c.name} className="truncate text-[13px] font-medium">
              <span className="sr-only">Open details for </span>
              {c.name}
            </span>
            {briefed ? (
              <FileText
                role="img"
                aria-label="Brief drafted"
                data-slot="matcha-row-brief"
                className="size-[13px] shrink-0 text-[var(--apollo-slate)]"
              />
            ) : null}
            {/* Instant tooltip, not `title`: the chips truncate beside the open panel, and the
                native tip waits about a second before showing the full text. */}
            <TooltipProvider delayDuration={0}>
              {flags.map((f) => (
                <Tooltip key={f}>
                  <TooltipTrigger asChild>
                    <span
                      data-slot="matcha-row-flag"
                      className="border-apollo-slate-tint-border bg-apollo-slate-tint text-apollo-slate max-w-[14rem] min-w-0 shrink truncate rounded-full border px-2 py-px text-[11px]"
                    >
                      {f}
                    </span>
                  </TooltipTrigger>
                  <TooltipContent>{f}</TooltipContent>
                </Tooltip>
              ))}
            </TooltipProvider>
          </span>
          {methods ? (
            // ponytail: labels straight from the brief, not resolved against the tools on file
            // as the panel does (those load for the open person only).
            <span
              data-slot="matcha-row-methods"
              title={methods.join(" · ") || undefined}
              className={`truncate text-xs ${methods.length === 0 ? "text-muted-foreground" : ""}`}
            >
              {methods.length === 0 ? (
                "No tools on file bear on this request"
              ) : (
                <>
                  {methods.slice(0, ROW_METHODS).join(" · ")}
                  {methods.length > ROW_METHODS ? (
                    <span className="text-muted-foreground"> +{methods.length - ROW_METHODS}</span>
                  ) : null}
                </>
              )}
            </span>
          ) : (
          <span className="flex min-w-0 items-center gap-1.5">
            {type && c.measures && showsResearcherType(purposeCfg, type) ? (
              <span
                title={researcherTypeReason(c.measures)}
                className="bg-apollo-surface-2 text-foreground/80 shrink-0 rounded-full px-2 py-0.5 text-[11px]"
              >
                {RESEARCHER_TYPE_LABEL[type]}
              </span>
            ) : null}
            {titleLine ? (
              <span title={titleLine} className="text-muted-foreground truncate text-xs">
                {titleLine}
              </span>
            ) : null}
          </span>
          )}
        </span>
        {purposeCfg.showFit ? (
          <span className={`${COL_FIT} flex justify-center`}>
            <span
              className={`rounded-full border px-2 py-0.5 text-[11px] font-medium capitalize ${TIER_CLASS_REVISED[tier]}`}
            >
              {tier}
            </span>
          </span>
        ) : null}
        {marks.length > 0 ? (
          <>
            {cols > 0 ? (
              <span
                data-slot="matcha-concept-grid"
                className={`${WIDE} shrink-0 items-center gap-2`}
              >
                {top.map(({ concept, mark }) => (
                  <span
                    key={concept.term}
                    data-term={concept.term}
                    data-mark={mark}
                    title={`${concept.term}: ${CONCEPT_MARK_LABEL[mark]}`}
                    className={`${COL_CONCEPT} flex items-center justify-center`}
                  >
                    <ConceptMarkGlyph mark={mark} />
                    <span className="sr-only">
                      {concept.term}: {CONCEPT_MARK_LABEL[mark]}
                    </span>
                  </span>
                ))}
                {rest.length > 0 ? (
                  <span
                    data-slot="matcha-concept-others"
                    title={rest
                      .map((r) => `${r.concept.term}: ${CONCEPT_MARK_LABEL[r.mark]}`)
                      .join("\n")}
                    className={`${COL_OTHERS} text-muted-foreground text-center text-xs tabular-nums`}
                  >
                    {restHit > 0 ? `${restHit}/${rest.length}` : "–"}
                  </span>
                ) : null}
              </span>
            ) : null}
            <span
              title={`Ranks under ${covered} of the ${marks.length} concepts in this request`}
              className={`${cols > 0 ? NARROW : ""} text-muted-foreground shrink-0 text-xs tabular-nums`}
            >
              {covered} of {marks.length}
            </span>
          </>
        ) : null}
        <ChevronRight aria-hidden className={`${COL_CHEVRON} text-muted-foreground h-3.5`} />
      </button>
    </li>
  );
}

export function ResultsList({
  rows,
  weakRows,
  concepts,
  gridConcepts,
  topScore,
  showRank,
  conceptSel,
  onToggleConcept,
  ticked,
  onTick,
  briefed,
  marks = null,
  topLine = false,
  facts = null,
  methods = null,
  detailCwid,
  onOpen,
  emerging,
  noEvidence,
  footNote,
}: {
  /** The rows above the fold, in display order. */
  rows: readonly ListRow[];
  /** Weak fits, folded under "Weaker matches". */
  weakRows: readonly ListRow[];
  /** Every searched concept (a row's marks are derived from them). */
  concepts: readonly MatchaConcept[];
  /** The concepts that carry weight, heaviest first: the column order. */
  gridConcepts: readonly MatchaConcept[];
  topScore: number;
  /** False when sorted by name: a rank beside an A to Z list would read as the order. */
  showRank: boolean;
  conceptSel: ReadonlySet<string>;
  onToggleConcept: (term: string) => void;
  ticked: ReadonlySet<string>;
  onTick: (cwid: string) => void;
  /** The people with a drafted brief; null when briefs are off. */
  briefed: ReadonlySet<string> | null;
  /** Feedback on: the user's own answers by CWID, shown in a column beside the rank. Null: no
   *  column. */
  marks?: ReadonlyMap<string, { verdict: FeedbackMarkVerdict }> | null;
  /** Draws "Top 10 above this line" under the tenth row. Only under Fit order. */
  topLine?: boolean;
  /** The purpose's per-person facts, shown as flags on each row; null shows none. */
  facts?: ReadonlyMap<string, MatchaPersonFacts> | null;
  /** Technical: each drafted person's methods for the request, shown on their row; null
   *  shows none. */
  methods?: ReadonlyMap<string, readonly string[]> | null;
  detailCwid: string | null;
  onOpen: (cwid: string) => void;
  emerging: { count: number; body: React.ReactNode } | null;
  noEvidence: { count: number; body: React.ReactNode } | null;
  /** The hidden-by-year note. */
  footNote: React.ReactNode;
}) {
  const purposeCfg = useContext(PurposeContext);
  const [showWeak, setShowWeak] = useState(false);
  const [showEmerging, setShowEmerging] = useState(false);
  const [showNoEvidence, setShowNoEvidence] = useState(false);
  // The list's own width: it narrows when the detail panel opens beside it.
  const listRef = useRef<HTMLElement>(null);
  const [width, setWidth] = useState<number | null>(null);
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const cols = fittingColumns(
    gridColumnCount(gridConcepts.length),
    gridConcepts.length,
    width && marks ? width - MARK_PX : width,
    purposeCfg.showFit,
  );
  const others = gridConcepts.length - cols;
  // Numbered by position among the rows shown, so the numbers never skip under a filter.
  // `head`: a row above the fold. The top-ten line is never drawn inside the fold.
  const row = (r: ListRow, position: number, head = true) => (
    <Fragment key={r.c.cwid}>
    <Row
      row={r}
      position={position}
      concepts={concepts}
      topScore={topScore}
      showRank={showRank}
      maxCols={cols}
      ticked={ticked.has(r.c.cwid)}
      onTick={() => onTick(r.c.cwid)}
      briefed={briefed?.has(r.c.cwid) ?? false}
      {...(marks ? { mark: marks.get(r.c.cwid)?.verdict ?? null } : {})}
      {...(facts?.has(r.c.cwid) ? { facts: facts.get(r.c.cwid) } : {})}
      {...(methods?.has(r.c.cwid) ? { methods: methods.get(r.c.cwid) } : {})}
      open={detailCwid === r.c.cwid}
      panelOpen={detailCwid != null}
      onOpen={() => onOpen(r.c.cwid)}
    />
    {topLine && head && position === TOP_LINE_AFTER ? (
      <li
        data-slot="matcha-top10-line"
        className="border-apollo-border border-t-apollo-border-strong bg-apollo-surface-2 text-muted-foreground border-t-2 border-b px-3 py-px text-[11px]"
      >
        Top 10 above this line
      </li>
    ) : null}
    </Fragment>
  );
  return (
    <section
      ref={listRef}
      aria-label="Ranked people"
      data-slot="matcha-list"
      className="border-apollo-border bg-apollo-surface min-w-0 flex-1 rounded-xl border"
    >
      {/* Sticks under the console bar while the list scrolls. */}
      <div
        data-slot="matcha-list-head"
        className="border-apollo-border-strong bg-apollo-surface-2 text-muted-foreground sticky top-14 z-10 flex items-end gap-2 rounded-t-xl border-b px-3 py-2 text-xs leading-tight"
      >
        <span className="w-3.5 shrink-0" aria-hidden="true" />
        <span className="flex min-w-0 flex-1 items-end gap-2">
          <span className={`${COL_RANK} text-right`}>{showRank ? "#" : null}</span>
          {marks ? <span className={COL_MARK} aria-hidden="true" /> : null}
          <span className={COL_AVATAR} aria-hidden="true" />
          <span className="min-w-0 flex-1">Person</span>
          {purposeCfg.showFit ? <span className={`${COL_FIT} text-center`}>Fit</span> : null}
          {gridConcepts.length > 0 && cols > 0 ? (
            <span className={`${WIDE} shrink-0 items-end gap-2`}>
              {gridConcepts.slice(0, cols).map((c) => (
                <button
                  key={c.term}
                  type="button"
                  aria-pressed={conceptSel.has(c.term)}
                  aria-label={`Show only people with evidence for ${c.term}`}
                  title={c.term}
                  onClick={() => onToggleConcept(c.term)}
                  className={`${COL_CONCEPT} text-center text-[11px] leading-tight break-words hyphens-none hover:text-[var(--color-accent-slate)] ${
                    conceptSel.has(c.term) ? "font-semibold text-[var(--color-accent-slate)]" : ""
                  }`}
                >
                  {/* Wraps to as many lines as it needs; never cut with an ellipsis. */}
                  {columnLabel(c.term)}
                  {c.meshConfidence === "partial" ? (
                    <>
                      {" "}
                      <WeakMatchMark tip={false} />
                    </>
                  ) : null}
                </button>
              ))}
              {others > 0 ? (
                <span className={`${COL_OTHERS} text-center text-[11px]`}>+{others} more</span>
              ) : null}
            </span>
          ) : null}
          <span className={COL_CHEVRON} aria-hidden="true" />
        </span>
      </div>

      {rows.length === 0 ? (
        <p className="text-muted-foreground px-3 py-4 text-sm">
          No researchers match the selected filters.
        </p>
      ) : (
        <ul>{rows.map((r, i) => row(r, i + 1))}</ul>
      )}

      <div
        data-slot="matcha-list-legend"
        className="text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2 text-xs"
      >
        {(["records", "keyword", "none"] as const).map((m) => (
          <span key={m} className="flex items-center gap-1.5">
            <ConceptMarkGlyph mark={m} />
            {m === "none" ? (
              CONCEPT_MARK_SHORT[m]
            ) : (
              <ClickTip className={TIP_TEXT} text={CONCEPT_MARK_LABEL[m]}>
                {CONCEPT_MARK_SHORT[m]}
              </ClickTip>
            )}
          </span>
        ))}
        {concepts.some((c) => c.meshConfidence === "partial") ? (
          <span className="flex items-center gap-1.5">
            <TriangleAlert aria-hidden className="text-apollo-amber size-3" />
            <ClickTip className={TIP_TEXT} text={WEAK_MATCH_TIP}>
              {WEAK_MATCH_LABEL}
            </ClickTip>
          </span>
        ) : null}
        {briefed ? (
          <span className="flex items-center gap-1.5">
            <FileText aria-hidden className="size-[13px] text-[var(--apollo-slate)]" />
            Brief drafted
          </span>
        ) : null}
        {showRank ? <span className="grow text-right"># is rank among people shown</span> : null}
      </div>

      {weakRows.length > 0 ? (
        <Fold
          slot="matcha-floor"
          label="Weaker matches"
          count={weakRows.length}
          open={showWeak}
          onToggle={() => setShowWeak((v) => !v)}
        >
          <ul className="border-apollo-border border-t">
            {/* The fold carries on from the last row above it. */}
            {weakRows.map((r, i) => row(r, rows.length + i + 1, false))}
          </ul>
        </Fold>
      ) : null}
      {emerging ? (
        <Fold
          slot="matcha-emerging-on-ask"
          label="Emerging research on this request"
          count={emerging.count}
          open={showEmerging}
          onToggle={() => setShowEmerging((v) => !v)}
        >
          <div className="px-3 pb-3">{emerging.body}</div>
        </Fold>
      ) : null}
      {noEvidence ? (
        <Fold
          slot="matcha-no-evidence"
          label="People with no evidence"
          count={noEvidence.count}
          open={showNoEvidence}
          onToggle={() => setShowNoEvidence((v) => !v)}
        >
          <div className="text-muted-foreground px-3 pb-3 text-[11px]">{noEvidence.body}</div>
        </Fold>
      ) : null}
      {footNote ? <div className="border-apollo-border border-t px-3 py-2">{footNote}</div> : null}
    </section>
  );
}
