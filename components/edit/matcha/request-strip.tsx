"use client";

/**
 * The request strip over the revised Matcha results: who asked, the title, one line of the
 * request, and the original text behind a disclosure. Collapsed by default so the results start
 * in the first viewport.
 *
 * "Edit request" is the one place to change the request: its title, its requester and its text.
 * Only a changed text runs the search again.
 */
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Caret } from "@/components/ui/caret";
import { ClickTip } from "@/components/ui/click-tip";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { requestExcerpt } from "@/lib/edit/matcha-excerpt";
import { MATCHA_PURPOSES, type MatchaPurpose } from "@/lib/edit/matcha-purposes";
import { pluralTolerant, type PasteSegment } from "@/lib/matcha-paste-highlight";

const CAP = "text-muted-foreground text-[11px] font-semibold tracking-[0.06em] uppercase";

const MARK_CLASS = {
  concept: "bg-[var(--color-facet-topic-fill)] text-[var(--color-facet-topic-text)]",
  method: "bg-[var(--color-facet-method-fill)] text-[var(--color-facet-method-text)]",
} as const;

/** Display only: a stored title that starts with "<requester> — " shows the rest. What is
 *  stored, exported and sent to the brief prompt is not changed. */
export function topicTitle(title: string, requester: string | undefined): string {
  const prefix = requester ? `${requester} — ` : "";
  return prefix && title.startsWith(prefix) ? title.slice(prefix.length) : title;
}

export function RequestStrip({
  requester,
  title,
  titleEdited = false,
  requesterEdited = false,
  text,
  segments,
  purposes,
  purpose,
  onPurpose,
  pending,
  onSaveEdit,
  onSearchText,
  notice,
  asOf,
  searchAgain,
}: {
  /** Who is asking, when known. */
  requester: string | undefined;
  /** The stored title (the officer's rename, else the generated one). */
  title: string | undefined;
  /** The title, or the requester, is one a person typed (a stored override), not one read from
   *  the text. Such a field is kept when the text changes; the rest is read from the new text. */
  titleEdited?: boolean;
  requesterEdited?: boolean;
  /** The request as it was searched. */
  text: string;
  /** `text` with the searched concepts marked (`markPaste`). */
  segments: readonly PasteSegment[];
  /** More than one entry shows the purpose select. */
  purposes: readonly MatchaPurpose[];
  purpose: MatchaPurpose;
  onPurpose: (next: MatchaPurpose) => void;
  pending: boolean;
  /** Saves the title and requester when the text was left alone. `title` is the topic as shown
   *  here, without the requester in front. Absent: this search has no title or requester to
   *  edit, so the dialog offers the text only. */
  onSaveEdit?: (next: { title: string; requester: string }) => Promise<boolean>;
  /** Searches again with a changed text. `title` and `requester` are present only when the
   *  officer changed them in the same dialog. Resolves true once the search starts, false when
   *  the officer backed out to keep unsaved edits elsewhere on the page. */
  onSearchText?: (next: { text: string; title?: string; requester?: string }) => Promise<boolean>;
  /** A caution about the request (a thin match), shown under the excerpt. */
  notice?: React.ReactNode;
  /** "From Oct 3": the results come from an earlier day. */
  asOf?: string | null;
  searchAgain: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [requesterDraft, setRequesterDraft] = useState("");
  const [textDraft, setTextDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(false);
  // "Reset title from text": drop the typed title and take the generated one.
  const [resetTitle, setResetTitle] = useState(false);
  // The topic only, as the strip shows it: saving puts the requester back in front.
  const topic = topicTitle(title ?? "", requester);
  const textChanged = Boolean(onSearchText) && textDraft.trim() !== text.trim();

  async function save() {
    setSaving(true);
    setSaveError(false);
    if (textChanged && onSearchText) {
      // What a person typed, here or earlier, travels with the new search; a field nobody
      // edited is read from the new text.
      const started = await onSearchText({
        text: textDraft,
        ...(onSaveEdit && !resetTitle && (titleEdited || titleDraft.trim() !== topic)
          ? { title: titleDraft }
          : {}),
        ...(onSaveEdit && (requesterEdited || requesterDraft.trim() !== (requester ?? ""))
          ? { requester: requesterDraft }
          : {}),
      });
      setSaving(false);
      if (started) setEditing(false);
      return;
    }
    // An emptied title returns to the generated one.
    const ok = onSaveEdit
      ? await onSaveEdit({ title: resetTitle ? "" : titleDraft, requester: requesterDraft })
      : true;
    setSaving(false);
    if (ok) setEditing(false);
    else setSaveError(true);
  }

  return (
    <section
      aria-label="Request"
      data-slot="matcha-request-strip"
      className="border-apollo-border bg-apollo-surface mb-4 rounded-xl border px-[18px] py-3.5 shadow-[var(--apollo-shadow-card)]"
    >
      {/* First line: what this is on the left, what can be done to it on the right. When the
          line is too narrow the right-hand group drops beneath the left as one unit; its own
          pairs (label + select, date + Refresh) never split. */}
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <div className="flex items-center gap-x-2.5">
          <span className={CAP}>Request</span>
          {requester ? (
            <span data-slot="matcha-requester" className="text-muted-foreground text-xs">
              Requester: <span className="text-foreground font-medium">{requester}</span>
            </span>
          ) : null}
        </div>
        <div
          data-slot="matcha-request-actions"
          className="flex max-w-full flex-wrap items-center gap-x-2.5 gap-y-1.5"
        >
          {purposes.length > 1 ? (
            <label className="inline-flex items-center gap-1.5 whitespace-nowrap">
              <span className={CAP}>Purpose</span>
              <select
                data-slot="matcha-purpose"
                value={purpose}
                disabled={pending}
                onChange={(e) => onPurpose(e.target.value as MatchaPurpose)}
                className="border-apollo-border-strong bg-apollo-surface h-8 rounded-lg border pr-1.5 pl-2 text-[13px]"
              >
                {purposes.map((p) => (
                  <option key={p} value={p}>
                    {MATCHA_PURPOSES[p].label}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {onSaveEdit || onSearchText ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setTitleDraft(topic);
                setRequesterDraft(requester ?? "");
                setTextDraft(text);
                setSaveError(false);
                setResetTitle(false);
                setEditing(true);
              }}
            >
              Edit request
            </Button>
          ) : null}
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            {asOf ? (
              <span data-slot="matcha-as-of" className="text-muted-foreground text-[13px]">
                Results from {asOf} <span aria-hidden="true">·</span>
              </span>
            ) : null}
            {searchAgain}
          </span>
        </div>
      </div>
      {title ? (
        <h2 data-slot="matcha-ask" className="mt-1.5 text-lg leading-snug font-semibold">
          {topicTitle(title, requester)}
        </h2>
      ) : null}
      <div className="mt-1 flex min-w-0 items-baseline gap-2.5">
        <p
          data-slot="matcha-request-excerpt"
          className="text-muted-foreground max-w-[900px] min-w-0 truncate text-[13px]"
        >
          {requestExcerpt(text)}
        </p>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className="shrink-0 text-xs font-medium text-[var(--color-accent-slate)] underline-offset-4 hover:underline"
        >
          {open ? "Hide original text" : "Show original text"}
          <Caret dropdown open={open} className="ml-0.5 inline-block align-[-2px]" />
        </button>
      </div>

      {notice}

      {open ? (
        <div className="mt-3">
          <div role="group" aria-label="Original text" data-slot="matcha-request-original">
            <span className={CAP}>Original text</span>
            <p
              data-slot="matcha-ask-quote"
              // Focusable, so the keyboard can scroll it.
              tabIndex={0}
              className="border-apollo-border bg-apollo-surface-2 text-foreground/90 mt-1 max-h-[22em] overflow-y-auto rounded-lg border px-3.5 py-2.5 text-[13px] leading-[1.6] break-words whitespace-pre-wrap"
            >
              {segments.map((s, i) => {
                if (!s.term) return <span key={i}>{s.text}</span>;
                const mark = (
                  <mark
                    data-slot="matcha-ask-mark"
                    data-term={s.term}
                    data-kind={s.kind}
                    className={`rounded-[3px] px-[3px] ${
                      MARK_CLASS[s.kind === "method" ? "method" : "concept"]
                    }`}
                  >
                    {s.text}
                  </mark>
                );
                // A tip only where the words differ from the concept they were read as ("cancer"
                // read as "neoplasms"). The same word needs no explaining.
                return new RegExp(`^${pluralTolerant(s.term)}$`, "i").test(s.text) ? (
                  <span key={i}>{mark}</span>
                ) : (
                  <ClickTip key={i} text={`Matched as ${s.term}`}>
                    {mark}
                  </ClickTip>
                );
              })}
            </p>
          </div>
          {/* The two kinds are named, so they do not differ by colour alone. */}
          <ul
            data-slot="matcha-request-legend"
            className="text-muted-foreground mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs"
          >
            <li className="flex items-center gap-1.5">
              <span aria-hidden className={`size-3 rounded-[3px] ${MARK_CLASS.concept}`} />
              Concept
            </li>
            <li className="flex items-center gap-1.5">
              <span aria-hidden className={`size-3 rounded-[3px] ${MARK_CLASS.method}`} />
              Approach
            </li>
          </ul>
        </div>
      ) : null}

      {editing ? (
        <Dialog
          open
          onOpenChange={(o) => {
            if (!o && !saving) setEditing(false);
          }}
        >
          <DialogContent data-slot="matcha-request-edit">
            <DialogHeader>
              <DialogTitle>Edit request</DialogTitle>
              <DialogDescription>
                {onSaveEdit
                  ? "The title, requester and text of this request."
                  : "The text of this request."}
              </DialogDescription>
            </DialogHeader>
            <form
              className="flex flex-col gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                void save();
              }}
            >
              {onSaveEdit ? (
                <>
                  <label className="flex flex-col gap-1 text-[13px] font-medium">
                    Requester
                    <Input
                      value={requesterDraft}
                      maxLength={120}
                      placeholder="Organization asking"
                      onChange={(e) => setRequesterDraft(e.target.value)}
                      className="bg-apollo-surface font-normal"
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-[13px] font-medium">
                    Title
                    <Input
                      value={resetTitle ? "" : titleDraft}
                      maxLength={120}
                      disabled={resetTitle}
                      placeholder={resetTitle ? "Generated from the text when saved" : undefined}
                      onChange={(e) => setTitleDraft(e.target.value)}
                      className="bg-apollo-surface font-normal"
                    />
                    <span className="text-muted-foreground text-xs font-normal">
                      {titleEdited
                        ? "A title you typed is kept when the text changes."
                        : "Leave the title as it is and a generated title follows the requester."}
                    </span>
                  </label>
                  {titleEdited ? (
                    <button
                      type="button"
                      data-slot="matcha-reset-title"
                      onClick={() => setResetTitle((v) => !v)}
                      className="-mt-2 self-start text-xs font-medium text-[var(--color-accent-slate)] underline-offset-4 hover:underline"
                    >
                      {resetTitle ? "Keep my title" : "Reset title from text"}
                    </button>
                  ) : null}
                </>
              ) : null}
              {onSearchText ? (
                <label className="flex flex-col gap-1 text-[13px] font-medium">
                  Text
                  <Textarea
                    value={textDraft}
                    rows={6}
                    onChange={(e) => setTextDraft(e.target.value)}
                    className="bg-apollo-surface max-h-[40vh] font-normal"
                  />
                  <span className="text-muted-foreground text-xs font-normal">
                    Changing the text runs the search again.
                  </span>
                </label>
              ) : null}
              {saveError ? (
                <p role="alert" className="text-destructive text-xs">
                  Couldn&apos;t save. Please try again.
                </p>
              ) : null}
              <DialogFooter>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={saving}
                  onClick={() => setEditing(false)}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="outline"
                  size="sm"
                  disabled={saving || pending || (Boolean(onSearchText) && !textDraft.trim())}
                >
                  {textChanged ? "Save and search again" : "Save"}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      ) : null}
    </section>
  );
}
