"use client";

/**
 * "Flag for the library" (`ORCID_UNIT_ADMIN_FLAG`): a unit administrator asks
 * the librarians to look at an iD tied to someone outside their units. The
 * pair is the in-unit person's (`cwid`) and the iD; the person outside is never
 * named or sent. `POST …/decide { cwid, orcid, decision: "flag", note? }`; its
 * Undo is `POST …/undo { items: [{ cwid, flagged: [orcid] }] }`. Shown only
 * where `FlagView` is on: the flag is on and the viewer is a unit
 * administrator, not in View as.
 */
import { createContext, useContext, useState } from "react";

import { errorMessage, postBatch } from "@/components/edit/orcid-queue-api";
import { Button } from "@/components/ui/button";
import { ORCID_FLAG_NOTE_MAX, ORCID_UNDO_WINDOW_MS } from "@/lib/edit/orcid-queue";

export const FlagView = createContext(false);

export function FlagForLibrary({ cwid, orcid }: { cwid: string; orcid: string }) {
  const on = useContext(FlagView);
  const [state, setState] = useState<"idle" | "note" | "busy" | "sent">("idle");
  const [note, setNote] = useState("");
  const [at, setAt] = useState(0);
  const [error, setError] = useState<string | null>(null);
  if (!on) return null;

  const send = async () => {
    setState("busy");
    setError(null);
    try {
      const res = await fetch("/api/edit/orcid-queue/decide", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          cwid,
          orcid,
          decision: "flag",
          ...(note.trim() ? { note: note.trim() } : {}),
        }),
      });
      if (res.ok) {
        setAt(Date.now());
        return setState("sent");
      }
      const data = (await res.json().catch(() => null)) as { error?: string } | null;
      setError(
        data?.error === "dismissed"
          ? "This iD was ruled out for this person, so there is nothing to flag."
          : errorMessage(res.status, data?.error),
      );
    } catch {
      setError(errorMessage(0, undefined));
    }
    setState("note");
  };

  const undo = async () => {
    setState("busy");
    const r = await postBatch<{ ok: boolean; code?: string }>("/api/edit/orcid-queue/undo", {
      items: [{ cwid, flagged: [orcid] }],
    });
    if (r.ok && r.results[0]?.ok) {
      setNote("");
      return setState("idle");
    }
    setError(r.ok ? errorMessage(409, r.results[0]?.code) : r.message);
    setState("sent");
  };

  if (state === "sent")
    return (
      <span className="text-muted-foreground text-xs" data-testid="orcid-flag-sent">
        Flagged for the library.{" "}
        {Date.now() - at < ORCID_UNDO_WINDOW_MS ? (
          <button
            type="button"
            className="text-apollo-slate hover:underline"
            onClick={undo}
            aria-label={`Undo Flag for the library for ORCID iD ${orcid}`}
          >
            Undo
          </button>
        ) : null}
        {error ? <span className="text-destructive ml-2">{error}</span> : null}
      </span>
    );

  if (state === "idle")
    return (
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={() => setState("note")}
        data-testid="orcid-flag"
      >
        Flag for the library
      </Button>
    );

  return (
    <span className="inline-flex flex-wrap items-center gap-2" data-testid="orcid-flag-form">
      <input
        type="text"
        value={note}
        maxLength={ORCID_FLAG_NOTE_MAX}
        onChange={(e) => setNote(e.target.value)}
        placeholder="Note for the librarians (optional)"
        aria-label="Note for the librarians (optional)"
        className="border-apollo-border-strong h-8 w-64 rounded border px-2 text-sm"
      />
      <Button type="button" size="sm" onClick={send} disabled={state === "busy"}>
        Send
      </Button>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        onClick={() => {
          setError(null);
          setState("idle");
        }}
        disabled={state === "busy"}
      >
        Cancel
      </Button>
      {error ? <span className="text-destructive text-xs">{error}</span> : null}
    </span>
  );
}
