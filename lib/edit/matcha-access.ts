/**
 * The Matcha write-side gate, shared by `POST /api/edit/matcha` and `POST /api/edit/matcha/export`.
 * `readEditRequest` strips the observer's synthetic read view, so `session.isObserver` is always
 * false here; ask the directory for the EFFECTIVE cwid (a superuser viewing as an observer sees
 * what the observer sees). An observer's own View-as overlay never reaches this:
 * `readEditRequest` refuses writes under it. External Affairs Communications is admitted while
 * `MATCHA_PURPOSES` is on, as is External Affairs Development, and so is a unit administrator while
 * `MATCHA_UNIT_ADMINS` is on too (never to Grant Matcha).
 */
import { isFundraisingOnly } from "@/lib/auth/communications";
import { isObserver } from "@/lib/auth/observer";
import type { EditSession } from "@/lib/auth/superuser";
import { holdsUnitAdminGrant } from "@/lib/auth/unit-admin";
import {
  admitsMatchaCommunications,
  admitsMatchaUnitAdmin,
  isMatchaPurposesEnabled,
  isMatchaUnitAdminsEnabled,
  matchaPurposesFor,
  type MatchaPurposeAccess,
} from "@/lib/edit/matcha-purposes";

/**
 * The session with the Matcha verdicts `EditSession` does not carry: `isUnitAdmin` (any
 * `unit_admin` grant), asked of the DB only while `MATCHA_PURPOSES` and `MATCHA_UNIT_ADMINS` are on
 * and the sign-in is not already privileged. For a unit administrator it also asks the directory
 * for the observer, which a write session has stripped, so an observer who administers a unit
 * keeps every purpose on the write routes as on the page. Pass the result to the Matcha predicates
 * (`canOpenMatcha`, `matchaPurposesFor`, `canWriteMatchaBriefs`) only, never to another gate.
 * Fail-closed.
 */
export async function withMatchaVerdicts(
  session: EditSession,
): Promise<EditSession & { isUnitAdmin: boolean }> {
  const asked =
    !session.isSuperuser &&
    session.isDeveloper !== true &&
    isMatchaPurposesEnabled() &&
    isMatchaUnitAdminsEnabled();
  const isUnitAdmin = asked && (await holdsUnitAdminGrant(session.cwid));
  if (!isUnitAdmin || session.isObserver === true) return { ...session, isUnitAdmin };
  return { ...session, isUnitAdmin, isObserver: await isObserver(session.cwid) };
}

export async function canUseMatchaForWrite(session: EditSession): Promise<boolean> {
  return (
    session.isSuperuser ||
    session.isDeveloper === true ||
    admitsMatchaCommunications(session) ||
    (await isObserver(session.cwid)) ||
    admitsMatchaUnitAdmin(await withMatchaVerdicts(session))
  );
}

/** Grant Matcha (and the eligibility signals it asks for) is not a Communications or unit
 *  administrator surface: the page and nav never offer it, so the write route refuses it too. Same
 *  admission as Matcha minus the Communications grant and the unit administrator. */
export async function canUseGrantMatchaForWrite(session: EditSession): Promise<boolean> {
  return session.isSuperuser || session.isDeveloper === true || (await isObserver(session.cwid));
}

/** `matchaPurposesFor` with the observer verdict asked of the directory (only when it could add
 *  anything), so the page and the write routes agree. A write session has it stripped; a read
 *  session never carries it for a sign-in that is also a comms steward (`withObserverView` leaves
 *  a real steward untouched), which every Communications grant holder is. */
export async function matchaAccessFor(session: EditSession): Promise<MatchaPurposeAccess> {
  const privileged = session.isSuperuser || session.isDeveloper === true;
  const signIn = await withMatchaVerdicts(session);
  const observer = !privileged && (signIn.isObserver === true || (await isObserver(session.cwid)));
  const fundraisingOnly =
    !privileged && session.isCommunications === true && (await isFundraisingOnly(session.cwid));
  return matchaPurposesFor(
    { ...signIn, isObserver: observer, isFundraisingOnly: fundraisingOnly },
    isMatchaPurposesEnabled(),
  );
}
