/**
 * "Is reciterdb's `authorship_review` ready for us?" Shared by the steps that read
 * it for ORCID work (`etl/orcid-authorship-impact`, and the `authorship_byline`
 * source of `etl/orcid-candidates`), so neither fails the nightly for a table,
 * column or grant that is not there yet. Kept apart from `index.ts`, which runs
 * its step on import.
 */
import type { PoolConnection } from "mariadb";

/** MySQL / MariaDB errors that mean "the source is not ready for us", not an outage:
 *  no such table (1146), unknown column (1054), SELECT denied on the table (1142)
 *  or on a column (1143). */
const NOT_READY_ERRNOS: ReadonlySet<number> = new Set([1146, 1054, 1142, 1143]);

/** Why the source cannot be read yet, or null when the error is something else
 *  (an outage, a timeout) and must propagate. Pure. */
export function sourceNotReadyReason(err: unknown): string | null {
  const errno = (err as { errno?: unknown } | null)?.errno;
  if (typeof errno !== "number" || !NOT_READY_ERRNOS.has(errno)) return null;
  return errno === 1146
    ? "authorship_review does not exist"
    : errno === 1054
      ? "authorship_review has no byline_orcid column, or lacks another column this step reads"
      : "SELECT on authorship_review is denied to the SPS reciterdb user";
}

/** Runs `read` when every one of `columns` is visible on `authorship_review`;
 *  otherwise, or when the read fails with a not-ready error, returns the reason. */
export async function readAuthorshipReview<T>(
  conn: PoolConnection,
  columns: readonly string[],
  read: () => Promise<T>,
): Promise<T | { notReady: string }> {
  try {
    // information_schema lists only columns the connected user may read, so an
    // absent table, an absent column and a missing grant all count short here.
    const [{ c }] = (await conn.query(
      `SELECT COUNT(*) AS c FROM information_schema.columns
        WHERE table_schema = DATABASE() AND table_name = 'authorship_review'
          AND column_name IN (${columns.map(() => "?").join(",")})`,
      [...columns],
    )) as Array<{ c: number | bigint }>;
    if (Number(c) < columns.length) {
      return {
        notReady: `authorship_review.${columns.join(" / ")} not visible (table or column absent, or no SELECT grant)`,
      };
    }
    return await read();
  } catch (err) {
    const notReady = sourceNotReadyReason(err);
    if (notReady === null) throw err;
    return { notReady };
  }
}
