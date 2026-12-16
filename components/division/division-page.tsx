/**
 * Division page — first-class surface for /departments/[slug]/divisions/[div].
 *
 * Parallels the department-page structure: bordered hero card with eyebrow,
 * description, chief card, top research areas (computed for the division),
 * sibling-division chip-row, dashed-divider stats line; §16 Spotlight
 * surface; Scholars / Publications tabs driven by URL state.
 */
import { notFound } from "next/navigation";
import { MAX_UNIT_PUB_PAGES } from "@/lib/unit-pub-pages";
import {
  getDivision,
  getDivisionFaculty,
  getDivisionPublicationsList,
  getDivisionGrantsList,
} from "@/lib/api/divisions";
import { getSpotlightCardsForDivision } from "@/lib/api/spotlight";
import { applyAreaPreviewCounts, getUnitAreaPreviews } from "@/lib/api/unit-area-previews";
import { AreaPreviewPill } from "@/components/shared/area-preview-pill";
import { LeaderCard } from "@/components/scholar/leader-card";
import { SectionInfoButton } from "@/components/shared/section-info-button";
import { DepartmentFacultyClient } from "@/components/department/department-faculty-client";
import { parseRosterSort } from "@/lib/roster-sort";
import { resolveSearchPubsTranslationalStageFacet } from "@/lib/api/search-flags";
import { isTranslationalStage } from "@/lib/translational-stage";
import { Spotlight } from "@/components/shared/spotlight";
import { UnitWebsiteLink } from "@/components/shared/unit-website-link";
import { EditUnitLink } from "@/components/shared/edit-unit-link";
import { DeptTabs } from "@/components/department/dept-tabs";
import { DeptPublicationsList } from "@/components/department/dept-publications-list";
import { DeptGrantsList } from "@/components/department/dept-grants-list";
import type { PubSort, GrantSort } from "@/lib/api/dept-lists";
import {
  Breadcrumb,
  BreadcrumbList,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";

type Tab = "scholars" | "publications" | "grants";

export async function DivisionPage({
  deptSlug,
  divSlug,
  page,
  tab = "scholars",
  sort = null,
  stage = null,
  area = null,
}: {
  deptSlug: string;
  divSlug: string;
  page: number;
  tab?: Tab;
  sort?: string | null;
  /** Raw `?stage=` (Publications tab). */
  stage?: string | null;
  /** Research-area filter for the Publications tab (the `/areas/{topic}` route). */
  area?: { id: string; label: string } | null;
}) {
  const detail = await getDivision(deptSlug, divSlug);
  if (!detail) notFound();
  if (tab === "publications" && page > MAX_UNIT_PUB_PAGES) notFound();

  const basePath = `/departments/${detail.parentDept.slug}/divisions/${detail.division.slug}`;
  // Spotlight + the active tab's list are mutually independent — fetch in one
  // batch (all cached via lib/api/swr-cache) so cold-miss scans overlap.
  const pageIdx = Math.max(0, page - 1);
  const pubSort = (sort === "most_cited" ? "most_cited" : "newest") as PubSort;
  // SEARCH_PUBS_TRANSLATIONAL_STAGE_FACET — the Publications tab's Stage select.
  // Off, or an unknown value, means no stage filter.
  const stageFilter = resolveSearchPubsTranslationalStageFacet();
  const pubStage = stageFilter && isTranslationalStage(stage) ? stage : null;
  const grantSort = (sort === "end_date" ? "end_date" : "most_recent") as GrantSort;
  // Unit Page v2 roster toolbar — the Scholars tab's own `?sort=` values.
  const rosterSort = parseRosterSort(sort);
  const [spotlightCards, areaPreviews, faculty, pubsList, grantsList] = await Promise.all([
    getSpotlightCardsForDivision(detail.parentDept.code, detail.division.code),
    // Hero research-area hover previews (cached per division + area list).
    getUnitAreaPreviews(
      "division",
      detail.division.code,
      detail.topResearchAreas.map((t) => t.topicId),
    ),
    tab === "scholars"
      ? getDivisionFaculty(detail.division.code, { page: pageIdx, sort: rosterSort })
      : Promise.resolve(null),
    tab === "publications"
      ? getDivisionPublicationsList(detail.division.code, {
          page: pageIdx,
          sort: pubSort,
          area: area?.id ?? null,
          stage: pubStage,
        })
      : Promise.resolve(null),
    tab === "grants"
      ? getDivisionGrantsList(detail.division.code, { page: pageIdx, sort: grantSort })
      : Promise.resolve(null),
  ]);
  const spotlightData = spotlightCards
    ? {
        cards: spotlightCards,
        totalCount: detail.stats.publications,
        viewAllHref: `${basePath}?tab=publications#tab-content`,
      }
    : null;

  const parentShortName = detail.parentDept.name.replace(/^Department of /, "");
  // Pill counts = the preview's visible total (= its "See all" and the
  // filtered tab), re-sorted by it.
  const researchAreas = applyAreaPreviewCounts(detail.topResearchAreas, areaPreviews);

  return (
    <main className="unit-surface mx-auto max-w-[1100px] px-6 py-12">
      <Breadcrumb className="mb-4">
        <BreadcrumbList>
          <BreadcrumbItem>
            <BreadcrumbLink href="/">Home</BreadcrumbLink>
          </BreadcrumbItem>
          <BreadcrumbSeparator>›</BreadcrumbSeparator>
          <BreadcrumbItem>
            <BreadcrumbLink href="/browse">Browse</BreadcrumbLink>
          </BreadcrumbItem>
          <BreadcrumbSeparator>›</BreadcrumbSeparator>
          <BreadcrumbItem>
            <BreadcrumbLink href={`/departments/${detail.parentDept.slug}`}>
              {detail.parentDept.name}
            </BreadcrumbLink>
          </BreadcrumbItem>
          <BreadcrumbSeparator>›</BreadcrumbSeparator>
          <BreadcrumbItem>
            <BreadcrumbPage>{detail.division.name}</BreadcrumbPage>
          </BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>

      <section className="rounded-lg border border-border bg-background px-7 py-[26px]">
        <div className="mb-2 text-[12px] font-medium uppercase tracking-[0.13em] text-[var(--color-primary-cornell-red)]">
          Division
          <span className="ml-2 text-[11px] font-normal normal-case tracking-normal text-muted-foreground">
            in{" "}
            <a
              href={`/departments/${detail.parentDept.slug}`}
              className="hover:underline"
              style={{ textDecoration: "none" }}
            >
              {detail.parentDept.name}
            </a>
          </span>
        </div>
        <h1 className="page-title mb-[18px] text-[40px] leading-none tracking-[-0.01em]">
          {detail.division.name}
          <UnitWebsiteLink url={detail.division.url} unitName={detail.division.name} />
        </h1>
        {detail.division.description && (
          <p className="mb-[22px] max-w-prose text-[15px] leading-[1.65] text-muted-foreground">
            {detail.division.description}
          </p>
        )}
        <EditUnitLink kind="division" code={detail.division.code} />

        {detail.chief && (
          <LeaderCard
            leader={detail.chief}
            role={detail.chief.role}
            interim={detail.chief.isInterim}
          />
        )}

        {researchAreas.length > 0 && (
          <div className="mt-6">
            <div className="mb-[11px] inline-flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-[0.12em] text-muted-foreground">
              Top research areas in this division
              <SectionInfoButton label="Top research areas in this division" anchor="topResearchAreas">
                Research areas are aggregated from ReCiterAI publication scores
                for division members. The order reflects recent publication
                activity, not editorial judgment.
              </SectionInfoButton>
            </div>
            <div className="flex flex-wrap gap-[7px]">
              {researchAreas.map((t) => (
                <AreaPreviewPill
                  key={t.topicId}
                  area={t}
                  preview={areaPreviews[t.topicId]}
                  basePath={basePath}
                  unitShort={detail.division.name}
                  membersNoun="faculty"
                  anchor="tab-content"
                  className="inline-flex items-center gap-[7px] rounded-full border border-border bg-background px-3 py-[5px] text-[13px] text-foreground no-underline hover:bg-apollo-surface-2 hover:no-underline"
                  countClassName="text-[12px] text-[var(--color-text-tertiary)]"
                />
              ))}
            </div>
          </div>
        )}

        {detail.siblingDivisions.length > 1 && (
          <div className="mt-6">
            <div className="mb-[11px] text-[11px] font-medium uppercase tracking-[0.12em] text-muted-foreground">
              Other divisions in {parentShortName}
            </div>
            <div className="flex flex-wrap gap-[6px]">
              {detail.siblingDivisions.map((s) => {
                const isCurrent = s.code === detail.division.code;
                if (isCurrent) {
                  return (
                    <span
                      key={s.code}
                      className="rounded-full border border-apollo-slate bg-apollo-slate px-3 py-[3px] text-[12px] font-medium text-white"
                    >
                      {s.name}
                    </span>
                  );
                }
                return (
                  <a
                    key={s.code}
                    href={`/departments/${detail.parentDept.slug}/divisions/${s.slug}`}
                    className="rounded-full border border-apollo-slate bg-white px-3 py-[3px] text-[12px] text-apollo-slate hover:bg-apollo-slate hover:text-white"
                    style={{ textDecoration: "none" }}
                  >
                    {s.name}
                  </a>
                );
              })}
            </div>
          </div>
        )}

        <div className="mt-[22px] flex flex-wrap gap-[9px] border-t border-dashed border-border pt-4 text-[14px] text-muted-foreground">
          {(
            [
              detail.stats.scholars > 0
                ? { value: detail.stats.scholars, label: "scholars" }
                : null,
              detail.stats.publications > 0
                ? { value: detail.stats.publications, label: "publications" }
                : null,
              detail.stats.activeGrants > 0
                ? { value: detail.stats.activeGrants, label: "active grants" }
                : null,
            ].filter(Boolean) as Array<{ value: number; label: string }>
          ).map((s, i, all) => (
            <span key={s.label}>
              <b className="font-medium text-foreground">
                {s.value.toLocaleString()}
              </b>{" "}
              {s.label}
              {i < all.length - 1 && (
                <span className="ml-[9px] text-[var(--color-text-tertiary)]">
                  ·
                </span>
              )}
            </span>
          ))}
        </div>
      </section>

      <Spotlight data={spotlightData} variant="unit" />

      <div id="tab-content" className="mt-12 scroll-mt-16">
        <DeptTabs
          active={tab}
          basePath={basePath}
          scholarsCount={detail.stats.scholars}
          publicationsCount={detail.stats.publications}
          grantsCount={detail.stats.activeGrants}
        />

        {tab === "scholars" && faculty && (
          <DepartmentFacultyClient
            faculty={faculty.hits}
            total={faculty.total}
            roleCategoryCounts={faculty.roleCategoryCounts}
            page={faculty.page + 1}
            pageSize={faculty.pageSize}
            deptSlug={detail.parentDept.slug}
            divisionSlug={detail.division.slug}
            methodFacet={faculty.methodFacet}
            unitKind="division"
            unitCode={detail.division.code}
            initialSort={rosterSort}
          />
        )}
        {tab === "publications" && pubsList && (
          <DeptPublicationsList
            hits={pubsList.hits}
            total={pubsList.total}
            page={pubsList.page + 1}
            pageSize={pubsList.pageSize}
            sort={(sort === "most_cited" ? "most_cited" : "newest") as PubSort}
            stageFilter={stageFilter}
            stage={pubStage}
            basePath={basePath}
            listBasePath={area ? `${basePath}/areas/${encodeURIComponent(area.id)}` : undefined}
            activeArea={
              area
                ? { label: area.label, clearHref: `${basePath}?tab=publications#tab-content` }
                : null
            }
          />
        )}
        {tab === "grants" && grantsList && (
          <DeptGrantsList
            hits={grantsList.hits}
            total={grantsList.total}
            page={grantsList.page + 1}
            pageSize={grantsList.pageSize}
            sort={(sort === "end_date" ? "end_date" : "most_recent") as GrantSort}
            basePath={basePath}
          />
        )}
      </div>
    </main>
  );
}
