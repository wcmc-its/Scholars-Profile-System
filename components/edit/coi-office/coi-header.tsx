/**
 * The shared header of every `/edit/coi` tab, in the report header's shape
 * (`components/edit/report-header.tsx`): eyebrow, large title, the tab's
 * download at the right. The tab bar comes next and the tab's own note sits
 * UNDER it, so the tabs stay put however long a note runs.
 */
import type { ReactNode } from "react";

export function CoiHeader({
  nav,
  note,
  aside,
}: {
  nav: ReactNode;
  note: ReactNode;
  aside?: ReactNode;
}) {
  return (
    <>
      <div className="text-muted-foreground mb-1.5 text-xs font-medium tracking-[.08em] uppercase">
        Insights
      </div>
      <div className="mb-4 flex min-h-9 flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <h1 className="m-0 text-[30px] leading-[1.2] font-semibold tracking-[-0.01em]">COI</h1>
        {aside && <div className="ml-auto print:hidden">{aside}</div>}
      </div>
      {nav}
      <p className="text-muted-foreground mb-6 max-w-[86ch] text-sm" data-testid="coi-tab-note">
        {note}
      </p>
    </>
  );
}
