/**
 * The entitled `/api/bars/<symbol>` tail, briefly shared at the edge (2026-11-28, owner decision).
 *
 * WHY. The origin answers `/api/bars/<symbol>` with `no-store` (api/routers/bars.py), so every first paint
 * waited on a bars-api round trip: measured 2026-11-28 from MSP, browser TTFB 58-88 ms even when the server
 * spent 2-6 ms, against 11-27 ms for an edge hit. Here an ENTITLED read is answered from a copy at most a few
 * seconds old, kept by Workers Cache (tiered) in front of the `BarsTail` entrypoint (entry.js), keyed WITHOUT
 * any cookie. The browser still gets `no-store`; only the edge keeps the copy. Live ticks keep arriving
 * through the stream, exactly as before.
 *
 * WHY ONE COPY CAN SERVE EVERY MEMBER. The answer comes from bars-api's `/api/bars/{ticker}` route
 * (api/bars_api_main.py `bars_route`), which takes NO identity at all: no cookie, no header, no session, no
 * user (it is deliberately ungated; the edge is where entitlement is decided). Its answer is a function of the
 * URL and the store, nothing else. `tests/test_bars_tail_edge_cache.py` pins that the route keeps taking no
 * identity input, so the day it starts to, this cache goes red before it can hand one member another's answer.
 * Measured too, 2026-11-28: a signed-in and an anonymous KLIC D tail were field-for-field identical.
 *
 * THE RULES, each one load-bearing:
 *  - ONLY AN ENTITLED REQUEST reaches the copy (a valid member cookie or service header; worker.js decides it
 *    before calling here). Everyone else takes exactly the path they took before.
 *  - ONLY A COMPLETE, CURRENT, TIER ANSWER IS KEPT: a 200 JSON answer from bars-api with bars in it, and none
 *    of `no_data`, `error`, `tail_status: "unverified"`, `Retry-After` or `Set-Cookie`. A 401/403/404/503, a
 *    no_data answer, a pending tail and a web-pod answer (another store, another `history_rev`) are never kept.
 *  - NEVER OLDER THAN ITS TTL. The copy carries the time it was made (`x-tail-filled`); the gateway refuses
 *    one older than the TTL whatever the cache says, and asks the tier itself.
 *  - ONLY THE QUERY THE CLIENT ACTUALLY SENDS FOR A CHART: tf, bars, since, to, session. Any other parameter
 *    (`warm=1`, a `_cb` cache-buster, anything new) is not cacheable: it goes the old way.
 *  - ANY FAILURE HERE IS THE OLD PATH: the copy can make a read faster, never wrong or missing.
 *  - `env.TAIL_CACHE === "0"` turns it off (a plain variable, no code change).
 *
 * THE CONTRACT FOR THE CLIENT (also in the PR body):
 *   GET /api/bars/<SYM>?tf=<tf>&bars=<n>[&since=][&to=][&session=]   with the member's cookie, as today.
 *   A hit answers `X-Bars-Edge: tail-cache` and `X-Tail-Age-Ms: <age>` (<= TTL), a fill `tail-fill`.
 *   TTL (the hard age ceiling): D/W/M 5 s (max-age 3 + stale-while-revalidate 2), intraday 3 s (2 + 1). The cache key is the path plus the SORTED query, so a prefetch and the paint
 *   share a copy only when they send the same parameters (and no `warm=1`).
 */

import { stitch, closedHalf, withoutSplitFields } from "./tail_split.js";

export const TAIL_ENTRY = "BarsTail";
export const TAIL_ORIGIN = "https://bars-tail.internal";
export const BARS_TIER_ORIGIN = "https://bars-api-production-1052.up.railway.app";
/** S1 (2026-11-29): the header that tells bars-api a request came from THIS Worker (api/services/tier_origin_gate.py).
 *  Its value is the Worker secret `TIER_ORIGIN_SECRET`; sent ONLY to the tier, never to web, never to a browser. */
export const TIER_ORIGIN_HEADER = "x-tier-origin-auth";
/** The tier-only headers for one fetch: the origin secret when the Worker has one, else nothing (bars-api then counts
 *  the read as unknown in shadow mode; it never refuses unless deliberately enforced). */
export function tierAuthHeaders(env) {
  const v = env && typeof env.TIER_ORIGIN_SECRET === "string" ? env.TIER_ORIGIN_SECRET.trim() : "";
  return v ? { [TIER_ORIGIN_HEADER]: v } : {};
}
/** Seconds a shared copy may be served for, per timeframe: the HARD ceiling on a copy's age. */
export const TAIL_TTL_S = { D: 5, W: 5, M: 5, "1": 3, "5": 3, "15": 3, "30": 3, "60": 3 };
/** The last seconds of that ceiling are `stale-while-revalidate`: a copy past `max-age` (TTL - SWR) is still
 *  served, at most until the ceiling, while ONE background refresh runs. With Workers Cache's request collapsing
 *  that is what keeps 500 members on one symbol at about one tier read per key per (TTL - SWR) seconds, with no
 *  herd at expiry: nobody waits on the refresh, and nobody is handed a copy older than the TTL. */
export const TAIL_SWR_S = { D: 2, W: 2, M: 2, "1": 1, "5": 1, "15": 1, "30": 1, "60": 1 };
/** How long the cached entrypoint waits for the tier: the SAME as the old path's history_rev hedge
 *  (worker.js BARS_HISTORY_REV_HEDGE_MS, pinned equal by a rail), so a slow read is never waited twice.
 *  Past it the read is a tier failure (TIER_FAILED): the gateway opens the breaker and asks web. */
export const TAIL_TIER_TIMEOUT_MS = 2500;
/** readTail's answer when the copy's tier read failed: not "no copy", a FAILED tier. */
export const TIER_FAILED = Symbol("tier-failed");

// -- a HANDOFF is an answer, not a failure (2026-12-06, measured on production) ---------------------------------
// bars-api answers a currency pair (BTCUSD) with 501 "served_by_web" (api/bars_api_main.py PAIR_HANDOFF_STATUS): the
// web pod serves pairs. Read as a tier failure, that one answer opened the breaker, and for BARS_BREAKER_MS every
// STOCK read in the isolate went to web: MSFT/NVDA/AMD answered `tier`, then one IQUSD read, then MSFT/NVDA answered
// `web-breaker` until the window ran out. A handoff asks web for THAT read and leaves the breaker alone.
export const TIER_HANDOFF_STATUS = 501;
/** readTail's answer when the tier handed the read to web. */
export const TIER_HANDOFF = Symbol("tier-handoff");
export function isTierHandoff(r) { return !!r && r.status === TIER_HANDOFF_STATUS; }

// ── tier 5xx classification (2026-11-10; moved here from worker.js 2026-11-28, one authority) ─────────
// ⛔⛔ A DELIBERATE 503 IS AN ANSWER, NOT A FAILURE. bars-api answers 503 + Retry-After on purpose when it has
// STARTED a bounded cold fetch (`warming`) or shed a best-effort `warm=1` prefetch under load (`warm-shed`):
// "re-poll in ~3s, the rows are landing HERE". Only a real failure (network error, timeout, a 5xx that does
// not identify itself as a deliberate shed) is a failure.
export const TIER_SHED_HEADER = "X-Bars-Shed";
const DELIBERATE_SHED_REASONS = new Set(["warming", "warm-shed"]);

export async function isDeliberateTierShed(r) {
  if (!r || r.status !== 503) return false;
  if (!r.headers.get("Retry-After")) return false;
  const tag = (r.headers.get(TIER_SHED_HEADER) || "").trim().toLowerCase();
  if (tag) return DELIBERATE_SHED_REASONS.has(tag);
  // A tier that predates the header: recognise the warming body by name (tiny JSON).
  try {
    const body = await r.clone().json();
    return !!body && (body.warming === true || body.error === "warming");
  } catch (_e) {
    return false;
  }
}

// `rth_rows` (2026-12-09): a regular-hours first read in DRAWN rows (api/services/bars_rth_window.py). Part of the copy's
// key like every allowed param (the sorted query below), so it is never shared with an ask without it.
const ALLOWED_PARAMS = new Set(["tf", "bars", "since", "to", "session", "rth_rows"]);
/** Asked by the gateway itself, never by a client (tail_split.js): `split=1` (the full answer + `complete_t`) and
 *  `after=<t>` (its tail half). Accepted only by the entrypoint, which no client can reach. */
const INTERNAL_PARAMS = new Set(["split", "after"]);
const PATH_RE = /^\/api\/bars\/([^\/?#]+)$/;
const PARAM_VALUE_RE = /^[A-Za-z0-9._:-]{0,40}$/;
// Headers of the tier's answer the copy must not carry: per-request, per-connection or encoding facts.
// ...and the copy's own markers, so an origin answer can never carry (spoof) them past the gateway's checks.
const DROP_HEADERS = ["set-cookie", "cache-control", "pragma", "content-length", "content-encoding",
  "transfer-encoding", "connection", "x-railway-request-id", "x-railway-edge", "x-hikari-trace", "vary",
  "x-tail-pass", "x-tail-filled", "x-tail-ttl", "x-tail-tier-failed", "x-tail-age-ms", "x-tail-tier-ms"];

/** The copy's TTL and canonical path for a request, or null when the request is not cacheable. */
export function tailCachePlan(url, method = "GET", { internal = false } = {}) {
  if (String(method).toUpperCase() !== "GET") return null;
  const u = url instanceof URL ? url : new URL(url);
  const m = PATH_RE.exec(u.pathname);
  if (!m) return null;
  let sym;
  try { sym = decodeURIComponent(m[1]); } catch (_e) { return null; }
  if (!sym || sym.includes(":") || sym.toUpperCase().startsWith("UCT")) return null;   // web-pod series
  const seen = new Set();
  const pairs = [];
  for (const [k, v] of u.searchParams) {
    const allowed = ALLOWED_PARAMS.has(k) || (internal && INTERNAL_PARAMS.has(k));
    if (!allowed || seen.has(k) || !PARAM_VALUE_RE.test(v)) return null;
    seen.add(k);
    pairs.push([k, v]);
  }
  const tf = u.searchParams.get("tf") || "D";
  const ttl = TAIL_TTL_S[tf];
  if (!ttl) return null;
  pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const q = new URLSearchParams(pairs).toString();
  return { ttl, swr: TAIL_SWR_S[tf] || 0, path: u.pathname + (q ? "?" + q : "") };
}

/** Is a tier answer one every entitled member may be handed for TTL seconds? */
export function tailAnswerCacheable(status, headers, body) {
  if (status !== 200) return false;
  if (headers.get("set-cookie") || headers.get("retry-after")) return false;
  if (!String(headers.get("content-type") || "").toLowerCase().startsWith("application/json")) return false;
  if (!body || typeof body !== "object" || Array.isArray(body)) return false;
  // a TAIL HALF (`after=`) may hold no rows (nothing after the closed half yet); every other answer must hold bars
  const tailHalf = body.after != null && Number.isInteger(body.window_len) && body.window_len > 0;
  if (!Array.isArray(body.bars) || (body.bars.length === 0 && !tailHalf)) return false;
  if (body.no_data || body.error || body.warming) return false;
  if (body.tail_status === "unverified") return false;
  return true;
}

/** The tier failed this read: never kept, and the gateway treats it as a tier failure. */
function failed(status, error) {
  return new Response(JSON.stringify({ error }), {
    status, headers: { "content-type": "application/json", "cache-control": "no-store", "x-tail-tier-failed": "1" },
  });
}

function handoff() {
  return new Response('{"error":"served_by_web"}', {
    status: TIER_HANDOFF_STATUS,
    headers: { "content-type": "application/json", "cache-control": "no-store", "x-tail-handoff": "1" },
  });
}

function pass(status, headers, body) {
  const h = new Headers(headers);
  for (const k of DROP_HEADERS) h.delete(k);
  h.set("cache-control", "no-store");
  h.set("x-tail-pass", "1");
  return new Response(body, { status, headers: h });
}

/**
 * The `BarsTail` entrypoint (entry.js): ask bars-api for `request`'s path, answer it cacheable for its TTL
 * only when `tailAnswerCacheable`. No cookie or credential is ever sent: the route takes none.
 */
export async function serveTail(request, env, { fetchImpl = fetch, now = () => Date.now(),
                                                  timeoutMs = TAIL_TIER_TIMEOUT_MS } = {}) {
  const plan = tailCachePlan(new URL(request.url), request.method, { internal: true });
  if (!plan) return pass(404, { "content-type": "application/json" }, '{"error":"not_cacheable"}');
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  const tierT0 = now();
  let r;
  try {
    r = await fetchImpl(BARS_TIER_ORIGIN + plan.path, {
      method: "GET", headers: { accept: "application/json", ...tierAuthHeaders(env) }, redirect: "manual", signal: ac.signal,
    });
  } catch (_e) {
    return failed(504, "tier_unanswered");
  } finally {
    clearTimeout(timer);
  }
  if (isTierHandoff(r)) {
    try { await r.body?.cancel(); } catch (_e) { /* nothing to release */ }
    return handoff();
  }
  if (r.status !== 200) {
    // < 500 or a deliberate shed: the tier ANSWERED, and that answer goes to the member exactly as the old path
    // would hand it over (never kept). Any other 5xx: a tier failure (the gateway opens the breaker).
    if (r.status < 500 || await isDeliberateTierShed(r)) return pass(r.status, r.headers, await r.arrayBuffer());
    try { await r.body?.cancel(); } catch (_e) { /* nothing to release */ }
    return failed(502, "tier_status");
  }
  const text = await r.text();
  let body = null;
  try { body = JSON.parse(text); } catch (_e) { body = null; }
  if (!tailAnswerCacheable(r.status, r.headers, body)) return pass(200, r.headers, text);
  const h = new Headers(r.headers);
  for (const k of DROP_HEADERS) h.delete(k);
  h.set("content-type", "application/json");
  // max-age + stale-while-revalidate == the TTL: no copy is ever served older than it (readTail checks too).
  h.set("cache-control", plan.swr > 0
    ? `public, max-age=${plan.ttl - plan.swr}, stale-while-revalidate=${plan.swr}`
    : `public, max-age=${plan.ttl}`);
  h.set("x-tail-filled", String(now()));
  h.set("x-tail-ttl", String(plan.ttl));
  // ⭐ (2026-12-01) how long THIS fill's tier read took, kept with the copy: with the gateway's own `x-tail-entry-ms`
  // it says whether a slow fill was the tier or the hop to where the copy is filled.
  h.set("x-tail-tier-ms", String(Math.max(0, now() - tierT0)));
  return new Response(text, { status: 200, headers: h });
}

/**
 * The gateway half (worker.js, AFTER the entitlement check): the shared copy for `url`, or null to take the
 * old path. `entitled` must already be proven; `breakerOpen` skips the copy while the tier is failing.
 */
export async function readTail(url, { env, ctx, entitled, breakerOpen = false, now = () => Date.now(),
                                       cache = defaultCache(), fetchImpl = (u, o) => fetch(u, o) } = {}) {
  if (entitled !== true || breakerOpen) return null;
  if (env && env.TAIL_CACHE === "0") return null;
  const local = !!(env && env.TAIL_LOCAL === "1" && cache);
  const entry = ctx && ctx.exports && ctx.exports[TAIL_ENTRY];
  if (!local && (!entry || typeof entry.fetch !== "function")) return null;
  const plan = tailCachePlan(url, "GET");
  if (!plan) return null;
  if (!local && env && env.TAIL_SPLIT === "1" && splitEligible(url)) {
    const out = await readSplit(url, plan, { entry, ctx, now, cache });
    if (out !== undefined) return out;      // undefined: the split could not answer; the whole-answer copy below does
  }
  const t0 = now();
  let r;
  try {
    r = local ? await localCopy(plan, { env, ctx, now, cache, fetchImpl })
              : await entry.fetch(new Request(TAIL_ORIGIN + plan.path));
  } catch (_e) {
    return null;
  }
  const entryMs = Math.max(0, now() - t0);
  const drop = async (out = null) => { try { await r.body?.cancel(); } catch (_e) { /* nothing to release */ } return out; };
  if (r.headers.get("x-tail-handoff") === "1") return drop(TIER_HANDOFF);
  if (r.headers.get("x-tail-tier-failed") === "1") return drop(TIER_FAILED);
  const passed = r.headers.get("x-tail-pass") === "1";
  if (r.status !== 200 && !passed) return drop();
  const filled = Number(r.headers.get("x-tail-filled"));
  if (!passed) {
    if (!Number.isFinite(filled) || filled <= 0) return drop();
    if (t0 - filled > plan.ttl * 1000) return drop();     // older than its TTL: never served
  }
  const h = new Headers(r.headers);
  h.set("cache-control", "no-store, must-revalidate");
  h.set("pragma", "no-cache");
  h.delete("x-tail-pass");
  if (passed) {
    h.set("x-bars-edge", "tier");
  } else {
    const edge = filled < t0 ? "tail-cache" : "tail-fill";
    h.set("x-bars-edge", edge);
    h.set("x-tail-age-ms", String(Math.max(0, t0 - filled)));
    // ⭐ (2026-12-01) the shared copy's answer time here, and (a fill) the tier's part of it, also as Server-Timing
    h.set("x-tail-entry-ms", String(entryMs));
    const tierMs = edge === "tail-fill" ? r.headers.get("x-tail-tier-ms") : null;
    const st = `edge-tail;desc="${edge}";dur=${entryMs}` + (tierMs != null ? `, edge-tier;dur=${tierMs}` : "");
    h.set("server-timing", h.get("server-timing") ? `${st}, ${h.get("server-timing")}` : st);
  }
  return new Response(r.body, { status: r.status, headers: h });
}


// ── TAIL_LOCAL (2026-12-01): the whole-answer copy kept in THIS data center, filled from HERE ─────────────────────
// The rig pass of 2026-12-01 (#3607's headers, 66 fresh-key reads through the tiered `BarsTail` entrypoint): the fill's
// own tier read (edge-tier) p50 37 ms but ~170-190 ms on AAPL/NVDA/MSFT/TSLA/AMZN/BMI/TTEK while bars-api's own
// Server-Timing for those keys is 3-10 ms, so the Worker filling a tiered miss runs far from bars-api for some keys
// (Workers Cache: "the upper tier is chosen by Cloudflare to aggregate cache fills"; it cannot be turned off or placed).
// Plus the tiered hop (p50 41 / p90 81 ms) and one 2.5 s stall inside the cache layer (BCPC 15: edge-tail 2,563 ms
// around a 49 ms tier read). With `env.TAIL_LOCAL === "1"` the gateway keeps the copy in this data center's Cache API
// (internal host, never a zone key) and fills it itself through `serveTail`: the same rules (only a complete current
// tier answer is kept; a tier failure is TIER_FAILED; never older than the TTL, checked by readTail as before).
// The cost: one tier read per key per max-age PER DATA CENTER (no cross-data-center sharing, no request collapsing),
// against ~3-10 ms of bars-api work per read. Off unless set; `TAIL_LOCAL=0` (or unset) is the tiered copy as before.
export const LOCAL_KEY_PATH = "/api/bars/__edge_local__";

async function localCopy(plan, { env, ctx, now, cache, fetchImpl }) {
  const key = `${TAIL_ORIGIN}${LOCAL_KEY_PATH}${plan.path}`;
  try {
    const hit = await cache.match(key);
    if (hit) {
      const filled = Number(hit.headers.get("x-tail-filled"));
      if (Number.isFinite(filled) && now() - filled <= plan.ttl * 1000) return hit;
      try { await hit.body?.cancel(); } catch (_e) { /* nothing to release */ }
    }
  } catch (_e) { /* a cache that fails is a miss */ }
  const r = await serveTail(new Request(TAIL_ORIGIN + plan.path), env, { fetchImpl, now });
  if (r.status === 200 && r.headers.get("x-tail-filled")) {      // serveTail stamps only a copy it judged keepable
    const keep = r.clone();
    const h = new Headers(keep.headers);
    h.set("cache-control", `public, max-age=${Math.max(1, plan.ttl - plan.swr)}`);   // the Cache API ignores SWR
    const put = Promise.resolve().then(() => cache.put(key, new Response(keep.body, { status: 200, headers: h })))
      .catch(() => {});
    if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(put); else await put;
  }
  return r;
}


// ── THE SPLIT (zero-network F, 2026-11-29): the closed half kept for long, the tail half for the TTL ─────────────
// tail_split.js has the rules; api/services/bars_tail_split.py is the tier's half. Off unless `env.TAIL_SPLIT === "1"`.
//   1. this data center's closed half for the path (Cache API, written only here, read only after the entitlement
//      check; keyed by the client's canonical path, never by a cookie)
//   2. present: the TAIL half through the shared copy, `after=<its complete_t>`: every member of this data center
//      shares one tail read per TTL. A bar that closed since the closed half was kept simply arrives IN the tail half
//      (final rows and all), so the answer is current at every close without the key having to move; the closed
//      half moves forward in steps of CLOSED_STEP_ROWS.
//      Stitched: the full answer. Refused: step 3.
//   3. absent or refused: the full answer through the shared copy with `split=1`; the member gets it without
//      `complete_t`, and its closed half is kept for the next read.
// Every answer a member gets is EITHER the tier's full answer (step 3) OR provably equal to it (step 2): never a
// stripped half, and never older than its TTL (the same freshness check as the whole-answer copy).

export const CLOSED_KEY_PATH = "/api/bars/__edge_closed__";
/** How long this data center keeps a closed half (s). It is never WRONG with age (stitch proves it against the tier's
 *  current identity and contract); an old one only makes the tail half longer, and each stitch refreshes it. */
export const CLOSED_TTL_S = 6 * 3600;
/** The tail half may grow this many rows past the closed half before the closed half is moved forward. */
export const CLOSED_STEP_ROWS = 8;
const CLIENT_DROP = ["content-length", "content-encoding", "x-tail-pass", "x-tail-filled", "x-tail-ttl"];

function defaultCache() {
  try { return typeof caches !== "undefined" && caches.default ? caches.default : null; } catch (_e) { return null; }
}

/** The timeframes a read may be split on: INTRADAY only (review of #3161, M1). W/M's newest periods are derived on
 *  read from the stored DAILY rows (#3001 `_wm_overlay`) while their identity is W/M's own `history_rev`, so a daily
 *  correction inside a derived period would leave a W/M closed half "valid" and stale for up to CLOSED_TTL_S. D/W/M
 *  keep the whole-answer copy (the gain is intraday anyway). A missing `tf` is D. */
export const SPLIT_TFS = new Set(["1", "5", "15", "30", "60"]);

/** Only an ordinary INTRADAY full read is split: no `since=` delta, no `to=` replay, no D/W/M. */
export function splitEligible(url) {
  const u = url instanceof URL ? url : new URL(url);
  return SPLIT_TFS.has(u.searchParams.get("tf") || "D") && !u.searchParams.get("since") && !u.searchParams.get("to");
}

/** The closed half's Cache API key: on the internal host (never the zone's), so no zone request or same-zone fetch
 *  could ever match it. */
function closedKey(_url, plan) {
  return `${TAIL_ORIGIN}${CLOSED_KEY_PATH}${plan.path}`;
}

async function readClosed(cache, key) {
  if (!cache) return null;
  try {
    const hit = await cache.match(key);
    return hit ? await hit.json() : null;
  } catch (_e) { return null; }
}

function keepClosed(cache, key, half, ctx) {
  if (!cache || !half) return;
  const put = Promise.resolve().then(() => cache.put(key, new Response(JSON.stringify(half), {
    headers: { "content-type": "application/json", "cache-control": `public, max-age=${CLOSED_TTL_S}` },
  }))).catch(() => {});
  if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(put);
}

function withParam(path, k, v) {
  return path + (path.includes("?") ? "&" : "?") + k + "=" + encodeURIComponent(String(v));
}

/** One entrypoint read, judged exactly as the whole-answer copy is: {r, filled, passed}, TIER_FAILED, or null. */
async function entryRead(entry, path, ttlS, t0) {
  let r;
  try { r = await entry.fetch(new Request(TAIL_ORIGIN + path)); } catch (_e) { return null; }
  const drop = async (out = null) => { try { await r.body?.cancel(); } catch (_e) { /* nothing to release */ } return out; };
  if (r.headers.get("x-tail-handoff") === "1") return drop(TIER_HANDOFF);
  if (r.headers.get("x-tail-tier-failed") === "1") return drop(TIER_FAILED);
  const passed = r.headers.get("x-tail-pass") === "1";
  if (r.status !== 200 && !passed) return drop();
  const filled = Number(r.headers.get("x-tail-filled"));
  if (!passed) {
    if (!Number.isFinite(filled) || filled <= 0) return drop();
    if (t0 - filled > ttlS * 1000) return drop();
  }
  return { r, filled, passed };
}

function clientResponse(r, bodyText, edge, ageMs) {
  const h = new Headers(r.headers);
  for (const k of CLIENT_DROP) h.delete(k);
  h.set("content-type", "application/json");
  h.set("cache-control", "no-store, must-revalidate");
  h.set("pragma", "no-cache");
  h.set("x-bars-edge", edge);
  if (ageMs != null) h.set("x-tail-age-ms", String(Math.max(0, ageMs)));
  return new Response(bodyText, { status: r.status, headers: h });
}

/** The split read: a Response, TIER_FAILED, or undefined (the split cannot answer; the whole-answer copy decides). */
async function readSplit(url, plan, { entry, ctx, now, cache }) {
  const t0 = now();
  const key = closedKey(url, plan);
  const closed = await readClosed(cache, key);
  if (closed && closed.complete_t != null) {
    const got = await entryRead(entry, withParam(plan.path, "after", closed.complete_t), plan.ttl, t0);
    if (got === TIER_FAILED || got === TIER_HANDOFF) return got;
    if (got && !got.passed) {
      let tail = null;
      try { tail = await got.r.json(); } catch (_e) { tail = null; }
      const full = tail ? stitch(closed, tail) : null;
      if (full) {
        // move the closed half forward only in steps (CLOSED_STEP_ROWS): every move is a new tail key, i.e. one more
        // tier read for this data center, so moving at every close would cost a read per close for nothing
        if (tail.complete_t != null && tail.complete_t !== closed.complete_t && tail.bars.length > CLOSED_STEP_ROWS) {
          keepClosed(cache, key, closedHalf({ ...full, complete_t: tail.complete_t }), ctx);
        }
        return clientResponse(got.r, JSON.stringify(full), got.filled < t0 ? "tail-stitch" : "tail-stitch-fill",
                              t0 - got.filled);
      }
    } else if (got) {
      // a passed answer to a TAIL-HALF read is a stripped half: never handed to a member
      try { await got.r.body?.cancel(); } catch (_e) { /* nothing to release */ }
    }
  }
  const got = await entryRead(entry, withParam(plan.path, "split", 1), plan.ttl, t0);
  if (got === TIER_FAILED || got === TIER_HANDOFF) return got;
  if (!got) return undefined;
  const text = await got.r.text();
  let body = null;
  try { body = JSON.parse(text); } catch (_e) { body = null; }
  const obj = body && typeof body === "object" && !Array.isArray(body);
  if (got.passed) {
    // the tier's own answer, not kept: handed over as the old path would, minus any split field
    return clientResponse(got.r, obj ? JSON.stringify(withoutSplitFields(body)) : text, "tier", null);
  }
  if (!obj) return undefined;
  keepClosed(cache, key, closedHalf(body), ctx);
  return clientResponse(got.r, JSON.stringify(withoutSplitFields(body)),
                        got.filled < t0 ? "tail-cache" : "tail-fill", t0 - got.filled);
}
