"use client";

/** The Matcha home page's saved searches, and the confirm shown before one is deleted. */
import { Fragment, useState } from "react";
import { Trash2 } from "lucide-react";

import { formatSubmittedDate } from "@/components/edit/matcha/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { requestExcerpt } from "@/lib/edit/matcha-excerpt";
import {
  DEFAULT_MATCHA_PURPOSE,
  MATCHA_PURPOSES,
  type MatchaPurpose,
  MATCHA_PURPOSE_ORDER,
} from "@/lib/edit/matcha-purposes";

/** A retained search, as `GET /api/edit/matcha` ships it (#6d). */
export type Submission = {
  id: string;
  description: string;
  title: string | null;
  engine: string;
  candidateCount: number;
  /** Who ran it. The route resolves `Scholar.preferredName` at READ TIME and falls back to the
   *  actor's cwid, so this is ALWAYS non-empty — never "" and never "Unknown". The raw cwid is
   *  deliberately not on the wire: not every submitter is an affiliated scholar, and the route
   *  has already made that decision correctly. */
  submittedByName: string;
  createdAt: string;
  /** Runs of this paste in the viewer's scope (the row is the newest). Absent on older payloads. */
  runCount?: number;
  /** The viewer ran this paste at least once — the drawer's Mine filter. */
  mine?: boolean;
  /** The purpose it was last viewed for. Absent on older payloads. */
  purpose?: MatchaPurpose;
  /** Briefs drafted for this request. Absent on older payloads. */
  briefCount?: number;
};

/**
 * The in-row confirm before a saved search is erased (never window.confirm): Cancel keeps the
 * row, Delete erases. The server erases EVERY run of the paste in the viewer's scope, so a
 * grouped row says so first.
 */
export function ConfirmDeleteSearch({
  title,
  runs,
  className = "",
  onCancel,
  onConfirm,
}: {
  title: string;
  runs: number;
  className?: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <div
      role="group"
      aria-label={`Confirm delete: ${title}`}
      className={`bg-apollo-red-tint border-apollo-border flex flex-col gap-2.5 rounded-lg border px-3.5 py-3 ${className}`}
    >
      <span className="text-[13.5px] leading-snug">
        {runs > 1
          ? `Delete all ${runs} runs of “${title}”, including the pasted text? This can't be undone.`
          : `Delete “${title}” and its pasted text? This can't be undone.`}
      </span>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="button" variant="destructive" size="sm" onClick={onConfirm}>
          {runs > 1 ? "Delete all" : "Delete"}
        </Button>
      </div>
    </div>
  );
}

/** How many saved searches the home page lists before "Show more". */
const HOME_ROWS = 6;
const HOME_COLUMNS = "minmax(0,1fr) 190px 90px 96px 28px";

/**
 * The home page's saved searches: one row per request, most recent first. Searches that found
 * no one are folded behind a count. Admins (the server's `scope: "all"`) get Mine or Everyone,
 * opening on Mine.
 */
export function RecentSearchesTable({
  history,
  scopeAll,
  onOpen,
  onDelete,
}: {
  history: readonly Submission[];
  scopeAll: boolean;
  onOpen: (h: Submission) => void;
  onDelete: (h: Submission) => void;
}) {
  const [whose, setWhose] = useState<"mine" | "everyone">("mine");
  const [query, setQuery] = useState("");
  const [purposeFilter, setPurposeFilter] = useState<MatchaPurpose | "all">("all");
  const [showEmpty, setShowEmpty] = useState(false);
  const [shown, setShown] = useState(HOME_ROWS);
  const [confirmFor, setConfirmFor] = useState<string | null>(null);
  if (history.length === 0) return null;
  const mineCount = history.filter((h) => h.mine === true).length;
  const q = query.trim().toLowerCase();
  const matching = history.filter(
    (h) =>
      (!scopeAll || whose === "everyone" || h.mine === true) &&
      (purposeFilter === "all" || (h.purpose ?? DEFAULT_MATCHA_PURPOSE) === purposeFilter) &&
      (q === "" || `${h.title ?? ""} ${h.description}`.toLowerCase().includes(q)),
  );
  const empty = matching.filter((h) => h.candidateCount === 0);
  const rows = showEmpty ? matching : matching.filter((h) => h.candidateCount > 0);
  const seg = (on: boolean) =>
    `px-3 py-1 text-[13px] ${on ? "bg-[var(--color-accent-slate)] font-medium text-white" : "bg-apollo-surface"}`;
  return (
    <section data-slot="matcha-home-recent" aria-label="Recent searches" className="mt-5">
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="text-[17px] font-semibold">Recent searches</h2>
          {scopeAll ? (
            <>
              <div
                role="group"
                aria-label="Whose searches"
                className="border-border flex overflow-hidden rounded-md border"
              >
                <button
                  type="button"
                  aria-pressed={whose === "mine"}
                  onClick={() => setWhose("mine")}
                  className={seg(whose === "mine")}
                >
                  Mine {mineCount}
                </button>
                <button
                  type="button"
                  aria-pressed={whose === "everyone"}
                  onClick={() => setWhose("everyone")}
                  className={seg(whose === "everyone")}
                >
                  Everyone {history.length}
                </button>
              </div>
              <span className="text-muted-foreground text-xs">
                As an admin you can see everyone&rsquo;s searches.
              </span>
            </>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            type="search"
            aria-label="Filter searches"
            placeholder="Filter by title or text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="bg-apollo-surface h-8 w-[230px] text-[13px]"
          />
          <select
            aria-label="Purpose"
            value={purposeFilter}
            onChange={(e) => setPurposeFilter(e.target.value as MatchaPurpose | "all")}
            className="border-border bg-apollo-surface h-8 rounded-md border px-2 text-[13px]"
          >
            <option value="all">All purposes</option>
            {MATCHA_PURPOSE_ORDER.map((p) => (
              <option key={p} value={p}>
                {MATCHA_PURPOSES[p].label}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="overflow-x-auto">
        <div className="border-apollo-border bg-apollo-surface min-w-[720px] overflow-hidden rounded-xl border">
          <div
            className="bg-apollo-surface-2 border-apollo-border text-muted-foreground grid items-center gap-3.5 border-b px-4 py-2 text-xs"
            style={{ gridTemplateColumns: HOME_COLUMNS }}
          >
            <span>Request</span>
            <span>Last viewed as</span>
            <span>Briefs</span>
            <span>Last run</span>
            <span aria-hidden />
          </div>
          {rows.length === 0 ? (
            <p className="text-muted-foreground px-4 py-4 text-[13px]">
              No searches match.{" "}
              <button
                type="button"
                onClick={() => {
                  setQuery("");
                  setPurposeFilter("all");
                }}
                className="text-[var(--color-accent-slate)] underline-offset-4 hover:underline"
              >
                Clear the filter.
              </button>
            </p>
          ) : null}
          {rows.slice(0, shown).map((h) => (
            <Fragment key={h.id}>
            <div
              data-slot="matcha-home-row"
              className={`border-apollo-border hover:bg-apollo-rail grid min-h-14 items-center gap-3.5 px-4 py-2 transition-colors ${
                confirmFor === h.id ? "" : "border-b"
              }`}
              style={{ gridTemplateColumns: HOME_COLUMNS }}
            >
              <span className="flex min-w-0 flex-col gap-0.5">
                <button
                  type="button"
                  onClick={() => onOpen(h)}
                  className="truncate text-left text-[13.5px] font-semibold underline-offset-4 hover:underline"
                >
                  {h.title ?? "Untitled search"}
                </button>
                <span className="text-muted-foreground truncate text-xs">
                  {scopeAll && whose === "everyone" ? `${h.submittedByName} · ` : ""}
                  {requestExcerpt(h.description)}
                </span>
              </span>
              <span>
                <span className="border-border bg-apollo-surface-2 rounded-full border px-2 py-0.5 text-xs">
                  {MATCHA_PURPOSES[h.purpose ?? DEFAULT_MATCHA_PURPOSE].label}
                </span>
              </span>
              <span className="text-[13px]">
                {(h.briefCount ?? 0) > 0 ? (
                  // Opening the search is where its briefs are.
                  <button
                    type="button"
                    onClick={() => onOpen(h)}
                    className="text-[var(--color-accent-slate)] underline-offset-4 hover:underline"
                  >
                    {h.briefCount} {h.briefCount === 1 ? "brief" : "briefs"}
                  </button>
                ) : (
                  <span className="text-muted-foreground">None</span>
                )}
              </span>
              <span className="text-muted-foreground text-[13px] tabular-nums">
                {formatSubmittedDate(h.createdAt)}
              </span>
              <button
                type="button"
                aria-label={`Delete search: ${h.title ?? h.description.slice(0, 60)}`}
                title="Delete: removes the saved text for good"
                aria-expanded={confirmFor === h.id}
                onClick={() => setConfirmFor(h.id)}
                className="text-muted-foreground hover:bg-apollo-red-tint hover:text-apollo-maroon rounded-md p-1.5 transition-colors"
              >
                <Trash2 className="size-3.5" aria-hidden />
              </button>
            </div>
            {/* Asked first, as the history drawer does: the delete is permanent, and for an
                admin it erases every officer's runs of the request. */}
            {confirmFor === h.id ? (
              <div className="border-apollo-border border-b px-4 pb-3">
                <ConfirmDeleteSearch
                  title={h.title ?? "Untitled search"}
                  runs={h.runCount ?? 1}
                  onCancel={() => setConfirmFor(null)}
                  onConfirm={() => {
                    setConfirmFor(null);
                    onDelete(h);
                  }}
                />
              </div>
            ) : null}
            </Fragment>
          ))}
          {/* All on the left: the page's floating Feedback button sits over the bottom-right. */}
          <div className="text-muted-foreground flex flex-wrap items-center gap-x-6 gap-y-1 px-4 py-3 text-[13px]">
            <span className="flex items-center gap-3">
              Showing {Math.min(shown, rows.length)} of {rows.length}
              {rows.length > shown ? (
                <button
                  type="button"
                  onClick={() => setShown((n) => n + 20)}
                  className="text-[var(--color-accent-slate)] underline-offset-4 hover:underline"
                >
                  Show more
                </button>
              ) : null}
            </span>
            {empty.length > 0 ? (
              <span>
                <button
                  type="button"
                  aria-expanded={showEmpty}
                  onClick={() => setShowEmpty((v) => !v)}
                  className="text-[var(--color-accent-slate)] underline-offset-4 hover:underline"
                >
                  {empty.length} {empty.length === 1 ? "search" : "searches"} that found no one
                </button>{" "}
                {showEmpty
                  ? empty.length === 1 ? "is shown." : "are shown."
                  : empty.length === 1 ? "is hidden." : "are hidden."}
              </span>
            ) : null}
          </div>
        </div>
      </div>
    </section>
  );
}
