/**
 * `former_faculty_publication`: the accepted papers, 2020 on, of people who held
 * a full-time or part-time faculty appointment (`wcm_appointment`) and have no
 * active profile. Report 29 counts them under "Faculty at the time".
 *
 * They are kept apart from `publication_author` on purpose: that table feeds
 * public pages and search. Same source tables and keys as the main import, so a
 * paper shared with a current scholar has the same `pmid` in both.
 *
 * Replaced whole each night, after the main import. Best-effort there: a failed
 * or sharply smaller read leaves the table as it was.
 */
import { APPOINTMENT_CUTOFF } from "@/etl/ed/wcm-appointments";
import { db } from "@/lib/db";
import { assertSourceVolume } from "@/lib/etl-guard";
import { pubKey } from "@/lib/pub-key";
import { withReciterConnection } from "@/lib/sources/reciterdb";
import { repairEncoding } from "@/lib/text/repair-encoding";

const IN_BATCH = 500;
const WRITE_BATCH = 1000;

export type FormerPaperSource = {
  personIdentifier: string;
  pmid: number | string;
  article_id: string | null;
  articleTitle: string | null;
  journalTitleVerbose: string | null;
  articleYear: number;
  publicationTypeCanonical: string | null;
};

/** One row per person and paper. Pure. */
export function formerPaperRows(
  source: readonly FormerPaperSource[],
  abbrevByPmid: ReadonlyMap<number, string>,
) {
  const rows = new Map<string, ReturnType<typeof toRow>>();
  const toRow = (s: FormerPaperSource) => ({
    cwid: s.personIdentifier.trim().toLowerCase(),
    pmid: pubKey(Number(s.pmid), s.article_id),
    year: Number(s.articleYear),
    title: repairEncoding(s.articleTitle?.trim() || `(untitled, pmid ${s.pmid})`),
    journal: s.journalTitleVerbose,
    journalAbbrev: abbrevByPmid.get(Number(s.pmid)) ?? null,
    publicationType: s.publicationTypeCanonical,
  });
  for (const s of source) {
    const row = toRow(s);
    rows.set(`${row.cwid}|${row.pmid}`, row);
  }
  return [...rows.values()];
}

export async function syncFormerFacultyPapers(): Promise<void> {
  const faculty = await db.write.wcmAppointment.findMany({
    where: { personType: { in: ["full_time_faculty", "part_time_faculty"] } },
    select: { cwid: true },
    distinct: ["cwid"],
  });
  const active = new Set(
    (
      await db.write.scholar.findMany({
        where: { deletedAt: null, status: "active" },
        select: { cwid: true },
      })
    ).map((s) => s.cwid.toLowerCase()),
  );
  const cwids = faculty.map((f) => f.cwid).filter((c) => !active.has(c.toLowerCase()));

  const source: FormerPaperSource[] = [];
  const abbrevs = new Map<number, string>();
  for (let i = 0; i < cwids.length; i += IN_BATCH) {
    const batch = cwids.slice(i, i + IN_BATCH);
    await withReciterConnection(async (conn) => {
      source.push(
        ...((await conn.query(
          `SELECT s.personIdentifier, a.pmid, a.article_id, a.articleTitle,
                  a.journalTitleVerbose, a.articleYear, a.publicationTypeCanonical
             FROM analysis_summary_author s
             JOIN analysis_summary_article a ON a.pmid = s.pmid
            WHERE s.personIdentifier IN (?) AND a.articleYear >= ?`,
          [batch, APPOINTMENT_CUTOFF.getUTCFullYear()],
        )) as FormerPaperSource[]),
      );
    });
  }
  const pmids = [...new Set(source.map((s) => Number(s.pmid)))].filter((n) => n > 0);
  for (let i = 0; i < pmids.length; i += IN_BATCH) {
    await withReciterConnection(async (conn) => {
      const rows = (await conn.query(
        `SELECT DISTINCT pmid, journalTitleISOabbreviation AS abbrev
           FROM person_article
          WHERE pmid IN (?) AND journalTitleISOabbreviation <> ''`,
        [pmids.slice(i, i + IN_BATCH)],
      )) as { pmid: number; abbrev: string }[];
      for (const r of rows) if (!abbrevs.has(Number(r.pmid))) abbrevs.set(Number(r.pmid), r.abbrev);
    });
  }

  const rows = formerPaperRows(source, abbrevs);
  const existing = await db.write.formerFacultyPublication.count();
  assertSourceVolume("reciter:former-faculty-papers", {
    incoming: rows.length,
    existing,
    floor: 1,
    maxDropPct: 20,
  });
  await db.write.$transaction(
    async (tx) => {
      await tx.formerFacultyPublication.deleteMany({});
      for (let i = 0; i < rows.length; i += WRITE_BATCH)
        await tx.formerFacultyPublication.createMany({
          data: rows.slice(i, i + WRITE_BATCH),
          // Two external ids that differ only by case are one key to MySQL.
          skipDuplicates: true,
        });
    },
    { timeout: 120_000, maxWait: 10_000 },
  );
  console.log(
    `[former-faculty-papers] ${rows.length} rows for ${cwids.length} people (was ${existing}).`,
  );
}
