"use client";

/** Labels, tones, contexts and small pills shared by the Matcha panel and the components beside it. */
import { createContext } from "react";
import { Check } from "lucide-react";

import { HoverTooltip } from "@/components/ui/hover-tooltip";
import {
  conceptCoverage,
  evidenceProvenance,
  type ConceptCoverage,
  type MatchaCandidate,
  type MatchaConcept,
  type MatchaFitTier,
  type MatchaMeasures,
  type ResearcherType,
  RESEARCH_ACTIVE_YEARS,
} from "@/lib/api/matcha-contract";
import {
  DEFAULT_MATCHA_PURPOSE,
  MATCHA_PURPOSES,
  POSITIVE_RESEARCHER_TYPES,
  type MatchaPurposeConfig,
} from "@/lib/edit/matcha-purposes";
import { RESEARCH_TYPE_MIN_PUBS } from "@/lib/research-type";

/** Matcha Empty State redesign — "Aug 20, 2026" for a retained search's `createdAt`. Unlike
 *  `formatDue` (lib/match-display.ts), `createdAt` is a real timestamp, not a date-only DB
 *  column, so this renders in the viewer's local time rather than pinning UTC. */
export function formatSubmittedDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

export const TIER_LABEL: Record<MatchaFitTier, string> = {
  strong: "Strong fit",
  good: "Good fit",
  weak: "Weak fit",
};

/** Mockup's tier palette, which reads better than the old all-slate ramp: green / amber / grey.
 *  Every hex already exists as a house token — nothing new is introduced. */
export const TIER_CLASS: Record<MatchaFitTier, string> = {
  strong:
    "border-[var(--apollo-green-tint-border)] bg-[var(--apollo-green-tint)] text-[var(--apollo-green-foreground)]",
  good: "border-[var(--color-facet-position-count)]/25 bg-[var(--color-facet-position-fill)] text-[var(--color-facet-position-count)]",
  weak: "border-border text-muted-foreground bg-transparent",
};

/** Revised page: fit is a rank, not a warning, so it is slate (Strong filled, Good tinted). */
export const TIER_CLASS_REVISED: Record<MatchaFitTier, string> = {
  strong: "border-[var(--apollo-slate)] bg-[var(--apollo-slate)] text-white",
  good: "border-[var(--apollo-slate-tint-border)] bg-[var(--apollo-slate-tint)] text-[var(--apollo-slate)]",
  weak: TIER_CLASS.weak,
};

/** Five concepts show as five columns; "Others" only when two or more are left over. */
export function gridColumnCount(n: number): number {
  return n === GRID_COLUMNS + 1 ? n : Math.min(n, GRID_COLUMNS);
}

/** The grant table's grid — the artboard's six columns (# / Researcher / Match / Evidence /
 *  Latest work / chevron). Shared by the header row and every compact row so they cannot
 *  misalign. The shortlist checkbox rides a fixed cell BEFORE this grid (see `CompactRow`'s
 *  table branch): the artboard omits it, and artboard omission is not a removal decision. */
export const GRANT_TABLE_COLUMNS = "34px minmax(200px,1fr) 120px minmax(120px,0.6fr) 90px 24px";

/** Why this scholar got their researcher type, the pill's hover. */
export function researcherTypeReason(m: MatchaMeasures): string {
  const inWindow = `in the last ${RESEARCH_ACTIVE_YEARS} years`;
  const lab = m.labPubs5y ?? 0;
  const clinical = m.clinicalPubs5y ?? 0;
  const award = m.researchAward
    ? `PI on ${m.researchAward.label} funding, ${
        m.researchAward.endYear >= new Date().getFullYear() ? "active through" : "ended"
      } ${m.researchAward.endYear}`
    : null;
  const labText =
    lab >= RESEARCH_TYPE_MIN_PUBS ? `${lab} first/last-author lab research papers ${inWindow}` : null;
  // A stored run from before the archetypes: its four types came from the older rule
  // (award or lab papers, crossed with the clinical profile), so explain them by that rule.
  if (!m.researchKinds) {
    const clinicalText =
      clinical >= RESEARCH_TYPE_MIN_PUBS ? ` ${clinical} first/last-author clinical research papers.` : "";
    // Funded but the award is withheld (hidden Funding section) and no lab volume.
    const evidence = [award, labText].filter(Boolean).join("; ") || `PI on a research award ${inWindow}`;
    switch (m.researcherType) {
      case "physician_scientist":
        return `${evidence}. Has a clinical profile.${clinicalText}`;
      case "basic_scientist":
        return `${evidence}. No clinical profile.${clinicalText}`;
      case "clinician":
        return `Has a clinical profile, but no research award as PI and under ${RESEARCH_TYPE_MIN_PUBS} lab papers ${inWindow}.${clinicalText}`;
      case "unclassified":
        return `No research award as PI and under ${RESEARCH_TYPE_MIN_PUBS} first/last-author lab papers ${inWindow}.${clinicalText}`;
      default:
        return "";
    }
  }
  const clinicalText =
    clinical >= RESEARCH_TYPE_MIN_PUBS
      ? `${clinical} first/last-author clinical research papers ${inWindow}`
      : null;
  const evidence = [labText, clinicalText, award].filter(Boolean).join("; ");
  const noPapers = `under ${RESEARCH_TYPE_MIN_PUBS} first/last-author lab or clinical research papers ${inWindow}`;
  switch (m.researcherType) {
    case "physician_scientist":
      return `${evidence}. Physician (medical degree, or a clinical profile when no degrees are on file).`;
    case "basic_scientist":
    case "clinical_researcher":
      return `${evidence}. No medical degree on file.`;
    case "funded_investigator":
      return `${award ?? `PI on a research award ${inWindow}`}, but ${noPapers}, so the kind of research is not evident.`;
    case "clinician":
      return `Holds a medical degree or has a clinical profile, with no research award as PI and ${noPapers}.`;
    case "trainee":
      return `Doctoral student, postdoc or fellow with no research award as PI.${evidence ? ` ${evidence}.` : ""}`;
    case "research_staff":
      return `Non-faculty academic staff with no research award as PI and ${noPapers}.`;
    case "unclassified":
      return `No medical degree or clinical profile on file, no research award as PI and ${noPapers}.`;
    default:
      return "";
  }
}

/** The open search's purpose, for the row and brief components that label by it. The default is
 *  Industry, so anything rendered outside the panel behaves as it did before purposes. */
export const PurposeContext = createContext<MatchaPurposeConfig>(MATCHA_PURPOSES[DEFAULT_MATCHA_PURPOSE]);

/** The revised results list (concept grid, one count line, rank among the people in scope). On
 *  wherever the purpose picker is, so it ships and goes dark with `MATCHA_PURPOSES`. */
export const RevisedListContext = createContext(false);

/** How many concepts get a column of their own. The rest are counted under "Others". */
export const GRID_COLUMNS = 4;

export type ConceptMark = "records" | "keyword" | "none";

export const CONCEPT_MARK_LABEL: Record<ConceptMark, string> = {
  records: "Evidence in Scholars records",
  // `ranked` (the person ranks under the concept but no evidence block was shipped) lands here
  // too: with nothing to show for it, it must not read as evidence.
  keyword: "Keyword mention only",
  none: "None",
};

/** The key above the list. The longer wording is the tip on each. */
export const CONCEPT_MARK_SHORT: Record<ConceptMark, string> = {
  records: "Records",
  keyword: "Keyword only",
  none: "None",
};

/**
 * One mark per concept the request asks for, in `conceptCoverage`'s order (weight, then the order
 * of the request; zero-weight concepts absent). `records` needs a structured evidence block for
 * the concept; a concept the person only ranks under, or matches by free text, is `keyword`.
 */
export function conceptMarks(
  candidate: MatchaCandidate,
  concepts: readonly MatchaConcept[],
): { concept: MatchaConcept; mark: ConceptMark }[] {
  // The contribution says how it matched. A stored run from before that field falls back to
  // the evidence blocks, which cover only the strongest few concepts.
  const tagged = new Set([
    ...candidate.contributions.filter((c) => c.match === "tagged").map((c) => c.term),
    ...(candidate.searchEvidence ?? [])
      .filter((e) => evidenceProvenance(e.evidence) === "tagged")
      .map((e) => e.term),
  ]);
  return conceptCoverage(candidate, concepts).map(({ concept, state }) => ({
    concept,
    mark: state === "none" ? "none" : tagged.has(concept.term) ? "records" : "keyword",
  }));
}

/** The three marks differ in shape, not only in colour. */
export function ConceptMarkGlyph({ mark }: { mark: ConceptMark }) {
  if (mark === "records")
    return (
      <span className="flex size-4 items-center justify-center rounded-full bg-[var(--color-accent-slate)] text-white">
        <Check className="size-3" strokeWidth={3} aria-hidden />
      </span>
    );
  if (mark === "keyword")
    return (
      <span
        aria-hidden
        className="size-4 rounded-full border border-dashed border-[var(--color-accent-slate)]"
      />
    );
  return (
    <span aria-hidden className="text-muted-foreground text-xs">
      –
    </span>
  );
}

/** The revised title line: the department rides the title, and only when the title does not
 *  already name it ("Professor of Medicine" needs no "Medicine"). */
export function candidateTitleLine(candidate: MatchaCandidate): string | null | undefined {
  return candidate.department &&
    !candidate.title?.toLowerCase().includes(candidate.department.toLowerCase())
    ? [candidate.title, candidate.department].filter(Boolean).join(" · ")
    : candidate.title;
}

/** Whether this purpose shows the label for `type` (General shows only the positive types). */
export function showsResearcherType(cfg: MatchaPurposeConfig, type: ResearcherType | undefined): boolean {
  return type != null && (cfg.allTypeLabels || POSITIVE_RESEARCHER_TYPES.has(type));
}

/** Per-row eligibility verdict. `eligible`/`relaxed` are computed from the opportunity's stated
 *  rule; `filtered` is asserted by the eligibility floor for the rows the gate dropped. */
export type EligBadge = "eligible" | "relaxed" | "filtered";

const ELIG_BADGE_TEXT: Record<EligBadge, string> = {
  eligible: "Eligible",
  relaxed: "Relaxed",
  filtered: "Ineligible",
};

const ELIG_BADGE_CLASS: Record<EligBadge, string> = {
  eligible: "bg-elig-border/15 text-elig-text",
  relaxed: "bg-apollo-amber-tint text-apollo-amber border border-apollo-amber-tint-border",
  filtered: "text-muted-foreground border border-dashed border-border",
};

/** The inline eligibility pill (mockup: badge inline, beside the fit tier). */
export function EligBadgePill({ badge }: { badge: EligBadge }) {
  return (
    <span
      data-slot="matcha-elig-badge"
      className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${ELIG_BADGE_CLASS[badge]}`}
    >
      {ELIG_BADGE_TEXT[badge]}
    </span>
  );
}

/** The three fills. `ranked` is the same hue as `evidence` because the person genuinely ranked
 *  under that concept — but it is a SEPARATE state, not a lighter grade of found, and its tooltip
 *  says so. The distinction the officer needs is "we have nothing for this" (`none`) versus
 *  "we have something and are not showing it here" (`ranked`), and a ramp would erase it. */
const COVERAGE_CLASS: Record<ConceptCoverage["state"], string> = {
  evidence: "bg-[var(--color-accent-slate)]",
  ranked: "bg-[var(--color-accent-slate)]/30",
  none: "bg-muted",
};

const COVERAGE_TITLE: Record<ConceptCoverage["state"], string> = {
  // NOT "evidence below": the strip rides the COMPACT row too (the default density), where there is
  // nothing below it — the evidence only appears when the row is expanded to the detailed card. So
  // the label names WHERE the evidence is, not a direction that is only true in one density.
  evidence: "Evidence shown in the Detailed view",
  // Deliberately not "partial evidence" — see `conceptCoverage`. The cap is at default weights,
  // so this state is reachable by dragging a slider, and it must not read as a weaker match.
  ranked: "ranked under this, evidence not shown",
  none: "no evidence",
};

/** What the STRIP is — round-2 §4's actual complaint. Every segment already explained ITSELF
 *  ("Cancer Metabolism — no evidence") and nothing explained the row: eight anonymous bars whose
 *  widths encode a number the reader was never told was a number. A segment's own state is
 *  meaningless until you know the bar is one concept, the width is how hard the sponsor asked for
 *  it, and the fill is whether we can show evidence — so the legend rides EVERY segment tooltip
 *  rather than a caption the hover doesn't reach, and leads the strip's aria-label. */
/** ⚠ "this opportunity", not "the sponsor" — the audience is chairs, and an ask is as often an email
 *  or a few bullet points as a funding call (round-2 §3, user 2026-07-17). The strip's own spec text
 *  said "the sponsor's whole ask"; that framing is what §3 retires.
 *  ⚠ Not the literal words "the ask" either: this string rides the strip's `aria-label`, and the
 *  paste textarea is ALREADY labelled "the ask" — two accessible names matching the same phrase is
 *  a screen reader hearing one label for two unrelated things (and it collides in tests). */
const COVERAGE_LEGEND =
  "One bar per concept this opportunity calls for · width = how much it matters · fill = whether we can show evidence.";

/**
 * The ask, drawn as a bar: one segment per concept the sponsor asked for, width = how much they
 * asked for it. The width IS `conceptWeight` — the very number the fusion ranks on — so the bar
 * cannot drift from the ranking, and it re-draws live as the sliders move, exactly like the chips.
 *
 * The mockup's hover-to-trace (segment lights up its term row) is skipped: the segment tooltip
 * already names the concept, and cross-highlighting needs hover state threaded through every block
 * for a cue the tooltip gives. Add it when someone asks for it.
 *
 * ACCESSIBILITY: this used to be `aria-hidden`, on the reasoning that "a bar of eight divs is not a
 * thing a screen reader can be made to say usefully" and that the caption carried the same facts.
 * The first half is right; the second was false. The caption says "Evidence for 1 of 3" — a count,
 * naming no concept and no state — and the INLINE variant has no caption at all, so a screen reader
 * got a `w-[110px]` void. The strip is now one `role="img"` whose label reads the legend and then
 * every concept and its state: the graphic spoken as a sentence, which is the usual answer for a
 * data graphic and the one the old comment stopped one step short of.
 */
export function CoverageStrip({ coverage, inline = false }: { coverage: ConceptCoverage[]; inline?: boolean }) {
  if (coverage.length === 0) return null;
  const withEvidence = coverage.filter((c) => c.state === "evidence");
  const spoken = coverage
    .map(({ concept, state }) => `${concept.term} — ${COVERAGE_TITLE[state]}`)
    .join("; ");
  const bar = (
    <div className="flex gap-0.5" role="img" aria-label={`Concept coverage. ${COVERAGE_LEGEND} ${spoken}`}>
      {coverage.map(({ concept, weight, state }) => (
        <HoverTooltip
          key={concept.term}
          wide
          text={`${concept.term} — ${COVERAGE_TITLE[state]}`}
          body={
            <span className="block">
              {/* Lead with the KIND + term ("Concept: …" / "Method: …") so the bold first line reads
                  as a labelled title, then the state on a dimmer line — the two were the same white
                  weight and ran together as one broken-looking title. */}
              <span className="block font-semibold">
                {concept.kind === "method" ? "Method" : "Concept"}: {concept.term}
              </span>
              <span className="block text-white/80">{COVERAGE_TITLE[state]}</span>
              <span className="mt-1 block border-t border-white/25 pt-1 text-white/70">
                {COVERAGE_LEGEND}
              </span>
            </span>
          }
          // THE WEIGHTS LIVE ON THE WRAPPER, and they have to: the wrapper is what the bar's flex
          // container sizes. Leave `flexGrow` on the child and every segment silently collapses to
          // `min-w-[3px]` — eight equal slivers, the widths (the ranking's own numbers) gone, and
          // not one test the poorer for it. `flexBasis: 0` so width is weight and nothing else; the
          // min-width keeps a near-muted concept hoverable instead of an invisible sliver.
          triggerStyle={{ flexGrow: weight, flexBasis: 0 }}
          triggerClassName="min-w-[3px]"
        >
          <span
            data-slot="matcha-coverage-segment"
            data-coverage={state}
            data-term={concept.term}
            className={`h-2 w-full rounded-[2px] ${COVERAGE_CLASS[state]}`}
          />
        </HoverTooltip>
      ))}
    </div>
  );
  // D8 — inline (compact-row) variant: the bar only, at a fixed width, no caption. The row's x/8
  // carries the count the caption would. Same segments as the detailed strip, so they read alike.
  if (inline) {
    return (
      <div className="w-[110px] shrink-0" data-slot="matcha-coverage">
        {bar}
      </div>
    );
  }
  return (
    <div className="mt-2" data-slot="matcha-coverage">
      {bar}
      {/* D7 — the "also ranked under X, Y" prose is gone. A sub-threshold hit is now carried by
          the strip's own lighter `ranked` fill (see COVERAGE_CLASS) and the segment's hover,
          not a sentence that duplicated it. The line states only the fact the strip can't: how many
          of the asked concepts we can SHOW evidence for. */}
      <p className="text-muted-foreground mt-1.5 text-xs">
        Evidence for {withEvidence.length} of {coverage.length} concepts asked
      </p>
    </div>
  );
}

/** `set` with `value` added, or removed when it was there. */
export function toggled<T extends string>(set: ReadonlySet<T>, value: T): Set<T> {
  const next = new Set(set);
  if (next.has(value)) next.delete(value);
  else next.add(value);
  return next;
}
