"use client";

/** The results list, in two halves because the filters sit between them. `useRanking` orders the
 *  fetched candidates under the sliders, preferences and year limit; `useFilters` counts and filters
 *  that; `useResultRows` turns what is left into the rows on screen. Nothing here fetches: moving a
 *  control re-ranks what the search already returned. */
import { useMemo, useState } from "react";

import {
  candidateFitTier,
  conceptWeight,
  fitAnchorScore,
  hasMatchEvidence,
  hiddenBefore,
  preferenceBoost,
  PREFERENCE_LAMBDA,
  rerankCandidates,
  staleBefore,
  type MatchaCandidate,
  type MatchaConcept,
  type MatchaPreference,
  type RecencyMode,
} from "@/lib/api/matcha-contract";
import type { CareerStage } from "@/lib/career-stage";
import { clinicalBacking, type MatchaPersonFacts } from "@/lib/edit/matcha-person-facts";
import type { MatchaPurposeConfig } from "@/lib/edit/matcha-purposes";
import { roleCategoryLabel } from "@/lib/match-display";
import { extractLastNameSort } from "@/lib/name-sort";

/** A RENDER cap, and nothing else. It is applied to the FILTERED rows (see `visible`), so it
 *  bounds how many rows we mount — never which candidates a filter or a facet can see.
 *
 *  It used to sit inside `ranked`, which silently made it all three: every facet counted, and
 *  every filter searched, only the top 100 of a pool that runs to ~800. "Holds a licensed technology:
 *  9" meant 9 of the top 100, not 9 of the pool, and a CTL holder at rank 101 was unreachable
 *  by the one filter this console exists for. Facet over the pool; cap what you paint. */
export const RESULT_MAX = 100;

export type SortKey = "fit" | "name";

/**
 * A–Z by SURNAME — the only order an officer scanning for a name expects, and the one this sort
 * did not have: it compared `name`, so "Name" meant by FIRST name.
 *
 * `lastNameSort` is the ETL's own key (lowercased, suffix-stripped), not a split of `name`. Do not
 * be tempted back to `name.split(" ").pop()`: that lands on the suffix for "… Jr", on the
 * postnominals for "… MD, PhD", and on the wrong half of a particle surname — and it would fail
 * exactly on the names it is hardest to notice failing on.
 *
 * ONE KEY PER ROW, ALWAYS — this comparator must be TOTAL, and a keyed-vs-unkeyed split is not.
 * An earlier shape compared surnames only when BOTH rows carried the key and fell back to the full
 * name otherwise; that is two comparators over one list, and it admits a real 3-cycle: given
 * `Zoe Abbott`(abbott), `Bob Unindexed`(none), `Alice Zephyr`(zephyr) you get abbott<zephyr,
 * "Alice Zephyr"<"Bob Unindexed", "Bob Unindexed"<"Zoe Abbott" — so a single UNKEYED row silently
 * inverts the A–Z order of two fully KEYED ones, differently depending on the fit order it arrived
 * in. `Array.prototype.sort` on an inconsistent comparator is implementation-defined, so the same
 * pool could order differently run to run.
 *
 * So an absent key is re-derived with `extractLastNameSort` — the ETL's OWN function
 * (`search-index-docs.ts` builds the field with it), not a guess. That is the whole reason this
 * helper is dependency-free and shared. It is a reindex-window fallback: normally the key is on
 * the wire and this never fires.
 *
 * ⚠ Note `extractLastNameSort` returns "" (never null) for a blank name, so an emptiness check
 * cannot be `!= null` — "" is a live string that sorts AHEAD of every real surname. Falsy-check it.
 *
 * Equal surnames tie-break on the full name, so siblings order deterministically instead of by
 * whatever order the ranker happened to fuse them in.
 *
 * Two consequences of the re-derivation, both wanted:
 *   - The BESPOKE engine ships no `lastNameSort` at all (`bespokeToCandidate` in the route emits
 *     `name` only), so under a keyed-only comparator that whole engine silently reverted to
 *     first-name order with nothing in the UI to say so. It re-keys off `name`, which IS the
 *     `preferredName` the ETL itself feeds `extractLastNameSort`, so it now sorts correctly too.
 *   - This orders with `localeCompare`, while the PUBLIC People search sorts server-side on
 *     `{ lastNameSort: "asc" }` — OpenSearch keyword BYTE order. Same field, different collation:
 *     an accented surname sorts near its unaccented neighbour here and after "zzz" there. That is
 *     a real divergence and this side is the better behaviour; do not "fix" it into byte order.
 */
function surnameKey(c: MatchaCandidate): string {
  const key = c.lastNameSort?.trim();
  return key ? key : extractLastNameSort(c.name);
}

function compareByName(a: MatchaCandidate, b: MatchaCandidate): number {
  return surnameKey(a).localeCompare(surnameKey(b)) || a.name.localeCompare(b.name);
}

export function useRanking({
  candidates,
  concepts,
  preferences,
  activePrefs,
  esiTargeted,
  personFacts,
  purposeCfg,
}: {
  candidates: MatchaCandidate[];
  concepts: MatchaConcept[];
  preferences: MatchaPreference[];
  activePrefs: ReadonlySet<string>;
  /** The opportunity asks for early-stage investigators. */
  esiTargeted: boolean | undefined;
  /** Null until they load. */
  personFacts: ReadonlyMap<string, MatchaPersonFacts> | null;
  purposeCfg: MatchaPurposeConfig;
}) {
  const [esiBoostOn, setEsiBoostOn] = useState(true);
  // D3 — how much recency counts for THIS ask. NOT remembered like density: it is a property of the
  // sponsor's request, not of the officer, and carrying one ask's dial onto the next would silently
  // re-rank a fresh search. Default "recent" = D1's curve = what the server fused with, so the list
  // opens exactly as the ranker sent it; moving this re-ranks the already-fetched candidates in the
  // browser, like the centrality slider — no re-query.
  const [recency, setRecency] = useState<RecencyMode>("recent");
  const currentYear = useMemo(() => new Date().getUTCFullYear(), []);

  // Live re-rank. This is the contract's promise, and it is one line: the decomposed
  // inputs are all here, so re-ranking is pure arithmetic over state.
  //
  // `candidates` is the ranker's FULL fused pool (up to ~800), not its top-100 — it has to
  // be, or sliding a concept up could not surface that concept's own best people, because
  // they would have been truncated away at default weights before the response was written
  // (see `sponsor-match-spine-run.ts`). We re-rank the whole pool and show the head of it,
  // so the visible list is the true top-N under the CURRENT weights, recomputed live.
  // #1654 — the preference nudge rides the SAME live re-rank. Only the preferences the
  // officer left active count, so unchecking one re-ranks instantly, exactly like a slider.
  // `preferenceBoost` is the contract's reference predicate, not a local copy: the ranking
  // eval scores through the same function, so what we measure is what an officer sees.
  const activePreferences = useMemo(() => {
    const base = preferences.filter((p) => activePrefs.has(p.label));
    // Grant Matcha — ESI rides the SAME soft machinery as the extractor's preferences (λ=0.25),
    // so an ESI-targeted opportunity nudges early-stage investigators up without hiding anyone.
    if (!esiTargeted || !esiBoostOn) return base;
    return [
      ...base,
      {
        label: "Early-stage investigator",
        evidence: "from this opportunity's eligibility",
        importance: 1,
        measure: "esiEligible",
      } as const,
    ];
  }, [preferences, activePrefs, esiTargeted, esiBoostOn]);

  // Zero-evidence candidates are excluded from the RESULT set entirely — not collapsed under the
  // floor. `hasMatchEvidence` keeps only the scholars the spine shipped a research-match block for;
  // the rest ranked into a concept's top-100 on an identity-tail hit and answer "who is this", not
  // "why did they match". A card with an empty strip is noise. We keep the raw pool count for an
  // honest "N with no evidence hidden" note, but everything downstream ranks over `results`.
  const results = useMemo(() => candidates.filter(hasMatchEvidence), [candidates]);
  const excludedCount = candidates.length - results.length;
  const noEvidence = useMemo(
    () => candidates.filter((c) => !hasMatchEvidence(c)),
    [candidates],
  );

  const ranked = useMemo(
    () =>
      rerankCandidates(results, concepts, {
        // D3 — the officer's dial. "recent" (the default) is the server's own weighting, so an
        // untouched control reproduces the shipped order; anything else is a deliberate re-rank.
        recency,
        ...(activePreferences.length > 0
          ? {
              prefBoost: (c) => preferenceBoost(c, activePreferences),
              lambda: PREFERENCE_LAMBDA,
            }
          : {}),
      }),
    [results, concepts, activePreferences, recency],
  );

  // D4 — the hard cutoff. Only `{ since }` hides (see `hiddenBefore`); the default dial position
  // never removes anyone. A candidate with NO year is KEPT: absent is not old, and a missing
  // `mostRecentYear` means the flag is off or nobody curated their publications — neither is a
  // fact about the scholar, and we do not delete people for a gap in our own data.
  //
  // Why this is filtered here and not fused into the score: D1's demotion is bounded (the ×0.5
  // floor), so a stale scholar still ranks and the officer can see and judge them. Removal is
  // unbounded and unnoticeable — you cannot spot the expert who is not on the page — so it stays
  // OUT of the ranking function and lives here, where it is an explicit officer action with a
  // count attached.
  // It REDEFINES THE POOL rather than filtering the painted rows, and that is the whole of it:
  // facets count it, the facet filters search it, the rank is stamped from it, and the export
  // exports it. Hiding only at the render layer would leave a "Neurology · 12" facet that filters
  // down to 9, and would export scholars the officer had just excluded.
  const yearCutoff = hiddenBefore(recency);
  // Clinical's fit reads the facts; every other purpose's list never re-derives when they load.
  const clinicalFacts =
    purposeCfg.showFit && purposeCfg.fitRule === "clinical" ? personFacts : undefined;
  const rankedInYear = useMemo(() => {
    const kept =
      yearCutoff == null
        ? ranked
        : ranked.filter((c) => c.mostRecentYear == null || c.mostRecentYear >= yearCutoff);
    // Clinical expertise: a "strong" fit needs a trial or a guideline-cited paper on the topic.
    // Set here, once, so every fit label downstream (rows, panel, export) reads the same rule.
    return clinicalFacts !== undefined
      ? kept.map((c) => ({ ...c, clinicalBacked: clinicalBacking(clinicalFacts?.get(c.cwid)) }))
      : kept;
  }, [ranked, yearCutoff, clinicalFacts]);
  const hiddenByYear = ranked.length - rankedInYear.length;

  // D3 — the dial only means anything when the payload carries years (MATCHA_RECENCY on).
  // Absent ⇒ every weight is 1 and the control would be a lie, so it does not render.
  const hasRecencyData = useMemo(() => results.some((c) => c.mostRecentYear != null), [results]);
  // D8 — the boundary the compact row's year is flagged against, derived from the ACTIVE mode
  // (see `staleBefore`): the officer's own cutoff under "Since", one half-life under "Prefer
  // recent", and null under "Any" — where nothing is weighing recency, so nothing claims stale.
  const staleYear = useMemo(() => staleBefore(recency, currentYear), [recency, currentYear]);

  return {
    recency,
    setRecency,
    esiBoostOn,
    setEsiBoostOn,
    currentYear,
    excludedCount,
    noEvidence,
    ranked,
    yearCutoff,
    clinicalFacts,
    rankedInYear,
    hiddenByYear,
    hasRecencyData,
    staleYear,
  };
}

export function useResultRows({
  rankedInYear,
  concepts,
  roleSelEffective,
  passesFacets,
  careerStages,
  shortlist,
  purposeCfg,
  revised,
}: {
  rankedInYear: ReturnType<typeof useRanking>["rankedInYear"];
  concepts: MatchaConcept[];
  roleSelEffective: ReadonlySet<string>;
  passesFacets: (c: MatchaCandidate) => boolean;
  /** The career stages the opportunity accepts; absent when it states no such rule. */
  careerStages: readonly CareerStage[] | null | undefined;
  /** The ticked people. */
  shortlist: ReadonlySet<string>;
  purposeCfg: MatchaPurposeConfig;
  revised: boolean;
}) {
  // Grant Matcha — the officer owns the predicate. The hard career-stage axis defaults ON (it IS
  // the opportunity's own rule); unchecking RELAXES it, interleaving the dropped people back into
  // the ranking by fit, badged — a client-side toggle over already-fetched candidates, never a
  // re-query (the Matcha invariant). The ESI boost is soft and hides nobody.
  const [stageGateOn, setStageGateOn] = useState(true);
  const [sort, setSort] = useState<SortKey>("fit");

  // Tiers are a share of the top of the POOL the officer is actually looking at, so they re-tier
  // against a year-restricted pool the same way D2 re-tiers against a re-ranked one. Reading
  // `ranked[0]` would let a hidden scholar set the bar for a list they are not in — and if the top
  // match were filtered out, every remaining row could read "weak" against someone the officer
  // cannot see. Identical under "any"/"recent", where nothing is hidden.
  // `fitAnchorScore`: the third best, so one or two outliers at the top do not make everyone Weak.
  // The pool is also cut to the ticked person types: on the PSMA trial-site ask (staging, 12-14)
  // the third best overall was affiliated faculty, hidden by the full-time default, and only 3 of
  // 167 full-time faculty cleared Weak (28 against the full-time third best). The gold-set
  // calibration above `FIT_ANCHOR_RANK` was measured on full-time faculty too.
  // ponytail: person type only, not every facet — a department or fact filter does not re-tier.
  const topScore = useMemo(
    () =>
      fitAnchorScore(
        rankedInYear
          .filter(
            (c) =>
              roleSelEffective.size === 0 ||
              roleSelEffective.has(roleCategoryLabel(c.measures?.roleCategory)),
          )
          .map((c) => c.fusedScore),
      ),
    [rankedInYear, roleSelEffective],
  );

  // Live rank travels with the row, so a filtered view still reads "this person is #7 overall",
  // not "#1 of the filtered three". It re-derives as sliders move. Ranks are POOL ranks — a
  // CTL-filtered view can legitimately read #137, because the filter now searches the pool.
  //
  // The rank is stamped from the FIT order and then carried, never recomputed — so sorting by
  // Name reorders the rows while each row keeps the rank it holds in the ranking. A sort that
  // renumbered rows would be claiming Alice is the best match because her name comes first.
  //
  // Stamped ONCE, here, and read by both consumers below: the facet-filtered view and the
  // shortlist. They must agree on what "#7" means, and they can only do that by numbering the
  // same list — a second `.map((c, i) => …)` further down would be a second, silently different
  // ranking the moment anything upstream of it filtered.
  //
  // Revised list: the rank counts against the people in scope (the ticked person types), so it is
  // recounted only when that scope is widened, never when another filter hides someone.
  const rankedRows = useMemo(
    () =>
      (revised && roleSelEffective.size > 0
        ? rankedInYear.filter((c) => roleSelEffective.has(roleCategoryLabel(c.measures?.roleCategory)))
        : rankedInYear
      ).map((c, i) => ({ c, rank: i + 1 })),
    [rankedInYear, revised, roleSelEffective],
  );

  // Uncapped, and deliberately: this is every candidate that matches the filters, and it is
  // what the export sends. `visible` below is the same list with the render cap applied.
  const filtered = useMemo(
    () => rankedRows.filter(({ c }) => passesFacets(c)),
    [rankedRows, passesFacets],
  );

  // Grant Matcha — the HARD eligibility gate, applied CLIENT-SIDE over already-fetched
  // candidates so relaxing an axis costs no round-trip. No requirements (or a relaxed toggle)
  // ⇒ `stageGate` is null ⇒ `eligibleRows === filtered`, so `/edit/matcha` gets the identical
  // list and an empty floor. A candidate with no career stage FAILS the gate rather than being
  // waved through — the same "absent is not zero" posture the measure filters above take — and
  // lands in the floor, recoverable by unchecking the axis.
  const stageGate = stageGateOn ? (careerStages ?? null) : null;
  const [eligibleRows, ineligibleRows] = useMemo(() => {
    if (!stageGate) return [filtered, [] as typeof filtered];
    const ok: typeof filtered = [];
    const no: typeof filtered = [];
    for (const row of filtered) {
      const stage = row.c.measures?.careerStage;
      (stage != null && stageGate.includes(stage) ? ok : no).push(row);
    }
    return [ok, no];
  }, [filtered, stageGate]);

  // Badging is INDEPENDENT of the toggle: it answers "does this candidate meet the opportunity's
  // STATED rule?", which is exactly what makes a row legible once the officer relaxes the gate and
  // ineligible people interleave back in by fit. Null ⇒ the opportunity states no rule ⇒ no badge
  // renders anywhere, which is the `/edit/matcha` case.
  const meetsStageRule = useMemo(() => {
    const stages = careerStages ?? null;
    if (!stages) return null;
    return (c: MatchaCandidate) => {
      const stage = c.measures?.careerStage;
      return stage != null && stages.includes(stage);
    };
  }, [careerStages]);

  // The cap lands on the FIT-ordered rows, then Name reorders that hundred. Slicing after the
  // name sort would paint the alphabetically-first 100 and call them the best matches.
  const visible = useMemo(() => {
    const rows = eligibleRows.slice(0, RESULT_MAX);
    return sort === "name" ? [...rows].sort((a, b) => compareByName(a.c, b.c)) : rows;
  }, [eligibleRows, sort]);

  /** The ineligible floor's painted rows — the SINGLE source for what the expanded list renders, so
   *  the truncation notice beside it can never disagree with it (the `shortlistRows` rule, applied
   *  to a fold instead of an export). `ineligibleRows` runs to the filtered pool's size (~800), not
   *  to `RESULT_MAX`, so above 100 this genuinely bites. */
  const ineligibleShown = useMemo(() => ineligibleRows.slice(0, RESULT_MAX), [ineligibleRows]);

  const aboveFloor = useMemo(
    () =>
      sort === "fit" && (purposeCfg.showFit || revised)
        ? visible.filter((r) => candidateFitTier(r.c, topScore) !== "weak")
        : visible,
    [visible, sort, topScore, purposeCfg, revised],
  );
  // The fold reads past RESULT_MAX so head + fold add up to the headline count (101 = 19 + 82,
  // not 19 + 81). It renders only when opened.
  // ponytail: the head stays capped at RESULT_MAX; a run with >100 above the floor still drops
  // strong rows past 100 — page the head if that ever happens.
  const belowFloor = useMemo(
    () =>
      sort === "fit" && (purposeCfg.showFit || revised)
        ? (revised ? eligibleRows : visible).filter((r) => candidateFitTier(r.c, topScore) === "weak")
        : [],
    [visible, eligibleRows, sort, topScore, purposeCfg, revised],
  );

  // Never strand a collapse bar over an empty list. If nothing cleared the floor — a facet that
  // isolated only weak matches, or a weak top hit — there is no floor to draw, so show what we
  // have as flat cards. The bar appears only when there is genuinely a head above a tail.
  const primaryRows = useMemo(
    () => (aboveFloor.length > 0 ? aboveFloor : belowFloor.slice(0, RESULT_MAX)),
    [aboveFloor, belowFloor],
  );
  /** The grid's columns: the same order `conceptCoverage` gives every row. */
  const gridConcepts = useMemo(
    () => concepts.filter((c) => conceptWeight(c) > 0).sort((a, b) => conceptWeight(b) - conceptWeight(a)),
    [concepts],
  );
  const collapsedWeak = useMemo(
    () => (aboveFloor.length > 0 ? belowFloor : []),
    [aboveFloor, belowFloor],
  );

  /** The shortlist AS ROWS, and the single source for both the bar's count and the file it
   *  downloads — so the count can never promise rows the export does not write.
   *
   *  Read off `rankedRows`: the pool AFTER the year cutoff, BEFORE the facets. That split is not
   *  arbitrary, it is the one this whole file already draws — the cutoff REDEFINES the pool (see
   *  `rankedInYear`: facets count it, the rank is stamped from it), while a facet is a VIEW. A
   *  view must not quietly drop a person the officer picked by hand: shortlist three people, then
   *  narrow to one department to look for a fourth, and the other two are still shortlisted,
   *  because they were CHOSEN rather than matched. */
  const shortlistRows = useMemo(
    () => rankedRows.filter(({ c }) => shortlist.has(c.cwid)),
    [rankedRows, shortlist],
  );

  return {
    sort,
    setSort,
    stageGateOn,
    setStageGateOn,
    topScore,
    rankedRows,
    filtered,
    eligibleRows,
    ineligibleRows,
    ineligibleShown,
    meetsStageRule,
    visible,
    primaryRows,
    collapsedWeak,
    gridConcepts,
    shortlistRows,
  };
}
