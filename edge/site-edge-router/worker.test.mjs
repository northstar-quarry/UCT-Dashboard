/**
 * site-edge-router rails: one per request class, plus the POST-safety cases.
 * Run: node --test (from edge/site-edge-router/); also run by tests/test_site_edge_worker.py.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { serve, shouldRetry, isPassThrough, originUnreachable, isDeliberateAppAnswer, RETRY_BUDGET_MS,
  MAX_RETRY_BODY } from "./worker.js";

const SITE = "https://uctintelligence.com";

/** A scripted origin: each call takes the next answer (a Response, a status number, or an Error to throw). */
function origin(...answers) {
  const seen = [];
  const fetchImpl = async (req) => {
    if (seen.length >= 50) throw new Error("runaway retry loop: 50 attempts (the budget must stop it)");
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
  return { now: () => t, sleep: async (ms) => { t += ms; } };
}

test("GET: a 502 burst during a deploy is ridden out and tagged", async () => {
  const o = origin(502, 502, 503, new Response("ok", { status: 200 }));
  const r = await serve(new Request(`${SITE}/api/auth/me`), { fetchImpl: o.fetchImpl, ...clock() });
  assert.equal(r.status, 200);
  assert.equal(await r.text(), "ok");
  assert.equal(r.headers.get("X-Site-Edge-Retry"), "4");
  assert.equal(o.seen.length, 4);
});

test("GET: a first answer passes untouched (no retry header)", async () => {
  const o = origin(new Response("page", { status: 200 }));
  const r = await serve(new Request(`${SITE}/dashboard`), { fetchImpl: o.fetchImpl, ...clock() });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("X-Site-Edge-Retry"), null);
});

test("GET: retries stop at the budget and return the last answer", async () => {
  const c = clock();
  const o = origin(502);
  const r = await serve(new Request(`${SITE}/`), { fetchImpl: o.fetchImpl, ...c });
  assert.equal(r.status, 502, "the last real answer, not the runaway guard's error");
  assert.ok(o.seen.length < 50);
  assert.ok(c.now() <= RETRY_BUDGET_MS, "waited within the budget");
  assert.ok(o.seen.length >= 5, "several attempts inside the budget");
  assert.equal(r.headers.get("X-Site-Edge-Retry"), String(o.seen.length));
});

test("GET: the app's own deliberate 503 (Retry-After / X-Bars-Shed) is passed through, not retried", async () => {
  for (const h of [{ "Retry-After": "2" }, { "X-Bars-Shed": "warming" }]) {
    const o = origin(new Response("later", { status: 503, headers: h }), 200);
    const r = await serve(new Request(`${SITE}/api/x`), { fetchImpl: o.fetchImpl, ...clock() });
    assert.equal(r.status, 503);
    assert.equal(o.seen.length, 1);
  }
});

test("GET: an app 500 / 404 / 401 is returned as it came", async () => {
  for (const s of [500, 404, 401, 429]) {
    const o = origin(s, 200);
    const r = await serve(new Request(`${SITE}/api/x`), { fetchImpl: o.fetchImpl, ...clock() });
    assert.equal(r.status, s);
    assert.equal(o.seen.length, 1, `status ${s} is never retried`);
  }
});

test("GET: a thrown subrequest is retried; one that never recovers ends as a tagged 502", async () => {
  const o1 = origin(new Error("connect"), 200);
  const r1 = await serve(new Request(`${SITE}/`), { fetchImpl: o1.fetchImpl, ...clock() });
  assert.equal(r1.status, 200);
  const o2 = origin(new Error("connect"));
  const r2 = await serve(new Request(`${SITE}/`), { fetchImpl: o2.fetchImpl, ...clock() });
  assert.equal(r2.status, 502);
  assert.ok(Number(r2.headers.get("X-Site-Edge-Retry")) >= 2);
});

const post = (body, headers = {}) => new Request(`${SITE}/api/auth/login`, {
  method: "POST", body, headers: { "content-type": "application/json", "content-length": String(body.length), ...headers },
});

test("POST: replayed (same body) when the origin was unreachable: Cloudflare 52x / Railway fallback / thrown", async () => {
  const fallback = new Response("Application failed to respond", { status: 502, headers: { "x-railway-fallback": "true" } });
  for (const first of [522, 521, 530, fallback, new Error("connect")]) {
    const o = origin(first, new Response("{\"ok\":1}", { status: 200 }));
    const r = await serve(post("{\"email\":\"a\"}"), { fetchImpl: o.fetchImpl, ...clock() });
    assert.equal(r.status, 200);
    assert.equal(o.seen.length, 2);
    assert.deepEqual(o.seen.map((s) => s.body), ["{\"email\":\"a\"}", "{\"email\":\"a\"}"], "the same body twice");
  }
});

test("POST: NEVER replayed once the app may have answered (an app 502 / 503 / 504 / 500)", async () => {
  for (const s of [502, 503, 504, 500, 520, 524]) {
    const o = origin(s, 200);
    const r = await serve(post("{}"), { fetchImpl: o.fetchImpl, ...clock() });
    assert.equal(r.status, s);
    assert.equal(o.seen.length, 1, `POST + ${s}: the app may have run it`);
  }
});

test("POST: a body over the cap, or of unknown length, goes once and is never replayed", async () => {
  const big = "x".repeat(MAX_RETRY_BODY + 1);
  const o = origin(522, 200);
  const r = await serve(post(big), { fetchImpl: o.fetchImpl, ...clock() });
  assert.equal(r.status, 522);
  assert.equal(o.seen.length, 1);
  const o2 = origin(522, 200);
  const req = new Request(`${SITE}/api/x`, { method: "POST", body: "{}" });
  req.headers.delete("content-length");
  const r2 = await serve(req, { fetchImpl: o2.fetchImpl, ...clock() });
  assert.equal(r2.status, 522);
  assert.equal(o2.seen.length, 1);
});

test("SSE, /api/stream/* and WebSocket upgrades pass straight through, once", async () => {
  const reqs = [
    new Request(`${SITE}/api/stream/prices?tickers=SPY`),
    new Request(`${SITE}/api/x`, { headers: { accept: "text/event-stream" } }),
    new Request(`${SITE}/ws`, { headers: { upgrade: "websocket" } }),
  ];
  for (const req of reqs) {
    assert.ok(isPassThrough(req));
    const o = origin(502, 200);
    const r = await serve(req, { fetchImpl: o.fetchImpl, ...clock() });
    assert.equal(r.status, 502);
    assert.equal(o.seen.length, 1);
  }
});

test("the classifiers", () => {
  assert.ok(shouldRetry("GET", new Response("", { status: 504 })));
  assert.ok(!shouldRetry("GET", new Response("", { status: 200 })));
  assert.ok(!shouldRetry("POST", new Response("", { status: 502 })));
  assert.ok(originUnreachable(new Response("", { status: 523 })));
  assert.ok(!originUnreachable(new Response("", { status: 502 })));
  assert.ok(isDeliberateAppAnswer(new Response("", { status: 503, headers: { "retry-after": "1" } })));
});
