/**
 * InfoEd ETL — Phase 4d. Grants from wc_infoedprod.dbo.* via the user's
 * 3-step query consolidated into a single CTE.
 *
 * Strategy:
 *   1. Run consolidated query once (no CWID filter) — returns all
 *      (cwid, Account_Number) pairs across all WCM faculty for active /
 *      expired / in-process awards, excluding those InfoEd flags Confidential.
 *
 * "In Process" is kept deliberately: those rows are real awards mid-setup, not
 * unfunded proposals. Verified 2026-07-14 against the funders' own records —
 * e.g. R35 GM152228 (NIGMS, active at WCM through 2028) and NSF 1817331 are
 * both In Process in InfoEd. Dropping them would delete live funding. The rows
 * that never arrive are filtered by step 2's null-date test, not by status.
 *   2. Filter result set to currently-active scholars in our local DB and
 *      drop rows with null start/end dates (per spec line 125).
 *   3. Reconcile the Grant table by externalId (create new / update
 *      changed / tombstone stale) — each row keeps its uuid PK, and the
 *      abstract/applId enrichment columns survive the run (#352).
 *
 * Role mapping from the query's Role column to our Grant.role values:
 *   PrincipalInvestigatorRole         -> 'PI'
 *   PrincipalInvestigatorSubawardRole -> 'PI-Subaward'
 *   CoPrincipalInvestigatorRole       -> 'Co-PI'
 *   CoInvestigatorRole                -> 'Co-I'
 *   KeyPersonnelRole                  -> 'Key Personnel'
 *
 * 'Co-PI' means a non-contact PD/PI, i.e. an NIH multiple-PI: InfoEd's
 * `Primary_PI_Flag` is `proppds.first_pd`, which marks the CONTACT PI only, so
 * every other PD/PI on a multi-PI award lands here. Downstream, `Co-PI` is a PI
 * (lib/api/data-quality.ts PI_ROLES) and two PI-ish CWIDs on one award raise
 * `isMultiPi`, which is what paints the "Multi-PI" pill and search facet.
 *
 * Funder = Orig_Sponsor (the original funding agency). Subward_Sponsor is
 * appended in parens when present (so the user sees "NIH (via Columbia)" etc.).
 *
 * Usage: `npm run etl:infoed`
 */
import { db, disconnect } from "../../lib/db";
import { assertPruneVolume, assertSourceVolume } from "../../lib/etl-guard";
import { closeInfoedPool, getInfoedPool } from "@/lib/sources/mssql-infoed";
import { canonicalizeSponsor } from "@/lib/sponsor-canonicalize";
import { repairEncodingOrNull } from "@/lib/text/repair-encoding";
import { coreProjectNum, parseNihAward } from "@/lib/award-number";
import { classifyByExternalId } from "@/lib/etl/reconcile";
import { reflectGrantSuppressions } from "@/lib/edit/search-suppression";
import { isConfidentialTitle } from "@/lib/grant-confidentiality";
import { fetchProjectPeriodsByCoreProjectNums } from "../nih-profile/fetcher";
import { syncFormerFacultyGrants } from "./former-faculty";
import {
  type GapStatus,
  missingField,
  nextGapStatus,
} from "@/lib/grant-date-gap";

type GrantRow = {
  CWID: string | null;
  Account_Number: string;
  Award_Number: string | null;
  begin_date: Date | null;
  end_date: Date | null;
  proj_title: string | null;
  unit_name: string | null;
  int_unit_code: string | null;
  program_type: string | null;
  Orig_Sponsor: string | null;
  Subward_Sponsor: string | null;
  spon_code: string | null;
  Role: string;
  /// #2020 — 'Active Award' | 'Expired Award' | 'In Process'. Only consumed by
  /// the undated-award worklist; the Grant row itself derives status from dates.
  Project_Status: string | null;
  /// #2180 — `prop_u.P_SIN_18` / `p_sin_5`, rolled up per account (NULL when
  /// the whole family left them blank). Stored as-is, never defaulted.
  central_office: string | null;
  intake_type: string | null;
};

const INSERT_BATCH = 1000;

/// Every literal the CONSOLIDATED_QUERY CASE can emit must have an entry here,
/// or `ROLE_MAP[r.Role] ?? "Key Personnel"` silently demotes it — the same
/// silent-demotion failure mode that published MPIs as Key Personnel.
const ROLE_MAP: Record<string, string> = {
  PrincipalInvestigatorRole: "PI",
  PrincipalInvestigatorSubawardRole: "PI-Subaward",
  CoPrincipalInvestigatorRole: "Co-PI",
  CoInvestigatorRole: "Co-I",
  KeyPersonnelRole: "Key Personnel",
};

function chunks<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

/** An InfoEd row paired with where its project period came from. */
export type Prepared = { row: GrantRow; datesSource: "infoed" | "reporter" };

/**
 * #2020 — project periods straight from NIH RePORTER's public API, keyed by
 * core project number, for awards InfoEd left undated.
 *
 * Was `reciterdb.grant_reporter_project` (a WCM-side mirror synced by an
 * external script we don't control). Switched 2026-07-31: a live check
 * against every open gap found the mirror missing 30 of 73 still-undated NIH
 * awards RePORTER itself has (e.g. 5U2GGH000545-05, an active CDC-funded
 * GHESKIO award) — the mirror is a needless dependency AND measurably stale.
 * Calling RePORTER directly also drops the ReciterDB/VPC connectivity
 * requirement from this step entirely.
 */
async function loadReporterPeriods(
  rows: GrantRow[],
): Promise<Map<string, { start: Date; end: Date }>> {
  const cores = [
    ...new Set(
      rows
        .map((r) => coreProjectNum(r.Award_Number))
        .filter((c): c is string => c !== null),
    ),
  ];
  if (cores.length === 0) return new Map();

  try {
    return await fetchProjectPeriodsByCoreProjectNums(cores);
  } catch (err) {
    // Degrade to the PRE-EXISTING behaviour (drop the row) — never to a wrong
    // date. Loud, because a silent skip is indistinguishable from RePORTER
    // genuinely having no coverage, and the two call for different responses.
    console.warn(
      `[InfoEd] RePORTER period lookup failed — no backfill this run: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    return new Map();
  }
}

const CONSOLIDATED_QUERY = `
WITH infoed_all AS (
  SELECT DISTINCT
    CASE WHEN prop.parentprop_no IS NULL THEN prop.prop_no ELSE prop.parentprop_no END AS Account_Number,
    prop.inst_no        AS RecordID,
    ct.code_desc        AS Submission_Status,
    -- NOTE (#2174): pgm_type is NULL on 29% of in-scope proposal rows (18,113
    -- of 62,474, measured against InfoEd prod 2026-08-03), and the INNER JOIN
    -- on ct below silently deletes every one of those rows -- the whole row,
    -- not just this label. That is a real defect, but a bare INNER -> LEFT
    -- swap admits +13,922 (cwid, account) pairs and grows the OSRA date-gap
    -- worklist ~4.3x, so it is tracked separately in #2174 and NOT fixed here.
    -- The account-level date source below reads dbo.proposal upstream of this
    -- join, so #2173's recovery does not depend on #2174 being fixed first.
    ct.code_desc        AS Program_Type,
    -- #2180 — intake type (free text) and owning central office ('OSRA' /
    -- 'JCTO'), both per proposal; rolled up per account in z below.
    -- CAST: LTRIM/RTRIM/MAX below reject a legacy ntext/text column. LEFT: fit
    -- grant.intake_type VARCHAR(255) / central_office VARCHAR(64); one overlong
    -- value would otherwise fail the whole import on MySQL 1406.
    LEFT(CAST(p_udf.p_sin_5 AS NVARCHAR(4000)), 255) AS intake_type,
    LEFT(CAST(p_udf.P_SIN_18 AS NVARCHAR(4000)), 64) AS central_office,
    ct2.code_desc       AS Proposal_Type,
    cdp.code_desc       AS Project_Status,
    cdp2.code_desc      AS Proposal_Status,
    prop.app_st_dt      AS Project_Period_Start,
    prop.app_end_dt     AS Project_Period_End,
    prop.spon_awd       AS Award_Number,
    prop.proj_title,
    prop.spon_code,
    RTRIM(sp.spon_name) AS Sponsor,
    CASE WHEN orig_spon <> prop.spon_code THEN RTRIM(sp2.spon_name) ELSE RTRIM(sp.spon_name) END AS Orig_Sponsor,
    CASE WHEN orig_spon <> prop.spon_code THEN 'incoming subaward' ELSE NULL END AS Subward_Indicator,
    facu.employer_id    AS CWID,
    facu.lname,
    facu.fname,
    facu.title,
    unit.unit_name,
    unit.int_unit_code,
    CASE WHEN pers.first_pd = '1' THEN 'Y' ELSE 'N' END AS Primary_PI_Flag,
    CASE
      WHEN (pers.first_pd = '1' OR pers.dd_role IN ('PD/PI', 'Principal Investigator', 'Qatar PI')) THEN 'PI'
      WHEN pers.dd_role LIKE 'Co-Sponsor' THEN 'Key Personnel'
      WHEN pers.dd_role LIKE '%co-%' THEN 'Co-Investigator'
      WHEN pers.dd_role LIKE 'subaward PI' THEN 'PI Subaward'
      WHEN pers.dd_role LIKE 'SubProject PI' THEN 'PI Subproject'
      ELSE 'Key Personnel'
    END AS Role_Category,
    pers.dd_role AS Role_Description
  FROM   wc_infoedprod.dbo.proposal AS prop
  LEFT OUTER JOIN wc_infoedprod.dbo.pt_project AS subp
    ON subp.child = prop.prop_no AND subp.inst_code = prop.inst_code
  INNER JOIN wc_infoedprod.dbo.codetab    AS ct   ON prop.pgm_type   = ct.codeid
  INNER JOIN wc_infoedprod.dbo.codetab    AS ct2  ON prop.prop_type  = ct2.codeid
  INNER JOIN wc_infoedprod.dbo.projstatxref AS ps ON prop.prop_stat  = ps.appr_stat
  INNER JOIN wc_infoedprod.dbo.codetab    AS cdp  ON ps.projstat     = cdp.codeid
  LEFT OUTER JOIN wc_infoedprod.dbo.codetab AS cdp2 ON ps.appr_stat = cdp2.codeid
  INNER JOIN wc_infoedprod.dbo.projmain   AS proj ON proj.prop_no = prop.prop_no AND proj.system = prop.system AND proj.inst_code = prop.inst_code
  INNER JOIN wc_infoedprod.dbo.sponspas   AS sp   ON prop.inst_code = sp.inst_code AND prop.spon_code = sp.spon_code
  LEFT OUTER JOIN wc_infoedprod.dbo.sponspas AS sp2 ON prop.inst_code = sp2.inst_code AND prop.orig_spon = sp2.spon_code
  LEFT OUTER JOIN wc_infoedprod.dbo.proppds AS pers
    INNER JOIN wc_infoedprod.dbo.faculty   AS facu ON pers.unique_id = facu.unique_id AND pers.inst_code = facu.inst_code AND pers.role_key = 'KEY'
    ON prop.prop_no = pers.prop_no AND prop.inst_code = pers.inst_code
  LEFT OUTER JOIN wc_infoedprod.dbo.pt_unit AS dept ON dept.prop_no = prop.prop_no AND dept.inst_code = prop.inst_code AND dept.prim = '1'
  LEFT OUTER JOIN wc_infoedprod.dbo.unit   AS unit ON unit.unit_code = dept.unit_code AND unit.inst_code = dept.inst_code
  LEFT OUTER JOIN wc_infoedprod.dbo.prop_u AS p_udf ON p_udf.prop_no = prop.prop_no AND p_udf.inst_code = prop.inst_code
  WHERE  prop.system = 'PT'
    AND  prop.inst_code = 'WCORNELLMC'
    AND  subp.child IS NULL
    AND  cdp.code_desc IN ('Active Award', 'Expired Award', 'In Process')
    -- Confidential (prop_u.p_log_50, surfaced as "Confidential" in InfoEd's own
    -- dbo.VIVO integration view) means do-not-publish. Excluded here at the
    -- source, so a flagged award cannot reach a public profile via any later
    -- code path. Was computed and then ignored: 18 accounts were being
    -- published, one as active funding.
    AND  ISNULL(p_udf.p_log_50, 0) <> 1
)
SELECT DISTINCT
  v.CWID, v.Account_Number, x.Award_Number,
  REPLACE(REPLACE(REPLACE(z.proj_title, CHAR(13), ' '), CHAR(10), ' '), '    ', '') AS proj_title,
  z.unit_name, z.int_unit_code, z.program_type, z.Orig_Sponsor, z.Project_Status,
  z.central_office, z.intake_type,
  CASE WHEN z.Sponsor = z.Orig_Sponsor THEN NULL ELSE z.Sponsor END AS Subward_Sponsor,
  z.spon_code,
  CASE
    WHEN z.Sponsor = z.Orig_Sponsor AND z.Primary_PI_Flag = 'Y' THEN 'PrincipalInvestigatorRole'
    WHEN z.Sponsor <> z.Orig_Sponsor AND z.Primary_PI_Flag = 'Y' THEN 'PrincipalInvestigatorSubawardRole'
    -- A non-contact PD/PI (Primary_PI_Flag = 'N', Role_Category = 'PI') is an NIH
    -- multiple-PI. This branch used to require Sponsor <> Orig_Sponsor, so it only
    -- fired on subawards: an MPI on a DIRECT award missed every branch above and
    -- fell through to ELSE, landing as 'Key Personnel'. Verified against a raw
    -- InfoEd extract: R01 NS126342 and R01 NS136423 both carry
    -- Role_Description = 'PD/PI' with Primary_PI_Flag = 'N' and were published as
    -- Key Personnel, while the same investigator's contact-PI award (R01
    -- AG083949) published as PI.
    --
    -- It then read MIN(Role_Category) LIKE '%PI', which fired only when 'PI' won
    -- an ALPHABETICAL MIN() across the account -- see Any_Pd_Pi above for why
    -- that lost 121 more of them. Any_Pd_Pi tests role_category = 'PI' EXACTLY,
    -- so it keeps the scoping the old LIKE gave us for free: 'PI Subaward' and
    -- 'PI Subproject' still do not count as PD/PI, and the Co-I branch below
    -- stays reachable. Reaching this branch at all already implies
    -- Primary_PI_Flag = 'N' (the two arms above are checked first), so a contact
    -- PI cannot be relabelled by it.
    WHEN z.Any_Pd_Pi = 1 THEN 'CoPrincipalInvestigatorRole'
    WHEN z.Role_Category LIKE '%Co-investigator' THEN 'CoInvestigatorRole'
    ELSE 'KeyPersonnelRole'
  END AS Role
FROM infoed_all AS v
LEFT JOIN (SELECT cwid, Account_Number, MAX(Award_Number) AS Award_Number FROM infoed_all GROUP BY cwid, Account_Number) AS x
  ON x.cwid = v.cwid AND x.Account_Number = v.Account_Number
LEFT JOIN (
  SELECT cwid, Account_Number,
    MAX(Sponsor) AS Sponsor, MAX(Orig_Sponsor) AS Orig_Sponsor,
    MAX(spon_code) AS spon_code, MAX(proj_title) AS proj_title,
    -- The outer WHERE drops 'Contract without funding' row-by-row (on v), but
    -- this aggregate ran over EVERY row of the account — so on an account that
    -- mixes program types, MIN() returned 'Contract without funding' ('C' sorts
    -- before 'G') and wrote it to Grant.programType anyway, defeating the
    -- exclusion the schema documents. Aggregate only over the types we keep.
    MIN(CASE WHEN program_type <> 'Contract without funding' THEN program_type END) AS program_type,
    MIN(unit_name) AS unit_name, MIN(int_unit_code) AS int_unit_code,
    MAX(Primary_PI_Flag) AS Primary_PI_Flag, MIN(role_category) AS Role_Category,
    -- Role_Category is aggregated with MIN(), which is ALPHABETICAL:
    -- 'Co-Investigator' < 'Key Personnel' < 'PI'. So 'PI' survived only when it
    -- was the person's ONLY category on the account -- and Account_Number is the
    -- PARENT proposal (see the CTE), so it rolls up sibling proposals. A
    -- non-contact PD/PI who also appeared as a co-investigator or key personnel
    -- anywhere under the same parent had their MPI standing silently eaten and
    -- published as Co-I / Key Personnel. Measured against InfoEd prod
    -- 2026-07-30: 121 (cwid, Account_Number) pairs. Ask the question directly
    -- instead -- "did this person hold a PD/PI category ANYWHERE on this
    -- account" -- which no other row can outvote.
    MAX(CASE WHEN role_category = 'PI' THEN 1 ELSE 0 END) AS Any_Pd_Pi,
    -- #2020 — triage field for the undated-award worklist. MIN() so an account
    -- mixing statuses reports 'Active Award' ('A' sorts before 'E' and 'I'):
    -- an undated ACTIVE award is the one a faculty member notices missing.
    MIN(Project_Status) AS Project_Status,
    -- #2180 — account-level routing metadata. Account_Number rolls up a
    -- parent's proposals, which can disagree; MAX() over NON-BLANK values only,
    -- so a family with nothing recorded comes back NULL rather than '' (an
    -- unknown must never look like a recorded value downstream).
    MAX(NULLIF(LTRIM(RTRIM(central_office)), '')) AS central_office,
    MAX(NULLIF(LTRIM(RTRIM(intake_type)), '')) AS intake_type
  FROM infoed_all GROUP BY cwid, Account_Number
) AS z
  ON z.cwid = v.cwid AND z.Account_Number = v.Account_Number
WHERE v.unit_name IS NOT NULL
  AND v.program_type <> 'Contract without funding'
ORDER BY v.CWID, v.Account_Number;
`;

/**
 * #2173 — the account-level project period, lifted OUT of CONSOLIDATED_QUERY.
 *
 * This SQL is byte-identical to the derived table #2176 embedded there; only
 * its PLACEMENT changed. It was a `LEFT JOIN (...) AS acct ON
 * acct.Account_Number = v.Account_Number`, and the join key is a CASE
 * expression that is also the GROUP BY key — so SQL Server could not seek it
 * and had to materialize the whole aggregate inside a 30-table plan.
 *
 * Measured against InfoEd prod: standalone this returns 29,326 account rows in
 * **1.0s** (2026-08-05). The identical SQL, embedded, could not finish inside
 * the 2,400,000ms tedious requestTimeout — three nightly attempts died at
 * ~2427s each and the prod grant import stalled from 08-04. Consolidated +
 * period together run 499.2s, inside the 425-524s band the nightly
 * historically took and ~4.8x under the timeout.
 *
 * The LEFT JOIN becomes {@link joinAccountPeriods} — a Map lookup, exact
 * because the GROUP BY makes Account_Number unique (verified on prod: 0
 * duplicate Account_Number across 29,326 rows, and 0 of 17,974 joined rows
 * emit start > end).
 *
 * Rationale below carried over verbatim from #2176, measured against InfoEd
 * prod 2026-08-03:
 *
 * #2173 — the project period is a property of the ACCOUNT, not of whichever
 * prop_no a given person's personnel record happens to hang off. This used to
 * aggregate infoed_all GROUP BY cwid, Account_Number, so a CWID attached only
 * to a dateless child/amendment never saw the parent proposal's real dates:
 * 296 of prod's 1,988 backlogged accounts have dates somewhere in the family;
 * end-to-end this recovers 415 worklist rows across 282 accounts, the rest
 * being policy-blocked (measured against prod InfoEd 2026-08-03). Note the
 * dated parent row often has pgm_type NULL, so the CTE's INNER JOIN on
 * codetab deletes it -- reading dbo.proposal here is upstream of that join,
 * which is why this does not depend on #2174. Reading dbo.proposal rather than
 * re-aggregating infoed_all is the point — an infoed_all re-aggregation only
 * sees rows that already survived the personnel join, which is the bug.
 * 
 * Scoped with the CTE's four WHERE predicates, status filter included: dates
 * on a 'Not Funded' / 'Award Under Review' sibling must NOT be adopted (that
 * would publish a period for money never granted), and a Confidential row
 * stays do-not-publish. 8 and 6 accounts respectively; both stay blocked.
 * Deliberately NOT reproduced here are the CTE's ct2/projmain/sponspas inner
 * joins: they were measured at zero drops in this scope, and omitting them
 * keeps this row set a strict superset of the rows behind any dated
 * infoed_all row, which is what guarantees no pair can go dated -> undated.
 * 
 * ponytail: flat family MIN/MAX, matching #2173's text. No parent-preference
 * tie-break — preferring the parent's own pair NARROWS the period on accounts
 * whose continuations extend past it, which silently flips grants Active ->
 * Past via isFundingActive, and picking start and end independently can emit
 * start > end. Ceiling: on an account whose family periods genuinely diverge,
 * the span can be wider than any single sibling's. Measured end-to-end against
 * prod: of 13,725 currently-dated (cwid, account) pairs, 6 pairs across 4
 * accounts widen and 0 narrow, 0 lose a date, 0 emit start > end, and 0 flip
 * a grant Active -> Past under isFundingActive. Revisit only if
 * that number moves.
 */
const ACCOUNT_PERIOD_QUERY = `
SELECT CASE WHEN p.parentprop_no IS NULL THEN p.prop_no ELSE p.parentprop_no END AS Account_Number,
  MIN(p.app_st_dt)  AS begin_date,
  MAX(p.app_end_dt) AS end_date
FROM   wc_infoedprod.dbo.proposal AS p
LEFT OUTER JOIN wc_infoedprod.dbo.pt_project AS psub ON psub.child = p.prop_no AND psub.inst_code = p.inst_code
LEFT OUTER JOIN wc_infoedprod.dbo.prop_u     AS pu   ON pu.prop_no = p.prop_no AND pu.inst_code = p.inst_code
INNER JOIN wc_infoedprod.dbo.projstatxref    AS pps  ON p.prop_stat  = pps.appr_stat
INNER JOIN wc_infoedprod.dbo.codetab         AS pcd  ON pps.projstat = pcd.codeid
WHERE  p.system = 'PT'
  AND  p.inst_code = 'WCORNELLMC'
  AND  psub.child IS NULL
  AND  pcd.code_desc IN ('Active Award', 'Expired Award', 'In Process')
  AND  ISNULL(pu.p_log_50, 0) <> 1
GROUP BY CASE WHEN p.parentprop_no IS NULL THEN p.prop_no ELSE p.parentprop_no END
`;

/** One account's flat-family project period, keyed by Account_Number. */
export type AccountPeriodRow = {
  Account_Number: string;
  begin_date: Date | null;
  end_date: Date | null;
};

type GrantRowSansPeriod = Omit<GrantRow, "begin_date" | "end_date">;

/**
 * The `LEFT JOIN ... ON acct.Account_Number = v.Account_Number` that used to
 * live in SQL. Exact, not approximate: ACCOUNT_PERIOD_QUERY groups by
 * Account_Number, so at most one period row exists per account and a Map
 * lookup is the same relation. A miss is the LEFT JOIN's NULL.
 */
export function joinAccountPeriods(
  grantRows: readonly GrantRowSansPeriod[],
  periodRows: readonly AccountPeriodRow[],
): GrantRow[] {
  const byAccount = new Map<string, AccountPeriodRow>();
  for (const p of periodRows) byAccount.set(p.Account_Number, p);
  return grantRows.map((r) => {
    const p = byAccount.get(r.Account_Number);
    return { ...r, begin_date: p?.begin_date ?? null, end_date: p?.end_date ?? null };
  });
}

/**
 * MCC shared-resource report: InfoEd `proposal.acct` is the 8-digit financial
 * account behind an iLab WBS (acct + a 2-digit suffix). Mapped to the parent
 * Account_Number, the same value `grant.external_id` carries. One acct can sit
 * under several accounts, so this is a pair list, not a column on `grant`.
 * Same base filters as ACCOUNT_PERIOD_QUERY (PT system, no subprojects, award
 * statuses, not confidential), so every pair names an account `grant` can hold.
 */
const FIN_ACCOUNT_QUERY = `
SELECT DISTINCT
  LTRIM(RTRIM(CAST(p.acct AS NVARCHAR(64)))) AS fin_account,
  CASE WHEN p.parentprop_no IS NULL THEN p.prop_no ELSE p.parentprop_no END AS Account_Number
FROM   wc_infoedprod.dbo.proposal AS p
LEFT OUTER JOIN wc_infoedprod.dbo.pt_project AS psub ON psub.child = p.prop_no AND psub.inst_code = p.inst_code
LEFT OUTER JOIN wc_infoedprod.dbo.prop_u     AS pu   ON pu.prop_no = p.prop_no AND pu.inst_code = p.inst_code
INNER JOIN wc_infoedprod.dbo.projstatxref    AS pps  ON p.prop_stat  = pps.appr_stat
INNER JOIN wc_infoedprod.dbo.codetab         AS pcd  ON pps.projstat = pcd.codeid
WHERE  p.system = 'PT'
  AND  p.inst_code = 'WCORNELLMC'
  AND  psub.child IS NULL
  AND  pcd.code_desc IN ('Active Award', 'Expired Award', 'In Process')
  AND  ISNULL(pu.p_log_50, 0) <> 1
  AND  LTRIM(RTRIM(CAST(p.acct AS NVARCHAR(64)))) LIKE '[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]'
`;

export type FinAccountRow = { fin_account: unknown; Account_Number: unknown };

/** Distinct, validated (8-digit fin account, Account_Number) pairs. */
export function toFinAccountPairs(
  rows: readonly FinAccountRow[],
): Array<{ finAccount: string; accountNumber: string }> {
  const seen = new Map<string, { finAccount: string; accountNumber: string }>();
  for (const r of rows) {
    const finAccount = String(r.fin_account ?? "").trim();
    const accountNumber = String(r.Account_Number ?? "").trim();
    if (!/^\d{8}$/.test(finAccount) || accountNumber === "") continue;
    seen.set(`${finAccount}|${accountNumber}`, { finAccount, accountNumber });
  }
  return [...seen.values()];
}

/**
 * Full-replace `infoed_fin_account`. An empty read keeps the existing rows; a
 * truncated one is refused by the `infoed:fin-account` volume guard.
 */
async function replaceFinAccounts(rows: readonly FinAccountRow[]): Promise<void> {
  const pairs = toFinAccountPairs(rows);
  if (pairs.length === 0) {
    console.warn("[InfoEd] fin-account query returned 0 pairs; keeping existing infoed_fin_account rows.");
    return;
  }
  assertSourceVolume("infoed:fin-account", {
    incoming: pairs.length,
    existing: await db.write.infoedFinAccount.count(),
    maxDropPct: 10,
  });
  await db.write.$transaction(
    async (tx) => {
      await tx.infoedFinAccount.deleteMany({});
      for (const batch of chunks(pairs, INSERT_BATCH)) {
        await tx.infoedFinAccount.createMany({ data: batch });
      }
    },
    { timeout: 120_000, maxWait: 10_000 },
  );
  console.log(`[InfoEd] infoed_fin_account replaced: ${pairs.length} pairs.`);
}

/** createdBy marker for the title-based confidentiality safety net (below).
 *  A manual revoke (a human confirming the title is a false positive, e.g.
 *  "Winn CDA" trials that are actually fine to be public) carries a different
 *  createdBy and is never touched by this ETL. */
const SYSTEM_CONFIDENTIAL_TITLE = "system-confidential-title";

/**
 * #2020 follow-up — second, independent check for confidential awards, on top
 * of InfoEd's own (manual, sometimes-unchecked) Confidential flag.
 *
 * Every row about to render publicly (i.e. every row in `inserts`, new or
 * already-published — the nightly run re-upserts the full active set, so this
 * also retroactively catches anything already live) gets its title checked
 * against `isConfidentialTitle`. A match gets a revocable `Suppression`
 * instead of a silent drop: the false-positive rate on a bare keyword match is
 * real (see lib/grant-confidentiality.ts), so "hidden pending review" is the
 * safe default, not "hidden forever" or "published anyway."
 *
 * #2284 — every row minted here is reflected into the funding index before this
 * returns (ADR-005 layer 1). Without it the only remover was the nightly
 * rebuild, so a standalone `npm run etl:infoed` (which rebuilds no index) left a
 * ≤24h exposure window on a CDA/NDA control. Batched: one corpus key scan for
 * the whole run, not one per suppression.
 */
async function reconcileConfidentialTitles(
  inserts: Array<{ externalId: string; title: string }>,
): Promise<void> {
  const existing = new Set(
    (
      await db.write.suppression.findMany({
        where: { entityType: "grant", createdBy: SYSTEM_CONFIDENTIAL_TITLE },
        select: { entityId: true },
      })
    ).map((s) => s.entityId),
  );

  const minted: Array<{ suppressionId: string; entityId: string }> = [];
  for (const { externalId, title } of inserts) {
    if (!isConfidentialTitle(title) || existing.has(externalId)) continue;
    const row = await db.write.suppression.create({
      data: {
        entityType: "grant",
        entityId: externalId,
        reason:
          `Title matches a confidentiality-agreement pattern (CDA/NDA/` +
          `"Confidentiality Agreement") — auto-hidden pending compliance ` +
          `review. Revoke if this is not actually confidential.`,
        createdBy: SYSTEM_CONFIDENTIAL_TITLE,
      },
    });
    existing.add(externalId);
    minted.push({ suppressionId: row.id, entityId: externalId });
  }
  await reflectGrantSuppressions(minted);
  const newlySuppressed = minted.length;
  if (newlySuppressed > 0) {
    console.log(
      `[InfoEd] ${newlySuppressed} grant(s) auto-suppressed on a confidential-looking title.`,
    );
  }
}

/** A grant row reduced to what identifies a reissue. */
type ReissueKey = { externalId: string; cwid: string; awardNumber: string | null };

/**
 * #2224 — match a stale `external_id` to the new one the SAME award came back
 * under, so a curator's takedown survives an InfoEd re-key.
 *
 * `external_id` is `INFOED-{Account_Number}-{CWID}`, and `Account_Number` is a
 * mutable CASE (`prop_no` unless the proposal has a parent, then
 * `parentprop_no`). The moment InfoEd links a standalone proposal into a
 * family, the same investigator's same award re-keys: the old id lands in
 * `staleExternalIds` and is hard-deleted, while the award returns in
 * `toCreate` under a new key — UNSUPPRESSED, silently, forever. A
 * `(cwid, awardNumber)` pair appearing on both sides IS that reissue.
 *
 * Strictly 1:1. An `awardNumber` is required (nothing else identifies the
 * award across the re-key), and a pair that is ambiguous on EITHER side — a
 * renewal split across two accounts, say — is skipped rather than guessed at:
 * moving a takedown onto the wrong award is worse than leaving the orphan the
 * integrity check already reports.
 */
export function planSuppressionRepoints(
  stale: readonly ReissueKey[],
  toCreate: readonly ReissueKey[],
): Array<{ from: string; to: string }> {
  const index = (rows: readonly ReissueKey[]) => {
    const byPair = new Map<string, string[]>();
    for (const r of rows) {
      const award = r.awardNumber?.trim();
      if (!award) continue;
      const pair = JSON.stringify([r.cwid, award]);
      byPair.set(pair, [...(byPair.get(pair) ?? []), r.externalId]);
    }
    return byPair;
  };
  const created = index(toCreate);
  const out: Array<{ from: string; to: string }> = [];
  for (const [pair, fromIds] of index(stale)) {
    const toIds = created.get(pair);
    if (fromIds.length !== 1 || toIds?.length !== 1) continue;
    if (fromIds[0] === toIds[0]) continue;
    out.push({ from: fromIds[0], to: toIds[0] });
  }
  return out;
}

/**
 * Apply {@link planSuppressionRepoints} to the ACTIVE grant suppressions on the
 * stale ids, and reflect the moved rows (#2284).
 *
 * The DB re-point is complete for every award. The immediate FUNDING-INDEX
 * landing is not: `buildGrantOps` keys the funding doc
 * `coreProjectNum(awardNumber) ?? ext.accountNumber`, and `coreProjectNum`
 * returns null for every non-NIH format InfoEd carries (NSF, foundation,
 * industry). For those the key IS the account number — precisely what the
 * re-key changed — so the reflect below writes the NEW key and the OLD key's
 * funding doc survives until the nightly rebuild. NIH-format awards keep the
 * same core project number across the re-key and do land on this run.
 *
 * No audit row: no ETL suppression write records one (see
 * `reconcileConfidentialTitles`), and adding an audit action here would need
 * the TS union plus all four ENUM sites in `scripts/sql/audit-log.sql` — a
 * MySQL 1265 rollback of every write if either half is missed. The console line
 * plus the integrity keyspace split is the trail.
 */
export async function repointReissuedSuppressions(
  staleExternalIds: readonly string[],
  existingGrants: readonly ReissueKey[],
  toCreate: readonly ReissueKey[],
): Promise<void> {
  if (staleExternalIds.length === 0) return;
  const staleSet = new Set(staleExternalIds);
  const repoints = planSuppressionRepoints(
    existingGrants.filter((g) => staleSet.has(g.externalId)),
    toCreate,
  );
  if (repoints.length === 0) return;

  const byFrom = new Map(repoints.map((r) => [r.from, r.to]));
  const active = await db.write.suppression.findMany({
    where: {
      entityType: "grant",
      revokedAt: null,
      entityId: { in: [...byFrom.keys()] },
    },
    select: { id: true, entityId: true },
  });
  const moved: Array<{ suppressionId: string; entityId: string }> = [];
  for (const s of active) {
    const to = byFrom.get(s.entityId)!;
    // searchReflectedAt back to NULL: the row's latest transition is now
    // unreflected, so the #393 reconciler is the backstop if the reflect below
    // is lost. A second active row already on `to` would be inert anyway —
    // loadAllGrantSuppressions is a Set of entityIds.
    await db.write.suppression.update({
      where: { id: s.id },
      data: { entityId: to, searchReflectedAt: null },
    });
    moved.push({ suppressionId: s.id, entityId: to });
  }
  if (moved.length === 0) return;
  console.log(
    `[InfoEd] re-pointed ${moved.length} grant suppression(s) onto a reissued external_id.`,
  );
  // ponytail: non-NIH re-keys leave the OLD account-number funding doc in the
  // index until the nightly rebuild. Clearing it needs the `from` id threaded
  // through reflectGrantSuppressions, which no other caller has a use for.
  await reflectGrantSuppressions(moved);
}

/**
 * #2224 follow-up — drop the suppressions THIS ETL minted for a grant that has
 * just left the InfoEd feed and that {@link repointReissuedSuppressions} did
 * not claim for a reissue.
 *
 * Runs after the re-point, so a `system-confidential-title` row still sitting
 * on a stale external_id is one no reissue accounted for: its target is gone,
 * so the takedown enforces nothing, and it fails `etl:integrity`
 * (`suppression:orphan-infoed`) every night until someone deletes it by hand.
 * Measured on prod 2026-09-03: one CDA-titled award dropped out of the feed and
 * pinned the nightly red, with nothing hidden and nothing to do.
 *
 * Lossless only because these rows are mechanically reproducible:
 * `reconcileConfidentialTitles` re-mints from the title on whatever run the
 * award reappears, under whatever key it comes back as. A HUMAN's takedown is
 * not reproducible, so this touches none of them — those stay orphaned and stay
 * reported, which is the confidentiality consequence #2224 is about. Narrowing
 * the INFOED half of that signal to human takedowns is the point: it goes back
 * to meaning "a curator's decision lost its target", not "an award expired".
 *
 * DELETE, not revoke, and un-revoked rows only — both follow from
 * `reconcileConfidentialTitles` deduping on entityId across revoked rows too.
 * A revoked tombstone left here would permanently disable the re-mint if the
 * same key came back; and an existing revoke is a human's "this title is a
 * false positive", which must outlive the grant for exactly that reason.
 *
 * No index reflection: the grant row is already deleted, so the nightly rebuild
 * has nothing to project and the funding doc goes with it.
 */
export async function dropSystemSuppressionsForDeletedGrants(
  staleExternalIds: readonly string[],
): Promise<void> {
  if (staleExternalIds.length === 0) return;
  const { count } = await db.write.suppression.deleteMany({
    where: {
      entityType: "grant",
      createdBy: SYSTEM_CONFIDENTIAL_TITLE,
      revokedAt: null,
      entityId: { in: [...staleExternalIds] },
    },
  });
  if (count > 0) {
    console.log(
      `[InfoEd] dropped ${count} auto-minted confidential-title suppression(s) ` +
        `whose grant left the feed.`,
    );
  }
}

/**
 * #2020 — reconcile the undated-award worklist.
 *
 * Upserts a `GrantDateGap` for every award InfoEd left without a project
 * period, and auto-resolves any previously-recorded gap the source has since
 * fixed. Dismissals are never overwritten.
 *
 * A gap that disappears from the feed entirely (award withdrawn, CWID
 * deactivated) also lands in `resolved` — from the worklist's point of view it
 * no longer needs OSRA action either way, and `lastSeenAt` distinguishes the
 * two cases for anyone auditing later.
 */
async function reconcileDateGaps(
  undated: GrantRow[],
  backfilledIds: Set<string>,
): Promise<void> {
  const now = new Date();
  const existing = await db.write.grantDateGap.findMany({
    select: { externalId: true, status: true },
  });
  const statusByExternalId = new Map<string, GapStatus>(
    existing.map((g) => [g.externalId, g.status as GapStatus]),
  );

  const seen = new Set<string>();
  let opened = 0;
  let backfilledCount = 0;

  for (const r of undated) {
    const externalId = `INFOED-${r.Account_Number}-${r.CWID}`;
    // The consolidated query yields one row per (cwid, account) after the outer
    // DISTINCT, but guard anyway — a duplicate would double-count the log line.
    if (seen.has(externalId)) continue;
    seen.add(externalId);

    const wasBackfilled = backfilledIds.has(externalId);
    const status = nextGapStatus(statusByExternalId.get(externalId) ?? null, {
      stillUndated: true,
      backfilled: wasBackfilled,
    });
    if (status === "open") opened++;
    if (status === "backfilled") backfilledCount++;

    const shared = {
      cwid: r.CWID!,
      accountNumber: r.Account_Number,
      // InfoEd hands back cp1252 mojibake and soft hyphens in both fields (9
      // award numbers, 2 titles on 2026-07-30); repaired at the boundary so the
      // nightly upsert heals the stored row instead of re-dirtying it.
      awardNumber: repairEncodingOrNull(r.Award_Number?.trim() || null),
      // The only recognizable identifier on the ~74% of these that carry no
      // award number. Unlike the Grant row, no "(untitled …)" placeholder —
      // a genuinely untitled InfoEd record is a finding, not a rendering problem.
      title: repairEncodingOrNull(r.proj_title?.trim() || null),
      sponsor: r.Orig_Sponsor?.trim() || null,
      projectStatus: r.Project_Status?.trim() || "(unknown)",
      programType: r.program_type?.trim() || "Grant",
      unitName: r.unit_name?.trim() || null,
      missingField: missingField(r.begin_date, r.end_date) ?? "both",
      status,
      backfillSource: wasBackfilled ? "reporter" : null,
      lastSeenAt: now,
    };

    await db.write.grantDateGap.upsert({
      where: { externalId },
      create: { externalId, ...shared },
      // firstSeenAt is deliberately absent from the update — "how long has this
      // been undated" is the number that moves a data-quality conversation, and
      // it only means that if it survives every subsequent run.
      update: shared,
    });
  }

  const stale = existing.filter(
    (g) =>
      !seen.has(g.externalId) &&
      g.status !== "dismissed" &&
      g.status !== "resolved",
  );
  if (stale.length > 0) {
    await db.write.grantDateGap.updateMany({
      where: { externalId: { in: stale.map((g) => g.externalId) } },
      data: { status: "resolved", resolvedAt: now, lastSeenAt: now },
    });
  }

  console.log(
    `Date-gap worklist: ${opened} open, ${backfilledCount} backfilled (source still wrong), ` +
      `${stale.length} newly resolved.`,
  );
}

/** Trimmed text, or null for NULL / blank. Never substitutes a default. */
function blankToNull(s: string | null | undefined): string | null {
  return s?.trim() || null;
}

/**
 * One prepared InfoEd row -> the Grant row the reconcile writes. Pure, so the
 * field mapping is unit-testable without MSSQL or Prisma.
 *
 * #2180 — `centralOffice` / `intakeType` are stored only when InfoEd recorded
 * them; a missing value stays null (no `programType`-style default), because
 * these are routing provenance and a guessed office is worse than none.
 */
export function toGrantInsert({ row: r, datesSource }: Prepared) {
  const role = ROLE_MAP[r.Role] ?? "Key Personnel";

  // Issue #78 F6 — prime is Orig_Sponsor (always populated when this row
  // exists; defensive-fallback to "(unknown sponsor)" matches the prior
  // funder-string contract). Direct equals prime when WCM holds the
  // award directly; Subward_Sponsor is set by the query when WCM is the
  // sub-recipient.
  const primeRaw = r.Orig_Sponsor?.trim() || null;
  const directRaw = (r.Subward_Sponsor?.trim() || primeRaw) ?? null;
  const isSubaward =
    !!primeRaw && !!directRaw && primeRaw !== directRaw;

  const funderParts = [primeRaw ?? "(unknown sponsor)"];
  if (r.Subward_Sponsor) funderParts.push(`via ${r.Subward_Sponsor}`);

  // Issue #78 F2 — derive mechanism + IC from the award number for NIH
  // grants. Returns nulls for non-NIH formats.
  const award = parseNihAward(r.Award_Number);

  return {
    cwid: r.CWID!,
    title: repairEncodingOrNull(r.proj_title?.trim()) || `(untitled grant ${r.Account_Number})`,
    role,
    funder: funderParts.join(" "),
    startDate: r.begin_date!,
    endDate: r.end_date!,
    externalId: `INFOED-${r.Account_Number}-${r.CWID}`,
    awardNumber: repairEncodingOrNull(r.Award_Number?.trim() || null),
    source: "InfoEd",
    datesSource,
    programType: r.program_type?.trim() || "Grant",
    primeSponsor: canonicalizeSponsor(primeRaw),
    primeSponsorRaw: primeRaw,
    directSponsor: canonicalizeSponsor(directRaw),
    directSponsorRaw: directRaw,
    mechanism: award.mechanism,
    nihIc: award.nihIc,
    isSubaward,
    centralOffice: blankToNull(r.central_office),
    intakeType: blankToNull(r.intake_type),
  };
}

async function main() {
  const start = Date.now();
  const run = await db.write.etlRun.create({
    data: { source: "InfoEd", status: "running" },
  });

  try {
    console.log("Loading active CWIDs from local DB...");
    const ourScholars = await db.write.scholar.findMany({
      where: { deletedAt: null, status: "active" },
      select: { cwid: true },
    });
    const ourCwidSet = new Set(ourScholars.map((s) => s.cwid));
    console.log(`Active scholars: ${ourCwidSet.size}`);

    console.log("Running consolidated InfoEd query (this can take a couple of minutes)...");
    const pool = await getInfoedPool();
    const queryStart = Date.now();
    const result = await pool.request().query(CONSOLIDATED_QUERY);
    const queryElapsed = Math.round((Date.now() - queryStart) / 1000);
    const bare = result.recordset as GrantRowSansPeriod[];

    // #2173 — the account periods are a SECOND query joined in TS rather than a
    // derived table, because as a derived table this stalled the whole import
    // (see ACCOUNT_PERIOD_QUERY). Timed separately on purpose: the failure that
    // caused that was a query getting slower with nothing in the log to show it.
    const periodStart = Date.now();
    const periodResult = await pool.request().query(ACCOUNT_PERIOD_QUERY);
    const periodElapsed = Math.round((Date.now() - periodStart) / 1000);
    const periodRows = periodResult.recordset as AccountPeriodRow[];

    const rows = joinAccountPeriods(bare, periodRows);
    console.log(
      `InfoEd returned ${rows.length} grant rows in ${queryElapsed}s; ` +
        `${periodRows.length} account periods in ${periodElapsed}s.`,
    );

    // Filter to our active CWIDs, then split on whether InfoEd gave us a
    // project period. #2020 — these two losses used to share one predicate and
    // one post-filter total, so a 23.6% drop was invisible in the run log.
    const ours = rows.filter((r) => r.CWID !== null && ourCwidSet.has(r.CWID));
    const dated = ours.filter(
      (r) => r.begin_date !== null && r.end_date !== null,
    );
    const undated = ours.filter(
      (r) => r.begin_date === null || r.end_date === null,
    );
    const undatedFunded = undated.filter((r) => r.Award_Number?.trim()).length;
    console.log(
      `Rows for active CWIDs: ${ours.length} (with project period ${dated.length}, ` +
        `without ${undated.length}, of which ${undatedFunded} carry an award number).`,
    );

    // Adopt a period from RePORTER where one exists. This makes the grant
    // RENDER; it does not make InfoEd correct. Every undated award is recorded
    // as a gap below whether or not it was backfilled — see GrantDateGap.
    const periods = await loadReporterPeriods(undated);
    const prepared: Prepared[] = dated.map((row) => ({
      row,
      datesSource: "infoed" as const,
    }));
    const backfilledIds = new Set<string>();
    for (const row of undated) {
      const period = periods.get(coreProjectNum(row.Award_Number) ?? "");
      if (!period) continue;
      backfilledIds.add(`INFOED-${row.Account_Number}-${row.CWID}`);
      prepared.push({
        row: { ...row, begin_date: period.start, end_date: period.end },
        datesSource: "reporter",
      });
    }
    console.log(
      `Backfilled ${backfilledIds.size} of ${undated.length} undated awards from RePORTER; ` +
        `${undated.length - backfilledIds.size} remain invisible pending an InfoEd fix.`,
    );
    console.log(
      `After filtering to active CWIDs + non-null dates: ${prepared.length} grants.`,
    );

    const inserts = prepared.map(toGrantInsert);

    // Issue #352 — reconcile grants by externalId instead of truncate-and-
    // recreate, so each row keeps its uuid PK across runs and the manual-
    // override layer (ADR-005) can key on it. Updating in place also preserves
    // the abstract / applId enrichment columns written by the gates / nsf /
    // reporter ETLs — the old deleteMany wiped them on every run.
    const existingGrants = await db.write.grant.findMany({
      where: { source: "InfoEd" },
      select: {
        externalId: true, cwid: true, title: true, role: true, funder: true,
        startDate: true, endDate: true, awardNumber: true, source: true,
        datesSource: true, centralOffice: true, intakeType: true,
        programType: true, primeSponsor: true, primeSponsorRaw: true,
        directSponsor: true, directSponsorRaw: true, mechanism: true,
        nihIc: true, isSubaward: true,
      },
    });
    const plan = classifyByExternalId({
      incoming: inserts,
      existing: existingGrants,
      contentKey: (g) =>
        JSON.stringify([
          g.cwid, g.title, g.role, g.funder,
          g.startDate.toISOString().slice(0, 10),
          g.endDate.toISOString().slice(0, 10),
          g.awardNumber, g.source, g.datesSource, g.programType, g.primeSponsor,
          g.primeSponsorRaw, g.directSponsor, g.directSponsorRaw,
          g.mechanism, g.nihIc, g.isSubaward,
          // #2180 — appended (not interleaved) so the key stays readable; a
          // change to either field must re-write the row, or a first run after
          // the migration would leave every unchanged grant NULL forever.
          g.centralOffice, g.intakeType,
        ]),
    });
    if (plan.duplicateExternalIds.length > 0) {
      console.warn(
        `[InfoEd] ${plan.duplicateExternalIds.length} duplicate externalId(s) in ` +
          `source rows — last occurrence wins: ${plan.duplicateExternalIds
            .slice(0, 10)
            .join(", ")}`,
      );
    }

    console.log(
      `Reconciling grants: ${plan.toCreate.length} new, ${plan.toUpdate.length} ` +
        `changed, ${plan.staleExternalIds.length} stale...`,
    );
    for (const batch of chunks(plan.toCreate, INSERT_BATCH)) {
      await db.write.grant.createMany({ data: batch });
    }
    for (const g of plan.toUpdate) {
      await db.write.grant.update({
        where: { externalId: g.externalId },
        data: { ...g, lastRefreshedAt: new Date() },
      });
    }
    // A truncated-but-successful MSSQL read marks every missing grant stale;
    // normal expiration churn is a trickle, so a >10% single-run tombstone
    // means a bad source read, not real attrition.
    assertPruneVolume("infoed:stale-grants", {
      pruning: plan.staleExternalIds.length,
      of: await db.write.grant.count({ where: { source: "InfoEd" } }),
      maxPct: 10,
    });
    let tombstoned = 0;
    if (plan.staleExternalIds.length > 0) {
      tombstoned = (
        await db.write.grant.deleteMany({
          where: { source: "InfoEd", externalId: { in: plan.staleExternalIds } },
        })
      ).count;
    }
    console.log(
      `Grant reconcile complete: +${plan.toCreate.length} ~${plan.toUpdate.length} -${tombstoned}`,
    );
    // AFTER the deleteMany on purpose: a crash between the two leaves an
    // orphaned suppression (the status quo, which integrity now reports),
    // whereas re-pointing FIRST and then crashing would un-hide the stale row
    // that is still there.
    await repointReissuedSuppressions(plan.staleExternalIds, existingGrants, plan.toCreate);
    // AFTER the re-point for the same reason it is after the deleteMany: what
    // survives on a stale id here is an orphan no reissue explains.
    await dropSystemSuppressionsForDeletedGrants(plan.staleExternalIds);

    await reconcileDateGaps(undated, backfilledIds);
    await reconcileConfidentialTitles(inserts);
    // The fin-account map only feeds the MCC shared-resource report; a failure
    // here keeps the previous map and must not fail the committed grant run.
    try {
      await replaceFinAccounts(
        (await pool.request().query(FIN_ACCOUNT_QUERY)).recordset as FinAccountRow[],
      );
    } catch (err) {
      console.error("[InfoEd] infoed_fin_account NOT refreshed; keeping the previous map:", err);
    }

    // Best-effort: only report 29 and the weekly RePORTER run read it.
    try {
      await syncFormerFacultyGrants((isFormer) =>
        rows
          .filter((r) => r.CWID && r.begin_date && r.end_date && isFormer(r.CWID))
          .map((row) => toGrantInsert({ row, datesSource: "infoed" })),
      );
    } catch (err) {
      console.error(
        "[former-faculty-grants] failed (non-fatal):",
        err instanceof Error ? err.message : err,
      );
    }

    await db.write.etlRun.update({
      where: { id: run.id },
      data: {
        status: "success",
        completedAt: new Date(),
        rowsProcessed: inserts.length,
      },
    });

    const elapsed = Math.round((Date.now() - start) / 1000);
    console.log(`InfoEd ETL complete in ${elapsed}s: grants=${inserts.length}`);
  } catch (err) {
    await db.write.etlRun.update({
      where: { id: run.id },
      data: {
        status: "failed",
        completedAt: new Date(),
        errorMessage: err instanceof Error ? err.message : String(err),
      },
    });
    throw err;
  }
}

// Guarded so the pure helpers above (joinAccountPeriods) are unit-testable
// without running the ETL on import — same contract as etl/integrity/index.ts.
if (!process.env.VITEST) {
  main()
    .catch((err) => {
      console.error(err);
      process.exit(1);
    })
    .finally(async () => {
      // `disconnect()`, not `db.write.$disconnect()`: reflectGrantSuppressions
      // reads through `db.read`, which is a SECOND pool wherever
      // DATABASE_URL_RO is set. Leaving it open holds the event loop and the
      // task burns its full Step Functions `.sync` timeout after main() resolves.
      await disconnect();
      await closeInfoedPool();
    });
}
