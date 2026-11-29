/**
 * The edge reader of the per-write contract stamp (contract.js) against the Python reference (api/services/
 * contract_stamp.py `fold`), on the cases tests/test_contract_stamp.py writes. Exact or unknown: never a guess.
 * Run: node --test   (from edge/bars-edge-router/)
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { foldContract, createContractReader } from "./contract.js";

const FIX = JSON.parse(readFileSync(new URL("./__fixtures__/contract_stamp.json", import.meta.url), "utf8"));

for (const c of FIX.cases) {
  test(`fold: ${c.name} equals the Python reference`, async () => {
    const got = await foldContract(c.head, async (s) => c.objects[String(s)] || null);
    assert.deepEqual(got, c.expected);
  });
}

test("the fixture holds a real stamp and an unknown one", () => {
  assert.ok(FIX.cases.find((c) => c.name === "whole").expected);
  assert.equal(FIX.cases.find((c) => c.name === "gap").expected, null);
});

function reader(c, { clock = { t: 0 }, objects = c.objects, head = c.head } = {}) {
  const asked = [];
  const r = createContractReader({
    fetchHead: async () => head,
    fetchObject: async (s) => { asked.push(s); return objects[String(s)] || null; },
    now: () => clock.t,
  });
  return { r, asked, clock };
}

test("contractOf answers the folded values for a stamped series, null for an unknown one", async () => {
  const c = FIX.cases.find((x) => x.name === "whole");
  const { r } = reader(c);
  const [key, row] = Object.entries(c.expected)[0];
  const [sym, tf] = key.split(":");
  const got = await r.contractOf(sym, tf);
  assert.equal(got.rev, row[0]);
  assert.equal(got.history_rev, row[1]);
  assert.equal(await r.contractOf("NOPE", "D"), null);
});

test("⛔ a GAP answers null for EVERY series (never the last good value)", async () => {
  const c = FIX.cases.find((x) => x.name === "gap");
  const { r } = reader(c);
  const key = Object.keys(FIX.cases[0].expected)[0];
  const [sym, tf] = key.split(":");
  assert.equal(await r.contractOf(sym, tf), null);
});

test("the head is re-read at most every TTL, and a new delta is applied incrementally", async () => {
  const c = FIX.cases.find((x) => x.name === "whole");
  const seqs = Object.keys(c.objects).map(Number).sort((a, b) => a - b);
  const last = seqs[seqs.length - 1];
  const partial = { ...c.head, seq: last - 1 };
  const clock = { t: 0 };
  let head = partial;
  const asked = [];
  const r = createContractReader({
    fetchHead: async () => head, fetchObject: async (s) => { asked.push(s); return c.objects[String(s)] || null; },
    now: () => clock.t,
  });
  const [sym, tf] = Object.keys(c.expected)[0].split(":");
  await r.contractOf(sym, tf);
  head = c.head;
  const before = asked.length;
  clock.t += 500;                                       // inside the TTL: no re-read
  await r.contractOf(sym, tf);
  assert.equal(asked.length, before);
  clock.t += 2000;
  await r.contractOf(sym, tf);
  assert.deepEqual(asked.slice(before), [last], "only the one new object was read");
  assert.deepEqual(r._state().series, c.expected);
});

test("⛔ a later gap during incremental reading turns the stamp UNKNOWN, then recovers at a full", async () => {
  const c = FIX.cases.find((x) => x.name === "whole");
  const seqs = Object.keys(c.objects).map(Number).sort((a, b) => a - b);
  const last = seqs[seqs.length - 1];
  const clock = { t: 0 };
  let head = { ...c.head, seq: last - 2 };
  let objects = { ...c.objects };
  const r = createContractReader({ fetchHead: async () => head, fetchObject: async (s) => objects[String(s)] || null,
                                   now: () => clock.t });
  const [sym, tf] = Object.keys(c.expected)[0].split(":");
  assert.ok(await r.contractOf(sym, tf));
  delete objects[String(last - 1)];
  head = c.head;
  clock.t += 3000;
  assert.equal(await r.contractOf(sym, tf), null);
  objects = { ...c.objects };                           // a full (or the missing object) is back
  clock.t += 3000;
  assert.ok(await r.contractOf(sym, tf));
});

test("⛔ a NEWER full that cannot be read makes the stamp UNKNOWN (the old state is never kept)", async () => {
  const c = FIX.cases.find((x) => x.name === "whole");
  const clock = { t: 0 };
  let head = c.head;
  const r = createContractReader({ fetchHead: async () => head, fetchObject: async (s) => c.objects[String(s)] || null,
                                   now: () => clock.t });
  const [sym, tf] = Object.keys(c.expected)[0].split(":");
  assert.ok(await r.contractOf(sym, tf));
  head = { ...c.head, seq: c.head.seq + 5, full_seq: c.head.seq + 5 };   // a restart's new full, not readable yet
  clock.t += 3000;
  assert.equal(await r.contractOf(sym, tf), null);
});


test("⛔ a head OLDER than 5 s is unknown, in the fold and in the reader (a stopped publisher)", async () => {
  const c = FIX.cases.find((x) => x.name === "whole");
  const at = c.head.at_ms;
  const get = async (s) => c.objects[String(s)] || null;
  assert.ok(await foldContract(c.head, get, { now: at + 4000 }));
  assert.equal(await foldContract(c.head, get, { now: at + 6000 }), null);
  const clock = { t: at + 1000 };
  const r = createContractReader({ fetchHead: async () => c.head, fetchObject: get, now: () => clock.t });
  const [sym, tf] = Object.keys(c.expected)[0].split(":");
  assert.ok(await r.contractOf(sym, tf));
  clock.t = at + 6000;                                    // the head never advanced: the publisher stopped
  assert.equal(await r.contractOf(sym, tf), null);
});

test("the stamp carries the changed-from pair; a row from an older publisher reads it as unknown (null)", async () => {
  const head = { v: 1, seq: 1, full_seq: 1, at_ms: 0 };
  const objects = {
    1: { v: 1, seq: 1, prev_seq: 0, kind: "full", at_ms: 0,
         series: { "AAA:5": [9, 8, null, null, null, 1795300200, 7], "OLD:5": [9, 8, null, null, null] } },
  };
  const r = createContractReader({
    fetchHead: async () => head, fetchObject: async (s) => objects[String(s)] || null, now: () => 0,
  });
  const a = await r.contractOf("AAA", "5");
  assert.equal(a.history_changed_from, 1795300200);
  assert.equal(a.history_changed_since, 7);
  const old = await r.contractOf("OLD", "5");
  assert.equal(old.history_changed_from, null);       // unknown, never "nothing changed"
  assert.equal(old.history_changed_since, null);
  assert.equal(old.rev, 9);
});
