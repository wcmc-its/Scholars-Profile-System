"use client";

/**
 * What can be done with the ticked rows on the revised Matcha list. Absent when nothing is
 * ticked. Each action is handed in only when its own gate passes, so a purpose that keeps
 * results on screen shows the count and Clear and nothing else.
 */
import { Copy, Download, FileText, Mail } from "lucide-react";

import { Button } from "@/components/ui/button";

export function SelectionBar({
  count,
  email,
  onReport,
  reportLabel = "Report (PDF)",
  onExport,
  onCopy,
  exportPending,
  onClear,
}: {
  count: number;
  /** Absent: this sign-in or purpose may not email. `refusal` set: over the policy cap, so the
   *  actions are refused (never cut down to fit) and the reason is shown. */
  email?: {
    refusal: string | null;
    bccPending: boolean;
    individuallyOpen: boolean;
    onBcc: () => void;
    onIndividually: () => void;
  };
  onReport?: () => void;
  /** "Briefing pages" under a purpose that prints one page per person. */
  reportLabel?: string;
  onExport?: () => void;
  /** "Copy list": the ticked people as plain text. */
  onCopy?: () => void;
  exportPending: boolean;
  onClear: () => void;
}) {
  if (count === 0) return null;
  const refused = Boolean(email?.refusal);
  return (
    <div
      role="region"
      aria-label="Selection"
      data-slot="matcha-shortlist"
      className="mb-3 flex flex-wrap items-center gap-x-2.5 gap-y-1.5 rounded-[10px] border border-[var(--apollo-slate-tint-border)] bg-[var(--apollo-slate-tint)] px-3 py-1.5"
    >
      <span className="grow text-[13px] font-medium">{count} selected</span>
      {email ? (
        <>
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-slot="matcha-email-selected"
            disabled={refused || email.bccPending}
            aria-describedby={refused ? "matcha-email-refusal" : undefined}
            onClick={email.onBcc}
          >
            <Mail className="size-3.5" />
            Email (BCC)
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-slot="matcha-email-individually"
            disabled={refused || email.individuallyOpen}
            aria-describedby={refused ? "matcha-email-refusal" : undefined}
            onClick={email.onIndividually}
          >
            <Mail className="size-3.5" />
            Email individually
          </Button>
        </>
      ) : null}
      {onReport ? (
        <Button type="button" variant="outline" size="sm" onClick={onReport}>
          <FileText className="size-3.5" />
          {reportLabel}
        </Button>
      ) : null}
      {onCopy ? (
        <Button type="button" variant="outline" size="sm" onClick={onCopy}>
          <Copy className="size-3.5" />
          Copy list
        </Button>
      ) : null}
      {onExport ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={exportPending}
          onClick={onExport}
        >
          <Download className="size-3.5" />
          Export selected ({count})
        </Button>
      ) : null}
      <Button type="button" variant="ghost" size="sm" onClick={onClear}>
        Clear
      </Button>
      {refused ? (
        <p id="matcha-email-refusal" className="text-muted-foreground w-full text-xs">
          {email?.refusal}
        </p>
      ) : null}
    </div>
  );
}
