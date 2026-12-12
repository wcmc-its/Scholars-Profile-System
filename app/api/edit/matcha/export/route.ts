/**
 * POST /api/edit/matcha/export: the Matcha researcher list as an `.xlsx`.
 *
 * The panel posts the rows it shows (its own re-ranked, filtered list; a server re-run would
 * only know the default ranking) and gets the workbook back. `MATCHA` on, `readEditRequest`,
 * then the sign-in's download permission (`matchaAccessFor(...).canDownload`).
 *
 * The body is untrusted: size capped at the read, shape checked here (row count, field types,
 * string lengths), unknown keys dropped. The workbook writes no formulas and links only
 * http(s) URLs (`lib/edit/matcha-xlsx.ts`).
 */
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { isMatchaEnabled } from "@/lib/api/matcha";
import { logEditDenial } from "@/lib/edit/authz";
import { matchaAccessFor } from "@/lib/edit/matcha-access";
import { matchaExportFilename } from "@/lib/edit/matcha-export";
import { buildMatchaSheetWorkbook, buildMatchaWorkbook } from "@/lib/edit/matcha-xlsx";
import { editError, logEditFailure, readEditRequest } from "@/lib/edit/request";

export const dynamic = "force-dynamic";

const PATH = "/api/edit/matcha/export";

/** Far above a real export (a few hundred rows, briefs on a shortlist), far below abuse. */
const EXPORT_MAX_BYTES = 4 * 1024 * 1024;
/**
 * Deliberately NOT `SCHOLAR_EXPORT_CAP` (50): Matcha is exempt from the bulk-export cap
 * (decision of 2026-11-14, recorded beside the cap in `lib/api/export-scholars.ts`).
 * Keep email addresses out of `RowSchema`; adding them would reopen that decision.
 */
const EXPORT_MAX_ROWS = 5000;

const text = (max: number) => z.string().max(max);

const RowSchema = z.object({
  rank: z.number().int().min(0).max(1_000_000),
  cwid: text(64),
  name: text(500),
  title: text(1000).nullable(),
  department: text(1000).nullable(),
  fit: text(64),
  matchedConcepts: z.array(text(500)).max(500),
  technologyCount: z.number().int().min(0).max(100_000),
  careerStage: text(100),
  clinician: text(16),
  personType: text(200),
  researcherType: text(100),
  researchKind: text(200),
  profileUrl: text(2000),
  eligible: text(16).optional(),
  briefWhy: text(20_000).optional(),
  briefAngle: text(20_000).optional(),
  briefTopics: text(40_000).optional(),
});

const ExportBodySchema = z.object({
  rows: z.array(RowSchema).max(EXPORT_MAX_ROWS),
  eligibility: z.boolean().optional(),
  brief: z.boolean().optional(),
  neutral: z.boolean().optional(),
  shortlist: z.boolean().optional(),
  title: text(500).nullable().optional(),
});

/** The compact sheet (`sheet` in place of `rows`): people with a drafted brief. No CWID, no
 *  email address, and never the shared note. */
const SheetRowSchema = z.object({
  name: text(500),
  profileUrl: text(2000),
  fit: text(64),
  researcherType: text(100),
  title: text(2000),
  angle: text(20_000),
  emergingWork: text(20_000),
  needToVerify: text(20_000),
  translationalRecord: text(500).optional(),
});

const SheetBodySchema = z.object({
  sheet: z.array(SheetRowSchema).max(EXPORT_MAX_ROWS),
  shortlist: z.boolean().optional(),
  title: text(500).nullable().optional(),
});

function xlsxResponse(buffer: Buffer, filename: string): NextResponse {
  return new NextResponse(new Uint8Array(buffer), {
    status: 200,
    headers: {
      "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "content-disposition": `attachment; filename="${filename}"`,
      "content-length": String(buffer.byteLength),
      "cache-control": "no-store",
    },
  });
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  if (!isMatchaEnabled()) return new NextResponse(null, { status: 404 });
  const req = await readEditRequest(request, { maxBytes: EXPORT_MAX_BYTES });
  if (!req.ok) return req.response;
  const { session, realCwid, body } = req.ctx;

  // The download permission (`canDownload`): superuser, developer or observer; never
  // Communications, who may open Matcha but not take a sheet away.
  if (!(await matchaAccessFor(session)).canDownload) {
    logEditDenial({
      actorCwid: realCwid,
      targetCwid: "sponsor-match",
      path: PATH,
      reason: "not_developer_post",
    });
    return editError(403, "not_developer_post");
  }

  if (typeof body === "object" && body !== null && "sheet" in body) {
    const sheet = SheetBodySchema.safeParse(body);
    if (!sheet.success) return editError(400, "invalid_export", "sheet");
    try {
      const generatedAt = new Date();
      return xlsxResponse(
        await buildMatchaSheetWorkbook(sheet.data.sheet, generatedAt),
        matchaExportFilename(sheet.data.title, sheet.data.shortlist === true, generatedAt, true),
      );
    } catch (err) {
      logEditFailure(PATH, err);
      return editError(500, "export_failed");
    }
  }

  const parsed = ExportBodySchema.safeParse(body);
  if (!parsed.success) return editError(400, "invalid_export", "rows");
  const { rows, eligibility, brief, neutral, shortlist, title } = parsed.data;

  try {
    const generatedAt = new Date();
    const buffer = await buildMatchaWorkbook(rows, { eligibility, brief, neutral }, generatedAt);
    const filename = matchaExportFilename(title, shortlist === true, generatedAt);
    return xlsxResponse(buffer, filename);
  } catch (err) {
    logEditFailure(PATH, err);
    return editError(500, "export_failed");
  }
}
