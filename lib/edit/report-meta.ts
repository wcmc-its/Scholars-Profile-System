/**
 * Editable report metadata for the `/edit/reports` console (`report_meta`) —
 * the NAME, one-line SUMMARY, optional rich-text DESCRIPTION and URL SLUG of
 * each numbered report (`/edit/reports/{1..7}`), moved out of the hardcoded
 * `ALL_REPORTS` / `PROGRAM_UNIT` literals in `app/edit/reports/page.tsx` and
 * the per-page `<h1>` / `metadata.title` strings so a superuser can edit them
 * in place ("Edit details", `components/edit/report-details-sheet.tsx` →
 * `app/api/edit/report-meta/[n]`).
 *
 * `REPORT_META_DEFAULTS` is the FALLBACK for a report with no row — the
 * migration (`prisma/migrations/20260920120000_report_meta`) is DDL only,
 * since migrations never INSERT (#584, `migrations-empty-db-safe.test.ts`),
 * and `npm run seed` is the synthetic-fixture wiper, not a config channel. So
 * the table starts EMPTY everywhere and every page renders from these until a
 * superuser saves; `loadReportMeta` fills every `ReportKey` either way. A row,
 * once present, wins ENTIRELY (its `descriptionHtml` included, so a superuser
 * can clear report 7's default description to none — a `?? default` there
 * would make NULL unreachable). Only report 7 has a default description: the
 * former hardcoded "Sources" disclosure of the report 7 page (now `components/edit/reports/mentored-publications-body.tsx`), as
 * bullets.
 *
 * `loadReportMeta` is wrapped in React's `cache()` so a report page's
 * `generateMetadata` and its `ReportHeader` share ONE `findMany` per request
 * (the `loadConsoleTabs` precedent, `lib/edit/console-tabs.server.ts`).
 *
 * The description is sanitized on WRITE by the route (`sanitizeOverview`) and
 * the sanitizer's output is what is stored; the render path re-runs
 * `sanitizeOverviewHtml` on read as defense in depth (the overview precedent,
 * `lib/api/manual-layer.ts` `getEffectiveOverview`).
 *
 * The slug is the report's future address (`/edit/reports/<slug>`, the
 * registry plan of 2026-09-20); the NUMBER stays the stable key, so a slug is
 * a renameable field, not an identity. Unique in the table; stored but not
 * yet routed on — nothing reads it until the dynamic page lands.
 *
 * Server-only (reads `@/lib/db`); imported by server pages, `ReportHeader`
 * and the route handler, never by a `"use client"` component — the editor
 * island takes the meta as props.
 */
import { cache } from "react";

import { db } from "@/lib/db";

// Re-exported for server callers (the route); the client editor imports the
// db-free module directly — this one drags `@/lib/db` into any bundle.
export { isValidReportSlug, REPORT_SLUG_MAX } from "@/lib/edit/report-slug";

/** The numbered reports, as the `report_key` column spells them.
 *
 *  "10" (Display titles) is RETIRED: it moved to the Titles queue
 *  (`/edit/titles-queue`). Its number is not reused, and a stored
 *  `report_meta` row for it is simply never read — `loadReportMeta` iterates
 *  these keys, not the table's rows, so an orphaned row cannot resurface it
 *  or break a load (`scripts/sql/retire-report-10-display-titles.sql` is the
 *  optional cleanup). Reports 11–13 (Core users, Output over time, Grants
 *  citing the core) are core-only and skip it on purpose. */
export const REPORT_KEYS = [
  "1",
  "2",
  "3",
  "4",
  "5",
  "6",
  "7",
  "8",
  "9",
  "11",
  "12",
  "13",
  "14",
  "15",
  "16",
  "17",
  "18",
  "19",
  "20",
  "21",
  "22",
  "23",
  "24",
  "25",
  "26",
  "27",
  "28",
  "29",
  "30",
] as const;
export type ReportKey = (typeof REPORT_KEYS)[number];

/** Whether `v` is one of {@link REPORT_KEYS} — a string, never the number. */
export function isReportKey(v: unknown): v is ReportKey {
  return typeof v === "string" && (REPORT_KEYS as readonly string[]).includes(v);
}

/** Cap on `name` (the `report_meta.name` column width). */
export const REPORT_NAME_MAX = 120;
/** Cap on `summary` (the `report_meta.summary` column width). The description
 *  cap is `OVERVIEW_MAX_LENGTH` (`lib/edit/validators.ts`), shared with the
 *  sanitizer. */
export const REPORT_SUMMARY_MAX = 500;

/** Report 7's default description — what the page's hardcoded "Sources"
 *  disclosure used to say (one entry per mentorship type in filter order, then
 *  the source not yet loaded), on the `overview` tag allowlist. Re-sanitized on
 *  read like a stored row (`ReportHeader`). */
const MENTORED_PUBS_DESCRIPTION_HTML = [
  '<p>Pairs come from these sources. Each is a checkbox under "Type of mentorship".</p>',
  "<ul>",
  "<li><strong>MD</strong> — MD students' pairs, recorded by the Areas of Concentration (AOC) program — the MD scholarly-concentration program — in its pairing sheet. Carries the graduation year and, for recent classes, the entry year.</li>",
  "<li><strong>MD-PhD (program office)</strong> — Pairs from the MD-PhD program office's list, loaded with the AOC sheet. No entry or graduation years yet.</li>",
  "<li><strong>ECR</strong> — Early Career Research pairs from the same sheet (classes 2018–2023). Carries the graduation year.</li>",
  "<li><strong>PhD / MD-PhD thesis advisor</strong> — Thesis-advisor pairs from the Graduate School's Jenzabar records (MAJSP). Conferral year from Jenzabar; start year from the Enterprise Directory student record.</li>",
  "<li><strong>Postdoc supervisor</strong> — The postdoc's reporting manager from the ED appointment record, with appointment start and end dates. For roughly one in seven, the manager on record is a lab administrator rather than the PI.</li>",
  "<li><strong>Likely mentee (from co-authorship)</strong> — Not on any roster: a trainee-type co-author who publishes repeatedly with this faculty member. Inferred, unconfirmed.</li>",
  "<li><strong>Possible mentee (from co-authorship)</strong> — The same inference for research staff or MD alumni, who may be peers rather than trainees. Off by default.</li>",
  "<li><strong>Faculty-asserted</strong> — Added by the mentor on their Scholars profile, or confirmed there from a co-authorship suggestion.</li>",
  "<li><strong>Self-reported (Faculty Review)</strong> — Mentees the faculty member listed in the annual Faculty Review Tool, whether or not they added them to their profile. Counted only when linked to a WCM person (matched by name, or linked by the mentor in Scholars); no year.</li>",
  "</ul>",
].join("\n");

/** Report 27's default description: what each citing type is and where it
 *  comes from, the own-work rule and the stage caveat. On the `overview` tag
 *  allowlist; re-sanitized on read like a stored row (`ReportHeader`). */
const DOWNSTREAM_REACH_DESCRIPTION_HTML = [
  "<p>How papers, especially basic (T0) and early-translation (T1) ones, were later taken up by clinical work. A paper counts when at least one citing document of a checked type cites it. Every number on the page opens the list of what it counts.</p>",
  "<ul>",
  "<li><strong>Guidelines and policy</strong>: health authority documents on NCBI Bookshelf (WHO, NICE, CDC, AHRQ, the National Academies, not their workshop proceedings), and clinical guidelines and consensus statements in PubMed. Report 24 lists the same documents.</li>",
  "<li><strong>Registered trials</strong>: studies on ClinicalTrials.gov that list the paper as a background reference.</li>",
  "<li><strong>Patents</strong>: US patents that cite the paper, from Reliance on Science (Marx and Fuegi), CC BY-NC 4.0, with patent details from USPTO PatentsView. Related patents (one patent family) count as one invention. A patent citing a paper does not mean the paper's authors hold the patent. Report 25 lists the same inventions.</li>",
  "<li><strong>Clinical studies</strong>: articles that cite the paper and that NIH iCite flags as clinical, meaning a clinical trial, clinical study or guideline by PubMed publication type. Titles, journals and years come from PubMed.</li>",
  "<li><strong>Systematic reviews</strong>: PubMed articles typed Systematic Review or Meta-Analysis (by publication type), as the policy import classifies them; one also typed as a guideline or consensus statement counts under Guidelines and policy. Report 24 lists the same reviews.</li>",
  "</ul>",
  "<p>The authors' own work is left out unless you uncheck that filter: a registered trial one of the paper's authors is an investigator on, or a clinical study that shares a confirmed WCM author with the paper it cites.</p>",
  "<p>ReCiterAI assigns each paper's translational stage from its abstract or summary. Nobody reviews the stages by hand. A stage counts only when the model was not unsure, and everything else is under No stage. A later stage is not a better one.</p>",
  "<p>The People tab counts a person's first- or senior-author papers and lists people with at least three of them cited downstream by a checked type, those with the most papers cited beyond reviews first. It describes where their work was taken up, not its quality.</p>",
].join("\n");

/** The hardcoded defaults — the strings `app/edit/reports/page.tsx` and the
 *  seven pages used to carry inline, minus the "N. " prefix (`reportLabel`
 *  re-adds it). The fallback for a report with no `report_meta` row; a row
 *  wins over these entirely. */
export const REPORT_META_DEFAULTS: Record<
  ReportKey,
  { slug: string; name: string; summary: string; descriptionHtml: string | null }
> = {
  "1": {
    slug: "optimize-membership",
    name: "Optimize membership",
    summary:
      "REMOVE / ADD membership recommendations from PubMed co-authorship and MeSH cancer-relevance signals.",
    descriptionHtml: null,
  },
  "2": {
    slug: "nci-table-2a",
    name: "NCI Table 2a",
    summary:
      "NCI CCSG Data Table 2A funding review — confirm or correct the AI-suggested Cancer-Relevant Percent; Program comes from center membership.",
    descriptionHtml: null,
  },
  "3": {
    slug: "publications",
    // Kind-neutral wording: for a core this report's set is confirmed core
    // usages, not member publications. One shared catalog serves all four
    // kinds, so the blurb must be true of each.
    name: "Publications",
    summary:
      "This unit's publications, joined to Journal Impact Factor and paper-level impact-score data.",
    descriptionHtml: null,
  },
  "4": {
    slug: "grants",
    name: "Grants",
    summary: "Grants active for the center's members during a chosen period, with new awards flagged.",
    descriptionHtml: null,
  },
  "5": {
    slug: "clinical-trials",
    name: "Clinical Trials",
    summary:
      "Clinical trials led by the center's members as principal investigator, in every OnCore status, with ClinicalTrials.gov links.",
    descriptionHtml: null,
  },
  "6": {
    slug: "nih-funded-pubs",
    name: "NIH-funded pubs",
    summary: "This unit's publications with a matched NIH RePORTER funding link.",
    descriptionHtml: null,
  },
  "7": {
    slug: "mentors-and-mentees",
    name: "Mentors and mentees",
    summary:
      "Who mentors whom, and every publication a learner co-authored with a mentor — the MD program's AOC pairing sheet, MD-PhD program office, Jenzabar thesis advisors, ED postdoc and volunteer appointments, faculty-reported mentees, co-authorship inferences — with impact factor and citations. Access is granted per person or per unit.",
    descriptionHtml: MENTORED_PUBS_DESCRIPTION_HTML,
  },
  "8": {
    slug: "article-count",
    name: "Article counts",
    summary:
      "Distinct articles per calendar or fiscal year for the scholars matching a person type, primary department, article type, minimum Journal Impact Factor and author position. Open to every unit administrator.",
    descriptionHtml: null,
  },
  "9": {
    slug: "high-impact-publications",
    name: "Top clinical and high-impact journal publications",
    summary:
      "Articles in top-tier journals (JAMA, Lancet, NEJM, JCO, Sci Transl Med, Nature, Blood, Circulation, Science, Cell) with impact factor, WCM first/last authors, Entrez date and NIH citations. Access is granted per person.",
    descriptionHtml: null,
  },
  // 11–13: core-only (`REPORT_NUMBERS_BY_KIND.core`). 10 is retired, not reused.
  "11": {
    slug: "core-users",
    name: "Core users",
    summary:
      "The people and departments behind this core's confirmed publications, with known clients marked.",
    descriptionHtml: null,
  },
  "12": {
    slug: "core-output-over-time",
    name: "Output over time",
    summary:
      "Confirmed publications per calendar year or year added to PubMed, split by the evidence that confirmed them.",
    descriptionHtml: null,
  },
  "13": {
    slug: "core-grants",
    name: "Grants citing the core",
    summary:
      "NIH grants linked to this core's confirmed publications through NIH RePORTER and ReCiter, one row per award.",
    descriptionHtml: null,
  },
  "14": {
    slug: "grant-attribution",
    name: "Grant attribution",
    summary:
      "How the weekly check sorted NIH awards matched to scholars by name: confirmed, hidden as someone else's, or sent to a curator.",
    descriptionHtml: null,
  },
  "15": {
    slug: "nih-biosketches",
    name: "NIH biosketches",
    summary:
      "Every NIH biosketch found in a scholar's InfoEd grant applications: ORCID iD, MyNCBI bibliography, and statement text, with disagreements flagged.",
    descriptionHtml: null,
  },
  "16": {
    slug: "nih-bibliography-discrepancies",
    name: "NIH bibliography discrepancies",
    summary:
      "Publications on a scholar's public MyNCBI bibliography that are not confirmed on their profile, and the reverse.",
    descriptionHtml: null,
  },
  "17": {
    slug: "publication-cancer-relevance",
    name: "Publication cancer relevance",
    summary:
      "Is each research and clinical member's publication cancer relevant? MCC rule for preprints, errata, letters, comments, editorials and retractions, an AI call on topic for the rest; reviews are judged on topic and flagged separately. Confirm or flip it here.",
    descriptionHtml: null,
  },
  "18": {
    slug: "publication-citation-report",
    name: "Publication citation report",
    summary:
      "The center's publications in a period, each WCM author with their current program, and the cancer relevance answer. Downloads as EVAL's .xlsx.",
    descriptionHtml: null,
  },
  "19": {
    slug: "collaborative-publication-matrix",
    name: "Collaborative publication matrix",
    summary:
      "Per program, how many cancer-relevant publications were inter-programmatic, intra-programmatic, inter-institutional or high impact. EVAL's matrix, with its xlsx.",
    descriptionHtml: null,
  },
  "20": {
    slug: "shared-resource-usage",
    name: "Shared resource usage",
    summary:
      "One quarter of iLab core charges by program: dollars at each shared resource, the share of members using it, every WCM core, and subsidy by lab.",
    descriptionHtml: null,
  },
  "21": {
    slug: "fk-awards",
    name: "F and K awards",
    summary:
      "NIH fellowship (F) and career development (K) awards held by research members and by trainees in their labs, with the mentor and program, and awards whose holder has no mentor record.",
    descriptionHtml: null,
  },
  "22": {
    slug: "cross-campus-duplicates",
    name: "Cross-campus duplicates",
    summary:
      "WCM scholars who probably also hold a Cornell Ithaca NetID, with the evidence for each pair: the directory, a shared ORCID iD or email, or the same name.",
    descriptionHtml: null,
  },
  "23": {
    slug: "vice-chairs",
    name: "Vice Chairs",
    summary:
      "Vice Chair roles across all departments, with each title as the department publishes it. Filter by area, department or hospital site.",
    descriptionHtml: null,
  },
  "24": {
    slug: "policy-citations",
    name: "Guideline and policy citations",
    summary:
      "Publications cited by health authorities (WHO, NICE, CDC, AHRQ, National Academies), clinical guidelines, consensus statements and systematic reviews, by publication, by citing document or by person. Open to every unit administrator, for every unit; it opens on the units they administer.",
    descriptionHtml: null,
  },
  "25": {
    slug: "patent-citations",
    name: "Patent citations",
    summary:
      "Publications cited in a US patent, by publication, by invention or by person, with related patents counted once. Open to every unit administrator, for every unit; it opens on the units they administer.",
    descriptionHtml: null,
  },
  "26": {
    slug: "translational-portfolio",
    name: "Translational portfolio",
    summary:
      "Where research articles sit between basic research and population health (translational stages T0 to T3–4), by year, unit and research area, with the scholars doing the work at each stage.",
    descriptionHtml: null,
  },
  "27": {
    slug: "downstream-reach",
    name: "Downstream reach",
    summary:
      "How papers, especially basic and early-translation ones, were later cited by guidelines and policy, registered trials, patents, clinical studies and systematic reviews, by paper, by citing document or by person. Open to every unit administrator, for every unit; it opens on the units they administer.",
    descriptionHtml: DOWNSTREAM_REACH_DESCRIPTION_HTML,
  },
  "28": {
    slug: "h-index",
    name: "h-index",
    summary:
      "The h-index of each scholar in a list, a unit or a person type, highest first: the same number as the Bibliometrics tab, from ReCiter on NIH iCite citation counts. Open to everyone with a console role, for every unit; it opens on the units they administer.",
    descriptionHtml: null,
  },
  "29": {
    slug: "year-in-review",
    name: "Year in review",
    summary:
      "A unit's numbers for a yearly infographic or newsletter: publications, journals, new grants and awards, NIH funding, sponsors, media mentions and WCM news stories, each with the list it counts and a sentence to copy. Counts the full-time and part-time faculty of the time, or today's, year by year; a center counts its members.",
    descriptionHtml: null,
  },
  "30": {
    slug: "cancer-clinical-trials",
    name: "Cancer clinical trials",
    summary:
      "Clinical trials led from a department, division or center: trials opened per year by sponsor type and phase, each count with the list it counts. Accrual, treating physicians and the open trial portfolio follow as their data is loaded.",
    descriptionHtml: null,
  },
};

/** One report's editable metadata as the pages consume it. `descriptionHtml`
 *  is the stored (write-sanitized) HTML, or `null` for "no description". */
export type ReportMeta = {
  key: ReportKey;
  slug: string;
  name: string;
  summary: string;
  descriptionHtml: string | null;
};

/**
 * Every report's metadata, keyed by {@link ReportKey} — the table's row where
 * one exists, else that report's {@link REPORT_META_DEFAULTS} entry, so every
 * key is present whether or not its row exists. A row wins whole (a stored
 * NULL description is "none", not "fall back"). One `findMany` per request
 * (`cache()`): a page's `generateMetadata` and its header both call this and
 * share the read.
 */
export const loadReportMeta = cache(async (): Promise<Map<ReportKey, ReportMeta>> => {
  const rows = await db.read.reportMeta.findMany({
    select: { reportKey: true, slug: true, name: true, summary: true, descriptionHtml: true },
  });
  const byKey = new Map(rows.map((r) => [r.reportKey, r] as const));
  const out = new Map<ReportKey, ReportMeta>();
  for (const key of REPORT_KEYS) {
    const src = byKey.get(key) ?? REPORT_META_DEFAULTS[key];
    out.set(key, {
      key,
      slug: src.slug,
      name: src.name,
      summary: src.summary,
      descriptionHtml: src.descriptionHtml,
    });
  }
  return out;
});

/** One report's metadata — {@link loadReportMeta} narrowed to `key`. Always
 *  resolves (the defaults guarantee every key). */
export async function reportMetaFor(key: ReportKey): Promise<ReportMeta> {
  const meta = (await loadReportMeta()).get(key);
  // Unreachable — `loadReportMeta` sets every `REPORT_KEYS` entry — but the
  // Map type can't say so.
  if (!meta) throw new Error(`report_meta: no entry for report ${key}`);
  return meta;
}

/** Cap on `requestedBy` (the `report_meta.requested_by` column width). */
export const REPORT_REQUESTED_BY_MAX = 200;
/** Cap on `requestMemo` (a TEXT column; the cap keeps a paste bounded). */
export const REPORT_REQUEST_MEMO_MAX = 5000;

/** Who asked for a report, when, and what was asked (`requested_on` as
 *  `YYYY-MM-DD`), plus when the row was last saved. Report editors only: the
 *  header loads it for a superuser and hands it to the "Edit details" sheet;
 *  nothing renders it on the report. All null for a report with no row. */
export type ReportRequestRecord = {
  requestedBy: string | null;
  requestedOn: string | null;
  requestMemo: string | null;
  updatedAt: string | null;
};

export async function loadReportRequestRecord(key: ReportKey): Promise<ReportRequestRecord> {
  const row = await db.read.reportMeta.findUnique({
    where: { reportKey: key },
    select: { requestedBy: true, requestedOn: true, requestMemo: true, updatedAt: true },
  });
  return {
    requestedBy: row?.requestedBy ?? null,
    requestedOn: row?.requestedOn ? row.requestedOn.toISOString().slice(0, 10) : null,
    requestMemo: row?.requestMemo ?? null,
    updatedAt: row?.updatedAt ? row.updatedAt.toISOString() : null,
  };
}

/** The numbered label the index cards and page `<h1>`s show — `"3. Publications"`. */
export function reportLabel(meta: Pick<ReportMeta, "key" | "name">): string {
  return `${meta.key}. ${meta.name}`;
}

/** The `generateMetadata` value for `/edit/reports/[n]` — the report's name
 *  in the console's `<title>` pattern, noindex like every `/edit/*` page. */
export async function reportPageMetadata(
  key: ReportKey,
): Promise<{ title: string; robots: { index: false; follow: false } }> {
  const meta = await reportMetaFor(key);
  return {
    title: `${meta.name} — Scholars Console`,
    robots: { index: false, follow: false },
  };
}
