/**
 * "Grants for me": the live grants where the AI marked one person a strong fit. All of them, at any
 * place in a grant's list. "Worth a look" is left out: in a blind test on 2026-12-29 only about
 * 3 in 10 were worth sending.
 *
 * 🔴 AI opinions about a named person. Only app/api/edit/grant-recs/matches may return them.
 */
import { EligibilitySchema } from "@/etl/grant-readings/reading";
import { getScholarFullProfileBySlug } from "@/lib/api/profile";
import { db } from "@/lib/db";
import { type Evidence, evidenceFor, shownMark } from "@/lib/grant-match/best-people";
import { closedToFaculty, openToAnyField, tooSenior, withNihCodes } from "@/lib/grant-match/eligibility";
import { liveGrantWhere } from "@/lib/grant-match/live-grants";

/** A grant this many people fit says little about any one of them, so it gets its own section.
 *  ponytail: a fixed count. On 2026-12-29 the five broad cancer calls had 69 or more, the next 45. */
const BROAD_AT = 60;
/** Center and training programs, which a few leaders apply for on behalf of the school. */
const PROGRAM = /\b(P30|UL1|K12|T\d\d)\b/;

export const isBroadCall = (strong: number, title: string, mechanism: string | null): boolean =>
  strong >= BROAD_AT || PROGRAM.test(`${title} ${mechanism ?? ""}`);

export type MyGrant = {
  opportunityId: string;
  title: string;
  sponsor: string;
  mechanism: string | null;
  status: string;
  /** YYYY-MM-DD, or null when it has none. */
  dueDate: string | null;
  awardCeiling: number | null;
  /** What it pays for, in a sentence. */
  about: string;
  /** Limits on who may apply; empty when none are stated. */
  who: string;
  broad: boolean;
  /** Their own work that shares words with the grant. */
  evidence: Evidence[];
};

export type MyGrants =
  /** No grant has been read against the faculty, or this person isn't on the list it reads. */
  | { state: "unread" }
  | { state: "read"; /** Some grants haven't been read yet. */ partial: boolean; grants: MyGrant[] };

export async function loadMyGrants(cwid: string, now = new Date()): Promise<MyGrants> {
  const [person, live] = await Promise.all([
    db.read.scholar.findFirst({
      where: { cwid, deletedAt: null, status: "active", roleCategory: "full_time_faculty" },
      select: {
        slug: true,
        primaryTitle: true,
        appointments: { select: { title: true, startDate: true, endDate: true } },
      },
    }),
    db.read.opportunity.findMany({
      where: liveGrantWhere(now),
      select: {
        opportunityId: true,
        title: true,
        sponsor: true,
        mechanism: true,
        status: true,
        dueDate: true,
        awardCeiling: true,
        reading: {
          select: { about: true, who: true, terms: true, anyField: true, eligibility: true, rosterHash: true },
        },
        matches: { where: { cwid }, select: { mark: true, closeMark: true } },
      },
    }),
  ]);
  if (!person || !live.some((g) => g.reading?.rosterHash)) return { state: "unread" };

  let partial = false;
  const mine = live.flatMap(({ reading, matches, ...g }) => {
    if (!reading) {
      partial = true;
      return [];
    }
    if (openToAnyField(reading.anyField, g.title)) return [];
    const eligibility = withNihCodes(EligibilitySchema.parse(reading.eligibility), g.title, g.mechanism);
    if (closedToFaculty(eligibility)) return [];
    if (!reading.rosterHash) {
      partial = true;
      return [];
    }
    if (!matches.some((m) => shownMark(m) === 3)) return [];
    if (tooSenior(eligibility, person.primaryTitle, person.appointments, now)) return [];
    return [{ g, reading }];
  });
  if (mine.length === 0) return { state: "read", partial, grants: [] };

  const [counts, profile] = await Promise.all([
    db.read.opportunityMatch.groupBy({
      by: ["opportunityId"],
      where: {
        opportunityId: { in: mine.map(({ g }) => g.opportunityId) },
        OR: [{ closeMark: 3 }, { closeMark: null, mark: 3 }],
      },
      _count: { _all: true },
    }),
    getScholarFullProfileBySlug(person.slug),
  ]);
  const strongCount = new Map(counts.map((c) => [c.opportunityId, c._count._all]));

  const grants = mine.map(({ g, reading }): MyGrant => {
    const text = [g.title, reading.about, ...(reading.terms as string[])].join(" ");
    return {
      ...g,
      dueDate: g.dueDate?.toISOString().slice(0, 10) ?? null,
      awardCeiling: g.awardCeiling === null ? null : Number(g.awardCeiling),
      about: reading.about,
      who: reading.who,
      broad: isBroadCall(strongCount.get(g.opportunityId) ?? 0, g.title, g.mechanism),
      evidence: profile ? evidenceFor(text, profile) : [],
    };
  });
  // Soonest first. A person's place among colleagues says nothing about which grant suits them best.
  const due = (g: MyGrant) => g.dueDate ?? "9999";
  grants.sort((a, b) => (due(a) < due(b) ? -1 : due(a) > due(b) ? 1 : a.title.localeCompare(b.title)));
  return { state: "read", partial, grants };
}
