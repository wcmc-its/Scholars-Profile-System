/**
 * NCI Table 2A rows straight from InfoEd, replacing the one-time OSRA workbook
 * (`build-2a-skeleton.py`). Feeds `2026-08-08-cancer-center-nci-2a-import.ts
 * --from-infoed[=YYYY-MM-DD]`, which writes cycle `infoed-<date>` through the
 * same rules, Bedrock and carry-forward as an OSRA cycle.
 *
 * SOURCE — the InfoEd DataMart (`WC_InfoEdProdMirror_DataMart`), one row per
 * budget period in `[PT Awards]`, joined to `[PT Submissions]`. The award key
 * is `[Institution Number]`, the same id OSRA's workbook carries, so carry-forward
 * from `osra-2026-07-14` matches on `institutionNumber`. This never touches the
 * `pgm_type` INNER JOIN in `etl/infoed` (#2174).
 *
 * WHICH AWARDS (MCC, 12-05): `Project Status = 'Active Award'`, not a contract
 * without funding, Funding Source not "No Funding" or "Internal" (institutional
 * money such as CTSC cost share is not external research funding). (Submission Status "Outgoing Subaward" is a
 * workflow step on PRIME awards, 29 of them in OSRA's 07-14 active list, so it
 * is not filtered.) One row per
 * submission: its latest budget period starting on or before the as-of date.
 * InfoEd leaves hundreds of long-ended projects at "Active Award" (680 on
 * 12-05, back to 2021), so a project that ended more than 90 days before the
 * as-of date is dropped; one in the gap before its next increment stays.
 * Components of one grant (P01 cores, U54 projects) are separate submissions
 * and stay separate lines, as OSRA listed them.
 *
 * DIRECT COSTS — `[Directs Less Subawards]` of that period: WCM-retained direct
 * cost, net of the FULL outgoing subaward cost (the sub's directs and F&A).
 * OSRA's builder subtracted only the sub's directs; 329 of 1,649 07-14 awards
 * differ for that reason alone (probe 12-05).
 *
 * NCE — a period of type "Extension Without Funds" is a no-cost extension
 * (28 of 29 EVAL #NCE awards, probe 12-05). The import sets `isNce` from it on
 * a new cycle row only; a reviewer's toggle on an existing row is never undone.
 *
 * NIH — `nihAward` mirrors OSRA's "NIH Award" flag: the originating sponsor
 * (else the sponsor) is an NIH institute or center. Matches OSRA on all 1,649
 * 07-14 rows.
 *
 * ponytail: Project Status is InfoEd's status today, so an as-of date in the
 * past still filters on today's status. Fine for current cycles, the only use.
 */
import { parseNihAward } from "@/lib/award-number";

import type { ImportRow } from "./2026-08-08-cancer-center-nci-2a-import";

const DM = "WC_InfoEdProdMirror_DataMart.dbo";
const PROP = "wc_infoedprod.dbo";

/** One award row as the query returns it. */
export type InfoedAwardRecord = {
  inst: string;
  awardNumber: string | null;
  submissionAwardNumber: string | null;
  title: string | null;
  projectStart: Date | string | null;
  projectEnd: Date | string | null;
  periodType: string | null;
  directs: number | string | null;
  sponsor: string | null;
  origSponsor: string | null;
  piLast: string | null;
  piFirst: string | null;
  piCwid: string | null;
};

/** `asOf` is YYYY-MM-DD, checked by the caller and passed as a parameter. */
export const INFOED_2A_SQL = `
SELECT s.[Institution Number] AS inst,
       a.[Award Number] AS awardNumber, s.[Award Number] AS submissionAwardNumber,
       s.[Project Title] AS title,
       s.[Award Project Period Start] AS projectStart, s.[Award Project Period End] AS projectEnd,
       a.[Type] AS periodType, a.[Directs Less Subawards] AS directs,
       RTRIM(sp.spon_name) AS sponsor, RTRIM(osp.spon_name) AS origSponsor,
       pi.lname AS piLast, pi.fname AS piFirst, pi.employer_id AS piCwid
FROM ${DM}.[PT Submissions] AS s
CROSS APPLY (
  SELECT TOP 1 a.[Award Number], a.[Type], a.[Directs Less Subawards]
  FROM ${DM}.[PT Awards] AS a
  WHERE a.[PT Submission ID] = s.ID AND a.[Start] <= @asOf
  ORDER BY a.[Start] DESC, a.[Last Updated] DESC
) AS a
OUTER APPLY (
  SELECT TOP 1 p.prop_no, p.inst_code, p.spon_code, p.orig_spon
  FROM ${PROP}.proposal AS p
  WHERE p.inst_no = s.[Institution Number] AND p.system = 'PT' AND p.inst_code = 'WCORNELLMC'
  ORDER BY CASE WHEN p.parentprop_no IS NULL THEN 0 ELSE 1 END, p.prop_no
) AS p
LEFT JOIN ${PROP}.sponspas AS sp ON sp.inst_code = p.inst_code AND sp.spon_code = p.spon_code
LEFT JOIN ${PROP}.sponspas AS osp ON osp.inst_code = p.inst_code AND osp.spon_code = p.orig_spon
OUTER APPLY (
  SELECT TOP 1 f.lname, f.fname, f.employer_id
  FROM ${PROP}.proppds AS pers
  JOIN ${PROP}.faculty AS f ON f.unique_id = pers.unique_id AND f.inst_code = pers.inst_code
  WHERE pers.prop_no = p.prop_no AND pers.inst_code = p.inst_code AND pers.first_pd = '1'
) AS pi
WHERE s.[Project Status] = 'Active Award'
  AND s.[Award Project Period End] >= DATEADD(day, -90, CAST(@asOf AS date))
  AND ISNULL(s.[Program Type], '') <> 'Contract without funding'
  AND ISNULL(s.[Funding Source], '') NOT IN ('No Funding', 'Internal')`;

const NIH_SPONSOR =
  /^(National Institutes of Health(?!, Clinical Center)|Fogarty International|National (Cancer|Eye) Institute|National Heart, Lung|National Human Genome|National Library of Medicine|National Center for (Advancing Translational|Complementary)|National Inst(itute)? (of|on|for) (?!Standards|Food|Occupational))/i;

/** OSRA's "NIH Award" flag, from sponsor names (see module doc). */
export const isNihSponsorName = (name: string | null | undefined) => NIH_SPONSOR.test((name ?? "").trim());

const isoDate = (v: Date | string | null): string | null => {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(`${String(v).slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
};

/** One query record -> one import row, or null when it can't make a valid row
 *  (no numeric Institution Number, or no project period). */
export function toImportRow(r: InfoedAwardRecord, cycle: string): ImportRow | null {
  const institutionNumber = Number.parseInt(String(r.inst ?? "").trim(), 10);
  const projectStartDate = isoDate(r.projectStart);
  const projectEndDate = isoDate(r.projectEnd);
  if (!Number.isFinite(institutionNumber) || !projectStartDate || !projectEndDate) return null;
  const awardNumber = (r.awardNumber ?? r.submissionAwardNumber ?? "").trim() || String(institutionNumber);
  const sponsor = r.sponsor?.trim() || "Unknown sponsor";
  const origSponsor = r.origSponsor?.trim() || null;
  const isNce = r.periodType === "Extension Without Funds";
  return {
    reportingCycle: cycle,
    institutionNumber,
    sourceAwardNumber: awardNumber,
    pi: [r.piLast?.trim(), r.piFirst?.trim()].filter(Boolean).join(", "),
    specificFundingSource: sponsor,
    projectNumber: awardNumber,
    projectTitle: (r.title ?? "").replace(/\s+/g, " ").trim(),
    projectStartDate,
    projectEndDate,
    // An NCE period carries no new money; DT2A lists it at $0.
    annualProjectDirectCosts: isNce ? 0 : Math.max(0, Number(r.directs ?? 0) || 0),
    nihActivityCode: parseNihAward(awardNumber).mechanism,
    nihAward: isNihSponsorName(origSponsor ?? sponsor),
    originatingSponsor: origSponsor ?? sponsor,
    isNce,
    piCwid: r.piCwid?.trim() || null,
  };
}

/** Every 2A row active on `asOf` (YYYY-MM-DD), read from InfoEd. */
export async function loadInfoedRows(asOf: string): Promise<ImportRow[]> {
  const { getInfoedPool, closeInfoedPool } = await import("@/lib/sources/mssql-infoed");
  const pool = await getInfoedPool();
  try {
    const res = await pool.request().input("asOf", asOf).query(INFOED_2A_SQL);
    const records = res.recordset as InfoedAwardRecord[];
    const rows = records.map((r) => toImportRow(r, `infoed-${asOf}`)).filter((r): r is ImportRow => r != null);
    if (rows.length < records.length) console.log(`InfoEd: dropped ${records.length - rows.length} record(s) with no Institution Number or project period.`);
    return rows;
  } finally {
    await closeInfoedPool();
  }
}
