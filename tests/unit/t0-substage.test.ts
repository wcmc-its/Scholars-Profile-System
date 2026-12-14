import { afterEach, describe, expect, it, vi } from "vitest";
import { canSeeT0Substage, t0PartOf } from "@/lib/edit/t0-substage";

afterEach(() => vi.unstubAllEnvs());

describe("t0PartOf", () => {
  it("splits T0 only, and reads a missing label as unlabelled, never as no", () => {
    expect(t0PartOf("T0", 1)).toBe("animal");
    expect(t0PartOf("T0", false)).toBe("mech");
    expect(t0PartOf("T0", null)).toBe("unlabelled");
    expect(t0PartOf("T1", true)).toBeNull();
    expect(t0PartOf(null, true)).toBeNull();
  });
});

describe("canSeeT0Substage", () => {
  it("needs the flag and a WCM sign-in", () => {
    expect(canSeeT0Substage({ cwid: "abc1234" })).toBe(false);
    vi.stubEnv("REPORT_T0_SUBSTAGE", "on");
    expect(canSeeT0Substage({ cwid: "abc1234" })).toBe(true);
    expect(canSeeT0Substage({ cwid: "abc12@cornell.edu" })).toBe(false);
  });
});
