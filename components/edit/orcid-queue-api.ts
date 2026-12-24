/**
 * ORCID queue client calls shared by the page and its Bulk review: the error
 * copy for each refusal code, and a POST helper for the per-item routes
 * (`undo`, `bulk-confirm`) that answer `{ results: [...] }`.
 */

export function errorMessage(status: number, code: string | undefined): string {
  if (code === "already_on_file") return "This iD is already on file for this scholar.";
  if (code === "on_file_differs")
    return "This scholar now has a different iD on file. Reload to see it as a possible error.";
  if (code === "on_file")
    return "This iD was confirmed by the scholar or a librarian. Remove it from the scholar's own editor.";
  if (code === "dismissed")
    return "This iD was removed by the scholar or marked Not this person, so it can't be confirmed here.";
  if (code === "state_changed")
    return "This scholar changed since the page loaded. Reload to see where they are now.";
  if (code === "held_by_other")
    return "Another scholar record already holds this iD. Remove it there first if it belongs here.";
  if (code === "on_linked_record")
    return "This person's record on the other campus already holds this iD, so it stays there.";
  if (code === "kept_on_cwid")
    return "This is the Cornell record of someone who also has a WCM record, where their iD is kept. Look up their CWID and decide it there.";
  if (code === "undo_expired")
    return "That decision is more than 15 minutes old. Change it from the scholar's own editor.";
  if (code === "not_your_decision")
    return "Only the person who made that decision can undo it.";
  if (code === "on_file_now")
    return "This person has an iD on file again, so the removed one can't be put back here.";
  if (code === "undo_unavailable")
    return "That Remove was made before Undo kept what to put back. Enter the iD on the person's profile.";
  if (code === "undo_not_ready")
    return "That decision isn't ready to undo yet. Try again in a moment.";
  if (code === "not_bulk_eligible")
    return "This scholar no longer qualifies for bulk confirm. Review them one at a time.";
  if (code === "other_not_in_queue")
    return "One of this scholar's other iDs left the queue since the page loaded. Reload and try again.";
  if (code === "confirmed_by_person")
    return "The person confirmed this iD themselves, so it can't be changed here.";
  if (code === "already_candidate") return "This iD is already in To review for this person.";
  if (code === "orcid_unavailable")
    return "ORCID did not answer just now, so nothing was added. Try again.";
  if (code === "name_differs")
    return "The name on this ORCID record differs from this person's, so the weekly run would not list it. Nothing was added.";
  if (code === "no_orcid_record")
    return "ORCID has no current record under this iD, so nothing was added.";
  if (code === "not_in_scope")
    return "This person is outside the units you administer, so you can't decide their iD.";
  if (code === "other_not_in_scope")
    return "The other person is outside the units you administer, so this needs a librarian.";
  if (code === "other_on_file")
    return "The other scholar already has an iD on file, so nothing was moved. Open them and decide there.";
  if (code === "other_linked_record")
    return "The other scholar is this same person's Cornell record, so the iD stays on their CWID.";
  if (code === "other_dismissed")
    return "This iD is ruled out for the other scholar, so it can't be moved to them.";
  if (code === "other_not_claimant")
    return "The other scholar is no longer a strong match for this iD. Reload to see where it stands.";
  if (status === 403)
    return "Only a superuser or a unit administrator, signed in as themselves, can decide this queue.";
  return "We couldn't record that. Please try again.";
}

/** POST to an ORCID queue route that answers `{ results: [...] }` per item. */
export async function postBatch<R extends { ok: boolean; code?: string }>(
  path: string,
  body: Record<string, unknown>,
): Promise<{ ok: true; results: R[] } | { ok: false; message: string }> {
  try {
    const res = await fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = (await res.json().catch(() => null)) as { results?: R[]; error?: string } | null;
    if (res.ok && data?.results) return { ok: true, results: data.results };
    return { ok: false, message: errorMessage(res.status, data?.error) };
  } catch {
    return { ok: false, message: "We couldn't record that. Please try again." };
  }
}
