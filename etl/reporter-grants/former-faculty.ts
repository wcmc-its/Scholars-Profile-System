/**
 * Report 29's NIH dollars for former faculty. The main run fetches award-years by
 * the profile ids of people with an active profile; this one starts from the
 * awards former faculty led in InfoEd (`former_faculty_grant`), finds each
 * person among the award's RePORTER investigators by name, keeps the profile id
 * in `former_faculty_nih_profile`, and stores those award-years in
 * `nih_award_year`. Best-effort: a failed or empty run leaves both as they were.
 */
import { coreProjectNum } from "@/lib/award-number";
import { db } from "@/lib/db";
import { assertSourceVolume } from "@/lib/etl-guard";
import { loadFormerFaculty } from "@/lib/etl/former-faculty";
import {
  fetchGrantProjectsByCoreProjectNums,
  type ReporterGrantProject,
} from "../nih-profile/fetcher";
import { namesMatch } from "@/lib/names/name-tokens";
import { reporterPiName } from "../nih-profile/resolver";
import { writeNihAwardYears } from "./award-years";

export type FormerLead = { cwid: string; name: string; core: string };

/** Profile ids of the people who led these awards, and the award-years they are
 *  named on. An investigator whose name fits two of an award's former leads is
 *  left out: no match beats a wrong one. Pure. */
export function matchFormerLeads(
  leads: readonly FormerLead[],
  projects: readonly ReporterGrantProject[],
): { links: Array<{ cwid: string; nihProfileId: number }>; awardYears: ReporterGrantProject[] } {
  const byCore = new Map<string, Map<string, string>>();
  for (const l of leads)
    byCore.set(l.core, (byCore.get(l.core) ?? new Map<string, string>()).set(l.cwid, l.name));
  const links = new Map<string, { cwid: string; nihProfileId: number }>();
  for (const p of projects) {
    const people = byCore.get(p.core_project_num?.toUpperCase() ?? "");
    if (!people) continue;
    for (const pi of p.principal_investigators ?? []) {
      const fits = [...people].filter(([, name]) => namesMatch(reporterPiName(pi), name));
      if (fits.length !== 1) continue;
      const cwid = fits[0][0];
      links.set(`${cwid}|${pi.profile_id}`, { cwid, nihProfileId: pi.profile_id });
    }
  }
  const ids = new Set([...links.values()].map((l) => l.nihProfileId));
  return {
    links: [...links.values()],
    awardYears: projects.filter((p) =>
      (p.principal_investigators ?? []).some((pi) => ids.has(pi.profile_id)),
    ),
  };
}

export async function syncFormerFacultyNih(): Promise<void> {
  const names = await loadFormerFaculty();
  const grants = await db.write.formerFacultyGrant.findMany({
    where: { awardNumber: { not: null } },
    select: { cwid: true, awardNumber: true },
  });
  const leads = grants.flatMap((g) => {
    const core = coreProjectNum(g.awardNumber)?.toUpperCase();
    const name = names.get(g.cwid);
    return core && name ? [{ cwid: g.cwid, name, core }] : [];
  });
  const projects = await fetchGrantProjectsByCoreProjectNums(leads.map((l) => l.core));
  const { links, awardYears } = matchFormerLeads(leads, projects);
  const existing = await db.write.formerFacultyNihProfile.count();
  assertSourceVolume("reporter:former-faculty-nih", {
    incoming: links.length,
    existing,
    floor: 1,
    maxDropPct: 20,
  });
  // Dollars first: a link with no award-years behind it would read as $0.
  await writeNihAwardYears([...new Map(awardYears.map((p) => [p.appl_id, p])).values()]);
  await db.write.$transaction([
    db.write.formerFacultyNihProfile.deleteMany({}),
    db.write.formerFacultyNihProfile.createMany({ data: links }),
  ]);
  console.log(
    `[former-faculty-nih] ${links.length} profile links (was ${existing}) from ${new Set(leads.map((l) => l.core)).size} awards.`,
  );
}
