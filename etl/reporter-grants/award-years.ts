/**
 * Report 29 (Year in review): store each RePORTER award-year the grant ETL
 * fetched, with its dollars, in `nih_award_year`. Upsert-only by `appl_id`
 * (see the model's comment for why nothing is deleted).
 */
import { db } from "../../lib/db";
import type { Prisma } from "@/lib/generated/prisma/client";
import { isWcmOrg } from "@/lib/edit/reporter-grants";
import type { ReporterGrantProject } from "../nih-profile/fetcher";

const BATCH = 500;

/** A RePORTER date ("2025-09-03T00:00:00") → its UTC calendar day, or null. */
function day(s: string | null | undefined): Date | null {
  const m = s?.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : null;
}

export function toNihAwardYearRow(p: ReporterGrantProject): Prisma.NihAwardYearCreateManyInput {
  return {
    applId: p.appl_id,
    coreProjectNum: p.core_project_num,
    projectNum: p.project_num,
    fiscalYear: p.fiscal_year,
    awardAmount: typeof p.award_amount === "number" ? Math.round(p.award_amount) : null,
    awardType: p.award_type ?? null,
    activityCode: p.activity_code ?? null,
    awardNoticeDate: day(p.award_notice_date),
    orgName: p.org_name,
    isWcm: isWcmOrg(p.org_name),
    piProfileIds: [...new Set((p.principal_investigators ?? []).map((pi) => pi.profile_id))],
    title: p.project_title,
  };
}

export async function writeNihAwardYears(projects: ReporterGrantProject[]): Promise<void> {
  const rows = projects.map(toNihAwardYearRow);
  for (let i = 0; i < rows.length; i += BATCH) {
    const batch = rows.slice(i, i + BATCH);
    // ponytail: delete-then-insert per batch stands in for a bulk upsert.
    await db.write.$transaction([
      db.write.nihAwardYear.deleteMany({ where: { applId: { in: batch.map((r) => r.applId) } } }),
      db.write.nihAwardYear.createMany({ data: batch }),
    ]);
  }
  console.log(`nih_award_year: ${rows.length} award-year row(s) written.`);
}
