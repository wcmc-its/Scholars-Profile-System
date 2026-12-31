/**
 * Names for `student_phd_program` rows that have none. The ED import that writes the table
 * runs only by hand and `ou=people` need not list a former student, so on 2026-12-31 all
 * 1,974 rows had no name and the weekly registry sweep could match none of them to an
 * ORCID record. ReCiterDB `identity` has the names: fill the empty ones, never touch the rest.
 *
 * Runs inside the nightly etl:orcid-candidates, which has the ReCiterDB login the weekly
 * sweep lacks.
 */
import { db } from "../../lib/db";
import { withReciterConnection } from "@/lib/sources/reciterdb";

const BATCH = 200;
type NameRow = { cwid: string; givenName: string | null; surname: string | null };
const key = (s: string) => s.trim().toLowerCase();
const clip = (s: string | null) => s?.trim().slice(0, 64) || null;

/** The rows to write: a surname is required, a first name is not. Pure. */
export function namesToFill(
  nameless: Array<{ cwid: string }>,
  identity: NameRow[],
): Array<{ cwid: string; firstName: string | null; lastName: string }> {
  const byCwid = new Map(identity.map((r) => [key(r.cwid), r]));
  return nameless.flatMap(({ cwid }) => {
    const r = byCwid.get(key(cwid));
    const lastName = clip(r?.surname ?? null);
    return lastName ? [{ cwid, firstName: clip(r!.givenName), lastName }] : [];
  });
}

export async function fillStudentNames(): Promise<number> {
  const nameless = await db.write.studentPhdProgram.findMany({
    where: { lastName: null },
    select: { cwid: true },
  });
  if (nameless.length === 0) return 0;
  let identity: NameRow[] = [];
  await withReciterConnection(async (conn) => {
    identity = (await conn.query("SELECT cwid, givenName, surname FROM identity WHERE cwid IN (?)", [
      nameless.map((r) => r.cwid),
    ])) as NameRow[];
  });
  const rows = namesToFill(nameless, identity);
  for (let i = 0; i < rows.length; i += BATCH)
    await db.write.$transaction(
      rows.slice(i, i + BATCH).map(({ cwid, ...data }) =>
        db.write.studentPhdProgram.updateMany({ where: { cwid, lastName: null }, data }),
      ),
    );
  console.log(
    `student_phd_program: ${rows.length} of ${nameless.length} missing names filled from ReCiterDB identity.`,
  );
  return rows.length;
}
