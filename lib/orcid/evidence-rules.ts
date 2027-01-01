/**
 * The evidence run's pure scoring rules: what one `/record` says, the name,
 * email and institution rules, and the band. No I/O and no import that builds a
 * client, so the app's ORCID look-up (`lib/edit/orcid-lookup-search.server.ts`)
 * scores with the same functions the weekly run does. `./index` re-exports
 * every name here; its header documents the rules.
 */
import { nameTokens } from "@/lib/names/name-tokens";
import {
  candidateNames,
  extractWorkIds,
  fold,
  givenNamesAgree,
  INSTITUTIONS,
  WCM_FORMER_NAMES,
} from "@/lib/orcid/registry-rules";
import type { AffiliationSource, RecordResponse } from "@/lib/orcid/api-types";
import type {
  OrcidInstitutionPair,
  OrcidRecordAffiliations,
  OrcidSurnameRule,
  ReciterWorkStatus,
} from "@/lib/edit/orcid-queue";

import type { OrcidAffiliation } from "@/lib/orcid/institution-match";
import { filterPublicationWorks } from "@/lib/orcid/work-filter";

/** Accepted byline papers that make a match Strong on their own. */
export const MIN_BYLINE_STRONG = 2;

export const MIN_SHARED = 3;

/** The parent university's name and mail domain. The WCM values come from
 *  `INSTITUTIONS`; "Cornell" also covers its `orgPhrase` ("Weill Cornell"). */
const CORNELL_ORG_PHRASE = "Cornell";
/** Cornell University's ROR id: an entry tied to it is Cornell whatever its name says. */
const CORNELL_ROR = "https://ror.org/05bnh6r87";
/** Cornell colleges and schools whose own name is distinctive and may be written
 *  without "Cornell". Generic names ("College of Engineering", "Law School") are
 *  left out: every university has one, so those match by `CORNELL_ROR` only. */
const CORNELL_UNIT_PHRASES = [
  "Johnson College of Business",
  "Johnson Graduate School of Management",
  "Dyson School of Applied Economics",
  "Nolan School of Hotel Administration",
  "ILR School",
  "School of Industrial and Labor Relations",
  "Brooks School of Public Policy",
];
const CORNELL_EMAIL_DOMAIN = "cornell.edu";

export const BANDS = ["email_verified", "strong", "shared_only", "moderate", "weak"] as const;
export type Band = (typeof BANDS)[number];

export type BandInput = {
  emailVerified: boolean;
  instMatch: boolean;
  /** v2: an ORCID affiliation matches the scholar's own history. Absent = false. */
  historyMatch?: boolean;
  shared: number;
  competitor: boolean;
  nameAgrees: boolean;
  /** Accepted papers that print the iD on the scholar's byline (`bylineBandPapers`:
   *  0 when contested). Absent = 0. */
  byline?: number;
  /** The name-only cap is in force for the pair: its only candidate source is
   *  the ORCID name search, and no title-and-department match exempts it
   *  (`feedbackTerms`). Absent = false. */
  nameOnly?: boolean;
  /** ReCiter rejected a paper that carries the iD for this person
   *  (`feedbackTerms`). Absent = false. */
  rpmContested?: boolean;
};

/** The queue band, first match wins. The institutional condition is
 *  `instMatch OR historyMatch` (v2, decided 2026-10-25), in Strong and in
 *  Moderate's two-of-three alike. Byline papers need the name to agree and no
 *  competitor: two or more are Strong on their own, one is Moderate. A
 *  name-only pair (`nameOnly`) with fewer than `MIN_SHARED` shared papers, no
 *  byline paper and no verified email is Weak. A pair ReCiter contests
 *  (`rpmContested`) is never Strong or Shared papers only. Pure. */
export function bandOf(e: BandInput): Band {
  const papers = e.shared >= MIN_SHARED;
  const inst = e.instMatch || e.historyMatch === true;
  if (e.emailVerified && !e.competitor) return "email_verified";
  if (e.nameOnly === true && !e.emailVerified && !papers && (e.byline ?? 0) === 0) return "weak";
  const clean = e.rpmContested !== true;
  const byline = !e.competitor && e.nameAgrees ? (e.byline ?? 0) : 0;
  if (clean && inst && papers && !e.competitor && e.nameAgrees) return "strong";
  if (clean && byline >= MIN_BYLINE_STRONG) return "strong";
  if (clean && papers && !e.competitor && e.nameAgrees) return "shared_only";
  if ([inst, papers, !e.competitor].filter(Boolean).length >= 2) return "moderate";
  return byline >= 1 ? "moderate" : "weak";
}

export type NewWork = {
  title: string | null;
  year: number | null;
  doi: string | null;
  pmid: string | null;
  source: string | null;
  /** The ORCID work's own link (the depositing source's `url`), for the preview's
   *  link when the work has neither PMID nor DOI. */
  url: string | null;
  /** v2.1: its ReCiter status for the scholar; null = ReCiter not read. */
  status: ReciterWorkStatus | null;
};

export type WorkFact = Omit<NewWork, "status"> & {
  ids: Set<string>;
  type: string | null;
  /** v2.1: how the PMID was found when the record had none. */
  resolvedBy?: "doi" | "title";
  /** v2.1: a DOI-only work none of whose DOIs the PubMed lookup answered (an
   *  NCBI outage, a failed batch): its status is unknown, not `not_in_pubmed`. */
  pubmedUnknown?: true;
};

/** What one `/record` says, normalized once per iD. */
export type RecordFacts = {
  /** credit-name, "given family", other names — `candidateNames`, folded. */
  names: string[];
  given: string | null;
  family: string | null;
  /** v2: the record's own spelling, for the names-side-by-side display. */
  credit?: string | null;
  otherNames?: string[];
  emails: Array<{ email: string; verified: boolean }>;
  orgs: OrcidAffiliation[];
  /** Every PUBLICATION's doi:/pmid: keys (`extractWorkIds`, after the filter). */
  workIds: Set<string>;
  /** One per work group, publications only (`filterPublicationWorks`). */
  works: WorkFact[];
  /** Works the filter dropped or collapsed. */
  worksDropped?: number;
  modifiedAt: Date | null;
};

const text = (v: { value: string } | null | undefined): string | null => v?.value?.trim() || null;

/** Who wrote an affiliation entry, when it was not the record's holder. Pure. */
function addedBy(
  source: AffiliationSource | null | undefined,
  created: { value: number } | null | undefined,
): Pick<OrcidAffiliation, "added"> {
  if (!source?.["source-client-id"] || source["assertion-origin-orcid"]) return {};
  const by = text(source["assertion-origin-name"]) ?? text(source["source-name"]);
  if (!by) return {};
  const on = created?.value ? new Date(created.value).toISOString().slice(0, 10) : null;
  return { added: { by, on } };
}

/** The most education and job entries stored for a pair; `total` is the full count. */
export const AFFILIATIONS_CAP = 40;

/** Every education and job entry on the record, as the queue card lists them;
 *  education first, so the cap only ever drops jobs. Pure. */
export function recordAffiliations(orgs: readonly OrcidAffiliation[]): OrcidRecordAffiliations {
  return {
    total: orgs.length,
    entries: [
      ...orgs.filter((o) => o.kind === "education"),
      ...orgs.filter((o) => o.kind !== "education"),
    ].slice(0, AFFILIATIONS_CAP).map((o) => ({
      name: o.name?.trim() || null,
      kind: o.kind,
      start: o.start,
      end: o.end,
      title: o.title ?? null,
      department: o.department ?? null,
      ...(o.added ? { added: o.added } : {}),
    })),
  };
}

/** The `/record` response → `RecordFacts`. Pure. */
export function recordFacts(orcid: string, rec: RecordResponse): RecordFacts {
  const name = rec.person?.name ?? null;
  const given = text(name?.["given-names"]);
  const family = text(name?.["family-name"]);
  const names = candidateNames({
    "orcid-id": orcid,
    "given-names": given,
    "family-names": family,
    "credit-name": text(name?.["credit-name"]),
    "other-name": (rec.person?.["other-names"]?.["other-name"] ?? [])
      .map((o) => o.content?.trim() ?? "")
      .filter(Boolean),
    email: null,
    "institution-name": null,
  });
  const emails = (rec.person?.emails?.email ?? [])
    .filter((e) => !!e.email?.trim())
    .map((e) => ({ email: e.email!.trim().toLowerCase(), verified: e.verified === true }));
  const acts = rec["activities-summary"];
  const orgs: RecordFacts["orgs"] = [];
  const yearOf = (d: { year: { value: string } | null } | null | undefined) => {
    const y = Number(text(d?.year));
    return Number.isInteger(y) && y > 0 ? y : null;
  };
  for (const [kind, block] of [
    ["employment", acts?.employments],
    ["education", acts?.educations],
  ] as const) {
    for (const g of block?.["affiliation-group"] ?? []) {
      for (const summary of g.summaries ?? []) {
        // Each summary is `{ "employment-summary": {...} }` or `{ "education-summary": {...} }`.
        for (const s of Object.values(summary)) {
          const org = s?.organization;
          if (!org) continue;
          const d = org["disambiguated-organization"];
          orgs.push({
            name: org.name ?? null,
            ror:
              d?.["disambiguation-source"]?.toUpperCase() === "ROR"
                ? (d["disambiguated-organization-identifier"] ?? null)
                : null,
            kind,
            start: yearOf(s["start-date"]),
            end: yearOf(s["end-date"]),
            title: s["role-title"]?.trim() || null,
            department: s["department-name"]?.trim() || null,
            ...addedBy(s.source, s["created-date"]),
          });
        }
      }
    }
  }
  const worksResp = acts?.works ?? { "last-modified-date": null, group: null };
  const all: WorkFact[] = (worksResp.group ?? []).map((g) => {
    const ids = extractWorkIds({ "last-modified-date": null, group: [g] });
    const summaries = g["work-summary"] ?? [];
    const first = summaries.find((w) => text(w.title?.title)) ?? summaries[0];
    const year = Number(text(first?.["publication-date"]?.year));
    const doi = [...ids].find((k) => k.startsWith("doi:"))?.slice(4) ?? null;
    const pmid = [...ids].find((k) => k.startsWith("pmid:"))?.slice(5) ?? null;
    // A group's copies can disagree on type; a journal-article copy wins, so a
    // paper one source typed `other` is not mistaken for a figure.
    const types = summaries.map((w) => w.type?.trim().toLowerCase()).filter(Boolean) as string[];
    return {
      ids,
      title: text(first?.title?.title),
      year: Number.isInteger(year) && year > 0 ? year : null,
      doi,
      pmid,
      source: text(first?.source?.["source-name"]),
      url: summaries.map((w) => text(w.url)).find(Boolean) ?? null,
      type: types.includes("journal-article") ? "journal-article" : (types[0] ?? null),
    };
  });
  const { kept: works } = filterPublicationWorks(all);
  const workIds = new Set<string>();
  for (const w of works) for (const k of w.ids) workIds.add(k);
  const modified =
    rec.history?.["last-modified-date"]?.value ?? acts?.["last-modified-date"]?.value ?? null;
  return {
    names,
    given,
    family,
    credit: text(name?.["credit-name"]),
    otherNames: (rec.person?.["other-names"]?.["other-name"] ?? [])
      .map((o) => o.content?.trim() ?? "")
      .filter(Boolean),
    emails,
    orgs,
    workIds,
    works,
    worksDropped: all.length - works.length,
    modifiedAt: modified ? new Date(modified) : null,
  };
}

/** The scholar's email when a VERIFIED public email on the record equals it,
 *  else null. Pure. */
export function verifiedEmailOf(
  facts: Pick<RecordFacts, "emails">,
  scholarEmail: string | null,
): string | null {
  const mine = scholarEmail?.trim().toLowerCase();
  if (!mine) return null;
  return facts.emails.some((e) => e.verified && e.email === mine) ? mine : null;
}

/** A VERIFIED public email on the record equals the scholar's email. Pure. */
export function isEmailVerified(
  facts: Pick<RecordFacts, "emails">,
  scholarEmail: string | null,
): boolean {
  return verifiedEmailOf(facts, scholarEmail) !== null;
}

type OrgFact = Pick<OrcidAffiliation, "name" | "ror"> & Partial<OrcidAffiliation>;

/** What made `inst_match`: each org that names Cornell or one of its distinctive
 *  colleges, or carries the WCM or Cornell ROR id (paired with what it matched),
 *  and the first cornell.edu email. Pure. */
export function instMatchFacts(facts: { emails: RecordFacts["emails"]; orgs: OrgFact[] }): {
  pairs: OrcidInstitutionPair[];
  email: string | null;
} {
  const phrases = [
    CORNELL_ORG_PHRASE,
    ...CORNELL_UNIT_PHRASES,
    ...INSTITUTIONS.map((i) => i.orgPhrase),
  ].map((p) => p.toLowerCase());
  const wcmPhrases = INSTITUTIONS.map((i) => i.orgPhrase.toLowerCase());
  const rors = new Set(INSTITUTIONS.map((i) => i.ror.toLowerCase()));
  const domains = [CORNELL_EMAIL_DOMAIN, ...INSTITUTIONS.map((i) => i.emailDomain)];
  const pairs: OrcidInstitutionPair[] = [];
  for (const o of facts.orgs) {
    const name = o.name?.toLowerCase() ?? "";
    const byRor = !!o.ror && rors.has(o.ror.trim().toLowerCase());
    const byCornellRor = o.ror?.trim().toLowerCase() === CORNELL_ROR;
    if (!byRor && !byCornellRor && !phrases.some((p) => name.includes(p))) continue;
    pairs.push({
      orcid: {
        name: o.name?.trim() || o.ror || "",
        kind: o.kind ?? "employment",
        start: o.start ?? null,
        end: o.end ?? null,
      },
      ours: {
        name:
          byRor || wcmPhrases.some((p) => name.includes(p))
            ? `Weill Cornell Medicine${byRor ? " (ROR)" : ""}`
            : `Cornell University${byCornellRor && !name.includes("cornell") ? " (ROR)" : ""}`,
        source: "wcm",
      },
    });
  }
  const email =
    facts.emails.find((e) =>
      domains.some((d) => e.email.endsWith(`@${d}`) || e.email.endsWith(`.${d}`)),
    )?.email ?? null;
  return { pairs, email };
}

/** A Cornell-named org that is Weill Cornell under any of its names: "Weill
 *  Cornell", the ROR id, or a name with "Weill" in it ("Joan and Sanford I Weill
 *  Medical College of Cornell University", "Weill-Cornell Graduate School") or a
 *  former name ("Cornell University Medical College"). Plain Cornell University,
 *  Cornell Tech or the Johnson school are not. Pure. */
export function isWeillCornellOrg(name: string | null | undefined, matchedAs: string): boolean {
  const n = (name ?? "").toLowerCase();
  return (
    matchedAs.startsWith("Weill Cornell") ||
    n.includes("weill") ||
    WCM_FORMER_NAMES.some((f) => n.includes(f.toLowerCase()))
  );
}

/** An employment/education org names Cornell or carries the WCM ROR id, or a
 *  public email is on cornell.edu (verified or not). Pure. */
export function isInstMatch(facts: { emails: RecordFacts["emails"]; orgs: OrgFact[] }): boolean {
  const f = instMatchFacts(facts);
  return f.pairs.length > 0 || f.email !== null;
}

/** A name's surname tokens: everything after the first (given) token, folded,
 *  each hyphenated token also split ("garcia-vao" → garcia-vao, garcia, vao). Pure. */
export function surnameTokens(name: string, { skipGiven }: { skipGiven: boolean }): string[] {
  const tokens = [...nameTokens(fold(name))];
  const rest = skipGiven && tokens.length > 1 ? tokens.slice(1) : tokens;
  return rest.flatMap((t) => (t.includes("-") ? [t, ...t.split("-").filter(Boolean)] : [t]));
}

/** The record's family name; when `family-name` is empty and `given-names` holds
 *  the whole name ("Ana Prieto Fernandez"), everything after the first given
 *  token — the registry's `candidateNames` case, split and retried. Pure. */
export function recordFamilyName(facts: Pick<RecordFacts, "given" | "family">): string | null {
  if (facts.family) return facts.family;
  const parts = facts.given?.split(/\s+/) ?? [];
  return parts.length >= 2 ? parts.slice(1).join(" ") : null;
}

export type NamedScholar = { cwid: string; fullName: string; preferredName: string };

/** Each tail of a token list glued with spaces and hyphens removed:
 *  ["k", "al", "hariri"] → kalhariri, alhariri, hariri. A one-letter tail is an
 *  initial, not a surname, and is dropped; two letters stay ("Li", "Wu", "Ng"). */
const gluedTails = (tokens: string[]) =>
  tokens.map((_, i) => tokens.slice(i).join("").replace(/-/g, "")).filter((t) => t.length >= 2);

/** The record's family name and the scholar's surname agree after folding: they
 *  share a token of ≥3 letters, or are equal with spaces and hyphens removed
 *  ("Al Hariri" = "Alhariri", compared tail by tail so a middle name on either
 *  side does not get in the way). The equality rule has no ≥3 minimum, so a
 *  two-letter surname agrees with itself ("Li" = "Wei Li") but a short token
 *  inside a longer surname does not ("Li" ≠ "Wei Li Wang"). The scholar's
 *  surname is everything after the first token of fullName or preferredName —
 *  there is no surname column. Pure. */
export function surnamesAgree(recordFamily: string | null, scholar: NamedScholar): boolean {
  return surnameRule(recordFamily, scholar) !== null;
}

/** WHICH surname rule agreed, for the evidence detail (v2 item 4), or null:
 *  `same` (the whole surname, as spelled), `folded` (the whole surname once
 *  accents are folded: Jaffré/Jaffre), `compound_token` (a ≥3-letter part of a
 *  compound surname: Sanchez / Sanchez Garcia-Vao), `joined` (equal once spaces
 *  and hyphens are removed: Al Hariri / Alhariri). Same agreement as
 *  `surnamesAgree`, which reads this. Pure. */
export function surnameRule(
  recordFamily: string | null,
  scholar: NamedScholar,
): OrcidSurnameRule | null {
  if (!recordFamily) return null;
  const theirs = surnameTokens(recordFamily, { skipGiven: false });
  const theirTails = new Set(gluedTails([...nameTokens(fold(recordFamily))]));
  const words = (v: string) => v.toLowerCase().split(/\s+/).filter(Boolean);
  const endsWith = (xs: string[], ys: string[]) =>
    ys.length > 0 &&
    ys.length <= xs.length &&
    ys.every((y, k) => xs[xs.length - ys.length + k] === y);
  for (const n of [scholar.fullName, scholar.preferredName]) {
    const mine = surnameTokens(n, { skipGiven: true });
    if (theirs.some((t) => t.length >= 3 && mine.includes(t))) {
      // The whole record surname is the end of the scholar's name: as spelled, or folded.
      if (endsWith(words(n).slice(1), words(recordFamily))) return "same";
      if (endsWith(words(fold(n)).slice(1), words(fold(recordFamily)))) return "folded";
      return "compound_token";
    }
    if (gluedTails([...nameTokens(fold(n))].slice(1)).some((t) => theirTails.has(t)))
      return "joined";
  }
  return null;
}

/** A Cornell NetID starts with the initials of the person's name on file at Cornell,
 *  so it can vouch for a record under a first name we don't hold ("Luke Example",
 *  NetID ce12, "Chenhao Example" on ORCID). True when the NetID's first letter is the
 *  initial of the record's given name and its last letter an initial of the family
 *  name. Says nothing without a public family name. Pure. */
export function netidFitsRecord(
  netid: string,
  facts: Pick<RecordFacts, "given" | "family">,
): boolean {
  const letters = /^([a-z]{2,3})\d+$/i.exec(netid)?.[1]?.toLowerCase();
  if (!letters || !facts.given || !facts.family) return false;
  const initials = (v: string) => (fold(v).toLowerCase().match(/[a-z]+/g) ?? []).map((t) => t[0]);
  return (
    initials(facts.given)[0] === letters[0] && initials(facts.family).includes(letters.at(-1)!)
  );
}

/** The record's public name shares neither a given name nor the surname with
 *  the scholar: a coauthor's iD, never theirs (sfs2002 had three, 2026-10-26).
 *  A record with no public name can't be judged and stays. Pure. */
export function nameDisagrees(
  facts: Pick<RecordFacts, "names" | "given" | "family">,
  scholar: NamedScholar,
): boolean {
  if (facts.names.length === 0) return false;
  return (
    !givenNamesAgree(facts.names, scholar) && surnameRule(recordFamilyName(facts), scholar) === null
  );
}

/** Given name (`givenNamesAgree`) AND surname (`surnamesAgree`). Pure. */
export function nameAgrees(
  facts: Pick<RecordFacts, "names" | "given" | "family">,
  scholar: NamedScholar,
): boolean {
  return givenNamesAgree(facts.names, scholar) && surnamesAgree(recordFamilyName(facts), scholar);
}
