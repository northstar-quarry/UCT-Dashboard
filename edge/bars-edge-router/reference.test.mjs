/**
 * The per-symbol reference reads at the edge (reference.js): a shared cache for ENTITLED reads of answers the
 * origin marked keepable, and nothing else. Run: node --test   (from edge/bars-edge-router/)
 */
import test from "node:test";
import assert from "node:assert/strict";

import { handleReference, referenceRouteOf, originMaxAge, REFERENCE_ROUTES } from "./reference.js";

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

test("routes: the four reads, one symbol segment; never the batch, status or rebuild routes", () => {
  for (const p of ["/api/ticker-meta/NVDA", "/api/ticker-ipo/BRK.B", "/api/chart/markers/SPY",
                   "/api/research/snapshot/AAPL"]) assert.ok(referenceRouteOf(p), p);
  // ⛔ the ETF family is not an edge route (review of #3549 N1: its origin gate refuses `comped`, the edge admits it)
  for (const p of ["/api/single-stock-etfs/TSLA", "/api/ticker-meta/batch", "/api/single-stock-etfs/status",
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
