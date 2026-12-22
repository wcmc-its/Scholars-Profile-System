/**
 * Institution administrators — the `institution` unit-admin axis.
 *
 * ED's `weillCornellEduPrimaryOrganization` is a bare code (`HMC`); the
 * directory carries no verbose name, so this map (ported from
 * ReCiter-Institutional-Client's `getVerbosePrimaryOrganization`) is the only
 * code → name source. A `unit_admin(institution, <code>)` owner/curator
 * proxy-edits every scholar whose `Scholar.primaryOrgCode` matches
 * (lib/edit/unit-scholar-authz.ts) — the same bounded surface a department
 * owner gets. Granted on the institution's page (/edit/institution/<code>) or
 * on /edit/administrators.
 *
 * `WCMC` (the home institution) is deliberately absent: an admin over every
 * WCM scholar is `comms_steward`, not an institution grant.
 *
 * Pure data — safe in the client bundle.
 */
export const INSTITUTIONS: Readonly<Record<string, string>> = {
  "WCMC-Q": "Weill Cornell Medical College in Qatar",
  HMC: "Hamad Medical Corporation",
  SIDRA: "SIDRA Medical and Research Center",
  AspH: "Aspetar Hospital",
  PHCC: "Primary Health Care Corporation (Qatar)",
  FMMP: "Feto-Maternal Medical Polyclinic (Qatar)",
  NYP: "New York-Presbyterian Hospital",
  NYPQ: "New York Presbyterian - Queens",
  NYMH: "New York Methodist Hospital",
  HSS: "Hospital for Special Surgery",
  MSKCC: "Memorial Sloan Kettering Cancer Center",
  RU: "Rockefeller University",
  RI: "Rogosin Institute",
  HMH: "Houston Methodist Hospital",
  HMRI: "Houston Methodist Research Institute",
  WMBMRI: "Winifred Masterson Burke Medical Research Institute",
  CUCPS: "Columbia University College of Physicians and Surgeons",
  Cornell: "Cornell University",
  "CU GHS": "Cornell University Gannette Health Services",
  CMCIthaca: "Cayuga Medical Center of Ithaca",
  LMMHC: "Lincoln Medical and Mental Health Center",
  BHC: "The Brooklyn Hospital Center",
  JamaicaH: "Jamaica Hospital",
  FlushHMC: "Flushing Hospital Medical Center",
  LaGuardH: "La Guardia Hospital",
  Lenox: "Lenox Hill Hospital",
  ANH: "Amsterdam Nursing Home",
  AHP: "American Hospital of Paris",
  UGMA: "University Group Medical Associates",
};

/** Display name for a code; the bare code when unmapped (an ED code this map
 *  has not caught up with — the ETL writes whatever ED says). */
export function institutionName(code: string): string {
  return INSTITUTIONS[code] ?? code;
}

/** Code for a display name, when the map has one ("Cornell University" → "Cornell"). */
export function institutionCodeForName(name: string): string | undefined {
  return Object.keys(INSTITUTIONS).find((k) => INSTITUTIONS[k] === name);
}

/**
 * The institution every Cornell Ithaca scholar row belongs to (`campus =
 * 'ithaca'`; `etl/ithaca-roster` writes it as their `primaryOrgCode`). They are
 * not in ED, so no primary organization ever arrives for them; this is what
 * puts them under the Cornell University institution's count, Profiles roster
 * and administrators.
 */
export const ITHACA_INSTITUTION_CODE = "Cornell";

/**
 * Names for the Workday college codes on Cornell Ithaca scholar rows
 * (`Scholar.collegeCode`, written by `etl/ithaca-roster`). Colleges and schools
 * only, plus Cornell Tech (a campus, which the roster codes like a college).
 * The roster also uses codes for non-academic units (the library, the research
 * division, vice-provost offices); those have no entry and count together as
 * `OTHER_CORNELL_UNITS`.
 */
export const CORNELL_COLLEGES: Readonly<Record<string, string>> = {
  CALS: "College of Agriculture and Life Sciences",
  CAS: "College of Arts and Sciences",
  EN: "College of Engineering",
  CVM: "College of Veterinary Medicine",
  CHE: "College of Human Ecology",
  ILR: "School of Industrial and Labor Relations",
  AAP: "College of Architecture, Art, and Planning",
  BCIS: "College of Computing and Information Science",
  JCB: "Johnson College of Business",
  SHA: "School of Hotel Administration",
  AEM: "Dyson School of Applied Economics and Management",
  BPP: "Brooks School of Public Policy",
  LAW: "Law School",
  TECH: "Cornell Tech",
};

/** The Johnson Graduate School (`GM`, how the roster files it), Dyson and the Hotel
 *  School count under the SC Johnson College of Business. */
const COLLEGE_FOLD: Readonly<Record<string, string>> = { GM: "JCB", AEM: "JCB", SHA: "JCB" };
/** `unit=college:OTHER`: Cornell Ithaca people under a code that is not a college
 *  (the library, the research division, campus offices). */
export const OTHER_CORNELL_UNITS = "OTHER";
export const OTHER_CORNELL_UNITS_LABEL = "Other Cornell units";
/** Every stored code that counts under a college; any other code is an office. */
export const COLLEGE_CODES: readonly string[] = [
  ...Object.keys(CORNELL_COLLEGES),
  ...Object.keys(COLLEGE_FOLD).filter((c) => !Object.hasOwn(CORNELL_COLLEGES, c)),
];
/** The college a stored code counts under: Dyson and the Hotel School → JCB, an
 *  office → `OTHER_CORNELL_UNITS`. */
export const foldCollege = (code: string): string =>
  COLLEGE_FOLD[code] ?? (Object.hasOwn(CORNELL_COLLEGES, code) ? code : OTHER_CORNELL_UNITS);
/** `unit=college:NONE`: Cornell Ithaca people with no college on file. */
export const NO_COLLEGE = "NONE";
export const NO_COLLEGE_LABEL = "No college on file";
/** The `collegeCode` values picked colleges match: each code, plus the codes that
 *  fold into it (JCB also matches AEM and SHA). `NONE` and `OTHER` are not codes;
 *  callers handle them apart. */
export function collegeCodesFor(codes: readonly string[]): string[] {
  const out = new Set<string>();
  for (const c of codes) {
    if (c === NO_COLLEGE || c === OTHER_CORNELL_UNITS) continue;
    out.add(c);
    for (const [from, to] of Object.entries(COLLEGE_FOLD)) if (to === c) out.add(from);
  }
  return [...out];
}

/** Whether a code names a college a `unit_admin` grant can be on: a college in
 *  `CORNELL_COLLEGES` that folds to itself (JCB, never GM, AEM or SHA, so SC
 *  Johnson is one grant), never `NONE` or an office. */
export function isGrantableCollege(code: string): boolean {
  return Object.hasOwn(CORNELL_COLLEGES, code) && foldCollege(code) === code;
}
/** The grantable colleges' codes, in `CORNELL_COLLEGES` order. */
export const GRANTABLE_COLLEGES: readonly string[] =
  Object.keys(CORNELL_COLLEGES).filter(isGrantableCollege);

/** Name for a college code; the bare code when the map has none (a stored code goes
 *  through `foldCollege` first, so an office never shows as its code). */
export function cornellCollegeName(code: string): string {
  return code === OTHER_CORNELL_UNITS ? OTHER_CORNELL_UNITS_LABEL : (CORNELL_COLLEGES[code] ?? code);
}

/** ED `weillCornellEduPrimaryOrganization` code for the home institution. */
export const HOME_INSTITUTION_CODE = "WCMC";

/**
 * DISPLAY-ONLY name for a `Scholar.primaryOrgCode` (People-search "Institution"
 * facet rows + chips). `WCMC` is deliberately NOT in `INSTITUTIONS` — that map
 * doubles as the `unit_admin(institution, <code>)` grant vocabulary and an admin
 * over every WCM scholar is `comms_steward`, not an institution grant — so the
 * home institution is special-cased here instead of added to the map. Unmapped
 * codes fall through to the bare code, same as `institutionName`.
 */
export function institutionDisplayName(code: string): string {
  return code === HOME_INSTITUTION_CODE ? "Weill Cornell Medicine" : institutionName(code);
}

/**
 * Institution name for PUBLIC labels (profile header, popover, roster badge,
 * A–Z, metadata) — absence-as-default: `null` for the home institution and
 * for an unset/empty code, so a WCM scholar renders exactly as before and only
 * a non-WCMC primary organization (HSS, MSKCC, HMC, …) gets a line. Same
 * policy as #242's dropped "Weill Cornell Medicine" affiliation suffix.
 */
export function visibleInstitutionName(code: string | null | undefined): string | null {
  if (!code || code === HOME_INSTITUTION_CODE) return null;
  return institutionDisplayName(code);
}
