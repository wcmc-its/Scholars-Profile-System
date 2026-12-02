/**
 * Sitemap-index split (#124, B25) — shared model + serialization.
 *
 * The sitemaps protocol caps a single sitemap file at **50,000 URLs / 50 MB
 * uncompressed** (sitemaps.org, honored by Google/Bing). To stay under the cap
 * as the corpus grows, the site serves a sitemap *index* at `/sitemap.xml`
 * (`app/sitemap.xml/route.ts`) that points at child sitemaps at
 * `/sitemap/[id].xml` (`app/sitemap/[shard]/route.ts`), each holding at most
 * `URLS_PER_SITEMAP` URLs.
 *
 * Both routes are plain Route Handlers — *not* the Next.js `sitemap.ts` metadata
 * convention. The metadata convention with `generateSitemaps()` serves children
 * at `/sitemap/[id].xml` but does NOT emit an index at `/sitemap.xml` (which
 * robots.txt and Search Console point at), and in `next dev` it shadows a
 * sibling `/sitemap.xml` handler — so the index would render differently in dev
 * vs prod. Hand-rolling both handlers keeps `/sitemap.xml` the index everywhere
 * and gives one source of truth (`buildSitemapEntries`) for the shard count.
 */
import { prisma } from "@/lib/db";
import { HIDDEN_ROLE_CATEGORIES, isPubliclyDisplayed } from "@/lib/eligibility";
import { canonicalProfilePath } from "@/lib/profile-url";
import { isMethodPagesEnabled } from "@/lib/profile/methods-lens-flags";
import {
  getSupercategoryHubEntries,
  getFamiliesForSupercategory,
} from "@/lib/api/methods";
import { siteBaseUrl } from "@/lib/site-url";
import { PUBLIC_DEPARTMENT_WHERE } from "@/lib/non-academic-units";

/**
 * Maximum URLs per child sitemap. Half the 50,000-URL protocol cap, which also
 * keeps each file well under the 50 MB byte cap (≈250 bytes/`<url>` → ≈6 MB at
 * 25k entries) and below #124's 40k-URL / 40 MB split trigger. Lowering it only
 * produces more (smaller) shards; it never risks the cap.
 */
export const URLS_PER_SITEMAP = 25_000;

/**
 * Number of child sitemaps required to hold `total` URLs. Always ≥ 1 so the
 * index is well-formed even when the corpus is small or temporarily empty
 * (e.g. a DB-less CI build) — a single, possibly empty, child sitemap.
 */
export function sitemapChunkCount(total: number): number {
  return Math.max(1, Math.ceil(total / URLS_PER_SITEMAP));
}

export interface SitemapEntry {
  url: string;
  lastModified: Date;
  changeFrequency: "weekly" | "monthly";
  priority: number;
}

// Canonical site origin now lives in the zero-dep leaf `@/lib/site-url` (#1514,
// runtime `SITE_URL`-aware). Re-exported so existing `@/lib/sitemap` importers
// (app/sitemap.xml/route.ts, tests) keep resolving it here.
export { siteBaseUrl };

/**
 * Build the full, ordered list of sitemap entries (static + scholars + topics +
 * departments + divisions + centers). Order is stable — each query carries an explicit
 * `orderBy` and the sections concatenate in a fixed sequence — so a given URL
 * always lands in the same child shard when sliced by `URLS_PER_SITEMAP`.
 *
 * Scholar entries carry the #536 public-display carve (#2205): a URL is only
 * advertised if the profile route would actually render it. See the query and
 * the `isPubliclyDisplayed` filter below.
 *
 * In build environments without a DB (CI on a fresh checkout) the dynamic
 * queries fail soft and only the static entries are emitted; ISR repopulates
 * the full set on first production hit. Mirrors app/(public)/scholars/[slug].
 */
export async function buildSitemapEntries(): Promise<SitemapEntry[]> {
  const base = siteBaseUrl();

  let scholars: Array<{
    slug: string;
    updatedAt: Date | null;
    roleCategory: string | null;
  }> = [];
  let topics: Array<{ id: string; refreshedAt: Date | null }> = [];
  let departments: Array<{ code: string; slug: string; updatedAt: Date | null }> = [];
  let centers: Array<{ slug: string; updatedAt: Date | null }> = [];
  let divisions: Array<{ code: string; deptCode: string; slug: string; updatedAt: Date | null }> =
    [];
  let suppressedDivisions: Array<{ entityId: string }> = [];
  try {
    [scholars, topics, departments, centers, divisions, suppressedDivisions] = await Promise.all([
      prisma.scholar.findMany({
        // #2205 — the #536 role carve, which this query used to omit entirely.
        // `deletedAt: null, status: "active"` alone matched 9,412 prod rows, ~690
        // of them doctoral students carrying the BARE `doctoral_student` with
        // `deleted_at IS NULL` — so the soft-delete half gated nothing and the
        // sitemap advertised their name-bearing slugs to crawlers, every one of
        // which 404s at `components/profile/profile-view.tsx` (the profile route's
        // `isPubliclyDisplayed(profile.roleCategory)` gate). Note staging is the
        // MIRROR IMAGE — its students are both suffixed and soft-deleted — so a
        // staging check cannot exercise this carve at all.
        //
        // Same shape as PEOPLE_INDEX_WHERE (lib/search-index-docs.ts): `notIn`
        // alone would also drop `role_category IS NULL` rows (SQL three-valued
        // logic — `NULL NOT IN (...)` is NULL, not true), so NULL is admitted
        // explicitly. NULL means un-backfilled, not hidden, and
        // `isPubliclyDisplayed(null)` is true for the same reason.
        where: {
          deletedAt: null,
          status: "active",
          OR: [{ roleCategory: null }, { roleCategory: { notIn: [...HIDDEN_ROLE_CATEGORIES] } }],
        },
        select: { slug: true, updatedAt: true, roleCategory: true },
        orderBy: { slug: "asc" },
      }),
      prisma.topic.findMany({
        select: { id: true, refreshedAt: true },
        orderBy: { id: "asc" },
      }),
      // Non-academic units are never public; their divisions drop out below
      // with them (no listed parent department).
      prisma.department.findMany({
        where: PUBLIC_DEPARTMENT_WHERE,
        select: { code: true, slug: true, updatedAt: true },
        orderBy: { slug: "asc" },
      }),
      prisma.center.findMany({
        select: { slug: true, updatedAt: true },
        orderBy: { slug: "asc" },
      }),
      // #2245 — division pages were never advertised.
      prisma.division.findMany({
        select: { code: true, deptCode: true, slug: true, updatedAt: true },
        orderBy: [{ deptCode: "asc" }, { slug: "asc" }],
      }),
      // Retired (whole-unit-suppressed) divisions 404 at getDivision (#540);
      // same predicate as `isUnitSuppressed`, batched.
      prisma.suppression.findMany({
        where: { entityType: "division", revokedAt: null },
        select: { entityId: true },
      }),
    ]);
  } catch (err) {
    console.warn("[sitemap] Skipping dynamic entries (no DB):", err);
  }

  const now = new Date();

  const staticEntries: SitemapEntry[] = [
    { url: `${base}/`, lastModified: now, changeFrequency: "weekly", priority: 1.0 },
    { url: `${base}/browse`, lastModified: now, changeFrequency: "monthly", priority: 0.5 },
    { url: `${base}/about`, lastModified: now, changeFrequency: "monthly", priority: 0.5 },
  ];

  // #2205 — the where-clause carve above is NOT sufficient on its own, and this
  // filter is not belt-and-braces. `HIDDEN_ROLE_CATEGORIES` is an ENUMERATION
  // (the five known hidden values); `isPubliclyDisplayed` is a PREDICATE that
  // additionally (a) prefix-matches every `doctoral_student*` variant, including
  // ones nobody has enumerated yet — out-of-band writes provably happen, see the
  // publicRoleWhere note in lib/eligibility.ts — and (b) fails CLOSED on any
  // unrecognized role since #2202. A row `notIn` admits but the predicate rejects
  // is exactly a published URL that 404s, which is the defect. The profile route
  // gates on this predicate, so the sitemap must too, or the two disagree about
  // what "visible" means. Order is preserved, so shard assignment stays stable.
  const scholarEntries: SitemapEntry[] = scholars
    .filter((s) => isPubliclyDisplayed(s.roleCategory))
    .map((s) => ({
      url: `${base}${canonicalProfilePath(s.slug)}`,
      lastModified: s.updatedAt ?? now,
      changeFrequency: "weekly",
      priority: 0.8,
    }));

  const topicEntries: SitemapEntry[] = topics.map((t) => ({
    url: `${base}/topics/${t.id}`,
    lastModified: t.refreshedAt ?? now,
    changeFrequency: "monthly",
    priority: 0.6,
  }));

  const deptEntries: SitemapEntry[] = departments.map((d) => ({
    url: `${base}/departments/${d.slug}`,
    lastModified: d.updatedAt ?? now,
    changeFrequency: "monthly",
    priority: 0.6,
  }));

  // Division route is /departments/<deptSlug>/divisions/<divSlug>; a division
  // whose department is not listed, or that is suppressed, would 404.
  const deptSlugByCode = new Map(departments.map((d) => [d.code, d.slug]));
  const suppressedDivisionCodes = new Set(suppressedDivisions.map((s) => s.entityId));
  const divisionEntries: SitemapEntry[] = divisions.flatMap((v) => {
    const deptSlug = deptSlugByCode.get(v.deptCode);
    if (!deptSlug || suppressedDivisionCodes.has(v.code)) return [];
    return [
      {
        url: `${base}/departments/${deptSlug}/divisions/${v.slug}`,
        lastModified: v.updatedAt ?? now,
        changeFrequency: "monthly",
        priority: 0.6,
      },
    ];
  });

  const centerEntries: SitemapEntry[] = centers.map((c) => ({
    url: `${base}/centers/${c.slug}`,
    lastModified: c.updatedAt ?? now,
    changeFrequency: "monthly",
    priority: 0.6,
  }));

  // Standalone Method pages (`/methods/**`) — only enumerated when the page
  // surface is enabled (so dark pages aren't advertised to crawlers). Both
  // loaders apply the master lens + #800/#801 overlay gate, so suppressed /
  // sensitive families and all-gated supercategories never appear. Fail-soft:
  // the whole block is skipped on any error (e.g. a DB-less CI build), matching
  // the dynamic-section posture above.
  const methodEntries: SitemapEntry[] = [];
  if (isMethodPagesEnabled()) {
    try {
      const supercategories = await getSupercategoryHubEntries();
      for (const sc of supercategories) {
        methodEntries.push({
          url: `${base}/methods/${sc.slug}`,
          lastModified: now,
          changeFrequency: "monthly",
          priority: 0.5,
        });
        const families = await getFamiliesForSupercategory(sc.id);
        for (const fam of families) {
          methodEntries.push({
            url: `${base}/methods/${sc.slug}/${fam.familySlug}`,
            lastModified: now,
            changeFrequency: "monthly",
            priority: 0.5,
          });
        }
      }
    } catch (err) {
      console.warn("[sitemap] Skipping method entries:", err);
    }
  }

  return [
    ...staticEntries,
    ...scholarEntries,
    ...topicEntries,
    ...deptEntries,
    ...divisionEntries,
    ...centerEntries,
    ...methodEntries,
  ];
}

const XML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&apos;",
};

function xmlEscape(value: string): string {
  return value.replace(/[&<>"']/g, (c) => XML_ESCAPES[c]);
}

/** Serialize entries as a `<urlset>` (one child sitemap). */
export function renderUrlset(entries: SitemapEntry[]): string {
  const urls = entries
    .map(
      (e) =>
        `<url>\n` +
        `<loc>${xmlEscape(e.url)}</loc>\n` +
        `<lastmod>${e.lastModified.toISOString()}</lastmod>\n` +
        `<changefreq>${e.changeFrequency}</changefreq>\n` +
        `<priority>${e.priority}</priority>\n` +
        `</url>`,
    )
    .join("\n");
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
    `${urls}${urls ? "\n" : ""}</urlset>\n`
  );
}

/**
 * Serialize the sitemap index referencing `shardCount` child sitemaps at
 * `${base}/sitemap/{id}.xml`. `<lastmod>` is intentionally omitted at the index
 * level (optional in the protocol); per-URL `<lastmod>` lives in the children.
 */
export function renderSitemapIndex(shardCount: number, base: string): string {
  const items = Array.from(
    { length: shardCount },
    (_, id) => `<sitemap><loc>${xmlEscape(`${base}/sitemap/${id}.xml`)}</loc></sitemap>`,
  ).join("\n");
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
    `${items}${items ? "\n" : ""}</sitemapindex>\n`
  );
}

/**
 * Parse a child-sitemap path segment (e.g. `"0.xml"`) into a shard index. The
 * `.xml` suffix is required so only the canonical child URLs resolve; anything
 * else (`/sitemap/0`, `/sitemap/abc`) returns null → 404.
 */
export function parseShardId(segment: string): number | null {
  const match = /^(\d+)\.xml$/.exec(segment);
  return match ? Number(match[1]) : null;
}
