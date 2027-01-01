/** ORCID public API (v3.0) response types and errors. The weekly runs' client is
 *  `etl/orcid-registry/orcid-api.ts`; the app's is `lib/edit/orcid-public-api.server.ts`. */

export type ExpandedResult = {
  "orcid-id": string;
  "given-names": string | null;
  "family-names": string | null;
  "credit-name": string | null;
  "other-name": string[] | null;
  email: string[] | null;
  "institution-name": string[] | null;
};

export type ExternalId = {
  "external-id-type": string;
  "external-id-value": string;
  "external-id-normalized": { value: string } | null;
  /** `self` = this work's own id; `part-of` / `version-of` = its container (book,
   *  proceedings volume) — not the person's work. Absent on some older records. */
  "external-id-relationship"?: string | null;
};

type ExternalIds = { "external-id": ExternalId[] | null } | null;

type Value<T> = { value: T } | null;

/** One source's copy of a work. `title` / `publication-date` / `source` / `type` /
 *  `url` / `journal-title` are read only by etl/orcid-evidence (the new-works
 *  sample and the non-publication filter); the registry reads ids. */
export type WorkSummary = {
  "external-ids": ExternalIds;
  title?: { title: Value<string> | null } | null;
  "publication-date"?: { year: Value<string> | null } | null;
  source?: { "source-name": Value<string> | null } | null;
  /** ORCID work type, e.g. `journal-article`, `preprint`, `data-set`, `other`. */
  type?: string | null;
  /** The work's own link, as the depositing source gave it. */
  url?: Value<string>;
  "journal-title"?: Value<string>;
};

export type WorksResponse = {
  "last-modified-date": { value: number } | null;
  group: Array<{
    "external-ids": ExternalIds;
    "work-summary": WorkSummary[] | null;
  }> | null;
};

/** An employment / education summary's organization. */
export type AffiliationOrg = {
  name: string | null;
  "disambiguated-organization": {
    "disambiguated-organization-identifier": string | null;
    "disambiguation-source": string | null;
  } | null;
};

/** An ORCID fuzzy date; only the year is read. */
export type OrcidDate = { year: Value<string> | null } | null;

/** Who wrote an entry: a client (`source-client-id`, an organization or a site) or
 *  the record's holder (`source-orcid`). `assertion-origin-*`: on whose behalf. */
export type AffiliationSource = {
  "source-client-id"?: { path?: string | null } | null;
  "source-name"?: Value<string> | null;
  "assertion-origin-orcid"?: { path?: string | null } | null;
  "assertion-origin-name"?: Value<string> | null;
};

type AffiliationGroups = {
  "affiliation-group": Array<{
    summaries: Array<
      Record<
        string,
        {
          organization: AffiliationOrg | null;
          /** Plain strings on the summary (not `{ value }`), null when unset. */
          "role-title"?: string | null;
          "department-name"?: string | null;
          "start-date"?: OrcidDate;
          "end-date"?: OrcidDate;
          "created-date"?: Value<number> | null;
          source?: AffiliationSource | null;
        } | null
      >
    > | null;
  }> | null;
} | null;

/** The parts of `/v3.0/{orcid}/record` etl/orcid-evidence reads. Only PUBLIC
 *  fields are ever returned, so an absent block is "not public", not "none". */
export type RecordResponse = {
  history?: { "last-modified-date": Value<number> | null } | null;
  person: {
    name: {
      "given-names": Value<string> | null;
      "family-name": Value<string> | null;
      "credit-name": Value<string> | null;
    } | null;
    "other-names": { "other-name": Array<{ content: string | null }> | null } | null;
    emails: { email: Array<{ email: string | null; verified?: boolean | null }> | null } | null;
  } | null;
  "activities-summary": {
    "last-modified-date": Value<number> | null;
    employments: AffiliationGroups;
    educations: AffiliationGroups;
    works: WorksResponse | null;
  } | null;
};

/** A non-2xx reply after retries. `status` lets the caller tell an auth/blocking
 *  failure (401/403 — every further call will fail too) from a per-record one
 *  (404 unknown iD, 409 deactivated or locked record). */
export class OrcidHttpError extends Error {
  constructor(
    public readonly status: number,
    url: string,
  ) {
    super(`ORCID HTTP ${status} for ${url}`);
    this.name = "OrcidHttpError";
  }
}

/** A deprecated (merged) record. ORCID answers 3xx and names the primary iD in
 *  the body ("This account is deprecated. Please refer to account: …"). Before
 *  this, `fetch` followed the redirect and the deprecated iD was scored with its
 *  primary record's emails, affiliations and works. `primary` is null when the
 *  response names no other iD. */
export class OrcidDeprecatedError extends OrcidHttpError {
  constructor(
    status: number,
    url: string,
    public readonly deprecated: string | null,
    public readonly primary: string | null,
  ) {
    super(status, url);
    this.name = "OrcidDeprecatedError";
  }
}

const ORCID_ID = /\d{4}-\d{4}-\d{4}-\d{3}[\dX]/g;

/** The first iD in the redirect's Location or body that is not the requested one. Pure. */
export function primaryFromRedirect(
  url: string,
  location: string | null,
  body: string,
): { deprecated: string | null; primary: string | null } {
  const deprecated = url.match(ORCID_ID)?.[0] ?? null;
  const ids = [...(location ?? "").matchAll(ORCID_ID), ...body.matchAll(ORCID_ID)].map((m) => m[0]);
  return { deprecated, primary: ids.find((i) => i !== deprecated) ?? null };
}
