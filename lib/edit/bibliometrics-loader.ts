/**
 * Loads one scholar's Bibliometrics report (`EDIT_BIBLIOMETRICS`). Everything
 * is computed at read time from rows the profile already uses: one authorship
 * query, the publication suppressions, one grouped count of citing documents,
 * one count of citing inventions, and the citing lists of the ten papers shown. Server-only.
 */
import { db } from "@/lib/db";
import { Prisma } from "@/lib/generated/prisma/client";
import { isAuthorHidden, loadPublicationSuppressions } from "@/lib/api/manual-layer";
import { readPolicyCitations } from "@/lib/api/publication-detail";
import { resolveSearchPubsTranslationalStageFacet } from "@/lib/api/search-flags";
import { POLICY_LEVELS } from "@/lib/citations/policy-rollup";
import { shapeScholarInventions, trialDisplay } from "@/lib/citations/trials-patents";
import { BIBLIOMETRICS_REACH_RULES } from "@/lib/edit/bibliometrics-reach-rules";
import {
  OWN_FLAG,
  REACH_LEVELS,
  REACH_PAPER_DOCS_LIMIT,
  docKind,
  loadReachDocs,
  loadReachNotable,
  ownFlagSql,
  parseReachParams,
  withReachDocDetails,
  type ReachPaperDocsGroup,
  type ReachType,
} from "@/lib/edit/downstream-reach-report";
import { loadPatentDataEnd } from "@/lib/edit/patent-citations-report";
import { NEVER_DISPLAY_TYPES } from "@/lib/publication-types";
import { htmlToPlainText } from "@/lib/utils";
import {
  buildBibliometricsReport,
  CITED_PMIDS_MAX,
  CITING_PAGE_SIZE,
  IMPACT_REACH_TYPE,
  inScope,
  rankPapers,
  type BibliometricsCitingDoc,
  type BibliometricsDocLine,
  type CitingLevel,
  type ImpactKey,
  type PanelSort,
  type BibliometricsFilters,
  type BibliometricsPubRow,
  type BibliometricsReport,
} from "@/lib/edit/bibliometrics";

const num = (d: { toString(): string } | null): number | null => (d === null ? null : Number(d));

/** Document ids per read of their levels: well under MySQL's 65,535 bound
 *  parameters, and a heavily cited scholar's ~8k documents in one read. */
const ID_CHUNK = 10_000;

/**
 * The scholar and their confirmed authorships: `all` of them, and the
 * `visible` ones the profile shows. The report and the patents download both
 * start here, so they cover the same papers. Null for a cwid with no scholar.
 */
export async function loadScholarPublications(cwid: string): Promise<{
  scholar: { cwid: string; preferredName: string; hIndex: number | null };
  all: BibliometricsPubRow[];
  visible: BibliometricsPubRow[];
} | null> {
  const scholar = await db.read.scholar.findUnique({
    where: { cwid },
    select: { cwid: true, preferredName: true, hIndex: true },
  });
  if (!scholar) return null;

  const authorships = await db.read.publicationAuthor.findMany({
    where: { cwid, isConfirmed: true },
    select: {
      position: true,
      isFirst: true,
      isLast: true,
      publication: {
        select: {
          pmid: true,
          title: true,
          authorsString: true,
          journal: true,
          year: true,
          volume: true,
          issue: true,
          pages: true,
          doi: true,
          publicationType: true,
          citationCount: true,
          citedByCount: true,
          nihPercentile: true,
          relativeCitationRatio: true,
          dateAddedToEntrez: true,
          authorityBodies: true,
          authorityCount: true,
          guidelineCount: true,
          consensusCount: true,
          reviewCount: true,
          patentFamilyCount: true,
          clinicalCiteCount: true,
          trialCount: true,
          translationalStage: true,
          translationalStageConfidence: true,
        },
      },
    },
  });
  const all: BibliometricsPubRow[] = authorships.map(({ publication: p, ...a }) => ({
    ...p,
    ...a,
    nihPercentile: num(p.nihPercentile),
    relativeCitationRatio: num(p.relativeCitationRatio),
  }));

  // The same two filters the profile applies: never-displayed types, and
  // papers the scholar hid or that were taken down whole.
  const suppressions = await loadPublicationSuppressions(
    all.map((p) => p.pmid),
    db.read,
  );
  const never: readonly string[] = NEVER_DISPLAY_TYPES;
  const visible = all.filter(
    (p) =>
      !never.includes(p.publicationType ?? "") &&
      !isAuthorHidden(suppressions, p.pmid, cwid) &&
      !suppressions.darkPmids.has(p.pmid),
  );
  return { scholar, all, visible };
}

/** The research articles inside the filters, as the report counts them. */
const scopedArticles = (visible: readonly BibliometricsPubRow[], filters: BibliometricsFilters) =>
  visible.filter((p) => p.publicationType === "Academic Article" && inScope(p, filters));

const LEVEL_COUNT: Record<CitingLevel, (p: BibliometricsPubRow) => number> = {
  policy: (p) => p.authorityCount + p.guidelineCount + p.consensusCount,
  authority: (p) => p.authorityCount,
  guideline: (p) => p.guidelineCount,
  consensus: (p) => p.consensusCount,
  review: (p) => p.reviewCount,
  clinical: (p) => p.clinicalCiteCount ?? 0,
  trial: (p) => p.trialCount ?? 0,
};
const IMPACT_COUNT: Record<ImpactKey, (p: BibliometricsPubRow) => number> = {
  ...LEVEL_COUNT,
  patent: (p) => p.patentFamilyCount,
};

/** JSON_UNQUOTE of a JSON null is the string "null". */
const jsonText = (v: string | null) => (v === null || v === "null" ? null : v);
const chunks = <T>(xs: readonly T[], n = ID_CHUNK): T[][] =>
  Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

/**
 * The citing documents behind one Citing documents count of the tab, one page
 * of `CITING_PAGE_SIZE` at `offset`: the research articles in scope, counted
 * as the report counts them (policy levels once per level and `dedup_key`,
 * clinical studies and trials once per document, the authors' own left out).
 * `policy` is the Guidelines or policy row: its three levels (report 27's
 * `REACH_LEVELS.policy`) in one list; a document has one level, so the list
 * is the three levels' lists together. Each carries the articles in scope it
 * cites. `total` counts every document the search `q` (title, any case)
 * keeps. Null for a cwid with no scholar.
 *
 * `citing_document` rows are wide (title, every author, details), and cold
 * reads of them through a join take seconds for a heavily cited scholar
 * (#3660). So: the links alone; then which of them are this level's, off
 * `citing_document_level_idx` (level, id), which never leaves the index;
 * then year, dedup key and body (and the title, for a search or a title
 * sort) for this level's documents only, which the order and the count need;
 * then the full line for the page returned, and nothing more.
 */
export async function loadCitingDocuments(
  cwid: string,
  filters: BibliometricsFilters,
  level: CitingLevel,
  opts: { offset?: number; sort?: PanelSort; q?: string } = {},
): Promise<{ docs: BibliometricsCitingDoc[]; total: number } | null> {
  const { offset = 0, sort = "newest", q = "" } = opts;
  const pubs = await loadScholarPublications(cwid);
  if (!pubs) return null;
  const pmids = scopedArticles(pubs.visible, filters)
    .filter((p) => LEVEL_COUNT[level](p) > 0)
    .map((p) => p.pmid);
  if (pmids.length === 0) return { docs: [], total: 0 };
  // A link's own-work flag counts only for its document's level (`OWN_FLAG`).
  const flag = OWN_FLAG[level];
  const links = await db.read.$queryRaw<{ id: number | bigint; pmid: string; own: number | bigint }[]>`
    SELECT l.citing_document_id AS id, l.pmid AS pmid, ${flag ? ownFlagSql("l", flag) : Prisma.sql`0`} AS own
      FROM publication_citing_document l
     WHERE l.pmid IN (${Prisma.join(pmids)})`;
  const linked = [...new Set(links.map((l) => Number(l.id)))];
  const levels: readonly string[] = level === "policy" ? REACH_LEVELS.policy : [level];
  const ofLevel = new Map<number, string>();
  for (const ids of chunks(linked)) {
    const rows = await db.read.$queryRaw<{ id: number | bigint; level: string }[]>`
      SELECT id, level FROM citing_document FORCE INDEX (citing_document_level_idx)
       WHERE level IN (${Prisma.join([...levels])}) AND id IN (${Prisma.join(ids)})`;
    for (const r of rows) ofLevel.set(Number(r.id), r.level);
  }
  const cites = new Map<number, Set<string>>();
  for (const l of links) {
    const id = Number(l.id);
    if (!ofLevel.has(id) || Number(l.own) === 1) continue;
    cites.set(id, (cites.get(id) ?? new Set<string>()).add(l.pmid));
  }
  if (cites.size === 0) return { docs: [], total: 0 };

  const needle = q.trim().toLowerCase();
  const withTitle = needle !== "" || sort === "title";
  const facts: { id: number; level: string; year: number | null; dk: string; title: string }[] = [];
  for (const ids of chunks([...cites.keys()])) {
    const rows = await db.read.$queryRaw<{ id: number | bigint; year: number | bigint | null; dk: string; title?: string }[]>`
      SELECT id, year, dedup_key AS dk${withTitle ? Prisma.sql`, title` : Prisma.empty}
        FROM citing_document
       WHERE id IN (${Prisma.join(ids)})`;
    for (const r of rows) {
      facts.push({
        id: Number(r.id),
        level: ofLevel.get(Number(r.id))!,
        year: r.year === null ? null : Number(r.year),
        dk: r.dk,
        title: r.title ? htmlToPlainText(r.title, Number.POSITIVE_INFINITY) : "",
      });
    }
  }
  // Newest first, then lowest id: the first of a dedup group stands for it.
  const byYear = (dir: 1 | -1) => (a: (typeof facts)[number], b: (typeof facts)[number]) =>
    a.year === b.year ? a.id - b.id : a.year === null ? 1 : b.year === null ? -1 : dir * (a.year - b.year);
  facts.sort(byYear(-1));
  // The counts on the tab: policy documents once per level and dedup key, the
  // rest once per document.
  const perDoc = level === "clinical" || level === "trial";
  const units = new Map<string, { fact: (typeof facts)[number]; pmids: Set<string> }>();
  for (const f of facts) {
    const key = perDoc ? `#${f.id}` : `${f.level}|${f.dk}`;
    const unit = units.get(key);
    if (unit) for (const pmid of cites.get(f.id)!) unit.pmids.add(pmid);
    else units.set(key, { fact: f, pmids: new Set(cites.get(f.id)) });
  }
  let list = [...units.values()];
  if (needle) list = list.filter((u) => u.fact.title.toLowerCase().includes(needle));
  if (sort === "oldest") list.sort((a, b) => byYear(1)(a.fact, b.fact));
  if (sort === "title") list.sort((a, b) => a.fact.title.localeCompare(b.fact.title) || a.fact.id - b.fact.id);
  const page = list.slice(offset, offset + CITING_PAGE_SIZE);
  if (page.length === 0) return { docs: [], total: list.length };

  const lines = new Map<number, BibliometricsDocLine>();
  const rows = await db.read.$queryRaw<
    {
      id: number | bigint;
      title: string;
      url: string | null;
      year: number | bigint | null;
      external_id: string;
      journal: string | null;
      journal_abbrev: string | null;
      issuing_body: string | null;
      publisher: string | null;
      phase: string | null;
      status: string | null;
    }[]
  >`
    SELECT id, title, url, year, external_id, journal, journal_abbrev, issuing_body, publisher,
           JSON_UNQUOTE(JSON_EXTRACT(details, '$.phase')) AS phase,
           JSON_UNQUOTE(JSON_EXTRACT(details, '$.status')) AS status
      FROM citing_document
     WHERE id IN (${Prisma.join(page.map((u) => u.fact.id))})`;
  const type = IMPACT_REACH_TYPE[level];
  const levelOf = new Map(page.map((u) => [u.fact.id, u.fact.level]));
  for (const r of rows) {
    const trial = level === "trial" ? trialDisplay({ phase: jsonText(r.phase), status: jsonText(r.status) }) : null;
    const journal = r.journal_abbrev ?? (r.journal ? htmlToPlainText(r.journal, Number.POSITIVE_INFINITY) : null);
    lines.set(Number(r.id), {
      // Report 27's line (`loadReachNotable`): kind, reference, facts, year, title.
      kind: docKind({ type, level: levelOf.get(Number(r.id)) ?? level, application: false }),
      ref: level === "trial" ? r.external_id : (r.issuing_body ?? journal ?? r.publisher),
      facts: trial ? [trial.phase, trial.status].filter(Boolean).join(" \u00b7 ") || null : null,
      year: r.year === null ? null : Number(r.year),
      title: r.title,
      url: r.url,
    });
  }
  return {
    docs: page.flatMap((u) => {
      const line = lines.get(u.fact.id);
      return line ? [{ id: u.fact.id, ...line, pmids: [...u.pmids] }] : [];
    }),
    total: list.length,
  };
}

/**
 * The "Cited by" line of each article on one page of a Downstream reach
 * Articles cited list: report 27's most notable citing document of that row's
 * type (`loadReachNotable`, `REACH_NOTABLE_ORDER`), the authors' own work left
 * out as there. Only the research articles in scope that the row lists are
 * asked about, at most `CITED_PMIDS_MAX`. Null for a cwid with no scholar.
 */
export async function loadCitedNotable(
  cwid: string,
  filters: BibliometricsFilters,
  key: ImpactKey,
  pmids: readonly string[],
): Promise<Record<string, BibliometricsDocLine> | null> {
  const pubs = await loadScholarPublications(cwid);
  if (!pubs) return null;
  const listed = new Set(
    scopedArticles(pubs.visible, filters)
      .filter((p) => IMPACT_COUNT[key](p) > 0)
      .map((p) => p.pmid),
  );
  const asked = [...new Set(pmids)].filter((p) => listed.has(p)).slice(0, CITED_PMIDS_MAX);
  if (asked.length === 0) return {};
  // Any person type: the scholar's own papers, whatever their type.
  // `loadReachNotable` reads no person filter today; pinned so a change there
  // cannot bring report 27's full-time faculty default in.
  const picks = await loadReachNotable(
    { ...parseReachParams(new URLSearchParams()), types: [], ctypes: [IMPACT_REACH_TYPE[key]] },
    asked,
  );
  return Object.fromEntries(
    [...picks].map(([pmid, n]) => [pmid, { kind: n.kind, ref: n.id, facts: n.facts, year: n.year, title: n.title, url: n.url }]),
  );
}

/**
 * One Most impactful papers row's citing documents, for its count chips: the
 * answer of report 27's `paper-docs` route (`{ groups }`), built the same way
 * (`loadReachDocs` filtered to the paper and one type, `withReachDocDetails`),
 * so each group's `total` is the chip's count. Report 27's params with the
 * paper pinned, any person type, every stage and year, own work left out, and no unit scope:
 * this tab's own gate (`authorizeCvExport`) has already run, and only the
 * scholar's visible research articles inside the filters are answered for.
 * Null for a cwid with no scholar, or a paper outside that set.
 */
export async function loadPaperDocs(
  cwid: string,
  filters: BibliometricsFilters,
  pmid: string,
  only: ReachType | null,
): Promise<{ groups: ReachPaperDocsGroup[] } | null> {
  const pubs = await loadScholarPublications(cwid);
  if (!pubs || !scopedArticles(pubs.visible, filters).some((p) => p.pmid === pmid)) return null;
  const base = {
    ...parseReachParams(new URLSearchParams()),
    // Any person type: report 27's full-time faculty default would drop a
    // paper with no full-time faculty author (a postdoc's).
    types: [],
    from: null,
    to: null,
    stages: [],
    pmid,
    scope: null,
    view: "documents" as const,
    docSort: "recent" as const,
    page: 1,
  };
  const types = BIBLIOMETRICS_REACH_RULES.order.filter((t) => only === null || t === only);
  const groups = await Promise.all(
    types.map(async (t): Promise<ReachPaperDocsGroup> => {
      const page = await loadReachDocs({ ...base, ctypes: [t] }, REACH_PAPER_DOCS_LIMIT, 0);
      const rows = await withReachDocDetails(page.rows);
      return {
        type: t,
        total: page.total,
        docs: rows.map((d) => ({
          kind: d.kind,
          source: d.source,
          facts: d.facts ?? null,
          year: d.year,
          title: htmlToPlainText(d.title, Number.POSITIVE_INFINITY),
          url: d.url,
        })),
      };
    }),
  );
  return { groups: groups.filter((g) => g.total > 0) };
}

export async function loadBibliometricsReport(
  cwid: string,
  filters: BibliometricsFilters,
  now: Date = new Date(),
): Promise<BibliometricsReport | null> {
  return (await loadBibliometrics(cwid, filters, now))?.report ?? null;
}

/** The report, and the research articles in scope it counts (ranked as Most
 *  impactful papers ranks them) for the spreadsheet download. */
export async function loadBibliometrics(
  cwid: string,
  filters: BibliometricsFilters,
  now: Date = new Date(),
): Promise<{ report: BibliometricsReport; articles: BibliometricsPubRow[] } | null> {
  const pubs = await loadScholarPublications(cwid);
  if (!pubs) return null;
  const { scholar, all, visible } = pubs;

  const report = buildBibliometricsReport({
    scholar: { cwid, name: scholar.preferredName, hIndex: scholar.hIndex },
    visible,
    all,
    filters,
    now,
    stagesEnabled: resolveSearchPubsTranslationalStageFacet(),
    rules: BIBLIOMETRICS_REACH_RULES,
  });

  // Distinct citing documents per level: a guideline citing two of the
  // scholar's papers counts once, which per-paper rollups cannot say.
  // Only the research articles inside the filters, as the report counts them.
  const scoped = scopedArticles(visible, filters);
  const citedPmids = scoped
    .filter((p) => p.authorityCount + p.guidelineCount + p.consensusCount + p.reviewCount > 0)
    .map((p) => p.pmid);
  // Once per level and dedup key, as `loadCitingDocuments` lists them.
  if (citedPmids.length > 0) {
    const rows = await db.read.$queryRaw<{ level: string; n: bigint | number }[]>`
      SELECT d.level AS level, COUNT(DISTINCT d.dedup_key) AS n
        FROM publication_citing_document l
        JOIN citing_document d ON d.id = l.citing_document_id
       WHERE l.pmid IN (${Prisma.join(citedPmids)})
         AND d.level IN (${Prisma.join([...POLICY_LEVELS])})
       GROUP BY d.level`;
    for (const level of report.policy) {
      level.documents = Number(rows.find((r) => r.level === level.level)?.n ?? 0);
    }
  }

  // Distinct clinical studies and registered trials citing the articles in
  // scope, the authors' own left out exactly as the rollups (and report 27)
  // test it: a link's flag counts only for its document's level (`OWN_FLAG`).
  // Two reads, not one join: the join looks up each document's wide clustered
  // row (title, authors, details), 2-4 s from disk for a heavily cited
  // scholar; `citing_document_level_idx` holds (level, id), so the second read
  // never leaves the index (0.1-0.4 s cold, staging probe 2026-11-28). A
  // forced index on the join itself flips it into a scan of every clinical
  // and trial document, slower still.
  const researchPmids = scoped.filter((p) => (p.clinicalCiteCount ?? 0) + (p.trialCount ?? 0) > 0).map((p) => p.pmid);
  if (researchPmids.length > 0) {
    const links = await db.read.$queryRaw<{ id: number; ownWork: number | bigint; ownTrial: number | bigint }[]>`
      SELECT l.citing_document_id AS id,
             ${ownFlagSql("l", "ownWork")} AS ownWork,
             ${ownFlagSql("l", "ownTrial")} AS ownTrial
        FROM publication_citing_document l
       WHERE l.pmid IN (${Prisma.join(researchPmids)})`;
    const ids = [...new Set(links.map((l) => Number(l.id)))];
    const levelOf = new Map<number, "clinical" | "trial">();
    for (let i = 0; i < ids.length; i += ID_CHUNK) {
      const rows = await db.read.$queryRaw<{ id: number; level: "clinical" | "trial" }[]>`
        SELECT id, level FROM citing_document FORCE INDEX (citing_document_level_idx)
         WHERE level IN ('clinical', 'trial') AND id IN (${Prisma.join(ids.slice(i, i + ID_CHUNK))})`;
      for (const r of rows) levelOf.set(Number(r.id), r.level);
    }
    const docs = { clinical: new Set<number>(), trial: new Set<number>() };
    for (const l of links) {
      const level = levelOf.get(Number(l.id));
      if (level && Number(l[OWN_FLAG[level]!]) !== 1) docs[level].add(Number(l.id));
    }
    report.research.clinical.documents = docs.clinical.size;
    report.research.trial.documents = docs.trial.size;
  }

  // The inventions citing the scholar's papers, listed in the panel: one
  // patent family citing two papers counts once. The papers come off the
  // rollup column.
  // ponytail: every patent link of the scholar's cited papers is read (the
  // modal reads one paper's, about 2,700 rows at most). Group in SQL if a
  // heavily cited scholar's tab ever shows it in latency.
  const patentPmids = scoped.filter((p) => p.patentFamilyCount > 0).map((p) => p.pmid);
  if (patentPmids.length > 0) {
    const links = await db.read.publicationCitingDocument.findMany({
      where: { pmid: { in: patentPmids }, citingDocument: { level: "patent" } },
      select: {
        pmid: true,
        evidence: true,
        citingDocument: {
          select: { id: true, level: true, externalId: true, title: true, year: true, url: true, dedupKey: true, details: true },
        },
      },
    });
    const all = shapeScholarInventions(links);
    report.patents.inventions = all.total;
    report.patents.list = all.items;
    report.patents.dataEnd = await loadPatentDataEnd();
  }

  // The listed papers' WCM authors (either ranking), for the co-author
  // toggle. Unranked rows (position 0, #2227) go last, not first.
  const listed = [...report.papers.rows, ...report.papers.reach];
  const coauthors = await db.read.publicationAuthor.findMany({
    where: {
      pmid: { in: [...new Set(listed.map((p) => p.pmid))] },
      isConfirmed: true,
      scholar: { deletedAt: null },
    },
    select: { pmid: true, position: true, scholar: { select: { cwid: true, preferredName: true } } },
  });
  for (const p of listed) {
    p.wcmAuthors = coauthors
      .filter((a) => a.pmid === p.pmid && a.scholar)
      .sort((a, b) => (a.position || Infinity) - (b.position || Infinity))
      .map((a) => ({ cwid: a.scholar!.cwid, name: a.scholar!.preferredName }));
  }

  // ponytail: `readPolicyCitations` lists the 100 most recent reviews per paper
  // and counts the rest, so the Word document inherits that ceiling.
  await Promise.all(
    report.papers.rows
      .filter((p) => p.authorities + p.guidelines + p.consensus + p.reviews > 0)
      .map(async (p) => {
        const citations = await readPolicyCitations(p.pmid);
        if (citations) {
          p.citing = citations.docs;
          p.reviewTotal = citations.reviewTotal;
        }
      }),
  );
  return { report, articles: rankPapers(scoped) };
}
