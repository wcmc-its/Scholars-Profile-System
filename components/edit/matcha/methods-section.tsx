"use client";

/**
 * The Technical detail panel's one methods section, right under the brief: the brief's picks
 * that bear on the request (or, with one or two papers behind them, those papers), the name and
 * topic matches until a brief is drafted, and every tool on file behind a closed disclosure.
 * `methodsView` (`lib/edit/matcha-methods-view.ts`) decides what is shown.
 */
import { PubTitle } from "@/components/publication/pub-html";
import { Caret, SUMMARY_NO_MARKER } from "@/components/ui/caret";
import { pubmedUrl } from "@/lib/edit/coi-office-params";
import type { MethodPill } from "@/lib/edit/matcha-brief-types";
import {
  methodsView,
  toolPaperList,
  type MethodsLine,
  type MethodsPaper,
} from "@/lib/edit/matcha-methods-view";
import type { MatchaToolFact, MatchaToolPaper } from "@/lib/edit/matcha-person-facts";

/** A section heading: 12px, semibold, foreground, uppercase. */
export const HEAD = "text-foreground m-0 text-xs font-semibold tracking-[0.05em] uppercase";
export const LINK = "text-apollo-slate hover:underline";
export const META = "text-muted-foreground text-xs";
export const DISCLOSURE = `flex min-h-8 cursor-pointer items-center gap-1.5 text-[13px] select-none ${SUMMARY_NO_MARKER}`;

const ROLE_TEXT = { first: "first author", last: "last author" } as const;

/** "Gut Journal 2025", either part alone, or null. */
const journalYear = (p: MethodsPaper) => [p.journal, p.year].filter((x) => x != null).join(" ") || null;

/** The title as the link to PubMed; never a bare PMID. */
function PaperLink({ paper, className }: { paper: MethodsPaper; className: string }) {
  return (
    <a href={pubmedUrl(paper.pmid)} target="_blank" rel="noreferrer" className={`${LINK} ${className}`}>
      {paper.title ? <PubTitle value={paper.title} /> : "PubMed record"}
    </a>
  );
}

/** The papers behind a count: journal and year, then the linked title on one line. */
function PaperLines({ papers }: { papers: readonly MethodsPaper[] }) {
  return (
    <ul className="flex flex-col gap-1 pl-5">
      {papers.map((p) => (
        <li key={p.pmid} className="min-w-0">
          {journalYear(p) ? <div className={`${META} tabular-nums`}>{journalYear(p)}</div> : null}
          <PaperLink paper={p} className="block truncate" />
        </li>
      ))}
    </ul>
  );
}

/** One method: its label and summary, opening to its papers and the spellings on file. */
function MethodLine({ line }: { line: MethodsLine }) {
  return (
    <details
      data-named={line.named ? "" : undefined}
      className={line.named ? "bg-apollo-slate-tint rounded-md px-2" : "px-2"}
    >
      <summary className={`${DISCLOSURE} items-start py-1`}>
        <Caret className="mt-[3px]" />
        <span className="flex min-w-0 flex-col">
          <span className="flex flex-wrap items-center gap-1.5">
            <span className="font-medium">{line.label}</span>
            {line.named ? (
              <span className="border-apollo-slate-tint-border text-apollo-slate rounded-full border px-1.5 py-px text-xs whitespace-nowrap">
                Named in the request
              </span>
            ) : null}
          </span>
          <span className={`${META} tabular-nums`}>{line.meta}</span>
        </span>
      </summary>
      <div className="flex flex-col gap-1 pb-1.5">
        {line.papers.length > 0 ? (
          <PaperLines papers={line.papers} />
        ) : (
          <p className={`${META} m-0 pl-5`}>Loading the papers…</p>
        )}
        {line.spellings.length > 1 ? (
          <p className={`${META} m-0 pl-5`}>
            {line.spellings.length} spellings on file: {line.spellings.join(" · ")}
          </p>
        ) : null}
      </div>
    </details>
  );
}

function MethodLines({ lines }: { lines: readonly MethodsLine[] }) {
  return (
    <ul className="-mx-2 flex flex-col gap-0.5">
      {lines.map((l) => (
        <li key={l.label}>
          <MethodLine line={l} />
        </li>
      ))}
    </ul>
  );
}

const PICKED_NOTE = "Picked by the AI draft from the tools named in their papers.";

export function MethodsSection({
  pills,
  allTools,
  namesMethod,
  methodTools,
  topTools,
  toolPapers,
}: {
  /** The request names a method, not only a topic. */
  namesMethod: boolean;
  /** The ready brief's picks; null while no brief is ready. */
  pills: readonly MethodPill[] | null;
  /** Undefined until the open person's facts arrive. */
  allTools: readonly MatchaToolFact[] | undefined;
  methodTools: readonly MatchaToolFact[] | undefined;
  topTools: readonly MatchaToolFact[] | undefined;
  toolPapers: Readonly<Record<string, MatchaToolPaper>> | undefined;
}) {
  const papersBy = toolPapers ?? {};
  const view = methodsView({
    pills,
    allTools: allTools ?? [],
    namesMethod,
    methodTools,
    topTools: topTools ?? [],
    toolPapers: papersBy,
  });
  // A brief's picks resolve against the open person's tools: nothing to say until those arrive.
  const loading = pills !== null && allTools === undefined;
  const listed = new Set(view.listedToolNames);
  const showAll = (allTools ?? []).some((t) => !listed.has(t.name));
  return (
    <section
      data-slot="matcha-detail-methods"
      data-state={loading ? "loading" : view.kind}
      aria-label={view.heading}
      className="border-apollo-border flex scroll-mt-4 flex-col gap-2.5 border-t pt-4 text-[13px]"
    >
      <h3 className={HEAD}>{view.heading}</h3>
      {loading ? (
        <p className={`${META} m-0`}>Loading the tools…</p>
      ) : view.kind === "papers" ? (
        <>
          {view.papers.map((p, i) => (
            <div key={p.pmid} className="flex flex-col gap-1">
              <div className={`${META} tabular-nums`}>
                {[
                  view.papers.length === 1 ? "From one paper" : `Paper ${i + 1} of ${view.papers.length}`,
                  p.role ? ROLE_TEXT[p.role] : null,
                  journalYear(p),
                ]
                  .filter((x) => x != null)
                  .join(" · ")}
              </div>
              <PaperLink paper={p} className="line-clamp-2" />
              <ul className="border-apollo-border flex flex-col gap-0.5 border-l-2 pl-2.5">
                {p.labels.map((label) => (
                  <li key={label}>{label}</li>
                ))}
              </ul>
            </div>
          ))}
          <p className={`${META} m-0`}>{PICKED_NOTE}</p>
        </>
      ) : view.kind === "methods" ? (
        <>
          <MethodLines lines={view.lines} />
          {view.picked ? <p className={`${META} m-0`}>{PICKED_NOTE}</p> : null}
        </>
      ) : view.kind === "interim" ? (
        <>
          <p
            data-slot="matcha-detail-methods-interim"
            className="border-apollo-amber-tint-border bg-apollo-amber-tint text-apollo-amber m-0 rounded-md border px-2.5 py-1 text-xs"
          >
            Interim: from name and topic match. AI picks pending.
          </p>
          <MethodLines lines={view.lines} />
        </>
      ) : (
        <p className={`${META} m-0`}>No tools on file bear on this request.</p>
      )}
      {!loading && allTools && showAll ? (
        <details data-slot="matcha-detail-all-tools">
          <summary className={DISCLOSURE}>
            <Caret />
            All tools on file ({allTools.length})
          </summary>
          <ul className="flex flex-col gap-0.5 pl-5">
            {allTools.map((t) => (
              <li key={t.name}>
                <details>
                  <summary className={DISCLOSURE}>
                    <Caret />
                    <span>
                      {t.name}{" "}
                      <span className={`${META} tabular-nums`}>
                        {t.papers} {t.papers === 1 ? "paper" : "papers"}
                        {t.lastYear != null ? `, last in ${t.lastYear}` : ""}
                      </span>
                    </span>
                  </summary>
                  <PaperLines papers={toolPaperList(t.pmids ?? [], papersBy)} />
                </details>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}
