/**
 * The `/edit/*` detail router inside the Apollo shell (#160 UI follow-up,
 * `self-edit-launch-spec.md` § Layout + § Role parity). Supersedes the v1
 * single-column card stack: the ATTRIBUTES rail selects one attribute and this
 * component renders its detail panel for the active `?attr=`. Server Component
 * composing client-island panels — server-rendered per selection, deep-linkable.
 *
 * Which attributes appear (and whether editable) is the only thing that differs
 * by actor; the data contract and write calls are layout-independent.
 */
import Link from "next/link";

import { PositionsCard } from "@/components/edit/positions-card";
import { ProfileAppointmentsCard } from "@/components/edit/profile-appointments-card";
import { HonorsCard } from "@/components/edit/honors-card";
import { CoiCard } from "@/components/edit/coi-card";
import { CoiGapCard } from "@/components/edit/coi-gap-card";
import { MenteeSuggestionsCard } from "@/components/edit/mentee-suggestions-card";
import { ReporterProfileCard } from "@/components/edit/reporter-profile-card";
import { EditPanel } from "@/components/edit/edit-panel";
import { EditShell } from "@/components/edit/edit-shell";
import { EducationCard } from "@/components/edit/education-card";
import { EmailCard } from "@/components/edit/email-card";
import { FundingCard } from "@/components/edit/funding-card";
import { HighlightsCard } from "@/components/edit/highlights-card";
import { ManualMenteesCard } from "@/components/edit/manual-mentees-card";
import { MenteesCard } from "@/components/edit/mentees-card";
import { HomePanel, type OrcidRowState } from "@/components/edit/home-panel";
import { orcidVerdict, SUGGEST_MIN_ACCEPTED } from "@/lib/edit/orcid-coverage";
import { ORCID_MANAGE_URL, resolveSelfServiceHref } from "@/lib/edit/request-a-change";
import { OrcidCard } from "@/components/edit/orcid-card";
import { ProfileLinksCard } from "@/components/edit/profile-links-card";
import { OverviewCard } from "@/components/edit/overview-card";
import {
  ProxyEditorCard,
  type ProxyRow,
  type UnitAdminEditorRow,
} from "@/components/edit/proxy-editor-card";
import { PublicationsCard } from "@/components/edit/publications-card";
import { ReadonlyAttributePanel } from "@/components/edit/readonly-attribute-panel";
import { TitleField } from "@/components/edit/title-field";
import { DegreeField } from "@/components/edit/degree-field";
import { TechnologyEditCard } from "@/components/edit/technology-edit-card";
import { NewsEditCard } from "@/components/edit/news-edit-card";
import { DatasetsCard } from "@/components/edit/datasets-card";
import {
  HiddenSectionBanner,
  type SectionFieldWrite,
} from "@/components/edit/hidden-section-banner";
import { RequestAChangeDialog } from "@/components/edit/request-a-change-dialog";
import { SlugCard } from "@/components/edit/slug-card";
import { SlugRequestCard, type SlugRequestSummary } from "@/components/edit/slug-request-card";
import { VisibilityCard } from "@/components/edit/visibility-card";
import { HeadshotAvatar } from "@/components/scholar/headshot-avatar";
import type { RailItem, RailKind } from "@/components/edit/attribute-rail";
import type { EditContext } from "@/lib/api/edit-context";
import type { ManageableUnit } from "@/lib/edit/manageable-units";
import { identityImageEndpoint } from "@/lib/headshot";
import { institutionDisplayName } from "@/lib/institutions";
import { formatPublishedName } from "@/lib/postnominal";
import { profilePath } from "@/lib/profile-url";
import {
  isOverviewGenerateEnabled,
  isOverviewGenerateStreamEnabled,
  resolveEffectiveOverviewModel,
} from "@/lib/edit/overview-generator";
import {
  defaultPromptVersionId,
  listSelectablePromptVersions,
} from "@/lib/edit/overview-prompt-versions";
import { isReciterRejectEnabled } from "@/lib/reciter/client";
import { GrantRecsCard } from "@/components/edit/grant-recs-card";
import { BiosketchTool } from "@/components/edit/biosketch-tool";
import { CvTool } from "@/components/edit/cv-tool";
import { BibliometricsTool } from "@/components/edit/bibliometrics-tool";
import { listSelectableBiosketchPromptVersions } from "@/lib/edit/biosketch-prompt-versions";
import { DEFAULT_GENERATE_MODEL } from "@/lib/llm/models";

/** The model the biosketch route will actually generate on — surfaced to the
 *  privileged cost line in the Services panel. Resolution order matches
 *  `generateBiosketch`. Read once at module load (this is a Server Component). */
const BIOSKETCH_EFFECTIVE_MODEL =
  process.env.BIOSKETCH_GENERATE_MODEL ??
  process.env.OVERVIEW_GENERATE_MODEL ??
  DEFAULT_GENERATE_MODEL;

type AttrKey =
  | "home"
  | "name-title"
  | "email"
  | "photo"
  | "overview"
  | "highlights"
  | "visibility"
  | "publications"
  | "funding"
  | "technologies"
  | "news"
  | "media-highlights"
  | "datasets"
  | "grant-recs"
  | "biosketch"
  | "cv"
  | "bibliometrics"
  | "appointments"
  | "honors"
  | "identifiers-profiles"
  | "education"
  | "coi"
  | "coi-gap"
  | "reporter-profile"
  | "mentees"
  | "mentee-suggestions"
  | "profile-url"
  | "proxy-editors";

type AttrDef = {
  key: AttrKey;
  label: string;
  readonly?: boolean;
  modes: ReadonlyArray<"self" | "superuser">;
};

/** The full attribute set; the rail filters to the actor's visible subset. */
const ATTRIBUTES: ReadonlyArray<AttrDef> = [
  // Task-first landing (vision-round T3.4). Shared with superusers, where it
  // reads as a read-only profile-completeness overview of the target scholar.
  { key: "home", label: "Home", modes: ["self", "superuser"] },
  { key: "name-title", label: "Name & title", readonly: true, modes: ["self", "superuser"] },
  // Email + its Web Directory release audience — read-only (email-visibility
  // SPEC § C). The release code is owned by the Web Directory SOR; this panel
  // only shows the imported state and links out, so it carries no write control.
  { key: "email", label: "Email", readonly: true, modes: ["self", "superuser"] },
  { key: "photo", label: "Photo", readonly: true, modes: ["self", "superuser"] },
  { key: "overview", label: "Overview", modes: ["self", "superuser"] },
  // Highlights (#836, SELF_EDIT_MANUAL_HIGHLIGHTS) — the opt-in manual override
  // of the AI-chosen featured publications. Editable by the scholar OR a
  // superuser (a superuser is unrestricted on the edit surface); the rail item
  // appears only when the loader populated `ctx.highlights` (flag on + self or
  // superuser). Not surfaced to a proxy / unit-admin editor.
  { key: "highlights", label: "Highlights", modes: ["self", "superuser"] },
  { key: "visibility", label: "Visibility", modes: ["self", "superuser"] },
  // Publications — the scholar's confirmed authorships with hide/show + the
  // "Not mine" reject. Editable by the scholar, a proxy / unit-admin (via the
  // self surface), OR a superuser on their behalf (a superuser is unrestricted on
  // the edit surface); writes carry the scholar's cwid and the suppress / revoke /
  // reject routes re-authorize the actor.
  { key: "publications", label: "Publications", modes: ["self", "superuser"] },
  { key: "funding", label: "Funding", modes: ["self", "superuser"] },
  // Available technologies — CTL-sourced (Center for Technology Licensing) and
  // read-only; appears only when the scholar has ≥1 invention (the loader gates
  // it on AVAILABLE_TECHNOLOGIES_SECTION, so the array is empty otherwise). Public
  // info like publications/coi, so it stays visible to proxy / unit-admin too.
  {
    key: "technologies",
    label: "Available technologies",
    readonly: true,
    modes: ["self", "superuser"],
  },
  // News mentions (NEWS_MENTIONS_SECTION) — WCM newsroom articles that mention the
  // scholar, scraped by etl/news. Interactive (hide / "Not me"), like publications;
  // appears only when the scholar has ≥1 published mention (loader-gated).
  { key: "news", label: "News mentions", modes: ["self", "superuser"] },
  // Media highlights (MEDIA_HIGHLIGHTS_SECTION) — press clips from the External
  // Affairs digest (etl/news/clips.ts), approved in /edit/media-highlights-queue.
  // Same hide / "Not me" card as News mentions; appears only when the scholar
  // has ≥1 approved clip (loader-gated).
  { key: "media-highlights", label: "Media highlights", modes: ["self", "superuser"] },
  // Datasets (data-sharing spec, DATA_SHARING_SECTION, #2348) — dataset deposits
  // sourced from public repositories by etl/data-sharing. Interactive (hide/show),
  // like publications; appears only when the scholar has ≥1 deposit (loader-gated).
  { key: "datasets", label: "Datasets", modes: ["self", "superuser"] },
  // Grants for me (GrantRecs Phase 3, SELF_EDIT_GRANT_RECS) — owner-facing
  // funding-opportunity recommendations. Self OR superuser (on the scholar's
  // behalf); never a proxy / unit-admin. Rail item appears only when the flag is on.
  { key: "grant-recs", label: "Grants for me", modes: ["self", "superuser"] },
  // NIH biosketch generator (#917 v5, EDIT_BIOSKETCH_GENERATE) — tool that drafts
  // the narrative prose of a biosketch (Contributions to Science / Personal
  // Statement) as a copy/export artifact. Visible to every actor the generate
  // route authorizes (self, superuser, comms-steward, a granted proxy, an
  // org-unit owner/curator — the shared `authorizeOverviewWrite`), so a delegate
  // can draft it on the scholar's behalf. Grouped with "Grants for me" under the
  // "Services" rail section. Rail item appears only when the flag is on.
  { key: "biosketch", label: "NIH biosketch", modes: ["self", "superuser"] },
  // CV (WCM format) generator (EDIT_CV_EXPORT) — exports the scholar's structured
  // Scholars data (plus POPS enrichment for clinical faculty) as a Word `.docx` in
  // the WCM faculty CV format. Same audience as biosketch (the shared
  // `authorizeOverviewWrite`), so a delegate can generate it on the scholar's
  // behalf. Grouped with the other Tools. Rail item appears only when the flag is on.
  { key: "cv", label: "CV (WCM format)", modes: ["self", "superuser"] },
  // Bibliometrics (EDIT_BIBLIOMETRICS) — a read-only report calculated from the
  // scholar's publications, with a Word download. Same audience as the CV
  // export (`authorizeCvExport`). Rail item appears only when the flag is on.
  { key: "bibliometrics", label: "Bibliometrics", modes: ["self", "superuser"] },
  { key: "appointments", label: "Positions & appointments", modes: ["self", "superuser"] },
  // Honors & distinctions (#1760) — a sibling of Appointments, NOT a sub-card of it.
  // An honor is its own content type with its own profile section; it is not an
  // appointment, and burying it under Appointments made it undiscoverable.
  { key: "honors", label: "Honors & distinctions", modes: ["self", "superuser"] },
  // Identifiers & Profiles — ORCID iD today (confirm the inferred one, or enter it);
  // eRA Commons, Scopus Author ID, and profile links are later cards on the same
  // tab. Owned: the scholar asserts these; no WCM feed does.
  { key: "identifiers-profiles", label: "Identifiers & profiles", modes: ["self", "superuser"] },
  { key: "education", label: "Education", modes: ["self", "superuser"] },
  // Mentees — suppressible (hide/show); corrections route to ITS Support.
  { key: "mentees", label: "Mentees", modes: ["self", "superuser"] },
  // Mentees › From your publications (#2634, SELF_EDIT_MENTEE_SUGGESTIONS) —
  // co-authors who hold a trainee-type appointment, offered for the mentor to
  // add (or dismiss). Self OR superuser; never a proxy / unit-admin (excluded in
  // `attrsForMode`). The rail item appears only when the loader returned rows.
  { key: "mentee-suggestions", label: "Suggested mentees", modes: ["self", "superuser"] },
  // Conflicts of interest — read-only; managed in the Weill Research Gateway.
  { key: "coi", label: "Conflicts of interest", readonly: true, modes: ["self", "superuser"] },
  // From your publications (#SELF_EDIT_COI_GAP_HINT) — a sensitive advisory:
  // relationships named in the scholar's own PubMed competing-interest statements,
  // never a compliance verdict. Originally self-only; now also visible to a
  // superuser (operator decision — trusted, with a UI nag before any action), but
  // NOT to a proxy / unit-admin (excluded in `attrsForMode`). The rail item
  // appears only when there are candidates AND the flag is on.
  {
    key: "coi-gap",
    label: "Disclosed in publications",
    readonly: true,
    modes: ["self", "superuser"],
  },
  // RePORTER "Is this you?" (REPORTER_MATCH_V2) — K=2 PMID-overlap matches the
  // scholar confirms/rejects, plus a revocable confirmed-match history. Self OR a
  // genuine superuser (on their behalf); never a proxy / unit-admin (excluded in
  // `attrsForMode`, like coi-gap). `readonly: true` mirrors the coi-gap advisory
  // (an advisory the scholar acts on, not a free-edit field). The rail item
  // appears only when there are pending candidates OR confirmed history AND the
  // flag is on.
  { key: "reporter-profile", label: "Grant matches", readonly: true, modes: ["self", "superuser"] },
  // Superuser direct-set is always available; the self surface is the request
  // card when `slugRequestEnabled`, else a read-only panel (locked rail item).
  { key: "profile-url", label: "Profile URL", modes: ["self", "superuser"] },
  // Profile editors (#779 + Amendment 4) — the scholar (self) manages their own
  // designees and sees who administers their units; a superuser does so on the
  // scholar's behalf. NOT shown in proxy mode: a proxy can never manage the proxy
  // list (CD-2; excluded in `attrsForMode`).
  { key: "proxy-editors", label: "Profile editors", modes: ["self", "superuser"] },
];

const DEFAULT_ATTR: Record<EditMode, AttrKey> = {
  self: "home",
  superuser: "home",
  proxy: "home",
  "unit-admin": "home",
  comms_steward: "home",
  "read-only": "home",
};

/** The actor surfaces. `proxy` (#779) is a scholar-assigned designee, and
 *  `unit-admin` (Amendment 4) is an org-unit administrator of a unit the scholar
 *  belongs to: both reuse the SELF editable surface (overview + publication
 *  hiding) on the scholar's route, minus the self-only Profile URL request and
 *  the "From your publications" advisory, and neither can manage the proxy list.
 *  `comms_steward` (comms-steward-profile-editing-spec.md §3b) edits any scholar
 *  at SUPERUSER parity MINUS slug + proxy delegation. Visual/interaction polish
 *  is a UI-SPEC deliverable. */
type EditMode = "self" | "superuser" | "proxy" | "unit-admin" | "comms_steward" | "read-only";

/** Whether a mode renders with SUPERUSER editability (overview editable,
 *  publications hideable, generate enabled): the superuser surface itself, and
 *  the `comms_steward` profile editor, which is superuser parity minus slug +
 *  proxy-editors. The child cards collapse to this (`childMode` below).
 *  `read-only` (an observer) is included here too — it sees the same full
 *  content as a superuser, but `EditShell` wraps it `inert` (see
 *  `isContentInert`), so none of that editability is reachable — except the
 *  CV download (`isContentInert`'s "cv" exception). */
function isSuperuserLike(mode: EditMode): boolean {
  return mode === "superuser" || mode === "comms_steward" || mode === "read-only";
}

/** `read-only` (an observer): read-only on every panel — drives `EditShell`'s
 *  banner copy ("viewing … read-only"). True regardless of which attr is
 *  active; see `isContentInert` for the one exception to the `inert` wrap
 *  that backs this up. */
function isReadOnlyMode(mode: EditMode): boolean {
  return mode === "read-only";
}

/**
 * `read-only` (an observer): whether the panel content should be native `inert`
 * (unfocusable/unclickable, still fully visible). ONE exception to
 * `isReadOnlyMode`: the "cv" attr (`CV (WCM format)`), whose "Download CV"
 * button never writes anything (`authorizeCvExport`,
 * `lib/edit/overview-authz.ts` — "nothing is saved to the profile, no version
 * row is persisted") and is something an observer may do. `inert`
 * cascades to every descendant with no way for a nested element to opt back
 * in, so the only way to keep that one button clickable is to not wrap the
 * "cv" panel in `inert` at all — there is nothing else on that panel to
 * protect. The banner still reads "read-only" there (`isReadOnlyMode` above),
 * since downloading a CV doesn't change the profile either.
 */
function isContentInert(mode: EditMode, activeKey: AttrKey): boolean {
  // "bibliometrics" joins it for the same reason: the panel only reads, and its
  // "More" toggles and Word download must stay usable for an observer.
  return mode === "read-only" && activeKey !== "cv" && activeKey !== "bibliometrics";
}

/** The attribute set visible for a mode, before flag/candidate filtering.
 *  `proxy` and `unit-admin` mirror `self` minus `profile-url` (slug is
 *  self/superuser-only — neither can request a slug for the scholar), `coi-gap`
 *  (self-only advisory; the loader returns no candidates for them anyway), and
 *  `proxy-editors` (only the scholar/superuser manages designees — CD-2).
 *  `comms_steward` mirrors `superuser` minus `profile-url` (slug is out of scope,
 *  §3b) and `proxy-editors` (delegation = "adding/removing users", out of scope). */
function attrsForMode(mode: EditMode): AttrDef[] {
  if (mode === "proxy" || mode === "unit-admin") {
    return ATTRIBUTES.filter(
      (a) =>
        a.modes.includes("self") &&
        a.key !== "profile-url" &&
        a.key !== "coi-gap" &&
        a.key !== "reporter-profile" && // self/superuser-only advisory, like coi-gap
        a.key !== "mentee-suggestions" && // #2634 — self/superuser-only, like coi-gap
        a.key !== "proxy-editors", // a proxy / unit admin can never manage the proxy list (CD-2)
    );
  }
  if (mode === "comms_steward") {
    return ATTRIBUTES.filter(
      (a) =>
        a.modes.includes("superuser") &&
        a.key !== "profile-url" && // slug — out of the steward's scope (§3b)
        a.key !== "proxy-editors", // delegation — out of the steward's scope (§3b)
    );
  }
  // `read-only` (an observer) sees the FULL superuser attribute set, unfiltered —
  // "see all the other content" (issue body) — since every write affordance is
  // `inert` regardless of which panel it's on, there is no per-attribute reason
  // to hold anything back the way comms_steward's narrower scope does.
  if (mode === "read-only") {
    return ATTRIBUTES.filter((a) => a.modes.includes("superuser"));
  }
  return ATTRIBUTES.filter((a) => a.modes.includes(mode));
}

/**
 * Self-mode rail grouping + editability tier (vision-round T2.2). Leads with
 * what the scholar can actually change, then groups the rest under their system
 * of record so "what can I edit?" is answerable without clicking all nine items.
 * In the CLASSIC layout (flag off) superuser mode keeps a flat rail — its
 * editability differs (Overview is read-only, Profile URL is direct-set), so these
 * self labels would mislead. The restructured rail (above) instead unifies every
 * surface and reframes "Yours to edit" → "Profile content" for edit-for-others.
 */
const SELF_RAIL_ORDER: ReadonlyArray<AttrKey> = [
  // "Yours to edit" group (owned).
  "home",
  "overview",
  "highlights",
  "visibility",
  "proxy-editors",
  // "From WCM systems" group — ordered per operator request. (Profile URL is
  // owned ⇒ joins "Yours to edit" only when the slug-request flag is on;
  // gated/read-only it leads the WCM group.)
  "profile-url",
  "name-title",
  "email",
  "photo",
  "appointments",
  "honors",
  "identifiers-profiles",
  "education",
  "publications",
  "funding",
  "reporter-profile",
  // Available technologies sits right after the Funding block. It follows
  // "reporter-profile" (Funding's nested sub-view) rather than sitting between
  // them, so that sub-view keeps nesting under Funding, not under this flat item.
  "technologies",
  "news",
  "media-highlights",
  "datasets",
  "mentees",
  "mentee-suggestions",
  "coi",
  "coi-gap",
  // "Services" group — owner-facing tools (#917 v5/v6), rendered LAST per operator
  // request (#917 v6 §1). Each item is flag-gated, so the "Services" header renders
  // only when at least one tool is enabled. Group order is first-appearance in this
  // array (`attribute-rail.tsx` `groupItems`), so these two keys position the header.
  "biosketch",
  "grant-recs",
  "cv",
  "bibliometrics",
];
const SELF_RAIL_KIND: Record<AttrKey, RailKind> = {
  home: "owned",
  overview: "owned",
  highlights: "owned",
  visibility: "owned",
  "proxy-editors": "owned",
  "profile-url": "owned",
  publications: "sourced",
  funding: "sourced",
  // Read-only, CTL-owned — same kind as the other SOR-owned read-only items (coi).
  technologies: "readonly",
  // "sourced": WCM feed populates it, but the scholar can curate (hide / "Not me"),
  // exactly like publications/funding — not "readonly" (CTL) or "owned" (honors).
  news: "sourced",
  "media-highlights": "sourced",
  // "sourced": etl/data-sharing feeds it, scholar can hide own row — like publications/news.
  datasets: "sourced",
  "reporter-profile": "readonly",
  // "Services" group (#917 v5) — owner-facing tools, distinct from sourced data.
  "grant-recs": "service",
  biosketch: "service",
  cv: "service",
  bibliometrics: "service",
  appointments: "sourced",
  // Honors (#1760) — "owned", NOT "sourced": no WCM feed writes this table. Every
  // row is entered by the scholar or a curator on /edit. (Appointments is
  // "sourced" because ED feeds that tab; honors has no such feed.)
  honors: "owned",
  "identifiers-profiles": "owned",
  education: "sourced",
  mentees: "sourced",
  "mentee-suggestions": "sourced",
  "name-title": "readonly",
  email: "readonly",
  photo: "readonly",
  coi: "readonly",
  "coi-gap": "readonly",
};
const SELF_RAIL_GROUP = {
  owned: "Yours to edit",
  service: "Services",
  sourced: "From WCM systems",
  readonly: "From WCM systems",
} as const;

// --- Restructured rail (SELF_EDIT_RAIL_RESTRUCTURE) ---------------------------
// Same items as the classic rails — only the order / grouping / labels move. When
// the flag is on this layout applies to EVERY edit surface (self, proxy,
// unit-admin, superuser, comms_steward) so self and edit-for-others share one set
// of section groupings; "Yours to edit" reframes to "Profile content" for anyone
// editing on the scholar's behalf.
// Home floats to the top; "Yours to edit" narrows to authored content (Overview,
// Highlights); the sourced data gathers under one "From WCM records" header (no
// sub-labels); the generators become "Tools"; and the administrative controls
// (Visibility, Profile editors, Profile URL) move into a dedicated "Settings" group.
// Group order follows first appearance in RAIL_V2_ORDER ("" floating → Yours to edit
// → From WCM records → Tools → Settings).
const RAIL_V2_WCM_GROUP = "From WCM records";

const RAIL_V2_ORDER: ReadonlyArray<AttrKey> = [
  "home",
  "overview",
  "highlights",
  "name-title",
  "email",
  "photo",
  "appointments",
  "honors",
  "identifiers-profiles",
  "education",
  "publications",
  "funding",
  "reporter-profile",
  // After the Funding block (see SELF_RAIL_ORDER) — kept out from between Funding
  // and its nested "reporter-profile" sub-view so that nesting survives.
  "technologies",
  "news",
  "media-highlights",
  "datasets",
  "mentees",
  "mentee-suggestions",
  "coi",
  "coi-gap",
  "biosketch",
  "grant-recs",
  "cv",
  "bibliometrics",
  "visibility",
  "proxy-editors",
  "profile-url",
];

const RAIL_V2_PLACEMENT: Record<AttrKey, { group: string }> = {
  home: { group: "" },
  overview: { group: "Yours to edit" },
  highlights: { group: "Yours to edit" },
  "name-title": { group: RAIL_V2_WCM_GROUP },
  email: { group: RAIL_V2_WCM_GROUP },
  photo: { group: RAIL_V2_WCM_GROUP },
  appointments: { group: RAIL_V2_WCM_GROUP },
  // "Yours to edit", not the WCM group — no feed carries honors; the whole point
  // of the table is the distinctions WCM does not publish.
  honors: { group: "Yours to edit" },
  "identifiers-profiles": { group: "Yours to edit" },
  education: { group: RAIL_V2_WCM_GROUP },
  publications: { group: RAIL_V2_WCM_GROUP },
  funding: { group: RAIL_V2_WCM_GROUP },
  technologies: { group: RAIL_V2_WCM_GROUP },
  news: { group: RAIL_V2_WCM_GROUP },
  "media-highlights": { group: RAIL_V2_WCM_GROUP },
  datasets: { group: RAIL_V2_WCM_GROUP },
  "reporter-profile": { group: RAIL_V2_WCM_GROUP },
  mentees: { group: RAIL_V2_WCM_GROUP },
  "mentee-suggestions": { group: RAIL_V2_WCM_GROUP },
  coi: { group: RAIL_V2_WCM_GROUP },
  "coi-gap": { group: RAIL_V2_WCM_GROUP },
  biosketch: { group: "Tools" },
  "grant-recs": { group: "Tools" },
  cv: { group: "Tools" },
  bibliometrics: { group: "Tools" },
  visibility: { group: "Settings" },
  "proxy-editors": { group: "Settings" },
  "profile-url": { group: "Settings" },
};

// Per-group one-line descriptions for the restructured rail, surfaced via an
// info button beside the group header (see attribute-rail.tsx / group-info-button.tsx).
// "Yours to edit" and its third-person "Profile content" reframe are
// self-explanatory and carry no note.
const RAIL_V2_GROUP_META: Record<string, { description?: string; locked?: boolean }> = {
  [RAIL_V2_WCM_GROUP]: {
    description:
      "Sourced from WCM. Show, hide, or flag here — corrections happen in the source system.",
    // Everything under this header is managed at its source: the rail says so with a lock
    // beside the label, rather than leaving it to be inferred from which group an item is in.
    locked: true,
  },
  Tools: { description: "Generators that produce an artifact to use elsewhere." },
  Settings: { description: "Profile administration." },
};

/**
 * Superuser rail order — kept flat (no "Yours to edit" / "From WCM systems"
 * grouping: superuser editability differs from self, so those labels would
 * mislead). Home leads as the completeness landing; Profile URL sits at the top
 * of the attributes per operator request. Publications is present (a superuser
 * manages pubs on the scholar's behalf); the COI-gap advisory remains self-only
 * (a deliberate privacy carve-out — see the dismiss route), so it is absent here.
 */
const SUPERUSER_RAIL_ORDER: ReadonlyArray<AttrKey> = [
  "home",
  "profile-url",
  "name-title",
  "email",
  "photo",
  "overview",
  // Highlights follows Overview (mirrors the self rail); appears only when the
  // loader populated `ctx.highlights` (#836, flag on).
  "highlights",
  "visibility",
  "proxy-editors",
  "funding",
  "reporter-profile",
  // After the Funding block — placed after "reporter-profile" (Funding's nested
  // sub-view) so that sub-view keeps nesting under Funding.
  "technologies",
  "news",
  "media-highlights",
  "datasets",
  "grant-recs",
  "biosketch",
  "cv",
  "bibliometrics",
  "appointments",
  "honors",
  "identifiers-profiles",
  "education",
  // Publications — now a superuser surface too (#836 follow-on); the scholar's
  // authorships with hide/show + reject, acted on the scholar's behalf.
  "publications",
  "mentees",
  // #2634 — nested under Mentees; present only when the loader returned rows.
  "mentee-suggestions",
  "coi",
  // COI-gap advisory — superuser-visible too (operator decision), with a UI nag.
  // Present only when there are candidates AND the flag is on.
  "coi-gap",
];

export type EditPageProps = {
  ctx: EditContext;
  mode?: EditMode;
  /** The selected attribute from `?attr=`; falls back to the mode's default. */
  attr?: string;
  /** Whether the self "Profile URL" request card is enabled (#497 PR-3,
   *  `SELF_EDIT_SLUG_REQUEST`). Off ⇒ the self Profile URL panel is read-only
   *  (current URL + "custom URLs aren't available yet", T3.6) and its rail item
   *  is locked; on ⇒ the request form. The superuser direct-set card is
   *  unaffected. */
  slugRequestEnabled?: boolean;
  /** The scholar's latest `SlugRequest` (self mode only), seeding the request
   *  card's state machine. `null` when they have never filed one. */
  latestSlugRequest?: SlugRequestSummary | null;
  /** Self mode only: the viewer is a superuser, so the shell shows a link
   *  across to the Profiles roster. Forwarded to `EditShell`. */
  canBrowseProfiles?: boolean;
  /** Unit-admin mode only (dwd2001 bug #7): whether the org-unit administrator
   *  editing this scholar satisfies the profiles-tab predicate
   *  (`TAB_PREDICATES.profiles`, `lib/edit/console-tabs.server.ts`) — gates
   *  the same navigable "Profiles / {name}" breadcrumb superuser mode always
   *  gets, in place of the flat, non-navigable label a unit admin got before.
   *  The server page computes this via `loadConsoleTabs(session, db.read)`
   *  and forwards it verbatim to `EditShell`'s `profilesNavVisible`. Default
   *  `false` keeps the flat label for any other mode (proxy has no roster to
   *  return to at all, and self/superuser never read this prop). */
  profilesNavVisible?: boolean;
  /** Self mode only: a pre-built console tab strip (the shared `AdminSubnav`)
   *  for a superuser / comms_steward, rendered by `EditShell` in place of the
   *  minimal self-edit sub-nav. Built by the `/edit` page (which holds the
   *  session + role verdicts) and forwarded opaquely. */
  consoleNav?: React.ReactNode;
  /** Self mode only: org units the viewer may also curate (#753), surfaced on
   *  the Home panel. Empty for most scholars. */
  manageableUnits?: ManageableUnit[];
  /** The scholar's current proxy-editor grants (#779), for the "Profile editors"
   *  panel in self / superuser mode. `null` ⇒ the panel renders nothing (e.g.
   *  proxy mode, where it is not even in the rail). */
  proxyEditors?: ProxyRow[] | null;
  /** Org-unit administrators who can also edit this scholar (Amendment 4 P3),
   *  shown as the read-only "Org-unit administrators" group inside the Profile
   *  editors panel. `null`/absent ⇒ the group is not rendered (proxy/unit-admin
   *  mode, where the panel is absent from the rail). */
  unitAdminEditors?: UnitAdminEditorRow[] | null;
  /** Unit-admin mode only (Amendment 4): the unit through which the viewer
   *  administers this scholar, for the header's "Editing as {unit} administrator" pill.
   *  `null`/absent in every other mode. */
  unitAdminBanner?: {
    unitKind: "department" | "division" | "center" | "institution";
    unitName: string;
  } | null;
  /** Overrides the header's role pill text (`EditShell`'s `actorLabel`): a
   *  content editor edits in unit-admin mode with no conferring unit. */
  actorLabel?: string;
  /** Overrides the unit-admin note under the header (`EditShell`'s `actorNote`). */
  actorNote?: string;
  /** Self mode only: whether to mount the live ReCiter pending-articles nudge
   *  (`SELF_EDIT_RECITER_PENDING_HINT`). True only for a genuine, non-impersonating
   *  self viewer with the flag on; when true the Publications card + Home teaser
   *  lazily client-fetch `/api/edit/reciter-pending`. Off (default) ⇒ no fetch. */
  reciterPendingEnabled?: boolean;
  /** Whether Home lists this scholar's open myHelpdesk tickets (#520): on exactly
   *  when `REQUEST_CHANGE_SERVICENOW` files them. Off (default) ⇒ no fetch. */
  openRequestsEnabled?: boolean;
  /** `SELF_EDIT_ORCID_SUGGESTION`: the Identifiers & Profiles tab is in the rail and
   *  the home row / Name & Title point into it; off → both hand off to ReCiter
   *  Manage Profile as before and the tab is absent. */
  orcidTabEnabled?: boolean;
  /** `SELF_EDIT_PROFILE_LINKS` (#2699): the External Profiles card is on the
   *  Identifiers & Profiles tab, and the tab is in the rail on this flag alone
   *  (independent of the ORCID kill switch). */
  profileLinksEnabled?: boolean;
  /** `ORCID_CONNECT` (#3115): the ORCID card offers "Connect your ORCID iD" to the scholar themselves. */
  orcidConnectEnabled?: boolean;
  /** "See the evidence" on the ORCID card; null = the viewer cannot open that page. */
  orcidEvidenceHref?: string | null;
  /** GrantRecs Phase 3 (`SELF_EDIT_GRANT_RECS`): whether the "Grants for me"
   *  rail item + panel are surfaced. Computed by the server page (env flag) and
   *  threaded in like the other feature gates; self + superuser only. */
  grantRecsEnabled?: boolean;
  /** #1609 — whether the "Grants for me" rows carry Save / Not relevant and
   *  apply the scholar's feedback. The server page computes it as
   *  `SELF_EDIT_GRANT_RECS && (genuine self || genuine superuser)`, the actor
   *  rule `/api/edit/grant-recs/feedback` re-enforces. Off ⇒ read-only list. */
  grantRecsFeedbackEnabled?: boolean;
  /** #917 v5 (`EDIT_BIOSKETCH_GENERATE`): whether the "NIH biosketch" Services
   *  rail item + panel are surfaced. Computed by the server page (env flag) and
   *  threaded in like grantRecsEnabled. Surfaced to every actor the generate
   *  route authorizes (self, superuser, comms-steward, proxy, unit-admin). */
  biosketchEnabled?: boolean;
  /** `EDIT_CV_EXPORT`: whether the "CV (WCM format)" Tools rail item + panel
   *  surface. Computed by the server page (env flag) and threaded in like
   *  biosketchEnabled. Surfaced to every actor the generate route authorizes
   *  (self, superuser, comms-steward, proxy, unit-admin — the shared
   *  `authorizeOverviewWrite`). */
  cvEnabled?: boolean;
  /** `EDIT_BIBLIOMETRICS`: whether the "Bibliometrics" Tools rail item + panel
   *  surface. Computed by the server page (env flag), like cvEnabled. */
  bibliometricsEnabled?: boolean;
  /** `SELF_EDIT_RAIL_RESTRUCTURE`: when on, the self / proxy / unit-admin rail
   *  uses the restructured layout (floating Home, content-only "Yours to edit",
   *  "From WCM records" with Identity/Records sub-headers, "Tools", and a
   *  "Settings" group for the admin controls). Off ⇒ the classic two-group rail.
   *  Purely presentational; the superuser rail is unaffected either way. */
  railRestructureEnabled?: boolean;
};

/**
 * Which attributes the rail shows for an actor + flag state. Self mode keeps
 * Profile URL in the rail even when the slug-request flag is off — it just
 * becomes a read-only panel (current URL + "custom URLs aren't available yet",
 * vision-round T3.6) instead of being dropped. Exported so the server pages can
 * canonicalize an invalid `?attr` without re-deriving this list (T1.13).
 */
export function visibleAttrKeys(
  mode: EditMode,
  slugRequestEnabled: boolean,
  hasCoiGap = false,
  hasHighlights = false,
  grantRecsEnabled = false,
  biosketchEnabled = false,
  cvEnabled = false,
  hasReporterProfile = false,
  hasTechnologies = false,
  hasNews = false,
  hasDatasets = false,
  hasMenteeSuggestions = false,
  orcidTabEnabled = false,
  profileLinksEnabled = false,
  // Last on purpose: callers and tests pass these positionally.
  hasMediaHighlights = false,
  bibliometricsEnabled = false,
): AttrKey[] {
  void slugRequestEnabled; // Profile URL is always present now (read-only when off).
  return (
    attrsForMode(mode)
      // GrantRecs Phase 3 — "Grants for me" appears on the self / superuser surfaces
      // (never proxy / unit-admin). A genuine superuser ALWAYS sees it as a QA lens,
      // independent of SELF_EDIT_GRANT_RECS, so the recommendations can be inspected
      // per scholar before the owner-facing flag is flipped on for users. Self /
      // comms_steward still require the flag.
      .filter(
        (a) =>
          a.key !== "grant-recs" ||
          mode === "superuser" ||
          (grantRecsEnabled && (mode === "self" || isSuperuserLike(mode))),
      )
      // #917 v5 — "NIH biosketch" appears only when EDIT_BIOSKETCH_GENERATE is on.
      // Visible to EVERY actor the generate route already authorizes (the shared
      // `authorizeOverviewWrite`: self, superuser, comms-steward, a granted proxy,
      // and an org-unit owner/curator). `attrsForMode` already keeps biosketch for
      // all five surfaces, so the flag is the only remaining gate — unlike
      // grant-recs, which stays self / superuser only.
      .filter((a) => a.key !== "biosketch" || biosketchEnabled)
      // EDIT_CV_EXPORT — "CV (WCM format)" appears only when the flag is on. Same
      // every-authorized-actor gate as biosketch (`attrsForMode` keeps "cv" for all
      // five surfaces), so the flag is the only remaining filter.
      .filter((a) => a.key !== "cv" || cvEnabled)
      // EDIT_BIBLIOMETRICS — same every-authorized-actor gate as "cv".
      .filter((a) => a.key !== "bibliometrics" || bibliometricsEnabled)
      // The "From your publications" item only exists when there are candidates to
      // show — an empty panel is never surfaced, and an `?attr=coi-gap` with zero
      // candidates canonicalizes away (the page redirects to bare /edit) rather
      // than rendering an empty panel or 404-looping. (proxy drops it outright.)
      .filter((a) => a.key !== "coi-gap" || hasCoiGap)
      // RePORTER "Is this you?" — present only when the loader returned pending
      // candidates OR confirmed history (flag on + self/superuser). Off ⇒ dropped
      // from both the rail and the valid-attr set, so the feature is fully dark.
      .filter((a) => a.key !== "reporter-profile" || hasReporterProfile)
      // #836 — Highlights appears only when the loader populated `ctx.highlights`
      // (flag on + genuine self). Off ⇒ dropped from both the rail and the valid-
      // attr set, so the feature is fully dark.
      .filter((a) => a.key !== "highlights" || hasHighlights)
      // Available technologies appears only when the scholar has ≥1 CTL invention
      // (the loader populates them behind AVAILABLE_TECHNOLOGIES_SECTION). Empty ⇒
      // dropped from the rail and the valid-attr set, so `?attr=technologies`
      // canonicalizes away rather than rendering an empty panel.
      .filter((a) => a.key !== "technologies" || hasTechnologies)
      // News mentions appear only when the scholar has ≥1 published mention
      // (loader-gated on NEWS_MENTIONS_SECTION). Empty ⇒ dropped from the rail and
      // the valid-attr set, so `?attr=news` canonicalizes away.
      .filter((a) => a.key !== "news" || hasNews)
      // Media highlights — same rule, on approved clips (MEDIA_HIGHLIGHTS_SECTION).
      .filter((a) => a.key !== "media-highlights" || hasMediaHighlights)
      // Datasets appear whenever the scholar has ≥1 deposit — even while the
      // public section is dark (HiddenSectionBanner says so). Empty ⇒ dropped
      // from the rail and the valid-attr set, so `?attr=datasets` canonicalizes
      // away.
      .filter((a) => a.key !== "datasets" || hasDatasets)
      // #2634 — "Mentees › From your publications" exists only when the loader
      // returned rows (flag on + self/superuser); `?attr=mentee-suggestions`
      // with none canonicalizes away.
      .filter((a) => a.key !== "mentee-suggestions" || hasMenteeSuggestions)
      .filter((a) => a.key !== "identifiers-profiles" || orcidTabEnabled || profileLinksEnabled)
      .map((a) => a.key)
  );
}

export function EditPage({
  ctx,
  mode = "self",
  attr,
  slugRequestEnabled = false,
  latestSlugRequest = null,
  canBrowseProfiles = false,
  profilesNavVisible = false,
  consoleNav,
  manageableUnits = [],
  proxyEditors = null,
  unitAdminEditors = null,
  unitAdminBanner = null,
  actorLabel,
  actorNote,
  reciterPendingEnabled = false,
  openRequestsEnabled = false,
  orcidTabEnabled = false,
  profileLinksEnabled = false,
  orcidConnectEnabled = false,
  orcidEvidenceHref = null,
  grantRecsEnabled = false,
  grantRecsFeedbackEnabled = false,
  biosketchEnabled = false,
  cvEnabled = false,
  bibliometricsEnabled = false,
  railRestructureEnabled = false,
}: EditPageProps) {
  // "From your publications" is conditionally present: self OR superuser, and only
  // when the loader returned candidates (the loader per surface enforces who may
  // load them + the flag, so a non-empty array here already implies an allowed
  // actor). Drop it from the visible set otherwise so it appears in neither the
  // rail nor the valid-attr set — an empty panel is never surfaced.
  // The rail item surfaces when there is High-active work OR settled history to
  // revisit (Reviewed). A Medium-only group does NOT surface the item — it lives
  // inside the High panel's lower-confidence expander, never as its own entry.
  const hasCoiGap =
    (mode === "self" || isSuperuserLike(mode)) &&
    (ctx.unmatchedPubmedCoi.length > 0 || ctx.unmatchedPubmedCoiReviewed.length > 0);
  // #836 — Highlights is present only when the loader populated `ctx.highlights`
  // (flag on + self or superuser). The loader (per surface) enforces who may load
  // it — self on `/edit`, self or superuser on `/edit/scholar/[cwid]`, never a
  // proxy / unit-admin — so a non-null value here already implies an allowed actor.
  // A content editor edits in unit-admin mode and IS loaded (its read session's
  // steward grant), so unit-admin is admitted here; a real unit admin never is.
  const hasHighlights =
    (mode === "self" || isSuperuserLike(mode) || mode === "unit-admin") && ctx.highlights !== null;
  // RePORTER "Is this you?" — present for self OR superuser when the loader (per
  // surface) returned pending candidates OR confirmed history. The loader gates
  // who may load + the flag, so a non-empty array here already implies an allowed
  // actor. Pending nags; a confirmed-only history still surfaces the item (to
  // revoke), without a count badge.
  const hasReporterProfile =
    (mode === "self" || isSuperuserLike(mode)) &&
    (ctx.reporterProfileCandidates.length > 0 || ctx.reporterProfileConfirmed.length > 0);
  // #2634 — "Mentees › From your publications" is present for self OR superuser
  // when the loader returned ANY row (active or dismissed — a dismissed-only
  // history still surfaces the item, to restore). The rail badge and the
  // Mentees-tab pointer count only ACTIVE (non-dismissed) rows.
  const hasMenteeSuggestions =
    (mode === "self" || isSuperuserLike(mode)) &&
    ctx.menteeSuggestions.length + ctx.frtMentees.length > 0;
  const activeMenteeSuggestions = activeMenteeSuggestionCount(ctx);
  // Available technologies — CTL is the SOR and the row is public info (visible to
  // every edit mode, like publications/coi), so the ONLY gate is "has ≥1 invention".
  // The loader already gates the array on AVAILABLE_TECHNOLOGIES_SECTION, so a
  // non-empty array here means the flag is on and the scholar has inventions.
  const hasTechnologies = ctx.technologies.length > 0;
  // News mentions / Media highlights — shown whenever the section is on, even with
  // no stories, so one can be added ("Add a story"); older fixtures without
  // `newsSectionsOn` keep the ≥1-mention rule.
  const hasNews = (ctx.news.length > 0 || !!ctx.newsSectionsOn?.news);
  const hasMediaHighlights = (ctx.mediaHighlights.length > 0 || !!ctx.newsSectionsOn?.clips);
  // Datasets — present whenever the scholar has ≥1 deposit (not flag-gated in
  // /edit; the public section's state shows in HiddenSectionBanner).
  const hasDatasets = ctx.datasets.length > 0;
  // GrantRecs Phase 3 — "Grants for me" shows on self / superuser surfaces. A genuine
  // superuser ALWAYS sees it (QA lens, flag-independent) so the recommendations can be
  // judged per scholar while the owner-facing SELF_EDIT_GRANT_RECS stays off for users;
  // self / comms_steward still require the flag (the server page threads it).
  const showGrantRecs =
    mode === "superuser" || (grantRecsEnabled && (mode === "self" || isSuperuserLike(mode)));
  // #917 v5 — the "NIH biosketch" Services item shows on every surface the
  // generate route authorizes (self, superuser, comms-steward, proxy, unit-admin
  // — the shared `authorizeOverviewWrite`), gated only by EDIT_BIOSKETCH_GENERATE
  // (the server page computes + threads it). The cost line stays superuser-only
  // and version selection stays superuser / unit-admin (see the panel render).
  const showBiosketch = biosketchEnabled;
  // EDIT_CV_EXPORT — the "CV (WCM format)" Tools item shows on every surface the
  // generate route authorizes (the shared `authorizeOverviewWrite`), gated only by
  // the flag (the server page computes + threads it), mirroring biosketch.
  const showCv = cvEnabled;
  const visible = attrsForMode(mode)
    .filter((a) => a.key !== "coi-gap" || hasCoiGap)
    .filter((a) => a.key !== "reporter-profile" || hasReporterProfile)
    .filter((a) => a.key !== "mentee-suggestions" || hasMenteeSuggestions)
    .filter((a) => a.key !== "identifiers-profiles" || orcidTabEnabled || profileLinksEnabled)
    .filter((a) => a.key !== "highlights" || hasHighlights)
    .filter((a) => a.key !== "grant-recs" || showGrantRecs)
    .filter((a) => a.key !== "biosketch" || showBiosketch)
    .filter((a) => a.key !== "cv" || showCv)
    .filter((a) => a.key !== "bibliometrics" || bibliometricsEnabled)
    .filter((a) => a.key !== "technologies" || hasTechnologies)
    .filter((a) => a.key !== "news" || hasNews)
    .filter((a) => a.key !== "media-highlights" || hasMediaHighlights)
    .filter((a) => a.key !== "datasets" || hasDatasets);
  // A proxy (#779) and a unit admin (Amendment 4) reuse the SELF rail/cards on
  // the scholar's route (D4). Treated like self for layout; the distinct chrome
  // (banner, breadcrumb, no account menu) is the shell's job.
  const selfLike = mode === "self" || mode === "proxy" || mode === "unit-admin";
  const active: AttrDef =
    visible.find((a) => a.key === attr) ??
    visible.find((a) => a.key === DEFAULT_ATTR[mode]) ??
    visible[0];
  const hiddenSection = sectionVisibility(active.key, ctx.scholar.hiddenSections);

  // Profile URL is "owned" when the scholar can request a slug, "readonly" when
  // the flag is off (the panel shows their current URL but no request form).
  const railKindFor = (k: AttrKey): RailKind =>
    k === "profile-url" && mode === "self" && !slugRequestEnabled ? "readonly" : SELF_RAIL_KIND[k];

  // The quiet rail count badge: High-active COI-gap relationships, or PENDING
  // RePORTER matches awaiting an answer. 0 → undefined so an item with only
  // settled history (Reviewed / confirmed-only) shows without a "0" badge.
  const railCount = (k: AttrKey): number | undefined => {
    if (k === "coi-gap") return ctx.unmatchedPubmedCoi.length || undefined;
    if (k === "reporter-profile") return ctx.reporterProfileCandidates.length || undefined;
    if (k === "mentee-suggestions") return activeMenteeSuggestions || undefined;
    return undefined;
  };

  // Sub-view rail items that nest (indented) under the preceding sourced panel
  // rather than reading as flat siblings: "From your publications" under
  // Conflicts of Interest, and "Is this you?" under Funding. Each immediately
  // follows its parent in every *_RAIL_ORDER and shares its rail group.
  const isNestedSubview = (k: AttrKey) =>
    k === "coi-gap" || k === "reporter-profile" || k === "mentee-suggestions";

  const railItems: RailItem[] = railRestructureEnabled
    ? RAIL_V2_ORDER.flatMap((k) => {
        const a = visible.find((v) => v.key === k);
        if (!a) return [];
        const kind = railKindFor(k);
        const placement = RAIL_V2_PLACEMENT[k];
        // Reframe the authored-content group to third-person for a proxy /
        // unit-admin editing on the scholar's behalf (mirrors the classic rail).
        const group =
          placement.group === "Yours to edit" && mode !== "self"
            ? "Profile content"
            : placement.group;
        // §7.4 — the advisory's nav label describes the thing, not the source or
        // viewer ("Disclosed in publications"), so it reads the same for the
        // scholar and a superuser editing on their behalf.
        const label = a.label;
        return [
          {
            key: a.key,
            label,
            readonly: a.readonly,
            kind,
            group,
            // Home floats at the top of the rail with a leading Home glyph.
            icon: a.key === "home" ? "home" : undefined,
            // "From your publications" nests under Conflicts of Interest.
            child: isNestedSubview(a.key),
            // High-active count ONLY; 0 → undefined so a Reviewed-only history
            // shows the item without a "0" badge.
            count: railCount(a.key),
          },
        ];
      })
    : selfLike
      ? SELF_RAIL_ORDER.flatMap((k) => {
          const a = visible.find((v) => v.key === k);
          if (!a) return [];
          const kind = railKindFor(k);
          return [
            {
              key: a.key,
              label: a.label,
              readonly: a.readonly,
              kind,
              // "Yours to edit" is first-person — a proxy / unit-admin edits on
              // the scholar's behalf, so reframe the owned rail group to the
              // third-person "Profile content" the home board uses (#955 #10).
              group:
                mode !== "self" && kind === "owned" ? "Profile content" : SELF_RAIL_GROUP[kind],
              // "From your publications" nests under Conflicts of Interest (it
              // immediately follows "coi" in SELF_RAIL_ORDER) rather than reading
              // as a flat sibling — it is a sub-view of COI, not its own SOR.
              child: isNestedSubview(a.key),
              // A quiet count of High-tier relationships still worth reviewing.
              // The badge is the High-active count ONLY — Medium and Reviewed are
              // excluded — and 0 coerces to undefined so the item can appear for a
              // Reviewed-only history without showing a "0" badge.
              count: railCount(a.key),
            },
          ];
        })
      : SUPERUSER_RAIL_ORDER.flatMap((k) => {
          const a = visible.find((v) => v.key === k);
          if (!a) return [];
          // §7.4 — viewer-neutral nav label ("Disclosed in publications"), same
          // for self and superuser.
          const label = a.label;
          // Like the self rail, the advisory nests under Conflicts of Interest
          // (it immediately follows "coi" in SUPERUSER_RAIL_ORDER) rather than
          // reading as a flat sibling — it is a sub-view of COI, not its own SOR.
          return [
            {
              key: a.key,
              label,
              readonly: a.readonly,
              child: isNestedSubview(a.key),
              // High-active count ONLY (Medium + Reviewed excluded); 0 → undefined
              // so a Reviewed-only history shows the item without a "0" badge.
              count: railCount(a.key),
            },
          ];
        });
  // Per-group descriptions apply to the restructured rail on every edit surface
  // (self / proxy / unit-admin / superuser / comms_steward); the classic self rail
  // and the flat superuser rail render header-only (undefined ⇒ no change).
  const railGroupMeta = railRestructureEnabled ? RAIL_V2_GROUP_META : undefined;
  // Self edits at "/edit"; superuser and proxy edit a named scholar at
  // "/edit/scholar/<cwid>" (a proxy is never on their own /edit).
  const basePath = mode === "self" ? "/edit" : `/edit/scholar/${ctx.scholar.cwid}`;
  const scholarName = ctx.scholar.preferredName;

  return (
    <EditShell
      // The shell chrome (breadcrumb back to Profiles + the role pill) is
      // the same a superuser sees — a comms_steward reaches this editor from the
      // same roster and edits in an administrative capacity, and an observer
      // reads the same content read-only, so both reuse superuser chrome
      // rather than add bespoke chrome. `readOnly` (below) is what actually
      // makes the observer's copy of that chrome non-editable.
      mode={mode === "comms_steward" || mode === "read-only" ? "superuser" : mode}
      readOnly={isReadOnlyMode(mode)}
      contentInert={isContentInert(mode, active.key)}
      scholarName={scholarName}
      railItems={railItems}
      activeAttr={active.key}
      basePath={basePath}
      railGroupMeta={railGroupMeta}
      previewHref={profilePath(ctx.scholar.slug)}
      // History visibility == edit access, so every mode gets the link; the
      // route is always `/edit/scholar/[cwid]/history` (self resolves via the
      // gate's isSelf branch), never the bare `/edit`. (#955)
      historyHref={`/edit/scholar/${ctx.scholar.cwid}/history`}
      // Identity header (design round 3): the shell renders it for edit-for-others
      // only (self mode ignores it). Same name builder as the public profile h1.
      identity={{
        cwid: ctx.scholar.cwid,
        name: formatPublishedName(scholarName, ctx.scholar.postnominal, ctx.scholar.roleCategory),
        title: ctx.scholar.primaryTitle,
        institution: ctx.scholar.primaryOrgCode
          ? institutionDisplayName(ctx.scholar.primaryOrgCode)
          : null,
      }}
      account={mode === "self" ? { slug: ctx.scholar.slug, preferredName: scholarName } : undefined}
      canBrowseProfiles={canBrowseProfiles}
      profilesNavVisible={profilesNavVisible}
      consoleNav={consoleNav}
      unitAdmin={unitAdminBanner ?? undefined}
      actorLabel={actorLabel}
      actorNote={actorNote}
    >
      {hiddenSection && (
        <HiddenSectionBanner
          // Remount per attr so a just-shown Undo line never carries to the next panel.
          key={active.key}
          cwid={ctx.scholar.cwid}
          hidden={hiddenSection.hidden}
          canShow={mode === "self" || mode === "superuser" || mode === "comms_steward"}
          thirdPerson={mode !== "self"}
          show={hiddenSection.show}
          undo={hiddenSection.undo}
        />
      )}
      {renderPanel(
        active.key,
        ctx,
        mode,
        scholarName,
        latestSlugRequest,
        slugRequestEnabled,
        manageableUnits,
        canBrowseProfiles,
        proxyEditors,
        unitAdminEditors,
        reciterPendingEnabled,
        orcidTabEnabled,
        profileLinksEnabled,
        grantRecsFeedbackEnabled,
        orcidConnectEnabled,
        orcidEvidenceHref,
        openRequestsEnabled,
      )}
    </EditShell>
  );
}

/** The Visibility switch behind each rail attr whose public section the scholar
 *  can hide (`SECTION_PANEL_DEFS` in `visibility-card.tsx`). */
const SECTION_HIDE_KEY: Partial<Record<AttrKey, string>> = {
  funding: "hideFunding",
  mentees: "hideMentoring",
  education: "hideEducation",
  technologies: "hideTechnologies",
};

/**
 * Whether the active attr's PUBLIC section is hidden, and the field writes that
 * show it / put it back — feeds `HiddenSectionBanner`. `null` for an attr with no
 * hideable section. Datasets mirrors `lib/api/profile.ts`'s `datasetsSectionOn`:
 * with `DATA_SHARING_SECTION` off the section shows only on the `showDatasets`
 * opt-in; with it on, until `hideDatasets`.
 */
export function sectionVisibility(
  key: AttrKey,
  hiddenSections: ReadonlyArray<string>,
): { hidden: boolean; show: SectionFieldWrite; undo: SectionFieldWrite } | null {
  if (key === "datasets") {
    if (process.env.DATA_SHARING_SECTION === "on") {
      return {
        hidden: hiddenSections.includes("hideDatasets") && !hiddenSections.includes("showDatasets"),
        show: { fieldName: "hideDatasets", value: "false" },
        undo: { fieldName: "hideDatasets", value: "true" },
      };
    }
    return {
      hidden: !hiddenSections.includes("showDatasets"),
      show: { fieldName: "showDatasets", value: "true" },
      undo: { fieldName: "showDatasets", value: "false" },
    };
  }
  const field = SECTION_HIDE_KEY[key];
  if (!field) return null;
  return {
    hidden: hiddenSections.includes(field),
    show: { fieldName: field, value: "false" },
    undo: { fieldName: field, value: "true" },
  };
}

/** The ORCID row's inputs. `scholar.orcid` is on file; with
 *  `SELF_EDIT_ORCID_SUGGESTION` on, a sole strong candidate (an iD typed into
 *  Publication Manager included) becomes the "Is this yours?" suggestion. */
function orcidRowState(ctx: EditContext): OrcidRowState {
  const v = ctx.orcidVerdict;
  const onFile = ctx.scholar.orcid;
  const evidenceFor = (id: string) =>
    ctx.orcidCandidates
      .filter((c) => c.orcid === id)
      .map(({ source, accepted, rejected, detail }) => ({ source, accepted, rejected, detail }));
  // The on-file iD's own rows can out-vote a rival; with an iD on file,
  // re-fold every row about OTHER iDs so a strong candidate that DISAGREES with
  // the on-file iD still surfaces ("we also found").
  let suggested = v?.tier === "strong" && v.orcid ? { orcid: v.orcid, accepted: v.accepted } : null;
  if ((!suggested || suggested.orcid === onFile) && onFile && ctx.orcidCandidates.length > 0) {
    const inferred = orcidVerdict(
      ctx.orcidCandidates
        .filter((c) => c.orcid !== onFile)
        .map((c) => ({
          cwid: ctx.scholar.cwid,
          orcid: c.orcid,
          source: c.source,
          articlesAccepted: c.accepted,
          articlesRejected: c.rejected,
        })),
      SUGGEST_MIN_ACCEPTED,
    );
    suggested =
      inferred.tier === "strong" && inferred.orcid
        ? { orcid: inferred.orcid, accepted: inferred.accepted }
        : null;
  }
  if (suggested && suggested.orcid === onFile) suggested = null;
  return {
    onFile,
    onFileEvidence: onFile ? evidenceFor(onFile) : [],
    suggested: suggested ? { ...suggested, evidence: evidenceFor(suggested.orcid) } : null,
  };
}

/** Where "Add" / "Confirm" / "Edit" for the ORCID iD goes: the Identifiers &
 *  Profiles tab when the flag is on, else ReCiter Manage Profile (campus-only). */
function orcidEditHref(orcidTabEnabled: boolean, detailBase: string, cwid: string): string {
  return orcidTabEnabled
    ? `${detailBase}?attr=identifiers-profiles`
    : resolveSelfServiceHref(ORCID_MANAGE_URL, cwid);
}

/** #2634 — non-dismissed suggestion rows (co-author + Faculty Review Tool):
 *  the rail badge + Mentees pointer count. */
function activeMenteeSuggestionCount(ctx: EditContext): number {
  const frt = ctx.frtMentees.filter((s) => s.dismissedAt === null);
  // A co-author who is also an active FRT mentee is one suggestion, not two
  // (the card folds them into the FRT row).
  const frtCwids = new Set(frt.map((s) => s.menteeCwid).filter((c) => c !== null));
  return (
    frt.length +
    ctx.menteeSuggestions.filter((s) => s.dismissedAt === null && !frtCwids.has(s.menteeCwid))
      .length
  );
}

/** "3 suggested mentees" / "1 suggested mentee". */
function menteeSuggestionPointer(n: number): string {
  return n === 1 ? "1 suggested mentee" : `${n} suggested mentees`;
}

function renderPanel(
  key: AttrKey,
  ctx: EditContext,
  mode: EditMode,
  scholarName: string,
  latestSlugRequest: SlugRequestSummary | null,
  slugRequestEnabled: boolean,
  manageableUnits: ManageableUnit[],
  isSuperuser: boolean,
  proxyEditors: ProxyRow[] | null,
  unitAdminEditors: UnitAdminEditorRow[] | null,
  reciterPendingEnabled: boolean,
  orcidTabEnabled: boolean,
  profileLinksEnabled: boolean,
  grantRecsFeedbackEnabled: boolean,
  orcidConnectEnabled = false,
  orcidEvidenceHref: string | null = null,
  openRequestsEnabled = false,
) {
  const cwid = ctx.scholar.cwid;
  // Child cards model only self vs superuser. A proxy reuses the SELF cards
  // (overview editable, publications hide); the proxy-specific affordance gates
  // (no generate, no preview link, no slug request) are derived from the REAL
  // `mode` at each call site below, never from `childMode`.
  const childMode: "self" | "superuser" = isSuperuserLike(mode) ? "superuser" : "self";
  // #955 #10 — copy-only child cards take their VOICE via a display mode:
  // third-person whenever the editor is NOT the scholar (superuser,
  // comms_steward, proxy, unit-admin). This is NOT the capability mode — a proxy
  // / unit-admin still reuses the SELF cards' behavior (childMode === "self").
  // The only card that needs the real capability is VisibilityCard (its
  // ownRow/adminRow state machine), which keeps `mode={childMode}` and takes an
  // explicit `thirdPerson` purely for its copy.
  const thirdPerson = mode !== "self";
  const voiceMode: "self" | "superuser" = thirdPerson ? "superuser" : "self";
  // An editor acting FOR the scholar without being them or an administrator: a
  // proxy, a unit admin, or a content editor (who edits in unit-admin mode).
  // The write routes refuse such an editor a whole-profile hide, the scholar's
  // own hides, mentee / dataset hides and the ReCiter reject, so those controls
  // don't render for them.
  const delegated = mode === "proxy" || mode === "unit-admin";
  const detailBase = mode === "self" ? "/edit" : `/edit/scholar/${cwid}`;
  switch (key) {
    case "grant-recs":
      // GrantRecs Phase 3 — the "Grants for me" panel. Client island fetching the
      // public forward route for the resolved cwid (self or superuser-target).
      // #1609 — Save / Not relevant ride `grantRecsFeedbackEnabled`; the beacons
      // are tagged with the viewer's voice so superuser QA is separable.
      return (
        <GrantRecsCard
          cwid={cwid}
          feedbackEnabled={grantRecsFeedbackEnabled}
          surface={voiceMode}
          name={ctx.scholar.preferredName}
        />
      );
    case "biosketch":
      // #917 v5/v6 — the "NIH biosketch" Services panel. The generate tool (client
      // island) POSTs to /api/edit/biosketch/generate for the resolved cwid; the
      // per-draft cost line + the prompt-version selector show to a privileged actor
      // only (superuser / comms / unit-admin curator), matching the route gate.
      return (
        <BiosketchTool
          entityId={cwid}
          canSeeCost={isSuperuserLike(mode)}
          // The "View prompt & payload" debug affordance is STRICTLY superuser (the raw FACTS
          // projection is internal data), narrower than canSeeCost — which also includes a
          // comms-steward. `isSuperuser` here is the self-mode superuser tell (canBrowseProfiles);
          // `mode === "superuser"` is the dedicated superuser surface for another scholar.
          canDebug={mode === "superuser" || (mode === "self" && isSuperuser)}
          model={BIOSKETCH_EFFECTIVE_MODEL}
          versions={listSelectableBiosketchPromptVersions()}
          canSelectVersion={isSuperuserLike(mode) || mode === "unit-admin"}
        />
      );
    case "cv":
      // EDIT_CV_EXPORT — the "CV (WCM format)" Tools panel. The download tool
      // (client island) POSTs to /api/edit/cv for the resolved cwid and streams a
      // `.docx` attachment. Deterministic Scholars/POPS fill, so there is no
      // per-run cost line or model selector — `canSeeCost`/`model` are accepted but
      // unused by the card today, passed for parity with the biosketch tool.
      return (
        <CvTool
          entityId={cwid}
          canSeeCost={isSuperuserLike(mode)}
          model={BIOSKETCH_EFFECTIVE_MODEL}
        />
      );
    case "bibliometrics":
      // EDIT_BIBLIOMETRICS — the read-only report; the client island fetches
      // GET /api/edit/bibliometrics for the resolved cwid.
      return <BibliometricsTool entityId={cwid} />;
    case "home": {
      const hiddenPublications = ctx.publications.filter((p) => p.state !== "shown").length;
      const isHidden =
        ctx.scholar.suppression.ownRow !== null || ctx.scholar.suppression.adminRow !== null;
      // A superuser editing another scholar gets the same board reframed as a
      // completeness overview: copy shifts from "you" to the scholar's name, the
      // Overview CTA edits the bio (#844 — admins may now author any overview),
      // the Publications row drops its CTA (no superuser pubs tab), and the "Units
      // you manage" section is omitted — it's the viewer's units, not the
      // target's. (When a superuser edits their OWN profile this is mode='self'.)
      return (
        <HomePanel
          mode={voiceMode}
          basePath={detailBase}
          cwid={cwid}
          preferredName={scholarName}
          identityImageEndpoint={identityImageEndpoint(cwid)}
          hasBio={ctx.scholar.overview.trim().length > 0}
          isHidden={isHidden}
          totalPublications={ctx.publications.length}
          hiddenPublications={hiddenPublications}
          // "Units you manage" + the cross-link are the viewer's own affordances —
          // shown only to a genuine self viewer, never a superuser or a proxy.
          manageableUnits={mode === "self" ? manageableUnits : []}
          isSuperuser={mode === "self" ? isSuperuser : false}
          orcid={{ ...orcidRowState(ctx), editHref: orcidEditHref(orcidTabEnabled, detailBase, cwid) }}
          // ReCiter pending suggestions are surfaced for the scholar themselves OR
          // a superuser viewing the target (parity with the COI-gap hint). The page
          // computes `reciterPendingEnabled` = flag on AND (self OR superuser); the
          // teaser fetches the target `cwid`, which the route re-authorizes. Proxy /
          // unit-admin get false (no nudge).
          reciterPendingEnabled={
            mode === "self" || mode === "superuser" ? reciterPendingEnabled : false
          }
          openRequestsEnabled={openRequestsEnabled}
        />
      );
    }
    case "name-title":
      return (
        <ReadonlyAttributePanel
          attribute="name-title"
          cwid={cwid}
          scholarName={scholarName}
          heading="Name & title"
          description={
            // The second sentence only where there IS a choice: the picker
            // renders with 2+ applicable titles (TitleField collapses otherwise).
            // Only a superuser / comms steward picks (Paul, 2026-09-23); everyone
            // else gets the recorded titles read-only plus a pointer to Request a
            // change, so the sentence about choosing is theirs alone.
            isSuperuserLike(mode) &&
            ctx.titlePicker &&
            ctx.titlePicker.options.filter((o) => o.value !== null).length > 1
              ? "Name, degrees, department and institution come from WCM records. You can choose which recorded title is displayed."
              : "Name, title, degrees, department and institution come from WCM records."
          }
          fields={[
            { label: "Name", value: ctx.scholar.fullName, issueId: "name-wrong" },
            {
              label: "Title",
              issueId: "title-wrong",
              alignTop: !!ctx.titlePicker,
              // #2719 — the one editable row on an otherwise read-only panel.
              // Operators (superuser / comms_steward / unit admin) pick; the
              // scholar and their proxy request. Null picker state = flag off,
              // and the row falls back to the plain sourced value.
              value: ctx.titlePicker ? (
                <TitleField
                  cwid={cwid}
                  options={ctx.titlePicker.options}
                  current={ctx.titlePicker.current}
                  hasOverride={
                    ctx.titlePicker.override !== null && ctx.titlePicker.override !== ""
                  }
                  pending={ctx.titlePicker.pending}
                  canSet={isSuperuserLike(mode)}
                  // The ladder lives on the Titles queue, which only a
                  // superuser / comms steward can open — so only they get the link.
                  // `isSuperuser` is the self-mode superuser tell (own profile).
                  rubricHref={
                    mode === "superuser" ||
                    mode === "comms_steward" ||
                    (mode === "self" && isSuperuser)
                      ? "/edit/titles-queue#rubric"
                      : undefined
                  }
                />
              ) : (
                ctx.scholar.primaryTitle
              ),
            },
            {
              label: "Degrees",
              issueId: "degrees-wrong",
              alignTop: !!ctx.degreePicker && ctx.degreePicker.options.length > 0,
              // Degree picker: ED by default; the scholar may pick from their
              // ASMS degrees. Null = flag off, plain sourced value.
              value: ctx.degreePicker ? (
                <DegreeField
                  cwid={cwid}
                  options={ctx.degreePicker.options}
                  selected={ctx.degreePicker.selected}
                  directory={ctx.degreePicker.directory}
                  current={ctx.scholar.postnominal}
                />
              ) : (
                ctx.scholar.postnominal
              ),
            },
            { label: "Department", value: ctx.scholar.primaryDepartment, issueId: "department-wrong" },
            {
              label: "Institution",
              value: ctx.scholar.primaryOrgCode
                ? institutionDisplayName(ctx.scholar.primaryOrgCode)
                : null,
            },
          ]}
        />
      );
    case "email":
      // Read-only Email tab (email-visibility SPEC § C). Email + its release
      // audience are owned by the Web Directory SOR; the panel shows the imported
      // state and links out — no write control. Always shows the email (owner
      // context is internal); the visibility value is informational.
      return (
        <EmailCard
          email={ctx.scholar.email}
          emailVisibility={ctx.scholar.emailVisibility}
        />
      );
    case "photo":
      return (
        <ReadonlyAttributePanel
          attribute="photo"
          cwid={cwid}
          scholarName={scholarName}
          heading="Photo"
          description="The profile photo comes from the WCM directory."
          fields={[
            {
              label: "Photo",
              alignTop: true,
              value: (
                <HeadshotAvatar
                  cwid={cwid}
                  preferredName={scholarName}
                  identityImageEndpoint={identityImageEndpoint(cwid)}
                  size="lg"
                />
              ),
            },
          ]}
        />
      );
    case "overview":
      // #844 — a superuser may now edit any scholar's Overview on the superuser
      // surface (previously read-only). The manual editor renders for every mode
      // that reaches this case (self / proxy / unit-admin / superuser); the
      // server re-authorizes the write per field (overview only for admins). The
      // "View it →" link points at the target scholar's public profile in every
      // mode so the edit → preview → live loop closes for the superuser too.
      return (
        <OverviewCard
          cwid={cwid}
          initialHtml={ctx.scholar.overview}
          previewHref={profilePath(ctx.scholar.slug)}
          // The generator (#742) is offered to the actors who may WRITE the bio
          // here: the scholar (self), a superuser / comms_steward, AND — since
          // prompt versioning (`overview-prompt-versioning-spec.md` §6, D-E:
          // widen-to-curators) — an org-unit curator (unit-admin). The generate
          // route + `authorizeOverviewWrite` already authorize all of these, so the
          // UI surface now agrees. Proxy stays excluded (governance: a proxy still
          // gets the manual editor only). Still gated behind the feature flag.
          generateEnabled={
            (mode === "self" || isSuperuserLike(mode) || mode === "unit-admin") &&
            isOverviewGenerateEnabled()
          }
          // #742 prompt versioning — the version selector is exposed to superuser /
          // comms_steward and to a curator (unit-admin), never to the faculty owner
          // (self) or a proxy. The route re-enforces this server-side. The default
          // version + each version's resolved effective model are server-computed.
          canSelectPromptVersion={isSuperuserLike(mode) || mode === "unit-admin"}
          promptVersions={listSelectablePromptVersions().map((v) => ({
            ...v,
            model: resolveEffectiveOverviewModel(v.id),
          }))}
          defaultPromptVersion={defaultPromptVersionId()}
          // #1077 follow-up — reframe the provenance note's "written by you" copy
          // for any third-person editor (superuser / proxy / unit-admin).
          mode={voiceMode}
          // The "View prompt & payload" debug affordance is STRICTLY superuser (the raw
          // FACTS projection is internal data) — mirrors the biosketch tool's gate above.
          canDebug={mode === "superuser" || (mode === "self" && isSuperuser)}
          // Stream the generate response (progress bar + CDN idle-timeout protection) only
          // where the sub-flag is on (staging-first); off ⇒ the buffered path, unchanged.
          streamEnabled={isOverviewGenerateStreamEnabled()}
          scholarName={mode === "self" ? undefined : scholarName}
        />
      );
    case "highlights":
      // Editable by the scholar (self) or a superuser on their behalf — the
      // loader only populates `ctx.highlights` for an allowed actor (and the rail
      // item is dropped when it is null), and the write route re-authorizes self
      // OR superuser. `childMode` reframes the card's copy from first-person to
      // the scholar's name for a superuser.
      return ctx.highlights ? (
        <HighlightsCard
          cwid={cwid}
          mode={voiceMode}
          scholarName={scholarName}
          highlights={ctx.highlights}
        />
      ) : null;
    case "visibility":
      return (
        <VisibilityCard
          cwid={cwid}
          suppression={ctx.scholar.suppression}
          scholarName={scholarName}
          // VisibilityCard keeps the REAL capability mode (its ownRow/adminRow
          // state machine + reason-required behavior), and takes `thirdPerson`
          // purely to reframe its copy for a proxy / unit-admin (#955 #10).
          mode={childMode}
          thirdPerson={thirdPerson}
          profileControls={!delegated}
          // section-visibility-spec — the Sections panel. Hidden keys come from
          // the loader; the per-section hidden-RECORD counts are derived from the
          // already-loaded edit-context suppression state (no new query). The
          // "N records hidden →" links deep-link into each record card.
          sections={{
            hidden: ctx.scholar.hiddenSections,
            hiddenRecordCounts: {
              hideMentoring: ctx.mentees.filter((m) => m.state !== "shown").length,
              hideEducation: ctx.educations.filter((e) => e.state !== "shown").length,
              hideFunding: ctx.grants.filter((g) => g.state !== "shown").length,
            },
            basePath: detailBase,
            // The `hideTechnologies` toggle only applies when the scholar has a
            // CTL technologies section — the SAME non-empty gate the #1639 rail
            // item uses (flag on AND ≥1 invention).
            availableTechnologies: ctx.technologies.length > 0,
          }}
        />
      );
    case "publications":
      return (
        <PublicationsCard
          cwid={cwid}
          mode={voiceMode}
          scholarName={scholarName}
          publications={ctx.publications}
          rejectEnabled={isReciterRejectEnabled() && !delegated}
          // Surfaced for the scholar themselves OR a superuser viewing the target
          // (parity with the COI-gap hint). `childMode` is "self" for a genuine
          // self viewer and "superuser" for a superuser; both mount the loader,
          // which fetches the target `cwid` (route-authorized). A proxy / unit-admin
          // collapses to "self" childMode but the page sets `reciterPendingEnabled`
          // only for self|superuser, so they get false (no nudge).
          reciterPendingEnabled={
            childMode === "self" || childMode === "superuser" ? reciterPendingEnabled : false
          }
        />
      );
    case "funding":
      return (
        <FundingCard
          cwid={cwid}
          mode={voiceMode}
          scholarName={scholarName}
          grants={ctx.grants}
          delegated={delegated}
        />
      );
    case "technologies":
      // Read-only CTL "Available technologies" — the loader populates
      // `ctx.technologies` only when AVAILABLE_TECHNOLOGIES_SECTION is on AND the
      // scholar has inventions, and the rail item is dropped when the array is
      // empty. `voiceMode` reframes the intro copy for a third-person editor.
      return (
        <TechnologyEditCard
          cwid={cwid}
          mode={voiceMode}
          scholarName={scholarName}
          technologies={ctx.technologies}
        />
      );
    case "news":
      // Interactive "News mentions" — the loader populates `ctx.news` only when
      // NEWS_MENTIONS_SECTION is on AND the scholar has ≥1 published mention, and
      // the rail item is dropped when the array is empty. `voiceMode` reframes the
      // intro copy for a third-person editor.
      return (
        <NewsEditCard cwid={cwid} mode={voiceMode} scholarName={scholarName} news={ctx.news} />
      );
    case "media-highlights":
      // Approved press clips — the same card, clip copy and outlet shown.
      return (
        <NewsEditCard
          cwid={cwid}
          mode={voiceMode}
          scholarName={scholarName}
          news={ctx.mediaHighlights}
          variant="clips"
        />
      );
    case "datasets":
      // Interactive "Datasets" — the loader populates `ctx.datasets` whenever the
      // scholar has ≥1 deposit, and the rail item is dropped when the array is
      // empty. Whether the PUBLIC section shows is HiddenSectionBanner's notice. `voiceMode` reframes the intro copy for a
      // third-person editor.
      return (
        <DatasetsCard
          cwid={cwid}
          mode={voiceMode}
          scholarName={scholarName}
          datasets={ctx.datasets}
          readOnly={delegated}
        />
      );
    case "appointments": {
      // #1323 / #1568 — the Earlier ranks section and the self-service
      // "Additional positions" card show to every editor the write routes
      // authorize: the scholar themselves (self, self-serve), a superuser /
      // comms_steward, a granted proxy, or a unit-admin curator — the SAME set
      // `authorizeOverviewWrite` authorizes, so the surface never drifts from
      // the write gate. A self-actor only ever sees + toggles their OWN history
      // (the loader is per-scholar; the routes key authz on the row's owner).
      const canEditPositions =
        mode === "self" || isSuperuserLike(mode) || mode === "unit-admin" || mode === "proxy";
      return (
        <div className="flex flex-col gap-11">
          <PositionsCard
            cwid={cwid}
            mode={voiceMode}
            scholarName={scholarName}
            appointments={ctx.appointments}
            historicalAppointments={canEditPositions ? ctx.historicalAppointments : []}
          />
          {canEditPositions && <ProfileAppointmentsCard cwid={cwid} />}
        </div>
      );
    }
    case "honors":
      // #1760 — curation editor for honors and distinctions (academy memberships,
      // investigatorships, prizes) that no WCM feed carries. Its OWN attribute,
      // a sibling of Appointments: an honor is not an appointment, and it has its
      // own profile section. Authorized set matches what the write route allows
      // (self, superuser / comms_steward, unit-admin, proxy); the card fetches its
      // own rows and each write is re-authorized server-side.
      return (
        <div className="flex flex-col gap-6">
          {(mode === "self" ||
            isSuperuserLike(mode) ||
            mode === "unit-admin" ||
            mode === "proxy") && (
            <HonorsCard cwid={cwid} mode={voiceMode} scholarName={scholarName} />
          )}
        </div>
      );
    case "identifiers-profiles": {
      // Every EditMode may reach this panel; each write re-authorizes server-side
      // (`authorizeOverviewWrite`), and the shell makes read-only mode inert. The
      // two cards are independently flagged (the tab shows when either is on);
      // whichever renders first owns the `panel-heading` id. They have separate
      // saves, so a rule (not just a gap) separates them.
      const row = orcidRowState(ctx);
      return (
        <div className="flex flex-col gap-10 [&>*+*]:border-t [&>*+*]:pt-10">
          {orcidTabEnabled && (
            <OrcidCard
              cwid={cwid}
              mode={voiceMode}
              scholarName={scholarName}
              onFile={row.onFile}
              onFileEvidence={row.onFileEvidence}
              suggested={row.suggested}
              authenticated={ctx.scholar.orcidAuthenticated === true}
              confirmMethod={ctx.scholar.orcidConfirmMethod ?? null}
              shownOnProfile={ctx.scholar.hiddenSections.includes("showOrcid")}
              connectEnabled={orcidConnectEnabled && mode === "self"}
              evidenceHref={orcidEvidenceHref}
            />
          )}
          {profileLinksEnabled && (
            <ProfileLinksCard
              cwid={cwid}
              mode={voiceMode}
              scholarName={scholarName}
              initial={ctx.profileLinks}
              subsection={orcidTabEnabled}
            />
          )}
        </div>
      );
    }
    case "education":
      return (
        <EducationCard
          cwid={cwid}
          mode={voiceMode}
          scholarName={scholarName}
          educations={ctx.educations}
          trainings={ctx.trainings}
          // #1997 — the graduation-year switch is a section-visibility override,
          // so its current state rides the same `hiddenSections` array the
          // Visibility card's Sections panel reads.
          hideYears={ctx.scholar.hiddenSections.includes("hideEducationYears")}
          delegated={delegated}
        />
      );
    case "mentees":
      return (
        // gap-10 because the two panels are peer h2 sections, not a heading and
        // its body — at EditPanel's internal gap-4 they read as one run-on card.
        <div className="flex flex-col gap-10">
          {/* #2011 — the mentor's own entries come FIRST: it is the one part of
              this tab they can actually author. The derived roster below is
              hide-only, and the two must stay visually separate so nobody
              expects to correct a Jenzabar record here. */}
          <ManualMenteesCard
            cwid={cwid}
            mode={voiceMode}
            scholarName={scholarName}
            initial={ctx.manualMentees}
            unresolvedCwids={ctx.manualMenteeUnresolvedCwids}
          />
          {/* #2634 — one muted pointer to the nested sub-view when there are
              active suggestions; the loader only populates the array for an
              allowed actor behind the flag, so a count here implies both. */}
          {activeMenteeSuggestionCount(ctx) > 0 && (
            <p className="text-muted-foreground text-sm" data-testid="mentee-suggestions-pointer">
              {menteeSuggestionPointer(activeMenteeSuggestionCount(ctx))} &mdash; review them under{" "}
              <Link
                href={`${detailBase}?attr=mentee-suggestions`}
                className="text-apollo-slate font-medium hover:underline"
              >
                Mentees &rsaquo; Suggested mentees
              </Link>
            </p>
          )}
          <MenteesCard
            cwid={cwid}
            mode={voiceMode}
            scholarName={scholarName}
            mentees={ctx.mentees}
            currentPositions={ctx.menteeCurrentPositions}
            delegated={delegated}
          />
        </div>
      );
    case "mentee-suggestions":
      // #2634 — self or superuser; the loader populates the array only for an
      // allowed actor behind the flag, and the rail item is dropped when empty.
      return (
        <MenteeSuggestionsCard
          cwid={cwid}
          mode={voiceMode}
          scholarName={scholarName}
          suggestions={ctx.menteeSuggestions}
          frtMentees={ctx.frtMentees}
          manualMentees={ctx.manualMentees}
        />
      );
    case "coi":
      return (
        <CoiCard
          cwid={cwid}
          mode={voiceMode}
          scholarName={scholarName}
          disclosures={ctx.coiDisclosures}
          // The bridge to "From your publications" appears for a self viewer OR a
          // superuser with suggestions (#836 populates `unmatchedPubmedCoi` for a
          // superuser too; a comms_steward is excluded at the loader, so it stays
          // 0 for them). The href targets the ACTIVE surface — `/edit` for self,
          // `/edit/scholar/{cwid}` for a superuser viewing another scholar (#986) —
          // and `childMode` reframes the copy from first-person to the scholar's name.
          suggestionCount={ctx.unmatchedPubmedCoi.length}
          suggestionsHref={`${detailBase}?attr=coi-gap`}
        />
      );
    case "coi-gap":
      // Self or superuser — the loader populates `unmatchedPubmedCoi` only for an
      // allowed actor behind the flag, and the rail item is dropped when the array
      // is empty. `childMode` reframes the advisory copy + the privacy chip and
      // turns on the per-action "nag" confirm for a superuser; the dismiss /
      // restore routes re-authorize genuine-self-or-superuser.
      return (
        <CoiGapCard
          cwid={cwid}
          mode={voiceMode}
          scholarName={scholarName}
          mentions={ctx.unmatchedPubmedCoiMentions}
        />
      );
    case "reporter-profile":
      // Self or superuser — the loader populates the arrays only for an allowed
      // actor behind the flag, and the rail item is dropped when both are empty.
      // `voiceMode` reframes the copy for a superuser acting on the scholar's
      // behalf; the confirm / reject / revoke routes re-authorize genuine-self-or-
      // superuser. Projection-starved: the card receives no overlap K.
      return (
        <ReporterProfileCard
          cwid={cwid}
          mode={voiceMode}
          scholarName={scholarName}
          candidates={ctx.reporterProfileCandidates}
          confirmed={ctx.reporterProfileConfirmed}
        />
      );
    case "profile-url":
      // Superuser sets a slug directly; a scholar requests one for approval —
      // but only when the request flag is on. With it off, the scholar still
      // sees their Profile URL, now read-only (vision-round T3.6) rather than
      // having the rail item disappear.
      if (mode === "superuser") {
        return (
          <SlugCard
            cwid={cwid}
            liveSlug={ctx.scholar.slug}
            initialOverride={ctx.scholar.slugOverride}
          />
        );
      }
      if (!slugRequestEnabled) {
        return (
          <ProfileUrlReadonlyPanel slug={ctx.scholar.slug} cwid={cwid} scholarName={scholarName} />
        );
      }
      return (
        <SlugRequestCard
          cwid={cwid}
          currentSlug={ctx.scholar.slug}
          latestRequest={latestSlugRequest}
        />
      );
    case "proxy-editors":
      // Self (the scholar) or superuser (on the scholar's behalf) manages the
      // scholar's designees. Never reached in proxy mode (excluded from the rail
      // — a proxy can't manage the proxy list, CD-2).
      return (
        <ProxyEditorCard
          scholarCwid={cwid}
          scholarName={scholarName}
          mode={childMode}
          proxies={proxyEditors}
          unitAdmins={unitAdminEditors}
        />
      );
  }
}

/** The read-only Profile URL panel shown to scholars while `SELF_EDIT_SLUG_REQUEST`
 *  is off (T3.6): their live URL, plus an honest note that custom URLs aren't
 *  self-serve yet. No input, no request form, no unsaved-changes guard. */
function ProfileUrlReadonlyPanel({
  slug,
  cwid,
  scholarName,
}: {
  slug: string;
  cwid: string;
  scholarName: string;
}) {
  const currentUrl = `${publicProfileHost()}/${slug}`;
  return (
    <EditPanel
      slot="profile-url-readonly"
      heading="Profile URL"
      description="The web address for your public profile."
    >
      <p className="flex flex-wrap items-center gap-2.5 text-sm">
        <span className="text-muted-foreground">Your current URL: </span>
        <code
          className="bg-apollo-surface-2 border-apollo-border-strong rounded border px-2.5 py-1 font-mono text-xs"
          data-testid="profile-url-readonly-value"
        >
          {currentUrl}
        </code>
      </p>
      <div className="text-muted-foreground flex flex-col gap-2 text-sm">
        <p>
          Personalized URLs aren&rsquo;t self-service, but you can request one: a Scholars
          administrator reviews every request.
        </p>
        <p>
          A personalized URL must be a variation of your own first and last name (optionally with a
          middle initial or fuller form), not a research area or other handle, using lowercase
          letters, numbers, and hyphens only. The older{" "}
          <code className="font-mono">/scholars/{slug}</code> address still redirects here.
        </p>
      </div>
      <RequestAChangeDialog
        attribute="profile-url"
        cwid={cwid}
        scholarName={scholarName}
        triggerTestId="profile-url-request-change"
      />
    </EditPanel>
  );
}

/** The public host the personalized URL hangs off (root-alias form). Mirrors the
 *  request card's `SITE_HOST` so both surfaces show the same address. */
function publicProfileHost(): string {
  return "scholars.weill.cornell.edu";
}
