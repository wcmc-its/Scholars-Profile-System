/** Former faculty's grants and NIH ids (report 29). Everyone here is invented. */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: { read: {}, write: {} } }));

import {
  FORMER_LEAD_ROLES,
  formerGrantRows,
  type LedGrantSource,
} from "@/etl/infoed/former-faculty";
import { matchFormerLeads } from "@/etl/reporter-grants/former-faculty";
import type { ReporterGrantProject } from "@/etl/nih-profile/fetcher";
import { LEAD_ROLES } from "@/lib/edit/year-in-review-report";

const d = (s: string) => new Date(`${s}T00:00:00Z`);
const grant = (o: Partial<LedGrantSource> = {}): LedGrantSource => ({
  externalId: "INFOED-1-bbb2002",
  cwid: "bbb2002",
  role: "PI",
  title: "Compilers",
  awardNumber: "5 R01 GM000001-02",
  primeSponsor: null,
  directSponsor: null,
  funder: "A Foundation",
  startDate: d("2019-01-01"),
  endDate: d("2022-12-31"),
  ...o,
});

describe("formerGrantRows", () => {
  it("counts the roles report 29 counts", () => {
    expect(FORMER_LEAD_ROLES).toEqual([...LEAD_ROLES]);
  });

  it("keeps led awards that ran into 2020, and drops ones that read as confidential", () => {
    const out = formerGrantRows([
      grant(),
      grant(),
      grant({ externalId: "2", role: "Co-I" }),
      grant({ externalId: "3", endDate: d("2019-12-31") }),
      grant({ externalId: "4", title: "Acme CDA" }),
      grant({ externalId: "5", primeSponsor: "NIH" }),
    ]);
    expect(out.map((g) => [g.externalId, g.sponsor])).toEqual([
      ["INFOED-1-bbb2002", "A Foundation"],
      ["5", "NIH"],
    ]);
  });
});

describe("matchFormerLeads", () => {
  const pi = (profile_id: number, full_name: string) => ({
    profile_id,
    full_name,
    is_contact_pi: true,
  });
  const project = (appl_id: number, core: string, pis: object[]) =>
    ({
      appl_id,
      core_project_num: core,
      principal_investigators: pis,
    }) as unknown as ReporterGrantProject;
  const lead = { cwid: "bbb2002", name: "Grace Hopper", core: "R01GM000001" };

  it("finds the person among the award's investigators and keeps only their award-years", () => {
    const projects = [
      project(1, "R01GM000001", [pi(7, "Grace B Hopper"), pi(8, "Ada Lovelace")]),
      project(2, "R01GM000001", [pi(8, "Ada Lovelace")]),
      project(3, "R01GM000009", [pi(9, "Grace Hopper")]),
    ];
    const out = matchFormerLeads([lead], projects);
    expect(out.links).toEqual([{ cwid: "bbb2002", nihProfileId: 7 }]);
    expect(out.awardYears.map((p) => p.appl_id)).toEqual([1]);
  });

  it("makes no link when the name fits two of the award's former leads", () => {
    const two = [lead, { ...lead, cwid: "ccc3003", name: "G Hopper" }];
    expect(
      matchFormerLeads(two, [project(1, "R01GM000001", [pi(7, "Grace Hopper")])]).links,
    ).toEqual([]);
  });
});
