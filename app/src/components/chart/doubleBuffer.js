// app/src/components/chart/doubleBuffer.js
//
// ─── ⭐⭐ THE NEXT ROW, DOUBLE-BUFFERED (2026-11-27, owner bar: arrow down -> both charts drawn in <= 40 ms) ───────────
//
// A chart linked to a list keeps a SECOND, hidden pane (the SHADOW) set to the row the next press lands on and already
// painted. A press to that row SHOWS the shadow (two class flips, the layers' handles swapped) instead of switching the
// pane in front: no setData, no library paint, no pane or chart render, and the chrome (header, legend, watermark) is
// the shadow's own, already right. Any other press, or a shadow that is not exactly what the front would show now, is
// the NORMAL switch, unchanged. After a flip the hidden pane (the old front) is set, in idle time, to the next row.
//
// Bench (C:/uct-runs/keytask/flipbench, lightweight-charts 5.2, two linked charts, untraced, 2 x 40 presses a mode):
// the library-only switch 11.7 / 14.7 ms frame-complete (1m+15m / D+30m), the flip 1.3 / 1.6 ms, every capture
// byte-identical; at a 250 ms cadence 26 % of presses found the shadow not yet set and switched normally.
//
// This module is the pure half: the switch, the touch-tier refusal, the board's shadow budget, the shadow's row, and
// THE FLIP RULE. ChartWidget owns the two layers (chart/useDoubleBuffer.js).
//
// ⛔ A FLIP SHOWS EXACTLY WHAT THE NORMAL SWITCH WOULD. The shadow is shown only when it was set to the very symbol,
// timeframe, session and settings the front would now show, AND its bars are the store's base snapshot of that key AS
// IT IS NOW (identity: a base change after the shadow was set, a deeper load, a seal, a status change, is a different
// snapshot, which refuses the flip). Its feeds are muted while hidden (the layer handle, boardVisibility.js), so the
// identity test is what stands between a flip and a stale picture.

import { chartSpeedKilled } from '../../lib/chartSpeed'
import { scanNeighborsFor } from './neighborFrames'
import { lastCandlePos } from './rightMargin'
import { MIN_BAR_SPACING } from './zoomOutLimit'
import { isIntradayTf } from '../../data/barStore/types'
import { afterPaint } from '../../utils/afterPaint'
import { whenInputQuiet } from './boardVisibility'

export const DOUBLE_BUFFER_KEY = 'uct.doubleBuffer'
/** The touch tier: one chart, a phone's memory. No shadow there (owner ruling, 2026-11-27). */
export const TOUCH_TIER_QUERY = '(max-width: 1024px), (pointer: coarse)'
/** The most shadows a board holds (each one a second chart's canvases, ~25-40 MB at DPR 2). */
export const MAX_SHADOWS = 2
// ⛔ MEASUREMENT ONLY (lead ruling, 2026-12-02): localStorage `uct.maxShadows.measure` = 3..16 raises the cap for THIS
// browser so the speed rig can read heap and canvases with more buffered widgets. No product code writes the key; without
// it (or with anything else in it) the cap is MAX_SHADOWS. Read once per page load.
export const MAX_SHADOWS_MEASURE_KEY = 'uct.maxShadows.measure'
let _cap = null
export function shadowCap() {
  if (_cap === null) {
    _cap = MAX_SHADOWS
    try {
      const v = typeof localStorage !== 'undefined' ? Number(localStorage.getItem(MAX_SHADOWS_MEASURE_KEY)) : NaN
      if (Number.isInteger(v) && v > MAX_SHADOWS && v <= 16) _cap = v
    } catch { /* storage refused: the cap */ }
  }
  return _cap
}
/** Tests: re-read the cap. */
export function __resetShadowCapForTests() { _cap = null }

let _flag = null
/** Is the double buffer on for this page load? Off on the touch tier, under the server's chart-speed kill, or with
 *  localStorage `uct.doubleBuffer` = '0'. ON otherwise (owner ruling 2026-11-27: no members, ship it on). */
export function doubleBufferOn() {
  if (_flag !== null) return _flag
  if (chartSpeedKilled()) return (_flag = false)
  try {
    if (typeof localStorage !== 'undefined' && localStorage.getItem(DOUBLE_BUFFER_KEY) === '0') return (_flag = false)
  } catch { /* storage refused: the default */ }
  try {
    if (typeof matchMedia === 'function' && matchMedia(TOUCH_TIER_QUERY).matches) return (_flag = false)
  } catch { /* no media queries: the default */ }
  return (_flag = true)
}
/** Tests: force the switch (null re-reads it). */
export function __setDoubleBufferForTests(v) { _flag = v === null || v === undefined ? null : !!v; __resetRetargetLaneForTests() }

// ─── the board's shadow budget ─────────────────────────────────────────────────────────────────────────────────
const _held = new WeakMap()   // scope (an object: the board's group store) -> Set of owners holding a shadow
const _NO_SCOPE = {}
/** Take one of the board's MAX_SHADOWS shadows for `owner`. Returns the release, or null when the board has none
 *  left (that chart stays single-buffered). Taking it again for the same owner returns a release too. */
export function acquireShadow(scope, owner) {
  const s = scope && typeof scope === 'object' ? scope : _NO_SCOPE
  let set = _held.get(s)
  if (!set) { set = new Set(); _held.set(s, set) }
  if (!set.has(owner) && set.size >= shadowCap()) return null
  set.add(owner)
  return () => { set.delete(owner) }
}
/** Shadows the board holds now (tests, diagnostics). */
export function shadowsHeld(scope) {
  const set = _held.get(scope && typeof scope === 'object' ? scope : _NO_SCOPE)
  return set ? set.size : 0
}

/** The row a chart on `sym` shows next: the first row the list (or a typed ticker) names after it, in the direction
 *  of travel (neighborFrames.publishScanNeighbors orders ahead before behind). null when no list is centred on it. */
export function nextShadowSym(sym) {
  if (!sym) return null
  const order = scanNeighborsFor(sym)
  return order.length ? order[0] : null
}

/**
 * ⭐ (lane C, zero-network PR 2.1) WHAT THE HIDDEN LAYER HOLDS: `{sym, tf}`. The row ahead at the front's timeframe when a
 * list (or a typed ticker) names one; with none, the front's OWN symbol at the member's habitual next timeframe
 * (`habitTf`, tfHabit.js), so a timeframe press flips. null: nothing to hold.
 */
export function shadowTargetFor(frontSym, frontTf, habitTf) {
  return shadowTargetsFor(frontSym, frontTf, habitTf ? [habitTf] : [], 1)[0] || null
}

/**
 * ⭐ (lane C, plan 2.4) WHAT `n` HIDDEN LAYERS HOLD, most likely press first: the first row a list (or a typed ticker)
 * names around the front (typed first, else the row ahead; neighborFrames.scanNeighborsFor) at the front's timeframe,
 * THEN the front's own symbol at its first habitual next timeframe, then the other rows, then the other timeframes. One
 * layer: exactly shadowTargetFor.
 * ⭐⭐ (P1, 2026-11-28: the cloud A/Bs 46139290381 / 46134916859, 0 of 480 timeframe presses flipped on a listed board,
 * every one 'shadow-other-row') INTERLEAVED, not every row first: with the rows first, the row ahead and the row behind
 * took both hidden panes of the third layer and a timeframe press never found its frame held.
 */
export function shadowTargetsFor(frontSym, frontTf, habitTfs = [], n = 1, otherExt = null, hover = null, tfLeft = null) {
  if (!frontSym || !(n > 0)) return []
  // ⭐ (2026-12-02, typed top-2) with three hidden layers the search's SECOND candidate is a row too (neighborFrames
  // publishTypedNext([top, second])): the two typed names lead, where the row ahead and the row behind lead on a list
  // walk. With fewer hidden layers one typed name, as before.
  const rows = scanNeighborsFor(frontSym, n >= 3 ? 2 : 1).filter((x) => x && x !== frontSym).map((x) => ({ sym: x, tf: frontTf }))
  const tfs = (Array.isArray(habitTfs) ? habitTfs : [habitTfs]).filter((h) => h && frontTf && String(h) !== String(frontTf))
    .map((h) => ({ sym: frontSym, tf: String(h) }))
  // (E1) the front's own symbol and timeframe in the OTHER session (`otherExt`: that session; null: none), second: after
  // the row ahead, before the habitual timeframes (with three layers: the row ahead and the session flip)
  const sess = otherExt == null || !frontTf ? [] : [{ sym: frontSym, tf: frontTf, ext: !!otherExt }]
  // ⭐ (2026-12-02, owner ruling: a list walk flips in BOTH directions) WITH THREE HIDDEN LAYERS (the fourth layer,
  // `layerCount`) the row behind is held too, second: after a forward flip the layer that was the front already IS the
  // row behind, fully drawn, so holding it costs no prepare, and a press back flips. The session layer and the habitual
  // timeframe follow as before (P1 still holds: a timeframe pane is never crowded out by a THIRD row). With fewer hidden
  // layers the order is unchanged.
  const lead = n >= 3 ? rows.slice(0, 2) : rows.slice(0, 1)
  // (2026-12-02) `hover`: the row the pointer rests on (neighborFrames.hoverNextFor), with three hidden layers only: it
  // takes the THIRD (the session layer's or the habitual timeframe's, which returns when the name is withdrawn), never
  // the row ahead's or the row behind's
  const hov = n >= 3 && hover && hover !== frontSym ? [{ sym: hover, tf: frontTf }] : []
  // ⭐ (2026-12-02, the timeframe walk: per rig pass 3-10 timeframe presses refused 'shadow-other-tf') THE LAYERS HOLD
  // WHAT THE MEMBER IS DOING. `tfLeft`: the timeframe the LAST press left (a timeframe press; null after a symbol press
  // or none). While it stands the member is walking timeframes on one symbol, and the hidden layers hold that symbol's
  // timeframes before any row: the first habitual one, the one just left (after a flip the old front already IS that
  // frame, drawn: a press back flips at no prepare), the second habitual one; then the row ahead, the pointer's row and
  // the session layer (which no longer takes a timeframe's place). The next symbol press restores the list order.
  // The order changes WHICH rows are prepared, never what a flip must prove (flipDecision is not touched).
  // ⛔ Only with two or more hidden layers: a widget with ONE hidden layer (below 8 GB) holds exactly what it held.
  const left = n >= 2 && tfLeft && frontTf && String(tfLeft) !== String(frontTf) ? [{ sym: frontSym, tf: String(tfLeft) }] : []
  const order = left.length
    ? [...tfs.slice(0, 1), ...left, ...tfs.slice(1), ...rows.slice(0, 1), ...hov, ...sess, ...rows.slice(1)]
    : [...lead, ...hov, ...sess, ...tfs.slice(0, 1), ...rows.slice(lead.length), ...tfs.slice(1)]
  const out = []
  for (const tg of order) {
    if (out.length >= n) break
    if (!out.some((o) => sameTarget(o, tg))) out.push(tg)
  }
  return out
}
/** Two targets of the hidden layers alike: the symbol, the timeframe and the forced session (`ext`; absent: the widget's). */
export function sameTarget(a, b) {
  return !!a && !!b && a.sym === b.sym && String(a.tf) === String(b.tf) && (a.ext ?? null) === (b.ext ?? null)
}

/** (lane C, plan 2.4) A THIRD LAYER per double-buffered widget (two hidden panes, +25-40 MB each at DPR 2).
 *  ⛔ (2026-12-03, owner ruling; flag A/B 47034949509 at 4x CPU: one hidden layer halved the canvases, 180 -> 90, 78 -> 31
 *  MB, and the at-rest load, 121 -> 61 ms/s, and made timeframe presses faster) OFF BY DEFAULT on every device:
 *  localStorage `uct.thirdLayer` = '1' turns it on for this browser (8 GB or more only, navigator.deviceMemory, as
 *  before; the touch tier never double-buffers at all). Read once per page load. */
export const THIRD_LAYER_KEY = 'uct.thirdLayer'
export const THIRD_LAYER_DEFAULT = false
let _third = null
export function thirdLayerOn() {
  if (_third !== null) return _third
  if (!doubleBufferOn()) return (_third = false)
  let opted = THIRD_LAYER_DEFAULT
  try {
    const v = typeof localStorage !== 'undefined' ? localStorage.getItem(THIRD_LAYER_KEY) : null
    if (v === '1') opted = true
    else if (v === '0') opted = false
  } catch { /* storage refused: the default */ }
  if (!opted) return (_third = false)
  let mem = null
  try { mem = typeof navigator !== 'undefined' ? navigator.deviceMemory : null } catch { mem = null }
  return (_third = Number.isFinite(mem) && mem >= 8)
}
/** The most rows `barsContentEqual` compares. A full walk of a MATCHING pair was measured (review of #3707, node, warm) at
 *  0.13-0.27 ms for 30,000 rows and 1.7-3.9 ms for 150,000; a longer pair is not compared and stays 'stale'. */
export const BARS_EQUAL_MAX = 60_000
// ⭐ (review of #3707, F1) A PAIR IS WALKED ONCE. A press decides three or four times per chart in its own task; each pair
// of arrays proved equal, or proved different, is remembered by the arrays' identity, and every later ask reads no bar.
// Sound for the reason `now === report.bars` already is: a bar array is one revision and is never written again (the
// rows are frozen, data/barStore/reducer.js freezeBar; a changed bar is a new array). Weak both ways: nothing is kept.
const _eqMemo = new WeakMap()   // array -> WeakMap(array -> boolean)
const _eqGet = (a, b) => { const m = _eqMemo.get(a); return m ? m.get(b) : undefined }
const _eqSet = (a, b, v) => {
  let m = _eqMemo.get(a)
  if (!m) { m = new WeakMap(); _eqMemo.set(a, m) }
  m.set(b, v)
}
const _eqStats = { walks: 0, memo: 0 }
/** { walks, memo }: pairs walked and asks answered from memory (a live object; tests and the rig read it). */
export function barsEqualStats() { return _eqStats }
/** Two bar arrays hold the SAME bars: the same length, and every bar the same object or equal in t, o, h, l, c and v
 *  (the whole of a bar: data/barStore/adapter.js). Newest first: a tick differs at the end. Never a sample. */
export function barsContentEqual(a, b) {
  if (a === b) return Array.isArray(a)
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || a.length === 0 || a.length > BARS_EQUAL_MAX) return false
  const known = _eqGet(a, b)
  if (known !== undefined) { _eqStats.memo += 1; return known }
  _eqStats.walks += 1
  let eq = true
  for (let i = a.length - 1; i >= 0; i--) {
    const x = a[i]
    const y = b[i]
    // (only BARS are compared: an element that is no bar object proves nothing about a chart)
    if (!x || !y || typeof x !== 'object' || typeof y !== 'object') { eq = false; break }
    if (x === y) continue
    if (x.t !== y.t || x.c !== y.c || x.h !== y.h || x.l !== y.l || x.o !== y.o || x.v !== y.v) { eq = false; break }
  }
  _eqSet(a, b, eq); _eqSet(b, a, eq)
  return eq
}

/** Tests: force it (null re-reads). */
export function __setThirdLayerForTests(v) { _third = v === null || v === undefined ? null : !!v }

/** ⭐ (2026-12-02, owner ruling) THE WIDGET'S LAYER COUNT, decided once per widget: 2 (one hidden pane: the row ahead, or
 *  the habitual timeframe without a list), or on a desktop of 8 GB or more (`thirdLayerOn`) 3: two hidden panes, the row
 *  ahead and one more (the row behind, the habitual timeframe or the other session).
 *  ⛔ (2026-12-02, rig bisect 46967272445, same build, 4x CPU: A four layers vs B three) THE FOURTH LAYER IS OPT-IN. Its
 *  hidden pane drew INSIDE the press (hidden-layer draws within key->content 18-29 ms, 2-10 ms without it), the flipped
 *  press was slower (p50 52->36 / 184->108 / 39->33 ms, p95 about 3x lower without it), and it bought no flips (hit rate
 *  equal or higher without it, retargets equal). localStorage `uct.fourthLayer` = '1' turns it on (the rig's A/B); any
 *  other value, or none, keeps three. Re-enable by default only after #3753 keeps hidden draws out of the press, proven by
 *  a rig A/B. Read once per page load. */
export const FOURTH_LAYER_KEY = 'uct.fourthLayer'
export const FOURTH_LAYER_DEFAULT = false
let _fourth = null
export function layerCount() {
  if (!thirdLayerOn()) return 2
  if (_fourth === null) {
    _fourth = FOURTH_LAYER_DEFAULT
    try { if (typeof localStorage !== 'undefined' && localStorage.getItem(FOURTH_LAYER_KEY) === '1') _fourth = true } catch { /* storage refused: the default */ }
  }
  return _fourth ? 4 : 3
}
/** Tests: force the fourth layer (null re-reads). */
export function __setFourthLayerForTests(v) { _fourth = v === null || v === undefined ? null : !!v }

// ─── (E1, 2026-11-29) the SESSION FLIP: the other session of the front, prepared on the spare layer ─────────────
/** ⭐ (E1, run 46296465677: the intraday EXT toggle took 48-62 ms warm, all of it React's sync click render rebuilding
 *  every series and indicator from the other session's rows) THE SESSION PRESS FLIPS. With three layers and an intraday
 *  front, the spare hidden layer holds the FRONT's symbol and timeframe in the OTHER session (its own settings: what the
 *  toggle would write, utils/viewSession.sessionToggleWrite), already painted; a toggle of the session then shows it, by
 *  the same proof as every flip (flipDecision `press: 'ext'`). ON by default (EXT_FLIP_DEFAULT; phase 1 shipped it off);
 *  localStorage `uct.extFlip` = '0' turns it off, '1' on. Read once per page load; off whenever the double buffer is. */
export const EXT_FLIP_KEY = 'uct.extFlip'
export const EXT_FLIP_DEFAULT = true
let _extFlip = null
export function extFlipOn() {
  if (_extFlip !== null) return _extFlip
  if (!doubleBufferOn()) return (_extFlip = false)
  try {
    const v = typeof localStorage !== 'undefined' ? localStorage.getItem(EXT_FLIP_KEY) : null
    if (v === '0') return (_extFlip = false)
    if (v === '1') return (_extFlip = true)
  } catch { /* storage refused: the default */ }
  return (_extFlip = EXT_FLIP_DEFAULT)
}
/** Tests: force it (null re-reads). */
export function __setExtFlipForTests(v) { _extFlip = v === null || v === undefined ? null : !!v }
// ⭐ (2026-12-02) THE DATE LAYER: while a member types a date in a chart's date box, a four-layer widget draws the front's
// symbol and timeframe AT that date on a hidden layer (useDoubleBuffer `dateDraft`), and Go flips to it under the same
// proof as every flip (flipDecision `press: 'date'`, dateViewParity).
// ⛔ MEASUREMENT ONLY until a rig pass shows date presses flipping with no wrong chart (lead ruling 2026-12-02):
// localStorage `uct.dateLayer` = '1' turns it on for THIS browser. Off for everyone else; off whenever the double buffer is.
export const DATE_LAYER_KEY = 'uct.dateLayer'
export const DATE_LAYER_DEFAULT = false
let _dateLayer = null
export function dateLayerOn() {
  if (_dateLayer !== null) return _dateLayer
  if (!doubleBufferOn()) return (_dateLayer = false)
  try {
    const v = typeof localStorage !== 'undefined' ? localStorage.getItem(DATE_LAYER_KEY) : null
    if (v === '0') return (_dateLayer = false)
    if (v === '1') return (_dateLayer = true)
  } catch { /* storage refused: the default */ }
  return (_dateLayer = DATE_LAYER_DEFAULT)
}
/** Tests: force it (null re-reads). */
export function __setDateLayerForTests(v) { _dateLayer = v === null || v === undefined ? null : !!v }
/** A layer held at the PRESENT while the widget is at a date (the other hidden layers after a date flip: they keep what
 *  they drew until they are re-targeted). Never a date key (`YYYY-MM-DD|width`). */
export const ANCHOR_PRESENT = 'present'
// ⭐ (E1 review of #3295, F2) THE SESSION LAYER TAKES A PANE ONLY FOR A MEMBER WHO USES THE TOGGLE: once the session was
// toggled in this visit (the page load), or while the pointer is over the session control. Otherwise the third layer
// keeps the habitual timeframe's pane exactly as before (shadowTargetsFor's order unchanged).
const _sessionUse = { used: false, hover: 0, subs: new Set() }
const _tellSessionUse = () => { for (const fn of [..._sessionUse.subs]) { try { fn() } catch { /* one never stops the rest */ } } }
/** The member toggled the session (ChartPane's EXT control). Once per visit is enough. */
export function noteSessionUse() {
  if (_sessionUse.used) return
  _sessionUse.used = true
  _tellSessionUse()
}
/** The pointer entered (true) or left (false) a session control. */
export function noteSessionHover(on) {
  const was = _sessionUse.hover > 0
  _sessionUse.hover = Math.max(0, _sessionUse.hover + (on ? 1 : -1))
  if ((_sessionUse.hover > 0) !== was) _tellSessionUse()
}
/** Should the session layer be prepared now? */
export function sessionWanted() { return _sessionUse.used || _sessionUse.hover > 0 }
/** Told when sessionWanted() may have changed. Returns the unsubscribe. */
export function subscribeSessionUse(fn) { _sessionUse.subs.add(fn); return () => { _sessionUse.subs.delete(fn) } }
/** Tests: a fresh visit (`used`: start as if toggled). */
export function __resetSessionUseForTests(used = false) { _sessionUse.used = !!used; _sessionUse.hover = 0 }
/** Is `tf` one whose session the toggle changes (intraday: not D / W / M)? */
export function sessionTf(tf) {
  const t = tf == null ? '' : String(tf)
  return t !== '' && t !== 'D' && t !== 'W' && t !== 'M'
}
/** Two settings blobs that draw the same chart: the same object, or the same plain data (a deep comparison of plain
 *  objects, arrays and values; key order ignored; a key holding `undefined` is absent). A layer keeps the blob it drew
 *  with while a new one is equal to it, so a settings write that changes nothing it shows re-renders no chart
 *  (useDoubleBuffer `stores`). */
export function settingsEqual(a, b) {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return Number.isNaN(a) && Number.isNaN(b)
  if (Array.isArray(a) !== Array.isArray(b)) return false
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) if (!settingsEqual(a[i], b[i])) return false
    return true
  }
  const ka = Object.keys(a).filter((k) => a[k] !== undefined)
  const kb = Object.keys(b).filter((k) => b[k] !== undefined)
  if (ka.length !== kb.length) return false
  for (const k of ka) if (!settingsEqual(a[k], b[k])) return false
  return true
}

/** (PR 2.1) The view check of a TIMEFRAME press: a timeframe switch keeps the outgoing zoom WIDTH in bars and pins the
 *  newest bar at the right margin (StockChart pendingTfReframeRef / settlingFrameOf), exactly the pin the hidden chart is
 *  held at. A replay view lock (cleared by a timeframe switch) and a date anchor are refused as before.
 *  ⭐ (T1, 2026-11-29; speed-rig 46325068155, zo-m1: 92 of 120 timeframe presses refused 'view-lock') A VIEW LOCK ON THE
 *  FRONT IS TAKEN. What the normal switch does with it (StockChart updateChart, the `tfChanged` arm): the lock frames NO
 *  timeframe switch (the pin branch runs before the lock's, whatever the lock's `tf` tag: its own, another, none) and it
 *  is KEPT, untouched, on the chart (nothing but a member's gesture or Reset view writes it). So the frame after the
 *  switch is the pin of the outgoing width (the same BAR COUNT, not the same time span), on the new timeframe's axis, and
 *  the chart still holds the very lock it held. A hidden chart is alike when it holds the SAME lock (sameLocks) and sits
 *  at that pin (tfPinFrameFor), its rows covering it (lockedTfParity). */
export function tfViewParity(front, shadow, ctx = {}) {
  if (lockedTfPress(front, shadow)) return lockedTfParity(front, shadow, ctx)
  // ONE check: a lock only the front holds is refused by viewParity's own sameLocks; one only the hidden chart holds (a
  // stale lock its mount read from the shared key) is not what the front would hold after the switch: refused here
  if (shadow && shadow.frame && (lockOf(shadow) || shadow.replayLock)) return 'view-lock'
  return viewParity(front, shadow, ctx)
}
/** (T1) A timeframe press on a front that holds a view lock, and nothing else that frames it (no replay lock, no date). */
function lockedTfPress(front, shadow) {
  return !!(front && front.frame && lockOf(front) && !front.replayLock && !front.anchor && !(shadow && (shadow.replayLock || shadow.anchor)))
}
/**
 * (T1) THE FRAME A TIMEFRAME SWITCH GIVES THE HIDDEN CHART'S timeframe ({fromRight, toRight}), the front holding a view
 * lock: StockChart's `tfChanged` arm, `pinNewestRange(lastIdx, w, plotWidthPx, reserve)` with `w` the front's visible
 * width (the outgoing range: setData keeps it numerically), on the hidden chart's own axis (its plot width sets the
 * margin; no developing-slot reserve, which lockedTfParity refuses: see there), clamped as
 * the library clamps a range wider than the axis holds (lockFrameOnAxis: the right edge kept). null when the pin cannot be
 * known (no plot width, no reserve, no width).
 */
export function tfPinFrameFor(front, shadow) {
  if (!front || !front.frame || !shadow || !shadow.frame) return null
  const w = spanOf(front.frame)
  if (!(w > 0)) return null
  // ⭐ (re-review of #3348) THE SETTLED FRAME, on the hidden chart's own axis. The switch's first pass pins on the front's
  // plot width (it runs before the new price axis is laid out), but its settling guard re-pins on its next updateChart
  // commit (settlingFrameOf -> pinNewestRange on the NEW width; settlingDone is false on B's first commit), and that
  // commit comes within seconds (a network phase, a tick, settleOnMetaLanded). A flipped pane never re-pins, so it is
  // prepared at the frame the switch SETTLES on: the pin of the front's width with the new axis's margin, clamped as the
  // library clamps (lockFrameOnAxis). The switch's own first-paint-then-settle move, about w x (1 - ps / pf) bars when the
  // axis widths differ, is a pre-existing post-paint shift of the normal path: not copied here.
  const ps = shadow.plotWidthPx
  const g = gapFracOf(ps)
  if (g == null || !Number.isFinite(shadow.pinReserve)) return null
  const toRight = -(w * g)
  return lockFrameOnAxis({ fromRight: toRight + w, toRight }, ps)
}
/** (T1) How far the hidden chart may sit from the switch's pin, in bars: float noise only. (The symbol path's half bar let
 *  an untagged lock's own frame, 0.27 bars off the pin, pass as prepared: StockChart.tfFlipLockedParity.test.jsx.) */
export const TF_FRAME_EPS = 0.01
const atFrame = (m, want) => Math.abs(m.frame.fromRight - want.fromRight) <= TF_FRAME_EPS && Math.abs(m.frame.toRight - want.toRight) <= TF_FRAME_EPS
/** (review of #3348, R3) The locked timeframe flip is proved between the store's NATIVE intraday timeframes only, by an
 *  ALLOW-list (barStore types isIntradayTf: 1 5 15 30 60). Anything else refuses ('view-dwm'):
 *  - D / W / M: the chart seeds a whitespace slot for the developing period that the developing bar later REPLACES
 *    (StockChart _developingBarISO), and the normal switch's frame there depends on the order its rows arrived in
 *    (measured, StockChart.tfFlipLockedParity R3: a bar right of the pin, with no reserve at all);
 *  - a CUSTOM code (45, 120, 240, ...): INTO one the switch holds until its base answers and then commits once, and no
 *    later commit could be forced on the real component (a cache, a late metadata answer, a live print), so its END
 *    state, the frame a flip must equal, is not proved (StockChart.tfFlipLockedParity R5). Out of one (240 -> 5,
 *    45 -> 15) the end states matched; refused both ways until the settle into one is proved;
 *  - every multi-period or unknown code ('3M', '12M', '2D', '2W', '1h', null). */
export function lockedFlipTf(tf) {
  return tf != null && isIntradayTf(String(tf))
}
const intradayPair = (ctx) => !!ctx && lockedFlipTf(ctx.tf) && lockedFlipTf(ctx.fromTf)
function lockedTfParity(front, shadow, ctx = {}) {
  const b = viewBlocked(front) || viewBlocked(shadow)
  if (b) return b
  // the lock the front keeps through the switch is the lock the shown chart must hold after the flip
  if (!sameLocks(front, shadow)) return 'view-lock'
  // ⛔ (review of #3348, R3) A DEVELOPING-SLOT RESERVE (D/W/M behind the period now developing; intraday never has one) is
  // REFUSED. Measured on the real component (StockChart.tfFlipLockedParity R3, D -> W): the normal switch's frame is not
  // a function of the rows it ends on there (it pinned while the rows had no reserve and kept that right edge as they
  // gained one: one bar from the pin the hidden chart's `pinReserve` gives). Not proved, so never flipped.
  if (!intradayPair(ctx)) return 'view-dwm'
  if (shadow.pinReserve > 0 || front.pinReserve > 0) return 'view-reserve'
  const want = tfPinFrameFor(front, shadow)
  if (!want) return 'view-unknown'
  if (!atFrame(shadow, want)) return 'view-frame'
  if (shortOf(shadow)) return 'view-short'
  return 'ok'
}
/**
 * (T1) The frame that prepares a hidden chart at ANOTHER timeframe of the front's symbol while the front holds a view
 * lock: the front's lock (copied: the chart keeps it through a timeframe switch) at the pin the switch would give it
 * (tfPinFrameFor). null when it is already there, or nothing may be mirrored (no lock, a replay lock, a date, a hand-set
 * price scale, a running replay, the pin unknown).
 */
export function tfMirrorFrameFor(front, shadow, ctx = {}) {
  if (viewBlocked(front) || viewBlocked(shadow)) return null
  if (!lockedTfPress(front, shadow)) return null
  if (!intradayPair(ctx) || shadow.pinReserve > 0 || front.pinReserve > 0) return null   // refused (lockedTfParity): nothing to prepare
  const want = tfPinFrameFor(front, shadow)
  if (!want) return null
  if (sameLocks(front, shadow) && atFrame(shadow, want)) return null
  return { fromRight: want.fromRight, toRight: want.toRight, activeRange: null, locked: true, lock: { ...lockOf(front) }, replayLock: null }
}

// ─── the flip rule ──────────────────────────────────────────────────────────────────────────────────────────────
/**
 * Show the shadow, or switch the front as today?
 * ⭐ (review of #2922, F3) THE SHADOW PROVES WHAT IT SHOWS: its chart REPORTS every pass it committed (chart/layerPaint.js:
 * the symbol, its resolved timeframe and session, and the very bars array it handed the library), and the flip asks the
 * store what that array would be NOW. Nothing is inferred from when a render happened.
 * @param {{sym, tf, ext, settings, cutoff}} want  what the front would show now: the symbol pressed to; the front chart's
 *   OWN last report's timeframe and session (its resolved values); the pane's stored settings (identity: the board hands
 *   both layers the same object); the widget's replay cutoff (change-date mode), or null
 * @param {{sym, tf, ext, bars, settings, cutoff}|null} report  the shadow chart's last committed pass (`settings`: the
 *   widget's settings when it reported; `cutoff`: the replay cutoff it drew under)
 * @param {(report) => any} barsNow  the bars array the store's base snapshot of that key gives NOW (null: none)
 * @param {() => string} view  'ok', or why the two charts' views differ (F1: viewParity)
 * @returns {{flip: boolean, why: string}}
 */
export function flipDecision(want, report, barsNow, view) {
  if (!want) return { flip: false, why: 'no-front' }
  if (!report) return { flip: false, why: 'no-shadow' }
  // ⭐ (lane C, zero-network PR 2.1) THE TIMEFRAME-PRESS FORM (`want.press === 'tf'`): the same symbol at the timeframe
  // pressed (`want.tf`: the code the bar pressed, which a plain ticker's chart resolves to itself; any other resolution
  // refuses on 'tf' below). Not in change-date mode: an intraday replay reads a window per timeframe, its switch has its
  // own warm (prefetchReplayTimeframes), and a hidden chart is never proved against it here.
  if (want.press === 'tf' && want.cutoff) return { flip: false, why: 'tf-replay' }
  // (E1) THE SESSION-PRESS FORM (`want.press === 'ext'`): the front's symbol and timeframe in the session pressed
  // (`want.ext`). Never in change-date mode or at a date the member went to: an intraday chart there reads a WINDOW, and
  // a session's window is not proved here.
  if (want.press === 'ext' && (want.cutoff || want.anchor)) return { flip: false, why: 'ext-dated' }
  // (2026-12-02) THE DATE-PRESS FORM (`want.press === 'date'`): the front's symbol, timeframe and session at the date the
  // member went to (`want.anchor`, the widget's `date|width`). Never in change-date mode (a replay cutoff cuts the bars
  // a date frames), and never to the present (`want.anchor` null: the frame a released date leaves is not proved here).
  if (want.press === 'date' && (want.cutoff || !want.anchor)) return { flip: false, why: 'date-replay' }
  // (owner, 2026-11-27; it was F6's refusal of any replay) change-date mode: the hidden chart drew under the front's
  // cutoff, or it shows other bars than the switch would (StockChart cuts every bar after it; intraday reads its window)
  if ((want.cutoff || null) !== (report.cutoff || null)) return { flip: false, why: 'cutoff' }
  // (owner, 2026-11-27) the date the member went to (the date box's anchor, `date|width`): drawn under the same one
  if ((want.anchor || null) !== (report.anchor || null)) return { flip: false, why: 'anchor' }
  if (report.sym !== want.sym) return { flip: false, why: 'sym' }
  if (want.tf == null || report.tf !== want.tf) return { flip: false, why: 'tf' }
  if (!!report.ext !== !!want.ext) return { flip: false, why: 'session' }
  // (E1) `want.sameSettings`: how the layer's own settings compare (useDoubleBuffer `stores`: equal data draws the same
  // chart); absent, identity, as before
  if (typeof want.sameSettings === 'function' ? !want.sameSettings(report.settings, want.settings) : report.settings !== want.settings) return { flip: false, why: 'settings' }
  let now = null
  try { now = barsNow ? barsNow(report) : null } catch { now = null }
  // ⭐ (2026-12-02, PR 4: 'stale' was 22 of 101 refusals on the rig with NO hidden re-render waiting) CURRENT BY CONTENT.
  // The rule protects one thing: a flip never shows bars other than the ones the normal switch would draw now. The same
  // ARRAY proves that; so do the same BARS in another array (a derived timeframe made again, a snapshot's legacy array
  // rebuilt): every bar compared, t/o/h/l/c/v, nothing sampled (barsContentEqual). Any bar that differs is still 'stale'.
  if (!report.bars || (now !== report.bars && !barsContentEqual(now, report.bars))) return { flip: false, why: 'stale' }
  let v = 'view-unknown'
  try { v = view ? view() : 'ok' } catch { v = 'view-unknown' }
  if (v !== 'ok') return { flip: false, why: v }
  // `byContent`: current by its bars, not by the array (counted per press: doubleBufferStats().contentFlips)
  return now !== report.bars ? { flip: true, why: 'flip', byContent: true } : { flip: true, why: 'flip' }
}

// ─── the view (review of #2922, F1; the typed-Enter dry run, 2026-11-27; the view mode, 2026-11-27) ─────────────
// What frames the NEXT symbol on a normal switch on /charts (StockChart's symbol-switch branch, in this order):
//   1. a REPLAY VIEW LOCK (a pan or zoom in change-date mode; replay only): `to = rows - barsFromRight`, its width;
//   2. a VIEW LOCK (a range button writes one, as a pan or a zoom does; tf-tagged): the newest bar at `anchorFrac` of
//      `width` (`from = lastIdx - anchorFrac x width`); one with the newest bar past the right edge (`anchorFrac > 1`)
//      is refused by the switch's back-in-time guard, which frames the default instead;
//   3. otherwise the PIN (`keepPresentOnSymbolChange` -> chart/rightMargin.js `pinNewestRange`): the zoom WIDTH kept,
//      the newest bar at the right margin (to = lastIdx + reserve + width x gap, the gap a fraction of the plot that
//      depends only on its pixel width, `reserve` the new SYMBOL's own developing-period slot), from ANY outgoing frame:
//      a front panned into history still switches to present.
// So the hidden chart is alike when it holds the SAME locks as the front (they frame every later switch too, once it
// is shown) and sits where they, or the pin, put its own symbol. A range button's read-back (`activeRange`) frames
// nothing by itself: the switch reads the lock the button wrote.
// ⚰️ The first rule also compared the two right edges: but the margin scales with the width, so two widths always had two
// right edges, and the mirror (which kept the hidden chart's right edge) never ran -> after the first width change every
// press refused 'view-offset' (1m+15m typed dry run: 4 of 14).
// ⚰️ (owner, 2026-11-27) Until the view mode, a range, a lock and replay were refused outright: zoomed out (2014-2026) or
// in change-date mode (a 2006 cutoff) every press was the normal switch.
const near = (a, b) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= 0.5
const spanOf = (f) => f.fromRight - f.toRight
const _same = (a, b) => (a == null && b == null) || (Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= 1e-6)
function viewBlocked(m) {
  if (!m || !m.frame || !Number.isFinite(m.frame.fromRight) || !Number.isFinite(m.frame.toRight)) return 'view-unknown'
  if (m.priceAuto === false) return 'view-price'
  if (m.replay && (m.replay.on || m.replay.mode)) return 'replay'   // a bar-by-bar replay is running on that chart
  return null
}
/** The view lock a chart holds (StockChart userLockedViewRef, as getDateMeta reads it back), or null. */
const lockOf = (m) => (m.frame.locked && m.frame.lock ? m.frame.lock : null)
const sameLock = (a, b) => (!a && !b) || (!!a && !!b && _same(a.anchorFrac ?? null, b.anchorFrac ?? null) && _same(a.width ?? null, b.width ?? null)
  && (a.tf ?? null) === (b.tf ?? null) && _same(a.top ?? null, b.top ?? null) && _same(a.bottom ?? null, b.bottom ?? null))
const sameReplayLock = (a, b) => (!a && !b) || (!!a && !!b && _same(a.barsFromRight, b.barsFromRight) && _same(a.width, b.width))
const sameLocks = (front, shadow) => !!lockOf(front) === !!lockOf(shadow) && sameLock(lockOf(front), lockOf(shadow))
  && sameReplayLock(front.replayLock ?? null, shadow.replayLock ?? null)
/**
 * The frame the switch gives the next symbol under the front's locks ({fromRight, toRight}), `{refuse}` when the switch
 * would frame what cannot be proved here (a lock past the newest bar: its default view), or null: no lock frames it (the
 * pin does).
 */
function lockFrameFor(front, tf) {
  const rl = front.replayLock
  if (rl && Number.isFinite(rl.barsFromRight) && rl.width > 0) return { fromRight: rl.barsFromRight - 1 + rl.width, toRight: rl.barsFromRight - 1 }
  const l = lockOf(front)
  if (l && Number.isFinite(l.anchorFrac) && l.width > 0 && (l.tf == null || l.tf === tf)) {
    const toRight = (l.anchorFrac - 1) * l.width
    if (toRight > 0.5) return { refuse: 'view-locked-past' }
    return { fromRight: l.anchorFrac * l.width, toRight }
  }
  return null
}
/**
 * (2026-11-28, zo-m1-arrows: 23 of 24 presses had one chart refuse 'view-frame') THE LOCK'S FRAME ON A GIVEN AXIS. A
 * zoomed-out lock can be wider than an axis holds: the library clamps a range to `plotWidthPx / minBarSpacing - 1` bars
 * and keeps its right edge (StockChart zoomLimitsOf). The hidden chart's axis is its OWN symbol's (its price labels set
 * the plot width: 402 px against the front's 406 on the production cell), so the normal switch, which redraws the front
 * on the new symbol's axis, frames the lock CLAMPED to that axis. This is that frame, exactly: the right edge of the lock,
 * the lock's width or the axis's most bars, whichever is less. Unchanged when the axis width is unknown or holds the lock.
 */
function lockFrameOnAxis(lf, plotWidthPx) {
  if (!lf || lf.refuse || !(plotWidthPx > 0)) return lf
  const most = plotWidthPx / MIN_BAR_SPACING - 1
  const w = lf.fromRight - lf.toRight
  return w > most ? { fromRight: lf.toRight + most, toRight: lf.toRight } : lf
}
const sameAnchor = (a, b) => (!a && !b) || (!!a && !!b && a.date === b.date && _same(a.width, b.width))
/** The hidden chart's history does not reach its frame's left edge (the switch would wait for the rows that cover it). */
const shortOf = (m) => Number.isFinite(m.rows) && m.frame.fromRight > m.rows - 1 + 0.5
/** 'ok' when the normal switch from the front's view would frame the symbol as the hidden chart shows it: the same
 *  locks, at the frame they give it (or, with none framing it, the same width), its history covering that frame; nothing
 *  that overrides the frame on either (a hand-set price scale, a running replay). `ctx.tf`: the front chart's timeframe. */
export function viewParity(front, shadow, ctx = {}) {
  const b = viewBlocked(front) || viewBlocked(shadow)
  if (b) return b
  // (owner, 2026-11-27) THE DATE THE MEMBER WENT TO frames every switch before any lock or pin (StockChart
  // anchorOwnsFrame): each chart frames its OWN rows at it (a prop both layers get), and reads back the frame it gives
  // (`anchorFrame`). Alike when the hidden chart holds the same anchor, sits at that frame, and its rows hold the date
  // and reach the frame's left edge (a date before its loaded rows: its earliest bars, which may still be loading).
  // ⭐ (the cold-ticker measurement, 2026-11-28: 16 of 16 arrows refused for a view lock) decided BEFORE the locks: a
  // pan or zoom at the date writes the front a view lock, which frames no switch while the anchor does (StockChart's
  // lock branches run only when !anchorOwnsFrame(); the widget moves the anchor to the member's view instead), so a lock
  // only the front held refused every press at the date.
  if (!sameAnchor(front.anchor, shadow.anchor)) return 'view-anchor'
  if (front.anchor) {
    const af = shadow.anchorFrame
    if (!af || shadow.anchorEarliest) return 'view-short'
    if (!near(shadow.frame.fromRight, af.fromRight) || !near(shadow.frame.toRight, af.toRight)) return 'view-frame'
    return shortOf(shadow) ? 'view-short' : 'ok'
  }
  if (!sameLocks(front, shadow)) return 'view-lock'
  const lf = lockFrameFor(front, ctx.tf)
  if (lf && lf.refuse) return lf.refuse
  if (lf) {
    // the frame the normal switch draws on the hidden chart's own axis (lockFrameOnAxis), bar for bar
    const want = lockFrameOnAxis(lf, shadow.plotWidthPx)
    if (!near(shadow.frame.fromRight, want.fromRight) || !near(shadow.frame.toRight, want.toRight)) return 'view-frame'
  } else if (!near(spanOf(front.frame), spanOf(shadow.frame))) return 'view-zoom'
  if (shortOf(shadow)) return 'view-short'
  return 'ok'
}
/**
 * (2026-12-02) A DATE press: is the hidden chart the view Go would give? `want` = { date, width }, the anchor the widget
 * now holds (dateBoxNav anchorFor: the function Go itself calls). The FRONT is not at that date yet, so nothing of its
 * frame is compared: an anchored chart frames ITS OWN rows at the date (StockChart anchorOwnsFrame, before any lock or
 * pin), and reads back the frame that gives (`anchorFrame`). Alike when the hidden chart holds that very anchor, sits at
 * that frame, found the date in its rows (not `anchorEarliest`) and its rows reach the frame's left edge. This is
 * viewParity's anchored branch with the anchor Go set in place of the front's.
 */
export function dateViewParity(front, shadow, want) {
  const b = viewBlocked(front) || viewBlocked(shadow)
  if (b) return b
  if (!want || !want.date || !(want.width > 0)) return 'view-anchor'
  if (!sameAnchor(want, shadow.anchor)) return 'view-anchor'
  const af = shadow.anchorFrame
  if (!af || shadow.anchorEarliest) return 'view-short'
  if (!near(shadow.frame.fromRight, af.fromRight) || !near(shadow.frame.toRight, af.toRight)) return 'view-frame'
  return shortOf(shadow) ? 'view-short' : 'ok'
}
/** The right-margin fraction of a plot `plotWidthPx` wide (chart/rightMargin.js lastCandlePos), or null. */
function gapFracOf(plotWidthPx) {
  if (!Number.isFinite(plotWidthPx) || plotWidthPx <= 0) return null
  return 1 - lastCandlePos(plotWidthPx)
}
/** The pin's frame for the hidden chart at width `w` ({fromRight, toRight}), or null when it is already there or cannot
 *  be known (see mirrorFrameFor). */
function pinFrameFor(front, shadow, w) {
  const ws = spanOf(shadow.frame)
  const own = Number.isFinite(shadow.pinReserve) ? Math.max(0, shadow.pinReserve) : null
  if (near(w, ws)) {
    const g = gapFracOf(shadow.plotWidthPx)
    if (g == null || own == null) return null
    const pin = -(own + ws * g)
    if (Math.abs(shadow.frame.toRight - pin) <= 0.5) return null
    return { fromRight: pin + ws, toRight: pin }
  }
  const gf = gapFracOf(shadow.plotWidthPx) ?? gapFracOf(front.plotWidthPx)
  // without a plot width, the margin is read from the hidden chart itself (its whole right edge, no reserve)
  const gap = gf != null ? gf : (ws > 0 ? Math.max(0, -shadow.frame.toRight) / ws : 0)
  const reserve = gf == null ? 0 : own != null ? own : Math.max(0, Math.round(-shadow.frame.toRight - ws * gap))
  const toRight = -(reserve + w * gap)
  return { fromRight: toRight + w, toRight }
}
/**
 * The frame that prepares the hidden chart in the front's view MODE (StockChart restoreView): the front's locks (view
 * lock, replay view lock) and the frame they give its symbol, or, with none framing it, the front's WIDTH pinned as the
 * switch pins it. null when it is already there, or when nothing may be mirrored (a hand-set price scale, a running
 * replay, a lock past the newest bar). The pin's `reserve` is the one the hidden chart says a switch would use now
 * (`pinReserve`, StockChart getDateMeta), or else is read back from its current pin: its right edge minus its width's
 * margin. (review of #2932) The widths alike, the hidden chart is still re-pinned when its right edge is more than half a
 * bar off that pin: the widget was resized while it was hidden (a new plot width, a new margin), or a D/W/M chart got
 * today's first bar while pinned (its reserve went, the library moved the range). Only with its own plot width and
 * pinReserve: without them the pin is not known.
 */
export function mirrorFrameFor(front, shadow, ctx = {}) {
  if (viewBlocked(front) || viewBlocked(shadow)) return null
  // (owner, 2026-11-27) never over a date anchor: each chart frames its own symbol at it (the prop both layers get)
  if (front.anchor || shadow.anchor) return null
  const locksAlike = sameLocks(front, shadow)
  const l = lockOf(front)
  const modeOf = (f) => ({ fromRight: f.fromRight, toRight: f.toRight, activeRange: null, locked: !!l, lock: l ? { ...l } : null,
    replayLock: front.replayLock ? { ...front.replayLock } : null })
  const lf = lockFrameFor(front, ctx.tf)
  if (lf && lf.refuse) return null
  if (lf) {
    if (locksAlike && near(shadow.frame.fromRight, lf.fromRight) && near(shadow.frame.toRight, lf.toRight)) return null
    return modeOf(lf)
  }
  const w = spanOf(front.frame)
  if (!(w > 0)) return null
  const pin = pinFrameFor(front, shadow, w)
  if (pin) return modeOf(pin)
  return locksAlike ? null : modeOf(shadow.frame)
}
/**
 * (E1) THE VIEW CHECK OF A SESSION PRESS. MEASURED on the real chart (extFlip.equality.test.jsx: a real StockChart on a
 * real lightweight-charts): today's toggle keeps the frame COUNTED FROM THE NEWEST BAR exactly, and the locks it holds
 * (at present, panned into history, under a view lock, under one past the newest bar alike: neither the symbol nor the
 * timeframe changes, so no switch frames it). So the hidden chart is alike when it holds the same locks and sits at that
 * same frame, its rows covering it, nothing overriding the frame on either; never at a date or in replay.
 */
export function extViewParity(front, shadow) {
  const b = viewBlocked(front) || viewBlocked(shadow)
  if (b) return b
  if (front.anchor || shadow.anchor) return 'view-anchor'
  if (front.replayLock || shadow.replayLock) return 'view-lock'
  if (!sameLocks(front, shadow)) return 'view-lock'
  if (!near(shadow.frame.fromRight, front.frame.fromRight) || !near(shadow.frame.toRight, front.frame.toRight)) return 'view-frame'
  if (shortOf(shadow)) return 'view-short'
  return 'ok'
}
/** (E1) The frame that prepares the session layer in the front's view: the front's own frame (counted from the newest
 *  bar) and its locks, as the toggle keeps them (extViewParity). null when it is already there, or when nothing may be
 *  mirrored (a hand-set price scale, a running replay, a date, a replay view lock). */
export function extMirrorFrameFor(front, shadow) {
  if (viewBlocked(front) || viewBlocked(shadow)) return null
  if (front.anchor || shadow.anchor || front.replayLock) return null
  if (sameLocks(front, shadow) && near(shadow.frame.fromRight, front.frame.fromRight) && near(shadow.frame.toRight, front.frame.toRight)) return null
  const l = lockOf(front)
  return { fromRight: front.frame.fromRight, toRight: front.frame.toRight, activeRange: null, locked: !!l, lock: l ? { ...l } : null, replayLock: null }
}
/**
 * (2026-11-28, sweep 2 COV-zo-h4h2-arrows: 24 of 24 refused 'view-frame', 24 flips the sweep before) WHAT A VIEW REFUSAL
 * COMPARED: both charts' frames (counted from the newest bar), their locks, rows, plot widths and pins, and the frame the
 * front's lock gives the next symbol. Diagnostics only: logged with the decision (doubleBufferStats().log[].view).
 */
export function viewDetail(front, shadow, ctx = {}) {
  const r1 = (v) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : v ?? null)
  const of = (m) => (!m ? null : {
    fromRight: r1(m.frame?.fromRight), toRight: r1(m.frame?.toRight), locked: !!m.frame?.locked,
    lock: m.frame?.lock ? { anchorFrac: r1(m.frame.lock.anchorFrac), width: r1(m.frame.lock.width), tf: m.frame.lock.tf ?? null } : null,
    replayLock: m.replayLock || null, rows: m.rows ?? null, plotWidthPx: r1(m.plotWidthPx), pinReserve: m.pinReserve ?? null,
    anchor: m.anchor || null, priceAuto: m.priceAuto ?? null,
  })
  let lf = null
  try { lf = front && front.frame ? lockFrameFor(front, ctx.tf) : null } catch { lf = null }
  return { front: of(front), shadow: of(shadow), lockFrame: lf ? { fromRight: r1(lf.fromRight), toRight: r1(lf.toRight), refuse: lf.refuse ?? null } : null, tf: ctx.tf ?? null }
}

/** (N4) Is the mirror's frame still the front's mode at the write? restoreView writes the hidden chart's view lock under
 *  the pane's key, which both layers share (`uct.charts.viewLock.<chartId>`): only the lock the front holds may go there. */
export function mirrorStillFits(frame, front) {
  if (!frame || !front || !front.frame) return false
  return sameLock(frame.locked ? frame.lock : null, lockOf(front)) && sameReplayLock(frame.replayLock ?? null, front.replayLock ?? null)
}

// ─── what happened (diagnostics: window.__uctDoubleBuffer, the flip proof's peek) ────────────────────────────────
// (E1) `extFlips` / `extFallbacks`: session presses that flipped / took today's path (their reasons are in `why` and in
// the log, `press: 'ext'`); the rig reads them off window.__uctDoubleBuffer
const _stats = { flips: 0, switches: 0, why: {}, retargets: 0, freshened: 0, freshenMissed: 0, freshenRefused: 0, freshenBy: {}, presses: {}, pendingAtPress: {}, stalePending: {}, contentFlips: 0, extFlips: 0, extFallbacks: 0, last: [], log: [] }
/** lib/interactionSpeed.js `INTERACTION_GLOBAL` (pinned equal by interactionSpeed.test): the page's interaction counts. */
const INTERACTION_GLOBAL = '__uctInteractionSpeed'
export function doubleBufferStats() { return _stats }
/** (E1) The session presses' counters (the fallback count): `{flips, fallbacks}`. */
export function extFlipStats() { return { flips: _stats.extFlips, fallbacks: _stats.extFallbacks } }
/** One press's decision: `extra.sinceSet` / `extra.sinceReport`: ms since the hidden pane was set to its row / since its
 *  chart last reported (null: never), so a live A/B can tell a slow retarget from a slow chart. */
export function noteDecision(d, sym, extra = {}) {
  if (d.flip) _stats.flips += 1
  else _stats.switches += 1
  if (d.flip && d.byContent) _stats.contentFlips += 1
  if (extra.press === 'ext') { if (d.flip) _stats.extFlips += 1; else _stats.extFallbacks += 1 }
  _stats.why[d.why] = (_stats.why[d.why] || 0) + 1
  // (2026-12-02, #3744) per press kind: presses, and those decided while the layer read had a hidden re-render waiting
  const kind = extra.press ?? 'sym'
  _stats.presses[kind] = (_stats.presses[kind] || 0) + 1
  if (extra.pend) _stats.pendingAtPress[kind] = (_stats.pendingAtPress[kind] || 0) + 1
  // ⛔ (review of #3744, rig 46981299642: owner board pendingAtPress 68 of 200, freshenBy 1) PENDING IS NOT STALE. Any
  // BASE change of the key leaves a hidden re-render waiting (a stamp such as verifiedThrough, a tail answer restating the
  // rows, a live frame that is not developing-only: registry `isDevOnlyChange`), and while the bars the layer drew are
  // still the store's (the same array, or the same bars: flipDecision) the flip is proved, 'flip', or the press is
  // refused for another reason ('shadow-other-row': `pend` is read on the layer decide picked). The number the freshener answers for is
  // `stalePending`: refused 'stale' WITH a re-render waiting. Each is freshened (`freshenBy`), or the press was a
  // group's and a sibling would not flip (handoffGroups.freshenGroup: all or none; the log's entries of that press say
  // why), or the freshen ran and lost the race (`freshenRefused`). `pend` is on every log entry.
  if (extra.pend && !d.flip && d.why === 'stale') _stats.stalePending[kind] = (_stats.stalePending[kind] || 0) + 1
  _stats.last.push(`${sym}:${d.why}`)
  if (_stats.last.length > 32) _stats.last.splice(0, _stats.last.length - 32)
  // (2026-12-02) the stage clocks: `sinceSched` the widget's re-target scheduled, `sinceAsk` issued for that layer, `sinceSet`
  // committed, `sinceReport` its chart reported, `sincePress` the press before; `view`: what a refusal compared
  _stats.log.push({ sym, why: d.why, sinceSet: extra.sinceSet ?? null, sinceReport: extra.sinceReport ?? null, sinceAsk: extra.sinceAsk ?? null, sinceSched: extra.sinceSched ?? null, sincePress: extra.sincePress ?? null, press: extra.press ?? 'sym', pend: !!extra.pend, ...(extra.view ? { view: extra.view } : {}) })
  if (_stats.log.length > 64) _stats.log.splice(0, _stats.log.length - 64)
  try { if (typeof window !== 'undefined') window.__uctDoubleBuffer = _stats } catch { /* no window */ }
  // (2026-12-02) ...and counted for every member (lib/interactionSpeed.js `buf`: flip or the refusal's reason, per press
  // type; a reason and a count, never the symbol)
  try { if (typeof window !== 'undefined') window[INTERACTION_GLOBAL]?.buffer?.(extra.press ?? 'sym', d.why) } catch { /* a measurement only */ }
}
export function noteRetarget() { _stats.retargets += 1 }
export function __resetDoubleBufferStatsForTests() {
  _stats.freshenBy = {}; _stats.presses = {}; _stats.pendingAtPress = {}; _stats.stalePending = {}
  _stats.flips = 0; _stats.switches = 0; _stats.why = {}; _stats.retargets = 0; _stats.freshened = 0; _stats.freshenMissed = 0; _stats.freshenRefused = 0; _stats.contentFlips = 0; _stats.extFlips = 0; _stats.extFallbacks = 0; _stats.last.length = 0; _stats.log.length = 0
}
/** (2026-11-28) a press brought a 'stale' shadow current in its own task (useDoubleBuffer's freshener); `ran`: a waiting
 *  re-render ran (false: none was waiting, the press keeps the normal switch). */
/** `flips`: the decision after the freshen would flip (false: freshened, then refused anyway; a loss the rig must see) */
export function noteFreshen(ran, flips = true, kind = 'sym') {
  if (!ran) { _stats.freshenMissed += 1; return }
  _stats.freshened += 1
  _stats.freshenBy[kind] = (_stats.freshenBy[kind] || 0) + 1
  if (!flips) _stats.freshenRefused += 1
}

// ─── the re-target lane: ONE hidden layer re-targets at a time, page-wide (2026-11-28) ───────────────────────────
// MEASURED (cloud rig, zo-m1-arrows, 2026-11-28 profiles): after a flip on a board with two charts in the group, BOTH
// widgets' hidden layers took the row ahead in the SAME transition (each widget's retarget is scheduled after the same
// paint), so React rendered and committed both panes together: one chart's render (~30 ms) and its data pass (candles,
// volume, every indicator's `setData` over a zoomed-out view, ~35 ms) twice over, in tasks of 65-90 ms at about
// key+100 and key+170 ms. A press in that window waited for them.
// The lane starts one widget's re-target, then holds every other until that layer's chart has REPORTED the row (its
// whole pass committed: chart/layerPaint.js) or RETARGET_SETTLE_MAX_MS passed, and starts the next in a later task.
// ⛔⛔ NO FLIP EVER LANDS ON A HALF-RETARGETED LAYER, lane or not: the layer's report of the row it held is cleared when
// the re-target is ISSUED (React renders its chart with the new row before the transition commits, and a chart writes
// refs while rendering), a late pass of the old row cannot write it back while the re-target is pending (useDoubleBuffer
// `issuedRef`), and flipDecision flips only to a layer whose chart reported the pressed row after its pass
// (useDoubleBuffer `decide`). A press for either row of such a layer is refused: the press takes the normal path.
/** The most a re-target holds the lane while its chart has not reported (no bars yet for the row, a failed pass). */
export const RETARGET_SETTLE_MAX_MS = 400
const _lane = { busy: null, q: [], armed: null }   // `armed`: the cancel of the next start, waiting for the paint
/** Ask the lane to run `start` for `owner` (a widget). `start()` returns true when it issued a re-target; it then
 *  holds the lane until `retargetSettled(owner)`. A newer request from the same owner replaces a queued one. */
export function requestRetarget(owner, start) {
  _lane.q = _lane.q.filter((e) => e.owner !== owner)
  _lane.q.push({ owner, start })
  if (!_lane.busy) _pumpLane()
}
/** The owner's re-targeted layer reported its row: the lane goes to the next widget (in a later task). */
export function retargetSettled(owner) {
  if (_lane.busy && _lane.busy.owner === owner) _releaseLane()
}
/** The owner is gone or re-scheduling: its queued request is dropped, and the lane it holds is released. */
export function cancelRetarget(owner) {
  _lane.q = _lane.q.filter((e) => e.owner !== owner)
  if (_lane.busy && _lane.busy.owner === owner) _releaseLane()
}
/** (rails) who holds the lane, and who waits */
export function retargetLaneState() { return { busy: _lane.busy ? _lane.busy.owner : null, queued: _lane.q.map((e) => e.owner) } }
function _releaseLane() {
  clearTimeout(_lane.busy.timer)
  _lane.busy = null
  if (_lane.q.length && !_lane.armed) {
    // the next widget's re-target in a LATER task: never in the commit that reported the last one
    // ⛔ (2026-12-02, the flipped press's key-to-content) ...AND NEVER BETWEEN A PRESS AND ITS PAINT. The request was
    // input-quiet when it was queued, but it can wait here up to RETARGET_SETTLE_MAX_MS, and a press meanwhile (a widget
    // of another group: its own symbol did not move, so nothing cancelled it) found its transition, its hidden chart's
    // commit and setData started in the task right after the key. It starts after the next paint, once input is quiet.
    // ⛔ (#3753 review, 4) ...and never inside the call that released it: on a hidden document afterPaint runs at once,
    // and input may be quiet already; the start (another widget's run()) would run inside retargetSettled /
    // cancelRetarget, in that widget's report or cleanup. It always takes a task of its own.
    let live = true
    let quiet = null
    let off = null
    let timer = 0
    const cancel = () => { live = false; if (off) off(); if (quiet) quiet(); clearTimeout(timer) }
    _lane.armed = cancel
    off = afterPaint(() => {
      if (!live) return
      quiet = whenInputQuiet(() => {
        if (!live) return
        timer = setTimeout(() => { if (!live) return; live = false; if (_lane.armed === cancel) _lane.armed = null; if (!_lane.busy) _pumpLane() }, 0)
      }, { sync: true })
    })
  }
}
function _pumpLane() {
  while (!_lane.busy && _lane.q.length) {
    const e = _lane.q.shift()
    let issued = false
    try { issued = e.start() === true } catch { issued = false }
    if (!issued) continue
    const held = { owner: e.owner, timer: 0 }
    held.timer = setTimeout(() => { if (_lane.busy === held) _releaseLane() }, RETARGET_SETTLE_MAX_MS)
    _lane.busy = held
  }
}
export function __resetRetargetLaneForTests() {
  if (_lane.busy) clearTimeout(_lane.busy.timer)
  if (typeof _lane.armed === 'function') _lane.armed()
  _lane.busy = null; _lane.q = []; _lane.armed = null
}
