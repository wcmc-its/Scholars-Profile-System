"use client";

/** Emailing researchers: the "Email selected (BCC)" dialog and the "Email individually" queue, with
 *  the address and pitch requests behind them. What the dialogs show stays in their components. */
import { useState } from "react";

import type { TargetedPerson } from "@/components/edit/matcha-targeted-dialog";
import type { BriefWire } from "@/lib/edit/matcha-brief-types";
import { buildGroupEmail } from "@/lib/edit/matcha-email";

/** What `/api/edit/matcha/contacts` returns. Held only in the open dialog's state. */
type ContactsResult = {
  contacts: { cwid: string; name: string; email: string }[];
  missing: { cwid: string; name: string }[];
  officer: { name: string; email: string | null; dept?: string | null };
};

/** POST to the gated pitch route; throws on any failure. */
async function postPitch(payload: { submissionId: string | null; cwid?: string }): Promise<{
  pitch?: string;
  subject?: string;
  bullets?: string[];
  idea?: string;
}> {
  const r = await fetch("/api/edit/matcha/pitch", {
    method: "POST",
    headers: { "content-type": "application/json" },
    credentials: "same-origin",
    cache: "no-store",
    body: JSON.stringify(payload),
  });
  const body = (await r.json().catch(() => null)) as
    | ({ ok?: boolean } & Record<string, unknown>)
    | null;
  if (!r.ok || !body?.ok) throw new Error("pitch_unavailable");
  return body as never;
}

export type EmailDialogState =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | (ContactsResult & {
      kind: "ready";
      subject: string;
      body: string;
      /** After "Copy addresses": "ok", or "manual" when the clipboard refused (shown to select). */
      copied: "ok" | "manual" | null;
    });

const CONTACT_ERRORS: Record<string, string> = {
  over_contact_cap: "Email addresses are available for 50 or fewer people at a time.",
  not_developer_contact: "Only Matcha drafters can email researchers.",
  impersonation_readonly: "Emailing is not available while viewing as someone else.",
};

/** The policy cap the contacts route enforces (`SCHOLAR_EXPORT_CAP`); this copy disables the
 *  button rather than letting the server refuse. */
export const CONTACT_MAX = 50;

export function useEmailDialogs({
  submissionId,
  contactOn,
  contactFocus,
  effectiveRequester,
  eligibleRows,
  shortlistRows,
  briefMap,
}: {
  submissionId: string | null;
  /** This viewer may email researchers. */
  contactOn: boolean;
  /** The search's focus and requester, for the message text. */
  contactFocus: string;
  effectiveRequester: string | undefined;
  /** The current view, and its ticked rows, both in rank order. */
  eligibleRows: readonly { c: { cwid: string; name: string } }[];
  shortlistRows: readonly { c: { cwid: string; name: string } }[];
  briefMap: ReadonlyMap<string, BriefWire>;
}) {
  // Matcha contact — the "Email selected (BCC)" dialog. Null = closed.
  const [emailDialog, setEmailDialog] = useState<EmailDialogState | null>(null);
  // Matcha targeted messages — the "Email individually" queue: its people, snapshotted on open.
  const [targetedPeople, setTargetedPeople] = useState<TargetedPerson[] | null>(null);

  /** Addresses for `cwids`, resolved on CLICK by the gated route — never at render, never stored. */
  async function fetchContacts(cwids: readonly string[]): Promise<ContactsResult> {
    const r = await fetch("/api/edit/matcha/contacts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "same-origin",
      cache: "no-store",
      body: JSON.stringify({ submissionId, cwids }),
    });
    const body = (await r.json().catch(() => null)) as
      | (Partial<ContactsResult> & { ok?: boolean; error?: string })
      | null;
    if (!r.ok || !body?.ok) {
      throw new Error(
        CONTACT_ERRORS[body?.error ?? ""] ?? "Couldn't load the email addresses. Please try again.",
      );
    }
    return {
      contacts: body.contacts ?? [],
      missing: body.missing ?? [],
      officer: body.officer ?? { name: "", email: null },
    };
  }

  /** "Email selected (BCC)": resolve the ticked rows' addresses, then the editable dialog. */
  async function openEmailDialog() {
    if (!contactOn || shortlistRows.length === 0) return;
    const cwids = shortlistRows.map(({ c }) => c.cwid);
    setEmailDialog({ kind: "loading" });
    try {
      const res = await fetchContacts(cwids);
      const { subject, body } = buildGroupEmail({
        focus: contactFocus,
        requester: effectiveRequester,
        officerName: res.officer.name,
        officerDept: res.officer.dept,
      });
      setEmailDialog({ kind: "ready", ...res, subject, body, copied: null });
    } catch (err) {
      setEmailDialog({
        kind: "error",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /** One person for the targeted dialog; the brief's `updatedAt` versions their cached lines. */
  function targetedPerson(cwid: string, name: string): TargetedPerson {
    const b = briefMap.get(cwid);
    return { cwid, name, hasBrief: b != null, briefVersion: b?.updatedAt ?? "" };
  }

  /** "Email individually": the ticked rows in rank order. */
  function openTargetedDialog() {
    if (!contactOn || shortlistRows.length === 0 || shortlistRows.length > CONTACT_MAX) return;
    setTargetedPeople(
      shortlistRows.map(({ c }) => targetedPerson(c.cwid, c.name)),
    );
  }

  /** The pitch and subject, drafted by the gated route from the SAVED search. */
  async function draftPitch(): Promise<{ pitch: string; subject: string }> {
    const body = await postPitch({ submissionId });
    return { pitch: body.pitch ?? "", subject: body.subject ?? "" };
  }

  /** One researcher's second-person bullets and idea, drafted from their saved brief. */
  async function draftLines(cwid: string): Promise<{ bullets: string[]; idea: string }> {
    const body = await postPitch({ submissionId, cwid });
    return { bullets: body.bullets ?? [], idea: body.idea ?? "" };
  }

  /** Per-person "Email": the review dialog for that one person, so the message is the same
   *  second-person one as "Email individually" (never the brief's third-person angle). */
  function emailOne(cwid: string) {
    const row = shortlistRows.find(({ c }) => c.cwid === cwid) ?? eligibleRows.find(({ c }) => c.cwid === cwid);
    setTargetedPeople([targetedPerson(cwid, row?.c.name ?? "")]);
  }

  return {
    emailDialog,
    setEmailDialog,
    targetedPeople,
    setTargetedPeople,
    fetchContacts,
    openEmailDialog,
    openTargetedDialog,
    draftPitch,
    draftLines,
    emailOne,
  };
}
