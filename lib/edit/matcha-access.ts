/**
 * The Matcha write-side gate, shared by `POST /api/edit/matcha` and `POST /api/edit/matcha/export`.
 * `readEditRequest` strips the observer's synthetic read view, so `session.isObserver` is always
 * false here; ask the directory for the EFFECTIVE cwid (a superuser viewing as an observer sees
 * what the observer sees). An observer's own View-as overlay never reaches this:
 * `readEditRequest` refuses writes under it. External Affairs Communications is admitted while
 * `MATCHA_PURPOSES` is on.
 */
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

/** `matchaPurposesFor` for a write session, with the stripped observer verdict asked of the
 *  directory again (only when it could add anything). */
export async function matchaAccessForWrite(session: EditSession): Promise<MatchaPurposeAccess> {
  const privileged = session.isSuperuser || session.isDeveloper === true;
  return matchaPurposesFor(
    { ...session, isObserver: !privileged && (await isObserver(session.cwid)) },
    isMatchaPurposesEnabled(),
  );
}
