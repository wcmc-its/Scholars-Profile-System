/**
 * Per-college access (plan 2026-12-16, Step 2): a `unit_admin(college, CODE)`
 * grant reaches that college's Cornell Ithaca people in the ORCID queue
 * (`{ colleges: true }`) and in the Profiles / coverage scope, and nobody else:
 * never another college, never a person with no college, never a WCM row, and
 * never a profile edit.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: { read: {}, write: {} } }));

import { resolveCandidateWhere } from "@/lib/api/data-quality";
import type { DataQualityScope } from "@/lib/edit/data-quality";
import { isEmptyScope } from "@/lib/edit/data-quality";
import { unitInScope } from "@/lib/edit/orcid-coverage";
import {
  resolveEditableUnitViaUnitAdmin,
  scholarsEditableViaUnitAdmin,
  type UnitScholarBatchLookup,
  type UnitScholarLookup,
} from "@/lib/edit/unit-scholar-authz";

const ADMIN = "vet1001";
const ithaca = (cwid: string, collegeCode: string | null) => ({
  cwid,
  deptCode: null,
  divCode: null,
  primaryOrgCode: "Cornell",
  campus: "ithaca",
  collegeCode,
  deletedAt: null,
});
const SCHOLARS = [
  ithaca("vet0001", "CVM"), // VetMed: theirs
  ithaca("eng0002", "EN"), // Engineering: not theirs
  ithaca("non0003", null), // no college on file: nobody's
  {
    cwid: "wcm0004",
    deptCode: "N1",
    divCode: null,
    primaryOrgCode: "WCMC",
    campus: "wcm",
    collegeCode: "CVM",
    deletedAt: null,
  }, // a WCM row, even with a stray code
];
const GRANTS = [{ cwid: ADMIN, entityType: "college", entityId: "CVM", role: "curator" }];

function fakeDb() {
  /* eslint-disable @typescript-eslint/no-explicit-any -- one fake behind two lookup shapes */
  return {
    unitAdmin: {
      findMany: async ({ where }: any) =>
        GRANTS.filter(
          (g) =>
            g.cwid === where.cwid &&
            (!where.OR ||
              where.OR.some(
                (o: any) => o.entityType === g.entityType && o.entityId === g.entityId,
              )),
        ),
      findUnique: async ({ where }: any) => {
        const k = where.entityType_entityId_cwid;
        return (
          GRANTS.find(
            (g) => g.cwid === k.cwid && g.entityType === k.entityType && g.entityId === k.entityId,
          ) ?? null
        );
      },
    },
    scholar: {
      findUnique: async ({ where }: any) => SCHOLARS.find((s) => s.cwid === where.cwid) ?? null,
      findMany: async ({ where }: any) => SCHOLARS.filter((s) => where.cwid.in.includes(s.cwid)),
    },
    divisionMembership: { findMany: async () => [] },
    division: { findMany: async () => [] },
    centerMembership: { findMany: async () => [] },
  };
  /* eslint-enable @typescript-eslint/no-explicit-any */
}

describe("college reach (ORCID queue)", () => {
  const db = fakeDb();
  const cwids = SCHOLARS.map((s) => s.cwid);

  it("a VetMed admin reads only VetMed people: never Engineering, no-college or WCM", async () => {
    const reach = await scholarsEditableViaUnitAdmin(
      ADMIN,
      cwids,
      db as unknown as UnitScholarBatchLookup,
      {
        colleges: true,
      },
    );
    expect([...reach]).toEqual(["vet0001"]);
  });

  it("writes the same way, naming the college as the unit", async () => {
    const lookup = db as unknown as UnitScholarLookup;
    expect(
      await resolveEditableUnitViaUnitAdmin(ADMIN, "vet0001", lookup, { colleges: true }),
    ).toEqual({
      kind: "college",
      code: "CVM",
    });
    for (const cwid of ["eng0002", "non0003", "wcm0004"]) {
      expect(
        await resolveEditableUnitViaUnitAdmin(ADMIN, cwid, lookup, { colleges: true }),
      ).toBeNull();
    }
  });

  it("confers no profile edit: without the opt-in a college grant reaches no one", async () => {
    const lookup = db as unknown as UnitScholarLookup;
    expect(await resolveEditableUnitViaUnitAdmin(ADMIN, "vet0001", lookup)).toBeNull();
    expect(
      (await scholarsEditableViaUnitAdmin(ADMIN, cwids, db as unknown as UnitScholarBatchLookup))
        .size,
    ).toBe(0);
  });
});

describe("college scope (Profiles, ORCID coverage)", () => {
  const scope: DataQualityScope = {
    all: false,
    unitCodes: [],
    centerCodes: [],
    institutionCodes: [],
    collegeCodes: ["JCB"],
  };

  it("is not empty, so the pages open", () => {
    expect(isEmptyScope(scope)).toBe(false);
  });

  it("holds its own college (folded), never another, never No college on file", () => {
    expect(unitInScope("college:JCB", scope)).toBe(true);
    expect(unitInScope("college:SHA", scope)).toBe(true); // folds into JCB
    expect(unitInScope("college:EN", scope)).toBe(false);
    expect(unitInScope("college:NONE", scope)).toBe(false);
    expect(unitInScope("inst:Cornell", scope)).toBe(false);
  });

  it("filters to that college's Ithaca rows, the folded codes included, and nothing on WCM", async () => {
    // Every model reads empty: a college-only scope needs no membership read.
    const empty = new Proxy({}, { get: () => ({ findMany: async () => [] }) });
    const where = JSON.stringify(
      await resolveCandidateWhere({ scope }, empty as Parameters<typeof resolveCandidateWhere>[1]),
    );
    expect(where).toContain(
      '"campus":"ithaca","primaryOrgCode":"Cornell","collegeCode":{"in":["JCB"',
    );
    for (const code of ["GM", "AEM", "SHA"]) expect(where).toContain(`"${code}"`);
    expect(where).not.toContain('"collegeCode":null');
  });
});
