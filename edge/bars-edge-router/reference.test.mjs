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

// ── BOUNDED STALE-WHILE-REVALIDATE (2026-12-11) ─────────────────────────────────────────────────────────────────────
// 67-74% of this cache's lookups found an expired copy. The origin opts a route in with `stale-while-revalidate=S`; the
// copy then lives F + min(S, staleCapS) and, past F, is served stale (browser max-age=0) while one refresh runs.

/** An origin whose answer can be changed between reads; it counts its calls. */
function liveOrigin({ cc = "private, max-age=300, stale-while-revalidate=300", body = '{"v":1}', status = 200 } = {}) {
  const o = { calls: 0, cc, body, status };
  o.fetchImpl = async (req, init) => {
    o.calls += 1;
    return new Response(o.body, { status: o.status, headers: { "content-type": "application/json", "cache-control": o.cc } });
  };
  return o;
}

function clock(t0 = 1_800_000_000_000) {
  const c = { t: t0 };
  c.now = () => c.t;
  c.advance = (s) => { c.t += s * 1000; };
  return c;
}

function bg() {
  const jobs = [];
  return { jobs, waitUntil: (p) => { jobs.push(p); }, settle: () => Promise.all(jobs.splice(0)) };
}

test("stale: the copy lives its fresh time plus min(origin's stale window, the route's staleCapS)", async () => {
  for (const r of REFERENCE_ROUTES) {
    assert.ok(Number.isInteger(r.staleCapS) && r.staleCapS > 0, r.prefix);
    for (const asked of [60, 10_000_000]) {
      const cache = memCache();
      const o = liveOrigin({ cc: `private, max-age=300, stale-while-revalidate=${asked}` });
      await handleReference(new Request(`https://uctintelligence.com${r.prefix}ACME`), { ...PAID, cache, fetchImpl: o.fetchImpl });
      const stored = [...cache.m.values()][0];
      const fresh = Math.min(300, r.capS);
      const life = fresh + Math.min(asked, r.staleCapS);
      assert.equal(stored.headers.get("cache-control"), `public, s-maxage=${life}, max-age=${life}`, `${r.prefix} ${asked}`);
      assert.equal(stored.headers.get("x-ref-fresh-s"), String(fresh), r.prefix);
    }
  }
});

test("stale: short where the answer moves intraday, long where it changes with a release", () => {
  const cap = Object.fromEntries(REFERENCE_ROUTES.map((r) => [r.prefix, r.staleCapS]));
  assert.ok(cap["/api/ticker-meta/"] <= 600 && cap["/api/research/snapshot/"] <= 600);
  for (const p of ["/api/ticker-ipo/", "/api/delisted/", "/api/chart/markers/"]) assert.ok(cap[p] >= 43200, p);
});

test("stale: past its fresh time, inside the window, the copy is served at once, never kept by the browser, and refreshed ONCE", async () => {
  const c = clock();
  const cache = memCache();
  const b = bg();
  const o = liveOrigin();
  const opts = { ...ENTITLED, cache, fetchImpl: o.fetchImpl, now: c.now, waitUntil: b.waitUntil };
  await handleReference(new Request(URL_META), opts);
  await b.settle();
  o.body = '{"v":2}';
  c.advance(301);                                                                  // fresh 300 s: now stale
  const s1 = await handleReference(new Request(URL_META), opts);
  const s2 = await handleReference(new Request(URL_META), opts);                   // while the refresh runs
  assert.equal(s1.headers.get("x-ref-edge"), "stale");
  assert.equal(await s1.text(), '{"v":1}');
  assert.equal(s1.headers.get("cache-control"), "private, max-age=0");            // ⛔ never a positive browser lifetime
  assert.equal(s2.headers.get("x-ref-edge"), "stale");
  assert.equal(s2.headers.get("cache-control"), "private, max-age=0");
  await b.settle();
  assert.equal(o.calls, 2, "one fill, then ONE refresh for two stale reads");
  const h = await handleReference(new Request(URL_META), opts);
  assert.equal(h.headers.get("x-ref-edge"), "hit");
  assert.equal(await h.text(), '{"v":2}');
  assert.equal(h.headers.get("cache-control"), "private, max-age=300");
  assert.equal(o.calls, 2);
});

test("stale: a positive browser lifetime is never given to a stale copy, even when the route's cap is under the origin's", async () => {
  const c = clock();
  const cache = memCache();
  const b = bg();
  // the ETF family's cap is 300 s; an origin max-age of 3600 leaves 3,299 s of ITS lifetime at 301 s: still stale here
  const o = liveOrigin({ cc: "private, max-age=3600, stale-while-revalidate=600" });
  const opts = { ...PAID, cache, fetchImpl: o.fetchImpl, now: c.now, waitUntil: b.waitUntil };
  await handleReference(new Request(URL_ETF), opts);
  await b.settle();
  c.advance(301);
  const s = await handleReference(new Request(URL_ETF), opts);
  assert.equal(s.headers.get("x-ref-edge"), "stale");
  assert.equal(s.headers.get("cache-control"), "private, max-age=0");
  await b.settle();
});

test("stale: past the whole window it is a miss; without the origin's opt-in there is no window at all", async () => {
  const c = clock();
  const cache = memCache();
  const b = bg();
  const o = liveOrigin();
  const opts = { ...ENTITLED, cache, fetchImpl: o.fetchImpl, now: c.now, waitUntil: b.waitUntil };
  await handleReference(new Request(URL_META), opts);
  await b.settle();
  c.advance(300 + 300 + 1);                                     // the Cache API double never expires: the age decides
  const r = await handleReference(new Request(URL_META), opts);
  assert.equal(r.headers.get("x-ref-edge"), "miss-stored");
  await b.settle();

  const c2 = clock();
  const cache2 = memCache();
  const o2 = liveOrigin({ cc: "private, max-age=300" });
  const opts2 = { ...ENTITLED, cache: cache2, fetchImpl: o2.fetchImpl, now: c2.now, waitUntil: b.waitUntil };
  await handleReference(new Request(URL_META), opts2);
  await b.settle();
  assert.equal([...cache2.m.values()][0].headers.get("cache-control"), "public, s-maxage=300, max-age=300");
  c2.advance(301);
  assert.equal((await handleReference(new Request(URL_META), opts2)).headers.get("x-ref-edge"), "miss-stored");
  await b.settle();
});

test("stale: a copy stored before the window existed (no fresh time) is a hit for as long as the cache keeps it", async () => {
  const cache = memCache();
  const c = clock();
  await cache.put(new Request(URL_META), new Response('{"old":true}', { status: 200, headers: {
    "content-type": "application/json", "cache-control": "public, s-maxage=300, max-age=300",
    "x-ref-browser-cc": "private, max-age=300", "x-ref-stored-at": String(Math.floor(c.now() / 1000) - 100) } }));
  const r = await handleReference(new Request(URL_META), { ...ENTITLED, cache, fetchImpl: liveOrigin().fetchImpl, now: c.now });
  assert.equal(r.headers.get("x-ref-edge"), "hit");
  assert.equal(r.headers.get("cache-control"), "private, max-age=200");
});

test("stale: the edge-only directive never reaches a browser (miss-stored, miss, origin)", async () => {
  const b = bg();
  const cc = "private, max-age=300, stale-while-revalidate=300";
  const stored = await handleReference(new Request(URL_META), { ...ENTITLED, cache: memCache(), fetchImpl: liveOrigin({ cc }).fetchImpl, waitUntil: b.waitUntil });
  assert.equal(stored.headers.get("x-ref-edge"), "miss-stored");
  assert.equal(stored.headers.get("cache-control"), "private, max-age=300");
  const anon = await handleReference(new Request(URL_META), { ...NOT_ENTITLED, cache: memCache(), fetchImpl: liveOrigin({ cc }).fetchImpl });
  assert.equal(anon.headers.get("x-ref-edge"), "origin");
  assert.equal(anon.headers.get("cache-control"), "private, max-age=300");
  const withCookie = liveOrigin({ cc });
  const f = withCookie.fetchImpl;
  withCookie.fetchImpl = async (q, i) => { const r = await f(q, i); const h = new Headers(r.headers); h.set("set-cookie", "k=v"); return new Response(r.body, { status: 200, headers: h }); };
  const miss = await handleReference(new Request(URL_META), { ...ENTITLED, cache: memCache(), fetchImpl: withCookie.fetchImpl });
  assert.equal(miss.headers.get("x-ref-edge"), "miss");
  assert.equal(miss.headers.get("cache-control"), "private, max-age=300");
  await b.settle();
});

test("⛔ stale + ENTITLEMENT: a stale PAID copy is never served to anonymous, unentitled, comped or another class, and they start no refresh", async () => {
  for (const u of [URL_DEL, URL_ETF]) {
    const c = clock();
    const cache = memCache();
    const b = bg();
    const paidBody = '{"paid":"copy"}';
    const o = liveOrigin({ cc: "private, max-age=300, stale-while-revalidate=600", body: paidBody });
    await handleReference(new Request(u), { ...PAID, cache, fetchImpl: o.fetchImpl, now: c.now, waitUntil: b.waitUntil });
    await b.settle();
    c.advance(301);                                                              // the paid copy is now STALE
    const refused = liveOrigin({ status: 402, cc: "no-store", body: '{"detail":"requires a paid plan"}' });
    for (const who of [NOT_ENTITLED, NO_CLASS, ENTITLED,
                       { classify: async () => ({ entitled: true, gate: "comped" }), strip: () => {} },
                       { classify: async () => ({ entitled: false, gate: GATE_PAID }), strip: () => {} },
                       { classify: async () => { throw new Error("verify failed"); }, strip: () => {} }]) {
      const r = await handleReference(new Request(u), { ...who, cache, fetchImpl: refused.fetchImpl, now: c.now, waitUntil: b.waitUntil });
      assert.equal(r.status, 402, u);
      assert.equal(r.headers.get("x-ref-edge"), "origin", u);
      assert.notEqual(await r.text(), paidBody, u);
    }
    await b.settle();
    assert.equal(o.calls, 1, "no refresh was started by a caller who may not read the copy");
    assert.equal(refused.calls, 6, u);
    // the paid class itself still meets it
    const ok = await handleReference(new Request(u), { ...PAID, cache, fetchImpl: o.fetchImpl, now: c.now, waitUntil: b.waitUntil });
    assert.equal(ok.headers.get("x-ref-edge"), "stale", u);
    assert.equal(await ok.text(), paidBody, u);
    await b.settle();
  }
});

test("⛔ stale + ENTITLEMENT: an ungated stale copy is never served to an unentitled caller", async () => {
  const c = clock();
  const cache = memCache();
  const b = bg();
  const o = liveOrigin();
  await handleReference(new Request(URL_META), { ...ENTITLED, cache, fetchImpl: o.fetchImpl, now: c.now, waitUntil: b.waitUntil });
  await b.settle();
  c.advance(301);
  const anon = liveOrigin({ status: 401, cc: "no-store", body: '{"detail":"Not authenticated"}' });
  const r = await handleReference(new Request(URL_META), { ...NOT_ENTITLED, cache, fetchImpl: anon.fetchImpl, now: c.now, waitUntil: b.waitUntil });
  assert.equal(r.status, 401);
  assert.equal(r.headers.get("x-ref-edge"), "origin");
  await b.settle();
  assert.equal(o.calls, 1);
});

test("stale: a refresh the origin will not let us keep leaves the stale copy to its window, and the next stale read may try again", async () => {
  const c = clock();
  const cache = memCache();
  const b = bg();
  const o = liveOrigin();
  const opts = { ...ENTITLED, cache, fetchImpl: o.fetchImpl, now: c.now, waitUntil: b.waitUntil };
  await handleReference(new Request(URL_META), opts);
  await b.settle();
  c.advance(301);
  o.status = 503;
  assert.equal((await handleReference(new Request(URL_META), opts)).headers.get("x-ref-edge"), "stale");
  await b.settle();
  assert.equal(o.calls, 2);
  o.status = 200;
  o.body = '{"v":3}';
  assert.equal((await handleReference(new Request(URL_META), opts)).headers.get("x-ref-edge"), "stale");
  await b.settle();
  assert.equal(o.calls, 3, "the failed refresh released its key");
  assert.equal(await (await handleReference(new Request(URL_META), opts)).text(), '{"v":3}');
});

// ── review of #4850 (2026-12-11): encoded symbols, the passthrough, a bounded refresh ──────────────────────────────
const { symbolOf, REFRESH_TIMEOUT_MS } = await import("./reference.js");

test("M1: an encoded symbol is a reference read, decoded; a segment that is not one symbol still is not", () => {
  const meta = referenceRouteOf("/api/ticker-meta/NVDA");
  for (const [p, sym] of [["/api/ticker-meta/NASDAQ%3ABGIN", "NASDAQ:BGIN"], ["/api/ticker-meta/%5EVIX", "^VIX"],
                          ["/api/ticker-meta/ES%3DF", "ES=F"], ["/api/ticker-meta/%5evix", "^vix"],
                          ["/api/ticker-meta/NASDAQ:BGIN", "NASDAQ:BGIN"], ["/api/ticker-meta/BRK.B", "BRK.B"]]) {
    assert.equal(referenceRouteOf(p), meta, p);
    assert.equal(symbolOf(p, meta), sym, p);
  }
  for (const p of ["/api/ticker-meta/A%2FB", "/api/ticker-meta/%E0%A4%A", "/api/ticker-meta/" + "A".repeat(25),
                   "/api/ticker-meta/%62atch", "/api/delisted/%6Cist"]) assert.equal(referenceRouteOf(p), null, p);
});

test("M1: ONE key per symbol however it was encoded (ungated and gated)", async () => {
  const b = bg();
  for (const [enc, raw, gated] of [["/api/ticker-meta/%5EVIX", "/api/ticker-meta/^VIX", false],
                                   ["/api/ticker-meta/NASDAQ%3ABGIN", "/api/ticker-meta/NASDAQ:BGIN", false],
                                   ["/api/delisted/%5EVIX", "/api/delisted/%5evix".replace("%5evix", "^VIX"), true]]) {
    const cache = memCache();
    const o = liveOrigin({ cc: "private, max-age=300" });
    const who = gated ? PAID : ENTITLED;
    const r1 = await handleReference(new Request(`https://uctintelligence.com${enc}`), { ...who, cache, fetchImpl: o.fetchImpl, waitUntil: b.waitUntil });
    assert.equal(r1.headers.get("x-ref-edge"), "miss-stored", enc);
    await b.settle();
    const r2 = await handleReference(new Request(`https://uctintelligence.com${raw}`), { ...who, cache, fetchImpl: o.fetchImpl, waitUntil: b.waitUntil });
    assert.equal(r2.headers.get("x-ref-edge"), "hit", raw);
    assert.equal(cache.m.size, 1, enc);
    const key = [...cache.m.keys()][0];
    assert.ok(key.endsWith(enc), key);                                         // the canonical spelling is the chart's
    assert.equal(key.includes("/__ref-gate/paid/"), gated, key);
    assert.equal(o.calls, 1, enc);
  }
});

test("L3: a refresh whose fetch THROWS releases its key: the copy is still served stale and the next stale read refreshes", async () => {
  const c = clock();
  const cache = memCache();
  const b = bg();
  let mode = "ok";
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    if (mode === "throw") throw new TypeError("network connection lost");
    return new Response('{"v":1}', { status: 200, headers: { "content-type": "application/json",
                                                              "cache-control": "private, max-age=300, stale-while-revalidate=300" } });
  };
  const opts = { ...ENTITLED, cache, fetchImpl, now: c.now, waitUntil: b.waitUntil };
  await handleReference(new Request(URL_META), opts);
  await b.settle();
  c.advance(301);
  mode = "throw";
  assert.equal((await handleReference(new Request(URL_META), opts)).headers.get("x-ref-edge"), "stale");
  await b.settle();                                                       // never rejects: the failure is the refresh's
  assert.equal((await handleReference(new Request(URL_META), opts)).headers.get("x-ref-edge"), "stale");
  await b.settle();
  assert.equal(calls, 3, "the thrown refresh released its key, so the next stale read tried again");
});

test("L3: a refresh that never answers is aborted at its timeout and releases its key", { timeout: 3000 }, async () => {
  assert.equal(REFRESH_TIMEOUT_MS, 10_000);
  const c = clock();
  const cache = memCache();
  const b = bg();
  let hang = false;
  let aborted = 0;
  let calls = 0;
  const fetchImpl = (req) => {
    calls += 1;
    if (!hang) return Promise.resolve(new Response('{"v":1}', { status: 200, headers: {
      "content-type": "application/json", "cache-control": "private, max-age=300, stale-while-revalidate=300" } }));
    req.signal?.addEventListener("abort", () => { aborted += 1; });
    return new Promise(() => {});                                         // a socket that never answers
  };
  const opts = { ...ENTITLED, cache, fetchImpl, now: c.now, waitUntil: b.waitUntil, refreshTimeoutMs: 20 };
  await handleReference(new Request(URL_META), opts);
  await b.settle();
  c.advance(301);
  hang = true;
  assert.equal((await handleReference(new Request(URL_META), opts)).headers.get("x-ref-edge"), "stale");
  await b.settle();                                                       // settles at the 20 ms timeout
  assert.equal(aborted, 1, "the hung fetch was aborted");
  assert.equal((await handleReference(new Request(URL_META), opts)).headers.get("x-ref-edge"), "stale");
  assert.equal(calls, 3, "the key was released: the next stale read refreshed again");
  await b.settle();
});

test("⛔ M1 through the routed Worker: encoded symbols are cached for the entitled only; gated ones for the paid class only; the passthrough never carries the directive",
     { skip: worker ? false : `worker.js does not load under plain node here (${workerWhy})` }, async () => {
  const member = await mint();
  const paid = await mint({ g: "paid" });
  const service = await mint({ ent: "service" });
  const realFetch = globalThis.fetch;
  const realCaches = globalThis.caches;
  let originCalls = 0;
  globalThis.caches = { default: memCache() };
  globalThis.fetch = async (input, init) => {
    originCalls += 1;
    const req = input instanceof Request ? input : new Request(input, init);
    const signedIn = (req.headers.get("cookie") || "").includes("uct_session");
    return signedIn
      ? new Response('{"paid":true}', { status: 200, headers: { "content-type": "application/json",
                                                                "cache-control": "private, max-age=300, stale-while-revalidate=300" } })
      : new Response('{"detail":"Not authenticated"}', { status: 401, headers: { "cache-control": "no-store" } });
  };
  const jobs = [];
  try {
    const env = { CHART_EDGE_SECRET: SECRET };
    const ctx = { waitUntil: (p) => jobs.push(p) };
    const get = (path, headers) => worker.fetch(new Request(`https://uctintelligence.com${path}`, { headers }), env, ctx);
    for (const p of ["/api/ticker-meta/NASDAQ%3ABGIN", "/api/ticker-meta/%5EVIX"]) {
      const fill = await get(p, { cookie: `uct_session=s; uct_chart_edge=${member}` });
      assert.equal(fill.headers.get("x-ref-edge"), "miss-stored", p);
      assert.equal(fill.headers.get("cache-control"), "private, max-age=300", p);      // never the directive
      await Promise.all(jobs.splice(0));
      assert.equal((await get(p, { cookie: `uct_chart_edge=${member}` })).headers.get("x-ref-edge"), "hit", p);
      const anon = await get(p, {});
      assert.equal(anon.headers.get("x-ref-edge"), "origin", p);
      assert.equal(anon.status, 401, p);
    }
    const del = "/api/delisted/%5EVIX";
    assert.equal((await get(del, { cookie: `uct_session=s; uct_chart_edge=${paid}` })).headers.get("x-ref-edge"), "miss-stored");
    await Promise.all(jobs.splice(0));
    assert.equal((await get(del, { cookie: `uct_chart_edge=${paid}` })).headers.get("x-ref-edge"), "hit");
    for (const h of [{ cookie: `uct_chart_edge=${member}` }, { "x-chart-edge-token": service }, {}]) {
      const r = await get(del, h);
      assert.equal(r.headers.get("x-ref-edge"), "origin", JSON.stringify(Object.keys(h)));
      assert.notEqual(await r.text(), '{"paid":true}');
    }
    // not a reference read, but under a reference prefix: untouched, less the edge-only directive
    for (const p of ["/api/ticker-meta/" + "A".repeat(30), "/api/ticker-meta/batch", "/api/delisted/list"]) {
      const r = await get(p, { cookie: "uct_session=s" });
      assert.equal(r.headers.get("x-ref-edge"), null, p);
      assert.equal(r.headers.get("cache-control"), "private, max-age=300", p);
    }
    assert.ok(originCalls > 0);
  } finally {
    globalThis.fetch = realFetch;
    globalThis.caches = realCaches;
  }
});
