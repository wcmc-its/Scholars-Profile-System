/**
 * Conflict-of-interest (COI) disclosure grouping + ordering — the single source
 * of truth shared by the public profile's "External relationships" section
 * (`components/profile/profile-view.tsx`) and the read-only Conflicts of
 * Interest panel on `/edit` (`components/edit/coi-card.tsx`).
 *
 * Disclosures are grouped by `activityGroup`; within a group the entity names
 * are deduped and alpha-sorted. Groups themselves follow `COI_GROUP_ORDER`
 * (mockup order), then any unknown groups alpha, then "Other" last. Extracting
 * this here keeps the two surfaces from drifting — the task requires the panel
 * to render in the SAME order as the profile.
 */

/** One disclosure row, narrowed to the two fields grouping needs. */
export type CoiDisclosure = {
  entity: string | null;
  activityGroup: string | null;
};

/** A group with its deduped, alpha-sorted entity names. */
export type CoiGroup = {
  group: string;
  entities: string[];
};

/** Known groups in mockup order; anything else sorts alpha after these, with
 *  the catch-all "Other" pinned last. Mirrors VIVO's group taxonomy. */
export const COI_GROUP_ORDER = [
  "Leadership Roles",
  "Ownership",
  "Advisory/Scientific Board Member",
  "Professional Services",
  "Speaker/Lecturer",
  "Proprietary Interest",
  "Other Interest",
] as const;

/**
 * Activity type → group assignments agreed with the COI office
 * (2026-12-08). Applied in the COI ETL and they WIN over the source
 * view's `vivo_pops_activity_group`: these types arrive NULL there (they fell to
 * "Other"), except "Executive or Other Employee Position", which the view puts
 * under Professional Services. Keys are compared after `normActivityType`.
 */
const ACTIVITY_GROUP_OVERRIDES: Record<string, string> = {
  "consultant or independent contractor": "Professional Services",
  "speaker - company sponsored, lecture, or panel": "Speaker/Lecturer",
  "expert witness/medical legal consulting": "Professional Services",
  "end point of review committee": "Professional Services",
  "equity/ownership: owner/founder": "Ownership",
  "commissioned writing": "Professional Services",
  cryptocurrency: "Ownership",
  "propriety interest (patents, trademarks, copyrights, licensing agreements, etc)":
    "Proprietary Interest",
  "executive or other employee position": "Leadership Roles",
};

// Source strings mix en/em dashes and spacing ("Speaker – Lecture").
const normActivityType = (t: string) =>
  t.toLowerCase().replace(/[–—]/g, "-").replace(/\s+/g, " ").trim();

/** The group a disclosure should show under: our override for its activity
 *  type, else the source view's group (null still buckets to "Other"). */
export function coiActivityGroup(
  activityType: string | null,
  sourceGroup: string | null,
): string | null {
  return (activityType && ACTIVITY_GROUP_OVERRIDES[normActivityType(activityType)]) || sourceGroup;
}

/**
 * Group disclosures by `activityGroup`, dedup + alpha-sort entities within each
 * group, and order the groups by `COI_GROUP_ORDER` (then unknown groups alpha,
 * "Other" last). A disclosure with no `entity` is dropped (nothing to show); a
 * null `activityGroup` buckets to "Other".
 */
export function groupCoiDisclosures(disclosures: readonly CoiDisclosure[]): CoiGroup[] {
  const grouped = new Map<string, Set<string>>();
  for (const d of disclosures) {
    // Source names carry stray trailing spaces ("Atropos Health "), which
    // rendered as "Atropos Health ·" and kept whitespace-only dupes apart.
    const entity = d.entity?.trim();
    if (!entity) continue;
    const key = d.activityGroup ?? "Other";
    const set = grouped.get(key) ?? new Set<string>();
    set.add(entity);
    grouped.set(key, set);
  }

  const keys = [...grouped.keys()];
  keys.sort((a, b) => {
    if (a === "Other") return 1;
    if (b === "Other") return -1;
    const ia = COI_GROUP_ORDER.indexOf(a as (typeof COI_GROUP_ORDER)[number]);
    const ib = COI_GROUP_ORDER.indexOf(b as (typeof COI_GROUP_ORDER)[number]);
    if (ia === -1 && ib === -1) return a.localeCompare(b);
    if (ia === -1) return 1;
    if (ib === -1) return -1;
    return ia - ib;
  });

  return keys.map((group) => ({
    group,
    entities: [...grouped.get(group)!].sort((a, b) => a.localeCompare(b)),
  }));
}
