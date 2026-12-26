// A coin's chart while web restarts (coins.js, 2026-12-25): web first, bars-api only when web fails or hangs, and only for
// a member this Worker verified.
import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import worker, { HANDED_TO_WEB, HANDOFF_EDGE, TIER_BREAKER } from "./worker.js";
import { coinRead, standinUrl, resetCoinState, COIN_STANDIN_EDGE, COIN_HEDGE_MS, COIN_DOWN_HEDGE_MS, COIN_LIVE_HEDGE_MS } from "./coins.js";
import { BARS_TIER_ORIGIN, TIER_ORIGIN_HEADER } from "./tail.js";

const ENV = { TIER_ORIGIN_SECRET: "edge-secret" };
const U = (p) => new URL("https://uctintelligence.com" + p);
const json = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const hang = (signal) => new Promise((_r, rej) => signal.addEventListener("abort", () => rej(new Error("aborted"))));

beforeEach(() => { resetCoinState(); HANDED_TO_WEB.reset(); TIER_BREAKER.reset(); });

function rig({ web, tier = () => json(200, { who: "tier" }), ...rest }) {
  const asked = [];
  return { asked, opts: { env: ENV, entitled: true, askWeb: web,
    fetchImpl: async (u, o) => { asked.push({ u, o }); return tier(o); }, ...rest } };
}

test("web answers: bars-api is never asked", async () => {
  const r = rig({ web: async () => json(200, { who: "web" }) });
  assert.equal((await (await coinRead(U("/api/bars/BTCUSD?tf=5"), r.opts)).json()).who, "web");
  assert.equal(r.asked.length, 0);
});

for (const [why, web] of [["a 502 page", async () => new Response("<!DOCTYPE html>", { status: 502 })],
                          ["no connection", async () => { throw new TypeError("network"); }]]) {
  test("web fails (" + why + "): bars-api answers at once, on its private path, with the secret", async () => {
    const r = rig({ web });
    const t0 = Date.now();
    const got = await coinRead(U("/api/bars/BTCUSD?tf=5&bars=300&_cb=1"), r.opts);
    assert.ok(Date.now() - t0 < 1000, "a failure waited for the hedge");
    assert.equal(got.headers.get("X-Bars-Edge"), COIN_STANDIN_EDGE);
    assert.equal(got.headers.get("cache-control"), "no-store");
    assert.equal(r.asked[0].u, BARS_TIER_ORIGIN + "/internal/coin/bars/BTCUSD?tf=5&bars=300");
    assert.deepEqual(r.asked[0].o.headers, { [TIER_ORIGIN_HEADER]: "edge-secret" });       // no cookie travels
  });
}

test("web hangs: bars-api is asked after the hedge, and the next read does not wait that long again", async () => {
  const r = rig({ web: hang });
  let t0 = Date.now();
  assert.equal((await (await coinRead(U("/api/bars/BTCUSD?tf=5"), r.opts)).json()).who, "tier");
  assert.ok(Date.now() - t0 >= COIN_HEDGE_MS - 50);
  t0 = Date.now();
  await coinRead(U("/api/bars/ETHUSD?tf=5"), r.opts);
  const took = Date.now() - t0;
  assert.ok(took >= COIN_DOWN_HEDGE_MS - 20 && took < 1000, "the second read took " + took);
  // web is back: it is served, and a slow read waits the full hedge again
  const ok = rig({ web: async () => json(200, { who: "web" }) });
  assert.equal((await (await coinRead(U("/api/bars/ETHUSD?tf=5"), ok.opts)).json()).who, "web");
  t0 = Date.now();
  await coinRead(U("/api/bars/ETHUSD?tf=5"), r.opts);
  assert.ok(Date.now() - t0 >= COIN_HEDGE_MS - 50, "web's answer did not end the down window");
});

for (const [why, over] of [["not entitled", { entitled: false }], ["entitlement unknown", { entitled: undefined }],
                           ["no secret configured", { env: {} }], ["not a GET", { method: "HEAD" }]]) {
  test("bars-api is never asked: " + why, async () => {
    const r = rig({ web: async () => json(502, {}), ...over });
    assert.equal((await coinRead(U("/api/bars/BTCUSD"), r.opts)).status, 502);
    assert.equal(r.asked.length, 0);
  });
}

test("web's refusals and its own 'warming' are answers, not failures", async () => {
  for (const a of [json(401, {}), json(404, {}), json(503, { error: "warming" }, { "Retry-After": "3", "X-Bars-Shed": "warming" })]) {
    const r = rig({ web: async () => a });
    assert.equal((await coinRead(U("/api/bars/BTCUSD"), r.opts)).status, a.status);
    assert.equal(r.asked.length, 0);
  }
});

test("bars-api 'warming' reaches the chart (it asks again); any other failure there hands over web's answer", async () => {
  const warm = rig({ web: async () => json(502, {}),
    tier: () => json(503, { error: "warming" }, { "Retry-After": "3", "X-Bars-Shed": "warming" }) });
  const got = await coinRead(U("/api/bars/BTCUSD"), warm.opts);
  assert.equal(got.status, 503);
  assert.equal(got.headers.get("X-Bars-Shed"), "warming");
  for (const s of [404, 500, 501]) {
    resetCoinState();
    const r = rig({ web: async () => json(502, { who: "web" }), tier: () => json(s, {}) });
    assert.equal((await coinRead(U("/api/bars/BTCUSD"), r.opts)).status, 502);
  }
  const none = rig({ web: async () => { throw new Error("x"); }, tier: () => json(500, {}) });
  assert.equal(await coinRead(U("/api/bars/BTCUSD"), none.opts), null);
});

test("the private address: both chart reads, nothing else, and the server has that route", () => {
  assert.equal(standinUrl(U("/api/bars-history/BTCUSD?tf=60&v=3")), BARS_TIER_ORIGIN + "/internal/coin/bars-history/BTCUSD?tf=60&bars=60000");
  assert.equal(standinUrl(U("/api/bars/BTCUSD/x")), null);
  assert.equal(standinUrl(U("/api/hist/BTCUSD")), null);
  const py = readFileSync(new URL("../../api/bars_api_main.py", import.meta.url), "utf8");
  assert.match(py, /@app\.get\("\/internal\/coin\/\{kind\}\/\{ticker\}"\)/);
});

async function through(path, fn, headers = {}) {
  const real = globalThis.fetch;
  globalThis.fetch = fn;
  try { return await worker.fetch(new Request("https://uctintelligence.com" + path, { headers }), { CHART_EDGE_SECRET: "s", ...ENV }); }
  finally { globalThis.fetch = real; }
}

test("through the Worker: a visitor with no entitlement never reaches bars-api, and web's failure is handed over", async () => {
  const calls = [];
  const res = await through("/api/bars/BTCUSD?tf=5", async (u) => { calls.push(String(u.url || u)); return json(502, {}); });
  assert.equal(res.status, 502);
  assert.equal(calls.filter((u) => u.startsWith(BARS_TIER_ORIGIN)).length, 0);
  const ok = await through("/api/bars/BTCUSD?tf=5", async () => json(200, { who: "web" }));
  assert.equal(ok.headers.get("X-Bars-Edge"), HANDOFF_EDGE);
  const down = await through("/api/bars/BTCUSD?tf=5", async () => { throw new TypeError("network"); });
  assert.equal(down.status, 503);
});

/** A member's edge cookie, signed the way web signs it. */
async function member() {
  const b64u = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const now = Math.floor(Date.now() / 1000);
  const enc = new TextEncoder();
  const body = b64u(enc.encode(JSON.stringify({ ent: "bars", exp: now + 900, iat: now, v: 1 })));
  const key = await crypto.subtle.importKey("raw", enc.encode("s"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return { cookie: "uct_session=abc; uct_chart_edge=v1." + body + "." + b64u(await crypto.subtle.sign("HMAC", key, enc.encode(body))) };
}

for (const [path, priv] of [["/api/bars/BTCUSD?tf=5&bars=9", "/internal/coin/bars/BTCUSD?tf=5&bars=9"],
                            ["/api/bars-history/BTCUSD?tf=5&bars=60000&d=2026-12-24", "/internal/coin/bars-history/BTCUSD?tf=5&bars=60000"]]) {
  const net = (webAnswer) => {
    const calls = [];
    return { calls, fn: async (input, init) => {
      const u = String(input.url || input);
      calls.push({ u, h: new Headers((init && init.headers) || input.headers || {}) });
      return u.startsWith(BARS_TIER_ORIGIN) ? json(200, { who: "tier" }) : webAnswer();
    } };
  };

  test("through the Worker, a member, web down: " + path.split("?")[0], async () => {
    const n = net(() => new Response("bad gateway", { status: 502 }));
    const res = await through(path, n.fn, await member());
    assert.equal((await res.json()).who, "tier");
    assert.equal(res.headers.get("X-Bars-Edge"), COIN_STANDIN_EDGE);
    assert.equal(res.headers.get("cache-control"), "no-store");
    const asked = n.calls.filter((c) => c.u.startsWith(BARS_TIER_ORIGIN));
    assert.deepEqual(asked.map((c) => c.u), [BARS_TIER_ORIGIN + priv]);
    assert.equal(asked[0].h.get("cookie"), null);
    assert.equal(asked[0].h.get(TIER_ORIGIN_HEADER), "edge-secret");
  });

  test("through the Worker, web up, or a visitor with no membership: bars-api is not asked: " + path.split("?")[0], async () => {
    const up = net(() => json(200, { who: "web" }));
    assert.equal((await (await through(path, up.fn, await member())).json()).who, "web");
    const down = net(() => json(502, {}));
    assert.equal((await through(path, down.fn)).status, 502);
    for (const n of [up, down]) assert.equal(n.calls.filter((c) => c.u.startsWith(BARS_TIER_ORIGIN)).length, 0);
  });
}

// ── a coin's prices (2026-12-26) ─────────────────────────────────────────────────────────

test("the private addresses of the price reads, and the server has that route", () => {
  const P = BARS_TIER_ORIGIN + "/internal/coin-live/";
  assert.equal(standinUrl(U("/api/crypto/markets?_=1")), P + "markets");
  assert.equal(standinUrl(U("/api/crypto/quote/BTCUSD")), P + "quote?symbol=BTCUSD");
  assert.equal(standinUrl(U("/api/crypto/pairs?symbol=SOLUSD")), P + "pairs?symbol=SOLUSD");
  assert.equal(standinUrl(U("/api/crypto/rows?tickers=BTCUSD,ETHUSD")), P + "rows?tickers=BTCUSD%2CETHUSD");
  for (const p of ["/api/crypto/pairs", "/api/crypto/rows", "/api/crypto/quote/", "/api/crypto/other", "/api/cryptox/markets"]) {
    assert.equal(standinUrl(U(p)), null, p);
  }
  const py = readFileSync(new URL("../../api/bars_api_main.py", import.meta.url), "utf8");
  assert.match(py, /@app\.get\("\/internal\/coin-live\/\{kind\}"\)/);
});

const PRICE_READS = ["/api/crypto/markets", "/api/crypto/quote/BTCUSD", "/api/crypto/rows?tickers=BTCUSD", "/api/crypto/pairs?symbol=BTCUSD"];
const netOf = (webAnswer) => {
  const calls = [];
  return { calls, fn: async (input, init) => {
    const u = String(input.url || input);
    calls.push({ u, h: new Headers((init && init.headers) || {}), signal: init && init.signal });
    return u.startsWith(BARS_TIER_ORIGIN) ? json(200, { who: "tier" }) : webAnswer(init && init.signal);
  } };
};
const tierCalls = (n) => n.calls.filter((c) => c.u.startsWith(BARS_TIER_ORIGIN));

for (const path of PRICE_READS) {
  test("a member's price read, web down: " + path, async () => {
    const n = netOf(() => new Response("bad gateway", { status: 502 }));
    const res = await through(path, n.fn, await member());
    assert.equal((await res.json()).who, "tier");
    assert.equal(res.headers.get("cache-control"), "no-store");
    const [asked] = tierCalls(n);
    assert.equal(asked.h.get("cookie"), null);
    assert.equal(asked.h.get(TIER_ORIGIN_HEADER), "edge-secret");
  });

  test("web answers a price read, or the visitor is not a member: bars-api is not asked: " + path, async () => {
    const up = netOf(() => json(200, { who: "web" }));
    const res = await through(path, up.fn, { ...(await member()), [TIER_ORIGIN_HEADER]: "forged" });
    assert.equal((await res.json()).who, "web");
    assert.equal(new URL(up.calls[0].u).pathname + new URL(up.calls[0].u).search, path);
    assert.equal(up.calls[0].h.get("cookie"), "uct_session=abc");              // the session travels, the edge cookie does not
    assert.equal(up.calls[0].h.get(TIER_ORIGIN_HEADER), null);
    const down = netOf(() => json(502, { who: "web" }));
    assert.equal((await through(path, down.fn)).status, 502);
    assert.equal(tierCalls(up).length + tierCalls(down).length, 0);
  });
}

test("a price read does not wait as long as a chart for a web that hangs", async () => {
  const n = netOf(hang);
  const t0 = Date.now();
  assert.equal((await (await through("/api/crypto/quote/BTCUSD", n.fn, await member())).json()).who, "tier");
  const took = Date.now() - t0;
  assert.ok(took >= COIN_LIVE_HEDGE_MS - 50 && took < COIN_HEDGE_MS - 300, "it took " + took);
});

test("no web and no stand-in is a shed the page retries, and the whole pair list is web's alone", async () => {
  const gone = async () => { throw new TypeError("network"); };
  assert.equal((await through("/api/crypto/markets", gone, await member())).status, 503);
  const n = netOf(() => json(502, {}));
  assert.equal((await through("/api/crypto/pairs", n.fn, await member())).status, 502);
  assert.equal(tierCalls(n).length, 0);
});

test("a stock's scroll-back is untouched: web's failure is handed over, bars-api is not asked", async () => {
  const calls = [];
  const res = await through("/api/bars-history/MSFT?tf=D", async (i) => { calls.push(String(i.url || i)); return json(502, {}); }, await member());
  assert.equal(res.status, 502);
  assert.equal(calls.filter((u) => u.startsWith(BARS_TIER_ORIGIN)).length, 0);
});
