/**
 * bars-edge-router tests — Phase 1 (shadow).
 *
 * ⭐⭐ THE TEST THAT MATTERS IS `routing is IDENTICAL for every classification`.
 * Everything else here checks that the verifier is correct; that one checks that
 * being correct COSTS NOTHING YET. Phase 1's whole promise is "not a single
 * chart request blocked", and a promise with no rail is a hope.
 *
 * Run: node --test   (from edge/bars-edge-router/)
 * Also run by tests/test_chart_edge_worker_interop.py so it lands in the normal
 * pytest suite rather than waiting for someone to remember a second command.
 */
import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";

import worker, {
  classifyRequest, SERVICE_VALID, SERVICE_EXPIRED, SERVICE_INVALID,
  classifyToken, readCookie, stripEdgeCookie,
  VALID, MISSING, EXPIRED, INVALID, isDeliberateTierShed, routeToTier, BARS_HEDGE_MS,
  BARS_BREAKER_MS, BARS_BREAKER_PROBE_MS, TIER_BREAKER, makeTierBreaker, hedgeFor, BARS_HISTORY_REV_HEDGE_MS, MEASURED_TIER_P99_MS,
  BARS_WEB_TIMEOUT_MS, WEB_TIMEOUT_EDGE, WEB_UNREACHABLE_EDGE,
} from "./worker.js";

// The isolate's breaker is module state: every test starts with it closed.
beforeEach(() => TIER_BREAKER.reset());

const SECRET = "test-edge-secret";
const BARS = "https://bars-api-production-1052.up.railway.app";
const WEB = "https://web-production-05cb6.up.railway.app";

const b64u = (bytes) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** Mint exactly as api/chart_edge_token.py does. */
async function mint({ secret = SECRET, v = 1, iat, exp, ent = "bars" } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const payload = { ent, exp: exp ?? now + 900, iat: iat ?? now, v };
  // Python uses sort_keys + compact separators; match byte-for-byte.
  const json = JSON.stringify(payload, Object.keys(payload).sort());
  const payloadB64 = b64u(new TextEncoder().encode(json));
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payloadB64));
  return `v${v}.${payloadB64}.${b64u(sig)}`;
}

/** Mint a MACHINE capability — same signer and secret, different entitlement. */
const mintService = (o = {}) => mint({ ent: "service", ...o });

/** Run the worker with fetch stubbed; return which origins it called. */
async function run(path, { cookie, secret = SECRET, extra } = {}) {
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = typeof input === "string" ? input : input.url;
    calls.push(url);
    return new Response('{"bars":[]}', {
      status: 200, headers: { "content-type": "application/json" },
    });
  };
  try {
    const headers = { ...(cookie ? { cookie } : {}), ...(extra || {}) };
    const req = new Request("https://uctintelligence.com" + path, { headers });
    const res = await worker.fetch(req, { CHART_EDGE_SECRET: secret });
    return { calls, res };
  } finally {
    globalThis.fetch = realFetch;
  }
}

// ── the verifier ────────────────────────────────────────────────────────────

test("a freshly minted token is VALID", async () => {
  assert.equal(await classifyToken(await mint(), SECRET), VALID);
});

test("no cookie is MISSING, not INVALID — they are different facts", async () => {
  assert.equal(await classifyToken(null, SECRET), MISSING);
  assert.equal(await classifyToken("", SECRET), MISSING);
});

test("an expired token is EXPIRED", async () => {
  const now = Math.floor(Date.now() / 1000);
  assert.equal(await classifyToken(await mint({ iat: now - 7200, exp: now - 60 }), SECRET), EXPIRED);
});

test("⛔ a TAMPERED PAYLOAD is INVALID — the signature is over the payload", async () => {
  const token = await mint();
  const [v, payload, sig] = token.split(".");
  const forged = b64u(new TextEncoder().encode(
    JSON.stringify({ ent: "bars", exp: 4102444800, iat: 0, v: 1 })));
  assert.notEqual(forged, payload);
  assert.equal(await classifyToken(`${v}.${forged}.${sig}`, SECRET), INVALID);
});

test("⛔ a TAMPERED SIGNATURE is INVALID", async () => {
  const [v, payload] = (await mint()).split(".");
  assert.equal(await classifyToken(`${v}.${payload}.YWJjZA`, SECRET), INVALID);
});

test("⛔ a token signed with ANOTHER SECRET is INVALID", async () => {
  assert.equal(await classifyToken(await mint({ secret: "not-the-secret" }), SECRET), INVALID);
});

test("an UNKNOWN VERSION is INVALID", async () => {
  const [, payload, sig] = (await mint()).split(".");
  assert.equal(await classifyToken(`v9.${payload}.${sig}`, SECRET), INVALID);
});

test("malformed shapes are INVALID, never a crash", async () => {
  for (const bad of ["", "x", "a.b", "a.b.c.d", "v1..", "v1.%%%.%%%"]) {
    const cls = await classifyToken(bad || null, SECRET);
    assert.ok(cls === INVALID || cls === MISSING, `${JSON.stringify(bad)} -> ${cls}`);
  }
});

test("a token stamped in the FUTURE beyond skew is INVALID", async () => {
  const now = Math.floor(Date.now() / 1000);
  assert.equal(await classifyToken(await mint({ iat: now + 600, exp: now + 1500 }), SECRET), INVALID);
});

test("⭐ a token inside the skew window is still VALID — two clouds, two clocks", async () => {
  const now = Math.floor(Date.now() / 1000);
  assert.equal(await classifyToken(await mint({ iat: now + 30, exp: now + 900 }), SECRET), VALID);
});

test("a wrong entitlement class is INVALID", async () => {
  assert.equal(await classifyToken(await mint({ ent: "something-else" }), SECRET), INVALID);
});

test("⛔ NO SECRET BOUND admits nobody — a present token cannot be judged", async () => {
  assert.equal(await classifyToken(await mint(), ""), INVALID);
  assert.equal(await classifyToken(await mint(), undefined), INVALID);
});

// ── cookie handling ─────────────────────────────────────────────────────────

test("readCookie picks the right value out of a crowded header", () => {
  const h = "uct_session=abc; uct_chart_edge=v1.x.y; other=1";
  assert.equal(readCookie(h, "uct_chart_edge"), "v1.x.y");
  assert.equal(readCookie(h, "nope"), null);
  assert.equal(readCookie(null, "uct_chart_edge"), null);
});

test("⛔ stripEdgeCookie removes ONLY ours — uct_session must survive", () => {
  assert.equal(stripEdgeCookie("uct_session=abc; uct_chart_edge=tok"), "uct_session=abc");
  assert.equal(stripEdgeCookie("uct_chart_edge=tok"), null);
  assert.equal(stripEdgeCookie("uct_session=abc"), "uct_session=abc");
});

// ── ⭐⭐ THE SHADOW GUARANTEE ────────────────────────────────────────────────

test("⭐⭐ routing is IDENTICAL for every classification — Phase 1 blocks nothing", async () => {
  const now = Math.floor(Date.now() / 1000);
  const cases = {
    VALID: await mint(),
    MISSING: null,
    EXPIRED: await mint({ iat: now - 7200, exp: now - 60 }),
    INVALID: await mint({ secret: "wrong" }),
  };
  for (const [name, token] of Object.entries(cases)) {
    const { calls, res } = await run("/api/bars/AAPL?tf=D&bars=10",
      { cookie: token ? `uct_session=s; uct_chart_edge=${token}` : "uct_session=s" });
    assert.equal(calls.length, 1, `${name}: wrong number of upstream calls`);
    assert.ok(calls[0].startsWith(BARS),
      `${name}: went to ${calls[0]} instead of the bars tier — Phase 1 changed routing`);
    assert.equal(res.status, 200, `${name}: returned ${res.status} — Phase 1 must never deny`);
    assert.equal(res.headers.get("X-Bars-Edge"), "tier");
  }
});

test("⭐⭐ BREADTH still goes to web for every classification", async () => {
  const now = Math.floor(Date.now() / 1000);
  for (const [name, token] of Object.entries({
    VALID: await mint(),
    MISSING: null,
    EXPIRED: await mint({ iat: now - 7200, exp: now - 60 }),
    INVALID: "v1.garbage.garbage",
  })) {
    const { calls, res } = await run("/api/bars/UCTA50?tf=D&bars=10",
      { cookie: token ? `uct_chart_edge=${token}` : undefined });
    assert.equal(calls.length, 1, `${name}: wrong number of upstream calls`);
    assert.ok(calls[0].startsWith(WEB),
      `${name}: breadth went to ${calls[0]} — it must stay on the web pod`);
    assert.equal(res.status, 200);
  }
});

test("⛔ an unbound secret still routes normally — shadow failure is not a denial", async () => {
  // ⚰️ `secret: undefined` DOES NOT WORK HERE and the first version of this test
  // used it: a JS default parameter fires on `undefined`, so `run` helpfully
  // supplied the real secret and the case classified VALID while claiming to
  // test an unbound binding. It passed, asserting nothing. `null` skips the
  // default — and the shadow log line is the proof, which is why the classifier
  // is asserted here rather than only the routing.
  const token = await mint();
  assert.equal(await classifyToken(token, null), INVALID,
    "an unbound secret must judge a present token INVALID");
  const { calls, res } = await run("/api/bars/AAPL?tf=D&bars=10",
    { cookie: `uct_chart_edge=${token}`, secret: null });
  assert.equal(calls.length, 1);
  assert.ok(calls[0].startsWith(BARS));
  assert.equal(res.status, 200);
});

test("the query string is preserved verbatim on the upstream call", async () => {
  const { calls } = await run("/api/bars/AAPL?tf=D&bars=10&d=2026-09-11");
  assert.ok(calls[0].endsWith("/api/bars/AAPL?tf=D&bars=10&d=2026-09-11"), calls[0]);
});

test("a non-matching path passes straight through, untouched", async () => {
  const { calls } = await run("/api/coverage");
  assert.equal(calls.length, 1);
  assert.ok(calls[0].startsWith("https://uctintelligence.com/"), calls[0]);
});

test("⛔ the entitlement cookie is NOT forwarded upstream, but the session is", async () => {
  const captured = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    captured.push(new Headers(init?.headers).get("cookie"));
    return new Response("{}", { status: 200 });
  };
  try {
    const req = new Request("https://uctintelligence.com/api/bars/AAPL", {
      headers: { cookie: `uct_session=abc; uct_chart_edge=${await mint()}` },
    });
    await worker.fetch(req, { CHART_EDGE_SECRET: SECRET });
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(captured.length, 1);
  assert.equal(captured[0], "uct_session=abc");
  assert.ok(!String(captured[0]).includes("uct_chart_edge"),
    "the entitlement token was forwarded to an origin that has no use for it");
});

// ── the MACHINE trust path (Phase 1.5) ──────────────────────────────────────

const SVC = "x-chart-edge-token";
const svcHdr = (t) => ({ [SVC]: t });

test("⭐⭐ a valid service capability classifies EDGE_SERVICE_VALID", async () => {
  const req = new Request("https://uctintelligence.com/api/bars/AAPL",
    { headers: svcHdr(await mintService()) });
  assert.equal(await classifyRequest(req, SECRET), SERVICE_VALID);
});

test("⛔ a MEMBER token in the service header is NOT service-valid", async () => {
  const req = new Request("https://uctintelligence.com/api/bars/AAPL",
    { headers: svcHdr(await mint()) });   // ent:"bars" presented as a machine
  assert.equal(await classifyRequest(req, SECRET), SERVICE_INVALID);
});

test("⛔ a SERVICE token in the member cookie is NOT member-valid", async () => {
  const req = new Request("https://uctintelligence.com/api/bars/AAPL",
    { headers: { cookie: `uct_chart_edge=${await mintService()}` } });
  assert.equal(await classifyRequest(req, SECRET), INVALID);
});

test("an expired service capability is EDGE_SERVICE_EXPIRED", async () => {
  const now = Math.floor(Date.now() / 1000);
  const req = new Request("https://uctintelligence.com/api/bars/AAPL",
    { headers: svcHdr(await mintService({ iat: now - 7200, exp: now - 60 })) });
  assert.equal(await classifyRequest(req, SECRET), SERVICE_EXPIRED);
});

test("a forged service capability is EDGE_SERVICE_INVALID", async () => {
  const req = new Request("https://uctintelligence.com/api/bars/AAPL",
    { headers: svcHdr(await mintService({ secret: "wrong" })) });
  assert.equal(await classifyRequest(req, SECRET), SERVICE_INVALID);
});

// ── ⛔⛔ SHAPE IS NEVER AUTHORITY ────────────────────────────────────────────
// The renderer's requests are indistinguishable from a member's by shape. These
// are the exact signatures that led the Phase 1 audit to guess "prewarm", and
// none of them may buy a gram of trust.

test("⛔⛔ warm=1 / bars=600 / bars=2 WITHOUT a credential are all MISSING", async () => {
  for (const q of ["?tf=D&bars=600", "?tf=D&bars=2", "?tf=5&bars=600&warm=1",
                   "?tf=D&bars=600&warm=1"]) {
    const req = new Request("https://uctintelligence.com/api/bars/AAPL" + q);
    assert.equal(await classifyRequest(req, SECRET), MISSING,
      `${q} was granted trust by its SHAPE`);
  }
});

test("⛔⛔ a renderer-looking User-Agent buys nothing", async () => {
  const req = new Request("https://uctintelligence.com/api/bars/AAPL?tf=D&bars=600", {
    headers: { "user-agent": "Mozilla/5.0 HeadlessChrome/120 chart-renderer Playwright" },
  });
  assert.equal(await classifyRequest(req, SECRET), MISSING);
});

test("⛔ an empty or junk service header is not trust", async () => {
  for (const t of ["", "   ", "garbage", "v1.x.y"]) {
    const req = new Request("https://uctintelligence.com/api/bars/AAPL",
      { headers: svcHdr(t) });
    const cls = await classifyRequest(req, SECRET);
    assert.ok(cls === MISSING || cls === SERVICE_INVALID, `${JSON.stringify(t)} -> ${cls}`);
  }
});

// ── precedence ──────────────────────────────────────────────────────────────

test("⭐ valid member + valid service → the MEMBER wins (a real person)", async () => {
  const req = new Request("https://uctintelligence.com/api/bars/AAPL", {
    headers: { cookie: `uct_chart_edge=${await mint()}`, ...svcHdr(await mintService()) },
  });
  assert.equal(await classifyRequest(req, SECRET), VALID);
});

test("⭐ INVALID member + valid service → EDGE_SERVICE_VALID", async () => {
  const req = new Request("https://uctintelligence.com/api/bars/AAPL", {
    headers: { cookie: "uct_chart_edge=garbage", ...svcHdr(await mintService()) },
  });
  assert.equal(await classifyRequest(req, SECRET), SERVICE_VALID);
});

test("⭐ EXPIRED member + valid service → EDGE_SERVICE_VALID", async () => {
  const now = Math.floor(Date.now() / 1000);
  const stale = await mint({ iat: now - 7200, exp: now - 60 });
  const req = new Request("https://uctintelligence.com/api/bars/AAPL", {
    headers: { cookie: `uct_chart_edge=${stale}`, ...svcHdr(await mintService()) },
  });
  assert.equal(await classifyRequest(req, SECRET), SERVICE_VALID);
});

test("⭐ valid member + INVALID service → EDGE_ENTITLEMENT_VALID", async () => {
  const req = new Request("https://uctintelligence.com/api/bars/AAPL", {
    headers: { cookie: `uct_chart_edge=${await mint()}`, ...svcHdr("garbage") },
  });
  assert.equal(await classifyRequest(req, SECRET), VALID);
});

test("no credentials at all → MISSING", async () => {
  const req = new Request("https://uctintelligence.com/api/bars/AAPL");
  assert.equal(await classifyRequest(req, SECRET), MISSING);
});

// ── shadow guarantee, now across SEVEN classifications ──────────────────────

test("⭐⭐ routing is IDENTICAL for every classification INCLUDING the service ones", async () => {
  const now = Math.floor(Date.now() / 1000);
  const cases = {
    MEMBER_VALID:    { cookie: `uct_chart_edge=${await mint()}` },
    MEMBER_EXPIRED:  { cookie: `uct_chart_edge=${await mint({ iat: now - 7200, exp: now - 60 })}` },
    MEMBER_INVALID:  { cookie: "uct_chart_edge=garbage" },
    SERVICE_VALID:   svcHdr(await mintService()),
    SERVICE_EXPIRED: svcHdr(await mintService({ iat: now - 7200, exp: now - 60 })),
    SERVICE_INVALID: svcHdr("garbage"),
    MISSING:         {},
  };
  for (const [name, extra] of Object.entries(cases)) {
    const { calls, res } = await run("/api/bars/AAPL?tf=D&bars=600", { extra });
    assert.equal(calls.length, 1, `${name}: wrong upstream call count`);
    assert.ok(calls[0].startsWith(BARS), `${name}: routed to ${calls[0]}`);
    assert.equal(res.status, 200, `${name}: returned ${res.status} — Phase 1.5 must never deny`);
  }
});

test("⭐⭐ BREADTH still goes to web even with a valid service capability", async () => {
  const { calls, res } = await run("/api/bars/UCTA50?tf=D&bars=5",
    { extra: svcHdr(await mintService()) });
  assert.equal(calls.length, 1);
  assert.ok(calls[0].startsWith(WEB), `breadth went to ${calls[0]}`);
  assert.equal(res.status, 200);
});

test("⛔ the service capability is NOT forwarded upstream", async () => {
  const captured = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    captured.push(new Headers(init?.headers));
    return new Response("{}", { status: 200 });
  };
  try {
    const req = new Request("https://uctintelligence.com/api/bars/AAPL", {
      headers: { cookie: "uct_session=abc", ...svcHdr(await mintService()) },
    });
    await worker.fetch(req, { CHART_EDGE_SECRET: SECRET });
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(captured.length, 1);
  assert.equal(captured[0].get(SVC), null,
    "the render capability was forwarded to an origin that cannot verify it");
  assert.equal(captured[0].get("cookie"), "uct_session=abc");
});

// ── namespaced breadth identities route to WEB, not the tier ────────────────

const routeOf = async (path) => {
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    calls.push(typeof input === "string" ? input : input.url);
    return new Response("{}", { status: 200 });
  };
  try {
    await worker.fetch(new Request("https://uctintelligence.com" + path), {});
  } finally {
    globalThis.fetch = realFetch;
  }
  return calls[0];
};

test("⛔ US:A50 goes to WEB — the tier's breadth database is 16 KB and EMPTY", async () => {
  const to = await routeOf("/api/bars/US:A50?tf=D&bars=400");
  assert.ok(to.startsWith(WEB), `US:A50 went to ${to}`);
});

test("⛔ the URL-ENCODED colon routes identically — browsers may send either", async () => {
  const to = await routeOf("/api/bars/US%3AA50?tf=D&bars=400");
  assert.ok(to.startsWith(WEB), `US%3AA50 went to ${to}`);
});

test("⭐ NASDAQ:/NYSE: are covered before they are ever published", async () => {
  for (const sym of ["NASDAQ:A50", "NYSE:NETHL"]) {
    const to = await routeOf(`/api/bars/${sym}`);
    assert.ok(to.startsWith(WEB), `${sym} went to ${to}`);
  }
});

test("⭐ UCT breadth still goes to WEB — the original rule is untouched", async () => {
  const to = await routeOf("/api/bars/UCTA50");
  assert.ok(to.startsWith(WEB), `UCTA50 went to ${to}`);
});

test("⛔⛔ ORDINARY TICKERS STILL GO TO THE TIER — the control that matters most", async () => {
  // Widening `isBreadth` too far sends equities to web: that is the 2026-09-13
  // outage in reverse, and it is the failure this test exists to catch.
  for (const sym of ["AAPL", "SPY", "BRK.B", "^IXIC", "USB", "USO", "US"]) {
    const to = await routeOf(`/api/bars/${sym}`);
    assert.ok(to.startsWith(BARS), `${sym} went to ${to} — it must reach the tier`);
  }
});

test("⚰️ KNOWN QUIRK, PRE-EXISTING: `UCTT` is a REAL ticker caught by the UCT prefix", async () => {
  // ⚠️ Not introduced by the colon rule and not fixed by it. The SERVER is careful
  // here — `is_breadth_symbol` is a membership test "NOT a bare 'UCT' prefix, so a real
  // ticker like UCTT never collides" — but this edge check is a bare prefix, so UCTT is
  // forwarded to WEB instead of the tier. Harmless today: web holds bars.db too and
  // serves it normally, which is why nobody has noticed. Recorded rather than fixed,
  // because narrowing the prefix is a routing change and belongs in its own step.
  const to = await routeOf("/api/bars/UCTT");
  assert.ok(to.startsWith(WEB),
    "if UCTT now reaches the tier the prefix rule changed — re-read this note");
});

// ── Market Indicators — the bare-word series the syntax rules cannot see ─────

test("⛔⛔ BARE-WORD MARKET INDICATORS GO TO WEB — the 2026-09-21 blank-chart defect", async () => {
  // These are served from web-pod stores (`cboe_indices.db`, `naaim_series.db`, a
  // derivation over `breadth_daily_ohlc`). The tier has none of them, and it answers
  // `bars: []` with a 200 — valid, cacheable, and indistinguishable from a flat market
  // to a chart. Every one of these painted a blank canvas on production.
  for (const sym of ["VIX9D", "VIX3M", "VIX6M", "VVIX", "VXN", "RVX", "SKEW", "NAAIM"]) {
    const to = await routeOf(`/api/bars/${sym}`);
    assert.ok(to.startsWith(WEB), `${sym} went to ${to} — it must reach WEB`);
  }
});

test("⭐ …and their history door stays on the zone's own origin (never the tier)", async () => {
  // Since 2026-11-29 `/api/bars-history/*` has its own Worker route and its own branch (bars_history.js): the
  // same URL on the zone, i.e. web behind the zone's cache, exactly where it went before the route existed.
  for (const sym of ["VXN", "SKEW", "NAAIM"]) {
    const to = await routeOf(`/api/bars-history/${sym}`);
    assert.ok(to.startsWith("https://uctintelligence.com/api/bars-history/"), `${sym} history went to ${to}`);
    assert.ok(!to.startsWith(BARS), `${sym} history must never reach the tier`);
  }
});

test("⛔ the indicator list is EXACT — near-misses still reach the tier", async () => {
  // `VIX` itself is NOT ours (index_bars owns it), and these are ordinary tickers.
  // A membership set that had drifted into a prefix test would strand them on web.
  for (const sym of ["VIX", "VIX1D", "SKEWED", "NAAI", "RV", "VX"]) {
    const to = await routeOf(`/api/bars/${sym}`);
    assert.ok(to.startsWith(BARS), `${sym} went to ${to} — it must reach the tier`);
  }
});

// ── tier 5xx classification — a deliberate shed is an ANSWER (2026-11-10) ───

/** Run the worker with the TIER answering `tierResponse()` (or throwing); web answers 200. */
async function runTier(tierResponse) {
  TIER_BREAKER.reset();
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = typeof input === "string" ? input : input.url;
    calls.push(url);
    if (url.startsWith(BARS)) return tierResponse();
    return new Response('{"bars":[{"time":1}]}', { status: 200 });
  };
  try {
    const req = new Request("https://uctintelligence.com/api/bars/SOFI?tf=1&bars=600");
    const res = await worker.fetch(req, { CHART_EDGE_SECRET: SECRET });
    return { calls, res };
  } finally {
    globalThis.fetch = realFetch;
  }
}

const json503 = (body, headers = {}) => () => new Response(JSON.stringify(body),
  { status: 503, headers: { "content-type": "application/json", ...headers } });

test("⭐⭐ a tier WARMING 503 + Retry-After goes straight to the browser, tier-stamped", async () => {
  for (const [name, mk] of Object.entries({
    "header warming": json503({ bars: [], error: "warming" }, { "Retry-After": "3", "X-Bars-Shed": "warming" }),
    "header warm-shed": json503({ bars: [], warming: true }, { "Retry-After": "4", "X-Bars-Shed": "warm-shed" }),
    "legacy body error=warming": json503({ bars: [], error: "warming" }, { "Retry-After": "3" }),
    "legacy body warming=true": json503({ bars: [], warming: true }, { "Retry-After": "4" }),
  })) {
    const { calls, res } = await runTier(mk);
    assert.equal(calls.length, 1, `${name}: re-asked web — ${calls.join(", ")}`);
    assert.equal(res.status, 503, name);
    assert.equal(res.headers.get("X-Bars-Edge"), "tier", name);
    assert.equal(res.headers.get("Retry-After") !== null, true, name);
    const body = await res.json();          // body survives the classification read
    assert.deepEqual(body.bars, [], name);
  }
});

test("⛔ real tier failures still fall back to WEB_ORIGIN", async () => {
  for (const [name, mk] of Object.entries({
    "502": () => new Response("bad gateway", { status: 502 }),
    "504": () => new Response("timeout", { status: 504 }),
    "500 crash": () => new Response("{}", { status: 500 }),
    "503 fault transient": json503({ bars: [], error: "transient" }, { "Retry-After": "5" }),
    "503 fault malformed": json503({ bars: [], error: "malformed" }, { "Retry-After": "30" }),
    "503 warming body but NO Retry-After": json503({ bars: [], error: "warming" }),
    "503 unknown shed tag": json503({ bars: [], error: "warming" }, { "Retry-After": "3", "X-Bars-Shed": "other" }),
    "503 non-JSON": () => new Response("<html>", { status: 503, headers: { "Retry-After": "3" } }),
    "network error": () => { throw new TypeError("network"); },
  })) {
    const { calls, res } = await runTier(mk);
    assert.equal(calls.length, 2, `${name}: did not fall back`);
    assert.ok(calls[1].startsWith(WEB), name);
    assert.equal(res.status, 200, name);
    assert.equal(res.headers.get("X-Bars-Edge"), "web-fallback", name);
  }
});

test("isDeliberateTierShed ignores non-503 statuses", async () => {
  for (const s of [200, 404, 500, 502, 504]) {
    const r = new Response('{"error":"warming"}', { status: s, headers: { "Retry-After": "3", "X-Bars-Shed": "warming" } });
    assert.equal(await isDeliberateTierShed(r), false, String(s));
  }
});


// ── the hedged fallback (2026-11-15) ─────────────────────────────────────────────
// A tier that accepted a request and never answered (a restart) used to cost 8 s.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A fake platform fetch: each origin answers after `ms` with `status`, or fails. */
function fakeFetch(plan) {
  const calls = [];
  const fn = async (url, opts) => {
    const who = url.startsWith(BARS) ? "tier" : "web";
    const p = plan[who];
    calls.push({ who, at: Date.now() });
    await new Promise((resolve, reject) => {
      const t = setTimeout(resolve, p.ms);
      opts.signal && opts.signal.addEventListener("abort", () => { clearTimeout(t); reject(new Error("aborted")); });
    });
    if (p.fail) throw new TypeError("network");
    return new Response(JSON.stringify({ who }), { status: p.status || 200, headers: p.headers || {} });
  };
  return { fn, calls };
}

const T = BARS + "/api/bars/KO?tf=60", W = WEB + "/api/bars/KO?tf=60";
const GET = { method: "GET", headers: new Headers() };

test("⭐ a tier that answers quickly is served and web is never asked", async () => {
  const f = fakeFetch({ tier: { ms: 10 }, web: { ms: 10 } });
  const res = await routeToTier(f.fn, T, W, GET, { hedgeMs: 80 });
  assert.equal(res.headers.get("X-Bars-Edge"), "tier");
  assert.equal((await res.json()).who, "tier");
  await sleep(120);
  assert.deepEqual(f.calls.map((c) => c.who), ["tier"]);
});

test("⭐⭐ a tier that never answers is hedged to web after hedgeMs, not timeoutMs", async () => {
  const f = fakeFetch({ tier: { ms: 5000 }, web: { ms: 20 } });
  const t0 = Date.now();
  const res = await routeToTier(f.fn, T, W, GET, { hedgeMs: 60, timeoutMs: 4000 });
  const took = Date.now() - t0;
  assert.equal(res.headers.get("X-Bars-Edge"), "web-hedge");
  assert.equal((await res.json()).who, "web");
  assert.ok(took < 400, `served after ${took} ms`);
  assert.ok(f.calls[1].at - t0 >= 55, "web was asked before the hedge delay");
});

test("a slow tier that still answers first after the hedge wins, and web is aborted", async () => {
  const f = fakeFetch({ tier: { ms: 90 }, web: { ms: 400 } });
  const res = await routeToTier(f.fn, T, W, GET, { hedgeMs: 50 });
  assert.equal(res.headers.get("X-Bars-Edge"), "tier");
  assert.equal(f.calls.length, 2);
});

test("⛔ a tier FAILURE goes to web at once, without waiting for the hedge", async () => {
  for (const tier of [{ ms: 5, fail: true }, { ms: 5, status: 502 }, { ms: 5, status: 500 }]) {
    TIER_BREAKER.reset();
    const f = fakeFetch({ tier, web: { ms: 5 } });
    const t0 = Date.now();
    const res = await routeToTier(f.fn, T, W, GET, { hedgeMs: 1000 });
    assert.equal(res.headers.get("X-Bars-Edge"), "web-fallback");
    assert.ok(Date.now() - t0 < 300, "waited for the hedge");
  }
});

test("⛔ a deliberate 503 shed is the tier's answer, not a reason to ask web", async () => {
  const f = fakeFetch({ tier: { ms: 5, status: 503, headers: { "Retry-After": "3", "X-Bars-Shed": "warming" } }, web: { ms: 5 } });
  const res = await routeToTier(f.fn, T, W, GET, { hedgeMs: 200 });
  assert.equal(res.status, 503);
  assert.equal(res.headers.get("X-Bars-Edge"), "tier");
  await sleep(250);
  assert.deepEqual(f.calls.map((c) => c.who), ["tier"]);
});

test("⛔ a request with effects never runs twice: only GET/HEAD hedge", async () => {
  const f = fakeFetch({ tier: { ms: 150 }, web: { ms: 5 } });
  const res = await routeToTier(f.fn, T, W, { method: "POST", headers: new Headers() }, { hedgeMs: 20 });
  assert.equal(res.headers.get("X-Bars-Edge"), "tier");
  assert.deepEqual(f.calls.map((c) => c.who), ["tier"]);
});

test("the tier's hard timeout still applies when hedging is off", async () => {
  const f = fakeFetch({ tier: { ms: 5000 }, web: { ms: 5 } });
  const t0 = Date.now();
  const res = await routeToTier(f.fn, T, W, { method: "POST", headers: new Headers() }, { hedgeMs: 20, timeoutMs: 100 });
  assert.equal(res.headers.get("X-Bars-Edge"), "web-fallback");
  assert.ok(Date.now() - t0 < 600);
});

test("both failing (network) is a retryable 503, not a Worker exception (review of #5993 LOW-3)", async () => {
  const f = fakeFetch({ tier: { ms: 5, fail: true }, web: { ms: 5, fail: true } });
  const res = await routeToTier(f.fn, T, W, GET, { hedgeMs: 50 });
  assert.equal(res.status, 503);
  assert.equal(res.headers.get("X-Bars-Shed"), "edge-unreachable");
  assert.equal(res.headers.get("X-Bars-Edge"), WEB_UNREACHABLE_EDGE);
  assert.equal(res.headers.get("Retry-After"), "2");
  assert.ok(res.headers.get("Cache-Control").includes("no-store"));
});

test("the production hedge delay sits between the tier's p99 and the old 8 s wait", () => {
  assert.ok(BARS_HEDGE_MS >= 800 && BARS_HEDGE_MS <= 2000, String(BARS_HEDGE_MS));
});

// ── the circuit breaker (2026-11-21) ────────────────────────────────────────────
// A tier restart is ~11 s with no tier (a volume cannot be mounted twice): one hedge, not one per read.

function clock(t = 1000) {
  const c = { t };
  c.now = () => c.t;
  return c;
}

test("⭐⭐ a tier failure opens the breaker: the next reads go straight to web, without the hedge wait", async () => {
  const c = clock(), br = makeTierBreaker(c.now);
  let f = fakeFetch({ tier: { ms: 5, status: 502 }, web: { ms: 5 } });
  assert.equal((await routeToTier(f.fn, T, W, GET, { hedgeMs: 1000, breaker: br })).headers.get("X-Bars-Edge"), "web-fallback");
  assert.equal(br.isOpen(), true);
  f = fakeFetch({ tier: { ms: 5000 }, web: { ms: 5 } });
  const t0 = Date.now();
  const res = await routeToTier(f.fn, T, W, GET, { hedgeMs: 1000, breaker: br });
  assert.equal(res.headers.get("X-Bars-Edge"), "web-breaker");
  assert.equal((await res.json()).who, "web");
  assert.ok(Date.now() - t0 < 300, "waited for the hedge");
  assert.deepEqual(f.calls.map((x) => x.who), ["web"]);                // the tier was not asked at all
});

test("⭐ a read that web won by the hedge opens it too", async () => {
  const br = makeTierBreaker(clock().now);
  const f = fakeFetch({ tier: { ms: 5000 }, web: { ms: 5 } });
  assert.equal((await routeToTier(f.fn, T, W, GET, { hedgeMs: 30, breaker: br })).headers.get("X-Bars-Edge"), "web-hedge");
  assert.equal(br.isOpen(), true);
  assert.equal(br.opens, 1);
});

test("⛔ a slow tier that still answers first, a fast tier, and a deliberate shed never open it", async () => {
  for (const [name, plan, hedgeMs] of [
    ["slow tier wins", { tier: { ms: 90 }, web: { ms: 400 } }, 50],
    ["fast tier", { tier: { ms: 5 }, web: { ms: 5 } }, 200],
    ["deliberate shed", { tier: { ms: 5, status: 503, headers: { "Retry-After": "3", "X-Bars-Shed": "warming" } }, web: { ms: 5 } }, 200],
  ]) {
    const br = makeTierBreaker(clock().now);
    const res = await routeToTier(fakeFetch(plan).fn, T, W, GET, { hedgeMs, breaker: br });
    assert.equal(res.headers.get("X-Bars-Edge"), "tier", name);
    assert.equal(br.isOpen(), false, name);
  }
});

test("⭐ when the window ends the tier is asked again, and a tier that still fails re-opens it", async () => {
  const c = clock(), br = makeTierBreaker(c.now);
  br.open("test");
  c.t += BARS_BREAKER_MS - 1;
  assert.equal(br.isOpen(), true);
  c.t += 1;
  assert.equal(br.isOpen(), false);
  let f = fakeFetch({ tier: { ms: 5 }, web: { ms: 5 } });
  assert.equal((await routeToTier(f.fn, T, W, GET, { breaker: br })).headers.get("X-Bars-Edge"), "tier");
  f = fakeFetch({ tier: { ms: 5, fail: true }, web: { ms: 5 } });
  await routeToTier(f.fn, T, W, GET, { breaker: br });
  assert.equal(br.isOpen(), true);
  assert.equal(br.opens, 2);
});

test("⛔ while open, a web failure still reaches the tier's answer", async () => {
  const br = makeTierBreaker(clock().now);
  br.open("test");
  for (const web of [{ ms: 5, fail: true }, { ms: 5, status: 502 }]) {
    const f = fakeFetch({ tier: { ms: 5 }, web });
    const res = await routeToTier(f.fn, T, W, GET, { hedgeMs: 1000, breaker: br });
    assert.equal(res.headers.get("X-Bars-Edge"), "tier");
    assert.equal((await res.json()).who, "tier");
  }
});

test("⛔ a request with effects never uses the breaker (it never hedges either)", async () => {
  const br = makeTierBreaker(clock().now);
  br.open("test");
  const f = fakeFetch({ tier: { ms: 5 }, web: { ms: 5 } });
  const res = await routeToTier(f.fn, T, W, { method: "POST", headers: new Headers() }, { breaker: br });
  assert.equal(res.headers.get("X-Bars-Edge"), "tier");
  assert.deepEqual(f.calls.map((x) => x.who), ["tier"]);
  const g = fakeFetch({ tier: { ms: 5, fail: true }, web: { ms: 5 } });
  const br2 = makeTierBreaker(clock().now);
  await routeToTier(g.fn, T, W, { method: "POST", headers: new Headers() }, { breaker: br2 });
  assert.equal(br2.isOpen(), false, "a POST fallback opened it");
});

test("⭐ the handler shares one breaker per isolate: after a tier failure the next chart read skips the tier", async () => {
  const first = await runTier(() => new Response("bad gateway", { status: 502 }));
  assert.equal(first.res.headers.get("X-Bars-Edge"), "web-fallback");
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = typeof input === "string" ? input : input.url;
    calls.push(url);
    return new Response('{"bars":[]}', { status: 200 });
  };
  try {
    const res = await worker.fetch(new Request("https://uctintelligence.com/api/bars/SOFI?tf=1&bars=600"), { CHART_EDGE_SECRET: SECRET });
    assert.equal(res.headers.get("X-Bars-Edge"), "web-breaker");
    assert.deepEqual(calls.map((u) => (u.startsWith(BARS) ? "tier" : "web")), ["web"]);
  } finally {
    globalThis.fetch = realFetch;
  }
});

// ── an open breaker still probes the tier when web is slow (2026-12-01) ─────────────────
// web's leader at boot+60-90 s answered /api/bars at p50 2.5 s / p95 10 s while the restarted tier was back at
// 90-300 ms; the open breaker could reach the tier only when web FAILED.

test("⭐⭐ while open, a SLOW web is raced by the tier after the probe delay: the tier answers and the breaker closes", async () => {
  const br = makeTierBreaker(clock().now);
  br.open("web-fallback");
  const f = fakeFetch({ tier: { ms: 20 }, web: { ms: 3000 } });
  const t0 = Date.now();
  const res = await routeToTier(f.fn, T, W, GET, { hedgeMs: 1000, breaker: br, probeMs: 60 });
  assert.equal(res.headers.get("X-Bars-Edge"), "tier-probe");
  assert.equal((await res.json()).who, "tier");
  assert.ok(Date.now() - t0 < 1000, "waited for the slow web");
  assert.equal(br.isOpen(), false, "a tier that beat web leaves the breaker open");
  assert.equal(br.isOpen(true), false);
  assert.deepEqual(f.calls.map((x) => x.who), ["web", "tier"]);         // web first, tier only after the delay
  assert.ok(f.calls[1].at - f.calls[0].at >= 50, "the tier was asked before the probe delay");
});

test("⭐ a history_rev read in a FAILED window probes the tier too", async () => {
  const br = makeTierBreaker(clock().now);
  br.open("web-fallback");
  const f = fakeFetch({ tier: { ms: 20 }, web: { ms: 3000 } });
  const res = await routeToTier(f.fn, T, W, GET, { ...HR(2500), breaker: br, probeMs: 60 });
  assert.equal(res.headers.get("X-Bars-Edge"), "tier-probe");
  assert.equal(br.isOpen(true), false);
});

test("⛔ while open, a web that answers inside the probe delay never asks the tier", async () => {
  const br = makeTierBreaker(clock().now);
  br.open("web-fallback");
  const f = fakeFetch({ tier: { ms: 5 }, web: { ms: 10 } });
  const res = await routeToTier(f.fn, T, W, GET, { breaker: br, probeMs: 200 });
  assert.equal(res.headers.get("X-Bars-Edge"), "web-breaker");
  await sleep(260);
  assert.deepEqual(f.calls.map((x) => x.who), ["web"]);
  assert.equal(br.isOpen(), true);
});

test("⛔ while open, a probe that is still stuck or fails leaves web's answer served and the breaker open", async () => {
  for (const [name, tier] of [["stuck", { ms: 5000 }], ["fails", { ms: 5, status: 502 }], ["network", { ms: 5, fail: true }],
                              ["deliberate shed", { ms: 5, status: 503, headers: { "Retry-After": "3", "X-Bars-Shed": "warming" } }]]) {
    const br = makeTierBreaker(clock().now);
    br.open("web-fallback");
    const f = fakeFetch({ tier, web: { ms: 200 } });
    const t0 = Date.now();
    const res = await routeToTier(f.fn, T, W, GET, { hedgeMs: 1000, breaker: br, probeMs: 30 });
    assert.equal(res.headers.get("X-Bars-Edge"), "web-breaker", name);
    assert.equal((await res.json()).who, "web", name);
    assert.ok(Date.now() - t0 < 1500, name + ": waited on the stuck probe");
    assert.equal(br.isOpen(), true, name);
  }
});

test("the probe delay sits above a warm web's answer and far below the history_rev hedge", () => {
  assert.ok(BARS_BREAKER_PROBE_MS >= 200 && BARS_BREAKER_PROBE_MS <= 1000, String(BARS_BREAKER_PROBE_MS));
  assert.ok(BARS_BREAKER_PROBE_MS < BARS_HISTORY_REV_HEDGE_MS);
});

test("the breaker window outlasts one hedge and is short: an open window is the amplifier (2026-12-22)", () => {
  // a ~15 s restart costs at most a few hedges per isolate, never one per read; never back to the 20 s that let a
  // slow-but-alive tier keep many isolates sending every read to web (production incident 2026-12-22)
  assert.ok(BARS_BREAKER_MS > BARS_HISTORY_REV_HEDGE_MS && BARS_BREAKER_MS <= 10000, String(BARS_BREAKER_MS));
});


// ── history_rev-bearing reads hedge only when the tier is really stuck (2026-11-21) ──────
// history_rev is comparable only within one store, and web's and bars-api's differ for every series
// measured (70/70): a web answer re-points the browser at web's history, which then refuses bars-api's.
const HR = (ms) => ({ hedgeMs: ms, historyRev: true });

test("⭐⭐ a history_rev read past the SHORT hedge but inside its long one waits for the tier", async () => {
  const br = makeTierBreaker(clock().now);
  const f = fakeFetch({ tier: { ms: 150 }, web: { ms: 5 } });
  const res = await routeToTier(f.fn, T, W, GET, { ...HR(400), breaker: br });
  assert.equal(res.headers.get("X-Bars-Edge"), "tier");
  assert.deepEqual(f.calls.map((x) => x.who), ["tier"]);
  assert.equal(br.isOpen(), false);
});

test("⭐⭐ a STUCK tier is hedged at the long threshold, and that opens a window history_rev reads honour", async () => {
  const br = makeTierBreaker(clock().now);
  let f = fakeFetch({ tier: { ms: 5000 }, web: { ms: 5 } });
  const t0 = Date.now();
  const res = await routeToTier(f.fn, T, W, GET, { ...HR(60), breaker: br });
  assert.equal(res.headers.get("X-Bars-Edge"), "web-hedge");
  assert.ok(Date.now() - t0 < 1000, "waited past the long hedge");
  assert.equal(br.isOpen(true), true);
  f = fakeFetch({ tier: { ms: 5000 }, web: { ms: 5 } });
  assert.equal((await routeToTier(f.fn, T, W, GET, { ...HR(60), breaker: br })).headers.get("X-Bars-Edge"), "web-breaker");
  assert.deepEqual(f.calls.map((x) => x.who), ["web"]);
});

test("⭐ a history_rev read whose tier FAILS goes to web at once, and opens a window it honours", async () => {
  const br = makeTierBreaker(clock().now);
  const f = fakeFetch({ tier: { ms: 5, status: 502 }, web: { ms: 5 } });
  assert.equal((await routeToTier(f.fn, T, W, GET, { ...HR(2000), breaker: br })).headers.get("X-Bars-Edge"), "web-fallback");
  assert.equal(br.isOpen(true), true);
});

test("⛔ a window opened only by a SHORT-hedge win does not send history_rev reads to web", async () => {
  const br = makeTierBreaker(clock().now);
  let f = fakeFetch({ tier: { ms: 5000 }, web: { ms: 5 } });
  assert.equal((await routeToTier(f.fn, T, W, GET, { hedgeMs: 30, breaker: br })).headers.get("X-Bars-Edge"), "web-hedge");
  assert.equal(br.isOpen(), true);
  assert.equal(br.isOpen(true), false);
  f = fakeFetch({ tier: { ms: 20 }, web: { ms: 5 } });
  const res = await routeToTier(f.fn, T, W, GET, { ...HR(400), breaker: br });
  assert.equal(res.headers.get("X-Bars-Edge"), "tier");
  assert.deepEqual(f.calls.map((x) => x.who), ["tier"]);
  f = fakeFetch({ tier: { ms: 5, status: 502 }, web: { ms: 5 } });          // a failure inside it upgrades it
  await routeToTier(f.fn, T, W, GET, { ...HR(400), breaker: br });
  assert.equal(br.isOpen(true), true);
});

test("⭐ hedgeFor and the production thresholds: /api/bars/<sym> hedges far above the tier's p99", () => {
  assert.deepEqual(hedgeFor("/api/bars/KO"), { hedgeMs: BARS_HISTORY_REV_HEDGE_MS, historyRev: true });
  assert.deepEqual(hedgeFor("/api/bars/BRK.B"), { hedgeMs: BARS_HISTORY_REV_HEDGE_MS, historyRev: true });
  assert.deepEqual(hedgeFor("/api/bars-history/KO"), {});
  assert.ok(BARS_HISTORY_REV_HEDGE_MS >= 2 * MEASURED_TIER_P99_MS, "a normal read must never hedge");
  assert.ok(BARS_HISTORY_REV_HEDGE_MS > BARS_HEDGE_MS && BARS_HISTORY_REV_HEDGE_MS < 8000, "below the timeout");
});

test("⭐ the worker's own route passes hedgeFor: a tier slower than the short hedge is still waited for", async () => {
  const realFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    calls.push(url.startsWith(BARS) ? "tier" : "web");
    await sleep(url.startsWith(BARS) ? BARS_HEDGE_MS + 150 : 5);
    return new Response('{"bars":[]}', { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const res = await worker.fetch(new Request("https://uctintelligence.com/api/bars/KO?tf=D"), { CHART_EDGE_SECRET: SECRET });
    assert.equal(res.headers.get("X-Bars-Edge"), "tier");
    assert.deepEqual(calls, ["tier"]);
  } finally {
    globalThis.fetch = realFetch;
  }
});

// ── web knows it is the fallback (2026-12-01) ─────────────────────────────────────────────────────────────
// web's /api/bars proxies reads to the tier itself; during the 20:59Z bars-api swap the edge's fallback reached web
// and web asked the same restarting tier again (8 s timeout) before serving locally: p95 10 s. Every request the
// Worker sends web for a tier read now says so, and the tier request never does.
test("⭐ every web request for a tier read carries x-bars-edge-fallback; the tier request never does", async () => {
  const seen = [];
  const fn = async (url, opts) => {
    seen.push({ who: url.startsWith(BARS) ? "tier" : "web", h: new Headers(opts.headers || {}).get("x-bars-edge-fallback") });
    if (url.startsWith(BARS)) throw new TypeError("network");
    return new Response("{}", { status: 200 });
  };
  await routeToTier(fn, T, W, GET, { hedgeMs: 1000, breaker: makeTierBreaker(clock().now) });
  const br = makeTierBreaker(clock().now);
  br.open("web-fallback");
  await routeToTier(fn, T, W, GET, { breaker: br, probeMs: 200 });
  assert.deepEqual(seen.filter((x) => x.who === "web").map((x) => x.h), ["1", "1"]);
  assert.ok(seen.filter((x) => x.who === "tier").every((x) => x.h === null));
});

// ── a web 5xx never wins while the tier may still answer (2026-12-22, review of #5988 MED-1) ─────────────────────────
// web answers an edge-fallback read it cannot start at once with a fast 503 `X-Bars-Shed: web-busy`. Taken as an
// answer it beat a slow-but-alive tier in the hedge race and opened a FAILED breaker window.
const WEB_BUSY = { status: 503, headers: { "Retry-After": "2", "X-Bars-Shed": "web-busy", "Cache-Control": "no-store" } };

test("⛔⛔ a web-busy shed (or any web 5xx) does not beat a tier still answering, and does not open the breaker", async () => {
  for (const [name, web] of [["web-busy", { ms: 5, ...WEB_BUSY }], ["500", { ms: 5, status: 500 }], ["502", { ms: 5, status: 502 }]]) {
    for (const opts of [{ hedgeMs: 30 }, HR(30)]) {
      const br = makeTierBreaker(clock().now);
      const f = fakeFetch({ tier: { ms: 150 }, web });
      const res = await routeToTier(f.fn, T, W, GET, { ...opts, breaker: br });
      assert.equal(res.headers.get("X-Bars-Edge"), "tier", name);
      assert.equal(res.status, 200, name);
      assert.equal((await res.json()).who, "tier", name);
      assert.deepEqual(f.calls.map((x) => x.who), ["tier", "web"], name);   // web WAS asked by the hedge
      assert.equal(br.isOpen(), false, name + ": a web 5xx opened the breaker");
      assert.equal(br.opens, 0, name);
    }
  }
});

test("⛔ a tier that FAILS while web sheds: web's 503 reaches the browser with its Retry-After, breaker untouched", async () => {
  for (const tier of [{ ms: 5, status: 502 }, { ms: 5, fail: true }, { ms: 60, status: 500 }]) {
    const br = makeTierBreaker(clock().now);
    const f = fakeFetch({ tier, web: { ms: 5, ...WEB_BUSY } });
    const res = await routeToTier(f.fn, T, W, GET, { hedgeMs: 30, breaker: br });
    assert.equal(res.status, 503);
    assert.equal(res.headers.get("X-Bars-Shed"), "web-busy");
    assert.equal(res.headers.get("Retry-After"), "2");
    assert.equal((await res.json()).who, "web");
    assert.ok(["web-fallback", "web-hedge"].includes(res.headers.get("X-Bars-Edge")), res.headers.get("X-Bars-Edge"));
    assert.equal(br.isOpen(), false, "a shed web opened the breaker: the next reads would go to it first");
  }
});

test("⭐ a GOOD web answer for a failed tier still opens the breaker (the control)", async () => {
  const br = makeTierBreaker(clock().now);
  const f = fakeFetch({ tier: { ms: 5, status: 502 }, web: { ms: 5 } });
  assert.equal((await routeToTier(f.fn, T, W, GET, { hedgeMs: 30, breaker: br })).headers.get("X-Bars-Edge"), "web-fallback");
  assert.equal(br.isOpen(), true);
});

// ── the web leg has its own timeout (2026-12-22) ─────────────────────────────────────────────────────────────────────
test("⭐⭐ web past its own timeout with a failed tier: a retryable 503, not a wait as long as web takes", async () => {
  const br = makeTierBreaker(clock().now);
  const f = fakeFetch({ tier: { ms: 5, status: 502 }, web: { ms: 5000 } });
  const t0 = Date.now();
  const res = await routeToTier(f.fn, T, W, GET, { hedgeMs: 1000, breaker: br, webTimeoutMs: 80 });
  const took = Date.now() - t0;
  assert.ok(took < 1000, `served after ${took} ms`);
  assert.equal(res.status, 503);
  assert.equal(res.headers.get("X-Bars-Edge"), WEB_TIMEOUT_EDGE);
  assert.equal(res.headers.get("X-Bars-Shed"), "edge-timeout");
  assert.equal(res.headers.get("Retry-After"), "2");
  assert.ok(res.headers.get("Cache-Control").includes("no-store"));
  assert.equal(br.isOpen(), false);
});

test("⭐ web timing out does not end the race: a tier still inside its own timeout is served", async () => {
  const f = fakeFetch({ tier: { ms: 200 }, web: { ms: 5000 } });
  const res = await routeToTier(f.fn, T, W, GET, { hedgeMs: 20, timeoutMs: 2000, webTimeoutMs: 50,
                                                  breaker: makeTierBreaker(clock().now) });
  assert.equal(res.headers.get("X-Bars-Edge"), "tier");
  assert.equal((await res.json()).who, "tier");
});

test("⭐ an open breaker's web leg times out too: the tier is asked at once, not after web's whole wait", async () => {
  const br = makeTierBreaker(clock().now);
  br.open("web-fallback");
  const f = fakeFetch({ tier: { ms: 20 }, web: { ms: 5000 } });
  const t0 = Date.now();
  const res = await routeToTier(f.fn, T, W, GET, { hedgeMs: 3000, breaker: br, probeMs: 2000, webTimeoutMs: 60 });
  const took = Date.now() - t0;
  // web failing first hands the read to the normal tier path (breakerRead's rule for any web failure)
  assert.equal(res.headers.get("X-Bars-Edge"), "tier");
  assert.equal((await res.json()).who, "tier");
  assert.ok(took < 1000, `served after ${took} ms`);
});

test("the web timeout sits above the long hedge and at most the tier's own timeout", () => {
  assert.ok(BARS_WEB_TIMEOUT_MS > BARS_HISTORY_REV_HEDGE_MS && BARS_WEB_TIMEOUT_MS <= 10000, String(BARS_WEB_TIMEOUT_MS));
});

// ── an open breaker's failed web leg is never asked again for the same read (review of #5993 MED-1) ──────────────────
// breaker open + web slower than its timeout + tier failing: breakerRead gave up on web, and routeTier opened a SECOND
// web leg (2 web serves + 2 tier asks for one read, a 503 at ~2x the web timeout), while the first web serve kept running.
const whoCount = (f, who) => f.calls.filter((x) => x.who === who).length;

test("⛔⛔ breaker open, web past its timeout, tier failing: web is asked ONCE and the 503 comes at the web timeout", async () => {
  for (const [name, tier, timeoutMs] of [["tier 502", { ms: 5, status: 502 }, 2000], ["tier refused", { ms: 5, fail: true }, 2000],
                                         ["tier hangs", { ms: 5000 }, 150]]) {
    const br = makeTierBreaker(clock().now);
    br.open("web-fallback");
    const f = fakeFetch({ tier, web: { ms: 5000 } });
    const t0 = Date.now();
    const res = await routeToTier(f.fn, T, W, GET, { hedgeMs: 40, timeoutMs, breaker: br, probeMs: 30, webTimeoutMs: 120 });
    const took = Date.now() - t0;
    assert.equal(res.status, 503, name);
    assert.equal(res.headers.get("X-Bars-Shed"), "edge-timeout", name);
    assert.equal(whoCount(f, "web"), 1, name + ": web asked " + whoCount(f, "web") + " times");
    assert.ok(whoCount(f, "tier") <= 2, name + ": tier asked " + whoCount(f, "tier") + " times");
    assert.ok(took < 120 + timeoutMs + 300, `${name}: served after ${took} ms`);
  }
});

test("⛔ breaker open, web sheds, tier failing: web's own 503 is handed over and web is asked ONCE", async () => {
  const br = makeTierBreaker(clock().now);
  br.open("web-fallback");
  const f = fakeFetch({ tier: { ms: 5, status: 502 }, web: { ms: 5, ...WEB_BUSY } });
  const res = await routeToTier(f.fn, T, W, GET, { hedgeMs: 40, breaker: br, probeMs: 30 });
  assert.equal(res.status, 503);
  assert.equal(res.headers.get("X-Bars-Shed"), "web-busy");
  assert.equal(res.headers.get("Retry-After"), "2");
  assert.equal((await res.json()).who, "web");
  assert.equal(whoCount(f, "web"), 1);
});

test("⭐ breaker open, web sheds, tier alive: the tier answers, web is asked ONCE, and the breaker closes", async () => {
  const br = makeTierBreaker(clock().now);
  br.open("web-fallback");
  const f = fakeFetch({ tier: { ms: 120 }, web: { ms: 5, ...WEB_BUSY } });
  const res = await routeToTier(f.fn, T, W, GET, { hedgeMs: 40, breaker: br, probeMs: 30 });
  assert.equal(res.headers.get("X-Bars-Edge"), "tier");
  assert.equal((await res.json()).who, "tier");
  assert.equal(whoCount(f, "web"), 1, "web asked again by the hedge");
  assert.equal(br.isOpen(), false, "a tier that answered left the isolate's reads going to web first");
});
