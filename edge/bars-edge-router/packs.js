/**
 * The device-pack SHARDS at the edge: `/api/barspack/<date>/<idx|delta|hot|spark>`, `/api/intradaypack/<date>/<idx|delta>`
 * and `/api/earningspack/<version>/<idx>`, answered from a copy THIS Worker keeps, for an ENTITLED request only.
 *
 * WHY (Cloudflare, 24 h to 2026-12-11 18:20Z). The shards answer `immutable` for a year, yet every one was DYNAMIC: no
 * Cache Rule and no Worker route covers them, so each first look on each device paid the origin, about 230-250 ms TTFB
 * for 1.75-2.8 MB (10.4 GB a day of barspack, 3.6 GB of intradaypack), all of it read from R2 by web's leader.
 *
 * ⛔⛔ NEVER A PLAIN CACHE RULE. All three are PAID at the origin (`require_bars_access`; the intraday pack is MEMBER
 * under the open-reads gate). A zone Cache Rule would serve a HIT without ever reaching that gate: exactly the
 * 2026-11-29 finding on `/api/bars-history` (an ANONYMOUS request answered 200 HIT with a member's history).
 *
 * THE RULE (the reference reads' pattern, reference.js, on the Cache API):
 *   * ONLY an entitled request (a valid member edge cookie, or a valid render/service header: worker.js
 *     `classifyRequest`, the same `meets_plan_gate` predicate `require_bars_access` uses) may be answered from the copy,
 *     or fill it. Everything else (anonymous, a lapsed or forged token, a non-GET, a query string) goes to the origin
 *     with the cache bypassed, so the origin's own gate answers it (a lapsed member is served from the session).
 *   * The copy is THIS WORKER's, never the zone's: its key is the shard path on an internal host (`PACK_KEY_ORIGIN`),
 *     which no client URL can name and no zone request can look up. Removing the route (rollback) leaves nothing a
 *     zone request can reach.
 *   * ONLY what the origin marked `immutable` with a positive max-age, answered 200 without Set-Cookie, is kept: a 404
 *     for a shard not yet published (no-store) never is. The copy lives at most the route's cap (`capS`): a day for a
 *     DATE-keyed pack (a new date is a new URL every session), 30 days for the CONTENT-keyed earnings pack.
 *   * The member's browser gets the origin's own Cache-Control, unchanged (the URL is immutable either way).
 *   * The body is kept as the origin's content, DECODED (reading a fetched body decodes its Content-Encoding), and is
 *     served without a Content-Encoding: Cloudflare compresses it for the browser as it does any JSON answer.
 *   * Manifests and every other pack path (`manifest`, `changed`, the admin boards) are NOT shards: forwarded untouched,
 *     exactly as before the route existed.
 *
 * ⛔ THE ZONE ONLY: from any other hostname (workers.dev) a pack path is answered 404.
 */

export const PACK_PREFIXES = ["/api/barspack/", "/api/intradaypack/", "/api/earningspack/"];
const DAY_S = 86400;
export const PACK_ROUTES = [
  // one date (ET session) per URL; shards, the delta, the hot set and the sparklines (barspack_router.py)
  { family: "barspack", re: /^\/api\/barspack\/\d{4}-\d{2}-\d{2}\/(?:\d{1,4}|delta|hot|spark)$/, capS: DAY_S },
  // closed sessions only, by construction (api/services/intradaypack.py)
  { family: "intradaypack", re: /^\/api\/intradaypack\/\d{4}-\d{2}-\d{2}\/(?:\d{1,4}|delta)$/, capS: DAY_S },
  // the version IS a hash of the content (earningspack_router.py)
  { family: "earningspack", re: /^\/api\/earningspack\/[A-Za-z0-9]{1,40}\/\d{1,4}$/, capS: 30 * DAY_S },
];
/** The copy's key host: internal, never the zone's (tail.js keeps its local copy the same way). */
export const PACK_KEY_ORIGIN = "https://bars-pack.internal";
export const ZONE_HOST_RE = /(^|\.)uctintelligence\.com$/i;

/** Is `pathname` under one of the three pack prefixes (the Worker has the route)? */
export function isPackPath(pathname) {
  return typeof pathname === "string" && PACK_PREFIXES.some((p) => pathname.startsWith(p));
}

/** The shard route `url` names (path only, NO query string), or null. */
export function packShardOf(url) {
  if (!url || url.search) return null;
  return PACK_ROUTES.find((r) => r.re.test(url.pathname)) || null;
}

/** The origin's keepable lifetime (s): its max-age when it marked the answer `immutable`, else 0. */
export function immutableMaxAge(cacheControl) {
  const cc = String(cacheControl || "").toLowerCase();
  if (!/(?:^|[,\s])immutable(?:[,\s]|$)/.test(cc) || /(?:^|[,\s])(no-store|no-cache)(?:[,\s=]|$)/.test(cc)) return 0;
  const m = cc.match(/(?:^|[,\s])max-age=(\d+)/);
  return m ? Number(m[1]) : 0;
}

/** The copy's key: the shard path on the internal host. */
export function packKeyOf(url) {
  return new Request(`${PACK_KEY_ORIGIN}${url.pathname}`, { method: "GET" });
}

const INTERNAL = ["x-pack-browser-cc", "x-pack-stored-at"];

/**
 * Answer one pack request.
 *   classify(request) -> Promise<"entitled" | "not-entitled">   (worker.js: the cryptographic check, never the shape)
 *   strip(headers)     removes the edge cookie and the service header
 *   cache              the Cache API store (caches.default)
 *   waitUntil(p)       ctx.waitUntil, so the store finishes after the answer is sent
 */
export async function handlePack(request, { classify, strip, cache, waitUntil, fetchImpl = fetch, now = Date.now } = {}) {
  const url = new URL(request.url);
  if (!ZONE_HOST_RE.test(url.hostname)) {
    return new Response(JSON.stringify({ error: "not_found" }), {
      status: 404, headers: { "content-type": "application/json", "cache-control": "no-store" },
    });
  }
  const route = packShardOf(url);
  // a manifest, `changed`, an admin board, a shard URL with a query: exactly what it was before the route existed
  if (!route) return fetchImpl(request);

  let entitled = false;
  try { entitled = (await classify(request)) === "entitled"; } catch (_e) { entitled = false; }
  const headers = new Headers(request.headers);
  headers.delete("host");
  try { strip(headers); } catch (_e) { /* the origin ignores both */ }
  const method = String(request.method || "GET").toUpperCase();
  const out = new Request(url.toString(), { method: request.method, headers, redirect: "manual" });

  // ⛔ NOT ENTITLED (or not a GET, or no cache): the origin decides, and the copy is neither read nor written.
  if (!(entitled && method === "GET" && cache)) {
    const r = await fetchImpl(out, { cache: "no-store" });
    const res = new Response(r.body, r);
    res.headers.set("X-Pack-Edge", "origin");
    return res;
  }

  const key = packKeyOf(url);
  let hit = null;
  try { hit = await cache.match(key); } catch (_e) { hit = null; }
  if (hit) {
    const res = new Response(hit.body, hit);
    res.headers.set("Cache-Control", hit.headers.get("x-pack-browser-cc") || "no-store");
    for (const h of INTERNAL) res.headers.delete(h);
    res.headers.set("X-Pack-Edge", "hit");
    return res;
  }

  const r = await fetchImpl(out, { cache: "no-store" });
  const cc = r.headers.get("cache-control") || "";
  const keep = r.status === 200 && !r.headers.has("set-cookie") && r.body ? Math.min(immutableMaxAge(cc), route.capS) : 0;
  if (keep <= 0) {
    const res = new Response(r.body, r);
    res.headers.set("X-Pack-Edge", "miss");
    return res;
  }
  // the body as read (decoded): one branch to the member, one to the copy
  const [toMember, toCopy] = r.body.tee();
  const type = r.headers.get("content-type") || "application/json";
  const stored = new Response(toCopy, { status: 200, headers: {
    "content-type": type,
    "cache-control": `public, s-maxage=${keep}, max-age=${keep}`,
    "x-pack-browser-cc": cc,
    "x-pack-stored-at": String(Math.floor(now() / 1000)),
  } });
  const put = Promise.resolve().then(() => cache.put(key, stored)).catch(() => {});
  if (waitUntil) waitUntil(put); else await put;
  return new Response(toMember, { status: 200, headers: {
    "content-type": type, "vary": "Accept-Encoding", "cache-control": cc, "x-pack-edge": "miss-stored" } });
}
