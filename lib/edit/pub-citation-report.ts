/**
 * Report 18 — Publication citation report: the center's publications in a
 * period with their `center_publication_relevance` answer, in the shape of
 * EVAL's publication export (Title | Investigators | Journal | Publication
 * Date | Cancer Relevant | PubMed ID | Notes). Params, row shape, the
 * investigator line and the workbook; the loader is
 * `pub-citation-report.server.ts`. DB-free.
 *
 * Which publications and members are in scope is the shared attribution
 * (`center-pub-attribution.ts`): members active on the as-of date, each with
 * their current program (SPS keeps no program history), publications only
 * from their WCM tenure.
 *
 * Exempt from SCHOLAR_EXPORT_CAP (approved 2026-10-29) on the condition that
 * the export carries NO CWID column: publication-grain citation data with
 * investigator names only, like the NCI 2A export.
 */
import ExcelJS from "exceljs";

import { addCriteriaSheet, boldRow, workbookBuffer } from "@/lib/edit/report-xlsx";
import { htmlToPlainText } from "@/lib/utils";

export type PubCitationMembershipType = "research" | "clinical" | "all";
/** Jackie Q4 (2026-10-29): relevance and review are independent; only "relevant" feeds report 19. */
export type PubCitationRelevance = "relevant" | "reviews" | "all";

export type PubCitationParams = {
  /** `YYYY-MM-DD`, both ends inclusive. */
  start: string;
  end: string;
  /** The reporting date members are read on, `YYYY-MM-DD`. */
  asOf: string;
  membership: PubCitationMembershipType;
  relevance: PubCitationRelevance;
};

export type PubCitationRow = {
  pmid: string;
  title: string;
  journal: string | null;
  /** `Publication.dateAddedToEntrez` (else 1 January of `year`) as `YYYY-MM-DD`. */
  date: string;
  /** Null = the relevance step has not decided it. */
  relevant: boolean | null;
  reason: string | null;
  /** Every confirmed WCM author in byline order; `line` is "Last, First - PROGRAM"
   *  ({@link investigatorLine}). The cwid is for the page's hover card only and
   *  never reaches the workbook. */
  investigators: Array<{ cwid: string; line: string }>;
};

export const PUB_CITATION_COLUMNS = [
  "Title",
  "Investigators",
  "Journal",
  "Publication Date",
  "Cancer Relevant",
  "PubMed ID",
  "Notes",
] as const;

const TYPES: readonly PubCitationMembershipType[] = ["research", "clinical", "all"];
const RELEVANCE: readonly PubCitationRelevance[] = ["relevant", "reviews", "all"];

export const PUB_CITATION_RELEVANCE_LABELS: Record<PubCitationRelevance, string> = {
  relevant: "Cancer-relevant, excluding reviews",
  reviews: "Cancer-relevant reviews",
  all: "All",
};

/** Does the relevance filter keep a publication with this answer and review marker? */
export const keepsRelevance = (
  filter: PubCitationRelevance,
  p: { relevant: boolean | null; isReview: boolean },
) => filter === "all" || (p.relevant === true && p.isReview === (filter === "reviews"));
const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** Defaults: this calendar year to date, as of today, research members, relevant non-reviews. */
export function parsePubCitationParams(sp: URLSearchParams, now = new Date()): PubCitationParams {
  const date = (k: string, fallback: string) => {
    const v = sp.get(k) ?? "";
    return ISO.test(v) && !Number.isNaN(Date.parse(v)) ? v : fallback;
  };
  const today = now.toISOString().slice(0, 10);
  const membership = sp.get("membership") as PubCitationMembershipType | null;
  const relevance = sp.get("relevance") as PubCitationRelevance | null;
  return {
    start: date("start", `${today.slice(0, 4)}-01-01`),
    end: date("end", today),
    asOf: date("asOf", today),
    membership: membership && TYPES.includes(membership) ? membership : "research",
    relevance: relevance && RELEVANCE.includes(relevance) ? relevance : "relevant",
  };
}

export const pubCitationQueryString = (p: PubCitationParams) =>
  new URLSearchParams({
    start: p.start,
    end: p.end,
    asOf: p.asOf,
    membership: p.membership,
    relevance: p.relevance,
  }).toString();

const chipDate = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

/** The active filters as chips (report 26's rules). The period and the
 *  membership date always have a value: grey at the default, else removable
 *  back to it. Membership type and relevance chip only when not "All", and
 *  come off to "All" (the defaults narrow, so they show). `removeQuery` is
 *  the filter query without the chip; null = not removable. */
export function pubCitationChips(
  p: PubCitationParams,
  now = new Date(),
): { group: string; value: string; removeQuery: string | null }[] {
  const d = parsePubCitationParams(new URLSearchParams(), now);
  const qs = (over: Partial<PubCitationParams>) => pubCitationQueryString({ ...p, ...over });
  const chips: { group: string; value: string; removeQuery: string | null }[] = [
    {
      group: "Published",
      value: p.start === p.end ? chipDate(p.start) : `${chipDate(p.start)} to ${chipDate(p.end)}`,
      removeQuery: p.start === d.start && p.end === d.end ? null : qs({ start: d.start, end: d.end }),
    },
    { group: "Members as of", value: chipDate(p.asOf), removeQuery: p.asOf === d.asOf ? null : qs({ asOf: d.asOf }) },
  ];
  if (p.membership !== "all") {
    chips.push({
      group: "Membership type",
      value: p.membership === "research" ? "Research" : "Clinical",
      removeQuery: qs({ membership: "all" }),
    });
  }
  if (p.relevance !== "all") {
    chips.push({ group: "Publications", value: PUB_CITATION_RELEVANCE_LABELS[p.relevance], removeQuery: qs({ relevance: "all" }) });
  }
  return chips;
}

/** "Given Middle Surname" → "Surname, Given Middle". A one-word name is left alone. */
export function lastFirst(fullName: string): string {
  const words = fullName.trim().split(/\s+/).filter(Boolean);
  if (words.length < 2) return fullName.trim();
  return `${words[words.length - 1]}, ${words.slice(0, -1).join(" ")}`;
}

/** EVAL's line: "Last, First - PROGRAM", the bare name for an author not credited as a member. */
export const investigatorLine = (fullName: string, programCode: string | null) =>
  programCode ? `${lastFirst(fullName)} - ${programCode}` : lastFirst(fullName);

const relevantLabel = (r: boolean | null) => (r === null ? "" : r ? "Yes" : "No");

export function pubCitationCriteria(p: PubCitationParams): Array<[string, string]> {
  return [
    ["Period", `${p.start} to ${p.end} (date added to PubMed, else 1 January of the year)`],
    ["Members as of", p.asOf],
    ["Program", "Each member's current program"],
    [
      "Membership type",
      p.membership === "all"
        ? "All members"
        : `${p.membership[0].toUpperCase()}${p.membership.slice(1)} members`,
    ],
    ["Publications included", PUB_CITATION_RELEVANCE_LABELS[p.relevance]],
    ["WCM tenure", "Only publications from while the member was at WCM"],
  ];
}

/**
 * EVAL's workbook: one sheet per answer ("Cancer Relevance = No", then
 * "= Yes", then "= Not scored" when any), the seven columns, one investigator
 * per line. Then the Criteria sheet. No CWID column (see the cap note above).
 */
export async function buildPubCitationWorkbook(
  rows: readonly PubCitationRow[],
  params: PubCitationParams,
  generatedAt: Date,
  /** Rows credited only through members of unknown WCM tenure. */
  unknownTenure = 0,
): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const groups: Array<[string, PubCitationRow[]]> = [
    ["No", rows.filter((r) => r.relevant === false)],
    ["Yes", rows.filter((r) => r.relevant === true)],
    ["Not scored", rows.filter((r) => r.relevant === null)],
  ];
  for (const [label, group] of groups) {
    if (group.length === 0 && (label !== "Yes" || params.relevance === "all")) continue;
    const ws = wb.addWorksheet(`Cancer Relevance = ${label}`);
    ws.addRow([...PUB_CITATION_COLUMNS]);
    boldRow(ws, 1);
    for (const r of group)
      ws.addRow([
        htmlToPlainText(r.title, Number.POSITIVE_INFINITY),
        r.investigators.map((i) => i.line).join("\n"),
        r.journal ? htmlToPlainText(r.journal, Number.POSITIVE_INFINITY) : "",
        new Date(`${r.date}T00:00:00Z`),
        relevantLabel(r.relevant),
        r.pmid,
        r.reason ?? "",
      ]);
    [58, 48, 25, 17, 17, 15, 50].forEach((w, i) => (ws.getColumn(i + 1).width = w));
    for (const c of [1, 2, 3, 6, 7])
      ws.getColumn(c).alignment = { wrapText: true, vertical: "top" };
    ws.getColumn(4).numFmt = "dd mmm yyyy";
  }
  addCriteriaSheet(wb, [
    ...pubCitationCriteria(params),
    ["Publications", rows.length.toLocaleString()],
    ["Included on unknown WCM tenure", unknownTenure.toLocaleString()],
    ["Generated", generatedAt.toISOString()],
  ]);
  return workbookBuffer(wb);
}
