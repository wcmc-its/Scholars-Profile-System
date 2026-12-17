/**
 * `former_faculty_grant`: the InfoEd awards led by former faculty
 * (`loadFormerFaculty`) that ran into the years `wcm_appointment` covers. Report
 * 29 counts them under "Faculty at the time".
 *
 * Kept apart from `grant` on purpose: that table feeds public pages and search.
 * An award with no dates in InfoEd is left out, and so is one whose title reads
 * as a confidentiality agreement (a `grant` row would get a hide for that).
 * Replaced whole each night; best-effort, so a failed or sharply smaller read
 * leaves the table as it was.
 */
import { APPOINTMENT_CUTOFF } from "@/etl/ed/wcm-appointments";
import { db } from "@/lib/db";
import { assertSourceVolume } from "@/lib/etl-guard";
import { loadFormerFaculty } from "@/lib/etl/former-faculty";
import { isConfidentialTitle } from "@/lib/grant-confidentiality";

const WRITE_BATCH = 1000;
/** Report 29's `LEAD_ROLES`; that module is server-only, so an ETL cannot import it. */
export const FORMER_LEAD_ROLES: readonly string[] = ["PI", "PI-Subaward", "Co-PI"];

export type LedGrantSource = {
  externalId: string;
  cwid: string;
  role: string;
  title: string;
  awardNumber: string | null;
  primeSponsor: string | null;
  directSponsor: string | null;
  funder: string;
  startDate: Date;
  endDate: Date;
};

/** The rows to store, one per award and person. Pure. */
export function formerGrantRows(source: readonly LedGrantSource[]) {
  const kept = source.filter(
    (g) =>
      FORMER_LEAD_ROLES.includes(g.role) &&
      g.endDate >= APPOINTMENT_CUTOFF &&
      !isConfidentialTitle(g.title),
  );
  const rows = kept.map((g) => ({
    externalId: g.externalId,
    cwid: g.cwid,
    role: g.role,
    title: g.title,
    awardNumber: g.awardNumber,
    // The same fallback report 29 applies to `grant`.
    sponsor: g.primeSponsor ?? g.directSponsor ?? g.funder,
    startDate: g.startDate,
    endDate: g.endDate,
  }));
  return [...new Map(rows.map((r) => [r.externalId, r])).values()];
}

/** `toSource` gets a CWID test and returns the InfoEd awards of those people. */
export async function syncFormerFacultyGrants(
  toSource: (isFormer: (cwid: string) => boolean) => LedGrantSource[],
): Promise<void> {
  const people = new Set([...(await loadFormerFaculty()).keys()].map((c) => c.toLowerCase()));
  const rows = formerGrantRows(toSource((cwid) => people.has(cwid.toLowerCase())));
  const existing = await db.write.formerFacultyGrant.count();
  assertSourceVolume("infoed:former-faculty-grants", {
    incoming: rows.length,
    existing,
    floor: 1,
    maxDropPct: 20,
  });
  await db.write.$transaction(
    async (tx) => {
      await tx.formerFacultyGrant.deleteMany({});
      for (let i = 0; i < rows.length; i += WRITE_BATCH)
        await tx.formerFacultyGrant.createMany({ data: rows.slice(i, i + WRITE_BATCH) });
    },
    { timeout: 120_000, maxWait: 10_000 },
  );
  console.log(`[former-faculty-grants] ${rows.length} rows (was ${existing}).`);
}
