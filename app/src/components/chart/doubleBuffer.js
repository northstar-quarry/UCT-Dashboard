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
import { lastCandlePos, lockInPast } from './rightMargin'
import { MIN_BAR_SPACING } from './zoomOutLimit'
import { isIntradayTf } from '../../data/barStore/types'
import { afterPaint } from '../../utils/afterPaint'
import { whenInputQuiet, noteTransitionStarved, transitionsStarve, __resetTransitionStarveForTests } from './boardVisibility'
import { isDesktopApp } from '../../lib/desktopBridge'
import { samePictureRefusal, noteSamePicture, samePictureStats, samePictureWhy, __resetSamePictureStatsForTests } from './samePicture'
import { pressHandScaleOn, pressReplayDayOn } from './pressSwitch'

export const DOUBLE_BUFFER_KEY = 'uct.doubleBuffer'
/** The touch tier: one chart, a phone's memory. No shadow there (owner ruling, 2026-11-27). */
export const TOUCH_TIER_QUERY = '(max-width: 1024px), (pointer: coarse)'
/** The most shadows a board holds (each one a second chart's canvases, ~25-40 MB at DPR 2). */
export const MAX_SHADOWS = 2
/**
 * ⭐ (2026-12-11) ...UNLESS THE BOARD HAS MORE CHARTS, UP TO BOARD_SHADOWS_MAX: a board of 3 or 4 charts gives each its own
 * (`boardShadowCap`). With 2 on a board of four linked charts, a press flipped two and switched the other two the normal
 * way, in the press. Measured (rig, production build, the same 48 tickers each way, each arm first once, PC load ~40%):
 * 37 of 48 presses within 60 ms with 4 against 11 of 48 with 2, the same ticker 12-16 ms faster at the median. The cost
 * is the extra hidden charts' canvases: +33-35 MB each in Chrome after garbage collection (8-chart blocks, 2 -> 8).
 * A board of 5 or more charts keeps MAX_SHADOWS, and so does a device that reports BOARD_SHADOWS_MIN_DEVICE_GB of memory
 * or less (navigator.deviceMemory; one that reports none is not limited by it).
 */
export const BOARD_SHADOWS_MAX = 4
export const BOARD_SHADOWS_MIN_DEVICE_GB = 4
/**
 * ⭐ (2026-12-11, owner's lead ruling: "the +222 MB is worth it, speed is the goal") ...AND A BOARD OF 5 TO 8 CHARTS GIVES EACH
 * ITS OWN TOO (BIG_BOARD_SHADOWS_MAX), ON A DEVICE THAT REPORTS BIG_BOARD_MIN_DEVICE_GB OF MEMORY OR MORE (navigator.deviceMemory,
 * which the desktop app reports as Chrome does; isDesktopApp decides only where no memory is reported). Measured on eight
 * linked charts (rig, 2026-12-11): with 2 shadows 34 of 160 charts flipped (median paint 126 ms) and 120 switched the normal
 * way (median 250 ms). The cost, per board of 8 charts (2 -> 8 shadows; untraced ABBA, 2026-12-12, 4 arms each, after a forced
 * garbage collection): +327 MB across all Chrome processes, +304 MB renderer, +143 MB JS heap. (The ruling above was made on
 * an earlier single reading, +222 MB total / +175 MB renderer.) The board's shadows are kept while the member is on another
 * page (board keep-alive), so the cost stays for as long as the board does. A board of more than 8 charts keeps MAX_SHADOWS
 * (unmeasured).
 */
export const BIG_BOARD_SHADOWS_MAX = 8
export const BIG_BOARD_MIN_DEVICE_GB = 8
/** Does this device report that much memory? One that reports none (Safari, Firefox) does not. */
export const reportsBigMemory = (nav = globalThis.navigator) => typeof nav?.deviceMemory === 'number' && nav.deviceMemory >= BIG_BOARD_MIN_DEVICE_GB
/** The shadows a board of `charts` charts may hold (the measurement key above, when set, wins). `desktop`: the desktop app. */
export function boardShadowCap(charts, nav = globalThis.navigator, { desktop } = {}) {
  const cap = shadowCap()
  if (cap !== MAX_SHADOWS) return cap
  if (!Number.isInteger(charts) || charts <= MAX_SHADOWS) return MAX_SHADOWS
  const gb = typeof nav?.deviceMemory === 'number' ? nav.deviceMemory : null
  if (charts <= BOARD_SHADOWS_MAX) return gb != null && gb <= BOARD_SHADOWS_MIN_DEVICE_GB ? MAX_SHADOWS : charts
  if (charts > BIG_BOARD_SHADOWS_MAX) return MAX_SHADOWS
  let app = desktop
  if (app === undefined) { try { app = isDesktopApp() } catch { app = false } }
  return (gb != null ? reportsBigMemory(nav) : !!app) ? charts : MAX_SHADOWS
}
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
/** Take one of the board's shadows for `owner` (`charts`: the charts the board holds now, `boardShadowCap`). Returns the
 *  release, or null when the board has none left (that chart stays single-buffered). Taking it again for the same owner
 *  returns a release too. A board that grows past the cap keeps the shadows already taken; a new one is refused. */
export function acquireShadow(scope, owner, { charts = null } = {}) {
  const s = scope && typeof scope === 'object' ? scope : _NO_SCOPE
  let set = _held.get(s)
  if (!set) { set = new Set(); _held.set(s, set) }
  if (!set.has(owner) && set.size >= boardShadowCap(charts)) return null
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
  return shadowTargetsFor(frontSym, frontTf, habitTf ? [habitTf] : [])[0] || null
}

/**
 * ⭐ (2026-12-03, owner ruling: one hidden layer) WHAT THE HIDDEN LAYER HOLDS, as a list of at most one target: the first
 * row a list (or a typed ticker) names around the front (typed first, else the row ahead; neighborFrames.scanNeighborsFor)
 * at the front's timeframe; with no list, the front's own symbol at its first habitual next timeframe (`habitTfs`).
 */
export function shadowTargetsFor(frontSym, frontTf, habitTfs = []) {
  if (!frontSym) return []
  const row = scanNeighborsFor(frontSym).find((x) => x && x !== frontSym)
  if (row) return [{ sym: row, tf: frontTf }]
  const h = (Array.isArray(habitTfs) ? habitTfs : [habitTfs]).find((x) => x && frontTf && String(x) !== String(frontTf))
  return h ? [{ sym: frontSym, tf: String(h) }] : []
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

/** ⭐ (2026-12-03, the owner's PC: typed and arrow presses refused 'stale' 100-150 ms after the hidden chart reported, its
 *  3,014 rows against the store's 19,320, the newest bar the same: the deep history joined in between) THE SAME VIEW FROM
 *  FEWER OLDER ROWS. The drawn rows are the store's NEWEST rows of now, bar for bar (every drawn bar compared, t/o/h/l/c/v),
 *  and they hold at least `need` rows (paintLog viewNeed: the view's width plus the averages' lookback): the normal switch
 *  would frame the same newest bars and draw the same averages over them; the store's older rows join after the paint,
 *  off screen to the left (the rule a switch already paints under: rows that cover the view paint at once). */
export function barsCurrentFor(now, drawn, need = 0) {
  if (!Array.isArray(drawn) || !drawn.length) return false
  if (now === drawn || barsContentEqual(now, drawn)) return true
  if (!(need > 0) || !Array.isArray(now) || drawn.length < need || now.length <= drawn.length || drawn.length > BARS_EQUAL_MAX) return false
  const off = now.length - drawn.length
  for (let i = drawn.length - 1; i >= 0; i--) {
    const x = now[off + i]
    const y = drawn[i]
    if (!x || !y || typeof x !== 'object' || typeof y !== 'object') return false
    if (x === y) continue
    if (x.t !== y.t || x.c !== y.c || x.h !== y.h || x.l !== y.l || x.o !== y.o || x.v !== y.v) return false
  }
  return true
}

/** ⚡ (2026-12-04, the owner's board in market hours: 3 of 8 presses of a 0.7 s walk refused 'stale' with the drawn rows
 *  and the store's the same count and the same bars but the NEWEST, a live tick having landed after the hidden chart drew)
 *  THE SAME BARS BUT THE DEVELOPING ONE. The drawn rows are the store's of now bar for bar (t/o/h/l/c/v) except the drawn
 *  NEWEST bar, which is the store's bar at the same time (its prices moved), and the store holds at most ONE newer bar (the
 *  minute rolled). Older rows joined in front count as barsCurrentFor counts them (only with `need`, the drawn rows
 *  covering the view). A flip on it shows the developing bar a tick old for one frame: the shown layer's catch-up runs
 *  right after the paint (boardVisibility `showsCurrent === 'tail'`), and live ticks paint the developing bar directly. */
export function barsCurrentButTail(now, drawn, need = 0) {
  if (!Array.isArray(drawn) || drawn.length < 2 || !Array.isArray(now) || drawn.length > BARS_EQUAL_MAX) return false
  const D = drawn.length
  for (const k of [0, 1]) {
    const off = now.length - D - k
    if (off < 0) continue
    if (off > 0 && !(need > 0 && D >= need)) continue
    const last = now[off + D - 1]
    const dl = drawn[D - 1]
    if (!last || !dl || typeof last !== 'object' || typeof dl !== 'object' || last.t !== dl.t) continue
    let ok = true
    for (let i = D - 2; i >= 0; i--) {
      const x = now[off + i]
      const y = drawn[i]
      if (!x || !y || typeof x !== 'object' || typeof y !== 'object') { ok = false; break }
      if (x === y) continue
      if (x.t !== y.t || x.c !== y.c || x.h !== y.h || x.l !== y.l || x.o !== y.o || x.v !== y.v) { ok = false; break }
    }
    if (ok) return true
  }
  return false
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
  // ⛔ (2026-12-03, the owner's 30m chart, Right margin 4: every pressed timeframe refused 'view-frame') THE MEMBER'S OWN
  // RIGHT GAP: the switch lands the newest bar that many bars from the axis, so the prepared frame must too (memberGapOf)
  const mg = memberGapOf(shadow)
  const g = mg != null ? null : gapFracOf(ps)
  if ((mg == null && g == null) || !Number.isFinite(shadow.pinReserve)) return null
  const toRight = -(mg != null ? mg : w * g)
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
const LOCKED_FROM_SLOT = new Set(['D', 'W'])   // (M not proved: refused as before)
/** ⭐ (2026-12-03, the owner's view-locked D chart: every timeframe press refused 'view-dwm') THE PAIRS THE LOCKED TIMEFRAME
 *  FLIP IS PROVED FOR: the TARGET a native intraday timeframe (no developing slot: the switch's frame is the pin of the
 *  front's width, a function of nothing else), from a native intraday timeframe or D / W (the front's
 *  developing slot only widens the width the switch keeps, which the pin reads from the front's frame). INTO W / M, and
 *  INTO D from anything but a native intraday timeframe (see the D arm below),
 *  stays refused (the order its rows arrive in moves the frame: R3), and every custom or multi-period code both ways.
 *  Proved on the real component: StockChart.tfFlipLockedParity R8 (D/W -> 60/15/5 under each lock). */
export function lockedFlipPair(ctx) {
  // ⭐ (2026-12-04, production: 1D picked after a range button took the normal switch, 32-64 ms) INTO D FROM A NATIVE
  // INTRADAY TIMEFRAME: with the day now developing already in D's rows (no developing-slot reserve: the server's D rows
  // carry today's bar) the switch's frame is the pin of the front's width, as between two intraday timeframes, and it
  // settles there with the D cache a session behind at the press too. With a reserve the hidden chart is refused below
  // ('view-reserve'). Proved on the real component: StockChart.tfFlipLockedParity R9 / R9b / R9c. W and M targets, and a
  // D / W front into D, stay refused (R3).
  if (ctx && String(ctx.tf) === 'D' && lockedFlipTf(ctx.fromTf)) return true
  return !!ctx && lockedFlipTf(ctx.tf) && (lockedFlipTf(ctx.fromTf) || (ctx.fromTf != null && LOCKED_FROM_SLOT.has(String(ctx.fromTf))))
}
const intradayPair = lockedFlipPair
function lockedTfParity(front, shadow, ctx = {}) {
  const b = pressBlocked(front, shadow)
  if (b) return b
  // the lock the front keeps through the switch is the lock the shown chart must hold after the flip
  if (!sameLocks(front, shadow)) return 'view-lock'
  // ⛔ (review of #3348, R3) A DEVELOPING-SLOT RESERVE (D/W/M behind the period now developing; intraday never has one) is
  // REFUSED. Measured on the real component (StockChart.tfFlipLockedParity R3, D -> W): the normal switch's frame is not
  // a function of the rows it ends on there (it pinned while the rows had no reserve and kept that right edge as they
  // gained one: one bar from the pin the hidden chart's `pinReserve` gives). Not proved, so never flipped.
  if (!intradayPair(ctx)) return 'view-dwm'
  // (the front's own slot is a D / W / M front's developing period: it only widens the width the pin keeps, read from its
  // frame; the TARGET's is refused, an intraday target never has one)
  if (shadow.pinReserve > 0 || (front.pinReserve > 0 && lockedFlipTf(ctx.fromTf))) return 'view-reserve'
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
 * (`uct.press.handScale`) a hand-set price scale is no bar: `vert: true` asks the hidden chart to put its own as the switch leaves it
 * (StockChart restoreView), and only when it does not stand so already.
 */
export function tfMirrorFrameFor(front, shadow, ctx = {}) {
  const hand = handScale(front, shadow)
  if (viewBlocked(front, !hand) || viewBlocked(shadow, !hand)) return null
  if (!lockedTfPress(front, shadow)) return null
  const stands = !hand || scaleStands(front, shadow)
  if (!intradayPair(ctx) || shadow.pinReserve > 0 || (front.pinReserve > 0 && lockedFlipTf(ctx.fromTf))) return null   // refused (lockedTfParity): nothing to prepare
  const want = tfPinFrameFor(front, shadow)
  if (!want) return null
  if (stands && sameLocks(front, shadow) && atFrame(shadow, want)) return null
  return { fromRight: want.fromRight, toRight: want.toRight, activeRange: null, locked: true, lock: { ...lockOf(front) }, replayLock: null, ...(stands ? {} : { vert: true }) }
}
/** (2027-01-01, `uct.press.tfShort`) Does the hidden chart of a TIMEFRAME press stand at the pin the ordinary switch gives it (tfPinFrameFor, and the
 *  slot kept for a day, week or month still developing)? Asked of one whose rows are fewer than the view (useDoubleBuffer `decide`): with no view
 *  lock tfViewParity compares the widths alone. False when the pin is not known. */
export function tfAtPin(front, shadow) {
  const want = tfPinFrameFor(front, shadow)
  return !!want && near(shadow.frame.toRight, want.toRight - Math.max(0, shadow.pinReserve))
}

// ─── the flip rule ──────────────────────────────────────────────────────────────────────────────────────────────
/**
 * (2026-12-06) THE SESSION A SYMBOL PRESS ASKS OF THE HIDDEN CHART (`want.ext`). A chart whose symbol fixes its session
 * (a currency pair: every hour, ChartPane `forceExtendedHours`) reports `forced`; any other draws the member's setting.
 * The normal switch redraws the front as the NEXT symbol's chart, so the session it gives is:
 *  - the hidden chart's own, when its symbol fixes it (the front would fix it the same way);
 *  - else the member's setting: the front's, unless the front's symbol fixes its session, then the setting the front
 *    last reported on a symbol that does not (`memberExt`; unknown: the front's, which refuses as before).
 * @returns {boolean}
 */
export function symbolSession(front, shadow, memberExt) {
  if (shadow && shadow.forced) return !!shadow.ext
  if (front && front.forced) return memberExt == null ? !!front.ext : !!memberExt
  return !!(front && front.ext)
}
/**
 * Show the shadow, or switch the front as today?
 * ⭐ (review of #2922, F3) THE SHADOW PROVES WHAT IT SHOWS: its chart REPORTS every pass it committed (chart/layerPaint.js:
 * the symbol, its resolved timeframe and session, and the very bars array it handed the library), and the flip asks the
 * store what that array would be NOW. Nothing is inferred from when a render happened.
 * @param {{sym, tf, ext, settings, cutoff, shown}} want  what the front would show now: the symbol pressed to; the front chart's
 *   OWN last report's timeframe and session (its resolved values); the pane's stored settings (identity: the board hands
 *   both layers the same object); the widget's replay cutoff (change-date mode), or null, and the day its step bar shows (`shown`)
 * @param {{sym, tf, ext, bars, settings, cutoff}|null} report  the shadow chart's last committed pass (`settings`: the
 *   widget's settings when it reported; `cutoff`: the replay cutoff it drew under; `shown`: the day it cut its bars at)
 * @param {(report) => any} barsNow  the bars array the store's base snapshot of that key gives NOW (null: none)
 * @param {() => string} view  'ok', or why the two charts' views differ (F1: viewParity)
 * @returns {{flip: boolean, why: string}}  (`same`: chart/samePicture was asked: true when this flip stands on it, else why
 *   the press was left as it was; 'after': the picture is the same and a later rule refused the press)
 */
export function flipDecision(want, report, barsNow, view) {
  if (!want) return { flip: false, why: 'no-front' }
  if (!report) return { flip: false, why: 'no-shadow' }
  // ⭐ (lane C, zero-network PR 2.1) THE TIMEFRAME-PRESS FORM (`want.press === 'tf'`): the same symbol at the timeframe
  // pressed (`want.tf`: the code the bar pressed, which a plain ticker's chart resolves to itself; any other resolution
  // refuses on 'tf' below). Not in change-date mode: an intraday replay reads a window per timeframe, its switch has its
  // own warm (prefetchReplayTimeframes), and a hidden chart is never proved against it here.
  if (want.press === 'tf' && want.cutoff) return { flip: false, why: 'tf-replay' }
  // (2027-01-01, `uct.press.dateSwap`) THE DATE-PRESS FORM (`want.press === 'date'`): the same symbol and timeframe at the date
  // typed. Never in change-date mode, never to the present (its frame is another rule's).
  if (want.press === 'date' && (want.cutoff || !want.anchor)) return { flip: false, why: 'date-replay' }
  // (owner, 2026-11-27; it was F6's refusal of any replay) change-date mode: the hidden chart drew under the front's
  // cutoff, or it shows other bars than the switch would (StockChart cuts every bar after it; intraday reads its window)
  if ((want.cutoff || null) !== (report.cutoff || null)) return { flip: false, why: 'cutoff' }
  // ⛔ (2027-01-02) ...AND CUT AT THE SAME CANDLE. The step bar moves the day SHOWN (`shown`) while the day the bars were loaded to stands: a
  // hidden chart one step behind was made from the very same array, so the proof of the bars below cannot tell it from the right one, and
  // it would show one candle too many (the next day, in a replay) or too few.
  if (want.cutoff && (want.shown || want.cutoff) !== (report.shown || report.cutoff)) return { flip: false, why: 'cutoff' }
  // (owner, 2026-11-27) the date the member went to (the date box's anchor, `date|width`): drawn under the same one
  if ((want.anchor || null) !== (report.anchor || null)) return { flip: false, why: 'anchor' }
  if (report.sym !== want.sym) return { flip: false, why: 'sym' }
  if (want.tf == null || report.tf !== want.tf) return { flip: false, why: 'tf' }
  if (!!report.ext !== !!want.ext) return { flip: false, why: 'session' }
  if (report.settings !== want.settings) return { flip: false, why: 'settings' }
  let now = null
  try { now = barsNow ? barsNow(report) : null } catch { now = null }
  // ⭐ (2026-12-02, PR 4: 'stale' was 22 of 101 refusals on the rig with NO hidden re-render waiting) CURRENT BY CONTENT.
  // The rule protects one thing: a flip never shows bars other than the ones the normal switch would draw now. The same
  // ARRAY proves that; so do the same BARS in another array (a derived timeframe made again, a snapshot's legacy array
  // rebuilt): every bar compared, t/o/h/l/c/v, nothing sampled (barsContentEqual). Any bar that differs is still 'stale'.
  // (barsCurrentFor) ...or the store's newest rows ARE the drawn ones, covering the view (`want.need`), older rows joined since
  // ⚡ (2026-12-04) ...or the same bars but the developing one (barsCurrentButTail): a flip with its catch-up after the paint
  if (!report.bars) return { flip: false, why: 'stale' }
  const tail = !barsCurrentFor(now, report.bars, want.need || 0)
  // ⚡ (2026-12-29, chart/samePicture) ...or the rows differ only where a regular-hours view draws nothing (the pre- and
  // post-market rows the server's first answer joined to a device's copy), or further back than an extended view and its
  // studies read (`want.seen(report)`: that view's width, and is the newest bar forming): the same picture, caught up after
  // the paint
  let same = false
  if (tail && !barsCurrentButTail(now, report.bars, want.need || 0)) {
    let seen = null
    try { seen = want.seen ? want.seen(report) : null } catch { seen = null }
    const no = samePictureRefusal(report, now, want.need || 0, seen)
    if (no) return no === 'off' ? { flip: false, why: 'stale' } : { flip: false, why: 'stale', same: no }
    same = true
  }
  let v = 'view-unknown'
  try { v = view ? view() : 'ok' } catch { v = 'view-unknown' }
  if (v !== 'ok') return same ? { flip: false, why: v, same: 'after' } : { flip: false, why: v }
  if (same) return { flip: true, why: 'flip', byContent: true, tail: true, same: true }
  if (tail) return { flip: true, why: 'flip', byContent: true, tail: true }
  // `byContent`: current by its bars, not by the array (counted per press: doubleBufferStats().contentFlips)
  return now !== report.bars ? { flip: true, why: 'flip', byContent: true } : { flip: true, why: 'flip' }
}

// ─── the view (review of #2922, F1; the typed-Enter dry run, 2026-11-27; the view mode, 2026-11-27) ─────────────
// What frames the NEXT symbol on a normal switch on /charts (StockChart's symbol-switch branch, in this order):
//   1. a REPLAY VIEW LOCK (a pan or zoom in change-date mode; replay only): `to = rows - barsFromRight`, its width;
//   2. a VIEW LOCK (a range button writes one, as a pan or a zoom does; tf-tagged): the newest bar at `anchorFrac` of
//      `width` (`from = lastIdx - anchorFrac x width`); one that stands in the past (the newest bar past the right edge,
//      rightMargin.js `lockInPast`) frames no next symbol, the pin does (2027-01-02; before, the default zoom);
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
/** The member's OWN right gap in bars (Chart Settings > Right margin, or its handle on the axis), or null: it replaces the width fraction in
 *  every pin the chart makes (rightMargin.js pinNewestRange `memberGapBars`), so it does in every pin prepared here. */
const memberGapOf = (m) => (Number.isFinite(m.memberGapBars) && m.memberGapBars >= 0 ? m.memberGapBars : null)
const spanOf = (f) => f.fromRight - f.toRight
const _same = (a, b) => (a == null && b == null) || (Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= 1e-6)
/** What overrides a chart's frame whatever its locks. `price` false: the price scale is judged apart (`scaleStands`). */
function viewBlocked(m, price = true) {
  if (!m || !m.frame || !Number.isFinite(m.frame.fromRight) || !Number.isFinite(m.frame.toRight)) return 'view-unknown'
  if (price && m.priceAuto === false) return 'view-price'
  // A replay that PLAYS moves the day shown several times a second: no hidden chart keeps up with it, and a press there is the full redraw.
  // ⭐ (2027-01-02, `uct.press.replayDay`) ONE THAT STANDS IS NO REASON. `mode` was the old bar-by-bar replay's word when this line was written
  // (2026-11-27, the day change-date mode was made instant on the owner's word: the cutoff rule in flipDecision); since the step bar
  // (2026-12-08) the front's chart says it of change-date mode itself, and every press in one was the full redraw again (95 of the 925 refusals
  // of 2026-12-31, all of them the front's: a hidden chart holds no step bar). What must be alike is asked where the rest of it is: the
  // day the bars were loaded to and the candle they are cut at (flipDecision), the view and its replay lock (viewParity).
  const r = m.replay
  if (r && (r.on || r.playing || (r.mode && !pressReplayDayOn()))) return 'replay'
  return null
}
/** ⭐ (2027-01-02, `uct.press.handScale`) A PRICE SCALE DRAGGED BY HAND IS NOT CARRIED TO THE NEXT CHART; ITS PROPORTIONS ARE. A press that
 *  changes the symbol or the timeframe lets go of the dragged range and fits the next rows (StockChart updateChart: the pin off, `autoScale`
 *  on) between the margins the view lock holds (`top` / `bottom`: a drag of the price axis writes them, they outlive a reload), or the
 *  chart's own. So the front's scale says nothing about the next picture; the hidden chart must stand as that press would leave it. Until
 *  then every press of a member who had once dragged the scale was the normal switch (357 of the 925 refusals of 2026-12-31).
 *  Only where both charts say how their scales stand (`vert`, StockChart getDateMeta). A DATE press keeps the front's symbol and timeframe,
 *  and with them the dragged range: dateViewParity asks as before. */
const handScale = (front, shadow) => !!(front && front.vert && shadow && shadow.vert) && pressHandScaleOn()
/** Does the hidden chart's price scale stand as such a press leaves it? `next`: the margins the front's lock gives the next chart, or null. */
function scaleStands(front, shadow) {
  const v = shadow.vert
  const want = front.vert.next
  if (v.auto !== true || v.pinned) return false
  if (!want) return v.held == null
  return v.held != null && _same(v.held.top, want.top) && _same(v.held.bottom, want.bottom) && _same(v.top, want.top) && _same(v.bottom, want.bottom)
}
/** viewBlocked, asked of both charts of a symbol or timeframe press. */
function pressBlocked(front, shadow) {
  const hand = handScale(front, shadow)
  const b = viewBlocked(front, !hand) || viewBlocked(shadow, !hand)
  if (b || !hand || scaleStands(front, shadow)) return b
  return !front.anchor && !sameLocks(front, shadow) ? 'view-lock' : 'view-price'
}
/** The view lock a chart holds (StockChart userLockedViewRef, as getDateMeta reads it back), or null. */
const lockOf = (m) => (m.frame.locked && m.frame.lock ? m.frame.lock : null)
const sameLock = (a, b) => (!a && !b) || (!!a && !!b && _same(a.anchorFrac ?? null, b.anchorFrac ?? null) && _same(a.width ?? null, b.width ?? null)
  && (a.tf ?? null) === (b.tf ?? null) && _same(a.top ?? null, b.top ?? null) && _same(a.bottom ?? null, b.bottom ?? null))
const sameReplayLock = (a, b) => (!a && !b) || (!!a && !!b && _same(a.barsFromRight, b.barsFromRight) && _same(a.width, b.width))
const sameLocks = (front, shadow) => !!lockOf(front) === !!lockOf(shadow) && sameLock(lockOf(front), lockOf(shadow))
  && sameReplayLock(front.replayLock ?? null, shadow.replayLock ?? null)
/** The frame the switch gives the next symbol under the front's locks ({fromRight, toRight}), or null: no lock frames it (the pin does; so it does
 *  under a lock that stands in the past: rightMargin.js `lockInPast`, StockChart `hLockFrames`). */
function lockFrameFor(front, tf) {
  const rl = front.replayLock
  if (rl && Number.isFinite(rl.barsFromRight) && rl.width > 0) return { fromRight: rl.barsFromRight - 1 + rl.width, toRight: rl.barsFromRight - 1 }
  const l = lockOf(front)
  if (l && Number.isFinite(l.anchorFrac) && l.width > 0 && (l.tf == null || l.tf === tf) && !lockInPast(l)) {
    return { fromRight: l.anchorFrac * l.width, toRight: (l.anchorFrac - 1) * l.width }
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
  if (!lf || !(plotWidthPx > 0)) return lf
  const most = plotWidthPx / MIN_BAR_SPACING - 1
  const w = lf.fromRight - lf.toRight
  return w > most ? { fromRight: lf.toRight + most, toRight: lf.toRight } : lf
}
const sameAnchor = (a, b) => (!a && !b) || (!!a && !!b && a.date === b.date && _same(a.width, b.width))
/** The hidden chart's history does not reach its frame's left edge (the switch would wait for the rows that cover it). */
const shortOf = (m) => Number.isFinite(m.rows) && m.frame.fromRight > m.rows - 1 + 0.5
/** 'ok' when the normal switch from the front's view would frame the symbol as the hidden chart shows it: the same
 *  locks, at the frame they give it (or, with none framing it, the same width), its history covering that frame; nothing
 *  that overrides the frame on either (a running replay; a hand-set price scale, unless the hidden chart's stands as the switch leaves
 *  it: `scaleStands`). `ctx.tf`: the front chart's timeframe. */
export function viewParity(front, shadow, ctx = {}) {
  const b = pressBlocked(front, shadow)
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
  if (lf) {
    // the frame the normal switch draws on the hidden chart's own axis (lockFrameOnAxis), bar for bar
    const want = lockFrameOnAxis(lf, shadow.plotWidthPx)
    if (!near(shadow.frame.fromRight, want.fromRight) || !near(shadow.frame.toRight, want.toRight)) return 'view-frame'
  } else if (!near(spanOf(front.frame), spanOf(shadow.frame))) return 'view-zoom'
  // (2027-01-02) with no lock framing it the switch pins the newest candle left of the edge. A hidden chart that stands in the past (the front
  // until the last press, left there by the member: the same width, the same lock) is not the picture of the way back to it. Asked before its rows
  // are: 'view-short' is the last answer.
  else if (shadow.frame.toRight > 0.5) return 'view-frame'
  // (2027-01-02) A STEP OF THE REPLAY KEEPS EACH CHART'S VIEW: its newest candle walks toward the edge, the hidden chart's as well. The switch
  // pins the next ticker's again; until the mirror has done so with the hidden chart, its picture stands some candles off that.
  else if (front.replay?.mode && pinFrameFor(front, shadow, spanOf(front.frame))) return 'view-frame'
  if (shortOf(shadow)) return 'view-short'
  return 'ok'
}
/** (`uct.press.dateSwap`) What `useDoubleBuffer` holds a layer at while the widget stands at a date and the layer at none: the
 *  chart a date press hid, left as it was drawn. */
export const ANCHOR_PRESENT = 'present'
/**
 * (2027-01-01, `uct.press.dateSwap`) 'ok' when the hidden chart shows what the front would show after Enter on `want` ({date, width}:
 * what the date box sets, dateBoxNav anchorFor). The front is still where it was, so only what overrides a frame is asked of it
 * (a hand-set price scale, a running replay). The hidden chart holds that very date at that very width, sits at the frame the
 * date gives its own rows (on its own axis: a view wider than that axis holds is clamped there, as the jump's own draw clamps it:
 * lockFrameOnAxis), and its rows hold the date and reach the frame's left edge. ⛔ Never a neighbouring day: a date that is not
 * equal refuses, and so does one before the chart's first candle (`anchorEarliest`: its oldest bars, with a note). 'view-short' is
 * the last answer: everything but the rows left of the view matched.
 * The library applies a range at its next draw. Until then the chart reads at the frame it STATED (StockChart `_viewNow`), in full or cut to
 * the axis as wide as it stands then, which is still the last ticker's (`statedView`). Or, where no full pass ran (another date on
 * the same rows), at the old frame, with `anchorUndrawn` (getDateMeta): exactly this frame is stated and not drawn. Either way the
 * first picture it draws is the date's (StockChart.dateSwap.test.jsx R5, R6). Every other part is asked as always.
 */
export function dateViewParity(front, shadow, want) {
  const b = viewBlocked(front) || viewBlocked(shadow)
  if (b) return b
  if (!want || !want.date || !(want.width > 0) || !sameAnchor(want, shadow.anchor ?? null)) return 'view-anchor'
  if (!shadow.anchorFrame || shadow.anchorEarliest) return 'view-anchor'
  const at = (f) => near(shadow.frame.fromRight, f.fromRight) && near(shadow.frame.toRight, f.toRight)
  const stated = shadow.anchorUndrawn === true || at(shadow.anchorFrame)
  if (!stated && !at(lockFrameOnAxis(shadow.anchorFrame, shadow.plotWidthPx))) return 'view-frame'
  return shortOf(stated ? { rows: shadow.rows, frame: shadow.anchorFrame } : shadow) ? 'view-short' : 'ok'
}
/** The rows a chart at a date holds at or before it (its getDateMeta: the date's last bar is half a bar inside the right edge). */
export const rowsAtDate = (m) => (m && m.anchorFrame && Number.isFinite(m.rows) ? Math.round(m.rows - 0.5 - m.anchorFrame.toRight) : 0)
/** The right-margin fraction of a plot `plotWidthPx` wide (chart/rightMargin.js lastCandlePos), or null. */
function gapFracOf(plotWidthPx) {
  if (!Number.isFinite(plotWidthPx) || plotWidthPx <= 0) return null
  return 1 - lastCandlePos(plotWidthPx)
}
/** The pin's frame for the hidden chart at width `w` ({fromRight, toRight}), or null when it is already there (unless
 *  `restate`) or cannot be known (see mirrorFrameFor). */
function pinFrameFor(front, shadow, w, restate = false) {
  const ws = spanOf(shadow.frame)
  const own = Number.isFinite(shadow.pinReserve) ? Math.max(0, shadow.pinReserve) : null
  // ⛔ (2027-01-02) the member's own right gap, as in tfPinFrameFor: until then this pin had the width fraction alone, and a ticker press of a member
  // with a right margin showed the newest candle at the default place
  const mg = memberGapOf(shadow)
  if (near(w, ws)) {
    const g = mg != null ? 0 : gapFracOf(shadow.plotWidthPx)
    if (g == null || own == null) return null
    const pin = -(own + (mg ?? ws * g))
    if (!restate && Math.abs(shadow.frame.toRight - pin) <= 0.5) return null
    return { fromRight: pin + ws, toRight: pin }
  }
  if (mg != null) {
    const toRight = -((own ?? Math.max(0, Math.round(-shadow.frame.toRight - mg))) + mg)
    return { fromRight: toRight + w, toRight }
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
 * replay). The pin's `reserve` is the one the hidden chart says a switch would use now
 * (`pinReserve`, StockChart getDateMeta), or else is read back from its current pin: its right edge minus its width's
 * margin. (review of #2932) The widths alike, the hidden chart is still re-pinned when its right edge is more than half a
 * bar off that pin: the widget was resized while it was hidden (a new plot width, a new margin), or a D/W/M chart got
 * today's first bar while pinned (its reserve went, the library moved the range). Only with its own plot width and
 * pinReserve: without them the pin is not known.
 * ⭐ (2026-12-28, the review of #6671, finding 2) `ctx.restate` (the press's freshener, useDoubleBuffer `run`): the frame
 * is given even when the hidden chart READS as already there. A chart's pass states its own frame for the library's NEXT
 * draw, counted from the newest bar with the reserve the chart had (StockChart: the view is kept as a distance from the
 * newest bar); until that draw the chart reads at the pin the library's own bookkeeping gives it. Measured on the real
 * chart (StockChart.freshenPass.test.jsx): a daily chart freshened with today's bar read 3.845 bars from the edge right
 * after its pass, the pin, and stood at 4.845 once the library had drawn, where nothing moved it again (the mirror never
 * frames the front). Stating the pin again, after the pass, is what that draw then applies. Still null when the pin is
 * not known or nothing may be mirrored.
 * (`uct.press.handScale`) `vert: true` in the frame: the hidden chart's price scale does not stand as the switch would leave it
 * (`scaleStands`), and StockChart restoreView puts it so. Never said when it stands already.
 */
export function mirrorFrameFor(front, shadow, ctx = {}) {
  const restate = ctx.restate === true
  const hand = handScale(front, shadow)
  if (viewBlocked(front, !hand) || viewBlocked(shadow, !hand)) return null
  // (owner, 2026-11-27) never over a date anchor: each chart frames its own symbol at it (the prop both layers get)
  if (front.anchor || shadow.anchor) return null
  const stands = !hand || scaleStands(front, shadow)
  const locksAlike = stands && sameLocks(front, shadow)
  const l = lockOf(front)
  const modeOf = (f) => ({ fromRight: f.fromRight, toRight: f.toRight, activeRange: null, locked: !!l, lock: l ? { ...l } : null,
    replayLock: front.replayLock ? { ...front.replayLock } : null, ...(stands ? {} : { vert: true }) })
  const lf = lockFrameFor(front, ctx.tf)
  if (lf) {
    if (!restate && locksAlike && near(shadow.frame.fromRight, lf.fromRight) && near(shadow.frame.toRight, lf.toRight)) return null
    return modeOf(lf)
  }
  const w = spanOf(front.frame)
  if (!(w > 0)) return null
  const pin = pinFrameFor(front, shadow, w, restate)
  if (pin) return modeOf(pin)
  return locksAlike ? null : modeOf(shadow.frame)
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
    anchor: m.anchor || null, priceAuto: m.priceAuto ?? null, ...(m.vert ? { vert: m.vert } : {}),
  })
  let lf = null
  try { lf = front && front.frame ? lockFrameFor(front, ctx.tf) : null } catch { lf = null }
  return { front: of(front), shadow: of(shadow), lockFrame: lf ? { fromRight: r1(lf.fromRight), toRight: r1(lf.toRight) } : null, tf: ctx.tf ?? null }
}

/** (N4) Is the mirror's frame still the front's mode at the write? restoreView writes the hidden chart's view lock under
 *  the pane's key, which both layers share (`uct.charts.viewLock.<chartId>`): only the lock the front holds may go there. */
export function mirrorStillFits(frame, front) {
  if (!frame || !front || !front.frame) return false
  return sameLock(frame.locked ? frame.lock : null, lockOf(front)) && sameReplayLock(frame.replayLock ?? null, front.replayLock ?? null)
}

// ─── what happened (diagnostics: window.__uctDoubleBuffer, the flip proof's peek) ────────────────────────────────
const _stats = { flips: 0, switches: 0, why: {}, retargets: 0, presses: {}, pendingAtPress: {}, stalePending: {}, contentFlips: 0, last: [], log: [], samePicture: samePictureStats(), samePictureWhy: samePictureWhy() }
/** lib/interactionSpeed.js `INTERACTION_GLOBAL` (pinned equal by interactionSpeed.test): the page's interaction counts. */
const INTERACTION_GLOBAL = '__uctInteractionSpeed'
export function doubleBufferStats() { return _stats }
/** One press's decision: `extra.sinceSet` / `extra.sinceReport`: ms since the hidden pane was set to its row / since its
 *  chart last reported (null: never), so a live A/B can tell a slow retarget from a slow chart. */
export function noteDecision(d, sym, extra = {}) {
  if (d.flip) _stats.flips += 1
  else _stats.switches += 1
  if (d.flip && d.byContent) _stats.contentFlips += 1
  if (d.same) noteSamePicture(d.flip === true, d.same)
  _stats.why[d.why] = (_stats.why[d.why] || 0) + 1
  // (2026-12-02, #3744) per press kind: presses, and those decided while the layer read had a hidden re-render waiting
  const kind = extra.press ?? 'sym'
  _stats.presses[kind] = (_stats.presses[kind] || 0) + 1
  if (extra.pend) _stats.pendingAtPress[kind] = (_stats.pendingAtPress[kind] || 0) + 1
  // ⛔ (review of #3744, rig 46981299642: owner board pendingAtPress 68 of 200) PENDING IS NOT STALE. Any
  // BASE change of the key leaves a hidden re-render waiting (a stamp such as verifiedThrough, a tail answer restating the
  // rows, a live frame that is not developing-only: registry `isDevOnlyChange`), and while the bars the layer drew are
  // still the store's (the same array, or the same bars: flipDecision) the flip is proved, 'flip', or the press is
  // refused for another reason ('shadow-other-row': `pend` is read on the layer decide picked). `stalePending`: refused
  // 'stale' WITH a re-render waiting (the normal switch draws the bars of now; with chart/pressSwitch `pressFreshenOn` a
  // board press that can swap runs it first and never gets here: `freshened`, below). `pend` is on every log entry.
  if (extra.pend && !d.flip && d.why === 'stale') _stats.stalePending[kind] = (_stats.stalePending[kind] || 0) + 1
  _stats.last.push(`${sym}:${d.why}`)
  if (_stats.last.length > 32) _stats.last.splice(0, _stats.last.length - 32)
  // ⚡ (2026-12-28, design A) a press whose hidden layer was FRESHENED in the press (`extra.fresh`): it swapped (`swap`), or
  // it was React-rendered after all (`freshenLost`: the count the two-phase ask keeps at 0). `fresh` / `swap` on its log entry.
  if (extra.fresh) { if (extra.swap) _stats.freshenSwapped += 1; else _stats.freshenLost += 1 }
  // (2026-12-02) the stage clocks: `sinceSched` the widget's re-target scheduled, `sinceAsk` issued for that layer, `sinceSet`
  // committed, `sinceReport` its chart reported, `sincePress` the press before; `view`: what a refusal compared
  _stats.log.push({ sym, why: d.why, same: d.same ?? null, sinceSet: extra.sinceSet ?? null, sinceReport: extra.sinceReport ?? null, sinceAsk: extra.sinceAsk ?? null, sinceSched: extra.sinceSched ?? null, sincePress: extra.sincePress ?? null, press: extra.press ?? 'sym', pend: !!extra.pend, ...(extra.view ? { view: extra.view } : {}), ...(extra.fresh ? { fresh: true, swap: !!extra.swap } : {}) })
  if (_stats.log.length > 64) _stats.log.splice(0, _stats.log.length - 64)
  try { if (typeof window !== 'undefined') window.__uctDoubleBuffer = _stats } catch { /* no window */ }
  // (2026-12-02) ...and counted for every member (lib/interactionSpeed.js `buf`: flip or the refusal's reason, per press
  // type; a reason and a count, never the symbol)
  try { if (typeof window !== 'undefined') window[INTERACTION_GLOBAL]?.buffer?.(extra.press ?? 'sym', d.why) } catch { /* a measurement only */ }
}
export function noteRetarget() { _stats.retargets += 1 }
// ⚡⚡ (2026-12-28, the press profile, design A: freshen, then swap; useDoubleBuffer's freshener) WHAT THE FRESHENS DID, for the
// count test and the rig (`window.__uctDoubleBuffer`): `freshened` a press ran a drawn, stale hidden layer's waiting
// re-render in its own task; `freshenMissed` it was asked and nothing was waiting any more; `freshenRefused` the layer was
// freshened and its chart still did not swap (the freshens then stop for useDoubleBuffer FRESHEN_LOST_BACKOFF_MS);
// `freshenSwapped` / `freshenLost` (noteDecision) the presses that swapped after a freshen / were React-rendered after one;
// `freshenBy` per press kind; `freshenMs` the last freshens' own cost (the hidden render, its chart pass and the proof
// asked again), ms. Counts and clocks only.
_stats.freshened = 0
_stats.freshenMissed = 0
_stats.freshenRefused = 0
_stats.freshenSwapped = 0
_stats.freshenLost = 0
_stats.freshenBy = {}
_stats.freshenMs = []
// (the review of #6671, findings 3 and 9) `freshenHeld`: presses with a re-render WAITING on a reported layer that were not
// freshened, by why: `budget` (the freshen's own budget, below) or `backoff` (useDoubleBuffer FRESHEN_LOST_BACKOFF_MS).
// `freshenThrew`: the flush threw (counted apart from `freshenMissed`). `freshenOver`: the page is over the budget now.
// ⭐ READ `stalePending.sym` BESIDE `freshenLost` (noteDecision, above): the presses React rendered that were refused 'stale'
// with a re-render waiting. With the switch on that is every press a freshen could have taken and did not: the backoff
// caps `freshenLost` at one in 20 s, so a freshen that always fails shows as a few losses and many of these.
_stats.freshenHeld = { budget: 0, backoff: 0 }
_stats.freshenThrew = 0
_stats.freshenOver = false
/** A press freshened a hidden layer (`ran` false: nothing was waiting). `swaps`: its chart swaps now; `ms`: what it cost;
 *  `now`: the page clock at its end (the budget's re-probe counts from it). */
export function noteFreshen(ran, swaps = true, kind = 'sym', ms = null, now = _perfNow()) {
  if (!ran) { _stats.freshenMissed += 1; return }
  _stats.freshened += 1
  _stats.freshenBy[kind] = (_stats.freshenBy[kind] || 0) + 1
  if (!swaps) _stats.freshenRefused += 1
  if (Number.isFinite(ms)) { _stats.freshenMs.push(Math.round(ms * 10) / 10); if (_stats.freshenMs.length > 64) _stats.freshenMs.splice(0, _stats.freshenMs.length - 64) }
  if (Number.isFinite(now) && now > _freshenLastRun) _freshenLastRun = now
  _stats.freshenOver = freshenOverBudget()
}
/** A press that had a re-render waiting on a reported layer was not freshened: `why` 'budget' | 'backoff'. */
export function noteFreshenHeld(why) { _stats.freshenHeld[why] = (_stats.freshenHeld[why] || 0) + 1 }
/** The flush of a freshen threw. */
export function noteFreshenThrew() { _stats.freshenThrew += 1 }
// ⭐⭐ (2026-12-28, the review of #6671, finding 3) THE FRESHEN HAS A BUDGET OF ITS OWN, PER PAGE, AND IT RECOVERS. A freshen
// is a hidden chart's render and its whole pass INSIDE the press. It was held back by the page's press pre-render budget
// (boardVisibility pressRenderOverBudget), which is fed by POINTER presses only: a keyboard session never took a sample
// and was never over budget, however slow its freshens; and a page that went over on slow pointer draws and was then
// driven by keys took no new sample (the re-probe is a pointer press's) and never freshened again until reload.
// The freshen is now judged on what IT costs (`freshenMs`: the hidden render, its chart pass, the frame and the proof):
//   - with FRESHEN_BUDGET_MIN_SAMPLES of its own samples, the median of the last FRESHEN_BUDGET_SAMPLES against
//     FRESHEN_BUDGET_MS, the press pre-render's own bound (a hidden draw that slow does not belong in a press);
//   - before that, the page's pre-render verdict stands in (`pressOver`: the same hidden draw, timed at pointer presses);
//   - over budget, ONE press per FRESHEN_REPROBE_MS still freshens: a new sample, so a page that was only busy comes
//     back, and a page judged on pointer draws is judged on its freshens after FRESHEN_BUDGET_MIN_SAMPLES of them.
export const FRESHEN_BUDGET_MS = 100
export const FRESHEN_BUDGET_SAMPLES = 5
export const FRESHEN_BUDGET_MIN_SAMPLES = 3
export const FRESHEN_REPROBE_MS = 20000
let _freshenLastRun = -Infinity   // the page clock at the last freshen that ran
let _freshenOverSeen = null       // ...and when a press first found the page over budget (the first re-probe counts from it)
/** The median cost of this page's recent freshens, ms; null before FRESHEN_BUDGET_MIN_SAMPLES of them. */
export function freshenMedian() {
  const s = _stats.freshenMs.slice(-FRESHEN_BUDGET_SAMPLES)
  if (s.length < FRESHEN_BUDGET_MIN_SAMPLES) return null
  s.sort((a, b) => a - b)
  return s[Math.floor(s.length / 2)]
}
/** Is the freshen over its budget on this page? `pressOver`: the page's press pre-render is over ITS budget (asked by the
 *  caller: this module reads nothing of the board), which decides only while the freshen has too few samples of its own. */
export function freshenOverBudget(pressOver = false) {
  const m = freshenMedian()
  return m != null ? m > FRESHEN_BUDGET_MS : !!pressOver
}
/** May a press freshen now (`now`: the page clock)? Not on an over-budget page, except one press per FRESHEN_REPROBE_MS. */
export function freshenAllowed(now, pressOver = false) {
  const m = freshenMedian()
  // judged on its own freshens: the re-probe counts from the last one that ran (the sample that put it over)
  if (m != null) { _freshenOverSeen = null; return m <= FRESHEN_BUDGET_MS || now - _freshenLastRun >= FRESHEN_REPROBE_MS }
  if (!pressOver) { _freshenOverSeen = null; return true }
  // ...or on the page's pre-render verdict: from the first press that found it over, or the last freshen since
  if (_freshenOverSeen == null) _freshenOverSeen = now
  return now - Math.max(_freshenLastRun, _freshenOverSeen) >= FRESHEN_REPROBE_MS
}
// ⭐ (2026-12-13, the low-end rig) EACH RE-TARGET'S OWN STAGE CLOCKS, readable from the page before any press (the object is
// on `window.__uctDoubleBuffer` from this module's load, not from the first decision): `retargetLog[]` = { sym, tf, mode
// ('transition' | 'plain' | 'urgent'), sinceSched (scheduled -> issued), toSet (issued -> committed), toReport (issued -> its
// chart reported the row), starved (a transition still uncommitted at useDoubleBuffer RETARGET_STARVE_MS, then committed
// plainly) }, ms, null = not (yet). `starvedRetargets`: how many starved. Rows and clocks only: no member data.
_stats.retargetLog = []
_stats.starvedRetargets = 0
/** A re-target was issued: its log record (the caller stamps `toSet` / `toReport` / `starved` on it). */
// (2026-12-17) ...and `at` (performance.now() of the issue, the page's event clock: the rig reads it against Enter's keydown),
// `toPass` (issued -> the layer's chart ran its first pass of the row, reported or not) and `hostHeld` (passes whose report
// waited for the host worker's member documents): StockChart stamps both through `notePass` below.
const _perfNow = () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now())
export function noteRetargetIssued({ sym = null, tf = null, mode = 'transition', sinceSched = null } = {}) {
  const rec = { sym, tf: tf == null ? null : String(tf), mode, sinceSched, toSet: null, toReport: null, starved: false, at: Math.round(_perfNow()) }
  // (the rig, 2026-12-17) the typed lane that named this row, and when its device read left and landed (noteTypedRead)
  const tr = _typedRead
  if (tr && sym != null && tr.sym === String(sym).toUpperCase() && rec.at - tr.named < 50) rec.read = { lane: tr.lane, readAt: tr.readAt, landAt: tr.landAt }
  _stats.retargetLog.push(rec)
  if (_stats.retargetLog.length > 64) _stats.retargetLog.splice(0, _stats.retargetLog.length - 64)
  return rec
}
/** (the rig) A hidden layer's chart ran a pass of `sym` at `tf` (`held`: its report waits for the host worker): stamped on the
 *  newest re-target of that row still unreported. Reached through `window.__uctDoubleBuffer.notePass` (StockChart imports
 *  nothing of this module). Rows and clocks only. */
export function notePass(sym, tf, held = false) {
  const u = String(sym || '').toUpperCase()
  const log = _stats.retargetLog
  for (let i = log.length - 1; i >= 0; i--) {
    const r = log[i]
    if (r.toReport != null || String(r.sym || '').toUpperCase() !== u || r.tf !== String(tf)) continue
    if (r.toPass == null) r.toPass = Math.round(_perfNow() - r.at)
    if (held) r.hostHeld = (r.hostHeld || 0) + 1
    return
  }
}
_stats.notePass = notePass
/** (the rig, 2026-12-17) A typed lane is naming `sym` now: its device read left at `readAt` and landed at `landAt` (performance.now,
 *  rounded; null where the lane has no read of its own). The re-targets this name issues carry it (`read`). Reached through
 *  `window.__uctDoubleBuffer.noteTypedRead` (the typed lanes import nothing of this module). Clocks only. */
let _typedRead = null
export function noteTypedRead({ sym = null, lane = null, readAt = null, landAt = null } = {}) {
  _typedRead = sym ? { sym: String(sym).toUpperCase(), lane, readAt: Number.isFinite(readAt) ? Math.round(readAt) : null, landAt: Number.isFinite(landAt) ? Math.round(landAt) : null, named: Math.round(_perfNow()) } : null
}
_stats.noteTypedRead = noteTypedRead
/** (2026-12-30) A SWAP SHOWED A CHART THAT HAS NO PREVIOUS DAY'S LINES YET (chart/prevDayLevelsPrimitive 'open': the session held is a
 *  piece of one). `lines` on the press's log entry AND on that row's newest re-target record (which the rig keeps whole): 'missing',
 *  then 'late' when the chart has drawn them, `linesMs` after the swap. Nothing is written for a chart that has its lines, or
 *  wants none. Counted: `lines: { missing, late }` (every late one was missing first). Asked right after noteDecision. */
_stats.lines = { missing: 0, late: 0 }
export function noteSwapLines(report) {
  if (typeof report?.prevDayLate !== 'function') return
  const at = _perfNow()
  let on = []
  try {
    if (report.prevDayLate(() => { _stats.lines.late += 1; for (const e of on) { e.lines = 'late'; e.linesMs = Math.round(_perfNow() - at) } }) !== true) return
    const u = String(report.sym || '').toUpperCase()
    // (never findLast: a browser we still serve lacks it, and this runs in the press)
    on = [_stats.log[_stats.log.length - 1], [..._stats.retargetLog].reverse().find((r) => String(r.sym || '').toUpperCase() === u && r.tf === String(report.tf))].filter(Boolean)
  } catch { return }
  _stats.lines.missing += 1
  for (const e of on) e.lines = 'missing'
}
/** A re-target's transition starved (useDoubleBuffer RETARGET_STARVE_MS): counted here, and counted in the page's ONE
 *  signal (boardVisibility `noteTransitionStarved`: a rolling-window rate shared with the hidden catch-ups). That starved
 *  re-target is rescued by its own plain commit (useDoubleBuffer); the later ones commit plainly only while the page
 *  starves REPEATEDLY (`transitionsStarve`). ⛔ (2026-12-14) no sticky flag of its own: one starve on a fast PC made every
 *  later re-target of the session plain (normal-PC sweep: charts|click within 60 ms 95.8% -> 88.6%). */
export function noteRetargetStarved() { _stats.starvedRetargets += 1; noteTransitionStarved('retarget') }
/** Do this page's re-targets commit plainly now? Derived from the page's one signal, never restated. */
export function retargetCommitsPlain() { return transitionsStarve() }
try { if (typeof window !== 'undefined') window.__uctDoubleBuffer = _stats } catch { /* no window */ }
/** (2026-12-06) a press applied the rest of a hidden pass's split in its own task (StockChart finishSplit). */
export function noteSplitFinished() { _stats.splitFinished = (_stats.splitFinished || 0) + 1 }
export function __resetDoubleBufferStatsForTests() {
  _stats.presses = {}; _stats.pendingAtPress = {}; _stats.stalePending = {}
  _stats.flips = 0; _stats.switches = 0; _stats.why = {}; _stats.retargets = 0; _stats.contentFlips = 0; _stats.last.length = 0; _stats.log.length = 0
  _stats.retargetLog.length = 0; _stats.starvedRetargets = 0; _stats.lines.missing = 0; _stats.lines.late = 0
  _stats.freshened = 0; _stats.freshenMissed = 0; _stats.freshenRefused = 0; _stats.freshenSwapped = 0; _stats.freshenLost = 0; _stats.freshenBy = {}; _stats.freshenMs.length = 0
  _stats.freshenHeld = { budget: 0, backoff: 0 }; _stats.freshenThrew = 0; _stats.freshenOver = false
  _freshenLastRun = -Infinity; _freshenOverSeen = null
  __resetSamePictureStatsForTests()
  __resetTransitionStarveForTests()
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
