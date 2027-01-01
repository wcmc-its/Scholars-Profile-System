"use client";

/** One researcher's brief: the panel inside the card, the compact line, and the shared note. */
import { useContext, useEffect, useState } from "react";
import { Lock, Plus } from "lucide-react";

import { PurposeContext, RevisedListContext } from "@/components/edit/matcha/shared";
import { Button } from "@/components/ui/button";
import { ClickTip, TIP_TEXT } from "@/components/ui/click-tip";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import {
  angleRoleLead,
  briefAngle,
  briefAngleRole,
  hasAngle,
  briefDataSources,
  briefMethodPills,
  METHODS_SHOWN,
  briefSourceLabel,
  briefSourceUrl,
  briefTopics,
  briefWhy,
  methodLabel,
  methodsSummary,
  dedupeMethods,
  MAX_ANGLE_ROLE_CHARS,
  reporterUrl,
  splitMethods,
  UNSOURCED_LABEL,
  type BriefSource,
  type BriefRecords,
  type BriefWire,
} from "@/lib/edit/matcha-brief-types";

// ── Matcha Phase 3: per-PI briefs (MATCHA_BRIEF) ─────────────────────────────
//
// Layout v3.1 (`Matcha Brief Layout v3.dc.html`): the brief lives INSIDE the existing card. The
// model writes only Why this PI, Partnership angle + Discussion topics; Funding / Translation /
// Appointments / Methods and tools render
// from Scholars records and are never editable. Every control below is absent while the flag is
// off — the rows are handed no `brief` prop, so master's markup renders untouched.

/** Where one PI's brief stands, derived by the panel from its brief map + in-flight sets. */
export type BriefState =
  | { kind: "none" }
  | { kind: "drafting" }
  | { kind: "failed" }
  | { kind: "ready"; brief: BriefWire };

export type BriefPatch = {
  why?: string | null;
  angle?: string | null;
  angleRole?: string | null;
  topics?: string[] | null;
  note?: string | null;
};

/** What a row needs to render its brief. Absent ⇒ the flag is off (or there is no saved run). */
export type BriefRowProps = {
  state: BriefState;
  records: BriefRecords | undefined;
  /** False for an observer (GET `canEdit:false`): read-only, no draft/edit/revert/retry/note. */
  canEdit: boolean;
  onDraft: () => void;
  onPatch: (patch: BriefPatch) => Promise<boolean>;
  /** Matcha contact — the per-person templated "Email". Present only for a drafter (the contacts
   *  route's gate); resolves false when the person has no address on record. */
  onEmail?: () => void;
};

/** The compact row's single muted line. Absent ⇒ no brief ⇒ nothing extra on the row. */
export type CompactBriefLine = { kind: "text"; text: string } | { kind: "drafting" } | { kind: "failed" };

/** The mockup's `.cap` eyebrow: 10.5px / 600 / .08em uppercase, muted. */
const BRIEF_CAP =
  "text-muted-foreground text-[10.5px] font-semibold tracking-[0.08em] whitespace-nowrap uppercase";
/** The revised panel's brief label: nothing there is under 12px. */
const BRIEF_CAP_PANEL =
  "text-muted-foreground text-xs font-medium tracking-[0.05em] whitespace-nowrap uppercase";

export function formatBriefDate(iso: string, withYear = false): string {
  return new Date(iso).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(withYear ? { year: "numeric" } : {}),
  });
}

function briefMeta(brief: BriefWire): string {
  const whyEdited = brief.edited?.why !== undefined;
  const edits =
    (whyEdited ? 1 : 0) +
    (brief.edited?.angle !== undefined ? 1 : 0) +
    (brief.edited?.topics !== undefined ? 1 : 0);
  const removed = brief.generated.removedCount;
  // The removed count describes the GENERATED why; once the officer has rewritten it the count
  // no longer describes what is on screen (mockup: hidden when Why is edited).
  return (
    `Drafted ${formatBriefDate(brief.draftedAt)} · fact-checked` +
    (removed > 0 && !whyEdited
      ? ` (${removed} unsupported statement${removed === 1 ? "" : "s"} removed)`
      : "") +
    (edits > 0 ? ` · ${edits} edited` : "")
  );
}

/** The revised card's one label. The date and what the fact-check removed are its tip. */
function briefTip(brief: BriefWire): string {
  const removed = brief.generated.removedCount;
  return (
    `Drafted ${formatBriefDate(brief.draftedAt)}.` +
    (removed > 0 && brief.edited?.why === undefined
      ? ` ${removed} unsupported statement${removed === 1 ? " was" : "s were"} removed.`
      : "")
  );
}

export function CompactBriefLineView({ line }: { line: CompactBriefLine }) {
  if (line.kind === "drafting") {
    return <Skeleton data-slot="matcha-brief-line" className="mt-1 h-2.5 w-3/5" />;
  }
  if (line.kind === "failed") {
    return (
      <span data-slot="matcha-brief-line" className="text-destructive text-[12.5px]">
        Brief failed · open to retry
      </span>
    );
  }
  return (
    <span
      data-slot="matcha-brief-line"
      className="text-muted-foreground block truncate text-[12.5px]"
    >
      {line.text}
    </span>
  );
}

/** One generated, editable section's header: label, Generated / Edited by you, Revert, Edit. */
function BriefSectionHeader({
  label,
  edited,
  editing,
  canEdit,
  name,
  onEdit,
  onRevert,
}: {
  label: string;
  edited: boolean;
  editing: boolean;
  canEdit: boolean;
  name: string;
  onEdit: () => void;
  onRevert: () => void;
}) {
  const revised = useContext(RevisedListContext);
  return (
    <div className="flex items-center gap-2">
      <span className="text-[13px] font-semibold">{label}</span>
      {/* Revised: the card's one label already says it is an AI draft. */}
      {revised && !edited ? null : (
        <span
          className={`${revised ? "text-xs" : "text-[11.5px]"} ${edited ? "text-apollo-green-foreground" : "text-muted-foreground"}`}
        >
          {edited ? "Edited by you" : "Generated"}
        </span>
      )}
      <span className="flex-1" />
      {canEdit && edited && !editing ? (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          aria-label={`Revert ${label} for ${name}`}
          onClick={onRevert}
        >
          Revert
        </Button>
      ) : null}
      {canEdit && !editing && !revised ? (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          aria-label={`Edit ${label} for ${name}`}
          onClick={onEdit}
        >
          Edit
        </Button>
      ) : null}
    </div>
  );
}

function BriefEditor({
  value,
  rows,
  label,
  hint,
  placeholder,
  saving,
  error,
  onChange,
  onSave,
  onCancel,
}: {
  value: string;
  rows: number;
  label: string;
  hint?: string;
  placeholder?: string;
  saving: boolean;
  error: boolean;
  onChange: (v: string) => void;
  /** Absent together: one of several editors under the card's single Save. */
  onSave?: () => void;
  onCancel?: () => void;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <Textarea
        value={value}
        rows={rows}
        aria-label={label}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        className="bg-apollo-surface min-h-0 text-[14px]"
      />
      {hint ? <div className="text-muted-foreground text-xs">{hint}</div> : null}
      {error ? (
        <div className="text-destructive text-xs">Couldn&apos;t save. Please try again.</div>
      ) : null}
      {onSave && onCancel ? (
        <div className="flex gap-1.5">
          <Button type="button" variant="apollo" size="xs" disabled={saving} onClick={onSave}>
            Save
          </Button>
          <Button type="button" variant="ghost" size="xs" disabled={saving} onClick={onCancel}>
            Cancel
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** The revised card's line under a discussion topic: "Based on 1 grant (R37, through 2028) and
 *  2 publications, 2021, 2023". Each grant and each year links to its record; no titles. */
function TopicBasis({ sources }: { sources: readonly BriefSource[] }) {
  if (sources.length === 0) return <>{UNSOURCED_LABEL}</>;
  const link = (s: BriefSource, text: string, key: number) => {
    const url = briefSourceUrl(s);
    return url ? (
      <a key={key} href={url} target="_blank" rel="noreferrer" className="text-apollo-slate underline underline-offset-4">
        {text}
      </a>
    ) : (
      <span key={key}>{text}</span>
    );
  };
  const between = (nodes: React.ReactNode[], sep: string) =>
    nodes.flatMap((n, i) => (i > 0 ? [sep, n] : [n]));
  const grants = sources.flatMap((s) => (s.kind === "grant" ? [s] : []));
  const pubs = sources.flatMap((s) => (s.kind === "pub" ? [s] : []));
  const parts: React.ReactNode[] = [];
  if (grants.length > 0) {
    parts.push(
      <span key="g">
        {grants.length} {grants.length === 1 ? "grant" : "grants"} (
        {between(grants.map((s, i) => link(s, `${s.mechanism ?? s.funder}, through ${s.endYear}`, i)), "; ")})
      </span>,
    );
  }
  if (pubs.length > 0) {
    const dated = pubs.filter((s) => s.year != null);
    parts.push(
      <span key="p">
        {pubs.length} {pubs.length === 1 ? "publication" : "publications"}
        {dated.length > 0 ? ", " : ""}
        {between(
          dated.map((s, i) => link(s, String(s.year), i)),
          ", ",
        )}
      </span>,
    );
  }
  return <>Based on {between(parts, " and ")}</>;
}

function BriefRecordsBlock({
  records,
  dataSourceNames = [],
  pills = [],
}: {
  records: BriefRecords | undefined;
  /** The brief's `dataSources`: when non-empty, the methods list splits into two groups. */
  dataSourceNames?: readonly string[];
  /** The brief's curated method pills (`briefMethodPills`): when non-empty they replace the raw
   *  list, grouped into Data sources and Methods. [] for an older brief. */
  pills?: readonly { label: string; kind: "data" | "method" }[];
}) {
  const funding = records?.funding ?? [];
  const translation = records?.translation ?? [];
  const secondary = [...new Set((records?.secondaryAppointments ?? []).map((a) => a.organization))];
  const centers = records?.centers ?? [];
  const methods = dedupeMethods(records?.methods ?? []).slice(0, METHODS_SHOWN);
  const trialCount = records?.trialCount ?? 0;
  // Curated pills (newer briefs) show their labels; an older brief splits the raw rows by its
  // `dataSources` (or not at all).
  const curated = pills.length > 0;
  const groups = splitMethods(methods, dataSourceNames);
  const dataItems = curated
    ? pills.filter((p) => p.kind === "data").map((p) => p.label)
    : groups.dataSources.map(methodLabel);
  const methodItems = curated
    ? pills.filter((p) => p.kind === "method").map((p) => p.label)
    : groups.methods.map(methodLabel);
  const methodCount = curated ? pills.length : methods.length;
  const split = curated || groups.dataSources.length > 0;
  const methodList = (items: readonly string[]) =>
    items.map((text) => <div key={text}>{text}</div>);
  const appointments = [
    ...(secondary.length > 0 ? [`Secondary: ${secondary.join("; ")}`] : []),
    ...(centers.length > 0 ? [`Centers: ${centers.join("; ")}`] : []),
  ].join(" · ");
  const none = (
    <span className="text-muted-foreground italic">Not evident from Scholars records.</span>
  );
  const linkClass = "text-apollo-slate whitespace-nowrap underline-offset-4 hover:underline";
  const capClass = `${BRIEF_CAP} pt-0.5 max-[480px]:mt-1.5`;
  return (
    <div
      data-slot="matcha-brief-records"
      className="border-apollo-border-strong flex flex-col gap-2 border-t pt-2.5"
    >
      <div className="text-muted-foreground flex items-center gap-1.5 text-[11.5px]">
        <Lock className="size-2.5" aria-hidden />
        From Scholars records, not generated
      </div>
      <dl className="grid grid-cols-[92px_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-[13px] max-[480px]:grid-cols-1 max-[480px]:gap-y-0.5">
        <dt className={capClass}>Funding</dt>
        <dd className="flex flex-col gap-0.5">
          {funding.length > 0
            ? funding.map((f, i) => (
                <div key={`${f.applId ?? f.title}:${i}`}>
                  {[f.funder, f.mechanism].filter(Boolean).join(" ")} · {f.title} ·{" "}
                  <span className="whitespace-nowrap">through {f.endYear}</span>
                  {f.applId != null ? (
                    <>
                      {" · "}
                      <a
                        href={reporterUrl(f.applId)}
                        target="_blank"
                        rel="noreferrer"
                        className={linkClass}
                      >
                        RePORTER ↗
                      </a>
                    </>
                  ) : null}
                </div>
              ))
            : none}
        </dd>
        <dt className={capClass}>Translation</dt>
        <dd className="flex flex-col gap-0.5">
          {translation.length > 0
            ? translation.map((t, i) => (
                <div key={`${t.url}:${i}`}>
                  {t.title}
                  {t.patentStatus ? ` · ${t.patentStatus}` : ""} ·{" "}
                  <a href={t.url} target="_blank" rel="noreferrer" className={linkClass}>
                    CTL ↗
                  </a>
                </div>
              ))
            : none}
        </dd>
        <dt className={capClass}>Appointments</dt>
        <dd>{appointments ? <span>{appointments}</span> : none}</dd>
        {methodCount > 0 || trialCount > 0 ? (
          // The list is tucked behind one collapsed line.
          <dd className="col-span-full" data-slot="matcha-brief-methods">
            {methodCount > 0 ? (
              <details>
                <summary className="text-apollo-slate cursor-pointer">
                  {methodsSummary(methodCount, trialCount)}
                </summary>
                {split ? (
                  // Curated pills, or an older brief that labelled data sources: two groups.
                  <div className="mt-1 flex flex-col gap-2 pl-4">
                    {dataItems.length > 0 ? (
                      <div className="flex flex-col gap-0.5" data-slot="matcha-brief-data-sources">
                        <div className={capClass}>Data sources</div>
                        {methodList(dataItems)}
                      </div>
                    ) : null}
                    {methodItems.length > 0 ? (
                      <div className="flex flex-col gap-0.5" data-slot="matcha-brief-method-list">
                        <div className={capClass}>Methods</div>
                        {methodList(methodItems)}
                      </div>
                    ) : null}
                  </div>
                ) : (
                  <div className="mt-1 flex flex-col gap-0.5 pl-4">{methodList(methodItems)}</div>
                )}
              </details>
            ) : (
              <span>{methodsSummary(0, trialCount)}</span>
            )}
          </dd>
        ) : null}
      </dl>
    </div>
  );
}

/** The tinted brief panel inside the Detailed card (after the department line, above the strip). */
export function BriefPanel({
  name,
  brief,
  onDirtyChange,
  footer,
}: {
  name: string;
  brief: BriefRowProps;
  /** A fact line closing the box, above a hairline (General's research-stage line). */
  footer?: React.ReactNode;
  /** Told when an open editor holds text that differs from what it opened with. */
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const purposeCfg = useContext(PurposeContext);
  const revised = useContext(RevisedListContext);
  const { state, records, canEdit, onDraft, onPatch } = brief;
  const [editing, setEditing] = useState<null | "why" | "angle" | "topics" | "all">(null);
  // The revised card's one Edit opens every section at once (`editing === "all"`).
  const emptyAll = { why: "", angle: "", role: "", topics: "" };
  const [all, setAll] = useState(emptyAll);
  const [allOpened, setAllOpened] = useState(emptyAll);
  const [draft, setDraft] = useState("");
  const [roleDraft, setRoleDraft] = useState("");
  // What the open editor started from, so an untouched editor does not count as unsaved.
  const [opened, setOpened] = useState({ draft: "", role: "" });
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const dirty =
    editing === "all"
      ? (Object.keys(all) as (keyof typeof all)[]).some((k) => all[k] !== allOpened[k])
      : editing !== null &&
        (draft !== opened.draft || (editing === "angle" && roleDraft !== opened.role));

  /** Saves only the sections whose text changed, so an untouched one is not marked edited. */
  function saveAll() {
    const patch: BriefPatch = {};
    if (all.why !== allOpened.why) patch.why = all.why.trim() ? all.why : null;
    if (all.angle !== allOpened.angle || all.role !== allOpened.role) {
      patch.angle = all.angle.trim() ? all.angle : null;
      patch.angleRole = all.role.trim();
    }
    if (all.topics !== allOpened.topics) {
      patch.topics = all.topics
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean);
    }
    if (Object.keys(patch).length === 0) setEditing(null);
    else void save(patch);
  }
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  async function save(patch: BriefPatch) {
    setSaving(true);
    setSaveError(false);
    const ok = await onPatch(patch);
    setSaving(false);
    if (ok) setEditing(null);
    else setSaveError(true);
  }

  let body: React.ReactNode;
  if (state.kind === "drafting") {
    body = (
      <div className="flex flex-col gap-2">
        <span className={revised ? BRIEF_CAP_PANEL : BRIEF_CAP}>Drafting brief…</span>
        <Skeleton className="h-2.5 w-[92%]" />
        <Skeleton className="h-2.5 w-[70%]" />
      </div>
    );
  } else if (state.kind === "failed") {
    body = (
      <div className="text-destructive flex flex-wrap items-center gap-2 text-[13px]">
        <span>Brief couldn&apos;t be drafted.</span>
        {canEdit ? (
          <Button
            type="button"
            variant="outline"
            size="xs"
            aria-label={`Retry brief for ${name}`}
            onClick={onDraft}
          >
            Retry
          </Button>
        ) : null}
      </div>
    );
  } else if (state.kind === "none") {
    body = (
      <div className="text-muted-foreground flex flex-wrap items-center gap-2 text-[13px]">
        {/* Revised: the button says it. Kept for a reader who cannot draft, or the row is empty. */}
        {revised && canEdit ? null : <span>No brief yet.</span>}
        {canEdit ? (
          <Button
            type="button"
            variant="outline"
            size="xs"
            aria-label={`Draft brief for ${name}`}
            onClick={onDraft}
          >
            Draft brief
          </Button>
        ) : null}
      </div>
    );
  } else {
    const b = state.brief;
    const why = briefWhy(b);
    const angle = briefAngle(b);
    const role = briefAngleRole(b);
    const topics = briefTopics(b);
    const whyEdited = b.edited?.why !== undefined;
    const angleEdited = b.edited?.angle !== undefined || b.edited?.angleRole !== undefined;
    const topicsEdited = b.edited?.topics !== undefined;
    body = (
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
          {revised ? (
            <span data-slot="matcha-brief-meta">
              <ClickTip className={`${BRIEF_CAP_PANEL} text-foreground ${TIP_TEXT}`} text={briefTip(b)}>
                AI draft, fact-checked
              </ClickTip>
            </span>
          ) : (
            <>
              <span className={`${BRIEF_CAP} text-foreground`}>Brief</span>
              <span className="text-muted-foreground text-xs" data-slot="matcha-brief-meta">
                {briefMeta(b)}
              </span>
            </>
          )}
          <span className="flex-1" />
          {canEdit && revised && editing === null ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              aria-label={`Edit brief for ${name}`}
              onClick={() => {
                const start = {
                  why,
                  // The "no laboratory angle" sentence is an empty state, not text to edit.
                  angle: hasAngle(angle) ? angle : "",
                  role,
                  topics: topics.map((t) => t.text).join("\n"),
                };
                setAll(start);
                setAllOpened(start);
                setSaveError(false);
                setEditing("all");
              }}
            >
              Edit
            </Button>
          ) : null}
          {canEdit ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              aria-label={`Redraft brief for ${name}`}
              onClick={onDraft}
            >
              Redraft
            </Button>
          ) : null}
        </div>

        {/* Industry: the angle leads, since "Why this PI" can read like General's paragraph. */}
        {purposeCfg.angle ? (
        <div className="flex flex-col gap-1" data-slot="matcha-brief-angle">
          <BriefSectionHeader
            label="Partnership angle"
            edited={angleEdited}
            editing={editing === "angle"}
            canEdit={canEdit}
            name={name}
            onEdit={() => {
              // The "no laboratory angle" sentence is an empty state, not text to edit.
              setDraft(hasAngle(angle) ? angle : "");
              setRoleDraft(role);
              setOpened({ draft: hasAngle(angle) ? angle : "", role });
              setSaveError(false);
              setEditing("angle");
            }}
            onRevert={() => void save({ angle: null, angleRole: null })}
          />
          {editing === "all" ? (
            <div className="flex flex-col gap-1.5">
              <Input
                value={all.role}
                maxLength={MAX_ANGLE_ROLE_CHARS}
                aria-label={`Partnership role for ${name}`}
                placeholder="Role, e.g. Disease-model validation partner"
                onChange={(e) => setAll((a) => ({ ...a, role: e.target.value }))}
                className="bg-apollo-surface h-8 text-[14px] font-semibold"
              />
              <BriefEditor
                value={all.angle}
                rows={3}
                label={`Partnership angle for ${name}`}
                saving={saving}
                error={false}
                onChange={(v) => setAll((a) => ({ ...a, angle: v }))}
              />
            </div>
          ) : editing === "angle" ? (
            <div className="flex flex-col gap-1.5">
              <Input
                value={roleDraft}
                maxLength={MAX_ANGLE_ROLE_CHARS}
                aria-label={`Partnership role for ${name}`}
                placeholder="Role, e.g. Disease-model validation partner"
                onChange={(e) => setRoleDraft(e.target.value)}
                className="bg-apollo-surface h-8 text-[14px] font-semibold"
              />
              <BriefEditor
                value={draft}
                rows={3}
                label={`Partnership angle for ${name}`}
                saving={saving}
                error={saveError}
                onChange={setDraft}
                // The role goes as typed: "" clears a generated role (an edit), and the route
                // treats a value equal to the generated one as a revert.
                onSave={() =>
                  void save({ angle: draft.trim() ? draft : null, angleRole: roleDraft.trim() })
                }
                onCancel={() => setEditing(null)}
              />
            </div>
          ) : hasAngle(angle) ? (
            <p className="text-[14px] text-pretty">
              {role ? (
                <strong className="font-semibold" data-slot="matcha-brief-angle-role">
                  {angleRoleLead(role)}
                </strong>
              ) : null}
              {role ? " " : null}
              {angle}
            </p>
          ) : angle ? (
            // The draft found no laboratory collaboration to propose (`NO_LAB_ANGLE`).
            <p className="text-muted-foreground text-[13px] italic" data-slot="matcha-brief-no-angle">
              {angle}
            </p>
          ) : b.generated.angle === undefined ? (
            // A brief drafted before angles existed: the header's Redraft adds one.
            <p className="text-muted-foreground text-[13px] italic">
              Drafted before partnership angles.{canEdit ? " Redraft to add one." : ""}
            </p>
          ) : (
            // The fact-check removed every statement in it.
            <p className="text-muted-foreground text-[13px] italic">
              No grounded angle in this draft.
            </p>
          )}
        </div>
        ) : null}

        <div className="flex flex-col gap-1">
          <BriefSectionHeader
            label={purposeCfg.whyLabel}
            edited={whyEdited}
            editing={editing === "why"}
            canEdit={canEdit}
            name={name}
            onEdit={() => {
              setDraft(why);
              setOpened({ draft: why, role: "" });
              setSaveError(false);
              setEditing("why");
            }}
            onRevert={() => void save({ why: null })}
          />
          {editing === "all" ? (
            <BriefEditor
              value={all.why}
              rows={4}
              label={`${purposeCfg.whyLabel} for ${name}`}
              saving={saving}
              error={false}
              onChange={(v) => setAll((a) => ({ ...a, why: v }))}
            />
          ) : editing === "why" ? (
            <BriefEditor
              value={draft}
              rows={4}
              label={`${purposeCfg.whyLabel} for ${name}`}
              saving={saving}
              error={saveError}
              onChange={setDraft}
              onSave={() => void save({ why: draft.trim() ? draft : null })}
              onCancel={() => setEditing(null)}
            />
          ) : (
            <p className="text-[14px] text-pretty">{why}</p>
          )}
        </div>

        {/* Donor interest only (other styles never carry them). Read-only: not officer-edited. */}
        {b.generated.outcomes ? (
          <div className="flex flex-col gap-1" data-slot="matcha-brief-outcomes">
            <span className="text-[13px] font-semibold">Outcomes so far</span>
            <p className="text-[14px] text-pretty">{b.generated.outcomes}</p>
          </div>
        ) : null}
        {b.generated.questions?.length ? (
          <div
            className="flex flex-col gap-1 rounded border border-dashed px-2.5 py-2"
            data-slot="matcha-brief-questions"
          >
            <span className="text-[13px] font-semibold">Questions for the conversation</span>
            <p className="text-muted-foreground text-xs italic">
              Internal: prompts for the gift officer, not claims.
            </p>
            <ul className="m-0 flex list-disc flex-col gap-0.5 pl-5 text-[14px]">
              {b.generated.questions.map((q) => (
                <li key={q}>{q}</li>
              ))}
            </ul>
          </div>
        ) : null}

        {/* Technical shows no discussion topics (the brief still stores them). */}
        {!purposeCfg.discussionTopics ? null : (
        <div className="flex flex-col gap-1">
          <BriefSectionHeader
            label={topics.length === 1 ? "Discussion topic" : "Discussion topics"}
            edited={topicsEdited}
            editing={editing === "topics"}
            canEdit={canEdit}
            name={name}
            onEdit={() => {
              setDraft(topics.map((t) => t.text).join("\n"));
              setOpened({ draft: topics.map((t) => t.text).join("\n"), role: "" });
              setSaveError(false);
              setEditing("topics");
            }}
            onRevert={() => void save({ topics: null })}
          />
          {editing === "all" ? (
            <BriefEditor
              value={all.topics}
              rows={3}
              label={`Discussion topics for ${name}`}
              hint="One topic per line. A line you change loses its source."
              saving={saving}
              error={false}
              onChange={(v) => setAll((a) => ({ ...a, topics: v }))}
            />
          ) : editing === "topics" ? (
            <BriefEditor
              value={draft}
              rows={3}
              label={`Discussion topics for ${name}`}
              hint="One topic per line. A line you change loses its source."
              saving={saving}
              error={saveError}
              onChange={setDraft}
              onSave={() =>
                void save({
                  topics: draft
                    .split("\n")
                    .map((l) => l.trim())
                    .filter(Boolean),
                })
              }
              onCancel={() => setEditing(null)}
            />
          ) : (
            // One topic is a line, not a one-bullet list.
            <ul
              className={`flex flex-col gap-[3px] text-[14px] ${topics.length === 1 ? "list-none pl-0" : "list-disc pl-[18px]"}`}
            >
              {topics.map((t, i) =>
                revised ? (
                  // The topic on its own line, what it rests on beneath it.
                  <li key={`${i}:${t.text}`}>
                    {t.text}
                    <span data-slot="matcha-topic-basis" className="text-muted-foreground block text-xs">
                      <TopicBasis sources={t.sources} />
                    </span>
                  </li>
                ) : (
                <li key={`${i}:${t.text}`}>
                  {t.text}{" "}
                  <span className="text-muted-foreground text-xs">
                    ·{" "}
                    {t.sources.length > 0
                      ? t.sources.map((s, j) => {
                          const url = briefSourceUrl(s);
                          const label = briefSourceLabel(s);
                          return (
                            <span key={j}>
                              {j > 0 ? "; " : ""}
                              {url ? (
                                <a
                                  href={url}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="underline-offset-4 hover:underline"
                                >
                                  {label}
                                </a>
                              ) : (
                                label
                              )}
                            </span>
                          );
                        })
                      : UNSOURCED_LABEL}
                  </span>
                </li>
                ),
              )}
            </ul>
          )}
        </div>
        )}

        {editing === "all" ? (
          <div className="flex flex-col gap-1.5">
            {saveError ? (
              <div className="text-destructive text-xs">Couldn&apos;t save. Please try again.</div>
            ) : null}
            <div className="flex gap-1.5">
              <Button type="button" variant="apollo" size="xs" disabled={saving} onClick={saveAll}>
                Save
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={saving}
                onClick={() => setEditing(null)}
              >
                Cancel
              </Button>
            </div>
          </div>
        ) : null}

        {/* Revised card: the records sit after the evidence, not inside the write-up. */}
        {revised ? null : (
          <BriefRecordsBlock
            records={records}
            dataSourceNames={briefDataSources(b)}
            pills={briefMethodPills(b, records?.methods ?? [])}
          />
        )}
      </div>
    );
  }

  return (
    <section
      aria-label={`Brief for ${name}`}
      data-slot="matcha-brief"
      className={`bg-apollo-surface-2 flex flex-col gap-3 rounded-lg border px-3.5 py-3 text-[14px] ${
        revised ? "border-apollo-border-strong" : "border-apollo-border my-2.5"
      }`}
    >
      {body}
      {footer && state.kind === "ready" ? (
        <p
          data-slot="matcha-brief-footer"
          className="border-apollo-border-strong text-muted-foreground border-t pt-2 text-xs"
        >
          {footer}
        </p>
      ) : null}
    </section>
  );
}

/** The shared note at the card's foot. Collapsed until used; NEVER exported (see
 *  `briefExportFields`). Shared by everyone who opens the paste, which is what the label says. */
export function BriefNote({
  name,
  brief,
  onDirtyChange,
}: {
  name: string;
  brief: BriefRowProps;
  /** Told when the open editor holds text that differs from the saved note. */
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const { state, canEdit, onPatch } = brief;
  const revised = useContext(RevisedListContext);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const note = state.kind === "ready" ? state.brief.note : null;
  const dirty = editing && draft !== (note ?? "");
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  if (state.kind !== "ready") return null;
  if (!note && !canEdit) return null;

  async function save(value: string | null) {
    setSaving(true);
    setSaveError(false);
    const ok = await onPatch({ note: value });
    setSaving(false);
    if (ok) setEditing(false);
    else setSaveError(true);
  }

  const lock = <Lock className="size-3" aria-hidden />;
  return (
    <div
      data-slot="matcha-brief-note"
      className={revised ? undefined : "border-apollo-border mt-3 border-t pt-2.5"}
    >
      {editing || note ? (
        <div className="bg-apollo-lock-bg flex flex-col gap-1.5 rounded-lg px-3 py-2.5">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px]">
            {/* Revised: the note is shared, so nothing (a lock included) may suggest it is private. */}
            {revised ? null : lock}
            <span className="font-semibold">{revised ? "Shared note" : "Note"}</span>
            <span className="text-muted-foreground text-xs">
              {revised
                ? "Visible to anyone who opens this search"
                : "Never exported · visible to anyone who opens this search"}
            </span>
            <span className="flex-1" />
            {canEdit && !editing ? (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                aria-label={`Edit note for ${name}`}
                onClick={() => {
                  setDraft(note ?? "");
                  setSaveError(false);
                  setEditing(true);
                }}
              >
                Edit
              </Button>
            ) : null}
          </div>
          {editing ? (
            <BriefEditor
              value={draft}
              rows={2}
              label={`Note for ${name}`}
              placeholder="Disclosures, encumbrances, prior conversations…"
              saving={saving}
              error={saveError}
              onChange={setDraft}
              onSave={() => void save(draft.trim() ? draft : null)}
              onCancel={() => setEditing(false)}
            />
          ) : (
            <p className="text-[13px] whitespace-pre-wrap">{note}</p>
          )}
        </div>
      ) : (
        (() => {
          const add = (
            <button
              type="button"
              onClick={() => {
                setDraft("");
                setSaveError(false);
                setEditing(true);
              }}
              className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1.5 text-[12.5px]"
            >
              {revised ? null : <Lock className="size-[11px]" aria-hidden />}
              {revised ? "Add a shared note" : "Add a note (never exported)"}
            </button>
          );
          if (revised) {
            return (
              <Button
                type="button"
                variant="outline"
                size="sm"
                title="Visible to anyone who opens this search. Never exported."
                onClick={() => {
                  setDraft("");
                  setSaveError(false);
                  setEditing(true);
                }}
              >
                <Plus aria-hidden />
                Add a shared note
              </Button>
            );
          }
          return add;
        })()
      )}
    </div>
  );
}
