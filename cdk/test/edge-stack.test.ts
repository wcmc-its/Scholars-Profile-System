import * as fs from "node:fs";
import * as path from "node:path";
import { Match, Template } from "aws-cdk-lib/assertions";
import { AppStack } from "../lib/app-stack";
import { EdgeStack, legacyHostRedirectCode } from "../lib/edge-stack";
import { NetworkStack } from "../lib/network-stack";
import { type SpsEnvConfig } from "../lib/config";
import { makeFixture } from "./test-utils";

interface BuildResult {
  template: Template;
  stack: EdgeStack;
}

function buildEdgeStack(
  envName: "staging" | "prod",
  options?: { customDomain?: string; certArn?: string; allowedCidrs?: string },
  envConfigOverride: Partial<SpsEnvConfig> = {},
): BuildResult {
  const fixture = makeFixture(envName);
  const envConfig = { ...fixture.envConfig, ...envConfigOverride };
  if (options?.customDomain) {
    fixture.app.node.setContext("edgeCustomDomain", options.customDomain);
  }
  if (options?.certArn) {
    fixture.app.node.setContext("edgeCertArn", options.certArn);
  }
  if (options?.allowedCidrs) {
    fixture.app.node.setContext("edgeAllowedCidrs", options.allowedCidrs);
  }
  const network = new NetworkStack(fixture.app, `Sps-Network-${envName}`, {
    env: fixture.env,
    envConfig,
  });
  const app = new AppStack(fixture.app, `Sps-App-${envName}`, {
    env: fixture.env,
    envConfig,
    vpc: network.vpc,
  });
  const stack = new EdgeStack(fixture.app, `Sps-Edge-${envName}`, {
    env: fixture.env,
    envConfig,
    deployRoleArn: app.deployRole.roleArn,
  });
  return { template: Template.fromStack(stack), stack };
}

// Same allow-set used across the AppStack / DataStack synth-time guards
// (Footgun #5 / #6, PRs #401/#402). Re-applied here so CloudFront / S3 /
// ResponseHeadersPolicy descriptions can't smuggle a banned character past
// `cdk synth`.
const EC2_DESCRIPTION_ALLOWED = /^[a-zA-Z0-9. _\-:/()#,@[\]+=&;{}!$*]+$/;

// ---------------------------------------------------------------------------
// #490 / #624 synth-time guard.
//
// A Next.js route that reads the query string at the SSR origin -- a server
// `page.tsx` awaiting `searchParams`, or a `route.ts` reading it -- MUST have a
// CloudFront behavior that forwards the query string to the origin. Without one
// it falls to the default Managed-CachingOptimized behavior (cache policy
// QueryString=none), so CloudFront strips `?q` before the origin AND caches one
// query-less response for every request. #490 broke `/api/search`; #624 broke
// the `/search` page the same way. Client components using `useSearchParams()`
// read the URL in the browser after hydration and are unaffected -- excluded.
//
// The Next app tree is two levels up from cdk/test/.
const APP_DIR = path.resolve(__dirname, "../../app");

// Documented backlog (#634): routes that read the query string with no
// forwarding behavior when this guard landed. The guard RATCHETS -- a NEW
// uncovered route fails the test. ALL 12 baseline routes were fixed in #634
// (Group A -> CachingDisabled + AllViewer; the cacheable Group B pages ->
// custom query-keyed cache policy), so this baseline is now EMPTY. Any route
// that reads `searchParams` without a forwarding behavior now fails the test
// outright. Do not re-add entries here to "unblock" a break -- give the route
// a real behavior in edge-stack.ts instead.
const KNOWN_UNCOVERED_QUERY_ROUTES: ReadonlySet<string> = new Set([]);

// #634 Group B -- the CACHEABLE pages whose behaviors use the custom
// query-keyed cache policy (per-query cache key, cookies stripped) instead of
// CachingDisabled + AllViewer. Everything else among the additional behaviors
// is uncacheable.
const QUERY_KEYED_PATTERNS: ReadonlySet<string> = new Set([
  "/scholars/*",
  "/departments/*",
  "/centers/*",
  "/topics/*/scholars",
  "/methods/*/*/scholars",
]);

// The exact query-string allow-list on the custom cache policy: the union of
// params the Group B pages read (/scholars/* -> mentees-sort; dept/center/
// division -> page/tab/sort/stage; topics/*/scholars -> q/role/sub/letter;
// methods/*/*/scholars -> q/role/page), plus Next 16's `_rsc` cache-busting
// param, which the origin validates on every Flight request (dropping it
// 307-loops every prefetch to the browser redirect cap).
const QUERY_KEYED_ALLOWLIST = [
  "mentees-sort",
  "page",
  "tab",
  "sort",
  "q",
  "role",
  "sub",
  "letter",
  "stage",
  "_rsc",
] as const;

// Headers on both cacheable page policies: the RSC representation split plus
// Next-Router-Segment-Prefetch, which the origin needs to answer a segment
// prefetch and which feeds the `_rsc` hash.
const RSC_KEY_HEADERS = [
  "Next-Router-Prefetch",
  "Next-Router-Segment-Prefetch",
  "Next-Router-State-Tree",
  "Next-Url",
  "RSC",
] as const;

/** Map an app route file to its URL path: drop the route-group `(...)` segments
 *  and the `page`/`route` filename; collapse `[dynamic]` segments to `*`. */
function routePatternFor(file: string): string {
  const rel = path
    .relative(APP_DIR, file)
    .replace(/\\/g, "/")
    .replace(/\/(page|route)\.(t|j)sx?$/, "");
  const segs = rel.split("/").filter((s) => s && !/^\(.*\)$/.test(s));
  return "/" + segs.map((s) => (/^\[.*\]$/.test(s) ? "*" : s)).join("/");
}

/** Server `page.tsx` / `route.ts` files that read `searchParams` (excluding
 *  `'use client'` components, whose `useSearchParams()` is browser-side). */
function findServerQueryDependentRoutes(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, ent.name);
      if (ent.isDirectory()) {
        walk(p);
        continue;
      }
      if (!/^(page|route)\.(t|j)sx?$/.test(ent.name)) continue;
      const src = fs.readFileSync(p, "utf8");
      if (/^\s*['"]use client['"]/m.test(src)) continue;
      if (!/\bsearchParams\b/.test(src)) continue;
      out.push(routePatternFor(p));
    }
  };
  walk(dir);
  return [...new Set(out)];
}

/** Server `route.ts` files exporting a MUTATING handler (POST/PUT/PATCH/
 *  DELETE). These need a CloudFront behavior that allows the method: the
 *  default cacheable behavior allows only GET/HEAD/OPTIONS, so an uncovered
 *  mutating route is 403'd at the edge before the origin ever sees it. Sibling
 *  of the query-string guard above (route handlers cannot be `'use client'`,
 *  so no exclusion is needed). */
function findServerMutatingRoutes(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, ent.name);
      if (ent.isDirectory()) {
        walk(p);
        continue;
      }
      if (!/^route\.(t|j)sx?$/.test(ent.name)) continue;
      const src = fs.readFileSync(p, "utf8");
      if (!/export\s+(async\s+)?function\s+(POST|PUT|PATCH|DELETE)\b/.test(src)) {
        continue;
      }
      out.push(routePatternFor(p));
    }
  };
  walk(dir);
  return [...new Set(out)];
}

/** A CloudFront PathPattern covers a route. CloudFront's `*` matches any run
 *  of characters (slashes included) anywhere in the pattern, so the family
 *  feed's mid-pattern glob (`/api/methods/<*>/<*>/publications`) also covers a
 *  static segment in that position (`/api/methods/<*>/all/publications`). A
 *  route's own `*` (a dynamic segment) is tested as one opaque sample value,
 *  which a pattern can only match through a `*` of its own, never a literal. */
function behaviorCovers(pattern: string, route: string): boolean {
  const re = new RegExp(
    "^" + pattern.split("*").map((lit) => lit.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$",
  );
  return re.test(route.replace(/\*/g, "\u0000dynamic\u0000"));
}

describe("EdgeStack", () => {
  describe("prod", () => {
    const { template } = buildEdgeStack("prod");

    it("matches the snapshot", () => {
      expect(template.toJSON()).toMatchSnapshot();
    });

    it("every server route reading the query string has a query-forwarding behavior (#490 / #624 guard)", () => {
      // Sanity: we're scanning the real app tree, not silently passing on an
      // empty walk.
      expect(fs.existsSync(APP_DIR)).toBe(true);
      const dist = (
        Object.values(
          template.findResources("AWS::CloudFront::Distribution"),
        )[0].Properties as Record<string, unknown>
      ).DistributionConfig as Record<string, unknown>;
      const behaviorPatterns = (
        dist.CacheBehaviors as Array<Record<string, unknown>>
      ).map((b) => b.PathPattern as string);

      const routes = findServerQueryDependentRoutes(APP_DIR);
      expect(routes.length).toBeGreaterThan(0);

      // A route reading the query string that is neither forwarded by a behavior
      // nor a documented #634 baseline entry is a new #490/#624-class break.
      const newlyUncovered = routes.filter(
        (r) =>
          !KNOWN_UNCOVERED_QUERY_ROUTES.has(r) &&
          !behaviorPatterns.some((p) => behaviorCovers(p, r)),
      );
      expect(newlyUncovered).toEqual([]);

      // Ratchet hygiene: once a baseline route gets a forwarding behavior, drop
      // it from KNOWN_UNCOVERED. Fails loudly so the backlog can't go stale.
      const staleBaseline = [...KNOWN_UNCOVERED_QUERY_ROUTES].filter((r) =>
        behaviorPatterns.some((p) => behaviorCovers(p, r)),
      );
      expect(staleBaseline).toEqual([]);
    });

    it("every server route with a mutating handler has a behavior that allows the method (POST 403 guard)", () => {
      // Sibling of the query-string guard: a route.ts exporting POST/PUT/PATCH/
      // DELETE that is not covered by an ALLOW_ALL behavior falls to the
      // default cacheable behavior (GET/HEAD/OPTIONS only) and is 403'd at the
      // edge before reaching the origin. This bit /api/csp-report,
      // /api/nih-resolve, /api/feedback/submit, and the POST /api/export/*
      // route (caught fixing #634).
      expect(fs.existsSync(APP_DIR)).toBe(true);
      const dist = (
        Object.values(
          template.findResources("AWS::CloudFront::Distribution"),
        )[0].Properties as Record<string, unknown>
      ).DistributionConfig as Record<string, unknown>;
      const behaviors = dist.CacheBehaviors as Array<Record<string, unknown>>;
      // Only behaviors whose AllowedMethods include POST forward a mutation.
      // The default behavior is GET/HEAD/OPTIONS and is intentionally excluded.
      const postBehaviorPatterns = behaviors
        .filter((b) => (b.AllowedMethods as string[]).includes("POST"))
        .map((b) => b.PathPattern as string);

      const mutatingRoutes = findServerMutatingRoutes(APP_DIR);
      expect(mutatingRoutes.length).toBeGreaterThan(0);

      const uncovered = mutatingRoutes.filter(
        (r) => !postBehaviorPatterns.some((p) => behaviorCovers(p, r)),
      );
      expect(uncovered).toEqual([]);
    });

    describe("Resource counts (the plan's § Acceptance criteria)", () => {
      it("creates exactly one CloudFront distribution and two response-headers policies", () => {
        template.resourceCountIs("AWS::CloudFront::Distribution", 1);
        // Two policies: `sps-security-headers-*` (HSTS, applied to assets +
        // uncacheable + Group B) and `sps-html-headers-*` (HSTS + a
        // `max-age=0, must-revalidate` Cache-Control override, applied to the
        // HTML default behavior so a document never outlives a deploy).
        template.resourceCountIs(
          "AWS::CloudFront::ResponseHeadersPolicy",
          2,
        );
      });

      it("creates two S3 buckets (access-logs target + static-asset origin)", () => {
        // LogsBucket (CloudFront standard logs) + StaticAssetsBucket
        // (/_next/static/* S3 origin, #700).
        template.resourceCountIs("AWS::S3::Bucket", 2);
      });

      it("enables CloudFront additional metrics (one monitoring subscription)", () => {
        // publishAdditionalMetrics: true -- backs the dashboard OriginLatency
        // panel (ObservabilityStack). Synthesizes a MonitoringSubscription.
        template.resourceCountIs("AWS::CloudFront::MonitoringSubscription", 1);
      });
    });

    describe("Distribution behaviors (acceptance #2..#8)", () => {
      const distributions = (): Array<Record<string, unknown>> =>
        Object.values(
          template.findResources("AWS::CloudFront::Distribution"),
        ).map((r) => r.Properties as Record<string, unknown>);

      it("has one default behavior plus thirty-seven additional cache behaviors (acceptance #2)", () => {
        const props = distributions()[0];
        const dc = props.DistributionConfig as Record<string, unknown>;
        const defaultBehavior = dc.DefaultCacheBehavior as Record<string, unknown>;
        const cacheBehaviors = dc.CacheBehaviors as Array<Record<string, unknown>>;
        expect(defaultBehavior).toBeDefined();
        // 24 prior behaviors + the `/_next/static/*` long-cache behavior + the
        // two #824 method routes (/api/methods/*/*/publications, /methods/*/*/scholars)
        // + the #866 `/api/profile/*` internal-viewer reveal behavior
        // + the #974 Phase 2 `/api/units/*/*/members` method-facet route
        // + the #967 `/api/scholar/*/method-exemplar` representative-paper hover
        // + the two GrantRecs Phase 2 matcher routes
        // (/api/scholars/*/opportunities, /api/opportunities/*/researchers)
        // + the GrantRecs slice-3 browse list (/api/opportunities)
        // + the `/api/scholar/*/grants` funding-row fetcher
        // + `/edge-ip`, the off-network block page's IP echo (CloudFront
        // Function only, never reaches the origin)
        // + `/_sps-errors/*`, the #2503 origin-down page (S3 origin, direct)
        // + `/api/topics/*/activity`, the topic grants and trials feed.
        expect(cacheBehaviors).toHaveLength(38);
      });

      it("evaluates additional behaviors in the spec-defined order (static first, then uncacheable, then #634 query-keyed)", () => {
        const props = distributions()[0];
        const dc = props.DistributionConfig as Record<string, unknown>;
        const cacheBehaviors = dc.CacheBehaviors as Array<Record<string, unknown>>;
        const paths = cacheBehaviors.map((b) => b.PathPattern as string);
        expect(paths).toEqual([
          // -- Immutable build assets (long-cache, CachingOptimized) ------
          "/_next/static/*",
          // -- #2503 origin-down page (S3 origin directly, no ALB fallback) -
          "/_sps-errors/*",
          // -- Off-network block page IP echo (CloudFront Function only) ---
          "/edge-ip",
          // -- Uncacheable (CachingDisabled + AllViewer) ------------------
          "/api/edit*",
          "/api/impersonation*",
          "/edit*",
          "/api/auth/*",
          "/api/revalidate*",
          "/api/health/*",
          "/api/analytics",
          "/api/export/*",
          // Mutating POST routes that fell to the default GET-only behavior
          // (-> 403 at the edge); now ALLOW_ALL.
          "/api/csp-report",
          "/api/nih-resolve",
          "/api/feedback/submit",
          // `/api/search*` -- query-string-dependent dynamic GET; must not hit
          // the cacheable default (which strips `?q=` and caches). See edge-stack.ts.
          "/api/search*",
          // `/search*` -- the search PAGE has the same query-string-strip failure
          // mode as the API (#624); without this behavior CloudFront drops `?q`
          // and the page renders the query-less "browse all" default for every
          // search. See edge-stack.ts.
          "/search*",
          // #634 Group A -- dynamic query-string routes that must never cache.
          "/api/directory/people",
          "/api/nih-portfolio",
          // #3889 ED profile list -- bearer-gated, forwards Authorization.
          "/api/scholars",
          "/api/scholars/*/popover-context",
          // #967 method-badge representative-paper hover -- reads `?family=`.
          "/api/scholar/*/method-exemplar",
          // Funding-row representative grants -- reads `?q=`.
          "/api/scholar/*/grants",
          "/api/topics/*/publications",
          // Topic grants and trials feed (TOPIC_FEED_GRANTS_TRIALS).
          "/api/topics/*/activity",
          "/api/methods/*/*/publications",
          // #974 Phase 2 dept/division method-facet roster -- reads `?method=`;
          // AllViewer forwards it past the cacheable default's allow-list.
          "/api/units/*/*/members",
          // #866 internal-viewer reveal -- uncacheable so a sensitive-family
          // reveal is never cached + served to another viewer.
          "/api/profile/*",
          "/about/feedback",
          // The two co-pub export routes MUST precede `/scholars/*` below:
          // CloudFront is first-match-wins in list order and `/scholars/*`
          // (a `*` glob spanning slashes) would otherwise swallow them and
          // cache the download.
          "/scholars/*/co-pubs/export",
          "/scholars/*/co-pubs/*/export",
          // GrantRecs Phase 2 matcher routes -- forward "Grants for me" (reads
          // sort/weights/limit) + reverse "Find researchers" (admin, reads
          // sort/stageLens/limit). AllViewer forwards the query past the
          // cacheable default's allow-list. Precede `/scholars/*` (Group B).
          "/api/scholars/*/opportunities",
          "/api/opportunities/*/researchers",
          // GrantRecs slice 3 -- opportunity browse list (admin, reads
          // q/includeGrantsGov/limit). The `/*/researchers` glob does not cover
          // the bare collection path, so it needs its own exact behavior.
          "/api/opportunities",
          // -- #634 Group B -- query-keyed CACHEABLE pages (custom policy) --
          "/scholars/*",
          "/departments/*",
          "/centers/*",
          "/topics/*/scholars",
          "/methods/*/*/scholars",
        ]);
      });

      it("default behavior uses the custom RSC-aware cache policy (acceptance #3)", () => {
        const props = distributions()[0];
        const dc = props.DistributionConfig as Record<string, unknown>;
        const defaultBehavior = dc.DefaultCacheBehavior as Record<string, unknown>;
        // No longer Managed-CachingOptimized: a stack-local policy that mirrors
        // it but keys on the RSC headers so App Router soft navigation works.
        // CDK references it by logical id (a `Ref`); resolve `sps-default-rsc-*`.
        const policies = template.findResources("AWS::CloudFront::CachePolicy");
        const defaultPolicyLogicalId = Object.entries(policies).find(
          ([, r]) =>
            (
              (r.Properties as Record<string, unknown>)
                .CachePolicyConfig as Record<string, unknown>
            ).Name === "sps-default-rsc-prod",
        )?.[0];
        expect(defaultPolicyLogicalId).toBeDefined();
        expect(defaultBehavior.CachePolicyId).toEqual({
          Ref: defaultPolicyLogicalId,
        });
      });

      it("uncacheable behaviors use Managed-CachingDisabled; #634 Group B uses the custom query-keyed policy (acceptance #3)", () => {
        const props = distributions()[0];
        const dc = props.DistributionConfig as Record<string, unknown>;
        const cacheBehaviors = dc.CacheBehaviors as Array<Record<string, unknown>>;
        // The custom cache policy is a stack-local resource; CDK references it
        // by logical id (a `Ref`), not the managed-policy UUID. Three custom
        // policies now exist (default RSC-aware + query-keyed + search-API
        // compressible); resolve each by name.
        const customPolicyLogicalId = Object.entries(
          template.findResources("AWS::CloudFront::CachePolicy"),
        ).find(
          ([, r]) =>
            (
              (r.Properties as Record<string, unknown>)
                .CachePolicyConfig as Record<string, unknown>
            ).Name === "sps-query-keyed-prod",
        )?.[0];
        const searchPolicyLogicalId = Object.entries(
          template.findResources("AWS::CloudFront::CachePolicy"),
        ).find(
          ([, r]) =>
            (
              (r.Properties as Record<string, unknown>)
                .CachePolicyConfig as Record<string, unknown>
            ).Name === "sps-search-nostore-compress-prod",
        )?.[0];
        const popoverPolicyLogicalId = Object.entries(
          template.findResources("AWS::CloudFront::CachePolicy"),
        ).find(
          ([, r]) =>
            (
              (r.Properties as Record<string, unknown>)
                .CachePolicyConfig as Record<string, unknown>
            ).Name === "sps-popover-context-prod",
        )?.[0];
        expect(searchPolicyLogicalId).toBeDefined();
        for (const behavior of cacheBehaviors) {
          const path = behavior.PathPattern as string;
          if (path === "/_next/static/*" || path === "/_sps-errors/*") {
            // Immutable build assets -- Managed-CachingOptimized id (long TTL,
            // respects the origin's `immutable, max-age=1y`). The #2503
            // origin-down page uses it too, honoring its object max-age=300.
            expect(behavior.CachePolicyId).toBe(
              "658327ea-f89d-4fab-a63d-7e88639e58f6",
            );
          } else if (QUERY_KEYED_PATTERNS.has(path)) {
            // #634 Group B -- custom `sps-query-keyed-*` policy (a Ref).
            expect(behavior.CachePolicyId).toEqual({ Ref: customPolicyLogicalId });
          } else if (path === "/api/search*") {
            // Custom no-store-but-compressible policy: CachingDisabled TTLs
            // (0/0/1s) plus gzip/brotli support so `compress: true` fires on
            // the large search JSON -- Managed-CachingDisabled hard-codes the
            // Accept-Encoding flags off.
            expect(behavior.CachePolicyId).toEqual({
              Ref: searchPolicyLogicalId,
            });
          } else if (path === "/api/scholars") {
            // #3889 bearer API: Authorization in the key so CloudFront
            // forwards it; the origin's no-store keeps it uncached.
            const [bearer] = Object.values(
              template.findResources("AWS::CloudFront::CachePolicy", {
                Properties: { CachePolicyConfig: { Name: "sps-bearer-api-nostore-prod" } },
              }),
            );
            expect(bearer.Properties).toMatchObject({
              CachePolicyConfig: {
                ParametersInCacheKeyAndForwardedToOrigin: {
                  HeadersConfig: { HeaderBehavior: "whitelist", Headers: ["Authorization"] },
                },
              },
            });
            expect(behavior.CachePolicyId).toMatchObject({ Ref: expect.any(String) });
          } else if (path === "/api/scholars/*/popover-context") {
            // Public, cookie-free hover JSON: origin-driven TTL capped at 5 min.
            expect(behavior.CachePolicyId).toEqual({
              Ref: popoverPolicyLogicalId,
            });
          } else {
            // Managed-CachingDisabled id.
            expect(behavior.CachePolicyId).toBe(
              "4135ea2d-6df8-44a3-9df3-4b5a84be39ad",
            );
          }
        }
      });

      it("uncacheable behaviors use Managed-AllViewer; #634 Group B has NO origin request policy (cookies stripped) (acceptance #4)", () => {
        const props = distributions()[0];
        const dc = props.DistributionConfig as Record<string, unknown>;
        const cacheBehaviors = dc.CacheBehaviors as Array<Record<string, unknown>>;
        // #866 -- the two internal-viewer behaviors use a stack-local origin
        // request policy (ALL_VIEWER + CloudFront-Viewer-Address), referenced by
        // logical id (a `Ref`), not the Managed-AllViewer UUID. Resolve it by name.
        const internalViewerOrpLogicalId = Object.entries(
          template.findResources("AWS::CloudFront::OriginRequestPolicy"),
        ).find(
          ([, r]) =>
            (
              (r.Properties as Record<string, unknown>)
                .OriginRequestPolicyConfig as Record<string, unknown>
            ).Name === "sps-internal-viewer-prod",
        )?.[0];
        expect(internalViewerOrpLogicalId).toBeDefined();
        const INTERNAL_VIEWER_ORP_PATHS = new Set([
          "/api/profile/*",
          "/api/export/*",
        ]);
        for (const behavior of cacheBehaviors) {
          const path = behavior.PathPattern as string;
          if (
            path === "/_next/static/*" ||
            path === "/_sps-errors/*" ||
            path === "/edge-ip" ||
            QUERY_KEYED_PATTERNS.has(path)
          ) {
            // `/_next/static/*` (immutable assets) and Group B (highest-traffic
            // pages) must NOT forward cookies -- it would fragment the cache.
            // `/edge-ip` never issues an origin request at all: its
            // viewer-request function returns a synthetic response, so an
            // origin request policy would be dead configuration.
            expect(behavior.OriginRequestPolicyId).toBeUndefined();
          } else if (INTERNAL_VIEWER_ORP_PATHS.has(path)) {
            // #866 internal-viewer ORP (forwards CloudFront-Viewer-Address) -- a Ref.
            expect(behavior.OriginRequestPolicyId).toEqual({
              Ref: internalViewerOrpLogicalId,
            });
          } else {
            // Managed-AllViewer id.
            expect(behavior.OriginRequestPolicyId).toBe(
              "216adef6-5c7f-47e4-b989-5492eafa07d3",
            );
          }
        }
      });

      it("default behavior forwards NO cookies and NO query strings to the origin (acceptance #5 -- prevents cookie leak)", () => {
        // #1930/#1931 briefly attached an origin request policy here (to
        // forward the viewer Host for middleware redirects); #1944 retired it
        // once #1935 moved that redirect logic onto the configured SITE_URL,
        // so `OriginRequestPolicyId === undefined` (no policy at all) is the
        // expected shape again. This assertion tolerates either shape so it
        // keeps pinning acceptance #5's actual intent -- nothing cookie- or
        // query-bearing reaches the origin on the cached HTML path -- rather
        // than the proxy of "no policy".
        const props = distributions()[0];
        const dc = props.DistributionConfig as Record<string, unknown>;
        const defaultBehavior = dc.DefaultCacheBehavior as Record<string, unknown>;
        const orpRef = defaultBehavior.OriginRequestPolicyId as
          | { Ref?: string }
          | undefined;
        if (orpRef === undefined) return; // no policy is still acceptable.

        const logicalId = orpRef.Ref;
        expect(logicalId).toBeDefined();
        const orp = Object.entries(
          template.findResources("AWS::CloudFront::OriginRequestPolicy"),
        ).find(([id]) => id === logicalId)?.[1];
        expect(orp).toBeDefined();
        const cfg = (orp!.Properties as Record<string, unknown>)
          .OriginRequestPolicyConfig as Record<string, unknown>;

        expect(cfg.CookiesConfig).toEqual({ CookieBehavior: "none" });
        expect(cfg.QueryStringsConfig).toEqual({ QueryStringBehavior: "none" });
        // And it must NOT be a blanket all-viewer forward, which would carry
        // cookies regardless of the two configs above.
        const headers = cfg.HeadersConfig as Record<string, unknown>;
        expect(headers.HeaderBehavior).toBe("whitelist");
      });

      it("prod origin is the NetScaler VIP, HTTPS-only on 443; static-asset S3 origin uses OAC (acceptance #6, #700, #1507)", () => {
        const props = distributions()[0];
        const dc = props.DistributionConfig as Record<string, unknown>;
        const ods = dc.Origins as Array<Record<string, unknown>>;
        // Three origins: the NetScaler VIP (custom, HTTPS-only, #1507 cutover) +
        // the static-asset S3 bucket twice -- once as the primary of the
        // /_next/static/* origin group (#700), once bound directly to the
        // #2503 /_sps-errors/* behavior. Both S3 entries share one OAC.
        expect(ods).toHaveLength(3);
        const albOrigin = ods.find((o) => o.CustomOriginConfig !== undefined);
        expect(albOrigin?.DomainName).toBe("cf-ns-scholars.weill.cornell.edu");
        const config = albOrigin?.CustomOriginConfig as Record<string, unknown>;
        expect(config.OriginProtocolPolicy).toBe("https-only");
        expect(config.HTTPSPort).toBe(443);
        // The S3 origin is OAC-backed: it carries an OriginAccessControlId and
        // (since it's a bucket) no CustomOriginConfig.
        const s3Origin = ods.find((o) => o.CustomOriginConfig === undefined);
        expect(s3Origin?.OriginAccessControlId).toBeDefined();
        expect(s3Origin?.S3OriginConfig).toBeDefined();
      });

      it("with edgeOriginCertArn seeded, the ALB origin runs HTTPS_ONLY on the custom hostname over TLSv1.2, keeping X-Origin-Verify (#1507)", () => {
        const { template: httpsTemplate } = buildEdgeStack("prod", undefined, {
          edgeOriginCertArn:
            "arn:aws:acm:us-east-1:123456789012:certificate/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
          edgeOriginHostname: "scholars-origin.weill.cornell.edu",
        });
        const dc = (
          Object.values(
            httpsTemplate.findResources("AWS::CloudFront::Distribution"),
          )[0].Properties as Record<string, unknown>
        ).DistributionConfig as Record<string, unknown>;
        const ods = dc.Origins as Array<Record<string, unknown>>;
        const albOrigin = ods.find(
          (o) => o.DomainName === "scholars-origin.weill.cornell.edu",
        );
        expect(albOrigin).toBeDefined();
        const config = albOrigin?.CustomOriginConfig as Record<string, unknown>;
        expect(config.OriginProtocolPolicy).toBe("https-only");
        expect(config.HTTPSPort).toBe(443);
        expect(config.OriginSSLProtocols).toEqual(["TLSv1.2"]);
        // The origin-protection contract (X-Origin-Verify) survives the flip.
        const headers =
          (albOrigin?.OriginCustomHeaders as Array<{ HeaderName?: string }>) ??
          [];
        expect(headers.map((h) => h.HeaderName)).toContain("X-Origin-Verify");
      });

      it("with the cert seeded but NO origin hostname, CloudFront stays HTTP_ONLY on the ALB DNS name (NetScaler :443 without an edge flip)", () => {
        // The ALB :443 listener (AppStack) is gated on the cert alone, so a
        // NetScaler front can be served by seeding ONLY edgeOriginCertArn. This
        // leg must NOT move with it -- the origin hostname does not resolve yet,
        // and an HTTPS_ONLY origin pointed at an unresolvable name is an outage.
        const { template: certOnlyTemplate } = buildEdgeStack("prod", undefined, {
          edgeOriginCertArn:
            "arn:aws:acm:us-east-1:123456789012:certificate/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
          edgeOriginHostname: "",
        });
        const dc = (
          Object.values(
            certOnlyTemplate.findResources("AWS::CloudFront::Distribution"),
          )[0].Properties as Record<string, unknown>
        ).DistributionConfig as Record<string, unknown>;
        const ods = dc.Origins as Array<Record<string, unknown>>;
        const albOrigin = ods.find((o) => o.CustomOriginConfig !== undefined);
        const config = albOrigin?.CustomOriginConfig as Record<string, unknown>;
        expect(config.OriginProtocolPolicy).toBe("http-only");
        expect(config.HTTPPort).toBe(80);
      });

      it("origin sends an X-Origin-Verify custom header (acceptance #7)", () => {
        const props = distributions()[0];
        const dc = props.DistributionConfig as Record<string, unknown>;
        const ods = dc.Origins as Array<Record<string, unknown>>;
        const origin = ods[0];
        const customHeaders =
          (origin?.OriginCustomHeaders as Array<{ HeaderName?: string; HeaderValue?: unknown }>) ??
          [];
        const verify = customHeaders.find((h) => h.HeaderName === "X-Origin-Verify");
        expect(verify).toBeDefined();
        // The header value is a CFN dynamic reference; CDK emits the
        // FRIENDLY-NAME form (`{{resolve:secretsmanager:<name>:SecretString:::}}`)
        // via SecretValue.secretsManager(name). The secret value itself never
        // appears in the template.
        const serialized = JSON.stringify(verify?.HeaderValue);
        expect(serialized).toMatch(/\{\{resolve:secretsmanager:/);
        expect(serialized).toContain(
          "scholars/prod/edge/origin-shared-secret",
        );
        // Guard the #431-blocker-#5 footgun that broke the first Edge deploy:
        // Secret.fromSecretNameV2(...).secretValue emits a PARTIAL-ARN
        // reference Secrets Manager rejects at deploy (ResourceNotFound). The
        // friendly-name form must contain NO ARN.
        expect(serialized).not.toContain("arn:aws:secretsmanager");
      });

      it("default + every additional behavior redirects HTTP to HTTPS (acceptance #8)", () => {
        const props = distributions()[0];
        const dc = props.DistributionConfig as Record<string, unknown>;
        const defaultBehavior = dc.DefaultCacheBehavior as Record<string, unknown>;
        expect(defaultBehavior.ViewerProtocolPolicy).toBe("redirect-to-https");
        const cacheBehaviors = dc.CacheBehaviors as Array<Record<string, unknown>>;
        for (const behavior of cacheBehaviors) {
          expect(behavior.ViewerProtocolPolicy).toBe("redirect-to-https");
        }
      });

      it("default behavior allows GET/HEAD/OPTIONS; writer/auth/etc behaviors allow ALL methods", () => {
        const props = distributions()[0];
        const dc = props.DistributionConfig as Record<string, unknown>;
        const defaultBehavior = dc.DefaultCacheBehavior as Record<string, unknown>;
        const defaultMethods = (defaultBehavior.AllowedMethods as string[]).sort();
        expect(defaultMethods).toEqual(["GET", "HEAD", "OPTIONS"]);
        const cacheBehaviors = dc.CacheBehaviors as Array<Record<string, unknown>>;
        // Per the spec table: /api/edit*, /api/auth/*, /api/revalidate*,
        // /api/analytics need POST; CloudFront's enum collapses to ALLOW_ALL
        // for any of those. The GET-only routes (/edit/*, /api/health/*,
        // /api/export/*) stay on GET/HEAD/OPTIONS. /edit* covers the bare
        // /edit self-editor route too (not just /edit/<cwid>).
        const byPath = new Map<string, string[]>();
        for (const b of cacheBehaviors) {
          byPath.set(
            b.PathPattern as string,
            (b.AllowedMethods as string[]).slice().sort(),
          );
        }
        const allMethods = ["DELETE", "GET", "HEAD", "OPTIONS", "PATCH", "POST", "PUT"];
        const ghOptions = ["GET", "HEAD", "OPTIONS"];
        expect(byPath.get("/api/edit*")).toEqual(allMethods);
        expect(byPath.get("/edit*")).toEqual(ghOptions);
        expect(byPath.get("/api/auth/*")).toEqual(allMethods);
        expect(byPath.get("/api/revalidate*")).toEqual(allMethods);
        expect(byPath.get("/api/health/*")).toEqual(ghOptions);
        expect(byPath.get("/api/analytics")).toEqual(allMethods);
        // `/api/export/*` is a POST handler (publications export); ALLOW_ALL.
        expect(byPath.get("/api/export/*")).toEqual(allMethods);
        // Mutating POST routes that previously 403'd at the GET-only default.
        expect(byPath.get("/api/csp-report")).toEqual(allMethods);
        expect(byPath.get("/api/nih-resolve")).toEqual(allMethods);
        expect(byPath.get("/api/feedback/submit")).toEqual(allMethods);
        expect(byPath.get("/api/search*")).toEqual(ghOptions);
        expect(byPath.get("/search*")).toEqual(ghOptions);
        // #634 -- every Group A dynamic route and Group B cacheable page is
        // a read-only GET/HEAD/OPTIONS surface (form POSTs go to separate
        // already-covered /api/* routes).
        for (const p of [
          "/api/directory/people",
          "/api/nih-portfolio",
          "/api/scholars",
          "/api/scholars/*/popover-context",
          // #967 method-badge representative-paper hover -- GET-only read.
          "/api/scholar/*/method-exemplar",
          // Funding-row representative grants -- GET-only read.
          "/api/scholar/*/grants",
          "/api/topics/*/publications",
          // Topic grants and trials feed (TOPIC_FEED_GRANTS_TRIALS).
          "/api/topics/*/activity",
          "/api/methods/*/*/publications",
          // #866 internal-viewer reveal -- GET-only read.
          "/api/profile/*",
          // #974 Phase 2 org-unit method-facet members feed (plain allViewer,
          // GET-only) -- #991 locks its method set the same way as the siblings.
          "/api/units/*/*/members",
          "/about/feedback",
          "/scholars/*/co-pubs/export",
          "/scholars/*/co-pubs/*/export",
          "/scholars/*",
          "/departments/*",
          "/centers/*",
          "/topics/*/scholars",
          "/methods/*/*/scholars",
        ]) {
          expect(byPath.get(p)).toEqual(ghOptions);
        }
      });
    });

    describe("#668 error-response caching (§4)", () => {
      const customErrorResponses = (): Array<Record<string, unknown>> => {
        const dist = Object.values(
          template.findResources("AWS::CloudFront::Distribution"),
        )[0].Properties as Record<string, unknown>;
        const dc = dist.DistributionConfig as Record<string, unknown>;
        return (dc.CustomErrorResponses as Array<Record<string, unknown>>) ?? [];
      };

      it("caches 404 for 60s and passes the origin 404 through unchanged (no soft-404)", () => {
        const r404 = customErrorResponses().find((e) => e.ErrorCode === 404);
        expect(r404).toBeDefined();
        expect(r404?.ErrorCachingMinTTL).toBe(60);
        // No ResponseCode / ResponsePagePath: CloudFront preserves the origin's
        // 404 status + body. A cached 404 must STAY a 404, never become a 200.
        expect(r404?.ResponseCode).toBeUndefined();
        expect(r404?.ResponsePagePath).toBeUndefined();
      });

      it("never caches a 5xx -- every 5xx declares ErrorCachingMinTTL 0 (ratchet)", () => {
        const byCode = new Map(
          customErrorResponses().map((e) => [e.ErrorCode as number, e]),
        );
        for (const code of [500, 502, 503, 504]) {
          const r = byCode.get(code);
          expect(r).toBeDefined();
          expect(r?.ErrorCachingMinTTL).toBe(0);
        }
        // Ratchet: NO 5xx custom error response may carry a non-zero TTL. Guards
        // a future edit from accidentally pinning a transient origin 5xx at the
        // edge (a 10s blip would otherwise become a multi-minute outage).
        const cachedFiveXx = customErrorResponses().filter(
          (e) =>
            (e.ErrorCode as number) >= 500 &&
            (e.ErrorCachingMinTTL as number) !== 0,
        );
        expect(cachedFiveXx).toEqual([]);
      });
    });

    describe("#2503 branded origin-down page", () => {
      const PAGE_PATH = "/_sps-errors/origin-down.html";
      const distConfig = (): Record<string, unknown> =>
        (
          Object.values(template.findResources("AWS::CloudFront::Distribution"))[0]
            .Properties as Record<string, unknown>
        ).DistributionConfig as Record<string, unknown>;
      const errorResponses = (): Array<Record<string, unknown>> =>
        (distConfig().CustomErrorResponses as Array<Record<string, unknown>>) ?? [];
      const pageWriter = (): [string, Record<string, unknown>] => {
        const writers = Object.entries(template.findResources("Custom::AWS")).filter(
          ([, r]) => JSON.stringify(r.Properties).includes("origin-down.html"),
        );
        expect(writers).toHaveLength(1);
        return writers[0] as [string, Record<string, unknown>];
      };

      it("502/503/504 serve the page with their ORIGINAL status and ttl 0; 404 and 500 untouched", () => {
        const byCode = new Map(errorResponses().map((e) => [e.ErrorCode as number, e]));
        for (const code of [502, 503, 504]) {
          const r = byCode.get(code);
          expect(r?.ResponsePagePath).toBe(PAGE_PATH);
          // Status preserved: monitors and crawlers must still see a 5xx.
          expect(Number(r?.ResponseCode)).toBe(code);
          expect(r?.ErrorCachingMinTTL).toBe(0);
        }
        // 500 = the app is up and rendered its own error; never "cannot be reached".
        expect(byCode.get(500)?.ResponsePagePath).toBeUndefined();
        expect(byCode.get(500)?.ResponseCode).toBeUndefined();
        expect(byCode.get(404)?.ResponsePagePath).toBeUndefined();
      });

      it("the page path is served by a behavior bound DIRECTLY to the S3 origin, never the ALB-fallback origin group", () => {
        const dc = distConfig();
        const behaviors = dc.CacheBehaviors as Array<Record<string, unknown>>;
        // First match wins: the first behavior covering the page path decides.
        const matching = behaviors.find((b) => behaviorCovers(b.PathPattern as string, PAGE_PATH));
        expect(matching?.PathPattern).toBe("/_sps-errors/*");
        const target = matching?.TargetOriginId as string;
        const groupIds = (
          (dc.OriginGroups as Record<string, unknown>).Items as Array<Record<string, unknown>>
        ).map((g) => g.Id);
        expect(groupIds).not.toContain(target);
        const origin = (dc.Origins as Array<Record<string, unknown>>).find((o) => o.Id === target);
        expect(origin?.S3OriginConfig).toBeDefined();
        expect(origin?.OriginAccessControlId).toBeDefined();
        expect(origin?.CustomOriginConfig).toBeUndefined();
      });

      it("adds NO bucket-policy grant: CloudFront read is the existing OAC statement; the deploy role is not widened", () => {
        const statements = Object.values(template.findResources("AWS::S3::BucketPolicy")).flatMap(
          (r) =>
            (
              (r.Properties as Record<string, unknown>).PolicyDocument as {
                Statement: Array<Record<string, unknown>>;
              }
            ).Statement,
        );
        // Nothing in any bucket policy names the error prefix -- the page's
        // only writer is the custom resource's identity policy (next test).
        expect(JSON.stringify(statements)).not.toContain("_sps-errors");
        // Exactly one CloudFront-service grant, read-only, pinned to THIS
        // distribution by SourceArn (the CDK OAC statement for staticS3Origin).
        const cfGrants = statements.filter(
          (s) => (s.Principal as Record<string, unknown> | undefined)?.Service === "cloudfront.amazonaws.com",
        );
        expect(cfGrants).toHaveLength(1);
        expect(cfGrants[0].Action).toBe("s3:GetObject");
        expect(JSON.stringify(cfGrants[0].Condition)).toContain("Distribution830FAC52");
      });

      it("the page writer may PutObject under _sps-errors/* ONLY (cannot touch or prune _next/static)", () => {
        const [, writer] = pageWriter();
        const policies = Object.values(template.findResources("AWS::IAM::Policy")).filter((p) =>
          JSON.stringify(p.Properties).includes("_sps-errors/*"),
        );
        expect(policies).toHaveLength(1);
        const stmts = (
          (policies[0].Properties as Record<string, unknown>).PolicyDocument as {
            Statement: Array<Record<string, unknown>>;
          }
        ).Statement;
        expect(stmts).toHaveLength(1);
        expect(stmts[0].Action).toBe("s3:PutObject");
        const resource = JSON.stringify(stmts[0].Resource);
        expect(resource).toContain("/_sps-errors/*");
        expect(resource).not.toContain("_next/static");
        // No delete anywhere in the writer's grant.
        expect(JSON.stringify(stmts)).not.toMatch(/Delete/);
        // Writes the exact key the error responses point at, as HTML.
        const props = JSON.stringify(writer.Properties);
        expect(props).toContain("_sps-errors/origin-down.html");
        expect(props).toContain("text/html; charset=utf-8");
      });

      it("the distribution DependsOn the page write, so the object exists before errorResponses points at it", () => {
        const [writerId] = pageWriter();
        const dist = Object.values(template.findResources("AWS::CloudFront::Distribution"))[0];
        expect(dist.DependsOn).toEqual(expect.arrayContaining([writerId]));
      });

      it("the page body is the shared edge chrome with no IP echo and no script", () => {
        const [, writer] = pageWriter();
        const props = JSON.stringify(writer.Properties);
        expect(props).toContain("Temporarily unavailable");
        expect(props).toContain("Weill Cornell Medicine");
        expect(props).not.toContain("support@");
        expect(props).not.toContain("edge-ip");
        expect(props).not.toContain("<script");
      });
    });

    describe("#634 query-keyed cache policy (Group B)", () => {
      const policyConfig = (): Record<string, unknown> => {
        const policies = template.findResources(
          "AWS::CloudFront::CachePolicy",
        );
        // Multiple custom policies exist (default RSC-aware, search-API
        // compressible, this one). Select the query-keyed policy by name.
        const cfgs = Object.values(policies).map(
          (e) =>
            (e.Properties as Record<string, unknown>)
              .CachePolicyConfig as Record<string, unknown>,
        );
        const queryKeyed = cfgs.find((c) => c.Name === "sps-query-keyed-prod");
        expect(queryKeyed).toBeDefined();
        return queryKeyed as Record<string, unknown>;
      };

      it("synthesizes exactly one custom cache policy, env-named", () => {
        const cfg = policyConfig();
        expect(cfg.Name).toBe("sps-query-keyed-prod");
      });

      it("includes ONLY the allow-listed query params in the cache key (not ALL)", () => {
        const cfg = policyConfig();
        const params = cfg.ParametersInCacheKeyAndForwardedToOrigin as Record<
          string,
          unknown
        >;
        const qs = params.QueryStringsConfig as Record<string, unknown>;
        expect(qs.QueryStringBehavior).toBe("whitelist");
        const items = (qs.QueryStrings as string[]).slice().sort();
        expect(items).toEqual([...QUERY_KEYED_ALLOWLIST].sort());
      });

      it("every `sp.<param>` a query-keyed page reads is on the allow-list (a missing one is silently stripped)", () => {
        // The behavior-coverage guard above only proves SOME behavior forwards
        // the query string. A param missing from the allow-list still reaches
        // the page as undefined: `?sub=`/`?letter=` on /topics/*/scholars shipped
        // that way and every filter link rendered the unfiltered page.
        // ponytail: matches the `sp.<name>` / `sp["name"]` convention these pages
        // all use; a page that reads its params another way is not scanned.
        const allowed = new Set<string>(QUERY_KEYED_ALLOWLIST);
        const missing: string[] = [];
        const walk = (d: string) => {
          for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
            const p = path.join(d, ent.name);
            if (ent.isDirectory()) {
              walk(p);
              continue;
            }
            if (!/^page\.(t|j)sx?$/.test(ent.name)) continue;
            const route = routePatternFor(p);
            if (![...QUERY_KEYED_PATTERNS].some((pat) => behaviorCovers(pat, route))) continue;
            const src = fs.readFileSync(p, "utf8");
            for (const m of src.matchAll(/\bsp(?:\.([A-Za-z_]\w*)|\[["']([\w-]+)["']\])/g)) {
              const name = m[1] ?? m[2];
              if (!allowed.has(name)) missing.push(`${route} reads ?${name}`);
            }
          }
        };
        walk(APP_DIR);
        expect([...new Set(missing)]).toEqual([]);
      });

      it("does NOT key on cookies; keys on the RSC headers (soft-nav) only", () => {
        const cfg = policyConfig();
        const params = cfg.ParametersInCacheKeyAndForwardedToOrigin as Record<
          string,
          unknown
        >;
        const cookies = params.CookiesConfig as Record<string, unknown>;
        const headers = params.HeadersConfig as Record<string, unknown>;
        expect(cookies.CookieBehavior).toBe("none");
        // RSC header keying so App Router soft navigation TO a Group B page
        // returns the Flight payload, not a cached HTML document.
        expect(headers.HeaderBehavior).toBe("whitelist");
        expect((headers.Headers as string[]).slice().sort()).toEqual(
          [...RSC_KEY_HEADERS].sort(),
        );
        // Accept-Encoding negotiation stays on so gzip/br are served.
        expect(params.EnableAcceptEncodingGzip).toBe(true);
        expect(params.EnableAcceptEncodingBrotli).toBe(true);
      });

      it("mirrors Managed-CachingOptimized TTLs (1s / 1d / 1y)", () => {
        const cfg = policyConfig();
        expect(cfg.MinTTL).toBe(1);
        expect(cfg.DefaultTTL).toBe(86400);
        expect(cfg.MaxTTL).toBe(31536000);
      });
    });

    describe("search-API no-store-but-compressible cache policy", () => {
      const policyConfig = (): Record<string, unknown> => {
        const cfgs = Object.values(
          template.findResources("AWS::CloudFront::CachePolicy"),
        ).map(
          (e) =>
            (e.Properties as Record<string, unknown>)
              .CachePolicyConfig as Record<string, unknown>,
        );
        const cfg = cfgs.find(
          (c) => c.Name === "sps-search-nostore-compress-prod",
        );
        expect(cfg).toBeDefined();
        return cfg as Record<string, unknown>;
      };

      it("caches for at most 1s: the minimum that lets CloudFront compress a header-less response", () => {
        // CloudFront only compresses responses it can store. The search
        // routes send no Cache-Control, so DefaultTTL must be >= 1s or the
        // response is uncacheable and ships raw (verified on staging
        // 2026-07-02 with DefaultTTL 0: policy live, still no
        // content-encoding). 1s, keyed on the full query string, is the
        // deliberate ceiling.
        const cfg = policyConfig();
        expect(cfg.MinTTL).toBe(0);
        expect(cfg.DefaultTTL).toBe(1);
        expect(cfg.MaxTTL).toBe(1);
      });

      it("enables gzip + brotli (the point -- Managed-CachingDisabled hard-codes them off)", () => {
        const params = policyConfig()
          .ParametersInCacheKeyAndForwardedToOrigin as Record<string, unknown>;
        expect(params.EnableAcceptEncodingGzip).toBe(true);
        expect(params.EnableAcceptEncodingBrotli).toBe(true);
      });

      it("keys on the full query string, never cookies or headers", () => {
        const params = policyConfig()
          .ParametersInCacheKeyAndForwardedToOrigin as Record<string, unknown>;
        expect(
          (params.QueryStringsConfig as Record<string, unknown>)
            .QueryStringBehavior,
        ).toBe("all");
        expect(
          (params.CookiesConfig as Record<string, unknown>).CookieBehavior,
        ).toBe("none");
        expect(
          (params.HeadersConfig as Record<string, unknown>).HeaderBehavior,
        ).toBe("none");
      });
    });

    describe("default RSC-aware cache policy (App Router soft navigation)", () => {
      const defaultCacheConfig = (): Record<string, unknown> => {
        const policies = template.findResources(
          "AWS::CloudFront::CachePolicy",
        );
        const cfgs = Object.values(policies).map(
          (e) =>
            (e.Properties as Record<string, unknown>)
              .CachePolicyConfig as Record<string, unknown>,
        );
        const def = cfgs.find((c) => c.Name === "sps-default-rsc-prod");
        expect(def).toBeDefined();
        return def as Record<string, unknown>;
      };

      it("synthesizes the env-named default policy alongside the query-keyed + search ones", () => {
        // Four custom policies: default RSC-aware, #634 query-keyed, the
        // search-API no-store-but-compressible policy, the popover-context one,
        // and the #3889 bearer-API one.
        template.resourceCountIs("AWS::CloudFront::CachePolicy", 5);
        expect(defaultCacheConfig().Name).toBe("sps-default-rsc-prod");
      });

      it("keys on the RSC headers so soft navigation returns the Flight payload", () => {
        const params = defaultCacheConfig()
          .ParametersInCacheKeyAndForwardedToOrigin as Record<string, unknown>;
        const headers = params.HeadersConfig as Record<string, unknown>;
        expect(headers.HeaderBehavior).toBe("whitelist");
        expect((headers.Headers as string[]).slice().sort()).toEqual(
          [...RSC_KEY_HEADERS].sort(),
        );
      });

      it("does not key on cookies; keys on ONLY the `_rsc` query param (Next 16 cache-busting)", () => {
        // `_rsc` must reach the origin or Next 16 307s every Flight request
        // back to itself (prefetch redirect loop). Every other param stays
        // stripped, as under Managed-CachingOptimized.
        const params = defaultCacheConfig()
          .ParametersInCacheKeyAndForwardedToOrigin as Record<string, unknown>;
        const cookies = params.CookiesConfig as Record<string, unknown>;
        const qs = params.QueryStringsConfig as Record<string, unknown>;
        expect(cookies.CookieBehavior).toBe("none");
        expect(qs.QueryStringBehavior).toBe("whitelist");
        expect(qs.QueryStrings).toEqual(["_rsc"]);
        expect(params.EnableAcceptEncodingGzip).toBe(true);
        expect(params.EnableAcceptEncodingBrotli).toBe(true);
      });

      it("clamps the edge TTL to 6h (min 0 / default 60 / max 6h); deploys purge the edge", () => {
        // The load-bearing change: force-static HTML ships `s-maxage=31536000`,
        // and `MaxTTL` is the ceiling CloudFront honors, so that bogus year
        // collapses to 60s -- a rotated-chunk break self-corrects in <=60s
        // instead of persisting for up to a year. `MinTTL` 0 so a no-store page
        // is never force-cached. Immutable `/_next/static/*` is unaffected (its
        // own CachingOptimized behavior).
        const cfg = defaultCacheConfig();
        expect(cfg.MinTTL).toBe(0);
        expect(cfg.DefaultTTL).toBe(60);
        expect(cfg.MaxTTL).toBe(21600);
      });

      it("routes the app origin through Origin Shield in the app's region", () => {
        const dist = Object.values(template.findResources("AWS::CloudFront::Distribution"))[0]
          .Properties as { DistributionConfig: { Origins: Array<Record<string, unknown>> } };
        const app = dist.DistributionConfig.Origins.filter((o) => o.CustomOriginConfig);
        expect(app.length).toBeGreaterThan(0);
        for (const o of app) {
          expect(o.OriginShield).toEqual({ Enabled: true, OriginShieldRegion: "us-east-1" });
        }
      });
    });

    describe("/_next/static/* immutable-asset behavior (HTML/asset cache split)", () => {
      const staticBehavior = (): Record<string, unknown> => {
        const dist = Object.values(
          template.findResources("AWS::CloudFront::Distribution"),
        )[0].Properties as Record<string, unknown>;
        const dc = dist.DistributionConfig as Record<string, unknown>;
        const b = (dc.CacheBehaviors as Array<Record<string, unknown>>).find(
          (x) => x.PathPattern === "/_next/static/*",
        );
        expect(b).toBeDefined();
        return b as Record<string, unknown>;
      };

      it("uses Managed-CachingOptimized (long TTL, respects origin immutable) with cookies stripped", () => {
        const b = staticBehavior();
        expect(b.CachePolicyId).toBe("658327ea-f89d-4fab-a63d-7e88639e58f6");
        expect(b.OriginRequestPolicyId).toBeUndefined();
        expect((b.AllowedMethods as string[]).slice().sort()).toEqual([
          "GET",
          "HEAD",
          "OPTIONS",
        ]);
        expect(b.ViewerProtocolPolicy).toBe("redirect-to-https");
      });

      it("does NOT use the HTML no-store headers policy (assets stay browser-cacheable)", () => {
        // Assets must keep their `immutable` browser caching -- only the HTML
        // default behavior gets the `max-age=0, must-revalidate` override.
        const htmlPolicyLogicalId = Object.entries(
          template.findResources("AWS::CloudFront::ResponseHeadersPolicy"),
        ).find(
          ([, r]) =>
            (
              (r.Properties as Record<string, unknown>)
                .ResponseHeadersPolicyConfig as Record<string, unknown>
            ).Name === "sps-html-headers-prod",
        )?.[0];
        expect(htmlPolicyLogicalId).toBeDefined();
        expect(staticBehavior().ResponseHeadersPolicyId).not.toEqual({
          Ref: htmlPolicyLogicalId,
        });
      });

      it("adds Cross-Origin-Resource-Policy: same-site to the S3-served assets, never overriding the origin (#1945)", () => {
        const policies = template.findResources(
          "AWS::CloudFront::ResponseHeadersPolicy",
        );
        const ref = staticBehavior().ResponseHeadersPolicyId as {
          Ref: string;
        };
        const cfg = (
          policies[ref.Ref].Properties as Record<string, unknown>
        ).ResponseHeadersPolicyConfig as Record<string, unknown>;
        const items = (cfg.CustomHeadersConfig as Record<string, unknown>)
          .Items as Array<Record<string, unknown>>;
        expect(items).toContainEqual({
          Header: "Cross-Origin-Resource-Policy",
          Value: "same-site",
          Override: false,
        });
        // Still no CSP at the edge (ADR-007: the app owns it).
        expect(JSON.stringify(cfg)).not.toContain("ContentSecurityPolicy");
      });
    });

    describe("#1944 viewerHostOrp retired -- legacy VIVO redirects now come from SITE_URL, not the viewer Host", () => {
      // proxy.ts absoluteLocation() used to build redirect Locations from
      // the Host header, which needed #1930/#1931's viewerHostOrp forwarding
      // the viewer's Host onto the default (cached) behavior. #1935 moved that
      // logic onto the configured SITE_URL instead, so nothing on the default
      // behavior reads a forwarded Host any more; #1944 removed the now-unused
      // policy once #1935 was confirmed running in both envs.
      it("the default behavior carries no origin request policy (Host forwarding is gone, not just unused)", () => {
        const stillExists = Object.values(
          template.findResources("AWS::CloudFront::OriginRequestPolicy"),
        ).some(
          (r) =>
            (
              (r.Properties as Record<string, unknown>)
                .OriginRequestPolicyConfig as Record<string, unknown>
            ).Name === "sps-viewer-host-prod",
        );
        expect(stillExists).toBe(false);

        const dist = Object.values(
          template.findResources("AWS::CloudFront::Distribution"),
        )[0].Properties as Record<string, unknown>;
        const dc = dist.DistributionConfig as Record<string, unknown>;
        const defaultBehavior = dc.DefaultCacheBehavior as Record<
          string,
          unknown
        >;
        expect(defaultBehavior.OriginRequestPolicyId).toBeUndefined();
      });

      // The legacy VIVO paths (/display, /individual, /profile) still match no
      // additional behavior, so they still fall through to the (now
      // policy-less) default behavior and still redirect correctly via
      // SITE_URL -- this pins that nothing has claimed them since.
      it("no additional behavior intercepts the legacy VIVO paths (they must fall through to the default)", () => {
        const dist = Object.values(
          template.findResources("AWS::CloudFront::Distribution"),
        )[0].Properties as Record<string, unknown>;
        const dc = dist.DistributionConfig as Record<string, unknown>;
        const patterns = (
          (dc.CacheBehaviors as Array<Record<string, unknown>>) ?? []
        ).map((b) => b.PathPattern as string);

        // If a behavior is ever added for one of these prefixes it must carry
        // Host forwarding too, or the legacy redirects silently break again.
        for (const prefix of ["/display", "/individual", "/profile"]) {
          expect(
            patterns.filter((p) => p.startsWith(prefix)),
          ).toEqual([]);
        }
      });
    });

    describe("HTML default behavior never outlives a deploy (Cache-Control override)", () => {
      it("the default behavior uses the sps-html-headers-* policy", () => {
        const dist = Object.values(
          template.findResources("AWS::CloudFront::Distribution"),
        )[0].Properties as Record<string, unknown>;
        const dc = dist.DistributionConfig as Record<string, unknown>;
        const defaultBehavior = dc.DefaultCacheBehavior as Record<string, unknown>;
        const htmlPolicyLogicalId = Object.entries(
          template.findResources("AWS::CloudFront::ResponseHeadersPolicy"),
        ).find(
          ([, r]) =>
            (
              (r.Properties as Record<string, unknown>)
                .ResponseHeadersPolicyConfig as Record<string, unknown>
            ).Name === "sps-html-headers-prod",
        )?.[0];
        expect(htmlPolicyLogicalId).toBeDefined();
        expect(defaultBehavior.ResponseHeadersPolicyId).toEqual({
          Ref: htmlPolicyLogicalId,
        });
      });

      it("the HTML headers policy overrides viewer Cache-Control to max-age=0, must-revalidate and keeps HSTS", () => {
        template.hasResourceProperties(
          "AWS::CloudFront::ResponseHeadersPolicy",
          {
            ResponseHeadersPolicyConfig: Match.objectLike({
              Name: "sps-html-headers-prod",
              SecurityHeadersConfig: Match.objectLike({
                StrictTransportSecurity: Match.objectLike({
                  IncludeSubdomains: true,
                  Override: true,
                }),
              }),
              CustomHeadersConfig: Match.objectLike({
                Items: Match.arrayWith([
                  Match.objectLike({
                    Header: "Cache-Control",
                    Value: "public, max-age=0, must-revalidate",
                    Override: true,
                  }),
                ]),
              }),
            }),
          },
        );
      });
    });

    describe("static-asset S3 origin + origin-group failover (#700)", () => {
      const distConfig = (): Record<string, unknown> => {
        const dist = Object.values(
          template.findResources("AWS::CloudFront::Distribution"),
        )[0].Properties as Record<string, unknown>;
        return dist.DistributionConfig as Record<string, unknown>;
      };

      it("private static bucket with BlockPublicAccess ALL and a 14-day lifecycle on _next/static/", () => {
        template.hasResourceProperties("AWS::S3::Bucket", {
          PublicAccessBlockConfiguration: Match.objectLike({
            BlockPublicAcls: true,
            BlockPublicPolicy: true,
            IgnorePublicAcls: true,
            RestrictPublicBuckets: true,
          }),
          LifecycleConfiguration: Match.objectLike({
            Rules: Match.arrayWith([
              Match.objectLike({
                Prefix: "_next/static/",
                ExpirationInDays: 14,
                Status: "Enabled",
              }),
            ]),
          }),
        });
      });

      it("creates exactly one Origin Access Control for the S3 origin", () => {
        template.resourceCountIs("AWS::CloudFront::OriginAccessControl", 1);
      });

      it("the /_next/static/* behavior targets an origin group that fails over S3 -> ALB on 403/404", () => {
        const dc = distConfig();
        const groups = dc.OriginGroups as Record<string, unknown>;
        const items = groups.Items as Array<Record<string, unknown>>;
        expect(items).toHaveLength(1);
        const group = items[0];
        const failover = group.FailoverCriteria as Record<string, unknown>;
        const codes = (failover.StatusCodes as Record<string, unknown>)
          .Items as number[];
        expect(codes.slice().sort()).toEqual([403, 404]);
        // The static behavior must route through the origin GROUP, not a bare
        // origin -- that is what gives the ALB fallback.
        const groupId = group.Id as string;
        const staticBehavior = (
          dc.CacheBehaviors as Array<Record<string, unknown>>
        ).find((b) => b.PathPattern === "/_next/static/*");
        expect(staticBehavior?.TargetOriginId).toBe(groupId);
      });

      it("grants the deploy role prefix-scoped s3:PutObject (additive, NO DeleteObject)", () => {
        // Find the static bucket's policy by the _next/static/ prefix it
        // references; assert it grants PutObject and never DeleteObject (the
        // sync is additive so old hashes survive -- granting delete would
        // defeat the point and is least-privilege-wrong).
        const policies = Object.values(
          template.findResources("AWS::S3::BucketPolicy"),
        ).map((r) => JSON.stringify((r.Properties as Record<string, unknown>).PolicyDocument));
        const staticPolicy = policies.find((p) => p.includes("_next/static/*"));
        expect(staticPolicy).toBeDefined();
        expect(staticPolicy).toContain("s3:PutObject");
        expect(staticPolicy).not.toContain("s3:DeleteObject");
      });

      it("exports the StaticAssetsBucketName output for the deploy sync", () => {
        template.hasOutput("StaticAssetsBucketName", {});
      });
    });

    describe("Response headers + logging", () => {
      it("response-headers policy has a non-empty HSTS section (D6 -- B21 layers more on top)", () => {
        template.hasResourceProperties(
          "AWS::CloudFront::ResponseHeadersPolicy",
          {
            ResponseHeadersPolicyConfig: Match.objectLike({
              Name: "sps-security-headers-prod",
              SecurityHeadersConfig: Match.objectLike({
                StrictTransportSecurity: Match.objectLike({
                  AccessControlMaxAgeSec: Match.anyValue(),
                  IncludeSubdomains: true,
                  Override: true,
                }),
              }),
            }),
          },
        );
      });

      it("standard logging is enabled and points at the stack-owned bucket with cf/${env}/ prefix", () => {
        template.hasResourceProperties("AWS::CloudFront::Distribution", {
          DistributionConfig: Match.objectLike({
            Logging: Match.objectLike({
              Bucket: Match.anyValue(),
              Prefix: "cf/prod/",
            }),
          }),
        });
      });

      it("S3 logs bucket enforces BlockPublicAccess and BucketOwnerPreferred for CloudFront log delivery", () => {
        template.hasResourceProperties("AWS::S3::Bucket", {
          PublicAccessBlockConfiguration: Match.objectLike({
            BlockPublicAcls: true,
            BlockPublicPolicy: true,
            IgnorePublicAcls: true,
            RestrictPublicBuckets: true,
          }),
          OwnershipControls: Match.objectLike({
            Rules: Match.arrayWith([
              Match.objectLike({ ObjectOwnership: "BucketOwnerPreferred" }),
            ]),
          }),
        });
      });
    });

    describe("Alias + cert from committed config (#1506)", () => {
      it("with no -c flags, the alias and ACM cert come from config (a bare deploy no longer strips them)", () => {
        const props = Object.values(
          template.findResources("AWS::CloudFront::Distribution"),
        )[0]?.Properties as Record<string, unknown> | undefined;
        const dc = props?.DistributionConfig as Record<string, unknown>;
        // No context flags passed -- these resolve from config.prod.
        expect(dc.Aliases).toEqual([
          "scholars.weill.cornell.edu",
          "vivo.weill.cornell.edu",
          "vivo.med.cornell.edu",
        ]);
        const cert = dc.ViewerCertificate as Record<string, unknown>;
        expect(cert.AcmCertificateArn).toBe(
          "arn:aws:acm:us-east-1:665083158573:certificate/80637162-668f-4742-8bef-c8c0588e5077",
        );
        expect(cert.SslSupportMethod).toBe("sni-only");
      });
    });
  });

  describe("staging", () => {
    const { template } = buildEdgeStack("staging");

    it("matches the snapshot", () => {
      expect(template.toJSON()).toMatchSnapshot();
    });

    it("the X-Origin-Verify header value points at the staging secret name", () => {
      const props = Object.values(
        template.findResources("AWS::CloudFront::Distribution"),
      )[0]?.Properties as Record<string, unknown> | undefined;
      const dc = props?.DistributionConfig as Record<string, unknown>;
      const ods = dc.Origins as Array<Record<string, unknown>>;
      const customHeaders =
        (ods[0]?.OriginCustomHeaders as Array<{ HeaderName?: string; HeaderValue?: unknown }>) ??
        [];
      const verify = customHeaders.find((h) => h.HeaderName === "X-Origin-Verify");
      const serialized = JSON.stringify(verify?.HeaderValue);
      expect(serialized).toContain(
        "scholars/staging/edge/origin-shared-secret",
      );
    });

    it("standard logging prefix is env-prefixed (cf/staging/)", () => {
      template.hasResourceProperties("AWS::CloudFront::Distribution", {
        DistributionConfig: Match.objectLike({
          Logging: Match.objectLike({ Prefix: "cf/staging/" }),
        }),
      });
    });
  });

  describe("custom domain enabled (acceptance #14)", () => {
    const STUB_CERT =
      "arn:aws:acm:us-east-1:123456789012:certificate/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const { template } = buildEdgeStack("prod", {
      customDomain: "scholars.weill.cornell.edu",
      certArn: STUB_CERT,
    });

    it("attaches the alias when -c edgeCustomDomain and -c edgeCertArn are both set", () => {
      template.hasResourceProperties("AWS::CloudFront::Distribution", {
        DistributionConfig: Match.objectLike({
          Aliases: Match.arrayWith(["scholars.weill.cornell.edu"]),
        }),
      });
    });

    it("attaches the ACM certificate (ViewerCertificate references the stub ARN)", () => {
      const props = Object.values(
        template.findResources("AWS::CloudFront::Distribution"),
      )[0]?.Properties as Record<string, unknown> | undefined;
      const dc = props?.DistributionConfig as Record<string, unknown>;
      const cert = dc.ViewerCertificate as Record<string, unknown>;
      expect(cert.AcmCertificateArn).toBe(STUB_CERT);
      expect(cert.SslSupportMethod).toBe("sni-only");
    });
  });

  describe("legacy VIVO host alias (#945)", () => {
    it("prod attaches the vivo.weill and vivo.med hosts beside the canonical alias", () => {
      const { template } = buildEdgeStack("prod");
      template.hasResourceProperties("AWS::CloudFront::Distribution", {
        DistributionConfig: Match.objectLike({
          Aliases: [
            "scholars.weill.cornell.edu",
            "vivo.weill.cornell.edu",
            "vivo.med.cornell.edu",
          ],
        }),
      });
    });

    it("prod runs the redirect on every behavior without its own viewer-request function", () => {
      const { template } = buildEdgeStack("prod");
      const fns = template.findResources("AWS::CloudFront::Function");
      const redirectId = Object.keys(fns).find((id) =>
        id.startsWith("EdgeLegacyHostRedirect"),
      );
      expect(redirectId).toBeDefined();
      const dc = (
        Object.values(template.findResources("AWS::CloudFront::Distribution"))[0]
          .Properties as Record<string, Record<string, unknown>>
      ).DistributionConfig;
      const behaviors = [
        dc.DefaultCacheBehavior,
        ...(dc.CacheBehaviors as Record<string, unknown>[]),
      ] as Record<string, unknown>[];
      for (const b of behaviors) {
        const assoc = b.FunctionAssociations as
          | { EventType: string; FunctionARN: { "Fn::GetAtt": string[] } }[]
          | undefined;
        expect(assoc).toHaveLength(1);
        if (b.PathPattern !== "/edge-ip") {
          expect(assoc![0].FunctionARN["Fn::GetAtt"][0]).toBe(redirectId);
        }
      }
    });

    it("staging has no alias host and no redirect function", () => {
      const { template } = buildEdgeStack("staging");
      template.hasResourceProperties("AWS::CloudFront::Distribution", {
        DistributionConfig: Match.objectLike({
          Aliases: ["scholars-staging.weill.cornell.edu"],
        }),
      });
      template.resourceCountIs("AWS::CloudFront::Function", 1); // edge-ip only
    });

    describe("redirect handler", () => {
      const handler = new Function(
        `${legacyHostRedirectCode("scholars.weill.cornell.edu", [
          "vivo.weill.cornell.edu",
          "vivo.med.cornell.edu",
        ])}; return handler;`,
      )() as (e: unknown) => {
        statusCode?: number;
        headers: Record<string, { value: string }>;
      };
      const run = (host: string, uri: string) =>
        handler({ request: { uri, headers: { host: { value: host } } } });

      it.each([
        ["/display/cwid-aer2006", "/scholars/by-cwid/aer2006"],
        ["/individual/cwid-abc2001/", "/scholars/by-cwid/abc2001"],
        ["/profile/cwid-x.y-z_1", "/scholars/by-cwid/x.y-z_1"],
        ["/", "/"],
        ["/vivosearch", "/"],
        ["/display/cwid-aer2006/extra", "/"],
        ["/display/pubid37423492", "/scholars/by-pmid/37423492"],
        ["/individual/pubid123/", "/scholars/by-pmid/123"],
        ["/display/pubid12x", "/"],
        ["/display/pubid1234567890", "/"],
      ])("vivo host %s -> 301 %s", (uri, path) => {
        const res = run("VIVO.weill.cornell.edu", uri);
        expect(res.statusCode).toBe(301);
        expect(res.headers.location.value).toBe(
          `https://scholars.weill.cornell.edu${path}`,
        );
      });

      it("vivo.med host redirects the same way", () => {
        const res = run("vivo.med.cornell.edu", "/display/cwid-aer2006");
        expect(res.statusCode).toBe(301);
        expect(res.headers.location.value).toBe(
          "https://scholars.weill.cornell.edu/scholars/by-cwid/aer2006",
        );
      });

      it("passes the canonical host through untouched", () => {
        const res = run("scholars.weill.cornell.edu", "/display/cwid-aer2006");
        expect(res.statusCode).toBeUndefined();
      });
    });
  });

  describe("temporary front-end IP allowlist (#461)", () => {
    it("with no -c edgeAllowedCidrs: WebACL built, IPSet addresses sourced from the SSM StringList (#1506)", () => {
      const { template } = buildEdgeStack("staging");
      // Always built now -- a bare deploy no longer strips the WAF.
      template.resourceCountIs("AWS::WAFv2::WebACL", 1);
      template.resourceCountIs("AWS::WAFv2::IPSet", 1);
      // The internal CIDRs are read at deploy time from an SSM StringList (not
      // committed). Synth renders a typed SSM parameter defaulting to the
      // per-env name, and the IPSet Addresses Ref it.
      const params = template.findParameters("*", {
        Type: "AWS::SSM::Parameter::Value<List<String>>",
      });
      const paramId = Object.keys(params)[0];
      expect(paramId).toBeDefined();
      expect(params[paramId].Default).toBe("/sps/staging/edge/allowed-cidrs");
      const ipset = Object.values(
        template.findResources("AWS::WAFv2::IPSet"),
      )[0]?.Properties as Record<string, unknown>;
      expect(ipset.Addresses).toEqual({ Ref: paramId });
      const dist = Object.values(
        template.findResources("AWS::CloudFront::Distribution"),
      )[0]?.Properties as Record<string, unknown> | undefined;
      const dc = dist?.DistributionConfig as Record<string, unknown>;
      expect(dc.WebACLId).toBeDefined();
    });

    it("edgePublic (#432): prod drops block-non-wcm, keeps the managed rules; staging stays gated", () => {
      const rulesOf = (t: Template) =>
        (
          Object.values(t.findResources("AWS::WAFv2::WebACL"))[0]
            ?.Properties as { Rules: Array<{ Name: string }> }
        ).Rules.map((r) => r.Name);
      const prod = rulesOf(buildEdgeStack("prod").template);
      expect(prod).not.toContain("block-non-wcm");
      expect(prod).toEqual(
        expect.arrayContaining([
          "AWSManagedRulesCommonRuleSet",
          "AWSManagedRulesKnownBadInputsRuleSet",
          "AWSManagedRulesSQLiRuleSet",
          "AWSManagedRulesBotControlRuleSet",
          "AWSManagedRulesBotControlRuleSet-Targeted",
          "rate-limit",
        ]),
      );
      expect(rulesOf(buildEdgeStack("staging").template)).toContain(
        "block-non-wcm",
      );
    });

    describe("with -c edgeAllowedCidrs set", () => {
      const { template } = buildEdgeStack("staging", {
        allowedCidrs: "140.251.0.0/16,157.139.0.0/16",
      });

      it("creates an IPSet (CLOUDFRONT scope) holding exactly the WCM CIDRs", () => {
        template.resourceCountIs("AWS::WAFv2::IPSet", 1);
        const ipset = Object.values(
          template.findResources("AWS::WAFv2::IPSet"),
        )[0]?.Properties as Record<string, unknown>;
        expect(ipset.Scope).toBe("CLOUDFRONT");
        expect(ipset.Addresses).toEqual([
          "140.251.0.0/16",
          "157.139.0.0/16",
        ]);
      });

      it("defaults to ALLOW and drops non-WCM at priority 0 (so managed rules can inspect WCM traffic)", () => {
        template.resourceCountIs("AWS::WAFv2::WebACL", 1);
        const acl = Object.values(
          template.findResources("AWS::WAFv2::WebACL"),
        )[0]?.Properties as Record<string, unknown>;
        expect(acl.Scope).toBe("CLOUDFRONT");
        // Inverted from default-BLOCK: a terminating allow-wcm short-circuited
        // evaluation, so managed rules never saw WCM requests. Now default
        // ALLOW + a priority-0 block-non-wcm rule, and WCM traffic falls
        // through to the inspection rules.
        expect(acl.DefaultAction).toHaveProperty("Allow");
        const rules = acl.Rules as Array<Record<string, unknown>>;
        const block = rules.find((r) => r.Name === "block-non-wcm");
        expect(block?.Priority).toBe(0);
        expect(block?.Action).toHaveProperty("Block");
        const stmt = JSON.stringify(block?.Statement);
        expect(stmt).toContain("NotStatement");
        expect(stmt).toContain("IPSetReferenceStatement");
      });

      it("serves the branded off-network page and exempts /edge-ip from the block", () => {
        const acl = Object.values(
          template.findResources("AWS::WAFv2::WebACL"),
        )[0]?.Properties as Record<string, unknown>;
        const rules = acl.Rules as Array<Record<string, unknown>>;
        const block = rules.find((r) => r.Name === "block-non-wcm");
        const action = block?.Action as {
          Block?: { CustomResponse?: Record<string, unknown> };
        };
        expect(action.Block?.CustomResponse?.ResponseCode).toBe(403);
        expect(action.Block?.CustomResponse?.CustomResponseBodyKey).toBe(
          "offNetwork",
        );

        const bodies = acl.CustomResponseBodies as Record<
          string,
          { ContentType: string; Content: string }
        >;
        expect(bodies.offNetwork.ContentType).toBe("TEXT_HTML");

        // A single WAF custom response body is capped at 4 KB by a FIXED,
        // non-adjustable service quota. The WAFv2 API string validator accepts
        // 10240, so neither `cdk synth` nor CFN catches an overflow -- only the
        // deploy does. If this fails, tighten the HTML; the limit cannot move.
        const bytes = Buffer.byteLength(bodies.offNetwork.Content, "utf8");
        expect(bytes).toBeLessThanOrEqual(4096);

        // The page fetches its IP from /edge-ip. WAF runs before CloudFront
        // matches a cache behavior, so without this carve-out the viewer-request
        // function never runs for the very clients that see the page.
        expect(bodies.offNetwork.Content).toContain('fetch("/edge-ip")');
        const stmt = JSON.stringify(block?.Statement);
        expect(stmt).toContain("AndStatement");
        expect(stmt).toContain('"SearchString":"/edge-ip"');

        // Nothing in the body may reach off-box: a blocked client cannot load
        // a font, stylesheet, image, or script from anywhere.
        expect(bodies.offNetwork.Content).not.toMatch(/https?:\/\//);
      });

      it("serves a DIFFERENT branded body on the rate-limit rule, with 429 not 403", () => {
        const acl = Object.values(
          template.findResources("AWS::WAFv2::WebACL"),
        )[0]?.Properties as Record<string, unknown>;
        const rules = acl.Rules as Array<Record<string, unknown>>;
        const rl = rules.find((r) => r.Name === "rate-limit");
        const action = rl?.Action as {
          Block?: { CustomResponse?: Record<string, unknown> };
        };

        // 429, not 403: whoever trips this is INSIDE the allowlist, so the
        // request is throttled rather than forbidden, and only 429 tells a
        // client to retry later.
        expect(action.Block?.CustomResponse?.ResponseCode).toBe(429);
        expect(action.Block?.CustomResponse?.CustomResponseBodyKey).toBe(
          "rateLimited",
        );

        const bodies = acl.CustomResponseBodies as Record<
          string,
          { ContentType: string; Content: string }
        >;
        expect(bodies.rateLimited.ContentType).toBe("TEXT_HTML");
        expect(
          Buffer.byteLength(bodies.rateLimited.Content, "utf8"),
        ).toBeLessThanOrEqual(4096);
        expect(bodies.rateLimited.Content).not.toMatch(/https?:\/\//);

        // The two bodies must NOT be interchangeable. Someone who tripped the
        // per-IP cap is on the WCM network, so the off-network copy would be a
        // lie -- this is the whole reason there is a second body.
        expect(bodies.rateLimited.Content).not.toBe(bodies.offNetwork.Content);
        expect(bodies.rateLimited.Content).not.toContain("Coming soon");
        expect(bodies.rateLimited.Content).not.toContain("only to visitors on");
        // ...and it must not echo an IP: /edge-ip has exactly one caller.
        expect(bodies.rateLimited.Content).not.toContain("/edge-ip");

        // Shared chrome: both pages must still read as the same site.
        expect(bodies.rateLimited.Content).toContain(
          '<div class="m"><b>Scholars</b><span>Weill Cornell Medicine</span></div>',
        );
        expect(bodies.rateLimited.Content).toContain("#B31B1B");
        // Routes tools to the sitemap and the about section, not an inbox.
        expect(bodies.rateLimited.Content).not.toContain("mailto:");
        expect(bodies.rateLimited.Content).toContain('href="/sitemap.xml"');
        expect(bodies.rateLimited.Content).toContain(
          'href="/about#automated-access"',
        );

        // Combined size across every body on one WebACL is capped at 50 KB.
        const total = Object.values(bodies).reduce(
          (n, b) => n + Buffer.byteLength(b.Content, "utf8"),
          0,
        );
        expect(total).toBeLessThanOrEqual(51200);
      });

      it("matches the /edge-ip carve-out CASE-SENSITIVELY, exactly as wide as the CloudFront behavior", () => {
        const acl = Object.values(
          template.findResources("AWS::WAFv2::WebACL"),
        )[0]?.Properties as Record<string, unknown>;
        const rules = acl.Rules as Array<Record<string, unknown>>;
        const block = rules.find((r) => r.Name === "block-non-wcm");
        const byteMatch = (
          block?.Statement as {
            AndStatement: {
              Statements: Array<{
                NotStatement?: {
                  Statement?: {
                    ByteMatchStatement?: {
                      SearchString?: string;
                      PositionalConstraint?: string;
                      TextTransformations?: Array<{
                        Priority: number;
                        Type: string;
                      }>;
                    };
                  };
                };
              }>;
            };
          }
        ).AndStatement.Statements.map(
          (s) => s.NotStatement?.Statement?.ByteMatchStatement,
        ).find((b) => b?.SearchString === "/edge-ip");

        // MUST stay NONE. CloudFront path patterns are case-sensitive, so only
        // the literal `/edge-ip` selects the echo behavior; a LOWERCASE (or
        // any normalizing) transform would exempt all 128 case variants from
        // block-non-wcm, the WebACL's default ALLOW would pass them, and
        // CloudFront -- matching no additional behavior -- would send them to
        // the DEFAULT behavior and the ALB origin. That is an off-network
        // origin path, which this rule exists to make impossible.
        expect(byteMatch?.TextTransformations).toEqual([
          { Priority: 0, Type: "NONE" },
        ]);
        expect(byteMatch?.PositionalConstraint ?? "EXACTLY").toBe("EXACTLY");
      });

      it("ships the off-network page in its FAILURE state so a dead echo never contradicts the copy", () => {
        const acl = Object.values(
          template.findResources("AWS::WAFv2::WebACL"),
        )[0]?.Properties as Record<string, unknown>;
        const html = (
          acl.CustomResponseBodies as Record<string, { Content: string }>
        ).offNetwork.Content;

        // Static markup == the JS-off / terminal-failure state: an
        // "Unavailable" address must never sit above "send the address above".
        expect(html).toContain(
          '<dd id="i" aria-live="polite" aria-label="Your IP address">Unavailable</dd>',
        );
        expect(html).toContain("We could not detect your address.");
        // The "send the address above" copy is script-written on success only.
        const staticMarkup = html.slice(0, html.indexOf("<script>"));
        expect(staticMarkup).not.toContain("Send the address above");

        // The echo body is untrusted: a TLS-inspecting proxy answers 200 with
        // its own HTML block page, which must not be painted as an IP.
        expect(html).toContain("/^[0-9a-fA-F.:]{3,45}$/.test(t)");
        // Non-2xx is routed to the failure copy, not silently swallowed.
        expect(html).toContain("Promise.reject");
        // In-flight is a distinct, neutral state, and it is bounded.
        expect(html).toContain('d.textContent="Checking..."');
        expect(html).toContain('bad("timeout")');
      });

      it("ENFORCES the SQLi/known-bad/common managed groups, keeping only SizeRestrictions_BODY in count (#1434)", () => {
        const acl = Object.values(
          template.findResources("AWS::WAFv2::WebACL"),
        )[0]?.Properties as Record<string, unknown>;
        const rules = acl.Rules as Array<Record<string, unknown>>;
        const enforceGroups = [
          "AWSManagedRulesCommonRuleSet",
          "AWSManagedRulesKnownBadInputsRuleSet",
          "AWSManagedRulesSQLiRuleSet",
        ];
        for (const name of enforceGroups) {
          const r = rules.find((x) => x.Name === name);
          expect(r).toBeDefined();
          // Enforced: no Count override on the group.
          expect(r?.OverrideAction).toHaveProperty("None");
          expect(r?.Action).toBeUndefined();
        }
        // The one metrics-proven false positive (large /edit saves > 8 KB)
        // stays observe-only inside the otherwise-enforced CommonRuleSet.
        const common = rules.find(
          (x) => x.Name === "AWSManagedRulesCommonRuleSet",
        );
        const overrides = JSON.stringify(common?.Statement);
        expect(overrides).toContain("SizeRestrictions_BODY");
        expect(overrides).toContain('"Count"');
      });

      it("keeps SizeRestrictions_QUERYSTRING in count alongside _BODY, and nothing else (#1939)", () => {
        const acl = Object.values(
          template.findResources("AWS::WAFv2::WebACL"),
        )[0]?.Properties as Record<string, unknown>;
        const rules = acl.Rules as Array<Record<string, unknown>>;
        const common = rules.find(
          (x) => x.Name === "AWSManagedRulesCommonRuleSet",
        );
        const stmt = (common?.Statement as Record<string, unknown>)
          .ManagedRuleGroupStatement as Record<string, unknown>;
        expect(stmt.RuleActionOverrides).toEqual([
          { Name: "SizeRestrictions_BODY", ActionToUse: { Count: {} } },
          { Name: "SizeRestrictions_QUERYSTRING", ActionToUse: { Count: {} } },
        ]);
      });

      it("logs the WebACL to an aws-waf-logs- CloudWatch group with Authorization + Cookie redacted (#1939)", () => {
        // Two log groups: this WAF group + the OriginDownPage provider
        // Lambda's (#2503). Exactly one of them is a WAF log destination.
        template.resourceCountIs("AWS::Logs::LogGroup", 2);
        expect(
          Object.keys(
            template.findResources("AWS::Logs::LogGroup", {
              Properties: { LogGroupName: Match.stringLikeRegexp("^aws-waf-logs-") },
            }),
          ),
        ).toHaveLength(1);
        template.hasResourceProperties("AWS::Logs::LogGroup", {
          LogGroupName: "aws-waf-logs-sps-staging",
          RetentionInDays: 90,
        });
        template.resourceCountIs("AWS::WAFv2::LoggingConfiguration", 1);
        const aclId = Object.keys(
          template.findResources("AWS::WAFv2::WebACL"),
        )[0];
        const cfg = Object.values(
          template.findResources("AWS::WAFv2::LoggingConfiguration"),
        )[0]?.Properties as Record<string, unknown>;
        expect(cfg.ResourceArn).toEqual({ "Fn::GetAtt": [aclId, "Arn"] });
        const dest = JSON.stringify(cfg.LogDestinationConfigs);
        expect(dest).toContain(":log-group:aws-waf-logs-sps-staging");
        // WAF rejects a destination ARN carrying logGroupArn's `:*` suffix.
        expect(dest).not.toContain(":*");
        expect(cfg.RedactedFields).toEqual([
          { SingleHeader: { Name: "authorization" } },
          { SingleHeader: { Name: "cookie" } },
        ]);
      });

      it("runs Bot Control label-only BEFORE the rate rule (#125 verified-bot exemption)", () => {
        const acl = Object.values(
          template.findResources("AWS::WAFv2::WebACL"),
        )[0]?.Properties as Record<string, unknown>;
        const rules = acl.Rules as Array<Record<string, unknown>>;
        const bot = rules.find(
          (x) => x.Name === "AWSManagedRulesBotControlRuleSet",
        );
        expect(bot).toBeDefined();
        // Label-only: Bot Control itself never blocks; its bot:verified label
        // feeds the rate rule's scope-down.
        expect(bot?.OverrideAction).toHaveProperty("Count");
        const rate = rules.find((x) => x.Name === "rate-limit");
        // Labels are visible only to later-priority rules.
        expect(Number(bot?.Priority)).toBeLessThan(Number(rate?.Priority));
      });

      describe("#3368 option 4: Bot Control TARGETED + Challenge on /search*", () => {
        const acl = Object.values(
          template.findResources("AWS::WAFv2::WebACL"),
        )[0]?.Properties as Record<string, unknown>;
        type BotRule = {
          Name: string;
          Priority: number;
          OverrideAction?: Record<string, unknown>;
          Statement: {
            ManagedRuleGroupStatement?: {
              Name: string;
              ManagedRuleGroupConfigs: Array<{
                AWSManagedRulesBotControlRuleSet: { InspectionLevel: string };
              }>;
              RuleActionOverrides?: Array<{
                Name: string;
                ActionToUse: Record<string, unknown>;
              }>;
              ScopeDownStatement?: unknown;
            };
          };
        };
        const rules = acl.Rules as BotRule[];
        const byName = (n: string) => rules.find((r) => r.Name === n);
        const common = byName("AWSManagedRulesBotControlRuleSet");
        const targeted = byName("AWSManagedRulesBotControlRuleSet-Targeted");
        const searchMatch = {
          ByteMatchStatement: {
            SearchString: "/search",
            FieldToMatch: { UriPath: {} },
            PositionalConstraint: "STARTS_WITH",
            TextTransformations: [{ Priority: 0, Type: "LOWERCASE" }],
          },
        };

        it("splits Bot Control into two mutually exclusive instances", () => {
          const mrg = (r: BotRule | undefined) =>
            r?.Statement.ManagedRuleGroupStatement;
          expect(mrg(common)?.Name).toBe("AWSManagedRulesBotControlRuleSet");
          expect(mrg(targeted)?.Name).toBe("AWSManagedRulesBotControlRuleSet");
          expect(
            mrg(common)?.ManagedRuleGroupConfigs[0]
              ?.AWSManagedRulesBotControlRuleSet.InspectionLevel,
          ).toBe("COMMON");
          expect(
            mrg(targeted)?.ManagedRuleGroupConfigs[0]
              ?.AWSManagedRulesBotControlRuleSet.InspectionLevel,
          ).toBe("TARGETED");
          // Exactly complementary scope-downs: no request billed twice, and
          // every request still gets one Bot Control pass for its labels.
          // TARGETED is off-campus /search only: campus (the WCM allowlist)
          // is never challenged or shown a CAPTCHA on /search.
          const targetedScope = mrg(targeted)?.ScopeDownStatement;
          expect(targetedScope).toEqual({
            AndStatement: {
              Statements: [
                searchMatch,
                {
                  NotStatement: {
                    Statement: {
                      IPSetReferenceStatement: { Arn: expect.anything() },
                    },
                  },
                },
              ],
            },
          });
          expect(mrg(common)?.ScopeDownStatement).toEqual({
            NotStatement: { Statement: targetedScope },
          });
          expect(
            rules.filter(
              (r) =>
                r.Statement.ManagedRuleGroupStatement?.Name ===
                "AWSManagedRulesBotControlRuleSet",
            ),
          ).toHaveLength(2);
        });

        it("COMMON stays label-only; TARGETED enforces its own actions", () => {
          expect(common?.OverrideAction).toHaveProperty("Count");
          expect(targeted?.OverrideAction).toHaveProperty("None");
        });

        it("challenges tokenless /search requests and keeps common rules in Count", () => {
          const overrides =
            targeted?.Statement.ManagedRuleGroupStatement?.RuleActionOverrides ??
            [];
          const actionOf = (n: string) =>
            Object.keys(overrides.find((o) => o.Name === n)?.ActionToUse ?? {});
          expect(actionOf("TGT_TokenAbsent")).toEqual(["Challenge"]);
          expect(actionOf("TGT_SignalBrowserAutomationExtension")).toEqual([
            "Count",
          ]);
          // Ordinary facet clicking tripped it: no CAPTCHA for session volume.
          expect(actionOf("TGT_VolumetricSession")).toEqual(["Count"]);
          for (const n of [
            "CategoryAI",
            "CategoryHttpLibrary",
            "SignalAutomatedBrowser",
            "SignalNonBrowserUserAgent",
          ]) {
            expect(actionOf(n)).toEqual(["Count"]);
          }
          // Nothing is overridden to Block: the targeted instance only ever
          // challenges/CAPTCHAs by override; defaults handle the rest.
          expect(
            overrides.filter((o) => "Block" in o.ActionToUse),
          ).toHaveLength(0);
        });

        it("labels land before every rule that reads them", () => {
          const p = (n: string) => Number(byName(n)?.Priority);
          for (const reader of ["search-block-bots", "rate-limit"]) {
            expect(p("AWSManagedRulesBotControlRuleSet")).toBeLessThan(
              p(reader),
            );
            expect(p("AWSManagedRulesBotControlRuleSet-Targeted")).toBeLessThan(
              p(reader),
            );
          }
          const priorities = rules.map((r) => Number(r.Priority));
          expect(new Set(priorities).size).toBe(priorities.length);
        });

        // An expired or otherwise rejected token must count as no token, or a
        // harvested token could be replayed past both rules after it expires.
        const noValidToken = {
          OrStatement: {
            Statements: ["absent", "rejected"].map((state) => ({
              LabelMatchStatement: {
                Scope: "LABEL",
                Key: `awswaf:managed:token:${state}`,
              },
            })),
          },
        };

        it("lets tokenless /search page loads through until they surge in aggregate", () => {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const always = rules.find((r) => r.Name === "search-challenge-tokenless") as any;
          // The always-on rule is limited to client navigations.
          expect(JSON.stringify(always?.Statement)).toContain('"SearchString":"_rsc="');
          expect(JSON.stringify(always?.Statement)).toContain('"Name":"rsc"');
          // ...and to page loads that carry a facet walk's worth of parameters.
          expect(JSON.stringify(always?.Statement)).toContain(
            '"RegexString":"(&[^&]*){3}"',
          );
          const deep = /(&[^&]*){3}/;
          expect(deep.test("q=cardiology")).toBe(false);
          expect(deep.test("q=jane+doe&type=people")).toBe(false);
          expect(deep.test("q=a&type=people&page=2")).toBe(false);
          expect(deep.test("q=a&type=people&deptDiv=N1&activity=has_grants")).toBe(true);
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const surge = rules.find((r) => r.Name === "search-challenge-tokenless-surge") as any;
          expect(surge?.Action).toHaveProperty("Challenge");
          const rate = surge?.Statement.RateBasedStatement;
          expect(rate?.AggregateKeyType).toBe("CONSTANT");
          expect(rate?.Limit).toBe(300);
          expect(rate?.ScopeDownStatement.AndStatement.Statements).toContainEqual(noValidToken);
          expect(Number(surge?.Priority)).toBeGreaterThan(Number(always?.Priority));
        });

        it("challenges /search requests with no valid token (absent or rejected), after Bot Control", () => {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const rule = rules.find((r) => r.Name === "search-challenge-tokenless") as any;
          expect(rule?.Action).toHaveProperty("Challenge");
          const stmts = rule?.Statement.AndStatement?.Statements ?? [];
          expect(stmts).toContainEqual(noValidToken);
          expect(Number(rule?.Priority)).toBeGreaterThan(Number(targeted?.Priority));
        });

        it("blocks off-campus /search per TARGETED browser fingerprint, after Bot Control", () => {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const rule = rules.find((r) => r.Name === "search-fingerprint-rate-limit") as any;
          // Same 429 + branded body as the other rate rules, not the AWS 403.
          expect(rule?.Action?.Block?.CustomResponse).toEqual({
            ResponseCode: 429,
            CustomResponseBodyKey: "rateLimited",
          });
          const rate = rule?.Statement.RateBasedStatement;
          expect(rate?.AggregateKeyType).toBe("CUSTOM_KEYS");
          expect(rate?.CustomKeys).toEqual([
            {
              LabelNamespace: { Namespace: "awswaf:managed:token:fingerprint:" },
            },
          ]);
          expect(rate?.Limit).toBe(300);
          expect(rate?.EvaluationWindowSec).toBe(300);
          const stmts = rate?.ScopeDownStatement.AndStatement.Statements ?? [];
          expect(JSON.stringify(stmts)).toContain('"SearchString":"/search"');
          expect(stmts).toContainEqual({
            NotStatement: {
              Statement: {
                IPSetReferenceStatement: { Arn: expect.anything() },
              },
            },
          });
          // The fingerprint label exists only once TARGETED has run.
          expect(Number(rule?.Priority)).toBeGreaterThan(Number(targeted?.Priority));
        });

        it("sets a 4h challenge immunity so search sessions are not re-challenged every 5 min", () => {
          expect(acl.ChallengeConfig).toEqual({
            ImmunityTimeProperty: { ImmunityTime: 14400 },
          });
          // Same for a solved CAPTCHA (default 300s re-prompted mid-session).
          expect(acl.CaptchaConfig).toEqual({
            ImmunityTimeProperty: { ImmunityTime: 14400 },
          });
        });

        it("has CloudFront insert the challenge SDK so browsers get a token before /search", () => {
          expect(acl.AssociationConfig).toEqual({
            ChallengeJavascriptSdkInjection: { CLOUDFRONT: {} },
          });
        });
      });

      describe("2026-11-20 botnet: client-hint mismatch rules", () => {
        const acl = Object.values(template.findResources("AWS::WAFv2::WebACL"))[0]
          ?.Properties as Record<string, unknown>;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const rules = acl.Rules as any[];
        const byName = (n: string) => rules.find((r) => r.Name === n);
        const firefox = byName("block-firefox-ua-with-client-hints");
        const chromium = byName("block-chromium146-ua-mismatch");
        const count = byName("count-chrome-ua-without-client-hints");
        const tls = byName("block-chrome-ua-non-browser-tls");
        const noAlpn = byName("block-chrome-ua-no-alpn");

        // Just enough of WAF's evaluator for these three rules. A statement
        // on a header the request lacks does NOT match (AWS WAF developer
        // guide, "Request components"), so an absence test has to be a
        // NotStatement around a presence test.
        type Req = { campus?: boolean; ja4?: string; headers: Record<string, string> };
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const matches = (s: any, req: Req): boolean => {
          if (s.AndStatement)
            return s.AndStatement.Statements.every((x: unknown) => matches(x, req));
          if (s.NotStatement) return !matches(s.NotStatement.Statement, req);
          if (s.IPSetReferenceStatement) return req.campus === true;
          if (s.RegexMatchStatement) {
            const r = s.RegexMatchStatement;
            expect(r.FieldToMatch.JA4Fingerprint.FallbackBehavior).toBe("NO_MATCH");
            return req.ja4 !== undefined && new RegExp(r.RegexString).test(req.ja4);
          }
          const st = s.ByteMatchStatement ?? s.SizeConstraintStatement;
          if (st.FieldToMatch.JA4Fingerprint) {
            expect(st.FieldToMatch.JA4Fingerprint.FallbackBehavior).toBe("NO_MATCH");
            expect(st.PositionalConstraint).toBe("EXACTLY");
            return req.ja4 === st.SearchString;
          }
          const value = req.headers[st.FieldToMatch.SingleHeader.Name];
          if (value === undefined) return false;
          if (s.SizeConstraintStatement) {
            expect(st.ComparisonOperator).toBe("GT");
            return value.length > st.Size;
          }
          expect(st.PositionalConstraint).toBe("CONTAINS");
          return value.includes(st.SearchString);
        };
        const hits = (req: Req) =>
          [firefox, chromium, count, tls, noAlpn]
            .filter((r) => matches(r.Statement, req))
            .map((r) => r.Name);
        const hints146 = '"Chromium";v="146", "Not-A.Brand";v="24", "Google Chrome";v="146"';
        const ua = {
          chrome146:
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36",
          chrome120:
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
          edge119:
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/119.0.0.0 Safari/537.36 Edg/119.0.0.0",
          firefox121:
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:121.0) Gecko/20100101 Firefox/121.0",
          googlebot:
            "Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
        };

        it("blocks the two contradictions with a branded 403 and only counts the third", () => {
          for (const r of [firefox, chromium]) {
            expect(r?.Action?.Block?.CustomResponse).toEqual({
              ResponseCode: 403,
              CustomResponseBodyKey: "inconsistentClient",
            });
          }
          expect(count?.Action).toEqual({ Count: {} });
          const bodies = acl.CustomResponseBodies as Record<
            string,
            { ContentType: string; Content: string }
          >;
          const body = bodies.inconsistentClient;
          expect(body.ContentType).toBe("TEXT_HTML");
          expect(body.Content).toContain("Browser not recognized");
          // Generic on purpose: never names the failed check.
          expect(body.Content).not.toMatch(/inconsistent|identity headers/i);
          expect(body.Content).toContain('href="/about#automated-access"');
          expect(Buffer.byteLength(body.Content, "utf8")).toBeLessThanOrEqual(4096);
          expect(body.Content).not.toMatch(/https?:\/\//);
          expect(body.Content).not.toContain("mailto:");
          const total = Object.values(bodies).reduce(
            (n, b) => n + Buffer.byteLength(b.Content, "utf8"),
            0,
          );
          expect(total).toBeLessThanOrEqual(51200);
        });

        it("matches the botnet's requests and leaves consistent browsers alone", () => {
          // The fleet: Chromium 146 hints under an older or foreign UA. A
          // Firefox UA trips both block rules (the first one to run wins);
          // only the Firefox rule survives the fleet moving its engine.
          expect(hits({ headers: { "user-agent": ua.firefox121, "sec-ch-ua": hints146 } })).toEqual(
            ["block-firefox-ua-with-client-hints", "block-chromium146-ua-mismatch"],
          );
          expect(
            hits({
              headers: { "user-agent": ua.firefox121, "sec-ch-ua": '"Chromium";v="147"' },
            }),
          ).toEqual(["block-firefox-ua-with-client-hints"]);
          expect(hits({ headers: { "user-agent": ua.chrome120, "sec-ch-ua": hints146 } })).toEqual([
            "block-chromium146-ua-mismatch",
          ]);
          expect(hits({ headers: { "user-agent": ua.edge119, "sec-ch-ua": hints146 } })).toEqual([
            "block-chromium146-ua-mismatch",
          ]);
          // Real browsers: Firefox sends no sec-ch-ua; Chrome's hints agree.
          expect(hits({ headers: { "user-agent": ua.firefox121 } })).toEqual([]);
          expect(hits({ headers: { "user-agent": ua.chrome146, "sec-ch-ua": hints146 } })).toEqual(
            [],
          );
          expect(
            hits({
              headers: {
                "user-agent": ua.chrome120,
                "sec-ch-ua": '"Chromium";v="120", "Google Chrome";v="120"',
              },
            }),
          ).toEqual([]);
          // Chrome UA, no hints: counted, not blocked. Declared crawlers are not.
          expect(hits({ headers: { "user-agent": ua.chrome120 } })).toEqual([
            "count-chrome-ua-without-client-hints",
          ]);
          expect(hits({ headers: { "user-agent": ua.googlebot } })).toEqual([]);
          // Campus is exempt from all three.
          expect(
            hits({ campus: true, headers: { "user-agent": ua.firefox121, "sec-ch-ua": hints146 } }),
          ).toEqual([]);
          expect(
            hits({ campus: true, headers: { "user-agent": ua.chrome120, "sec-ch-ua": hints146 } }),
          ).toEqual([]);
          expect(hits({ campus: true, headers: { "user-agent": ua.chrome120 } })).toEqual([]);
        });

        it("blocks a Chrome UA on the 2026-11-21 scraper's non-browser TLS stack", () => {
          expect(tls?.Action).toEqual(chromium?.Action);
          expect(tls?.Action?.Block?.CustomResponse?.ResponseCode).toBe(403);
          const scraperJa4 = "t13d131100_f57a46bbacb6_ab7e3b40a677";
          const chromeJa4 = "t13d1516h2_8daaf6152771_d8a2da3f94cd";
          const scraperHints = '"Chromium";v="116", "Google Chrome";v="116"';
          const chrome116 = ua.chrome120.replace("Chrome/120.", "Chrome/116.");
          // The scraper: Chrome UA with matching hints, but a non-browser JA4.
          expect(
            hits({
              ja4: scraperJa4,
              headers: { "user-agent": chrome116, "sec-ch-ua": scraperHints },
            }),
            // The no-ALPN block also matches, but in WAF the earlier block terminates first.
          ).toEqual(["block-chrome-ua-non-browser-tls", "block-chrome-ua-no-alpn"]);
          // Real Chrome on Chrome's own TLS stack: untouched.
          expect(
            hits({
              ja4: chromeJa4,
              headers: {
                "user-agent": ua.chrome146,
                "sec-ch-ua": '"Chromium";v="146", "Google Chrome";v="146"',
              },
            }),
          ).toEqual([]);
          // A declared crawler on the same TLS stack ("compatible") is left out.
          expect(hits({ ja4: scraperJa4, headers: { "user-agent": ua.googlebot } })).toEqual([]);
          // No JA4 available: NO_MATCH fallback, not counted.
          expect(hits({ headers: { "user-agent": chrome116, "sec-ch-ua": scraperHints } })).toEqual(
            [],
          );
          // Campus is exempt.
          expect(
            hits({
              campus: true,
              ja4: scraperJa4,
              headers: { "user-agent": chrome116, "sec-ch-ua": scraperHints },
            }),
          ).toEqual([]);
        });

        it("blocks a Chrome UA whose TLS hello offers no ALPN", () => {
          expect(noAlpn?.Action).toEqual(chromium?.Action);
          expect(noAlpn?.Action?.Block?.CustomResponse?.ResponseCode).toBe(403);
          const chrome158 = ua.chrome120.replace("Chrome/120.", "Chrome/158.");
          const noAlpnJa4 = "t13d181100_85036bcba153_d41ae481755e";
          const chromeJa4 = "t13d1516h2_8daaf6152771_d8a2da3f94cd";
          // The Chrome/158 cohort: no ALPN.
          expect(hits({ ja4: noAlpnJa4, headers: { "user-agent": chrome158 } })).toEqual([
            "count-chrome-ua-without-client-hints",
            "block-chrome-ua-no-alpn",
          ]);
          // Fleet 2's second JA4 variant (no ALPN), which the exact-JA4 block misses.
          expect(
            hits({ ja4: "t13d131100_f57a46bbacb6_f50d94e863eb", headers: { "user-agent": chrome158, "sec-ch-ua": "x" } }),
          ).toEqual(["block-chrome-ua-no-alpn"]);
          // Real Chrome (h2 ALPN), with or without hints: untouched by this rule.
          expect(
            hits({ ja4: chromeJa4, headers: { "user-agent": ua.chrome146, "sec-ch-ua": hints146 } }),
          ).toEqual([]);
          expect(hits({ ja4: chromeJa4, headers: { "user-agent": ua.chrome120 } })).toEqual([
            "count-chrome-ua-without-client-hints",
          ]);
          // HTTP/1.1-only ALPN ("h1") is not "no ALPN".
          expect(
            hits({ ja4: "t13d1713h1_ab0a1bf427ad_ecd0401ec68b", headers: { "user-agent": ua.chrome146, "sec-ch-ua": hints146 } }),
          ).toEqual([]);
          // Real Chrome behind a TLS-inspecting proxy: no ALPN, but Sec-Fetch-Mode.
          expect(
            hits({
              ja4: "t13d260900_6d1bcf7a4624_188c7f576dcd",
              headers: {
                "user-agent": ua.chrome146,
                "sec-ch-ua": hints146,
                "sec-fetch-mode": "navigate",
              },
            }),
          ).toEqual([]);
          // The institution's link checker is left out.
          expect(
            hits({
              ja4: noAlpnJa4,
              headers: {
                "user-agent": `${ua.chrome146} LinkCheck by Siteimprove.com`,
                "sec-ch-ua": "x",
              },
            }),
          ).toEqual([]);
          // The unexplained Chrome/99 cohort is left out by JA4.
          expect(
            hits({
              ja4: "t13d190900_9dc949149365_97f8aa674fd9",
              headers: { "user-agent": chrome158, "sec-ch-ua": "x" },
            }),
          ).toEqual([]);
          // Declared crawlers, missing JA4, and campus are left out.
          expect(hits({ ja4: noAlpnJa4, headers: { "user-agent": ua.googlebot } })).toEqual([]);
          expect(hits({ headers: { "user-agent": chrome158, "sec-ch-ua": "x" } })).toEqual([]);
          expect(
            hits({ campus: true, ja4: noAlpnJa4, headers: { "user-agent": chrome158, "sec-ch-ua": "x" } }),
          ).toEqual([]);
        });

        it("runs before Bot Control (no inspection billed for a blocked request), after the managed groups", () => {
          const p = (r: { Priority: number } | undefined) => Number(r?.Priority);
          const botCommon = byName("AWSManagedRulesBotControlRuleSet");
          for (const r of [firefox, chromium, count, tls, noAlpn]) {
            expect(p(r)).toBeLessThan(p(botCommon));
            expect(p(r)).toBeGreaterThan(p(byName("AWSManagedRulesSQLiRuleSet")));
          }
          for (const env of ["staging", "prod"] as const) {
            const priorities = (
              Object.values(buildEdgeStack(env).template.findResources("AWS::WAFv2::WebACL"))[0]
                ?.Properties as { Rules: Array<{ Priority: number }> }
            ).Rules.map((r) => r.Priority);
            expect(new Set(priorities).size).toBe(priorities.length);
          }
        });
      });

      it("ENFORCES the per-IP rate rule, exempting verified bots (#1434 + #125)", () => {
        const acl = Object.values(
          template.findResources("AWS::WAFv2::WebACL"),
        )[0]?.Properties as Record<string, unknown>;
        const rules = acl.Rules as Array<Record<string, unknown>>;
        const rate = rules.find((r) => r.Name === "rate-limit");
        expect(rate).toBeDefined();
        expect(rate?.Action).toHaveProperty("Block");
        const stmt = JSON.stringify(rate?.Statement);
        expect(stmt).toContain("RateBasedStatement");
        // Verified crawlers/AI fetchers are scoped OUT of the limit.
        expect(stmt).toContain("ScopeDownStatement");
        expect(stmt).toContain("awswaf:managed:aws:bot-control:bot:verified");
        expect(stmt).toContain("NotStatement");
      });

      it("attaches the WebACL to the distribution (WebACLId set)", () => {
        const dist = Object.values(
          template.findResources("AWS::CloudFront::Distribution"),
        )[0]?.Properties as Record<string, unknown>;
        const dc = dist.DistributionConfig as Record<string, unknown>;
        expect(dc.WebACLId).toBeDefined();
      });

      // Synth-time guard for a deploy-only constraint: WAFv2 IPSet/WebACL
      // Description must match ^[\w+=:#@/\-,.][\w+=:#@/\-,.\s]+[\w+=:#@/\-,.]$
      // -- no parens, no semicolons. cdk synth accepts anything; only the AWS
      // create validates it (it rolled back the first #461 deploy).
      it("every WAFv2 IPSet/WebACL Description satisfies the AWS charset", () => {
        const WAFV2_DESCRIPTION = /^[\w+=:#@/\-,.][\w+=:#@/\-,.\s]+[\w+=:#@/\-,.]$/;
        const violations: string[] = [];
        for (const type of ["AWS::WAFv2::IPSet", "AWS::WAFv2::WebACL"]) {
          for (const [id, r] of Object.entries(template.findResources(type))) {
            const desc = (r.Properties as Record<string, unknown>)
              .Description as string | undefined;
            if (typeof desc === "string" && !WAFV2_DESCRIPTION.test(desc)) {
              violations.push(`${id}: ${JSON.stringify(desc)}`);
            }
          }
        }
        expect(violations).toEqual([]);
      });
    });
  });

  describe("Footgun #3 -- env-prefix guard", () => {
    // Account 665083158573 hosts both staging and prod. Every named
    // CloudFront resource in this stack must carry the env literal so the
    // two stacks coexist. The S3 logs bucket name is CFN-generated (no
    // Name property) so it inherits the stack-name prefix and is not
    // asserted by this guard; the Distribution itself has no Name
    // property and is asserted by Comment + log prefix.
    const { template } = buildEdgeStack("prod");
    const ENV = "prod";

    it("ResponseHeadersPolicy Name carries the env literal", () => {
      const policies = template.findResources(
        "AWS::CloudFront::ResponseHeadersPolicy",
      );
      for (const resource of Object.values(policies)) {
        const cfg = resource.Properties?.ResponseHeadersPolicyConfig as
          | Record<string, unknown>
          | undefined;
        expect(typeof cfg?.Name).toBe("string");
        expect((cfg?.Name as string).includes(ENV)).toBe(true);
      }
    });

    it("Distribution Comment carries the env literal", () => {
      const distributions = template.findResources(
        "AWS::CloudFront::Distribution",
      );
      for (const resource of Object.values(distributions)) {
        const dc = resource.Properties?.DistributionConfig as
          | Record<string, unknown>
          | undefined;
        expect(typeof dc?.Comment).toBe("string");
        expect((dc?.Comment as string).includes(ENV)).toBe(true);
      }
    });

    it("CloudFront standard log prefix carries the env literal", () => {
      const distributions = template.findResources(
        "AWS::CloudFront::Distribution",
      );
      for (const resource of Object.values(distributions)) {
        const dc = resource.Properties?.DistributionConfig as
          | Record<string, unknown>
          | undefined;
        const logging = dc?.Logging as { Prefix?: string } | undefined;
        expect(typeof logging?.Prefix).toBe("string");
        expect((logging?.Prefix as string).includes(ENV)).toBe(true);
      }
    });
  });

  describe("Footgun #5 -- EC2/AWS property character-set safety", () => {
    const { template } = buildEdgeStack("prod");

    it("CloudFront Distribution Comment is ASCII-safe", () => {
      const distributions = template.findResources(
        "AWS::CloudFront::Distribution",
      );
      const violations: string[] = [];
      for (const [id, resource] of Object.entries(distributions)) {
        const dc = resource.Properties?.DistributionConfig as
          | Record<string, unknown>
          | undefined;
        const comment = dc?.Comment as string | undefined;
        if (
          typeof comment === "string" &&
          !EC2_DESCRIPTION_ALLOWED.test(comment)
        ) {
          const bad = [...comment].filter(
            (c) => !EC2_DESCRIPTION_ALLOWED.test(c),
          );
          violations.push(
            `${id}: ${JSON.stringify(comment)} -- banned chars: ${JSON.stringify(bad.join(""))}`,
          );
        }
      }
      expect(violations).toEqual([]);
    });

    it("CloudFront ResponseHeadersPolicy Comment is ASCII-safe", () => {
      const policies = template.findResources(
        "AWS::CloudFront::ResponseHeadersPolicy",
      );
      const violations: string[] = [];
      for (const [id, resource] of Object.entries(policies)) {
        const cfg = resource.Properties?.ResponseHeadersPolicyConfig as
          | Record<string, unknown>
          | undefined;
        const comment = cfg?.Comment as string | undefined;
        if (
          typeof comment === "string" &&
          !EC2_DESCRIPTION_ALLOWED.test(comment)
        ) {
          const bad = [...comment].filter(
            (c) => !EC2_DESCRIPTION_ALLOWED.test(c),
          );
          violations.push(
            `${id}: ${JSON.stringify(comment)} -- banned chars: ${JSON.stringify(bad.join(""))}`,
          );
        }
      }
      expect(violations).toEqual([]);
    });
  });
});
