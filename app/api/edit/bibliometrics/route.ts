/**
 * GET /api/edit/bibliometrics?cwid=&authorship=&from=&to=[&format=docx|xlsx]
 * GET /api/edit/bibliometrics?cwid=&part=reach
 *
 * One scholar's Bibliometrics report (`EDIT_BIBLIOMETRICS`, off ⇒ 404): the
 * section model as JSON for the `/edit` tab, or the same model as a Word
 * attachment with `format=docx` or a workbook with `format=xlsx`. Read-only; nothing is persisted.
 *
 * `part=reach` answers `{ reach }` instead: the tab's "Downstream reach"
 * block, or null unless `DOWNSTREAM_REACH_REPORT` is on and the viewer can
 * open report 27 for this scholar (`loadScholarReach`), with its Shared
 * reach box (`shared`) when report 27's Shared reach tab opens for this
 * scholar (`loadScholarSharedReach`, run beside it, so the block does not
 * wait twice). It is its own request
 * because it depends on the scholar alone: the tab does not wait for it, and a
 * filter change does not run it again. It is scoped to the viewer, so it is
 * not part of the report model or the Word document.
 *
 * `part=citing&level=<level>[&offset=&sort=&q=]` answers `{ docs, total }`:
 * one page of the citing documents behind one Citing documents count of the
 * tab, inside the same filters, each with the articles it cites
 * (`loadCitingDocuments`). `level=policy` is the Guidelines or policy row, its
 * three levels together. `sort` is newest (default), oldest or title; `q`
 * searches titles. Asked for when the count panel opens and as it scrolls, so
 * the report does not ship every document.
 *
 * `part=cited&level=<Downstream reach row>&pmids=<a,b,…>` answers
 * `{ notable }`: each listed article's most notable citing document of that
 * row's type, report 27's pick (`loadCitedNotable`), for the count panel's
 * "Cited by" lines; at most one page of PMIDs, and only articles the row lists.
 *
 * `part=paper-docs&pmid=<pmid>[&only=<report 27 type>]` answers `{ groups }`,
 * report 27's `paper-docs` shape: one Most impactful papers row's citing
 * documents per type, for its count chips (`loadPaperDocs`). Under this
 * route's gate, not report 27's, so a scholar can open their own; only for
 * the scholar's visible research articles inside the filters (404 otherwise).
 *
 * Auth + targeting mirror `GET /api/edit/cv/outline` exactly: `?cwid=` defaults
 * to the session cwid, and a foreign target is gated by the SAME
 * `authorizeCvExport` predicate (the scholar, a superuser or comms steward, a
 * granted proxy, an org-unit owner/curator, or the read-only observer role).
 */
import { type NextRequest, NextResponse } from "next/server";

import { db } from "@/lib/db";
import { logEditDenial } from "@/lib/edit/authz";
import {
  CITED_PMIDS_MAX,
  isBibliometricsEnabled,
  isCitingLevel,
  isImpactKey,
  parseBibliometricsFilters,
  parsePanelSort,
} from "@/lib/edit/bibliometrics";
import { buildBibliometricsDocx } from "@/lib/edit/bibliometrics-docx";
import {
  loadBibliometrics,
  loadBibliometricsReport,
  loadCitedNotable,
  loadCitingDocuments,
  loadPaperDocs,
} from "@/lib/edit/bibliometrics-loader";
import { buildBibliometricsWorkbook, loadCitingDocRows } from "@/lib/edit/bibliometrics-xlsx";
import { patentReportHref } from "@/lib/edit/bibliometrics-patents";
import { isTranslationalPortfolioReportEnabled } from "@/lib/edit/translational-portfolio-report";
import { scholarPortfolioPath } from "@/lib/edit/translational-portfolio-scholar";
import { loadScholarReach, loadScholarSharedReach } from "@/lib/edit/downstream-reach-entry";
import { REACH_TYPES } from "@/lib/edit/downstream-reach-report";
import { authorizeCvExport } from "@/lib/edit/overview-authz";
import { type ProxyLookup } from "@/lib/edit/proxy-authz";
import { editError, editOk, logEditFailure, resolveEditIdentity } from "@/lib/edit/request";
import { type UnitScholarLookup } from "@/lib/edit/unit-scholar-authz";

const PATH = "/api/edit/bibliometrics";

export async function GET(request: NextRequest): Promise<Response> {
  // Flag first — a dormant feature 404s before any session or DB work.
  if (!isBibliometricsEnabled()) return editError(404, "not_found");

  const id = await resolveEditIdentity();
  if (!id) return new NextResponse(null, { status: 401 });
  const { session, realCwid, impersonatedCwid } = id;

  const params = new URL(request.url).searchParams;
  const requested = params.get("cwid")?.trim();
  const targetCwid = requested && requested.length > 0 ? requested : session.cwid;

  const authz = await authorizeCvExport({
    session,
    realCwid,
    impersonatedCwid,
    entityId: targetCwid,
    proxyDb: db.read as unknown as ProxyLookup,
    unitDb: db.read as unknown as UnitScholarLookup,
  });
  if (!authz.ok) {
    logEditDenial({ actorCwid: session.cwid, targetCwid, path: PATH, reason: authz.reason });
    return editError(403, authz.reason);
  }

  if (params.get("part") === "reach") {
    // A door into another report: its failure leaves the tab without the block,
    // and the Shared reach box's failure leaves the block without that box.
    const failed = (err: unknown) => {
      logEditFailure(PATH, err);
      return null;
    };
    const [reach, shared] = await Promise.all([
      loadScholarReach(targetCwid, session).catch(failed),
      loadScholarSharedReach(targetCwid, session).catch(failed),
    ]);
    return editOk({ reach: reach && shared ? { ...reach, shared } : reach });
  }

  if (params.get("part") === "citing") {
    const level = params.get("level");
    if (!isCitingLevel(level)) return editError(400, "invalid_level", "level");
    try {
      const offset = Number(params.get("offset") ?? 0);
      const out = await loadCitingDocuments(targetCwid, parseBibliometricsFilters(params), level, {
        offset: Number.isInteger(offset) && offset >= 0 && offset <= 1_000_000 ? offset : 0,
        sort: parsePanelSort(params.get("sort")),
        q: (params.get("q") ?? "").trim().slice(0, 200),
      });
      if (!out) return editError(404, "scholar_not_found", "cwid");
      return editOk(out);
    } catch (err) {
      logEditFailure(PATH, err);
      return editError(500, "read_failed");
    }
  }

  if (params.get("part") === "cited") {
    const level = params.get("level");
    if (!isImpactKey(level)) return editError(400, "invalid_level", "level");
    const pmids = (params.get("pmids") ?? "").split(",").filter((p) => /^\d{1,16}$/.test(p));
    if (pmids.length === 0 || pmids.length > CITED_PMIDS_MAX) return editError(400, "invalid_pmids", "pmids");
    try {
      const notable = await loadCitedNotable(targetCwid, parseBibliometricsFilters(params), level, pmids);
      if (!notable) return editError(404, "scholar_not_found", "cwid");
      return editOk({ notable });
    } catch (err) {
      logEditFailure(PATH, err);
      return editError(500, "read_failed");
    }
  }

  if (params.get("part") === "paper-docs") {
    const pmid = params.get("pmid") ?? "";
    if (!/^\d{1,16}$/.test(pmid)) return editError(400, "invalid_pmid", "pmid");
    const only = params.get("only");
    const type = REACH_TYPES.find((t) => t === only) ?? null;
    if (only !== null && type === null) return editError(400, "invalid_type", "only");
    try {
      const out = await loadPaperDocs(targetCwid, parseBibliometricsFilters(params), pmid, type);
      if (!out) return editError(404, "not_found", "pmid");
      return NextResponse.json(out, { headers: { "cache-control": "no-store" } });
    } catch (err) {
      logEditFailure(PATH, err);
      return editError(500, "read_failed");
    }
  }

  try {
    if (params.get("format") === "xlsx") {
      const loaded = await loadBibliometrics(targetCwid, parseBibliometricsFilters(params));
      if (!loaded) return editError(404, "scholar_not_found", "cwid");
      const citing = await loadCitingDocRows(loaded.articles.map((p) => p.pmid));
      const buffer = await buildBibliometricsWorkbook(loaded.report, loaded.articles, citing);
      return new NextResponse(new Uint8Array(buffer), {
        status: 200,
        headers: {
          "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "Content-Disposition": `attachment; filename="bibliometrics-${targetCwid}-${loaded.report.asOf}.xlsx"`,
          "Cache-Control": "no-store",
        },
      });
    }

    const report = await loadBibliometricsReport(targetCwid, parseBibliometricsFilters(params));
    if (!report) return editError(404, "scholar_not_found", "cwid");
    if (params.get("format") !== "docx") {
      // The link to report 25, only for a viewer who may open it.
      if (report.patents.papers > 0) report.patents.reportHref = await patentReportHref(session, targetCwid);
      // The link to this scholar's translational portfolio page, whose gate is
      // report 26 on plus the same `authorizeCvExport` this request passed.
      if (report.stages && isTranslationalPortfolioReportEnabled()) {
        report.stages.portfolioHref = scholarPortfolioPath(targetCwid);
      }
      return editOk({ report });
    }

    const buffer = await buildBibliometricsDocx(report);
    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "Content-Disposition": `attachment; filename="bibliometrics-${targetCwid}.docx"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    logEditFailure(PATH, err);
    return editError(500, "read_failed");
  }
}
