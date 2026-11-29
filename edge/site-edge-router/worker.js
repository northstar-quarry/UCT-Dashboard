/**
 * site-edge-router: the Cloudflare Worker in front of the WHOLE site (uctintelligence.com/*), separate from
 * bars-edge-router so bars routing risk stays isolated (Cloudflare picks the most specific route, so
 * /api/bars/*, /api/hist/*, /api/seed/* and /api/stream/bars* stay on bars-edge-router).
 *
 * ⭐ WHY (2026-11-28). web has a volume, so Railway stops the old container before the new one serves: every web
 * deploy gave members ~30-60 s of 502s (measured: 33-63 s over 8 deploys) on everything web serves (sign-in, pages, prefs, watchlists, every non-bars
 * API). This Worker rides out that window:
 *   * GET / HEAD: an answer of 502 / 503 / 504 / Cloudflare 52x / 530 is retried with backoff inside RETRY_BUDGET_MS (60 s: measured below),
 *     unless it is the APP's own deliberate answer (a 503 carrying Retry-After or X-Bars-Shed: the app is saying
 *     "later", and the client already handles that).
 *   * POST / PUT / PATCH / DELETE: retried ONLY when the origin was UNREACHABLE (no app response byte exists): the
 *     subrequest threw, or Cloudflare answered 521/522/523/525/526/530 itself, or Railway's edge answered its own
 *     fallback (`x-railway-fallback: true`). The body is buffered first, at most MAX_RETRY_BODY bytes; a bigger or
 *     unknown-length body is passed through once, never retried.
 *   * SSE (`Accept: text/event-stream`, /api/stream/*) and WebSocket upgrades: passed through untouched, once.
 *   * Never retried once an app response began: an answer is only retried on its STATUS, before any of its body is
 *     handed to the member; anything else (incl. a 500 from the app) is returned as it came.
 *   * Every answer this Worker had to retry carries `X-Site-Edge-Retry: <attempts>` (and the total wait in
 *     `X-Site-Edge-Wait-Ms`) for metrics.
 * The client side (app/src) retries quietly too; this layer also covers page loads, assets and sign-in.
 */

//: Sized from production (2026-11-28/29, 8 web deploys, Railway HTTP logs): the old container's last 2xx to the new
//: one's first 2xx took 33-63 s (median ~55 s), with Railway answering 502 "Retried single replica" in between.
export const RETRY_BUDGET_MS = 60000;
export const BACKOFF_MS = [250, 500, 1000, 2000, 3000, 4000, 4000, 4000];
export const MAX_RETRY_BODY = 1024 * 1024;
const IDEMPOTENT = new Set(["GET", "HEAD"]);
/** Answers a GET/HEAD may be retried on (origin restarting, gateway errors, Cloudflare's own origin errors). */
export const RETRYABLE_STATUS = new Set([502, 503, 504, 520, 521, 522, 523, 524, 525, 526, 530]);
/** Answers that prove the origin was never reached (Cloudflare generated them): safe to replay any method. */
export const UNREACHABLE_STATUS = new Set([521, 522, 523, 525, 526, 530]);

export function isPassThrough(request) {
  const url = new URL(request.url);
  if ((request.headers.get("upgrade") || "").toLowerCase() === "websocket") return true;
  if ((request.headers.get("accept") || "").includes("text/event-stream")) return true;
  if (url.pathname.startsWith("/api/stream/")) return true;
  return false;
}

/** The app's own deliberate "come back later" (never retried here: the app chose it, the client handles it). */
export function isDeliberateAppAnswer(resp) {
  return resp.status === 503 && (resp.headers.has("retry-after") || resp.headers.has("x-bars-shed"));
}

/** An answer that proves no app byte exists: Cloudflare's origin-unreachable codes or Railway's own fallback. */
export function originUnreachable(resp) {
  if (UNREACHABLE_STATUS.has(resp.status)) return true;
  return resp.status === 502 && (resp.headers.get("x-railway-fallback") || "").toLowerCase() === "true";
}

export function shouldRetry(method, resp) {
  if (isDeliberateAppAnswer(resp)) return false;
  if (IDEMPOTENT.has(method)) return RETRYABLE_STATUS.has(resp.status);
  return originUnreachable(resp);
}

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
  now = () => Date.now(), budgetMs = RETRY_BUDGET_MS } = {}) {
  if (isPassThrough(request)) return fetchImpl(request);
  const { ok: canReplay, body } = await bufferedBody(request);
  if (!canReplay) {
    return fetchImpl(body === undefined ? request : rebuild(request, body));
  }
  const t0 = now();
  let attempts = 0;
  let waited = 0;
  for (let i = 0; ; i++) {
    attempts += 1;
    let resp = null;
    let err = null;
    try {
      resp = await fetchImpl(rebuild(request, body));
    } catch (e) {
      err = e;                                   // the subrequest threw: no app byte exists, any method may replay
    }
    const retry = err ? true : shouldRetry(request.method, resp);
    const delay = BACKOFF_MS[Math.min(i, BACKOFF_MS.length - 1)];
    if (!retry || now() - t0 + delay > budgetMs || (request.signal && request.signal.aborted)) {
      if (err) {
        return tagged(new Response(JSON.stringify({ error: "origin unavailable", reason: "site_edge_unreachable" }), {
          status: 502, headers: { "Content-Type": "application/json", "Retry-After": "2" },
        }), Math.max(attempts, 2), waited);
      }
      return tagged(resp, attempts, waited);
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
