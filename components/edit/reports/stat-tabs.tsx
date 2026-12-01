"use client";

/**
 * A report's view tabs as stat tabs (reports 24, 25 and 27): the count large
 * over a short label, in a row above the results card on the page's own
 * ground. The tab is in the URL, so each is a link; the row is still a
 * tablist (arrow keys, Home and End move between tabs, only the open one is in
 * the Tab order) and the card under it is its `panelId` tabpanel.
 */
import Link from "next/link";

import { cn } from "@/lib/utils";

export type StatTab = { key: string; label: string; count: number | null; href: string; current: boolean; testId: string };

export function StatTabs({ tabs, panelId, label = "View results by" }: { tabs: readonly StatTab[]; panelId: string; label?: string }) {
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const all = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')];
    const i = all.indexOf(document.activeElement as HTMLElement);
    const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: all.length - 1 }[e.key];
    if (i < 0 || next === undefined) return;
    e.preventDefault();
    all[(next + all.length) % all.length]?.focus();
  };
  return (
    <div role="tablist" aria-label={label} onKeyDown={onKeyDown} className="border-apollo-border-strong flex gap-1 overflow-x-auto border-b print:hidden">
      {tabs.map((t) => (
        <Link
          key={t.key}
          href={t.href}
          role="tab"
          id={`${panelId}-tab-${t.key}`}
          aria-selected={t.current}
          aria-controls={panelId}
          aria-label={t.count === null ? t.label : `${t.label}, ${t.count.toLocaleString()}`}
          tabIndex={t.current ? 0 : -1}
          data-testid={t.testId}
          className={cn(
            // The underline is always 3px, so nothing shifts when the selection changes.
            "group -mb-px flex min-w-0 flex-1 flex-col border-b-[3px] px-5 pt-2 pb-3 text-left whitespace-nowrap no-underline sm:min-w-40 sm:flex-none",
            "focus-visible:outline-apollo-ring rounded-t-sm focus-visible:outline-2 focus-visible:-outline-offset-2",
            t.current ? "border-apollo-maroon" : "border-transparent",
          )}
        >
          <span className={cn("text-2xl leading-[1.2] font-medium tabular-nums", t.current ? "text-foreground" : "text-apollo-ink-2 group-hover:text-foreground")}>
            {t.count === null ? " " : t.count.toLocaleString()}
          </span>
          <span className={cn("text-sm", t.current ? "text-foreground font-medium" : "text-muted-foreground group-hover:text-foreground")}>{t.label}</span>
        </Link>
      ))}
    </div>
  );
}
