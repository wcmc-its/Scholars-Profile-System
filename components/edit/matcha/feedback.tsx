"use client";

/**
 * Matcha feedback (`MATCHA_FEEDBACK`): a user's own answers about one search. Per person, in the
 * detail panel: "Would you contact this person for this request?". Per search, in a bar under the
 * toolbar: "Did this search find the people you needed?". Every answer is saved on click through
 * `/api/edit/matcha/feedback`, is seen only by its author, and never changes the ranking.
 *
 * `useMatchaFeedback` holds the state; the toolbar button, the list's mark column, the panel line
 * and the bar all read it. It returns null when feedback is not offered, and then nothing here
 * renders.
 */
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Check, X } from "lucide-react";

import { DirectoryPeopleTypeahead } from "@/components/edit/directory-people-typeahead";
import {
  FEEDBACK_COMMENT_MAX,
  FEEDBACK_MISSING_MAX,
  FEEDBACK_NOTE_MAX,
  type FeedbackFamiliarity,
  type FeedbackGetResponse,
  type FeedbackMarkVerdict,
  type FeedbackReason,
  type FeedbackSearchVerdict,
} from "@/lib/edit/matcha-feedback";
import type { MatchaPurpose } from "@/lib/edit/matcha-purposes";

const API = "/api/edit/matcha/feedback";
/** Whether this user turned feedback on ("1") or off ("0") in this browser. */
export const feedbackKey = (user: string) => `matcha-feedback:${user}`;
/** The marking rate is counted over the first ten rows under Fit order. */
const TOP_N = 10;
/** The top ten as shown: the first ten rows of the list's head, fewer when the head is shorter.
 *  Rows in the closed fold were not shown, so they never count toward it. */
const topRows = (fitRows: readonly FeedbackRow[]) =>
  fitRows.filter((r) => !r.folded).slice(0, TOP_N);
/** The id the search-level answers fail and retry under; a person's is their CWID. */
const SEARCH = "";

export const MARK_LABEL: Record<FeedbackMarkVerdict, string> = {
  yes: "You answered: Yes, would contact",
  maybe: "You answered: Maybe",
  no: "You answered: No, would not contact",
};
const REASONS: readonly (readonly [FeedbackReason, string, string])[] = [
  ["topic", "Wrong topic", "Their work is not on what was asked."],
  [
    "partial",
    "Only fits part of the request",
    "Matches one part of what was asked, but not the main part.",
  ],
  ["person", "Right area, not a fit", "e.g. too junior, mainly clinical, not active in this now."],
  ["data", "Profile data wrong", "Something on their profile is wrong or out of date."],
  ["other", "Other", "Say why in a note, if you can."],
];
const FAMILIARITY: readonly (readonly [FeedbackFamiliarity, string])[] = [
  ["knew_fit", "Knew they'd fit"],
  ["knew_person", "Knew of them, but not for this"],
  ["new_person", "New to me"],
];
const SEARCH_VERDICTS: readonly (readonly [FeedbackSearchVerdict, string])[] = [
  ["yes", "Yes"],
  ["partly", "Partly"],
  ["no", "No"],
];
const PRIVATE_HINT = "Seen only by the Scholars team. Please don't include anything confidential.";
const VIEW_AS_NOTE = "Feedback is not recorded in View as.";

export type FeedbackMark = {
  verdict: FeedbackMarkVerdict;
  reason: FeedbackReason | null;
  familiarity: FeedbackFamiliarity | null;
  note: string | null;
};
type SearchAnswers = {
  verdict: FeedbackSearchVerdict | null;
  realRequest: boolean | null;
  missing: string[];
  comment: string | null;
};
/** One row the list shows, in Fit order, with the fit tier label shown for it. `folded`: the row
 *  is in the "Weaker matches" fold, which starts closed, so it is never one of the top ten. */
export type FeedbackRow = { cwid: string; tier: string; folded: boolean };

type Loaded = {
  key: string;
  available: boolean;
  participant: boolean;
  viewAs: boolean;
  marks: ReadonlyMap<string, FeedbackMark>;
  search: SearchAnswers;
};
type Op = { method: "PUT" | "DELETE"; body: Record<string, unknown> };

export type MatchaFeedback = {
  /** The search and purpose these answers belong to. */
  key: string;
  /** The user has feedback switched on. Off: only the toolbar button shows. */
  on: boolean;
  toggle: () => void;
  /** A View-as overlay is live: the controls show disabled and nothing is recorded. */
  viewAs: boolean;
  marks: ReadonlyMap<string, FeedbackMark>;
  /** The CWIDs whose last save failed; `""` for the search-level answers. */
  failed: ReadonlySet<string>;
  /** The person whose answer was just saved, while "Saved" shows and then fades. */
  saved: { cwid: string; fading: boolean } | null;
  search: SearchAnswers;
  /** Of the first `top` rows under Fit order, how many are marked, and how many below them. */
  counts: { top: number; marked: number; below: number };
  answer: (cwid: string, verdict: FeedbackMarkVerdict) => void;
  /** The optional follow-ups to an answer: the reason, "Before this search", the note. */
  follow: (cwid: string, patch: Partial<Omit<FeedbackMark, "verdict">>) => void;
  clear: (cwid: string) => void;
  /** Sends the last save again; `""` for the search-level answers. */
  retry: (id: string) => void;
  answerSearch: (patch: Partial<SearchAnswers>) => void;
};

const NO_ANSWERS: SearchAnswers = { verdict: null, realRequest: null, missing: [], comment: null };

/**
 * The signed-in user's feedback on one search under one purpose. Null until it has loaded, and
 * whenever feedback is not offered: no `user` (the flag is off), no retained search, or the
 * route says it is not available to this person.
 */
export function useMatchaFeedback({
  user,
  submissionId,
  purpose,
  weights,
  fitRows,
}: {
  /** Who the on/off choice is remembered for. Absent: the flag is off. */
  user: string | undefined;
  submissionId: string | null;
  purpose: MatchaPurpose;
  /** The slider values now, stored with each answer. */
  weights: Record<string, unknown>;
  /** The rows shown, in Fit order whatever the sort. */
  fitRows: readonly FeedbackRow[];
}): MatchaFeedback | null {
  const key = user && submissionId ? `${submissionId}|${purpose}` : null;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  // The list only renders after a client fetch, so reading localStorage here is safe.
  const [choice, setChoice] = useState<boolean | null>(() => {
    if (!user || typeof window === "undefined") return null;
    const v = window.localStorage.getItem(feedbackKey(user));
    return v === "1" ? true : v === "0" ? false : null;
  });
  const [failedIds, setFailedIds] = useState<ReadonlySet<string>>(new Set());
  const [saved, setSaved] = useState<{ cwid: string; fading: boolean } | null>(null);
  /** The last save per person (or search), for Retry, and its turn, so a slow earlier reply
   *  never overwrites the state of a later save. */
  const ops = useRef(new Map<string, Op>());
  const turns = useRef(new Map<string, number>());

  useEffect(() => {
    if (!key || !submissionId) return;
    let stale = false;
    const none: Loaded = {
      key,
      available: false,
      participant: false,
      viewAs: false,
      marks: new Map(),
      search: NO_ANSWERS,
    };
    void (async () => {
      try {
        const r = await fetch(
          `${API}?submissionId=${encodeURIComponent(submissionId)}&purpose=${encodeURIComponent(purpose)}`,
          { credentials: "same-origin" },
        );
        const data = r.ok ? ((await r.json()) as FeedbackGetResponse) : null;
        if (stale) return;
        if (!data?.ok || !data.available) return setLoaded(none);
        setLoaded({
          key,
          available: true,
          participant: data.participant,
          viewAs: data.viewAs,
          marks: new Map(
            data.marks.map((m) => [
              m.cwid,
              { verdict: m.verdict, reason: m.reason, familiarity: m.familiarity, note: m.note },
            ]),
          ),
          search: data.search
            ? {
                verdict: data.search.verdict,
                realRequest: data.search.realRequest,
                missing: data.search.missing,
                comment: data.search.comment,
              }
            : NO_ANSWERS,
        });
      } catch {
        if (!stale) setLoaded(none);
      }
    })();
    return () => {
      stale = true;
    };
    // `submissionId` and `purpose` are both in `key`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  // "Saved" shows for a second, fades, then goes.
  useEffect(() => {
    if (!saved) return;
    const t = setTimeout(
      () => setSaved(saved.fading ? null : { ...saved, fading: true }),
      saved.fading ? 400 : 1000,
    );
    return () => clearTimeout(t);
  }, [saved]);

  const current = loaded && loaded.key === key && loaded.available ? loaded : null;
  const marks = current?.marks;
  const counts = useMemo(() => {
    const top = topRows(fitRows);
    const has = (r: FeedbackRow) => marks?.has(r.cwid) ?? false;
    const marked = top.filter(has).length;
    return { top: top.length, marked, below: fitRows.filter(has).length - marked };
  }, [fitRows, marks]);
  const failed = useMemo(() => {
    const prefix = `${key}|`;
    return new Set(
      [...failedIds].filter((id) => id.startsWith(prefix)).map((id) => id.slice(prefix.length)),
    );
  }, [failedIds, key]);

  if (!current || !key || !user) return null;
  const on = choice ?? current.participant;

  const update = (patch: Partial<Pick<Loaded, "marks" | "search">>) =>
    setLoaded((prev) => (prev && prev.key === key ? { ...prev, ...patch } : prev));

  /** Saves in the background. The choice is already on screen; a failure leaves it there, shown
   *  as not saved, with the request kept for Retry. */
  function send(id: string, op: Op) {
    const full = `${key}|${id}`;
    const turn = (turns.current.get(full) ?? 0) + 1;
    turns.current.set(full, turn);
    ops.current.set(full, op);
    void (async () => {
      let ok = false;
      try {
        const r = await fetch(API, {
          method: op.method,
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify(op.body),
        });
        ok = r.ok;
      } catch {
        /* shown as not saved */
      }
      if (turns.current.get(full) !== turn) return;
      setFailedIds((prev) => {
        const next = new Set(prev);
        if (ok) next.delete(full);
        else next.add(full);
        return next;
      });
      // Nothing says "Saved" beside a person whose answer was just cleared.
      if (ok && id !== SEARCH && op.method === "PUT") setSaved({ cwid: id, fading: false });
    })();
  }

  /** What the run showed, sent with every save. */
  const shown = () => ({
    submissionId,
    purpose,
    weights,
    top10Shown: topRows(fitRows).map((r) => r.cwid),
  });

  // Every save carries the whole answer, so one that follows a failed save also repairs it.
  function putMark(cwid: string, mark: FeedbackMark) {
    const i = fitRows.findIndex((r) => r.cwid === cwid);
    // Only a person in the list can be marked: the mark stores their place in it.
    if (i < 0 || current?.viewAs) return;
    update({ marks: new Map(current?.marks).set(cwid, mark) });
    send(cwid, {
      method: "PUT",
      body: {
        ...shown(),
        cwid,
        verdict: mark.verdict,
        // The place under Fit order among the rows shown, never the A to Z place.
        fitPosition: i + 1,
        tierShown: fitRows[i].tier,
        reason: mark.verdict === "no" ? mark.reason : null,
        familiarity: mark.verdict === "no" ? null : mark.familiarity,
        note: mark.note,
      },
    });
  }

  return {
    key,
    on,
    toggle: () => {
      window.localStorage.setItem(feedbackKey(user), on ? "0" : "1");
      setChoice(!on);
    },
    viewAs: current.viewAs,
    marks: current.marks,
    failed,
    saved,
    search: current.search,
    counts,
    answer: (cwid, verdict) => {
      const was = current.marks.get(cwid);
      // A second click on the pressed answer does nothing; Clear removes it.
      if (was?.verdict === verdict) return;
      putMark(cwid, {
        verdict,
        reason: verdict === "no" ? (was?.reason ?? null) : null,
        familiarity: verdict === "no" ? null : (was?.familiarity ?? null),
        note: was?.note ?? null,
      });
    },
    follow: (cwid, patch) => {
      const was = current.marks.get(cwid);
      if (was) putMark(cwid, { ...was, ...patch });
    },
    clear: (cwid) => {
      if (current.viewAs || !current.marks.has(cwid)) return;
      const next = new Map(current.marks);
      next.delete(cwid);
      update({ marks: next });
      setSaved(null);
      send(cwid, { method: "DELETE", body: { submissionId, purpose, cwid } });
    },
    retry: (id) => {
      const op = ops.current.get(`${key}|${id}`);
      if (op) send(id, op);
    },
    answerSearch: (patch) => {
      if (current.viewAs) return;
      const search = { ...current.search, ...patch };
      update({ search });
      send(SEARCH, { method: "PUT", body: { ...shown(), ...search } });
    },
  };
}

/**
 * Y, M, N answer for the open person; J and K move down and up. Only while feedback is on, with
 * no modifier held, and never while typing or while a menu or another dialog has the keyboard.
 */
export function useFeedbackKeys(
  enabled: boolean,
  onKey: (key: "y" | "m" | "n" | "j" | "k") => void,
) {
  const handler = useRef(onKey);
  useEffect(() => {
    handler.current = onKey;
  });
  useEffect(() => {
    if (!enabled) return;
    const listener = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat) return;
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      const t = e.target instanceof HTMLElement ? e.target : null;
      if (
        t?.closest(
          "input:not([type='checkbox']):not([type='radio']), textarea, select, " +
            "[contenteditable]:not([contenteditable='false']), [role='menu'], [role='listbox']",
        )
      ) {
        return;
      }
      // The detail sheet is the one dialog that takes answers.
      if (t?.closest("[role='dialog']") && !t.closest("[data-slot='matcha-detail-panel']")) return;
      const k = e.key.toLowerCase();
      if (k === "y" || k === "m" || k === "n" || k === "j" || k === "k") {
        e.preventDefault();
        handler.current(k);
      }
    };
    document.addEventListener("keydown", listener);
    return () => document.removeEventListener("keydown", listener);
  }, [enabled]);
}

function QuestionGlyph(props: React.SVGProps<SVGSVGElement>) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      {...props}
    >
      <path d="M5.8 5.6a2.3 2.3 0 1 1 3.2 2.1c-.6.3-1 .8-1 1.5v.4" />
      <path d="M8 12.6v.1" />
    </svg>
  );
}

const GLYPH = { yes: Check, maybe: QuestionGlyph, no: X } as const;
const GLYPH_COLOR: Record<FeedbackMarkVerdict, string> = {
  yes: "text-[var(--apollo-green)]",
  maybe: "text-[var(--apollo-amber)]",
  no: "text-destructive",
};

/** The user's own answer on a list row: a green check, an amber question mark or a red cross. */
export function MarkGlyph({ verdict }: { verdict: FeedbackMarkVerdict }) {
  const Glyph = GLYPH[verdict];
  return (
    <Glyph
      role="img"
      aria-label={MARK_LABEL[verdict]}
      className={`size-[13px] shrink-0 ${GLYPH_COLOR[verdict]}`}
    />
  );
}

const LINK_BUTTON =
  "text-[var(--apollo-slate)] text-xs underline underline-offset-2 disabled:opacity-50";
const HINT = "text-muted-foreground text-[11px]";
// At phone width the answers are 36px tall and the chips are padded to match.
const ANSWER =
  "inline-flex h-9 items-center gap-1.5 rounded-md border px-3.5 text-xs sm:h-[26px] sm:px-2.5 disabled:cursor-not-allowed disabled:opacity-50";
const ANSWER_PRESSED: Record<FeedbackMarkVerdict, string> = {
  yes: "border-[var(--apollo-green)] bg-[var(--apollo-green-tint)] font-medium text-[var(--apollo-green)]",
  maybe:
    "border-[var(--apollo-amber-tint-border)] bg-[var(--apollo-amber-tint)] font-medium text-[var(--apollo-amber)]",
  no: "border-[var(--apollo-red-tint-border)] bg-[var(--apollo-red-tint)] font-medium text-destructive",
};
const CHIP =
  "rounded-full border px-3 py-1.5 text-xs sm:px-2.5 sm:py-px disabled:cursor-not-allowed disabled:opacity-50";
const chipClass = (pressed: boolean) =>
  `${CHIP} ${
    pressed
      ? "border-foreground/40 bg-apollo-surface-2 font-medium"
      : "border-apollo-border-strong bg-apollo-surface"
  }`;
const TEXTAREA =
  "border-apollo-border-strong bg-apollo-surface resize-y rounded-md border px-2 py-1 text-xs";

/**
 * The feedback line in the detail panel, under the fit tier it judges and above the evidence.
 * Mounted per person, so the note box never carries from one person to the next.
 */
export function FeedbackLine({
  feedback,
  cwid,
  onNext,
}: {
  feedback: MatchaFeedback;
  cwid: string;
  /** Opens the next person without an answer. */
  onNext: () => void;
}) {
  const question = useId();
  const mark = feedback.marks.get(cwid) ?? null;
  const failed = feedback.failed.has(cwid);
  const saved = feedback.saved?.cwid === cwid ? feedback.saved : null;
  const disabled = feedback.viewAs;
  const [noteOpen, setNoteOpen] = useState(false);
  const [note, setNote] = useState(mark?.note ?? "");
  const reasonHint = REASONS.find(([k]) => k === mark?.reason)?.[2];
  return (
    <div data-slot="matcha-feedback-line" className="-mt-2 text-xs">
      <div className="flex flex-col items-start gap-1.5 sm:flex-row sm:flex-wrap sm:items-center sm:gap-2">
        <span id={question} className="text-muted-foreground">
          Would you contact this person for this request?
        </span>
        <span
          role="group"
          aria-labelledby={question}
          className="inline-flex flex-wrap items-center gap-1.5"
        >
          {(["yes", "maybe", "no"] as const).map((v) => {
            const Glyph = GLYPH[v];
            const pressed = mark?.verdict === v;
            // A failed save keeps the choice, dashed, so it does not look saved.
            const pending = pressed && failed;
            return (
              <button
                key={v}
                type="button"
                aria-pressed={pressed}
                disabled={disabled}
                data-pending={pending ? "true" : undefined}
                onClick={() => feedback.answer(cwid, v)}
                className={`${ANSWER} ${
                  pending
                    ? "border-foreground/60 bg-apollo-surface border-dashed"
                    : pressed
                      ? ANSWER_PRESSED[v]
                      : "border-apollo-border-strong bg-apollo-surface"
                }`}
              >
                <Glyph className="size-3" aria-hidden />
                {v === "yes" ? "Yes" : v === "maybe" ? "Maybe" : "No"}
              </button>
            );
          })}
          <span
            role="status"
            className={`text-[11px] text-[var(--apollo-green)] transition-opacity duration-300 empty:-ml-1.5 ${
              saved && !saved.fading ? "opacity-100" : "opacity-0"
            }`}
          >
            {saved && !failed ? "Saved" : ""}
          </span>
          {failed ? (
            <>
              <span role="alert" className="text-destructive text-[11px]">
                Not saved.
              </span>
              <button type="button" className={LINK_BUTTON} onClick={() => feedback.retry(cwid)}>
                Retry
              </button>
            </>
          ) : null}
          {mark && !failed && !disabled ? (
            <button
              type="button"
              className={LINK_BUTTON}
              onClick={() => {
                setNote("");
                setNoteOpen(false);
                feedback.clear(cwid);
              }}
            >
              Clear
            </button>
          ) : null}
        </span>
      </div>
      {disabled ? <p className={`${HINT} mt-1 mb-0 italic`}>{VIEW_AS_NOTE}</p> : null}
      {mark?.verdict === "no" ? (
        <>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <span className="text-muted-foreground">Why? (optional)</span>
            {REASONS.map(([k, label, hint]) => (
              <button
                key={k}
                type="button"
                title={hint}
                aria-pressed={mark.reason === k}
                onClick={() => feedback.follow(cwid, { reason: mark.reason === k ? null : k })}
                className={chipClass(mark.reason === k)}
              >
                {label}
              </button>
            ))}
          </div>
          {reasonHint ? (
            <p data-slot="matcha-feedback-reason-hint" className={`${HINT} mt-1 mb-0`}>
              {reasonHint}
            </p>
          ) : null}
        </>
      ) : null}
      {mark && mark.verdict !== "no" ? (
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <span className="text-muted-foreground basis-full">Before this search: (optional)</span>
          {FAMILIARITY.map(([k, label]) => (
            <button
              key={k}
              type="button"
              aria-pressed={mark.familiarity === k}
              onClick={() =>
                feedback.follow(cwid, { familiarity: mark.familiarity === k ? null : k })
              }
              className={chipClass(mark.familiarity === k)}
            >
              {label}
            </button>
          ))}
        </div>
      ) : null}
      {mark ? (
        noteOpen || mark.note ? (
          <div className="mt-2 flex flex-col gap-0.5">
            <textarea
              rows={2}
              maxLength={FEEDBACK_NOTE_MAX}
              aria-label="Note on this person for this request"
              placeholder="Note on this person for this request"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              // Saved when the box is left, like every other answer here: no Save button.
              onBlur={() => {
                const text = note.trim() || null;
                if (text !== mark.note) feedback.follow(cwid, { note: text });
              }}
              className={TEXTAREA}
            />
            <span className={HINT}>
              {PRIVATE_HINT} Up to {FEEDBACK_NOTE_MAX} characters.
            </span>
          </div>
        ) : (
          <div className="mt-1.5">
            <button type="button" className={LINK_BUTTON} onClick={() => setNoteOpen(true)}>
              Add a note (optional)
            </button>
          </div>
        )
      ) : null}
      {mark ? (
        <div className="mt-2 flex items-center justify-between gap-2">
          {/* The sheet below `lg` is a touch surface; the keys are for the side panel. */}
          <span className={`${HINT} hidden lg:inline`}>
            Keys: Y, M, N to answer · J, K to move
          </span>
          <button type="button" className={`${LINK_BUTTON} ml-auto`} onClick={onNext}>
            Next unmarked →
          </button>
        </div>
      ) : null}
    </div>
  );
}

const SEGMENT = "inline-flex overflow-hidden rounded-md border border-apollo-border-strong";
const segmentClass = (pressed: boolean) =>
  `border-l border-apollo-border-strong px-3.5 py-[7px] text-xs first:border-l-0 sm:px-3 sm:py-0.5 disabled:cursor-not-allowed disabled:opacity-50 ${
    pressed ? "bg-[var(--apollo-slate)] text-white" : "bg-apollo-surface"
  }`;
const BAR_ROW = "flex flex-wrap items-center gap-2";

/**
 * The verdict bar under the toolbar. Mount it keyed by `feedback.key`, so a new search starts
 * with its own collapsed state and comment box.
 */
export function VerdictBar({
  feedback,
  openCwid,
  inResults,
}: {
  feedback: MatchaFeedback;
  /** The person open in the detail panel: opening one after a verdict collapses the bar. */
  openCwid: string | null;
  /** A person ranked by this search, with their rank among everyone in scope. */
  inResults: (cwid: string) => { rank: number; name: string } | undefined;
}) {
  const { search, counts, viewAs } = feedback;
  const [collapsed, setCollapsed] = useState(search.verdict != null);
  const [seenOpen, setSeenOpen] = useState(openCwid);
  if (seenOpen !== openCwid) {
    setSeenOpen(openCwid);
    if (openCwid && search.verdict) setCollapsed(true);
  }
  const [comment, setComment] = useState(search.comment ?? "");
  // Names of the people named as missing: from the picker, else looked up in the directory.
  const [names, setNames] = useState<Readonly<Record<string, string>>>({});
  const nameOf = (cwid: string) => names[cwid] ?? inResults(cwid)?.name;
  const unknown = search.missing.filter((c) => !nameOf(c)).join(",");
  const [lookedUp, setLookedUp] = useState("");
  /** The lookup itself failed, which is not the same as the directory not having the person. */
  const [lookupFailed, setLookupFailed] = useState(false);
  useEffect(() => {
    if (!unknown) return;
    let stale = false;
    void (async () => {
      try {
        const r = await fetch(`/api/directory/people?cwids=${encodeURIComponent(unknown)}`, {
          credentials: "same-origin",
        });
        const data = r.ok
          ? ((await r.json()) as { people?: { cwid: string; name: string }[] })
          : null;
        if (stale) return;
        const found = Object.fromEntries((data?.people ?? []).map((p) => [p.cwid, p.name]));
        setNames((prev) => ({ ...prev, ...found }));
        setLookupFailed(data === null);
      } catch {
        if (!stale) setLookupFailed(true);
      }
      if (!stale) setLookedUp(unknown);
    })();
    return () => {
      stale = true;
    };
  }, [unknown]);

  const verdictLabel = SEARCH_VERDICTS.find(([k]) => k === search.verdict)?.[1];
  const ready = counts.top > 0 && counts.marked >= counts.top && search.verdict == null;
  const counter = (
    <span
      data-slot="matcha-feedback-counter"
      className="text-muted-foreground w-full text-xs tabular-nums sm:ml-auto sm:w-auto"
    >
      Top {TOP_N}: <b className="text-foreground font-semibold">{counts.marked}</b> of {counts.top}{" "}
      marked{counts.below > 0 ? ` · ${counts.below} below` : ""}
    </span>
  );
  const box = "border-apollo-border bg-apollo-surface-2 mb-3 rounded-lg border px-3.5 py-2 text-[13px]";

  // Never collapsed over a failed save: "You rated this search" would read as saved.
  if (collapsed && verdictLabel && !feedback.failed.has(SEARCH)) {
    return (
      <div
        role="region"
        aria-label="Feedback on this search"
        data-slot="matcha-verdict-bar"
        className={box}
      >
        <div className={BAR_ROW}>
          <span className="text-muted-foreground">
            You rated this search: <b className="text-foreground font-medium">{verdictLabel}</b>
            {search.missing.length > 0 ? ` · ${search.missing.length} missing` : ""}
          </span>
          <button type="button" className={LINK_BUTTON} onClick={() => setCollapsed(false)}>
            Change
          </button>
          {search.missing.length === 0 && !search.comment ? (
            <button type="button" className={LINK_BUTTON} onClick={() => setCollapsed(false)}>
              Anyone missing? Anything to add?
            </button>
          ) : null}
          {counter}
        </div>
      </div>
    );
  }

  return (
    <div
      role="region"
      aria-label="Feedback on this search"
      data-slot="matcha-verdict-bar"
      data-ready={ready ? "true" : undefined}
      className={`${box} flex flex-col gap-2 ${
        ready ? "shadow-[inset_3px_0_0_var(--apollo-slate)]" : ""
      }`}
    >
      <div className={BAR_ROW}>
        <span>
          {ready ? <b>Top {TOP_N} marked. </b> : null}
          Did this search find the people you needed?
        </span>
        <span
          role="group"
          aria-label="Did this search find the people you needed?"
          className={SEGMENT}
        >
          {SEARCH_VERDICTS.map(([v, label]) => (
            <button
              key={v}
              type="button"
              aria-pressed={search.verdict === v}
              disabled={viewAs}
              onClick={() => {
                setCollapsed(false);
                feedback.answerSearch({ verdict: search.verdict === v ? null : v });
              }}
              className={segmentClass(search.verdict === v)}
            >
              {label}
            </button>
          ))}
        </span>
        {counter}
      </div>
      {viewAs ? (
        <div className={BAR_ROW}>
          <span className={`${HINT} italic`}>{VIEW_AS_NOTE}</span>
        </div>
      ) : (
        <div className={BAR_ROW}>
          <span className="text-muted-foreground text-xs">
            Is this a real request from your work?
          </span>
          <span
            role="group"
            aria-label="Is this a real request from your work?"
            className={SEGMENT}
          >
            {(
              [
                [true, "Yes"],
                [false, "Trying it out"],
              ] as const
            ).map(([v, label]) => (
              <button
                key={label}
                type="button"
                aria-pressed={search.realRequest === v}
                onClick={() =>
                  feedback.answerSearch({ realRequest: search.realRequest === v ? null : v })
                }
                className={segmentClass(search.realRequest === v)}
              >
                {label}
              </button>
            ))}
          </span>
        </div>
      )}
      {/* Until the first answer of any kind. */}
      {!viewAs &&
      feedback.marks.size === 0 &&
      search.verdict == null &&
      search.realRequest == null ? (
        <p data-slot="matcha-feedback-private" className={`${HINT} m-0`}>
          Your answers are private. Only the Scholars team sees them. The people you rate and
          other users never do.
        </p>
      ) : null}
      {feedback.failed.has(SEARCH) ? (
        <div className={BAR_ROW}>
          <span role="alert" className="text-destructive text-[11px]">
            Not saved.
          </span>
          <button type="button" className={LINK_BUTTON} onClick={() => feedback.retry(SEARCH)}>
            Retry
          </button>
        </div>
      ) : null}
      {search.verdict ? (
        <>
          <div className={BAR_ROW}>
            <span className="text-muted-foreground text-xs">
              Anyone missing? Add as many as you like. (optional)
            </span>
            <span className="flex min-w-0 flex-wrap items-center gap-1.5">
              {search.missing.map((cwid) => {
                const name = nameOf(cwid);
                // Not drawn while its name is still being looked up.
                if (!name && lookedUp !== unknown) return null;
                const at = inResults(cwid)?.rank;
                return (
                  <span
                    key={cwid}
                    data-slot="matcha-feedback-missing"
                    className="inline-flex items-center gap-1 rounded-full border border-[var(--apollo-slate-tint-border)] bg-[var(--apollo-slate-tint)] py-0.5 pr-1 pl-2 text-xs text-[var(--apollo-slate)]"
                  >
                    {name ?? (
                      <>
                        {lookupFailed ? "Name unavailable" : "Not in the directory"}{" "}
                        <span className="font-mono">{cwid}</span>
                      </>
                    )}
                    <span className="text-muted-foreground">
                      · {at ? `in results at rank ${at}` : "not in results"}
                    </span>
                    <button
                      type="button"
                      aria-label={`Remove ${name ?? cwid}`}
                      onClick={() =>
                        feedback.answerSearch({
                          missing: search.missing.filter((c) => c !== cwid),
                        })
                      }
                      className="px-1 leading-none"
                    >
                      &times;
                    </button>
                  </span>
                );
              })}
              {search.missing.length < FEEDBACK_MISSING_MAX ? (
                // relative z-20: the dropdown must sit above the results list's sticky header (z-10).
                <span className="relative z-20 w-64 max-w-full">
                  {/* The whole WCM directory: a missing person may have no Scholars profile. */}
                  <DirectoryPeopleTypeahead
                    value={null}
                    idPrefix="matcha-missing"
                    // Someone who has left WCM cannot be a missing match.
                    activeOnly
                    placeholder={
                      search.missing.length > 0 ? "Add another person" : "Find a person by name"
                    }
                    onChange={(person) => {
                      if (!person || search.missing.includes(person.cwid)) return;
                      setNames((prev) => ({ ...prev, [person.cwid]: person.name }));
                      feedback.answerSearch({ missing: [...search.missing, person.cwid] });
                    }}
                  />
                </span>
              ) : null}
            </span>
          </div>
          <div className={`${BAR_ROW} items-start`}>
            <span className="text-muted-foreground pt-1 text-xs">Anything else? (optional)</span>
            <span className="flex max-w-[560px] min-w-[200px] flex-1 flex-col gap-0.5">
              <textarea
                rows={2}
                maxLength={FEEDBACK_COMMENT_MAX}
                aria-label="Anything else?"
                placeholder="What worked, what was missing, what you would change"
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                onBlur={() => {
                  const text = comment.trim() || null;
                  if (text !== search.comment) feedback.answerSearch({ comment: text });
                }}
                className={TEXTAREA}
              />
              <span className={HINT}>
                {PRIVATE_HINT} Up to {FEEDBACK_COMMENT_MAX} characters.
              </span>
            </span>
          </div>
        </>
      ) : null}
    </div>
  );
}
