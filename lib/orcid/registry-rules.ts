/**
 * The registry sweep's pure rules: names, work ids, the institution list. No
 * I/O and no import that builds a client, so the app's ORCID look-up
 * (`lib/edit/orcid-lookup-search.server.ts`) reads the same rules the weekly
 * run does. `./index` re-exports every name here.
 */
import { nameTokens } from "@/lib/names/name-tokens";

import type { ExpandedResult, ExternalId, WorksResponse } from "@/lib/orcid/api-types";

type NamedScholar = { cwid: string; fullName: string; preferredName: string };

export type Institution = {
  key: string;
  orgPhrase: string;
  ror: string;
  grid: string | null;
  emailDomain: string;
};

/** One active institution. Cornell-Ithaca, when SPS carries NetID scholars:
 *  { key: "cornell", orgPhrase: "Cornell University", ror: "https://ror.org/05bnh6r87",
 *    grid: null, emailDomain: "cornell.edu" } — 25k affiliated records, so the works
 *  step does most of the work there. */
export const INSTITUTIONS: Institution[] = [
  {
    key: "wcm",
    orgPhrase: "Weill Cornell",
    ror: "https://ror.org/02r109517",
    grid: "grid.5386.8",
    emailDomain: "med.cornell.edu",
  },
];

/** WCM under its former names. "Weill Cornell" does not match these phrases, so
 *  the sweep asks for them too (as the WCM pool: every scholar, and ./alumni). Not
 *  in INSTITUTIONS, which also drives the evidence's institution match. */
export const WCM_FORMER_NAMES = [
  "Weill Medical College",
  "Cornell University Medical College",
  "Cornell Medical",
];

/** Any part of Cornell: the bare word also finds Cornell Tech, AgriTech, the Lab of
 *  Ornithology, the Law School, Cooperative Extension and misspellings ("Cornell
 *  Univeristy", "Universidad de Cornell"), which the phrase "Cornell University"
 *  misses (~290 records, 2026-12-07). It also finds Cornell College (Iowa) and the
 *  like; the surname gate and the name match keep those to a handful. */
export const CORNELL_AFFILIATIONS = [
  "affiliation-org-name:Cornell",
  'ror-org-id:"https://ror.org/05bnh6r87"',
];
/** Affiliations many WCM people put on their ORCID record instead of WCM: Cornell
 *  (Ithaca; 31.6k records, past the 10,000 an anonymous search can
 *  page), the hospitals and the Tri-Institutional partners. Too large or too
 *  mixed to sweep whole, so the sweep asks them only for the surnames of
 *  scholars with no iD on file, and matches what comes back to those scholars
 *  only. Not in INSTITUTIONS (the evidence's institution match is unchanged). */
export const SURNAME_GATED_AFFILIATIONS = [
  ...CORNELL_AFFILIATIONS,
  'affiliation-org-name:"NewYork-Presbyterian"',
  'affiliation-org-name:"New York-Presbyterian"',
  'affiliation-org-name:"Hospital for Special Surgery"',
  'affiliation-org-name:"Houston Methodist"',
  'affiliation-org-name:"Rockefeller University"',
  'affiliation-org-name:"Memorial Sloan Kettering"',
];
/** 50 of the commonest surnames across these find 5,114 records (2026-12-07);
 *  25 keeps a query well under the 10,000 cap. */
export const SURNAMES_PER_QUERY = 25;

/** The surname-gated queries for these scholars: their surnames (last name token,
 *  folded; ≥2 characters), `SURNAMES_PER_QUERY` to a query, sorted. Tokens are
 *  [a-z0-9-] only (`nameTokens`), so they quote safely. Pure. */
export function surnameGatedQueries(
  scholars: Array<Pick<NamedScholar, "fullName" | "preferredName">>,
  affiliations: readonly string[] = SURNAME_GATED_AFFILIATIONS,
): string[] {
  const surnames = new Set<string>();
  for (const s of scholars) {
    for (const form of [s.fullName, s.preferredName]) {
      const family = [...nameTokens(fold(form ?? ""))].pop();
      if (family && family.replace(/-/g, "").length >= 2) surnames.add(family);
    }
  }
  const sorted = [...surnames].sort();
  const affiliation = `(${affiliations.join(" OR ")})`;
  const out: string[] = [];
  for (let i = 0; i < sorted.length; i += SURNAMES_PER_QUERY) {
    const names = sorted.slice(i, i + SURNAMES_PER_QUERY).map((n) => `"${n}"`);
    out.push(`family-name:(${names.join(" OR ")}) AND ${affiliation}`);
  }
  return out;
}

/** Strips diacritics ("José Muñoz" → "Jose Munoz") so `nameTokens` (which maps every
 *  non-[a-z0-9] to a space) sees whole tokens. Applied to every name on both sides. */
export const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "");

/** Name strings to try for a record, diacritic-folded: credit-name, "given family" (or
 *  given-names alone when family-names is empty and it holds ≥2 tokens — the whole
 *  name in one field), each other-name. Pure. */
export function candidateNames(r: ExpandedResult): string[] {
  const names: string[] = [];
  if (r["credit-name"]?.trim()) names.push(r["credit-name"].trim());
  const given = r["given-names"]?.trim();
  const family = r["family-names"]?.trim();
  if (given && family) names.push(`${given} ${family}`);
  else if (given && given.split(/\s+/).length >= 2) names.push(given);
  for (const n of r["other-name"] ?? []) if (n?.trim()) names.push(n.trim());
  return names.map(fold);
}

/** The full given-name tokens of a name (everything before the surname, ≥2 letters,
 *  hyphens dropped) plus their concatenation, so "Xiao-Wei Wang", "Xiao Wei Wang" and
 *  "Xiaowei Wang" all carry `xiaowei`. Initials carry nothing: "J A Smith" → {}. Pure. */
export function givenNameKeys(name: string): Set<string> {
  const tokens = [...nameTokens(fold(name))];
  // `nameTokens` is a set, so "Abdulraouf Abdulraouf" (given name = surname) is one
  // token; the repeated word is the given name too, not a bare surname.
  const repeated = tokens.length === 1 && /[a-z0-9]\s+[a-z0-9]/i.test(fold(name).split(",")[0]);
  const given = (repeated ? tokens : tokens.slice(0, -1)).map((t) => t.replace(/-/g, ""));
  const keys = new Set(given.filter((t) => t.length >= 2));
  // Glue "Xiao Wei" → "xiaowei"; never glue bare initials ("J A" is not a given name "ja").
  if (keys.size > 0 && given.length > 1) keys.add(given.join(""));
  return keys;
}

/** A FULL given name (not just an initial) shared between one of the record's names and
 *  the scholar's fullName or preferredName. `namesMatch` alone lets "J Smith" match
 *  "Mary J Smith" through the middle initial, which is how a same-surname co-author
 *  inherits a departed owner's iD; the works tier requires this on top. Pure. */
export function givenNamesAgree(recordNames: string[], scholar: NamedScholar): boolean {
  const mine = new Set<string>();
  for (const n of [scholar.fullName, scholar.preferredName]) for (const k of givenNameKeys(n)) mine.add(k);
  if (mine.size === 0) return false;
  return recordNames.some((n) => [...givenNameKeys(n)].some((k) => mine.has(k)));
}

export const doiKey = (doi: string) => `doi:${doi.trim().toLowerCase()}`;
export const pmidKey = (pmid: string) => `pmid:${pmid.trim()}`;

/** Every DOI (normalized, lowercased) and PMID on the works response, group- and summary-level.
 *  Container ids (`external-id-relationship` = part-of / version-of: the book or proceedings
 *  volume, not the work) are skipped; a missing relationship counts as `self`. Pure. */
export function extractWorkIds(works: WorksResponse): Set<string> {
  const ids = new Set<string>();
  const add = (xs: ExternalId[] | null | undefined) => {
    for (const x of xs ?? []) {
      const rel = x["external-id-relationship"]?.toLowerCase();
      if (rel && rel !== "self") continue;
      const type = x["external-id-type"]?.toLowerCase();
      const value = x["external-id-normalized"]?.value ?? x["external-id-value"];
      if (!value) continue;
      if (type === "doi") ids.add(doiKey(value));
      else if (type === "pmid" && /^\d+$/.test(value.trim())) ids.add(pmidKey(value));
    }
  };
  for (const g of works.group ?? []) {
    add(g["external-ids"]?.["external-id"]);
    for (const w of g["work-summary"] ?? []) add(w["external-ids"]?.["external-id"]);
  }
  return ids;
}

/** cwid → (doi:/pmid: key → the PMID of the publication that carries it). A paper
 *  contributes both its keys, and both point back at the ONE paper, so the works step
 *  counts papers rather than keys. Pure. */
export type ScholarWorkIndex = Map<string, Map<string, string>>;
export function indexScholarWorks(
  rows: Array<{ cwid: string; pmid: string; doi: string | null }>,
): ScholarWorkIndex {
  const out: ScholarWorkIndex = new Map();
  for (const r of rows) {
    if (!out.has(r.cwid)) out.set(r.cwid, new Map());
    const mine = out.get(r.cwid)!;
    mine.set(pmidKey(r.pmid), r.pmid);
    if (r.doi) mine.set(doiKey(r.doi), r.pmid);
  }
  return out;
}

/** PMIDs of the scholar's papers that share a PMID or DOI with the record's `/works`.
 *  A paper present under both its ids is one PMID, so it counts once — before this a
 *  2-paper overlap could reach MIN_SHARED_WORKS as 4 keys. Pure. */
export function sharedPapers(workIds: Set<string>, mine: Map<string, string> | undefined): Set<string> {
  const shared = new Set<string>();
  if (mine) for (const [key, pmid] of mine) if (workIds.has(key)) shared.add(pmid);
  return shared;
}
