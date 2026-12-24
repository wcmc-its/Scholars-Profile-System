import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { notFound } from "next/navigation";
import { SidebarCard } from "@/components/profile/sidebar-card";
import { trainingYearRange } from "@/lib/training-years";
import { ProfileSectionNav } from "@/components/profile/profile-section-nav";
import { ContactEmailReveal } from "@/components/profile/contact-email-reveal";
import { HeadshotAvatar } from "@/components/scholar/headshot-avatar";
import { DisclosureInfoTooltip } from "@/components/scholar/disclosure-info-tooltip";
import { MentoringInfoTooltip } from "@/components/scholar/mentoring-info-tooltip";
import { TechnologiesInfoButton } from "@/components/scholar/technologies-info-button";
import { OrcidIdIcon } from "@/components/scholar/orcid-id-icon";
import { ClinicalTrialsInfoTooltip } from "@/components/scholar/clinical-trials-info-tooltip";
import { DisclosureGroupInfoTooltip } from "@/components/scholar/disclosure-group-info-tooltip";
import { MentoringSection } from "@/components/scholar/mentoring-section";
import { getMenteesForMentor } from "@/lib/api/mentoring";
import { formatMentoringDistribution } from "@/lib/mentoring-labels";
import { groupCoiDisclosures } from "@/lib/coi-groups";
import { filterHiddenMentees, hiddenMenteeCwids } from "@/lib/mentee-suppression";
import { db } from "@/lib/db";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { ScrollFade } from "@/components/ui/scroll-fade";
import { EditMyProfileButton } from "@/components/scholar/edit-my-profile-button";
import { Suspense } from "react";
import { GrantsSection } from "@/components/profile/grants-section";
import { countGrantProjects } from "@/lib/grants/project-count";
import { ClinicalTrialsSection } from "@/components/profile/clinical-trials-section";
import { DatasetsSection } from "@/components/profile/datasets-section";
import { TechnologiesSection } from "@/components/profile/technologies-section";
import { NewsSection } from "@/components/profile/news-section";
import { SectionInfoButton } from "@/components/shared/section-info-button";
import { ProfilePubsCluster } from "@/components/profile/profile-pubs-cluster";
import { PublicationRow } from "@/components/profile/publication-row";
import { PublicationsSectionFromWire } from "@/components/profile/publications-section";
import {
  buildProfileJsonLd,
  getScholarFullProfileBySlug,
  isSparseProfile,
  sortHonors,
  type HonorEntry,
  type ProfilePayload,
  type ProfilePublication,
} from "@/lib/api/profile";
import { toClientPublicationWire } from "@/lib/profile/client-publication";
import { serializeJsonLd } from "@/lib/seo/jsonld";
import {
  groupProfileAppointments,
  type ProfileAppointmentEntry,
} from "@/lib/profile/profile-appointments";
import { isPubliclyDisplayed } from "@/lib/eligibility";
import {
  isMethodPagesEnabled,
  isMethodsLensFamilyFilterOn,
  isMethodsLensSensitiveGateOn,
} from "@/lib/profile/methods-lens-flags";
import { isProfileFacetRedesignEnabled } from "@/lib/profile/facet-redesign-flag";
import { nihReporterPiUrl } from "@/lib/nih-reporter";
import { profilePath } from "@/lib/profile-url";
import { visibleInstitutionName } from "@/lib/institutions";
import {
  isProfileLinksEnabled,
  PROFILE_LINK_PLATFORM_KEYS,
  PROFILE_LINK_PLATFORMS,
} from "@/lib/edit/profile-links";
import { OVERVIEW_HTML_CLASS } from "@/lib/utils";

/**
 * Shared profile render body (#671). Rendered by both the canonical route and
 * the legacy/redirecting route. Slug resolution, redirects, and the route-level
 * `dynamic = "force-dynamic"` export live in the route files; this component
 * assumes `slug` is the current canonical slug and still 404s as a
 * belt-and-suspenders guard when the profile is missing or non-public.
 *
 * Issue #201 / #640 — the mentee sort is handled entirely client-side in
 * MentoringSection; nothing here reads searchParams.
 */
export async function ProfileView({ slug }: { slug: string }) {
  // email-visibility-spec § Cache-safety — this page is CloudFront PATH-cached,
  // so the loader bakes only the viewer-independent (public) email. An
  // `institution` email is revealed to internal viewers out-of-band by the
  // <ContactEmailReveal> island below (uncacheable /api/profile/[cwid]/contact-
  // email), never baked into the shared cache.
  // Call with just `slug` (the loader defaults `now` to a fresh Date inside its
  // body) so this render and generateMetadata's identical-arg call share one
  // React `cache()` entry per request instead of computing the payload twice.
  const profile = await getScholarFullProfileBySlug(slug);
  if (!profile) notFound();

  // #2699 — the Contact card's identity links: ORCID first, then the
  // faculty-entered external profiles in platform order. The whole list rides
  // SELF_EDIT_PROFILE_LINKS (the loader already returns `{}` for the links when
  // off; the ORCID row is gated here so the public render is dark as one).
  const externalProfiles: Array<{ label: string; url: string; orcid?: boolean }> = [
    ...(isProfileLinksEnabled() && profile.orcid && profile.orcidShown
      ? [{ label: "ORCID", url: `https://orcid.org/${profile.orcid}`, orcid: true }]
      : []),
    ...PROFILE_LINK_PLATFORM_KEYS.flatMap((k) => {
      const url = profile.profileLinks?.[k];
      return url ? [{ label: PROFILE_LINK_PLATFORMS[k].label, url }] : [];
    }),
  ];

  // #536 — hidden identity classes (doctoral students) have no public profile
  // page. The route 404s rather than rendering a thin profile or leaving a
  // Google-indexable orphan; superusers manage these scholars via /edit instead.
  if (!isPubliclyDisplayed(profile.roleCategory)) notFound();

  // #356 / #640 — the owner-only "Edit my profile" affordance is rendered by a
  // client island (<EditMyProfileButton>) that probes /api/auth/session. Doing
  // the owner check server-side here both 500'd this statically-generated route
  // (cookies() → DYNAMIC_SERVER_USAGE) and was wrong on CloudFront-cached pages
  // (the edge strips the cookie). Keeping it client-side preserves ISR. #955 —
  // the same island also renders a superuser "Edit profile" deep-link to
  // /edit/scholar/<cwid> off the probe's canImpersonate flag, so the cwid is
  // threaded through alongside the slug.

  // ANALYTICS-01 (D-01): structured page-view log on each ISR render / cache miss.
  console.log(
    JSON.stringify({
      event: "profile_view",
      cwid: profile.cwid,
      slug: profile.slug,
      ts: new Date().toISOString(),
    }),
  );

  const jsonLd = buildProfileJsonLd(profile);

  // section-visibility-spec — per-scholar whole-section hides. The six
  // payload-carried sections (education / funding / centers / postdoc mentor /
  // clinical trials / methods) are already emptied in the loader, so their
  // existing `length > 0` guards below no-op automatically. Two need a render-
  // body gate: `hideMentoring` (the mentee list is fetched here, not in the
  // payload) and `hideMethods` (also disable the sensitive-family reveal so an
  // internal viewer can't re-surface the hidden lens). `?? []` guards a
  // loosely-typed / older cached payload that predates this field.
  const hiddenSectionSet = new Set(profile.hiddenSections ?? []);

  const sparse = isSparseProfile(profile);
  const activeAppointments = profile.appointments.filter((a) => a.isActive);
  // #1568 — self-asserted appointments render ONLY here, on the owner's own
  // profile (no aggregate/third-party serializer reads them). Split into the two
  // headings; hidden rows (`showOnProfile === false`) are dropped by the helper.
  const selfAppointments = groupProfileAppointments(profile.profileAppointments ?? []);

  // #1760 — honors & distinctions, one flat list ordered year DESC. The category
  // is not rendered; see `sortHonors`. No visibility filter here BY DESIGN: the
  // loader query already dropped every row that isn't `published` +
  // `showOnProfile`, so an unpublished honor is not something this component
  // could render even by mistake. `?? []` guards a cached payload that predates
  // the field, matching `profileAppointments` above.
  const honors = sortHonors(profile.honors ?? []);
  const honorCount = honors.length;
  // #2238/#2239 — Funding header = funding projects, the same shared count the
  // people-index `grantCount` uses, so card and profile agree.
  const fundingProjectCount = countGrantProjects(profile.grants);

  // v2b — Mentoring section. Fetches AOC mentees from reciterdb. Returns []
  // for scholars with no recorded mentor relationships, in which case the
  // section is omitted entirely by the component. Sort follows the URL
  // choice (issue #201 Slice B2); the data layer ordering is the final
  // word — the component does no global re-sort, only within-bucket
  // re-sort at the grouped tier when `menteeSort === "copubs"` (URL
  // can't request class-year at that tier because no selector renders).
  // #843 — `copubSourceAvailable` is false when the live ReciterDB co-pub
  // query threw; in that case every mentee's `copublicationCount` is a
  // fallback zero, NOT a real count, so we suppress the co-pub affordances
  // (rollup link + per-chip badges) and show a muted "temporarily unavailable"
  // note instead of presenting an outage as "no co-publications".
  // section-visibility — when Mentoring is hidden, skip the live ReciterDB
  // mentee fetch entirely (the data never even loads, let alone ships).
  const emptyMentoring: Awaited<ReturnType<typeof getMenteesForMentor>> = {
    mentees: [],
    copubSourceAvailable: true,
  };
  const { mentees: menteesAll, copubSourceAvailable } = hiddenSectionSet.has("hideMentoring")
    ? emptyMentoring
    : await getMenteesForMentor(profile.cwid, { sort: "copubs", strict: true });

  // #160 follow-up — a mentor may HIDE a mentee from their public profile. The
  // suppression layer is the SOR for that choice (ADR-005 immediacy: per-
  // request, never cached), keyed `entityType="mentee"`, `entityId` prefixed
  // `"{cwid}:"`. Drop hidden mentees BEFORE computing the count / distribution
  // so the header reflects only what's shown. `mentoring.ts` stays reporting-
  // only / pure; the suppression read lives here, where db access already is.
  // Skip the suppression read entirely when the scholar mentors no one (the
  // common case): no point querying for an empty filter, and it keeps a
  // no-mentee render from ever touching the pool (e.g. CI / a degraded DB).
  const menteeSuppressions =
    menteesAll.length > 0
      ? await db.read.suppression.findMany({
          where: {
            entityType: "mentee",
            entityId: { startsWith: `${profile.cwid}:` },
            contributorCwid: null,
            revokedAt: null,
          },
          select: { entityId: true },
        })
      : [];
  const mentees = filterHiddenMentees(
    menteesAll,
    hiddenMenteeCwids(profile.cwid, menteeSuppressions),
  );

  // The rail carries one scalar per section, so the year range, the active-grant
  // count and the active-trial count are all gone from here — each was already
  // stated by its own section body (year groups; an "Active" grants heading;
  // an "Active" trials group). Nothing was lost, only de-duplicated.

  // #2213 — one compact wire object (client-read fields only, repeated strings
  // and author identities interned), passed to both client components below so
  // the RSC payload serializes it once (the fallback and the cluster share the
  // reference). Each hydrates it back into row objects.
  const publicationsWire = toClientPublicationWire(profile.publications);

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: serializeJsonLd(jsonLd) }}
      />
      <main className="mx-auto grid max-w-[1100px] grid-cols-1 gap-10 px-6 py-10 md:grid-cols-[280px_1fr] md:py-12">
        {/* ============== Sidebar ============== */}
        <aside className="md:sticky md:top-[calc(var(--header-h,60px)+24px)] md:self-start">
          <ScrollFade viewportClassName="md:max-h-[calc(100vh-var(--header-h,60px)-32px)] md:overflow-y-auto">
            <div className="mb-5 text-center">
              <div className="mb-3 flex justify-center">
                <HeadshotAvatar
                  size="lg"
                  cwid={profile.cwid}
                  preferredName={profile.preferredName}
                  identityImageEndpoint={profile.identityImageEndpoint}
                  alt={profile.publishedName}
                />
              </div>
              <h1 className="page-title text-[36px] leading-[1.05] tracking-tight">
                {profile.publishedName}
              </h1>
              {profile.primaryTitle ? (
                <div className="mt-1 text-sm text-zinc-700 dark:text-zinc-300">
                  {profile.primaryTitle}
                </div>
              ) : null}
              {/* #1266 — leadership roles (Chair / Chief / Center Director /
                  Program Leader) beneath the academic rank; empty for scholars
                  who hold none. `?? []` guards loosely-typed / older cached
                  payloads that predate this field. */}
              {(profile.leadershipTitles ?? []).map((t) => (
                <div key={t} className="mt-0.5 text-sm text-zinc-700 dark:text-zinc-300">
                  {t}
                </div>
              ))}
              {profile.primaryDepartment ? (
                <div className="text-muted-foreground mt-2 text-sm">
                  {/* Issue #167 — render "<Division> (<Department>)" when the
                      scholar has a division; otherwise dept-only.
                      #684 — link the department label to its page when a
                      Department slug joins, building the on-site
                      profile↔department link graph. Subtle (color inherited,
                      hover-underline) per the division-page convention. */}
                  {(() => {
                    // Prefer the curated official department name (e.g. "Samuel
                    // J. Wood Library") over the raw ED `primaryDepartment`
                    // string; falls back when no curated name is set.
                    const deptName =
                      profile.departmentOfficialName ?? profile.primaryDepartment;
                    const deptLabel = profile.departmentSlug ? (
                      <Link
                        href={`/departments/${profile.departmentSlug}`}
                        className="hover:underline"
                      >
                        {deptName}
                      </Link>
                    ) : (
                      deptName
                    );
                    return profile.division ? (
                      <>
                        {profile.division} ({deptLabel})
                      </>
                    ) : (
                      deptLabel
                    );
                  })()}
                </div>
              ) : null}
              {/* Primary institution, non-WCMC only (absence-as-default, same
                  policy as #242): an HSS / MSKCC / HMC scholar gets one line
                  under the department; a WCM scholar renders exactly as before. */}
              {(() => {
                const inst = visibleInstitutionName(profile.primaryOrgCode);
                return inst ? (
                  <div className="text-muted-foreground mt-0.5 text-sm">{inst}</div>
                ) : null;
              })()}
              <EditMyProfileButton profileSlug={profile.slug} profileCwid={profile.cwid} />
            </div>

            {profile.email || profile.hasClinicalProfile || externalProfiles.length > 0 ? (
              <SidebarCard title="Contact & profiles">
                <ul className="flex flex-col gap-2">
                  {profile.email ? (
                    <li>
                      <a
                        href={`mailto:${profile.email}`}
                        className="text-[var(--color-accent-slate)] underline-offset-4 hover:underline"
                      >
                        {profile.email}
                      </a>
                    </li>
                  ) : null}
                  {/* email-visibility-spec § Cache-safety — an institution email
                      is revealed to internal viewers out-of-band (no cache leak). */}
                  {profile.contactEmailRevealable ? (
                    <ContactEmailReveal cwid={profile.cwid} mode="li" />
                  ) : null}
                  {profile.hasClinicalProfile ? (
                    <li>
                      <a
                        // Issue #165 — prefer the exact ED-sourced URL when
                        // present; fall back to a surname search so scholars
                        // whose ED record is missing labeledURI;pops still
                        // get a working link.
                        href={
                          profile.clinicalProfileUrl ??
                          `https://weillcornell.org/doctors-directory?searchVal=${encodeURIComponent(
                            profile.preferredName.split(/\s+/).pop() || profile.preferredName,
                          )}`
                        }
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-[var(--color-accent-slate)] underline-offset-4 hover:underline"
                      >
                        Clinical profile ↗
                      </a>
                    </li>
                  ) : null}
                  {/* #2699 — ORCID (was JSON-LD-only) and the faculty-entered
                      external profiles. `rel="me"` is the identity-link rel. */}
                  {externalProfiles.map((p) =>
                    p.orcid ? (
                      // ADR-016 D3: only an authenticated iD the scholar opted in to
                      // show (`orcidShown`), so always the green iD icon.
                      <li key={p.label} data-testid="profile-orcid">
                        <a
                          href={p.url}
                          target="_blank"
                          rel="me noopener noreferrer"
                          className="inline-flex items-center gap-1.5 text-[var(--color-accent-slate)] underline-offset-4 hover:underline"
                        >
                          <OrcidIdIcon />
                          {p.label} →
                        </a>
                      </li>
                    ) : (
                      <li key={p.label}>
                        <a
                          href={p.url}
                          target="_blank"
                          rel="me noopener noreferrer"
                          className="text-[var(--color-accent-slate)] underline-offset-4 hover:underline"
                        >
                          {p.label} →
                        </a>
                      </li>
                    ),
                  )}
                </ul>
              </SidebarCard>
            ) : profile.contactEmailRevealable ? (
              // No server-baked contact content, but an institution email may be
              // revealable — the island renders its own Contact card iff it
              // resolves an email, so external viewers never see an empty card.
              <ContactEmailReveal cwid={profile.cwid} mode="card" />
            ) : null}

            {profile.postdoctoralMentor ? (
              <SidebarCard title="Postdoctoral Mentor">
                {(() => {
                  const mentor = profile.postdoctoralMentor;
                  // #536 — render the mentor card as a non-link when the mentor
                  // is a hidden identity class (the linked profile would 404).
                  const mentorLinkable = isPubliclyDisplayed(mentor.roleCategory);
                  const baseCls =
                    "flex items-center gap-3 rounded-md bg-zinc-50 px-3 py-2.5 dark:bg-zinc-900/40";
                  const inner = (
                    <>
                      <HeadshotAvatar
                        size="sm"
                        cwid={mentor.cwid}
                        preferredName={mentor.publishedName}
                        identityImageEndpoint={mentor.identityImageEndpoint}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-semibold">
                          {mentor.publishedName}
                        </div>
                        {mentor.primaryTitle ? (
                          <div className="truncate text-xs text-muted-foreground">
                            {mentor.primaryTitle}
                          </div>
                        ) : null}
                      </div>
                    </>
                  );
                  return mentorLinkable ? (
                    <a
                      href={profilePath(mentor.slug)}
                      className={`${baseCls} hover:bg-zinc-100 dark:hover:bg-zinc-900/60`}
                    >
                      {inner}
                    </a>
                  ) : (
                    <div className={baseCls}>{inner}</div>
                  );
                })()}
              </SidebarCard>
            ) : null}

            {activeAppointments.length > 0 ? (
              <SidebarCard title="Appointments">
                <ul className="flex flex-col gap-3">
                  {activeAppointments.map((a, i) => (
                    <li key={i} className="leading-snug">
                      <div className="font-semibold">
                        {a.title}
                        {a.isPrimary ? (
                          <Badge variant="secondary" className="ml-2 align-middle">Primary</Badge>
                        ) : null}
                      </div>
                      {/* #2225 — 32.6% of active appointments carry no
                          start_date in ED. Those rows render organization
                          only: the range (and its "·" separator) is
                          SUPPRESSED, never replaced by a placeholder, so a
                          card can legitimately mix dated and undated rows.
                          Every other appointment renderer suppresses the same
                          way (Past Appointments below,
                          components/edit/positions-card.tsx,
                          components/edit/profile-appointments-card.tsx) —
                          keep them in step. */}
                      <div className="text-muted-foreground mt-0.5 text-xs">
                        {a.organization}
                        {a.startDate ? ` · ${a.startDate.slice(0, 4)}–` : ""}
                      </div>
                    </li>
                  ))}
                </ul>
              </SidebarCard>
            ) : null}

            {/* #1323 — Past Appointments: historical (`ED-HISTORICAL`) roles,
                shown unless a curator hid one (see Appointment.showOnProfile).
                `?? []` tolerates a stale CloudFront/ISR payload built before
                this field existed during a rolling deploy. Capped at
                PAST_APPOINTMENTS_CAP with the rest behind a zero-JS "Show
                All" — long-tenured faculty can otherwise crowd this narrow
                sidebar. */}
            {(profile.pastAppointments ?? []).length > 0 ? (() => {
              const PAST_APPOINTMENTS_CAP = 3;
              const past = profile.pastAppointments ?? [];
              const head = past.slice(0, PAST_APPOINTMENTS_CAP);
              const rest = past.slice(PAST_APPOINTMENTS_CAP);
              const row = (a: (typeof past)[number], i: number) => {
                const startYear = a.startDate ? a.startDate.slice(0, 4) : null;
                const endYear = a.endDate ? a.endDate.slice(0, 4) : null;
                const yearRange =
                  startYear && endYear
                    ? `${startYear}–${endYear}`
                    : startYear
                      ? `${startYear}–`
                      : endYear
                        ? `–${endYear}`
                        : "";
                return (
                  <li key={i} className="leading-snug">
                    <div className="font-semibold">{a.title}</div>
                    <div className="text-muted-foreground mt-0.5 text-xs">
                      {a.organization}
                      {yearRange ? ` · ${yearRange}` : ""}
                    </div>
                  </li>
                );
              };
              return (
                <SidebarCard title="Past Appointments">
                  <ul className="flex flex-col gap-3">{head.map(row)}</ul>
                  {rest.length > 0 ? (
                    <details className="group mt-3">
                      <summary className="text-muted-foreground hover:text-foreground flex cursor-pointer list-none items-center gap-1 text-xs select-none [&::-webkit-details-marker]:hidden">
                        <ChevronRight
                          className="size-3.5 shrink-0 transition-transform group-open:rotate-90"
                          aria-hidden="true"
                        />
                        <span className="group-open:hidden">Show all {head.length + rest.length}</span>
                        <span className="hidden group-open:inline">Show fewer</span>
                      </summary>
                      <ul className="mt-3 flex flex-col gap-3">
                        {rest.map((a, i) => row(a, i + head.length))}
                      </ul>
                    </details>
                  ) : null}
                </SidebarCard>
              );
            })() : null}

            {/* #1568 — self-asserted roles/leadership the ED feed doesn't carry
                (WCM_LEADERSHIP). Owner-entered on /edit, profile-only. */}
            {selfAppointments.leadership.length > 0 ? (
              <SidebarCard title="Roles & Leadership">
                <SelfAppointmentList entries={selfAppointments.leadership} />
              </SidebarCard>
            ) : null}

            {/* #1568 — self-asserted appointments at other institutions
                (EXTERNAL), prior or current — dates say which. */}
            {selfAppointments.external.length > 0 ? (
              <SidebarCard title="Previous / Other Appointments">
                <SelfAppointmentList entries={selfAppointments.external} />
              </SidebarCard>
            ) : null}

            {/* #1103 — Centers card: the scholar's ACTIVE center memberships
                (reverse of the center roster). Omitted entirely when there are
                none (flag off ⇒ payload carries []). Each entry links to
                /centers/<slug>; program label / Research|Clinical chip render
                only when the membership row carries them (legacy rows are all
                null and render name-only). */}
            {profile.centers.length > 0 ? (
              <SidebarCard title="Centers">
                <ul className="flex flex-col gap-3">
                  {profile.centers.map((c) => (
                    <li key={c.code} className="leading-snug">
                      <div className="font-semibold">
                        <Link
                          href={`/centers/${c.slug}`}
                          className="hover:underline"
                        >
                          {c.name}
                        </Link>
                        {c.membershipType ? (
                          <Badge
                            variant="secondary"
                            className="ml-2 align-middle capitalize"
                          >
                            {c.membershipType}
                          </Badge>
                        ) : null}
                      </div>
                      {c.programLabel ? (
                        <div className="text-muted-foreground mt-0.5 text-xs">
                          {c.programLabel}
                        </div>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </SidebarCard>
            ) : null}

            {profile.educations.length > 0 || profile.trainings.length > 0 ? (
              <SidebarCard title="Education">
                {profile.educations.length > 0 ? (
                  <ul className="flex flex-col gap-3">
                    {profile.educations.map((e, i) => (
                      <li key={i} className="leading-snug">
                        <div className="font-semibold">
                          {e.degree}
                          {e.field ? `, ${e.field}` : ""}
                        </div>
                        <div className="text-muted-foreground mt-0.5 text-xs">
                          {e.institution}
                          {e.year ? `, ${e.year}` : ""}
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : null}
                {profile.trainings.length > 0 ? (
                  <>
                    <h3
                      className={`text-muted-foreground mb-2 text-xs font-semibold uppercase tracking-wider${profile.educations.length > 0 ? " mt-4" : ""}`}
                    >
                      Postgraduate training
                    </h3>
                    <ul className="flex flex-col gap-3">
                      {profile.trainings.map((t, i) => (
                        <li key={i} className="leading-snug">
                          <div className="font-semibold">
                            {t.type}
                            {t.specialty ? `, ${t.specialty}` : ""}
                          </div>
                          <div className="text-muted-foreground mt-0.5 text-xs">
                            {t.institution}
                            {t.yearFrom || t.yearTo ? `, ${trainingYearRange(t.yearFrom, t.yearTo)}` : ""}
                          </div>
                        </li>
                      ))}
                    </ul>
                  </>
                ) : null}
              </SidebarCard>
            ) : null}

            {/* Page furniture, so it sits AFTER the person's facts rather than
                interrupting them. Renders only when >1 section is on the page. */}
            <ProfileSectionNav />
          </ScrollFade>
        </aside>

        {/* ============== Main column ============== */}
        <div className="min-w-0">
          {sparse ? (
            <Card className="mb-6 border-amber-200 bg-amber-50 dark:border-amber-900 dark:bg-amber-950">
              <CardContent className="py-4 text-sm">
                This profile is being populated. Some content may not yet be available.
                {profile.primaryDepartment ? (
                  <> See {profile.primaryDepartment} for additional information.</>
                ) : null}
              </CardContent>
            </Card>
          ) : null}

          {profile.overview ? (
            <Section id="overview" title="Overview">
              <div
                className={`text-base leading-relaxed text-zinc-800 dark:text-zinc-200 ${OVERVIEW_HTML_CLASS}`}
                dangerouslySetInnerHTML={{ __html: profile.overview }}
              />
            </Section>
          ) : null}

          {profile.highlights.length > 0 ? (
            <Section
              id="highlights"
              title={
                <span className="inline-flex items-center gap-2">
                  Highlights
                  <SectionInfoButton
                    label="Highlights selection"
                    anchor="selectedHighlights"
                  >
                    Highlights are selected by ReCiterAI from the
                    scholar&apos;s first- or senior-author publications,
                    weighted by impact and recency.
                  </SectionInfoButton>
                </span>
              }
              headingLg
            >
              <ol className="flex flex-col">
                {profile.highlights.map((p, i) => (
                  <li
                    key={p.pmid}
                    className="grid grid-cols-[32px_1fr] gap-3 border-t border-border py-4 first:border-t-0 first:pt-0"
                  >
                    <div className="text-muted-foreground font-bold leading-none text-2xl tabular-nums">
                      {i + 1}
                    </div>
                    <PublicationRow pub={p} currentProfileCwid={profile.cwid} />
                  </li>
                ))}
              </ol>
            </Section>
          ) : null}

          {profile.publications.length > 0 ? (
            <Section
              id="publications"
              title="Publications"
              headingLg
              // The year range moved out of the rail: PublicationsSection groups by
              // year, so the first and last year-groups already ARE the range.
              count={{
                value: profile.publications.length,
                unit: profile.publications.length === 1 ? "publication" : "publications",
              }}
            >
              <Suspense
                fallback={
                  <PublicationsSectionFromWire
                    publicationsWire={publicationsWire}
                    scholarCwid={profile.cwid}
                  />
                }
              >
                <ProfilePubsCluster
                  publicationsWire={publicationsWire}
                  keywords={profile.keywords.keywords}
                  families={profile.families}
                  sensitiveGateActive={
                    isMethodsLensSensitiveGateOn() && !hiddenSectionSet.has("hideMethods")
                  }
                  familyFilterEnabled={isMethodsLensFamilyFilterOn()}
                  methodPagesEnabled={isMethodPagesEnabled()}
                  facetRedesignEnabled={isProfileFacetRedesignEnabled()}
                  totalAcceptedPubs={profile.keywords.totalAcceptedPubs}
                  scholarCwid={profile.cwid}
                />
              </Suspense>
            </Section>
          ) : null}

          {profile.grants.length > 0 ? (
            <Section
              id="funding"
              title="Funding"
              headingLg
              // "N active" left the rail and became a real filter chip inside
              // GrantsSection — a number you can act on beats one you can only read.
              // #2238 — counts funding PROJECTS (renewal years collapsed), the
              // unit the list below renders one row per; `grants.length` counted
              // award records and read "9 grants" over five rows.
              count={{
                value: fundingProjectCount,
                unit: fundingProjectCount === 1 ? "grant" : "grants",
              }}
              headerAction={
                profile.nihReporterProfileId !== null ? (
                  <a
                    href={nihReporterPiUrl({ cwid: profile.cwid })}
                    target="_blank"
                    rel="noopener noreferrer"
                    title="Opens NIH RePORTER (NIH funding only)"
                    className="text-sm text-[var(--color-accent-slate)] underline-offset-4 hover:underline whitespace-nowrap"
                  >
                    View NIH portfolio on RePORTER ↗
                  </a>
                ) : null
              }
            >
              <GrantsSection grants={profile.grants} />
            </Section>
          ) : null}

          {/* #1760 — curator-/self-entered honors. Omitted entirely when no row
              qualifies (`sortHonors` returns [] for [], so [] ⇒ no section).
              Sits directly below Funding: it is the last human-curated section,
              above the machine-fed blocks (trials, technologies, mentoring,
              disclosures) that follow. One flat list, year DESC — the category
              does not render; see `sortHonors`. */}
          {honors.length > 0 ? (
            <Section
              id="honors"
              title="Honors & distinctions"
              headingLg
              count={{
                value: honorCount,
                unit: honorCount === 1 ? "honor" : "honors",
              }}
            >
              <HonorList entries={honors} />
            </Section>
          ) : null}

          {profile.clinicalTrials.length > 0 ? (
            <Section
              id="clinical-research"
              title={
                <>
                  Clinical research
                  <ClinicalTrialsInfoTooltip />
                </>
              }
              headingLg
              // "N active" left the rail: ClinicalTrialsSection already renders an
              // explicit "Active" group, so the rail was restating the body.
              count={{
                value: profile.clinicalTrials.length,
                unit: profile.clinicalTrials.length === 1 ? "study" : "studies",
              }}
            >
              <ClinicalTrialsSection trials={profile.clinicalTrials} />
            </Section>
          ) : null}

          {profile.datasets.length > 0 ? (
            <Section
              id="datasets"
              title="Datasets"
              headingLg
              count={{
                value: profile.datasets.length,
                unit: profile.datasets.length === 1 ? "dataset" : "datasets",
              }}
            >
              <DatasetsSection datasets={profile.datasets} />
            </Section>
          ) : null}

          {profile.technologies.length > 0 ? (
            <Section
              id="technologies"
              title={
                <>
                  Available technologies
                  <TechnologiesInfoButton />
                </>
              }
              headingLg
              count={{
                value: profile.technologies.length,
                unit: profile.technologies.length === 1 ? "technology" : "technologies",
              }}
              headerAction={
                <a
                  href="https://innovation.weill.cornell.edu/technology-portfolio"
                  target="_blank"
                  rel="noopener noreferrer"
                  title="Opens the full WCM technology portfolio — not this scholar's inventions"
                  className="text-sm whitespace-nowrap text-[var(--color-accent-slate)] underline-offset-4 hover:underline"
                >
                  View full WCM portfolio ↗
                </a>
              }
            >
              <TechnologiesSection technologies={profile.technologies} />
            </Section>
          ) : null}

          {profile.news.length > 0 ? (
            <Section
              id="news"
              title="News mentions"
              headingLg
              count={{
                value: profile.news.length,
                unit: profile.news.length === 1 ? "mention" : "mentions",
              }}
              headerAction={
                <a
                  href="https://news.weill.cornell.edu/news"
                  target="_blank"
                  rel="noopener noreferrer"
                  title="Opens the full WCM Newsroom feed"
                  className="text-sm whitespace-nowrap text-[var(--color-accent-slate)] underline-offset-4 hover:underline"
                >
                  View all WCM news ↗
                </a>
              }
            >
              <NewsSection news={profile.news} />
            </Section>
          ) : null}

          {/* Press clips from the External Affairs "WCM in the News" digest,
              published after comms review (etl/news/clips.ts). */}
          {profile.mediaHighlights.length > 0 ? (
            <Section
              id="media-highlights"
              title="Media highlights"
              headingLg
              count={{
                value: profile.mediaHighlights.length,
                unit: profile.mediaHighlights.length === 1 ? "clip" : "clips",
              }}
            >
              <NewsSection news={profile.mediaHighlights} />
            </Section>
          ) : null}

          {mentees.length > 0 ? (() => {
            // Issue #189 — header link points to the all-mentees co-pubs
            // rollup. Hidden when no mentee has any co-pub (the rollup
            // page would render an empty state but the link wouldn't be
            // actionable in that case).
            // #843 — when the co-pub source is unavailable the counts are all
            // a fallback zero, so `totalCopubs` is a meaningless zero too;
            // gate the link on the source being available so we don't drop it
            // as if there were genuinely no co-pubs.
            const totalCopubs = mentees.reduce(
              (s, m) => s + m.copublicationCount,
              0,
            );
            // Issue #201 priority #5 — degree-bucket distribution
            // ("7 MD students · 8 PhD students · 6 MD-PhD students")
            // renders on its own row beneath
            // the count once the portfolio is large enough that the
            // breakdown carries shape the bare count doesn't. Helper
            // returns null below the threshold or when every mentee
            // falls in a single bucket — in that case `subtitle` is
            // omitted and only the count renders. Slice B1 moves this
            // from the inline `count` slot (Slice A) to the new
            // `subtitle` slot per SPEC §8.
            const distribution = formatMentoringDistribution(mentees);
            return (
              <Section
                id="mentoring"
                title={
                  <>
                    Mentoring
                    <MentoringInfoTooltip />
                  </>
                }
                headingLg
                count={{
                  value: mentees.length,
                  unit: mentees.length === 1 ? "mentee" : "mentees",
                }}
                subtitle={distribution}
                headerAction={
                  !copubSourceAvailable ? (
                    // #843 — outage: counts are an artifact, not data. Surface
                    // a muted note in the existing right-aligned slot rather
                    // than a link the rollup page can't honestly back.
                    <span className="text-muted-foreground text-sm">
                      Co-publication counts are temporarily unavailable
                    </span>
                  ) : totalCopubs > 0 ? (
                    <a
                      href={`/scholars/${slug}/co-pubs`}
                      className="text-sm text-[var(--color-accent-slate)] underline-offset-4 hover:underline whitespace-nowrap"
                    >
                      All publications with mentees →
                    </a>
                  ) : null
                }
              >
                <MentoringSection
                  mentees={mentees}
                  mentorCwid={profile.cwid}
                  mentorSlug={slug}
                  copubSourceAvailable={copubSourceAvailable}
                />
              </Section>
            );
          })() : null}

          {profile.disclosures.length > 0 ? (
            <Section
              id="external-relationships"
              title={
                <>
                  External relationships
                  <DisclosureInfoTooltip />
                </>
              }
              headingLg
            >
              {(() => {
                // Grouping + ordering is shared with the /edit Conflicts of
                // Interest panel via `groupCoiDisclosures` so the two surfaces
                // can't drift on group order.
                const groups = groupCoiDisclosures(profile.disclosures);
                return (
                  <div className="flex flex-col gap-5">
                    {groups.map(({ group, entities }) => (
                      <div key={group}>
                        <h3 className="text-muted-foreground mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider">
                          {group}
                          <DisclosureGroupInfoTooltip group={group} />
                        </h3>
                        <p className="text-base leading-snug">{entities.join(" · ")}</p>
                      </div>
                    ))}
                  </div>
                );
              })()}
            </Section>
          ) : null}
        </div>
      </main>
    </>
  );
}

/**
 * The section-header rail contract: the heading owns the left, and the right
 * carries AT MOST one scalar and AT MOST one action.
 *
 * `count` is typed as `{ value, unit }` — a number and its noun — and NOT as
 * `ReactNode`. That type IS the contract. It is what stops a compound fact like
 * `92 total · 20 active` or `923 total · 1969–2026` from being expressed here at
 * all, so the rail cannot silently re-acquire a second fact later. Compound facts
 * belong in the section body, where they can be read (or filtered) rather than
 * merely counted:
 *
 *   - Clinical trials' "· N active" was already redundant — the body renders an
 *     `Active` group.
 *   - Publications' "· 1969–2026" was already redundant — the body groups by year,
 *     so the first and last groups ARE the range.
 *   - Funding's "· N active" became a real filter chip in the grants body, which
 *     is strictly more useful than a stat you cannot act on.
 *
 * a11y: the scalar renders bare ("923"), so it carries a visually-hidden unit.
 * A naked numeral is announced as a naked numeral. The unit also stays OUT of the
 * `<h2>`, so headings no longer announce as "Mentoring 26 mentees".
 */
export function Section({
  id,
  title,
  children,
  headingLg = false,
  count,
  subtitle,
  headerAction,
}: {
  /** Stable anchor for the "On this page" rail nav (ProfileSectionNav). A
   *  section without an `id` simply never appears in that nav. The scroll
   *  offset matches the sticky header so a jump does not land under it. */
  id?: string;
  title: React.ReactNode;
  children: React.ReactNode;
  headingLg?: boolean;
  /** One scalar and its (already-pluralised) noun. Deliberately not a ReactNode. */
  count?: { value: number; unit: string };
  /** Optional second-row subhead beneath the title row. Issue #201 —
   *  Mentoring section uses this for the degree-bucket distribution so
   *  it gets its own line rather than appending onto `count`. Renders
   *  only in the `headingLg` branch; ignored by the small heading style. */
  subtitle?: React.ReactNode;
  /** Optional right-aligned action (e.g., outbound link). Issue #90 —
   *  Funding section uses this for the RePORTER PI portfolio link. */
  headerAction?: React.ReactNode;
}) {
  return (
    <section
      id={id}
      className="pt-12 first:pt-0 scroll-mt-[calc(var(--header-h,60px)+24px)]"
    >
      {headingLg ? (
        <div className="mb-5">
          {/* flex-wrap + gap-y: below ~480px the rail drops under the heading
              rather than crushing the title. */}
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            <h2 className="flex items-baseline gap-3 text-2xl font-bold tracking-tight">
              {title}
            </h2>
            {count || headerAction ? (
              <div className="flex items-baseline gap-4 text-sm">
                {count ? (
                  <span className="text-muted-foreground tabular-nums">
                    {count.value.toLocaleString()} <span className="sr-only">{count.unit}</span>
                  </span>
                ) : null}
                {headerAction}
              </div>
            ) : null}
          </div>
          {subtitle ? (
            <div className="text-muted-foreground mt-1 text-sm">
              {subtitle}
            </div>
          ) : null}
        </div>
      ) : (
        <h2 className="text-muted-foreground mb-4 text-xs font-semibold uppercase tracking-wider">
          {title}
        </h2>
      )}
      {children}
    </section>
  );
}

/** #1568 — a `start–end` year range for a self-asserted appointment. A missing
 *  end reads as ongoing ("2019–"); a missing start with an end reads "–2019".
 *  Mirrors the Past Appointments range logic above. */
function selfAppointmentYearRange(startDate: string | null, endDate: string | null): string {
  const start = startDate ? startDate.slice(0, 4) : null;
  const end = endDate ? endDate.slice(0, 4) : null;
  if (start && end) return `${start}–${end}`;
  if (start) return `${start}–`;
  if (end) return `–${end}`;
  return "";
}

/** #1568 — the sidebar list for one self-asserted appointment group. Title is
 *  the bold line; the muted meta joins organization / unit / location and the
 *  year range with the sidebar's "·" separator (each part omitted when absent).
 *  Presentational only — the owner-only trust boundary is upstream (this data is
 *  read by no aggregate serializer). */
function SelfAppointmentList({ entries }: { entries: ReadonlyArray<ProfileAppointmentEntry> }) {
  return (
    <ul className="flex flex-col gap-3">
      {entries.map((a, i) => {
        const meta = [a.organization, a.unit, a.location].filter(Boolean);
        const range = selfAppointmentYearRange(a.startDate, a.endDate);
        if (range) meta.push(range);
        return (
          <li key={i} className="leading-snug">
            <div className="font-semibold">{a.title}</div>
            {meta.length > 0 ? (
              <div className="text-muted-foreground mt-0.5 text-xs">{meta.join(" · ")}</div>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

/** #1760 — the honor rows. Reads `name · organization · year`
 *  per SPEC, with the name carrying the emphasis and the conferring body / year
 *  muted after it (the `SelfAppointmentList` idiom above). An unknown year is
 *  omitted outright — the row simply ends at the organization rather than
 *  rendering a placeholder for a fact we don't have. */
function HonorList({ entries }: { entries: ReadonlyArray<HonorEntry> }) {
  return (
    <ul className="mt-2 flex flex-col gap-2">
      {entries.map((h, i) => {
        const meta = [h.organization, h.year === null ? null : String(h.year)].filter(Boolean);
        return (
          <li key={i} className="leading-snug">
            <span className="font-semibold">{h.name}</span>
            <span className="text-muted-foreground text-sm"> · {meta.join(" · ")}</span>
          </li>
        );
      })}
    </ul>
  );
}

