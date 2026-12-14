import {
  CfnOutput,
  Duration,
  RemovalPolicy,
  SecretValue,
  ArnFormat,
  Stack,
  type StackProps,
} from "aws-cdk-lib";
import * as acm from "aws-cdk-lib/aws-certificatemanager";
import * as cloudfront from "aws-cdk-lib/aws-cloudfront";
import * as origins from "aws-cdk-lib/aws-cloudfront-origins";
import * as iam from "aws-cdk-lib/aws-iam";
import * as logs from "aws-cdk-lib/aws-logs";
import * as s3 from "aws-cdk-lib/aws-s3";
import * as ssm from "aws-cdk-lib/aws-ssm";
import * as wafv2 from "aws-cdk-lib/aws-wafv2";
import * as cr from "aws-cdk-lib/custom-resources";
import { type Construct } from "constructs";
import { type SpsEnvConfig } from "./config";

/**
 * Same-origin echo path that returns the caller's public IP as `text/plain`.
 *
 * Served entirely by a viewer-request CloudFront Function (no origin contact)
 * and carved out of the `block-non-wcm` WAF rule below, so an OFF-network
 * visitor -- who by definition cannot reach anything else -- can still fetch it
 * from the block page. Value is a literal, not a config knob: it is baked into
 * the static WAF response body, so the two can never be allowed to diverge.
 */
const EDGE_IP_PATH = "/edge-ip";

/**
 * Viewer-request CloudFront Function source for the legacy-host redirect
 * (#945). On an alias host it 301s to the canonical host: a legacy VIVO
 * profile path (same shapes as `VIVO_PATH_RE` in proxy.ts) goes straight to
 * `/scholars/by-cwid/{cwid}`, a publication path (`/display/pubid{PMID}`) to
 * `/scholars/by-pmid/{pmid}`, anything else to the home page. Any other host
 * passes through untouched. Answering at the POP means the alias never reaches
 * the origin, so it can't serve Scholars pages under the VIVO name or share a
 * cache entry with the canonical host (the default cache key omits Host).
 */
export function legacyHostRedirectCode(
  canonicalHost: string,
  aliasHosts: readonly string[],
): string {
  return `var ALIASES = ${JSON.stringify(aliasHosts)};
var CANONICAL = ${JSON.stringify(`https://${canonicalHost}`)};
var VIVO_PROFILE = /^\\/(?:display|individual|profile)\\/cwid-([A-Za-z0-9._\\-]+)\\/?$/;
var VIVO_PUB = /^\\/(?:display|individual)\\/pubid(\\d{1,9})\\/?$/;
function handler(event) {
  var request = event.request;
  var host = request.headers.host ? request.headers.host.value.toLowerCase() : "";
  if (ALIASES.indexOf(host) === -1) return request;
  var m = request.uri.match(VIVO_PROFILE);
  var p = m ? null : request.uri.match(VIVO_PUB);
  return {
    statusCode: 301,
    statusDescription: "Moved Permanently",
    headers: {
      location: { value: CANONICAL + (m ? "/scholars/by-cwid/" + m[1] : p ? "/scholars/by-pmid/" + p[1] : "/") },
      "cache-control": { value: "max-age=86400" },
    },
  };
}`;
}

/**
 * Body served by the `block-non-wcm` WAF rule instead of AWS's stock
 * "The request could not be satisfied / Request blocked" 403.
 *
 * Hard constraints, all load-bearing:
 *  - **<= 4096 bytes.** The AWS WAF quotas page fixes the size of a single
 *    custom response body at 4 KB (the WAFv2 API's 10240 is only the string
 *    validator; the service quota is the one that bites at apply time). If a
 *    copy change overflows, TIGHTEN THE HTML -- the limit is not raisable.
 *    `cdk/test/edge-stack.test.ts` ratchets this.
 *  - **Fully static.** WAF does no interpolation of any kind: no client IP, no
 *    request id, no header echo. That is exactly why `EDGE_IP_PATH` exists.
 *  - **Zero external references.** A blocked client cannot fetch a font, a
 *    stylesheet, an image, or the origin -- WAF terminates before CloudFront
 *    even matches a cache behavior. Everything is inline, system fonts only.
 *  - Inline `<style>`/`<script>` are safe here: no CSP reaches this response.
 *    Neither `securityHeaders` nor `htmlHeaders` sets one (no CSP, see
 *    below), the app's CSP comes from the origin, and a response-headers
 *    policy is attached to a cache behavior -- which is never selected for a
 *    WAF-blocked request. The script degrades to the static "Unavailable"
 *    already in the markup if any of that turns out to be wrong.
 *
 * Copy state machine -- the markup ships in its FAILURE state on purpose, so
 * every path where the echo does not produce a usable address still reads
 * correctly and stays actionable:
 *  - **No JS / script blocked** -- nothing runs, so the visitor sees
 *    "Unavailable" next to "Email support ... and tell us which network you
 *    are connecting from." Correct as-is; that is why there is no
 *    `<noscript>` block (it would only restate the default markup).
 *  - **In flight** -- the script's first act is to swap the dd to the neutral
 *    "Checking...", so the page never asserts "Unavailable" before it knows.
 *  - **Terminal failure** -- non-2xx (the carve-out leaves `/edge-ip` subject
 *    to the managed groups and the rate limit), network error, empty body, a
 *    body that is not IP-shaped (a TLS-inspecting proxy answering 200 with its
 *    own block page), or 4s elapsed: back to "Unavailable", failure copy
 *    intact, reason on `console.warn`. A late-but-valid response still
 *    upgrades the page -- the 4s timer is a floor on the message, not an
 *    abort.
 *  - **Success** -- and ONLY then -- the dd gets the address and the note is
 *    rewritten to "Send the address above to support@...".
 *
 * The IP-shape test is deliberately a character-class check, not a parser: it
 * has to reject prose (a proxy block page) in ~40 bytes, not validate RFC 4291.
 *
 * Palette/wordmark match the site: `#B31B1B` and `#2c4f6e` are the locked
 * brand tokens from `app/globals.css`; the two-line text lockup mirrors
 * `components/site/header.tsx` and `app/global-error.tsx` (there is no logo
 * asset in the repo, by design).
 */
/**
 * Shared chrome for the WAF block bodies below: same Scholars / Weill Cornell
 * Medicine lockup, same tokens, same responsive + dark rules. Two callers
 * (off-network and rate-limited) is exactly why this is a function -- the two
 * pages are seen by different people in different situations and must not be
 * allowed to drift into looking like different sites.
 *
 * `main` is everything inside `<main class="w">`; the caller closes it, so a
 * page can put a `<script>` after it (only OFF_NETWORK_HTML does).
 *
 * Third caller: ORIGIN_DOWN_HTML (#2503), the CloudFront 502/503/504 page.
 * Fourth: INCONSISTENT_CLIENT_HTML, the client-hint mismatch block.
 *
 * Duplication with `app/global-error.tsx` is DELIBERATE (#2503 decision). That
 * boundary draws the same lockup with its own inline styles, and the two have
 * drifted (subtitle gray, headline face/size, alignment). They cannot share
 * code: this is a CFN template string in the `cdk/` package, that is a React
 * component in the Next app, with no import path between them, and neither may
 * depend on `app/globals.css` at its point of use. The edge pages (block,
 * rate limit, origin down) are kept consistent WITH EACH OTHER by this one
 * function; the app boundary is held to the brand tokens only. Revisit if a
 * shared, dependency-free package for both ever exists.
 */
const wafPage = (title: string, main: string): string =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"><title>${title}</title><style>
:root{color-scheme:light dark;--red:#B31B1B;--slate:#2c4f6e;--ink:#191919;--mut:#5a5f66;--bg:#fff;--chip:#fbf1ee;--line:rgba(0,0,0,.12)}
@media(prefers-color-scheme:dark){:root{--red:#e08585;--slate:#9dc0dd;--ink:#ededed;--mut:#a3a9b0;--bg:#151515;--chip:#241a1a;--line:rgba(255,255,255,.15)}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:400 15px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased}
.w{max-width:560px;margin:0 auto;padding:72px 24px 56px}
.m{border-bottom:1px solid var(--line);padding-bottom:20px;margin-bottom:48px}
.m b{display:block;font:600 22px/1.1 Georgia,"Times New Roman",serif;letter-spacing:-.005em;color:var(--red)}
.m span{display:block;margin-top:4px;font-size:11px;font-weight:600;letter-spacing:.12em;text-transform:uppercase;color:var(--mut)}
h1{margin:0 0 16px;font:600 34px/1.15 Georgia,"Times New Roman",serif;letter-spacing:-.01em}
p{margin:0 0 20px;color:var(--mut)}
dl{margin:36px 0;padding:16px 18px;background:var(--chip);border-left:3px solid var(--red);border-radius:4px}
dt{font-size:11px;font-weight:600;letter-spacing:.09em;text-transform:uppercase;color:var(--slate)}
dd{margin:6px 0 0;font:17px/1.4 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:var(--ink);word-break:break-all}
.n{margin:0;padding-top:20px;border-top:1px solid var(--line);font-size:13px}
a{color:var(--slate)}
@media(max-width:420px){.w{padding:44px 18px 36px}h1{font-size:27px}}
</style></head><body><main class="w">
${main}`;

const OFF_NETWORK_HTML = wafPage(
  "Coming soon - Scholars @ Weill Cornell Medicine",
  `<div class="m"><b>Scholars</b><span>Weill Cornell Medicine</span></div>
<h1>Coming soon</h1>
<p>Scholars @ Weill Cornell Medicine is not publicly available yet. While we finish testing, the site is open only to visitors on the Weill Cornell Medicine network.</p>
<dl><dt>Your IP address</dt><dd id="i" aria-live="polite" aria-label="Your IP address">Unavailable</dd></dl>
<p class="n"><span id="s">We could not detect your address. Email </span><a href="mailto:support@med.cornell.edu">support@med.cornell.edu</a><span id="e"> and tell us which network you are connecting from.</span></p>
</main><script>(function(){var d=document.getElementById("i"),s=document.getElementById("s"),e=document.getElementById("e"),st=0;
function bad(w){if(st)return;st=1;d.textContent="Unavailable";if(window.console)console.warn("edge-ip: "+w)}
d.textContent="Checking...";setTimeout(function(){bad("timeout")},4000);
fetch("${EDGE_IP_PATH}").then(function(r){return r.ok?r.text():Promise.reject("http "+r.status)}).then(function(t){t=(t||"").trim();if(!/^[0-9a-fA-F.:]{3,45}$/.test(t))return bad("shape");st=2;d.textContent=t;s.textContent="Already on campus or on the WCM VPN? Send the address above to ";e.textContent=" and we will get your network added."}).catch(bad);})();</script></body></html>`,
);

/**
 * Body for the `rate-limit` rule. NOT the off-network page: whoever sees this
 * tripped the per-IP cap, which means they are INSIDE the WCM allowlist -- the
 * priority-0 rule would have caught them first otherwise. Telling them they are
 * "outside the network" would be a flat lie, which is why this is a second body
 * rather than a reuse of `offNetwork`. No IP echo either: their address is not
 * the problem and `/edge-ip` should not grow callers.
 */
const RATE_LIMITED_HTML = wafPage(
  "Too many requests - Scholars @ Weill Cornell Medicine",
  `<div class="m"><b>Scholars</b><span>Weill Cornell Medicine</span></div>
<h1>Too many requests</h1>
<p>Scholars has paused requests from your network for a few minutes because it received an unusually large number of them. Access resumes on its own.</p>
<p class="n">If you're running an automated tool, please start from the <a href="/sitemap.xml">sitemap</a> and follow <code>robots.txt</code>. More in <a href="/about#automated-access">Automated access</a>.</p>
</main></body></html>`,
);

/**
 * Body for the client-hint mismatch rules. Generic on purpose: the page must
 * not tell a bot which check failed or what to fix. No contact line.
 */
const INCONSISTENT_CLIENT_HTML = wafPage(
  "Browser not recognized - Scholars @ Weill Cornell Medicine",
  `<div class="m"><b>Scholars</b><span>Weill Cornell Medicine</span></div>
<h1>Browser not recognized</h1>
<p>Scholars couldn't load this page in your browser. Try again in a standard, up-to-date browser with extensions that change how it identifies itself turned off.</p>
<p class="n">Automated tools: see <a href="/about#automated-access">Automated access</a>.</p>
</main></body></html>`,
);

/**
 * S3 key prefix for edge-served error pages (#2503). Its own prefix -- NOT
 * under `_next/static/`, whose 14-day lifecycle rule would expire the page and
 * whose behavior routes through `staticOriginGroup` (ALB fallback).
 */
const EDGE_ERROR_PREFIX = "_sps-errors/";
/** Object key (and, with a leading `/`, the viewer path) of the origin-down page. */
const ORIGIN_DOWN_KEY = `${EDGE_ERROR_PREFIX}origin-down.html`;

/**
 * Body CloudFront serves for 502/503/504 (#2503): the origin is unreachable --
 * no healthy ECS targets, the ALB itself failing, or an origin timeout. Served
 * from the static S3 bucket because the origin is, by definition, the thing
 * that is down. No IP echo: the visitor's address is irrelevant to an outage
 * and `/edge-ip` should not grow callers. No script, no external fetch. No
 * contact line: the feedback form is on the origin that is down, and the
 * service desk address does not go on public pages.
 */
const ORIGIN_DOWN_HTML = wafPage(
  "Temporarily unavailable - Scholars @ Weill Cornell Medicine",
  `<div class="m"><b>Scholars</b><span>Weill Cornell Medicine</span></div>
<h1>Temporarily unavailable</h1>
<p>Scholars @ Weill Cornell Medicine cannot be reached right now. This is usually brief - please try again in a few minutes.</p>
</main></body></html>`,
);

/** Props for {@link EdgeStack}. */
export interface EdgeStackProps extends StackProps {
  /** Resolved per-environment configuration. */
  readonly envConfig: SpsEnvConfig;
  /**
   * ARN of the AppStack GitHub Actions deploy role (`sps-deploy-<env>`). The
   * static-asset bucket grants this principal `s3:PutObject` (prefix-scoped) so
   * the deploy workflow can sync `.next/static` to S3. Passed as a string (not
   * the role handle) to keep the App -> Edge dependency one-directional; the
   * grant is a resource-based bucket-policy statement, so no identity policy is
   * mutated cross-stack.
   */
  readonly deployRoleArn: string;
}

/**
 * CfnWebACL plus `AssociationConfig.ChallengeJavascriptSdkInjection`.
 *
 * aws-cdk-lib 2.275 does not type the property, and `addPropertyOverride`
 * cannot express it: CDK's override merge deletes empty objects, and the
 * value CloudFormation wants is `{ CLOUDFRONT: {} }`. Adding it in
 * `renderProperties` bypasses that merge.
 * ponytail: delete this class and pass `associationConfig` once CDK types it.
 */
class SdkInjectingWebAcl extends wafv2.CfnWebACL {
  protected renderProperties(props: {
    [key: string]: unknown;
  }): { [key: string]: unknown } {
    return {
      ...super.renderProperties(props),
      AssociationConfig: {
        ChallengeJavascriptSdkInjection: { CLOUDFRONT: {} },
      },
    };
  }
}

/**
 * EdgeStack — CloudFront distribution fronting the SPS public ALB (B07 + B14).
 *
 * Implements the behaviors in `docs/cloudfront-cache-spec.md`. Four classes:
 *   1. One cacheable default behavior (custom `sps-default-rsc-*`, mirroring
 *      Managed-CachingOptimized) for the bulk of read-only HTML pages. Its
 *      edge `maxTtl` is clamped to 6h so a force-static page's bogus
 *      `s-maxage=31536000` cannot pin year-stale HTML at the edge (was 60s,
 *      against the /about "client-side exception": stale HTML -> rotated-out
 *      chunk 404 -> dead App Router bootstrap; the additive S3 static origin
 *      now keeps old chunks resolvable, and deploy.yml purges the edge). The default also gets a dedicated
 *      `sps-html-headers-*` policy overriding viewer `Cache-Control` to
 *      `max-age=0, must-revalidate`.
 *   2. A long-cache behavior for `/_next/static/*` (Managed-CachingOptimized):
 *      content-hashed, immutable build assets that MUST stay cached a year,
 *      independent of the 60s HTML ceiling above.
 *   3. Uncacheable behaviors (`Managed-CachingDisabled` + `Managed-AllViewer`)
 *      for writer routes, SSO endpoints, mutating internal endpoints, the
 *      health probe, telemetry, on-demand exports, and every query-string
 *      DYNAMIC route (search + the #634 Group A API/feedback/export routes).
 *      One carve-out: `/api/search*` keeps the uncacheable semantics but on
 *      the custom `sps-search-nostore-compress-*` policy (1s query-keyed
 *      TTL + gzip/brotli flags) so compression can fire — see the policy
 *      definition below and docs/cloudfront-cache-spec.md §Compression.
 *   4. Query-keyed CACHEABLE behaviors (#634 Group B) for the high-traffic
 *      ISR pages (profile, dept/center/division, topic-scholars) that read
 *      `searchParams`: a custom cache policy that keeps them edge-cacheable
 *      but puts the query string in the cache key and forwards it to the
 *      origin -- without forwarding cookies. These are `revalidate`-based
 *      (short `s-maxage`), so unlike the force-static pages they refresh
 *      within the revalidate window and need no `maxTtl` clamp.
 * The cache key on the default and the query-keyed behaviors both exclude
 * cookies and all headers beyond `Accept-Encoding` — the single most
 * important knob in the spec, since forwarding cookies on cacheable routes
 * would fragment the cache per session.
 *
 * Origin protection (plan D3): CloudFront-only access is enforced by a
 * shared-secret custom origin header `X-Origin-Verify`. CloudFront injects
 * the value via `Origin.customHeaders`; AppStack's public ALB listener
 * default-denies and only forwards when the header value matches. The
 * secret entry lives in SecretsStack and is rotated out-of-band.
 *
 * Custom domain (plan D2, bootstrap two-step): the distribution ships on
 * `*.cloudfront.net` by default. When `-c edgeCustomDomain=...` and
 * `-c edgeCertArn=...` are both supplied, the alias + ACM certificate
 * are attached. DNS / Route 53 / hosted-zone management is WCM ITS
 * lifecycle and stays out of this stack.
 *
 * Out of scope (plan D4 / D6): WAF lands with B26 #125; security headers
 * beyond HSTS land with B21 #120 by editing the response-headers policy
 * defined here.
 */
export class EdgeStack extends Stack {
  /** The CloudFront distribution. */
  public readonly distribution: cloudfront.Distribution;
  /** S3 bucket receiving CloudFront standard access logs. */
  public readonly logsBucket: s3.Bucket;

  constructor(scope: Construct, id: string, props: EdgeStackProps) {
    super(scope, id, props);

    const { envConfig } = props;
    const env = envConfig.envName;

    // ------------------------------------------------------------------
    // Origin shared-secret (plan D3).
    //
    // The secret entry is defined in SecretsStack (`scholars/${env}/edge/
    // origin-shared-secret`) and seeded out-of-band per ADR-008's hard
    // rule. CloudFront passes the value as a custom origin header on
    // every forwarded request; the public ALB listener denies anything
    // without the matching header. Without this header the public ALB
    // DNS would be a back-door bypass of every cache-behavior decision
    // (and any future WAF), since the DNS name is published nowhere but
    // is trivially discoverable.
    //
    // `SecretValue.secretsManager(name)` emits the FRIENDLY-NAME dynamic
    // reference (`{{resolve:secretsmanager:<name>:SecretString:::}}`);
    // `unsafeUnwrap()` returns that token, not the value, so the secret never
    // sits in the synthesized template. CloudFront + CloudFormation resolve it
    // at deploy time into the OriginCustomHeaders property.
    //
    // DO NOT use `Secret.fromSecretNameV2(...).secretValue` here: it emits a
    // PARTIAL-ARN reference (the ARN without the random `-xxxxxx` suffix) that
    // Secrets Manager rejects at deploy with ResourceNotFoundException -- the
    // same footgun fixed in AppStack (#431 blocker #5). It broke the first
    // Edge deploy (the secret existed; the reference form was wrong).
    // ------------------------------------------------------------------
    const originVerifyToken = SecretValue.secretsManager(
      `scholars/${env}/edge/origin-shared-secret`,
    ).unsafeUnwrap();

    // ------------------------------------------------------------------
    // S3 bucket for CloudFront standard access logs.
    //
    // CloudFront's standard logging requires the destination bucket to
    // allow ACL writes from the log delivery service. With S3's default
    // BucketOwnerEnforced ownership ACLs are rejected; opt the bucket
    // back to BUCKET_OWNER_PREFERRED so the legacy ACL grant lands and
    // log delivery succeeds. Logs are name-spaced under `cf/${env}/`.
    //
    // Bucket name is left unset so CFN generates a unique name; the
    // stack name (which carries `${env}` via the registration in
    // `cdk/bin/sps-infra.ts`) feeds into that generated name, satisfying
    // Footgun #3 without colliding across the staging+prod single-account
    // deployment.
    // ------------------------------------------------------------------
    this.logsBucket = new s3.Bucket(this, "LogsBucket", {
      objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_PREFERRED,
      encryption: s3.BucketEncryption.S3_MANAGED,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.RETAIN,
      lifecycleRules: [
        {
          id: `sps-cf-logs-expire-${env}`,
          enabled: true,
          expiration: Duration.days(90),
        },
      ],
    });

    // ------------------------------------------------------------------
    // Response-headers policy (plan D6).
    //
    // B21 #120 layers CSP / X-Frame-Options / Referrer-Policy on top.
    // HSTS is included here so the policy is non-empty (CloudFront
    // rejects a policy with no configured sections) and so the
    // distribution ships with at least one security header on day one.
    // ------------------------------------------------------------------
    const securityHeaders = new cloudfront.ResponseHeadersPolicy(
      this,
      "SecurityHeaders",
      {
        responseHeadersPolicyName: `sps-security-headers-${env}`,
        comment: `SPS security headers (${env}) -- HSTS + CORP; B21 layers CSP/XFO.`,
        securityHeadersBehavior: {
          strictTransportSecurity: {
            accessControlMaxAge: Duration.days(730),
            includeSubdomains: true,
            override: true,
          },
          // The S3-served `/_next/static/*` assets otherwise carry no nosniff
          // (ZAP baseline 2026-11-04). `override: false` keeps the app's own
          // value on Next-served responses.
          contentTypeOptions: { override: false },
        },
        // #1945: `/_next/static/*` is served from S3 (#700), so it never
        // passes through `withSecurityHeaders()` and carried no
        // Cross-Origin-Resource-Policy. `same-site` matches what the app
        // stamps on every Next-served response (#2911). `override: false` so
        // any origin-supplied value (the ALB fallback, the other behaviors
        // sharing this policy) wins and the two can never disagree.
        customHeadersBehavior: {
          customHeaders: [
            {
              header: "Cross-Origin-Resource-Policy",
              value: "same-site",
              override: false,
            },
            // Same value as lib/security-headers.ts, for the S3-served assets.
            {
              header: "Permissions-Policy",
              value: "camera=(), microphone=(), geolocation=(), browsing-topics=()",
              override: false,
            },
          ],
        },
      },
    );

    // ------------------------------------------------------------------
    // HTML response-headers policy (default behavior only).
    //
    // Next.js stamps `Cache-Control: s-maxage=31536000` on force-static HTML
    // (revalidate=false pages such as /about). `s-maxage` is a SHARED-cache
    // directive that is only ever correct for content-hashed assets, never for
    // the HTML documents that REFERENCE them: an HTML page cached for a year
    // keeps pointing at `/_next/static/chunks/main-app-<hash>.js` long after a
    // redeploy rotates that hash and the old file 404s -> the App Router
    // bootstrap fails to load -> "Application error: a client-side exception."
    //
    // Two knobs fix this without a deploy-time invalidation:
    //   1. The default cache policy below clamps the EDGE TTL to 6h, and
    //      deploy.yml purges the edge after every rollout.
    //   2. This policy overrides the VIEWER Cache-Control to `max-age=0,
    //      must-revalidate` so browsers revalidate too. Response-headers
    //      policies are applied to the viewer-facing response AFTER CloudFront's
    //      own caching decision, so this does NOT affect the edge TTL.
    //
    // Carries the same HSTS as `securityHeaders` so HTML keeps the security
    // header. Applied to the DEFAULT behavior only -- `/_next/static/*` keeps
    // `securityHeaders` (immutable assets must stay long-cached in the browser),
    // and the #634 Group B ISR pages keep `securityHeaders` too: they are
    // `revalidate`-based (short `s-maxage`), so their edge copy refreshes within
    // the revalidate window and is not vulnerable to the year-long staleness.
    // ------------------------------------------------------------------
    const htmlHeaders = new cloudfront.ResponseHeadersPolicy(
      this,
      "HtmlHeaders",
      {
        responseHeadersPolicyName: `sps-html-headers-${env}`,
        comment: `SPS HTML headers (${env}) -- HSTS + no-store Cache-Control so HTML never outlives a deploy.`,
        securityHeadersBehavior: {
          strictTransportSecurity: {
            accessControlMaxAge: Duration.days(730),
            includeSubdomains: true,
            override: true,
          },
        },
        customHeadersBehavior: {
          customHeaders: [
            {
              header: "Cache-Control",
              value: "public, max-age=0, must-revalidate",
              override: true,
            },
          ],
        },
      },
    );

    // ------------------------------------------------------------------
    // Origin (plan D7).
    //
    // HTTP-only on port 80 -- the public ALB has no TLS listener today
    // (PRODUCTION_ADDENDUM § Two-ALB topology; one-PR exposure window
    // accepted at launch). CloudFront-to-origin TLS is the follow-on
    // once the cert lifecycle is in place.
    //
    // customHeaders carries the X-Origin-Verify shared secret; the
    // listener-rule edit in AppStack admits only requests matching it.
    // ------------------------------------------------------------------
    // Item-3 pass 2b: point the origin at the public-ALB DNS name AppStack
    // publishes to SSM (pass 1) instead of the cross-stack ALB handle — severs the
    // App→Edge FnGetAtt DNSName import (edge 8) that would lock the flip (the
    // public ALB replaces onto the shared VPC). `HttpOrigin` defaults to
    // HTTPS_ONLY, so HTTP_ONLY + httpPort:80 stay explicit; every other origin
    // prop is left default (byte-identical to the LoadBalancerV2Origin, which
    // injected none). The X-Origin-Verify header is the whole origin-protection
    // contract — the ALB listener default-denies 403 and forwards only the
    // matching secret — and is unchanged.
    // #1507 -- when edgeOriginCertArn is seeded, CloudFront talks HTTPS to a
    // custom origin hostname the public ALB's :443 listener presents a cert for
    // (the ALB DNS name can't carry a public cert). Otherwise it stays HTTP_ONLY
    // on the ALB DNS name (today's behavior). The X-Origin-Verify shared-secret
    // origin-protection contract is unchanged on both paths.
    //
    // The cert alone is NOT enough to flip this leg: it also needs the origin
    // hostname to resolve to the ALB in DNS, and synth cannot see DNS. So the
    // flip is gated on BOTH -- the cert (AppStack adds the :443 listener) and a
    // non-empty hostname (the operator's assertion that the record is cut). That
    // lets the ALB :443 listener land for a NetScaler front, which dials the ALB
    // directly, without dragging CloudFront's origin onto a hostname that does
    // not yet resolve. Seeding only the cert keeps this leg byte-identical.
    // Origin Shield (2026-11-23): every POP's miss funnels through one
    // regional cache in the app's region, so a page renders once per edge TTL
    // instead of once per POP. Scrapers spread across 80+ POPs made nearly
    // every profile request a cold miss.
    const ORIGIN_SHIELD_REGION = "us-east-1";
    const originHttps =
      envConfig.edgeOriginCertArn.length > 0 && envConfig.edgeOriginHostname.length > 0;
    const origin = originHttps
      ? new origins.HttpOrigin(envConfig.edgeOriginHostname, {
          protocolPolicy: cloudfront.OriginProtocolPolicy.HTTPS_ONLY,
          httpsPort: 443,
          originSslProtocols: [cloudfront.OriginSslPolicy.TLS_V1_2],
          originShieldRegion: ORIGIN_SHIELD_REGION,
          customHeaders: {
            "X-Origin-Verify": originVerifyToken,
          },
        })
      : new origins.HttpOrigin(
          ssm.StringParameter.valueForStringParameter(
            this,
            `/sps/${env}/app/public-alb-dns`,
          ),
          {
            protocolPolicy: cloudfront.OriginProtocolPolicy.HTTP_ONLY,
            httpPort: 80,
            originShieldRegion: ORIGIN_SHIELD_REGION,
            customHeaders: {
              "X-Origin-Verify": originVerifyToken,
            },
          },
        );

    // ------------------------------------------------------------------
    // Static-asset S3 origin (Layer 2 of the /about chunk-404 fix).
    //
    // The default behavior's 60s HTML clamp bounds *stale HTML*, but the Next
    // standalone server still bakes `.next/static` into the container image, so
    // a deploy that rolls the ECS task set deletes the old build's
    // content-hashed chunks -- a browser holding HTML from just before the
    // deploy can still 404 a chunk. Serving `/_next/static/*` from an S3 bucket
    // that the deploy writes ADDITIVELY (no `--delete`, see deploy.yml) makes
    // old hashes survive every deploy, so they never 404.
    //
    // Private bucket + OAC (CloudFront signs requests; no public access, no
    // ACLs). Name is CFN-generated (no `bucketName`) so it inherits the
    // stack-name prefix and satisfies Footgun #3 without colliding across the
    // staging+prod single-account deployment. 14-day lifecycle on the asset
    // prefix sweeps hashes long after any HTML referencing them has aged out of
    // the 60s edge cache and every browser tab has been refreshed.
    // ------------------------------------------------------------------
    const staticBucket = new s3.Bucket(this, "StaticAssetsBucket", {
      encryption: s3.BucketEncryption.S3_MANAGED,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.RETAIN,
      lifecycleRules: [
        {
          id: `sps-static-assets-expire-${env}`,
          enabled: true,
          prefix: "_next/static/",
          expiration: Duration.days(14),
        },
      ],
    });

    // Resource-based grant: the deploy role (AppStack) writes hashed assets
    // under `_next/static/` only -- PutObject prefix-scoped, plus ListBucket so
    // `aws s3 sync` (no `--delete`) can skip already-uploaded objects. NO
    // DeleteObject: the sync is additive by design. Granting via the bucket
    // policy (not the role's identity policy) keeps the App -> Edge dependency
    // one-directional.
    const deployPrincipal = new iam.ArnPrincipal(props.deployRoleArn);
    staticBucket.addToResourcePolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        principals: [deployPrincipal],
        actions: ["s3:PutObject"],
        resources: [staticBucket.arnForObjects("_next/static/*")],
      }),
    );
    staticBucket.addToResourcePolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        principals: [deployPrincipal],
        actions: ["s3:ListBucket", "s3:GetBucketLocation"],
        resources: [staticBucket.bucketArn],
      }),
    );

    // `/_next/static/*` origin: S3 (OAC) primary, ALB fallback. The origin
    // group fails over to the Next server's baked-in `.next/static` on a 403
    // (OAC GetObject on a missing key -> AccessDenied) or 404, so the asset is
    // ALWAYS resolvable even if S3 is momentarily incomplete -- e.g. the window
    // between deploying this EdgeStack (flipping the behavior to S3) and the
    // first app deploy that populates the bucket. That failover is what makes
    // the two-mechanism rollout (manual Edge deploy + CI app deploy) safe.
    const staticS3Origin = origins.S3BucketOrigin.withOriginAccessControl(staticBucket);
    const staticOriginGroup = new origins.OriginGroup({
      primaryOrigin: staticS3Origin,
      fallbackOrigin: origin,
      fallbackStatusCodes: [403, 404],
    });

    // ------------------------------------------------------------------
    // #2503 -- branded origin-down page, written into the static bucket by
    // THIS stack so it exists before `errorResponses` points at it (the
    // distribution takes an explicit dependency on the write, below). A
    // missing object would 403 at the S3 origin, and a 403 on the error
    // page means CloudFront falls back to its stock page -- silently, and
    // only during a real outage.
    //
    // A single-object PutObject custom resource rather than BucketDeployment:
    // BucketDeployment grants its handler `grantReadWrite` on the WHOLE
    // bucket (incl. DeleteObject on `_next/static/*`), which the additive
    // asset sync exists to avoid. This handler can PutObject under
    // `_sps-errors/*` and nothing else, so it cannot touch, prune, or delete
    // a build asset. No onDelete: removing this construct leaves the object
    // (harmless; the bucket is RETAIN anyway).
    //
    // Read access needs no new grant: the OAC statement CDK adds for
    // `staticS3Origin` already allows this distribution s3:GetObject on the
    // bucket's objects. The deploy role's PutObject stays `_next/static/*`.
    // ------------------------------------------------------------------
    const putOriginDownPage = {
      service: "S3",
      action: "putObject",
      parameters: {
        Bucket: staticBucket.bucketName,
        Key: ORIGIN_DOWN_KEY,
        Body: ORIGIN_DOWN_HTML,
        ContentType: "text/html; charset=utf-8",
        // Edge copy refreshes within 5 min of a copy change; the page is
        // only fetched on a 5xx, so this is S3 load during an outage, not
        // a staleness concern.
        CacheControl: "public, max-age=300",
      },
      physicalResourceId: cr.PhysicalResourceId.of(`sps-origin-down-page-${env}`),
    };
    // Explicit log group for the provider Lambda (the same convention as
    // OncallRelayLogGroup / EdgeOriginProbeLogGroup), NOT the legacy
    // `logRetention` prop, which adds a second custom-resource Lambda + Role.
    // Without it the provider logs to a CDK-default group with no expiry. No
    // fixed name: the provider is a SingletonFunction with a generated name.
    // Changing only the provider's logging config does not touch this
    // resource's properties, so it does not re-run the putObject.
    const originDownPageLogGroup = new logs.LogGroup(this, "OriginDownPageLogGroup", {
      retention: logs.RetentionDays.ONE_MONTH,
    });
    const originDownPage = new cr.AwsCustomResource(this, "OriginDownPage", {
      onCreate: putOriginDownPage,
      onUpdate: putOriginDownPage,
      installLatestAwsSdk: false,
      logGroup: originDownPageLogGroup,
      policy: cr.AwsCustomResourcePolicy.fromStatements([
        new iam.PolicyStatement({
          effect: iam.Effect.ALLOW,
          actions: ["s3:PutObject"],
          resources: [staticBucket.arnForObjects(`${EDGE_ERROR_PREFIX}*`)],
        }),
      ]),
    });

    // ------------------------------------------------------------------
    // Custom domain + ACM certificate (plan D2, bootstrap two-step).
    //
    // Alias + cert now come from committed config (#1506) so a bare
    // `cdk deploy` no longer strips them; a `-c edgeCustomDomain/edgeCertArn`
    // flag still overrides. Both must resolve for the alias to attach;
    // otherwise the distribution ships on `*.cloudfront.net`. ACM certs
    // for CloudFront must live in us-east-1, which is also the primary
    // region -- no `crossRegionReferences` needed.
    // ------------------------------------------------------------------
    const customDomain =
      (this.node.tryGetContext("edgeCustomDomain") as string | undefined) ??
      envConfig.edgeCustomDomain;
    const certArn =
      (this.node.tryGetContext("edgeCertArn") as string | undefined) ??
      envConfig.edgeCertArn;
    const viewerCert =
      customDomain && certArn
        ? acm.Certificate.fromCertificateArn(this, "ViewerCert", certArn)
        : undefined;
    // Extra hosts that only ever 301 to `customDomain` (#945). Attached only
    // alongside a real alias + cert, since the cert must cover them.
    const aliasDomains = viewerCert ? (envConfig.edgeAliasDomains ?? []) : [];

    // ------------------------------------------------------------------
    // Cache + origin request policies (plan D5).
    //
    // Default behavior uses a custom policy (`defaultRscCache`) that
    // mirrors `Managed-CachingOptimized` (URL-keyed, Accept-Encoding in
    // the cache key, no Cookie) but additionally keys on the Next.js App
    // Router RSC headers -- see the policy below for why. The spec's
    // `Accept` / `Accept-Language` allowlist is documented but unused by
    // any route (no Vary on content negotiation, no i18n) so it is left
    // out of the key.
    //
    // Uncacheable behaviors use `Managed-CachingDisabled` plus
    // `Managed-AllViewer` so writer / SSO / mutating routes get the
    // full request (cookies, query strings, headers) at the origin.
    // ------------------------------------------------------------------
    const cachingDisabled = cloudfront.CachePolicy.CACHING_DISABLED;
    const allViewer = cloudfront.OriginRequestPolicy.ALL_VIEWER;

    // #866 internal-viewer origin request policy. ALL_VIEWER forwards every
    // cookie / query string / viewer header but NOT the CloudFront-generated
    // CloudFront-* headers, so the on-network signal cannot read the true
    // viewer IP under plain ALL_VIEWER. This policy adds CloudFront-Viewer-Address
    // to the forwarded set so the #866 internal-viewer check can match the source
    // IP against INTERNAL_VIEWER_CIDRS. Applied to EXACTLY two uncacheable
    // behaviors below -- "/api/profile/*" (the reveal) and "/api/export/*" (so the
    // roster export can read the viewer IP) -- every other uncacheable behavior
    // keeps plain ALL_VIEWER. Name/description ASCII-only (#401).
    const internalViewerOrp = new cloudfront.OriginRequestPolicy(
      this,
      "InternalViewerOrp",
      {
        originRequestPolicyName: `sps-internal-viewer-${env}`,
        comment: `SPS internal-viewer (${env}) -- ALL_VIEWER plus CloudFront-Viewer-Address (#866).`,
        headerBehavior: cloudfront.OriginRequestHeaderBehavior.all(
          "CloudFront-Viewer-Address",
        ),
        cookieBehavior: cloudfront.OriginRequestCookieBehavior.all(),
        queryStringBehavior: cloudfront.OriginRequestQueryStringBehavior.all(),
      },
    );
    // Per-path override: these uncacheable behaviors get internalViewerOrp instead
    // of plain allViewer so the on-network signal can read the viewer IP (#866).
    // Every other uncacheable behavior defaults to allViewer.
    const orpOverrides: ReadonlyMap<string, cloudfront.IOriginRequestPolicy> =
      new Map([
        ["/api/profile/*", internalViewerOrp],
        ["/api/export/*", internalViewerOrp],
      ]);

    // Compression-enabling policy for `/api/search*`. Managed-CachingDisabled
    // hard-codes gzip/brotli support OFF, so the behavior's `compress: true`
    // never fires and the search API ships raw (measured 177.7 KB for a
    // publications-tab response that gzips to ~20-30 KB). CloudFront only
    // compresses responses it can store: the search routes send NO
    // Cache-Control header, so with defaultTtl 0 the response is uncacheable
    // and CloudFront skips compression too (verified empirically on staging
    // 2026-07-02 -- policy live, compress on, still identity encoding).
    // defaultTtl/maxTtl 1s makes the header-less response cacheable for <=1s,
    // which is what lets compression fire; a 1-second, full-query-keyed cache
    // on a public read-only API is deliberate and harmless. Query strings ALL
    // go in the cache key -- they are forwarded by AllViewer regardless --
    // and cookies / headers stay out of the key, same as the managed policy.
    // Key shape mirrors `queryKeyedCache` below where applicable.
    const searchApiNoStoreCompressible = new cloudfront.CachePolicy(
      this,
      "SearchApiNoStoreCompressible",
      {
        cachePolicyName: `sps-search-nostore-compress-${env}`,
        comment: `SPS search API (${env}) -- 1s query-keyed TTL plus gzip/brotli support so compress fires.`,
        queryStringBehavior: cloudfront.CacheQueryStringBehavior.all(),
        cookieBehavior: cloudfront.CacheCookieBehavior.none(),
        headerBehavior: cloudfront.CacheHeaderBehavior.none(),
        enableAcceptEncodingGzip: true,
        enableAcceptEncodingBrotli: true,
        minTtl: Duration.seconds(0),
        defaultTtl: Duration.seconds(1),
        maxTtl: Duration.seconds(1),
      },
    );
    // Person-popover context: public, cookie-free JSON keyed entirely by the
    // path cwid + query string. The route sends `s-maxage=300` on a complete
    // response and `no-store` on a degraded one or an error, so the origin
    // decides; defaultTtl 0 keeps any header-less response uncached and maxTtl
    // caps a hide/takedown's hover lag at 5 minutes. Hover latency (2026-10-02):
    // every hover by every user previously went to the origin and Aurora.
    const popoverContextCache = new cloudfront.CachePolicy(this, "PopoverContextCache", {
      cachePolicyName: `sps-popover-context-${env}`,
      comment: `SPS person-popover context (${env}) -- origin-driven TTL up to 5 min, query-keyed, no cookies.`,
      queryStringBehavior: cloudfront.CacheQueryStringBehavior.all(),
      cookieBehavior: cloudfront.CacheCookieBehavior.none(),
      headerBehavior: cloudfront.CacheHeaderBehavior.none(),
      enableAcceptEncodingGzip: true,
      enableAcceptEncodingBrotli: true,
      minTtl: Duration.seconds(0),
      defaultTtl: Duration.seconds(0),
      maxTtl: Duration.seconds(300),
    });
    // Enterprise Directory profile list (GET /api/scholars, #3889): a bearer
    // API. CloudFront forwards `Authorization` to the origin ONLY when it is in
    // the cache key, and a policy can carry headers only with a non-zero TTL,
    // so maxTtl is 1s. The route answers `private, no-store`, so nothing is
    // stored; the token in the key would keep callers apart even if it were.
    const bearerApiNoStore = new cloudfront.CachePolicy(this, "BearerApiNoStore", {
      cachePolicyName: `sps-bearer-api-nostore-${env}`,
      comment: `SPS bearer-token API (${env}) -- forwards Authorization; origin no-store.`,
      queryStringBehavior: cloudfront.CacheQueryStringBehavior.none(),
      cookieBehavior: cloudfront.CacheCookieBehavior.none(),
      headerBehavior: cloudfront.CacheHeaderBehavior.allowList("Authorization"),
      enableAcceptEncodingGzip: true,
      enableAcceptEncodingBrotli: true,
      minTtl: Duration.seconds(0),
      defaultTtl: Duration.seconds(0),
      maxTtl: Duration.seconds(1),
    });
    // Per-path cache-policy override (mirrors `orpOverrides`): only these
    // paths swap off Managed-CachingDisabled; every other uncacheable behavior
    // keeps it.
    const cachePolicyOverrides: ReadonlyMap<string, cloudfront.ICachePolicy> = new Map([
      ["/api/search*", searchApiNoStoreCompressible],
      ["/api/scholars/*/popover-context", popoverContextCache],
      ["/api/scholars", bearerApiNoStore],
    ]);

    // Next.js App Router serves two representations at the SAME URL: the
    // full HTML document (a hard navigation / refresh) and the React
    // Flight payload (a soft navigation -- a `<Link>` click), told apart
    // only by the `RSC` request header (`Next-Router-Prefetch` additionally
    // marks a prefetch). A URL-only cache key (Managed-CachingOptimized)
    // caches whichever it sees first and serves it to both: a soft
    // navigation then receives a `text/html` body the client router cannot
    // apply, so the click silently does nothing (e.g. the "About these
    // disclosures" cross-page link). Keying on these two headers -- and
    // CloudFront forwards cache-key headers to the origin, so the app
    // returns the matching representation -- splits the cache into a
    // document variant plus the Flight variants (navigation, prefetch,
    // segment prefetch), further separated by `_rsc` below.
    // `Next-Router-State-Tree` / `Next-Url` are keyed as well (below): the
    // `_rsc` param already hashes both, so keying them adds no cache
    // fragmentation beyond `_rsc` -- and the origin must SEE them, or its
    // recomputed hash differs from the client's and every Flight request
    // takes an extra 307 hop (measured on staging after #2962: 197 of 393
    // RSC responses on one /search load were that hop). Document requests
    // carry neither header, so static-page HTML caching is unaffected.
    //
    // Next 16 cache-busting param: the client router appends
    // `?_rsc=<hash>` to every Flight request, where the hash is computed from
    // Next-Router-Prefetch, Next-Router-Segment-Prefetch,
    // Next-Router-State-Tree and Next-Url. The origin (base-server.js)
    // recomputes it and, on a mismatch -- including a MISSING `_rsc` --
    // 307s to the same URL with the expected `_rsc`. A cache policy that
    // drops `_rsc` from the key also drops it from the origin request, so
    // every prefetch 307-looped to the browser's 20-redirect cap (21 requests
    // per link, ~290 per /search load, tripping the WAF per-IP rate limit).
    // Both cacheable page policies below therefore key on `_rsc`. That is
    // Next's intended design: `_rsc` IS the hash of the router headers, so it
    // separates the per-context variants without keying on Next-Url /
    // State-Tree directly. `Next-Router-Segment-Prefetch` joins the header
    // key so origin receives it (a segment prefetch must get the segment
    // payload) and the variant is cached separately.
    const rscCacheKeyHeaders = [
      "RSC",
      "Next-Router-Prefetch",
      "Next-Router-Segment-Prefetch",
      "Next-Router-State-Tree",
      "Next-Url",
    ];
    const RSC_CACHE_BUST_PARAM = "_rsc";
    const defaultRscCache = new cloudfront.CachePolicy(this, "DefaultRscCache", {
      cachePolicyName: `sps-default-rsc-${env}`,
      comment: `SPS default cache (${env}) -- Managed-CachingOptimized plus RSC header keying so App Router soft navigation works.`,
      // Only Next's `_rsc` cache-busting param (see above); every other query
      // param stays stripped, as under Managed-CachingOptimized. A plain HTML
      // document request carries no `_rsc`, so it keeps one cache entry.
      queryStringBehavior: cloudfront.CacheQueryStringBehavior.allowList(
        RSC_CACHE_BUST_PARAM,
      ),
      cookieBehavior: cloudfront.CacheCookieBehavior.none(),
      headerBehavior: cloudfront.CacheHeaderBehavior.allowList(
        ...rscCacheKeyHeaders,
      ),
      enableAcceptEncodingGzip: true,
      enableAcceptEncodingBrotli: true,
      // Clamp the EDGE TTL to 60s. The default behavior serves HTML documents
      // (the force-static pages such as /about, plus sitemap/OG/misc). Next
      // stamps force-static HTML with `s-maxage=31536000`; `maxTtl` is the
      // ceiling CloudFront will honor, so that bogus year collapses to 60s here
      // -- a bad deploy (rotated chunk hashes the year-cached HTML still points
      // at) self-corrects within a minute instead of persisting for up to a
      // year. Immutable assets are NOT affected: `/_next/static/*` has its own
      // long-cache behavior (CachingOptimized) added below. `defaultTtl` 60s
      // bounds header-less responses to the same ceiling; `minTtl` 0 so a
      // `no-store`/`private` page is never force-cached.
      //
      // 2026-11-23: raised from 60s to 6h (profile pages, /{slug}, live here
      // and send `s-maxage=21600`). At 60s, scraper traffic spread over ~8.4k
      // profiles x 80+ POPs was ~157k origin renders/day and the p99 alarm.
      // Safe because old chunks stay resolvable (additive S3 static origin),
      // edits and the nightly ETL purge the edge (cdn_invalidation), and
      // deploy.yml purges `/*` after each rollout.
      minTtl: Duration.seconds(0),
      defaultTtl: Duration.seconds(60),
      maxTtl: Duration.hours(6),
    });

    // Each entry: [pathPattern, allowedMethods]. Order matters because
    // CloudFront evaluates path patterns top-down -- specific must
    // precede general. Spec § Behaviors #1..#8 map to this list in
    // the exact same order.
    //
    // Methods: CloudFront's AllowedMethods enum exposes three values
    // (ALLOW_GET_HEAD, ALLOW_GET_HEAD_OPTIONS, ALLOW_ALL). The spec
    // calls for GET+HEAD+OPTIONS+POST on auth and analytics, and
    // GET+HEAD+OPTIONS+PUT+POST+PATCH+DELETE on /api/edit*; both
    // collapse to ALLOW_ALL. Cache policy CACHING_DISABLED already
    // prevents POST responses from being cached, and ALL_VIEWER
    // forwards the full request.
    const uncacheableBehaviors: ReadonlyArray<[string, cloudfront.AllowedMethods]> = [
      ["/api/edit*", cloudfront.AllowedMethods.ALLOW_ALL],
      // `/api/impersonation*` (#637 "View as"): the start/stop POST + DELETE and
      // the `?q=&kind=` candidates GET all need cookies + the query string
      // forwarded and the non-GET methods allowed. Same shape as `/api/edit*`,
      // placed right after it so the #490/#624 query-strip and the POST-403
      // edge guards both stay satisfied. No public route begins with
      // "impersonation", so the broad glob is safe.
      ["/api/impersonation*", cloudfront.AllowedMethods.ALLOW_ALL],
      // `/edit*`, NOT `/edit/*`: the bare `/edit` self-editor route must also
      // forward cookies. `/edit/*` does not match `/edit` (no trailing slash),
      // so a bare `/edit` request falls to the cacheable default behavior, which
      // strips the session cookie -> the SSO gate sees no session -> redirect
      // loop. Mirrors `/api/edit*` above. No public route begins with "edit",
      // so the broader glob is safe.
      ["/edit*", cloudfront.AllowedMethods.ALLOW_GET_HEAD_OPTIONS],
      ["/api/auth/*", cloudfront.AllowedMethods.ALLOW_ALL],
      ["/api/revalidate*", cloudfront.AllowedMethods.ALLOW_ALL],
      ["/api/health/*", cloudfront.AllowedMethods.ALLOW_GET_HEAD_OPTIONS],
      ["/api/analytics", cloudfront.AllowedMethods.ALLOW_ALL],
      // `/api/export/*` -- the publications export (`/api/export/publications/
      // <granularity>`) is a POST handler (large filter body), `force-dynamic`,
      // `Cache-Control: no-store`. ALLOW_ALL, not GET-only: the GET-only form
      // 403'd the POST at the edge so the export never worked through
      // CloudFront. CachingDisabled still prevents any caching.
      ["/api/export/*", cloudfront.AllowedMethods.ALLOW_ALL],
      // `/api/csp-report` -- the CSP `report-uri` / `report-to` collector
      // (lib/security-headers.ts). Browsers POST violation reports here; the
      // cacheable default allows only GET/HEAD/OPTIONS, so every report was
      // 403'd at the edge and silently dropped. ALLOW_ALL.
      ["/api/csp-report", cloudfront.AllowedMethods.ALLOW_ALL],
      // `/api/nih-resolve` -- POST batch resolver fired from profile / funding
      // pages (lib/use-nih-resolve.ts) after first paint. Falls to the default
      // GET-only behavior -> every resolve 403'd at the edge -> NIH award
      // links silently fail to resolve on live profiles. ALLOW_ALL.
      ["/api/nih-resolve", cloudfront.AllowedMethods.ALLOW_ALL],
      // `/api/feedback/submit` -- POST from the feedback form
      // (components/feedback/feedback-form.tsx). Same default GET-only 403;
      // breaks feedback submission once FEEDBACK_BADGE_ENABLED is on. ALLOW_ALL.
      ["/api/feedback/submit", cloudfront.AllowedMethods.ALLOW_ALL],
      // `/api/search*` (covers `/api/search` AND `/api/search/suggest`): the
      // search API is a query-string-dependent dynamic GET (`export const
      // dynamic = "force-dynamic"`). Without an explicit behavior it falls to
      // the cacheable default, whose Managed-CachingOptimized policy excludes
      // the query string from the cache key -- so CloudFront BOTH strips `?q=`
      // before the origin sees it (every request degrades to a match_all over
      // the whole corpus) AND caches the first response for every subsequent
      // query. AllViewer forwards the full query string; the cache policy is
      // the custom `searchApiNoStoreCompressible` above (same never-cache
      // TTLs, but with gzip/brotli support ON so the large JSON compresses),
      // via `cachePolicyOverrides` -- not Managed-CachingDisabled.
      ["/api/search*", cloudfront.AllowedMethods.ALLOW_GET_HEAD_OPTIONS],
      // `/search*` -- the user-facing search PAGE (SSR, `force-dynamic`). Same
      // failure mode as `/api/search*` but it was never given an explicit
      // behavior, so the page falls to the cacheable default whose
      // Managed-CachingOptimized policy excludes the query string from the cache
      // key: CloudFront strips `?q` before the origin (the page renders the
      // query-less "browse all" default -- all ~8,937 people, with an empty
      // search box) AND caches that one response for every query (#624).
      // CachingDisabled + AllViewer forwards the full query string and never
      // caches; #632 already made the origin render sub-0.5s so there is no
      // caching benefit to preserve.
      ["/search*", cloudfront.AllowedMethods.ALLOW_GET_HEAD_OPTIONS],

      // ----------------------------------------------------------------
      // #634 Group A -- query-string-dependent DYNAMIC routes that must
      // NEVER cache (same treatment as `/api/search*` / `/search*`).
      // Each reads `searchParams` at a `force-dynamic` origin; without an
      // explicit behavior they fall to the cacheable default whose
      // Managed-CachingOptimized policy strips the query string (#490/#624
      // root cause) AND caches one query-less response for everyone.
      // CachingDisabled + AllViewer forwards the full request (cookies +
      // query string + headers) and never caches. All are GET-only; their
      // form POSTs (where any) go to separate `/api/*` routes already
      // covered above.
      // ----------------------------------------------------------------
      // SSO-gated directory typeahead -- reads `q` / `cwids` AND the session
      // cookie, so it needs AllViewer (cookies) not just the query string.
      ["/api/directory/people", cloudfront.AllowedMethods.ALLOW_GET_HEAD_OPTIONS],
      // RePORTER click-through proxy -- reads `cwid` / `profile_id`, 302s.
      ["/api/nih-portfolio", cloudfront.AllowedMethods.ALLOW_GET_HEAD_OPTIONS],
      // Enterprise Directory profile list (#3889) -- bearer-gated; forwards
      // `Authorization` via `bearerApiNoStore` (cachePolicyOverrides).
      ["/api/scholars", cloudfront.AllowedMethods.ALLOW_GET_HEAD_OPTIONS],
      // Person-popover context -- reads `surface` + `context*` params. Cached
      // briefly via `popoverContextCache` (cachePolicyOverrides), not disabled.
      ["/api/scholars/*/popover-context", cloudfront.AllowedMethods.ALLOW_GET_HEAD_OPTIONS],
      // Method-badge representative-paper hover (#967 §7) -- `force-dynamic`,
      // `no-store`, reads `?family=` to resolve the family's exemplar pub.
      // Unlisted it falls to the cacheable default, whose query allow-list omits
      // `family`, so the param would be stripped before the origin and the hover
      // would always come back empty. AllViewer forwards it. GET-only (a read).
      ["/api/scholar/*/method-exemplar", cloudfront.AllowedMethods.ALLOW_GET_HEAD_OPTIONS],
      // Funding-row representative grants (the search card's Funding row) -- `force-dynamic`,
      // `no-store`, reads `?q=` to resolve the scholar's topic-matching grants for the
      // "Key funding" disclosure. Same shape as `/api/scholar/*/method-exemplar`: unlisted
      // it falls to the cacheable default whose per-route query allow-list omits `q`, so
      // the param is stripped before the origin and the row never shows. AllViewer
      // forwards it. GET-only (a read).
      ["/api/scholar/*/grants", cloudfront.AllowedMethods.ALLOW_GET_HEAD_OPTIONS],
      // Topic publication feed -- reads `sort`/`filter`/`subtopic`/`tier`/`page`
      // and (TAXONOMY_SCHOLAR_CARDS) `cwid`. Never cached, so the per-scholar
      // filter needs no cache-key change.
      ["/api/topics/*/publications", cloudfront.AllowedMethods.ALLOW_GET_HEAD_OPTIONS],
      // Topic grants and trials feed (TOPIC_FEED_GRANTS_TRIALS) -- reads `kind`/
      // `sort`/`tier`/`subtopic`/`cwid`/`page`/`limit`. Same shape as the
      // publication feed above: unlisted it falls to the cacheable default,
      // which strips the query string. GET-only (a read).
      ["/api/topics/*/activity", cloudfront.AllowedMethods.ALLOW_GET_HEAD_OPTIONS],
      // Method (cross-scholar family) publication feed -- reads `sort`/`filter`/
      // `page` (#824), `entity` (#1166), `cwid` (TAXONOMY_SCHOLAR_CARDS),
      // `limit` (TAXONOMY_FEED_LOAD_MORE) and `service` (METHOD_SERVICES). Same shape as
      // `/api/topics/*/publications`. The glob also covers the category-wide
      // feed `/api/methods/<sc>/all/publications` (TAXONOMY_FEED_LOAD_MORE),
      // which sits at this depth on purpose so it needs no behavior of its own.
      ["/api/methods/*/*/publications", cloudfront.AllowedMethods.ALLOW_GET_HEAD_OPTIONS],
      // Org-unit (dept/division) method-facet roster -- `force-dynamic`,
      // `no-store`, reads repeatable `?method=` (+ `?page=`) for the #974 Phase 2
      // facet. Unlisted it falls to the cacheable default, whose query allow-list
      // omits `method`, so the filter would be stripped before the origin. AllViewer
      // forwards it. GET-only (a read).
      ["/api/units/*/*/members", cloudfront.AllowedMethods.ALLOW_GET_HEAD_OPTIONS],
      // `/api/profile/*` -- the #866 internal-viewer reveal endpoint. MUST have an
      // explicit uncacheable behavior: an unlisted `/api/profile/*` path falls to
      // the cacheable default, which would cache one viewer's reveal (incl. the
      // sensitive live-animal-model families) and serve it to every viewer -- a
      // leak. CachingDisabled never caches; the internalViewerOrp applied below
      // additionally forwards CloudFront-Viewer-Address so the on-network signal
      // can read the source IP. GET-only (the reveal is a read).
      ["/api/profile/*", cloudfront.AllowedMethods.ALLOW_GET_HEAD_OPTIONS],
      // Feedback form page -- `force-dynamic`, reads `?from=` for contextual
      // mode AND the session cookie to prefill; both are stripped by the
      // cacheable default today. AllViewer restores both.
      ["/about/feedback", cloudfront.AllowedMethods.ALLOW_GET_HEAD_OPTIONS],
      // Co-pub exports -- `force-dynamic`, `Cache-Control: no-store`, read
      // `?format=csv|docx`. Mirror the `/api/export/*` belt-and-suspenders
      // CachingDisabled behavior. These two MUST precede the cacheable
      // `/scholars/*` behavior below: CloudFront is first-match-wins in list
      // order, and `/scholars/*` (a `*` glob spanning slashes) would otherwise
      // swallow `/scholars/<slug>/co-pubs/export` and cache the download.
      ["/scholars/*/co-pubs/export", cloudfront.AllowedMethods.ALLOW_GET_HEAD_OPTIONS],
      ["/scholars/*/co-pubs/*/export", cloudfront.AllowedMethods.ALLOW_GET_HEAD_OPTIONS],
      // GrantRecs Phase 2 — forward matcher ("Grants for me"). Reads
      // `sort`/`weights`/`limit`; the cacheable default's query allow-list omits
      // them, so unlisted the params would be stripped before the origin. AllViewer
      // forwards the full query string. GET-only (a read); per-cwid + no cookies,
      // so the personalization works on this uncached path. Same shape as
      // `/api/scholars/*/popover-context`.
      ["/api/scholars/*/opportunities", cloudfront.AllowedMethods.ALLOW_GET_HEAD_OPTIONS],
      // GrantRecs Phase 2 — reverse matcher ("Find researchers"). `force-dynamic`,
      // superuser-gated; reads `sort`/`stageLens`/`limit`. CachingDisabled +
      // AllViewer forwards the query string and never caches an admin response.
      ["/api/opportunities/*/researchers", cloudfront.AllowedMethods.ALLOW_GET_HEAD_OPTIONS],
      // GrantRecs slice 3 — opportunity browse list. `force-dynamic`, admin-gated;
      // reads `q`/`includeGrantsGov`/`limit`. The `/api/opportunities/*/researchers`
      // glob does NOT cover the bare collection path (no trailing slash), so this
      // exact behavior is required or the query params are stripped at the edge.
      // `/api/opportunities/<id>` (the public, cacheable detail GET) reads no query
      // string, so it correctly stays on the cacheable default — unaffected.
      ["/api/opportunities", cloudfront.AllowedMethods.ALLOW_GET_HEAD_OPTIONS],
    ];

    // ------------------------------------------------------------------
    // #634 Group B -- query-keyed cache policy for CACHEABLE pages.
    //
    // The profile, department, center, division, and topic-scholars pages
    // are ISR (`revalidate`) and the highest-traffic content on the site;
    // making them CachingDisabled (Group A) would kill their edge caching.
    // But they read `searchParams` (selector/tab/page/sort/role), so the
    // cacheable default's Managed-CachingOptimized policy (QueryString=none)
    // strips those params and serves one query-less response for every URL
    // -- the #490/#624 strip, just degrading a sub-feature instead of the
    // whole page.
    //
    // The fix is a custom cache policy that keeps the page cacheable but
    // puts the query string in the cache key (so `?page=2` and `?page=3`
    // cache separately) and forwards it to the origin. Cache-key params are
    // always forwarded to the origin, so NO origin request policy is needed
    // -- and crucially MUST NOT be added: AllViewer would forward cookies,
    // fragmenting the cache per session and leaking one user's cached HTML
    // to another (the single most important knob in cloudfront-cache-spec.md).
    // Cookies stay stripped, exactly as on the default behavior.
    //
    // ALLOW-LIST, not ALL: only the params these pages actually read enter
    // the cache key (the union across all Group B routes). Tracking params
    // (utm_*, fbclid, gclid) are dropped, so inbound campaign links don't
    // fragment the profile-page cache. The trade-off: a NEW param added to
    // one of these pages must also be added here, or it is silently stripped
    // (a narrow re-run of the #490 class the synth guard does not catch --
    // it only checks that *some* behavior forwards the query string).
    // ------------------------------------------------------------------
    const queryKeyedCache = new cloudfront.CachePolicy(this, "QueryKeyedCache", {
      cachePolicyName: `sps-query-keyed-${env}`,
      comment: `SPS query-keyed cache (${env}) -- per-query cache key, cookies stripped (#634).`,
      // Union of params read by the Group B pages: /scholars/* (mentees-sort),
      // /departments/* + /centers/* + divisions (page/tab/sort/stage),
      // /topics/*/scholars (q/role/sub/letter), /methods/*/*/scholars (q/role/page),
      // plus Next 16's `_rsc` cache-busting param (see `rscCacheKeyHeaders`).
      queryStringBehavior: cloudfront.CacheQueryStringBehavior.allowList(
        "mentees-sort",
        "page",
        "tab",
        "sort",
        "q",
        "role",
        "sub",
        "letter",
        "stage",
        // 10 of CloudFront's 10 query strings per cache policy quota: FULL. The
        // next param a Group B page needs cannot be added here.
        RSC_CACHE_BUST_PARAM,
      ),
      cookieBehavior: cloudfront.CacheCookieBehavior.none(),
      // Key on the RSC headers too (same rationale as `defaultRscCache`) so
      // App Router soft navigation TO a Group B page (e.g. /scholars/*)
      // returns the Flight payload, not a cached HTML document.
      headerBehavior: cloudfront.CacheHeaderBehavior.allowList(
        ...rscCacheKeyHeaders,
      ),
      enableAcceptEncodingGzip: true,
      enableAcceptEncodingBrotli: true,
      // Mirror Managed-CachingOptimized so caching behaviour is identical to
      // the default except the query string + RSC headers now key the cache.
      minTtl: Duration.seconds(1),
      defaultTtl: Duration.days(1),
      maxTtl: Duration.days(365),
    });

    // Group B path patterns (all GET-only cacheable pages). `/departments/*`
    // (trailing-`*` prefix glob) also covers `/departments/*/divisions/*`.
    const queryCacheablePatterns: ReadonlyArray<string> = [
      "/scholars/*",
      "/departments/*",
      "/centers/*",
      "/topics/*/scholars",
      // Cross-scholar method "all scholars in family" page (#824) -- reads
      // `q`/`role`/`page`, all already in the allowList union above.
      "/methods/*/*/scholars",
    ];

    const additionalBehaviors: Record<string, cloudfront.BehaviorOptions> = {};

    // Immutable, content-hashed Next.js build assets (`/_next/static/*`).
    // Added FIRST so it is unambiguously evaluated before any other pattern
    // (none of which match `/_next/static/*`, but first-match-wins makes the
    // intent explicit). These files carry `Cache-Control: public,
    // max-age=31536000, immutable` from the origin and their filenames change
    // when content changes, so they are safe to cache a year at the edge -- and
    // MUST cache independently of HTML: the default behavior is now clamped to a
    // 60s `maxTtl`, so without this dedicated behavior every chunk would inherit
    // that 60s ceiling and stampede the origin. `CachingOptimized` keys on URL +
    // Accept-Encoding (no cookies, no RSC headers -- assets have no soft-nav
    // variant) and respects the origin's immutable TTL. Served from the
    // S3-primary / ALB-fallback origin group (`staticOriginGroup`) so old
    // content-hashed chunks survive a deploy and never 404 (#700); the ALB
    // fallback preserves today's behavior whenever S3 lacks the object.
    additionalBehaviors["/_next/static/*"] = {
      origin: staticOriginGroup,
      cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
      allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD_OPTIONS,
      responseHeadersPolicy: securityHeaders,
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      compress: true,
    };

    // #2503 -- the origin-down page's path. Bound to `staticS3Origin`
    // DIRECTLY, never `staticOriginGroup`: that group falls back to the ALB on
    // 403/404, and the ALB is the thing that is down whenever this page is
    // needed, so a fallback would hand the request straight back to CloudFront's
    // stock error page. CachingOptimized honors the object's max-age=300.
    additionalBehaviors[`/${EDGE_ERROR_PREFIX}*`] = {
      origin: staticS3Origin,
      cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
      allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD,
      responseHeadersPolicy: htmlHeaders,
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      compress: true,
    };

    // `/edge-ip` -- the IP echo the off-network block page fetches. A
    // viewer-request CloudFront Function answers it entirely at the POP:
    // `event.viewer.ip` is the TCP peer address, which is the SAME address the
    // WAF IPSet matches on, so what the visitor is shown is exactly what an
    // operator would need to allowlist. The function returns a synthetic
    // response, so CloudFront never consults the cache or the origin -- the
    // `origin` below is only here because `BehaviorOptions` requires one.
    //
    // ponytail: no CORS headers, no JSON envelope, no versioning. It is a
    // same-origin fetch of one line of text/plain by exactly one caller
    // (OFF_NETWORK_HTML). If a second caller ever appears, that is the moment
    // to give it a real contract, not now.
    const ipEchoFn = new cloudfront.Function(this, "EdgeIpEcho", {
      functionName: `sps-edge-ip-${env}`,
      comment: `SPS off-network page IP echo (${env}) -- returns event.viewer.ip as text/plain.`,
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      code: cloudfront.FunctionCode.fromInline(`function handler(event) {
  return {
    statusCode: 200,
    statusDescription: "OK",
    headers: {
      "content-type": { value: "text/plain; charset=utf-8" },
      "cache-control": { value: "no-store" },
    },
    body: event.viewer.ip,
  };
}`),
    });
    additionalBehaviors[EDGE_IP_PATH] = {
      origin,
      cachePolicy: cachingDisabled,
      allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD_OPTIONS,
      responseHeadersPolicy: securityHeaders,
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      compress: true,
      functionAssociations: [
        {
          function: ipEchoFn,
          eventType: cloudfront.FunctionEventType.VIEWER_REQUEST,
        },
      ],
    };

    // Uncacheable (existing + #634 Group A) FIRST so the scholars-export
    // behaviors precede the cacheable `/scholars/*` glob (first-match-wins).
    for (const [pathPattern, allowedMethods] of uncacheableBehaviors) {
      additionalBehaviors[pathPattern] = {
        origin,
        cachePolicy: cachePolicyOverrides.get(pathPattern) ?? cachingDisabled,
        originRequestPolicy: orpOverrides.get(pathPattern) ?? allViewer,
        allowedMethods,
        responseHeadersPolicy: securityHeaders,
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        compress: true,
      };
    }
    // Query-keyed cacheable pages (#634 Group B): custom cache policy, NO
    // origin request policy (cookies stay stripped).
    for (const pathPattern of queryCacheablePatterns) {
      additionalBehaviors[pathPattern] = {
        origin,
        cachePolicy: queryKeyedCache,
        allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD_OPTIONS,
        responseHeadersPolicy: securityHeaders,
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        compress: true,
      };
    }

    // ------------------------------------------------------------------
    // TEMPORARY front-end IP allowlist (#461).
    //
    // While we test, the front end is restricted to the WCM network ranges;
    // it is lifted (opened to the public) once verified. Enforced here at the
    // CloudFront layer via an AWS WAFv2 WebACL -- the ALB SG can't do it
    // because CloudFront is the only client the ALB ever sees.
    //
    // Source: the seeded SSM StringList by default, or `-c edgeAllowedCidrs=
    // 140.251.0.0/16,157.139.0.0/16` to override (see the block below). The
    // WebACL is always built now (#1506) -- to open to the public, delete the
    // block, not the flag. WAFv2 WebACLs with CLOUDFRONT scope must live in
    // us-east-1, which is EdgeStack's region.
    //
    // Layering (priority order): the WebACL defaults to ALLOW; a priority-0
    // `block-non-wcm` rule drops anything outside the WCM IP set (so only WCM
    // traffic reaches the rest), then AWS managed rule groups + a rate-based
    // rule inspect that traffic in COUNT mode (observe-only until the metrics
    // prove no false positives). That is the application-layer inspection the
    // IP allowlist alone never did -- the reason we do not need to sit behind
    // the enterprise NetScaler for edge security.
    //
    // ponytail: managed rules live inside this allowlist gate because we only
    // ever run WCM-only. If the front end is opened to the public, move them
    // OUT of the block so payload inspection survives without the allowlist.
    // ------------------------------------------------------------------
    // The internal WCM/WCM-Qatar/NYP ranges are NOT committed to this public
    // repo (#876/#502/#1506). Default source is the operator-seeded SSM
    // StringList `/sps/<env>/edge/allowed-cidrs` (a deploy-time token -- fine
    // for a WAF IPSet); a `-c edgeAllowedCidrs=1.2.0.0/16,...` flag overrides
    // (the escape hatch before the param is seeded). The WebACL is now ALWAYS
    // built, so a bare deploy no longer strips it. To open the front end to the
    // public, delete this block (per the #461 note above) -- omitting the flag
    // no longer removes it.
    const allowedCidrsCtx = this.node.tryGetContext("edgeAllowedCidrs") as
      | string
      | undefined;
    const overrideCidrs = allowedCidrsCtx
      ? allowedCidrsCtx
          .split(",")
          .map((c) => c.trim())
          .filter((c) => c.length > 0)
      : undefined;
    const allowedCidrs =
      overrideCidrs && overrideCidrs.length > 0
        ? overrideCidrs
        : ssm.StringListParameter.valueForTypedListParameter(
            this,
            `/sps/${env}/edge/allowed-cidrs`,
          );
    let webAclArn: string;
    {
      const ipAllowSet = new wafv2.CfnIPSet(this, "WcmIpAllowSet", {
        name: `sps-edge-${env}-wcm-allow`,
        scope: "CLOUDFRONT",
        ipAddressVersion: "IPV4",
        addresses: allowedCidrs,
        // WAFv2 descriptions reject `()` and `;` (allowed: \w + = : # @ / - , .
        // and space) -- a deploy-only constraint cdk synth does not catch.
        description: `Temporary #461 SPS front-end allowlist ${env} - remove after testing`,
      });
      // AWS managed rule groups -- application-layer inspection (SQLi/XSS/
      // known-bad-inputs) the IP allowlist never did. ENFORCED since #1434:
      // the 06-27..07-04 count-mode window showed zero matches for
      // KnownBadInputs/SQLi/rate-limit; the only CommonRuleSet sub-rule firing
      // was SizeRestrictions_BODY, and only on legitimate large /edit saves
      // (overview/biosketch POSTs > 8 KB), so that one sub-rule stays in count
      // while its group enforces.
      const managedGroups = [
        "AWSManagedRulesCommonRuleSet",
        "AWSManagedRulesKnownBadInputsRuleSet",
        "AWSManagedRulesSQLiRuleSet",
      ];
      const searchPathMatch = {
        byteMatchStatement: {
          searchString: "/search",
          fieldToMatch: { uriPath: {} },
          positionalConstraint: "STARTS_WITH",
          textTransformations: [{ priority: 0, type: "LOWERCASE" }],
        },
      };
      // No usable WAF token: none sent, or one sent that token management
      // rejected (expired, invalid, wrong domain; each also carries the bare
      // `rejected` label). Matching `absent` alone let a harvested token be
      // replayed past the /search challenges once it expired.
      const noValidToken = {
        orStatement: {
          statements: ["absent", "rejected"].map((state) => ({
            labelMatchStatement: {
              scope: "LABEL",
              key: `awswaf:managed:token:${state}`,
            },
          })),
        },
      };
      // Campus (the WCM allowlist) skips the /search bot defenses below, as it
      // already skips search-rate-limit. One token session behind a campus
      // NAT looked like a volume anomaly: prod 11-17, TGT_VolumetricSession
      // served a visible CAPTCHA to two campus IPs, one mid-demo.
      // ponytail: a scraper on a campus IP is not challenged; the app-level
      // limits still apply. Revisit if one shows up in the WAF logs.
      const notWcm = {
        notStatement: {
          statement: { ipSetReferenceStatement: { arn: ipAllowSet.attrArn } },
        },
      };
      // For the client-hint rules below. AWS WAF evaluates a statement on a
      // component the request lacks as NOT matching, so `hasSecChUa` (size
      // > 0) is false when sec-ch-ua is absent and its negation is the
      // absence test. (A size EQ 0 test would never see a missing header.)
      const headerContains = (name: string, searchString: string) => ({
        byteMatchStatement: {
          searchString,
          fieldToMatch: { singleHeader: { Name: name } },
          positionalConstraint: "CONTAINS",
          textTransformations: [{ priority: 0, type: "NONE" }],
        },
      });
      const hasSecChUa = {
        sizeConstraintStatement: {
          fieldToMatch: { singleHeader: { Name: "sec-ch-ua" } },
          comparisonOperator: "GT",
          size: 0,
          textTransformations: [{ priority: 0, type: "NONE" }],
        },
      };
      const hasSecFetchMode = {
        sizeConstraintStatement: {
          fieldToMatch: { singleHeader: { Name: "sec-fetch-mode" } },
          comparisonOperator: "GT",
          size: 0,
          textTransformations: [{ priority: 0, type: "NONE" }],
        },
      };
      const inconsistentClientBlock = {
        block: {
          customResponse: {
            responseCode: 403,
            customResponseBodyKey: "inconsistentClient",
          },
        },
      };
      // TARGETED Bot Control runs on off-campus /search; COMMON takes exactly
      // the rest (campus /search included), so every request still gets one
      // Bot Control pass for its labels and none is billed twice.
      const targetedScope = {
        andStatement: { statements: [searchPathMatch, notWcm] },
      };
      const commonScope = { notStatement: { statement: targetedScope } };
      // #3368 option 4: the Bot Control rules that every TARGETED instance
      // also carries at the common level. Kept in Count on /search* so the
      // targeted instance changes nothing about how self-identifying bots are
      // handled there: `search-block-bots` still blocks every `bot:` label
      // with a 403, exactly as under COMMON. (CategoryAI defaults to Block even
      // for verified bots; Count keeps that decision with search-block-bots.)
      const botControlCommonRules = [
        "CategoryAdvertising",
        "CategoryArchiver",
        "CategoryContentFetcher",
        "CategoryEmailClient",
        "CategoryHttpLibrary",
        "CategoryLinkChecker",
        "CategoryMiscellaneous",
        "CategoryMonitoring",
        "CategoryPagePreview",
        "CategoryScrapingFramework",
        "CategorySearchEngine",
        "CategorySecurity",
        "CategorySeo",
        "CategorySocialMedia",
        "CategoryWebhooks",
        "CategoryAI",
        "SignalAutomatedBrowser",
        "SignalKnownBotDataCenter",
        "SignalNonBrowserUserAgent",
      ];
      const webAcl = new SdkInjectingWebAcl(this, "EdgeWebAcl", {
        name: `sps-edge-${env}-wcm-only`,
        scope: "CLOUDFRONT",
        // #3368 option 4: how long a solved challenge keeps a client out of
        // the next one. The default is 300s, and a re-challenge mid-session
        // is not silent here: a facet click is a Next.js `_rsc` fetch, and a
        // 202 to that fetch makes the router fall back to a full page load
        // (which then shows the interstitial). Four hours covers a working
        // session. Cross-IP token reuse is caught by the TGT_TokenReuse* rules
        // regardless of this value.
        challengeConfig: {
          immunityTimeProperty: { immunityTime: 14400 },
        },
        // A solved CAPTCHA lasts as long as a solved challenge. Unset, it is
        // 300s, and the signal that raised the puzzle usually outlives that:
        // prod 11-17, one person solved it and was asked again within a minute.
        captchaConfig: {
          immunityTimeProperty: { immunityTime: 14400 },
        },
        // Default ALLOW: only WCM traffic ever reaches the default action --
        // the priority-0 block-non-wcm rule drops everything else. (Was
        // default-BLOCK + a terminating allow-wcm rule, which short-circuited
        // evaluation so no later rule could inspect WCM requests.)
        defaultAction: { allow: {} },
        // Referenced by `block-non-wcm` below. TEXT_HTML is one of WAF's three
        // permitted content types and it derives the Content-Type header from
        // it -- a custom response header named `content-type` is rejected.
        customResponseBodies: {
          offNetwork: {
            contentType: "TEXT_HTML",
            content: OFF_NETWORK_HTML,
          },
          rateLimited: {
            contentType: "TEXT_HTML",
            content: RATE_LIMITED_HTML,
          },
          inconsistentClient: {
            contentType: "TEXT_HTML",
            content: INCONSISTENT_CLIENT_HTML,
          },
        },
        rules: [
          {
            name: "block-non-wcm",
            priority: 0,
            // Branded "coming soon" page instead of AWS's stock 403 body. The
            // body is static (WAF interpolates nothing) -- the visitor's IP is
            // filled in client-side from EDGE_IP_PATH, carved out below.
            action: {
              block: {
                customResponse: {
                  responseCode: 403,
                  customResponseBodyKey: "offNetwork",
                },
              },
            },
            statement: {
              andStatement: {
                statements: [
                  {
                    notStatement: {
                      statement: {
                        ipSetReferenceStatement: { arn: ipAllowSet.attrArn },
                      },
                    },
                  },
                  // The block page's IP echo must survive the block that
                  // renders it. WAF evaluates BEFORE CloudFront matches a
                  // cache behavior, so the viewer-request function never runs
                  // on a blocked request -- a carve-out here is the only way
                  // an off-network client can reach `/edge-ip`. Exempting the
                  // path (rather than adding a priority -1 allow rule, which
                  // WAF has no room for: 0 is the minimum priority) also keeps
                  // `/edge-ip` subject to the managed rule groups and the
                  // rate limit that follow. Telling a caller its own IP
                  // discloses nothing it could not already learn elsewhere.
                  //
                  // NONE, not LOWERCASE: the exemption must be exactly as wide
                  // as the thing it protects, and CloudFront path patterns are
                  // CASE-SENSITIVE, so only the literal `/edge-ip` selects the
                  // echo behavior. Under LOWERCASE all 128 case variants
                  // (`/EDGE-IP`, `/Edge-Ip`, ...) satisfied the byteMatch, so
                  // the AndStatement went false and the WebACL's default ALLOW
                  // let them through -- but CloudFront matched no additional
                  // behavior for them either, so they fell to the DEFAULT
                  // behavior and hit the ALB origin. That is a hole, not a
                  // convenience: `/EDGE-IP` could never have reached the echo
                  // function, so blocking it is the correct outcome.
                  {
                    notStatement: {
                      statement: {
                        byteMatchStatement: {
                          fieldToMatch: { uriPath: {} },
                          positionalConstraint: "EXACTLY",
                          searchString: EDGE_IP_PATH,
                          textTransformations: [{ priority: 0, type: "NONE" }],
                        },
                      },
                    },
                  },
                ],
              },
            },
            visibilityConfig: {
              cloudWatchMetricsEnabled: true,
              metricName: `sps-edge-${env}-block-non-wcm`,
              sampledRequestsEnabled: true,
            },
          },
          ...managedGroups.map((groupName, i) => ({
            name: groupName,
            priority: i + 1,
            // Enforced (#1434, after the count-mode soak). SizeRestrictions_BODY
            // stays in count (legitimate >8 KB /edit saves), and so does
            // SizeRestrictions_QUERYSTRING (#1939, 2 KB cap).
            overrideAction: { none: {} },
            statement: {
              managedRuleGroupStatement: {
                vendorName: "AWS",
                name: groupName,
                ...(groupName === "AWSManagedRulesCommonRuleSet"
                  ? {
                      ruleActionOverrides: [
                        {
                          name: "SizeRestrictions_BODY",
                          actionToUse: { count: {} },
                        },
                        // #1939: same failure mode one field over -- the
                        // 2 KB query-string cap 403s allow-listed requests
                        // with no app-level handling, and faceted filter
                        // state only grows. Observe via WAF logs below; if a
                        // real URL nears the cap, fix the app (POST /
                        // compressed state), not this override.
                        {
                          name: "SizeRestrictions_QUERYSTRING",
                          actionToUse: { count: {} },
                        },
                      ],
                    }
                  : {}),
              },
            },
            visibilityConfig: {
              cloudWatchMetricsEnabled: true,
              metricName: `sps-edge-${env}-${groupName}`,
              sampledRequestsEnabled: true,
            },
          })),
          // 2026-11-20 incident: a residential-proxy botnet (~1.9M requests a
          // day from ~170k IPs, ~11 per IP) heap-OOM'd the prod tasks. It is
          // one fleet of headless Chromium 146 that runs JS and solves WAF
          // challenges, so Bot Control does not stop it. It rewrites its
          // User-Agent to ten fixed strings (Chrome 118-120, Edge 119-120,
          // Firefox 120-121) but leaves its client hints alone: sec-ch-ua
          // still says Chromium 146. The rules below act on that
          // contradiction on every path, off campus only, and sit BEFORE Bot
          // Control so a blocked request is never billed for its inspection
          // ($1/M COMMON, $10/M TARGETED). Together they add 55 WCU (prod ACL
          // 1,257 -> 1,312, inside the 1,500 the base price covers).
          //
          // Firefox has never sent sec-ch-ua. 24h: ~560k matches, none with
          // consistent hints. Unlike the next rule it does not depend on the
          // fleet's engine version. If Firefox ever ships UA client hints,
          // revisit.
          {
            name: "block-firefox-ua-with-client-hints",
            priority: managedGroups.length + 1,
            action: inconsistentClientBlock,
            statement: {
              andStatement: {
                statements: [headerContains("user-agent", "Firefox/"), hasSecChUa, notWcm],
              },
            },
            visibilityConfig: {
              cloudWatchMetricsEnabled: true,
              metricName: `sps-edge-${env}-block-firefox-ua-with-client-hints`,
              sampledRequestsEnabled: true,
            },
          },
          // Chromium 146 hints under a UA that is not Chrome 146. 24h: ~1.32M
          // matches. Pinned to the fleet's engine on purpose: WAF cannot
          // compare two headers, so a general version-mismatch test would
          // need a CloudFront Function, and the pin keeps real users of
          // unusual browsers out of scope (Edge, Opera, Brave, WebView and
          // HeadlessChrome all carry Chrome/<engine>. in the UA). UPDATE the
          // version here if the fleet's engine moves.
          {
            name: "block-chromium146-ua-mismatch",
            priority: managedGroups.length + 2,
            action: inconsistentClientBlock,
            statement: {
              andStatement: {
                statements: [
                  headerContains("sec-ch-ua", '"Chromium";v="146"'),
                  {
                    notStatement: {
                      statement: headerContains("user-agent", "Chrome/146."),
                    },
                  },
                  notWcm,
                ],
              },
            },
            visibilityConfig: {
              cloudWatchMetricsEnabled: true,
              metricName: `sps-edge-${env}-block-chromium146-ua-mismatch`,
              sampledRequestsEnabled: true,
            },
          },
          // Observation only. Chrome 89+ sends sec-ch-ua on every HTTPS
          // request, so a Chrome UA without it is likely a script wearing one
          // (~186k a day, 6.5% of Chrome-UA traffic), but that is less
          // certain than the two above. "compatible" marks declared crawlers
          // (Googlebot, bingbot), which are left out.
          {
            name: "count-chrome-ua-without-client-hints",
            priority: managedGroups.length + 3,
            action: { count: {} },
            statement: {
              andStatement: {
                statements: [
                  headerContains("user-agent", "Chrome/"),
                  {
                    notStatement: {
                      statement: headerContains("user-agent", "compatible"),
                    },
                  },
                  { notStatement: { statement: hasSecChUa } },
                  notWcm,
                ],
              },
            },
            visibilityConfig: {
              cloudWatchMetricsEnabled: true,
              metricName: `sps-edge-${env}-count-chrome-ua-without-client-hints`,
              sampledRequestsEnabled: true,
            },
          },
          // Blocked since 2026-11-23 (counted first). 2026-11-21: a second scraper (~860k
          // requests/day, ~22k IPs, 72% SG / 12% CN) copies Chrome's request
          // headers -- including Title-Case client hints (`Sec-Ch-Ua`), which
          // Chrome never sends -- over a non-browser TLS stack: JA4
          // t13d131100_f57a46bbacb6_ab7e3b40a677 (no ALPN, HTTP/1.1 only).
          // It cannot solve WAF challenges (0 tokens). Real Chrome has a
          // different JA4, and the declared crawlers that share this TLS stack
          // (PetalBot and others, ~14k per 6h) say "compatible", so they are
          // left out. WAF cannot see header-name case; the JA4 is the tell.
          // 24h of counted matches (2026-11-22/23 prod, 68k from 23k IPs) were
          // all HTTP/1.1 with bare `gzip` Accept-Encoding and Title-Case or no
          // hints: no real browser or TLS-inspecting proxy among them.
          {
            name: "block-chrome-ua-non-browser-tls",
            priority: managedGroups.length + 4,
            action: inconsistentClientBlock,
            statement: {
              andStatement: {
                statements: [
                  {
                    byteMatchStatement: {
                      searchString: "t13d131100_f57a46bbacb6_ab7e3b40a677",
                      fieldToMatch: { ja4Fingerprint: { fallbackBehavior: "NO_MATCH" } },
                      positionalConstraint: "EXACTLY",
                      textTransformations: [{ priority: 0, type: "NONE" }],
                    },
                  },
                  headerContains("user-agent", "Chrome/"),
                  {
                    notStatement: {
                      statement: headerContains("user-agent", "compatible"),
                    },
                  },
                  notWcm,
                ],
              },
            },
            visibilityConfig: {
              cloudWatchMetricsEnabled: true,
              metricName: `sps-edge-${env}-block-chrome-ua-non-browser-tls`,
              sampledRequestsEnabled: true,
            },
          },
          // Blocked since 2026-11-25 (counted first). 2026-11-23: the Chrome-without-hints
          // count above mixes real browsers (Chrome's own JA4, Android phones)
          // with scrapers. Every scraper cohort in it (a nonexistent
          // "Chrome/158" from ~610 IPs, a second fleet-2 JA4 variant, Chrome
          // 48/99 pools) shares one tell: its TLS ClientHello offers no ALPN
          // (JA4 ALPN field `00`). Chrome always offers h2.
          // Narrowed 2026-11-24: no-ALPN alone also matched real Chrome behind
          // TLS-inspecting proxies (57 IPs in 17.5h, sending Sec-Fetch-Mode and
          // brotli), so a request with Sec-Fetch-Mode is left out; Chrome 76+
          // sends it on every HTTPS request. That kept 92% of matches. JA4
          // t13d190900_... (Chrome/99, 58 IPs) is left out too: it runs JS and
          // sends cookies, and is not yet explained.
          // 20.5h of matches from this version (2026-11-24/25 prod, 61k) showed
          // no real browsers: the only proxied traffic was App Engine scanners.
          // Siteimprove's LinkCheck (the institution's link checker) does match and
          // says neither "compatible" nor anything else exempt, so it is left out.
          {
            name: "block-chrome-ua-no-alpn",
            priority: managedGroups.length + 5,
            action: inconsistentClientBlock,
            statement: {
              andStatement: {
                statements: [
                  {
                    regexMatchStatement: {
                      regexString: "^t1[0-9][di][0-9]{4}00_",
                      fieldToMatch: { ja4Fingerprint: { fallbackBehavior: "NO_MATCH" } },
                      textTransformations: [{ priority: 0, type: "NONE" }],
                    },
                  },
                  {
                    notStatement: {
                      statement: {
                        byteMatchStatement: {
                          searchString: "t13d190900_9dc949149365_97f8aa674fd9",
                          fieldToMatch: { ja4Fingerprint: { fallbackBehavior: "NO_MATCH" } },
                          positionalConstraint: "EXACTLY",
                          textTransformations: [{ priority: 0, type: "NONE" }],
                        },
                      },
                    },
                  },
                  { notStatement: { statement: hasSecFetchMode } },
                  { notStatement: { statement: headerContains("user-agent", "Siteimprove") } },
                  headerContains("user-agent", "Chrome/"),
                  {
                    notStatement: {
                      statement: headerContains("user-agent", "compatible"),
                    },
                  },
                  notWcm,
                ],
              },
            },
            visibilityConfig: {
              cloudWatchMetricsEnabled: true,
              metricName: `sps-edge-${env}-block-chrome-ua-no-alpn`,
              sampledRequestsEnabled: true,
            },
          },
          // #125 -- Bot Control runs label-only (count override): its
          // `awswaf:managed:aws:bot-control:bot:verified` label exempts
          // verified crawlers/AI fetchers (Googlebot, Bingbot, GPTBot, ...)
          // from the rate limit below. Labels are visible only to LATER rules,
          // so this must precede rate-limit. Pre-launch the #461 block above
          // still drops all non-WCM traffic incl. bots; at launch that block
          // is deleted (#432) and this exemption becomes load-bearing for
          // SEO + AI-answer visibility (#594 measured both pinned at zero).
          // Cost: Bot Control bills per WebACL/month + per request inspected.
          //
          // #3368 option 4: this COMMON instance now covers everything EXCEPT
          // /search*, which the TARGETED instance below inspects instead. The
          // two scope-downs are mutually exclusive (AWS's documented "two
          // statements" pattern), so no request is billed twice, and every
          // request still gets exactly one Bot Control pass -- the `bot:`
          // labels that search-block-bots and the rate-limit exemption read
          // keep arriving site-wide. TARGETED includes the common-level rules,
          // so /search* is labeled the same way it was under COMMON.
          {
            name: "AWSManagedRulesBotControlRuleSet",
            priority: managedGroups.length + 6,
            overrideAction: { count: {} },
            statement: {
              managedRuleGroupStatement: {
                vendorName: "AWS",
                name: "AWSManagedRulesBotControlRuleSet",
                managedRuleGroupConfigs: [
                  {
                    awsManagedRulesBotControlRuleSet: {
                      inspectionLevel: "COMMON",
                    },
                  },
                ],
                scopeDownStatement: commonScope,
              },
            },
            visibilityConfig: {
              cloudWatchMetricsEnabled: true,
              metricName: `sps-edge-${env}-AWSManagedRulesBotControlRuleSet`,
              sampledRequestsEnabled: true,
            },
          },
          // #3368 option 4: Bot Control TARGETED + Challenge on /search*.
          // Scrapers that don't self-identify never get a COMMON label; only
          // token-based checks can tell them from a person.
          //
          // - TGT_TokenAbsent -> Challenge (AWS default: Count). Distributed
          //   scrapers stay under TGT_VolumetricIpTokenAbsent's
          //   5-per-5-min threshold, so every tokenless /search request has to
          //   be challenged. A real browser solves the silent JS challenge
          //   once and is immune for `challengeConfig` above; an HTTP client
          //   never gets past the 202, which costs no OpenSearch query.
          // - TGT_SignalBrowserAutomationExtension -> Count. AWS documents it
          //   as matching any user who merely has an automation extension
          //   (e.g. Selenium IDE) installed.
          // - Every other TGT_ rule keeps its AWS default: Challenge for the
          //   volumetric/ML-low rules, CAPTCHA for automated-browser, browser-
          //   inconsistency, session-volume and token-reuse signals, Block for
          //   the max-confidence ones. Those are what catch a headless browser
          //   that DID solve the challenge.
          // - Common-level rules stay Count (see botControlCommonRules).
          //
          // Next.js: a challenged `_rsc` fetch gets a 202 whose content-type is
          // not text/x-component, so the app router falls back to a hard
          // navigation (fetch-server-response.js: `!isFlightResponse` ->
          // doMpaNavigation), the document GET carries Accept: text/html, and
          // WAF serves the interstitial, which solves and reloads.
          //
          // Cost: TARGETED bills $10/M requests (1M/month free) for the
          // /search* requests in scope only.
          {
            name: "AWSManagedRulesBotControlRuleSet-Targeted",
            priority: managedGroups.length + 7,
            overrideAction: { none: {} },
            statement: {
              managedRuleGroupStatement: {
                vendorName: "AWS",
                name: "AWSManagedRulesBotControlRuleSet",
                managedRuleGroupConfigs: [
                  {
                    awsManagedRulesBotControlRuleSet: {
                      inspectionLevel: "TARGETED",
                      enableMachineLearning: true,
                    },
                  },
                ],
                ruleActionOverrides: [
                  ...botControlCommonRules.map((name) => ({
                    name,
                    actionToUse: { count: {} },
                  })),
                  { name: "TGT_TokenAbsent", actionToUse: { challenge: {} } },
                  {
                    name: "TGT_SignalBrowserAutomationExtension",
                    actionToUse: { count: {} },
                  },
                  // AWS default: CAPTCHA. It scores one session's request
                  // rate against a learned baseline, and ordinary facet
                  // clicking (each click is an `_rsc` fetch) reached "high" in
                  // under 20 seconds. Prod, 72h to 11-17: 2,425 CAPTCHAs to
                  // 557 IPs, people among them. TGT_VolumetricSessionMaximum
                  // (Block) still stops the extreme case.
                  { name: "TGT_VolumetricSession", actionToUse: { count: {} } },
                ],
                scopeDownStatement: targetedScope,
              },
            },
            visibilityConfig: {
              cloudWatchMetricsEnabled: true,
              metricName: `sps-edge-${env}-AWSManagedRulesBotControlRuleSet-Targeted`,
              sampledRequestsEnabled: true,
            },
          },
          // 2026-11-12 incident: GPTBot + Googlebot walked /search facet
          // combinations (unique, uncacheable URLs -> one OpenSearch query
          // each), saturated OpenSearch, and heap-OOM'd all four prod tasks.
          // Verified bots are exempt from rate-limit below by design (#125),
          // so they need their own rule. robots.txt disallows /search too;
          // this enforces it for bots that ignore or lag on robots.txt.
          // /search is never an SEO surface -- profiles reach crawlers via
          // the sitemap.
          {
            name: "search-block-bots",
            priority: managedGroups.length + 8,
            action: { block: {} },
            statement: {
              andStatement: {
                statements: [
                  searchPathMatch,
                  {
                    labelMatchStatement: {
                      scope: "NAMESPACE",
                      key: "awswaf:managed:aws:bot-control:bot:",
                    },
                  },
                ],
              },
            },
            visibilityConfig: {
              cloudWatchMetricsEnabled: true,
              metricName: `sps-edge-${env}-search-block-bots`,
              sampledRequestsEnabled: true,
            },
          },
          // 2026-11-12: residential-proxy scraper (~26k IPs, ~2 req/IP, stock
          // Chrome TLS) sends one exact, ~20-month-stale UA. Per-IP limits
          // and Bot Control COMMON cannot see it; the UA is the only tell.
          // Exact match + /search only, so the blast radius is real Chrome 133
          // Mac users on /search (11 hits in the prior 6 days). Trivially
          // evaded by a UA rotation -- the durable fix is Bot Control TARGETED.
          // ponytail: one hardcoded UA; promote to a list if a second shows up.
          {
            name: "search-block-scraper-ua",
            priority: managedGroups.length + 9,
            action: { block: {} },
            statement: {
              andStatement: {
                statements: [
                  searchPathMatch,
                  {
                    byteMatchStatement: {
                      searchString:
                        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36",
                      fieldToMatch: { singleHeader: { Name: "user-agent" } },
                      positionalConstraint: "EXACTLY",
                      textTransformations: [{ priority: 0, type: "NONE" }],
                    },
                  },
                ],
              },
            },
            visibilityConfig: {
              cloudWatchMetricsEnabled: true,
              metricName: `sps-edge-${env}-search-block-scraper-ua`,
              sampledRequestsEnabled: true,
            },
          },
          // Same incident: unlabeled scrapers get a /search-only per-IP cap.
          // 500/5min sits above every non-bot, non-WCM 7-day peak but one
          // (786, a scraper-shaped burst). WCM IPs are exempt: campus NAT
          // pools legitimately peak ~470/5min on /search alone.
          {
            name: "search-rate-limit",
            priority: managedGroups.length + 10,
            action: {
              block: {
                customResponse: {
                  responseCode: 429,
                  customResponseBodyKey: "rateLimited",
                },
              },
            },
            statement: {
              rateBasedStatement: {
                limit: 500,
                evaluationWindowSec: 300,
                aggregateKeyType: "IP",
                scopeDownStatement: {
                  andStatement: {
                    statements: [
                      searchPathMatch,
                      {
                        notStatement: {
                          statement: {
                            ipSetReferenceStatement: { arn: ipAllowSet.attrArn },
                          },
                        },
                      },
                    ],
                  },
                },
              },
            },
            visibilityConfig: {
              cloudWatchMetricsEnabled: true,
              metricName: `sps-edge-${env}-search-rate-limit`,
              sampledRequestsEnabled: true,
            },
          },
          {
            name: "rate-limit",
            priority: managedGroups.length + 11,
            // Enforced (#1434): zero rate matches in the count window -- the
            // WCM shared-NAT pooling worry did not materialize at pre-launch
            // volume. Re-check the per-IP aggregation once launch traffic
            // ramps (#1455 also rides this).
            //
            // 429, not 403: anyone who reaches this rule is inside the IP
            // allowlist, so the request is not forbidden -- it is throttled,
            // and 429 is the only code that tells a client (or a crawler) to
            // back off and retry rather than to stop asking. WAF permits 429.
            // It is deliberately NOT in the distribution's `errorResponses`
            // list, so CloudFront applies no TTL of its own to it.
            action: {
              block: {
                customResponse: {
                  responseCode: 429,
                  customResponseBodyKey: "rateLimited",
                },
              },
            },
            statement: {
              rateBasedStatement: {
                limit: 5000,
                aggregateKeyType: "IP",
                // #125: verified bots burst legitimately; a per-IP cap that
                // blocks them zeroes SEO/AI visibility. Everything except
                // Bot-Control-verified bots stays subject to the limit.
                scopeDownStatement: {
                  notStatement: {
                    statement: {
                      labelMatchStatement: {
                        scope: "LABEL",
                        key: "awswaf:managed:aws:bot-control:bot:verified",
                      },
                    },
                  },
                },
              },
            },
            visibilityConfig: {
              cloudWatchMetricsEnabled: true,
              metricName: `sps-edge-${env}-rate-limit`,
              sampledRequestsEnabled: true,
            },
          },
          // Tokenless /search, split by how the request arrives.
          //
          // Staging 11-13: the TGT_TokenAbsent -> Challenge override did not
          // fire (tokenless Chrome-UA /search got 200, labelled
          // TGT_TokenAbsent_RC_COUNT), so these rules challenge on the token
          // label instead, the documented "block missing tokens" pattern.
          // They run after the Bot Control instances, which apply
          // awswaf:managed:token:absent / :rejected (see noValidToken).
          //
          // 1. Always challenged:
          //    a. Client navigations (`_rsc` query or `RSC` header). A browser
          //       can only make one from a page it has already loaded, and
          //       every page carries the challenge SDK (SdkInjectingWebAcl),
          //       so a real visitor holds a token by then. Prod 11-13..14:
          //       88% of tokenless /search (65k of 74k a day).
          //    b. Page loads whose URL carries four or more parameters (three
          //       or more `&`). Within an hour of rule 2 going live a scraper
          //       walked facet combinations as plain page loads, one request
          //       per IP, under the surge limit. Prod, 24h to 11-14, tokenless
          //       page loads: 22.9k with 4+ parameters (none from old VIVO
          //       links, and the Google-referred ones came at one request per
          //       IP) against 3.2k with fewer (VIVO 1.8k, no referrer 0.9k,
          //       Google 0.4k). A real first visit is `?q=...`; a facet walk
          //       is not. Cost: someone opening a shared deep-filter link as
          //       their first page sees the challenge once.
          {
            name: "search-challenge-tokenless",
            priority: managedGroups.length + 12,
            action: { challenge: {} },
            statement: {
              andStatement: {
                statements: [
                  searchPathMatch,
                  notWcm,
                  noValidToken,
                  {
                    orStatement: {
                      statements: [
                        {
                          byteMatchStatement: {
                            searchString: "_rsc=",
                            fieldToMatch: { queryString: {} },
                            positionalConstraint: "CONTAINS",
                            textTransformations: [{ priority: 0, type: "NONE" }],
                          },
                        },
                        {
                          sizeConstraintStatement: {
                            fieldToMatch: { singleHeader: { Name: "rsc" } },
                            comparisonOperator: "GT",
                            size: 0,
                            textTransformations: [{ priority: 0, type: "NONE" }],
                          },
                        },
                        {
                          regexMatchStatement: {
                            regexString: "(&[^&]*){3}",
                            fieldToMatch: { queryString: {} },
                            textTransformations: [{ priority: 0, type: "NONE" }],
                          },
                        },
                      ],
                    },
                  },
                ],
              },
            },
            visibilityConfig: {
              cloudWatchMetricsEnabled: true,
              metricName: `sps-edge-${env}-search-challenge-tokenless`,
              sampledRequestsEnabled: true,
            },
          },
          // 2. Other page loads: a first-time visitor arriving on a /search
          //    link (Google, an old VIVO link, a bookmark) has had no chance
          //    to get a token, so these pass unchallenged until tokenless
          //    /search page loads, counted across ALL clients, exceed the
          //    limit. Counting in aggregate is the point: the 11-12 scraper
          //    sent ~2 requests per IP, so no per-IP limit sees it. Past the
          //    limit this is the blanket challenge again.
          //    Limit: prod 11-13..14 saw median 29, p99 129, max 240 per
          //    5 min, scraper baseline included. 300 is ~1 OpenSearch query a
          //    second; the 11-12 outage ran at several times that.
          // ponytail: one fixed limit; revisit if the baseline drifts up.
          {
            name: "search-challenge-tokenless-surge",
            priority: managedGroups.length + 13,
            action: { challenge: {} },
            statement: {
              rateBasedStatement: {
                limit: 300,
                evaluationWindowSec: 300,
                aggregateKeyType: "CONSTANT",
                scopeDownStatement: {
                  andStatement: {
                    statements: [searchPathMatch, notWcm, noValidToken],
                  },
                },
              },
            },
            visibilityConfig: {
              cloudWatchMetricsEnabled: true,
              metricName: `sps-edge-${env}-search-challenge-tokenless-surge`,
              sampledRequestsEnabled: true,
            },
          },
          // 2026-11-20 farm: each IP solved the challenge and sent ~2 valid-token
          // requests, so per-IP limits never fired, but the IPs shared a few
          // browser fingerprints. Counts /search per TARGETED fingerprint label;
          // a request without the label is not counted (must run after TARGETED).
          // Fingerprints can be shared by ordinary browsers, so the limit sits
          // above the busiest fingerprint on a normal day and far below the farm.
          {
            name: "search-fingerprint-rate-limit",
            priority: managedGroups.length + 14,
            action: {
              block: {
                customResponse: {
                  responseCode: 429,
                  customResponseBodyKey: "rateLimited",
                },
              },
            },
            statement: {
              rateBasedStatement: {
                limit: 300,
                evaluationWindowSec: 300,
                aggregateKeyType: "CUSTOM_KEYS",
                customKeys: [
                  {
                    labelNamespace: {
                      namespace: "awswaf:managed:token:fingerprint:",
                    },
                  },
                ],
                scopeDownStatement: {
                  andStatement: { statements: [searchPathMatch, notWcm] },
                },
              },
            },
            visibilityConfig: {
              cloudWatchMetricsEnabled: true,
              metricName: `sps-edge-${env}-search-fingerprint-rate-limit`,
              sampledRequestsEnabled: true,
            },
          },
          // #432: public launch drops the gate; everything after it stays.
          // The IPSet also backs the search-rate-limit WCM exemption, so it
          // stays even after block-non-wcm is gone.
        ].filter((r) => !(envConfig.edgePublic && r.name === "block-non-wcm")),
        visibilityConfig: {
          cloudWatchMetricsEnabled: true,
          metricName: `sps-edge-${env}-wcm-only`,
          sampledRequestsEnabled: true,
        },
        description: `SPS front end ${env} - ${envConfig.edgePublic ? "public" : "WCM-only IP allow"}, AWS managed rule groups enforced, bot-aware rate limit`,
      });
      // Automatic SDK integration: CloudFront inserts the WAF challenge SDK
      // into every 200 text/html response, so a real browser picks up the
      // aws-waf-token in the background on its first page (home, a profile)
      // and keeps it refreshed. By the time it reaches /search it holds a
      // token, so the search-challenge-tokenless rules never touch it. Requires the TARGETED Bot
      // Control instance above; AWS rejects an update that drops TARGETED
      // while this is set. The app CSP must allow https://*.awswaf.com
      // (lib/security-headers.ts) or the inserted script is blocked.
      // Set by SdkInjectingWebAcl (top of file).
      webAclArn = webAcl.attrArn;

      // #1939: WAF logging. Without it the only record of WHICH rule fired
      // is get-sampled-requests' 3-hour window. CloudWatch Logs destination:
      // the group name MUST start with `aws-waf-logs-`, and a CLOUDFRONT-scope
      // WebACL logs to us-east-1 -- this stack's region. The destination ARN
      // must NOT carry the `:*` suffix `logGroupArn` renders, hence formatArn.
      // Authorization + Cookie are redacted: session cookies and bearer
      // tokens must never land in a log group.
      const wafLogGroupName = `aws-waf-logs-sps-${env}`;
      const wafLogGroup = new logs.LogGroup(this, "EdgeWafLogGroup", {
        logGroupName: wafLogGroupName,
        retention: logs.RetentionDays.THREE_MONTHS,
        removalPolicy: RemovalPolicy.RETAIN,
      });
      const wafLogging = new wafv2.CfnLoggingConfiguration(
        this,
        "EdgeWafLogging",
        {
          resourceArn: webAcl.attrArn,
          logDestinationConfigs: [
            Stack.of(this).formatArn({
              service: "logs",
              resource: "log-group",
              resourceName: wafLogGroupName,
              arnFormat: ArnFormat.COLON_RESOURCE_NAME,
            }),
          ],
          redactedFields: [
            { singleHeader: { Name: "authorization" } },
            { singleHeader: { Name: "cookie" } },
          ],
        },
      );
      wafLogging.node.addDependency(wafLogGroup);
    }

    // ------------------------------------------------------------------
    // Distribution.
    //
    // - priceClass PRICE_CLASS_100 (NA + EU): SPS audience is US-centric;
    //   limiting edge POPs keeps the cost predictable without measurable
    //   latency impact.
    // - enableLogging + logFilePrefix wire standard access logs to the
    //   stack-owned bucket.
    // - The default behavior carries NO origin request policy, by design:
    //   ALL_VIEWER must never be attached here, because it would forward
    //   cookies onto the CACHEABLE path and leak one viewer's HTML to
    //   another.
    // - #1930/#1931 briefly attached `viewerHostOrp` here so `proxy.ts`
    //   could build absolute redirect Locations from the forwarded viewer
    //   `Host` (needed for the legacy VIVO paths -- `/display`, `/individual`,
    //   `/profile` -- which match no behavior below and so are served HERE).
    //   That header was forwarded but not cache-keyed, which made the
    //   default behavior Host-poisonable (reproduced in prod 2026-07-25).
    //   #1935 closed this at the source: `proxy.ts` now builds those
    //   Locations from the configured `SITE_URL`, not from `Host`, so
    //   nothing on this behavior needs the header any more. `viewerHostOrp`
    //   was removed (#1944) once #1935 was confirmed running in both envs.
    // ------------------------------------------------------------------
    // #945 -- legacy-host redirect on every behavior that has no viewer-request
    // function of its own (only `/edge-ip` does; an alias hitting it just gets
    // its IP echoed). CloudFront allows one function per event type.
    const legacyHostRedirect: cloudfront.FunctionAssociation[] = [];
    if (customDomain && aliasDomains.length > 0) {
      legacyHostRedirect.push({
        function: new cloudfront.Function(this, "EdgeLegacyHostRedirect", {
          functionName: `sps-edge-legacy-host-${env}`,
          comment: `SPS legacy-host 301 to ${customDomain} (${env}).`,
          runtime: cloudfront.FunctionRuntime.JS_2_0,
          code: cloudfront.FunctionCode.fromInline(
            legacyHostRedirectCode(customDomain, aliasDomains),
          ),
        }),
        eventType: cloudfront.FunctionEventType.VIEWER_REQUEST,
      });
      for (const [pattern, behavior] of Object.entries(additionalBehaviors)) {
        if (!behavior.functionAssociations) {
          additionalBehaviors[pattern] = {
            ...behavior,
            functionAssociations: legacyHostRedirect,
          };
        }
      }
    }

    this.distribution = new cloudfront.Distribution(this, "Distribution", {
      comment: `SPS edge -- ${env}`,
      domainNames: customDomain ? [customDomain, ...aliasDomains] : undefined,
      certificate: viewerCert,
      // WCM-only allowlist (#461/#1506); always attached now (see WAF block).
      webAclId: webAclArn,
      defaultBehavior: {
        origin,
        cachePolicy: defaultRscCache,
        allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD_OPTIONS,
        // HTML-specific headers: HSTS + a `max-age=0, must-revalidate`
        // Cache-Control override so browsers revalidate HTML and never serve a
        // year-stale document referencing rotated-out chunks. Edge TTL is
        // governed by `defaultRscCache` (60s), not by this header.
        responseHeadersPolicy: htmlHeaders,
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        compress: true,
        functionAssociations: legacyHostRedirect.length ? legacyHostRedirect : undefined,
      },
      additionalBehaviors,
      // ------------------------------------------------------------------
      // #668 §4 -- error-response caching.
      //   404: cache 60s so dead-URL crawler floods (the legacy-VIVO cutover)
      //   are absorbed at the edge rather than hitting the force-dynamic
      //   origin every time. No responseHttpStatus / responsePagePath, so the
      //   origin's branded 404 body AND its 404 status pass through unchanged
      //   -- a cached 404 stays a real 404 (never a soft-404). 60s is safe:
      //   profiles are 24h-cached, so the edge is never the freshness
      //   bottleneck for a URL that later becomes valid.
      //   5xx: ttl 0 (ErrorCachingMinTTL 0) -- NEVER cache, so a transient
      //   Aurora/OpenSearch blip can't get pinned at the edge and turn a
      //   10-second hiccup into a multi-minute outage for cached paths.
      // The 5xx-never-cache invariant is ratcheted by edge-stack.test.ts.
      //
      // #2503 -- 502/503/504 serve the branded origin-down page from S3
      // (ORIGIN_DOWN_HTML) with the ORIGINAL status, so monitors and crawlers
      // still see a 5xx. These are the origin-unreachable codes: ALB with no
      // healthy targets (503), connect/TLS failure or a bad ALB response
      // (502), origin timeout (504). CloudFront applies this to origin-sent
      // 502/503/504 too, so an API route's own JSON 502/503 body is replaced
      // with this HTML (status kept) -- see the #2503 PR for that trade-off.
      // 500 is left alone: a 500 means the app is UP and rendered its own
      // branded error (app/global-error.tsx) or JSON body; replacing it with
      // "cannot be reached" would be both wrong and lossy.
      // ------------------------------------------------------------------
      errorResponses: [
        { httpStatus: 404, ttl: Duration.seconds(60) },
        { httpStatus: 500, ttl: Duration.seconds(0) },
        ...[502, 503, 504].map((httpStatus) => ({
          httpStatus,
          responseHttpStatus: httpStatus,
          responsePagePath: `/${ORIGIN_DOWN_KEY}`,
          ttl: Duration.seconds(0),
        })),
      ],
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
      enableLogging: true,
      logBucket: this.logsBucket,
      logFilePrefix: `cf/${env}/`,
      // Publish CloudFront additional metrics so the reliability dashboard
      // (ObservabilityStack) can graph OriginLatency. This synthesizes an
      // AWS::CloudFront::MonitoringSubscription; the additional metrics are a
      // paid CloudFront feature (~$0.30 per distribution per metric per month).
      // Without it OriginLatency / cache-hit-rate are never emitted and the
      // dashboard panel would render empty. The standard metrics the rest of
      // the CF dashboard row uses (error rate, requests, bytes) are free and
      // unaffected by this flag.
      publishAdditionalMetrics: true,
      httpVersion: cloudfront.HttpVersion.HTTP2_AND_3,
      // Serve A records only (no AAAA). The #461 WAF allowlist is IPv4-only, so
      // dual-stack admits no authorized client, yet any viewer on a broken-IPv6
      // path (an address configured but black-holed -- common on enterprise
      // nets) has its browser prefer IPv6 (RFC 6724), stall on the dead path,
      // and never fall back -- the homepage and /api/search "spin" indefinitely.
      // Confirmed 2026-05-31 from a WCM client: IPv4 edge 200 in <0.4s, every
      // AAAA hung. Re-enable only once WCM IPv6 egress is verified end-to-end.
      enableIpv6: false,
      minimumProtocolVersion: cloudfront.SecurityPolicyProtocol.TLS_V1_2_2021,
    });
    // #2503 ordering: the page object must exist before `errorResponses`
    // points at it, so the distribution update waits on the PutObject.
    this.distribution.node.addDependency(originDownPage);

    // ------------------------------------------------------------------
    // Outputs.
    // ------------------------------------------------------------------
    new CfnOutput(this, "DistributionDomainName", {
      value: this.distribution.distributionDomainName,
      description: "SPS CloudFront distribution domain (*.cloudfront.net)",
    });
    new CfnOutput(this, "DistributionId", {
      value: this.distribution.distributionId,
      description: "SPS CloudFront distribution id",
    });
    new CfnOutput(this, "LogsBucketName", {
      value: this.logsBucket.bucketName,
      description: "SPS CloudFront access logs bucket",
    });
    // Consumed by the deploy workflow's "Sync static assets to S3" step
    // (#700). The step self-skips if this output is absent (Edge not yet
    // redeployed with Layer 2), matching the resilient discovery pattern used
    // for the ETL repo / db-bootstrap task family.
    new CfnOutput(this, "StaticAssetsBucketName", {
      value: staticBucket.bucketName,
      description: "SPS static-asset bucket (/_next/static/*) for additive deploy sync",
    });
  }
}
