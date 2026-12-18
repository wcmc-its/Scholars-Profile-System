/** @vitest-environment jsdom */
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/edit/institution/HMC",
  useSearchParams: () => new URLSearchParams(),
}));

import { FlatUnitEditSections } from "@/components/edit/flat-unit-edit-sections";

const base = {
  kind: "institution" as const,
  code: "HMC",
  name: "Hamad Medical Corporation",
  scholarCount: 447,
  actorCwid: "abc1234",
  actorRole: "superuser" as const,
  orgUnitsNavVisible: true,
};
const row = {
  cwid: "xyz9876",
  name: "Pat Example",
  title: null,
  role: "owner" as const,
  source: "manual",
  grantedBy: "abc1234",
  grantedByName: "Sam Granter",
  grantedAt: new Date("2026-11-22T00:00:00Z"),
};

describe("FlatUnitEditSections", () => {
  it("links the scholars into Profiles and lists who has access", () => {
    render(<FlatUnitEditSections {...base} access={[row]} />);
    expect(screen.getByTestId("institution-profiles-link").getAttribute("href")).toBe(
      "/edit/profiles?unit=inst%3AHMC",
    );
    expect(screen.getByTestId("institution-profiles-link").textContent).toContain("447 scholars");
    expect(screen.getByText("Pat Example")).toBeTruthy();
  });

  it("links to ORCID coverage for the institution, for a viewer who may open it", () => {
    const { unmount } = render(<FlatUnitEditSections {...base} access={null} />);
    expect(screen.queryByTestId("institution-orcid-coverage-link")).toBeNull();
    unmount();
    render(<FlatUnitEditSections {...base} access={null} orcidCoverageVisible />);
    expect(screen.getByTestId("institution-orcid-coverage-link").getAttribute("href")).toBe(
      "/edit/orcid-coverage?unit=inst%3AHMC&nih=all",
    );
  });

  it("omits the Access section for a viewer who cannot manage access", () => {
    render(<FlatUnitEditSections {...base} actorRole="curator" access={null} />);
    expect(screen.queryByText("Pat Example")).toBeNull();
    expect(document.getElementById("access-heading")).toBeNull();
  });

  it("a college links Profiles and coverage by college:CODE and reads College", () => {
    render(
      <FlatUnitEditSections
        {...base}
        kind="college"
        code="CVM"
        name="College of Veterinary Medicine"
        access={null}
        orcidCoverageVisible
      />,
    );
    expect(screen.getByTestId("college-profiles-link").getAttribute("href")).toBe(
      "/edit/profiles?unit=college%3ACVM",
    );
    expect(screen.getByTestId("college-orcid-coverage-link").getAttribute("href")).toBe(
      "/edit/orcid-coverage?unit=college%3ACVM&nih=all",
    );
    expect(screen.getByText(/College · CVM/)).toBeTruthy();
  });
});
