/**
 * Former faculty, as report 29 counts them: people who held a full-time or
 * part-time faculty appointment (`wcm_appointment`) and have no active profile.
 * Their papers, grants and NIH ids go to `former_faculty_*` tables, which no
 * public page reads.
 */
import { db } from "@/lib/db";
import { recentAppointment } from "@/lib/wcm-appointments";

/** CWID to name, as the directory holds both. */
export async function loadFormerFaculty(): Promise<Map<string, string>> {
  const [appointments, scholars] = await Promise.all([
    db.write.wcmAppointment.findMany({
      where: { personType: { in: ["full_time_faculty", "part_time_faculty"] }, ...recentAppointment },
      select: { cwid: true, givenName: true, surname: true },
    }),
    db.write.scholar.findMany({
      where: { deletedAt: null, status: "active" },
      select: { cwid: true },
    }),
  ]);
  const active = new Set(scholars.map((s) => s.cwid.toLowerCase()));
  return new Map(
    appointments
      .filter((a) => !active.has(a.cwid.toLowerCase()))
      .map((a) => [a.cwid, `${a.givenName ?? ""} ${a.surname ?? ""}`.trim()]),
  );
}
