"use client";

import { useState, type ReactNode } from "react";
import { CopyButton } from "@/components/publication/copy-button";
import { HoverTooltip } from "@/components/ui/hover-tooltip";
import { StageBadge } from "@/components/publication/stage-badge";
import type { TranslationalStage } from "@/lib/translational-stage";
import { sanitizePubmedHtml } from "@/lib/utils";
import { pubSource } from "@/lib/publication-source";

/**
 * Unified publication-card metadata row (#87). Renders, in order:
 *   PMID · PMCID · DOI · role · citations · impact · Abstract
 *
 * Identifiers lead the row (canonical references first), then role, then
 * citation count and impact-score numbers. The optional Abstract trigger
 * (#288 PR-A) sits at the trailing edge as a peer link — same style as
 * PMID/PMC/DOI — that reveals the inline abstract snippet below the row
 * on click. Adjacent middot separators collapse so a publication missing
 * an identifier never shows `· ·`.
 *
 * Client component because the abstract toggle and "show more" inside it
 * own local UI state. Server-rendered children (`role` ReactNode, etc.)
 * pass through fine — Next.js treats them as opaque rendered trees.
 *
 * Surfaces pass `role` as a pre-rendered node (badge, plain text, or null);
 * the component owns gap, separator, and identifier-link semantics.
 *
 * `impactScore` / `conceptImpactScore` (issue #284, refs #259 §1.8) render
 * a single nowrap block so `Impact: 42 · Concept: 38` never line-breaks
 * mid-pair on mobile. Both null/undefined → block omitted. Only surfaces
 * with §1.8 data pass these; other callers leave them undefined.
 *
 * `impactJustification` (issue #316 PR-C) — when present alongside a
 * non-null `impactScore`, the inline `Impact: NN` becomes a hover/focus
 * tooltip trigger revealing the GPT-generated rubric justification.
 * Skipped when impactScore is null (nothing to explain).
 *
 * `abstract` (issue #288 PR-A) — when non-null, appends an "Abstract" link
 * to the row. Click reveals the abstract clamped at 3 lines with a
 * "Show more" toggle for the full text. Hidden when abstract is null,
 * matching the disappear-when-missing pattern of DOI / PMC. Pass
 * `defaultAbstractOpen` to ship a surface with the abstract expanded by
 * default (reserved for future per-surface tuning; default is false).
 *
 * `lazyAbstract` (#1537) — payload-trim alternative to `abstract` for surfaces
 * that ship many rows (the profile publications list). The server sends only a
 * boolean; the text is fetched from `/api/publications/[pmid]` (the modal's
 * already-gated detail route) on first open. Requires `pmid`; ignored when an
 * eager `abstract` is provided.
 *
 * `translationalStage` — the paper's shown stage, as a badge closing the row:
 * right of Abstract, or right of whatever ends the row when there is no
 * abstract. The border sets it apart, so it takes no middot. Only the search
 * and topic rows pass it; unit cards have no meta row and show it on their
 * journal line instead.
 *
 * `reviewCount` — systematic reviews citing the paper, folded into the
 * citation count ("12 citations including 6 systematic reviews"). Only the
 * profile row passes it.
 *
 * `stacked` — the profile row's layout: counts and Abstract on one line,
 * identifiers on a smaller line below ("PMID 123 · PMC456 · DOI"). The
 * profile row shows `role` on its journal line instead, so it passes none.
 */
export function PublicationMeta({
  citationCount,
  reviewCount,
  impactScore,
  impactJustification,
  conceptImpactScore,
  role,
  pmid,
  pmcid,
  doi,
  ecommonsLink,
  abstract,
  lazyAbstract = false,
  defaultAbstractOpen = false,
  translationalStage,
  className,
  stacked = false,
}: {
  citationCount?: number | null;
  reviewCount?: number | null;
  impactScore?: number | null;
  impactJustification?: string | null;
  conceptImpactScore?: number | null;
  role?: ReactNode;
  pmid?: string | null;
  pmcid?: string | null;
  doi?: string | null;
  ecommonsLink?: string | null;
  abstract?: string | null;
  lazyAbstract?: boolean;
  defaultAbstractOpen?: boolean;
  translationalStage?: TranslationalStage | null;
  className?: string;
  stacked?: boolean;
}) {
  const [abstractOpen, setAbstractOpen] = useState(defaultAbstractOpen);
  const [abstractExpanded, setAbstractExpanded] = useState(false);
  const [fetchedAbstract, setFetchedAbstract] = useState<string | null>(null);
  const [fetchFailed, setFetchFailed] = useState(false);

  const hasEagerAbstract = typeof abstract === "string" && abstract.length > 0;
  const isLazy = !hasEagerAbstract && lazyAbstract && Boolean(pmid);

  const toggleAbstract = () => {
    const next = !abstractOpen;
    setAbstractOpen(next);
    if (next && isLazy && fetchedAbstract === null) {
      setFetchFailed(false);
      fetch(`/api/publications/${encodeURIComponent(pmid as string)}`)
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`${r.status}`))))
        // The detail route nests the text under `pub` (PublicationDetailPayload);
        // reading a top-level `abstract` made every lazy open render "Abstract
        // unavailable." — the unit mocks returned the wrong shape and hid it.
        .then((d) =>
          setFetchedAbstract(
            typeof d?.pub?.abstract === "string" ? d.pub.abstract : "",
          ),
        )
        .catch(() => setFetchFailed(true));
    }
  };

  const ids: ReactNode[] = [];
  // External-source pubs (#101) are keyed on a source-prefixed id, not a PubMed
  // pmid — show a source label instead of a dead PMID link.
  const { isPubmed, sourceLabel } = pubSource(pmid);

  if (pmid && isPubmed) {
    ids.push(
      <span key="pmid" className="inline-flex items-center">
        {stacked ? "PMID " : "PMID: "}
        <a
          href={`https://pubmed.ncbi.nlm.nih.gov/${pmid}/`}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`PubMed record ${pmid}`}
          className="ml-0.5 underline decoration-dotted underline-offset-2 hover:text-[var(--color-accent-slate)]"
        >
          {pmid}
        </a>
        <CopyButton value={pmid} label={`Copy PMID ${pmid}`} />
      </span>,
    );
  } else if (sourceLabel) {
    ids.push(
      <span key="source" className="inline-flex items-center">
        Source: {sourceLabel}
      </span>,
    );
  }

  if (pmcid) {
    ids.push(
      <span key="pmcid" className="inline-flex items-center">
        {stacked ? null : "PMCID: "}
        <a
          href={`https://www.ncbi.nlm.nih.gov/pmc/articles/${pmcid}/`}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`PubMed Central record ${pmcid}`}
          className="ml-0.5 underline decoration-dotted underline-offset-2 hover:text-[var(--color-accent-slate)]"
        >
          {pmcid}
        </a>
        <CopyButton value={pmcid} label={`Copy PMCID ${pmcid}`} />
      </span>,
    );
  }

  if (doi) {
    ids.push(
      <a
        key="doi"
        href={`https://doi.org/${doi}`}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={`DOI ${doi}`}
        className="underline decoration-dotted underline-offset-2 hover:text-[var(--color-accent-slate)]"
      >
        DOI
      </a>,
    );
  }

  if (ecommonsLink) {
    ids.push(
      <a
        key="ecommons"
        href={ecommonsLink}
        target="_blank"
        rel="noopener noreferrer"
        aria-label="eCommons institutional repository record"
        className="underline decoration-dotted underline-offset-2 hover:text-[var(--color-accent-slate)]"
      >
        eCommons
      </a>,
    );
  }

  const blocks: ReactNode[] = stacked ? [] : ids;
  if (role) {
    blocks.push(<span key="role">{role}</span>);
  }

  // Reviews ride inside the citation count ("4 citations including 2
  // systematic reviews"). Citations (Scopus) and reviews (iCite) come from
  // different sources; a review citing the paper is a citation, so the shown
  // count never drops below the review count.
  const reviews = reviewCount && reviewCount > 0 ? reviewCount : 0;
  const citations = Math.max(citationCount ?? 0, reviews);

  if (citations > 0) {
    blocks.push(
      <span key="cite" className="font-medium text-zinc-700 dark:text-zinc-300">
        {citations.toLocaleString()} citation{citations === 1 ? "" : "s"}
        {reviews > 0 ? (
          <span className="font-normal">
            {" "}including {reviews.toLocaleString()} systematic review{reviews === 1 ? "" : "s"}
          </span>
        ) : null}
      </span>,
    );
  }

  const hasImpact = impactScore !== null && impactScore !== undefined;
  const hasConcept =
    conceptImpactScore !== null && conceptImpactScore !== undefined;
  const hasJustification =
    typeof impactJustification === "string" && impactJustification.length > 0;
  if (hasImpact || hasConcept) {
    const impactValue = hasImpact ? (
      <>Impact: {Math.round(impactScore as number)}</>
    ) : null;
    blocks.push(
      <span key="impact" className="whitespace-nowrap">
        {hasImpact && hasJustification ? (
          <HoverTooltip text={impactJustification as string} wide>
            <span tabIndex={0} className="cursor-help">
              {impactValue}
            </span>
          </HoverTooltip>
        ) : (
          impactValue
        )}
        {hasImpact && hasConcept ? (
          <span aria-hidden="true" className="text-muted-foreground/60">
            {" · "}
          </span>
        ) : null}
        {hasConcept ? <>Concept: {Math.round(conceptImpactScore as number)}</> : null}
      </span>,
    );
  }

  const hasAbstract = hasEagerAbstract || isLazy;
  if (hasAbstract) {
    blocks.push(
      <button
        key="abstract"
        type="button"
        onClick={toggleAbstract}
        aria-expanded={abstractOpen}
        className="underline decoration-dotted underline-offset-2 hover:text-[var(--color-accent-slate)]"
      >
        Abstract
      </button>,
    );
  }

  if (blocks.length === 0 && (!stacked || ids.length === 0) && !translationalStage) return null;

  const interleave = (items: ReactNode[]) =>
    items.flatMap((b, i) =>
      i === 0
        ? [b]
        : [
            <span key={`sep-${i}`} aria-hidden="true" className="text-muted-foreground/60">
              ·
            </span>,
            b,
          ],
    );

  const row = stacked ? (
    <>
      {blocks.length > 0 ? (
        <div className="text-muted-foreground mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
          {interleave(blocks)}
        </div>
      ) : null}
      {ids.length > 0 ? (
        <div className="text-muted-foreground mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-xs">
          {interleave(ids)}
        </div>
      ) : null}
    </>
  ) : (
    <div
      className={
        className ??
        "text-muted-foreground mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs"
      }
    >
      {interleave(blocks)}
      {translationalStage ? <StageBadge stage={translationalStage} /> : null}
    </div>
  );

  if (!hasAbstract || !abstractOpen) return row;

  const abstractText = hasEagerAbstract ? (abstract as string) : fetchedAbstract;
  if (!abstractText) {
    // Lazy fetch in flight, failed, or the gated route returned no abstract.
    // Reopening after a failure refetches (fetchedAbstract stays null).
    return (
      <>
        {row}
        <p className="text-muted-foreground mt-2 text-sm" role="status">
          {fetchFailed
            ? "Couldn't load the abstract."
            : abstractText === ""
              ? "Abstract unavailable."
              : "Loading abstract…"}
        </p>
      </>
    );
  }

  return (
    <>
      {row}
      <div className="mt-2">
        <p
          className={`text-sm leading-relaxed text-foreground/90 ${
            abstractExpanded ? "" : "line-clamp-3"
          }`}
          dangerouslySetInnerHTML={{ __html: sanitizePubmedHtml(abstractText) }}
        />
        <button
          type="button"
          onClick={() => setAbstractExpanded((s) => !s)}
          aria-expanded={abstractExpanded}
          className="mt-1 text-xs text-[var(--color-accent-slate)] hover:underline"
        >
          {abstractExpanded ? "Show less" : "Show more"}
        </button>
      </div>
    </>
  );
}
