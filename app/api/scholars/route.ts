import { NextResponse, type NextRequest } from "next/server";
import { apiError } from "@/lib/api/error-response";
import { listPublicProfiles } from "@/lib/api/scholars";
import { isAuthorizedBearer } from "@/lib/revalidate-auth";

/**
 * GET /api/scholars — every CWID with a public profile and its URL, for the
 * Enterprise Directory's Web Directory feed. Bearer-gated (`ED_PROFILES_TOKEN`,
 * rotate via `ED_PROFILES_TOKEN_PREVIOUS`): a full CWID list is a bulk dump, so
 * it is not public even though each row is (see `/api/scholars/:cwid`).
 */
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const tokens = [process.env.ED_PROFILES_TOKEN, process.env.ED_PROFILES_TOKEN_PREVIOUS]
    .map((t) => t?.trim() ?? "")
    .filter((t) => t.length > 0);
  if (!isAuthorizedBearer(request.headers.get("authorization"), tokens)) {
    return apiError("unauthorized", 401);
  }
  const profiles = await listPublicProfiles();
  return NextResponse.json(profiles, { headers: { "Cache-Control": "private, no-store" } });
}
