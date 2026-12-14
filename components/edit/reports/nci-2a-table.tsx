"use client";

/**
 * Report 2 — NCI Table 2a, the client half (reports redesign, 2026-09-25):
 * the review table and the CSV button. The body
 * (`nci-table-2a-body.tsx`) filters and sorts on the server from the URL and
 * hands over the rows; this pages them ("Show 25 more") and owns the one
 * write, the Cancer-relevant % (`PATCH /api/edit/center/[code]/nci-2a/[id]`,
 * which sets `source: "human"` and writes the `cancer_funding_override` audit
 * row):
 *   - Enter or leaving the field saves; Esc undoes the draft; an empty or
 *     out-of-range draft reverts, never saves (an empty input must not
 *     commit a 0% onto a row nobody inferred).
 *   - "Accept" on an AI-suggested row PATCHes the SAME value, confirming it.
 *   - "Accept N shown suggestions" (over the AI-suggested rows currently on
 *     screen, at most `NCI2A_ACCEPT_CAP`) asks to confirm, then POSTs their ids
 *     to `/api/edit/center/[code]/nci-2a/accept` — one transaction; rows a
 *     human already reviewed are skipped server-side and reported here.
 * After a save the page re-renders from the server (`router.refresh()`), so
 * the stats, counts and progress move with it; paging keeps its place
 * (`useShowMore`'s `resetKey` is the filter query, not the row array). The
 * refresh reads the read replica, which can lag the write, so the table also
 * shows each saved value itself (`applyNci2aWrite`) until the server row has
 * it — a stale row must never bring back an Accept bound to the old AI value.
 *
 * Notes: a free-text reviewer note per row (`reviewerNote`, same PATCH). A
 * link under the status pill opens an editor row under the award; leaving the
 * field saves, Esc undoes. MCC uses it to say why an award is under 100%
 * cancer-relevant; it is the CSV's Notes column.
 *
 * Comment: the DT2A Comment (`dt2aComment`, same PATCH), in the percent cell
 * on rows under 100% (and above 0, which the DT2A drops), or wherever one is
 * set. Sonnet drafts it ("AI draft" until a reviewer saves it); Enter or
 * leaving the field saves, Esc undoes, blank clears. Unlike the note, it goes
 * on the submitted table.
 *
 * Trainee slots: a training award (`isTrainingAward`) gets a number field
 * under its title (`traineeSlots`, same PATCH; blank clears). It feeds the
 * CSV's "T" section; MCC takes the number from the Graduate School or the
 * Postdoc Office.
 *
 * Disease area: the grant's own areas (`grantDisease`, same PATCH) on a line
 * under the title: the primary, then any other areas. "AI" marks Sonnet's
 * draft (its reason on hover). The pencil opens an editor row: tick the areas,
 * pick the primary (or Multiple cancers / Not site-specific), Save.
 *
 * Program is read-only here: the PI's center membership, edited in the
 * center roster. Nothing here reaches `@/lib/db`.
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Download, Pencil } from "lucide-react";

import { useShowMore } from "@/components/edit/reports/report-show-more";
import { ScholarHoverCard } from "@/components/edit/scholar-hover-card";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  applyNci2aWrite,
  bulkAcceptTargets,
  isTrainingAward,
  money,
  NCI2A_COMMENT_MAX,
  NCI2A_NOTE_MAX,
  NCI2A_TRAINEE_SLOTS_MAX,
  nci2aCsv,
  nci2aStatus,
  nci2aWriteLanded,
  statusPillLabel,
  type Nci2aAcceptResult,
  type Nci2aAward,
  type Nci2aSortKey,
  type Nci2aStatus,
} from "@/lib/edit/nci-2a-report";
import { diseaseLabel } from "@/lib/cancer-center-disease-labels";
import {
  cleanGrantDisease,
  GRANT_DISEASE_CODES,
  byLabel,
  GRANT_DISEASE_MULTI,
  GRANT_DISEASE_NONE,
  type GrantDisease,
} from "@/lib/edit/grant-disease";
import { nihReporterProjectUrl } from "@/lib/nih-reporter";
import { cn } from "@/lib/utils";

const AMBER = "text-apollo-amber bg-apollo-amber-tint border-apollo-amber-tint-border";
const SLATE = "text-apollo-slate bg-apollo-slate-tint border-apollo-slate-tint-border";
const PILL_CLASS: Record<Nci2aStatus, string> = {
  ai: AMBER,
  "not-inferred": AMBER,
  rule: SLATE,
  confirmed: SLATE,
  corrected: SLATE,
};

export function StatusPill({ award }: { award: Nci2aAward }) {
  return (
    <span
      className={cn(
        "inline-block rounded border px-1.5 py-px text-[11px] font-semibold tracking-[0.02em] whitespace-nowrap",
        PILL_CLASS[nci2aStatus(award)],
      )}
      data-testid="nci-2a-status"
    >
      {statusPillLabel(award)}
    </span>
  );
}

/** The CSV of exactly the rows the page's filters select (not just the page shown). */
export function Nci2aDownloadButton({
  filename,
  rows,
}: {
  /** `nci2aCsvFilename`: marks a filtered file. */
  filename: string;
  rows: ReadonlyArray<Nci2aAward>;
}) {
  const download = () => {
    const blob = new Blob([nci2aCsv(rows)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <Button
      variant="apollo"
      onClick={download}
      disabled={rows.length === 0}
      data-testid="nci-2a-download"
    >
      <Download className="size-4" aria-hidden />
      Download .csv
    </Button>
  );
}

type Save = (awardId: string, value: number) => Promise<boolean>;
type SaveNote = (awardId: string, note: string | null) => Promise<boolean>;
type SaveSlots = (awardId: string, slots: number | null) => Promise<boolean>;
type SaveNce = (awardId: string, isNce: boolean) => Promise<boolean>;
type SaveComment = (awardId: string, comment: string | null) => Promise<boolean>;
type SaveDisease = (awardId: string, disease: GrantDisease) => Promise<boolean>;

const sameDisease = (a: GrantDisease | null, b: GrantDisease | null) =>
  a?.primary === b?.primary && (a?.codes ?? []).join() === (b?.codes ?? []).join();

/** The grant's areas, and the editor's open state, for one row. */
function useDisease(award: Nci2aAward, save: SaveDisease) {
  const [open, setOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  // The areas this row saved, shown until the (possibly lagging) replica has them.
  const [saved, setSaved] = React.useState<GrantDisease | undefined>(undefined);
  const server = award.grantDisease;
  if (saved !== undefined && server?.source === "human" && sameDisease(saved, server)) setSaved(undefined);
  const current: GrantDisease | null = saved ?? server;
  const aiDraft = saved === undefined && server?.source === "llm";
  async function commit(next: GrantDisease) {
    setBusy(true);
    const ok = await save(award.id, next);
    setBusy(false);
    if (ok) {
      setSaved(next);
      setOpen(false);
    }
  }
  return { open, setOpen, busy, current, aiDraft, commit };
}

type DiseaseState = ReturnType<typeof useDisease>;

/** The line under the title: primary in bold, then the other areas. */
function DiseaseLine({
  award,
  disease,
  readOnly,
}: {
  award: Nci2aAward;
  disease: DiseaseState;
  readOnly: boolean;
}) {
  const d = disease.current;
  const relevant = award.cancerRelevantPercent !== 0;
  if (!d && (readOnly || !relevant)) return null;
  const others = d ? byLabel(d.codes.filter((c) => c !== d.primary)) : [];
  return (
    <div className="mt-1 flex flex-wrap items-center gap-x-1.5 text-xs leading-snug" data-testid="nci-2a-disease-line">
      {d ? (
        <>
          <span className="font-semibold">{diseaseLabel(d.primary)}</span>
          {others.length > 0 && (
            <span className="text-muted-foreground">
              {d.primary === GRANT_DISEASE_MULTI ? ": " : "· also "}
              {others.map(diseaseLabel).join(", ")}
            </span>
          )}
          {disease.aiDraft && (
            <span
              className={cn("rounded border px-1 text-[10px] font-semibold", AMBER)}
              title={award.grantDisease?.rationale ?? undefined}
              data-testid="nci-2a-disease-ai"
            >
              AI
            </span>
          )}
        </>
      ) : (
        <span className="text-muted-foreground">No disease area yet</span>
      )}
      {!readOnly && !disease.open && (
        <button
          type="button"
          onClick={() => disease.setOpen(true)}
          className="text-apollo-slate cursor-pointer hover:underline"
          aria-label={`Edit disease areas, ${award.projectNumber}`}
          data-testid="nci-2a-disease-edit"
        >
          <Pencil className="size-[12px]" aria-hidden />
        </button>
      )}
    </div>
  );
}

/** Tick the grant's areas, pick its primary, Save. */
function DiseaseEditor({ award, disease }: { award: Nci2aAward; disease: DiseaseState }) {
  const [codes, setCodes] = React.useState<string[]>(disease.current?.codes ?? []);
  const [primary, setPrimary] = React.useState<string>(disease.current?.primary ?? GRANT_DISEASE_NONE);
  const primaries = [
    ...byLabel(codes),
    ...(codes.length >= 2 ? [GRANT_DISEASE_MULTI] : []),
    ...(codes.length === 0 ? [GRANT_DISEASE_NONE] : []),
  ];
  // Keep the primary valid as boxes are ticked: a lone code leads by default.
  const effective = primaries.includes(primary) ? primary : codes.length === 1 ? codes[0] : (primaries[0] ?? "");
  const next = cleanGrantDisease(codes, effective);
  return (
    <div className="bg-apollo-surface-2 flex flex-col gap-3 rounded-lg p-3" data-testid="nci-2a-disease-editor">
      <fieldset className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs md:grid-cols-4">
        <legend className="mb-1 text-xs font-semibold">Disease areas this grant studies</legend>
        {byLabel(GRANT_DISEASE_CODES).map((c) => (
          <label key={c} className="flex items-center gap-1.5">
            <input
              type="checkbox"
              checked={codes.includes(c)}
              disabled={disease.busy}
              onChange={(e) =>
                setCodes((cur) => (e.currentTarget.checked ? [...cur, c] : cur.filter((x) => x !== c)))
              }
            />
            {diseaseLabel(c)}
          </label>
        ))}
      </fieldset>
      <div className="flex flex-wrap items-center gap-3 text-xs">
        <label className="flex items-center gap-1.5">
          Primary
          <select
            value={effective}
            disabled={disease.busy}
            onChange={(e) => setPrimary(e.currentTarget.value)}
            className="border-apollo-border-strong rounded border bg-white px-1.5 py-1"
            aria-label={`Primary disease area, ${award.projectNumber}`}
            data-testid="nci-2a-disease-primary"
          >
            {primaries.map((c) => (
              <option key={c} value={c}>
                {diseaseLabel(c)}
              </option>
            ))}
          </select>
        </label>
        <Button size="sm" disabled={disease.busy || !next} onClick={() => next && void disease.commit(next)}>
          Save
        </Button>
        <Button variant="outline" size="sm" disabled={disease.busy} onClick={() => disease.setOpen(false)}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

/** The DT2A Comment, on a row under 100% (above 0) or one that already has one. */
function CommentField({ award, save, readOnly }: { award: Nci2aAward; save: SaveComment; readOnly: boolean }) {
  const [draft, setDraft] = React.useState<string | undefined>(undefined);
  // The comment this row saved, shown until the (possibly lagging) replica has it.
  const [saved, setSaved] = React.useState<string | null | undefined>(undefined);
  const [busy, setBusy] = React.useState(false);
  const cancelled = React.useRef(false);
  if (saved !== undefined && saved === award.dt2aComment && award.dt2aCommentSource === "human") setSaved(undefined);
  const current = saved !== undefined ? saved : award.dt2aComment;
  const pct = award.cancerRelevantPercent;
  if (current == null && !(pct != null && pct > 0 && pct < 100)) return null;
  const aiDraft = saved === undefined && award.dt2aCommentSource === "llm" && current != null;

  async function commit() {
    if (cancelled.current) {
      cancelled.current = false;
      return;
    }
    if (draft === undefined) return;
    const next = draft.trim() || null;
    // Saving an untouched AI draft confirms it (source becomes "human").
    if (next === current && !aiDraft) {
      setDraft(undefined);
      return;
    }
    setBusy(true);
    const ok = await save(award.id, next);
    setBusy(false);
    if (ok) setSaved(next);
    setDraft(undefined);
  }

  if (readOnly) {
    return current ? (
      <p className="mt-1.5 max-w-[180px] text-xs leading-[1.4]" data-testid="nci-2a-comment-text">
        {current}
      </p>
    ) : null;
  }
  return (
    <div className="mt-1.5 max-w-[180px]">
      <textarea
        rows={2}
        maxLength={NCI2A_COMMENT_MAX}
        value={draft ?? current ?? ""}
        disabled={busy}
        placeholder="Comment: why under 100%?"
        aria-label={`DT2A comment, ${award.projectNumber}`}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => void commit()}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            e.currentTarget.blur();
          } else if (e.key === "Escape") {
            cancelled.current = true;
            setDraft(undefined);
            e.currentTarget.blur();
          }
        }}
        className={cn(
          "bg-apollo-surface w-full resize-none rounded-md border px-1.5 py-1 text-xs leading-[1.4]",
          aiDraft && draft === undefined ? "border-apollo-amber-tint-border" : "border-apollo-border-strong",
        )}
        data-testid="nci-2a-comment"
      />
      {aiDraft && draft === undefined && (
        <div className="text-muted-foreground text-[11px]" data-testid="nci-2a-comment-ai">
          AI draft
        </div>
      )}
    </div>
  );
}

/** The no-cost-extension flag: a checkbox, or plain "NCE" text for a reader. */
function NceField({ award, save, readOnly }: { award: Nci2aAward; save: SaveNce; readOnly: boolean }) {
  // The value this row saved, shown until the (possibly lagging) replica has it.
  const [saved, setSaved] = React.useState<boolean | undefined>(undefined);
  const [busy, setBusy] = React.useState(false);
  if (saved !== undefined && saved === award.isNce) setSaved(undefined);
  const current = saved ?? award.isNce;
  if (readOnly) return current ? <span className="ml-2 font-semibold">NCE</span> : null;
  return (
    <label className="ml-2 inline-flex items-center gap-1">
      <input
        type="checkbox"
        checked={current}
        disabled={busy}
        aria-label={`No-cost extension, ${award.projectNumber}`}
        onChange={async (e) => {
          const next = e.currentTarget.checked;
          setBusy(true);
          if (await save(award.id, next)) setSaved(next);
          setBusy(false);
        }}
        data-testid="nci-2a-nce"
      />
      NCE
    </label>
  );
}

/** A training award's trainee slots. Leaving the field saves; Esc undoes; a
 *  value that isn't a whole number in range reverts, never saves. */
function TraineeSlotsField({
  award,
  save,
  readOnly,
}: {
  award: Nci2aAward;
  save: SaveSlots;
  readOnly: boolean;
}) {
  const [draft, setDraft] = React.useState<string | undefined>(undefined);
  // The value this row saved, shown until the (possibly lagging) replica has it.
  const [saved, setSaved] = React.useState<number | null | undefined>(undefined);
  const [busy, setBusy] = React.useState(false);
  const cancelled = React.useRef(false);
  if (saved !== undefined && saved === award.traineeSlots) setSaved(undefined);
  const current = saved !== undefined ? saved : award.traineeSlots;

  async function commit() {
    if (cancelled.current) {
      cancelled.current = false;
      return;
    }
    if (draft === undefined) return;
    const next = draft.trim() === "" ? null : Number(draft);
    if (next !== null && (!Number.isInteger(next) || next < 0 || next > NCI2A_TRAINEE_SLOTS_MAX)) {
      setDraft(undefined);
      return;
    }
    if (next === current) {
      setDraft(undefined);
      return;
    }
    setBusy(true);
    const ok = await save(award.id, next);
    setBusy(false);
    if (ok) setSaved(next);
    setDraft(undefined);
  }

  if (readOnly) {
    return (
      <div className="text-muted-foreground mt-1.5 text-xs" data-testid="nci-2a-trainee-slots-text">
        Trainee slots {current == null ? "—" : current}
      </div>
    );
  }
  return (
    <label className="text-muted-foreground mt-1.5 flex items-center gap-1.5 text-xs">
      Trainee slots
      <input
        type="number"
        min={0}
        max={NCI2A_TRAINEE_SLOTS_MAX}
        step={1}
        value={draft ?? (current == null ? "" : String(current))}
        disabled={busy}
        aria-label={`Trainee slots, ${award.projectNumber}`}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => void commit()}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          else if (e.key === "Escape") {
            cancelled.current = true;
            setDraft(undefined);
            e.currentTarget.blur();
          }
        }}
        className="bg-apollo-surface border-apollo-border-strong h-[26px] w-[52px] rounded-md border px-1.5 text-right text-[13px] text-foreground tabular-nums"
        data-testid="nci-2a-trainee-slots"
      />
    </label>
  );
}

const value0 = (a: Nci2aAward) =>
  a.cancerRelevantPercent == null ? "" : String(a.cancerRelevantPercent);

function PercentCell({
  award,
  save,
  readOnly,
  children,
}: {
  award: Nci2aAward;
  save: Save;
  /** A view-only reader: the value as text, no input and no Accept. */
  readOnly: boolean;
  /** Under the status pill: the comment and the note link. */
  children?: React.ReactNode;
}) {
  const status = nci2aStatus(award);
  const [draft, setDraft] = React.useState<string | undefined>(undefined);
  const [busy, setBusy] = React.useState(false);
  const cancelled = React.useRef(false);
  // A fresh server value (after a save lands, or someone else's) drops the draft.
  React.useEffect(() => {
    setDraft(undefined);
  }, [award.cancerRelevantPercent, award.cancerRelevantPercentSource]);

  async function run(value: number) {
    setBusy(true);
    const ok = await save(award.id, value);
    setBusy(false);
    if (!ok) setDraft(undefined);
  }

  function commit() {
    if (cancelled.current) {
      cancelled.current = false;
      return;
    }
    if (draft === undefined) return;
    // Explicit: Number("") is 0, and an empty input must never save a 0%.
    // Two decimals, the column's scale (Decimal(5,2)), so "37.5" stays 37.5.
    const n = draft.trim() === "" ? NaN : Math.round(Number(draft) * 100) / 100;
    if (!Number.isFinite(n) || n < 0 || n > 100) {
      setDraft(undefined);
      return;
    }
    if (n === award.cancerRelevantPercent && award.cancerRelevantPercentSource === "human") {
      setDraft(undefined);
      return;
    }
    void run(n);
  }

  const value = draft ?? value0(award);
  if (readOnly) {
    return (
      <div>
        <span
          className="text-sm tabular-nums"
          title={award.cancerRelevantRationale ?? undefined}
          data-testid="nci-2a-percent-text"
        >
          {value === "" ? "—" : `${value}%`}
        </span>
        <div className="mt-1.5">
          <StatusPill award={award} />
        </div>
        {children}
      </div>
    );
  }
  return (
    <div>
      <div className="flex items-center gap-2">
        <span className="flex items-center gap-1">
          <input
            type="number"
            min={0}
            max={100}
            step={5}
            value={value}
            disabled={busy}
            aria-label={`Cancer-relevant percent, ${award.projectNumber}`}
            title={award.cancerRelevantRationale ?? undefined}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
              else if (e.key === "Escape") {
                cancelled.current = true;
                setDraft(undefined);
                e.currentTarget.blur();
              }
            }}
            className={cn(
              "bg-apollo-surface h-[30px] w-[58px] rounded-md border px-1.5 text-right text-sm tabular-nums",
              draft !== undefined
                ? "border-apollo-slate"
                : award.cancerRelevantPercentSource !== "llm"
                  ? "border-apollo-border-strong"
                  : "border-apollo-amber-tint-border",
            )}
          />
          <span className="text-muted-foreground text-[13px]">%</span>
        </span>
        {/* No Accept beside an unsaved edit: it would save the AI value over it. */}
        {status === "ai" && (draft === undefined || draft === value0(award)) && (
          <Button
            variant="outline"
            size="xs"
            disabled={busy}
            onClick={() => void run(award.cancerRelevantPercent as number)}
            aria-label={`Accept ${award.cancerRelevantPercent}% for ${award.projectNumber}`}
          >
            Accept
          </Button>
        )}
      </div>
      <div className="mt-1.5">
        <StatusPill award={award} />
      </div>
      {children}
    </div>
  );
}

/**
 * The row's note, per the "NCI Table Notes" mockup (1a): a link under the
 * status pill ("Add note", or the note itself, clamped) opens an editor row
 * under the award. Leaving the field saves; Done closes; Esc undoes and closes.
 */
function useNote(award: Nci2aAward, save: SaveNote) {
  const [open, setOpen] = React.useState(false);
  const [draft, setDraft] = React.useState<string | undefined>(undefined);
  // The note this row saved, shown until the (possibly lagging) replica has it.
  const [saved, setSaved] = React.useState<string | null | undefined>(undefined);
  const [busy, setBusy] = React.useState(false);
  const cancelled = React.useRef(false);
  const server = award.reviewerNote ?? null;
  if (saved !== undefined && saved === server) setSaved(undefined);
  const current = saved !== undefined ? saved : server;

  async function commit() {
    if (cancelled.current) {
      cancelled.current = false;
      return;
    }
    if (draft === undefined) return;
    const next = draft.trim() || null;
    if (next === current) {
      setDraft(undefined);
      return;
    }
    setBusy(true);
    const ok = await save(award.id, next);
    setBusy(false);
    if (ok) setSaved(next);
    setDraft(undefined);
  }

  function cancel() {
    cancelled.current = true;
    setDraft(undefined);
    setOpen(false);
  }

  return { open, setOpen, draft, setDraft, busy, current, commit, cancel };
}

type NoteState = ReturnType<typeof useNote>;

function NoteLink({
  award,
  note,
  readOnly,
}: {
  award: Nci2aAward;
  note: NoteState;
  readOnly: boolean;
}) {
  if (readOnly) {
    // The note as text, when there is one; nothing to add.
    return note.current ? (
      <p
        className="text-muted-foreground mt-1.5 line-clamp-2 max-w-[180px] text-xs leading-[1.4]"
        data-testid="nci-2a-note-text"
      >
        {note.current}
      </p>
    ) : null;
  }
  if (note.open) return null;
  return (
    <button
      type="button"
      onClick={() => note.setOpen(true)}
      className="text-apollo-slate mt-1.5 flex cursor-pointer items-start gap-[5px] text-left text-xs hover:underline"
      aria-label={note.current ? `Edit note, ${award.projectNumber}` : `Add note, ${award.projectNumber}`}
      data-testid="nci-2a-note-link"
    >
      <Pencil className="mt-px size-[13px] shrink-0" aria-hidden />
      <span className="line-clamp-2 max-w-[180px] leading-[1.4]">{note.current ?? "Add note"}</span>
    </button>
  );
}

function NoteEditor({ award, note }: { award: Nci2aAward; note: NoteState }) {
  const under100 = award.cancerRelevantPercent != null && award.cancerRelevantPercent < 100;
  return (
    <div className="bg-apollo-surface-2 flex items-start gap-3 rounded-lg p-3">
      <Textarea
        rows={2}
        autoFocus
        maxLength={NCI2A_NOTE_MAX}
        value={note.draft ?? note.current ?? ""}
        disabled={note.busy}
        placeholder={under100 ? "Why under 100%?" : "Add a note"}
        aria-label={`Note, ${award.projectNumber}`}
        onChange={(e) => note.setDraft(e.target.value)}
        onBlur={() => void note.commit()}
        onKeyDown={(e) => {
          if (e.key === "Escape") note.cancel();
        }}
        className="min-h-0 flex-1 bg-white"
        data-testid="nci-2a-note"
      />
      {/* The field's blur (which saves) fires before this click. */}
      <Button variant="outline" size="sm" disabled={note.busy} onClick={() => note.setOpen(false)}>
        Done
      </Button>
    </div>
  );
}

function ProgramCell({ award, rosterHref }: { award: Nci2aAward; rosterHref: string | null }) {
  const coded = award.allocations.filter((al) => al.programCode);
  const title =
    award.programFrom === "membership"
      ? "Program comes from this person's center membership. Change it in the center roster."
      : "This PI has no program in the center roster; this is the program recorded at import.";
  if (coded.length === 0) {
    return (
      <span className="text-muted-foreground text-[13px]" title={title}>
        Unassigned
      </span>
    );
  }
  return (
    <ul className="flex flex-col gap-1" title={title}>
      {coded.map((al) => (
        <li key={al.id} className="flex items-start gap-2">
          <span className="bg-apollo-lock-bg border-apollo-border-strong rounded border px-1.5 py-px font-mono text-xs font-semibold whitespace-nowrap">
            {al.programCode}
          </span>
          <span className="text-[13px] leading-snug">
            {al.programLabel}
            {coded.length > 1 && ` (${al.programPercent}%)`}
          </span>
        </li>
      ))}
      {award.programFrom === "stored" && (
        <li className="text-muted-foreground text-xs">
          Recorded at import
          {rosterHref && (
            <>
              {" "}
              · <Link href={rosterHref}>roster</Link>
            </>
          )}
        </li>
      )}
    </ul>
  );
}

function Nci2aRow({
  award: a,
  save,
  saveNote,
  saveSlots,
  saveNce,
  saveComment,
  saveDisease,
  rosterHref,
  readOnly,
}: {
  award: Nci2aAward;
  save: Save;
  saveNote: SaveNote;
  saveSlots: SaveSlots;
  saveNce: SaveNce;
  saveComment: SaveComment;
  saveDisease: SaveDisease;
  rosterHref: string | null;
  readOnly: boolean;
}) {
  const note = useNote(a, saveNote);
  const disease = useDisease(a, saveDisease);
  const editing = (note.open || disease.open) && !readOnly;
  return (
    <>
      <tr
        className={cn("border-apollo-border align-top", !editing && "border-b")}
        data-testid="nci-2a-row"
      >
        <td className="py-3 pr-3 pl-5">
          <div className="leading-snug font-semibold">
            {a.grantCwid ? (
              <ScholarHoverCard cwid={a.grantCwid}>
                <span>{a.pi}</span>
              </ScholarHoverCard>
            ) : (
              a.pi
            )}
          </div>
          {a.grantCwid && (
            <div className="text-muted-foreground mt-0.5 font-mono text-xs">
              {a.grantCwid}
            </div>
          )}
        </td>
        <td className="p-3 leading-snug">{a.specificFundingSource}</td>
        <td className="p-3">
          {a.applId != null ? (
            <a
              href={nihReporterProjectUrl(a.applId)}
              target="_blank"
              rel="noopener noreferrer"
              title="View on NIH RePORTER"
              className="font-mono text-[13px] font-semibold underline-offset-2 hover:underline"
            >
              {a.projectNumber}
            </a>
          ) : (
            <div className="font-mono text-[13px] font-semibold">{a.projectNumber}</div>
          )}
          <div
            className="mt-0.5 text-[13px] leading-snug"
            title={a.projectTitle}
          >
            {a.projectTitle}
          </div>
          <DiseaseLine award={a} disease={disease} readOnly={readOnly} />
          <div className="text-muted-foreground mt-0.5 text-xs tabular-nums">
            {a.projectStartDate} – {a.projectEndDate}
            <NceField award={a} save={saveNce} readOnly={readOnly} />
          </div>
          {isTrainingAward(a) && (
            <TraineeSlotsField award={a} save={saveSlots} readOnly={readOnly} />
          )}
        </td>
        <td className="p-3 text-right">{money(a.annualProjectDirectCosts)}</td>
        <td className={cn("p-3", !a.isPeerReviewed && "text-muted-foreground")}>
          {a.isPeerReviewed ? "Yes" : "No"}
        </td>
        <td className="px-3 py-2.5">
          <PercentCell award={a} save={save} readOnly={readOnly}>
            <CommentField award={a} save={saveComment} readOnly={readOnly} />
            <NoteLink award={a} note={note} readOnly={readOnly} />
          </PercentCell>
        </td>
        <td className="p-3 text-right font-semibold">
          {money(a.cancerRelevantAnnualProjectDc)}
        </td>
        <td className="py-3 pr-5 pl-3">
          <ProgramCell award={a} rosterHref={rosterHref} />
        </td>
      </tr>
      {disease.open && !readOnly && (
        <tr className={cn("border-apollo-border", !note.open && "border-b")} data-testid="nci-2a-disease-row">
          <td />
          <td colSpan={7} className="pr-5 pb-4">
            <DiseaseEditor award={a} disease={disease} />
          </td>
        </tr>
      )}
      {note.open && !readOnly && (
        <tr className="border-apollo-border border-b" data-testid="nci-2a-note-row">
          <td />
          <td colSpan={7} className="pr-5 pb-4">
            <NoteEditor award={a} note={note} />
          </td>
        </tr>
      )}
    </>
  );
}

const TH =
  "text-muted-foreground px-3 py-2.5 align-bottom text-xs font-semibold tracking-[0.08em] uppercase";

export function Nci2aTable({
  centerCode,
  readOnly = false,
  showRosterLink = true,
  rows,
  resetKey,
  sort,
  dir,
  sortHrefs,
  emptyMessage,
}: {
  centerCode: string;
  /** A view-only reader (a center leader who leads no program): no percent
   *  input, Accept, note editor or trainee-slots field. The server refuses
   *  their writes regardless (`authorizeNci2aWrite`). */
  readOnly?: boolean;
  /** Off for a leader-only viewer, who can't open the center roster editor. */
  showRosterLink?: boolean;
  rows: ReadonlyArray<Nci2aAward>;
  /** The filter query string; paging resets when it changes. */
  resetKey: string;
  sort: Nci2aSortKey;
  dir: "asc" | "desc";
  sortHrefs: Record<Nci2aSortKey, string>;
  emptyMessage: string;
}) {
  const router = useRouter();
  const [error, setError] = React.useState<string | null>(null);
  // Percents this table has saved, by award id, shown until the server row
  // catches up: the refresh reads the read replica, which can lag the write.
  const [written, setWritten] = React.useState<Record<string, number>>({});
  React.useEffect(() => {
    setWritten((w) => {
      const landed = rows.filter((a) => a.id in w && nci2aWriteLanded(a, w[a.id]));
      if (landed.length === 0) return w;
      const next = { ...w };
      for (const a of landed) delete next[a.id];
      return next;
    });
  }, [rows]);
  const shown = React.useMemo(
    () => rows.map((a) => (a.id in written ? applyNci2aWrite(a, written[a.id]) : a)),
    [rows, written],
  );
  const { visible, hasMore, showMore, rangeLabel } = useShowMore(shown, 25, resetKey);
  const rosterHref = showRosterLink ? `/edit/center/${encodeURIComponent(centerCode)}` : null;
  const aiShown = readOnly ? 0 : visible.filter((a) => nci2aStatus(a) === "ai").length;
  const targets = bulkAcceptTargets(visible);
  const [confirming, setConfirming] = React.useState(false);
  const [bulkBusy, setBulkBusy] = React.useState(false);
  const [bulkNote, setBulkNote] = React.useState<string | null>(null);
  // A filter or sort change (a Link, so this component keeps its state) swaps
  // the row set: drop a result note or an open confirm that was about the old one.
  const [noteKey, setNoteKey] = React.useState(resetKey);
  if (noteKey !== resetKey) {
    setNoteKey(resetKey);
    setBulkNote(null);
    setConfirming(false);
  }

  const acceptShown = async () => {
    const ids = bulkAcceptTargets(visible).map((a) => a.id);
    setError(null);
    setBulkNote(null);
    if (ids.length === 0) {
      setConfirming(false);
      return;
    }
    setBulkBusy(true);
    let result: Nci2aAcceptResult;
    try {
      const res = await fetch(`/api/edit/center/${encodeURIComponent(centerCode)}/nci-2a/accept`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ awardIds: ids }),
      });
      if (!res.ok) {
        setError(`Accept failed (${res.status}). Nothing was changed.`);
        return;
      }
      result = (await res.json()) as Nci2aAcceptResult;
    } catch {
      // No response: the POST may still have committed. Say so, and refresh so
      // the rows show whatever was actually saved.
      setError("Accept may not have finished. Reloading the rows to show what was saved.");
      React.startTransition(() => router.refresh());
      return;
    } finally {
      setBulkBusy(false);
      setConfirming(false);
    }
    // The written values, shown until the (possibly lagging) replica has them.
    setWritten((w) => {
      const next = { ...w };
      for (const a of result.accepted) next[a.awardId] = a.cancerRelevantPercent;
      return next;
    });
    const n = result.accepted.length;
    const skipped = result.skipped.length;
    setBulkNote(
      `Accepted ${n} ${n === 1 ? "suggestion" : "suggestions"}.` +
        (skipped ? ` Skipped ${skipped}: already reviewed or no percentage to accept.` : ""),
    );
    React.startTransition(() => router.refresh());
  };

  const save: Save = async (awardId, value) => {
    setError(null);
    try {
      const res = await fetch(
        `/api/edit/center/${encodeURIComponent(centerCode)}/nci-2a/${encodeURIComponent(awardId)}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ cancerRelevantPercent: value }),
        },
      );
      if (!res.ok) {
        setError(`Save failed (${res.status}). The value was not changed.`);
        return false;
      }
    } catch {
      setError("Save failed. The value was not changed.");
      return false;
    }
    setWritten((w) => ({ ...w, [awardId]: value }));
    React.startTransition(() => router.refresh());
    return true;
  };

  /** A note or trainee-slots PATCH: no local copy beyond the field's own. */
  const patchField = async (awardId: string, body: object, what: string) => {
    setError(null);
    try {
      const res = await fetch(
        `/api/edit/center/${encodeURIComponent(centerCode)}/nci-2a/${encodeURIComponent(awardId)}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        },
      );
      if (!res.ok) {
        setError(`Save failed (${res.status}). The ${what} was not changed.`);
        return false;
      }
    } catch {
      setError(`Save failed. The ${what} was not changed.`);
      return false;
    }
    React.startTransition(() => router.refresh());
    return true;
  };
  const saveNote: SaveNote = (awardId, note) => patchField(awardId, { reviewerNote: note }, "note");
  const saveSlots: SaveSlots = (awardId, slots) =>
    patchField(awardId, { traineeSlots: slots }, "trainee-slots value");
  const saveNce: SaveNce = (awardId, isNce) => patchField(awardId, { isNce }, "NCE flag");
  const saveComment: SaveComment = (awardId, dt2aComment) => patchField(awardId, { dt2aComment }, "comment");
  const saveDisease: SaveDisease = (awardId, grantDisease) =>
    patchField(awardId, { grantDisease }, "disease area");

  const sortHeader = (k: Nci2aSortKey, label: string) => (
    <Link
      href={sortHrefs[k]}
      scroll={false}
      className="hover:text-foreground text-inherit no-underline"
      aria-label={`Sort by ${label}`}
    >
      {label}
      {sort === k && <span aria-hidden> {dir === "asc" ? "↑" : "↓"}</span>}
    </Link>
  );
  const ariaSort = (k: Nci2aSortKey) =>
    sort === k ? (dir === "asc" ? "ascending" : "descending") : undefined;

  return (
    <div data-testid="nci-2a-table">
      {(aiShown > 1 || bulkNote) && (
        <div
          className="flex flex-wrap items-center justify-end gap-3 px-5 pt-3"
          data-testid="nci-2a-bulk"
        >
          {bulkNote && (
            <p role="status" className="text-muted-foreground mr-auto text-[13px]">
              {bulkNote}
            </p>
          )}
          {aiShown > 1 &&
            (confirming ? (
              <div className="flex flex-wrap items-center gap-2" data-testid="nci-2a-bulk-confirm">
                <span className="text-[13px]">
                  Accept the AI percentage on {targets.length}{" "}
                  {targets.length === 1 ? "project" : "projects"} as is?
                </span>
                <Button size="sm" disabled={bulkBusy} onClick={() => void acceptShown()}>
                  Accept {targets.length}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={bulkBusy}
                  onClick={() => setConfirming(false)}
                >
                  Cancel
                </Button>
              </div>
            ) : (
              <Button variant="outline" size="sm" onClick={() => setConfirming(true)}>
                {aiShown > targets.length
                  ? `Accept the first ${targets.length} shown suggestions`
                  : `Accept ${targets.length} shown suggestions`}
              </Button>
            ))}
        </div>
      )}
      {error && (
        <p role="alert" className="text-destructive px-5 pt-3 text-sm">
          {error}
        </p>
      )}
      {rows.length === 0 ? (
        <p className="text-muted-foreground px-5 py-8 text-sm" data-testid="nci-2a-empty">
          {emptyMessage}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1080px] border-collapse text-sm tabular-nums">
            <thead>
              <tr className="bg-apollo-surface-2 text-left">
                <th className={cn(TH, "w-[170px] pl-5")} aria-sort={ariaSort("pi")}>
                  {sortHeader("pi", "PI")}
                </th>
                <th className={cn(TH, "w-[170px]")}>Funding source</th>
                <th className={TH}>Project</th>
                <th className={cn(TH, "w-[100px] text-right")} aria-sort={ariaSort("dc")}>
                  {sortHeader("dc", "Direct costs")}
                </th>
                <th className={cn(TH, "w-[60px]")}>Peer-rev.</th>
                <th className={cn(TH, "w-[190px]")} aria-sort={ariaSort("pct")}>
                  {sortHeader("pct", "Cancer-relevant %")}
                </th>
                <th className={cn(TH, "w-[100px] text-right")} aria-sort={ariaSort("rel")}>
                  {sortHeader("rel", "Relevant DC")}
                </th>
                <th className={cn(TH, "w-[170px] pr-5")}>
                  Program
                  <div className="text-xs font-normal tracking-normal normal-case">
                    from membership
                  </div>
                </th>
              </tr>
            </thead>
            <tbody>
              {visible.map((a) => (
                <Nci2aRow
                  key={a.id}
                  award={a}
                  save={save}
                  saveNote={saveNote}
                  saveSlots={saveSlots}
                  saveNce={saveNce}
                  saveComment={saveComment}
                  saveDisease={saveDisease}
                  rosterHref={rosterHref}
                  readOnly={readOnly}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
        <span className="text-muted-foreground text-[13px]" data-testid="nci-2a-range">
          {rows.length ? `${rangeLabel} projects` : ""}
        </span>
        {hasMore && (
          <Button variant="outline" size="sm" onClick={showMore}>
            Show 25 more
          </Button>
        )}
      </div>
    </div>
  );
}
