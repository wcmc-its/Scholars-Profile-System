"use client";

/** One researcher as the full evidence card (Detailed density), with its contact buttons. */
import { useContext, useEffect, useRef, useState } from "react";

import { BriefNote, BriefPanel, type BriefRowProps } from "@/components/edit/matcha/brief-panel";
import { EvidenceBlocks, EvidenceExtras } from "@/components/edit/matcha/evidence-blocks";
import {
  CoverageStrip,
  EligBadgePill,
  PurposeContext,
  RevisedListContext,
  TIER_CLASS,
  TIER_LABEL,
  researcherTypeReason,
  showsResearcherType,
  type EligBadge,
} from "@/components/edit/matcha/shared";
import { HeadshotAvatar } from "@/components/scholar/headshot-avatar";
import { Button } from "@/components/ui/button";
import { HoverTooltip } from "@/components/ui/hover-tooltip";
import {
  conceptCoverage,
  candidateFitTier,
  type MatchaCandidate,
  type MatchaConcept,
  type MatchaEmergingItem,
  type MatchaMeasures,
  RESEARCHER_TYPE_LABEL,
} from "@/lib/api/matcha-contract";
import { profilePath } from "@/lib/profile-url";

function ResearcherTypePill({ measures }: { measures?: MatchaMeasures }) {
  const purposeCfg = useContext(PurposeContext);
  const type = measures?.researcherType;
  if (!type || !showsResearcherType(purposeCfg, type)) return null;
  return (
    <HoverTooltip wide text={researcherTypeReason(measures)}>
      <span className="border-border text-muted-foreground inline-flex shrink-0 rounded-full border px-2 py-0.5 text-xs">
        {RESEARCHER_TYPE_LABEL[type]}
      </span>
    </HoverTooltip>
  );
}

/** Matcha contact — one researcher's email: opens the targeted review dialog for that person
 *  (addresses resolved there, on open, through the gated contacts route). */
export function EmailPersonButton({ onEmail }: { onEmail: () => void }) {
  const revised = useContext(RevisedListContext);
  if (revised) {
    // The panel's one primary action; the ellipsis says a dialog comes first.
    return (
      <Button type="button" variant="apollo" size="sm" data-slot="matcha-email-person" onClick={onEmail}>
        Email…
      </Button>
    );
  }
  return (
    <button
      type="button"
      data-slot="matcha-email-person"
      onClick={onEmail}
      className="border-border text-foreground/80 shrink-0 rounded-full border px-2.5 py-0.5 text-xs transition-colors hover:border-[var(--color-accent-slate)] disabled:opacity-50"
    >
      Email
    </button>
  );
}

/**
 * ONE scholar's email, resolved on click.
 *
 * SCOPE, and it is the whole design: this is the per-card `Contact` of the mockup and NOTHING
 * else. The mockup also draws `Contact selected` + a compose modal — bulk email over the result
 * set — and that is a standing policy no-go, not a deferral: `docs/email-visibility-spec.md`
 * forbids bulk email download "even for internal users" at a cap of 50, and a sponsor pool runs
 * to 800. Per-person is a different act with a different consent story, and it is the one the
 * route below is built for. (Matcha contact later added "Email selected (BCC)" for DRAFTERS only,
 * through `/api/edit/matcha/contacts`: the #847 scope-export rule, i.e. refused above the 50-person
 * cap and filtered by the release code, consistent with docs/email-visibility-spec.md; a drafter's card
 * shows `EmailPersonButton` in place of this one.)
 *
 * NO ADDRESS EVER ENTERS THE MATCH PAYLOAD. `/api/profile/[cwid]/contact-email` is a separate,
 * `no-store`, per-person directory lookup that fails CLOSED — release gate off, external viewer,
 * or an unreleased `email_visibility` all return `{ email: null }`. So the officer's own session
 * is what authorises the reveal, one colleague at a time, and the ranking contract stays free of
 * PII (`sponsor-match-contract.ts` keeps it out on purpose).
 *
 * FETCH ON CLICK, NOT ON RENDER, and this is load-bearing rather than tidy: a paste ranks up to
 * ~341 candidates, so resolving eagerly would fire ~341 uncached directory lookups per search to
 * populate a button almost none of them will press. The `tests/unit/sponsor-match-contact.test.tsx`
 * case that asserts ZERO fetches at render is guarding exactly that, and it fails if anyone moves
 * this into a `useEffect`.
 *
 * ponytail: `mailto:` — the officer's own mail client composes, which is why there is no compose
 * modal to build, no Cc/Bcc/Send to get wrong, and no address for us to store.
 */
export function ContactButton({ cwid }: { cwid: string }) {
  const revised = useContext(RevisedListContext);
  const [state, setState] = useState<"idle" | "loading" | "none">("idle");

  // Absent ≠ zero, applied to an address: "we could not release an email" is not "this person has
  // none", so the copy says what actually happened rather than asserting a fact about the scholar.
  if (state === "none") {
    return (
      <span className="text-muted-foreground shrink-0 text-xs">No email released</span>
    );
  }

  const resolve = () => {
    setState("loading");
    fetch(`/api/profile/${encodeURIComponent(cwid)}/contact-email`)
      .then((r) => (r.ok ? r.json() : { email: null }))
      .then((d: { email?: string | null }) => {
        if (d?.email) {
          window.location.href = `mailto:${d.email}`;
          setState("idle");
        } else {
          setState("none");
        }
      })
      .catch(() => setState("none"));
  };
  if (revised) {
    return (
      <Button type="button" variant="apollo" size="sm" disabled={state === "loading"} onClick={resolve}>
        {state === "loading" ? "Resolving…" : "Email…"}
      </Button>
    );
  }
  return (
    <button
      type="button"
      disabled={state === "loading"}
      onClick={() => {
        setState("loading");
        fetch(`/api/profile/${encodeURIComponent(cwid)}/contact-email`)
          .then((r) => (r.ok ? r.json() : { email: null }))
          .then((d: { email?: string | null }) => {
            if (d?.email) {
              window.location.href = `mailto:${d.email}`;
              setState("idle");
            } else {
              setState("none");
            }
          })
          .catch(() => setState("none"));
      }}
      // Revised: the same "Email" button under every purpose, whichever route finds the address.
      className="border-border text-foreground/80 shrink-0 rounded-full border px-2.5 py-0.5 text-xs transition-colors hover:border-[var(--color-accent-slate)] disabled:opacity-50"
    >
      {state === "loading" ? "Resolving…" : revised ? "Email" : "Contact"}
    </button>
  );
}

/**
 * True once the node has been on screen, and true forever after — the papers it triggers do not
 * become unfetched when you scroll past. Same shape as the observer in
 * `people-result-card-streamed.tsx`, which arms the same endpoint on the same signal.
 *
 * With no `IntersectionObserver` (jsdom, and any browser old enough to lack it) it reports IN view
 * rather than out. Degrade toward FETCHING: the failure mode of guessing "visible" is some extra
 * requests, and the failure mode of guessing "hidden" is a card that never shows its evidence and
 * looks, silently, like a scholar with nothing to say.
 */
function useInViewOnce<T extends HTMLElement>(): [React.RefObject<T | null>, boolean] {
  const ref = useRef<T>(null);
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (!node || inView) return;
    if (typeof IntersectionObserver === "undefined") {
      setInView(true);
      return;
    }
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setInView(true);
          obs.disconnect();
        }
      },
      // Resolve just before the row arrives, so the artifact is there when the eye is.
      { rootMargin: "200px" },
    );
    obs.observe(node);
    return () => obs.disconnect();
  }, [inView]);
  return [ref, inView];
}

export function ResearcherRow({
  candidate,
  rank,
  concepts,
  topScore,
  runId,
  onCollapse,
  selected,
  onSelect,
  eligBadge,
  brief,
  emergingItems,
}: {
  candidate: MatchaCandidate;
  rank: number;
  concepts: MatchaConcept[];
  topScore: number;
  /** This researcher's conference abstracts and preprints that match the ask. Absent ⇒ none. */
  emergingItems?: MatchaEmergingItem[];
  /** Matcha Phase 3 (MATCHA_BRIEF) — the brief panel + note. Absent ⇒ master's card, untouched. */
  brief?: BriefRowProps;
  /** #1696 — the current ranking run. See `claimedPmids` below: this row can OUTLIVE a run. */
  runId: number;
  /** Put this card back to its compact row. OPTIONAL, and the option is the point: under Detailed
   *  density this card is not an expansion of anything, so there is no state to return to and the
   *  caller supplies nothing. Only the expanded-from-compact caller passes it (`renderResult`). */
  onCollapse?: () => void;
  /** Shortlist state. NOT optional, unlike `onCollapse` — the shortlist is a verb of the RESULT
   *  SET, not of a density, so the checkbox must render in BOTH densities. Compact is the DEFAULT
   *  density now (see `DENSITY_KEY`), so it is a DETAILED-only checkbox that would leave the feature
   *  invisible on first visit — the mirror of the old risk — and the selection bar, which is not
   *  density-gated, would then offer "Export shortlist (2)" over rows carrying no checkbox to audit or
   *  untick it with. The mockup draws the compact row only because that is the row it draws; it is
   *  silent on this card, which is not the same as forbidding it. */
  selected: boolean;
  onSelect: () => void;
  /** Grant Matcha — inline eligibility pill. Absent ⇒ no pill (the `/edit/matcha` case). */
  eligBadge?: EligBadge;
}) {
  const purposeCfg = useContext(PurposeContext);
  const name = candidate.name;
  // Chips + tier are DERIVED, never wired — so both stay live under the sliders. The raw
  // fused score is never rendered: it is an RRF sum and means nothing on its own.
  // The whole ask, not just the part this person answered — the only thing on the card that can
  // say what they DON'T have. Live under the sliders, like everything else derived here.
  const coverage = conceptCoverage(candidate, concepts);
  // The concepts the sponsor asked for that this scholar has NOTHING for — moved off the coverage
  // strip's caption to a single muted line at the card's foot (mockup), where a gap belongs: after
  // the evidence, not ahead of it.
  const gaps = coverage.filter((c) => c.state === "none");
  const tier = candidateFitTier(candidate, topScore);
  const [rowRef, inView] = useInViewOnce<HTMLDivElement>();

  return (
    // Each candidate is its own bordered card (mockup): a full border + radius replacing the old
    // top-rule divider, so a card's variable-height evidence stack reads as one unit. The pool rank
    // keeps its own left column (mockup nit) — first in the row, aligned down the margin — so a
    // filter/sort that reorders cards still shows each one its POOL rank ("#30 overall").
    <div
      ref={rowRef}
      data-slot="matcha-row"
      className={`border-apollo-border bg-apollo-surface mb-4 flex gap-3 rounded-xl border p-5 shadow-[var(--apollo-shadow-card)] ${
        brief ? "max-[480px]:gap-2 max-[480px]:p-3.5" : ""
      } `}
    >
      {/* Rank over checkbox, sharing the compact row's left margin so the tick column runs straight
          down the list whichever density you are in. Same markup as the compact row's — one
          affordance, drawn once. */}
      <div className="flex w-6 shrink-0 flex-col items-end gap-2 pt-1">
        <span className="text-muted-foreground text-sm tabular-nums">{rank}</span>
        <input
          type="checkbox"
          checked={selected}
          onChange={onSelect}
          aria-label={`Shortlist ${candidate.name}`}
          className="size-3.5 shrink-0 accent-[var(--color-accent-slate)]"
        />
      </div>
      {/* The shared headshot, not a bespoke initials circle — this is a list of PEOPLE, and the
          public People card has rendered their faces all along. `HeadshotAvatar` degrades to a
          name-gradient with initials when the directory has no photo (the endpoint is requested
          with `returnGenericOn404=false`), so the no-photo case still looks like what this card
          rendered before, and an absent `identityImageEndpoint` lands in the same place. */}
      {brief ? (
        // Phone (<480px, layout v3): the avatar yields its width to the brief.
        <div className="shrink-0 max-[480px]:hidden">
          <HeadshotAvatar
            size="md"
            cwid={candidate.cwid}
            preferredName={name}
            identityImageEndpoint={candidate.identityImageEndpoint ?? ""}
          />
        </div>
      ) : (
        <HeadshotAvatar
          size="md"
          cwid={candidate.cwid}
          preferredName={name}
          identityImageEndpoint={candidate.identityImageEndpoint ?? ""}
        />
      )}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2">
          {/* `profilePath`, not a hand-built path — the export builds its URL column from
              the same helper, so the link and the export cannot drift apart. */}
          <a
            href={profilePath(encodeURIComponent(candidate.profileSlug))}
            className="text-base font-semibold leading-snug text-foreground underline-offset-4 hover:underline"
          >
            {name}
          </a>
          {candidate.title ? (
            <span className="text-muted-foreground text-sm">{candidate.title}</span>
          ) : null}
          {/* The tier, and ONLY the tier. The mockup also draws a `.meter` bar whose width is
              fusedScore/topScore — that is the raw score rendered as a length, and the contract
              keeps that number out of the DOM. */}
          {purposeCfg.showFit ? (
            <span
              className={`inline-flex shrink-0 rounded-full border px-2 py-0.5 text-xs font-medium ${TIER_CLASS[tier]}`}
            >
              {TIER_LABEL[tier]}
            </span>
          ) : null}
          {/* Grant Matcha — the eligibility pill sits INLINE beside the fit tier (mockup §9). */}
          {eligBadge ? <EligBadgePill badge={eligBadge} /> : null}
          <ResearcherTypePill measures={candidate.measures} />
          {brief?.onEmail ? (
            <EmailPersonButton onEmail={brief.onEmail} />
          ) : (
            <ContactButton cwid={candidate.cwid} />
          )}
          {/* The way back. `↑` is this file's existing word for "collapse" — the relevance floor's
              toggle already reads "Hide ↑" — rather than a third glyph for a second idea; the
              compact row's `›` is its opposite number. It needs a REAL name because it is the only
              control on a card whose visible content is a single character, and "button" is not a
              thing an officer with 100 rows open can act on. */}
          {onCollapse ? (
            <span className="ml-auto flex items-center gap-2.5 lg:-mr-[19px]">
              <button
                type="button"
                onClick={onCollapse}
                aria-label={`Collapse ${name}`}
                className="text-muted-foreground hover:text-foreground shrink-0 text-xs leading-none"
              >
                ↑
              </button>
            </span>
          ) : null}
        </div>
        {candidate.department ? (
          <div className="text-muted-foreground text-sm">{candidate.department}</div>
        ) : null}
        {brief ? <BriefPanel name={name} brief={brief} /> : null}
        <CoverageStrip coverage={coverage} />
        {/* The matched-concept CHIPS used to live here. Deleted: every concept they named is now
            named by something that also says something — the strip (with its weight), the block
            captions (with their evidence), and the coverage line (with the gaps). A row of pills
            repeating those names was the third listing of the same set. */}
        {/* #1689 — the SPINE's evidence, rendered by the PUBLIC SEARCH'S OWN component.
            Not a lookalike built for this console: the same `<EvidenceLine>` the People card
            uses, fed the same `ResultEvidence` the server selected. It brings the reason line
            ("142 of 210 publications tagged Systemic Sclerosis") and, on expand, the lazy
            representative-papers disclosure — which costs nothing for the ~700 candidates
            nobody opens, because it fetches on click, not on render.
            Two surfaces answering "why did this scholar match?" with one renderer is the point:
            it is the only way they cannot come to disagree.

            #1696 — one block PER MATCHED CONCEPT, each captioned with the concept it answers
            for. The caption is not decoration: the reason line names the MeSH descriptor the
            search matched ("Receptors, Chimeric Antigen"), which is often not the word the
            sponsor used and not the label on the slider ("CAR-T"). Without the caption an
            officer cannot tell which concept a block belongs to — and with several blocks, that
            is the only question the stack raises. Each block carries its OWN `keyPaper`, so its
            disclosure reveals papers about ITS concept; the shared `claimedPmids` keeps those
            sets disjoint across the stack. */}
        <EvidenceBlocks candidate={candidate} concepts={concepts} runId={runId} inView={inView} />
        <EvidenceExtras candidate={candidate} emergingItems={emergingItems} />
        {/* Gaps at the foot of the card (mockup): the sponsor asks this scholar answers with
            nothing. A single muted line, not a per-concept row — it is the last thing read, and it
            is context for the evidence above it, not a headline. */}
        {gaps.length > 0 ? (
          <div
            data-slot="matcha-gaps"
            className="border-border mt-3 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 border-t pt-2.5"
          >
            <span className="rounded bg-[var(--color-facet-position-fill)] px-1.5 py-0.5 text-[10px] font-semibold tracking-[0.02em] text-[var(--color-facet-position-text)]">
              No evidence
            </span>
            <span className="text-muted-foreground text-xs">
              {gaps.map((g) => g.concept.term).join(" · ")}
            </span>
          </div>
        ) : null}
        {brief ? <BriefNote name={name} brief={brief} /> : null}
      </div>
    </div>
  );
}
