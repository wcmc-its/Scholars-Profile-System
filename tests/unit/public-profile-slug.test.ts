/** `publicProfileSlug`: link a profile only when it would render. */
import { describe, expect, it } from "vitest";

import { publicProfileSlug } from "@/lib/eligibility";

const base = { slug: "jane-doe", roleCategory: "full_time_faculty", status: "active", deletedAt: null };

describe("publicProfileSlug", () => {
  it("links an active, public scholar", () => {
    expect(publicProfileSlug(base)).toBe("jane-doe");
    expect(publicProfileSlug({ ...base, roleCategory: null })).toBe("jane-doe");
  });
  it("gives no link to students, alumni, Ithaca, departed or inactive people", () => {
    for (const roleCategory of ["doctoral_student_mdphd", "doctoral_student_x", "affiliate_alumni", "ithaca_faculty"])
      expect(publicProfileSlug({ ...base, roleCategory })).toBeNull();
    expect(publicProfileSlug({ ...base, deletedAt: new Date() })).toBeNull();
    expect(publicProfileSlug({ ...base, status: "external" })).toBeNull();
    expect(publicProfileSlug({ ...base, status: undefined })).toBeNull();
  });
});
