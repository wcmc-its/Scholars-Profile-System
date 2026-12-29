/**
 * ServiceNow "Scholar Profile Request" client (#520). `POST /api/edit/request-change`
 * files an ITS Support request here as a catalog item (RITM) instead of an email.
 *
 * Env (all from `scholars/<env>/servicenow-api`, except the flag):
 *   REQUEST_CHANGE_SERVICENOW=on   kill switch; off → the route behaves as before
 *   SERVICENOW_BASE                instance origin, https://<instance>.service-now.com
 *   SERVICENOW_CLIENT_ID / _SECRET OAuth client-credentials pair
 *
 * Every request carries an `external_id`; ServiceNow returns the original ticket for a
 * repeat, so a create that times out or fails server-side is retried once. Any
 * failure after that throws and the route hands the user back to the pre-filled email.
 */

/** The API's cap on `details` (Submission Guide § 7). */
export const SERVICENOW_DETAILS_MAX = 4000;
/** Token + two create attempts: 5 + 10 + 10s, under CloudFront's 30s cut-off. */
const TOKEN_TIMEOUT_MS = 5_000;
const CREATE_TIMEOUT_MS = 10_000;
const STATUS_TIMEOUT_MS = 10_000;

export type ServiceNowConfig = { base: string; clientId: string; clientSecret: string };

/** The config, or null when the flag is off. On but unusable is logged, because
 *  the user-visible result (the pre-filled email) looks the same as off. */
export function serviceNowConfig(
  env: Record<string, string | undefined> = process.env,
): ServiceNowConfig | null {
  if (env.REQUEST_CHANGE_SERVICENOW !== "on") return null;
  const base = env.SERVICENOW_BASE?.replace(/\/+$/, "");
  const clientId = env.SERVICENOW_CLIENT_ID;
  const clientSecret = env.SERVICENOW_CLIENT_SECRET;
  // The client secret is POSTed to `base`; never to anything but a ServiceNow instance.
  const baseOk = /^https:\/\/[a-z0-9-]+\.service-now\.com$/.test(base ?? "");
  if (!base || !baseOk || !clientId || !clientSecret) {
    console.error(JSON.stringify({ event: "servicenow_misconfigured", base_ok: baseOk }));
    return null;
  }
  return { base, clientId, clientSecret };
}

export type ScholarProfileRequest = {
  /** Profile change or correction, or general inquiry. */
  requestType: "option_change" | "option_general";
  /** "Requested for": the scholar the request is about. */
  requestor: string;
  details: string;
  /** The `RequestAttribute` key; ServiceNow's category values are the same keys and
   *  it files anything it doesn't know (photo, funding) under "other". */
  category: string;
  /** Idempotency key: a repeat returns the first ticket instead of a new one. */
  externalId: string;
  /** CWIDs ServiceNow emails about updates (it never emails the requestor):
   *  the scholar, plus the filer when that is someone else. */
  watchList?: string[];
};

async function call(
  method: "GET" | "POST",
  url: string,
  init: RequestInit,
): Promise<Record<string, unknown>> {
  // `redirect: "error"` so the secret / token can't follow a redirect elsewhere.
  const res = await fetch(url, { method, redirect: "error", ...init });
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok || !body) {
    const error = body?.error as { detail?: string; message?: string } | string | undefined;
    const why =
      typeof error === "object" ? (error?.detail ?? error?.message) : (body?.error_description ?? error);
    throw Object.assign(
      new Error(`ServiceNow ${new URL(url).pathname} ${res.status}: ${String(why ?? "no detail").slice(0, 200)}`),
      { status: res.status },
    );
  }
  return body;
}

async function getToken(cfg: ServiceNowConfig): Promise<string> {
  // ponytail: a token per call; cache it if volume ever leaves a handful a day.
  const token = await call("POST", `${cfg.base}/oauth_token.do`, {
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
    }),
    signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
  });
  if (typeof token.access_token !== "string") throw new Error("ServiceNow token missing");
  return token.access_token;
}

/** File one request. Throws unless ServiceNow returns both a REQ and a RITM number. */
export async function createScholarProfileRequest(
  cfg: ServiceNowConfig,
  req: ScholarProfileRequest,
): Promise<{ request: string; ritm: string; ritmUrl: string | null }> {
  if (req.details.length > SERVICENOW_DETAILS_MAX) {
    throw new Error(`ServiceNow details too long: ${req.details.length}`);
  }
  const token = await getToken(cfg);

  const create = () => call("POST", `${cfg.base}/api/wermc/scholars_profile_request`, {
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify({
      request_type: req.requestType,
      requestor: req.requestor,
      details: req.details,
      category: req.category,
      external_id: req.externalId,
      ...(req.watchList?.length ? { watch_list: req.watchList.join(",") } : {}),
    }),
    signal: AbortSignal.timeout(CREATE_TIMEOUT_MS),
  });
  let created: Record<string, unknown>;
  try {
    created = await create();
  } catch (err) {
    // A 4xx is our request's fault and would fail again; a timeout, network
    // error or 5xx may have filed the ticket, which the external_id makes safe.
    const status = (err as { status?: number }).status;
    if (status !== undefined && status < 500) throw err;
    created = await create();
  }
  const result = created.result as { Request?: unknown; RITM?: unknown; "RITM URL"?: unknown } | undefined;
  const { Request: request, RITM: ritm, "RITM URL": url } = result ?? {};
  if (typeof request !== "string" || !/^REQ\d+$/.test(request)) throw new Error("ServiceNow REQ missing");
  if (typeof ritm !== "string" || !/^RITM\d+$/.test(ritm)) throw new Error("ServiceNow RITM missing");
  // Only ever link to the instance we called.
  const ritmUrl = typeof url === "string" && url.startsWith(`${cfg.base}/`) ? url : null;
  return { request, ritm, ritmUrl };
}

/**
 * The current state of each ticket, keyed by RITM number (`"Work in Progress"`,
 * `"Closed Complete"`, …). A ticket ServiceNow doesn't know is absent. Keyed by
 * RITM, not external_id, because ServiceNow echoes the id in its stored casing.
 */
export async function fetchTicketStates(
  cfg: ServiceNowConfig,
  externalIds: ReadonlyArray<string>,
): Promise<Map<string, string>> {
  const states = new Map<string, string>();
  // An empty external_id returns EVERY active request, whoever it is about.
  const ids = externalIds.filter(Boolean);
  if (ids.length === 0) return states;
  const token = await getToken(cfg);
  const body = await call(
    "GET",
    `${cfg.base}/api/wermc/scholars_profile_request/request_details?external_id=${encodeURIComponent(ids.join(","))}`,
    {
      headers: { authorization: `Bearer ${token}`, accept: "application/json" },
      signal: AbortSignal.timeout(STATUS_TIMEOUT_MS),
    },
  );
  // No match at all is a 200 whose `result` is `{ Message }` instead of a list.
  if (!Array.isArray(body.result)) return states;
  for (const row of body.result as Array<{ ritm?: unknown }>) {
    if (!Array.isArray(row?.ritm)) continue;
    for (const r of row.ritm as Array<{ number?: unknown; state?: unknown }>) {
      if (typeof r?.number === "string" && typeof r.state === "string") states.set(r.number, r.state);
    }
  }
  return states;
}
