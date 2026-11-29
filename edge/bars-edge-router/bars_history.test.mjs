/**
 * /api/bars-history at the edge (bars_history.js): the zone's cache answers ONLY an entitled request.
 *
 * The defect these rails close (measured on production 2026-11-29): an anonymous GET of a sealed, already-filled
 * deep history answered 200 cf-cache-status HIT, 195,794 bytes, no cookie. The cache never asked the origin's gate.
 * Run: node --test   (from edge/bars-edge-router/)
 */
import test from "node:test";
import assert from "node:assert/strict";

import worker from "./worker.js";
import { handleBarsHistory, isBarsHistoryPath, BARS_HISTORY_PREFIX } from "./bars_history.js";

const SECRET = "test-edge-secret";
const PATH = "/api/bars-history/MSFT?tf=D&bars=12500&d=2026-11-27";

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

/** Run the routed Worker; record every subrequest (url, init, headers). */
async function run(path, { headers = {}, host = "https://uctintelligence.com", method = "GET" } = {}) {
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const req = input instanceof Request ? input : new Request(input, init);
    calls.push({ url: req.url, init: init || {}, headers: req.headers });
    return new Response('{"bars":[{"time":1}]}', {
      status: 200, headers: { "content-type": "application/json", "cache-control": "public, max-age=31536000, immutable" },
    });
  };
  try {
    const res = await worker.fetch(new Request(host + path, { method, headers }), { CHART_EDGE_SECRET: SECRET });
    return { calls, res };
  } finally {
    globalThis.fetch = realFetch;
  }
}

const bypassed = (c) => c.init && c.init.cache === "no-store";

test("⛔⛔ AN ANONYMOUS READ NEVER REACHES THE CACHE: the origin's gate answers it (the 2026-11-29 leak)", async () => {
  const { calls, res } = await run(PATH);
  assert.equal(calls.length, 1);
  assert.ok(bypassed(calls[0]), "an anonymous bars-history read must be sent with cache: no-store");
  assert.equal(calls[0].url, "https://uctintelligence.com" + PATH, "same URL, same zone origin");
  assert.equal(res.headers.get("x-bars-edge"), "history-origin");
});

test("⭐ A VALID MEMBER COOKIE IS ANSWERED THROUGH THE ZONE'S CACHE, same URL (the member hit rate is kept)", async () => {
  const tok = await mint();
  const { calls, res } = await run(PATH, { headers: { cookie: `uct_session=abc; uct_chart_edge=${tok}` } });
  assert.equal(calls.length, 1);
  assert.ok(!bypassed(calls[0]), "an entitled read must be allowed to use the cache");
  assert.equal(calls[0].url, "https://uctintelligence.com" + PATH);
  assert.equal(res.headers.get("x-bars-edge"), "history-cache");
  // the session still reaches the origin (a miss is checked there); the edge cookie never does
  assert.equal(calls[0].headers.get("cookie"), "uct_session=abc");
});

test("⭐ A VALID RENDER/SERVICE HEADER IS ENTITLED, and the header dies at the edge", async () => {
  const tok = await mint({ ent: "service" });
  const { calls } = await run(PATH, { headers: { "x-chart-edge-token": tok } });
  assert.ok(!bypassed(calls[0]));
  assert.equal(calls[0].headers.get("x-chart-edge-token"), null);
});

test("⛔ AN EXPIRED, FORGED OR WRONG-KIND CREDENTIAL IS NOT ENTITLED (the origin decides, uncached)", async () => {
  const expired = await mint({ exp: Math.floor(Date.now() / 1000) - 5 });
  const memberAsService = await mint();               // a member token in the service header is INVALID
  const serviceAsMember = await mint({ ent: "service" });
  for (const headers of [
    { cookie: `uct_chart_edge=${expired}` },
    { cookie: "uct_chart_edge=v1.Zm9v.YmFy" },
    { "x-chart-edge-token": memberAsService },
    { cookie: `uct_chart_edge=${serviceAsMember}` },
  ]) {
    const { calls } = await run(PATH, { headers });
    assert.ok(bypassed(calls[0]), JSON.stringify(Object.keys(headers)));
  }
});

test("⛔⛔ A CLAIMED SERVICE BEARER THE EDGE CANNOT VERIFY NEVER GETS THE CACHED COPY", async () => {
  // `Authorization: Bearer <PUSH_SECRET>` is checked by the ORIGIN; the edge cannot. Handing it the cache would
  // make any string in that header a key to every filled history.
  const { calls } = await run(PATH, { headers: { authorization: "Bearer anything" } });
  assert.ok(bypassed(calls[0]));
  assert.equal(calls[0].headers.get("authorization"), "Bearer anything", "the origin still sees it and checks it");
});

test("⛔ A MEMBER WHOSE EDGE COOKIE LAPSED IS STILL SERVED (by the origin, from the session), never refused here", async () => {
  const { calls, res } = await run(PATH, { headers: { cookie: "uct_session=abc" } });
  assert.ok(bypassed(calls[0]));
  assert.equal(calls[0].headers.get("cookie"), "uct_session=abc");
  assert.equal(res.status, 200, "the origin's answer is passed through");
});

test("⛔ NOT A READ: never answered from the cache, whatever the credential", async () => {
  const tok = await mint();
  const { calls } = await run(PATH, { method: "POST", headers: { cookie: `uct_chart_edge=${tok}` } });
  assert.ok(bypassed(calls[0]));
});

test("⛔ ANOTHER HOSTNAME (workers.dev) IS NOT THE ZONE: 404, nothing fetched", async () => {
  const tok = await mint();
  const { calls, res } = await run(PATH, { host: "https://bars-edge-router.example.workers.dev",
                                           headers: { cookie: `uct_chart_edge=${tok}` } });
  assert.equal(calls.length, 0);
  assert.equal(res.status, 404);
});

test("⛔ BARS-HISTORY NEVER GOES TO THE TIER OR A HARD-CODED ORIGIN ANY MORE (the latent regex branch)", async () => {
  for (const sym of ["KO", "VXN", "UCTA50", "US%3AA50"]) {
    const { calls } = await run(`/api/bars-history/${sym}?tf=D`);
    assert.equal(calls.length, 1);
    assert.ok(calls[0].url.startsWith("https://uctintelligence.com/api/bars-history/"), calls[0].url);
  }
});

test("a classifier that throws is NOT entitled (fails closed toward the origin, never toward the cache)", async () => {
  const seen = [];
  await handleBarsHistory(new Request("https://uctintelligence.com" + PATH), {
    classify: async () => { throw new Error("boom"); }, strip: () => {},
    fetchImpl: async (r, init) => { seen.push(init); return new Response("{}"); },
  });
  assert.equal(seen[0] && seen[0].cache, "no-store");
});

test("the path test is exact: the prefix with a trailing slash, a symbol after it", () => {
  assert.equal(BARS_HISTORY_PREFIX, "/api/bars-history/");
  assert.ok(isBarsHistoryPath("/api/bars-history/AAPL"));
  for (const p of ["/api/bars-history/", "/api/bars-history", "/api/bars-historyX/AAPL", "/api/bars/AAPL", "/api/hist/v1/index/s-A.json"]) {
    assert.ok(!isBarsHistoryPath(p), p);
  }
});
