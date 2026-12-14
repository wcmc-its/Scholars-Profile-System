/**
 * GET /api/edit/reports/downstream-reach/paper-docs — one Publications row's
 * citing documents, as JSON, for the row's count chips and "All N citing
 * documents ›" (report 27, spec F3). Takes the page's query string with `pmid` set, and
 * `only=<type>` for one type; without it, every ticked type, one group each,
 * in `REACH_TYPE_ORDER` (the row's chips' order).
 *
 * The same gate as the download route (`../route.ts`), in the same order:
 * `DOWNSTREAM_REACH_REPORT` off → 404, before the session or any query is
 * read · no session → 401 · not someone who can open the report
 * (`canViewDownstreamReachReport`) → 403. No `pmid` → 400. `no-store`.
 *
 * Each group is the Citing documents view filtered to the paper and the type
 * (`loadReachDocs`, the list `reachLinks.paperDocs` opens), so its `total` is
 * the chip's count, and a paper outside the filters has none. At most
 * `REACH_PAPER_DOCS_LIMIT` documents per group, newest first; the row links to the
 * drill-down for the rest.
 */
import { NextResponse } from "next/server";

import { getEffectiveEditSession } from "@/lib/auth/effective-identity";
import {
  canViewDownstreamReachReport,
  isDownstreamReachReportEnabled,
  loadReachDocs,
  parseReachParams,
  REACH_PAPER_DOCS_LIMIT,
  REACH_TYPE_ORDER,
  REACH_TYPES,
  resolveReachParams,
  tickedTypes,
  withReachDocDetails,
  type ReachPaperDocsGroup,
} from "@/lib/edit/downstream-reach-report";
import { canSeeT0Substage } from "@/lib/edit/t0-substage";
import { htmlToPlainText } from "@/lib/utils";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (!isDownstreamReachReportEnabled()) return new NextResponse("Not found", { status: 404 });
  const session = await getEffectiveEditSession();
  if (!session) return new NextResponse("Unauthorized", { status: 401 });
  if (!(await canViewDownstreamReachReport(session))) return new NextResponse("Forbidden", { status: 403 });
  const sp = new URL(request.url).searchParams;
  const parsed = parseReachParams(sp, { t0Substage: canSeeT0Substage(session) });
  const params = await resolveReachParams({ ...parsed, view: "documents", docSort: "recent", page: 1 });
  if (!params.pmid) return new NextResponse("Bad request", { status: 400 });

  const only = REACH_TYPES.find((t) => t === sp.get("only")) ?? null;
  // The groups in the chips' order (`REACH_TYPE_ORDER`), ticked types only.
  const ticked = tickedTypes(params);
  const types = REACH_TYPE_ORDER.filter((t) => ticked.includes(t) && (only === null || t === only));
  const groups: ReachPaperDocsGroup[] = await Promise.all(
    types.map(async (t) => {
      const page = await loadReachDocs({ ...params, ctypes: [t] }, REACH_PAPER_DOCS_LIMIT, 0);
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
  return NextResponse.json(
    { groups: groups.filter((g) => g.total > 0) },
    { headers: { "cache-control": "no-store" } },
  );
}
