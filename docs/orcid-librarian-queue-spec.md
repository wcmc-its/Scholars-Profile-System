# ORCID librarian confirmation queue — spec

Status: approved 2026-10-23 (Paul). Source plan: `~/Dropbox/Projects/Roadmap/orcid-publication-lane-plan.md`, piece 1. Sizing: `~/Dropbox/Projects/ReCiter Research/analysis/orcid_lane_phase1/README.md`.

## Why

People do not self-confirm ORCID iDs (see #3115: "Confirmation uptake is very low"). The publication lane that imports works from a person's ORCID record needs iDs we trust, so librarians confirm them on evidence. Self-confirm and `/authenticate` (#3115) stay; this adds the librarian path and an email auto-confirm.

## Decisions (do not re-open)

- Librarians are superusers (Paul `paa2013`, `drw2004`). Gate every page and route on `isSuperuser`. No new role.
- An exact match between a scholar's institutional email and a **verified** public email on the ORCID record, with no competitor, confirms the iD automatically (method `email_verified`). Behind a flag, off by default; when off the ETL logs what it would confirm.
- Bands `strong` and `shared_only` are bulk-confirmable only after a librarian reviews a random sample of 50 from that band with zero "Not this person" decisions.
- WCM only for now. Nothing here may assume a cwid format; Cornell NetID scholars come later.

## Data model (one migration)

`scholar`:
- `orcid_confirm_method` `VARCHAR(16) NULL`: `self` | `proxy` | `librarian` | `email_verified`. (`authenticated` is reserved for #3115.) Null = iD came from WCM Identity, or none on file.
- `orcid_confirmed_by` `VARCHAR(32) NULL`: actor cwid for `self` / `proxy` / `librarian`; `"ETL"` for `email_verified`.
- `POST /api/edit/orcid` (existing) sets method `self` when the real actor is the scholar, `proxy` otherwise, and `orcid_confirmed_by` = the real actor. Remove (`orcid: null`) clears both, like `orcid_confirmed_at`.

`orcid_candidate_evidence` (new; full replace per ETL run, key `(cwid, orcid)`):
- `cwid`, `orcid`, `band` (`email_verified` | `strong` | `shared_only` | `moderate` | `weak`)
- `inst_match` bool, `email_verified` bool, `name_agrees` bool
- `shared` int (distinct papers on the record also in the scholar's publications; PMID or DOI, a paper with both counts once — reuse `extractWorkIds` / `indexScholarWorks` / `sharedPapers` from `etl/orcid-registry`)
- `competitor` bool, `competitor_cwids` JSON (string[]), `competitor_orcids` JSON (string[])
- `works_total` int, `new_works` int (works not in the scholar's publications), `new_works_sample` JSON (≤ 5 of `{title, year, doi, pmid, source}` — `source` = the ORCID work summary's source name)
- `record_modified_at` datetime null, `computed_at` datetime

`orcid_queue_sample` (new):
- `id`, `band`, `started_by`, `started_at`, `cwid`, `orcid`, `decision` (`confirmed` | `dismissed` | null), `decided_by`, `decided_at`
- One open sample per band at a time. A sample is "passed" when all its rows are decided and none is `dismissed`.

## Evidence ETL `etl/orcid-evidence`

Weekly, after `etl:orcid-registry`. `npm run etl:orcid-evidence [-- --dry-run]`. Same conventions as `etl/orcid-registry` (`withEtlRun`, anonymous ORCID client allowed, fail loud on an ORCID outage or 401/403, refuse to write an empty set, `MAX_RECORDS` smoke forces dry run).

Population: every distinct `(cwid, orcid)` in `orcid_candidate` (all sources) for an active scholar, minus pairs in `orcid_dismissal`, minus pairs where `scholar.orcid` already equals that iD.

Per iD fetch `GET https://pub.orcid.org/v3.0/{orcid}/record` once (shared across scholars). Evidence:

- `email_verified`: a public email on the record with `verified: true` equals (case-insensitive) the scholar's `email`.
- `inst_match`: any employment or education organization name contains "Weill Cornell" or "Cornell" (case-insensitive), OR its disambiguated ROR id is `https://ror.org/02r109517`, OR any public email ends in `cornell.edu`. Use the `INSTITUTIONS` constant, not a new literal, for the WCM values.
- `name_agrees`: record given name agrees with the scholar's (`givenNamesAgree`), AND surnames agree after `nameTokens` folding: the record family name's tokens and the scholar's surname tokens share at least one token of length ≥ 3, or are equal once spaces and hyphens are removed. Must pass for: "Jaffré"/"Jaffre", "Navarro-Millán"/"Navarro-Millan", "Al Hariri"/"Alhariri", "Sanchez"/"Sanchez Garcia-Vao", "Prieto"/"Prieto Fernandez". An empty family name with the full name in given names: split it and retry (the registry already handles this case; reuse it).
- `competitor` = any of:
  - another active scholar with the same `lastNameKey` holds ≥ 3 papers from this record's works that are NOT in this scholar's publications;
  - another candidate iD for this scholar has `shared` ≥ 3;
  - the same iD is a candidate for another scholar (any source) and that scholar's `shared` ≥ 3.
- `band` (first match wins):
  1. `email_verified` — `email_verified` and not `competitor`
  2. `strong` — `inst_match` and `shared` ≥ 3 and not `competitor` and `name_agrees`
  3. `shared_only` — `shared` ≥ 3 and not `competitor` and `name_agrees` (no `inst_match`)
  4. `moderate` — two or more of {`inst_match`, `shared` ≥ 3, not `competitor`}
  5. `weak` — everything else

Band logic is a pure exported function with unit tests covering each band and every name case above.

### Email auto-confirm

Same ETL, after the evidence write. Flag `ORCID_EMAIL_AUTOCONFIRM` (`on` = write; anything else = log the would-confirm count and cwids only). For each `email_verified` row where `scholar.orcid` is null: set `scholar.orcid`, `orcid_confirmed_at` = now, `orcid_confirm_method` = `email_verified`, `orcid_confirmed_by` = `"ETL"`, plus an audit row (`orcid_email_autoconfirm`). Never overwrite a non-null `scholar.orcid`. `etl:orcid-push` then carries it to Identity as for any other `scholar.orcid`.

Wire the task and its schedule in `cdk/lib/etl-stack.ts` following `orcid-registry`, the flag per env in the ETL task definition (off in every env), `scripts/release/flag-parity-allowlist.txt`, freshness policy and ETL source copy entries like the registry's, and update the cdk snapshot tests.

## Queue page `/edit/orcid-queue`

Console page (`ConsoleShell`), superuser only (`requireSuperuserGet` on GET, `isSuperuser` on every route). Add it to the admin subnav next to ORCID coverage. Follow the layout and components of an existing queue page (`/edit/titles-queue` or `/edit/grant-attribution-queue`); no new design language.

- Band tabs with counts: Email verified, Strong, Shared papers, Moderate, Weak. Default tab Strong.
- Rows exclude pairs already on file, dismissed pairs, and scholars whose `scholar.orcid` holds a different iD (those go in a separate "Conflicts" tab: on-file iD vs candidate, never bulk-confirmable).
- Row: scholar name (link to profile), title, department; iD (link to orcid.org); evidence chips (institution, verified email, name, shared N, competitor); new works N with the sample (title, year, source); competitor names/iDs when present; Confirm and Not this person buttons.
- Email verified tab shows confirmed rows too (method `email_verified`), each with Undo (= Remove: clears `scholar.orcid` and writes a dismissal).

### Sample gate and bulk confirm (Strong, Shared papers only)

- "Review a sample of 50": creates an `orcid_queue_sample` with 50 random undecided rows of the band (fewer if the band is smaller). The tab then shows the sample first.
- Each decision in the sample writes the same confirm / dismiss as a normal row and stamps the sample row.
- When the sample is passed, "Confirm remaining N" appears. One POST confirms every remaining row of the band that STILL qualifies when the server re-reads it (band unchanged, no on-file iD, no dismissal). Batch the writes; return confirmed / skipped counts. One `orcid_bulk_confirm` audit row with the count and sample id, plus per-scholar confirm audit rows.
- A dismissal in the sample locks bulk for that band and says so; "Review another sample" starts a fresh one.

### Routes

- `POST /api/edit/orcid-queue/decide` `{cwid, orcid, decision: "confirm" | "dismiss", sampleId?}`
- `POST /api/edit/orcid-queue/sample` `{band}` → creates or returns the open sample
- `POST /api/edit/orcid-queue/bulk-confirm` `{band, sampleId}` → refuses unless that sample is passed and is the band's latest

Confirm = same writes as `POST /api/edit/orcid` confirm (`scholar.orcid`, `orcid_confirmed_at`, delete the pair's dismissal) plus `orcid_confirm_method = "librarian"`, `orcid_confirmed_by` = real actor cwid (impersonation never counts as the librarian). Dismiss = an `orcid_dismissal` row. Every write in one transaction with its audit row. New audit actions `orcid_librarian_confirm`, `orcid_librarian_dismiss`, `orcid_bulk_confirm`, `orcid_email_autoconfirm`: register in `lib/edit/audit.ts` and all ENUM sites in `scripts/sql/audit-log.sql`.

Gate the page, routes and subnav link on flag `ORCID_LIBRARIAN_QUEUE` (`on` in staging, off in prod in `cdk/lib/app-stack.ts`; flag-parity allowlist).

## Deviations (deliberate, from review)

The build is stricter than the text above in these places:

- **On file is `scholar.orcid` only** (2026-10, Scholars is the ORCID authority). An iD typed into Publication Manager (`rpm_admin`) or held in WCM Identity (`identity`, written by `etl/identity`) is a candidate like any other: it is confirmed or dismissed here, and it never makes another candidate a conflict. Until then an undismissed `rpm_admin` iD counted as on file.
- **Email auto-confirm** also requires exactly one `email_verified` row for the scholar and for the iD, and that no other scholar holds the iD: two verified matches are a question for a librarian, not the ETL.
- **Bulk confirm and sampling** leave out a scholar with two qualifying rows in the band (only one iD can be theirs). Those rows stay in the tab for one-at-a-time decisions, and the bulk response counts them as skipped.
- **A competitor that cannot be ruled out counts.** When another candidate iD of the same scholar could not be fetched this run, the pair is marked competitor, so a degraded run never lifts it into a confirmable band.
- **Confirm never overrides a dismissal** (409 `dismissed`): unlike the scholar's own `/api/edit/orcid` confirm, a librarian does not undo the scholar's Remove or an earlier Not this person.
- **Samples.** A sampled confirm whose iD went on file by another route stamps the row confirmed and writes nothing else. "Start a new sample" abandons an open sample. A passed sample stops authorizing bulk once a later ETL run re-scores the band (any evidence `computed_at` after the sample started); review a new one.

## Tests

Unit tests (vitest, `--maxWorkers=4`) for: band function and name cases; evidence assembly from a fixture record; competitor rules; email auto-confirm (flag off = no write, never overwrites, dismissal respected); each route's authz (non-superuser 403, impersonation), sample lifecycle (pass, lock on dismissal, stale sample refused), bulk re-check skipping rows that changed; existing `/api/edit/orcid` sets method `self` / `proxy`.

## Out of scope

Cornell NetID scholars; mirroring iD + method to reciterdb (the publication lane's PR); `/authenticate` (#3115); any change to `etl:orcid-push` beyond what the new columns require.

## v2 (2026-10-25)

Source: `~/Dropbox/Projects/Roadmap/orcid-queue-v2-spec.md`, approved from a review of the live prod queue. This PR builds its items 1 to 8; item 9 (the Publication Manager deep link) is a later PR. Everything in v1 above still holds: the superuser gate, the View-as refusal, the sample gate, the server re-check in bulk, never confirming over a dismissal, and (until 2026-10) `rpm_admin` counting as on file.

### Data model (one migration, `20261025120000_orcid_queue_v2`)

- `orcid_candidate_evidence.history_match` `BOOLEAN NOT NULL DEFAULT false`.
- `orcid_candidate_evidence.evidence_detail` `JSON NULL`: the facts behind each chip (`OrcidEvidenceDetail` in `lib/edit/orcid-queue.ts`): both names and the surname rule that matched, every matched institution pair (ORCID side with kind and years, our side with its source: `wcm`, `education`, `appointment`, `identity`), a cornell.edu email on the record, the verified email, the shared papers (PMID, DOI, title, year, journal from our publications, first 100), the competitor detail (who, how many papers, which rule), the pair's sources, and how many works the filter dropped. NULL on rows a v1 run wrote; the page shows "the details arrive with the next weekly evidence run".
- `orcid_queue_sample.filter_key` `VARCHAR(1024) NOT NULL DEFAULT ''`: the canonical filter a sample was drawn under (`orcidQueueFilterKey`; `''` = none, so v1 samples read as unfiltered).

### Evidence ETL

- **history_match** (item 1, `etl/orcid-evidence/institution-match.ts`): an ORCID employment or education organization matches an institution in the scholar's own history: `education.institution` (ASMS degrees), `profile_appointment.organization` with category `EXTERNAL`, and ReCiter Identity `identity.institutions`, read once per run with one paged Scan of the Identity table (`etl/orcid-evidence/identity-institutions.ts`, the same table, region and task-role grant `etl/identity` uses). Names are folded, lowercased, stripped of punctuation and a leading "The", common abbreviations expanded (Univ, Ctr, Centre, St, Mt, ...) plus a short list of unambiguous acronyms (MIT, UCSF, MSKCC, ...), and "University of X" also reads as "X University" (whole names only, never as a prefix, and never for an X where the two forms are different places: Washington, Miami, Ohio, Indiana, Saint Louis, Rochester, ...). USC is not expanded (Southern California or South Carolina). Two names match when equal, or when the shorter starts the longer and what follows is an "of" / "at" clause after a complete institution name ("Albany Medical College" ↔ "Albany Medical College of Union University") or only generic words ("University of Rochester" ↔ "University of Rochester Medical Center"). The shorter must carry a distinctive word that is neither generic nor a weak descriptor (children's, state, memorial, city, cancer, royal, ...), so "Children's Hospital" or "State University" never match. A comma-separated part that is a multi-campus system's name ("State University of New York", "University of California") never matches on its own.
- **Band rule** (decision C): `inst_match OR history_match` is the institutional condition, for Strong and for Moderate's two of three, once `ORCID_HISTORY_BAND` is exactly "on" (cdk etl-stack, off in both envs). Until then the ETL writes `history_match` and `evidence_detail` but bands on `inst_match` alone, and each run logs the band moves the history term would make (`historyBandShift`), per the spec's Phasing step 2: compare band counts before switching the band rule.
- **Non-publication works** (item 3, `etl/orcid-evidence/work-filter.ts`, `filterPublicationWorks`, pure and exported for the Phase 2 harvest): drops types `image`, `data-set`, `software`, `lecture-speech`, `conference-poster`, `conference-abstract`, `website`; an `other` or untyped work titled as a figure or supplement ("Figure 3", "Table S1", "Supplementary ..."); a Figshare (`10.6084`) or Zenodo (`10.5281`) DOI unless typed `journal-article`. Collapses preprint versions: works sharing a normalized title (trailing `v1`/`v2` ignored) or a DOI up to its version suffix form a group when the group holds a preprint (type `preprint` or a preprint-server DOI). The group keeps its published works, or the highest-version preprint when none is published, and the kept work takes every id of the works it absorbed. Runs before `works_total`, `new_works`, the new-works sample and `shared` are counted. The new-works sample also stores each work's own URL.

### Queue page

- **One card per scholar** (item 5): every candidate iD, best first (band, then shared papers, then name agreement). The card's tab is `cardTabOf`: Email verified when the ETL confirmed one of their iDs, Conflicts when another iD is on file, else the best band. Tab counts are scholars. Confirm and Not this person act per iD; on a card with other open candidates, Confirm also marks them Not this person in the same request (a checkbox, on by default, turns it off).
- **Names side by side** (item 4): "Scholar" (fullName / preferredName) and "ORCID" (credit name, else given + family, with given + family and other names as "also known as"), with the result and the rule: same surname, same once accents are folded, a compound surname shares a part, or same once spaces and hyphens are removed; plus whether the full given name agrees.
- **Chips that open** (item 2): Institution (each pair), Verified email, Name, Shared N (each paper linked), Competitor (who, K papers, which rule; an unfetched iD says so), How discovered.
- **Filters** (items 6 and 7): one sticky bar, the `/edit/orcid-coverage` popover: person type, department / division, institution (`lib/edit/person-filter.ts` values and `personFilterWhere`), and how discovered (`orcid_candidate.source`: `rpm_inferred`, `rpm_admin`, `identity`, `orcid_email`, `orcid_works`, `orcid_crossref`, `orcid_doi_search`, `orcid_name`). URL params `type`, `unit`, `source`. The filter applies to the list, the counts, the sample draw and bulk confirm. A source chip on each iD, "N sources agree" when two or more found it.
- **Links** (item 8): each new work and each shared paper links to PubMed when it has a PMID, else doi.org, else the ORCID work's own URL (http/https only). The scholar name links to the profile, the iD to orcid.org.

### Routes

- `decide` takes `dismissOthers?: string[]` with `confirm` (max 20, each normalized). After the confirm, each other iD gets a dismissal and its own `orcid_librarian_dismiss` audit row (`with_confirm_of`), in the same transaction. Each must be one of the scholar's candidates in `orcid_candidate_evidence`, else 404 `other_not_in_queue` and nothing commits.
- `sample` and `bulk-confirm` take `filter?: { types, units, sources }` (sanitized: sorted, de-duplicated, units `dept:` / `div:` / `inst:` only, sources from the list above; malformed = 400). A sample stores the filter's key. Bulk confirm refuses (409 `filter_mismatch`) when the sample's filter differs from the request's, and confirms only rows inside the filter.

### Deviations (deliberate)

- **Qualifying for a sample or bulk** also requires that the scholar's best open band IS the band, besides v1's one-row-in-the-band rule. So a sampled pair always sits on its band's tab, and Strong and Shared papers samples never share a scholar. Both rules read the scholar's full candidate set, never the filtered one: a filter can narrow which pairs qualify but cannot hide a second iD.
- **One sample per band, across filters.** Drawing a sample under one filter abandons an open sample drawn under another; bulk confirm needs the band's latest sample and the same filter. The panel says when the latest sample belongs to another filter.
- **The source filter is per card for the list** (a card shows when any of its iDs was found that way, and still lists every iD) **and per pair for the sample and bulk** (the confirmed pair itself must carry the source). Sources are read live from `orcid_candidate`; `evidence_detail.sources` keeps the scoring-time snapshot.
- **Centers are not offered** in the filter: the spec names person type, department / division and institution.
- **No ROR match for history**: none of the three history sources carries a ROR id, so names are the only key.
- **Name matching is conservative**: a comma-separated name is split into institutions only when every distinctive part names an institution, so "University of California, San Francisco" never yields "University of California"; a system name never matches a campus ("University of Texas" ≠ "... at Austin"). Location suffixes ("University of Rochester, Rochester, NY") therefore miss.
- **A failed Identity Scan** logs a warning and the run goes on with education and appointments only, instead of failing the run: without that source a pair can only score lower.
- **Figure titles** are dropped when the work is typed `other` or not typed at all. A work group with any `journal-article` copy counts as a journal article.
- **Preprints group by title** only when the normalized title has at least 20 characters, so short generic titles ("Reply") never collapse; groups with no preprint are never collapsed.
- **Not built here**: item 9 and item 8's Publication Manager curate link (both PM links, the next PR).

## v2.1 (2026-10-26)

Source: `~/Dropbox/Projects/Roadmap/orcid-queue-v2-spec.md`, section "v2.1", from a review of the prod queue after #3155. Items 1 to 5. No migration: the new facts live in `new_works_sample` entries and `evidence_detail`.

### Evidence ETL

- **Supplements** (item 1, `work-filter.ts`): dropped whatever the ORCID type when the title opens "Supplementary / Supplemental <material noun> ..." (materials, data, information, files, tables, figures, methods, appendix, videos, text, notes, ...), or "(Figure|Fig.|Table|Data|Movie|Video|File|Appendix) S?<n>[a-z]? (from|for|of) ...", or "Supplementary (Figures|Tables) S<n>-S<n> from ..."; and any AACR supplement DOI, `10.1158/<ISSN>.<6+ digits>[.vN]` (an AACR article DOI has letters after the ISSN and is kept).
- **DOI to PMID** (item 2, `pubmed-resolve.ts`): every DOI of a work with no PMID goes to the PMC ID converter (`pmc.ncbi.nlm.nih.gov/tools/idconv/api/v1/articles/`, 200 per call), then what is left to PubMed ESearch `"<doi>"[aid] OR ...` (40 per call) mapped back to each DOI through ESummary `articleids`. Exact only: a DOI two PMIDs claim stays unresolved. 3 req/s, 10 with `NCBI_API_KEY` (already allowlisted as an optional key; not wired in cdk, so the deployed run is keyless until it is); 3 retries on a network error, 429 or 5xx; 20 s per request. Cached per run. Never throws: a failed batch leaves its DOIs unresolved and is counted, and three failed batches in a row stop the lookups for the run. The run logs requested / converter / [aid] / unresolved / failed batches. A resolved PMID joins the work's ids, so it can count as shared (and so move a band) like a PMID the record carried.
- **Title match** (item 3): a work with no id at all is matched to the scholar's own publications by title (HTML tags and entities removed, accents folded, lowercased, punctuation to spaces, at least 20 characters) and publication year within one. Exact normalized equality, and exactly one of the scholar's papers; a missing year on either side never matches. A match gives the work that paper's PMID, so it counts as shared and leaves the new works.
- **ReCiter status** (item 4): each scholar's assertions are read from reciterdb `person_article` (`SELECT personIdentifier, pmid, userAssertion ... WHERE personIdentifier IN (?) AND pmid IN (?)`, only the PMIDs on that scholar's candidate records, 200 scholars x 2,000 PMIDs per query) through `lib/sources/reciterdb.ts`, the client `etl:reciter` uses. `ACCEPTED` = accepted, `REJECTED` = rejected, any other row (NULL, 'NULL', PENDING) = pending; no row for a known PMID = `not_retrieved`; a DOI that did not resolve = `not_in_pubmed`; neither id = `no_ids`. An accepted PMID our publications lack is added to the scholar's work index, so it counts as shared and is excluded from new works (the 33 wrongly shown as missing). Each `new_works_sample` entry carries `status`; `evidence_detail.workStatus` holds the new works per status, `unknown`, `reciterRead`, `acceptedInReciter`, `resolvedByDoi` and `resolvedByTitle`. The run logs the totals.
- **Task family moved**: SPS does not mirror pending assertions (it keeps accepted authorships in `publication_author` and, since #3071, rejections in `reciter_rejected_pmid`), so the evidence step reads reciterdb itself. `etl:orcid-evidence` is now in `SOURCES_SCRIPTS` (`cdk/lib/etl-stack.ts`) and `OrcidEvidenceWeekly` runs on `sps-etl-sources-<env>`, which carries the reciterdb secret; same task role, so the Identity Scan grant is unchanged. Snapshots updated. Takes effect on a `cdk deploy --exclusively Sps-Etl-<env>`.

### Queue page

- **Status per work** (item 5): the preview header adds "ReCiter: N pending · N rejected · N not retrieved · N not in PubMed · N with no identifiers", plus "N accepted in ReCiter counted as shared" and, when the run could not read reciterdb, says so. Each work shows its status chip and its link: the title links to PubMed for any PMID (else doi.org, else its own https URL, unchanged); pending and rejected get "Review in Publication Manager" (`<pm>/curate/<uid>`), rejected labelled "Rejected in ReCiter: re-review"; `not_in_pubmed` gets "Add in Publication Manager" (`<pm>/curate/<uid>?add=external&doi=<doi>`, PM #1047).
- **PM base URL**: `PUBLICATION_MANAGER_URL`, wired in `cdk/lib/app-stack.ts` (both envs `https://reciter.weill.cornell.edu`), read by `publicationManagerBaseUrl()`; https only (no credentials, query or fragment), else the SPS-wide `PUBLICATION_MANAGER_URL` constant in `lib/edit/request-a-change.ts`. `pmCurateHref` URL-encodes the uid and the DOI and returns null for a non-https base. doi.org links now encode the DOI per path segment.

### Deviations (deliberate)

- **"Supplementary / Supplemental" alone does not drop a work**: it must be followed by a material noun, so "Supplemental oxygen after surgery" and "Supplemental Nutrition Assistance Program ..." stay. The item-word pattern must open the title. The title rules (not the AACR DOI rule) still spare a work whose ORCID record carries a PMID.
- **No migration**: the per-status counts are in `evidence_detail.workStatus`, not columns; the spec allowed either.
- **Status unknown**: when reciterdb cannot be read, a PMID work's status is null (no chip), counted as `unknown`, and no accepted lift happens; `not_in_pubmed` and `no_ids` do not depend on ReCiter and are still set. The run never fails on it.
- **Both envs link to production Publication Manager**: staging's scholars are prod's people, and the dev PM is not guaranteed to carry #1047.
- **Pending and rejected come from reciterdb, not DynamoDB GoldStandard**: `person_article` already holds every candidate ReCiter retrieved for the person with its assertion, which is also what separates `pending` from `not_retrieved`; GoldStandard holds only accepted and rejected PMIDs.
- **Bands can move**: a resolved PMID, a title match or a ReCiter acceptance raises `shared` like any shared paper. Compare band counts on the first v2.1 run.

## v3 PR A (2026-10-26): master–detail redesign

Plan: `Roadmap/orcid-queue-v3-redesign-plan.md` (Projects). Mockup: `Projects/Scholars-Profile-System/mockups/ORCID Queue Redesign/` v5. UI only; no schema change.

### Queue page

- The band tabs are gone. The page loads every scholar in the queue as a summary (`loadOrcidQueue`); the selected scholar's card comes from `GET /api/edit/orcid-queue/scholar?cwid=` (`loadOrcidQueueCard`), gated like the page.
- Each scholar carries a 5-step "Match evidence" meter from their best iD (`bandLevel`: Weak 1 … Email verified 5). A competitor blocks steps 3–5, drawn amber.
- Search (name, CWID, iD with or without dashes), Confidence, Decision (default Unassigned) and Possible errors (a different iD on file) run in the browser. Person type, department, institution and how discovered stay server-side (`?type=&unit=&source=`).
- Sorts: Strongest match (`candidateScore`), Clearest winner (`scholarGap`), Department then name, Name, CWID.
- One table per scholar, a column per signal. An opened row shows the competitor rule that fired (`competitorRules`: 1 same-surname scholar, 2 another plausible iD, 3 iD shared with another scholar), names, signals, and publications ORCID vs. ReCiter (`reciterTotal` = confirmed `publication_author` rows).
- The card shows the iD on file and where it came from (`OrcidOnFile.how`).

### Routes

- `decide` drops `sampleId`. "None of these" is a dismiss with the rest in `dismissOthers` and `noneOfThese: true`; each audit row carries `none_of_these: true`.
- `sample` and `bulk-confirm` are removed. The `orcid_queue_sample` table stays; nothing writes it.

### Deviations (deliberate)

- No "Only in ReCiter" list, only its count: the ETL keeps a capped sample of shared papers, so the exact set isn't known. PR B.
- No Undo of a librarian decision, no "Same person, duplicate iD", no one-iD-two-scholars compare, no "Decided by", and no queue-age sorts. Each needs the `orcid_decision` table (PR B).

## v3 PR C (2026-11-19): review throughput

UI plus two routes; no schema change. One audit ENUM value (`orcid_librarian_undo`, `scripts/sql/audit-log.sql`), applied before deploy.

- **Keyboard and flow.** C / X / N decide the open iD (Confirm, Not this person, None of these), J / K still move, Z undoes. A decision that settles the scholar moves to the next one; a dismissal that leaves iDs open stays. The decision bar is sticky at the viewport bottom.
- **Undo** (`POST /api/edit/orcid-queue/undo`, `{ items: [{ cwid, confirmed?, dismissed? }] }`, ≤ 100). Only the actor's own writes within `ORCID_UNDO_WINDOW_MS` (15 min): the confirmed iD is cleared if it is still on file as a librarian confirm by that actor, and that actor's dismissal rows are deleted. One transaction and one `orcid_librarian_undo` row per scholar; a refused item (409 `state_changed` / `undo_expired`) doesn't block the rest. Replace and the email auto-confirm Undo are not undoable here. This is the lightweight undo; the `orcid_decision` table (PR B) is still the full design.
- **Bulk review** (`POST /api/edit/orcid-queue/bulk-confirm`, `{ pairs, rule }`, ≤ 100 pairs). Replaces v1's sample gate with an adjustable rule over a fixed floor. The rule (`bulkEligible`): shared works ≥ N, works only on ORCID ≤ N, sources ≥ N (defaults 5 / 1 / 2). The floor, re-checked per pair on the server (`assertBulkConfirmable`): Strong, no competitor, name agrees, nothing on file, the scholar's only open candidate, WCM campus; the browser also leaves out any scholar with a decision on file. Each pair goes through `confirmPair` in its own transaction; its audit row carries `bulk: true` and the rule. Undo covers the batch. `etl:bulk-confirm-strong` and its stricter rule are unchanged. (2026-11-26: the rule and the floor described here are superseded by "Bulk review: the byline route and one control row" below: sources ≥ N is gone, one candidate iD and name agrees can be unchecked, and the floor has a second route.) (2026-11-24: the floor for WCM is the `etl:bulk-confirm-strong` rule; Cornell Ithaca takes Email verified pairs and Strong ones from Affiliation Manager or a faculty web page. Each refusal carries its `blocker`, and the page counts everyone in the view who doesn't match by the first check they fail.)
- **Display.** Tiers on one slate ramp; Weak splits into "Thin evidence" (nothing against it) and "Conflicting" (competitor or name differs, coral) (`weakKind`). List rows carry "{shared}/{total} shared · {n} iDs". "Only on ORCID" is coral when above 0. No works on the record reads "No works on ORCID". Institution signals group by the ORCID affiliation. "Possible errors" is labeled "Different iD on file"; the default Decision pill is hidden. List summaries carry `newWorks`.

## Byline papers (2026-11-23)

No migration: `evidence_detail.byline` (`OrcidBylineDetail`). An ORCID record can be empty (or private) and still be the scholar's: publishers print the iD on the paper. Until now the queue read only the record, so such an iD could never rate above Weak, and the papers had to be found by hand.

- **Source** (`etl/orcid-evidence/byline.ts`, read by `loadBylineRows`): reciterdb `person_article_author` rows ReCiter marks as the person (`targetAuthor` 1) with a PubMed ORCID, joined to `person_article.userAssertion`. The same evidence `pubsource_orcid_person` counts (`rpm_inferred`), kept per paper. A paper where ReCiter marks more than one entry is left out. One scan, no index on `orcid` (about 40 s, weekly, 5-minute query timeout). reciterdb unreadable, or under `BYLINE_ROW_FLOOR` rows = no `byline` key and no byline evidence: a missing row can be the one that contests an iD, so a short read could otherwise raise a band.
- **Crossref** (2026-11-24, `loadCrossrefBylineRows`): reciterdb `pubsource_article_orcid`, one row per (person, paper) slot where PubMed prints no iD and Crossref was asked; `orcid` NULL = Crossref prints none. Stale slots stay in that table, so the read starts from the live slots the collector asks for (its `SLOTS_SQL`) and takes an answer only for the same DOI and `rank`. The collector asks for active scholars only; someone who has left since, or anyone else whose accepted entry is the same (pmid, `rank`), counts as a holder of the iD printed there. A paper has one vote; `papers[].sources` says who prints the iD. Every rule below applies to Crossref rows unchanged, so PubMed and Crossref printing different iDs on one slot is a second iD: neither counts. Unreadable, under `CROSSREF_ANSWERED_FLOOR` slots answered (with or without an iD), more than `CROSSREF_DUE_SHARE` of the slots not answered, or nothing asked for `CROSSREF_MAX_AGE_HOURS` = PubMed alone that run: a missing slot can be the rejected paper that contests an iD, and rows are never deleted, so a count alone would pass after the collector stopped. Europe PMC is not read: its iDs mostly repeat the public ORCID record, which the shared papers already count.
- **Listed always**: accepted papers, newest first, capped at 100 (`total` + `uncounted` is the full count), each with its source ("in PubMed", "in Crossref", "in PubMed and Crossref"), and with title, year and journal from our publications. The card has an "iD on byline" tab (it opens first when the record has no works), a count in the candidate's row, and a sentence in the match evidence.
- **Contested** (`bylineBandPapers`): a rejected paper carries the iD on the scholar's byline; another person's accepted byline carries it, or someone else has it on file; or the scholar's accepted bylines carry a second iD. The papers are still listed, the counts say "(contested)", the tab says which of these applies, and they never move the band. Pairs a librarian ruled out do not count as claims, and a deprecated iD counts as its primary (bylines, rulings and iDs on file alike). Other institutions' cohorts (a uid with "_") are left out.
- **Band rule** (`bandOf`), only when `ORCID_BYLINE_BAND` is exactly "on" (cdk etl-stack: on in both envs since 2026-11-24): with names that agree and no competitor, two or more uncontested byline papers are Strong, one is at least Moderate. Off, each run logs the moves the term would make (`bylineBandShift`), as `ORCID_HISTORY_BAND` did. The guide's copy says the papers count; change it with the flag.
- **Crossref flag** (`ORCID_BYLINE_CROSSREF`, exactly "on"; cdk etl-stack: on in both envs since 2026-11-25): it matters only with `ORCID_BYLINE_BAND` on. Off, `total`, `rejected`, `otherHolders` and `otherIds` are PubMed's alone, so the band, "(contested)" and the counts are what they were; the papers only Crossref prints are listed, counted in `uncounted`, and the tab says they don't count; what contests the iD only in Crossref is in `uncountedContests`, shown on the tab and read by nothing else. On, all of them come from PubMed and Crossref together and both `uncounted` fields are absent. Either way each run logs the moves Crossref makes beyond PubMed's (`bylineCrossrefShift`). The guide's copy holds either way: it says the card tells when Crossref's papers don't count.
- **Bulk confirm did not widen** at first: the server floor for WCM needed ≥ 3 shared works and an institution match besides Strong, so a pair Strong by its byline papers alone was reviewed one at a time. Superseded by the byline route below. Ithaca's floor needs an Affiliation Manager or web-page source, which makes such a pair Strong on its own; byline papers do not change it.
- **Not done**: a paper accepted in ReCiter under a person's linked NetID still counts as another holder's byline, which can only keep a rating down. (The iD on file on that record no longer does: see "One person, two records".) Europe PMC bylines. OpenAlex's author clustering is not byline evidence.

## Bulk review: the byline route and one control row (2026-11-26)

No migration, no new flag. Changes Bulk review and the filter bar only; one-at-a-time decisions are as they were.

- **Two routes through the WCM floor** (`bulkRoutes`, shared by the browser rule and `bulkConfirmableMany`). A Strong WCM pair passes when either holds:
  - **ORCID record**: ≥ 3 shared works and an institution match (the `etl:bulk-confirm-strong` rule, as before).
  - **Bylines**: the iD is printed on `MIN_BYLINE_STRONG` (2) or more of the scholar's accepted papers and nothing contests it, i.e. `bulkBylinePapers(evidence_detail.byline) >= 2`. The server reads the stored `orcid_candidate_evidence.evidence_detail`, never the request. A rejected paper, another holder or a second iD makes the count 0, as it does for the band (`bylineBandPapers`). So does one seen only in Crossref while `ORCID_BYLINE_CROSSREF` is off (`uncountedContests`): the band does not read that, but an unreviewed bulk write does.
- **Locked for both routes**: Strong, nothing on file, no dismissal, no competitor (flag or lists), a ReCiter read with zero rejected works (`reciter_unread`, `reciter_rejected`), no rejected RPM pair, and an iD no other scholar holds or is a candidate for (`other_scholar`).
- **Blockers stay truthful.** A pair that fails both routes is refused with `shared` ("Fewer than 3 shared works and fewer than 2 uncontested byline papers") or, with 3 or more shared works, `institution` ("No Cornell or WCM affiliation or email on the ORCID record, and fewer than 2 uncontested byline papers").
- **The summary carries the facts** the browser needs: `OrcidQueueSummaryCandidate.instMatch` and `bylinePapers` (the uncontested count, Strong pairs only; `loadOrcidQueue` reads `evidence_detail` in one query, for the Strong pairs of the scholars it lists; the Queues menu count skips it). Both optional: a summary without `instMatch` reads as a match and the server floor decides.
- **One row of controls.** The rule sits in the filter row (`OrcidBulkRuleControls`, rendered inside `OrcidQueueFilterBar`):
  - **One candidate iD** (can be unchecked): unchecked, a WCM scholar with several candidate iDs is listed for their best one (`candidates[0]`), tagged "Best of N iDs". The request sends `rule.allowMultiple: true`; the server then accepts the pair only when it is the best of the scholar's open iDs (`compareCandidates`). Their other iDs are not dismissed: they stay in the queue and show under "Different iD on file".
  - **No competitor** and **Name agrees**: locked. `bandOf` gives Strong only when the names agree and Bulk review takes only Strong, so an opt-out could never add a row; the server floor refuses a name mismatch (`name`) whatever the request sends.
  - **Passes by**: Either (default), ORCID record, Bylines. A "Passes by" column on each row says ORCID record, Bylines or Both, by the same test as the control (a pair with fewer shared works than "Shared works at least" does not count as ORCID record), and the byline paper count sits under the shared-works count.
  - **Shared works at least N** (default 5) narrows the ORCID record route only: a pair with 2 or more byline papers passes by Bylines whatever its shared works. **Only on ORCID at most N** (default 1) applies to both routes.
  - Removed: "Found by N or more sources" (How discovered covers it) and, for WCM, "Verified email". The verified-email box shows only when the view has Cornell Ithaca scholars and applies to those rows only.
- **Rule on the wire**: `{ minShared, maxOnlyOrcid, allowMultiple?, passesBy? }`. `allowMultiple` must be a boolean and `passesBy` one of `either` / `record` / `byline` (else 400); any other key is ignored and not recorded. Nothing sent = one candidate iD required, so the floor is exactly as strict as before plus the byline route. The rule is recorded on each confirm's audit row. `minSources` is no longer read.
- **Cornell Ithaca is unchanged**: Email verified pairs and Strong ones from an `isIthacaBulkSource`, at most `ORCID_BULK_ITHACA_MAX` per batch. The flag and the routes do not apply to Ithaca rows; the name must agree there too.
- **Filters.** Bulk review always works on unassigned scholars, so its filter row shows neither Decision nor Confidence (it takes Strong only; Ithaca's Email verified pairs are split out by the verified-email box). Whatever the one-at-a-time view had selected is kept for when the librarian switches back. One at a time, the Confidence and Decision counts follow the faceting rule (`matchesQueueView`): every other browser filter applied, not the facet's own. Under Decision = Unassigned the Confidence counts sum to the "N left" figure.
- **Heading**: "Confirm Strong matches that meet the settings above"; it names Email verified only when the view has Cornell Ithaca scholars.
- **Downstream** (guide text, "After a decision"). `etl/orcid-push` (the nightly step `OrcidPush`) makes WCM Identity match Scholars every night: newly confirmed iDs, replaced iDs and ruled-out iDs (cleared when Identity still holds exactly that iD), not just that day's confirmations. A confirmed iD then shows on the person's Manage Profile page in Publication Manager the next day, and ReCiter uses it the next time it scores that person's papers, usually within a day or two.

## Queue component split into files (2026-12-03)

No behavior change. `components/edit/orcid-queue.tsx` had grown to 2,436 lines; it now holds only the `OrcidQueue` component and `postDecision`, and the rest moved unchanged into `components/edit/orcid-queue/`:

- `shared.tsx`: the class constants (`CARD`, `LINK`, `EYEBROW`, `CHIP`, `MONO`), `Kbd`, `tierTone`, `EvidenceMeter`, `isTypingTarget`, and the pure helpers over summaries and cards (`pairKey`, `openRows`, `decidedHere`, `isResolved`, `fmt`, `plural`, `dateTime`).
- `scholar-list.tsx`: `ScholarList` and its memoized row.
- `scholar-detail.tsx`: `ScholarDetail`, the iD on file, `DecisionBar`, `DecisionBlock`.
- `candidate-row.tsx`: `CandidateRow`, the competitor callout, names and signals, `groupInstitutions`.
- `publications.tsx`: `Publications`, the byline caveats, `PubItem`.

Everything `orcid-queue.tsx` exported before is still exported from it (`OrcidQueue`, `EvidenceMeter`, `isTypingTarget`, `tierTone`, `groupInstitutions`, type `UndoItem`), so importers and tests are untouched. The only edits to moved code are the `export` keywords the new file boundaries need. As before, none of these files may import `@/lib/db` or `lib/edit/orcid-queue.server.ts`: they are all in the client bundle.

## Evidence snapshot on each decision (2026-12-03)

`orcid_candidate_evidence` is full-replaced weekly and drops decided pairs, so until now the only evidence a decision left behind was `band` on its audit row. Each `orcid_librarian_confirm` and `orcid_librarian_dismiss` row now also carries `after_values.evidence`, the facts the pair was scored on when it was decided.

- **Keys**: `shared`, `worksTotal`, `newWorks`, `nameAgrees`, `competitor`, `instMatch`, `historyMatch`, `emailVerified` (the evidence row's columns), `sources` (the pair's `orcid_candidate.source` values, read live in the decision's transaction, distinct and sorted; `[]` when the nightly mirror has withdrawn the pair), and `bylinePapers` (`bulkBylinePapers` of the stored `evidence_detail.byline`). Since 2026-12-06 also `firstLook: true` when the evidence row was the look-up's first look (`evidence_detail.firstLook`) and not the weekly run's rating, on every confirm and dismiss of such a pair, from the look-up card or from To review; the key is absent for a pair the weekly run rated.
- **Left out**: `bylinePapers` when the row has no byline detail (an earlier run's row), and the whole `evidence` key when the pair has no evidence row (a dismissal allows that; `band` is then `null` as before).
- **Counts and flags only**: no paper lists, names, emails or competitor CWIDs.
- **Every path**: single confirm and dismiss, the other iDs dismissed with a decision, "None of these", a shared iD's two rows and Bulk review all write through `confirmPair` / `dismissPair` (`evidenceSnapshot` in `lib/edit/orcid-queue.server.ts`).
- **Cost**: the evidence read each decision already made now selects the scored columns and `evidence_detail`, plus one `orcid_candidate` read by primary-key prefix. A 100-pair bulk confirm adds 100 small reads; the dry run adds none.
- **Not changed**: no migration and no new audit action (`after_values` is JSON, and `computeRowHash` hashes whatever it holds). `band` stays where it was. Undo, self-service `orcid_set` and the email auto-confirm rows carry no snapshot. Rows written before this change have none.
- **Readers**: nothing displays the key. The activity feed and the profile history show only the keys named in `fields_changed` (`orcid`); the two ORCID backfill scripts read `orcid`, `dismissed`, `with_confirm_of` and `none_of_these`.

## Scoring from feedback (2026-12-03)

Three rules in `etl/orcid-evidence`, drawn from the decisions made in the queue so far. Each has its own flag, read as exactly "on", wired in `cdk/lib/etl-stack.ts` and off in both envs. With a flag off the run still writes the facts to `evidence_detail`, the card shows them, and the run logs the band moves the rule would make (`nameOnlyCapShift`, `rpmRejectedShift`, `titleSignalShift`), as the history and byline terms did before their switch. None of the rules raises a band. Bulk confirm and the server floor are unchanged.

### Rules

- **Name-only cap** (`ORCID_NAME_ONLY_CAP`): a pair whose only candidate source is `orcid_name`, with fewer than 3 shared papers, no uncontested byline paper and no verified email, is Weak. The byline count is the one `bandOf` already reads, so it is 0 while `ORCID_BYLINE_BAND` is off.
- **ReCiter-rejected contest** (`ORCID_RPM_REJECTED_CONTESTS`): when the pair's `rpm_inferred` row in `orcid_candidate` has `articles_rejected` above 0, the iD is contested. It cannot be Strong or Shared papers only and falls through to the Moderate and Weak rules, the same idea as a rejected byline paper. It gets no Ithaca-source lift to Strong either. A verified email still wins. A rejection recorded against a deprecated iD carries to the primary iD the pair moves to.
- **Title signal** (`ORCID_TITLE_SIGNAL`): the run now keeps `role-title` and `department-name` from each employment and education entry on the affiliation. For employment entries that pass the inst_match test (the name says Cornell, or the entry carries the WCM ROR id) it compares them with `scholar.primary_title` and `scholar.primary_department`, the title and department the card shows. Result: `title_dept` (title and department equal ours on one entry), `title` (the title alone), or null. Its only effect on the band: with the flag on and the names agreeing, `title_dept` exempts a pair from the name-only cap. `title` alone exempts nothing, and nothing is promoted.
- **Weill Cornell line** (`ORCID_WEILL_LINE_BAND`): the run stores `evidence_detail.weillLine` when the record lists a Weill Cornell employment or education line (`isWeillCornellOrg`: "Weill" in the name, the ROR id, or a former name; not plain Cornell University), with `dates` true when the line's start or end year is within one of an `appointment` of ours (a current appointment ends this year). With the flag on, such a pair is Strong when `dates` is true or it shares one paper, the names agree, no scholar or iD competes and ReCiter rejected none of its papers. It applies after the name-only cap, so it lifts it. A verified email stays `email_verified`. The former-people rule (`bandPeople`), for scholars.
- **Two kinds of evidence** (no flag): a pair is Strong when the names agree, no scholar or iD competes, ReCiter rejected none of its papers, and two or more of these tie the record to the scholar (`evidenceKinds`): a Cornell or WCM affiliation or email; our department or division on a Cornell employment entry, whatever the title (stored as `evidence_detail.unitMatch`); another institution from the scholar's own history; a shared paper or an uncontested accepted byline that prints the iD. A shared paper and a byline are one kind. It applies after the name-only cap, so it lifts it; a pair with one kind or none keeps its rating. The staging run of 2026-12-22 moves 870 pairs with prod's settings. Prod's decisions on them: 256 confirmed, 603 open (485 with a department or division match), 11 in conflict. Of the 11: 5 look like one person with two iDs, 3 are pairs where the iD on file looks wrong and the rule's looks right, 2 are the wrong person (one shares the name and the department), 1 is unclear. So Strong still means a person confirms it. Bulk review's own checks do not change.
- **Cornell Ithaca departments** (no flag; `ithacaUnitMatchOf`): for an Ithaca person the department part of the two-kinds rule compares words, not the whole name, because Cornell's directory and ORCID spell a unit differently ("CALS Biological & Environmental Engr", "Biological and Environmental Engineering"). College and unit-type words are dropped and short forms spelled out; one side's remaining words must all be in the other's, and at least one must be distinctive ("Engineering" or "Library" alone is not). It reads education entries as well as jobs, not Weill Cornell ones, and compares with `scholar.primary_department` and every department in reciterdb `identity_cornell.all_departments` (unreadable = the first alone). The entry is stored as `evidence_detail.unitEntry` and the card names both spellings. When one iD's department fits two open Ithaca people, it counts for neither. Prod, 2026-12-24, pairs with a department on both sides: 219 of 527 open pairs below Strong match, 297 of 447 confirmed, 45 of 2,251 random people in the same kind of role. Of 85 known-wrong pairs, 15 match, mostly one person holding a CWID and a NetID. A WCM scholar keeps the exact comparison.
- **Unique name** (`ORCID_UNIQUE_NAME_BAND`): for each pair with a Weill Cornell line, agreeing names, no competitor and no ReCiter rejection that is not already Strong, the run asks ORCID how many records carry the scholar's own first and last name (`nameCount`, one expanded search; asked only when the record's given and family names carry them, so a middle name on the record cannot make a common name look unique) and stores it as `evidence_detail.nameCount`. With the flag on, a count of 1 (no other ORCID record has the name) makes the pair Strong, with no dates or shared paper. The cutoff is 1 because it is the only one with a plain meaning; wider cutoffs were not validated. A failed look-up stores no count and lifts nothing.
- **Unique name, own-campus line** (`ORCID_UNIQUE_NAME_OWN_CAMPUS`): the unique-name rule asks for a line on the scholar's own campus (`campusLine`) instead of a Weill Cornell line for everyone. A WCM scholar still needs a Weill Cornell line. A Cornell Ithaca scholar needs a Cornell line that is not Weill Cornell (Cornell University, Cornell Tech, the Johnson school) or a public @cornell.edu email; a Weill Cornell line alone no longer counts for them, because an Ithaca person is rarely listed under Weill Cornell. Every other condition is the same. No effect unless the unique-name rule is on. The run counts names for these pairs and logs the moves the flag would make, on or off.
- **Degrees** (no flag; `etl/orcid-evidence/degree-match.ts`): the run compares the record's education entries with the degrees we hold, those from outside Cornell only, and stores `evidence_detail.degrees`. `match`: same school, same level (bachelor's, master's, M.D. or equivalent, Ph.D.), years within one. A pair with a match is Strong when the names agree, no scholar or iD competes, ReCiter rejected none of its papers and there is no `conflict`; it applies after the name-only cap, so it lifts it. `conflict`: both sides list an M.D. (or both a Ph.D.), no school agrees, and all the years are known and more than two apart. A conflict never lowers a rating, because some right records list a residency as a degree; the card names both degrees, and Confirm asks for a second click, as for a different first name. Bulk review does not read it, nor does the look-up's first look. Cornell Ithaca scholars have no degrees on file. A school's country in parentheses, as our degrees carry it, is ignored when the names are compared (`ownInstitutionsMatch`).
- **What counts as a Cornell line** (`inst_match`, no flag): an organization whose name contains "Cornell", one of a short list of distinctive Cornell college names written without it (SC Johnson College of Business, Johnson Graduate School of Management, Dyson School of Applied Economics, Nolan School of Hotel Administration, ILR School, Brooks School of Public Policy), or one that carries Cornell University's ROR id. Generic college names ("College of Engineering", "Law School") match by the ROR id only.

### Title comparison

`etl/orcid-evidence/title-match.ts`. Both sides are normalized (accents folded, lowercased, "&" read as "and", punctuation to spaces, whitespace collapsed) and compared for exact equality. Nothing fuzzy: "Professor" is not "Professor of Medicine", and "Department of Medicine" is not "Medicine". Two empty values never match. A department match without a title match is nothing.

### evidence_detail

Three new keys, all optional in `OrcidEvidenceDetail` because rows from earlier runs lack them:

- `nameOnly`: the pair's only source is `orcid_name`.
- `rpmRejected`: the `rpm_inferred` row's `articles_rejected`, 0 when there is none.
- `titles`: `{ orcid: { title, department, organization }, ours: { title, department }, result }` for the best Cornell employment entry (a `title_dept` entry, else a `title` one, else the first with a title). Absent when no such entry carries a title or department. `result` is the comparison alone; the names-agree condition is applied where the band is computed.

### Queue page

In the opened candidate's Name and Signals card (`components/edit/orcid-queue/candidate-row.tsx`):

- A "Title on ORCID" signal, shown only when the compared entry has a title: the verdict ("Title and department match", "Title matches", "No match"), then the ORCID title and department and ours on two lines. When the titles match but the names differ it adds "Not counted: the names differ."
- "Found by name search only", in amber, when `nameOnly` and the band is Weak or Moderate.
- "ReCiter rejected N papers that carry this iD for this person", in amber, when `rpmRejected` is above 0. N links to the scholar's Publication Manager page when its URL is configured.

### Deviations (deliberate)

- The title signal's logged moves are computed with the name-only cap on for both sides, since without the cap the signal moves nothing.
- `historyBandShift`, `bylineBandShift` and `bylineCrossrefShift` take the new flags, so their logged moves stay exact once a new rule is on.

## Kept registry records and alumni matches (2026-12-03)

One migration (`20261203130000_orcid_registry_records`), one ETL flag. Nothing in the queue reads any of this yet; the queue's alumni rows are a later PR.

- **Flag**: `ORCID_REGISTRY_KEEP`, exactly "on" (cdk etl-stack: on in staging, off in prod). Off, `etl:orcid-registry` reads and writes exactly what it did before. A dry run logs the counts and writes nothing.
- **`orcid_registry_record`**: one row per iD the weekly sweep returns, whether or not it matched a scholar. Names, other names and institution names as expanded-search returns them, `has_public_email` (the address is not stored), `first_seen_at`, `last_seen_at`. Upsert only. A record that stops naming the institution keeps its row and `last_seen_at` stops moving.
- **`person_orcid_candidate`**: suggestions for people with no active scholar row, whom `orcid_candidate` (FK to `scholar`) cannot hold. Key (`cwid`, `orcid`); `person_kind`, `source` (`registry_name`), `given_agrees` (`full` / `initial`), `mentor_copubs`, `computed_at`. Full replace per run for the source. An empty set is not written over rows from an earlier run (the run fails instead, as the sweep's own mirror does). Since December 2026 the people matched also include everyone whose `wcm_appointment` rows have all ended; a name that fits several people goes to `person_orcid_tie`, and `etl:orcid-evidence` rates every pair into `person_orcid_evidence` and settles the ties (`etl/orcid-evidence/former.ts`).
- **Which records** (`recordsWithoutLiveScholar`): those the sweep tied to no live scholar row, by email or by name, and that no live scholar has on file. Live = not soft-deleted.
- **Who they are matched to** (`buildAlumni`): CWIDs with no live scholar row in `phd_mentor_relationship` and `student_phd_program` (`phd_alumnus`), `postdoc_mentor_relationship` (`postdoc_alumnus`) and `aoc_mentee` (`md_alumnus`). Someone in several tables takes the first of those kinds. A row with no surname cannot be matched and is counted in the log.
- **The rule** (`matchPeople`): the sweep's own name match, unchanged (`fold`, `lastNameKey`, `namesMatch`). A pair is kept only when the record fits exactly one alumnus. A record that fits several is dropped and counted. A record that fits no alumnus is tried the same way against soft-deleted WCM scholar rows (`former_scholar`). `given_agrees` is `full` when `givenNamesAgree` holds, otherwise `initial` (an initial, or a short form such as Ben / Benjamin).
- **`mentor_copubs`**: the person's largest `mentee_copublication.copub_count` with any one mentor; 0 when none. No works are fetched from ORCID for these records.
- **`student_phd_program.first_name` / `last_name`**: `etl:ed:student-programs` now reads each student's name from their `ou=people` entry (`fetchPersonNamesByCwid`), because the student role record has none. Null when `ou=people` no longer lists the CWID. When the lookup fails the import still completes and each CWID keeps the name already stored. The names are filled only by a hand-run of `npm run etl:ed:student-programs`: it is in no scheduled state machine, so the columns stay null in an environment until someone runs it there. The name fill is not behind `ORCID_REGISTRY_KEEP`.
- **Never**: writes `scholar.orcid` or `orcid_candidate`, stores an email address, deletes a registry record.
- **Not done**: the queue's alumni rows and a place to store a confirmed alumni iD; evidence from the record's affiliations, years or works; the iDs printed on publications waiting for review; a directory lookup by name for alumni who are in none of the four tables.

## Confirmed view: rechecking iDs on file (2026-12-03)

A third mode in the queue, "Confirmed", lists the iDs already on file so the weak ones can be rechecked. Two flags, each read as exactly "on": the app flag `ORCID_CONFIRMED_VIEW` (`cdk/lib/app-stack.ts`) shows the mode and opens its routes, and the ETL flag `ORCID_EVIDENCE_ON_FILE` (`cdk/lib/etl-stack.ts`) makes the weekly evidence run score the iD on file. Both are on in staging and off in prod. With the ETL flag off the mode still works; every iD reads "Not scored yet".

### Scoring the iD on file

`etl/orcid-evidence` skipped any pair already on file. With the flag on it scores that pair with the same facts and band rules as a candidate and writes the row with `on_file = 1`.

- An on-file iD that no `orcid_candidate` row names is fetched and scored too (`onFileOnlyPairs`). It is scored against its rivals but is not counted as a rival to them, so every candidate row comes out exactly as it does with the flag off.
- A deprecated on-file iD is not scored.
- The run's logs, band counts, `pair_seen` rows and the email auto-confirm read candidate rows only.
- `changed_at` is set when a row is new or when the facts a recheck reads have moved (`recheckSignature`: band, competitor, name agreement, name-only, ReCiter-rejected count, byline contest). It is written only with the flag on.

### on_file rows are never open candidates

A row can outlive the iD it was scored for (the iD is removed mid-week), so readers do not compare against `scholar.orcid`; they filter on the column. `OPEN_EVIDENCE = { onFile: false }` in `lib/edit/orcid-queue.server.ts` is on every list read: `loadQueueState`, `dismissOthers`, both reads in `bulkConfirmableMany`, `bulkPairFacts`, the Strong read in `loadOrcidQueue`, and the card's detail read. The single-row reads in `confirmPair` and `decideSharedId` treat an on-file row as absent. `etl/bulk-confirm-strong/sql/orcid.sql` filters `on_file = 0` in both places it reads the table. `dismissPair` reads the band for its audit row only and is unfiltered. The coverage page and the campaign read `orcid_candidate`, not this table.

### Recheck state

`scholar.orcid_rechecked_at` and `orcid_rechecked_by`. A recheck vouches for one iD, so every writer of `scholar.orcid` clears both: `confirmPair`, the dismiss undo and `undoLibrarianDecision` (`RECHECK_CLEARED`), `/api/edit/orcid` and the ORCID sign-in callback, the ETL's email auto-confirm, and `etl/identity/demote-legacy`.

An iD counts as rechecked when the stamp is not older than its confirmation and no `changed_at` (its own row's, or that of another person's Strong row for the same iD) is later than the stamp.

### Reasons to recheck

From stored data only (`recheckReasons`, `lib/edit/orcid-confirmed.ts`):

- Contested: the row has a competitor, a contested byline, or ReCiter-rejected papers.
- Another person is an open Strong candidate for the same iD.
- The evidence is now Weak.
- Found by the ORCID name search only.
- No `orcid_candidate` row supports it any more.

"Worth rechecking" is an iD with at least one reason, not rechecked, and not confirmed by the person.

### Loaders and routes

`lib/edit/orcid-confirmed.server.ts`, scoped by the queue's `OrcidQueueScope` (a unit administrator sees their own people, counts included).

- `GET /api/edit/orcid-queue/confirmed?view=recheck|all`: the list. The default is Worth rechecking; All confirmed is fetched only when asked for. The evidence columns are read with one raw query that extracts the few JSON facts needed, so the heavy `evidence_detail` is not loaded for thousands of rows.
- `GET /api/edit/orcid-queue/confirmed/scholar?cwid=`: the card. It reuses the queue card and its evidence row, and adds how the iD was confirmed, the evidence then, the reasons with the other person named, and the recheck.
- `POST /api/edit/orcid-queue/recheck` with `{ cwid, orcid, action }`: gated like `decide` (both flags, the shared edit preamble, View as refused, the scope).

"Evidence then" comes from the confirm's audit row: its `band`, and `evidence.shared`, `nameAgrees` and `competitor` when the row kept them. Nothing is shown when the row has no band. Bulk review is told apart from a one-at-a-time confirm by the same audit row; if the audit table cannot be read, those rows read as Librarian.

### Actions

- Still correct: stamps who and when, and writes an audit row with the new action `orcid_librarian_recheck` (registered in `lib/edit/audit.ts` and both action ENUM lists in `scripts/sql/audit-log.sql`).
- Remove: takes the iD off file and writes the `removed` dismissal, through `writeScholarOrcid` (`lib/edit/orcid-write.server.ts`), which is the `/api/edit/orcid` transaction moved into a shared function. It audits as `orcid_set` with `recheck_remove: true`.
- Both are refused with 409 `confirmed_by_person` when the iD was confirmed by the person (on their profile, by a proxy, or by signing in to ORCID). The card says why and shows no controls.

### Page

`components/edit/orcid-queue/confirmed.tsx`. Left list and right detail, as in One at a time.

- Filters: search by name, CWID or iD; Worth rechecking or All confirmed; How confirmed; Evidence now; Rechecked. A line of counts by how each iD was confirmed, each of which opens that filter over All confirmed.
- Sort: Weakest evidence first (default), Recently confirmed, Department then name, Name.
- Keys: C for Still correct, X for Remove (asked twice, Esc cancels), J and K to move.
- A unit administrator gets One at a time and Confirmed, without Bulk review.

### Left out (deliberate)

- Belongs to the other person, and Replace. `dismissPair` refuses an iD on file unless it was an email auto-confirm, so both need new write paths. The card links to the other person, and to this person's other open iDs, in One at a time, where Replace already exists.
- Undo. The queue's undo cannot restore a removed iD or clear a recheck stamp. Remove asks twice instead; the iD can be put back on the profile. (Built under `ORCID_COMPARE_VIEW` on 2026-12-06: "Undo on the On file tab", below. With that flag off this still holds.)
- The mockup's Person type and Unit filters, and the unit's name beside "Unit administrator". (Confirmed by was left out here and is built in "On file in line with the design", below.)

## On file in line with the design (2026-12-06)

Step 4 of the redesign. The On file tab (the Confirmed view) takes the design's layout and the compare card's pieces. No new flag: it rides on `ORCID_COMPARE_VIEW`, inside the tab `ORCID_CONFIRMED_VIEW` gates, so prod gets it together with the compare card. With `ORCID_COMPARE_VIEW` off the tab, its two routes' answers and the list's counts are as they were. No new write, decision or permission: Still correct and Remove are the only actions, and who may use them is unchanged.

### Reasons

`recheckReasons(facts, compare)` in `lib/edit/orcid-confirmed.ts`. With `compare`:

| Reason | Code | Fires when |
|---|---|---|
| Works belong to another scholar | `other_strong` | another scholar has an open Strong pair for the iD (unchanged) |
| ReCiter rejected its papers | `rejected` | `rpmRejected > 0` or `byline.rejected > 0`; split out of `contested` |
| Record is now empty | `empty` | the on-file row has `works_total = 0` |
| Found by name search only | `name_only` | unchanged |
| (no chip) | `contested` | a competitor flag, another holder on the bylines, or another iD on the person's bylines |
| (no chip) | `weak`, `no_candidate` | unchanged |

- The reasons come in that order, and a row is listed under its first.
- `empty` does not fire when the confirm's audit row says the record had no works then either, or when the on-file band is `email_verified` (the verified email holds the iD on file, not the works). It can add rows to To recheck; the split of `contested` moves nobody.
- "Had N works when confirmed" is `after_values.evidence.worksTotal` on the `orcid_librarian_confirm` audit row, read for the whole list in one query (`loadWorksThen`). It exists only on decisions made since the snapshot was added. Without it, or when the audit table cannot be read, the row says "0 works on the record now".

### List

- **Toggle**: "To recheck N" and "All on file N". Each opens its list.
- **Search box**: placeholder "Filter this list"; its label still says it filters by name, CWID or ORCID iD; Enter still runs the look-up.
- **Facets**: How confirmed, Confirmed by, Evidence now, Rechecked. Confirmed by lists "Automatic" (the ETL's verified email, a WCM Identity value, a confirm that kept no name), "The person" (their own confirm or ORCID sign-in), then each librarian, unit administrator or proxy by full name with the CWID in monospace. The names are one scholar read (`confirmers` on the list); a confirmer with no scholar row (most staff) is named from the Enterprise Directory, as on the Activity page, and is the CWID in monospace, once, only when the directory does not know them.
- **Why**: on To recheck only. "Any reason N" and one chip per reason with a chip, single-select. A chip counts and lists the rows whose first reason it is, so the chips do not overlap; rows whose first reason has no chip are under "Any reason" only.
- **Header**: "N to recheck" (or "N on file"), then "N rechecked this session", a control that narrows the list to the iDs decided here since the page loaded (Still correct or Remove). The first count goes back.
- **Group**: Reason (default), Department, or None in one of the three earlier sorts (weakest evidence first, recently confirmed, name). By reason the headings are the chips' labels with their counts, then "Other reasons", then "No reason to recheck" (All on file only).
- **Row**: the name; "Department · CWID"; the first reason as a sentence, with "+N more" for the others. "11 of 19 works are <full name>'s" names the strongest other scholar and is their `shared` for the iD. A row with no reason keeps how and when it was confirmed.

### Card

- **Header chip**: lock, "On file" and the iD in monospace, linked to its ORCID record.
- **Then and now**: two panels. Left: "When confirmed · <date>", the evidence label then, "N shared works, name agreed, no competitor." (the stored count), and who confirmed it and how. Right: "Now · scored <date>", the label now, and the reasons as one sentence. It says "N things changed" only when the audit row kept the facts of the decision; otherwise "N reasons to recheck", and the left panel is who, how and when alone. "Not scored yet", the Rechecked line and the read-only notice are kept.
- **"Who does <iD> belong to?"**: the name on the record, its works and "Open record". "On file for" beside "Also fits" (the other scholar's own `orcid_candidate_evidence` row for the iD), in the compare card's cells: CWID and publications, Name, Shared works, ReCiter rejected, iD on byline, iD on file. With several other scholars the strongest is shown and the rest are a switch. With none there is one column. Not drawn when the iD is not scored.
- **Publications**: the compare card's block (`WorksBlock`), once for each scholar in the table, rejected works listed first.
- **Decision bar**: the same two decisions, after the publications as the design has it (evidence first, then decide), and no longer pinned. Once decided, what was decided and Next are in the same place. ("Move to <the other scholar>" comes first in the bar when the card has an "Also fits" scholar: "Move to the other scholar", below.)

### The link to the other scholar

- The other scholar's name in the "Also fits" header opens them in To review, through the look-up's own way in (`openFromLookup`): it re-reads a list that is stale or cut by the URL's filter and selects that person. They always have an open pair, so To review is always where they are.
- A unit administrator gets no link and no column for a scholar outside their units, and the card never names them: the sentence reads "Someone outside your units is a strong match for this iD." (step 6, 2026-12-07). The same holds for every card a unit administrator opens: a competitor, a byline holder ("Also tied to … someone outside your units") and a ruled-out iD's other scholar carry no name or CWID in the API response, only their counts. Their list row does not name that scholar or count the works they share: it reads "Another scholar is a strong match for this iD".
- On the compare card, a competing scholar's name is the same kind of link when `ORCID_LOOKUP` is on: To review when they are in its list, else the look-up for their CWID. Outside the viewer's units it stays a name.
- On the look-up's person card, a scholar a record is also on file for or a candidate for is a link to the tab that lists them (`dest` on `OrcidFirstLookOther`). A person it is ruled out for has no tab, and no link.

### The link from the profile

The ORCID card on a scholar's `/edit` profile shows "See the evidence" beside the iD on file. It opens `/edit/orcid-queue?tab=onfile&open=<cwid>`, this tab on that person's card. The page computes it (`orcidEvidenceHref`, `app/edit/scholar/[cwid]/page.tsx`) for the viewers the card opens for: a superuser, or an administrator of a unit that holds the scholar. Nobody else gets the link, the scholar included.

The same administrator also reads the reason under the iD ("Matched on 4 of …"), as the scholar and a superuser do. The page loads only the candidate rows about the iD on file for them (`includeOrcidSuggestion: "on-file"`): a suggested iD is never sent, because it is reviewed in the queue. On the Profiles list, "Confirmed" and "Not confirmed" link to the same card for a viewer who can open the queue.

### Shared pieces

Exported from `compare-card.tsx` and used by both cards: `Row`, `Fact`, `NameFact`, `SharedOf`, `BylineFact`, `RpmRejected`, `WorksBlock`. The On file pieces are in `components/edit/orcid-queue/on-file.tsx`.

### Left out (deliberate)

- The Unit facet, the total on the tab label, and the "Stronger match" tag.
- Move to the other scholar and Replace with another iD: each is a new write. (Undo was left out here too and is built in "Undo on the On file tab", next; Move is built in "Move to the other scholar", after it. Replace is still left out.)
- Chips for the reasons the design does not draw.
- The "Also fits" column for a scholar outside a unit administrator's units.

## Undo on the On file tab (2026-12-06)

Under `ORCID_COMPARE_VIEW`, inside the tab `ORCID_CONFIRMED_VIEW` gates. With `ORCID_COMPARE_VIEW` off the tab, both routes, both audit rows and Remove's second ask are as they were. First of three steps in the plan for the tab's remaining writes; Move and the Replace link follow.

### What it undoes

The reviewer's own last decision on a person, within the existing 15 minutes (`ORCID_UNDO_WINDOW_MS`), while nothing has changed since.

- **Still correct**: the recheck stamp goes back to the one the decision replaced, who and when, or to none.
- **Remove: not this person**: the iD goes back on file exactly as it was (the iD, its confirmation method, confirmer and confirmed-at date, and the recheck stamp it had), and the `removed` dismissal that Remove wrote is deleted.

### Where the values come from

The decision's own audit row, never the browser.

- Before this change the Still correct row (`orcid_librarian_recheck`) held `before_values { orcid, method, rechecked_at }` and `after_values { orcid, method, band, still_correct }`: the earlier stamp's time but not who made it. The Remove row (`orcid_set`) held `before_values { orcid }` and `after_values { orcid: null, removed, dismissed, recheck_remove, method, band }`: the method, but not the confirmer, the confirmed-at date or the recheck stamp.
- With the flag on, Still correct also records `before_values.rechecked_by` and `after_values.decided_at`; Remove also records `before_values { method, confirmed_by, confirmed_at, rechecked_at, rechecked_by }` and `after_values.decided_at`, and stamps its dismissal's `dismissed_at` with that same time. `decided_at` is the time the stamp or the dismissal carries, to the millisecond, which is how an Undo finds the row of the decision it is undoing.
- A Still correct whose row did not keep who made the earlier stamp (made with the flag off) undoes to "not rechecked". A Remove whose row did not keep the values is refused (`undo_unavailable`): the iD is put back on the person's profile.
- The application's writer role has INSERT only on the audit table, so the route reads the actor's rows on the reader (`loadOnFileDecisions`) and the transaction on the writer matches one to the live state. When the reader does not have the row yet the answer is `undo_not_ready` and nothing is written; the offer stays, to try again.

### The write

`undoOnFileDecision` (`lib/edit/orcid-confirmed.server.ts`), one transaction on `db.write`, one `orcid_librarian_undo` audit row (`after_values.undid` is `still_correct` or `remove`, with what was put back). No new audit action.

- Still correct: one compare-and-set `UPDATE` of the two stamp columns, which matches only while the stamp on file is still this actor's from that decision.
- Remove: `writeScholarOrcid` with `restore`, the function every editor write of an iD goes through. It writes the kept method, confirmer, date and stamp where a new confirmation would write its own, deletes the dismissal for the pair as any Set does, drops an ORCID sign-in for a different iD as any Set does, and matches only while the person still has no iD on file. Its one audit row is the `orcid_librarian_undo` row. After commit the route reflects the profile (`reflectOverviewEdit`: the iD is in the profile's JSON-LD `sameAs`), as Remove does. Nothing is sent to WCM Identity at that moment: `etl:orcid-push` reads `scholar.orcid` and `orcid_dismissal` each night, so with the dismissal gone and the iD on file the next run pushes it, or finds it equal if no run came between.

### Route

The existing `POST /api/edit/orcid-queue/undo`, with a new item shape: `{ cwid, rechecked: <iD> }` or `{ cwid, removed: <iD> }`, one decision per item and none of `confirmed`, `dismissed`, `queued` beside it. The two keys are read only while `ORCID_CONFIRMED_VIEW` and `ORCID_COMPARE_VIEW` are both on; otherwise such an item is a 400 as any unknown item is. The gates are the route's own: the queue flag, the shared preamble, View as (403 `impersonation_refused`), and the scope (403 `not_in_scope` for a unit administrator and a person outside their units).

Refusals are item codes (409 in kind, carried in the 200 answer's `results` like the route's other refusals), each with nothing written:

- `not_your_decision`: this actor made no such decision on the person.
- `undo_expired`: the stamp or the dismissal is more than 15 minutes old.
- `on_file_now`: the person has an iD on file again (Undo of Remove).
- `held_by_other` / `on_linked_record`: another record holds the removed iD (`assertOrcidFree`).
- `state_changed`: someone else rechecked, removed or confirmed since; the stamp is no longer this decision's; the dismissal is no longer this actor's `removed` row; or another iD was removed for the person after it.
- `undo_unavailable`, `undo_not_ready`: above.

### Page

- The line that replaces the decision bar after a decision has an "Undo" button while the offer stands. The view moves on to the next person after a decision, so that line is then off screen: the toast that reports the decision ("Removed. …", "Marked still correct. …") carries the same Undo, for the decision it reports, until the toast is replaced or dismissed, the window ends, or the Undo is refused for good. Z undoes the last decision made on the tab, while the tab is showing and the look-up is closed. On this tab Z no longer reaches the To review toast's Undo, and on To review it undoes only To review decisions, as before.
- After an Undo the person is selected again with the decision bar back, their row loses its mark, and "N rechecked this session" follows; if that list was showing and is now empty, the full list comes back. The row never left the loaded list, so "N to recheck" and the Why chips read as before the decision.
- The offer ends after 15 minutes and on a refusal that will not change. A failed request, `write_failed` and `undo_not_ready` keep it.
- "Remove: not this person" writes on the first press, and "This can't be undone here" is gone. The bar's hint reads "J / K to move · Z to undo".

### Tests

`tests/unit/orcid-confirmed.test.tsx`: the real `recheck` and `undo` routes over the fake client (each Undo against a snapshot of the person taken before the decision, every refusal with nothing written, the audit rows with the flag on and off, both flags off), and the page (the button, Z, one press for Remove, the counts, what keeps and what ends the offer). `tests/unit/orcid-queue-page.test.tsx`: Z on the On file tab against a pending To review decision, flag on and off.

### Limits

- An Undo of Remove after the nightly push to WCM Identity has run in the same 15 minutes: Identity has lost the iD and gets it back on the next push.
- The list and the card are not read again after an Undo: they show what they showed before the decision, which is what the Undo put back.
- One offer per person. Deciding the same person again after an Undo starts a new one.

## Move to the other scholar (2026-12-06)

Under `ORCID_COMPARE_VIEW`, inside the tab `ORCID_CONFIRMED_VIEW` gates. Second of the three steps in the plan for the tab's remaining writes. With `ORCID_COMPARE_VIEW` off there is no button, and the request shapes below are a 400 like any unknown one.

### What it does

"Move to <the other scholar's full name>" takes the iD off the person it is on file for and puts it on file for another scholar who is a strong match for it. It is the two writes the queue already has, in one transaction on `db.write`:

- the On file tab's Remove for this person (`removeOnFile`, so `writeScholarOrcid`): the iD and its confirmation come off file, and the pair gets the `removed` dismissal;
- then the queue's Confirm of that iD for the other scholar (`confirmPair`): made by the actor now, method `librarian`, or `unit_admin` for a unit administrator, exactly as a To review Confirm records it.

`moveOnFile` (`lib/edit/orcid-confirmed.server.ts`) calls the two and repeats nothing of either, so every check of each applies. When the Confirm is refused the Remove has already run inside the transaction; the refusal throws and the transaction takes the Remove back, so nothing is written.

### Who the destination may be

The request names the destination (`to`), so the server checks it for itself and does not take the browser's word:

- in scope: a superuser, or a unit administrator whose units cover that scholar (`queueWriteAccess`, the same check made for the person the iD is on file for). 403 `other_not_in_scope`.
- a live scholar in the queue's population (`inQueuePopulation`) with an open evidence row for this iD in band Strong or Email verified, read on the writer inside the transaction. That is what makes someone an "Also fits" scholar on the card (`loadOtherStrong`). Anyone else, whatever the CWID, is 404 `other_not_claimant`: someone with no pair for the iD, a weaker pair, a scored on-file row, someone who has left, a staff CWID.
- not this person's own Cornell record (`linkedNetids`): their iD is kept on the CWID. 409 `other_linked_record`, before the Remove. A Move the other way, from the Cornell record to the CWID, is allowed. A To review Confirm for that record is refused with `on_linked_record` because the WCM row holds the iD; inside a Move the Remove has already cleared the holder by the time the Confirm checks, so the Move makes the check itself.
- `confirmPair` then also requires the pair not to be ruled out for them and no iD on file for them.

So the destination is always someone the card could have shown this viewer, and the Confirm is one To review would have allowed.

### Refusals

Each with nothing written.

- 409 `other_on_file`: the other scholar already has an iD on file, this one or another. Move is never a Replace: the reviewer opens that scholar and decides there.
- 409 `confirmed_by_person`: the iD on this person was confirmed by the person, by a proxy or by ORCID sign-in. The same check Remove makes, in the same function. The card has no decision bar for such an iD, so no button.
- 409 `other_dismissed`: the iD is ruled out for the other scholar.
- 409 `other_linked_record`: the other scholar is this same person's Cornell record. The iD stays on the CWID.
- 409 `held_by_other` / `on_linked_record`: a third record holds the iD (`assertOrcidFree`).
- 403 `impersonation_refused` under View as; 403 `not_in_scope` / `other_not_in_scope` for a unit administrator without both people.
- 409 `state_changed`: this person no longer holds that iD, or it was confirmed by the person between the read and the write.
- 404 `other_not_claimant`, above. 400 `invalid_cwid` when `to` is missing or is the person themselves.

### Audit

No new audit action. Two rows with the same `decided_at`:

- `orcid_set` for this person, as any undoable Remove writes it (`recheck_remove`, and in `before_values` the method, confirmer, confirmed-at date and recheck stamp an Undo puts back), plus `after_values.movedTo`: the other scholar.
- `orcid_librarian_confirm` for the other scholar, as any queue confirm writes it (band, the evidence snapshot), plus `after_values.movedFrom` and `decided_at`.

A unit administrator's rows each carry the unit that gives them that person.

### Route

`POST /api/edit/orcid-queue/recheck` with `{ cwid, orcid, action: "move", to }`. The route's own gates, then the scope check on `to`. After commit: any dropped ORCID sign-in token is revoked as Remove does, and both profiles are reflected (`reflectOverviewEdit`), as a Remove and a Confirm each do.

### Undo

`POST /api/edit/orcid-queue/undo` with the item `{ cwid, moved: <iD>, to: <the other scholar> }`, by the same actor within the same 15 minutes. One transaction, both halves or neither (`undoOnFileDecision`, kind `move`):

- the iD comes off the other scholar through the queue's own Undo of a confirm (`undoLibrarianDecision`), only while it is there exactly as the Move put it: that iD, confirmed by this actor through the queue, at the Move's own time, and not marked still correct since;
- then the Remove is undone as in "Undo on the On file tab": the iD is back on this person with the method, confirmer, date and recheck stamp it had, and the `removed` dismissal is deleted.

Refusals are item codes, as for the other On file decisions: `state_changed` when the other scholar's iD is not as the Move left it, when the decision was not a Move to `to`, or when a Move is sent as a plain `removed` item (a Move is never half undone); `held_by_other` when a third record holds the iD; `not_your_decision`, `undo_expired`, `on_file_now`, `undo_not_ready` as before. A unit administrator needs both people in scope (403 for the request). Two `orcid_librarian_undo` rows, one per person, which is what each of the two functions already writes: the other scholar's has `unconfirmed`, `undid: "move"` and `movedFrom`; this person's has `undid: "move"`, `movedTo` and what was put back. Both profiles are reflected after commit.

### Page

- The button is first in the decision bar, "Move to <full name>" with the key M, and only when the card shows an "Also fits" scholar's column and that scholar has no iD on file. With several it names the one whose column is showing; the switch between them changes the button with the column, and takes it away on a scholar who has an iD on file (their column says which). An iD on file that the evidence run has not scored has no columns (the other strong matches are listed by name instead), so no button and no M. A unit administrator's card has no column for a scholar outside their units, so no button.
- M works while the On file tab is showing, the look-up is closed and focus is not in a field, like C and X.
- After a Move the row is marked "Moved to <full name>", the view moves on to the next person, "N rechecked this session" counts it, and the toast names both people in full with Undo. The line that replaces the bar names the iD and the other scholar, with Undo; Z undoes it while it is the last decision made here.
- A refusal says why in the error line and decides nothing.

### Tests

`tests/unit/orcid-confirmed.test.tsx`: the real `recheck` and `undo` routes over the fake client, whose transaction now takes back what a throwing call wrote. The Move's exact rows and both audit rows in one transaction; each refusal with nothing written, one of them refused by the Confirm after the Remove step; an arbitrary destination; a unit administrator with one person, the other, and both; the flag off; the Undo restoring both people and nothing else, each change to the other scholar that refuses it, the second half refused after the first, a Move sent as a Remove. The page: when the button is there, which scholar it names, M and where it does nothing, the row, the toast, the outcome line and Undo.

### Limits

- The button is shown for an "Also fits" scholar who is this person's own Cornell record until the next weekly evidence run drops that record's row: the card does not read the link. The write is refused with `other_linked_record`.
- `other_on_file` is still answered when the other scholar got an iD after the card loaded; the message says to open them.
- The other scholar's evidence row for the iD stays an open row until the weekly run, as after any To review Confirm, and the To review list loaded on the page is not read again.
- An Undo after the nightly push to WCM Identity has run in the same 15 minutes: Identity has the iD on the other scholar until the next push.

### Left out (deliberate)

- Move from anywhere but the On file card.
- Moving to a scholar who already has an iD on file (a Replace for them).
- "Replace with another iD…" and the Unit facet: the plan's third step.

## ORCID search by the scholar's own DOIs (2026-12-03)

A new step of `etl:orcid-registry`, after Crossref (`etl/orcid-registry/doi-search.ts`). One migration (`20261203140000_orcid_doi_searched`), one ETL flag. It writes `orcid_candidate` rows with source `orcid_doi_search`, which reach the queue like any other source.

- **Why**: about half of active WCM scholars have no iD and no suggestion. Their ORCID record does not name the institution, so the affiliation sweep never returns it, or they have none. A name search returns namesakes, so the registry is searched by the person's papers.
- **Flag**: `ORCID_DOI_SEARCH`, exactly "on" (cdk etl-stack: on in staging, off in prod). Off, the step makes no request and reads nothing, and the sweep's delete pass leaves `orcid_doi_search` rows alone. `ORCID_DOI_SEARCH_MAX` (1500) is the number of scholars searched per run.
- **Who is searched** (`doiSearchPool`, `selectTargets`): active WCM scholars, not hidden, with no `scholar.orcid`, no row from this run's email, works, name or Crossref steps, no `orcid_candidate` row from any other mirror, and at least 3 confirmed publications with a DOI. Someone who holds an `orcid_doi_search` row from an earlier run stays in the pool so the row is rechecked, unless the sweep gave them an iD by email, works or Crossref this run.
- **Order and rotation**: least recently searched first (never searched before anyone), then full-time faculty, then CWID. `orcid_doi_searched` (`cwid`, `searched_at`) holds when each person's search last completed. Everyone searched in one run gets the same timestamp, written after the mirror. So the first run takes full-time faculty first, later runs take the people not yet reached, and once everyone has been reached the cycle starts again.
- **The request**: one `expanded-search` call per scholar, `digital-object-ids:"<doi>" OR digital-object-ids:"<doi>" ...` over their 20 most recent DOIs. Checked against ORCID's search tutorial and anonymous requests to pub.orcid.org on 2026-12-03: `digital-object-ids` matches a DOI in any letter case, while `doi-self` matches the stored string exactly and misses records that hold the DOI in another case; `OR` (upper case) across 20 and across 60 DOIs in one `q` is accepted; a 200-DOI `q` is refused with 414. The encoded `q` is kept under 3,000 characters. At most 1,000 hits are read per scholar; the log counts scholars who had more.
- **Reading a hit**: a hit whose name does not agree with the scholar is dropped without another request (these are co-authors). The name rule is the sweep's own (`lastNameKey`, `namesMatch`) plus a full given name in common (`givenNamesAgree`). For a hit that agrees, one `/works` call; the scholar's confirmed papers whose DOI the record lists as its own are counted as distinct papers (a DOI listed only as a container does not count). A deprecated record counts for nothing.
- **The rule** (`decideDoiSearch`): the record lists 3 or more of the scholar's papers, it is the only such iD for the scholar, the iD is not on file for anyone and was not given to someone by email, works or Crossref this run, and no other scholar wins the same iD (then it is dropped for both). `articles_accepted` is the paper count. Anything weaker is counted in the run log and not written: no name-only rows and no 1 or 2 paper rows.
- **Rows between runs**: a scholar searched this run keeps a row only if it wins again. A scholar still in the pool whose search did not complete this run (not reached under the cap, or the request failed) keeps the row they hold. A scholar no longer in the pool loses it.
- **Outages**: a 401 or 403 from ORCID, five scholars failing in a row, or any error inside the step logs one warning and skips the step. The sweep goes on, writes its other sources, and does not delete `orcid_doi_search` rows on that run. Requests go through the sweep's ORCID client (10 a second at most, retries on 429 and 5xx, `Retry-After` honoured).
- **Where the source is listed**: `ORCID_SOURCES` (between `orcid_crossref` and `orcid_name`), the queue's How discovered filter and `ORCID_SOURCE_LABEL` ("ORCID search by DOI"), the profile evidence line ("The ORCID record lists N of your papers"), and `/edit/orcid-coverage`, which grades it as it grades shared works (strong at 3 papers) and shows its count in the registry sweep card. `etl/orcid-evidence` scores the pair from the record itself, as for every source, and bulk confirm applies its usual floor; neither has a rule for this source.
- **Dry run**: `npm run etl:orcid-registry -- --dry-run` with the flag on runs the searches, logs the counts and a sample, and writes nothing, including `orcid_doi_searched`.
- **Not done**: a scholar on a paper with more than 1,000 ORCID-holding co-authors may have their own record cut off (counted in the log, not retried with fewer DOIs). PMIDs on the record are not counted, only DOIs. No run against a database yet.

## Not in Scholars view: a read-only list of alumni matches (2026-12-04)

A fourth mode in the queue, "Not in Scholars", lists every `person_orcid_candidate` pair (see "Kept registry records and alumni matches"): an ORCID record that names Weill Cornell and fits one former trainee or former scholar who has no Scholars profile, matched by name alone. It is read-only, built so the layout can be shown for feedback before anything is stored.

- **Flag**: `ORCID_NOT_IN_SCHOLARS_VIEW`, exactly "on" (`cdk/lib/app-stack.ts`: on in staging, off in prod). It needs `ORCID_LIBRARIAN_QUEUE`. The list is empty until `etl:orcid-registry` has run with `ORCID_REGISTRY_KEEP` on.
- **Who sees it**: superusers only. A unit administrator gets no tab, and the route answers 403: these people belong to no unit, and an alumnus's iD is never public.
- **Route**: `GET /api/edit/orcid-queue/not-in-scholars` (404 with either flag off, 401 with no session, 403 for anyone but a superuser). It returns every row in one response; the page filters and sorts. The page itself reads only the number of people (distinct CWIDs) for the tab, the same number as the M under the table.
- **Loader** (`lib/edit/orcid-not-in-scholars.server.ts`): the person's name, program and year come from the tables the match was made from. A PhD alum: `phd_mentor_relationship` (major, conferral year), else `student_phd_program` (program, end year). A postdoc alum: `postdoc_mentor_relationship` (the mentor's department, end year). An MD alum: `aoc_mentee` (graduation year). A former scholar: the soft-deleted `scholar` row (published name, department; no year is held). The name on the record and its institutions are the kept `orcid_registry_record` row; nothing is fetched from ORCID.
- **Papers with a mentor**: the person's largest `mentee_copublication` row, read fresh (the stored `mentor_copubs` stands in when the row is gone), with the mentor's published name, or their name from the mentoring tables when they have no scholar row. The count opens the papers: the pair's `mentee_copublication_pub` rows (title, journal, year), or the row's preview of the most recent few when the full list is not on file, in which case the list says so. Publication suppression is not re-applied here.
- **Page** (`components/edit/orcid-queue/not-in-scholars.tsx`): a table with Person, Papers with a mentor, ORCID record, Institutions on the record and Evidence. Who pills (Everyone, PhD alumni, Postdoc alumni, MD alumni, Former scholars) and a Given name filter (Full name, Initial only, Any). One sort: most papers with a mentor first, then full-name matches, then by name.
- **Initial-only matches start hidden**: the Given name filter opens on Full name. The line under the table reads "N people of M shown · K initial-only matches are hidden. Show them"; "Show them" is a button that sets the filter to Any. N and M count people, not iDs: N is who the table lists, M is everyone in the list whatever the filters, which is the number on the tab. K counts the hidden matches within the Who pill in force. Each Who pill counts the people it would list under the current Given name filter.
- **One person, several iDs**: rows are grouped by CWID in the browser (the loader is unchanged). When a person has two or more iDs in the whole list, their rows sit together under an amber heading row, "Two iDs fit <name>. They compete, so neither can be confirmed until one is ruled out." (Three, Four and so on; "none" in place of "neither" past two). The first row carries the name and CWID; each later row reads "Same person, second iD" (third and so on) in the Person cell. A group sorts by its best row. The heading counts the person's iDs in the whole list, so it stays when a filter leaves only one of their rows on screen. The word is "compete": "conflicting" is a rung on the evidence scale.
- **Evidence**: every row reads "Name only" with "Not rated until its works are read." Nothing reads a record's works yet, so there is no meter, no rating and no link to read the record.

### Left out (deliberate)

- Confirm and Not them, row checkboxes and the bulk bar. There is no place to store a confirmed alumni iD, no audit action and no migration in this change; nothing is written.
- An evidence rating (the meter and its Strong, Moderate or Thin label) and "Read the record": no works or affiliation evidence is fetched for these records.
- The Program and Decision filters, the text filter, and the "fit more than one person" line (those records are counted in the ETL log and not stored).
- A postnominal on an alum's name, a gendered "alumna / alumnus", and the "short form" tag: none of the three is held. `given_agrees` is `full` or `initial` only.
- Unit scoping. A unit administrator's view of their own alumni is not designed.

## Three tabs: To review, On file, Not in Scholars (2026-12-04)

The four peer modes of the Review mode toggle are regrouped into three tabs. Layout only: no view, route, query or permission changes.

- **Flag**: `ORCID_IDS_TABS`, exactly "on" (`cdk/lib/app-stack.ts`: on in staging, off in prod; `isOrcidIdsTabsEnabled()` in `lib/edit/orcid-queue.ts`). Off, the page is as before: the title "ORCID queue" and the four-way toggle.
- **Title**: "ORCID iDs", on the page and in the browser tab. The URL stays `/edit/orcid-queue`, and the Console's own link to the page keeps its label.
- **To review**: One at a time and Bulk review, as a two-way toggle inside the tab. Coming back to the tab reopens the one last used. Its count is the scholars with an iD still undecided, from the summaries the page already loads, so it follows the URL's person type, unit and source filter and drops as scholars are decided.
- **On file**: the Confirmed view. The tab is offered only with `ORCID_CONFIRMED_VIEW`. Its second list reads "All on file"; nothing else in the view is renamed. The view still loads its list only when opened, so the tab shows "N to recheck" only after that. No count query was added to the page for it. The tab carries no total of iDs on file, unlike the mockup: the tab opens Worth rechecking, so a total there would not open the list it counts. The total is on "All on file" inside the view, which does.
- **Not in Scholars**: unchanged, with the row count the page already reads. Offered only with `ORCID_NOT_IN_SCHOLARS_VIEW` and only to an unscoped viewer.
- **A unit administrator** keeps what they had: To review (one at a time, no toggle) and On file where its flag is on. With neither other view offered there is one view and no tab row.

### Left out (deliberate)

- The "Look up anyone, or paste an ORCID iD" box, the compare view, the identity drawer, the new filter row and the renamed evidence scale in the mockups.
- "How this works" stays the link under the title, not at the end of the tab row.
- The review toggle sits on its own line above the filter bar, not inside it.
- Arrow-key movement between tabs: the toggle the tabs replace had none.

## Four-label evidence scale and the compare card (2026-12-05)

Step 2 of the page redesign, in two parts: the labels and the one-candidate card, then the same card for several candidates and for a different iD on file. All of it sits behind one flag and changes display only: no stored band, threshold, filter value, route, write path or migration.

- **Flag**: `ORCID_COMPARE_VIEW`, exactly "on" (`cdk/lib/app-stack.ts`: on in staging, off in prod; `isOrcidCompareViewEnabled()` in `lib/edit/orcid-queue.ts`). The page reads it on the server and hands it to the client as the `compare` prop; client components read it through the `CompareView` context (`components/edit/orcid-queue/shared.tsx`). Off, every label and the scholar card are as before.

### The evidence labels

A rename over the same five stored bands (`tierLabel(c, true)`, `bandLabel(band, true)`).

| Stored band | Label | Reason shown with it |
| --- | --- | --- |
| `email_verified` | Strong | verified email |
| `strong` | Strong | |
| `shared_only` | Moderate | shared papers, no institution |
| `moderate` | Moderate | |
| `weak`, the name agrees and nothing competes | Thin | |
| `weak`, a competitor or a name that differs | Conflicting | |

- The Thin and Conflicting split is `weakKind`, unchanged. Thin was "Thin evidence".
- **Chips** (scholar list, candidate table, cards, On file) show the label. The reason is the chip's tooltip, and is written beside the chip on the cards.
- **Where only the band is known** (the meter's accessible name, "Evidence then" and the Evidence now filter on On file, Bulk review's reasons) the two bands that share a label carry the reason, as "Strong (verified email)" and "Moderate (shared papers, no institution)", and Weak reads "Thin or Conflicting".
- **Confidence filter** (To review): one option per label, three in all. Strong selects `email_verified` and `strong`, Moderate selects `shared_only` and `moderate`, "Thin or Conflicting" selects `weak`. The filter still holds stored bands, and its counts are the sum over an option's bands. It does not split Thin from Conflicting.
- **Bulk review**: the heading and count say "Strong" where they said "Strong or Email verified" (Cornell Ithaca lists). Eligibility (`inBulkBand`, `bulkBlocker`, the server floor) reads the stored band as before.
- **How this works** describes the four labels.
- **Not renamed**: the "strength" column of the ORCID coverage spreadsheet (`lib/edit/orcid-coverage-people.ts`), which is another page's export and keeps the five band names.

### The compare card

`components/edit/orcid-queue/compare-card.tsx`, shown in One at a time for every scholar with an iD to decide (`isCompareCard`: at least one candidate, each of them open, with nothing on file or a different iD on file). This section describes the card for one candidate and no iD on file; the next section describes what several candidates or an iD on file add. Two cases keep `ScholarDetail` unchanged: see "Still on the old card". A unit administrator gets the same card.

- **Header**: department, the name as a sans-serif 20px semibold heading, title, CWID, the profile link, and the publication count as a link to the profile. A chip reads "1 candidate · no iD on file".
- **Decision bar** directly under the name: Confirm (C) and Not this person (X). No candidate table. J / K and Z are the page's and are unchanged. Once decided, the bar is replaced by what was decided and Next scholar.
- **Compare**: a first column "What we know · WCM Identity and ReCiter" beside "The candidate". The candidate header is the name on ORCID, the iD, an arrow link to the record (its accessible name says what it opens), the meter and the label.
- **Scored**: Name, Institutions, Works, iD on byline. An Email row is added only when the record lists the scholar's email as verified, since that is what makes such a match Strong.
- **Context (not scored)**: Department and title, Degrees, Jobs, Publishing years. Closed when the candidate is Strong (either stored band) with no competitor, open otherwise. A row is left out when neither side has a value; a missing fact is said in place ("No department in WCM Identity").
- **Where it came from**: closed. Found by (every source, the byline note, "Found by name search only") and History (when the pair entered the queue, when it was last scored, iDs ruled out earlier).
- **Works row**: "X% of the record is theirs" is shared works over the record's works; "Y% of their papers are on it" is the shared papers that are confirmed publications of the scholar (`facts.ids[iD].sharedConfirmed`) over the scholar's confirmed publications, so the numerator is always part of the total. It is left out, with the matching sentence under the bar, when the run stored a capped list of the shared papers (more than 100), since they cannot all be checked. When the shared count is wider than the confirmed part, the row says that Accepted includes papers Scholars does not hold as confirmed yet. With no works on the record, or no confirmed publications in Scholars, the row says so.
- **Publications**: one bar for the record, split by ReCiter status: accepted, suggested but not reviewed (`pending`), rejected, not retrieved but in PubMed, not in PubMed. Each legend chip lists its works; the counts in the compare open the same lists. Rejected works are always listed, first, each with "Re-review in Publication Manager". The list's heading also carries one link to the scholar's Publication Manager page, so a rejected count always has a way to those papers even when none of them is in the stored sample. A count in the compare opens its list and moves focus to it; the count says whether its list is open (`aria-expanded`). Titles and journals render through `components/publication/pub-html`.
- **What we know** comes from `card.facts` (`OrcidCompareFacts`), loaded by `loadCompareFacts` only for a card the view takes, after the card's scope check, from Scholars' own tables about that scholar: the earliest `appointment.start_date` shown on the profile, `education` (degrees and their institutions, behind the profile's gates: none when the scholar hid the Education section, no years when they hid graduation years, and no entry they suppressed), `profile_appointment` external organizations shown on the profile, and the first and last year of the confirmed publications. `facts.ids` holds, for each iD on the card, the confirmed part of its shared papers, `orcid_pair_seen.first_queued_at` and the evidence row's `computed_at`: one `publication_author` read over every iD's stored shared papers, and one `orcid_pair_seen` read. No email, no reciterdb read.

### Limits of the stored data

- Lists are what the weekly evidence run stores: up to 100 shared papers, and the 5 newest works that are not accepted, all statuses together. A count can therefore have fewer works behind it, or none. Each list says "Showing N of M". So a rejected work older than those 5 is counted and not listed.
- Works with no identifier, or of unknown status, are outside the five statuses. When there are any they get a sixth chip. When the run could not read ReCiter (or the row predates the split) the works that are not accepted are one group, and the card says the split was not read.
- Shared works count distinct papers and the record's total counts works, so the segments can add to less than the total. The card says how many works repeat a paper.
- "Accepted" is the evidence run's shared count, which also takes authorships Scholars holds unconfirmed and papers ReCiter accepted that Scholars lacks, so it can exceed the scholar's confirmed publications. It is never put over them: see the Works row.
- "Before:" lists degree institutions and external appointments. ReCiter Identity's institutions, which the evidence run also matches against, are in reciterdb and are not read here.

### Mockup rows left out

- **Identity button** (and the I key): the identity drawer is a later part.
- **Candidate's other affiliations** ("Also …, 2012–2018"): only affiliations that matched ours are stored. A matched one is listed.
- **Degrees and Jobs on the record**: the run stores every education and employment entry the record makes public (`evidence_detail.affiliations`: institution, years, title or degree, department; 40 at most, with the full count), and who added an entry the record's holder did not write, with the date. Shown in Context and on the On file tab, never scored. A row from an earlier run shows only the matched institutions, or says the fact is not stored.
- **Field** (our research areas, the record's keywords): keywords are not read by the evidence run, and which areas to show for the scholar is undecided. The whole row is out.
- **Publishing years of the record**: not stored. Our side is shown.
- **Scholar's email**: not added to the card. An email appears only when the ORCID record itself lists it, as today.
- **The "iD on byline" tag on a rejected work**: per-paper byline data is stored for accepted papers only.
- **None of these (N)**: not shown and not bound while one candidate is open. Not this person does the same job.

### Several candidates, or a different iD on file

The same component and the same rows. What changes:

- **Header chip**: "N candidates · no iD on file" or "N candidates · different iD on file".
- **Candidate table**, above everything else, whenever there is more than one candidate or an iD on file. Columns: the iD (with a link to the record, "Best match" on the first row when there are several, and "Competitor: ..." naming the rule that fired), the evidence meter and label, the name on the record with whether it agrees, and shared works over the record's works. The table has no scroll box: every column shrinks and wraps.
  - It lists candidates at Moderate or better. The rest wait behind "Show N weaker: 1 Thin, 4 Conflicting". When no candidate is Moderate or better, all are listed and there is no fold. The candidate being compared is always listed.
  - The row being compared is highlighted and tagged "Comparing". Every other open row has "Compare" (puts it in the compare; nothing is written) and "Not this person" (rules out that iD alone). There are no radio buttons. The best candidate is compared first.
  - A row's shared-works count is a button: it compares that row and opens its list of accepted works.
  - A row decided on the page stays, dimmed, with what was decided in place of its actions.
- **Decision bar**, directly under the table, sticky under the console header. It names the candidate being compared and acts on it:
  - **Confirm (C)**, or **Replace with this iD (C)** when a different iD is on file. Same write as before (`replace: true` on a row in state `conflict`).
  - **Reject the other N candidates**, a box ticked by default, shown while other candidates are open. Ticked, the confirm carries the other open iDs as `dismissOthers`, so the confirm and every rejection are one request and one transaction: all of it is recorded or none of it, and a refusal (for example `other_not_in_queue`) is shown as an error with nothing marked decided. N counts every other open candidate, including those behind "Show N weaker". Unticked, the others stay open.
  - **Not this person (X)** rules out the compared candidate alone; the compare then falls to the best candidate still open. The box does not apply to it.
  - **None of these (N)**, shown while more than one candidate is open: the existing write (`noneOfThese`, reason `none_of_these` on every open iD).
  - One request takes at most 20 other iDs (`ORCID_DISMISS_OTHERS_MAX`, the decide route's limit). With more than 20 others the box is off and says why; the card never splits a decision into several requests.
- **Undo**: Z takes back a Confirm together with every rejection made with it (one undo request, one transaction), a Not this person, and a None of these. As before, a Replace cannot be undone from the queue, and the rejections made with it go with it; the bar says so whenever the compared candidate would replace an iD on file. Pressing a row's Not this person several times leaves only the last one undoable. Both limits are the old card's.
- **Compare columns**: "What we know", then **On file** when there is an iD on file, then the compared candidate ("Comparing · candidate i of N"). The compare is always the iD on file against one candidate.
- **The on-file column** reads `card.onFileRow`: the `orcid_candidate_evidence` row for this scholar and the iD on file now, read by its key (never by the `on_file` flag, which can lag a decision by a week) and built by `evidenceQueueRow` exactly as a candidate's row is, so a unit administrator's card flags a competitor outside their units the same way. Its cells are the candidate's cells over that row. The row exists only where the evidence run scores iDs on file (`ORCID_EVIDENCE_ON_FILE`: on in staging, off in prod) and after a weekly run. Without it the header shows the name ORCID gave when the card loaded and "Not scored yet by the weekly evidence run", and every cell says "Not scored yet". Nothing is inferred for an iD that has no row.
- **Context** is open whenever more than one iD is in play (several candidates, or an iD on file), and says why. It is closed only for a lone candidate that is Strong with no competitor.
- **Email row**: shown when either record lists the scholar's email as verified; the other side says it does not.
- **Where it came from** also says how the iD on file got there (method, who, when), what found it and when it was last scored.
- **Publications**: one bar per iD in the compare (the compared candidate, then the iD on file), each split by ReCiter status with its own legend chips, its own lists and its own "N of their M confirmed publications are on the record". A chip filters its own iD's works. Each iD's rejected works are always listed first, with the re-review link. The Works row gives both percentages for each iD.
- **Competitor callout**: shown for the compared candidate. Rule 2's action is "Compare" (it puts the other candidate in the compare). Rule 3's "Belongs to" and "Not either" are unchanged, including the note in place of them for a person outside a unit administrator's units.
- **Read-only (View as)**: the table and Compare work; there is no decision bar, no Not this person, and C, X and N do nothing.
- **Wording**: two iDs for one person compete and are competitors. "Conflicting" is an evidence label only.

### Still on the old card

With the flag on, `ScholarDetail` is used for two cases only:

- **An iD confirmed automatically from a verified email** (any row with `autoConfirmed`). The only action there is Undo of the automatic confirm, which is neither Confirm nor Not this person, and the row has no evidence to compare: it is built without an evidence row, so its counts are zeros that would read as facts.
- **Nothing left to decide** (a card with no candidates, listed under the Decision filter for its past decisions). There is no candidate to put in the compare.

With the flag off, every scholar gets `ScholarDetail`, and the card route loads neither `facts` nor `onFileRow`.

### Mockup cells left out of the multi-candidate card

- **Verdict banner, ORCID iD row, percentage tiles, Coauthors, Country, Record last changed**: trimmed by decision.
- **"Stronger match" tag on the candidate column, and "candidate is stronger" in the scholar list**: a verdict; also the list's summaries hold no evidence for the iD on file.
- **"Keep the iD on file" as the X label**: X rules out one candidate. With several open it does not settle the scholar, so the button keeps "Not this person". None of these is the action that keeps the iD on file and closes the scholar.
- **"Replace with <iD>"**: the button keeps the existing "Replace with this iD"; the iD is named beside it.
- **"Initial only" in a name verdict, "None public" for institutions, "Not on the record" for title and degrees**: the run stores matched affiliations and a Cornell title only, so absence on the record cannot be told from not stored. The cells use the existing words ("No matching institution on the record", "Not stored from the ORCID record").
- **Field / keywords, Publishing years of a record**: not stored for any iD (see above).
- **"N of the other M came out after it last changed"**: not computed anywhere.
- **Click a row, or arrow keys, to change the compared candidate**: the Compare button does it. The Identity button and its key belong to the identity drawer, a later part.
- **"retired: duplicate records of this scholar"** (the old bar's choice for the other iDs, `retireOthers`): not on the mockup's bar. Kept, so the write stays reachable from To review: a select beside "Reject the other N candidates" ("as not this person" / "as duplicate records of this scholar"), off when the box is unticked. Afterwards the card says "retired as a duplicate record" for those iDs. Open question for the owner: keep it on the bar, or move it.
- **How the iD on file got there** (confirmed by whom and when, or self-claimed through ORCID sign-in): in the on-file column header, always in view above the replace, not inside "Where it came from". That fold keeps the sources the on-file iD was found by, and its last scored date; an iD on file has no "In the queue since".
- **A competitor callout for the iD on file**: the callout is shown for the compared candidate only. The on-file meter still shows a competitor's cap.

### Left out (deliberate)

- The look-up box, the identity drawer, the new filter row and "Move to another scholar".
- Any change to On file, Not in Scholars or Bulk review beyond the labels.

## Look-up from the search box (2026-12-05)

Step 3, first part: find one person, or one ORCID iD, across the page's three tabs. Read-only. Nothing is fetched from ORCID, nothing is written, and there is no migration.

- **Flag**: `ORCID_LOOKUP`, exactly "on" (`cdk/lib/app-stack.ts`: on in staging, off in prod; `isOrcidLookupEnabled()` in `lib/edit/orcid-lookup.ts`). It has effect only with `ORCID_IDS_TABS` on: the page passes `lookup` to the client only when both are. Off, the page and every search box are as before and the route returns 404.
- **Files**: `lib/edit/orcid-lookup.ts` (pure, client-bundled: the flag, `parseLookupQuery`, the response types), `lib/edit/orcid-lookup.server.ts` (`loadOrcidLookup`), `app/api/edit/orcid-queue/lookup/route.ts`, `components/edit/orcid-queue/lookup.tsx` (the panel), mounted by `components/edit/orcid-queue.tsx`. Tests: `tests/unit/orcid-lookup.test.tsx`.

### Page

- **The box** sits to the right of the title: "Name, CWID, iD or orcid.org link", with a "Look up" button. Enter or the button looks the text up (an iD, or 2 to 100 characters of name or CWID counted after `%`, `_` and `\` are dropped, so "%%" or "a%" is not looked up). With the flag on, Enter in a tab's own search box (To review, On file) does the same with that box's text; typing there still filters only that tab's list. Not in Scholars has no search box of its own.
- **The panel** takes the place of the tab body, under a fourth tab "Look up: <text> ×". The filter bar, the review toggle and the tab's lists are hidden, and the To review card is not mounted, so no shortcut can decide a hidden card. Esc, the ×, or choosing another tab closes it; the tab underneath keeps its filters, search text and selection.
- **Focus and announcement**: opening the panel, Esc and the × put focus in the look-up box (the box that had it, or the ×, leaves the page with what it sat in); opening a person puts it on the tab they are opened in. One `role="status"` line stays mounted in the panel and changes from "Looking up…" to the count (or to "Nothing is stored about this iD."), so the answer is announced.
- **The text is local state.** The page keeps only the server filter (`type`, `unit`, `source`, `campus`) in the URL; every search box is local state, so the look-up is too. There is no `?lookup=`.
- **Name or CWID**: "N people match <text> · Everyone, in any tab", then "In Scholars · n" and "Not in Scholars · n". Each row has the resolved name ("Name not on file" when no table names the person, never the CWID), the department or the kind of person, the CWID in monospace, a status line and one action.
- **An iD** (bare, dashed, or an orcid.org link): the iD, the name on the stored registry record, and four lists: On file for, Candidate for (with the evidence label), Ruled out for (the reason, who and when where stored), and Fits, not in Scholars. Several people with the same open iD "compete" for it. When every list is empty: "Nothing is stored about this iD."
- **Cap**: 25 people per group, cut on the server. A capped group says "Showing 25 of N. Narrow the search." The headings and the "N people match" line carry the true totals. There is no download.

### Status lines and where each row goes

| Person | Status | Action |
| --- | --- | --- |
| Open candidates, no iD on file | "N candidates to review"; "N name-only candidates" when every one was found by the name search alone | Open in To review |
| Open candidates and an iD on file | "iD on file · N competing iDs to review" | Open in To review |
| iD on file, nothing open | "iD on file, confirmed by the person" / "by a proxy for the person" (`proxy`: entered by someone acting for the scholar) / "by a librarian" / "by a unit administrator" / "from a verified email" / "from WCM Identity, not confirmed" | Open in On file |
| No iD on file, nothing open, an iD ruled out | "No iD on file · N iDs ruled out" | Open in To review (the queue lists them under Decision: Any) |
| No iD on file, nothing open, nothing ruled out | "No iD on file · not in the queue" | None: "Nothing to review yet. Searching ORCID for this person comes in a later step." |
| Not in Scholars | "N name-only candidates" | Open in Not in Scholars |

- **To review**: `openInQueue` (the same call On file's "open in the queue" link makes) with that person selected. When the person is not in the loaded list (it is as old as the page, and cut by the URL's filter), the page re-reads the list first, without the filter; the filter bar is given the empty filter at once, so it does not show the dropped one as picked or put it back in the URL.
- **On file**: the view takes a `focus` prop: it switches to "All on file", clears its filters, searches the CWID and selects the person. If the loaded "All on file" list does not hold the person (it was read before the iD was confirmed), the list and that person's card are read again. When `ORCID_CONFIRMED_VIEW` is off there is no tab to open, so the row has no action.
- **Not in Scholars**: the view takes a `focus` prop: it shows only that person's rows, with Given name set to Any (an initial-only match would otherwise open to an empty table), under a line "Showing <name> <CWID> · Show everyone".

### Route and scope

- `GET /api/edit/orcid-queue/lookup?q=`. Gates in order: `ORCID_LIBRARIAN_QUEUE`, `ORCID_IDS_TABS` and `ORCID_LOOKUP` (404), a session (401), `isOrcidQueueTabVisible` with the viewer's unit grants (403, logged as `not_in_scope_get`), then `q` (400 when over 100 characters, or not an iD and under 2 characters once the wildcards are dropped: `isLookupQuery`). Reads `db.read`. `cache-control: private, no-store`. A View-as session may read, as on the other GETs.
- **Scope** is `orcidQueueScope` + `scopedCwids`, the queue's own rule, applied in the loader before anything is counted or capped. A unit administrator gets only the people in their units, and the totals are theirs. People outside are left out of the response, not greyed.
- **Not in Scholars** is read only for an unscoped viewer with `ORCID_NOT_IN_SCHOLARS_VIEW` on. Otherwise the response's `notInScholars` / `fitsNotInScholars` is null and the alumni tables are not read.
- **An iD and a unit administrator**: an iD on file for someone outside their units says so without naming them, "On file for someone outside your units.", with the record's name (`onFileOutside`; step 6, 2026-12-07). An iD only open for or ruled out for someone outside their units produces no line, and the record's name is withheld when no line is shown, so the answer is the same as for an iD nothing is stored about ("Nothing is stored about this iD for the people in your units.").
- **Open candidates** come from `loadQueueState` (now exported, and accepting a list of CWIDs), so "open" means what the card means: an evidence row that is not `on_file`, in a queue band, not dismissed, of a scholar in the queue's population and in scope.
- **People in Scholars** are searched in the population the To review and On file tabs list (`QUEUE_SCHOLAR_WHERE`) with `buildScholarNameClauses` (every word must match the name or the CWID). People not in Scholars are the Not in Scholars list (`loadOrcidNotInScholars`, now with `orcid` and `light` options), filtered in memory by the same rule.
- **An iD held by a scholar in no tab** (for example a suppressed profile) is shown to an unscoped viewer under On file for, with no action: a confirm of that iD for someone else would be refused as held by another. A unit administrator gets no line for such a scholar, on file or ruled out, even one whose department is in their units: the other queue routes show them only the queue's population (`inQueuePopulation`).

### Limits

- `scholar.preferred_name` and `full_name` have no index, so a name look-up scans the table. It runs on Enter, not per keystroke, and needs 2 characters.
- `orcid_dismissal` has no index on `orcid` (its key leads with `cwid`), so "Ruled out for" scans it. The table is small. An index needs a migration, which this part does not have.
- A suppressed or soft-deleted scholar with no Not in Scholars row is in no tab and matches no name look-up.
- The look-up reads the replica; the tabs were loaded earlier. A person decided a moment ago can still read "1 candidate to review" until the replica catches up.
- "Belongs to another scholar" does not name the other scholar in the look-up: they may be outside the viewer's units.

### Left out (deliberate)

- Any live call to ORCID; the "ORCID records that could be her" table; "Check a specific iD against her"; Confirm, Not this person and Send to the queue from the look-up; the person card on the right of the mockup; the identity drawer. These are the later step. Each row's one action sits where the card would be.
- The "N people · Esc to close" count inside the box: the box says "Esc to close"; the count is the panel's first line, above the list it counts.
- "How this works" at the end of the tab row: it stays the link under the title.
- The mockup's "PhD alumna, Neuroscience 2019": the row uses the Not in Scholars tab's own line ("PhD alum · Neuroscience · 2019").

## Look-up: search ORCID for a person, first look (2026-12-06)

Part 2 of the look-up, first step: a person card beside the look-up's list, with a live search of ORCID by the person's name, a first look at the evidence for each record, and a box to check one iD. The search and the first look write nothing and there is no migration. The card has three decisions, "Confirm", "Not this person" and "Send to the queue" (each below, 2026-12-06).

- **Flag**: `ORCID_LOOKUP_SEARCH`, exactly "on" (`cdk/lib/app-stack.ts`: on in staging, off in prod; `isOrcidLookupSearchEnabled()` in `lib/edit/orcid-lookup.ts`). It has effect only when `ORCID_LOOKUP` is in effect: the page passes `lookupSearch` to the client only when all the look-up's flags are on. Off, the rows, the sentence "Nothing to review yet. Searching ORCID for this person comes in a later step." and every route are as before, and the new route returns 404.
- **Files**: `lib/edit/orcid-lookup.ts` (the flag, the caps, the card's types), `lib/edit/orcid-public-api.server.ts` (the ORCID client and the bounded cache), `lib/edit/orcid-lookup-search.server.ts` (the search, the first look, what is stored), `app/api/edit/orcid-queue/lookup/person/route.ts`, `components/edit/orcid-queue/lookup-person.tsx` (the card), opened from `components/edit/orcid-queue/lookup.tsx`. Tests: `tests/unit/orcid-lookup-search.test.tsx` (every call to ORCID is stubbed; the `decide` and `undo` routes are answered by the test).
- **Shared rules**: the weekly runs' pure rules moved, unchanged, into `etl/orcid-registry/pure.ts` (names, work ids, the institution list) and `etl/orcid-evidence/pure.ts` (`recordFacts`, the name, email and institution rules, `bandOf`). Each `index.ts` re-exports them, so the ETLs and their tests read the same names from the same place. The app imports the two `pure.ts` files, `institution-match.ts`, `work-filter.ts` and the types and error classes of `orcid-api.ts`; it never imports either `index.ts`, so no ETL-only module (the run log, reciterdb, the Identity table scan, the NCBI lookup) reaches the app.

### Page

- With the flag on, every In Scholars row has "Search ORCID". A person with open candidates or an iD on file keeps "Open in To review" / "Open in On file" beside it. A person with nothing stored has "Search ORCID" as their one action, in place of the old sentence. People not in Scholars get no card in this part.
- "Search ORCID" opens the person's card to the right of the list (below it on a narrow screen); the row is marked `aria-current`. Another look-up closes the card. ORCID is asked nothing until a card is opened.
- **Header**: the department, the resolved name, the title, the CWID in monospace, "View profile", the row's status line, and the row's "Open in …" action when it has one.
- **"ORCID records that could be them · N"**: N is the number of rows in the table under it. Under the heading: "Searched ORCID just now by name, with and without a Cornell affiliation.", then one line naming what a first look does not check.
- **Table**: ORCID iD (monospace, with a link to orcid.org labelled "Open ORCID record <iD> in a new tab"), Evidence, Name on ORCID (with "Agrees", "Surname differs" or "Given name differs, or is an initial only"), Institution (the first three organizations on the record with their years, or "None public"), Shared works ("n of m": the person's papers among the record's publications; the count opens the row). "Open" shows the facts behind the row: what is stored in Scholars about the iD, the names, the email and institution matches, and the shared works with their titles and whether ReCiter accepted each.
- **Evidence** is Strong, Moderate, Thin or Conflicting (the four-label scale, `tierLabel`), always with the words "First look" beside it, and the reason where the scale has one ("verified email"; "shared papers, no institution"). A record already ruled out for the person reads "Ruled out for this person" and is not rated. A record whose name shares neither a full given name nor the surname with the person reads "Not rated: the name differs" and is not rated either, whatever else agrees: the weekly run gives a coauthor's iD no row (`nameDisagrees`), so a first look must not rate it Moderate on a WCM affiliation alone. A pair that is stored (on file, or an open candidate) is rated even so, as the weekly run keeps it. Two records that compete (below) each say "Another record here shares 3 or more of this person's papers: the two compete." The iD on file for the person and their open candidates are marked as such and still rated.
- **"Not listed? Check a specific iD against them"**: a bare iD or an orcid.org link. The record is read and shown as the same row, opened, in a second table under the box. An iD already in the list opens there. A checked record and the listed ones are compared with each other, so checking a second account of the person lowers both. A deprecated iD reads "Deprecated iD · ORCID merged it into <iD>"; an iD with no public record says so. Neither is rated.
- No Confirm, shortcut key or download. The decisions are "Not this person" and "Send to the queue": see "Not this person from the card" and "Send to the queue from the card".
- **Column widths are fixed** (`table-fixed`, with a set width on every column but Institution, which takes the rest: 8rem at the table's least width and everything the card has beyond it. Until 2026-12-06 Name and Institution shared the rest and a long institution wrapped one word to a line; the iD, Evidence, Name, Shared works and action columns each gave some width up, and the cells' side padding went from 0.75rem to 0.5rem. An iD and its link still sit on one line, and the "Ruled out for this person" chip, wider than the narrowed Evidence column, is the one chip that may wrap inside its cell), so a row's Evidence cell changing to "Ruled out for this person" does not move a column. The table is at least 50rem wide, which fits the card beside the look-up list in a window of 1280px or wider; in a narrower window it scrolls sideways. The table of checked iDs runs the card's full width, as the first one does. Each record is its own `<tbody>`: the row, then one line across the table for what a decision said (with its Undo), then the opened facts. The line is not in the last column, so it does not wrap into a narrow stack.

### Searching ORCID

- pub.orcid.org v3.0, the public API, with no credentials. One attempt per call, 8 seconds, no retry, and redirects are not followed, so a deprecated iD is reported and never scored with its primary record's data.
- **Queries**: for each name form held (full name, preferred name), the last word as `family-name` and the first full word before it as `given-names` (an initial is not searched; accents are folded). Each is sent once with `AND (affiliation-org-name:"Cornell" OR ror-org-id:<WCM> OR grid-org-id:<WCM>)` and once without. Two forms that give the same family and given name are sent once, so a person usually costs two searches and at most four. Each asks for 25 hits.
- **Order and caps**: hits are joined one per iD, those from an affiliated search first, then those whose name agrees with ours, and cut to 25. The first 10 are read in full (`/record`). A row past the 10 shows the search result's name and institutions and "Open to check", which reads that one record. After the read, rated rows are listed strongest first.
- **"Showing 25 of N records ORCID returned, those with a Cornell affiliation first."** when ORCID found more than are listed. N is the largest count any one search reported; with two name forms it can undercount.
- **Cache**: what ORCID said is kept in the app's memory for 10 minutes: the name search per CWID and the record per iD, 200 entries each, the oldest dropped. Per task, so two tasks can each search once. Failed calls are not kept. The evidence and what is stored are computed on every request, so a decision made a moment ago shows, and one viewer's scope is never served to another.

### What a first look checks

Computed per request with the weekly run's own functions:

- **Name**: `givenNamesAgree` (a full given name, not an initial) and `surnameRule`.
- **Verified email**: a public email on the record marked verified that equals `scholar.email` (`verifiedEmailOf`).
- **WCM or Cornell**: an employment or education organization naming Cornell or carrying the WCM ROR id, or a public cornell.edu address (`instMatchFacts`).
- **History**: an organization on the record that matches one of the person's degrees (`education`) or outside appointments (`profile_appointment`, category EXTERNAL), by `historyMatches`.
- **Shared works**: the person's `publication_author` papers whose PMID or DOI is on the record, a paper with both counted once (`sharedPapers`), after the non-publication filter. Each is marked accepted by ReCiter or not from `publication_author.is_confirmed`.
- **Stored data**: whether the iD is on file for, an open candidate for, or ruled out for this person or anyone else. "Open" is the queue's own rule (`loadQueueState`).
- **Two records of one person** (competitor rule 2 of `findCompetitors`): among the records rated on one card, listed or checked, a record competes when another one shares 3 or more of the person's papers (`firstLookRivals`, `MIN_SHARED`). The route sends each rating twice, alone (`look.band`) and contested (`look.contested`, `bandOf` with `competitor` true), and the card shows the contested one, so neither of two such records is above Moderate and a verified email does not lift a contested record. A name-agreeing record with nothing else, beside a record with 3 shared papers, reads Conflicting, as it does in the queue. Records not read (past the first 10, or failed) are not compared; the weekly run counts an unreadable candidate as a competitor, a first look does not.
- **The band** is `bandOf` with the institution term as `instMatch OR historyMatch`, which is how the weekly run scores in both environments today (`ORCID_HISTORY_BAND` on). The app does not read the ETL's six scoring flags. `ORCID_NAME_ONLY_CAP`, `ORCID_RPM_REJECTED_CONTESTS` and `ORCID_TITLE_SIGNAL` are off in both environments, so their rules are not applied; the two byline flags are on there but need the byline data, which a request cannot reach.

### What a first look does not check

- ReCiter Identity institutions (the app has no grant on that table).
- The iD on paper bylines, so no rating is ever Strong by byline alone.
- Competitor rules 1 and 3: no comparison with other scholars of the same surname, or with other people the iD is on file or a candidate for. Rule 2 is applied only among the records rated on the card: the person's stored candidates that the search did not list, and records not read, are not compared.
- PMIDs for works ORCID lists by DOI only, title matches, and ReCiter assertions from reciterdb (no call to NCBI or reciterdb).
- What is stored for someone else does not change the rating. It is shown in the row's facts. This is deliberate: a rating that moved for a person outside a unit administrator's units would reveal them.

The weekly run's rating replaces the first look for any pair that reaches the queue, and can differ from it in either direction.

### Route and scope

- `GET /api/edit/orcid-queue/lookup/person?cwid=` returns the card; with `&orcid=` (bare, dashed or a link) it returns that one iD's row. Gates in order: `ORCID_LIBRARIAN_QUEUE`, `ORCID_IDS_TABS`, `ORCID_LOOKUP`, `ORCID_LOOKUP_SEARCH` (404), a session (401), `isOrcidQueueTabVisible` (403, logged as `not_in_scope_get`), then the parameters (400). Reads `db.read`. `cache-control: private, no-store`. A View-as session may read.
- Both answers carry `canDecide`: see "Not this person from the card".
- **The person** must be in the queue's population (`QUEUE_SCHOLAR_WHERE`) and inside the viewer's scope (`scopedCwids`). Anyone else answers 404 `{"error":"not_found"}`, the same as a CWID nobody holds, and ORCID is not called.
- **Other people** an iD is stored for are cut exactly as the iD look-up cuts them: a unit administrator sees only people in their units who are in the queue's population. A person outside is in no field of the response.

### Not this person from the card (2026-12-06)

Step 2 of the plan's order of work. No new route, audit action, dismissal reason, migration or flag: it rides on `ORCID_LOOKUP_SEARCH`.

- **The button**: "Not this person" in the last cell of a row, in both tables (listed records and checked iDs), styled as on the To review card. Its accessible name is "Not this person: ORCID iD <iD>".
- **The write** is the To review card's single dismiss, unchanged: `POST /api/edit/orcid-queue/decide` with `{ cwid, orcid, decision: "dismiss" }` → `dismissPair`, which needs no evidence row. One `orcid_dismissal` row (reason `not_this_person`) and one `orcid_librarian_dismiss` audit row, as from the queue. The weekly runs never suggest the iD for the person again.
- **After it**: the row reads "Ruled out for this person", the words a stored ruled-out record has, is no longer rated, and no longer competes with the person's other records, so a record it held down is rated alone again. Under the button's place: "Marked not this person. It won't be suggested again. Undo". The row is changed from the card's own state, not re-read: the read replica may not have the write yet.
- **Undo** is a button on the row. It calls the existing `POST /api/edit/orcid-queue/undo` with `{ items: [{ cwid, dismissed: [<iD>] }] }`, exactly what the To review tab sends for one dismissal, so the same rules hold: the actor's own dismissal, within 15 minutes (`ORCID_UNDO_WINDOW_MS`). After it the row is as it was before: rated, a rival again, with its button. The Undo offer goes away after 15 minutes, and when the server refuses it (`undo_expired`, `state_changed`); the row then stays ruled out and says why. A failed write (`write_failed`) or any other refusal shows the error and keeps the offer, so it can be tried again. If the record was read again while it was ruled out ("Open to check", "Try again", the check box), that read says ruled out and carries no rating, so Undo puts back the row the card had before the decision; and for a minute after an Undo, a read that still says ruled out is taken for the read replica being behind and is not kept. The page's toast and the Z key are not used: they are the To review tab's state (its selection, its outcomes), and the look-up panel hides that tab.
- **Who is offered it**: the route answers `canDecide` on the card and on a checked iD, and the card shows no button without it. `canDecide` is the `decide` route's own rule: no View-as session (`viewAsWriteState`), and `queueWriteAccess` over the viewer's scope, so a superuser, or a unit administrator whose units cover the person. The client never works it out.
- **Which rows** (`canRuleOut`): not the iD on file for the person (the write answers 409 `on_file`; taking an iD off file is Remove on the person's editor, or Undo on the To review card for an email-confirmed one), not a record already ruled out, and not an iD ORCID has no record for or has merged into another, unless it is one of the person's open candidates. A listed record that was not read ("Open to check") or could not be read can be ruled out.
- **Failure**: a refusal or an error shows on that row (`role="alert"`, the queue's own wording for each code), nothing is marked, and the button works again. One write at a time: while one is in flight every "Not this person" and Undo on the card is disabled.
- **Next load**: the bounded cache holds ORCID's answers only. What is stored is read on every request, so a card opened again shows the record as ruled out from `orcid_dismissal`, with no call to ORCID. That row has no Undo: the offer belonged to the card that made the decision.
- **Limits**: the To review tab and the look-up list were loaded earlier, so a candidate ruled out from the card still shows as open there, and the card's status line still counts it, until the page reloads. Ruling it out again there is harmless (the write is an upsert). If the iD came onto file by verified email after the card loaded, the write takes it off file as it does in the queue; the row says "The iD is off file." and offers no Undo, because the undo route does not put it back.

### Send to the queue from the card (2026-12-06)

Step 3 of the plan's order of work. It rides on `ORCID_LOOKUP_SEARCH`: no new flag and no Prisma migration. One new audit action, which is an ENUM change in `scripts/sql/audit-log.sql`.

- **The button**: "Send to the queue" on a row, in both tables, above "Not this person". Its accessible name is "Send to the queue: ORCID iD <iD>". It is offered when the route says the viewer may decide (`canDecide`, the same rule as Not this person) and `canQueue` passes: the record was read and has a first look, and nothing is stored for the pair. So not a record ruled out for the person or one whose name differs (neither is rated), not the iD on file for them, not one of their open candidates, and not a record that was not read, could not be read, is deprecated or has no public record.
- **The write** is a third decision on the existing route: `POST /api/edit/orcid-queue/decide` with `{ cwid, orcid, decision: "queue", alongside? }`. It was added there, and not as a new route, because the route already makes every check this needs in the right order (session, View as refused, `queueWriteAccess` and the unit on the audit row) and Confirm from the card will need the same write beside `confirmPair` in one transaction. The other decisions' options (`replace`, `dismissOthers`, `noneOfThese`, `retireOthers`, `shared`) are a 400 with it.
- **Gates**: `ORCID_LIBRARIAN_QUEUE` (404), the shared preamble (401), then for this decision `ORCID_IDS_TABS`, `ORCID_LOOKUP` and `ORCID_LOOKUP_SEARCH` (404), View as (403 `impersonation_refused`), the scope (403 `not_in_scope`), the body (400). The three look-up flags are checked after the preamble because the decision is in the body, so a caller with no session gets 401 before 404. The person must be in the queue's population and in scope, else 404 `scholar_not_found` with ORCID not asked.
- **The server rates the record itself.** The body carries the pair and nothing about the evidence; a band or facts sent with it are ignored. The route reads the ORCID record through the look-up's client and its 10-minute cache (`loadFirstLookEvidence`, `lib/edit/orcid-lookup-search.server.ts`) and computes the first look with the same code the card's route uses.
- **Rivals**: the card names, in `alongside` (at most 25 iDs), the other rated records it shows that share 3 or more of the person's papers (`rivalsOf`). The server reads each of those the same way and counts one as a rival only when its own read finds the shared papers, the name does not differ, and the iD is not ruled out for the person. A rival that cannot be read just now is not counted. With a rival, the stored row has `competitor` true, the rivals in `competitor_orcids` and in the detail, and the contested band, as the card showed. With none: `competitor` false and empty lists. `competitor_cwids` is always empty: a first look compares no other scholar.
- **What is written**, in one transaction on the writer (`queueFromLookup`, `lib/edit/orcid-queue.server.ts`):
  - an `orcid_candidate` row with the new source `librarian_lookup` ("Added by a librarian from look-up"), `source_detail` the CWID of who added it and `synced_at` when. Those two are what Undo checks; the CWID is never shown and is left out of the profile editor's data.
  - the pair's `orcid_candidate_evidence` row: the first-look band, `inst_match`, `history_match`, `email_verified`, `name_agrees`, `shared`, `works_total` and `new_works` from the record, the five newest works that are not the person's (ReCiter status null: not read), `on_file` false, `computed_at` now, and `evidence_detail` in the shape the queue card reads (names, institutions, emails, shared papers, competitors, `sources`) with `firstLook: true`. It has no `workStatus`, `byline`, `titles` or `rpmRejected`: a first look reads none of them.
  - an `orcid_pair_seen` row when the pair has none.
  - one audit row, action `orcid_librarian_queue_add`, target the scholar: who, the iD (`queued`), the source, the band, `first_look`, and the facts as counts and flags (`evidence`, the shape the confirm and dismiss rows carry), plus the unit for a unit administrator. `scholar.orcid` is not changed.
- **Refusals**, each with nothing written: 409 `already_on_file` (the iD is on file for the person); 409 `dismissed` (ruled out for them: undo that first); 409 `already_candidate` (already an open candidate from another source); 409 `name_differs` (the weekly run would give the pair no row); 409 `no_orcid_record` (deprecated, or no public record); 500 `orcid_unavailable` when ORCID does not answer for the record. That last one is a 500 with its own code, not a 503: CloudFront replaces the body of a 502, 503 or 504 (`editError`). The on-file, ruled-out and candidate checks are read on the writer inside the transaction, not from the replica.
- **A repeat** (a second click, or another person sending a pair that is already there as a first look) writes nothing and answers 200 with `already: true`. The card then shows the row as in the queue with no Undo, since the add is not this click's. Two requests for one pair in the same instant each write the rows once (their primary keys) and may each write an audit row; the card sends one write at a time.
- **After it**: the row reads "In To review for this person" under the iD, keeps its rating, loses the button, and a line under the row says "In the queue · added just now. Open in To review · Undo". "Open in To review" is the look-up's own way in (`openFromLookup`): the look-up closes and the To review list is read again when the person is not in it, or when the card changed their queue. The card tells the page each time one of its writes goes through (Send to the queue, Not this person, or an Undo of either; `onChanged`). On the way out of the look-up, by "Open in To review", any Open button, a tab, the close button or Escape, the page drops the cards it had kept for those people and reads the list again, so the pair just sent is on the person's card and in their row's count. These reads come from the read replica, like every read of the queue. The row is changed from the card's own state, as for Not this person.
- **On To review**: the pair is an open candidate at once (`loadQueueState` needs only the evidence row). Its source reads "Added by a librarian from look-up" (the How discovered filter lists it too), and one line by the evidence label says "First look from look-up. The weekly run will rate it." on the scholar's evidence box, the candidate row and the compare card's column head (`FirstLookNote`, from `detail.firstLook`). Nothing else on those cards changed. It can be confirmed or ruled out there like any candidate. Bulk review takes no first look, WCM or Cornell Ithaca, whatever its band: the server floor (`bulkConfirmableMany`) refuses a pair whose detail has `firstLook` with the blocker `first_look` ("A first look from look-up, not yet rated by the weekly run"), and Bulk review counts the person under that reason. Once the weekly run has rated the pair it is judged like any other.
- **Undo**, within 15 minutes, on the row: `POST /api/edit/orcid-queue/undo` with `{ items: [{ cwid, queued: [<iD>] }] }`, a third list beside `confirmed` and `dismissed` on the existing route (`undoLibrarianDecision`). It removes what the add wrote and nothing else: the `librarian_lookup` candidate row, only if this actor wrote it (else `state_changed`) inside the window (else `undo_expired`); the evidence row only while it is still the first look; and the `orcid_pair_seen` row only when it dates from the same write. A candidate row from any other source stays, and so does an evidence row the weekly run has written since. It writes the existing `orcid_librarian_undo` audit row, with `unqueued`. For a minute after it, a read that still says the pair is a candidate is taken for the replica being behind.
- **The weekly runs** (checked in the code):
  - No mirror prunes a source it does not own, so the row stays. `etl/orcid-registry` deletes `source IN ownedSources()`, its own `orcid_*` values (`etl/orcid-registry/index.ts`, the mirror's delete pass); `etl/orcid-candidates` deletes `source IN sourcesToPrune()`, the five RPM-side values; `etl/identity` deletes `source = 'identity'`; `etl/infoed-biosketch` deletes its two biosketch values. Each also matches on `synced_at`, but only within its own sources.
  - `etl/orcid-evidence` takes its population from every `orcid_candidate` row whatever the source, so the next run scores the pair with everything a first look leaves out and upserts over the first-look row; the new row has no `firstLook`, so the line goes. If that run gives the pair no row (the record could not be read that week, was merged, or the name differs), the first-look row is deleted with the other stale rows and the pair leaves To review until a run scores it; the candidate row stays.
  - A pair sent while that run is under way: the run read its population before the send, so it has no row for the pair. Its mirror deletes only rows computed before it read the population (`populationReadAt`), not everything older than the mirror step, so the first-look row stays in To review and the next run scores it.
  - `planAutoConfirm` treats it as any other pair: in prod, where email auto-confirm is on, a pair the run rates "verified email", alone for the person and the iD, is confirmed by the run. Accepted by the owner.
  - The pair is not "found by name search only" (`isNameOnly` is false whenever `librarian_lookup` is among the sources), so the name-only cap, off today, would not hold it down. Accepted by the owner.
- **Elsewhere the source is read**: the coverage fold (`orcidVerdict`) counts the row as a candidate and never as strong, and it is not the second witness that makes a name-matched biosketch iD strong, so an add from the look-up never changes what a person is asked to confirm on their own editor.
- **Tests**: `tests/unit/orcid-lookup-queue.test.tsx` (the real `decide` and `undo` routes over an in-memory database: gates, each refusal, the rows and the audit row, the browser's evidence ignored, rivals, the repeat, `loadQueueState` and the rendered card, Undo), `tests/unit/orcid-lookup-search.test.tsx` (the button's rules and the row), `tests/unit/audit-action-enum.test.ts` (every `AuditAction` is in both `action` ENUM lists of `scripts/sql/audit-log.sql`).
- **Limits**: the look-up list and its status line were loaded earlier, so the person still reads "not in the queue" there until the look-up is run again. A first look that is contested on the card is stored contested only against the records the card named; the person's stored candidates the search did not list are compared by the weekly run.

### Confirm from the card (2026-12-06)

Step 4 of the plan's order of work. It rides on `ORCID_LOOKUP_SEARCH`: no new flag, no migration, no new audit action and no change to `scripts/sql/audit-log.sql`.

- **The button**: "Confirm" on a row, in both tables, above "Send to the queue". Its accessible name is "Confirm for <full name>: ORCID iD <iD>". It is offered when the route says the viewer may decide (`canDecide`) and `canConfirm` passes: the person has no iD on file, the record was read and has a first look, the pair is either not stored or one of the person's open candidates, the name on ORCID does not differ, and the iD is not on file for someone else. So not a record that is ruled out for the person, not read, unreadable, deprecated or without a public record, and not a stored candidate whose name shares neither a given name nor the surname with the person's (such a pair is rated because it is stored, and the server refuses it as `name_differs`), and not an iD the row lists as on file for another person (one iD, one person: the server refuses it as `held_by_other` or `on_linked_record`; the row still says "Also stored for someone else" and keeps "Not this person"). An iD that is only another person's open candidate, or ruled out for them, is offered. A unit administrator is not shown holders outside their units, so for such an iD the button is there and the server's refusal is what they see.
- **A person with an iD on file gets no Confirm on the card**, on any row. Replacing an iD on file is not done from here: the reviewer sends the record to the queue and decides it on the compare card in To review. Both answers of `GET …/lookup/person` carry `onFile` (the person has an iD on file, whichever it is), and the card does not work it out from its rows.
- **One more step when the first look is not Strong.** A first look is weaker than the weekly run's rating, so for a row that reads Moderate, Thin or Conflicting the button does not write. A line across the table under the row asks "Confirm this iD for <full name>? The first look rates it <label>." with Confirm and Cancel. It is on the row, not a browser dialog. Cancel sends nothing. A row that reads Strong writes at once. The label is the one the row shows, so a record held to Moderate by a rival record on the card is asked about.
- **Keyboard and focus in that step.** Opening the question moves focus to it (the row's Confirm is off while it is open); the question is a group named by its own sentence, so a screen reader reads it on arrival, and Confirm and Cancel are the next two stops. Escape, from the question or either button, is Cancel. After Cancel or Escape focus returns to the row's Confirm. The question stays up with its buttons off while the write is in flight; when the write has answered, focus goes to the row's Undo, or back to the row's Confirm when it was refused. Focus is moved only if closing the question left it nowhere, never away from a control the reviewer has gone to since.
- **The write** is a fourth decision on the existing route: `POST /api/edit/orcid-queue/decide` with `{ cwid, orcid, decision: "queue_confirm", alongside? }`. It is a new decision value and not the existing `confirm` because it needs the look-up's flags, the ORCID read and the `alongside` list that `queue` has, and must refuse `replace` and the other To review options (400); `confirm` keeps its meaning for To review untouched. It shares the `queue` branch of the route, so the gates, the body checks, the scope and the server's own read and rating of the record are the same code: 404 with any look-up flag off, 403 under View as or outside the scope, 404 `scholar_not_found`, 500 `orcid_unavailable`, 409 `no_orcid_record`, 409 `name_differs`. Nothing about the evidence is taken from the body.
- **One transaction** on the writer (`confirmFromLookup`, `lib/edit/orcid-queue.server.ts`), which calls the two existing writes and repeats nothing of either:
  - when the pair has no open evidence row, `queueFromLookup`, exactly as Send to the queue: the `librarian_lookup` candidate row, the first-look evidence row, the first-seen row and the `orcid_librarian_queue_add` audit row;
  - then `confirmPair`, exactly as Confirm on To review, without Replace: `scholar.orcid`, `orcid_confirmed_at`, `orcid_confirm_method` (`librarian`, or `unit_admin` for a unit administrator), `orcid_confirmed_by`, the recheck fields cleared, and the `orcid_librarian_confirm` audit row with its band and evidence snapshot.
  - A confirm from the card of a pair not yet in the queue therefore leaves the same rows and the same two audit rows as a send followed by a To review confirm (a test compares them). For a pair that was already an open candidate, from the weekly run or from an earlier send, only the confirm is written.
  - The profile is re-reflected after the commit, as after a To review confirm.
- **Refusals**, each with nothing written: every refusal of the two writes. 409 `already_on_file`; 409 `dismissed`; 409 `on_file_differs` (the person has another iD on file: the card does not offer the button then, so this is a person whose iD came onto file after the card loaded); 409 `held_by_other` and `on_linked_record` (another scholar record holds the iD); 409 `state_changed`. A confirm refused after the send's rows were written throws inside the transaction, so the candidate, evidence and first-seen rows and the send's audit row go with it: a failed confirm never leaves the pair in the queue.
- **The answer** is `{ decision: "queue_confirm", queued }`. `queued` says whether this call added the pair to the queue, which decides what its Undo removes.
- **A repeat** is refused as 409 `already_on_file` and writes nothing. The card sends one write at a time, and while one is in flight every decision control on the card is disabled and a second step cannot be opened.
- **After it**: the row reads "On file for this person" under the iD and "On file · confirmed just now. Undo" on a line under the row; the card's status line reads "iD on file · confirmed just now", and the header's "Open in …" button is shown only once it reads "Open in On file" (a person confirmed from an open candidate is no longer in To review, so that button goes); no row offers Confirm any more, and the confirmed row has no other decision. The other rows keep "Not this person" where it was offered, and "Send to the queue". The row is changed from the card's own state, as for the other two decisions, because the read replica may not have the write yet.
- **Undo**, within 15 minutes, on the row: the existing `POST /api/edit/orcid-queue/undo`, one item, `{ cwid, confirmed: <iD>, queued: [<iD>] }` when the confirm added the pair and `{ cwid, confirmed: <iD> }` when the pair was already a candidate. `undoLibrarianDecision` already takes both lists for one scholar in one transaction, so nothing was added to it: the iD comes off file as the To review Undo takes it off (the actor's own queue confirm, inside the window), and with `queued` the send's rows go as the Send to the queue Undo removes them. Either part refused refuses both. One `orcid_librarian_undo` audit row, with `unconfirmed` and, when it applies, `unqueued`. The person is then as before the click: no iD on file, and the pair either out of the queue or still the candidate it was. The offer ends after 15 minutes and when the server refuses it (`undo_expired`, `state_changed`); the iD then stays on file. For a minute after an Undo, a read that still says the iD is on file is taken for the replica being behind.
- **Audit**: no new action. The confirm row's snapshot carries `firstLook: true` whenever the evidence it was made on was a first look (see "Evidence snapshot on each decision"), which is every confirm from the card of a pair the weekly run has not rated, and also any confirm or Not this person made on To review for such a pair.
- **Tests**: `tests/unit/orcid-lookup-queue.test.tsx` (the real `decide` and `undo` routes over an in-memory database whose transaction rolls back: gates, each refusal including a confirm that fails after the send, the rows and both audit rows, equality with send-then-confirm, an existing candidate, the repeat, Undo in both cases, the snapshot marker from the card and from To review) and `tests/unit/orcid-lookup-search.test.tsx` (`canConfirm`, where the button is and is not, the second step and its focus and Escape, the row and header after it, the list read again, Undo, a refusal, one write at a time, the column widths, the ruled-out chip).
- **Limits**: the route reads the ORCID record even when the pair is already a candidate, because whether the send is needed is known only inside the transaction; the record is nearly always in the 10-minute cache from the card's own read, and when ORCID does not answer the confirm is refused (`orcid_unavailable`) and the pair can be confirmed on To review. Every decision on the card, and every Undo, reads the look-up list again (`GET …/lookup`, the list staying up meanwhile), so the person's status line and action in the list, and the card's header, follow the decision; a read that reaches the replica before the write does still shows the old status until the next read. The page also reads the To review lists again on the way out of the look-up. A card opened again shows the iD as on file from what is stored, with no Undo: the offer belonged to the card that made the decision.
- **Not in this step**: replacing an iD on file from the card; "Also mark the others Not this person" with the confirm; anything for people not in Scholars.

### Failure

- **The name search fails** (timeout, 5xx, any error on every query): the card says "ORCID did not answer just now, so the search by name could not run. You can still check a specific iD below.", with "Search again". The check box stays usable, the list on the left and the rest of the page are untouched, and the route still answers 200.
- **One of the searches fails**: the card lists what the others found and says "ORCID did not answer every search, so this list may be short." That result is not cached.
- **A record fails**: its row reads "Could not read this record just now", keeps the name and institutions from the search result (also when "Open to check" or "Try again" fails, or answers deprecated or not found), and has "Try again". A checked iD that is not in the list and could not be read shows no name, and claims nothing about one. The other rows are unaffected.
- **A check fails**: "We couldn't check that iD just now. Try again." under the box.

### Mockup elements left out

- The decision bar (Best match, Z to undo): "Confirm", "Send to the queue" and "Not this person" are buttons for each row, on one line under it (since 2026-12-06; stacked in the last column they made every row about 150px tall, and that column cannot hold three side by side at a 1280px window). Each has its Undo on the row.
- The "iD on byline" column: a first look cannot read bylines.
- "Scored like the queue." after the search line: it is not; the line naming what was not checked stands there instead.
- The five-step evidence meter and the shared-works bar: the label and the "n of m" count carry the same facts.
- "31 publications" in the header: a count must open its list, and the card has no publication list to open. "View profile" is there.
- "her" in the headings: Scholars holds no pronoun, so the card says "them".
- The lock icon beside a person with an iD on file, and the selected row's side bar: the row is marked `aria-current` and keeps its status line.
- The queue's full evidence card inside an open row: the open row shows the first look's own facts, which are a subset.

### Limits

- A person whose names hold no full given name with a family name (initials only, or one word) is not searched: the route answers `search.state: "no_name"` without calling ORCID, and the card says "ORCID was not searched by name: the names we hold for this person have no full given name with a family name. You can still check a specific iD below." in place of the count and the "Searched ORCID just now" line. The check box is the way in.
- A common name returns more than 25 records and the right one may not be among them. The check box is the way in.
- An affiliated hit is listed before a better-agreeing unaffiliated one, by design.
- Anonymous calls share ORCID's public rate pool. A card costs at most 4 searches and 10 record reads, in two parallel rounds, so up to about 16 seconds when ORCID is slow.
- Shared works are listed up to 100 per record; the count is the full number.

## Who may change an iD on file (step 6, 2026-12-07)

- **An iD the person vouched for** (`self`, `proxy`, `authenticated`): nobody replaces it here, librarians included. `confirmPair` with `replace` refuses it with 409 `confirmed_by_person`, as Remove already did. The card's `onFile.lockedTo` is `person`, and To review shows the reason in place of "Replace with this iD".
- **An email auto-confirm** (`email_verified`): a librarian's to undo, replace or remove. For a unit administrator the server refuses To review's Undo (`dismissPair`), Replace (`confirmPair`) and On file's Remove and Move (`removeOnFile`) with 409 `librarian_only`. Still correct is still theirs. `onFile.lockedTo` is `librarian` for a scoped viewer only, and the UI says "Only a librarian can …" in place of the buttons.
- A unit administrator may Replace any other iD on file for a person in their units.

## Scope line (step 6, 2026-12-07)

A unit administrator sees "Every count is for <unit>." under the intro: the units picked in the Unit filter, else every department, division, center and institution they administer. With a single unit and no divisions under it there is nothing to pick, so the Unit and Institution filters are dropped; with several, the Unit filter is the switcher. Core-only administrators still do not get the page (deferred).

## Flag for the library (step 6, 2026-12-07)

`ORCID_UNIT_ADMIN_FLAG` (staging on, prod off). A unit administrator asks the librarians to look at an iD tied to someone outside their units, without learning who that is.

### Where the button is

- To review: the first "Someone outside your units" competitor row of the card.
- On file: the first "Someone outside your units is a strong match" line.
- The look-up's person card: a record on file for someone outside their units says "On file for someone outside your units", offers no Confirm (it would be refused as held by another, `heldOutside`), and offers the flag.
- Not on the iD look-up: it has no in-unit person to tie the flag to. It shows the line only.
- Shown only to a unit administrator (`FlagView`: the flag on, `data.scoped`, not View as).

### The write

- `POST …/decide { cwid, orcid, decision: "flag", note? }`; `note` at most 60 characters, whitespace folded. Scope is checked on `cwid`, the in-unit person. `flagForLibrary` writes one `orcid_candidate` row for that person (source `unit_admin_flag`, `source_detail` `<actor>|<note>`, `synced_at` now) and an `orcid_unit_admin_flag` audit row. Nothing is written for the person outside. Refused: 409 `dismissed`. A repeat updates the note and time; a second administrator's flag replaces the first's.
- Undo: `POST …/undo { items: [{ cwid, flagged: [orcid] }] }`, the actor's own row inside the undo window, audited as `orcid_librarian_undo` with `unflagged`.
- No mirror owns the source, so the ETL prune (`RPM_SOURCES` only) never removes it.

### What the librarians see

- To review: "Flagged for the library by a unit administrator: “note”" on the card (`row.flagged`). A pair not yet scored joins To review with the next weekly evidence run, which reads every candidate row.
- On file: the reason `flagged`, first in order, with its own Why chip (shown only while a row has it). It counts only a flag newer than the confirm, and a flag newer than Still correct opens the row again.

### A flag is never evidence

- `orcidVerdict` drops it, so it is no suggestion on the person's own page, in the email campaign or in coverage, and `lib/api/edit-context.ts` does not list it.
- `isNameOnly`, `isAuthorshipBylineOnly` and the card's "N sources agree" ignore it (`evidenceSources`), so a name-only pair stays out of bulk confirm. The On file reasons ignore it for "no source left".

## Not in Scholars: Confirm and Not them (step 7, 2026-12-08)

`ORCID_NOT_IN_SCHOLARS_DECIDE` (staging on, prod off). Librarians only; unit administrators still do not see this list.

### Where the iD goes

- `person_orcid` (cwid key, `orcid` unique, `confirmed_at`, `confirmed_by`, `method` `librarian`): the iD of a person with no scholar row. Never on a public page, never pushed to WCM Identity (`etl/orcid-push` reads `scholar.orcid` only).
- `person_orcid_dismissal` (`(cwid, orcid)`, `dismissed_at`, `dismissed_by`, `reason` `not_this_person`): "Not them". `orcid_dismissal` cannot hold these: it has a foreign key to `scholar`.
- The weekly sweep keeps writing `person_orcid_candidate`; the list reads both tables and leaves out what was decided before the visit.

### The write

- `POST /api/edit/orcid-queue/not-in-scholars/decide { cwid, orcid, decision }`, decision `confirm`, `dismiss`, `undo_confirm` or `undo_dismiss` (`decidePersonOrcid`). A superuser, not View as. One transaction with its audit row: entity `person_orcid`, actions `orcid_librarian_confirm`, `orcid_librarian_dismiss`, `orcid_librarian_undo`.
- Refused, nothing written: 404 `not_in_queue`; 409 `dismissed`, `already_on_file`, `on_file_differs`, `competing` (another of the person's iDs is still open: rule it out first), `held_by_other`, `on_linked_record`, `undo_expired` (Undo is the actor's own decision inside 15 minutes).

### One iD, one holder

`assertOrcidFree` refuses an iD in `person_orcid` for another CWID, so every scholar confirm path (To review, bulk, the look-up card, Move, ORCID Connect) refuses it as `held_by_other`. `POST /api/edit/orcid` (the `/edit` add) refuses it the same way. The same CWID is not another holder: an alum who comes back keeps their iD (step 7 PR 2 offers it in To review).

### The look-up

A librarian sees "On file, not in Scholars · confirmed by a librarian · <date>" for the holder and "Not them (not in Scholars)" under Ruled out. A unit administrator sees only "On file for someone outside your units".

## Not in Scholars for unit administrators (step 7 PR 3, 2026-12-09)

`ORCID_NOT_IN_SCHOLARS_UNIT` (staging on, prod off) opens the list to unit administrators, narrowed to the people their units reach (`lib/edit/orcid-not-in-scholars-scope.server.ts`). A person is reached by any of:

- Program: their `student_phd_program` program names a student program unit (by name, inside `STUDENT_PROGRAM_DEPT_NAMES`). An `MP*` program code, or a PhD advisor or AOC row of program type MD-PhD, reaches the MD-PhD Program.
- Mentor: a PhD, postdoc or AOC mentor the admin reaches as a scholar.
- Former scholar: the department or division on the soft-deleted scholar row.

A department grant covers its divisions. On staging (12-09) the rule reaches 623 of 696 people; the rest stay with librarians.

A unit administrator sees open pairs only, and a mentor by name only (no CWID). Confirm and Not them follow `ORCID_NOT_IN_SCHOLARS_DECIDE`; the write route re-derives the reach (403 `not_in_scope` otherwise), records method `unit_admin`, and the audit row names the unit (the granted one, or the mentor's). There is no Flag for the library here.

## Former and alumni: the rated tab (2026-12-17)

The Not in Scholars tab is now "Former and alumni". Files, flags, routes and the `nis` mode keep their names, and the look-up still groups people as "Not in Scholars". This replaces the table described in the 2026-12-04 section.

- **Rating**: each pair shows its weekly rating from `person_orcid_evidence` (Strong, Moderate or Weak; the rule is in `etl/orcid-evidence/former.ts`). A pair matched since the last run reads "Not rated yet".
- **Evidence** replaces the Papers with a mentor, Institutions and full name / initial only columns. It says which of department and dates agree with the record's WCM line, opens the shared papers, and says when only an initial agrees or when the evidence fits someone else, or another iD, just as well.
- **Also rated Strong for**: an active profile the queue itself rates Strong for the same iD (often one person with a CWID and a NetID). A unit administrator sees that name without its CWID.
- **Filters**: Rating and Who. The Given name filter is gone, and initial-only matches are no longer hidden: they are never Strong, so they sort lower.
- **Who**: "Former scholars" reads "Faculty and staff who left", and a row reads "Left 2024 · Nephrology". Someone with a current appointment and no profile reads "No longer in Scholars".
- **Counts** are of open matches (one person with one iD), on the tab and in the table. They were of people.
- **Bulk confirm** (superusers only): tick boxes on open Strong matches with no competing iD, and one at the top for all of them under the current filters. A match sent from Publication Manager, or whose iD an active profile also rates Strong for, has no box. `POST /api/edit/orcid-queue/not-in-scholars/bulk-confirm { pairs, undo? }`, at most `ORCID_BULK_MAX` pairs a request, checks each pair again (`assertPersonBulkConfirmable`) and writes it as a single Confirm, in its own transaction, with `bulk: true` on the audit row. Refused pairs stay on the list with the reason. "Undo all" takes back the actor's own confirms for 15 minutes.

## Cornell Ithaca: the NetID vouches for a differing given name (2026-12-22)

An Affiliation Manager pair (Cornell's own NetID to iD list) is Strong when nobody competes and the names agree. The names often differ only because the person goes by a nickname or a chosen English name. A NetID starts with the initials of the name on file at Cornell, so the pair now also rates Strong when the surname agrees and the NetID's first and last letters are the initials of the record's given and family names (`netidFitsRecord`, stored as `evidence_detail.netidFits`).

- On prod 2026-12-22, 104 open Affiliation Manager pairs showed a surname and failed the name check. The rule takes 95. Where our given name and the record's start with different letters (38 pairs), the NetID fits the record in 37.
- `name_agrees` stays false and the card still says the given name differs, with "The NetID fits the name on ORCID".
- Bulk review still refuses a name that does not agree, so these are confirmed one at a time.
- Not for a record with no public surname, a web-page pair, or any other source.

## One person, two records (CWID and NetID)

Someone with an active WCM record and a Cornell Ithaca record has one iD, kept on the CWID. `lib/edit/linked-records.ts` is the one definition of the link: a `known` row of `scholar_identity_link` (weekly), or the NetID ED lists on the scholar (`scholar.netid`, nightly). `strong` and `possible` matches never count, and a NetID two CWIDs claim is left alone.

- **Evidence run**: the NetID row's candidates are scored under the CWID, and a verified email on the Cornell address counts. An iD verified only through the Cornell address is never auto-confirmed. An iD ruled out on the NetID row is not carried over.
- **Queue**: one entry, under the CWID, which shows the NetID and can be searched by it. The Cornell record has none, so a Cornell unit administrator who does not reach the CWID no longer sees the person in To review.
- **Confirm**: on the CWID it also takes the iD off the person's Cornell record if it is on file there (its own audit row, `orcid_set` with `kept_on_cwid`; no dismissal). On the Cornell record it is refused, 409 `kept_on_cwid`. Undo leaves the person undecided, in the queue under the CWID.
- **Coverage**: the Cornell record counts as having the CWID's iD, or the CWID's open suggestion.
- **Look up**: a NetID, or a name that matches both records, gives one line, the CWID's, with the NetID beside it. A viewer who does not reach the CWID sees the Cornell record with "Reviewed under this person's WCM record".
- **When the CWID record goes inactive** the link stops counting and the Cornell record is reviewed on its own again. When ED retires the CWID (`deleted_at`), the nightly `etl:ithaca-roster` first copies its confirmed iD, how it was confirmed, and the iDs ruled out to the NetID's row (`etl/ithaca-roster/carry-orcid.ts`; audit row `orcid_set` with `carried_from_cwid`). It works whichever campus owns that row, so a merge of CWIDs and NetIDs that keeps the NetID keeps the decisions. Not carried: an iD nobody confirmed, one ruled out for the NetID after it was confirmed, one another person holds, and anything when the NetID row already has an iD or two CWIDs claim the NetID.
