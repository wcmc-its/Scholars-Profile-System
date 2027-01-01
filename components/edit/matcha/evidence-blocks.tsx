"use client";

/** A researcher's evidence: the blocks, the counts line, the extras under them, and emerging work. */
import { useContext, useEffect, useMemo, useState } from "react";

import {
  CONCEPT_MARK_LABEL,
  ConceptMarkGlyph,
  RevisedListContext,
  type ConceptMark,
} from "@/components/edit/matcha/shared";
import { PubJournal, PubTitle } from "@/components/publication/pub-html";
import { EvidenceLine } from "@/components/search/evidence-line";
import { Caret, SUMMARY_NO_MARKER } from "@/components/ui/caret";
import { ClickTip } from "@/components/ui/click-tip";
import { HoverTooltip } from "@/components/ui/hover-tooltip";
import {
  conceptCoverage,
  evidenceCountsLabel,
  evidenceCountsScope,
  evidenceMatchCount,
  evidenceProvenance,
  matchedEvidence,
  type EvidenceProvenance,
  type MatchaCandidate,
  type MatchaConcept,
  type MatchaEmergingItem,
  type MatchaEmergingOnAsk,
} from "@/lib/api/matcha-contract";
import type { ResultEvidence } from "@/lib/api/result-evidence";
import { profilePath } from "@/lib/profile-url";

/** Three-register hierarchy (mockup): the first N matched concepts render as FULL evidence blocks
 *  (badge, artifact, role, recency); the rest demote to a one-line supporting row. `matchedEvidence`
 *  hands blocks back strongest-first, so the primary N are the strongest N. A demoted row does NOT
 *  fetch its artifact — that is what makes demoting it cheaper, and why it shows only the tagged
 *  count, never a role or year it never fetched. */
const PRIMARY_BLOCKS = 2;

/** Revised compact row — the on-topic evidence counts ("4 grants · 6 trials · 31 pubs"), or
 *  "Keyword mention only". Nothing on a stored run that predates the fields. */
export function EvidenceCountsLine({
  candidate,
  concepts,
  labelled = false,
}: {
  candidate: MatchaCandidate;
  concepts: readonly MatchaConcept[];
  /** The detail panel: "Matching: 10 grants · 68 publications". */
  labelled?: boolean;
}) {
  const raw = evidenceCountsLabel(candidate);
  if (!raw) return null;
  const label =
    labelled && candidate.evidenceCounts && !/^Keyword/.test(raw)
      ? `Matching: ${raw.replace(/\bpub(s?)\b/, "publication$1")}`
      : raw;
  const counted = Object.values(candidate.evidenceCounts ?? {}).some((n) => (n ?? 0) > 0);
  // Numbers only; what they count is the hover. Native `title`: this sits inside the row's one
  // button, and opening the row shows the same concepts anyway.
  // Dropped when every counted concept is weighted out: they would describe nothing on screen.
  // ponytail: a label, not a recount; per-weight counts need per-concept item sets on the wire.
  const scope = evidenceCountsScope(concepts);
  if (counted && !scope) return null;
  return (
    <span
      data-slot="matcha-evidence-counts"
      title={
        counted && scope && scope.topics.length > 0
          ? `Items tagged under ${scope.topics.join(", ")}`
          : undefined
      }
      className="text-muted-foreground shrink-0 text-xs whitespace-nowrap tabular-nums"
    >
      {label}
    </span>
  );
}

/** The provenance palette. `keyword` carries the house amber (position/warning) tint, solid not
 *  alpha, so the chip reads as colour rather than a border.
 *
 *  `tagged` is deliberately NEUTRAL, and it used to be `--apollo-green-tint`. In SPS green is a
 *  RELIABILITY claim — after #1934 the public people card reserves it for `credential`, a fact the
 *  label does not state, and it dropped its own `subject-tagged` pill outright. Provenance is not a
 *  reliability claim: it says HOW the hit matched, never that it matched the ask's SENSE. The live
 *  failure mode is on record at `cdk/lib/app-stack.ts` (the `SEARCH_MESH_RESOLVE_TOKEN_COVERAGE`
 *  note) and was confirmed on staging 2026-07-25 — "foreign policy" resolves to the MeSH `Policy`
 *  descriptor and returns 7 evidence blocks, 100% `tagged`, every one of them green and none of
 *  them about foreign policy. Same probe: 565/618 blocks (91.4%) are `tagged`, and 13 of the 19
 *  queries returning evidence are 100% `tagged` — so green was near-zero-bits where it fired, and
 *  confidently wrong where it mattered. The chip keeps its ✓ (it still says "structured"); it stops
 *  saying "verified". Amber is the one that earns its slot. Do NOT "harmonize" this back to green
 *  on the grounds that the tint exists — its absence here is the decision. */
const PROVENANCE_META: Record<
  EvidenceProvenance,
  { mark: string; label: string; title: string; className: string }
> = {
  tagged: {
    mark: "✓",
    label: "subject-tagged",
    title:
      "Matched via a MeSH subject tag or a curated method/clinical/topic signal — structured, but not proof of the ask's specific sense.",
    className: "border-border bg-muted text-muted-foreground",
  },
  keyword: {
    mark: "⚠",
    label: "keyword only",
    title:
      "Matched on free text only — the concept's bare keyword, which can hit a paper unrelated to what the ask is about.",
    className:
      "border-[var(--color-facet-position-border)] bg-[var(--color-facet-position-fill)] text-[var(--color-facet-position-text)]",
  },
};

/** How an evidence block landed — a structured tag vs a bare-keyword hit — as a small coloured chip
 *  that LEADS the block beside its concept, so the colour reads before the paper does. The honest,
 *  cheap half of the context-vs-keyword distinction: it says HOW the hit matched, never that it
 *  matched the sponsor's SENSE (a MeSH-tagged off-topic paper still reads `subject-tagged`).
 *  Renders nothing for evidence that carries no such signal. */
function ProvenanceChip({ evidence }: { evidence: ResultEvidence }) {
  const revised = useContext(RevisedListContext);
  const provenance = evidenceProvenance(evidence);
  if (!provenance) return null;
  const { mark, label, title, className } = PROVENANCE_META[provenance];
  if (revised) {
    // Revised page: the grid's own glyph and words, no coloured pill.
    const gridMark: ConceptMark = provenance === "tagged" ? "records" : "keyword";
    return (
      <span data-slot="matcha-provenance-chip" data-provenance={provenance} className="shrink-0">
        <ClickTip
          label={CONCEPT_MARK_LABEL[gridMark]}
          className="inline-flex align-middle"
          text={CONCEPT_MARK_LABEL[gridMark]}
        >
          <ConceptMarkGlyph mark={gridMark} />
        </ClickTip>
      </span>
    );
  }
  return (
    <HoverTooltip wide text={title} triggerClassName="shrink-0">
      <span
        data-slot="matcha-provenance-chip"
        data-provenance={provenance}
        className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold tracking-[0.02em] ${className}`}
      >
        <span aria-hidden="true">{mark}</span>
        {label}
      </span>
    </HoverTooltip>
  );
}

/**
 * A person's evidence, one block per matched concept, then the concepts they rank under with
 * nothing to show. Shared by the result card and the revised detail panel.
 */
export function EvidenceBlocks({
  candidate,
  concepts,
  runId,
  inView,
  onShown,
  listedAbove,
}: {
  /** Papers and trials the detail panel already lists above the evidence: not offered again. */
  listedAbove?: { pmids: readonly string[]; ncts: ReadonlySet<string> };
  /** Told which papers and grants the blocks show, so the records below can leave them out. */
  onShown?: (shown: { pmids: string[]; grantTitles: string[] }) => void;
  candidate: MatchaCandidate;
  concepts: readonly MatchaConcept[];
  /** #1696 — the current ranking run. See `claimedPmids` below: a card can OUTLIVE a run. */
  runId: number;
  /** The card is on screen, so its papers may be fetched. */
  inView: boolean;
}) {
  const revised = useContext(RevisedListContext);
  // #1780 follow-up — the concepts this scholar RANKS under (drives the score) but for which the
  // spine shipped no evidence: keyword-level, or capped below the evidence blocks above. Named
  // here because nothing else does: the strip shows an unlabeled `ranked` segment, the blocks
  // caption only the evidenced concepts, and the gaps line only the `none` ones. Live-derived, so
  // muting a concept drops it. This is what makes reweighting legible — an officer who zeroes the
  // concepts a #1 "ranks under, no evidence" would otherwise see nothing to zero (Safford, staging).
  const rankedNoEvidence = conceptCoverage(candidate, concepts).filter((c) => c.state === "ranked");
  // #1696 — one evidence block per concept this candidate matched, joined to the chips above by
  // `term` and ordered the same way, because it IS the same list: `matchedEvidence` derives from
  // `matchedConcepts`. Mute a concept and its chip and its evidence block disappear together —
  // a block still captioned "Fibrosis" under a slider dragged to zero would be the card
  // contradicting the ranking beside it.
  const evidenceBlocks = matchedEvidence(candidate, concepts);
  /**
   * #1689 — `EvidenceLine` de-dups representative papers across a card's lines through this
   * shared set, and since #1696 that de-dup is doing real work: the card now renders one line PER
   * CONCEPT, and a paper a scholar wrote about two of them would otherwise be offered as the
   * representative for both. Whichever line's lazy fetch resolves first claims it; the loser sends
   * the claimed pmids as `exclude=` and surfaces its own next-best paper instead.
   *
   * THE SET'S LIFETIME IS THE PROBLEM, and `[]` was the wrong answer. `EvidenceLine` only ever
   * ADDS to this set — it has no release-on-unmount — so a claim outlives the line that made it.
   * Mute a concept and its block unmounts with its pmids still claimed; unmute it and the block
   * remounts, re-fetches (a fresh line, so its one-shot `keyPaperFetched` ref is clean) and
   * EXCLUDES THE VERY PAPER IT ITSELF SHOWED A MOMENT AGO. The officer sees the disclosure come
   * back with a worse paper — or empty, so the chevron silently vanishes while the count line
   * beside it still reads "142 of 210 publications tagged". Reproduced, not theorised.
   *
   * So the set is keyed to WHAT IS ACTUALLY ON SCREEN: the current run, and the current block
   * list. Both are needed and neither is redundant:
   *   - `runId` — a new ranking run. (Belt-and-braces today: the panel swaps the whole results
   *     tree for skeletons while `status.kind === "loading"`, so these rows already unmount
   *     between runs and the set is rebuilt regardless. That unmount is INCIDENTAL — a future
   *     "don't flash skeletons on re-rank" change would remove it and silently reintroduce the
   *     leak across runs. Keying on the run makes the reset a property of this component instead
   *     of a side effect of a conditional 500 lines away.)
   *   - `blockTerms` — the set of blocks currently rendered. THIS is the one that fires today: it
   *     changes on exactly the mute/unmute above, and on nothing else. A slider dragged 0.9 → 0.5
   *     does not change WHICH concepts matched, so the key holds, the set survives, and the lines
   *     do not re-fetch papers they already claimed — which is what the old `[]` was protecting.
   *
   * `useMemo`-as-reset, not a computed value (the factory reads neither dep) — minting the set
   * during render is pure, unlike clearing a ref's contents, which persists across React's
   * discarded/StrictMode renders. Same idiom, for the same reason, as
   * `components/search/people-result-card.tsx`'s `useMemo(() => new Set<string>(), [qParam])`.
   *
   * RESIDUAL, and it is the honest trade: re-minting the set on a mute also forgets the claims of
   * the SIBLING blocks that stayed mounted, so after a mute/unmute cycle two blocks can briefly
   * offer the same paper. That is a cosmetic duplicate; the bug it replaces is a block that hides
   * its own best paper or renders an empty disclosure. The real fix is release-on-unmount inside
   * `EvidenceLine` (the set would then be exactly "claims by mounted lines", with no reset needed
   * at all) — but that is a shared component the public People card renders too, so it belongs in
   * its own change rather than riding along here.
   */
  const blockTerms = JSON.stringify(evidenceBlocks.map((b) => b.concept.term));
  const listedPmids = (listedAbove?.pmids ?? []).join(",");
  const claimedPmids = useMemo(
    () => new Set<string>(listedPmids ? listedPmids.split(",") : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [runId, blockTerms, listedPmids],
  );

  // AUTO-RESOLVE IN ORDER, ONE BLOCK AT A TIME — the de-dup depends on it.
  //
  // `claimedPmids` makes a card's blocks show DIFFERENT papers: whoever resolves first claims the
  // paper, and the others send it as `exclude=`. That works on the click path because a human opens
  // one disclosure at a time. Auto-resolving fires every block in the SAME commit, so every one of
  // them reads an empty claimed set, and a paper that is the best evidence for two of the sponsor's
  // concepts gets offered as the representative for both — the exact duplicate #1696 removed.
  //
  // So block i waits for block i-1 to settle. `resolvedCount` is keyed to the block list (same key
  // as the claimed set itself), so a mute/unmute restarts the chain along with the Set it protects.
  const [resolvedCount, setResolvedCount] = useState(0);
  useEffect(() => setResolvedCount(0), [runId, blockTerms]);

  return (
    <>
        {evidenceBlocks.length > 0 ? (
          <div className="mt-2 space-y-2.5">
            {/* PRIMARY register — the strongest concepts carry the full artifact. */}
            {evidenceBlocks.slice(0, PRIMARY_BLOCKS).map(({ concept, evidence }, i) => (
              // `runId` in the key is the OTHER HALF of the claimedPmids reset above, and it is
              // required: a fresh Set is useless if the `EvidenceLine` beneath keeps its one-shot
              // `keyPaperFetched` ref from the last run and never fetches again. Baking the run
              // into the key remounts the line, dropping that guard along with its expand state
              // and any papers it resolved for the PREVIOUS paste. (Same two-part idiom as
              // `people-result-card.tsx`, which bakes `qParam` into both.) `term` alone keeps a
              // card's sibling blocks distinct WITHIN a run.
              <div key={`${runId}:${concept.term}`} data-slot="matcha-evidence">
                {/* The concept, its provenance, and what the sponsor asked for it — the facts the
                    block answers, on one line. The provenance chip LEADS the block (colour first),
                    so an officer sees whether a hit is structured or keyword-only before reading the
                    paper. `centrality` is the slider's own value — the number the officer set. */}
                <div className="flex items-baseline justify-between gap-2">
                  <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="text-foreground text-sm font-semibold">{concept.term}</span>
                    <ProvenanceChip evidence={evidence.evidence} />
                  </span>
                  {/* Revised: the weight is in the rail, once. */}
                  {revised ? null : (
                    <span className="text-muted-foreground shrink-0 text-[11px] tabular-nums">
                      ask {concept.centrality.toFixed(2)}
                    </span>
                  )}
                </div>
                <EvidenceLine
                  evidence={evidence.evidence}
                  cwid={candidate.cwid}
                  slug={candidate.profileSlug}
                  pubCount={evidence.pubCount}
                  q={evidence.keyPaper.contentQuery}
                  keyPaperConfig={evidence.keyPaper}
                  hasQuery
                  badged={false}
                  claimedPmids={claimedPmids}
                  stacked={false}
                  // The artifact on the face, resolved when the card is on screen. `inView` is the
                  // whole reason this is affordable: the pool runs to ~800 and we render 100, so
                  // fetching a paper per concept per RENDERED card would be ~300 requests for a
                  // page the officer sees five rows of. The observer buys the design spec back.
                  //
                  // ponytail: MATCHA_GLOSS_INWORDS marks the sponsor's phrasing on the artifact
                  // title, but nothing LABELS the mark as theirs (the redesign spec's 4th
                  // touchpoint). Deferred, not forgotten: `titleHtml` is one opaque string whose
                  // marks come from three merged `should` clauses (literal query, concept label,
                  // gloss), so the client cannot attribute a mark today, and a client-side compare
                  // against `glossTerms` would be wrong on exactly the stemmed cases the gloss
                  // subtraction exists to handle ("decline" vs a marked "Declining"). An honest
                  // label needs per-mark attribution — a separate highlight field on the contract.
                  // Re-decide at the staging flip, once the §1 gate reports a non-zero population.
                  artifactLead
                  pmidLinks={revised}
                  {...(listedAbove ? { hideTrials: listedAbove.ncts } : {})}
                  onShown={onShown}
                  autoResolve={inView && i <= resolvedCount}
                  onResolved={() => setResolvedCount((n) => Math.max(n, i + 1))}
                />
              </div>
            ))}
            {/* SUPPORTING register — the weaker matched concepts demote to a one-line row: the
                concept, its ask weight, and the tagged paper count. It does NOT mount an
                `EvidenceLine`, so it fires no key-paper fetch (fewer requests per card) — which
                is also why it carries no role or year: those live in the artifact it never
                fetched. Absent ≠ hidden: the concept and its count are the honest supporting fact. */}
            {evidenceBlocks.slice(PRIMARY_BLOCKS).map(({ concept, evidence }) => {
              // The MATCHED count for THIS concept — not `pubCount`, which is the scholar's total and
              // is identical for every concept on the card (the count "seemed off" because it was the
              // same big number everywhere). Absent for a countless kind ⇒ render no count, never the
              // total.
              const matched = evidenceMatchCount(evidence.evidence);
              // Revised labels its count, so a keyword-only count can show too. One form for every
              // row at the foot: "concept · tagged in N of M pubs", "concept · keyword only in N of
              // M pubs", or "concept · keyword only" when there is no count.
              const ev = evidence.evidence;
              const mentioned =
                revised && matched == null && ev.kind === "publications" && ev.strength === "mention" &&
                typeof ev.count === "number"
                  ? ev.count
                  : null;
              return (
                <div
                  key={`${runId}:${concept.term}`}
                  data-slot="matcha-evidence-supporting"
                  className="border-border flex items-baseline justify-between gap-2 border-t pt-2.5 text-sm"
                >
                  {revised ? (
                    <>
                      <span className="text-muted-foreground">
                        {concept.term}
                        {matched != null || mentioned != null ? (
                          <span className="text-xs tabular-nums">
                            {" "}
                            · {matched != null ? "tagged" : "keyword only"} in {matched ?? mentioned} of{" "}
                            {evidence.pubCount} pub
                            {evidence.pubCount === 1 ? "" : "s"}
                          </span>
                        ) : null}
                      </span>
                    </>
                  ) : (
                    <>
                      <span className="text-muted-foreground">
                        {concept.term}{" "}
                        <span className="text-[11px] tabular-nums">{concept.centrality.toFixed(2)}</span>
                      </span>
                      {matched != null ? (
                        <span className="text-muted-foreground shrink-0 text-xs tabular-nums">
                          {matched} of {evidence.pubCount} pub{evidence.pubCount === 1 ? "" : "s"}
                        </span>
                      ) : null}
                    </>
                  )}
                </div>
              );
            })}
          </div>
        ) : null}
        {/* #1780 follow-up — name the "ranks under, no evidence" concepts. They once rendered one
            row PER CONCEPT and were deleted: those read as a contradiction of the evidence count,
            and the strip's lighter `ranked` segment carries the FILL fact. But a strip segment is
            UNLABELED — the concept actually DRIVING a rank is otherwise un-nameable anywhere on the
            card, so an officer reweighting a #1 whose reasons are all keyword-level (Safford, staging
            2026-07-17) has nothing to grab. Back as a SINGLE muted line, not per-concept rows, in the
            strip's own `ranked` colour: it names the drivers without masquerading as evidence, and
            fulfils the `asksCovered` tooltip's promise ("open the row to see which"). */}
        {rankedNoEvidence.length > 0 && revised ? (
          <div data-slot="matcha-ranked-no-evidence" className="mt-2.5 space-y-2.5">
            {rankedNoEvidence.map((r) => (
              <div
                key={r.concept.term}
                className="border-border text-muted-foreground border-t pt-2.5 text-sm"
              >
                {r.concept.term} <span className="text-xs">· keyword only</span>
              </div>
            ))}
          </div>
        ) : rankedNoEvidence.length > 0 ? (
          <div
            data-slot="matcha-ranked-no-evidence"
            className="border-border mt-3 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 border-t pt-2.5"
          >
            <HoverTooltip
              wide
              text="Drives this scholar's rank, but the match is keyword-level or capped below the evidence shown above — so there is no publication to display here. Reweighting these still moves the ranking."
            >
              <span className="rounded bg-[var(--color-accent-slate)]/30 px-1.5 py-0.5 text-[10px] font-semibold tracking-[0.02em] text-foreground">
                Ranks here
              </span>
            </HoverTooltip>
            <span className="text-muted-foreground text-xs">
              {rankedNoEvidence.map((r) => r.concept.term).join(" · ")}
            </span>
          </div>
        ) : null}
    </>
  );
}

/** The rest of a person's card: topic chips, top papers, emerging work and held technologies. */
export function EvidenceExtras({
  candidate,
  emergingItems,
}: {
  candidate: MatchaCandidate;
  /** This researcher's conference abstracts and preprints that match the ask. Absent ⇒ none. */
  emergingItems?: MatchaEmergingItem[];
}) {
  const revised = useContext(RevisedListContext);
  const papers = candidate.evidence?.papers ?? [];
  const topics = candidate.evidence?.topics ?? [];
  return (
    <>
        {topics.length > 0 ? (
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {topics.map((t) => (
              <HoverTooltip
                key={t.label}
                text={`${t.pubCount} matching paper${t.pubCount === 1 ? "" : "s"} in this topic`}
              >
                <span className="border-border text-muted-foreground rounded-full border px-2 py-0.5 text-xs">
                  {t.label}
                </span>
              </HoverTooltip>
            ))}
          </div>
        ) : null}
        {papers.length > 0 ? (
          <details className="mt-1.5">
            <summary className={`flex w-fit items-center gap-1 text-muted-foreground cursor-pointer text-xs select-none ${SUMMARY_NO_MARKER}`}>
              <Caret />
              Why this match — top paper{papers.length === 1 ? "" : "s"}
            </summary>
            <ul className="mt-1 space-y-1">
              {papers.map((p) => (
                <li key={p.pmid} className="text-xs">
                  <a
                    href={`https://pubmed.ncbi.nlm.nih.gov/${encodeURIComponent(p.pmid)}/`}
                    target="_blank"
                    rel="noreferrer"
                    className="text-foreground/90 underline-offset-4 hover:underline"
                  >
                    <PubTitle value={p.title} />
                  </a>{" "}
                  <span className="text-muted-foreground">
                    {p.journal ? (
                      <>
                        <PubJournal value={p.journal} className="not-italic" />
                        {" · "}
                      </>
                    ) : null}
                    {(p.year ? `${p.year}` : "") +
                      (p.relevance != null
                        ? `${p.year ? " · " : ""}${Math.round(p.relevance * 100)}% match`
                        : "")}
                  </span>
                </li>
              ))}
            </ul>
          </details>
        ) : null}
        {emergingItems && emergingItems.length > 0 ? (
          <details className="mt-1.5" data-slot="matcha-emerging">
            <summary className={`flex w-fit items-center gap-1 text-muted-foreground cursor-pointer text-xs select-none ${SUMMARY_NO_MARKER}`}>
              <Caret />
              Emerging work — {emergingItems.length} abstract
              {emergingItems.length === 1 ? "" : "s"} or preprint
              {emergingItems.length === 1 ? "" : "s"}
            </summary>
            <EmergingList items={emergingItems} />
          </details>
        ) : null}
        {/* Teal, per the mockup — CTL-IP gets its own hue so it does not read as another
            concept chip. Both hexes already ship in globals.css on `.entity-badge--institute`. */}
        {candidate.technologyCount > 0 && !revised ? (
          // `mt-1.5` rides the WRAPPER: it is the inline-level box the surrounding block lays out
          // now, so a margin left on the child would indent inside the wrapper instead of spacing
          // the badge off the block above it.
          <HoverTooltip
            wide
            triggerClassName="mt-1.5"
            text="Licensable technologies this researcher already holds in the CTL portfolio."
          >
            <span className="inline-flex rounded-full bg-[#e0eded] px-2 py-0.5 text-xs font-medium text-[#2c5862]">
              {candidate.technologyCount} CTL technolog
              {candidate.technologyCount === 1 ? "y" : "ies"}
            </span>
          </HoverTooltip>
        ) : null}
    </>
  );
}

// ── Emerging work (display only; `lib/api/matcha-emerging.ts`) ─────────────────

const EMERGING_TYPE_LABEL: Record<string, string> = {
  "conference-abstract": "Conference abstract",
  "conference-paper": "Conference paper",
  preprint: "Preprint",
};

function EmergingList({ items }: { items: readonly MatchaEmergingItem[] }) {
  return (
    <ul className="mt-1 space-y-1">
      {items.map((w) => (
        <li key={w.id} className="text-xs">
          <a
            href={w.url}
            target="_blank"
            rel="noreferrer"
            className="text-foreground/90 underline-offset-4 hover:underline"
          >
            <PubTitle value={w.title} />
          </a>{" "}
          <span className="text-muted-foreground">
            {[EMERGING_TYPE_LABEL[w.type] ?? w.type, w.venue, w.date.slice(0, 7)]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Matching abstracts and preprints whose authors are not in the ranked results: a junior bench
 *  researcher with new on-topic work stays visible even when publications rank them low. */
export function EmergingOnAsk({ items }: { items: readonly MatchaEmergingOnAsk[] }) {
  return (
    <details data-slot="matcha-emerging-on-ask" className="border-border mt-6 border-t pt-4">
      <summary className="cursor-pointer text-sm font-semibold">
        Emerging research on this request{" "}
        <span className="text-muted-foreground font-normal tabular-nums">({items.length})</span>
      </summary>
      <EmergingOnAskBody items={items} />
    </details>
  );
}

/** What the "Emerging research on this request" fold opens to. */
export function EmergingOnAskBody({ items }: { items: readonly MatchaEmergingOnAsk[] }) {
  return (
    <>
      <p className="text-muted-foreground mt-0.5 text-xs">
        Recent WCM conference abstracts and preprints on the request&apos;s main concepts, by
        people not in the results above. Shown for reference; they do not affect the ranking.
      </p>
      <ul className="mt-2 space-y-2">
        {items.map((w) => (
          <li key={w.id} className="text-xs">
            <EmergingList items={[w]} />
            {w.concepts.length > 0 ? (
              <div data-slot="matcha-emerging-concepts" className="text-muted-foreground mt-0.5">
                Matched: {w.concepts.join(" · ")}
              </div>
            ) : null}
            <div className="text-muted-foreground mt-0.5">
              {w.authors.map((a, i) => (
                <span key={a.cwid}>
                  {i > 0 ? ", " : ""}
                  <a
                    href={profilePath(encodeURIComponent(a.profileSlug))}
                    target="_blank"
                    rel="noreferrer"
                    className="underline-offset-4 hover:underline"
                  >
                    {a.name}
                  </a>
                </span>
              ))}
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}
