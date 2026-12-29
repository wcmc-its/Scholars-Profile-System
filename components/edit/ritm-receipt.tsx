import { ExternalLink } from "lucide-react";

/** The myHelpdesk request number after a ServiceNow filing (#520), shared by both request dialogs. */
export function RitmReceipt({ ritm, ritmUrl }: { ritm: string; ritmUrl: string | null }) {
  const today = new Date().toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
  return (
    <>
      <div className="border-apollo-border-strong bg-apollo-surface-2 flex flex-wrap items-baseline gap-x-3 gap-y-1.5 rounded-lg border px-4 py-3.5">
        {ritmUrl ? (
          <a
            href={ritmUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-apollo-slate inline-flex items-center gap-1 text-[15px] font-semibold hover:underline"
          >
            {ritm}
            <ExternalLink aria-hidden="true" className="size-3.5" />
          </a>
        ) : (
          <strong className="text-[15px]">{ritm}</strong>
        )}
        <span className="text-sm">Submitted to myHelpdesk on {today}.</span>
      </div>
      <p className="text-muted-foreground text-sm leading-relaxed">
        ITS will email you this request number now, and again if they comment or when the request
        is done.
      </p>
    </>
  );
}
