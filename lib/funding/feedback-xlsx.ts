/** The answers on the AI grant matches as an `.xlsx`, one row each. For superusers. */
import ExcelJS from "exceljs";

import { addListSheet, workbookBuffer } from "@/lib/edit/report-xlsx";
import { clean } from "@/lib/funding/list";
import type { GrantMatchFeedback } from "@/lib/generated/prisma/client";
import { shownMark } from "@/lib/grant-match/best-people";
import { BAD_MATCH_REASONS, isBadMatchReason, isMatchAnswer, MATCH_ANSWERS } from "@/lib/grant-match/feedback";

export async function buildFeedbackWorkbook(
  rows: readonly GrantMatchFeedback[],
  /** By lowercased CWID. */
  names: ReadonlyMap<string, string>,
): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = addListSheet(
    wb,
    "Answers",
    ["Answered by", "Person", "Grant", "Fit shown", "Reason shown", "Answer", "Why", "Note", "Date"],
    [24, 24, 52, 14, 62, 14, 26, 44, 12],
  );
  const name = (cwid: string) => names.get(cwid.toLowerCase()) ?? `Name not found (${cwid})`;
  for (const r of rows)
    ws.addRow([
      name(r.answeredBy),
      name(r.cwid),
      clean(r.title),
      shownMark(r) === 3 ? "Strong fit" : "Worth a look",
      r.why ?? "None written: related work was shown",
      isMatchAnswer(r.answer) ? MATCH_ANSWERS[r.answer] : r.answer,
      isBadMatchReason(r.reason) ? BAD_MATCH_REASONS[r.reason] : r.reason,
      r.note,
      r.updatedAt,
    ]);
  ws.getColumn(9).numFmt = "yyyy-mm-dd";
  ws.eachRow((row) => row.eachCell((cell) => (cell.alignment = { vertical: "top", wrapText: true })));
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: ws.rowCount, column: 9 } };
  return workbookBuffer(wb);
}
