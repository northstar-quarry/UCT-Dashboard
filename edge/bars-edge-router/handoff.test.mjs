// A HANDOFF IS AN ANSWER, NOT A FAILURE (2026-12-06). bars-api answers a currency pair with 501 "served_by_web"; read
// as a tier failure it opened the breaker and every stock read in the isolate went to web for BARS_BREAKER_MS
// (measured on production: MSFT/NVDA/AMD `tier`, one IQUSD read, then MSFT/NVDA `web-breaker`).
import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import worker, { routeToTier, TIER_BREAKER, makeTierBreaker, HANDED_TO_WEB, HANDOFF_EDGE, makeHandoffMemory,
                 HANDOFF_REMEMBER_MS, HANDOFF_REMEMBER_MAX, isPairShaped } from "./worker.js";
import { serveTail, readTail, TAIL_ENTRY, TIER_HANDOFF, TIER_FAILED, TIER_HANDOFF_STATUS, isTierHandoff } from "./tail.js";
import { cachedEntry } from "./__fixtures__/workers_cache.mjs";

const BARS = "https://bars-api-production-1052.up.railway.app";
const WEB = "https://web-production-05cb6.up.railway.app";
const GET = { method: "GET", headers: new Headers() };
const json = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const handoff501 = () => json(501, { ticker: "BTCUSD", bars: [], error: "served_by_web" });

beforeEach(() => { TIER_BREAKER.reset(); HANDED_TO_WEB.reset(); });

/** tier answers `tierAnswer()`, web answers 200 {who:"web"}; calls recorded by origin */
function origins(tierAnswer) {
  const calls = [];
  const fn = async (url) => {
    const u = String(url.url || url);
    const who = u.startsWith(BARS) ? "tier" : "web";
    calls.push(who + " " + new URL(u).pathname);
    return who === "tier" ? tierAnswer(u) : json(200, { who: "web" });
  };
  return { fn, calls };
}

test("the status is the one bars-api sends for a pair (read from api/bars_api_main.py, not restated)", () => {
  const py = readFileSync(new URL("../../api/bars_api_main.py", import.meta.url), "utf8");
  const m = /^PAIR_HANDOFF_STATUS\s*=\s*(\d+)\s*$/m.exec(py);
  assert.ok(m, "PAIR_HANDOFF_STATUS not found in api/bars_api_main.py");
  assert.equal(TIER_HANDOFF_STATUS, Number(m[1]));
  assert.equal(isTierHandoff(handoff501()), true);
  assert.equal(isTierHandoff(json(500, {})), false);
  assert.equal(isTierHandoff(json(200, {})), false);
});

test("a handoff asks web for that read and leaves the breaker CLOSED", async () => {
  const breaker = makeTierBreaker();
  const f = origins(handoff501);
  const res = await routeToTier(f.fn, BARS + "/api/bars/BTCUSD?tf=5", WEB + "/api/bars/BTCUSD?tf=5", GET, { hedgeMs: 500, breaker });
  assert.equal(res.headers.get("X-Bars-Edge"), HANDOFF_EDGE);
  assert.equal((await res.json()).who, "web");
  assert.equal(breaker.isOpen(), false, "a pair's handoff opened the breaker: every stock read now leaves the tier");
  assert.equal(breaker.opens, 0);
});

test("control: a real tier failure still opens the breaker", async () => {
  const breaker = makeTierBreaker();
  const f = origins(() => json(500, { error: "boom" }));
  const res = await routeToTier(f.fn, BARS + "/api/bars/KO?tf=5", WEB + "/api/bars/KO?tf=5", GET, { hedgeMs: 500, breaker });
  assert.equal(res.headers.get("X-Bars-Edge"), "web-fallback");
  assert.equal(breaker.isOpen(), true);
});

async function through(path, fn, { ctx } = {}) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = fn;
  try { return await worker.fetch(new Request("https://uctintelligence.com" + path), { CHART_EDGE_SECRET: "s" }, ctx); }
  finally { globalThis.fetch = realFetch; }
}

test("a symbol shaped like a pair is asked of web at once: the tier is never asked first", async () => {
  const f = origins(handoff501);
  for (const path of ["/api/bars/BTCUSD?tf=5&bars=100", "/api/bars/1INCHUSD?tf=1"]) {
    const res = await through(path, f.fn);
    assert.equal(res.headers.get("X-Bars-Edge"), HANDOFF_EDGE);
    assert.equal((await res.json()).who, "web");
  }
  assert.deepEqual(f.calls, ["web /api/bars/BTCUSD", "web /api/bars/1INCHUSD"]);
  assert.equal(TIER_BREAKER.isOpen(), false);
});

test("no stock ticker reads as a pair, and the shape is the client's own rule", () => {
  for (const t of ["USD", "BUSD", "WUSD", "MSFT", "BRK.B", "BTC", "BTCUSDT", "X:BTCUSD", "BTC-USD"]) assert.equal(isPairShaped(t), false, t);
  for (const t of ["BTCUSD", "1INCHUSD", "PEPEUSD", "OPUSD", "ZKUSD"]) assert.equal(isPairShaped(t), true, t);
  // The page's rule lives with the chart engine since 2026-12-27; lib/pairShape.js and lib/cryptoPairs.js hand it on.
  const js = readFileSync(new URL("../../app/src/components/chart/engine/coinSymbol.js", import.meta.url), "utf8");
  assert.match(js, /export const PAIR_SHAPE = \/\^\[A-Z0-9\]\{1,20\}USD\$\//);
  assert.match(js, /export const isPairShaped = \(s\) => typeof s === 'string' && s\.length > 4 && PAIR_SHAPE\.test\(s\)/);
});

test("through the Worker: a symbol the tier hands over, then a stock read still answers from the tier", async () => {
  const f = origins((u) => (u.includes("/WBTCX") ? handoff501() : json(200, { who: "tier" })));
  const pair = await through("/api/bars/WBTCX?tf=5&bars=100", f.fn);
  assert.equal(pair.headers.get("X-Bars-Edge"), HANDOFF_EDGE);
  assert.equal((await pair.json()).who, "web");
  assert.equal(TIER_BREAKER.isOpen(), false);
  const stock = await through("/api/bars/MSFT?tf=5&bars=100", f.fn);
  assert.equal(stock.headers.get("X-Bars-Edge"), "tier");
  assert.deepEqual(f.calls, ["tier /api/bars/WBTCX", "web /api/bars/WBTCX", "tier /api/bars/MSFT"]);
});

test("a remembered symbol is asked of web directly: the tier's hop is paid once", async () => {
  const f = origins((u) => (u.includes("/WBTCX") ? handoff501() : json(200, { who: "tier" })));
  await through("/api/bars/WBTCX?tf=5&bars=100", f.fn);
  const again = await through("/api/bars/wbtcx?tf=60&bars=100", f.fn);
  assert.equal(again.headers.get("X-Bars-Edge"), HANDOFF_EDGE);
  assert.deepEqual(f.calls, ["tier /api/bars/WBTCX", "web /api/bars/WBTCX", "web /api/bars/wbtcx"]);
});

test("the memory expires and is bounded", () => {
  let t = 1000;
  const m = makeHandoffMemory(() => t);
  m.add("BTCUSD");
  assert.equal(m.has("BTCUSD"), true);
  assert.equal(m.has("MSFT"), false);
  t += HANDOFF_REMEMBER_MS;
  assert.equal(m.has("BTCUSD"), false, "a symbol is asked of the tier again after the window");
  for (let i = 0; i <= HANDOFF_REMEMBER_MAX; i++) m.add("P" + i);
  assert.equal(m.has("P0"), false, "the oldest entry leaves when the memory is full");
  assert.equal(m.has("P" + HANDOFF_REMEMBER_MAX), true);
});

test("the shared copy: a handoff is TIER_HANDOFF (never TIER_FAILED, never kept, never handed to a member)", async () => {
  const tierImpl = async () => handoff501();
  const direct = await serveTail(new Request("https://bars-tail.internal/api/bars/BTCUSD?tf=D&bars=2000"), {}, { fetchImpl: tierImpl });
  assert.equal(direct.headers.get("x-tail-handoff"), "1");
  assert.equal(direct.headers.get("x-tail-tier-failed"), null);
  assert.equal(direct.headers.get("cache-control"), "no-store");
  const now = () => Date.now();
  const env = { CHART_EDGE_SECRET: "s" };
  const entry = cachedEntry((req) => serveTail(req, env, { fetchImpl: tierImpl, now }), { now });
  const ctx = { waitUntil() {}, exports: { [TAIL_ENTRY]: entry } };
  const url = new URL("https://uctintelligence.com/api/bars/BTCUSD?tf=D&bars=2000");
  assert.equal(await readTail(url, { env, ctx, entitled: true }), TIER_HANDOFF);
  // control: a real failure is still a failure
  const failing = cachedEntry((req) => serveTail(req, env, { fetchImpl: async () => json(500, {}), now }), { now });
  assert.equal(await readTail(url, { env, ctx: { waitUntil() {}, exports: { [TAIL_ENTRY]: failing } }, entitled: true }), TIER_FAILED);
});
