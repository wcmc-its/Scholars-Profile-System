/**
 * Report 18 — Publication citation report body. Unit-gated, center-only
 * (`REPORT_NUMBERS_BY_KIND`); the download route
 * (`/api/edit/center/[code]/pub-citation`) takes the same query string behind
 * the same `canEditUnit` gate.
 *
 * EVAL's publication export: the period, the as-of date, the membership type
 * and the relevance filter are GET params on a plain form; the table and the `.xlsx`
 * show the same rows in the same seven columns. The answers come from report
 * 17 (`center_publication_relevance`).
 */
import { FilterChips, ReportCard, ReportDownload, ReportStats } from "@/components/edit/reports/report-ui";
import { ScholarHoverCard } from "@/components/edit/scholar-hover-card";
import { nci2aHref, nci2aUnitQuery } from "@/lib/edit/nci-2a-report";
import {
  parsePubCitationParams,
  PUB_CITATION_COLUMNS,
  PUB_CITATION_RELEVANCE_LABELS,
  pubCitationChips,
  pubCitationQueryString,
} from "@/lib/edit/pub-citation-report";
import { loadPubCitationReport } from "@/lib/edit/pub-citation-report.server";
import type { ReportRender, UnitReportProps } from "@/lib/edit/report-registry";
import { PubJournal, PubTitle } from "@/components/publication/pub-html";

const CONTROL =
  "border-apollo-border-strong bg-apollo-surface h-[34px] rounded-md border px-2 text-sm";
const TH =
  "text-muted-foreground px-3 py-2.5 align-bottom text-xs font-semibold tracking-[0.08em] uppercase";

const longDate = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });

export async function renderPubCitationReport({
  code,
  kind,
  searchParams,
  basePath,
}: UnitReportProps): Promise<ReportRender> {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(searchParams))
    for (const x of Array.isArray(v) ? v : v === undefined ? [] : [v]) sp.append(k, x);
  const params = parsePubCitationParams(sp);
  const { rows, unknownTenure } = await loadPubCitationReport(code, params);
  const unitQuery = nci2aUnitQuery(code, kind);
  const yes = rows.filter((r) => r.relevant === true).length;

  return {
    aside: (
      <ReportDownload
        href={`/api/edit/center/${encodeURIComponent(code)}/pub-citation?${pubCitationQueryString(params)}`}
        testId="pub-citation"
      />
    ),
    main: (
      <div className="mt-7 flex min-w-0 flex-col gap-5">
        <ReportCard>
          <form
            action={basePath}
            className="flex flex-wrap items-end gap-3"
            data-testid="pub-citation-filters"
          >
            {[...new URLSearchParams(unitQuery).entries()].map(([k, v]) => (
              <input key={k} type="hidden" name={k} value={v} />
            ))}
            <label className="flex flex-col gap-1 text-[13px]">
              From
              <input type="date" name="start" defaultValue={params.start} className={CONTROL} />
            </label>
            <label className="flex flex-col gap-1 text-[13px]">
              To
              <input type="date" name="end" defaultValue={params.end} className={CONTROL} />
            </label>
            <label className="flex flex-col gap-1 text-[13px]">
              Members as of
              <input type="date" name="asOf" defaultValue={params.asOf} className={CONTROL} />
            </label>
            <label className="flex flex-col gap-1 text-[13px]">
              Membership type
              <select name="membership" defaultValue={params.membership} className={CONTROL}>
                <option value="research">Research</option>
                <option value="clinical">Clinical</option>
                <option value="all">All</option>
              </select>
            </label>
            <label className="flex flex-col gap-1 text-[13px]">
              Publications
              <select name="relevance" defaultValue={params.relevance} className={CONTROL}>
                {Object.entries(PUB_CITATION_RELEVANCE_LABELS).map(([v, label]) => (
                  <option key={v} value={v}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="submit"
              className="border-foreground/40 hover:bg-apollo-surface-2 h-[34px] rounded border px-3 text-sm"
            >
              Apply
            </button>
          </form>
          {/* The filters, directly above the headline numbers. */}
          <div className="mt-6">
            <FilterChips
              chips={pubCitationChips(params).map((c) => ({
                group: c.group,
                value: c.value,
                removeHref: c.removeQuery === null ? null : nci2aHref(basePath, unitQuery, c.removeQuery),
              }))}
              testId="pub-citation-chips"
            />
          </div>
          <div className="mt-5">
            <ReportStats
              stats={[
                { value: rows.length.toLocaleString(), label: "publications" },
                { value: yes.toLocaleString(), label: "cancer relevant" },
                ...(unknownTenure > 0
                  ? [{ value: unknownTenure.toLocaleString(), label: "on unknown WCM tenure" }]
                  : []),
              ]}
            />
          </div>
        </ReportCard>
        <section className="bg-apollo-surface border-apollo-border min-w-0 rounded-[var(--apollo-radius-card)] border">
          {rows.length === 0 ? (
            <p className="text-muted-foreground px-5 py-8 text-sm">
              No publications match these filters.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table
                className="w-full min-w-[1100px] border-collapse text-[13px] leading-snug"
                data-testid="pub-citation-table"
              >
                <thead>
                  <tr className="bg-apollo-surface-2 text-left">
                    {PUB_CITATION_COLUMNS.map((c, i) => (
                      <th key={c} className={i === 0 ? `${TH} pl-5` : TH}>
                        {c}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.pmid} className="border-apollo-border border-b align-top">
                      <td className="py-3 pr-3 pl-5 font-semibold">
                        <PubTitle value={r.title} />
                      </td>
                      <td className="p-3">
                        {r.investigators.map((i) => (
                          <div key={i.cwid}>
                            <ScholarHoverCard cwid={i.cwid}>
                              <span>{i.line}</span>
                            </ScholarHoverCard>
                          </div>
                        ))}
                      </td>
                      <td className="p-3">
                        <PubJournal as="span" className="not-italic" value={r.journal} />
                      </td>
                      <td className="p-3 whitespace-nowrap">{longDate(r.date)}</td>
                      <td className="p-3">
                        {r.relevant === null ? "" : r.relevant ? "Yes" : "No"}
                      </td>
                      <td className="p-3">
                        <a
                          href={`https://pubmed.ncbi.nlm.nih.gov/${r.pmid}/`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="underline-offset-2 hover:underline"
                        >
                          {r.pmid}
                        </a>
                      </td>
                      <td className="py-3 pr-5 pl-3">{r.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
        <ReportCard>
          <ul
            className="text-muted-foreground list-disc space-y-1 pl-5 text-[13px]"
            data-testid="pub-citation-assumptions"
          >
            <li>
              Rows: publications added to PubMed in the period with at least one confirmed author
              who is a {params.membership === "all" ? "" : `${params.membership} `}member of this
              center on {longDate(params.asOf)}, counted only from while that member was at WCM.
              {unknownTenure > 0 &&
                ` ${unknownTenure.toLocaleString()} are included only through members with no known WCM start date.`}
            </li>
            <li>
              Investigators: every confirmed WCM author, with a credited member&rsquo;s program.
            </li>
            <li>Program: each member&rsquo;s current program.</li>
            <li>
              Reviews are a separate marker from cancer relevance. Only cancer-relevant non-reviews
              feed the collaborative publication matrix.
            </li>
            <li>
              Cancer relevant and Notes: the answer and reason from the Publication cancer relevance
              report. Blank when it has not been scored.
            </li>
          </ul>
        </ReportCard>
      </div>
    ),
  };
}
