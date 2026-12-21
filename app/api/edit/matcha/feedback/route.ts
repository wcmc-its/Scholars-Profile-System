/**
 * `/api/edit/matcha/feedback` — a user's own answers about one Matcha search: per person
 * ("Would you contact this person for this request?") and per search ("Did this search find the
 * people you needed?"). Used only in aggregate; feedback never changes the ranking.
 *
 * GET `?submissionId=&purpose=` (or `?hash=&purpose=`) → `FeedbackGetResponse`: whether feedback
 *   is offered to the caller, whether they are a study participant, and their own marks and
 *   search answers for that paste and purpose. With no search named, only the first three. The
 *   only read path: there is no read of anyone else's answers, here or anywhere.
 * PUT `{ submissionId, purpose, weights, top10Shown, cwid, verdict, fitPosition, tierShown,
 *   reason?, familiarity?, note? }` → one mark, created or changed.
 * PUT `{ submissionId, purpose, weights, top10Shown, verdict?, realRequest?, missing?,
 *   comment? }` (no `cwid`) → the search-level answers. A field left out is left as it was.
 * DELETE `{ submissionId, purpose, cwid }` → clears one mark.
 *
 * Gate: the Matcha gate (`MATCHA`, `canOpenMatcha` / `canUseMatchaForWrite`), then
 * `MATCHA_FEEDBACK`: `off` answers 404; `participants` offers feedback only to an enrolled,
 * not-withdrawn participant (a write by anyone else is 403); `on` offers it to everyone.
 *
 * PRIVACY. Every row is read and written under the REAL signed-in cwid and nothing in the
 * request can name another marker. While a View-as overlay is live nothing is read and every
 * write is refused: the session's effective cwid is the person being viewed, and an answer must
 * never be recorded under, or shown from, someone else's name.
 *
 * The client names a run (`submissionId`); the paste hash is taken from that row, which must be
 * the caller's own and not deleted. `submissionId`, `top10Shown` and `weights` are stored on the
 * search row once, at the first mark or search-level answer, and never overwritten. No audit rows.
 */
import { NextResponse, type NextRequest } from "next/server";

import { isMatchaEnabled } from "@/lib/api/matcha";
import { isMatchaFeedbackParticipant } from "@/lib/api/matcha-feedback";
import { db } from "@/lib/db";
import type { Prisma } from "@/lib/generated/prisma/client";
import { logEditDenial } from "@/lib/edit/authz";
import { canUseMatchaForWrite, withMatchaVerdicts } from "@/lib/edit/matcha-access";
import {
  FEEDBACK_COMMENT_MAX,
  FEEDBACK_FAMILIARITY,
  FEEDBACK_MARK_VERDICTS,
  FEEDBACK_MISSING_MAX,
  FEEDBACK_NOTE_MAX,
  FEEDBACK_REASONS,
  FEEDBACK_SEARCH_VERDICTS,
  FEEDBACK_TIERS_SHOWN,
  matchaFeedbackAvailable,
  matchaFeedbackMode,
  type FeedbackMarkWire,
  type FeedbackSearchWire,
} from "@/lib/edit/matcha-feedback";
import {
  canOpenMatcha,
  DEFAULT_MATCHA_PURPOSE,
  isMatchaPurpose,
  isMatchaPurposesEnabled,
  matchaPurposesFor,
  type MatchaPurpose,
} from "@/lib/edit/matcha-purposes";
import {
  editError,
  editOk,
  logEditFailure,
  readEditRequest,
  resolveEditIdentity,
} from "@/lib/edit/request";

const PATH = "/api/edit/matcha/feedback";

export const dynamic = "force-dynamic";

/** The stored slider values, serialized: generous for one value per concept. */
const WEIGHTS_MAX_CHARS = 8000;
const FIT_POSITION_MAX = 10_000;

/** The unique key was taken between this request's read and its insert: another first save for
 *  the same search (or person) landed in between. */
const isUniqueClash = (err: unknown) => (err as { code?: string } | null)?.code === "P2002";

/** Runs a find-then-create transaction, once more if a concurrent first save took the unique
 *  key: the second pass finds the row the other save created. */
async function writeWithRetry<T>(run: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  try {
    return await db.write.$transaction(run);
  } catch (err) {
    if (!isUniqueClash(err)) throw err;
    return db.write.$transaction(run);
  }
}

const isCwid = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 32;
const isId = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 64;
const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T =>
  typeof v === "string" && (list as readonly string[]).includes(v);

/** Absent → the default purpose (a search stored before purposes reads as it); null on a value
 *  that is not a purpose. Feedback rows never store a NULL purpose. */
function readPurpose(v: unknown): MatchaPurpose | null {
  if (v === undefined || v === null) return DEFAULT_MATCHA_PURPOSE;
  return isMatchaPurpose(v) ? v : null;
}

/** Optional free text: `undefined` = not sent (leave as is), `null` = clear, `false` = invalid. */
function readText(body: Record<string, unknown>, key: string, max: number) {
  if (!(key in body)) return undefined;
  const v = body[key];
  if (v === null) return null;
  if (typeof v !== "string" || v.trim().length > max) return false as const;
  return v.trim() || null;
}

/** Optional pick from a list: `undefined` = not sent, `null` = clear, `false` = invalid. */
function readPick<T extends string>(body: Record<string, unknown>, key: string, list: readonly T[]) {
  if (!(key in body)) return undefined;
  const v = body[key];
  if (v === null) return null;
  return oneOf(list, v) ? v : (false as const);
}

const MARK_SELECT = {
  cwid: true,
  verdict: true,
  reason: true,
  familiarity: true,
  note: true,
  submissionId: true,
  fitPosition: true,
  tierShown: true,
  updatedAt: true,
} as const;

const SEARCH_SELECT = {
  verdict: true,
  verdictAt: true,
  realRequest: true,
  missing: true,
  comment: true,
  submissionId: true,
  top10Shown: true,
} as const;

type MarkRow = Omit<FeedbackMarkWire, "updatedAt" | "verdict" | "reason" | "familiarity"> & {
  verdict: string;
  reason: string | null;
  familiarity: string | null;
  updatedAt: Date;
};
type SearchRow = {
  verdict: string | null;
  verdictAt: Date | null;
  realRequest: boolean | null;
  missing: unknown;
  comment: string | null;
  submissionId: string;
  top10Shown: unknown;
};

// Named fields, not a spread: the marker and the paste hash never go on the wire.
function markWire(row: MarkRow): FeedbackMarkWire {
  return {
    cwid: row.cwid,
    verdict: row.verdict as FeedbackMarkWire["verdict"],
    reason: row.reason as FeedbackMarkWire["reason"],
    familiarity: row.familiarity as FeedbackMarkWire["familiarity"],
    note: row.note,
    submissionId: row.submissionId,
    fitPosition: row.fitPosition,
    tierShown: row.tierShown,
    updatedAt: row.updatedAt.toISOString(),
  };
}

function searchWire(row: SearchRow): FeedbackSearchWire {
  return {
    verdict: row.verdict as FeedbackSearchWire["verdict"],
    verdictAt: row.verdictAt?.toISOString() ?? null,
    realRequest: row.realRequest,
    missing: row.missing as string[],
    comment: row.comment,
    submissionId: row.submissionId,
    top10Shown: row.top10Shown as string[],
  };
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  const mode = matchaFeedbackMode();
  if (!isMatchaEnabled() || mode === "off") return new NextResponse(null, { status: 404 });
  const id = await resolveEditIdentity();
  if (!id || !canOpenMatcha(await withMatchaVerdicts(id.session))) {
    return new NextResponse(null, { status: 403 });
  }
  // Under View as, the signed-in person's own state: never the viewed person's enrollment or
  // answers.
  const me = id.realCwid;
  const viewAs = id.impersonatedCwid !== null;

  try {
    const participant = await isMatchaFeedbackParticipant(me);
    const available = matchaFeedbackAvailable(mode, participant);
    const base = { available, participant, viewAs, marks: [], search: null };

    const params = request.nextUrl.searchParams;
    const submissionId = params.get("submissionId");
    const hash = params.get("hash");
    if (!available || viewAs || (submissionId === null && hash === null)) return editOk(base);

    if (submissionId !== null ? !isId(submissionId) : !isId(hash)) {
      return editError(400, "invalid_search", submissionId !== null ? "submissionId" : "hash");
    }
    const purpose = readPurpose(params.get("purpose") ?? undefined);
    if (!purpose) return editError(400, "invalid_purpose", "purpose");

    // The named search must be one of the caller's own that is not deleted. On the writer: this
    // is asked just after the POST that wrote the run, and after the PUT that wrote a mark.
    const sub = await db.write.sponsorMatchSubmission.findFirst({
      where: {
        ...(submissionId !== null ? { id: submissionId } : { descriptionHash: hash! }),
        submittedBy: me,
        deletedAt: null,
      },
      select: { descriptionHash: true },
    });
    if (!sub) return editError(404, "not_found");

    const key = { descriptionHash: sub.descriptionHash, purpose, markedBy: me };
    const [marks, search] = await Promise.all([
      db.write.matchaFeedbackMark.findMany({ where: key, select: MARK_SELECT }),
      db.write.matchaFeedbackSearch.findUnique({
        where: { descriptionHash_purpose_markedBy: key },
        select: SEARCH_SELECT,
      }),
    ]);
    return editOk({
      ...base,
      marks: marks.map(markWire),
      search: search ? searchWire(search) : null,
    });
  } catch (err) {
    logEditFailure(`${PATH}#read`, err);
    return editError(500, "feedback_unavailable");
  }
}

/**
 * The shared front of PUT and DELETE: flag, Matcha write gate, View-as refusal, participant
 * gate, then the named run resolved to the caller's own paste. Returns the key every row of
 * this request is written under, or a ready response.
 */
async function readFeedbackWrite(request: NextRequest): Promise<
  | { ok: false; response: NextResponse }
  | {
      ok: true;
      body: Record<string, unknown>;
      submissionId: string;
      key: { descriptionHash: string; purpose: MatchaPurpose; markedBy: string };
    }
> {
  const fail = (response: NextResponse) => ({ ok: false as const, response });
  const mode = matchaFeedbackMode();
  if (!isMatchaEnabled() || mode === "off") return fail(new NextResponse(null, { status: 404 }));
  const req = await readEditRequest(request);
  if (!req.ok) return fail(req.response);
  const { session, realCwid, impersonatedCwid, body } = req.ctx;

  if (!(await canUseMatchaForWrite(session))) {
    logEditDenial({
      actorCwid: realCwid,
      targetCwid: "sponsor-match",
      path: PATH,
      reason: "not_developer_feedback",
    });
    return fail(editError(403, "not_developer_feedback"));
  }
  // An answer given while viewing as someone would be theirs on paper. Never recorded.
  if (impersonatedCwid !== null) return fail(editError(403, "feedback_view_as"));

  const { submissionId } = body;
  if (!isId(submissionId)) return fail(editError(400, "invalid_submission_id", "submissionId"));
  const purpose = readPurpose(body.purpose);
  // One the session may not use is refused, as the search itself refuses it.
  const access = matchaPurposesFor(await withMatchaVerdicts(session), isMatchaPurposesEnabled());
  if (!purpose || !access.available.includes(purpose)) {
    return fail(editError(400, "invalid_purpose", "purpose"));
  }

  try {
    if (mode === "participants" && !(await isMatchaFeedbackParticipant(realCwid))) {
      return fail(editError(403, "feedback_unavailable"));
    }
    // The caller's OWN run, not deleted; the paste hash comes from the row, never the request.
    // On the writer: the run was written moments ago.
    const sub = await db.write.sponsorMatchSubmission.findUnique({
      where: { id: submissionId, submittedBy: realCwid, deletedAt: null },
      select: { descriptionHash: true },
    });
    if (!sub) return fail(editError(404, "not_found"));
    return {
      ok: true,
      body,
      submissionId,
      key: { descriptionHash: sub.descriptionHash, purpose, markedBy: realCwid },
    };
  } catch (err) {
    logEditFailure(`${PATH}#resolve`, err);
    return fail(editError(500, "feedback_unavailable"));
  }
}

export async function PUT(request: NextRequest): Promise<NextResponse> {
  const w = await readFeedbackWrite(request);
  if (!w.ok) return w.response;
  const { body, submissionId, key } = w;

  // What the run showed, sent with every write; stored on the search row only when it is created.
  const { weights, top10Shown } = body;
  if (
    typeof weights !== "object" ||
    weights === null ||
    Array.isArray(weights) ||
    JSON.stringify(weights).length > WEIGHTS_MAX_CHARS
  ) {
    return editError(400, "invalid_weights", "weights");
  }
  if (
    !Array.isArray(top10Shown) ||
    top10Shown.length > 10 ||
    !top10Shown.every(isCwid) ||
    new Set(top10Shown).size !== top10Shown.length
  ) {
    return editError(400, "invalid_top10_shown", "top10Shown");
  }
  const snapshot = {
    submissionId,
    weights: JSON.parse(JSON.stringify(weights)),
    top10Shown: top10Shown as string[],
  };
  const searchWhere = { descriptionHash_purpose_markedBy: key };

  if ("cwid" in body) {
    const { cwid, verdict, fitPosition, tierShown } = body;
    if (!isCwid(cwid)) return editError(400, "invalid_cwid", "cwid");
    if (!oneOf(FEEDBACK_MARK_VERDICTS, verdict)) return editError(400, "invalid_verdict", "verdict");
    if (
      typeof fitPosition !== "number" ||
      !Number.isInteger(fitPosition) ||
      fitPosition < 1 ||
      fitPosition > FIT_POSITION_MAX
    ) {
      return editError(400, "invalid_fit_position", "fitPosition");
    }
    if (!oneOf(FEEDBACK_TIERS_SHOWN, tierShown)) {
      return editError(400, "invalid_tier_shown", "tierShown");
    }
    const reason = readPick(body, "reason", FEEDBACK_REASONS);
    // A reason belongs to No, "Before this search" to Yes or Maybe.
    if (reason === false || (reason && verdict !== "no")) {
      return editError(400, "invalid_reason", "reason");
    }
    const familiarity = readPick(body, "familiarity", FEEDBACK_FAMILIARITY);
    if (familiarity === false || (familiarity && verdict === "no")) {
      return editError(400, "invalid_familiarity", "familiarity");
    }
    const note = readText(body, "note", FEEDBACK_NOTE_MAX);
    if (note === false) return editError(400, "invalid_note", "note");

    try {
      const out = await writeWithRetry(async (tx) => {
        const search =
          (await tx.matchaFeedbackSearch.findUnique({ where: searchWhere, select: SEARCH_SELECT })) ??
          (await tx.matchaFeedbackSearch.create({
            data: { ...key, ...snapshot, missing: [] },
            select: SEARCH_SELECT,
          }));
        const where = { descriptionHash_purpose_markedBy_cwid: { ...key, cwid } };
        const existing = await tx.matchaFeedbackMark.findUnique({
          where,
          select: { verdict: true },
        });
        const shown = { submissionId, fitPosition, tierShown, weights: snapshot.weights };
        const mark = existing
          ? await tx.matchaFeedbackMark.update({
              where,
              data: {
                verdict,
                // The other answer's follow-up is cleared; one not sent is left as it was.
                reason: verdict === "no" ? reason : null,
                familiarity: verdict === "no" ? null : familiarity,
                note,
                // What was on screen is restamped only when the answer itself changes, so a
                // note added later does not move the mark to another run.
                ...(existing.verdict === verdict ? {} : shown),
              },
              select: MARK_SELECT,
            })
          : await tx.matchaFeedbackMark.create({
              data: {
                ...key,
                cwid,
                verdict,
                reason: reason ?? null,
                familiarity: familiarity ?? null,
                note: note ?? null,
                ...shown,
              },
              select: MARK_SELECT,
            });
        return { mark, search };
      });
      return editOk({ mark: markWire(out.mark), search: searchWire(out.search) });
    } catch (err) {
      logEditFailure(`${PATH}#mark`, err);
      return editError(500, "feedback_unavailable");
    }
  }

  const verdict = readPick(body, "verdict", FEEDBACK_SEARCH_VERDICTS);
  if (verdict === false) return editError(400, "invalid_verdict", "verdict");
  const { realRequest, missing } = body;
  if (realRequest !== undefined && realRequest !== null && typeof realRequest !== "boolean") {
    return editError(400, "invalid_real_request", "realRequest");
  }
  if (
    missing !== undefined &&
    (!Array.isArray(missing) || missing.length > FEEDBACK_MISSING_MAX || !missing.every(isCwid))
  ) {
    return editError(400, "invalid_missing", "missing");
  }
  const comment = readText(body, "comment", FEEDBACK_COMMENT_MAX);
  if (comment === false) return editError(400, "invalid_comment", "comment");

  try {
    const search = await writeWithRetry(async (tx) => {
      const existing = await tx.matchaFeedbackSearch.findUnique({
        where: searchWhere,
        select: { verdict: true },
      });
      const answers = {
        realRequest,
        comment,
        ...(missing === undefined ? {} : { missing: [...new Set(missing as string[])] }),
        // `verdictAt` moves only when the verdict itself does.
        ...(verdict === undefined || verdict === (existing?.verdict ?? null)
          ? {}
          : { verdict, verdictAt: verdict === null ? null : new Date() }),
      };
      return existing
        ? tx.matchaFeedbackSearch.update({ where: searchWhere, data: answers, select: SEARCH_SELECT })
        : tx.matchaFeedbackSearch.create({
            data: { ...key, ...snapshot, missing: [], ...answers },
            select: SEARCH_SELECT,
          });
    });
    return editOk({ search: searchWire(search) });
  } catch (err) {
    logEditFailure(`${PATH}#search`, err);
    return editError(500, "feedback_unavailable");
  }
}

export async function DELETE(request: NextRequest): Promise<NextResponse> {
  const w = await readFeedbackWrite(request);
  if (!w.ok) return w.response;
  const { cwid } = w.body;
  if (!isCwid(cwid)) return editError(400, "invalid_cwid", "cwid");
  try {
    // Already clear is success: the caller wanted no mark and there is none.
    const { count } = await db.write.matchaFeedbackMark.deleteMany({ where: { ...w.key, cwid } });
    return editOk({ cleared: cwid, count });
  } catch (err) {
    logEditFailure(`${PATH}#clear`, err);
    return editError(500, "feedback_unavailable");
  }
}
