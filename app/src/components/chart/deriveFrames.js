// app/src/components/chart/deriveFrames.js
//
// ─── ⭐ THE CHART'S PER-BAR ARRAYS FROM DERIVE-WORKER FRAMES (2026-12-01, A1b; behind `uct.deriveWorker`, default OFF) ──
//
// With the switch on (localStorage `uct.deriveWorker` = '1', and the neighbour frames on), the chart's candles, closes,
// volume and its average are ROW SOURCES over typed frames (data/derive): the same points chartDerived builds, built only
// when read, so the render window's slice builds the 600-1,500 rows the library is handed and nothing else.
//
//   • the chart's memos (useNeighborFrames.deriveOhlcBase / Close / Vol / VolMa) ask `deriveClient.frameNow`: a frame
//     the worker prepared (the next row, in idle time) is a hit; a miss is derived on the page at once, typed (a render
//     never waits on the worker). null (an adjustTime that is not the chart's, a recipe the worker does not derive) keeps
//     the chartDerived path.
//   • the preparer of the rows around the chart (useNeighborFrames.prepareRow) POSTS the frames to the worker
//     (`prepareFrames`: background, the next row ahead urgent, each as a delta over the row's earlier array) instead of
//     deriving the four arrays in idle slices on the page.
//   • a press gives up every background frame asked before it (`deriveClient.noteInput`, on lib/pressClock).
//   • a linked group's member can show a row in the press's task only when the row's frames are ready
//     (`framesReadyFor`: handoffGroups' one-frame rule, the member's `canShowNow`).
//
// ⛔ TWO FRAMES PER ROW, BECAUSE THE CHART DERIVES FROM TWO ARRAYS: the candles and closes from `displayBars` (Heikin-Ashi
// when the chart shows it: a frame of the HA rows is exactly ohlcBaseOf of them), the volume, its average, the HVC set
// and the highest bar from `sessionAppliedBars`. When the two are one array the frames are still two recipes over it.
// ⛔ THE LIVE DAY VOLUME IS NOT IN THE RECIPE. It changes every tick; in the signature it would make every tick a frame
// miss. The frame is derived with no live volume and the live value is applied to the last row when the row source is
// made (rowSource.volRows): the same points volDataOf gives (chartDerived: `dwm && finite && > (b.v || 0)`).

import { deriveWorkerOn, deriveClient } from '../../data/derive/deriveClient'
import { ohlcRows, closeRows, volRows, volMaRows } from '../../data/derive/rowSource'
import { valAt } from '../../data/derive/columns'
import { neighborFramesOn } from './neighborFrames'
import { chartAdjustTime } from './barTime'
import { markLwcSafe } from './renderPlan'
import { onPress } from '../../lib/pressClock'

const CHART_TIME = Object.freeze({ kind: 'chart', tz: 'America/New_York' })
const OFF = Object.freeze({ on: false })

let _forced = null
/** Is the chart deriving its per-bar arrays from frames? (the derive worker's switch AND the neighbour frames) */
export function deriveFramesOn() {
  if (_forced !== null) return _forced
  return neighborFramesOn() && deriveWorkerOn()
}
/** Tests: force the answer (null: read the switches). */
export function __setDeriveFramesForTests(v) { _forced = v === null || v === undefined ? null : !!v }

let _client = null
const client = () => _client || deriveClient()
/** Tests: the derive client the chart uses (null: the page's). */
export function __setDeriveClientForTests(c) { _client = c || null }

const _stats = { ohlc: 0, close: 0, vol: 0, volMa: 0, fallback: 0, prepared: 0, ready: 0, notReady: 0 }
export function deriveFramesStats() { return { ..._stats, client: client().stats() } }

// ─── the recipes, from the chart's own (useNeighborFrames / StockChart `_nfRecipes`) ─────────────────────────────────
const _timeOf = (r) => (r && r.adjustTime === chartAdjustTime ? CHART_TIME : null)
/** The candles' and closes' recipe (over `displayBars`), or null when the chart's times are not the chart time. */
export function priceRecipeOf(r) {
  const time = _timeOf(r)
  if (!time || !r.ohlc || !r.close) return null
  return {
    base: null, session: null, time, heikinAshi: false,
    ohlc: { on: true, sunrise: !!r.ohlc.sunrise },
    close: { on: true, p: r.close.p },
    hvc: OFF, vx: OFF, vol: OFF, volMa: OFF,
  }
}
/** The volume's recipe (over `sessionAppliedBars`), the live volume left out. */
export function volumeRecipeOf(r) {
  const time = _timeOf(r)
  if (!time || !r.vol || !r.vol.p) return null
  const vx = r.vx && r.vx.on ? { on: true, entryDate: r.vx.entryDate ?? null, exitDate: r.vx.exitDate ?? null } : OFF
  const period = r.volMa && r.volMa.on ? r.volMa.period : null
  return {
    base: null, session: null, time, heikinAshi: false,
    ohlc: OFF, close: OFF,
    hvc: { on: !!r.hvcOn }, vx,
    vol: { on: true, p: { ...r.vol.p, liveVol: NaN } },
    volMa: period != null ? { on: true, period } : OFF,
  }
}

// ─── row sources, one per (frame, series): the same array object while the frame is the same ───────────────────────
const _rows = new WeakMap()   // frame -> { ohlc, close, volMa, vol: Map(volLive -> rows) }
const _allFinite = (col) => {
  if (!col || col.a) return false
  if (col.k) for (let i = 0; i < col.k.length; i++) if (col.k[i]) return false
  const f = col.f
  for (let i = 0; i < f.length; i++) if (!Number.isFinite(f[i])) return false
  return true
}
function _slot(frame) {
  let s = _rows.get(frame)
  if (!s) { s = { vol: new Map() }; _rows.set(frame, s) }
  return s
}
const _safe = (rows, ok) => (ok ? markLwcSafe(rows) : rows)

// the worker is started the first time a chart reads a frame (its module loads while the chart paints), so the rows the
// preparer posts after that paint find it ready (a job before it is ready runs on the page: workerLane)
let _warmed = null
function _warm() { const c = client(); if (_warmed !== c) { _warmed = c; try { c.warm() } catch { /* inline then */ } } }

function _priceFrame(display, r) {
  if (!Array.isArray(display) || !display.length) return null
  _warm()
  const rec = priceRecipeOf(r)
  return rec ? client().frameNow(display, rec) : null
}
function _volumeFrame(filtered, r) {
  if (!Array.isArray(filtered) || !filtered.length) return null
  const rec = volumeRecipeOf(r)
  return rec ? client().frameNow(filtered, rec) : null
}

/** The candles (ohlcBaseOf) as a row source, or null (the caller derives them as before). */
export function ohlcFromFrame(display, r) {
  const f = _priceFrame(display, r)
  if (!f) { _stats.fallback += 1; return null }
  const s = _slot(f)
  if (!s.ohlc) s.ohlc = _safe(ohlcRows(f), _allFinite(f.o) && _allFinite(f.h) && _allFinite(f.l) && _allFinite(f.c))
  _stats.ohlc += 1
  return s.ohlc
}
/** The closes (closeDataOf) as a row source, or null. */
export function closeFromFrame(display, r) {
  const f = _priceFrame(display, r)
  if (!f) { _stats.fallback += 1; return null }
  const s = _slot(f)
  if (!s.close) s.close = _safe(closeRows(f), _allFinite(f.c))
  _stats.close += 1
  return s.close
}
/** The live day volume on the last row, as volDataOf applies it (null: none). */
export function liveVolOf(frame, p) {
  if (!frame.n || !p || !p.dwm || !Number.isFinite(p.liveVol)) return null
  return p.liveVol > (valAt(frame.v, frame.n - 1) || 0) ? p.liveVol : null
}
/** The volume (volDataOf) as a row source, or null. */
export function volFromFrame(filtered, r) {
  const f = _volumeFrame(filtered, r)
  if (!f) { _stats.fallback += 1; return null }
  const live = f.volCode ? liveVolOf(f, r.vol.p) : null
  const s = _slot(f)
  let rows = s.vol.get(live)
  if (!rows) {
    rows = _safe(volRows(f, live), !f.volCode || (_allFinite(f.v) && (live === null || Number.isFinite(live))))
    s.vol.clear()   // the previous live value's rows are never asked again
    s.vol.set(live, rows)
  }
  _stats.vol += 1
  return rows
}
/** The volume average (volMaDataOf) as a row source, or null. */
export function volMaFromFrame(filtered, r) {
  const f = _volumeFrame(filtered, r)
  if (!f || !f.volMa) { _stats.fallback += 1; return null }
  const s = _slot(f)
  if (!s.volMa) {
    let ok = true
    for (let i = 0; i < f.volMa.vals.length; i++) if (!Number.isFinite(f.volMa.vals[i])) { ok = false; break }
    s.volMa = _safe(volMaRows(f), ok)
  }
  _stats.volMa += 1
  return s.volMa
}

// ─── the preparer: frames posted to the worker ───────────────────────────────────────────────────────────────────────
const _WeakRef = typeof globalThis.WeakRef === 'function' ? globalThis.WeakRef : null
const _weak = (x) => (_WeakRef ? new _WeakRef(x) : { deref: () => x })
const _lastOfRow = new Map()   // `${sym}|${tf}|price|volume` -> weak handle of the array last asked (a delta's base)
const _ready = new Map()       // `${sym}|${tf}` -> { display, filtered (weak), r, current() }
const READY_KEPT = 64

function _prev(key, bars) {
  const h = _lastOfRow.get(key)
  const p = h ? h.deref() : null
  _lastOfRow.delete(key)
  _lastOfRow.set(key, _weak(bars))
  while (_lastOfRow.size > READY_KEPT * 2) _lastOfRow.delete(_lastOfRow.keys().next().value)
  return p && p !== bars ? p : null
}

/**
 * Post the row's two frames to the worker (never waits). `urgent`: the row the next press lands on. `current()`: are
 * these still the rows the store holds for (sym, tf) (the ready check re-asks it at the press)?
 * Returns the promise of both frames (null each when given up), for the rails.
 */
export function prepareFrames({ sym, tf, display, filtered, r, urgent = false, current = null }) {
  const pr = priceRecipeOf(r), vr = volumeRecipeOf(r)
  if (!pr || !vr || !Array.isArray(display) || !Array.isArray(filtered)) return Promise.resolve([null, null])
  _stats.prepared += 1
  ensurePressHook()
  const dc = client()
  const a = dc.requestFrame(display, pr, { urgent, prevBars: _prev(`${sym}|${tf}|price`, display) })
  const b = dc.requestFrame(filtered, vr, { urgent, prevBars: _prev(`${sym}|${tf}|volume`, filtered) })
  const k = `${sym}|${tf}`
  _ready.delete(k)
  _ready.set(k, { display: _weak(display), filtered: _weak(filtered), r, current })
  while (_ready.size > READY_KEPT) _ready.delete(_ready.keys().next().value)
  return Promise.all([a, b])
}

/**
 * Can a chart show (sym, tf) in this task from READY frames? True with the switch off (no new condition). On: the row
 * was prepared, its rows are still the store's, and both its frames are in the ready cache.
 */
export function framesReadyFor(sym, tf) {
  if (!deriveFramesOn()) return true
  const e = _ready.get(`${sym}|${tf}`)
  const d = e?.display.deref(), f = e?.filtered.deref()
  let ok = !!(d && f)
  if (ok && e.current) { try { ok = !!e.current() } catch { ok = false } }
  if (ok) {
    const dc = client()
    ok = !!(dc.peekFrame(d, priceRecipeOf(e.r)) && dc.peekFrame(f, volumeRecipeOf(e.r)))
  }
  _stats[ok ? 'ready' : 'notReady'] += 1
  return ok
}

let _pressOff = null
/** Every press gives up the background frames asked before it (installed once, with the first prepare). */
export function ensurePressHook() {
  if (_pressOff || !deriveFramesOn()) return
  // a key or a pointer press (not the wheel: a scroll is many events, and a pan is no new row)
  _pressOff = onPress(() => { try { client().noteInput() } catch { /* a press never breaks on this */ } }, ['keydown', 'pointerdown'])
}
export function __resetDeriveFramesForTests() {
  if (_pressOff) { try { _pressOff() } catch { /* gone */ } }
  _pressOff = null
  _lastOfRow.clear(); _ready.clear(); _warmed = null
  for (const k of Object.keys(_stats)) _stats[k] = 0
}
