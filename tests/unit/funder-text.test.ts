import { describe, expect, it } from "vitest";

import { layOutFunderText } from "@/lib/funding/funder-text";

describe("layOutFunderText", () => {
  it("drops a repeated title and sponsor, and breaks long text at sentences", () => {
    const line = "Dr. Example studies how cells respond to stress in the lungs of adults, e.g. Those with asthma and related conditions. ";
    const out = layOutFunderText(`Asthma Award. Example Fund. ${line.repeat(8)}`, "Asthma Award", "Example Fund");
    expect(out.length).toBeGreaterThan(1);
    for (const b of out) expect(b).toMatchObject({ type: "p", text: expect.stringMatching(/^Dr\. Example.*conditions\.$/) });
  });

  it("finds lists by semicolons, numbers and dashes", () => {
    expect(layOutFunderText("We fund: salaries; supplies; travel; fees. Overhead is not paid.")).toEqual([
      { type: "p", text: "We fund:" },
      { type: "ul", items: ["salaries", "supplies", "travel", "fees. Overhead is not paid."] },
    ]);
    expect(layOutFunderText("We fund: salaries; supplies; travel; fees. Note: no overhead.")).toEqual([
      { type: "p", text: "We fund:" },
      { type: "ul", items: ["salaries", "supplies", "travel", "fees."] },
      { type: "p", text: "Note: no overhead." },
    ]);
    expect(layOutFunderText("Aims: (1) find genes (2) test drugs. Apply online.")).toEqual([
      { type: "p", text: "Aims:" },
      { type: "ol", items: ["(1) find genes", "(2) test drugs."] },
      { type: "p", text: "Apply online." },
    ]);
    expect(layOutFunderText("Topics -Lung -Heart -Brain")).toEqual([
      { type: "p", text: "Topics" },
      { type: "ul", items: ["Lung", "Heart", "Brain"] },
    ]);
  });

  it("lists the organizations Grants.gov adds, and decodes HTML codes", () => {
    expect(layOutFunderText("Universities &amp; hospitals. | State governments; County governments; Small businesses; Others")).toEqual([
      { type: "p", text: "Universities & hospitals." },
      { type: "ul", items: ["State governments", "County governments", "Small businesses", "Others"] },
    ]);
  });

  it("does not stall on a long list with no end", () => {
    const start = performance.now();
    layOutFunderText(`Note: this: ${"item; ".repeat(2000)}see http://example.org: more`);
    expect(performance.now() - start).toBeLessThan(1000);
  });
});
