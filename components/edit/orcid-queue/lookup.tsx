"use client";

/**
 * The ORCID iDs page's look-up panel (flag `ORCID_LOOKUP`), shown in place of
 * the tab body: the people a name or CWID matches across every tab, or what is
 * stored about one ORCID iD. Read-only. Each line has one action, which opens
 * that person in the tab where they are handled today; nothing is decided here
 * and nothing is fetched from ORCID.
 *
 * One request per look-up (`GET /api/edit/orcid-queue/lookup`). The server cuts
 * the result to the viewer's scope and to 25 people per group; there is no
 * download. Imports only the pure `@/lib/edit/orcid-lookup`.
 *
 * With `search` (flag `ORCID_LOOKUP_SEARCH`) every In Scholars row also has
 * "Search ORCID", which opens that person's card beside the list
 * (`lookup-person.tsx`). A person with nothing stored has that as their one
 * action. A decision made on the card, or its Undo, re-reads the list.
 */
import { useEffect, useState } from "react";

import { OrcidLookupPersonCard } from "@/components/edit/orcid-queue/lookup-person";
import { CARD, CHIP, EYEBROW, fmt, MONO } from "@/components/edit/orcid-queue/shared";
import type {
  OrcidLookupDest,
  OrcidLookupGroup,
  OrcidLookupId,
  OrcidLookupPerson,
  OrcidLookupResult,
} from "@/lib/edit/orcid-lookup";
import { cn } from "@/lib/utils";

const DEST_LABEL = {
  review: "Open in To review",
  onfile: "Open in On file",
  nis: "Open in Former and alumni",
} as const;

type Open = (dest: "review" | "onfile" | "nis", cwid: string) => void;
/** `ORCID_LOOKUP_SEARCH`: which person's card is open, and how to open one. */
type Search = { selected: string | null; onSearch: (cwid: string) => void };
const BUTTON =
  "border-apollo-border-strong bg-apollo-surface rounded-lg border px-3 py-1.5 text-[13px] whitespace-nowrap";

function PersonLine({
  p,
  onOpen,
  search,
  children,
}: {
  p: OrcidLookupPerson;
  onOpen: Open;
  /** Set on In Scholars rows when the person card is on. */
  search?: Search;
  /** Extra facts on the status line. */
  children?: React.ReactNode;
}) {
  const dest: OrcidLookupDest = p.dest;
  return (
    <li
      className="border-apollo-border flex flex-wrap items-center gap-x-4 gap-y-1 border-t px-4 py-2.5 first:border-t-0"
      data-testid={`orcid-lookup-person-${p.cwid}`}
      aria-current={search?.selected === p.cwid ? "true" : undefined}
    >
      <div className="min-w-0 flex-1">
        <span className="block text-[14px] font-medium">
          {p.name ?? <span className="text-muted-foreground font-normal">Name not on file</span>}
        </span>
        <span className="text-muted-foreground block text-[12.5px]">
          {p.sub ? `${p.sub} · ` : null}
          <span className={MONO}>{p.cwid}</span>
          {p.netid ? (
            <>
              {" "}
              · NetID <span className={MONO}>{p.netid}</span>
            </>
          ) : null}
        </span>
        <span className="block text-[13px]" data-testid="orcid-lookup-status">
          {p.status}
          {children}
        </span>
      </div>
      {search ? (
        <button
          type="button"
          onClick={() => search.onSearch(p.cwid)}
          className={BUTTON}
          data-testid="orcid-lookup-search"
        >
          Search ORCID
        </button>
      ) : null}
      {dest === "none" ? (
        search ? null : <span className="text-muted-foreground max-w-[34ch] text-[12.5px]" data-testid="orcid-lookup-nothing">
          Nothing to review yet. Searching ORCID for this person comes in a later step.
        </span>
      ) : dest ? (
        <button
          type="button"
          onClick={() => onOpen(dest, p.cwid)}
          className={BUTTON}
          data-testid="orcid-lookup-open"
        >
          {DEST_LABEL[dest]}
        </button>
      ) : null}
    </li>
  );
}

function Group({
  label,
  testId,
  group,
  onOpen,
  search,
}: {
  label: string;
  testId: string;
  group: OrcidLookupGroup;
  onOpen: Open;
  search?: Search;
}) {
  if (group.total === 0) return null;
  return (
    <section data-testid={testId}>
      <h3 className={cn(EYEBROW, "m-0 px-4 py-2")}>
        {label} · {fmt(group.total)}
      </h3>
      <ul className="m-0 list-none p-0">
        {group.rows.map((p) => (
          <PersonLine key={p.cwid} p={p} onOpen={onOpen} search={search} />
        ))}
      </ul>
      {group.rows.length < group.total ? (
        <p className="text-muted-foreground m-0 px-4 py-2 text-[13px]" data-testid="orcid-lookup-capped">
          Showing {fmt(group.rows.length)} of {fmt(group.total)}. Narrow the search.
        </p>
      ) : null}
    </section>
  );
}

function IdSection({
  label,
  testId,
  n,
  note,
  children,
}: {
  label: string;
  testId: string;
  n: number;
  note?: string | null;
  children: React.ReactNode;
}) {
  return (
    <section data-testid={testId}>
      <h3 className={cn(EYEBROW, "m-0 px-4 py-2")}>
        {label} · {fmt(n)}
      </h3>
      {n === 0 ? (
        <p className="text-muted-foreground m-0 px-4 pb-2.5 text-[13px]">No one.</p>
      ) : (
        <>
          {note ? <p className="m-0 px-4 pb-1.5 text-[13px]">{note}</p> : null}
          <ul className="m-0 list-none p-0">{children}</ul>
        </>
      )}
    </section>
  );
}

function IdResult({ r, scoped, onOpen }: { r: OrcidLookupId; scoped: boolean; onOpen: Open }) {
  const nothing =
    !r.onFileOutside &&
    r.onFileFor.length + r.candidateFor.length + r.ruledOutFor.length +
      (r.fitsNotInScholars?.length ?? 0) ===
      0;
  return (
    <>
      <p className="m-0 px-4 py-3 text-[14px]">
        <span className={cn(MONO, "font-medium")}>{r.orcid}</span>
        {r.recordName ? (
          <span className="text-muted-foreground"> · Name on the ORCID record: {r.recordName}</span>
        ) : null}
        <span className="text-muted-foreground block text-[12.5px]">
          From what is stored in Scholars. ORCID was not searched.
        </span>
      </p>
      {nothing ? (
        <p className="m-0 px-4 pb-4 text-[14px]" data-testid="orcid-lookup-id-empty">
          {scoped
            ? "Nothing is stored about this iD for the people in your units."
            : "Nothing is stored about this iD."}
        </p>
      ) : (
        <>
          {r.onFileOutside ? (
            <p className="m-0 px-4 pb-3 text-[14px]" data-testid="orcid-lookup-id-outside">
              On file for someone outside your units.
            </p>
          ) : null}
          <IdSection label="On file for" testId="orcid-lookup-id-onfile" n={r.onFileFor.length}>
            {r.onFileFor.map((p) => (
              <PersonLine key={p.cwid} p={p} onOpen={onOpen} />
            ))}
          </IdSection>
          <IdSection
            label="Candidate for"
            testId="orcid-lookup-id-candidate"
            n={r.candidateFor.length}
            note={
              r.candidateFor.length > 1
                ? "These people compete for this iD: it can be confirmed for only one of them."
                : null
            }
          >
            {r.candidateFor.map((p) => (
              <PersonLine key={p.cwid} p={p} onOpen={onOpen}>
                {" "}
                <span className={cn(CHIP, "border-apollo-border bg-apollo-rail border text-[11px]")}>
                  {p.evidence}
                </span>
              </PersonLine>
            ))}
          </IdSection>
          <IdSection label="Ruled out for" testId="orcid-lookup-id-ruled-out" n={r.ruledOutFor.length}>
            {r.ruledOutFor.map((p) => (
              <PersonLine key={p.cwid} p={p} onOpen={onOpen}>
                {p.by === "self" ? (
                  " · by the person"
                ) : p.by ? (
                  <>
                    {" · by "}
                    {p.by.name ?? "a staff member"}{" "}
                    <span className={cn(MONO, "text-muted-foreground")}>{p.by.cwid}</span>
                  </>
                ) : null}
                {` · ${p.on}`}
              </PersonLine>
            ))}
          </IdSection>
          {r.fitsNotInScholars ? (
            <IdSection
              label="Fits, not in Scholars"
              testId="orcid-lookup-id-nis"
              n={r.fitsNotInScholars.length}
            >
              {r.fitsNotInScholars.map((p) => (
                <PersonLine key={p.cwid} p={p} onOpen={onOpen} />
              ))}
            </IdSection>
          ) : null}
        </>
      )}
    </>
  );
}

export function OrcidLookupPanel({
  q,
  scoped,
  onOpen,
  onChanged,
  search = false,
}: {
  /** The text looked up (trimmed, 2 characters or more). */
  q: string;
  /** A unit administrator: the result holds the people in their units only. */
  scoped: boolean;
  onOpen: Open;
  /** The person card wrote to this person's queue, or undid such a write. */
  onChanged?: (cwid: string) => void;
  /** `ORCID_LOOKUP_SEARCH` is on: In Scholars rows open a person card. */
  search?: boolean;
}) {
  const [state, setState] = useState<{ q: string; r: OrcidLookupResult | "error" } | null>(null);
  /** The person whose card is open, for this look-up's text only. */
  const [picked, setPicked] = useState<{ q: string; cwid: string } | null>(null);
  /** Counts the card's writes: each re-reads the list, so a person's status and
   *  action follow what was decided on their card. The list stays up meanwhile. */
  const [changes, setChanges] = useState(0);
  useEffect(() => {
    let live = true;
    fetch(`/api/edit/orcid-queue/lookup?q=${encodeURIComponent(q)}`)
      .then(async (res) => {
        const r = res.ok ? ((await res.json()) as OrcidLookupResult) : "error";
        if (live) setState({ q, r });
      })
      .catch(() => live && setState({ q, r: "error" }));
    return () => {
      live = false;
    };
  }, [q, changes]);
  const r = state?.q === q ? state.r : null;
  const person =
    search && r && r !== "error" && r.kind === "people" && picked?.q === q
      ? (r.inScholars.rows.find((p) => p.cwid === picked.cwid) ?? null)
      : null;
  // What a screen reader hears when the answer lands: the count, not the rows.
  const stored = (r: OrcidLookupId) =>
    r.onFileFor.length + r.candidateFor.length + r.ruledOutFor.length +
    (r.fitsNotInScholars?.length ?? 0);
  const heard =
    r === null
      ? "Looking up…"
      : r === "error"
        ? ""
        : r.kind === "people"
          ? `${fmt(r.total)} ${r.total === 1 ? "person matches" : "people match"} ${r.q}`
          : stored(r) === 0
            ? `Nothing is stored about this iD${scoped ? " for the people in your units" : ""}.`
            : `${fmt(stored(r))} ${stored(r) === 1 ? "line" : "lines"} stored about iD ${r.orcid}`;

  return (
    <div
      role="tabpanel"
      className={cn(
        person &&
          "grid items-start gap-4 lg:grid-cols-[minmax(320px,400px)_minmax(0,1fr)]",
      )}
    >
    <div className={cn(CARD, !person && "max-w-[820px]")} data-testid="orcid-lookup">
      {/* Always mounted, so the change of text is announced. */}
      <p className="sr-only" role="status" data-testid="orcid-lookup-heard">
        {heard}
      </p>
      {r === null ? (
        <p className="text-muted-foreground m-0 p-6 text-[14px]" aria-hidden>
          Looking up…
        </p>
      ) : r === "error" ? (
        <p className="text-destructive m-0 p-6 text-[14px]" role="alert">
          We couldn&rsquo;t look that up. Close the look-up and try again.
        </p>
      ) : r.kind === "orcid" ? (
        <IdResult r={r} scoped={scoped} onOpen={onOpen} />
      ) : (
        <>
          <p className="m-0 px-4 py-3 text-[14px]" data-testid="orcid-lookup-summary">
            <span className="font-medium">
              {fmt(r.total)} {r.total === 1 ? "person matches" : "people match"} &ldquo;{r.q}&rdquo;
            </span>
            <span className="text-muted-foreground">
              {" · "}
              {scoped ? "The people in your units, in any tab" : "Everyone, in any tab"}
            </span>
          </p>
          <Group
            label="In Scholars"
            testId="orcid-lookup-in-scholars"
            group={r.inScholars}
            onOpen={onOpen}
            search={
              search
                ? { selected: person?.cwid ?? null, onSearch: (cwid) => setPicked({ q, cwid }) }
                : undefined
            }
          />
          {r.notInScholars ? (
            <Group
              label="Not in Scholars"
              testId="orcid-lookup-not-in-scholars"
              group={r.notInScholars}
              onOpen={onOpen}
            />
          ) : null}
          <p className="text-muted-foreground border-apollo-border m-0 border-t px-4 py-2.5 text-[12.5px]">
            Paste an iD or an orcid.org link in the box above to see who it is on file for, who it
            was ruled out for{scoped ? "" : ", and who else it fits"}.
          </p>
        </>
      )}
    </div>
    {person ? (
      <OrcidLookupPersonCard
        key={person.cwid}
        p={person}
        onOpen={onOpen}
        onChanged={(cwid) => {
          setChanges((n) => n + 1);
          onChanged?.(cwid);
        }}
      />
    ) : null}
    </div>
  );
}
