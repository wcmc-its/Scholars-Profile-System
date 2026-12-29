/**
 * GET /api/edit/open-requests?cwid= — the scholar's "Request a change" tickets that
 * are still open in ServiceNow (#520), for the Home panel. The tickets come from
 * the audit log; only their state is read live. Same gate as filing one.
 *
 * Empty when ticketing is off, there is no session, the caller may not edit this
 * scholar, or either read fails (logged): Home just shows no list.
 */
import { NextResponse, type NextRequest } from "next/server";

import { loadScholarTickets } from "@/lib/api/scholar-audit";
import { getEffectiveEditSession } from "@/lib/auth/effective-identity";
import { db } from "@/lib/db";
import { canAccessScholarEditPage } from "@/lib/edit/authz";
import { REQUEST_A_CHANGE } from "@/lib/edit/request-a-change";
import { ATTRIBUTE_LABEL, isRequestAttribute } from "@/lib/edit/request-change";
import { fetchTicketStates, serviceNowConfig } from "@/lib/edit/servicenow";

export const dynamic = "force-dynamic";

export type OpenRequest = {
  ritm: string;
  /** The ticket in myHelpdesk; null for tickets filed before the link was kept. */
  url: string | null;
  /** What it is about, e.g. "Name & title". */
  about: string;
  /** The option picked in the dialog; null when that option no longer exists. */
  issue: string | null;
  /** ServiceNow's own wording, e.g. "Work in Progress". */
  state: string;
  sentAt: string;
};

const respond = (requests: OpenRequest[]) =>
  NextResponse.json({ requests }, { headers: { "cache-control": "no-store" } });

export async function GET(request: NextRequest): Promise<NextResponse> {
  const cfg = serviceNowConfig();
  if (!cfg) return respond([]);
  const session = await getEffectiveEditSession();
  if (!session) return respond([]);
  const cwid = new URL(request.url).searchParams.get("cwid")?.trim() || session.cwid;
  if (!canAccessScholarEditPage(session, cwid)) return respond([]);

  try {
    const tickets = await loadScholarTickets(cwid, db.read);
    const states = await fetchTicketStates(
      cfg,
      tickets.map((t) => t.externalId),
    );
    return respond(
      tickets.flatMap((t) => {
        const state = states.get(t.ritm);
        if (!state || /^closed/i.test(state)) return [];
        const attribute = isRequestAttribute(t.attribute) ? t.attribute : null;
        return [
          {
            ritm: t.ritm,
            // Only ever link to the instance we call.
            url: t.ritmUrl?.startsWith(`${cfg.base}/`) ? t.ritmUrl : null,
            about: attribute ? ATTRIBUTE_LABEL[attribute] : "Profile change",
            issue:
              (attribute &&
                REQUEST_A_CHANGE[attribute].issues.find((i) => i.id === t.issueId)?.label) ||
              null,
            state,
            sentAt: t.ts,
          },
        ];
      }),
    );
  } catch (err) {
    console.warn(
      JSON.stringify({
        event: "open_requests_failed",
        error: err instanceof Error ? err.message : String(err),
      }),
    );
    return respond([]);
  }
}
