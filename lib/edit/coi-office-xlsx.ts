/**
 * `/edit/coi` tabs as an `.xlsx` (`app/edit/coi/export/route.ts`): the
 * current tab under its current filters, every row (not one page), then a
 * Criteria sheet. Suggestions and Companies are one sheet each;
 * Follow-through is its three lists and Data quality its three checks, one
 * sheet per list. Built on the shared workbook pieces (`report-xlsx.ts`).
 *
 * Pure: takes rows already loaded, reads nothing.
 */
import ExcelJS from "exceljs";

import type { CoiSuggestionGroup } from "@/lib/api/coi-office";
import type { CoiCompanyRow } from "@/lib/api/coi-office-companies";
import type { CoiDataQuality, CoiDataQualityRow } from "@/lib/api/coi-office-data-quality";
import type { CoiFollowThrough, CoiFollowThroughRow } from "@/lib/api/coi-office-followthrough";
import {
  COI_AGE_BUCKETS,
  COI_DISCLOSURES_LABEL,
  COI_REASON_LABEL,
  COI_RESOLVED_BY_LABEL,
  COI_STATUS_LABEL,
  COI_TAB_LABEL,
  type CoiCompanyParams,
  type CoiSuggestionParams,
  type CoiTab,
} from "@/lib/edit/coi-office-params";
import { addCriteriaSheet, addListSheet, workbookBuffer } from "@/lib/edit/report-xlsx";

type Cell = string | number;
export type CoiSheet = { name: string; columns: string[]; rows: Cell[][] };

const yes = (b: boolean) => (b ? "Yes" : "");
const statusLabel = (s: string) => (COI_STATUS_LABEL as Record<string, string>)[s] ?? s;
const reasonLabel = (r: string) => COI_REASON_LABEL[r] ?? r;

// ---------------------------------------------------------------------------
// Suggestions
// ---------------------------------------------------------------------------

export const SUGGESTION_COLUMNS = [
  "Scholar",
  "CWID",
  "Department",
  "Title",
  "Company (as written)",
  "Canonical company",
  "Tier",
  "Attribution",
  "Status",
  "Reason",
  "Papers",
  "PMIDs",
  "Newest paper",
  "Nearest disclosed",
  "Nearest disclosed score",
  "Days open",
  "No disclosures on file",
];

export function suggestionsSheet(groups: readonly CoiSuggestionGroup[]): CoiSheet {
  return {
    name: "Suggestions",
    columns: SUGGESTION_COLUMNS,
    rows: groups.map((g) => {
      // Newest first already (`buildSuggestionGroups`).
      const pmids = [...new Set(g.evidence.map((e) => e.pmid))];
      const newest = g.evidence[0];
      return [
        g.scholarName,
        g.cwid,
        g.deptName ?? "",
        g.scholarTitle ?? "",
        g.entities.join("; "),
        g.canonicalEntity ?? "",
        g.tier,
        g.attribution === "scholar" ? "Scholar" : "Unattributed",
        statusLabel(g.status),
        g.feedbackReasons.map(reasonLabel).join("; "),
        pmids.length,
        pmids.join("; "),
        newest ? (newest.pubDate ?? (newest.year !== null ? String(newest.year) : "")) : "",
        g.nearestDisclosedEntity ?? "",
        g.nearestDisclosedScore ?? "",
        g.daysOpen ?? "",
        yes(!g.hasDisclosures),
      ];
    }),
  };
}

// ---------------------------------------------------------------------------
// Companies
// ---------------------------------------------------------------------------

export const COMPANY_COLUMNS = [
  "Company",
  "Also written",
  "Company key",
  "Disclose it",
  "Named, not disclosed",
  "High papers",
  "High pairs",
  "Medium papers",
  "Newest paper",
];

export function companiesSheet(rows: readonly CoiCompanyRow[]): CoiSheet {
  return {
    name: "Companies",
    columns: COMPANY_COLUMNS,
    rows: rows.map((r) => [
      r.name,
      r.variants.join("; "),
      r.companyKey,
      r.disclosers,
      r.undisclosed,
      r.highPapers,
      r.highPairs,
      r.mediumPapers ?? "",
      r.newest ?? "",
    ]),
  };
}

// ---------------------------------------------------------------------------
// Follow-through
// ---------------------------------------------------------------------------

const FT_LEAD = [
  "Scholar",
  "CWID",
  "Department",
  "No disclosures on file",
  "Company",
  "Company key",
];

function ftLead(r: CoiFollowThroughRow): Cell[] {
  return [
    r.scholarName,
    r.cwid,
    r.deptName ?? "",
    yes(!r.hasDisclosures),
    r.companyName,
    r.companyKey,
  ];
}

export function followThroughSheets(data: CoiFollowThrough): CoiSheet[] {
  return [
    {
      name: "No response",
      columns: [...FT_LEAD, "Papers", "First seen", "Days open"],
      rows: data.ignored.rows.map((r) => [
        ...ftLead(r),
        r.papers,
        r.firstSeen ?? "",
        r.daysOpen ?? "",
      ]),
    },
    {
      name: "Later disclosed",
      columns: [...FT_LEAD, "Tier", "Papers", "First seen", "Resolved"],
      rows: data.disclosed.rows.map((r) => [
        ...ftLead(r),
        r.tier,
        r.papers,
        r.firstSeen ?? "",
        r.lastSeen ?? "",
      ]),
    },
    {
      name: "Reopened",
      columns: [...FT_LEAD, "Tier", "Papers", "First seen", "Reopened", "Status now"],
      rows: data.reopened.rows.map((r) => [
        ...ftLead(r),
        r.tier,
        r.papers,
        r.firstSeen ?? "",
        r.reopened ?? "",
        statusLabel(r.status),
      ]),
    },
  ];
}

// ---------------------------------------------------------------------------
// Data quality
// ---------------------------------------------------------------------------

const DQ_LEAD = ["Scholar", "CWID", "Department"];
const dqLead = (r: CoiDataQualityRow): Cell[] => [r.scholarName, r.cwid, r.deptName ?? ""];

export function dataQualitySheets(data: CoiDataQuality): CoiSheet[] {
  return [
    {
      name: "No group",
      columns: ["Activity type", ...DQ_LEAD, "Company", "Value range"],
      rows: data.noGroup.types.flatMap((t) =>
        t.rows.map((r) => [t.activityType, ...dqLead(r), r.entity ?? "", r.value ?? ""]),
      ),
    },
    {
      name: "Blank type",
      columns: [...DQ_LEAD, "Company", "Activity group", "Value range"],
      rows: data.blanktype.rows.map((r) => [
        ...dqLead(r),
        r.entity ?? "",
        r.activityGroup ?? "",
        r.value ?? "",
      ]),
    },
    {
      name: "Possible law firm",
      columns: [...DQ_LEAD, "Activity type", "Company", "Value range"],
      rows: data.lawfirm.rows.map((r) => [
        ...dqLead(r),
        r.activityType ?? "",
        r.entity ?? "",
        r.value ?? "",
      ]),
    },
  ];
}

// ---------------------------------------------------------------------------
// Criteria
// ---------------------------------------------------------------------------

type Pair = readonly [string, string];

/** The Suggestions filters as Criteria rows. `unitLabels` maps an encoded unit
 *  value (`dept:CODE`, `div:CODE`, …) to the name the page's filter shows; a
 *  value with no label falls back to the raw value. */
export function suggestionCriteria(
  p: Omit<CoiSuggestionParams, "page">,
  unitLabels: ReadonlyMap<string, string> = new Map(),
): Pair[] {
  const age = p.age ? COI_AGE_BUCKETS.find((b) => b.key === p.age)?.label : null;
  return [
    ["Tier", p.tier === "all" ? "Any tier" : p.tier],
    [
      "Status",
      p.age
        ? "Open (set by the age filter)"
        : p.status === "all"
          ? "Any status"
          : statusLabel(p.status),
    ],
    ["Reason", p.reason ? reasonLabel(p.reason) : "Any"],
    ["Resolved by", p.resolvedBy ? COI_RESOLVED_BY_LABEL[p.resolvedBy] : "Any"],
    ["Open for", age ?? "Any"],
    [
      "Department / division",
      p.unitValues.length ? p.unitValues.map((v) => unitLabels.get(v) ?? v).join("; ") : "All",
    ],
    ["Company search", p.company || "None"],
    ["Company key", p.companyKey ?? "Any"],
    ["Published from", p.yearFrom !== null ? String(p.yearFrom) : "Any"],
    ["Published to", p.yearTo !== null ? String(p.yearTo) : "Any"],
    ["Leadership only", p.leadership ? "Yes" : "No"],
    ["Disclosures on file", p.disclosures ? COI_DISCLOSURES_LABEL[p.disclosures] : "Either"],
    ["Students and alumni", p.includeStudents ? "Included" : "Not included"],
    ["Sort", `${p.sort} (${p.dir === "asc" ? "ascending" : "descending"})`],
  ];
}

/** The Companies filters as Criteria rows. */
export function companyCriteria(p: CoiCompanyParams): Pair[] {
  return [
    ["Company search", p.q || "None"],
    ["Open suggestions counted", p.tier === "High" ? "High only" : "Any tier"],
    ["Only companies named without a disclosure", p.undisclosedOnly ? "Yes" : "No"],
    ["Sort", `${p.sort} (${p.dir === "asc" ? "ascending" : "descending"})`],
    ["Students and alumni", "Not included"],
  ];
}

export function followThroughCriteria(days: number): Pair[] {
  return [
    ["No response after", `${days} days open with no response`],
    ["Students and alumni", "Not included"],
  ];
}

export function dataQualityCriteria(): Pair[] {
  return [["Students and alumni", "Not included"]];
}

// ---------------------------------------------------------------------------
// Workbook
// ---------------------------------------------------------------------------

function widthsFor(sheet: CoiSheet): number[] {
  return sheet.columns.map((c) => (c === "PMIDs" ? 40 : Math.min(48, Math.max(12, c.length + 4))));
}

export async function buildCoiWorkbook(input: {
  tab: Exclude<CoiTab, "overview" | "scholars">;
  sheets: readonly CoiSheet[];
  criteria: readonly Pair[];
  /** Who took the file (cwid), as Criteria shows it. */
  viewer: string;
  generatedAt: Date;
}): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  for (const s of input.sheets) {
    const ws = addListSheet(wb, s.name, s.columns, widthsFor(s));
    for (const r of s.rows) ws.addRow(r);
  }
  addCriteriaSheet(wb, [
    ["Tab", COI_TAB_LABEL[input.tab]],
    ...input.criteria,
    ...input.sheets.map((s): Pair => [`Rows (${s.name})`, s.rows.length.toLocaleString("en-US")]),
    ["Generated", input.generatedAt.toISOString()],
    ["Viewer", input.viewer],
  ]);
  return workbookBuffer(wb);
}
