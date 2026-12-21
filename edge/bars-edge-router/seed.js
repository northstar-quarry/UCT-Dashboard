/**
 * First-frame seed at the edge: `/api/seed/v1/...` served straight from R2, never through the web pod.
 *
 *   /api/seed/v1/latest.json              the manifest: build id, as-of session, per-timeframe url/bytes/sha256
 *   /api/seed/v1/<build>/<tf>.ffs         one timeframe's whole pack (docs/charts/first-frame-seed-format.md)
 *   /api/seed/v1/<build>/<tf>.delta.ffs   that timeframe's daily delta from the previous build (spec section 10)
 *   /api/seed/v1/<build>/v2/<tf>.ffs      (DUAL-PUBLISH, 2026-12-19) a D / W / M pack's format version 2 copy (and its delta)
 *
 * WHY THE EDGE. Every member downloads every pack (tens of MB) once per build. The web pod is one Python
 * process; a download that size per member would hold it for seconds each. Here an entitled request is one
 * R2 read (or this data center's Cache API copy), and no origin is asked at all.
 *
 * WHAT IS TRUSTED. Nothing from the URL reaches the bucket except through the two exact patterns below
 * (`<build>` = YYYYMMDDTHHMMZ, `<tf>` one of 1 5 15 30 60 D W M). The pack carries its own integrity: the
 * manifest's sha256 for the whole file and a column CRC per symbol, both checked on the device.
 *
 * CACHING. A pack URL names one immutable build: `private, max-age=31536000, immutable`. `private`
 * because it is entitled data and must never sit in a SHARED HTTP cache; the Worker keeps its own copy of
 * a whole pack in the data center's Cache API under /api/seed/__edge/ (a path only this Worker serves, so
 * the copy is reachable only through handleSeed, i.e. after the entitlement check, exactly as history.js
 * does for pieces). The manifest changes every build: `private, max-age=60`, never copied.
 * (2026-12-09) It carries R2's ETag, and an `If-None-Match` that still names it is answered 304 with no body (R2's own
 * conditional read, so not even the object is read): the leader re-checks it every few minutes while tonight's build
 * is due (app/src/data/deviceStore/successor.js), and the browser revalidates with `cache: 'no-cache'`.
 *
 * RANGES. A single `Range: bytes=a-b` / `a-` / `-n` is answered 206 from R2 (resuming an interrupted
 * download); an unsatisfiable one 416. Ranged reads bypass the edge copy.
 *
 * ⛔ NEVER TEE A BIG PACK (2026-11-28, review of zero-network PR 3.1: the full-depth D pack is 128.8 MB). A tee
 * buffers whatever the faster branch has read and the slower has not: with the Cache API reading at data-center
 * speed and a member on a slow link, that gap grows toward the whole pack, in the Worker's memory, next to the
 * 128 MB isolate limit (an exceeded limit resets every request on the isolate). A pack above `TEE_MAX_BYTES`
 * therefore goes to the client straight from R2, and the edge copy is filled from its OWN R2 read in waitUntil
 * (cache.put drains that stream at its own pace: nothing waits on the client). Small packs keep the tee.
 *
 * ENTITLEMENT IS ENFORCED HERE, like /api/hist/: a valid member cookie or a valid service header, or 401.
 *
 * Bindings: `env.SEED` (R2 bucket; falls back to `env.HISTORY`), `env.SEED_PREFIX` (default "ffseed/",
 * the key prefix the worker's builder uploads under, api/services/ffseed.py).
 */

import { parsePiecePath, handleSeedPiece } from "./seed_piece.js";

export const SEED_PREFIX_PATH = "/api/seed/";
export const PACK_TYPE = "application/vnd.uct.ffseed";
export const EDGE_KEY_PATH = "/api/seed/__edge/";
export const DEFAULT_PREFIX = "ffseed/";
export const PACK_EDGE_TTL = 31536000;
const FOREVER = "private, max-age=31536000, immutable";
const SHORT = "private, max-age=60";
const BUILD_RE = /^\d{8}T\d{4}Z$/;
/** Above this a whole-pack GET is never teed (see the header): 16 MiB, far under the isolate's 128 MB. */
export const TEE_MAX_BYTES = 16 * 1024 * 1024;
// (2026-12-02) W and M: the served weekly / monthly rows as their own packs (api/services/ffseed.py `WM_TFS`)
const TFS = new Set(["1", "5", "15", "30", "60", "D", "W", "M"]);
const EXT_TFS = new Set(["1", "5", "15", "30", "60", "D"]);
const ETH_TFS = new Set(["1", "5", "15", "30", "60"]);
const V2_TFS = new Set(["D", "W", "M"]);

/** What a seed path names, or null when it is not exactly one of the two forms. */
export function parseSeedPath(pathname) {
  if (typeof pathname !== "string" || !pathname.startsWith(SEED_PREFIX_PATH)) return null;
  const parts = pathname.slice(SEED_PREFIX_PATH.length).split("/");
  if (parts[0] !== "v1") return null;
  if (parts.length === 2 && parts[1] === "latest.json") return { kind: "manifest", key: "latest.json" };
  // one symbol's window: /api/seed/v1/<build>/<tf>/sym/<s-SYMBOL> (seed_piece.js, zero-network A)
  if (parts.length === 5 && parts[3] === "sym") return parsePiecePath(parts.slice(1).join("/"));
  if (parts.length === 3 && BUILD_RE.test(parts[1]) && parts[2].endsWith(".ffs")) {
    // `<tf>.ffs` (a full pack) or `<tf>.delta.ffs` (the daily delta from the previous build, api/services/ffseed_delta.py)
    const delta = parts[2].endsWith(".delta.ffs");
    const tf = parts[2].slice(0, delta ? -10 : -4);
    if (!TFS.has(tf)) return null;
    return { kind: "pack", key: `${parts[1]}/${tf}${delta ? ".delta" : ""}.ffs`, build: parts[1], tf, ...(delta ? { delta: true } : {}) };
  }
  // (2026-12-05) an EXT pack, whole: /api/seed/v1/<build>/ext/<tf>.ffs (api/services/ffseed.py `ext_entry`). The device
  // store downloads it beside the main pack so every published symbol is on the device. No delta form; W and M have none.
  if (parts.length === 4 && BUILD_RE.test(parts[1]) && parts[2] === "ext" && parts[3].endsWith(".ffs") && !parts[3].endsWith(".delta.ffs")) {
    const tf = parts[3].slice(0, -4);
    if (!EXT_TFS.has(tf)) return null;
    return { kind: "pack", key: `${parts[1]}/ext/${tf}.ffs`, build: parts[1], tf, ext: true };
  }
  // (2026-12-10) THE EXTENDED-HOURS PACKS (api/services/ffseed_eth.py), their own manifest and builds:
  // /api/seed/v1/eth/latest.json, /api/seed/v1/eth/<build>/<tf>.ffs and <tf>.delta.ffs. 1 / 5 / 15 / 30 / 60 only.
  if (parts.length === 3 && parts[1] === "eth" && parts[2] === "latest.json") return { kind: "manifest", key: "eth/latest.json" };
  if (parts.length === 4 && parts[1] === "eth" && BUILD_RE.test(parts[2]) && parts[3].endsWith(".ffs")) {
    const delta = parts[3].endsWith(".delta.ffs");
    const tf = parts[3].slice(0, delta ? -10 : -4);
    if (!ETH_TFS.has(tf)) return null;
    return { kind: "pack", key: `eth/${parts[2]}/${parts[3]}`, build: parts[2], tf, eth: true, ...(delta ? { delta: true } : {}) };
  }
  // (2026-12-13) ...and their EXT packs (every ticker of the ext universe, `ffseed_eth` THE EXT PACKS), with their deltas:
  // /api/seed/v1/eth/<build>/ext/<tf>.ffs and <tf>.delta.ffs
  if (parts.length === 5 && parts[1] === "eth" && BUILD_RE.test(parts[2]) && parts[3] === "ext" && parts[4].endsWith(".ffs")) {
    const delta = parts[4].endsWith(".delta.ffs");
    const tf = parts[4].slice(0, delta ? -10 : -4);
    if (!ETH_TFS.has(tf)) return null;
    return { kind: "pack", key: `eth/${parts[2]}/ext/${parts[4]}`, build: parts[2], tf, eth: true, ext: true, ...(delta ? { delta: true } : {}) };
  }
  // (2026-12-19) DUAL-PUBLISH (api/services/ffseed.py V2_DIR): the format version 2 copy of a pack beside its version 1 one,
  // under `<build>/v2/` (only D / W / M can differ: a series from before 1970 at a time base). Both are served:
  // /api/seed/v1/<build>/v2/<tf>.ffs and <tf>.delta.ffs, /api/seed/v1/<build>/v2/ext/D.ffs, and one symbol's window
  // /api/seed/v1/<build>/v2/D/sym/<s-SYMBOL> (seed_piece.js; a symbol at a time base is never served as a piece).
  if (parts.length >= 4 && BUILD_RE.test(parts[1]) && parts[2] === "v2") {
    const b = parts[1];
    if (parts.length === 4 && parts[3].endsWith(".ffs")) {
      const delta = parts[3].endsWith(".delta.ffs");
      const tf = parts[3].slice(0, delta ? -10 : -4);
      if (!V2_TFS.has(tf)) return null;
      return { kind: "pack", key: `${b}/v2/${tf}${delta ? ".delta" : ""}.ffs`, build: b, tf, v2: true, ...(delta ? { delta: true } : {}) };
    }
    if (parts.length === 5 && parts[3] === "ext" && parts[4] === "D.ffs") {
      return { kind: "pack", key: `${b}/v2/ext/D.ffs`, build: b, tf: "D", ext: true, v2: true };
    }
    if (parts.length === 6 && parts[3] === "D" && parts[4] === "sym") {
      const p = parsePiecePath(`${b}/D/sym/${parts[5]}`);
      return p ? { ...p, key: `${b}/v2/D.ffs`, extKey: `${b}/v2/ext/D.ffs`, v2: true } : null;
    }
    return null;
  }
  return null;
}

/** One `bytes=` range of an object of `size` bytes: {offset, length}, null (no Range header), or
 *  "unsatisfiable". Multi-range and malformed headers are treated as no Range (the whole object). */
export function parseRange(header, size) {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header).trim());
  if (!m || (m[1] === "" && m[2] === "")) return null;
  if (m[1] === "") {                                   // suffix: the last n bytes
    const n = Number(m[2]);
    if (!Number.isSafeInteger(n) || n <= 0) return "unsatisfiable";
    const len = Math.min(n, size);
    return { offset: size - len, length: len };
  }
  const a = Number(m[1]);
  const b = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || a >= size || b < a) return "unsatisfiable";
  return { offset: a, length: b - a + 1 };
}

function plain(status, error, extra = {}) {
  return new Response(JSON.stringify({ error }), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", "x-bars-edge": "seed", ...extra },
  });
}

function defaultCache() {
  try { return typeof caches !== "undefined" && caches.default ? caches.default : null; } catch (_e) { return null; }
}

/** The Cache API key for one pack, on a path only this Worker serves. */
export function edgeCacheKey(origin, key) {
  return `${origin}${EDGE_KEY_PATH}${encodeURI(key)}`;
}

function packHeaders(extra) {
  return { "content-type": PACK_TYPE, "cache-control": FOREVER, "accept-ranges": "bytes", ...extra };
}

/**
 * Answer one `/api/seed/` request. `entitled` is `async (request) => boolean`: worker.js's cryptographic
 * check. `opts.cache` overrides the Cache API (tests).
 */
export async function handleSeed(request, env, entitled, ctx, { cache = defaultCache() } = {}) {
  const url = new URL(request.url);
  if (request.method !== "GET" && request.method !== "HEAD") return plain(405, "method_not_allowed", { allow: "GET, HEAD" });
  const what = parseSeedPath(url.pathname);
  if (!what) return plain(404, "not_found");
  let ok = false;
  try { ok = (await entitled(request)) === true; } catch (_e) { ok = false; }
  if (!ok) return plain(401, "not_entitled");
  const bucket = env && (env.SEED || env.HISTORY);
  if (!bucket) return plain(503, "seed_not_configured", { "retry-after": "30" });
  if (what.kind === "piece") {
    try { return await handleSeedPiece(request, env, what, ctx, { cache }); } catch (_e) { return plain(503, "seed_unavailable", { "retry-after": "2" }); }
  }
  const key = (typeof env.SEED_PREFIX === "string" ? env.SEED_PREFIX : DEFAULT_PREFIX) + what.key;
  const head = request.method === "HEAD";

  try {
    if (what.kind === "manifest") {
      const inm = request.headers.get("if-none-match");
      const obj = await bucket.get(key, inm ? { onlyIf: request.headers } : undefined);
      if (!obj) return plain(404, "no_seed_published", { "cache-control": SHORT });
      const etag = typeof obj.httpEtag === "string" && obj.httpEtag ? { etag: obj.httpEtag } : {};
      // R2 answers an object WITHOUT a body when the precondition failed: the client's copy is current
      if (inm && !("body" in obj)) {
        return new Response(null, { status: 304, headers: { "cache-control": SHORT, "x-bars-edge": "seed", ...etag } });
      }
      return new Response(head ? null : obj.body, {
        status: 200, headers: { "content-type": "application/json", "cache-control": SHORT, "x-bars-edge": "seed", ...etag },
      });
    }

    const rangeHeader = request.headers.get("range");
    if (rangeHeader) {
      const meta = await bucket.head(key);
      if (!meta) return plain(404, "no_such_pack", { "cache-control": SHORT });
      const r = parseRange(rangeHeader, meta.size);
      if (r === "unsatisfiable") return plain(416, "range_not_satisfiable", { "content-range": `bytes */${meta.size}` });
      if (r) {
        const obj = await bucket.get(key, { range: { offset: r.offset, length: r.length } });
        if (!obj) return plain(404, "no_such_pack", { "cache-control": SHORT });
        return new Response(head ? null : obj.body, {
          status: 206,
          headers: packHeaders({
            "content-length": String(r.length), "content-range": `bytes ${r.offset}-${r.offset + r.length - 1}/${meta.size}`,
            "x-bars-edge": "seed",
          }),
        });
      }
    }

    const ck = cache ? edgeCacheKey(url.origin, key) : null;
    if (ck) {
      try {
        const hit = await cache.match(ck);
        if (hit) {
          return new Response(head ? null : hit.body, {
            status: 200,
            headers: packHeaders({ "content-length": hit.headers.get("content-length") || "", "x-bars-edge": "seed-edge" }),
          });
        }
      } catch (_e) { /* a broken cache is a miss */ }
    }
    if (head) {
      const meta = await bucket.head(key);
      if (!meta) return plain(404, "no_such_pack", { "cache-control": SHORT });
      return new Response(null, { status: 200, headers: packHeaders({ "content-length": String(meta.size), "x-bars-edge": "seed" }) });
    }
    const obj = await bucket.get(key);
    if (!obj) return plain(404, "no_such_pack", { "cache-control": SHORT });
    let body = obj.body;
    const copyHeaders = { "cache-control": `public, max-age=${PACK_EDGE_TTL}`, "content-type": PACK_TYPE, "content-length": String(obj.size) };
    let put = null;
    if (ck && obj.size > TEE_MAX_BYTES) {
      // its own read: the client's stream and the copy's never share a buffer (see the header)
      put = Promise.resolve().then(async () => {
        const own = await bucket.get(key);
        if (own && own.body) await cache.put(ck, new Response(own.body, { headers: copyHeaders }));
      }).catch(() => {});
    } else if (ck && body && typeof body.tee === "function") {
      const [toClient, toCache] = body.tee();
      body = toClient;
      put = Promise.resolve().then(() => cache.put(ck, new Response(toCache, { headers: copyHeaders }))).catch(() => {});
    }
    if (put && ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(put);
    return new Response(body, { status: 200, headers: packHeaders({ "content-length": String(obj.size), "x-bars-edge": "seed" }) });
  } catch (_e) {
    return plain(503, "seed_unavailable", { "retry-after": "2" });
  }
}
