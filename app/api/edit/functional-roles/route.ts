/**
 * POST /api/edit/functional-roles — record, re-scope or revoke a manual
 * functional role assignment (`functional_role_grant`), or re-run the import
 * that mirrors existing holders, from the Administrators page's Functional
 * roles tab (`lib/edit/functional-roles.server.ts`).
 *
 * Body: `{ op, role?, cwid?, scopes?, name? }`.
 *   - `op`: "grant" | "set_scopes" | "revoke" | "import";
 *   - `role`: a `FUNCTIONAL_ROLES` key (not read for "import");
 *   - `cwid`: lowercased, then `/^[a-z][a-z0-9]{1,11}$/`, or a Cornell eppn
 *     `netid@cornell.edu` for the observer role only (not for "import");
 *   - `scopes` ("grant", "set_scopes"): a non-empty string array, each key
 *     one of the role's scope options (External Affairs: its functions,
 *     `communications` / `development`; Reporting: `"*"`, a report key, or
 *     `reportKey:scope`); normalized ("*" swallows the rest). A scope-less
 *     role (Cores director, `isScopelessRole`) takes no scopes: `scopes`
 *     must be absent or `[]`, and anything else is a 400 `invalid_scopes`;
 *   - `name` ("grant", optional): the picker's directory display name,
 *     stored as `grantee_name` when 1–255 chars, else null (never a 400).
 *
 * Gate order (mirrors `/api/edit/report-access`): the shared preamble →
 * not a superuser ⇒ 403 `not_superuser` BEFORE any body field is read →
 * validation ⇒ 400 → the write, one transaction with its audit row
 * (`actorCwid` is always the real human). "set_scopes" on a person with no
 * manual row ⇒ 404 `not_found` (an imported row is never addressable here).
 * "grant" for a person who already holds that role manually with DIFFERENT
 * scopes ⇒ 409 `already_granted` (nothing written; use "set_scopes"); the
 * same scopes again is an idempotent 200 with `changed: false`.
 * Responds with the full list the write re-read on the writer.
 *
 * While `FUNCTIONAL_ROLES_AUTHZ` is off, nothing here changes who can open
 * anything. When it is "on", a manual External Affairs, Reporting or Cores
 * director row ADDS
 * access through the existing gates (`lib/auth/functional-role-authz.ts`), so
 * a grant or revoke here takes effect on the grantee's next request.
 */
import { type NextRequest, type NextResponse } from "next/server";

import { logEditDenial } from "@/lib/edit/authz";
import { PARTNER_GRANTEE_PATTERN } from "@/lib/edit/report-access";
import { editError, editOk, logEditFailure, readEditRequest } from "@/lib/edit/request";
import {
  isFunctionalRole,
  isScopelessRole,
  normalizeScopes,
  type FunctionalRoleRow,
} from "@/lib/edit/functional-roles";
import {
  canManageFunctionalRoles,
  grantFunctionalRole,
  importFunctionalRoles,
  revokeFunctionalRole,
  setFunctionalRoleScopes,
  validScopes,
  withDirectoryNames,
} from "@/lib/edit/functional-roles.server";

const PATH = "/api/edit/functional-roles";
const GRANTEE_PATTERN = /^[a-z][a-z0-9]{1,11}$/;
const GRANTEE_NAME_MAX = 255;
const MAX_SCOPES = 50;

function granteeNameFrom(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length >= 1 && trimmed.length <= GRANTEE_NAME_MAX ? trimmed : null;
}

/** A scope-less role's `scopes`: absent or `[]` only. */
function scopelessFrom(value: unknown): string[] | null {
  if (value === undefined || (Array.isArray(value) && value.length === 0)) return [];
  return null;
}

function scopesFrom(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_SCOPES) return null;
  if (!value.every((v) => typeof v === "string")) return null;
  return normalizeScopes(value as string[]);
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  const req = await readEditRequest(request);
  if (!req.ok) return req.response;
  const { session, realCwid, impersonatedCwid, body, requestId } = req.ctx;

  if (!canManageFunctionalRoles(session)) {
    logEditDenial({
      actorCwid: session.cwid,
      targetCwid: session.cwid,
      path: PATH,
      reason: "not_superuser",
    });
    return editError(403, "not_superuser");
  }

  const { op } = body;
  if (op !== "grant" && op !== "set_scopes" && op !== "revoke" && op !== "import") {
    return editError(400, "invalid_op", "op");
  }

  const actor = { actorCwid: realCwid, impersonatedCwid, requestId };

  if (op === "import") {
    try {
      const result = await importFunctionalRoles(actor);
      return editOk({
        op,
        changed: result.added + result.updated + result.removed > 0,
        added: result.added,
        updated: result.updated,
        removed: result.removed,
        rows: result.rows,
      });
    } catch (err) {
      logEditFailure(PATH, err);
      return editError(500, "write_failed");
    }
  }

  const { role } = body;
  if (!isFunctionalRole(role)) {
    return editError(400, "invalid_role", "role");
  }
  const cwid = typeof body.cwid === "string" ? body.cwid.trim().toLowerCase() : "";
  // A Cornell NetID grantee (`netid@cornell.edu`, plan 2026-12-09) may hold
  // observer and nothing else; revoking any role from one stays allowed.
  const partnerGrantee = PARTNER_GRANTEE_PATTERN.test(cwid);
  if (!GRANTEE_PATTERN.test(cwid) && !partnerGrantee) {
    return editError(400, "invalid_cwid", "cwid");
  }
  if (partnerGrantee && op !== "revoke" && role !== "observer") {
    return editError(400, "partner_observer_only", "role");
  }
  let scopes: string[] = [];
  if (op !== "revoke") {
    const parsed = isScopelessRole(role) ? scopelessFrom(body.scopes) : scopesFrom(body.scopes);
    if (!parsed || !validScopes(role, parsed)) {
      return editError(400, "invalid_scopes", "scopes");
    }
    scopes = parsed;
  }

  let changed: boolean;
  let rows: FunctionalRoleRow[];
  try {
    if (op === "grant") {
      const result = await grantFunctionalRole({
        ...actor,
        role,
        cwid,
        scopes,
        granteeName: granteeNameFrom(body.name),
      });
      // Already holds this role manually with other scopes: nothing was
      // written, so this is not a success. Re-scoping is "set_scopes".
      if (result.conflict) return editError(409, "already_granted");
      ({ changed, rows } = result);
    } else if (op === "set_scopes") {
      const result = await setFunctionalRoleScopes({ ...actor, role, cwid, scopes });
      if (!result.found) return editError(404, "not_found");
      ({ changed, rows } = result);
    } else {
      ({ changed, rows } = await revokeFunctionalRole({ ...actor, role, cwid }));
    }
  } catch (err) {
    logEditFailure(PATH, err);
    return editError(500, "write_failed");
  }

  // Names from ED for staff with no Scholar row, after the write committed
  // (fail-soft: the CWID shows on any directory error).
  ({ rows } = await withDirectoryNames(rows));
  return editOk({ op, changed, rows });
}
