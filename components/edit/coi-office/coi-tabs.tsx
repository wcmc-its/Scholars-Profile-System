/**
 * The `/edit/coi` tab bar (Overview · Suggestions · Scholars). Links only; the
 * page decides which tabs this viewer gets (`tabs`) and refuses a tab it
 * leaves out, so hiding a tab here is never the boundary. Scrolls sideways
 * instead of clipping on a narrow screen.
 */
import Link from "next/link";

import { COI_TAB_LABEL, tabHref, type CoiTab } from "@/lib/edit/coi-office-params";
import { cn } from "@/lib/utils";

import { CoiTabPending } from "./coi-tab-pending";

export function CoiTabs({ active, tabs }: { active: CoiTab; tabs: readonly CoiTab[] }) {
  return (
    <nav
      aria-label="COI views"
      className="border-apollo-border-strong mb-3 flex gap-1 overflow-x-auto border-b"
      data-testid="coi-tabs"
    >
      {tabs.map((t) => (
        <Link
          key={t}
          href={tabHref(t)}
          aria-current={t === active ? "page" : undefined}
          className={cn(
            "-mb-px shrink-0 border-b-2 px-3 py-2 text-[13.5px] whitespace-nowrap",
            t === active
              ? "border-apollo-slate text-apollo-slate font-semibold"
              : "text-apollo-ink-2 hover:text-apollo-ink border-transparent",
          )}
        >
          {COI_TAB_LABEL[t]}
          <CoiTabPending />
        </Link>
      ))}
    </nav>
  );
}
