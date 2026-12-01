import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { CitedInLine } from "@/components/profile/publication-row";

const line = (p: Partial<Parameters<typeof CitedInLine>[0]>) =>
  render(<CitedInLine citationCount={null} authority={[]} guidelines={0} reviews={0} onOpen={() => {}} {...p} />)
    .container.textContent;

describe("CitedInLine", () => {
  it("is just the count when nothing ranked cites the paper", () => {
    expect(line({ citationCount: 4 })).toBe("4 citations");
    expect(line({ citationCount: 1 })).toBe("1 citation");
  });

  it("leads with Cited in, by weight, count last", () => {
    expect(line({ citationCount: 202, authority: [{ body: "WHO", count: 1 }], guidelines: 1, reviews: 1 })).toBe(
      "Cited in1 WHO guideline1 clinical guideline·1 systematic review·202 citations",
    );
    expect(line({ citationCount: 108, reviews: 3 })).toBe("Cited in3 systematic reviews·108 citations");
    expect(line({ citationCount: 90, guidelines: 2 })).toBe("Cited in2 clinical guidelines·90 citations");
  });

  it("puts registered trials after the badges and before reviews", () => {
    expect(line({ citationCount: 50, guidelines: 1, trials: 2, reviews: 5 })).toBe(
      "Cited in1 clinical guideline·2 clinical trials·5 systematic reviews·50 citations",
    );
    expect(line({ citationCount: 9, trials: 1 })).toBe("Cited in1 clinical trial·9 citations");
  });

  it("never shows fewer citations than reviews", () => {
    expect(line({ citationCount: 3, reviews: 5 })).toBe("Cited in5 systematic reviews·5 citations");
    expect(line({ reviews: 2 })).toBe("Cited in2 systematic reviews·2 citations");
  });

  it("names each badge in full for screen readers", () => {
    const { getByRole } = render(
      <CitedInLine citationCount={1} authority={[{ body: "NICE", count: 3 }]} guidelines={0} reviews={0} onOpen={() => {}} />,
    );
    expect(getByRole("button", { name: "Cited in 3 NICE guidelines" })).toBeTruthy();
  });

  it("renders nothing when nothing cites the paper", () => {
    expect(line({})).toBe("");
  });
});
