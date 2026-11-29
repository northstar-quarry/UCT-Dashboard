/**
 * The `/api/bars` answer in two halves at the edge (zero-network F, 2026-11-29). The JS copy of
 * api/services/bars_tail_split.py: the SAME rules, railed against the Python cases written to
 * __fixtures__/tail_split.json (tail_split.test.mjs). Read that module's header for the why.
 *
 *   closed half  the final rows (through `complete_t`) + the identity they are valid under; kept for long
 *   tail half    the tier's full answer NOW with the rows at or before `after` removed (+ window_start, window_len)
 *   stitch       closed + tail = the full answer, or null when that cannot be PROVEN (then: the old full read)
 */

export const SPLIT_FIELDS = ["complete_t", "window_start", "window_len", "after"];
export const IDENTITY_FIELDS = ["history_rev", "adj_basis", "cache_key", "grid", "session"];

/** A row key comparable across D/W/M ("YYYY-MM-DD") and intraday (unix s): [kind, value] or null. */
export function rowKey(t) {
  if (typeof t === "string") return [1, t];
  if (typeof t === "number" && Number.isFinite(t)) return [0, Math.trunc(t)];
  return null;
}
function cmp(a, b) {
  if (a[0] !== b[0]) return a[0] - b[0];
  return a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0;
}

export function splittable(p) {
  return !!p && typeof p === "object" && !Array.isArray(p) && Array.isArray(p.bars) && p.bars.length > 0
    && !p.no_data && !p.error && !p.delta && p.contract != null;
}

/** What the edge keeps from a `split=1` answer, or null. */
export function closedHalf(p) {
  if (!splittable(p)) return null;
  const c = p.complete_t;
  const ck = rowKey(c);
  if (!ck) return null;
  const rows = p.bars.filter((r) => r && typeof r === "object" && rowKey(r.t) && cmp(rowKey(r.t), ck) <= 0);
  if (!rows.length || rows[rows.length - 1].t !== c) return null;
  const out = { complete_t: c, complete_through: p.complete_through ?? null, rows };
  for (const k of IDENTITY_FIELDS) out[k] = p[k] === undefined ? null : p[k];
  return out;
}

/** The answer the client gets from a `split=1` answer: the same object without `complete_t`. */
export function withoutSplitFields(p) {
  const out = {};
  for (const [k, v] of Object.entries(p)) if (!SPLIT_FIELDS.includes(k)) out[k] = v;
  return out;
}

/** The full answer from a closed half and a tail half, or null when it cannot be proven equal to it. */
export function stitch(closed, tail) {
  if (!closed || typeof closed !== "object" || !tail || typeof tail !== "object" || Array.isArray(tail)) return null;
  if (!Array.isArray(tail.bars) || tail.no_data || tail.error || tail.delta || tail.contract == null) return null;
  if (tail.after !== closed.complete_t) return null;
  for (const k of IDENTITY_FIELDS) {
    const a = tail[k] === undefined ? null : tail[k];
    const b = closed[k] === undefined ? null : closed[k];
    if (a !== b) return null;
  }
  const tct = tail.complete_through, cct = closed.complete_through;
  if (tct == null || cct == null || Math.trunc(tct) < Math.trunc(cct)) return null;
  const n = tail.window_len;
  const ws = rowKey(tail.window_start);
  if (!Number.isInteger(n) || n <= 0 || !ws) return null;
  const ck = rowKey(closed.complete_t);
  if (!ck || !Array.isArray(closed.rows)) return null;
  let head = [];
  if (cmp(ws, ck) <= 0) {
    head = closed.rows.filter((r) => { const k = rowKey(r && r.t); return k && cmp(ws, k) <= 0 && cmp(k, ck) <= 0; });
  }
  const rows = head.concat(tail.bars);
  // ONE coverage check (a second copy of it could never be proven): the window's first row IS window_start, and the
  // window holds exactly window_len rows. A closed half that starts after the window, or has a hole, fails one of them.
  if (rows.length !== n) return null;
  if (!rows.length || cmp(rowKey(rows[0].t), ws) !== 0) return null;
  const out = {};
  for (const [k, v] of Object.entries(tail)) {
    if (SPLIT_FIELDS.includes(k)) continue;
    out[k] = k === "bars" ? rows : v;
  }
  return out;
}
