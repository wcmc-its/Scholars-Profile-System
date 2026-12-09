// @vitest-environment node
// PR 2 of the NetID-principals plan: a Cornell NetID session that holds
// Observer reads the console (GET only) and can write nothing. A Cornell
// session without Observer stays fenced exactly as before.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const cookieJar = vi.hoisted(() => ({ value: undefined as string | undefined }));
vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({
    get: () => (cookieJar.value ? { value: cookieJar.value } : undefined),
  })),
}));
vi.mock("@/lib/auth/functional-role-authz", () => ({
  registryAdmitsObserver: vi.fn(),
}));
// No directory in tests: every ED group check answers "not a member".
vi.mock("@/lib/auth/ldap-group", () => ({
  isGroupMember: vi.fn(async () => false),
  groupMembersAmong: vi.fn(async () => new Set()),
}));
vi.mock("@/lib/auth/saml", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/auth/saml")>()),
  validateSamlResponse: vi.fn(),
}));
vi.mock("@/lib/auth/saml-assertion-store", () => ({
  markAssertionConsumed: vi.fn(async () => ({ duplicate: false })),
}));
vi.mock("@/lib/db", () => ({
  db: {
    read: {
      scholar: { count: vi.fn(async () => 0) },
      scholarIdentityLink: { findMany: vi.fn(async () => []) },
      reportAccess: { findFirst: vi.fn(async () => null) },
      unitAdmin: {
        findFirst: vi.fn(async () => null),
        // A center curator grant on the same eppn (report 7 scope source).
        findMany: vi.fn(async () => [{ entityType: "center", entityId: "MEYER" }]),
      },
      functionalRoleGrant: { findFirst: vi.fn(async () => ({ cwid: "zq99@cornell.edu" })) },
    },
  },
}));

import { NextRequest } from "next/server";
import { registryAdmitsObserver } from "@/lib/auth/functional-role-authz";
import { validateSamlResponse } from "@/lib/auth/saml";
import { createSessionCookie } from "@/lib/auth/session";
import { getSession } from "@/lib/auth/session-server";
import { getEditSession } from "@/lib/auth/superuser";
import { getEffectiveEditSession } from "@/lib/auth/effective-identity";
import { resolveEditIdentityForWrite } from "@/lib/edit/request";
import { MENTORED_PUBS_REPORT, getReportScopes } from "@/lib/edit/report-access";
import { proxy } from "@/proxy";
import { POST as callbackPOST } from "@/app/api/auth/saml/callback/route";

process.env.SESSION_COOKIE_SECRET = "test-session-secret-0123456789-0123456789";
const ORIGIN = "https://scholars.weill.cornell.edu";
const EPPN = "zq99@cornell.edu";

beforeEach(async () => {
  vi.stubEnv("ITHACA_LOGIN", "on");
  vi.stubEnv("OBSERVER_ENABLED", "on");
  vi.stubEnv("FUNCTIONAL_ROLES_AUTHZ", "on");
  vi.mocked(registryAdmitsObserver).mockResolvedValue(true);
  cookieJar.value = (await createSessionCookie(EPPN)).value;
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.mocked(registryAdmitsObserver).mockReset();
});

async function req(path: string, method = "GET"): Promise<NextRequest> {
  const c = await createSessionCookie(EPPN);
  return new NextRequest(`${ORIGIN}${path}`, {
    method,
    headers: { cookie: `${c.name}=${c.value}` },
  });
}

const CONSOLE_READS = ["/edit", "/edit/profiles", "/edit/reports", "/api/edit/field", "/api/edit/reports/mentored-publications"];

describe("proxy", () => {
  it("lets a Cornell observer GET the console", async () => {
    for (const p of CONSOLE_READS) {
      const res = await proxy(await req(p));
      expect(res.status, p).not.toBe(403);
      expect(res.headers.get("location"), p).toBeNull();
    }
  });

  it("refuses every non-GET from a Cornell observer, server actions included", async () => {
    vi.stubEnv("IMPERSONATION_ENABLED", "true");
    for (const m of ["POST", "PUT", "PATCH", "DELETE"]) {
      for (const p of ["/api/edit/field", "/edit/profiles", "/api/impersonation"]) {
        expect((await proxy(await req(p, m))).status, `${m} ${p}`).toBe(403);
      }
    }
  });

  it("fences a Cornell session without Observer exactly as before", async () => {
    vi.mocked(registryAdmitsObserver).mockResolvedValue(false);
    for (const p of CONSOLE_READS) expect((await proxy(await req(p))).status, p).toBe(403);
  });

  it("fences a Cornell observer once ITHACA_LOGIN is off", async () => {
    vi.stubEnv("ITHACA_LOGIN", "off");
    expect((await proxy(await req("/edit"))).status).toBe(403);
  });
});

describe("session readers", () => {
  it("getSession returns a Cornell observer, and nobody else from Cornell", async () => {
    expect((await getSession())?.cwid).toBe(EPPN);
  });

  it("getSession drops a Cornell session without Observer", async () => {
    vi.mocked(registryAdmitsObserver).mockResolvedValue(false);
    expect(await getSession()).toBeNull();
  });

  it("the edit sessions carry only the observer read view", async () => {
    for (const s of [await getEditSession(), await getEffectiveEditSession()]) {
      expect(s).toMatchObject({ cwid: EPPN, isSuperuser: false, isCommsSteward: true, isObserver: true });
      expect(s?.isContentEditor).toBeFalsy();
      expect(s?.isDeveloper).toBeFalsy();
    }
  });

  it("the write identity refuses a Cornell observer", async () => {
    const r = await resolveEditIdentityForWrite();
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.response.status).toBe(403);
      expect(await r.response.json()).toMatchObject({ error: "partner_readonly" });
    }
  });
});

describe("report 7 (FERPA)", () => {
  it("is closed to a Cornell observer even with a center curator grant", async () => {
    const s = await getEffectiveEditSession();
    expect((await getReportScopes(s!, MENTORED_PUBS_REPORT)).size).toBe(0);
  });
});

describe("SAML callback", () => {
  function callback(): Promise<Response> {
    vi.mocked(validateSamlResponse).mockResolvedValue({
      ok: true,
      cwid: EPPN,
      assertion: { id: "assn:_o", expiresAt: new Date(Date.now() + 60_000) },
    });
    return callbackPOST(
      new NextRequest(`${ORIGIN}/api/auth/saml/callback`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ SAMLResponse: "x", RelayState: "/edit/units" }).toString(),
      }),
    );
  }

  it("lands a Cornell observer in the console", async () => {
    expect((await callback()).headers.get("location")).toBe("/edit");
  });

  it("lands any other admitted Cornell session on /edit/cornell", async () => {
    vi.mocked(registryAdmitsObserver).mockResolvedValue(false);
    expect((await callback()).headers.get("location")).toBe("/edit/cornell");
  });
});
