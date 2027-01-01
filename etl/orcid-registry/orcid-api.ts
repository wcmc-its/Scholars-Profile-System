/**
 * ORCID public API (v3.0) client for the registry sweep. Optional
 * client-credentials token (`ORCID_CLIENT_ID` + `ORCID_CLIENT_SECRET`, else
 * anonymous with one warning), ≤10 req/s, 3 retries on 429/5xx/network honouring
 * `Retry-After`, paged `expanded-search`, and a per-run cache for `/works` and
 * `/record` (etl/orcid-evidence). The token and client id are never logged.
 */
import {
  type ExpandedResult,
  type WorksResponse,
  type RecordResponse,
  OrcidHttpError,
  OrcidDeprecatedError,
  primaryFromRedirect,
} from "@/lib/orcid/api-types";
const PUB = "https://pub.orcid.org/v3.0";
const TOKEN_URL = "https://orcid.org/oauth/token";
const MIN_GAP_MS = 100;
const ROWS = 200;
const MAX_RETRIES = 3;
const RETRYABLE = new Set([408, 429, 500, 502, 503, 504]);

let token: string | null = null;
let lastRequestAt = 0;
const worksCache = new Map<string, Promise<WorksResponse>>();
const recordCache = new Map<string, Promise<RecordResponse>>();

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** Fetches a /read-public token when both env vars are set; otherwise runs anonymously. */
export async function initOrcidAuth(): Promise<void> {
  const id = process.env.ORCID_CLIENT_ID;
  const secret = process.env.ORCID_CLIENT_SECRET;
  if (!id || !secret) {
    console.warn(
      "ORCID_CLIENT_ID / ORCID_CLIENT_SECRET not set — querying pub.orcid.org anonymously (shared rate pool).",
    );
    return;
  }
  const resp = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: id,
      client_secret: secret,
      grant_type: "client_credentials",
      scope: "/read-public",
    }),
  });
  // A refused token must not stop the run: anonymous is slower, not wrong.
  if (!resp.ok) {
    console.warn(`ORCID token request failed (HTTP ${resp.status}) — querying anonymously.`);
    return;
  }
  token = ((await resp.json()) as { access_token: string }).access_token;
  console.log("ORCID: querying with a /read-public token (own rate limit).");
}

function retryAfterMs(resp: Response): number | null {
  const h = resp.headers.get("retry-after");
  if (!h) return null;
  const secs = Number(h);
  if (Number.isFinite(secs)) return secs * 1000;
  const at = Date.parse(h);
  return Number.isNaN(at) ? null : Math.max(0, at - Date.now());
}

async function orcidGet(url: string): Promise<unknown> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    const wait = lastRequestAt + MIN_GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);
    lastRequestAt = Date.now();
    let resp: Response;
    try {
      resp = await fetch(url, {
        headers: {
          Accept: "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        signal: AbortSignal.timeout(30_000),
        // A deprecated record redirects to its primary; following it silently
        // would credit the primary's data to the deprecated iD.
        redirect: "manual",
      });
    } catch (err) {
      lastErr = err; // network / DNS / timeout
      await sleep(1000 * 2 ** attempt);
      continue;
    }
    if (resp.ok) return resp.json();
    if (resp.status >= 300 && resp.status < 400) {
      const body = await resp.text().catch(() => "");
      const { deprecated, primary } = primaryFromRedirect(url, resp.headers.get("location"), body);
      throw new OrcidDeprecatedError(resp.status, url, deprecated, primary);
    }
    lastErr = new OrcidHttpError(resp.status, url);
    if (!RETRYABLE.has(resp.status)) throw lastErr;
    await sleep(Math.max(retryAfterMs(resp) ?? 0, 1000 * 2 ** attempt));
  }
  throw lastErr;
}

/** Every hit for a Solr query, paged 200 at a time until `start` reaches `num-found`,
 *  or until `maxResults` hits are in hand (the DOI search: a consortium paper can
 *  return thousands of co-authors; `numFound` still says how many there were). */
export async function expandedSearchAll(
  q: string,
  maxResults = Infinity,
): Promise<{ numFound: number; results: ExpandedResult[] }> {
  const results: ExpandedResult[] = [];
  let numFound = 0;
  for (let start = 0; (start === 0 || start < numFound) && results.length < maxResults; start += ROWS) {
    const page = (await orcidGet(
      `${PUB}/expanded-search/?q=${encodeURIComponent(q)}&start=${start}&rows=${ROWS}`,
    )) as { "num-found": number; "expanded-result": ExpandedResult[] | null };
    numFound = page["num-found"];
    // The live API returns `null`, not `[]`, when a page is empty.
    const hits = page["expanded-result"] ?? [];
    results.push(...hits);
    if (hits.length === 0) break;
  }
  return { numFound, results };
}

/** How many ORCID records carry this exact given + family name, the record asked
 *  about included: 1 = nobody else on ORCID spells their name this way. */
export async function nameCount(given: string, family: string): Promise<number> {
  const quote = (v: string) => `"${v.replace(/["\\]/g, " ").trim()}"`;
  const q = `given-names:${quote(given)} AND family-name:${quote(family)}`;
  const page = (await orcidGet(
    `${PUB}/expanded-search/?q=${encodeURIComponent(q)}&start=0&rows=1`,
  )) as { "num-found": number };
  return page["num-found"];
}

/** `/v3.0/{orcid}/works`, fetched once per run per iD. */
export function fetchWorks(orcid: string): Promise<WorksResponse> {
  let p = worksCache.get(orcid);
  if (!p) {
    p = orcidGet(`${PUB}/${orcid}/works`) as Promise<WorksResponse>;
    worksCache.set(orcid, p);
  }
  return p;
}

/** `/v3.0/{orcid}/record`, fetched once per run per iD (shared across scholars). */
export function fetchRecord(orcid: string): Promise<RecordResponse> {
  let p = recordCache.get(orcid);
  if (!p) {
    p = orcidGet(`${PUB}/${orcid}/record`) as Promise<RecordResponse>;
    recordCache.set(orcid, p);
  }
  return p;
}
