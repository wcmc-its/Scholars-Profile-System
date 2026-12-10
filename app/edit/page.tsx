/**
 * `/edit` — the scholar's self-edit surface (#356 Phase 6 C8, UI-SPEC §
 * `/edit` — the self-edit surface).
 *
 * Server Component. Loads the page context with the suppression filter OFF
 * via `loadEditContext`, then hands it to the EditPage shell. An unauthenticated
 * request never reaches this handler — `middleware.ts` matches `/edit*` and
 * redirects to the SAML login endpoint with `?return=…`. The page-level
 * `getSession()` check is defense-in-depth.
 */
import { redirect, notFound } from "next/navigation";

import { EditPage, visibleAttrKeys } from "@/components/edit/edit-page";
import { AdminSubnav, roleHomeTabs } from "@/components/edit/admin-subnav";
import { ProxyLanding } from "@/components/edit/proxy-landing";
import { getSession } from "@/lib/auth/session-server";
import { getEffectiveCwid } from "@/lib/auth/effective-identity";
import { isSuperuser, type EditSession } from "@/lib/auth/superuser";
import { isCommsSteward } from "@/lib/auth/comms-steward";
import { isHonorsCurator } from "@/lib/auth/honors-curator";
import { isDeveloper } from "@/lib/auth/development";
import { isCommunications } from "@/lib/auth/communications";
import { isContentEditor } from "@/lib/auth/content-editor";
import { isCoreDirector } from "@/lib/auth/core-director";
import { isObserver } from "@/lib/auth/observer";
import { withContentEditorView, withObserverView } from "@/lib/auth/observer-view";
import { GLOBAL_ROLE_HOME, resolveGlobalRole } from "@/lib/auth/global-roles";
import { isResearchSecurityDashboardEnabled } from "@/lib/edit/research-security-dashboard";
import { isDataQualityDashboardEnabled } from "@/lib/edit/data-quality";
import { isPubliclyDisplayed } from "@/lib/eligibility";
import { loadEditContext } from "@/lib/api/edit-context";
import { db } from "@/lib/db";
import { scholarsServedByProxy, type ProxyListLookup } from "@/lib/edit/proxy-authz";
import {
  listUnitAdminEditorsForScholar,
  type UnitAdminEditorsLookup,
} from "@/lib/edit/unit-scholar-authz";
import { loadConsoleTabs } from "@/lib/edit/console-tabs.server";
import { isCoiGapHintEnabled } from "@/lib/edit/coi-gap-hint";
import { isMenteeSuggestionsEnabled } from "@/lib/edit/mentee-suggestions-flag";
import { isOrcidSuggestionEnabled } from "@/lib/edit/orcid-suggestion-flag";
import { isOrcidConnectEnabled } from "@/lib/edit/orcid-connect";
import { isProfileLinksEnabled } from "@/lib/edit/profile-links";
import { isReporterMatchV2Enabled } from "@/lib/edit/reporter-match";
import { isManualHighlightsEnabled } from "@/lib/edit/manual-highlights";
import { isReciterPendingHintEnabled } from "@/lib/edit/reciter-pending-hint";
import {
  countPendingSlugRequests,
  isSlugRequestEnabled,
  loadLatestSlugRequest,
} from "@/lib/edit/slug-request";
import { loadManageableUnits } from "@/lib/edit/manageable-units";
import { hasAnyReportAccess } from "@/lib/edit/report-access";
import { registryDashboards } from "@/lib/auth/functional-role-authz";
import { isDashboardFlagOn } from "@/lib/edit/dashboard-access";
import { DASHBOARD_HREF, DASHBOARDS, UNGRANTABLE_DASHBOARDS } from "@/lib/edit/functional-roles";
import { isGrantRecsEnabled } from "@/lib/edit/grant-recs";
import { isBiosketchGenerateEnabled } from "@/lib/edit/biosketch-generator";
import { isCvEnabled } from "@/lib/edit/cv-export";
import { isBibliometricsEnabled } from "@/lib/edit/bibliometrics";
import { isRailRestructureEnabled } from "@/lib/edit/rail-layout";
import { countPendingHonors } from "@/lib/edit/honor-queue";
import {
  countPendingNews,
  isMediaHighlightsQueueEnabled,
  isNewsQueueEnabled,
} from "@/lib/edit/news-queue";
import { countTitlesNeedingReview } from "@/lib/edit/titles-queue";

// /edit reads suppression-OFF + writes via /api/edit/*; the page must never
// be cached (CloudFront also marks it CachingDisabled per cloudfront-cache-spec.md).
export const dynamic = "force-dynamic";

export const metadata = {
  title: "Edit my profile",
  // Prevent crawlers from indexing the SSO-gated surface.
  robots: { index: false, follow: false },
};

export default async function EditSelfPage({
  searchParams,
}: {
  searchParams?: Promise<{ attr?: string }>;
}) {
  const session = await getSession();
  if (!session) {
    // Belt-and-braces: middleware also covers this with a 302 → login.
    redirect("/api/auth/saml/login?return=/edit");
  }
  // Resolve identity via the effective seam, mirroring the write path
  // (`lib/edit/request.ts`). When not impersonating this returns `session.cwid`
  // byte-identically; while impersonating target T it returns T, so /edit loads
  // T's context and renders the self-edit surface for them (#637).
  const editCwid = getEffectiveCwid(session);

  // Genuine-self gate for the publication-derived COI-gap candidates
  // (`SELF_EDIT_COI_GAP_HINT`). These are surfaced ONLY when the viewer is the
  // real scholar — never a superuser impersonating them via "View as" (#637).
  // When impersonating, `getEffectiveCwid` returns the target T while the real
  // signed-in CWID is the superuser, so `editCwid !== session.cwid` ⇒ NOT
  // genuine self ⇒ candidates suppressed. `loadEditContext` only loads them when
  // `includeCoiGap` is true, so a false here means they are never even read.
  const genuineSelf = editCwid === session.cwid;
  const includeCoiGap = isCoiGapHintEnabled() && genuineSelf;
  // #2634 — mentee suggestions share the COI-gap actor rule on this surface:
  // genuine self only, never under a "View as" overlay.
  const includeMenteeSuggestions = isMenteeSuggestionsEnabled() && genuineSelf;
  // NOT genuine-self gated: "View as" exists to check what the scholar sees, and
  // the ORCID write already authorizes a superuser under the overlay (logged to
  // them), so hiding only the suggestion made the view lie without protecting anything.
  const includeOrcidSuggestion = isOrcidSuggestionEnabled();
  // #836 — on THIS (self) surface the manual-Highlights editor loads only for a
  // genuine self viewer with the flag on — never under a "View as" overlay. A
  // superuser curating another scholar's Highlights does so on the superuser
  // surface (`/edit/scholar/[cwid]`), which loads it for self OR superuser; this
  // `/edit` route is only ever the scholar themselves (or an impersonation we
  // deliberately exclude here).
  const includeHighlights = isManualHighlightsEnabled() && genuineSelf;
  // RePORTER "Is this you?" matches (`REPORTER_MATCH_V2`) — self-only, the same
  // genuine-self gate as the COI-gap hint (never under a "View as" overlay).
  const includeReporterProfile = isReporterMatchV2Enabled() && genuineSelf;
  // ReCiter "pending / suggested" candidate publications nudge
  // (`SELF_EDIT_RECITER_PENDING_HINT`, dormant). Like the COI-gap hint, this is
  // self-only: surfaced ONLY when the real scholar is viewing — never a superuser
  // impersonating them via "View as" (`genuineSelf` is the gate). The data is a
  // LIVE client read against the ReCiter engine, fetched lazily from the client
  // component behind `/api/edit/reciter-pending` — so `reciterPendingEnabled`
  // gates whether that loader mounts at all (false ⇒ ZERO fetch, no engine read).
  const reciterPendingEnabled = isReciterPendingHintEnabled() && genuineSelf;
  const ctx = await loadEditContext(editCwid, db.read, new Date(), undefined, {
    includeCoiGap,
    includeHighlights,
    includeReporterProfile,
    includeMenteeSuggestions,
    includeOrcidSuggestion,
  });
  if (!ctx) {
    // A comms_steward with no Scholar row of their own has no self-profile to
    // edit — their home is the global Method-Family surface, so send them there
    // instead of 404ing (role-aware-navigation-entry-points-spec.md). This is
    // also the landing when a superuser is *viewing as* a profile-less steward
    // (e.g. dwd2001) and the reload hits /edit. Keyed on the effective cwid, so
    // it reflects the impersonated identity. Flag-gated (false when COMMS_STEWARD
    // is off), so it's inert on a dark deployment.
    if (await isCommsSteward(editCwid)) {
      redirect("/edit/methods");
    }
    // A holder of one of the other global LDAP-group roles
    // (`honors_curator`/`data_sharing_viewer`/`development`/`content_editor`/`observer`,
    // `lib/auth/global-roles.ts`) has no self-profile either — each has
    // exactly one console entry point, none of them scholar-specific, so route
    // there before the proxy fallback below. One `resolveGlobalRole` call
    // checks them all in parallel (a single bounded LDAPS round trip, not a
    // chain of four sequential ones) — the same reuse `/api/impersonation`'s
    // POST route already makes for the identical "which global role, if any"
    // question. Was a single-role check (#2482); widened 2026-08-19 after
    // `/edit`'s own "Go to my own profile editor" link 404'd for the other
    // three roles, the same profile-less trap #2482 had already found once.
    // A role whose one page is dark has no home to send anyone to, and a
    // sensitive role is not followed for a non-superuser's "View as".
    const globalRole = await resolveGlobalRole(editCwid, {
      viewerCwid: session.cwid,
      exclude: [
        ...(isResearchSecurityDashboardEnabled() ? [] : (["research_security_viewer"] as const)),
        // `/edit/coi` is dark while EDIT_DATA_QUALITY_DASHBOARD is off.
        ...(isDataQualityDashboardEnabled() ? [] : (["coi_office"] as const)),
      ],
    });
    // A program roster editor who also administers a unit lands on the unit
    // below, which links the roster.
    if (globalRole && globalRole !== "program_roster_editor") {
      redirect(GLOBAL_ROLE_HOME[globalRole].href);
    }
    // A signed-in user with no Scholar row may still be a scholar-assigned proxy
    // editor (#779) — pure administrative staff (Beth Chunn) editing on a
    // scholar's behalf. Route them to whom they serve: one grant → straight to
    // that scholar; several → a chooser (D5 department-admin fan-out). Keyed on
    // the effective cwid (their own identity — a proxy never impersonates). A
    // non-proxy (incl. a hard-archived scholar) still 404s.
    const served = await scholarsServedByProxy(editCwid, db.read as unknown as ProxyListLookup);
    if (served.length === 1) {
      redirect(`/edit/scholar/${encodeURIComponent(served[0])}`);
    }
    if (served.length > 1) {
      const scholars = await db.read.scholar.findMany({
        where: { cwid: { in: served }, deletedAt: null },
        select: { cwid: true, preferredName: true },
        orderBy: { preferredName: "asc" },
      });
      if (scholars.length === 1) {
        redirect(`/edit/scholar/${encodeURIComponent(scholars[0].cwid)}`);
      }
      if (scholars.length > 1) {
        return <ProxyLanding scholars={scholars} />;
      }
    }
    // A unit Owner/Curator with no Scholar row of their own — e.g. a center's
    // administrative staff managing its roster. Their console entry point is the
    // unit they administer (one grant → straight there; several → the
    // `/edit/units` index that exists for exactly them). Without this they
    // signed in and hit a 404. Checked before `report_access`: the unit is the
    // primary job, and its "View reports" link still reaches the reports.
    // A Cores director owns every core (effective cwid, so "View as" reflects
    // the target), so they land on the cores they own like a per-core Owner.
    const units = await loadManageableUnits(editCwid, db.read, {
      allCores: await isCoreDirector(editCwid),
    });
    if (units.total > 0) {
      const all = [
        ...units.departments,
        ...units.divisions,
        ...units.centers,
        ...units.cores,
        ...units.institutions,
      ];
      redirect(all.length === 1 ? all[0].href : "/edit/units");
    }
    if (globalRole) {
      redirect(GLOBAL_ROLE_HOME[globalRole].href);
    }
    // A `report_access` holder (reports 7–9) — staff with no Scholar row, no
    // ED-group role and no proxy grant. Their console entry point is the
    // reports index, which lists exactly the reports they were granted
    // (`lib/edit/report-access.ts`). An indexed row read, not a directory call.
    if (await hasAnyReportAccess(editCwid)) {
      redirect("/edit/reports");
    }
    // An ad hoc dashboard grantee (a `dash:` Reporting scope) with nothing
    // else: land on the first dashboard they hold whose flag is on.
    const granted = await registryDashboards(editCwid);
    const dashboard = DASHBOARDS.find(
      (d) => isDashboardFlagOn(d) && !UNGRANTABLE_DASHBOARDS.has(d) && granted.has(d),
    );
    if (dashboard) {
      redirect(DASHBOARD_HREF[dashboard]);
    }
    notFound();
  }

  // #536 — a hidden identity class (doctoral student / alumnus) has no public
  // profile, so its self-edit surface is reachable only by a superuser. This
  // mirrors the sibling `/edit/scholar/[cwid]` guard. A genuine non-superuser
  // scholar whose role is not publicly displayed 404s; the real signed-in
  // superuser is allowed through even while impersonating via `getEffectiveCwid`
  // (the `View as` overlay points `editCwid` at the hidden target T, so the live
  // verdict is keyed on `session.cwid` — the actual human — not `editCwid`).
  if (
    !isPubliclyDisplayed(ctx.scholar.roleCategory) &&
    !(await isSuperuser(session.cwid))
  ) {
    notFound();
  }

  const { attr } = (await searchParams) ?? {};

  // The "Profile URL" request card (#497 PR-3) is flag-gated. When on, seed it
  // with the scholar's latest request so the card opens in the right state
  // (Pending / Rejected / Just-approved) without a client round-trip. Sync (env)
  // so it's read before the parallel fan-out below, which it gates.
  const slugRequestEnabled = isSlugRequestEnabled();
  // GrantRecs Phase 3 (`SELF_EDIT_GRANT_RECS`) — gates the "Grants for me" rail
  // item + panel. Sync env read, like `slugRequestEnabled`.
  const grantRecsEnabled = isGrantRecsEnabled();
  // #1609 — Save / Not relevant on "Grants for me": genuine self only on this
  // surface (never under a "View as" overlay), the mentee-suggestion actor rule
  // that `/api/edit/grant-recs/feedback` re-enforces.
  const grantRecsFeedbackEnabled = grantRecsEnabled && genuineSelf;
  // #917 v5 (`EDIT_BIOSKETCH_GENERATE`) — gates the "NIH biosketch" Services rail
  // item + panel. Sync env read, mirroring grantRecsEnabled.
  const biosketchEnabled = isBiosketchGenerateEnabled();
  // `EDIT_CV_EXPORT` — gates the "CV (WCM format)" Tools rail item + panel. Sync
  // env read, mirroring biosketchEnabled.
  const cvEnabled = isCvEnabled();
  // `SELF_EDIT_RAIL_RESTRUCTURE` — switches the self rail to the restructured
  // layout (floating Home, content-only "Yours to edit", "From WCM records" with
  // Identity/Records sub-headers, "Tools", "Settings"). Presentational only.
  const railRestructureEnabled = isRailRestructureEnabled();

  // Canonicalize a present-but-invalid `?attr` (T1.13): redirect to the bare
  // `/edit` rather than silently rendering the default panel behind a stale URL.
  // Absent/valid `attr` falls through; the redirect target carries no `?attr`,
  // so the re-load sees `attr === undefined` and never loops.
  const validAttrs: readonly string[] = visibleAttrKeys(
    "self",
    slugRequestEnabled,
    // The COI-gap attr is valid when there is High-active work OR settled history
    // to revisit (Reviewed) — mirroring the rail-gating rule in EditPage. A
    // Medium-only group does not surface the item, so it is excluded here too.
    ctx.unmatchedPubmedCoi.length > 0 || ctx.unmatchedPubmedCoiReviewed.length > 0,
    ctx.highlights !== null,
    grantRecsEnabled,
    biosketchEnabled,
    cvEnabled,
    // RePORTER "Is this you?" is valid when there are pending matches OR confirmed
    // history to revoke — mirroring the rail-gating rule in EditPage.
    ctx.reporterProfileCandidates.length > 0 || ctx.reporterProfileConfirmed.length > 0,
    // Available technologies is valid only when the scholar has ≥1 CTL invention
    // (the loader gates the array on AVAILABLE_TECHNOLOGIES_SECTION).
    ctx.technologies.length > 0,
    // News mentions is valid only when the scholar has ≥1 published mention (the
    // loader gates the array on NEWS_MENTIONS_SECTION).
    ctx.news.length > 0,
    // Datasets is valid only when the scholar has ≥1 deposit (the loader gates
    // the array on DATA_SHARING_SECTION).
    ctx.datasets.length > 0,
    // #2634 — "Mentees › From your publications" is valid when the loader
    // returned any row (active or dismissed), mirroring the rail rule.
    ctx.menteeSuggestions.length + ctx.frtMentees.length > 0,
    // Identifiers & Profiles is valid when EITHER of its cards is on: the ORCID
    // flag (tab, write, suggestion share one kill switch) or #2699 profile links.
    isOrcidSuggestionEnabled(),
    isProfileLinksEnabled(),
    // Media highlights is valid only when the scholar has ≥1 approved clip (the
    // loader gates the array on MEDIA_HIGHLIGHTS_SECTION). Last positional arg.
    ctx.mediaHighlights.length > 0,
    // EDIT_BIBLIOMETRICS — the "Bibliometrics" Tools item. Last positional arg.
    isBibliometricsEnabled(),
  );
  if (attr !== undefined && !validAttrs.includes(attr)) {
    redirect("/edit");
  }

  // #845 — these reads are all keyed solely on `editCwid` (and the sync
  // `slugRequestEnabled` env flag); none depends on the others or on `ctx`. The
  // page is `force-dynamic`, so every `?attr=` tab click re-runs the whole
  // server render — fan them out concurrently so the tab switch waits on one
  // round-trip latency, not the sum. Comments stay on each read below.
  const [
    // A superuser editing their own profile gets a cross-link to the admin
    // Profiles roster in the editor sub-nav. Fail-closed (no link) on any
    // directory hiccup, like every other superuser gate. Reads the EFFECTIVE
    // identity so the admin link hides while down-scoped to a plain scholar (#637).
    canBrowseProfiles,
    // The "Profile URL" request card (#497 PR-3) is flag-gated. When on, seed it
    // with the scholar's latest request so the card opens in the right state.
    latestSlugRequest,
    // Org units this scholar may also curate (#753). One indexed `unit_admin`
    // lookup keyed by cwid; empty for the vast majority, so the Home-panel section
    // self-hides. Flattened (departments → divisions → centers) for the summary.
    units,
    // #779 — the scholar manages their own proxy editors. Keyed on the EFFECTIVE
    // editing identity (their own profile); the grant/revoke route blocks while
    // impersonating, so the panel actions are inert under a "View as" overlay.
    proxyEditorRows,
    // Amendment 4 P3 — the read-only "Org-unit administrators" group: who can edit
    // this scholar's profile because they administer a unit the scholar belongs to.
    // Keyed on the effective editing identity (their own profile); a display
    // listing only — never an authorization decision.
    unitAdminEditorRows,
    // Whether the EFFECTIVE viewer is a comms_steward — gates the "Method Families"
    // tab in the unified console nav below. Effective (mirrors `canBrowseProfiles`)
    // so the tab hides while down-scoped under "View as". Flag-gated short-circuit
    // (no LDAP when `COMMS_STEWARD_ENABLED` is off), fail-closed.
    commsSteward,
    // #1762 — whether the EFFECTIVE viewer is an honors_curator, gating the
    // "Honors" tab below. Effective for the same reason as `commsSteward`: the tab
    // must hide while down-scoped under "View as". Flag-gated short-circuit (no
    // LDAP when `HONORS_CURATOR_ENABLED` is off), fail-closed.
    honorsCurator,
    // Gap 1b — whether the EFFECTIVE viewer is a pure `development`-role member,
    // gating the "Funding matcher"/"Matcha" tabs below (their only console entry
    // points from this self-edit landing page). Fail-closed like the others.
    developer,
    // The observer / content-editor synthetic steward READ views: the console
    // strip here must match every other console page (I1), which reads them
    // through `getEffectiveEditSession`. Effective for the same reason as above.
    observer,
    contentEditor,
    // The EFFECTIVE viewer's Cores director verdict (Owner of every core):
    // drives the Cores tab and the unit counts the console strip reads.
    coreDirector,
    // External Affairs Communications: the Matcha tab while MATCHA_PURPOSES is on.
    communications,
  ] = await Promise.all([
    isSuperuser(editCwid).catch(() => false),
    slugRequestEnabled ? loadLatestSlugRequest(editCwid, db.read) : Promise.resolve(null),
    isCoreDirector(editCwid).then((cd) =>
      loadManageableUnits(editCwid, db.read, { allCores: cd }),
    ),
    db.read.scholarProxy.findMany({
      where: { scholarCwid: editCwid },
      select: { proxyCwid: true, grantedBy: true, createdAt: true },
      orderBy: { createdAt: "asc" },
    }),
    listUnitAdminEditorsForScholar(editCwid, db.read as unknown as UnitAdminEditorsLookup),
    isCommsSteward(editCwid).catch(() => false),
    isHonorsCurator(editCwid).catch(() => false),
    isDeveloper(editCwid).catch(() => false),
    isObserver(editCwid).catch(() => false),
    isContentEditor(editCwid).catch(() => false),
    isCoreDirector(editCwid),
    isCommunications(editCwid),
  ]);

  const manageableUnits = [
    ...units.departments,
    ...units.divisions,
    ...units.centers,
    ...units.institutions,
  ];
  const proxyEditors = proxyEditorRows.map((r) => ({
    proxyCwid: r.proxyCwid,
    grantedBy: r.grantedBy,
    grantedAt: r.createdAt,
  }));
  const unitAdminEditors = unitAdminEditorRows.map((u) => ({
    adminCwid: u.adminCwid,
    conferringUnitKind: u.conferringUnitKind,
    conferringUnitName: u.conferringUnitName,
  }));

  // Unified console nav (role-aware-navigation-entry-points-spec.md): a superuser
  // or comms_steward sees the full role-gated `AdminSubnav` on this self-edit
  // surface (active="self"), so every admin option is reachable from here rather
  // than only after drilling into the roster. A plain scholar gets `undefined` and
  // EditShell falls back to the minimal "My Profile" strip.
  //
  // `loadConsoleTabs` migration (docs/edit-console-ia-spec.md Part B §2,
  // 2026-08-14-edit-console-ia-handoff.md decision 3) — this page used to
  // hand-compute `showConsoleNav` and every individual AdminSubnav tab prop
  // from `canBrowseProfiles`/`commsSteward`/`hasUnitGrants` in three different
  // OR combinations, one of which (`showConsoleNav`) forgot `honorsCurator`
  // entirely (Gap 1) and none of which read `isDeveloper` at all (Gap 1b). One
  // `loadConsoleTabs` call now derives the full, correct tab set from an
  // `EditSession` shaped from the EFFECTIVE roles already resolved above — no
  // separate gate left to forget a role in, and `matcha`/`grantMatcha` are
  // ordinary predicates like every other tab, reachable from this landing page
  // like anywhere else.
  const hasUnitGrants = manageableUnits.length > 0;
  // Same composition as `getEffectiveEditSession`: content editor, then observer.
  const effectiveSession: EditSession = withObserverView(
    withContentEditorView(
      {
        cwid: editCwid,
        isSuperuser: canBrowseProfiles,
        isCommsSteward: commsSteward,
        isHonorsCurator: honorsCurator,
        isDeveloper: developer,
        isCommunications: communications,
        isCoreDirector: coreDirector,
      },
      contentEditor,
    ),
    observer,
  );
  const tabs = await loadConsoleTabs(effectiveSession, db.read);
  // Nothing to render if every predicate is false — the same "no strip at all"
  // fallback the old `showConsoleNav` gate gave a plain scholar, now derived
  // rather than hand-maintained.
  const showConsoleNav = Object.values(tabs).some(Boolean);
  const pendingSlugRequests =
    canBrowseProfiles && slugRequestEnabled ? await countPendingSlugRequests(db.read) : null;
  // #1762 — drives the "Honors" tab + its pending badge. `null` hides the tab:
  // flag off, or this viewer is neither superuser nor honors_curator.
  const pendingHonors = tabs.honors ? await countPendingHonors(db.read) : null;
  // The Titles queue pill, the same memoized fail-soft count `ConsoleShell`
  // reads (null = no pill; the tab itself rides `tabs.titles`).
  const pendingTitles = tabs.titles ? await countTitlesNeedingReview(db.read) : null;
  // News / Media highlights pills, as `ConsoleShell` reads them.
  const [pendingNews, pendingClips] = await Promise.all([
    tabs.news && isNewsQueueEnabled() ? countPendingNews(db.read, "newsroom") : null,
    tabs.news && isMediaHighlightsQueueEnabled() ? countPendingNews(db.read, "clips") : null,
  ]);

  return (
    <EditPage
      ctx={ctx}
      mode="self"
      attr={attr}
      slugRequestEnabled={slugRequestEnabled}
      latestSlugRequest={latestSlugRequest}
      canBrowseProfiles={canBrowseProfiles}
      consoleNav={
        showConsoleNav ? (
          <AdminSubnav
            active="self"
            homeTabs={roleHomeTabs(effectiveSession)}
            superuserSurfaces={canBrowseProfiles}
            profilesTab={tabs.profiles}
            unitsTab={tabs.units || hasUnitGrants}
            pendingSlugRequests={pendingSlugRequests}
            pendingHonors={pendingHonors}
            titlesTab={tabs.titles}
            pendingTitles={pendingTitles}
            administratorsTab={tabs.administrators ? 0 : null}
            methodsTab={tabs.methods ? 0 : null}
            roleVocabularyTab={tabs.roleVocabulary ? 0 : null}
            dataSharingTab={tabs.dataSharing ? 0 : null}
            researchSecurityTab={tabs.researchSecurity}
            reportsTab={tabs.reports}
            newsTab={tabs.news}
            pendingNews={pendingNews}
            pendingClips={pendingClips}
            usageTab={tabs.usage}
            orcidCoverageTab={tabs.orcidCoverage}
            orcidQueueTab={tabs.orcidQueue}
            coiTab={tabs.coi}
            activityTab={tabs.activity}
            etlStatusTab={tabs.etlStatus}
            coresTab={tabs.cores}
            slugsTab={tabs.slugs}
            viewerCanUseMatcha={developer || effectiveSession.isObserver === true}
            matchaTab={tabs.matcha}
          />
        ) : undefined
      }
      manageableUnits={manageableUnits}
      proxyEditors={proxyEditors}
      unitAdminEditors={unitAdminEditors}
      reciterPendingEnabled={reciterPendingEnabled}
      orcidTabEnabled={isOrcidSuggestionEnabled()}
      profileLinksEnabled={isProfileLinksEnabled()}
      orcidConnectEnabled={isOrcidConnectEnabled()}
      grantRecsEnabled={grantRecsEnabled}
      grantRecsFeedbackEnabled={grantRecsFeedbackEnabled}
      biosketchEnabled={biosketchEnabled}
      cvEnabled={cvEnabled}
      bibliometricsEnabled={isBibliometricsEnabled()}
      railRestructureEnabled={railRestructureEnabled}
    />
  );
}
