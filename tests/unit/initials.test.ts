import { describe, expect, it } from "vitest";
import { initials } from "@/lib/utils";

describe("initials", () => {
  it("returns two-letter initials for a two-word name", () => {
    expect(initials("Jane Doe")).toBe("JD");
  });

  it("uppercases the result", () => {
    expect(initials("jane doe")).toBe("JD");
  });

  it("takes the first and the last name, never a middle one", () => {
    expect(initials("Augustine M.K. Choi")).toBe("AC");
    expect(initials("Example Middle Double-Barrel")).toBe("ED");
  });

  it("does not read a generational suffix as the last name", () => {
    expect(initials("Jane Q. Doe Jr.")).toBe("JD");
    expect(initials("Jane Doe III")).toBe("JD");
    expect(initials("Jane Q. Doe, MD")).toBe("JD");
  });

  it("returns a single letter for a single-word name", () => {
    expect(initials("Madonna")).toBe("M");
  });

  it("handles empty string without throwing", () => {
    expect(initials("")).toBe("");
  });

  it("collapses repeated whitespace", () => {
    expect(initials("Jane   Doe")).toBe("JD");
  });
});
