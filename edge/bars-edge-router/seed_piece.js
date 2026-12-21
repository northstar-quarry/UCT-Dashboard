/**
 * ONE symbol's first-frame window from the edge (zero-network A, 2026-11-29; OFF until `env.SEED_PIECE === "1"`):
 *
 *   /api/seed/v1/<build>/<tf>/sym/<s-SYMBOL>
 *
 * WHY. The nightly ffseed build (api/services/ffseed.py) already writes, per closed session, one pack per timeframe
 * holding every symbol's newest bars exactly as `/api/bars` serves them (docs/charts/first-frame-seed-format.md).
 * Devices download whole packs; a symbol a device does not hold (a typed outside-cap name, a device that has not
 * downloaded yet) went to the tier: on the cloud rig a cold fill was p50 95 ms, p100 1,996 ms. This answers that
 * ONE symbol's window from the nearest PoP instead, with no new object written: the pack's own trailer says where
 * the symbol's blob is, and the blob is ONE ranged R2 read.
 *
 * WHAT IS SENT. The blob as stored (one gzip member, or the raw body for a `raw` pack) as the response body with
 * `Content-Encoding: gzip` for a gzip pack (the browser's HTTP layer inflates it), and the symbol's trailer entry in
 * `X-Ffseed-Entry` (compact JSON: tf, tunit, asof, build, grid, comp and the ten entry fields). The client decodes it
 * with app/src/data/historyLake/piece.js `decodeBody`, exactly as it reads a symbol from a downloaded pack.
 *
 * WHAT IS TRUSTED. Nothing from the URL reaches R2 except through the exact path pattern. The bytes are VALIDATED
 * before anything keeps or sends them: inflated length == the entry's `body`, and `decodeBody` (which checks the
 * column CRC, strict time order, first and last) succeeds; anything else is 409 (the pack and its trailer disagree)
 * and is never cached. A symbol the trailer does not name is 404 (the client takes the network).
 *
 * CACHING. A build URL names one immutable content. The parsed trailer is kept per isolate (a few packs) and its
 * bytes in this data center's Cache API; the validated blob behind the `SeedPiece` entrypoint (Workers Cache,
 * tiered, keyed by CONTENT: pack key, symbol, length, CRC). Everything is `private` to the browser: entitled data
 * never sits in a shared HTTP cache. ENTITLEMENT IS ENFORCED by the caller (seed.js `handleSeed`, before this runs).
 */
import { decodeBody } from "../../app/src/data/historyLake/piece.js";

export const SEED_PIECE_ENTRY = "SeedPiece";
export const PIECE_TYPE = "application/vnd.uct.ffseed-piece";
export const ENTRY_HEADER = "X-Ffseed-Entry";
export const FIELDS = ["off", "len", "bars", "first", "last", "asof", "crc", "body", "pscale", "vscale"];
// the format's tunit per tf (first-frame-seed-format.md section 1): 60 is 1800, the stored half-bar grid
const TUNIT = { "1": 60, "5": 300, "15": 900, "30": 1800, "60": 1800, D: 86400 };
const BUILD_RE = /^\d{8}T\d{4}Z$/;
const SYMBOL_RE = /^s-(?:[A-Z0-9]|_[0-9A-F]{2}){1,64}$/;
const MAGIC = "UFFSEED1";
/** A trailer larger than this is refused (the cap universe's is ~0.3 MB; the widened universe's ~0.5 MB). */
export const MAX_TRAILER_BYTES = 8 * 1024 * 1024;
/** A blob larger than this is refused (the full-depth D window of the longest series is well under 1 MB). */
export const MAX_BLOB_BYTES = 4 * 1024 * 1024;
const TRAILER_KEY_PATH = "/api/seed/__edge/trailer/";
const FOREVER = "private, max-age=31536000, immutable";

/** `s-` + A-Z / 0-9, any other byte as `_` + two upper-case hex digits (piece.js encodeSymbol), back to the ticker. */
export function decodeSymbol(enc) {
  if (!SYMBOL_RE.test(enc)) return null;
  const bytes = [];
  for (let i = 2; i < enc.length;) {
    if (enc[i] === "_") { bytes.push(parseInt(enc.slice(i + 1, i + 3), 16)); i += 3; }
    else { bytes.push(enc.charCodeAt(i)); i += 1; }
  }
  try { return new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(bytes)); } catch (_e) { return null; }
}

/** What a piece path names, or null. `rest` = the path after `/api/seed/v1/`. */
export function parsePiecePath(rest) {
  const parts = String(rest || "").split("/");
  if (parts.length !== 4 || !BUILD_RE.test(parts[0]) || !Object.hasOwn(TUNIT, parts[1]) || parts[2] !== "sym") return null;
  const sym = decodeSymbol(parts[3]);
  if (!sym) return null;
  return { kind: "piece", build: parts[0], tf: parts[1], enc: parts[3], sym, key: `${parts[0]}/${parts[1]}.ffs`,
           extKey: `${parts[0]}/ext/${parts[1]}.ffs` };
}

/** Parse and check a trailer's bytes; the trailer object or null. */
export function readTrailerBytes(bytes, tf) {
  let tr;
  try { tr = JSON.parse(new TextDecoder().decode(bytes)); } catch (_e) { return null; }
  // version 2 (2026-12-19) = version 1 + `t_base` (a D symbol from before 1970, stored at a time base): its other symbols serve
  // as before, and a symbol it names is never served (entryOf), since a piece carries no base and a client would read its
  // stored times as true ones
  if (!tr || (tr.v !== 1 && tr.v !== 2) || tr.kind !== "ffseed" || String(tr.tf) !== tf || tr.tunit !== TUNIT[tf]) return null;
  if ((tr.v === 2) !== Object.prototype.hasOwnProperty.call(tr, "t_base")) return null;
  if (!Array.isArray(tr.fields) || tr.fields.join(",") !== FIELDS.join(",")) return null;
  if (!tr.symbols || typeof tr.symbols !== "object") return null;
  if (tr.comp !== "gzip" && tr.comp !== "raw") return null;
  return tr;
}

const _trailers = new Map();      // per isolate: pack key -> trailer (a handful of packs, newest kept)
const KEEP_TRAILERS = 12;

/** The pack's trailer: this isolate's copy, this data center's Cache API copy, or two ranged R2 reads. */
export async function loadTrailer(bucket, key, tf, { cache = null, origin = "https://bars-tail.internal" } = {}) {
  if (_trailers.has(key)) return _trailers.get(key);
  const ck = cache ? `${origin}${TRAILER_KEY_PATH}${encodeURI(key)}` : null;
  let bytes = null;
  if (ck) {
    try { const hit = await cache.match(ck); if (hit) bytes = new Uint8Array(await hit.arrayBuffer()); } catch (_e) { bytes = null; }
  }
  if (!bytes) {
    const tailObj = await bucket.get(key, { range: { suffix: 16 } });
    if (!tailObj) return null;
    const tail = new Uint8Array(await tailObj.arrayBuffer());
    if (tail.length !== 16 || new TextDecoder().decode(tail.subarray(8)) !== MAGIC) return null;
    const tlen = Number(new DataView(tail.buffer, tail.byteOffset, 16).getBigUint64(0, true));
    if (!Number.isSafeInteger(tlen) || tlen <= 0 || tlen > MAX_TRAILER_BYTES) return null;
    const size = Number(tailObj.size);
    if (!Number.isSafeInteger(size) || size < tlen + 16) return null;
    const trObj = await bucket.get(key, { range: { offset: size - 16 - tlen, length: tlen } });
    if (!trObj) return null;
    bytes = new Uint8Array(await trObj.arrayBuffer());
    if (bytes.length !== tlen) return null;
    if (ck) {
      try {
        await cache.put(ck, new Response(bytes.slice(), {
          headers: { "content-type": "application/json", "cache-control": "public, max-age=31536000" } }));
      } catch (_e) { /* a copy is an optimisation */ }
    }
  }
  const tr = readTrailerBytes(bytes, tf);
  if (!tr) return null;
  _trailers.set(key, tr);
  while (_trailers.size > KEEP_TRAILERS) _trailers.delete(_trailers.keys().next().value);
  return tr;
}

/** Test hook. */
export function _forgetTrailers() { _trailers.clear(); }

/**
 * (2026-12-12) The pack trailer's own facts about ONE symbol, for the device that holds the piece as a one-row pack
 * (app/src/data/deviceStore/piece.js): `whole` (the full-depth daily pack: the window is the whole served series, the
 * symbol not in `partial`), `rth_whole` (named in the trailer's `rth_whole`) and `series_from` (its `series_from` row).
 * Only what the trailer says: a key it does not carry is left out, and the device then claims nothing (as for an older
 * pack). The name sets are built once per trailer object (a few per isolate, KEEP_TRAILERS).
 */
export function symbolFactsOf(tr, sym) {
  const out = {};
  if (!tr || typeof sym !== "string") return out;
  if (tr.whole === true) {
    if (!tr._partialSet) tr._partialSet = new Set(Array.isArray(tr.partial) ? tr.partial : []);
    if (Array.isArray(tr.partial) && !tr._partialSet.has(sym)) out.whole = true;
  }
  if (Array.isArray(tr.rth_whole)) {
    if (!tr._rthWholeSet) tr._rthWholeSet = new Set(tr.rth_whole);
    if (tr._rthWholeSet.has(sym)) out.rth_whole = true;
  }
  const sf = tr.series_from && typeof tr.series_from === "object" ? tr.series_from[sym] : undefined;
  if (Number.isSafeInteger(sf) && sf >= 0) out.series_from = sf;
  return out;
}

/** A symbol's trailer entry as an object, or null. */
export function entryOf(tr, sym) {
  if (tr && tr.t_base && Object.prototype.hasOwnProperty.call(tr.t_base, sym)) return null;   // stored at a time base: not a piece
  const row = tr && tr.symbols ? tr.symbols[sym] : null;
  if (!Array.isArray(row) || row.length !== FIELDS.length || !row.every((x) => Number.isSafeInteger(x) && x >= 0)) return null;
  const e = Object.fromEntries(FIELDS.map((k, i) => [k, row[i]]));
  if (e.len <= 0 || e.len > MAX_BLOB_BYTES || e.bars < 1) return null;
  return e;
}

async function inflate(blob) {
  const s = new Blob([blob]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

/** Is `blob` exactly the window the trailer entry describes? (inflated length, then the full column decode + CRC) */
export async function blobValid(blob, e, tr) {
  if (!(blob instanceof Uint8Array) || blob.length !== e.len) return false;
  let body;
  try { body = tr.comp === "gzip" ? await inflate(blob) : blob; } catch (_e) { return false; }
  if (body.length !== e.body) return false;
  try {
    decodeBody({ bars: e.bars, first: e.first, last: e.last, tunit: tr.tunit, vscale: e.vscale, body: e.body, crc: e.crc }, body);
    return true;
  } catch (_e) { return false; }
}

/** The SeedPiece entrypoint's path: the pack, the symbol, its place and its CRC. */
export function piecePath(key, enc, e) { return `/s/v1/${key}/${enc}/${e.off}/${e.len}/${e.crc}`; }
/** Its Workers Cache key: the CONTENT (pack, symbol, length, CRC), never the offset. */
export function pieceCacheKey(key, enc, e) { return `/s/v1/${key}/${enc}/${e.len}/${e.crc}`; }

/** The `SeedPiece` entrypoint: one ranged R2 read, kept only when it validates. Never routed. */
export async function serveSeedPiece(request, env) {
  // (2026-12-19, DUAL-PUBLISH) `v2/D` / `v2/ext/D`: the format version 2 copy of the daily pack (seed.js parseSeedPath)
  const m = /^\/s\/v1\/(\d{8}T\d{4}Z)\/((?:v2\/(?=(?:ext\/)?D\.))?(?:ext\/)?(?:1|5|15|30|60|D))\.ffs\/(s-[A-Z0-9_]{1,200})\/(\d+)\/(\d+)\/(\d+)$/.exec(new URL(request.url).pathname);
  const no = (s) => new Response(null, { status: s, headers: { "cache-control": "no-store" } });
  if (!m) return no(404);
  const bucket = env && (env.SEED || env.HISTORY);
  if (!bucket) return no(503);
  const prefix = typeof env.SEED_PREFIX === "string" ? env.SEED_PREFIX : "ffseed/";
  const key = `${m[1]}/${m[2]}.ffs`;
  const tr = await loadTrailer(bucket, prefix + key, m[2].replace(/^(?:v2\/)?(?:ext\/)?/, ""));
  const sym = decodeSymbol(m[3]);
  const e = tr && sym ? entryOf(tr, sym) : null;
  if (!e || e.off !== Number(m[4]) || e.len !== Number(m[5]) || e.crc !== Number(m[6])) return no(409);
  const obj = await bucket.get(prefix + key, { range: { offset: e.off, length: e.len } });
  if (!obj) return no(404);
  const blob = new Uint8Array(await obj.arrayBuffer());
  if (!(await blobValid(blob, e, tr))) return no(409);
  return new Response(blob, { status: 200, headers: { "content-type": "application/octet-stream",
    "cache-control": "public, max-age=31536000, immutable", "x-ffseed-crc": String(e.crc) } });
}

function plain(status, error, extra = {}) {
  return new Response(JSON.stringify({ error }), {
    status, headers: { "content-type": "application/json", "cache-control": "no-store", "x-bars-edge": "seed-piece", ...extra },
  });
}

/**
 * Answer one ENTITLED piece request (seed.js calls this after its entitlement check). `what` = parsePiecePath.
 */
export async function handleSeedPiece(request, env, what, ctx, { cache = null } = {}) {
  if (!env || env.SEED_PIECE !== "1") return plain(404, "not_found");
  const bucket = env.SEED || env.HISTORY;
  if (!bucket) return plain(503, "seed_not_configured", { "retry-after": "30" });
  const prefix = typeof env.SEED_PREFIX === "string" ? env.SEED_PREFIX : "ffseed/";
  // the device pack first, then the EXT pack (api/services/ffseed.py `ext_universe`: the symbols no device pack holds)
  let tr = null;
  let e = null;
  let packKey = what.key;
  for (const k of [what.key, what.extKey]) {
    if (!k) continue;
    let t;
    try { t = await loadTrailer(bucket, prefix + k, what.tf, { cache }); } catch (_e) { t = null; }
    if (!t) { if (k === what.key) return plain(404, "no_such_pack", { "cache-control": "private, max-age=60" }); continue; }
    if (t.build && t.build !== what.build) return plain(409, "trailer_build_mismatch");
    const hit = entryOf(t, what.sym);
    if (hit) { tr = t; e = hit; packKey = k; break; }
  }
  if (!e) return plain(404, "symbol_not_in_pack", { "cache-control": "private, max-age=300" });
  let blob = null;
  let from = "seed-piece";
  const entry = ctx && ctx.exports && ctx.exports[SEED_PIECE_ENTRY];
  if (entry && typeof entry.fetch === "function") {
    try {
      const r = await entry.fetch(new Request("https://seed-piece.internal" + piecePath(packKey, what.enc, e)),
                                  { cf: { cacheKey: pieceCacheKey(packKey, what.enc, e) } });
      if (r.status === 200 && r.headers.get("x-ffseed-crc") === String(e.crc)) {
        blob = new Uint8Array(await r.arrayBuffer());
        from = "seed-piece-tier";
      } else if (r.status === 409) {
        return plain(409, "piece_mismatch");
      } else {
        try { await r.body?.cancel(); } catch (_e) { /* nothing to release */ }
      }
    } catch (_e) { blob = null; }
  }
  if (!blob) {
    const obj = await bucket.get(prefix + packKey, { range: { offset: e.off, length: e.len } });
    if (!obj) return plain(404, "no_such_pack");
    blob = new Uint8Array(await obj.arrayBuffer());
    from = "seed-piece";
  }
  // ⛔ THE GATEWAY VALIDATES WHAT IT SENDS, wherever the bytes came from (a cache copy included)
  if (!(await blobValid(blob, e, tr))) return plain(409, "piece_mismatch");
  // the entry's own `asof` (YYYYMMDD, this symbol's series) is kept as `sym_asof`; `asof` is the pack's session
  // (2026-12-12) + the trailer's facts about the symbol (symbolFactsOf: whole / rth_whole / series_from, where it says them)
  const header = JSON.stringify({ ...e, sym_asof: e.asof, tf: what.tf, tunit: tr.tunit, asof: tr.asof,
                                  build: tr.build || what.build, grid: tr.grid, comp: tr.comp, sym: what.sym,
                                  pack: packKey === what.key ? "main" : "ext", ...symbolFactsOf(tr, what.sym) });
  const headers = { "content-type": PIECE_TYPE, "cache-control": FOREVER, [ENTRY_HEADER]: header, "x-bars-edge": from };
  if (request.method === "HEAD") return new Response(null, { status: 200, headers });
  if (tr.comp === "gzip") {
    return new Response(blob, { status: 200, encodeBody: "manual", headers: { ...headers, "content-encoding": "gzip" } });
  }
  return new Response(blob, { status: 200, headers });
}
