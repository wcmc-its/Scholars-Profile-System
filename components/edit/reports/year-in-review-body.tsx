/**
 * Report 29 — "Year in review" (`lib/edit/year-in-review-report.ts`). One unit,
 * one year: a tile per number, each number opening the list it counts, each
 * tile with a sentence to copy, under a table of every year's numbers.
 * Server-rendered: the Count switch, the years and the table's numbers are links
 * (`?count=`, `?year=`, `?open=` a tile's id), and the lists are `<details>`, so
 * the only client piece is the copy button.
 */
import Link from "next/link";

import { CopyButton } from "@/components/publication/copy-button";
import { PubJournal, PubTitle } from "@/components/publication/pub-html";
import type { ReportRender, UnitReportProps } from "@/components/edit/reports/report-registry";
import {
  fiscalYearLabel,
  loadYearInReview,
  parseCount,
  parseYear,
  yearInReviewSentences,
  type CountMode,
  type Paper,
  type Person,
  type Story,
  type YearCounts,
} from "@/lib/edit/year-in-review-report";
import { cn } from "@/lib/utils";

const fmt = (v: number) => v.toLocaleString("en-US");
const usd = (v: number) => `$${fmt(Math.round(v))}`;

/** The year-by-year table's rows; `id` is the tile that lists what each number counts. */
const TABLE_ROWS: ReadonlyArray<{ id: string; label: string; value: (y: YearCounts) => string }> = [
  { id: "faculty", label: "Faculty", value: (y) => fmt(y.faculty) },
  { id: "publications", label: "Publications", value: (y) => fmt(y.publications) },
  { id: "journals", label: "Top-tier journal papers", value: (y) => fmt(y.highImpact) },
  { id: "awards", label: "New grants and awards", value: (y) => fmt(y.awards) },
  {
    id: "nih",
    label: "NIH funding (federal fiscal year)",
    value: (y) => (y.nih === null ? "Not loaded yet" : usd(y.nih)),
  },
  { id: "press", label: "Media mentions", value: (y) => fmt(y.press) },
  { id: "newsroom", label: "WCM news stories", value: (y) => fmt(y.newsroom) },
];

function People({ people }: { people: readonly Person[] }) {
  return (
    <span className="text-muted-foreground">
      {people.map((p, i) => (
        <span key={p.cwid}>
          {i > 0 ? "; " : ""}
          {p.name} (<span className="font-mono">{p.cwid}</span>){p.left ? `, left ${p.left}` : ""}
        </span>
      ))}
    </span>
  );
}

/** No comma after a title that ends its own sentence, as PubMed's do. */
const separatorAfter = (p: Paper) => (/[.?!]$/.test(p.title.trim()) ? " " : ", ");

function PaperList({ papers }: { papers: readonly Paper[] }) {
  if (papers.length === 0) return <p className="text-muted-foreground">None.</p>;
  return (
    <ul className="space-y-2">
      {papers.map((p) => (
        <li key={p.pmid}>
          {/^\d+$/.test(p.pmid) ? (
            <a
              href={`https://pubmed.ncbi.nlm.nih.gov/${p.pmid}/`}
              target="_blank"
              rel="noreferrer"
              className="hover:underline"
            >
              <PubTitle value={p.title} />
            </a>
          ) : (
            <PubTitle value={p.title} />
          )}
          {p.journal ? (
            <span className="text-muted-foreground">
              {separatorAfter(p)}
              <PubJournal as="span" className="not-italic" value={p.journal} />
            </span>
          ) : null}
          <br />
          <People people={p.people} />
        </li>
      ))}
    </ul>
  );
}

function Pills({
  label,
  options,
  testId,
}: {
  label: string;
  options: ReadonlyArray<{ key: string; label: string; href: string; on: boolean }>;
  testId: string;
}) {
  return (
    <nav
      className="flex flex-wrap items-center gap-2 text-sm"
      aria-label={label}
      data-testid={testId}
    >
      <span className="text-muted-foreground min-w-12">{label}</span>
      {options.map((o) => (
        <Link
          key={o.key}
          href={o.href}
          prefetch={false}
          aria-current={o.on ? "true" : undefined}
          className={cn(
            "border-apollo-border-strong rounded-full border px-3 py-0.5",
            o.on
              ? "bg-apollo-surface border-foreground font-semibold"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          {o.label}
        </Link>
      ))}
    </nav>
  );
}

function Tile({
  id,
  open,
  label,
  value,
  rule,
  sentence,
  children,
}: {
  id: string;
  /** The tile id the link asked to see open. */
  open: string | undefined;
  label: string;
  value: string;
  rule: React.ReactNode;
  sentence?: string;
  children: React.ReactNode;
}) {
  return (
    <section
      id={`yir-${id}`}
      className="border-apollo-border bg-apollo-surface scroll-mt-24 rounded-md border p-4"
      data-testid={`yir-${id}`}
    >
      <h2 className="text-muted-foreground text-sm font-medium">{label}</h2>
      <details className="mt-1" open={open === id}>
        <summary className="cursor-pointer text-3xl font-semibold" data-testid={`yir-${id}-value`}>
          {value}
        </summary>
        <div className="mt-3 max-h-96 overflow-y-auto text-sm">{children}</div>
      </details>
      <p className="text-muted-foreground mt-2 text-xs">{rule}</p>
      {sentence ? (
        <p className="mt-3 text-sm" data-testid={`yir-${id}-sentence`}>
          {sentence}{" "}
          <CopyButton value={sentence} label={`Copy the ${label.toLowerCase()} sentence`} />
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
  const page = await loadYearInReview(kind, code, year, parseCount(searchParams.count));
  const r = page.selected;
  const then = page.count === "then";
  const open = Array.isArray(searchParams.open) ? searchParams.open[0] : searchParams.open;
  const unit = ctx.unit.name;
  const say = yearInReviewSentences(unit, r);
  const current = new Date().getUTCFullYear();
  const href = (y: number, count: CountMode = page.count, tile?: string) =>
    `?center=${encodeURIComponent(code)}${kind === "center" ? "" : `&kind=${kind}`}&year=${y}${
      page.hasSwitch && count === "now" ? "&count=now" : ""
    }${tile ? `&open=${tile}#yir-${tile}` : ""}`;
  const n = fmt(r.faculty.length);
  const who = then
    ? `Counts the ${n} full-time and part-time faculty with an appointment here in ${year}${
        r.leftYearBefore > 0
          ? `, and the ${fmt(r.leftYearBefore)} whose appointment ended the year before`
          : ""
      }. Work counts through one year after an appointment ends.`
    : `Counts ${
        kind === "center"
          ? `${n} current members of any person type`
          : `${n} current full-time and part-time faculty`
      }, on today’s roster, for every year. Work from before they joined is included, and people who left are not counted.`;
  const byLeavers = then ? r.publications.filter((p) => p.people.every((x) => x.left)) : [];
  const others =
    byLeavers.length > 0 ? r.publications.filter((p) => !byLeavers.includes(p)) : r.publications;
  const noStories = then ? " People who have left have no stories here." : "";

  return {
    subtitle: <p>{unit}’s numbers for a year, for an infographic or newsletter.</p>,
    main: (
      <div className="mt-4 space-y-4">
        {page.hasSwitch ? (
          <Pills
            label="Count"
            testId="yir-count"
            options={[
              { key: "then", label: "Faculty at the time", href: href(year, "then"), on: then },
              { key: "now", label: "Current faculty", href: href(year, "now"), on: !then },
            ]}
          />
        ) : null}
        <Pills
          label="Year"
          testId="yir-years"
          options={[...page.byYear]
            .reverse()
            .map((y) => ({
              key: String(y.year),
              label: String(y.year),
              href: href(y.year),
              on: y.year === year,
            }))}
        />
        <p className="text-muted-foreground max-w-[88ch] text-sm" data-testid="yir-who">
          {who} Click a number to see what it counts.
          {year === current ? " The year is not over, so these numbers will grow." : ""}
        </p>
        {then && page.undated > 0 ? (
          <p
            className="text-muted-foreground max-w-[88ch] text-sm"
            data-testid="yir-undated-people"
          >
            {fmt(page.undated)} on today’s roster {page.undated === 1 ? "has" : "have"} no
            appointment dates on file and {page.undated === 1 ? "counts" : "count"} in every year.
          </p>
        ) : null}
        {then && kind === "division" ? (
          <p className="text-apollo-amber max-w-[88ch] text-sm" data-testid="yir-division-note">
            Most people who left have only a department on file, so some who were in this division
            are missing here.
          </p>
        ) : null}
        {page.formerMissing.length > 0 ? (
          <p className="text-apollo-amber max-w-[88ch] text-sm" data-testid="yir-former-missing">
            Not loaded yet for people who have left: {page.formerMissing.join(", ")}. Papers and
            grants load with the nightly import, NIH funding with the weekly one.
          </p>
        ) : null}

        {page.byYear.every((y) => y.faculty === 0) ? (
          <p className="text-muted-foreground" data-testid="yir-empty">
            No one in this unit is counted.
          </p>
        ) : (
          <>
            <div className="border-apollo-border bg-apollo-surface overflow-x-auto rounded-md border">
              <table className="w-full border-collapse text-sm" data-testid="yir-table">
                <caption className="px-4 py-2.5 text-left font-medium">
                  Year by year
                  <span className="text-muted-foreground font-normal">
                    {" "}
                    ·{" "}
                    {then
                      ? "faculty at the time"
                      : kind === "center"
                        ? "current members"
                        : "current faculty"}
                  </span>
                </caption>
                <thead className="bg-apollo-rail text-xs">
                  <tr>
                    <th scope="col" className="px-4 py-2">
                      <span className="sr-only">Number</span>
                    </th>
                    {page.byYear.map((y) => (
                      <th
                        key={y.year}
                        scope="col"
                        className="px-4 py-2 text-right font-medium whitespace-nowrap"
                      >
                        {y.year}
                        {y.year === current ? " so far" : ""}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {TABLE_ROWS.map((row) => (
                    <tr key={row.id} className="border-apollo-border border-t">
                      <th scope="row" className="px-4 py-2 text-left font-normal whitespace-nowrap">
                        {row.id === "faculty" && kind === "center" ? "Members" : row.label}
                      </th>
                      {page.byYear.map((y) => (
                        <td
                          key={y.year}
                          className={cn(
                            "px-4 py-2 text-right whitespace-nowrap tabular-nums",
                            y.year === year && "bg-apollo-rail/50 font-semibold",
                          )}
                        >
                          <Link
                            href={href(y.year, page.count, row.id)}
                            prefetch={false}
                            className="text-apollo-slate hover:underline"
                            aria-label={`${row.label}, ${y.year}: ${row.value(y)}`}
                          >
                            {row.value(y)}
                          </Link>
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {/* Keyed: another year's number opens its list even if the reader closed this one. */}
            <div key={`${page.count}-${year}`} className="grid gap-4 md:grid-cols-2">
              <Tile
                id="publications"
                open={open}
                label="Publications"
                value={r.publications.length.toLocaleString("en-US")}
                rule={`Distinct papers published in ${year} with at least one confirmed author counted here.${
                  byLeavers.length > 0
                    ? ` ${fmt(byLeavers.length)} ${byLeavers.length === 1 ? "is" : "are"} only by people who have since left.`
                    : ""
                } Leaves out preprints, conference abstracts and papers, books, book chapters, errata and retractions.`}
                sentence={say.publications}
              >
                {byLeavers.length > 0 ? (
                  <>
                    <h3 className="mb-1 font-medium">
                      Only by people who have since left ({fmt(byLeavers.length)})
                    </h3>
                    <PaperList papers={byLeavers} />
                    <h3 className="mt-3 mb-1 font-medium">All others ({fmt(others.length)})</h3>
                  </>
                ) : null}
                <PaperList papers={others} />
              </Tile>

              <Tile
                id="journals"
                open={open}
                label="Top-tier journal papers"
                value={r.highImpact.length.toLocaleString("en-US")}
                rule="Papers in one fixed list of general high-impact journals, the same for every unit: JAMA, Lancet, NEJM, JCO, Science Translational Medicine, Nature, Blood, Circulation, Science and Cell, with many of their sister journals. A specialty’s own leading journals are not on it, so papers in them are not counted here."
                sentence={r.highImpact.length > 0 ? say.journals : undefined}
              >
                <PaperList papers={r.highImpact} />
              </Tile>

              <Tile
                id="all-journals"
                open={open}
                label="Journals published in"
                value={fmt(r.topJournals.length)}
                rule="Every journal with a paper counted under Publications, most papers first, whatever its impact. Includes the top-tier journals, so never add the two."
                sentence={r.topJournals.length > 0 ? say.allJournals : undefined}
              >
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
                open={open}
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
                        {a.basis === "renewal"
                          ? ", NIH competing renewal"
                          : a.start
                            ? `, starts ${a.start}`
                            : ""}
                      </span>
                      <br />
                      <People people={a.people} />
                    </li>
                  ))}
                </ul>
              </Tile>

              <Tile
                id="nih"
                open={open}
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
                open={open}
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
                open={open}
                label="Media mentions"
                value={r.press.length.toLocaleString("en-US")}
                rule={
                  <>
                    Distinct outside press stories from the External Affairs “WCM in the News”
                    digest, published in {year}, approved and shown on the profile. A syndicated
                    copy counts once with its lead story.
                    {noStories}
                    {r.pendingMentions > 0 ? (
                      <strong data-testid="yir-pending">
                        {" "}
                        {r.pendingMentions.toLocaleString("en-US")} mention
                        {r.pendingMentions === 1 ? " is" : "s are"} waiting in the review queues and
                        not counted.
                      </strong>
                    ) : null}
                  </>
                }
                sentence={say.press}
              >
                {r.topOutlets.length > 0 ? (
                  <p className="mb-2">
                    Top outlets: {r.topOutlets.map((o) => `${o.outlet} (${o.count})`).join(", ")}
                  </p>
                ) : null}
                <StoryList stories={r.press} />
              </Tile>

              <Tile
                id="newsroom"
                open={open}
                label="WCM news stories"
                value={r.newsroom.length.toLocaleString("en-US")}
                rule={`Distinct Weill Cornell Medicine newsroom stories published in ${year} about someone counted here. Kept apart from media mentions: never add the two.${noStories}`}
                sentence={say.newsroom}
              >
                <StoryList stories={r.newsroom} />
              </Tile>

              {r.undated.length > 0 ? (
                <Tile
                  id="undated"
                  open={open}
                  label="Stories with no date"
                  value={r.undated.length.toLocaleString("en-US")}
                  rule="Approved stories with no publication date. They cannot be placed in a year, so neither count above includes them."
                >
                  <StoryList stories={r.undated} />
                </Tile>
              ) : null}

              <Tile
                id="faculty"
                open={open}
                label={
                  kind === "center" ? "Members" : then ? `Faculty in ${year}` : "Current faculty"
                }
                value={n}
                rule={
                  kind === "center"
                    ? "Current members, of any person type."
                    : then
                      ? `Full-time and part-time faculty with an appointment here at any time in ${year}.`
                      : "Full-time and part-time faculty on today’s roster."
                }
              >
                <ul className="space-y-1">
                  {r.faculty.map((p) => (
                    <li key={p.cwid}>
                      <People people={[p]} />
                    </li>
                  ))}
                </ul>
              </Tile>
            </div>
          </>
        )}
      </div>
    ),
  };
}
