/**
 * The split through the routed Worker (tail.js `readSplit`, `env.TAIL_SPLIT === "1"`), against a simulated tier that
 * answers `split=1` and `after=` exactly as api/services/bars_tail_split.py does over a moving 5m series.
 *
 * THE RAIL THAT MATTERS: at every instant a member asks, across bar closes, what the member gets IS the tier's full
 * answer at that instant (field for field, no split field), whether it came whole or stitched. Then: the tail half's
 * key moves exactly at a close, an identity change refuses the stitch, and with the switch off nothing changes.
 * Run: node --test   (from edge/bars-edge-router/)
 */
import test from "node:test";
import assert from "node:assert/strict";

import worker, { TIER_BREAKER } from "./worker.js";
import { serveTail, TAIL_ENTRY, BARS_TIER_ORIGIN } from "./tail.js";
import { cachedEntry } from "./__fixtures__/workers_cache.mjs";

const SECRET = "test-edge-secret";
const STEP = 300;
const T0 = 1795782600;                 // a 5m bucket start
const N = 24;

const b64u = (bytes) => Buffer.from(new Uint8Array(bytes)).toString("base64")
  .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
async function mint() {
  const now = Math.floor(Date.now() / 1000);
  const payload = { ent: "bars", exp: now + 900, iat: now, v: 1 };
  const payloadB64 = b64u(new TextEncoder().encode(JSON.stringify(payload, Object.keys(payload).sort())));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(SECRET),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return `v1.${payloadB64}.${b64u(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payloadB64)))}`;
}

/** The tier's full answer at `nowS` (unix s): the last N started buckets, the forming one moving with time. */
function full(nowS, { historyRev = 1000 } = {}) {
  const startIdx = Math.floor((nowS - T0) / STEP);
  const rows = [];
  for (let i = Math.max(0, startIdx - N + 1); i <= startIdx; i++) {
    const t = T0 + i * STEP;
    const forming = t + STEP > nowS;
    const c = forming ? 100 + i + ((nowS - t) % 97) / 100 : 100 + i;
    rows.push({ t, o: 100 + i, h: Math.max(100 + i, c) + 0.5, l: 99 + i, c, v: forming ? (nowS - t) * 10 : 1000 + i });
  }
  const last = rows[rows.length - 1];
  const forming = last.t + STEP > nowS;
  const closedRows = forming ? rows.slice(0, -1) : rows;
  const ct = closedRows.length ? closedRows[closedRows.length - 1].t + STEP : null;
  return {
    ticker: "SYNT", tf: "5", bars: rows, contract: 1, grid: "eth-clock", session: "rth",
    cache_key: "b1:SYNT:5:eth-clock", series_rev: nowS * 1000, history_rev: historyRev,
    verified_through: nowS, sealed_through: nowS, complete_through: ct,
    developing: forming ? { ...last, rev: nowS * 1000 } : null, adj_basis: "s0", tail_status: "current",
    _ct_t: closedRows.length ? closedRows[closedRows.length - 1].t : null,
  };
}

/** What the tier sends for a URL at `nowS` (bars_tail_split.apply_to_response). */
function tierAnswer(url, nowS, opts) {
  const u = new URL(url);
  const f = full(nowS, opts);
  const ctT = f._ct_t;
  delete f._ct_t;
  const after = u.searchParams.get("after");
  if (after) {
    const a = Number(after);
    const out = { ...f, bars: f.bars.filter((r) => r.t > a) };
    out.window_start = f.bars[0].t; out.window_len = f.bars.length; out.after = a; out.complete_t = ctT;
    return out;
  }
  if (u.searchParams.get("split") === "1") return { ...f, complete_t: ctT };
  return f;
}

function cacheApi() {
  const m = new Map();
  return { m, async match(k) { const v = m.get(String(k)); return v ? new Response(v) : undefined; },
           async put(k, r) { m.set(String(k), await r.text()); } };
}

function rig({ split = true, opts = {}, ignoreMaxAge = false } = {}) {
  const clock = { t: T0 * 1000 + 30_000 };
  const now = () => clock.t;
  const calls = [];
  const impl = async (u) => {
    calls.push(String(u));
    return new Response(JSON.stringify(tierAnswer(String(u), Math.floor(clock.t / 1000), rigOpts.opts)), {
      status: 200, headers: { "content-type": "application/json", "server-timing": 'bars;desc="mem";dur=1.0' },
    });
  };
  const rigOpts = { opts };
  const env = { CHART_EDGE_SECRET: SECRET, ...(split ? { TAIL_SPLIT: "1" } : {}) };
  const tail = cachedEntry((req) => serveTail(req, env, { fetchImpl: impl, now }), { now, ignoreMaxAge });
  const waits = [];
  const ctx = { waitUntil(p) { waits.push(p); }, exports: { [TAIL_ENTRY]: tail } };
  const cache = cacheApi();
  return { env, ctx, tail, calls, clock, now, cache, waits, rigOpts };
}

async function ask(r) {
  const realFetch = globalThis.fetch;
  const realNow = Date.now;
  const realCaches = globalThis.caches;
  globalThis.fetch = async (u) => { throw new Error("the old path was taken: " + String(u.url || u)); };
  globalThis.caches = { default: r.cache };
  Date.now = r.now;
  try {
    const cookie = `uct_session=abc; uct_chart_edge=${await mint()}`;
    const res = await worker.fetch(new Request("https://uctintelligence.com/api/bars/SYNT?tf=5&bars=24&session=rth",
      { headers: { cookie } }), r.env, r.ctx);
    await Promise.all(r.waits.splice(0));
    return res;
  } finally {
    globalThis.fetch = realFetch;
    Date.now = realNow;
    globalThis.caches = realCaches;
  }
}

const expected = (r) => { const f = full(Math.floor(r.clock.t / 1000), r.rigOpts.opts); delete f._ct_t; return f; };
/** The tier's full answer at the instant the member's copy was read from it (now - X-Tail-Age-Ms), which the gateway
 *  guarantees is within the TTL (3 s intraday): the SAME freshness as the whole-answer copy. */
function expectedFor(r, res) {
  const age = Number(res.headers.get("x-tail-age-ms") || 0);
  assert.ok(age <= 3000, `served a copy ${age} ms old`);
  const f = full(Math.floor((r.clock.t - age) / 1000), r.rigOpts.opts);
  delete f._ct_t;
  return f;
}

test.beforeEach(() => TIER_BREAKER.reset());

test("⭐⭐ AT EVERY INSTANT, ACROSS CLOSES, THE MEMBER GETS THE TIER'S FULL ANSWER (whole or stitched)", async () => {
  const r = rig();
  const seen = new Set();
  // random instants over two hours, each read after the tail copy's TTL (so every read is a fresh tail half)
  let x = 7;
  for (let i = 0; i < 60; i++) {
    x = (x * 48271) % 2147483647;
    r.clock.t += 4_000 + (x % 300_000);
    const res = await ask(r);
    const body = await res.json();
    seen.add(res.headers.get("x-bars-edge"));
    assert.deepEqual(body, expected(r), `read ${i} (${res.headers.get("x-bars-edge")})`);
    for (const k of ["complete_t", "window_start", "window_len", "after"]) assert.ok(!(k in body), k);
  }
  assert.ok(seen.has("tail-stitch-fill"), [...seen].join(","));
});

test("exactly at a close, one second before and one after: still the full answer", async () => {
  const r = rig();
  await ask(r);                                                    // fills the closed half
  for (const dt of [-1, 0, 1]) {
    r.clock.t = (T0 + 5 * STEP + dt) * 1000;
    const res = await ask(r);
    assert.deepEqual(await res.json(), expectedFor(r, res), `dt=${dt}`);
  }
});

test("⭐ ONE TAIL READ PER TTL FOR A DATA CENTER, and a bar that closes arrives final in the tail half", async () => {
  const r = rig();
  r.clock.t = (T0 + 5 * STEP + 10) * 1000;
  await ask(r);                                                    // full read + closed half (complete_t = T0 + 4 STEP)
  const c0 = String(T0 + 4 * STEP);
  r.clock.t = (T0 + 6 * STEP + 10) * 1000;
  await ask(r);                                                    // a tail-half read
  const before = r.calls.length;
  assert.equal(new URL(r.calls[before - 1]).searchParams.get("after"), c0);
  r.clock.t += 1000;
  await ask(r); await ask(r);                                      // same bucket, inside the TTL: no tier read
  assert.equal(r.calls.length, before);
  r.clock.t = (T0 + 7 * STEP + 10) * 1000;                         // a bar closed
  const res = await ask(r);
  assert.deepEqual(await res.json(), expectedFor(r, res), "the bar that just closed is in the answer, final");
  assert.equal(new URL(r.calls[r.calls.length - 1]).searchParams.get("after"), c0, "the closed half did not have to move");
});

test("the closed half moves forward in steps (a long day does not grow the tail half without bound)", async () => {
  const r = rig();
  await ask(r);
  r.clock.t = (T0 + 12 * STEP + 10) * 1000;                        // 12 closes later: past CLOSED_STEP_ROWS
  await ask(r);
  r.clock.t += 4000;
  await ask(r);
  const a = Number(new URL(r.calls[r.calls.length - 1]).searchParams.get("after"));
  assert.equal(a, T0 + 11 * STEP, "moved to the newest complete bar");
  assert.deepEqual(await (await ask(r)).json(), expected(r));
});

test("⛔ AN IDENTITY CHANGE (a correction) REFUSES THE STITCH: the full answer is read instead", async () => {
  const r = rig();
  r.clock.t = (T0 + 5 * STEP + 10) * 1000;
  await ask(r);
  r.rigOpts.opts = { historyRev: 2000 };
  r.clock.t += 400_000;
  const res = await ask(r);
  assert.deepEqual(await res.json(), expected(r));
  const qs = r.calls.slice(1).map((u) => new URL(u).searchParams);
  assert.ok(qs.some((q) => q.get("after")), "the stitch was attempted");
  assert.equal(qs[qs.length - 1].get("split"), "1", "the refusal read the full answer");
});

test("⛔ a member NEVER receives a stripped half, even when the tier passes a tail-half answer uncached", async () => {
  const r = rig();
  r.clock.t = (T0 + 5 * STEP + 10) * 1000;
  await ask(r);                                                    // a closed half exists from here on
  // the next tail half comes back unverified (not cacheable: passed through)
  const realAnswer = tierAnswer;
  r.clock.t += 400_000;
  const tailEntry = r.ctx.exports[TAIL_ENTRY];
  const orig = tailEntry.fetch.bind(tailEntry);
  tailEntry.fetch = async (req, o) => {
    const res = await orig(req, o);
    if (new URL(req.url).searchParams.get("after")) {
      const h = new Headers(res.headers); h.set("x-tail-pass", "1"); h.delete("x-tail-filled");
      return new Response(await res.text(), { status: 200, headers: h });
    }
    return res;
  };
  const res = await ask(r);
  assert.deepEqual(await res.json(), expected(r));
  assert.ok(r.calls.some((u) => new URL(u).searchParams.get("after")), "the tail half was really asked");
  assert.ok(realAnswer);
});

test("with TAIL_SPLIT unset, no split parameter is ever sent and the answer is the whole copy as before", async () => {
  const r = rig({ split: false });
  for (let i = 0; i < 3; i++) { r.clock.t += 400_000; await ask(r); }
  for (const u of r.calls) {
    const q = new URL(u).searchParams;
    assert.ok(!q.has("split") && !q.has("after"), u);
    assert.ok(u.startsWith(BARS_TIER_ORIGIN));
  }
});

test("a client cannot send split= or after= itself (the plan refuses them: the old path)", async () => {
  const { tailCachePlan } = await import("./tail.js");
  assert.equal(tailCachePlan(new URL("https://x/api/bars/A?tf=5&after=1")), null);
  assert.equal(tailCachePlan(new URL("https://x/api/bars/A?tf=5&split=1")), null);
  assert.ok(tailCachePlan(new URL("https://x/api/bars/A?tf=5&after=1"), "GET", { internal: true }));
});

test("⛔ A TAIL HALF OLDER THAN ITS TTL IS NEVER STITCHED, even from a cache that hands it back anyway", async () => {
  const r = rig({ ignoreMaxAge: true });
  r.clock.t = (T0 + 5 * STEP + 10) * 1000;
  await ask(r);
  r.clock.t += 1000;
  await ask(r);                                                    // a tail half, kept
  r.clock.t += 10_000;                                             // 10 s later: the misbehaving cache returns it
  const res = await ask(r);
  const body = await res.json();
  assert.deepEqual(body, expectedFor(r, res));                     // expectedFor refuses an age past 3 s
});

test("⛔ A D/W/M READ NEVER SPLITS (review of #3161, M1: W/M are derived from the daily on read)", async () => {
  for (const tf of ["D", "W", "M", null]) {
    const r = rig();
    const realFetch = globalThis.fetch;
    const realNow = Date.now;
    const realCaches = globalThis.caches;
    globalThis.caches = { default: r.cache };
    Date.now = r.now;
    globalThis.fetch = async () => { throw new Error("old path"); };
    try {
      const cookie = `uct_session=abc; uct_chart_edge=${await mint()}`;
      const q = tf ? `tf=${tf}&bars=600` : "bars=600";
      for (let i = 0; i < 2; i++) {
        r.clock.t += 400_000;
        await worker.fetch(new Request(`https://uctintelligence.com/api/bars/SYNT?${q}`, { headers: { cookie } }), r.env, r.ctx);
        await Promise.all(r.waits.splice(0));
      }
    } finally {
      globalThis.fetch = realFetch; Date.now = realNow; globalThis.caches = realCaches;
    }
    assert.ok(r.calls.length > 0, `tf=${tf}: the tier was asked`);
    for (const u of r.calls) {
      const sp = new URL(u).searchParams;
      assert.ok(!sp.has("split") && !sp.has("after"), `tf=${tf}: ${u}`);
    }
    assert.equal(r.cache.m.size, 0, `tf=${tf}: no closed half kept`);
  }
});

test("the closed half's key lives on the internal host, never the zone's", async () => {
  const r = rig();
  r.clock.t = (T0 + 5 * STEP + 10) * 1000;
  await ask(r);
  const keys = [...r.cache.m.keys()];
  assert.equal(keys.length, 1);
  assert.ok(keys[0].startsWith("https://bars-tail.internal/"), keys[0]);
});
