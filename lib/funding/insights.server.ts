/**
 * Reads for the Funding Opportunities dashboard. 🔴 Named use and WCM's own limits: only the gated
 * page (`/edit/funding-insights`) may return any of it.
 */
import { EligibilitySchema } from "@/lib/grant-match/eligibility";
import { liveOpportunityWhere } from "@/lib/api/match-opportunities";
import { db } from "@/lib/db";
import { resolvePersonNames } from "@/lib/edit/person-names";
import {
  type FundingUse,
  type GrantState,
  type InsightGrant,
  weeksTo,
} from "@/lib/funding/insights";
import { loadFundingList } from "@/lib/funding/list";
import { shownMark } from "@/lib/grant-match/best-people";
import { closedToFaculty, openToAnyField, tooSenior, withNihCodes } from "@/lib/grant-match/eligibility";

const day = (d: Date | null): string | null => d?.toISOString().slice(0, 10) ?? null;
const nyDay = (d: Date): string => d.toLocaleDateString("en-CA", { timeZone: "America/New_York" });

type Reading = { eligibility: unknown; anyField: boolean; rosterHash: string | null };

/** The same order of checks as `loadGrantPeople`, which shows the people. */
export function stateOf(
  g: { prize: boolean; title: string; mechanism: string | null; reading: Reading | null },
  shown: number,
): GrantState {
  // Prizes are never read against people.
  if (g.prize) return "prize";
  const eligibility = EligibilitySchema.safeParse(g.reading?.eligibility);
  if (!g.reading || !eligibility.success) return "unread";
  if (closedToFaculty(withNihCodes(eligibility.data, g.title, g.mechanism))) return "closed";
  if (openToAnyField(g.reading.anyField, g.title)) return "any";
  if (g.reading.rosterHash === null) return "ready";
  return shown > 0 ? "matched" : "none";
}

/** Live grants, plus, for the pipeline tab, the closed ones first held in the weeks it charts. */
export async function loadInsightGrants(now: Date, pipeline: boolean): Promise<InsightGrant[]> {
  const since = new Date(weeksTo(nyDay(now))[0]);
  const [live, recent, extra, faculty, matches] = await Promise.all([
    loadFundingList(now, liveOpportunityWhere(now)),
    pipeline ? loadFundingList(now, { firstSeen: { gte: since } }) : [],
    db.read.opportunity.findMany({
      where: { isResearch: true, suppressedAt: null },
      select: {
        opportunityId: true,
        title: true,
        mechanism: true,
        openDate: true,
        firstSeen: true,
        reading: { select: { eligibility: true, anyField: true, rosterHash: true } },
      },
    }),
    db.read.scholar.findMany({
      where: { deletedAt: null, status: "active", roleCategory: "full_time_faculty" },
      select: {
        cwid: true,
        primaryTitle: true,
        appointments: { select: { title: true, startDate: true, endDate: true } },
      },
    }),
    db.read.opportunityMatch.findMany({
      select: { opportunityId: true, cwid: true, mark: true, closeMark: true },
    }),
  ]);

  // Only the people `loadGrantPeople` shows, so a count is the length of the list it opens.
  const person = new Map(faculty.map((p) => [p.cwid, p]));
  const rules = new Map(
    extra.flatMap((e) => {
      const parsed = EligibilitySchema.safeParse(e.reading?.eligibility);
      return parsed.success ? [[e.opportunityId, withNihCodes(parsed.data, e.title, e.mechanism)] as const] : [];
    }),
  );
  const shown = new Map<string, { all: number; strong: number }>();
  for (const m of matches) {
    const mark = shownMark(m);
    const p = person.get(m.cwid);
    const rule = rules.get(m.opportunityId);
    if (!mark || !p || !rule || tooSenior(rule, p.primaryTitle, p.appointments, now)) continue;
    const n = shown.get(m.opportunityId) ?? { all: 0, strong: 0 };
    n.all++;
    if (mark === 3) n.strong++;
    shown.set(m.opportunityId, n);
  }
  const more = new Map(extra.map((e) => [e.opportunityId, e]));
  const liveIds = new Set(live.map((g) => g.id));

  return [...live, ...recent.filter((g) => !liveIds.has(g.id))].flatMap((g) => {
    const e = more.get(g.id);
    if (!e) return [];
    const n = shown.get(g.id) ?? { all: 0, strong: 0 };
    return [
      {
        id: g.id,
        title: g.title,
        sponsor: g.sponsor,
        url: g.url,
        live: liveIds.has(g.id),
        forecast: g.status === "forecasted",
        allYear: g.status === "continuous",
        due: g.due,
        federal: g.federal,
        grantsGov: g.grantsGov,
        limited: g.limited,
        outsideMedicine: g.outsideMedicine,
        who: g.who,
        area: g.area,
        amount: g.amount,
        wcmLimit: g.wcmLimit,
        wcmDeadline: g.wcmDeadline,
        state: stateOf({ ...e, prize: g.prize }, n.all),
        strong: n.strong,
        seen: day(e.firstSeen),
        posted: g.grantsGov ? day(e.openDate) : null,
      },
    ];
  });
}

export const USE_DAYS = 90;

/** Who used Browse grants, busiest first. Null while nobody has. */
export async function loadFundingUse(now: Date): Promise<FundingUse | null> {
  const events = await db.read.fundingListEvent.findMany({
    where: { createdAt: { gte: new Date(now.getTime() - USE_DAYS * 86_400_000) } },
    select: { actorCwid: true, kind: true, opportunityId: true, createdAt: true },
    orderBy: { createdAt: "desc" },
  });
  if (events.length === 0) return null;
  const ids = [...new Set(events.flatMap((e) => (e.opportunityId ? [e.opportunityId] : [])))];
  const [names, grants] = await Promise.all([
    resolvePersonNames(events.map((e) => e.actorCwid)),
    db.read.opportunity.findMany({
      where: { opportunityId: { in: ids } },
      select: { opportunityId: true, title: true },
    }),
  ]);
  const titles = new Map(grants.map((g) => [g.opportunityId, g.title]));
  const people = new Map<string, FundingUse["people"][number]>();
  const used = new Map<string, FundingUse["grants"][number]>();
  for (const e of events) {
    const at = nyDay(e.createdAt);
    const name = names.get(e.actorCwid.toLowerCase()) ?? null;
    // Newest first, so the first event is the last visit.
    const p = people.get(e.actorCwid) ?? {
      cwid: e.actorCwid,
      name,
      visits: [],
      opened: [],
      funder: [],
      last: at,
    };
    people.set(e.actorCwid, p);
    if (e.kind === "view") p.visits.push({ label: "Visit", day: at });
    if (!e.opportunityId || (e.kind !== "open" && e.kind !== "funder")) continue;
    const list = e.kind === "open" ? "opened" : "funder";
    const title = titles.get(e.opportunityId) ?? "A grant no longer on our list";
    p[list].push({ label: title, day: at });
    const g = used.get(e.opportunityId) ?? { id: e.opportunityId, title, opened: [], funder: [] };
    used.set(e.opportunityId, g);
    g[list].push({ label: name ?? `Name not found (${e.actorCwid})`, day: at });
  }
  return {
    people: [...people.values()].sort((a, b) => b.visits.length - a.visits.length),
    grants: [...used.values()].sort((a, b) => b.opened.length - a.opened.length),
  };
}
