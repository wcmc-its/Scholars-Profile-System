/**
 * Server-side resolution for `POST /api/edit/request-change` (#160 Phase 2,
 * `docs/self-edit-request-change-server-mailer-plan.md`).
 *
 * The client sends only `(attribute, issueId, …)`; the recipient is resolved
 * here from the **server-trusted** `REQUEST_A_CHANGE` config — the client never
 * names an address (recipient-tampering guard, SPEC § 6). Only a `route` issue
 * (or an `explain` issue's `fallbackEmail`) sends; a `self-service` issue or a
 * no-fallback `explain` resolves to `no-send` (the UI never POSTs these, so this
 * is defense in depth, not the primary gate).
 */
import { REQUEST_A_CHANGE, SUPPORT_EMAIL, type RequestAttribute } from "@/lib/edit/request-a-change";
import { siteBaseUrl } from "@/lib/site-url";
import { htmlToPlainText } from "@/lib/utils";

/** Human label per attribute — drives the email subject + body (mirrors the dialog map). */
const ATTRIBUTE_LABEL: Record<RequestAttribute, string> = {
  "name-title": "Name & title",
  photo: "Photo",
  appointments: "Positions & appointments",
  education: "Education",
  funding: "Funding",
  "funding-reporter": "Funding",
  publications: "Publications",
  "org-unit": "Org Unit",
  coi: "Conflicts of interest",
  mentees: "Mentees",
  "profile-url": "Profile URL",
};

/** Type guard — is this client-supplied value a known attribute? */
export function isRequestAttribute(value: unknown): value is RequestAttribute {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(REQUEST_A_CHANGE, value);
}

export type ResolvedRoute =
  | {
      kind: "send";
      to: string;
      cc?: string;
      office: string;
      /** ITS Support owns it, so it can be filed as a ServiceNow ticket (#520). */
      ticketable: boolean;
      sourceSystem?: string;
      issueLabel: string;
      attributeLabel: string;
    }
  | { kind: "no-send" };

/**
 * Resolve `(attribute, issueId)` to a recipient from the trusted config. Unknown
 * attribute/issue, or a non-routable shape, returns `no-send` (the endpoint 400s
 * `not_routable`).
 */
export function resolveRequestChange(attribute: RequestAttribute, issueId: string): ResolvedRoute {
  const issue = REQUEST_A_CHANGE[attribute]?.issues.find((i) => i.id === issueId);
  if (!issue) return { kind: "no-send" };

  const attributeLabel = ATTRIBUTE_LABEL[attribute];
  const a = issue.action;
  if (a.kind === "route") {
    return {
      kind: "send",
      to: a.email,
      cc: a.cc,
      office: a.office,
      ticketable: a.email === SUPPORT_EMAIL,
      sourceSystem: a.sourceSystem,
      issueLabel: issue.label,
      attributeLabel,
    };
  }
  if (a.kind === "explain" && a.fallbackEmail) {
    return {
      kind: "send",
      to: a.fallbackEmail,
      office: "Scholars support",
      ticketable: a.fallbackEmail === SUPPORT_EMAIL,
      issueLabel: issue.label,
      attributeLabel,
    };
  }
  return { kind: "no-send" };
}

/** Strip CR/LF from a single-line field so the structured body stays well-formed. */
function oneLine(value: string): string {
  // Item labels can be PubMed titles with inline markup (`<i>BRCA1</i>`);
  // the email is plain text, so strip tags and decode entities.
  return htmlToPlainText(value, Number.POSITIVE_INFINITY);
}

/** The fixed subject for an attribute — never user free text (no injection vector). */
export function subjectFor(attributeLabel: string): string {
  return `Scholars profile correction: ${attributeLabel}`;
}

/**
 * Compose the structured plain-text body (SPEC § 3.4). The single-line fields
 * (scholar, profile, issue, item, source, signature) are CR/LF-collapsed for
 * format integrity; the free-text `detail` is preserved as the multi-line
 * message content. `targetName` is looked up server-side (never client-supplied)
 * so the recipient can identify whose profile the request is about without
 * relying on the free-text box (#2480). When the actor is acting on another
 * scholar (superuser), the signature names the target too.
 */
export function composeBody(opts: {
  attribute: RequestAttribute;
  targetCwid: string;
  targetName: string | null;
  issueLabel: string;
  itemLabel?: string;
  sourceSystem?: string;
  detail?: string;
  actorCwid: string;
  /** Actor's display name, resolved server-side; the bare CWID only when unknown. */
  actorName?: string | null;
}): string {
  const scholarLine = opts.targetName
    ? `${oneLine(opts.targetName)} (${oneLine(opts.targetCwid)})`
    : oneLine(opts.targetCwid);
  const lines = [
    `Scholar: ${scholarLine}`,
    `Profile: ${siteBaseUrl()}/edit/scholar/${encodeURIComponent(opts.targetCwid)}?attr=${opts.attribute}`,
    `Issue: ${oneLine(opts.issueLabel)}`,
    `Item: ${opts.itemLabel ? oneLine(opts.itemLabel) : "(whole section)"}`,
  ];
  if (opts.sourceSystem) lines.push(`Source: ${oneLine(opts.sourceSystem)}`);

  const detail = (opts.detail ?? "").trim();
  lines.push("", detail.length > 0 ? detail : "(no additional detail provided)", "");

  const actor = opts.actorName
    ? `${oneLine(opts.actorName)} (${oneLine(opts.actorCwid)})`
    : oneLine(opts.actorCwid);
  const onBehalf =
    opts.targetCwid && opts.targetCwid !== opts.actorCwid ? ` on behalf of ${scholarLine}` : "";
  lines.push(`Sent from the WCM Scholars profile editor by ${actor}${onBehalf}.`);

  return lines.join("\n");
}

/** The subject of the courtesy receipt sent back to the submitter. */
export function receiptSubjectFor(attributeLabel: string): string {
  return `Your Scholars profile change request: ${attributeLabel}`;
}

/**
 * Compose the courtesy receipt the submitter gets (opt-out, default on). It
 * restates what they sent and where it went — no action required of them. The
 * free-text `detail` is preserved; single-line fields are CR/LF-collapsed.
 */
export function composeReceiptBody(opts: {
  issueLabel: string;
  itemLabel?: string;
  office: string;
  detail?: string;
  /** ServiceNow number, when the request was filed as a ticket. */
  ritm?: string;
  ritmUrl?: string;
}): string {
  const lines = [
    "You submitted a change request from your WCM Scholars profile. Here's a copy for your records.",
    "",
    `Issue: ${oneLine(opts.issueLabel)}`,
    `Item: ${opts.itemLabel ? oneLine(opts.itemLabel) : "(whole section)"}`,
    `Routed to: ${oneLine(opts.office)}`,
  ];
  if (opts.ritm) lines.push(`ServiceNow request: ${opts.ritm}${opts.ritmUrl ? ` (${opts.ritmUrl})` : ""}`);
  const detail = (opts.detail ?? "").trim();
  lines.push("", detail.length > 0 ? detail : "(no additional detail provided)", "");
  lines.push(
    `${oneLine(opts.office)} will follow up if they need more information. You don't need to do anything else.`,
    "",
    "WCM Scholars",
  );
  return lines.join("\n");
}
