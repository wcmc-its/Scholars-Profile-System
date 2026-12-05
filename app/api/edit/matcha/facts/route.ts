/**
 * POST /api/edit/matcha/facts `{ cwids[], purpose?, descriptorUis?, papers? }`
 *   → `{ facts: { [cwid]: MatchaPersonFacts } }`: the per-person facts a purpose shows beside the
 * ranked people (`lib/api/matcha-person-facts.ts`), read live for the people on screen. The
 * purpose names the fact set (absent or unknown reads as Industry, like everywhere else; every
 * set includes the Donor facts).
 * Read-only: no audit row.
 *
 * 404 unless `MATCHA` and `MATCHA_PURPOSES` are on (only a purpose asks for facts). Gate = the
 * Matcha gate (`canUseMatchaForWrite`, which asks the directory for the observer the write
 * preamble strips). A POST because the people shown can run to hundreds of cwids, too long for a
 * query string. Every fact is one the public profile shows, except Press comment's possible
 * conflicts inferred from papers, which the loader adds only while `COI_OFFICE_ITEM_LEVEL` is on.
 *
 * `descriptorUis` (optional): the MeSH descriptor UIs of the search on screen, which the
 * Industry set's translational record counts on-topic papers under. Absent or empty: on topic
 * is unknown.
 *
 * `papers` (optional, true): also list the papers each cited-papers count counts. One person
 * only (the one whose details are open): the lists are far too large for a whole run.
 */
import { NextResponse, type NextRequest } from "next/server";

import { isMatchaEnabled } from "@/lib/api/matcha";
import { loadMatchaPersonFacts } from "@/lib/api/matcha-person-facts";
import { logEditDenial } from "@/lib/edit/authz";
import { canUseMatchaForWrite } from "@/lib/edit/matcha-access";
import {
  MATCHA_PURPOSES,
  isMatchaPurposesEnabled,
  toMatchaPurpose,
} from "@/lib/edit/matcha-purposes";
import { editError, editOk, logEditFailure, readEditRequest } from "@/lib/edit/request";

export const dynamic = "force-dynamic";

const PATH = "/api/edit/matcha/facts";

/** Above any run's candidate pool (15 terms × 100 deep), far below abuse. */
const MAX_FACT_CWIDS = 2000;
/** Above any run's on-topic set (15 concepts, each capped at 200 descendants). */
const MAX_FACT_DESCRIPTOR_UIS = 5000;
/** Room for both lists at their caps. */
const MAX_BODY_BYTES = 128 * 1024;

export async function POST(request: NextRequest): Promise<NextResponse> {
  if (!(isMatchaEnabled() && isMatchaPurposesEnabled())) {
    return new NextResponse(null, { status: 404 });
  }
  const req = await readEditRequest(request, { maxBytes: MAX_BODY_BYTES });
  if (!req.ok) return req.response;
  const { session, realCwid, body } = req.ctx;

  if (!(await canUseMatchaForWrite(session))) {
    logEditDenial({
      actorCwid: realCwid,
      targetCwid: "sponsor-match",
      path: PATH,
      reason: "not_developer_post",
    });
    return editError(403, "not_developer_post");
  }

  const { cwids, purpose, descriptorUis = [], papers = false } = body;
  if (
    !Array.isArray(cwids) ||
    cwids.length > MAX_FACT_CWIDS ||
    !cwids.every((c) => typeof c === "string" && c.length > 0 && c.length <= 32)
  ) {
    return editError(400, "invalid_cwids", "cwids");
  }
  if (
    !Array.isArray(descriptorUis) ||
    descriptorUis.length > MAX_FACT_DESCRIPTOR_UIS ||
    !descriptorUis.every((u) => typeof u === "string" && u.length > 0 && u.length <= 16)
  ) {
    return editError(400, "invalid_descriptor_uis", "descriptorUis");
  }

  if (typeof papers !== "boolean" || (papers && cwids.length !== 1)) {
    return editError(400, "invalid_papers", "papers");
  }

  try {
    const facts = await loadMatchaPersonFacts(cwids as string[], {
      set: MATCHA_PURPOSES[toMatchaPurpose(purpose)].personFacts,
      descriptorUis: descriptorUis as string[],
      listPapers: papers,
    });
    return editOk({ facts: Object.fromEntries(facts) });
  } catch (err) {
    logEditFailure(PATH, err);
    return editError(500, "facts_unavailable");
  }
}
