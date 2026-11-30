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
  /** PubMed publication types ("Practice Guideline", "Journal Article", ...). */
  pubtype?: string[];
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

/** PubMed publication types behind each level (harvested whole by pass 1). */
export const TYPE_TERMS = {
  guideline: "Practice Guideline[pt] OR Guideline[pt]",
  consensus:
    "Consensus Statement[pt] OR Consensus Development Conference[pt] OR Consensus Development Conference, NIH[pt]",
  review: "Systematic Review[pt] OR Meta-Analysis[pt]",
} as const;

export type TypeSets = {
  guideline: ReadonlySet<number>;
  consensus: ReadonlySet<number>;
  review: ReadonlySet<number>;
};

/** Which of the `TYPE_TERMS` sets a PubMed document is in. */
export type PubmedTypes = { guideline: boolean; consensus: boolean; review: boolean };

export function typesOf(pmid: number, sets: TypeSets): PubmedTypes {
  return { guideline: sets.guideline.has(pmid), consensus: sets.consensus.has(pmid), review: sets.review.has(pmid) };
}

/** The `TYPE_TERMS` publication types, read off one ESummary record's `pubtype` instead of the harvested sets. */
export function typesFromSummary(summary: PubmedSummary): PubmedTypes {
  const has = (terms: string) =>
    terms.split(" OR ").some((t) => summary.pubtype?.includes(t.replace(/\[pt\]$/, "")) ?? false);
  return { guideline: has(TYPE_TERMS.guideline), consensus: has(TYPE_TERMS.consensus), review: has(TYPE_TERMS.review) };
}

/**
 * A citing PMID can carry several publication types. The strongest wins: a
 * guideline that is also a systematic review is a guideline. One exception
 * (decided 2026-11-29): a document typed both a guideline and a consensus
 * statement is a consensus statement. This reads the types only; the level a
 * document is stored at is `classifyCitingDoc`'s, which also reads its title.
 */
export function pubmedLevel(pmid: number, sets: TypeSets): Exclude<Level, "authority"> | null {
  return typedLevel(typesOf(pmid, sets));
}

function typedLevel(t: PubmedTypes): Exclude<Level, "authority"> | null {
  if (t.guideline && t.consensus) return "consensus";
  if (t.guideline) return "guideline";
  if (t.consensus) return "consensus";
  if (t.review) return "review";
  return null;
}

/**
 * The rules (decided 2026-11-29) that take a document off the level its
 * publication types or its issuer would give it:
 *   - "meeting-record": a National Academies Bookshelf book that
 *     `isMeetingRecord` (lib/citations/issuing-bodies.ts) calls a meeting
 *     record (proceedings, workshops, symposia, seminar series, conferences)
 *     is not a health-authority document. That rule alone decides the
 *     Academies' books: "workshop" below is never read for them. Stored ones
 *     are deleted by every ETL run (`pruneMeetingRecords`, index.ts), not by
 *     the one-off reclassify.ts.
 *   - "workshop": workshop or symposium proceedings from any other issuer, or
 *     on PubMed, are not guidelines or policy. Not a citing document of any
 *     counted type. Except a workshop's clinical guideline (`CLINICAL_AIM`,
 *     `KEPT_WORKSHOPS`: the GOLD strategy, the hyperparathyroidism workshops,
 *     the Atlanta acute pancreatitis classification, periviable birth).
 *   - "reporting": a reporting guideline or checklist (CONSORT, PRISMA, STROBE
 *     and the like) is not a clinical-practice guideline. Not a citing
 *     document of any counted type. Read only where the document would rank as
 *     a guideline, consensus statement or authority document: a systematic
 *     review about how well studies are reported is still a review. Except
 *     trial eligibility and response criteria (`TRIAL_CRITERIA`).
 *   - "ahrq-review": an AHRQ Bookshelf document framed as a systematic or
 *     evidence review is a systematic review (`review`), not an authority
 *     document. An AHRQ technology assessment not framed that way stays
 *     `authority`. AHRQ only: no other issuer's evidence reviews move.
 *   - "guideline-and-consensus": typed both a guideline and a consensus
 *     statement, so a consensus statement (`typedLevel`).
 */
export type CitingRule = "meeting-record" | "workshop" | "reporting" | "ahrq-review" | "guideline-and-consensus";
export const CITING_RULES: readonly CitingRule[] = [
  "meeting-record",
  "workshop",
  "reporting",
  "ahrq-review",
  "guideline-and-consensus",
];

// Other issuers and PubMed (the Academies' books are `isMeetingRecord`'s):
// "Proceedings of a Workshop", "Proceedings of a Workshop—in Brief", "Proceedings
// of a Workshop Series", "Proceedings of a Symposium", "Proceedings of the
// National Example Policy Forum Workshop", "Workshop Summary", "Summary of a
// Workshop", "Workshop in Brief". Not conference proceedings: staging's
// "proceedings of the ... conference" titles are consensus criteria and
// guidelines. Not "a report from the International Workshop on ...":
// guidelines written by a standing workshop group (iwCLL and the like) are
// guidelines. And not a title that also calls itself guidelines or
// recommendations ("... workshop summary: consensus guidelines for ...").
const GATHERING = "(?:workshops?|symposi(?:um|a))";
const WORKSHOP = [
  new RegExp(`\\b(?:proceedings (?:of|from)|summary of) (?:an? |the )?(?:[\\w-]+ ){0,6}${GATHERING}\\b`, "i"),
  new RegExp(`\\b${GATHERING}[\\s\u2014\u2013-]+(?:series )?(?:summary|in brief|proceedings)\\b`, "i"),
];
// "International consensus symposium" (decided 2026-11-30): a symposium
// convened to agree recommendations is a consensus statement ("Summary of the
// international consensus symposium on management of HIV, CMV and hepatitis
// virus infections").
const SAYS_GUIDANCE = /\b(?:guidelines?|recommendations|consensus statements?|consensus symposi(?:um|a))\b/i;
// Kept (decided 2026-11-29): a workshop that wrote a clinical guideline. The
// title opens with how to diagnose, manage, treat or prevent a condition, and
// the workshop is only where it was written: "Global strategy for the
// diagnosis, management, and prevention of COPD. NHLBI/WHO ... (GOLD) Workshop
// summary", "Diagnosis of asymptomatic primary hyperparathyroidism: proceedings
// of the Fourth International Workshop". It has to OPEN the title: "Approaches
// to the treatment of ...: a workshop summary" and "Research initiatives on
// ..." are proceedings. Over every PubMed guideline and consensus statement
// with a workshop or symposium in its title (968, 2026-11-29), this and
// KEPT_WORKSHOPS below keep the GOLD guideline and the four hyperparathyroidism
// workshop papers the rule hit, and nothing else (two more are kept by name since 2026-11-30, below).
const CLINICAL_AIM =
  /^(?:global strateg(?:y|ies) for (?:the )?|(?:the )?(?:medical |surgical )?)(?:diagnosis|management|treatment|prevention)\b/i;
// Kept by name: the International Workshops on asymptomatic primary
// hyperparathyroidism write that condition's guideline as a series of papers,
// "proceedings of the Fourth International Workshop" each, and not every one
// opens with its aim ("Current issues in the presentation of ...").
// Also kept (decided 2026-11-30, after the staging dry run): the Atlanta
// symposium summary that set the clinical classification of acute
// pancreatitis, and the periviable birth workshop summary that NICHD, SMFM,
// AAP and ACOG issued as practice guidance.
const KEPT_WORKSHOPS = [
  /\bprimary hyperparathyroidism\b.*\binternational workshop\b/i,
  /^a clinically based classification system for acute pancreatitis\b/i,
  /^periviable birth: executive summary of a joint workshop\b/i,
];

/** Workshop or symposium proceedings (rule "workshop"), for any issuer but the National Academies. */
export function isWorkshop(title: string): boolean {
  return (
    WORKSHOP.some((re) => re.test(title)) &&
    !SAYS_GUIDANCE.test(title) &&
    !CLINICAL_AIM.test(title) &&
    !KEPT_WORKSHOPS.some((re) => re.test(title))
  );
}

// A reporting guideline says how to write up RESEARCH; a guideline on how a
// clinician reports a scan, a biopsy, a lab value or surveillance data
// ("recommendations for reporting prostate MRI", "guidelines for reporting
// notifiable disease data") is clinical or public-health practice and keeps
// its level. So, apart from the named guidelines and "reporting guideline",
// the title has to name what research it is about. Not "data", "evidence" or
// "evaluation" alone: clinicians report those too.
const RESEARCH =
  "(?:stud(?:y|ies)|trials?|research|(?:systematic )?reviews?|case reports?|experiments?|economic evaluations?|real[- ]world (?:evidence|data)|prediction models?|meta-analys[ie]s|abstracts?|manuscripts?|publications?)";
// The guideline names, in capitals and not in a title written all in capitals
// (so "spirit" in an ordinary title is not one), and only where the title is
// the guideline itself: "CONSORT 2010 statement", "PRISMA-ScR checklist",
// "STROBE-Example: an extension", "ARRIVE guidelines". A trial or initiative
// of the same name ("the ARRIVE trial", "the SPIRIT consensus") or a review
// done to one ("a PRISMA-compliant systematic review") is not.
const REPORTING_NAMES =
  /\b(?:CONSORT|PRISMA|STROBE|STARD|SPIRIT|TRIPOD|ARRIVE|CHEERS|SQUIRE|MOOSE|COREQ|SRQR|STREGA|REMARK)\b/g;
const AFTER_NAME =
  /^(?:[-+][\w-]+)?(?:\s+\d{4})?:?\s+(?:an? |the )?(?:updated? )?(?:statements?|checklists?|extensions?|guidelines?|explanation|reporting)\b/i;
const REPORTING = [
  /\breporting (?:guidelines?|checklists?)\b/i,
  // "guideline for reporting randomized trials", "Guidance for Reporting Oncology real-World evidence"
  new RegExp(
    `\\b(?:guidelines?|guidance|standards?|recommendations?|checklists?|statement|items|framework|criteria) for (?:the )?` +
      `(?:transparent |standardi[sz]ed )?reporting (?:of |on )?(?:[\\w-]+,? ){0,4}?${RESEARCH}\\b`,
    "i",
  ),
  // "minimum reporting standards for studies of ...", "Transparent reporting of a
  // multivariable prediction model", "Research Reporting Standards for ...". The
  // research has to be what is reported, so it comes right before or soon after;
  // "...: a Delphi study" naming how the document itself was made does not count.
  new RegExp(
    `\\b(?:reporting (?:standards|items|elements)|(?:transparent|strengthening the|improving the|uniform) reporting (?:of|on))\\b` +
      ` (?:[\\w-]+,? ){0,5}?${RESEARCH}\\b`,
    "i",
  ),
  new RegExp(`\\b${RESEARCH} reporting (?:standards|items|elements)\\b`, "i"),
];

// Returning results to study participants or patients is research ethics, not
// how research is written up.
const RESULTS_TO = /\breporting (?:of )?(?:[\w-]+ ){0,4}results to\b/i;
// Kept (decided 2026-11-29): criteria for clinical trials in a disease, who is
// eligible and how response is judged, are that disease's clinical criteria,
// even when the title also says how to report the trials: "Revised
// recommendations of the International Working Group for Diagnosis,
// Standardization of Response Criteria, Treatment Outcomes, and Reporting
// Standards for Therapeutic Trials in Acute Myeloid Leukemia", "Eligibility and
// outcomes reporting guidelines for clinical trials for patients in the state
// of a rising prostate-specific antigen". Over every PubMed guideline and
// consensus statement this rule removes (187 of 923 with a reporting word or a
// guideline's name in the title, 2026-11-29), it keeps those two and nothing else.
// Two more since 2026-11-30, below.
const TRIAL_CRITERIA = /\b(?:response criteria|eligibility)\b/i;
const TRIALS = /\btrials?\b/i;
// Also kept (decided 2026-11-30): the International Myeloma Workshop
// Consensus Panel's "uniform reporting of clinical trials", which set
// myeloma's response criteria (as the AML working group's did for AML).
const KEPT_REPORTING = [/\binternational myeloma workshop consensus panel\b/i];
// A guideline for reporting a clinical specimen is clinical practice, even
// when it calls itself "reporting guidelines" (decided 2026-11-30: "Inflammatory
// bowel disease biopsies: updated British Society of Gastroenterology
// reporting guidelines").
const SPECIMEN = /\b(?:biops(?:y|ies)|specimens?|cytology)\b/i;

/** A reporting guideline or checklist for research (rule "reporting"). */
export function isReporting(title: string): boolean {
  if (RESULTS_TO.test(title)) return false;
  if (TRIAL_CRITERIA.test(title) && TRIALS.test(title)) return false;
  if (KEPT_REPORTING.some((re) => re.test(title))) return false;
  if (SPECIMEN.test(title)) return false;
  if (REPORTING.some((re) => re.test(title))) return true;
  if (title === title.toUpperCase()) return false;
  for (const m of title.matchAll(REPORTING_NAMES)) {
    if (AFTER_NAME.test(title.slice(m.index + m[0].length))) return true;
  }
  return false;
}

// Framed as a review: the phrase opens the title or a part of it ("X: A
// Systematic Review", "X. Comparative Effectiveness Review No. 12", "Evidence
// Review: X"), not a mention of reviews ("Methods Guide for ... Comparative
// Effectiveness Reviews", "Future Research Needs for Systematic Reviews of X").
const AHRQ_REVIEW =
  /(?:^|[:.;(\u2014\u2013]|\s-)\s*(?:(?:an?|the)\s+)?(?:(?:an?\s+)?update of (?:an?|the)\s+)?(?:updated?\s+|rapid\s+)?(?:systematic (?:evidence |literature )?reviews?|comparative effectiveness reviews?|evidence (?:reviews?|reports?|synthes[ie]s)|meta-?analys[ie]s)\b/i;
// AHRQ's documents about doing reviews, not reviews themselves.
const AHRQ_NOT_REVIEW =
  /\b(?:methods? (?:guide|guidance|research)|guides? for|summary guides?|future research needs|research protocols?|technical brief|user'?s guide)\b/i;

export type CitingDocInput = {
  source: CitingDoc["source"];
  title: string;
  /** `issuingBody` for a Bookshelf book; null for PubMed. */
  issuingBody: string | null;
  /** PubMed only: the publication types it carries. */
  types?: PubmedTypes;
};

/**
 * THE classifier for the ranked levels: the level a citing document is stored
 * at, or null when it is not a citing document of any counted type (it is
 * then never stored, and a stored one is removed with its links). `rule` names
 * the rule above that moved it off its plain reading (types for PubMed, issuer
 * for Bookshelf), null when none did. Every pass of etl/policy-citations that
 * assigns or retypes a ranked level goes through here, and so does the
 * one-off reclassify.ts. Labelled samples: tests/unit/policy-citations-classifier.test.ts.
 */
export function classifyCitingDoc(d: CitingDocInput): { level: Level | null; rule: CitingRule | null } {
  const base: Level | null =
    d.source === "pubmed"
      ? d.types
        ? typedLevel(d.types)
        : null
      : d.source === "bookshelf" && d.issuingBody
        ? "authority"
        : null;
  if (!base) return { level: null, rule: null };
  if (d.source === "bookshelf" && d.issuingBody === "National Academies") {
    if (isMeetingRecord(d.issuingBody, d.title)) return { level: null, rule: "meeting-record" };
  } else if (isWorkshop(d.title)) {
    return { level: null, rule: "workshop" };
  }
  if (base !== "review" && isReporting(d.title)) return { level: null, rule: "reporting" };
  if (
    base === "authority" &&
    d.issuingBody === "AHRQ" &&
    AHRQ_REVIEW.test(d.title) &&
    !AHRQ_NOT_REVIEW.test(d.title)
  ) {
    return { level: "review", rule: "ahrq-review" };
  }
  if (d.source === "pubmed" && d.types?.guideline && d.types.consensus) {
    return { level: base, rule: "guideline-and-consensus" };
  }
  return { level: base, rule: null };
}

/** The level alone: `classifyCitingDoc(d).level`. */
export function citingLevel(d: CitingDocInput): Level | null {
  return classifyCitingDoc(d).level;
}

/** A stored row, as reclassifying it needs it. */
export type StoredDoc = {
  id: number;
  source: string;
  externalId: string;
  title: string;
  level: string;
  issuingBody: string | null;
};

/** What a rule does to one stored row: a new ranked level, or `to: null` (remove it and its links). */
export type Reclassified = { id: number; externalId: string; title: string; from: string; to: Level | null; rule: CitingRule };

const RANKED: ReadonlySet<string> = new Set<Level>(["authority", "guideline", "consensus", "review"]);

/**
 * The change one of the rules makes to a row stored at a ranked level, or null
 * for none. Only a rule moves a stored row here: a row whose types merely
 * changed is pass 1's ordinary retype (`retypedLevel`), and a row that lost
 * its types is left alone, as the ETL has always done. Rows at other levels
 * (trial, patent, clinical) are other imports' and are never touched.
 */
export function reclassifyStored(doc: StoredDoc, types?: PubmedTypes): Reclassified | null {
  if (!RANKED.has(doc.level) || (doc.source !== "pubmed" && doc.source !== "bookshelf")) return null;
  const { level, rule } = classifyCitingDoc({
    source: doc.source,
    title: doc.title,
    issuingBody: doc.issuingBody,
    types,
  });
  if (!rule || level === doc.level) return null;
  return { id: doc.id, externalId: doc.externalId, title: doc.title, from: doc.level, to: level, rule };
}

/**
 * The rule that keeps a PubMed article out of etl:clinical-citations, or null.
 * It is `classifyCitingDoc`'s own verdict, not a copy of its patterns: an
 * article its types give a ranked level (guideline, consensus statement or
 * review), left out because its title is a workshop's proceedings
 * ("workshop") or a reporting guideline ("reporting"; never for a review).
 * The same types as pass 1, from `typesOf` or `typesFromSummary`. So a document etl:policy-citations will not store does not
 * come back as a clinical article. An article with no ranked type is never
 * left out: a randomized trial of a reporting checklist is a clinical study.
 */
export function clinicalExclusion(title: string, types: PubmedTypes): CitingRule | null {
  const { level, rule } = classifyCitingDoc({ source: "pubmed", title, issuingBody: null, types });
  return level === null ? rule : null;
}

/**
 * A row etl:clinical-citations stored as `clinical` that `clinicalExclusion`
 * now leaves out, as a removal (`to: null`), or null. For the backfill only
 * (store.ts `reclassify`); rows at any other level are `reclassifyStored`'s.
 */
export function excludedClinical(doc: StoredDoc, types: PubmedTypes): Reclassified | null {
  if (doc.level !== "clinical" || doc.source !== "pubmed") return null;
  const rule = clinicalExclusion(doc.title, types);
  return rule ? { id: doc.id, externalId: doc.externalId, title: doc.title, from: doc.level, to: null, rule } : null;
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

/**
 * Pass 1's level for a new PubMed citing document: the classifier's (from its
 * types and title), or null when the rules leave it out, and it is then never
 * stored.
 */
export function newPubmedDoc(pmid: number, summary: PubmedSummary, types: PubmedTypes): CitingDoc | null {
  const typed = typedLevel(types);
  if (!typed) return null;
  const doc = pubmedDoc(pmid, typed, summary);
  const level = citingLevel({ source: "pubmed", title: doc.title, issuingBody: null, types });
  return level ? { ...doc, level } : null;
}

/**
 * Pass 1's retype of a stored PubMed row: the classifier's level through
 * `retypedLevel`, so a guideline now also typed a consensus statement moves to
 * `consensus`. A row the rules exclude is left as it is: the weekly ETL never
 * removes a stored row (the one-off reclassify.ts does, by hand).
 */
export function pubmedRetype(
  stored: { level: string; title: string },
  types: PubmedTypes,
): Exclude<Level, "authority"> | null {
  const to = citingLevel({ source: "pubmed", title: stored.title, issuingBody: null, types });
  return to && to !== "authority" ? retypedLevel(stored.level, to) : null;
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
 * `classifyCitingDoc` gives it a level (an AHRQ evidence review is a `review`;
 * a National Academies meeting record (`isMeetingRecord`), other workshop
 * proceedings and reporting guidelines are dropped).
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
  const level = citingLevel({ source: "bookshelf", title, issuingBody: body });
  if (!level) return null;
  const y = /;\s*c?(\d{4})/.exec(statement);
  const year = y ? Number(y[1]) : null;
  return {
    source: "bookshelf",
    externalId: accession,
    title,
    year,
    url: `https://www.ncbi.nlm.nih.gov/books/${accession}/`,
    level,
    // Only an authority document names its issuer: the readers take a non-null
    // issuing body for an authority's (report 24's body filter lists by it), so
    // an AHRQ evidence review is a review like any other. Its publisher still says AHRQ.
    issuingBody: level === "authority" ? body : null,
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
