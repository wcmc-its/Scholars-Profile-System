/**
 * GET /api/directory/people — SSO-gated WCM directory lookup backing the
 * unit-curation typeaheads (#540 Phase 7, `unit-curation-edit-ui-spec.md` § 13).
 *
 * Two modes (exactly one per request):
 *   - `?q=<fragment>`   name-fragment search (min 2 chars), capped at 20 rows.
 *   - `?cwids=a,b,c`    batch hydration of up to 50 CWIDs to name/title/dept.
 *
 * Reads the enterprise directory (ED/LDAP) — NOT the Scholars corpus — because
 * grantees and leaders are often administrative staff with no Scholar profile.
 * Minimal attribute list (name + title + dept); never PII. This is a read
 * endpoint, so no audit row. Any authenticated `/edit/*` user may call it;
 * the directory is already an internal resource and carries no editable state.
 *
 * `?source=wcm|cornell` (default `wcm`) — #2519 PR 1
 * (`docs/2026-08-26-cornell-ithaca-membership-SPEC.md` §5). `source=wcm` is
 * this same path, byte-identical. `source=cornell` is a completely separate
 * branch behind the `CORNELL_DIRECTORY_MEMBERS` flag (dark-shipped, 404 when
 * off — the `MATCHA`-route pattern): name search only (`?q=`, no `?cwids=`
 * mode) against the Cornell (Ithaca) directory, with each result annotated
 * server-side with `wcmMatch: <cwid> | null` — the entry's `cornellEduCWID`
 * resolved against an ACTIVE Scholar, so the UI (PR 2) can steer a bridged
 * person to the normal WCM add instead of an external one.
 *
 * `?scholarsOnly=1` (WCM `?q=` mode) — drop directory people with no Scholar
 * row, for pickers that can only credit a scholar (media highlights Reassign /
 * Add person). A bare ED stub otherwise sorts above the real person.
 */
import { NextResponse, type NextRequest } from "next/server";

import { getEffectiveEditSession } from "@/lib/auth/effective-identity";
import { getPartnerEditSession, hasPartnerCenterGrant } from "@/lib/auth/partner-login";
import { db } from "@/lib/db";
import { isCornellDirectoryMembersEnabled } from "@/lib/edit/cornell-directory-flag";
import {
  fetchDirectoryPeopleByCwid,
  searchDirectoryPeopleByName,
  type DirectoryPerson,
} from "@/lib/sources/ldap";
import { searchCornellPeopleByName } from "@/lib/sources/cornell-ldap";

export const dynamic = "force-dynamic";

const CWID_PATTERN = /^[A-Za-z0-9]{3,16}$/;
const MAX_CWIDS = 50;
const MIN_QUERY_LENGTH = 2;
const NO_STORE = { "Cache-Control": "no-store" } as const;

function jsonError(status: number, error: string): NextResponse {
  return NextResponse.json({ ok: false, error }, { status, headers: NO_STORE });
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  // A Cornell Ithaca center curator (login step 4) looks people up to add them
  // to the roster; any other partner session stays out.
  let session = await getEffectiveEditSession();
  if (!session) {
    const partner = await getPartnerEditSession();
    if (partner && (await hasPartnerCenterGrant(partner.cwid))) session = partner;
  }
  if (!session) return jsonError(401, "unauthenticated");

  const { searchParams } = new URL(request.url);
  const q = searchParams.get("q");
  const cwidsParam = searchParams.get("cwids");

  const rawSource = searchParams.get("source");
  if (rawSource !== null && rawSource !== "wcm" && rawSource !== "cornell") {
    return jsonError(400, "invalid_source");
  }

  if (rawSource === "cornell") {
    // Dark until the flag flips (§6) — same 404-when-off posture as the
    // MATCHA route (lib/api/matcha.ts `isMatchaEnabled()`).
    if (!isCornellDirectoryMembersEnabled()) return new NextResponse(null, { status: 404 });
    if (q === null || cwidsParam !== null) {
      return jsonError(400, "cornell_source_requires_q");
    }
    const trimmed = q.trim();
    if (trimmed.length < MIN_QUERY_LENGTH) return jsonError(400, "query_too_short");
    try {
      const people = await searchCornellPeopleByName(trimmed);
      const bridgeCwids = [
        ...new Set(
          people
            .map((p) => p.cornellEduCWID)
            .filter((c): c is string => c !== null),
        ),
      ];
      const activeScholars = bridgeCwids.length
        ? await db.read.scholar.findMany({
            where: { cwid: { in: bridgeCwids }, deletedAt: null, status: "active" },
            select: { cwid: true },
          })
        : [];
      const activeSet = new Set(activeScholars.map((s) => s.cwid));
      const annotated = people.map((p) => ({
        ...p,
        // Resolved server-side (§5) — never trust a client-supplied classification.
        wcmMatch: p.cornellEduCWID !== null && activeSet.has(p.cornellEduCWID) ? p.cornellEduCWID : null,
      }));
      return NextResponse.json({ ok: true, people: annotated }, { headers: NO_STORE });
    } catch {
      return jsonError(500, "directory_unavailable");
    }
  }

  // Exactly one mode.
  if ((q === null) === (cwidsParam === null)) {
    return jsonError(400, "exactly_one_of_q_or_cwids");
  }

  let people: DirectoryPerson[];
  try {
    if (q !== null) {
      const trimmed = q.trim();
      if (trimmed.length < MIN_QUERY_LENGTH) return jsonError(400, "query_too_short");
      people = await searchDirectoryPeopleByName(trimmed);
      if (searchParams.get("scholarsOnly") === "1" && people.length > 0) {
        // ponytail: filters the 20-row LDAP page, so a scholar past row 20 is lost; type more of the name.
        const scholars = await db.read.scholar.findMany({
          where: { cwid: { in: people.map((p) => p.cwid) }, deletedAt: null },
          select: { cwid: true },
        });
        const has = new Set(scholars.map((s) => s.cwid));
        people = people.filter((p) => has.has(p.cwid));
      }
      // Active people first, so a departed namesake is never the top pick.
      people.sort((a, b) => Number(b.active !== false) - Number(a.active !== false));
    } else {
      const cwids = (cwidsParam ?? "")
        .split(",")
        .map((c) => c.trim())
        .filter((c) => c.length > 0);
      if (cwids.length === 0) return jsonError(400, "no_cwids");
      if (cwids.length > MAX_CWIDS) return jsonError(400, "too_many_cwids");
      if (!cwids.every((c) => CWID_PATTERN.test(c))) return jsonError(400, "invalid_cwid");
      people = await fetchDirectoryPeopleByCwid(cwids);
    }
  } catch {
    // The LDAP module throws on unset config or an unreachable directory. A 500
    // lets the typeahead show a "Search failed" state without leaking detail.
    return jsonError(500, "directory_unavailable");
  }

  return NextResponse.json({ ok: true, people }, { headers: NO_STORE });
}
