"use client";

/** One researcher as a single scannable row (Compact density, and the grant table). */
import { useContext } from "react";

import { CompactBriefLineView, type CompactBriefLine } from "@/components/edit/matcha/brief-panel";
import {
  CoverageStrip,
  EligBadgePill,
  GRANT_TABLE_COLUMNS,
  PurposeContext,
  TIER_CLASS,
  researcherTypeReason,
  showsResearcherType,
  type EligBadge,
} from "@/components/edit/matcha/shared";
import { HoverTooltip } from "@/components/ui/hover-tooltip";
import {
  conceptCoverage,
  candidateFitTier,
  latestEvidenceYear,
  type MatchaCandidate,
  type MatchaConcept,
  type MatchaFitTier,
  RESEARCHER_TYPE_LABEL,
} from "@/lib/api/matcha-contract";

/** Artboard match-chip tones for the grant table: green tint = strong, amber tint = good,
 *  neutral greige = weak. Every value is a house token; borderless per the artboard. */
const GRANT_TIER_CLASS: Record<MatchaFitTier, string> = {
  strong: "bg-apollo-green-tint text-apollo-green-foreground",
  good: "bg-apollo-amber-tint text-apollo-amber",
  weak: "bg-apollo-surface-2 text-muted-foreground",
};

/**
 * D8 — one scannable row per scholar: rank · name+title · tier · coverage strip · asks covered
 * (x/8) · latest-evidence year · ›. A button that expands to the detailed card in place.
 *
 * Everything here is client-derived from the candidate already in the browser — NO artifact fetch,
 * which is the whole point of the compact register: 100 rows cost 0 key-paper requests. `latest YYYY`
 * comes from `latestEvidenceYear`; D1 surfaced the per-scholar year on the production spine path
 * (`candidate.mostRecentYear`, under `MATCHA_RECENCY`), so the slot now renders there when the
 * flag is on. The bespoke path still reads `evidence.papers`. Absent (flag off / no year) ⇒ no year.
 *
 * D3/D8 — the year is FLAGGED (de-emphasised) below `staleYear`, the boundary derived from the
 * officer's active recency mode (`staleBefore`). Under "Any" the boundary is null and the year
 * renders unflagged: nothing is weighing recency there, so nothing may claim a match is stale.
 */
export function CompactRow({
  candidate,
  rank,
  concepts,
  topScore,
  staleYear,
  onExpand,
  selected,
  onSelect,
  table = false,
  eligBadge,
  briefsOn = false,
  briefLine,
}: {
  candidate: MatchaCandidate;
  rank: number;
  concepts: MatchaConcept[];
  topScore: number;
  /** Matcha Phase 3 — the brief feature is live on this surface (phone layout rules apply). */
  briefsOn?: boolean;
  /** Matcha Phase 3 — the muted line under the name. Absent ⇒ no brief ⇒ nothing extra. */
  briefLine?: CompactBriefLine;
  /** D8 — flag the year below this; `null` ⇒ unflagged (see `staleBefore`). */
  staleYear: number | null;
  onExpand: () => void;
  /** Shortlist membership, and its toggle. Per-ask; owned by the panel (see `shortlist`). */
  selected: boolean;
  onSelect: () => void;
  /** Grant-path reskin — render as the artboard's TABLE row (`GRANT_TABLE_COLUMNS`) instead of
   *  the flex row. Same checkbox, same expand button, same slots; chrome only. False on
   *  `/edit/matcha`, whose row is untouched. */
  table?: boolean;
  /** Grant Matcha — inline eligibility pill. Absent ⇒ no pill (the `/edit/matcha` case). */
  eligBadge?: EligBadge;
}) {
  const purposeCfg = useContext(PurposeContext);
  const coverage = conceptCoverage(candidate, concepts);
  // §5a — COUNT WHAT THE SCHOLAR RANKS UNDER, NOT WHAT WE CAN EVIDENCE.
  //
  // This read `state === "evidence"`, which is capped at MAX_EVIDENCE_CONCEPTS (3) by the
  // contract's strength cap. So on any ask with >3 concepts the column COULD NOT read above 3,
  // and it did not: measured on staging over 17 real asks, 39–83% of candidates (mean ~60%) had
  // more contributions than evidence. On a 7-concept ask EVERY visible row read "3/7" — a column
  // that distinguishes nobody. Worse, the strip beside it is drawn from `contributions` and so
  // showed the true count: the same row answered its own question two different ways.
  //
  // `!== "none"` is ranked + evidence — every concept the scholar actually ranks under.
  // `contributions` ship in full, so this is free and has no ceiling.
  //
  // NO RANK THRESHOLD, deliberately. The worry was that unbounded counts tail hits ("rank 97
  // reads as covered"). Measured over the same 17 asks: `contributions` never carry a rank above
  // 100 — the engine returns 100 per concept, so the pool bound IS the threshold. At that bound
  // only 0.8% of candidates peg at N/N and the mean reads ~1.8 of 7: a spread column, not a mush.
  // A hand-picked T would only push it toward 0 (T=25 ⇒ mean 0.52) — the same "display constant
  // chosen by taste" that made MAX_EVIDENCE_CONCEPTS a bug here. Do not add one without new data.
  const asksCovered = coverage.filter((c) => c.state !== "none").length;
  const tier = candidateFitTier(candidate, topScore);
  const year = latestEvidenceYear(candidate);
  const stale = year != null && staleYear != null && year < staleYear;
  if (table) {
    // Grant-path reskin — the artboard's grid row. Structure is the SAME two siblings as the
    // flex row below (checkbox cell + expand button), for the same invalid-HTML reason; the
    // button carries the grid so its cells align under the header row, which mirrors the
    // 44px checkbox cell with a spacer. The evidence cell swaps the segmented strip for the
    // artboard's single fill bar (fraction = concepts hit); the per-segment detail stays one
    // click away on the expanded card. Stale years turn amber here (the artboard's tone) but
    // the boundary is still `staleBefore` — under "Any" nothing claims stale, exactly as the
    // flex row behaves.
    const hitFraction =
      coverage.length > 0 ? Math.round((asksCovered / coverage.length) * 100) : 0;
    return (
      <div
        data-slot="matcha-compact-row"
        className="border-apollo-border hover:bg-apollo-surface-2 flex w-full items-center border-t transition-colors"
      >
        <span className="flex w-[44px] shrink-0 items-center justify-center">
          <input
            type="checkbox"
            checked={selected}
            onChange={onSelect}
            aria-label={`Shortlist ${candidate.name}`}
            className="size-3.5 shrink-0 accent-[var(--color-accent-slate)]"
          />
        </span>
        <button
          type="button"
          onClick={onExpand}
          aria-label={`Expand ${candidate.name}`}
          className="grid min-w-0 flex-1 items-center gap-3 py-[11px] pr-[18px] text-left"
          style={{ gridTemplateColumns: GRANT_TABLE_COLUMNS }}
        >
          <span className="text-muted-foreground text-right text-xs tabular-nums">{rank}</span>
          <span className="min-w-0">
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="truncate text-[13.5px] font-semibold">{candidate.name}</span>
              {eligBadge ? <EligBadgePill badge={eligBadge} /> : null}
            </span>
            {candidate.title ? (
              <span className="text-muted-foreground block truncate text-xs">
                {candidate.title}
              </span>
            ) : null}
          </span>
          <span>
            <span
              className={`inline-flex rounded-full px-[9px] py-[2px] text-[11.5px] font-semibold capitalize ${GRANT_TIER_CLASS[tier]}`}
            >
              {tier}
            </span>
          </span>
          <span className="flex min-w-0 items-center gap-2">
            <span className="bg-apollo-surface-2 h-[6px] min-w-0 flex-1 overflow-hidden rounded-[3px]">
              <span
                aria-hidden
                className="bg-apollo-slate block h-full rounded-[3px]"
                style={{ width: `${hitFraction}%` }}
              />
            </span>
            <HoverTooltip
              wide
              text={`Ranks under ${asksCovered} of the ${coverage.length} concepts this opportunity calls for — every concept the scholar ranks under, not only the ones we can show evidence for. Open the row to see which.`}
            >
              <span
                className="text-muted-foreground shrink-0 text-right text-xs tabular-nums"
                data-slot="matcha-asks-count"
              >
                {asksCovered}/{coverage.length}
              </span>
            </HoverTooltip>
          </span>
          {stale ? (
            <HoverTooltip
              wide
              triggerClassName="justify-self-end"
              text={`Latest evidence predates ${staleYear} — recency is down-weighting this match`}
            >
              <span
                data-slot="matcha-latest-year"
                className="text-apollo-amber text-right text-xs tabular-nums"
              >
                {year != null ? year : ""}
              </span>
            </HoverTooltip>
          ) : (
            <span
              data-slot="matcha-latest-year"
              className="text-right text-xs tabular-nums text-[#1a1a1a]"
            >
              {year != null ? year : ""}
            </span>
          )}
          <span className="text-muted-foreground justify-self-end text-xs" aria-hidden="true">
            ›
          </span>
        </button>
      </div>
    );
  }
  return (
    // THE ROOT IS A DIV, AND IT HAS TO BE. It was a `<button>` — the whole row was the expand
    // target — and a checkbox cannot live inside one: interactive content nested in a button is
    // invalid HTML, and the two click targets fight (the label's click bubbles to the button, so
    // ticking a row would also expand it). So the row splits into two siblings: the checkbox, and
    // a button that carries the expand and fills the rest of the width. The row LOOKS the same —
    // the border/padding/hover moved up to the div verbatim, and the button re-declares the flex
    // that used to be the root's — and `data-slot` stays on the root, which is what selects a row.
    <div
      data-slot="matcha-compact-row"
      className="border-apollo-border hover:bg-apollo-surface-2 flex w-full items-center gap-2.5 border-t px-2 py-2 transition-colors"
    >
      {/* Named for the PERSON, not "Select": the row's own name is the only thing that
          distinguishes 100 otherwise identical checkboxes to a screen reader. Same house
          checkbox as the facet rail — `FacetGroup`'s classes, verbatim. */}
      <input
        type="checkbox"
        checked={selected}
        onChange={onSelect}
        aria-label={`Shortlist ${candidate.name}`}
        className="size-3.5 shrink-0 accent-[var(--color-accent-slate)]"
      />
      <button
        type="button"
        onClick={onExpand}
        aria-label={`Expand ${candidate.name}`}
        className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
      >
        <span className="text-muted-foreground w-6 shrink-0 text-right text-xs tabular-nums">
          {rank}
        </span>
          <>
          {briefLine ? (
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="truncate">
                <span className="text-sm font-medium">{candidate.name}</span>
                {candidate.title ? (
                  <span className="text-muted-foreground ml-1.5 text-xs">{candidate.title}</span>
                ) : null}
              </span>
              <CompactBriefLineView line={briefLine} />
            </span>
          ) : (
            <span className="min-w-0 flex-1 truncate">
              <span className="text-sm font-medium">{candidate.name}</span>
              {candidate.title ? (
                <span className="text-muted-foreground ml-1.5 text-xs">{candidate.title}</span>
              ) : null}
            </span>
          )}
          {/* Grant Matcha — the eligibility pill sits INLINE beside the fit tier (mockup §9). */}
          {eligBadge ? <EligBadgePill badge={eligBadge} /> : null}
          {/* Native `title`, not HoverTooltip: this row is one big button, and a tooltip trigger
              nested inside it would be a second interactive element. */}
          {candidate.measures?.researcherType &&
          showsResearcherType(purposeCfg, candidate.measures.researcherType) ? (
            <span
              title={researcherTypeReason(candidate.measures)}
              className="border-border text-muted-foreground hidden shrink-0 rounded-full border px-2 py-0.5 text-[11px] sm:inline-flex"
            >
              {RESEARCHER_TYPE_LABEL[candidate.measures.researcherType]}
            </span>
          ) : null}
          </>
        {/* Short tier word here (mockup's dense list), not the detailed card's "Strong fit". */}
        {purposeCfg.showFit ? (
          <span
            className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-medium capitalize ${TIER_CLASS[tier]}`}
          >
            {tier}
          </span>
        ) : null}
          <>
          {briefsOn ? (
            // Phone (<480px, layout v3): the strip yields its width to the name + brief line.
            <span className="contents max-[480px]:hidden">
              <CoverageStrip coverage={coverage} inline />
            </span>
          ) : (
            <CoverageStrip coverage={coverage} inline />
          )}
          {/* The mockup heads this column "ASKS", but a compact row has no header to hang that on,
              so a bare "3/8" has to say what it counts itself — it is the strip's number, and the
              strip's own legend is one hover away on the bars beside it. */}
          <HoverTooltip
            wide
            text={`Ranks under ${asksCovered} of the ${coverage.length} concepts this opportunity calls for — every concept the scholar ranks under, not only the ones we can show evidence for. Open the row to see which.`}
          >
            <span
              className="text-muted-foreground w-9 shrink-0 text-right text-xs tabular-nums"
              data-slot="matcha-asks-count"
            >
              {asksCovered}/{coverage.length}
            </span>
          </HoverTooltip>
          {/* D8 — the stale flag is DE-EMPHASIS, not a hue, and deliberately so: every house colour is
              already spoken for (green = strong/tagged, amber = good-tier AND keyword-only, blue =
              provenance, purple = technology), so an "old" colour would make one of them mean three
              things. A stale year recedes instead — which is also what the ranker is doing to it.
              Which is exactly why the tooltip is LOAD-BEARING here and not a nicety: de-emphasis with
              no hue is a treatment that cannot say what it means, so the hover is the only thing that
              explains why this row is dimmer than the one above it. That made it the worst possible
              place for a `title` nobody waits 1s to read. */}
          {stale ? (
            <HoverTooltip
              wide
              triggerClassName="w-16 shrink-0 justify-end"
              text={`Latest evidence predates ${staleYear} — recency is down-weighting this match`}
            >
              <span
                data-slot="matcha-latest-year"
                className="text-muted-foreground/50 text-right text-[11px] tabular-nums"
              >
                {year != null ? `latest ${year}` : ""}
              </span>
            </HoverTooltip>
          ) : (
            <span
              data-slot="matcha-latest-year"
              className="text-muted-foreground w-16 shrink-0 text-right text-[11px] tabular-nums"
            >
              {year != null ? `latest ${year}` : ""}
            </span>
          )}
          </>
        <span className="text-muted-foreground shrink-0 text-xs" aria-hidden="true">
          ›
        </span>
      </button>
    </div>
  );
}
