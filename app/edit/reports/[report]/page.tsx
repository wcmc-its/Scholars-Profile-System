/**
 * `/edit/reports/[report]` — the ONE page behind every numbered report of the
 * reports console (registry plan, 2026-09-20). It replaced the seven
 * `app/edit/reports/{1..7}/page.tsx` files, each of which repeated the same
 * frame around a different body; the frame lives here once and the bodies
 * live in the registry (`components/edit/reports/report-registry.ts`, one entry + one
 * `components/edit/reports/<slug>-body.tsx` per report). A body owns nothing
 * but the report — no session, no gate, no shell, no back link, no header.
 *
 * Routing contract (`[report]` is the segment):
 *   - a NUMBER (`/edit/reports/7`, a `ReportKey`) is the report's permanent
 *     link: it 307s to the report's CURRENT slug with the query string
 *     carried over. A plain `redirect`, never `permanentRedirect` — a browser
 *     caches a 308 for good and the slug is renameable (`report_meta.slug`,
 *     superuser-editable), so a cached 308 would pin a bookmark to a stale
 *     name. The number is the stable key (`report-slug.ts` refuses an
 *     all-digit slug so the two namespaces can't collide); older links —
 *     `app/edit/page.tsx`'s holder redirect, `core-claim-queue.tsx`'s
 *     "Reporting..." — keep the number and ride this redirect on purpose.
 *   - a SLUG (`/edit/reports/mentored-publications`) is the canonical
 *     address: resolved through `loadReportMeta()` (never a constant, since a
 *     superuser can rename it), and what the index links to directly.
 *   - anything else → 404.
 *
 * Two gates, chosen by the registry entry (`ReportDef.gate`), each exactly
 * what the page it replaced enforced:
 *   - `"unit"` (reports 1–6): `resolveNumberedReportCenterCode` with the
 *     kinds `unitKindsFor(n)` allows (`REPORT_NUMBERS_BY_KIND` — center-only
 *     for 1/2/4/5, all four kinds for 3/6; a `?kind=` outside that set is
 *     ignored, so `?kind=core` on report 4 falls back to a center exactly as
 *     before) → `loadReportsContext`; null → the visible 403
 *     (`ForbiddenEditPage`). The popover states the unit rule.
 *   - `"admin"` (report 8): `canViewArticleCountReport` — any unit
 *     administrator, or an `article-count` grant row; the popover lists the
 *     grant rows like the person gate's.
 *     Report 24 rides the same gate with its own test (`ReportDef.canView`:
 *     a viewer with a unit to see, no grant rows) and a static rule line.
 *   - `"person"` (reports 7, 9): `getReportScopes(session, accessKey)`; an empty
 *     set → `notFound()` BEFORE any data read (the route reads as unbuilt to
 *     someone it was never granted to, like `/edit/data-sharing`). The
 *     popover lists the grant rows for EVERY viewer — who else can open this
 *     is not a secret — with Add / Remove gated on `canManageReportAccess`.
 *
 * Order, unchanged from the seven pages: session → SSO redirect FIRST (before
 * any DB read) → number/slug resolution → the gate → the console tab counts
 * → `ConsoleShell` → "← All reports" → `ReportHeader` (eyebrow, h1, access
 * badge, "Edit details", the body's download, its `subtitle` definition and
 * the "About this report" drawer: the same slots on every report) → the
 * body's `main`. `force-dynamic`, noindex, like every `/edit/*` console page.
 *
 * A core (`kind=core`: reports 3, 6, 11, 12, 13) swaps "← All reports" for
 * `CoreReportsHeader` (mockup `Core pub review/Core Reports.dc.html`): "←
 * Review queue", the "Viewing" picker over the cores this viewer can report
 * on (`loadReportableUnitsForActor(…, ["core"])`, the index's own list), the
 * "{core} reports" h1 and a tab per core report; `ReportHeader` then drops its
 * own h1 (`underCoreHeader`). Every other kind renders exactly as before.
 *
 * All cores (`center=all&kind=core`, picker plan PR 2): a SUPERUSER opening
 * report 11, 12 or 13 gets the roll-up over every catalog core — no
 * single-unit resolve or `loadReportsContext`, the body handed `code: "all"`
 * and `ALL_CORES_CONTEXT`, the badge reading "Superusers". Reports 3 and 6
 * don't roll up: a superuser there is sent to report 11 for all cores (so a
 * pick of "All cores" from report 3's picker lands somewhere real). Anyone
 * else takes the ordinary path, which refuses `all` as an unknown core — the
 * same 403 as before this existed.
 *
 * Loading: no route `loading.tsx` (it replaced the whole page, top bar
 * included, since the shell needs the session). The body streams under
 * `Suspense` with `ReportBodySkeleton`, so only the report area shimmers.
 */
import { Suspense, type ReactNode } from "react";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { ConsoleShell } from "@/components/edit/console-shell";
import { ForbiddenEditPage } from "@/components/edit/forbidden-edit-page";
import {
  CoreReportsHeader,
  type CoreReportTab,
} from "@/components/edit/reports/core-reports-header";
import type { ReportAccessPopoverProps } from "@/components/edit/report-access-popover";
import { ReportHeader } from "@/components/edit/report-header";
import { Skeleton } from "@/components/ui/skeleton";
import { getEffectiveEditSession } from "@/lib/auth/effective-identity";
import { getPartnerEditSession, PARTNER_HOME } from "@/lib/auth/partner-login";
import type { EditSession } from "@/lib/auth/superuser";
import { canViewArticleCountReport } from "@/lib/edit/article-count-report";
import { db } from "@/lib/db";
import {
  loadReportableUnitsForActor,
  loadReportsContext,
  PROGRAM_TAXONOMY_REPORTS,
  REPORT_NUMBERS_BY_KIND,
  resolveNumberedReportCenterCode,
  type ReportableUnitKind,
} from "@/lib/edit/cancer-center-reports";
import {
  ALL_CORES,
  ALL_CORES_CONTEXT,
  ALL_CORES_NAME,
  ALL_CORES_REPORTS,
  canViewAllCores,
  isAllCores,
} from "@/lib/edit/core-report-common";
import { countPendingHonors, isHonorsQueueTabVisible } from "@/lib/edit/honor-queue";
import {
  ARTICLE_COUNT_REPORT,
  getReportScopes,
  PARTNER_REPORT_KEYS,
} from "@/lib/edit/report-access";
import { loadReportAccessPopoverProps } from "@/lib/edit/report-access-popover-props";
import { EVERYONE_AUDIENCE, EVERYONE_RULE } from "@/lib/edit/report-audience";
import { unitReportAccess } from "@/lib/edit/unit-leader-access";
import {
  isReportKey,
  loadReportMeta,
  reportPageMetadata,
  type ReportKey,
  type ReportMeta,
} from "@/lib/edit/report-meta";
import {
  REPORTS,
  reportLandingHref,
  unitKindsFor,
  type ReportRender,
  type ReportSearchParams,
} from "@/components/edit/reports/report-registry";
import { countPendingSlugRequests, isSlugRequestEnabled } from "@/lib/edit/slug-request";

export const dynamic = "force-dynamic";

/** The segment as a report: its `report_meta` entry when the segment is the
 *  report's number OR its current slug, else null (a 404). One `cache()`d
 *  `loadReportMeta` read, shared with `generateMetadata` and `ReportHeader`. */
async function resolveSegment(segment: string): Promise<ReportMeta | null> {
  const meta = await loadReportMeta();
  if (isReportKey(segment)) return meta.get(segment) ?? null;
  for (const m of meta.values()) if (m.slug === segment) return m;
  return null;
}

/** The incoming query string, re-serialized for the number → slug redirect
 *  (a repeated key is an array in Next's `searchParams`; each value is kept). */
function querySuffix(searchParams: ReportSearchParams): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(searchParams)) {
    if (value === undefined) continue;
    for (const v of Array.isArray(value) ? value : [value]) params.append(key, v);
  }
  const qs = params.toString();
  return qs ? `?${qs}` : "";
}

/** `<title>` from `report_meta` (superuser-editable), one cached read shared
 *  with `ReportHeader` below. An unresolvable segment gets the console's
 *  generic title (the page 404s). */
export async function generateMetadata({ params }: { params: Promise<{ report: string }> }) {
  const { report: segment } = await params;
  const meta = await resolveSegment(segment);
  if (meta === null) {
    return { title: "Reports — Scholars Console", robots: { index: false, follow: false } };
  }
  return reportPageMetadata(meta.key);
}

export default async function EditReportPage({
  params,
  searchParams,
}: {
  params: Promise<{ report: string }>;
  searchParams?: Promise<ReportSearchParams>;
}) {
  const { report: segment } = await params;
  // A Cornell Ithaca partner (ITHACA_LOGIN) gets a narrow, all-false session
  // here and only the PARTNER_REPORT_KEYS reports below; every other report 404s.
  const wcmSession = await getEffectiveEditSession();
  const session = wcmSession ?? (await getPartnerEditSession());
  const partner = wcmSession === null && session !== null;
  const sp = (await searchParams) ?? {};
  if (!session) {
    // The query string rides along (as `proxy.ts` keeps it): a link into a
    // report must not come back from login bare, which reports 24 to 27 would
    // then read as a first visit and land on the viewer's own units.
    redirect(
      `/api/auth/saml/login?return=/edit/reports/${encodeURIComponent(segment)}${encodeURIComponent(querySuffix(sp))}`,
    );
  }

  const meta = await resolveSegment(segment);
  if (meta === null) {
    notFound();
  }
  // The number is the permanent link; the slug is the address. A 307 (not a
  // 308) — see the module comment.
  if (isReportKey(segment)) {
    redirect(`/edit/reports/${meta.slug}${querySuffix(sp)}`);
  }
  const n: ReportKey = meta.key;
  const basePath = `/edit/reports/${meta.slug}`;
  const def = REPORTS[n];
  if (partner) {
    const key =
      def.gate === "admin"
        ? def.canView
          ? null
          : ARTICLE_COUNT_REPORT
        : def.gate === "person"
          ? def.accessKey
          : null;
    if (key === null || !PARTNER_REPORT_KEYS.has(key)) notFound();
  }
  // A report that hands this request off (report 26's `?cwid=` → the
  // scholar's page, which runs its own gate).
  if (def.gate === "admin" && def.redirectTo) {
    const to = def.redirectTo(new URLSearchParams(querySuffix(sp)));
    if (to) redirect(to);
  }

  let back: string;
  // Deferred so the grant list (person gate), the shell counts and the
  // body's own loads all run in ONE `Promise.all` below — report 7's page
  // ran its four reads concurrently before this refactor; a serial chain
  // here would be a latency regression on the heaviest report.
  let loadAccess: () => Promise<ReportAccessPopoverProps>;
  let render: () => Promise<ReportRender>;
  // A core's shared header (tabs + picker); null for every other kind.
  let loadCoreHeader: () => Promise<ReactNode> = async () => null;

  if (def.gate === "unit") {
    const allowedKinds = unitKindsFor(n);
    const center = typeof sp.center === "string" ? sp.center : undefined;
    const kindParam = typeof sp.kind === "string" ? sp.kind : undefined;
    // Only a kind this report serves is honoured; anything else falls back
    // to the resolver's center default, exactly as the per-page `parseKind`
    // (reports 3/6) and the kind-blind pages (1/2/4/5) behaved.
    const requestedKind: ReportableUnitKind | undefined = allowedKinds.find((k) => k === kindParam);
    // All cores: a superuser or a Cores director (anyone else falls through to the ordinary
    // resolve, which refuses `all` as it always did).
    const allCores = requestedKind === "core" && isAllCores(center) && canViewAllCores(session);
    if (allCores && !(ALL_CORES_REPORTS as readonly string[]).includes(n)) {
      const first = (await loadReportMeta()).get(ALL_CORES_REPORTS[0]);
      if (first) redirect(`/edit/reports/${first.slug}?center=${ALL_CORES}&kind=core`);
      notFound();
    }
    const { code, kind } = allCores
      ? { code: ALL_CORES, kind: "core" as const }
      : await resolveNumberedReportCenterCode(session, db.read, center, {
          allowedKinds,
          requestedKind,
          // A general report also serves a center with no program taxonomy.
          allowProgramless: !(PROGRAM_TAXONOMY_REPORTS as readonly number[]).includes(Number(n)),
        });
    const ctx = allCores
      ? ALL_CORES_CONTEXT
      : await loadReportsContext(code, session, db.read, kind);
    if (ctx === null) {
      return (
        <ConsoleShell
          active="reports"
          session={session}
          pendingSlugRequests={null}
          pendingHonors={null}
        >
          <ForbiddenEditPage variant="unit" targetEntity={code} />
        </ConsoleShell>
      );
    }

    // `&kind=` only for a department/division/core, so an existing
    // `?center=<centerCode>` bookmark (implied `kind=center`) keeps its form.
    back =
      kind === "center"
        ? `/edit/reports?center=${encodeURIComponent(code)}`
        : `/edit/reports?center=${encodeURIComponent(code)}&kind=${kind}`;
    loadAccess = async () =>
      allCores
        ? {
            mode: "unit",
            audience: "Superusers",
            rule: "Only superusers can run the all-cores roll-up.",
          }
        : unitReportAccess();
    render = () => def.render({ n, code, kind, ctx, session, searchParams: sp, basePath });
    if (kind === "core") {
      loadCoreHeader = () => coreReportsHeader(session, code, ctx.unit.name, n, ctx.viewOnly === true);
    }
  } else if (def.gate === "admin") {
    if (!(await (def.canView ?? canViewArticleCountReport)(session))) notFound();
    // A bare first visit to a report that is open to every unit lands on the
    // viewer's own units, as a filter in the URL (reports 24 to 27).
    const landing = await reportLandingHref(def, basePath, new URLSearchParams(querySuffix(sp)), session);
    if (landing) redirect(landing);
    back = "/edit/reports";
    const { accessRule } = def;
    loadAccess = async () =>
      accessRule
        ? { mode: "unit", audience: EVERYONE_AUDIENCE, rule: accessRule }
        : {
            ...(await loadReportAccessPopoverProps(ARTICLE_COUNT_REPORT, session, EVERYONE_RULE)),
            audience: EVERYONE_AUDIENCE,
          };
    render = () => def.render({ n, session, searchParams: sp, basePath });
  } else if (def.gate === "superuser") {
    if (!session.isSuperuser) notFound();
    back = "/edit/reports";
    loadAccess = async () => ({
      mode: "unit",
      audience: "Superusers",
      rule: "Only superusers can run this report.",
    });
    render = () => def.render({ n, session, searchParams: sp, basePath });
  } else {
    // Row-based gate: an empty scope set reads as an unbuilt route, the same
    // 404 `/edit/data-sharing` gives a non-viewer.
    const scopes = await getReportScopes(session, def.accessKey);
    if (scopes.size === 0) {
      notFound();
    }

    // The grant list is read for EVERY viewer — the popover shows who else
    // can run the report to anyone who can; only Add / Remove ride
    // `canManage`.
    back = "/edit/reports";
    loadAccess = () => loadReportAccessPopoverProps(def.accessKey, session);
    render = () => def.render({ n, scopes, session, searchParams: sp, basePath });
  }

  // The body is NOT awaited here: the shell, back link and header render at
  // once and the body streams in under its own skeleton (the Suspense
  // boundaries below). Started now so it runs alongside the shell reads.
  if (partner) {
    // The grantee list (other people's names) stays with WCM viewers.
    loadAccess = async () => ({ mode: "unit", audience: "People granted access" });
    back = PARTNER_HOME;
  }
  const rendered = render();
  // Mark it handled so a body that fails before a boundary awaits it is not
  // reported as an unhandled rejection; the boundaries still see the error.
  rendered.catch(() => {});
  const [pendingSlugRequests, pendingHonors, access, coreHeader] = await Promise.all([
    session.isSuperuser && isSlugRequestEnabled()
      ? countPendingSlugRequests(db.read)
      : Promise.resolve(null),
    isHonorsQueueTabVisible(session) ? countPendingHonors(db.read) : Promise.resolve(null),
    loadAccess(),
    loadCoreHeader(),
  ]);
  // Keyed on the query so a filter change (same route, new params) shows the
  // skeleton again instead of leaving the old results up while it loads.
  const bodyKey = querySuffix(sp);
  // A failed body leaves the header's own defaults; the body's boundary shows the error.
  const headerParts = rendered.catch((): ReportRender => ({ main: null }));
  /** One header slot of the body, streamed in; `empty` when the body has none. */
  const part = (pick: (r: ReportRender) => ReactNode, fallback: ReactNode = null, empty: ReactNode = fallback) => (
    <Suspense key={bodyKey} fallback={fallback}>
      <HeaderPart rendered={headerParts} pick={pick} empty={empty} />
    </Suspense>
  );
  const body = (
    <>
      {coreHeader ?? (
        <div className="mb-4 flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm print:hidden">
          <Link href={back} className="text-apollo-slate hover:underline">
            &larr; {partner ? "Back" : "All reports"}
          </Link>
          <Suspense key={bodyKey} fallback={null}>
            <RenderedPart rendered={rendered} part="related" />
          </Suspense>
        </div>
      )}
      <ReportHeader
        n={n}
        session={session}
        access={access}
        underCoreHeader={coreHeader !== null}
        // A drill-down page (report 26's unit and area pages) names itself in
        // the h1 and its parent report in the eyebrow. The report's own title
        // shows until the body arrives.
        eyebrow={part((r) => r.heading && `${meta.name} · Report ${n}`, `Report ${n}`)}
        title={part((r) => r.heading?.title, meta.name)}
        below={part((r) => r.heading?.below)}
        about={part((r) => r.about)}
        aside={part((r) => r.aside)}
        asOf={part(
          (r) =>
            r.asOf && (
              <>
                <span aria-hidden>·</span>
                <span data-testid="report-header-as-of">Data as of {r.asOf}</span>
              </>
            ),
        )}
      >
        {part((r) => r.subtitle, <Skeleton className="h-4 w-96 max-w-full" />, meta.summary)}
      </ReportHeader>
      <Suspense key={bodyKey} fallback={<ReportBodySkeleton />}>
        <RenderedPart rendered={rendered} part="main" />
      </Suspense>
    </>
  );
  // No console shell for a partner: its nav leads only to pages they can't open.
  if (partner) return <main className="mx-auto max-w-7xl px-4 py-8">{body}</main>;
  return (
    <ConsoleShell
      active="reports"
      session={session}
      pendingSlugRequests={pendingSlugRequests}
      pendingHonors={pendingHonors}
      reportsTab
    >
      {body}
    </ConsoleShell>
  );
}

/** `CoreReportsHeader` for one core's report `n`: the viewer's cores A–Z (the
 *  one on screen kept even if the list somehow lacks it) and a tab per
 *  `REPORT_NUMBERS_BY_KIND.core` report, named from `report_meta`. A
 *  superuser's list opens with "All cores (N)"; under it (`coreId` =
 *  `ALL_CORES`) only reports 11–13 get a tab. */
async function coreReportsHeader(
  session: EditSession,
  coreId: string,
  coreName: string,
  n: ReportKey,
  viewOnly: boolean,
): Promise<ReactNode> {
  const [units, meta] = await Promise.all([
    loadReportableUnitsForActor(session, db.read, ["core"]),
    loadReportMeta(),
  ]);
  const all = isAllCores(coreId);
  const options = units
    .filter((u) => u.kind === "core")
    .map((u) => ({ code: u.code, name: u.name }));
  if (!all && !options.some((o) => o.code === coreId))
    options.push({ code: coreId, name: coreName });
  options.sort((a, b) => a.name.localeCompare(b.name));
  if (canViewAllCores(session))
    options.unshift({ code: ALL_CORES, name: `${ALL_CORES_NAME} (${options.length})` });
  const tabs: CoreReportTab[] = REPORT_NUMBERS_BY_KIND.core.flatMap((num) => {
    if (all && !(ALL_CORES_REPORTS as readonly string[]).includes(String(num))) return [];
    const m = meta.get(String(num) as ReportKey);
    return m ? [{ n: m.key, name: m.name, slug: m.slug }] : [];
  });
  return (
    <CoreReportsHeader
      coreId={coreId}
      coreName={coreName}
      options={options}
      tabs={tabs}
      current={n}
      allCount={all ? options.length - 1 : undefined}
      viewOnly={viewOnly}
    />
  );
}

/** One header slot of a body's `ReportRender`, once the body resolves. */
async function HeaderPart({
  rendered,
  pick,
  empty,
}: {
  rendered: Promise<ReportRender>;
  pick: (r: ReportRender) => ReactNode;
  empty: ReactNode;
}) {
  return pick(await rendered) || empty;
}

/** One half of a body's `ReportRender`, once the body resolves. */
async function RenderedPart({
  rendered,
  part,
}: {
  rendered: Promise<ReportRender>;
  part: "related" | "main";
}) {
  return (await rendered)[part] ?? null;
}

/** The body's loading state: a filter rail beside tabs and a table. Only the
 *  body — the shell, back link and report title are already on screen. */
function ReportBodySkeleton() {
  return (
    <div aria-busy="true" className="mt-4 flex flex-col gap-6 lg:flex-row lg:items-start">
      <div role="status" className="sr-only">
        Loading report…
      </div>
      <Skeleton className="hidden h-96 rounded-xl lg:block lg:w-64 lg:shrink-0" />
      <div className="min-w-0 flex-1">
        <div className="border-apollo-border flex gap-6 border-b pb-2">
          <Skeleton className="h-5 w-24" />
          <Skeleton className="h-5 w-28" />
        </div>
        <Skeleton className="mt-4 h-4 w-80 max-w-full" />
        <Skeleton className="mt-4 h-96 w-full rounded-md" />
      </div>
    </div>
  );
}
