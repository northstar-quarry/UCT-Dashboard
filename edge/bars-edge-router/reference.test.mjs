/**
 * The per-symbol reference reads at the edge (reference.js): a shared cache for ENTITLED reads of answers the
 * origin marked keepable, and nothing else. Run: node --test   (from edge/bars-edge-router/)
 */
import test from "node:test";
import assert from "node:assert/strict";

import { handleReference, referenceRouteOf, originMaxAge, REFERENCE_ROUTES, GATE_PAID, cacheKeyOf,
         browserCacheControl } from "./reference.js";

const SECRET = "test-edge-secret";
const b64u = (bytes) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function mint({ ent = "bars", exp, g } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const payload = { ent, exp: exp ?? now + 900, iat: now, v: 1 };
  if (g !== undefined) payload.g = g;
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
    async put(req, res) { m.set(req.url, res.clone()); },
  };
}

function origin({ status = 200, cc = "private, max-age=300", body = '{"name":"Nvidia"}', setCookie = null } = {}) {
  const calls = [];
  const fetchImpl = async (req, init) => {
    calls.push({ url: req.url, init: init || {}, cookie: req.headers.get("cookie") });
    const h = { "content-type": "application/json" };
    if (cc) h["cache-control"] = cc;
    if (setCookie) h["set-cookie"] = setCookie;
    return new Response(body, { status, headers: h });
  };
  return { calls, fetchImpl };
}

const ENTITLED = { classify: async () => "entitled", strip: () => {} };
const NOT_ENTITLED = { classify: async () => "not-entitled", strip: () => {} };
const URL_META = "https://uctintelligence.com/api/ticker-meta/NVDA";

test("routes: the six reads, one symbol segment; never the batch, list, status or rebuild routes", () => {
  for (const p of ["/api/ticker-meta/NVDA", "/api/ticker-ipo/BRK.B", "/api/chart/markers/SPY",
                   "/api/research/snapshot/AAPL"]) assert.equal(referenceRouteOf(p).gate, undefined, p);
  // the two PAID reads are GATED routes (review of #3549 N1: their origin gate refuses `comped`, the edge admits it)
  for (const p of ["/api/delisted/LEH", "/api/single-stock-etfs/TSLA"]) assert.equal(referenceRouteOf(p).gate, GATE_PAID, p);
  for (const p of ["/api/ticker-meta/batch", "/api/single-stock-etfs/status", "/api/single-stock-etfs/rebuild",
                   "/api/delisted/list", "/api/delisted/LIST", "/api/delisted/", "/api/delisted/A/B",
                   "/api/ticker-meta/", "/api/ticker-meta/A/B", "/api/bars/NVDA", "/api/research/snapshot-batch"])
    assert.equal(referenceRouteOf(p), null, p);
});

test("origin max-age: only an explicit positive max-age is keepable", () => {
  assert.equal(originMaxAge("private, max-age=300"), 300);
  assert.equal(originMaxAge("no-store"), 0);
  assert.equal(originMaxAge("private, no-cache, max-age=300"), 0);
  assert.equal(originMaxAge(""), 0);
  assert.equal(originMaxAge(null), 0);
});

test("an entitled miss fills the cache; the next entitled read is a hit and never reaches the origin", async () => {
  const cache = memCache();
  const o = origin();
  const r1 = await handleReference(new Request(URL_META), { ...ENTITLED, cache, fetchImpl: o.fetchImpl });
  assert.equal(r1.headers.get("x-ref-edge"), "miss-stored");
  assert.equal(await r1.text(), '{"name":"Nvidia"}');
  const r2 = await handleReference(new Request(URL_META), { ...ENTITLED, cache, fetchImpl: o.fetchImpl });
  assert.equal(r2.headers.get("x-ref-edge"), "hit");
  assert.equal(await r2.text(), '{"name":"Nvidia"}');
  assert.equal(r2.headers.get("cache-control"), "private, max-age=300");   // the browser gets the origin's own
  assert.equal(o.calls.length, 1);
  assert.equal(o.calls[0].init.cache, "no-store");
});

test("the stored copy lives min(origin max-age, the route's cap)", async () => {
  const cache = memCache();
  await handleReference(new Request("https://uctintelligence.com/api/research/snapshot/AAPL"),
    { ...ENTITLED, cache, fetchImpl: origin({ cc: "private, max-age=86400" }).fetchImpl });
  const stored = [...cache.m.values()][0];
  const cap = REFERENCE_ROUTES.find((r) => r.prefix === "/api/research/snapshot/").capS;
  assert.match(stored.headers.get("cache-control"), new RegExp(`s-maxage=${cap}\\b`));
});

for (const [why, o] of [
  ["an error", origin({ status: 503, cc: "private, max-age=300" })],
  ["an answer the origin did not mark keepable (empty / still resolving)", origin({ cc: null })],
  ["a no-store answer", origin({ cc: "no-store" })],
  ["an answer that sets a cookie", origin({ setCookie: "k=v; Path=/" })],
]) {
  test(`never stored: ${why}`, async () => {
    const cache = memCache();
    const r = await handleReference(new Request(URL_META), { ...ENTITLED, cache, fetchImpl: o.fetchImpl });
    assert.equal(r.headers.get("x-ref-edge"), "miss");
    assert.equal(cache.m.size, 0);
  });
}

test("not entitled: the origin answers, the cache is neither read nor written", async () => {
  const cache = memCache();
  await handleReference(new Request(URL_META), { ...ENTITLED, cache, fetchImpl: origin().fetchImpl });
  assert.equal(cache.m.size, 1);
  const o = origin({ status: 401, cc: "no-store", body: '{"detail":"Not authenticated"}' });
  const r = await handleReference(new Request(URL_META), { ...NOT_ENTITLED, cache, fetchImpl: o.fetchImpl });
  assert.equal(r.status, 401);
  assert.equal(r.headers.get("x-ref-edge"), "origin");
  assert.equal(o.calls.length, 1);
});

test("only GET meets the cache", async () => {
  const cache = memCache();
  const o = origin();
  const r = await handleReference(new Request(URL_META, { method: "HEAD" }), { ...ENTITLED, cache, fetchImpl: o.fetchImpl });
  assert.equal(r.headers.get("x-ref-edge"), "origin");
  assert.equal(cache.m.size, 0);
});

test("another hostname is answered 404", async () => {
  const r = await handleReference(new Request("https://bars-edge-router.example.workers.dev/api/ticker-meta/NVDA"),
    { ...ENTITLED, cache: memCache(), fetchImpl: origin().fetchImpl });
  assert.equal(r.status, 404);
});

// ── the GATED routes (2026-12-08): delisted and the single-stock ETF family ─────────────────────────────────────────
const PAID = { classify: async () => ({ entitled: true, gate: GATE_PAID }), strip: () => {} };
const NO_CLASS = { classify: async () => ({ entitled: true, gate: null }), strip: () => {} };   // e.g. comped
const URL_DEL = "https://uctintelligence.com/api/delisted/LEH";
const URL_ETF = "https://uctintelligence.com/api/single-stock-etfs/TSLA";

test("gated: a paid-class member fills and then hits; the key carries the gate class, never the bare URL", async () => {
  for (const u of [URL_DEL, URL_ETF]) {
    const cache = memCache();
    const o = origin({ cc: "private, max-age=300", body: '{"delisted":true}' });
    const r1 = await handleReference(new Request(u), { ...PAID, cache, fetchImpl: o.fetchImpl });
    assert.equal(r1.headers.get("x-ref-edge"), "miss-stored", u);
    assert.deepEqual([...cache.m.keys()], [`https://uctintelligence.com/__ref-gate/${GATE_PAID}${new URL(u).pathname}`]);
    assert.ok(!cache.m.has(u), "a gated copy is never kept under the URL alone");
    const r2 = await handleReference(new Request(u), { ...PAID, cache, fetchImpl: o.fetchImpl });
    assert.equal(r2.headers.get("x-ref-edge"), "hit", u);
    assert.equal(o.calls.length, 1, u);
  }
});

test("gated: a copy under any other key (the bare URL, another class) is never served to a paid-class member", async () => {
  const cache = memCache();
  const planted = () => new Response('{"planted":true}', { status: 200, headers: {
    "content-type": "application/json", "cache-control": "public, max-age=300", "x-ref-browser-cc": "private, max-age=300",
    "x-ref-stored-at": String(Math.floor(Date.now() / 1000)) } });
  await cache.put(new Request(URL_DEL), planted());
  await cache.put(new Request("https://uctintelligence.com/__ref-gate/comped/api/delisted/LEH"), planted());
  const o = origin({ body: '{"delisted":true}' });
  const r = await handleReference(new Request(URL_DEL), { ...PAID, cache, fetchImpl: o.fetchImpl });
  assert.equal(r.headers.get("x-ref-edge"), "miss-stored");
  assert.equal(await r.text(), '{"delisted":true}');
  assert.equal(o.calls.length, 1);
});

test("gated: an entitled member WITHOUT the gate class (comped) never meets the copy: the origin answers, cache untouched", async () => {
  for (const u of [URL_DEL, URL_ETF]) {
    const cache = memCache();
    await handleReference(new Request(u), { ...PAID, cache, fetchImpl: origin().fetchImpl });   // a paid copy exists
    assert.equal(cache.m.size, 1);
    const o = origin({ status: 402, cc: null, body: '{"detail":"requires a paid plan"}' });
    for (const who of [NO_CLASS, ENTITLED, { classify: async () => ({ entitled: true, gate: "comped" }), strip: () => {} }]) {
      const r = await handleReference(new Request(u), { ...who, cache, fetchImpl: o.fetchImpl });
      assert.equal(r.status, 402, u);                                        // exactly the origin's own answer
      assert.equal(r.headers.get("x-ref-edge"), "origin", u);
    }
    assert.equal(o.calls.length, 3, u);
    assert.equal(cache.m.size, 1, u);                                        // nothing written for them
  }
});

test("gated: a gate class without entitlement is not entitled", async () => {
  const cache = memCache();
  const o = origin();
  const r = await handleReference(new Request(URL_DEL),
    { classify: async () => ({ entitled: false, gate: GATE_PAID }), strip: () => {}, cache, fetchImpl: o.fetchImpl });
  assert.equal(r.headers.get("x-ref-edge"), "origin");
  assert.equal(cache.m.size, 0);
});

test("ungated routes keep the URL alone as their key (copies stored before this change stay readable)", () => {
  const u = new URL(URL_META + "?x=1");
  assert.equal(cacheKeyOf(u, referenceRouteOf(u.pathname), GATE_PAID).url, u.toString());
  assert.equal(cacheKeyOf(u, referenceRouteOf(u.pathname), null).url, u.toString());
});

test("TTL per route: the copy lives min(origin max-age, the route's cap), for every route", async () => {
  const caps = Object.fromEntries(REFERENCE_ROUTES.map((r) => [r.prefix, r.capS]));
  assert.deepEqual(caps, { "/api/ticker-meta/": 3600, "/api/ticker-ipo/": 86400, "/api/chart/markers/": 3600,
                           "/api/research/snapshot/": 600, "/api/delisted/": 3600, "/api/single-stock-etfs/": 300 });
  for (const r of REFERENCE_ROUTES) {
    for (const originS of [60, 10_000_000]) {
      const cache = memCache();
      await handleReference(new Request(`https://uctintelligence.com${r.prefix}ACME`),
        { ...PAID, cache, fetchImpl: origin({ cc: `private, max-age=${originS}` }).fetchImpl });
      const stored = [...cache.m.values()][0];
      const want = Math.min(originS, r.capS);
      assert.equal(stored.headers.get("cache-control"), `public, s-maxage=${want}, max-age=${want}`, `${r.prefix} ${originS}`);
    }
  }
});

test("a hit's browser lifetime is the origin's max-age LESS the copy's age (never longer than a direct origin read)", async () => {
  assert.equal(browserCacheControl("private, max-age=3600", 0), "private, max-age=3600");
  assert.equal(browserCacheControl("private, max-age=3600", 3000), "private, max-age=600");
  assert.equal(browserCacheControl("private, max-age=300", 900), "private, max-age=0");
  let t = 1_800_000_000_000;
  const now = () => t;
  const cache = memCache();
  const o = origin({ cc: "private, max-age=3600", body: '{"delisted":false}' });
  await handleReference(new Request(URL_DEL), { ...PAID, cache, fetchImpl: o.fetchImpl, now });
  t += 2_000_000;                                                             // 2,000 s later
  const r = await handleReference(new Request(URL_DEL), { ...PAID, cache, fetchImpl: o.fetchImpl, now });
  assert.equal(r.headers.get("x-ref-edge"), "hit");
  assert.equal(r.headers.get("cache-control"), "private, max-age=1600");
});

// worker.js reaches app/src/data/historyLake/*.js, which import extensionless ('./lakeIndex', a Vite spelling), so
// plain `node --test` cannot load it on a box where that resolution fails (every worker.js-importing test here shares
// this). The handler rails above need no worker.js; this one runs where the module graph loads, and says so otherwise.
let worker = null;
let workerWhy = "";
try { worker = (await import("./worker.js")).default; } catch (e) { workerWhy = String(e && e.code || e); }

test("through the routed Worker: the edge cookie is verified and stripped; a forged one is not entitled",
     { skip: worker ? false : `worker.js does not load under plain node here (${workerWhy})` }, async () => {
  const tok = await mint();
  const realFetch = globalThis.fetch;
  const realCaches = globalThis.caches;
  const seen = [];
  globalThis.caches = { default: memCache() };
  globalThis.fetch = async (input, init) => {
    const req = input instanceof Request ? input : new Request(input, init);
    seen.push({ cookie: req.headers.get("cookie"), init: init || {} });
    return new Response('{"name":"Nvidia"}', { status: 200,
      headers: { "content-type": "application/json", "cache-control": "private, max-age=300" } });
  };
  try {
    const env = { CHART_EDGE_SECRET: SECRET };
    const ctx = { waitUntil: () => {} };
    const ok = await worker.fetch(new Request(URL_META, { headers: { cookie: `uct_session=s1; uct_chart_edge=${tok}` } }), env, ctx);
    assert.equal(ok.headers.get("x-ref-edge"), "miss-stored");
    assert.equal(seen[0].cookie, "uct_session=s1");                       // the edge cookie never reaches the origin
    const hit = await worker.fetch(new Request(URL_META, { headers: { cookie: `uct_chart_edge=${tok}` } }), env, ctx);
    assert.equal(hit.headers.get("x-ref-edge"), "hit");
    const forged = await worker.fetch(new Request(URL_META, { headers: { cookie: "uct_chart_edge=v1.e30.AAAA" } }), env, ctx);
    assert.equal(forged.headers.get("x-ref-edge"), "origin");             // a forged token never meets the cache
    const anon = await worker.fetch(new Request(URL_META), env, ctx);
    assert.equal(anon.headers.get("x-ref-edge"), "origin");
  } finally {
    globalThis.fetch = realFetch;
    globalThis.caches = realCaches;
  }
});

test("through the routed Worker: a gated read meets the copy only with a SIGNED paid class",
     { skip: worker ? false : `worker.js does not load under plain node here (${workerWhy})` }, async () => {
  const paid = await mint({ g: "paid" });
  const comped = await mint();                       // a valid member token with no gate class
  const other = await mint({ g: "comped" });
  const service = await mint({ ent: "service" });
  const realFetch = globalThis.fetch;
  const realCaches = globalThis.caches;
  let originCalls = 0;
  globalThis.caches = { default: memCache() };
  globalThis.fetch = async (input, init) => {
    originCalls += 1;
    return new Response('{"delisted":true}', { status: 200,
      headers: { "content-type": "application/json", "cache-control": "private, max-age=3600" } });
  };
  try {
    const env = { CHART_EDGE_SECRET: SECRET };
    const ctx = { waitUntil: () => {} };
    const get = (headers) => worker.fetch(new Request(URL_DEL, { headers }), env, ctx);
    assert.equal((await get({ cookie: `uct_chart_edge=${paid}` })).headers.get("x-ref-edge"), "miss-stored");
    assert.equal((await get({ cookie: `uct_chart_edge=${paid}` })).headers.get("x-ref-edge"), "hit");
    for (const h of [{ cookie: `uct_chart_edge=${comped}` }, { cookie: `uct_chart_edge=${other}` },
                     { "x-chart-edge-token": service }, {}]) {
      assert.equal((await get(h)).headers.get("x-ref-edge"), "origin", JSON.stringify(Object.keys(h)));
    }
    // a `g` claim on a token that does not verify is nothing
    const [v, p, sig] = comped.split(".");
    const forgedPayload = b64u(new TextEncoder().encode(JSON.stringify({ ...JSON.parse(atob(p.replace(/-/g, "+").replace(/_/g, "/"))), g: "paid" })));
    assert.equal((await get({ cookie: `uct_chart_edge=${v}.${forgedPayload}.${sig}` })).headers.get("x-ref-edge"), "origin");
    assert.equal(originCalls, 6);
  } finally {
    globalThis.fetch = realFetch;
    globalThis.caches = realCaches;
  }
});
