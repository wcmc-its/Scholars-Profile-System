/**
 * The "Identifiers & Profiles" `/edit` rail item and its ORCID card.
 *
 * ORCID lived as a read-only row on Name & Title with a hand-off to ReCiter's
 * Manage Profile page, which only works on the campus network. It is now its own
 * owned tab where the scholar confirms the inferred iD or enters one; Name & Title
 * keeps a pointer. Ungated, like Honors: a scholar with nothing on file needs the
 * tab in order to add it.
 */
import { describe, expect, it, vi, beforeEach } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { visibleAttrKeys } from "@/components/edit/edit-page";
import { OrcidCard } from "@/components/edit/orcid-card";
import { ProfileLinksCard } from "@/components/edit/profile-links-card";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh, push: vi.fn(), replace: vi.fn() }),
}));

describe("visibleAttrKeys — Identifiers & Profiles rail item", () => {
  const ON = [
    false,
    false,
    false,
    false,
    false,
    false,
    false,
    false,
    false,
    false,
    false,
    true,
  ] as const;
  it("with the flag on: its own rail key, right after Honors, on every writing surface", () => {
    for (const mode of ["self", "superuser", "comms_steward", "proxy", "unit-admin"] as const) {
      const keys = visibleAttrKeys(mode, ...ON);
      expect(keys.indexOf("identifiers-profiles")).toBe(keys.indexOf("honors") + 1);
    }
  });

  it("with the flag off (the default): absent — the tab, its write, and the suggestion share one kill switch", () => {
    expect(visibleAttrKeys("self", false)).not.toContain("identifiers-profiles");
    expect(visibleAttrKeys("superuser", false)).not.toContain("identifiers-profiles");
  });

  it("is not gated on a has-rows precondition: a scholar with nothing on file needs the tab to add it", () => {
    expect(visibleAttrKeys("self", ...ON)).toContain("identifiers-profiles");
  });
});

describe("OrcidCard", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    refresh.mockReset();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  it("on file → the iD linked to orcid.org; Change reveals the input", () => {
    render(
      <OrcidCard
        cwid="abc1234"
        mode="self"
        scholarName="Ada"
        onFile="0000-0002-1825-0097"
        suggested={null}
      />,
    );
    const onFile = screen.getByTestId("orcid-on-file");
    expect(onFile.querySelector("a")?.getAttribute("href")).toBe(
      "https://orcid.org/0000-0002-1825-0097",
    );
    expect(screen.getByTestId("orcid-on-file-status").textContent).toBe("On file");
    expect(screen.queryByTestId("orcid-form")).toBeNull();
    fireEvent.click(screen.getByTestId("orcid-change"));
    expect(screen.getByTestId("orcid-form")).toBeTruthy();
  });

  it("suggested → 'Confirm this iD' POSTs the suggested iD with confirmedSuggestion; the pill flips to Confirmed", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, orcid: "0000-0002-1825-0097" }),
    });
    render(
      <OrcidCard
        cwid="abc1234"
        mode="self"
        scholarName="Ada"
        onFile={null}
        suggested={{
          orcid: "0000-0002-1825-0097",
          accepted: 1,
          evidence: [
            { source: "rpm_inferred", accepted: 1, rejected: 0 },
            { source: "orcid_email", accepted: 0, rejected: 0 },
          ],
        }}
      />,
    );
    expect(screen.getByTestId("orcid-suggested-status").textContent).toBe(
      "Suggested",
    );
    const why = screen.getByTestId("orcid-suggested-evidence");
    expect(why.querySelectorAll("li")).toHaveLength(2);
    expect(why.textContent).toContain("Matched on 1 of your accepted publications in ReCiter");
    expect(why.textContent).toContain("The ORCID registry record lists your WCM email");
    fireEvent.click(screen.getByTestId("orcid-confirm"));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/edit/orcid");
    expect(JSON.parse(init.body as string)).toEqual({
      cwid: "abc1234",
      orcid: "0000-0002-1825-0097",
      confirmedSuggestion: true,
    });
    // The card shows the saved iD without waiting for the refresh, and the
    // evidence it was confirmed on stays under it.
    expect(screen.getByTestId("orcid-on-file").textContent).toContain("0000-0002-1825-0097");
    expect(screen.getByTestId("orcid-on-file-status").textContent).toBe("Confirmed");
    const lines = [...screen.getByTestId("orcid-on-file-evidence").querySelectorAll("li")].map(
      (li) => li.textContent,
    );
    expect(lines[0]).toBe("Confirmed by you");
    expect(lines).toHaveLength(3);
  });

  it("on file → the evidence persists under the iD; Remove POSTs orcid: null and the card empties", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, orcid: null }),
    });
    render(
      <OrcidCard
        cwid="abc1234"
        mode="self"
        scholarName="Ada"
        onFile="0000-0002-1825-0097"
        onFileEvidence={[
          { source: "rpm_admin", accepted: 0, rejected: 0 },
          { source: "rpm_inferred", accepted: 12, rejected: 0 },
        ]}
        suggested={null}
      />,
    );
    const why = screen.getByTestId("orcid-on-file-evidence");
    expect(why.textContent).toContain("Entered in ReCiter Publication Manager");
    expect(why.textContent).toContain("Matched on 12 of your accepted publications in ReCiter");
    fireEvent.click(screen.getByTestId("orcid-remove"));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({
      cwid: "abc1234",
      orcid: null,
      confirmedSuggestion: false,
    });
    expect(screen.queryByTestId("orcid-on-file")).toBeNull();
    expect(screen.getByTestId("orcid-form")).toBeTruthy();
  });

  it("on file + a DIFFERENT strong inference → both rows, each labelled; 'Replace with the suggested iD' swaps, 'Keep the iD on file' confirms it and dismisses the suggestion; 'Remove both' dismisses both", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, orcid: "0000-0002-9930-2193" }),
    });
    render(
      <OrcidCard
        cwid="abc1234"
        mode="self"
        scholarName="Ada"
        onFile="0000-0002-1825-0097"
        suggested={{
          orcid: "0000-0002-9930-2193",
          accepted: 4,
          evidence: [{ source: "rpm_inferred", accepted: 4, rejected: 0 }],
        }}
      />,
    );
    expect(screen.queryByTestId("orcid-suggested")).toBeNull();
    expect(screen.getByTestId("orcid-on-file").textContent).toContain("0000-0002-1825-0097");
    expect(screen.getByTestId("orcid-on-file-status").textContent).toBe("On file");
    const also = screen.getByTestId("orcid-also-suggested");
    expect(also.textContent).toContain("0000-0002-9930-2193");
    expect(screen.getByTestId("orcid-also-suggested-status").textContent).toBe(
      "Suggested",
    );
    expect(screen.getByTestId("orcid-remove").textContent).toBe("Remove both");
    // Keep → confirms the on-file iD and records the suggestion as dismissed (it
    // must not come back on the next load); the competing row goes, plain
    // Change / Remove return.
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, orcid: "0000-0002-1825-0097" }),
    });
    fireEvent.click(screen.getByTestId("orcid-keep-on-file"));
    await waitFor(() => expect(screen.queryByTestId("orcid-also-suggested")).toBeNull());
    expect(JSON.parse((fetchMock.mock.calls[0] as [string, RequestInit])[1].body as string)).toEqual({
      cwid: "abc1234",
      orcid: "0000-0002-1825-0097",
      confirmedSuggestion: false,
      dismiss: ["0000-0002-9930-2193"],
    });
    expect(screen.getByTestId("orcid-change")).toBeTruthy();
    cleanup();
    fetchMock.mockClear();
    // Remove both → orcid: null plus the suggestion in `dismiss`.
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, orcid: null }),
    });
    render(
      <OrcidCard
        cwid="abc1234"
        mode="self"
        scholarName="Ada"
        onFile="0000-0002-1825-0097"
        suggested={{
          orcid: "0000-0002-9930-2193",
          accepted: 4,
          evidence: [{ source: "rpm_inferred", accepted: 4, rejected: 0 }],
        }}
      />,
    );
    fireEvent.click(screen.getByTestId("orcid-remove"));
    await waitFor(() => expect(screen.queryByTestId("orcid-on-file")).toBeNull());
    expect(JSON.parse((fetchMock.mock.calls[0] as [string, RequestInit])[1].body as string)).toEqual({
      cwid: "abc1234",
      orcid: null,
      confirmedSuggestion: false,
      dismiss: ["0000-0002-9930-2193"],
    });
    expect(screen.queryByTestId("orcid-suggested")).toBeNull();
    cleanup();
    fetchMock.mockClear();
    render(
      <OrcidCard
        cwid="abc1234"
        mode="self"
        scholarName="Ada"
        onFile="0000-0002-1825-0097"
        suggested={{
          orcid: "0000-0002-9930-2193",
          accepted: 4,
          evidence: [{ source: "rpm_inferred", accepted: 4, rejected: 0 }],
        }}
      />,
    );
    fireEvent.click(screen.getByTestId("orcid-use-suggested"));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({
      cwid: "abc1234",
      orcid: "0000-0002-9930-2193",
      confirmedSuggestion: true,
    });
    expect(screen.getByTestId("orcid-on-file").textContent).toContain("0000-0002-9930-2193");
    expect(screen.queryByTestId("orcid-also-suggested")).toBeNull();
  });

  it("superuser voice names the scholar by first name — second person is the editor", () => {
    render(
      <OrcidCard
        cwid="xyz9876"
        mode="superuser"
        scholarName="Grace Hopper"
        onFile={null}
        suggested={{
          orcid: "0000-0002-1694-233X",
          accepted: 91,
          evidence: [{ source: "rpm_inferred", accepted: 91, rejected: 2 }],
        }}
      />,
    );
    const sug = screen.getByTestId("orcid-suggested");
    expect(sug.textContent).toContain(
      "Matched on 91 of Grace's accepted publications in ReCiter, and on 2 Grace rejected",
    );
    expect(screen.getByText(/makes Grace's publication matching/)).toBeTruthy();
    expect(screen.getByTestId("orcid-confirm").textContent).toBe("Confirm this iD");
  });

  it("none → the input; a bad check digit is refused client-side without a request", async () => {
    render(
      <OrcidCard cwid="abc1234" mode="self" scholarName="Ada" onFile={null} suggested={null} />,
    );
    const input = screen.getByLabelText("ORCID iD");
    fireEvent.change(input, { target: { value: "0000-0002-1825-0098" } });
    fireEvent.click(screen.getByTestId("orcid-save"));
    expect(await screen.findByTestId("orcid-error")).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("none → a typed URL form is normalized and POSTed; a failed write is shown and nothing is marked saved", async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => ({ ok: false, error: "write_failed" }),
    });
    render(
      <OrcidCard cwid="abc1234" mode="self" scholarName="Ada" onFile={null} suggested={null} />,
    );
    fireEvent.change(screen.getByLabelText("ORCID iD"), {
      target: { value: "https://orcid.org/0000000218250097" },
    });
    fireEvent.click(screen.getByTestId("orcid-save"));
    expect(await screen.findByTestId("orcid-error")).toBeTruthy();
    expect(screen.getByTestId("orcid-error").textContent).toContain("Couldn't save the ORCID iD");
    expect(
      JSON.parse((fetchMock.mock.calls[0] as [string, RequestInit])[1].body as string).orcid,
    ).toBe("0000-0002-1825-0097");
    expect(screen.queryByTestId("orcid-on-file")).toBeNull();
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe("OrcidCard — Connect your ORCID iD (#3115)", () => {
  const ID = "0000-0002-1825-0097";
  const base = { cwid: "self01", mode: "self" as const, scholarName: "Pat Example", suggested: null };

  it("connect on, nothing on file: the ORCID sign-in link replaces the typed input", () => {
    render(<OrcidCard {...base} onFile={null} connectEnabled />);
    expect(screen.getByTestId("orcid-connect").getAttribute("href")).toBe("/api/edit/orcid/connect");
    expect(screen.queryByTestId("orcid-form")).toBeNull();
    cleanup();
  });

  it("connect on, an unauthenticated iD on file: no Change (typing), but connect is offered", () => {
    render(<OrcidCard {...base} onFile={ID} connectEnabled />);
    expect(screen.queryByTestId("orcid-change")).toBeNull();
    expect(screen.getByTestId("orcid-connect").textContent).toContain("Sign in to ORCID to verify");
    cleanup();
  });

  it("the on-file iD names who confirmed it (ADR-016 D2); unknown origin stays 'On file'", () => {
    render(<OrcidCard {...base} onFile={ID} confirmMethod="rpm_admin" />);
    expect(screen.getByTestId("orcid-on-file-status").textContent).toContain("Confirmed");
    expect(screen.getByTestId("orcid-on-file-evidence").textContent).toContain(
      "Added by a Publication Manager admin",
    );
    cleanup();
    render(<OrcidCard {...base} onFile={ID} confirmMethod="unit_admin" />);
    expect(screen.getByTestId("orcid-on-file-status").textContent).toContain("Confirmed");
    expect(screen.getByTestId("orcid-on-file-evidence").textContent).toContain(
      "Confirmed by a unit administrator",
    );
    cleanup();
    render(<OrcidCard {...base} onFile={ID} confirmMethod={null} />);
    expect(screen.getByTestId("orcid-on-file-status").textContent).toContain("On file");
    cleanup();
  });

  it("links to the evidence only when the page gave a link and an iD is on file", () => {
    const href = "/edit/orcid-queue?tab=onfile&open=abc1234";
    render(<OrcidCard {...base} onFile={ID} evidenceHref={href} />);
    expect(screen.getByTestId("orcid-evidence-link").getAttribute("href")).toBe(href);
    cleanup();
    render(<OrcidCard {...base} onFile={ID} />);
    expect(screen.queryByTestId("orcid-evidence-link")).toBeNull();
    cleanup();
    render(<OrcidCard {...base} onFile={null} evidenceHref={href} />);
    expect(screen.queryByTestId("orcid-evidence-link")).toBeNull();
  });

  it("a suggested iD, scholar's own view: sign-in leads; one-click confirm and Not me sit below it", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true, orcid: null }) });
    vi.stubGlobal("fetch", fetchMock);
    render(
      <OrcidCard
        {...base}
        onFile={null}
        connectEnabled
        suggested={{ orcid: ID, accepted: 5, evidence: [{ source: "rpm_inferred", accepted: 5, rejected: 0 }] }}
      />,
    );
    const connect = screen.getByTestId("orcid-connect");
    expect(connect.textContent).toContain("Sign in to ORCID to confirm");
    expect(connect.className).toContain("bg-apollo-maroon");
    const confirm = screen.getByTestId("orcid-confirm");
    expect(confirm.textContent).toBe("Yes, this is my iD");
    expect(connect.parentElement?.contains(confirm)).toBe(false);
    expect(screen.queryByTestId("orcid-form")).toBeNull();
    fireEvent.click(screen.getByTestId("orcid-not-me"));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const body = JSON.parse((fetchMock.mock.calls[0] as [string, RequestInit])[1].body as string);
    expect(body).toMatchObject({ orcid: null, confirmedSuggestion: false, dismiss: [ID] });
    cleanup();
  });

  it("an authenticated iD shows the Authenticated pill and no connect link", () => {
    render(<OrcidCard {...base} onFile={ID} authenticated connectEnabled />);
    expect(screen.getByTestId("orcid-on-file-status").textContent).toContain("Authenticated");
    expect(screen.queryByTestId("orcid-connect")).toBeNull();
    cleanup();
  });

  it("ORCID display guidelines: green iD icon only when authenticated, the unauthenticated icon otherwise", () => {
    render(<OrcidCard {...base} onFile={ID} authenticated connectEnabled />);
    expect(screen.getByTestId("orcid-on-file").querySelector("img")).toBeNull();
    expect(screen.getByTestId("orcid-on-file").querySelector("svg path[fill='#A6CE39']")).not.toBeNull();
    cleanup();
    render(<OrcidCard {...base} onFile={ID} connectEnabled />);
    expect(screen.getByTestId("orcid-on-file").querySelector("img")).not.toBeNull();
    cleanup();
  });

  it("ADR-016 D3: 'Show on your public profile' only for an authenticated iD, and it writes showOrcid", async () => {
    render(<OrcidCard {...base} onFile={ID} connectEnabled />);
    expect(screen.queryByTestId("orcid-show-on-profile")).toBeNull();
    cleanup();
    const f = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal("fetch", f);
    render(<OrcidCard {...base} onFile={ID} authenticated connectEnabled />);
    const box = screen.getByTestId("orcid-show-on-profile");
    expect(box.textContent).toContain("Show on your public profile");
    fireEvent.click(box.querySelector("button")!);
    await waitFor(() => expect(f).toHaveBeenCalled());
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/edit/field");
    expect(JSON.parse(String(init.body))).toMatchObject({ fieldName: "showOrcid", value: "true" });
    vi.unstubAllGlobals();
    cleanup();
  });

  it("the callback's ?orcid= outcome is shown once", () => {
    window.history.replaceState(null, "", "/edit?attr=identifiers-profiles&orcid=denied");
    render(<OrcidCard {...base} onFile={null} connectEnabled />);
    expect(screen.getByTestId("orcid-connect-outcome").textContent).toContain("didn't grant access");
    window.history.replaceState(null, "", "/");
    cleanup();
  });
});

describe("ProfileLinksCard", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    refresh.mockReset();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  it("fields show handles (stored URLs reduced), a pasted URL reduces on blur, Save is inert until a field differs and sends each handle with its prefix back on", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        value: JSON.stringify({
          linkedin: "https://www.linkedin.com/in/oelemento",
          x: "https://x.com/ada",
        }),
      }),
    });
    render(
      <ProfileLinksCard
        cwid="abc1234"
        mode="self"
        scholarName="Ada"
        initial={{ linkedin: "https://www.linkedin.com/in/oelemento" }}
        subsection
      />,
    );
    // Host prefix beside the label; the stored canonical URL shows as its handle.
    expect(screen.getByText("linkedin.com/in/")).toBeTruthy();
    const linkedin = screen.getByTestId("profile-link-linkedin") as HTMLInputElement;
    expect(linkedin.getAttribute("placeholder")).toBe("handle");
    expect(linkedin.value).toBe("oelemento");
    const save = screen.getByTestId("profile-links-save") as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    expect(screen.getByTestId("profile-links-hint").textContent).toBe("No changes yet");
    // A pasted full URL into the X field reduces to the handle on blur.
    const x = screen.getByTestId("profile-link-x") as HTMLInputElement;
    fireEvent.change(x, { target: { value: "https://twitter.com/ada?s=21" } });
    expect(save.disabled).toBe(false);
    expect(screen.getByTestId("profile-links-hint").textContent).toBe("Unsaved changes");
    fireEvent.blur(x);
    expect(x.value).toBe("ada");
    // Re-pasting the stored value is not a change.
    fireEvent.change(linkedin, { target: { value: "linkedin.com/in/oelemento/" } });
    fireEvent.blur(linkedin);
    expect(linkedin.value).toBe("oelemento");
    fireEvent.click(save);
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string).value).toEqual({
      linkedin: "linkedin.com/in/oelemento",
      x: "x.com/ada",
      bluesky: "",
      googleScholar: "",
      researchGate: "",
    });
    expect(x.value).toBe("ada");
    expect(screen.getByTestId("profile-links-hint").textContent).toBe("Saved just now");
    expect(save.disabled).toBe(true);
  });
});
