/**
 * The translational record Matcha shows under the Industry purpose
 * (`MatchaTranslationalRecord`, `lib/edit/matcha-person-facts.ts`): what became of a person's
 * work. Loaded with the other per-person facts (`loadMatchaPersonFacts`), live, for the people
 * on screen.
 *
 * READ-ONLY, after ranking is done. Nothing here feeds `fusedScore`, the order, the fit label
 * or which candidates are returned.
 *
 * From the publications index, in ONE query: the person's papers that a patent cites and that
 * a trial cites, counted as PAPERS (a patent family citing two papers is two papers, never two
 * patents), each with the years of those papers and, only when `listPapers` is asked (the one
 * person whose details are open, never a whole run), the papers themselves. Twice: over the
 * whole career, and on topic (papers tagged under any of the search's MeSH descriptor UIs, the
 * definition `matcha-evidence-counts.ts` uses). No descriptor UIs: on topic is unknown.
 *
 * FAIL-SOFT. An index failure, or an index slower than `TRANSPORT_OPTS` allows, leaves both
 * absent (unknown, never zero) and does not fail or hold up the database facts.
 *
 * From the database, with the profile's hide switches and grant suppressions applied:
 * technologies on file, open industry-sponsored trials the person leads, industry agreements.
 *
 * Server-only.
 */
import { db } from "@/lib/db";
import { loadEntitySuppressions } from "@/lib/api/manual-layer";
import {
  CITED_PAPERS_LISTED,
  type MatchaCitedBy,
  type MatchaCitedKind,
  type MatchaCitedPapers,
  type MatchaCitedPaper,
  type MatchaDonorReach,
  type MatchaLedTrial,
  type MatchaNotablePaper,
  type MatchaPressClip,
  type MatchaPressRecord,
  type MatchaStageMix,
  type MatchaTranslationalRecord,
} from "@/lib/edit/matcha-person-facts";
import { PUBLICATIONS_INDEX, TRIALS_INDEX, searchClient } from "@/lib/search";
import type { TrialDoc } from "@/lib/search-trial-evidence";
import { TRIAL_STATUS_LABEL } from "@/components/search/trial-result-row";
import {
  authorityBadgeLabel,
  policyCitationBadgesOn,
  toPolicyRollup,
} from "@/lib/citations/policy-rollup";
import { trialCitationsModalOn } from "@/lib/citations/trials-patents";
import { rankForSelectedHighlights, type RankablePublication } from "@/lib/ranking";
import { TRANSLATIONAL_STAGES } from "@/lib/translational-stage";
import { phaseKey, phaseLabel } from "@/lib/edit/clinical-trials-report";

/** A trial is open when the institution has it open to accrual and ClinicalTrials.gov does not
 *  say it has ended. */
export const OPEN_TRIAL_STATUS = "OPEN TO ACCRUAL";
export const ENDED_CTGOV_STATUSES: readonly string[] = ["COMPLETED", "TERMINATED", "WITHDRAWN"];
/** A trial is industry-sponsored when its sponsor class is industry. */
export const INDUSTRY_SPONSOR_CLASS = "industry";
/** A grant row is an industry agreement when its InfoEd intake type is one of these. */
export const INDUSTRY_AGREEMENT_INTAKE_TYPES: readonly string[] = [
  "BioPharma",
  "Sponsored Research Agreement",
];
/** Leading a trial, as `person_clinical_trial.role` writes it. */
const TRIAL_LEAD_ROLE = "Principal Investigator";

/** Open to accrual here, and not ended on ClinicalTrials.gov. */
/** The trial columns a led-trial row shows beyond its title. */
const LED_TRIAL_DETAIL = {
  phase: true,
  principalSponsor: true,
  startDate: true,
  interventions: true,
  conditions: true,
} as const;

const PLACEBO = /placebo|sham|standard of care/i;

/** "Example Stent in Example Disease": the first intervention that is not a placebo or sham, and the
 *  first condition. Null when either is missing; the row then shows the registered title.
 *  `interventions` is '; '-joined "Type: Name", `conditions` '; '-joined. */
export function trialShortTitle(
  interventions: string | null,
  conditions: string | null,
): string | null {
  const drug = (interventions ?? "")
    .split(";")
    .map((x) => x.replace(/^[^:]*:\s*/, "").trim())
    .find((x) => x && !PLACEBO.test(x));
  const condition = (conditions ?? "").split(";")[0]?.trim();
  return drug && condition ? `${drug} in ${condition}` : null;
}

/** CT.gov's status enum, as words: "ACTIVE_NOT_RECRUITING" → "Active, not recruiting". */
function ctgovStatusText(s: string | null): string | null {
  if (!s) return null;
  const words = s.toLowerCase().replace(/_/g, " ");
  return (words.charAt(0).toUpperCase() + words.slice(1)).replace(
    /^Active not recruiting$/,
    "Active, not recruiting",
  );
}

function ledTrial(t: {
  title: string;
  nctNumber: string | null;
  ctgovStatus: string | null;
  phase: string | null;
  principalSponsor: string | null;
  startDate: string | null;
  interventions: string | null;
  conditions: string | null;
}): MatchaLedTrial {
  const year = Number(t.startDate?.slice(0, 4));
  return {
    title: t.title,
    nctNumber: t.nctNumber,
    shortTitle: trialShortTitle(t.interventions, t.conditions),
    // "Not applicable" and "Not reported" say nothing on a row.
    phase: /^\d|early/.test(phaseKey(t.phase)) ? phaseLabel(phaseKey(t.phase)) : null,
    // Every led trial here is open to accrual; CT.gov says which way.
    status: ctgovStatusText(t.ctgovStatus) ?? "Open to accrual",
    startYear: Number.isFinite(year) && year > 0 ? year : null,
    sponsor: t.principalSponsor?.trim() || null,
  };
}

export function isOpenTrial(t: { status: string | null; ctgovStatus: string | null }): boolean {
  return t.status === OPEN_TRIAL_STATUS && !ENDED_CTGOV_STATUSES.includes(t.ctgovStatus ?? "");
}

export function isOpenIndustryTrial(t: {
  status: string | null;
  ctgovStatus: string | null;
  sponsorClass: string | null;
}): boolean {
  return t.sponsorClass === INDUSTRY_SPONSOR_CLASS && isOpenTrial(t);
}

type SearchFn = (
  req: { index: string; body: object },
  opts: { requestTimeout: number; maxRetries: number },
) => Promise<unknown>;

// The facts route runs outside `runWithOsRoundTripCounter`, so the fail-fast wrapper in
// lib/search.ts does not apply and the client default is 30s, which would hold every Industry
// fact behind a slow index. Past this the cited papers are unknown.
export const TRANSPORT_OPTS = { requestTimeout: 5000, maxRetries: 0 } as const;

/** The publications-index count each kind of citation reads. */
const CITED_FIELD: Record<MatchaCitedKind, string> = {
  patents: "patentFamilyCount",
  trials: "trialCount",
  guidelines: "guidelineCount",
};
/** Industry reads patents and trials; Donor reads guidelines. */
export const INDUSTRY_CITED_KINDS: readonly MatchaCitedKind[] = ["patents", "trials"];
export const DONOR_CITED_KINDS: readonly MatchaCitedKind[] = ["guidelines"];

const cited = (field: string) => ({ range: { [field]: { gte: 1 } } });

/** One slice of a person's papers: how many, their first and last year, and (when
 *  `listPapers`) the papers. */
function slice(filter: object[], listPapers: boolean): object {
  return {
    filter: { bool: { filter } },
    aggs: {
      fromYear: { min: { field: "year" } },
      toYear: { max: { field: "year" } },
      ...(listPapers
        ? {
            papers: {
              top_hits: {
                size: CITED_PAPERS_LISTED,
                sort: [{ year: { order: "desc" } }],
                _source: ["pmid", "title", "year"],
              },
            },
          }
        : {}),
    },
  };
}

/** The one query: papers by any of `cwids` that a patent or a trial cites, bucketed by person
 *  (`include` pins the buckets to the pool), sliced by what cites them, over the whole career
 *  and, when `uis` is not empty, on topic. `listPapers` adds each slice's papers: up to four
 *  lists of `CITED_PAPERS_LISTED` titled papers per person, so only for a person or two. */
export function citedPapersQuery(
  cwids: readonly string[],
  uis: readonly string[],
  listPapers = false,
  kinds: readonly MatchaCitedKind[] = INDUSTRY_CITED_KINDS,
): { index: string; body: object } {
  const slices = kinds.map((k) => [k, CITED_FIELD[k]] as const);
  return {
    index: PUBLICATIONS_INDEX,
    body: {
      size: 0,
      query: {
        bool: {
          filter: [
            { terms: { wcmAuthorCwids: [...cwids] } },
            { bool: { should: slices.map(([, f]) => cited(f)), minimum_should_match: 1 } },
          ],
        },
      },
      aggs: {
        byCwid: {
          terms: { field: "wcmAuthorCwids", size: cwids.length, include: [...cwids] },
          aggs: Object.fromEntries(
            slices.flatMap(([name, field]) => [
              [name, slice([cited(field)], listPapers)],
              ...(uis.length > 0
                ? [
                    [
                      `${name}OnTopic`,
                      slice([cited(field), { terms: { meshDescriptorUi: [...uis] } }], listPapers),
                    ],
                  ]
                : []),
            ]),
          ),
        },
      },
    },
  };
}

type SliceAgg = {
  doc_count?: number;
  fromYear?: { value: number | null };
  toYear?: { value: number | null };
  papers?: {
    hits?: { hits?: { _source?: { pmid?: unknown; title?: unknown; year?: unknown } }[] };
  };
};

/** A slice as its papers, or undefined when it holds none (or none with a year: a count is
 *  never shown without the years of its papers). */
function citedPapers(s: SliceAgg | undefined, listPapers: boolean): MatchaCitedPapers | undefined {
  const count = s?.doc_count ?? 0;
  const from = s?.fromYear?.value;
  const to = s?.toYear?.value;
  if (count <= 0 || typeof from !== "number" || typeof to !== "number") return undefined;
  return {
    count,
    fromYear: Math.round(from),
    toYear: Math.round(to),
    ...(listPapers
      ? {
          papers: (s?.papers?.hits?.hits ?? []).flatMap((h) => {
            const src = h._source;
            if (src?.pmid == null) return [];
            return [
              {
                pmid: String(src.pmid),
                title: typeof src.title === "string" ? src.title : null,
                year: typeof src.year === "number" ? src.year : null,
              },
            ];
          }),
        }
      : {}),
  };
}

function citedBy(
  b: Record<string, SliceAgg | undefined>,
  suffix: string,
  listPapers: boolean,
  kinds: readonly MatchaCitedKind[],
): MatchaCitedBy {
  const out: MatchaCitedBy = {};
  for (const name of kinds) {
    const p = citedPapers(b[`${name}${suffix}`], listPapers);
    if (p) out[name] = p;
  }
  return out;
}

export type CitedPapersByCwid = Map<string, { career: MatchaCitedBy; onTopic?: MatchaCitedBy }>;

/** Per cwid with at least one cited paper, the whole-career slices and (when `uis` is not
 *  empty) the on-topic ones. Null when the query failed: unknown, not zero. */
export async function loadCitedPapers(
  cwids: readonly string[],
  uis: readonly string[],
  listPapers = false,
  search: SearchFn = (req, opts) => searchClient().search(req, opts),
  kinds: readonly MatchaCitedKind[] = INDUSTRY_CITED_KINDS,
): Promise<CitedPapersByCwid | null> {
  const out: CitedPapersByCwid = new Map();
  if (cwids.length === 0) return out;
  try {
    const resp = (await search(
      citedPapersQuery(cwids, uis, listPapers, kinds),
      TRANSPORT_OPTS,
    )) as {
      body?: {
        aggregations?: {
          byCwid?: { buckets?: ({ key: string } & Record<string, SliceAgg | undefined>)[] };
        };
      };
    };
    for (const b of resp.body?.aggregations?.byCwid?.buckets ?? []) {
      out.set(b.key, {
        career: citedBy(b, "", listPapers, kinds),
        ...(uis.length > 0 ? { onTopic: citedBy(b, "OnTopic", listPapers, kinds) } : {}),
      });
    }
    return out;
  } catch (err) {
    console.warn(
      `[matcha] translational record: cited papers unavailable: ${err instanceof Error ? err.message : String(err)}`,
    );
    return null;
  }
}

function pushTo<T>(map: Map<string, T[]>, cwid: string, item: T): void {
  const list = map.get(cwid);
  if (list) list.push(item);
  else map.set(cwid, [item]);
}

/** People who share one on-topic descriptor set, one group per distinct set. */
function groupByUis(
  ids: readonly string[],
  uisByCwid: ReadonlyMap<string, readonly string[]>,
): { uis: readonly string[]; cwids: string[] }[] {
  const groups = new Map<string, { uis: readonly string[]; cwids: string[] }>();
  for (const cwid of ids) {
    const uis = [...new Set(uisByCwid.get(cwid) ?? [])].sort();
    const key = uis.join(",");
    const g = groups.get(key) ?? { uis, cwids: [] };
    g.cwids.push(cwid);
    groups.set(key, g);
  }
  return [...groups.values()];
}

/** Cited papers for people whose on-topic sets differ: one query per distinct set. A cwid whose
 *  query failed is absent from `known` (unknown, not zero). */
async function loadCitedPapersPerPerson(
  ids: readonly string[],
  uisByCwid: ReadonlyMap<string, readonly string[]>,
  listPapers: boolean,
  kinds: readonly MatchaCitedKind[],
): Promise<{ papers: CitedPapersByCwid; known: Set<string> }> {
  const papers: CitedPapersByCwid = new Map();
  const known = new Set<string>();
  await Promise.all(
    groupByUis(ids, uisByCwid).map(async (g) => {
      const got = await loadCitedPapers(g.cwids, g.uis, listPapers, undefined, kinds);
      if (!got) return;
      for (const c of g.cwids) {
        known.add(c);
        const v = got.get(c);
        if (v) papers.set(c, v);
      }
    }),
  );
  return { papers, known };
}

/** The translational record of each of `cwids` (every one gets a record; an empty record shows
 *  nothing). `uisByCwid`: each person's own on-topic MeSH descriptor UIs (the concepts that
 *  person matched on, never the whole run's: one broad concept would make anyone's unrelated
 *  papers "on topic"); absent or empty = on topic unknown. `listPapers`: also the papers each
 *  count counts. */
export async function loadTranslationalRecords(
  cwids: readonly string[],
  uisByCwid: ReadonlyMap<string, readonly string[]> = new Map(),
  listPapers = false,
): Promise<Map<string, MatchaTranslationalRecord>> {
  const ids = [...new Set(cwids)];
  const client = db.read;
  const [{ papers, known }, technologies, trials, agreements, hidden] = await Promise.all([
    loadCitedPapersPerPerson(ids, uisByCwid, listPapers, INDUSTRY_CITED_KINDS),
    client.scholarTechnology.findMany({
      where: { cwid: { in: ids } },
      select: { cwid: true, title: true, url: true, patentStatus: true },
      orderBy: { title: "asc" },
    }),
    client.personClinicalTrial.findMany({
      where: {
        cwid: { in: ids },
        role: TRIAL_LEAD_ROLE,
        trial: { sponsorClass: INDUSTRY_SPONSOR_CLASS, status: OPEN_TRIAL_STATUS },
      },
      select: {
        cwid: true,
        protocolNumber: true,
        trial: {
          select: {
            title: true,
            nctNumber: true,
            status: true,
            ctgovStatus: true,
            sponsorClass: true,
            ...LED_TRIAL_DETAIL,
          },
        },
      },
      orderBy: { protocolNumber: "asc" },
    }),
    client.grant.findMany({
      where: { cwid: { in: ids }, intakeType: { in: [...INDUSTRY_AGREEMENT_INTAKE_TYPES] } },
      select: {
        cwid: true,
        externalId: true,
        title: true,
        funder: true,
        role: true,
        startDate: true,
        endDate: true,
      },
      orderBy: [{ endDate: "desc" }, { title: "asc" }],
    }),
    // A section the scholar hid on the profile is not shown here either.
    client.fieldOverride.findMany({
      where: {
        entityType: "scholar",
        entityId: { in: ids },
        fieldName: { in: ["hideTechnologies", "hideClinicalTrials", "hideFunding"] },
        value: "true",
      },
      select: { entityId: true, fieldName: true },
    }),
  ]);
  // A suppressed grant is a curator's "not this person's".
  const suppressedGrants = await loadEntitySuppressions(
    "grant",
    agreements.map((g) => g.externalId),
    client,
  );
  const hides = new Set(hidden.map((h) => `${h.fieldName}|${h.entityId}`));

  const techBy = new Map<string, MatchaTranslationalRecord["technologies"]>();
  for (const t of technologies) {
    if (hides.has(`hideTechnologies|${t.cwid}`)) continue;
    pushTo(techBy, t.cwid, { title: t.title, url: t.url, patentStatus: t.patentStatus });
  }
  // One registered trial can sit on more than one institutional protocol: list it once.
  const trialsBy = new Map<string, MatchaTranslationalRecord["industryTrials"]>();
  const seenTrials = new Set<string>();
  for (const t of trials) {
    if (hides.has(`hideClinicalTrials|${t.cwid}`) || !isOpenIndustryTrial(t.trial)) continue;
    const key = `${t.cwid}|${t.trial.nctNumber ?? t.protocolNumber}`;
    if (seenTrials.has(key)) continue;
    seenTrials.add(key);
    pushTo(trialsBy, t.cwid, ledTrial(t.trial));
  }
  const agreementsBy = new Map<string, MatchaTranslationalRecord["industryAgreements"]>();
  for (const g of agreements) {
    if (hides.has(`hideFunding|${g.cwid}`) || suppressedGrants.has(g.externalId)) continue;
    pushTo(agreementsBy, g.cwid, {
      title: g.title,
      funder: g.funder,
      role: g.role,
      startYear: g.startDate.getUTCFullYear(),
      endYear: g.endDate.getUTCFullYear(),
    });
  }

  const out = new Map<string, MatchaTranslationalRecord>();
  for (const cwid of ids) {
    const mine = papers.get(cwid);
    out.set(cwid, {
      // Known and empty (`{}`) when the index answered and the person has none.
      ...(known.has(cwid)
        ? {
            career: mine?.career ?? {},
            ...((uisByCwid.get(cwid)?.length ?? 0) > 0 ? { onTopic: mine?.onTopic ?? {} } : {}),
          }
        : {}),
      technologies: techBy.get(cwid) ?? [],
      industryTrials: trialsBy.get(cwid) ?? [],
      industryAgreements: agreementsBy.get(cwid) ?? [],
    });
  }
  return out;
}

/** The first month a completed trial still counts on the topic: five years back. */
export function topicTrialsSinceMonth(now: Date = new Date()): string {
  return `${now.getFullYear() - 5}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

type TopicTrialHit = Pick<
  TrialDoc,
  | "trialId"
  | "nctNumber"
  | "title"
  | "piCwids"
  | "meshDescriptorUi"
  | "statusKey"
  | "phase"
  | "startYear"
  | "principalSponsor"
>;

const TOPIC_TRIALS_PAGE = 1000;

/** Trials any of `cwids` lead, tagged under any of `uis`: open, or completed (not terminated)
 *  since `sinceMonth`. */
export function topicTrialsQuery(
  cwids: readonly string[],
  uis: readonly string[],
  sinceMonth: string,
): { index: string; body: object } {
  return {
    index: TRIALS_INDEX,
    body: {
      // One page; a page that does not hold every hit reads as unknown (`loadTopicTrials`).
      size: TOPIC_TRIALS_PAGE,
      track_total_hits: true,
      _source: [
        "trialId",
        "nctNumber",
        "title",
        "piCwids",
        "meshDescriptorUi",
        "statusKey",
        "phase",
        "startYear",
        "principalSponsor",
      ],
      query: {
        bool: {
          filter: [
            { terms: { piCwids: [...cwids] } },
            { terms: { meshDescriptorUi: [...uis] } },
            {
              bool: {
                should: [
                  { term: { statusBucket: "active" } },
                  {
                    bool: {
                      filter: [
                        { term: { statusKey: "completed" } },
                        { range: { endDate: { gte: sinceMonth } } },
                      ],
                    },
                  },
                ],
                minimum_should_match: 1,
              },
            },
          ],
        },
      },
      // Recruiting first, then newest.
      sort: [{ statusRank: "asc" }, { startYear: { order: "desc", missing: "_last" } }],
    },
  };
}

/** Each person's trials on the search's topic (under their OWN on-topic descriptors, as for the
 *  cited papers), open or completed in the last five years. Only people whose topic is known get
 *  an entry; a scholar who hides Clinical research gets none (read live: the index is rebuilt
 *  nightly). Null when the index could not be read in full (unknown, not none). */
export async function loadTopicTrials(
  cwids: readonly string[],
  uisByCwid: ReadonlyMap<string, readonly string[]>,
  search: SearchFn = (req, opts) => searchClient().search(req, opts),
  now: Date = new Date(),
): Promise<Map<string, MatchaLedTrial[]> | null> {
  const withTopic = [...new Set(cwids)].filter((c) => (uisByCwid.get(c)?.length ?? 0) > 0);
  if (withTopic.length === 0) return new Map();
  const hidden = new Set(
    (
      await db.read.fieldOverride.findMany({
        where: {
          entityType: "scholar",
          entityId: { in: withTopic },
          fieldName: "hideClinicalTrials",
          value: "true",
        },
        select: { entityId: true },
      })
    ).map((h) => h.entityId),
  );
  const known = withTopic.filter((c) => !hidden.has(c));
  const out = new Map<string, MatchaLedTrial[]>(known.map((c) => [c, []]));
  if (known.length === 0) return out;
  const union = [...new Set(known.flatMap((c) => uisByCwid.get(c) ?? []))];
  try {
    const resp = (await search(
      topicTrialsQuery(known, union, topicTrialsSinceMonth(now)),
      TRANSPORT_OPTS,
    )) as {
      body?: {
        hits?: { total?: { value?: number }; hits?: { _source: TopicTrialHit }[] };
      };
    };
    // A cut page would read a person's missing trials as none.
    if ((resp.body?.hits?.total?.value ?? 0) > TOPIC_TRIALS_PAGE) {
      console.warn(`[matcha] trials on topic: more than ${TOPIC_TRIALS_PAGE} hits, left unknown`);
      return null;
    }
    const seen = new Set<string>();
    for (const { _source: t } of resp.body?.hits?.hits ?? []) {
      const tags = new Set(t.meshDescriptorUi ?? []);
      for (const cwid of t.piCwids ?? []) {
        const mine = out.get(cwid);
        if (!mine || !(uisByCwid.get(cwid) ?? []).some((ui) => tags.has(ui))) continue;
        const key = `${cwid}|${t.nctNumber ?? t.trialId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const phase = phaseKey(t.phase);
        mine.push({
          title: t.title,
          nctNumber: t.nctNumber,
          phase: /^\d|early/.test(phase) ? phaseLabel(phase) : null,
          status: TRIAL_STATUS_LABEL[t.statusKey] ?? null,
          startYear: t.startYear ?? null,
          sponsor: t.principalSponsor?.trim() || null,
        });
      }
    }
    return out;
  } catch (err) {
    console.warn(
      `[matcha] trials on topic unavailable: ${err instanceof Error ? err.message : String(err)}`,
    );
    return null;
  }
}

/** The clips the profile shows: published, kept on the profile, lead copies with an outlet. */
// ponytail: reads every published clip of the pool and keeps the newest per person; clip history
// starts Sep 2026, so it is small. Move to a per-person window query if it grows past a few thousand.
const CLIP_WHERE = {
  outlet: { not: null },
  status: "published",
  showOnProfile: true,
  duplicateOf: null,
} as const;

/** Donor's reach record for each of `cwids`: open trials they lead (any sponsor), papers cited in
 *  guidelines (on topic under each person's own descriptors, as for Industry), and their newest
 *  published press clip. A section the scholar hid on the profile (trials, news) is not shown. */
export async function loadDonorReach(
  cwids: readonly string[],
  uisByCwid: ReadonlyMap<string, readonly string[]> = new Map(),
  listPapers = false,
): Promise<Map<string, MatchaDonorReach>> {
  const ids = [...new Set(cwids)];
  const client = db.read;
  const [{ papers, known }, trials, clips, hidden] = await Promise.all([
    loadCitedPapersPerPerson(ids, uisByCwid, listPapers, DONOR_CITED_KINDS),
    client.personClinicalTrial.findMany({
      where: { cwid: { in: ids }, role: TRIAL_LEAD_ROLE, trial: { status: OPEN_TRIAL_STATUS } },
      select: {
        cwid: true,
        protocolNumber: true,
        trial: {
          select: {
            title: true,
            nctNumber: true,
            status: true,
            ctgovStatus: true,
            ...LED_TRIAL_DETAIL,
          },
        },
      },
      orderBy: { protocolNumber: "asc" },
    }),
    client.newsMention.findMany({
      where: { cwid: { in: ids }, ...CLIP_WHERE },
      select: { cwid: true, title: true, url: true, outlet: true, publishedAt: true },
      // MySQL sorts null dates last under desc.
      orderBy: [{ publishedAt: "desc" }, { createdAt: "desc" }],
    }),
    client.fieldOverride.findMany({
      where: {
        entityType: "scholar",
        entityId: { in: ids },
        fieldName: { in: ["hideClinicalTrials", "hideNews"] },
        value: "true",
      },
      select: { entityId: true, fieldName: true },
    }),
  ]);
  const hides = new Set(hidden.map((h) => `${h.fieldName}|${h.entityId}`));
  const trialsBy = new Map<string, MatchaDonorReach["openTrials"]>();
  const seen = new Set<string>();
  for (const t of trials) {
    if (hides.has(`hideClinicalTrials|${t.cwid}`) || !isOpenTrial(t.trial)) continue;
    const key = `${t.cwid}|${t.trial.nctNumber ?? t.protocolNumber}`;
    if (seen.has(key)) continue;
    seen.add(key);
    pushTo(trialsBy, t.cwid, ledTrial(t.trial));
  }
  const clipBy = new Map<string, NonNullable<MatchaDonorReach["recentClip"]>>();
  for (const c of clips) {
    if (clipBy.has(c.cwid) || hides.has(`hideNews|${c.cwid}`) || !c.outlet) continue;
    clipBy.set(c.cwid, {
      title: c.title,
      url: c.url,
      outlet: c.outlet,
      year: c.publishedAt ? c.publishedAt.getUTCFullYear() : null,
    });
  }
  const out = new Map<string, MatchaDonorReach>();
  for (const cwid of ids) {
    const mine = papers.get(cwid);
    out.set(cwid, {
      ...(known.has(cwid)
        ? {
            career: mine?.career ?? {},
            ...((uisByCwid.get(cwid)?.length ?? 0) > 0 ? { onTopic: mine?.onTopic ?? {} } : {}),
          }
        : {}),
      openTrials: trialsBy.get(cwid) ?? [],
      recentClip: clipBy.get(cwid) ?? null,
    });
  }
  return out;
}

/** The one query for the stage mix of each of `cwids`: their papers, bucketed by person, then by
 *  displayed stage (`translationalStage` holds only the four shown stages). */
export function stageMixQuery(cwids: readonly string[]): { index: string; body: object } {
  return {
    index: PUBLICATIONS_INDEX,
    body: {
      size: 0,
      query: { bool: { filter: [{ terms: { wcmAuthorCwids: [...cwids] } }] } },
      aggs: {
        byCwid: {
          terms: { field: "wcmAuthorCwids", size: cwids.length, include: [...cwids] },
          aggs: {
            stages: { terms: { field: "translationalStage", size: TRANSLATIONAL_STAGES.length } },
          },
        },
      },
    },
  };
}

/** General's stage mix per cwid, over the whole career. A person with no papers in the index has
 *  a zero mix (shows nothing). Null when the query failed: unknown. Fail-soft, like the counts. */
export async function loadStageMix(
  cwids: readonly string[],
  search: SearchFn = (req, opts) => searchClient().search(req, opts),
): Promise<Map<string, MatchaStageMix> | null> {
  const ids = [...new Set(cwids)];
  const out = new Map<string, MatchaStageMix>();
  if (ids.length === 0) return out;
  try {
    const resp = (await search(stageMixQuery(ids), TRANSPORT_OPTS)) as {
      body?: {
        aggregations?: {
          byCwid?: {
            buckets?: {
              key: string;
              doc_count?: number;
              stages?: { buckets?: { key: string; doc_count?: number }[] };
            }[];
          };
        };
      };
    };
    for (const cwid of ids) out.set(cwid, { papers: 0, staged: 0, byStage: {} });
    for (const b of resp.body?.aggregations?.byCwid?.buckets ?? []) {
      const byStage: MatchaStageMix["byStage"] = {};
      let staged = 0;
      for (const s of b.stages?.buckets ?? []) {
        const stage = TRANSLATIONAL_STAGES.find((t) => t === s.key);
        if (!stage || !s.doc_count) continue;
        byStage[stage] = s.doc_count;
        staged += s.doc_count;
      }
      out.set(b.key, { papers: b.doc_count ?? 0, staged, byStage });
    }
    return out;
  } catch (err) {
    console.warn(
      `[matcha] stage mix unavailable: ${err instanceof Error ? err.message : String(err)}`,
    );
    return null;
  }
}

/** Press reads guidelines only. */
export const PRESS_CITED_KINDS: readonly MatchaCitedKind[] = ["guidelines"];

/** The one query for the newest on-topic paper of each of `cwids` (all sharing `uis`, which is
 *  never empty): their papers tagged under any of `uis`, bucketed by person, newest first. */
export function newestOnTopicQuery(
  cwids: readonly string[],
  uis: readonly string[],
): { index: string; body: object } {
  return {
    index: PUBLICATIONS_INDEX,
    body: {
      size: 0,
      query: {
        bool: {
          filter: [
            { terms: { wcmAuthorCwids: [...cwids] } },
            { terms: { meshDescriptorUi: [...uis] } },
          ],
        },
      },
      aggs: {
        byCwid: {
          terms: { field: "wcmAuthorCwids", size: cwids.length, include: [...cwids] },
          aggs: {
            newest: {
              top_hits: {
                size: 1,
                sort: [{ year: { order: "desc" } }],
                _source: ["pmid", "title", "year"],
              },
            },
          },
        },
      },
    },
  };
}

/** The newest on-topic paper per cwid, over people grouped by their own descriptors. People with
 *  none, and any group whose query failed, are absent (unknown). Fail-soft, like the counts. */
export async function loadNewestOnTopicPapers(
  ids: readonly string[],
  uisByCwid: ReadonlyMap<string, readonly string[]>,
  search: SearchFn = (req, opts) => searchClient().search(req, opts),
): Promise<Map<string, MatchaCitedPaper>> {
  const out = new Map<string, MatchaCitedPaper>();
  await Promise.all(
    groupByUis(ids, uisByCwid)
      .filter((g) => g.uis.length > 0)
      .map(async (g) => {
        try {
          const resp = (await search(newestOnTopicQuery(g.cwids, g.uis), TRANSPORT_OPTS)) as {
            body?: {
              aggregations?: {
                byCwid?: {
                  buckets?: {
                    key: string;
                    newest?: SliceAgg["papers"];
                  }[];
                };
              };
            };
          };
          for (const b of resp.body?.aggregations?.byCwid?.buckets ?? []) {
            const src = b.newest?.hits?.hits?.[0]?._source;
            if (src?.pmid == null) continue;
            out.set(b.key, {
              pmid: String(src.pmid),
              title: typeof src.title === "string" ? src.title : null,
              year: typeof src.year === "number" ? src.year : null,
            });
          }
        } catch (err) {
          console.warn(
            `[matcha] press record: newest on-topic paper unavailable: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }),
  );
  return out;
}

/** Press comment's record for each of `cwids`: the newest on-topic paper, papers cited in
 *  guidelines (as for Donor), and, with `listPapers` (the one open person), the papers counted
 *  and every published clip. A scholar who hid their news section has no clips listed. */
export async function loadPressRecords(
  cwids: readonly string[],
  uisByCwid: ReadonlyMap<string, readonly string[]> = new Map(),
  listPapers = false,
): Promise<Map<string, MatchaPressRecord>> {
  const ids = [...new Set(cwids)];
  const client = db.read;
  const [{ papers, known }, newest, clips, hidden] = await Promise.all([
    loadCitedPapersPerPerson(ids, uisByCwid, listPapers, PRESS_CITED_KINDS),
    loadNewestOnTopicPapers(ids, uisByCwid),
    listPapers
      ? client.newsMention.findMany({
          where: { cwid: { in: ids }, ...CLIP_WHERE },
          select: { cwid: true, title: true, url: true, outlet: true, publishedAt: true },
          orderBy: [{ publishedAt: "desc" }, { createdAt: "desc" }],
        })
      : Promise.resolve([]),
    listPapers
      ? client.fieldOverride.findMany({
          where: {
            entityType: "scholar",
            entityId: { in: ids },
            fieldName: "hideNews",
            value: "true",
          },
          select: { entityId: true },
        })
      : Promise.resolve([]),
  ]);
  const hidesNews = new Set(hidden.map((h) => h.entityId));
  const clipsBy = new Map<string, MatchaPressClip[]>();
  for (const c of clips) {
    if (hidesNews.has(c.cwid) || !c.outlet) continue;
    pushTo(clipsBy, c.cwid, {
      title: c.title,
      url: c.url,
      outlet: c.outlet,
      year: c.publishedAt ? c.publishedAt.getUTCFullYear() : null,
    });
  }
  const out = new Map<string, MatchaPressRecord>();
  for (const cwid of ids) {
    const mine = papers.get(cwid);
    const paper = newest.get(cwid);
    out.set(cwid, {
      ...(paper ? { newestOnTopicPaper: paper } : {}),
      ...(known.has(cwid)
        ? {
            career: mine?.career ?? {},
            ...((uisByCwid.get(cwid)?.length ?? 0) > 0 ? { onTopic: mine?.onTopic ?? {} } : {}),
          }
        : {}),
      ...(listPapers ? { clips: clipsBy.get(cwid) ?? [] } : {}),
    });
  }
  return out;
}

/** On-topic papers read per person before the highlights ranking, highest Impact first. The
 *  ranking multiplies Impact by weights of at most 1, so the top three come from this pool. */
// ponytail: a person with more than 200 scored on-topic papers could miss a lower-Impact paper
// that the weights would lift; raise the pool if one shows up.
const NOTABLE_POOL = 200;
/** Notable papers listed, as many as the profile's Selected highlights. */
export const NOTABLE_PAPERS_SHOWN = 3;

/** One person's papers on the search's topic (`uis`, never empty) that carry an Impact score
 *  (ReciterAI scores research articles from 2020 on), highest Impact first. */
export function notablePapersQuery(
  cwid: string,
  uis: readonly string[],
): { index: string; body: object } {
  return {
    index: PUBLICATIONS_INDEX,
    body: {
      size: NOTABLE_POOL,
      query: {
        bool: {
          filter: [
            { term: { wcmAuthorCwids: cwid } },
            { terms: { meshDescriptorUi: [...uis] } },
            { exists: { field: "impactScore" } },
          ],
        },
      },
      sort: [{ impactScore: { order: "desc" } }],
      _source: [
        "pmid",
        "title",
        "journal",
        "year",
        "publicationType",
        "dateAddedToEntrez",
        "impactScore",
        "wcmAuthors",
      ],
    },
  };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The profile row's "Cited in" line as text, in its order: health authorities, clinical
 *  guidelines, registered trials, systematic reviews, then citations (never fewer than the
 *  reviews). The citation count alone when nothing ranked cites the paper; null for nothing. The
 *  profile's own switches gate the same parts. */
export function citedInText(row: {
  citationCount: number | null;
  authorityBodies: unknown;
  guidelineCount: number;
  reviewCount: number;
  trialCount: number;
}): string | null {
  const rollup = policyCitationBadgesOn()
    ? toPolicyRollup({ ...row, trialCount: trialCitationsModalOn() ? row.trialCount : 0 })
    : null;
  const ranked = rollup
    ? [
        ...rollup.authority.map((a) => authorityBadgeLabel(a.body, a.count)),
        ...(rollup.guidelines > 0
          ? [plural(rollup.guidelines, "clinical guideline", "clinical guidelines")]
          : []),
        ...(rollup.trials > 0 ? [plural(rollup.trials, "clinical trial", "clinical trials")] : []),
        ...(rollup.reviews > 0
          ? [plural(rollup.reviews, "systematic review", "systematic reviews")]
          : []),
      ]
    : [];
  const citations = Math.max(row.citationCount ?? 0, rollup?.reviews ?? 0);
  const parts = [...ranked, ...(citations > 0 ? [plural(citations, "citation", "citations")] : [])];
  if (parts.length === 0) return null;
  return `${ranked.length > 0 ? "Cited in " : ""}${parts.join(" · ")}`;
}

const NOTABLE_ROLE: Record<string, MatchaNotablePaper["role"]> = {
  first: "first author",
  last: "senior author",
  sole: "sole author",
};

/** The person's notable papers on the search's topic: the profile's Selected highlights ranking
 *  (`rankForSelectedHighlights`: Impact, first- or senior-author only, publication type, age)
 *  over their on-topic papers. Undefined when the topic is unknown (no `uis`) or the index could
 *  not be read; empty when nothing qualifies. */
export async function loadNotablePapers(
  cwid: string,
  uis: readonly string[],
  search: SearchFn = (req, opts) => searchClient().search(req, opts),
  now: Date = new Date(),
): Promise<MatchaNotablePaper[] | undefined> {
  if (uis.length === 0) return undefined;
  type Src = {
    pmid?: string | number;
    title?: unknown;
    journal?: unknown;
    year?: unknown;
    publicationType?: unknown;
    dateAddedToEntrez?: unknown;
    impactScore?: unknown;
    wcmAuthors?: { cwid?: string; role?: string }[];
  };
  // An add-on: a failed read leaves the section out, never the person's other facts.
  try {
    const resp = (await search(notablePapersQuery(cwid, uis), TRANSPORT_OPTS)) as {
      body?: { hits?: { hits?: { _source?: Src }[] } };
    };
    const hits = resp.body?.hits?.hits ?? [];
    const pubs = hits.flatMap(({ _source: s }) => {
      const role = s?.wcmAuthors?.find((a) => a.cwid === cwid)?.role;
      if (s?.pmid == null || !role) return [];
      const pub: RankablePublication & {
        title: string | null;
        journal: string | null;
        year: number | null;
        role: string;
      } = {
        pmid: String(s.pmid),
        publicationType: typeof s.publicationType === "string" ? s.publicationType : null,
        reciteraiImpact: Number(s.impactScore) || 0,
        dateAddedToEntrez:
          typeof s.dateAddedToEntrez === "string" ? new Date(s.dateAddedToEntrez) : null,
        authorship: {
          isFirst: role === "first" || role === "sole",
          isLast: role === "last" || role === "sole",
          isPenultimate: false,
        },
        // The index holds only the authorships the profile shows.
        isConfirmed: true,
        title: typeof s.title === "string" ? s.title : null,
        journal: typeof s.journal === "string" ? s.journal : null,
        year: typeof s.year === "number" ? s.year : null,
        role,
      };
      return [pub];
    });
    const top = rankForSelectedHighlights(pubs, now).slice(0, NOTABLE_PAPERS_SHOWN);
    if (top.length === 0) return [];
    // The "Cited in" counts from the same columns the profile row reads.
    const rows = await db.read.publication.findMany({
      where: { pmid: { in: top.map((p) => p.pmid) } },
      select: {
        pmid: true,
        citationCount: true,
        authorityBodies: true,
        guidelineCount: true,
        reviewCount: true,
        trialCount: true,
      },
    });
    const by = new Map(rows.map((r) => [r.pmid, r]));
    return top.map((p) => {
      const row = by.get(p.pmid);
      return {
        pmid: p.pmid,
        title: p.title,
        journal: p.journal,
        year: p.year,
        role: NOTABLE_ROLE[p.role] ?? null,
        citedIn: row ? citedInText(row) : null,
      };
    });
  } catch (err) {
    console.warn(
      `[matcha] notable papers unavailable: ${err instanceof Error ? err.message : String(err)}`,
    );
    return undefined;
  }
}
