/**
 * `/api/bars-history/*` at the edge: the shared Cloudflare cache, reachable ONLY by an entitled request.
 *
 * WHY (2026-11-29, measured on production). The web pod answers `/api/bars-history/<sym>?...&d=<sealed day>` with
 * `public, max-age=31536000, immutable` (api/routers/bars.py `_history_response`), and the zone's cache keeps it. The
 * origin checks entitlement (`require_bars_access`), but a cache HIT never reaches the origin: an ANONYMOUS
 *   GET /api/bars-history/MSFT?tf=D&bars=12500&d=2026-11-27
 * answered 200, cf-cache-status HIT, 195,794 bytes, with no cookie at all, while an uncached symbol (AEHL) answered the
 * origin's 401 (BYPASS). Every deep history a member had ever filled was readable by anyone.
 *
 * THE RULE. The route now runs this Worker, and ONLY an entitled request (a valid member edge cookie, or a valid
 * render/service header: worker.js `classifyRequest`) may be answered through the zone's cache. Everything else is
 * forwarded to the origin with the cache BYPASSED (`cache: "no-store"`: neither read nor written), so the origin's own
 * gate answers it: an anonymous caller gets the origin's 401, a member whose edge cookie has lapsed is still served by
 * the origin from their session (slower, never refused), and a caller that merely CLAIMS to be a service (an
 * `Authorization` header the edge cannot verify) is checked by the origin, never handed the cached copy.
 *
 * WHAT DOES NOT CHANGE FOR A MEMBER. The entitled read is the same URL on the same zone, so it meets the same cache
 * entry it met before (same key: Cloudflare's default key has no cookie in it) and the same origin on a miss, which
 * still sees the member's session cookie. The edge cookie and the service header are stripped before the origin, as on
 * `/api/bars`: an entitlement artifact never travels past the component that verifies it.
 *
 * ⛔ THE ZONE ONLY. A same-zone subrequest goes to the zone's cache and origin; from any other hostname (the
 * workers.dev alternate entrance) there is no cache this Worker may answer from, so it answers 404 there.
 */

export const BARS_HISTORY_PREFIX = "/api/bars-history/";
/** The zone this route serves. A request for any other host is not ours to answer from the zone's cache. */
export const ZONE_HOST_RE = /(^|\.)uctintelligence\.com$/i;

/** Is `pathname` a bars-history read? */
export function isBarsHistoryPath(pathname) {
  return typeof pathname === "string" && pathname.startsWith(BARS_HISTORY_PREFIX)
    && pathname.length > BARS_HISTORY_PREFIX.length;
}

/**
 * Answer one `/api/bars-history/` request.
 *   classify(request) -> Promise<"entitled" | "not-entitled">   (worker.js: the cryptographic check, never the shape)
 *   strip(headers)     removes the edge cookie and the service header (worker.js, one implementation)
 *   standin(url, ask)  a COIN's read, entitled GET only (2026-12-25, coins.js): `ask(signal)` is the read below; it
 *                      answers that, or bars-api's while web restarts
 * `fetchImpl(request, init)` is the platform fetch (a parameter so the rails can see the init).
 */
export async function handleBarsHistory(request, { classify, strip, fetchImpl = fetch, standin = null } = {}) {
  const url = new URL(request.url);
  if (!ZONE_HOST_RE.test(url.hostname)) {
    return new Response(JSON.stringify({ error: "not_found" }), {
      status: 404, headers: { "content-type": "application/json", "cache-control": "no-store" },
    });
  }
  let entitled = false;
  try { entitled = (await classify(request)) === "entitled"; } catch (_e) { entitled = false; }
  const headers = new Headers(request.headers);
  headers.delete("host");
  try { strip(headers); } catch (_e) { /* the origin ignores both; a failed strip is not a reason to refuse */ }
  const method = String(request.method || "GET").toUpperCase();
  const readable = method === "GET" || method === "HEAD";
  const out = new Request(url.toString(), { method: request.method, headers, redirect: "manual" });
  // ⭐ ENTITLED: the zone's cache, exactly as before this Worker had the route.
  if (entitled && readable) {
    const ask = async (signal) => {
      const r = await (signal ? fetchImpl(out, { signal }) : fetchImpl(out));
      const res = new Response(r.body, r);
      res.headers.set("X-Bars-Edge", "history-cache");
      return res;
    };
    if (!standin || method !== "GET") return ask();
    return standin(url, ask);
  }
  // ⛔ NOT ENTITLED (or not a read): the origin decides, and the cache is neither read nor written.
  const r = await fetchImpl(out, { cache: "no-store" });
  const res = new Response(r.body, r);
  res.headers.set("X-Bars-Edge", "history-origin");
  return res;
}
