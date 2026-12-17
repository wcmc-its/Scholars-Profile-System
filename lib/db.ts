import { PrismaMariaDb } from "@prisma/adapter-mariadb";
import { PrismaClient } from "@/lib/generated/prisma/client";
import { mariadbPoolConfig, withMariadbPoolParams } from "@/lib/db-url";

declare global {
  var __prismaWrite: PrismaClient | undefined;
  var __prismaRead: PrismaClient | undefined;
}

/**
 * Build a PrismaClient. The adapter is constructed eagerly but does NOT open a
 * connection — connections are lazily established on the first query. This
 * matters during `next build`, when route modules are imported to collect page
 * metadata: that import path must not require DATABASE_URL to be set.
 *
 * Missing-DATABASE_URL errors surface at query time instead, which only
 * happens when an actual request hits a route that talks to the DB.
 */
/**
 * INTERNAL-ONLY columns, left out of every Prisma read unless the query asks
 * for them by name (`select`, or `omit: { inVivo: false }`). Raw SQL is not
 * covered: a `$queryRaw` that names these columns is a deliberate read. The T0 substage
 * labels say who works in living animals, which Scholars hides from external
 * viewers, so the default has to be "not returned": a public route that reads
 * a whole publication row must not pick them up by accident.
 */
const SUBSTAGE_OMIT = {
  inVivo: true,
  therapeuticIntervention: true,
  substageConfidence: true,
} as const;

function createPrismaClient(url: string): PrismaClient {
  // DB_TLS=on swaps the URL for a PoolConfig carrying verified TLS settings
  // (lib/db-tls.ts); off, the URL passes through unchanged.
  const adapter = new PrismaMariaDb(mariadbPoolConfig(url));
  // Typed as the plain client on purpose: the omit-aware type is not assignable
  // to the `Pick<PrismaClient, ...>` parameters used across lib/ and scripts/.
  // The cost is that a default read is typed as carrying these three fields
  // while at runtime they are absent (undefined). That fails closed.
  return new PrismaClient({
    adapter,
    omit: {
      publication: SUBSTAGE_OMIT,
      areaSignalText: SUBSTAGE_OMIT,
      // Report 26's nightly copy of the publication labels (no confidence column).
      translationalPortfolioAuthorPub: { inVivo: true, therapeuticIntervention: true },
    },
  }) as unknown as PrismaClient;
}

const PLACEHOLDER_URL = "mysql://_unset:_unset@localhost:3306/_unset";

const writeUrl = withMariadbPoolParams(process.env.DATABASE_URL ?? PLACEHOLDER_URL);
// The reader endpoint is optional: an unset DATABASE_URL_RO collapses reads
// onto the writer — the supported single-endpoint posture (B16 / #115).
const readUrl = process.env.DATABASE_URL_RO
  ? withMariadbPoolParams(process.env.DATABASE_URL_RO)
  : writeUrl;
const splitEnabled = readUrl !== writeUrl;

// One client pair per PROCESS, in every environment -- not just across dev
// hot-reloads. The production Turbopack build inlines this module into several
// server chunks (4 on 12-16: three RSC + one SSR), and each copy runs this file
// on its own. With the cache gated to dev, every copy opened its own 15-wide
// pools: 39 idle reader connections per app task, ~156 on the prod reader, and
// sps-aurora-connections-prod stuck in ALARM from 11-18 (Turbopack, #3372).
const writeClient = globalThis.__prismaWrite ?? createPrismaClient(writeUrl);
const readClient = splitEnabled
  ? (globalThis.__prismaRead ?? createPrismaClient(readUrl))
  : writeClient;

globalThis.__prismaWrite = writeClient;
globalThis.__prismaRead = readClient;

/**
 * Reader/writer-split Prisma access (B16 / #115).
 *
 *   db.write — Aurora writer endpoint. Mutations, ETL, seed, migrations.
 *   db.read  — Aurora reader endpoint; route handlers + server components.
 *              Falls back to the writer when DATABASE_URL_RO is unset, in
 *              which case db.read and db.write are the same client (one pool).
 */
export const db = { read: readClient, write: writeClient } as const;

/**
 * Close every distinct pool. Long-running scripts (ETL entrypoints) must call
 * this rather than `db.write.$disconnect()`: when DATABASE_URL_RO is set,
 * `db.read` is a second client whose mariadb pool keeps the event loop alive,
 * so the process hangs after main() resolves instead of exiting. The Set
 * collapses to a single $disconnect on the unsplit (reader-falls-back) posture.
 */
export async function disconnect(): Promise<void> {
  await Promise.all([...new Set([db.write, db.read])].map((c) => c.$disconnect()));
}

/**
 * @deprecated Use `db.read` for queries or `db.write` for mutations.
 *
 * Alias of `db.read`, retained so reader call sites can migrate incrementally.
 * New code must import `db`; ETL/seed/scripts must write through `db.write`.
 */
export const prisma = readClient;
