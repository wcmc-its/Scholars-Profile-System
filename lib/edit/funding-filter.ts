/**
 * The ONE funding rule `/edit/orcid-coverage`, `/edit/profiles` and
 * `/edit/orcid-queue` filter people by, so a number on one page and the list it
 * opens on another count the same people. `fundingScholarWhere` is that rule, as
 * a condition on the scholar; no page restates it.
 *
 * URL: `nih=<value>` on every page (the key and the `ever` / `current` / `none`
 * values predate the wider choices; saved links keep working).
 *
 * Federal (Paul, 2026-12-15) = the PRIME sponsor is federal, so a federal
 * subaward that reaches us through another university counts. PCORI is filed
 * under Federal in `lib/sponsor-lookup.ts` but is an independent nonprofit: left
 * out. An award with an NIH institute, or one that came from NIH RePORTER (those
 * carry no prime sponsor), is federal whatever its sponsor says.
 *
 * Nothing feeds awards for Cornell Ithaca people: they are never "funded", and
 * pass only the two "no award" choices.
 *
 * Client-safe: no prisma client, type-only imports of the generated types.
 */
import type { DataQualityFacets } from "@/lib/api/data-quality";
import type { Prisma } from "@/lib/generated/prisma/client";
import { ITHACA_INSTITUTION_CODE } from "@/lib/institutions";
import { listSponsors } from "@/lib/sponsor-lookup";

/** In the order the filters list them. `none` is an older link's choice. */
export const FUNDING_FILTERS = [
  "all",
  "federal",
  "current",
  "ever",
  "any",
  "unfunded",
  "none",
] as const;
export type FundingFilter = (typeof FUNDING_FILTERS)[number];

export const FUNDING_PARAM = "nih";

export const FUNDING_FILTER_LABELS: Record<FundingFilter, string> = {
  all: "Everyone",
  federal: "Current federal award",
  current: "Current NIH award",
  ever: "Any NIH award, past or current",
  any: "Any current award",
  unfunded: "No current award",
  none: "No NIH award on file",
};

/** An unknown or absent value is no filter. */
export function parseFunding(value: string | null | undefined): FundingFilter {
  return FUNDING_FILTERS.find((f) => f === value?.trim()) ?? "all";
}

/** The choices to offer: `none` only where a link already chose it. */
export function fundingOptions(
  selected: FundingFilter,
): Array<{ value: FundingFilter; label: string }> {
  return FUNDING_FILTERS.filter((f) => f !== "none" || selected === "none").map((value) => ({
    value,
    label: FUNDING_FILTER_LABELS[value],
  }));
}

/** Whether to offer the filter: not to a viewer whose only unit is Cornell University. */
export function fundingApplies(
  facets: Pick<DataQualityFacets, "departments" | "centers" | "institutions">,
): boolean {
  return (
    facets.departments.length > 0 ||
    facets.centers.length > 0 ||
    facets.institutions.some((i) => i.value !== `inst:${ITHACA_INSTITUTION_CODE}`)
  );
}

/** `grant.prime_sponsor` values that are federal. */
export const FEDERAL_SPONSORS: readonly string[] = listSponsors()
  .filter((s) => (s.category === "NIH IC" || s.category === "Federal") && s.short !== "PCORI")
  .map((s) => s.short);

/** The scholars a choice keeps, null = everyone. "Current" = ends today (UTC) or later. */
export function fundingScholarWhere(
  funding: FundingFilter,
  now: Date = new Date(),
): Prisma.ScholarWhereInput | null {
  if (funding === "all") return null;
  const endDate = { gte: new Date(now.toISOString().slice(0, 10)) };
  const nih: Prisma.GrantWhereInput = { nihIc: { not: null } };
  const award: Prisma.GrantWhereInput =
    funding === "federal"
      ? {
          endDate,
          OR: [{ primeSponsor: { in: [...FEDERAL_SPONSORS] } }, nih, { source: "RePORTER" }],
        }
      : funding === "current"
        ? { endDate, ...nih }
        : funding === "ever" || funding === "none"
          ? nih
          : { endDate };
  const funded: Prisma.ScholarWhereInput = { campus: "wcm", grants: { some: award } };
  return funding === "unfunded" || funding === "none" ? { NOT: funded } : funded;
}
