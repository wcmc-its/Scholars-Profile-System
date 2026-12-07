/**
 * `components/edit/unit-access-card.tsx` — table render, self-revoke guard,
 * cascade hint, grant + revoke flows (#540 Phase 7 § 4). The directory
 * typeahead is mocked so the "Add admin" picker is deterministic.
 */
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

vi.mock("@/components/edit/directory-people-typeahead", () => ({
  DirectoryPeopleTypeahead: ({
    value,
    onChange,
  }: {
    value: { cwid: string; name: string } | null;
    onChange: (v: { cwid: string; name: string; title: string | null } | null) => void;
  }) =>
    value ? (
      <span data-testid="grant-picked">{value.name}</span>
    ) : (
      <button
        type="button"
        data-testid="grant-pick"
        onClick={() => onChange({ cwid: "new9", name: "New Admin", title: null })}
      >
        pick
      </button>
    ),
}));

import { UnitAccessCard } from "@/components/edit/unit-access-card";

beforeEach(() => {
  vi.restoreAllMocks();
});

function stubOk() {
  return vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(
      new Response(JSON.stringify({ ok: true, changed: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
}

const ACTOR = "own001";
const rows = [
  { cwid: "own001", name: "Olivia Owner", title: "MD", role: "owner" as const, grantedBy: null, grantedAt: new Date("2026-05-01") },
  { cwid: "cur001", name: "Casey Curator", title: null, role: "curator" as const, grantedBy: "own001", grantedAt: new Date("2026-05-02") },
];
const base = { entityType: "department" as const, entityId: "N1280", actorCwid: ACTOR };

function bodyOf(call: unknown[]): Record<string, unknown> {
  return JSON.parse((call[1] as RequestInit).body as string);
}

describe("UnitAccessCard", () => {
  it("renders a row per admin and the department cascade hint", () => {
    render(<UnitAccessCard {...base} access={rows} />);
    expect(screen.getByTestId("unit-access-row-own001")).toBeTruthy();
    expect(screen.getByTestId("unit-access-row-cur001")).toBeTruthy();
    expect(screen.getByText(/covers this department and its divisions/i)).toBeTruthy();
  });

  it("the description names steward parity (#2522) — who edits AND who manages access", () => {
    render(<UnitAccessCard {...base} access={rows} />);
    expect(
      screen.getByText(
        /Owners, curators and communications stewards can edit this department\. Owners and communications stewards can also manage access\./i,
      ),
    ).toBeTruthy();
  });

  it("readOnly (a content editor): the list renders with no Remove and no Grant", () => {
    const { container } = render(<UnitAccessCard {...base} access={rows} readOnly />);
    expect(screen.getByText("Casey Curator")).toBeTruthy();
    expect(screen.queryByTestId("unit-access-remove-cur001")).toBeNull();
    expect(screen.queryByTestId("unit-access-grant")).toBeNull();
    expect(container.querySelector('[data-slot="unit-access-add"]')).toBeNull();
  });

  it("disables Remove on the acting user's own row (self-revoke guard)", () => {
    render(<UnitAccessCard {...base} access={rows} />);
    expect(screen.getByTestId("unit-access-remove-own001").hasAttribute("disabled")).toBe(true);
    expect(screen.getByTestId("unit-access-remove-cur001").hasAttribute("disabled")).toBe(false);
  });

  it("shows no Remove on an ED-sourced row, only the managed-in-Web-Directory note", () => {
    const edRows = [
      { cwid: "cur001", name: "Casey Curator", title: null, role: "curator" as const, grantedBy: "own001", grantedAt: new Date("2026-05-02"), source: "manual" },
      { cwid: "edx001", name: "Ed Imported", title: null, role: "owner" as const, grantedBy: "ED-ETL", grantedAt: new Date("2026-05-03"), source: "ED:DA" },
    ];
    render(<UnitAccessCard {...base} access={edRows} />);
    expect(screen.queryByTestId("unit-access-remove-edx001")).toBeNull();
    const note = screen.getByTestId("unit-access-ed-locked-note-edx001");
    expect(note.textContent).toMatch(/Managed in Web Directory/);
    expect(note.getAttribute("title")).toMatch(/Only a Department Administrator/);
    expect(note.getAttribute("href")).toBe(
      `https://directory.weill.cornell.edu/orgunits/${base.entityId}/edit`,
    );
    // A manual row in the same table stays removable.
    expect(screen.getByTestId("unit-access-remove-cur001").hasAttribute("disabled")).toBe(false);
  });

  it("a center shows no cascade hint", () => {
    render(<UnitAccessCard {...base} entityType="center" entityId="man-x" access={[]} />);
    expect(screen.queryByText(/covers/i)).toBeNull();
  });

  // cores-as-org-units P3 — the "core" entityType reuses this card as-is.
  it("a core shows no cascade hint and grants against entityType 'core'", async () => {
    const fetchMock = stubOk();
    render(<UnitAccessCard {...base} entityType="core" entityId="2" access={[]} />);
    expect(screen.queryByText(/covers/i)).toBeNull();
    fireEvent.click(screen.getByTestId("grant-pick"));
    fireEvent.click(screen.getByTestId("unit-access-grant"));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(bodyOf(fetchMock.mock.calls[0])).toMatchObject({
      entityType: "core",
      entityId: "2",
      cwid: "new9",
      role: "curator",
      action: "grant",
    });
  });

  it("accepts a headingId override (for use as a sibling panel outside the attribute rail)", () => {
    render(<UnitAccessCard {...base} access={[]} headingId="core-access-heading" />);
    expect(screen.getByRole("heading", { name: "Access" }).id).toBe("core-access-heading");
  });

  it("grant POSTs action:grant with the picked cwid + default curator role", async () => {
    const fetchMock = stubOk();
    render(<UnitAccessCard {...base} access={[]} />);
    fireEvent.click(screen.getByTestId("grant-pick"));
    fireEvent.click(screen.getByTestId("unit-access-grant"));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(bodyOf(fetchMock.mock.calls[0])).toMatchObject({
      entityType: "department",
      entityId: "N1280",
      cwid: "new9",
      role: "curator",
      action: "grant",
    });
  });

  it("revoke confirms then POSTs action:revoke and drops the row", async () => {
    const fetchMock = stubOk();
    render(<UnitAccessCard {...base} access={rows} />);
    fireEvent.click(screen.getByTestId("unit-access-remove-cur001"));
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(bodyOf(fetchMock.mock.calls[0])).toMatchObject({ cwid: "cur001", action: "revoke" });
    await waitFor(() => expect(screen.queryByTestId("unit-access-row-cur001")).toBeNull());
  });

  it("shows the ED sentinel grantedBy 'ED-ETL' as 'Web Directory'", () => {
    const edRow = {
      cwid: "abc1234",
      name: "abc1234",
      title: null,
      role: "curator" as const,
      grantedBy: "ED-ETL",
      grantedAt: new Date("2026-07-08"),
      source: "ED:DivA",
    };
    render(<UnitAccessCard {...base} access={[edRow]} />);
    expect(screen.getByText("Web Directory")).toBeTruthy();
    expect(screen.queryByText("ED-ETL")).toBeNull();
  });

  it("returns null when access is null (defensive — rail shouldn't mount it)", () => {
    const { container } = render(<UnitAccessCard {...base} access={null} />);
    expect(container.querySelector('[data-slot="unit-access-card"]')).toBeNull();
  });

  // Edit Center / Edit Org Unit mockups (2026-09-25): compact rows.
  it("each row reads 'Granted by {who} · {Mon D, YYYY}'", () => {
    render(<UnitAccessCard {...base} access={rows} />);
    const row = screen.getByTestId("unit-access-row-cur001");
    // The granter is also a named grantee here, so their name shows, not the CWID.
    expect(row.textContent).toContain("Granted by Olivia Owner · May 2, 2026");
  });

  it("names a granter with no Scholar row from the directory, not the bare CWID", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({ ok: true, people: [{ cwid: "adm001", name: "Ada Admin", title: null }] }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    render(<UnitAccessCard {...base} access={[{ ...rows[1], grantedBy: "adm001" }]} />);
    await waitFor(() =>
      expect(screen.getByTestId("unit-access-row-cur001").textContent).toContain(
        "Granted by Ada Admin",
      ),
    );
  });

  it("'Granted by' shows the server-resolved granter name when present", () => {
    render(<UnitAccessCard {...base} access={[{ ...rows[1], grantedByName: "Olivia Owner" }]} />);
    const row = screen.getByTestId("unit-access-row-cur001");
    expect(row.textContent).toContain("Granted by Olivia Owner · May 2, 2026");
    expect(row.textContent).not.toContain("own001");
  });

  it("the grant row's segmented role control switches the posted role to owner", async () => {
    const fetchMock = stubOk();
    render(<UnitAccessCard {...base} access={rows} />);
    fireEvent.click(screen.getByTestId("grant-pick"));
    fireEvent.click(screen.getByTestId("grant-role-owner"));
    fireEvent.click(screen.getByTestId("unit-access-grant"));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(bodyOf(fetchMock.mock.calls[0])).toMatchObject({ role: "owner", action: "grant" });
  });
});
