/**
 * `/edit/coi/company/[key]`: one company, the scholars who disclose it beside
 * the scholars whose papers name it without disclosing it. ITEM-LEVEL: the
 * page renders this only for `canViewCoiItemLevel` and 404s for anyone else.
 *
 * A plain server component, read-only. Tables scroll sideways inside their
 * card instead of clipping on a narrow screen.
 */
import Link from "next/link";

import type { CoiSuggestionGroup, CoiSuggestionsResult } from "@/lib/api/coi-office";
import type { CoiCompanyDisclosure, CoiCompanyHeader } from "@/lib/api/coi-office-companies";
import {
  coiCompanyHref,
  coiScholarHref,
  companiesHref,
  suggestionsHref,
} from "@/lib/edit/coi-office-params";

import { CoiEvidenceList } from "./coi-suggestions";
import { EvidenceCountLink } from "./evidence-count-link";

const cardClass = "border-apollo-border-strong bg-apollo-surface rounded-[13px] border";
const thClass = "px-3 py-2.5 font-medium";
const tdClass = "px-3 py-2 align-top";
const theadClass =
  "bg-apollo-surface-2 text-muted-foreground text-left text-[11.5px] tracking-[.06em] uppercase";

export type CoiCompanyViewProps = {
  company: CoiCompanyHeader;
  disclosures: CoiCompanyDisclosure[];
  named: CoiSuggestionsResult;
};

function ScholarCell({
  cwid,
  name,
  dept,
  noDisclosures = false,
}: {
  cwid: string;
  name: string;
  dept: string | null;
  noDisclosures?: boolean;
}) {
  return (
    <>
      <div className="font-medium">
        <Link href={coiScholarHref(cwid)} className="text-apollo-slate hover:underline">
          {name}
        </Link>
      </div>
      {noDisclosures && (
        <span
          className="bg-apollo-amber-tint text-apollo-amber border-apollo-amber-tint-border mt-0.5 inline-block rounded-full border px-2 py-px text-[11.5px] whitespace-nowrap"
          title="This scholar has no disclosure at all on file in WRG"
          data-testid="coi-no-disclosures-badge"
        >
          No disclosures on file
        </span>
      )}
      <div className="text-muted-foreground font-mono text-xs">{cwid}</div>
      {dept && <div className="text-muted-foreground text-xs">{dept}</div>}
    </>
  );
}

function Disclosers({ rows, companyKey }: { rows: CoiCompanyDisclosure[]; companyKey: string }) {
  const scholars = new Set(rows.map((r) => r.cwid)).size;
  return (
    <section id="coi-company-disclose" className="mb-8" data-testid="coi-company-disclose">
      <h2 className="mb-1 text-base font-semibold">
        Disclose this company{" "}
        <Link
          href={coiCompanyHref(companyKey, "disclose")}
          className="text-apollo-slate text-sm font-normal hover:underline"
        >
          ({scholars.toLocaleString("en-US")} {scholars === 1 ? "scholar" : "scholars"})
        </Link>
      </h2>
      <p className="text-muted-foreground mb-2 text-[13px]">
        Self disclosures in WRG whose company matches this one, by the same rule the suggestions
        use.
      </p>
      {rows.length === 0 ? (
        <p
          className={`${cardClass} text-muted-foreground p-4 text-sm`}
          data-testid="coi-company-disclose-empty"
        >
          No scholar discloses this company.
        </p>
      ) : (
        <div className={`${cardClass} overflow-x-auto`}>
          <table className="w-full min-w-[720px] text-sm">
            <thead className={theadClass}>
              <tr>
                <th className={thClass}>Scholar</th>
                <th className={thClass}>Company as disclosed</th>
                <th className={thClass}>Activity</th>
                <th className={thClass}>Group</th>
                <th className={thClass}>Value</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((d) => (
                <tr
                  key={d.id}
                  className="border-apollo-border border-t"
                  data-testid="coi-company-discloser"
                >
                  <td className={tdClass}>
                    <ScholarCell cwid={d.cwid} name={d.scholarName} dept={d.deptName} />
                  </td>
                  <td className={tdClass}>{d.entity}</td>
                  <td className={tdClass}>{d.activityType ?? "—"}</td>
                  <td className={tdClass}>{d.activityGroup ?? "No group"}</td>
                  <td className={`${tdClass} whitespace-nowrap`}>{d.value ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function NamedRows({ g, index }: { g: CoiSuggestionGroup; index: number }) {
  const newest = g.evidence[0];
  return (
    <>
      <tr className="border-apollo-border border-t" data-testid="coi-company-named-row">
        <td className={tdClass}>
          <ScholarCell
            cwid={g.cwid}
            name={g.scholarName}
            dept={g.deptName}
            noDisclosures={!g.hasDisclosures}
          />
        </td>
        <td className={tdClass}>{g.tier}</td>
        <td className={`${tdClass} text-right tabular-nums`}>
          <EvidenceCountLink targetId={`coi-company-evidence-${index}`}>
            {g.evidence.length}
          </EvidenceCountLink>
        </td>
        <td className={`${tdClass} whitespace-nowrap tabular-nums`}>
          {newest?.pubDate ?? newest?.year ?? "—"}
        </td>
        <td className={`${tdClass} text-right tabular-nums`}>{g.daysOpen ?? "—"}</td>
      </tr>
      <tr className="bg-apollo-page/40">
        <td colSpan={5} className="px-3 pb-3">
          <details id={`coi-company-evidence-${index}`} data-testid="coi-evidence">
            <summary className="text-apollo-slate cursor-pointer text-[13px] hover:underline">
              {g.evidence.length === 1 ? "1 paper" : `${g.evidence.length} papers`} naming this
              company
            </summary>
            <CoiEvidenceList evidence={g.evidence} />
          </details>
        </td>
      </tr>
    </>
  );
}

function Named({ company, named }: { company: CoiCompanyHeader; named: CoiSuggestionsResult }) {
  const { groups, total, page, totalPages } = named;
  const pageHref = (p: number) =>
    `${coiCompanyHref(company.companyKey)}${p > 1 ? `?page=${p}` : ""}#coi-company-named`;
  return (
    <section id="coi-company-named" data-testid="coi-company-named">
      <h2 className="mb-1 text-base font-semibold">
        Named in papers, not disclosed{" "}
        <Link
          href={suggestionsHref({ companyKey: company.companyKey, tier: "all" })}
          className="text-apollo-slate text-sm font-normal hover:underline"
          title="Open these in the Suggestions tab"
        >
          ({total.toLocaleString("en-US")} {total === 1 ? "scholar" : "scholars"})
        </Link>
      </h2>
      <p className="text-muted-foreground mb-2 text-[13px]">
        Scholars with an open suggestion, High or Medium, naming this company. High first.
      </p>
      {groups.length === 0 ? (
        <p
          className={`${cardClass} text-muted-foreground p-4 text-sm`}
          data-testid="coi-company-named-empty"
        >
          No open suggestion names this company.
        </p>
      ) : (
        <div className={`${cardClass} overflow-x-auto`}>
          <table className="w-full min-w-[640px] text-sm">
            <thead className={theadClass}>
              <tr>
                <th className={thClass}>Scholar</th>
                <th className={thClass}>Tier</th>
                <th className={`${thClass} text-right`}>Papers</th>
                <th className={thClass}>Newest paper</th>
                <th className={`${thClass} text-right`}>Days open</th>
              </tr>
            </thead>
            <tbody>
              {groups.map((g, i) => (
                <NamedRows key={g.cwid} g={g} index={i} />
              ))}
            </tbody>
          </table>
        </div>
      )}
      {totalPages > 1 && (
        <div className="mt-4 flex items-center justify-between text-[13px]">
          {page > 1 ? (
            <Link href={pageHref(page - 1)} className="text-apollo-slate hover:underline">
              ← Previous
            </Link>
          ) : (
            <span />
          )}
          <span className="text-muted-foreground">
            Page {page} of {totalPages}
          </span>
          {page < totalPages ? (
            <Link href={pageHref(page + 1)} className="text-apollo-slate hover:underline">
              Next →
            </Link>
          ) : (
            <span />
          )}
        </div>
      )}
    </section>
  );
}

export function CoiCompanyView({ company, disclosures, named }: CoiCompanyViewProps) {
  return (
    <div data-slot="coi-company" data-testid="coi-company-view">
      <Link href={companiesHref()} className="text-apollo-slate text-[13px] hover:underline">
        ← COI Companies
      </Link>
      <h1 className="mt-2 mb-1 text-xl font-bold break-words">{company.name}</h1>
      {company.variants.length > 0 && (
        <p
          className="text-muted-foreground mb-1 text-sm break-words"
          data-testid="coi-company-variants"
        >
          Also written: {company.variants.join("; ")}
        </p>
      )}
      <p className="text-muted-foreground mb-6 max-w-[86ch] text-sm">
        Read-only. Scholars respond to suggestions from their own profile.
      </p>
      <Disclosers rows={disclosures} companyKey={company.companyKey} />
      <Named company={company} named={named} />
    </div>
  );
}
