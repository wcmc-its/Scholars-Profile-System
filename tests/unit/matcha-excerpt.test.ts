import { describe, expect, it } from "vitest";

import { requestExcerpt } from "@/lib/edit/matcha-excerpt";

describe("requestExcerpt", () => {
  it("skips a Subject line and a greeting to reach the body", () => {
    expect(
      requestExcerpt(
        "Subject: Partnership enquiry\n\nHi team,\n\nWe are looking for experts in cardiac fibrosis.\nThanks",
      ),
    ).toBe("We are looking for experts in cardiac fibrosis.");
  });

  it("falls back to the first non-empty line when a greeting is all there is", () => {
    expect(requestExcerpt("\n  Hi team,\n\n")).toBe("Hi team,");
  });

  it("leaves a plain one-line topic list alone", () => {
    expect(requestExcerpt("gene therapy, retinal imaging, AAV vectors")).toBe(
      "gene therapy, retinal imaging, AAV vectors",
    );
  });

  it("skips forwarded headers", () => {
    expect(
      requestExcerpt(
        [
          "---------- Forwarded message ---------",
          "From: Dana Ellis <dana@example.org>",
          "Date: Mon, 13 Jul 2026 at 10:00",
          "Subject: Fwd: sponsor ask",
          "To: Research Office <office@example.org>",
          "Cc: someone@example.org",
          "",
          "Good morning Dr. Reyes,",
          "",
          "Our foundation funds work on antibody-drug conjugates.",
        ].join("\r\n"),
      ),
    ).toBe("Our foundation funds work on antibody-drug conjugates.");
  });

  it("keeps a first line that opens with a greeting but carries the request", () => {
    expect(requestExcerpt("Hello, we are scouting for CRISPR screening groups in oncology.")).toBe(
      "Hello, we are scouting for CRISPR screening groups in oncology.",
    );
  });

  it("returns an empty string for an empty request", () => {
    expect(requestExcerpt("")).toBe("");
    expect(requestExcerpt("  \n \n")).toBe("");
  });
});
