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
  type MatchaCitedPapers,
  type MatchaTranslationalRecord,
} from "@/lib/edit/matcha-person-facts";
import { PUBLICATIONS_INDEX, searchClient } from "@/lib/search";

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

export function isOpenIndustryTrial(t: {
  status: string | null;
  ctgovStatus: string | null;
  sponsorClass: string | null;
}): boolean {
  return (
    t.sponsorClass === INDUSTRY_SPONSOR_CLASS &&
    t.status === OPEN_TRIAL_STATUS &&
    !ENDED_CTGOV_STATUSES.includes(t.ctgovStatus ?? "")
  );
}

type SearchFn = (
  req: { index: string; body: object },
  opts: { requestTimeout: number; maxRetries: number },
) => Promise<unknown>;

// The facts route runs outside `runWithOsRoundTripCounter`, so the fail-fast wrapper in
// lib/search.ts does not apply and the client default is 30s, which would hold every Industry
// fact behind a slow index. Past this the cited papers are unknown.
export const TRANSPORT_OPTS = { requestTimeout: 5000, maxRetries: 0 } as const;

const SLICES = [
  ["patents", "patentFamilyCount"],
  ["trials", "trialCount"],
] as const;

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
): { index: string; body: object } {
  return {
    index: PUBLICATIONS_INDEX,
    body: {
      size: 0,
      query: {
        bool: {
          filter: [
            { terms: { wcmAuthorCwids: [...cwids] } },
            { bool: { should: SLICES.map(([, f]) => cited(f)), minimum_should_match: 1 } },
          ],
        },
      },
      aggs: {
        byCwid: {
          terms: { field: "wcmAuthorCwids", size: cwids.length, include: [...cwids] },
          aggs: Object.fromEntries(
            SLICES.flatMap(([name, field]) => [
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
): MatchaCitedBy {
  const out: MatchaCitedBy = {};
  for (const [name] of SLICES) {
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
): Promise<CitedPapersByCwid | null> {
  const out: CitedPapersByCwid = new Map();
  if (cwids.length === 0) return out;
  try {
    const resp = (await search(citedPapersQuery(cwids, uis, listPapers), TRANSPORT_OPTS)) as {
      body?: {
        aggregations?: {
          byCwid?: { buckets?: ({ key: string } & Record<string, SliceAgg | undefined>)[] };
        };
      };
    };
    for (const b of resp.body?.aggregations?.byCwid?.buckets ?? []) {
      out.set(b.key, {
        career: citedBy(b, "", listPapers),
        ...(uis.length > 0 ? { onTopic: citedBy(b, "OnTopic", listPapers) } : {}),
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

/** Cited papers for people whose on-topic sets differ: one query per distinct set. A cwid whose
 *  query failed is absent from `known` (unknown, not zero). */
async function loadCitedPapersPerPerson(
  ids: readonly string[],
  uisByCwid: ReadonlyMap<string, readonly string[]>,
  listPapers: boolean,
): Promise<{ papers: CitedPapersByCwid; known: Set<string> }> {
  const groups = new Map<string, { uis: readonly string[]; cwids: string[] }>();
  for (const cwid of ids) {
    const uis = [...new Set(uisByCwid.get(cwid) ?? [])].sort();
    const key = uis.join(",");
    const g = groups.get(key) ?? { uis, cwids: [] };
    g.cwids.push(cwid);
    groups.set(key, g);
  }
  const papers: CitedPapersByCwid = new Map();
  const known = new Set<string>();
  await Promise.all(
    [...groups.values()].map(async (g) => {
      const got = await loadCitedPapers(g.cwids, g.uis, listPapers);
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
    loadCitedPapersPerPerson(ids, uisByCwid, listPapers),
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
    pushTo(trialsBy, t.cwid, { title: t.trial.title, nctNumber: t.trial.nctNumber });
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
