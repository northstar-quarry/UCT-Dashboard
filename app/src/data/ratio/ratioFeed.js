// app/src/data/ratio/ratioFeed.js — one ratio chart's data: its legs' BarStore keys, combined, LIVE.
//
// ⭐ THE LEGS ARE ORDINARY CHART KEYS. Each is subscribed exactly as a chart of that symbol would be (the saved copy, the
// server's answer, the deep history, the push stream with its tick fallback, the repairs), so a ratio is as live and as
// deep as its legs and needs no request, stream or server door of its own. This file only listens:
//   * a leg's BASE change (a closed bar, a new bucket, more history) -> every candle again -> `base` listeners;
//   * a leg's DEVELOPING change (any tick of any leg) -> the forming candle alone -> `dev` listeners.
// Changes of one task are one recompute (a microtask).
//
// ⭐ INSTANT WHEN THE LEGS ARE HELD. `getState()` before `start()` combines what the store holds in that very call, so the
// render that switches to a ratio already has its candles (hooks/useSymbolHandoff shows it only once the legs paint).
// A combined series is filed under the legs' snapshots it came from: a revisit combines nothing.
//
// ⭐ ONE FIRST PAINT. Nothing is handed over until every leg has rows that cover a view or its deep history has settled, or
// READY_MAX_MS passed with rows in every leg: never a stub that grows under the member.

/* global WeakRef */
import { legacyBars, newestBarIsFormingOf } from '../barStore/adapter'
import { COVER_ROWS } from '../barStore/coverRows'
import { STATUS, isDateTf, parseKey } from '../barStore/types'
import { combineRows, ratioDeveloping } from './combine'

export const READY_MAX_MS = 2500
/** Older than this behind the new bucket, the rows on screen are another session's: no live candle beside them. */
const GAP_MAX_S = 8 * 3600
const MEMO_MAX = 16
const LIVE = new Set([STATUS.CONTEXT, STATUS.CURRENT, STATUS.UPDATING])
const EMPTY = Object.freeze({ bars: null, baseRev: 0, forming: null, error: null, missing: null, dev: null })

const _memo = new Map()   // `${view}` -> { snaps, live, bars, lasts }: the newest combination of each view
/** @internal */
export const _resetRatioFeedForTests = () => _memo.clear()

const memoKeyOf = (ratio, keys, view) => `${ratio.symbol}|${keys.join(',')}|${view || ''}`

/** The same candles in another array? (a leg's answer restates rows it already held: a stamp moved, no price did) */
function sameCandles(a, b) {
  if (a === b) return true
  if (!a || a.length !== b.length) return false
  for (let i = a.length - 1; i >= 0; i--) {
    const x = a[i], y = b[i]
    if (x.t !== y.t || x.o !== y.o || x.h !== y.h || x.l !== y.l || x.c !== y.c || x.v !== y.v) return false
  }
  return true
}

/** The legs' rows `bases` hold, as the ratio's candles: filed, so the same rows are combined once whoever asks. */
function combineHeld(memoKey, { ratio, resample, dated }, bases, live) {
  const hit = _memo.get(memoKey)
  if (hit && hit.snaps.every((s, i) => s.deref() === bases[i]) && hit.live.every((l, i) => l === live[i])) {
    _memo.delete(memoKey); _memo.set(memoKey, hit)
    return hit
  }
  const rows = bases.map((s) => { const r = legacyBars(s) || []; return r.length && resample ? resample(r) : r })
  const made = combineRows(rows, ratio.evaluate, { intraday: !dated, live })
  // (unchanged candles keep their ARRAY: the chart draws again, and a hidden one is refused a flip, on a new one only)
  const out = { snaps: bases.map((s) => new WeakRef(s)), live, bars: sameCandles(hit?.bars, made) ? hit.bars : made,
    lasts: rows.map((r) => r[r.length - 1] ?? null) }
  _memo.delete(memoKey)
  _memo.set(memoKey, out)
  if (_memo.size > MEMO_MAX) _memo.delete(_memo.keys().next().value)
  return out
}

/** The candles a chart reading `{ ratio, keys, view, resample }` would draw now, or null while a leg holds no row. */
export function ratioBarsNow(store, { ratio, keys, view = '', resample = null }) {
  if (!keys.every((k) => store.registry.has(k))) return null
  const snaps = keys.map((k) => store.getSnapshot(k))
  if (!snaps.every((s) => s.bars.length > 0)) return null
  const c = combineHeld(memoKeyOf(ratio, keys, view), { ratio, resample, dated: isDateTf(parseKey(keys[0])?.tf) },
    keys.map((k) => store.getBaseSnapshot(k)), snaps.map((s) => LIVE.has(s.status)))
  return c.bars.length ? c.bars : null
}

/** Is leg `key` enough to draw a whole first view? The one readiness rule, the handoff's too (hooks/useSymbolHandoff). */
function legPaints(store, key, s, need) {
  if (!LIVE.has(s.status) || !s.bars.length) return false
  if (s.bars.length >= need) return true
  return !(isDateTf(parseKey(key)?.tf) ? store.deepPending?.(key) : store.lakePending?.(key))
}

/**
 * @param {object} o
 * @param {object} o.store      the BarStore (data/barStore)
 * @param {{symbol:string, legs:string[], evaluate:Function}} o.ratio   lib/ratioSymbol parseRatio
 * @param {string[]} o.keys     one store key per leg, in leg order
 * @param {'rth'|'eth'} [o.session]
 * @param {number} [o.depth]
 * @param {number} [o.fullDepth]  D / W / M: the whole history's row count
 * @param {number} [o.need]       rows a first view draws
 * @param {string} [o.view]       names the custom timeframe in the memo
 * @param {(rows:Array) => Array} [o.resample]   a custom timeframe, from the key's native rows
 * @param {(snap, base) => (object|null)} o.developing  a leg's forming candle in this view (useBarSnapshotBars viewDevelopingOf)
 * @param {boolean} [o.frozen]    a replay: no live candle
 */
export function createRatioFeed({ store, ratio, keys, session = 'rth', depth = 0, fullDepth = 0, need = COVER_ROWS, view = '',
  resample = null, developing, frozen = false,
  setTimer = (f, ms) => setTimeout(f, ms), clearTimer = (h) => clearTimeout(h), defer = (f) => queueMicrotask(f) }) {
  const dated = isDateTf(parseKey(keys[0])?.tf)
  const unique = [...new Set(keys)]
  const memoKey = memoKeyOf(ratio, keys, view)
  const listeners = { base: new Set(), dev: new Set() }
  let state = EMPTY
  let lasts = null          // each leg's newest row in this view, of the base on screen
  let devRev = 0
  let ready = false
  let expired = false
  let started = false
  let looked = false
  let baseDirty = false
  let devDirty = false
  let queued = false
  let offs = []
  let timer = null

  const tell = (k) => { for (const f of [...listeners[k]]) { try { f() } catch { /* one listener never stops another */ } } }
  const snapsNow = () => keys.map((k) => store.getSnapshot(k))

  /** Every candle again. Returns whether the state changed. */
  function base() {
    const snaps = snapsNow()
    const gone = snaps.findIndex((s) => s.status === STATUS.UNAVAILABLE && !s.bars.length && !s.developing)
    if (gone >= 0) {
      state = { ...EMPTY, baseRev: state.baseRev + 1, error: 'no_data', missing: ratio.legs[gone] }
      return true
    }
    const held = snaps.every((s) => s.bars.length > 0)
    if (!ready) {
      ready = held && (expired || snaps.every((s, i) => legPaints(store, keys[i], s, need)))
      if (!ready) {
        const failed = expired ? snaps.find((s) => s.error && !s.bars.length) : null
        const error = failed ? 'failed' : null
        if (error === state.error) return false
        state = { ...state, error }
        return true
      }
    }
    if (!held) return false                             // a leg reset under the chart: the candles on screen stay
    const bases = keys.map((k) => store.getBaseSnapshot(k))
    const c = combineHeld(memoKey, { ratio, resample, dated }, bases, snaps.map((s) => LIVE.has(s.status)))
    const flags = snaps.map(newestBarIsFormingOf)
    // any leg's newest candle still forming: so is the ratio's. Closed only when every leg says closed.
    const forming = flags.includes(true) ? true : flags.every((f) => f === false) ? false : null
    const bars = c.bars.length ? c.bars : null
    lasts = c.lasts
    const changed = bars !== state.bars || forming !== state.forming
    // (nothing changed: the SAME state object, or every listener that compares it would render the chart again)
    if (changed || state.error || state.missing) state = { bars, forming, baseRev: changed ? state.baseRev + 1 : state.baseRev, error: bars ? null : 'no_overlap', missing: null, dev: state.dev }
    state.dev = dev(snaps)
    return changed
  }

  function dev(snaps = snapsNow()) {
    const rows = state.bars
    if (!rows || frozen) return null
    const d = ratioDeveloping(snaps.map((s, i) => (
      { dev: developing(s, store.getBaseSnapshot(keys[i])), last: lasts[i], live: LIVE.has(s.status) })), ratio.evaluate, { intraday: !dated })
    const tail = rows[rows.length - 1].t
    if (!d || d.t < tail || (!dated && d.t - tail > GAP_MAX_S)) return null
    return { ...d, devRev: ++devRev }
  }

  function flush() {
    queued = false
    if (!started) return
    if (baseDirty) {
      baseDirty = devDirty = false
      if (base()) tell('base')
      tell('dev')
      return
    }
    if (!devDirty) return
    devDirty = false
    if (!state.bars) return
    state.dev = dev()                                   // (not a new state: a tick is no render)
    tell('dev')
  }
  const queue = () => { if (!queued) { queued = true; defer(flush) } }
  const baseChanged = () => { baseDirty = true; queue() }
  const devChanged = () => { devDirty = true; queue() }

  return {
    getState() {
      if (!started && !looked) { looked = true; base() }
      return state
    },
    subscribe(cb) { listeners.base.add(cb); return () => listeners.base.delete(cb) },
    subscribeDev(cb) { listeners.dev.add(cb); return () => listeners.dev.delete(cb) },
    start() {
      if (started) return
      started = true
      for (const k of unique) {
        offs.push(store.subscribe(k, baseChanged, { depth, session, priority: 'visible', wake: 'base' }))
        offs.push(store.subscribeDeveloping(k, devChanged))
        // (a depth that settled with no new row wakes nobody else)
        const settled = store.network?.subscribeSettled?.(k, () => { if (!ready) baseChanged() })
        if (settled) offs.push(settled)
        if (dated) {
          // the whole history, as the chart of a short first paint asks it (useBarSnapshotBars `_askDeepKey`)
          store.deepPrime?.(k, { priority: 'visible', want: true })?.catch?.(() => {})
          if (fullDepth) store.network?.fetchOnce?.(k, { priority: 'visible', depth: fullDepth })?.catch?.(() => {})
        } else store.lakeSeed?.(k, { awaited: true })?.catch?.(() => {})
      }
      if (!ready) timer = setTimer(() => { expired = true; if (!ready) baseChanged() }, READY_MAX_MS)
      baseChanged()
    },
    stop() {
      started = false
      clearTimer(timer)
      for (const f of offs.splice(0)) { try { f() } catch { /* already gone */ } }
    },
    /** Ask every leg again now (the member's Retry). */
    retry() { for (const k of unique) { try { store.network.kick(k, { again: true }) } catch { /* not started */ } } },
    /** Intraday: the next older window of every leg (the view came near its left edge). */
    loadOlder() { return Promise.allSettled(unique.map((k) => store.scrollBack?.(k, { priority: 'urgent', session }))) },
  }
}
