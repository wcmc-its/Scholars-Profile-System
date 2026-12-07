"use client";

/**
 * The ORCID queue's Confirmed view (mode "Confirmed"): the iDs already on file,
 * for rechecking where the evidence is weak. Master–detail like the queue.
 *
 * The list loads "Worth rechecking" (`GET /api/edit/orcid-queue/confirmed`): an
 * iD that can be acted on here, has at least one reason to recheck, and has not
 * been marked Still correct since its evidence last changed. "All confirmed" is
 * fetched only when asked for (`?view=all`). How confirmed, Evidence now,
 * Rechecked, the search and the sort run here over the loaded rows.
 *
 * The right panel loads the selected scholar's card
 * (`GET /api/edit/orcid-queue/confirmed/scholar`): the iD on file, who confirmed
 * it and how, the evidence then and now, the reasons to recheck, then the
 * queue's own evidence row for the iD. Still correct (C) and Remove (X, asked
 * twice: it cannot be undone here) post to `/api/edit/orcid-queue/recheck`. An
 * iD the person confirmed themselves is read-only. Imports only the pure
 * `@/lib/edit/orcid-confirmed` and `@/lib/edit/orcid-queue`.
 *
 * `ORCID_COMPARE_VIEW` (the `CompareView` context): the tab as the design draws
 * it. The same state, routes and two writes; the "Why" chips, the grouped list,
 * the then-and-now panels, the two-scholar table and the publications block
 * are in `on-file.tsx` and take the place of the older pieces here. Off, this
 * file renders exactly what it did.
 *
 * Under the same flag both writes can be undone for `ORCID_UNDO_WINDOW_MS`
 * (`POST /api/edit/orcid-queue/undo`, `{ cwid, rechecked | removed }`): "Undo"
 * on the line that replaces the decision bar, and Z for the last decision made
 * here while this tab is showing. So Remove writes on the first press. The
 * offer ends with the window or a refusal that will not change; a failed write
 * keeps it.
 *
 * Under the same flag, "Move to <the other scholar>" (M): shown first in the
 * decision bar when the card has an "Also fits" scholar, and names the one
 * whose column is showing. One write (`recheck`, `{ action: "move", to }`): the
 * iD comes off this person and is confirmed for the other, or neither. Undone
 * like the other two (`{ cwid, moved, to }`), both people at once.
 *
 * Under the same flag, "Replace with another iD…" (R) writes nothing: it opens
 * the person where Replace already works. With other iDs open for them, To
 * review (its compare card has Replace); with none, the look-up's person card
 * (`ORCID_LOOKUP` and `ORCID_LOOKUP_SEARCH`), to search ORCID and send a record
 * to the queue. Neither: not offered. The Department filter is over the
 * primary department each list row already carries.
 */
import { Check, ChevronDown, Lock, Search } from "lucide-react";
import Link from "next/link";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { FacetPopover, type FacetDef } from "@/components/edit/facet-popover";
import { errorMessage, postBatch } from "@/components/edit/orcid-queue-api";
import { CandidateRow, GRID } from "@/components/edit/orcid-queue/candidate-row";
import {
  confirmedLine,
  dateOnly,
  OnFileChip,
  OnFileEvidence,
  OnFileList,
  person,
  type RecheckOutcome,
  shownFit,
  ThenNow,
  WhyChips,
} from "@/components/edit/orcid-queue/on-file";
import {
  CARD,
  CHIP,
  dateTime,
  EvidenceMeter,
  EYEBROW,
  fmt,
  isTypingTarget,
  Kbd,
  LINK,
  MONO,
  plural,
  TierChip,
  useCompareView,
} from "@/components/edit/orcid-queue/shared";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ORCID_URL_PREFIX } from "@/lib/edit/orcid";
import {
  compareConfirmed,
  EMPTY_ORCID_CONFIRMED_FILTER,
  groupConfirmed,
  howGroup,
  isOrcidConfirmedHowGroup,
  matchesConfirmedFilter,
  ORCID_CONFIRMED_BY_AUTO,
  ORCID_CONFIRMED_BY_LABEL,
  ORCID_CONFIRMED_BY_PERSON,
  ORCID_CONFIRMED_HOW_GROUP_LABEL,
  ORCID_CONFIRMED_HOW_GROUPS,
  ORCID_CONFIRMED_NOT_SCORED,
  ORCID_CONFIRMED_SORT_LABEL,
  ORCID_CONFIRMED_SORTS,
  ORCID_RECHECK_REASON_LABEL,
  type OrcidAlsoFits,
  type OrcidConfirmedCard,
  type OrcidConfirmedEvidence,
  type OrcidConfirmedFilter,
  type OrcidConfirmedGroup,
  type OrcidConfirmedHowGroup,
  type OrcidConfirmedList,
  type OrcidConfirmedListView,
  type OrcidConfirmedRow,
  type OrcidConfirmedSort,
  type OrcidRecheckReasonDetail,
} from "@/lib/edit/orcid-confirmed";
import {
  bandLabel,
  isOrcidQueueBand,
  ORCID_QUEUE_BANDS,
  ORCID_UNDO_WINDOW_MS,
  pmCurateHref,
  tierLabel,
  type OrcidQueueRow,
} from "@/lib/edit/orcid-queue";
import { profilePath } from "@/lib/profile-url";
import { cn } from "@/lib/utils";

type Outcome = RecheckOutcome;

const without = <T,>(m: Record<string, T>, key: string): Record<string, T> =>
  Object.fromEntries(Object.entries(m).filter(([k]) => k !== key));

const SHOW_LABEL: Record<OrcidConfirmedListView, string> = {
  recheck: "Worth rechecking",
  all: "All confirmed",
};

const CORAL_CHIP =
  "border-apollo-coral-tint-border bg-apollo-coral-tint text-apollo-coral-foreground";
const AMBER_CHIP = "border-apollo-amber-tint-border bg-apollo-amber-tint text-apollo-amber";

/** "Moderate now", "Thin evidence now", or "Not scored yet". `compare`: the
 *  four-label scale (`ORCID_COMPARE_VIEW`). */
const evidenceNow = (
  r: Pick<OrcidConfirmedRow, "band" | "competitor" | "nameAgrees">,
  compare: boolean,
) =>
  r.band
    ? `${tierLabel({ band: r.band, competitor: r.competitor, nameAgrees: r.nameAgrees }, compare)} now`
    : ORCID_CONFIRMED_NOT_SCORED;

async function postRecheck(
  body: Record<string, unknown>,
): Promise<{ ok: true } | { ok: false; message: string }> {
  try {
    const res = await fetch("/api/edit/orcid-queue/recheck", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (res.ok) return { ok: true };
    const data = (await res.json().catch(() => null)) as { error?: string } | null;
    return { ok: false, message: errorMessage(res.status, data?.error) };
  } catch {
    return { ok: false, message: "We couldn't record that. Please try again." };
  }
}

export function OrcidConfirmedView({
  active,
  canDecide,
  pmBaseUrl,
  onError,
  onToast,
  onUndoGone,
  onCount,
  onOpenInQueue,
  onFile = false,
  focus = null,
  onLookup,
  onLookupPerson,
}: {
  /** `ORCID_LOOKUP` and `ORCID_LOOKUP_SEARCH`: open the look-up on one person,
   *  where their ORCID search is. Replace's way in when they have no other iD open. */
  onLookupPerson?: (cwid: string) => void;
  /** The look-up (`ORCID_LOOKUP`) asks for one person: show them in the full
   *  list, under no other filter. A new object on every ask. */
  focus?: { cwid: string } | null;
  /** `ORCID_LOOKUP`: Enter in the search box looks the text up in every tab. */
  onLookup?: (text: string) => void;
  /** `ORCID_IDS_TABS`: the view sits under the "On file" tab, so its second
   *  list reads "All on file". */
  onFile?: boolean;
  /** The mode is showing: its shortcuts are live. */
  active: boolean;
  /** False under View as: every control off (the route refuses those writes). */
  canDecide: boolean;
  pmBaseUrl: string | null;
  onError: (message: string | null) => void;
  /** `undo` (`ORCID_COMPARE_VIEW`): takes back the decision the text reports.
   *  The view moves on to the next person, so the toast is where the offer is
   *  still on screen. */
  onToast: (text: string, undo?: { cwid: string; run: () => void }) => void;
  /** That person's Undo is no longer offered: the window ended, or it was refused for good. */
  onUndoGone?: (cwid: string) => void;
  /** The Worth rechecking count, for the mode tab. */
  onCount: (n: number) => void;
  /** Show one person in One at a time (their open iDs are decided there). */
  onOpenInQueue: (cwid: string) => void;
}) {
  const [show, setShow] = useState<OrcidConfirmedListView>("recheck");
  const [lists, setLists] = useState<
    Partial<Record<OrcidConfirmedListView, OrcidConfirmedList | "error">>
  >({});
  const compare = useCompareView();
  const [filter, setFilter] = useState<OrcidConfirmedFilter>(EMPTY_ORCID_CONFIRMED_FILTER);
  const [sort, setSort] = useState<OrcidConfirmedSort>("weakest");
  /** `ORCID_COMPARE_VIEW`: how the list is grouped, and whether it shows only
   *  the iDs decided here since the page loaded. */
  const [group, setGroup] = useState<OrcidConfirmedGroup>("reason");
  const [sessionOnly, setSessionOnly] = useState(false);
  const [sel, setSel] = useState<string | null>(null);
  const [cards, setCards] = useState<Record<string, OrcidConfirmedCard | "error" | "gone">>({});
  const [outcomes, setOutcomes] = useState<Record<string, Outcome>>({});
  const [busy, setBusy] = useState(false);
  /** Remove was asked for once: the next ask does it. */
  const [armed, setArmed] = useState(false);
  /** `ORCID_COMPARE_VIEW`: the decisions made here whose Undo is still offered,
   *  by CWID; `at` ties each to its timer. `last`: the one Z undoes. */
  const [undos, setUndos] = useState<Record<string, { row: OrcidConfirmedRow; at: number }>>({});
  const [last, setLast] = useState<string | null>(null);
  /** `ORCID_COMPARE_VIEW`: the other scholar picked on a card's "Also fits"
   *  switch, and who each iD moved here went to (by the CWID it was on file for). */
  const [picked, setPicked] = useState<{ of: string; cwid: string } | null>(null);
  const [moves, setMoves] = useState<Record<string, { cwid: string; name: string }>>({});
  const movedTo = useMemo(
    () => Object.fromEntries(Object.entries(moves).map(([k, m]) => [k, m.name])),
    [moves],
  );
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);
  useEffect(() => {
    if (!focus) return;
    // An iD the person confirmed is never in Worth rechecking.
    setShow("all");
    setFilter({ ...EMPTY_ORCID_CONFIRMED_FILTER, q: focus.cwid });
    setSessionOnly(false);
    setSel(focus.cwid);
    setArmed(false);
    // The look-up read the database just now; the list here may be older (an iD
    // confirmed since). Read it again unless it already holds the person.
    setLists((l) =>
      l.all && l.all !== "error" && l.all.rows.some((r) => r.cwid === focus.cwid)
        ? l
        : { ...l, all: undefined },
    );
    setCards((c) => Object.fromEntries(Object.entries(c).filter(([k]) => k !== focus.cwid)));
  }, [focus]);

  // The list for the view shown, fetched once each.
  const loaded = lists[show];
  useEffect(() => {
    if (loaded !== undefined) return;
    let live = true;
    fetch(`/api/edit/orcid-queue/confirmed?view=${show}`)
      .then(async (res) => {
        const v = res.ok ? ((await res.json()) as OrcidConfirmedList) : "error";
        if (live) setLists((l) => ({ ...l, [show]: v }));
      })
      .catch(() => live && setLists((l) => ({ ...l, [show]: "error" })));
    return () => {
      live = false;
    };
  }, [show, loaded]);

  const data = loaded && loaded !== "error" ? loaded : null;
  const counts =
    data?.counts ??
    (Object.values(lists).find((l): l is OrcidConfirmedList => !!l && l !== "error")?.counts ??
      null);
  const worth = counts?.worth ?? null;
  useEffect(() => {
    if (worth !== null) onCount(worth);
  }, [worth, onCount]);

  const rows = useMemo(() => data?.rows ?? [], [data]);
  const filtered = useMemo(
    () => rows.filter((r) => matchesConfirmedFilter(r, filter)),
    [rows, filter],
  );
  /** `ORCID_COMPARE_VIEW`: the iDs of this list decided here, whatever the filters. */
  const decided = useMemo(() => rows.filter((r) => outcomes[r.cwid]), [rows, outcomes]);
  const groups = useMemo(
    () => (compare ? groupConfirmed(sessionOnly ? decided : filtered, group) : []),
    [compare, sessionOnly, decided, filtered, group],
  );
  const list = useMemo(
    () =>
      compare ? groups.flatMap((g) => g.rows) : [...filtered].sort(compareConfirmed(sort)),
    [compare, groups, filtered, sort],
  );
  const current = list.find((r) => r.cwid === sel) ?? list[0] ?? null;

  const select = useCallback(
    (cwid: string) => {
      setSel(cwid);
      setArmed(false);
      onError(null);
    },
    [onError],
  );

  // The selected scholar's card, fetched once.
  const cwid = current?.cwid ?? null;
  const card = cwid ? cards[cwid] : undefined;
  useEffect(() => {
    if (!cwid || card !== undefined) return;
    let live = true;
    fetch(`/api/edit/orcid-queue/confirmed/scholar?cwid=${encodeURIComponent(cwid)}`)
      .then(async (res) => {
        const v = res.ok
          ? ((await res.json()) as OrcidConfirmedCard)
          : res.status === 404
            ? "gone"
            : "error";
        if (live) setCards((c) => ({ ...c, [cwid]: v }));
      })
      .catch(() => live && setCards((c) => ({ ...c, [cwid]: "error" })));
    return () => {
      live = false;
    };
  }, [cwid, card]);

  const listRef = useRef(list);
  listRef.current = list;
  const undosRef = useRef(undos);
  undosRef.current = undos;
  /** The latest `undo`, for the toast's button (it outlives the render that made it). */
  const undoRef = useRef<(cwid: string) => Promise<void>>(async () => {});
  const act = useCallback(
    async (
      row: OrcidConfirmedRow,
      action: "still_correct" | "remove" | "move",
      to?: { cwid: string; name: string },
    ) => {
      if (!canDecide || busy || (action === "move" && !to)) return;
      setBusy(true);
      onError(null);
      const r = await postRecheck({
        cwid: row.cwid,
        orcid: row.orcid,
        action,
        ...(to ? { to: to.cwid } : {}),
      });
      setBusy(false);
      setArmed(false);
      if (!r.ok) {
        onError(r.message);
        return;
      }
      setOutcomes((o) => ({
        ...o,
        [row.cwid]: to ? "moved" : action === "remove" ? "removed" : "rechecked",
      }));
      if (to) {
        setMoves((m) => ({ ...m, [row.cwid]: to }));
        // The other scholar has the iD on file now: their card is read again.
        setCards((c) => without(c, to.cwid));
      }
      if (compare) {
        const at = Date.now();
        setUndos((u) => ({ ...u, [row.cwid]: { row, at } }));
        setLast(row.cwid);
        timers.current.push(
          setTimeout(() => {
            if (undosRef.current[row.cwid]?.at !== at) return;
            setUndos((u) => without(u, row.cwid));
            onUndoGone?.(row.cwid);
          }, ORCID_UNDO_WINDOW_MS),
        );
      }
      const l = listRef.current;
      const next = l[l.findIndex((x) => x.cwid === row.cwid) + 1];
      setSel(next?.cwid ?? row.cwid);
      onToast(
        to
          ? `Moved. The iD is off file for ${row.name} and on file for ${to.name}.`
          : action === "remove"
          ? compare
            ? "Removed. The iD is off file and won't be suggested for this person again."
            : "Removed. The iD is off file and won't be suggested for this person again. To put it back, enter it on their profile."
          : `Marked still correct. It leaves ${compare ? "To recheck" : "Worth rechecking"} until its evidence changes.`,
        compare ? { cwid: row.cwid, run: () => void undoRef.current(row.cwid) } : undefined,
      );
    },
    [canDecide, busy, onError, onToast, onUndoGone, compare],
  );

  /** Undo the decision made here on one person; they are then as they were. */
  const undo = useCallback(
    async (cwid: string) => {
      const offer = undos[cwid];
      const outcome = outcomes[cwid];
      const to = outcome === "moved" ? moves[cwid] : undefined;
      if (!offer || !outcome || !canDecide || busy || (outcome === "moved" && !to)) return;
      setBusy(true);
      onError(null);
      const r = await postBatch<{ cwid: string; ok: boolean; code?: string }>(
        "/api/edit/orcid-queue/undo",
        {
          items: [
            to
              ? { cwid, moved: offer.row.orcid, to: to.cwid }
              : { cwid, [outcome === "removed" ? "removed" : "rechecked"]: offer.row.orcid },
          ],
        },
      );
      setBusy(false);
      if (!r.ok) return onError(r.message);
      const [item] = r.results;
      if (!item?.ok) {
        // A write that failed, or a row the reader does not have yet, can be
        // tried again; any other refusal will not change.
        if (item?.code !== "write_failed" && item?.code !== "undo_not_ready") {
          setUndos((u) => without(u, cwid));
          onUndoGone?.(cwid);
        }
        return onError(errorMessage(409, item?.code));
      }
      setUndos((u) => without(u, cwid));
      setOutcomes((o) => without(o, cwid));
      if (to) {
        setMoves((m) => without(m, cwid));
        setCards((c) => without(c, to.cwid));
      }
      setLast((l) => (l === cwid ? null : l));
      // The session's list would be left empty.
      if (decided.length <= 1) setSessionOnly(false);
      setSel(cwid);
      onToast(
        to
          ? `Undone. The iD is back on file for ${offer.row.name} as it was, and off file for ${to.name}.`
          : outcome === "removed"
          ? "Undone. The iD is back on file as it was."
          : "Undone. The iD is as it was before you marked it still correct.",
      );
    },
    [undos, outcomes, moves, canDecide, busy, onError, onToast, onUndoGone, decided],
  );
  undoRef.current = undo;

  // What C and X may do now: nothing while loading, after a decision, or on an
  // iD the person confirmed.
  const actionable =
    active &&
    canDecide &&
    !busy &&
    !!current &&
    !outcomes[current.cwid] &&
    !!card &&
    card !== "error" &&
    card !== "gone" &&
    !card.readOnly;
  // `ORCID_COMPARE_VIEW`: the other scholar whose column the card shows, and the
  // one Move names: only when that column is drawn (the iD on file is scored)
  // and they have no iD on file, which the server would refuse.
  const fit =
    compare && card && card !== "error" && card !== "gone" ? shownFit(card, picked) : undefined;
  // Step 6: an email auto-confirm, seen by a unit administrator: Still correct
  // only (the server refuses Remove, Move and Replace).
  const librarianOnly =
    !!card && card !== "error" && card !== "gone" && card.card.onFile?.lockedTo === "librarian";
  const movable =
    fit &&
    !fit.onFile &&
    !librarianOnly &&
    card &&
    card !== "error" &&
    card !== "gone" &&
    card.card.candidates[0]
      ? fit
      : undefined;
  // `ORCID_COMPARE_VIEW`: Replace opens the person where another iD can take
  // this one's place. Nothing is written here.
  const replace =
    compare && card && card !== "error" && card !== "gone" && !librarianOnly
      ? card.openCandidates > 0
        ? { to: "review" as const, run: () => onOpenInQueue(card.card.cwid) }
        : onLookupPerson
          ? { to: "lookup" as const, run: () => onLookupPerson(card.card.cwid) }
          : undefined
      : undefined;
  const keys = useRef<{
    still: () => void;
    remove: (() => void) | null;
    move: (() => void) | null;
    replace: (() => void) | null;
  } | null>(null);
  keys.current =
    actionable && current
      ? {
          move: movable ? () => void act(current, "move", movable) : null,
          replace: replace?.run ?? null,
          still: () => void act(current, "still_correct"),
          // With Undo (`ORCID_COMPARE_VIEW`) the first press removes.
          remove: librarianOnly
            ? null
            : () => (compare || armed ? void act(current, "remove") : setArmed(true)),
        }
      : null;
  const undoKey = useRef<(() => void) | null>(null);
  undoKey.current =
    compare && active && canDecide && !busy && last && undos[last] ? () => void undo(last) : null;
  const activeRef = useRef(active);
  activeRef.current = active;
  const currentRef = useRef(current);
  currentRef.current = current;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!activeRef.current || isTypingTarget(e)) return;
      if (e.key === "z") {
        if (!undoKey.current) return;
        e.preventDefault();
        return undoKey.current();
      }
      if (e.key === "Escape") return setArmed(false);
      if (e.key === "c" || e.key === "x" || e.key === "m" || e.key === "r") {
        const run =
          e.key === "c"
            ? keys.current?.still
            : e.key === "x"
              ? keys.current?.remove
              : e.key === "m"
                ? keys.current?.move
                : keys.current?.replace;
        if (!run) return;
        e.preventDefault();
        return run();
      }
      if (e.key !== "j" && e.key !== "k") return;
      const l = listRef.current;
      if (l.length === 0) return;
      const i = Math.max(
        0,
        l.findIndex((r) => r.cwid === currentRef.current?.cwid),
      );
      const next = l[Math.min(l.length - 1, Math.max(0, i + (e.key === "j" ? 1 : -1)))]!;
      select(next.cwid);
      document
        .querySelector(`[data-testid="orcid-confirmed-item-${next.cwid.replace(/["\\]/g, "")}"]`)
        ?.scrollIntoView({ block: "nearest" });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [select]);

  const setView = (f: OrcidConfirmedFilter) => {
    setFilter(f);
    setSessionOnly(false);
    setSel(null);
    setArmed(false);
  };
  const flip = <T extends string>(xs: T[], v: T) =>
    (xs.includes(v) ? xs.filter((x) => x !== v) : [...xs, v]).sort();

  const howDef: FacetDef = {
    key: "how",
    label: "How confirmed",
    options: ORCID_CONFIRMED_HOW_GROUPS.map((g) => ({
      value: g,
      label: ORCID_CONFIRMED_HOW_GROUP_LABEL[g],
      count: rows.filter((r) => matchesConfirmedFilter(r, filter, "hows") && howGroup(r.how) === g)
        .length,
    })),
    scope: "Who put the iD on file. An iD the person confirmed can't be changed here.",
  };
  const evidenceDef: FacetDef = {
    key: "evidence",
    label: "Evidence now",
    options: [...ORCID_QUEUE_BANDS, "none" as const].map((b) => ({
      value: b,
      label: b === "none" ? ORCID_CONFIRMED_NOT_SCORED : bandLabel(b, compare),
      count: rows.filter(
        (r) => matchesConfirmedFilter(r, filter, "evidence") && (r.band ?? "none") === b,
      ).length,
    })),
    scope: "How the iD on file scores today, by the same rules as a suggestion.",
  };
  const forRechecked = rows.filter((r) => matchesConfirmedFilter(r, filter, "rechecked"));
  const recheckedDef: FacetDef = {
    key: "rechecked",
    label: "Rechecked",
    single: true,
    options: [
      { value: "all", label: "Any", count: forRechecked.length },
      { value: "no", label: "Not yet", count: forRechecked.filter((r) => !r.rechecked).length },
      {
        value: "yes",
        label: "Marked still correct",
        count: forRechecked.filter((r) => r.rechecked).length,
      },
    ],
    scope: "Not yet: never marked still correct, or the evidence has changed since.",
  };

  // `ORCID_COMPARE_VIEW`: the scholar's primary department, from the list rows.
  const forDept = rows.filter((r) => matchesConfirmedFilter(r, filter, "departments"));
  const deptNames = [...new Set(rows.map((r) => r.department).filter((v): v is string => !!v))];
  const deptDef: FacetDef = {
    key: "dept",
    label: "Department",
    search: `Search ${fmt(deptNames.length)} departments`,
    options: deptNames
      .map((v) => ({ value: v, label: v, count: forDept.filter((r) => r.department === v).length }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)),
    scope: "The scholar's primary department.",
  };

  // `ORCID_COMPARE_VIEW`: who confirmed it. Automatic and the person first,
  // then each confirmer by full name.
  const byName = (v: string) => ORCID_CONFIRMED_BY_LABEL[v] ?? data?.confirmers?.[v] ?? v;
  const fixedBy = (v: string) => v === ORCID_CONFIRMED_BY_AUTO || v === ORCID_CONFIRMED_BY_PERSON;
  const forBy = rows.filter((r) => matchesConfirmedFilter(r, filter, "by"));
  const byDef: FacetDef = {
    key: "by",
    label: "Confirmed by",
    search: "Find a person",
    options: [...new Set(rows.map((r) => r.by).filter((v): v is string => !!v))]
      .sort(
        (a, b) =>
          Number(fixedBy(b)) - Number(fixedBy(a)) ||
          (fixedBy(a) ? a.localeCompare(b) : byName(a).localeCompare(byName(b))),
      )
      .map((v) => ({
        value: v,
        // The search reads the name and the CWID.
        label: fixedBy(v) || byName(v) === v ? byName(v) : `${byName(v)} ${v}`,
        count: forBy.filter((r) => r.by === v).length,
      })),
    scope:
      "Who put the iD on file. Automatic: a verified email on the record, or a value from WCM Identity.",
  };

  return (
    <div className="flex flex-col gap-4" data-testid="orcid-confirmed">
      <div
        className="border-apollo-border -mx-6 flex flex-col gap-2.5 border-y px-6 py-3"
        data-testid="orcid-confirmed-filters"
      >
        <div className="flex flex-wrap items-center gap-2">
          <label className="border-apollo-border-strong bg-apollo-surface flex h-[34px] w-full max-w-[260px] items-center gap-2 rounded-lg border px-2.5">
            <Search className="text-muted-foreground size-3.5 shrink-0" aria-hidden />
            <input
              type="search"
              value={filter.q}
              onChange={(e) => setView({ ...filter, q: e.target.value })}
              onKeyDown={onLookup ? (e) => e.key === "Enter" && onLookup(filter.q) : undefined}
              placeholder={compare ? "Filter this list" : "Name, CWID or ORCID iD"}
              aria-label={
                compare
                  ? "Filter this list by name, CWID or ORCID iD"
                  : "Search by name, CWID or ORCID iD"
              }
              className="min-w-0 flex-1 bg-transparent text-[13.5px] outline-none"
              data-testid="orcid-confirmed-search"
            />
          </label>
          <div
            role="tablist"
            aria-label="Show"
            className="border-apollo-border-strong bg-apollo-rail flex w-max shrink-0 gap-0.5 rounded-[10px] border p-[3px]"
            data-testid="orcid-confirmed-show"
          >
            {(["recheck", "all"] as const).map((k) => (
              <button
                key={k}
                type="button"
                role="tab"
                aria-selected={show === k}
                onClick={() => {
                  setShow(k);
                  // The "Why" chips are over To recheck only.
                  if (filter.why) setFilter({ ...filter, why: null });
                  setSessionOnly(false);
                  setSel(null);
                  setArmed(false);
                }}
                className={cn(
                  "rounded-[7px] px-3 py-1 text-[13px]",
                  show === k
                    ? "bg-apollo-surface font-medium shadow-[0_1px_2px_rgba(42,36,33,0.12)]"
                    : "text-muted-foreground",
                )}
                data-testid={`orcid-confirmed-show-${k}`}
              >
                {compare
                  ? k === "all"
                    ? "All on file"
                    : "To recheck"
                  : onFile && k === "all"
                    ? "All on file"
                    : SHOW_LABEL[k]}
                {counts ? (
                  <span className="text-muted-foreground ml-1.5 tabular-nums">
                    {fmt(k === "recheck" ? counts.worth : counts.total)}
                  </span>
                ) : null}
              </button>
            ))}
          </div>
          <FacetPopover
            def={howDef}
            selected={filter.hows}
            onToggle={(v) =>
              isOrcidConfirmedHowGroup(v) && setView({ ...filter, hows: flip(filter.hows, v) })
            }
            onClear={() => setView({ ...filter, hows: [] })}
            valueLabel={(v) =>
              isOrcidConfirmedHowGroup(v) ? ORCID_CONFIRMED_HOW_GROUP_LABEL[v] : v
            }
            testIdPrefix="orcid-confirmed-filter"
          />
          {compare ? (
            <FacetPopover
              def={deptDef}
              selected={filter.departments}
              onToggle={(v) => setView({ ...filter, departments: flip(filter.departments, v) })}
              onClear={() => setView({ ...filter, departments: [] })}
              valueLabel={(v) => v}
              testIdPrefix="orcid-confirmed-filter"
            />
          ) : null}
          {compare ? (
            <FacetPopover
              def={byDef}
              selected={filter.by}
              onToggle={(v) => setView({ ...filter, by: flip(filter.by, v) })}
              onClear={() => setView({ ...filter, by: [] })}
              // Nobody has a name for them: the CWID, set as every CWID is.
              valueLabel={(v) =>
                fixedBy(v) || byName(v) !== v ? byName(v) : <span className={MONO}>{v}</span>
              }
              renderLabel={(o) => (fixedBy(o.value) ? o.label : person(byName(o.value), o.value))}
              testIdPrefix="orcid-confirmed-filter"
            />
          ) : null}
          <FacetPopover
            def={evidenceDef}
            selected={filter.evidence}
            onToggle={(v) =>
              (v === "none" || isOrcidQueueBand(v)) &&
              setView({ ...filter, evidence: flip(filter.evidence, v as OrcidConfirmedEvidence) })
            }
            onClear={() => setView({ ...filter, evidence: [] })}
            valueLabel={(v) =>
              isOrcidQueueBand(v) ? bandLabel(v, compare) : ORCID_CONFIRMED_NOT_SCORED
            }
            testIdPrefix="orcid-confirmed-filter"
          />
          <FacetPopover
            def={recheckedDef}
            selected={filter.rechecked ? [filter.rechecked] : []}
            onToggle={(v) =>
              setView({ ...filter, rechecked: v === "no" || v === "yes" ? v : null })
            }
            onClear={() => setView({ ...filter, rechecked: null })}
            valueLabel={(v) => (v === "yes" ? "Marked still correct" : "Not yet")}
            testIdPrefix="orcid-confirmed-filter"
          />
        </div>
        {counts ? (
          <div
            className="text-muted-foreground flex flex-wrap items-baseline gap-x-1.5 gap-y-1 text-[13px]"
            data-testid="orcid-confirmed-how-counts"
          >
            <span>Every iD on file, by how it was confirmed:</span>
            {ORCID_CONFIRMED_HOW_GROUPS.map((g, i) => (
              <span key={g}>
                {i > 0 ? "· " : ""}
                <HowCount
                  group={g}
                  n={counts.how[g]}
                  onOpen={() => {
                    // The count is over every iD on file, so it opens All confirmed.
                    setShow("all");
                    setView({ ...EMPTY_ORCID_CONFIRMED_FILTER, hows: [g] });
                  }}
                />
              </span>
            ))}
          </div>
        ) : null}
        {compare && show === "recheck" && data ? (
          <WhyChips
            rows={rows.filter((r) => matchesConfirmedFilter(r, filter, "why"))}
            value={filter.why}
            onChange={(why) => setView({ ...filter, why })}
          />
        ) : null}
      </div>

      <div className="grid items-start gap-5 lg:grid-cols-[300px_minmax(0,1fr)]">
        {compare ? (
          <OnFileList
            groups={groups}
            n={filtered.length}
            view={show}
            loading={loaded === undefined}
            failed={loaded === "error"}
            current={current}
            outcomes={outcomes}
            movedTo={movedTo}
            group={group}
            onGroup={setGroup}
            session={decided.length}
            sessionOnly={sessionOnly}
            onSessionOnly={(on) => {
              setSessionOnly(on);
              setSel(null);
              setArmed(false);
            }}
            onSelect={select}
          />
        ) : (
          <ConfirmedList
            list={list}
            loading={loaded === undefined}
            failed={loaded === "error"}
            current={current}
            outcomes={outcomes}
            sort={sort}
            onSort={setSort}
            onSelect={select}
          />
        )}
        <section
          className={cn(CARD, "min-w-0 scroll-mt-[72px]")}
          data-testid="orcid-confirmed-detail"
        >
          {loaded === undefined ? (
            <p className="text-muted-foreground m-0 p-8 text-[14px]">
              {compare ? "Loading iDs on file…" : "Loading confirmed iDs…"}
            </p>
          ) : loaded === "error" ? (
            <p className="text-destructive m-0 p-8 text-[14px]" role="alert">
              We couldn&rsquo;t load the {compare ? "iDs on file" : "confirmed iDs"}. Reload the page
              to try again.
            </p>
          ) : !current ? (
            <p
              className="text-muted-foreground m-0 p-8 text-center text-[14px]"
              data-testid="orcid-confirmed-empty"
            >
              {rows.length === 0 && show === "recheck"
                ? compare
                  ? "No iD on file needs rechecking."
                  : "No confirmed iD needs rechecking."
                : compare
                  ? "No iDs on file match these filters."
                  : "No confirmed iDs match these filters."}
            </p>
          ) : card === undefined ? (
            <p className="text-muted-foreground m-0 p-8 text-[14px]">Loading {current.name}…</p>
          ) : card === "error" ? (
            <p className="text-destructive m-0 p-8 text-[14px]" role="alert">
              We couldn&rsquo;t load {current.name}. Reload the page to try again.
            </p>
          ) : card === "gone" ? (
            <p
              className="text-muted-foreground m-0 p-8 text-[14px]"
              data-testid="orcid-confirmed-gone"
            >
              {current.name} no longer has an iD on file: it was removed since the page loaded.
            </p>
          ) : (
            <ConfirmedDetail
              key={card.card.cwid}
              data={card}
              row={current}
              outcome={outcomes[current.cwid] ?? null}
              moved={moves[current.cwid] ?? null}
              fit={fit}
              onFit={(c) => setPicked({ of: current.cwid, cwid: c })}
              onMove={movable ? () => void act(current, "move", movable) : undefined}
              replace={replace}
              canDecide={canDecide}
              busy={busy}
              armed={armed}
              pmBaseUrl={pmBaseUrl}
              hasNext={list.findIndex((r) => r.cwid === current.cwid) < list.length - 1}
              onStill={() => void act(current, "still_correct")}
              onRemove={
                librarianOnly
                  ? undefined
                  : () => (compare || armed ? void act(current, "remove") : setArmed(true))
              }
              onUndo={
                compare && canDecide && undos[current.cwid]
                  ? () => void undo(current.cwid)
                  : undefined
              }
              undoKey={last === current.cwid}
              onCancel={() => setArmed(false)}
              onNext={() => {
                const next = list[list.findIndex((r) => r.cwid === current.cwid) + 1];
                if (next) select(next.cwid);
              }}
              onOpenInQueue={onOpenInQueue}
              onLookup={onLookup}
            />
          )}
        </section>
      </div>
    </div>
  );
}

/** One How confirmed count: a control that opens the rows it counts. */
function HowCount({
  group,
  n,
  onOpen,
}: {
  group: OrcidConfirmedHowGroup;
  n: number;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className={cn(LINK, "tabular-nums")}
      data-testid={`orcid-confirmed-how-${group}`}
    >
      {ORCID_CONFIRMED_HOW_GROUP_LABEL[group]} {fmt(n)}
    </button>
  );
}

function ConfirmedList({
  list,
  loading,
  failed,
  current,
  outcomes,
  sort,
  onSort,
  onSelect,
}: {
  list: OrcidConfirmedRow[];
  loading: boolean;
  failed: boolean;
  current: OrcidConfirmedRow | null;
  outcomes: Record<string, Outcome>;
  sort: OrcidConfirmedSort;
  onSort: (s: OrcidConfirmedSort) => void;
  onSelect: (cwid: string) => void;
}) {
  const [sortOpen, setSortOpen] = useState(false);
  return (
    <aside
      className={cn(CARD, "bg-apollo-surface-2 overflow-hidden lg:sticky lg:top-[72px]")}
      data-testid="orcid-confirmed-list"
    >
      <div className="border-apollo-border flex flex-col gap-1.5 border-b px-4 pt-3.5 pb-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[13.5px] font-semibold" data-testid="orcid-confirmed-count">
            {loading
              ? "Loading…"
              : failed
                ? "Not loaded"
                : `${plural(list.length, "confirmed iD")} in this view`}
          </span>
          <span className="text-muted-foreground flex items-center gap-1 text-[12px]">
            <kbd className="border-apollo-border-strong bg-apollo-surface rounded border px-1.5 font-sans text-[11px]">
              J
            </kbd>
            <kbd className="border-apollo-border-strong bg-apollo-surface rounded border px-1.5 font-sans text-[11px]">
              K
            </kbd>
            to move
          </span>
        </div>
        <Popover open={sortOpen} onOpenChange={setSortOpen}>
          <PopoverTrigger
            className="text-muted-foreground inline-flex w-max items-center gap-1 text-[12.5px]"
            data-testid="orcid-confirmed-sort"
          >
            Sort:{" "}
            <span className="text-foreground font-semibold">
              {ORCID_CONFIRMED_SORT_LABEL[sort].label}
            </span>
            <ChevronDown className="size-3.5" strokeWidth={2.4} aria-hidden />
          </PopoverTrigger>
          <PopoverContent
            align="start"
            className="border-apollo-border-strong bg-apollo-surface flex w-[300px] flex-col rounded-[10px] p-1"
          >
            {ORCID_CONFIRMED_SORTS.map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => {
                  onSort(k);
                  setSortOpen(false);
                }}
                className={cn(
                  "flex items-start gap-2 rounded-md px-2.5 py-2 text-left",
                  sort === k ? "bg-apollo-slate-tint" : "hover:bg-apollo-surface-2",
                )}
                data-testid={`orcid-confirmed-sort-${k}`}
              >
                <Check
                  className={cn("mt-0.5 size-3.5 shrink-0", sort === k ? "opacity-100" : "opacity-0")}
                  aria-hidden
                />
                <span className="flex flex-col">
                  <span className="text-[13.5px] font-medium">
                    {ORCID_CONFIRMED_SORT_LABEL[k].label}
                  </span>
                  <span className="text-muted-foreground text-[12px]">
                    {ORCID_CONFIRMED_SORT_LABEL[k].hint}
                  </span>
                </span>
              </button>
            ))}
          </PopoverContent>
        </Popover>
      </div>
      <div
        className="max-h-[calc(100vh-170px)] overflow-y-auto"
        role="listbox"
        aria-label="Confirmed iDs"
      >
        {list.map((r) => (
          <ConfirmedListRow
            key={r.cwid}
            r={r}
            selected={r.cwid === current?.cwid}
            outcome={outcomes[r.cwid] ?? null}
            onSelect={onSelect}
          />
        ))}
      </div>
    </aside>
  );
}

/** One list row. Memoized like the queue's: "All confirmed" is thousands of rows. */
const ConfirmedListRow = memo(function ConfirmedListRow({
  r,
  selected,
  outcome,
  onSelect,
}: {
  r: OrcidConfirmedRow;
  selected: boolean;
  outcome: Outcome | null;
  onSelect: (cwid: string) => void;
}) {
  const compare = useCompareView();
  return (
    <button
      type="button"
      role="option"
      aria-selected={selected}
      onClick={() => onSelect(r.cwid)}
      className={cn(
        "border-apollo-border flex w-full flex-col gap-0.5 border-b border-l-[3px] px-4 py-3 text-left [contain-intrinsic-size:auto_84px] [content-visibility:auto]",
        outcome && !selected && "bg-apollo-surface-2",
        selected
          ? "border-l-apollo-slate bg-apollo-slate-tint"
          : "hover:bg-apollo-surface border-l-transparent",
      )}
      data-testid={`orcid-confirmed-item-${r.cwid}`}
    >
      <span className="flex items-baseline gap-1.5">
        <span
          className={cn(
            "truncate text-[14px]",
            selected ? "font-semibold" : "font-medium",
            outcome && "text-muted-foreground line-through",
          )}
        >
          {r.name}
        </span>
        <span className={cn(MONO, "text-muted-foreground shrink-0 text-[12.5px]")}>{r.cwid}</span>
      </span>
      <span
        className="text-muted-foreground flex flex-wrap items-center gap-1.5 text-[12.5px]"
        data-testid="orcid-confirmed-item-evidence"
      >
        {outcome ? (
          <span className="flex items-center gap-1" data-testid="orcid-confirmed-item-outcome">
            {outcome === "rechecked" ? (
              <>
                <Check className="size-3" aria-hidden /> Still correct
              </>
            ) : (
              "Removed"
            )}
          </span>
        ) : (
          <>
            {r.band ? <EvidenceMeter band={r.band} competitor={r.competitor} /> : null}
            <span>{evidenceNow(r, compare)}</span>
            {r.reasons.length > 0 ? (
              <span
                className={cn(CHIP, "border", r.reasons.length > 1 ? CORAL_CHIP : AMBER_CHIP)}
                data-testid="orcid-confirmed-item-reasons"
              >
                {r.reasons.length > 1
                  ? `${r.reasons.length} reasons to recheck`
                  : ORCID_RECHECK_REASON_LABEL[r.reasons[0]!]}
              </span>
            ) : null}
          </>
        )}
      </span>
      <span className="text-muted-foreground truncate text-[12.5px]">
        {ORCID_CONFIRMED_HOW_GROUP_LABEL[howGroup(r.how)]}
        {r.at ? ` · ${dateOnly(r.at)}` : ""}
        {r.rechecked && !outcome ? " · rechecked" : ""}
      </span>
    </button>
  );
});

const READ_ONLY_WHY: Partial<Record<OrcidConfirmedCard["how"], string>> = {
  self: "The person confirmed this iD on their own profile",
  proxy: "A proxy confirmed this iD for the person",
  authenticated: "The person claimed this iD by signing in to ORCID",
};

/** The sentences behind one reason. `row`: the iD's evidence row, when scored. */
function reasonLines(
  r: OrcidRecheckReasonDetail,
  row: OrcidQueueRow | undefined,
  onOpenInQueue: (cwid: string) => void,
  compare: boolean,
): React.ReactNode[] {
  if (r.code === "flagged")
    return [
      r.note
        ? `A unit administrator flagged it for a librarian: “${r.note}”`
        : "A unit administrator asked a librarian to look at it.",
    ];
  if (r.code === "name_only") return ["It was found by the ORCID name search and nothing else."];
  if (r.code === "no_candidate") return ["No source suggests this iD for this person any more."];
  if (r.code === "weak")
    return [`The evidence is now ${row ? tierLabel(row, compare) : bandLabel("weak", compare)}.`];
  if (r.code === "other_strong")
    return (r.others ?? []).map((o) => {
      const cwid = o.cwid;
      return cwid === null ? (
        <>Someone outside your units is a strong match for this iD.</>
      ) : (
        <>
          Another person, <b className="font-semibold">{o.name}</b>{" "}
          <span className={MONO}>{cwid}</span>
          {o.department ? ` (${o.department})` : ""}, is a strong match for this iD.{" "}
          <button
            type="button"
            onClick={() => onOpenInQueue(cwid)}
            className="font-medium underline"
            data-testid={`orcid-confirmed-open-${cwid}`}
          >
            Open them in One at a time
          </button>
        </>
      );
    });
  const b = row?.detail?.byline;
  const lines: string[] = [];
  if (row?.competitor) lines.push("Another scholar or iD competes for the papers on this record.");
  if ((row?.detail?.rpmRejected ?? 0) > 0)
    lines.push("ReCiter rejected papers that carry this iD for this person.");
  if (b && b.rejected > 0) lines.push("The iD is printed on papers ReCiter rejected for this person.");
  if (b && b.otherHolders.length > 0)
    lines.push("The iD is printed on another person's accepted papers, or they have it on file.");
  if (b && b.otherIds.length > 0)
    lines.push("This person's accepted papers print a different iD.");
  return lines.length > 0 ? lines : ["Something contests this iD. The detail is in the evidence below."];
}

function ConfirmedDetail({
  data,
  row,
  outcome,
  canDecide,
  busy,
  armed,
  pmBaseUrl,
  hasNext,
  onStill,
  onRemove,
  onCancel,
  onNext,
  onOpenInQueue,
  onLookup,
  onUndo,
  undoKey,
  moved,
  fit,
  onFit,
  onMove,
  replace,
}: {
  /** `ORCID_COMPARE_VIEW`: open the person where another iD can replace this
   *  one, To review or the look-up. */
  replace?: { to: "review" | "lookup"; run: () => void };
  /** `ORCID_COMPARE_VIEW`: the scholar this person's iD was moved to here. */
  moved: { cwid: string; name: string } | null;
  /** The "Also fits" scholar whose column is showing, and the switch. */
  fit: OrcidAlsoFits | undefined;
  onFit: (cwid: string) => void;
  /** Move the iD to `fit`: Remove here and Confirm there, as one write. */
  onMove?: () => void;
  /** `ORCID_COMPARE_VIEW`: the decision made here can still be undone. */
  onUndo?: () => void;
  /** It is the last one made here, so Z undoes it. */
  undoKey: boolean;
  onLookup?: (text: string) => void;
  data: OrcidConfirmedCard;
  row: OrcidConfirmedRow;
  outcome: Outcome | null;
  canDecide: boolean;
  busy: boolean;
  armed: boolean;
  pmBaseUrl: string | null;
  hasNext: boolean;
  onStill: () => void;
  /** Absent: the iD is a librarian's to remove (`onFile.lockedTo`). */
  onRemove?: () => void;
  onCancel: () => void;
  onNext: () => void;
  onOpenInQueue: (cwid: string) => void;
}) {
  const { card } = data;
  const f = card.onFile!;
  const scored = card.candidates[0];
  const pm = pmCurateHref(pmBaseUrl, card.cwid);
  const pubsHref = pm ?? (card.slug ? profilePath(card.slug) : null);
  const compare = useCompareView();
  // `ORCID_COMPARE_VIEW` says the reasons in the "Now" panel (`ThenNow`).
  const reasons = compare
    ? []
    : data.reasons.flatMap((r) => reasonLines(r, scored, onOpenInQueue, compare));
  // What was decided, or the bar to decide with.
  const decide = outcome ? (
        <div className="border-apollo-border flex flex-wrap items-center gap-3 border-t px-7 py-4 text-[13.5px]">
          <span className="text-muted-foreground min-w-0 flex-1" data-testid="orcid-confirmed-resolved">
            {outcome === "moved" && moved ? (
              <>
                Moved <span className={MONO}>{row.orcid}</span> to {person(moved.name, moved.cwid)}.
                It is off file and ruled out for this person.
              </>
            ) : outcome === "removed" ? (
              <>
                Removed <span className={MONO}>{row.orcid}</span>. It is off file and ruled out for
                this person.
              </>
            ) : (
              <>
                Marked <span className={MONO}>{row.orcid}</span> still correct.
              </>
            )}
          </span>
          {onUndo ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={onUndo}
              className="text-[13px]"
              data-testid="orcid-confirmed-undo"
            >
              Undo {undoKey ? <Kbd>Z</Kbd> : null}
            </Button>
          ) : null}
          {hasNext ? (
            <Button
              type="button"
              size="sm"
              onClick={onNext}
              className="bg-apollo-slate hover:bg-apollo-slate/90 text-[13px] text-white"
            >
              Next
            </Button>
          ) : null}
        </div>
      ) : canDecide && !data.readOnly ? (
        <div
          className={cn(
            "bg-apollo-surface px-7 pb-4",
            // The design: evidence first, then decide. Before it, pinned on top.
            compare ? "border-apollo-border border-t pt-4" : "sticky top-[64px] z-10",
          )}
        >
          <div
            className="border-apollo-border-strong bg-apollo-surface flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[10px] border px-4 py-3 text-[13.5px] shadow-[0_1px_3px_rgba(42,36,33,0.06)]"
            data-testid="orcid-confirmed-decision-bar"
          >
            {armed ? (
              <>
                <span>
                  Take <span className={MONO}>{row.orcid}</span> off file? This can&rsquo;t be undone
                  here.
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={onRemove}
                  className="text-destructive hover:bg-apollo-red-tint hover:text-destructive border-apollo-red-tint-border text-[13px] font-normal"
                  data-testid="orcid-confirmed-remove-confirm"
                >
                  Remove <Kbd>X</Kbd>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={onCancel}
                  className="text-[13px]"
                  data-testid="orcid-confirmed-remove-cancel"
                >
                  Cancel <Kbd>Esc</Kbd>
                </Button>
              </>
            ) : (
              <>
                {onMove && fit ? (
                  <Button
                    type="button"
                    size="sm"
                    disabled={busy}
                    onClick={onMove}
                    className="bg-apollo-slate hover:bg-apollo-slate/90 text-[13px] text-white"
                    data-testid="orcid-confirmed-move"
                  >
                    Move to {fit.name} <Kbd>M</Kbd>
                  </Button>
                ) : null}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={onStill}
                  className="text-[13px]"
                  data-testid="orcid-confirmed-still"
                >
                  Still correct <Kbd>C</Kbd>
                </Button>
                {onRemove ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={onRemove}
                    className="text-destructive hover:bg-apollo-red-tint hover:text-destructive border-apollo-red-tint-border text-[13px] font-normal"
                    data-testid="orcid-confirmed-remove"
                  >
                    Remove: not this person <Kbd>X</Kbd>
                  </Button>
                ) : (
                  <span className="text-muted-foreground" data-testid="orcid-confirmed-librarian-only">
                    Confirmed from a verified email. Only a librarian can remove or replace it.
                  </span>
                )}
                {replace ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={replace.run}
                    title={
                      replace.to === "review"
                        ? "Opens them in To review, where another iD can replace this one"
                        : "Opens the look-up on them, to search ORCID and send an iD to the queue"
                    }
                    className="text-[13px]"
                    data-testid="orcid-confirmed-replace"
                    data-to={replace.to}
                  >
                    Replace with another iD… <Kbd>R</Kbd>
                  </Button>
                ) : null}
                <span className="text-muted-foreground ml-auto text-[12.5px]">
                  {compare ? "J / K to move · Z to undo" : "J / K to move"}
                </span>
              </>
            )}
          </div>
        </div>
      ) : null;

  return (
    <div className="flex flex-col" data-testid={`orcid-confirmed-card-${card.cwid}`}>
      <div className="flex flex-col gap-3 px-7 pt-6 pb-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            {card.department ? <span className={EYEBROW}>{card.department}</span> : null}
            <h2 className="m-0 font-serif text-[28px] leading-tight font-normal tracking-[-0.005em]">
              {card.name}
            </h2>
            {card.title ? <span className="text-[15px] text-[#3a3532]">{card.title}</span> : null}
            <span className="text-muted-foreground flex flex-wrap items-baseline gap-3 text-[13.5px]">
              <span>
                CWID <span className={cn(MONO, "text-foreground")}>{card.cwid}</span>
              </span>
              {card.slug ? (
                <Link
                  href={profilePath(card.slug)}
                  prefetch={false}
                  className={LINK}
                  target="_blank"
                >
                  View profile ↗
                </Link>
              ) : null}
              {pubsHref ? (
                <a
                  href={pubsHref}
                  target="_blank"
                  rel="noreferrer"
                  className={LINK}
                  data-testid="orcid-confirmed-publications"
                >
                  {plural(card.reciterTotal, "publication")}
                </a>
              ) : null}
            </span>
          </div>
          {compare ? (
            <OnFileChip orcid={f.orcid} />
          ) : (
            <span
              className={cn(
                CHIP,
                "border-apollo-slate-tint-border bg-apollo-slate-tint text-apollo-slate flex items-center gap-1 border",
              )}
            >
              <Lock className="size-3" aria-hidden />
              iD on file
            </span>
          )}
        </div>

        {compare ? (
          <ThenNow data={data} />
        ) : (
        <dl
          className="m-0 grid grid-cols-[130px_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-[13.5px]"
          data-testid="orcid-confirmed-facts"
        >
          <dt className="text-muted-foreground">On file</dt>
          <dd className="m-0">
            <a
              href={`${ORCID_URL_PREFIX}${f.orcid}`}
              target="_blank"
              rel="noreferrer"
              className={cn(MONO, "hover:underline")}
            >
              {f.orcid}
            </a>{" "}
            <span className={f.name ? undefined : "text-muted-foreground"}>
              · {f.name ?? "Name not public"}
            </span>
          </dd>
          <dt className="text-muted-foreground">Confirmed</dt>
          <dd className="m-0" data-testid="orcid-confirmed-how">
            {confirmedLine(data)}
          </dd>
          {data.then ? (
            <>
              <dt className="text-muted-foreground">Evidence then</dt>
              <dd className="m-0 flex flex-wrap items-center gap-2" data-testid="orcid-confirmed-then">
                <EvidenceMeter band={data.then.band} competitor={data.then.competitor === true} />
                {bandLabel(data.then.band, compare)}
                {thenFacts(data.then) ? (
                  <span className="text-muted-foreground">· {thenFacts(data.then)}</span>
                ) : null}
              </dd>
            </>
          ) : null}
          <dt className="text-muted-foreground">Evidence now</dt>
          <dd className="m-0 flex flex-wrap items-center gap-2" data-testid="orcid-confirmed-now">
            {scored ? (
              <>
                <EvidenceMeter band={scored.band} competitor={scored.competitor} />
                <TierChip of={scored} reason />
                {data.scoredAt ? (
                  <span className="text-muted-foreground">· scored {dateOnly(data.scoredAt)}</span>
                ) : null}
              </>
            ) : (
              <>
                {ORCID_CONFIRMED_NOT_SCORED}
                <span className="text-muted-foreground">
                  · the weekly evidence run has not scored this iD
                </span>
              </>
            )}
          </dd>
          {data.recheckedAt ? (
            <>
              <dt className="text-muted-foreground">Rechecked</dt>
              <dd className="m-0" data-testid="orcid-confirmed-rechecked">
                Marked still correct
                {data.recheckedByName ? (
                  <>
                    {" "}
                    by {person(data.recheckedByName, data.recheckedBy)}
                  </>
                ) : null}{" "}
                on {dateTime(data.recheckedAt)}
                {data.rechecked ? "" : ". The evidence has changed since."}
              </dd>
            </>
          ) : null}
        </dl>
        )}

        {!compare && reasons.length > 0 ? (
          <div
            className="bg-apollo-coral-tint text-apollo-coral-foreground rounded-lg px-3.5 py-2.5 text-[13.5px]"
            data-testid="orcid-confirmed-reasons"
          >
            <b className="font-semibold">Reasons to recheck</b>
            <ul className="m-0 mt-1.5 flex list-disc flex-col gap-1 pl-5">
              {reasons.map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ul>
          </div>
        ) : null}

        {data.openCandidates > 0 ? (
          <div
            className="border-apollo-slate-tint-border bg-apollo-slate-tint rounded-lg border px-3.5 py-2.5 text-[13.5px]"
            data-testid="orcid-confirmed-open-candidates"
          >
            This person also has{" "}
            <button
              type="button"
              onClick={() => onOpenInQueue(card.cwid)}
              className="font-medium underline"
            >
              {plural(data.openCandidates, "other iD")} open in One at a time
            </button>
            , where one can replace the iD on file.
          </div>
        ) : null}

        {data.readOnly ? (
          <div
            className="border-apollo-slate-tint-border bg-apollo-slate-tint rounded-lg border px-3.5 py-2.5 text-[13.5px]"
            data-testid="orcid-confirmed-read-only"
          >
            {READ_ONLY_WHY[data.how] ?? "The person confirmed this iD"}, so it can&rsquo;t be
            changed here. Only they, or someone editing their profile for them, can remove it.
          </div>
        ) : null}
      </div>

      {compare ? null : decide}

      {compare ? (
        <OnFileEvidence
          data={data}
          fit={fit}
          onFit={onFit}
          pmBaseUrl={pmBaseUrl}
          onOpenScholar={onOpenInQueue}
          onLookupScholar={onLookup}
        />
      ) : scored ? (
        <div className="border-apollo-border overflow-x-auto border-t">
          <div className="min-w-[870px]">
            <div
              className={cn(
                GRID,
                "bg-apollo-surface-2 border-apollo-border text-muted-foreground border-b py-2.5 text-[11.5px] font-semibold tracking-[0.08em] uppercase",
              )}
            >
              <span />
              <span>ORCID iD</span>
              <span>Tier</span>
              <span>Name on ORCID</span>
              <span>Institution</span>
              <span>Shared works</span>
              <span>Found by</span>
            </div>
            <CandidateRowOpen card={card} row={scored} pmBaseUrl={pmBaseUrl} />
          </div>
        </div>
      ) : null}

      {compare ? decide : null}
    </div>
  );
}

/** "with shared works, name agreed, no competitor": the facts the decision's
 *  audit row kept, in words (the papers themselves were not kept). */
function thenFacts(t: NonNullable<OrcidConfirmedCard["then"]>): string {
  return [
    t.shared === null ? null : t.shared > 0 ? "with shared works" : "no shared works",
    t.nameAgrees === null ? null : t.nameAgrees ? "name agreed" : "name differed",
    t.competitor === null ? null : t.competitor ? "a competitor" : "no competitor",
  ]
    .filter(Boolean)
    .join(", ");
}

/** The queue's own evidence row for the iD on file: open by default, with
 *  nothing to decide in it (the decisions are the bar above). */
function CandidateRowOpen({
  card,
  row,
  pmBaseUrl,
}: {
  card: OrcidConfirmedCard["card"];
  row: OrcidQueueRow;
  pmBaseUrl: string | null;
}) {
  const [open, setOpen] = useState(true);
  return (
    <CandidateRow
      card={card}
      row={row}
      isBest={false}
      isOpen={open}
      outcome={null}
      onToggle={() => setOpen((o) => !o)}
      onOpen={() => undefined}
      onShared={() => undefined}
      canDecide={false}
      busy={false}
      pmBaseUrl={pmBaseUrl}
      conflict={false}
      onDismiss={() => undefined}
    />
  );
}
