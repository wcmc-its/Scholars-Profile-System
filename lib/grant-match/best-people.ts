/**
 * "Best people for a grant": the faculty the AI matched to one grant, for the officers' page.
 *
 * 🔴 AI opinions about named faculty. Only app/api/edit/grant-matcha/people may return them.
 */
import { EligibilitySchema } from "@/lib/grant-match/eligibility";
import { AREAS_SINCE, LEAD_ROLE, rankAreas } from "@/lib/grant-match/person-facts";
import { loadPublicationSuppressions } from "@/lib/api/manual-layer";
import { getScholarFullProfileBySlug, type ProfilePayload } from "@/lib/api/profile";
import { db } from "@/lib/db";
import { closedToFaculty, openToAnyField, tooSenior, withNihCodes } from "@/lib/grant-match/eligibility";
import { NEVER_DISPLAY_TYPES } from "@/lib/publication-types";
import { htmlToPlainText } from "@/lib/utils";

/** People in one evidence request. Each needs their whole profile, which is slow. */
export const EVIDENCE_PEOPLE = 5;
const AREAS_SHOWN = 3;
const EVIDENCE_SHOWN = 2;
const WORK_SHOWN = 3;

export type GrantPerson = {
  cwid: string;
  slug: string;
  name: string;
  title: string | null;
  department: string | null;
  areas: string[];
  /** 3 = strong fit, 2 = worth a look. */
  mark: 2 | 3;
  /** Set once their full record was read: why they fit, and a note such as "few papers". */
  why: string | null;
  note: string | null;
};

export type GrantPeople =
  /** Not read against the faculty yet. */
  | { state: "unread" }
  /** Takes work from nearly any field, so it is never matched by topic. */
  | { state: "anyField"; who: string }
  | { state: "closed"; why: string }
  | { state: "read"; who: string; people: GrantPerson[] };

export type Evidence = {
  kind: string;
  title: string;
  /** What to look it up by: "PMID 123", a grant number, an NCT number. */
  ref?: string;
  /** Its public record. Absent when it has none. */
  href?: string;
};

type Mark = { mark: number | null; closeMark: number | null };

/** What to show for a match, or null to leave it out: read and rejected (0), or found by the
 *  people search and not read yet (both null). The closer read overrides the first one. */
export function shownMark(m: Mark): 2 | 3 | null {
  const mark = m.closeMark ?? m.mark;
  return mark === 3 || mark === 2 ? mark : null;
}

/** Closer reads first, then by place. Places come from separate blocks of people, so this isn't
 *  a real ranking: never show a rank number. */
function byReadThenPlace(
  a: Mark & { place: number | null; cwid: string },
  b: Mark & { place: number | null; cwid: string },
): number {
  return (
    Number(b.closeMark !== null) - Number(a.closeMark !== null) ||
    (a.place ?? Infinity) - (b.place ?? Infinity) ||
    (a.cwid < b.cwid ? -1 : 1)
  );
}

/** Matches to show, for people who are still active full-time faculty and whom the call's
 *  career-stage rule doesn't shut out. */
async function shownMatches(opportunityId: string, cwids?: string[]) {
  const rows = await db.read.opportunityMatch.findMany({
    where: {
      opportunityId,
      ...(cwids ? { cwid: { in: cwids } } : {}),
      scholar: { deletedAt: null, status: "active", roleCategory: "full_time_faculty" },
    },
    select: {
      cwid: true,
      mark: true,
      place: true,
      closeMark: true,
      closeWhy: true,
      closeNote: true,
      opportunity: { select: { title: true, mechanism: true, reading: { select: { eligibility: true } } } },
      scholar: {
        select: {
          slug: true,
          preferredName: true,
          primaryTitle: true,
          primaryDepartment: true,
          appointments: { select: { title: true, startDate: true, endDate: true } },
        },
      },
    },
  });
  return rows.flatMap((r) => {
    const shown = shownMark(r);
    const { title, mechanism, reading } = r.opportunity;
    if (!shown || !reading) return [];
    const eligibility = withNihCodes(EligibilitySchema.parse(reading.eligibility), title, mechanism);
    if (tooSenior(eligibility, r.scholar.primaryTitle, r.scholar.appointments)) return [];
    return [{ ...r, shown }];
  });
}

/** Each person's strongest research areas, from papers that show on their profile. */
async function areasOf(cwids: string[]): Promise<Map<string, string[]>> {
  const topics = await db.read.publicationTopic.findMany({
    where: {
      cwid: { in: cwids },
      year: { gte: AREAS_SINCE },
      primarySubtopicId: { not: null },
      publication: { publicationType: { notIn: [...NEVER_DISPLAY_TYPES] } },
    },
    select: { cwid: true, pmid: true, primarySubtopicId: true, score: true, authorPosition: true },
  });
  const pmids = [...new Set(topics.map((t) => t.pmid))];
  const [authors, hidden, subtopics] = await Promise.all([
    db.read.publicationAuthor.findMany({
      where: { cwid: { in: cwids }, isConfirmed: true },
      select: { cwid: true, pmid: true },
    }),
    loadPublicationSuppressions(pmids, db.read),
    db.read.subtopic.findMany({ select: { id: true, label: true, displayName: true } }),
  ]);
  const confirmed = new Set(authors.map((a) => `${a.cwid}|${a.pmid}`));
  const name = new Map(subtopics.map((s) => [s.id, s.displayName || s.label]));
  const rows = new Map<string, Parameters<typeof rankAreas>[0]>(cwids.map((c) => [c, []]));
  for (const t of topics) {
    const area = name.get(t.primarySubtopicId ?? "");
    if (!area || !confirmed.has(`${t.cwid}|${t.pmid}`)) continue;
    if (hidden.darkPmids.has(t.pmid) || hidden.hiddenAuthorsByPmid.get(t.pmid)?.has(t.cwid)) continue;
    rows.get(t.cwid)?.push({ area, score: Number(t.score), authorPosition: t.authorPosition });
  }
  return new Map([...rows].map(([cwid, r]) => [cwid, rankAreas(r).slice(0, AREAS_SHOWN)]));
}

export async function loadGrantPeople(opportunityId: string): Promise<GrantPeople> {
  const grant = await db.read.opportunity.findUnique({
    where: { opportunityId },
    select: {
      title: true,
      mechanism: true,
      reading: { select: { who: true, anyField: true, eligibility: true, rosterHash: true } },
    },
  });
  const reading = grant?.reading;
  if (!reading) return { state: "unread" };
  // These two come before the roster check: such grants are never read against the roster.
  const closed = closedToFaculty(
    withNihCodes(EligibilitySchema.parse(reading.eligibility), grant.title, grant.mechanism),
  );
  if (closed) return { state: "closed", why: closed };
  if (openToAnyField(reading.anyField, grant.title)) return { state: "anyField", who: reading.who };
  // Not compared with today's text: Grants.gov reorders it nightly, which would hide the people.
  if (reading.rosterHash === null) return { state: "unread" };

  const matches = (await shownMatches(opportunityId)).sort(byReadThenPlace);
  const areas = matches.length ? await areasOf(matches.map((m) => m.cwid)) : new Map<string, string[]>();
  return {
    state: "read",
    who: reading.who,
    people: matches.map((m) => ({
      cwid: m.cwid,
      slug: m.scholar.slug,
      name: m.scholar.preferredName,
      title: m.scholar.primaryTitle,
      department: m.scholar.primaryDepartment,
      areas: areas.get(m.cwid) ?? [],
      mark: m.shown,
      why: m.closeWhy,
      note: m.closeNote,
    })),
  };
}

/** Seven letters, so that "depression" and "depressive" match. */
const stem = (word: string) => word.slice(0, 7);
/** Words too common in grants to show that two titles share a subject. Compared as stems, so a word
 *  of seven letters or more covers its other forms; a shorter one needs its plural listed too.
 *  Cancer words are here because every cancer grant has them: they put one old trial under them all. */
const COMMON = new Set(
  (
    "with from that this into their research study studies trial trials clinical health program award grant grants treatment disease disorders interventions using among between patients adults effects outcomes role effectiveness implementation system systems services access care test tests testing risk risks factors related prevention " +
    "cancer cancers tumor tumors tumour tumours oncology malignant neoplasm " +
    "phase phases investigate approach across based year years early develop identify improve experience foundation novel data analysis level levels"
  )
    .split(" ")
    .map(stem),
);
const words = (text: string) =>
  new Set((text.toLowerCase().match(/[a-z]{4,}|hiv/g) ?? []).map(stem).filter((w) => !COMMON.has(w)));

type Works = Pick<ProfilePayload, "grants" | "clinicalTrials" | "publications">;

function grantRef(g: Works["grants"][number]): Pick<Evidence, "ref" | "href"> {
  // `coreProjectNum` also reads CDC and HRSA numbers, so the institute says what is NIH.
  const ref = g.coreProjectNum && g.nihIc ? `NIH ${g.coreProjectNum}` : [g.funder, g.awardNumber].filter(Boolean).join(", ");
  return { ref: ref || undefined, href: g.applId ? `https://reporter.nih.gov/project-details/${g.applId}` : undefined };
}

function trialRef(t: Works["clinicalTrials"][number]): Pick<Evidence, "ref" | "href"> {
  if (t.nctNumber) return { ref: t.nctNumber, href: `https://clinicaltrials.gov/study/${encodeURIComponent(t.nctNumber)}` };
  return { ref: t.protocolNumber ? `Protocol ${t.protocolNumber}` : undefined };
}

/** A paper that isn't in PubMed has a made-up `pmid`, such as "OPENALEX:…". */
function paperRef(q: Works["publications"][number]): Pick<Evidence, "ref" | "href"> {
  if (/^\d+$/.test(q.pmid)) return { ref: `PMID ${q.pmid}`, href: `https://pubmed.ncbi.nlm.nih.gov/${q.pmid}/` };
  return q.doi ? { ref: `DOI ${q.doi}`, href: `https://doi.org/${encodeURIComponent(q.doi).replaceAll("%2F", "/")}` } : {};
}

/** The grants and trials they lead, then their papers. */
const ownWork = (p: Works, today: string): Evidence[] =>
  [
    ...p.grants
      .filter((g) => LEAD_ROLE.test(g.role))
      .map((g) => ({ kind: g.endDate >= today ? "Leads grant" : "Led grant", title: g.title, ...grantRef(g) })),
    ...p.clinicalTrials
      .filter((t) => t.role === "Principal Investigator")
      .map((t) => ({ kind: t.isActive ? "Leads trial" : "Led trial", title: t.title, ...trialRef(t) })),
    ...p.publications.map((q) => ({ kind: "Paper", title: q.title, ...paperRef(q) })),
  ].map(({ title, ...rest }) => ({ ...rest, title: htmlToPlainText(title, Infinity).replace(/\.$/, "") }));

/** Up to two of a person's own grants, trials and papers that share words with the grant: the
 *  best grant or trial they lead, then whatever shares the most. Paper titles are longer and share
 *  more words, so they would push out the work that says most. No AI. Empty means no word matched, not that they have nothing. */
export function evidenceFor(
  grantText: string,
  p: Works,
  today = new Date().toISOString().slice(0, 10),
): Evidence[] {
  const wanted = words(grantText);
  const items = ownWork(p, today)
    .map((i) => ({ ...i, shared: [...words(i.title)].filter((w) => wanted.has(w)).length }))
    .filter((i) => i.shared > 0)
    .sort((a, b) => b.shared - a.shared);
  const lead = items.findIndex((i) => i.kind !== "Paper");
  if (lead > 0) items.unshift(...items.splice(lead, 1));
  // A renewed grant, or a preprint and its paper, share a title.
  const seen = new Set<string>();
  return items
    .filter(({ title }) => {
      const key = title.toLowerCase().slice(0, 60);
      return !seen.has(key) && seen.add(key);
    })
    .slice(0, EVIDENCE_SHOWN)
    .map(({ kind, title, ref, href }) => ({ kind, title, ref, href }));
}

/** Words that say how work was done, not what it was on. Too common to tie a title to a reason. */
const METHOD = words("design matching model models modeling method methods learning large using first");

/** The work our written reason came from: for the grant's subject, then for each part of the reason,
 *  the title that shares the most with it. A title must share two words, or all a part has, so a
 *  part with nothing behind it shows nothing. No AI. */
export function workBehind(
  reason: string,
  subject: string | null,
  p: Works,
  today = new Date().toISOString().slice(0, 10),
): Evidence[] {
  const own = ownWork(p, today).filter((i) => !/^(correction|erratum|retraction|author correction)\b/i.test(i.title));
  const found: Evidence[] = [];
  for (const part of [subject ?? "", ...reason.split(/[,;]\s*(?:and\s+)?|\s+and\s+/)]) {
    const wanted = [...words(part)].filter((w) => !METHOD.has(w));
    const [best] = own
      .map((i) => ({ ...i, shared: wanted.filter((w) => words(i.title).has(w)).length }))
      .filter((i) => i.shared > 0 && i.shared >= Math.min(2, wanted.length))
      .sort((a, b) => b.shared - a.shared);
    if (best && !found.some((f) => f.title.toLowerCase() === best.title.toLowerCase()))
      found.push({ kind: best.kind, title: best.title, ref: best.ref, href: best.href });
  }
  return found.slice(0, WORK_SHOWN);
}

/** Evidence by CWID, only for people shown for this grant. It reads the public profile, so work
 *  a person hid stays hidden. `behindReason`: where we wrote a reason, the work it came from. */
export async function loadEvidence(
  opportunityId: string,
  cwids: string[],
  behindReason = false,
): Promise<Record<string, Evidence[]>> {
  const [grant, matches] = await Promise.all([
    db.read.opportunity.findUnique({
      where: { opportunityId },
      select: { title: true, subject: true, reading: { select: { about: true, terms: true } } },
    }),
    shownMatches(opportunityId, cwids),
  ]);
  if (!grant?.reading) return {};
  const text = [grant.title, grant.reading.about, ...(grant.reading.terms as string[])].join(" ");
  const found = await Promise.all(
    matches.map(async (m) => {
      const profile = await getScholarFullProfileBySlug(m.scholar.slug);
      if (!profile) return [m.cwid, []] as const;
      return [
        m.cwid,
        behindReason && m.closeWhy ? workBehind(m.closeWhy, grant.subject, profile) : evidenceFor(text, profile),
      ] as const;
    }),
  );
  return Object.fromEntries(found);
}
