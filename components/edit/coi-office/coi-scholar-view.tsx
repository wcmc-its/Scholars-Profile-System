/**
 * `/edit/coi/scholar/[cwid]`: one scholar's WRG disclosures beside the
 * suggestions their publications produced. ITEM-LEVEL: the page renders this
 * only for `canViewCoiItemLevel` and 404s for anyone else.
 *
 * A plain server component, read-only: no dismiss, restore or feedback action
 * (those stay with the scholar, or a superuser, on the scholar's own pages).
 * Two columns from `lg` up, stacked below; every row wraps rather than scrolls,
 * so nothing clips at 390px.
 */
import { PubHtml, PubTitle } from "@/components/publication/pub-html";
import Link from "next/link";

import type {
  CoiDisclosure,
  CoiScholarHeader,
  CoiScholarSuggestions,
} from "@/lib/api/coi-office-scholar";
import type { CoiSuggestionGroup } from "@/lib/api/coi-office";
import {
  COI_REASON_LABEL,
  COI_STATUS_LABEL,
  pubmedUrl,
  suggestionsHref,
} from "@/lib/edit/coi-office-params";

const cardClass = "border-apollo-border-strong bg-apollo-surface rounded-[13px] border";

function statusLabel(s: string): string {
  return (COI_STATUS_LABEL as Record<string, string>)[s] ?? s;
}

export type CoiScholarViewProps = {
  scholar: CoiScholarHeader;
  disclosures: CoiDisclosure[];
  suggestions: CoiScholarSuggestions;
};

function Field({ label, value }: { label: string; value: string | null }) {
  return (
    <div className="min-w-0">
      <dt className="text-muted-foreground text-[11.5px]">{label}</dt>
      <dd className="break-words">{value ?? "—"}</dd>
    </div>
  );
}

function Disclosures({ rows }: { rows: CoiDisclosure[] }) {
  return (
    <section className="min-w-0" aria-labelledby="coi-disclosures-h" data-testid="coi-disclosures">
      <h2 id="coi-disclosures-h" className="mb-2 text-base font-semibold">
        Disclosures on file (WRG)
      </h2>
      {rows.length === 0 ? (
        <p
          className={`${cardClass} text-muted-foreground p-4 text-sm`}
          data-testid="coi-disclosures-empty"
        >
          No disclosures on file
        </p>
      ) : (
        <ul className="flex flex-col gap-3">
          {rows.map((d) => (
            <li key={d.id} className={`${cardClass} p-4 text-[13px]`} data-testid="coi-disclosure">
              <div className="mb-2 font-medium break-words">{d.entity ?? "No company named"}</div>
              <dl className="grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-2">
                <Field label="Activity type" value={d.activityType} />
                <Field label="Activity group" value={d.activityGroup ?? "No group"} />
                <Field label="Value range" value={d.value} />
                <Field label="Relates to" value={d.relatesTo} />
                <Field label="Chair approval" value={d.chairApproval} />
                <Field label="WCM facilities" value={d.wcmFacilities} />
                <Field label="Purchasing / procurement" value={d.purchasingProcurement} />
              </dl>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function sameName(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

function reasonText(reasons: string[]): string {
  return reasons.map((r) => COI_REASON_LABEL[r] ?? r).join(", ");
}

/**
 * A group folds every paper naming the company and takes the most actionable
 * status. When its papers disagree, say how many papers sit in each other
 * status (with those papers' reasons) so a reason is never read as belonging
 * to the group's open status. Uniform groups keep "Status (reasons)".
 */
export function groupStatusText(g: CoiSuggestionGroup): string {
  const others = new Map<string, { n: number; reasons: Set<string> }>();
  for (const e of g.evidence) {
    if (e.status === g.status) continue;
    const o = others.get(e.status) ?? { n: 0, reasons: new Set<string>() };
    o.n += 1;
    if (e.feedbackReason) o.reasons.add(e.feedbackReason);
    others.set(e.status, o);
  }
  if (others.size === 0) {
    return g.feedbackReasons.length > 0
      ? `${statusLabel(g.status)} (${reasonText(g.feedbackReasons)})`
      : statusLabel(g.status);
  }
  const ownReasons = [
    ...new Set(
      g.evidence
        .filter((e) => e.status === g.status && e.feedbackReason)
        .map((e) => e.feedbackReason as string),
    ),
  ];
  const head =
    ownReasons.length > 0
      ? `${statusLabel(g.status)} (${reasonText(ownReasons)})`
      : statusLabel(g.status);
  const tail = [...others.entries()].map(([s, o]) => {
    const r = o.reasons.size > 0 ? ` (${reasonText([...o.reasons])})` : "";
    return `${o.n} ${o.n === 1 ? "paper" : "papers"} ${statusLabel(s).toLowerCase()}${r}`;
  });
  return [head, ...tail].join("; ");
}

function GroupCard({ g }: { g: CoiSuggestionGroup }) {
  const showCanonical =
    g.canonicalEntity !== null && !g.entities.some((e) => sameName(e, g.canonicalEntity!));
  return (
    <li className={`${cardClass} p-4 text-[13px]`} data-testid="coi-scholar-group">
      <div className="font-medium break-words">{g.entities[0]}</div>
      {g.entities.length > 1 && (
        <div className="text-muted-foreground text-xs break-words">
          Also written: {g.entities.slice(1).join("; ")}
        </div>
      )}
      {showCanonical && (
        <div className="text-muted-foreground text-xs break-words">
          Canonical: {g.canonicalEntity}
        </div>
      )}
      <dl className="mt-2 grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-2">
        <Field label="Tier" value={g.tier} />
        <Field
          label="Attribution"
          value={g.attribution === "scholar" ? "Scholar" : "Unattributed"}
        />
        <Field label="Status" value={groupStatusText(g)} />
        <Field
          label="Nearest disclosed"
          value={
            g.nearestDisclosedEntity
              ? g.nearestDisclosedScore !== null
                ? `${g.nearestDisclosedEntity} (score ${g.nearestDisclosedScore.toFixed(2)})`
                : g.nearestDisclosedEntity
              : null
          }
        />
        <Field label="Days open" value={g.daysOpen === null ? null : String(g.daysOpen)} />
      </dl>
      <details className="mt-3" data-testid="coi-scholar-evidence">
        <summary className="text-apollo-slate cursor-pointer hover:underline">
          {g.evidence.length === 1 ? "1 paper" : `${g.evidence.length} papers`} naming this company
        </summary>
        <ol className="mt-2 flex flex-col gap-3">
          {g.evidence.map((e) => (
            <li key={e.id} className="min-w-0">
              <div className="break-words">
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
                className="border-apollo-border-strong text-apollo-ink-2 mt-1 border-l-2 pl-3 break-words italic"
                value={e.sourceSentence}
              />
              <div
                className="text-muted-foreground mt-0.5 text-xs break-words"
                data-testid="coi-scholar-paper-status"
              >
                As written: {e.entity} · {e.tier} · {statusLabel(e.status)}
                {e.feedbackReason
                  ? ` (${COI_REASON_LABEL[e.feedbackReason] ?? e.feedbackReason})`
                  : ""}
              </div>
            </li>
          ))}
        </ol>
      </details>
    </li>
  );
}

function Suggestions({ suggestions }: { suggestions: CoiScholarSuggestions }) {
  const { open, reviewed } = suggestions;
  return (
    <section
      className="min-w-0"
      aria-labelledby="coi-scholar-suggestions-h"
      data-testid="coi-scholar-suggestions"
    >
      <h2 id="coi-scholar-suggestions-h" className="mb-2 text-base font-semibold">
        Suggested from publications
      </h2>
      {open.length === 0 ? (
        <p
          className={`${cardClass} text-muted-foreground p-4 text-sm`}
          data-testid="coi-scholar-open-empty"
        >
          No open suggestions
        </p>
      ) : (
        <ul className="flex flex-col gap-3" data-testid="coi-scholar-open">
          {open.map((g) => (
            <GroupCard key={g.companyKey} g={g} />
          ))}
        </ul>
      )}
      {reviewed.length > 0 && (
        <details className="mt-4" data-testid="coi-scholar-reviewed">
          <summary className="text-apollo-slate cursor-pointer text-[13px] hover:underline">
            {reviewed.length === 1
              ? "1 reviewed suggestion"
              : `${reviewed.length} reviewed suggestions`}{" "}
            (will disclose, dismissed or resolved)
          </summary>
          <ul className="mt-3 flex flex-col gap-3">
            {reviewed.map((g) => (
              <GroupCard key={g.companyKey} g={g} />
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

export function CoiScholarView({ scholar, disclosures, suggestions }: CoiScholarViewProps) {
  return (
    <div data-slot="coi-office" data-testid="coi-scholar-view">
      <nav aria-label="Breadcrumb" className="mb-3 text-[13px]">
        <Link href={suggestionsHref()} className="text-apollo-slate hover:underline">
          ← COI Suggestions
        </Link>
      </nav>
      <header className="mb-6 min-w-0">
        <h1 className="text-xl font-bold break-words">{scholar.name}</h1>
        <div className="text-muted-foreground font-mono text-xs">{scholar.cwid}</div>
        <div className="text-muted-foreground text-sm break-words">
          {[scholar.title, scholar.dept].filter(Boolean).join(" · ") || "—"}
        </div>
        {scholar.slug && (
          <Link
            href={`/scholars/${scholar.slug}`}
            className="text-apollo-slate text-[13px] hover:underline"
            data-testid="coi-scholar-profile-link"
          >
            Public profile
          </Link>
        )}
      </header>
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Disclosures rows={disclosures} />
        <Suggestions suggestions={suggestions} />
      </div>
    </div>
  );
}
