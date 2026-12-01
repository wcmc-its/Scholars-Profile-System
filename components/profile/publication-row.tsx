"use client";

import { AuthorChipRow } from "@/components/publication/author-chip-row";
import { pubTitleProps } from "@/components/publication/pub-html";
import { PublicationMeta } from "@/components/publication/publication-meta";
import { usePublicationModal } from "@/components/publication/publication-modal";
import {
  AuthorPositionBadge,
  deriveAuthorPositionRole,
} from "@/components/profile/author-position-badge";
import { Landmark } from "lucide-react";
import type { ReactNode } from "react";
import { authorityBadgeLabel, plural } from "@/lib/citations/policy-rollup";
import type { ProfileRowPublication } from "@/lib/profile/client-publication";
import { sanitizePubTitle } from "@/lib/utils";

/** OpenAlex-lane publication types (accepted from the AAR openalex queue) that
 *  get a type label on the row, since the venue line alone doesn't say the work
 *  isn't a peer-reviewed article. Every other type renders no label. */
const PUBLICATION_TYPE_LABELS: Readonly<Record<string, string>> = {
  "conference-abstract": "Conference abstract",
  // Proceedings venues (e.g. a lecture-notes series) read like journals without it.
  "conference-paper": "Conference paper",
  preprint: "Preprint",
  // Books, in each source's vocabulary (Crossref / OpenAlex lowercase, Scopus
  // subtypeDescription). Without a label a book reads as an article in a
  // journal named after its publisher.
  book: "Book",
  "edited-book": "Book",
  monograph: "Book",
  "reference-book": "Book",
  Book: "Book",
  "book-chapter": "Book chapter",
  "Book Chapter": "Book chapter",
};

/** A whole book: its venue line is the publisher, not a journal, so it is not italicized. */
export function isWholeBook(publicationType: string | null | undefined): boolean {
  return publicationTypeLabel(publicationType) === "Book";
}

export function publicationTypeLabel(publicationType: string | null | undefined): string | null {
  return publicationType ? (PUBLICATION_TYPE_LABELS[publicationType] ?? null) : null;
}

/**
 * Render a single profile publication row. Client component because the
 * title is a modal trigger (#288 PR-B). The embedded `<AuthorChipRow>`
 * already brought its own client interactivity (tooltip); the row chrome
 * is otherwise structural.
 *
 * Title click opens the publication detail modal in place of the previous
 * `<a href={pubmedUrl}>` navigation. PubMed is still reachable via the
 * PMID link in the meta row and inside the modal itself, so users who
 * want the upstream record still have a one-click path.
 */
export function PublicationRow({
  pub,
  compact = false,
  currentProfileCwid,
}: {
  pub: ProfileRowPublication;
  compact?: boolean;
  /** The cwid of the scholar whose profile this row is rendered on. Drives
   *  PersonPopover's self-hover guard and co-author surface routing (#242). */
  currentProfileCwid?: string;
}) {
  // Role derivation lives in `author-position-badge.tsx` so the Position
  // filter (#72) and the per-row badge agree. Co-first / co-last detection
  // (#18) compares the full WCM author list against authorship flags.
  const role = deriveAuthorPositionRole(pub.authorship, pub.wcmAuthors);
  const typeLabel = publicationTypeLabel(pub.publicationType);
  const titleHtml = sanitizePubTitle(pub.title);
  const { open } = usePublicationModal();
  const policy = pub.policy;
  const openPolicy = () => open(pub.pmid, { section: "policy" });
  // Role describes the scholar's part in the paper, not its reach, so it sits
  // on the journal line rather than among the counts.
  const roleBadges =
    role || typeLabel ? (
      <span className="inline-flex flex-wrap items-center gap-1.5">
        {typeLabel ? (
          <span className="author-position-badge bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
            {typeLabel}
          </span>
        ) : null}
        <AuthorPositionBadge role={role} />
      </span>
    ) : null;
  return (
    <div>
      <div
        className={
          compact
            ? "text-base font-medium leading-snug"
            : "text-base font-semibold leading-snug"
        }
      >
        <button
          type="button"
          onClick={() => open(pub.pmid)}
          aria-haspopup="dialog"
          {...pubTitleProps(
            titleHtml,
            "text-left hover:text-[var(--color-accent-slate)] hover:underline",
          )}
        />
      </div>
      {pub.journal || pub.year || roleBadges ? (
        <div className="mt-1 text-sm leading-snug text-zinc-700 dark:text-zinc-300">
          {pub.journal ? (
            <em
              className={isWholeBook(pub.publicationType) ? "not-italic" : "italic"}
              dangerouslySetInnerHTML={{ __html: sanitizePubTitle(pub.journal) }}
            />
          ) : null}
          {pub.year ? `${pub.journal ? " · " : ""}${pub.year}` : ""}
          {roleBadges ? <span className="ml-2 inline-flex align-middle">{roleBadges}</span> : null}
        </div>
      ) : null}
      <AuthorChipRow
        authors={pub.wcmAuthors}
        pmid={pub.pmid}
        currentProfileCwid={currentProfileCwid}
      />
      <CitedInLine
        citationCount={pub.citationCount}
        authority={policy?.authority ?? []}
        guidelines={policy?.guidelines ?? 0}
        reviews={policy?.reviews ?? 0}
        trials={policy?.trials ?? 0}
        onOpen={openPolicy}
      />
      <PublicationMeta
        plainIds
        pmid={pub.pmid}
        pmcid={pub.pmcid}
        doi={pub.doi}
        ecommonsLink={pub.ecommonsLink}
        lazyAbstract={pub.hasAbstract}
      />
    </div>
  );
}

const BADGE = "inline-flex min-h-6 items-center gap-[5px] whitespace-nowrap rounded-full border px-2.5 text-xs font-medium";

/**
 * Who cites the paper, by weight: "Cited in [WHO] [guidelines] · 1 systematic
 * review · 202 citations". Badges are health authorities and clinical
 * guidelines; registered trials (less the authors' own) then reviews are plain text; the citation count closes the line and
 * is the whole line when nothing ranked cites the paper. Citations (Scopus)
 * and reviews (iCite) come from different sources; a review citing the paper
 * is a citation, so the count never shows fewer than the reviews.
 */
export function CitedInLine({
  citationCount,
  authority,
  guidelines,
  reviews,
  trials = 0,
  onOpen,
}: {
  citationCount: number | null | undefined;
  authority: Array<{ body: string; count: number }>;
  guidelines: number;
  reviews: number;
  trials?: number;
  onOpen: () => void;
}) {
  const citations = Math.max(citationCount ?? 0, reviews);
  const badges = [
    ...authority.map((a) => {
      const label = authorityBadgeLabel(a.body, a.count);
      return (
        <button
          key={a.body}
          type="button"
          onClick={onOpen}
          aria-haspopup="dialog"
          aria-label={`Cited in ${label}`}
          className={`${BADGE} border-[var(--color-accent-slate)] bg-[#ecf1f6] font-semibold text-[#274158] hover:bg-[#d5e0ec]`}
        >
          <Landmark className="size-3" strokeWidth={2} aria-hidden="true" />
          {label}
        </button>
      );
    }),
    ...(guidelines > 0
      ? [
          <button
            key="guidelines"
            type="button"
            onClick={onOpen}
            aria-haspopup="dialog"
            aria-label={`Cited in ${plural(guidelines, "clinical guideline", "clinical guidelines")}`}
            className={`${BADGE} border-[#d5e0ec] bg-[#ecf1f6] text-[#274158] hover:border-[var(--color-accent-slate)]`}
          >
            {plural(guidelines, "clinical guideline", "clinical guidelines")}
          </button>,
        ]
      : []),
  ];
  const parts: ReactNode[] = [];
  if (badges.length > 0) parts.push(<span key="badges" className="inline-flex flex-wrap items-center gap-1.5">{badges}</span>);
  if (trials > 0) parts.push(<span key="trials">{plural(trials, "clinical trial", "clinical trials")}</span>);
  if (reviews > 0) parts.push(<span key="reviews">{plural(reviews, "systematic review", "systematic reviews")}</span>);
  if (citations > 0)
    parts.push(
      <span key="cite" className="font-medium text-zinc-700 dark:text-zinc-300">
        {plural(citations, "citation", "citations")}
      </span>,
    );
  if (parts.length === 0) return null;
  const lead = badges.length > 0 || trials > 0 || reviews > 0;
  return (
    <div data-testid="cited-in-line" className="text-muted-foreground mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
      {lead ? <span>Cited in</span> : null}
      {parts.flatMap((p, i) =>
        i === 0
          ? [p]
          : [
              <span key={`sep-${i}`} aria-hidden="true" className="text-muted-foreground/60">
                ·
              </span>,
              p,
            ],
      )}
    </div>
  );
}
