/**
 * ORCID iDs page, look-up, the person card (`ORCID_LOOKUP_SEARCH`): search
 * ORCID for one scholar by name, read the best records, and rate each with a
 * FIRST LOOK. Server-only and read-only: nothing is written, to the database
 * or anywhere else ("Confirm", "Not this person" and "Send to the queue" on the
 * card are the queue's own `decide` route, which asks `loadFirstLookEvidence`
 * here for the first look it stores). `GET /api/edit/orcid-queue/lookup/person` reads this.
 *
 * SEARCH. For each name form held (full name, preferred name; the same pair
 * of words is asked once): family name AND a full given name, once with a
 * Cornell or WCM affiliation and once without. Hits are joined one per iD,
 * affiliated first, then those whose name agrees, and cut to
 * `ORCID_SEARCH_LIST_CAP`; the first `ORCID_SEARCH_READ_CAP` are read in full.
 *
 * FIRST LOOK. The weekly run's own pure rules (`etl/orcid-evidence/pure.ts`)
 * on what one request can reach: name agreement and the surname rule, a
 * verified email equal to the scholar's, a Cornell or WCM affiliation, the
 * scholar's degrees and outside appointments, and shared works by PMID and DOI
 * (each marked ReCiter-accepted or not, from `publication_author`). The band is
 * `bandOf` with the history term on and no byline papers, as the weekly run
 * has it in both environments. Of the three competitor rules only the second
 * is applied, and only among the records rated in one response: another record
 * sharing three or more of the scholar's papers (`firstLookRivals`; the card
 * applies it again when a record is read later). NOT checked: ReCiter Identity
 * institutions, the iD on bylines, scholars with the same surname, other
 * scholars the iD is a candidate for, title matches, and DOI-to-PMID
 * resolution (no call to NCBI). A record already ruled out for the scholar is
 * not rated, nor is one whose name shares nothing with theirs (`nameDisagrees`,
 * unless the pair is stored): the weekly run gives that one no row.
 *
 * SCOPE. The scholar must be in the queue's population and inside the viewer's
 * scope, else null (the route answers as for an unknown CWID). Who else an iD
 * is stored for is cut exactly as the iD look-up cuts it (`scopedCwids`, and
 * the queue's population for a unit administrator), and the rating never
 * depends on it, so a person outside the viewer's units shows nowhere.
 *
 * CACHE. Only what ORCID said is kept: the name search per CWID and the record
 * per iD, 10 minutes, 200 entries each. The evidence is computed per request
 * from the database, so no viewer's scope is ever served to another. Failed
 * calls are not kept.
 */
import { nameTokens } from "@/etl/nih-profile/resolver";
import { historyMatches, type HistoryInstitution } from "@/etl/orcid-evidence/institution-match";
import {
  bandOf,
  instMatchFacts,
  nameAgrees,
  nameDisagrees,
  recordAffiliations,
  recordFacts,
  recordFamilyName,
  surnameRule,
  verifiedEmailOf,
  type RecordFacts,
} from "@/etl/orcid-evidence/pure";
import { OrcidDeprecatedError, OrcidHttpError } from "@/etl/orcid-registry/orcid-api";
import {
  candidateNames,
  doiKey,
  fold,
  givenNamesAgree,
  INSTITUTIONS,
  pmidKey,
  sharedPapers,
} from "@/etl/orcid-registry/pure";

import {
  firstLookRivals,
  ORCID_FIRST_LOOK_RIVAL_SHARED,
  ORCID_SEARCH_LIST_CAP,
  ORCID_SEARCH_READ_CAP,
  type OrcidFirstLookOther,
  type OrcidPersonCard,
  type OrcidPersonCheck,
  type OrcidSearchRow,
} from "./orcid-lookup";
import { isOrcidConfirmedViewEnabled } from "./orcid-confirmed";
import { HOLDER_SELECT } from "./orcid-lookup.server";
import { BoundedCache, readOrcidRecord, searchOrcid } from "./orcid-public-api.server";
import { EMPTY_ORCID_QUEUE_FILTER } from "./orcid-queue";
import {
  inQueuePopulation,
  loadQueueState,
  OPEN_EVIDENCE,
  type OrcidFirstLookEvidence,
  type OrcidQueueScope,
  publishedName,
  QUEUE_SCHOLAR_WHERE,
  scopedCwids,
} from "./orcid-queue.server";
import { publicProfileSlug } from "@/lib/eligibility";

type Client = Parameters<typeof loadQueueState>[0];

export const ORCID_SEARCH_CACHE_TTL_MS = 10 * 60 * 1000;
export const ORCID_SEARCH_CACHE_MAX = 200;
/** Shared papers sent per record; `look.shared` is the full count. */
export const ORCID_SEARCH_SHARED_CAP = 100;
const INSTITUTIONS_SHOWN = 3;

type Hit = { orcid: string; name: string | null; institutions: string[]; affiliated: boolean };
type Search = { total: number; incomplete: boolean; hits: Hit[] };
type Outcome =
  | { status: "read"; facts: RecordFacts }
  | { status: "deprecated"; primary: string | null }
  | { status: "not_found" }
  | { status: "failed" };

const searchCache = new BoundedCache<Search>(ORCID_SEARCH_CACHE_MAX, ORCID_SEARCH_CACHE_TTL_MS);
const recordCache = new BoundedCache<Outcome>(ORCID_SEARCH_CACHE_MAX, ORCID_SEARCH_CACHE_TTL_MS);

/** Tests only. */
export function clearOrcidSearchCaches(): void {
  searchCache.clear();
  recordCache.clear();
}

type Named = { cwid: string; fullName: string; preferredName: string };

/**
 * The Solr queries for one scholar: per name form, the last word as family
 * name and the first full word before it as given name (an initial is not
 * searched), with and without the affiliation clause. A form with no full
 * given name is not searched. Affiliated queries first. Pure.
 */
export function nameSearchQueries(s: Pick<Named, "fullName" | "preferredName">): Array<{
  q: string;
  affiliated: boolean;
}> {
  const names = new Set<string>();
  for (const form of [s.fullName, s.preferredName]) {
    const tokens = [...nameTokens(fold(form ?? ""))];
    const family = tokens[tokens.length - 1];
    const given = tokens.slice(0, -1).find((t) => t.replace(/-/g, "").length >= 2);
    if (family && given) names.add(`family-name:"${family}" AND given-names:"${given}"`);
  }
  const affiliation = [
    'affiliation-org-name:"Cornell"',
    ...INSTITUTIONS.flatMap((i) => [
      `ror-org-id:"${i.ror}"`,
      ...(i.grid ? [`grid-org-id:${i.grid}`] : []),
    ]),
  ].join(" OR ");
  return [
    ...[...names].map((n) => ({ q: `${n} AND (${affiliation})`, affiliated: true })),
    ...[...names].map((n) => ({ q: n, affiliated: false })),
  ];
}

/** The name search, from the cache or from ORCID. null: every query failed.
 *  "no_name": no name form can be searched, so ORCID is not asked. */
async function searchFor(s: Named): Promise<Search | "no_name" | null> {
  const kept = searchCache.get(s.cwid);
  if (kept) return kept;
  const queries = nameSearchQueries(s);
  if (queries.length === 0) return "no_name";
  const answers = await Promise.allSettled(
    queries.map((x) => searchOrcid(x.q, ORCID_SEARCH_LIST_CAP)),
  );
  const ok = answers.flatMap((a, i) =>
    a.status === "fulfilled" ? [{ ...a.value, affiliated: queries[i]!.affiliated }] : [],
  );
  if (ok.length === 0) return null;
  const byId = new Map<string, Hit & { agrees: boolean; at: number }>();
  for (const a of ok) {
    for (const r of a.results) {
      const orcid = r["orcid-id"];
      if (!orcid || byId.has(orcid)) continue;
      const given = r["given-names"]?.trim() || null;
      const family = r["family-names"]?.trim() || null;
      byId.set(orcid, {
        orcid,
        name: r["credit-name"]?.trim() || [given, family].filter(Boolean).join(" ") || null,
        institutions: [...new Set((r["institution-name"] ?? []).filter(Boolean))].slice(
          0,
          INSTITUTIONS_SHOWN,
        ),
        affiliated: a.affiliated,
        agrees: nameAgrees({ names: candidateNames(r), given, family }, s),
        at: byId.size,
      });
    }
  }
  const hits = [...byId.values()]
    .sort(
      (a, b) =>
        Number(b.affiliated) - Number(a.affiliated) || Number(b.agrees) - Number(a.agrees) || a.at - b.at,
    )
    .slice(0, ORCID_SEARCH_LIST_CAP)
    .map(({ orcid, name, institutions, affiliated }) => ({ orcid, name, institutions, affiliated }));
  const search: Search = {
    // The widest search's count: a lower bound when two name forms were asked.
    total: Math.max(byId.size, ...ok.map((a) => a.numFound)),
    incomplete: ok.length < queries.length,
    hits,
  };
  if (!search.incomplete) searchCache.set(s.cwid, search);
  return search;
}

/** One record, from the cache or from ORCID. Never throws. */
async function recordFor(orcid: string): Promise<Outcome> {
  const kept = recordCache.get(orcid);
  if (kept) return kept;
  let out: Outcome;
  try {
    out = { status: "read", facts: recordFacts(orcid, await readOrcidRecord(orcid)) };
  } catch (err) {
    if (err instanceof OrcidDeprecatedError) out = { status: "deprecated", primary: err.primary };
    else if (err instanceof OrcidHttpError && (err.status === 404 || err.status === 409))
      out = { status: "not_found" };
    else return { status: "failed" };
  }
  recordCache.set(orcid, out);
  return out;
}

const SCHOLAR_SELECT = { ...HOLDER_SELECT, email: true } as const;

type Person = Named & {
  slug: string;
  email: string | null;
  orcid: string | null;
  primaryTitle: string | null;
  roleCategory: string | null;
  status: string | null;
  deletedAt: Date | null;
};

/** The scholar, when in the queue's population and inside `scope`; else null. */
async function personInScope(
  client: Client,
  scope: OrcidQueueScope,
  cwid: string,
): Promise<Person | null> {
  const [s] = (await client.scholar.findMany({
    where: { ...QUEUE_SCHOLAR_WHERE, cwid },
    select: SCHOLAR_SELECT,
  })) as Person[];
  if (!s) return null;
  const reach = await scopedCwids(client, scope, [cwid]);
  return !reach || reach.has(cwid) ? s : null;
}

type Stored = Map<string, Pick<OrcidSearchRow, "here" | "others" | "heldOutside">>;

/** What is stored about each iD: for this scholar, and for others in scope. */
async function storedFor(
  client: Client,
  scope: OrcidQueueScope,
  me: Person,
  ids: string[],
): Promise<Stored> {
  const out: Stored = new Map(ids.map((id) => [id, { here: null, others: [] }]));
  if (ids.length === 0) return out;
  const [holders, evidence, dismissals] = await Promise.all([
    client.scholar.findMany({ where: { orcid: { in: ids }, deletedAt: null }, select: HOLDER_SELECT }),
    client.orcidCandidateEvidence.findMany({
      where: { orcid: { in: ids }, ...OPEN_EVIDENCE },
      select: { cwid: true, orcid: true },
    }),
    client.orcidDismissal.findMany({
      where: { orcid: { in: ids } },
      select: { cwid: true, orcid: true },
    }),
  ]);
  const others = [...new Set([...evidence, ...dismissals].map((r) => r.cwid))];
  const [reach, st, scholars] = await Promise.all([
    scopedCwids(client, scope, [...new Set([...holders.map((h) => h.cwid), ...others])]),
    evidence.length === 0
      ? null
      : loadQueueState(client, scope, EMPTY_ORCID_QUEUE_FILTER, [
          ...new Set(evidence.map((e) => e.cwid)),
        ]),
    others.length === 0
      ? []
      : client.scholar.findMany({ where: { cwid: { in: others } }, select: HOLDER_SELECT }),
  ]);
  const scholarOf = new Map(scholars.map((s) => [s.cwid, s]));
  // As the iD look-up: a unit administrator is told only of people the tabs list.
  const shown = (s: (typeof holders)[number]) =>
    (!reach || reach.has(s.cwid)) && (scope.all || inQueuePopulation(s, EMPTY_ORCID_QUEUE_FILTER));
  const add = (orcid: string, s: (typeof holders)[number], how: OrcidFirstLookOther["how"]) => {
    const row = out.get(orcid);
    if (!row) return;
    if (s.cwid === me.cwid) row.here = row.here === "on_file" ? row.here : how;
    else if (!row.others.some((o) => o.cwid === s.cwid && o.how === how))
      row.others.push({
        cwid: s.cwid,
        name: publishedName(s, s.cwid),
        sub: s.primaryDepartment,
        how,
        ...(how === "candidate"
          ? { dest: "review" as const }
          : how === "on_file" &&
              isOrcidConfirmedViewEnabled() &&
              inQueuePopulation(s, EMPTY_ORCID_QUEUE_FILTER)
            ? { dest: "onfile" as const }
            : {}),
      });
  };
  for (const p of st?.open ?? []) {
    const s = scholarOf.get(p.cwid);
    if (s) add(p.orcid, s, "candidate");
  }
  for (const d of dismissals) {
    const s = scholarOf.get(d.cwid);
    if (s && !s.deletedAt && (s.cwid === me.cwid || shown(s))) add(d.orcid, s, "ruled_out");
  }
  for (const h of holders) {
    if (h.orcid && (h.cwid === me.cwid || shown(h))) add(h.orcid, h, "on_file");
    // On file for someone outside the units: said, never who.
    else if (h.orcid && reach && !reach.has(h.cwid)) out.get(h.orcid)!.heldOutside = true;
  }
  return out;
}

type Context = {
  history: HistoryInstitution[];
  /** doi:/pmid: key → the PMID of the scholar's paper that carries it. */
  works: Map<string, string>;
  confirmed: Set<string>;
};

/** The scholar's side of the comparison: degrees, outside appointments, papers. */
async function contextFor(client: Client, cwid: string): Promise<Context> {
  const c = client as unknown as {
    education: { findMany(a: unknown): Promise<Array<{ institution: string }>> };
    profileAppointment: { findMany(a: unknown): Promise<Array<{ organization: string }>> };
  };
  const [education, appointments, authored] = await Promise.all([
    c.education.findMany({ where: { cwid }, select: { institution: true } }),
    c.profileAppointment.findMany({
      where: { cwid, category: "EXTERNAL" },
      select: { organization: true },
    }),
    client.publicationAuthor.findMany({
      where: { cwid },
      select: { pmid: true, isConfirmed: true, publication: { select: { doi: true } } },
    }),
  ]);
  const history: HistoryInstitution[] = [];
  const add = (name: string | null, source: HistoryInstitution["source"]) => {
    const n = name?.trim();
    if (n && !history.some((x) => x.name === n && x.source === source)) history.push({ name: n, source });
  };
  for (const e of education) add(e.institution, "education");
  for (const a of appointments) add(a.organization, "appointment");
  const works = new Map<string, string>();
  const confirmed = new Set<string>();
  for (const a of authored) {
    works.set(pmidKey(a.pmid), a.pmid);
    if (a.publication?.doi) works.set(doiKey(a.publication.doi), a.pmid);
    if (a.isConfirmed) confirmed.add(a.pmid);
  }
  return { history, works, confirmed };
}

const span = (o: { start: number | null; end: number | null }) =>
  o.start || o.end ? `, ${o.start ?? ""}–${o.end ?? ""}` : "";

/** One row from what ORCID said (`out`) and what is stored. The shared papers
 *  carry PMIDs only; `withPaperDetail` fills them. */
function rowOf(
  me: Person,
  ctx: Context,
  hit: Hit,
  out: Outcome | null,
  stored: Pick<OrcidSearchRow, "here" | "others">,
): OrcidSearchRow {
  const base = { orcid: hit.orcid, affiliated: hit.affiliated, ...stored };
  if (!out || out.status !== "read")
    return {
      ...base,
      status: out?.status ?? "unread",
      ...(out?.status === "deprecated" ? { primary: out.primary } : {}),
      name: hit.name,
      institutions: hit.institutions,
      look: null,
      facts: null,
    };
  const f = out.facts;
  const email = verifiedEmailOf(f, me.email);
  const inst = instMatchFacts(f);
  const history = historyMatches(f.orgs, ctx.history);
  const rule = surnameRule(recordFamilyName(f), me);
  const givenAgrees = givenNamesAgree(f.names, me);
  const agrees = givenAgrees && rule !== null;
  const shared = [...sharedPapers(f.workIds, ctx.works)].sort((a, b) => Number(b) - Number(a));
  const band = (competitor: boolean) =>
    bandOf({
      emailVerified: email !== null,
      instMatch: inst.pairs.length > 0 || inst.email !== null,
      historyMatch: history.length > 0,
      shared: shared.length,
      competitor,
      nameAgrees: agrees,
    });
  // A coauthor's iD: the weekly run gives it no row, so it is not rated here.
  // A stored pair (on file, or an open candidate) is rated, as it is there.
  const differs = stored.here === null && nameDisagrees(f, me);
  return {
    ...base,
    status: "read",
    name: f.credit?.trim() || [f.given, f.family].filter(Boolean).join(" ") || null,
    institutions: [
      ...new Set(f.orgs.filter((o) => o.name?.trim()).map((o) => `${o.name!.trim()}${span(o)}`)),
    ].slice(0, INSTITUTIONS_SHOWN),
    look:
      stored.here === "ruled_out" || differs
        ? null
        : { band: band(false), contested: band(true), nameAgrees: agrees, shared: shared.length },
    ...(differs ? { nameDiffers: true as const } : {}),
    facts: {
      names: {
        credit: f.credit ?? null,
        given: f.given,
        family: f.family,
        other: f.otherNames ?? [],
        givenAgrees,
        surnameRule: rule,
      },
      email,
      institutionEmail: inst.email,
      institutions: [...inst.pairs, ...history],
      shared: shared.slice(0, ORCID_SEARCH_SHARED_CAP).map((pmid) => ({
        pmid,
        doi: null,
        title: null,
        year: null,
        journal: null,
        confirmed: ctx.confirmed.has(pmid),
      })),
      worksTotal: f.works.length,
    },
  };
}

/** Title, year, journal and DOI of every shared paper listed, in one read. */
async function withPaperDetail(client: Client, rows: OrcidSearchRow[]): Promise<OrcidSearchRow[]> {
  const pmids = [...new Set(rows.flatMap((r) => r.facts?.shared.map((p) => p.pmid) ?? []))];
  if (pmids.length === 0) return rows;
  const c = client as unknown as {
    publication: {
      findMany(a: unknown): Promise<
        Array<{ pmid: string; doi: string | null; title: string; year: number | null; journal: string | null }>
      >;
    };
  };
  const byPmid = new Map(
    (
      await c.publication.findMany({
        where: { pmid: { in: pmids } },
        select: { pmid: true, doi: true, title: true, year: true, journal: true },
      })
    ).map((p) => [p.pmid, p]),
  );
  return rows.map((r) =>
    r.facts
      ? {
          ...r,
          facts: {
            ...r.facts,
            shared: r.facts.shared.map((p) => {
              const d = byPmid.get(p.pmid);
              return d ? { ...p, doi: d.doi, title: d.title, year: d.year, journal: d.journal } : p;
            }),
          },
        }
      : r,
  );
}

/** Strongest first among the rated; the rest keep the search's order after them. */
const BAND_ORDER = ["email_verified", "strong", "shared_only", "moderate", "weak"];
const rank = (r: OrcidSearchRow, rivals: Set<string>) =>
  r.look
    ? BAND_ORDER.indexOf(rivals.has(r.orcid) ? r.look.contested : r.look.band)
    : r.status === "unread"
      ? BAND_ORDER.length + 1
      : BAND_ORDER.length;

/** The person card: the name search and a first look at the best records.
 *  null: no such scholar in the queue's population, or outside `scope`. */
export async function loadOrcidPersonCard(
  client: Client,
  scope: OrcidQueueScope,
  cwid: string,
): Promise<Omit<OrcidPersonCard, "canDecide"> | null> {
  const me = await personInScope(client, scope, cwid);
  if (!me) return null;
  const card = {
    cwid: me.cwid,
    onFile: me.orcid !== null,
    title: me.primaryTitle,
    slug: publicProfileSlug(me),
  };
  const search = await searchFor(me);
  if (!search) return { ...card, search: { state: "failed" } };
  if (search === "no_name") return { ...card, search: { state: "no_name" } };
  const ids = search.hits.map((h) => h.orcid);
  const [ctx, stored, outcomes] = await Promise.all([
    contextFor(client, cwid),
    storedFor(client, scope, me, ids),
    Promise.all(ids.slice(0, ORCID_SEARCH_READ_CAP).map(recordFor)),
  ]);
  const rows = search.hits.map((hit, i) => rowOf(me, ctx, hit, outcomes[i] ?? null, stored.get(hit.orcid)!));
  const rivals = firstLookRivals(rows);
  return {
    ...card,
    search: {
      state: "ok",
      total: search.total,
      incomplete: search.incomplete,
      rows: (await withPaperDetail(client, rows))
        .map((r, i) => ({ r, i }))
        .sort((a, b) => rank(a.r, rivals) - rank(b.r, rivals) || a.i - b.i)
        .map((x) => x.r),
    },
  };
}

/** One iD checked against the scholar: the same row the card lists. null as
 *  `loadOrcidPersonCard`. `orcid` is in the stored form (dashed, upper-case X). */
export async function loadOrcidPersonCheck(
  client: Client,
  scope: OrcidQueueScope,
  cwid: string,
  orcid: string,
): Promise<Omit<OrcidPersonCheck, "canDecide"> | null> {
  const me = await personInScope(client, scope, cwid);
  if (!me) return null;
  const [ctx, stored, out] = await Promise.all([
    contextFor(client, cwid),
    storedFor(client, scope, me, [orcid]),
    recordFor(orcid),
  ]);
  const hit: Hit = { orcid, name: null, institutions: [], affiliated: false };
  const [row] = await withPaperDetail(client, [rowOf(me, ctx, hit, out, stored.get(orcid)!)]);
  return { cwid: me.cwid, onFile: me.orcid !== null, row: row! };
}

/** Newest works on the record that are not the scholar's, as the weekly run samples them. */
const NEW_WORKS_SAMPLE = 5;

export type OrcidFirstLookRead =
  | { status: "read"; look: OrcidFirstLookEvidence }
  /** `failed`: ORCID did not answer. `name_differs`: the weekly run would give
   *  the pair no row (`nameDisagrees`), so there is nothing to queue. */
  | { status: "failed" | "deprecated" | "not_found" | "name_differs" };

/**
 * The first look "Send to the queue" stores, computed here from ORCID's own
 * record (the cache above, else a read): the browser's copy is never used.
 * `alongside`: other iDs on the card to test as rivals; each is read the same
 * way, and one that cannot be read, or whose name differs, is no rival. What is
 * stored for the pair is not read here: the write checks that on the writer.
 * null as `loadOrcidPersonCard`.
 */
export async function loadFirstLookEvidence(
  client: Client,
  scope: OrcidQueueScope,
  cwid: string,
  orcid: string,
  alongside: readonly string[] = [],
): Promise<OrcidFirstLookRead | null> {
  const me = await personInScope(client, scope, cwid);
  if (!me) return null;
  const ids = [orcid, ...new Set(alongside.filter((o) => o !== orcid))];
  const [ctx, outcomes] = await Promise.all([
    contextFor(client, cwid),
    Promise.all(ids.map(recordFor)),
  ]);
  const out = outcomes[0]!;
  if (out.status !== "read") return { status: out.status };
  const rated = ids.map((id, i) =>
    rowOf(me, ctx, { orcid: id, name: null, institutions: [], affiliated: false }, outcomes[i]!, {
      here: null,
      others: [],
    }),
  );
  const [row] = await withPaperDetail(client, [rated[0]!]);
  if (!row?.look || !row.facts) return { status: "name_differs" };
  const f = out.facts;
  const fresh = f.works.filter((w) => ![...w.ids].some((k) => ctx.works.has(k)));
  const { names, institutions } = row.facts;
  return {
    status: "read",
    look: {
      band: row.look.band,
      contested: row.look.contested,
      instMatch:
        institutions.some((p) => p.ours.source === "wcm") || row.facts.institutionEmail !== null,
      historyMatch: institutions.some((p) => p.ours.source !== "wcm"),
      emailVerified: row.facts.email !== null,
      nameAgrees: row.look.nameAgrees,
      shared: row.look.shared,
      worksTotal: f.works.length,
      newWorks: fresh.length,
      // ReCiter is not read here: each status is null, "not read".
      newWorksSample: [...fresh]
        .sort((a, b) => (b.year ?? 0) - (a.year ?? 0))
        .slice(0, NEW_WORKS_SAMPLE)
        .map(({ title, year, doi, pmid, source, url }) => ({
          title,
          year,
          doi,
          pmid,
          source,
          url,
          status: null,
        })),
      recordModifiedAt: f.modifiedAt,
      detail: {
        names: {
          orcid: {
            credit: names.credit,
            given: names.given,
            family: names.family,
            other: names.other,
          },
          givenAgrees: names.givenAgrees,
          surnameRule: names.surnameRule,
        },
        institutions,
        affiliations: recordAffiliations(f.orgs),
        institutionEmail: row.facts.institutionEmail,
        email: row.facts.email,
        shared: row.facts.shared.map(({ pmid, doi, title, year, journal }) => ({
          pmid,
          doi,
          title,
          year,
          journal,
        })),
        worksDropped: f.worksDropped ?? 0,
      },
      rivals: rated
        .slice(1)
        .filter((r) => r.look && r.look.shared >= ORCID_FIRST_LOOK_RIVAL_SHARED)
        .map((r) => ({ orcid: r.orcid, shared: r.look!.shared })),
    },
  };
}
