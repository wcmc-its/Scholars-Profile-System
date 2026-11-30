"use client";

/**
 * The phone filter sheet shared by the Profiles roster, report 8 and
 * `/edit/orcid-coverage`: below `lg` a "Filters" / "Filters (n)" trigger slides
 * the page's filter rail in from the left; the desktop rail (`hidden lg:block`
 * on the page) is untouched. `children` is the rail itself, so a server-rendered
 * `AutoSubmitForm` rail passes straight through. Radix mounts the content only
 * while open, but the hidden desktop copy is always in the DOM, so the caller
 * gives the sheet copy its own DOM ids (`idSuffix` on the report rails).
 *
 * `rememberKey` (report 27, Paul, 2026-11-30): a rail whose every change is a
 * full-page GET closes the sheet on each tick, since the page is loaded anew.
 * With a key the open state rides in sessionStorage and the sheet opens again
 * once the new page mounts, until the reader closes it. Read after mount, so
 * the server and the first client render agree. Without a key the sheet is as
 * it always was.
 */
import { useEffect, useState, type ReactNode } from "react";
import { SlidersHorizontal } from "lucide-react";

import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";

/** Tailwind's `lg`: from here up the trigger and the sheet are hidden. */
const DESKTOP = "(min-width: 1024px)";

export function FiltersSheet({
  activeCount,
  testId,
  rememberKey,
  children,
}: {
  /** Active filter selections; 0 shows a bare "Filters". */
  activeCount: number;
  /** The trigger's `data-testid`. */
  testId: string;
  /** A sessionStorage key: the sheet stays open across a full-page reload. */
  rememberKey?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!rememberKey) return;
    try {
      // Never on desktop, where the sheet's content is hidden and only its overlay would show.
      if (sessionStorage.getItem(rememberKey) === "1" && !window.matchMedia?.(DESKTOP).matches) setOpen(true);
    } catch {
      // No sessionStorage (private mode, disabled storage): the sheet just starts closed.
    }
  }, [rememberKey]);
  const onOpenChange = (next: boolean) => {
    setOpen(next);
    try {
      if (next) sessionStorage.setItem(rememberKey!, "1");
      else sessionStorage.removeItem(rememberKey!);
    } catch {
      // As above.
    }
  };
  return (
    <Sheet {...(rememberKey ? { open, onOpenChange } : {})}>
      <SheetTrigger
        className="border-apollo-border-strong bg-apollo-surface inline-flex h-9 items-center gap-2 rounded-md border px-3 text-sm lg:hidden"
        data-testid={testId}
      >
        <SlidersHorizontal className="size-4" aria-hidden />
        {activeCount ? `Filters (${activeCount})` : "Filters"}
      </SheetTrigger>
      <SheetContent side="left" className="bg-apollo-page gap-0 overflow-y-auto p-0 lg:hidden">
        <SheetHeader>
          <SheetTitle>Filters</SheetTitle>
        </SheetHeader>
        <div className="p-3">{children}</div>
      </SheetContent>
    </Sheet>
  );
}
