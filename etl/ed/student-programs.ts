/**
 * ED ETL — PhD student program records (issue #195).
 *
 * Pulls every PHD Role record from `ou=students,ou=sors` (object class
 * `weillCornellEduSORRoleRecord`), including expired rows so alumni
 * mentees resolve to their program of study. Collapses to one row per
 * CWID (active beats expired; among ties, the most recent endDate wins)
 * and truncate-rebuilds `student_phd_program`. Each row also takes the
 * student's first and last name from their `ou=people` entry (null when
 * `ou=people` no longer lists them; when the lookup itself fails, the names
 * already stored are kept).
 *
 * Consumed by the mentoring chip subtitle in `lib/api/mentoring.ts` —
 * `programName` precedence is ED program → Jenzabar `major_desc` → null.
 *
 * Usage: `npm run etl:ed:student-programs`. Run by hand: it is in no
 * scheduled state machine (cdk/lib/etl-stack.ts).
 */
import { db } from "../../lib/db";
import { assertSourceVolume } from "../../lib/etl-guard";
import {
  collapsePhdStudentProgramRecords,
  fetchPersonNamesByCwid,
  fetchPhdStudentProgramRecords,
  openLdap,
  studentNamesForRebuild,
  type PersonLookup,
} from "@/lib/sources/ldap";

const INSERT_BATCH = 500;

function chunks<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

async function main() {
  const start = Date.now();
  const run = await db.write.etlRun.create({
    data: {
      id: crypto.randomUUID(),
      source: "ED-Student-Programs",
      status: "running",
    },
  });

  const client = await openLdap();
  try {
    console.log("Fetching PHD student Role records from ou=students,ou=sors...");
    const raw = await fetchPhdStudentProgramRecords(client);
    console.log(`Got ${raw.length} raw Role records.`);

    const collapsed = collapsePhdStudentProgramRecords(raw);
    console.log(`Collapsed to ${collapsed.size} distinct CWIDs.`);

    // The role record carries no name; the person entry under ou=people does.
    // Read by etl/orcid-registry to name-match alumni who have no scholar row.
    // A failed lookup keeps the names already stored (read here, before the
    // rebuild below deletes them) rather than failing the import or erasing them.
    let lookedUp: Map<string, PersonLookup> | null = null;
    try {
      lookedUp = await fetchPersonNamesByCwid([...collapsed.keys()]);
      console.log(`Names found in ou=people for ${lookedUp.size} of ${collapsed.size} CWIDs.`);
    } catch (err) {
      console.warn(
        `Student name lookup failed, keeping stored names: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    const names = studentNamesForRebuild(
      lookedUp,
      lookedUp
        ? []
        : await db.write.studentPhdProgram.findMany({
            select: { cwid: true, firstName: true, lastName: true },
          }),
    );

    const rows = [...collapsed.values()].map((r) => ({
      cwid: r.cwid,
      firstName: names.get(r.cwid)?.firstName?.slice(0, 64) ?? null,
      lastName: names.get(r.cwid)?.lastName?.slice(0, 64) ?? null,
      program: r.program,
      programCode: r.programCode,
      expectedGradYear: r.expectedGradYear,
      status: r.status,
      exitReason: r.exitReason,
      startDate: r.startDate,
      endDate: r.endDate,
    }));

    // An empty/truncated source read must not be mirrored as a table wipe
    // via the truncate below (audit PR-3).
    assertSourceVolume("ed-student-programs:phd-programs", {
      incoming: rows.length,
      existing: await db.write.studentPhdProgram.count(),
      maxDropPct: 50,
    });

    // Truncate + repopulate in one transaction so a mid-write kill can't leave
    // student_phd_program half-empty. Interactive-tx timeout raised above the
    // 5 s default for the batched createMany.
    console.log(`Truncating + inserting ${rows.length} rows in one transaction...`);
    await db.write.$transaction(
      async (tx) => {
        await tx.studentPhdProgram.deleteMany();
        for (const batch of chunks(rows, INSERT_BATCH)) {
          await tx.studentPhdProgram.createMany({
            data: batch,
            skipDuplicates: true,
          });
        }
      },
      { timeout: 120_000, maxWait: 10_000 },
    );

    await db.write.etlRun.update({
      where: { id: run.id },
      data: {
        status: "success",
        completedAt: new Date(),
        rowsProcessed: rows.length,
      },
    });

    const active = rows.filter((r) => r.status === "student:active").length;
    const expired = rows.length - active;
    const elapsed = Math.round((Date.now() - start) / 1000);
    console.log(
      `ED student-programs ETL complete in ${elapsed}s: rows=${rows.length} (active=${active}, expired/alumni=${expired})`,
    );
  } catch (err) {
    await db.write.etlRun.update({
      where: { id: run.id },
      data: {
        status: "failed",
        completedAt: new Date(),
        errorMessage: err instanceof Error ? err.message : String(err),
      },
    });
    throw err;
  } finally {
    await client.unbind();
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(async () => {
    await db.write.$disconnect();
  });
