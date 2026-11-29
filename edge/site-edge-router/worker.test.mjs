/**
 * site-edge-router rails: one per request class, plus the POST-safety and amplification cases (review of #3163).
 * Run: node --test (from edge/site-edge-router/); also run by tests/test_site_edge_worker.py.
 */
import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";

import { serve, shouldRetry, isPassThrough, retryOnThrow, makeGuard, GUARD, RETRY_BUDGET_MS, MAX_ATTEMPTS,
  MAX_RETRY_BODY, BACKOFF_MS, GUARD_EXHAUSTED, routeFamily } from "./worker.js";

const SITE = "https://uctintelligence.com";
beforeEach(() => GUARD.reset());

/** A scripted origin: each call takes the next answer (a Response, a status number, or an Error to throw). */
function origin(...answers) {
  const seen = [];
  const fetchImpl = async (req) => {
    if (seen.length >= 50) throw new Error("runaway retry loop: 50 attempts");
    seen.push({ method: req.method, body: req.body ? await req.clone().text() : null, url: req.url });
    const a = answers.length > 1 ? answers.shift() : answers[0];
    if (a instanceof Error) throw a;
    if (typeof a === "number") return new Response(`status ${a}`, { status: a });
    return a;
  };
  return { fetchImpl, seen };
}

function clock() {
  let t = 0;
  const sleeps = [];
  return { now: () => t, sleep: async (ms) => { sleeps.push(ms); t += ms; }, sleeps };
}
const opts = (o, extra = {}) => ({ fetchImpl: o.fetchImpl, ...clock(), guard: makeGuard(), ...extra });

test("GET: Railway's deploy 502 burst is ridden out and tagged", async () => {
  const o = origin(502, 502, 502, new Response("ok", { status: 200 }));
  const r = await serve(new Request(`${SITE}/api/auth/me`), opts(o));
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("X-Site-Edge-Retry"), "4");
  assert.equal(o.seen.length, 4);
});

test("GET: Cloudflare's pre-connect codes and a thrown subrequest are retried", async () => {
  for (const first of [521, 522, 523, 525, 526, 530, new Error("connect")]) {
    const o = origin(first, new Response("ok", { status: 200 }));
    const r = await serve(new Request(`${SITE}/`), opts(o));
    assert.equal(r.status, 200);
    assert.equal(o.seen.length, 2);
  }
});

test("GET: NOT retried on 503, 504, 520, 524 (the app had the request) or any app 4xx / 500", async () => {
  for (const s of [503, 504, 520, 524, 500, 404, 401, 429]) {
    const o = origin(s, 200);
    const r = await serve(new Request(`${SITE}/api/x`), opts(o));
    assert.equal(r.status, s);
    assert.equal(o.seen.length, 1, `status ${s} is never retried`);
  }
});

test("GET: a first answer passes untouched (no retry header)", async () => {
  const o = origin(new Response("page", { status: 200 }));
  const r = await serve(new Request(`${SITE}/dashboard`), opts(o));
  assert.equal(r.headers.get("X-Site-Edge-Retry"), null);
});

test("GET: the attempt cap and the budget both end it; every delay is jittered under its step", async () => {
  const c = clock();
  const o = origin(502);
  const r = await serve(new Request(`${SITE}/`), { fetchImpl: o.fetchImpl, ...c, guard: makeGuard(), random: () => 0.999 });
  assert.equal(r.status, 502);
  assert.ok(o.seen.length <= MAX_ATTEMPTS);
  assert.ok(c.now() <= RETRY_BUDGET_MS);
  c.sleeps.forEach((ms, i) => assert.ok(ms < BACKOFF_MS[Math.min(i, BACKOFF_MS.length - 1)]));
  const c2 = clock();
  const o2 = origin(502);
  await serve(new Request(`${SITE}/`), { fetchImpl: o2.fetchImpl, ...c2, guard: makeGuard(), random: () => 0 });
  assert.equal(o2.seen.length, MAX_ATTEMPTS, "with zero delays the cap, not the budget, ends it");
  const seq = [0.1, 0.9, 0.5];
  let k = 0;
  const c3 = clock();
  await serve(new Request(`${SITE}/`), { fetchImpl: origin(502).fetchImpl, ...c3, guard: makeGuard(),
    random: () => seq[k++ % 3] });
  assert.ok(new Set(c3.sleeps).size > 1, "jittered, not fixed");
});

test("GET: a thrown subrequest that never recovers ends as a tagged 502", async () => {
  const o = origin(new Error("connect"));
  const r = await serve(new Request(`${SITE}/`), opts(o));
  assert.equal(r.status, 502);
  assert.ok(Number(r.headers.get("X-Site-Edge-Retry")) >= 2);
});

const post = (body, headers = {}) => new Request(`${SITE}/api/notebook/save`, {
  method: "POST", body, headers: { "content-type": "application/json", "content-length": String(body.length), ...headers },
});

test("POST: replayed (the same body) ONLY on Cloudflare's pre-connect codes", async () => {
  for (const first of [521, 522, 523, 525, 526, 530]) {
    const o = origin(first, new Response("{\"ok\":1}", { status: 200 }));
    const r = await serve(post("{\"n\":1}"), opts(o));
    assert.equal(r.status, 200);
    assert.deepEqual(o.seen.map((s) => s.body), ["{\"n\":1}", "{\"n\":1}"]);
  }
});

test("POST: NEVER replayed on a thrown subrequest (the app may have committed it) or on any 502 / 5xx", async () => {
  const o1 = origin(new Error("reset after send"), 200);
  await assert.rejects(serve(post("{}"), opts(o1)));
  assert.equal(o1.seen.length, 1);
  const railway = new Response("Application failed to respond", { status: 502, headers: { "x-railway-fallback": "true" } });
  for (const s of [502, railway, 503, 504, 500, 520, 524]) {
    const o = origin(s, 200);
    const r = await serve(post("{}"), opts(o));
    assert.equal(o.seen.length, 1, `POST + ${s.status || s}: never replayed`);
    assert.ok(r.status >= 500);
  }
});

test("POST: a body over the cap, or of unknown length, goes once and is never replayed", async () => {
  const o = origin(522, 200);
  const r = await serve(post("x".repeat(MAX_RETRY_BODY + 1)), opts(o));
  assert.equal(r.status, 522);
  assert.equal(o.seen.length, 1);
  const o2 = origin(522, 200);
  const req = new Request(`${SITE}/api/x`, { method: "POST", body: "{}" });
  req.headers.delete("content-length");
  assert.equal((await serve(req, opts(o2))).status, 522);
  assert.equal(o2.seen.length, 1);
});

test("SSE, streams, WebSocket upgrades, assets and high-frequency polls pass straight through, once", async () => {
  const reqs = [
    new Request(`${SITE}/api/stream/prices?tickers=SPY`),
    new Request(`${SITE}/api/x`, { headers: { accept: "text/event-stream" } }),
    new Request(`${SITE}/ws`, { headers: { upgrade: "websocket" } }),
    new Request(`${SITE}/assets/index-abc.js`),
    new Request(`${SITE}/api/live-prices?tickers=SPY`),
  ];
  for (const req of reqs) {
    assert.ok(isPassThrough(req), req.url);
    const o = origin(502, 200);
    assert.equal((await serve(req, opts(o))).status, 502);
    assert.equal(o.seen.length, 1);
  }
});

test("AMPLIFICATION GUARD: after N requests ran out of retries in 10 s, everything passes through for 10 s", async () => {
  let t = 0;
  const g = makeGuard({ now: () => t });
  const c = { now: () => t, sleep: async (ms) => { t += ms; } };
  for (let i = 0; i < GUARD_EXHAUSTED; i++) {
    t = Math.floor(i * 10);                                     // all within the window (sleep advances t a little)
    await serve(new Request(`${SITE}/`), { fetchImpl: origin(502).fetchImpl, ...c, guard: g, random: () => 0,
      maxAttempts: 2 });
  }
  assert.ok(g.open("/"), "the guard opened");
  const o = origin(502, 200);
  assert.equal((await serve(new Request(`${SITE}/`), { fetchImpl: o.fetchImpl, ...c, guard: g })).status, 502);
  assert.equal(o.seen.length, 1, "no retries while open");
  t += 10001;
  assert.ok(!g.open("/"), "it closes after its window");
});

test("an APP-stamped 502 (X-UCT-App) is the app's answer: never retried, GET or POST", async () => {
  for (const method of ["GET", "POST"]) {
    const stamped = new Response("upstream down", { status: 502, headers: { "x-uct-app": "1" } });
    const init = method === "POST" ? { method, body: "{}", headers: { "content-length": "2" } } : { method };
    const o = origin(stamped, 200);
    const r = await serve(new Request(`${SITE}/api/broker/sync`, init), opts(o));
    assert.equal(r.status, 502);
    assert.equal(o.seen.length, 1);
  }
  const s = new Response("x", { status: 522, headers: { "x-uct-app": "1" } });
  assert.ok(!shouldRetry("POST", s), "even a pre-connect code, if the app stamped it");
});

test("the amplification guard is per route family: one stuck route never switches retries off elsewhere", async () => {
  let t = 0;
  const g = makeGuard({ now: () => t });
  const c = { now: () => t, sleep: async (ms) => { t += ms; } };
  for (let i = 0; i < GUARD_EXHAUSTED; i++) {
    t = i * 10;
    await serve(new Request(`${SITE}/api/notes/x`), { fetchImpl: origin(502).fetchImpl, ...c, guard: g, random: () => 0,
      maxAttempts: 2 });
  }
  assert.ok(g.open("api/notes"));
  assert.ok(!g.open("api/watchlists"), "another family is untouched");
  const o = origin(502, new Response("ok", { status: 200 }));
  const r = await serve(new Request(`${SITE}/api/watchlists`), { fetchImpl: o.fetchImpl, ...c, guard: g, random: () => 0 });
  assert.equal(r.status, 200);
  assert.equal(o.seen.length, 2, "still retried");
  assert.equal(routeFamily(`${SITE}/api/notes/1?x=2`), "api/notes");
  assert.equal(routeFamily(`${SITE}/dashboard`), "dashboard");
});

test("one-shot GETs (verification / reset links, OAuth callbacks, smoke login) pass through once", async () => {
  for (const p of ["/api/auth/verify?token=a", "/api/auth/reset?token=b", "/api/auth/oauth/google/callback?code=c",
    "/api/auth/smoke-login"]) {
    const o = origin(502, 200);
    assert.equal((await serve(new Request(`${SITE}${p}`), opts(o))).status, 502, p);
    assert.equal(o.seen.length, 1, p);
  }
});

test("the classifiers", () => {
  assert.ok(shouldRetry("GET", new Response("", { status: 502 })));
  assert.ok(!shouldRetry("GET", new Response("", { status: 504 })));
  assert.ok(!shouldRetry("POST", new Response("", { status: 502 })));
  assert.ok(shouldRetry("POST", new Response("", { status: 522 })));
  assert.ok(retryOnThrow("GET") && !retryOnThrow("POST") && !retryOnThrow("DELETE"));
});
