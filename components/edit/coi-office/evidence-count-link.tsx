"use client";

/**
 * The Papers count on a Suggestions row. Following a fragment link scrolls to
 * the evidence `<details>` but does not open it, so the click opens it first
 * (counts must open the list they count). Without JS the link still scrolls
 * to the evidence, whose summary opens it.
 */
import type { MouseEvent, ReactNode } from "react";

export function EvidenceCountLink({
  targetId,
  children,
}: {
  targetId: string;
  children: ReactNode;
}) {
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    const el = document.getElementById(targetId);
    if (!(el instanceof HTMLDetailsElement)) return;
    e.preventDefault();
    el.open = true;
    el.scrollIntoView({ block: "nearest" });
    el.querySelector("summary")?.focus();
  };
  return (
    <a
      href={`#${targetId}`}
      onClick={onClick}
      aria-controls={targetId}
      title="Show the papers"
      className="text-apollo-slate font-semibold hover:underline"
      data-testid="coi-evidence-count"
    >
      {children}
    </a>
  );
}
