/**
 * GET /edit/coi/export?tab=<tab>&<the tab's own filters> — a download of the
 * current `/edit/coi` tab under its current filters, every row (not one page).
 *
 *  - `tab=scholars`, or no `tab`: the roster as CSV, unchanged. Superuser +
 *    `EDIT_DATA_QUALITY_DASHBOARD` on, else 404 — a bulk scholar export, NOT
 *    the page's gate (the page is open to observers, content editors,
 *    `coi_office` and grantees). Scope is always `{ all: true }`, filters as
 *    on the page, capped at DATA_QUALITY_EXPORT_CAP. `gap` is sanitized to
 *    `"all" | "has-coi"`: the Profiles-only headshot/overview gap values never
 *    apply here (module doc comment on `lib/api/data-quality.ts`).
 *  - `tab=suggestions|companies|followthrough|dataquality`: an `.xlsx`
 *    (`lib/edit/coi-office-xlsx.ts`), the tab's rows plus a Criteria sheet.
 *    Gate: `canViewDashboard(s, "coi")`, then `canExportCoiTab`
 *    (`lib/edit/dashboard-access.ts`): superuser or `coi_office`, and
 *    `canViewCoiItemLevel` for the three item-level tabs. Observers, content
 *    editors and ad hoc `dash:coi` grantees get a 404, as does any other tab.
 *
 * Exempt from SCHOLAR_EXPORT_CAP (Paul Albert, 2026-12-01): COI office is a
 * trusted role; superuser + coi_office only. A hard ceiling still applies:
 * over COI_EXPORT_MAX_ROWS rows in any sheet the export is REFUSED (400 with a
 * message), never truncated. The log line says who took the file and how many
 * rows, never who is in it.
 *
 * `force-dynamic`, no-store. `maxDuration` is inert under `output:
 * "standalone"`; the real budget is CloudFront's 30s origin-read timeout
 * (`/edit*` behavior).
 */
import { NextResponse, type NextRequest } from "next/server";

import { loadAllCoiSuggestions } from "@/lib/api/coi-office";
import { loadAllCoiCompanies } from "@/lib/api/coi-office-companies";
import { loadCoiDataQuality } from "@/lib/api/coi-office-data-quality";
import { loadCoiFollowThrough } from "@/lib/api/coi-office-followthrough";
import {
  buildDataQualityCsv,
  loadDataQualityExport,
  loadDataQualityFacets,
  parseDataQualityParams,
} from "@/lib/api/data-quality";
import { getEffectiveEditSession } from "@/lib/auth/effective-identity";
import { getSession } from "@/lib/auth/session-server";
import { db } from "@/lib/db";
import { canExportCoiTab, canViewDashboard } from "@/lib/edit/dashboard-access";
import { isDataQualityDashboardEnabled } from "@/lib/edit/data-quality";
import {
  COI_EXPORT_MAX_ROWS,
  COI_TAB_LABEL,
  FOLLOW_THROUGH_LISTS,
  parseCoiCompanyParams,
  parseCoiFollowThroughParams,
  parseCoiSuggestionParams,
} from "@/lib/edit/coi-office-params";
import {
  buildCoiWorkbook,
  companiesSheet,
  companyCriteria,
  dataQualityCriteria,
  dataQualitySheets,
  followThroughCriteria,
  followThroughSheets,
  suggestionCriteria,
  suggestionsSheet,
  type CoiSheet,
} from "@/lib/edit/coi-office-xlsx";

export const dynamic = "force-dynamic";

const XLSX_TABS = ["suggestions", "companies", "followthrough", "dataquality"] as const;
type XlsxTab = (typeof XLSX_TABS)[number];

/** Encoded unit value (`dept:CODE`, `div:CODE`, `center:CODE`, `inst:CODE`) →
 *  the label the page's unit filter shows, for the Criteria sheet. */
function unitLabelMap(f: Awaited<ReturnType<typeof loadDataQualityFacets>>) {
  const m = new Map<string, string>();
  for (const d of f.departments) {
    m.set(d.value, d.label);
    for (const v of d.divisions) m.set(v.value, `${v.label} (${d.label})`);
  }
  for (const o of [...f.centers, ...f.institutions]) m.set(o.value, o.label);
  return m;
}

function notFound() {
  return new NextResponse("Not found", { status: 404 });
}

function tooMany(total: number, what: string) {
  return new NextResponse(
    `This export would have ${total.toLocaleString("en-US")} ${what}, over the ${COI_EXPORT_MAX_ROWS.toLocaleString("en-US")}-row limit. Narrow the filters and try again.`,
    {
      status: 400,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
    },
  );
}

export async function GET(request: NextRequest) {
  const session = await getEffectiveEditSession();
  if (!session) {
    return new NextResponse("Unauthorized", { status: 401 });
  }
  const sp = request.nextUrl.searchParams;
  const tab = sp.get("tab") ?? "scholars";
  if (tab === "scholars") return rosterCsv(request, session);
  if (!(XLSX_TABS as readonly string[]).includes(tab)) return notFound();
  if (!(await canViewDashboard(session, "coi")) || !canExportCoiTab(session, tab)) {
    return notFound();
  }

  const xtab = tab as XlsxTab;
  const now = new Date();
  let sheets: CoiSheet[];
  let criteria: (readonly [string, string])[];
  if (xtab === "suggestions") {
    const requested = parseCoiSuggestionParams(sp);
    // Students & alumni: superuser only, as on the page.
    const params = {
      ...requested,
      includeStudents: session.isSuperuser && requested.includeStudents,
    };
    const { total, groups } = await loadAllCoiSuggestions(
      db.read,
      params,
      COI_EXPORT_MAX_ROWS,
      now,
    );
    if (groups === null) return tooMany(total, "scholar-company rows");
    sheets = [suggestionsSheet(groups)];
    criteria = suggestionCriteria(
      params,
      params.unitValues.length ? unitLabelMap(await loadDataQualityFacets(db.read)) : undefined,
    );
  } else if (xtab === "companies") {
    const params = parseCoiCompanyParams(sp);
    const { total, rows } = await loadAllCoiCompanies(db.read, params, COI_EXPORT_MAX_ROWS);
    if (rows === null) return tooMany(total, "companies");
    sheets = [companiesSheet(rows)];
    criteria = companyCriteria(params);
  } else if (xtab === "followthrough") {
    const { days } = parseCoiFollowThroughParams(sp);
    const data = await loadCoiFollowThrough(
      db.read,
      { days, pages: { ignored: 1, disclosed: 1, reopened: 1 } },
      now,
      COI_EXPORT_MAX_ROWS,
      COI_EXPORT_MAX_ROWS,
    );
    const over = FOLLOW_THROUGH_LISTS.find((l) => data[l].total > COI_EXPORT_MAX_ROWS);
    if (over) return tooMany(data[over].total, `rows in one list`);
    sheets = followThroughSheets(data);
    criteria = followThroughCriteria(days);
  } else {
    const data = await loadCoiDataQuality(
      db.read,
      { pages: { blanktype: 1, lawfirm: 1 } },
      COI_EXPORT_MAX_ROWS,
    );
    const biggest = Math.max(data.noGroup.total, data.blanktype.total, data.lawfirm.total);
    if (biggest > COI_EXPORT_MAX_ROWS) return tooMany(biggest, "rows in one check");
    sheets = dataQualitySheets(data);
    criteria = dataQualityCriteria();
  }

  // Attribution reads the REAL cwid: under "View as" the file goes to the
  // person signed in, not to the target.
  const realCwid = (await getSession())?.cwid ?? session.cwid;
  const impersonatedCwid = session.cwid === realCwid ? null : session.cwid;
  console.log(
    JSON.stringify({
      event: "export_coi_office",
      realCwid,
      impersonatedCwid,
      tab: xtab,
      rows: Object.fromEntries(sheets.map((s) => [s.name, s.rows.length])),
      ts: now.toISOString(),
    }),
  );

  const buffer = await buildCoiWorkbook({
    tab: xtab,
    sheets,
    criteria,
    viewer: impersonatedCwid ? `${realCwid} (viewing as ${impersonatedCwid})` : realCwid,
    generatedAt: now,
  });
  const date = now.toISOString().slice(0, 10);
  const slug = COI_TAB_LABEL[xtab].toLowerCase().replace(/[^a-z]+/g, "-");
  return new NextResponse(new Uint8Array(buffer), {
    status: 200,
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="coi-${slug}-${date}.xlsx"`,
      "Content-Length": String(buffer.byteLength),
      "Cache-Control": "no-store",
    },
  });
}

/** The Scholars tab's roster CSV: superuser only, exactly as before the tabs. */
async function rosterCsv(
  request: NextRequest,
  session: NonNullable<Awaited<ReturnType<typeof getEffectiveEditSession>>>,
) {
  if (!session.isSuperuser || !isDataQualityDashboardEnabled()) {
    return notFound();
  }

  const params = parseDataQualityParams(request.nextUrl.searchParams);
  const gap = params.gap === "has-coi" ? "has-coi" : "all";

  const { rows, total, truncated } = await loadDataQualityExport(
    {
      scope: { all: true },
      query: params.q,
      roleCategories: params.roleCategories,
      unitValues: params.unitValues,
      gap,
      includeHidden: params.includeHidden,
    },
    db.read,
  );

  console.log(
    JSON.stringify({
      event: "export_coi_roster",
      cwid: session.cwid,
      rows: rows.length,
      total,
      truncated,
      ts: new Date().toISOString(),
    }),
  );

  const csv = buildDataQualityCsv(rows, { includeProfileCols: false, includeCoi: true });
  const date = new Date().toISOString().slice(0, 10);
  return new NextResponse(csv, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="coi-${date}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
