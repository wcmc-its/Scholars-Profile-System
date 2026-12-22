/**
 * ORCID coverage, the Status filter (Paul, 2026-12-22): which people the page counts,
 * current ones and four groups who are no longer here, and how far back those go.
 *
 * URL: repeatable `status=`, and `since=YYYY` or `since=any`, each left out at its
 * default (Current; 2020). An older `left=1` link reads as Current plus the three former-employee groups.
 *
 * The URL keeps what was picked even where it cannot apply (Cornell Ithaca, a center):
 * `statusInView` says what counts there, so the pick comes back with the view.
 *
 * Client-safe: the filter bar and the server share it.
 */
import { ITHACA_INSTITUTION_CODE } from "@/lib/institutions";

export const FORMER_GROUPS = ["alumni", "faculty", "postdocs", "staff"] as const;
export type FormerGroup = (typeof FORMER_GROUPS)[number];
export type Status = "current" | FormerGroup;
const STATUSES: readonly Status[] = ["current", ...FORMER_GROUPS];

export const STATUS_LABELS: Record<Status, string> = {
  current: "Current",
  alumni: "Alumni",
  faculty: "Former faculty",
  postdocs: "Former postdocs and fellows",
  staff: "Former academic staff",
};

export const DEFAULT_SINCE = 2020;
/** The earliest year offered by name; before it, `ANY_YEAR`. */
export const FIRST_SINCE = 2000;
export const ANY_YEAR = 0;

/** Absent = the default. */
export type StatusParams = { status?: Status[]; since?: number };

/** In list order; nothing picked, or only Current, is the default (absent). Pure. */
export function normalStatus(picked: readonly string[]): Status[] | undefined {
  const kept = STATUSES.filter((s) => picked.includes(s));
  return kept.length === 0 || (kept.length === 1 && kept[0] === "current") ? undefined : kept;
}

export function parseStatus(
  { status, since, left }: { status: readonly string[]; since?: string; left?: string },
  thisYear = new Date().getUTCFullYear(),
): StatusParams {
  const picked = normalStatus(
    status.length === 0 && left === "1" ? ["current", "faculty", "postdocs", "staff"] : status,
  );
  const year =
    since === "any" ? ANY_YEAR : /^\d{4}$/.test(since ?? "") ? Number(since) : DEFAULT_SINCE;
  const ok =
    year === ANY_YEAR || (year >= FIRST_SINCE && year <= thisYear && year !== DEFAULT_SINCE);
  return { ...(picked ? { status: picked } : {}), ...(ok ? { since: year } : {}) };
}

export function appendStatus(q: URLSearchParams, { status, since }: StatusParams): void {
  for (const s of normalStatus(status ?? []) ?? []) q.append("status", s);
  if (since !== undefined && since !== DEFAULT_SINCE) q.set("since", since === ANY_YEAR ? "any" : String(since));
}

/** "since 2020", or "any year". Pure. */
export const sinceText = (since: number) => (since === ANY_YEAR ? "any year" : `since ${since}`);

/** Cornell Ithaca's own units: a college, or Cornell University itself. */
const isIthacaUnit = (u: string) =>
  u.startsWith("college:") || u === `inst:${ITHACA_INSTITUTION_CODE}`;

/** Every unit is Cornell Ithaca's, so the people on screen are too. Pure. */
export const onlyIthacaUnits = (units: readonly string[]) =>
  units.length > 0 && units.every(isIthacaUnit);

export type StatusInView = {
  /** What the page counts; never empty. */
  status: Status[];
  /** Why nobody who left can be counted here; null = they can. */
  noRecord: string | null;
  /** Alumni can be counted: their records name a program, not a department. */
  alumni: boolean;
};

export const NO_ALUMNI_HERE =
  "Alumni are left out for a unit: their records name a program, not a department.";

/**
 * What the picked statuses come to in this view. `own`: a scoped viewer's units
 * (undefined = a site-wide viewer), what the page counts when no unit is picked. Pure.
 */
export function statusInView(
  picked: readonly Status[] | undefined,
  { campus, units, own }: { campus?: string; units: readonly string[]; own?: readonly string[] },
): StatusInView {
  const shown = units.length > 0 ? units : (own ?? []);
  const noRecord =
    campus === "ithaca" || onlyIthacaUnits(shown)
      ? "Cornell Ithaca keeps no record of who left or graduated."
      : // A picked institution narrows a picked department too, and no former person has one.
        units.some((u) => u.startsWith("inst:")) ||
          (shown.length > 0 && !shown.some((u) => /^(dept|div):/.test(u)))
        ? "Centers and institutions keep no record of who left or graduated."
        : null;
  const alumni = noRecord === null && own === undefined && units.length === 0;
  const status = (picked ?? []).filter(
    (s) => s === "current" || (noRecord === null && (s !== "alumni" || alumni)),
  );
  return { status: status.length > 0 ? status : ["current"], noRecord, alumni };
}

const and = (xs: string[]) =>
  xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`;

/** The line under the title: "Current people and alumni, since 2020: 3,043 iDs on
 *  file." `ids` null = a count could not be read. Pure. */
export function statusSentence(status: readonly Status[], since: number, ids: number | null): string {
  const who = and(
    status.map((s) => (s === "current" ? "current people" : STATUS_LABELS[s].toLowerCase())),
  );
  const past = status.some((s) => s !== "current") ? `, ${sinceText(since)}` : "";
  const n = ids === null ? "" : `: ${ids.toLocaleString()} ${ids === 1 ? "iD" : "iDs"} on file`;
  return `${who.charAt(0).toUpperCase()}${who.slice(1)}${past}${n}.`;
}

/** The Status button: "Current and 2 former groups since 2020". Pure. */
export function statusSummary(status: readonly Status[], since: number): string {
  const former = status.filter((s) => s !== "current");
  if (former.length === 0) return STATUS_LABELS.current;
  const groups = former.length === 1 ? STATUS_LABELS[former[0]] : `${former.length} former groups`;
  const current = status.includes("current")
    ? `Current${former.length === 1 ? ", " : " and "}`
    : "";
  return `${current}${groups}${since === ANY_YEAR ? "," : ""} ${sinceText(since)}`;
}
