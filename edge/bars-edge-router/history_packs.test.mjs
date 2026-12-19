/**
 * /api/hist/v1/packs/ (history.js "THE LAKE'S PERIOD PACKS, WHOLE", DT1): the desktop lake mirror's download door.
 * Through the real Worker entry point, against a stand-in R2 bucket with list / head / ranged get / onlyIf.
 *
 * Run: node --test   (from edge/bars-edge-router/)
 */
import test from "node:test";
import assert from "node:assert/strict";

import worker from "./worker.js";
import { parsePacksPath, parseRange, parseHistoryPath, PACK_LIST_MAX, BULK_INDEX_KEY } from "./history.js";

const SECRET = "test-edge-secret";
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

const bytes = (n, seed = 1) => { const b = new Uint8Array(n); for (let i = 0; i < n; i++) b[i] = (i * 31 + seed) & 0xff; return b; };

function bucket(objects, { prefix = "", pageSize = 1000 } = {}) {
  const store = new Map(Object.entries(objects).map(([k, v]) => [prefix + k, { data: v, etag: `e-${k}-${v.length}` }]));
  const asked = [];
  return {
    store, asked,
    async list({ prefix: p, cursor, limit }) {
      asked.push(`list ${p} ${cursor || ""}`);
      const keys = [...store.keys()].filter((k) => k.startsWith(p)).sort();
      const from = cursor ? Number(cursor) : 0;
      const n = Math.min(limit, pageSize);
      const page = keys.slice(from, from + n);
      return {
        objects: page.map((k) => ({ key: k, size: store.get(k).data.length, etag: store.get(k).etag, uploaded: new Date(1_797_000_000_000) })),
        truncated: from + n < keys.length, cursor: String(from + n),
      };
    },
    async head(key) {
      asked.push(`head ${key}`);
      const o = store.get(key);
      return o ? { size: o.data.length, etag: o.etag, httpEtag: `"${o.etag}"` } : null;
    },
    async get(key, opts = {}) {
      asked.push(`get ${key}@${opts.range ? `${opts.range.offset}+${opts.range.length}` : "all"}`);
      const o = store.get(key);
      if (!o) return null;
      if (opts.onlyIf && opts.onlyIf.etagMatches !== o.etag) return { size: o.data.length, etag: o.etag };   // no body
      const v = opts.range ? o.data.subarray(opts.range.offset, opts.range.offset + opts.range.length) : o.data;
      return { size: o.data.length, etag: o.etag, body: new Blob([v]).stream() };
    },
  };
}

const PACKS = {
  "packs/60/2003.pack": bytes(300, 1),
  "packs/60/2026.pack": bytes(5000, 2),
  "packs/60/2025.pack": bytes(4000, 3),
  "packs/60/notes.txt": bytes(10, 4),
  "packs/60/2026.pack.tmp": bytes(10, 5),
  "packs/60e/2026.pack": bytes(100, 6),
  "packs/1/2026-11.pack": bytes(700, 7),
};

async function ask(path, { env, cookie = true, headers = {}, method = "GET" } = {}) {
  const h = { ...headers };
  if (cookie) h.cookie = `uct_session=abc; uct_chart_edge=${await mint()}`;
  const realFetch = globalThis.fetch;
  const origins = [];
  globalThis.fetch = async (input) => { origins.push(String(input.url || input)); return new Response("origin"); };
  try {
    const res = await worker.fetch(new Request("https://uctintelligence.com" + path, { method, headers: h }), env);
    return { res, origins };
  } finally {
    globalThis.fetch = realFetch;
  }
}
const onEnv = (b = bucket(PACKS), extra = {}) => ({ CHART_EDGE_SECRET: SECRET, HISTORY: b, HIST_PACKS: "1", ...extra });

test("OFF unless HIST_PACKS is '1': 404 before entitlement or the bucket", async () => {
  for (const flag of [undefined, "0", "", "true", 1]) {
    const b = bucket(PACKS);
    const env = { CHART_EDGE_SECRET: SECRET, HISTORY: b, ...(flag === undefined ? {} : { HIST_PACKS: flag }) };
    for (const p of ["/api/hist/v1/packs/60.json", "/api/hist/v1/packs/60/2026.pack"]) {
      const { res, origins } = await ask(p, { env, cookie: false });
      assert.equal(res.status, 404, `${p} flag=${flag}`);
      assert.deepEqual(origins, []);
    }
    assert.deepEqual(b.asked, [], `flag=${flag}: the bucket is never asked`);
  }
});

test("on: an unentitled caller gets 401 and the bucket is not asked", async () => {
  const b = bucket(PACKS);
  const { res } = await ask("/api/hist/v1/packs/60/2026.pack", { env: onEnv(b), cookie: false });
  assert.equal(res.status, 401);
  assert.deepEqual(b.asked, []);
});

test("the list: only <period>.pack names valid for the series, sorted, with size and etag, never cached", async () => {
  const { res } = await ask("/api/hist/v1/packs/60.json", { env: onEnv() });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "private, no-store");
  const doc = await res.json();
  assert.equal(doc.series, "60");
  assert.deepEqual(doc.packs.map((p) => p.period), ["2003", "2025", "2026"]);
  assert.deepEqual(doc.packs.map((p) => p.bytes), [300, 4000, 5000]);
  assert.equal(doc.packs[2].etag, "e-packs/60/2026.pack-5000");
  assert.equal(typeof doc.packs[0].uploaded, "number");
  const e = await (await ask("/api/hist/v1/packs/60e.json", { env: onEnv() })).res.json();
  assert.deepEqual(e.packs.map((p) => p.period), ["2026"], "60e is its own prefix: 60's packs are not 60e's");
});

test("the list follows R2's pages (a truncated listing is read on)", async () => {
  const many = {};
  for (let y = 2003; y <= 2026; y++) many[`packs/15/${y}.pack`] = bytes(10, y);
  const b = bucket(many, { pageSize: 5 });
  const doc = await (await ask("/api/hist/v1/packs/15.json", { env: onEnv(b) })).res.json();
  assert.equal(doc.packs.length, 24);
  assert.ok(b.asked.filter((a) => a.startsWith("list")).length >= 5);
  assert.ok(PACK_LIST_MAX >= 24 * 12, "a whole 1m history (~280 months) fits the list");
});

test("a whole pack: 200, the exact bytes, length, etag, ranges accepted, never cached", async () => {
  const b = bucket(PACKS);
  const { res } = await ask("/api/hist/v1/packs/60/2026.pack", { env: onEnv(b) });
  assert.equal(res.status, 200);
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()), PACKS["packs/60/2026.pack"]);
  assert.equal(res.headers.get("content-length"), "5000");
  assert.equal(res.headers.get("etag"), '"e-packs/60/2026.pack-5000"');
  assert.equal(res.headers.get("accept-ranges"), "bytes");
  assert.equal(res.headers.get("cache-control"), "private, no-store");
  assert.ok(b.asked.includes("get packs/60/2026.pack@0+5000"));
});

test("a range: 206 with the exact slice (resume), an open range to the end, 416 past it", async () => {
  const full = PACKS["packs/60/2026.pack"];
  const r1 = (await ask("/api/hist/v1/packs/60/2026.pack", { env: onEnv(), headers: { range: "bytes=100-199" } })).res;
  assert.equal(r1.status, 206);
  assert.equal(r1.headers.get("content-range"), "bytes 100-199/5000");
  assert.deepEqual(new Uint8Array(await r1.arrayBuffer()), full.subarray(100, 200));
  const r2 = (await ask("/api/hist/v1/packs/60/2026.pack", { env: onEnv(), headers: { range: "bytes=4990-" } })).res;
  assert.equal(r2.status, 206);
  assert.deepEqual(new Uint8Array(await r2.arrayBuffer()), full.subarray(4990));
  const r3 = (await ask("/api/hist/v1/packs/60/2026.pack", { env: onEnv(), headers: { range: "bytes=4990-99999" } })).res;
  assert.equal(r3.headers.get("content-range"), "bytes 4990-4999/5000");
  const r4 = (await ask("/api/hist/v1/packs/60/2026.pack", { env: onEnv(), headers: { range: "bytes=5000-" } })).res;
  assert.equal(r4.status, 416);
  assert.equal(r4.headers.get("content-range"), "bytes */5000");
});

test("a pack replaced between head and get is never stitched: 503, ask again", async () => {
  const b = bucket(PACKS);
  const realGet = b.get.bind(b);
  b.get = async (key, opts) => {   // the object changes after head answered
    b.store.get(key).etag = "e-new";
    return realGet(key, opts);
  };
  const { res } = await ask("/api/hist/v1/packs/60/2026.pack", { env: onEnv(b), headers: { range: "bytes=0-9" } });
  assert.equal(res.status, 503);
  assert.equal((await res.json()).error, "pack_changed");
});

test("missing pack 404; failing bucket 503; HEAD has no body; prefix honoured", async () => {
  assert.equal((await ask("/api/hist/v1/packs/60/1999.pack", { env: onEnv() })).res.status, 404);
  const bad = bucket(PACKS);
  bad.head = async () => { throw new Error("r2 down"); };
  assert.equal((await ask("/api/hist/v1/packs/60/2026.pack", { env: onEnv(bad) })).res.status, 503);
  const h = (await ask("/api/hist/v1/packs/60/2026.pack", { env: onEnv(), method: "HEAD" })).res;
  assert.equal(h.status, 200);
  assert.equal(h.headers.get("content-length"), "5000");
  assert.equal((await h.arrayBuffer()).byteLength, 0);
  const pb = bucket(PACKS, { prefix: "hist/" });
  const viaPrefix = (await ask("/api/hist/v1/packs/60/2026.pack", { env: onEnv(pb, { HISTORY_PREFIX: "hist/" }) })).res;
  assert.equal(viaPrefix.status, 200);
  assert.ok(pb.asked.includes("head hist/packs/60/2026.pack"));
});

test("only the two packs forms parse; the piece/index parser is unchanged by them", () => {
  assert.deepEqual(parsePacksPath("/api/hist/v1/packs/60.json"), { kind: "list", series: "60", prefix: "packs/60/" });
  assert.deepEqual(parsePacksPath("/api/hist/v1/packs/1/2015-01.pack"), { kind: "pack", series: "1", period: "2015-01", key: "packs/1/2015-01.pack" });
  assert.equal(parsePacksPath("/api/hist/v1/packs/5/2015Q4.pack").key, "packs/5/2015Q4.pack");
  for (const p of [
    "/api/hist/v1/packs/7.json", "/api/hist/v1/packs/60", "/api/hist/v1/packs/60/2015-01.pack", "/api/hist/v1/packs/1/2015.pack",
    "/api/hist/v1/packs/5/2015Q5.pack", "/api/hist/v1/packs/60/../2015.pack", "/api/hist/v1/packs/60/2015.pack/x",
    "/api/hist/v1/packs/60/2015.ubh", "/api/hist/v2/packs/60.json", "/api/hist/v1/packs/60%2F2015.pack", "/api/hist/v1/packs/",
  ]) assert.equal(parsePacksPath(p), null, p);
  assert.equal(parseHistoryPath("/api/hist/v1/packs/1/2015-01.pack"), null);
});

test("parseRange: one bytes range or nothing", () => {
  assert.deepEqual(parseRange("bytes=0-9"), { start: 0, end: 9 });
  assert.deepEqual(parseRange("bytes=10-"), { start: 10, end: null });
  for (const r of [null, "", "bytes=9-0", "bytes=-5", "bytes=0-1,5-6", "items=0-9", "bytes=a-b"]) assert.equal(parseRange(r), null, String(r));
});

test("the bulk index: served whole as bytes behind the same flag and entitlement, with its etag", async () => {
  const gz = bytes(900, 9);
  const b = bucket({ ...PACKS, "v1/indexes.json.gz": gz });
  assert.equal(BULK_INDEX_KEY, "v1/indexes.json.gz");
  assert.deepEqual(parsePacksPath("/api/hist/v1/packs/index.json.gz"), { kind: "pack", key: "v1/indexes.json.gz" });
  const { res } = await ask("/api/hist/v1/packs/index.json.gz", { env: onEnv(b) });
  assert.equal(res.status, 200);
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()), gz);
  assert.equal(res.headers.get("etag"), '"e-v1/indexes.json.gz-900"');
  assert.equal(res.headers.get("content-encoding"), null, "the gzip is the payload, never inflated in transit");
  const off = { CHART_EDGE_SECRET: SECRET, HISTORY: bucket({ "v1/indexes.json.gz": gz }) };
  assert.equal((await ask("/api/hist/v1/packs/index.json.gz", { env: off })).res.status, 404);
  assert.equal((await ask("/api/hist/v1/packs/index.json.gz", { env: onEnv(b), cookie: false })).res.status, 401);
});
