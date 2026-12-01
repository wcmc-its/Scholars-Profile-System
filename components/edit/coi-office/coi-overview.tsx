/**
 * `/edit/coi` Overview tab: aggregates only (no company, paper or sentence),
 * so every `/edit/coi` viewer sees it. Every number opens the list it counts:
 * for an item-level viewer (`canViewCoiItemLevel`) the filtered Suggestions
 * tab; for anyone else the filtered Scholars tab where that list exists, and
 * plain text where it doesn't (outcomes, Medium tier, age buckets, no
 * disclosures on file). Medium and any-tier pairs aren't counted: a dash.
 *
 * Counts here use the Suggestions scope (students & alumni left out), so the
 * Scholars links carry `hidden=0` to match.
 */
import Link from "next/link";
import type { ReactNode } from "react";

import type { CoiCount, CoiOverview } from "@/lib/api/coi-office";
import {
  COI_AGE_BUCKETS,
  COI_RESOLVED_BY_LABEL,
  OVERVIEW_DEPARTMENTS,
  scholarsHref,
  suggestionsHref,
  type CoiSuggestionParams,
} from "@/lib/edit/coi-office-params";

const cardClass = "border-apollo-border-strong bg-apollo-surface rounded-[13px] border";
const thClass = "px-3 py-2 font-medium";
const tdClass = "px-3 py-2";
const numClass = "text-right tabular-nums";
const linkClass = "text-apollo-slate font-semibold hover:underline";

/** Shown where a count isn't computed (Medium and any-tier pairs). */
const NOT_COUNTED_TITLE =
  "Not counted on the Overview (too slow over every open paper). The Suggestions tab shows the number of pairs for its filters.";

/** A count: a link to its list when there is one and it isn't empty; a dash
 *  when it isn't counted. */
function Count({
  value,
  href,
  label,
}: {
  value: number | null;
  href: string | null;
  label: string;
}) {
  if (value === null) {
    return (
      <span className="text-muted-foreground" title={NOT_COUNTED_TITLE}>
        <span aria-hidden="true">—</span>
        <span className="sr-only">
          {label}: not counted. {NOT_COUNTED_TITLE}
        </span>
      </span>
    );
  }
  const text = value.toLocaleString("en-US");
  return href && value > 0 ? (
    <Link href={href} className={linkClass} aria-label={`${text} ${label}`}>
      {text}
    </Link>
  ) : (
    <span className="tabular-nums">{text}</span>
  );
}

function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className="mb-8">
      <h2 className="mb-1 text-[17px] font-semibold">{title}</h2>
      {note && <p className="text-muted-foreground mb-3 max-w-[86ch] text-[13.5px]">{note}</p>}
      {children}
    </section>
  );
}

export type CoiOverviewProps = {
  overview: CoiOverview;
  /** Item-level viewer: counts open the Suggestions tab. */
  itemLevel: boolean;
};

export function CoiOverviewView({ overview, itemLevel }: CoiOverviewProps) {
  const sugg = (over: Partial<CoiSuggestionParams>) => (itemLevel ? suggestionsHref(over) : null);
  /** Open High per scholar is exactly what the roster's "Has COI to review" lists. */
  const rosterHigh = (unit?: string) =>
    itemLevel ? null : scholarsHref(unit ? { gap: "has-coi", unit } : { gap: "has-coi" });

  const tierRows: { label: string; count: CoiCount; href: string | null }[] = [
    { label: "High", count: overview.open.High, href: sugg({ tier: "High" }) ?? rosterHigh() },
    { label: "Medium", count: overview.open.Medium, href: sugg({ tier: "Medium" }) },
    { label: "Any tier", count: overview.open.any, href: sugg({ tier: "all" }) },
  ];

  // No-disclosures: the filtered Suggestions tab for an item-level viewer. The
  // Scholars tab has no disclosure filter, so anyone else gets plain text.
  const nd = overview.noDisclosures;
  const noDiscHref = sugg({ tier: "High", disclosures: "none" });

  const o = overview.outcomes;
  const outcomeRows: { label: string; value: number; href: string | null }[] = [
    {
      label: "Will disclose",
      value: o.acknowledged,
      href: sugg({ tier: "all", status: "acknowledged" }),
    },
    {
      label: "Dismissed: historical",
      value: o.dismissed.historical,
      href: sugg({ tier: "all", status: "dismissed", reason: "historical" }),
    },
    {
      label: "Dismissed: invalid",
      value: o.dismissed.invalid,
      href: sugg({ tier: "all", status: "dismissed", reason: "invalid" }),
    },
    {
      label: "Dismissed: no reason",
      value: o.dismissed.none,
      href: sugg({ tier: "all", status: "dismissed", reason: "none" }),
    },
    ...(["disclosure", "other", "unknown"] as const).map((k) => ({
      label: `Resolved: ${COI_RESOLVED_BY_LABEL[k].toLowerCase()}`,
      value: o.resolved[k],
      href: sugg({ tier: "all", status: "resolved", resolvedBy: k }),
    })),
  ];
  // A reason outside the known set has no filter: shown only when present.
  if (o.dismissed.other > 0) {
    outcomeRows.splice(4, 0, {
      label: "Dismissed: other reason",
      value: o.dismissed.other,
      href: null,
    });
  }

  return (
    <div data-testid="coi-overview">
      <Section
        title="Open suggestions"
        note="Suggestions are per paper. A scholar-company pair groups that scholar's papers naming the same company; the Suggestions tab lists one row per pair. Pairs are counted for High only."
      >
        <div className={`${cardClass} overflow-x-auto`}>
          <table className="w-full min-w-[420px] text-sm" data-testid="coi-overview-open">
            <thead className="bg-apollo-surface-2 text-muted-foreground text-left text-xs uppercase">
              <tr>
                <th className={thClass}>Tier</th>
                <th className={`${thClass} text-right`}>Papers</th>
                <th className={`${thClass} text-right`}>Scholar-company pairs</th>
                <th className={`${thClass} text-right`}>Scholars</th>
              </tr>
            </thead>
            <tbody>
              {tierRows.map((r) => (
                <tr key={r.label} className="border-t">
                  <td className={tdClass}>{r.label}</td>
                  <td className={`${tdClass} ${numClass}`}>
                    <Count value={r.count.rows} href={r.href} label={`open ${r.label} papers`} />
                  </td>
                  <td className={`${tdClass} ${numClass}`}>
                    <Count value={r.count.pairs} href={r.href} label={`open ${r.label} pairs`} />
                  </td>
                  <td className={`${tdClass} ${numClass}`}>
                    <Count
                      value={r.count.scholars}
                      href={r.href}
                      label={`scholars with open ${r.label} suggestions`}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <Section
        title="No disclosures on file"
        note="Scholars with open High suggestions who have no disclosure at all on file in WRG, and the suggestions behind them."
      >
        <div className={`${cardClass} overflow-x-auto`}>
          <table className="w-full min-w-[420px] text-sm" data-testid="coi-overview-no-disclosures">
            <thead className="bg-apollo-surface-2 text-muted-foreground text-left text-xs uppercase">
              <tr>
                <th className={thClass}>Open High</th>
                <th className={`${thClass} text-right`}>Papers</th>
                <th className={`${thClass} text-right`}>Scholar-company pairs</th>
                <th className={`${thClass} text-right`}>Scholars</th>
              </tr>
            </thead>
            <tbody>
              <tr className="border-t">
                <td className={tdClass}>No disclosures on file</td>
                <td className={`${tdClass} ${numClass}`}>
                  <Count
                    value={nd.rows}
                    href={noDiscHref}
                    label="open High papers of scholars with no disclosures on file"
                  />
                </td>
                <td className={`${tdClass} ${numClass}`}>
                  <Count
                    value={nd.pairs}
                    href={noDiscHref}
                    label="open High pairs of scholars with no disclosures on file"
                  />
                </td>
                <td className={`${tdClass} ${numClass}`}>
                  <Count
                    value={nd.scholars}
                    href={noDiscHref}
                    label="scholars with open High suggestions and no disclosures on file"
                  />
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </Section>

      <Section title="Outcomes" note="Papers by what happened after the suggestion, all tiers.">
        <div className={`${cardClass} overflow-x-auto`}>
          <table className="w-full min-w-[320px] text-sm" data-testid="coi-overview-outcomes">
            <tbody>
              {outcomeRows.map((r) => (
                <tr key={r.label} className="border-t first:border-t-0">
                  <td className={tdClass}>{r.label}</td>
                  <td className={`${tdClass} ${numClass}`}>
                    <Count value={r.value} href={r.href} label={r.label} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <Section
        title="Open High suggestions by department"
        note={`By the scholar's primary department: the ${OVERVIEW_DEPARTMENTS} departments with the most open High papers.`}
      >
        <div className={`${cardClass} overflow-x-auto`}>
          <table className="w-full min-w-[480px] text-sm" data-testid="coi-overview-departments">
            <thead className="bg-apollo-surface-2 text-muted-foreground text-left text-xs uppercase">
              <tr>
                <th className={thClass}>Department</th>
                <th className={`${thClass} text-right`}>Papers</th>
                <th className={`${thClass} text-right`}>Pairs</th>
                <th className={`${thClass} text-right`}>Scholars</th>
              </tr>
            </thead>
            <tbody>
              {overview.departments.length === 0 ? (
                <tr>
                  <td colSpan={4} className="text-muted-foreground px-3 py-6 text-center">
                    No open High suggestions.
                  </td>
                </tr>
              ) : (
                overview.departments.map((d) => {
                  const unit = `dept:${d.code}`;
                  const href = sugg({ tier: "High", unitValues: [unit] }) ?? rosterHigh(unit);
                  return (
                    <tr key={d.code} className="border-t">
                      <td className={tdClass}>{d.name}</td>
                      <td className={`${tdClass} ${numClass}`}>
                        <Count value={d.rows} href={href} label={`open High papers in ${d.name}`} />
                      </td>
                      <td className={`${tdClass} ${numClass}`}>
                        <Count value={d.pairs} href={href} label={`open High pairs in ${d.name}`} />
                      </td>
                      <td className={`${tdClass} ${numClass}`}>
                        <Count value={d.scholars} href={href} label={`scholars in ${d.name}`} />
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </Section>

      <Section
        title="How long open High suggestions have been open"
        note="Days since the suggestion was opened (or first seen, where no open time is recorded)."
      >
        <div className={`${cardClass} overflow-x-auto`}>
          <table className="w-full min-w-[360px] text-sm" data-testid="coi-overview-ages">
            <thead className="bg-apollo-surface-2 text-muted-foreground text-left text-xs uppercase">
              <tr>
                <th className={thClass}>Open for</th>
                <th className={`${thClass} text-right`}>Papers</th>
                <th className={`${thClass} text-right`}>Pairs</th>
              </tr>
            </thead>
            <tbody>
              {overview.ages.map((a) => {
                const label = COI_AGE_BUCKETS.find((b) => b.key === a.bucket)?.label ?? a.bucket;
                const href = sugg({ tier: "High", age: a.bucket });
                return (
                  <tr key={a.bucket} className="border-t">
                    <td className={tdClass}>{label}</td>
                    <td className={`${tdClass} ${numClass}`}>
                      <Count value={a.rows} href={href} label={`papers open ${label}`} />
                    </td>
                    <td className={`${tdClass} ${numClass}`}>
                      <Count value={a.pairs} href={href} label={`pairs open ${label}`} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Section>
    </div>
  );
}
