import type { ProfilePayload } from "@/lib/api/profile";
import { resolveDatasetUrl } from "@/lib/dataset-url";
import { TechnologyOverview } from "@/components/profile/technology-overview";
import { Caret, SUMMARY_NO_MARKER } from "@/components/ui/caret";

type Dataset = ProfilePayload["datasets"][number];

/** Most rows fit above the fold; the rest collapse into a native <details> —
 *  same cap and zero-JS pattern as `technologies-section.tsx`'s ROW_CAP. */
const ROW_CAP = 5;

/** `dataset.accessModel` is the bare `"open" | "controlled"` enum
 *  (`scripts/bulk-data-rule/attribute.py`'s `access_model()`) — readable
 *  labels for public display. `confidence` ('high'|'low'|'unclear') is
 *  deliberately NOT given the same treatment and NOT shown here at all: it's
 *  the extraction pipeline's confidence that a citation is really a deposit
 *  reference, not a fact about the dataset — a bare "high"/"low" on a public
 *  profile reads as an endorsement of the dataset, which it isn't. Still used
 *  for /edit's review-queue sort order (`lib/api/edit-context.ts`); just not
 *  rendered to a public visitor. */
const ACCESS_LABELS: Record<string, string> = {
  open: "Open access",
  controlled: "Controlled access",
};

export function DatasetsSection({ datasets }: { datasets: Dataset[] }) {
  const sorted = [...datasets].sort((a, b) => (b.depositYear ?? 0) - (a.depositYear ?? 0));

  if (sorted.length === 0) return null;

  const head = sorted.slice(0, ROW_CAP);
  const rest = sorted.slice(ROW_CAP);

  return (
    <>
      <ul>
        {head.map((d) => (
          <li key={d.datasetId} className="border-border border-t py-3 first:border-t-0">
            <DatasetRow dataset={d} />
          </li>
        ))}
      </ul>
      {rest.length > 0 ? (
        // Native <details> so "show more" needs no client state — the section
        // stays server-rendered, same as technologies-section.tsx.
        <details className="border-border border-t">
          <summary className={`flex w-fit items-center gap-1 text-muted-foreground hover:text-foreground cursor-pointer py-3 text-sm ${SUMMARY_NO_MARKER}`}>
            <Caret />
            Show {rest.length} more {rest.length === 1 ? "dataset" : "datasets"}
          </summary>
          <ul>
            {rest.map((d) => (
              <li key={d.datasetId} className="border-border border-t py-3 first:border-t-0">
                <DatasetRow dataset={d} />
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </>
  );
}

/** "A, B, and C" (Oxford comma for 3+; "A and B" for 2; "A" for 1) — used for
 *  the Creators line in the DataCite overview composition below. */
function formatNameList(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(", ")}, and ${names[names.length - 1]}`;
}

function DatasetRow({ dataset }: { dataset: Dataset }) {
  const url = resolveDatasetUrl(dataset);
  const hasTitle = Boolean(dataset.title);
  // When a title exists, `repository` no longer heads the row (see below) —
  // fold it, plus the two CT.gov scalars and comma-joined conditions, into
  // the same meta line as the pre-existing fields. When there's no title yet
  // (repos Phase B doesn't cover, or before it's run at all), leave this
  // exactly as it was — a purely additive rendering path.
  const accessLabel = dataset.accessModel ? ACCESS_LABELS[dataset.accessModel] ?? dataset.accessModel : null;
  const metaParts = (
    hasTitle
      ? [
          dataset.repository,
          dataset.trialPhase,
          dataset.trialStatus,
          dataset.trialConditions && dataset.trialConditions.length > 0
            ? dataset.trialConditions.join(", ")
            : null,
          dataset.dataType,
          dataset.depositYear ? String(dataset.depositYear) : null,
          accessLabel,
        ]
      : [
          dataset.dataType,
          dataset.depositYear ? String(dataset.depositYear) : null,
          accessLabel,
        ]
  ).filter((p): p is string => Boolean(p));

  // DataCite-only fields (never populated for ClinicalTrials.gov rows) —
  // composed into one `\n`-joined string and handed to TechnologyOverview
  // as-is: a "Publisher: X" line, a "Creators: A, B, and C" line (either
  // omitted when null/empty), then the description as its own line.
  const overviewLines = [
    dataset.publisher ? `Publisher: ${dataset.publisher}` : null,
    dataset.creators && dataset.creators.length > 0
      ? `Creators: ${formatNameList(dataset.creators)}`
      : null,
    dataset.description,
  ].filter((p): p is string => Boolean(p));
  const overviewText = overviewLines.length > 0 ? overviewLines.join("\n") : null;

  return (
    <div className="grid grid-cols-[1fr_auto] items-baseline gap-3">
      <div>
        <div className="text-base leading-snug font-medium">{dataset.title ?? dataset.repository}</div>
        {overviewText ? (
          <div className="text-muted-foreground mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
            {metaParts.length > 0 ? <span>{metaParts.join(" · ")}</span> : null}
            {metaParts.length > 0 ? (
              <span aria-hidden="true" className="text-muted-foreground/60">
                ·
              </span>
            ) : null}
            <TechnologyOverview overview={overviewText} />
          </div>
        ) : metaParts.length > 0 ? (
          <div className="text-muted-foreground mt-0.5 text-sm">{metaParts.join(" · ")}</div>
        ) : null}
      </div>
      {url ? (
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          title={`View on ${dataset.repository}`}
          className="font-mono text-xs whitespace-nowrap text-[var(--color-accent-slate)] underline-offset-4 hover:underline"
        >
          {dataset.accessionOrDoi}
        </a>
      ) : (
        <span className="text-muted-foreground font-mono text-xs whitespace-nowrap">
          {dataset.accessionOrDoi}
        </span>
      )}
    </div>
  );
}
