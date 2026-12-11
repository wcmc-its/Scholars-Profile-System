"use client";

/**
 * A pulsing dot inside a `/edit/coi` tab link while its navigation is pending
 * (some tabs take seconds to query), so a click visibly registers.
 */
import { useLinkStatus } from "next/link";

export function CoiTabPending() {
  const { pending } = useLinkStatus();
  if (!pending) return null;
  return (
    <span
      role="status"
      aria-label="Loading"
      className="ml-1.5 inline-block size-1.5 animate-pulse rounded-full bg-current align-middle"
    />
  );
}
