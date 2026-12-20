/**
 * ONE symbol's seed window from the edge (seed_piece.js, zero-network A): the Python-encoded fixture packs
 * (__fixtures__/ffseed.json, tools/ffseed_make_js_fixture.py) in a stand-in bucket, asked for through the real Worker
 * entry with a real member token. Every bar decoded from a piece must equal the bar the Python side encoded, and
 * anything that does not validate is refused (409), never sent or kept.
 * Run: node --test   (from edge/bars-edge-router/)
 */
import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import worker from "./worker.js";
import { parseSeedPath } from "./seed.js";
import {
  serveSeedPiece, decodeSymbol, parsePiecePath, entryOf, SEED_PIECE_ENTRY, ENTRY_HEADER, PIECE_TYPE,
  _forgetTrailers, pieceCacheKey, symbolFactsOf,
} from "./seed_piece.js";
import { encodeSymbol } from "./history.js";
import { decodeBody } from "../../app/src/data/historyLake/piece.js";
import { cachedEntry } from "./__fixtures__/workers_cache.mjs";

const FIX = JSON.parse(readFileSync(new URL("./__fixtures__/ffseed.json", import.meta.url), "utf8"));
const SECRET = "test-edge-secret";
const PACKS = Object.fromEntries(Object.entries(FIX.packs).map(([tf, b64]) => [tf, new Uint8Array(Buffer.from(b64, "base64"))]));

const b64u = (bytes) => Buffer.from(new Uint8Array(bytes)).toString("base64")
  .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
async function mint() {
  const now = Math.floor(Date.now() / 1000);
  const payload = { ent: "bars", exp: now + 900, iat: now, v: 1 };
  const payloadB64 = b64u(new TextEncoder().encode(JSON.stringify(payload, Object.keys(payload).sort())));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(SECRET),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return `v1.${payloadB64}.${b64u(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payloadB64)))}`;
}

function bucket(packs = PACKS) {
  const store = new Map();
  for (const [tf, bytes] of Object.entries(packs)) store.set(`ffseed/${FIX.build}/${tf}.ffs`, bytes);
  const asked = [];
  return {
    asked, store,
    async get(key, opts) {
      const v = store.get(key);
      const r = opts && opts.range;
      asked.push(r ? `get ${key}@${JSON.stringify(r)}` : `get ${key}`);
      if (v === undefined) return null;
      let part = v;
      if (r && r.suffix != null) part = v.subarray(v.length - r.suffix);
      else if (r) part = v.subarray(r.offset, r.offset + r.length);
      return { size: v.length, body: new Blob([part]).stream(), arrayBuffer: async () => part.slice().buffer };
    },
    async head(key) { const v = store.get(key); return v === undefined ? null : { size: v.length }; },
  };
}

function memCache() {
  const m = new Map();
  return { m, async match(k) { const v = m.get(k); return v ? new Response(v) : undefined; },
           async put(k, res) { m.set(k, new Uint8Array(await res.arrayBuffer())); } };
}

async function gunzip(blob) {
  const s = new Blob([blob]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

async function ask(path, { env, cookie = true, ctxExports = true } = {}) {
  const e = env || { CHART_EDGE_SECRET: SECRET, SEED: bucket(), SEED_PIECE: "1" };
  const exportsObj = ctxExports ? { [SEED_PIECE_ENTRY]: cachedEntry((req) => serveSeedPiece(req, e)) } : {};
  const ctx = { waitUntil() {}, exports: exportsObj };
  const h = {};
  if (cookie) h.cookie = `uct_session=abc; uct_chart_edge=${await mint()}`;
  const realFetch = globalThis.fetch;
  const realCaches = globalThis.caches;
  const origins = [];
  globalThis.fetch = async (u) => { origins.push(String(u.url || u)); return new Response("origin"); };
  globalThis.caches = { default: memCache() };
  try {
    const res = await worker.fetch(new Request("https://uctintelligence.com" + path, { headers: h }), e, ctx);
    const body = new Uint8Array(await res.arrayBuffer());
    return { res, body, origins, env: e, ctx };
  } finally {
    globalThis.fetch = realFetch;
    globalThis.caches = realCaches;
  }
}

async function decodePiece(res, body) {
  const hdr = JSON.parse(res.headers.get(ENTRY_HEADER));
  const raw = res.headers.get("content-encoding") === "gzip" ? await gunzip(body) : body;
  const d = decodeBody({ bars: hdr.bars, first: hdr.first, last: hdr.last, tunit: hdr.tunit, vscale: hdr.vscale, body: hdr.body, crc: hdr.crc }, raw);
  return Array.from(d.t, (t, i) => ({
    t: hdr.tf === "D" ? new Date(t * 1000).toISOString().slice(0, 10) : t,
    o: d.o[i] / hdr.pscale, h: d.h[i] / hdr.pscale, l: d.l[i] / hdr.pscale, c: d.c[i] / hdr.pscale,
    v: hdr.vscale === 1 ? d.v[i] : d.v[i] / hdr.vscale,
  }));
}

beforeEach(() => _forgetTrailers());

test("⭐ EVERY fixture symbol x tf: one piece from the edge decodes to EXACTLY the Python bars, no origin asked", async () => {
  for (const tf of Object.keys(PACKS)) {
    for (const [sym, bars] of Object.entries(FIX.expected[tf])) {
      _forgetTrailers();
      const { res, body, origins } = await ask(`/api/seed/v1/${FIX.build}/${tf}/sym/${encodeSymbol(sym)}`);
      assert.equal(res.status, 200, `${tf} ${sym}`);
      assert.deepEqual(origins, []);
      assert.equal(res.headers.get("content-type"), PIECE_TYPE);
      assert.equal(res.headers.get("cache-control"), "private, max-age=31536000, immutable");
      const got = await decodePiece(res, body);
      assert.equal(got.length, bars.length);
      for (let i = 0; i < bars.length; i++) {
        for (const k of ["t", "o", "h", "l", "c", "v"]) {
          assert.ok(Object.is(got[i][k], bars[i][k]), `${tf} ${sym} bar ${i} ${k}: ${got[i][k]} != ${bars[i][k]}`);
        }
      }
      const hdr = JSON.parse(res.headers.get(ENTRY_HEADER));
      assert.equal(hdr.asof, FIX.asof);
      assert.equal(hdr.sym, sym);
    }
  }
});

test("a piece is ONE ranged blob read after the trailer (never the whole pack)", async () => {
  const sym = Object.keys(FIX.expected["5"])[0];
  const { env } = await ask(`/api/seed/v1/${FIX.build}/5/sym/${encodeSymbol(sym)}`, { ctxExports: false });
  const reads = env.SEED.asked.filter((a) => a.startsWith("get "));
  assert.ok(reads.every((a) => a.includes("@")), reads.join("\n"));
  assert.equal(reads.length, 3, "suffix, trailer, blob");
});

test("⛔ OFF unless SEED_PIECE=1 (a plain 404, nothing read)", async () => {
  const sym = Object.keys(FIX.expected["5"])[0];
  const env = { CHART_EDGE_SECRET: SECRET, SEED: bucket() };
  const { res } = await ask(`/api/seed/v1/${FIX.build}/5/sym/${encodeSymbol(sym)}`, { env });
  assert.equal(res.status, 404);
  assert.deepEqual(env.SEED.asked, []);
});

test("⛔ entitlement first: no member token is 401 and nothing is read", async () => {
  const sym = Object.keys(FIX.expected["5"])[0];
  const env = { CHART_EDGE_SECRET: SECRET, SEED: bucket(), SEED_PIECE: "1" };
  const { res } = await ask(`/api/seed/v1/${FIX.build}/5/sym/${encodeSymbol(sym)}`, { env, cookie: false });
  assert.equal(res.status, 401);
  assert.deepEqual(env.SEED.asked, []);
});

test("⛔ A CORRUPT BLOB IS 409, from R2 and from the cached entrypoint alike (never sent, never kept)", async () => {
  const tf = "5";
  const sym = Object.keys(FIX.expected[tf])[0];
  const bad = PACKS[tf].slice();
  // flip one byte inside this symbol's blob (find it through the trailer)
  const n = bad.length;
  const tlen = Number(new DataView(bad.buffer).getBigUint64(n - 16, true));
  const tr = JSON.parse(new TextDecoder().decode(bad.subarray(n - 16 - tlen, n - 16)));
  const e = entryOf(tr, sym);
  bad[e.off + Math.floor(e.len / 2)] ^= 0x55;
  const packs = { ...PACKS, [tf]: bad };
  for (const ctxExports of [true, false]) {
    _forgetTrailers();
    const env = { CHART_EDGE_SECRET: SECRET, SEED: bucket(packs), SEED_PIECE: "1" };
    const { res, ctx } = await ask(`/api/seed/v1/${FIX.build}/${tf}/sym/${encodeSymbol(sym)}`, { env, ctxExports });
    assert.equal(res.status, 409, `ctxExports=${ctxExports}`);
    if (ctxExports) assert.equal(ctx.exports[SEED_PIECE_ENTRY].store.size, 0, "a corrupt piece was kept");
  }
});

test("⛔ a cached copy that no longer validates is refused at the gateway (409)", async () => {
  const tf = "60";
  const sym = Object.keys(FIX.expected[tf])[0];
  const env = { CHART_EDGE_SECRET: SECRET, SEED: bucket(), SEED_PIECE: "1" };
  const first = await ask(`/api/seed/v1/${FIX.build}/${tf}/sym/${encodeSymbol(sym)}`, { env });
  const hdr = JSON.parse(first.res.headers.get(ENTRY_HEADER));
  // a copy that claims the right CRC and length, with the wrong bytes
  const fake = { fetch: async () => new Response(new Uint8Array(hdr.len), { status: 200, headers: { "x-ffseed-crc": String(hdr.crc) } }) };
  const ctx = { waitUntil() {}, exports: { [SEED_PIECE_ENTRY]: fake } };
  const realCaches = globalThis.caches;
  globalThis.caches = { default: memCache() };
  try {
    const res = await worker.fetch(new Request(`https://uctintelligence.com/api/seed/v1/${FIX.build}/${tf}/sym/${encodeSymbol(sym)}`,
      { headers: { cookie: `uct_chart_edge=${await mint()}` } }), env, ctx);
    assert.equal(res.status, 409);
  } finally { globalThis.caches = realCaches; }
});

test("a symbol the pack does not hold is 404 (the client takes the network); a malformed path is not a piece", async () => {
  const { res } = await ask(`/api/seed/v1/${FIX.build}/5/sym/${encodeSymbol("NOPE")}`);
  assert.equal(res.status, 404);
  for (const p of [`/api/seed/v1/${FIX.build}/7/sym/s-AAPL`, `/api/seed/v1/${FIX.build}/5/sym/AAPL`,
                   `/api/seed/v1/2026/5/sym/s-AAPL`, `/api/seed/v1/${FIX.build}/5/x/s-AAPL`, `/api/seed/v1/${FIX.build}/5/sym/s-aapl`]) {
    assert.equal(parseSeedPath(p), null, p);
  }
});

test("the SeedPiece cache key is the CONTENT (pack, symbol, length, CRC), never the offset", () => {
  const e = { off: 10, len: 20, crc: 30 };
  assert.equal(pieceCacheKey("B/5.ffs", "s-A", e), pieceCacheKey("B/5.ffs", "s-A", { ...e, off: 99 }));
  assert.notEqual(pieceCacheKey("B/5.ffs", "s-A", e), pieceCacheKey("B/5.ffs", "s-A", { ...e, crc: 31 }));
});

test("the cached entrypoint is asked once per piece; a second member is a cache hit", async () => {
  const sym = Object.keys(FIX.expected["D"])[0];
  const env = { CHART_EDGE_SECRET: SECRET, SEED: bucket(), SEED_PIECE: "1" };
  const entry = cachedEntry((req) => serveSeedPiece(req, env));
  for (let i = 0; i < 2; i++) {
    const ctx = { waitUntil() {}, exports: { [SEED_PIECE_ENTRY]: entry } };
    const realCaches = globalThis.caches;
    globalThis.caches = { default: memCache() };
    try {
      const res = await worker.fetch(new Request(`https://uctintelligence.com/api/seed/v1/${FIX.build}/D/sym/${encodeSymbol(sym)}`,
        { headers: { cookie: `uct_chart_edge=${await mint()}` } }), env, ctx);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("x-bars-edge"), "seed-piece-tier");
    } finally { globalThis.caches = realCaches; }
  }
  assert.equal(entry.log.runs, 1);
});

test("decodeSymbol inverts encodeSymbol, and refuses anything else", () => {
  for (const s of ["AAPL", "BRK-B", "BF.B", "ZZ.B", "^IXIC"]) assert.equal(decodeSymbol(encodeSymbol(s)), s);
  for (const s of ["AAPL", "s-", "s-aapl", "s-_G1", "s-A/B"]) assert.equal(decodeSymbol(s), null, s);
  assert.equal(parsePiecePath(`${FIX.build}/D/sym/${encodeSymbol("BRK-B")}`).sym, "BRK-B");
});

// ── the EXT pack (zero-network E): a symbol no device pack holds, read from ffseed/<build>/ext/<tf>.ffs ──────────

/** An ext pack holding ONE symbol `as`, whose blob is `from`'s blob in the fixture's `tf` pack (a real encoder blob). */
function extPack(tf, from, as, { build = FIX.build } = {}) {
  const main = PACKS[tf];
  const n = main.length;
  const tlen = Number(new DataView(main.buffer, main.byteOffset, n).getBigUint64(n - 16, true));
  const tr = JSON.parse(new TextDecoder().decode(main.subarray(n - 16 - tlen, n - 16)));
  const row = tr.symbols[from];
  const blob = main.subarray(row[0], row[0] + row[1]);
  const t2 = { ...tr, build, symbols: { [as]: [0, ...row.slice(1)] } };
  const tb = new TextEncoder().encode(JSON.stringify(t2));
  const out = new Uint8Array(blob.length + tb.length + 16);
  out.set(blob, 0);
  out.set(tb, blob.length);
  new DataView(out.buffer).setBigUint64(blob.length + tb.length, BigInt(tb.length), true);
  out.set(new TextEncoder().encode("UFFSEED1"), blob.length + tb.length + 8);
  return out;
}

test("⭐ E: a symbol the device pack lacks is read from the EXT pack, and decodes to its bars", async () => {
  const b = bucket();
  b.store.set(`ffseed/${FIX.build}/ext/D.ffs`, extPack("D", "ZZC", "SMALLX"));
  const env = { CHART_EDGE_SECRET: SECRET, SEED: b, SEED_PIECE: "1" };
  for (const ctxExports of [false, true]) {
    _forgetTrailers();
    const { res, body } = await ask(`/api/seed/v1/${FIX.build}/D/sym/${encodeSymbol("SMALLX")}`, { env, ctxExports });
    assert.equal(res.status, 200, `ctxExports=${ctxExports}`);
    const hdr = JSON.parse(res.headers.get(ENTRY_HEADER));
    assert.equal(hdr.pack, "ext");
    assert.equal(hdr.sym, "SMALLX");
    const got = await decodePiece(res, body);
    assert.deepEqual(got, FIX.expected.D.ZZC.map((x) => ({ t: x.t, o: x.o, h: x.h, l: x.l, c: x.c, v: x.v })));
  }
});

test("E: a device-pack symbol is served from the MAIN pack (the ext pack is not even read)", async () => {
  const b = bucket();
  b.store.set(`ffseed/${FIX.build}/ext/D.ffs`, extPack("D", "ZZC", "SMALLX"));
  const env = { CHART_EDGE_SECRET: SECRET, SEED: b, SEED_PIECE: "1" };
  const { res } = await ask(`/api/seed/v1/${FIX.build}/D/sym/${encodeSymbol("ZZA")}`, { env, ctxExports: false });
  assert.equal(JSON.parse(res.headers.get(ENTRY_HEADER)).pack, "main");
  assert.ok(!b.asked.some((a) => a.includes("/ext/")), b.asked.join("\n"));
});

test("E: in neither pack is 404; no ext pack at all is still a clean 404", async () => {
  for (const withExt of [true, false]) {
    _forgetTrailers();
    const b = bucket();
    if (withExt) b.store.set(`ffseed/${FIX.build}/ext/D.ffs`, extPack("D", "ZZC", "SMALLX"));
    const env = { CHART_EDGE_SECRET: SECRET, SEED: b, SEED_PIECE: "1" };
    const { res } = await ask(`/api/seed/v1/${FIX.build}/D/sym/${encodeSymbol("NOPE")}`, { env, ctxExports: false });
    assert.equal(res.status, 404, `withExt=${withExt}`);
  }
});

test("⛔ E: an ext pack whose trailer names another build is 409, never served", async () => {
  const b = bucket();
  b.store.set(`ffseed/${FIX.build}/ext/D.ffs`, extPack("D", "ZZC", "SMALLX", { build: "20990101T0000Z" }));
  const env = { CHART_EDGE_SECRET: SECRET, SEED: b, SEED_PIECE: "1" };
  const { res } = await ask(`/api/seed/v1/${FIX.build}/D/sym/${encodeSymbol("SMALLX")}`, { env, ctxExports: false });
  assert.equal(res.status, 409);
});

// ── (2026-12-12) the trailer's facts about the symbol ride the entry header (app/src/data/deviceStore/piece.js) ─────────

/** `pack` with its trailer's keys replaced by `extra` (blobs untouched: the trailer is the file's end). */
function withTrailer(pack, extra) {
  const n = pack.length;
  const tlen = Number(new DataView(pack.buffer, pack.byteOffset, n).getBigUint64(n - 16, true));
  const tr = JSON.parse(new TextDecoder().decode(pack.subarray(n - 16 - tlen, n - 16)));
  const tb = new TextEncoder().encode(JSON.stringify({ ...tr, ...extra }));
  const data = n - 16 - tlen;
  const out = new Uint8Array(data + tb.length + 16);
  out.set(pack.subarray(0, data), 0);
  out.set(tb, data);
  new DataView(out.buffer).setBigUint64(data + tb.length, BigInt(tb.length), true);
  out.set(new TextEncoder().encode("UFFSEED1"), data + tb.length + 8);
  return out;
}

test("symbolFactsOf: only what the trailer says, per symbol", () => {
  assert.deepEqual(symbolFactsOf({}, "A"), {});
  assert.deepEqual(symbolFactsOf({ whole: true, partial: ["B"] }, "A"), { whole: true });
  assert.deepEqual(symbolFactsOf({ whole: true, partial: ["B"] }, "B"), {});
  // a `whole` without its `partial` list is malformed (the device refuses such a file): no claim
  assert.deepEqual(symbolFactsOf({ whole: true }, "A"), {});
  assert.deepEqual(symbolFactsOf({ rth_whole: ["A"], series_from: { A: 1700000000, B: -1 } }, "A"), { rth_whole: true, series_from: 1700000000 });
  assert.deepEqual(symbolFactsOf({ rth_whole: ["A"], series_from: { A: 1700000000, B: -1 } }, "B"), {});
});

test("⭐ the entry header carries the trailer's whole / rth_whole / series_from for the symbol, and nothing it does not say", async () => {
  const [a, b] = Object.keys(FIX.expected.D);
  const packs = { ...PACKS, D: withTrailer(PACKS.D, { whole: true, partial: [b], rth_whole: [a], series_from: { [a]: 946684800 } }) };
  const env = { CHART_EDGE_SECRET: SECRET, SEED: bucket(packs), SEED_PIECE: "1" };
  for (const ctxExports of [false, true]) {
    _forgetTrailers();
    const A = JSON.parse((await ask(`/api/seed/v1/${FIX.build}/D/sym/${encodeSymbol(a)}`, { env, ctxExports })).res.headers.get(ENTRY_HEADER));
    assert.equal(A.whole, true);
    assert.equal(A.rth_whole, true);
    assert.equal(A.series_from, 946684800);
    const B = JSON.parse((await ask(`/api/seed/v1/${FIX.build}/D/sym/${encodeSymbol(b)}`, { env, ctxExports })).res.headers.get(ENTRY_HEADER));
    assert.equal("whole" in B, false);
    assert.equal("rth_whole" in B, false);
    assert.equal("series_from" in B, false);
  }
  _forgetTrailers();
  const plain = JSON.parse((await ask(`/api/seed/v1/${FIX.build}/D/sym/${encodeSymbol(a)}`)).res.headers.get(ENTRY_HEADER));
  for (const k of ["whole", "rth_whole", "series_from"]) assert.equal(k in plain, false, k);
});

test("⛔ (2026-12-19) a version-2 pack: a symbol stored at a time base (`t_base`, before 1970) is never a piece; the others are", async () => {
  // a piece carries no base: a client would read the record's stored times as true ones (app/src/data/deviceStore/codec.js tBaseOf)
  const [a, b] = Object.keys(FIX.expected.D);
  const v2 = withTrailer(PACKS.D, { v: 2, t_base: { [a]: -5364662400 } });
  for (const ctxExports of [false, true]) {
    _forgetTrailers();
    const env = { CHART_EDGE_SECRET: SECRET, SEED: bucket({ ...PACKS, D: v2 }), SEED_PIECE: "1" };
    assert.equal((await ask(`/api/seed/v1/${FIX.build}/D/sym/${encodeSymbol(a)}`, { env, ctxExports })).res.status, 404);
    assert.equal((await ask(`/api/seed/v1/${FIX.build}/D/sym/${encodeSymbol(b)}`, { env, ctxExports })).res.status, 200);
    // a version and a key that disagree: the pack is not read at all
    _forgetTrailers();
    const bad = { CHART_EDGE_SECRET: SECRET, SEED: bucket({ ...PACKS, D: withTrailer(PACKS.D, { v: 2 }) }), SEED_PIECE: "1" };
    assert.equal((await ask(`/api/seed/v1/${FIX.build}/D/sym/${encodeSymbol(b)}`, { env: bad, ctxExports })).res.status, 404);
  }
});

test("(2026-12-19) DUAL-PUBLISH: a window of the version 2 daily is read from <build>/v2/D.ffs, the version 1 one from <build>/D.ffs", async () => {
  const [a, b] = Object.keys(FIX.expected.D);
  const v2 = withTrailer(PACKS.D, { v: 2, t_base: { [a]: -5364662400 } });
  for (const ctxExports of [false, true]) {
    _forgetTrailers();
    const SEED = bucket({ ...PACKS, "v2/D": v2 });
    const env = { CHART_EDGE_SECRET: SECRET, SEED, SEED_PIECE: "1" };
    assert.equal((await ask(`/api/seed/v1/${FIX.build}/v2/D/sym/${encodeSymbol(a)}`, { env, ctxExports })).res.status, 404);
    const got = await ask(`/api/seed/v1/${FIX.build}/v2/D/sym/${encodeSymbol(b)}`, { env, ctxExports });
    assert.equal(got.res.status, 200, String(ctxExports));
    assert.ok(SEED.asked.some((k) => k.startsWith(`get ffseed/${FIX.build}/v2/D.ffs@`)), SEED.asked.join(" | "));
    assert.ok(!SEED.asked.some((k) => k.startsWith(`get ffseed/${FIX.build}/D.ffs@`)), "the version 1 file is not read for it");
    // the version 1 route is untouched: `a` (no base there) is a piece
    _forgetTrailers();
    assert.equal((await ask(`/api/seed/v1/${FIX.build}/D/sym/${encodeSymbol(a)}`, { env, ctxExports })).res.status, 200);
  }
});
