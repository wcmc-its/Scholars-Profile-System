/**
 * DegreeField — the Degrees row on the `/edit` Name & title panel.
 *
 * The default is the Enterprise Directory string. The scholar (or anyone who
 * may edit their bio) can instead tick degrees from their own ASMS education
 * record and move them up or down to set the order (default: medicine, PhD,
 * other doctorates, master's). The preview is exactly what the profile will show. Saves
 * apply at once — no approval, every option is from ASMS.
 *
 * Imports ONLY the pure `@/lib/degree-picker` — never
 * `@/lib/edit/degree-picks.server`, which would drag the mariadb driver into
 * the client bundle.
 */
"use client";

import * as React from "react";
import { useRouter } from "next/navigation";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { ArrowDown, ArrowUp } from "lucide-react";

import { Button } from "@/components/ui/button";
import { DEGREE_OVERRIDE_FIELD, POSTNOMINAL_MAX, splitTitle } from "@/lib/degree-picker";
import { cn } from "@/lib/utils";

export type DegreeFieldProps = {
  cwid: string;
  /** Selectable degrees, in display order. */
  options: string[];
  /** The scholar's saved pick, or null when the ED value shows. */
  selected: string[] | null;
  /** The Enterprise Directory value. */
  directory: string | null;
  /** What the profile shows today. */
  current: string | null;
};

export function DegreeField({ cwid, options, selected, directory, current }: DegreeFieldProps) {
  const router = useRouter();
  // The options the ED string already names, so adding one missing degree is a
  // single tick. Same splitter as the options: "MB,BS" stays one degree.
  const directoryTicks = () => {
    const named = new Set(splitTitle(directory ?? ""));
    return options.filter((o) => named.has(o));
  };
  // The last saved state — what Cancel returns to.
  const [base, setBase] = React.useState<string[]>(() => selected ?? directoryTicks());
  const [checked, setChecked] = React.useState<Set<string>>(() => new Set(base));
  // Every option in display order: the saved pick first, in its saved order,
  // then the rest in rank order.
  const arrange = (pick: string[]) => [...pick, ...options.filter((o) => !pick.includes(o))];
  const [order, setOrder] = React.useState<string[]>(() => arrange(base));
  const [shown, setShown] = React.useState(current);
  const [hasPick, setHasPick] = React.useState(selected !== null);
  const [touched, setTouched] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [done, setDone] = React.useState<string | null>(null);

  if (options.length === 0) return <>{current ?? "—"}</>;

  const picked = order.filter((o) => checked.has(o));
  const preview = picked.join(", ");

  function move(i: number, by: -1 | 1) {
    const next = [...order];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    setOrder(next);
    setTouched(true);
    setDone(null);
  }
  const tooLong = preview.length > POSTNOMINAL_MAX;
  const dirty = touched && checked.size > 0 && !tooLong && preview !== shown;

  async function post(value: string[] | "", note: string) {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const res = await fetch("/api/edit/field", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          op: "set",
          entityType: "scholar",
          entityId: cwid,
          fieldName: DEGREE_OVERRIDE_FIELD,
          value,
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        setError(body?.error ?? "Could not save. Try again.");
        return;
      }
      const body = (await res.json().catch(() => null)) as { postnominal?: string | null } | null;
      setShown(body?.postnominal ?? null);
      setHasPick(value !== "");
      const saved = value === "" ? directoryTicks() : value;
      setBase(saved);
      setChecked(new Set(saved));
      setOrder(arrange(saved));
      setTouched(false);
      setDone(note);
      // The identity header above the panel reads the degrees server-side.
      router.refresh();
    } catch {
      setError("Could not save. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <fieldset disabled={busy} className="flex flex-col gap-2">
        <legend className="text-muted-foreground mb-1 text-xs">
          Choose which degrees from your education record to display, and their order.
        </legend>
        <ul className="border-apollo-border-strong flex flex-col overflow-hidden rounded-lg border">
          {order.map((o, i) => (
            <li
              key={o}
              className={cn(
                "bg-apollo-surface flex items-center pr-2",
                i > 0 && "border-apollo-border border-t",
              )}
            >
              <label
                data-testid={`degree-option-${o}`}
                className="flex flex-1 cursor-pointer items-center gap-3 px-3.5 py-3 text-sm font-medium text-[#1f1b19]"
              >
                <input
                  type="checkbox"
                  className="accent-apollo-bar size-4"
                  checked={checked.has(o)}
                  onChange={(e) => {
                    const next = new Set(checked);
                    if (e.target.checked) next.add(o);
                    else next.delete(o);
                    setChecked(next);
                    setTouched(true);
                    setDone(null);
                  }}
                />
                {o}
              </label>
              <button
                type="button"
                aria-label={`Move ${o} up`}
                className="text-muted-foreground hover:text-foreground rounded p-1.5 disabled:opacity-30"
                disabled={i === 0}
                onClick={() => move(i, -1)}
              >
                <ArrowUp className="size-4" aria-hidden />
              </button>
              <button
                type="button"
                aria-label={`Move ${o} down`}
                className="text-muted-foreground hover:text-foreground rounded p-1.5 disabled:opacity-30"
                disabled={i === order.length - 1}
                onClick={() => move(i, 1)}
              >
                <ArrowDown className="size-4" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      </fieldset>
      <p className="text-muted-foreground text-xs" data-testid="degree-preview">
        {checked.size === 0
          ? "Select at least one degree."
          : tooLong
            ? `Too long to display (${POSTNOMINAL_MAX} characters max). Select fewer degrees.`
            : `Shown as: ${preview}`}
        {hasPick && directory ? ` · Directory default: ${directory}` : ""}
      </p>

      {(dirty || hasPick || done) && (
        <div className="flex flex-wrap items-center gap-3">
          {dirty && (
            <Button
              size="sm"
              disabled={busy}
              onClick={() => post(picked, "Saved. The profile now shows these degrees.")}
            >
              Save
            </Button>
          )}
          {dirty && (
            <button
              type="button"
              className="text-[13px] text-[#5c574d] hover:underline"
              onClick={() => {
                setChecked(new Set(base));
                setOrder(arrange(base));
                setTouched(false);
              }}
            >
              Cancel
            </button>
          )}
          {hasPick && !dirty && (
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => post("", "Reverted to the directory default.")}
            >
              Use directory default
            </Button>
          )}
          {!dirty && done && (
            <span role="status" className="text-muted-foreground text-[13px]">
              {done}
            </span>
          )}
        </div>
      )}

      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}
