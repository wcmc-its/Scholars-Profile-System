/**
 * Reads for the unit view of Funding Opportunities. 🔴 AI opinions about named faculty: only
 * `/edit/funding-insights` and its routes may return any of it, and only about the viewer's own
 * people (`loadFundingScope`).
 */
import { type Eligibility, EligibilitySchema } from "@/lib/grant-match/eligibility";
import { db } from "@/lib/db";
import { resolvePersonNames } from "@/lib/edit/person-names";
import { type FundingListItem, loadFundingList } from "@/lib/funding/list";
import type { EmailGrant } from "@/lib/funding/unit-email";
import type { FundingScope } from "@/lib/funding/unit-scope";
import type { SentRow, UnitGrant, UnitMatch, UnitPerson, UnitView } from "@/lib/funding/unit-view";
import { shownMark } from "@/lib/grant-match/best-people";
import {
  type AppointmentFacts,
  closedToFaculty,
  MS_PER_YEAR,
  needsCheck,
  openToAnyField,
  timeLimit,
  tooSenior,
  withNihCodes,
} from "@/lib/grant-match/eligibility";
import { liveGrantWhere } from "@/lib/grant-match/live-grants";
import { isBroadCall } from "@/lib/grant-match/my-grants";
import { extractLastNameSort } from "@/lib/name-sort";

/** Only someone who already holds the award can apply, which no match can tell. */
const HOLDERS_ONLY =
  /\b(Competitive Revision|Administrative Supplement|Continuation or Revision|Award Extension Request)/i;

const PAID_RANK = /\b(?:(Assistant|Associate) )?Professor\b|\bInstructor\b/;
const UNPAID = /\b(Adjunct|Visiting|Voluntary|Courtesy)\b/i;

/** What to check about this person's career stage, or null. Training elsewhere isn't in our data,
 *  so a limit we can't settle is shown, not applied: `tooSenior` already took out the clear cases. */
export function stageNote(e: Eligibility, title: string, appointments: AppointmentFacts[], now: Date): string | null {
  const ranks = appointments.flatMap((a) => {
    const m = a.title.match(PAID_RANK);
    if (!m || UNPAID.test(a.title) || (a.endDate && a.endDate < now)) return [];
    const level = m[0] === "Professor" ? 3 : m[1] === "Associate" ? 2 : 1;
    return [{ level, name: m[0], start: a.startDate, since: a.startDate?.getUTCFullYear() }];
  });
  const top = ranks.sort((a, b) => b.level - a.level)[0];
  if (!top) return null;
  const rank = top.since ? `${top.name} since ${top.since}` : top.name;
  if (/\bmid-?\s?career|\bsenior\b/i.test(title) && !/\bearly\b/i.test(title))
    return top.level === 1 ? `${rank}: this call is for mid-career or senior investigators` : null;
  // "Full professors can't apply" alone doesn't make a call early-career: some are for associate professors.
  if (e.early === "yes" && e.senior === "no" && top.level >= 2 && !/\bassociate professor/i.test(e.window))
    return `${rank}: this call is for early-career investigators`;
  const limit = timeLimit(e.window);
  if (limit === "most") return `${rank}: check the time limit`;
  if (limit === null) return null;
  // A minimum. Full professors are past any. Training ends before a first professor's job, so enough
  // years since then settles it, and an associate professor has had about five, here or elsewhere.
  if (top.level === 3) return null;
  // Years in that rank, not since training.
  if (/\bassociate professor/i.test(e.window)) return `${rank}: check the time limit`;
  const starts = ranks.flatMap((r) => (r.name === "Instructor" || !r.start ? [] : [r.start.getTime()]));
  const years = starts.length > 0 ? (now.getTime() - Math.min(...starts)) / MS_PER_YEAR : 0;
  return Math.max(years, top.level === 2 ? 5 : 0) >= limit ? null : `${rank}: may be too early in their career, check the time limit`;
}

/** "… (R01 Clinical Trial Optional)" → the part in brackets, or the whole title. */
const version = (title: string) => title.match(/\(([^()]*)\)\s*$/)?.[1] ?? title;
const withoutVersion = (title: string) => title.replace(/\s*\([^()]*\)\s*$/, "").toLowerCase();

/** The part of a row that comes straight from the grant. */
const facts = (g: FundingListItem) => ({
  title: g.title,
  sponsor: g.sponsor,
  url: g.url,
  due: g.due,
  dueKind: g.dueKind,
  dueStep: g.dueStep,
  dueTime: g.dueTime,
  dueRequired: g.dueRequired,
  subject: g.subject,
  forecast: g.status === "forecasted",
  allYear: g.status === "continuous",
  amount: g.amount,
  wcmLimit: g.wcmLimit,
  wcmDeadline: g.wcmDeadline,
});

/** These grants as an email shows them, in the order asked. Shorter when we don't list one. */
export async function loadEmailGrants(ids: string[]): Promise<EmailGrant[]> {
  const where = { opportunityId: { in: ids } };
  const [list, readings] = await Promise.all([
    loadFundingList(new Date(), where),
    db.read.opportunity.findMany({ where, select: { opportunityId: true, reading: { select: { about: true, who: true } } } }),
  ]);
  const reading = new Map(readings.map((r) => [r.opportunityId, r.reading]));
  return ids.flatMap((id) => {
    const g = list.find((x) => x.id === id);
    return g ? [{ ...facts(g), about: reading.get(id)?.about ?? "", who: reading.get(id)?.who ?? "" }] : [];
  });
}

/** What was sent to these people. Grants no longer on our list keep their row. */
export async function loadSent(cwids: string[]): Promise<SentRow[]> {
  const rows = await db.read.fundingSent.findMany({ where: { cwid: { in: cwids } }, orderBy: { id: "desc" } });
  const [names, grants] = await Promise.all([
    resolvePersonNames(rows.map((r) => r.sentBy)),
    db.read.opportunity.findMany({
      where: { opportunityId: { in: [...new Set(rows.map((r) => r.opportunityId))] } },
      select: { opportunityId: true, title: true },
    }),
  ]);
  const titles = new Map(grants.map((g) => [g.opportunityId, g.title]));
  return rows.map((r) => ({
    id: String(r.id),
    opportunityId: r.opportunityId,
    title: titles.get(r.opportunityId) ?? "A grant no longer on our list",
    cwid: r.cwid,
    by: r.sentBy,
    byName: names.get(r.sentBy.toLowerCase()) ?? null,
    at: r.sentAt.toISOString(),
    emailed: r.messageId !== null,
  }));
}

export async function loadUnitView(scope: FundingScope, now = new Date()): Promise<UnitView> {
  const members = [...new Set(scope.flatMap((u) => u.cwids))];
  const [faculty, list, readings, matches] = await Promise.all([
    db.read.scholar.findMany({
      where: { cwid: { in: members }, deletedAt: null, status: "active", roleCategory: "full_time_faculty" },
      select: {
        cwid: true,
        slug: true,
        preferredName: true,
        primaryTitle: true,
        department: { select: { name: true } },
        division: { select: { name: true } },
        appointments: { select: { title: true, startDate: true, endDate: true } },
      },
    }),
    loadFundingList(now, liveGrantWhere(now)),
    db.read.opportunity.findMany({
      where: { ...liveGrantWhere(now), reading: { isNot: null } },
      select: {
        opportunityId: true,
        mechanism: true,
        reading: { select: { about: true, who: true, anyField: true, eligibility: true, rosterHash: true } },
      },
    }),
    db.read.opportunityMatch.findMany({
      where: { cwid: { in: members } },
      select: { opportunityId: true, cwid: true, mark: true, place: true, closeMark: true, closeWhy: true },
    }),
  ]);
  const person = new Map(faculty.map((p) => [p.cwid, p]));
  const reading = new Map(readings.map((r) => [r.opportunityId, r]));
  const byGrant = new Map<string, typeof matches>();
  for (const m of matches) {
    if (!person.has(m.cwid)) continue;
    byGrant.set(m.opportunityId, [...(byGrant.get(m.opportunityId) ?? []), m]);
  }

  let read = 0;
  let total = 0;
  type Row = { g: (typeof list)[number]; mechanism: string | null; about: string; who: string; check: boolean };
  const rows: (Row & { strong: UnitMatch[]; look: UnitMatch[] })[] = [];
  for (const g of list) {
    const r = reading.get(g.id);
    const parsed = EligibilitySchema.safeParse(r?.reading?.eligibility);
    if (!r?.reading || !parsed.success) continue;
    const e = withNihCodes(parsed.data, g.title, r.mechanism);
    if (closedToFaculty(e) || openToAnyField(r.reading.anyField, g.title)) continue;
    total++;
    if (r.reading.rosterHash === null) continue;
    read++;
    if (HOLDERS_ONLY.test(g.title)) continue;
    const strong: UnitMatch[] = [];
    const look: UnitMatch[] = [];
    for (const m of byGrant.get(g.id) ?? []) {
      const mark = shownMark(m);
      const p = person.get(m.cwid);
      if (!mark || !p || tooSenior(e, p.primaryTitle, p.appointments, now)) continue;
      (mark === 3 ? strong : look).push({
        cwid: m.cwid,
        opp: g.id,
        why: m.closeWhy,
        flag: mark === 3 ? stageNote(e, g.title, p.appointments, now) : null,
      });
    }
    if (strong.length + look.length === 0) continue;
    const { about, who } = r.reading;
    rows.push({ g, mechanism: r.mechanism, about, who, check: needsCheck(e, who), strong, look });
  }

  // How many people fit across the whole school, for "broad" only: never sent.
  const everywhere = await db.read.opportunityMatch.groupBy({
    by: ["opportunityId"],
    where: { opportunityId: { in: rows.map((r) => r.g.id) }, OR: [{ closeMark: 3 }, { closeMark: null, mark: 3 }] },
    _count: { _all: true },
  });
  const strongCount = new Map(everywhere.map((c) => [c.opportunityId, c._count._all]));

  // Best first within each block of people the AI compared, so the first names suit a grant better
  // than an alphabetical start does (blind check, 2027-01-01: 22 of 24 grants). Blocks tie, so it is
  // no ranking: the place is never sent to the page. People the search found have none and come last.
  const place = new Map(matches.map((m) => [`${m.opportunityId}|${m.cwid}`, m.place ?? 9999]));
  const placeOf = (m: UnitMatch) => place.get(`${m.opp}|${m.cwid}`)!;
  const byPlace = (a: UnitMatch, b: UnitMatch) =>
    placeOf(a) - placeOf(b) ||
    extractLastNameSort(person.get(a.cwid)!.preferredName).localeCompare(
      extractLastNameSort(person.get(b.cwid)!.preferredName),
    );
  // Versions of one call, with and without a clinical trial say, make one row.
  const calls = new Map<string, typeof rows>();
  for (const r of rows) {
    const key = `${r.g.sponsor}|${withoutVersion(r.g.title)}`;
    calls.set(key, [...(calls.get(key) ?? []), r]);
  }
  const soonest = (a: { due: string | null; title: string }, b: { due: string | null; title: string }) =>
    (a.due ?? "9999").localeCompare(b.due ?? "9999") || a.title.localeCompare(b.title);
  const grants = [...calls.values()]
    .map((versions): UnitGrant => {
      const [first, ...rest] = versions.sort((a, b) => soonest(a.g, b.g));
      const once = (found: UnitMatch[], not = new Set<string>()) => {
        const seen = new Set(not);
        return found.filter((m) => !seen.has(m.cwid) && seen.add(m.cwid)).sort(byPlace);
      };
      const strong = once(versions.flatMap((v) => v.strong));
      const { g } = first;
      return {
        id: g.id,
        ...facts(g),
        federal: g.federal,
        limited: g.limited,
        area: g.area,
        about: first.about,
        who: first.who,
        checkWho: first.check,
        broad: versions.some((v) => isBroadCall(strongCount.get(v.g.id) ?? 0, v.g.title, v.mechanism)),
        also: rest.map((v) => ({ label: version(v.g.title), due: v.g.due, url: v.g.url })),
        strong,
        look: once(versions.flatMap((v) => v.look), new Set(strong.map((m) => m.cwid))),
      };
    })
    .sort(soonest);

  const shown = new Set(grants.flatMap((g) => [...g.strong, ...g.look].map((m) => m.cwid)));
  // Someone who got a grant that has since closed is still named on the Sent tab.
  const sent = await loadSent([...person.keys()]);
  const inUnit = scope.map((u) => new Set(u.cwids));
  const people: Record<string, UnitPerson> = {};
  for (const cwid of new Set([...shown, ...sent.map((s) => s.cwid)])) {
    const p = person.get(cwid)!;
    people[cwid] = {
      name: p.preferredName,
      sort: extractLastNameSort(p.preferredName),
      slug: p.slug,
      title: p.primaryTitle,
      department: p.department?.name ?? null,
      division: p.division?.name ?? null,
      units: inUnit.flatMap((u, i) => (u.has(cwid) ? [i] : [])),
    };
  }
  return { units: scope.map((u) => u.name), people, grants, read, total, unmatched: shown.size < person.size, sent };
}
