// ⚡ (2026-12-02, cloud rig 46990435020: ~153 ms per timeframe press in the chart library's frames, most of it AFTER the
// press showed) A PASS THAT CHANGES NOTHING ASKS THE LIBRARY FOR NOTHING. StockChart's updateChart re-applied the chart's
// whole option set on every pass, 'noop' passes included, and `applyOptions` is a FULL invalidation in lightweight-charts:
// every pane, both axes and the axis-width measure redrawn in the next frame, on the shown chart and on every hidden
// double-buffer layer that re-rendered. It is now applied only when an option it names differs from what the LIBRARY's
// `options()` holds: never what this chart applied last, so an option the member or the library changed since (a
// price-axis drag's autoscale-off, a crosshair toggle) is put back exactly as the unconditional apply did.
// ⛔ BUT `options()` IS NOT THE LIVE STATE FOR EVERY KEY (review of #3787). The time scale's `rightOffset` and `barSpacing`
// answer the LAST-APPLIED values: a scroll or a zoom moves only the library's private offset and spacing, so a re-apply that
// snaps the view back would compare equal and do nothing. Those keys always apply when named (`UNREFLECTED`, below), and so
// does a price scale's standalone `{ autoScale: true }` (a KICK: it re-fits the range even when autoscale is already on).

/** A plain object or array (compared by content); anything else (a function, an element, an Image) by identity. */
function plain(v) {
  if (v === null || typeof v !== 'object') return false
  if (Array.isArray(v)) return true
  const p = Object.getPrototypeOf(v)
  return p === Object.prototype || p === null
}

/**
 * Does `held` (the library's current options) already carry every value `want` names?
 * - `undefined` in `want` names nothing (the library's merge skips it);
 * - a boolean where the library keeps an object (`handleScroll: false` -> `{ mouseWheel: false, ... }`) is covered when
 *   every leaf of that object is that boolean;
 * - arrays compare element by element, plain objects key by key (only `want`'s keys), the rest by identity.
 */
export function optionsCovered(held, want) {
  if (want === undefined) return true
  if (typeof want === 'boolean' && plain(held) && !Array.isArray(held)) {
    const leaves = Object.values(held)
    return leaves.length > 0 && leaves.every((x) => optionsCovered(x, want))
  }
  if (Array.isArray(want)) {
    return Array.isArray(held) && held.length === want.length && want.every((x, i) => optionsCovered(held[i], x))
  }
  if (plain(want)) {
    if (!plain(held) || Array.isArray(held)) return false
    for (const k of Object.keys(want)) if (!optionsCovered(held[k], want[k])) return false
    return true
  }
  return Object.is(held, want)
}

/** A snapshot for an equality check that a caller mutating its object in place cannot fool: plain data copied deeply,
 *  anything else kept by identity. */
export function snapshotOf(v) {
  if (Array.isArray(v)) return v.map(snapshotOf)
  if (plain(v)) { const o = {}; for (const k of Object.keys(v)) o[k] = snapshotOf(v[k]); return o }
  return v
}

/** Deep equality of two snapshots (plain data by content, functions by identity; `undefined` keys count). Any other
 *  object (an Image, a Map, a class instance) is never "the same": it can change in place and a snapshot cannot hold it,
 *  so it always counts as a change. */
export function sameSnapshot(a, b) {
  if (a !== null && typeof a === 'object' && !plain(a)) return false
  if (Object.is(a, b)) return true
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => sameSnapshot(x, b[i]))
  if (plain(a) && plain(b) && !Array.isArray(b)) {
    const ka = Object.keys(a); const kb = Object.keys(b)
    return ka.length === kb.length && ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && sameSnapshot(a[k], b[k]))
  }
  return false
}

/** Time-scale options whose `options()` answer is the last-applied value, not the view (a scroll / zoom moves neither). */
export const UNREFLECTED_TIME_SCALE = Object.freeze(['rightOffset', 'barSpacing'])
/** Does this patch name something that must always apply: a time-scale key `options()` does not reflect (`timeScale:
 *  true` when the patch is the time scale's own, else under `.timeScale`), or a price scale's autoscale kick? */
export function mustApply(opts, { timeScale = false, priceScale = false } = {}) {
  if (!opts || typeof opts !== 'object') return false
  const ts = timeScale ? opts : opts.timeScale
  if (ts && typeof ts === 'object' && UNREFLECTED_TIME_SCALE.some((k) => ts[k] !== undefined)) return true
  // the KICK: a patch that names nothing but `autoScale: true` (a price scale's re-fit), never a full scale configuration
  // that happens to carry it (the volume scale's, every pass: compared as any other)
  if (priceScale && opts.autoScale === true && Object.keys(opts).every((k) => k === 'autoScale' || opts[k] === undefined)) return true
  return false
}

/** `target.applyOptions(opts)` unless `target.options()` already holds every value `opts` names (a series, a price
 *  scale, the time scale). Returns whether it applied. A read that fails applies; so does a patch `mustApply` names
 *  (`kind`: { timeScale } / { priceScale }). */
export function applyChangedOptions(target, opts, kind = {}) {
  if (!target || !opts) return false
  if (mustApply(opts, kind)) { target.applyOptions(opts); return true }
  let held = null
  try { held = typeof target.options === 'function' ? target.options() : null } catch { held = null }
  if (held && optionsCovered(held, opts)) return false
  target.applyOptions(opts)
  return true
}

/** Is `item` (a series point about to be handed) already the library's row `held`? The two must name the SAME keys
 *  (both ways: a point handed as `{ time }` turns a held value into whitespace, and a point that drops a per-bar `color`
 *  takes the series colour back; review of #3787), and every value must match: numbers within a relative 1e-12 (the same
 *  average summed in another order differs in its last bits and draws the same pixel), everything else as optionsCovered. */
export function pointCovered(held, item) {
  if (!held || !item || typeof item !== 'object') return false
  const named = (o) => Object.keys(o).filter((k) => o[k] !== undefined).sort()
  const kh = named(held); const ki = named(item)
  if (kh.length !== ki.length || kh.some((k, i) => k !== ki[i])) return false
  for (const k of ki) {
    const a = held[k]; const b = item[k]
    if (typeof a === 'number' && typeof b === 'number') {
      if (!(a === b || Math.abs(a - b) <= 1e-12 * Math.max(1, Math.abs(a), Math.abs(b)))) return false
    } else if (!optionsCovered(a, b)) return false
  }
  return true
}

/** What a primitive was last handed, per name, so a setter handed the same value again asks the chart for no frame
 *  (a primitive's `requestUpdate` invalidates the whole chart). `same(name, value)` answers whether `value` equals what
 *  `name` was last handed and records it when it does not; `samePatch(patch)` does that for every key of an options
 *  patch. Values are snapshots (snapshotOf), so a caller that mutates its object in place is still seen as a change. */
export function handedMemo() {
  const handed = new Map()
  const same = (name, value) => {
    const s = snapshotOf(value)
    if (handed.has(name) && sameSnapshot(handed.get(name), s)) return true
    handed.set(name, s)
    return false
  }
  return {
    same,
    samePatch(patch) {
      const ks = Object.keys(patch || {})
      let all = ks.length > 0
      for (const k of ks) if (!same(`opt:${k}`, patch[k])) all = false
      return all
    },
  }
}
