/**
 * `/edit/coi` Suggestions tab: one row per (scholar, company), the papers
 * naming that company listed as evidence inside the row (PMID, title, date,
 * the verbatim source sentence). ITEM-LEVEL: the page renders this only for
 * `canViewCoiItemLevel` and 404s the tab for anyone else.
 *
 * A plain server component. The URL is the only state: the filter bar is a
 * GET form, the column headers and pager are links, the evidence list is a
 * native `<details>`. Read-only: no dismiss, restore or feedback action.
 */
import { PubHtml, PubTitle } from "@/components/publication/pub-html";
import Link from "next/link";
import type { ReactNode } from "react";

import type { CoiEvidence, CoiSuggestionGroup, CoiSuggestionsResult } from "@/lib/api/coi-office";
import type { DataQualityFacets } from "@/lib/api/data-quality";
import {
  COI_AGE_FILTERS,
  COI_DISCLOSURES,
  COI_DISCLOSURES_LABEL,
  COI_REASON_LABEL,
  COI_RESOLVED_BY_LABEL,
  COI_STATUS_LABEL,
  COI_STATUSES,
  COI_TIERS,
  COI_BASE,
  coiCompanyHref,
  coiScholarHref,
  defaultSuggestionDir,
  pubmedUrl,
  suggestionsHref,
  type CoiSuggestionParams,
  type SuggestionSort,
} from "@/lib/edit/coi-office-params";
import { cn } from "@/lib/utils";

import { EvidenceCountLink } from "./evidence-count-link";

const cardClass = "border-apollo-border-strong bg-apollo-surface rounded-[13px] border";
const thClass = "px-3 py-2.5 font-medium";
const tdClass = "px-3 py-2 align-top";
const inputClass =
  "border-apollo-border-strong bg-apollo-surface h-8 rounded-md border px-2 text-[13px]";
const COLS = 9;

export type CoiSuggestionsProps = {
  params: CoiSuggestionParams;
  result: CoiSuggestionsResult;
  facets: Pick<DataQualityFacets, "departments">;
  /** Superuser: may include students & alumni. */
  canIncludeStudents: boolean;
};

function statusLabel(s: string): string {
  return (COI_STATUS_LABEL as Record<string, string>)[s] ?? s;
}

function SortLink({
  params,
  k,
  children,
}: {
  params: CoiSuggestionParams;
  k: SuggestionSort;
  children: ReactNode;
}) {
  const active = params.sort === k;
  const nextDir = active ? (params.dir === "asc" ? "desc" : "asc") : defaultSuggestionDir(k);
  return (
    <Link
      href={suggestionsHref({ ...params, sort: k, dir: nextDir, page: 1 })}
      title={active ? "Reverse the order" : "Sort by this column"}
      className={cn(
        "hover:text-apollo-slate whitespace-nowrap hover:underline",
        active && "text-apollo-slate",
      )}
      data-testid={`coi-sort-${k}`}
    >
      {children}
      <span aria-hidden className={cn("ml-1", !active && "opacity-40")}>
        {active ? (params.dir === "asc" ? "▲" : "▼") : "↕"}
      </span>
    </Link>
  );
}

function FilterBar({ params, facets, canIncludeStudents }: Omit<CoiSuggestionsProps, "result">) {
  return (
    <form
      method="get"
      action={COI_BASE}
      className={`${cardClass} mb-4 flex flex-wrap items-end gap-3 p-4`}
      data-testid="coi-suggestions-filters"
    >
      <input type="hidden" name="tab" value="suggestions" />
      {params.sort !== "newest" && <input type="hidden" name="sort" value={params.sort} />}
      {params.dir !== defaultSuggestionDir(params.sort) && (
        <input type="hidden" name="dir" value={params.dir} />
      )}
      {params.reason && <input type="hidden" name="reason" value={params.reason} />}
      {params.resolvedBy && <input type="hidden" name="resolved" value={params.resolvedBy} />}
      {params.age && <input type="hidden" name="age" value={params.age} />}
      {params.companyKey && <input type="hidden" name="ckey" value={params.companyKey} />}
      <label className="flex flex-col gap-1 text-[12.5px]">
        <span className="text-muted-foreground">Tier</span>
        <select name="tier" defaultValue={params.tier} className={inputClass}>
          {COI_TIERS.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
          <option value="all">Any tier</option>
        </select>
      </label>
      <label className="flex flex-col gap-1 text-[12.5px]">
        <span className="text-muted-foreground">Status</span>
        {/* The open-age filter counts open suggestions only, so it fixes the
            status at Open; the select says so rather than show a choice the
            query ignores. Removing the age chip frees it again. */}
        <select
          name="status"
          defaultValue={params.age ? "new" : params.status}
          disabled={params.age !== null}
          title={params.age ? "The open-age filter shows open suggestions only" : undefined}
          className={cn(inputClass, params.age && "opacity-60")}
          data-testid="coi-status-select"
        >
          {COI_STATUSES.map((s) => (
            <option key={s} value={s}>
              {COI_STATUS_LABEL[s]}
            </option>
          ))}
          <option value="all">Any status</option>
        </select>
        {params.age && (
          <span className="text-muted-foreground text-[11.5px]" data-testid="coi-status-age-note">
            Set to Open by the age filter
          </span>
        )}
      </label>
      <label className="flex min-w-0 flex-col gap-1 text-[12.5px]">
        <span className="text-muted-foreground">Department / division</span>
        <select
          name="unit"
          defaultValue={params.unitValues[0] ?? ""}
          className={`${inputClass} max-w-[16rem]`}
        >
          <option value="">All departments</option>
          {facets.departments.flatMap((d) => [
            <option key={d.value} value={d.value}>
              {d.label}
            </option>,
            ...d.divisions.map((v) => (
              <option key={v.value} value={v.value}>
                {`  ${v.label}`}
              </option>
            )),
          ])}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-[12.5px]">
        <span className="text-muted-foreground">Company</span>
        <input
          type="search"
          name="company"
          defaultValue={params.company}
          placeholder="Company name"
          className={`${inputClass} w-44`}
        />
      </label>
      <label className="flex flex-col gap-1 text-[12.5px]">
        <span className="text-muted-foreground">Published from</span>
        <input
          type="number"
          name="from"
          min={1900}
          max={2100}
          defaultValue={params.yearFrom ?? ""}
          placeholder="Year"
          className={`${inputClass} w-24`}
        />
      </label>
      <label className="flex flex-col gap-1 text-[12.5px]">
        <span className="text-muted-foreground">to</span>
        <input
          type="number"
          name="to"
          min={1900}
          max={2100}
          defaultValue={params.yearTo ?? ""}
          placeholder="Year"
          className={`${inputClass} w-24`}
        />
      </label>
      <label className="flex flex-col gap-1 text-[12.5px]">
        <span className="text-muted-foreground">Disclosures on file</span>
        <select
          name="disclosures"
          defaultValue={params.disclosures ?? ""}
          className={inputClass}
          data-testid="coi-disclosures-select"
        >
          <option value="">Any</option>
          {COI_DISCLOSURES.map((d) => (
            <option key={d} value={d}>
              {d === "none" ? "None on file" : "Some on file"}
            </option>
          ))}
        </select>
      </label>
      <label className="flex h-8 items-center gap-2 text-[13px]">
        <input
          type="checkbox"
          name="lead"
          value="1"
          defaultChecked={params.leadership}
          className="size-4"
        />
        Leadership only
      </label>
      {canIncludeStudents && (
        <label className="flex h-8 items-center gap-2 text-[13px]">
          <input
            type="checkbox"
            name="students"
            value="1"
            defaultChecked={params.includeStudents}
            className="size-4"
          />
          Include students &amp; alumni
        </label>
      )}
      <div className="flex h-8 items-center gap-3">
        <button
          type="submit"
          className="bg-apollo-slate h-8 rounded-md px-3 text-[13px] font-medium text-white"
        >
          Apply
        </button>
        <Link href={suggestionsHref()} className="text-apollo-slate text-[13px] hover:underline">
          Reset
        </Link>
      </div>
    </form>
  );
}

/** The filters set from the Overview that the bar has no control for, plus
 *  the disclosures filter (which has one), each with a link that drops it. */
function ExtraFilters({ params }: { params: CoiSuggestionParams }) {
  const chips: { label: string; without: Partial<CoiSuggestionParams> }[] = [];
  if (params.reason)
    chips.push({ label: `Reason: ${COI_REASON_LABEL[params.reason]}`, without: { reason: null } });
  if (params.resolvedBy) {
    chips.push({
      label: `Resolved: ${COI_RESOLVED_BY_LABEL[params.resolvedBy]}`,
      without: { resolvedBy: null },
    });
  }
  if (params.disclosures) {
    chips.push({
      label: COI_DISCLOSURES_LABEL[params.disclosures],
      without: { disclosures: null },
    });
  }
  if (params.age) {
    const b = COI_AGE_FILTERS.find((x) => x.key === params.age);
    chips.push({ label: `Open ${b?.label ?? params.age}`, without: { age: null } });
  }
  if (params.companyKey) {
    chips.push({ label: `Company: ${params.companyKey}`, without: { companyKey: null } });
  }
  if (chips.length === 0) return null;
  return (
    <ul className="mb-3 flex flex-wrap gap-2 text-[12.5px]" aria-label="Other filters">
      {chips.map((c) => (
        <li key={c.label}>
          <Link
            href={suggestionsHref({ ...params, ...c.without, page: 1 })}
            className="bg-apollo-surface-2 rounded-full px-2.5 py-1 hover:underline"
            title="Remove this filter"
          >
            {c.label} <span aria-hidden>✕</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

function sameName(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/** The papers behind a suggestion: PMID link, title, date, the verbatim
 *  source sentence and each paper's own name, tier and status. */
export function CoiEvidenceList({
  evidence,
  cap,
}: {
  evidence: readonly CoiEvidence[];
  /** Show this many, the rest behind a nested "Show N more". Omitted: all. */
  cap?: number;
}) {
  if (cap !== undefined && evidence.length > cap) {
    const rest = evidence.length - cap;
    return (
      <>
        <CoiEvidenceList evidence={evidence.slice(0, cap)} />
        <details className="mt-3" data-testid="coi-evidence-more">
          <summary className="text-apollo-slate cursor-pointer text-[13px] hover:underline">
            Show {rest.toLocaleString("en-US")} more {rest === 1 ? "paper" : "papers"}
          </summary>
          <CoiEvidenceList evidence={evidence.slice(cap)} />
        </details>
      </>
    );
  }
  return (
    <ol className="mt-2 flex flex-col gap-3">
      {evidence.map((e) => (
        <li key={e.id} className="text-[13px]">
          <div>
            <a
              href={pubmedUrl(e.pmid)}
              target="_blank"
              rel="noreferrer"
              className="text-apollo-slate font-mono hover:underline"
            >
              PMID {e.pmid}
            </a>
            {" · "}
            <PubTitle className="font-medium" value={e.title ?? "Untitled"} />
            {" · "}
            <span className="text-muted-foreground tabular-nums">
              {e.pubDate ?? e.year ?? "no date"}
            </span>
          </div>
          <PubHtml
            as="blockquote"
            className="border-apollo-border-strong text-apollo-ink-2 mt-1 border-l-2 pl-3 italic"
            value={e.sourceSentence}
          />
          <div className="text-muted-foreground mt-0.5 text-xs">
            As written: {e.entity} · {e.tier} · {statusLabel(e.status)}
            {e.feedbackReason ? ` (${COI_REASON_LABEL[e.feedbackReason] ?? e.feedbackReason})` : ""}
          </div>
        </li>
      ))}
    </ol>
  );
}

/** Papers listed when a row's evidence opens; the rest sit behind "Show N more". */
const EVIDENCE_CAP = 10;

function SuggestionRows({
  g,
  index,
  sameScholar,
}: {
  g: CoiSuggestionGroup;
  index: number;
  /** The row above is the same scholar: their name, badge, CWID and title
   *  are not repeated (the name stays for screen readers). */
  sameScholar: boolean;
}) {
  const newest = g.evidence[0];
  const showCanonical =
    g.canonicalEntity !== null && !g.entities.some((e) => sameName(e, g.canonicalEntity!));
  return (
    <>
      <tr
        className={cn("border-t", sameScholar ? "border-apollo-border/50" : "border-apollo-border")}
        data-testid="coi-suggestion-row"
      >
        <td className={tdClass}>
          {sameScholar ? (
            <span className="sr-only" data-testid="coi-scholar-repeat">
              {g.scholarName}
            </span>
          ) : (
            <>
              <div className="font-medium">
                <Link
                  href={coiScholarHref(g.cwid)}
                  className="text-apollo-slate hover:underline"
                  data-testid="coi-scholar-link"
                >
                  {g.scholarName}
                </Link>
              </div>
              {!g.hasDisclosures && (
                <span
                  className="bg-apollo-amber-tint text-apollo-amber border-apollo-amber-tint-border mt-0.5 inline-block rounded-full border px-2 py-px text-[11.5px] whitespace-nowrap"
                  title="This scholar has no disclosure at all on file in WRG"
                  data-testid="coi-no-disclosures-badge"
                >
                  No disclosures on file
                </span>
              )}
              <div className="text-muted-foreground font-mono text-xs">{g.cwid}</div>
              <div className="text-muted-foreground text-xs">
                {[g.scholarTitle, g.deptName].filter(Boolean).join(" · ") || "—"}
              </div>
            </>
          )}
        </td>
        <td className={tdClass}>
          <div>
            <Link
              href={coiCompanyHref(g.companyKey)}
              className="text-apollo-slate hover:underline"
              data-testid="coi-company-link"
            >
              {g.entities[0]}
            </Link>
          </div>
          {g.entities.length > 1 && (
            <div className="text-muted-foreground text-xs">
              Also written: {g.entities.slice(1).join("; ")}
            </div>
          )}
          {showCanonical && (
            <div className="text-muted-foreground text-xs">Canonical: {g.canonicalEntity}</div>
          )}
        </td>
        <td className={tdClass}>{g.tier}</td>
        <td className={tdClass}>{g.attribution === "scholar" ? "Scholar" : "Unattributed"}</td>
        <td className={`${tdClass} text-right tabular-nums`}>
          <EvidenceCountLink targetId={`coi-evidence-${index}`}>
            {g.evidence.length}
          </EvidenceCountLink>
        </td>
        <td className={`${tdClass} whitespace-nowrap tabular-nums`}>
          {newest?.pubDate ?? newest?.year ?? "—"}
        </td>
        <td className={tdClass}>
          {g.nearestDisclosedEntity ? (
            <>
              <div>{g.nearestDisclosedEntity}</div>
              {g.nearestDisclosedScore !== null && (
                <div
                  className="text-muted-foreground text-xs tabular-nums"
                  title="How closely the two names match: 0 is no match, 1 is the same name"
                >
                  Name match {g.nearestDisclosedScore.toFixed(2)}
                </div>
              )}
            </>
          ) : (
            <span className="text-muted-foreground">—</span>
          )}
        </td>
        <td className={tdClass}>
          <div>{statusLabel(g.status)}</div>
          {g.feedbackReasons.length > 0 && (
            <div className="text-muted-foreground text-xs">
              {g.feedbackReasons.map((r) => COI_REASON_LABEL[r] ?? r).join(", ")}
            </div>
          )}
        </td>
        <td className={`${tdClass} text-right tabular-nums`}>{g.daysOpen ?? "—"}</td>
      </tr>
      <tr className="bg-apollo-page/40">
        <td colSpan={COLS} className="px-3 pb-3">
          <details id={`coi-evidence-${index}`} data-testid="coi-evidence">
            <summary className="text-apollo-slate cursor-pointer text-[13px] hover:underline">
              {g.evidence.length === 1 ? "1 paper" : `${g.evidence.length} papers`} naming this
              company
            </summary>
            <CoiEvidenceList evidence={g.evidence} cap={EVIDENCE_CAP} />
          </details>
        </td>
      </tr>
    </>
  );
}

export function CoiSuggestions({
  params,
  result,
  facets,
  canIncludeStudents,
}: CoiSuggestionsProps) {
  const { groups, total, page, totalPages } = result;
  return (
    <div data-testid="coi-suggestions">
      <FilterBar params={params} facets={facets} canIncludeStudents={canIncludeStudents} />
      <ExtraFilters params={params} />
      <p className="text-muted-foreground mb-2 text-sm" data-testid="coi-suggestions-count">
        {total === 0
          ? "No suggestions match these filters."
          : `${total.toLocaleString("en-US")} scholar-company ${total === 1 ? "pair" : "pairs"}. Page ${page} of ${totalPages}.`}
      </p>
      <div className={`${cardClass} overflow-x-auto`}>
        <table className="w-full min-w-[1040px] text-sm" data-testid="coi-suggestions-table">
          <thead className="bg-apollo-surface-2 text-muted-foreground text-left text-[11.5px] tracking-[.06em] uppercase">
            <tr>
              <th className={thClass}>
                <SortLink params={params} k="scholar">
                  Scholar
                </SortLink>
                <span className="mx-2" aria-hidden>
                  ·
                </span>
                <SortLink params={params} k="dept">
                  Department
                </SortLink>
              </th>
              <th className={thClass}>
                <SortLink params={params} k="company">
                  Company
                </SortLink>
              </th>
              <th className={thClass}>
                <SortLink params={params} k="tier">
                  Tier
                </SortLink>
              </th>
              <th
                className={thClass}
                title="Scholar: a paper's statement names this scholar with the company. Unattributed: the statement names the company but no author."
              >
                <SortLink params={params} k="attribution">
                  Attribution
                </SortLink>
              </th>
              <th className={`${thClass} text-right`}>
                <SortLink params={params} k="papers">
                  Papers
                </SortLink>
              </th>
              <th className={thClass}>
                <SortLink params={params} k="newest">
                  Newest paper
                </SortLink>
              </th>
              <th
                className={thClass}
                title="The company among this scholar's WRG disclosures whose name is closest to this one, where one is close at all"
              >
                <SortLink params={params} k="nearest">
                  Nearest disclosed
                </SortLink>
              </th>
              <th className={thClass}>
                <SortLink params={params} k="status">
                  Status
                </SortLink>
              </th>
              <th className={`${thClass} text-right`}>
                <SortLink params={params} k="days">
                  Days open
                </SortLink>
              </th>
            </tr>
          </thead>
          <tbody>
            {groups.length === 0 ? (
              <tr>
                <td colSpan={COLS} className="text-muted-foreground px-3 py-6 text-center">
                  Nothing matches these filters.
                </td>
              </tr>
            ) : (
              groups.map((g, i) => (
                <SuggestionRows
                  key={`${g.cwid}|${g.companyKey}`}
                  g={g}
                  index={i}
                  sameScholar={i > 0 && groups[i - 1].cwid === g.cwid}
                />
              ))
            )}
          </tbody>
        </table>
      </div>
      {totalPages > 1 && (
        <div className="mt-4 flex items-center justify-between text-[13px]">
          {page > 1 ? (
            <Link
              href={suggestionsHref({ ...params, page: page - 1 })}
              className="text-apollo-slate hover:underline"
            >
              ← Previous
            </Link>
          ) : (
            <span />
          )}
          {page < totalPages ? (
            <Link
              href={suggestionsHref({ ...params, page: page + 1 })}
              className="text-apollo-slate hover:underline"
            >
              Next →
            </Link>
          ) : (
            <span />
          )}
        </div>
      )}
    </div>
  );
}
