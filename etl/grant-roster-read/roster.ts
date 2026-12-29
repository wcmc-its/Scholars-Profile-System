/**
 * One line about each full-time faculty member, for Opus to read beside a grant.
 *
 * It starts from the public profile, so work a person hid, or publications and methods taken
 * down, never reach the AI. No name, CWID or email is in a line.
 */
import { createHash } from "node:crypto";

import type { ProfilePayload } from "@/lib/api/profile";

/** People in one call. Opus leaves people out of longer lists: with all 2,550 in one call it
 *  found about 30 good people a grant, against 59 in blocks of 510. */
const BLOCK_SIZE = 500;
/** Roles that lead a grant. */
export const LEAD_ROLE = /^(PI|Co-PI|PI-Subaward)$/;

/** First year of papers that count toward someone's research areas. */
export const AREAS_SINCE = 2019;

/** Research areas by paper score, strongest first; papers as first or last author count double. */
export function rankAreas(rows: { area: string; score: number; authorPosition: string }[]): string[] {
  const weight = new Map<string, number>();
  for (const { area, score, authorPosition } of rows)
    weight.set(area, (weight.get(area) ?? 0) + score * (/first|last/.test(authorPosition) ? 2 : 1));
  // Ties go by name: a changing order would make someone look changed (profileHash).
  return [...weight].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([name]) => name);
}

export type RosterFacts = {
  cwid: string;
  title: string | null;
  department: string | null;
  division: string | null;
  degrees: string[];
  /** Research areas, strongest first. */
  areas: string[];
  specialties: string[];
  expertise: string[];
  keywords: string[];
  /** Methods used in two or more papers. */
  methods: string[];
  grants: { title: string; mechanism: string | null; endYear: string; leads: boolean }[];
  trials: string[];
  paperCount: number;
  papers: { title: string; leads: boolean }[];
  /** Their own statement, with their name taken out. */
  statement: string;
};

/** Cut at a word. Emails are dropped: some people put one in their statement. */
export function cut(text: string | null, max: number): string {
  const t = (text ?? "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\S+@\S+/g, "")
    .replace(/\s+/g, " ")
    .replace(/^[ .;]+|[ .;]+$/g, "");
  if (t.length <= max) return t;
  return `${t.slice(0, max).replace(/\s\S*$/, "").replace(/[,;:]+$/, "")}…`;
}

/** Take a person's own name out of their statement. Matches case, so "Young" goes and "young
 *  patients" stays. */
export function withoutName(text: string, names: readonly string[]): string {
  const parts = new Set(names.flatMap((n) => n.split(/[\s,.()"]+/)).filter((p) => p.length > 1));
  if (parts.size === 0) return text;
  const any = [...parts].map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  return text
    .replace(new RegExp(`(?:\\bDr\\.?\\s+)?(?<!\\p{L})(?:${any})(?!\\p{L})(?:\\s+(?:[A-Z]\\.?\\s+)?(?:${any})(?!\\p{L}))*`, "gu"), "this person")
    .replace(/\s+/g, " ");
}

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];

export function factsOf(
  p: ProfilePayload,
  extra: { areas: string[]; specialties: unknown; expertise: unknown },
): RosterFacts {
  const byEnd = [...p.grants].sort((a, b) => b.endDate.localeCompare(a.endDate));
  return {
    cwid: p.cwid,
    title: p.primaryTitle,
    department: p.primaryDepartment,
    division: p.division,
    degrees: p.educations.map((e) => e.degree),
    areas: extra.areas,
    specialties: strings(extra.specialties),
    expertise: strings(extra.expertise),
    keywords: p.keywords.keywords.map((k) => k.displayLabel),
    methods: p.families.filter((f) => f.pubCount >= 2).map((f) => f.familyLabel),
    grants: byEnd.map((g) => ({
      title: g.title,
      mechanism: g.mechanism,
      endYear: g.endDate.slice(0, 4),
      leads: LEAD_ROLE.test(g.role),
    })),
    trials: p.clinicalTrials.map((t) => t.title),
    paperCount: p.publications.length,
    papers: p.publications.map((x) => ({
      title: x.title,
      leads: x.authorship.isFirst || x.authorship.isLast,
    })),
    statement: withoutName(cut(p.overview, 1000), [p.preferredName, p.fullName]),
  };
}

/** Changes when someone leads a new grant or trial, or their two strongest areas change. New papers
 *  alone rarely move it: in 90 days to 2026-12-28 they changed the top two for 105 of 2,506. */
export function profileHash(f: RosterFacts): string {
  const set = (a: string[]) => [...new Set(a)].sort();
  const facts = [set(f.grants.filter((g) => g.leads).map((g) => g.title)), set(f.trials), set(f.areas.slice(0, 2))];
  return createHash("sha256").update(JSON.stringify(facts)).digest("hex");
}

const DEGREE =
  /M\.?D|D\.?O\b|M\.?B|Ph\.?\s?D|Sc\.?\s?D|D\.?Phil|Pharm|D\.?N\.?P|D\.?D\.?S|D\.?M\.?D|Psy\.?D|Dr\.?P\.?H|M\.?P\.?H|M\.?S\.?C\.?[IE]/i;
/** Keywords that say nothing about what a person studies. */
const GENERIC = new Set(
  "Neoplasms|Research|Medicine|United States|New York City|Software|Algorithms|Internship and Residency|Biomarkers|COVID-19|SARS-CoV-2|Referral and Consultation".split("|"),
);
const unique = (a: string[]) => [...new Set(a)];

/** The line the 2026-12-28 test used, plus methods, and more for people with a sparse profile:
 *  their own statement and the grants they work on without leading. */
export function rosterLine(f: RosterFacts): string {
  const lead = f.grants.filter((g) => g.leads);
  const sparse = f.paperCount <= 5 && lead.length === 0 && f.trials.length === 0;
  const title = (f.title ?? "no title")
    .replaceAll("Assistant Professor", "Asst Prof")
    .replaceAll("Associate Professor", "Assoc Prof")
    .replaceAll("Professor", "Prof");
  const units = [f.department, f.division].filter(
    (u): u is string => !!u && !title.toLowerCase().includes(u.toLowerCase()),
  );
  const degrees = unique(f.degrees.filter((d) => DEGREE.test(d)).map((d) => d.replace(/[.\s]/g, "")));
  const areas = unique(f.areas).slice(0, 4);
  const clinic = unique([...f.specialties.slice(0, 1), ...f.expertise.slice(0, areas.length ? 3 : 5)]);
  const terms = areas.length ? [] : f.keywords.filter((k) => !GENERIC.has(k)).slice(0, 6);
  const grant = (g: RosterFacts["grants"][number]) =>
    `${cut(g.title, 80)} (${g.mechanism ? `${g.mechanism}, ` : ""}${g.endYear})`;
  const led = f.papers.filter((p) => p.leads).slice(0, 2);
  const other = f.papers.filter((p) => !p.leads).slice(0, led.length < 2 ? 1 : 0);
  const papers = [...led, ...other].map((p) => cut(p.title, 75));
  const helps = sparse ? f.grants.filter((g) => !g.leads).slice(0, 2) : [];

  const parts = [
    `${[title, ...unique(units)].join(", ")}, ${degrees.slice(0, 2).join("/") || "degree not listed"}`,
    areas.length && `Areas: ${areas.join("; ")}`,
    clinic.length && `Clinic: ${clinic.join(", ")}`,
    terms.length && `Terms: ${terms.join(", ")}`,
    f.methods.length && `Methods: ${f.methods.slice(0, 4).join(", ")}`,
    lead.length && `Leads: ${lead.slice(0, 2).map(grant).join("; ")}`,
    helps.length && `Works on but doesn't lead: ${helps.map(grant).join("; ")}`,
    f.trials.length && `Trial: ${cut(f.trials[0], 70)}`,
    papers.length && `Papers (${f.paperCount}): ${papers.join("; ")}`,
    sparse && f.statement && `Says: ${cut(f.statement, 200)}`,
  ];
  return parts.filter(Boolean).join(" | ").replace(/\s+/g, " ");
}

export type RosterBlock = { /** Number of the first line. */ first: number; cwids: string[]; text: string };

/** Numbered lines in blocks of about 500. The order mixes departments and is the same every run,
 *  so no department is always last in its block. */
export function rosterBlocks(people: RosterFacts[]): RosterBlock[] {
  const key = (c: string) => createHash("sha256").update(c).digest("hex");
  const sorted = [...people].sort((a, b) => (key(a.cwid) < key(b.cwid) ? -1 : 1));
  const count = Math.max(1, Math.round(sorted.length / BLOCK_SIZE));
  const size = Math.ceil(sorted.length / count);
  return Array.from({ length: Math.ceil(sorted.length / size) }, (_, b) => {
    const members = sorted.slice(b * size, (b + 1) * size);
    const first = b * size + 1;
    return {
      first,
      cwids: members.map((m) => m.cwid),
      text: members.map((m, i) => `[${first + i}] ${rosterLine(m)}`).join("\n"),
    };
  });
}
