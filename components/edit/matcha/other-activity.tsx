"use client";

/**
 * "Other activity" in the revised detail panel: the person's records that bear on the
 * request and are not already shown as evidence above. Every section has the same shape: a
 * small label with a count or note on its right, then the items at full width.
 *
 * Publications come from the same key-paper search the evidence uses, over all of the request's
 * concepts at once, minus the papers the evidence already shows. Funding and methods are the
 * brief records, ordered by how many of the request's concepts their names share.
 */
import { useEffect, useState } from "react";
import { Lock } from "lucide-react";

import { Caret } from "@/components/ui/caret";
import type { MatchaCandidate, MatchaConcept } from "@/lib/api/matcha-contract";
import type { EvidencePub } from "@/lib/api/result-evidence";
import {
  dedupeMethods,
  METHODS_SHOWN,
  normalizeMethodName,
  reporterUrl,
  type BriefRecords,
} from "@/lib/edit/matcha-brief-types";
import { profilePath } from "@/lib/profile-url";

const CAP = "text-muted-foreground text-xs font-semibold tracking-[0.05em] uppercase";
const NOTE = "text-muted-foreground text-xs";
const LINK = "text-[var(--color-accent-slate)] underline-offset-4 hover:underline";
/** Concept roots sent to the publication search, at most (the URL stays well under 2 KB). */
const MAX_UIS = 10;

const ROLE: Record<NonNullable<EvidencePub["role"]>, string> = {
  sole: "sole author",
  first: "first author",
  last: "last author",
  middle: "contributing author",
};

/** What the papers and grants in "Evidence by concept" are, as they resolve. */
export type ShownEvidence = { pmids: ReadonlySet<string>; grantTitles: ReadonlySet<string> };

const fold = (s: string) => normalizeMethodName(s);

/** How many of the request's concepts a name shares a word or phrase with. */
export function relevance(name: string, concepts: readonly MatchaConcept[]): number {
  const n = ` ${fold(name)} `;
  return concepts.filter((c) =>
    [c.term, ...c.members].some((t) => {
      const f = fold(t);
      return f.length > 2 && n.includes(` ${f}`);
    }),
  ).length;
}

/** `items` by `relevance` to the request, most first; ties keep their order. */
function byRelevance<T>(items: readonly T[], name: (t: T) => string, concepts: readonly MatchaConcept[]): T[] {
  return items
    .map((t, i) => ({ t, i, r: relevance(name(t), concepts) }))
    .sort((a, b) => b.r - a.r || a.i - b.i)
    .map(({ t }) => t);
}

/** The id a count in the closed line scrolls to. */
const sectionId = (cwid: string, label: string) =>
  `matcha-activity-${cwid}-${label.toLowerCase().replace(/\W+/g, "-")}`;

function Section({
  id,
  label,
  note,
  children,
}: {
  id: string;
  label: string;
  note?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <div id={id} data-slot="matcha-activity-section" className="flex scroll-mt-4 flex-col gap-2">
      <div className="flex items-baseline justify-between gap-3">
        <h4 className={CAP}>{label}</h4>
        {note != null ? <span className={`${NOTE} text-right`}>{note}</span> : null}
      </div>
      {children}
    </div>
  );
}

/** Title (the link, when given `href`), then a muted meta line with an outbound link pinned right. */
function Item({
  title,
  meta,
  link,
  href,
}: {
  title: string;
  meta: string;
  link?: React.ReactNode;
  href?: string;
}) {
  return (
    <div className="text-[13px]">
      <p className="m-0 line-clamp-2">
        {href ? (
          <a href={href} target="_blank" rel="noreferrer" className={LINK}>
            {title}
          </a>
        ) : (
          title
        )}
      </p>
      <p className={`${NOTE} mt-px flex items-baseline gap-2`}>
        <span className="min-w-0 grow">{meta}</span>
        {link}
      </p>
    </div>
  );
}

export function OtherActivity({
  records,
  concepts,
  candidate,
  shown,
  omit = [],
}: {
  records: BriefRecords;
  concepts: readonly MatchaConcept[];
  candidate: MatchaCandidate;
  shown: ShownEvidence;
  /** Kinds the panel already shows as a section of their own: left out here. */
  omit?: readonly ("Technologies" | "Clinical trials")[];
}) {
  const [open, setOpen] = useState(false);
  /** A count that was clicked: scrolled to once its section renders. */
  const [jump, setJump] = useState<string | null>(null);
  useEffect(() => {
    if (!open || !jump) return;
    document.getElementById(jump)?.scrollIntoView({ block: "start", behavior: "smooth" });
    setJump(null);
  }, [open, jump]);
  const [moreMethods, setMoreMethods] = useState(false);
  const [pubs, setPubs] = useState<EvidencePub[] | null>(null);
  const pubTotal = candidate.searchEvidence?.[0]?.pubCount ?? 0;
  const excludeKey = [...shown.pmids].sort().join(",");

  // The person's papers on the request's concepts, best first, minus those shown as evidence.
  // Fetched when the section opens, and again if more evidence resolves meanwhile.
  useEffect(() => {
    if (!open || pubTotal === 0) return;
    const uis = [
      ...new Set(
        (candidate.searchEvidence ?? [])
          .map((e) => e.keyPaper.descriptorUis[0])
          .filter((u): u is string => Boolean(u)),
      ),
    ].slice(0, MAX_UIS);
    if (uis.length === 0) {
      setPubs([]);
      return;
    }
    const params = new URLSearchParams({
      cwid: candidate.cwid,
      descriptorUis: uis.join(","),
      q: concepts.map((c) => c.term).join(" ").slice(0, 300),
    });
    if (excludeKey) params.set("exclude", excludeKey);
    let live = true;
    fetch(`/api/search/key-paper?${params.toString()}`)
      .then((r) => (r.ok ? r.json() : { pubs: [] }))
      .then((d: { pubs?: EvidencePub[] }) => {
        if (live) setPubs(d.pubs ?? []);
      })
      .catch(() => {
        if (live) setPubs([]);
      });
    return () => {
      live = false;
    };
  }, [open, pubTotal, candidate.cwid, candidate.searchEvidence, concepts, excludeKey]);

  const shownGrant = new Set([...shown.grantTitles].map(fold));
  const funding = byRelevance(
    records.funding.filter((f) => !shownGrant.has(fold(f.title))),
    (f) => f.title,
    concepts,
  );
  // The most relevant to the ask, then the ones in the most papers.
  const methods = byRelevance(
    dedupeMethods(records.methods),
    (m) => m.name,
    concepts,
  ).slice(0, METHODS_SHOWN);
  const multi = methods.filter((m) => m.papers >= 2);
  const single = methods.filter((m) => m.papers < 2);
  const appointments = [
    ...[...new Set(records.secondaryAppointments.map((a) => a.organization))].map(
      (o) => [o, "Secondary appointment"] as const,
    ),
    ...records.centers.map((c) => [c, "Center"] as const),
  ];
  const kinds = ([
    ["Publications", pubTotal],
    ["Funding", records.funding.length],
    ["Technologies", records.translation.length],
    ["Appointments", appointments.length],
    ["Methods and tools", methods.length],
    ["Clinical trials", records.trialCount],
  ] as const).filter(([label]) => !(omit as readonly string[]).includes(label));
  if (kinds.every(([, n]) => n === 0)) return null;
  const showTech = !omit.includes("Technologies");
  const showTrials = !omit.includes("Clinical trials");
  const id = (label: string) => sectionId(candidate.cwid, label);
  const empty = [
    records.funding.length === 0 ? "funding" : null,
    records.trialCount === 0 && showTrials ? "clinical trials" : null,
    appointments.length === 0 ? "appointments" : null,
    methods.length === 0 ? "methods or tools" : null,
    records.translation.length === 0 && showTech ? "technologies" : null,
  ].filter((k): k is string => k != null);
  const emptyLine =
    empty.length === 0
      ? null
      : `No ${empty.length === 1 ? empty[0] : `${empty.slice(0, -1).join(", ")} or ${empty.at(-1)}`} on record.`;
  const profile = profilePath(encodeURIComponent(candidate.profileSlug));

  return (
    <section
      aria-label="Other activity"
      data-slot="matcha-records"
      className="border-apollo-border flex flex-col gap-4 border-t pt-4"
    >
      <div className="flex flex-col gap-1.5">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className="flex min-h-8 items-center gap-1.5 text-left text-[13px] font-medium"
        >
          <Caret open={open} />
          Other activity
        </button>
        {/* Counts only while closed; open, the sections say them. Each opens its section. */}
        {open ? null : (
          <p className={`${NOTE} m-0 pl-5`}>
            {kinds
              .filter(([, n]) => n > 0)
              .flatMap(([label, n], i) => [
                i > 0 ? " · " : null,
                <button
                  key={label}
                  type="button"
                  onClick={() => {
                    setJump(id(label));
                    setOpen(true);
                  }}
                  className={LINK}
                >
                  {label} {n}
                </button>,
              ])}
          </p>
        )}
        {open ? (
          <>
            <p className={`${NOTE} m-0`}>
              Most relevant to this request, and not already shown as evidence above.
            </p>
            <span className="bg-apollo-lock-bg text-muted-foreground inline-flex items-center gap-1.5 self-start rounded-md px-2 py-0.5 text-xs">
              <Lock className="size-3" aria-hidden />
              Sourced from WCM. Not AI-drafted.
            </span>
          </>
        ) : null}
      </div>

      {open ? (
        <>
          {pubTotal > 0 ? (
            <Section id={id("Publications")} label="Publications" note="most relevant first">
              {pubs == null ? (
                <p className={`${NOTE} m-0`}>Loading…</p>
              ) : pubs.length === 0 ? (
                <p className={`${NOTE} m-0`}>None beyond the evidence above.</p>
              ) : (
                pubs.map((p) => (
                  <Item
                    key={p.pmid}
                    title={p.title}
                    href={`https://pubmed.ncbi.nlm.nih.gov/${p.pmid}/`}
                    meta={[p.journal, p.year, p.role ? ROLE[p.role] : null, `PMID ${p.pmid}`]
                      .filter(Boolean)
                      .join(" · ")}
                  />
                ))
              )}
              <a
                href={`${profile}#publications`}
                target="_blank"
                rel="noreferrer"
                className={`${LINK} self-start text-xs`}
              >
                All {pubTotal} publications
              </a>
            </Section>
          ) : null}

          {funding.length > 0 ? (
            <Section id={id("Funding")} label="Funding" note="most relevant first">
              {funding.map((f, i) => (
                <Item
                  key={`${f.applId ?? f.title}:${i}`}
                  title={f.title}
                  meta={[f.nihIc ?? f.funder, f.mechanism, `through ${f.endYear}`]
                    .filter(Boolean)
                    .join(" · ")}
                  link={
                    f.applId != null ? (
                      <a href={reporterUrl(f.applId)} target="_blank" rel="noreferrer" className={`${LINK} shrink-0 whitespace-nowrap`}>
                        RePORTER <span aria-hidden>↗</span>
                      </a>
                    ) : undefined
                  }
                />
              ))}
            </Section>
          ) : null}

          {records.trialCount > 0 && showTrials ? (
            <Section
              id={id("Clinical trials")}
              label="Clinical trials"
              note={
                <a
                  href={`${profile}#clinical-research`}
                  target="_blank"
                  rel="noreferrer"
                  className={`${LINK} text-[13px]`}
                >
                  {records.trialCount} clinical {records.trialCount === 1 ? "trial" : "trials"}
                </a>
              }
            />
          ) : null}

          {appointments.length > 0 ? (
            <Section id={id("Appointments")} label="Appointments" note={appointments.length}>
              {appointments.map(([name, kind]) => (
                <p key={`${kind}:${name}`} className="m-0 text-[13px]">
                  {name} <span className={NOTE}>· {kind}</span>
                </p>
              ))}
            </Section>
          ) : null}

          {records.translation.length > 0 && showTech ? (
            <Section id={id("Technologies")} label="Technologies" note={records.translation.length}>
              {records.translation.map((t, i) => (
                <Item
                  key={`${t.url}:${i}`}
                  title={t.title}
                  meta={t.patentStatus ?? ""}
                  link={
                    <a href={t.url} target="_blank" rel="noreferrer" className={`${LINK} shrink-0 whitespace-nowrap`}>
                      CTL <span aria-hidden>↗</span>
                    </a>
                  }
                />
              ))}
            </Section>
          ) : null}

          {methods.length > 0 ? (
            <Section
              id={id("Methods and tools")}
              label="Methods and tools"
              note={multi.length > 0 ? `${multi.length} with 2 or more papers` : undefined}
            >
              {multi.length > 0 ? (
                <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0">
                  {multi.map((m) => (
                    <li
                      key={m.name}
                      className="border-apollo-border-strong bg-apollo-surface-2 inline-flex gap-1.5 rounded-md border px-2 py-0.5 text-xs"
                    >
                      {m.name}
                      <span className="text-muted-foreground tabular-nums">
                        {m.papers}
                        <span className="sr-only"> papers</span>
                      </span>
                    </li>
                  ))}
                </ul>
              ) : null}
              {single.length > 0 ? (
                <>
                  <button
                    type="button"
                    aria-expanded={moreMethods}
                    onClick={() => setMoreMethods((v) => !v)}
                    className={`${LINK} inline-flex items-center gap-1 self-start text-xs`}
                  >
                    <Caret open={moreMethods} className="size-3" />
                    {single.length} {multi.length > 0 ? "more " : ""}with 1 paper
                  </button>
                  {moreMethods ? (
                    <p className={`${NOTE} m-0 leading-relaxed`}>
                      {single.map((m) => m.name).join(" · ")}
                    </p>
                  ) : null}
                </>
              ) : null}
            </Section>
          ) : null}

          {emptyLine ? <p className={`${NOTE} m-0`}>{emptyLine}</p> : null}
        </>
      ) : null}
    </section>
  );
}
