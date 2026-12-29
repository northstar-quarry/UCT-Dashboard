// The one-row header ladder (owner 11-14): how it FITS. The /charts chart header stays ONE row at every width and
// sheds in steps as the pane narrows (ChartPane's ladder levels). Each step is one more render, taken synchronously
// before paint until the row stops clipping. The level itself is ChartPane state (the levels shape the very
// content whose change re-fits it); this hook owns the effects that move it.
//
// ⚡ A SYMBOL SWITCH NO LONGER CLIMBS THE WHOLE LADDER (2026-11-19). A new symbol / header text / info row reset
// the row to level 0 at once and re-climbed it before paint: up to ~10 synchronous re-renders of the pane (and of
// StockChart under it) plus a forced layout read per step, 24-35 ms of layout and ~70 ms of a daily switch's path
// to the screen (production CPU profiles, 2026-11-19). Between two stocks of one list the fit is almost always the
// same level. Now a CONTENT change keeps the level it has (the climb still takes a step if the new text clips),
// and the re-fit from the full row runs once the content has rested REFIT_REST_MS: a member scanning never pays
// it, one who stops sees the header take back any room it can. A WIDER pane or the mode turning on still resets at
// once, as before.
//
// ⚡ AND THE RESTED RE-FIT TAKES BACK ROOM FROM WHERE IT IS (2026-11-26, the #2801 capture: a 30 ms task with 24 forced
// layouts ~1.5 s after every switch, on every board). It reset the row to level 0 and climbed back, one render and one
// forced layout per level. Each level only sheds from the one before (a narrower row), so the levels that fit are a
// run from the fitted level up: walking DOWN from the level the row has until one clips, then stepping back up one,
// lands on exactly the level the climb from 0 finds. When the fit is unchanged (two stocks of one list, almost always)
// that is two renders, not one per level; the header ends on the same level, so it looks the same.
//
// ⚡ AND A REMOUNTED PANE STARTS AT ITS LAST FIT (2026-11-26, the board switch: every chart pane mounts anew and climbed
// from the full row, one render of the pane and StockChart plus one forced layout per level: 4.7 ms of a two-chart board
// switch). `startLevelFor(width)` names the level this pane last fitted at that width (ChartPane remembers it per chart);
// the pane starts there and checks it as the rested re-fit does: one step down, and back up one at the first that clips.
// Too high (a shorter header) walks on down; too low climbs on up: either way the level the climb from 0 finds.
//
// ⚡ AND A NEW SYMBOL'S FIT IS READ IN THE FRAME, NOT IN THE COMMIT (2026-11-29, cloud profile 46219051597: `isClipped`'s
// forced layout, 5-16 ms, sat inside the 50-110 ms React commit that follows a flip). With `deferMeasure` a CONTENT change
// takes its layout read in the next animation frame, before that frame paints: the layout the frame needs anyway, read
// once, instead of a forced one mid-commit that the rest of the commit dirties again. The row still never paints
// clipped: when the read says it clips, the steps are taken there synchronously (flushSync), before the paint. When it
// fits (two stocks of one list, almost always) nothing renders at all. A width change, the mode turning on and the rested
// re-fit read at once, as before (their commits can come from a ResizeObserver or a timer, after the frame's callbacks).
// ⛔ (review of #3175) ONLY A SWITCH IS DEFERRED (`deferKey`: the symbol and its label). A commit made INSIDE an animation
// frame callback (the live price store's per-frame flushSync, adaptiveFrameLoop) would push its read to the NEXT frame, so
// a live value whose length changes (99.99 -> 100.01) could paint the row clipped for one frame: any other content change
// (the info fields) reads at once, as before. A switch commits in an input or scheduler task.
// ⚡ (2026-12-02, speed rig 46922771273 at 4x CPU) A TIMEFRAME PRESS IS A SWITCH FOR THE READ (`measureKey`): the strip's
// active button changes the row's signature, so its fit was read in the press's own commit: one forced layout of the whole
// board, 160-230 ms throttled, in 40 of 72 timeframe presses, and again in the frame after the commit's later writes.
// `measureKey` (default `deferKey`) names what defers the READ only: the timeframe does not restart the level
// (`startOnKeyChange` stays on `deferKey`), so the row keeps the level it has and the frame checks it once.
//
// ⚡⚡ AND A PANE ON A HIDDEN LAYER READS NO LAYOUT IN A FRAME OR A COMMIT (2026-12-01, the owner's session on production:
// 395 long frames in 162 s of flipping lists, scans and timeframes; ChartPane's frame callback spent 3.9 s in FORCED
// style/layout and React's commits 7.4 s more, on a board of many panes). The double buffer's hidden panes and a kept
// board's panes re-target and re-render while nobody sees them, and each of their header fits forced a layout of the whole
// board, in the very frames and commits the member's presses wait for. With `hiddenNow` (the pane's layer is not shown),
// every read the fit owes is taken in idle time instead (one pending per pane); a pane shown before that takes it on the
// show, in a microtask of the flip's task (the layer a decided typed name aims: in the show's next frame, 2026-12-19):
// before the paint, so a shown header is never painted unfitted.
//
// ⚡⚡ AND NO COMMIT MADE IN A TASK READS THE ROW'S LAYOUT (2026-12-23, R2a: the slow-device traces, 39 switches at 3x CPU:
// `isClipped` forced 284 ms of style and layout in 11 of them, up to 104.6 ms of style in ONE arrow keydown, 67.8 + 36.8 in a
// click; source-mapped, every one of the big ones was the commit's layout effect read, `read <- the effect below`, inside the
// press's own task: a commit whose switch key was ALREADY read (the row's text, level or info moving after the switch's frame
// read, or a step's re-read after an owed fit ran on the show), where only a key change was deferred). With `deferMeasure`
// EVERY read a commit owes is taken in the next animation frame, before that frame paints, unless the commit is the ladder's
// own frame read or an owed fit run on a show (their steps' re-reads stay synchronous there, as before: runOwed's ⛔). The first measure of a newly mounted pane still
// reads at once (a mount is not on the switch path; ChartPane.widthBeforePaint). The answer is the same: the frame reads the
// row as it then stands and steps it synchronously (flushSync) while it clips, so no paint ever shows a level that then moves.
// ⛔ A COMMIT MADE INSIDE A FRAME (the live price store's per-frame flushSync, review of #3175) asks for the NEXT frame's
// callback, so the frame it is in would paint the row unfitted. The safety net: the deferral also (re-)observes the row with
// one ResizeObserver (`fitEl`), and a ResizeObserver delivers after THIS frame's layout and before its paint: a read still
// pending there is taken then (the layout just computed, nothing forced), and its steps re-read synchronously, as in a frame.
// A commit made in a task never reaches it (its frame's callback runs first and takes the read: the net is then dropped).
// The adaptiveFrameLoop's `runPendingStart` is the same net for the chart's own first measure.
//
// ⚡⚡ AND A ROW-AIMED HIDDEN PANE FITS IN THE TASK ITS CHART DREW THE ROW IN, NOT AT THE SHOW (2026-12-28, the press profile,
// design A, part 3: the show's owed fit, a forced style and layout pass of the whole board inside the click, was in 2 of 37
// click swaps at normal speed (1.8 and 9.7 ms) and in 9 of 9 at 3x, 3.7 to 53.6 ms, median 34 of a 52 ms handler). A click's
// layer is named by the resting mouse or the press ~100-190 ms before the click, and its fit is owed from the commit that
// shows the new symbol's header, right after its chart drew the row. The batch above then waits for input quiet (300 ms from
// the press) and a frame per step, so the click arrives first and pays for the read, and every step's, in its own task.
// With `earlyNow` (the layer is one a list row aimed: its chart draws the row whole in ONE task and reports in it,
// useDoubleBuffer `rowAimUntil`) the owed fit is taken in a MICROTASK of the task that owed it: the hidden layer's own draw
// task, after its chart's pass and report, with its steps and their re-reads there too (as on a show). The layout it reads is
// the one that commit dirtied, which the next frame computes anyway; the show then finds nothing owed.
// ⛔ THIS MOVES THE READ EARLIER, never later: the two changes that moved a show's fit into its frame lost their tests
// (#5399's change 3; R2a's first head, above). ⛔ Only a row-aimed layer (an arrow's layer is named a flip ahead and fits in
// idle time, as before; a decided typed name's has its own rule, `aimedNow`), and only while it is hidden: a pane shown in
// between is fitted by its show, as before.
import { useEffect, useLayoutEffect, useRef } from 'react'
import { flushSync } from 'react-dom'
import { lastPress, ensurePressClock, __resetPressClockForTests } from '../../../lib/pressClock'
import { pressReadsFirstOn } from '../pressSwitch'

/** How long the header content must stay the same before the row re-fits from its full width. */
export const REFIT_REST_MS = 1500
/** The cold fit climbs levels below this one per read and bisects only above it (ChartPane level 2 swaps the label). */
export const BISECT_FROM = 2
/** A hidden pane's fit is taken in idle time, at the latest this long after it was owed. */
export const HIDDEN_FIT_TIMEOUT_MS = 2000
/** ⭐⭐ (2026-12-01, the owner's 5.6 min on production: ChartPane's IdleRequestCallback was 39 long frames, 2,021 ms, 1,911 of
 *  it FORCED style and layout, up to 83 ms each: the hidden panes' owed fits, each a forced layout of the whole board, read
 *  and stepped one after another, and a key pressed meanwhile waited behind them) THE HIDDEN PANES' FITS ARE ONE BATCH,
 *  READ RIGHT AFTER A PAINT, AND NEVER NEAR INPUT. The batch waits until no key, pointer or wheel press for
 *  OWED_FIT_QUIET_MS (a held key holds it), then for the slot right after the next frame (its layout just computed and
 *  nothing written since): every owed pane READS first, against that clean layout, and only then do the panes that clip
 *  take ONE step each. A step's own re-read is owed to the next batch (a write between two reads would force the layout
 *  again). A hidden pane's header therefore settles over a few frames, unseen; a pane shown first fits on the show. */
export const OWED_FIT_QUIET_MS = 300
// (2026-12-01) the page's one press clock (lib/pressClock.js: keydown, pointerdown, wheel), not a raw key listener of
// this module's own (pages/command/keyListenerCensus.test.js); a test's own press is noted beside it
let _testPress = -Infinity
const _lastPressAt = () => Math.max(lastPress(), _testPress)
const _ensurePressClock = ensurePressClock
const _owedJobs = new Set()   // { read: () => boolean|undefined, act: (clipped) => void }
const _fitClock = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now())
let _owedArmed = false
// (2026-12-29, the review of #6671, C7 and C8) `early`: early fits that READ LAYOUT (one a fit, however many slices it
// took); `earlyKnown`: early runs whose answer was already known for the row (no layout read: they save the show nothing
// new); `earlyMs`: what the early fits cost in all, ms; `earlyMaxMs`: THE LONGEST SLICE, ms: the longest time early fits
// held one task (their time is in no press budget: it is counted here, and EARLY_FIT_SLICE_MS bounds it);
// `earlyCut`: fits stopped at the end of their slice, to go on in a later task; `earlyRefit`: shows that found the row
// changed since its early fit and fitted it again (the show's own read and steps)
const _owedStats = { batches: 0, reads: 0, onShow: 0, aimed: 0, framed: 0, net: 0, early: 0, earlyKnown: 0, earlyMs: 0, earlyMaxMs: 0, earlyCut: 0, earlyRefit: 0, earlyAhead: 0 }
// (2026-12-28) on the page for the rig, as `window.__uctHiddenFeed` is: counts only
try { if (typeof window !== 'undefined') window.__uctOwedFits = _owedStats } catch { /* no window */ }
// (2026-12-23) the frame-phase safety net (above): the row elements a deferred read is pending on -> their panes' runners
const _netJobs = new Map()
let _netRO = null
function _netObserver() {
  if (_netRO || typeof ResizeObserver !== 'function') return _netRO
  try {
    _netRO = new ResizeObserver((entries) => {
      for (const en of entries) {
        const fns = _netJobs.get(en.target)
        if (!fns) continue
        _netJobs.delete(en.target)
        try { _netRO.unobserve(en.target) } catch { /* gone */ }
        for (const fn of [...fns]) { try { fn() } catch { /* a pane mid-unmount */ } }
      }
    })
  } catch { _netRO = null }
  return _netRO
}
function _armNet(el, fn) {
  const ro = _netObserver()
  if (!ro || !el) return false
  let fns = _netJobs.get(el)
  if (!fns) { fns = new Set(); _netJobs.set(el, fns) }
  fns.add(fn)
  // re-observed, so it delivers in the next rendering step whatever its size did (a new observation reports once)
  try { ro.unobserve(el); ro.observe(el) } catch { fns.delete(fn); return false }
  return true
}
function _disarmNet(el, fn) {
  const fns = el ? _netJobs.get(el) : null
  if (!fns) return
  fns.delete(fn)
  if (fns.size) return
  _netJobs.delete(el)
  try { _netRO?.unobserve(el) } catch { /* gone */ }
}
/** (rails) how many rows a deferred read is pending on now. */
export function frameNetPending() { return _netJobs.size }
// ⚡ (2026-12-17, the slow-PC typed sweeps: the shown layer's owed fit forced a layout of the whole board in the frame of every
// typed flip, `isClipped` 2-8 ms, against an arrow flip's 0-1) A PANE ON THE LAYER A DECIDED TYPED NAME AIMS (`aimedNow`: its
// handle's `typedAimUntil`) DOES NOT WAIT FOR INPUT QUIET: the only press left is Enter, it shows exactly this pane, and the
// quiet never comes before it (a typist's keys are ~90 ms apart and Enter ~200 ms after the last). Its fit is READ in the slot
// right after the next frame (the layout that frame computed, nothing written since), alone: every other owed pane keeps
// the batch's quiet rule. A pane still owed at its show is fitted there, as before.
const _owedAimed = new Set()
let _aimedArmed = false
/** (diagnostics, rails) the owed-fit batches run and the reads they made; `onShow`: owed fits a show ran before its paint
 *  (2026-12-13: the rig reads it beside a flip's forced layouts); `early` (2026-12-28): owed fits a row-aimed hidden pane
 *  took in the task its chart drew the row in (each one is a fit its show no longer pays for) */
export function owedFitStats() { return _owedStats }
function _runOwedBatch(only = null) {
  if (!only) _owedArmed = false
  const jobs = only ? [...only] : [..._owedJobs]
  for (const j of jobs) { _owedJobs.delete(j); _owedAimed.delete(j) }
  _owedStats.batches += 1
  // every read first, against the layout the frame just computed...
  const got = jobs.map((j) => { try { _owedStats.reads += 1; return j.read() } catch { return undefined } })
  // ...then the steps (each one write; its own re-read goes to the next batch)
  jobs.forEach((j, i) => { if (got[i] !== undefined) { try { j.act(got[i]) } catch { /* a pane mid-unmount */ } } })
}
function _armOwedBatch() {
  if (_owedArmed) return
  _owedArmed = true
  _ensurePressClock()
  const afterFrame = () => {
    if (typeof requestAnimationFrame !== 'function') { setTimeout(_runOwedBatch, 0); return }
    requestAnimationFrame(() => setTimeout(() => {
      // a press since the frame was asked for: wait for quiet again
      if (Date.now() - _lastPressAt() < OWED_FIT_QUIET_MS) { quiet(); return }
      _runOwedBatch()
    }, 0))
  }
  const quiet = () => {
    const left = _lastPressAt() + OWED_FIT_QUIET_MS - Date.now()
    let pending = false
    try { pending = !!globalThis.navigator?.scheduling?.isInputPending?.() } catch { /* none */ }
    if (left > 0 || pending) { setTimeout(quiet, Math.max(16, left)); return }
    afterFrame()
  }
  quiet()
}
function _armAimed() {
  if (_aimedArmed) return
  _aimedArmed = true
  const go = () => { _aimedArmed = false; if (!_owedAimed.size) return; _owedStats.aimed += 1; _runOwedBatch(new Set(_owedAimed)) }
  if (typeof requestAnimationFrame !== 'function') { setTimeout(go, 0); return }
  requestAnimationFrame(() => setTimeout(go, 0))
}
// ⚡⚡ (2026-12-29, the referee's reading of part 3 alone on #6710: `earlyMaxMs` 40.6 and 49.9 ms at normal speed, 238 to
// 301 at 3x; on a three-chart board the longest frame grew and a click that landed during an early fit waited for it,
// input wait p90 71 against 20 ms at 3x) AN EARLY FIT IS TAKEN IN SLICES. A fit that needs steps is a chain: a read (a
// forced layout of the board), a step (the pane rendered again), a read, a step... It all ran in the one microtask of
// the task that owed it: as long there as it had been in the click, only no longer in the click. Now:
//   - the early fits of ONE task run in one microtask, and that microtask is a SLICE: EARLY_FIT_SLICE_MS on the clock.
//     A fit's chain stops at the first step that finds the slice spent (never in the middle of a step: the level it
//     has is rendered and the row is whole, at a level one read short of proved), and a pane whose turn comes after
//     the slice is spent has not started;
//   - what is left goes on in a later task, by this module's own pattern (a frame, then a task: `_armAimed`), one slice
//     a task, GIVING WAY TO INPUT: with a press waiting to be handled the slice is put off to the next frame;
//   - the fit stays OWED between slices, so a show that comes first takes it exactly as a show takes any owed fit (its
//     own read and steps, in its own task): a press never waits for the rest, and the slice that comes after it finds
//     nothing owed.
// The same reads and the same steps are made, in the same order; only the tasks they run in differ.
// ⛔ One step is never split, so a slice runs over by at most one read and step (at 3x CPU that is the whole slice).
/** How long the early fits of one task may run before the rest waits for a later task, ms. */
export const EARLY_FIT_SLICE_MS = 8
const _earlyNow = []            // the early fits owed in the task now running: taken in ONE microtask (a slice)
let _earlyFlush = false         // ...which is queued
let _sliceEnds = null           // while a slice runs: the clock at which it is spent (null: no slice is running)
const _earlyLater = new Set()   // early fits that go on in a later task (cut at the end of a slice, or not started in it)
let _earlyArmed = false
const _sliceSpent = () => _sliceEnds != null && _fitClock() >= _sliceEnds
// ⭐⭐ (2026-12-29, `uct.press.readsFirst`; the review of #6710: the long part of an early fit is ONE pass, the first time anything
// asks for the page's layout after the hidden charts are drawn, 30-46 ms at normal speed; three charts at 3x: 30 of 58 clicks
// still had two fits left to pay for) EVERY PANE'S READ FIRST, THEN THE STEPS. The first pane's read makes that pass and spends the
// slice, so the panes after it had not started; but the page is clean from then on, and their reads cost next to nothing. So a
// slice reads them all; a pane whose row fits is done there, however late it is; a pane that clips steps while the slice lasts
// (the first of them always), and one that has not stepped goes on in a later task, ahead of those that were cut.
// The batch above has the same shape and reason. `earlyAhead`: fits a slice settled after it was spent, on a read alone.
function _runSliceReadsFirst(jobs) {
  const got = jobs.map((j) => { try { return j.read() } catch { return undefined } })
  const waits = []
  let stepped = false
  jobs.forEach((j, i) => {
    if (got[i] === undefined) return
    const free = j.settles(got[i])
    if (!free && stepped && _sliceSpent()) { j.putOff(); waits.push(j); return }
    if (!free) stepped = true
    else if (i > 0 && _sliceSpent()) _owedStats.earlyAhead += 1
    try { j.act(got[i]) } catch { /* a pane mid-unmount */ }
  })
  if (!waits.length) return
  const cut = [..._earlyLater]
  _earlyLater.clear()
  for (const j of [...waits, ...cut]) _earlyLater.add(j)
  _armEarly()
}
function _runSlice(jobs) {
  const t0 = _fitClock()
  _sliceEnds = t0 + EARLY_FIT_SLICE_MS
  try {
    if (jobs.length > 1 && pressReadsFirstOn()) _runSliceReadsFirst(jobs)
    else for (let i = 0; i < jobs.length; i++) {
      // (the first always runs: a slice does something)
      if (i > 0 && _sliceSpent()) { for (const j of jobs.slice(i)) _earlyLater.add(j); _armEarly(); break }
      try { const got = jobs[i].read(); if (got !== undefined) jobs[i].act(got) } catch { /* a pane mid-unmount */ }
    }
  } finally {
    _sliceEnds = null
    const ms = Math.max(0, _fitClock() - t0)
    if (ms > _owedStats.earlyMaxMs) _owedStats.earlyMaxMs = Math.round(ms * 10) / 10
  }
}
function _armEarly() {
  if (_earlyArmed) return
  _earlyArmed = true
  const go = () => {
    _earlyArmed = false
    if (!_earlyLater.size) return
    // giving way to input: a press waiting to be handled goes first (its show takes whatever it shows)
    let pending = false
    try { pending = !!globalThis.navigator?.scheduling?.isInputPending?.() } catch { /* none */ }
    if (pending) { _armEarly(); return }
    const jobs = [..._earlyLater]
    _earlyLater.clear()
    _runSlice(jobs)
  }
  if (typeof requestAnimationFrame !== 'function') { setTimeout(go, 0); return }
  requestAnimationFrame(() => setTimeout(go, 0))
}
/** A pane's early fit ({ read, settles, act, putOff }, below: its read stands down, undefined, if the pane is no longer hidden,
 *  owed and aimed). */
function _queueEarly(fn) {
  // a slice is running: this pane's fit was cut at its end, or it owes from inside one. It goes on in a later task
  if (_sliceEnds != null) { _earlyLater.add(fn); _armEarly(); return }
  _earlyNow.push(fn)
  if (_earlyFlush) return
  _earlyFlush = true
  queueMicrotask(() => { _earlyFlush = false; _runSlice(_earlyNow.splice(0)) })
}
function _scheduleOwed(job, aimed = false) { _owedJobs.add(job); if (aimed) { _owedAimed.add(job); _armAimed() } _armOwedBatch() }
function _cancelOwed(job) { _owedJobs.delete(job); _owedAimed.delete(job) }
/** How many panes owe a fit now (diagnostics, rails). */
export function owedFitsPending() { return _owedJobs.size }
/** Tests: forget the batch and the press clock. */
export function __resetOwedFitsForTests() { _owedStats.early = 0; _owedStats.earlyKnown = 0; _owedStats.earlyMs = 0; _owedStats.earlyMaxMs = 0; _owedStats.earlyCut = 0; _owedStats.earlyRefit = 0; _owedStats.earlyAhead = 0; _earlyNow.length = 0; _earlyFlush = false; _sliceEnds = null; _earlyLater.clear(); _earlyArmed = false; _netJobs.clear(); _netRO = null; _owedStats.framed = 0; _owedStats.net = 0; _owedJobs.clear(); _owedAimed.clear(); _aimedArmed = false; _owedStats.aimed = 0; _owedArmed = false; _testPress = -Infinity; __resetPressClockForTests(); _owedStats.batches = 0; _owedStats.reads = 0; _owedStats.onShow = 0 }
/** Tests: a press now. */
export function __notePressForTests(at = Date.now()) { _testPress = at }

/**
 * @param {object} o
 * @param {boolean} o.on        one-row mode
 * @param {number}  o.width     the pane width (a wider pane re-fits at once)
 * @param {string}  o.content   what is shown (symbol, label, info fields...): a change re-fits once it rests
 * @param {number}  o.level     the current level (ChartPane state)
 * @param {(fn: (l: number) => number) => void} o.setLevel
 * @param {number}  o.max       the last level
 * @param {() => boolean} o.isClipped  is anything in the row clipped right now (read in a layout effect)
 * @param {(width: number) => number} [o.startLevelFor]  the level this pane last fitted at `width` (0: none)
 * @param {(level: number, proved: boolean) => void} [o.onSettled]  the row fits at `level` (no step pending); `proved`:
 *                  the level below it was read clipped on the way here (a climb, a bisection or a descent), not a level
 *                  kept from other content that merely still fits
 * @param {(width: number) => boolean} [o.startProvedFor]  the remembered `startLevelFor(width)` was a PROVED fit (above)
 * @param {boolean} [o.deferMeasure]  a SWITCH reads its fit in the next frame, before paint (above)
 * @param {string}  [o.deferKey]  what makes a content change a switch (the symbol and its label); default `content`
 * @param {string}  [o.measureKey]  what defers the READ to the frame (the switch, plus the timeframe); default `deferKey`
 * @param {(level: number) => void} [o.onDescentFailed]  a rested re-fit's step down clipped: the row is back at `level`
 * @param {() => boolean} [o.skipRefit]  true: this content at this width already failed that step down (no read)
 * @param {boolean} [o.startOnKeyChange]  a switch (deferKey) starts from `startLevelFor(width)` when it remembers one (> 0)
 *                  and it differs from the level the row has: the level that key last fitted at, checked as a start is
 * @param {() => boolean} [o.hiddenNow]  the pane's layer is not shown now: its reads wait for idle time (above)
 * @param {(cb: () => void) => () => void} [o.subscribeVisibility]  told when the layer's visibility changes (its show)
 * @param {() => boolean} [o.aimedNow]  (2026-12-17) the hidden pane's layer is the one a DECIDED typed name aims: its owed fit is
 *                  read right after the next frame, without the batch's quiet wait (above)
 * @param {() => (Element|null)} [o.fitEl]  (2026-12-23) the row the fit reads: a deferred read's frame-phase safety net
 *                  observes it (above); none: the frame's callback alone
 * @param {() => boolean} [o.clipKnown]  (2026-12-23) `isClipped` would answer from a memory now (no layout read): a commit
 *                  that is not a switch (`measureKey` read already) takes that read at once, as before (nothing to defer);
 *                  none: every commit's read is deferred
 * @param {() => boolean} [o.earlyNow]  (2026-12-28) the hidden pane's layer is one a list row aimed (its chart draws the row
 *                  whole in one task): its owed fit is taken in a microtask of the task that owed it, not at the show (above)
 * @param {() => boolean} [o.rowMoved]  (2026-12-29) the row is not the row the last read was taken on (its content
 *                  changed with no commit of this pane: a leaf of the row that renders by itself). Asked at the show of a
 *                  pane fitted EARLY: true, and the show fits it again (below); none: an early fit stands
 */
export default function useRowLadder({ on, width, content, level, setLevel, max, isClipped, startLevelFor = null, onSettled = null, deferMeasure = false, deferKey = content, measureKey = deferKey, startOnKeyChange = false, onDescentFailed = null, skipRefit = null, startProvedFor = null, hiddenNow = null, subscribeVisibility = null, aimedNow = null, fitEl = null, clipKnown = null, earlyNow = null, rowMoved = null }) {
  const widthRef = useRef(null)
  const levelRef = useRef(level)
  levelRef.current = level
  // a rested re-fit walking down: the content it started on (a new switch, a wider pane or the mode ends it)
  const descentRef = useRef(null)
  const searchRef = useRef(null)   // the cold ascent's bisection: { key, lo (clipped), hi (fits or the last level) }
  const coldRef = useRef(null)     // the content|width a fit-from-nothing (startFrom at level 0) is for
  // a start at a remembered level, set this commit: the fit is checked from the render that shows it
  const pendingStartRef = useRef(null)
  const contentRef = useRef(content)
  contentRef.current = content
  const measureKeyRef = useRef(measureKey)
  measureKeyRef.current = measureKey
  // (deferMeasure) the switch key the last layout read was taken on; the frame callback pending, and whether it is running
  const measuredRef = useRef(null)
  const rafRef = useRef(null)
  const inFrameRef = useRef(false)
  const live = useRef({})
  // (review of #3350, M1) whether the level the row is on was reached by reading the level below it clipped: false when a
  // content change kept the level the previous content fitted at (it may fit lower)
  const provedRef = useRef(false)
  const settle = (l) => { try { live.current.onSettled?.(l, provedRef.current || l === 0) } catch { /* a memory only */ } }
  live.current = { on, max, isClipped, onSettled, setLevel, onDescentFailed, skipRefit, hiddenNow, aimedNow, fitEl, clipKnown, earlyNow, rowMoved }
  // (hidden layer) a fit owed while the layer is hidden; the idle callback pending; whether an owed fit is running now
  const owedRef = useRef(false)
  const owedRunRef = useRef(false)
  // this pane's place in the owed-fit batch (one job object for its life)
  const jobRef = useRef(null)
  if (!jobRef.current) {
    jobRef.current = {
      read: () => { if (!owedRef.current || !live.current.on) return undefined; return read() },
      act: (clipped) => {
        if (!owedRef.current) return
        owedRef.current = false
        // a step's re-read is owed again (this pane is still hidden): the next batch takes it
        act(clipped, (fn) => flushSync(fn))
      },
    }
  }
  const cancelIdle = () => { _cancelOwed(jobRef.current) }
  // (2026-12-23) a deferred read's safety net: the row it observes, and this pane's runner there (one for its life)
  const netElRef = useRef(null)
  const netFnRef = useRef(null)
  const dropNet = () => { if (netElRef.current) _disarmNet(netElRef.current, netFnRef.current); netElRef.current = null }
  // (the first measure's own commit chain: its climb reads at once, below)
  const mountChainRef = useRef(false)
  // (2026-12-28, `earlyNow`) the early fit's microtask is queued (one at a time); the pane is gone
  const earlyQueuedRef = useRef(false)
  const goneRef = useRef(false)
  // (2026-12-29, the slices) an early fit is running now; it was cut at the end of its slice (in this run / and goes on:
  // counted once); this pane's place in a slice (one function for its life); the pane's fit was last taken early
  const earlyRunRef = useRef(false)
  const earlyCutRef = useRef(false)
  const earlyResumeRef = useRef(false)
  const earlyFnRef = useRef(null)
  const earlyFitRef = useRef(false)
  useEffect(() => { goneRef.current = false; return () => {
    goneRef.current = true
    if (rafRef.current != null) cancelAnimationFrame(rafRef.current)
    rafRef.current = null
    cancelIdle()
    dropNet()
  } }, [])
  const read = () => { measuredRef.current = measureKeyRef.current; return live.current.isClipped() }
  // one decision of the fit, given whether the row clips at the level it has (`apply` wraps the level change)
  const act = (clipped, apply) => {
    const { max: mx, setLevel: set } = live.current
    const settled = settle
    const l = levelRef.current
    if (descentRef.current !== null) {
      if (clipped) { descentRef.current = null; try { live.current.onDescentFailed?.(Math.min(mx, l + 1)) } catch { /* a memory only */ } apply(() => set((x) => Math.min(mx, x + 1))); return }
      if (l > 0) { apply(() => set((x) => Math.max(0, x - 1))); return }
      descentRef.current = null
      settled?.(l)
      return
    }
    // ⚡ (2026-11-29, the cold first open; carried from #3287) A FIT FROM NOTHING BISECTS ABOVE BISECT_FROM. A cold pane (no
    // remembered fit) climbed ONE level per read: up to ROW_LEVEL_MAX + 1 renders, each followed by a 13-20 ms forced layout
    // (diag 46332266956). From level 2 up every ChartPane level is cumulative (`rowLevel >= n`, each hides or shortens more),
    // so "clipped at l" turns false only once: the first level that fits is found by halving [lo known clipped, hi known to
    // fit or the last level], the SAME level the climb stopped at (rail: useRowLadder.bisect.test.js). Levels 0-2 swap the
    // label for the ticker and are NOT monotone (review of #3287): they are climbed one per read, exactly as before. Every
    // probe is a level rendered and read in this same layout-effect chain, before paint: the first painted level is final.
    const key = `${contentRef.current}|${widthRef.current}`
    const S = searchRef.current && searchRef.current.key === key ? searchRef.current : null
    if (l >= mx) { searchRef.current = null; coldRef.current = null; settled?.(l); return }
    if (!S && (coldRef.current !== key || l < BISECT_FROM)) {
      // (review of #3350) a step taken because the row read clipped: the level it lands on has the level below read clipped
      if (clipped) { provedRef.current = true; apply(() => set((x) => Math.min(mx, x + 1))) }
      else { coldRef.current = null; settled?.(l) }
      return
    }
    coldRef.current = null
    let lo
    let hi
    if (clipped) { lo = l; hi = S && S.hi > l ? S.hi : mx } else {
      if (!S || S.lo >= l) { searchRef.current = null; settled?.(l); return }
      lo = S.lo
      hi = l
    }
    if (hi - lo <= 1) {
      searchRef.current = null
      if (hi === l) settled?.(l)
      else apply(() => set(() => hi))   // known to fit (or the last level): the next read settles it
      return
    }
    const mid = Math.floor((lo + hi) / 2)
    searchRef.current = { key, lo, hi }
    apply(() => set(() => mid))
  }
  const inFrame = () => {
    rafRef.current = null
    dropNet()
    if (!live.current.on) return
    // (review of #6253, LOW-2) the layer went hidden between the commit and its frame: a read there is a forced layout of a
    // layer nobody sees (or of a row not laid out at all, whose 0/0 reads "fits"); the owed batch, or the show, takes it
    if (isHidden()) { owe(); return }
    inFrameRef.current = true
    try { act(read(), (fn) => flushSync(fn)) } finally { inFrameRef.current = false }
  }
  // the net's delivery came before the frame's callback: the commit was made inside a frame; read now, before its paint
  if (!netFnRef.current) {
    netFnRef.current = () => {
      netElRef.current = null
      if (rafRef.current == null) return
      cancelAnimationFrame(rafRef.current)
      _owedStats.net += 1
      inFrame()
    }
  }
  const clipKnownNow = () => { try { return live.current.clipKnown?.() === true } catch { return false } }
  // a commit's read, owed to the frame (above): one frame request per pane, and the net on its row
  const deferToFrame = () => {
    _owedStats.framed += 1
    if (rafRef.current == null) rafRef.current = requestAnimationFrame(inFrame)
    let el = null
    try { el = live.current.fitEl?.() || null } catch { el = null }
    if (el === netElRef.current) { if (el) _armNet(el, netFnRef.current); return }
    dropNet()
    if (el && _armNet(el, netFnRef.current)) netElRef.current = el
  }
  // (hidden layer) the owed fit: read and step now (idle time, or the show's microtask); its steps' own reads run in the
  // renders flushSync commits inside it, as a frame's do.
  // ⛔ (2026-12-23, R2a's cloud A/B c-r2a: NO-ARM on click, p50 +12, matched clicks +5 ms [+1, +11]) THE SHOW'S STEPS AND THEIR
  // RE-READS STAY IN THE SHOW'S TASK. R2a's first head moved the re-read after each step to the show's frame. A click's
  // hidden layer is re-targeted at the press, ~100 ms before the click, so its fit is still owed at the show and usually
  // needs steps (another symbol's header). The steps' renders then ran in the frame callback, after the chart's own frame
  // work, so the chart's draw for them landed a frame later. An arrow's layer is named a flip ahead and its fit has
  // already run in idle time, so arrows never took this path (arrow p50 -16 came from the commit reads below). Same lesson
  // as #5399: a click's show must not move work into its frame.
  // (`got`: an early fit's read, taken by its slice; the show's is taken here)
  const runOwed = (early = false, got = undefined) => {
    cancelIdle()
    if (!owedRef.current) return
    owedRef.current = false
    if (!live.current.on) return
    if (!early) _owedStats.onShow += 1   // (an early fit is counted at its read, below)
    owedRunRef.current = true
    inFrameRef.current = true
    earlyRunRef.current = early
    earlyCutRef.current = false
    // (C7) ...and what an early fit costs is counted: its read and its steps
    const t0 = early ? _fitClock() : 0
    try { act(early ? got : read(), (fn) => flushSync(fn)) } finally {
      inFrameRef.current = false; owedRunRef.current = false
      earlyRunRef.current = false
      // cut at the end of its slice: the same fit goes on. Else it is done: taken early (the show checks it), or by the show
      earlyResumeRef.current = early && earlyCutRef.current
      earlyFitRef.current = early && !earlyCutRef.current
      if (early) noteEarlyMs(t0)
    }
  }
  const noteEarlyMs = (t0) => { _owedStats.earlyMs = Math.round((_owedStats.earlyMs + Math.max(0, _fitClock() - t0)) * 10) / 10 }
  const earlyAimed = () => { try { return live.current.earlyNow?.() === true } catch { return false } }
  // this pane's turn in a slice: it stands down if the pane is gone, shown, no longer owed or no longer aimed
  if (!earlyFnRef.current) {
    earlyFnRef.current = {
      read: () => {
        earlyQueuedRef.current = false
        if (goneRef.current || !owedRef.current || owedRunRef.current || !live.current.on) return undefined
        let hid = false
        try { hid = !!live.current.hiddenNow?.() } catch { hid = false }
        if (!hid || !earlyAimed()) return undefined
        // (the review of #6671, C8) an early run whose answer is already known for this row reads no layout: counted apart
        // (a fit that goes on after a cut, or a slice it was put off by, was counted when it began)
        if (earlyResumeRef.current) { /* the same fit, its next slice */ }
        else if (clipKnownNow()) _owedStats.earlyKnown += 1
        else _owedStats.early += 1
        const t0 = _fitClock()
        try { return read() } finally { noteEarlyMs(t0) }
      },
      // the row fits and no search is open: the fit ends there, with no step (`act`)
      settles: (clipped) => !clipped && descentRef.current === null && searchRef.current === null,
      act: (clipped) => runOwed(true, clipped),
      // read, and its step left for a later task: still owed (a show that comes first takes it), the same fit
      putOff: () => { earlyResumeRef.current = true; earlyQueuedRef.current = true },
    }
  }
  const owe = () => {
    owedRef.current = true
    if (rafRef.current != null) { cancelAnimationFrame(rafRef.current); rafRef.current = null }
    let aimed = false
    try { aimed = live.current.aimedNow?.() === true } catch { aimed = false }
    _scheduleOwed(jobRef.current, aimed)
    // ⚡⚡ (2026-12-28, `earlyNow`, above) a row-aimed layer: in a microtask of THIS task (the commit that owes it is done by
    // then: the steps' flushSync is legal there), while the pane is still hidden, owed and aimed. Anything else keeps the
    // batch just scheduled, and the show. (2026-12-29) ...in SLICES (`_queueEarly`, above): this task's microtask, or a
    // later task when a slice is running now (this fit was just cut at its end).
    if (earlyQueuedRef.current || !earlyAimed()) return
    earlyQueuedRef.current = true
    _queueEarly(earlyFnRef.current)
  }
  // (an owed fit running now reads as shown: its steps read and step on in its own commits... unless it is an EARLY fit
  // whose slice is spent: then the pane reads as hidden again, and the commit of the step just taken owes the next read)
  const isHidden = () => {
    if (owedRunRef.current && !(earlyRunRef.current && _sliceSpent())) return false
    try { return !!live.current.hiddenNow?.() } catch { return false }
  }
  // the show: an owed fit runs before the paint (a microtask of the show's task: the flip commits inside React's work)
  // ⚡ (2026-12-19, the slow-PC rig: the typed flip's Enter handler spent ~9 ms in `isClipped`'s forced layout, handler work
  // p50 27 -> 18 ms without it) A SHOW OF THE LAYER A DECIDED TYPED NAME AIMS (`aimedNow`) READS IN THE SHOW'S FRAME, not in
  // its task: in the next animation frame's callbacks every write of the press is in, so the read is the layout that frame
  // computes anyway, taken once, and a row that clips still steps there synchronously (flushSync), before the paint.
  // ⛔ ONLY THAT SHOW. A click's or an arrow's show keeps the microtask: moved to the frame for every show (#5399's change 3),
  // the click p90 measured worse beyond the rig's noise (tag cfb2: 428 vs 274 ms, tol 127).
  const showRafRef = useRef(null)
  useEffect(() => {
    if (typeof subscribeVisibility !== 'function') return undefined
    const runIfOwed = () => { if (owedRef.current && !isHidden()) runOwed() }
    // ⛔ (2026-12-29, the referee's reading of part 3 alone: a swapped chart's header clipped at its first frame, KE, and
    // whole 2.1 s later) A FIT TAKEN EARLY IS CHECKED AGAINST THE ROW AT THE SHOW. A fit is owed by a COMMIT of the pane.
    // The row also holds leaves that render by themselves and never commit the pane (the day gain and its extended-hours
    // box, the market clock). Their change owes nothing; before the early fit the show read the row as it stood at the
    // show, and with it the show read nothing. So the show of a pane fitted early asks whether the row is still the row
    // the last read was taken on (`rowMoved`: its markup's signature, no layout); if not, the fit is owed again and taken
    // as a show takes any owed fit, before the paint. An unchanged row costs the show no layout.
    // ⛔ (the review of 3630752fe8) ASKED IN THE SHOW'S MICROTASK, NEVER IN THE LISTENER BELOW. Those leaves' price hooks
    // are MUTED while their layer is hidden (boardVisibility forwardWhileShown): the quote that landed meanwhile is
    // handed to React by the show's own listeners, and commits after them, when the press's batch ends (or, outside a
    // React event, in React's own microtask). In the listener the row is still the row the early fit read. Two
    // microtasks deep: the second runs after every microtask the show's own work queued.
    const checkEarly = () => {
      if (goneRef.current || owedRunRef.current || !live.current.on || isHidden()) return
      if (!owedRef.current) {
        let moved = false
        try { moved = live.current.rowMoved?.() === true } catch { moved = false }
        if (!moved) return
        owedRef.current = true
        _owedStats.earlyRefit += 1
      }
      runOwed()
    }
    const off = subscribeVisibility(() => {
      if (isHidden()) return
      const early = earlyFitRef.current
      earlyFitRef.current = false
      if (!owedRef.current) {
        if (early && live.current.on && typeof live.current.rowMoved === 'function') queueMicrotask(() => queueMicrotask(checkEarly))
        return
      }
      let aimed = false
      try { aimed = live.current.aimedNow?.() === true } catch { aimed = false }
      if (!aimed || typeof requestAnimationFrame !== 'function') { queueMicrotask(runIfOwed); return }
      if (showRafRef.current != null) return
      showRafRef.current = requestAnimationFrame(() => { showRafRef.current = null; runIfOwed() })
    })
    return () => {
      if (typeof off === 'function') off()
      if (showRafRef.current != null) { cancelAnimationFrame(showRafRef.current); showRafRef.current = null }
    }
  }, [subscribeVisibility])   // eslint-disable-line react-hooks/exhaustive-deps
  const startFrom = () => {
    provedRef.current = true
    searchRef.current = null
    const l = startLevelFor ? Math.min(max, Math.max(0, Math.floor(startLevelFor(width) || 0))) : 0
    if (l > 0) { descentRef.current = contentRef.current; pendingStartRef.current = l; setLevel(() => l) }
    // (2026-11-29, found by ChartPane.nameReserve N1) a start from the full row is a pending start too: a step queued by
    // this commit's read of the OLD level would land after the reset (0 then +1 = 1, the same level: no re-render, no read
    // again) and leave the row clipped at 1. The check waits for the render that shows level 0
    else { descentRef.current = null; pendingStartRef.current = 0; coldRef.current = `${contentRef.current}|${width}`; setLevel(() => 0) }
  }
  // a content change keeps the level it has: not proved for the new content until a step reads below it (declared first:
  // a start in the effects below, in the same commit, proves it again)
  const provedContentRef = useRef(content)
  useLayoutEffect(() => {
    if (provedContentRef.current === content) return
    provedContentRef.current = content
    provedRef.current = false
  }, [content])
  // a wider pane (or the first measure) re-fits at once, from the level it last fitted at this width (else the full
  // row); narrowing keeps the steps taken
  useLayoutEffect(() => {
    if (!on) return
    const prev = widthRef.current
    widthRef.current = width
    if (prev == null || !Number.isFinite(width) || width > prev) startFrom()
  }, [on, width, setLevel])   // eslint-disable-line react-hooks/exhaustive-deps
  // the mode turning on starts the same way
  useLayoutEffect(() => { if (on) startFrom() }, [on, setLevel])   // eslint-disable-line react-hooks/exhaustive-deps
  // ⭐ (2026-11-29, the flip's ladder reads) a SWITCH starts from the level this key last fitted at, when there is one: a
  // double-buffer layer re-targeted to a symbol it showed before lands there (one check) instead of stepping from the
  // level the previous symbol needed, a read per step
  const keyRef = useRef(deferKey)
  useLayoutEffect(() => {
    if (keyRef.current === deferKey) return
    keyRef.current = deferKey
    earlyResumeRef.current = false   // (a new row: its early fit is a new fit, counted as one)
    if (!on || !startOnKeyChange || !startLevelFor) return
    const l = Math.min(max, Math.max(0, Math.floor(startLevelFor(width) || 0)))
    // (review of #3350) levels <= 2 swap the full label for the ticker and are not monotone: there the row climbs from the
    // full row one step at a time and settles at the lowest level that fits (as a cold start does), never a descent
    if (l > 2 && l !== levelRef.current) startFrom()
    // (review of #3350) also when the row is already at that level: a 2 that could be 1 tightens on the switch...
    // (review of #3350, M1) ...unless that level was PROVED for this key at this width (its climb read the level below it
    // clipped): then the switch checks that level once, as a start does (clipped climbs on), instead of 2-3 reads from 0
    else if (l > 0 && l <= 2) {
      descentRef.current = null
      searchRef.current = null
      provedRef.current = true
      let proved = false
      try { proved = !!startProvedFor?.(width) } catch { /* re-check from the full row */ }
      if (proved) { pendingStartRef.current = l; setLevel(() => l) }
      else { pendingStartRef.current = 0; setLevel(() => 0) }
    }
  }, [on, deferKey])   // eslint-disable-line react-hooks/exhaustive-deps
  // new content: re-fit only once it has rested (a scan never pays it), walking down from the level it has
  useEffect(() => {
    if (!on) return undefined
    const t = setTimeout(() => {
      if (levelRef.current <= 0) return
      // (2026-11-29, the per-press reads) a step down this very row at this width already failed: no forced layout again
      try { if (live.current.skipRefit?.()) return } catch { /* re-fit as before */ }
      descentRef.current = content
      provedRef.current = true
      setLevel((l) => Math.max(0, l - 1))
    }, REFIT_REST_MS)
    return () => clearTimeout(t)
  }, [on, content, setLevel])
  // synchronously before paint: on a re-fit's way down, one more level while the row fits and back up one at the first
  // that clips; otherwise one more step up while anything is clipped
  useLayoutEffect(() => {
    if (!on) return
    // a start at a remembered level was set this commit: the check runs on the render that shows that level
    if (pendingStartRef.current !== null) {
      if (level !== pendingStartRef.current) return
      pendingStartRef.current = null
    }
    if (descentRef.current !== null && descentRef.current !== content) descentRef.current = null
    if (descentRef.current === null && level >= max) { settle(level); return }
    // (hidden layer) no read in a frame or a commit: idle time (or the show) takes it
    // (...and an early fit whose slice is spent stops here, after the step this commit rendered: owed again, counted)
    if (isHidden()) { if (owedRunRef.current) { earlyCutRef.current = true; _owedStats.earlyCut += 1 } owe(); return }
    // a commit's read waits for the frame (one pending at a time; the frame reads the row as it then stands): every commit
    // made in a task (2026-12-23, above), not only a switch's; the ladder's own frame read steps and re-reads here at once
    if (deferMeasure && !inFrameRef.current && measuredRef.current !== null && !mountChainRef.current &&
        typeof requestAnimationFrame === 'function' && (measuredRef.current !== measureKey || !clipKnownNow())) {
      deferToFrame()
      return
    }
    if (rafRef.current != null && !inFrameRef.current) { cancelAnimationFrame(rafRef.current); rafRef.current = null }
    // the first measure (a mount) climbs in its own commit chain, as before: each step is a layout effect's update, rendered
    // synchronously right after this commit, and the chain ends at the first read that takes no step
    // ⛔ (review of #6253, LOW-1) the chain is over by the next microtask, however it ended: a chain that stops on an early
    // return above (the last level, a hidden layer, the mode off) never reaches the clear below, and the flag left set made
    // the pane's next commit (a switch) read its layout inside its task
    if (measuredRef.current === null) {
      mountChainRef.current = true
      queueMicrotask(() => { mountChainRef.current = false })
    }
    let stepped = false
    act(read(), (fn) => { stepped = true; fn() })
    if (!stepped) mountChainRef.current = false
  })
}
