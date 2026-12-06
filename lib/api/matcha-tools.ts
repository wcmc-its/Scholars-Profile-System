/**
 * The tools Matcha's Technical expertise experiment shows (`MatchaToolFact`,
 * `lib/edit/matcha-person-facts.ts`): the tools, methods and instruments named in a person's
 * papers (`ScholarTool`), each with its paper count and the newest of those papers' years.
 * Loaded with the other per-person facts, live, never read by the ranking.
 *
 * A scholar who hid their Methods and Tools section on the profile (`hideMethods`) has none shown.
 *
 * Server-only.
 */
import { db } from "@/lib/db";
import type { MatchaToolFact } from "@/lib/edit/matcha-person-facts";

/** The open person's top tools listed. */
export const TOP_TOOLS_LISTED = 10;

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

type ToolRow = { cwid: string; toolName: string; pmidCount: number; pmids: unknown };

/** Each row as a fact, with the newest year among its papers (one batched read). */
async function withLastYear(
  rows: readonly ToolRow[],
  listPmids: boolean,
): Promise<Map<ToolRow, MatchaToolFact>> {
  const pmidsOf = (r: ToolRow) =>
    Array.isArray(r.pmids) ? r.pmids.map((p) => String(p)).filter(Boolean) : [];
  const pmids = [...new Set(rows.flatMap(pmidsOf))];
  const pubs = pmids.length
    ? await db.read.publication.findMany({
        where: { pmid: { in: pmids } },
        select: { pmid: true, year: true },
      })
    : [];
  const yearBy = new Map(pubs.map((p) => [p.pmid, p.year]));
  const out = new Map<ToolRow, MatchaToolFact>();
  for (const r of rows) {
    const years = pmidsOf(r)
      .map((p) => yearBy.get(p))
      .filter((y): y is number => typeof y === "number");
    out.set(r, {
      name: r.toolName,
      papers: r.pmidCount,
      lastYear: years.length ? Math.max(...years) : null,
      ...(listPmids ? { pmids: pmidsOf(r) } : {}),
    });
  }
  return out;
}

/** Per cwid: the tools matching `terms` (absent when `terms` names nothing to match) and, with
 *  `listTop` (the one open person), the top tools and every tool's papers. Every cwid gets an
 *  entry. */
export async function loadMatchaTools(
  cwids: readonly string[],
  terms: readonly string[],
  listTop = false,
): Promise<Map<string, { methodTools?: MatchaToolFact[]; topTools?: MatchaToolFact[] }>> {
  const ids = [...new Set(cwids)];
  const stems = methodStems(terms);
  const select = { cwid: true, toolName: true, pmidCount: true, pmids: true } as const;
  const orderBy = [{ pmidCount: "desc" as const }, { toolName: "asc" as const }];
  const [matched, top, hidden] = await Promise.all([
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
          take: TOP_TOOLS_LISTED * ids.length,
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
  ]);
  const hides = new Set(hidden.map((h) => h.entityId));
  const facts = await withLastYear(
    [...matched, ...top].filter((r) => !hides.has(r.cwid)),
    listTop,
  );
  const out = new Map<string, { methodTools?: MatchaToolFact[]; topTools?: MatchaToolFact[] }>();
  for (const cwid of ids) {
    const mine = (rows: readonly ToolRow[]) =>
      rows.filter((r) => r.cwid === cwid && facts.has(r)).map((r) => facts.get(r)!);
    out.set(cwid, {
      ...(stems.length ? { methodTools: mine(matched) } : {}),
      ...(listTop ? { topTools: mine(top).slice(0, TOP_TOOLS_LISTED) } : {}),
    });
  }
  return out;
}
