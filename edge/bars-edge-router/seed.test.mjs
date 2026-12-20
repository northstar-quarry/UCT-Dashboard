/**
 * /api/seed/ (seed.js): first-frame seed packs built by the PYTHON encoder (tools/ffseed_make_js_fixture.py,
 * synthetic bars) are put in a stand-in bucket, asked for through the real Worker entry point with a real
 * member token, and decoded the way the browser will: trailer from the end of the file, one symbol's blob
 * inflated with DecompressionStream('gzip'), its body decoded by the history lake's own column decoder
 * (app/src/data/historyLake/piece.js decodeBody). Every value must equal the bar the Python side encoded.
 *
 * Run: node --test   (from edge/bars-edge-router/)
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import worker from "./worker.js";
import { parseSeedPath, parseRange, edgeCacheKey, handleSeed, PACK_TYPE, DEFAULT_PREFIX, TEE_MAX_BYTES } from "./seed.js";
import { decodeBody } from "../../app/src/data/historyLake/piece.js";

const FIX = JSON.parse(readFileSync(new URL("./__fixtures__/ffseed.json", import.meta.url), "utf8"));
const SECRET = "test-edge-secret";
const PACKS = Object.fromEntries(Object.entries(FIX.packs).map(([tf, b64]) => [tf, new Uint8Array(Buffer.from(b64, "base64"))]));
const MANIFEST = new TextEncoder().encode(JSON.stringify({ v: 1, kind: "ffseed", build: FIX.build, asof: FIX.asof }));

const b64u = (bytes) => Buffer.from(new Uint8Array(bytes)).toString("base64")
  .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
async function mint({ ent = "bars", exp } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const payload = { ent, exp: exp ?? now + 900, iat: now, v: 1 };
  const payloadB64 = b64u(new TextEncoder().encode(JSON.stringify(payload, Object.keys(payload).sort())));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(SECRET),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return `v1.${payloadB64}.${b64u(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payloadB64)))}`;
}

const streamOf = (bytes) => new Blob([bytes]).stream();

function bucket(prefix = DEFAULT_PREFIX) {
  const store = new Map([[`${prefix}latest.json`, MANIFEST]]);
  for (const [tf, bytes] of Object.entries(PACKS)) store.set(`${prefix}${FIX.build}/${tf}.ffs`, bytes);
  const asked = [];
  return {
    asked,
    store,
    async get(key, opts) {
      const r = opts && opts.range;
      asked.push(r ? `get ${key}@${r.offset}+${r.length}` : `get ${key}`);
      const v = store.get(key);
      if (v === undefined) return null;
      const httpEtag = `"${v.length}-${key.length}-${v[0] ?? 0}"`;
      const inm = opts && opts.onlyIf && typeof opts.onlyIf.get === "function" ? opts.onlyIf.get("if-none-match") : null;
      if (inm && inm.split(",").map((x) => x.trim()).includes(httpEtag)) return { size: v.length, httpEtag };   // no body
      const part = r ? v.subarray(r.offset, r.offset + r.length) : v;
      return { size: v.length, httpEtag, body: streamOf(part), arrayBuffer: async () => part.slice().buffer };
    },
    async head(key) {
      asked.push(`head ${key}`);
      const v = store.get(key);
      return v === undefined ? null : { size: v.length };
    },
  };
}

function memCache() {
  const m = new Map();
  return {
    m,
    async match(k) { const v = m.get(k); return v ? new Response(v.bytes, { headers: v.headers }) : undefined; },
    async put(k, res) { m.set(k, { bytes: new Uint8Array(await res.arrayBuffer()), headers: Object.fromEntries(res.headers) }); },
  };
}

async function ask(path, { cookie = true, headers = {}, method = "GET", env, cache } = {}) {
  const h = { ...headers };
  if (cookie === true) h.cookie = `uct_session=abc; uct_chart_edge=${await mint()}`;
  else if (cookie) h.cookie = cookie;
  const e = env || { CHART_EDGE_SECRET: SECRET, SEED: bucket() };
  const pending = [];
  const ctx = { waitUntil: (p) => pending.push(p) };
  const realFetch = globalThis.fetch;
  const origins = [];
  globalThis.fetch = async (input) => { origins.push(String(input.url || input)); return new Response("origin"); };
  const realCaches = globalThis.caches;
  globalThis.caches = { default: cache || memCache() };
  try {
    const res = await worker.fetch(new Request("https://uctintelligence.com" + path, { method, headers: h }), e, ctx);
    const body = new Uint8Array(await res.arrayBuffer());
    await Promise.all(pending);
    return { res, body, origins, env: e, cache: globalThis.caches.default };
  } finally {
    globalThis.fetch = realFetch;
    globalThis.caches = realCaches;
  }
}

// ---- the browser's decode, step by step (docs/charts/first-frame-seed-format.md section 5) ----
function readTrailer(bytes) {
  const n = bytes.length;
  assert.equal(new TextDecoder().decode(bytes.subarray(n - 8)), "UFFSEED1");
  const tlen = Number(new DataView(bytes.buffer, bytes.byteOffset, n).getBigUint64(n - 16, true));
  const tr = JSON.parse(new TextDecoder().decode(bytes.subarray(n - 16 - tlen, n - 16)));
  assert.equal(tr.v, 1);
  return tr;
}
async function gunzip(blob) {
  const s = new Blob([blob]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(s).arrayBuffer());
}
async function readSymbol(bytes, tr, sym) {
  const e = Object.fromEntries(tr.fields.map((k, i) => [k, tr.symbols[sym][i]]));
  const blob = bytes.subarray(e.off, e.off + e.len);
  const body = tr.comp === "gzip" ? await gunzip(blob) : blob;
  const d = decodeBody({ bars: e.bars, first: e.first, last: e.last, tunit: tr.tunit, vscale: e.vscale, body: e.body, crc: e.crc }, body);
  return Array.from(d.t, (t, i) => ({
    t: tr.tf === "D" ? new Date(t * 1000).toISOString().slice(0, 10) : t,
    o: d.o[i] / e.pscale, h: d.h[i] / e.pscale, l: d.l[i] / e.pscale, c: d.c[i] / e.pscale,
    v: e.vscale === 1 ? d.v[i] : d.v[i] / e.vscale,
  }));
}

test("every fixture pack: worker -> R2 -> bytes unchanged -> browser decode equals the Python bars", async () => {
  for (const tf of Object.keys(PACKS)) {
    const { res, body, origins, env } = await ask(`/api/seed/v1/${FIX.build}/${tf}.ffs`);
    assert.equal(res.status, 200, tf);
    assert.deepEqual(origins, [], "the seed never asks an origin");
    assert.deepEqual(env.SEED.asked, [`get ffseed/${FIX.build}/${tf}.ffs`]);
    assert.equal(res.headers.get("content-type"), PACK_TYPE);
    assert.equal(res.headers.get("cache-control"), "private, max-age=31536000, immutable");
    assert.equal(res.headers.get("content-length"), String(PACKS[tf].length));
    assert.equal(res.headers.get("x-bars-edge"), "seed");
    assert.deepEqual(body, PACKS[tf]);
    const tr = readTrailer(body);
    assert.equal(tr.tf, tf);
    assert.equal(tr.asof, FIX.asof);
    assert.deepEqual(Object.keys(tr.symbols).sort(), Object.keys(FIX.expected[tf]).sort());
    for (const [sym, bars] of Object.entries(FIX.expected[tf])) {
      const got = await readSymbol(body, tr, sym);
      assert.equal(got.length, bars.length);
      for (let i = 0; i < bars.length; i++) {
        for (const k of ["t", "o", "h", "l", "c", "v"]) {
          assert.ok(Object.is(got[i][k], bars[i][k]), `${tf} ${sym} bar ${i} ${k}: ${got[i][k]} != ${bars[i][k]}`);
        }
      }
    }
  }
});

test("the second read of a pack comes from this data center's copy, not R2", async () => {
  const cache = memCache();
  const env = { CHART_EDGE_SECRET: SECRET, SEED: bucket() };
  const path = `/api/seed/v1/${FIX.build}/D.ffs`;
  const first = await ask(path, { env, cache });
  assert.equal(first.res.headers.get("x-bars-edge"), "seed");
  assert.ok(cache.m.has(edgeCacheKey("https://uctintelligence.com", `ffseed/${FIX.build}/D.ffs`)));
  const second = await ask(path, { env, cache });
  assert.equal(second.res.status, 200);
  assert.equal(second.res.headers.get("x-bars-edge"), "seed-edge");
  assert.deepEqual(second.body, PACKS.D);
  assert.deepEqual(env.SEED.asked, [`get ffseed/${FIX.build}/D.ffs`], "R2 read once");
  // the copy never answers without entitlement
  const anon = await ask(path, { env, cache, cookie: false });
  assert.equal(anon.res.status, 401);
});

test("a pack above TEE_MAX_BYTES is never teed: the client streams R2, the edge copy fills from its own read", async () => {
  // review of zero-network PR 3.1 (E1): a tee of the 128.8 MB full-depth D pack buffers the slow client's gap in the
  // Worker's memory, next to the 128 MB isolate limit
  const big = new Uint8Array(TEE_MAX_BYTES + 4096);
  for (let i = 0; i < big.length; i += 997) big[i] = i & 255;
  const env = { CHART_EDGE_SECRET: SECRET, SEED: bucket() };
  env.SEED.store.set(`ffseed/${FIX.build}/D.ffs`, big);
  const cache = memCache();
  const realTee = ReadableStream.prototype.tee;
  let tees = 0;
  ReadableStream.prototype.tee = function (...a) { tees++; return realTee.apply(this, a); };
  try {
    const { res, body } = await ask(`/api/seed/v1/${FIX.build}/D.ffs`, { env, cache });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-length"), String(big.length));
    assert.deepEqual(body, big);
    assert.equal(tees, 0, "a big pack is never teed");
    assert.deepEqual(env.SEED.asked, [`get ffseed/${FIX.build}/D.ffs`, `get ffseed/${FIX.build}/D.ffs`], "its copy is its own R2 read");
    const copy = cache.m.get(edgeCacheKey("https://uctintelligence.com", `ffseed/${FIX.build}/D.ffs`));
    assert.ok(copy, "the edge copy is still made");
    assert.deepEqual(copy.bytes, big);
    // a small pack keeps the one read and the tee
    tees = 0;
    const tf = Object.keys(PACKS).find((k) => k !== "D");
    const small = await ask(`/api/seed/v1/${FIX.build}/${tf}.ffs`, { env, cache });
    assert.deepEqual(small.body, PACKS[tf]);
    assert.equal(tees, 1);
  } finally {
    ReadableStream.prototype.tee = realTee;
  }
});

test("the manifest is short-lived and never copied at the edge", async () => {
  const cache = memCache();
  const { res, body } = await ask("/api/seed/v1/latest.json", { cache });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "private, max-age=60");
  assert.equal(JSON.parse(new TextDecoder().decode(body)).build, FIX.build);
  assert.equal(cache.m.size, 0);
});

test("(2026-12-09) the manifest carries its ETag; a re-check that names it is 304 with no body, a stale one is 200", async () => {
  const first = await ask("/api/seed/v1/latest.json");
  const etag = first.res.headers.get("etag");
  assert.ok(etag && etag.startsWith('"'), String(etag));
  const same = await ask("/api/seed/v1/latest.json", { headers: { "if-none-match": etag } });
  assert.equal(same.res.status, 304);
  assert.equal(same.body.length, 0);
  assert.equal(same.res.headers.get("etag"), etag);
  assert.equal(same.res.headers.get("cache-control"), "private, max-age=60");
  const stale = await ask("/api/seed/v1/latest.json", { headers: { "if-none-match": '"an-older-build"' } });
  assert.equal(stale.res.status, 200);
  assert.equal(JSON.parse(new TextDecoder().decode(stale.body)).build, FIX.build);
  const none = await ask("/api/seed/v1/latest.json", { headers: { "if-none-match": etag }, cookie: false });
  assert.equal(none.res.status, 401);                        // entitlement first, always
});

test("no entitlement, no bytes: 401 and the bucket is never asked", async () => {
  for (const cookie of [false, "uct_chart_edge=v1.bad.sig", `uct_chart_edge=${await mint({ ent: "render" })}`]) {
    const { res, env } = await ask(`/api/seed/v1/${FIX.build}/5.ffs`, { cookie });
    assert.equal(res.status, 401, String(cookie));
    assert.deepEqual(env.SEED.asked, []);
  }
  const expired = await ask("/api/seed/v1/latest.json", { cookie: `uct_chart_edge=${await mint({ exp: 1 })}` });
  assert.equal(expired.res.status, 401);
});

test("only the two exact path forms reach the bucket", async () => {
  for (const p of [
    // (2026-12-02) W.ffs left this list: W and M are packs now (asserted below); Y is a timeframe nobody builds
    "/api/seed/v1/", "/api/seed/v2/latest.json", "/api/seed/v1/latest.json/x", `/api/seed/v1/${FIX.build}/Y.ffs`,
    `/api/seed/v1/${FIX.build}/60e.ffs`, "/api/seed/v1/2026-11-19/D.ffs", `/api/seed/v1/${FIX.build}/D.pack`,
    `/api/seed/v1/../${FIX.build}/D.ffs`, `/api/seed/v1/${FIX.build}/..%2FD.ffs`, "/api/seed/v1/latest",
  ]) {
    const { res, env } = await ask(p);
    assert.equal(res.status, 404, p);
    assert.deepEqual(env.SEED.asked, [], p);
  }
  assert.deepEqual(parseSeedPath(`/api/seed/v1/${FIX.build}/60.ffs`), { kind: "pack", key: `${FIX.build}/60.ffs`, build: FIX.build, tf: "60" });
  assert.deepEqual(parseSeedPath(`/api/seed/v1/${FIX.build}/D.delta.ffs`),
    { kind: "pack", key: `${FIX.build}/D.delta.ffs`, build: FIX.build, tf: "D", delta: true });
  // W and M are packs of their own (2026-12-02); a timeframe nobody builds is still refused
  assert.deepEqual(parseSeedPath(`/api/seed/v1/${FIX.build}/W.ffs`), { kind: "pack", key: `${FIX.build}/W.ffs`, build: FIX.build, tf: "W" });
  // an EXT pack, whole (the device store downloads it): its own R2 key under <build>/ext/
  assert.deepEqual(parseSeedPath(`/api/seed/v1/${FIX.build}/ext/5.ffs`), { kind: "pack", key: `${FIX.build}/ext/5.ffs`, build: FIX.build, tf: "5", ext: true });
  assert.equal(parseSeedPath(`/api/seed/v1/${FIX.build}/ext/W.ffs`), null);          // W and M have no ext pack
  assert.equal(parseSeedPath(`/api/seed/v1/${FIX.build}/ext/5.delta.ffs`), null);    // no delta form
  assert.equal(parseSeedPath(`/api/seed/v1/${FIX.build}/other/5.ffs`), null);
  // (2026-12-19) DUAL-PUBLISH: a D / W / M pack's format version 2 copy, its delta, its ext daily and one symbol's window,
  // under <build>/v2/, beside the version 1 files above (both served)
  assert.deepEqual(parseSeedPath(`/api/seed/v1/${FIX.build}/v2/D.ffs`), { kind: "pack", key: `${FIX.build}/v2/D.ffs`, build: FIX.build, tf: "D", v2: true });
  assert.deepEqual(parseSeedPath(`/api/seed/v1/${FIX.build}/v2/D.delta.ffs`),
    { kind: "pack", key: `${FIX.build}/v2/D.delta.ffs`, build: FIX.build, tf: "D", v2: true, delta: true });
  assert.deepEqual(parseSeedPath(`/api/seed/v1/${FIX.build}/v2/M.ffs`), { kind: "pack", key: `${FIX.build}/v2/M.ffs`, build: FIX.build, tf: "M", v2: true });
  assert.deepEqual(parseSeedPath(`/api/seed/v1/${FIX.build}/v2/ext/D.ffs`),
    { kind: "pack", key: `${FIX.build}/v2/ext/D.ffs`, build: FIX.build, tf: "D", ext: true, v2: true });
  assert.deepEqual(parseSeedPath(`/api/seed/v1/${FIX.build}/v2/D/sym/s-IBM`),
    { kind: "piece", build: FIX.build, tf: "D", enc: "s-IBM", sym: "IBM", key: `${FIX.build}/v2/D.ffs`, extKey: `${FIX.build}/v2/ext/D.ffs`, v2: true });
  for (const bad of ["v2/5.ffs", "v2/ext/5.ffs", "v2/ext/D.delta.ffs", "v2/5/sym/s-IBM", "v2/latest.json", "v2/../D.ffs", "v2/v2/D.ffs", "v2/D"]) {
    assert.equal(parseSeedPath(`/api/seed/v1/${FIX.build}/${bad}`), null, bad);
  }
  // the extended-hours packs: their own manifest, builds and deltas under eth/
  assert.deepEqual(parseSeedPath("/api/seed/v1/eth/latest.json"), { kind: "manifest", key: "eth/latest.json" });
  assert.deepEqual(parseSeedPath(`/api/seed/v1/eth/${FIX.build}/60.ffs`), { kind: "pack", key: `eth/${FIX.build}/60.ffs`, build: FIX.build, tf: "60", eth: true });
  assert.deepEqual(parseSeedPath(`/api/seed/v1/eth/${FIX.build}/1.delta.ffs`),
    { kind: "pack", key: `eth/${FIX.build}/1.delta.ffs`, build: FIX.build, tf: "1", eth: true, delta: true });
  // (2026-12-13) ...and their EXT packs (the ext universe's extended-hours rows), with deltas, under eth/<build>/ext/
  assert.deepEqual(parseSeedPath(`/api/seed/v1/eth/${FIX.build}/ext/5.ffs`),
    { kind: "pack", key: `eth/${FIX.build}/ext/5.ffs`, build: FIX.build, tf: "5", eth: true, ext: true });
  assert.deepEqual(parseSeedPath(`/api/seed/v1/eth/${FIX.build}/ext/60.delta.ffs`),
    { kind: "pack", key: `eth/${FIX.build}/ext/60.delta.ffs`, build: FIX.build, tf: "60", eth: true, ext: true, delta: true });
  for (const bad of ["eth/other.json", `eth/${FIX.build}/D.ffs`, `eth/${FIX.build}/../5.ffs`, "eth/latest.json/x", `eth/${FIX.build}/latest.json`,
    `eth/${FIX.build}/ext/D.ffs`, `eth/${FIX.build}/ext/latest.json`, `eth/${FIX.build}/other/5.ffs`, `eth/${FIX.build}/ext/../5.ffs`,
    `eth/x/ext/5.ffs`, `eth/${FIX.build}/ext/5.ffs/x`]) {
    assert.equal(parseSeedPath(`/api/seed/v1/${bad}`), null, bad);
  }
  assert.equal(parseSeedPath(`/api/seed/v1/${FIX.build}/ext/../5.ffs`), null);
  assert.deepEqual(parseSeedPath(`/api/seed/v1/${FIX.build}/M.delta.ffs`),
    { kind: "pack", key: `${FIX.build}/M.delta.ffs`, build: FIX.build, tf: "M", delta: true });
  for (const bad of ["Y.delta.ffs", "240.ffs", "D.delta", "D.deltas.ffs", ".delta.ffs", "D.delta.delta.ffs", "D.full.ffs"]) {
    assert.equal(parseSeedPath(`/api/seed/v1/${FIX.build}/${bad}`), null, bad);
  }
});

test("method, configuration and a missing object", async () => {
  assert.equal((await ask("/api/seed/v1/latest.json", { method: "POST" })).res.status, 405);
  assert.equal((await ask("/api/seed/v1/latest.json", { env: { CHART_EDGE_SECRET: SECRET } })).res.status, 503);
  const gone = await ask("/api/seed/v1/20200101T0000Z/D.ffs");
  assert.equal(gone.res.status, 404);
  const broken = { CHART_EDGE_SECRET: SECRET, SEED: { async get() { throw new Error("r2 down"); }, async head() { throw new Error("r2 down"); } } };
  const down = await ask(`/api/seed/v1/${FIX.build}/D.ffs`, { env: broken });
  assert.equal(down.res.status, 503);
});

test("HISTORY binding and SEED_PREFIX", async () => {
  const env = { CHART_EDGE_SECRET: SECRET, HISTORY: bucket("seed-x/"), SEED_PREFIX: "seed-x/" };
  const { res, body } = await ask(`/api/seed/v1/${FIX.build}/5.ffs`, { env });
  assert.equal(res.status, 200);
  assert.deepEqual(body, PACKS["5"]);
  assert.deepEqual(env.HISTORY.asked, [`get seed-x/${FIX.build}/5.ffs`]);
});

test("a resumed download: single ranges answer 206 from R2, unsatisfiable ones 416", async () => {
  const pack = PACKS["60"];
  const path = `/api/seed/v1/${FIX.build}/60.ffs`;
  const a = await ask(path, { headers: { range: "bytes=10-109" } });
  assert.equal(a.res.status, 206);
  assert.equal(a.res.headers.get("content-range"), `bytes 10-109/${pack.length}`);
  assert.deepEqual(a.body, pack.subarray(10, 110));
  const tail = await ask(path, { headers: { range: "bytes=-16" } });
  assert.deepEqual(tail.body, pack.subarray(pack.length - 16));
  const open = await ask(path, { headers: { range: `bytes=${pack.length - 5}-` } });
  assert.deepEqual(open.body, pack.subarray(pack.length - 5));
  const bad = await ask(path, { headers: { range: `bytes=${pack.length}-` } });
  assert.equal(bad.res.status, 416);
  assert.equal(bad.res.headers.get("content-range"), `bytes */${pack.length}`);
  assert.equal(parseRange("bytes=0-1,5-6", 100), null, "multi-range: the whole object");
  assert.equal(parseRange(null, 100), null);
  assert.deepEqual(parseRange("bytes=90-500", 100), { offset: 90, length: 10 });
});

test("a daily delta is served from its own key, like a pack", async () => {
  const env = { CHART_EDGE_SECRET: SECRET, SEED: bucket() };
  const delta = new Uint8Array([1, 2, 3, 4, 5]);
  env.SEED.store.set(`ffseed/${FIX.build}/5.delta.ffs`, delta);
  const { res, body } = await ask(`/api/seed/v1/${FIX.build}/5.delta.ffs`, { env });
  assert.equal(res.status, 200);
  assert.deepEqual(body, delta);
  assert.deepEqual(env.SEED.asked, [`get ffseed/${FIX.build}/5.delta.ffs`]);
  assert.equal(res.headers.get("cache-control"), "private, max-age=31536000, immutable");
});

test("HEAD answers the size without a body", async () => {
  const { res, body } = await ask(`/api/seed/v1/${FIX.build}/D.ffs`, { method: "HEAD" });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-length"), String(PACKS.D.length));
  assert.equal(body.length, 0);
});

test("handleSeed is reachable only through the entitlement callback it is given", async () => {
  let called = 0;
  const res = await handleSeed(new Request(`https://x/api/seed/v1/${FIX.build}/D.ffs`), { SEED: bucket() },
    async () => { called++; return "yes"; }, null, { cache: null });
  assert.equal(called, 1);
  assert.equal(res.status, 401, "anything but true is a refusal");
});
