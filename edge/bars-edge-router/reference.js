/**
 * The per-symbol REFERENCE reads at the edge: ticker meta, ticker IPO, chart markers, research snapshot, and (2026-12-08,
 * GATED: see REFERENCE_ROUTES) the delisted lookup and the single-stock ETF family, answered from Cloudflare's cache for
 * an ENTITLED member.
 *
 * WHY (2026-12-01, the 500-member load test). These five answers do not depend on who asks (the symbol only; the
 * ETF family needs a paid plan, which the edge entitlement already is), yet every member's chart flip asked web's
 * GIL-bound leader for all five. With #3537/#3538 live, the leader still saturated at ~40-45 req/s and the reads'
 * p95 was 21-27 s at 50 members. A shared cache in front takes the repeated names off the origin entirely.
 *
 * THE RULE (the same entitlement as `/api/bars-history`, bars_history.js):
 *   * ONLY an entitled request (a valid member edge cookie, or a valid render/service header: worker.js
 *     `classifyRequest`) may be answered from the cache, or fill it. Everything else (anonymous, an expired or
 *     forged token, a non-read) goes to the origin with the cache bypassed, so the origin's own gate answers it: a
 *     member whose edge cookie has lapsed is still served from the session (uncached), never refused.
 *   * ONLY what the origin itself marked keepable is stored: a 200 whose Cache-Control carries `max-age=N` (N > 0;
 *     `api/services/reference_cache.py` sets it only on a COMPLETE answer: a final IPO day, a built marker history,
 *     a non-empty meta), with no Set-Cookie. An error, an empty or still-resolving answer, or anything per-member is
 *     never stored. The stored copy lives min(N, the route's cap) seconds.
 *   * The cache key is the URL alone (no cookie, no header; a gated route's adds its gate class, `cacheKeyOf`), the
 *     edge cookie and the service header are stripped before the origin, and the member's answer keeps the origin's
 *     own `private, max-age` for their browser, LESS the copy's age on a hit (`browserCacheControl`): edge plus browser
 *     never keep an answer longer than the origin said, counted from when the origin made it.
 *
 * ⛔ THE ZONE ONLY: from any other hostname (workers.dev) the answer is 404.
 *
 * BOUNDED STALE-WHILE-REVALIDATE (2026-12-11). Measured 24 h to 2026-12-11 18:20Z: 67-74% of this cache's lookups
 * found an EXPIRED copy (ticker-meta and the snapshot live 300 s, so a symbol not asked for 5 min was an origin read
 * again). The origin now opts a route in with `stale-while-revalidate=S` in its Cache-Control (reference_cache.allow);
 * the copy is stored for its fresh time F plus min(S, the route's `staleCapS`). Inside F it is a hit as before. Past F
 * but inside F + S it is still served (`X-Ref-Edge: stale`, the browser told `max-age=0`: a stale copy never gets a
 * positive browser lifetime) while ONE background refresh per key per isolate (waitUntil) asks the origin with this
 * entitled member's own session and stores the new copy. Past F + S it is a miss. The entitlement, the gate class and
 * the key are exactly a hit's: only a read that may meet the fresh copy may meet the stale one. The directive itself is
 * for this edge alone: it is removed from every answer this Worker hands a browser (`forBrowser`).
 */

/**
 * Route prefix -> the longest the shared copy may live (s), whatever the origin says, and the GATE CLASS a member must
 * hold for the copy (none: the origin answers anyone the same).
 *
 * THE GATED ROUTES (2026-12-08). `/api/delisted/<sym>` and `/api/single-stock-etfs/<sym>` are PAID at the origin
 * (`require_paid` -> `is_paid_user` -> is_paid_or_trial), which refuses a `comped` plan that the edge entitlement
 * (`meets_plan_gate`) admits (review of #3549, N1). So the member token carries a second, signed statement: `g:"paid"`,
 * minted from THAT SAME predicate (api/chart_edge_token.py `gate_class`). Only a token that says so meets the copy of a
 * gated route, and the copy's key carries the class (`cacheKeyOf`), so no other class can ever read it. A comped
 * member (no `g`), a token minted before the claim existed, a service header: the origin answers, uncached, as before.
 * The answers themselves take no member input (delisted_registry.resolve(sym); ss.lookup(symbol)).
 */
export const GATE_PAID = "paid";
// `staleCapS` (2026-12-11): the longest a copy may be served STALE past its fresh time (the origin asks for its own
// window, reference_cache.*_EDGE_STALE_S; this is the ceiling). SHORT where the answer moves intraday (the snapshot's
// market cap, the meta), LONG where it changes only with a release or a filing (IPO day, the delisted registry, markers).
export const REFERENCE_ROUTES = [
  { prefix: "/api/ticker-meta/", capS: 3600, staleCapS: 600 },
  { prefix: "/api/ticker-ipo/", capS: 86400, staleCapS: 604800 },
  { prefix: "/api/chart/markers/", capS: 3600, staleCapS: 43200 },
  { prefix: "/api/research/snapshot/", capS: 600, staleCapS: 600 },
  // the registry changes only with a release (or a manual overlay import): the origin says 1 h (reference_cache.DELISTED_S)
  { prefix: "/api/delisted/", capS: 3600, staleCapS: 86400, gate: GATE_PAID },
  // a family the server rebuilds; the origin says 5 min (reference_cache.SINGLE_STOCK_ETFS_S)
  { prefix: "/api/single-stock-etfs/", capS: 300, staleCapS: 900, gate: GATE_PAID },
];
export const ZONE_HOST_RE = /(^|\.)uctintelligence\.com$/i;
/** One path segment after the prefix: `/api/ticker-meta/batch` (a POST), `/api/delisted/list` (the whole registry) and
 *  anything deeper are never ours. */
const SYMBOL_SEGMENT_RE = /^[A-Za-z0-9.\-:^=_]{1,24}$/;
const NEVER = new Set(["batch", "status", "rebuild", "list"]);

/** The route `pathname` belongs to, or null. */
export function referenceRouteOf(pathname) {
  if (typeof pathname !== "string") return null;
  for (const r of REFERENCE_ROUTES) {
    if (!pathname.startsWith(r.prefix)) continue;
    return symbolOf(pathname, r) === null ? null : r;
  }
  return null;
}

/**
 * The symbol a reference path names, DECODED (review of #4850, M1): the chart asks `encodeURIComponent(sym)`, so
 * `NASDAQ:BGIN`, `^VIX` and `ES=F` arrive as `NASDAQ%3ABGIN`, `%5EVIX`, `ES%3DF`. Tested raw they failed the symbol
 * test and were never a reference read at all. null when the segment is not one symbol (or not decodable).
 */
export function symbolOf(pathname, route) {
  if (typeof pathname !== "string" || !route || !pathname.startsWith(route.prefix)) return null;
  let seg;
  try { seg = decodeURIComponent(pathname.slice(route.prefix.length)); } catch (_e) { return null; }
  return SYMBOL_SEGMENT_RE.test(seg) && !NEVER.has(seg.toLowerCase()) ? seg : null;
}

/** Is `pathname` under a reference prefix at all (the Worker has the route), whether or not it is a reference read? */
export function underReferencePrefix(pathname) {
  return typeof pathname === "string" && REFERENCE_ROUTES.some((r) => pathname.startsWith(r.prefix));
}

/** The origin's keepable lifetime (s) from its Cache-Control, or 0 when it did not mark the answer keepable. */
export function originMaxAge(cacheControl) {
  const cc = String(cacheControl || "").toLowerCase();
  if (!cc || /(^|[,\s])(no-store|no-cache)([,\s=]|$)/.test(cc)) return 0;
  const m = cc.match(/(?:^|[,\s])max-age=(\d+)/);
  return m ? Number(m[1]) : 0;
}

/** The stale window (s) the origin asked this edge for (`stale-while-revalidate=S` in its Cache-Control), or 0. */
export function originStaleS(cacheControl) {
  if (originMaxAge(cacheControl) <= 0) return 0;          // nothing keepable has no stale window either
  const m = String(cacheControl || "").toLowerCase().match(/(?:^|[,\s])stale-while-revalidate=(\d+)/);
  return m ? Number(m[1]) : 0;
}

/** The origin's Cache-Control as a browser may see it: the edge-only `stale-while-revalidate` removed. */
export function forBrowser(cacheControl) {
  if (cacheControl == null) return cacheControl;
  return String(cacheControl).split(",").map((p) => p.trim())
    .filter((p) => p && !/^stale-while-revalidate(=|$)/i.test(p)).join(", ");
}

/**
 * The Cache API key of one read. An ungated route: the URL alone (unchanged since 2026-12-01). A gated route: the URL
 * under `/__ref-gate/<class>/`, a path no route reaches and no client URL can equal, so a copy filled for one gate class
 * can never be read under another (and never under the bare URL).
 */
export function cacheKeyOf(url, route, gate) {
  // ONE key per symbol however the request spelled it: the path rebuilt as `encodeURIComponent(symbol)` (a plain
  // symbol's path is unchanged by this, so the keys stored before it stay readable)
  const sym = symbolOf(url.pathname, route);
  const path = sym === null ? url.pathname : `${route.prefix}${encodeURIComponent(sym)}`;
  if (!route || !route.gate) return new Request(`${url.origin}${path}${url.search}`, { method: "GET" });
  return new Request(`${url.origin}/__ref-gate/${encodeURIComponent(String(gate))}${path}${url.search}`,
                     { method: "GET" });
}

/**
 * Anything else under a reference prefix (`/api/ticker-meta/batch`, a segment that is not one symbol): the origin's
 * answer, untouched, except that the edge-only `stale-while-revalidate` never reaches a browser (defence in depth,
 * review of #4850 M1: the routes' own handlers are the only ones that set it).
 */
export async function referencePassThrough(request, fetchImpl = fetch) {
  const r = await fetchImpl(request);
  const cc = r.headers.get("cache-control");
  if (!cc || !/stale-while-revalidate/i.test(cc)) return r;
  const res = new Response(r.body, r);
  res.headers.set("Cache-Control", forBrowser(cc));
  return res;
}

/**
 * The member's browser lifetime for a copy `ageS` seconds old: the origin's own `max-age` LESS the copy's age, so the
 * edge and the browser together never hold an answer longer than the origin said it may be kept from the moment it was
 * made (a direct origin read's own bound). `private` is kept from the origin's header; 0 when nothing is left.
 */
export function browserCacheControl(originCC, ageS) {
  const n = originMaxAge(originCC);
  const left = Math.max(0, n - Math.max(0, Math.floor(Number(ageS) || 0)));
  return `private, max-age=${left}`;
}

/** The background refreshes running in THIS isolate, by cache key: at most one per key. */
const REFRESHING = new Set();
/** (review of #4850, L3) A refresh gives up after this long (its fetch aborted), so its key is always released. */
export const REFRESH_TIMEOUT_MS = 10_000;

/** One origin read for this entitled request; stores the answer when the origin marked it keepable. */
async function fillFrom(out, { key, route, cache, fetchImpl, now, waitUntil }) {
  const r = await fetchImpl(out, { cache: "no-store" });
  const cc = r.headers.get("cache-control");
  const keep = r.status === 200 && !r.headers.has("set-cookie") ? Math.min(originMaxAge(cc), route.capS) : 0;
  if (keep <= 0) return { r, body: null };
  const stale = Math.min(originStaleS(cc), route.staleCapS || 0);
  const life = keep + stale;
  const body = await r.arrayBuffer();
  const stored = new Response(body, { status: 200, headers: {
    "content-type": r.headers.get("content-type") || "application/json",
    "cache-control": `public, s-maxage=${life}, max-age=${life}`,
    "x-ref-browser-cc": forBrowser(cc) || "",
    "x-ref-stored-at": String(Math.floor(now() / 1000)),
    "x-ref-fresh-s": String(keep),
  } });
  const put = Promise.resolve().then(() => cache.put(key, stored)).catch(() => {});
  if (waitUntil) waitUntil(put); else await put;
  return { r, body };
}

/** classify's answer, either the old string form or `{ entitled, gate }`. */
function readClass(c) {
  if (c && typeof c === "object") return { entitled: c.entitled === true || c.entitled === "entitled", gate: c.gate || null };
  return { entitled: c === "entitled", gate: null };
}

/**
 * Answer one reference read.
 *   classify(request) -> Promise<{ entitled: boolean, gate: "paid" | null }>  (or the old "entitled" | "not-entitled")
 *   strip(headers)     removes the edge cookie and the service header
 *   cache              the Cache API store (caches.default); a parameter so the rails can see it
 *   waitUntil(p)       ctx.waitUntil, so the store finishes after the answer is sent
 */
export async function handleReference(request, { classify, strip, cache, waitUntil, fetchImpl = fetch, now = Date.now,
                                                 refreshTimeoutMs = REFRESH_TIMEOUT_MS } = {}) {
  const url = new URL(request.url);
  const route = referenceRouteOf(url.pathname);
  if (!ZONE_HOST_RE.test(url.hostname) || !route) {
    return new Response(JSON.stringify({ error: "not_found" }), {
      status: 404, headers: { "content-type": "application/json", "cache-control": "no-store" },
    });
  }
  let cls = { entitled: false, gate: null };
  try { cls = readClass(await classify(request)); } catch (_e) { cls = { entitled: false, gate: null }; }
  // ⛔ A gated route meets the copy only for a member whose signed token holds that route's gate class.
  const entitled = cls.entitled && (!route.gate || cls.gate === route.gate);
  const headers = new Headers(request.headers);
  headers.delete("host");
  try { strip(headers); } catch (_e) { /* the origin ignores both */ }
  const method = String(request.method || "GET").toUpperCase();
  const out = new Request(url.toString(), { method: request.method, headers, redirect: "manual" });

  // every answer from the origin: its own headers, less the edge-only stale directive
  const fromOrigin = (r, body, edge) => {
    const res = new Response(body, r);
    if (res.headers.has("cache-control")) res.headers.set("Cache-Control", forBrowser(res.headers.get("cache-control")));
    res.headers.set("X-Ref-Edge", edge);
    return res;
  };

  if (!(entitled && method === "GET" && cache)) {
    const r = await fetchImpl(out, { cache: "no-store" });
    return fromOrigin(r, r.body, "origin");
  }

  const key = cacheKeyOf(url, route, cls.gate);
  const fill = { key, route, cache, fetchImpl, now, waitUntil };
  let hit = null;
  try { hit = await cache.match(key); } catch (_e) { hit = null; }
  if (hit) {
    const storedAt = Number(hit.headers.get("X-Ref-Stored-At"));
    const age = Number.isFinite(storedAt) && storedAt > 0 ? Math.floor(now() / 1000) - storedAt : 0;
    // a copy stored before 2026-12-11 has no fresh time: it is fresh for as long as the Cache API keeps it (as before)
    const freshRaw = hit.headers.get("X-Ref-Fresh-S");
    const fresh = freshRaw === null ? Infinity : Number(freshRaw);
    const lifeM = String(hit.headers.get("cache-control") || "").match(/s-maxage=(\d+)/);
    const isFresh = !(age > fresh);
    if (isFresh || (lifeM && age <= Number(lifeM[1]))) {
      const res = new Response(hit.body, hit);
      res.headers.delete("X-Ref-Browser-CC");
      res.headers.delete("X-Ref-Fresh-S");
      if (isFresh) {
        res.headers.set("Cache-Control", browserCacheControl(hit.headers.get("X-Ref-Browser-CC"), age));
        res.headers.set("X-Ref-Edge", "hit");
        return res;
      }
      // ⭐ STALE, inside its window: served now, never kept by the browser, refreshed once in the background
      res.headers.set("Cache-Control", "private, max-age=0");
      res.headers.set("X-Ref-Edge", "stale");
      if (!REFRESHING.has(key.url)) {
        REFRESHING.add(key.url);
        const ctl = typeof AbortController === "function" ? new AbortController() : null;
        let timer = null;
        const refresh = Promise.race([
          fillFrom(new Request(out, ctl ? { signal: ctl.signal } : undefined), { ...fill, waitUntil: null }),
          new Promise((_ok, fail) => {
            timer = setTimeout(() => { try { if (ctl) ctl.abort(); } catch (_e) { /* nothing to abort */ }
                                       fail(new Error("refresh timed out")); }, refreshTimeoutMs);
          }),
        ]).catch(() => {}).finally(() => { clearTimeout(timer); REFRESHING.delete(key.url); });
        if (waitUntil) waitUntil(refresh);
      }
      return res;
    }
    // past its whole window (the Cache API has not dropped it yet): a miss
  }

  const { r, body } = await fillFrom(out, fill);
  if (body !== null) return fromOrigin(r, body, "miss-stored");
  return fromOrigin(r, r.body, "miss");
}
