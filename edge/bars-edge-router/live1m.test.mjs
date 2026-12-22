/**
 * live1m.js: universe minute frames from R2 at the edge. Run: node --test (this directory).
 *
 * The frame served here is the PYTHON encoder's (tests/fixtures/minute_frames/codec_plain.bin),
 * gzipped as the publisher stores it, sent over real HTTP with the Worker's headers and decoded by
 * the BROWSER's decoder (app/src/lib/minuteFrames/codec.js): publisher -> R2 -> edge -> browser,
 * value for value.
 */
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import zlib from "node:zlib";

import worker from "./worker.js";
import { parseLive1mPath, handleLive1m, parseParts, coalesceParts, LIVE1M_PREFIX, EDGE_KEY_PATH, HEAD_EDGE_TTL, TODAY_EDGE_TTL,
  SNAP_TYPE, SNAP_PARTS_MAX, SNAP_PART_MAX_BYTES, SNAP_PARTS_MAX_BYTES, SNAP_R2_READS_AT_ONCE } from "./live1m.js";
import { HIST_PREFIX } from "./history.js";
import { decodeFrame, frameRows, todayFrames } from "../../app/src/lib/minuteFrames/codec.js";
import { snapMeta, snapHeader, headerMatches, inflateSection, decodeChain, decodeShard, shardOf } from "../../app/src/lib/minuteFrames/snapshot.js";

const SECRET = "test-edge-secret";
const RAW = new Uint8Array(fs.readFileSync(new URL("../../tests/fixtures/minute_frames/codec_plain.bin", import.meta.url)));
const GZ = new Uint8Array(zlib.gzipSync(RAW));
const CASE = JSON.parse(fs.readFileSync(new URL("../../tests/fixtures/minute_frames/codec_cases.json", import.meta.url), "utf8"))
  .cases.find((c) => c.name === "plain");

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

const DAY = "2026-11-18";
function bucket(prefix = "live1m/") {
  const store = new Map([
    [`${prefix}${DAY}/0930.bin`, GZ],
    [`${prefix}${DAY}/today.bin`, GZ],
    [`${prefix}${DAY}/head.json`, new TextEncoder().encode('{"day":20261118,"seq":330,"today_seq":329}')],
  ]);
  const asked = [];
  return {
    asked, store,
    async get(key) {
      asked.push(key);
      const v = store.get(key);
      if (v === undefined) return null;
      if (v instanceof Error) throw v;
      return { arrayBuffer: async () => v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength) };
    },
  };
}

function fakeCache() {
  const store = new Map();
  const log = { match: [], put: [] };
  return {
    store, log,
    async match(k) { log.match.push(String(k)); const v = store.get(String(k)); return v ? new Response(v.slice()) : undefined; },
    async put(k, res) { log.put.push(String(k)); store.set(String(k), new Uint8Array(await res.arrayBuffer())); },
  };
}

/** Through the real Worker entry, with `cache` as caches.default and waitUntil awaited. */
async function ask(path, { cookie = true, method = "GET", env, cache = fakeCache() } = {}) {
  const had = Object.getOwnPropertyDescriptor(globalThis, "caches");
  Object.defineProperty(globalThis, "caches", { value: { default: cache }, configurable: true, writable: true });
  const h = { "accept-encoding": "gzip, deflate, br" };
  if (cookie === true) h.cookie = `uct_session=abc; uct_chart_edge=${await mint()}`;
  else if (cookie) h.cookie = cookie;
  const e = env || { CHART_EDGE_SECRET: SECRET, LIVE1M: bucket() };
  const waits = [];
  const realFetch = globalThis.fetch;
  const origins = [];
  globalThis.fetch = async (input) => { origins.push(String(input.url || input)); return new Response("origin"); };
  try {
    const res = await worker.fetch(new Request("https://uctintelligence.com" + path, { method, headers: h }), e,
      { waitUntil: (p) => waits.push(p) });
    await Promise.all(waits);
    return { res, env: e, cache, origins };
  } finally {
    globalThis.fetch = realFetch;
    if (had) Object.defineProperty(globalThis, "caches", had); else delete globalThis.caches;
  }
}

/** Send a Worker response over real HTTP and fetch it back (what a browser's HTTP layer does). */
async function overTheWire(res) {
  const raw = Buffer.from(await res.arrayBuffer());
  const server = http.createServer((_req, out) => {
    const headers = {};
    res.headers.forEach((v, k) => { headers[k] = v; });
    out.writeHead(res.status, headers);
    out.end(raw);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    const got = await fetch(`http://127.0.0.1:${server.address().port}/`);
    return { got, body: new Uint8Array(await got.arrayBuffer()) };
  } finally {
    server.close();
  }
}

const P = (file) => `${LIVE1M_PREFIX}v1/${DAY}/${file}`;

test("the surface sits inside /api/hist/ (the member cookie's scope) and the Worker sends it here first", async () => {
  assert.ok(LIVE1M_PREFIX.startsWith(HIST_PREFIX));
  const { res, origins } = await ask(P("0930.bin"));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("x-bars-edge"), "live1m");
  assert.deepEqual(origins, []);                                  // no origin asked
});

test("publisher bytes -> R2 -> edge -> HTTP gzip -> the browser's decoder, value for value", async () => {
  const { res } = await ask(P("0930.bin"));
  assert.equal(res.headers.get("content-encoding"), "gzip");
  assert.equal(res.headers.get("cache-control"), "private, max-age=86400, immutable");
  const { got, body } = await overTheWire(res);
  assert.equal(got.status, 200);
  assert.deepEqual(Array.from(body), Array.from(RAW));              // the HTTP layer inflated it
  const f = decodeFrame(body);
  assert.equal(f.seq, CASE.header.seq);
  const rows = Object.fromEntries(frameRows(f).map((r) => [r.sym, [r.o, r.h, r.l, r.c, r.v]]));
  assert.deepEqual(rows, CASE.blocks[0].rows);
});

test("?raw=1 hands the gzip bytes over as they are stored", async () => {
  const { res } = await ask(P("0930.bin") + "?raw=1");
  assert.equal(res.headers.get("content-encoding"), null);
  assert.equal(res.headers.get("content-type"), "application/gzip");
  assert.deepEqual(Array.from(new Uint8Array(await res.arrayBuffer())), Array.from(GZ));
});

test("only an entitled caller gets anything, and the bucket is not even asked otherwise", async () => {
  const expired = await mint({ exp: Math.floor(Date.now() / 1000) - 5 });
  const wrongEnt = await mint({ ent: "service" });
  for (const cookie of [false, `uct_chart_edge=${expired}`, `uct_chart_edge=${wrongEnt}`, "uct_chart_edge=v1.x.y"]) {
    const env = { CHART_EDGE_SECRET: SECRET, LIVE1M: bucket() };
    const { res } = await ask(P("0930.bin"), { cookie, env });
    assert.equal(res.status, 401, String(cookie));
    assert.deepEqual(env.LIVE1M.asked, []);
  }
});

/** caches.default with expiry: a put's `max-age` is honoured against `clock.t`. */
function ttlCache(clock) {
  const store = new Map();
  const log = { match: [], put: [] };
  return {
    store, log,
    async match(k) {
      log.match.push(String(k));
      const v = store.get(String(k));
      if (!v || clock.t - v.at >= v.ttl * 1000) return undefined;
      return new Response(v.bytes.slice());
    },
    async put(k, res) {
      log.put.push(String(k));
      const ttl = Number((/max-age=(\d+)/.exec(res.headers.get("cache-control") || "") || [0, 0])[1]);
      store.set(String(k), { bytes: new Uint8Array(await res.arrayBuffer()), at: clock.t, ttl });
    },
  };
}

test("a minute file is kept at the edge after one R2 read", async () => {
  const cache = fakeCache();
  const env = { CHART_EDGE_SECRET: SECRET, LIVE1M: bucket() };
  await ask(P("0930.bin"), { cache, env });
  const second = await ask(P("0930.bin"), { cache, env });
  assert.deepEqual(env.LIVE1M.asked, [`live1m/${DAY}/0930.bin`]);
  assert.equal(second.res.headers.get("x-bars-edge"), "live1m-edge");
  assert.ok(cache.log.put[0].includes(EDGE_KEY_PATH));
});

test("⭐ head.json is kept HEAD_EDGE_TTL (2 s) at the edge: 500 members polling cost R2 one read per 2 s", async () => {
  const clock = { t: 1_000_000 };
  const cache = ttlCache(clock);
  const env = { CHART_EDGE_SECRET: SECRET, LIVE1M: bucket() };
  const heads = () => env.LIVE1M.asked.filter((k) => k.endsWith("head.json")).length;
  for (let i = 0; i < 500; i++) {
    const { res } = await ask(P("head.json"), { cache, env });
    assert.equal(res.headers.get("cache-control"), "no-store", "the browser never keeps it");
  }
  assert.equal(heads(), 1);
  clock.t += HEAD_EDGE_TTL * 1000 - 1;
  await ask(P("head.json"), { cache, env });
  assert.equal(heads(), 1, "still inside 2 s");
  clock.t += 1;
  await ask(P("head.json"), { cache, env });
  assert.equal(heads(), 2, "a head is never more than 2 s late");
});

test("⭐ today.bin is kept TODAY_EDGE_TTL under the head's today_seq: a new roll is a new key at once", async () => {
  const clock = { t: 1_000_000 };
  const cache = ttlCache(clock);
  const env = { CHART_EDGE_SECRET: SECRET, LIVE1M: bucket() };
  const todays = () => env.LIVE1M.asked.filter((k) => k.endsWith("today.bin")).length;
  for (let i = 0; i < 3; i++) await ask(P("today.bin"), { cache, env });
  assert.equal(todays(), 1);
  assert.ok(cache.log.put.some((k) => k.endsWith("today.bin?today_seq=329")), cache.log.put.join(" "));
  // the publisher rolls: today.bin first, then the head naming it
  env.LIVE1M.store.set(`live1m/${DAY}/today.bin`, GZ.slice());
  env.LIVE1M.store.set(`live1m/${DAY}/head.json`, new TextEncoder().encode('{"day":20261118,"seq":340,"today_seq":339}'));
  clock.t += HEAD_EDGE_TTL * 1000;                       // the head copy expires; the today copy has not
  await ask(P("today.bin"), { cache, env });
  assert.equal(todays(), 2, "the new head's seq is a new key");
  await ask(P("today.bin"), { cache, env });
  assert.equal(todays(), 2);
  clock.t += TODAY_EDGE_TTL * 1000;
  await ask(P("today.bin"), { cache, env });
  assert.equal(todays(), 3, "never older than 60 s");
});

test("today.bin is not kept when the head cannot be read or names no seq", async () => {
  for (const head of ['{"day":20261118,"seq":3}', "not json", null]) {
    const clock = { t: 1_000_000 };
    const cache = ttlCache(clock);
    const env = { CHART_EDGE_SECRET: SECRET, LIVE1M: bucket() };
    if (head === null) env.LIVE1M.store.delete(`live1m/${DAY}/head.json`);
    else env.LIVE1M.store.set(`live1m/${DAY}/head.json`, new TextEncoder().encode(head));
    for (let i = 0; i < 2; i++) assert.equal((await ask(P("today.bin"), { cache, env })).res.status, 200);
    assert.equal(env.LIVE1M.asked.filter((k) => k.endsWith("today.bin")).length, 2, String(head));
    assert.ok(!cache.log.put.some((k) => k.includes("today.bin")), String(head));
  }
});

test("head is JSON, no-store; today is gzip, no-store", async () => {
  const h = (await ask(P("head.json"))).res;
  assert.equal(h.headers.get("cache-control"), "no-store");
  assert.deepEqual(await h.json(), { day: 20261118, seq: 330, today_seq: 329 });
  const t = (await ask(P("today.bin"))).res;
  assert.equal(t.headers.get("cache-control"), "no-store");
  assert.equal(t.headers.get("content-encoding"), "gzip");
});

test("a minute not out yet is a 404 nobody caches; a missing bucket is 503; a bad object is 502", async () => {
  const cache = fakeCache();
  const r = (await ask(P("0931.bin"), { cache })).res;
  assert.equal(r.status, 404);
  assert.equal(r.headers.get("cache-control"), "no-store");
  assert.equal(cache.log.put.length, 0);
  assert.equal((await ask(P("0930.bin"), { env: { CHART_EDGE_SECRET: SECRET } })).res.status, 503);
  const env = { CHART_EDGE_SECRET: SECRET, LIVE1M: bucket() };
  env.LIVE1M.store.set(`live1m/${DAY}/0930.bin`, RAW);            // not gzip: never served or kept
  assert.equal((await ask(P("0930.bin"), { env, cache })).res.status, 502);
  assert.equal(cache.log.put.length, 0);
  env.LIVE1M.store.set(`live1m/${DAY}/0930.bin`, new Error("r2 down"));
  assert.equal((await ask(P("0930.bin"), { env })).res.status, 503);
});

test("nothing but the three path forms, inside 04:00-19:59, reaches the bucket", async () => {
  const bad = ["v1/2026-11-18/0359.bin", "v1/2026-11-18/2000.bin", "v1/2026-13-01/0930.bin", "v1/2026-11-18/../x",
    "v1/2026-11-18/0930.bin/x", "v2/2026-11-18/0930.bin", "v1/2026-11-18/today.json", "v1/2026-11-18/930.bin", "__edge/x"];
  for (const p of bad) assert.equal(parseLive1mPath(LIVE1M_PREFIX + p), null, p);
  assert.deepEqual(parseLive1mPath(P("0400.bin")), { kind: "frame", rel: `${DAY}/0400.bin` });
  assert.deepEqual(parseLive1mPath(P("1959.bin")), { kind: "frame", rel: `${DAY}/1959.bin` });
  // (2026-12-15) a minute's EARLY file: a minute file in every respect (written once, the same window)
  assert.deepEqual(parseLive1mPath(P("0931.early.bin")), { kind: "frame", rel: `${DAY}/0931.early.bin` });
  for (const p of ["v1/2026-11-18/0359.early.bin", "v1/2026-11-18/0930.late.bin", "v1/2026-11-18/0930.early",
    "v1/2026-11-18/0930.early.early.bin", "v1/2026-11-18/early.bin"]) assert.equal(parseLive1mPath(LIVE1M_PREFIX + p), null, p);
  const env = { CHART_EDGE_SECRET: SECRET, LIVE1M: bucket() };
  for (const p of bad) assert.equal((await ask(LIVE1M_PREFIX + p, { env })).res.status, 404, p);
  assert.deepEqual(env.LIVE1M.asked, []);
  assert.equal((await ask(P("0930.bin"), { method: "POST" })).res.status, 405);
  const head = await ask(P("0930.bin"), { method: "HEAD" });
  assert.equal(head.res.status, 200);
});

test("(2026-12-21) a repair's PATCH: its one path form, written once, served as gzip JSON and kept like a minute file", async () => {
  const name = "patch-1796830000000-3.json";
  assert.deepEqual(parseLive1mPath(P(name)), { kind: "patch", rel: `${DAY}/${name}` });
  for (const p of ["patch-1-3.json", "patch-1796830000000-.json", "patch-1796830000000-12345.json", "patch-x-1.json",
    "patch-1796830000000-3.json.gz", "patch-1796830000000-3.bin", "../patch-1796830000000-3.json"]) {
    assert.equal(parseLive1mPath(P(p)), null, p);
  }
  const body = JSON.stringify({ v: 1, id: 1796830000000, k: 3, symbols: ["AAPL"], minutes: [[1, 1]], rows: {} });
  const env = { CHART_EDGE_SECRET: SECRET, LIVE1M: bucket() };
  env.LIVE1M.store.set(`live1m/${DAY}/${name}`, new Uint8Array(zlib.gzipSync(Buffer.from(body))));
  const cache = fakeCache();
  const r = (await ask(P(name), { env, cache })).res;
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("content-type"), "application/json");
  assert.equal(r.headers.get("content-encoding"), "gzip");
  assert.match(r.headers.get("cache-control"), /immutable/);
  assert.equal(zlib.gunzipSync(Buffer.from(await r.arrayBuffer())).toString(), body);
  assert.equal(cache.log.put.length, 1);
  assert.equal((await ask(P("patch-1796830000000-4.json"), { env, cache })).res.status, 404);
});

// ── the DAY SNAPSHOT (2026-12-21; api/services/minute_snapshot.py, app/src/lib/minuteFrames/snapshot.js) ─────────────

const SNAP_CASE = JSON.parse(fs.readFileSync(new URL("../../tests/fixtures/minute_frames/snap_cases.json", import.meta.url), "utf8")).cases.rich;
const SNAP = new Uint8Array(fs.readFileSync(new URL(`../../tests/fixtures/minute_frames/${SNAP_CASE.file}`, import.meta.url)));
const SNAP_DAY = "2026-11-20";
const SP = (file) => `${LIVE1M_PREFIX}v1/${SNAP_DAY}/${file}`;
/** An R2 bucket that answers ranges as R2 does (`get(key, { range: { offset, length } })`: clamped at the end). */
function snapBucket() {
  const store = new Map([[`live1m/${SNAP_DAY}/${SNAP_CASE.snap.name}`, SNAP]]);
  const asked = [];
  return {
    asked, store,
    async get(key, opts) {
      asked.push(opts && opts.range ? `${key}@${opts.range.offset}:${opts.range.length}` : key);
      const v = store.get(key);
      if (v === undefined) return null;
      if (v instanceof Error) throw v;
      const r = opts && opts.range ? v.subarray(opts.range.offset, opts.range.offset + opts.range.length) : v;
      return { arrayBuffer: async () => r.buffer.slice(r.byteOffset, r.byteOffset + r.byteLength) };
    },
  };
}

test("⭐ a day snapshot: its one path form; the whole object as stored, immutable, kept at the edge after one R2 read", async () => {
  const name = SNAP_CASE.snap.name;
  assert.deepEqual(parseLive1mPath(SP(name)), { kind: "snap", rel: `${SNAP_DAY}/${name}` });
  for (const p of ["snap-404-1795000000000.bin", "snap-0404-1.bin", "snap-0404-1795000000000.json", "snap-0404-1795000000000.bin.gz",
    "snap-0404-17950000000000000.bin", "snap-x404-1795000000000.bin", "../snap-0404-1795000000000.bin", "snap.bin"]) {
    assert.equal(parseLive1mPath(SP(p)), null, p);
  }
  const env = { CHART_EDGE_SECRET: SECRET, LIVE1M: snapBucket() };
  const cache = fakeCache();
  const r = (await ask(SP(name), { env, cache })).res;
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("content-type"), SNAP_TYPE);
  assert.equal(r.headers.get("content-encoding"), null);                 // its sections are gzip, each on its own
  assert.match(r.headers.get("cache-control"), /^private, max-age=86400, immutable$/);
  assert.equal(r.headers.get("x-bars-edge"), "live1m");
  assert.deepEqual(new Uint8Array(await r.arrayBuffer()), SNAP);
  assert.deepEqual(env.LIVE1M.asked, [`live1m/${SNAP_DAY}/${name}`]);
  assert.deepEqual(cache.log.put, [`https://uctintelligence.com${EDGE_KEY_PATH}live1m/${SNAP_DAY}/${name}`]);
  const again = (await ask(SP(name), { env, cache })).res;
  assert.equal(again.headers.get("x-bars-edge"), "live1m-edge");
  assert.deepEqual(new Uint8Array(await again.arrayBuffer()), SNAP);
  assert.equal(env.LIVE1M.asked.length, 1);                              // the data center's copy answered
  assert.equal((await ask(SP(name), { env, cache, method: "HEAD" })).res.status, 200);
  // the data center's copy is written AFTER the answer: handed to waitUntil, or the Worker ends before it is kept
  const waits = [];
  const direct = await handleLive1m(new Request("https://uctintelligence.com" + SP(name)), { LIVE1M: snapBucket() }, async () => true,
    { waitUntil: (p) => waits.push(p) }, { cache: fakeCache() });
  assert.equal(direct.status, 200);
  assert.equal(waits.length, 1);
  // only an entitled caller, and the bucket is not asked otherwise
  const anon = { CHART_EDGE_SECRET: SECRET, LIVE1M: snapBucket() };
  assert.equal((await ask(SP(name), { env: anon, cookie: false })).res.status, 401);
  assert.equal((await ask(SP(name) + "?parts=0:10", { env: anon, cookie: false })).res.status, 401);
  assert.deepEqual(anon.LIVE1M.asked, []);
  // a snapshot that is not there: 404, nothing kept; an object that is not one: 502, nothing kept
  const c2 = fakeCache();
  assert.equal((await ask(SP("snap-0405-1795000000001.bin"), { env, cache: c2 })).res.status, 404);
  env.LIVE1M.store.set(`live1m/${SNAP_DAY}/snap-0405-1795000000001.bin`, GZ);
  assert.equal((await ask(SP("snap-0405-1795000000001.bin"), { env, cache: c2 })).res.status, 502);
  assert.deepEqual(c2.log.put, []);
  env.LIVE1M.store.set(`live1m/${SNAP_DAY}/snap-0406-1795000000002.bin`, new Error("r2 down"));
  assert.equal((await ask(SP("snap-0406-1795000000002.bin"), { env, cache: c2 })).res.status, 503);
});

test("⭐ ?parts=: the chain and the shards a device's charts need in ONE request, read by the browser's reader", async () => {
  const meta = snapMeta({ snap: SNAP_CASE.snap });
  const ks = [shardOf("AAA", meta.n), shardOf("BRK-B", meta.n)];
  const parts = [[0, meta.hdr + meta.chain], ...ks.map((k) => [meta.offs[k], meta.lens[k]])];
  const env = { CHART_EDGE_SECRET: SECRET, LIVE1M: snapBucket() };
  const cache = fakeCache();
  const key = `live1m/${SNAP_DAY}/${meta.name}`;
  const r = (await ask(`${SP(meta.name)}?parts=${parts.map(([o, n]) => `${o}:${n}`).join(",")}`, { env, cache })).res;
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("x-bars-edge"), "live1m-parts");
  assert.match(r.headers.get("cache-control"), /immutable/);
  assert.equal(r.headers.get("content-encoding"), null);
  const { body } = await overTheWire(r);
  assert.equal(body.length, parts.reduce((n, p) => n + p[1], 0));
  // R2 was asked for exactly those ranges; nothing was kept (and the whole object's copy was not asked for)
  assert.deepEqual(env.LIVE1M.asked.slice().sort(), parts.map(([o, n]) => `${key}@${o}:${n}`).sort());
  assert.deepEqual(cache.log.put, []);
  assert.deepEqual(cache.log.match, []);
  // the device's own reader takes them: the header is the head's entry, the chain the day's frames, the shards' rows the day file's
  const header = snapHeader(body.subarray(0, meta.hdr));
  assert.equal(headerMatches(header, meta), true);
  const chain = decodeChain(await inflateSection(body.subarray(meta.hdr, meta.hdr + meta.chain)));
  const today = new Uint8Array(fs.readFileSync(new URL(`../../tests/fixtures/minute_frames/${SNAP_CASE.today}`, import.meta.url)));
  const want = new Map();
  let nFrames = 0;
  for (const f of todayFrames(today)) {
    nFrames++;
    for (const blk of f.blocks) for (let i = blk.start; i < blk.end; i++) {
      const sym = f.symbols[f.sym[i]];
      if (!want.has(sym)) want.set(sym, []);
      want.get(sym).push(blk.minute, blk.kind, f.o[i], f.h[i], f.l[i], f.c[i], f.v[i], f.av ? f.av[i] : NaN);
    }
  }
  assert.equal(chain.frames.length, nFrames);
  let at = meta.hdr + meta.chain;
  let rows = 0;
  for (const k of ks) {
    const sh = decodeShard(await inflateSection(body.subarray(at, at + meta.lens[k])), chain, { k });
    at += meta.lens[k];
    for (const s of sh.symbols) {
      if (!s.rows) continue;
      assert.equal(s.rows.length, want.get(s.sym).length, s.sym);
      assert.ok(s.rows.every((x, i) => Object.is(x, want.get(s.sym)[i])), s.sym);
      rows += s.n;
    }
  }
  assert.ok(rows > 100, "NON-VACUITY: rows were compared");
});

test("?parts= is a list of whole ranges or nothing: a bad list is 400 before R2, a short range 416, a missing object 404", async () => {
  assert.deepEqual(parseParts("0:10,20:5"), [[0, 10], [20, 5]]);
  const many = Array.from({ length: SNAP_PARTS_MAX + 1 }, (_x, i) => `${i}:1`).join(",");
  // (review of #5764) the whole answer is capped at 4 MB: five ranges of the largest size allowed are one too many
  assert.equal(SNAP_PARTS_MAX_BYTES, 4 * 1024 * 1024);
  assert.equal(parseParts(Array.from({ length: 4 }, (_x, i) => `${i * SNAP_PART_MAX_BYTES}:${SNAP_PART_MAX_BYTES}`).join(",")).length, 4);
  const bad = ["", "0", "0:0", "0-10", "a:1", "0:1,", ",0:1", "0:1;2:3", "-1:5", "0:1.5", `0:${SNAP_PART_MAX_BYTES + 1}`, many,
    Array.from({ length: 5 }, (_x, i) => `${i * SNAP_PART_MAX_BYTES}:${SNAP_PART_MAX_BYTES}`).join(","),
    `0:${SNAP_PART_MAX_BYTES},${SNAP_PART_MAX_BYTES}:${SNAP_PART_MAX_BYTES},9000000:${SNAP_PART_MAX_BYTES},9900000:${SNAP_PART_MAX_BYTES},0:1`, "0:99999999999"];
  for (const q of bad) assert.equal(parseParts(q), null, q);
  assert.equal(parseParts(Array.from({ length: SNAP_PARTS_MAX }, (_x, i) => `${i}:1`).join(",")).length, SNAP_PARTS_MAX);
  const env = { CHART_EDGE_SECRET: SECRET, LIVE1M: snapBucket() };
  const name = SNAP_CASE.snap.name;
  for (const q of bad) assert.equal((await ask(`${SP(name)}?parts=${q}`, { env })).res.status, 400, q);
  assert.deepEqual(env.LIVE1M.asked, []);
  // a range past the object's end comes back short from R2: never joined into an answer
  const short = (await ask(`${SP(name)}?parts=0:16,${SNAP.length - 8}:16`, { env })).res;
  assert.equal(short.status, 416);
  assert.equal((await ask(`${SP("snap-0405-1795000000001.bin")}?parts=0:16`, { env })).res.status, 404);
  env.LIVE1M.store.set(`live1m/${SNAP_DAY}/snap-0406-1795000000002.bin`, new Error("r2 down"));
  assert.equal((await ask(`${SP("snap-0406-1795000000002.bin")}?parts=0:16`, { env })).res.status, 503);
  assert.equal((await ask(`${SP(name)}?parts=0:16`, { env, method: "POST" })).res.status, 405);
  // a minute file takes no parts (the query is not part of what it is)
  const plainEnv = { CHART_EDGE_SECRET: SECRET, LIVE1M: bucket() };
  assert.equal((await ask(P("0930.bin") + "?parts=0:4", { env: plainEnv })).res.headers.get("content-encoding"), "gzip");
});

test("(review of #5764) ranges that touch are ONE R2 read, at most 6 reads are in flight, and the answer is in the order asked", async () => {
  const meta = snapMeta({ snap: SNAP_CASE.snap });
  const key = `live1m/${SNAP_DAY}/${meta.name}`;
  // a run of 20 shards asked backwards (one read), the header + chain (it touches shard 0: the same read), and 9
  // shards apart from them and from each other (a read each)
  const run = Array.from({ length: 20 }, (_x, i) => 19 - i);
  const apart = [30, 40, 50, 60, 70, 80, 90, 100, 110];
  const parts = [...run.map((k) => [meta.offs[k], meta.lens[k]]), [0, meta.hdr + meta.chain], ...apart.map((k) => [meta.offs[k], meta.lens[k]])];
  assert.deepEqual(coalesceParts([[10, 5], [0, 10], [15, 1], [30, 2]]), [
    { offset: 0, length: 16, pieces: [[1, 0, 10], [0, 10, 5], [2, 15, 1]] }, { offset: 30, length: 2, pieces: [[3, 0, 2]] }]);
  assert.deepEqual(coalesceParts([[0, 10], [5, 10]]).length, 2);            // (overlapping, not touching: two reads)
  const b = snapBucket();
  const inner = b.get.bind(b);
  let now = 0, most = 0;
  b.get = async (k, opts) => {
    now++; most = Math.max(most, now);
    await new Promise((r) => setTimeout(r, 2));
    try { return await inner(k, opts); } finally { now--; }
  };
  const r = (await ask(`${SP(meta.name)}?parts=${parts.map(([o, n]) => `${o}:${n}`).join(",")}`, { env: { CHART_EDGE_SECRET: SECRET, LIVE1M: b } })).res;
  assert.equal(r.status, 200);
  const body = new Uint8Array(await r.arrayBuffer());
  const want = Buffer.concat(parts.map(([o, n]) => Buffer.from(SNAP.subarray(o, o + n))));
  assert.ok(Buffer.from(body).equals(want), "the bytes of every range, in the order asked");
  assert.equal(b.asked.length, 1 + apart.length);                          // 30 ranges, 10 R2 reads
  assert.ok(b.asked.includes(`${key}@0:${meta.offs[20]}`), "the header, the chain and shards 0-19 are one read");
  assert.equal(most, SNAP_R2_READS_AT_ONCE);
  assert.ok(most <= 6);
  // a read R2 answers short refuses the whole ask, coalesced or not
  const short = (await ask(`${SP(meta.name)}?parts=${SNAP.length - 20}:10,${SNAP.length - 10}:20`, { env: { CHART_EDGE_SECRET: SECRET, LIVE1M: snapBucket() } })).res;
  assert.equal(short.status, 416);
});

test("LIVE1M_PREFIX overrides the object prefix", async () => {
  const env = { CHART_EDGE_SECRET: SECRET, LIVE1M: bucket("x/"), LIVE1M_PREFIX: "x/" };
  assert.equal((await ask(P("0930.bin"), { env })).res.status, 200);
  assert.deepEqual(env.LIVE1M.asked, [`x/${DAY}/0930.bin`]);
});

test("history paths are untouched by the live1m branch", async () => {
  const { res } = await ask("/api/hist/v1/index/s-ZZTEST.json", { env: { CHART_EDGE_SECRET: SECRET } });
  assert.equal(res.headers.get("x-bars-edge"), "history");
  assert.equal(typeof handleLive1m, "function");
});
