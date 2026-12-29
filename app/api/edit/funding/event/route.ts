/**
 * POST /api/edit/funding/event  { kind: "view" | "open" | "funder", opportunityId? }
 *
 * Records use of the funding list, for any signed-in person. Saves the REAL signed-in person,
 * never the "View as" one, and drops anyone in `FUNDING_EVENT_EXCLUDED_CWIDS` before the write.
 * With that setting missing nothing is saved. No audit row: this is use, not an edit.
 */
import { type NextRequest, type NextResponse } from "next/server";

import { db } from "@/lib/db";
import { editError, editOk, logEditFailure, readEditRequest } from "@/lib/edit/request";
import { excludedCwids, isFundingEventKind } from "@/lib/funding/events";

export const dynamic = "force-dynamic";

const PATH = "/api/edit/funding/event";
const MAX_OPPORTUNITY_ID = 128; // `opportunity.opportunity_id` VARCHAR(128)

export async function POST(request: NextRequest): Promise<NextResponse> {
  const req = await readEditRequest(request);
  if (!req.ok) return req.response;
  const { realCwid, body } = req.ctx;

  const { kind, opportunityId } = body;
  if (!isFundingEventKind(kind)) return editError(400, "invalid_kind", "kind");
  const idOk =
    kind === "view"
      ? opportunityId === undefined
      : typeof opportunityId === "string" &&
        opportunityId.trim() !== "" &&
        opportunityId.length <= MAX_OPPORTUNITY_ID;
  if (!idOk) return editError(400, "invalid_opportunity_id", "opportunityId");

  const excluded = excludedCwids(process.env.FUNDING_EVENT_EXCLUDED_CWIDS);
  if (!excluded) {
    // Its own event name: `edit_write_failed` means a person's edit was lost.
    console.error(
      JSON.stringify({
        event: "funding_event_not_saved",
        reason: "FUNDING_EVENT_EXCLUDED_CWIDS is not set",
      }),
    );
    return editOk({ recorded: false });
  }
  if (excluded.has(realCwid.toLowerCase())) return editOk({ recorded: false });

  try {
    await db.write.fundingListEvent.create({
      data: { actorCwid: realCwid, kind, opportunityId: (opportunityId as string) ?? null },
    });
    return editOk({ recorded: true });
  } catch (err) {
    logEditFailure(PATH, err);
    return editError(500, "write_failed");
  }
}
