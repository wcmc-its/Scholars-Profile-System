"use client";

/** The saved searches behind "Recent searches": loading, relabelling and deleting them, and what the
 *  drawer has open. Opening a saved search stays in the panel, which runs it. */
import { useCallback, useEffect, useState } from "react";

import type { Submission } from "@/components/edit/matcha/recent-searches-table";

/** Whose retained searches this list holds — the SERVER's verdict, not a second one derived from
 *  the page's session (§9). `"all"` only for a superuser; everything else is the viewer's own. */
type HistoryScope = "all" | "own";

export function useSearchHistory({
  matchedText,
}: {
  /** The text that was searched, which names the open search's own entry. */
  matchedText: string;
}) {
  const [history, setHistory] = useState<Submission[]>([]);
  /** Defaults to `"own"` so a response without a `scope` never renders a submitter column the
   *  server did not authorise — the same fail-closed direction the route's `where` takes. */
  const [historyScope, setHistoryScope] = useState<HistoryScope>("own");
  // Recent-searches drawer (Matcha.dc.html) — one controlled Sheet, opened from every path.
  // Its search, scope and per-row menu/confirm state touch nothing else on the page.
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerQuery, setDrawerQuery] = useState("");
  const [drawerScope, setDrawerScope] = useState<"everyone" | "mine">("everyone");
  const [recentMenuFor, setRecentMenuFor] = useState<string | null>(null);
  const [recentConfirmFor, setRecentConfirmFor] = useState<string | null>(null);

  // #6d — the retained searches, from the SERVER. This REPLACES the old localStorage history
  // outright rather than sitting beside it: the server list does everything the private one did
  // (read back a past paste, re-run it) and adds the thing it could not — a delete that actually
  // erases the sponsor's words rather than clearing one browser. Two histories would have been
  // two sources of truth for the same question.
  //
  // §9 — THE LIST IS SCOPED SERVER-SIDE. It once carried every officer's searches to anyone on
  // this surface; a superuser still sees that, and everybody else now gets only their own. The
  // client does not filter — it renders what the route decided it may see, and `scope` says
  // which of the two lists this is.
  const loadHistory = useCallback(async () => {
    try {
      const r = await fetch("/api/edit/matcha", { credentials: "same-origin" });
      if (!r.ok) return; // a failed history load must never disturb the matcher
      const data = (await r.json()) as { submissions?: Submission[]; scope?: HistoryScope };
      setHistory(data.submissions ?? []);
      setHistoryScope(data.scope === "all" ? "all" : "own");
    } catch {
      /* offline / transient — the list is a convenience, not the product. */
    }
  }, []);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  async function deleteSubmission(id: string) {
    try {
      const r = await fetch("/api/edit/matcha", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ submissionId: id }),
      });
      if (r.ok) setHistory((prev) => prev.filter((h) => h.id !== id));
    } catch {
      /* ignore — the row stays listed, and the next load will show the truth. */
    }
  }

  /** Recent lists one entry per paste; relabel the one this run belongs to. */
  function relabelHistory(sid: string, title: string | null) {
    setHistory((prev) =>
      prev.map((h) => (h.id === sid || h.description === matchedText ? { ...h, title } : h)),
    );
  }

  function closeRecentDrawer() {
    setDrawerOpen(false);
    setRecentMenuFor(null);
    setRecentConfirmFor(null);
  }

  // The drawer's own filters. Search covers the title and the pasted text everywhere, and the
  // submitter's name only in the admin view (§10 — elsewhere the name is never shown, so matching
  // on it would surface rows for a reason the officer cannot see). Mine is offered only when the
  // server says this list holds other people's searches.
  const drawerQ = drawerQuery.trim().toLowerCase();
  const drawerRows = history.filter((h) => {
    if (historyScope === "all" && drawerScope === "mine" && h.mine !== true) return false;
    if (!drawerQ) return true;
    const hay = [h.title ?? "", h.description, historyScope === "all" ? h.submittedByName : ""]
      .join(" ")
      .toLowerCase();
    return hay.includes(drawerQ);
  });

  return {
    history,
    historyScope,
    loadHistory,
    deleteSubmission,
    relabelHistory,
    drawerOpen,
    setDrawerOpen,
    drawerQuery,
    setDrawerQuery,
    drawerScope,
    setDrawerScope,
    recentMenuFor,
    setRecentMenuFor,
    recentConfirmFor,
    setRecentConfirmFor,
    closeRecentDrawer,
    drawerRows,
  };
}
