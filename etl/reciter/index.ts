/**
 * ReciterDB ETL — Phase 4b.
 *
 * Pulls publications + WCM authorship from ReciterDB's analysis_summary_*
 * tables, filtering to authorships of currently-active scholars. Note:
 * personIdentifier in ReciterDB is the plain CWID (e.g., `alt2016`) with
 * no prefix; the `cwid_` prefix is DynamoDB-specific.
 *
 * Strategy:
 *   1. Read active CWIDs from our DB; prefix with `cwid_` for ReciterDB lookup
 *   2. Batched query of analysis_summary_author for those personIdentifiers
 *   3. Distinct pmids from result; batched query of analysis_summary_article
 *      for metadata (title, journal, year, type, citation count, dates, DOI)
 *   4. Upsert publications keyed on pmid; scoped delete-then-insert of WCM
 *      PublicationAuthor rows for the source PMID set; full wipe of
 *      PublicationScore (no inbound FK, so wipe is local).
 *   5. End-of-run orphan cleanup: delete publications whose pmid is no longer
 *      in the ReCiter source — cascade to publication_topic / publication_author
 *      / grant_publication / publication_score is intentional for those rows.
 *
 * Issue #247: the prior `publication.deleteMany()` wipe cascaded into
 * publication_topic (onDelete: Cascade), silently emptying a table owned by
 * a different ETL (`ReCiterAI-projection`). Idempotent upsert removes the
 * trigger; only genuinely-removed PMIDs cascade now.
 *
 * Author handling:
 *   - The `authors` string from analysis_summary_author is the full ordered
 *     author list (denormalized — same value for all rows of the same pmid).
 *     We store one copy on Publication.authorsString.
 *   - We insert PublicationAuthor rows only for WCM scholars (where cwid is
 *     known). Profile rendering overlays hyperlinks on matching substrings
 *     in authorsString.
 *   - authorPosition values map to isFirst/isLast/isPenultimate (co-first and
 *     co-last authors carry 'first' / 'last' too):
 *       'first'                 -> isFirst
 *       'last'                  -> isLast
 *       'first_and_last' / 'sole' -> both
 *       'penultimate'           -> isPenultimate
 *       anything else           -> middle (no flags)
 *
 * Usage: `npm run etl:reciter`
 */
import { Prisma } from "@/lib/generated/prisma/client";
import { isAbsentValue } from "@/lib/citation";
import { db, disconnect } from "../../lib/db";
import { assertPruneVolume, assertSourceVolume } from "../../lib/etl-guard";
import { markTopicRebuildStarted } from "../../lib/etl-state";
import { repairEncoding, repairEncodingOrNull } from "../../lib/text/repair-encoding";
import {
  publicationSignature,
  planAuthorshipReconcile,
  type IncomingAuthorship,
} from "./change-detection";
import { JOB_RUN_SQL, type JobRunRow, buildJobRunWrites } from "./job-run-mapper";
import { buildMenteeSuggestions } from "./mentee-suggestions";
import { fetchPubmedTitles, isBlankTitle } from "./pubmed-titles";
import { syncPendingMyncbiPmids, syncRejectedPmids } from "./rejected-pmids";
import { closeReciterPool, withReciterConnection } from "@/lib/sources/reciterdb";
import { syncFormerFacultyPapers } from "./former-faculty-papers";
import { externalKey } from "@/lib/pub-key";
import {
  RESEARCH_TYPE_YEARS,
  researchVolumeByCwid,
  type NihTriangleRow,
} from "@/lib/research-type";

type AuthorRow = {
  personIdentifier: string;
  pmid: number;
  authorPosition: string | null;
  authors: string | null;
};

type ArticleRow = {
  pmid: number;
  articleTitle: string;
  journalTitleVerbose: string | null;
  articleYear: number | null;
  publicationTypeCanonical: string | null;
  citationCountScopus: number | null;
  datePublicationAddedToEntrez: string | null;
  doi: string | null;
  pmcid: string | null;
  volume: string | null;
  issue: string | null;
  pages: string | null;
  // #101 downstream: source-prefixed stable id (e.g. "SCOPUS:105037533819") for
  // manually-added external pubs; NULL for PubMed rows.
  article_id: string | null;
};

type AuthorListRow = {
  pmid: number;
  rank: number;
  authorLastName: string | null;
  authorFirstName: string | null;
  personIdentifier: string | null;
};

/** #2581 — a byline for an external record, from `reciterdb.authorship_review`.
 *  `external_id` is BARE numeric ("105037533819") where
 *  `analysis_summary_article.article_id` is prefixed ("SCOPUS:105037533819");
 *  `authors_json` is a JSON array of `{ given, surname }` objects.
 *
 *  `authors_json` is typed `unknown`, not `string`: whether the driver hands
 *  back the raw JSON text or an already-decoded array depends on the column's
 *  declared type upstream, which was never probed.
 *  `composeAuthorStringFromReviewJson` accepts both. */
type AuthorshipReviewRow = { external_id: string; authors_json: unknown };

/** #3259 — a row of `reciterdb.reporting_external_abstracts`. */
type ExternalAbstractRow = { article_id: string; abstract: string | null };

/** #3259 — add external abstracts to the pmid-keyed map, mapping each source-prefixed
 *  article_id back to its synthetic pmid. Returns how many were added. */
export function mergeExternalAbstracts(
  rows: readonly ExternalAbstractRow[],
  pmidByArticleId: ReadonlyMap<string, number>,
  into: Map<number, string>,
): number {
  let n = 0;
  for (const r of rows) {
    const pmid = pmidByArticleId.get(String(r.article_id));
    if (pmid === undefined || !r.abstract) continue;
    into.set(pmid, r.abstract);
    n++;
  }
  return n;
}

type JournalAbbrevRow = {
  pmid: number;
  journalTitleISOabbreviation: string | null;
};

type AbstractRow = { pmid: number; abstractVarchar: string | null };

/** #1567 — eCommons institutional-repository crosswalk from
 *  `reciterdb.ecommons_pmid_link` (columns `pmid`, `ecommonslink`). `pmid` is a
 *  varchar in the source; the mariadb driver returns it as a string, coerced to
 *  a number for the map key like every other pmid keyed read here. */
type EcommonsRow = { pmid: number; ecommonslink: string | null };

/** #917 v6 — NIH iCite bibliometrics from `reciterdb.analysis_nih` (keyed by pmid).
 *  `relative_citation_ratio` is the field- and time-normalized influence figure used by
 *  the NIH-biosketch impact grounding; `nih_percentile` and the iCite `citation_count`
 *  pair with it. Columns confirmed via `DESCRIBE analysis_nih`. */
type NihRow = NihTriangleRow & {
  pmid: number;
  relative_citation_ratio: number | null;
  nih_percentile: number | null;
  citation_count: number | null;
};

type KeywordRow = { pmid: number; keyword: string; ui: string | null };
type MeshKeyword = { ui: string | null; label: string };

/**
 * Issue #89 — derive PubMed-style initials ("GA", "JWF") from a full
 * first-name string ("G A", "James W F", "Jean-Marc"). Drops dots and
 * splits on whitespace + hyphens so compound names get one initial per
 * part. Empty input → empty string.
 */
function deriveInitials(firstName: string | null | undefined): string {
  if (!firstName) return "";
  return firstName
    .replace(/\./g, "")
    .split(/[\s\-]+/)
    .filter(Boolean)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
}

/**
 * Compose PubMed-style author list from per-rank rows. Output:
 * `Lastname I, Lastname IJ, Lastname I` — the format Vancouver expects.
 */
function composeAuthorString(rows: AuthorListRow[]): string | null {
  if (rows.length === 0) return null;
  const sorted = [...rows].sort((a, b) => a.rank - b.rank);
  const tokens: string[] = [];
  for (const r of sorted) {
    const last = (r.authorLastName ?? "").trim();
    const initials = deriveInitials(r.authorFirstName);
    if (!last) continue;
    tokens.push(initials ? `${last} ${initials}` : last);
  }
  return tokens.length > 0 ? tokens.join(", ") : null;
}

/**
 * Issue #2581 — compose the same `Lastname I, Lastname IJ` string as
 * {@link composeAuthorString}, but from an `authorship_review.authors_json`
 * value: a JSON array whose elements carry exactly `given` and `surname`.
 * External (non-PubMed) records have no rows in analysis_summary_author_list /
 * analysis_summary_author at all, so this is their only byline source.
 *
 * Never throws. A byline is cosmetic — a malformed or non-array `authors_json`,
 * or an element with no surname, must not take down the nightly publication
 * upsert — so a bad value yields null and a bad element is skipped, leaving the
 * `??` chain at the call site to fall through to null.
 */
export function composeAuthorStringFromReviewJson(authorsJson: unknown): string | null {
  if (authorsJson == null || authorsJson === "") return null;
  // Accepts BOTH shapes on purpose. The column may hand back a JSON string, or —
  // if reciterdb types it JSON and the mariadb driver decodes it — an already
  // parsed array. Assuming `string` would make JSON.parse throw on every row and
  // return null corpus-wide, which reads as "the data isn't there" rather than
  // as a bug. The probe measured the JSON's shape, never the driver's JS type.
  let parsed: unknown = authorsJson;
  if (typeof authorsJson === "string") {
    try {
      parsed = JSON.parse(authorsJson);
    } catch {
      return null;
    }
  }
  if (!Array.isArray(parsed)) return null;
  const tokens: string[] = [];
  for (const el of parsed) {
    const author = el as { given?: unknown; surname?: unknown } | null;
    const last = typeof author?.surname === "string" ? author.surname.trim() : "";
    if (!last) continue;
    const initials = deriveInitials(typeof author?.given === "string" ? author.given : null);
    tokens.push(initials ? `${last} ${initials}` : last);
  }
  return tokens.length > 0 ? tokens.join(", ") : null;
}

/** #2581 — the external sources whose bylines come from `authorship_review`:
 *  the `analysis_summary_article.article_id` prefix and the `source` value the
 *  bare `external_id` is stored under. Each prefix is only ever looked up under
 *  its own source. */
export const REVIEW_BYLINE_SOURCES = [
  { prefix: "SCOPUS:", source: "scopus", guarded: true },
  { prefix: "OPENALEX:", source: "openalex", guarded: true },
  // PM #1060 — "CROSSREF:" + the lowercased DOI. No AAR lane writes `crossref`
  // review rows today, so this finds a byline only once reciterdb stores one.
  // ponytail: unguarded while no lane exists — `incoming` is always 0, so any
  // CROSSREF row holding a byline from the PubMed author list tripped the volume
  // guard and failed the whole nightly (11-08..11-11). Flip to true once an AAR
  // lane writes crossref review rows.
  { prefix: "CROSSREF:", source: "crossref", guarded: false },
] as const;

/** Every source prefix an external (non-PubMed) `Publication.pmid` key carries. */
export const EXTERNAL_PMID_PREFIXES = ["OPENALEX:", "SCOPUS:", "CROSSREF:"] as const;

/** #2581 — bare external_id → synthetic pmid, for the article_ids carrying
 *  `prefix` only. An id under any other prefix (or none) is left out, so a bare
 *  OpenAlex id never reaches the `source = 'scopus'` query or vice versa. */
export function reviewBareIdsForSource(
  articleIdByPmid: ReadonlyMap<number, string>,
  prefix: string,
): Map<string, number> {
  const out = new Map<string, number>();
  for (const [pmid, articleId] of articleIdByPmid) {
    if (!articleId.startsWith(prefix)) continue;
    out.set(articleId.slice(prefix.length), pmid);
  }
  return out;
}

const IN_BATCH = 500; // batch size for IN (...) clauses
const INSERT_BATCH = 1000;

function chunks<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

function classifyPosition(pos: string | null): {
  isFirst: boolean;
  isLast: boolean;
  isPenultimate: boolean;
} {
  if (!pos) return { isFirst: false, isLast: false, isPenultimate: false };
  const p = pos.toLowerCase().trim();
  if (p === "first") return { isFirst: true, isLast: false, isPenultimate: false };
  if (p === "last") return { isFirst: false, isLast: true, isPenultimate: false };
  if (p === "first_and_last" || p === "first-and-last" || p === "sole" || p === "only") {
    return { isFirst: true, isLast: true, isPenultimate: false };
  }
  if (p === "penultimate" || p === "second_to_last" || p === "second-to-last") {
    return { isFirst: false, isLast: false, isPenultimate: true };
  }
  return { isFirst: false, isLast: false, isPenultimate: false };
}

function parseDate(s: string | null): Date | null {
  if (!s) return null;
  // Common formats in ReciterDB: 'YYYY-MM-DD' or full timestamps. Date constructor handles both.
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

function countAuthors(authorsString: string | null): number {
  if (!authorsString) return 0;
  // Authors are typically comma-separated. Trim trailing punctuation.
  return authorsString
    .split(/,\s*/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0).length;
}

/**
 * #1052 — which scholars' authorships flow into PublicationAuthor. The active,
 * non-deleted set (existing behavior) UNION every doctoral student, including
 * soft-deleted ones (roleCategory prefix `doctoral_student`). Student author
 * rows must be ingested so non-linked student co-authors still chip on a
 * mentor's profile (#1026), and must survive the scoped per-pmid
 * delete/recreate below.
 *
 * The doctoral-student branch deliberately carries NO `status` gate: the
 * `status` column is corrupt for many students, and gating on it is the #1050
 * bug. This widening grants author rows ONLY — no profile, search, or facet
 * presence keys off this set. Genuine takedowns stay enforced downstream:
 * soft-deleted students remain gated by `deletedAt` + `isPubliclyDisplayed` at
 * display time (#1050).
 */
export const INGESTION_SCHOLAR_WHERE: Prisma.ScholarWhereInput = {
  OR: [
    { deletedAt: null, status: "active" },
    { roleCategory: { startsWith: "doctoral_student" } },
  ],
};

export type AuthorshipRow = {
  pmid: string;
  cwid: string;
  position: number;
  totalAuthors: number;
  isFirst: boolean;
  isLast: boolean;
  isPenultimate: boolean;
  isConfirmed: boolean;
};

/**
 * Build the PublicationAuthor rows from ReciterDB authorship rows, keeping only
 * authorships whose CWID is in the ingestion set (see INGESTION_SCHOLAR_WHERE).
 * Pure — no DB access — so the #1052 invariant (a soft-deleted doctoral-student
 * co-author in `ourCwidSet` still yields an author row) is unit-testable.
 */
export function buildAuthorshipRows(
  authorRows: AuthorRow[],
  ourCwidSet: Set<string>,
  rankByPmidCwid: Map<string, number>,
  totalAuthorsByPmidFromList: Map<number, number>,
  // Re-keys an external pmid to its stable article_id so PublicationAuthor.pmid
  // matches Publication.pmid. Defaults to identity (String) — the rank/total
  // lookups below still use the raw synthetic pmid they were built with.
  keyForPmid: (pmid: number) => string = String,
): AuthorshipRow[] {
  const authorshipRows: AuthorshipRow[] = [];

  for (const r of authorRows) {
    const cwid = r.personIdentifier;
    // Skip authorships whose CWID isn't in the ingestion set.
    if (!ourCwidSet.has(cwid)) continue;

    const flags = classifyPosition(r.authorPosition);
    // Issue #132 — prefer the per-pmid rank from analysis_summary_author_list
    // (1..N, matches PubMed author position). Fall back to the categorical
    // authorPosition in analysis_summary_author when no list row is matched
    // (very rare; produces middle-author position=0 like the old code path).
    const totalFromList = totalAuthorsByPmidFromList.get(Number(r.pmid));
    const total = totalFromList ?? (countAuthors(r.authors) || 1);
    const rank = rankByPmidCwid.get(`${r.pmid}|${cwid}`);
    const position = rank
      ?? (flags.isFirst ? 1 : flags.isLast ? total : flags.isPenultimate ? Math.max(1, total - 1) : 0);
    // The rank orders the byline; ReCiter's authorPosition also credits equal
    // contributors contiguous with the first or last author, so either one counts.
    const isFirst = rank === 1 || flags.isFirst;
    const isLast = rank === total || flags.isLast;
    const isPenultimate =
      rank !== undefined ? total >= 2 && rank === total - 1 : flags.isPenultimate;

    authorshipRows.push({
      pmid: keyForPmid(Number(r.pmid)),
      cwid,
      position,
      totalAuthors: total,
      isFirst,
      isLast,
      isPenultimate,
      isConfirmed: true,
    });
  }

  return authorshipRows;
}

/**
 * Mirror reciterdb's finished cluster-job runs (`job_run`) into `etl_run`, so
 * /edit/etl-status grades the jobs that fill reciterdb and not only our copy of
 * it. See ./job-run-mapper.ts. Idempotent: a deterministic id + skipDuplicates.
 */
async function mirrorJobRuns() {
  const rows = await withReciterConnection(
    async (conn) => (await conn.query(JOB_RUN_SQL)) as JobRunRow[],
  );
  const { writes, unknownJobs } = buildJobRunWrites(rows);
  if (unknownJobs.length > 0) {
    console.warn(`[job-runs] unmapped job_run.job (not mirrored): ${unknownJobs.join(", ")}`);
  }
  const { count } = await db.write.etlRun.createMany({ data: writes, skipDuplicates: true });
  console.log(`[job-runs] ${rows.length} finished runs read, ${count} new`);
}

async function main() {
  const start = Date.now();

  // Best-effort, and BEFORE the load on purpose: after it, a night the load
  // fails would also skip this and age every mirrored job for a reason that has
  // nothing to do with the jobs. Also fails soft until reciterdb has the table.
  try {
    await mirrorJobRuns();
  } catch (err) {
    console.error("[job-runs] failed (non-fatal):", err instanceof Error ? err.message : err);
  }

  const run = await db.write.etlRun.create({
    data: { source: "ReCiter", status: "running" },
  });

  // #118 — open the reciter→dynamodb consistency window. The publication
  // rewrite below leaves topic data transiently incomplete until the dynamodb
  // ETL finishes; the profile Topics section masks it with a placeholder.
  await markTopicRebuildStarted();

  try {
    // 1. Ingestion scholar CWIDs from our DB (active scholars + all doctoral
    //    students incl. soft-deleted — see INGESTION_SCHOLAR_WHERE / #1052).
    console.log("Loading ingestion CWIDs from local DB...");
    const ourScholars = await db.write.scholar.findMany({
      where: INGESTION_SCHOLAR_WHERE,
      select: { cwid: true },
    });
    const ourCwidSet = new Set(ourScholars.map((s) => s.cwid));
    const cwidList = Array.from(ourCwidSet);
    console.log(`Querying ReciterDB for ${cwidList.length} ingestion CWIDs...`);

    // 2. Batched fetch of authorship rows for our scholars
    const authorRows: AuthorRow[] = [];
    for (const batch of chunks(cwidList, IN_BATCH)) {
      await withReciterConnection(async (conn) => {
        const rows = (await conn.query(
          `SELECT personIdentifier, pmid, authorPosition, authors
           FROM analysis_summary_author
           WHERE personIdentifier IN (?)`,
          [batch],
        )) as AuthorRow[];
        authorRows.push(...rows);
      });
    }
    console.log(`Got ${authorRows.length} authorship rows.`);

    // 3. Distinct pmids; batched fetch of article metadata
    const distinctPmids = Array.from(new Set(authorRows.map((r) => Number(r.pmid))));
    console.log(`Distinct pmids: ${distinctPmids.length}; fetching article metadata...`);

    const articleByPmid = new Map<number, ArticleRow>();
    for (const batch of chunks(distinctPmids, IN_BATCH)) {
      await withReciterConnection(async (conn) => {
        const rows = (await conn.query(
          `SELECT pmid, articleTitle, journalTitleVerbose, articleYear,
                  publicationTypeCanonical, citationCountScopus,
                  datePublicationAddedToEntrez, doi, pmcid,
                  volume, issue, pages, article_id
           FROM analysis_summary_article
           WHERE pmid IN (?)`,
          [batch],
        )) as ArticleRow[];
        for (const a of rows) articleByPmid.set(Number(a.pmid), a);
      });
    }
    console.log(`Got ${articleByPmid.size} article rows.`);

    // External-source pubs (ReCiterDB #101) arrive with a synthetic NEGATIVE pmid
    // that reciterdb recomputes every nightly rebuild and shifts whenever the
    // curated external set changes. Key them on the stable, source-prefixed
    // article_id instead (e.g. "SCOPUS:105037533819") so an external pub's SPS
    // identity and detail URL don't churn. PubMed rows keep their real pmid.
    // publication.pmid is VarChar(32): externalKey() keeps ids that fit, hashes a
    // longer CROSSREF:<doi> id (PM #1060), and returns null for anything else over 32.
    // ponytail: a non-Crossref id >32 chars keeps the synthetic pmid; widen to VarChar(96) if one appears.
    const articleIdByPmid = new Map<number, string>();
    for (const a of articleByPmid.values()) {
      if (a.article_id == null) continue;
      const key = externalKey(a.article_id);
      if (key) {
        articleIdByPmid.set(Number(a.pmid), key);
      } else {
        console.warn(
          `External article_id > 32 chars; keeping synthetic pmid ${a.pmid}: ${a.article_id}`,
        );
      }
    }
    // Re-key an external pmid to its stable article_id; PubMed pmids pass through.
    const pubKey = (pmid: number): string =>
      articleIdByPmid.get(pmid) ?? String(pmid);

    // #2209 — ReCiterDB delivers a BLANK articleTitle for PubMed records whose
    // <ArticleTitle> carries a self-closing inline tag (`…extracellular NAD<sup/>.`),
    // which rendered as an empty, unlabeled publication row on 4 public profiles.
    // PubMed still has the title, so recover it from ESummary for exactly those
    // pmids; a converged corpus makes zero network calls. NON-FATAL by design:
    // E-utilities is a public third party and this is a cosmetic repair on a
    // handful of rows — a failure must never take down the nightly's publication
    // upsert, so the affected rows just fall through to the placeholder below.
    const blankTitlePmids = Array.from(articleByPmid.values())
      .filter((a) => a.article_id == null && isBlankTitle(a.articleTitle))
      .map((a) => Number(a.pmid));
    let recoveredTitles = new Map<number, string>();
    if (blankTitlePmids.length > 0) {
      console.log(
        `${blankTitlePmids.length} article(s) have a blank upstream title; asking PubMed...`,
      );
      try {
        recoveredTitles = await fetchPubmedTitles(blankTitlePmids, {
          apiKey: process.env.NCBI_API_KEY,
        });
        console.log(`Recovered ${recoveredTitles.size} title(s) from PubMed.`);
      } catch (err) {
        console.warn(
          `Title recovery from PubMed failed (continuing with placeholders): ${String(err)}`,
        );
      }
    }

    // ReciterDB's analysis_summary_* tables are themselves rebuilt nightly; a
    // read overlapping that rebuild (or an auth-scope change) succeeds with a
    // truncated set. The corpus only grows in normal operation, so a >20%
    // shrink vs what we already hold means a bad read — abort before the
    // publication_score wipe / authorship rewrite / orphan prune below.
    assertSourceVolume("reciter:publications", {
      incoming: articleByPmid.size,
      existing: await db.write.publication.count(),
      maxDropPct: 20,
    });

    // Issue #21 — pull abstracts for the same pmid set so the search-index
    // ETL can emit a `publicationAbstracts` field on each people document.
    // We use `abstractVarchar` (already capped at 15000 chars at the
    // source) rather than the unbounded `abstract` blob.
    const abstractByPmid = new Map<number, string>();
    for (const batch of chunks(distinctPmids, IN_BATCH)) {
      await withReciterConnection(async (conn) => {
        const rows = (await conn.query(
          `SELECT pmid, abstractVarchar
           FROM reporting_abstracts
           WHERE pmid IN (?) AND abstractVarchar IS NOT NULL AND abstractVarchar <> ''`,
          [batch],
        )) as AbstractRow[];
        for (const a of rows) {
          if (a.abstractVarchar) abstractByPmid.set(Number(a.pmid), a.abstractVarchar);
        }
      });
    }
    console.log(`Got ${abstractByPmid.size} abstracts.`);

    // #3259 — external pubs (OPENALEX:, later SCOPUS:) have no reporting_abstracts row;
    // ReciterDB keeps theirs in reporting_external_abstracts, keyed by article_id.
    // Best-effort per batch like the review bylines: a missing table or grant degrades
    // to "no abstract", and the per-source guard below stops a failed read from
    // nulling abstracts stored on earlier runs.
    {
      const pmidByArticleId = new Map<string, number>();
      for (const [pmid, articleId] of articleIdByPmid) pmidByArticleId.set(articleId, pmid);
      let externalCount = 0;
      for (const batch of chunks([...pmidByArticleId.keys()], IN_BATCH)) {
        try {
          await withReciterConnection(async (conn) => {
            const rows = (await conn.query(
              `SELECT article_id, abstract
                 FROM reporting_external_abstracts
                WHERE article_id IN (?) AND abstract IS NOT NULL AND abstract <> ''`,
              [batch],
            )) as ExternalAbstractRow[];
            externalCount += mergeExternalAbstracts(rows, pmidByArticleId, abstractByPmid);
          });
        } catch (err) {
          console.warn(
            `reporting_external_abstracts fetch failed for a batch (continuing without): ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }
      }
      console.log(`Got ${externalCount} external abstracts.`);
      assertSourceVolume("reciter:external-abstracts", {
        incoming: externalCount,
        existing: await db.write.publication.count({
          where: {
            abstract: { not: null },
            OR: EXTERNAL_PMID_PREFIXES.map((prefix) => ({ pmid: { startsWith: prefix } })),
          },
        }),
        maxDropPct: 30,
      });
    }

    // Empty-but-reachable secondary tables would mass-null their enrichment
    // column via the unconditional upsert below (same truncated-read fragility
    // as the primary guard above). Compare each map against the rows whose
    // value it is about to overwrite; bootstrap (0 existing) passes.
    assertSourceVolume("reciter:abstracts", {
      incoming: abstractByPmid.size,
      existing: await db.write.publication.count({ where: { abstract: { not: null } } }),
      maxDropPct: 30,
    });

    // #917 v6 — NIH iCite bibliometrics (RCR / NIH percentile / iCite citation count) for the
    // same pmid set, from `reciterdb.analysis_nih`. Rides this weekly refresh so the biosketch
    // impact grounding has the field-normalized figure. Best-effort per batch: a missing or
    // empty `analysis_nih` simply leaves the columns null (the biosketch then grounds impact on
    // the Scopus `citationCount` it already has), so a sparse source never breaks the run.
    const nihByPmid = new Map<number, NihRow>();
    for (const batch of chunks(distinctPmids, IN_BATCH)) {
      try {
        await withReciterConnection(async (conn) => {
          const rows = (await conn.query(
            `SELECT pmid, relative_citation_ratio, nih_percentile, citation_count,
                    year, is_research_article, is_clinical, human, animal, molecular_cellular
             FROM analysis_nih
             WHERE pmid IN (?)`,
            [batch],
          )) as NihRow[];
          for (const n of rows) nihByPmid.set(Number(n.pmid), n);
        });
      } catch (err) {
        console.warn(
          `analysis_nih fetch failed for a batch (continuing without RCR for it): ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }
    console.log(`Got ${nihByPmid.size} NIH iCite rows.`);

    // The best-effort per-batch catch above means a dead or emptied
    // analysis_nih arrives here as a near-empty map — which would null
    // RCR / nihPercentile / citedByCount corpus-wide. Guard on volume.
    assertSourceVolume("reciter:nih-bibliometrics", {
      incoming: nihByPmid.size,
      existing: await db.write.publication.count({
        where: { relativeCitationRatio: { not: null } },
      }),
      maxDropPct: 30,
    });

    // #1567 — eCommons institutional-repository handle URLs for the same pmid
    // set, from `reciterdb.ecommons_pmid_link` (pmid → ecommonslink). Rides this
    // weekly refresh so a publication deposited in Cornell's eCommons gets an
    // "eCommons" linkout on its card/modal. Best-effort per batch (mirrors the
    // analysis_nih fallback above): a missing or unreadable crosswalk simply
    // leaves `ecommonsLink` null — the linkout just doesn't render — so it never
    // fails the run (issue #1567 AC). Deliberately NO assertSourceVolume guard:
    // this is a pure linkout enrichment, and the AC requires a failed/empty read
    // to degrade to null rather than abort. One handle per pmid in practice;
    // keep the first non-empty sighting defensively.
    const ecommonsLinkByPmid = new Map<number, string>();
    for (const batch of chunks(distinctPmids, IN_BATCH)) {
      try {
        await withReciterConnection(async (conn) => {
          const rows = (await conn.query(
            `SELECT pmid, ecommonslink
             FROM ecommons_pmid_link
             WHERE pmid IN (?) AND ecommonslink IS NOT NULL AND ecommonslink <> ''`,
            [batch],
          )) as EcommonsRow[];
          for (const r of rows) {
            const key = Number(r.pmid);
            if (!ecommonsLinkByPmid.has(key) && r.ecommonslink) {
              ecommonsLinkByPmid.set(key, r.ecommonslink);
            }
          }
        });
      } catch (err) {
        console.warn(
          `ecommons_pmid_link fetch failed for a batch (continuing without eCommons links for it): ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }
    console.log(`Got ${ecommonsLinkByPmid.size} eCommons links.`);

    // Issue #89 — full author list for the Word bibliography. We pull
    // structured per-rank rows from analysis_summary_author_list (which
    // has full first names like "Gregory A") so we can derive proper
    // PubMed initials ("GA") rather than relying on the truncated
    // single-letter form in analysis_summary_author_all.
    const authorRowsByPmid = new Map<number, AuthorListRow[]>();
    for (const batch of chunks(distinctPmids, IN_BATCH)) {
      await withReciterConnection(async (conn) => {
        const rows = (await conn.query(
          `SELECT pmid, rank, authorLastName, authorFirstName, personIdentifier
             FROM analysis_summary_author_list
            WHERE pmid IN (?)`,
          [batch],
        )) as AuthorListRow[];
        for (const r of rows) {
          const key = Number(r.pmid);
          const list = authorRowsByPmid.get(key) ?? [];
          list.push(r);
          authorRowsByPmid.set(key, list);
        }
      });
    }
    // Issue #132 — analysis_summary_author only carries a categorical
    // authorPosition ('first' / 'last' / 'penultimate' / NULL), so middle
    // authors all collapse to position=0 and chip rows can't be ordered by
    // PubMed rank. analysis_summary_author_list carries the real numeric
    // rank (1..N) plus personIdentifier for matched WCM authors, so we
    // build a (pmid, cwid) → rank map and a totalAuthors-per-pmid count
    // to drive PublicationAuthor.position downstream.
    const rankByPmidCwid = new Map<string, number>();
    const totalAuthorsByPmidFromList = new Map<number, number>();
    for (const [pmid, rows] of authorRowsByPmid) {
      totalAuthorsByPmidFromList.set(pmid, rows.length);
      for (const r of rows) {
        const cwid = (r.personIdentifier ?? "").trim();
        if (!cwid) continue;
        const key = `${pmid}|${cwid}`;
        const prior = rankByPmidCwid.get(key);
        if (prior === undefined || (typeof r.rank === "number" && r.rank < prior)) {
          rankByPmidCwid.set(key, r.rank);
        }
      }
    }
    const fullAuthorsByPmid = new Map<number, string>();
    for (const [pmid, rows] of authorRowsByPmid) {
      const composed = composeAuthorString(rows);
      if (composed) fullAuthorsByPmid.set(pmid, composed);
    }
    console.log(`Got ${fullAuthorsByPmid.size} full-author strings.`);

    // An empty analysis_summary_author_list would null fullAuthorsString everywhere.
    assertSourceVolume("reciter:full-author-lists", {
      incoming: fullAuthorsByPmid.size,
      existing: await db.write.publication.count({
        where: { fullAuthorsString: { not: null } },
      }),
      maxDropPct: 30,
    });

    // #2581 — external (non-PubMed) records have NO byline: their author names
    // are in neither analysis_summary_author_list nor analysis_summary_author,
    // the two tables read above, so ~3,310 rows land with both authorsString and
    // fullAuthorsString null. The names DO exist in
    // `reciterdb.authorship_review.authors_json`, so compose the byline there.
    //
    // The join is NOT on raw values: `analysis_summary_article.article_id` is
    // source-PREFIXED ("SCOPUS:105037533819") while `authorship_review.external_id`
    // is BARE numeric ("105037533819") — all 10,527 scopus rows are bare, and
    // `LIKE 'SCOPUS:%'` matches none of them, so a raw join returns zero rows.
    // Each prefix is stripped only for its own source and the query is pinned to
    // that source: a bare id from one source could collide with another's.
    //
    // OpenAlex works (conference abstracts, preprints) accepted from the
    // AAR openalex lane arrive as "OPENALEX:W4401234567" with a bare "W4401234567"
    // external_id, and the producer (aar_universe_openalex.py) writes authors_json
    // in the same `{ given, surname }` shape as the Scopus lane.
    //
    // Best-effort per batch, matching the analysis_nih and ecommons_pmid_link
    // reads above. `authorship_review` is curator state owned by the AAR
    // pipeline — not one of the reporting tables this ETL has always read — so
    // an ungranted SELECT or a rename upstream must degrade to "no byline"
    // rather than throw out of main() and take down the publication upsert this
    // block sits in front of. A byline is cosmetic; the corpus is not.
    const reviewAuthorsByPmid = new Map<number, string>();
    for (const { prefix, source, guarded } of REVIEW_BYLINE_SOURCES) {
      const pmidByBareId = reviewBareIdsForSource(articleIdByPmid, prefix);
      const authorsByPmid = new Map<number, string>();
      for (const batch of chunks(Array.from(pmidByBareId.keys()), IN_BATCH)) {
        try {
          await withReciterConnection(async (conn) => {
            const rows = (await conn.query(
              `SELECT external_id, authors_json
                 FROM authorship_review
                WHERE source = ? AND external_id IN (?)
                      AND authors_json IS NOT NULL AND authors_json <> ''`,
              [source, batch],
            )) as AuthorshipReviewRow[];
            for (const r of rows) {
              // One row per author-under-review, so one article matches several
              // rows (40 sampled articles → 50 rows). A probe found ZERO articles
              // whose rows disagree on authors_json, so the first sighting wins —
              // do not concatenate. `status` describes the review, not the byline,
              // so it is deliberately not filtered on.
              const pmid = pmidByBareId.get(String(r.external_id));
              if (pmid === undefined || authorsByPmid.has(pmid)) continue;
              const composed = composeAuthorStringFromReviewJson(r.authors_json);
              if (composed) authorsByPmid.set(pmid, composed);
            }
          });
        } catch (err) {
          console.warn(
            `authorship_review fetch failed for a ${source} batch (continuing without a byline for it): ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }
      }
      console.log(`Got ${authorsByPmid.size} ${source} review bylines.`);

      // The per-batch catch above, plus an emptied or rebuilt authorship_review,
      // both arrive here as a near-empty map — and this map is NOT write-safe just
      // because it is read behind a `??`. `publicationSignature` hashes both
      // authorsString and fullAuthorsString, and the upsert below writes every
      // changed row unconditionally, so a byline this ETL stored last night is
      // overwritten with NULL tonight the moment the map loses its entry. That is
      // exactly the wipe every assertSourceVolume above prevents. `existing`
      // counts only the rows this source owns — its prefixed pmids — so neither a
      // healthy PubMed corpus nor the other review source can mask a total loss
      // of this one. Guarded per source, before the merge, for the same reason.
      if (guarded) {
        assertSourceVolume(`reciter:${source}-review-bylines`, {
          incoming: authorsByPmid.size,
          existing: await db.write.publication.count({
            where: { pmid: { startsWith: prefix }, authorsString: { not: null } },
          }),
          maxDropPct: 30,
        });
      }
      for (const [pmid, byline] of authorsByPmid) reviewAuthorsByPmid.set(pmid, byline);
    }

    // Book citation fields (ISBN, publisher) for external records, from
    // reciterdb.external_article (ReCiterDB v3.5), keyed by the prefixed article_id.
    // Best-effort like the review bylines: before v3.5 the columns don't exist and
    // the query fails, which leaves both fields null rather than failing the run.
    // ponytail: no assertSourceVolume — a lost read nulls these two citation
    // fields for a night, and the next good run restores them.
    const bookFieldsByPmid = new Map<number, { isbn: string | null; publisher: string | null }>();
    const pmidByArticleId = new Map<string, number>();
    // The RAW article_id, not articleIdByPmid's key: that one is hashed for a long CROSSREF id.
    for (const a of articleByPmid.values()) {
      if (a.article_id != null) pmidByArticleId.set(a.article_id, Number(a.pmid));
    }
    for (const batch of chunks(Array.from(pmidByArticleId.keys()), IN_BATCH)) {
      try {
        await withReciterConnection(async (conn) => {
          const rows = (await conn.query(
            `SELECT article_id, MAX(isbn) AS isbn, MAX(publisher) AS publisher
               FROM external_article
              WHERE article_id IN (?) AND suppressed = 0
                    AND (isbn IS NOT NULL OR publisher IS NOT NULL)
              GROUP BY article_id`,
            [batch],
          )) as Array<{ article_id: string; isbn: string | null; publisher: string | null }>;
          for (const r of rows) {
            const pmid = pmidByArticleId.get(r.article_id);
            if (pmid !== undefined) bookFieldsByPmid.set(pmid, { isbn: r.isbn, publisher: r.publisher });
          }
        });
      } catch (err) {
        console.warn(
          `external_article book fields unavailable for a batch (continuing without them): ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }
    console.log(`Got book fields for ${bookFieldsByPmid.size} external records.`);

    // Issue #89 — NLM journal abbreviation. person_article carries the
    // ISO abbreviation per pmid (despite the name, it's the NLM-style
    // form: "Proc Natl Acad Sci U S A"). Distinct per pmid; pick first
    // non-null sighting.
    const journalAbbrevByPmid = new Map<number, string>();
    for (const batch of chunks(distinctPmids, IN_BATCH)) {
      await withReciterConnection(async (conn) => {
        const rows = (await conn.query(
          `SELECT DISTINCT pmid, journalTitleISOabbreviation
             FROM person_article
            WHERE pmid IN (?) AND journalTitleISOabbreviation IS NOT NULL
                  AND journalTitleISOabbreviation <> ''`,
          [batch],
        )) as JournalAbbrevRow[];
        for (const r of rows) {
          const key = Number(r.pmid);
          if (journalAbbrevByPmid.has(key)) continue;
          if (r.journalTitleISOabbreviation) {
            journalAbbrevByPmid.set(key, r.journalTitleISOabbreviation);
          }
        }
      });
    }
    console.log(`Got ${journalAbbrevByPmid.size} journal abbreviations.`);

    // An empty person_article would null journalAbbrev everywhere.
    assertSourceVolume("reciter:journal-abbrevs", {
      incoming: journalAbbrevByPmid.size,
      existing: await db.write.publication.count({ where: { journalAbbrev: { not: null } } }),
      maxDropPct: 30,
    });

    // Issue #73 — pull MeSH keywords for the same pmid set so the profile
    // loader can derive the Topics section without a runtime join. Keywords
    // are per-PMID, not per-(person, pmid) — verified that all persons
    // sharing a pmid have identical keyword sets — so we drop the
    // personIdentifier dimension here. Join `mesh.Label` to attach the
    // descriptor UI; ~1 in 1000 labels don't resolve and are stored with
    // ui = null.
    const keywordsByPmid = new Map<number, MeshKeyword[]>();
    for (const batch of chunks(distinctPmids, IN_BATCH)) {
      await withReciterConnection(async (conn) => {
        const rows = (await conn.query(
          `SELECT DISTINCT k.pmid, k.keyword, m.DescriptorUI AS ui
             FROM person_article_keyword k
             LEFT JOIN mesh m ON m.Label = k.keyword
            WHERE k.pmid IN (?)`,
          [batch],
        )) as KeywordRow[];
        for (const r of rows) {
          const key = Number(r.pmid);
          const list = keywordsByPmid.get(key) ?? [];
          list.push({ ui: r.ui ?? null, label: r.keyword });
          keywordsByPmid.set(key, list);
        }
      });
    }
    console.log(`Got keywords for ${keywordsByPmid.size} pmids.`);

    // An empty person_article_keyword would wipe meshTerms (→ DbNull) everywhere.
    assertSourceVolume("reciter:mesh-keywords", {
      incoming: keywordsByPmid.size,
      existing: await db.write.publication.count({
        where: { meshTerms: { not: Prisma.AnyNull } },
      }),
      maxDropPct: 30,
    });

    // First-seen authors string per pmid (denormalized, same per row).
    const authorsStringByPmid = new Map<number, string>();
    for (const r of authorRows) {
      const key = Number(r.pmid);
      if (!authorsStringByPmid.has(key) && r.authors) {
        authorsStringByPmid.set(key, r.authors);
      }
    }

    // 4. Build the source publication set. Issue #247: we no longer wipe the
    //    publication table — that cascaded into publication_topic (owned by
    //    the ReCiterAI-projection ETL). PublicationScore is still safe to wipe
    //    because nothing FKs to it.
    console.log("Wiping publication_score (no inbound FK)...");
    await db.write.publicationScore.deleteMany();

    const pubRows = Array.from(articleByPmid.values()).map((a) => {
      // #2581 — FALLBACK ONLY, never an override: a PubMed-derived byline always
      // wins, and the Scopus map is empty for every PubMed row anyway. Filling
      // authorsString matters as much as fullAuthorsString below — the profile
      // and topic pages read authorsString, so filling only the latter would fix
      // the CV and .docx exports while leaving the visible profile byline blank.
      // The composed string carries no `((...))` WCM author markers: the PubMed
      // path adds those from a signal authors_json does not have, so these rows
      // simply render unbolded.
      // ponytail: hard-truncated to the column width. `authorsString` is
      // VarChar(2000) while `fullAuthorsString` below is Text — the PubMed value
      // fits only because it arrives already truncated upstream, a property the
      // composed Scopus string does not share (Scopus COMPLETE returns up to 100
      // authors). Without the cap, one hyperauthorship record raises MySQL 1406
      // under STRICT_TRANS_TABLES and fails the nightly deterministically, every
      // night, until someone edits the row by hand. Widen the column if a
      // mid-name cut ever matters; the untruncated list is in fullAuthorsString.
      const reviewByline = reviewAuthorsByPmid.get(Number(a.pmid)) ?? null;
      const authorsString =
        authorsStringByPmid.get(Number(a.pmid)) ?? reviewByline?.slice(0, 2000) ?? null;
      const nih = nihByPmid.get(Number(a.pmid));
      return {
        pmid: pubKey(Number(a.pmid)),
        // cp1252 mojibake / zero-width junk arrives with the source title and
        // abstract and renders as a black box. Repaired here, at the boundary:
        // the signature diff below then rewrites any already-stored dirty row on
        // the next run, so no separate backfill is needed for these two columns.
        //
        // #2209 — the fallback chain is upstream title → PubMed ESummary →
        // placeholder. The old `??` only caught NULL, and what ReCiterDB actually
        // sends for a `<sup/>` title is an EMPTY STRING, which sailed past it and
        // stored a blank title that rendered as an unlabeled row. `isBlankTitle`
        // closes that; the placeholder now only survives for a pub PubMed cannot
        // name (external-source rows, or E-utilities unreachable this run).
        title: repairEncoding(
          !isBlankTitle(a.articleTitle)
            ? a.articleTitle
            : (recoveredTitles.get(Number(a.pmid)) ?? `(untitled, pmid ${a.pmid})`),
        ),
        authorsString,
        // An external row with no review byline (Crossref books/OpenAlex) still has the
        // reciterdb v3.5 byline in analysis_summary_author.authors -> authorsString.
        // Without this fallback the profile shows the byline but the modal shows none.
        fullAuthorsString: fullAuthorsByPmid.get(Number(a.pmid)) ?? reviewByline ?? authorsString,
        journal: a.journalTitleVerbose,
        year: a.articleYear,
        publicationType: a.publicationTypeCanonical,
        citationCount: a.citationCountScopus ?? 0,
        // #917 v6 — NIH iCite bibliometrics for the biosketch impact grounding (null when the
        // pmid has no analysis_nih row yet). Spread into the upsert with the rest of pubRows.
        relativeCitationRatio: nih?.relative_citation_ratio ?? null,
        nihPercentile: nih?.nih_percentile ?? null,
        citedByCount: nih?.citation_count ?? null,
        dateAddedToEntrez: parseDate(a.datePublicationAddedToEntrez),
        doi: a.doi,
        pmcid: a.pmcid,
        isbn: bookFieldsByPmid.get(Number(a.pmid))?.isbn ?? null,
        publisher: bookFieldsByPmid.get(Number(a.pmid))?.publisher ?? null,
        // #2580 — external rows carry the literal four-character string 'NULL'
        // in all three columns (40/40 sampled; zero SQL nulls), which printed as
        // `2024;NULL(NULL):NULL.` in every citation. Normalised here at the
        // boundary, for the same reason the encoding repair above is: the
        // signature diff below then rewrites the already-stored dirty rows on the
        // next run, so no separate backfill is needed. `isAbsentValue` is the
        // citation builders' own predicate — narrow on purpose, so real values
        // like "Suppl", "Spec No", "IX" and "DECIPHeR" survive untouched.
        volume: isAbsentValue(a.volume) ? null : a.volume,
        issue: isAbsentValue(a.issue) ? null : a.issue,
        pages: isAbsentValue(a.pages) ? null : a.pages,
        journalAbbrev: journalAbbrevByPmid.get(Number(a.pmid)) ?? null,
        // No PubMed record for external-source pubs — leave the URL null so the
        // render never builds a dead pubmed.ncbi link for a non-PubMed pmid.
        pubmedUrl: a.article_id != null ? null : `https://pubmed.ncbi.nlm.nih.gov/${a.pmid}/`,
        // #1567 — eCommons handle URL (null when this pmid is not in the repo,
        // or when the crosswalk read failed for its batch above).
        ecommonsLink: ecommonsLinkByPmid.get(Number(a.pmid)) ?? null,
        abstract: repairEncodingOrNull(abstractByPmid.get(Number(a.pmid)) ?? null),
        meshTerms: keywordsByPmid.get(Number(a.pmid)) ?? Prisma.DbNull,
        source: "ReciterDB",
      };
    });
    const sourcePmids = pubRows.map((p) => p.pmid);
    const sourcePmidsSet = new Set(sourcePmids);

    // 5. Upsert publications keyed on pmid. Parallel-chunk pattern mirrors
    //    etl/dynamodb/index.ts:300-336.
    console.log(`Upserting ${pubRows.length} publications (change-detection)...`);
    // The reciter-written fields only — the same set publicationSignature reads.
    // `synopsis` / `impact*` / `topTopicId` are owned by other ETLs; excluding
    // them keeps this comparison from ever thinking another ETL's write is a
    // reciter change (and vice versa).
    const PUB_SELECT = {
      pmid: true,
      title: true,
      authorsString: true,
      fullAuthorsString: true,
      journal: true,
      year: true,
      publicationType: true,
      citationCount: true,
      relativeCitationRatio: true,
      nihPercentile: true,
      citedByCount: true,
      dateAddedToEntrez: true,
      doi: true,
      pmcid: true,
      isbn: true,
      publisher: true,
      volume: true,
      issue: true,
      pages: true,
      journalAbbrev: true,
      pubmedUrl: true,
      ecommonsLink: true,
      abstract: true,
      meshTerms: true,
      source: true,
    } as const;
    let pubCreated = 0;
    let pubUpdated = 0;
    let pubUnchanged = 0;
    for (const batch of chunks(pubRows, INSERT_BATCH)) {
      const existingRows = await db.write.publication.findMany({
        where: { pmid: { in: batch.map((p) => p.pmid) } },
        select: PUB_SELECT,
      });
      const existingSig = new Map(
        existingRows.map((r) => [r.pmid, publicationSignature(r)]),
      );
      // Only new / content-changed rows are written (and their lastRefreshedAt
      // bumped); an unchanged row is skipped so the corpus isn't rewritten
      // wholesale every night (100k+ full-row upserts incl. 15KB abstracts).
      const changed = batch.filter((p) => {
        const prev = existingSig.get(p.pmid);
        if (prev === undefined) {
          pubCreated += 1;
          return true;
        }
        if (prev !== publicationSignature(p)) {
          pubUpdated += 1;
          return true;
        }
        pubUnchanged += 1;
        return false;
      });
      await Promise.all(
        changed.map((p) => {
          const { pmid, ...rest } = p;
          return db.write.publication.upsert({
            where: { pmid },
            create: { pmid, ...rest, lastRefreshedAt: new Date() },
            update: { ...rest, lastRefreshedAt: new Date() },
          });
        }),
      );
    }
    console.log(
      `publications: ${pubCreated} created, ${pubUpdated} updated, ` +
        `${pubUnchanged} unchanged (skipped).`,
    );

    // 6. Reconcile PublicationAuthor rows by (pmid, cwid) instead of wiping and
    //    reinserting the whole corpus every night. The old wipe re-stamped
    //    lastRefreshedAt (@default(now())) on EVERY row, which defeated
    //    etl/coi-gap's incremental watermark (it selects
    //    publicationAuthor.lastRefreshedAt > watermark, so every run became a
    //    full-cohort recompute). Keyed reconcile touches only real deltas —
    //    create new authorships, update changed ones (+bump lastRefreshedAt),
    //    delete stale ones — and LEAVES unchanged rows untouched so their
    //    timestamp is preserved. Per-pmid-batch transactions keep each
    //    publication's author set atomically consistent (no author-less window)
    //    without holding one multi-minute corpus-wide transaction. (Supersedes
    //    #1511c's single-transaction wipe+reinsert, which fixed atomicity but
    //    still re-stamped every row.)
    const authorshipRows = buildAuthorshipRows(
      authorRows,
      ourCwidSet,
      rankByPmidCwid,
      totalAuthorsByPmidFromList,
      pubKey,
    );
    const incomingByPmid = new Map<string, IncomingAuthorship[]>();
    for (const r of authorshipRows) {
      const arr = incomingByPmid.get(r.pmid) ?? [];
      arr.push(r);
      incomingByPmid.set(r.pmid, arr);
    }
    console.log(
      `Reconciling WCM authorships for ${sourcePmids.length} source PMIDs ` +
        `(${authorshipRows.length} incoming)...`,
    );
    let authCreated = 0;
    let authUpdated = 0;
    let authDeleted = 0;
    let authUnchanged = 0;
    for (const batch of chunks(sourcePmids, IN_BATCH)) {
      const existing = await db.write.publicationAuthor.findMany({
        where: { pmid: { in: batch } },
        select: {
          id: true,
          pmid: true,
          cwid: true,
          position: true,
          totalAuthors: true,
          isFirst: true,
          isLast: true,
          isPenultimate: true,
          isConfirmed: true,
        },
      });
      const incoming = batch.flatMap((pmid) => incomingByPmid.get(pmid) ?? []);
      const plan = planAuthorshipReconcile(existing, incoming);
      authUnchanged += plan.unchanged;
      if (
        plan.toCreate.length === 0 &&
        plan.toUpdate.length === 0 &&
        plan.toDeleteIds.length === 0
      ) {
        continue; // steady-state batch — no writes, timestamps preserved
      }
      await db.write.$transaction(
        async (tx) => {
          for (const idBatch of chunks(plan.toDeleteIds, IN_BATCH)) {
            await tx.publicationAuthor.deleteMany({ where: { id: { in: idBatch } } });
          }
          if (plan.toCreate.length > 0) {
            await tx.publicationAuthor.createMany({
              data: plan.toCreate.map((r) => ({
                pmid: r.pmid,
                cwid: r.cwid,
                position: r.position,
                totalAuthors: r.totalAuthors,
                isFirst: r.isFirst,
                isLast: r.isLast,
                isPenultimate: r.isPenultimate,
                isConfirmed: r.isConfirmed,
              })),
            });
          }
          for (const u of plan.toUpdate) {
            await tx.publicationAuthor.update({
              where: { id: u.id },
              data: {
                position: u.row.position,
                totalAuthors: u.row.totalAuthors,
                isFirst: u.row.isFirst,
                isLast: u.row.isLast,
                isPenultimate: u.row.isPenultimate,
                isConfirmed: u.row.isConfirmed,
                lastRefreshedAt: new Date(),
              },
            });
          }
        },
        { timeout: 120_000, maxWait: 10_000 },
      );
      authCreated += plan.toCreate.length;
      authUpdated += plan.toUpdate.length;
      authDeleted += plan.toDeleteIds.length;
    }
    console.log(
      `WCM authorships: ${authCreated} created, ${authUpdated} updated, ` +
        `${authDeleted} deleted, ${authUnchanged} unchanged.`,
    );

    // Research type (lib/research-type.ts): per-scholar lab / clinical paper
    // counts from the iCite triangle over first/last authorships. Diff-written so a
    // steady-state night touches no rows. Rides the assertSourceVolume guard on
    // nihByPmid above, so a truncated analysis_nih read aborts before this.
    const volume = researchVolumeByCwid(
      authorshipRows,
      nihByPmid,
      ourCwidSet,
      new Date().getFullYear() - RESEARCH_TYPE_YEARS,
    );
    let volumeUpdated = 0;
    for (const batch of chunks([...volume.keys()], IN_BATCH)) {
      const current = await db.write.scholar.findMany({
        where: { cwid: { in: batch } },
        select: { cwid: true, labPubs5y: true, clinicalPubs5y: true },
      });
      for (const c of current) {
        const v = volume.get(c.cwid)!;
        if (c.labPubs5y === v.lab && c.clinicalPubs5y === v.clinical) continue;
        await db.write.scholar.update({
          where: { cwid: c.cwid },
          data: { labPubs5y: v.lab, clinicalPubs5y: v.clinical },
        });
        volumeUpdated++;
      }
    }
    console.log(`Research volume: ${volumeUpdated} scholar(s) updated of ${volume.size}.`);

    // 7. Orphan cleanup — delete publications whose pmid is no longer in the
    //    ReCiter source. Cascade to publication_topic / publication_author /
    //    grant_publication / publication_score IS intentional for these rows:
    //    a genuinely-removed PMID should not leave dangling projections.
    console.log("Computing orphan publications (in DB but not in ReCiter source)...");
    const existingPmids = (
      await db.write.publication.findMany({ select: { pmid: true } })
    ).map((p) => p.pmid);
    const orphanPmids = existingPmids.filter((pmid) => !sourcePmidsSet.has(pmid));
    // Orphan churn is normally a trickle (retractions, disambiguation fixes).
    // A large orphan set means the source read was truncated — deleting would
    // cascade into publication_topic / publication_author / grant_publication.
    assertPruneVolume("reciter:orphan-prune", {
      pruning: orphanPmids.length,
      of: existingPmids.length,
      maxPct: 5,
    });
    if (orphanPmids.length > 0) {
      console.log(
        `Deleting ${orphanPmids.length} orphan publication(s) ` +
          `(cascade fires for publication_topic / publication_author / grant_publication / publication_score)...`,
      );
      let orphanDeleted = 0;
      for (const batch of chunks(orphanPmids, IN_BATCH)) {
        await db.write.publication.deleteMany({ where: { pmid: { in: batch } } });
        orphanDeleted += batch.length;
      }
      console.log(`  ...deleted ${orphanDeleted} orphan publications.`);
    } else {
      console.log("No orphan publications.");
    }

    await db.write.etlRun.update({
      where: { id: run.id },
      data: {
        status: "success",
        completedAt: new Date(),
        rowsProcessed: pubRows.length + authorshipRows.length,
      },
    });

    const elapsed = Math.round((Date.now() - start) / 1000);
    console.log(
      `ReciterDB ETL complete in ${elapsed}s: publications=${pubRows.length}, authorships=${authorshipRows.length}`,
    );

    // #2634 — best-effort: a mentee_suggestion failure must never fail the run.
    try {
      await buildMenteeSuggestions();
    } catch (err) {
      console.error(
        "[mentee-suggestions] failed (non-fatal):",
        err instanceof Error ? err.message : err,
      );
    }

    // #3071 — best-effort: the RePORTER grant scorer's rejected-papers cue reads
    // this mirror; a stale or missing one only switches that cue off.
    try {
      await syncRejectedPmids(cwidList);
    } catch (err) {
      console.error(
        "[rejected-pmids] failed (non-fatal):",
        err instanceof Error ? err.message : err,
      );
    }
    // Best-effort: only report 29 reads it, and it says so when the table is empty.
    try {
      await syncFormerFacultyPapers();
    } catch (err) {
      console.error(
        "[former-faculty-papers] failed (non-fatal):",
        err instanceof Error ? err.message : err,
      );
    }
    // Best-effort: only the MyNCBI discrepancy report reads this mirror.
    try {
      await syncPendingMyncbiPmids();
    } catch (err) {
      console.error(
        "[pending-pmids] failed (non-fatal):",
        err instanceof Error ? err.message : err,
      );
    }
  } catch (err) {
    await db.write.etlRun.update({
      where: { id: run.id },
      data: {
        status: "failed",
        completedAt: new Date(),
        errorMessage: err instanceof Error ? err.message : String(err),
      },
    });
    throw err;
  }
}

// Run the ETL only when this file is executed as a script — never when it is
// imported (a unit test importing `buildAuthorshipRows` / `INGESTION_SCHOLAR_WHERE`
// must not trigger a full ReciterDB sync inside the vitest worker). Mirrors the
// guard in `etl/ed/index.ts` and `etl/search-index/index.ts`.
if (!process.env.VITEST) {
  main()
    .catch((err) => {
      console.error(err);
      process.exit(1);
    })
    .finally(async () => {
      await disconnect();
      await closeReciterPool();
    });
}
