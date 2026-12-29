/**
 * What people do on the funding list (`/edit/funding`), one `funding_list_event` row each.
 * Client-safe: the list and the route share it.
 */
export const FUNDING_EVENT_KINDS = ["view", "open", "funder"] as const;
/** Page opened, grant expanded, funder's page followed. */
export type FundingEventKind = (typeof FUNDING_EVENT_KINDS)[number];

export function isFundingEventKind(v: unknown): v is FundingEventKind {
  return typeof v === "string" && (FUNDING_EVENT_KINDS as readonly string[]).includes(v);
}

/**
 * `FUNDING_EVENT_EXCLUDED_CWIDS`: people whose use is never saved, comma-separated.
 * Null when it names nobody. The caller must then save nothing, because it can't tell whom to
 * leave out.
 */
export function excludedCwids(raw: string | undefined): ReadonlySet<string> | null {
  const cwids = (raw ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return cwids.length > 0 ? new Set(cwids) : null;
}

/** Fire and forget: never throws, never blocks the page or a link. */
export function sendFundingEvent(kind: FundingEventKind, opportunityId?: string): void {
  try {
    navigator.sendBeacon?.(
      "/api/edit/funding/event",
      new Blob([JSON.stringify({ kind, opportunityId })], { type: "application/json" }),
    );
  } catch {
    // Counting never gets in the way of the list.
  }
}
