/**
 * `/api/edit/matcha` — rank WCM researchers against a pasted sponsor
 * description, on topical fit alone: inbound commercial interest arrives as an
 * email or a call rather than a scrapeable URL, so it gets its own thin surface
 * instead of the Funding matcher's URL intake and its stage/ESI axes.
 *
 * POST `{ description }` → `MatchaResponse` (`lib/api/sponsor-match-contract.ts`):
 * `{ ok, concepts, candidates }`. One engine call.
 *
 * GET — the retained searches, newest first. SCOPED: a superuser sees every officer's; everyone
 * else sees only their own (see the handler).
 * DELETE `{ submissionId }` — erase one. SCOPED IDENTICALLY to GET: a superuser may erase any
 * row, everyone else only their own (#1776).
 *
 * THE SEARCH IS NOW RETAINED (#6d), REVERSING THIS ROUTE'S ORIGINAL POSTURE. It was built to
 * persist nothing — "the pasted text is a query, never persisted" — because sponsor
 * descriptions were held to be commercially sensitive. That rule had no policy behind it: the
 * claim existed in one code comment and nowhere else, while this same app already stores
 * funder prose (`Opportunity.synopsis`) and already ships every paste to Bedrock and
 * OpenSearch. The line was assumed, not drawn.
 *
 * It is now drawn the other way, deliberately: `SponsorMatchSubmission` keeps the paste IN
 * FULL, because real sponsor text is the one thing the matcher cannot be tuned without (a gold
 * set we wrote ourselves can only contain what we thought to ask for — see the iteration
 * handoff §0). The officer is TOLD their searches are kept and why, and can DELETE any of them.
 *
 * THE PASTE IS STILL NOT A CACHE KEY, AND THE CACHE STILL HOLDS NO PASTE TEXT (#6c) — and now
 * for a sharper reason than privacy-in-general: DELETE MUST ACTUALLY DELETE. If the result
 * cache held the sponsor's words, erasing a submission would leave them resident in RAM on
 * every task that had served it, and the delete button would be a lie. So:
 *
 *   1. The KEY is a SHA-256 of the engine's input, never the text itself.
 *   2. The VALUE is `{ concepts, candidates }` ONLY. `preferences` is NOT cached:
 *      `MatchaPreference.evidence` is a verbatim ±40-character slice of the paste
 *      (`sponsor-preferences.ts`). It is recomputed per request, which is free —
 *      `extractMatchaPreferences` is a pure synchronous function, not the expensive call.
 *
 * The engine is part of the key — spine and bespoke answer the same paste differently.
 *
 * THE ANSWER IS NOW PERSISTED TOO (`SponsorMatchSubmission.result`), because the in-RAM cache
 * could not do the one thing officers actually wanted from it: replay a saved search later.
 * That Map is per task (prod runs 2+, no stickiness), fresh for 5 minutes, gone at 30, and
 * emptied by every deploy — so a "Northlake" replayed from Recent the next day was always a
 * full cold run: Sonnet extraction + eight OpenSearch searches, ~13-15 s, one Bedrock call.
 * The paste is already retained in full, so storing its answer beside it changes nothing
 * about what DELETE must erase — the row goes, the answer goes with it.
 *
 * Lookup: newest row with THIS request's full cache key (`resultKey`), served with `asOf` so
 * the console can label it and offer Re-run. `fresh: true` (the Re-run button) skips the
 * lookup, runs the engine, and writes a newer row — so an explicit re-run always wins.
 * `preferences` is still recomputed per request (pure, and verbatim paste slices).
 *
 * ponytail: no expiry. A stored answer predates the nightly People-index rebuild by design;
 * it is labelled with its date and one click away from fresh. Add a max-age if a stale
 * ranking ever misleads someone who did not read the label.
 *
 * THE RESPONSE IS DECOMPOSED, NOT SCALAR. `concepts[]` carries each merged concept's
 * editable `centrality` and fixed `weightFactor`; `candidates[].contributions[]` carries every
 * (concept, rank) pair the fusion summed. The console re-ranks LIVE in the browser from
 * those inputs (`rerankCandidates`), so moving a slider costs zero round-trips. See the
 * contract module for the invariant and why it matters.
 *
 * NOTE there is deliberately no `concepts` request field. PR #1673 accepted a
 * client-supplied concept override and re-retrieved + re-fused on every slider drag —
 * seconds per drag, and exactly the "re-query on every drag" degradation the contract
 * rejects. Removing it also removes a client-controlled trust boundary; nothing on the
 * request side needs sanitizing now beyond `description` and `engine`.
 *
 * Engine selection (`MATCHA_SPINE`, a dark sub-flag of `MATCHA`):
 * flag OFF ⇒ always the bespoke `rankResearchersForDescription` (one BM25 round-trip over
 * the whole paste), and any `engine` field is ignored. Flag ON ⇒ the searchPeople per-term
 * spine is the default, and an optional body `engine: "spine" | "bespoke"` forces either so
 * both can be captured on the SAME deploy for the offline bake-off. An unrecognized
 * `engine` (flag on) → 400.
 *
 * BOTH engines answer in the contract shape, so the console has one response type. The
 * bespoke engine does no concept decomposition, so it returns `concepts: []` and
 * `contributions: []` — the rail hides itself and the client re-rank is a no-op, which is
 * the honest rendering of an engine that has no per-concept signal to edit. It does supply
 * `measures` + `evidence`, which the spine cannot.
 *
 * Authorization mirrors the surface this lives on (`/edit/matcha`): superuser OR
 * development role OR observer, with a denial log. 404 while `MATCHA` is off — the
 * dark-ship posture. Observers are the one deliberate exception to their read-only
 * rule (decided 2026-10-22): a Matcha run writes only the observer's own retained
 * search, and DELETE erases only their own. The write session has the observer flag
 * stripped (`readEditRequest`), so POST/DELETE re-check it via `canUseMatchaForWrite`.
 */
import { createHash } from "node:crypto";

import { NextResponse, type NextRequest } from "next/server";

import { cachedReasonAgg } from "@/lib/api/reason-agg-cache";
import type {
  CulledConcept,
  MatchaCandidate,
  MatchaConcept,
  MatchaEmergingWork,
} from "@/lib/api/matcha-contract";
import {
  askTitleFrom,
  sanitizeIncludeTerms,
  stripOrgPrefix,
  TITLE_ORG_JOIN,
} from "@/lib/api/matcha-contract";
import {
  isMatchaEnabled,
  isMatchaSpineEnabled,
  normalizeDescription,
  rankResearchersForDescription,
  type MatchaRankedScholar,
} from "@/lib/api/matcha";
import {
  buildEmergingWork,
  EMERGING_WINDOW_DAYS,
  type EmergingWorkRow,
} from "@/lib/api/matcha-emerging";
import { rankResearchersForDescriptionSpine } from "@/lib/api/matcha-spine-run";
import {
  rankGrantsForDescriptionSpine,
  type GrantSpineResult,
} from "@/lib/api/matcha-grants-spine";
import { extractMatchaPreferences } from "@/lib/api/matcha-preferences";
import { getEffectiveEditSession } from "@/lib/auth/effective-identity";
import type { EditSession } from "@/lib/auth/superuser";
import { loadStoredResult, matchaSubmissionScope } from "@/lib/api/matcha-brief";
import { db } from "@/lib/db";
import { logEditDenial } from "@/lib/edit/authz";
import {
  canUseGrantMatchaForWrite,
  canUseMatchaForWrite,
  withMatchaVerdicts,
} from "@/lib/edit/matcha-access";
import {
  briefStyle,
  canOpenMatcha,
  DEFAULT_MATCHA_PURPOSE,
  isMatchaPurpose,
  isMatchaPurposesEnabled,
  matchaPurposesFor,
  toMatchaPurpose,
  type MatchaPurpose,
} from "@/lib/edit/matcha-purposes";
import { isGrantMatchaEnabled } from "@/lib/edit/grant-recs";
import { editError, editOk, logEditFailure, readEditRequest } from "@/lib/edit/request";
import { identityImageEndpoint } from "@/lib/headshot";
import { resolveMeshDescriptor } from "@/lib/api/search-taxonomy";

const PATH = "/api/edit/matcha";

/** The list is a working memory, not an archive to page through. Newest first, one row per
 *  DISTINCT paste (see GET). */
const SUBMISSION_LIST_MAX = 100;

/** Rows scanned to fill those 100 distinct pastes. The table keeps every RUN, so the newest
 *  100 rows can be far fewer than 100 pastes — a paste re-run four times in a row (which is
 *  what staging actually looks like) burns four rows to yield one.
 *
 *  ponytail: a 5x window and a JS dedup, not a SQL GROUP BY. The ceiling is explicit — a single
 *  paste re-run >500 times consecutively could push an older paste off the list — and at that
 *  point the officer has bigger problems than a truncated history. Group in SQL if it bites. */
const SUBMISSION_SCAN_MAX = SUBMISSION_LIST_MAX * 5;

export const dynamic = "force-dynamic";

/**
 * Cache key for a submission: `sponsor:<engine>:<sha256 of the engine's input>`.
 *
 * Hashed, not stored — see the module doc.
 *
 * THE KEY HASHES `normalizeDescription(description)`, NOT THE RAW PASTE, and that is load-
 * bearing rather than tidy: `normalizeDescription` is what BOTH engines actually consume, and
 * it truncates at MAX_DESCRIPTION_CHARS while preserving newlines. Hash anything else and the
 * key stops being a function of the engine's input — two pastes that normalise to the same
 * 3,000 characters but differ in their (discarded) tail would collide, and two pastes that
 * differ only in line wrapping would produce DIFFERENT engine inputs (different content
 * survives the truncation) under the SAME key. Keying on the exact string the engine reads
 * makes "same key ⇒ same answer" true by construction instead of by argument.
 *
 * Case is preserved, because `normalizeDescription` preserves it and the extractor is an LLM:
 * "CF" and "cf" are not reliably the same token to it.
 *
 * ponytail: reuses `cachedReasonAgg` — a bounded Map + TTL + inflight-dedup + FIFO eviction
 * that is generic in its value type; only its NAME is reason-agg specific (a rename would
 * churn six call sites in the search hot path, so it is left for a janitorial PR). Its
 * 30-minute ceiling bounds what THIS layer can serve stale; the persisted answer on the
 * retention row has no such bound and is instead labelled `asOf` with Re-run one click away
 * (module doc). The RAM layer is per-task and prod runs 2-6 tasks with no ALB stickiness, so
 * its hit rate is ~1/N — it now mostly dedups in-flight duplicates and same-minute re-submits;
 * the cross-task, cross-day hit is the persisted row.
 */
function sponsorInputHash(engineInput: string): string {
  return createHash("sha256").update(engineInput, "utf8").digest("hex");
}

/**
 * Version of the stored result's SHAPE. Bump it whenever a change adds or alters a field the
 * console reads off a candidate (e.g. a new `measures` field). Persisted answers never
 * expire, so without a bump every saved search keeps replaying the old shape: the new field
 * is silently absent until an officer happens to click Re-run. A bump makes each saved
 * search miss once, run fresh, and persist under the new key.
 *
 * v2: `measures.researcherType` / `researchAward` (#3235).
 * v3: `researchAward` is `{ label, endYear }`, not `{ mechanism, endYear }`, plus
 *     `measures.labPubs5y` / `clinicalPubs5y` and the any-sponsor type rule (#3239).
 * v4: `requester` (who is asking) beside a focus-only, sentence-case `titleSummary`.
 * v5: researcher archetypes, plus `measures.researchKinds` / `isPhysician`.
 */
const MATCHA_RESULT_VERSION = 5;

/** The cache key. Shares its digest with `SponsorMatchSubmission.descriptionHash`, so a
 *  retained row and the cached result for that same search are joinable on one value. */
function sponsorCacheKey(inputHash: string, engine: "spine" | "bespoke"): string {
  return `sponsor:${engine}:v${MATCHA_RESULT_VERSION}:${inputHash}`;
}

/** What is safe to memoise: the expensive, derived half of the answer. NOT `preferences` —
 *  those carry verbatim paste quotes. See the module doc. */
type MatchaEngineResult = {
  concepts: MatchaConcept[];
  candidates: MatchaCandidate[];
  /** The spine's LLM-written search title (absent for the bespoke engine, which has no
   *  extraction). Cached with the rest of the result; prefers over a concept-list title. */
  titleSummary?: string;
  /** The extractor's asking organization, from the same call. Cached with the rest; the
   *  officer's correction lives in `SponsorMatchSubmission.requesterOverride`, not here. */
  requester?: string;
  /** #1780 Phase 2 — the culled tail for the include chips. Cached with the result (it is a
   *  function of description + include, which is exactly the cache key). Absent on bespoke. */
  culled?: CulledConcept[];
  /** The spine answered from its dictionary fallback because the LLM extraction came back empty
   *  (see `SpineRankResult.degraded`). Such a run can still have candidates, so it passes the
   *  in-RAM cache's empty check — but it must never be PERSISTED, or a ten-second Bedrock blip
   *  becomes the stored answer for every later replay. */
  degraded?: true;
};

/**
 * NEVER CACHE AN EMPTY RESULT — the difference between a memo and a stuck failure.
 *
 * `extractMatchaConcepts` does not throw when Bedrock throttles, times out, or returns
 * malformed JSON: it logs and returns `[]` (a deliberate fail-soft). The spine then falls back
 * to the v1 dictionary extractor, which is documented to find nothing on real prose, and
 * RESOLVES with `{ concepts: [], candidates: [] }`. A resolved value is a cacheable value — so
 * a ten-second Bedrock blip would be frozen into the cache, and the officer's instinctive
 * re-submit would be served that same empty answer instantly, without ever retrying Bedrock,
 * until the entry aged out. The cache would have converted a transient, self-healing outage
 * into a sticky one, and invisibly: an instant empty result is indistinguishable from "this
 * paste genuinely matches nobody".
 *
 * A zero-candidate result is therefore treated as degraded and left uncached, so the next
 * submit re-runs the engine — exactly the behaviour that existed before this cache did. The
 * cost of being wrong (a genuinely unmatchable paste re-runs the engine) is one wasted call;
 * the cost of the alternative is a matcher that stays broken after the outage has passed.
 */
function isCacheableResult(r: MatchaEngineResult): boolean {
  return r.candidates.length > 0;
}

/**
 * The submitters' display names, resolved AT READ TIME — `cwid → preferredName`, and a cwid is
 * ABSENT from the map when it has no usable name.
 *
 * NOT DENORMALISED ONTO THE ROW ON PURPOSE. A name copied into `SponsorMatchSubmission` at write
 * time goes stale the moment someone changes their preferred name, and duplicates the directory
 * this whole system is already keyed on. `submittedBy` stays the stored identity (the cwid is the
 * FK everything joins on); the name is a courtesy resolved fresh on every read.
 *
 * NOT EVERY SUBMITTER HAS A SCHOLAR ROW — `/edit` is reachable by superusers and developers who
 * are not affiliated scholars — so the miss is the NORMAL case here, not an error. Callers fall
 * back to the cwid. An empty `preferredName` is treated as a MISS rather than a name: the column
 * is NOT NULL, so a blank one is a row that exists carrying nothing, and rendering it produces
 * exactly the empty cell the fallback exists to prevent. Never "" and never "Unknown" — both
 * read as data loss for an actor we can name perfectly well.
 */
async function submitterNames(cwids: string[]): Promise<Map<string, string>> {
  const distinct = Array.from(new Set(cwids));
  if (distinct.length === 0) return new Map();
  const scholars = await db.read.scholar.findMany({
    where: { cwid: { in: distinct } },
    select: { cwid: true, preferredName: true },
  });
  const byCwid = new Map<string, string>();
  for (const s of scholars) {
    if (s.preferredName && s.preferredName.trim().length > 0) byCwid.set(s.cwid, s.preferredName);
  }
  return byCwid;
}

/** Bespoke engine → the wire contract. It has no concept decomposition, so
 *  `contributions` is empty (nothing to re-rank over client-side — see the module doc).
 *  It DOES carry the signals the spine's headless shape cannot: a career stage, the
 *  matched topics with real pub counts, and the scored top papers. */
function bespokeToCandidate(r: MatchaRankedScholar): MatchaCandidate {
  return {
    cwid: r.cwid,
    name: r.preferredName ?? r.slug,
    profileSlug: r.slug,
    title: r.title ?? null,
    department: r.department ?? null,
    fusedScore: r.defaultScore,
    contributions: [],
    technologyCount: r.technologyCount ?? 0,
    identityImageEndpoint: identityImageEndpoint(r.cwid),
    measures: {
      careerStage: r.careerStage,
      isClinician: r.isClinician,
      roleCategory: r.roleCategory,
    },
    evidence: {
      topics: r.matchedTopics.map((t) => ({ label: t.label, pubCount: t.pubCount })),
      papers: r.topPapers.map((p) => ({
        pmid: p.pmid,
        title: p.title,
        year: p.year,
        journal: p.journal,
        relevance: p.relevance,
      })),
    },
  };
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  if (!isMatchaEnabled()) return new NextResponse(null, { status: 404 });
  const req = await readEditRequest(request);
  if (!req.ok) return req.response;
  const { session, realCwid, body } = req.ctx;

  if (!(await canUseMatchaForWrite(session))) {
    logEditDenial({
      actorCwid: realCwid,
      targetCwid: "sponsor-match",
      path: PATH,
      reason: "not_developer_post",
    });
    return editError(403, "not_developer_post");
  }

  const { description } = body;
  if (typeof description !== "string" || description.trim().length === 0) {
    return editError(400, "invalid_description", "description");
  }
  // The purpose the search is run for. Absent = a client from before purposes (stored as NULL,
  // read as Industry), so it is checked as Industry: External Affairs, which has no Industry,
  // cannot reach it by leaving the purpose out. One the session may not use is refused, never
  // silently swapped.
  const purposeAccess = matchaPurposesFor(await withMatchaVerdicts(session), isMatchaPurposesEnabled());
  const asked = body.purpose ?? DEFAULT_MATCHA_PURPOSE;
  if (!(isMatchaPurpose(asked) && purposeAccess.available.includes(asked))) {
    return editError(400, "invalid_purpose", "purpose");
  }
  const purpose: MatchaPurpose | null = body.purpose === undefined ? null : asked;

  // Grant Matcha (increment 2) — target the funding-OPPORTUNITIES corpus instead of people. Dark
  // behind GRANT_MATCHA. Fully isolated from the people path below: its own cache namespace, its own
  // hydration, and NO retention row / preferences (those are people-ask concerns). The grant spine
  // reuses Matcha's extract→cluster→fuse over `scholars-opportunities` (see matcha-grants-spine.ts).
  // Grant Matcha and eligibility signals are refused to a Communications-only sign-in.
  const grantsAsked = body.target === "grants" || body.eligibilitySignals === true;
  if (grantsAsked && !(await canUseGrantMatchaForWrite(session))) {
    logEditDenial({
      actorCwid: realCwid,
      targetCwid: "sponsor-match",
      path: PATH,
      reason: "not_grant_matcha_post",
    });
    return editError(403, "not_grant_matcha_post", "target");
  }
  if (body.target === "grants") {
    if (!isGrantMatchaEnabled()) return editError(400, "grant_matcha_disabled", "target");
    try {
      // Own cache namespace (`grant:<hash>`) so a grant ask can never serve a people result for the
      // same paste. Hashes the NORMALIZED paste, never the raw text — same #6c invariant as the
      // people key; the cache value holds `{ concepts, candidates }` only, no paste text.
      const grantKey = `grant:${sponsorInputHash(normalizeDescription(description))}`;
      const { concepts, candidates, titleSummary, requester, culled } =
        await cachedReasonAgg<GrantSpineResult>(
          grantKey,
          () => rankGrantsForDescriptionSpine(description),
          // Don't cache a fail-soft empty (a Bedrock/OpenSearch blip): only memoise a real hit.
          (r) => r.candidates.length > 0,
        );
      const ask = askTitleFrom(concepts, [], titleSummary, requester);
      return editOk({
        target: "grants",
        concepts,
        candidates,
        ask,
        titleSummary,
        requester,
        culled,
      });
    } catch (err) {
      logEditFailure(`${PATH}#grants`, err);
      return editError(500, "match_unavailable");
    }
  }

  // #1780 Phase 2 — the culled terms the officer clicked to add back. Sanitized HERE at the trust
  // boundary (see `sanitizeIncludeTerms`): term strings only, no scoring override — the spine
  // re-derives each term's kind/centrality from its own fresh extraction. Sorted for a stable key.
  const include = sanitizeIncludeTerms(body.include);

  // Engine selection. Flag OFF ⇒ bespoke, `engine` ignored. Flag ON ⇒ spine by default;
  // `engine` may force either for the same-deploy bake-off.
  let useSpine = false;
  if (isMatchaSpineEnabled()) {
    const { engine } = body;
    if (engine !== undefined && engine !== "spine" && engine !== "bespoke") {
      return editError(400, "invalid_engine", "engine");
    }
    useSpine = engine !== "bespoke";
  }

  try {
    // #1654 — the sponsor's non-topical asks. Deterministic, engine-independent, and NOT
    // applied to the order shipped here: the response carries the preferences and the
    // `measures` they read, and the CONSOLE applies the boost live (contract invariant — the
    // UI owns the predicate, and the officer can deselect a preference the extractor got
    // wrong). Shipping a pre-nudged order would freeze that decision on the server.
    const preferences = extractMatchaPreferences(description);

    const engine = useSpine ? "spine" : "bespoke";
    // The retention dedup key stays the PURE paste hash (two officers running the same paste is the
    // fact the archive surfaces — regardless of what either added).
    // Grant Matcha (§3) — the grant-matcha surface asks for eligibility signals, and ONLY when
    // GRANT_MATCHA is on: the flag is the real boundary, never the client's word. Off ⇒ the spine
    // hydrates no grants and the response is byte-identical to `/edit/matcha`.
    const wantSignals = body.eligibilitySignals === true && isGrantMatchaEnabled();

    const engineInputHash = sponsorInputHash(normalizeDescription(description));
    const baseCacheKey = sponsorCacheKey(engineInputHash, engine);
    // The CACHE key gives the include set its OWN namespace (`…:inc:<hash>`), STRUCTURALLY distinct
    // from the base key — so no base paste can ever collide with an include search (even one whose
    // text is itself a JSON tuple), and each distinct add re-runs the engine and memoises separately.
    // `:elig` is the SAME move for the eligibility payload: a grant-matcha response carries
    // `measures.esiEligible`, so it must never share a cache entry with the plain matcha response
    // for the same paste (that collision would leak signals into `/edit/matcha` or hide them here).
    const cacheKey =
      (include.length > 0
        ? `${baseCacheKey}:inc:${sponsorInputHash(JSON.stringify(include))}`
        : baseCacheKey) + (wantSignals ? ":elig" : "");
    // The persisted answer for this exact key, unless the officer asked for a fresh run. Read
    // fail-soft: a replica blip means a cold run, which is exactly yesterday's behaviour.
    const stored =
      body.fresh === true
        ? null
        : // Sort on narrow columns, then fetch the JSON by id: selecting `result` in the ORDER BY
          // query makes MySQL sort the multi-MB rows and fail with 1038 "Out of sort memory"
          // (as `loadStoredResult`).
          await db.read.sponsorMatchSubmission
            .findFirst({
              where: { descriptionHash: engineInputHash, resultKey: cacheKey, deletedAt: null },
              orderBy: { createdAt: "desc" },
              select: { id: true },
            })
            .then((hit) =>
              hit
                ? db.read.sponsorMatchSubmission.findUnique({
                    where: { id: hit.id, deletedAt: null },
                    select: { result: true, createdAt: true },
                  })
                : null,
            )
            .catch((err: unknown) => {
              logEditFailure(`${PATH}#stored`, err);
              return null;
            });
    const storedResult = (stored?.result ?? null) as MatchaEngineResult | null;

    const { concepts, candidates, titleSummary, requester, culled, degraded } =
      storedResult ??
      (await cachedReasonAgg<MatchaEngineResult>(
        cacheKey,
        async () => {
          if (useSpine)
            return rankResearchersForDescriptionSpine(description, {
              include,
              // Spread, not `eligibilitySignals: wantSignals` — the plain `/edit/matcha` call must
              // stay byte-identical down to the OPTIONS OBJECT, not merely behave identically.
              ...(wantSignals ? { eligibilitySignals: true } : {}),
            });
          const researchers = await rankResearchersForDescription(description);
          return { concepts: [], candidates: researchers.map(bespokeToCandidate) };
        },
        isCacheableResult,
      ));
    // Persist the answer only when the engine ran, produced a cacheable result, AND was not the
    // dictionary fallback — the in-RAM cache's "never memoise an empty" rule plus its missing
    // half: a Bedrock blip can also produce a NON-empty degraded ranking, and with no expiry
    // that would be the stored answer until someone happened to click Re-run. A row written
    // while serving a stored result carries no answer of its own; the older row still holds it.
    const engineResult: MatchaEngineResult = {
      concepts,
      candidates,
      titleSummary,
      requester,
      culled,
    };
    const persist = storedResult === null && isCacheableResult(engineResult) && !degraded;

    // The search's handle. The focus + requester come from the extractor (written in the SAME
    // extraction call, not a second one); `askTitleFrom` composes "{requester} — {focus}", falls
    // back to a derived concept list, then appends the active preference chips. This is the
    // GENERATED title (the model's requester): an officer's requester correction reaches the
    // visible title through `titleOverride`, which PATCH keeps in step with it.
    const ask = askTitleFrom(concepts, preferences, titleSummary, requester);

    // #6d — retain the search. Recorded even on a CACHE HIT: the row is a record of what an
    // officer asked, not of what the engine computed, and two officers running the same paste
    // is exactly the fact the list exists to surface.
    //
    // FAIL-SOFT, and that is the whole design. A retention write must never cost the officer
    // their answer — the ranking is the product, the archive is a by-product. A DB blip logs
    // and is swallowed; the results still ship.
    // A Rename applies to the PASTE, so every new run of it inherits the officer's name for it —
    // otherwise the next replay's fresh row would surface the generated title again in Recent.
    // Scoped to the caller's OWN runs, matching what their PATCH may write: one officer's rename
    // must not spread into a colleague's runs. Fail-soft: a read blip costs the label, never the answer.
    // The officer's requester correction is inherited the same way, read alongside.
    const [titleOverride, requesterOverride] = await Promise.all([
      db.read.sponsorMatchSubmission
        .findFirst({
          where: {
            descriptionHash: engineInputHash,
            titleOverride: { not: null },
            submittedBy: session.cwid,
            deletedAt: null,
          },
          orderBy: { createdAt: "desc" },
          select: { titleOverride: true },
        })
        .then((r) => r?.titleOverride ?? null)
        .catch((err: unknown) => {
          logEditFailure(`${PATH}#titleOverride`, err);
          return null;
        }),
      db.read.sponsorMatchSubmission
        .findFirst({
          where: {
            descriptionHash: engineInputHash,
            requesterOverride: { not: null },
            submittedBy: session.cwid,
            deletedAt: null,
          },
          orderBy: { createdAt: "desc" },
          select: { requesterOverride: true },
        })
        .then((r) => r?.requesterOverride ?? null)
        .catch((err: unknown) => {
          logEditFailure(`${PATH}#requesterOverride`, err);
          return null;
        }),
    ]);
    let submissionId: string | null = null;
    try {
      const created = await db.write.sponsorMatchSubmission.create({
        data: {
          description,
          descriptionHash: engineInputHash,
          title: ask?.title ?? null,
          titleOverride,
          requesterOverride,
          purpose,
          engine,
          candidateCount: candidates.length,
          submittedBy: session.cwid,
          // JSON round-trip drops the `undefined` optionals (titleSummary/culled) Prisma's JSON
          // input type does not accept; it is also exactly what the client would have received.
          ...(persist
            ? { result: JSON.parse(JSON.stringify(engineResult)), resultKey: cacheKey }
            : {}),
        },
        select: { id: true },
      });
      submissionId = created.id;
    } catch (err) {
      logEditFailure(`${PATH}#retain`, err);
    }

    // Emerging work: computed per response (not cached or stored with the run), so a replayed
    // run shows this week's abstracts. Display only. Fail-soft: a read blip costs the panel's
    // emerging lines, never the ranking.
    const emergingWork = await loadEmergingWork(concepts, candidates);

    return editOk({
      concepts: await withSynonyms(concepts),
      candidates: await withoutHiddenTechnologies(candidates),
      emergingWork,
      preferences,
      ask,
      titleSummary,
      requester,
      culled,
      // Matcha briefs + Rename key off this row (null only when the retention write failed).
      submissionId,
      titleOverride,
      requesterOverride,
      // Labelled from the same predicate that skipped the engine — never from the row alone.
      ...(storedResult && stored ? { asOf: stored.createdAt.toISOString() } : {}),
    });
  } catch (err) {
    logEditFailure(PATH, err);
    return editError(500, "match_unavailable");
  }
}

/**
 * GET — the retained searches, newest first, ONE ROW PER PASTE, SCOPED TO THE VIEWER.
 *
 * A SUPERUSER OR DEVELOPER SEES EVERY OFFICER'S; EVERYONE ELSE SEES ONLY THEIR OWN (decided
 * 2026-07-17, developers added 2026-10-27).
 * This list was global, and its doc-comment argued that cross-officer visibility WAS the point:
 * the value over the old localStorage history was learning that a colleague had already run this
 * sponsor. That reasoning held while `/edit` was a handful of developers pasting public sponsor
 * CFPs. It stops holding the moment the audience is department chairs and the paste is EMAIL —
 * chair A pastes a donor thread, chair B opens the drawer and reads it. The de-duplication win
 * was never worth a shared inbox, and it is not what this surface is being opened up for.
 *
 * WIDENED 2026-10-27 to DEVELOPERS too (owner decision): the Development team needs the full
 * history of searches run against the scholar corpus. Observers and every other role still see
 * only their own; `matcha.test.ts` pins both legs.
 *
 * FAIL-CLOSED BY CONSTRUCTION: the ternary's TRUE leg is the privileged one, so an absent or
 * undefined `isSuperuser`/`isDeveloper` degrades to `{ submittedBy: session.cwid }` — own rows — rather than
 * falling through to an unfiltered read. Never invert it.
 *
 * The paste itself rides along, because the officer must be able to read back what was searched
 * (and re-run it). It is the same text they pasted, returned to the same authorised surface.
 *
 * `take: SUBMISSION_SCAN_MAX` is applied AFTER the scope, so a normal user's window is over
 * their own rows and the cap is correspondingly less likely to bite. `scope` ships alongside the
 * rows so the console renders the submitter column against THE SAME VERDICT that scoped the
 * query, rather than re-deriving a second one from the page's session.
 *
 * DEDUPED ON `descriptionHash`, and the two halves of that sentence live in different places.
 * The TABLE keeps every run on purpose — `descriptionHash` is deliberately non-unique, because
 * the same paste re-run after a nightly reindex is a genuinely different search and squashing
 * them would destroy the record of WHEN a result changed (staging has one paste at 438
 * candidates on 7/13 and 430 on 7/14; that delta is the point of retaining rows at all). That
 * record is for MEASUREMENT, and it survives untouched in the DB.
 *
 * The LIST is not measurement. It answers three questions — has a colleague run this sponsor,
 * can I re-run it, can I erase it — and all three are per-PASTE, not per-run. Four identical
 * rows answer them four times and read as a bug, which is exactly how this was reported.
 *
 * ponytail: dedup in JS over a bounded scan window, not `distinct` + `take` — Prisma applies
 * `distinct` in memory AFTER `take` on MySQL, so the two together silently return fewer rows
 * than asked for. The window is the known ceiling: a paste run more than SCAN/LIST times in a
 * row could push an older distinct paste off the end. Raise SCAN, or group in SQL, if that ever
 * bites.
 */
/**
 * The ONE scope predicate for retained searches, shared by GET and DELETE so the two cannot
 * drift apart again (#1776: the read was scoped while DELETE erased any row by id).
 * Superuser or developer ⇒ no filter (everyone's). Anyone else — INCLUDING an observer — ⇒ their own. The
 * TRUE leg is the privileged one so an absent flag fails closed. See GET's doc-comment.
 */
const submissionScope = matchaSubmissionScope;

export async function GET(): Promise<NextResponse> {
  if (!isMatchaEnabled()) return new NextResponse(null, { status: 404 });
  const session = await getEffectiveEditSession();
  if (!session || !canOpenMatcha(await withMatchaVerdicts(session))) {
    return new NextResponse(null, { status: 403 });
  }
  try {
    const rows = await db.read.sponsorMatchSubmission.findMany({
      // Superuser or developer ⇒ everyone's. Anyone else ⇒ their own. Never a hidden search.
      where: { ...submissionScope(session), deletedAt: null },
      orderBy: { createdAt: "desc" },
      take: SUBMISSION_SCAN_MAX,
      select: {
        id: true,
        description: true,
        descriptionHash: true,
        title: true,
        titleOverride: true,
        purpose: true,
        engine: true,
        candidateCount: true,
        submittedBy: true,
        createdAt: true,
      },
    });

    // Rows arrive newest-first, so the FIRST row seen for a hash IS the newest run of that
    // paste — the one whose id the Delete button should carry and whose count is current.
    const newestPerPaste = new Map<string, (typeof rows)[number]>();
    // Recent-searches drawer — how many runs each paste has, and whether the VIEWER ran it at
    // least once (the drawer's Everyone/Mine toggle). Counted over the same scoped scan window
    // the dedup reads, so a normal user's count is their own runs — exactly what their Delete
    // erases — and a superuser's is everyone's, which is what theirs erases. Window-bounded like
    // the list itself (see SUBMISSION_SCAN_MAX).
    const runCountByHash = new Map<string, number>();
    const viewerRanHash = new Set<string>();
    for (const row of rows) {
      if (!newestPerPaste.has(row.descriptionHash)) newestPerPaste.set(row.descriptionHash, row);
      runCountByHash.set(row.descriptionHash, (runCountByHash.get(row.descriptionHash) ?? 0) + 1);
      if (row.submittedBy === session.cwid) viewerRanHash.add(row.descriptionHash);
    }
    // Resolve names over the rows we actually SHIP (≤100 distinct pastes, and in practice a
    // handful of distinct actors), not the 500 scanned.
    const shipped = Array.from(newestPerPaste.values()).slice(0, SUBMISSION_LIST_MAX);
    const nameByCwid = await submitterNames(shipped.map((row) => row.submittedBy));
    // Briefs drafted per request in the style of its purpose, for the home page's list.
    // Fail-soft: a failed count reads as none, it does not take the list down.
    const briefKey = (hash: string, style: string) => `${hash}:${style}`;
    const briefCountByKey = new Map<string, number>(
      await (async () => {
        const g = await db.read.matchaBrief.groupBy({
          by: ["descriptionHash", "style"],
          where: { descriptionHash: { in: shipped.map((row) => row.descriptionHash) } },
          _count: { _all: true },
        });
        return g.map((r) => [briefKey(r.descriptionHash, r.style), r._count._all] as const);
      })().catch((err: unknown) => {
        logEditFailure(`${PATH}#briefCounts`, err);
        return [];
      }),
    );

    // An explicit ALLOWLIST, not a `...rest` omit of `descriptionHash`: the hash is an internal
    // join key the console has no use for, and spreading the row would put every column added to
    // this model in future on the wire by default. Naming the fields makes leaking one a choice.
    const submissions = shipped.map((row) => ({
      id: row.id,
      description: row.description,
      title: row.titleOverride ?? row.title,
      purpose: toMatchaPurpose(row.purpose),
      engine: row.engine,
      candidateCount: row.candidateCount,
      // The label the drawer renders, and the ONLY submitter field on the wire. ALWAYS
      // non-empty: the name, else the cwid. The raw `submittedBy` cwid is selected above (the
      // scope predicate and the name lookup both need it) but is deliberately NOT shipped —
      // nothing renders it now, and an unread identity field on the wire is the invitation to
      // render a cwid at a chair again.
      submittedByName: nameByCwid.get(row.submittedBy) ?? row.submittedBy,
      createdAt: row.createdAt,
      // Derived from the hash server-side; the hash itself never ships.
      runCount: runCountByHash.get(row.descriptionHash) ?? 1,
      mine: viewerRanHash.has(row.descriptionHash),
      briefCount: briefCountByKey.get(briefKey(row.descriptionHash, briefStyle(row.purpose))) ?? 0,
    }));

    // `Recent (N)` counts `submissions`, which is post-scope, post-dedup and post-cap — so N is
    // the number of rows THIS viewer can actually see and open, never a count of a wider set.
    // (`reference_funding_tagged_count_counts_the_or` is the bug this repo already shipped once
    // by counting the pre-filter population.)
    return editOk({ submissions, scope: submissionScope(session) === undefined ? "all" : "own" });
  } catch (err) {
    logEditFailure(`${PATH}#list`, err);
    return editError(500, "submissions_unavailable");
  }
}

/**
 * DELETE `{ submissionId }` — erase a retained search.
 *
 * SCOPED EXACTLY AS GET IS (#1776), via the same `submissionScope`: a superuser or developer may
 * delete any row; everyone else only their own. This was previously open to any
 * officer on the surface, so a user could erase a paste they were not permitted to READ. Erasure
 * on behalf of an absent colleague remains possible through a superuser, who sees and may erase
 * every row. An out-of-scope id answers 404, exactly as a missing one does, so the response does
 * not reveal whether another user's submission exists.
 *
 * The scope bounds BOTH the lookup and the erase: a non-superuser deleting their paste erases
 * their own runs of it, never a colleague's rows that happen to share the same `descriptionHash`.
 *
 * ERASES EVERY RUN OF THAT PASTE, not the one row whose id was clicked — and that is a FIX, not
 * a widening of scope.
 *
 * The console promises, in as many words: "Delete any search to remove its text for good." It
 * was not true. `descriptionHash` is deliberately non-unique (every re-run is its own row), so
 * a paste an officer had run three times had THREE rows carrying the sponsor's prose verbatim,
 * and deleting by `id` erased one of them and left the text sitting in the other two. The
 * doc-comment here previously asserted "nothing of the sponsor's prose survives this call",
 * which was false in the normal case — the paste that has been run more than once.
 *
 * A retention promise that holds only for pastes run exactly once is not a retention promise.
 * The unit of erasure is therefore the PASTE (`descriptionHash`), which is the unit the promise
 * is made about. The id still identifies WHICH paste; it no longer bounds what is erased.
 *
 * The result cache holds no verbatim paste text by construction (see the module doc), so with
 * every row gone, nothing of the sponsor's prose survives this call. Now the sentence is true.
 *
 * ONE EXCEPTION, the feedback study: an enrolled participant's delete hides their runs instead
 * (see the transaction). They are told so at enrollment. The paste's feedback rows are erased
 * with the runs for everyone else.
 */
export async function DELETE(request: NextRequest): Promise<NextResponse> {
  if (!isMatchaEnabled()) return new NextResponse(null, { status: 404 });
  const req = await readEditRequest(request);
  if (!req.ok) return req.response;
  const { session, realCwid, body } = req.ctx;

  if (!(await canUseMatchaForWrite(session))) {
    logEditDenial({
      actorCwid: realCwid,
      targetCwid: "sponsor-match",
      path: PATH,
      reason: "not_developer_delete",
    });
    return editError(403, "not_developer_delete");
  }

  const { submissionId } = body;
  if (typeof submissionId !== "string" || submissionId.length === 0 || submissionId.length > 64) {
    return editError(400, "invalid_submission_id", "submissionId");
  }

  try {
    // The clicked row names the PASTE; every run of it is what gets erased.
    const scope = submissionScope(session);
    const row = await db.read.sponsorMatchSubmission.findUnique({
      where: { id: submissionId, ...scope, deletedAt: null },
      select: { descriptionHash: true },
    });
    // Already gone is the SUCCESS case for the caller's intent but the 404 the client expects
    // (two officers clicking the same button, or a retry) — unchanged behaviour, not a 500.
    // Out of scope is indistinguishable from gone: same 404, nothing erased.
    if (!row) return editError(404, "not_found");

    // ONE writer transaction: deleteMany, not delete (`where` is the hash, one row or many), then
    // the paste's Matcha briefs — keyed on the PASTE and shared by every officer who ran it — go
    // only when the LAST run does, so a scoped officer erasing their own runs doesn't take a
    // colleague's briefs (and notes). The count must see the delete: never ask the replica.
    //
    // Feedback study: the runs of an enrolled, not-withdrawn participant are HIDDEN
    // (`deletedAt`), not erased, and their feedback on the paste is kept for the analysis.
    // Everyone else's runs are erased as before, and their feedback with them. The participant
    // table alone decides this, never `MATCHA_FEEDBACK`: turning the flag off after the study
    // window must not let a later delete erase study data.
    const count = await db.write.$transaction(async (tx) => {
      const hash = row.descriptionHash;
      const kept = (
        await tx.matchaFeedbackParticipant.findMany({
          where: { withdrawnAt: null, ...(scope ? { cwid: scope.submittedBy } : {}) },
          select: { cwid: true },
        })
      ).map((p) => p.cwid);
      const hidden =
        kept.length > 0
          ? (
              await tx.sponsorMatchSubmission.updateMany({
                where: { descriptionHash: hash, submittedBy: { in: kept }, deletedAt: null },
                data: { deletedAt: new Date() },
              })
            ).count
          : 0;
      const notKept = kept.length > 0 ? { NOT: { submittedBy: { in: kept } } } : {};
      const { count: deleted } = await tx.sponsorMatchSubmission.deleteMany({
        where: { descriptionHash: hash, ...scope, ...notKept },
      });
      const theirFeedback = {
        descriptionHash: hash,
        ...(scope ? { markedBy: scope.submittedBy } : {}),
        ...(kept.length > 0 ? { NOT: { markedBy: { in: kept } } } : {}),
      };
      await tx.matchaFeedbackMark.deleteMany({ where: theirFeedback });
      await tx.matchaFeedbackSearch.deleteMany({ where: theirFeedback });
      if (deleted + hidden > 0) {
        // A hidden run no longer counts: when nobody can see the paste, its briefs go.
        const remaining = await tx.sponsorMatchSubmission.count({
          where: { descriptionHash: hash, deletedAt: null },
        });
        if (remaining === 0) {
          await tx.matchaBrief.deleteMany({ where: { descriptionHash: hash } });
        }
      }
      return deleted + hidden;
    });
    if (count === 0) return editError(404, "not_found");
    return editOk({ deleted: submissionId, count });
  } catch (err) {
    logEditFailure(`${PATH}#delete`, err);
    return editError(500, "submissions_unavailable");
  }
}

/** The officer's own name for a search, at most this long (`title_override` VARCHAR(120)).
 *  Not exported: a Next.js route module may export only its handlers. */
const TITLE_OVERRIDE_MAX = 120;
/** The officer's requester, at most this long (`requester_override` VARCHAR(120)). */
const REQUESTER_OVERRIDE_MAX = 120;

/**
 * The title a requester would give this search, derived from the row's GENERATED `title` (which
 * the POST composed with the MODEL's requester, or — on a row stored before `requester` existed —
 * an old title that may carry its org inside it). Strips whatever org prefix that title has and
 * puts `requester` in its place, so the result never reads "A — B — focus". The model's own
 * requester yields the generated title unchanged. Capped to fit `title_override`. Null when the
 * search has no generated title to compose from.
 */
function titleForRequester(
  generated: string | null,
  modelRequester: string | null,
  requester: string | null,
): string | null {
  if (!generated) return null;
  if (requester === modelRequester) return generated;
  const prefix = modelRequester ? `${modelRequester}${TITLE_ORG_JOIN}` : null;
  const rest =
    prefix && generated.startsWith(prefix)
      ? generated.slice(prefix.length)
      : stripOrgPrefix(generated);
  const title = requester ? `${requester}${TITLE_ORG_JOIN}${rest}` : rest;
  return title.length > TITLE_OVERRIDE_MAX ? `${title.slice(0, TITLE_OVERRIDE_MAX - 1)}…` : title;
}

/** The model's requester for a paste: off its newest stored answer (the extraction is a pure
 *  function of the paste, so any stored run of it says the same). Null when none was named or
 *  the paste has no stored answer. */
async function modelRequesterFor(descriptionHash: string): Promise<string | null> {
  const stored = await loadStoredResult(descriptionHash, []);
  return stored?.requester?.trim() || null;
}

/**
 * PATCH `{ submissionId, title }` — rename a retained search (Matcha Phase 3).
 * PATCH `{ submissionId, requester }` — correct WHO is asking.
 *
 * Writes `titleOverride` on every run of the clicked row's paste within the caller's scope (the
 * same `submissionScope` as GET/DELETE), because Recent shows one entry per paste. POST copies
 * the latest override onto each new run, so a replay keeps the name. `title` is trimmed; empty
 * (or whitespace) clears the override and the generated title shows again — composed with the
 * officer's requester when they set one. Not audited.
 *
 * `requester` writes `requesterOverride` the same way (trimmed; empty or null reverts to the
 * model's requester; ≤120 chars) and keeps the visible title in step: when the title is NOT a
 * manual Rename — `titleOverride` is null, or equals what the previous requester composed — it
 * becomes the new requester's title (cleared when that is just the generated one). A Rename to
 * something else is the officer's own words and is left alone. Same gate as Rename. Not audited.
 */
export async function PATCH(request: NextRequest): Promise<NextResponse> {
  if (!isMatchaEnabled()) return new NextResponse(null, { status: 404 });
  const req = await readEditRequest(request);
  if (!req.ok) return req.response;
  const { session, realCwid, body } = req.ctx;

  if (!(await canUseMatchaForWrite(session))) {
    logEditDenial({
      actorCwid: realCwid,
      targetCwid: "sponsor-match",
      path: PATH,
      reason: "not_developer_rename",
    });
    return editError(403, "not_developer_rename");
  }

  const { submissionId } = body;
  if (typeof submissionId !== "string" || submissionId.length === 0 || submissionId.length > 64) {
    return editError(400, "invalid_submission_id", "submissionId");
  }
  if ("requester" in body) return patchRequester(session, submissionId, body.requester);
  if ("purpose" in body) return patchPurpose(session, submissionId, body.purpose);

  const { title } = body;
  if (typeof title !== "string" || title.trim().length > TITLE_OVERRIDE_MAX) {
    return editError(400, "invalid_title", "title");
  }
  let titleOverride = title.trim() || null;

  try {
    const scope = submissionScope(session);
    const row = await db.read.sponsorMatchSubmission.findUnique({
      where: { id: submissionId, ...scope, deletedAt: null },
      select: { descriptionHash: true, title: true, requesterOverride: true },
    });
    if (!row) return editError(404, "not_found");
    // Clearing a Rename restores the generated title — but with the officer's requester, when
    // they corrected it, not the model's.
    if (titleOverride === null && row.requesterOverride) {
      const composed = titleForRequester(
        row.title,
        await modelRequesterFor(row.descriptionHash),
        row.requesterOverride,
      );
      titleOverride = composed === row.title ? null : composed;
    }
    await db.write.sponsorMatchSubmission.updateMany({
      where: { descriptionHash: row.descriptionHash, ...scope, deletedAt: null },
      data: { titleOverride },
    });
    return editOk({ submissionId, title: titleOverride ?? row.title, titleOverride });
  } catch (err) {
    logEditFailure(`${PATH}#rename`, err);
    return editError(500, "submissions_unavailable");
  }
}

/** PATCH `{ submissionId, purpose }`: the officer switched purpose on an open search. Written on
 *  every row of the paste in the caller's scope, as Rename is, so reopening it from Recent comes
 *  back under the purpose it was last viewed for. */
async function patchPurpose(
  session: EditSession,
  submissionId: string,
  purpose: unknown,
): Promise<NextResponse> {
  const access = matchaPurposesFor(await withMatchaVerdicts(session), isMatchaPurposesEnabled());
  if (!(isMatchaPurpose(purpose) && access.available.includes(purpose))) {
    return editError(400, "invalid_purpose", "purpose");
  }
  try {
    const scope = submissionScope(session);
    const row = await db.read.sponsorMatchSubmission.findUnique({
      where: { id: submissionId, ...scope, deletedAt: null },
      select: { descriptionHash: true },
    });
    if (!row) return editError(404, "not_found");
    await db.write.sponsorMatchSubmission.updateMany({
      where: { descriptionHash: row.descriptionHash, ...scope, deletedAt: null },
      data: { purpose },
    });
    return editOk({ submissionId, purpose });
  } catch (err) {
    logEditFailure(`${PATH}#purpose`, err);
    return editError(500, "submissions_unavailable");
  }
}

async function patchRequester(
  session: EditSession,
  submissionId: string,
  requester: unknown,
): Promise<NextResponse> {
  if (
    requester !== null &&
    (typeof requester !== "string" || requester.trim().length > REQUESTER_OVERRIDE_MAX)
  ) {
    return editError(400, "invalid_requester", "requester");
  }
  const typed = typeof requester === "string" ? requester.replace(/\s+/g, " ").trim() : "";

  try {
    const scope = submissionScope(session);
    const row = await db.read.sponsorMatchSubmission.findUnique({
      where: { id: submissionId, ...scope, deletedAt: null },
      select: {
        descriptionHash: true,
        title: true,
        titleOverride: true,
        requesterOverride: true,
      },
    });
    if (!row) return editError(404, "not_found");
    const modelRequester = await modelRequesterFor(row.descriptionHash);
    // Typing the model's own requester back is a revert, not an override.
    const requesterOverride = typed && typed !== modelRequester ? typed : null;

    const prevTitle = titleForRequester(
      row.title,
      modelRequester,
      row.requesterOverride ?? modelRequester,
    );
    const nextTitle = titleForRequester(
      row.title,
      modelRequester,
      requesterOverride ?? modelRequester,
    );
    // Follow the requester only when the visible title is still a composed one; a Rename stays.
    const followsRequester = row.titleOverride === null || row.titleOverride === prevTitle;
    const titleOverride = followsRequester
      ? nextTitle === row.title
        ? null
        : nextTitle
      : row.titleOverride;

    await db.write.sponsorMatchSubmission.updateMany({
      where: { descriptionHash: row.descriptionHash, ...scope, deletedAt: null },
      data: { requesterOverride, titleOverride },
    });
    return editOk({
      submissionId,
      title: titleOverride ?? row.title,
      titleOverride,
      requester: modelRequester,
      requesterOverride,
    });
  } catch (err) {
    logEditFailure(`${PATH}#requester`, err);
    return editError(500, "submissions_unavailable");
  }
}

/** Each concept plus its vocabulary synonyms (MeSH entry terms), for marking the request text.
 *  Display only. Read from the in-memory descriptor map; a miss or a load failure leaves the
 *  concept as it was. Inverted index-style entries ("Cirrhosis, Liver") never occur in prose and
 *  are dropped, as are very short ones that would mark stray letters. */
async function withSynonyms(concepts: MatchaConcept[]): Promise<MatchaConcept[]> {
  return Promise.all(
    concepts.map(async (c) => {
      const mesh = await resolveMeshDescriptor(c.term).catch(() => null);
      const synonyms = (mesh ? [mesh.name, ...mesh.entryTerms] : []).filter(
        (t) => t.length >= 3 && !t.includes(","),
      );
      return synonyms.length > 0 ? { ...c, synonyms } : c;
    }),
  );
}

/** Drops the CTL technology count (badge, filter, export) of a scholar who hides Available
 *  technologies on the profile. Applied per response, not in the engine: a stored answer never
 *  expires, so a replay must follow today's switch. `hiddenTechnology` keeps the fit label they
 *  would have had. If the switch cannot be read, every count is withheld and the ranking ships. */
async function withoutHiddenTechnologies(candidates: MatchaCandidate[]): Promise<MatchaCandidate[]> {
  const holders = candidates.filter((c) => c.technologyCount > 0).map((c) => c.cwid);
  if (holders.length === 0) return candidates;
  let hidden: Set<string>;
  try {
    const rows = await db.read.fieldOverride.findMany({
      where: {
        entityType: "scholar",
        fieldName: "hideTechnologies",
        value: "true",
        entityId: { in: holders },
      },
      select: { entityId: true },
    });
    hidden = new Set(rows.map((r) => r.entityId));
  } catch (err) {
    logEditFailure(`${PATH}#hideTechnologies`, err);
    hidden = new Set(holders);
  }
  return candidates.map((c) =>
    hidden.has(c.cwid)
      ? {
          ...c,
          technologyCount: 0,
          ...(c.measures ? { measures: { ...c.measures, hiddenTechnology: true as const } } : {}),
        }
      : c,
  );
}

/** Last-two-years `fundable_work` rows matched to the ask (`buildEmergingWork`).
 *  ponytail: reads the whole window (about 1,600 rows) and matches in memory; move the match to
 *  SQL full-text if the table grows past a few tens of thousands. */
async function loadEmergingWork(
  concepts: MatchaConcept[],
  candidates: MatchaCandidate[],
): Promise<MatchaEmergingWork | undefined> {
  if (concepts.length === 0) return undefined;
  try {
    const works: EmergingWorkRow[] = await db.read.fundableWork.findMany({
      where: { publicationDate: { gte: new Date(Date.now() - EMERGING_WINDOW_DAYS * 86_400_000) } },
      select: {
        id: true,
        type: true,
        doi: true,
        title: true,
        abstract: true,
        venue: true,
        publicationDate: true,
        score: true,
        authors: { select: { cwid: true, scholar: { select: { preferredName: true, slug: true } } } },
      },
    });
    return buildEmergingWork(works, concepts, new Set(candidates.map((c) => c.cwid)));
  } catch (err) {
    logEditFailure(`${PATH}#emerging`, err);
    return undefined;
  }
}
