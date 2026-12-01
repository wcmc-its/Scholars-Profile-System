/**
 * COI-gap candidate lifecycle reconciliation (pure).
 *
 * The daily `etl:coi-gap` job recomputes a scholar's current gaps (`fresh`) and
 * reconciles them against what's already persisted (`existing`), so that:
 *   - a NEW gap is inserted as status "new";
 *   - a gap the scholar already DISMISSED (disavowed) stays dismissed — never
 *     re-surfaced, even though it's still a gap;
 *   - a gap that has DISAPPEARED (scholar added the disclosure, or the statement
 *     changed) is closed as "resolved";
 *   - a previously-resolved gap that REAPPEARS is reopened to "new".
 *
 * Pure and DB-free so the transition rules are unit-testable; the ETL applies
 * the returned upserts/resolves.
 *
 * Two dashboard fields are decided here too (COI office dashboard, PR 2):
 *   - `opened_at` — stamped when a row becomes "new" (first insert, or a
 *     resolved row reopening). `first_seen_at` keeps its meaning and is never
 *     rewritten. See {@link openedAtFor}.
 *   - `resolved_by_disclosure` — when a row closes as "resolved", whether the
 *     entity now matches one of the scholar's disclosures (the "later disclosed"
 *     outcome) rather than the statement or authorship going away. See
 *     {@link isResolvedByDisclosure}.
 */
import { DEFAULT_NEAR_DISCLOSED, nearestDisclosed, type GapCandidate } from "./pipeline";

export type CandidateStatus = "new" | "acknowledged" | "dismissed" | "resolved";

/** A current gap produced by the pipeline for a scholar (one per pmid+entity). */
export interface FreshGap {
  pmid: string;
  normalizedEntity: string;
  entity: string;
  tier: "High" | "Medium";
  attribution: string;
  entityScore: number;
  category: string;
  sourceSentence: string;
  // --- #1112 per-mention subject attribution, persisted on the candidate row so
  // the review-redesign client can mark self / co-author / unknown without the
  // numeric score or attribution level ever crossing to the client. ---
  /** Grammatical subject of the clause naming this org: "self" | "coauthor" |
   *  "unknown" (never guessed "self"). */
  subjectType: string;
  /** Exact subject token as written ("Dr Altorki", "A Saxena", "SR"), or null
   *  when the subject is unknown. */
  subjectMention: string | null;
  // --- COI office dashboard fields (computed by the pipeline, persisted so the
  // dashboard can roll up by company and show why a suggestion is undisclosed). ---
  /** `canonicalizeSponsor(entity)`, or null when the entity isn't in the
   *  canonical sponsor lookup. The company rollup key. */
  canonicalEntity: string | null;
  /** The scholar's disclosed entity closest to this one, or null when none of
   *  their disclosures scored above zero (or they have none). */
  nearestDisclosedEntity: string | null;
  /** Score of `nearestDisclosedEntity` (0..1), or null alongside it. */
  nearestDisclosedScore: number | null;
}

/** Map one pipeline candidate (already narrowed to High/Medium) to the
 *  persisted FreshGap shape. Pure, so the persistence rules are unit-testable:
 *  `nearestDisclosed` "" / `nearestScore` 0 mean nothing matched → both stored as
 *  null; the score is only kept alongside an entity. */
export function toFreshGap(pmid: string, c: GapCandidate & { tier: "High" | "Medium" }): FreshGap {
  return {
    pmid,
    normalizedEntity: c.normalized,
    entity: c.entity,
    tier: c.tier,
    attribution: c.attribution,
    entityScore: c.entityScore,
    category: c.category,
    sourceSentence: c.sourceSentence,
    // #1112: each row is per (pmid, normalized entity), so it holds the one
    // mention's subject (the highest-tier mention wins the caller's dedup).
    subjectType: c.subjectType,
    subjectMention: c.subjectMention,
    canonicalEntity: c.canonicalEntity,
    nearestDisclosedEntity: c.nearestDisclosed || null,
    nearestDisclosedScore: c.nearestDisclosed ? c.nearestScore : null,
  };
}

/** The minimal persisted shape needed to decide a transition. */
export interface ExistingGap {
  pmid: string;
  normalizedEntity: string;
  status: CandidateStatus;
  /** Raw entity as stored; used to decide the resolution cause. Falls back to
   *  `normalizedEntity` when absent. */
  entity?: string;
}

export interface ReconcileUpsert extends FreshGap {
  /** Status to write (insert or update). */
  status: CandidateStatus;
  /** True when no row exists yet for this (pmid, entity). */
  isNew: boolean;
  /** True when an existing "resolved" row reappeared and is reopened to "new". */
  reopened: boolean;
}

export interface ReconcileResolve {
  pmid: string;
  normalizedEntity: string;
  /** True when the entity now matches one of the scholar's disclosures at the
   *  near-disclosed threshold (the gap closed because they disclosed it); false
   *  when it closed for another reason (statement / authorship gone), or when no
   *  disclosure context was passed. */
  resolvedByDisclosure: boolean;
}

export interface ReconcileResult {
  /** Fresh gaps to insert or update. */
  upserts: ReconcileUpsert[];
  /** Existing (new/acknowledged) gaps no longer present → close as "resolved". */
  resolve: ReconcileResolve[];
}

/** The scholar's current disclosed set, for deciding why a gap resolved. */
export interface DisclosureContext {
  /** Disclosed Self entities, the same list the pipeline matched against. */
  disclosed: ReadonlyArray<string>;
  /** The canonicalizer the pipeline used (e.g. `canonicalizeSponsor`). */
  canonicalize?: (s: string) => string | null;
  /** Defaults to the pipeline's `DEFAULT_NEAR_DISCLOSED`. */
  nearDisclosedThreshold?: number;
}

/**
 * Resolution cause: true iff `entity` now matches one of the scholar's
 * disclosures at the near-disclosed threshold — the same test (fuzzy score, or
 * equal canonical names) that suppresses a candidate in `analyzeStatement`.
 */
export function isResolvedByDisclosure(entity: string, ctx: DisclosureContext): boolean {
  if (!entity || ctx.disclosed.length === 0) return false;
  const threshold = ctx.nearDisclosedThreshold ?? DEFAULT_NEAR_DISCLOSED;
  return nearestDisclosed(entity, ctx.disclosed, ctx.canonicalize).score >= threshold;
}

/**
 * `opened_at` for an upsert: `now` when the row becomes "new" — a first insert
 * or a resolved row reopening — else undefined (leave the stored value alone).
 * A row that stays new/acknowledged/dismissed keeps its original open time.
 */
export function openedAtFor(u: Pick<ReconcileUpsert, "status" | "isNew" | "reopened">, now: Date): Date | undefined {
  return u.status === "new" && (u.isNew || u.reopened) ? now : undefined;
}

const keyOf = (g: { pmid: string; normalizedEntity: string }) => `${g.pmid}::${g.normalizedEntity}`;

export function reconcileCandidates(
  existing: ExistingGap[],
  fresh: FreshGap[],
  disclosure?: DisclosureContext,
): ReconcileResult {
  const existingByKey = new Map(existing.map((e) => [keyOf(e), e]));
  const freshKeys = new Set(fresh.map(keyOf));

  const upserts: ReconcileUpsert[] = fresh.map((f) => {
    const prev = existingByKey.get(keyOf(f));
    let status: CandidateStatus;
    if (!prev) status = "new"; // brand-new gap
    else if (prev.status === "dismissed") status = "dismissed"; // disavowed — keep, never re-nag
    else if (prev.status === "resolved") status = "new"; // reappeared after being closed → reopen
    else status = prev.status; // "new" or "acknowledged" → preserve the scholar's state
    return { ...f, status, isNew: !prev, reopened: prev?.status === "resolved" };
  });

  const resolve: ReconcileResolve[] = [];
  for (const e of existing) {
    if (freshKeys.has(keyOf(e))) continue; // still a gap
    // No longer surfaced. Close only scholar-actionable states; leave dismissed
    // (stays disavowed) and already-resolved untouched.
    if (e.status === "new" || e.status === "acknowledged") {
      resolve.push({
        pmid: e.pmid,
        normalizedEntity: e.normalizedEntity,
        resolvedByDisclosure: disclosure ? isResolvedByDisclosure(e.entity ?? e.normalizedEntity, disclosure) : false,
      });
    }
  }

  return { upserts, resolve };
}
