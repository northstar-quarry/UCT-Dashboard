/**
 * Universe minute frames at the edge: `/api/hist/live1m/v1/...` served straight from R2.
 *
 *   /api/hist/live1m/v1/<YYYY-MM-DD>/head.json    newest frame published, newest inside today.bin
 *   /api/hist/live1m/v1/<YYYY-MM-DD>/<HHMM>.bin   one minute: every symbol's closed 1m bar
 *   /api/hist/live1m/v1/<YYYY-MM-DD>/today.bin    every frame of the day so far
 *   /api/hist/live1m/v1/<YYYY-MM-DD>/<HHMM>.early.bin   (2026-12-15) the bars of that minute that arrived by the
 *                                                  publisher's `early_ms`, before its frame: written once, served and
 *                                                  kept exactly like a minute file (minute_frame_publisher.py header)
 *   /api/hist/live1m/v1/<YYYY-MM-DD>/patch-<id>-<k>.json   (2026-12-21) a hole repair's k-th proven batch: the symbols
 *                                                  proven and their vendor rows for the never-published minutes (gzip
 *                                                  JSON, written ONCE: served and kept like a minute file, as JSON)
 *   /api/hist/live1m/v1/<YYYY-MM-DD>/snap-<SSSS>-<id>.bin   (2026-12-21) a DAY SNAPSHOT: the day through seq SSSS,
 *                                                  symbol-major, in shards (api/services/minute_snapshot.py). Written
 *                                                  ONCE under that name. Whole: streamed from the data center's copy.
 *                                                  `?parts=<offset>:<length>,...`: only those byte ranges, joined in
 *                                                  the order asked (the head names every section's offset), so a
 *                                                  device reads the frame chain and the few shards its charts need
 *                                                  in ONE request, a few hundred KB of an 8 MB object (at most
 *                                                  40 ranges and 4 MB; ranges that touch are one R2 read, and at
 *                                                  most 6 reads are in flight)
 *
 * stream-ingest publishes them (api/services/minute_frame_publisher.py, format in
 * api/services/minute_frames.py) to the R2 bucket bound here as `LIVE1M`, under
 * `live1m/<date>/...` (`env.LIVE1M_PREFIX` overrides the prefix). The browser reads them once a
 * minute (app/src/lib/minuteFrames/consumer.js) to keep every symbol on the device current.
 *
 * WHY UNDER /api/hist/. The member's edge entitlement cookie is path-scoped (api/chart_edge_token.py:
 * `Path=/api/bars`, `/api/hist`, `/api/stream/bars`, each exactly one Worker route), and the
 * `/api/hist/*` Worker Route is already live. Under it, this surface needs NO new cookie scope
 * and NO new route: only this file deployed with worker.js and the bucket bound. A path of its
 * own would mean widening the cookie's scope, which is a security-reviewed change.
 *
 * WHAT IS SENT. Objects are stored gzip. A browser gets the stored bytes with `Content-Encoding:
 * gzip` (`encodeBody: "manual"`, so Cloudflare passes them through) and its HTTP layer inflates
 * them natively; `?raw=1` returns the gzip bytes as a plain body for a client that inflates
 * itself. No Brotli anywhere.
 *
 * CACHING. A minute file is written ONCE (the publisher never republishes a seq), so it is
 * answered `immutable` and the Worker keeps a copy in the data center's Cache API, read only
 * after the entitlement check (the history.js pattern): every member of a data center costs
 * R2 one read per minute, not one each. A 404 is never cached anywhere (the minute is simply not out yet).
 *
 * ⭐ head.json and today.bin CHANGE, and at 500 members polling once a minute an uncached head was ~22M R2
 * reads a month (2026-11-28 capacity plan). So the data center keeps head.json for HEAD_EDGE_TTL (2 s: a head
 * is at most 2 s late) and today.bin for TODAY_EDGE_TTL (60 s) KEYED BY THE HEAD'S `today_seq`: the publisher
 * writes today.bin BEFORE the head that names it (api/services/minute_frame_publisher.py flush order), so a
 * copy filed under seq S holds at least S, and a new roll is a new key at once. A head that cannot be read or
 * names no seq means today.bin is read from R2 and not kept. The BROWSER still gets `no-store` for both.
 *
 * ⭐ A SNAPSHOT IS NOT GZIP AS A WHOLE (its sections are, each on its own, so a part is usable alone): it is sent as
 * stored, `immutable` (its name never holds other bytes). The whole object is kept at the data center like a minute
 * file; a `?parts=` ask reads its ranges from R2 (a few small reads) and is not kept.
 *
 * ENTITLEMENT IS ENFORCED (valid member cookie or valid service header, else 401), exactly as on
 * the history lake.
 */

export const LIVE1M_PREFIX = "/api/hist/live1m/";
export const EDGE_KEY_PATH = "/api/hist/live1m/__edge/";
export const FRAME_TYPE = "application/vnd.uct.umf";
export const TODAY_TYPE = "application/vnd.uct.umt";
/** A minute file's edge copy: a day is plenty (the date is in the key; the bucket expires it). */
export const FRAME_EDGE_TTL = 86400;
/** head.json's edge copy (seconds): the most a head can be late. */
export const HEAD_EDGE_TTL = 2;
/** today.bin's edge copy (seconds), filed under the head's `today_seq`. */
export const TODAY_EDGE_TTL = 60;

const DATE_RE = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const HHMM_RE = /^([01]\d|2[0-3])([0-5]\d)(\.early)?\.bin$/;
/** A repair's patch (minute_frame_publisher.patch_key): the job id is its start in ms, k its batch. */
const PATCH_RE = /^patch-(\d{10,16})-(\d{1,4})\.json$/;
/** A day snapshot (minute_snapshot.snap_name): its newest seq, and the ms it was written. */
const SNAP_RE = /^snap-(\d{4})-(\d{10,16})\.bin$/;
export const SNAP_TYPE = "application/vnd.uct.ums";
/** A snapshot's edge copy (seconds): an hour (a newer one is published every minute; nobody asks for an old one). */
export const SNAP_EDGE_TTL = 3600;
/** `?parts=`: at most this many ranges, each and all together at most this long. (Review of #5764: the answer is
 *  held twice in the isolate, as the ranges read and as the body joined from them, and a device never asks for more
 *  than ~3 MB: app/src/lib/minuteFrames/consumer.js SNAP_PARTS_BYTES. So 4 MB, not 16.) */
export const SNAP_PARTS_MAX = 40;
export const SNAP_PART_MAX_BYTES = 1024 * 1024;
export const SNAP_PARTS_MAX_BYTES = 4 * 1024 * 1024;
/** ...and at most this many R2 reads in flight for one ask (a Worker may hold only a few connections open at once:
 *  ranges that touch are read as ONE, the rest take their turn). */
export const SNAP_R2_READS_AT_ONCE = 6;
const PARTS_RE = /^\d{1,10}:\d{1,8}(,\d{1,10}:\d{1,8})*$/;

/** What a live1m path names, or null. Nothing from the URL reaches the bucket except through
 *  these patterns. Minute files exist only for 04:00-19:59 ET. */
export function parseLive1mPath(pathname) {
  if (typeof pathname !== "string" || !pathname.startsWith(LIVE1M_PREFIX)) return null;
  const parts = pathname.slice(LIVE1M_PREFIX.length).split("/");
  if (parts.length !== 3 || parts[0] !== "v1" || !DATE_RE.test(parts[1])) return null;
  const [, date, file] = parts;
  if (file === "head.json") return { kind: "head", rel: `${date}/head.json` };
  if (file === "today.bin") return { kind: "today", rel: `${date}/today.bin` };
  if (PATCH_RE.test(file)) return { kind: "patch", rel: `${date}/${file}` };
  if (SNAP_RE.test(file)) return { kind: "snap", rel: `${date}/${file}` };
  const m = HHMM_RE.exec(file);
  if (!m) return null;
  const mod = Number(m[1]) * 60 + Number(m[2]);
  if (mod < 240 || mod >= 1200) return null;
  return { kind: "frame", rel: `${date}/${file}` };
}

function plain(status, error, extra = {}) {
  return new Response(JSON.stringify({ error }), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", "x-bars-edge": "live1m", ...extra },
  });
}

function defaultCache() {
  try { return typeof caches !== "undefined" && caches.default ? caches.default : null; } catch (_e) { return null; }
}

const isGzip = (b) => b.length > 18 && b[0] === 0x1f && b[1] === 0x8b;
const isSnap = (b) => b.length > 32 && b[0] === 0x55 && b[1] === 0x4d && b[2] === 0x53 && b[3] === 0x31;   // "UMS1"

/** `?parts=` -> [[offset, length]], or null when it is not a list this route serves. */
export function parseParts(q) {
  if (typeof q !== "string" || !PARTS_RE.test(q)) return null;
  const out = [];
  let total = 0;
  for (const p of q.split(",")) {
    const [offset, length] = p.split(":").map(Number);
    if (!Number.isSafeInteger(offset) || !(length >= 1) || length > SNAP_PART_MAX_BYTES) return null;
    total += length;
    out.push([offset, length]);
  }
  return out.length <= SNAP_PARTS_MAX && total <= SNAP_PARTS_MAX_BYTES ? out : null;
}

/** The R2 reads that answer `parts` ([[offset, length]]): ranges that TOUCH (one ends where the next begins, whatever
 *  the order asked) become one read. -> [{ offset, length, pieces: [[part index, offset inside the read, length]] }] */
export function coalesceParts(parts) {
  const sorted = parts.map(([offset, length], i) => ({ offset, length, i })).sort((a, b) => a.offset - b.offset || a.i - b.i);
  const reads = [];
  for (const p of sorted) {
    const last = reads[reads.length - 1];
    if (last && p.offset === last.offset + last.length) {
      last.pieces.push([p.i, last.length, p.length]);
      last.length += p.length;
    } else reads.push({ offset: p.offset, length: p.length, pieces: [[p.i, 0, p.length]] });
  }
  return reads;
}

/** `fn(item)` for every item, at most `limit` at once; the answers in the items' order. */
async function pooled(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i]); } };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/** A day snapshot (see the header): the byte ranges asked for, or the whole object from the data center's copy. */
async function serveSnap({ url, key, bucket, cache, ctx, head, ck }) {
  const headers = (edge) => ({ "content-type": SNAP_TYPE, "cache-control": "private, max-age=86400, immutable", "x-bars-edge": edge });
  if (url.searchParams.has("parts")) {
    const parts = parseParts(url.searchParams.get("parts"));
    if (!parts) return plain(400, "bad_parts");
    // ranges that touch are one R2 read (a run of shards is one), and at most SNAP_R2_READS_AT_ONCE are in flight
    const reads = coalesceParts(parts);
    let got;
    try {
      got = await pooled(reads, SNAP_R2_READS_AT_ONCE, async ({ offset, length }) => {
        const obj = await bucket.get(key, { range: { offset, length } });
        return obj ? new Uint8Array(await obj.arrayBuffer()) : null;
      });
    } catch (_e) {
      return plain(503, "live1m_unavailable", { "retry-after": "2" });
    }
    if (got.some((b) => !b)) return plain(404, "not_published");
    // ⛔ every range whole, or nothing: a short one would shift every part after it
    if (got.some((b, i) => b.length !== reads[i].length)) return plain(416, "bad_range");
    // joined in the order ASKED
    const starts = [];
    let total = 0;
    for (const [, length] of parts) { starts.push(total); total += length; }
    const body = new Uint8Array(total);
    reads.forEach((r, i) => { for (const [part, at, length] of r.pieces) body.set(got[i].subarray(at, at + length), starts[part]); });
    return new Response(head ? null : body, { status: 200, headers: headers("live1m-parts") });
  }
  if (cache) {
    let hit = null;
    try { hit = await cache.match(ck); } catch (_e) { hit = null; }       // a broken cache is a miss
    if (hit) return new Response(head ? null : hit.body, { status: 200, headers: headers("live1m-edge") });
  }
  let bytes;
  try {
    const obj = await bucket.get(key);
    bytes = obj ? new Uint8Array(await obj.arrayBuffer()) : null;
  } catch (_e) {
    return plain(503, "live1m_unavailable", { "retry-after": "2" });
  }
  if (!bytes) return plain(404, "not_published");
  if (!isSnap(bytes)) return plain(502, "live1m_bad_object");
  if (cache) {
    const put = Promise.resolve().then(() => cache.put(ck, new Response(bytes, {
      headers: { "cache-control": `public, max-age=${SNAP_EDGE_TTL}`, "content-type": "application/octet-stream" },
    }))).catch(() => {});
    if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(put);
  }
  return new Response(head ? null : bytes, { status: 200, headers: headers("live1m") });
}

/**
 * Answer one `/api/hist/live1m/` request.
 * `entitled` is `async (request) => boolean`: the caller's cryptographic check (worker.js).
 */
export async function handleLive1m(request, env, entitled, ctx, { cache = defaultCache() } = {}) {
  const url = new URL(request.url);
  if (request.method !== "GET" && request.method !== "HEAD") return plain(405, "method_not_allowed", { allow: "GET, HEAD" });
  const what = parseLive1mPath(url.pathname);
  if (!what) return plain(404, "not_found");
  let ok = false;
  try { ok = (await entitled(request)) === true; } catch (_e) { ok = false; }
  if (!ok) return plain(401, "not_entitled");
  const bucket = env && env.LIVE1M;
  if (!bucket) return plain(503, "live1m_not_configured", { "retry-after": "30" });
  const prefix = typeof env.LIVE1M_PREFIX === "string" ? env.LIVE1M_PREFIX : "live1m/";
  const key = prefix + what.rel;
  const head = request.method === "HEAD";

  const edgeKey = (k, q = "") => `${url.origin}${EDGE_KEY_PATH}${encodeURI(k)}${q}`;
  const fromCache = async (ck) => {
    if (!ck || !cache) return null;
    try {
      const hit = await cache.match(ck);
      return hit ? new Uint8Array(await hit.arrayBuffer()) : null;
    } catch (_e) { return null; }                  // a broken cache is a miss
  };
  const keep = (ck, data, ttl) => {
    if (!ck || !cache) return;
    const put = Promise.resolve().then(() => cache.put(ck, new Response(data, {
      headers: { "cache-control": `public, max-age=${ttl}`, "content-type": "application/octet-stream" },
    }))).catch(() => {});
    if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(put);
  };
  const fromR2 = async (k) => {
    const obj = await bucket.get(k);
    return obj ? new Uint8Array(await obj.arrayBuffer()) : null;
  };

  if (what.kind === "snap") return serveSnap({ url, key, bucket, cache, ctx, head, ck: edgeKey(key) });

  let ck = null;
  let ttl = FRAME_EDGE_TTL;
  if (what.kind === "frame" || what.kind === "patch") ck = edgeKey(key);
  else if (what.kind === "head") { ck = edgeKey(key); ttl = HEAD_EDGE_TTL; }
  else if (what.kind === "today" && cache) {
    // today.bin is filed under the seq the CURRENT head names (itself at most HEAD_EDGE_TTL late)
    const hk = prefix + what.rel.replace(/today\.bin$/, "head.json");
    let headBytes = await fromCache(edgeKey(hk));
    if (!headBytes) {
      try { headBytes = await fromR2(hk); if (headBytes) keep(edgeKey(hk), headBytes, HEAD_EDGE_TTL); } catch (_e) { headBytes = null; }
    }
    let seq = null;
    try { seq = headBytes ? JSON.parse(new TextDecoder().decode(headBytes)).today_seq : null; } catch (_e) { seq = null; }
    if (Number.isInteger(seq) && seq >= 0) { ck = edgeKey(key, `?today_seq=${seq}`); ttl = TODAY_EDGE_TTL; }
  }

  let bytes = await fromCache(ck);
  const fromEdge = !!bytes;
  if (!bytes) {
    try {
      bytes = await fromR2(key);
    } catch (_e) {
      return plain(503, "live1m_unavailable", { "retry-after": "2" });
    }
    if (!bytes) return plain(404, "not_published");
  }

  if (what.kind === "head") {
    if (!fromEdge) {
      let okHead = false;
      try { okHead = !!JSON.parse(new TextDecoder().decode(bytes)); } catch (_e) { okHead = false; }
      if (okHead) keep(ck, bytes, ttl);
    }
    return new Response(head ? null : bytes, {
      status: 200,
      headers: { "content-type": "application/json", "cache-control": "no-store",
                 "x-bars-edge": fromEdge ? "live1m-edge" : "live1m" },
    });
  }
  if (!isGzip(bytes)) return plain(502, "live1m_bad_object");
  if (ck && !fromEdge) keep(ck, bytes, ttl);
  const cacheControl = what.kind === "frame" || what.kind === "patch" ? "private, max-age=86400, immutable" : "no-store";
  const base = { "cache-control": cacheControl, "x-bars-edge": fromEdge ? "live1m-edge" : "live1m" };
  if (url.searchParams.get("raw") === "1") {
    return new Response(head ? null : bytes, { status: 200, headers: { ...base, "content-type": "application/gzip" } });
  }
  return new Response(head ? null : bytes, {
    status: 200,
    // The body is ALREADY gzip: Cloudflare must pass it through untouched, the browser inflates it.
    encodeBody: "manual",
    headers: { ...base, "content-type": what.kind === "frame" ? FRAME_TYPE : what.kind === "patch" ? "application/json" : TODAY_TYPE,
               "content-encoding": "gzip" },
  });
}
