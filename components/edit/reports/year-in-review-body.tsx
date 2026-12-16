/**
 * Report 29 — "Year in review" (`lib/edit/year-in-review-report.ts`). One unit,
 * one year: a tile per number, each number opening the list it counts, each
 * tile with a sentence to copy. Server-rendered; the year picker is links and
 * the lists are `<details>`, so the only client piece is the copy button.
 */
import { CopyButton } from "@/components/publication/copy-button";
import { PubJournal, PubTitle } from "@/components/publication/pub-html";
import type { ReportRender, UnitReportProps } from "@/lib/edit/report-registry";
import {
  fiscalYearLabel,
  loadYearInReview,
  parseYear,
  YEAR_CHOICES,
  yearInReviewSentences,
  type Person,
  type Story,
} from "@/lib/edit/year-in-review-report";

const usd = (v: number) => `$${Math.round(v).toLocaleString("en-US")}`;

function People({ people }: { people: readonly Person[] }) {
  return (
    <span className="text-muted-foreground">
      {people.map((p, i) => (
        <span key={p.cwid}>
          {i > 0 ? ", " : ""}
          {p.name} (<span className="font-mono">{p.cwid}</span>)
        </span>
      ))}
    </span>
  );
}

function Tile({
  id,
  label,
  value,
  rule,
  sentence,
  children,
}: {
  id: string;
  label: string;
  value: string;
  rule: React.ReactNode;
  sentence?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="border-apollo-border bg-apollo-surface rounded-md border p-4" data-testid={`yir-${id}`}>
      <h2 className="text-muted-foreground text-sm font-medium">{label}</h2>
      <details className="mt-1">
        <summary className="cursor-pointer text-3xl font-semibold" data-testid={`yir-${id}-value`}>
          {value}
        </summary>
        <div className="mt-3 max-h-96 overflow-y-auto text-sm">{children}</div>
      </details>
      <p className="text-muted-foreground mt-2 text-xs">{rule}</p>
      {sentence ? (
        <p className="mt-3 text-sm" data-testid={`yir-${id}-sentence`}>
          {sentence} <CopyButton value={sentence} label={`Copy the ${label.toLowerCase()} sentence`} />
        </p>
      ) : null}
    </section>
  );
}

function StoryList({ stories }: { stories: readonly Story[] }) {
  if (stories.length === 0) return <p className="text-muted-foreground">None.</p>;
  return (
    <ul className="space-y-2">
      {stories.map((s) => (
        <li key={s.url}>
          <a href={s.url} target="_blank" rel="noreferrer" className="hover:underline">
            {s.title}
          </a>
          {s.outlet ? `, ${s.outlet}` : ""}
          {s.date ? ` (${s.date})` : ""}
          <br />
          <People people={s.people} />
        </li>
      ))}
    </ul>
  );
}

export async function renderYearInReviewReport({
  code,
  kind,
  ctx,
  searchParams,
}: UnitReportProps): Promise<ReportRender> {
  const year = parseYear(searchParams.year);
  const r = await loadYearInReview(kind, code, year);
  const unit = ctx.unit.name;
  const say = yearInReviewSentences(unit, r);
  const current = new Date().getUTCFullYear();
  const years = Array.from({ length: YEAR_CHOICES }, (_, i) => current - i);
  const href = (y: number) =>
    `?center=${encodeURIComponent(code)}${kind === "center" ? "" : `&kind=${kind}`}&year=${y}`;
  const who =
    kind === "center"
      ? `${r.facultyCount.toLocaleString("en-US")} current members of any person type`
      : `${r.facultyCount.toLocaleString("en-US")} current full-time and part-time faculty`;

  return {
    subtitle: <p>{unit}’s numbers for a year, for an infographic or newsletter.</p>,
    main: (
      <div className="mt-4 space-y-4">
        <nav className="flex flex-wrap items-center gap-2 text-sm" aria-label="Year" data-testid="yir-years">
          <span className="text-muted-foreground">Year:</span>
          {years.map((y) =>
            y === year ? (
              <span key={y} aria-current="page" className="font-semibold">
                {y}
              </span>
            ) : (
              <a key={y} href={href(y)} className="text-apollo-link hover:underline">
                {y}
              </a>
            ),
          )}
        </nav>
        <p className="text-muted-foreground text-sm">
          Counts {who}, on today’s roster: people who left are not counted. Click a number to see what it counts.
          {year === current ? " The year is not over, so these numbers will grow." : ""}
        </p>

        {r.facultyCount === 0 ? (
          <p className="text-muted-foreground" data-testid="yir-empty">
            No one in this unit is counted.
          </p>
        ) : (
          <div className="grid gap-4 md:grid-cols-2">
            <Tile
              id="publications"
              label="Publications"
              value={r.publications.length.toLocaleString("en-US")}
              rule={`Distinct papers published in ${year} with at least one confirmed author counted here. Leaves out preprints, conference abstracts and papers, books, book chapters, errata and retractions.`}
              sentence={say.publications}
            >
              <ul className="space-y-1">
                {r.publications.map((p) => (
                  <li key={p.pmid}>
                    <a
                      href={`https://pubmed.ncbi.nlm.nih.gov/${encodeURIComponent(p.pmid)}/`}
                      target="_blank"
                      rel="noreferrer"
                      className="hover:underline"
                    >
                      <PubTitle value={p.title} />
                    </a>
                    {p.journal ? (
                      <span className="text-muted-foreground">
                        , <PubJournal as="span" className="not-italic" value={p.journal} />
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            </Tile>

            <Tile
              id="journals"
              label="Top-tier journal papers"
              value={r.highImpact.length.toLocaleString("en-US")}
              rule="Papers in the journals report 9 names (JAMA, Lancet, NEJM, JCO, Science Translational Medicine, Nature, Blood, Circulation, Science, Cell). The list also gives the journals with the most papers."
              sentence={r.publications.length > 0 ? say.journals : undefined}
            >
              <h3 className="font-medium">Top-tier journal papers</h3>
              {r.highImpact.length === 0 ? <p className="text-muted-foreground">None.</p> : null}
              <ul className="mb-3 space-y-1">
                {r.highImpact.map((p) => (
                  <li key={p.pmid}>
                    <PubTitle value={p.title} />
                    {p.journal ? (
                      <span className="text-muted-foreground">
                        , <PubJournal as="span" className="not-italic" value={p.journal} />
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
              <h3 className="font-medium">Journals with the most papers</h3>
              <ul>
                {r.topJournals.map((j) => (
                  <li key={j.journal}>
                    {j.journal}: {j.count}
                  </li>
                ))}
              </ul>
            </Tile>

            <Tile
              id="awards"
              label="New grants and awards"
              value={r.awards.length.toLocaleString("en-US")}
              rule={`One per award led by someone counted here (PI, subaward PI or co-PI) that starts in ${year}, plus NIH competing renewals awarded in ${year}. Hidden grants are left out. Foundation and internal awards may be missing.`}
              sentence={say.awards}
            >
              <ul className="space-y-2">
                {r.awards.map((a) => (
                  <li key={a.key}>
                    {a.title}
                    <span className="text-muted-foreground">
                      {a.awardNumber ? `, ${a.awardNumber}` : ""}
                      {a.sponsor ? `, ${a.sponsor}` : ""}
                      {a.basis === "renewal" ? ", NIH competing renewal" : a.start ? `, starts ${a.start}` : ""}
                    </span>
                    <br />
                    <People people={a.people} />
                  </li>
                ))}
              </ul>
            </Tile>

            <Tile
              id="nih"
              label={`NIH funding, ${fiscalYearLabel(r.nih.fiscalYear)}`}
              value={r.nih.loaded ? usd(r.nih.total) : "Not loaded yet"}
              rule={
                r.nih.loaded
                  ? `NIH RePORTER award amounts for federal fiscal year ${r.nih.fiscalYear}, for awards held at Weill Cornell Medicine by a principal investigator counted here, matched by person, not by NIH's department label. ${r.nih.awards.length} award${r.nih.awards.length === 1 ? "" : "s"}.`
                  : "The NIH amounts load with the weekly RePORTER grants run. Check back after it has run."
              }
              sentence={r.nih.loaded ? say.nih : undefined}
            >
              <ul className="space-y-2">
                {r.nih.awards.map((a) => (
                  <li key={a.core}>
                    {usd(a.amount)}: {a.title ?? a.core}
                    <span className="text-muted-foreground">, {a.projectNum ?? a.core}</span>
                    <br />
                    <People people={a.people} />
                  </li>
                ))}
              </ul>
            </Tile>

            <Tile
              id="sponsors"
              label="Sponsors"
              value={r.sponsors.length.toLocaleString("en-US")}
              rule="Sponsors of the new grants and awards, most awards first, plus NIH when there is NIH funding."
              sentence={r.sponsors.length > 0 ? say.sponsors : undefined}
            >
              <ul>
                {r.sponsors.map((s) => (
                  <li key={s.name}>
                    {s.name}: {s.count}
                  </li>
                ))}
              </ul>
            </Tile>

            <Tile
              id="press"
              label="Media mentions"
              value={r.press.length.toLocaleString("en-US")}
              rule={
                <>
                  Distinct outside press stories from the External Affairs “WCM in the News” digest, published in {year}, approved and
                  shown on the profile. A syndicated copy counts once with its lead story.
                  {r.pendingMentions > 0 ? (
                    <strong data-testid="yir-pending">
                      {" "}
                      {r.pendingMentions.toLocaleString("en-US")} mention{r.pendingMentions === 1 ? " is" : "s are"} waiting in the
                      review queues and not counted.
                    </strong>
                  ) : null}
                </>
              }
              sentence={say.press}
            >
              {r.topOutlets.length > 0 ? (
                <p className="mb-2">Top outlets: {r.topOutlets.map((o) => `${o.outlet} (${o.count})`).join(", ")}</p>
              ) : null}
              <StoryList stories={r.press} />
            </Tile>

            <Tile
              id="newsroom"
              label="WCM news stories"
              value={r.newsroom.length.toLocaleString("en-US")}
              rule={`Distinct Weill Cornell Medicine newsroom stories published in ${year} about someone counted here. Kept apart from media mentions: never add the two.`}
              sentence={say.newsroom}
            >
              <StoryList stories={r.newsroom} />
            </Tile>

            {r.undated.length > 0 ? (
              <Tile
                id="undated"
                label="Stories with no date"
                value={r.undated.length.toLocaleString("en-US")}
                rule="Approved stories with no publication date. They cannot be placed in a year, so neither count above includes them."
              >
                <StoryList stories={r.undated} />
              </Tile>
            ) : null}
          </div>
        )}
      </div>
    ),
  };
}
