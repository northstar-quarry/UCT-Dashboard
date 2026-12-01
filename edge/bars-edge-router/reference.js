/**
 * The per-symbol REFERENCE reads at the edge: ticker meta, ticker IPO, chart markers, research snapshot and the
 * single-stock ETF family (NOT YET: see REFERENCE_ROUTES), answered from Cloudflare's cache for an ENTITLED member.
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
 *   * The cache key is the URL alone (no cookie, no header), the edge cookie and the service header are stripped
 *     before the origin, and the member's answer keeps the origin's own `private, max-age` for their browser.
 *
 * ⛔ THE ZONE ONLY: from any other hostname (workers.dev) the answer is 404.
 */

/** Route prefix -> the longest the shared copy may live (s), whatever the origin says. */
export const REFERENCE_ROUTES = [
  { prefix: "/api/ticker-meta/", capS: 3600 },
  { prefix: "/api/ticker-ipo/", capS: 86400 },
  { prefix: "/api/chart/markers/", capS: 3600 },
  { prefix: "/api/research/snapshot/", capS: 600 },
];
// ⛔ NOT /api/single-stock-etfs/ (review of #3549, N1): its origin gate (`require_paid` -> is_paid_or_trial) refuses a
// `comped` plan that the edge entitlement (meets_plan_gate) admits, so a comped member would be 402 at the origin and
// a hit here. It joins when the two gates are one predicate (follow-up), never before.
export const ZONE_HOST_RE = /(^|\.)uctintelligence\.com$/i;
/** One path segment after the prefix: `/api/ticker-meta/batch` (a POST) and anything deeper are never ours. */
const SYMBOL_SEGMENT_RE = /^[A-Za-z0-9.\-:^=_]{1,24}$/;
const NEVER = new Set(["batch", "status", "rebuild"]);

/** The route `pathname` belongs to, or null. */
export function referenceRouteOf(pathname) {
  if (typeof pathname !== "string") return null;
  for (const r of REFERENCE_ROUTES) {
    if (!pathname.startsWith(r.prefix)) continue;
    const seg = pathname.slice(r.prefix.length);
    if (!SYMBOL_SEGMENT_RE.test(seg) || NEVER.has(seg.toLowerCase())) return null;
    return r;
  }
  return null;
}

/** The origin's keepable lifetime (s) from its Cache-Control, or 0 when it did not mark the answer keepable. */
export function originMaxAge(cacheControl) {
  const cc = String(cacheControl || "").toLowerCase();
  if (!cc || /(^|[,\s])(no-store|no-cache)([,\s=]|$)/.test(cc)) return 0;
  const m = cc.match(/(?:^|[,\s])max-age=(\d+)/);
  return m ? Number(m[1]) : 0;
}

/**
 * Answer one reference read.
 *   classify(request) -> Promise<"entitled" | "not-entitled">
 *   strip(headers)     removes the edge cookie and the service header
 *   cache              the Cache API store (caches.default); a parameter so the rails can see it
 *   waitUntil(p)       ctx.waitUntil, so the store finishes after the answer is sent
 */
export async function handleReference(request, { classify, strip, cache, waitUntil, fetchImpl = fetch, now = Date.now } = {}) {
  const url = new URL(request.url);
  const route = referenceRouteOf(url.pathname);
  if (!ZONE_HOST_RE.test(url.hostname) || !route) {
    return new Response(JSON.stringify({ error: "not_found" }), {
      status: 404, headers: { "content-type": "application/json", "cache-control": "no-store" },
    });
  }
  let entitled = false;
  try { entitled = (await classify(request)) === "entitled"; } catch (_e) { entitled = false; }
  const headers = new Headers(request.headers);
  headers.delete("host");
  try { strip(headers); } catch (_e) { /* the origin ignores both */ }
  const method = String(request.method || "GET").toUpperCase();
  const out = new Request(url.toString(), { method: request.method, headers, redirect: "manual" });

  if (!(entitled && method === "GET" && cache)) {
    const r = await fetchImpl(out, { cache: "no-store" });
    const res = new Response(r.body, r);
    res.headers.set("X-Ref-Edge", "origin");
    return res;
  }

  const key = new Request(url.toString(), { method: "GET" });
  let hit = null;
  try { hit = await cache.match(key); } catch (_e) { hit = null; }
  if (hit) {
    const res = new Response(hit.body, hit);
    res.headers.set("Cache-Control", res.headers.get("X-Ref-Browser-CC") || "private, max-age=60");
    res.headers.delete("X-Ref-Browser-CC");
    res.headers.set("X-Ref-Edge", "hit");
    return res;
  }

  const r = await fetchImpl(out, { cache: "no-store" });
  const keep = r.status === 200 && !r.headers.has("set-cookie") ? Math.min(originMaxAge(r.headers.get("cache-control")), route.capS) : 0;
  if (keep > 0) {
    const body = await r.arrayBuffer();
    const stored = new Response(body, { status: 200, headers: {
      "content-type": r.headers.get("content-type") || "application/json",
      "cache-control": `public, s-maxage=${keep}, max-age=${keep}`,
      "x-ref-browser-cc": r.headers.get("cache-control") || "",
      "x-ref-stored-at": String(Math.floor(now() / 1000)),
    } });
    const put = Promise.resolve().then(() => cache.put(key, stored)).catch(() => {});
    if (waitUntil) waitUntil(put); else await put;
    const res = new Response(body, r);
    res.headers.set("X-Ref-Edge", "miss-stored");
    return res;
  }
  const res = new Response(r.body, r);
  res.headers.set("X-Ref-Edge", "miss");
  return res;
}
