/**
 * The per-write CONTRACT STAMP at the edge (2026-11-29): the reader half of api/services/contract_stamp.py.
 * Nothing routes here yet: the consumers (a second-region replica's check, zero-origin off-hours composition) are
 * their own changes (SECOND-REGION-PLAN.md). Same rules as the Python reference `fold`, railed against its cases
 * (__fixtures__/contract_stamp.json, written by tests/test_contract_stamp.py).
 *
 *   contract/v1/head.json        {v: 1, seq, full_seq, at_ms}
 *   contract/v1/s/<seq>.json.gz  {v: 1, seq, prev_seq, kind: "full"|"delta", at_ms, series: {"SYM:tf": [rev,
 *                                 history_rev, verified_through, sealed_through, adj_basis]}}
 *
 * EXACT OR UNKNOWN: a run from head.full_seq to head.seq with any object missing, out of order or mislinked folds to
 * null, and `contractOf` then answers null for every series ("ask the tier"), never the last good value.
 */

/** Positional, as contract_stamp.FIELDS: a new field is appended (a reader that knows fewer reads those it knows). */
export const CONTRACT_FIELDS = ["rev", "history_rev", "verified_through", "sealed_through", "adj_basis",
  "history_changed_from", "history_changed_since"];
/** A head older than this is UNKNOWN (review of #3202): its `at_ms` is the publisher's heartbeat (contract_stamp.py
 *  HEARTBEAT_S), so a stopped publisher reads as "ask the tier", never as a stamp that has silently frozen. */
export const MAX_AGE_MS = 5000;

/** The stamp as of `head`, or null (UNKNOWN). `get(seq)` -> the parsed object or null (may be async).
 *  `now` (ms) given: a head older than `maxAgeMs` is unknown too. */
export async function foldContract(head, get, { now = null, maxAgeMs = MAX_AGE_MS } = {}) {
  if (!head || head.v !== 1) return null;
  if (now != null && (typeof head.at_ms !== "number" || now - head.at_ms > maxAgeMs)) return null;
  const { seq, full_seq: fseq } = head;
  if (!Number.isInteger(seq) || !Number.isInteger(fseq) || fseq < 1 || fseq > seq) return null;
  const base = await get(fseq);
  if (!base || base.kind !== "full" || base.seq !== fseq) return null;
  let state = { ...base.series };
  for (let s = fseq + 1; s <= seq; s++) {
    const o = await get(s);
    if (!o || o.seq !== s || o.prev_seq !== s - 1) return null;
    state = o.kind === "full" ? { ...o.series } : Object.assign(state, o.series);
  }
  return state;
}

/**
 * One isolate's reader: re-reads the head at most every `headTtlMs` and applies only the objects it has not applied.
 * A gap (or a head whose full is newer than what it holds) folds again from the head's full.
 */
export function createContractReader({ fetchHead, fetchObject, now = () => Date.now(), headTtlMs = 2000,
                                       maxAgeMs = MAX_AGE_MS } = {}) {
  let state = null;          // {seq, series} or null
  let headAt = -Infinity;
  let lastHead = null;
  async function refresh() {
    if (now() - headAt < headTtlMs) return;
    headAt = now();
    let head = null;
    try { head = await fetchHead(); } catch (_e) { head = null; }
    lastHead = head;
    if (!head || head.v !== 1 || !Number.isInteger(head.seq)) { state = null; return; }
    if (state && state.seq === head.seq) return;
    if (state && state.seq < head.seq && state.seq >= head.full_seq) {
      const next = { ...state.series };
      for (let s = state.seq + 1; s <= head.seq; s++) {
        let o = null;
        try { o = await fetchObject(s); } catch (_e) { o = null; }
        if (!o || o.seq !== s || o.prev_seq !== s - 1) { state = null; break; }
        if (o.kind === "full") Object.keys(next).forEach((k) => delete next[k]);
        Object.assign(next, o.series);
        if (s === head.seq) { state = { seq: s, series: next }; return; }
      }
    }
    let folded = null;
    try { folded = await foldContract(head, async (s) => { try { return await fetchObject(s); } catch (_e) { return null; } }); }
    catch (_e) { folded = null; }
    state = folded ? { seq: head.seq, series: folded } : null;
  }
  return {
    /** {rev, history_rev, verified_through, sealed_through, adj_basis, age_ms} or null (unknown: ask the tier). */
    async contractOf(sym, tf) {
      await refresh();
      if (!state || !lastHead) return null;
      if (typeof lastHead.at_ms !== "number" || now() - lastHead.at_ms > maxAgeMs) return null;   // a stale head
      const row = state.series[`${String(sym).toUpperCase()}:${tf}`];
      if (!Array.isArray(row)) return null;
      const out = Object.fromEntries(CONTRACT_FIELDS.map((k, i) => [k, row[i] ?? null]));
      out.age_ms = Math.max(0, now() - (lastHead.at_ms || 0));
      return out;
    },
    _state: () => state,
  };
}
