/**
 * Funding Opportunities dashboard (`/edit/funding-insights`): the row, its filters and its rules.
 * Client-safe. The loader is `insights.server.ts`.
 */
export const GRANT_STATES = {
  matched: "Matched to faculty",
  none: "No fit found",
  ready: "Ready to match",
  unread: "Not processed",
  any: "Open to any field",
  closed: "WCM not eligible",
  prize: "Prize, not matched",
} as const;
export type GrantState = keyof typeof GRANT_STATES;

export type InsightGrant = {
  id: string;
  title: string;
  sponsor: string;
  url: string | null;
  live: boolean;
  /** Announced but not open yet. Its dates are estimates. */
  forecast: boolean;
  allYear: boolean;
  due: string | null;
  federal: boolean;
  /** From Grants.gov, the only source that gives a posting date. */
  grantsGov: boolean;
  limited: boolean;
  outsideMedicine: boolean;
  who: string[];
  area: string | null;
  amount: number | null;
  wcmLimit: string | null;
  wcmDeadline: string | null;
  state: GrantState;
  strong: number;
  /** Day we first held it. Null = not known. */
  seen: string | null;
  /** Day the funder posted it. Only Grants.gov says. */
  posted: string | null;
};

/** Whole days from `a` to `b`, both YYYY-MM-DD. */
export const daysBetween = (a: string, b: string): number =>
  Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);

/** The Monday of a day's week. */
export function weekOf(day: string): string {
  const d = new Date(day);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

export const WEEKS_SHOWN = 13;
/** Mondays, oldest first, ending with this week. */
export function weeksTo(today: string): string[] {
  const last = Date.parse(weekOf(today));
  return Array.from({ length: WEEKS_SHOWN }, (_, i) =>
    new Date(last - (WEEKS_SHOWN - 1 - i) * 7 * 86_400_000).toISOString().slice(0, 10),
  );
}

type Test = (g: InsightGrant, today: string) => boolean;
type Option = { value: string; label: string; test: Test };

const seenWithin =
  (n: number): Test =>
  (g, today) =>
    g.seen !== null && daysBetween(g.seen, today) < n;
const dueWithin =
  (n: number): Test =>
  (g, today) =>
    g.due !== null && g.due >= today && daysBetween(today, g.due) <= n;
const amountIn =
  (min: number, max: number): Test =>
  (g) =>
    g.amount !== null && g.amount >= min && g.amount < max;

const option = (value: string, label: string, test: Test): Option => ({ value, label, test });

/** Every menu filter but research area, whose options come from the grants. */
export const FILTERS: ReadonlyArray<{ key: string; label: string; options: Option[] }> = [
  {
    key: "added",
    label: "Added to our list",
    options: [7, 30, 90].map((n) => option(String(n), `Last ${n} days`, seenWithin(n))),
  },
  {
    key: "type",
    label: "Funder type",
    options: [
      option("federal", "Federal", (g) => g.federal),
      option("other", "Foundations, societies", (g) => !g.federal),
    ],
  },
  {
    key: "due",
    label: "Deadline",
    options: [
      ...[14, 30, 90].map((n) => option(String(n), `Next ${n} days`, dueWithin(n))),
      option("later", "Later", (g, today) => g.due !== null && daysBetween(today, g.due) > 90),
      option("year", "Open all year", (g) => g.allYear),
      option("none", "No date given", (g) => g.due === null && !g.allYear),
    ],
  },
  {
    key: "status",
    label: "Status",
    options: Object.entries(GRANT_STATES)
      .filter(([s]) => s !== "prize")
      .map(([s, label]) => option(s, label, (g) => g.state === s)),
  },
  {
    key: "who",
    label: "Who can apply",
    options: [
      ...["Faculty", "Postdocs", "Fellows and residents", "Students"].map((w) =>
        option(w, w, (g) => g.who.includes(w)),
      ),
      option("none", "Not stated", (g) => g.who.length === 0),
    ],
  },
  {
    key: "size",
    label: "Award size",
    options: [
      option("s", "Under $100K", amountIn(0, 100_000)),
      option("m", "$100K to $500K", amountIn(100_000, 500_000)),
      option("l", "$500K to $1M", amountIn(500_000, 1_000_000)),
      option("xl", "$1M or more", amountIn(1_000_000, Infinity)),
      option("none", "Not given", (g) => g.amount === null),
    ],
  },
];

/** Boxes, all off at first. `limited` narrows; the other two let more in. */
export const BOXES = [
  ["limited", "Limited submissions only"],
  ["prizes", "Prizes"],
  ["outside", "Outside medicine"],
] as const;

/** The page's query string: filter key → value, plus `area`, the boxes ("1") and `tab`. */
export type InsightParams = Readonly<Record<string, string>>;

/** `skip` leaves out one filter, for that filter's own counts. */
export function passes(g: InsightGrant, p: InsightParams, today: string, skip?: string): boolean {
  if (p.limited && !g.limited) return false;
  if (!p.prizes && g.state === "prize") return false;
  if (!p.outside && g.outsideMedicine) return false;
  if (p.area && skip !== "area" && g.area !== p.area) return false;
  return FILTERS.every(({ key, options }) => {
    if (key === skip || !p[key]) return true;
    // A value we don't know, from an old link, filters nothing.
    return options.find((o) => o.value === p[key])?.test(g, today) ?? true;
  });
}

/** Soonest deadline first, closed grants last. */
export const byDeadline = (a: InsightGrant, b: InsightGrant): number =>
  Number(b.live) - Number(a.live) ||
  (a.due ?? "9999").localeCompare(b.due ?? "9999") ||
  a.title.localeCompare(b.title);

/** The first tab's groups, from live grants that already passed the filters. */
export function reachOf(live: InsightGrant[], today: string) {
  const rows = [...live].sort(byDeadline);
  const people = rows.filter((g) => !["closed", "any", "prize", "unread"].includes(g.state));
  const soon = rows.filter(
    (g) => (g.state === "ready" || g.state === "unread") && dueWithin(30)(g, today),
  );
  return {
    canApply: rows.filter((g) => !["closed", "any", "unread"].includes(g.state)),
    anyField: rows.filter((g) => g.state === "any"),
    /** Can apply, and matched by topic: no prizes. */
    people,
    /** Not read yet, so nobody knows whether our faculty can apply. Never in `people`. */
    unread: rows.filter((g) => g.state === "unread"),
    matched: people.filter((g) => g.state === "matched"),
    ready: people.filter((g) => g.state === "ready"),
    // Unread ones stay: a near deadline matters more than being sure we can apply.
    // Nobody can apply to a forecast yet, so those are counted apart.
    attention: soon.filter((g) => !g.forecast),
    forecasts: soon.filter((g) => g.forecast),
    limited: rows.filter((g) => g.limited && g.state !== "closed"),
  };
}

export const DEADLINE_BANDS: ReadonlyArray<[string, Test]> = [
  ["Next 14 days", dueWithin(14)],
  ["15 to 30 days", (g, t) => dueWithin(30)(g, t) && !dueWithin(14)(g, t)],
  ["31 to 90 days", (g, t) => dueWithin(90)(g, t) && !dueWithin(30)(g, t)],
  ["Later", (g, t) => g.due !== null && daysBetween(t, g.due) > 90],
  ["Open all year", (g) => g.allYear],
  ["No date given", (g) => g.due === null && !g.allYear],
];

/** On our list within a week of posting? Null when either day is not known. */
export function onTime(g: InsightGrant): boolean | null {
  return g.posted && g.seen ? daysBetween(g.posted, g.seen) <= 7 : null;
}

/** Use of Browse grants. Each number carries what it counts. */
export type UseItem = { label: string; day: string };
export type FundingUse = {
  people: {
    cwid: string;
    name: string | null;
    visits: UseItem[];
    opened: UseItem[];
    funder: UseItem[];
    last: string;
  }[];
  grants: { id: string; title: string; opened: UseItem[]; funder: UseItem[] }[];
};
