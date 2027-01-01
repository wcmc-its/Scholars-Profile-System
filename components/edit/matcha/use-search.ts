"use client";

/** One search: the request sent to `/api/edit/matcha` and everything its answer holds. What a new
 *  search clears elsewhere on the page (filters, ticks, title, briefs) stays in the panel, which is
 *  told through the callbacks. Ranking the candidates stays there too. */
import { useMemo, useState } from "react";

import {
  type CulledConcept,
  type GrantCandidate,
  type MatchaCandidate,
  type MatchaConcept,
  type MatchaEmergingWork,
  type MatchaPreference,
  type MatchaResponse,
} from "@/lib/api/matcha-contract";
import type { MatchaPurpose, MatchaPurposeAccess } from "@/lib/edit/matcha-purposes";

/** What a people search answered, for a caller that acts on the search it just ran. */
type SearchAnswer = {
  /** Null when the search could not be stored. */
  submissionId: string | null;
  concepts: MatchaConcept[];
  preferences: MatchaPreference[];
  titleSummary: string | undefined;
  requester: string | undefined;
  titleOverride: string | null;
  requesterOverride: string | null;
};

type Status =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "ok" }
  | { kind: "error"; message: string };

/** A people search's reply. */
export type PeopleResponse = Partial<MatchaResponse> & {
  /** Matcha Phase 3 — the retained row (null if the retention write failed). */
  submissionId?: string | null;
  titleOverride?: string | null;
  requesterOverride?: string | null;
};

/** How the people search that just answered was run. */
export type PeopleRun = {
  purpose: MatchaPurpose;
  /** "Add a concept": the ticked rows still in the results stay ticked. */
  keepTicks: boolean;
  /** False for a saved search opened from Recent. */
  finished: boolean;
};

/** #1780 Phase 2 — total-term ceiling once the officer manually adds culled terms. Mirrors the
 *  spine's `MAX_TERMS_WITH_INCLUDES`; the chips disable when the searched set reaches it. */
const MAX_TERMS_WITH_INCLUDES = 12;

export function useSearch({
  purpose,
  setPurpose,
  purposes,
  eligibilitySignals,
  matchaBrief,
  revised,
  guardUnsaved,
  onStart,
  onNewText,
  onGrants,
  onPeople,
}: {
  purpose: MatchaPurpose;
  setPurpose: (next: MatchaPurpose) => void;
  purposes: MatchaPurposeAccess | undefined;
  /** The panel was opened from an opportunity that states eligibility requirements. */
  eligibilitySignals: boolean;
  matchaBrief: boolean;
  revised: boolean;
  /** Runs the action, asking first when a brief or note has unsaved edits. */
  guardUnsaved: (action: () => void) => void;
  /** A search is being sent. */
  onStart: () => void;
  /** ...and its text differs from the last one's. */
  onNewText: () => void;
  /** Funding opportunities came back. */
  onGrants: (requester: string | undefined) => void;
  /** Researchers came back. */
  onPeople: (data: PeopleResponse, run: PeopleRun) => void;
}) {
  // Grant Matcha — which corpus this ask searches. "grants" POSTs `{ target: "grants" }` and
  // renders GrantCandidate cards; "people" is the original sponsor→researcher path. Toggle is only
  // reachable when `grantMatcha`, so this is pinned to "people" on the dark surface.
  const [target, setTarget] = useState<"people" | "grants">("people");
  const [grantCandidates, setGrantCandidates] = useState<GrantCandidate[]>([]);
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  // The paste is EDITABLE until a search commits, then the ask (title + read-only, highlighted
  // request + Edit/Re-run) takes its place — the mockup's "THE ASK" section. "Edit paste"
  // flips this back to the textarea. Starts true (nothing searched yet).
  const [editing, setEditing] = useState(true);
  // The two halves of the contract payload. `candidates` is fetched ONCE per search and
  // never refetched by a slider; `concepts` is the editable rail. Everything below is
  // derived from them.
  const [candidates, setCandidates] = useState<MatchaCandidate[]>([]);
  const [concepts, setConcepts] = useState<MatchaConcept[]>([]);
  // #1780 Phase 2 — the extractor's terms the cut did NOT search, offered as click-to-include
  // chips, and the terms the officer has clicked to add back. `included` is threaded into the NEXT
  // `runSearch` so the server force-pins them; both reset on a fresh paste (not on an add re-run).
  const [culled, setCulled] = useState<CulledConcept[]>([]);
  /** Emerging work matched to the ask (display only; recomputed on every response). */
  const [emerging, setEmerging] = useState<MatchaEmergingWork | undefined>(undefined);
  const [included, setIncluded] = useState<string[]>([]);
  // The extractor's essence title (org + focus). Stable across slider/preference edits — only
  // a new search replaces it — so the header does not churn as the officer tunes the ranking.
  const [titleSummary, setTitleSummary] = useState<string | undefined>(undefined);
  /** When the server answered from a persisted earlier run: that run's ISO timestamp. Undefined
   *  ⇒ computed for this request. Labels the results; Re-run forces a fresh computation. */
  const [asOf, setAsOf] = useState<string | undefined>(undefined);
  // #1654 — the sponsor's non-topical asks, and which of them the officer is honouring.
  // Keyed by label: an extractor that fires twice on the same ask would emit one entry.
  const [preferences, setPreferences] = useState<MatchaPreference[]>([]);
  const [activePrefs, setActivePrefs] = useState<ReadonlySet<string>>(new Set());
  // #6a — the text THAT WAS SEARCHED, snapshotted at submit. Not `description`: the textarea
  // stays mounted and editable while results are on screen, so highlighting the live value
  // would mark words that never produced these concepts (and, after a history replay, a
  // different paste entirely).
  const [matchedText, setMatchedText] = useState("");
  // #1696 — THE RANKING RUN'S IDENTITY. Bumped once per successful search, and threaded down to
  // each row as the reset key for its per-card `claimedPmids` set + its evidence-block keys.
  //
  // A COUNTER, not `matchedText`. The rows are keyed by cwid (`<li key={c.cwid}>`), so a scholar
  // who appears in two consecutive runs keeps the SAME mounted `ResearcherRow` — the run key is
  // the only thing that tells that row a new run happened. Re-running the IDENTICAL paste (the
  // history list's replay button does exactly this) is still a new run whose blocks must re-fetch
  // from a clean slate, and `matchedText` cannot see that: it would be unchanged.
  const [runId, setRunId] = useState(0);

  // The retained row this run wrote (null: grant path, or the retention write failed). Briefs and
  // the Rename key off it; the server re-resolves everything else from the saved search.
  const [submissionId, setSubmissionId] = useState<string | null>(null);
  const pending = status.kind === "loading";
  // What this ask ranks — drives the submit/loading/empty copy so grant mode never says "researchers".
  const targetNoun = target === "grants" ? "opportunities" : "researchers";

  /** The ONLY network call. A search — never a re-rank. The ask card always opens Full (the
   *  read-only paste with its highlighted terms + actions) — fresh, re-run, AND replay. It never
   *  collapses: an already-read ask is still the officer's context, and hiding it was the gripe. */
  async function runSearch(
    text: string,
    opts: {
      include?: readonly string[];
      fresh?: boolean;
      purpose?: MatchaPurpose;
      /** Revised "Add a concept": the slider positions (by term) to carry onto the new concept
       *  list, and to keep the ticked rows that are still in the new results. */
      keepWeights?: ReadonlyMap<string, number>;
    } = {},
  ): Promise<SearchAnswer | null> {
    if (pending || text.trim().length === 0) return null;
    // A replay from Recent comes back under the purpose it was last viewed for, when this
    // sign-in may still use it.
    const runPurpose =
      opts.purpose && purposes?.available.includes(opts.purpose) ? opts.purpose : purpose;
    if (runPurpose !== purpose) setPurpose(runPurpose);
    onStart();
    setStatus({ kind: "loading" });
    // #1991 — THE ASK IS SNAPSHOTTED AT SUBMIT, NOT AT RESOLVE. The card above the results answers
    // "what are we ranking?", and it was answering with the last thing FOUND: everything below moved
    // only inside `r.ok`, so for the whole in-flight window a replay from Recent left the previous
    // sponsor's prose, handle and highlights standing over a skeletoned list.
    //
    // The response-derived halves travel with the text because each is a fact about the run that
    // just ENDED — carried onto new text they would mark words that never produced them, or (for
    // `included`) force-pin the previous sponsor's concept into a ranking of this one's.
    //
    // Guarded on the text actually CHANGING, which leaves the re-run paths byte-identical: the
    // Re-run button and an added culled chip both pass `matchedText` straight back in, so the guard
    // is false and cannot clobber the `included` set `addCulled` has just written.
    //
    // Not done by gating `showAskCard` on `pending`: that swaps a committed ask back to the
    // textarea mid-run and back again, a layout jump for a paste nobody asked to edit.
    if (text !== matchedText) {
      setMatchedText(text);
      setConcepts([]);
      setCulled([]);
      setEmerging(undefined);
      setIncluded([]);
      setTitleSummary(undefined);
      setAsOf(undefined);
      setPreferences([]);
      setActivePrefs(new Set());
      onNewText();
    }
    try {
      const r = await fetch("/api/edit/matcha", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        // #1780 Phase 2 — force-include the officer's culled picks. Absent opt ⇒ a fresh search ⇒ [].
        // `target` selects the corpus; the route ignores anything but "grants" (→ people path).
        body: JSON.stringify({
          description: text,
          include: opts.include ?? [],
          target,
          // Re-run: skip the persisted answer and compute now. Omitted on every other path so a
          // replay from Recent is served from the stored run when one exists.
          ...(opts.fresh ? { fresh: true } : {}),
          // Sent only when purposes are on, so the request is otherwise unchanged.
          ...(purposes ? { purpose: runPurpose } : {}),
          // Grant Matcha — ask the spine to hydrate `measures.esiEligible`. Sent ONLY when this
          // panel was handed an opportunity's requirements; the route re-checks GRANT_MATCHA as
          // the real boundary, and omitting the key leaves `/edit/matcha` byte-unchanged.
          ...(eligibilitySignals ? { eligibilitySignals: true } : {}),
        }),
      });
      if (r.ok) {
        // Grant Matcha (increment 3) — the funding-opportunities corpus. The route's grant branch
        // ships a DIFFERENT candidate shape (GrantCandidate[]) and no preferences/retention, so this
        // parses + fans out separately from the people path below. `concepts`/`titleSummary` are the
        // same extraction, so the ask card (derived from them) renders unchanged.
        if (target === "grants") {
          const data = (await r.json()) as {
            concepts?: MatchaConcept[];
            candidates?: GrantCandidate[];
            titleSummary?: string;
            requester?: string;
            culled?: CulledConcept[];
          };
          setCandidates([]); // the people list stays empty in grant mode
          setGrantCandidates(data.candidates ?? []);
          setEmerging(undefined); // people-path only
          setConcepts(data.concepts ?? []);
          setCulled(data.culled ?? []);
          if (!opts.include) setIncluded([]);
          setTitleSummary(data.titleSummary);
          setAsOf(undefined); // the grant branch never serves a stored run
          setMatchedText(text);
          setEditing(false);
          setRunId((n) => n + 1);
          setPreferences([]); // grant path ships none — never surface stale people prefs in the ask
          setActivePrefs(new Set());
          if (matchaBrief) setSubmissionId(null); // the grant branch retains nothing to brief or rename
          onGrants(data.requester);
          setStatus({ kind: "ok" });
          return null;
        }
        // Typed as the CONTRACT's response, not an anonymous shape. The contract's headline
        // promise is that a drift between ranker and panel is a compile error; an inline
        // `{candidates?; concepts?}` opted the envelope out of exactly that.
        const data = (await r.json()) as PeopleResponse;
        setGrantCandidates([]); // toggling back to people clears any prior grant results
        setCandidates(data.candidates ?? []);
        const keepWeights = opts.keepWeights;
        setConcepts(
          keepWeights
            ? (data.concepts ?? []).map((c) =>
                keepWeights.has(c.term) ? { ...c, centrality: keepWeights.get(c.term)! } : c,
              )
            : (data.concepts ?? []),
        );
        setEmerging(data.emergingWork);
        setCulled(data.culled ?? []); // #1780 Phase 2 — the latest tail (excludes anything now searched)
        // Reset the officer's include picks ONLY on a fresh search. An add re-run passes `include`,
        // and the click handler already set `included` to the new set — don't clobber it.
        if (!opts.include) setIncluded([]);
        setTitleSummary(data.titleSummary);
        setAsOf(data.asOf);
        setMatchedText(text);
        setEditing(false); // a committed search → show the read-only ask, not the textarea
        setRunId((n) => n + 1); // #1696 — a new run: every row's claimed-pmid set starts empty
        // #1654 — detected preferences arrive ACTIVE. The sponsor said it; the default is to
        // honour it. Deselecting is the officer's override, not their opt-in.
        const prefs = data.preferences ?? [];
        setPreferences(prefs);
        setActivePrefs(new Set(prefs.map((p) => p.label)));
        if (matchaBrief) setSubmissionId(data.submissionId ?? null);
        onPeople(data, {
          purpose: runPurpose,
          keepTicks: keepWeights !== undefined,
          // A search that finished (new, or run again), not a saved one opened from Recent
          // (`purpose` given, not `fresh`).
          finished: !opts.purpose || opts.fresh === true,
        });
        setStatus({ kind: "ok" });
        return {
          submissionId: data.submissionId ?? null,
          concepts: data.concepts ?? [],
          preferences: prefs,
          titleSummary: data.titleSummary,
          requester: data.requester,
          titleOverride: data.titleOverride ?? null,
          requesterOverride: data.requesterOverride ?? null,
        };
      }
      setStatus({
        kind: "error",
        message:
          r.status === 403
            ? "You don't have access to Matcha."
            : `Couldn't rank ${targetNoun}. Please try again.`,
      });
    } catch {
      setStatus({ kind: "error", message: `Couldn't rank ${targetNoun}. Please try again.` });
    }
    return null;
  }

  /** #1780 Phase 2 — the officer clicks a culled chip to add it. Unlike a slider, adding a term
   *  cannot be a client-only re-rank (a new term has no contributions in any candidate yet), so it
   *  force-includes and RE-RUNS. Additive: the term joins the searched set (up to the ceiling), it
   *  does not displace an existing concept. */
  function addCulled(term: string) {
    if (pending) return;
    guardUnsaved(() => {
      const next = [...included, term];
      setIncluded(next);
      void runSearch(matchedText, {
        include: next,
        // Revised: the officer's slider positions and ticked rows survive the added concept.
        ...(revised ? { keepWeights: new Map(concepts.map((c) => [c.term, c.centrality])) } : {}),
      });
    });
  }

  /** THE HINGE. A slider writes `centrality` here; the panel's `ranked` memo recomputes the
   *  whole ordering from data already in the browser. No fetch, no loading state. */
  function setCentrality(term: string, centrality: number) {
    setConcepts((prev) => prev.map((c) => (c.term === term ? { ...c, centrality } : c)));
  }

  // #1780 Phase 2 — culled chips still worth offering: the extractor's tail minus anything now in
  // the searched set (a just-added term drops off). `atCap` disables adds once the searched set
  // reaches the ceiling — the officer can add culled terms, but not without bound.
  const culledVisible = useMemo(() => {
    const searched = new Set(concepts.map((c) => c.term.trim().toLowerCase()));
    return culled.filter((c) => !searched.has(c.term.trim().toLowerCase()));
  }, [culled, concepts]);
  // The server enforces the ceiling on the PRE-cluster term set (`extracted`), but the wire
  // `concepts` are POST-cluster — MeSH-equivalent terms merge, so `concepts.length` under-counts
  // and would never reach the cap once any merge happens (letting the officer add past what the
  // server honours, which `applyIncludes` then silently truncates). `members` carries every term
  // that merged into a cluster, so their sum IS the server's real searched-term count.
  const searchedTermCount = useMemo(
    () => concepts.reduce((n, c) => n + c.members.length, 0),
    [concepts],
  );
  const atCap = searchedTermCount >= MAX_TERMS_WITH_INCLUDES;

  return {
    target,
    setTarget,
    targetNoun,
    grantCandidates,
    status,
    setStatus,
    pending,
    editing,
    setEditing,
    candidates,
    concepts,
    culledVisible,
    atCap,
    emerging,
    included,
    titleSummary,
    asOf,
    preferences,
    activePrefs,
    setActivePrefs,
    matchedText,
    runId,
    submissionId,
    runSearch,
    addCulled,
    setCentrality,
  };
}
