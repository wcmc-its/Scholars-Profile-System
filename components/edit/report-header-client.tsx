"use client";

/**
 * The client half of `ReportHeader`'s compact title row (`compact`, report 27
 * only, 2026-11-29): the "About" toggle beside "Report N", which shows and
 * hides the report's description under the subtitle, and the ⋯ menu at the
 * right, which holds the access badge, "Edit details" and whatever the body
 * adds (report 27's list of export sheets).
 *
 * The menu is a disclosure, not an ARIA menu: it holds a popover trigger, a
 * sheet trigger and plain text, which a `role="menu"` may not. Its panel stays
 * mounted while closed (`hidden`), so the details sheet it holds keeps its
 * state and stays open when the panel closes behind it. A press inside the
 * panel, or inside a popover or sheet opened from it (React events bubble out
 * of portals, DOM events do not), keeps it open; any other press closes it,
 * and so does focus moving anywhere else (Tab past its last item), by the same
 * test. Escape closes it from the trigger or the panel and returns focus to the
 * trigger; an Escape inside a popover or sheet opened from it closes only that.
 * The panel takes focus itself (`tabIndex={-1}`), so a click on its plain text
 * leaves focus in it and Escape still works.
 *
 * Without a script the ⋯ button does nothing, so it is hidden (`noscript:`)
 * and `fallback` (what of the panel needs no script: report 27's list of
 * export sheets) shows in a native `<details>` in its place, as it did before
 * the menu. `<noscript>` content is server HTML only: React does not render it
 * in the browser.
 */
import * as React from "react";

import { cn } from "@/lib/utils";

type About = { open: boolean; toggle: () => void; id: string };
const AboutContext = React.createContext<About | null>(null);

/** Wraps the compact header: the toggle and the panel share its state. */
export function ReportAbout({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = React.useState(false);
  const id = React.useId();
  const value = React.useMemo(() => ({ open, toggle: () => setOpen((v) => !v), id }), [open, id]);
  return <AboutContext.Provider value={value}>{children}</AboutContext.Provider>;
}

/** "About": a text button that shows and hides the description. Without a
 *  script the description shows and the button does not (`noscript:`). */
export function ReportAboutToggle() {
  const about = React.useContext(AboutContext);
  if (!about) return null;
  return (
    <button
      type="button"
      aria-expanded={about.open}
      aria-controls={about.id}
      onClick={about.toggle}
      className="text-apollo-slate hover:underline noscript:hidden"
      data-testid="report-about-toggle"
    >
      About
    </button>
  );
}

/** The description, hidden until "About" opens it. */
export function ReportAboutPanel({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  const about = React.useContext(AboutContext);
  return (
    <div
      id={about?.id}
      className={cn(className, about?.open ? "block" : "hidden noscript:block")}
      data-testid="report-description"
    >
      {children}
    </div>
  );
}

const TRIGGER =
  "hover:bg-apollo-surface-2 border-apollo-border flex size-8 items-center justify-center rounded-md border text-lg leading-none";
const PANEL =
  "bg-background border-apollo-border absolute top-full right-0 z-20 mt-1 flex w-72 flex-col gap-2.5 rounded-md border p-3 text-left text-sm shadow-md";

/** The ⋯ button and its panel. */
export function ReportHeaderMenu({ children, fallback }: { children: React.ReactNode; fallback?: React.ReactNode }) {
  const [open, setOpen] = React.useState(false);
  const id = React.useId();
  const trigger = React.useRef<HTMLButtonElement>(null);
  const panel = React.useRef<HTMLDivElement>(null);
  /** Set by a press or a focus anywhere in the menu's React tree, portals included. */
  const inside = React.useRef(false);

  React.useEffect(() => {
    if (!open) return;
    inside.current = false;
    // The document hears a press or a focus after React's root has, so
    // `inside` is set by then.
    const onOutside = () => {
      const was = inside.current;
      inside.current = false;
      if (!was) setOpen(false);
    };
    document.addEventListener("pointerdown", onOutside);
    document.addEventListener("focusin", onOutside);
    return () => {
      document.removeEventListener("pointerdown", onOutside);
      document.removeEventListener("focusin", onOutside);
    };
  }, [open]);
  const markInside = () => {
    inside.current = true;
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== "Escape" || !open) return;
    const t = e.target as Node;
    // An Escape from a popover or sheet opened here is theirs.
    if (!(trigger.current?.contains(t) || panel.current?.contains(t))) return;
    e.stopPropagation();
    setOpen(false);
    trigger.current?.focus();
  };

  return (
    <div
      className="relative"
      onPointerDownCapture={markInside}
      onFocusCapture={markInside}
      onKeyDown={onKeyDown}
      data-testid="report-header-menu"
    >
      <button
        ref={trigger}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={id}
        aria-label="More report actions"
        onClick={() => setOpen((v) => !v)}
        className={`${TRIGGER} noscript:hidden`}
        data-testid="report-header-menu-trigger"
      >
        <span aria-hidden>⋯</span>
      </button>
      <div
        ref={panel}
        id={id}
        role="dialog"
        aria-label="Report actions"
        tabIndex={-1}
        hidden={!open}
        className={`${PANEL} outline-none`}
        data-testid="report-header-menu-panel"
      >
        {children}
      </div>
      {fallback && (
        <noscript>
          <details className="relative">
            <summary className={`${TRIGGER} cursor-pointer list-none [&::-webkit-details-marker]:hidden`} aria-label="More report actions">
              <span aria-hidden>⋯</span>
            </summary>
            <div className={PANEL}>{fallback}</div>
          </details>
        </noscript>
      )}
    </div>
  );
}
