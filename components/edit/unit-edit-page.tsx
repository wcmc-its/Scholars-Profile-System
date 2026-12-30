/**
 * The `/edit/{department,division,center}/[code]` detail router inside the
 * Apollo shell (#540 Phase 7, `unit-curation-edit-ui-spec.md` § Layout +
 * § The attribute set). Parallel to `components/edit/edit-page.tsx` — the
 * scholar router is scholar-shaped (name/photo/publications); unit attributes
 * (Members, Access, Center type) don't fit it, so the two stay separate and
 * share only `EditShell` + the rail primitives.
 *
 * The rail is filtered to the actor's capability BEFORE render — visibility =
 * capability (no greyed-out rows a user can hover but never click). The active
 * attribute comes from `?attr=`, defaulting to `description`.
 *
 * PR-7a wired `description`, `leader`, and `access`. PR-7b adds the center
 * route and wires `slug`, `center-type`, and `retire`. The center `roster`
 * (the rich #552 Member/Type/Program/Start/End/Status table + its history view)
 * lands in a follow-up that depends on #552 Phase 1 (schema) + Phase 2
 * (`/api/edit/roster` `set` action); until then `roster` keeps a placeholder —
 * deliberate, so the PR boundary is visible to reviewers.
 *
 * Edit Center / Edit Org Unit mockups (2026-09-25): no unit uses the one-panel
 * rail any more — every unit renders `UnitEditSections`, each visible attribute
 * as a section of one scrolling page (Name / Description / Website / Profile
 * URL / Center type merged into one Basics form; a department's divisions as a
 * section instead of a sub-rail). Visibility still comes from `ATTRIBUTES`
 * below; `?attr=roster` keeps the full-width Members page (EditShell); any
 * other `?attr=` scrolls to the section that now holds it.
 *
 * Retired read-through (edge 11): a Superuser may open a retired unit (to
 * restore it). Only the Retire section renders (so they can Restore), under a
 * "Retired — restore to edit" notice.
 */
import Link from "next/link";
import { ArrowRight } from "lucide-react";

import type { UnitLeadershipRoleView } from "@/lib/unit-leadership";
import { CenterLeadershipCard } from "@/components/edit/center-leadership-card";
import { UnitLeadershipCard } from "@/components/edit/unit-leadership-card";
import { MethodServicesForViewerSection } from "@/components/edit/method-service-publications-section";
import { CenterProgramCard } from "@/components/edit/center-program-card";
import { CenterRosterCard } from "@/components/edit/center-roster-card";
import { EditShell } from "@/components/edit/edit-shell";
import { SiblingDivisionsRail } from "@/components/edit/sibling-divisions-rail";
import { UnitAccessCard } from "@/components/edit/unit-access-card";
import { UnitBasicsSection } from "@/components/edit/unit-basics-section";
import { UnitLeaderCard } from "@/components/edit/unit-leader-card";
import { UnitRetireCard } from "@/components/edit/unit-retire-card";
import { UnitFacultyExportCard } from "@/components/edit/unit-faculty-export-card";
import { UnitMembersSummary } from "@/components/edit/unit-members-summary";
import { UnitRosterCard } from "@/components/edit/unit-roster-card";
import { CtscFeedIssuesPanel } from "@/components/edit/ctsc-feed-issues-panel";
import { UnitEditSections, type UnitEditSection } from "@/components/edit/unit-edit-sections";
import { CTSC_CENTER_SLUG } from "@/lib/edit/external-member-sources";
import { INVITED_ROLE_KEY } from "@/lib/org-unit-roles";
import type { RailItem } from "@/components/edit/attribute-rail";
import type { UnitActorRole, UnitEditContext } from "@/lib/api/unit-edit-context";
import { isUnitRosterExportEnabled } from "@/lib/edit/unit-roster-export";
import { isCornellDirectoryMembersEnabled } from "@/lib/edit/cornell-directory-flag";
import type { MethodServicesForViewer } from "@/lib/method-services/validation";

type AttrKey =
  | "description"
  | "url"
  | "leader"
  | "roster"
  | "programs"
  | "access"
  | "name"
  | "slug"
  | "center-type"
  | "retire"
  | "feed-issues";

type AttrDef = {
  key: AttrKey;
  label: string;
  /** Returns true when this attribute is visible for the given context. */
  visible: (ctx: UnitEditContext) => boolean;
};

const isSuperuser = (role: UnitActorRole) => role === "superuser";

/** Whether SPS — not the enterprise directory — owns this unit's data.
 *
 *  A center is always manually owned; a division only when `source='manual'`.
 *  A department, and an ED-sourced division, carry directory-derived values that
 *  the next `etl/ed` run would overwrite, so SPS may not edit them in-row.
 *  This is the boundary for BOTH the curated roster and the name — the same
 *  predicate `/api/edit/unit` and `/api/edit/roster` enforce server-side. */
const isManuallyOwned = (ctx: UnitEditContext) =>
  ctx.unit.unitType === "center" ||
  (ctx.unit.unitType === "division" && ctx.unit.source === "manual");

const hasRoster = isManuallyOwned;

// A department / division has no curated roster, but when the roster-export flag
// is on they get a read-only "Members" tab carrying the faculty CSV export.
const hasFacultyExportTab = (ctx: UnitEditContext) =>
  isUnitRosterExportEnabled() &&
  (ctx.unit.unitType === "department" || ctx.unit.unitType === "division");

// A center keeps the same data-driven "has a program taxonomy" gate
// Programs/NCI-Table-2A/Reports have always shared — a center with a program
// taxonomy is exactly the population the Cancer Center reports cover.
// Department/division have no such taxonomy to gate on — reports 3
// (Publications) and 6 (NIH-funded pubs) are kind-generic and degrade to an
// empty state rather than erroring (org-unit publications reports plan,
// 2026-08-16; same ungated posture `loadReportableUnitsForActor` already
// applies to these two kinds), so any department/division this actor can
// edit is reportable. Reports moved off the in-page attribute set to the
// top-level `/edit/reports` console (cancer-center-reports-consolidation);
// this predicate now decides whether `EditShell`'s header "View reports"
// link (`reportsHref`) renders — it used to gate a rail-mounted link instead
// (`CenterReportsRailLink`, retired Reports IA redesign 2026-08-14, so the
// link survives the roster/Members page, which hides the rail).
const hasUnitReports = (ctx: UnitEditContext) =>
  ctx.unit.unitType === "center"
    ? (ctx.programs?.length ?? 0) > 0
    : ctx.unit.unitType === "department" || ctx.unit.unitType === "division";

/** The full attribute set; `visible` encodes the SPEC § attribute table. */
const ATTRIBUTES: ReadonlyArray<AttrDef> = [
  // Only for units SPS owns — a department's name is the directory's, and an
  // edit here would be silently reverted by the next nightly ETL.
  { key: "name", label: "Name", visible: isManuallyOwned },
  { key: "description", label: "Description", visible: () => true },
  // #1021 — same visibility as Description (curators / owners / superuser).
  { key: "url", label: "Website", visible: () => true },
  { key: "leader", label: "Leadership", visible: () => true },
  {
    key: "roster",
    label: "Members",
    visible: (ctx) => hasRoster(ctx) || hasFacultyExportTab(ctx),
  },
  // #1117 — per-program leaders + description; only for a center with a program
  // taxonomy (the Cancer-Center-only gate is data-driven, like the roster fields).
  {
    key: "programs",
    label: "Programs",
    visible: (ctx) => ctx.unit.unitType === "center" && (ctx.programs?.length ?? 0) > 0,
  },
  // Visibility is driven directly by whether the context populated the access
  // array — `loadUnitEditContext`'s `canManageAccess` local already resolves
  // Owner/Superuser/comms_steward (2026-08-26 policy widening, decision #3),
  // so gating on `ctx.actorRole` here would re-derive a narrower answer: a
  // grant-less steward's `actorRole` floors at "curator" for content-editing
  // purposes even though `access` is non-null for them.
  { key: "access", label: "Access", visible: (ctx) => ctx.access !== null },
  { key: "slug", label: "Profile URL", visible: (ctx) => isSuperuser(ctx.actorRole) },
  {
    key: "center-type",
    label: "Center type",
    visible: (ctx) => ctx.unit.unitType === "center" && isSuperuser(ctx.actorRole),
  },
  { key: "retire", label: "Retire unit", visible: (ctx) => isSuperuser(ctx.actorRole) },
  // CTSC only: records in the CTSC feed whose CWID CTSC should fix (etl/ctsc-roster).
  {
    key: "feed-issues",
    label: "Feed CWID issues",
    visible: (ctx) => ctx.unit.unitType === "center" && ctx.unit.slug === CTSC_CENTER_SLUG,
  },
];

const DEFAULT_ATTR: AttrKey = "description";

export type UnitEditPageProps = {
  ctx: UnitEditContext;
  /** The selected attribute from `?attr=`; falls back to `description`. */
  attr?: string;
  /** Whether the viewer satisfies the units-tab predicate
   *  (`TAB_PREDICATES.units`, `lib/edit/console-tabs.server.ts`) — forwarded
   *  verbatim to `EditShell`'s `orgUnitsNavVisible`, which gates the
   *  navigable "Org units / {name}" breadcrumb (dwd2001 bug #7). The caller
   *  page computes this server-side (`loadConsoleTabs(session, db.read)`);
   *  default `false` keeps the flat label for a caller that hasn't. */
  orgUnitsNavVisible?: boolean;
  /** Whether the viewer may open `/edit/orcid-coverage` (the caller's
   *  `loadConsoleTabs(...).orcidCoverage`); gates the header link to it. */
  orcidCoverageVisible?: boolean;
  /** Observer viewing a unit they have no real role on: "View only", `inert`. */
  readOnly?: boolean;
  /** A department's Vice Chairs (`UNIT_LEADERSHIP_ROLES`). `null` / omitted
   *  renders no section: the flag is off, the unit is not a department, or
   *  this viewer has nothing to do there (`loadMethodServicesForViewer`). */
  viceChairs?: ReadonlyArray<UnitLeadershipRoleView> | null;
  /** Header link to the internal program roster; the caller has checked the gate. */
  programRosterHref?: string;
  /** A department's method services (`METHOD_SERVICES`). `null` / omitted
   *  renders no section: the flag is off, the unit is not a department, or
   *  this viewer has nothing to do there (`loadMethodServicesForViewer`). */
  methodServices?: MethodServicesForViewer | null;
};

export function UnitEditPage({
  ctx,
  attr,
  orgUnitsNavVisible = false,
  orcidCoverageVisible = false,
  readOnly = false,
  viceChairs = null,
  programRosterHref,
  methodServices = null,
}: UnitEditPageProps) {
  const visible = ATTRIBUTES.filter((a) => a.visible(ctx));
  const active: AttrDef =
    visible.find((a) => a.key === attr) ??
    visible.find((a) => a.key === DEFAULT_ATTR) ??
    visible[0];

  const railItems: RailItem[] = visible.map((a) => ({ key: a.key, label: a.label }));
  const basePath = `/edit/${ctx.unit.unitType}/${ctx.unit.code}`;
  const previewHref =
    ctx.unit.unitType === "department"
      ? `/departments/${ctx.unit.slug}`
      : ctx.unit.unitType === "center"
        ? `/centers/${ctx.unit.slug}`
        : ctx.unit.deptSlug
          ? `/departments/${ctx.unit.deptSlug}/divisions/${ctx.unit.slug}`
          : undefined; // a division with no resolvable parent slug has no preview

  // A department gets its sibling-divisions cross-nav; other unit types have
  // nothing to put here (a center's Reports link moved to `reportsHref` below).
  const subRail =
    ctx.unit.unitType === "department" && ctx.siblingDivisions ? (
      <SiblingDivisionsRail divisions={ctx.siblingDivisions} />
    ) : undefined;

  const reportsHref = hasUnitReports(ctx)
    ? ctx.unit.unitType === "center"
      ? `/edit/reports?center=${encodeURIComponent(ctx.unit.code)}`
      : `/edit/reports?center=${encodeURIComponent(ctx.unit.code)}&kind=${ctx.unit.unitType}`
    : undefined;

  // ORCID coverage for this unit's people (`unit=` is the Profiles roster's
  // vocabulary; `nih=all` = every person type, not the bare-visit default).
  const unitPrefix = { department: "dept", division: "div", center: "center" }[ctx.unit.unitType];
  const orcidCoverageHref = orcidCoverageVisible
    ? `/edit/orcid-coverage?unit=${encodeURIComponent(`${unitPrefix}:${ctx.unit.code}`)}&nih=all`
    : undefined;

  // Every unit renders the single-scroll editor (Edit Center / Edit Org Unit
  // mockups, 2026-09-25) — every section on one page. The Members roster keeps
  // its own full-width `?attr=roster` page below (EditShell with `hideRail`).
  if (active.key !== "roster") {
    return (
      <UnitEditSections
        name={ctx.unit.name}
        kindLabel={kindLabel(ctx)}
        crumbLabel={crumbLabel(ctx)}
        crumbHref={crumbHref(ctx, orgUnitsNavVisible)}
        orgUnitsNavVisible={orgUnitsNavVisible}
        actorRole={ctx.actorRole}
        contentEditor={ctx.accessReadOnly === true}
        previewHref={previewHref}
        reportsHref={reportsHref}
        orcidCoverageHref={orcidCoverageHref}
        programRosterHref={programRosterHref}
        sections={unitSections(ctx, visible, basePath, viceChairs, methodServices)}
        initialSection={attr ? LEGACY_ATTR_SECTION[attr as AttrKey] : undefined}
        notice={ctx.unit.suppression !== null ? <RetiredNotice /> : undefined}
      />
    );
  }

  return (
    <EditShell
      mode="superuser"
      readOnly={readOnly}
      scholarName={ctx.unit.name}
      // A unit, not a scholar profile — "Profiles" never has anywhere useful
      // to go from a unit editor. Its OWN structural crumb ("Org units") is
      // `orgUnitsNavVisible`, gated on the caller's units-tab predicate.
      isProfileEntity={false}
      orgUnitsNavVisible={orgUnitsNavVisible}
      // "Org units / {Kind plural}" — the kind crumb filters `/edit/units`.
      unitKind={ctx.unit.unitType}
      railItems={railItems}
      activeAttr={active.key}
      basePath={basePath}
      previewHref={previewHref}
      reportsHref={reportsHref}
      subRail={subRail}
      // Members gets the whole width for its own filter bar + (on a center)
      // disease grid — the "{unit name}" breadcrumb crumb (to basePath, the
      // sections page) is the way back to everything else.
      hideRail
      backHref={basePath}
    >
      {renderRoster(ctx)}
    </EditShell>
  );
}

/** Old `?attr=` bookmarks → the section of the single-scroll page they now
 *  live in (the five Basics fields collapsed into one section). */
const LEGACY_ATTR_SECTION: Partial<Record<AttrKey, string>> = {
  name: "basics",
  description: "basics",
  url: "basics",
  slug: "basics",
  "center-type": "basics",
  leader: "leadership",
  programs: "programs",
  access: "access",
  "feed-issues": "feed-issues",
  retire: "retire",
};

/** Mirrors `CenterProgramCard`'s EXCLUDED_PROGRAM_CODES (no public page). */
const CENTER_PROGRAMS_WITHOUT_PAGE = new Set(["ZY"]);

/** The chip beside the `<h1>`. A division's chip names its parent
 *  department, since the breadcrumb now reads "Divisions". */
function kindLabel(ctx: UnitEditContext): string {
  switch (ctx.unit.unitType) {
    case "center":
      return ctx.unit.centerType === "institute" ? "Institute" : "Center";
    case "department":
      return ctx.unit.studentProgram ? "Educational program" : "Department";
    case "division":
      if (ctx.unit.studentProgram) {
        return ctx.unit.deptName ? `Program · ${ctx.unit.deptName}` : "Program";
      }
      return ctx.unit.deptName ? `Division · ${ctx.unit.deptName}` : "Division";
  }
}

/** The breadcrumb's second segment — always the unit's kind, matching the
 *  EditShell crumb on the same unit's Members page. */
function crumbLabel(ctx: UnitEditContext): string {
  if (ctx.unit.studentProgram) return "Educational programs";
  switch (ctx.unit.unitType) {
    case "center":
      return "Centers";
    case "department":
      return "Departments";
    case "division":
      return "Divisions";
  }
}

/** The second crumb's link — `/edit/units?kind=`, the same filter EditShell's
 *  kind crumb opens. Only when the root crumb links too (the viewer can reach
 *  `/edit/units`). */
function crumbHref(ctx: UnitEditContext, orgUnitsNavVisible: boolean): string | undefined {
  if (!orgUnitsNavVisible) return undefined;
  return `/edit/units?kind=${ctx.unit.studentProgram ? "program" : ctx.unit.unitType}`;
}

/** The public path in front of the slug, for the Basics Profile URL field. */
function urlPrefix(ctx: UnitEditContext): string {
  switch (ctx.unit.unitType) {
    case "center":
      return "/centers/";
    case "department":
      return "/departments/";
    case "division":
      return ctx.unit.deptSlug ? `/departments/${ctx.unit.deptSlug}/divisions/` : "…/divisions/";
  }
}

/** The unit's sections, gated by the SAME visibility predicates the rail
 *  used (`visible` is `ATTRIBUTES` already filtered for this ctx). */
function unitSections(
  ctx: UnitEditContext,
  visible: ReadonlyArray<AttrDef>,
  basePath: string,
  viceChairs: ReadonlyArray<UnitLeadershipRoleView> | null,
  methodServices: MethodServicesForViewer | null,
): UnitEditSection[] {
  const has = (key: AttrKey) => visible.some((a) => a.key === key);
  const unitType = ctx.unit.unitType;
  const retired = ctx.unit.suppression !== null;
  // No Retire on a student program unit: it has no public page to take down,
  // and retiring it would lock its own staff out.
  const retireSection: UnitEditSection | null = has("retire") && !ctx.unit.studentProgram
    ? {
        id: "retire",
        label: "Retire",
        tone: "danger",
        content: (
          <UnitRetireCard
            entityType={unitType}
            entityId={ctx.unit.code}
            unitName={ctx.unit.name}
            headingId="retire-heading"
            suppression={
              ctx.unit.suppression
                ? { id: ctx.unit.suppression.id, suppressedAt: ctx.unit.suppression.suppressedAt }
                : null
            }
          />
        ),
      }
    : null;
  // Retired read-through (edge 11): only the Retire section stays editable.
  if (retired) return retireSection ? [retireSection] : [];

  const sections: UnitEditSection[] = [];
  const description = ctx.unit.description?.trim() ?? "";
  sections.push({
    id: "basics",
    label: "Basics",
    stat: description ? undefined : "No description",
    warn: !description,
    content: (
      <UnitBasicsSection
        unitType={unitType}
        code={ctx.unit.code}
        name={ctx.unit.name}
        nameEditable={has("name")}
        description={ctx.unit.description}
        url={ctx.unit.url}
        slug={ctx.unit.slug}
        slugOverride={ctx.unit.slugOverride}
        studentProgram={ctx.unit.studentProgram}
        urlPrefix={urlPrefix(ctx)}
        centerType={unitType === "center" ? (ctx.unit.centerType ?? "center") : null}
        overriddenFields={ctx.unit.overriddenFields}
        canEditSuperuserFields={isSuperuser(ctx.actorRole)}
        headingId="basics-heading"
      />
    ),
  });

  // A department's services for a research method. Departments only (a core
  // has its own page); the caller passes null unless the flag is on AND the
  // viewer is a superuser (the whole editor) or one of the department's own
  // editors with a service to keep up to date (its publications only).
  if (unitType === "department" && methodServices && !ctx.unit.studentProgram) {
    sections.push({
      id: "method-services",
      label: "Method services",
      stat: String(methodServices.services.length),
      content: (
        <MethodServicesForViewerSection
          entityType="department"
          entityId={ctx.unit.code}
          unitName={ctx.unit.name}
          methodServices={methodServices}
          headingId="method-services-heading"
        />
      ),
    });
  }

  if (unitType === "center") {
    const leadership = ctx.centerLeadership ?? [];
    const holderCount = leadership.reduce((n, r) => n + r.holders.length, 0);
    sections.push({
      id: "leadership",
      label: "Leadership",
      stat: String(holderCount),
      content: (
        <CenterLeadershipCard
          centerCode={ctx.unit.code}
          roles={leadership}
          cornellDirectoryEnabled={isCornellDirectoryMembersEnabled()}
          headingId="leadership-heading"
        />
      ),
    });
  } else if (!ctx.unit.studentProgram) {
    // A student program unit has no chair, chief or Vice Chairs: a leader set
    // here would put the hidden unit's name on that person's public profile.
    const leader = ctx.unit.leader;
    sections.push({
      id: "leadership",
      label: "Leadership",
      stat: leader.cwid ? "1" : leader.explicitVacancy ? "Vacant" : "0",
      warn: !leader.cwid,
      content: (
        <UnitLeaderCard
          entityType={unitType}
          entityId={ctx.unit.code}
          leader={leader}
          canClear
          hasOverride={
            ctx.unit.overriddenFields.includes("leaderCwid") ||
            ctx.unit.overriddenFields.includes("leaderInterim")
          }
          headingId="leadership-heading"
        />
      ),
    });
    if (unitType === "department" && viceChairs) {
      sections.push({
        id: "vice-chairs",
        label: "Vice Chairs",
        stat: String(viceChairs.length),
        content: (
          <UnitLeadershipCard
            departmentCode={ctx.unit.code}
            departmentName={ctx.unit.name}
            roles={viceChairs}
            headingId="vice-chairs-heading"
          />
        ),
      });
    }
  }

  if (has("roster")) {
    const rosterHref = `${basePath}?attr=roster`;
    if (unitType === "center") {
      const active = activeCenterMemberCount(ctx.roster ?? []);
      sections.push({
        id: "members",
        label: "Members",
        stat: active.toLocaleString("en-US"),
        content: (
          <UnitMembersSummary
            description="Faculty on the center roster, as shown on its public page."
            count={active}
            countLabel="active"
            manageHref={rosterHref}
            exportHref={
              isUnitRosterExportEnabled()
                ? `/edit/center/${encodeURIComponent(ctx.unit.code)}/export`
                : undefined
            }
          />
        ),
      });
    } else if (hasFacultyExportTab(ctx)) {
      // Faculty count + CSV export (async — reads the count itself), plus the
      // way into a manual division's editable roster.
      sections.push({
        id: "members",
        label: "Members",
        content: (
          <UnitFacultyExportCard
            unitType={unitType}
            code={ctx.unit.code}
            source={ctx.unit.source}
            students={ctx.unit.studentProgram}
            manageHref={hasRoster(ctx) ? rosterHref : undefined}
          />
        ),
      });
    } else {
      // A manual division with the export flag off: its curated roster only.
      const count = ctx.roster?.length ?? 0;
      sections.push({
        id: "members",
        label: "Members",
        stat: count.toLocaleString("en-US"),
        content: (
          <UnitMembersSummary
            description="People on this division’s roster, as shown on its public page."
            count={count}
            countLabel="on the roster"
            manageHref={rosterHref}
          />
        ),
      });
    }
  }

  // A department lists its divisions — each has its own editor (this replaces
  // the old sibling-divisions sub-rail).
  if (unitType === "department" && (ctx.siblingDivisions?.length ?? 0) > 0) {
    const divisions = ctx.siblingDivisions ?? [];
    sections.push({
      id: "divisions",
      label: ctx.unit.studentProgram ? "Programs" : "Divisions",
      stat: String(divisions.length),
      content: <UnitDivisionsList divisions={divisions} programs={ctx.unit.studentProgram} />,
    });
  }

  if (has("programs")) {
    const programs = ctx.programs ?? [];
    sections.push({
      id: "programs",
      label: "Programs",
      stat: String(programs.filter((p) => !CENTER_PROGRAMS_WITHOUT_PAGE.has(p.code)).length),
      content: (
        <CenterProgramCard
          centerCode={ctx.unit.code}
          programs={programs}
          headingId="programs-heading"
        />
      ),
    });
  }

  if (has("access")) {
    sections.push({
      id: "access",
      label: "Access",
      stat: String(ctx.access?.length ?? 0),
      content: (
        <UnitAccessCard
          entityType={unitType}
          entityId={ctx.unit.code}
          access={ctx.access}
          actorCwid={ctx.actorCwid}
          headingId="access-heading"
          studentProgram={ctx.unit.studentProgram}
          readOnly={ctx.accessReadOnly === true}
          cornellGrantable={
            process.env.ITHACA_LOGIN === "on" &&
            isCornellDirectoryMembersEnabled() &&
            ctx.actorGrantsPartners === true
          }
        />
      ),
    });
  }

  if (has("feed-issues")) {
    sections.push({
      id: "feed-issues",
      label: "Feed CWID issues",
      headingId: "panel-heading",
      content: <CtscFeedIssuesPanel />,
    });
  }

  if (retireSection) sections.push(retireSection);
  return sections;
}

/** Active members, by the same #552 §3.3 predicate the roster table's default
 *  view uses (invitees never count; inclusive dates; null = open). */
function activeCenterMemberCount(
  roster: NonNullable<UnitEditContext["roster"]>,
  today: string = new Date().toISOString().slice(0, 10),
): number {
  return roster.filter(
    (m) =>
      m.membershipRoleKey !== INVITED_ROLE_KEY &&
      !(m.startDate && m.startDate > today) &&
      !(m.endDate && m.endDate < today),
  ).length;
}

/** A department's Divisions section: a grid of links to each division editor. */
function UnitDivisionsList({
  divisions,
  programs = false,
}: {
  divisions: NonNullable<UnitEditContext["siblingDivisions"]>;
  /** A student program unit: its sub-units are programs, with no leadership. */
  programs?: boolean;
}) {
  return (
    <div className="flex flex-col gap-3">
      <header className="flex flex-col gap-0.5">
        <h2 id="divisions-heading" className="text-[17px] font-[600] tracking-[-0.015em]">
          {programs ? "Programs" : "Divisions"}
        </h2>
        <p className="text-muted-foreground text-[13px]">
          {programs
            ? "Each program has its own editor. Open one to manage its access."
            : "Each division has its own editor. Open one to change its leadership or access."}
        </p>
      </header>
      <ul className="border-apollo-border grid grid-cols-1 overflow-hidden rounded-[10px] border sm:grid-cols-[repeat(auto-fill,minmax(240px,1fr))]">
        {divisions.map((d) => (
          <li key={d.code} className="border-apollo-border -mr-px -mb-px border-r border-b">
            <Link
              href={`/edit/division/${d.code}`}
              className="hover:bg-apollo-page flex items-center justify-between gap-2 px-3.5 py-2.5 text-[13.5px]"
              data-testid={`sibling-division-${d.code}`}
            >
              <span>{d.name}</span>
              <ArrowRight className="text-muted-foreground size-3.5 shrink-0" aria-hidden />
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The full-width Members page (`?attr=roster`). Every other attribute now
 *  lives on the single-scroll sections page. */
/** The unit's Members roster on its own — also the whole page an Ithaca
 *  center curator gets (`app/edit/center/[code]/page.tsx`, login step 4). */
export function renderRoster(ctx: UnitEditContext) {
  // Retired read-through (edge 11): read-only while the unit is retired.
  if (ctx.unit.suppression !== null) return <RetiredNotice />;
  // A center gets the rich #552 §6.1 table (Member/Type/Program/Diseases/
  // Status); a manual division gets the simple add/remove list (PR-7c).
  if (ctx.unit.unitType === "center") {
    return (
      <CenterRosterCard
        unitCode={ctx.unit.code}
        members={ctx.roster ?? []}
        programs={ctx.programs ?? []}
        membershipRoles={ctx.centerMembershipRoles ?? []}
        exportEnabled={isUnitRosterExportEnabled()}
        // The canonical disease-code list for "+ Add a disease" — was
        // already computed by `loadUnitEditContext` for the API route's
        // own server-side validation but never reached this component.
        diseaseOptions={ctx.diseaseOptions ?? []}
        diseaseAutoPublish={ctx.diseaseAutoPublish === true}
        cornellDirectoryEnabled={isCornellDirectoryMembersEnabled()}
      />
    );
  }
  if (ctx.unit.unitType === "division") {
    return (
      <div className="flex flex-col gap-6">
        {/* A manual division keeps its editable add/remove roster (PR-7c);
            an ED division has none, so only the faculty export shows. */}
        {hasRoster(ctx) && (
          <UnitRosterCard
            entityType="division"
            unitCode={ctx.unit.code}
            members={ctx.roster ?? []}
            cornellDirectoryEnabled={isCornellDirectoryMembersEnabled()}
          />
        )}
        {/* Faculty CSV export (count + link) — extends #1102 to divisions. */}
        {hasFacultyExportTab(ctx) && (
          <UnitFacultyExportCard
            unitType="division"
            code={ctx.unit.code}
            source={ctx.unit.source}
            students={ctx.unit.studentProgram}
          />
        )}
      </div>
    );
  }
  // A department has no curated roster — its Members page is the read-only
  // faculty CSV export (extends #1102 to departments).
  if (hasFacultyExportTab(ctx)) {
    return (
      <UnitFacultyExportCard
        unitType="department"
        code={ctx.unit.code}
        source={ctx.unit.source}
        students={ctx.unit.studentProgram}
      />
    );
  }
  return null;
}


/** Edge 11: shown on non-retire panels while the unit is retired. */
function RetiredNotice() {
  return (
    <section data-slot="retired-notice" data-testid="retired-notice" className="flex flex-col gap-4">
      <div className="bg-apollo-surface-2 border-apollo-border-strong rounded-md border p-4">
        <p className="text-foreground text-sm">
          This unit is retired. Restore it (under <span className="font-medium">Retire unit</span>)
          to edit its other attributes.
        </p>
      </div>
    </section>
  );
}
