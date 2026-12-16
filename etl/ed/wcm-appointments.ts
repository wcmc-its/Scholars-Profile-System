/**
 * `wcm_appointment`: every WCM academic appointment, current and past, that ran
 * into 2020 or later, with the person type it was held under. Rewritten nightly
 * by etl:ed. Console reporting only: no public page, index or API reads it.
 *
 * Unit reports need "who was on this unit's faculty that year", and the ORCID
 * queue needs people who have left. Neither is answerable from `scholar` (a
 * departed person is hidden, and one who left before launch has no row) or from
 * `appointment` (FK to scholar, no person type, no unit codes).
 *
 * PERSON TYPE. ED drops the person type codes when someone leaves, but the role
 * record keeps FTE, role code and title code, and the person's faculty SOR
 * record keeps the home institution. `appointmentPersonType` reads those.
 * Checked against the live type codes of current people, 2026-12-16: 2,696 of
 * 2,744 full-time and part-time faculty, 1 false positive. The misses are mostly
 * part-time faculty whose home institution is a partner hospital.
 *
 * UNITS. About three in four expired rows carry only the legacy department code
 * ("1280000000"); `legacyDepartmentCodes` learns legacy -> current from the rows
 * that carry both. There is no such map for divisions, so `divCode` is null on
 * those rows.
 *
 * 2020 is ReCiter's own reach (Paul, 2026-12-16): it holds papers for nearly
 * everyone who left since, and for about a quarter of those who left earlier.
 */
import type { Client } from "ldapts";

import { assertSourceVolume } from "@/lib/etl-guard";
import type { RoleCategory } from "@/lib/eligibility";
import type { PrismaClient } from "@/lib/generated/prisma/client";
import {
  DEFAULT_FACULTY_SOR_BASE,
  firstString,
  parseLdapGeneralizedTime,
  stripInternalHrAnnotation,
} from "@/lib/sources/ldap";

/** Appointments that ended before this are not kept. */
export const APPOINTMENT_CUTOFF = new Date("2020-01-01T00:00:00Z");

type Entry = Record<string, unknown>;

export type WcmAppointmentRow = {
  sorId: string;
  cwid: string;
  givenName: string | null;
  surname: string | null;
  title: string;
  personType: RoleCategory;
  deptCode: string | null;
  divCode: string | null;
  startDate: Date | null;
  /** Null = open-ended. */
  endDate: Date | null;
  isCurrent: boolean;
};

/** Pre-start placeholders: not an appointment yet. */
const isPrestart = (e: Entry) => firstString(e.weillCornellEduTitleCode) === "academic-prestart";

/** The person type one role record was held under. `homeOrg` is the person's
 *  `weillCornellEduPrimaryOrganization` ("WCMC", "WCMC-Q", "NYP", ...). Pure. */
export function appointmentPersonType(e: Entry, homeOrg: string | null): RoleCategory {
  const titleCode = firstString(e.weillCornellEduTitleCode) ?? "";
  if (firstString(e.weillCornellEduRoleCode) === "Non-Faculty Academic Staff") {
    if (titleCode === "Postdoctoral Associate") return "postdoc";
    if (titleCode === "Fellow") return "fellow";
    return "non_faculty_academic";
  }
  const fte = Number(firstString(e.weillCornellEduFTE) ?? 0);
  if (homeOrg?.startsWith("WCMC") && fte > 0)
    return fte >= 100 ? "full_time_faculty" : "part_time_faculty";
  return /emerit/i.test(firstString(e.title) ?? "") ? "emeritus" : "affiliated_faculty";
}

/** Legacy department code -> current code, by majority over the rows that carry
 *  both. Pure. */
export function legacyDepartmentCodes(entries: readonly Entry[]): Map<string, string> {
  const votes = new Map<string, Map<string, number>>();
  for (const e of entries) {
    const legacy = firstString(e.weillCornellEduDepartmentCode);
    const code = firstString(e["weillCornellEduOrgUnitCode;level1"]);
    if (!legacy || !code) continue;
    const v = votes.get(legacy) ?? new Map<string, number>();
    votes.set(legacy, v.set(code, (v.get(code) ?? 0) + 1));
  }
  return new Map([...votes].map(([k, v]) => [k, [...v].sort((a, b) => b[1] - a[1])[0][0]]));
}

/** Role records + person records -> the table's rows. One per SORID; a current
 *  record wins over an expired one. Pure. */
export function buildWcmAppointments(input: {
  current: readonly Entry[];
  expired: readonly Entry[];
  people: readonly Entry[];
}): WcmAppointmentRow[] {
  const people = new Map<string, Entry>();
  for (const p of input.people) {
    const cwid = firstString(p.weillCornellEduCWID)?.toLowerCase();
    if (cwid) people.set(cwid, p);
  }
  const legacy = legacyDepartmentCodes([...input.current, ...input.expired]);
  const out = new Map<string, WcmAppointmentRow>();
  for (const [entries, isCurrent] of [
    [input.expired, false],
    [input.current, true],
  ] as const) {
    for (const e of entries) {
      const cwid = firstString(e.weillCornellEduCWID);
      const sorId = firstString(e.weillCornellEduSORID);
      const title = stripInternalHrAnnotation(firstString(e.title));
      if (!cwid || !sorId || !title || isPrestart(e)) continue;
      const endDate = parseLdapGeneralizedTime(firstString(e.weillCornellEduEndDate));
      // An expired record with no usable end date cannot be placed in a year.
      if (!isCurrent && (!endDate || endDate < APPOINTMENT_CUTOFF)) continue;
      const person = people.get(cwid.toLowerCase());
      out.set(sorId, {
        sorId,
        cwid,
        givenName: firstString(person?.givenName),
        surname: firstString(person?.sn),
        title,
        personType: appointmentPersonType(e, firstString(person?.weillCornellEduPrimaryOrganization)),
        deptCode:
          firstString(e["weillCornellEduOrgUnitCode;level1"]) ??
          legacy.get(firstString(e.weillCornellEduDepartmentCode) ?? "") ??
          null,
        divCode: firstString(e["weillCornellEduOrgUnitCode;level2"]),
        startDate: parseLdapGeneralizedTime(firstString(e.weillCornellEduStartDate)),
        endDate,
        isCurrent,
      });
    }
  }
  return [...out.values()];
}

const ROLE = "(objectClass=weillCornellEduSORRoleRecord)";
const ROLE_ATTRS = [
  "weillCornellEduCWID",
  "weillCornellEduSORID",
  "title",
  "weillCornellEduTitleCode",
  "weillCornellEduRoleCode",
  "weillCornellEduFTE",
  "weillCornellEduStartDate",
  "weillCornellEduEndDate",
  "weillCornellEduDepartmentCode",
  "weillCornellEduOrgUnitCode",
  "weillCornellEduOrgUnitCode;level1",
  "weillCornellEduOrgUnitCode;level2",
];

/** Fetch, build and replace the table in one transaction. Throws on a failed or
 *  suspiciously small read, leaving the table as it was; the caller logs it. */
export async function refreshWcmAppointments(client: Client, db: PrismaClient): Promise<number> {
  const base = process.env.SCHOLARS_LDAP_FACULTY_SOR_BASE ?? DEFAULT_FACULTY_SOR_BASE;
  const search = async (filter: string, attributes: string[]) =>
    (await client.search(base, { scope: "sub", filter, attributes, paged: { pageSize: 500 } }))
      .searchEntries as Entry[];
  const current = await search(`(&${ROLE}(weillCornellEduStatus=faculty:active))`, ROLE_ATTRS);
  const expired = await search(`(&${ROLE}(weillCornellEduStatus=faculty:expired))`, ROLE_ATTRS);
  const people = await search(`(&(objectClass=weillCornellEduSORRecord)(!${ROLE}))`, [
    "weillCornellEduCWID",
    "givenName",
    "sn",
    "weillCornellEduPrimaryOrganization",
  ]);
  // Each read on its own: losing only the person records would retype everyone
  // as affiliated without changing the row count.
  for (const [name, rows] of Object.entries({ current, expired, people }))
    assertSourceVolume(`ed:wcm-appointments-${name}`, { incoming: rows.length, floor: 5_000 });

  const rows = buildWcmAppointments({ current, expired, people });
  assertSourceVolume("ed:wcm-appointments", {
    incoming: rows.length,
    existing: await db.wcmAppointment.count(),
    maxDropPct: 10,
  });
  await db.$transaction(
    async (tx) => {
      await tx.wcmAppointment.deleteMany({});
      for (let i = 0; i < rows.length; i += 1000)
        await tx.wcmAppointment.createMany({ data: rows.slice(i, i + 1000) });
    },
    { timeout: 120_000, maxWait: 10_000 },
  );
  return rows.length;
}
