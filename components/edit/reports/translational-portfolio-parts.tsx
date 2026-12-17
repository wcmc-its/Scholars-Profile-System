/**
 * Parts both report 26 views share: the stage key, the About disclosure, the
 * stage palette and the tooltip body.
 *
 * The stage key is report 26's one stage control (revision spec J2, K2): a row of stage
 * buttons pinned under the console bar while the page scrolls. Each button
 * toggles its stage on its own (`aria-pressed`), so T0 then T1 selects both;
 * selecting every stage is no selection, and "Clear" empties it. With two or
 * more selected the key names them ("T0 + T1 selected"), and a run that skips
 * a stage adds "not adjacent, so no combined share".
 *
 * Server-rendered: each button is a GET form that submits the next selection
 * (repeated `stage`, as report 27 reads it), so the selection lives in the
 * URL and rides every link the page builds. Hover or focus shows the stage's
 * definition (`lib/translational-stage.ts`, from ReciterAI's classifier),
 * its count on the scholar page, and what a click does.
 */
import Link from "next/link";

import { MoreAreas } from "@/components/edit/reports/translational-portfolio-client";
import { HoverTooltip } from "@/components/ui/hover-tooltip";
import { T0_SUBSTAGE_LABELS, THERAPY_LABEL, type T0Part, type T0Substage } from "@/lib/edit/t0-substage";
import {
  isAdjacentRun,
  NO_STAGE_DEFINITION,
  NO_STAGE_LABEL,
  stageDefinition,
  STAGE_FRAMEWORK_NOTE,
  STAGE_NOT_BETTER,
  toggleInSelection,
  TRANSLATIONAL_STAGE_LABELS,
  TRANSLATIONAL_STAGES,
  type StageBucket,
  type StageCounts,
} from "@/lib/translational-stage";
import { cn } from "@/lib/utils";

/**
 * The stage palette, the one place report 26 defines stage colour: a ramp that
 * shifts hue as well as lightness (so lightness is free to mean nothing else),
 * with the ink that reads on each.
 */
export const STAGE_FILL = {
  T0: { bg: "#a9c6d8", ink: "#1a1a1a" },
  T1: { bg: "#6f9bc0", ink: "#1a1a1a" },
  T2: { bg: "#3f6a9e", ink: "#ffffff" },
  "T3-4": { bg: "#1c3156", ink: "#ffffff" },
} as const;
/** No stage has no colour: white, outlined in a warm grey that holds 3:1 on white. */
export const NO_STAGE_EDGE = "#8a8178";
/** A stage the filter leaves out: a warm neutral, off the ramp so it cannot read as a stage. */
export const UNSELECTED_BG = "var(--apollo-rail)";

/**
 * How a stage's mark is painted (a bar segment, a square, a swatch). Selected,
 * or with no filter: the stage's colour (No stage: white, outlined). Left out by
 * the filter: the neutral fill with a bottom edge in the stage's own colour, so
 * two unselected stages still tell apart. Never opacity.
 */
export function stageMark(k: StageBucket, unselected = false): React.CSSProperties {
  const edge = k === "none" ? NO_STAGE_EDGE : STAGE_FILL[k].bg;
  if (unselected) return { background: UNSELECTED_BG, boxShadow: `inset 0 -3px 0 ${edge}` };
  return k === "none" ? { background: "#ffffff", boxShadow: `inset 0 0 0 1px ${edge}` } : { background: edge };
}

/** The hatch lines that mark T0's Animal models part, over T0's own colour:
 *  3.9:1 against it, so the two parts tell apart (non-text 3:1). No text sits on it. */
export const T0_HATCH = "#3b5d75";

/** A stage tag's outline: the stage's colour, except T0's, which is too light
 *  against white (1.8:1); its edge is a darker T0 that holds 3:1. */
export const stageTagEdge = (k: keyof typeof STAGE_FILL) => (k === "T0" ? "#6b8ea6" : STAGE_FILL[k].bg);

/**
 * How a part of T0 is painted (report 26's T0 split, staff only): Mechanism
 * and discovery is T0's own mark; Animal models adds a diagonal hatch over it,
 * so the four-stage ramp is unchanged. Left out by the filter, both keep the
 * neutral fill and T0's edge, as `stageMark` paints an unselected stage.
 */
export function t0PartMark(part: T0Substage, unselected = false): React.CSSProperties {
  const mark = stageMark("T0", unselected);
  if (part === "mech") return mark;
  return { ...mark, background: `repeating-linear-gradient(135deg, ${unselected ? UNSELECTED_BG : STAGE_FILL.T0.bg} 0 5px, ${T0_HATCH} 5px 7px)` };
}

const SUBSTAGE_TAG = "text-apollo-ink-2 border-apollo-border bg-apollo-surface-2 inline-flex rounded-full border px-2 py-px text-xs leading-normal";

/** A list row's T0 part and its "Tests a therapy" marker, after the stage tag.
 *  Rows carry them only for a viewer who can see the T0 split; else nothing. */
export function SubstageTags({ part, therapy }: { part?: T0Part | null; therapy?: boolean }) {
  return (
    <>
      {part ? (
        <span className={SUBSTAGE_TAG} data-testid="t0-part-tag">
          {part === "unlabelled" ? "T0 part not labelled" : T0_SUBSTAGE_LABELS[part]}
        </span>
      ) : null}
      {therapy ? (
        <span className={SUBSTAGE_TAG} data-testid="therapy-tag">
          {THERAPY_LABEL}
        </span>
      ) : null}
    </>
  );
}

/** "T3–4", or "No stage". */
export const stageCode = (k: StageBucket) => (k === "none" ? NO_STAGE_LABEL : k.replace("-", "–"));
/** "T0 Basic research", or "No stage". */
export const stageName = (k: StageBucket) => (k === "none" ? NO_STAGE_LABEL : `${stageCode(k)} ${TRANSLATIONAL_STAGE_LABELS[k]}`);
/** "T0 + T1": a selection as the page names it. */
export const selectionLabel = (sel: readonly StageBucket[]) => sel.map(stageCode).join(" + ");
/** The stage's one-sentence definition. */
export const stageDefinitionOf = (k: StageBucket) => (k === "none" ? NO_STAGE_DEFINITION : stageDefinition(k));

/** A tooltip body: a bold first line naming the thing, the facts, and the
 *  click action in italics so it reads apart from them (spec, Hover and click). */
export function TipBody({ title, lines = [], action }: { title: string; lines?: string[]; action?: string }) {
  return (
    <span className="flex flex-col gap-0.5 py-0.5 text-left">
      <span className="font-semibold">{title}</span>
      {lines.map((l, i) => (
        <span key={i} className="font-normal">
          {l}
        </span>
      ))}
      {action && <span className="font-normal italic opacity-85">{action}</span>}
    </span>
  );
}

/** A GET form that submits one URL: a toggle (`aria-pressed`) is a real
 *  button, so a stage pick is a button, not a link. */
export function QueryButton({
  action,
  qs,
  pressed,
  label,
  className,
  testId,
  children,
}: {
  action: string;
  qs: string;
  pressed?: boolean;
  label?: string;
  className?: string;
  testId?: string;
  children: React.ReactNode;
}) {
  return (
    <form action={action} method="get" className="contents">
      {[...new URLSearchParams(qs)].map(([k, v], i) => (
        <input key={`${k}-${i}`} type="hidden" name={k} value={v} />
      ))}
      <button type="submit" aria-pressed={pressed} aria-label={label} className={className} data-testid={testId}>
        {children}
      </button>
    </form>
  );
}

/** A coloured swatch for a stage; No stage is outlined. */
export function StageSwatch({ k, className, unselected }: { k: StageBucket; className?: string; unselected?: boolean }) {
  return (
    <span
      aria-hidden
      className={cn("inline-block size-3 shrink-0 rounded-[3px]", className)}
      style={stageMark(k, unselected)}
    />
  );
}

/** A stage as a two-part pill in the stage's colour: code, then name. */
export function StageTag({ stage }: { stage: Exclude<StageBucket, "none"> }) {
  const f = STAGE_FILL[stage];
  return (
    <span className="inline-flex items-stretch overflow-hidden rounded-full border text-xs leading-normal" style={{ borderColor: stageTagEdge(stage) }}>
      <span className="px-2 py-px font-semibold" style={{ background: f.bg, color: f.ink }}>
        {stageCode(stage)}
      </span>
      <span className="text-apollo-ink-2 bg-white px-2 py-px">{TRANSLATIONAL_STAGE_LABELS[stage]}</span>
    </span>
  );
}

/** The No stage pill: outlined, no fill. */
export function NoStageTag() {
  return (
    <span className="text-apollo-ink-2 inline-flex rounded-full border bg-white px-2 py-px text-xs leading-normal" style={{ borderColor: NO_STAGE_EDGE }}>
      {NO_STAGE_LABEL}
    </span>
  );
}

export function StageKey({
  selected,
  withNone = false,
  counts,
  action,
  qsFor,
  countNoun = "papers",
  pinned = true,
  testId = "stage-key",
}: {
  /** Pinned under the console bar in its own box (the scholar page); off, it
   *  sits bare in whatever holds it (report 26's Stage mix card). */
  pinned?: boolean;
  selected: readonly StageBucket[];
  /** The scholar page's key also lists No stage. */
  withNone?: boolean;
  /** Shown on each button (the scholar page). */
  counts?: StageCounts;
  /** The form action (the page's path, with the anchor to land on). */
  action: string;
  /** The page's query string with this stage selection. */
  qsFor: (next: StageBucket[]) => string;
  countNoun?: string;
  testId?: string;
}) {
  const keys: StageBucket[] = withNone ? [...TRANSLATIONAL_STAGES, "none"] : [...TRANSLATIONAL_STAGES];
  const sel = keys.filter((k) => selected.includes(k));
  const tStages = TRANSLATIONAL_STAGES.filter((k) => sel.includes(k));
  const gap = tStages.length > 1 && !isAdjacentRun(tStages, TRANSLATIONAL_STAGES);
  return (
    // The band behind the bar is the page's own colour and starts at the
    // console bar's lower edge (h-14), so nothing scrolls into view above it.
    <div className={pinned ? "bg-apollo-page sticky top-14 z-20 -my-2 py-2 print:static" : "print:hidden"}>
    <div
      role="group"
      aria-label="Filter by stage"
      className={cn("flex flex-wrap items-center gap-1.5", pinned && "bg-apollo-surface border-apollo-border rounded-[10px] border px-2.5 py-2")}
      data-keep-scroll
      data-testid={testId}
    >
      <span className="text-muted-foreground mr-1 text-[13px]">Filter by stage</span>
      {keys.map((k) => {
        const on = sel.includes(k);
        const n = counts?.[k];
        return (
          <HoverTooltip
            key={k}
            wide
            text={`${stageName(k)}. ${stageDefinitionOf(k)}`}
            body={
              <TipBody
                title={stageName(k)}
                lines={[stageDefinitionOf(k), ...(n !== undefined ? [`${n.toLocaleString()} ${countNoun}`] : [])]}
                action={`Click to ${on ? "remove it from" : "add it to"} the selection · More in About`}
              />
            }
          >
            <QueryButton
              action={action}
              qs={qsFor(toggleInSelection(sel, k, keys))}
              pressed={on}
              // The tooltip describes the wrapper, not the button: the name says it all.
              label={`${stageName(k)}${n !== undefined ? `, ${n.toLocaleString()} ${countNoun}` : ""}. ${on ? "Remove it from" : "Add it to"} the selection.`}
              className={cn(
                "inline-flex min-h-8 items-center gap-1.5 rounded-full border px-3 text-[13px]",
                on ? "border-apollo-slate ring-apollo-slate bg-apollo-slate-tint font-semibold ring-1" : "border-apollo-border-strong bg-apollo-surface hover:bg-apollo-page",
              )}
              testId={`${testId}-${k}`}
            >
              <StageSwatch k={k} />
              {stageCode(k)}
              {n !== undefined && <span className="text-apollo-slate font-semibold tabular-nums">{n > 0 ? n.toLocaleString() : "–"}</span>}
            </QueryButton>
          </HoverTooltip>
        );
      })}
      {sel.length > 0 && (
        <span className="ml-auto flex flex-wrap items-center gap-3 text-[13px]">
          {sel.length > 1 && (
            <span className="text-muted-foreground" data-testid={`${testId}-note`}>
              {selectionLabel(sel)} selected{gap && " · not adjacent, so no combined share"}
            </span>
          )}
          <QueryButton action={action} qs={qsFor([])} className="text-apollo-slate hover:underline" testId={`${testId}-clear`}>
            Clear
          </QueryButton>
        </span>
      )}
    </div>
    </div>
  );
}

/** The stage definitions as About lists them: each stage's name and sentence,
 *  then No stage, then "A later stage is not a better one." */
export function StageDefinitions() {
  return (
    <>
      {[...TRANSLATIONAL_STAGES, "none" as const].map((k) => (
        <span key={k} className="block">
          <b className="text-foreground font-semibold">{stageName(k)}:</b> {stageDefinitionOf(k)}
        </span>
      ))}
      <span className="block">{STAGE_NOT_BETTER}</span>
      <span className="block">{STAGE_FRAMEWORK_NOTE}</span>
    </>
  );
}

/**
 * The page's one About entry point (spec J1, K1): a closed disclosure under the
 * scope line holding the definitions as a short list. The stage tooltips'
 * "More in About" points here.
 */
export function AboutDisclosure({
  summary,
  entries,
  testId,
}: {
  summary: string;
  entries: ReadonlyArray<readonly [string, React.ReactNode]>;
  testId: string;
}) {
  const list = (
    <dl className="text-muted-foreground mt-2 grid max-w-[880px] gap-x-3.5 gap-y-1.5 sm:grid-cols-[150px_minmax(0,1fr)] print:grid-cols-[150px_minmax(0,1fr)]">
      {entries.map(([term, def]) => (
        <div key={term} className="contents">
          <dt className="text-foreground font-semibold">{term}</dt>
          <dd className="m-0 mb-1.5 sm:mb-0">{def}</dd>
        </div>
      ))}
    </dl>
  );
  return (
    <>
      <details id="about" className="mt-1.5 scroll-mt-36 text-[13px] print:hidden" data-testid={testId}>
        <summary className="text-apollo-slate w-fit cursor-pointer list-none hover:underline [&::-webkit-details-marker]:hidden">
          {summary}
        </summary>
        {list}
      </details>
      {/* A closed disclosure prints closed: the PDF gets the definitions open. */}
      <div className="hidden text-[12px] print:block" aria-hidden>
        <p className="text-foreground m-0 mt-2 font-semibold">{summary}</p>
        {list}
      </div>
    </>
  );
}

/** Areas named on a row before "+N more". */
const PAPER_AREAS_SHOWN = 3;

/**
 * A paper's research areas on its row: the areas the page is filtered to
 * first and emphasised, then the paper's strongest (the caller passes them
 * highest score first) up to `PAPER_AREAS_SHOWN` in all; the rest fold into
 * "+N more", a button that names them and shows them in the line. An area
 * with an `href` narrows to it.
 */
export function PaperAreas({ areas, className }: { areas: { id: string; label: string; href?: string; picked?: boolean }[]; className?: string }) {
  if (areas.length === 0) return null;
  const picked = areas.filter((a) => a.picked);
  const shown = [...picked, ...areas.filter((a) => !a.picked).slice(0, Math.max(0, PAPER_AREAS_SHOWN - picked.length))];
  const rest = areas.filter((a) => !shown.includes(a));
  const item = (a: (typeof areas)[number], sep: boolean) => (
    <span key={a.id}>
      {sep && " · "}
      {a.href ? (
        <Link href={a.href} aria-label={`${a.label}. Show only this area.`} className={cn("hover:underline", a.picked && "text-foreground font-medium")}>
          {a.label}
        </Link>
      ) : (
        <span className={cn(a.picked && "text-foreground font-medium")}>{a.label}</span>
      )}
    </span>
  );
  return (
    <span className={cn("text-muted-foreground text-xs", className)} data-testid="paper-areas">
      {shown.map((a, i) => item(a, i > 0))}
      {rest.length > 0 && <MoreAreas names={rest.map((a) => a.label)}>{rest.map((a) => item(a, true))}</MoreAreas>}
    </span>
  );
}
