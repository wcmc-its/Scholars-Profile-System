/**
 * The "News mentions" attribute panel — the scholar's own curation of the WCM
 * Research news articles that mention them (scraped by etl/news; attached by the
 * VIVO cwid link or a comms-queue-confirmed prose name match).
 *
 * Unlike the read-only CTL technologies mirror, this is interactive: each row
 * can be hidden from the public profile (showOnProfile) or marked "Not me" to
 * remove a wrong attribution (status → rejected). Both POST /api/edit/news-mention,
 * which re-enforces `authorizeOverviewWrite`, so an unauthorized write 403s.
 * Approving a PENDING name-match is NOT here — that is the comms /edit/news-queue.
 *
 * Rendered only when the loader populated `ctx.news` (NEWS_MENTIONS_SECTION on AND
 * the scholar has ≥1 published mention), so an empty panel is never reached.
 */
"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EditPanel } from "@/components/edit/edit-panel";
import type { EditContextNews } from "@/lib/api/edit-context";

export type NewsEditCardProps = {
  /** The scholar a story is added to ("Add a story"); hide/show/Not me derive
   *  the owner from the row. */
  cwid: string;
  mode: "self" | "superuser";
  scholarName: string;
  news: ReadonlyArray<EditContextNews>;
  /** "clips" = the Media highlights panel: press clips, outlet shown. */
  variant?: "news" | "clips";
};

/** Each story's lead followed by its copies; stories keep their order. A copy
 *  whose lead is absent stands on its own. */
function storyOrder(news: ReadonlyArray<EditContextNews>): EditContextNews[] {
  const ids = new Set(news.map((n) => n.id));
  const isCopy = (n: EditContextNews) => n.duplicateOf !== null && ids.has(n.duplicateOf);
  return news.filter((n) => !isCopy(n)).flatMap((lead) => [lead, ...news.filter((n) => isCopy(n) && n.duplicateOf === lead.id)]);
}

/** ISO YYYY-MM-DD → "July 16, 2026" in UTC (deterministic). */
function formatDate(iso: string | null): string | null {
  if (!iso) return null;
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
}

export function NewsEditCard({ cwid, mode, scholarName, news, variant = "news" }: NewsEditCardProps) {
  const clips = variant === "clips";
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const who = mode === "superuser" ? scholarName : "you";

  async function act(id: string, action: "hide" | "show" | "reject") {
    setError(null);
    setBusyId(id);
    try {
      const res = await fetch("/api/edit/news-mention", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action, id }),
      });
      if (!res.ok) {
        setError("We couldn't update this mention. Please try again.");
        return;
      }
      // The /edit page is force-dynamic; a refresh re-reads the mention state.
      startTransition(() => router.refresh());
    } catch {
      setError("We couldn't update this mention. Please try again.");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <EditPanel
      slot={clips ? "media-highlights-panel" : "news-panel"}
      heading={clips ? "Media highlights" : "News mentions"}
      description={
        clips
          ? `Press coverage that mentions ${who}, from External Affairs' "WCM in the News" digest and reviewed before it appears, plus stories added here. Hide one you'd rather not show on the profile, or use "Not me" to remove a wrong attribution.`
          : `WCM Research news articles that mention ${who}, from the newsroom, plus stories added here. Hide one you'd rather not show on the profile, or use "Not me" to remove a wrong attribution.`
      }
    >
      {news.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          {clips ? "No media highlights on file." : "No news mentions on file."}
        </p>
      ) : (
        <ul className="divide-apollo-border divide-y" data-slot="news-list">
          {storyOrder(news).map((n) => {
            // A copy of a story (story grouping) sits indented under its lead.
            const copy = clips && n.duplicateOf !== null && news.some((x) => x.id === n.duplicateOf);
            const date = formatDate(n.publishedAt);
            const busy = pending && busyId === n.id;
            return (
              <li
                key={n.id}
                className={`flex items-start justify-between gap-3 py-3${copy ? " pl-6" : ""}`}
                data-testid={`news-row-${n.id}`}
              >
                <div className="min-w-0">
                  <a
                    href={n.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-[14px] font-medium text-[var(--color-accent-slate)] underline-offset-4 hover:underline"
                  >
                    {n.title}
                  </a>
                  <p className="text-muted-foreground text-xs">
                    {copy ? "Also ran in " : ""}
                    {clips && n.outlet ? `${n.outlet} · ` : ""}
                    {date ?? "Undated"}
                    {!n.showOnProfile ? " · Hidden from profile" : ""}
                  </p>
                </div>
                <div className="flex flex-none gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => act(n.id, n.showOnProfile ? "hide" : "show")}
                  >
                    {n.showOnProfile ? "Hide" : "Show"}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => act(n.id, "reject")}
                    title="This article isn't about me — remove it"
                  >
                    Not me
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {error && (
        <p className="text-destructive text-sm" role="alert">
          {error}
        </p>
      )}
      <AddStoryForm cwid={cwid} clips={clips} onAdded={() => startTransition(() => router.refresh())} />
    </EditPanel>
  );
}

const ADD_ERRORS: Record<string, string> = {
  story_exists: "This link is already on the profile.",
  story_rejected: "This link was marked \u201cNot me\u201d for this person, so it can't be added back here.",
  invalid_url: "Enter the full link, starting with https://.",
  invalid_title: "Enter the story's title.",
  invalid_date: "Enter the date the story ran.",
  invalid_outlet: "Enter the outlet name.",
};

/** "Add a story": a story the feeds missed (a newsletter item), published at once.
 *  The panel decides the kind: Media highlights adds press (outlet required),
 *  News mentions adds a Weill Cornell story (no outlet). */
function AddStoryForm({ cwid, clips, onAdded }: { cwid: string; clips: boolean; onAdded: () => void }) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [f, setF] = useState({ url: "", title: "", outlet: "", date: "" });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });

  if (!open) {
    return (
      <div className="pt-3">
        <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
          Add a story
        </Button>
      </div>
    );
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      const res = await fetch("/api/edit/news-mention", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "add", cwid, ...f, outlet: clips ? f.outlet : undefined }),
      });
      if (!res.ok) {
        const j = (await res.json().catch(() => null)) as { error?: string } | null;
        setError(ADD_ERRORS[j?.error ?? ""] ?? "We couldn't add this story. Please try again.");
        return;
      }
      setF({ url: "", title: "", outlet: "", date: "" });
      setOpen(false);
      onAdded();
    } catch {
      setError("We couldn't add this story. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  const field = "grid gap-1 text-sm";
  return (
    <form onSubmit={save} className="border-apollo-border mt-3 grid gap-3 border-t pt-3" data-slot="add-story">
      <p className="text-muted-foreground text-xs">
        {clips
          ? "Press coverage the digest missed. It appears on the profile right away."
          : "A Weill Cornell story the newsroom feed missed, such as a blog post, podcast or newsletter item. It appears on the profile right away."}
      </p>
      <label className={field}>
        Link
        <Input type="url" required value={f.url} onChange={set("url")} placeholder="https://" />
      </label>
      <label className={field}>
        Title
        <Input required value={f.title} onChange={set("title")} />
      </label>
      {clips && (
        <label className={field}>
          Outlet
          <Input required value={f.outlet} onChange={set("outlet")} placeholder="e.g. CBC Radio" />
        </label>
      )}
      <label className={field}>
        Date
        <Input type="date" required value={f.date} onChange={set("date")} className="w-44" />
      </label>
      {error && (
        <p className="text-destructive text-sm" role="alert">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={saving}>
          {saving ? "Adding\u2026" : "Add story"}
        </Button>
        <Button type="button" variant="outline" size="sm" disabled={saving} onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
