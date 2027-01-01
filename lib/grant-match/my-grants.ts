/**
 * "Grants for me": the live grants where the AI marked one person a strong fit and the closer read,
 * once it has run, didn't turn them down. All of them, at any place in a grant's list. "Worth a look" is left out: in a blind test on 2026-12-29 only about
 * 3 in 10 were worth sending.
 *
 * 🔴 AI opinions about a named person. Only app/api/edit/grant-recs/matches may return them.
 */
import { EligibilitySchema } from "@/lib/grant-match/eligibility";
import { getScholarFullProfileBySlug } from "@/lib/api/profile";
import { db } from "@/lib/db";
import { clean, dueKindOf, webUrl } from "@/lib/funding/list";
import { type Evidence, evidenceFor } from "@/lib/grant-match/best-people";
import { closedToFaculty, openToAnyField, tooSenior, withNihCodes } from "@/lib/grant-match/eligibility";
import { liveGrantWhere } from "@/lib/grant-match/live-grants";

/** A grant this many people fit says little about any one of them, so it gets its own section.
 *  ponytail: a fixed count with no natural gap around it. On 2026-12-30 two versions of one K24 call
 *  had 71 and 57, and the next call had 53. */
const BROAD_AT = 55;
/** Center, network and training programs, which a few leaders apply for on behalf of the school. */
const PROGRAM = /\b(P01|P20|P30|P41|P50|U54|UG1|UL1|UM1|K12|T\d\d)\b/;

/** Strong at first and not turned down by the closer read, which moves a thin record to "worth a
 *  look" but keeps it. Someone the people search found needs the closer read to call them strong. */
const shows = (m: { mark: number | null; closeMark: number | null }) =>
  m.closeMark === 3 || (m.mark === 3 && m.closeMark !== 0);

/** The unit view of Funding Opportunities uses it too. */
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
  /** What is due then: "letter of intent", "application" or "nomination", or "closing" for the day a
   *  federal listing closes. Null when not known. */
  dueDateKind: string | null;
  sourceUrl: string | null;
  awardCeiling: number | null;
  /** What it pays for, in a sentence. */
  about: string;
  /** Limits on who may apply; empty when none are stated. */
  who: string;
  /** The limit is on career stage, time since training or membership, which many people miss. */
  checkWho: boolean;
  /** Which of their work it would pay for. Null until the closer read has run. */
  why: string | null;
  /** The closer read found the right topic but few papers, grants or trials they lead in it. */
  stretch: boolean;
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
        source: true,
        mechanism: true,
        status: true,
        dueDate: true,
        dueDateKind: true,
        sourceUrl: true,
        awardCeiling: true,
        reading: {
          select: { about: true, who: true, terms: true, anyField: true, eligibility: true, rosterHash: true },
        },
        matches: { where: { cwid }, select: { mark: true, closeMark: true, closeWhy: true } },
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
    const match = matches.find(shows);
    if (!match) return [];
    if (tooSenior(eligibility, person.primaryTitle, person.appointments, now)) return [];
    return [{ g, reading, eligibility, match }];
  });
  if (mine.length === 0) return { state: "read", partial, grants: [] };

  const [counts, profile] = await Promise.all([
    db.read.opportunityMatch.groupBy({
      by: ["opportunityId"],
      where: {
        opportunityId: { in: mine.map(({ g }) => g.opportunityId) },
        // The first marks count too, so a grant doesn't change section as the closer read goes on.
        OR: [{ closeMark: 3 }, { mark: 3 }],
      },
      _count: { _all: true },
    }),
    getScholarFullProfileBySlug(person.slug),
  ]);
  const strongCount = new Map(counts.map((c) => [c.opportunityId, c._count._all]));

  const grants = mine.map(({ g, reading, eligibility, match }): MyGrant => {
    const text = [g.title, reading.about, ...(reading.terms as string[])].join(" ");
    return {
      opportunityId: g.opportunityId,
      title: clean(g.title),
      sponsor: clean(g.sponsor),
      mechanism: g.mechanism,
      status: g.status,
      dueDate: g.status === "continuous" ? null : (g.dueDate?.toISOString().slice(0, 10) ?? null),
      dueDateKind: dueKindOf(g),
      sourceUrl: webUrl(g.sourceUrl),
      // Below $1,000 it is a placeholder, not an award size.
      awardCeiling: g.awardCeiling !== null && g.awardCeiling >= 1000n ? Number(g.awardCeiling) : null,
      about: reading.about,
      who: reading.who,
      checkWho: Boolean(reading.who) && (Boolean(eligibility.window || eligibility.member) || eligibility.senior === "no"),
      why: match.closeWhy,
      stretch: match.closeMark === 2,
      broad: isBroadCall(strongCount.get(g.opportunityId) ?? 0, g.title, g.mechanism),
      evidence: profile ? evidenceFor(text, profile) : [],
    };
  });
  // Soonest first. A person's place among colleagues says nothing about which grant suits them best.
  const due = (g: MyGrant) => g.dueDate ?? "9999";
  grants.sort((a, b) => (due(a) < due(b) ? -1 : due(a) > due(b) ? 1 : a.title.localeCompare(b.title)));
  return { state: "read", partial, grants };
}
