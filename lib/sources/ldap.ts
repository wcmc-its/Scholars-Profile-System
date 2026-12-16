/**
 * LDAP connection helper for the ED ETL.
 *
 * Env vars use a SCHOLARS_LDAP_* namespace to avoid colliding with other
 * tooling that might also be reading LDAP_* in the user's shell. Defaults
 * mirror ReCiter-Institutional-Client conventions:
 *
 *   SCHOLARS_LDAP_URL              (required) — full ldaps://host:port
 *   SCHOLARS_LDAP_BIND_PASSWORD    (required) — password for the bind DN
 *   SCHOLARS_LDAP_BIND_DN          (optional) — defaults to inst.client service DN
 *   SCHOLARS_LDAP_SEARCH_BASE      (optional) — defaults to ou=people,...
 *   SCHOLARS_LDAP_ACTIVE_FILTER    (optional) — defaults to active-academic filter
 */
import { Client } from "ldapts";

export const DEFAULT_BIND_DN = "cn=reciter,ou=binds,dc=weill,dc=cornell,dc=edu";
export const DEFAULT_SEARCH_BASE = "ou=people,dc=weill,dc=cornell,dc=edu";
/** Doctoral-student person records. ED removed the former top-level
 *  `ou=students` subtree (2026-07-03 probe: the directory root now exposes only
 *  ou=People + ou=Groups); PhD students now live under the students SOR, next to
 *  the faculty/employee/nyp SORs — one `weillCornellEduSORRecord` person entry per
 *  student, with nested `weillCornellEduSORRoleRecord` program rows read separately
 *  by fetchPhdStudentProgramRecords (#195). */
export const DEFAULT_STUDENT_SEARCH_BASE =
  "ou=students,ou=sors,dc=weill,dc=cornell,dc=edu";
/** WOOFA-sourced System-of-Record for faculty academic appointments. One LDAP
 *  entry per appointment row with per-appointment dept, dates, status, etc.
 *  We pull from here instead of the multi-valued `title` attribute on the
 *  person entry — that mixed clinical/admin roles in with academic appointments
 *  and had no per-row dates or status. */
export const DEFAULT_FACULTY_SOR_BASE =
  "ou=faculty,ou=sors,dc=weill,dc=cornell,dc=edu";
export const DEFAULT_ACTIVE_FILTER =
  "(&(objectClass=eduPerson)(weillCornellEduPersonTypeCode=academic))";
/** Phase 2 — PhD and MD students (degree code PHD or MD). Both are hidden
 *  identity classes; MD students are loaded so their program unit's staff can
 *  be granted edit access (lib/non-academic-units.ts).
 *  Pin `weillCornellEduSORRecord` so a subtree search under the students SOR
 *  returns the person entries and NOT the nested SORRoleRecord program rows,
 *  which carry a CWID + PHD degreeCode but no name/personType and would otherwise
 *  project to junk scholar rows. */
export const DEFAULT_DOCTORAL_STUDENT_FILTER =
  "(&(objectClass=weillCornellEduSORRecord)(|(weillCornellEduDegreeCode=PHD)(weillCornellEduDegreeCode=MD)))";
/** Faculty SOR search: only currently-active appointments. Excludes
 *  faculty:expired rows so the profile sidebar shows live titles only. */
export const DEFAULT_FACULTY_SOR_FILTER =
  "(&(objectClass=weillCornellEduSORRoleRecord)(weillCornellEduStatus=faculty:active))";
// ponytail: faculty:expired is the documented historical token (see active-filter comment); confirm against a live LDAP probe before staging rollout — upgrade path: widen to (!(...faculty:active)) if other historical statuses exist.
export const DEFAULT_FACULTY_SOR_HISTORICAL_FILTER =
  "(&(objectClass=weillCornellEduSORRoleRecord)(weillCornellEduStatus=faculty:expired))";

/** WOOFA-sourced System-of-Record for employee records. Carries the
 *  `manager` attribute (full DN of the reporting manager) used for the
 *  postdoc-mentor lookup (issue #5) and the division-chief manager-graph
 *  detection (issue #16, Path B). */
export const DEFAULT_EMPLOYEE_SOR_BASE =
  "ou=employees,ou=sors,dc=weill,dc=cornell,dc=edu";
/** Employee SOR search: only currently-active employee records. */
export const DEFAULT_EMPLOYEE_SOR_FILTER =
  "(&(objectClass=weillCornellEduSORRecord)(weillCornellEduStatus=employee:active))";

/** NYP affiliates SOR — `ou=nyp affiliates,ou=sors`. One LDAP entry per active
 *  NYP role record. Used to surface NewYork-Presbyterian Hospital titles on
 *  the scholar profile as a secondary appointment below the WCM appointments
 *  (issue #162). */
export const DEFAULT_NYP_AFFILIATES_SOR_BASE =
  "ou=nyp affiliates,ou=sors,dc=weill,dc=cornell,dc=edu";
/** NYP affiliates filter: only currently-active affiliate records. */
export const DEFAULT_NYP_AFFILIATES_FILTER =
  "(&(objectClass=weillCornellEduSORRecord)(weillCornellEduStatus=affiliate:active))";

/** Attributes we pull on the active-faculty search. */
export const ED_FACULTY_ATTRIBUTES = [
  "weillCornellEduCWID",
  // The person's Cornell NetID (-> Scholar.netid). Probe 2026-11-12: 1,860 ED
  // people carry one; 284 equal the CWID (merged namespace), the rest are a
  // second, Cornell-side identity for the same human (etl/identity-links).
  "weillCornellEduNetID",
  "weillCornellEduPrimaryTitle",
  // Probe 2026-09-22: an HR-curated override for the primary title, carried
  // on the PEOPLE branch only (the faculty SOR does not return it). Present
  // on 49 of 8,769 active academic entries, always single-valued, and never
  // present without a primary title. Outranks the primary title in
  // `lib/scholar-title.ts`.
  "weillCornellEduWorkingTitle",
  "weillCornellEduMiddleName",
  // Curated human-readable display name from the directory. Preferred over
  // the constructed `givenName + sn` form so initials, middle names, and
  // capitalization conventions ("M. Cary Reid") are honored. Falls back to
  // the constructed form when absent.
  "displayName",
  // Multi-valued leaf-class array — the live WCM directory carries the rich
  // taxonomy here ("academic", "academic-faculty", "academic-faculty-weillfulltime",
  // "academic-nonfaculty-postdoc", etc.). Probe 2026-05-04 (debug session
  // recent-contributions-hidden): the array carries the leaf-level signal we need
  // for deriveRoleCategory; the scalar is just the umbrella value "academic".
  "weillCornellEduPersonTypeCode",
  // Single-valued canonical primary type — preferred signal when populated
  // (e.g. "employee-faculty-new-york-fulltime", "employee-postdoc-new-york").
  // Probe 2026-05-04: covers ~99% of active scholars; falls back to the array
  // for the residual ~27 entries with NULL primary.
  "weillCornellEduPrimaryPersonTypeCode",
  "weillCornellEduDepartment",
  "givenName",
  "sn",
  "cn",
  "mail",
  // Multi-valued Web Directory release-code for the email field. A *set* of
  // audiences the email is released to ("institution", "public"). Drives
  // Scholar.emailVisibility (most-permissive-wins, fail-closed) so the profile
  // and export honor the scholar's directory preference. See
  // docs/email-visibility-spec.md.
  "weillCornellEduReleaseCode;mail",
  "ou",
  "title",
  "departmentNumber",
  // Phase 2 — the design spec assumes a populated weillCornellEduFTE attribute for
  // the full_time_faculty rule. Probe 2026-05-04: this attribute is NOT populated
  // in the live WCM directory; the FTE signal is encoded directly into the
  // *PersonTypeCode* values ("-fulltime"/"-weillfulltime" suffixes). The attribute
  // stays in the request list for forward-compat in case the schema changes.
  "weillCornellEduFTE",
  "weillCornellEduDegreeCode",  // Phase 2 — drives doctoral_student derivation
  // Phase 3 — D-02 org-unit attributes for Department/Division population.
  // Probe 2026-05-03 (03-LDAP-PROBE.md): weillCornellEduOrgUnitCode is the authoritative
  // org-unit attribute (refactored schema). weillCornellEduDepartmentCode is a 10-digit
  // legacy numeric code (populated but not the stable org-unit join key).
  "weillCornellEduOrgUnit",                  // returns subtypes ;level1 / ;level2
  "weillCornellEduOrgUnit;level1",           // dept name
  "weillCornellEduOrgUnit;level2",           // division name (when present)
  "weillCornellEduOrgUnitCode",
  "weillCornellEduOrgUnitCode;level1",       // dept code (e.g. N1280)
  "weillCornellEduOrgUnitCode;level2",       // division code (e.g. N2856)
  "weillCornellEduPrimaryOrgUnit;level1",    // primary appointment dept name
  "weillCornellEduPrimaryOrgUnitCode;level1",// primary appointment dept code
  "weillCornellEduPrimaryOrgUnit;level2",    // primary level2 name (a student's program)
  "weillCornellEduPrimaryOrgUnitCode;level2",// primary level2 code
  "weillCornellEduPrimaryDepartment",        // primary dept name (single-value)
  "weillCornellEduPrimaryDepartmentCode",    // primary dept code (legacy 10-digit)
  "weillCornellEduDepartmentCode",           // multi-valued legacy 10-digit code
  "weillCornellEduDepartment",               // multi-valued dept name (per-appointment)
  // Institution code of the primary appointment (WCMC, WCMC-Q, HMC, SIDRA,
  // HSS, ...). Feeds `Scholar.primaryOrgCode` → institution administrators
  // (lib/institutions.ts). Verbose names are NOT in ED — ReCiter's
  // getVerbosePrimaryOrganization switch is the only mapping. Option-tagged
  // per SOR on the person entry (probe 2026-09-21: every faculty:active
  // person carries `;faculty`, some also `;employee` / `;affiliate` /
  // `;cornell-ithaca`); ldapts surfaces the tagged key, so request it
  // explicitly like `weillCornellEduReleaseCode;mail`.
  "weillCornellEduPrimaryOrganization",
  "weillCornellEduPrimaryOrganization;faculty",
  // Pre-concatenated postnominal degree string (e.g. "MD", "MD, MPH"). Lives
  // on the person entry — also present on the SOR parent (weillCornellEduSORRecord)
  // but NOT on the Role subordinates that fetchActiveFacultyAppointments filters
  // for, so the people branch is the simpler source.
  "weillCornellEduDegree",
  // Issue #165 — canonical clinical profile URL on weillcornell.org. The
  // attribute is option-tagged (`labeledURI;pops`); ldapts surfaces it
  // under the same tagged key when requested explicitly. The bare
  // `labeledURI` is requested too as a defensive fallback in case the
  // tag isn't carried on every entry.
  "labeledURI",
  "labeledURI;pops",
] as const;

/** Effective email release audience (most-permissive-wins, fail-closed). */
export type EmailReleaseAudience = "public" | "institution" | "none";

/**
 * Parse the multi-valued Web Directory attribute `weillCornellEduReleaseCode;mail`
 * to a single effective audience. The attribute is a *set* of audiences the email
 * is released to; we take the most permissive value present and fail closed when
 * the set is empty / absent / carries only unrecognized values (incl. an explicit
 * `private`). Confirmed against live record `paa2013` (`{institution, public}` →
 * `public`). See docs/email-visibility-spec.md.
 *
 *   contains 'public'           → 'public'      (with or without 'institution')
 *   else contains 'institution' → 'institution'
 *   else                        → 'none'        (fail-closed default)
 */
export function parseEmailReleaseAudience(values: unknown): EmailReleaseAudience {
  const set = allStrings(values).map((v) => v.trim().toLowerCase());
  if (set.includes("public")) return "public";
  if (set.includes("institution")) return "institution";
  return "none";
}

/**
 * Internal HR appointment-workflow annotations that ED appends to a title in
 * parentheses. These describe where a person sits in the HR workflow, not what
 * they are, and must never reach a public surface (#2208: `(Pending Appointment
 * at Rank)` rendered in the profile `<title>`, the `<meta name="description">`,
 * the name subtitle and the Appointments card — so it would also have shown in
 * search-engine result snippets).
 *
 * This is deliberately a NARROW rule, not "strip every trailing parenthetical".
 * Enumerated 2026-08-05 over the 7,635 indexed scholars matching the
 * professor / instructor / lecturer title slices, every parenthetical in an ED
 * title is one of exactly three kinds:
 *   - rank modifiers that ARE public credentials — `(Voluntary)`, `(Courtesy)`;
 *   - sub-specialty qualifiers — `(Plastic Surgery)`, `(Transplantation)`,
 *     `(Vascular Surgery)`, `(Dentistry, Oral and Maxillofacial Surgery)`, … ;
 *   - `(Pending Appointment at Rank)`, the only workflow annotation present.
 * A blanket strip would delete ~2,100 legitimate credentials to remove ~58
 * annotations, so the rule keys on the leading word "Pending" — no WCM academic
 * credential starts with it, and it also covers any `(Pending …)` variant HR
 * emits later. Add alternatives here if another workflow state shows up.
 */
const INTERNAL_HR_ANNOTATION_RE = /\s*\(\s*pending\b[^)]*\)/gi;

/**
 * Strip internal HR annotations from an ED-sourced title. Applied at the LDAP
 * projection boundary so every consumer of an ED title — Scholar.primaryTitle,
 * Appointment.title (active AND historical), the /edit directory typeaheads —
 * gets the cleaned value, and no future render surface has to re-learn to strip
 * it. Whitespace left behind by the removal is collapsed.
 *
 * Returns null only for null/absent input. A title that is *nothing but* an
 * annotation keeps its raw value: an empty subtitle is a worse public defect
 * than the annotation it replaced.
 *
 * Exported for unit tests (tests/unit/ldap-title-normalisation.test.ts).
 */
export function stripInternalHrAnnotation(raw: string | null): string | null {
  if (raw === null) return null;
  const stripped = raw
    .replace(INTERNAL_HR_ANNOTATION_RE, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  return stripped.length > 0 ? stripped : raw;
}

export type EdFacultyEntry = {
  cwid: string;
  preferredName: string;
  fullName: string;
  /** ED title with internal HR annotations removed — see
   *  {@link stripInternalHrAnnotation}. */
  primaryTitle: string | null;
  /** ED `weillCornellEduWorkingTitle`, same annotation strip as
   *  `primaryTitle`. Outranks it in `lib/scholar-title.ts`. Null for the ~99%
   *  of entries that carry no working title. */
  workingTitle: string | null;
  primaryDepartment: string | null;
  /** ED `weillCornellEduPrimaryOrganization` — institution code of the primary
   *  appointment (`WCMC`, `WCMC-Q`, `HMC`, ...). See lib/institutions.ts. */
  primaryOrgCode: string | null;
  email: string | null;
  /** ED `weillCornellEduNetID`, lowercased; null when absent. */
  netid: string | null;
  /** Effective email release audience derived from the multi-valued
   *  `weillCornellEduReleaseCode;mail` attribute (most-permissive-wins,
   *  fail-closed). Persisted to `Scholar.emailVisibility` and gates email
   *  display/export. Defaults to 'none' when the attribute is absent. */
  emailVisibility: EmailReleaseAudience;
  // Phase 2 — feeds deriveRoleCategory in etl/ed/index.ts.
  //
  // primaryPersonTypeCode: scalar "best single signal" value; preferred when populated.
  //   Examples: "employee-faculty-new-york-fulltime", "employee-postdoc-new-york",
  //             "faculty-affiliated-non-employee", "academic-prestart".
  //
  // personTypeCodes: multi-valued leaf-class array carrying the rich taxonomy.
  //   Examples: ["academic", "academic-faculty", "academic-faculty-weillfulltime", ...].
  //   Used as fallback when primaryPersonTypeCode is null and as a tiebreaker for
  //   fellow vs postdoc detection (the array distinguishes "academic-nonfaculty-postdoc"
  //   from "academic-nonfaculty-postdoc-fellow").
  primaryPersonTypeCode: string | null;
  personTypeCodes: string[];
  fte: number | null;
  ou: string;
  degreeCode: string | null;
  /** Pre-concatenated postnominal degree string from `weillCornellEduDegree`
   *  on the person entry (e.g. "MD", "MD, MPH"). Null when absent. */
  degree: string | null;
  // Phase 3 — D-02 org-unit fields. Nullable: not all entries have all three.
  deptCode: string | null;       // primary department code (level1 in org-unit hierarchy)
  divCode: string | null;        // division code (level2 in org-unit hierarchy)
  orgUnit: string | null;        // human-readable "level2 · level1" string for display fallback
  /** Person-entry primary level2 (code + name). Read only for student-program
   *  units (`resolveStudentProgramUnit`, etl/ed/index.ts); everyone else's
   *  division comes from the SOR appointment. */
  level2Code: string | null;
  level2Name: string | null;
  /** Issue #165 — canonical clinical profile URL from `labeledURI;pops`
   *  (e.g. "https://weillcornell.org/matthewfink"). Already normalized to
   *  https:// at projection time. Null when the attribute is absent. */
  clinicalProfileUrl: string | null;
};

/**
 * Open a bound LDAP connection. Caller is responsible for `await client.unbind()`.
 */
export async function openLdap(): Promise<Client> {
  const url = process.env.SCHOLARS_LDAP_URL;
  const password = process.env.SCHOLARS_LDAP_BIND_PASSWORD;
  const bindDn = process.env.SCHOLARS_LDAP_BIND_DN ?? DEFAULT_BIND_DN;
  if (!url) throw new Error("SCHOLARS_LDAP_URL is not set");
  if (!password) throw new Error("SCHOLARS_LDAP_BIND_PASSWORD is not set");

  const client = new Client({ url, timeout: 30_000, connectTimeout: 10_000 });
  await client.bind(bindDn, password);
  return client;
}

/**
 * Search active academic-type entries and project to the EdFacultyEntry shape.
 * Returns one entry per CWID; skips records without a CWID.
 */
export async function fetchActiveFaculty(client: Client): Promise<EdFacultyEntry[]> {
  const searchBase = process.env.SCHOLARS_LDAP_SEARCH_BASE ?? DEFAULT_SEARCH_BASE;
  const filter = process.env.SCHOLARS_LDAP_ACTIVE_FILTER ?? DEFAULT_ACTIVE_FILTER;
  const { searchEntries } = await client.search(searchBase, {
    scope: "sub",
    filter,
    attributes: [...ED_FACULTY_ATTRIBUTES],
    paged: { pageSize: 500 },
  });

  return projectEntries(searchEntries, /* fallbackOu */ "people");
}

/** Structured faculty appointment row sourced from
 *  `ou=faculty,ou=sors,dc=weill,dc=cornell,dc=edu` (WOOFA SOR). One per active
 *  academic appointment — fields mirror what the profile sidebar renders.
 *
 *  Org-unit fields come from the LDAP subtype attributes
 *  `weillCornellEduOrgUnit;level1` (dept name), `weillCornellEduOrgUnit;level2`
 *  (division name), and matching `weillCornellEduOrgUnitCode;level{1,2}`
 *  (probed 2026-05-06 against ccole). level2 is null for appointments
 *  without a sub-department (e.g. Library, where the dept itself is the
 *  leaf unit). */
export type EdFacultyAppointment = {
  cwid: string;
  title: string;
  /** Per-appointment department NAME (level1). Same value previously stored
   *  as `organization` — kept under that name for back-compat with existing
   *  callers, plus deptCode below for the FK join. */
  organization: string | null;
  startDate: Date | null;
  /** Null when the SOR end-date is the 2099-06-30 sentinel (= indefinite). */
  endDate: Date | null;
  isPrimary: boolean;
  /** Stable per-appointment ID from `weillCornellEduSORID`, prefixed for
   *  attribution. Survives ETL reruns so the externalId column doesn't churn. */
  externalId: string;
  /** Joint-appointment flag (e.g. "The Bruce Webster Professor of Internal
   *  Medicine" is a Joint appointment in Medicine while Crystal's primary
   *  dept is Genetic Medicine). Available to UI if needed. */
  isJoint: boolean;
  /** Stable level1 dept code (e.g. "N1280" for Medicine). Use as Scholar.deptCode. */
  deptCode: string | null;
  /** Stable level2 division code (e.g. "N2856" for General Internal Medicine).
   *  Null when the appointment is at the dept level (no sub-division). */
  divCode: string | null;
  /** Division NAME (level2). Used to upsert the Division row's display name. */
  divName: string | null;
};

const FACULTY_SOR_ATTRS = [
  "weillCornellEduCWID",
  "title",
  "weillCornellEduDepartment",
  "weillCornellEduStartDate",
  "weillCornellEduEndDate",
  "weillCornellEduPrimaryEntry",
  "weillCornellEduStatus",
  "weillCornellEduSORID",
  "weillCornellEduType",
  // Bare base attribute requests usually return ALL subtypes as separate
  // keys in ldapts. Listing the explicit subtype names too is harmless and
  // documents the assumption.
  "weillCornellEduOrgUnit",
  "weillCornellEduOrgUnit;level1",
  "weillCornellEduOrgUnit;level2",
  "weillCornellEduOrgUnitCode",
  "weillCornellEduOrgUnitCode;level1",
  "weillCornellEduOrgUnitCode;level2",
] as const;

/** Fetch all currently-active faculty appointment records across every
 *  scholar in one paginated search. Caller groups by CWID before write.
 *  Filter is `weillCornellEduStatus=faculty:active` so expired rows don't
 *  reach the database (no need to mirror the SOR's history table). */
/** #2206 — faculty SOR PERSON (parent) records: one `weillCornellEduSORRecord`
 *  per active faculty member, the parent of the Role rows the appointment
 *  search reads. It carries `weillCornellEduDegree`, the same way the students
 *  SOR parent does for doctoral students (the only population whose
 *  `postnominal` was ever populated in prod). */
export const DEFAULT_FACULTY_SOR_PERSON_FILTER =
  "(&(objectClass=weillCornellEduSORRecord)(weillCornellEduStatus=faculty:active))";

/** Pure projection: cwid -> trimmed `weillCornellEduDegree` from SOR person
 *  entries. Entries with no CWID or a blank degree are skipped; the first
 *  non-blank value per CWID wins. */
export function collectSorDegrees(
  searchEntries: ReadonlyArray<Record<string, unknown>>,
): Map<string, string> {
  const out = new Map<string, string>();
  for (const e of searchEntries) {
    const cwid = firstString(e.weillCornellEduCWID);
    const degree = firstString(e.weillCornellEduDegree)?.trim();
    if (!cwid || !degree || out.has(cwid)) continue;
    out.set(cwid, degree);
  }
  return out;
}

/** #2206 — fetch the faculty SOR parent records' degree string, keyed by CWID.
 *  Fallback source for `Scholar.postnominal` when the people-branch entry
 *  returns no `weillCornellEduDegree` (0/7,721 faculty in prod, while the
 *  students SOR parent populated 690/691). */
export async function fetchFacultySorDegrees(client: Client): Promise<Map<string, string>> {
  const searchBase =
    process.env.SCHOLARS_LDAP_FACULTY_SOR_BASE ?? DEFAULT_FACULTY_SOR_BASE;
  const { searchEntries } = await client.search(searchBase, {
    scope: "sub",
    filter: DEFAULT_FACULTY_SOR_PERSON_FILTER,
    attributes: ["weillCornellEduCWID", "weillCornellEduDegree"],
    paged: { pageSize: 500 },
  });
  return collectSorDegrees(searchEntries);
}

export async function fetchActiveFacultyAppointments(
  client: Client,
): Promise<EdFacultyAppointment[]> {
  const filter =
    process.env.SCHOLARS_LDAP_FACULTY_SOR_FILTER ?? DEFAULT_FACULTY_SOR_FILTER;
  return fetchFacultyAppointmentsByFilter(client, filter, "ED-FACULTY-");
}

/** Fetch every faculty appointment record with status `faculty:expired` from
 *  the WOOFA SOR. Historical (alumni/prior) appointments — hidden from the
 *  public profile unless a curator reveals them (see Appointment.showOnProfile),
 *  but always included in the CV export. The distinct externalId prefix
 *  ("ED-FACULTY-HIST-") keeps a role that transitions active→expired from
 *  colliding with its old active row on the externalId unique constraint
 *  (same SORID, different status/source). */
export async function fetchHistoricalFacultyAppointments(
  client: Client,
): Promise<EdFacultyAppointment[]> {
  const filter =
    process.env.SCHOLARS_LDAP_FACULTY_SOR_HISTORICAL_FILTER ??
    DEFAULT_FACULTY_SOR_HISTORICAL_FILTER;
  return fetchFacultyAppointmentsByFilter(client, filter, "ED-FACULTY-HIST-");
}

/** Shared search + projection body for the faculty SOR. `filter` selects the
 *  status slice (active vs expired) and `externalIdPrefix` stamps the stable
 *  per-appointment ID so active and historical rows for the same SORID don't
 *  collide on the externalId unique constraint. */
async function fetchFacultyAppointmentsByFilter(
  client: Client,
  filter: string,
  externalIdPrefix: string,
): Promise<EdFacultyAppointment[]> {
  const searchBase =
    process.env.SCHOLARS_LDAP_FACULTY_SOR_BASE ?? DEFAULT_FACULTY_SOR_BASE;
  const { searchEntries } = await client.search(searchBase, {
    scope: "sub",
    filter,
    attributes: [...FACULTY_SOR_ATTRS],
    paged: { pageSize: 500 },
  });

  const out: EdFacultyAppointment[] = [];
  for (const e of searchEntries) {
    const cwid = firstString(e.weillCornellEduCWID);
    // #2208 — the SOR `title` reaches the public Appointments card verbatim.
    const title = stripInternalHrAnnotation(firstString(e.title));
    const sorId = firstString(e.weillCornellEduSORID);
    if (!cwid || !title || !sorId) continue;

    // Subtype-aware reads. ldapts surfaces option-tagged attributes with
    // their tag suffix in the key (probed: "weillCornellEduOrgUnit;level1").
    const r = e as Record<string, unknown>;
    const deptName =
      firstString(r["weillCornellEduOrgUnit;level1"]) ??
      firstString(r["weillCornellEduDepartment"]);
    const divName = firstString(r["weillCornellEduOrgUnit;level2"]);
    const deptCode = firstString(r["weillCornellEduOrgUnitCode;level1"]);
    const divCode = firstString(r["weillCornellEduOrgUnitCode;level2"]);

    out.push({
      cwid,
      title,
      organization: deptName,
      startDate: parseLdapGeneralizedTime(firstString(e.weillCornellEduStartDate)),
      endDate: parseLdapGeneralizedTime(firstString(e.weillCornellEduEndDate)),
      isPrimary: firstString(e.weillCornellEduPrimaryEntry) === "TRUE",
      externalId: `${externalIdPrefix}${sorId}`,
      isJoint: firstString(e.weillCornellEduType) === "Joint",
      deptCode,
      divCode,
      divName,
    });
  }
  return out;
}

/** Employee SOR record. One LDAP entry per active employee row in
 *  `ou=employees,ou=sors`. A scholar may have multiple rows (concurrent
 *  appointments); callers collapse by CWID before consuming.
 *
 *  `managerCwid` is parsed from the `manager` attribute, which carries a
 *  full DN like `uid=par9082,ou=people,dc=weill,dc=cornell,dc=edu`. The
 *  CWID is the value of the first `uid=` RDN (lowercased). Returns null
 *  on missing/malformed DNs. */
export type EdEmployeeRecord = {
  cwid: string;
  managerCwid: string | null;
  sorId: string;
  isPrimary: boolean;
  /** `weillCornellEduOrgUnit;level3` — HR's lab unit ("Sallie Permar
   *  Research"). Fallback PI signal when `manager` is a lab administrator
   *  rather than the PI; see `labPiNameKey`. */
  labUnitName: string | null;
};

const EMPLOYEE_SOR_ATTRS = [
  "weillCornellEduCWID",
  "manager",
  "weillCornellEduStatus",
  "weillCornellEduSORID",
  "weillCornellEduPrimaryEntry",
  "weillCornellEduOrgUnit;level3",
] as const;

/** Fetch all currently-active employee SOR records in one paginated search.
 *  One row per appointment (a scholar may appear multiple times). Caller
 *  should collapse rows per CWID — see `collapseEmployeeRecordsByCwid`. */
export async function fetchActiveEmployeeRecords(
  client: Client,
): Promise<EdEmployeeRecord[]> {
  const searchBase =
    process.env.SCHOLARS_LDAP_EMPLOYEE_SOR_BASE ?? DEFAULT_EMPLOYEE_SOR_BASE;
  const filter =
    process.env.SCHOLARS_LDAP_EMPLOYEE_SOR_FILTER ?? DEFAULT_EMPLOYEE_SOR_FILTER;
  const { searchEntries } = await client.search(searchBase, {
    scope: "sub",
    filter,
    attributes: [...EMPLOYEE_SOR_ATTRS],
    paged: { pageSize: 500 },
  });

  const out: EdEmployeeRecord[] = [];
  for (const e of searchEntries) {
    const cwid = firstString(e.weillCornellEduCWID);
    const sorId = firstString(e.weillCornellEduSORID);
    if (!cwid || !sorId) continue;
    const managerDn = firstString(e.manager);
    out.push({
      cwid: cwid.toLowerCase(),
      managerCwid: parseManagerCwid(managerDn),
      sorId,
      isPrimary: firstString(e.weillCornellEduPrimaryEntry) === "TRUE",
      labUnitName: firstString((e as Record<string, unknown>)["weillCornellEduOrgUnit;level3"]),
    });
  }
  return out;
}

/** NYP affiliate title row — one per active NYP role record. The title is
 *  normalized by `normalizeNypTitle()` before write so sub-specialty suffixes
 *  ("Physician - Neurology") collapse to the role only ("Physician"). */
export type EdNypAffiliateTitle = {
  cwid: string;
  /** Already-normalized role string (sub-specialty stripped). */
  title: string;
};

const NYP_AFFILIATES_ATTRS = [
  "weillCornellEduCWID",
  "title",
  "weillCornellEduStatus",
] as const;

/** Strip a `" - <specialty>"` suffix from a raw NYP title. Preserves casing.
 *  Examples:
 *    "Physician"               → "Physician"
 *    "Physician - Neurology"   → "Physician"
 *    "Attending - Cardiology"  → "Attending"
 *  Rule: split on the first occurrence of " - " (space-dash-space) and keep
 *  the left side. Trailing whitespace trimmed. Bare hyphens inside a word
 *  (e.g. "Co-Director") are preserved. */
export function normalizeNypTitle(raw: string): string {
  const idx = raw.indexOf(" - ");
  const left = idx >= 0 ? raw.slice(0, idx) : raw;
  return left.trim();
}

/** Fetch all currently-active NYP affiliate title records in one paginated
 *  search. Caller filters to known CWIDs and dedupes (cwid, normalizedTitle)
 *  before insert. */
export async function fetchActiveNypAffiliates(
  client: Client,
): Promise<EdNypAffiliateTitle[]> {
  const searchBase =
    process.env.SCHOLARS_LDAP_NYP_AFFILIATES_BASE ??
    DEFAULT_NYP_AFFILIATES_SOR_BASE;
  const filter =
    process.env.SCHOLARS_LDAP_NYP_AFFILIATES_FILTER ??
    DEFAULT_NYP_AFFILIATES_FILTER;
  const { searchEntries } = await client.search(searchBase, {
    scope: "sub",
    filter,
    attributes: [...NYP_AFFILIATES_ATTRS],
    paged: { pageSize: 500 },
  });

  const out: EdNypAffiliateTitle[] = [];
  for (const e of searchEntries) {
    const cwid = firstString(e.weillCornellEduCWID);
    const rawTitle = firstString(e.title);
    if (!cwid || !rawTitle) continue;
    const title = normalizeNypTitle(rawTitle);
    if (!title) continue;
    out.push({ cwid: cwid.toLowerCase(), title });
  }
  return out;
}

/** Issue #183 — Postdoc employment role record from `ou=employees,ou=sors`.
 *  One entry per postdoc appointment (a postdoc may have multiple if they
 *  re-appointed). Both currently-active and expired records are pulled so
 *  alumni postdocs surface on the mentor's profile.
 *
 *  Mentor (= reporting PI) comes from the `manager` attribute on the role
 *  record itself — parsed by `parseManagerCwid`. Names of the postdoc
 *  themselves are NOT on the role record; the ETL resolves them via a
 *  separate name lookup against `ou=people` (`fetchPersonNamesByCwid`).
 *
 *  Privacy: attribute list is the minimum required — no DOB, SSN-equivalents,
 *  postalCode, employeeNumber, or mail. See memory note feedback_ldap_minimal_attrs.
 */
export type EdPostdocEmploymentRecord = {
  cwid: string;
  managerCwid: string | null;
  sorId: string;
  status: string;
  title: string | null;
  roleCode: string | null;
  startDate: Date | null;
  endDate: Date | null;
  isPrimary: boolean;
  /** See `EdEmployeeRecord.labUnitName`. */
  labUnitName: string | null;
};

const POSTDOC_EMPLOYMENT_ATTRS = [
  "weillCornellEduCWID",
  "manager",
  "weillCornellEduStartDate",
  "weillCornellEduEndDate",
  "weillCornellEduStatus",
  "weillCornellEduSORID",
  "weillCornellEduRoleCode",
  "title",
  "weillCornellEduPrimaryEntry",
  "weillCornellEduOrgUnit;level3",
] as const;

/** Active + expired postdoc role records. The role-code branch is the
 *  primary signal (`06` = "Post Doc. Assoc-Sal" in WCM HR); the title
 *  branch is a fallback in case a legacy record is missing the code. */
export const DEFAULT_POSTDOC_EMPLOYMENT_FILTER =
  "(&(objectClass=weillCornellEduSORRoleRecord)" +
  "(|(weillCornellEduRoleCode=06)(title=Postdoctoral*))" +
  "(|(weillCornellEduStatus=employee:active)(weillCornellEduStatus=employee:expired)))";

/** Fetch every postdoc employment role record under `ou=employees,ou=sors`
 *  (both active and expired). Caller is responsible for downstream tombstone
 *  handling — what isn't in this result set should be deleted from
 *  `postdoc_mentor_relationship`.
 *
 *  Connection handling: opens its own short-lived ldapts client and unbinds
 *  on completion. The shared ETL client experienced sporadic `0x20`
 *  noSuchObject errors on paged sub-searches late in a long ETL run
 *  (probed 2026-05-13 against ed.weill.cornell.edu — the same call succeeds
 *  on a fresh client). Owning the client locally isolates this fetcher
 *  from whatever connection state the long-lived ETL client accumulates. */
export async function fetchAllPostdocEmploymentRecords(): Promise<
  EdPostdocEmploymentRecord[]
> {
  const searchBase =
    process.env.SCHOLARS_LDAP_EMPLOYEE_SOR_BASE ?? DEFAULT_EMPLOYEE_SOR_BASE;
  const filter =
    process.env.SCHOLARS_LDAP_POSTDOC_EMPLOYMENT_FILTER ??
    DEFAULT_POSTDOC_EMPLOYMENT_FILTER;
  const client = await openLdap();
  try {
    const { searchEntries } = await client.search(searchBase, {
      scope: "sub",
      filter,
      attributes: [...POSTDOC_EMPLOYMENT_ATTRS],
      paged: { pageSize: 500 },
    });

    const out: EdPostdocEmploymentRecord[] = [];
    for (const e of searchEntries) {
      const cwid = firstString(e.weillCornellEduCWID);
      const sorId = firstString(e.weillCornellEduSORID);
      const status = firstString(e.weillCornellEduStatus);
      if (!cwid || !sorId || !status) continue;
      const managerDn = firstString(e.manager);
      out.push({
        cwid: cwid.toLowerCase(),
        managerCwid: parseManagerCwid(managerDn),
        sorId,
        status,
        title: firstString(e.title),
        roleCode: firstString(e.weillCornellEduRoleCode),
        startDate: parseLdapGeneralizedTime(firstString(e.weillCornellEduStartDate)),
        endDate: parseLdapGeneralizedTime(firstString(e.weillCornellEduEndDate)),
        isPrimary: firstString(e.weillCornellEduPrimaryEntry) === "TRUE",
        labUnitName: firstString((e as Record<string, unknown>)["weillCornellEduOrgUnit;level3"]),
      });
    }
    return out;
  } finally {
    try {
      await client.unbind();
    } catch {
      // unbind failures are non-fatal — the connection will be closed by the
      // server when the process exits anyway.
    }
  }
}

/** A volunteer's affiliate role record from `ou=affiliates,ou=sors` (2026-10-14,
 *  report 7's "Volunteer or intern" type). ED records interns as volunteers:
 *  9,199 of 9,245 `affiliate-volunteer` records are titled just "Volunteer",
 *  and no intern role code exists. Active and expired alike, so past
 *  volunteers pair too.
 *
 *  `manager` is option-tagged on these records — `manager;sponsor`,
 *  `manager;manager`, `manager;requester` (each a `uid=<cwid>,ou=people` DN).
 *  Requesting the bare `manager` returns every tagged variant; the sponsor
 *  and the manager are kept, the requester is not.
 *
 *  Privacy: CWIDs, the two people DNs, the dates and the status only. */
export type EdVolunteerRoleRecord = {
  cwid: string;
  sorId: string;
  status: string | null;
  sponsorCwid: string | null;
  managerCwid: string | null;
  startDate: Date | null;
  endDate: Date | null;
};

export const DEFAULT_AFFILIATE_SOR_BASE = "ou=affiliates,ou=sors,dc=weill,dc=cornell,dc=edu";
export const VOLUNTEER_ROLE_FILTER =
  "(&(objectClass=weillCornellEduSORRoleRecord)(weillCornellEduRoleCode=affiliate-volunteer))";
const VOLUNTEER_ROLE_ATTRS = [
  "weillCornellEduCWID",
  "weillCornellEduSORID",
  "weillCornellEduStatus",
  "manager",
  "weillCornellEduStartDate",
  "weillCornellEduEndDate",
] as const;

/** Every volunteer affiliate role record (active + expired). Its own
 *  short-lived client, like `fetchAllPostdocEmploymentRecords` (the shared
 *  ETL client's late-run paged-search `0x20` errors). */
export async function fetchAllVolunteerRoleRecords(): Promise<EdVolunteerRoleRecord[]> {
  const client = await openLdap();
  try {
    const { searchEntries } = await client.search(DEFAULT_AFFILIATE_SOR_BASE, {
      scope: "sub",
      filter: VOLUNTEER_ROLE_FILTER,
      attributes: [...VOLUNTEER_ROLE_ATTRS],
      paged: { pageSize: 500 },
    });
    const out: EdVolunteerRoleRecord[] = [];
    for (const e of searchEntries) {
      const entry = e as Record<string, unknown>;
      const cwid = firstString(entry.weillCornellEduCWID);
      const sorId = firstString(entry.weillCornellEduSORID);
      if (!cwid || !sorId) continue;
      out.push({
        cwid: cwid.toLowerCase(),
        sorId,
        status: firstString(entry.weillCornellEduStatus),
        sponsorCwid: parseManagerCwid(firstString(entry["manager;sponsor"])),
        managerCwid: parseManagerCwid(firstString(entry["manager;manager"])),
        startDate: parseLdapGeneralizedTime(firstString(entry.weillCornellEduStartDate)),
        endDate: parseLdapGeneralizedTime(firstString(entry.weillCornellEduEndDate)),
      });
    }
    return out;
  } finally {
    try {
      await client.unbind();
    } catch {
      // non-fatal, as in fetchAllPostdocEmploymentRecords
    }
  }
}

/** Resolve display names for a batch of CWIDs against `ou=people`. Used by
 *  the postdoc-mentor ETL (issue #183) to populate
 *  `postdoc_mentor_relationship.mentee_first_name` / `mentee_last_name`
 *  for alumni postdocs who are not present in our local Scholar table.
 *
 *  Returns a map keyed by lowercase CWID. Missing CWIDs are simply absent
 *  from the map — callers fall back to the CWID itself for the display
 *  string. Batches the OR-of-CWIDs filter at 100 entries per query so a
 *  large alumni list doesn't blow the LDAP filter-length limit.
 *
 *  Privacy: only requests CWID + name attributes. Explicitly does NOT
 *  reuse `ED_FACULTY_ATTRIBUTES` (which pulls title, department, FTE, etc.)
 *  — narrow per-call lists per the repo's LDAP minimal-attribute policy.
 *  `{ org: true }` adds the primary department and primary-organization
 *  code (the postdoc-MENTOR lookup: a manager who is not a Scholar — a lab
 *  administrator, a departed PI — still gets a department / institution on
 *  the Mentored publications report). */
const PERSON_NAME_ATTRS = [
  "weillCornellEduCWID",
  "givenName",
  "sn",
  "displayName",
] as const;
const PERSON_ORG_ATTRS = [
  "weillCornellEduPrimaryDepartment",
  // Option-tagged per SOR (see ED_FACULTY_ATTRIBUTES); the untagged request
  // returns every tagged variant, `primaryOrganizationCode` picks one.
  "weillCornellEduPrimaryOrganization",
] as const;

export type PersonLookup = {
  firstName: string | null;
  lastName: string | null;
  /** Only with `{ org: true }`: `weillCornellEduPrimaryDepartment`. */
  department?: string | null;
  /** Only with `{ org: true }`: the primary-organization CODE (`WCMC`,
   *  `NYP`, `CU`, ... — `lib/institutions.ts` names them). */
  organization?: string | null;
};

/** The primary-organization code off an `ou=people` entry: the faculty SOR's
 *  first, then employee, affiliate, then any other tag. */
export function primaryOrganizationCode(entry: Record<string, unknown>): string | null {
  const base = "weillCornellEduPrimaryOrganization";
  for (const tag of ["faculty", "employee", "affiliate"]) {
    const v = firstString(entry[`${base};${tag}`]);
    if (v) return v;
  }
  for (const key of Object.keys(entry)) {
    if (key === base || key.startsWith(`${base};`)) {
      const v = firstString(entry[key]);
      if (v) return v;
    }
  }
  return null;
}

export async function fetchPersonNamesByCwid(
  cwids: string[],
  opts: { org?: boolean } = {},
): Promise<Map<string, PersonLookup>> {
  const out = new Map<string, PersonLookup>();
  if (cwids.length === 0) return out;

  const searchBase = process.env.SCHOLARS_LDAP_SEARCH_BASE ?? DEFAULT_SEARCH_BASE;
  const batchSize = 100;
  const client = await openLdap();
  try {
    for (let i = 0; i < cwids.length; i += batchSize) {
      const batch = cwids.slice(i, i + batchSize);
      const filter =
        "(|" +
        batch.map((c) => `(weillCornellEduCWID=${escapeLdapFilter(c)})`).join("") +
        ")";
      const { searchEntries } = await client.search(searchBase, {
        scope: "sub",
        filter,
        attributes: opts.org ? [...PERSON_NAME_ATTRS, ...PERSON_ORG_ATTRS] : [...PERSON_NAME_ATTRS],
        paged: { pageSize: 500 },
      });
      for (const e of searchEntries) {
        const cwid = firstString(e.weillCornellEduCWID);
        if (!cwid) continue;
        const givenName = firstString(e.givenName);
        const sn = stripSurnameNoise(firstString(e.sn) ?? "");
        const displayName = firstString(e.displayName);
        // displayName beats given+sn only if the constructed form is empty;
        // for postdoc name persistence the structured first/last fields are
        // what downstream code reads, so prefer the components.
        const firstName = givenName ?? (displayName ? displayName.split(/\s+/)[0] : null);
        const lastName = sn || (displayName ? displayName.split(/\s+/).slice(-1)[0] : null) || null;
        out.set(
          cwid.toLowerCase(),
          opts.org
            ? {
                firstName,
                lastName,
                department: firstString(e.weillCornellEduPrimaryDepartment),
                organization: primaryOrganizationCode(e as Record<string, unknown>),
              }
            : { firstName, lastName },
        );
      }
    }
  } finally {
    try {
      await client.unbind();
    } catch {
      // see fetchAllPostdocEmploymentRecords — non-fatal.
    }
  }
  return out;
}

/** RFC 4515 LDAP filter escaping. CWIDs are alphanumeric in practice, but
 *  hardening anyway in case ED ever returns a CWID with a hyphen or other
 *  reserved character. */
export function escapeLdapFilter(s: string): string {
  return s.replace(/[\\*()\0]/g, (c) => {
    switch (c) {
      case "\\":
        return "\\5c";
      case "*":
        return "\\2a";
      case "(":
        return "\\28";
      case ")":
        return "\\29";
      case "\0":
        return "\\00";
      default:
        return c;
    }
  });
}

/** Issue #195 — PhD student SOR Role record from `ou=students,ou=sors`. One
 *  LDAP entry per PhD program enrollment. A scholar may have more than one
 *  (re-enrollment, dual programs); caller collapses to the most-recent record
 *  before persisting. Expired rows are included so alumni mentees still
 *  resolve to a program name. */
export type EdPhdStudentProgramRecord = {
  cwid: string;
  program: string;
  programCode: string | null;
  expectedGradYear: number | null;
  status: string | null;
  exitReason: string | null;
  startDate: Date | null;
  endDate: Date | null;
};

export const DEFAULT_STUDENT_SOR_BASE =
  "ou=students,ou=sors,dc=weill,dc=cornell,dc=edu";
/** Pull every PHD Role record — active and expired. Alumni mentees rely on
 *  this; restricting to `student:active` would erase graduated PhDs. */
export const DEFAULT_STUDENT_SOR_FILTER =
  "(&(objectClass=weillCornellEduSORRoleRecord)(weillCornellEduDegreeCode=PHD))";

const STUDENT_SOR_ATTRS = [
  "weillCornellEduCWID",
  "weillCornellEduProgram",
  "weillCornellEduProgramCode",
  "weillCornellEduDegreeCode",
  "weillCornellEduStatus",
  "weillCornellEduExpectedGradYear",
  "weillCornellEduExitReason",
  "weillCornellEduStartDate",
  "weillCornellEduEndDate",
] as const;

/** Fetch every PHD student Role record in `ou=students,ou=sors`. Includes
 *  expired rows so alumni show their program of study. Caller collapses
 *  per-CWID; see `collapsePhdStudentProgramRecords`. */
export async function fetchPhdStudentProgramRecords(
  client: Client,
): Promise<EdPhdStudentProgramRecord[]> {
  const searchBase =
    process.env.SCHOLARS_LDAP_STUDENT_SOR_BASE ?? DEFAULT_STUDENT_SOR_BASE;
  const filter =
    process.env.SCHOLARS_LDAP_STUDENT_SOR_FILTER ?? DEFAULT_STUDENT_SOR_FILTER;
  const { searchEntries } = await client.search(searchBase, {
    scope: "sub",
    filter,
    attributes: [...STUDENT_SOR_ATTRS],
    paged: { pageSize: 500 },
  });

  const out: EdPhdStudentProgramRecord[] = [];
  for (const e of searchEntries) {
    const cwid = firstString(e.weillCornellEduCWID);
    const program = firstString(e.weillCornellEduProgram);
    if (!cwid || !program) continue;

    const expectedGradYearRaw = firstString(e.weillCornellEduExpectedGradYear);
    const expectedGradYear = expectedGradYearRaw
      ? Number.parseInt(expectedGradYearRaw, 10)
      : null;

    out.push({
      cwid: cwid.toLowerCase(),
      program,
      programCode: firstString(e.weillCornellEduProgramCode),
      expectedGradYear:
        Number.isFinite(expectedGradYear) && expectedGradYear !== 0
          ? expectedGradYear
          : null,
      status: firstString(e.weillCornellEduStatus),
      exitReason: firstString(e.weillCornellEduExitReason),
      startDate: parseLdapGeneralizedTime(firstString(e.weillCornellEduStartDate)),
      endDate: parseLdapGeneralizedTime(firstString(e.weillCornellEduEndDate)),
    });
  }
  return out;
}

/** Collapse multiple PHD Role records per CWID to a single row. Selection
 *  rule mirrors the mentoring chip's intent ("what program is this person
 *  associated with?"): active rows beat expired; among ties, the row with
 *  the most recent endDate wins; among further ties, the most recent
 *  startDate. This way a re-enrolled student shows their current program
 *  and a graduated mentee shows the terminal program. */
export function collapsePhdStudentProgramRecords(
  records: EdPhdStudentProgramRecord[],
): Map<string, EdPhdStudentProgramRecord> {
  const byCwid = new Map<string, EdPhdStudentProgramRecord>();
  for (const r of records) {
    const existing = byCwid.get(r.cwid);
    if (!existing) {
      byCwid.set(r.cwid, r);
      continue;
    }
    if (rankPhdRecord(r) > rankPhdRecord(existing)) {
      byCwid.set(r.cwid, r);
    }
  }
  return byCwid;
}

/** Names to write on a `student_phd_program` rebuild. `lookedUp` is the
 *  `ou=people` result, or null when that lookup failed; on failure every CWID
 *  keeps the name already stored for it, so a failed lookup never erases
 *  names. A lookup that succeeded is used as is. */
export function studentNamesForRebuild(
  lookedUp: Map<string, PersonLookup> | null,
  stored: { cwid: string; firstName: string | null; lastName: string | null }[],
): Map<string, PersonLookup> {
  if (lookedUp) return lookedUp;
  return new Map(
    stored.map((r) => [r.cwid, { firstName: r.firstName, lastName: r.lastName }]),
  );
}

function rankPhdRecord(r: EdPhdStudentProgramRecord): number {
  // Active rows beat expired (big offset so date never wins over status).
  const activeBoost = r.status === "student:active" ? 1e15 : 0;
  // endDate then startDate. Null dates rank lowest.
  const end = r.endDate ? r.endDate.getTime() : 0;
  const start = r.startDate ? r.startDate.getTime() : 0;
  return activeBoost + end + start / 1e6;
}

/** Parse a manager DN of the form `uid=<cwid>,ou=people,...` to its CWID.
 *  Returns null on null/malformed input. */
export function parseManagerCwid(dn: string | null | undefined): string | null {
  if (!dn) return null;
  const m = dn.match(/^uid=([^,]+)/i);
  if (!m) return null;
  const cwid = m[1].trim().toLowerCase();
  return cwid.length > 0 ? cwid : null;
}

/** Lowercase a person name to a comparison key, folding diacritics and
 *  dropping initials ("Jeffrey P. Greenfield" → "jeffrey greenfield",
 *  "Bernhard Kühn" → "bernhard kuhn" — HR types the lab unit without the umlaut). */
export function personNameKey(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.replace(/\./g, "").length > 1)
    .join(" ");
}

/** HR names a PI's lab unit `<Given Surname> Research` (also Lab /
 *  Laboratory / Program / Start Up variants). Returns the PI portion as a
 *  `personNameKey`, or null when the unit isn't of that shape
 *  ("Basic Science Research", "MRI Research Institute"). The caller decides
 *  whether the key names exactly one faculty member. */
export function labPiNameKey(unit: string | null | undefined): string | null {
  const m = unit
    ?.trim()
    .match(/^(.+?)\s+(?:clinical\s+)?(?:research(?:\s+program)?|lab(?:oratory|s)?|program|start\s?up)$/i);
  // ponytail: two-token floor only rejects "Research" / "Clinical Research";
  // generic two-word units ("Basic Science Research") fall through and rely on
  // the caller's faculty lookup missing. Add a stoplist if one ever hits.
  const key = m ? personNameKey(m[1]) : "";
  return key.split(" ").length >= 2 ? key : null;
}

/** Collapse multiple employee SOR rows per CWID into a single best-row map.
 *  Selection rule: the row marked `weillCornellEduPrimaryEntry=TRUE` with a
 *  non-null managerCwid wins; failing that, the first row with any non-null
 *  managerCwid; failing that, the first row at all. Logs a warning if the
 *  candidate rows disagree on managerCwid (different DNs across concurrent
 *  appointments — caller can decide to surface or ignore). */
export function collapseEmployeeRecordsByCwid(
  records: EdEmployeeRecord[],
): Map<string, EdEmployeeRecord> {
  const byCwid = new Map<string, EdEmployeeRecord[]>();
  for (const r of records) {
    const arr = byCwid.get(r.cwid) ?? [];
    arr.push(r);
    byCwid.set(r.cwid, arr);
  }
  const out = new Map<string, EdEmployeeRecord>();
  for (const [cwid, rows] of byCwid) {
    const primaryWithMgr = rows.find((r) => r.isPrimary && r.managerCwid);
    const anyWithMgr = rows.find((r) => r.managerCwid);
    const chosen = primaryWithMgr ?? anyWithMgr ?? rows[0];
    out.set(cwid, chosen);

    const distinctManagers = new Set(
      rows.map((r) => r.managerCwid).filter((x): x is string => !!x),
    );
    if (distinctManagers.size > 1) {
      console.warn(
        `[ldap] CWID ${cwid} has ${distinctManagers.size} distinct manager CWIDs across ${rows.length} employee SOR rows; using ${chosen.managerCwid ?? "null"}`,
      );
    }
  }
  return out;
}

/** LDAP generalizedTime is `YYYYMMDDhhmmssZ` (e.g. "19930301050000Z"). The
 *  SOR uses `20990630050000Z` as a sentinel for "no end date / open-ended".
 *  Anything in 2050+ is treated as null so the UI can render it as "active". */
export function parseLdapGeneralizedTime(s: string | null | undefined): Date | null {
  if (!s) return null;
  const m = s.match(/^(\d{4})(\d{2})(\d{2})/);
  if (!m) return null;
  const [, y, mo, d] = m;
  const date = new Date(`${y}-${mo}-${d}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return null;
  if (date.getUTCFullYear() >= 2050) return null;
  return date;
}

/**
 * Phase 2 second branch: doctoral students live under ou=students, not ou=people,
 * so the active-faculty filter excludes them. Pull PHD students separately and
 * concatenate before the upsert. Filter restricted to weillCornellEduDegreeCode=PHD
 * per design-spec-v1.7.1.md:352-356 (only PHD students count as eligible-carve
 * doctoral_students; masters / professional students are out of scope).
 */
export async function fetchDoctoralStudents(client: Client): Promise<EdFacultyEntry[]> {
  const searchBase =
    process.env.SCHOLARS_LDAP_STUDENT_SEARCH_BASE ?? DEFAULT_STUDENT_SEARCH_BASE;
  const filter =
    process.env.SCHOLARS_LDAP_STUDENT_FILTER ?? DEFAULT_DOCTORAL_STUDENT_FILTER;
  const { searchEntries } = await client.search(searchBase, {
    scope: "sub",
    filter,
    attributes: [...ED_FACULTY_ATTRIBUTES],
    paged: { pageSize: 500 },
  });

  return projectEntries(searchEntries, /* fallbackOu */ "students");
}

/** Placeholder ED writes into `weillCornellEduMiddleName` when there is none. */
const MIDDLE_NAME_PLACEHOLDER = /^(?:none|nmn|n\/a|null)$/i;

/**
 * Shared projection: LDAP search entries → EdFacultyEntry[]. Skips records with
 * no CWID. Phase 2 fields (primaryPersonTypeCode, personTypeCodes, ou, degreeCode)
 * are populated here so downstream deriveRoleCategory has everything it needs.
 *
 * Exported for unit tests (tests/unit/ldap-title-normalisation.test.ts). The
 * name helpers below are pure and easy to test in isolation, but isolation is
 * not enough here: this projection is the ONLY caller, its own callers
 * (fetchActiveFaculty / fetchDoctoralStudents) are stubbed wholesale by
 * tests/unit/etl-ed-slug-pin.test.ts, and reverting the preferredName line to
 * `displayName || constructed` left the whole suite green. Exporting it is what
 * lets a test assert the WIRING, not just the helper.
 */
export function projectEntries(
  searchEntries: ReadonlyArray<Record<string, unknown>>,
  fallbackOu: string,
): EdFacultyEntry[] {
  const out: EdFacultyEntry[] = [];
  for (const e of searchEntries) {
    const cwid = firstString(e.weillCornellEduCWID);
    if (!cwid) continue;

    const givenName = firstString(e.givenName) ?? "";
    // ED fills a missing middle name with a placeholder ("None") that then
    // shows in displayName too ("Jiansheng None Wu"); treat it as blank.
    const rawMiddle = firstString(e.weillCornellEduMiddleName)?.trim() ?? "";
    const middleName = MIDDLE_NAME_PLACEHOLDER.test(rawMiddle) ? "" : rawMiddle;
    const sn = stripSurnameNoise(firstString(e.sn) ?? "");
    const rawDisplay = firstString(e.displayName)?.trim() ?? "";
    const displayName = stripTrailingDegree(
      middleName === rawMiddle ? rawDisplay : rawDisplay.replace(` ${rawMiddle} `, " "),
    );
    const constructed = [givenName, sn].filter(Boolean).join(" ").trim();
    // fullName keeps the constructed form when it's richer than displayName
    // (carries the explicit middle name token for full-text search recall). It
    // is computed BEFORE preferredName because it is also the FIRST anchor the
    // #2600 unit-qualifier strip below tries.
    const constructedFull = [givenName, middleName, sn].filter(Boolean).join(" ").trim();
    // Prefer LDAP-curated displayName so middle names, initials, and stylized
    // capitalization ("M. Cary Reid") are honored. Concatenation can't reproduce
    // those conventions and silently drops the curator's middle component. #2600
    // — but drop ED's own unit disambiguation tail first, since preferredName is
    // the published name AND the slug basis. Anchors go LONGEST FIRST so a real
    // middle name survives when it matches, while a middle name ED populates
    // later can't silently re-attach the qualifier; see stripUnitQualifier.
    const preferredName =
      stripUnitQualifier(displayName, [constructedFull, constructed]) || constructed;
    const fullName = constructedFull || preferredName;

    const r = e as Record<string, unknown>;

    out.push({
      cwid,
      preferredName: preferredName || cwid,
      fullName: fullName || preferredName || cwid,
      primaryTitle: stripInternalHrAnnotation(
        firstString(e.weillCornellEduPrimaryTitle) ?? firstString(e.title) ?? null,
      ),
      // Same normalization as primaryTitle: an annotation is an annotation
      // whichever ED attribute carries it, and doing it here keeps every
      // consumer of a working title on one rule.
      workingTitle: stripInternalHrAnnotation(
        firstString(r["weillCornellEduWorkingTitle"]) ?? null,
      ),
      primaryDepartment:
        firstString(r["weillCornellEduPrimaryDepartment"]) ??
        firstString(e.weillCornellEduDepartment) ??
        firstString(e.ou) ??
        null,
      // The faculty SOR's code first (the appointment this profile is about);
      // the untagged key is a defensive fallback — no probed entry carried one.
      primaryOrgCode:
        firstString(r["weillCornellEduPrimaryOrganization;faculty"]) ??
        firstString(r["weillCornellEduPrimaryOrganization"]) ??
        null,
      email: firstString(e.mail) ?? null,
      netid: firstString(e.weillCornellEduNetID)?.trim().toLowerCase() || null,
      // Multi-valued release-code parsed to the effective audience (fail-closed).
      // ldapts surfaces the option-tagged key under its tag suffix.
      emailVisibility: parseEmailReleaseAudience(r["weillCornellEduReleaseCode;mail"]),
      primaryPersonTypeCode: firstString(e.weillCornellEduPrimaryPersonTypeCode),
      personTypeCodes: allStrings(e.weillCornellEduPersonTypeCode),
      fte: parseFte(e.weillCornellEduFTE),
      ou: firstString(e.ou) ?? fallbackOu,
      degreeCode: firstString(e.weillCornellEduDegreeCode),
      degree: firstString(e.weillCornellEduDegree),
      // Probe 2026-05-06: org-unit data is exposed via LDAP option subtypes
      // (`;level1` / `;level2`). On the people branch the **primary** subtypes
      // mark the scholar's main appointment unambiguously even when the
      // person has multiple joint appointments. Division (level2) is only
      // populated on SOR child role records — see fetchActiveFacultyAppointments
      // for the authoritative div_code source.
      //
      // We deliberately do NOT fall back to weillCornellEduDepartmentCode
      // (10-digit legacy) here: that creates parallel rows for the same
      // conceptual dept (Medicine appears as both N1280 and 1280000000),
      // which collides on the dept slug unique index. Scholars without
      // an N-prefixed primary code get null deptCode and resolve via the
      // SOR appointment fallback in etl/ed/index.ts (resolveOrgUnit).
      deptCode:
        firstString(r["weillCornellEduPrimaryOrgUnitCode;level1"]) ??
        firstString(r["weillCornellEduOrgUnitCode;level1"]),
      divCode: null, // hydrated from SOR primary appointment in etl/ed/index.ts
      orgUnit:
        firstString(r["weillCornellEduPrimaryOrgUnit;level1"]) ??
        firstString(r["weillCornellEduOrgUnit;level1"]),
      level2Code: firstString(r["weillCornellEduPrimaryOrgUnitCode;level2"]),
      level2Name: firstString(r["weillCornellEduPrimaryOrgUnit;level2"]),
      // Issue #165 — canonical weillcornell.org clinical profile URL. Prefer
      // the option-tagged `labeledURI;pops` (POPS = the directory schema's
      // own tag) and fall back to the bare attribute if the tag is missing.
      clinicalProfileUrl: normalizeClinicalProfileUrl(
        firstString(r["labeledURI;pops"]) ?? firstString(r["labeledURI"]),
      ),
    });
  }
  return out;
}

/** Normalize an LDAP `labeledURI` value to a usable HTTPS URL.
 *  - Trims surrounding whitespace.
 *  - Rewrites `http://` → `https://` so the link doesn't trigger a
 *    redirect / mixed-content warning when clicked from the HTTPS site.
 *  - Returns null for empty / non-http(s) values (e.g. relative paths or
 *    `mailto:` links accidentally stored on the attribute).
 *  - LDAP `labeledURI` syntax allows a space-separated label after the URI
 *    (RFC 2079); strip anything after the first whitespace so a curated
 *    label doesn't end up in the href. */
export function normalizeClinicalProfileUrl(raw: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const uri = trimmed.split(/\s+/, 1)[0];
  if (/^http:\/\//i.test(uri)) return "https://" + uri.slice(7);
  if (/^https:\/\//i.test(uri)) return uri;
  return null;
}

export function firstString(v: unknown): string | null {
  if (Array.isArray(v)) {
    const first = v.find((x) => typeof x === "string");
    return typeof first === "string" ? first : null;
  }
  return typeof v === "string" ? v : null;
}

/**
 * Project a multi-valued LDAP attribute to a string[]. Returns [] for null/undefined.
 * Single-valued attributes (string) are wrapped in a one-element array.
 */
function allStrings(v: unknown): string[] {
  if (Array.isArray(v)) {
    return v.filter((x): x is string => typeof x === "string");
  }
  return typeof v === "string" ? [v] : [];
}

/**
 * weillCornellEduFTE is stored as a string like "100" or "50" in ED — when it
 * is populated. Probe 2026-05-04: the live WCM directory does NOT populate this
 * attribute; the FTE signal is encoded directly into *PersonTypeCode* values
 * ("-fulltime"/"-weillfulltime" suffixes). Parser kept for forward-compat.
 */
function parseFte(v: unknown): number | null {
  const s = firstString(v);
  if (s === null) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/**
 * Surnames in ED occasionally have suffixes like "- M.D." baked in. Match the
 * institutional client's de-noising before slug derivation.
 */
function stripSurnameNoise(sn: string): string {
  return sn.replace(/-\s*M\.?D\.?$/i, "").trim();
}

/**
 * Some legacy LDAP `displayName` entries carry a postnominal degree baked in
 * ("Curtis Cole, MD"). The ETL appends the postnominal at render time from
 * the SOR `weillCornellEduDegree` attribute, so a duplicate would result.
 * Strip a trailing `, <DEGREE>` suffix so the rendered name stays clean.
 */
function stripTrailingDegree(name: string): string {
  // Match `, ` followed by a comma-separated list of all-caps tokens / dotted
  // forms ("MD", "M.D.", "PhD", "Sc.D.", "MD, MPH"). Conservative: requires
  // each token to look degree-shaped to avoid eating real name suffixes.
  const tokenRe = /[A-Za-z]\.?(?:[A-Za-z]\.?){0,4}/;
  const re = new RegExp(`,\\s*(?:${tokenRe.source})(?:\\s*,\\s*${tokenRe.source})*\\s*$`);
  // Only strip if the matched tail is plausibly a degree (contains an upper-
  // case letter and avoids common name suffixes like "Jr", "Sr", "II", "III").
  const m = name.match(re);
  if (!m) return name.trim();
  const tail = m[0].replace(/^,\s*/, "").trim();
  const tokens = tail.split(/\s*,\s*/);
  const looksLikeDegree = tokens.every(
    (t) => /[A-Z]/.test(t) && !/^(Jr|Sr|I{1,3}|IV|V|VI{0,3}|Esq)\.?$/i.test(t),
  );
  return looksLikeDegree ? name.slice(0, m.index).trim() : name.trim();
}

/**
 * #2600 — ED appends a unit disambiguation tail to `displayName` when a name
 * collides with another person in the directory: "<Given> <Surname> -
 * Infectious Diseases". `displayName` is the PUBLISHED name and the slug basis
 * (`etl/ed/index.ts` calls `deriveSlug(f.preferredName)`), so the tail reached
 * the profile h1, the `<title>`, the meta description, the OG card, the
 * JSON-LD, the autocomplete completion input, and the URL itself.
 *
 * The rule is PREFIX-ANCHORED rather than "cut at the first ' - '": it only
 * ever truncates back to a name ED itself constructed, never to a substring no
 * curator authored. `anchors` is tried IN ORDER and the first that holds wins,
 * so the caller passes the longest candidate first — `[givenName + middleName +
 * sn, givenName + sn]`.
 *
 * Two anchors, not one. Anchoring solely on the middle-name form is
 * NON-MONOTONE: a populated `weillCornellEduMiddleName` makes the anchor "Alice
 * Renner Fenwick", which is not a prefix of "Alice Fenwick - Infectious
 * Diseases", so the qualifier survives — and if ED backfills a middle name for
 * one of the 45 AFTER this ships, `maybeUpdatedSlug` (etl/ed/index.ts)
 * recomputes the base slug from the re-qualified name and re-mints, flipping a
 * live public URL back on its own. The correlation is adverse: the curator who
 * resolves a name collision with a unit tail is the same person who later fills
 * in the middle name. Longest-first still keeps a genuine middle name whenever
 * it really does match.
 *
 * Measured over prod on 2026-09-04, active + publicly-displayed scholars:
 *   - 45 records have an ED-constructed name as a STRICT PREFIX of displayName,
 *     and ALL 45 tails are the " - <Unit>" form (one of them is " - M.D.").
 *     ZERO no-delimiter prefix extensions exist, so demanding the detached
 *     delimiter costs nothing and protects the case where displayName is simply
 *     the longer real name ("Mary Jane" ⊂ "Mary Jane Smith").
 *   - 412 records differ the OTHER way — the constructed form is richer (an
 *     unabridged middle name where displayName carries an initial). A prefix
 *     rule never touches them.
 *   - 15 of the 16 parenthetical names in prod are NICKNAMES sitting mid-name;
 *     the constructed form is not a prefix of those, so they survive.
 *   - Two records place the surname AFTER the " - ", and for both the
 *     displayName equals the constructed form exactly, so there is no prefix
 *     EXTENSION and the tail test declines. That is exactly why
 *     `lib/name-sort.ts:stripUnitDisambiguation` is NOT reused here — it cuts
 *     unconditionally, which is right for a sort key and would rename those two
 *     people on a public page.
 *
 * A trailing-PARENTHETICAL branch is omitted DELIBERATELY. It fires on zero of
 * the 45, and ED spends parentheses on nicknames (15 of the 16 above); nothing
 * distinguishes a trailing "(Bob)" from a trailing "(Radiology)", so accepting
 * "(" would truncate "Robert Smith (Bob)" to "Robert Smith". Add the branch
 * back only with evidence of a real TRAILING parenthetical unit qualifier.
 *
 * Known limitations. The anchor comparison is exact-string and the delimiter
 * vocabulary is exactly " - ", so each of these leaves the qualifier IN PLACE —
 * every one fails SAFE, a no-op miss rather than a rename:
 *   - a double space, an NBSP, or a case difference between the constructed
 *     name and displayName breaks the prefix;
 *   - an en/em-dash tail ("Alice Fenwick – Infectious Diseases"), or a hyphen
 *     with no trailing space, fails the delimiter test;
 *   - a degree between the name and the tail ("Alice Fenwick, MD - Infectious
 *     Diseases") breaks the prefix, and `stripTrailingDegree` cannot pre-clean
 *     it because that regex is `$`-anchored and declines a non-terminal degree.
 * 45 is therefore a FLOOR on the records this fixes, not a count of them.
 *
 * One residual RENAME risk remains: if ED's `sn` carries only part of a real
 * surname and displayName spells the rest after " - ", the rule truncates a
 * real name. 0 such records were measured, and the two prod records that put a
 * surname after " - " are protected by the exact-match case above.
 *
 * Returns `displayName` untouched whenever no anchor holds; the caller keeps
 * its own empty-displayName fallback to the given+surname form.
 *
 * Exported for unit tests (tests/unit/ldap-title-normalisation.test.ts).
 */
export function stripUnitQualifier(displayName: string, anchors: readonly string[]): string {
  for (const candidate of anchors) {
    const anchor = candidate.trim();
    // An empty anchor prefix-matches everything; skip to the next candidate
    // rather than truncating to "". (givenName and sn are both optional in ED.)
    if (!anchor) continue;
    if (!displayName.startsWith(anchor)) continue;
    // The whole rule, in one test: the tail must be whitespace, a hyphen, then
    // whitespace. It subsumes the exact-match case (empty tail, no match) and
    // the ATTACHED-hyphen case — a surname ED only half-carries (`sn` "Ruiz",
    // displayName "Ana Ruiz-Delgado") leaves the tail "-Delgado", which has no
    // leading whitespace and so is never truncated to "Ana Ruiz". That is the
    // precise rename the prefix anchor exists to prevent.
    if (!/^\s+-\s/.test(displayName.slice(anchor.length))) continue;
    return anchor;
  }
  return displayName;
}

// ---------------------------------------------------------------------------
// directory people search  (#540 Phase 7 — the /api/directory/people endpoint)
//
// Backs the leader / access (and later roster / grant) typeaheads. Two modes:
// a name-fragment search (`q`) and a batch CWID hydration (`cwids`). Grantees
// are often non-Scholar administrative staff, so this reads ED directly rather
// than the Scholars corpus. Minimal attribute list per the repo's LDAP policy
// — name + title + department only, never PII.
// ---------------------------------------------------------------------------

/** One directory person, projected for a typeahead row.
 *
 *  `firstName`/`lastName`/`email` are the structured components (#728 Phase B):
 *  the Administrators roster renders "First Last" + a mailto link from these,
 *  while `name`/`title`/`dept` keep their existing display semantics so the
 *  typeahead and access card are untouched. */
export type DirectoryPerson = {
  cwid: string;
  name: string;
  title: string | null;
  dept: string | null;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  /** `weillCornellEduActiveMember === "TRUE"`; false for a departed / expired person. */
  active?: boolean;
};

/** Narrow per-call attribute list — name + title + department + mail + active flag. */
const DIRECTORY_PEOPLE_ATTRS = [
  "weillCornellEduCWID",
  "displayName",
  "givenName",
  "sn",
  "weillCornellEduPrimaryTitle",
  "weillCornellEduDepartment",
  "mail",
  "weillCornellEduActiveMember",
] as const;

function projectDirectoryPerson(entry: Record<string, unknown>): DirectoryPerson | null {
  const cwid = firstString(entry.weillCornellEduCWID);
  if (!cwid) return null;
  const displayName = firstString(entry.displayName);
  const given = firstString(entry.givenName);
  const sn = firstString(entry.sn);
  const constructed = [given, sn].filter(Boolean).join(" ").trim();
  const name = displayName ?? (constructed.length > 0 ? constructed : cwid);
  return {
    cwid,
    name,
    // Internal /edit surface, but stripped too so there is ONE rule for an
    // ED title rather than a per-surface one (#2208).
    title: stripInternalHrAnnotation(firstString(entry.weillCornellEduPrimaryTitle)),
    dept: firstString(entry.weillCornellEduDepartment),
    firstName: given,
    lastName: sn,
    email: firstString(entry.mail),
    active: firstString(entry.weillCornellEduActiveMember) === "TRUE",
  };
}

/**
 * Build the RFC-4515 directory name-search filter for a typed query. The query
 * is split on whitespace and the tokens are AND-ed; each token is matched
 * (substring) against `givenName` / `sn` / `displayName` and (exact) against
 * `weillCornellEduCWID`. AND-ing the tokens is what makes a "First Last" query
 * resolve a `displayName` stored "First MI Last" — "Curtis Cole" matches
 * "Curtis L Cole" because the middle initial no longer sits between the two
 * literal substrings — and shrinks the result set so the caller's cap stops
 * hiding the intended person. The CWID clause lets a bare CWID ("ccole")
 * resolve too. Each token is escaped before wildcards are added, so a `*` the
 * user types is literal, not an injection.
 */
export function buildDirectoryNameFilter(q: string): string {
  const tokens = q.trim().split(/\s+/).filter(Boolean).map(escapeLdapFilter);
  const perToken = (t: string) =>
    `(|(givenName=*${t}*)(sn=*${t}*)(displayName=*${t}*)(weillCornellEduCWID=${t}))`;
  return `(&(objectClass=eduPerson)${tokens.map(perToken).join("")})`;
}

/**
 * Search the directory by name. See {@link buildDirectoryNameFilter} for the
 * token/attribute matching; caps the result at `limit` (default 20).
 */
export async function searchDirectoryPeopleByName(
  q: string,
  limit = 20,
): Promise<DirectoryPerson[]> {
  const searchBase = process.env.SCHOLARS_LDAP_SEARCH_BASE ?? DEFAULT_SEARCH_BASE;
  const filter = buildDirectoryNameFilter(q);
  const client = await openLdap();
  try {
    const { searchEntries } = await client.search(searchBase, {
      scope: "sub",
      filter,
      attributes: [...DIRECTORY_PEOPLE_ATTRS],
      sizeLimit: limit,
      paged: { pageSize: limit },
    });
    const out: DirectoryPerson[] = [];
    for (const entry of searchEntries) {
      const person = projectDirectoryPerson(entry);
      if (person) out.push(person);
      if (out.length >= limit) break;
    }
    return out;
  } finally {
    try {
      await client.unbind();
    } catch {
      // non-fatal — see fetchPersonNamesByCwid.
    }
  }
}

/**
 * Hydrate a batch of CWIDs to directory rows (name + title + dept). Used by
 * the access card to resolve grantee names a Scholar lookup would miss. Batches
 * the OR-of-CWIDs filter at 100 per query so a long list doesn't blow the LDAP
 * filter-length limit. Missing CWIDs are simply absent from the result.
 */
export async function fetchDirectoryPeopleByCwid(
  cwids: string[],
): Promise<DirectoryPerson[]> {
  if (cwids.length === 0) return [];
  const searchBase = process.env.SCHOLARS_LDAP_SEARCH_BASE ?? DEFAULT_SEARCH_BASE;
  const batchSize = 100;
  const out: DirectoryPerson[] = [];
  const client = await openLdap();
  try {
    for (let i = 0; i < cwids.length; i += batchSize) {
      const batch = cwids.slice(i, i + batchSize);
      const filter =
        "(&(objectClass=eduPerson)(|" +
        batch.map((c) => `(weillCornellEduCWID=${escapeLdapFilter(c)})`).join("") +
        "))";
      const { searchEntries } = await client.search(searchBase, {
        scope: "sub",
        filter,
        attributes: [...DIRECTORY_PEOPLE_ATTRS],
        paged: { pageSize: 500 },
      });
      for (const entry of searchEntries) {
        const person = projectDirectoryPerson(entry);
        if (person) out.push(person);
      }
    }
    return out;
  } finally {
    try {
      await client.unbind();
    } catch {
      // non-fatal — see fetchPersonNamesByCwid.
    }
  }
}

// ---------------------------------------------------------------------------
// active-member guard  (ED-sourced org-unit role imports)
//
// ED does NOT remove a person's org-unit admin tag / chair / chief appointment
// when their person entry expires — `weillCornellEduActiveMember` flips to FALSE
// on the `ou=people` entry, but the role tag stays. Every ED-sourced role import
// (unit admins, dept chair, division chief) must therefore consult this flag
// before granting, or a stale/expired person keeps unit-edit access forever.
//
// Minimal attribute list: CWID + the active flag, nothing else.
// ---------------------------------------------------------------------------

const ACTIVE_MEMBER_ATTRS = [
  "weillCornellEduCWID",
  "weillCornellEduActiveMember",
] as const;

/**
 * Batch-resolve `weillCornellEduActiveMember` for a set of CWIDs against
 * `ou=people`. Chunks the OR-of-CWIDs filter at 100 per query (mirrors
 * `fetchDirectoryPeopleByCwid`) so a long list doesn't blow the LDAP
 * filter-length limit. Takes an already-bound client — the caller owns its
 * lifecycle.
 *
 * Returns a `Map<lowercased cwid, boolean>` with an entry for EVERY input CWID.
 * The value is `true` iff the person entry exists in `ou=people` AND carries
 * `weillCornellEduActiveMember === "TRUE"`. A CWID not found in `ou=people`, or
 * with a missing / non-"TRUE" value, is `false` — fail-closed: treat as NOT an
 * active member (so a stale role grant is dropped rather than retained).
 */
export async function fetchActiveMembersByCwid(
  client: Client,
  cwids: string[],
): Promise<Map<string, boolean>> {
  const out = new Map<string, boolean>();
  const unique = Array.from(
    new Set(cwids.map((c) => c.trim().toLowerCase()).filter((c) => c.length > 0)),
  );
  if (unique.length === 0) return out;

  // Default every requested CWID to `false` (fail-closed). A search hit that
  // carries `weillCornellEduActiveMember=TRUE` upgrades it; anything not found
  // or not TRUE stays false.
  for (const c of unique) out.set(c, false);

  const searchBase = process.env.SCHOLARS_LDAP_SEARCH_BASE ?? DEFAULT_SEARCH_BASE;
  const batchSize = 100;
  for (let i = 0; i < unique.length; i += batchSize) {
    const batch = unique.slice(i, i + batchSize);
    const filter =
      "(&(objectClass=eduPerson)(|" +
      batch.map((c) => `(weillCornellEduCWID=${escapeLdapFilter(c)})`).join("") +
      "))";
    const { searchEntries } = await client.search(searchBase, {
      scope: "sub",
      filter,
      attributes: [...ACTIVE_MEMBER_ATTRS],
      paged: { pageSize: 500 },
    });
    for (const e of searchEntries) {
      const cwid = firstString(e.weillCornellEduCWID);
      if (!cwid) continue;
      out.set(cwid.toLowerCase(), firstString(e.weillCornellEduActiveMember) === "TRUE");
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// org-unit admin populations  (#728 — ED admin-role org-unit managers)
//
// WCM ED carries each org unit's administrators as OPTION-TAGGED subtypes of
// `weillCornellEduCWID` on the org-unit group entries under
// `ou=orgunits,ou=Groups` (objectClass `weillCornellEduOrgUnit`). The entry's
// `cn` is the canonical N-code (= `Department`/`Division.code`). Probe 2026-06-03
// (`etl/ed-admins/probe.ts`, run live) found these tags: `;da` (Dept Admin),
// `;diva` (Division Admin), `;iamdela`, `;diva-iamdela` (the four we import) plus
// `;dd` (EXCLUDED). `;diva` is a DISTINCT population from `;diva-iamdela`.
//
// ldapts cannot filter on `attr;tag` (raises "Invalid expression"), so we fetch
// every org-unit entry and read the tagged keys off it. Minimal attribute list:
// the unit's identity + the four imported CWID subtypes — never PII.
// ---------------------------------------------------------------------------

/** The four ED admin populations imported as per-unit curator grants (#728). */
export const ED_ADMIN_TAGS = ["da", "diva", "iamdela", "diva-iamdela"] as const;
export type EdAdminTag = (typeof ED_ADMIN_TAGS)[number];

/** `UnitAdmin.source` value stamped per population (the provenance grammar). */
export const ED_ADMIN_SOURCE: Record<EdAdminTag, string> = {
  da: "ED:DA",
  diva: "ED:DivA",
  iamdela: "ED:IAMDELA",
  "diva-iamdela": "ED:DivA-IAMDELA",
};

/** `UnitAdmin.role` granted per population. DA and DivA-IAMDELA administer their
 *  unit as `owner` (may grant/delegate WITHIN their one locked unit); DivA and
 *  IAMDELA are `curator` (edit/proxy only, cannot grant). */
export const ED_ADMIN_ROLE: Record<EdAdminTag, "owner" | "curator"> = {
  da: "owner",
  diva: "curator",
  iamdela: "curator",
  "diva-iamdela": "owner",
};

const DEFAULT_ORGUNITS_BASE = "ou=orgunits,ou=Groups,dc=weill,dc=cornell,dc=edu";

/** One org-unit entry's admin assignments. `code` is the canonical N-code (`cn`). */
export type EdOrgUnitAdmins = {
  code: string;
  displayName: string | null;
  /** weillCornellEduType — "department" | "division" (informational only; the
   *  Scholars entityType is resolved from the local unit tables, not this). */
  unitType: string | null;
  /** weillCornellEduOrgUnitLevel (1–6). Scholars models level 1 (dept) + 2 (division). */
  level: number | null;
  /** lowercased, de-duped CWIDs per imported tag (absent tag ⇒ empty array). */
  byTag: Record<EdAdminTag, string[]>;
};

/** Case-insensitively read a `weillCornellEduCWID;<tag>` subtype off an entry. */
function readTaggedCwids(entry: Record<string, unknown>, tag: EdAdminTag): string[] {
  const want = `weillcornelleducwid;${tag}`;
  for (const key of Object.keys(entry)) {
    if (key.toLowerCase() === want) {
      return Array.from(
        new Set(
          allStrings(entry[key])
            .map((c) => c.trim().toLowerCase())
            .filter((c) => c.length > 0),
        ),
      );
    }
  }
  return [];
}

/**
 * Fetch every org-unit entry under `ou=orgunits` that carries at least one
 * imported admin tag, with the tagged CWIDs read off each entry. Caller resolves
 * each `code` (N-code) to a Scholars Department/Division/Center and upserts grants.
 *
 * Returns ONLY entries with ≥1 imported-tag CWID — entries with no admin tag, or
 * only the excluded `;dd` tag, are dropped. Paginated; minimal attribute list.
 */
export async function fetchOrgUnitAdmins(client: Client): Promise<EdOrgUnitAdmins[]> {
  const base = process.env.SCHOLARS_LDAP_ORGUNITS_BASE ?? DEFAULT_ORGUNITS_BASE;
  const { searchEntries } = await client.search(base, {
    scope: "sub",
    filter: "(objectClass=weillCornellEduOrgUnit)",
    attributes: [
      "cn",
      "displayName",
      "weillCornellEduType",
      "weillCornellEduOrgUnitLevel",
      // The bare base attr returns all `;tag` subtypes; the explicit names are
      // belt-and-suspenders in case a server only returns explicitly-named tags.
      "weillCornellEduCWID",
      ...ED_ADMIN_TAGS.map((t) => `weillCornellEduCWID;${t}`),
    ],
    paged: { pageSize: 500 },
  });

  const out: EdOrgUnitAdmins[] = [];
  for (const e of searchEntries as unknown as Record<string, unknown>[]) {
    const code = firstString(e.cn);
    if (!code) continue;
    const byTag = {} as Record<EdAdminTag, string[]>;
    let any = false;
    for (const tag of ED_ADMIN_TAGS) {
      const cwids = readTaggedCwids(e, tag);
      byTag[tag] = cwids;
      if (cwids.length > 0) any = true;
    }
    if (!any) continue;
    const levelRaw = firstString(e.weillCornellEduOrgUnitLevel);
    const level = levelRaw !== null ? Number.parseInt(levelRaw, 10) : NaN;
    out.push({
      code,
      displayName: firstString(e.displayName),
      unitType: firstString(e.weillCornellEduType),
      level: Number.isFinite(level) ? level : null,
      byTag,
    });
  }
  return out;
}
