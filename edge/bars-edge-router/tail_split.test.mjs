/**
 * tail_split.js against the Python rules (api/services/bars_tail_split.py): every case the Python property test runs,
 * including the refusals, read from __fixtures__/tail_split.json (written by tests/test_bars_tail_split.py, which fails
 * when the file is stale). A stitched answer must BE the full answer, key order included; a refusal must refuse.
 * Run: node --test   (from edge/bars-edge-router/)
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { stitch, closedHalf, withoutSplitFields, SPLIT_FIELDS } from "./tail_split.js";

const FIX = JSON.parse(readFileSync(new URL("./__fixtures__/tail_split.json", import.meta.url), "utf8"));

test("the fixture holds stitches AND refusals (a one-sided file would prove nothing)", () => {
  const ok = FIX.cases.filter((c) => c.expected !== null).length;
  const refused = FIX.cases.filter((c) => c.expected === null).length;
  assert.ok(ok >= 30, `stitched cases: ${ok}`);
  assert.ok(refused >= 5, `refusals: ${refused}`);
});

for (const c of FIX.cases) {
  test(`stitch: ${c.name}`, () => {
    const got = c.closed && c.tail ? stitch(c.closed, c.tail) : null;
    if (c.expected === null) {
      assert.equal(got, null);
      return;
    }
    assert.deepEqual(got, c.expected);
    assert.equal(JSON.stringify(got), JSON.stringify(c.expected), "same keys in the same order");
    for (const k of SPLIT_FIELDS) assert.ok(!(k in got), k);
  });
}

test("closedHalf keeps only the final rows and the identity", () => {
  const c = FIX.cases.find((x) => x.expected !== null && x.closed);
  const p = { ...c.expected, bars: c.closed.rows.concat([{ t: "z", o: 1, h: 1, l: 1, c: 1, v: 1 }]),
              complete_t: c.closed.complete_t, complete_through: c.closed.complete_through,
              history_rev: c.closed.history_rev, adj_basis: c.closed.adj_basis, cache_key: c.closed.cache_key,
              grid: c.closed.grid, session: c.closed.session };
  const h = closedHalf(p);
  assert.deepEqual(h.rows, c.closed.rows.filter((r) => typeof r.t === typeof c.closed.complete_t));
  assert.equal(h.complete_t, c.closed.complete_t);
});

test("closedHalf refuses an answer whose complete_t is not one of its rows, or with nothing final", () => {
  assert.equal(closedHalf({ contract: 1, bars: [{ t: 10 }], complete_t: 11 }), null);
  assert.equal(closedHalf({ contract: 1, bars: [{ t: 10 }], complete_t: null }), null);
  assert.equal(closedHalf({ contract: 1, bars: [{ t: 10 }], complete_t: 10, delta: true }), null);
});

test("withoutSplitFields restores the client's answer exactly (complete_t dropped, order kept)", () => {
  const p = { a: 1, bars: [1], z: 2, complete_t: 5 };
  assert.equal(JSON.stringify(withoutSplitFields(p)), JSON.stringify({ a: 1, bars: [1], z: 2 }));
});

// (2026-12-09, second review of #4378) a field of the tier's answer the halves do not name travels with the tail half into
// the stitched answer: `series_from` (api/routers/bars.py `_stamp_series_from`) reaches the client unchanged
test("a stitched answer keeps the tail half's series_from", () => {
  const c = FIX.cases.find((x) => x.expected !== null && x.closed && x.tail);
  const got = stitch(c.closed, { ...c.tail, series_from: 1765000000 });
  assert.notEqual(got, null);
  assert.equal(got.series_from, 1765000000);
  assert.equal(withoutSplitFields({ ...c.tail, series_from: 1765000000 }).series_from, 1765000000);
});
