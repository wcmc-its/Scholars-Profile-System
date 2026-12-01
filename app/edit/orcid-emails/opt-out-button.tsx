"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";

/** Stop / resume ORCID invitation emails for the signed-in person. */
export function OptOutButton({ initialOptedOut }: { initialOptedOut: boolean }) {
  const [optedOut, setOptedOut] = useState(initialOptedOut);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  async function set(next: boolean) {
    setBusy(true);
    setError(false);
    try {
      const res = await fetch("/api/edit/orcid/email-optout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ optOut: next }),
      });
      if (!res.ok) throw new Error(String(res.status));
      setOptedOut(next);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      <p role="status">
        {optedOut
          ? "You won't get emails from Scholars asking you to connect your ORCID iD."
          : "Scholars may email you once, and remind you once, to connect your ORCID iD."}
      </p>
      <Button disabled={busy} variant={optedOut ? "outline" : "default"} onClick={() => set(!optedOut)}>
        {optedOut ? "Email me about this after all" : "Don't email me about this"}
      </Button>
      {error ? (
        <p role="alert" className="text-sm text-red-700">
          That didn&apos;t save. Try again.
        </p>
      ) : null}
    </div>
  );
}
