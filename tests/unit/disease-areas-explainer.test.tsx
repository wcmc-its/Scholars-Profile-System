/**
 * @vitest-environment jsdom
 */
import { describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

import { DiseaseAreasExplainer } from "@/components/edit/disease-areas-explainer";

const OPTIONS = [
  {
    code: "GU_OTHER",
    label: "Kidney, Bladder & Testicular Cancer",
    rcdc: ["Testicular Cancer"],
    registry: ["Kidney and Renal Pelvis", "Testis"],
  },
  { code: "SARCOMA", label: "Sarcoma & Bone Cancer", rcdc: [], registry: ["Bones and Joints"] },
];

describe("DiseaseAreasExplainer", () => {
  it("opens on Method and shows the crosswalk row per area", () => {
    render(<DiseaseAreasExplainer options={OPTIONS} />);
    fireEvent.click(screen.getByTestId("disease-explainer-open"));
    expect(screen.getByText("What gets published")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "NIH and registry categories" }));
    const table = screen.getByTestId("disease-explainer-crosswalk");
    expect(table.textContent).toContain("Kidney and Renal Pelvis; Testis");
    expect(table.textContent).toContain("Testicular Cancer");
    expect(table.textContent).toContain("Bones and Joints");
  });
});
