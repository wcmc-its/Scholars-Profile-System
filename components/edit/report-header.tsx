/**
 * The shared header of every `/edit/reports/[report]` page (the reports
 * redesign, 2026-09-24): a "Report N" eyebrow; the report's name from
 * `report_meta` (`lib/edit/report-meta.ts`) as the `<h1>`; beside it the
 * access badge — the default audience plus "+ N others" for hand-added
 * grantees, opening "Who can open this report" (`ReportAccessPopover`; the
 * page hands over its props, since only it knows the gate) and, as a small
 * text link beside the badge, "Edit details" (`ReportDetailsSheet`, a client
 * island) for a superuser, or "Manage access" for a comms steward who can
 * change a row-granted report's grants; the page's own dynamic subtitle
 * (`children`); when the report has a description, a closed-by-default "About
 * this report" disclosure; and, at the right, the body's own controls
 * (`aside`).
 *
 * `compact` (report 27 only, spec F2, 2026-11-29) puts the title row on one
 * line: the `<h1>`, a small muted "Report N · About" whose About shows and
 * hides the description (no "About this report" line), and at the right the
 * body's `aside` and a ⋯ menu (`ReportHeaderMenu`) holding the access badge,
 * "Edit details" and the body's `menu`. It drops the eyebrow line and the
 * disclosure's summary line: about 60 px of height above the body. Off by
 * default, and every other report renders exactly as before. With `about`
 * (report 27, 2026-11-30: one About), the panel also holds the body's own
 * definitions after the description.
 *
 * An async SERVER component: the meta read is `cache()`d, so it shares the
 * page's `generateMetadata` read. The request record is read only for a
 * superuser — report editors only, never rendered on the report.
 *
 * The description is stored write-sanitized (`sanitizeOverview`, the route)
 * and re-sanitized here on read (`sanitizeOverviewHtml`) before the raw
 * `dangerouslySetInnerHTML` — the overview precedent (`lib/api/manual-layer.ts`).
 */
import * as React from "react";

import { ReportAccessPopover, type ReportAccessPopoverProps } from "@/components/edit/report-access-popover";
import { ReportDetailsSheet } from "@/components/edit/report-details-sheet";
import type { EditSession } from "@/lib/auth/superuser";
import { loadReportRequestRecord, reportMetaFor, type ReportKey } from "@/lib/edit/report-meta";
import { sanitizeOverviewHtml } from "@/lib/edit/validators";
import { OVERVIEW_HTML_CLASS } from "@/lib/utils";
import { Caret, SUMMARY_NO_MARKER } from "@/components/ui/caret";
import {
  ReportAbout,
  ReportAboutPanel,
  ReportAboutToggle,
  ReportHeaderMenu,
} from "@/components/edit/report-header-client";

export type ReportHeaderProps = {
  /** Which report — the `report_meta.report_key`. */
  n: ReportKey;
  /** The effective session; only `isSuperuser` is read (the meta editor's gate). */
  session: Pick<EditSession, "isSuperuser">;
  /** The access badge's props, composed by the page — `mode: "unit"` for a
   *  unit-gated report, `mode: "person"` with the grant rows (and, for report
   *  8, its audience and note) for a row-granted one. Omitted → no badge. */
  access?: ReportAccessPopoverProps;
  /** The page's dynamic subtitle `<p>`, rendered under the heading row. */
  children?: React.ReactNode;
  /** Under `CoreReportsHeader` (a core's report): that header owns the `<h1>`
   *  and its selected tab already names the report, so the name here is a
   *  screen-reader-only `<h2>` and the badge rides the eyebrow row. */
  underCoreHeader?: boolean;
  /** The body's own controls for the right-hand side (report 24's export
   *  button). */
  aside?: React.ReactNode;
  /** The one-line title row (report 27): see the module comment. Ignored
   *  under `underCoreHeader`. */
  compact?: boolean;
  /** With `compact`: the body's items for the ⋯ menu, after the badge and
   *  "Edit details" (report 27's export sheets). */
  menu?: React.ReactNode;
  /** With `compact`: the body's own title block (`ReportRender.heading`, report
   *  26's unit page), streamed in; the report's name shows until it arrives
   *  and whenever it is empty. */
  heading?: Promise<React.ReactNode | undefined>;
  /** With `compact`: the body's own About content (`ReportRender.about`,
   *  report 27's definitions), shown in the About panel after the
   *  description. Given, About shows even when the report has no
   *  description. Omitted → the description alone, as before. */
  about?: React.ReactNode;
  /** With `heading`: the page's query, so a filter change shows the title
   *  fallback at once instead of holding the old page (the body's boundaries
   *  are keyed the same way). */
  headingKey?: string;
};

/** The body's title block, or the report's own title without one. */
async function BodyHeading({ heading, fallback }: { heading: Promise<React.ReactNode | undefined>; fallback: React.ReactNode }) {
  return (await heading) ?? fallback;
}

export async function ReportHeader({
  n,
  session,
  access,
  children,
  underCoreHeader = false,
  aside,
  compact = false,
  menu,
  heading,
  headingKey,
  about,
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
  if (compact && !underCoreHeader) {
    const hasMenu = Boolean(badge || sheet || menu);
    const hasAbout = meta.descriptionHtml !== null || about !== undefined;
    const body = (
      <div data-testid="report-header-compact">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          {(() => {
            const title = (
              <>
                <h1 className="m-0 text-[26px] leading-[1.2] font-bold tracking-[-0.01em]">{meta.name}</h1>
                <span className="text-muted-foreground text-[13px] tabular-nums">
                  Report {n}
                  {hasAbout && (
                    <>
                      {" · "}
                      <ReportAboutToggle />
                    </>
                  )}
                </span>
              </>
            );
            return heading ? (
              <React.Suspense key={headingKey} fallback={title}>
                <BodyHeading heading={heading} fallback={title} />
              </React.Suspense>
            ) : (
              title
            );
          })()}
          {(aside || hasMenu) && (
            <div className="ml-auto flex items-center gap-1.5">
              {aside}
              {hasMenu && (
                <ReportHeaderMenu fallback={menu}>
                  {badge && (
                    <div className="flex flex-col items-start gap-1">
                      <span className="text-muted-foreground text-xs">Who can open it</span>
                      {badge}
                    </div>
                  )}
                  {sheet && <div>{sheet}</div>}
                  {menu}
                </ReportHeaderMenu>
              )}
            </div>
          )}
        </div>
        <div className="text-muted-foreground mt-1.5 max-w-[760px] text-[15px]" data-testid="report-header-rendered">
          {children}
          {hasAbout && (
            <ReportAboutPanel className="mt-2 text-sm">
              {meta.descriptionHtml !== null && (
                <div
                  className={OVERVIEW_HTML_CLASS}
                  dangerouslySetInnerHTML={{ __html: sanitizeOverviewHtml(meta.descriptionHtml) }}
                />
              )}
              {about}
            </ReportAboutPanel>
          )}
        </div>
      </div>
    );
    return hasAbout ? <ReportAbout>{body}</ReportAbout> : body;
  }
  return (
    <div className="flex flex-wrap items-start justify-between gap-6">
      <div className="min-w-0 flex-1">
        {underCoreHeader ? (
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="sr-only">{meta.name}</h2>
            <span className="text-muted-foreground text-xs font-semibold tracking-[0.08em] uppercase tabular-nums">
              Report {n}
            </span>
            {badge}
            {sheet}
          </div>
        ) : (
          <>
            <div className="text-muted-foreground mb-1.5 text-xs font-semibold tracking-[0.08em] uppercase tabular-nums">
              Report {n}
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="m-0 text-[26px] font-bold tracking-[-0.01em]">{meta.name}</h1>
              {badge}
              {sheet}
            </div>
          </>
        )}
        <div className="text-muted-foreground mt-2 max-w-[760px] text-[15px]" data-testid="report-header-rendered">
          {children}
          {meta.descriptionHtml !== null && (
            <details className="mt-2 text-sm" data-testid="report-description">
              <summary className={`flex w-fit items-center gap-1 cursor-pointer ${SUMMARY_NO_MARKER}`}>
                <Caret />About this report</summary>
              <div
                className={OVERVIEW_HTML_CLASS}
                dangerouslySetInnerHTML={{ __html: sanitizeOverviewHtml(meta.descriptionHtml) }}
              />
            </details>
          )}
        </div>
      </div>
      {aside && <div className="flex max-w-[340px] flex-col items-end gap-1.5 text-right">{aside}</div>}
    </div>
  );
}
