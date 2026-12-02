/**
 * site-edge-router: the Cloudflare Worker in front of the WHOLE site (uctintelligence.com/*), separate from
 * bars-edge-router so bars routing risk stays isolated (Cloudflare picks the most specific route, so every
 * bars-edge-router route keeps its requests).
 *
 * ⭐ WHY (2026-11-28). web has a volume, so Railway stops the old container before the new one serves: every web
 * deploy gave members ~30-60 s of 502s (measured: 33-63 s over 8 deploys) on everything web serves (sign-in, pages,
 * prefs, watchlists, every non-bars API). This Worker rides out that window, and only that:
 *   * GET / HEAD: retried on 502 (Railway's "no instance" answer, measured during every deploy) and on Cloudflare's
 *     PRE-CONNECT codes (521/522/523/525/526/530: the origin was never reached), and when the subrequest itself
 *     throws. NOT on 503 (the app's own "later", with or without a marker, until Railway's own 503 is measured), 504,
 *     520 or 524 (the app HAD the request: a retry multiplies load on an overloaded pod and replays one-shot GETs).
 *   * POST / PUT / PATCH / DELETE: retried ONLY on Cloudflare's pre-connect codes. Never on a thrown subrequest (a
 *     throw can follow the app receiving and committing the body: a notebook save, a watchlist edit, a billing call)
 *     and never on any 502 (Railway's header semantics are not measured). The body is buffered first, at most
 *     MAX_RETRY_BODY bytes of known length; otherwise it is sent once.
 *   * SSE (`Accept: text/event-stream`), /api/stream/*, WebSocket upgrades, and the static / polling paths in
 *     PASS_THROUGH_PREFIXES: passed through once (those paths should also carry a no-Worker route so they are not
 *     billed: README).
 *   * NEVER an answer the APP stamped (`X-UCT-App: 1`): its 502 is its own report of an upstream, not a gateway's.
 *   * Bounds: full jitter on every delay, at most MAX_ATTEMPTS attempts, inside RETRY_BUDGET_MS; and an
 *     AMPLIFICATION GUARD per isolate and PER ROUTE FAMILY: after GUARD_EXHAUSTED requests of one family in
 *     GUARD_WINDOW_MS ran out of retries, that family passes through unretried for GUARD_OPEN_MS.
 *   * Never retried once an app response began: an answer is only retried on its STATUS, before any of its body is
 *     handed to the member.
 *   * Every answer that needed retries carries `X-Site-Edge-Retry: <attempts>` and `X-Site-Edge-Wait-Ms` (metrics).
 * The SPA (app/src/lib/deployRetryFetch.js) retries quietly too and skips anything that carries X-Site-Edge-Retry.
 */

//: Sized from production (2026-11-28/29, 8 web deploys, Railway HTTP logs): the old container's last 2xx to the new
//: one's first 2xx took 33-63 s (median ~55 s), with Railway answering 502 "Retried single replica" in between.
export const RETRY_BUDGET_MS = 60000;
export const MAX_ATTEMPTS = 8;
export const BACKOFF_MS = [500, 1000, 2000, 4000, 8000, 10000];
export const MAX_RETRY_BODY = 1024 * 1024;
export const GUARD_EXHAUSTED = 20;
export const GUARD_WINDOW_MS = 10000;
export const GUARD_OPEN_MS = 10000;
const IDEMPOTENT = new Set(["GET", "HEAD"]);
/** Cloudflare answered itself: the origin was never reached (safe to replay any method). */
export const PRE_CONNECT_STATUS = new Set([521, 522, 523, 525, 526, 530]);
/** GET/HEAD: Railway's no-instance 502 plus the pre-connect codes. */
export const RETRYABLE_GET_STATUS = new Set([502, ...PRE_CONNECT_STATUS]);
/** Paths a retry adds little to (static assets the browser re-asks, high-frequency polls the app re-asks itself). */
export const PASS_THROUGH_PREFIXES = ["/assets/", "/api/stream/", "/api/live-prices", "/api/snapshot", "/api/movers",
  "/favicon", "/sw.js"];
/** ONE-SHOT GETs a replay could spend twice: OAuth callbacks (the code is single-use:
 *  /api/j2/notes/connectors/{provider}/callback, and any future `.../callback`). Email verification, password reset and
 *  smoke login are POSTs (api/routers/auth.py), which are only ever replayed on Cloudflare's pre-connect codes. */
export function isOneShotGet(pathname) {
  return /\/callback\/?$/.test(pathname);
}

export function isPassThrough(request) {
  const url = new URL(request.url);
  if ((request.headers.get("upgrade") || "").toLowerCase() === "websocket") return true;
  if ((request.headers.get("accept") || "").includes("text/event-stream")) return true;
  return isOneShotGet(url.pathname) || PASS_THROUGH_PREFIXES.some((p) => url.pathname.startsWith(p));
}

/** The app stamps EVERY answer it sends (`X-UCT-App: 1`, api/app_response_stamp.py): a stamped 502 is the app's own
 *  answer (an upstream it reports: OI fetch, catalysts AI, note_sync, broker_sync, flow_proxy, voice, front_app's
 *  "upstream error" passes the stamp through), never a gateway's; it is never retried. */
export function isAppAnswer(resp) {
  return resp.headers.has("x-uct-app");
}

export function shouldRetry(method, resp) {
  if (isAppAnswer(resp)) return false;
  if (IDEMPOTENT.has(method)) return RETRYABLE_GET_STATUS.has(resp.status);
  return PRE_CONNECT_STATUS.has(resp.status);
}

/** The amplification guard's key: the route family (first path segment under /api, else the first segment), so one
 *  stuck route cannot switch retries off for the whole site. */
export function routeFamily(url) {
  const parts = new URL(url).pathname.split("/").filter(Boolean);
  return parts[0] === "api" ? "api/" + (parts[1] || "") : (parts[0] || "/");
}

/** A thrown subrequest: GET/HEAD may replay (idempotent); a write never (the app may have committed it). */
export function retryOnThrow(method) {
  return IDEMPOTENT.has(method);
}

/** The per-isolate amplification guard, PER ROUTE FAMILY (module state lives as long as the isolate). */
export function makeGuard({ now = () => Date.now(), limit = GUARD_EXHAUSTED, windowMs = GUARD_WINDOW_MS,
  openMs = GUARD_OPEN_MS } = {}) {
  const fam = new Map();       // family -> { marks: [], openUntil }
  const get = (k) => { if (!fam.has(k)) fam.set(k, { marks: [], openUntil: 0 }); return fam.get(k); };
  return {
    open(k = "*") { return now() < get(k).openUntil; },
    exhausted(k = "*") {
      const f = get(k);
      const t = now();
      f.marks = f.marks.filter((m) => t - m < windowMs);
      f.marks.push(t);
      if (f.marks.length >= limit) { f.openUntil = t + openMs; f.marks = []; }
      if (fam.size > 500) fam.clear();
    },
    reset() { fam.clear(); },
  };
}
export const GUARD = makeGuard();

async function bufferedBody(request) {
  if (IDEMPOTENT.has(request.method)) return { ok: true, body: undefined };
  const len = request.headers.get("content-length");
  if (len === null || Number(len) > MAX_RETRY_BODY) return { ok: false };     // unknown or too big: no retry
  const buf = await request.arrayBuffer();
  if (buf.byteLength > MAX_RETRY_BODY) return { ok: false, body: buf };
  return { ok: true, body: buf };
}

function rebuild(request, body) {
  return new Request(request.url, { method: request.method, headers: request.headers, body, redirect: "manual" });
}

function tagged(resp, attempts, waitedMs) {
  if (attempts <= 1) return resp;
  const out = new Response(resp.body, resp);
  out.headers.set("X-Site-Edge-Retry", String(attempts));
  out.headers.set("X-Site-Edge-Wait-Ms", String(Math.round(waitedMs)));
  return out;
}

export async function serve(request, { fetchImpl = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  now = () => Date.now(), random = Math.random, budgetMs = RETRY_BUDGET_MS, maxAttempts = MAX_ATTEMPTS,
  guard = GUARD } = {}) {
  const family = routeFamily(request.url);
  if (isPassThrough(request) || guard.open(family)) return fetchImpl(request);
  const { ok: canReplay, body } = await bufferedBody(request);
  if (!canReplay) {
    return fetchImpl(body === undefined ? request : rebuild(request, body));
  }
  const t0 = now();
  let waited = 0;
  for (let attempt = 1; ; attempt++) {
    let resp = null;
    let err = null;
    try {
      resp = await fetchImpl(rebuild(request, body));
    } catch (e) {
      err = e;
    }
    const retry = err ? retryOnThrow(request.method) : shouldRetry(request.method, resp);
    const cap = BACKOFF_MS[Math.min(attempt - 1, BACKOFF_MS.length - 1)];
    const delay = Math.floor(random() * cap);                         // full jitter
    const outOfRoom = attempt >= maxAttempts || now() - t0 + delay > budgetMs;
    if (!retry || outOfRoom || (request.signal && request.signal.aborted)) {   // the guard: once, at entry
      if (retry && outOfRoom) guard.exhausted(family);
      if (err) {
        if (attempt === 1) throw err;                                  // a write that threw: as it came
        return tagged(new Response(JSON.stringify({ error: "origin unavailable", reason: "site_edge_unreachable" }), {
          status: 502, headers: { "Content-Type": "application/json", "Retry-After": "2" },
        }), attempt, waited);
      }
      return tagged(resp, attempt, waited);
    }
    if (resp && resp.body) {
      try { await resp.body.cancel(); } catch { /* the discarded error page */ }
    }
    await sleep(delay);
    waited += delay;
  }
}

export default {
  async fetch(request) {
    return serve(request);
  },
};
