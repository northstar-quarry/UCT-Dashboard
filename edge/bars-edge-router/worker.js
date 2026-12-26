/**
 * bars-edge-router — the Cloudflare Worker on `uctintelligence.com/api/bars/*`.
 *
 * ⚰️⚰️ THIS FILE WAS NOT IN GIT UNTIL 2026-09-13. The only copy of the code
 * serving ~17k member chart requests a day lived in the Cloudflare dashboard,
 * hand-deployed. That is how a repository-only audit concluded "no browser ever
 * calls bars-api" and shipped a service-credential gate that refused every
 * paying member: the routing that contradicted it was not in the repository to
 * read. The body below is the deployed logic, transcribed verbatim from version
 * `70bf0e0f`, plus the SHADOW verification block. Deploying from here from now
 * on is the point.
 *
 * ⛔⛔ PHASE 1 IS SHADOW-ONLY. The entitlement check below classifies and logs.
 * It MUST NOT influence routing. Every request — VALID, MISSING, EXPIRED or
 * INVALID — takes exactly the path it took before this block existed. The
 * enforcement branch is deliberately absent rather than flagged off: there is no
 * variable to flip by accident.
 *
 * ROUTING (unchanged, and its quirks are known — see README):
 *   /api/bars/UCT*  → WEB_ORIGIN   (breadth lives in the web pod's tables)
 *   /api/bars/US:*  → WEB_ORIGIN   (and every other namespaced breadth identity)
 *   /api/bars/<sym> → BARS_ORIGIN  (the bars-api tier)
 *   anything else   → pass through to the zone's default origin (web)
 *   BARS_ORIGIN network error / timeout / 502 / 504 / any NON-deliberate 5xx
 *                   → fall back to WEB_ORIGIN
 *   BARS_ORIGIN DELIBERATE 503 (warming / warm-shed + Retry-After) → straight to
 *                   the browser, X-Bars-Edge: tier (see `isDeliberateTierShed`)
 *
 * ⛔ NOTE WHAT THE FALLBACK DOES **NOT** COVER: 401/403 pass straight through to
 * the member. That single line is why the 2026-09-13 tier gate was a visible
 * outage rather than a silent degradation. Do not "fix" it here in Phase 1 — the
 * tier is ungated today, and changing fallback semantics is a routing change.
 */

import { HIST_PREFIX, handleHistory } from "./history.js";
import { LIVE1M_PREFIX, handleLive1m } from "./live1m.js";
import { SEED_PREFIX_PATH, handleSeed } from "./seed.js";
import { isStreamPath, handleStream } from "./stream.js";
import { isBarsHistoryPath, handleBarsHistory, BARS_HISTORY_PREFIX } from "./bars_history.js";
import { referenceRouteOf, handleReference, GATE_PAID, underReferencePrefix, referencePassThrough } from "./reference.js";
import { isPackPath, handlePack } from "./packs.js";
import { coinRead, isCoinApiPath, COIN_HISTORY_WEB_TIMEOUT_MS, COIN_LIVE_HEDGE_MS } from "./coins.js";
import { BARS_TIER_ORIGIN, readTail, TIER_FAILED, TIER_SHED_HEADER, isDeliberateTierShed, tierAuthHeaders,
         TIER_ORIGIN_HEADER, TIER_HANDOFF, isTierHandoff } from "./tail.js";

// One authority for the tier's address: the shared-tail entrypoint (tail.js) asks the same one.
const BARS_ORIGIN = BARS_TIER_ORIGIN;
const WEB_ORIGIN  = "https://web-production-05cb6.up.railway.app";
const BARS_TIMEOUT_MS = 8000;

// ⭐⭐ A HEDGED FALLBACK, NOT AN 8-SECOND WAIT (2026-11-15, measured on production).
// While bars-api restarts (every master merge that touches its files), a request it
// accepted and never answered waited out BARS_TIMEOUT_MS before web was asked: six
// parallel chart reads at 15:36:47 UTC all answered at 15:36:55, 8.2 s each, though
// web's own stage timing was ~150 ms. Now a GET/HEAD that the tier has not answered
// within BARS_HEDGE_MS is ALSO asked of web, and whichever answers first is served
// (the other is aborted). The tier's own p99 under parallel cold load was ~370 ms
// that day, so the hedge fires for well under 1% of requests and caps a stall at
// about BARS_HEDGE_MS + web's answer. A tier FAILURE (network error, non-deliberate
// 5xx) still goes to web at once, and a deliberate 503 shed still reaches the
// browser as the tier's answer (see `isDeliberateTierShed`). Other methods never
// hedge: a request with effects must not run twice.
export const BARS_HEDGE_MS = 1200;
export const HEDGE_METHODS = new Set(["GET", "HEAD"]);

// ⭐⭐ A CIRCUIT BREAKER, SO A RESTART COSTS ONE HEDGE, NOT ONE PER REQUEST (2026-11-21, measured).
// bars-api keeps bars.db on a Railway volume, so a deploy cannot overlap the old and the new container:
// on 2026-11-21 01:30:50.9Z the old one began shutting down and the new one served its first bar at
// 01:31:02.2Z, ~11 s with no tier. Every chart read in that window waited the full hedge (ORLY 30m:
// first byte 4,043 ms, the hedge plus a cold web). Now the first request that finds the tier failing, or
// that web wins by the hedge, OPENS the breaker for BARS_BREAKER_MS: GET/HEAD reads in this isolate go
// straight to web (`X-Bars-Edge: web-breaker`), and if web itself fails they still try the tier. When the
// window ends the next read asks the tier again, and a tier that still fails re-opens it.
// ⚠️ THE COST: one slow tier answer (a cold read past the hedge) also sends this isolate's reads to web for
// the window: web's store, not the tier's. The hedge fires for well under 1% of reads.
// Never for other methods (they never hedge either), and a deliberate 503 shed is an answer, not a failure.
// ⛔ (2026-12-22, production incident 16:45-16:54Z) 20 s -> 5 s. The window is the amplifier: while it is open every
// read in the isolate is a FULL request to web, thrown away (a 499 on web, its serve still running) whenever the
// tier's probe wins. After a bars-api restart the slow-but-alive tier re-opened windows in many isolates and web's
// lanes filled. 5 s still turns a ~15 s restart into at most three hedges per isolate, never one per read.
export const BARS_BREAKER_MS = 5000;

// ⛔ (2026-12-22) THE WEB LEG HAS ITS OWN TIMEOUT. Before, web was aborted only when the tier won, so a member whose
// tier failed waited for web as long as web took (11-48 s answers on 12-22). Past this the web leg is a failure: the
// tier, if still pending, can still answer; if the tier failed too the browser gets a retryable 503
// (`X-Bars-Shed: edge-timeout`, `webTimeoutShed`), which the chart holds its rows on and asks again.
export const BARS_WEB_TIMEOUT_MS = 8000;

// ⭐⭐ AN OPEN BREAKER STILL PROBES THE TIER WHEN WEB IS SLOW (2026-12-01, measured on production).
// The 15:36Z merge redeployed web AND bars-api. web's new pod swapped at 15:42:49Z; bars-api's at 15:43:58Z, with
// no tier for 7 s (15:43:58.6 SIGTERM -> 15:44:05.6 serving). Those 7 s opened the breaker in every isolate that
// read, and for the next 20 s each window sent chart reads to web ONLY, while web's leader was 60-90 s into its own
// boot (event-loop lag 1.3-1.8 s, the leader's /api/bars p50 2.5 s and p95 10 s that minute in its request_timing
// row). The member saw `x-bars-edge: web-breaker` at 3-11 s on CAKE/KFRC/HCKT 5m and ATKR D while the restarted
// tier was already answering most reads in 90-300 ms. An open breaker could only reach the tier when web FAILED,
// never when web was merely slow, and a web win re-opened it.
// Now: web is asked first, as before; if it has not answered within BARS_BREAKER_PROBE_MS the tier is ALSO asked,
// and the first good answer is served (`X-Bars-Edge: tier-probe`). A tier that answers first CLOSES the breaker
// (it is back, and faster than web), so the isolate's next reads take the normal tier path. A probe that fails or
// is out-waited changes nothing: web's answer is served under the open window as before. A warm web answers well
// inside the probe delay, so a real tier outage costs no extra tier request.
export const BARS_BREAKER_PROBE_MS = 400;

/** One breaker per isolate (best effort: isolates do not share it). `now` is injectable for the rails. */
export function makeTierBreaker(now = () => Date.now()) {
  let openUntil = 0;
  let opens = 0;
  let failed = false;          // opened by a tier FAILURE or a LONG hedge (not only by a short-hedge win)?
  return {
    // `failuresOnly`: true for a read that must not leave the tier merely because it was a little slow
    // (a `history_rev`-bearing read, see `hedgeFor`).
    isOpen: (failuresOnly = false) => now() < openUntil && (!failuresOnly || failed),
    open(reason, ms = BARS_BREAKER_MS) {
      const was = now() < openUntil;
      failed = (was && failed) || reason === "web-fallback" || reason === "web-hedge-long";
      openUntil = now() + ms;
      if (!was) {
        opens += 1;
        try { console.log(JSON.stringify({ evt: "tier_breaker_open", reason, ms })); } catch (_e) { /* never */ }
      }
    },
    /** The tier answered a probe before web: it is back, stop sending reads past it. */
    close(reason = "tier-probe") {
      if (now() >= openUntil) return;
      openUntil = 0;
      failed = false;
      try { console.log(JSON.stringify({ evt: "tier_breaker_close", reason })); } catch (_e) { /* never */ }
    },
    get opens() { return opens; },
    reset() { openUntil = 0; failed = false; },
  };
}
export const TIER_BREAKER = makeTierBreaker();

// A symbol the tier handed to web (a currency pair, tail.js TIER_HANDOFF) is asked of web directly for a while: the
// tier would only say "ask web" again, one wasted hop per read (measured 2026-12-06: IQUSD 241 ms through the tier's
// handoff against ~70 ms asked of web). Per isolate, bounded, and it expires, so a symbol that becomes a stock is
// asked of the tier again.
export const HANDOFF_REMEMBER_MS = 10 * 60 * 1000;
export const HANDOFF_REMEMBER_MAX = 2000;
export function makeHandoffMemory(now = () => Date.now()) {
  const until = new Map();
  return {
    has(ticker) {
      const t = until.get(ticker);
      if (t == null) return false;
      if (now() < t) return true;
      until.delete(ticker);
      return false;
    },
    add(ticker) {
      if (until.size >= HANDOFF_REMEMBER_MAX && !until.has(ticker)) until.delete(until.keys().next().value);
      until.set(ticker, now() + HANDOFF_REMEMBER_MS);
    },
    reset() { until.clear(); },
  };
}
export const HANDED_TO_WEB = makeHandoffMemory();
export const HANDOFF_EDGE = "web-handoff";
/** A currency pair by its shape (BTCUSD): letters and digits, then USD, five characters or more (2026-12-25: OPUSD and
 *  ZKUSD were still asked of the tier first; no listed ticker is five letters ending in USD). The same rule as
 *  the client's `lib/cryptoPairs.isPairShaped`. Web decides what it is; a symbol that is no pair is answered there too. */
export const isPairShaped = (ticker) => ticker.length > 4 && /^[A-Z0-9]{1,20}USD$/.test(ticker);

// ⛔⛔ A `history_rev`-BEARING READ HEDGES TO WEB ONLY WHEN THE TIER IS REALLY STUCK (2026-11-21, measured).
// `/api/bars/<sym>` JSON carries the bar contract's `history_rev`, and that number is comparable only
// within ONE store (docs/architecture/bar-contract.md). The browser refuses an answer whose history_rev
// is LOWER than the one it holds, and re-reads in full on a HIGHER one (barStore reducer `staleReason` /
// `histRose`). Measured 2026-11-21 on production series_meta: web's base and bars-api's base DIFFER for
// 70 of 70 series (24 tickers x D/W/M; the two pods' floors are 7.7 h apart). So a web answer re-points a
// browser at web's history, and it then refuses bars-api's answers, corrections included, until bars-api's
// number passes web's.
// So these reads hedge at BARS_HISTORY_REV_HEDGE_MS, far above the tier's measured p99 (through the edge,
// 2026-11-21, 90 tier answers over D/60/5: p50 121 ms, p95 251 ms, p99 868 ms, max 962 ms), so a normal
// read never leaves the tier; a 10-20 s bars-api swap still costs at most this long, never the 8 s timeout.
// A short-hedge window (opened by a /api/bars-history read) does NOT send them to web; a FAILURE or their
// own LONG hedge opens a window they honour. `/api/bars-history` carries no history_rev and keeps BARS_HEDGE_MS.
export const BARS_HISTORY_REV_HEDGE_MS = 2500;
export const MEASURED_TIER_P99_MS = 868;
export function hedgeFor(pathname) {
  return /^\/api\/bars\/[^\/?#]+/.test(String(pathname || ""))
    ? { hedgeMs: BARS_HISTORY_REV_HEDGE_MS, historyRev: true } : {};
}

/**
 * Ask the tier, hedge to web after `hedgeMs`, serve the first good answer.
 * `fetchImpl` is the platform fetch (a parameter so the rails can drive it).
 * Returns a Response stamped `X-Bars-Edge: tier | web-hedge | web-fallback | web-breaker`.
 */
export async function routeToTier(fetchImpl, tierUrl, webUrl, opts,
                                  { timeoutMs = BARS_TIMEOUT_MS, hedgeMs = BARS_HEDGE_MS,
                                    breaker = TIER_BREAKER, historyRev = false, tierHeaders = {},
                                    probeMs = BARS_BREAKER_PROBE_MS, webTimeoutMs = BARS_WEB_TIMEOUT_MS } = {}) {
  const hedgeable = HEDGE_METHODS.has(String(opts.method || "GET").toUpperCase());
  if (hedgeable && breaker && breaker.isOpen(historyRev)) {
    const viaBreaker = await breakerRead(fetchImpl, tierUrl, webUrl, opts,
                                         { timeoutMs, breaker, tierHeaders, probeMs, webTimeoutMs });
    if (viaBreaker instanceof Response) return viaBreaker;
    // web failed (and no probe answered): the tier is the only answer left. ⛔ (review of #5993 MED-1) web is NOT asked
    // a second time: its first serve may still be running (an abort is a 499 on web, the thread goes on), and a
    // second full web leg for the read that just found web overloaded is the amplification of 2026-12-22.
    return routeTier(fetchImpl, tierUrl, webUrl, opts, { timeoutMs, hedgeMs, breaker, historyRev, tierHeaders, webTimeoutMs,
                                                         webFailedBefore: viaBreaker });
  }
  return routeTier(fetchImpl, tierUrl, webUrl, opts, { timeoutMs, hedgeMs, breaker, historyRev, tierHeaders, webTimeoutMs });
}

/** The answer when the tier failed and web gave no answer to hand over: a retryable shed, never stored. Web ran out of
 *  BARS_WEB_TIMEOUT_MS (`edge-timeout`), or could not be reached at all (`edge-unreachable`; a Worker exception before). */
export const WEB_TIMEOUT_EDGE = "web-timeout";
export const WEB_UNREACHABLE_EDGE = "web-unreachable";
function edgeShed(shed, edge) {
  return new Response(JSON.stringify({ error: shed.replace("-", "_"), bars: [] }), {
    status: 503,
    headers: { "content-type": "application/json", "cache-control": "no-store", "retry-after": "2",
               [TIER_SHED_HEADER]: shed, "x-bars-edge": edge },
  });
}
export function webTimeoutShed() { return edgeShed("edge-timeout", WEB_TIMEOUT_EDGE); }
export function webUnreachableShed() { return edgeShed("edge-unreachable", WEB_UNREACHABLE_EDGE); }

/** Abort `ac` after `ms` (the web leg's own timeout); returns { timedOut(), clear() }. */
function webDeadline(ac, ms) {
  let fired = false;
  const t = ms != null ? setTimeout(() => { fired = true; ac.abort(); }, ms) : null;
  return { timedOut: () => fired, clear: () => { if (t) clearTimeout(t); } };
}

/** The web request for a tier read: it says it is the edge's fallback (`x-bars-edge-fallback: 1`, 2026-12-01), so web
 *  never proxies it back to the tier it just left (api/routers/bars.py get_bars) and answers under a short wait budget. */
export const WEB_FALLBACK_HEADER = "x-bars-edge-fallback";
function webOptsFor(opts, signal) {
  const h = new Headers(opts.headers || {});
  h.set(WEB_FALLBACK_HEADER, "1");
  return { ...opts, headers: h, signal };
}

/** The tier request: the tier-only origin secret (S1) rides on it alone; the web request gets `opts` untouched. */
function tierOptsFor(opts, tierHeaders, signal) {
  const tierOpts = { ...opts, signal };
  if (tierHeaders && Object.keys(tierHeaders).length) {
    const h = new Headers(opts.headers || {});
    for (const [k, v] of Object.entries(tierHeaders)) h.set(k, v);
    tierOpts.headers = h;
  }
  return tierOpts;
}

/**
 * A read while the breaker is open: web first; the tier too once web has taken `probeMs` (BARS_BREAKER_PROBE_MS).
 * Returns web's answer (`web-breaker`), the tier's (`tier-probe`, and the breaker closes), or, when web failed and no
 * probe answered, `{ webAnswer, webTimedOut }` (web's own 5xx Response or null; whether web ran out of its timeout): the
 * caller then asks the tier alone and hands that over if the tier fails too, never asking web again.
 * Only a real tier answer (< 500) wins the race: a deliberate shed is not a reason to leave a pending web answer.
 */
async function breakerRead(fetchImpl, tierUrl, webUrl, opts, { timeoutMs, breaker, tierHeaders, probeMs,
                                                                webTimeoutMs = BARS_WEB_TIMEOUT_MS }) {
  const webAc = new AbortController();
  const tierAc = new AbortController();
  let tierTimer = null;
  let openProbe;
  const probeGate = new Promise((res) => { openProbe = res; });
  const probeTimer = setTimeout(() => openProbe(), probeMs);

  // web past its own timeout is a web failure: the probe (started at once if it was not yet) can still answer
  const webDl = webDeadline(webAc, webTimeoutMs);
  let webAnswer = null;         // web's own 5xx: handed over if the tier fails too
  const webP = fetchImpl(webUrl, webOptsFor(opts, webAc.signal)).then(async (r) => {
    webDl.clear();
    if (r.status < 500) return { src: "web", r };
    webAnswer = r;
    throw new Error("web " + r.status);
  }, (e) => { webDl.clear(); throw e; });
  let webFailed = false;
  webP.catch(() => { webFailed = true; });

  const tierP = probeGate.then(async () => {
    if (webFailed) throw new Error("web failed first: the normal tier path answers");
    tierTimer = setTimeout(() => tierAc.abort(), timeoutMs);
    const r = await fetchImpl(tierUrl, tierOptsFor(opts, tierHeaders, tierAc.signal));
    if (r.status < 500) return { src: "tier", r };
    try { await r.body?.cancel(); } catch (_e) { /* nothing to release */ }
    throw new Error("bars-api " + r.status);
  });
  // web failing before the probe started: stop waiting for the delay, the caller asks the tier itself
  webP.catch(() => { clearTimeout(probeTimer); openProbe(); });

  let won = null;
  try {
    won = await Promise.any([webP, tierP]);
  } catch (_e) {
    won = null;
  }
  clearTimeout(probeTimer);
  if (tierTimer) clearTimeout(tierTimer);
  webDl.clear();
  if (!won) { tierAc.abort(); return { webAnswer, webTimedOut: webDl.timedOut() }; }
  if (won.src === "web") {
    tierAc.abort();
    const out = new Response(won.r.body, won.r);
    out.headers.set("X-Bars-Edge", "web-breaker");
    return out;
  }
  webAc.abort();
  if (webAnswer && webAnswer.body) { try { webAnswer.body.cancel().catch(() => {}); } catch (_e) { /* nothing */ } }
  breaker.close("tier-probe");
  const out = new Response(won.r.body, won.r);
  out.headers.set("X-Bars-Edge", "tier-probe");
  return out;
}

// ⛔⛔ (2026-12-22, review of #5988 MED-1) A WEB 5xx NEVER WINS WHILE THE TIER MAY STILL ANSWER, AND NEVER OPENS THE
// BREAKER. web now answers an edge-fallback read it cannot start at once with a fast 503 (`X-Bars-Shed: web-busy`). Taken
// as an answer, that shed beat a slow-but-alive tier in the hedge race (a read the tier would have served at 3-5 s got
// a 503 at 2.5 s, its tier read aborted), and the "web won" then opened a FAILED breaker window that sent the isolate's
// reads to the busy web first. Now a web status >= 500 is a web FAILURE, exactly as `breakerRead` has always read it:
// the race keeps waiting for the tier (bounded by its own timeout), and web's 5xx is served only when the tier failed
// too (`X-Bars-Edge` as before), without opening the breaker: web cannot serve, so sending reads to it first is no help.
async function routeTier(fetchImpl, tierUrl, webUrl, opts, { timeoutMs, hedgeMs, breaker, historyRev, tierHeaders = {},
                                                             webTimeoutMs = BARS_WEB_TIMEOUT_MS, webFailedBefore = null }) {
  const tierAc = new AbortController();
  const webAc = new AbortController();
  const tierTimer = setTimeout(() => tierAc.abort(), timeoutMs);
  let why = "web-fallback";
  let handedOff = false;        // the tier ANSWERED "web serves this" (a pair): web is asked, the breaker is left alone
  let openWeb;
  const webGate = new Promise((res) => { openWeb = res; });
  const hedgeable = HEDGE_METHODS.has(String(opts.method || "GET").toUpperCase());
  const hedge = hedgeable && hedgeMs != null;
  const hedgeTimer = hedge ? setTimeout(() => { why = "web-hedge"; openWeb(); }, hedgeMs) : null;

  const tierP = (async () => {
    // the tier-only origin secret (S1) rides on the TIER request alone: the web hedge gets `opts` untouched
    const tierOpts = { ...opts, signal: tierAc.signal };
    if (tierHeaders && Object.keys(tierHeaders).length) {
      const h = new Headers(opts.headers || {});
      for (const [k, v] of Object.entries(tierHeaders)) h.set(k, v);
      tierOpts.headers = h;
    }
    const r = await fetchImpl(tierUrl, tierOpts);
    if (isTierHandoff(r)) { handedOff = true; throw new Error("bars-api handoff"); }
    if (r.status >= 500 && !(await isDeliberateTierShed(r))) throw new Error("bars-api " + r.status);
    return { src: "tier", r };
  })();
  tierP.catch(() => { why = handedOff ? HANDOFF_EDGE : "web-fallback"; openWeb(); });   // a tier failure (or handoff) asks web now
  let webDl = null;
  // web's own 5xx (a `web-busy` shed included): served only when the tier failed too
  let webFailedAnswer = webFailedBefore ? webFailedBefore.webAnswer : null;
  // web already failed for this read (an open breaker asked it first): no second web leg, the tier alone answers
  const webP = webFailedBefore ? Promise.reject(new Error("web already failed for this read")) : webGate.then(() => {
    webDl = webDeadline(webAc, webTimeoutMs);
    return fetchImpl(webUrl, webOptsFor(opts, webAc.signal));
  }).then((r) => {
    webDl.clear();
    if (r.status < 500) return { src: "web", r };
    webFailedAnswer = r;
    throw new Error("web " + r.status);
  }, (e) => { if (webDl) webDl.clear(); throw e; });

  let won;
  try {
    won = await Promise.any([tierP, webP]);
  } catch (e) {
    clearTimeout(tierTimer); if (hedgeTimer) clearTimeout(hedgeTimer);
    // Both failed. web answered a 5xx: hand it over as before (a shed carries its own Retry-After), breaker untouched.
    if (webFailedAnswer) {
      const out = new Response(webFailedAnswer.body, webFailedAnswer);
      out.headers.set("X-Bars-Edge", why);
      return out;
    }
    // web ran out of its own timeout, or could not be reached: a retryable shed, never a Worker exception.
    if ((webDl && webDl.timedOut()) || (webFailedBefore && webFailedBefore.webTimedOut)) return webTimeoutShed();
    return webUnreachableShed();
  }
  clearTimeout(tierTimer); if (hedgeTimer) clearTimeout(hedgeTimer);
  if (webDl) webDl.clear();
  if (won.src === "tier") {
    webAc.abort();
    // the tier answered a read an open breaker had sent to web first: it is back (review of #5993 LOW-4)
    if (webFailedBefore && breaker) breaker.close("tier");
    const unread = webFailedAnswer && webFailedAnswer.body;                // the shed nobody will read
    if (unread) { try { unread.cancel().catch(() => {}); } catch (_e) { /* nothing to release */ } }
  } else {
    tierAc.abort();
  }
  // Web answered for a tier that failed or was out-waited by the hedge: stop asking it for a while.
  // A history_rev read that web won by its LONG hedge: the tier is effectively down, a window they honour.
  if (won.src === "web" && hedgeable && breaker && !handedOff) breaker.open(historyRev && why === "web-hedge" ? "web-hedge-long" : why);
  const out = new Response(won.r.body, won.r);
  out.headers.set("X-Bars-Edge", won.src === "tier" ? "tier" : why);
  return out;
}

// ⛔⛔ MARKET INDICATORS THAT CARRY NO COLON — the second half of the same lesson the
// colon rule above records. Those series are served from WEB-POD stores
// (`cboe_indices.db`, `naaim_series.db`, a derivation over `breadth_daily_ohlc`) that
// the bars tier does not have, exactly like breadth. Their member-facing symbols are
// bare words, so neither `startsWith("UCT")` nor `includes(":")` catches them, and all
// eight were forwarded to the tier and answered `bars: []` — a valid, cacheable 200
// carrying nothing. Measured on production 2026-09-21: every one of them, blank chart,
// no error.
//
// ⚠️ A LIST, BECAUSE THERE IS NO SYNTAX TO TEST. `VXN` and `SKEW` are shaped exactly
// like ordinary tickers; only the registry knows the difference, and the edge has no
// registry. `tests/test_market_indicators_edge_routing.py` pins this list against
// `registry.published_rows()` so a newly published bare-word series cannot ship without
// it — the failure mode is silent and member-visible, so it gets a rail, not a comment.
//
// ⛔ SYNTAX GRANTS NOTHING DOWNSTREAM. Being on this list only means "ask web"; web
// answers from its own registry, so a stale entry costs a redirect and nothing more.
const MARKET_INDICATOR_SYMBOLS = new Set([
  "VIX9D", "VIX3M", "VIX6M", "VVIX", "VXN", "RVX", "SKEW", "NAAIM",
]);

// ⛔⛔ THE CONVENTIONAL A/D TICKERS (2026-12-06, owner on production: USAD / NSAD charts blank, UCTAD fine). The same
// lesson a third time: `USAD`, `NSAD`, `NYAD` are bare-word ALIASES of breadth ids (`US:NA`, `NASDAQ:NA`, `NYSE:NA`),
// the tier answered them `bars: []` (`no_data`), and only `UCTAD` reached web because it starts with "UCT". The chart
// now fetches the canonical id (`canonicalBreadthSymbol`); this keeps any other caller that holds the alias (a saved
// layout before the registry lands, a watchlist, the UCT Agent) on web too. `tests/test_breadth_ad_edge_routing.py`
// pins it to `breadth_symbols.AD_TICKERS` (and the `$` spellings `library_aliases` resolves).
const BREADTH_AD_ALIASES = new Set([
  "USAD", "$USAD", "NYAD", "$NYAD", "NSAD", "$NSAD",
]);

// ── tier 5xx classification (2026-11-10) ────────────────────────────────────
// ⛔⛔ A DELIBERATE 503 IS AN ANSWER, NOT A FAILURE. bars-api answers 503 +
// Retry-After on purpose when it has STARTED a bounded cold fetch (`warming`) or
// shed a best-effort `warm=1` prefetch under load (`warm-shed`): "re-poll in ~3s,
// the rows are landing HERE". Re-asking WEB_ORIGIN for it was strictly worse: a
// different bars.db and a different per-process verified_through, so the member
// got a second cold fetch (or an older tail) instead of the tier's rows on the
// re-poll, and the tier's shed protection was defeated by doubling the load.
// ⭐ Only a real tier failure falls back: network error / timeout / 502 / 504, or
// a 5xx that does NOT identify itself as a deliberate shed (crash, fault 503s).
// The rule itself lives in tail.js (the shared-tail entrypoint classifies the same answers); re-exported here.
export { TIER_SHED_HEADER, isDeliberateTierShed };

// ── chart edge entitlement (shadow) ─────────────────────────────────────────
// Mirrors api/chart_edge_token.py. The two are proven equal by
// tests/test_chart_edge_worker_interop.py, which mints in Python and classifies
// HERE — drift fails a test instead of a member's chart.
const TOKEN_VERSION = 1;
const COOKIE_NAME = "uct_chart_edge";
const ENTITLEMENT_BARS = "bars";
const ENTITLEMENT_SERVICE = "service";
const CLOCK_SKEW_LEEWAY_SECONDS = 60;

/**
 * The header carrying a per-render MACHINE capability.
 *
 * ⛔ A HEADER, NEVER THE COOKIE, AND NEVER THE URL. The cookie is the MEMBER
 * transport; reusing it for machines would make a leaked render token a member
 * token. A query parameter would put the credential into every log, analytics
 * row and cache key on the path.
 */
const SERVICE_HEADER = "x-chart-edge-token";

export const VALID = "EDGE_ENTITLEMENT_VALID";
export const MISSING = "EDGE_ENTITLEMENT_MISSING";
export const EXPIRED = "EDGE_ENTITLEMENT_EXPIRED";
export const INVALID = "EDGE_ENTITLEMENT_INVALID";
export const SERVICE_VALID = "EDGE_SERVICE_VALID";
export const SERVICE_EXPIRED = "EDGE_SERVICE_EXPIRED";
export const SERVICE_INVALID = "EDGE_SERVICE_INVALID";

/** Read one cookie out of a Cookie header without a parser dependency. */
export function readCookie(cookieHeader, name) {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}

/**
 * Remove ONLY our entitlement cookie from a Cookie header.
 *
 * ⛔ ONLY OURS. `uct_session` is forwarded today and removing it would be a
 * behaviour change; this filters one name and leaves the header otherwise
 * byte-identical (and deletes the header entirely if nothing remains).
 *
 * ⭐ WHY STRIP AT ALL: the origins have no use for it, and an entitlement
 * artifact should not travel further than the component that verifies it. It is
 * also the groundwork for the shared cache — whatever eventually forms a cache
 * key must never contain a per-member value.
 */
export function stripEdgeCookie(cookieHeader) {
  if (!cookieHeader) return null;
  const kept = cookieHeader
    .split(";")
    .filter((part) => {
      const eq = part.indexOf("=");
      const key = eq < 0 ? part.trim() : part.slice(0, eq).trim();
      return key !== COOKIE_NAME;
    })
    .map((p) => p.trim())
    .filter(Boolean);
  return kept.length ? kept.join("; ") : null;
}

function b64uToBytes(text) {
  const pad = text.length % 4 === 0 ? "" : "=".repeat(4 - (text.length % 4));
  const bin = atob(text.replace(/-/g, "+").replace(/_/g, "/") + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * Classify an entitlement token. Returns one of the four constants above.
 *
 * ⭐ `crypto.subtle.verify` IS THE COMPARISON, deliberately. It is the runtime's
 * own constant-time HMAC check — hand-rolling a byte loop over a signature is
 * how timing oracles get written.
 *
 * ⛔ SIGNATURE BEFORE PARSE. The payload is attacker-controlled until the HMAC
 * says otherwise, so nothing reads it until then.
 */
export async function classifyToken(token, secret, nowSeconds, expectEnt = ENTITLEMENT_BARS, out = null) {
  if (!token) return MISSING;
  if (!secret) return INVALID;      // token present, no key to judge it with

  const parts = token.split(".");
  if (parts.length !== 3) return INVALID;
  const [versionTag, payloadB64, sigB64] = parts;
  if (versionTag !== `v${TOKEN_VERSION}`) return INVALID;

  let ok = false;
  try {
    const key = await crypto.subtle.importKey(
      "raw", new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" }, false, ["verify"],
    );
    ok = await crypto.subtle.verify(
      "HMAC", key, b64uToBytes(sigB64), new TextEncoder().encode(payloadB64),
    );
  } catch (_e) {
    return INVALID;                 // malformed base64 in the signature, etc.
  }
  if (!ok) return INVALID;

  let payload;
  try {
    payload = JSON.parse(new TextDecoder().decode(b64uToBytes(payloadB64)));
  } catch (_e) {
    return INVALID;
  }
  if (!payload || typeof payload !== "object") return INVALID;
  if (payload.v !== TOKEN_VERSION) return INVALID;
  if (!Number.isInteger(payload.exp) || !Number.isInteger(payload.iat)) return INVALID;

  const now = Number.isFinite(nowSeconds) ? nowSeconds : Math.floor(Date.now() / 1000);
  if (now >= payload.exp) return EXPIRED;
  if (payload.iat > now + CLOCK_SKEW_LEEWAY_SECONDS) return INVALID;
  // ⛔ The entitlement must be the one the CALLER asked for — this is what stops
  // a render capability being replayed as a member session, and vice versa.
  if (payload.ent !== expectEnt) return INVALID;
  // the VERIFIED payload, for a caller that reads a signed claim beyond the entitlement (the gate class)
  if (out && typeof out === "object") out.payload = payload;
  return VALID;
}

/**
 * The single classification for one request: member first, then machine.
 *
 * ⛔⛔ ROUTE SHAPE IS NEVER AUTHORITY. Nothing here reads `warm=1`, `bars=600`,
 * `bars=2`, the User-Agent, the ticker or the path — only cryptographic proof.
 * The renderer's requests look EXACTLY like a member's, which is precisely why
 * shape cannot be allowed to mean trust.
 *
 * PRECEDENCE, deterministic and asserted:
 *   1. valid member cookie            → EDGE_ENTITLEMENT_VALID  (a real person wins)
 *   2. valid service header           → EDGE_SERVICE_VALID
 *   3. a service header that was PRESENT but did not verify → SERVICE_EXPIRED/INVALID
 *   4. a member cookie that was PRESENT but did not verify   → EXPIRED/INVALID
 *   5. nothing at all                 → EDGE_ENTITLEMENT_MISSING
 *
 * ⭐ Failure is reported against whichever credential was actually PRESENTED, so
 * the shadow logs say which trust path is breaking rather than collapsing both
 * into one number.
 */
export async function classifyRequest(request, secret, nowSeconds, out = null) {
  const cookieTok = readCookie(request.headers.get("cookie"), COOKIE_NAME);
  const serviceTok = request.headers.get(SERVICE_HEADER);

  const seen = {};
  const memberCls = await classifyToken(cookieTok, secret, nowSeconds, ENTITLEMENT_BARS, seen);
  if (memberCls === VALID) {
    // ⭐ (2026-12-08) the member's GATE CLASS, a signed claim of the same token (api/chart_edge_token.py `gate_class`):
    // "paid" only when the token says so; a token without it (comped, or minted before the claim) has none.
    if (out && typeof out === "object") out.gate = memberGateOf(seen.payload);
    return VALID;
  }

  const serviceCls = await classifyToken(serviceTok, secret, nowSeconds, ENTITLEMENT_SERVICE);
  if (serviceCls === VALID) return SERVICE_VALID;

  if (serviceTok) return serviceCls === EXPIRED ? SERVICE_EXPIRED : SERVICE_INVALID;
  if (cookieTok) return memberCls === EXPIRED ? EXPIRED : INVALID;
  return MISSING;
}

/** The gate class a VERIFIED member payload states: "paid" when its `g` claim says exactly that, otherwise null. */
export function memberGateOf(payload) {
  return payload && typeof payload === "object" && payload.g === GATE_PAID ? GATE_PAID : null;
}

/** A best-effort prefetch: a GET/HEAD of /api/bars/<sym> carrying `warm=1`. */
export function isPrefetchRead(url, method) {
  return HEDGE_METHODS.has(String(method || "GET").toUpperCase())
    && /^\/api\/bars\/[^\/?#]+$/.test(url.pathname) && url.searchParams.get("warm") === "1";
}

/** The answer to a prefetch while the tier breaker is open: the tier's own deliberate-shed shape. */
export function breakerShed() {
  return new Response(JSON.stringify({ error: "warm-shed", reason: "tier-breaker-open" }), {
    status: 503,
    headers: { "content-type": "application/json", "cache-control": "no-store", "retry-after": "5",
               [TIER_SHED_HEADER]: "warm-shed", "x-bars-edge": "breaker-shed" },
  });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    // Deep intraday history from R2 (history.js). A separate surface from /api/bars: entitlement
    // IS enforced there, and nothing below this line changes for any other path.
    // Universe minute frames (live1m.js). Under /api/hist/ so the member's existing edge cookie
    // and route reach it, so it is checked FIRST: history.js would answer its paths 404.
    if (url.pathname.startsWith(LIVE1M_PREFIX)) {
      return handleLive1m(request, env, async (req) => {
        const cls = await classifyRequest(req, env && env.CHART_EDGE_SECRET);
        return cls === VALID || cls === SERVICE_VALID;
      }, ctx);
    }
    if (url.pathname.startsWith(HIST_PREFIX)) {
      return handleHistory(request, env, async (req) => {
        const cls = await classifyRequest(req, env && env.CHART_EDGE_SECRET);
        return cls === VALID || cls === SERVICE_VALID;
      }, ctx);
    }
    // First-frame seed packs from R2 (seed.js): entitlement enforced, no origin asked. Reaches this Worker
    // only once the `uctintelligence.com/api/seed/*` route exists (README, owner step).
    if (url.pathname.startsWith(SEED_PREFIX_PATH)) {
      return handleSeed(request, env, async (req) => {
        const cls = await classifyRequest(req, env && env.CHART_EDGE_SECRET);
        return cls === VALID || cls === SERVICE_VALID;
      }, ctx);
    }
    // The live streams (stream.js: chart bars, pushed list prices): to stream-edge for the canary, otherwise
    // untouched to web. A path reaches this Worker only once its Cloudflare route exists (README, owner step).
    if (isStreamPath(url.pathname)) return handleStream(request, env);
    // Deep sealed history (bars_history.js, 2026-11-29): the zone's shared cache answers ONLY an entitled request;
    // anything else reaches the origin's own gate with the cache bypassed. Checked BEFORE the /api/bars regex below,
    // which would otherwise read `/api/bars-history/<sym>` as a chart read and send it to the tier.
    if (isBarsHistoryPath(url.pathname)) {
      const symbol = url.pathname.slice(BARS_HISTORY_PREFIX.length).toUpperCase();
      return handleBarsHistory(request, {
        // reached for an entitled GET only (bars_history.js): a coin's scroll-back while web restarts (coins.js)
        standin: !isPairShaped(symbol) ? null : async (u, ask) => (await coinRead(u, {
          askWeb: ask, fetchImpl: (t, o) => fetch(t, o), env, entitled: true,
          webTimeoutMs: COIN_HISTORY_WEB_TIMEOUT_MS })) || webUnreachableShed(),
        classify: async (req) => {
          const cls = await classifyRequest(req, env && env.CHART_EDGE_SECRET);
          return cls === VALID || cls === SERVICE_VALID ? "entitled" : "not-entitled";
        },
        strip: (h) => {
          const kept = stripEdgeCookie(h.get("cookie"));
          if (kept === null) h.delete("cookie"); else h.set("cookie", kept);
          h.delete(SERVICE_HEADER);
        },
      });
    }
    // The per-symbol reference reads (reference.js, 2026-12-01): an entitled member's read is answered from the
    // shared cache when the origin marked a complete answer keepable; everything else is the origin's, uncached.
    // A path reaches this Worker only once its Cloudflare route exists (README, owner step).
    if (referenceRouteOf(url.pathname)) {
      return handleReference(request, {
        // { entitled, gate }: a gated route (delisted, the ETF family) meets the copy only with gate "paid", which only a
        // member token's signed claim can state (a service header has no gate class)
        classify: async (req) => {
          const seen = {};
          const cls = await classifyRequest(req, env && env.CHART_EDGE_SECRET, undefined, seen);
          return { entitled: cls === VALID || cls === SERVICE_VALID, gate: cls === VALID ? (seen.gate || null) : null };
        },
        strip: (h) => {
          const kept = stripEdgeCookie(h.get("cookie"));
          if (kept === null) h.delete("cookie"); else h.set("cookie", kept);
          h.delete(SERVICE_HEADER);
        },
        cache: typeof caches !== "undefined" ? caches.default : null,
        waitUntil: ctx && ctx.waitUntil ? (p) => ctx.waitUntil(p) : null,
      });
    }
    // The device-pack SHARDS (packs.js, 2026-12-11): an entitled read is answered from this Worker's own copy (an
    // internal key no zone request can reach); anything else is the origin's, uncached; a manifest or any other pack
    // path passes untouched. A path reaches this Worker only once its Cloudflare route exists (README, owner step).
    if (isPackPath(url.pathname)) {
      return handlePack(request, {
        classify: async (req) => {
          const cls = await classifyRequest(req, env && env.CHART_EDGE_SECRET);
          return cls === VALID || cls === SERVICE_VALID ? "entitled" : "not-entitled";
        },
        strip: (h) => {
          const kept = stripEdgeCookie(h.get("cookie"));
          if (kept === null) h.delete("cookie"); else h.set("cookie", kept);
          h.delete(SERVICE_HEADER);
        },
        cache: typeof caches !== "undefined" ? caches.default : null,
        waitUntil: ctx && ctx.waitUntil ? (p) => ctx.waitUntil(p) : null,
      });
    }
    // A coin's prices (coins.js, 2026-12-26): the board, a header's quote, a list's rows. Web answers, as before; while it
    // restarts, an entitled member's read is answered by bars-api. Reaches this Worker only once its route exists.
    if (isCoinApiPath(url.pathname)) {
      const h = new Headers(request.headers);
      h.delete("host");
      h.delete(TIER_ORIGIN_HEADER);
      let entitled = false;
      try {
        const cls = await classifyRequest(request, env && env.CHART_EDGE_SECRET);
        entitled = cls === VALID || cls === SERVICE_VALID;
        const kept = stripEdgeCookie(request.headers.get("cookie"));
        if (kept === null) h.delete("cookie"); else h.set("cookie", kept);
        h.delete(SERVICE_HEADER);
      } catch (_e) { /* not entitled: web decides alone */ }
      const web = WEB_ORIGIN + url.pathname + url.search;
      const opts = { method: request.method, headers: h, redirect: "manual" };
      if (request.method !== "GET") return fetch(web, { ...opts, body: request.body });
      return (await coinRead(url, { askWeb: (signal) => fetch(web, { ...opts, signal }), fetchImpl: (u, o) => fetch(u, o),
                                    env, entitled, hedgeMs: COIN_LIVE_HEDGE_MS })) || webUnreachableShed();
    }
    // anything else under a reference prefix: untouched, but never with the edge-only stale directive (review of #4850 M1)
    if (underReferencePrefix(url.pathname)) return referencePassThrough(request);
    const m = url.pathname.match(/^\/api\/bars(?:-history)?\/([^\/?#]+)/);
    if (!m) return fetch(request);

    const ticker = decodeURIComponent(m[1]).toUpperCase();
    // ⛔⛔ BREADTH IS `UCT*` **OR ANY NAMESPACED IDENTITY**, and the second half is not
    // cosmetic. The Breadth Library is a library of metrics ACROSS UNIVERSES: the same
    // `pct_above_50sma` is `UCTA50` in the shipped universe and `US:A50` in the
    // point-in-time US one. Only the first spelling starts with "UCT", so a colon-bearing
    // identity was being forwarded to the tier — whose breadth database is 16 KB and
    // EMPTY — and every US chart came back `symbol_not_carried` while the very same
    // symbol returned a proper 401 on WEB_ORIGIN. Measured 2026-09-16 on production.
    //
    // ⭐ A COLON IS THE RIGHT TEST, not a list of universe prefixes. No ordinary ticker
    // contains one, `decodeURIComponent` above has already turned `%3A` back into `:`, and
    // this covers `NASDAQ:*` and `NYSE:*` the day they are published without touching this
    // file again. Syntax still grants nothing downstream — `resolve()` is a dict lookup
    // against minted identities, so `FOO:BAR` reaches web and is answered with nothing.
    // ⭐ "SERVED BY THE WEB POD", which is what this flag has always actually meant:
    // breadth (`UCT*`), any namespaced identity (a colon), and the bare-word market
    // indicators that have no syntax to recognise them by.
    const isBreadth = ticker.startsWith("UCT")
      || ticker.includes(":")
      || MARKET_INDICATOR_SYMBOLS.has(ticker)
      || BREADTH_AD_ALIASES.has(ticker);

    const headers = new Headers(request.headers);
    headers.delete("host");
    // S1: only THIS Worker may state the tier origin secret; a client's own copy never travels on
    headers.delete(TIER_ORIGIN_HEADER);

    // ── SHADOW ENTITLEMENT CHECK — observes, never decides ──────────────────
    // ⛔ WRAPPED SO IT CANNOT REACH THE ROUTING PATH. If anything in here throws
    // — a bad secret binding, a malformed header, a runtime quirk — the request
    // must still be served exactly as before. An observability feature that can
    // break traffic is worse than no observability.
    let entitled = false;
    try {
      const cls = await classifyRequest(request, env && env.CHART_EDGE_SECRET);
      entitled = cls === VALID || cls === SERVICE_VALID;
      // ⚠️ SAFE FIELDS ONLY: a classification and a route family. No token, no
      // cookie, no secret, no session id, no user id, no email. The ticker is
      // already in the URL these logs accompany, so `family` is all that is
      // added, and it is the thing Phase 2 needs to read.
      console.log(JSON.stringify({
        evt: "edge_entitlement",
        cls,
        family: isBreadth ? "breadth" : "bars",
        method: request.method,
      }));
      const stripped = stripEdgeCookie(request.headers.get("cookie"));
      if (stripped === null) headers.delete("cookie");
      else headers.set("cookie", stripped);
      // ⛔ The render capability dies at the edge that verifies it. bars-api has
      // no use for it and must never become a place it can be replayed from.
      headers.delete(SERVICE_HEADER);
    } catch (_e) {
      // Deliberately silent: shadow mode owes production nothing.
    }

    const target = (origin) => origin + url.pathname + url.search;
    const opts = { method: request.method, headers, redirect: "manual" };

    if (isBreadth) return fetch(target(WEB_ORIGIN), opts);

    // the tier's handoff (a currency pair): web answers this read, and the breaker is not touched
    const viaWeb = async () => {
      const r = await fetch(target(WEB_ORIGIN), webOptsFor(opts));
      const out = new Response(r.body, r);
      out.headers.set("X-Bars-Edge", HANDOFF_EDGE);
      return out;
    };
    const readOnly = HEDGE_METHODS.has(request.method);
    // (2026-12-23) a symbol SHAPED like a currency pair goes to web at once: asking the tier first cost each isolate's
    // first read of each coin about 70 ms for an answer that is always "ask web"
    // (2026-12-25) and while web restarts, an entitled member's coin is answered by bars-api (coins.js)
    if (readOnly && isPairShaped(ticker)) {
      const got = await coinRead(url, {
        askWeb: (signal) => fetch(target(WEB_ORIGIN), webOptsFor(opts, signal)),
        fetchImpl: (u, o) => fetch(u, o), env, entitled, method: request.method });
      if (!got) return webUnreachableShed();
      if (got.headers.get("X-Bars-Edge")) return got;
      const out = new Response(got.body, got);
      out.headers.set("X-Bars-Edge", HANDOFF_EDGE);
      return out;
    }
    if (readOnly && HANDED_TO_WEB.has(ticker)) return viaWeb();

    // ⭐ THE SHARED TAIL (tail.js, 2026-11-28): an ENTITLED chart read is answered from a copy at most a few
    // seconds old when one exists, else fills it from the tier. Unentitled reads never reach it and take the
    // path below unchanged; any failure of the copy is also the path below.
    // ONE entitlement guard for the copy, inside readTail (a second copy here made both unprovable: a mutant
    // that removed either one survived, 2026-11-28). It returns null for anything but entitled === true.
    if (request.method === "GET") {
      try {
        const shared = await readTail(url, { env, ctx, entitled, breakerOpen: TIER_BREAKER.isOpen() });
        // The copy's own tier read FAILED (no answer within the history_rev hedge, or a non-deliberate 5xx):
        // that IS a tier failure. Asking the tier again below would wait the same hedge twice and double the
        // load on a struggling bars-api; open the breaker, and the path below goes to web first.
        if (shared === TIER_FAILED) TIER_BREAKER.open("web-fallback");
        else if (shared === TIER_HANDOFF) { HANDED_TO_WEB.add(ticker); return viaWeb(); }
        else if (shared) return shared;
      } catch (_e) { /* the copy failing is the old path */ }
    }

    // ⛔ A PREFETCH NEVER ADDS TO A STRUGGLING TIER (2026-11-28 capacity plan). While the breaker is open the
    // reads go to web, and a best-effort `warm=1` prefetch would double that load for nothing a member sees:
    // it is answered the tier's own deliberate shed (503 + Retry-After + X-Bars-Shed: warm-shed), which the
    // client already treats as "nothing now".
    if (isPrefetchRead(url, request.method) && TIER_BREAKER.isOpen()) return breakerShed();

    const routed = await routeToTier((u, o) => fetch(u, o), target(BARS_ORIGIN), target(WEB_ORIGIN), opts,
                                     { ...hedgeFor(url.pathname), tierHeaders: tierAuthHeaders(env) });
    if (readOnly && routed.headers.get("X-Bars-Edge") === HANDOFF_EDGE) HANDED_TO_WEB.add(ticker);
    return routed;
  },
};
