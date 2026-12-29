/** Reads the facts behind every roster line: all active full-time faculty. */
import { db } from "@/lib/db";
import { getScholarFullProfileBySlug } from "@/lib/api/profile";
import { factsOf, type RosterFacts } from "./roster";

// The profile loader leaves these sections out unless the app's switches are on, and the ETL
// task has none of them. The last one keeps methods marked sensitive out of the roster.
process.env.CLINICAL_TRIALS_SECTION = "on";
process.env.METHODS_LENS_ENABLED = "on";
process.env.METHODS_LENS_SENSITIVE_GATE = "on";

const PROFILES_AT_ONCE = 6;
const AREAS_SINCE = 2019;

export async function loadRosterFacts(): Promise<RosterFacts[]> {
  const people = await db.read.scholar.findMany({
    where: { roleCategory: "full_time_faculty", status: "active", deletedAt: null },
    select: { cwid: true, slug: true, popsSpecialties: true, popsExpertise: true },
  });
  const areaName = new Map(
    (await db.read.subtopic.findMany({ select: { id: true, label: true, displayName: true } })).map((s) => [
      s.id,
      s.displayName || s.label,
    ]),
  );
  const facts: RosterFacts[] = [];
  const queue = [...people];
  await Promise.all(
    Array.from({ length: PROFILES_AT_ONCE }, async () => {
      for (let s = queue.shift(); s; s = queue.shift()) {
        const profile = await getScholarFullProfileBySlug(s.slug);
        if (!profile) continue; // Left since the list was read.
        const visible = new Set(profile.publications.map((p) => p.pmid));
        const weight = new Map<string, number>();
        const topics = await db.read.publicationTopic.findMany({
          where: { cwid: s.cwid, year: { gte: AREAS_SINCE } },
          select: { pmid: true, primarySubtopicId: true, score: true, authorPosition: true },
        });
        for (const t of topics) {
          const name = t.primarySubtopicId && areaName.get(t.primarySubtopicId);
          if (!name || !visible.has(t.pmid)) continue;
          const w = Number(t.score) * (/first|last/.test(t.authorPosition) ? 2 : 1);
          weight.set(name, (weight.get(name) ?? 0) + w);
        }
        // Ties go by name: a changing order would make someone look changed (profileHash).
        const areas = [...weight].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([name]) => name);
        facts.push(factsOf(profile, { areas, specialties: s.popsSpecialties, expertise: s.popsExpertise }));
      }
    }),
  );
  // Most of the roster missing would mark every grant as read against the wrong people.
  if (facts.length < people.length * 0.95)
    throw new Error(`only ${facts.length} of ${people.length} profiles loaded`);
  return facts;
}
