/**
 * Pure shaping for the policy-citations ETL: no I/O, so it is unit-tested
 * directly (tests/unit/policy-citations.test.ts).
 */
import { isMeetingRecord, issuingBody } from "@/lib/citations/issuing-bodies";
import type { PatentDetails } from "../patent-citations/shape";

export type Level = "authority" | "guideline" | "consensus" | "review";

/** What ClinicalTrials.gov says about a citing trial, values as the registry gives them. */
export type TrialDetails = {
  /** "PHASE2/PHASE3"; null for a study with no phase. */
  phase: string | null;
  sponsor: string | null;
  /** INDUSTRY, NIH, OTHER, ... */
  sponsorClass: string | null;
  /** RECRUITING, COMPLETED, ... */
  status: string | null;
  /** INTERVENTIONAL, OBSERVATIONAL, ... */
  studyType: string | null;
  /** "YYYY-MM" or "YYYY-MM-DD". */
  startDate: string | null;
};

export interface CitingDoc {
  /** "ros" is the Reliance on Science patent dataset (etl/patent-citations). */
  source: "pubmed" | "bookshelf" | "ctgov" | "ros";
  externalId: string;
  title: string;
  year: number | null;
  url: string;
  /** "trial", "patent" and "clinical" are not ranked levels (see `POLICY_LEVELS`, lib/citations/policy-rollup.ts). */
  level: Level | "trial" | "patent" | "clinical";
  issuingBody: string | null;
  dedupKey: string;
  /** Citation fields. PubMed fills all but `publisher`; Bookshelf fills only that. */
  authors: string | null;
  journal: string | null;
  journalAbbrev: string | null;
  volume: string | null;
  issue: string | null;
  pages: string | null;
  doi: string | null;
  publisher: string | null;
  /** Trials and patents only. */
  details?: TrialDetails | PatentDetails;
}

/** The fields an existing row is back-filled with. */
export const CITATION_FIELDS = [
  "authors",
  "journal",
  "journalAbbrev",
  "volume",
  "issue",
  "pages",
  "doi",
  "publisher",
] as const;

/** A trimmed string cut to its column width, or null when NCBI sent nothing. */
function text(v: unknown, max: number): string | null {
  return typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;
}

/** A PubMed ESummary record, as far as the citation needs it. */
export interface PubmedSummary {
  title?: string;
  pubdate?: string;
  authors?: Array<{ name?: string }>;
  source?: string;
  fulljournalname?: string;
  volume?: string;
  issue?: string;
  pages?: string;
  articleids?: Array<{ idtype?: string; value?: string }>;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/** NCBI titles carry entities and inline markup ("GeneReviews<sup>&#xAE;</sup>"). */
export function cleanTitle(raw: string): string {
  let text = raw.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) =>
    e[0] !== "#"
      ? (ENTITIES[e.toLowerCase()] ?? m)
      : String.fromCodePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : Number(e.slice(1))),
  );
  // Repeat until nothing changes: removing a tag can splice a new one together
  // ("<scr<i>ipt>"). Only tag-shaped runs go, so "p < 0.05" keeps its sign.
  for (let prev = ""; prev !== text; ) {
    prev = text;
    text = text.replace(/<\/?[a-z][^<>]*>/gi, "");
  }
  return text.replace(/\s+/g, " ").trim();
}

/**
 * The same guideline is often printed in several journals at once, each with
 * its own PMID. Normalized title + year makes them one document for counting.
 */
export function dedupKey(title: string, year: number | null): string {
  const norm = title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .slice(0, 180);
  return `${norm}|${year ?? ""}`;
}

/**
 * A citing PMID can carry several publication types. The strongest wins:
 * a guideline that is also a systematic review is a guideline.
 */
export function pubmedLevel(
  pmid: number,
  sets: { guideline: ReadonlySet<number>; consensus: ReadonlySet<number>; review: ReadonlySet<number> },
): Exclude<Level, "authority"> | null {
  if (sets.guideline.has(pmid)) return "guideline";
  if (sets.consensus.has(pmid)) return "consensus";
  if (sets.review.has(pmid)) return "review";
  return null;
}

/**
 * The level a stored PubMed document moves to, or null to leave it alone.
 * `typed` is what PubMed's publication types say now (`pubmedLevel`). A paper
 * indexed as a review can later be typed as a guideline; and an article
 * etl:clinical-citations stored as `clinical` that turns out to be a guideline,
 * consensus statement or review moves up to that level, so it is one document
 * at one level and is counted once. Nothing ever moves down to `clinical`.
 */
export function retypedLevel(
  stored: string,
  typed: Exclude<Level, "authority"> | null,
): Exclude<Level, "authority"> | null {
  return typed && stored !== typed ? typed : null;
}

export function pubmedDoc(
  pmid: number,
  level: Exclude<Level, "authority"> | "clinical",
  summary: PubmedSummary,
): CitingDoc {
  const title = cleanTitle(summary.title ?? "") || `PMID ${pmid}`;
  const y = /\d{4}/.exec(summary.pubdate ?? "");
  const year = y ? Number(y[0]) : null;
  return {
    source: "pubmed",
    externalId: String(pmid),
    title,
    year,
    url: `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`,
    level,
    issuingBody: null,
    dedupKey: dedupKey(title, year),
    // Group authors ("AASLD-IDSA Hepatitis C Guidance Panel") are listed with the people.
    authors: text((summary.authors ?? []).map((a) => a.name).filter(Boolean).join(", "), 65_000),
    journal: text(summary.fulljournalname, 512),
    journalAbbrev: text(summary.source, 200),
    volume: text(summary.volume, 64),
    issue: text(summary.issue, 128),
    pages: text(summary.pages, 128),
    doi: text(summary.articleids?.find((a) => a.idtype === "doi")?.value, 255),
    publisher: null,
  };
}

/** A place in a book that cites a paper: a chapter, or a section of one. */
export type BookLocation = { url: string; label: string };

export type BookRecord = {
  /** "NBK442228/sec_000044" for a section, "NBK442267" for a whole chapter. */
  rid?: string;
  rtype?: string;
  title?: string;
  chapteraccessionid?: string;
};

const MAX_LOCATIONS = 5;

/** "PREVENTION AND TESTING" -> "Prevention and testing"; mixed case is left alone. */
function heading(raw: string): string {
  const t = cleanTitle(raw);
  return t === t.toUpperCase() ? t.charAt(0) + t.slice(1).toLowerCase() : t;
}

/**
 * The places one book cites one paper, from the Bookshelf records linking them.
 * A section is labelled "Chapter: Section" and links to its heading; a chapter
 * record is dropped when one of its sections is listed.
 */
export function bookLocations(records: readonly BookRecord[]): BookLocation[] {
  const chapterTitle = new Map<string, string>();
  for (const r of records) {
    if (r.rtype === "chapter" && r.chapteraccessionid && r.title) {
      chapterTitle.set(r.chapteraccessionid, heading(r.title));
    }
  }
  const withParts = new Set(
    records.filter((r) => r.rtype !== "chapter").map((r) => r.chapteraccessionid),
  );
  const out = new Map<string, BookLocation>();
  for (const r of records) {
    const chapter = r.chapteraccessionid;
    if (!chapter || !/^NBK\d+$/.test(chapter)) continue;
    if (r.rtype === "chapter" && withParts.has(chapter)) continue;
    // ponytail: only section anchors are known to resolve; a table or box links to its chapter.
    const anchor = r.rtype === "sec" ? r.rid?.split("/")[1] : undefined;
    const url = `https://www.ncbi.nlm.nih.gov/books/${chapter}/${anchor ? `#${encodeURIComponent(anchor)}` : ""}`;
    const own = heading(r.title ?? "");
    const parent = chapterTitle.get(chapter);
    const label = [parent, own !== parent ? own : ""].filter(Boolean).join(": ") || chapter;
    if (!out.has(url)) out.set(url, { url, label });
  }
  return [...out.values()].slice(0, MAX_LOCATIONS);
}

/**
 * A Bookshelf ESummary record is a section, table or reference list. Roll it up
 * to its book, and keep it only if a listed health authority published it and
 * it is not a meeting record (`isMeetingRecord`).
 */
export function bookshelfDoc(summary: {
  bookaccessionid?: string;
  bookinfo?: string;
  title?: string;
}): CitingDoc | null {
  const accession = summary.bookaccessionid;
  const info = summary.bookinfo ?? "";
  const statement = /<PublicationStatement>(.*?)<\/PublicationStatement>/s.exec(info)?.[1] ?? "";
  const body = issuingBody(cleanTitle(statement));
  if (!accession || !body) return null;
  const bookTitle = /<(?:Parent|Self)\b[^>]*\btype="book"[^>]*>\s*<Title>(.*?)<\/Title>/s.exec(info)?.[1];
  const title = cleanTitle(bookTitle ?? summary.title ?? "") || accession;
  if (isMeetingRecord(body, title)) return null;
  const y = /;\s*c?(\d{4})/.exec(statement);
  const year = y ? Number(y[1]) : null;
  return {
    source: "bookshelf",
    externalId: accession,
    title,
    year,
    url: `https://www.ncbi.nlm.nih.gov/books/${accession}/`,
    level: "authority",
    issuingBody: body,
    dedupKey: dedupKey(title, year),
    // ponytail: Bookshelf's summary has no author list or DOI, only the
    // publication statement. Fetch the book record if a DOI is ever needed.
    authors: null,
    journal: null,
    journalAbbrev: null,
    volume: null,
    issue: null,
    pages: null,
    doi: null,
    publisher: text(cleanTitle(statement), 512),
  };
}

/** `[{ body, count }]` for the publication row's badges, most documents first. */
export function authorityBodies(bodies: ReadonlyArray<string>): Array<{ body: string; count: number }> {
  const counts = new Map<string, number>();
  for (const b of bodies) counts.set(b, (counts.get(b) ?? 0) + 1);
  return [...counts]
    .map(([body, count]) => ({ body, count }))
    .sort((a, b) => b.count - a.count || a.body.localeCompare(b.body));
}

/** A ClinicalTrials.gov study, as far as the trials pass asks for it (ctgov.ts `FIELDS`). */
export type CtgovStudy = {
  protocolSection?: {
    identificationModule?: { nctId?: string; briefTitle?: string };
    statusModule?: { overallStatus?: string; startDateStruct?: { date?: string } };
    sponsorCollaboratorsModule?: { leadSponsor?: { name?: string; class?: string } };
    designModule?: { studyType?: string; phases?: string[] };
    referencesModule?: { references?: Array<{ pmid?: string; type?: string }> };
  };
};

/**
 * The papers a study lists as background, and how many of its background
 * references carry no PMID (free text only, so they can never be matched).
 * `RESULT` and `DERIVED` references are dropped: they mean the paper reports
 * the trial, not that the trial cites the paper.
 */
export function backgroundRefs(study: CtgovStudy): { pmids: string[]; noPmid: number } {
  const pmids = new Set<string>();
  let noPmid = 0;
  for (const r of study.protocolSection?.referencesModule?.references ?? []) {
    if (r.type !== "BACKGROUND") continue;
    const pmid = r.pmid?.trim();
    if (pmid && /^\d{1,9}$/.test(pmid)) pmids.add(pmid);
    else noPmid++;
  }
  return { pmids: [...pmids], noPmid };
}

/** One citing document per trial, keyed and de-duplicated by its NCT number. */
export function trialDoc(study: CtgovStudy): CitingDoc | null {
  const s = study.protocolSection;
  const nct = s?.identificationModule?.nctId;
  if (!nct || !/^NCT\d{8}$/.test(nct)) return null;
  const startDate = text(s?.statusModule?.startDateStruct?.date, 10);
  const y = /^\d{4}/.exec(startDate ?? "");
  return {
    source: "ctgov",
    externalId: nct,
    title: cleanTitle(s?.identificationModule?.briefTitle ?? "") || nct,
    year: y ? Number(y[0]) : null,
    url: `https://clinicaltrials.gov/study/${nct}`,
    level: "trial",
    issuingBody: null,
    dedupKey: nct,
    authors: null,
    journal: null,
    journalAbbrev: null,
    volume: null,
    issue: null,
    pages: null,
    doi: null,
    publisher: null,
    details: {
      phase: text(s?.designModule?.phases?.join("/"), 64),
      sponsor: text(s?.sponsorCollaboratorsModule?.leadSponsor?.name, 255),
      sponsorClass: text(s?.sponsorCollaboratorsModule?.leadSponsor?.class, 32),
      status: text(s?.statusModule?.overallStatus, 32),
      studyType: text(s?.designModule?.studyType, 32),
      startDate,
    },
  };
}

/**
 * The authors' own trial: one of the paper's confirmed WCM authors is an
 * investigator on the citing trial. Other WCM trials count like anyone else's.
 */
export function isOwnTrial(
  authors: ReadonlySet<string> | undefined,
  investigators: ReadonlySet<string> | undefined,
): boolean {
  if (!authors || !investigators) return false;
  for (const cwid of authors) if (investigators.has(cwid)) return true;
  return false;
}
