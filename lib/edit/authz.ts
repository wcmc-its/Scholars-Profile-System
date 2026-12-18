/**
 * Self-edit v1 — the per-action authorization predicate (#356,
 * `self-edit-spec.md` § Authorization).
 *
 * B01 supplies the identity session; B02 (`lib/auth/superuser.ts`) supplies the
 * live `isSuperuser` verdict, paired as `EditSession` `{ cwid, isSuperuser }`.
 * This module is the *rules*: given an `EditSession` and a described action,
 * may it proceed? Every predicate here is **pure and synchronous** — the only
 * DB-backed gate, "is this CWID a confirmed author of this pmid", is a `400`
 * validation (`publicationAuthorshipExists`, `lib/edit/validators.ts`), not a
 * `403`, and lives there.
 *
 * `isSuperuser` must be re-evaluated on every `/edit/*` GET and every
 * `/api/edit*` POST (never cached for the session) — that is the caller's
 * responsibility via `getEditSession()`; this module consumes the result.
 *
 * A denied request emits one `edit_authz_denied` line via `logEditDenial()`,
 * which wraps B02's `logAuthzDenied()`.
 */
import { logAuthzDenied } from "@/lib/auth/authz-events";
import type { EditSession } from "@/lib/auth/superuser";

/** Stable denial reasons — the `reason` field of an `edit_authz_denied` event. */
export type AuthzDenialReason =
  /** a self-only action attempted against another CWID */
  | "not_self"
  /** a superuser-only action by a non-superuser */
  | "not_superuser"
  /** a revoke of a suppression the actor did not create */
  | "not_owner"
  // ─── #540 / ADR-005 Amendment 1 § A1.2 unit-curation denials ───
  /** a unit-edit POST by an actor with neither Owner nor Curator on the unit */
  | "not_curator"
  /** a `unit_admin` grant/revoke POST by an actor with no Owner role on the unit */
  | "not_unit_owner"
  /** `canGrant`: the target unit is outside the actor's owned subtree */
  | "scope_violation"
  /** `canGrant`: the actor's role is below the role they are trying to grant */
  | "authority_violation"
  // ─── scholar-assigned proxy editor (#779 / scholar-proxy-spec.md) ───
  /** a scholar-assigned proxy edit by a CWID that has since acquired a
   *  conflicting role (the D3 fail-closed re-check at edit time — Amendment 4 D4
   *  narrows that to "is a superuser") */
  | "proxy_conflict"
  // ─── #728 § 2.2 #3 / § 5 MUST-7 ED-locked grant ───
  /** a grant/revoke against a `unit_admin` row whose `source` LIKE 'ED:%' by a non-superuser */
  | "ed_locked"
  // ─── comms_steward Method-Family surface (comms-steward-methods-visibility-spec.md §3/§7) ───
  /** a Method-Family steward action by an actor who is neither comms_steward nor superuser */
  | "not_comms_steward"
  // ─── cores inference (CORE_CLAIM) ───
  /** a (publication, core) usage claim/reject by an actor who is neither an
   *  owner/curator of that core (`UnitAdmin` entityType=core) nor a superuser */
  | "not_core_owner";

export type AuthzResult = { ok: true } | { ok: false; reason: AuthzDenialReason };

const ALLOW: AuthzResult = { ok: true };

// ---------------------------------------------------------------------------
// per-action predicates  (self-edit-spec.md § Authorization, the rules table)
// ---------------------------------------------------------------------------

/**
 * `POST /api/edit/field`. Three fields are editable by the scholar themselves OR
 * a superuser: `overview` (#844 — admins author any scholar's bio),
 * `selectedHighlightPmids` (#836 — a superuser may curate any scholar's manual
 * Highlights; the operator rule is that a superuser is unrestricted on the edit
 * surface, so the original self-only scope was lifted), and `manualMentees`
 * (#2011 — the mentor's hand-entered mentee list, same self-or-curator posture).
 * `slug` is superuser-only. The broad admin field-editing of any OTHER
 * (not-yet-allowlisted) field stays deferred — this self-OR-superuser branch is
 * scoped to exactly these three names.
 */
export function authorizeFieldEdit(
  session: EditSession,
  target: {
    entityId: string;
    fieldName:
      | "overview"
      | "slug"
      | "selectedHighlightPmids"
      | "manualMentees"
      | "primaryTitle"
      | "primaryTitleRequest";
  },
): AuthzResult {
  // #2719 — SETTING the display title is superuser / comms_steward only. Not
  // self: a scholar picking their own headline title is a governance question
  // (the institution speaks with one voice — the same reasoning behind the
  // single role vocabulary in `lib/org-unit-roles.ts`). Not a unit admin either
  // (Paul, 2026-09-23): everyone else asks via the Title row's Request a change.
  if (target.fieldName === "primaryTitle") {
    if (session.isSuperuser || session.isCommsSteward) return ALLOW;
    return { ok: false, reason: "not_superuser" };
  }

  // #2719 — REQUESTING a title is the scholar's own surface. It has no public
  // effect until an operator approves, so the self test is the whole gate; a
  // proxy is handled at the route (PE-03), exactly as `overview` is.
  if (target.fieldName === "primaryTitleRequest") {
    if (
      session.cwid === target.entityId ||
      session.isSuperuser ||
      session.isCommsSteward ||
      session.isContentEditor === true
    ) {
      return ALLOW;
    }
    return { ok: false, reason: "not_self" };
  }

  if (
    target.fieldName === "overview" ||
    target.fieldName === "selectedHighlightPmids" ||
    target.fieldName === "manualMentees"
  ) {
    // Self OR superuser OR comms_steward — scoped to these three fields. A
    // comms_steward edits any scholar's narrative (superuser profile parity,
    // comms-steward-profile-editing-spec.md §3b); the deferred broad-admin
    // widening must still not leak to other fields via this branch. A content
    // editor (`lib/auth/content-editor.ts`) edits these on any scholar too; it
    // never reaches the title-pin or slug branches above and below.
    if (
      session.cwid === target.entityId ||
      session.isSuperuser ||
      session.isCommsSteward ||
      session.isContentEditor === true
    ) {
      return ALLOW;
    }
    return { ok: false, reason: "not_self" };
  }
  // `slug` — superuser only. A comms_steward is explicitly NOT a slug editor
  // ("superuser parity MINUS slug review", §3b), so it is not added here.
  return session.isSuperuser ? ALLOW : { ok: false, reason: "not_superuser" };
}

/**
 * `POST /api/edit/suppress`:
 *   - scholar, whole-entity                    → the scholar themselves, or a superuser
 *   - grant / education / appointment / mentee → the owning scholar, or a superuser (#160)
 *   - publication, per-author                  → the actor suppressing *themselves* as a
 *                                                contributor, or a superuser
 *   - publication, whole-entity                → superuser only (retraction / takedown)
 *   - dataset_deposit, per-contributor          → same as publication per-author (Phase 2
 *                                                data-sharing) — a wrong extraction on one
 *                                                co-author's profile shouldn't take down
 *                                                the whole dataset row
 *   - dataset_deposit, whole-entity             → superuser only, same as publication
 *
 * Scholar and grant/education/appointment/mentee suppressions never carry a
 * `contributorCwid`. For the whole-entity types the owning scholar's cwid
 * (`ownerCwid`) is resolved upstream (`findSuppressibleEntityOwner`) and passed
 * in so this predicate stays pure (the mentee owner = the mentor segment of the
 * `{mentorCwid}:{menteeCwid}` externalId). The per-author authorship-existence
 * check and the whole-entity existence check are separate `400` validations,
 * not part of this `403` predicate.
 */
export function authorizeSuppress(
  session: EditSession,
  target: {
    entityType:
      | "scholar"
      | "publication"
      | "grant"
      | "education"
      | "appointment"
      | "mentee"
      | "dataset_deposit";
    entityId: string;
    contributorCwid?: string | null;
    /** Owner cwid of a whole-entity grant/education/appointment/mentee target. */
    ownerCwid?: string | null;
  },
): AuthzResult {
  // Superuser, and a comms_steward at superuser profile parity (incl. the
  // whole-publication takedown + section/entity visibility this route drives —
  // kept in scope per comms-steward-profile-editing-spec.md §3b). Slug + admin /
  // unit governance are NOT routed through here, so this parity does not widen
  // those.
  if (session.isSuperuser || session.isCommsSteward) return ALLOW;

  if (target.entityType === "scholar") {
    return session.cwid === target.entityId ? ALLOW : { ok: false, reason: "not_self" };
  }

  if (
    target.entityType === "grant" ||
    target.entityType === "education" ||
    target.entityType === "appointment" ||
    target.entityType === "mentee"
  ) {
    // Whole-entity self-suppression: a scholar may hide only their own
    // grant / education / appointment, or (mentee) a mentee on THEIR OWN
    // profile — for a mentee the owner is the mentor, resolved upstream from
    // the `{mentorCwid}:{menteeCwid}` externalId (#160).
    return session.cwid === (target.ownerCwid ?? null)
      ? ALLOW
      : { ok: false, reason: "not_self" };
  }

  // publication / dataset_deposit — both are per-contributor, contributor
  // optional (null = whole-entity takedown, superuser only).
  const contributor = target.contributorCwid ?? null;
  if (contributor === null) {
    // whole-entity takedown — superuser only (handled above)
    return { ok: false, reason: "not_superuser" };
  }
  // per-author/per-contributor hide — a scholar may suppress only themselves
  return session.cwid === contributor ? ALLOW : { ok: false, reason: "not_self" };
}

/**
 * `POST /api/edit/revoke`. A scholar may lift only a suppression they applied
 * themselves (`created_by == session.cwid`); a superuser may lift any.
 *
 * A content editor may also lift a hide STAFF applied on one profile. The route
 * resolves, for a content editor only, `subject` (whose profile the hide is on:
 * set only for a person-made, non-reject hide of a one-profile kind — a
 * per-author publication, or an appointment / education / grant — and null for
 * an ETL hold, a ReCiter reject, a whole scholar, a takedown, a mentee or a
 * dataset) and `bySubject` (the scholar or their proxy applied it). Takedowns,
 * whole-scholar hides, system holds, rejects and a scholar's own hides stay out
 * of reach.
 */
export function authorizeRevoke(
  session: EditSession,
  suppression: { createdBy: string; subject?: string | null; bySubject?: boolean },
): AuthzResult {
  // Superuser, and a comms_steward at superuser profile parity (§3b) — a steward
  // may lift any suppression, the mirror of their suppress parity above.
  if (session.isSuperuser || session.isCommsSteward) return ALLOW;
  if (session.cwid === suppression.createdBy) return ALLOW;
  if (
    session.isContentEditor === true &&
    suppression.subject != null &&
    suppression.bySubject === false
  ) {
    return ALLOW;
  }
  return { ok: false, reason: "not_owner" };
}

/**
 * The Method-Family steward gate (comms-steward-methods-visibility-spec.md
 * §3/§7) — every `/api/edit/methods/*` action. The `comms_steward` role unlocks
 * the global Method-Family surface; a superuser is a strict superset (passes
 * every steward guard) per §3's privilege boundary. There is no `cwid`/owner
 * dimension: the role is global, so this predicate turns only on the actor's
 * tier, not on the family being acted upon. Pure and synchronous like its
 * siblings — the `comms_steward` verdict was resolved live into `EditSession`
 * by `getEditSession()`.
 */
export function authorizeCommsStewardAction(session: EditSession): AuthzResult {
  if (session.isCommsSteward || session.isSuperuser) return ALLOW;
  return { ok: false, reason: "not_comms_steward" };
}

/**
 * The Method-Family write gate (`/api/edit/methods/*`):
 * {@link authorizeCommsStewardAction} plus a content editor. The role
 * vocabulary editor keeps the plain steward gate — renaming a role renames a
 * title on every holder's profile, which a content editor may not do.
 */
export function authorizeMethodsAction(session: EditSession): AuthzResult {
  if (session.isContentEditor === true) return ALLOW;
  return authorizeCommsStewardAction(session);
}

// `POST /api/edit/appointment-visibility` — reveal/hide a historical
// (`source = "ED-HISTORICAL"`) appointment on the public profile (#1323 /
// #1557) — no longer has a dedicated predicate here. Self-serve reveal (a
// scholar reveals their OWN history) means it now rides the SAME
// `authorizeOverviewWrite` predicate as the bio + section-visibility (#1554),
// keyed on the owning scholar: self OR superuser OR comms_steward OR granted
// proxy (#779) OR org-unit owner/curator (#728). The earlier steward-only
// `authorizeAppointmentVisibility` was removed rather than left dead — its
// "not scholar-self" contract is the deliberate OPPOSITE of the new behavior,
// so keeping it would only invite a miswire (cf. the retired `canProxyEdit`).

// ---------------------------------------------------------------------------
// page-access predicates  (the GET-time superuser re-check)
// ---------------------------------------------------------------------------

/**
 * `GET /edit/scholar/[cwid]`: the scholar themselves (renders exactly `/edit`)
 * or a superuser. The superuser GET pages read with the suppression filter OFF,
 * so this re-check on the page load — not only on the POST — closes the data-
 * exposure window when a user loses `scholars-admins` mid-session (edge 15).
 */
export function canAccessScholarEditPage(
  session: EditSession,
  targetCwid: string,
): boolean {
  return (
    session.cwid === targetCwid ||
    session.isSuperuser ||
    session.isCommsSteward ||
    session.isContentEditor === true
  );
}

/**
 * Phase 7 § 11 — the GET-time superuser re-check used by
 * `/edit/scholar/[cwid]` (when `cwid != session.cwid`) and
 * `/edit/publication/[pmid]`. Returns `null` on allow, or `"not_superuser"`
 * after emitting one structured `edit_authz_denied` line. Centralises the
 * denial-log shape so the two routes cannot drift; the page handler responds
 * with the visible 403 page when this returns non-null (Phase 7 D7.2). The
 * `not_superuser_get` reason distinguishes a page-GET denial from the
 * `/api/edit/*` POST `not_superuser` for log triage.
 */
export function requireSuperuserGet(params: {
  session: EditSession;
  path: string;
  targetId: string;
}): "not_superuser" | null {
  if (params.session.isSuperuser) return null;
  logEditDenial({
    actorCwid: params.session.cwid,
    targetCwid: params.targetId,
    path: params.path,
    reason: "not_superuser_get",
  });
  return "not_superuser";
}

// ---------------------------------------------------------------------------
// request-origin guard  (defense in depth beyond SameSite=Lax)
// ---------------------------------------------------------------------------

export type OriginCheckResult =
  | { ok: true }
  | { ok: false; reason: "bad_content_type" | "cross_origin" };

/** The minimal request surface `verifyRequestOrigin` reads — a `Request` satisfies it. */
type HeaderCarrier = { headers: { get(name: string): string | null } };

/**
 * An `/api/edit/*` POST must be `application/json` AND same-origin
 * (`self-edit-spec.md` § Authorization — "a cross-site HTML form cannot satisfy
 * both"). `Sec-Fetch-Site` is the primary signal; an older client lacking it
 * falls back to comparing the `Origin` host against `Host`. When neither can
 * be verified the request is rejected — a same-origin `fetch` POST from our
 * own JS always sends `Origin`.
 */
export function verifyRequestOrigin(request: HeaderCarrier): OriginCheckResult {
  const contentType = (request.headers.get("content-type") ?? "").toLowerCase();
  if (!contentType.includes("application/json")) {
    return { ok: false, reason: "bad_content_type" };
  }

  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite) {
    return fetchSite === "same-origin" ? { ok: true } : { ok: false, reason: "cross_origin" };
  }

  const origin = request.headers.get("origin");
  const host = request.headers.get("host");
  if (origin && host) {
    try {
      if (new URL(origin).host === host) return { ok: true };
    } catch {
      /* malformed Origin header — fall through to reject */
    }
  }
  return { ok: false, reason: "cross_origin" };
}

// ---------------------------------------------------------------------------
// unit-curation predicates  (#540 / ADR-005 Amendment 1 § A1.2)
//
// Role membership is data-derived (a `UnitAdmin` row, not an SSO group) and
// re-checked per POST. The per-unit lookup runs once, returns the actor's
// effective role on that unit, then the pure predicates above consume it.
// This keeps the existing module's "caller fetches, predicate is pure" shape
// (see `authorizeRevoke`) for everything in /api/edit.
// ---------------------------------------------------------------------------

/** The three unit kinds — matches `EntityType` for unit-typed entries. */
export type UnitKind = "department" | "division" | "center";

/**
 * A unit reference for predicate input. `parentDeptCode` is REQUIRED for a
 * division (the dept→division cascade reads it). Callers pass `null` if a
 * division's `deptCode` is unknown — the lookup then treats it as not-found
 * for cascade purposes, never throws.
 */
export type UnitRef =
  | { kind: "department"; code: string }
  | { kind: "division"; code: string; parentDeptCode: string | null }
  | { kind: "center"; code: string };

/**
 * The actor's effective role on a unit, **after** applying the dept→division
 * cascade. `none` means the actor has no `UnitAdmin` row that covers this
 * unit (`canEditUnit` and `canManageAccess` will deny with the appropriate
 * reason). `owner` subsumes `curator` — Amendment 1 § A1.2.
 */
export type EffectiveUnitRole = "owner" | "curator" | "none";

/** Minimal Prisma surface this module reads. Mock-friendly for unit tests. */
export type UnitAdminLookup = {
  unitAdmin: {
    findMany: (args: {
      where: {
        cwid: string;
        OR: Array<{ entityType: "department" | "division" | "center"; entityId: string }>;
      };
      select: { entityType: true; entityId: true; role: true };
    }) => Promise<
      Array<{
        entityType: "department" | "division" | "center";
        entityId: string;
        role: "owner" | "curator";
      }>
    >;
  };
};

/**
 * Look up the actor's effective role on `unit`, applying the dept→division
 * cascade (Amendment 1 § A1.2 — a department-level grant cascades to the
 * department's divisions; division-level does not cascade upward).
 *
 * A Superuser is **not** considered here — superuser access is checked at the
 * predicate level (`canEditUnit` / `canManageAccess`), not by minting a
 * synthetic `owner` row, so the audit log records what role the actor
 * actually held.
 *
 * Single `findMany` covers both the direct row and (for a division) the
 * parent dept row in one query; the in-memory reduction below picks the
 * highest role found.
 */
export async function getEffectiveUnitRole(
  session: EditSession,
  unit: UnitRef,
  db: UnitAdminLookup,
): Promise<EffectiveUnitRole> {
  const lookups: Array<{ entityType: UnitKind; entityId: string }> = [
    { entityType: unit.kind, entityId: unit.code },
  ];
  if (unit.kind === "division" && unit.parentDeptCode) {
    lookups.push({ entityType: "department", entityId: unit.parentDeptCode });
  }

  const rows = await db.unitAdmin.findMany({
    where: { cwid: session.cwid, OR: lookups },
    select: { entityType: true, entityId: true, role: true },
  });

  // Owner > Curator > none. Any owner row wins; otherwise any curator row;
  // otherwise none. The cascade is already encoded by including the parent
  // department in the `OR` — a row in the result implicitly covers the unit.
  let best: EffectiveUnitRole = "none";
  for (const row of rows) {
    if (row.role === "owner") return "owner";
    if (row.role === "curator") best = "curator";
  }
  return best;
}

/**
 * Minimal Prisma surface for a flat core-owner lookup (cores inference).
 * Mock-friendly for unit tests, mirroring {@link UnitAdminLookup}.
 */
export type CoreOwnerLookup = {
  unitAdmin: {
    findUnique: (args: {
      where: {
        entityType_entityId_cwid: { entityType: FlatUnitKind; entityId: string; cwid: string };
      };
      select: { role: true };
    }) => Promise<{ role: "owner" | "curator" } | null>;
  };
};

/** Unit kinds with no cascade — one composite-key `UnitAdmin` lookup answers
 *  the role. `core` = a core facility; `institution` = an ED primary-
 *  organization code (lib/institutions.ts). */
export type FlatUnitKind = "core" | "institution" | "college";

/**
 * The actor's role on a flat unit: `UnitAdmin(entityType, entityId)` and
 * nothing else — no dept→division cascade. Superuser is NOT minted here (the
 * callers handle it) so the audit log records the role the actor actually held.
 *
 * The one exception: a Cores director (`session.isCoreDirector`, the
 * `core_director` functional role, `lib/auth/core-director.ts`) IS the Owner
 * of every core, current and future, so this answers "owner" for any core
 * without a per-core row. That is the role they actually hold, not a
 * synthetic superuser tier, so every `getCoreOwnerRole` caller and the core
 * branch of `/api/edit/grant` treat them exactly like a per-core Owner. Not
 * institutions: the role is about cores only.
 */
export async function getFlatUnitRole(
  session: EditSession,
  entityType: FlatUnitKind,
  entityId: string,
  db: CoreOwnerLookup,
): Promise<EffectiveUnitRole> {
  if (entityType === "core" && session.isCoreDirector === true) return "owner";
  const row = await db.unitAdmin.findUnique({
    where: { entityType_entityId_cwid: { entityType, entityId, cwid: session.cwid } },
    select: { role: true },
  });
  return row?.role ?? "none";
}

/**
 * The actor's role on a core facility. A core owner is
 * `UnitAdmin(entityType="core", entityId=coreId)`, or a Cores director (Owner
 * of every core). See {@link getFlatUnitRole};
 * superuser is handled in {@link authorizeCoreClaim}.
 */
export async function getCoreOwnerRole(
  session: EditSession,
  coreId: string,
  db: CoreOwnerLookup,
): Promise<EffectiveUnitRole> {
  return getFlatUnitRole(session, "core", coreId, db);
}

/**
 * `POST /api/edit/core-claim` (and the shared gate for `/api/edit/core`'s
 * content/leader writes + the `/edit/core/[coreId]` pages). An owner/curator of
 * the core, a Superuser, or — per the 2026-08-26 policy widening (decision #6,
 * `comms-steward-profile-editing-spec.md` §11) — a comms_steward may
 * claim/reject a (publication, core) usage candidate for THAT core. Pure given
 * the looked-up role. Cores were previously a separate domain with NO
 * comms_steward parity; the operator confirmed full curator-parity on cores
 * (content edits, leaders/roster, and this claim queue) reusing this one
 * predicate, so every core-gated surface picks up the widening for free.
 */
export function authorizeCoreClaim(
  session: EditSession,
  coreRole: EffectiveUnitRole,
): AuthzResult {
  // A content editor works every core's content, leaders and claim queue.
  if (session.isSuperuser || session.isCommsSteward || session.isContentEditor === true) {
    return ALLOW;
  }
  if (coreRole === "owner" || coreRole === "curator") return ALLOW;
  return { ok: false, reason: "not_core_owner" };
}

/**
 * `canEditUnit` — Amendment 1 § A1.2. The actor may edit the unit's
 * `description` / leadership / roster iff Superuser OR Owner OR Curator.
 * Pure given the lookup result. Denial reason `not_curator` matches the
 * SPEC's edge case 10 phrasing ("the actor lacks any unit-admin role").
 */
export function canEditUnit(
  session: EditSession,
  effectiveRole: EffectiveUnitRole,
): AuthzResult {
  // A comms_steward edits any EXISTING unit's content at curator parity
  // (description / leadership / roster) — comms-steward-profile-editing-spec.md
  // §3b "minus adding/remove org units" excludes only create/delete + grants,
  // not editing existing units. As of the 2026-08-26 policy widening
  // (decision #3), `canManageAccess` ALSO admits comms_steward now — it's
  // unit create/delete specifically that stays unwidened, not grants. A content
  // editor edits any existing unit's content too (never create or grants).
  if (session.isSuperuser || session.isCommsSteward || session.isContentEditor === true) {
    return ALLOW;
  }
  if (effectiveRole === "owner" || effectiveRole === "curator") return ALLOW;
  return { ok: false, reason: "not_curator" };
}

/**
 * `canManageAccess` — Amendment 1 § A1.2. Granting / revoking a `UnitAdmin`
 * row requires Owner role on the target unit (or Superuser). A Curator can
 * edit but cannot delegate — this is the load-bearing line that keeps
 * Curators from widening their own access via a self-granted Owner row.
 *
 * A comms_steward is also admitted, full stop — the 2026-08-26 policy
 * widening (decision #3, `comms-steward-profile-editing-spec.md` §11): FULL
 * access-management parity on every org unit kind (department / division /
 * center / core), uniformly, regardless of the actor's own `effectiveRole`
 * on that unit. This is deliberately NOT kind-specific — do not special-case
 * cores here or anywhere `canManageAccess` is read. It does not touch the
 * Curator-non-delegation line above, which still turns on `effectiveRole`
 * alone for a non-steward, non-superuser actor.
 */
export function canManageAccess(
  session: EditSession,
  effectiveRole: EffectiveUnitRole,
): AuthzResult {
  if (session.isSuperuser || session.isCommsSteward) return ALLOW;
  if (effectiveRole === "owner") return ALLOW;
  return { ok: false, reason: "not_unit_owner" };
}

/**
 * `canGrant` — Amendment 1 § A1.2 and § A1.3 T1/T2. A Superuser grants any
 * role on any unit. An Owner of unit `V` may grant `owner` or `curator` on
 * `V` (or, by cascade, on `V`'s child divisions when `V` is a department).
 * Two distinct denials so triage can tell them apart:
 *
 *   - `scope_violation`: actor has no role on the target subtree at all —
 *     they are reaching outside their scope (T2).
 *   - `authority_violation`: actor is in scope but holds only Curator —
 *     they cannot delegate (T1, the rule that Curators grant nothing).
 *
 * The split matches Amendment 1 § A1.5 #1 — the event payload also carries
 * the target `role` so an `authority_violation` makes plain *which* role the
 * actor failed to mint.
 *
 * A comms_steward is modeled on the Superuser branch — the 2026-08-26 policy
 * widening (decision #3, `comms-steward-profile-editing-spec.md` §11): FULL
 * access-management parity on every unit, every kind, so a steward grants
 * either role anywhere even though they hold no `unit_admin` row of their
 * own (`effectiveRole` stays whatever it actually is — "none" for a steward
 * with no personal grant — for the audit log's sake; it just never gates
 * them). This does not touch the Curator (`authority_violation`) or no-role
 * (`scope_violation`) denials for a NON-steward, non-superuser actor.
 */
export function canGrant(
  session: EditSession,
  effectiveRole: EffectiveUnitRole,
  _targetRole: "owner" | "curator",
): AuthzResult {
  if (session.isSuperuser || session.isCommsSteward) return ALLOW;
  if (effectiveRole === "none") return { ok: false, reason: "scope_violation" };
  if (effectiveRole === "curator") return { ok: false, reason: "authority_violation" };
  // effectiveRole === "owner": Amendment 1 § A1.4 C — owner→owner is permitted
  // (the deliberate widening; T1/T4 mitigated by the rest of the predicate).
  return ALLOW;
}

// Amendment 1's pure `canProxyEdit` predicate (and its `proxy_target_not_in_unit`
// denial) was RETIRED in Amendment 4 P4. It was never wired into any route — the
// role-derived path a route actually calls is
// `lib/edit/unit-scholar-authz.ts:resolveEditableUnitViaUnitAdmin` — and its
// load-bearing invariant ("roster membership never confers profile-edit rights —
// the whole point of T3") is the deliberate OPPOSITE of Amendment 4 D1, which
// counts the curator-editable `DivisionMembership` roster as conferring
// membership. Keeping a same-axis predicate with contradictory semantics would
// only invite a future miswire, so it was removed rather than left dead.

// ---------------------------------------------------------------------------
// denial telemetry
// ---------------------------------------------------------------------------

/**
 * Emit one `edit_authz_denied` line for a `403` on the edit surface (B02). The
 * route calls this whenever a predicate above returns `{ ok: false }`.
 *
 * Unit-curation callers (#540) pass `targetEntityType` + `targetEntityId` —
 * Amendment 1 § A1.5 #1's generalized event payload — and `role` for grant
 * denials (`authority_violation` / `scope_violation`).
 */
export function logEditDenial(params: {
  actorCwid: string;
  targetCwid: string;
  path: string;
  reason: string;
  /** `UnitKind` plus the flat kinds — cores and institutions never appear in
   *  `UnitRef`/`UnitKind` itself (no dept→division-style cascade), but the
   *  grant route logs denials for their grants too. */
  targetEntityType?: UnitKind | FlatUnitKind;
  targetEntityId?: string;
  role?: "owner" | "curator";
}): void {
  logAuthzDenied({
    actor_cwid: params.actorCwid,
    target_cwid: params.targetCwid,
    path: params.path,
    reason: params.reason,
    ...(params.targetEntityType ? { target_entity_type: params.targetEntityType } : {}),
    ...(params.targetEntityId ? { target_entity_id: params.targetEntityId } : {}),
    ...(params.role ? { role: params.role } : {}),
  });
}
