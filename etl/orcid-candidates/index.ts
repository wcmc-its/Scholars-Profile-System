/**
 * RPM ORCID candidates → `orcid_candidate`. Mirrors, from ReciterDB, the ORCID
 * iDs the ReCiter Publication Manager holds per WCM person that SPS does NOT
 * treat as asserted:
 *
 *   - `pubsource_orcid_person` where `confidence_type = 'inferred'` and the key
 *     is a CWID → `source = 'rpm_inferred'`, with `articles_accepted` /
 *     `articles_rejected` (how many of the person's accepted / rejected RPM
 *     articles carry that ORCID on their PubMed author record).
 *   - The NetID rows (`source_provided`, the Cornell library's Affiliation Manager
 *     map) → `source = 'cornell_affiliation_manager'` on Cornell Ithaca rows only,
 *     when ITHACA_ORCID_CURATION is "on" (Ithaca ORCID plan, step 2). Off, the
 *     source reads empty and the delete pass removes its rows.
 *   - `pubsource_web_orcid_inference` live rows (Cornell web-page inferences, ReCiterDB
 *     webPageOrcid.py) → `source = 'web_page_seed'` on Cornell Ithaca rows only, with
 *     `articles_accepted` = the inference's votes, when ITHACA_WEB_SEED_ORCID is also "on"
 *     (Ithaca ORCID plan, step 5). `source_detail` names the kinds of page the voting
 *     papers were listed on (Cornell profile, lab / personal site, CV), from the
 *     inference's evidence_json and `pubsource_web_page.kind`.
 *   - `admin_orcid` → `source = 'rpm_admin'` (hand-entered by an RPM admin;
 *     frozen since RPM stopped writing it 2026-04-05, and SPS never writes it).
 *     A row SPS's Remove deleted comes back here every morning; readers drop
 *     it via `orcid_dismissal` (`withoutDismissed`), so the mirror stays a
 *     plain copy of the source.
 *   - `authorship_review` (candidate authorships awaiting a curator) → `source =
 *     'authorship_byline'`, when ORCID_AUTHORSHIP_BYLINE is "on": an iD printed on
 *     at least one open row, held by nobody, whose rows point at exactly one person
 *     (`authorshipBylineCandidates`). WCM and Cornell Ithaca rows alike, so it does
 *     not wait on the Ithaca switches. A lead for a librarian to check, never
 *     evidence on its own: `articles_accepted` stays 0 and the counts go to
 *     `source_detail` as words. Off, the source reads empty and the delete pass
 *     removes its rows. Not ready (table, column or grant absent), a failed read or
 *     an empty one: logged, its existing rows are left as they are, and the other
 *     sources still mirror.
 *   - `rpm_orcid_proposal` (pairs a Publication Manager curator sent to Scholars
 *     from the /authorships ORCID panel) → `source = 'rpm_proposal'` for a live
 *     (not soft-deleted) scholar, when ORCID_RPM_PROPOSAL is "on". Anyone else's
 *     proposal goes to the Not in Scholars list instead (`rpm-proposal.ts`:
 *     `person_orcid_proposal`, `person_orcid_candidate` kind `reciter_person`).
 *     Off, the source reads empty and the delete passes remove its undecided
 *     rows. Not ready or a failed read: logged, its rows are left as they are.
 *
 * Full mirror each run for its own source values (`rpm_inferred` / `rpm_admin`):
 * rows RPM no longer has are deleted, so the table never accumulates a retracted
 * candidate. The table key is (cwid, orcid, source), so `etl/orcid-registry`'s
 * `orcid_*` row for the same person and iD sits beside ours — neither mirror
 * ever overwrites the other's row, and the delete pass is scoped to our sources.
 * Within this mirror one row per (cwid, orcid, source) — an admin row and an
 * inferred row for the SAME iD both survive, so the "seen on N of your accepted
 * publications" evidence is still there after the iD is confirmed (the
 * Identifiers & Profiles card shows it under the on-file iD) and a strong
 * inference is still there the morning after the admin row is removed. The
 * verdict (`orcidVerdict`) reads the admin row as asserted regardless. A pair
 * that disappears from the source leaves its stale row to the delete pass.
 * Only cwids that exist in `scholar` are written (FK); the rest are
 * counted. `scholar.orcid` (WCM Identity) is untouched — this table is read by
 * `/edit/orcid-coverage` only.
 *
 * It also fills the missing names in `student_phd_program` (`student-names.ts`), which
 * the weekly registry sweep matches on.
 *
 * Usage: `npm run etl:orcid-candidates`. Runs on the sources task family
 * (needs `SCHOLARS_RECITERDB_*`).
 */
import { db } from "../../lib/db";
import { closeReciterPool, withReciterConnection } from "@/lib/sources/reciterdb";
import { withEtlRun } from "@/lib/etl-run";
import { assertSourceVolume } from "@/lib/etl-guard";
import { readAuthorshipReview } from "../orcid-authorship-impact/source-guard";
import { fetchRecord, initOrcidAuth } from "../orcid-registry/orcid-api";
import {
  isRpmProposalEnabled,
  mirrorPersonProposals,
  type Proposal,
  proposalDetail,
  type ProposalStore,
  readProposals,
  RECITER_PERSON_KIND,
  RPM_PROPOSAL_SOURCE,
  splitProposals,
  toProposals,
} from "./rpm-proposal";
import { fillStudentNames } from "./student-names";

const ORCID_PATTERN = /^\d{4}-\d{4}-\d{4}-\d{3}[\dX]$/;
const BATCH = 500;
/** The source values this mirror owns; the delete pass never touches any other. */
const RPM_SOURCES = [
  "rpm_inferred",
  "rpm_admin",
  "cornell_affiliation_manager",
  "web_page_seed",
  "authorship_byline",
  "rpm_proposal",
];
/** Ithaca sources: matched to `campus = 'ithaca'` rows only. */
const ITHACA_SOURCES = new Set<string>(["cornell_affiliation_manager", "web_page_seed"]);
/** 370 live inferences on the 2026-11-21 dry run; a short read would silently drop them. */
const WEB_SEED_FLOOR = 200;
/** 6,620 NetID rows on 2026-11-16; a short read would silently drop Ithaca seeds. */
const AFFILIATION_MANAGER_FLOOR = 5_000;

export type SourceRow = {
  cwid: string;
  orcid: string;
  source:
    | "rpm_inferred"
    | "rpm_admin"
    | "cornell_affiliation_manager"
    | "web_page_seed"
    | "authorship_byline"
    | "rpm_proposal";
  articlesAccepted: number;
  articlesRejected: number;
  sourceUpdatedAt: Date | null;
  /** web_page_seed (see `webPageDetail`) and authorship_byline (see `authorshipBylineDetail`). */
  sourceDetail?: string | null;
};

export type InferredRow = {
  personIdentifier: string;
  orcid: string | null;
  articles_accepted: number | null;
  articles_rejected: number | null;
  updated_at: Date | string | null;
};
export type AdminRow = { personIdentifier: string; orcid: string | null };
export type NetidRow = { personIdentifier: string; orcid: string | null; updated_at: Date | string | null };
/** A live `pubsource_web_orcid_inference` row (ReCiterDB webPageOrcid.py). */
export type WebSeedRow = {
  netid: string;
  orcid: string | null;
  votes: number;
  inferred_at: Date | string | null;
  /** [{doi, pages: [{url}]}] for the papers that voted for this iD. */
  evidence_json?: string | null;
};

/** `pubsource_web_page.kind` → the words a reviewer reads. `pubs` is the Publications page
 *  followed from a lab or personal site (ReCiterDB web seeds step 3). */
const PAGE_KIND_WORDS: Record<string, string> = {
  profile: "Cornell profile",
  lab: "lab site",
  personal: "personal site",
  pubs: "lab or personal site",
  cv: "CV",
};
const PAGE_KIND_ORDER = ["profile", "lab", "personal", "pubs", "cv"];

/** Page URLs in an inference's evidence_json; [] when absent or malformed. Pure. */
export function evidencePageUrls(evidenceJson: string | null | undefined): string[] {
  try {
    const ev = JSON.parse(evidenceJson ?? "[]") as Array<{ pages?: Array<{ url?: unknown }> }>;
    return [...new Set(ev.flatMap((d) => (d.pages ?? []).map((p) => String(p.url ?? ""))).filter(Boolean))];
  } catch {
    return [];
  }
}

/** Page kinds → "Cornell profile, lab site and CV"; null when none are known. Pure. */
export function webPageDetail(kinds: Iterable<string | null | undefined>): string | null {
  const have = new Set([...kinds].filter((k): k is string => !!k && k in PAGE_KIND_WORDS));
  const words = [...new Set(PAGE_KIND_ORDER.filter((k) => have.has(k)).map((k) => PAGE_KIND_WORDS[k]))];
  if (words.length === 0) return null;
  return words.length === 1 ? words[0] : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

/** Source rows → candidate rows: trims, lowercases the cwid, drops malformed ORCIDs. Pure. */
export function toCandidates(
  inferred: InferredRow[],
  admin: AdminRow[],
  affiliationManager: NetidRow[] = [],
  webSeed: WebSeedRow[] = [],
  pageKind: Map<string, string> = new Map(),
): { rows: SourceRow[]; invalid: number } {
  const rows: SourceRow[] = [];
  let invalid = 0;
  for (const r of inferred) {
    const orcid = String(r.orcid ?? "").trim();
    if (!ORCID_PATTERN.test(orcid)) {
      invalid++;
      continue;
    }
    rows.push({
      cwid: String(r.personIdentifier).trim().toLowerCase(),
      orcid,
      source: "rpm_inferred",
      articlesAccepted: Number(r.articles_accepted ?? 0),
      articlesRejected: Number(r.articles_rejected ?? 0),
      sourceUpdatedAt: r.updated_at ? new Date(r.updated_at) : null,
    });
  }
  for (const r of admin) {
    const orcid = String(r.orcid ?? "").trim();
    if (!ORCID_PATTERN.test(orcid)) {
      invalid++;
      continue;
    }
    rows.push({
      cwid: String(r.personIdentifier).trim().toLowerCase(),
      orcid,
      source: "rpm_admin",
      articlesAccepted: 0,
      articlesRejected: 0,
      sourceUpdatedAt: null,
    });
  }
  for (const r of affiliationManager) {
    const orcid = String(r.orcid ?? "").trim();
    if (!ORCID_PATTERN.test(orcid)) {
      invalid++;
      continue;
    }
    rows.push({
      cwid: String(r.personIdentifier).trim().toLowerCase(),
      orcid,
      source: "cornell_affiliation_manager",
      articlesAccepted: 0,
      articlesRejected: 0,
      sourceUpdatedAt: r.updated_at ? new Date(r.updated_at) : null,
    });
  }
  for (const r of webSeed) {
    const orcid = String(r.orcid ?? "").trim();
    if (!ORCID_PATTERN.test(orcid)) {
      invalid++;
      continue;
    }
    rows.push({
      cwid: String(r.netid).trim().toLowerCase(),
      orcid,
      source: "web_page_seed",
      // The papers on the person's own web pages that carry the iD (the inference's votes).
      articlesAccepted: Number(r.votes ?? 0),
      articlesRejected: 0,
      sourceUpdatedAt: r.inferred_at ? new Date(r.inferred_at) : null,
      sourceDetail: webPageDetail(evidencePageUrls(r.evidence_json).map((u) => pageKind.get(u))),
    });
  }
  return { rows, invalid };
}

/** `authorship_review` rows grouped by iD, status and the people named on them. */
export type AuthorshipGroup = {
  orcid: string | null;
  status: string | null;
  resolution_cwid: string | null;
  top_cwid: string | null;
  top_given_match: string | null;
  n: number | bigint | string | null;
};

/** `ORCID_AUTHORSHIP_BYLINE`: exactly "on" reads the authorship_byline source. */
export function isAuthorshipBylineEnabled(): boolean {
  return process.env.ORCID_AUTHORSHIP_BYLINE === "on";
}

/** The sources the delete pass covers this run. An authorship_byline or
 *  rpm_proposal read that was not ready keeps its rows from the last good run. Pure. */
export function sourcesToPrune(keepAuthorshipByline: boolean, keepRpmProposal = false): string[] {
  return RPM_SOURCES.filter(
    (s) =>
      !(keepAuthorshipByline && s === "authorship_byline") &&
      !(keepRpmProposal && s === RPM_PROPOSAL_SOURCE),
  );
}

/** A live scholar's RPM proposals as `orcid_candidate` rows. Pure. */
export function proposalCandidates(proposals: readonly Proposal[]): SourceRow[] {
  return proposals.map((p) => ({
    cwid: p.cwid,
    orcid: p.orcid,
    source: "rpm_proposal" as const,
    // A curator's call on one paper, not a count of accepted papers.
    articlesAccepted: 0,
    articlesRejected: 0,
    sourceUpdatedAt: p.proposedAt,
    sourceDetail: proposalDetail(p),
  }));
}

/** What the card can say about an authorship_byline pair, as words (the counts are
 *  review rows, never accepted papers). At most 100 characters. Pure. */
export function authorshipBylineDetail(assigned: number, open: number, fullName = open): string {
  const pubs = (n: number) => (n === 1 ? "1 publication" : `${n} publications`);
  return assigned > 0
    ? `on ${pubs(assigned)} a curator assigned to this person; ${open} more waiting for review`
    : fullName >= open
      ? `on ${pubs(open)} waiting for review, where the full given name matches`
      : `on ${pubs(open)} waiting for review; the full given name matches on ${fullName}`;
}

/**
 * Grouped `authorship_review` rows → authorship_byline candidates. For each iD on
 * at least one open row that nobody has on file (`held`: bare, upper-case):
 *  A. the people curators assigned rows carrying the iD to (`resolution_cwid` on
 *     'assigned' / 'accepted' rows). Exactly one → that person; two or more → skipped.
 *  B. only when A names nobody: the top candidates of the OPEN rows whose full
 *     given name matches. Exactly one → that person; two or more → skipped.
 * Pure.
 */
export function authorshipBylineCandidates(
  groups: readonly AuthorshipGroup[],
  held: ReadonlySet<string> = new Set(),
): {
  rows: SourceRow[];
  invalid: number;
  alreadyOnFile: number;
  severalPeople: number;
  noPerson: number;
} {
  const person = (v: string | null) => String(v ?? "").trim().toLowerCase();
  const byOrcid = new Map<
    string,
    { open: number; assigned: Map<string, number>; fullName: Map<string, number> }
  >();
  let invalid = 0;
  for (const g of groups) {
    const orcid = String(g.orcid ?? "")
      .trim()
      .toUpperCase();
    const n = Number(g.n ?? 0);
    if (!ORCID_PATTERN.test(orcid) || !Number.isInteger(n) || n <= 0) {
      invalid++;
      continue;
    }
    let e = byOrcid.get(orcid);
    if (!e) byOrcid.set(orcid, (e = { open: 0, assigned: new Map(), fullName: new Map() }));
    const resolved = person(g.resolution_cwid);
    const top = person(g.top_cwid);
    if (g.status === "open") {
      e.open += n;
      if (top && g.top_given_match === "full") e.fullName.set(top, (e.fullName.get(top) ?? 0) + n);
    } else if (resolved && (g.status === "assigned" || g.status === "accepted")) {
      e.assigned.set(resolved, (e.assigned.get(resolved) ?? 0) + n);
    }
  }
  const out = { rows: [] as SourceRow[], invalid, alreadyOnFile: 0, severalPeople: 0, noPerson: 0 };
  for (const [orcid, e] of byOrcid) {
    if (e.open === 0) continue;
    if (held.has(orcid)) {
      out.alreadyOnFile++;
      continue;
    }
    const people = e.assigned.size > 0 ? [...e.assigned.keys()] : [...e.fullName.keys()];
    if (people.length !== 1) {
      if (people.length === 0) out.noPerson++;
      else out.severalPeople++;
      continue;
    }
    out.rows.push({
      cwid: people[0],
      orcid,
      source: "authorship_byline",
      // Review rows are not accepted papers: the tier and bulk rules read this
      // column as accepted papers, so it stays 0 and the counts are words.
      articlesAccepted: 0,
      articlesRejected: 0,
      sourceUpdatedAt: null,
      sourceDetail: authorshipBylineDetail(
        e.assigned.get(people[0]) ?? 0,
        e.open,
        e.fullName.get(people[0]),
      ),
    });
  }
  return out;
}

/** Keeps rows for known scholars, one per (cwid, orcid, source) — the table's
 *  key — so an admin row and an inferred row for the same iD coexist. Pure. */
export function mergeForScholars(
  rows: SourceRow[],
  scholars: Set<string>,
  ithaca: Set<string> = new Set(),
): { keep: SourceRow[]; noScholar: number } {
  const byKey = new Map<string, SourceRow>();
  let noScholar = 0;
  for (const r of rows) {
    // Each source matches its own campus: a NetID that equals some WCM CWID must
    // never land on the WCM row. authorship_review names WCM people by CWID and
    // Cornell Ithaca people by NetID in one column, and `scholar.cwid` is one key
    // space for both campuses (etl/ithaca-roster never writes an Ithaca row over a
    // WCM key), so that source matches a row on either campus.
    const known =
      r.source === "authorship_byline" || r.source === "rpm_proposal"
        ? scholars.has(r.cwid) || ithaca.has(r.cwid)
        : (ITHACA_SOURCES.has(r.source) ? ithaca : scholars).has(r.cwid);
    if (!known) {
      noScholar++;
      continue;
    }
    const k = `${r.cwid}|${r.orcid}|${r.source}`;
    if (!byKey.has(k)) byKey.set(k, r);
  }
  return { keep: [...byKey.values()], noScholar };
}

async function main(): Promise<number> {
  const ithacaOn = process.env.ITHACA_ORCID_CURATION === "on";
  let read: { rows: SourceRow[]; invalid: number } = { rows: [], invalid: 0 };
  let authorship: AuthorshipGroup[] = [];
  // Set when the authorship_byline read could not be trusted: its rows are kept.
  let keepAuthorshipByline = false;
  // ORCID_RPM_PROPOSAL: null when the read could not be trusted (rows kept); off reads [].
  const rpmOn = isRpmProposalEnabled();
  let proposals: Proposal[] | null = rpmOn ? null : [];
  await withReciterConnection(async (conn) => {
    const inferred = (await conn.query(
      `SELECT personIdentifier, orcid, articles_accepted, articles_rejected, updated_at
       FROM pubsource_orcid_person
       WHERE confidence_type = 'inferred' AND personIdentifierType = 'CWID'`,
    )) as InferredRow[];
    const admin = (await conn.query(
      `SELECT personIdentifier, orcid FROM admin_orcid`,
    )) as AdminRow[];
    const netid = ithacaOn
      ? ((await conn.query(
          `SELECT personIdentifier, orcid, updated_at FROM pubsource_orcid_person
           WHERE personIdentifierType = 'NetID' AND confidence_type = 'source_provided'`,
        )) as NetidRow[])
      : [];
    if (ithacaOn) {
      assertSourceVolume("orcid-candidates-affiliation-manager", {
        incoming: netid.length,
        floor: AFFILIATION_MANAGER_FLOOR,
      });
    }
    // Ithaca ORCID plan, step 5: web-page inferences, a separate switch so they can
    // stay off in prod until the hand-check (plan M3). Off, the source reads empty
    // and the delete pass removes its rows.
    const webSeedOn = ithacaOn && process.env.ITHACA_WEB_SEED_ORCID === "on";
    const webSeed = webSeedOn
      ? ((await conn.query(
          `SELECT netid, orcid, votes, inferred_at, evidence_json FROM pubsource_web_orcid_inference
           WHERE superseded_at IS NULL`,
        )) as WebSeedRow[])
      : [];
    const urls = [...new Set(webSeed.flatMap((r) => evidencePageUrls(r.evidence_json)))];
    const pageKind = new Map<string, string>();
    for (let i = 0; i < urls.length; i += BATCH) {
      const part = urls.slice(i, i + BATCH);
      const kinds = (await conn.query(
        `SELECT url, kind FROM pubsource_web_page WHERE url IN (${part.map(() => "?").join(",")})`,
        part,
      )) as Array<{ url: string; kind: string }>;
      for (const k of kinds) pageKind.set(k.url, k.kind);
    }
    if (webSeedOn) {
      assertSourceVolume("orcid-candidates-web-page-seed", {
        incoming: webSeed.length,
        floor: WEB_SEED_FLOOR,
      });
    }
    read = toCandidates(inferred, admin, netid, webSeed, pageKind);
    if (rpmOn) {
      // Never fatal: not ready or failed, this source's rows stay as they are.
      const got = await readProposals(conn);
      if (Array.isArray(got)) {
        const p = toProposals(got);
        proposals = p.rows;
        console.log(`rpm_proposal: ${p.rows.length} proposals read (${p.invalid} skipped: malformed or duplicate).`);
      } else {
        console.log(`rpm_proposal: SKIPPED (${got.notReady}); its rows are left as they are.`);
      }
    }
    if (isAuthorshipBylineEnabled()) {
      // Read last, and any failure (a timeout or a dropped connection, not only
      // "not ready") is this source's alone: the other sources still mirror.
      const got = await readAuthorshipReview(
        conn,
        ["byline_orcid", "status", "resolution_cwid", "top_cwid", "top_given_match"],
        async () =>
          (await conn.query(
            `SELECT byline_orcid AS orcid, status, resolution_cwid, top_cwid, top_given_match,
                    COUNT(*) AS n
               FROM authorship_review
              WHERE byline_orcid IS NOT NULL AND byline_orcid <> ''
              GROUP BY byline_orcid, status, resolution_cwid, top_cwid, top_given_match`,
          )) as AuthorshipGroup[],
      ).catch((err: unknown) => ({
        notReady: `read failed: ${err instanceof Error ? err.message : String(err)}`,
      }));
      // Not ready, failed, or an empty read (capture switched off): never a
      // reason to fail the run or to drop the rows the last good run wrote.
      keepAuthorshipByline = !Array.isArray(got) || got.length === 0;
      if (Array.isArray(got)) authorship = got;
      if (keepAuthorshipByline) {
        console.log(
          `authorship_byline: SKIPPED (${Array.isArray(got) ? "0 authorship_review rows carry an iD" : got.notReady}); its orcid_candidate rows are left as they are.`,
        );
      }
    }
  });
  if (authorship.length > 0) {
    const held = new Set(
      (
        await db.write.scholar.findMany({
          where: { deletedAt: null, orcid: { not: null } },
          select: { orcid: true },
        })
      ).map((s) =>
        String(s.orcid)
          .trim()
          .replace(/^https?:\/\/orcid\.org\//i, "")
          .toUpperCase(),
      ),
    );
    const byline = authorshipBylineCandidates(authorship, held);
    read = { rows: [...read.rows, ...byline.rows], invalid: read.invalid + byline.invalid };
    console.log(
      `authorship_byline: ${byline.rows.length} pairs (${byline.alreadyOnFile} iDs already on file, ${byline.severalPeople} pointing at several people, ${byline.noPerson} at nobody).`,
    );
  }
  // The live-scholar rule: a scholar row that is not soft-deleted (what scholar_active exports).
  const live =
    proposals && proposals.length > 0
      ? new Set(
          (
            await db.write.scholar.findMany({ where: { deletedAt: null }, select: { cwid: true } })
          ).map((s) => s.cwid.toLowerCase()),
        )
      : new Set<string>();
  let scholarProposals = 0;
  if (proposals) {
    const { scholar } = splitProposals(proposals, live);
    scholarProposals = scholar.length;
    read = { rows: [...read.rows, ...proposalCandidates(scholar)], invalid: read.invalid };
  }
  console.log(
    `ReciterDB: ${read.rows.length} candidate rows (${read.invalid} skipped: malformed ORCID).`,
  );
  if (read.rows.length === 0) {
    // Fail loud rather than wipe: an empty read is a source outage, not "nobody has an ORCID".
    throw new Error("0 candidate rows read from ReciterDB — refusing to mirror an empty source");
  }

  const rowsOn = async (campus: string) =>
    new Set(
      (await db.write.scholar.findMany({ where: { campus }, select: { cwid: true } })).map((s) =>
        s.cwid.toLowerCase(),
      ),
    );
  const { keep, noScholar } = mergeForScholars(
    read.rows,
    await rowsOn("wcm"),
    // authorship_byline and rpm_proposal match Cornell Ithaca rows whatever
    // ITHACA_ORCID_CURATION says (a live Ithaca scholar's proposal must not be
    // dropped as noScholar); off, the Ithaca-only sources read empty, so the set
    // changes nothing for them.
    ithacaOn || authorship.length > 0 || scholarProposals > 0
      ? await rowsOn("ithaca")
      : new Set(),
  );
  console.log(
    `${keep.length} rows for known scholars (${noScholar} rows for cwids not in scholar).`,
  );

  // Mirror: upsert everything, then delete what the source no longer has — scoped to
  // OUR sources so this never wipes `etl/orcid-registry`'s rows (or vice-versa).
  // `source` is part of the key, so an `orcid_*` row for the same (cwid, orcid)
  // is a different row and is never touched here.
  const now = new Date();
  for (let i = 0; i < keep.length; i += BATCH) {
    const batch = keep.slice(i, i + BATCH);
    await db.write.$transaction(
      batch.map((r) =>
        db.write.orcidCandidate.upsert({
          where: { cwid_orcid_source: { cwid: r.cwid, orcid: r.orcid, source: r.source } },
          create: { ...r, sourceDetail: r.sourceDetail ?? null, syncedAt: now },
          update: {
            articlesAccepted: r.articlesAccepted,
            articlesRejected: r.articlesRejected,
            sourceDetail: r.sourceDetail ?? null,
            sourceUpdatedAt: r.sourceUpdatedAt,
            syncedAt: now,
          },
        }),
      ),
    );
  }
  const { count: removed } = await db.write.orcidCandidate.deleteMany({
    where: { source: { in: sourcesToPrune(keepAuthorshipByline, proposals === null) }, syncedAt: { lt: now } },
  });
  const bySource = keep.reduce<Record<string, number>>(
    (m, r) => ((m[r.source] = (m[r.source] ?? 0) + 1), m),
    {},
  );
  console.log(
    `orcid_candidate mirrored: ${keep.length} rows (${JSON.stringify(bySource)}), ${removed} stale rows removed.`,
  );
  if (proposals) {
    if (proposals.some((p) => !live.has(p.cwid))) await initOrcidAuth().catch((err: unknown) => {
      console.warn(`rpm_proposal: ORCID token not fetched (${err instanceof Error ? err.message : String(err)}); reading anonymously.`);
    });
    const r = await mirrorPersonProposals(prismaProposalStore, proposals, live, now);
    console.log(
      `rpm_proposal: person_orcid_proposal replaced (${proposals.length} rows); person_orcid_candidate ` +
        `${r.created} created, ${r.removed} removed, ${r.keptDecided} decided kept; ` +
        `ORCID records ${r.fetched} fetched, ${r.fetchFailed} failed.`,
    );
  }
  // Last, so a failure here fails the run loudly with the mirror already written.
  await fillStudentNames();
  return keep.length;
}

const pairWhere = (pairs: Array<{ cwid: string; orcid: string }>) =>
  pairs.map((p) => ({ cwid: p.cwid, orcid: p.orcid }));

/** The person side of rpm_proposal against Prisma. */
export const prismaProposalStore: ProposalStore = {
  async replaceProposals(rows) {
    await db.write.$transaction(
      async (tx) => {
        await tx.personOrcidProposal.deleteMany({});
        for (let i = 0; i < rows.length; i += BATCH)
          await tx.personOrcidProposal.createMany({ data: rows.slice(i, i + BATCH) });
      },
      { timeout: 60_000, maxWait: 10_000 },
    );
  },
  async personRows(pairs) {
    const out = await db.write.personOrcidCandidate.findMany({
      where: { source: RPM_PROPOSAL_SOURCE },
      select: { cwid: true, orcid: true, source: true },
    });
    for (let i = 0; i < pairs.length; i += BATCH)
      out.push(
        ...(await db.write.personOrcidCandidate.findMany({
          where: { OR: pairWhere(pairs.slice(i, i + BATCH)), source: { not: RPM_PROPOSAL_SOURCE } },
          select: { cwid: true, orcid: true, source: true },
        })),
      );
    return out;
  },
  async decidedPairs(pairs) {
    const out = new Set<string>();
    for (let i = 0; i < pairs.length; i += BATCH) {
      const where = { OR: pairWhere(pairs.slice(i, i + BATCH)) };
      const [held, out2] = await Promise.all([
        db.write.personOrcid.findMany({ where, select: { cwid: true, orcid: true } }),
        db.write.personOrcidDismissal.findMany({ where, select: { cwid: true, orcid: true } }),
      ]);
      for (const d of [...held, ...out2]) out.add(`${d.cwid.toLowerCase()}|${d.orcid}`);
    }
    return out;
  },
  async createPersonRows(rows, now) {
    for (let i = 0; i < rows.length; i += BATCH)
      await db.write.personOrcidCandidate.createMany({
        data: rows.slice(i, i + BATCH).map((p) => ({
          cwid: p.cwid,
          orcid: p.orcid,
          personKind: RECITER_PERSON_KIND,
          source: RPM_PROPOSAL_SOURCE,
          // A curator matched the person by hand, not by name: never hidden as initial-only.
          givenAgrees: "full",
          mentorCopubs: 0,
          computedAt: now,
        })),
        // Alumni evidence that landed since the read wins the row.
        skipDuplicates: true,
      });
  },
  async removePersonRows(pairs) {
    let n = 0;
    for (let i = 0; i < pairs.length; i += BATCH)
      n += (
        await db.write.personOrcidCandidate.deleteMany({
          where: { source: RPM_PROPOSAL_SOURCE, OR: pairWhere(pairs.slice(i, i + BATCH)) },
        })
      ).count;
    return n;
  },
  async recordsToFetch(orcids, staleBefore) {
    const seen = new Map<string, Date>();
    for (let i = 0; i < orcids.length; i += BATCH)
      for (const r of await db.write.orcidRegistryRecord.findMany({
        where: { orcid: { in: orcids.slice(i, i + BATCH) } },
        select: { orcid: true, lastSeenAt: true },
      }))
        seen.set(r.orcid, r.lastSeenAt);
    return [
      ...orcids.filter((o) => !seen.has(o)),
      ...orcids.filter((o) => seen.has(o) && seen.get(o)! < staleBefore),
    ];
  },
  async saveRecord({ orcid, ...rest }, now) {
    // The weekly sweep bumps last_seen_at on every record it finds, so a row only
    // goes stale here when the sweep does not find it; then this run refreshes it.
    await db.write.orcidRegistryRecord.upsert({
      where: { orcid },
      create: { orcid, ...rest, firstSeenAt: now, lastSeenAt: now },
      update: { ...rest, lastSeenAt: now },
    });
  },
  fetchRecord,
};

// Run only when invoked directly (`npm run etl:orcid-candidates` / the nightly task) — the
// module is also imported by its unit test for the pure row transforms.
const isDirectInvocation =
  typeof process !== "undefined" &&
  process.argv[1] !== undefined &&
  import.meta.url === `file://${process.argv[1]}`;
if (isDirectInvocation) {
  withEtlRun("RPM-orcid-candidates", main)
    .catch((err) => {
      console.error(err);
      process.exit(1);
    })
    .finally(async () => {
      await db.write.$disconnect();
      await closeReciterPool();
    });
}
