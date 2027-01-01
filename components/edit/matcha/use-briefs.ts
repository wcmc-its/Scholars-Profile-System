"use client";

/** The open search's briefs: loading the saved ones, drafting, and saving edits. The report prompt,
 *  the email dialogs and what "Draft briefs" targets stay in the panel. */
import { useRef, useState } from "react";

import type { BriefPatch, BriefState } from "@/components/edit/matcha/brief-panel";
import type { BriefRecords, BriefWire } from "@/lib/edit/matcha-brief-types";
import type { MatchaBriefStyle } from "@/lib/edit/matcha-purposes";
import { readOverviewStream } from "@/lib/edit/overview-stream";

/** Draft requests in flight at once (one POST per PI, rows fill in as each lands). */
const BRIEF_CONCURRENCY = 4;

export function useBriefs({
  matchaBrief,
  submissionId,
  briefStyle,
}: {
  matchaBrief: boolean;
  submissionId: string | null;
  /** The style the current purpose's briefs are written in. */
  briefStyle: MatchaBriefStyle;
}) {
  const [briefMap, setBriefMap] = useState<ReadonlyMap<string, BriefWire>>(new Map());
  const [briefRecords, setBriefRecords] = useState<Readonly<Record<string, BriefRecords>>>({});
  const [briefDrafting, setBriefDrafting] = useState<ReadonlySet<string>>(new Set());
  const [briefFailed, setBriefFailed] = useState<ReadonlySet<string>>(new Set());
  // Fail closed: no Draft/Edit controls until the GET says this viewer may write.
  const [briefCanEdit, setBriefCanEdit] = useState(false);
  /** The oldest saved brief's date when briefs were LOADED (a replay), else null. */
  const [briefsSavedAt, setBriefsSavedAt] = useState<string | null>(null);
  // `${submissionId}|${style}` once that search's saved briefs in that style are on screen: the
  // signal `autoDraft` waits for, so it never redrafts a write-up that was already saved.
  const [briefsLoadedKey, setBriefsLoadedKey] = useState<string | null>(null);
  // `${submissionId}|${style}` set by a search that just finished under an `autoDraft` purpose:
  // the only thing that lets `autoDraft` fire. A purpose switch or an "Open results" replay never
  // arms it, so neither spends a draft without a click.
  const autoDraftArmedRef = useRef<string | null>(null);
  // The submission a draft belongs to — a result landing after a new search is dropped.
  const briefSubRef = useRef<string | null>(null);
  // The style the loaded briefs are written in (the search's purpose names it). A reply for
  // another style, such as a draft started before a purpose switch, is dropped the same way.
  const briefStyleRef = useRef<MatchaBriefStyle>(briefStyle);
  const briefLive = (sid: string, style: MatchaBriefStyle) =>
    briefSubRef.current === sid && briefStyleRef.current === style;
  const briefQueueRef = useRef<{ cwid: string; sid: string; style: MatchaBriefStyle }[]>([]);
  const briefActiveRef = useRef(0);
  const briefInflightRef = useRef<Set<string>>(new Set());

  /** A new run: forget the last run's briefs and drafts, then (flag on) load the paste's saved
   *  briefs — a replay from Recent shows them with no click. Briefs are keyed on the PASTE, so
   *  a fresh paste simply comes back empty. */
  function resetBriefs(sid: string | null, style: MatchaBriefStyle = briefStyle, load = true) {
    briefSubRef.current = sid;
    briefStyleRef.current = style;
    briefQueueRef.current = [];
    setBriefMap(new Map());
    setBriefRecords({});
    setBriefDrafting(new Set());
    setBriefFailed(new Set());
    setBriefCanEdit(false);
    setBriefsSavedAt(null);
    setBriefsLoadedKey(null);
    autoDraftArmedRef.current = null;
    if (matchaBrief && sid && load) void loadBriefs(sid);
  }

  async function loadBriefs(sid: string) {
    const style = briefStyleRef.current;
    try {
      const r = await fetch(`/api/edit/matcha/brief?submissionId=${encodeURIComponent(sid)}`, {
        credentials: "same-origin",
      });
      if (!r.ok || !briefLive(sid, style)) return;
      const data = (await r.json()) as {
        briefs?: BriefWire[];
        records?: Record<string, BriefRecords>;
        canEdit?: boolean;
        style?: MatchaBriefStyle;
      };
      // A reply in another style (the server had not yet seen a purpose switch) shows nothing.
      if (!briefLive(sid, style) || (data.style !== undefined && data.style !== style)) return;
      const list = data.briefs ?? [];
      // Merge, never replace: a draft the officer started before this GET returned must survive it.
      setBriefMap((prev) => {
        const next = new Map(list.map((b) => [b.cwid, b] as const));
        for (const [k, v] of prev) next.set(k, v);
        return next;
      });
      setBriefRecords((prev) => ({ ...(data.records ?? {}), ...prev }));
      setBriefCanEdit(data.canEdit === true);
      setBriefsSavedAt(
        list.length > 0 ? list.map((b) => b.draftedAt).reduce((a, b) => (a < b ? a : b)) : null,
      );
      setBriefsLoadedKey(`${sid}|${style}`);
    } catch {
      /* the briefs are an add-on; a failed load leaves the results untouched */
    }
  }

  /** Queue PIs for drafting. One POST per PI, `BRIEF_CONCURRENCY` in flight across every caller
   *  (toolbar and per-card), each row filling in as its own stream's result lands. */
  function enqueueBriefs(cwids: readonly string[]) {
    const sid = submissionId;
    if (!sid || !briefCanEdit) return;
    const queued = new Set(briefQueueRef.current.map((j) => j.cwid));
    const fresh = cwids.filter((c) => !briefInflightRef.current.has(c) && !queued.has(c));
    if (fresh.length === 0) return;
    setBriefDrafting((prev) => new Set([...prev, ...fresh]));
    setBriefFailed((prev) => new Set([...prev].filter((c) => !fresh.includes(c))));
    const style = briefStyleRef.current;
    briefQueueRef.current.push(...fresh.map((cwid) => ({ cwid, sid, style })));
    pumpBriefs();
  }

  function pumpBriefs() {
    while (briefActiveRef.current < BRIEF_CONCURRENCY && briefQueueRef.current.length > 0) {
      const job = briefQueueRef.current.shift()!;
      briefActiveRef.current += 1;
      briefInflightRef.current.add(job.cwid);
      void draftOneBrief(job).finally(() => {
        briefActiveRef.current -= 1;
        briefInflightRef.current.delete(job.cwid);
        pumpBriefs();
      });
    }
  }

  async function draftOneBrief({
    cwid,
    sid,
    style,
  }: {
    cwid: string;
    sid: string;
    style: MatchaBriefStyle;
  }) {
    let ok = false;
    try {
      const r = await fetch("/api/edit/matcha/brief", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ submissionId: sid, cwids: [cwid] }),
      });
      if (r.ok) {
        // NDJSON (`editOkStream`): progress lines, padded heartbeats, then one result line. The
        // overview generator's reader skips blanks and returns the result line.
        const result = await readOverviewStream(r, () => {});
        if (result?.ok && briefLive(sid, style)) {
          const brief = (result.briefs as BriefWire[] | undefined)?.find((b) => b.cwid === cwid);
          const records = (result.records as Record<string, BriefRecords> | undefined)?.[cwid];
          if (brief) {
            ok = true;
            setBriefMap((prev) => new Map(prev).set(cwid, brief));
            if (records) setBriefRecords((prev) => ({ ...prev, [cwid]: records }));
          }
        }
      }
    } catch {
      /* reported as failed below */
    }
    if (!briefLive(sid, style)) return;
    setBriefDrafting((prev) => {
      const next = new Set(prev);
      next.delete(cwid);
      return next;
    });
    if (!ok) setBriefFailed((prev) => new Set(prev).add(cwid));
  }

  async function patchBrief(cwid: string, patch: BriefPatch): Promise<boolean> {
    const sid = submissionId;
    if (!sid) return false;
    const style = briefStyleRef.current;
    try {
      const r = await fetch("/api/edit/matcha/brief", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ submissionId: sid, cwid, ...patch }),
      });
      if (!r.ok) return false;
      const data = (await r.json()) as { brief?: BriefWire };
      if (!data.brief || !briefLive(sid, style)) return false;
      const brief = data.brief;
      setBriefMap((prev) => new Map(prev).set(cwid, brief));
      return true;
    } catch {
      return false;
    }
  }

  function briefStateFor(cwid: string): BriefState {
    if (briefDrafting.has(cwid)) return { kind: "drafting" };
    const brief = briefMap.get(cwid);
    if (brief) return { kind: "ready", brief };
    if (briefFailed.has(cwid)) return { kind: "failed" };
    return { kind: "none" };
  }

  return {
    briefMap,
    briefRecords,
    briefDrafting,
    briefFailed,
    briefCanEdit,
    briefsSavedAt,
    briefsLoadedKey,
    // Refs, because the panel reads them after an await, when its own render's values are stale.
    briefSubRef,
    briefStyleRef,
    autoDraftArmedRef,
    briefLive,
    resetBriefs,
    loadBriefs,
    enqueueBriefs,
    patchBrief,
    briefStateFor,
  };
}
