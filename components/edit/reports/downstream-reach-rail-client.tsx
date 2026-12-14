"use client";

/**
 * Report 27's filter panel, client half (spec E4): a section whose header is
 * a toggle button, and the type-ahead tag picker behind Person and Research
 * area. The panel itself (`downstream-reach-rail.tsx`) is server
 * code; nothing here reaches `@/lib/db`: Person matches come from the
 * `people` route, which runs the report's own gate.
 *
 * Both sit inside the rail's GET `AutoSubmitForm`. A collapsed section keeps
 * its inputs in the DOM (`hidden`), so they still ride the form: collapsing
 * never drops a filter. A picker's chosen values are hidden inputs; adding or
 * removing one submits the form, so the URL stays the filter state.
 */
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { X } from "lucide-react";

import { Caret } from "@/components/ui/caret";
import { cn } from "@/lib/utils";

/**
 * Which rail sections the reader opened or closed, by section id, under one
 * sessionStorage key (report 27, Paul, 2026-11-30). Every tick in the rail is
 * a full-page GET, so the page is loaded anew and each section would go back
 * to how it starts: the state rides in sessionStorage and is put back after
 * the new page mounts. Read in an effect, never while rendering, so the
 * server and the first client render agree.
 */
function readOpen(key: string): Record<string, boolean> {
  try {
    const saved: unknown = JSON.parse(sessionStorage.getItem(key) ?? "{}");
    return saved && typeof saved === "object" ? (saved as Record<string, boolean>) : {};
  } catch {
    return {}; // no sessionStorage, or not ours
  }
}
function writeOpen(key: string, id: string, open: boolean) {
  try {
    sessionStorage.setItem(key, JSON.stringify({ ...readOpen(key), [id]: open }));
  } catch {
    // No sessionStorage (private mode, disabled storage): nothing is kept.
  }
}

/**
 * Keeps the facet sections of the form it sits in (`RailSection`, a native
 * `<details>`) as the reader left them across the rail's reloads. A section
 * is known by its `data-testid`, the one id it carries. `toggle` does not
 * bubble, so it is heard in the capture phase. Renders nothing visible.
 */
export function RailOpenMemory({ storageKey }: { storageKey: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const root = ref.current?.closest("form");
    if (!root) return;
    const saved = readOpen(storageKey);
    for (const d of root.querySelectorAll<HTMLDetailsElement>("details[data-testid]")) {
      const open = saved[d.dataset.testid!];
      if (typeof open === "boolean") d.open = open;
    }
    const onToggle = (e: Event) => {
      const d = e.target;
      if (d instanceof HTMLDetailsElement && d.dataset.testid) writeOpen(storageKey, d.dataset.testid, d.open);
    };
    root.addEventListener("toggle", onToggle, true);
    return () => root.removeEventListener("toggle", onToggle, true);
  }, [storageKey]);
  return <span ref={ref} hidden />;
}

/**
 * One panel group (People, Papers): a heading over the sections it holds,
 * which sit indented under it. The header is a button (`aria-expanded`) with the
 * section's name, a dot when it differs from the report's defaults, and a
 * one-line summary of its values. Opening and closing is client-only; the
 * body stays in the form either way. Starts open; with `rememberKey` (and a
 * `testId`, its id there) it comes back as the reader left it after the rail
 * reloads the page (`readOpen`).
 */
export function RailToggleSection({
  title,
  summary,
  changed,
  wrapSummary = false,
  rememberKey,
  note,
  children,
  testId,
}: {
  title: string;
  /** The group's values in a line, shown while it is closed (open, its
   *  sections say them). */
  summary: string;
  /** A line under the title about the whole group. */
  note?: string;
  /** Differs from the report's defaults: the dot. */
  changed: boolean;
  /** Two lines before the ellipsis, not one (report 27, Paul, 2026-11-30);
   *  off, one line, as on report 26. */
  wrapSummary?: boolean;
  /** A sessionStorage key (report 27); without one, as on report 26. */
  rememberKey?: string;
  children: ReactNode;
  testId?: string;
}) {
  const id = useId();
  const [open, setOpen] = useState(true);
  useEffect(() => {
    if (!rememberKey || !testId) return;
    const saved = readOpen(rememberKey)[testId];
    if (typeof saved === "boolean") setOpen(saved);
  }, [rememberKey, testId]);
  return (
    <section className="border-apollo-rail-border border-t" data-testid={testId}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={`${id}-body`}
        onClick={() => {
          setOpen(!open);
          if (rememberKey && testId) writeOpen(rememberKey, testId, !open);
        }}
        className="hover:bg-apollo-rail-hover flex w-full items-center gap-2.5 px-[18px] py-3 text-left"
        data-testid={testId && `${testId}-toggle`}
      >
        <span className="min-w-0 flex-1">
          <span className="text-foreground flex items-center gap-1.5 text-[15px] font-medium">
            {title}
            {changed && (
              <span
                role="img"
                aria-label="changed"
                title="Changed from the report's defaults"
                className="bg-apollo-maroon inline-block size-1.5 rounded-full"
                data-testid={testId && `${testId}-changed`}
              />
            )}
          </span>
          {note && <span className="text-muted-foreground mt-0.5 block text-xs">{note}</span>}
          <span
            className={cn(wrapSummary ? "mt-0.5 line-clamp-2 text-sm" : "mt-0.5 truncate text-sm", open ? "hidden" : !wrapSummary && "block")}
            title={summary}
            data-testid={testId && `${testId}-summary`}
          >
            {summary}
          </span>
        </span>
        <Caret dropdown open={open} className="text-muted-foreground size-5" />
      </button>
      <div id={`${id}-body`} hidden={!open} className="flex flex-col gap-4 px-[18px] pt-0.5 pb-4">
        {children}
      </div>
    </section>
  );
}

export type TagOption = {
  value: string;
  label: string;
  /** A second line in the list: a person's title and department, "Center". */
  hint?: string;
  /** Shown in monospace after the hint (a CWID). */
  mono?: string;
};

/** A Person match from the `people` route. */
type PersonMatch = { cwid: string; name: string; title: string | null; department: string | null };

const MAX_MATCHES = 8;

/**
 * Several values, each a removable tag, added by a type-ahead (spec E4).
 * `options`: the values to pick from, matched by label here. `lookup`: a
 * route that takes `q` and answers `{ matches: PersonMatch[] }` (the Person
 * box; there are too many people to send). Arrow keys and Enter pick a
 * match, Escape closes the list. The box itself has no name, and its typing
 * never reaches the auto-submitting form; a chosen value is a hidden input
 * named `name`, and adding or removing one submits the form.
 */
export function TagPicker({
  name,
  label,
  selected,
  options,
  lookup,
  placeholder,
  noun,
  hint,
  testId,
}: {
  name: string;
  label: string;
  /** The values in the URL, with their labels. */
  selected: ReadonlyArray<{ value: string; label: string }>;
  options?: ReadonlyArray<TagOption>;
  lookup?: string;
  placeholder: string;
  /** "person", "org unit": the list's empty line. */
  noun: string;
  hint?: ReactNode;
  testId?: string;
}) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const [values, setValues] = useState(() => [...selected]);
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [found, setFound] = useState<TagOption[] | null>(null);
  const [lookupState, setLookupState] = useState<"idle" | "searching" | "failed">("idle");
  const [said, setSaid] = useState("");
  const submit = useRef(false);
  const abort = useRef<AbortController | null>(null);
  const minChars = lookup ? 2 : 1;
  const text = q.trim();
  const chosen = new Set(values.map((v) => v.value));

  // Local options: matched here, as you type.
  const local =
    options && text.length >= minChars
      ? options
          .filter((o) => !chosen.has(o.value) && o.label.toLowerCase().includes(text.toLowerCase()))
          .slice(0, MAX_MATCHES)
      : null;
  // Remote matches: debounced, a stale request aborted. The last query's
  // matches go as soon as the query changes, so Enter cannot add one of them.
  useEffect(() => {
    if (!lookup) return;
    abort.current?.abort();
    setFound(null);
    if (text.length < minChars) {
      setLookupState("idle");
      return;
    }
    setLookupState("searching");
    const ctl = new AbortController();
    abort.current = ctl;
    const t = setTimeout(() => {
      fetch(`${lookup}?${new URLSearchParams({ q: text })}`, { signal: ctl.signal })
        .then((res) =>
          res.ok ? (res.json() as Promise<{ matches: PersonMatch[] }>) : Promise.reject(new Error(String(res.status))),
        )
        .then((body) => {
          if (ctl.signal.aborted) return;
          setFound(
            body.matches.map((m) => ({
              value: m.cwid,
              label: m.name,
              hint: [m.title, m.department].filter(Boolean).join(" · "),
              mono: m.cwid,
            })),
          );
          setLookupState("idle");
          setActive(-1);
        })
        .catch(() => {
          // An aborted request was replaced by a newer one: not a failure.
          if (!ctl.signal.aborted) setLookupState("failed");
        });
    }, 200);
    return () => clearTimeout(t);
  }, [lookup, text, minChars]);
  const matches = (local ?? found)?.filter((o) => !chosen.has(o.value)) ?? null;

  // After a tag is added or removed and its hidden input is in the DOM.
  useEffect(() => {
    if (!submit.current) return;
    submit.current = false;
    root.current?.closest("form")?.requestSubmit();
  }, [values]);

  const add = (o: TagOption | undefined) => {
    if (!o || chosen.has(o.value)) return;
    submit.current = true;
    setValues((vs) => [...vs, { value: o.value, label: o.label }]);
    setSaid(`Added ${o.label}`);
    setQ("");
    setOpen(false);
  };
  const remove = (v: { value: string; label: string }) => {
    submit.current = true;
    setValues((vs) => vs.filter((x) => x.value !== v.value));
    setSaid(`Removed ${v.label}`);
  };
  const listId = `${id}-list`;
  const showList = open && (matches !== null || lookupState !== "idle");

  return (
    <div ref={root} className="flex flex-col gap-1.5" data-testid={testId}>
      <label htmlFor={`${id}-input`} className="text-[13px] font-medium">
        {label}
      </label>
      {values.length > 0 && (
        <ul className="m-0 flex list-none flex-wrap gap-1 p-0" aria-label={`${label}: chosen`}>
          {values.map((v) => (
            <li
              key={v.value}
              className="bg-apollo-surface border-apollo-border-strong inline-flex items-center rounded-full border py-px pr-0.5 pl-2.5 text-[13px]"
              data-testid={testId && `${testId}-tag`}
            >
              {v.label}
              <input type="hidden" name={name} value={v.value} />
              <button
                type="button"
                onClick={() => remove(v)}
                aria-label={`Remove ${v.label}`}
                className="text-muted-foreground hover:text-foreground inline-flex min-h-6 min-w-6 items-center justify-center rounded-full"
                data-testid={testId && `${testId}-remove`}
              >
                <X className="size-3.5" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div
        className="relative"
        onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setOpen(false)}
      >
        <input
          id={`${id}-input`}
          type="search"
          value={q}
          onChange={(e) => {
            e.stopPropagation(); // the box is not a filter: never submit the rail
            setQ(e.target.value);
            setActive(-1);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={(e) => {
            const n = matches?.length ?? 0;
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              if (n > 0) setActive((a) => (e.key === "ArrowDown" ? (a + 1) % n : (a - 1 + n) % n));
              setOpen(true);
            } else if (e.key === "Enter") {
              e.preventDefault(); // the form would submit
              if (open) add(matches?.[active >= 0 ? active : 0]);
            } else if (e.key === "Escape") {
              setOpen(false);
            }
          }}
          placeholder={placeholder}
          autoComplete="off"
          role="combobox"
          aria-expanded={showList}
          aria-controls={showList ? listId : undefined}
          aria-autocomplete="list"
          aria-activedescendant={showList && active >= 0 ? `${listId}-${active}` : undefined}
          className="border-apollo-border-strong bg-apollo-surface h-[34px] w-full rounded-md border px-2 text-sm"
          data-testid={testId && `${testId}-input`}
        />
        {showList && (
          <ul
            id={listId}
            role="listbox"
            aria-label={`${label} matches`}
            className="bg-apollo-surface border-apollo-border-strong absolute inset-x-0 top-full z-20 mt-1 max-h-72 list-none overflow-y-auto rounded-lg border p-1 shadow-md"
            data-testid={testId && `${testId}-list`}
          >
            {matches === null ? (
              <li className="text-muted-foreground px-2.5 py-2 text-sm" data-testid={testId && `${testId}-${lookupState}`}>
                {lookupState === "failed" ? "Search failed. Try again." : "Searching…"}
              </li>
            ) : matches.length === 0 ? (
              <li className="text-muted-foreground px-2.5 py-2 text-sm">No {noun} matches.</li>
            ) : (
              matches.map((m, i) => (
                <li
                  key={m.value}
                  id={`${listId}-${i}`}
                  role="option"
                  aria-selected={i === active}
                  tabIndex={-1}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => add(m)}
                  onMouseEnter={() => setActive(i)}
                  className={cn(
                    "flex cursor-pointer flex-col rounded-md px-2.5 py-1.5",
                    i === active && "bg-apollo-surface-2",
                  )}
                  data-testid={testId && `${testId}-option`}
                >
                  <span className="text-sm">{m.label}</span>
                  {(m.hint || m.mono) && (
                    <span className="text-muted-foreground text-xs">
                      {m.hint}
                      {m.hint && m.mono ? " · " : ""}
                      {m.mono && <span className="font-mono">{m.mono}</span>}
                    </span>
                  )}
                </li>
              ))
            )}
          </ul>
        )}
      </div>
      {hint && <p className="text-muted-foreground m-0 text-xs">{hint}</p>}
      <p role="status" className="sr-only">
        {said}
      </p>
    </div>
  );
}

/**
 * The Stage checklist with T0 in two parts (the T0 split, internal only:
 * rendered only for a viewer who can see it). The parts carry T0's value
 * (`stage=T0-mech`, `stage=T0-animal`; both = all of T0), so the T0 box has no
 * name: ticking it ticks both parts, unticking it clears them, and a part
 * ticked or unticked sets it to "any part ticked". Each handler runs before
 * the `change` reaches the rail's `AutoSubmitForm`, so the form submits what
 * the boxes show. `RailChecklist`'s roomy rows.
 */
export function T0StageChecklist({
  name,
  options,
  selected,
  parts,
}: {
  name: string;
  /** The stage keys, T0 among them. */
  options: ReadonlyArray<{ value: string; label: string }>;
  selected: ReadonlyArray<string>;
  /** T0's parts, in order. */
  parts: ReadonlyArray<{ value: string; label: string; checked: boolean }>;
}) {
  const root = useRef<HTMLUListElement>(null);
  const t0 = useRef<HTMLInputElement>(null);
  const partBoxes = () => [...root.current!.querySelectorAll<HTMLInputElement>("input[data-t0-part]")];
  const row = "hover:bg-apollo-rail-hover -mx-1.5 flex cursor-pointer items-start gap-2.5 rounded-md px-1.5 py-[5px] text-sm";
  const box = "accent-apollo-maroon mt-0.5 size-4 shrink-0";
  return (
    <ul ref={root} className="m-0 flex list-none flex-col gap-0.5 p-0">
      {options.map((o) =>
        o.value === "T0" ? (
          <li key={o.value}>
            <label className={row}>
              <input
                ref={t0}
                type="checkbox"
                defaultChecked={parts.some((p) => p.checked)}
                onChange={(e) => {
                  for (const b of partBoxes()) b.checked = e.currentTarget.checked;
                }}
                className={box}
                data-testid="stage-t0"
              />
              <span className="min-w-0 flex-1 leading-[1.35]">{o.label}</span>
            </label>
            <ul className="m-0 flex list-none flex-col gap-0.5 p-0 pl-[26px]">
              {parts.map((p) => (
                <li key={p.value}>
                  <label className={row}>
                    <input
                      type="checkbox"
                      name={name}
                      value={p.value}
                      defaultChecked={p.checked}
                      data-t0-part=""
                      onChange={() => {
                        t0.current!.checked = partBoxes().some((b) => b.checked);
                      }}
                      className={box}
                    />
                    <span className="min-w-0 flex-1 leading-[1.35]">{p.label}</span>
                  </label>
                </li>
              ))}
            </ul>
          </li>
        ) : (
          <li key={o.value}>
            <label className={row}>
              <input type="checkbox" name={name} value={o.value} defaultChecked={selected.includes(o.value)} className={box} />
              <span className="min-w-0 flex-1 leading-[1.35]">{o.label}</span>
            </label>
          </li>
        ),
      )}
    </ul>
  );
}
