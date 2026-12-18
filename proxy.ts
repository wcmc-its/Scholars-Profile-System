import { NextResponse, type NextRequest } from "next/server";
import {
  applySessionCookie,
  getSessionFromRequest,
  isPartnerCwid,
  refreshSessionCookie,
  sessionNeedsIdleRefresh,
  type SessionData,
} from "@/lib/auth/session";
import {
  buildCspResponseHeaders,
  resolveCspMode,
} from "@/lib/security-headers";

/**
 * Legacy VIVO path shapes -- after the CNAME cutover, all three land on the
 * new CloudFront. `/display/cwid-*` is the documented form; `/individual/*`
 * and `/profile/*` are defensive coverage for well-known VIVO route schemes
 * (per plan D1).
 *
 * #1940: EVERY match redirects to `/scholars/by-cwid/{cwid}`, with no
 * set-membership check. The old gate (`data/vivo-redirects.json`, an ED
 * academic-faculty + `labeledURI;vivo` list) covered 3,281 of the 8,596
 * `/display/cwid-*` pages in VIVO's own sitemap, so most legacy links 404'd
 * even though SPS could resolve them. The set only existed to avoid redirecting
 * to a dead page; the by-cwid resolver answers that directly (a permanent
 * redirect to the canonical slug, or a real 404 for an unknown / non-public
 * CWID), so the static list only added misses. The resolver also applies the
 * #2268 hidden-class carve, so redirecting unconditionally reveals nothing a
 * direct by-cwid request would not.
 */
const VIVO_PATH_RE = /^\/(?:display|individual|profile)\/cwid-([A-Za-z0-9._\-]+)\/?$/;
/** Legacy VIVO publication pages: the VIVO pubid is the PMID (see /scholars/by-pmid). */
const VIVO_PUB_RE = /^\/(?:display|individual)\/pubid(\d{1,9})\/?$/;

/**
 * B01 — SSO gate for the editing surfaces (issue #100).
 *
 * Coarse gate over `/edit/*` and `/api/edit/*`: an unauthenticated page
 * request is sent to SSO login; an unauthenticated `/api/edit/*` request gets
 * a bare 401. An authenticated request passes through. This is the redirect /
 * 401 layer — every `/api/edit/*` handler and `/edit/*` page also validates
 * the session server-side (the authoritative check, #100 AC). B02 #101 layers
 * the superuser predicate on top.
 *
 * B14 legacy-URL redirects (issue #113) run before the SSO gate: matching
 * `/display/cwid-{cwid}` (and `/individual/`, `/profile/` variants) 301 to
 * `/scholars/by-cwid/{cwid}` for any syntactically valid CWID (#1940);
 * non-matching paths fall through. The `/scholars/by-cwid/` page then chains
 * a second 301 to the current canonical slug, keeping slug currency /
 * aliasing in `lib/url-resolver.ts` (a single source of truth).
 *
 * #637 "View as" impersonation: `/api/impersonation*` joins the coarse gate
 * exactly like `/api/edit*` — an unauthenticated request gets a bare 401; the
 * route handler runs the authoritative R1 (`canImpersonate`, an LDAPS check)
 * and the 404-when-flag-off. The proxy adds only a cheap
 * `IMPERSONATION_ENABLED` short-circuit: when the flag is unset the feature is
 * dark, so the route 404s before any handler work. `isSuperuser`
 * (`lib/auth/superuser.ts`, `ldapts`) is deliberately never imported here.
 *
 * Runtime: this file was `middleware.ts` on the Edge runtime until Next 16
 * renamed the convention to `proxy`, which always runs on Node.js. The Edge
 * constraint that used to keep `saml.ts`, `superuser.ts` and `session-server.ts`
 * out of here is gone, but keep the imports to `lib/auth/session.ts`
 * (iron-session + config) anyway: this runs on EVERY non-static request, so
 * anything imported here — and any network call it makes — taxes every page.
 */
/**
 * Attach the runtime Content-Security-Policy headers (#374) to a response.
 *
 * Emitted here, in the proxy, rather than from `next.config.ts` `headers()`:
 * that function is evaluated at `next build` and frozen into the routes
 * manifest, so `SECURITY_CSP_MODE` read there can never flip a deployed image
 * (proven on staging 2026-06-08 — a task-def env change left the baked
 * report-only header unchanged). The proxy runs per request, so the env is
 * read live and a task-def flip + service roll promotes the policy with no
 * rebuild. See lib/security-headers.ts.
 *
 * Apply ONLY to document responses (`NextResponse.next()`). It must NOT wrap a
 * redirect. Setting a header on an already-constructed redirect makes the Next
 * runtime re-finalize the response and re-parse its `Location` through
 * `new URL()`, which throws `TypeError: Invalid URL` and 500s the route
 * (regressed `/edit` when it first shipped on the Edge runtime, back when
 * Locations here were relative; not re-tested on the Node proxy runtime, so
 * keep the rule). Redirects and bodyless 401/404s carry no document, so they need no
 * CSP anyway — return them directly. The browser gets the CSP on the page it
 * lands on, which is itself a `next()` response.
 *
 * NB: the redirects below now emit an **absolute** `Location` via
 * {@link absoluteLocation}; an earlier version of this comment still described
 * them as relative.
 */
function withSecurityHeaders(response: NextResponse): NextResponse {
  const cspHeaders = buildCspResponseHeaders({
    isProduction: process.env.NODE_ENV === "production",
    cspMode: resolveCspMode(process.env.SECURITY_CSP_MODE),
  });
  for (const { key, value } of cspHeaders) {
    response.headers.set(key, value);
  }
  return response;
}

/**
 * The exact gated paths a Cornell Ithaca partner session may reach. Each one
 * reads the session through `getPartnerNetid` (lib/auth/session-server.ts);
 * every other reader treats a partner as signed out.
 */
const PARTNER_PATHS: ReadonlySet<string> = new Set([
  "/edit/cornell",
  "/api/edit/orcid/connect",
  "/api/edit/orcid/callback",
  "/api/edit/reports/article-count",
  "/api/edit/reports/high-impact-publications",
  "/api/edit/roster",
]);

/**
 * The writes a console partner (`isConsolePartner`) may POST, beyond
 * `PARTNER_PATHS`: ORCID curation. Each route takes `allowPartner` and scopes
 * the write to the NetID's own unit grants (`orcidQueueScope`), as for a CWID.
 * Bulk confirm stays out: it is superuser-only, which a NetID never is.
 */
const PARTNER_CONSOLE_WRITES: ReadonlySet<string> = new Set([
  "/api/edit/orcid-queue/decide",
  "/api/edit/orcid-queue/undo",
  "/api/edit/orcid-queue/recheck",
  "/api/edit/orcid-queue/not-in-scholars/decide",
  // A NetID college Owner adds WCM (CWID) people to their college; the route
  // refuses a NetID actor on any other unit kind, and a NetID grantee.
  "/api/edit/grant",
]);

/** A center's edit page (`/edit/center/<code>`, not its `/history`): a partner
 *  curator gets that center's roster there (login step 4). */
const PARTNER_CENTER_PAGE = /^\/edit\/center\/[^/]+$/;

/**
 * Report pages, one dispatcher (`app/edit/reports/[report]/page.tsx`), which
 * refuses a partner every report outside `PARTNER_REPORT_KEYS` — a prefix so a
 * superuser renaming a report's slug can't lock the partner out or widen
 * access. The index (`/edit/reports`, no trailing slash) stays WCM-only.
 */
const PARTNER_REPORT_PAGE_PREFIX = "/edit/reports/";

/**
 * The path prefixes the SSO gate + legacy-redirect logic below acts on — the
 * original `config.matcher` set. The matcher is now broadened to every
 * non-static request so the CSP covers every document, which means this
 * function runs on public pages too; gating must therefore stay explicitly
 * scoped to these prefixes. A path outside them is a pass-through that only
 * receives the security headers — a public page must NEVER reach the gate.
 */
function isGatedOrLegacyPath(pathname: string): boolean {
  return (
    pathname === "/edit" ||
    pathname.startsWith("/edit/") ||
    pathname === "/api/edit" ||
    pathname.startsWith("/api/edit/") ||
    pathname === "/api/impersonation" ||
    pathname.startsWith("/api/impersonation/") ||
    isLegacyVivoPath(pathname)
  );
}

/** The legacy VIVO prefixes the B14 redirect layer owns. Public, never gated. */
function isLegacyVivoPath(pathname: string): boolean {
  return (
    pathname.startsWith("/display/") ||
    pathname.startsWith("/individual/") ||
    pathname.startsWith("/profile/")
  );
}

/**
 * Build an ABSOLUTE redirect `Location` for a same-origin path, from the
 * CONFIGURED public origin — never from the viewer-supplied `Host` header.
 *
 * Redirect targets must be absolute: the Next runtime parses a proxy
 * redirect's `Location` through `new URL()`, which throws `TypeError: Invalid
 * URL` on a bare relative path and 500s the route (this is what broke an
 * unauthenticated `/edit` redirect). `request.nextUrl` cannot supply the base —
 * behind CloudFront -> ALB -> Fargate it carries the internal container host, so
 * an absolute redirect built from it points at an unreachable `ip-…:3000`.
 *
 * History, because the obvious base is the wrong one twice over:
 *
 * 1. This used `request.headers.get("host")`. For a custom origin CloudFront
 *    sends the ORIGIN's hostname as `Host` unless the behavior forwards the
 *    viewer's, so every default-behavior redirect pointed at the origin —
 *    unreachable in a browser. That broke the entire B14 legacy VIVO redirect
 *    set (#1930): `/display`, `/individual` and `/profile` are served by the
 *    DEFAULT behavior, which had no origin-request policy. `/edit*` was fine
 *    only because ALL_VIEWER forwards Host, which is why the bug hid so long.
 *
 * 2. #1931 fixed that by forwarding the viewer `Host` on the default behavior
 *    (`viewerHostOrp`). But that behavior is CACHEABLE (60s) and its cache
 *    policy does not key on `Host`, so the response became a function of an
 *    input that is forwarded but not keyed: a request carrying the
 *    distribution's own `*.cloudfront.net` host seeded a cache entry that the
 *    next viewer on the public alias then read, receiving a 301/302 onto a
 *    host where their session cookies are not scoped. Reproduced in prod
 *    2026-07-25 (seeded at one POP, served at another — it lands in the
 *    regional cache).
 *
 * Reading the configured origin closes both: the Location no longer depends on
 * anything the viewer controls, so it is correct on every behavior regardless
 * of which headers CloudFront forwards, and there is nothing left to poison.
 *
 * `SITE_URL` is a RUNTIME env var set per-env in the ECS task definition
 * (`cdk/lib/app-stack.ts`, derived from the SAML ACS origin so the two can
 * never disagree). It is readable here: this proxy already gates
 * `/api/impersonation` on the runtime-only `IMPERSONATION_ENABLED` (#637).
 * The `Host` fallback is for LOCAL DEV ONLY, where neither var is set — every
 * deployed environment always sets `SITE_URL`.
 *
 * Follow-up (#1944): `viewerHostOrp` was removed from `cdk/lib/edge-stack.ts`
 * in code once this shipped to both envs. That removal still needs its own
 * `cdk deploy Sps-Edge-<env>` per env to take effect — merging the CDK change
 * alone does not change anything deployed.
 *
 * Scheme is always `https`: the public site is HTTPS-only (HSTS + CloudFront
 * redirect-to-https). `x-forwarded-proto` is deliberately NOT used — at the
 * Fargate task it reflects the internal ALB->container hop (`http`), not the
 * viewer's scheme, so trusting it emitted an `http://` Location that only
 * worked because the browser upgraded it.
 */
function absoluteLocation(request: NextRequest, pathAndQuery: string): string {
  const configuredOrigin =
    process.env.SITE_URL ?? process.env.NEXT_PUBLIC_SITE_URL;
  if (configuredOrigin) {
    return `${configuredOrigin.replace(/\/+$/, "")}${pathAndQuery}`;
  }
  // Local dev only — see the docblock. Never reached in a deployed env.
  const host = request.headers.get("host");
  if (!host) return pathAndQuery;
  return `https://${host}${pathAndQuery}`;
}

/**
 * Pass an authenticated gated request through, sliding the session's idle
 * window when it is due (ADR-013 D5).
 *
 * This is the one place the idle refresh happens. The proxy is the only code
 * that sees every authenticated `/edit*`, `/api/edit*` and `/api/impersonation*`
 * request AND can set a response cookie: Server Components cannot set cookies
 * in Next 16, and doing it per route handler would miss every page view. A
 * gated request whose `lastSeen` is past the refresh threshold (or absent, for
 * a pre-D5 cookie) gets a re-sealed cookie with `lastSeen` = now and the
 * ORIGINAL `exp`, so activity never extends the 8h absolute cap. The new value
 * is also written onto the forwarded request, so the downstream handler's own
 * session read sees the refreshed cookie, not the one that was about to idle out.
 *
 * Public pages never reach this (fast path above), so activity there does not
 * count as `/edit` activity. A re-seal failure is non-fatal: the request is
 * already authenticated, so it passes through unrefreshed.
 */
async function idleRefreshed(
  request: NextRequest,
  session: SessionData,
): Promise<NextResponse> {
  if (!sessionNeedsIdleRefresh(session)) return NextResponse.next();
  let cookie;
  try {
    cookie = await refreshSessionCookie(session);
  } catch {
    return NextResponse.next();
  }
  request.cookies.set(cookie.name, cookie.value);
  const response = NextResponse.next({ request: { headers: request.headers } });
  applySessionCookie(response, cookie);
  return response;
}

export async function proxy(request: NextRequest): Promise<NextResponse> {
  // Public fast path. The broadened matcher (for CSP coverage) runs this on
  // every non-static request, but the SSO gate + legacy redirects apply only to
  // the prefixes in isGatedOrLegacyPath. Everything else — every public page,
  // every non-edit API route — passes straight through with only the security
  // headers attached, never touching the session or the gate.
  if (!isGatedOrLegacyPath(request.nextUrl.pathname)) {
    return withSecurityHeaders(NextResponse.next());
  }

  // ------------------------------------------------------------------
  // B14 legacy-URL redirect layer. Runs before the SSO gate because the
  // legacy paths are public and should never trigger an SSO redirect
  // (they neither overlap the matcher's `/edit*` prefixes nor require a
  // session). Unknown CWIDs 404 at the by-cwid resolver (#1940).
  // ------------------------------------------------------------------
  const vivoMatch = VIVO_PATH_RE.exec(request.nextUrl.pathname);
  if (vivoMatch) {
    const cwid = vivoMatch[1];
    // Absolute Location via the configured origin (see absoluteLocation):
    // the runtime parses the target through new URL(), which rejects a
    // relative path. cwid is regex-constrained ([A-Za-z0-9._-]) so it is safe
    // in the header. Returned directly, NOT through withSecurityHeaders — see
    // its doc for why mutating a redirect 500s.
    return new NextResponse(null, {
      status: 301,
      headers: {
        Location: absoluteLocation(request, `/scholars/by-cwid/${cwid}`),
      },
    });
  }
  const pubMatch = VIVO_PUB_RE.exec(request.nextUrl.pathname);
  if (pubMatch) {
    // Digits only, so safe in the header; returned directly like the cwid case.
    return new NextResponse(null, {
      status: 301,
      headers: { Location: absoluteLocation(request, `/scholars/by-pmid/${pubMatch[1]}`) },
    });
  }
  // Any other legacy VIVO path (org/publication pages like `/display/n123`,
  // ~1k entries in VIVO's sitemap) is public: fall through to the 404, never
  // to the SSO gate below, which would 302 an anonymous visitor to login.
  if (isLegacyVivoPath(request.nextUrl.pathname)) {
    return withSecurityHeaders(NextResponse.next());
  }

  // #637 — flag-off short-circuit. When `IMPERSONATION_ENABLED` is unset the
  // whole feature is dark: the route handlers 404, the switcher hides, any
  // overlay is ignored. Mirror the 404 in the proxy so a flag-off deployment
  // never reaches the handler (cheap: one env read). Runs
  // before the session gate so the response is a 404, not a 401, regardless of
  // auth state — exactly what the handler returns (spec §5/§7).
  if (
    request.nextUrl.pathname.startsWith("/api/impersonation") &&
    process.env.IMPERSONATION_ENABLED !== "true"
  ) {
    return new NextResponse(null, { status: 404 });
  }

  let session: SessionData | null = null;
  try {
    session = await getSessionFromRequest(request, { allowPartner: true });
  } catch {
    // Misconfigured (e.g. SESSION_COOKIE_SECRET unset) — fail toward
    // "unauthenticated" so the gate stays closed rather than 500ing the page.
    session = null;
  }
  // Partner sessions (ITHACA_LOGIN) reach only PARTNER_PATHS; anything else
  // gated is a 403, never the SSO redirect (the IdP would re-sign them in and loop).
  if (session && isPartnerCwid(session.cwid)) {
    const p = request.nextUrl.pathname;
    const allowlisted =
      PARTNER_PATHS.has(p) ||
      p.startsWith(PARTNER_REPORT_PAGE_PREFIX) ||
      PARTNER_CENTER_PAGE.test(p);
    // A console partner reads the whole console, GET only, and POSTs only to
    // PARTNER_CONSOLE_WRITES: every other write, server action included, is
    // refused here before any handler runs.
    // Loaded lazily so a WCM request never pulls the LDAP/DB code in.
    const consoleRead =
      !allowlisted &&
      (request.method === "GET" ||
        request.method === "HEAD" ||
        (request.method === "POST" && PARTNER_CONSOLE_WRITES.has(p))) &&
      (await (await import("@/lib/auth/observer")).isConsolePartner(session.cwid));
    if (!allowlisted && !consoleRead) {
      return withSecurityHeaders(new NextResponse(null, { status: 403 }));
    }
    return withSecurityHeaders(await idleRefreshed(request, session));
  }
  if (session) return withSecurityHeaders(await idleRefreshed(request, session));

  // Unauthenticated below this point.
  if (
    request.nextUrl.pathname.startsWith("/api/edit") ||
    request.nextUrl.pathname.startsWith("/api/impersonation")
  ) {
    // API route: 401, empty body — no redirect, no leakage
    // (#100 AC; self-edit-spec.md edge case 16; #637 §7 — "no session" ⇒ 401).
    return new NextResponse(null, { status: 401 });
  }

  // Page route: redirect to SSO login, remembering the intended destination.
  // encodeURIComponent keeps the return value safe in the header; the login
  // route re-validates it via safeReturnPath.
  const returnTo = request.nextUrl.pathname + request.nextUrl.search;

  // Local-dev guard. Under `next dev` with no IdP configured, the SAML login
  // route 503s. Bounce to the local dev-login route with an ABSOLUTE URL built
  // from the dev origin (request.nextUrl.origin is the real localhost host in
  // dev). Scoped to NODE_ENV==="development" + unset SAML so the test and prod
  // paths stay byte-identical; the dev-login route is itself local-only (404s
  // in production).
  if (process.env.NODE_ENV === "development" && !process.env.SAML_IDP_SSO_URL) {
    const devLogin = new URL("/api/auth/dev-login", request.nextUrl.origin);
    devLogin.searchParams.set("return", returnTo);
    return NextResponse.redirect(devLogin, 302);
  }

  // Absolute Location via the configured origin (see absoluteLocation): the
  // runtime parses the redirect target through new URL(), which 500s on a
  // relative path. Returned directly, NOT through withSecurityHeaders — see its
  // doc.
  return new NextResponse(null, {
    status: 302,
    headers: {
      Location: absoluteLocation(
        request,
        `/api/auth/saml/login?return=${encodeURIComponent(returnTo)}`,
      ),
    },
  });
}

export const config = {
  // Run on every request except Next's own static output and the favicon, so the
  // runtime CSP (#374) covers every HTML document. This is deliberately broader
  // than the gated/legacy prefixes — the SSO gate stays scoped inside
  // proxy() via isGatedOrLegacyPath, so broadening the matcher widens only
  // header coverage, never the auth gate. Static assets (`_next/static`,
  // `_next/image`) keep the build-time static headers from next.config and need
  // no per-request CSP.
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
