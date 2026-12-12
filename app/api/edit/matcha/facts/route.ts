/**
 * POST /api/edit/matcha/facts `{ cwids[], purpose?, onTopic?, papers? }`
 *   → `{ facts: { [cwid]: MatchaPersonFacts } }`: the per-person facts a purpose shows beside the
 * ranked people (`lib/api/matcha-person-facts.ts`), read live for the people on screen. The
 * purpose decides the parts read (`factPartsFor`; absent or unknown reads as Industry, like
 * everywhere else).
 * Read-only: no audit row.
 *
 * 404 unless `MATCHA` and `MATCHA_PURPOSES` are on (only a purpose asks for facts). Gate = the
 * Matcha gate (`canUseMatchaForWrite`, which asks the directory for the observer the write
 * preamble strips). A POST because the people shown can run to hundreds of cwids, too long for a
 * query string. Every fact is one the public profile shows, except Press comment's possible
 * conflicts inferred from papers, which the loader adds only while `COI_OFFICE_ITEM_LEVEL` is on.
 *
 * `onTopic` (optional), `{ sets: string[][], byCwid: { [cwid]: number[] } }`: the MeSH
 * descriptor UIs the Industry set's translational record counts each person's on-topic papers
 * under. `sets` holds each concept's UIs once; `byCwid` names, by index, the sets of the
 * concepts THAT person matched on (one shared set would let a broad concept, such as MeSH
 * Biomarkers with every CD antigen under it, call anyone's unrelated papers "on topic"). A
 * person with no sets: on topic is unknown.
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
  factPartsFor,
  isMatchaPurposesEnabled,
  rowFactPartsFor,
  toMatchaPurpose,
} from "@/lib/edit/matcha-purposes";
import { editError, editOk, logEditFailure, readEditRequest } from "@/lib/edit/request";

export const dynamic = "force-dynamic";

const PATH = "/api/edit/matcha/facts";

/** Above any run's candidate pool (15 terms × 100 deep), far below abuse. */
const MAX_FACT_CWIDS = 2000;
/** Above any run's on-topic sets (15 concepts, each capped at 200 descendants). */
const MAX_FACT_DESCRIPTOR_UIS = 5000;
const MAX_FACT_TOPIC_SETS = 50;

/** Technical: the search's method terms (a run's concepts and their merged members). */
const MAX_FACT_METHOD_TERMS = 60;
const isTerm = (t: unknown) => typeof t === "string" && t.trim().length > 0 && t.length <= 200;

const isUi = (u: unknown) => typeof u === "string" && u.length > 0 && u.length <= 16;

/** Each person's on-topic UIs from the `onTopic` body field; null when it is malformed. */
function onTopicByCwid(raw: unknown): Map<string, string[]> | null {
  const out = new Map<string, string[]>();
  if (raw === undefined) return out;
  if (typeof raw !== "object" || raw === null) return null;
  const { sets, byCwid } = raw as { sets?: unknown; byCwid?: unknown };
  if (
    !Array.isArray(sets) ||
    sets.length > MAX_FACT_TOPIC_SETS ||
    !sets.every((s) => Array.isArray(s) && s.every(isUi)) ||
    sets.flat().length > MAX_FACT_DESCRIPTOR_UIS ||
    typeof byCwid !== "object" ||
    byCwid === null ||
    Array.isArray(byCwid)
  ) {
    return null;
  }
  for (const [cwid, idx] of Object.entries(byCwid)) {
    if (
      !Array.isArray(idx) ||
      !idx.every((i) => Number.isInteger(i) && i >= 0 && i < sets.length)
    ) {
      return null;
    }
    out.set(cwid, [...new Set(idx.flatMap((i: number) => sets[i] as string[]))]);
  }
  return out;
}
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

  const { cwids, purpose, onTopic, papers = false, methods = [] } = body;
  if (
    !Array.isArray(cwids) ||
    cwids.length > MAX_FACT_CWIDS ||
    !cwids.every((c) => typeof c === "string" && c.length > 0 && c.length <= 32)
  ) {
    return editError(400, "invalid_cwids", "cwids");
  }
  const descriptorUisByCwid = onTopicByCwid(onTopic);
  if (!descriptorUisByCwid) return editError(400, "invalid_on_topic", "onTopic");

  if (typeof papers !== "boolean" || (papers && cwids.length !== 1)) {
    return editError(400, "invalid_papers", "papers");
  }
  if (!Array.isArray(methods) || methods.length > MAX_FACT_METHOD_TERMS || !methods.every(isTerm)) {
    return editError(400, "invalid_methods", "methods");
  }

  try {
    const facts = await loadMatchaPersonFacts(cwids as string[], {
      // The whole list reads what its rows show; the open person (`papers`) every section's.
      parts: (papers ? factPartsFor : rowFactPartsFor)(MATCHA_PURPOSES[toMatchaPurpose(purpose)]),
      descriptorUisByCwid,
      methodTerms: methods as string[],
      listPapers: papers,
    });
    return editOk({ facts: Object.fromEntries(facts) });
  } catch (err) {
    logEditFailure(PATH, err);
    return editError(500, "facts_unavailable");
  }
}
