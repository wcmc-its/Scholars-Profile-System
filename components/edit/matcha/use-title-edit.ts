"use client";

/** The open search's title and requester: what the officer typed over the generated ones, and the
 *  saves. Composing the generated title stays in the panel, which has the concepts it is made of. */
import { type RefObject, useState } from "react";

import { topicTitle } from "@/components/edit/matcha/request-strip";
import { TITLE_ORG_JOIN } from "@/lib/api/matcha-contract";

export function useTitleEdit({
  submissionId,
  briefSubRef,
  relabelHistory,
}: {
  submissionId: string | null;
  /** The search on screen now, read after a save returns (`useBriefs`). */
  briefSubRef: RefObject<string | null>;
  relabelHistory: (sid: string, title: string | null) => void;
}) {
  const [titleOverride, setTitleOverride] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [renameError, setRenameError] = useState(false);
  // Who is asking: the extractor's requester (same call as the title) and the officer's
  // correction of it (PATCH `{ submissionId, requester }`). The title reads "{requester} — {focus}".
  const [requester, setRequester] = useState<string | undefined>(undefined);
  const [requesterOverride, setRequesterOverride] = useState<string | null>(null);
  const [editingRequester, setEditingRequester] = useState(false);
  const [requesterDraft, setRequesterDraft] = useState("");
  const [requesterError, setRequesterError] = useState(false);
  // Revised "Edit request": the search with the new text ran, but the title or requester typed
  // with it could not be saved onto it.
  const [requestEditFailed, setRequestEditFailed] = useState(false);
  const effectiveRequester = requesterOverride ?? requester;

  /** Rename the search (PATCH /api/edit/matcha). Empty reverts to the generated title (with the
   *  officer's requester, when they set one — the server composes it). */
  async function saveTitle(generated: string) {
    const sid = submissionId;
    if (!sid) return;
    const trimmed = titleDraft.trim();
    const title = trimmed === generated ? "" : trimmed;
    setRenameError(false);
    try {
      const r = await fetch("/api/edit/matcha", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ submissionId: sid, title }),
      });
      if (!r.ok) {
        setRenameError(true);
        return;
      }
      const data = (await r.json()) as { title?: string | null; titleOverride?: string | null };
      setTitleOverride(data.titleOverride ?? null);
      setRenaming(false);
      relabelHistory(sid, data.title ?? null);
    } catch {
      setRenameError(true);
    }
  }

  /** Correct who is asking (PATCH /api/edit/matcha `{ submissionId, requester }`). Empty reverts
   *  to the model's requester. The server keeps the visible title in step unless it was Renamed. */
  async function saveRequester() {
    const sid = submissionId;
    if (!sid) return;
    const trimmed = requesterDraft.trim();
    setRequesterError(false);
    try {
      const r = await fetch("/api/edit/matcha", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          submissionId: sid,
          requester: trimmed === requester ? "" : trimmed,
        }),
      });
      if (!r.ok) {
        setRequesterError(true);
        return;
      }
      const data = (await r.json()) as {
        title?: string | null;
        titleOverride?: string | null;
        requester?: string | null;
        requesterOverride?: string | null;
      };
      setTitleOverride(data.titleOverride ?? null);
      setRequesterOverride(data.requesterOverride ?? null);
      setEditingRequester(false);
      relabelHistory(sid, data.title ?? null);
    } catch {
      setRequesterError(true);
    }
  }

  /** Saves an "Edit request" title and requester onto the search `at` describes: the requester
   *  first, then the title, because the requester PATCH can rewrite the title. `next.title` is
   *  the topic as the strip shows it, without the "<requester> — " lead, so a new requester never
   *  leaves the old one's name in the stored title. A field left out is left alone, and only what
   *  changed is sent, so an untouched title is never frozen as a rename. Never runs a search. */
  async function applyRequestEdit(
    at: {
      sid: string;
      /** The requester read from the request, and the one in force (the officer's, else that). */
      requester: string | undefined;
      effectiveRequester: string | undefined;
      /** The title in force: the rename, else the generated one. */
      storedTitle: string;
      /** The generated title under a given requester: what shows when there is no rename. */
      generatedFor: (requester: string) => string;
    },
    next: { title?: string; requester?: string },
  ): Promise<boolean> {
    const { sid, requester, effectiveRequester, storedTitle } = at;
    const patch = async (body: Record<string, unknown>) => {
      const r = await fetch("/api/edit/matcha", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ submissionId: sid, ...body }),
      });
      if (!r.ok) throw new Error(`patch ${r.status}`);
      return (await r.json()) as {
        title?: string | null;
        titleOverride?: string | null;
        requesterOverride?: string | null;
      };
    };
    // A reply that lands after another search has taken the screen still relabels its own
    // entry under Recent, but never writes its title or requester onto the newer search.
    const live = () => briefSubRef.current === sid;
    try {
      const nextRequester =
        next.requester === undefined ? (effectiveRequester ?? "") : next.requester.trim();
      const hadLead = topicTitle(storedTitle, effectiveRequester) !== storedTitle;
      // Who is asking once this saves: an emptied field returns to the one read from the request.
      const requesterAfter = nextRequester || requester || "";
      const generatedAfter = at.generatedFor(requesterAfter);
      // The title as it stands after each PATCH, from the response and not from this render.
      let titleNow = storedTitle;
      if (nextRequester !== (effectiveRequester ?? "")) {
        const data = await patch({ requester: nextRequester === requester ? "" : nextRequester });
        if (live()) {
          setTitleOverride(data.titleOverride ?? null);
          setRequesterOverride(data.requesterOverride ?? null);
        }
        relabelHistory(sid, data.title ?? null);
        titleNow = data.titleOverride ?? generatedAfter;
      }
      const nextTopic = next.title?.trim();
      if (nextTopic !== undefined && nextTopic !== topicTitle(titleNow, requesterAfter)) {
        const full =
          nextTopic && hadLead && requesterAfter
            ? `${requesterAfter}${TITLE_ORG_JOIN}${nextTopic}`
            : nextTopic;
        const data = await patch({ title: full === generatedAfter ? "" : full });
        if (live()) setTitleOverride(data.titleOverride ?? null);
        relabelHistory(sid, data.title ?? null);
      }
      return true;
    } catch {
      return false;
    }
  }

  return {
    titleOverride,
    setTitleOverride,
    renaming,
    setRenaming,
    titleDraft,
    setTitleDraft,
    renameError,
    setRenameError,
    requester,
    setRequester,
    requesterOverride,
    setRequesterOverride,
    effectiveRequester,
    editingRequester,
    setEditingRequester,
    requesterDraft,
    setRequesterDraft,
    requesterError,
    setRequesterError,
    requestEditFailed,
    setRequestEditFailed,
    saveTitle,
    saveRequester,
    applyRequestEdit,
  };
}
