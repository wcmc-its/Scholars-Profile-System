/**
 * ORCID's public API (pub.orcid.org v3.0) for the look-up's person card
 * (`ORCID_LOOKUP_SEARCH`). Server-only, anonymous, read-only.
 *
 * One attempt per call: 8 seconds, no retry, and no redirect followed (a
 * deprecated iD answers 3xx and names its primary; following it would show the
 * primary's record under the deprecated iD). The weekly runs' client
 * (`etl/orcid-registry/orcid-api.ts`) retries for minutes and keeps every
 * answer for the life of the process, which suits a batch and not a request;
 * only its types, error classes and the pure `primaryFromRedirect` are shared.
 *
 * `BoundedCache`: answers kept in memory for a short time, with a hard cap on
 * entries (the oldest is dropped). Per process; nothing is written anywhere.
 */
import {
  OrcidDeprecatedError,
  OrcidHttpError,
  primaryFromRedirect,
  type ExpandedResult,
  type RecordResponse,
} from "@/etl/orcid-registry/orcid-api";

const PUB = "https://pub.orcid.org/v3.0";
export const ORCID_TIMEOUT_MS = 8_000;

async function orcidGet(url: string): Promise<unknown> {
  const resp = await fetch(url, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(ORCID_TIMEOUT_MS),
    redirect: "manual",
  });
  if (resp.ok) return resp.json();
  if (resp.status >= 300 && resp.status < 400) {
    const body = await resp.text().catch(() => "");
    const { deprecated, primary } = primaryFromRedirect(url, resp.headers.get("location"), body);
    throw new OrcidDeprecatedError(resp.status, url, deprecated, primary);
  }
  throw new OrcidHttpError(resp.status, url);
}

/** The first `rows` hits of a Solr query, and how many ORCID found in all. */
export async function searchOrcid(
  q: string,
  rows: number,
): Promise<{ numFound: number; results: ExpandedResult[] }> {
  const page = (await orcidGet(
    `${PUB}/expanded-search/?q=${encodeURIComponent(q)}&start=0&rows=${rows}`,
  )) as { "num-found"?: number; "expanded-result"?: ExpandedResult[] | null };
  // The live API returns `null`, not `[]`, when nothing matches.
  return { numFound: page["num-found"] ?? 0, results: page["expanded-result"] ?? [] };
}

/** `/v3.0/{orcid}/record`. Throws `OrcidDeprecatedError` (3xx), `OrcidHttpError`
 *  (404 unknown, 409 deactivated or locked, 5xx) or the fetch error (timeout). */
export async function readOrcidRecord(orcid: string): Promise<RecordResponse> {
  // The iD becomes a path segment of the request. Callers normalise it first;
  // this refuses anything that is not exactly an iD, whoever calls.
  if (!/^\d{4}-\d{4}-\d{4}-\d{3}[\dX]$/.test(orcid)) throw new OrcidHttpError(404, orcid);
  return (await orcidGet(`${PUB}/${encodeURIComponent(orcid)}/record`)) as RecordResponse;
}

/** A small in-memory cache: entries expire after `ttlMs`, and at `max` entries
 *  the oldest is dropped. */
export class BoundedCache<V> {
  private readonly entries = new Map<string, { at: number; value: V }>();
  constructor(
    private readonly max: number,
    private readonly ttlMs: number,
  ) {}
  get(key: string): V | undefined {
    const e = this.entries.get(key);
    if (!e) return undefined;
    if (Date.now() - e.at >= this.ttlMs) {
      this.entries.delete(key);
      return undefined;
    }
    return e.value;
  }
  set(key: string, value: V): void {
    this.entries.delete(key);
    while (this.entries.size >= this.max) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
    this.entries.set(key, { at: Date.now(), value });
  }
  get size(): number {
    return this.entries.size;
  }
  clear(): void {
    this.entries.clear();
  }
}
