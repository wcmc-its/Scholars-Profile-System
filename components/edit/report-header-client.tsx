"use client";

/**
 * The client half of `ReportHeader`: "About this report", a link under the
 * definition line that opens a right-side drawer (report header standard,
 * 2026-12-02). The drawer is not modal: there is no overlay, the report
 * behind it stays usable (it is reference text read against the numbers), and
 * a press on the page leaves it open. Escape or its × closes it and focus
 * returns to the link. A link to `#about` anywhere on the page opens it.
 */
import * as React from "react";
import { Info } from "lucide-react";

import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";

export function ReportAboutSheet({ title, children }: { title: string; children: React.ReactNode }) {
  const [open, setOpen] = React.useState(false);
  React.useEffect(() => {
    const sync = () => {
      if (window.location.hash === "#about") setOpen(true);
    };
    sync();
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);
  return (
    <Sheet open={open} onOpenChange={setOpen} modal={false}>
      <SheetTrigger asChild>
        <button
          type="button"
          className="text-apollo-slate inline-flex min-h-9 items-center gap-1.5 text-sm font-medium hover:underline print:hidden"
          data-testid="report-about-toggle"
        >
          <Info className="size-[15px]" aria-hidden />
          About this report
        </button>
      </SheetTrigger>
      <SheetContent
        className="gap-0 overflow-y-auto sm:max-w-[480px]"
        aria-describedby={undefined}
        onInteractOutside={(e) => e.preventDefault()}
        data-testid="report-description"
      >
        <SheetHeader className="gap-1 p-6 pr-12">
          <span className="text-muted-foreground text-xs font-medium tracking-[0.05em] uppercase">About this report</span>
          <SheetTitle className="text-[22px] leading-[1.2] font-semibold">{title}</SheetTitle>
        </SheetHeader>
        <div className="flex flex-col gap-5 p-6 text-sm">{children}</div>
      </SheetContent>
    </Sheet>
  );
}
