/**
 * GET /api/edit/reports/translational-portfolio/items?<report query>&kind=&staged=1&start=1&page=
 * — the list a report 26 count opens in the side panel: one page of papers,
 * grants or trials in the report's scope (`loadPortfolioItems`), with the
 * total the count shows. Same gate as the report. A scholar-scoped list
 * (`cwid`, a Scholars row's count) also needs the check their portfolio link
 * uses (`loadBibliometricsAccess`): the report's gate is wider. `no-store`.
 */
import { NextResponse } from "next/server";

import { getEffectiveEditSession } from "@/lib/auth/effective-identity";
import { getPartnerEditSession } from "@/lib/auth/partner-login";
import { loadBibliometricsAccess } from "@/lib/edit/bibliometrics-access";
import {
  canViewTranslationalPortfolioReport,
  isTranslationalPortfolioReportEnabled,
  loadPortfolioItems,
  parsePortfolioParams,
  PORTFOLIO_ITEM_KINDS,
  type PortfolioItemKind,
} from "@/lib/edit/translational-portfolio-report";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (!isTranslationalPortfolioReportEnabled()) return new NextResponse("Not found", { status: 404 });
  const session = (await getEffectiveEditSession()) ?? (await getPartnerEditSession());
  if (!session) return new NextResponse("Unauthorized", { status: 401 });
  if (!(await canViewTranslationalPortfolioReport(session))) return new NextResponse("Forbidden", { status: 403 });

  const sp = new URL(request.url).searchParams;
  const kind = sp.get("kind") ?? "";
  if (!(PORTFOLIO_ITEM_KINDS as readonly string[]).includes(kind)) return new NextResponse("Bad request", { status: 400 });
  const p = parsePortfolioParams(sp);
  if (p.cwid && !(await loadBibliometricsAccess([p.cwid])).has(p.cwid)) return new NextResponse("Forbidden", { status: 403 });

  const data = await loadPortfolioItems(p, kind as PortfolioItemKind, sp.get("staged") === "1", sp.get("start") === "1");
  return NextResponse.json(data, { headers: { "cache-control": "no-store" } });
}
