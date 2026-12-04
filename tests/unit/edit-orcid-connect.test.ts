/**
 * #3115 "Connect your ORCID iD": the pure helpers in `lib/edit/orcid-connect.ts`
 * and the connect / callback routes — genuine-self gate, the state cookie, the
 * denied / failed paths that write nothing, and the one transaction on success.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const {
  mockGetEditSession,
  mockImpersonationActive,
  mockScholarFindUnique,
  mockTransaction,
  mockTxScholarFindUnique,
  mockTxScholarUpdate,
  mockTxCandidateFindMany,
  mockTxDismissalUpsert,
  mockTxDismissalDeleteMany,
  mockTxAuthUpsert,
  mockTxAuthFindUnique,
  mockTxExecuteRaw,
  mockReflectOverviewEdit,
  mockPartnerNetid,
  mockIthacaScholar,
  mockAssertOrcidFree,
} = vi.hoisted(() => ({
  mockPartnerNetid: vi.fn(),
  mockIthacaScholar: vi.fn(),
  mockAssertOrcidFree: vi.fn(),
  mockGetEditSession: vi.fn(),
  mockImpersonationActive: vi.fn(),
  mockScholarFindUnique: vi.fn(),
  mockTransaction: vi.fn(),
  mockTxScholarFindUnique: vi.fn(),
  mockTxScholarUpdate: vi.fn(),
  mockTxCandidateFindMany: vi.fn(),
  mockTxDismissalUpsert: vi.fn(),
  mockTxDismissalDeleteMany: vi.fn(),
  mockTxAuthUpsert: vi.fn(),
  mockTxAuthFindUnique: vi.fn(),
  mockTxExecuteRaw: vi.fn(),
  mockReflectOverviewEdit: vi.fn(),
}));

vi.mock("@/lib/auth/superuser", () => ({
  getEditSession: mockGetEditSession,
  isSuperuser: vi.fn(async () => false),
}));
vi.mock("@/lib/auth/effective-identity", () => ({
  getEffectiveEditSession: mockGetEditSession,
  impersonationActive: mockImpersonationActive,
}));
vi.mock("@/lib/auth/partner-login", () => ({
  PARTNER_HOME: "/edit/cornell",
  ithacaScholar: mockIthacaScholar,
}));
vi.mock("@/lib/edit/orcid-queue.server", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/edit/orcid-queue.server")>()),
  assertOrcidFree: mockAssertOrcidFree,
}));
vi.mock("@/lib/auth/session-server", () => ({
  getPartnerNetid: mockPartnerNetid,
  getSession: vi.fn(async () => {
    const s = await mockGetEditSession();
    return s ? { cwid: s.cwid, iat: 0, exp: 0, impersonating: { targetCwid: "other9" } } : null;
  }),
}));
vi.mock("@/lib/db", () => ({
  db: {
    read: { scholar: { findUnique: mockScholarFindUnique } },
    write: { $transaction: mockTransaction },
  },
}));
vi.mock("@/lib/edit/revalidation", () => ({ reflectOverviewEdit: mockReflectOverviewEdit }));

import { GET as CONNECT } from "@/app/api/edit/orcid/connect/route";
import { GET as CALLBACK } from "@/app/api/edit/orcid/callback/route";
import {
  authorizeUrl,
  decryptToken,
  encryptToken,
  orcidConnectConfig,
  revokeStoredTokens,
  stateMatches,
  STATE_COOKIE,
} from "@/lib/edit/orcid-connect";

const KEY = Buffer.alloc(32, 7).toString("base64");
const ENV = {
  ORCID_CONNECT: "on",
  ORCID_CONNECT_BASE: "https://sandbox.orcid.org",
  ORCID_CONNECT_CLIENT_ID: "APP-TEST",
  ORCID_CONNECT_CLIENT_SECRET: "shh",
  ORCID_CONNECT_TOKEN_KEY: KEY,
  SITE_URL: "https://scholars.example.edu",
};
const ID = "0000-0002-1825-0097";
const OLD_ID = "0000-0000-0000-001X";
const fakeTx = {
  scholar: { findUnique: mockTxScholarFindUnique, update: mockTxScholarUpdate },
  orcidCandidate: { findMany: mockTxCandidateFindMany },
  orcidDismissal: { upsert: mockTxDismissalUpsert, deleteMany: mockTxDismissalDeleteMany },
  orcidAuthentication: { upsert: mockTxAuthUpsert, findUnique: mockTxAuthFindUnique },
  $executeRaw: mockTxExecuteRaw,
};

function callback(query: string, state: string | null = "s1"): NextRequest {
  return new NextRequest(`https://scholars.example.edu/api/edit/orcid/callback?${query}`, {
    headers: state ? { cookie: `${STATE_COOKIE}=${state}` } : {},
  });
}
const tokenOk = () =>
  new Response(
    JSON.stringify({
      orcid: ID,
      name: "Test Person",
      access_token: "tok-123",
      scope: "/authenticate",
      expires_in: 631138518,
    }),
    { status: 200 },
  );

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  Object.assign(process.env, ENV);
  mockGetEditSession.mockResolvedValue({
    cwid: "self01",
    isSuperuser: false,
    isCommsSteward: false,
  });
  mockImpersonationActive.mockReturnValue(false);
  mockScholarFindUnique.mockResolvedValue({ cwid: "self01", slug: "self01-slug" });
  mockTransaction.mockImplementation(async (cb: (tx: typeof fakeTx) => unknown) => cb(fakeTx));
  mockTxScholarFindUnique.mockResolvedValue({ orcid: OLD_ID });
  mockTxCandidateFindMany.mockResolvedValue([{ orcid: OLD_ID }]);
  mockTxExecuteRaw.mockResolvedValue(1);
  mockTxAuthFindUnique.mockResolvedValue(null);
  mockPartnerNetid.mockResolvedValue(null);
  mockAssertOrcidFree.mockResolvedValue(undefined);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => tokenOk()),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe("orcid-connect helpers", () => {
  it("config needs every piece, a 32-byte key and an ORCID host", () => {
    expect(orcidConnectConfig(ENV)?.redirectUri).toBe(
      "https://scholars.example.edu/api/edit/orcid/callback",
    );
    expect(orcidConnectConfig(ENV)?.sandbox).toBe(true);
    expect(orcidConnectConfig({ ...ENV, ORCID_CONNECT_TOKEN_KEY: "c2hvcnQ=" })).toBeNull();
    expect(orcidConnectConfig({ ...ENV, ORCID_CONNECT_BASE: "https://evil.example" })).toBeNull();
    expect(orcidConnectConfig({ ...ENV, ORCID_CONNECT_CLIENT_SECRET: "" })).toBeNull();
  });

  it("authorize URL asks for /authenticate only", () => {
    const u = new URL(authorizeUrl(orcidConnectConfig(ENV)!, "st"));
    expect(u.origin + u.pathname).toBe("https://sandbox.orcid.org/oauth/authorize");
    expect(u.searchParams.get("scope")).toBe("/authenticate");
    expect(u.searchParams.get("state")).toBe("st");
  });

  it("token round-trips and a tampered ciphertext fails", () => {
    const key = Buffer.from(KEY, "base64");
    const enc = encryptToken("tok-123", key);
    expect(enc).not.toContain("tok-123");
    expect(decryptToken(enc, key)).toBe("tok-123");
    const [iv, tag, ct] = enc.split(".");
    // Change the FIRST char, always to a different one: it carries 6 full bits of byte 0.
    // Overwriting the tail with "AA" was a no-op whenever the random ciphertext already
    // ended that way (~1 run in 256: the last char of 7 bytes holds only 2 real bits).
    const tampered = (ct[0] === "A" ? "B" : "A") + ct.slice(1);
    expect(() => decryptToken([iv, tag, tampered].join("."), key)).toThrow();
  });

  it("state must match exactly", () => {
    expect(stateMatches("abc", "abc")).toBe(true);
    expect(stateMatches("abc", "abd")).toBe(false);
    expect(stateMatches(undefined, "abc")).toBe(false);
    expect(stateMatches("abc", null)).toBe(false);
  });
});

describe("GET /api/edit/orcid/connect", () => {
  it("404 when the flag is off", async () => {
    process.env.ORCID_CONNECT = "off";
    expect((await CONNECT()).status).toBe(404);
  });

  it("500 when on but unconfigured", async () => {
    delete process.env.ORCID_CONNECT_CLIENT_ID;
    expect((await CONNECT()).status).toBe(500);
  });

  it("redirects to ORCID and sets the state cookie", async () => {
    const res = await CONNECT();
    expect(res.status).toBe(302);
    const loc = new URL(res.headers.get("location")!);
    expect(loc.host).toBe("sandbox.orcid.org");
    expect(res.cookies.get(STATE_COOKIE)?.value).toBe(loc.searchParams.get("state"));
    // `__Host-` contract: the browser drops the cookie without Secure + Path=/ + no Domain.
    const set = res.headers.get("set-cookie")!;
    expect(set).toMatch(/^__Host-orcid_connect_state=/);
    expect(set).toMatch(/; Secure/i);
    expect(set).toMatch(/; Path=\/(;|$)/);
    expect(set).not.toMatch(/Domain=/i);
  });

  it("403 under View as: only the person can prove their iD", async () => {
    mockImpersonationActive.mockReturnValue(true);
    vi.mocked((await import("@/lib/auth/superuser")).isSuperuser).mockResolvedValueOnce(true);
    expect((await CONNECT()).status).toBe(403);
  });
});

describe("GET /api/edit/orcid/callback", () => {
  const outcome = (res: Response) =>
    new URL(res.headers.get("location")!).searchParams.get("orcid");

  it("a state mismatch writes nothing", async () => {
    const res = await CALLBACK(callback("code=c&state=s1", "other"));
    expect(outcome(res)).toBe("failed");
    expect(mockTransaction).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("Deny on ORCID's page writes nothing", async () => {
    const res = await CALLBACK(callback("error=access_denied&state=s1"));
    expect(outcome(res)).toBe("denied");
    expect(mockTransaction).not.toHaveBeenCalled();
  });

  it("a failed token exchange writes nothing", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("no", { status: 400 })),
    );
    const res = await CALLBACK(callback("code=c&state=s1"));
    expect(outcome(res)).toBe("failed");
    expect(mockTransaction).not.toHaveBeenCalled();
  });

  it("success: authenticated iD on file, other iDs dismissed, encrypted token stored, audited", async () => {
    const res = await CALLBACK(callback("code=c&state=s1"));
    expect(outcome(res)).toBe("connected");
    expect(res.headers.get("location")).toBe(
      "https://scholars.example.edu/edit?attr=identifiers-profiles&orcid=connected",
    );
    expect(mockTxScholarUpdate).toHaveBeenCalledWith({
      where: { cwid: "self01" },
      data: expect.objectContaining({
        orcid: ID,
        orcidConfirmMethod: "authenticated",
        orcidConfirmedBy: "self01",
        // The sign-in replaces whatever was on file: any recheck of it is cleared.
        orcidRecheckedAt: null,
        orcidRecheckedBy: null,
      }),
    });
    expect(mockTxDismissalDeleteMany).toHaveBeenCalledWith({
      where: { cwid: "self01", orcid: ID },
    });
    expect(mockTxDismissalUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: {
          cwid: "self01",
          orcid: OLD_ID,
          dismissedBy: "self01",
          reason: "other_confirmed",
          keptOrcid: ID,
        },
      }),
    );
    const stored = mockTxAuthUpsert.mock.calls[0][0].create;
    expect(stored).toMatchObject({ cwid: "self01", orcid: ID, name: "Test Person", sandbox: true });
    expect(stored.accessTokenEnc).not.toContain("tok-123");
    expect(decryptToken(stored.accessTokenEnc, Buffer.from(KEY, "base64"))).toBe("tok-123");
    expect(mockTxExecuteRaw).toHaveBeenCalled();
    expect(mockReflectOverviewEdit).toHaveBeenCalledWith("self01-slug");
  });

  it("a repeat sign-in revokes the token it replaced (keep the latest)", async () => {
    const key = Buffer.from(KEY, "base64");
    mockTxAuthFindUnique.mockResolvedValue({ accessTokenEnc: encryptToken("tok-old", key), sandbox: true });
    await CALLBACK(callback("code=c&state=s1"));
    const calls = vi.mocked(fetch).mock.calls;
    expect(calls.map((c) => String(c[0]))).toEqual([
      "https://sandbox.orcid.org/oauth/token",
      "https://sandbox.orcid.org/oauth/revoke",
    ]);
    const body = new URLSearchParams(String((calls[1][1] as RequestInit).body));
    expect(body.get("token")).toBe("tok-old");
    expect(body.get("client_id")).toBe("APP-TEST");
  });

  it("never revokes when ORCID handed back the same token", async () => {
    const key = Buffer.from(KEY, "base64");
    mockTxAuthFindUnique.mockResolvedValue({ accessTokenEnc: encryptToken("tok-123", key), sandbox: true });
    await CALLBACK(callback("code=c&state=s1"));
    expect(vi.mocked(fetch).mock.calls.map((c) => String(c[0]))).toEqual([
      "https://sandbox.orcid.org/oauth/token",
    ]);
  });
});

describe("revokeStoredTokens", () => {
  const cfg = () => orcidConnectConfig(ENV)!;
  it("best effort: a failed revoke is logged, not thrown; a token from the other ORCID base is skipped", async () => {
    const key = Buffer.from(KEY, "base64");
    const f = vi.fn(async () => new Response("no", { status: 500 }));
    await expect(
      revokeStoredTokens(
        [
          { accessTokenEnc: encryptToken("a", key), sandbox: true },
          { accessTokenEnc: encryptToken("b", key), sandbox: false },
        ],
        cfg(),
        f,
      ),
    ).resolves.toBeUndefined();
    expect(f).toHaveBeenCalledTimes(1);
    expect(console.warn).toHaveBeenCalledTimes(2);
  });
});

describe("Cornell Ithaca partner session (ITHACA_LOGIN)", () => {
  beforeEach(() => {
    mockPartnerNetid.mockResolvedValue("zq99");
    mockIthacaScholar.mockResolvedValue({ cwid: "zq99", slug: "ithaca-zq99" });
    mockGetEditSession.mockResolvedValue(null); // every WCM reader sees a partner as signed out
  });

  it("connect: redirects to ORCID for a NetID with an Ithaca row", async () => {
    const res = await CONNECT();
    expect(res.status).toBe(302);
    expect(mockIthacaScholar).toHaveBeenCalledWith("zq99");
  });

  it("connect: 403 without an Ithaca row", async () => {
    mockIthacaScholar.mockResolvedValue(null);
    expect((await CONNECT()).status).toBe(403);
  });

  it("callback: writes the Ithaca row as the NetID, checks the iD is free, returns to /edit/cornell", async () => {
    const res = await CALLBACK(callback("code=c&state=s1"));
    expect(res.headers.get("location")).toBe(
      "https://scholars.example.edu/edit/cornell?orcid=connected",
    );
    expect(mockAssertOrcidFree).toHaveBeenCalledWith(fakeTx, "zq99", ID);
    expect(mockTxScholarUpdate).toHaveBeenCalledWith({
      where: { cwid: "zq99" },
      data: expect.objectContaining({ orcid: ID, orcidConfirmedBy: "zq99" }),
    });
    expect(mockTxExecuteRaw).toHaveBeenCalled(); // audit row
  });

  it("callback: an iD another row holds is refused as held, and nothing is written", async () => {
    const { OrcidQueueRefused } = await import("@/lib/edit/orcid-queue.server");
    mockAssertOrcidFree.mockRejectedValue(new OrcidQueueRefused(409, "on_linked_record"));
    const res = await CALLBACK(callback("code=c&state=s1"));
    expect(res.headers.get("location")).toBe("https://scholars.example.edu/edit/cornell?orcid=held");
    expect(mockTxScholarUpdate).not.toHaveBeenCalled();
  });

  it("callback: a denied grant returns to /edit/cornell", async () => {
    const res = await CALLBACK(callback("error=access_denied&state=s1"));
    expect(res.headers.get("location")).toBe(
      "https://scholars.example.edu/edit/cornell?orcid=denied",
    );
  });

  it("WCM self-connect never runs the Ithaca iD check", async () => {
    mockPartnerNetid.mockResolvedValue(null);
    mockGetEditSession.mockResolvedValue({ cwid: "self01", isSuperuser: false, isCommsSteward: false });
    await CALLBACK(callback("code=c&state=s1"));
    expect(mockAssertOrcidFree).not.toHaveBeenCalled();
  });
});
