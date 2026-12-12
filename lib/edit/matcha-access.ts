/**
 * The Matcha write-side gate, shared by `POST /api/edit/matcha` and `POST /api/edit/matcha/export`.
 * `readEditRequest` strips the observer's synthetic read view, so `session.isObserver` is always
 * false here; ask the directory for the EFFECTIVE cwid (a superuser viewing as an observer sees
 * what the observer sees). An observer's own View-as overlay never reaches this:
 * `readEditRequest` refuses writes under it. External Affairs Communications is admitted while
 * `MATCHA_PURPOSES` is on, as is External Affairs Development.
 */
import { isFundraisingOnly } from "@/lib/auth/communications";
import { isObserver } from "@/lib/auth/observer";
import type { EditSession } from "@/lib/auth/superuser";
import {
  admitsMatchaCommunications,
  isMatchaPurposesEnabled,
  matchaPurposesFor,
  type MatchaPurposeAccess,
} from "@/lib/edit/matcha-purposes";

export async function canUseMatchaForWrite(session: EditSession): Promise<boolean> {
  return (
    session.isSuperuser ||
    session.isDeveloper === true ||
    admitsMatchaCommunications(session) ||
    (await isObserver(session.cwid))
  );
}

/** Grant Matcha (and the eligibility signals it asks for) is not a Communications surface: the
 *  page and nav never offer it, so the write route refuses it too. Same admission as Matcha minus
 *  the Communications grant. */
export async function canUseGrantMatchaForWrite(session: EditSession): Promise<boolean> {
  return session.isSuperuser || session.isDeveloper === true || (await isObserver(session.cwid));
}

/** `matchaPurposesFor` with the observer verdict asked of the directory (only when it could add
 *  anything), so the page and the write routes agree. A write session has it stripped; a read
 *  session never carries it for a sign-in that is also a comms steward (`withObserverView` leaves
 *  a real steward untouched), which every Communications grant holder is. */
export async function matchaAccessFor(session: EditSession): Promise<MatchaPurposeAccess> {
  const privileged = session.isSuperuser || session.isDeveloper === true;
  const observer = !privileged && (session.isObserver === true || (await isObserver(session.cwid)));
  const fundraisingOnly =
    !privileged && session.isCommunications === true && (await isFundraisingOnly(session.cwid));
  return matchaPurposesFor(
    { ...session, isObserver: observer, isFundraisingOnly: fundraisingOnly },
    isMatchaPurposesEnabled(),
  );
}
