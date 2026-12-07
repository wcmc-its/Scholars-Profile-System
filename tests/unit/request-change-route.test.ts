/**
 * POST /api/edit/request-change — the server mailer endpoint (#160 Phase 2).
 * Mirrors the edit-suppress-route mocking. Verifies the dormant 500, server-side
 * recipient resolution, the non-routable + authz gates, send-first ordering, the
 * best-effort audit that never rolls back a sent email (#493 grant gap), and the
 * per-cwid rate limit (SPEC § 5 abuse controls). The rate-limit *mechanism* is
 * unit-tested in edit-rate-limit.test.ts; here it is mocked to assert the route's
 * gate, superuser exemption, dormant-no-quota ordering, and 429 logging.
 */
import { describe, expect, it, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const {
  mockGetEditSession,
  mockIsMailerConfigured,
  mockSendMail,
  mockAppendAuditRow,
  mockTransaction,
  mockScholarFindUnique,
  mockRecordAttempt,
  mockResolvePersonNames,
  mockServiceNowConfig,
  mockCreateTicket,
  viewAs,
} = vi.hoisted(() => ({
  /** Set to run a test as that superuser viewing as the mocked session. */
  viewAs: { realCwid: null as string | null },
  mockServiceNowConfig: vi.fn(),
  mockCreateTicket: vi.fn(),
  mockResolvePersonNames: vi.fn(),
  mockGetEditSession: vi.fn(),
  mockIsMailerConfigured: vi.fn(),
  mockSendMail: vi.fn(),
  mockAppendAuditRow: vi.fn(),
  mockTransaction: vi.fn(),
  mockScholarFindUnique: vi.fn(),
  mockRecordAttempt: vi.fn(),
}));

vi.mock("@/lib/auth/superuser", () => ({
  getEditSession: mockGetEditSession,
  isSuperuser: async () => true, // the View-as initiator
}));
// `readEditRequest` resolves identity through the #637 effective-identity seam.
// `mockGetEditSession` stays the single per-test knob: the effective EditSession
// is whatever it returns, the REAL session mirrors its cwid (non-impersonating,
// so real == effective and `impersonationActive` is false → `impersonatedCwid`
// stays null and `actor_cwid` is this cwid).
vi.mock("@/lib/auth/effective-identity", () => ({
  getEffectiveEditSession: mockGetEditSession,
  impersonationActive: () => viewAs.realCwid !== null,
}));
vi.mock("@/lib/auth/session-server", () => ({
  getSession: vi.fn(async () => {
    const s = await mockGetEditSession();
    if (!s) return null;
    return viewAs.realCwid
      ? { cwid: viewAs.realCwid, iat: 0, exp: 0, impersonating: { targetCwid: s.cwid } }
      : { cwid: s.cwid, iat: 0, exp: 0 };
  }),
}));
vi.mock("@/lib/edit/mailer", () => ({
  isMailerConfigured: mockIsMailerConfigured,
  sendMail: mockSendMail,
}));
vi.mock("@/lib/edit/audit", () => ({ appendAuditRow: mockAppendAuditRow }));
vi.mock("@/lib/edit/rate-limit", () => ({ recordRequestChangeAttempt: mockRecordAttempt }));
vi.mock("@/lib/edit/person-names", () => ({ resolvePersonNames: mockResolvePersonNames }));
vi.mock("@/lib/db", () => ({
  db: {
    write: { $transaction: mockTransaction },
    read: { scholar: { findUnique: mockScholarFindUnique } },
  },
}));

vi.mock("@/lib/edit/servicenow", () => ({
  serviceNowConfig: mockServiceNowConfig,
  createScholarProfileRequest: mockCreateTicket,
}));

// The receipt runs after the response; collect it so POST below can await it.
const deferred: Promise<void>[] = [];
vi.mock("@/lib/edit/after-response", () => ({
  runAfterResponse: (task: () => Promise<void>) => void deferred.push(task()),
}));

import { POST as routePOST } from "@/app/api/edit/request-change/route";

async function POST(request: NextRequest) {
  const res = await routePOST(request);
  await Promise.all(deferred.splice(0));
  return res;
}

const SELF = { cwid: "self01", isSuperuser: false };
const ADMIN = { cwid: "adm001", isSuperuser: true };

function post(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/edit/request-change", {
    method: "POST",
    headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  viewAs.realCwid = null;
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  mockGetEditSession.mockResolvedValue(SELF);
  mockIsMailerConfigured.mockReturnValue(true);
  mockServiceNowConfig.mockReturnValue(null); // flag off by default
  mockCreateTicket.mockResolvedValue({
    request: "REQ0000001",
    ritm: "RITM0000002",
    ritmUrl: "https://x.service-now.com/r",
  });
  mockSendMail.mockResolvedValue({ messageId: "msg-1" });
  mockResolvePersonNames.mockResolvedValue(new Map());
  mockAppendAuditRow.mockResolvedValue(undefined);
  // Within the limit by default; the rate-limit tests below opt into a block.
  mockRecordAttempt.mockResolvedValue({ allowed: true, count: 1, limit: 20 });
  mockTransaction.mockImplementation(async (cb: (tx: { $executeRaw: () => void }) => unknown) =>
    cb({ $executeRaw: vi.fn() }),
  );
  // Default: the actor has no resolvable email, so no courtesy receipt is sent
  // and `sendMail` is called once (the office). Receipt tests opt this in.
  mockScholarFindUnique.mockResolvedValue({ email: null });
});

describe("POST /api/edit/request-change", () => {
  it("500 send_disabled when the mailer is dark (client falls back to mailto)", async () => {
    mockIsMailerConfigured.mockReturnValue(false);
    const res = await POST(post({ attribute: "education", issueId: "education-wrong" }));
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ error: "send_disabled" });
    expect(mockSendMail).not.toHaveBeenCalled();
    // The 500 gate precedes the limiter, so a dormant endpoint consumes no quota.
    expect(mockRecordAttempt).not.toHaveBeenCalled();
  });

  it("sends to the resolved office, structured body, returns sent:true", async () => {
    const res = await POST(
      post({
        attribute: "education",
        issueId: "education-wrong",
        itemId: "Ph.D., Stanford",
        detail: "Year is wrong",
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, sent: true });
    expect(mockSendMail).toHaveBeenCalledTimes(1);
    const arg = mockSendMail.mock.calls[0][0];
    expect(arg.to).toBe("facultyaffairs@med.cornell.edu");
    expect(arg.subject).toBe("Scholars profile correction: Education");
    expect(arg.text).toContain("Item: Ph.D., Stanford");
    expect(arg.text).toContain("Year is wrong");
  });

  it("names the scholar + links back to their profile in the office-bound body (#2480)", async () => {
    mockScholarFindUnique.mockResolvedValue({ email: null, preferredName: "Jane Scholar" });
    await POST(
      post({ attribute: "education", issueId: "education-wrong", itemId: "Ph.D., Stanford" }),
    );
    const arg = mockSendMail.mock.calls[0][0];
    expect(arg.text).toContain("Scholar: Jane Scholar (self01)");
    expect(arg.text).toContain(
      "Profile: https://scholars.weill.cornell.edu/edit/scholar/self01?attr=education",
    );
  });

  it("falls back to the bare cwid when the target scholar row can't be found", async () => {
    mockScholarFindUnique.mockResolvedValue(null);
    await POST(post({ attribute: "education", issueId: "education-wrong" }));
    expect(mockSendMail.mock.calls[0][0].text).toContain("Scholar: self01");
  });

  it("names the actor in the signature via resolvePersonNames", async () => {
    mockScholarFindUnique.mockResolvedValue({ email: null, preferredName: "Jane Scholar" });
    mockResolvePersonNames.mockResolvedValue(new Map([["self01", "Jane Scholar"]]));
    await POST(post({ attribute: "education", issueId: "education-wrong" }));
    expect(mockSendMail.mock.calls[0][0].text).toContain(
      "Sent from the WCM Scholars profile editor by Jane Scholar (self01).",
    );
  });

  it("carries the cc for an OSRA funding request", async () => {
    await POST(post({ attribute: "funding", issueId: "funding-wrong" }));
    expect(mockSendMail.mock.calls[0][0].cc).toBe("scholars@weill.cornell.edu");
  });

  it("400 not_routable for a self-service issue (never sends)", async () => {
    const res = await POST(post({ attribute: "name-title", issueId: "name-wrong" }));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "not_routable" });
    expect(mockSendMail).not.toHaveBeenCalled();
  });

  it("400 invalid_attribute for an unknown attribute", async () => {
    const res = await POST(post({ attribute: "salary", issueId: "x" }));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "invalid_attribute" });
  });

  it("403 when a non-superuser targets another scholar", async () => {
    const res = await POST(
      post({ attribute: "education", issueId: "education-wrong", targetCwid: "other9" }),
    );
    expect(res.status).toBe(403);
    expect(mockSendMail).not.toHaveBeenCalled();
  });

  it("a superuser may submit about another scholar", async () => {
    mockGetEditSession.mockResolvedValue(ADMIN);
    const res = await POST(
      post({ attribute: "education", issueId: "education-wrong", targetCwid: "other9" }),
    );
    expect(res.status).toBe(200);
    expect(mockSendMail).toHaveBeenCalledTimes(1);
  });

  it("writes a best-effort request_change audit row after the send", async () => {
    await POST(post({ attribute: "funding", issueId: "funding-wrong", itemId: "R01" }));
    expect(mockAppendAuditRow).toHaveBeenCalledTimes(1);
    const row = mockAppendAuditRow.mock.calls[0][1];
    expect(row.action).toBe("request_change");
    expect(row.targetEntityType).toBe("scholar");
    expect(row.targetEntityId).toBe("self01");
    expect(row.afterValues).toMatchObject({
      attribute: "funding",
      issue_id: "funding-wrong",
      office: "OSRA",
      message_id: "msg-1",
      item_id: "R01",
    });
  });

  it("still returns 200 when the audit INSERT fails (#493 grant gap) — send not rolled back", async () => {
    mockAppendAuditRow.mockRejectedValue(new Error("INSERT command denied"));
    const res = await POST(post({ attribute: "education", issueId: "education-wrong" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ sent: true });
    expect(mockSendMail).toHaveBeenCalledTimes(1);
  });

  it("500 send_failed when the mailer throws (no audit row)", async () => {
    mockSendMail.mockRejectedValue(new Error("SES throttled"));
    const res = await POST(post({ attribute: "education", issueId: "education-wrong" }));
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ error: "send_failed" });
    expect(mockAppendAuditRow).not.toHaveBeenCalled();
  });

  it("400 detail_too_long for an oversized note", async () => {
    const res = await POST(
      post({ attribute: "education", issueId: "education-wrong", detail: "x".repeat(2501) }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "detail_too_long" });
  });

  it("sends a courtesy receipt to the submitter by default", async () => {
    mockScholarFindUnique.mockResolvedValue({ email: "self01@med.cornell.edu" });
    await POST(post({ attribute: "education", issueId: "education-wrong", itemId: "Ph.D." }));
    expect(mockSendMail).toHaveBeenCalledTimes(2); // office + receipt
    const receipt = mockSendMail.mock.calls[1][0];
    expect(receipt.to).toBe("self01@med.cornell.edu");
    expect(receipt.subject).toBe("Your Scholars profile change request: Education");
    expect(receipt.text).toContain("Routed to: Office of Faculty Affairs");
  });

  it("omits the receipt when the submitter opts out (noReceipt)", async () => {
    mockScholarFindUnique.mockResolvedValue({ email: "self01@med.cornell.edu" });
    await POST(post({ attribute: "education", issueId: "education-wrong", noReceipt: true }));
    expect(mockSendMail).toHaveBeenCalledTimes(1); // office only
  });

  it("skips the receipt when the actor has no email (e.g. a superuser not in the scholar table)", async () => {
    mockScholarFindUnique.mockResolvedValue({ email: null });
    await POST(post({ attribute: "education", issueId: "education-wrong" }));
    expect(mockSendMail).toHaveBeenCalledTimes(1); // office only, no throw
  });

  it("still returns 200 when the receipt send fails (best-effort, after the office send)", async () => {
    mockScholarFindUnique.mockResolvedValue({ email: "self01@med.cornell.edu" });
    mockSendMail
      .mockResolvedValueOnce({ messageId: "office-1" }) // office send ok
      .mockRejectedValueOnce(new Error("SES throttled")); // receipt send fails
    const res = await POST(post({ attribute: "education", issueId: "education-wrong" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ sent: true });
  });

  it("400 invalid_receipt_flag when noReceipt is not a boolean", async () => {
    const res = await POST(
      post({ attribute: "education", issueId: "education-wrong", noReceipt: "yes" }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "invalid_receipt_flag" });
  });

  describe("per-cwid rate limit (SPEC § 5)", () => {
    it("counts one attempt against the actor's cwid before sending", async () => {
      await POST(post({ attribute: "education", issueId: "education-wrong" }));
      expect(mockRecordAttempt).toHaveBeenCalledWith("self01");
    });

    it("429 rate_limited with a Retry-After header, and no send, when over the limit", async () => {
      mockRecordAttempt.mockResolvedValue({
        allowed: false,
        count: 21,
        limit: 20,
        retryAfterSeconds: 1800,
      });
      const res = await POST(post({ attribute: "education", issueId: "education-wrong" }));
      expect(res.status).toBe(429);
      expect(res.headers.get("retry-after")).toBe("1800");
      expect(await res.json()).toMatchObject({ ok: false, error: "rate_limited" });
      expect(mockSendMail).not.toHaveBeenCalled();
      expect(mockAppendAuditRow).not.toHaveBeenCalled();
    });

    it("logs every 429 with the actor cwid and observed count", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      mockRecordAttempt.mockResolvedValue({
        allowed: false,
        count: 25,
        limit: 20,
        retryAfterSeconds: 600,
      });
      await POST(post({ attribute: "education", issueId: "education-wrong" }));
      const line = JSON.parse(warn.mock.calls[0][0] as string);
      expect(line).toMatchObject({
        event: "request_change_rate_limited",
        actor_cwid: "self01",
        count: 25,
        limit: 20,
      });
    });

    it("exempts superusers — never consults the limiter, sends regardless", async () => {
      mockGetEditSession.mockResolvedValue(ADMIN);
      // A blocked verdict here would be ignored, because it is never requested.
      mockRecordAttempt.mockResolvedValue({
        allowed: false,
        count: 999,
        limit: 20,
        retryAfterSeconds: 1,
      });
      const res = await POST(
        post({ attribute: "education", issueId: "education-wrong", targetCwid: "other9" }),
      );
      expect(res.status).toBe(200);
      expect(mockRecordAttempt).not.toHaveBeenCalled();
      expect(mockSendMail).toHaveBeenCalledTimes(1);
    });
  });

  describe("ServiceNow ticketing (#520)", () => {
    const CFG = { base: "https://x.service-now.com", clientId: "i", clientSecret: "s" };
    const ITS = { attribute: "name-title", issueId: "title-wrong", detail: "Professor, please" };
    beforeEach(() => {
      mockServiceNowConfig.mockReturnValue(CFG);
      mockIsMailerConfigured.mockReturnValue(false); // the mailer flag is off in both envs
    });

    it("files an ITS Support request as a ticket and returns the RITM, no office email", async () => {
      const res = await POST(post(ITS));
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        sent: true,
        ritm: "RITM0000002",
        ritmUrl: "https://x.service-now.com/r",
      });
      const [cfg, req] = mockCreateTicket.mock.calls[0];
      expect(cfg).toBe(CFG);
      expect(req).toMatchObject({
        requestType: "option_change",
        requestor: "self01",
        watchList: ["self01"],
        category: ITS.attribute,
      });
      expect(req.externalId).toMatch(/^sps-[0-9a-f-]{36}$/);
      expect(req.details).toContain("Professor, please");
      expect(mockSendMail).not.toHaveBeenCalled();
      expect(mockAppendAuditRow.mock.calls[0][1].afterValues).toMatchObject({
        to: "servicenow",
        servicenow_request: "REQ0000001",
        servicenow_ritm: "RITM0000002",
      });
    });

    it("filing for someone else: the scholar is the requestor, both are on the watch list", async () => {
      mockGetEditSession.mockResolvedValue(ADMIN);
      await POST(post({ ...ITS, targetCwid: "other9" }));
      expect(mockCreateTicket.mock.calls[0][1]).toMatchObject({
        requestor: "other9",
        watchList: ["other9", "adm001"],
      });
    });

    it("a CWID differing only in case is the same person", async () => {
      await POST(post({ ...ITS, targetCwid: "self01" }));
      mockGetEditSession.mockResolvedValue({ ...ADMIN, cwid: "ADM001" });
      await POST(post({ ...ITS, targetCwid: "adm001" }));
      for (const [, req] of mockCreateTicket.mock.calls) expect(req.watchList).toHaveLength(1);
    });

    it("under View as, the ticket and the receipt name the person who acted", async () => {
      viewAs.realCwid = "real001";
      mockResolvePersonNames.mockResolvedValue(new Map([["real001", "Rae Real"]]));
      mockScholarFindUnique.mockImplementation(async ({ where }) => ({
        email: `${where.cwid}@example.edu`,
        preferredName: "Pat Persona",
      }));
      await POST(post({ ...ITS, targetCwid: "self01" }));
      const req = mockCreateTicket.mock.calls[0][1];
      expect(req).toMatchObject({ requestor: "self01", watchList: ["self01", "real001"] });
      expect(req.details).toContain(
        "by Rae Real (real001) on behalf of Pat Persona (self01).",
      );
      expect(mockSendMail.mock.calls[0][0].to).toBe("real001@example.edu");
    });

    it("under View as, an org-unit request belongs to the person who acted", async () => {
      viewAs.realCwid = "real001";
      await POST(post({ attribute: "org-unit", issueId: "request-new-org-unit", itemId: "Foo" }));
      expect(mockCreateTicket.mock.calls[0][1]).toMatchObject({
        requestType: "option_general",
        requestor: "real001",
        watchList: ["real001"],
      });
    });

    it("Faculty Affairs and OSRA requests never become tickets", async () => {
      for (const b of [
        { attribute: "education", issueId: "education-wrong" },
        { attribute: "funding", issueId: "funding-active-expired" },
      ]) {
        expect(await (await POST(post(b))).json()).toMatchObject({ error: "send_disabled" });
      }
      expect(mockCreateTicket).not.toHaveBeenCalled();
    });

    it("a failed ticket 500s once, with no retry, no server email and no audit row", async () => {
      mockIsMailerConfigured.mockReturnValue(true);
      mockCreateTicket.mockRejectedValue(new Error("invalid CWID"));
      const res = await POST(post(ITS));
      expect(res.status).toBe(500);
      expect(await res.json()).toMatchObject({ error: "ticket_failed" });
      expect(mockCreateTicket).toHaveBeenCalledTimes(1);
      expect(mockSendMail).not.toHaveBeenCalled();
      expect(mockAppendAuditRow).not.toHaveBeenCalled();
    });

    it("is rate-limited like an email send", async () => {
      mockRecordAttempt.mockResolvedValue({ allowed: false, count: 21, limit: 20, retryAfterSeconds: 9 });
      expect((await POST(post(ITS))).status).toBe(429);
      expect(mockCreateTicket).not.toHaveBeenCalled();
    });

    it("the receipt carries the RITM", async () => {
      mockScholarFindUnique.mockResolvedValue({ email: "self01@med.cornell.edu" });
      await POST(post(ITS));
      expect(mockSendMail).toHaveBeenCalledTimes(1);
      expect(mockSendMail.mock.calls[0][0].text).toContain("ServiceNow request: RITM0000002");
    });
  });

  // #728 Phase D § 4.6.1 — a self-targeted org-unit request needs NO route
  // change: `targetCwid` is OMITTED, so the route defaults `target = session.cwid`
  // and the self-gate (`session.cwid === target`) passes for any authenticated
  // user; the recipient resolves server-side to ITS Support; rate-limited as
  // usual; 500 → client mailto: fallback while the mailer is dark.
  describe("self-targeted org-unit request (#728 Phase D)", () => {
    it("a non-superuser sends with targetCwid omitted → routes to ITS support, 200", async () => {
      const res = await POST(
        post({
          attribute: "org-unit",
          issueId: "request-new-org-unit",
          itemId: "Division of Foo (division, parent: MED)",
          detail: "We need this for the new program.",
        }),
      );
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ ok: true, sent: true });
      const arg = mockSendMail.mock.calls[0][0];
      expect(arg.to).toBe("support@med.cornell.edu");
      expect(arg.subject).toBe("Scholars profile correction: Org Unit");
      expect(arg.text).toContain("Item: Division of Foo (division, parent: MED)");
      expect(arg.text).toContain("We need this for the new program.");
    });

    it("is rate-limited against the requester's own cwid (no superuser exemption)", async () => {
      await POST(post({ attribute: "org-unit", issueId: "request-new-org-unit" }));
      expect(mockRecordAttempt).toHaveBeenCalledWith("self01");
    });

    it("500 send_disabled while the mailer is dark → client mailto: fallback", async () => {
      mockIsMailerConfigured.mockReturnValue(false);
      const res = await POST(post({ attribute: "org-unit", issueId: "request-new-org-unit" }));
      expect(res.status).toBe(500);
      expect(await res.json()).toMatchObject({ error: "send_disabled" });
      expect(mockSendMail).not.toHaveBeenCalled();
    });

    it("audit keys on the requester's own cwid (scholar) — no leak, filterable by attribute", async () => {
      await POST(
        post({
          attribute: "org-unit",
          issueId: "request-new-org-unit",
          itemId: "Center of Bar (center)",
        }),
      );
      const row = mockAppendAuditRow.mock.calls[0][1];
      expect(row.targetEntityType).toBe("scholar");
      expect(row.targetEntityId).toBe("self01");
      expect(row.afterValues).toMatchObject({
        attribute: "org-unit",
        issue_id: "request-new-org-unit",
        office: "ITS Support",
        item_id: "Center of Bar (center)",
      });
    });
  });
});
