/**
 * UnitAccessCard — the unit access-management panel (#540 Phase 7,
 * `unit-curation-edit-ui-spec.md` § 4). Lists the unit's `unit_admin` rows and
 * lets an Owner/Superuser grant or revoke Owner/Curator. POSTs `/api/edit/grant`
 * (`{ entityType, entityId, cwid, role, action }`).
 *
 * Grantees are often administrative staff with no Scholar profile, so the
 * server-side context can only supply the CWID for those rows. The card
 * re-resolves names client-side via `/api/directory/people?cwids=…`.
 *
 * Self-revoke guard: the row matching the acting session's CWID has a disabled
 * Remove (the Superuser is the backstop, but a self-revoke would lock the actor
 * out of this very surface — mirrors the `/api/edit/grant` T7 guard). Per the
 * SPEC there is deliberately no last-Owner guard.
 *
 * ED-locked guard (#728 § 2.2 #3 / § 5 MUST-7): a row sourced from the nightly
 * Web Directory (Enterprise Directory) import — `source` LIKE `ED:%` — is
 * read-only here for EVERYONE (superusers included); the role is changed at the
 * source, not here. The `/api/edit/grant` route enforces this server-side and
 * returns `ed_locked`; we mirror it by hiding Remove on those rows.
 */
"use client";

import * as React from "react";
import { Lock } from "lucide-react";

import { ConfirmDialog } from "@/components/edit/confirm-dialog";
import {
  DirectoryPeopleTypeahead,
  type DirectoryValue,
} from "@/components/edit/directory-people-typeahead";
import { EditPanel } from "@/components/edit/edit-panel";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { cn } from "@/lib/utils";

type AccessRow = {
  cwid: string;
  name: string;
  title: string | null;
  /** Left WCM: ED no longer lists them as active, or their Scholar row is departed. */
  inactive?: boolean;
  role: "owner" | "curator";
  grantedBy: string | null;
  /** Server-resolved display name for `grantedBy`; null/absent ⇒ show the CWID. */
  grantedByName?: string | null;
  grantedAt: Date;
  /** Provenance (#728): "manual" for human grants; "ED:…" for Web Directory
   *  (Enterprise Directory) imports. ED-sourced rows are read-only here. */
  source?: string;
};

/** Whether a row is owned by the ED import and so can't be removed in this UI —
 *  mirrors the `/api/edit/grant` server gate (`source` LIKE `ED:%`). */
function isEdLocked(row: AccessRow): boolean {
  return row.source?.startsWith("ED:") ?? false;
}

const ED_LOCKED_HINT =
  "This access comes from Web Directory, which is the source of record. Only a Department Administrator can change or remove it there; Scholars picks up the change overnight.";

/** The Web Directory org-unit editor. ED grants only ever land on a unit whose
 *  Scholars code IS the ED N-code (etl/ed-admins `resolveUnit`), so the code is
 *  safe to put in the path. */
function webDirectoryEditUrl(code: string): string {
  return `https://directory.weill.cornell.edu/orgunits/${encodeURIComponent(code)}/edit`;
}

export type UnitAccessCardProps = {
  /** Cores-as-org-units P3: `"core"` reuses this card as-is — the component
   *  never branches on unit kind beyond this type + the two lookups below, and
   *  cores are already a valid `/api/edit/grant` `entityType` (P2, #2409). */
  entityType: "department" | "division" | "center" | "core" | "institution" | "college";
  entityId: string;
  access: ReadonlyArray<AccessRow> | null;
  actorCwid: string;
  /** Heading id for `aria-labelledby`, passed through to `EditPanel`. Defaults
   *  to the shared `panel-heading` constant — override when this card renders
   *  as a sibling of other panels on the same page (e.g. `/edit/core/[coreId]`,
   *  a flat page with no attribute rail to guarantee only one panel mounts). */
  headingId?: string;
  /** A content editor reads the access list but never grants or removes. */
  readOnly?: boolean;
  /** A student program unit or one of its programs: program wording. */
  studentProgram?: boolean;
  /** Ithaca login step 4: a center, ITHACA_LOGIN on, and a superuser or comms
   *  steward viewing — the Grant row offers a Cornell (Ithaca) NetID, granted
   *  on `netid@cornell.edu`. */
  cornellGrantable?: boolean;
};

const CASCADE_HINT: Record<UnitAccessCardProps["entityType"], string | null> = {
  department: "An Owner or Curator here covers this department and its divisions.",
  division: "An Owner or Curator here covers only this division.",
  center: null,
  core: null,
  institution: "An Owner or Curator here can edit the profiles of this institution's scholars.",
  college: "An Owner or Curator here confirms ORCID iDs for this college's people. An Owner adds WCM (CWID) people only.",
};

export function UnitAccessCard({
  entityType,
  entityId,
  access,
  actorCwid,
  headingId,
  readOnly = false,
  cornellGrantable = false,
  studentProgram = false,
}: UnitAccessCardProps) {
  // Defensive: the rail only mounts this panel for Owner/Superuser, where
  // `access` is non-null. A null slips through ⇒ render nothing.
  const [rows, setRows] = React.useState<AccessRow[]>(access ? [...access] : []);
  const [names, setNames] = React.useState<Map<string, { name: string; title: string | null }>>(
    new Map(),
  );
  const [addValue, setAddValue] = React.useState<DirectoryValue | null>(null);
  const [addRole, setAddRole] = React.useState<"owner" | "curator">("curator");
  const [addSource, setAddSource] = React.useState<"wcm" | "cornell">("wcm");
  // A Cornell pick with a WCM identity is granted on that CWID (they sign in
  // as it, Ithaca login step 2); any other Cornell pick on its NetID eppn.
  const addCwid =
    addValue === null
      ? null
      : addValue.netid === undefined
        ? addValue.cwid
        : (addValue.wcmMatch ?? `${addValue.netid.toLowerCase()}@cornell.edu`);
  const partnerPick = addCwid !== null && addCwid.endsWith("@cornell.edu");
  const effectiveRole = addRole;
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [revokeTarget, setRevokeTarget] = React.useState<AccessRow | null>(null);

  // Hydrate display names for grantees the server couldn't resolve (a unit
  // admin with no Scholar row shows up with `name === cwid`).
  // Also granters with no name: right after a grant the optimistic row has only
  // the actor's CWID when the server never resolved them (no Scholar row).
  // A granter who is also a named grantee here needs no lookup.
  const rowName = (cwid: string) => rows.find((r) => r.cwid === cwid && r.name !== cwid)?.name;
  const unresolved = [
    ...new Set([
      ...rows.filter((r) => r.name === r.cwid).map((r) => r.cwid),
      ...rows
        .filter(
          (r) =>
            r.grantedBy && !r.grantedByName && r.grantedBy !== "ED-ETL" && !rowName(r.grantedBy),
        )
        .map((r) => r.grantedBy as string),
    ]),
  ];
  const unresolvedKey = unresolved.join(",");
  React.useEffect(() => {
    if (unresolvedKey.length === 0) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/directory/people?cwids=${encodeURIComponent(unresolvedKey)}`);
        const data = (await res.json()) as
          | { ok: true; people: Array<{ cwid: string; name: string; title: string | null }> }
          | { ok: false };
        if (cancelled || !res.ok || data.ok !== true) return;
        setNames((prev) => {
          const next = new Map(prev);
          for (const p of data.people) next.set(p.cwid, { name: p.name, title: p.title });
          return next;
        });
      } catch {
        // Degraded: the table keeps showing CWIDs. Not an error state.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [unresolvedKey]);

  if (access === null) return null;

  function granterName(row: AccessRow): string | null | undefined {
    if (row.grantedByName || !row.grantedBy) return row.grantedByName;
    return rowName(row.grantedBy) ?? names.get(row.grantedBy)?.name;
  }

  function displayName(row: AccessRow): { name: string; title: string | null } {
    if (row.name !== row.cwid) return { name: row.name, title: row.title };
    return names.get(row.cwid) ?? { name: row.cwid, title: row.title };
  }

  async function grant() {
    if (!addValue || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/edit/grant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          entityType,
          entityId,
          cwid: addCwid,
          role: effectiveRole,
          action: "grant",
          ...(partnerPick ? { name: addValue.name } : {}),
        }),
      });
      const data = (await res.json()) as { ok: boolean; error?: string };
      if (!res.ok || data.ok !== true) {
        setError(mapErrorToMessage(data.error ?? ""));
        return;
      }
      // The actor's own name for the optimistic "Granted by", from rows the
      // server already resolved; null ⇒ the CWID until the next page load.
      const actorName =
        rows.find((r) => r.grantedBy === actorCwid && r.grantedByName)?.grantedByName ??
        rows.find((r) => r.cwid === actorCwid && r.name !== r.cwid)?.name ??
        null;
      setRows((prev) => {
        const without = prev.filter((r) => r.cwid !== addCwid);
        return [
          ...without,
          {
            cwid: addCwid!,
            name: addValue.name,
            title: addValue.title,
            inactive: addValue.active === false,
            role: effectiveRole,
            grantedBy: actorCwid,
            grantedByName: actorName,
            grantedAt: new Date(),
          },
        ];
      });
      setAddValue(null);
      setAddRole("curator");
    } finally {
      setBusy(false);
    }
  }

  async function revoke(row: AccessRow) {
    setError(null);
    const res = await fetch("/api/edit/grant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        entityType,
        entityId,
        cwid: row.cwid,
        role: row.role,
        action: "revoke",
      }),
    });
    const data = (await res.json()) as { ok: boolean; error?: string };
    if (!res.ok || data.ok !== true) {
      setError(mapErrorToMessage(data.error ?? ""));
      throw new Error("revoke_failed");
    }
    setRows((prev) => prev.filter((r) => r.cwid !== row.cwid));
    setRevokeTarget(null);
  }

  const noun =
    studentProgram && entityType === "department"
      ? "unit"
      : studentProgram && entityType === "division"
        ? "program"
        : entityType;
  const hint = !studentProgram
    ? CASCADE_HINT[entityType]
    : entityType === "department"
      ? "An Owner or Curator here covers this unit and every program in it."
      : "An Owner or Curator here covers only this program.";

  return (
    <EditPanel
      slot="unit-access-card"
      headingId={headingId}
      heading="Access"
      description={`Owners, curators and communications stewards can edit this ${noun}. Owners and communications stewards can also manage access.`}
    >
      <div className="flex flex-col gap-3">
        {hint && <p className="text-muted-foreground text-sm">{hint}</p>}

        {rows.length === 0 ? (
          <p className="text-muted-foreground text-sm" data-testid="unit-access-empty">
            No one has been granted access yet.
          </p>
        ) : (
          // Edit Center / Edit Org Unit mockups (2026-09-25): one compact row per
          // grant — person, role chip, "Granted by … · date", Remove.
          <ul
            className="border-apollo-border divide-apollo-border divide-y overflow-hidden rounded-[10px] border text-sm"
            data-testid="unit-access-table"
          >
            {rows.map((row) => {
              const isSelf = row.cwid === actorCwid;
              const edLocked = isEdLocked(row);
              const removeTitle = isSelf ? "You can't remove your own access." : undefined;
              const shown = displayName(row);
              return (
                <li
                  key={row.cwid}
                  className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-3.5 py-2.5 md:grid-cols-[minmax(0,1fr)_80px_minmax(0,220px)_auto]"
                  data-testid={`unit-access-row-${row.cwid}`}
                >
                  <div className="flex min-w-0 flex-col">
                    {/* No ScholarHoverCard here: this card also mounts on the core
                        editor, whose admins the scholar-card route doesn't admit. */}
                    <span className="flex min-w-0 items-baseline gap-1.5">
                      <span className="truncate font-[550]">{shown.name}</span>
                      <span className="text-muted-foreground shrink-0 font-mono text-xs">{row.cwid}</span>
                      {row.inactive && (
                        <span
                          className="bg-apollo-surface-2 text-muted-foreground shrink-0 rounded-full px-2 py-px text-[11.5px]"
                          title="No longer active in the WCM directory. This access is likely stale."
                          data-testid={`unit-access-inactive-${row.cwid}`}
                        >
                          Inactive
                        </span>
                      )}
                    </span>
                    {shown.title && (
                      <span className="text-muted-foreground truncate text-[12.5px]">{shown.title}</span>
                    )}
                  </div>
                  <span
                    className={cn(
                      "col-start-1 row-start-2 w-fit rounded-full px-2 py-px text-[12.5px] capitalize md:col-start-2 md:row-start-1",
                      row.role === "owner"
                        ? "bg-apollo-slate-tint text-apollo-slate"
                        : "bg-apollo-surface-2 text-foreground",
                    )}
                  >
                    {row.role}
                  </span>
                  <span className="text-muted-foreground col-span-2 text-[12.5px] md:col-span-1">
                    Granted by <span>{formatGrantedBy(row.grantedBy, granterName(row))}</span>
                    {formatGrantedAt(row.grantedAt) !== "—" && (
                      <> · <span className="tabular-nums">{formatGrantedAt(row.grantedAt)}</span></>
                    )}
                  </span>
                  {/* The Button carries `disabled:pointer-events-none`, so `title` on a
                      disabled Remove never fires and the row reads as broken rather than
                      governed. ED-locked rows say so in the open, LOCKED-style: neutral +
                      lock + text, no hue. `title` stays for the self-removal case. */}
                  <div className="col-start-2 row-start-1 flex items-center justify-end gap-2 md:col-start-4">
                    {edLocked && (
                      <a
                        href={webDirectoryEditUrl(entityId)}
                        target="_blank"
                        rel="noopener noreferrer"
                        title={ED_LOCKED_HINT}
                        className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-xs whitespace-nowrap underline-offset-2 hover:underline"
                        data-testid={`unit-access-ed-locked-note-${row.cwid}`}
                      >
                        <Lock className="size-3" aria-hidden />
                        Managed in Web Directory
                        <span className="sr-only">. {ED_LOCKED_HINT} (opens in a new tab)</span>
                      </a>
                    )}
                    {/* No Remove on an ED row: Web Directory is authoritative, so a
                        disabled button only reads as broken. */}
                    {readOnly || edLocked ? null : (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={isSelf || busy}
                        title={removeTitle}
                        onClick={() => setRevokeTarget(row)}
                        className="text-destructive hover:text-destructive"
                        data-testid={`unit-access-remove-${row.cwid}`}
                      >
                        Remove
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        {readOnly ? null : (
          <div
            className="bg-apollo-page border-apollo-border-strong flex flex-wrap items-center gap-2 rounded-[10px] border border-dashed px-3 py-2.5"
            data-slot="unit-access-add"
          >
            <span className="text-[13px] font-medium">Grant</span>
            {cornellGrantable && (
              <div
                className="border-apollo-border flex w-fit overflow-hidden rounded-md border"
                role="group"
                aria-label="Directory source"
              >
                {(
                  [
                    ["wcm", "WCM"],
                    ["cornell", "Cornell"],
                  ] as ReadonlyArray<readonly ["wcm" | "cornell", string]>
                ).map(([value, label], i) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => {
                      setAddSource(value);
                      setAddValue(null);
                    }}
                    aria-pressed={addSource === value}
                    className={`px-2.5 py-[3px] text-[13px] font-medium transition-colors ${i > 0 ? "border-apollo-border border-l" : ""} ${
                      addSource === value ? "bg-apollo-maroon text-white" : "text-muted-foreground hover:bg-accent"
                    }`}
                    data-testid={`grant-source-${value}`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
            <div className="min-w-[180px] flex-1">
              <DirectoryPeopleTypeahead
                idPrefix="grant"
                value={addValue}
                onChange={setAddValue}
                source={cornellGrantable ? addSource : "wcm"}
                showCwid
              />
            </div>
            <RadioGroup
              value={effectiveRole}
              onValueChange={(v) => setAddRole(v as "owner" | "curator")}
              aria-label="Role"
              className="bg-apollo-surface-2 border-apollo-border flex gap-0.5 rounded-[7px] border p-0.5"
            >
              {(["curator", "owner"] as const).map((r) => (
                <label
                  key={r}
                  className={cn(
                    "cursor-pointer rounded-[5px] px-2.5 py-[3px] text-[13px] capitalize select-none has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-apollo-ring/40",
                    addRole === r
                      ? "text-foreground bg-white shadow-[0_1px_2px_rgba(34,30,28,0.12)]"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <RadioGroupItem value={r} className="sr-only" data-testid={`grant-role-${r}`} />
                  {r}
                </label>
              ))}
            </RadioGroup>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={grant}
              disabled={!addValue || busy}
              className="border-apollo-slate text-apollo-slate"
              data-testid="unit-access-grant"
            >
              {busy ? "Granting…" : "Grant access"}
            </Button>
          </div>
        )}

        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
      </div>

      <ConfirmDialog
        open={revokeTarget !== null}
        onOpenChange={(open) => !open && setRevokeTarget(null)}
        title="Remove this person's access?"
        description="They will no longer be able to edit this unit. You can grant access again later."
        reasonMode="none"
        confirmLabel="Remove"
        confirmVariant="destructive"
        onConfirm={() => (revokeTarget ? revoke(revokeTarget) : Promise.resolve())}
      />
    </EditPanel>
  );
}

/** The ED import stamps a synthetic non-CWID actor (`GRANTED_BY = "ED-ETL"`,
 *  etl/ed-admins/index.ts) — show its human name. Real CWIDs show their resolved name, else the CWID. */
function formatGrantedBy(grantedBy: string | null, grantedByName?: string | null): string {
  if (grantedBy === "ED-ETL") return "Web Directory";
  return grantedByName ?? grantedBy ?? "—";
}

function formatGrantedAt(d: Date): string {
  const date = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(date.getTime()) || date.getTime() === 0) return "—";
  // "Jul 13, 2026" — formatted in UTC so a date-only grant never shifts a day.
  return date.toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

function mapErrorToMessage(code: string): string {
  switch (code) {
    case "scope_violation":
    case "authority_violation":
    case "not_unit_owner":
      return "You don't have permission to manage access for this unit.";
    case "cannot_revoke_self":
      return "You can't remove your own access.";
    case "ed_locked":
      return ED_LOCKED_HINT;
    case "invalid_cwid":
      return "That person couldn't be found. Try a different search.";
    default:
      return "Something went wrong — please try again.";
  }
}
