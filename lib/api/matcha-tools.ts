/**
 * The tools Matcha's Technical expertise experiment shows (`MatchaToolFact`,
 * `lib/edit/matcha-person-facts.ts`): the tools, methods and instruments named in a person's
 * papers (`ScholarTool`), each with its paper count and the newest of those papers' years.
 * Loaded with the other per-person facts, live, never read by the ranking.
 *
 * The open person's top tools are the ones in their on-topic papers when the search has a topic
 * (a tool's papers ∩ the person's papers tagged under the search's descriptors), most on-topic
 * papers first; otherwise the ones in the most papers. Either way without the generic families
 * hidden from every profile (`FamilySuppressionOverlay`: t-tests, regression).
 *
 * A scholar who hid their Methods and Tools section on the profile (`hideMethods`) has none shown.
 *
 * Server-only.
 */
import { isFamilyPubliclyVisible, loadFamilyOverlayGate } from "@/lib/api/methods-overlay";
import { TRANSPORT_OPTS } from "@/lib/api/matcha-translational-record";
import { db } from "@/lib/db";
import { PUBLICATIONS_INDEX, searchClient } from "@/lib/search";
import type { MatchaToolFact, MatchaToolPaper } from "@/lib/edit/matcha-person-facts";

/** The open person's top tools listed. */
export const TOP_TOOLS_LISTED = 10;
// ponytail: the open person's tools and on-topic papers are read whole, to these caps. Nobody
// is near either; a tool past the cap only drops out of the on-topic ranking.
const TOOLS_READ = 2000;
const ON_TOPIC_PAPERS_READ = 5000;

type SearchFn = (req: { index: string; body: object }, opts: object) => Promise<unknown>;

/** The pmids of `cwid`'s papers tagged under any of `uis`. Null when the query failed (unknown:
 *  the caller falls back to the plain top tools). */
async function onTopicPmids(
  cwid: string,
  uis: readonly string[],
  search: SearchFn,
): Promise<Set<string> | null> {
  try {
    const resp = (await search(
      {
        index: PUBLICATIONS_INDEX,
        body: {
          size: ON_TOPIC_PAPERS_READ,
          _source: ["pmid"],
          query: {
            bool: {
              filter: [
                { term: { wcmAuthorCwids: cwid } },
                { terms: { meshDescriptorUi: [...uis] } },
              ],
            },
          },
        },
      },
      TRANSPORT_OPTS,
    )) as { body?: { hits?: { hits?: { _source?: { pmid?: unknown } }[] } } };
    return new Set(
      (resp.body?.hits?.hits ?? [])
        .map((h) => h._source?.pmid)
        .filter((p) => p != null)
        .map(String),
    );
  } catch (err) {
    console.warn(
      `[matcha] tools: on-topic papers unavailable: ${err instanceof Error ? err.message : String(err)}`,
    );
    return null;
  }
}

/** A trailing word that names the kind of method, not the method: "patch-clamp techniques",
 *  "two-photon microscopy". The extracted term carries it (often a MeSH heading); tool names
 *  rarely do ("patch clamping", "two-photon calcium imaging"). */
const GENERIC_TAIL =
  /[\s-]+(?:techniques?|technics?|microscopy|screening|screens?|assays?|methods?|sequencing)$/;
const multiWord = (s: string) => /[\s-]/.test(s);

/** What a tool name must contain to match a search term (any one stem). Per term, lower case,
 *  a final plural "s" dropped ("organoids" matches "patient-derived tumor organoids (PDTOs)"):
 *  - the term itself
 *  - its head without a generic tail word ("two-photon microscopy" → "two-photon")
 *  - its last "-ing" word stemmed ("CRISPR screening" → "crispr screen", matching "CRISPR screens")
 *  each also with hyphens as spaces ("patch-clamp" → "patch clamp", matching "patch clamping").
 *  A derived stem must keep two words, so "RNA sequencing" never becomes "rna". Stems under 3
 *  characters match too much and are dropped. */
// ponytail: substring match; still misses "CRISPR/Cas9 screen" and "cryo-EM" for
// "cryo-electron microscopy". Match on the tool's MeSH or an embedding if this earns a place.
export function methodStems(terms: readonly string[]): string[] {
  const stems = new Set<string>();
  for (const raw of terms) {
    const t = raw.trim().toLowerCase();
    const base = t.length > 4 && t.endsWith("s") && !t.endsWith("ss") ? t.slice(0, -1) : t;
    const forms = [base];
    const head = base.replace(GENERIC_TAIL, "");
    if (head !== base && multiWord(head)) forms.push(head);
    const ing = base.replace(/ing$/, "");
    if (ing !== base && multiWord(ing)) forms.push(ing);
    for (const f of forms) {
      stems.add(f);
      stems.add(f.replace(/-/g, " "));
    }
  }
  return [...stems].filter((s) => s.length >= 3);
}

type ToolRow = {
  cwid: string;
  toolName: string;
  category: string | null;
  pmidCount: number;
  pmids: unknown;
};

/** Per cwid, the family labels a public surface may show (#800 suppressed and #801 sensitive
 *  families out), the same gate the people index applies to `methodTools`. */
async function publicFamilyLabels(cwids: readonly string[]): Promise<Map<string, Set<string>>> {
  const [gate, rows] = await Promise.all([
    loadFamilyOverlayGate({ forceSensitive: true }),
    db.read.scholarFamily.findMany({
      where: { cwid: { in: [...cwids] } },
      select: { cwid: true, supercategory: true, familyLabel: true },
    }),
  ]);
  const out = new Map<string, Set<string>>();
  for (const r of rows) {
    if (!isFamilyPubliclyVisible(r.supercategory, r.familyLabel, gate)) continue;
    const set = out.get(r.cwid) ?? new Set<string>();
    set.add(r.familyLabel.trim());
    out.set(r.cwid, set);
  }
  return out;
}

const pmidsOf = (r: ToolRow) =>
  Array.isArray(r.pmids) ? r.pmids.map((p) => String(p)).filter(Boolean) : [];

type PaperRow = { pmid: string; year: number | null; title?: string; journal?: string | null };

/** Each of the rows' papers (one batched read): the year, and with `full` the title and journal. */
async function loadPapers(rows: readonly ToolRow[], full: boolean): Promise<Map<string, PaperRow>> {
  const pmids = [...new Set(rows.flatMap(pmidsOf))];
  const pubs: PaperRow[] = pmids.length
    ? await db.read.publication.findMany({
        where: { pmid: { in: pmids } },
        select: { pmid: true, year: true, ...(full ? { title: true, journal: true } : {}) },
      })
    : [];
  return new Map(pubs.map((p) => [p.pmid, p]));
}

/** Per cwid, their role on each paper where one is flagged: first wins over last. A paper with
 *  neither flag has no entry: unknown, never "middle" (the ETL loses co-first and co-last). */
async function loadRoles(cwids: readonly string[]): Promise<Map<string, Map<string, "first" | "last">>> {
  const rows = await db.read.publicationAuthor.findMany({
    where: { cwid: { in: [...cwids] }, OR: [{ isFirst: true }, { isLast: true }] },
    select: { cwid: true, pmid: true, isFirst: true, isLast: true },
  });
  const out = new Map<string, Map<string, "first" | "last">>();
  for (const r of rows) {
    if (!r.cwid) continue;
    const mine = out.get(r.cwid) ?? new Map<string, "first" | "last">();
    if (r.isFirst || !mine.has(r.pmid)) mine.set(r.pmid, r.isFirst ? "first" : "last");
    out.set(r.cwid, mine);
  }
  return out;
}

/** What `loadMatchaTools` returns per cwid. */
export type MatchaToolsFacts = {
  methodTools?: MatchaToolFact[];
  topTools?: MatchaToolFact[];
  allTools?: MatchaToolFact[];
  toolPapers?: Record<string, MatchaToolPaper>;
};

/** The family labels hidden from every profile (`FamilySuppressionOverlay`: t-tests,
 *  regression). A tool's `category` is its family label. */
export async function loadGenericFamilyLabels(): Promise<Set<string>> {
  const rows = await db.read.familySuppressionOverlay.findMany({ select: { familyLabel: true } });
  return new Set(rows.map((r) => r.familyLabel.trim()));
}

/** Per cwid, how many on-topic papers each of their tools is in (tools with none are absent):
 *  a tool's papers that are also tagged under that person's descriptors. A person with no
 *  descriptors, or whose lookup failed, has no entry. */
export async function loadOnTopicToolCounts(
  cwids: readonly string[],
  uisByCwid: ReadonlyMap<string, readonly string[]>,
  search: SearchFn = (req, o) => searchClient().search(req, o),
): Promise<Map<string, Map<string, number>>> {
  const ids = [...new Set(cwids)].filter((c) => (uisByCwid.get(c)?.length ?? 0) > 0);
  const out = new Map<string, Map<string, number>>();
  if (ids.length === 0) return out;
  const [rows, topics] = await Promise.all([
    db.read.scholarTool.findMany({
      where: { cwid: { in: ids } },
      select: { cwid: true, toolName: true, category: true, pmidCount: true, pmids: true },
    }),
    Promise.all(ids.map(async (c) => [c, await onTopicPmids(c, uisByCwid.get(c)!, search)] as const)),
  ]);
  const topicBy = new Map(topics);
  for (const r of rows) {
    const topic = topicBy.get(r.cwid);
    if (!topic) continue;
    const n = pmidsOf(r).filter((p) => topic.has(p)).length;
    if (n === 0) continue;
    const mine = out.get(r.cwid) ?? new Map<string, number>();
    mine.set(r.toolName, n);
    out.set(r.cwid, mine);
  }
  return out;
}

/** Per cwid: the tools matching `terms` (absent when `terms` names nothing to match) and, with
 *  `listTop` (the one open person), the top tools, every tool that is not in a generic family
 *  (`allTools`, with all its papers) and those papers (`toolPapers`). Every cwid gets an entry.
 *  `publicOnly` (public search) also drops tools whose family a public surface may not show. `uisByCwid` (the open person's on-topic descriptors) turns the top tools into the tools
 *  of their on-topic papers; none on topic, or the lookup failed: the plain top tools. */
export async function loadMatchaTools(
  cwids: readonly string[],
  terms: readonly string[],
  listTop = false,
  opts: {
    publicOnly?: boolean;
    uisByCwid?: ReadonlyMap<string, readonly string[]>;
    search?: SearchFn;
  } = {},
): Promise<Map<string, MatchaToolsFacts>> {
  const ids = [...new Set(cwids)];
  const stems = methodStems(terms);
  const select = {
    cwid: true,
    toolName: true,
    category: true,
    pmidCount: true,
    pmids: true,
  } as const;
  const orderBy = [{ pmidCount: "desc" as const }, { toolName: "asc" as const }];
  const search: SearchFn = opts.search ?? ((req, o) => searchClient().search(req, o));
  const [matched, top, hidden, visible, generic, onTopicBy] = await Promise.all([
    stems.length
      ? db.read.scholarTool.findMany({
          where: { cwid: { in: ids }, OR: stems.map((s) => ({ toolName: { contains: s } })) },
          select,
          orderBy,
        })
      : Promise.resolve([]),
    listTop
      ? db.read.scholarTool.findMany({
          where: { cwid: { in: ids } },
          select,
          orderBy,
          take: TOOLS_READ * ids.length,
        })
      : Promise.resolve([]),
    db.read.fieldOverride.findMany({
      where: {
        entityType: "scholar",
        entityId: { in: ids },
        fieldName: "hideMethods",
        value: "true",
      },
      select: { entityId: true },
    }),
    opts.publicOnly ? publicFamilyLabels(ids) : Promise.resolve(null),
    listTop ? loadGenericFamilyLabels() : Promise.resolve(new Set<string>()),
    listTop
      ? Promise.all(
          ids
            .filter((c) => (opts.uisByCwid?.get(c)?.length ?? 0) > 0)
            .map(async (c) => [c, await onTopicPmids(c, opts.uisByCwid!.get(c)!, search)] as const),
        ).then((e) => new Map(e))
      : Promise.resolve(new Map<string, Set<string> | null>()),
  ]);
  // A tool's `category` is its family label (as `publicFamilyLabels` reads it).
  const specific = (r: ToolRow) => !generic.has((r.category ?? "").trim());
  const hides = new Set(hidden.map((h) => h.entityId));
  const shown = (r: ToolRow) =>
    !hides.has(r.cwid) && (!visible || visible.get(r.cwid)?.has(r.category ?? "") === true);
  const shownMatched = matched.filter(shown);
  const shownTop = top.filter((r) => shown(r) && specific(r));
  const [paperBy, roleBy] = await Promise.all([
    loadPapers([...shownMatched, ...shownTop], listTop),
    listTop ? loadRoles(ids) : Promise.resolve(new Map<string, Map<string, "first" | "last">>()),
  ]);
  /** The row as a fact; `onTopic` narrows its papers to those and says how many there are. */
  const fact = (r: ToolRow, onTopic?: readonly string[]): MatchaToolFact => {
    const listed = onTopic ?? pmidsOf(r);
    const years = listed.map((p) => paperBy.get(p)?.year).filter((y): y is number => typeof y === "number");
    return {
      name: r.toolName,
      papers: r.pmidCount,
      lastYear: years.length ? Math.max(...years) : null,
      ...(onTopic ? { onTopicPapers: onTopic.length } : {}),
      ...(listTop ? { pmids: [...listed] } : {}),
    };
  };
  const topFor = (cwid: string): MatchaToolFact[] => {
    const rows = shownTop.filter((r) => r.cwid === cwid);
    const topic = onTopicBy.get(cwid);
    const onTopic = topic
      ? rows
          .map((r) => ({ r, hits: pmidsOf(r).filter((p) => topic.has(p)) }))
          .filter((x) => x.hits.length > 0)
          // Stable: ties keep the read's order (most papers, then name).
          .sort((a, b) => b.hits.length - a.hits.length)
      : [];
    return onTopic.length > 0
      ? onTopic.slice(0, TOP_TOOLS_LISTED).map((x) => fact(x.r, x.hits))
      : rows.slice(0, TOP_TOOLS_LISTED).map((r) => fact(r));
  };
  /** The papers of `rows`, by pmid. A paper the read did not return is left out. */
  const papersFor = (cwid: string, rows: readonly ToolRow[]): Record<string, MatchaToolPaper> => {
    const papers: Record<string, MatchaToolPaper> = {};
    for (const pmid of new Set(rows.flatMap(pmidsOf))) {
      const p = paperBy.get(pmid);
      if (!p) continue;
      papers[pmid] = {
        title: p.title ?? "",
        journal: p.journal ?? null,
        year: p.year,
        role: roleBy.get(cwid)?.get(pmid) ?? null,
      };
    }
    return papers;
  };
  const out = new Map<string, MatchaToolsFacts>();
  for (const cwid of ids) {
    const mineMatched = shownMatched.filter((r) => r.cwid === cwid);
    const mineAll = listTop ? shownTop.filter((r) => r.cwid === cwid) : [];
    out.set(cwid, {
      ...(stems.length ? { methodTools: mineMatched.map((r) => fact(r)) } : {}),
      ...(listTop
        ? {
            topTools: topFor(cwid),
            allTools: mineAll.map((r) => fact(r)),
            toolPapers: papersFor(cwid, [...mineMatched, ...mineAll]),
          }
        : {}),
    });
  }
  return out;
}
