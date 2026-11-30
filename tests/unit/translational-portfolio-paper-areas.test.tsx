/**
 * @vitest-environment jsdom
 *
 * Report 26's research-area line on a publication row: the areas the page is
 * filtered to first, then the paper's strongest up to three in all, the rest
 * folded into "+N more".
 */
import { describe, expect, it } from "vitest";
import { render, within } from "@testing-library/react";

import { PaperAreas } from "@/components/edit/reports/translational-portfolio-parts";

const area = (i: number, more: object = {}) => ({ id: `area_${i}`, label: `Area ${i}`, ...more });

describe("PaperAreas", () => {
  it("draws nothing for a paper with no area", () => {
    expect(render(<PaperAreas areas={[]} />).container.innerHTML).toBe("");
  });

  it("names up to three areas in the order given, and folds the rest into +N more", () => {
    const { container } = render(<PaperAreas areas={[1, 2, 3, 4, 5].map((i) => area(i))} />);
    expect(within(container).getByTestId("paper-areas").textContent).toBe("Area 1 · Area 2 · Area 3 · +2 more");
  });

  it("puts a checked area first even when it is the paper's weakest, and links an area that has somewhere to go", () => {
    const { container } = render(
      <PaperAreas areas={[area(1, { href: "/r?area=area_1" }), area(2), area(3), area(4, { picked: true })]} />,
    );
    const line = within(container).getByTestId("paper-areas");
    expect(line.textContent).toBe("Area 4 · Area 1 · Area 2 · +1 more");
    expect([...line.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual(["/r?area=area_1"]);
  });
});
