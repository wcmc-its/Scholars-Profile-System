"use client";

/**
 * "How disease areas are assigned": the curator-facing account of the
 * Cancer Center disease layer, opened from the disease review sheet. Modeled
 * on the "How cancer-relevance is determined" dialog
 * (`components/edit/cancer-center-collab-report-card.tsx`): a Method tab and a
 * crosswalk tab.
 *
 * The Method copy restates rules that live in code. If one changes, change
 * this text with it:
 *   - authorship weights 10 / 4 / 1 and rank-by-publications:
 *     `scripts/cancer-center-disease-assignments.ts` (`confidenceOf`, `focusOf`,
 *     `MIN_PUBS` = 3, `STALE_AFTER_YEARS` = 8)
 *   - what publishes: `lib/cancer-center-disease-publish.ts`
 *   - drift badge: `isDiseaseDecisionDrifted`, `lib/api/unit-edit-context.ts`
 * The crosswalk tab reads `rcdc_categories` / `registry_sites` from
 * `docs/cancer-center-person-rollup.csv`, via the `diseaseOptions` the sheet
 * already receives.
 */
import Link from "next/link";
import * as React from "react";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import type { DiseaseCodeOption } from "@/lib/api/unit-edit-context";
import { cn } from "@/lib/utils";

type Tab = "method" | "crosswalk";

export function DiseaseAreasExplainer({ options }: { options: ReadonlyArray<DiseaseCodeOption> }) {
  const [tab, setTab] = React.useState<Tab>("method");

  const tabButton = (k: Tab, label: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={tab === k}
      onClick={() => setTab(k)}
      className={cn(
        "-mb-px border-b-2 pt-2 pb-2.5 text-[15px] whitespace-nowrap",
        tab === k
          ? "border-apollo-maroon text-foreground font-semibold"
          : "text-muted-foreground hover:text-foreground border-transparent",
      )}
    >
      {label}
    </button>
  );

  const section = (title: string, body: React.ReactNode) => (
    <div>
      <h3 className="mb-1.5 text-base font-semibold">{title}</h3>
      {body}
    </div>
  );

  return (
    <Dialog onOpenChange={(v) => v && setTab("method")}>
      <DialogTrigger asChild>
        <button
          type="button"
          className="text-apollo-slate text-xs font-medium hover:underline"
          data-testid="disease-explainer-open"
        >
          How disease areas are assigned
        </button>
      </DialogTrigger>
      <DialogContent className="bg-apollo-surface flex max-h-[86vh] w-[calc(100vw-32px)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[780px]">
        <div className="border-apollo-border border-b px-5 pt-6 sm:px-7">
          <DialogTitle className="text-xl font-semibold">
            How disease areas are assigned
          </DialogTitle>
          <DialogDescription className="mt-1">
            {options.length} disease areas, refreshed from each member&apos;s work every week.
          </DialogDescription>
          <div className="mt-4 flex gap-7" role="tablist" aria-label="Sections">
            {tabButton("method", "Method")}
            {tabButton("crosswalk", "NIH and registry categories")}
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-6 sm:px-7">
          {tab === "method" ? (
            <div className="flex flex-col gap-5 text-[15px] leading-relaxed">
              {section(
                "Evidence",
                <p>
                  Evidence comes from the member&apos;s own publications, grants and clinical
                  trials, using the MeSH headings attached to each. A heading counts if it falls
                  under one of the {options.length} areas. Board specialty can raise confidence but
                  never adds an area on its own. Hidden publications and grants don&apos;t count.
                </p>,
              )}
              {section(
                "Ranking",
                <p>
                  Areas are ranked by publications. First, last or sole author counts 10, second or
                  second-to-last counts 4, and any other position counts 1. Grants and trials add
                  evidence and confidence but don&apos;t set the order.
                </p>,
              )}
              {section(
                "Confidence",
                <ul className="list-disc space-y-1 pl-5">
                  <li>
                    <strong>High:</strong> at least two things the member led (papers as first or
                    last author, grants as PI, trials as PI).
                  </li>
                  <li>
                    <strong>Medium:</strong> one such item, or two supporting grants or trials, or a
                    matching specialty plus papers.
                  </li>
                  <li>
                    <strong>Low:</strong> three or more papers in any position, or any tagged grant
                    or trial.
                  </li>
                </ul>,
              )}
              {section(
                "Focus",
                <ul className="list-disc space-y-1 pl-5">
                  <li>
                    <strong>Primary:</strong> the top-ranked area, above low confidence, with a
                    paper in the last eight years.
                  </li>
                  <li>
                    <strong>Secondary:</strong> any other area that meets the same bar.
                  </li>
                  <li>
                    <strong>Peripheral:</strong> low confidence, or no paper in eight years.
                  </li>
                </ul>,
              )}
              {section(
                "What gets published",
                <p>
                  An area is published when a curator confirms it. While auto-publish is on, an area
                  is also published if it has high confidence and nobody has decided on it. A
                  rejected area is never published. Decisions survive the weekly refresh, and
                  &ldquo;Evidence changed&rdquo; marks any decision whose evidence has shifted
                  since.
                </p>,
              )}
              {section(
                "Changing the list of areas",
                <p>
                  The {options.length} areas and their names are maintained by the Scholars team
                  with the Cancer Center. To suggest a split, merge or new area, contact the
                  Scholars team using the{" "}
                  <Link href="/about/feedback" className="text-apollo-slate hover:underline">
                    feedback page
                  </Link>
                  .
                </p>,
              )}
            </div>
          ) : (
            <div className="flex flex-col gap-3.5" data-testid="disease-explainer-crosswalk">
              <p className="text-muted-foreground text-sm">
                The same work is counted differently elsewhere, so the numbers won&apos;t match: NIH
                sorts awards by their text, registries count patients by where the tumor started,
                and Scholars ranks a person&apos;s own work. A blank cell means that list has no
                matching category.
              </p>
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-apollo-border text-muted-foreground border-b text-left text-xs">
                    <th className="py-2 pr-3 font-semibold">Area</th>
                    <th className="py-2 pr-3 font-semibold">NIH RCDC categories</th>
                    <th className="py-2 font-semibold">Registry sites</th>
                  </tr>
                </thead>
                <tbody>
                  {options.map((o) => (
                    <tr key={o.code} className="border-apollo-border border-b align-top">
                      <td className="py-2 pr-3 font-medium">{o.label}</td>
                      <td className="py-2 pr-3">{o.rcdc.join("; ")}</td>
                      <td className="py-2">{o.registry.join("; ")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="text-muted-foreground text-xs">
                RCDC: NIH&apos;s categorical spending table, published June 2026. Registry sites:
                CDC US Cancer Statistics.
              </p>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
