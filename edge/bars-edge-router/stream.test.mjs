/** stream.js: the live chart stream's canary routing to stream-edge, with fallback to web. */
import test from "node:test";
import assert from "node:assert/strict";
import { handleStream, wantsStreamEdge, edgeRequestInit, STREAM_BARS_PATH, STREAM_QUOTES_PATH, isStreamPath } from "./stream.js";

const URL0 = "https://uctintelligence.com/api/stream/bars?bars=ZZA:1&v=2";
const ENV = { STREAM_EDGE_ORIGIN: "https://edge.example" };
const req = (cookie, url = URL0) => new Request(url, { headers: cookie ? { cookie } : {} });
const sse = (status = 200) => new Response("event: heartbeat\ndata: {}\n\n",
  { status, headers: { "content-type": status === 200 ? "text/event-stream" : "application/json" } });

function recorder(edgeResp) {
  const calls = [];
  const f = async (u, init) => {
    const target = typeof u === "string" ? u : u.url;
    calls.push({ target, init, isOriginal: typeof u !== "string" });
    if (typeof u !== "string") return sse();                       // web (the zone origin)
    if (edgeResp instanceof Error) throw edgeResp;
    return edgeResp;
  };
  return { f, calls };
}

test("no canary cookie and no global flag: untouched to web", async () => {
  const { f, calls } = recorder(sse());
  await handleStream(req("uct_session=s"), ENV, f);
  assert.equal(calls.length, 1); assert.equal(calls[0].isOriginal, true);
});

test("no origin configured: nobody goes to stream-edge, even with the cookie", () => {
  assert.equal(wantsStreamEdge(req("uct_stream_edge=1"), {}), false);
});

test("the canary goes to stream-edge with ONLY the edge cookie", async () => {
  const { f, calls } = recorder(sse());
  const r = await handleStream(req("uct_session=SECRET; uct_stream_edge=1; uct_chart_edge=v1.a.b"), ENV, f);
  assert.equal(r.status, 200); assert.equal(r.headers.get("X-Stream-Edge"), "edge");
  assert.equal(calls[0].target, "https://edge.example/api/stream/bars?bars=ZZA:1&v=2");
  assert.equal(calls[0].init.headers.get("cookie"), "uct_chart_edge=v1.a.b");
  assert.ok(!String(calls[0].init.headers.get("cookie")).includes("SECRET"));
});

test("STREAM_EDGE_ALL sends everyone", async () => {
  const { f, calls } = recorder(sse());
  await handleStream(req("uct_chart_edge=t"), { ...ENV, STREAM_EDGE_ALL: "1" }, f);
  assert.equal(calls[0].isOriginal, false);
});

for (const [name, resp] of [["a 401 (expired edge cookie)", sse(401)], ["a 503", sse(503)], ["a network error", new Error("down")]]) {
  test(`${name} from stream-edge falls back to web`, async () => {
    const { f, calls } = recorder(resp);
    const r = await handleStream(req("uct_stream_edge=1; uct_chart_edge=t"), ENV, f);
    assert.equal(r.status, 200); assert.equal(r.headers.get("X-Stream-Edge"), "web-fallback");
    assert.equal(calls.length, 2); assert.equal(calls[1].isOriginal, true);
  });
}

test("other stream paths are never routed", async () => {
  const { f, calls } = recorder(sse());
  await handleStream(req("uct_stream_edge=1", "https://uctintelligence.com/api/stream/prices?tickers=ZZA"), ENV, f);
  assert.equal(calls[0].isOriginal, true);
  assert.equal(STREAM_BARS_PATH, "/api/stream/bars");
});

test("Last-Event-ID survives the hop (resume declarations)", () => {
  const init = edgeRequestInit(new Request(URL0, { headers: { "last-event-id": "bars-7", cookie: "uct_chart_edge=t" } }));
  assert.equal(init.headers.get("last-event-id"), "bars-7");
});

// ── pushed list prices (`/api/stream/quotes`, api/routers/quote_stream.py): the same canary, the same fallback ──
const QURL = "https://uctintelligence.com/api/stream/quotes?tickers=ZZA,ZZB";

test("the quotes stream is a stream path, and prices is not", () => {
  assert.equal(STREAM_QUOTES_PATH, "/api/stream/quotes");
  assert.equal(isStreamPath("/api/stream/quotes"), true);
  assert.equal(isStreamPath("/api/stream/bars"), true);
  for (const p of ["/api/stream/prices", "/api/stream/quotes/status", "/api/stream/quotesX", "/api/stream"]) {
    assert.equal(isStreamPath(p), false, p);
  }
});

test("the canary's quotes stream goes to stream-edge with ONLY the edge cookie", async () => {
  const { f, calls } = recorder(sse());
  const r = await handleStream(req("uct_session=SECRET; uct_stream_edge=1; uct_chart_edge=v1.a.b", QURL), ENV, f);
  assert.equal(r.headers.get("X-Stream-Edge"), "edge");
  assert.equal(calls[0].target, "https://edge.example/api/stream/quotes?tickers=ZZA,ZZB");
  assert.equal(calls[0].init.headers.get("cookie"), "uct_chart_edge=v1.a.b");
});

test("a quotes stream without the canary is untouched to web", async () => {
  const { f, calls } = recorder(sse());
  await handleStream(req("uct_session=s", QURL), ENV, f);
  assert.equal(calls.length, 1); assert.equal(calls[0].isOriginal, true);
});

test("a 503 (quote stream switched off on stream-edge) falls back to web", async () => {
  const { f, calls } = recorder(sse(503));
  const r = await handleStream(req("uct_stream_edge=1; uct_chart_edge=t", QURL), ENV, f);
  assert.equal(r.headers.get("X-Stream-Edge"), "web-fallback");
  assert.equal(calls.length, 2); assert.equal(calls[1].isOriginal, true);
});

test("the Worker dispatches every stream path (not only bars) to handleStream", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("./worker.js", import.meta.url), "utf8");
  assert.match(src, /if \(isStreamPath\(url\.pathname\)\) return handleStream\(request, env\);/);
});


// ── what the deployed Worker does with the quotes route TODAY: wrangler.json's own vars, no QUOTES_EDGE_ORIGIN ──
// (2026-12-08) The route `uctintelligence.com/api/stream/quotes*` exists; a quote-edge service does not, so
// QUOTES_EDGE_ORIGIN is deliberately absent and the quotes stream shares stream-edge with the bars stream.
test("the deployed vars: no QUOTES_EDGE_ORIGIN, so quotes go to STREAM_EDGE_ORIGIN for everyone", async () => {
  const { readFileSync } = await import("node:fs");
  const vars = JSON.parse(readFileSync(new URL("./wrangler.json", import.meta.url), "utf8")).vars;
  assert.equal(vars.QUOTES_EDGE_ORIGIN, undefined, "a quote-edge origin is an owner decision, not this file's");
  assert.equal(vars.STREAM_EDGE_ALL, "1");
  const { f, calls } = recorder(sse());
  const r = await handleStream(req("uct_session=SECRET; uct_chart_edge=t", QURL), vars, f);
  assert.equal(calls[0].target, `${vars.STREAM_EDGE_ORIGIN}/api/stream/quotes?tickers=ZZA,ZZB`);
  assert.equal(calls[0].init.headers.get("cookie"), "uct_chart_edge=t");
  assert.equal(r.headers.get("X-Stream-Edge"), "edge");
});

test("the deployed vars: stream-edge's 503 'disabled' falls back to web, and web's own 503 reaches the browser", async () => {
  const { readFileSync } = await import("node:fs");
  const vars = JSON.parse(readFileSync(new URL("./wrangler.json", import.meta.url), "utf8")).vars;
  const disabled = () => new Response(JSON.stringify({ error: "quote stream disabled", reason: "disabled" }),
    { status: 503, headers: { "content-type": "application/json" } });
  const calls = [];
  const f = async (u, init) => {
    calls.push({ target: typeof u === "string" ? u : u.url, isOriginal: typeof u !== "string", init });
    return disabled();                       // QUOTE_STREAM_ENABLED unset on stream-edge AND on web
  };
  const r = await handleStream(req("uct_chart_edge=t", QURL), vars, f);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].isOriginal, false);
  assert.equal(calls[1].isOriginal, true, "the SAME request, to web");
  assert.equal(r.status, 503, "not a 200 event stream: the browser's EventSource fails and the REST poll stays");
  assert.equal(r.headers.get("X-Stream-Edge"), "web-fallback");
  assert.equal((await r.json()).reason, "disabled");
});

test("quotes may have their OWN origin (a quote-edge), and bars stay on stream-edge", async () => {
  const env = { ...ENV, QUOTES_EDGE_ORIGIN: "https://quotes.example" };
  const q = recorder(sse());
  await handleStream(req("uct_stream_edge=1; uct_chart_edge=t", QURL), env, q.f);
  assert.equal(q.calls[0].target, "https://quotes.example/api/stream/quotes?tickers=ZZA,ZZB");
  const b = recorder(sse());
  await handleStream(req("uct_stream_edge=1; uct_chart_edge=t"), env, b.f);
  assert.equal(b.calls[0].target, "https://edge.example/api/stream/bars?bars=ZZA:1&v=2");
});

test("a quote-edge origin alone routes quotes (bars untouched to web)", async () => {
  const env = { QUOTES_EDGE_ORIGIN: "https://quotes.example" };
  const q = recorder(sse());
  await handleStream(req("uct_stream_edge=1; uct_chart_edge=t", QURL), env, q.f);
  assert.equal(q.calls[0].target, "https://quotes.example/api/stream/quotes?tickers=ZZA,ZZB");
  const b = recorder(sse());
  await handleStream(req("uct_stream_edge=1; uct_chart_edge=t"), env, b.f);
  assert.equal(b.calls[0].isOriginal, true);
});
