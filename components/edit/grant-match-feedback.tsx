"use client";

/**
 * "Good match" / "Not a match" beside a person matched to a grant, on a unit's Funding Opportunities
 * and "Best people for a grant". An answer shows at once and saves on the click. If the save fails,
 * the row says so and offers a retry.
 */
import { useEffect, useMemo, useRef, useState } from "react";

import {
  BAD_MATCH_REASONS,
  type BadMatchReason,
  type Feedback,
  type FeedbackAccess,
  MATCH_ANSWERS,
  type MatchAnswer,
  NOTE_MAX,
} from "@/lib/grant-match/feedback";

const PATH = "/api/edit/funding-insights/feedback";
/** A grant and a person. */
export const matchKey = (opp: string, cwid: string) => `${opp}|${cwid}`;

export type MatchFeedback = {
  viewAs: boolean;
  get: (key: string) => Feedback | undefined;
  failed: (key: string) => boolean;
  /** Null takes the answer back. */
  set: (opp: string, cwid: string, feedback: Feedback | null) => void;
  /** Kept only if the answer is still "Not a match". */
  setNote: (opp: string, cwid: string, note: string | null) => void;
  retry: (opp: string, cwid: string) => void;
};

/** `saved` may arrive after the first render. */
export function useMatchFeedback({ saved, viewAs }: FeedbackAccess): MatchFeedback {
  const before = useMemo(
    () => new Map(saved.map(({ opp, cwid, ...f }) => [matchKey(opp, cwid), f] as const)),
    [saved],
  );
  /** Answers given on this page, over the saved ones. Null = taken back. */
  const [given, setGiven] = useState<ReadonlyMap<string, Feedback | null>>(new Map());
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  /** The latest answer for each row, and the rows with a request out. */
  const wanted = useRef(new Map<string, Feedback | null>());
  const busy = useRef(new Set<string>());

  /** One request at a time for each row, so an earlier click can't be saved over a later one. */
  async function save(opp: string, cwid: string) {
    const key = matchKey(opp, cwid);
    if (busy.current.has(key)) return;
    busy.current.add(key);
    let sent: Feedback | null;
    let ok: boolean;
    do {
      sent = wanted.current.get(key) ?? null;
      ok = await fetch(PATH, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ opportunityId: opp, cwid, ...(sent ?? { answer: null }) }),
      }).then(
        (r) => r.ok,
        () => false,
      );
    } while (sent !== (wanted.current.get(key) ?? null));
    busy.current.delete(key);
    setFailed((had) => {
      const next = new Set(had);
      if (ok) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function set(opp: string, cwid: string, feedback: Feedback | null) {
    if (viewAs) return;
    const key = matchKey(opp, cwid);
    wanted.current.set(key, feedback);
    setGiven((had) => new Map(had).set(key, feedback));
    void save(opp, cwid);
  }

  return {
    viewAs,
    get: (key) => (given.has(key) ? (given.get(key) ?? undefined) : before.get(key)),
    failed: (key) => failed.has(key),
    set,
    setNote: (opp, cwid, note) => {
      const key = matchKey(opp, cwid);
      const now = wanted.current.has(key) ? wanted.current.get(key) : before.get(key);
      if (now?.answer === "bad") set(opp, cwid, { ...now, note });
    },
    retry: (opp, cwid) => void save(opp, cwid),
  };
}

const BUTTON =
  "rounded-lg border text-[13px] font-medium whitespace-nowrap disabled:cursor-not-allowed disabled:opacity-50";
const look = (on: boolean) =>
  on
    ? "border-foreground bg-foreground text-background"
    : "border-apollo-border-strong bg-apollo-surface text-foreground";

type Row = { fb: MatchFeedback; opp: string; cwid: string; name: string };

/** The two answers. A second click on the chosen one takes it back. */
export function MatchAnswerButtons({ fb, opp, cwid, name }: Row) {
  const chosen = fb.get(matchKey(opp, cwid))?.answer;
  return (
    <div role="group" aria-label={`Is ${name} a match?`} className="flex gap-1.5">
      {(Object.keys(MATCH_ANSWERS) as MatchAnswer[]).map((answer) => (
        <button
          key={answer}
          type="button"
          aria-pressed={chosen === answer}
          disabled={fb.viewAs}
          onClick={() =>
            fb.set(opp, cwid, chosen === answer ? null : { answer, reason: null, note: null })
          }
          className={`${BUTTON} ${look(chosen === answer)} h-9 px-3`}
        >
          {MATCH_ANSWERS[answer]}
        </button>
      ))}
    </div>
  );
}

/** Saves on leaving the field, and when it goes away with the dialog it sits in. */
function NoteInput({ name, note, save }: { name: string; note: string | null; save: (note: string | null) => void }) {
  const draft = useRef(note);
  const saved = useRef(note);
  const flush = () => {
    if (draft.current === saved.current) return;
    saved.current = draft.current;
    save(draft.current);
  };
  const latest = useRef(flush);
  useEffect(() => {
    latest.current = flush;
  });
  useEffect(() => () => latest.current(), []);
  return (
    <input
      defaultValue={note ?? ""}
      maxLength={NOTE_MAX}
      aria-label={`Note on ${name}, optional`}
      placeholder="Add a note, optional"
      onChange={(e) => (draft.current = e.target.value.trim() || null)}
      onKeyDown={(e) => (e.key === "Enter" ? flush() : null)}
      onBlur={flush}
      className="border-apollo-border-strong bg-apollo-surface h-9 w-full max-w-[460px] rounded-lg border px-2.5 text-[13px]"
    />
  );
}

/** Under the row: why it isn't a match, and a save that failed. Nothing until there is one of them. */
export function MatchFollowUp({ fb, opp, cwid, name }: Row) {
  const key = matchKey(opp, cwid);
  const now = fb.get(key);
  return (
    <>
      {now?.answer === "bad" ? (
        <div className="mt-2 space-y-2">
          <div
            role="group"
            aria-label={`Why isn’t ${name} a match? Optional`}
            className="flex flex-wrap items-center gap-1.5"
          >
            <span aria-hidden className="text-muted-foreground mr-1 text-[13px]">
              Why? Optional
            </span>
            {(Object.keys(BAD_MATCH_REASONS) as BadMatchReason[]).map((reason) => (
              <button
                key={reason}
                type="button"
                aria-pressed={now.reason === reason}
                onClick={() =>
                  fb.set(opp, cwid, { ...now, reason: now.reason === reason ? null : reason })
                }
                className={`${BUTTON} ${look(now.reason === reason)} min-h-8 px-2.5`}
              >
                {BAD_MATCH_REASONS[reason]}
              </button>
            ))}
          </div>
          <NoteInput name={name} note={now.note} save={(note) => fb.setNote(opp, cwid, note)} />
        </div>
      ) : null}
      {fb.failed(key) ? (
        <p role="alert" className="text-apollo-amber mt-1.5 text-[13px]">
          That didn&rsquo;t save.{" "}
          <button
            type="button"
            onClick={() => fb.retry(opp, cwid)}
            className="font-medium underline"
          >
            Try again
          </button>
        </p>
      ) : null}
    </>
  );
}
