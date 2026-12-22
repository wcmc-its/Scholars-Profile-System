/** `wcm_appointment` (etl/ed/wcm-appointments.ts): person type, unit code and
 *  which records are kept. Invented people only. */
import { describe, expect, it } from "vitest";

import { appointmentPersonType, buildWcmAppointments } from "@/etl/ed/wcm-appointments";

const role = (over: Record<string, unknown> = {}) => ({
  weillCornellEduCWID: "abc1001",
  weillCornellEduSORID: "1",
  title: "Assistant Professor of Medicine",
  weillCornellEduTitleCode: "Assistant Professor",
  weillCornellEduRoleCode: "Academic Achievement and Scholarship",
  weillCornellEduFTE: "100",
  weillCornellEduStartDate: "20180701040000Z",
  weillCornellEduEndDate: "20220630040000Z",
  weillCornellEduDepartmentCode: "1280000000",
  ...over,
});
const person = (over: Record<string, unknown> = {}) => ({
  weillCornellEduCWID: "abc1001",
  givenName: "Ada",
  sn: "Example",
  weillCornellEduPrimaryOrganization: "WCMC",
  ...over,
});

describe("appointmentPersonType", () => {
  it.each([
    ["full_time_faculty", {}, "WCMC"],
    ["full_time_faculty", {}, "WCMC-Q"],
    ["part_time_faculty", { weillCornellEduFTE: "50" }, "WCMC"],
    // A paid clinical title is part-time faculty, an unpaid one is affiliated.
    ["part_time_faculty", { weillCornellEduRoleCode: "Voluntary Faculty", weillCornellEduFTE: "20" }, "WCMC"],
    ["affiliated_faculty", { weillCornellEduRoleCode: "Voluntary Faculty", weillCornellEduFTE: "0" }, "WCMC"],
    ["affiliated_faculty", {}, "NYP"],
    ["affiliated_faculty", {}, null],
    ["emeritus", { title: "Professor Emerita of Medicine", weillCornellEduFTE: undefined }, "WCMC"],
    ["postdoc", { weillCornellEduRoleCode: "Non-Faculty Academic Staff", weillCornellEduTitleCode: "Postdoctoral Associate" }, "WCMC"],
    ["fellow", { weillCornellEduRoleCode: "Non-Faculty Academic Staff", weillCornellEduTitleCode: "Fellow" }, "WCMC"],
    ["non_faculty_academic", { weillCornellEduRoleCode: "Non-Faculty Academic Staff", weillCornellEduTitleCode: "Staff Associate" }, "WCMC"],
  ])("%s", (expected, over, org) => {
    expect(appointmentPersonType(role(over), org)).toBe(expected);
  });
});

describe("buildWcmAppointments", () => {
  it("maps a legacy department code through a row that carries both", () => {
    const rows = buildWcmAppointments({
      current: [
        role({
          weillCornellEduCWID: "xyz2002",
          weillCornellEduSORID: "2",
          "weillCornellEduOrgUnitCode;level1": "N1280",
          "weillCornellEduOrgUnitCode;level2": "N7453",
          weillCornellEduEndDate: "20990630040000Z",
        }),
      ],
      expired: [role()],
      people: [person()],
    });
    expect(rows.find((r) => r.sorId === "1")).toMatchObject({
      givenName: "Ada",
      surname: "Example",
      deptCode: "N1280",
      divCode: null,
      isCurrent: false,
      personType: "full_time_faculty",
    });
    expect(rows.find((r) => r.sorId === "2")).toMatchObject({ divCode: "N7453", endDate: null, isCurrent: true });
  });

  it("keeps every year; drops what has no end date or never started", () => {
    const rows = buildWcmAppointments({
      current: [],
      expired: [
        role({ weillCornellEduSORID: "old", weillCornellEduEndDate: "20191231050000Z" }),
        role({ weillCornellEduSORID: "undated", weillCornellEduEndDate: undefined }),
        role({ weillCornellEduSORID: "prestart", weillCornellEduTitleCode: "academic-prestart" }),
        role({ weillCornellEduSORID: "kept", weillCornellEduEndDate: "20200101050000Z" }),
      ],
      people: [person()],
    });
    expect(rows.map((r) => r.sorId)).toEqual(["old", "kept"]);
  });

  it("keeps the current record when an id is in both", () => {
    const rows = buildWcmAppointments({ current: [role()], expired: [role()], people: [] });
    expect(rows).toHaveLength(1);
    expect(rows[0].isCurrent).toBe(true);
  });
});
