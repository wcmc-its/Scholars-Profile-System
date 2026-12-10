/**
 * components/edit/request-a-change-dialog.tsx — the "Request a change" router
 * modal (#160 UI follow-up + Phase 2 server mailer). Verifies the item-as-heading
 * header, the per-issue action verb + description, the callout under the selected
 * row, the honest dead-end ("Got it", no request filed), switch-reset + discard
 * guard, the Phase-2 server POST (primary) with "Request sent.", and the
 * Phase-1 `mailto:` fallback (cc / structured body / CRLF injection guard)
 * exercised through a non-2xx response.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";

import { RequestAChangeDialog } from "@/components/edit/request-a-change-dialog";

function open(testId = "request-a-change-trigger") {
  fireEvent.click(screen.getByTestId(testId));
}
function pickIssue(id: string) {
  fireEvent.click(within(screen.getByTestId(`rac-issue-${id}`)).getByRole("radio"));
}
function detailBox() {
  return screen.getByLabelText("What should change, and to what? (optional)") as HTMLTextAreaElement;
}
/** Mock `global.fetch` for the route Submit; default = server send succeeds. */
function mockFetch(response: { ok: boolean; status?: number; body?: unknown }) {
  const fn = vi.fn().mockResolvedValue({
    ok: response.ok,
    status: response.status ?? 200,
    json: async () => {
      if (response.body === undefined) throw new SyntaxError("no body");
      return response.body;
    },
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

// jsdom can't navigate; replace `window.location` with a capturable stub so the
// `mailto:` fallback's `window.location.href = …` is observable, not an error.
let originalLocation: Location;
beforeEach(() => {
  originalLocation = window.location;
  Object.defineProperty(window, "location", {
    configurable: true,
    writable: true,
    value: { href: "" },
  });
});
afterEach(() => {
  Object.defineProperty(window, "location", {
    configurable: true,
    writable: true,
    value: originalLocation,
  });
  vi.unstubAllGlobals();
});

describe("RequestAChangeDialog", () => {
  it("opens a named dialog whose heading IS the item it was opened from", () => {
    render(
      <RequestAChangeDialog attribute="education" cwid="abc1001" scholarName="Jane Scholar" itemLabel="Ph.D., Stanford" />,
    );
    expect(screen.getByTestId("request-a-change-trigger")).toBeTruthy();
    open();
    expect(screen.getByRole("dialog", { name: /request a change/i })).toBeTruthy();
    expect(screen.getByText("Ph.D., Stanford")).toBeTruthy();
    // The generic question is REPLACED by the item, not stacked above it.
    expect(screen.queryByText("What needs to change?")).toBeNull();
  });

  it("honors a custom triggerTestId (read-only panels)", () => {
    render(
      <RequestAChangeDialog
        attribute="name-title"
        cwid="abc1001" scholarName="Jane Scholar"
        triggerTestId="request-a-change-toggle"
      />,
    );
    expect(screen.getByTestId("request-a-change-toggle")).toBeTruthy();
  });

  it("shows the action verb + the description on every row before selection", () => {
    render(<RequestAChangeDialog attribute="publications" cwid="abc1001" scholarName="Jane Scholar" />);
    open();
    const row = within(screen.getByTestId("rac-issue-publication-missing-pubmed"));
    expect(row.getByText(/Add by PMID/)).toBeTruthy();
    // The one-liner renders unselected — the scholar picks without expanding each.
    expect(row.getByText("Add it with its PMID and it appears within a day.")).toBeTruthy();
  });

  it("pre-selects initialIssueId on open (per-row 'Not mine?' lands on the not-mine route)", () => {
    render(
      <RequestAChangeDialog
        attribute="publications"
        cwid="abc1001" scholarName="Jane Scholar"
        itemLabel="My Paper"
        initialIssueId="publication-not-mine"
        triggerTestId="pub-not-mine"
      />,
    );
    open("pub-not-mine");
    // The not-mine issue is already selected: its self-service callout + verb
    // ("Flag as not mine") render without the scholar having to pick anything.
    const radio = within(screen.getByTestId("rac-issue-publication-not-mine")).getByRole("radio");
    expect((radio as HTMLInputElement).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByTestId("request-a-change-open").textContent).toContain("Flag as not mine");
  });

  it("renders a custom trigger via the render-prop when provided", () => {
    render(
      <RequestAChangeDialog
        attribute="publications"
        cwid="abc1001" scholarName="Jane Scholar"
        trigger={(openDialog) => (
          <button type="button" data-testid="custom-trigger" onClick={openDialog}>
            Not mine?
          </button>
        )}
      />,
    );
    // The default outline trigger is replaced by the custom one.
    expect(screen.queryByTestId("request-a-change-trigger")).toBeNull();
    const custom = screen.getByTestId("custom-trigger");
    expect(custom.textContent).toBe("Not mine?");
    fireEvent.click(custom);
    expect(screen.getByRole("dialog", { name: /request a change/i })).toBeTruthy();
  });

  it("self-service → verb-named tool link + callout instruction (ORCID resolves {cwid})", () => {
    render(<RequestAChangeDialog attribute="name-title" cwid="abc1001" scholarName="Jane Scholar" />);
    open();
    pickIssue("orcid-wrong");
    const link = screen.getByTestId("request-a-change-open");
    expect(link.textContent).toContain("Open Identifiers & Profiles");
    expect(link.getAttribute("href")).toBe("/edit/scholar/abc1001?attr=identifiers-profiles");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(screen.queryByLabelText("Add any detail (optional)")).toBeNull();
  });

  it("route → verb-named Submit button + the PubMed source caveat", () => {
    render(<RequestAChangeDialog attribute="publications" cwid="abc1001" scholarName="Jane Scholar" itemLabel="My Paper" />);
    open();
    pickIssue("publication-metadata-wrong");
    expect(screen.getByText(/authoritative record at NLM/i)).toBeTruthy(); // PubMed-source caveat
    const submit = screen.getByTestId("request-a-change-submit");
    expect(submit.tagName).toBe("BUTTON"); // Phase 2: a POST trigger, not an <a href=mailto>
    expect(submit.textContent).toContain("Report correction");
  });

  it("route Submit POSTs to the server mailer and confirms 'Request sent.'", async () => {
    const fetchMock = mockFetch({ ok: true });
    render(<RequestAChangeDialog attribute="funding" cwid="abc1001" scholarName="Jane Scholar" itemLabel="R01 Test Grant" />);
    open();
    pickIssue("funding-wrong");
    fireEvent.change(detailBox(), { target: { value: "Sponsor is wrong." } });
    fireEvent.click(screen.getByTestId("request-a-change-submit"));

    expect(await screen.findByText("Request sent.")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/edit/request-change",
      expect.objectContaining({ method: "POST" }),
    );
    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(body).toMatchObject({
      attribute: "funding",
      issueId: "funding-wrong",
      itemId: "R01 Test Grant",
      targetCwid: "abc1001",
      detail: "Sponsor is wrong.",
    });
    // Server path must NOT touch the mailto: fallback.
    expect(window.location.href).toBe("");
    // Receipt opt-out defaults to "send a copy".
    expect(body.noReceipt).toBe(false);
  });

  it("shows the ServiceNow number when the request was filed as a ticket (#520)", async () => {
    mockFetch({ ok: true, body: { ok: true, sent: true, ritm: "RITM0000002" } });
    render(<RequestAChangeDialog attribute="name-title" cwid="abc1001" scholarName="Jane Scholar" />);
    open();
    pickIssue("title-wrong");
    fireEvent.click(screen.getByTestId("request-a-change-submit"));
    expect(await screen.findByText("RITM0000002")).toBeTruthy();
    expect(screen.getByText(/ITS will email you this request number/)).toBeTruthy();
    expect(window.location.href).toBe("");
  });

  it("an ITS Support route says myHelpdesk and offers no email copy (#520)", () => {
    render(<RequestAChangeDialog attribute="name-title" cwid="abc1001" scholarName="Jane Scholar" />);
    open();
    pickIssue("title-wrong");
    expect(screen.getByTestId("request-a-change-submit").textContent).toContain("Send to myHelpdesk");
    expect(screen.getByText(/This goes to myHelpdesk/)).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: /email me a copy/i })).toBeNull();
  });

  it("links the ServiceNow number when the response carries its URL", async () => {
    const url = "https://x.service-now.com/myhelpdesk?id=ticket";
    mockFetch({ ok: true, body: { ok: true, sent: true, ritm: "RITM0000002", ritmUrl: url } });
    render(<RequestAChangeDialog attribute="name-title" cwid="abc1001" scholarName="Jane Scholar" />);
    open();
    pickIssue("title-wrong");
    fireEvent.click(screen.getByTestId("request-a-change-submit"));
    const link = await screen.findByRole("link", { name: "RITM0000002" });
    expect(link.getAttribute("href")).toBe(url);
  });

  it("unchecking the receipt sets noReceipt=true in the POST body", async () => {
    const fetchMock = mockFetch({ ok: true });
    render(<RequestAChangeDialog attribute="education" cwid="abc1001" scholarName="Jane Scholar" itemLabel="Ph.D." />);
    open();
    pickIssue("education-wrong");
    const receipt = screen.getByRole("checkbox", { name: /email me a copy of this request/i });
    expect(receipt.getAttribute("data-state")).toBe("checked"); // opt-OUT, so it starts on
    fireEvent.click(receipt);
    fireEvent.click(screen.getByTestId("request-a-change-submit"));

    expect(await screen.findByText("Request sent.")).toBeTruthy();
    expect(JSON.parse(fetchMock.mock.calls[0][1].body as string).noReceipt).toBe(true);
  });

  it("falls back to the mailto: client on a non-2xx (no regression while the mailer is dark)", async () => {
    mockFetch({ ok: false, status: 500 });
    render(<RequestAChangeDialog attribute="education" cwid="abc1001" scholarName="Jane Scholar" itemLabel="Ph.D." />);
    open();
    pickIssue("education-wrong");
    fireEvent.click(screen.getByTestId("request-a-change-submit"));

    expect(await screen.findByText(/finish in your email app/i)).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain("facultyaffairs@med.cornell.edu");
    expect(window.location.href.startsWith("mailto:facultyaffairs@med.cornell.edu")).toBe(true);
  });

  it("the fallback mailto carries cc + item label (funding → OSRA)", async () => {
    mockFetch({ ok: false, status: 500 });
    render(<RequestAChangeDialog attribute="funding" cwid="abc1001" scholarName="Jane Scholar" itemLabel="R01 Test Grant" />);
    open();
    pickIssue("funding-wrong");
    fireEvent.click(screen.getByTestId("request-a-change-submit"));
    await screen.findByRole("status");

    expect(window.location.href).toContain("cc=scholars%40weill.cornell.edu");
    expect(decodeURIComponent(window.location.href)).toContain("Item: R01 Test Grant");
  });

  it("a marked-up publication title reaches every plain-text sink as plain text", async () => {
    mockFetch({ ok: false, status: 500 });
    render(
      <RequestAChangeDialog
        attribute="publications"
        cwid="abc1001"
        scholarName="Jane Scholar"
        itemLabel="Role of <i>BRCA1</i> in patients aged &lt;18"
        initialIssueId="publication-not-mine"
        triggerTestId="pub-not-mine"
      />,
    );
    open("pub-not-mine");
    const dialog = screen.getByRole("dialog");
    expect(dialog.querySelector(".sr-only")?.textContent).toContain(
      "Role of BRCA1 in patients aged <18",
    );
    const heading = dialog.querySelector("[title]");
    expect(heading?.getAttribute("title")).toBe("Role of BRCA1 in patients aged <18");
    expect(heading?.innerHTML).toContain("<i>BRCA1</i>");
  });

  it("the fallback mailto names the scholar + links back to their profile (#2480)", async () => {
    mockFetch({ ok: false, status: 500 });
    render(
      <RequestAChangeDialog
        attribute="education"
        cwid="abc1001"
        scholarName="Jane Scholar"
        itemLabel="Ph.D."
      />,
    );
    open();
    pickIssue("education-wrong");
    fireEvent.click(screen.getByTestId("request-a-change-submit"));
    await screen.findByRole("status");

    const decoded = decodeURIComponent(window.location.href);
    expect(decoded).toContain("Scholar: Jane Scholar (abc1001)");
    expect(decoded).toContain(
      "Profile: https://scholars.weill.cornell.edu/edit/scholar/abc1001?attr=education",
    );
  });

  it("honest dead-end: non-PubMed explains auto-pickup and offers only 'Got it'", () => {
    render(<RequestAChangeDialog attribute="publications" cwid="abc1001" scholarName="Jane Scholar" />);
    open();
    pickIssue("publication-missing-nonpubmed");
    expect(screen.getByText(/picks it up automatically/i)).toBeTruthy();
    expect(screen.queryByTestId("request-a-change-submit")).toBeNull();
    expect(screen.queryByTestId("request-a-change-open")).toBeNull();
    expect(screen.getByTestId("request-a-change-ack").textContent).toContain("Got it");
  });

  it("explain with a fallback reveals a route box (funding NCE window)", () => {
    render(<RequestAChangeDialog attribute="funding" cwid="abc1001" scholarName="Jane Scholar" />);
    open();
    pickIssue("funding-active-expired");
    expect(screen.getByText(/grace/i)).toBeTruthy();
    expect(screen.getByTestId("request-a-change-ack")).toBeTruthy();
    fireEvent.click(screen.getByText("Still wrong? Email us"));
    expect(screen.getByTestId("request-a-change-submit")).toBeTruthy();
    expect(screen.queryByTestId("request-a-change-ack")).toBeNull();
  });

  it("discards typed detail when the issue is switched (edge 2)", () => {
    render(<RequestAChangeDialog attribute="funding" cwid="abc1001" scholarName="Jane Scholar" />);
    open();
    pickIssue("funding-wrong");
    fireEvent.change(detailBox(), { target: { value: "typed text" } });
    pickIssue("funding-missing");
    expect(detailBox().value).toBe("");
  });

  it("Cancel with unsaved text triggers the discard guard (edge 3)", () => {
    render(<RequestAChangeDialog attribute="funding" cwid="abc1001" scholarName="Jane Scholar" />);
    open();
    pickIssue("funding-wrong");
    fireEvent.change(detailBox(), { target: { value: "unsaved" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByText("Discard your request?")).toBeTruthy();
  });

  it("strips CRLF from detail in the fallback mailto (edge 9 — injection guard)", async () => {
    mockFetch({ ok: false, status: 500 });
    render(<RequestAChangeDialog attribute="education" cwid="abc1001" scholarName="Jane Scholar" itemLabel="Ph.D." />);
    open();
    pickIssue("education-wrong");
    fireEvent.change(detailBox(), { target: { value: "line1\r\nBcc: evil@example.com" } });
    fireEvent.click(screen.getByTestId("request-a-change-submit"));
    await screen.findByRole("status");

    expect(window.location.href).not.toContain("%0A%0ABcc");
    expect(decodeURIComponent(window.location.href)).toContain("line1 Bcc: evil@example.com");
  });
});
