"use client";

/**
 * Report 22's row action: "Not the same person" (with an optional why), or Undo
 * on a pair already marked. Posts to `/api/edit/identity-links`, then refreshes
 * the page so the pair moves between the two lists and the counts follow.
 */
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";

const REFUSED: Record<string, string> = {
  not_found: "This pair has changed. Reload the page.",
  known_pair: "The directory records this pair, so it has to be fixed there.",
  not_superuser: "Only a superuser can do this.",
  impersonation_refused: "Stop viewing as someone else first.",
};

export function IdentityLinkDecide({
  cwid,
  netid,
  who,
  dismissed,
  noteMax,
}: {
  cwid: string;
  netid: string;
  /** The scholar's name, for the button's accessible label. */
  who: string;
  dismissed: boolean;
  noteMax: number;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [refreshing, startRefresh] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const busy = saving || refreshing;

  async function send(decision: "dismiss" | "restore") {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/edit/identity-links", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ cwid, netid, decision, ...(note.trim() ? { note } : {}) }),
      });
      if (res.ok) startRefresh(() => router.refresh());
      else {
        const data = (await res.json().catch(() => null)) as { error?: string } | null;
        setError(REFUSED[data?.error ?? ""] ?? "That did not save. Try again.");
      }
    } catch {
      setError("That did not save. Try again.");
    }
    setSaving(false);
  }

  return (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      {dismissed ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          aria-label={`Undo: ${who} and ${netid}`}
          onClick={() => send("restore")}
        >
          Undo
        </Button>
      ) : !open ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={`Not the same person: ${who} and ${netid}`}
          onClick={() => setOpen(true)}
        >
          Not the same person
        </Button>
      ) : (
        <form
          className="flex w-full flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void send("dismiss");
          }}
        >
          <input
            autoFocus
            type="text"
            value={note}
            maxLength={noteMax}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Why (optional)"
            aria-label="Why they are not the same person (optional)"
            className="border-apollo-border-strong bg-apollo-surface h-8 min-w-0 flex-1 rounded-md border px-2.5 text-sm"
          />
          <Button type="submit" variant="apollo" size="sm" disabled={busy}>
            Save
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => setOpen(false)}
          >
            Cancel
          </Button>
        </form>
      )}
      {error && (
        <span role="alert" className="text-destructive text-[13px]">
          {error}
        </span>
      )}
    </div>
  );
}
