"use client";

/**
 * The ORCID librarian queue (`/edit/orcid-queue`, v3 —
 * Roadmap/orcid-queue-v3-redesign-plan.md, PR A).
 *
 * Master–detail. The scholar list on the left holds every scholar in the
 * queue (the page's summaries); J / K moves between them. Each row carries a
 * 5-step "Match evidence" meter taken from the scholar's best iD (Weak 1 …
 * Email verified 5); a competitor blocks steps 3–5, drawn amber. Search (name,
 * CWID, iD with or without dashes), Confidence, Decision and Possible errors
 * run here over the summaries; person type, department, institution and how
 * discovered run on the server (`orcid-queue-filter-bar.tsx`).
 *
 * The right panel loads the selected scholar's card
 * (`GET /api/edit/orcid-queue/scholar`): one table row per candidate iD, a
 * column per signal, best first. Opening a row shows its evidence (the
 * competitor rule that fired and who, names, signals, and publications ORCID
 * vs. ReCiter) and the one decision bar: Confirm (Replace with this iD when a
 * different iD is on file), Not this person, and "Also mark the other N Not
 * this person". "None of these" marks every open iD. An email auto-confirmed
 * iD shows Undo.
 *
 * Decision defaults to Unassigned (no decision yet). A scholar decided here
 * stays in the list until you move on. Decisions are not re-read after the
 * write (the replica may lag); they show in place. Imports only the pure
 * `@/lib/edit/orcid-queue`.
 *
 * A third mode, "Confirmed" (`confirmedView`, flag `ORCID_CONFIRMED_VIEW`), lists
 * the iDs already on file for rechecking: `orcid-queue/confirmed.tsx`, which
 * loads its own list and has its own filters.
 *
 * A fourth, "Former and alumni" (`notInScholars`, flag `ORCID_NOT_IN_SCHOLARS_VIEW`,
 * never for a unit administrator), is a read-only table of records matched to
 * people with no Scholars profile: `orcid-queue/not-in-scholars.tsx`.
 *
 * `tabs` (flag `ORCID_IDS_TABS`) groups the same four modes into three tabs:
 * To review (One at a time and Bulk review, a toggle inside the tab), On file
 * (the Confirmed mode) and Former and alumni. Layout only: every mode is offered
 * to exactly the viewers it is offered to without it.
 *
 * `compare` (flag `ORCID_COMPARE_VIEW`) names match evidence on four labels
 * (Strong, Moderate, Thin, Conflicting) and shows `orcid-queue/compare-card.tsx`
 * in the right panel for every scholar with an iD to decide (`isCompareCard`):
 * one candidate or several, with or without a different iD on file.
 *
 * `lookup` (flag `ORCID_LOOKUP`, tabs only) adds a look-up box beside the title:
 * Enter there, or in a tab's own search box, shows `orcid-queue/lookup.tsx` in
 * place of the tab body, under a fourth tab "Look up: <text>". Esc, the tab's ×
 * or any other tab closes it and the tab underneath is as it was left. The text
 * is local state, like every search box here (only the server filter is in the
 * URL).
 */
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { DecisionStatusBar } from "@/components/edit/news-review-shared";
import {
  matchesQueueView,
  OrcidQueueFilterBar,
  type OrcidQueueClientFilter,
} from "@/components/edit/orcid-queue-filter-bar";
import { errorMessage, postBatch } from "@/components/edit/orcid-queue-api";
import { OrcidBulkReview, OrcidBulkRuleControls } from "@/components/edit/orcid-queue-bulk";
import {
  CARD,
  CompareView,
  decidedHere,
  type DecideOpts,
  fmt,
  isResolved,
  isTypingTarget,
  openRows,
  type Outcome,
  pairKey,
  plural,
  type UndoItem,
} from "@/components/edit/orcid-queue/shared";
import { CompareCard } from "@/components/edit/orcid-queue/compare-card";
import { FlagView } from "@/components/edit/orcid-queue/flag-for-library";
import { IdentityDrawer } from "@/components/edit/orcid-queue/identity-drawer";
import { OrcidConfirmedView } from "@/components/edit/orcid-queue/confirmed";
import { OrcidLookupPanel } from "@/components/edit/orcid-queue/lookup";
import { OrcidNotInScholarsView } from "@/components/edit/orcid-queue/not-in-scholars";
import { ScholarDetail } from "@/components/edit/orcid-queue/scholar-detail";
import { ScholarList } from "@/components/edit/orcid-queue/scholar-list";
import { ReadOnlyNote, VIEW_AS_READ_ONLY } from "@/components/edit/queue-help";
import type { DataQualityFacets } from "@/lib/api/data-quality";
import {
  compareSummaries,
  EMPTY_ORCID_QUEUE_FILTER,
  isCompareCard,
  isEmptyOrcidQueueFilter,
  ORCID_BULK_MAX,
  ORCID_BULK_RULE_DEFAULT,
  type OrcidQueueCard,
  type OrcidQueueData,
  type OrcidQueueFilter,
  type OrcidQueueRow,
  type OrcidQueueSort,
  type OrcidBulkRule,
} from "@/lib/edit/orcid-queue";
import { isLookupQuery, ORCID_LOOKUP_MAX } from "@/lib/edit/orcid-lookup";
import { cn } from "@/lib/utils";

async function postDecision(
  body: Record<string, unknown>,
): Promise<{ ok: true } | { ok: false; message: string; code?: string }> {
  try {
    const res = await fetch("/api/edit/orcid-queue/decide", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (res.ok) return { ok: true };
    const data = (await res.json().catch(() => null)) as { error?: string } | null;
    return { ok: false, message: errorMessage(res.status, data?.error), code: data?.error };
  } catch {
    return { ok: false, message: "We couldn't record that. Please try again." };
  }
}

type Mode = "one" | "bulk" | "confirmed" | "nis";
/** The modes with a list of their own: no queue filter bar, no queue card. */
const ownList = (m: Mode) => m === "confirmed" || m === "nis";

const IDENTITY_KEY = "orcid-identity-drawer";
const IDENTITY_WIDE = "(min-width: 1600px)";

export function OrcidQueue({
  data,
  basePath,
  readOnly,
  facets = null,
  pmBaseUrl = null,
  header = null,
  confirmedView = false,
  notInScholars = null,
  nisDecide = false,
  tabs = false,
  compare = false,
  flag = false,
  lookup: lookupOn = false,
  lookupSearch = false,
  initialLookup = null,
  initialOpen = null,
  initialTab = null,
}: {
  /** `ORCID_LOOKUP` is on (with `tabs`): the look-up box and its panel. */
  lookup?: boolean;
  /** `?lookup=` (the Profiles list's ORCID iD cell): open the look-up on this text. */
  initialLookup?: string | null;
  /** `?open=` (ORCID coverage's Start with these): open this person's evidence in To
   *  review when they are listed there; else `initialLookup` stays open on them. */
  initialOpen?: string | null;
  /** `?tab=nis` (ORCID coverage's people who left): open on Former and alumni.
   *  `?tab=onfile&open=` (the profile's "See the evidence"): open that person's card
   *  on the On file tab. */
  initialTab?: "nis" | "onfile" | null;
  /** `ORCID_LOOKUP_SEARCH` is on (with `lookup`): the look-up's person card. */
  lookupSearch?: boolean;
  /** `ORCID_UNIT_ADMIN_FLAG` is on: a unit administrator gets "Flag for the
   *  library" where an iD is tied to someone outside their units. */
  flag?: boolean;
  /** `ORCID_COMPARE_VIEW` is on: the four-label evidence scale, and the compare
   *  card for a scholar with an iD to decide. */
  compare?: boolean;
  /** `ORCID_IDS_TABS` is on: three tabs in place of the Review mode toggle. */
  tabs?: boolean;
  /** `ORCID_NOT_IN_SCHOLARS_VIEW` is on and the viewer is unscoped: offer the
   *  Former and alumni mode, with this many rows. null = no mode. */
  notInScholars?: number | null;
  /** `ORCID_NOT_IN_SCHOLARS_DECIDE` is on: Confirm and Not them on that mode. */
  nisDecide?: boolean;
  /** `ORCID_CONFIRMED_VIEW` is on: offer the Confirmed mode. */
  confirmedView?: boolean;
  /** The page's title block, set beside the mode toggle. */
  header?: React.ReactNode;
  data: OrcidQueueData;
  basePath: string;
  /** View as: every control off (the routes refuse impersonated decisions). */
  readOnly: boolean;
  /** The filter bar's person facets; null = unavailable (source filter only). */
  facets?: DataQualityFacets | null;
  /** v2.1: Publication Manager's https base URL (`publicationManagerBaseUrl`);
   *  null = no Publication Manager links. */
  pmBaseUrl?: string | null;
}) {
  const { summaries, filter } = data;
  /** A unit administrator: their own people, one at a time (no Bulk review). */
  const scoped = data.scoped === true;
  const [view, setView] = useState<OrcidQueueClientFilter>({
    q: "",
    bands: [],
    decision: "open",
    errorsOnly: false,
  });
  const [sort, setSort] = useState<OrcidQueueSort>("strong");
  const [sel, setSel] = useState<string | null>(null);
  /** The scholar just decided: kept in the list until you move on. */
  const [sticky, setSticky] = useState<string | null>(null);
  const [outcomes, setOutcomes] = useState<Record<string, Outcome>>({});
  /** The dismissed pairs a confirm retired as the scholar's duplicate records. */
  const [retiredPairs, setRetiredPairs] = useState<ReadonlySet<string>>(new Set());
  const [cards, setCards] = useState<Record<string, OrcidQueueCard | "error" | "gone">>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The iD a Confirm was refused for because another record holds it: the banner
   *  links to the look-up, which names the holder (scoped) and opens it in On file. */
  const [heldOrcid, setHeldOrcid] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  /** The last decision's undo, while its toast is up. */
  const [undo, setUndo] = useState<{ items: UndoItem[]; select?: string } | null>(null);
  const [undoing, setUndoing] = useState(false);
  const startOnNis = initialTab === "nis" && notInScholars !== null;
  const [mode, setMode] = useState<Mode>(startOnNis ? "nis" : "one");
  /** Former and alumni loads when first opened and stays mounted. */
  const [nisOpened, setNisOpened] = useState(startOnNis);
  /** The Confirmed view stays mounted once opened, so its list and place survive
   *  a look at another mode. */
  const [confirmedOpened, setConfirmedOpened] = useState(false);
  /** Its Worth rechecking count, once it has asked the server. */
  const [confirmedCount, setConfirmedCount] = useState<number | null>(null);
  /** The To review tab reopens on the mode it was last on. */
  const reviewMode = useRef<"one" | "bulk">("one");
  /** `ORCID_COMPARE_VIEW`: the On file decision a toast reports, and its Undo.
   *  Offered only while that toast (`text`) is the one showing. */
  const [confirmedUndo, setConfirmedUndo] = useState<{
    text: string;
    cwid: string;
    run: () => void;
  } | null>(null);
  const confirmedToast = useCallback(
    (text: string, onFileUndo?: { cwid: string; run: () => void }) => {
      setUndo(null);
      setConfirmedUndo(onFileUndo ? { text, ...onFileUndo } : null);
      setToast(text);
    },
    [],
  );
  const confirmedUndoGone = useCallback(
    (cwid: string) => setConfirmedUndo((u) => (u?.cwid === cwid ? null : u)),
    [],
  );
  const onFileUndo = !undo && confirmedUndo?.text === toast ? confirmedUndo : null;
  const openInQueue = useCallback((cwid: string) => {
    reviewMode.current = "one";
    setMode("one");
    setView({ q: cwid, bands: [], decision: null, errorsOnly: false });
    setSel(null);
    setSticky(null);
  }, []);
  const router = useRouter();
  /** The look-up box's text, and the text being looked up (null = closed). */
  const opening =
    lookupOn && initialLookup !== null && isLookupQuery(initialLookup)
      ? initialLookup.trim().slice(0, ORCID_LOOKUP_MAX)
      : null;
  const [lookupText, setLookupText] = useState(opening ?? "");
  const [lookup, setLookup] = useState<string | null>(opening);
  const looking = lookup !== null;
  // Focus: the panel replaces the tab body, so the box that had focus (a tab's
  // own search box) or the × can leave the page. Opening and closing put focus
  // in the look-up box; opening a person puts it on the tab they are in.
  const lookupBox = useRef<HTMLInputElement>(null);
  const tabButtons = useRef<Partial<Record<"review" | "confirmed" | "nis", HTMLButtonElement | null>>>({});
  const runLookup = useCallback((raw: string) => {
    const text = raw.trim().slice(0, ORCID_LOOKUP_MAX);
    if (!isLookupQuery(text)) return;
    setLookupText(text);
    setLookup(text);
    lookupBox.current?.focus();
  }, []);
  /** People the look-up's person card wrote about (Send to the queue, Not this
   *  person, or an Undo of either): this page's list and cards are behind. */
  const lookupChanged = useRef(new Set<string>());
  const onLookupChanged = useCallback((cwid: string) => {
    lookupChanged.current.add(cwid);
  }, []);
  /** Leaving the look-up: forget those people's cards (each is fetched once and
   *  kept). True when there were any; the caller then re-reads the list. */
  const flushLookupChanges = useCallback(() => {
    const stale = lookupChanged.current;
    if (stale.size === 0) return false;
    lookupChanged.current = new Set();
    setCards((c) => Object.fromEntries(Object.entries(c).filter(([k]) => !stale.has(k))));
    return true;
  }, []);
  const closeLookup = useCallback(() => {
    setLookup(null);
    lookupBox.current?.focus();
    if (flushLookupChanges()) router.refresh();
  }, [flushLookupChanges, router]);
  /** The server filter a look-up row dropped from the URL (see `openFromLookup`). */
  const [dropped, setDropped] = useState<OrcidQueueFilter | null>(null);
  /** The person a look-up row asked the On file or Former and alumni tab to show. */
  const [confirmedFocus, setConfirmedFocus] = useState<{ cwid: string } | null>(null);
  const [nisFocus, setNisFocus] = useState<{ cwid: string } | null>(null);
  const openFromLookup = (dest: "review" | "onfile" | "nis", cwid: string) => {
    const changed = flushLookupChanges();
    setLookup(null);
    (
      tabButtons.current[dest === "onfile" ? "confirmed" : dest] ?? lookupBox.current
    )?.focus();
    if (dest === "onfile") {
      setConfirmedFocus({ cwid });
      setConfirmedOpened(true);
      setMode("confirmed");
      if (changed) router.refresh();
    } else if (dest === "nis") {
      setNisFocus({ cwid });
      setNisOpened(true);
      setMode("nis");
      if (changed) router.refresh();
    } else {
      // The list is as old as the page and cut by the URL's filter: re-read it,
      // unfiltered, when the person is not in it.
      // And re-read it, under the filter it has, when the look-up changed it.
      const listed = summaries.some((s) => s.cwid === cwid);
      if (!listed || changed) {
        if (listed || isEmptyOrcidQueueFilter(filter)) router.refresh();
        else {
          // The filter bar mounts again now, before the unfiltered page
          // arrives, and keeps the filter it mounts with: give it the empty one.
          setDropped(filter);
          router.replace(basePath);
        }
      }
      openInQueue(cwid);
      // The search is a substring match: open this person, not the first hit.
      setSel(cwid);
    }
  };
  /** Another scholar a card names (`ORCID_LOOKUP`): To review when they are in
   *  its list, else the look-up, which says where they are. */
  const openScholar = (cwid: string) =>
    summaries.some((s) => s.cwid === cwid) ? openFromLookup("review", cwid) : runLookup(cwid);
  // Once, on arrival: the deep link names someone On file or To review lists.
  useEffect(() => {
    if (initialTab === "onfile") {
      if (confirmedView && initialOpen) openFromLookup("onfile", initialOpen);
    } else if (initialOpen && summaries.some((s) => s.cwid === initialOpen))
      openFromLookup("review", initialOpen);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!looking) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeLookup();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [looking, closeLookup]);
  /** Bulk review's match count, once it has asked the server. */
  const [bulkCount, setBulkCount] = useState<number | null>(null);
  const [bulkRule, setBulkRule] = useState<OrcidBulkRule>(ORCID_BULK_RULE_DEFAULT);
  /** Bulk review, Cornell Ithaca rows: only those with a verified email. */
  const [bulkNeedEmail, setBulkNeedEmail] = useState(false);
  // Bulk review works on unassigned scholars only, whatever the one-at-a-time
  // view's Decision and Confidence say (its filter row shows neither).
  const shownView = useMemo<OrcidQueueClientFilter>(
    () => (mode === "bulk" ? { ...view, bands: [], decision: "open" } : view),
    [mode, view],
  );
  const canDecide = !readOnly;
  const isIthaca = useCallback(
    (cwid: string) => summaries.some((s) => s.cwid === cwid && s.campus === "ithaca"),
    [summaries],
  );

  const list = useMemo(
    () =>
      summaries
        .filter(
          (s) =>
            s.cwid === sticky ||
            // Scholars decided on this page stay listed (greyed) so the run reads as progress.
            matchesQueueView(
              s,
              shownView,
              (x) =>
                x.candidates.length > 0 && (!isResolved(x, outcomes) || decidedHere(x, outcomes)),
            ),
        )
        .sort(compareSummaries(sort)),
    [summaries, shownView, sort, outcomes, sticky],
  );
  const current = list.find((s) => s.cwid === sel) ?? list[0] ?? null;

  const detailRef = useRef<HTMLElement>(null);
  const select = useCallback((cwid: string) => {
    setSel(cwid);
    setSticky(null);
    setError(null);
    // A scholar picked from further down the page starts at their header.
    if ((detailRef.current?.getBoundingClientRect().top ?? 0) < 0)
      detailRef.current?.scrollIntoView({ block: "start" });
  }, []);

  // J / K move through the list; Z undoes the last decision while its toast is up.
  const undoRef = useRef<(() => Promise<void>) | null>(null);
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const lookingRef = useRef(looking);
  lookingRef.current = looking;
  const compareRef = useRef(compare);
  compareRef.current = compare;
  const listRef = useRef(list);
  listRef.current = list;
  const currentRef = useRef(current);
  currentRef.current = current;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTypingTarget(e)) return;
      if (e.key === "z") {
        // `ORCID_COMPARE_VIEW`: on the On file tab Z is that tab's own Undo.
        if (compareRef.current && modeRef.current === "confirmed") return;
        // Not while the look-up covers the tab: Z there would undo a decision
        // the reviewer can no longer see.
        if (undoRef.current && !lookingRef.current) void undoRef.current();
        return;
      }
      if (modeRef.current !== "one" || lookingRef.current) return;
      if (e.key !== "j" && e.key !== "k") return;
      const l = listRef.current;
      if (l.length === 0) return;
      const i = Math.max(
        0,
        l.findIndex((s) => s.cwid === currentRef.current?.cwid),
      );
      const next = l[Math.min(l.length - 1, Math.max(0, i + (e.key === "j" ? 1 : -1)))]!;
      select(next.cwid);
      document
        .querySelector(`[data-testid="orcid-queue-item-${next.cwid.replace(/["\\]/g, "")}"]`)
        ?.scrollIntoView({ block: "nearest" });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [select]);

  // The selected scholar's card, fetched once.
  const cwid = current?.cwid ?? null;
  const card = cwid ? cards[cwid] : undefined;

  // `ORCID_IDENTITY_DRAWER`: the drawer beside a compare card that carries
  // `identity` (the server adds it only with the flag on). Its open state is
  // the reviewer's last choice, else open at 1600px and wider; below that an
  // open drawer folds the scholar list to a rail.
  const [wide, setWide] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  useEffect(() => {
    // ponytail: no matchMedia (jsdom) reads as narrow.
    const mq = typeof window.matchMedia === "function" ? window.matchMedia(IDENTITY_WIDE) : null;
    const saved = localStorage.getItem(IDENTITY_KEY);
    setWide(!!mq?.matches);
    setDrawerOpen(saved === null ? !!mq?.matches : saved === "open");
    const onChange = () => setWide(!!mq?.matches);
    mq?.addEventListener("change", onChange);
    return () => mq?.removeEventListener("change", onChange);
  }, []);
  const setDrawer = useCallback((open: boolean) => {
    setDrawerOpen(open);
    localStorage.setItem(IDENTITY_KEY, open ? "open" : "closed");
  }, []);
  const hasIdentity =
    compare &&
    mode === "one" &&
    !looking &&
    typeof card === "object" &&
    !!card.identity &&
    isCompareCard(card);
  const showDrawer = hasIdentity && drawerOpen;
  const railList = showDrawer && !wide;
  const drawerRef = useRef({ hasIdentity, drawerOpen });
  drawerRef.current = { hasIdentity, drawerOpen };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTypingTarget(e) || !drawerRef.current.hasIdentity) return;
      if (e.key === "i") setDrawer(!drawerRef.current.drawerOpen);
      else if (e.key === "Escape" && drawerRef.current.drawerOpen) setDrawer(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setDrawer]);
  useEffect(() => {
    if (!cwid || card !== undefined) return;
    let live = true;
    fetch(`/api/edit/orcid-queue/scholar?cwid=${encodeURIComponent(cwid)}`)
      .then(async (res) => {
        const v = res.ok
          ? ((await res.json()) as OrcidQueueCard)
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

  const decide = useCallback(
    async (
      c: OrcidQueueCard,
      row: OrcidQueueRow,
      decision: "confirm" | "dismiss",
      opts: DecideOpts = {},
    ): Promise<boolean> => {
      if (!canDecide || busy) return false;
      setBusy(true);
      setError(null);
      const others = opts.others ?? [];
      const r = await postDecision({
        cwid: row.cwid,
        orcid: row.orcid,
        decision,
        ...(decision === "confirm" && row.state === "conflict" ? { replace: true } : {}),
        ...(others.length > 0 ? { dismissOthers: others.map((o) => o.orcid) } : {}),
        ...(opts.noneOfThese ? { noneOfThese: true } : {}),
        ...(opts.retire && others.length > 0 ? { retireOthers: true } : {}),
        ...(opts.shared
          ? { shared: { cwid: opts.shared.cwid, belongs: opts.shared.belongs } }
          : {}),
      });
      setBusy(false);
      if (!r.ok) {
        setError(r.message);
        setHeldOrcid(r.code === "held_by_other" ? row.orcid : null);
        return false;
      }
      const undone = decision === "dismiss" && row.autoConfirmed;
      // How the others were ruled out, for the compare card's wording.
      setRetiredPairs((s) => {
        const next = new Set(s);
        for (const x of others)
          if (opts.retire) next.add(pairKey(x.cwid, x.orcid));
          else next.delete(pairKey(x.cwid, x.orcid));
        return next;
      });
      setOutcomes((o) => ({
        ...o,
        [pairKey(row.cwid, row.orcid)]: undone
          ? "undone"
          : decision === "confirm"
            ? "confirmed"
            : "dismissed",
        ...Object.fromEntries(others.map((x) => [pairKey(x.cwid, x.orcid), "dismissed" as const])),
      }));
      // Undo: only the actor's own plain decisions. A Replace would not bring
      // the replaced iD back on file, an email auto-confirm Undo would not
      // restore the confirm, and a shared-iD decision spans two scholars.
      const undoable =
        !opts.shared && !undone && !(decision === "confirm" && row.state === "conflict");
      setUndo(
        undoable
          ? {
              select: c.cwid,
              items: [
                decision === "confirm"
                  ? { cwid: row.cwid, confirmed: row.orcid, dismissed: others.map((o) => o.orcid) }
                  : { cwid: row.cwid, dismissed: [row.orcid, ...others.map((o) => o.orcid)] },
              ],
            }
          : null,
      );
      // Move on once the scholar is decided: a confirm, None of these, or the
      // last open iD ruled out. A dismissal that leaves iDs open stays put.
      const ruledOut = new Set([row.orcid, ...others.map((o) => o.orcid)]);
      const left = openRows(c, outcomes).filter((r) => !ruledOut.has(r.orcid));
      const done = decision === "confirm" || opts.noneOfThese || left.length === 0 || !!opts.shared;
      const l = listRef.current;
      const next = done ? l[l.findIndex((s) => s.cwid === c.cwid) + 1] : undefined;
      if (next) {
        setSticky(null);
        setSel(next.cwid);
      } else {
        setSticky(c.cwid);
        setSel(c.cwid);
      }
      setToast(
        opts.shared
          ? opts.shared.belongs
            ? `Confirmed for ${opts.shared.name}, and ruled out here. ${isIthaca(opts.shared.cwid) ? "It stays in Scholars." : "Reaches WCM Identity overnight."}`
            : "Marked not this person for both scholars. The iD won't be suggested to either again."
          : undone
            ? "Undone. The iD is off file and won't be suggested again."
            : opts.noneOfThese
              ? `Marked ${others.length === 0 ? "the iD" : `all ${others.length + 1} iDs`} not this person. They won't be suggested again.`
              : decision === "confirm"
                ? `${row.state === "conflict" ? "Replaced" : "Confirmed"}. The iD is on file and ${isIthaca(row.cwid) ? "stays in Scholars" : "reaches WCM Identity overnight"}.${
                    others.length > 0
                      ? ` ${others.length === 1 ? "The other iD is" : `The other ${others.length} iDs are`} ${opts.retire ? "retired as duplicate records." : "marked not this person."}`
                      : ""
                  }`
                : "Marked not this person. The iD won't be suggested again.",
      );
      return true;
    },
    [canDecide, busy, outcomes, isIthaca],
  );

  const runUndo = useCallback(async () => {
    if (!undo || undoing || !canDecide) return;
    setUndoing(true);
    // A bulk confirm can run past one request's worth: undo in chunks.
    const results: Array<{ cwid: string; ok: boolean; code?: string }> = [];
    for (let i = 0; i < undo.items.length; i += ORCID_BULK_MAX) {
      const part = await postBatch<{ cwid: string; ok: boolean; code?: string }>(
        "/api/edit/orcid-queue/undo",
        { items: undo.items.slice(i, i + ORCID_BULK_MAX) },
      );
      if (!part.ok) {
        setError(part.message);
        break;
      }
      results.push(...part.results);
    }
    setUndoing(false);
    if (results.length === 0) return;
    const r = { results };
    const okCwids = new Set(r.results.filter((x) => x.ok).map((x) => x.cwid));
    const back = new Set(
      undo.items
        .filter((i) => okCwids.has(i.cwid))
        .flatMap((i) =>
          [i.confirmed, ...(i.dismissed ?? [])].filter(Boolean).map((o) => pairKey(i.cwid, o!)),
        ),
    );
    setOutcomes((o) => Object.fromEntries(Object.entries(o).filter(([k]) => !back.has(k))));
    const failed = r.results.filter((x) => !x.ok);
    if (failed.length > 0) setError(errorMessage(409, failed[0]!.code));
    if (undo.select && okCwids.has(undo.select)) {
      setSticky(null);
      setSel(undo.select);
    }
    setUndo(null);
    setToast(
      failed.length === 0
        ? "Undone. Back in the queue, undecided."
        : `Undid ${fmt(okCwids.size)}; ${fmt(failed.length)} could not be undone.`,
    );
  }, [undo, undoing, canDecide]);
  undoRef.current = undo ? runUndo : null;

  /** The To review tab's count: scholars with an iD still undecided, which is
   *  what the tab opens on (Decision: Unassigned). From the loaded summaries. */
  const toReview = useMemo(
    () =>
      tabs
        ? summaries.filter((s) => s.candidates.length > 0 && !isResolved(s, outcomes)).length
        : 0,
    [tabs, summaries, outcomes],
  );

  const moveNext = () => {
    const i = list.findIndex((s) => s.cwid === current?.cwid);
    const next = list[i + 1];
    if (next) select(next.cwid);
    else setSticky(null);
  };

  const tabCount = (n: number, testId: string) => (
    <span className="text-muted-foreground font-normal tabular-nums" data-testid={testId}>
      {fmt(n)}
    </span>
  );

  return (
    <CompareView.Provider value={compare}>
    <FlagView.Provider value={flag && scoped && !readOnly}>
    <div className="flex flex-col gap-4" data-slot="orcid-queue">
      {tabs ? (
        <>
          {lookupOn ? (
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="min-w-0 flex-1">{header}</div>
              <form
                role="search"
                className="flex shrink-0 items-center gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  runLookup(lookupText);
                }}
              >
                <input
                  ref={lookupBox}
                  type="search"
                  value={lookupText}
                  onChange={(e) => setLookupText(e.target.value)}
                  maxLength={ORCID_LOOKUP_MAX}
                  placeholder="Name, CWID, iD or orcid.org link"
                  aria-label="Look up a person or an ORCID iD in every tab"
                  className="border-apollo-border-strong bg-apollo-surface h-[34px] w-[280px] rounded-lg border px-2.5 text-[13.5px] outline-none"
                  data-testid="orcid-lookup-box"
                />
                <button
                  type="submit"
                  className="border-apollo-border-strong bg-apollo-surface h-[34px] rounded-lg border px-3 text-[13.5px] whitespace-nowrap"
                  data-testid="orcid-lookup-submit"
                >
                  Look up
                </button>
                {looking ? (
                  <span className="text-muted-foreground text-[12.5px]">Esc to close</span>
                ) : null}
              </form>
            </div>
          ) : (
            header
          )}
          {confirmedView || notInScholars !== null || looking ? (
            <div
              role="tablist"
              aria-label="Which iDs"
              className="border-apollo-border-strong flex flex-wrap gap-x-[26px] border-b"
              data-testid="orcid-queue-tabs"
            >
              {(
                [
                  ["review", "To review"],
                  ...(confirmedView ? ([["confirmed", "On file"]] as const) : []),
                  ...(notInScholars !== null ? ([["nis", "Former and alumni"]] as const) : []),
                ] as ReadonlyArray<readonly ["review" | "confirmed" | "nis", string]>
              ).map(([k, label]) => {
                const selected = !looking && (k === "review" ? !ownList(mode) : mode === k);
                return (
                  <button
                    key={k}
                    ref={(el) => {
                      tabButtons.current[k] = el;
                    }}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    onClick={() => {
                      setLookup(null);
                      if (flushLookupChanges()) router.refresh();
                      if (k !== "review") setMode(k);
                      else if (ownList(mode)) setMode(reviewMode.current);
                      if (k === "confirmed") setConfirmedOpened(true);
                      if (k === "nis") setNisOpened(true);
                    }}
                    className={cn(
                      "inline-flex items-center gap-[7px] px-0.5 py-2.5 text-[14px]",
                      selected
                        ? "font-semibold shadow-[inset_0_-2px_0_var(--apollo-maroon)]"
                        : "text-muted-foreground",
                    )}
                    data-testid={`orcid-queue-tab-${k}`}
                  >
                    {label}
                    {k === "review" ? tabCount(toReview, "orcid-queue-review-count") : null}
                    {k === "confirmed" && confirmedCount !== null ? (
                      <span
                        className="border-apollo-amber-tint-border bg-apollo-amber-tint text-apollo-amber rounded-full border px-2 py-1 text-[11px] leading-none font-medium whitespace-nowrap"
                        data-testid="orcid-queue-confirmed-count"
                      >
                        {fmt(confirmedCount)} to recheck
                      </span>
                    ) : null}
                    {k === "nis" && notInScholars !== null
                      ? tabCount(notInScholars, "orcid-queue-nis-count")
                      : null}
                  </button>
                );
              })}
              {looking ? (
                <span
                  role="tab"
                  aria-selected
                  className="inline-flex items-center gap-[7px] px-0.5 py-2.5 text-[14px] font-semibold shadow-[inset_0_-2px_0_var(--apollo-maroon)]"
                  data-testid="orcid-queue-tab-lookup"
                >
                  Look up: {lookup}
                  <button
                    type="button"
                    onClick={closeLookup}
                    aria-label="Close the look-up"
                    className="text-muted-foreground px-1 font-normal"
                    data-testid="orcid-lookup-close"
                  >
                    ×
                  </button>
                </span>
              ) : null}
            </div>
          ) : null}
          {/* A unit administrator has no Bulk review, so no toggle. */}
          {scoped || ownList(mode) || looking ? null : (
            <div
              role="group"
              aria-label="Review mode"
              className="border-apollo-border-strong bg-apollo-rail flex w-max gap-0.5 rounded-[10px] border p-[3px]"
              data-testid="orcid-queue-mode"
            >
              {(["one", "bulk"] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  aria-pressed={mode === k}
                  onClick={() => {
                    reviewMode.current = k;
                    setMode(k);
                  }}
                  className={cn(
                    "rounded-[7px] px-3 py-1.5 text-[13px]",
                    mode === k
                      ? "bg-apollo-surface font-medium shadow-[0_1px_2px_rgba(42,36,33,0.12)]"
                      : "text-muted-foreground",
                  )}
                  data-testid={`orcid-queue-mode-${k}`}
                >
                  {k === "one" ? "One at a time" : "Bulk review"}
                  {k === "bulk" && bulkCount !== null ? (
                    <span
                      className="text-muted-foreground ml-1.5 tabular-nums"
                      data-testid="orcid-queue-bulk-count"
                    >
                      {fmt(bulkCount)}
                    </span>
                  ) : null}
                </button>
              ))}
            </div>
          )}
        </>
      ) : (
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1">{header}</div>
        {scoped && !confirmedView && notInScholars === null ? null : (
        <div
          role="tablist"
          aria-label="Review mode"
          className="border-apollo-border-strong bg-apollo-rail flex w-max shrink-0 gap-0.5 rounded-[10px] border p-[3px]"
          data-testid="orcid-queue-mode"
        >
          {(
            [
              ["one", "One at a time"],
              // A unit administrator has no Bulk review.
              ...(scoped ? [] : ([["bulk", "Bulk review"]] as const)),
              ...(confirmedView ? ([["confirmed", "Confirmed"]] as const) : []),
              ...(notInScholars !== null ? ([["nis", "Former and alumni"]] as const) : []),
            ] as ReadonlyArray<readonly [Mode, string]>
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={mode === k}
              onClick={() => {
                setMode(k);
                if (k === "confirmed") setConfirmedOpened(true);
                if (k === "nis") setNisOpened(true);
              }}
              className={cn(
                "rounded-[7px] px-3.5 py-1.5 text-[13px]",
                mode === k
                  ? "bg-apollo-surface font-medium shadow-[0_1px_2px_rgba(42,36,33,0.12)]"
                  : "text-muted-foreground",
              )}
              data-testid={`orcid-queue-mode-${k}`}
            >
              {label}
              {k === "bulk" && bulkCount !== null ? (
                <span
                  className="text-muted-foreground ml-1.5 tabular-nums"
                  data-testid="orcid-queue-bulk-count"
                >
                  {fmt(bulkCount)}
                </span>
              ) : null}
              {k === "confirmed" && confirmedCount !== null ? (
                <span
                  className="text-muted-foreground ml-1.5 tabular-nums"
                  title="Worth rechecking"
                  data-testid="orcid-queue-confirmed-count"
                >
                  {fmt(confirmedCount)}
                </span>
              ) : null}
              {k === "nis" && notInScholars !== null ? (
                <span
                  className="text-muted-foreground ml-1.5 tabular-nums"
                  data-testid="orcid-queue-nis-count"
                >
                  {fmt(notInScholars)}
                </span>
              ) : null}
            </button>
          ))}
        </div>
        )}
      </div>
      )}
      {ownList(mode) || looking ? null : (
      <OrcidQueueFilterBar
        onLookup={lookupOn ? runLookup : undefined}
        facets={facets}
        scoped={scoped}
        filter={dropped === filter ? EMPTY_ORCID_QUEUE_FILTER : filter}
        basePath={basePath}
        view={shownView}
        onView={(v) => {
          // Bulk review shows neither facet: keep what one-at-a-time had.
          setView(mode === "bulk" ? { ...v, bands: view.bands, decision: view.decision } : v);
          setSel(null);
          setSticky(null);
        }}
        summaries={summaries}
        facetSummaries={data.facetSummaries}
        // The counts' Unassigned is what "N left" counts: not yet decided here.
        isOpen={(s) => s.candidates.length > 0 && !isResolved(s, outcomes)}
        bulk={mode === "bulk"}
      >
        {mode === "bulk" ? (
          <OrcidBulkRuleControls
            rule={bulkRule}
            onRule={setBulkRule}
            needEmail={bulkNeedEmail}
            onNeedEmail={setBulkNeedEmail}
            // The list Bulk review reads, so the box shows only where its heading
            // and wording speak of Cornell Ithaca.
            hasIthaca={list.some((s) => s.campus === "ithaca")}
          />
        ) : null}
      </OrcidQueueFilterBar>
      )}

      {readOnly ? (
        <ReadOnlyNote testId="orcid-queue-read-only-note">{VIEW_AS_READ_ONLY}</ReadOnlyNote>
      ) : null}

      {error ? (
        <div
          role="alert"
          className="border-destructive bg-apollo-red-tint text-destructive flex items-center gap-3 rounded-lg border px-3 py-[9px] text-[13.5px]"
          data-testid="orcid-queue-error"
        >
          <span>{error}</span>
          {lookupOn && heldOrcid && error === errorMessage(409, "held_by_other") ? (
            <button
              type="button"
              onClick={() => {
                setError(null);
                runLookup(heldOrcid);
              }}
              className="font-medium underline"
              data-testid="orcid-queue-error-held-lookup"
            >
              See who holds it →
            </button>
          ) : null}
          <button type="button" onClick={() => setError(null)} className="ml-auto text-[13px]">
            Dismiss
          </button>
        </div>
      ) : null}

      {looking ? (
        <OrcidLookupPanel
          q={lookup}
          scoped={scoped}
          onOpen={openFromLookup}
          onChanged={onLookupChanged}
          search={lookupOn && lookupSearch}
        />
      ) : null}

      {mode === "bulk" ? (
        <div className={cn(looking && "hidden")}>
        <OrcidBulkReview
          list={list}
          rule={bulkRule}
          needEmail={bulkNeedEmail}
          outcomes={outcomes}
          canDecide={canDecide}
          onConfirmed={(pairs, skipped) => {
            setOutcomes((o) => ({
              ...o,
              ...Object.fromEntries(
                pairs.map((x) => [pairKey(x.cwid, x.orcid), "confirmed" as const]),
              ),
            }));
            setUndo(
              pairs.length > 0
                ? { items: pairs.map((x) => ({ cwid: x.cwid, confirmed: x.orcid })) }
                : null,
            );
            const ithaca = pairs.filter((x) => isIthaca(x.cwid)).length;
            const where =
              ithaca === 0
                ? "They reach WCM Identity overnight."
                : ithaca === pairs.length
                  ? "Cornell Ithaca iDs stay in Scholars."
                  : "WCM iDs reach WCM Identity overnight; Cornell Ithaca iDs stay in Scholars.";
            setToast(
              `Confirmed ${plural(pairs.length, "iD")}.${pairs.length > 0 ? ` ${where}` : ""}${
                skipped > 0
                  ? ` ${plural(skipped, "scholar")} no longer qualified and stayed in the queue.`
                  : ""
              }`,
            );
          }}
          onError={setError}
          onCount={setBulkCount}
        />
        </div>
      ) : null}

      {confirmedView && confirmedOpened ? (
        <div className={cn((mode !== "confirmed" || looking) && "hidden")}>
          <OrcidConfirmedView
            active={mode === "confirmed" && !looking}
            focus={confirmedFocus}
            onLookup={lookupOn ? runLookup : undefined}
            // Replace, for a person with no other iD open: the look-up's ORCID search.
            onLookupPerson={lookupOn && lookupSearch ? runLookup : undefined}
            canDecide={canDecide}
            pmBaseUrl={pmBaseUrl}
            onError={setError}
            onToast={confirmedToast}
            onUndoGone={confirmedUndoGone}
            onCount={setConfirmedCount}
            onFile={tabs}
            // `ORCID_COMPARE_VIEW`: the look-up's way in, which re-reads a list
            // that is stale or filtered and opens that person, not the first hit.
            onOpenInQueue={compare ? (cwid) => openFromLookup("review", cwid) : openInQueue}
          />
        </div>
      ) : null}

      {notInScholars !== null && nisOpened ? (
        <div className={cn((mode !== "nis" || looking) && "hidden")}>
          <OrcidNotInScholarsView
            focus={nisFocus}
            decide={nisDecide && !readOnly}
            bulk={nisDecide && !readOnly && !scoped}
            readOnly={readOnly}
          />
        </div>
      ) : null}

      <div
        className={cn(
          "grid items-start gap-5",
          !showDrawer
            ? "lg:grid-cols-[300px_minmax(0,1fr)]"
            : railList
              ? "lg:grid-cols-[64px_minmax(0,1fr)_320px]"
              : "lg:grid-cols-[300px_minmax(0,1fr)_320px]",
          (mode !== "one" || looking) && "hidden",
        )}
      >
        <ScholarList
          list={list}
          current={current}
          outcomes={outcomes}
          sort={sort}
          onSort={setSort}
          onSelect={select}
          collapsed={railList}
          onExpand={() => setDrawer(false)}
        />
        <section
          ref={detailRef}
          className={cn(CARD, "min-w-0 scroll-mt-[72px]")}
          data-testid="orcid-queue-detail"
        >
          {/* Not mounted in Confirmed or under the look-up: its C / X / N shortcuts
              would decide a hidden card. */}
          {ownList(mode) || looking ? null : !current ? (
            <p
              className="text-muted-foreground m-0 p-8 text-center text-[14px]"
              data-testid="orcid-queue-empty"
            >
              No scholars match these filters.
            </p>
          ) : card === undefined ? (
            <p className="text-muted-foreground m-0 p-8 text-[14px]">Loading {current.name}…</p>
          ) : card === "error" ? (
            <p className="text-destructive m-0 p-8 text-[14px]" role="alert">
              We couldn&rsquo;t load {current.name}. Reload the page to try again.
            </p>
          ) : card === "gone" ? (
            <p className="text-muted-foreground m-0 p-8 text-[14px]" data-testid="orcid-queue-gone">
              {current.name} left the queue since the page loaded: someone decided their iDs, or the
              weekly evidence run dropped them.
            </p>
          ) : compare && isCompareCard(card) ? (
            // An iD to decide: the side-by-side compare. An email auto-confirmed
            // iD, or nothing left open, keeps the card below.
            <CompareCard
              key={card.cwid}
              card={card}
              outcomes={outcomes}
              retiredPairs={retiredPairs}
              canDecide={canDecide}
              busy={busy}
              pmBaseUrl={pmBaseUrl}
              ithaca={isIthaca(card.cwid)}
              hasNext={list.findIndex((s) => s.cwid === card.cwid) < list.length - 1}
              onDecide={(row, decision, opts) => decide(card, row, decision, opts)}
              onNext={moveNext}
              onOpenScholar={lookupOn ? openScholar : undefined}
              onIdentity={hasIdentity ? () => setDrawer(!drawerOpen) : undefined}
            />
          ) : (
            <ScholarDetail
              key={card.cwid}
              card={card}
              outcomes={outcomes}
              canDecide={canDecide}
              busy={busy}
              pmBaseUrl={pmBaseUrl}
              ithaca={isIthaca(card.cwid)}
              hasNext={list.findIndex((s) => s.cwid === card.cwid) < list.length - 1}
              onDecide={(row, decision, opts) => decide(card, row, decision, opts)}
              onNext={moveNext}
            />
          )}
        </section>
        {showDrawer && typeof card === "object" ? (
          <IdentityDrawer card={card} onClose={() => setDrawer(false)} />
        ) : null}
      </div>

      {toast ? (
        <DecisionStatusBar
          text={toast}
          canUndo={(!!undo || !!onFileUndo) && canDecide}
          undoing={undoing}
          onUndo={() => (onFileUndo ? onFileUndo.run() : void runUndo())}
          onDismiss={() => {
            setToast(null);
            setUndo(null);
            setConfirmedUndo(null);
          }}
          testId="orcid-queue-status"
          className="fixed bottom-5 left-1/2 z-20 w-max max-w-[calc(100vw-32px)] -translate-x-1/2 shadow-[0_6px_20px_rgba(0,0,0,.18)]"
        />
      ) : null}
    </div>
    </FlagView.Provider>
    </CompareView.Provider>
  );
}

// Re-exported so every name this file exported before the split still resolves here.
export {
  EvidenceMeter,
  isTypingTarget,
  tierTone,
  type UndoItem,
} from "@/components/edit/orcid-queue/shared";
export { groupInstitutions } from "@/components/edit/orcid-queue/candidate-row";
