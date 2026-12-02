/**
 * Who gets an ORCID invitation email on this run. Pure: `index.ts` loads the
 * rows and sends; this decides.
 *
 * A person gets one invite, then one reminder `REMINDER_DAYS` later if they
 * still have not connected, then nothing. Reminders that are due go first, then
 * invites in random order, so a capped first run is a random sample.
 */
export const REMINDER_DAYS = 30;
/** A profile this new opens the invite with a welcome line. */
export const NEW_ARRIVAL_DAYS = 30;

/** An eligible person: active, has an email, has not connected an iD. */
export type Candidate = {
  cwid: string;
  preferredName: string;
  email: string;
  orcid: string | null;
  /** With no iD on file: the one the Identifiers & profiles card offers, if any. */
  suggestedOrcid: string | null;
  slug: string;
  createdAt: Date;
};
export type PriorSend = { cwid: string; kind: string; sentAt: Date };
export type PlannedSend = Candidate & { kind: "invite" | "reminder"; newArrival: boolean };

const DAY_MS = 86_400_000;

export function planSends(
  candidates: readonly Candidate[],
  prior: readonly PriorSend[],
  optedOut: ReadonlySet<string>,
  opts: { now: Date; cap: number; allowlist: ReadonlySet<string> | null; random?: () => number },
): PlannedSend[] {
  const invitedAt = new Map<string, Date>();
  const reminded = new Set<string>();
  for (const s of prior) (s.kind === "invite" ? invitedAt.set(s.cwid, s.sentAt) : reminded.add(s.cwid));

  const random = opts.random ?? Math.random;
  const reminders: PlannedSend[] = [];
  const invites: { key: number; send: PlannedSend }[] = [];
  for (const c of candidates) {
    if (optedOut.has(c.cwid) || (opts.allowlist && !opts.allowlist.has(c.cwid))) continue;
    const invited = invitedAt.get(c.cwid);
    if (!invited) {
      const newArrival = opts.now.getTime() - c.createdAt.getTime() < NEW_ARRIVAL_DAYS * DAY_MS;
      invites.push({ key: random(), send: { ...c, kind: "invite", newArrival } });
    } else if (!reminded.has(c.cwid) && opts.now.getTime() - invited.getTime() >= REMINDER_DAYS * DAY_MS) {
      reminders.push({ ...c, kind: "reminder", newArrival: false });
    }
  }
  invites.sort((a, b) => a.key - b.key);
  return [...reminders, ...invites.map((i) => i.send)].slice(0, Math.max(0, opts.cap));
}

/** Comma- or space-separated CWIDs; null when the value is empty (no allowlist). */
export function parseAllowlist(raw: string | undefined): Set<string> | null {
  const ids = (raw ?? "").split(/[\s,]+/).filter(Boolean);
  return ids.length ? new Set(ids) : null;
}
