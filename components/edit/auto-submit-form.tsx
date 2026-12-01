"use client";

/**
 * A GET filter form that submits itself on every control change, so a page
 * whose filters are plain query params (`/edit/reports/7`) re-renders without
 * an Apply click. The `change` event bubbles from any checkbox / select /
 * radio inside to the form, which calls the native `requestSubmit()` — a full
 * navigation to the new query string, exactly what the Apply button did, so
 * the URL stays shareable and the server stays the scope boundary.
 *
 * Progressive enhancement: the caller renders its own submit button as
 * `children`; this island hides it once hydrated (`data-hydrated`) and a no-JS
 * visitor still gets the button. Nothing here reaches `@/lib/db`.
 *
 * While the next page loads, the form dims and says "Updating…" so a change
 * that redraws something off-screen still reads as working. `pageshow` clears
 * it when Back restores the page from the bfcache mid-submit.
 *
 * `keepScrollKey` (report 27's rail): the submit is a full page load, which
 * lands at the top. With a key the scroll position rides in sessionStorage
 * and is put back once the new page mounts, so ticking a filter far down the
 * rail leaves the reader there. Only this form's own submits keep it: a tab
 * or pager link still opens at the top. Without a key, as it always was.
 */
import { useEffect, useState, type FormEvent, type ReactNode } from "react";

import { cn } from "@/lib/utils";

export function AutoSubmitForm({
  action,
  className,
  children,
  keepScrollKey,
  ...rest
}: {
  action?: string;
  className?: string;
  children: ReactNode;
  /** Lets a control elsewhere on the page join the form (`form="<id>"`). */
  id?: string;
  "data-testid"?: string;
  /** A sessionStorage key: the page keeps its scroll position across a submit. */
  keepScrollKey?: string;
}) {
  const [hydrated, setHydrated] = useState(false);
  const [pending, setPending] = useState(false);
  useEffect(() => {
    setHydrated(true);
    const reset = (e: PageTransitionEvent) => {
      if (e.persisted) setPending(false);
    };
    window.addEventListener("pageshow", reset);
    return () => window.removeEventListener("pageshow", reset);
  }, []);
  useEffect(() => {
    if (!keepScrollKey) return;
    try {
      // Used once: a later visit by a link starts at the top.
      const y = Number(sessionStorage.getItem(keepScrollKey));
      sessionStorage.removeItem(keepScrollKey);
      if (y > 0) window.scrollTo(0, y);
    } catch {
      // No sessionStorage (private mode, disabled storage): the page starts at the top.
    }
    // Back from the bfcache after a submit: that submit's position is stale.
    const drop = (e: PageTransitionEvent) => {
      if (!e.persisted) return;
      try {
        sessionStorage.removeItem(keepScrollKey);
      } catch {
        // As above.
      }
    };
    window.addEventListener("pageshow", drop);
    return () => window.removeEventListener("pageshow", drop);
  }, [keepScrollKey]);
  const onSubmit = () => {
    setPending(true);
    if (!keepScrollKey) return;
    try {
      sessionStorage.setItem(keepScrollKey, String(window.scrollY));
    } catch {
      // As above.
    }
  };
  const onChange = (e: FormEvent<HTMLFormElement>) => {
    e.currentTarget.requestSubmit();
  };
  return (
    <form
      method="get"
      action={action}
      className={cn(className, "transition-opacity data-[pending=true]:opacity-60")}
      onChange={onChange}
      onSubmit={onSubmit}
      aria-busy={pending || undefined}
      data-hydrated={hydrated ? "true" : undefined}
      data-pending={pending ? "true" : undefined}
      {...rest}
    >
      {children}
      {pending && (
        <span role="status" className="text-muted-foreground text-sm">
          Updating…
        </span>
      )}
    </form>
  );
}
