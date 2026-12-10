/**
 * ORCID iD normalization + checksum (ISO 7064 MOD 11-2), for the Identifiers &
 * Profiles tab's write. Accepts the bare iD, the dashed iD, or an orcid.org URL;
 * returns the canonical dashed form (`0000-0002-1825-0097`, check digit may be X)
 * or null when the shape or the check digit is wrong. The check digit is what
 * turns a typo into a refusal instead of a wrong iD on file.
 */
export const ORCID_URL_PREFIX = "https://orcid.org/";

export function normalizeOrcid(input: string): string | null {
  const digits = input
    .trim()
    .replace(/^https?:\/\/(www\.)?orcid\.org\//i, "")
    .replace(/[-\s]/g, "")
    .toUpperCase();
  if (!/^\d{15}[\dX]$/.test(digits)) return null;
  let total = 0;
  for (const c of digits.slice(0, 15)) total = (total + Number(c)) * 2;
  const check = (12 - (total % 11)) % 11;
  if (digits[15] !== (check === 10 ? "X" : String(check))) return null;
  return digits.replace(/(.{4})(?=.)/g, "$1-");
}

/** One `orcid_candidate` row for an iD, minus the cwid: what a source knows. */
/** `detail`: web_page_seed, the kinds of page ("Cornell profile and lab site");
 *  authorship_byline, where the iD was seen ("on 3 publications waiting for review, …"). */
export type OrcidEvidence = { source: string; accepted: number; rejected: number; detail?: string | null };

/** The scholar's first name — what a colleague would call them in a sentence
 *  ("Confirm Olivier's ORCID iD"). From `scholar.preferredName`. */
export function firstName(preferredName: string): string {
  return preferredName.trim().split(/\s+/)[0] || preferredName;
}

/**
 * The "why we think this is yours" line for one candidate source. Second
 * person is the EDITOR: `subject` is null when the scholar is editing their own
 * profile ("your"), else the scholar's first name ("Olivier's") so an
 * administrator reads who the evidence is about. The Identifiers & Profiles
 * card and the home board's ORCID row both read from this so they can never
 * disagree.
 */
export function orcidEvidenceLine(e: OrcidEvidence, subject: string | null): string {
  const whose = subject ? `${subject}'s` : "your";
  const who = subject ?? "you";
  const pubs = (n: number) => `${n} of ${whose} accepted publications`;
  switch (e.source) {
    case "rpm_inferred":
      return e.rejected > 0
        ? `Matched on ${pubs(e.accepted)} in ReCiter, and on ${e.rejected} ${who} rejected`
        : `Matched on ${pubs(e.accepted)} in ReCiter`;
    case "rpm_admin":
      return "Entered in ReCiter Publication Manager";
    case "identity":
      return "Held in WCM Identity, which ReCiter reads";
    case "orcid_email":
      return `The ORCID registry record lists ${whose} WCM email`;
    case "orcid_works":
      return e.accepted === 1
        ? `1 work on the ORCID record matches ${whose} publications`
        : `${e.accepted} works on the ORCID record match ${whose} publications`;
    case "orcid_crossref":
      return `Publishers recorded this iD on ${e.accepted} of ${whose} papers`;
    case "orcid_doi_search":
      return `The ORCID record lists ${e.accepted} of ${whose} papers`;
    case "infoed_biosketch":
      return `Listed on ${whose} NIH biosketch in a WCM grant application`;
    case "infoed_biosketch_name":
      return `Listed on an NIH biosketch matched to ${who} by name in a WCM grant application`;
    case "orcid_name":
      return `The ORCID registry record matches ${whose} name`;
    case "web_page_seed":
      return `Recorded on ${e.accepted} papers listed on ${whose} ${e.detail ?? "web pages"}`;
    case "rpm_proposal":
      // detail: "PMID <n>", the paper whose byline carried the iD.
      return e.detail
        ? `A Publication Manager curator matched this iD to ${who} on ${e.detail}`
        : `A Publication Manager curator matched this iD to ${who}`;
    case "librarian_lookup":
      return "Added by a librarian after a look at the ORCID record";
    case "authorship_byline":
      return `Printed next to an author name ${e.detail ?? "on publications waiting for review"}`;
    default:
      return e.source;
  }
}
