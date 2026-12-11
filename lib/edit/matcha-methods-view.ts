/**
 * What the Technical detail panel's one methods section shows for the open person: the brief's
 * picks that bear on the request, resolved to the tools named in their papers; before a brief,
 * the name and topic matches. CLIENT-SAFE and pure: `components/edit/matcha/methods-section.tsx`
 * renders the result.
 */
import { normalizeMethodName, type MethodPill } from "@/lib/edit/matcha-brief-types";
import type { MatchaToolFact, MatchaToolPaper } from "@/lib/edit/matcha-person-facts";

/** One paper as listed. A paper the facts do not carry has an empty title and nothing else. */
export type MethodsPaper = MatchaToolPaper & { pmid: string };

/** One method line: what it is called, its one-line summary, and the papers behind the count. */
export type MethodsLine = {
  label: string;
  /** The request names it (one of its tools is in `methodTools`). */
  named: boolean;
  /** The tool names on file behind the label. */
  spellings: string[];
  meta: string;
  /** Newest first. Empty while the papers are not loaded. */
  papers: MethodsPaper[];
};

/** One paper, with the picks it is named for. */
export type MethodsPaperBlock = MethodsPaper & { labels: string[] };

export type MethodsView = {
  heading: string;
  /** How many tools are on file, and which of them the view already lists. */
  allToolsCount: number;
  listedToolNames: string[];
} & (
  | { kind: "papers"; papers: MethodsPaperBlock[] }
  /** `picked`: the lines are the brief's picks (else the name matches). */
  | { kind: "methods"; lines: MethodsLine[]; picked: boolean }
  | { kind: "interim"; lines: MethodsLine[] }
  | { kind: "none" }
);

const plural = (n: number) => `${n} ${n === 1 ? "paper" : "papers"}`;

/** "first author on 1 · last author on 2"; for one paper "first author". Empty when unknown. */
function roleParts(papers: number, first: number, last: number): string[] {
  const part = (n: number, role: string) =>
    n > 0 ? [papers === 1 ? `${role} author` : `${role} author on ${n}`] : [];
  return [...part(first, "first"), ...part(last, "last")];
}

/** "6 papers · 2017 to 2025 · last author on 4"; "1 paper · 2023 · first author". Unknown years
 *  and roles are left out. */
export function methodMetaText(m: {
  papers: number;
  fromYear: number | null;
  toYear: number | null;
  first: number;
  last: number;
}): string {
  const years =
    m.fromYear == null || m.toYear == null
      ? (m.toYear ?? m.fromYear)
      : m.fromYear === m.toYear
        ? `${m.toYear}`
        : `${m.fromYear} to ${m.toYear}`;
  return [plural(m.papers), years, ...roleParts(m.papers, m.first, m.last)]
    .filter((x) => x != null)
    .join(" · ");
}

/** The papers of `pmids`, newest first (unknown years last). */
export function toolPaperList(
  pmids: readonly string[],
  toolPapers: Readonly<Record<string, MatchaToolPaper>>,
): MethodsPaper[] {
  return [...new Set(pmids)]
    .map((pmid) => ({
      pmid,
      ...(toolPapers[pmid] ?? { title: "", journal: null, year: null, role: null }),
    }))
    .sort((a, b) => (b.year ?? -Infinity) - (a.year ?? -Infinity));
}

const roleCount = (papers: readonly MethodsPaper[], role: "first" | "last") =>
  papers.filter((p) => p.role === role).length;

/** "4 on-topic papers of 9 · last in 2024 · last author on 2": a tool as the interim list words
 *  it (`toolText` without the name), with the person's role on the papers listed. */
export function interimMetaText(
  t: MatchaToolFact,
  toolPapers: Readonly<Record<string, MatchaToolPaper>>,
): string {
  const papers = toolPaperList(t.pmids ?? [], toolPapers);
  const counted = t.onTopicPapers ?? t.papers;
  return [
    t.onTopicPapers != null
      ? `${t.onTopicPapers} on-topic ${t.onTopicPapers === 1 ? "paper" : "papers"} of ${t.papers}`
      : plural(t.papers),
    t.lastYear != null ? `last in ${t.lastYear}` : null,
    ...roleParts(counted, roleCount(papers, "first"), roleCount(papers, "last")),
  ]
    .filter((x) => x != null)
    .join(" · ");
}

/** A line over `tools` (one method under several spellings), summarised over all their papers. */
function lineOf(
  label: string,
  tools: readonly MatchaToolFact[],
  named: boolean,
  toolPapers: Readonly<Record<string, MatchaToolPaper>>,
): MethodsLine {
  const papers = toolPaperList(
    tools.flatMap((t) => t.pmids ?? []),
    toolPapers,
  );
  const years = papers.map((p) => p.year).filter((y): y is number => y != null);
  // The papers not loaded (the run's facts carry counts only): the tool's own count and year.
  const lastYears = tools.map((t) => t.lastYear).filter((y): y is number => y != null);
  const meta =
    papers.length > 0
      ? methodMetaText({
          papers: papers.length,
          fromYear: years.length ? Math.min(...years) : null,
          toYear: years.length ? Math.max(...years) : null,
          first: roleCount(papers, "first"),
          last: roleCount(papers, "last"),
        })
      : methodMetaText({
          papers: Math.max(0, ...tools.map((t) => t.papers)),
          fromYear: null,
          toYear: lastYears.length ? Math.max(...lastYears) : null,
          first: 0,
          last: 0,
        });
  return { label, named, spellings: tools.map((t) => t.name), meta, papers };
}

export function methodsView(input: {
  /** The brief's picks; null while no brief is ready. */
  pills: readonly MethodPill[] | null;
  allTools: readonly MatchaToolFact[];
  /** The request names a method (one of its concepts is one). Without it the name match is on
   *  the topic's own terms: still listed, never marked as named in the request. */
  namesMethod: boolean;
  /** The tools whose names match the request's terms. */
  methodTools: readonly MatchaToolFact[] | undefined;
  topTools: readonly MatchaToolFact[];
  toolPapers: Readonly<Record<string, MatchaToolPaper>>;
}): MethodsView {
  const { pills, allTools, namesMethod, methodTools, topTools, toolPapers } = input;
  const heading = namesMethod ? "Methods for this request" : "How they study this";
  const base = { heading, allToolsCount: allTools.length };
  const namedKeys = new Set(
    (namesMethod ? (methodTools ?? []) : []).map((t) => normalizeMethodName(t.name)),
  );

  if (pills === null) {
    const seen = new Set<string>();
    const lines: MethodsLine[] = [];
    const add = (t: MatchaToolFact, named: boolean) => {
      if (seen.has(t.name)) return;
      seen.add(t.name);
      lines.push({
        label: t.name,
        named,
        spellings: [t.name],
        meta: interimMetaText(t, toolPapers),
        papers: toolPaperList(t.pmids ?? [], toolPapers),
      });
    };
    for (const t of methodTools ?? []) add(t, namesMethod);
    for (const t of topTools) if (t.onTopicPapers != null) add(t, false);
    return { ...base, kind: "interim", lines, listedToolNames: [...seen] };
  }

  // A pick that resolves to no tool on file is dropped (so is every pick of a scholar who hid
  // their methods: they have no tools here). `onRequest` absent (an older brief) is shown.
  const picks = pills
    .map((p) => {
      const from = new Set(p.from.map(normalizeMethodName));
      const tools = allTools.filter((t) => from.has(normalizeMethodName(t.name)));
      return { pill: p, tools };
    })
    .filter((x) => x.tools.length > 0 && x.pill.onRequest !== false)
    .map(({ pill, tools }) =>
      lineOf(
        pill.label,
        tools,
        tools.some((t) => namedKeys.has(normalizeMethodName(t.name))),
        toolPapers,
      ),
    );

  if (picks.length > 0) {
    const listedToolNames = [...new Set(picks.flatMap((p) => p.spellings))];
    const pmids = new Set(picks.flatMap((p) => p.papers.map((x) => x.pmid)));
    if (pmids.size <= 2 && picks.every((p) => p.papers.length > 0)) {
      return {
        ...base,
        kind: "papers",
        listedToolNames,
        papers: toolPaperList([...pmids], toolPapers).map((paper) => ({
          ...paper,
          labels: picks
            .filter((p) => p.papers.some((x) => x.pmid === paper.pmid))
            .map((p) => p.label),
        })),
      };
    }
    return {
      ...base,
      kind: "methods",
      picked: true,
      listedToolNames,
      // Stable: within named and not, the model's order.
      lines: [...picks].sort((a, b) => Number(b.named) - Number(a.named)),
    };
  }
  if (methodTools && methodTools.length > 0) {
    return {
      ...base,
      kind: "methods",
      picked: false,
      listedToolNames: methodTools.map((t) => t.name),
      lines: methodTools.map((t) => lineOf(t.name, [t], namesMethod, toolPapers)),
    };
  }
  return { ...base, kind: "none", listedToolNames: [] };
}
