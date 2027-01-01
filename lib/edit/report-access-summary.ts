/**
 * Who can open a report, as words — the ONE string source for the report
 * header's access badge (`components/edit/report-access-popover.tsx`) and the
 * reports index row's meta line (`app/edit/reports/page.tsx` →
 * `components/edit/reports-index.tsx`), so the two never disagree.
 *
 * Plain data in its own module, not in the "use client" popover: the index
 * page is a server component and computes each row's text here, so the grant
 * rows behind a "+ N others" count never cross into the client payload (a
 * function exported from a "use client" module can't be called on the
 * server). The popover re-exports everything below.
 */

/** The badge's default-audience labels. */
export const UNIT_AUDIENCE = "Unit owners and curators";
/** `UNIT_AUDIENCE` / `UNIT_RULE` while `LEADER_REPORT_ACCESS` is on — picked
 *  server-side by `unitReportAccess` (`lib/edit/unit-leader-access.ts`). */
export const LEADER_UNIT_AUDIENCE = "Unit owners, curators and leaders";
export const ADMIN_AUDIENCE = "All unit administrators";
export const PERSON_AUDIENCE = "Superusers and comms stewards";
export const UNIT_RULE =
  "Owners and Curators of the unit this report is opened for can run it, plus superusers and comms stewards.";
export const LEADER_UNIT_RULE =
  "Owners and Curators of the unit this report is opened for can run it, plus superusers and comms stewards. The unit's leaders can view it.";
export const ADMIN_RULE =
  "Every unit administrator — an Owner or Curator of any unit — can run it, plus superusers and comms stewards.";
/** The badge list's line under the default audience for a person-gated report
 *  with no note of its own: the audience name is the row's title already. */
export const PERSON_RULE_SHORT = "Always have access.";

/** The fields of the popover's props that the summary reads. */
export type AccessSummaryInput<R> =
  | { mode: "unit"; audience?: string; rule?: string }
  | { mode: "admin" }
  | { mode: "person"; audience?: string; note?: string; initialRows: ReadonlyArray<R> };

/** The default audience, its one-line rule, the per-person grant rows, and
 *  "+ N others" for those rows (null when there are none). `text` is the
 *  one-line form: "All unit administrators + 2 others". */
export function accessSummary<R>(props: AccessSummaryInput<R>): {
  audience: string;
  rule: string;
  rows: ReadonlyArray<R>;
  others: number;
  othersLabel: string | null;
  text: string;
} {
  const [audience, rule, rows]: [string, string, ReadonlyArray<R>] =
    props.mode === "person"
      ? [props.audience ?? PERSON_AUDIENCE, props.note ?? PERSON_RULE_SHORT, props.initialRows]
      : props.mode === "admin"
        ? [ADMIN_AUDIENCE, ADMIN_RULE, []]
        : [props.audience ?? UNIT_AUDIENCE, props.rule ?? UNIT_RULE, []];
  const others = rows.length;
  const othersLabel = others > 0 ? `+ ${others} other${others === 1 ? "" : "s"}` : null;
  return { audience, rule, rows, others, othersLabel, text: othersLabel ? `${audience} ${othersLabel}` : audience };
}

/** One grant row as the server hands it across the boundary — the
 *  `ReportAccessRow` shape with `grantedAt` as an ISO string. */
export type ReportAccessPopoverRow = {
  reportKey: string;
  scopeKey: string;
  cwid: string;
  /** The directory name captured at grant time; null on pre-column rows. */
  granteeName: string | null;
  /** Resolved display name: `preferredName ?? granteeName ?? cwid`. */
  name: string;
  grantedBy: string;
  /** ISO string — plain-serializable across the server/client boundary. */
  grantedAt: string;
};

/** Row-gated report: the grant list, and the manage controls when the
 *  viewer may change it. */
export type ReportAccessPopoverPersonProps = {
  mode: "person";
  reportKey: string;
  initialRows: ReadonlyArray<ReportAccessPopoverRow>;
  /** `[scopeKey, label]` pairs the sheet's add form offers, `"*"` included;
   *  the badge labels each row's program from them. */
  scopeOptions: ReadonlyArray<readonly [string, string]>;
  /** `canManageReportAccess(session)` — the badge's "Manage access" (and the
   *  sheet's Add / Remove) render only when true. The route enforces the same
   *  gate; this only hides controls that would 403. */
  canManage: boolean;
  /** Who else can always run it — defaults to superusers and comms stewards. */
  note?: string;
  /** The badge's default-audience label ("All unit administrators" for
   *  report 8); defaults to {@link PERSON_AUDIENCE}. */
  audience?: string;
  /** ITHACA_LOGIN on and a partner-grantable report: the add form offers a
   *  Cornell (Ithaca) NetID, granted as `netid@cornell.edu`. */
  cornellGrantable?: boolean;
};
