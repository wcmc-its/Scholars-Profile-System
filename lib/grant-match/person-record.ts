/**
 * One person's full record as text, for the closer read of a grant match.
 *
 * It starts from the public profile, so work a person hid, or publications and methods taken
 * down, never reach the AI. No name field, CWID or email is in it. The layout is the one tested
 * on 2026-12-28: whole items only, oldest dropped first, and the number dropped is stated.
 */
import { withoutName } from "@/lib/grant-match/person-facts";
import { db } from "@/lib/db";
import { getScholarFullProfileBySlug, type ProfilePayload } from "@/lib/api/profile";

const MAX_NEW_PAPERS = 20;
const MAX_LED_PAPERS = 10;
const MAX_TRIALS = 15;
const MAX_ENDED_GRANTS = 8;
const ENDED_YEARS = 5;

const GRANT_ROLE: Record<string, string> = {
  PI: "principal investigator",
  "PI-Subaward": "principal investigator of the Weill Cornell subaward",
  "Co-PI": "one of several principal investigators",
  "Co-I": "co-investigator",
  "Key Personnel": "key personnel",
};
const POSITION: Record<string, string> = {
  full_time_faculty: "full-time faculty",
  part_time_faculty: "part-time faculty",
  affiliated_faculty: "affiliated faculty",
  postdoc: "postdoc",
  fellow: "clinical fellow",
  non_faculty_academic: "academic staff, no faculty appointment",
  emeritus: "retired faculty",
};

export type PersonExtras = {
  professorialRank: string | null;
  specialties: string[];
  expertise: string[];
  /** Short summaries, by `grantKey`, protocol number and PMID. */
  grantSummary: Map<string, string>;
  trial: Map<string, { summary: string | null; startDate: string | null; sponsorClass: string | null }>;
  paperSummary: Map<string, string>;
};

type RecordProfile = Pick<
  ProfilePayload,
  | "preferredName" | "fullName" | "primaryTitle" | "primaryDepartment" | "division" | "roleCategory"
  | "leadershipTitles" | "overview" | "appointments" | "educations" | "trainings" | "grants"
  | "clinicalTrials" | "families" | "publications"
>;

const grantKey = (title: string, startDate: string) => `${startDate}|${title}`;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
function one(text: string | null): string {
  return (text ?? "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&(amp|lt|gt|quot|apos|nbsp);/g, (_, e) => ENTITIES[e])
    .replace(/\S+@\S+\.\w+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}
/** Whole sentences, up to `max` characters. */
function sentences(text: string | null, max: number): string {
  let out = "";
  for (const [s] of one(text).matchAll(/.+?[.!?](?=\s|$)/g)) {
    if (out.length + s.length > max) break;
    out += s;
  }
  return out.trim();
}
const section = (heading: string, lines: string[]) => `## ${heading}\n${lines.join("\n")}`;
const list = (parts: (string | null | false | undefined)[], by: string) => parts.filter(Boolean).join(by);

export function personRecord(p: RecordProfile, x: PersonExtras, now = new Date()): string {
  const today = now.toISOString().slice(0, 10);
  const recent = String(now.getUTCFullYear() - ENDED_YEARS);
  const out: string[] = [];

  const otherRoles = new Set([
    ...p.appointments.filter((a) => a.isActive && a.title !== p.primaryTitle).map((a) => a.title),
    ...p.leadershipTitles,
  ]);
  out.push(
    list(
      [
        p.primaryTitle || "No title on file",
        p.primaryDepartment && `Department: ${list([p.primaryDepartment, p.division], ", ")}`,
        `Position: ${list([POSITION[p.roleCategory ?? ""] ?? p.roleCategory ?? "not recorded", x.professorialRank], ", ")}`,
        otherRoles.size > 0 && `Other current roles: ${[...otherRoles].join("; ")}`,
      ],
      "\n",
    ),
  );
  if (p.educations.length)
    out.push(
      section("Degrees", p.educations.map((e) => `- ${list([e.degree, e.field, e.institution, e.year ? String(e.year) : null], ", ")}`)),
    );
  if (p.trainings.length)
    out.push(
      section(
        "Clinical and research training",
        p.trainings.map((t) => `- ${list([t.type, t.specialty, t.institution, t.yearTo ? `${t.yearFrom ?? "?"} to ${t.yearTo}` : null], ", ")}`),
      ),
    );
  if (x.specialties.length || x.expertise.length)
    out.push(
      section(
        "Clinical work",
        [
          x.specialties.length ? `Specialties: ${x.specialties.join(", ")}` : "",
          x.expertise.length ? `Expertise: ${x.expertise.join(", ")}` : "",
        ].filter(Boolean),
      ),
    );
  const statement = withoutName(one(p.overview), [p.preferredName, p.fullName]);
  if (statement) out.push(section("Their own statement", [statement]));

  const grants = [...p.grants].sort((a, b) => b.endDate.localeCompare(a.endDate));
  const grantLine = (g: (typeof grants)[number]) => {
    const about = one(x.grantSummary.get(grantKey(g.title, g.startDate)) ?? null);
    return `- ${one(g.title)} | ${list([g.funder, g.mechanism], " ")} | ${GRANT_ROLE[g.role] ?? g.role} | ${g.startDate.slice(0, 4)} to ${g.endDate.slice(0, 4)}${about ? `\n  ${about}` : ""}`;
  };
  const current = grants.filter((g) => g.endDate >= today);
  const ended = grants.filter((g) => g.endDate < today);
  const endedShown = ended.filter((g) => g.endDate >= recent).slice(0, MAX_ENDED_GRANTS);
  out.push(section("Current funding", current.length ? current.map(grantLine) : ["None on file"]));
  if (ended.length)
    out.push(
      section("Funding that ended in the last five years", [
        ...endedShown.map(grantLine),
        ...(ended.length > endedShown.length ? [`(${ended.length - endedShown.length} older awards not listed)`] : []),
      ]),
    );

  if (p.clinicalTrials.length) {
    const when = (t: (typeof p.clinicalTrials)[number]) => x.trial.get(t.protocolNumber)?.startDate ?? t.statusDate ?? "";
    const trials = [...p.clinicalTrials].sort(
      (a, b) => Number(b.isActive) - Number(a.isActive) || when(b).localeCompare(when(a)),
    );
    const lines = trials.slice(0, MAX_TRIALS).map((t) => {
      const more = x.trial.get(t.protocolNumber);
      const about = one(more?.summary ?? null) || sentences(t.briefSummary, 450);
      const kind = more?.sponsorClass === "industry" ? " (company)" : more?.sponsorClass === "academic" ? " (academic)" : "";
      const state = list([t.isActive ? "open" : "closed", more?.startDate && `started ${more.startDate.slice(0, 4)}`, t.phase?.replaceAll("PHASE", "phase ")], ", ");
      return `- ${list([one(t.title), state, `sponsor: ${t.principalSponsor || "not recorded"}${kind}`, t.conditions && `condition: ${one(t.conditions)}`], " | ")}${about ? `\n  ${about}` : ""}`;
    });
    if (trials.length > MAX_TRIALS) lines.push(`(${trials.length - MAX_TRIALS} older trials not listed)`);
    out.push(section("Clinical trials they lead at Weill Cornell", lines));
  }

  const methods = p.families
    .filter((f) => f.pubCount >= 2)
    .map((f) => f.familyLabel + (f.exemplarTools.length ? ` (${f.exemplarTools.slice(0, 3).join(", ")})` : ""));
  if (methods.length) out.push(section("Methods used in two or more papers", [methods.join(", ")]));

  // A preprint and its paper share a title: keep the one with a summary, else the newer.
  const newest = (a: RecordProfile["publications"][number], b: RecordProfile["publications"][number]) =>
    (b.year ?? 0) - (a.year ?? 0) || (b.dateAddedToEntrez?.getTime() ?? 0) - (a.dateAddedToEntrez?.getTime() ?? 0);
  const byTitle = new Map<string, RecordProfile["publications"][number]>();
  for (const q of [...p.publications].sort(newest)) {
    const key = one(q.title).toLowerCase().replace(/\W+/g, "");
    const had = byTitle.get(key);
    if (!had || (x.paperSummary.has(q.pmid) && !x.paperSummary.has(had.pmid))) byTitle.set(key, q);
  }
  const papers = [...byTitle.values()].sort(newest);
  const recentPapers = papers.slice(0, MAX_NEW_PAPERS);
  const led = papers
    .slice(MAX_NEW_PAPERS)
    .filter((q) => q.authorship.isFirst || q.authorship.isLast)
    .slice(0, MAX_LED_PAPERS);
  const paperLine = (q: (typeof papers)[number]) => {
    const role = q.authorship.isFirst ? " (first author)" : q.authorship.isLast ? " (last author)" : "";
    const about = one(x.paperSummary.get(q.pmid) ?? null);
    return `- ${q.year ?? "no year"}${role}: ${one(q.title)}${about ? ` [${about}]` : ""}`;
  };
  out.push(
    papers.length
      ? section(
          `Papers: the ${recentPapers.length} newest${led.length ? `, then the ${led.length} newest earlier ones as first or last author` : ""}, of ${papers.length}`,
          [...recentPapers, ...led].map(paperLine),
        )
      : section("Papers", ["None on file"]),
  );
  return out.join("\n\n");
}

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : [];

/** Null when the person has no public profile any more. The caller must switch on the profile
 *  sections the ETL task leaves off (see etl/grant-roster-read/index.ts). */
export async function loadPersonRecord(cwid: string): Promise<string | null> {
  const s = await db.read.scholar.findUnique({
    where: { cwid },
    select: { slug: true, professorialRank: true, popsSpecialties: true, popsExpertise: true },
  });
  const p = s && (await getScholarFullProfileBySlug(s.slug));
  if (!s || !p) return null;
  const [grants, trials, papers] = await Promise.all([
    db.read.grant.findMany({ where: { cwid }, select: { title: true, startDate: true, areaTextKey: true } }),
    db.read.clinicalTrial.findMany({
      where: { protocolNumber: { in: p.clinicalTrials.map((t) => t.protocolNumber) } },
      select: { protocolNumber: true, areaTextKey: true, startDate: true, sponsorClass: true },
    }),
    db.read.publication.findMany({
      where: { pmid: { in: p.publications.map((q) => q.pmid) }, synopsis: { not: null } },
      select: { pmid: true, synopsis: true },
    }),
  ]);
  const keys = [...grants, ...trials].flatMap((r) => r.areaTextKey ?? []);
  const summary = new Map(
    (
      await db.read.areaSignalText.findMany({
        where: { textKey: { in: keys } },
        select: { textKey: true, synopsis: true },
      })
    ).map((r) => [r.textKey, r.synopsis]),
  );
  const summaryOf = (key: string | null) => (key && summary.get(key)) || null;
  return personRecord(p, {
    professorialRank: s.professorialRank,
    specialties: strings(s.popsSpecialties),
    expertise: strings(s.popsExpertise),
    grantSummary: new Map(
      grants.flatMap((g) => {
        const about = summaryOf(g.areaTextKey);
        return about ? [[grantKey(g.title, g.startDate.toISOString().slice(0, 10)), about] as const] : [];
      }),
    ),
    trial: new Map(
      trials.map((t) => [
        t.protocolNumber,
        { summary: summaryOf(t.areaTextKey), startDate: t.startDate, sponsorClass: t.sponsorClass },
      ]),
    ),
    paperSummary: new Map(papers.flatMap((q) => (q.synopsis ? [[q.pmid, q.synopsis] as const] : []))),
  });
}
