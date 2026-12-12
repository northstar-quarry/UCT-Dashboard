/**
 * The device-pack shards at the edge (packs.js): this Worker's own copy for ENTITLED reads of what the origin marked
 * immutable, and nothing else. Run: node --import ./test-support/extensionless.mjs --test   (from edge/bars-edge-router/)
 */
import test from "node:test";
import assert from "node:assert/strict";

import { handlePack, isPackPath, packShardOf, immutableMaxAge, packKeyOf, PACK_ROUTES, PACK_KEY_ORIGIN,
         FILL_TIMEOUT_MS } from "./packs.js";

const SECRET = "test-edge-secret";
const b64u = (bytes) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function mint({ ent = "bars", exp } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const payload = { ent, exp: exp ?? now + 900, iat: now, v: 1 };
  const json = JSON.stringify(payload, Object.keys(payload).sort());
  const payloadB64 = b64u(new TextEncoder().encode(json));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(SECRET),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payloadB64));
  return `v1.${payloadB64}.${b64u(sig)}`;
}

/** A Cache API double: a Map keyed by URL. */
function memCache() {
  const m = new Map();
  return {
    m,
    async match(req) { const r = m.get(req.url); return r ? r.clone() : undefined; },
    async put(req, res) { m.set(req.url, new Response(await res.arrayBuffer(), res)); },
  };
}

const IMMUTABLE = "public, max-age=31536000, immutable";
const PAID_BODY = '{"pack":"paid shard bytes"}';

function origin({ status = 200, cc = IMMUTABLE, body = PAID_BODY, setCookie = null } = {}) {
  const o = { calls: [] };
  o.fetchImpl = async (req, init) => {
    o.calls.push({ url: req.url, init: init || {}, cookie: req.headers.get("cookie"), method: req.method });
    const h = { "content-type": "application/json" };
    if (cc) h["cache-control"] = cc;
    if (setCookie) h["set-cookie"] = setCookie;
    return new Response(body, { status, headers: h });
  };
  return o;
}

function bg() {
  const jobs = [];
  return { waitUntil: (p) => { jobs.push(p); }, settle: () => Promise.all(jobs.splice(0)) };
}

const ENTITLED = { classify: async () => "entitled", strip: () => {} };
const NOT_ENTITLED = { classify: async () => "not-entitled", strip: () => {} };
const Z = "https://uctintelligence.com";
const BARS = `${Z}/api/barspack/2026-12-10/007`;
const INTRA = `${Z}/api/intradaypack/2026-12-10/003`;
const EARN = `${Z}/api/earningspack/ab12cd34/5`;
const SHARDS = [BARS, `${Z}/api/barspack/2026-12-10/delta`, `${Z}/api/barspack/2026-12-10/hot`,
                `${Z}/api/barspack/2026-12-10/spark`, INTRA, `${Z}/api/intradaypack/2026-12-10/delta`, EARN];

test("routes: the three pack prefixes; only a shard path WITHOUT a query is a shard", () => {
  for (const u of SHARDS) assert.ok(packShardOf(new URL(u)), u);
  for (const p of ["/api/barspack/manifest", "/api/intradaypack/manifest", "/api/earningspack/manifest",
                   "/api/earningspack/changed", "/api/earningspack/coverage", "/api/earningspack/tonight",
                   "/api/barspack/2026-12-10", "/api/barspack/2026-1-10/007", "/api/barspack/2026-12-10/007/x",
                   "/api/barspack/2026-12-10/other", "/api/intradaypack/2026-12-10/hot", "/api/earningspack/a-b/1",
                   "/api/earningspack/ab12/x"]) {
    assert.ok(isPackPath(p), p);
    assert.equal(packShardOf(new URL(Z + p)), null, p);
  }
  assert.equal(packShardOf(new URL(BARS + "?x=1")), null, "a query string is never a shard (no key games)");
  assert.ok(!isPackPath("/api/bars/AAPL") && !isPackPath("/api/bars-history/AAPL") && !isPackPath("/api/barspackx/1"));
});

test("immutable max-age: only an answer the origin marked immutable, with a positive max-age, is keepable", () => {
  assert.equal(immutableMaxAge(IMMUTABLE), 31536000);
  assert.equal(immutableMaxAge("private, max-age=31536000, immutable"), 31536000);   // the earnings pack: the WORKER keeps it
  assert.equal(immutableMaxAge("public, max-age=300, stale-while-revalidate=86400"), 0);   // a manifest
  assert.equal(immutableMaxAge("no-store, max-age=0"), 0);
  assert.equal(immutableMaxAge("no-cache, max-age=10, immutable"), 0);
  assert.equal(immutableMaxAge("immutable"), 0);
  assert.equal(immutableMaxAge(null), 0);
});

test("an entitled miss fills this Worker's copy under the INTERNAL key (a second, background read); the next entitled read is a hit, no origin", async () => {
  for (const u of SHARDS) {
    const cache = memCache();
    const b = bg();
    const o = origin();
    const r1 = await handlePack(new Request(u), { ...ENTITLED, cache, fetchImpl: o.fetchImpl, waitUntil: b.waitUntil });
    assert.equal(r1.headers.get("x-pack-edge"), "miss-fill", u);
    assert.equal(await r1.text(), PAID_BODY);
    assert.equal(r1.headers.get("cache-control"), IMMUTABLE);
    assert.equal(r1.headers.get("content-encoding"), null);
    await b.settle();
    assert.deepEqual([...cache.m.keys()], [`${PACK_KEY_ORIGIN}${new URL(u).pathname}`], u);
    const r2 = await handlePack(new Request(u), { ...ENTITLED, cache, fetchImpl: o.fetchImpl, waitUntil: b.waitUntil });
    assert.equal(r2.headers.get("x-pack-edge"), "hit", u);
    assert.equal(await r2.text(), PAID_BODY);
    assert.equal(r2.headers.get("cache-control"), IMMUTABLE, "the browser gets the origin's own header");
    for (const h of ["x-pack-browser-cc", "x-pack-stored-at"]) assert.equal(r2.headers.get(h), null, h);
    assert.equal(o.calls.length, 2, u);                                       // the member's read, then the fill's
    assert.ok(o.calls.every((c) => c.init.cache === "no-store"), u);
  }
});

test("the copy lives at most the route's cap: a day for a date-keyed pack, 30 days for the content-keyed earnings pack", async () => {
  const caps = Object.fromEntries(PACK_ROUTES.map((r) => [r.family, r.capS]));
  assert.deepEqual(caps, { barspack: 86400, intradaypack: 86400, earningspack: 2592000 });
  for (const [u, cap] of [[BARS, 86400], [INTRA, 86400], [EARN, 2592000]]) {
    const cache = memCache();
    const b = bg();
    await handlePack(new Request(u), { ...ENTITLED, cache, fetchImpl: origin().fetchImpl, waitUntil: b.waitUntil });
    await b.settle();
    assert.equal([...cache.m.values()][0].headers.get("cache-control"), `public, s-maxage=${cap}, max-age=${cap}`, u);
  }
});

for (const [why, o] of [
  ["a 404 for a shard not yet published", origin({ status: 404, cc: "no-store, max-age=0", body: "" })],
  ["an error", origin({ status: 503, cc: IMMUTABLE })],
  ["an answer the origin did not mark immutable", origin({ cc: "public, max-age=300" })],
  ["an answer that sets a cookie", origin({ setCookie: "k=v; Path=/" })],
]) {
  test(`never stored: ${why}`, async () => {
    const cache = memCache();
    const b = bg();
    const r = await handlePack(new Request(BARS), { ...ENTITLED, cache, fetchImpl: o.fetchImpl, waitUntil: b.waitUntil });
    assert.equal(r.headers.get("x-pack-edge"), "miss");
    await b.settle();
    assert.equal(cache.m.size, 0);
  });
}

test("⛔ ENTITLEMENT: a cached PAID shard is never served to anonymous, lapsed, forged or failed-verify callers; they meet the origin's gate, uncached", async () => {
  for (const u of SHARDS) {
    const cache = memCache();
    const b = bg();
    await handlePack(new Request(u), { ...ENTITLED, cache, fetchImpl: origin().fetchImpl, waitUntil: b.waitUntil });
    await b.settle();
    assert.equal(cache.m.size, 1, "a paid copy exists");
    const gate = origin({ status: 401, cc: "no-store", body: '{"detail":"Not authenticated"}' });
    for (const who of [NOT_ENTITLED, { classify: async () => { throw new Error("verify failed"); }, strip: () => {} },
                       { classify: async () => "entitled?", strip: () => {} }, { classify: async () => undefined, strip: () => {} }]) {
      const r = await handlePack(new Request(u), { ...who, cache, fetchImpl: gate.fetchImpl, waitUntil: b.waitUntil });
      assert.equal(r.status, 401, u);
      assert.equal(r.headers.get("x-pack-edge"), "origin", u);
      assert.notEqual(await r.text(), PAID_BODY, u);
    }
    assert.equal(gate.calls.length, 4, u);
    assert.ok(gate.calls.every((c) => c.init.cache === "no-store"), "the zone cache is bypassed too");
    await b.settle();
    assert.equal(cache.m.size, 1, "nothing written for them");
  }
});

test("⛔ ENTITLEMENT: the copy is only ever looked up under the internal key; a planted zone-URL copy is never served", async () => {
  const cache = memCache();
  await cache.put(new Request(BARS), new Response('{"planted":true}', { status: 200,
    headers: { "content-type": "application/json", "cache-control": IMMUTABLE } }));
  const b = bg();
  const o = origin();
  const r = await handlePack(new Request(BARS), { ...ENTITLED, cache, fetchImpl: o.fetchImpl, waitUntil: b.waitUntil });
  assert.equal(r.headers.get("x-pack-edge"), "miss-fill");
  assert.equal(await r.text(), PAID_BODY);
  assert.equal(packKeyOf(new URL(BARS)).url, `${PACK_KEY_ORIGIN}/api/barspack/2026-12-10/007`);
  assert.ok(!new URL(PACK_KEY_ORIGIN).hostname.endsWith("uctintelligence.com"), "never a zone key");
  await b.settle();
});

test("only GET meets the copy", async () => {
  for (const method of ["HEAD", "POST"]) {
    const cache = memCache();
    const o = origin();
    const r = await handlePack(new Request(BARS, { method }), { ...ENTITLED, cache, fetchImpl: o.fetchImpl });
    assert.equal(r.headers.get("x-pack-edge"), "origin", method);
    assert.equal(cache.m.size, 0, method);
  }
});

test("a manifest or any other pack path passes UNTOUCHED (the same request object, no classify, no cache)", async () => {
  for (const p of ["/api/barspack/manifest", "/api/intradaypack/manifest", "/api/earningspack/manifest",
                   "/api/earningspack/changed?since=70", `/api/barspack/2026-12-10/007?x=1`]) {
    const seen = [];
    const req = new Request(Z + p, { headers: { cookie: "uct_session=s; uct_chart_edge=t" } });
    const r = await handlePack(req, {
      classify: async () => { throw new Error("never asked"); }, strip: () => { throw new Error("never asked"); },
      cache: { match: async () => { throw new Error("never read"); }, put: async () => { throw new Error("never written"); } },
      fetchImpl: async (q, init) => { seen.push({ q, init }); return new Response("{}", { status: 200 }); },
    });
    assert.equal(r.status, 200, p);
    assert.equal(seen.length, 1, p);
    assert.equal(seen[0].q, req, p);
    assert.equal(seen[0].init, undefined, p);
  }
});

test("another hostname is answered 404", async () => {
  const r = await handlePack(new Request("https://bars-edge-router.example.workers.dev/api/barspack/2026-12-10/007"),
    { ...ENTITLED, cache: memCache(), fetchImpl: origin().fetchImpl });
  assert.equal(r.status, 404);
});

// worker.js reaches modules with extensionless imports: run with `--import ./test-support/extensionless.mjs` (CI does).
let worker = null;
let workerWhy = "";
try { worker = (await import("./worker.js")).default; } catch (e) { workerWhy = String(e && e.code || e); }

test("⛔ through the routed Worker: only a VERIFIED member or service token meets the copy; the edge cookie never reaches the origin",
     { skip: worker ? false : `worker.js does not load under plain node here (${workerWhy})` }, async () => {
  const member = await mint();
  const service = await mint({ ent: "service" });
  const expired = await mint({ exp: Math.floor(Date.now() / 1000) - 10 });
  const realFetch = globalThis.fetch;
  const realCaches = globalThis.caches;
  const seen = [];
  globalThis.caches = { default: memCache() };
  globalThis.fetch = async (input, init) => {
    const req = input instanceof Request ? input : new Request(input, init);
    seen.push({ cookie: req.headers.get("cookie"), token: req.headers.get("x-chart-edge-token"), init: init || {} });
    const anon = !(req.headers.get("cookie") || "").includes("uct_session");
    return anon ? new Response('{"detail":"Not authenticated"}', { status: 401, headers: { "cache-control": "no-store" } })
                : new Response(PAID_BODY, { status: 200, headers: { "content-type": "application/json", "cache-control": IMMUTABLE } });
  };
  const jobs = [];
  try {
    const env = { CHART_EDGE_SECRET: SECRET };
    const ctx = { waitUntil: (p) => jobs.push(p) };
    const get = (headers) => worker.fetch(new Request(BARS, { headers }), env, ctx);
    const first = await get({ cookie: `uct_session=s1; uct_chart_edge=${member}` });
    assert.equal(first.headers.get("x-pack-edge"), "miss-fill");
    assert.equal(seen[0].cookie, "uct_session=s1");                       // the edge cookie never reaches the origin
    await Promise.all(jobs.splice(0));
    const hit = await get({ cookie: `uct_chart_edge=${member}` });
    assert.equal(hit.headers.get("x-pack-edge"), "hit");
    assert.equal(await hit.text(), PAID_BODY);
    const svc = await get({ "x-chart-edge-token": service });
    assert.equal(svc.headers.get("x-pack-edge"), "hit");
    for (const h of [{}, { cookie: "uct_chart_edge=v1.e30.AAAA" }, { cookie: `uct_chart_edge=${expired}` },
                     { "x-chart-edge-token": member },                       // a MEMBER token as a service header
                     { cookie: `uct_chart_edge=${service}` }]) {              // a service token as the member cookie
      const r = await get(h);
      assert.equal(r.headers.get("x-pack-edge"), "origin", JSON.stringify(h));
      assert.equal(r.status, 401, JSON.stringify(h));
      assert.notEqual(await r.text(), PAID_BODY);
    }
    assert.ok(seen.every((s) => s.token === null), "the service header never reaches the origin");
    const manifest = await worker.fetch(new Request(`${Z}/api/barspack/manifest`, { headers: { cookie: "uct_session=s1" } }), env, ctx);
    assert.equal(manifest.headers.get("x-pack-edge"), null, "a manifest is not a shard: untouched");
  } finally {
    globalThis.fetch = realFetch;
    globalThis.caches = realCaches;
  }
});


// ── review of #4861 (2026-12-11): the member's answer untouched, one fill per key, Range and escaped paths ─────────

test("M1: the member's miss answer is the origin's, streamed UNTOUCHED (never teed, its Content-Encoding kept); the copy is decoded content", async () => {
  const realTee = ReadableStream.prototype.tee;
  let tees = 0;
  ReadableStream.prototype.tee = function (...a) { tees += 1; return realTee.apply(this, a); };
  try {
    const cache = memCache();
    const b = bg();
    const calls = [];
    const fetchImpl = async (req, init) => {
      calls.push(init);
      return new Response(PAID_BODY, { status: 200, headers: { "content-type": "application/json", "cache-control": IMMUTABLE,
                                                                  "content-encoding": "gzip", "x-origin-mark": "1" } });
    };
    const r = await handlePack(new Request(BARS), { ...ENTITLED, cache, fetchImpl, waitUntil: b.waitUntil });
    assert.equal(r.headers.get("x-pack-edge"), "miss-fill");
    assert.equal(r.headers.get("content-encoding"), "gzip", "the origin's own encoding, untouched");
    assert.equal(r.headers.get("x-origin-mark"), "1");
    assert.equal(await r.text(), PAID_BODY);
    await b.settle();
    assert.equal(tees, 0, "nothing was teed");
    assert.equal(calls.length, 2);
    const stored = [...cache.m.values()][0];
    assert.equal(stored.headers.get("content-encoding"), null, "the copy carries no Content-Encoding");
  } finally {
    ReadableStream.prototype.tee = realTee;
  }
});

test("M1: ONE fill per key in flight: a burst of first looks is one extra origin read, then hits", async () => {
  const cache = memCache();
  const b = bg();
  const o = origin();
  const opts = { ...ENTITLED, cache, fetchImpl: o.fetchImpl, waitUntil: b.waitUntil };
  const [r1, r2, r3] = await Promise.all([handlePack(new Request(BARS), opts), handlePack(new Request(BARS), opts),
                                          handlePack(new Request(BARS), opts)]);
  assert.deepEqual([r1, r2, r3].map((r) => r.headers.get("x-pack-edge")).sort(), ["miss-fill", "miss-filling", "miss-filling"]);
  await b.settle();
  assert.equal(o.calls.length, 4, "three member reads + ONE fill");
  assert.equal(cache.m.size, 1);
  assert.equal((await handlePack(new Request(BARS), opts)).headers.get("x-pack-edge"), "hit");
  assert.equal(o.calls.length, 4);
});

test("M1: a fill whose own read is not keepable stores nothing and releases its key", async () => {
  const cache = memCache();
  const b = bg();
  let n = 0;
  const fetchImpl = async () => {
    n += 1;
    const status = n === 2 ? 503 : 200;                                      // the FILL's read fails
    return new Response(PAID_BODY, { status, headers: { "content-type": "application/json", "cache-control": IMMUTABLE } });
  };
  const opts = { ...ENTITLED, cache, fetchImpl, waitUntil: b.waitUntil };
  assert.equal((await handlePack(new Request(BARS), opts)).headers.get("x-pack-edge"), "miss-fill");
  await b.settle();
  assert.equal(cache.m.size, 0);
  assert.equal((await handlePack(new Request(BARS), opts)).headers.get("x-pack-edge"), "miss-fill", "the key was released");
  await b.settle();
  assert.equal(cache.m.size, 1);
});

test("a Range read passes through UNTOUCHED and never meets or fills the copy", async () => {
  const cache = memCache();
  const b = bg();
  await handlePack(new Request(BARS), { ...ENTITLED, cache, fetchImpl: origin().fetchImpl, waitUntil: b.waitUntil });
  await b.settle();
  assert.equal(cache.m.size, 1, "a copy exists");
  const seen = [];
  const req = new Request(BARS, { headers: { range: "bytes=0-99", cookie: "uct_session=s" } });
  const r = await handlePack(req, { ...ENTITLED, cache, waitUntil: b.waitUntil,
    fetchImpl: async (q, init) => { seen.push({ q, init }); return new Response("partial", { status: 206, headers: { "cache-control": IMMUTABLE } }); } });
  assert.equal(r.status, 206);
  assert.equal(r.headers.get("x-pack-edge"), null);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].q, req);
  assert.equal(seen[0].init, undefined);
  await b.settle();
  assert.equal(cache.m.size, 1);
});

test("a shard path spelled with percent-escapes is not a shard: it passes through and is never stored", async () => {
  for (const p of ["/api/barspack/2026-12-10/%30%30%37", "/api/barspack/2026%2D12%2D10/007", "/api/earningspack/ab12/%35",
                   "/api/intradaypack/2026-12-10/%64elta"]) {
    const cache = memCache();
    const b = bg();
    const seen = [];
    const req = new Request(Z + p);
    const r = await handlePack(req, { ...ENTITLED, cache, waitUntil: b.waitUntil,
      fetchImpl: async (q, init) => { seen.push({ q, init }); return new Response(PAID_BODY, { status: 200, headers: { "cache-control": IMMUTABLE } }); } });
    assert.equal(r.headers.get("x-pack-edge"), null, p);
    assert.equal(seen.length, 1, p);
    assert.equal(seen[0].q, req, p);
    await b.settle();
    assert.equal(cache.m.size, 0, p);
  }
});


// ── review of #4861 (2026-12-11): a bounded fill, read with the member's own session ────────────────────────────────

test("L1: a fill that never answers is aborted at its timeout and releases its key", { timeout: 3000 }, async () => {
  assert.equal(FILL_TIMEOUT_MS, 10_000);
  const cache = memCache();
  const b = bg();
  let n = 0;
  let aborted = 0;
  const fetchImpl = (req) => {
    n += 1;
    if (n === 2) {                                                       // the FILL's read hangs
      req.signal?.addEventListener("abort", () => { aborted += 1; });
      return new Promise(() => {});
    }
    return Promise.resolve(new Response(PAID_BODY, { status: 200, headers: { "content-type": "application/json",
                                                                              "cache-control": IMMUTABLE } }));
  };
  const opts = { ...ENTITLED, cache, fetchImpl, waitUntil: b.waitUntil, fillTimeoutMs: 20 };
  assert.equal((await handlePack(new Request(BARS), opts)).headers.get("x-pack-edge"), "miss-fill");
  await b.settle();                                                       // settles at the 20 ms timeout
  assert.equal(aborted, 1, "the hung fill read was aborted");
  assert.equal(cache.m.size, 0);
  assert.equal((await handlePack(new Request(BARS), opts)).headers.get("x-pack-edge"), "miss-fill", "the key was released");
  await b.settle();
  assert.equal(cache.m.size, 1);
});

test("⛔ L2 through the routed Worker: the fill reads with the member's OWN session, never the edge cookie or service header",
     { skip: worker ? false : `worker.js does not load under plain node here (${workerWhy})` }, async () => {
  const member = await mint();
  const realFetch = globalThis.fetch;
  const realCaches = globalThis.caches;
  const calls = [];
  globalThis.caches = { default: memCache() };
  globalThis.fetch = async (input, init) => {
    const req = input instanceof Request ? input : new Request(input, init);
    calls.push({ cookie: req.headers.get("cookie"), token: req.headers.get("x-chart-edge-token"),
                 auth: req.headers.get("authorization") });
    return new Response(PAID_BODY, { status: 200, headers: { "content-type": "application/json", "cache-control": IMMUTABLE } });
  };
  const jobs = [];
  try {
    const env = { CHART_EDGE_SECRET: SECRET };
    const ctx = { waitUntil: (p) => jobs.push(p) };
    const r = await worker.fetch(new Request(BARS, { headers: {
      cookie: `uct_session=s1; theme=dark; uct_chart_edge=${member}`, "x-chart-edge-token": "v1.junk.sig" } }), env, ctx);
    assert.equal(r.headers.get("x-pack-edge"), "miss-fill");
    await Promise.all(jobs.splice(0));
    assert.equal(calls.length, 2, "the member's read, then the fill's");
    assert.equal(calls[1].cookie, calls[0].cookie, "the fill carries the member's own session");
    assert.equal(calls[0].cookie, "uct_session=s1; theme=dark");
    assert.ok(calls.every((c) => !String(c.cookie).includes("uct_chart_edge")), "never the edge cookie");
    assert.ok(calls.every((c) => c.token === null), "never the service header");
  } finally {
    globalThis.fetch = realFetch;
    globalThis.caches = realCaches;
  }
});
