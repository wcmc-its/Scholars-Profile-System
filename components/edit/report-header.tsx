/**
 * The shared header of every `/edit/reports/[report]` page. One layout, the
 * same slots in the same order on every report (report header standard,
 * 2026-12-02; it replaced the default and `compact` variants):
 *
 *   1. eyebrow: "Report N", or the body's own (`eyebrow`: a drill-down page
 *      names its parent report there);
 *   2. the `<h1>` (the report's name from `report_meta`, or the body's
 *      `title`), the access badge ("Who can open this report",
 *      `ReportAccessPopover`) and "Edit details" (`ReportDetailsSheet`) for a
 *      superuser or "Manage access" for a comms steward; at the right the
 *      body's download (`aside`, `ReportDownload`);
 *   3. the definition (`children`): one static sentence on what the report
 *      counts. It never restates the filters; those are the body's chips;
 *   4. `below`: a drill-down page's own facts about its subject;
 *   5. "About this report" (`ReportAboutSheet`, a right-side drawer: what it
 *      shows, the stored description, then the body's `about`) and the
 *      body's `asOf` ("Data as of ...").
 *
 * Under `CoreReportsHeader` (a core's report) that header owns the `<h1>`, so
 * the name here is a screen-reader-only `<h2>` and the badge rides the
 * eyebrow.
 *
 * An async SERVER component: the meta read is `cache()`d, so it shares the
 * page's `generateMetadata` read. The request record is read only for a
 * superuser, for the report editor, never rendered on the report.
 *
 * The description is stored write-sanitized (`sanitizeOverview`, the route)
 * and re-sanitized here on read (`sanitizeOverviewHtml`) before the raw
 * `dangerouslySetInnerHTML`, the overview precedent (`lib/api/manual-layer.ts`).
 */
import * as React from "react";

import { ReportAccessPopover, type ReportAccessPopoverProps } from "@/components/edit/report-access-popover";
import { ReportDetailsSheet } from "@/components/edit/report-details-sheet";
import { ReportAboutSheet } from "@/components/edit/report-header-client";
import type { EditSession } from "@/lib/auth/superuser";
import { loadReportRequestRecord, reportMetaFor, type ReportKey } from "@/lib/edit/report-meta";
import { sanitizeOverviewHtml } from "@/lib/edit/validators";
import { OVERVIEW_HTML_CLASS } from "@/lib/utils";

export type ReportHeaderProps = {
  /** Which report: the `report_meta.report_key`. */
  n: ReportKey;
  /** The effective session; only `isSuperuser` is read (the meta editor's gate). */
  session: Pick<EditSession, "isSuperuser">;
  /** The access badge's props, composed by the page: `mode: "unit"` for a
   *  unit-gated report, `mode: "person"` with the grant rows for a
   *  row-granted one. Omitted: no badge. */
  access?: ReportAccessPopoverProps;
  /** The definition line. Omitted: the report's `report_meta` summary. */
  children?: React.ReactNode;
  /** Under `CoreReportsHeader`: see the module comment. */
  underCoreHeader?: boolean;
  /** In place of "Report N". */
  eyebrow?: React.ReactNode;
  /** In place of the report's name in the `<h1>`. */
  title?: React.ReactNode;
  /** The body's download, top right. */
  aside?: React.ReactNode;
  /** Under the definition: a drill-down page's facts about its subject. */
  below?: React.ReactNode;
  /** The body's own About content, after the description in the drawer. */
  about?: React.ReactNode;
  /** After "About this report": the body's "Data as of ..." (with its own
   *  separator, since the page streams it and it may be empty). */
  asOf?: React.ReactNode;
};

const EYEBROW = "text-muted-foreground text-xs font-medium tracking-[0.05em] uppercase tabular-nums";
const ABOUT_H = "text-foreground m-0 mb-1.5 text-sm font-semibold";

export async function ReportHeader({
  n,
  session,
  access,
  children,
  underCoreHeader = false,
  eyebrow,
  title,
  aside,
  below,
  about,
  asOf,
}: ReportHeaderProps) {
  const meta = await reportMetaFor(n);
  const canEditMeta = session.isSuperuser;
  const canManageAccess = access?.mode === "person" && access.canManage;
  const request = canEditMeta ? await loadReportRequestRecord(n) : null;
  const badge = access && (
    <span className="inline-flex" data-testid="report-header-access">
      <ReportAccessPopover {...access} />
    </span>
  );
  const sheet = (canEditMeta || canManageAccess) && access && (
    <ReportDetailsSheet
      n={n}
      meta={{
        slug: meta.slug,
        name: meta.name,
        summary: meta.summary,
        descriptionHtml: meta.descriptionHtml,
      }}
      canEditMeta={canEditMeta}
      request={request}
      access={access}
    />
  );
  const eyebrowEl = <span className={EYEBROW}>{eyebrow ?? `Report ${n}`}</span>;
  return (
    // Two columns under the eyebrow: the download sits in its own right column beside the
    // title, definition and About row, its top level with the title's, so its note never
    // pushes the definition down.
    <div data-testid="report-header" className="grid items-start gap-x-8 gap-y-1.5 sm:grid-cols-[minmax(0,1fr)_auto]">
      {!underCoreHeader && <div className="sm:col-span-2">{eyebrowEl}</div>}
      <div className="min-w-0">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
          {underCoreHeader ? (
            <>
              <h2 className="sr-only">{meta.name}</h2>
              {eyebrowEl}
            </>
          ) : (
            <h1 className="m-0 text-[30px] leading-[1.2] font-semibold tracking-[-0.01em]">{title ?? meta.name}</h1>
          )}
          {badge}
          {sheet}
        </div>
        <div
          className="text-muted-foreground mt-2 max-w-[720px] text-[15px] [&_p]:m-0 [&_p]:text-[15px]"
          data-testid="report-header-rendered"
        >
          {children ?? meta.summary}
        </div>
        {below}
        <div className="text-muted-foreground mt-1 flex flex-wrap items-center gap-x-2 text-sm">
          <ReportAboutSheet title={meta.name}>
            <section>
              <h3 className={ABOUT_H}>What it shows</h3>
              <p className="text-muted-foreground m-0">{meta.summary}</p>
            </section>
            {meta.descriptionHtml !== null && (
              <div
                className={OVERVIEW_HTML_CLASS}
                dangerouslySetInnerHTML={{ __html: sanitizeOverviewHtml(meta.descriptionHtml) }}
              />
            )}
            {about}
          </ReportAboutSheet>
          {asOf}
        </div>
        {/* A closed drawer prints nothing: the PDF gets the body's definitions. */}
        {about && <div className="hidden text-[12px] print:block">{about}</div>}
      </div>
      {aside && (
        <div
          className="mt-1.5 flex max-w-[360px] flex-col items-start gap-2 sm:mt-0 sm:items-end sm:text-right print:hidden"
          data-testid="report-header-aside"
        >
          {aside}
        </div>
      )}
    </div>
  );
}
