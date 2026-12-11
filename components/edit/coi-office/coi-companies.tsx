/**
 * `/edit/coi` Companies tab: one row per company key, scholars who disclose it
 * beside scholars whose papers name it without disclosing it. ITEM-LEVEL: the
 * page renders this only for `canViewCoiItemLevel` and 404s the tab for anyone
 * else.
 *
 * A plain server component. The URL is the only state: the filter bar is a
 * GET form, the column headers and pager are links. Every count opens the
 * list it counts: disclosers → the company page, suggestion counts → the
 * Suggestions tab filtered to exactly this company.
 */
import Link from "next/link";
import type { ReactNode } from "react";

import type { CoiCompaniesResult, CoiCompanyRow } from "@/lib/api/coi-office-companies";
import {
  COI_BASE,
  coiCompanyHref,
  companiesHref,
  defaultCompanyDir,
  suggestionsHref,
  type CoiCompanyParams,
  type CompanySort,
} from "@/lib/edit/coi-office-params";
import { cn } from "@/lib/utils";

const cardClass = "border-apollo-border-strong bg-apollo-surface rounded-[13px] border";
const thClass = "px-3 py-2.5 font-medium";
const tdClass = "px-3 py-2 align-top";
const inputClass =
  "border-apollo-border-strong bg-apollo-surface h-8 rounded-md border px-2 text-[13px]";
const COLS = 7;
/** Under the default High-only filter "High pairs" is, by definition, the
 *  same number as "Named, not disclosed" (one pair per scholar), so the
 *  column shows only under Any tier, where the two differ. */
const showPairs = (tier: CoiCompanyParams["tier"]) => tier !== "High";

export type CoiCompaniesProps = {
  params: CoiCompanyParams;
  result: CoiCompaniesResult;
};

function SortLink({
  params,
  k,
  children,
}: {
  params: CoiCompanyParams;
  k: CompanySort;
  children: ReactNode;
}) {
  const active = params.sort === k;
  const nextDir = active ? (params.dir === "asc" ? "desc" : "asc") : defaultCompanyDir(k);
  return (
    <Link
      href={companiesHref({ ...params, sort: k, dir: nextDir, page: 1 })}
      title={active ? "Reverse the order" : "Sort by this column"}
      className={cn(
        "hover:text-apollo-slate whitespace-nowrap hover:underline",
        active && "text-apollo-slate",
      )}
      data-testid={`coi-company-sort-${k}`}
    >
      {children}
      <span aria-hidden className={cn("ml-1", !active && "opacity-40")}>
        {active ? (params.dir === "asc" ? "▲" : "▼") : "↕"}
      </span>
    </Link>
  );
}

function Count({ n, href, title }: { n: number; href: string; title: string }) {
  if (n === 0) return <span className="text-muted-foreground tabular-nums">0</span>;
  return (
    <Link href={href} title={title} className="text-apollo-slate font-semibold hover:underline">
      {n.toLocaleString("en-US")}
    </Link>
  );
}

function FilterBar({ params }: { params: CoiCompanyParams }) {
  return (
    <form
      method="get"
      action={COI_BASE}
      className={`${cardClass} mb-4 flex flex-wrap items-end gap-3 p-4`}
      data-testid="coi-companies-filters"
    >
      <input type="hidden" name="tab" value="companies" />
      {params.sort !== "undisclosed" && <input type="hidden" name="sort" value={params.sort} />}
      {params.dir !== defaultCompanyDir(params.sort) && (
        <input type="hidden" name="dir" value={params.dir} />
      )}
      <label className="flex flex-col gap-1 text-[12.5px]">
        <span className="text-muted-foreground">Company</span>
        <input
          type="search"
          name="q"
          defaultValue={params.q}
          placeholder="Company name"
          className={`${inputClass} w-52`}
        />
      </label>
      <label className="flex flex-col gap-1 text-[12.5px]">
        <span className="text-muted-foreground">Open suggestions</span>
        <select name="tier" defaultValue={params.tier} className={inputClass}>
          <option value="High">High only</option>
          <option value="all">Any tier (slower)</option>
        </select>
      </label>
      <label className="flex h-8 items-center gap-2 text-[13px]">
        <input
          type="checkbox"
          name="undisclosed"
          value="1"
          defaultChecked={params.undisclosedOnly}
          className="size-4"
        />
        Named without disclosure only
      </label>
      <div className="flex h-8 items-center gap-3">
        <button
          type="submit"
          className="bg-apollo-slate h-8 rounded-md px-3 text-[13px] font-medium text-white"
        >
          Apply
        </button>
        <Link href={companiesHref()} className="text-apollo-slate text-[13px] hover:underline">
          Reset
        </Link>
      </div>
    </form>
  );
}

function CompanyRow({ r, tier }: { r: CoiCompanyRow; tier: CoiCompanyParams["tier"] }) {
  const only = { companyKey: r.companyKey, page: 1 } as const;
  return (
    <tr className="border-apollo-border border-t" data-testid="coi-company-row">
      <td className={tdClass}>
        <Link
          href={coiCompanyHref(r.companyKey)}
          className="text-apollo-slate font-medium hover:underline"
          data-testid="coi-company-name"
        >
          {r.name}
        </Link>
        {r.variants.length > 0 && (
          <div className="text-muted-foreground text-xs">Also written: {r.variants.join("; ")}</div>
        )}
      </td>
      <td className={`${tdClass} text-right`}>
        <Count
          n={r.disclosers}
          href={coiCompanyHref(r.companyKey, "disclose")}
          title="Scholars who disclose this company"
        />
      </td>
      <td className={`${tdClass} text-right`}>
        <Count
          n={r.undisclosed}
          href={suggestionsHref({ ...only, tier: tier === "High" ? "High" : "all" })}
          title="Scholars whose papers name this company without a matching disclosure"
        />
      </td>
      <td className={`${tdClass} text-right`}>
        <Count
          n={r.highPapers}
          href={suggestionsHref({ ...only, tier: "High" })}
          title="Open High papers"
        />
      </td>
      {showPairs(tier) && (
        <td className={`${tdClass} text-right`}>
          <Count
            n={r.highPairs}
            href={suggestionsHref({ ...only, tier: "High" })}
            title="Open High scholar-company pairs"
          />
        </td>
      )}
      <td className={`${tdClass} text-right`}>
        {r.mediumPapers === null ? (
          <span className="text-muted-foreground">—</span>
        ) : (
          <Count
            n={r.mediumPapers}
            href={suggestionsHref({ ...only, tier: "Medium" })}
            title="Open Medium papers"
          />
        )}
      </td>
      <td className={`${tdClass} whitespace-nowrap tabular-nums`}>{r.newest ?? "—"}</td>
    </tr>
  );
}

export function CoiCompanies({ params, result }: CoiCompaniesProps) {
  const { rows, total, page, totalPages } = result;
  return (
    <div data-testid="coi-companies">
      <FilterBar params={params} />
      <p className="text-muted-foreground mb-2 text-sm" data-testid="coi-companies-count">
        {total === 0
          ? "No companies match these filters."
          : `${total.toLocaleString("en-US")} ${total === 1 ? "company" : "companies"}. Page ${page} of ${totalPages}.`}
      </p>
      <div className={`${cardClass} overflow-x-auto`}>
        <table className="w-full min-w-[880px] text-sm" data-testid="coi-companies-table">
          <thead className="bg-apollo-surface-2 text-muted-foreground text-left text-[11.5px] tracking-[.06em] uppercase">
            <tr>
              <th className={thClass}>
                <SortLink params={params} k="company">
                  Company
                </SortLink>
              </th>
              <th className={`${thClass} text-right`}>
                <SortLink params={params} k="disclosers">
                  Disclose it
                </SortLink>
              </th>
              <th className={`${thClass} text-right`}>
                <SortLink params={params} k="undisclosed">
                  Named, not disclosed
                </SortLink>
              </th>
              <th className={`${thClass} text-right`}>
                <SortLink params={params} k="high">
                  High papers
                </SortLink>
              </th>
              {showPairs(params.tier) && (
                <th className={`${thClass} text-right`}>
                  <SortLink params={params} k="pairs">
                    High pairs
                  </SortLink>
                </th>
              )}
              <th className={`${thClass} text-right`}>
                <SortLink params={params} k="medium">
                  Medium papers
                </SortLink>
              </th>
              <th className={thClass}>
                <SortLink params={params} k="newest">
                  Newest paper
                </SortLink>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={COLS} className="text-muted-foreground px-3 py-6 text-center">
                  Nothing matches these filters.
                </td>
              </tr>
            ) : (
              rows.map((r) => <CompanyRow key={r.companyKey} r={r} tier={params.tier} />)
            )}
          </tbody>
        </table>
      </div>
      {totalPages > 1 && (
        <div className="mt-4 flex items-center justify-between text-[13px]">
          {page > 1 ? (
            <Link
              href={companiesHref({ ...params, page: page - 1 })}
              className="text-apollo-slate hover:underline"
            >
              ← Previous
            </Link>
          ) : (
            <span />
          )}
          {page < totalPages ? (
            <Link
              href={companiesHref({ ...params, page: page + 1 })}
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
