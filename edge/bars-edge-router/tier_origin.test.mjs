/**
 * S1 (2026-11-29): the Worker tells bars-api a request is ITS (header `x-tier-origin-auth`, the Worker secret
 * `TIER_ORIGIN_SECRET`), on EVERY tier fetch, and on no other: never the web hedge, never a browser answer.
 * The tier counts (shadow) and may later refuse (enforce) reads without it: api/services/tier_origin_gate.py.
 * Run: node --test   (from edge/bars-edge-router/)
 */
import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";

import { routeToTier, TIER_BREAKER } from "./worker.js";
import worker from "./worker.js";
import { serveTail, tierAuthHeaders, TIER_ORIGIN_HEADER, BARS_TIER_ORIGIN } from "./tail.js";

beforeEach(() => TIER_BREAKER.reset());

const SECRET = "tier-origin-test-secret";
const TIER = BARS_TIER_ORIGIN + "/api/bars/AAPL?tf=D";
const WEB = "https://web.example/api/bars/AAPL?tf=D";

test("tierAuthHeaders: the secret when configured, nothing when not (an empty or blank secret is not sent)", () => {
  assert.deepEqual(tierAuthHeaders({ TIER_ORIGIN_SECRET: SECRET }), { [TIER_ORIGIN_HEADER]: SECRET });
  assert.deepEqual(tierAuthHeaders({}), {});
  assert.deepEqual(tierAuthHeaders({ TIER_ORIGIN_SECRET: "   " }), {});
  assert.deepEqual(tierAuthHeaders(undefined), {});
});

test("⭐ the routed path: the TIER request carries it, the WEB hedge never does", async () => {
  const seen = [];
  const fetchImpl = async (u, o) => {
    seen.push({ u, h: new Headers(o.headers || {}) });
    if (u === TIER) return new Promise((res) => setTimeout(() => res(new Response("{}", { status: 200 })), 30));
    return new Response("{}", { status: 200 });
  };
  await routeToTier(fetchImpl, TIER, WEB, { method: "GET", headers: new Headers({ accept: "x" }) },
                    { hedgeMs: 1, tierHeaders: tierAuthHeaders({ TIER_ORIGIN_SECRET: SECRET }) });
  const tier = seen.find((s) => s.u === TIER);
  const web = seen.find((s) => s.u === WEB);
  assert.equal(tier.h.get(TIER_ORIGIN_HEADER), SECRET);
  assert.ok(web, "the hedge ran");
  assert.equal(web.h.get(TIER_ORIGIN_HEADER), null, "the web hedge must never carry the tier secret");
  assert.equal(web.h.get("accept"), "x");
});

test("the breaker path (straight to web) never carries it", async () => {
  const seen = [];
  TIER_BREAKER.open("web-fallback");
  await routeToTier(async (u, o) => { seen.push({ u, h: new Headers(o.headers || {}) }); return new Response("{}"); },
                    TIER, WEB, { method: "GET", headers: new Headers() },
                    { tierHeaders: tierAuthHeaders({ TIER_ORIGIN_SECRET: SECRET }) });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].u, WEB);
  assert.equal(seen[0].h.get(TIER_ORIGIN_HEADER), null);
});

test("⭐ the shared-tail entrypoint's tier read carries it", async () => {
  let h = null;
  await serveTail(new Request("https://bars-tail.internal/api/bars/AAPL?tf=D"), { TIER_ORIGIN_SECRET: SECRET }, {
    fetchImpl: async (_u, o) => { h = new Headers(o.headers); return new Response('{"bars":[{"t":"2026-11-27"}]}', { status: 200, headers: { "content-type": "application/json" } }); },
  });
  assert.equal(h.get(TIER_ORIGIN_HEADER), SECRET);
});

test("⛔ the routed Worker end to end: the tier gets it, the member's answer never shows it", async () => {
  const realFetch = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (u, o) => {
    seen.push({ u: String(u), h: new Headers((o && o.headers) || {}) });
    return new Response('{"bars":[]}', { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const res = await worker.fetch(new Request("https://uctintelligence.com/api/bars/AAPL?tf=D"),
                                   { TIER_ORIGIN_SECRET: SECRET }, { waitUntil() {} });
    const tier = seen.find((s) => s.u.startsWith(BARS_TIER_ORIGIN));
    assert.ok(tier, "the tier was asked");
    assert.equal(tier.h.get(TIER_ORIGIN_HEADER), SECRET);
    for (const [k, v] of res.headers) assert.ok(!String(v).includes(SECRET), k);
    assert.ok(!(await res.text()).includes(SECRET));
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("a client cannot forward its own copy of the header to the tier", async () => {
  const realFetch = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (u, o) => { seen.push(new Headers((o && o.headers) || {})); return new Response('{"bars":[]}'); };
  try {
    await worker.fetch(new Request("https://uctintelligence.com/api/bars/AAPL?tf=D", { headers: { [TIER_ORIGIN_HEADER]: "forged" } }),
                       {}, { waitUntil() {} });
    for (const h of seen) assert.notEqual(h.get(TIER_ORIGIN_HEADER), "forged");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("⭐ #3161's split reads (closed + tail halves, entryRead -> serveTail) carry the header on EVERY tier fetch", async () => {
  const { cachedEntry } = await import("./__fixtures__/workers_cache.mjs");
  const { TAIL_ENTRY } = await import("./tail.js");
  const seen = [];
  const env = { TIER_ORIGIN_SECRET: SECRET, TAIL_SPLIT: "1", CHART_EDGE_SECRET: "s" };
  const impl = async (u, o) => {
    seen.push({ u: String(u), h: new Headers(o.headers || {}) });
    const t = 1795782600;
    return new Response(JSON.stringify({ tf: "5", bars: [{ t, o: 1, h: 1, l: 1, c: 1, v: 1 }, { t: t + 300, o: 1, h: 1, l: 1, c: 1, v: 1 }],
      contract: 1, grid: "eth-clock", session: "rth", cache_key: "k", history_rev: 1, adj_basis: "s0",
      complete_through: t + 300, complete_t: t }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const tail = cachedEntry((req) => serveTail(req, env, { fetchImpl: impl }));
  const { readTail } = await import("./tail.js");
  const m = new Map();
  const cache = { async match(k) { const v = m.get(String(k)); return v ? new Response(v) : undefined; },
                  async put(k, r) { m.set(String(k), await r.text()); } };
  const ctx = { waitUntil() {}, exports: { [TAIL_ENTRY]: tail } };
  for (let i = 0; i < 2; i++) {
    await readTail(new URL("https://uctintelligence.com/api/bars/SYNT?tf=5&bars=2&session=rth"),
                   { env, ctx, entitled: true, cache });
  }
  assert.ok(seen.length >= 1);
  assert.ok(seen.some((s) => new URL(s.u).searchParams.has("split")), "a split read happened");
  for (const s of seen) assert.equal(s.h.get(TIER_ORIGIN_HEADER), SECRET, s.u);
});
