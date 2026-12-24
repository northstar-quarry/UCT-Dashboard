// THE NEW CATEGORIES (2026-11-28): every member-felt chart interaction the switch passes do not measure, driven on the
// real member path (DevTools-dispatched mouse and keys into this run's own page) and sampled per animation frame.
// rig.mjs runs one of these per pass with --pattern=<kind>; grade_acts.py grades them.
//
//   pan      drag the plot right (older history comes in from the left), --act-n drags, --act-dwell apart
//   wheel    mouse-wheel zoom: --act-n steps IN, then twice as many OUT (out reaches the lazy history load)
//   hover    the crosshair + legend: pointer moves across the visible bars
//   ind      an indicator ADDED and REMOVED through the Indicators library (Alt+Shift+A, a click on its row)
//   ext      the intraday chart's Extended Hours / Regular Hours buttons
//   range    the range buttons (3M 6M YTD 1Y 5Y Origin)
//   search   type-to-search: each character's key to the suggestion list for that prefix
//   wlswitch the watchlist widget switched to another list (and back) through its own list picker
//   layout   Multi Chart: one board -> 2 charts -> 4 charts -> 2 -> back to the board
//   resize   the chart's edge dragged narrower and wider
//   bg       another tab in front for --bg-ms, then back: freshness and paint on return
//   open     the first open of /charts (cold: this fresh profile's first document) and reloads (warm)
//   popup    a ticker's chart popup (TickerPopup) opened from the page's ticker links
//   live     tick-to-screen: every stream message's arrival to the frame whose close equals its price (RTH only)
//
// Each ACTION is recorded as { i, kind, sub, from, base, frames, ev, paints, ... }: `from` is the page clock just before
// the input was dispatched, `ev` the page's own input events (their timeStamp is the key), `frames` every animation frame
// whose sampled state changed (per chart: visible logical range, newest bar, newest index, visible time range, price
// scale rows, the plot canvas rect, the header symbol, the history pill), `base` the frame before the input, `paints`
// paint-probe.js's paint stamps. The sampler copies no series per frame (the indicator pass reads its new series until
// it is found: that read is in its timings, and says so).

import { settleAfterSamplerStart } from './samplerSettle.mjs'

export const ACT_KINDS = new Set(['pan', 'wheel', 'hover', 'ind', 'ext', 'range', 'search', 'wlswitch', 'layout', 'resize', 'bg', 'open', 'reopen', 'popup', 'live'])

// ── page side (serialised with Function.prototype.toString: each is self-contained) ───────────────────────────────────
function actLib(armed = false, armHover = false) {
  if (window.__act) return true
  const A = (window.__act = { ev: [], frames: [], last: null, on: false, opts: {}, extra: null, max: 8000, armed: !!armed, armHover: !!armHover, until: Infinity, looping: false })
  for (const ty of ['pointerdown', 'pointermove', 'pointerup', 'click', 'wheel', 'keydown', 'visibilitychange', 'resume']) {
    const tgt = ty === 'visibilitychange' || ty === 'resume' ? document : window
    tgt.addEventListener(ty, (e) => {
      if (A.ev.length < 20000) A.ev.push({ ty, ts: Math.round(e.timeStamp * 10) / 10, h: Math.round(performance.now() * 10) / 10, b: e.buttons || 0, k: e.key || null, vis: document.visibilityState })
      // (2026-11-29, ARMED SAMPLING) an action's own input starts the per-frame sampler (a hover move with no button does not)
      // (hover: its own move arms it; every other kind: a press, click, key, wheel or a PRESSED move, never the hover move a
      // driver makes before its input, e.g. the wheel's)
      if (A.armed && ty !== 'visibilitychange' && ty !== 'resume' && (ty !== 'pointermove' || e.buttons || A.armHover)) A.arm()
      // the first frame after a return (bg): when the page is on screen again, even if nothing on it changes
      if ((ty === 'visibilitychange' && document.visibilityState === 'visible') || ty === 'resume') requestAnimationFrame(() => { const n = performance.now(); A.ev.push({ ty: 'raf-after-' + ty, ts: Math.round(n * 10) / 10, h: Math.round(n * 10) / 10 }) })
    }, { capture: true, passive: true })
  }
  const tnum = (t) => (t == null ? null : typeof t === 'number' ? t : typeof t === 'string' ? Date.parse(t) / 1000 : t.year ? Date.UTC(t.year, t.month - 1, t.day) / 1000 : null)
  A.tnum = tnum
  // (2026-11-29, the profiled ACT sweep 46219296687: the rig's own per-frame DOM queries were 15-25 ms of every 1.5 s
  // window) the widget, its plot canvas and its header label are found ONCE and reused while they are still the shown
  // ones (connected, not inert); a remount or a hidden board's layer swap finds them again
  const live = (el) => !!el && el.isConnected && !__inHidden(el)
  A.cache = new Map()
  A.front = (id) => {
    const c = A.cache.get(id)
    if (c && live(c.W)) return c.W
    const W = [...document.querySelectorAll(`[data-widget-id="${CSS.escape(id)}"]`)].find((w) => !__inHidden(w)) || null
    A.cache.set(id, { W, cv: null, hl: null })
    return W
  }
  A.rect = (W, id) => {
    if (!W) return null
    const c = id != null ? A.cache.get(id) : null
    let best = c && live(c.cv) && W.contains(c.cv) ? c.cv : null
    if (!best) {
      let area = 0
      for (const cv of W.querySelectorAll('canvas')) { if (__inHidden(cv)) continue; const r = cv.getBoundingClientRect(); if (r.width * r.height > area) { area = r.width * r.height; best = cv } }
      if (c) c.cv = best
    }
    if (!best) return null
    const r = best.getBoundingClientRect()
    return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)]
  }
  // the chart's own state (its model): what the library draws at its next paint
  A.readChart = (h) => {
    const o = {}
    try { const lr = h.visibleRange(); o.lr = lr ? [Math.round(lr.from * 100) / 100, Math.round(lr.to * 100) / 100] : null } catch (e) { o.lr = null }
    try { const nb = h.newestBar(); o.nb = nb ? [tnum(nb.time), nb.close] : null } catch (e) { o.nb = null }
    try { o.ni = h.newestIndex() } catch (e) { o.ni = null }
    try { const v = h.visibleTimeRange(); o.vt = v ? [tnum(v.from), tnum(v.to)] : null } catch (e) { o.vt = null }
    if (o.nb && o.nb[1] != null) { try { o.y0 = Math.round(h.priceToY(o.nb[1]) * 10) / 10; o.y1 = Math.round(h.priceToY(o.nb[1] * 1.01) * 10) / 10 } catch (e) { /* */ } }
    return o
  }
  // ⭐ (2026-11-29) THE CHART AS PAINTED, NOT AS MODELLED. The library applies a new view inside its own rAF draw; a read
  // at any other moment can see a model state no frame drew (a range set in the same task as the data is pending until
  // the draw; the post-frame message runs behind the app's next task). paint-probe.js calls __paintRead right after the
  // library drew into a VISIBLE lightweight-charts canvas of a widget: the chart's state is snapshotted there (pt = that
  // moment) and every sample uses the snapshot. A chart that has not painted since its read began is read live and
  // marked unpainted (pt null): grade_acts.py never times or compares an unpainted read. Charts not on the board (the
  // ticker popup's, keyed 'popup' by the probe) are matched by elimination: the registered charts with no widget box.
  A.painted = {}
  A.paintedH = {}   // the debug handle each painted read was taken from
  // (chained: the open probe's own reader, installed at document start, keeps reading)
  const prevRead = typeof window.__paintRead === 'function' ? window.__paintRead : null
  window.__paintRead = (w, at) => {
    if (prevRead) { try { prevRead(w, at) } catch (e) { /* */ } }
    if (!A.on) return
    const d = window.__uctChartDebug || {}
    const ids = d[w] ? [w] : Object.keys(d).filter((id) => !document.querySelector(`[data-widget-id="${CSS.escape(id)}"]`))
    for (const id of ids) { const o = A.readChart(d[id]); o.pt = Math.round(at * 10) / 10; A.painted[id] = o; A.paintedH[id] = d[id] }
  }
  A.read = (id) => {
    const h = (window.__uctChartDebug || {})[id]
    if (!h) return null
    let p = window.__paintProbe ? A.painted[id] : null
    // ⭐ (2026-11-29, E1 #3295 S6) A LAYER FLIP SHOWS A CHART THAT IS ALREADY DRAWN: the debug handle moves to the new
    // front, but nothing repaints, so __paintRead never fires and the painted snapshot stays the OLD front's (every E1
    // ext flip read "never complete"). When the handle differs from the one the snapshot was taken from, the new front
    // is read now and stamped at this frame, the first one the swap is on screen (A.read runs once per frame).
    if (p && A.paintedH[id] && A.paintedH[id] !== h) {
      const o2 = A.readChart(h); o2.pt = Math.round(performance.now() * 10) / 10; o2.swap = 1
      A.painted[id] = o2; A.paintedH[id] = h; p = o2
    }
    const o = p ? { ...p } : { ...A.readChart(h), pt: window.__paintProbe ? null : -1 }
    const W = A.front(id)
    o.r = A.rect(W, id)
    // (2026-11-29, --act-fit=1) THE CANVAS FITS ITS BOX: every visible canvas of the chart, its backing size against its CSS
    // box x devicePixelRatio. A frame painted with a canvas whose bitmap is still the old size is a stretched (or squashed)
    // chart; `fit` = [the worst |bitmap - box| over width and height in device px, the canvases read]
    if (W && A.opts.fit) {
      let worst = 0, n = 0
      const dpr = window.devicePixelRatio || 1
      for (const cv of W.querySelectorAll('canvas')) {
        if (__inHidden(cv)) continue
        const r = cv.getBoundingClientRect()
        if (!(r.width > 0 && r.height > 0)) continue
        n++
        worst = Math.max(worst, Math.abs(cv.width - Math.round(r.width * dpr)), Math.abs(cv.height - Math.round(r.height * dpr)))
      }
      o.fit = [worst, n]
    }
    if (W) {
      const c = A.cache.get(id)
      let hl = c && live(c.hl) && W.contains(c.hl) ? c.hl : null
      if (!hl) { hl = [...W.querySelectorAll('[data-testid="sym-label"]')].find((e) => !__inHidden(e)) || null; if (c) c.hl = hl }
      o.hs = hl ? hl.textContent.trim().split(/\s+/)[0].slice(0, 16) : null
      o.pill = !!W.querySelector('[class*="originSpinner"]')
    }
    return o
  }
  A.ids = () => {
    if (A.opts.allIds) return Object.keys(window.__uctChartDebug || {})
    return (A.opts.ids || ['flip-chart']).filter((id) => (window.__uctChartDebug || {})[id])
  }
  A.start = (opts) => {
    A.opts = opts || {}
    A.on = true
    A.ev.length = 0
    A.frames.length = 0
    // the charts as they stand at the start, settled (the action's base): painted already, nothing pending (pt -1)
    A.painted = {}
    A.paintedH = {}
    for (const id of A.ids()) { const h = (window.__uctChartDebug || {})[id]; if (h) { A.painted[id] = { ...A.readChart(h), pt: -1 }; A.paintedH[id] = h } }
    let prev = ''
    // the state is read AFTER the frame's own work (a message posted from the frame's callback runs once its rendering
    // is done): the chart applies a new view inside its own frame callback, so a read at the frame's start saw the old
    // view and the paint that drew the new one was one frame earlier than the read (a 16 ms over-count)
    if (A.ch) { try { A.ch.port1.close() } catch (e) { /* */ } }
    const ch = (A.ch = new MessageChannel())
    let pend = null
    // ⭐⭐ (2026-11-29, the wheel's late arrival, traced) ARMED SAMPLING: a page with a frame callback pending at every frame
    // gets its input aligned to the frame (Chrome's main-thread event queue dispatches it at the next BeginMainFrame; the
    // browser forwards it at a frame too): a bare lightweight-charts page measured 1-18 ms from a wheel's timeStamp to its
    // handler, 21-34 ms with one requestAnimationFrame loop beside it, and the rig's sampler IS such a loop. A member's
    // idle chart has none (chart/adaptiveFrameLoop.js). So with `armed`, the loop runs only from the action's own input
    // (A.arm, from the capture listeners above) to A.until, and stops between actions (A.take): the input reaches the page
    // as it reaches a member's, and every frame after it is still sampled.
    const tick = (t) => {
      if (!A.on) return
      if (A.armed && performance.now() > A.until) { A.looping = false; return }
      pend = t; ch.port2.postMessage(0); requestAnimationFrame(tick)
    }
    A.arm = () => {
      A.until = performance.now() + (A.opts.armMs || 5000)
      if (!A.looping && A.on) { A.looping = true; requestAnimationFrame(tick) }
    }
    A.sample = (t) => {
      if (!A.on || t == null) return
      const c = {}
      for (const id of A.ids()) { const o = A.read(id); if (o) c[id] = o }
      let x = null
      try { x = A.extra ? A.extra() : null } catch (e) { x = { err: String(e).slice(0, 60) } }
      const j = JSON.stringify([c, x])
      // p: the previous read (same state as before): the paint that drew this state ran between p and n
      const now = performance.now()
      if (j !== prev) { const f = { t: Math.round(t * 10) / 10, n: Math.round(now * 10) / 10, p: A.lastN == null ? null : Math.round(A.lastN * 10) / 10, c, x }; if (A.frames.length < A.max) A.frames.push(f); A.last = f; prev = j }
      A.lastN = now
    }
    ch.port1.onmessage = () => A.sample(pend)
    A.sample(performance.now())
    A.until = A.armed ? 0 : Infinity
    A.looping = !A.armed
    if (!A.armed) requestAnimationFrame(tick)
    return true
  }
  A.stop = () => { A.on = false; return true }
  // the mark first samples the page as it is now (with the action's own extra read in place): the action's base
  A.mark = () => { if (A.sample) A.sample(performance.now()); return Math.round(performance.now() * 10) / 10 }
  // (2026-11-29) Long Animation Frames (>= 50 ms) with per-script attribution, as the flip sampler records them (rig.mjs F.loaf):
  // each action's record carries the ones that started at or after its mark (source-mapped offline: maps-<side>.tar)
  A.loaf = []
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) { if (A.loaf.length >= 400) A.loaf.shift(); A.loaf.push({ s: Math.round(e.startTime), d: Math.round(e.duration), blk: Math.round(e.blockingDuration || 0), rs: Math.round(e.renderStart || 0), sl: Math.round(e.styleAndLayoutStart || 0), sc: (e.scripts || []).slice(0, 12).map((x) => ({ inv: String(x.invoker || '').slice(0, 80), it: x.invokerType, src: String(x.sourceURL || '').replace(location.origin, '').slice(0, 120), fn: String(x.sourceFunctionName || '').slice(0, 60), ch: x.sourceCharPosition, s: Math.round(x.startTime), d: Math.round(x.duration), fsl: Math.round(x.forcedStyleAndLayoutDuration || 0), pause: Math.round(x.pauseDuration || 0) })) }) } }).observe({ type: 'long-animation-frame', buffered: false }) } catch (e) { A.loafErr = String(e) }
  // everything recorded since the previous take: the frame in force at `from` is the base
  A.take = (from) => {
    if (A.armed) A.until = 0   // the loop stops at its next frame; the next action's input starts it again
    const fr = A.frames.splice(0)
    const pre = fr.filter((f) => f.n < from)
    const base = pre.length ? pre[pre.length - 1] : A.prevLast || null
    A.prevLast = A.last
    const PP = window.__paintProbe
    const paints = PP ? PP.paints.splice(0).filter((p) => p.end >= from - 50).map((p) => ({ w: p.w, t: Math.round(p.t * 10) / 10, end: Math.round(p.end * 10) / 10, c: p.complete == null ? null : Math.round(p.complete * 10) / 10 })) : null
    const loaf = A.loaf.splice(0).filter((x) => x.s + x.d >= from)
    return { base, frames: fr.filter((f) => f.n >= from), ev: A.ev.splice(0).filter((e) => e.h >= from - 5), paints, loaf }
  }
  return true
}

// the extra per-frame reads, by kind (installed as __act.extra)
function extraHover(id) {
  const A = window.__act
  A.extra = () => {
    const W = A.front(id)
    if (!W) return null
    return { leg: [...W.querySelectorAll('[class*="legendVal"],[class*="barVal"]')].filter((e) => !__inHidden(e)).map((e) => e.textContent.trim()).slice(0, 10) }
  }
  return true
}
function extraInd(id, pre) {
  const A = window.__act
  const preSet = new Set(pre)
  // (the profiled sweep: this read, a copy of every series each frame, was the top cost of the ind pass's windows) once
  // the action's answer is on screen (a new instance drawn on >= 90% of the view, or a pre-existing one gone) the read
  // stops and its last answer stands: the frames after it are graded on the chart's view, never on this read
  let done = null
  A.extra = () => {
    if (done) return done
    const h = (window.__uctChartDebug || {})[id]
    if (!h) return null
    const es = h.engineSeries() || []
    const inst = [...new Set(es.map((s) => s.instanceId))]
    const cov = {}
    let vr = null
    try { vr = h.visibleTimeRange() } catch (e) { vr = null }
    const tn = A.tnum
    const lo = vr ? tn(vr.from) : null, hi = vr ? tn(vr.to) : null
    for (const s of es) {
      if (preSet.has(s.instanceId)) continue
      const rows = [s.data, ...(s.runs || [])]
      let n = 0, fin = 0
      for (const d of rows) for (const r of d) { const t = tn(r.time); if (lo != null && (t < lo || t > hi)) continue; n++; if (typeof r.value === 'number' && Number.isFinite(r.value)) fin++ }
      const k = s.instanceId
      const c = cov[k] || (cov[k] = { n: 0, fin: 0 })
      c.n = Math.max(c.n, n); c.fin = Math.max(c.fin, fin)
    }
    const out = { inst, cov }
    const added = Object.values(cov).some((c) => c.n > 0 && c.fin / c.n >= 0.9)
    const removed = [...preSet].some((k) => !inst.includes(k))
    if (added || removed) done = out
    return out
  }
  return true
}
function extraSearch() {
  const A = window.__act
  A.extra = () => ({ opts: [...document.querySelectorAll('[class*="resultSym"]')].filter((e) => e.offsetParent && !__inHidden(e)).map((e) => e.textContent.trim()).slice(0, 12) })
  return true
}
function extraRows() {
  const A = window.__act
  A.extra = () => {
    const root = document.querySelector('[data-board-current]') || document
    return { rows: [...root.querySelectorAll('[data-watch-sym]')].filter((e) => !__inHidden(e)).map((e) => e.getAttribute('data-watch-sym')).slice(0, 12) }
  }
  return true
}
function extraModal() {
  const A = window.__act
  A.extra = () => {
    const m = document.querySelector('[data-testid="chart-modal"]')
    if (!m) return { modal: 0 }
    const s = m.querySelector('[class*="modalSym"]')
    return { modal: 1, sym: s ? s.textContent.trim() : null, canvases: m.querySelectorAll('canvas').length }
  }
  return true
}

// document-start: the first open of the page. Per animation frame for 45 s (or until 6 s after every chart is stable),
// every chart handle's state, from the navigation's start (performance.now() 0)
/**
 * (2026-11-30, the lead's ruling; review of #3441) THE SORT VERDICT, pure (checked by sort_check.mjs, pasted into the page
 * probe by OPEN_PROBE_JS). An entry is a live-sort reorder only when EVERY source:
 *   - is a list row moved straight up or down (no sideways move, same size) by a whole multiple of its height (2 px slack);
 *   - belongs to a list whose children were RE-ORDERED (the same nodes removed and added: nothing added or removed) in the
 *     150 ms before, and that list has NOT moved since (its top equals the top recorded at the reorder, 1 px): a block
 *     growing above the list moves the list itself, and that is a shift, never a sort;
 * and the list's MEMBERSHIP is unchanged: the row keys it holds now are the ones it held at the reorder (same set).
 * (2026-11-30, diag 46432518190) NOT "the moves sum to 0": a layout-shift entry reports a SUBSET of the moved rows (the
 * browser caps its sources at 5, the largest movers first), so a real re-sort's sources can all move up (NIO -27,
 * VMET -137 while the rows they passed moved down unreported). The reorder record (same nodes moved), the unmoved list top
 * and the unchanged membership are what a push or a growing block cannot produce.
 * and a row's quote text changed in the 5 s before.
 *   srcs:  [{ list, dx, dy, dw, dh, rowH }]   (list: any key naming the row's list; null = not a row)
 *   lists: Map(list -> { at, top0, top, same }) (at: the reorder's time, top0: the list's top then, top: its top now,
 *                                              same: its row keys now are the set it held at the reorder)
 */
export function sortVerdict(srcs, lists, startTime, lastRowText) {
  if (!Array.isArray(srcs) || !srcs.length || lastRowText == null || lastRowText < startTime - 5000) return false
  for (const s of srcs) {
    if (s.list == null || !(s.rowH > 4)) return false
    if (Math.abs(s.dx) > 1 || Math.abs(s.dw) > 1 || Math.abs(s.dh) > 1 || Math.abs(s.dy) < 2) return false
    if (Math.abs(s.dy / s.rowH - Math.round(s.dy / s.rowH)) * s.rowH > 3) return false   // 3 px: fractional row heights (diag 46432518190: -137 for 5 rows of 27)
    const L = lists.get(s.list)
    if (!L || L.at == null || L.at < startTime - 150 || L.at > startTime + 1) return false
    if (!Number.isFinite(L.top0) || !Number.isFinite(L.top) || Math.abs(L.top - L.top0) > 1) return false
    if (L.same !== true) return false
  }
  return true
}

function openProbe() {
  if (window.top !== window || window.__openProbe) return
  const O = (window.__openProbe = { frames: [], done: false, painted: {} })
  // (2026-11-29, ACT-reopen) every layout shift of the document, and whether a CHART pane moved in it (a source node inside
  // a chart widget): the repeat open's "no layout jump" read, beside the frames' own VISIBLE_CHANGE
  O.shifts = []
  try {
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) {
        if (O.shifts.length >= 300 || e.hadRecentInput) continue
        const chart = (e.sources || []).some((src) => { const n = src.node; const el = n && (n.nodeType === 1 ? n : n.parentElement); const w = el && el.closest && el.closest('[data-widget-id]'); return !!(w && (w.querySelector('canvas') || /chart/i.test(w.getAttribute('data-widget-type') || ''))) })
        // (2026-11-29, zero shifts) WHERE it moved: 'chart' (a chart widget), 'board' (any other widget, a grid cell), 'toolbar'
        // (the workspace's own header row) or 'page' (the rail, the tape...). Graded: chart / board / toolbar must be 0
        const areaOf = (src) => {
          const n = src.node; const el = n && (n.nodeType === 1 ? n : n.parentElement)
          if (!el || !el.closest) return 'page'
          const w = el.closest('[data-widget-id]')
          if (w && (w.querySelector('canvas') || /chart/i.test(w.getAttribute('data-widget-type') || ''))) return 'chart'
          if (w || el.closest('.react-grid-item')) return 'board'
          const h = el.closest('header')
          if (h && h.querySelector('[data-guide="workspace.layouts"],[data-guide="workspace.layoutsMenuBtn"],[data-guide="workspace.widgets"]')) return 'toolbar'
          return 'page'
        }
        const RANK = { chart: 3, board: 2, toolbar: 1, page: 0 }
        // (review of #3310) EVERY source's area, as a set: a toolbar source in an entry led by a chart source is still graded
        const areas = [...new Set((e.sources || []).map(areaOf))].sort((a, b) => RANK[b] - RANK[a])
        const area = areas[0] || 'page'
        // --shift-cause=1: the DOM changes just before it (masked text: letters a, digits 9; never the words themselves)
        const cause = O.muts ? O.muts.filter((m) => m.t <= e.startTime + 1 && m.t >= e.startTime - 120).slice(-6).map((m) => ({ el: m.el, k: m.k, x: m.x, ...(m.p ? { p: m.p } : {}) })) : undefined
        // (2026-11-30) a CLASS-LESS element is named by its place: the nearest classed ancestor and the child indexes down to
        // it, plus its inline style keys (`path`); a classed one keeps its class only, as before
        const clsOf = (x) => String(x.className && x.className.baseVal !== undefined ? x.className.baseVal : x.className || '').split(' ')[0]
        const pathOf = (el) => {
          if (!el || clsOf(el)) return undefined
          const idx = []
          let x = el
          while (x && x.parentElement && !clsOf(x) && idx.length < 8) { idx.unshift(`${x.tagName.toLowerCase()}:${[...x.parentElement.children].indexOf(x)}`); x = x.parentElement }
          const anc = x ? `${x.tagName.toLowerCase()}.${clsOf(x).slice(0, 40)}` : '?'
          const keys = el.style ? [...el.style].slice(0, 8).join(',') : ''
          return `${anc} > ${idx.join(' > ')}${keys ? ` {${keys}}` : ''}`
        }
        // which elements moved (class or tag, and the rect change): what to fix at the source
        const who = (e.sources || []).slice(0, 4).map((src) => { const n = src.node; const el = n && (n.nodeType === 1 ? n : n.parentElement); const p = src.previousRect; const q = src.currentRect; return { path: pathOf(el), el: el ? `${el.tagName.toLowerCase()}.${String(el.className && el.className.baseVal !== undefined ? el.className.baseVal : el.className || '').split(' ')[0].slice(0, 40)}` : null, d: p && q ? [Math.round(q.x - p.x), Math.round(q.y - p.y), Math.round(q.width - p.width), Math.round(q.height - p.height)] : null } })
        // (2026-11-29) a TEXT LEAF moved by its OWN text changing (a value replacing a blank in a right-aligned cell), and
        // nothing else in the entry: `ownText` (needs --shift-cause's ring of text changes, `O.lastText`). Graded apart.
        const ownOf = (src) => { const n = src.node; const el = n && (n.nodeType === 1 ? n : n.parentElement); if (!el || el.children.length || !O.lastText) return false; const at = O.lastText.get(el); return at != null && at >= e.startTime - 120 && at <= e.startTime + 1 }
        const ownText = !!(e.sources && e.sources.length && e.sources.every(ownOf))
        // (2026-11-30, the lead's ruling) SORT: every source is a list row moved straight up or down by whole rows (same
        // size, no sideways move), its list's children were re-ordered (not added or removed) just now, and a row's quote
        // text changed in the 5 s before: the live sort settling, intended motion, counted apart (grade_acts: never failed)
        let sort = false
        let sortWhy
        if (O.lastReorder && e.sources && e.sources.length) {
          const lists = new Map()
          const srcs = e.sources.map((src) => {
            const n = src.node; const el = n && (n.nodeType === 1 ? n : n.parentElement)
            const row = el && el.closest && el.closest('[data-watch-sym],[class*="listRow"]')
            const p = src.previousRect; const q = src.currentRect
            const list = row ? row.parentElement : null
            if (list && !lists.has(list)) {
              const rec = O.lastReorder.get(list)
              const keys = [...list.children].map((c) => c.getAttribute('data-watch-sym') || c.textContent.slice(0, 24)).sort().join('|')
              lists.set(list, { at: rec ? rec.t : null, top0: rec ? rec.top : null, top: list.getBoundingClientRect().top, same: !!rec && rec.keys === keys })
            }
            return { list, dx: p && q ? q.x - p.x : 99, dy: p && q ? q.y - p.y : 0, dw: p && q ? q.width - p.width : 99, dh: p && q ? q.height - p.height : 99,
              rowH: row ? row.getBoundingClientRect().height : 0 }
          })
          sort = sortVerdict(srcs, lists, e.startTime, O.lastRowText)
          // (diagnostic) when every source is a row but the verdict says no, say which condition failed (`sortWhy`)
          if (!sort && srcs.every((x) => x.list)) {
            const L = lists.get(srcs[0].list) || {}
            sortWhy = L.at == null ? `noReorder(seen ${O.reorders || 0})`
              : (L.at < e.startTime - 150 || L.at > e.startTime + 1) ? `reorderAt${Math.round(L.at - e.startTime)}`
              : Math.abs((L.top ?? 0) - (L.top0 ?? 0)) > 1 ? `listMoved${Math.round((L.top ?? 0) - (L.top0 ?? 0))}`
              : L.same !== true ? 'membership'
              : (O.lastRowText == null || O.lastRowText < e.startTime - 5000) ? 'noQuote'
              : 'geometry'
          }
        }
        O.shifts.push({ t: Math.round(e.startTime), v: Math.round(e.value * 10000) / 10000, chart, area, areas, who, ownText, ...(sort ? { sort } : {}), ...(sortWhy ? { sortWhy } : {}), ...(cause ? { cause } : {}) })
      }
    }).observe({ type: 'layout-shift', buffered: true })
  } catch (e) { /* no layout-shift entries */ }
  // --shift-cause=1 (window.__shiftCause set before this probe): a ring of the DOM's text and child changes, by element
  // class, so a shift can name what changed width in front of it (a countdown, a price, a list arriving)
  if (window.__shiftCause) {
    O.muts = []
    O.lastText = new WeakMap()   // element -> when its own text last changed
    // (2026-11-30, the lead's ruling) a LIVE-SORT reorder: a list whose children were MOVED (the same nodes removed and added
    // in one batch: React re-ordering keyed rows), and when a row's text (a quote) last changed
    O.lastReorder = new WeakMap()   // list element -> { t: when its children were last re-ordered, top: its top then }
    O.lastRowText = null
    const nm = (el) => (el && el.tagName ? `${el.tagName.toLowerCase()}.${String(el.className && el.className.baseVal !== undefined ? el.className.baseVal : el.className || '').split(' ')[0].slice(0, 40)}` : null)
    const mask = (t) => String(t || '').slice(0, 16).replace(/[A-Za-z]/g, 'a').replace(/[0-9]/g, '9')
    const start = () => {
      try {
        new MutationObserver((list) => {
          const t = performance.now()
          const moved = new Map()   // list element -> { add: Set, rem: Set }
          for (const m of list) {
            if (m.type === 'childList' && m.target.nodeType === 1) {
              const g = moved.get(m.target) || { add: new Set(), rem: new Set() }
              m.addedNodes.forEach((x) => g.add.add(x)); m.removedNodes.forEach((x) => g.rem.add(x))
              moved.set(m.target, g)
            }
            if (m.type === 'characterData' || (m.type === 'childList' && [...m.addedNodes, ...m.removedNodes].some((x) => x.nodeType === 3))) {
              const host = m.target.nodeType === 1 ? m.target : m.target.parentElement
              if (host && host.closest && host.closest('[data-watch-sym],[class*="listRow"]')) O.lastRowText = t
            }
          }
          for (const [listEl, g] of moved) {
            if (g.add.size && g.add.size === g.rem.size && [...g.add].every((x) => g.rem.has(x))) {
              const keys = [...listEl.children].map((c) => c.getAttribute('data-watch-sym') || c.textContent.slice(0, 24)).sort().join('|')
              O.lastReorder.set(listEl, { t, top: listEl.getBoundingClientRect().top, keys })
              O.reorders = (O.reorders || 0) + 1
            }
          }
          for (const m of list) {
            const el = m.target.nodeType === 1 ? m.target : m.target.parentElement
            if (!el || el.tagName === 'CANVAS' || el.closest('canvas')) continue
            if (m.type === 'characterData' || (m.type === 'childList' && [...m.addedNodes, ...m.removedNodes].some((x) => x.nodeType === 3))) O.lastText.set(el, t)
            const np = (el && !String(el.className && el.className.baseVal !== undefined ? el.className.baseVal : el.className || '') && el.parentElement)
              ? `${nm(el.closest('[class]:not(svg *)') || el.parentElement)} > ${el.tagName.toLowerCase()}` : undefined
            O.muts.push({ t, el: nm(el), ...(np ? { p: np } : {}), k: m.type === 'characterData' ? 'text' : m.type === 'attributes' ? `@${m.attributeName}` : `+${m.addedNodes.length}-${m.removedNodes.length}`, x: m.type === 'characterData' ? mask(m.target.data) : undefined })
          }
          if (O.muts.length > 4000) O.muts.splice(0, O.muts.length - 2000)
        }).observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['style', 'class'] })
      } catch (e) { /* no observer */ }
    }
    if (document.documentElement) start(); else document.addEventListener('readystatechange', start, { once: true })
  }
  const tn = (t) => (t == null ? null : typeof t === 'number' ? t : typeof t === 'string' ? Date.parse(t) / 1000 : t.year ? Date.UTC(t.year, t.month - 1, t.day) / 1000 : null)
  const readChart = (h) => {
    const o = {}
    try { const lr = h.visibleRange(); o.lr = lr ? [Math.round(lr.from * 100) / 100, Math.round(lr.to * 100) / 100] : null } catch (e) { o.lr = null }
    try { const nb = h.newestBar(); o.nb = nb ? [tn(nb.time), nb.close] : null } catch (e) { o.nb = null }
    try { o.ni = h.newestIndex() } catch (e) { o.ni = null }
    try { const v = h.visibleTimeRange(); o.vt = v ? [tn(v.from), tn(v.to)] : null } catch (e) { o.vt = null }
    if (o.nb && o.nb[1] != null) { try { o.y0 = Math.round(h.priceToY(o.nb[1]) * 10) / 10; o.y1 = Math.round(h.priceToY(o.nb[1] * 1.01) * 10) / 10 } catch (e) { /* */ } }
    return o
  }
  let prev = ''
  // ⭐ (2026-11-29) A CHART'S STATE IS RECORDED AS IT WAS PAINTED (paint-probe.js `__paintRead`): right after the library's
  // own draw into that chart's visible canvas. ⛔ Never read from this probe's rAF callback: it runs before the library's
  // in the same frame, and saw the default 66-bar view of a chart whose framed range was set in the same task as its
  // data and applied at the draw (every chart, every open: a VISIBLE_CHANGE no member ever saw). Without the paint probe
  // (no --pixels) the state is read live and marked unpainted (pt null): the grader does not time or compare it.
  const record = (t, n) => {
    const c = {}
    const d = window.__uctChartDebug || {}
    const live = !window.__paintProbe
    for (const id of Object.keys(d)) {
      if (live) { const o = readChart(d[id]); o.pt = null; c[id] = o } else if (O.painted[id]) c[id] = O.painted[id]
    }
    const widgets = document.querySelectorAll('[data-board-current] [data-widget-id], [data-widget-id]').length
    const j = JSON.stringify(c)
    if (j !== prev) { if (O.frames.length < 6000) O.frames.push({ t: Math.round(t * 10) / 10, n: Math.round(n * 10) / 10, c, widgets }); prev = j; O.lastChange = n }
    return c
  }
  window.__paintRead = (w, at) => {
    const d = window.__uctChartDebug || {}
    if (!d[w] || O.done) return
    const o = readChart(d[w])
    o.pt = Math.round(at * 10) / 10
    O.painted[w] = o
    record(at, at)
  }
  const tick = (t) => {
    const n = performance.now()
    const c = record(t, n)
    if (n < 45000 && !(O.lastChange && n - O.lastChange > 6000 && Object.keys(c).length && Object.values(c).every((o) => o.nb))) requestAnimationFrame(tick)
    else O.done = true
  }
  requestAnimationFrame(tick)
}
// the probe and the pure verdict it calls (sortVerdict), in one page-side scope
export const OPEN_PROBE_JS = `(() => { const sortVerdict = ${sortVerdict.toString()}; (${openProbe.toString()})() })()`
/** The ACT probe's page library, as source (paint_read_check.mjs loads it into a sandbox to rail A.read). */
export const ACT_LIB_SRC = actLib.toString()

// document-start: every stream message's arrival (EventSource / WebSocket), before any app listener sees it
function liveHook() {
  if (window.top !== window || window.__liveHook) return
  const L = (window.__liveHook = { msgs: [], max: 20000 })
  const rec = (src, type, data) => {
    if (L.msgs.length >= L.max) return
    L.msgs.push({ t: Math.round(performance.now() * 10) / 10, src, type, d: typeof data === 'string' ? data.slice(0, 600) : null, ...(L.syn ? { syn: 1 } : {}) })
  }
  const E = window.EventSource
  if (E) {
    const seen = new WeakSet()
    const wrap = (es, type, fn) => function (ev) { if (!seen.has(ev)) { seen.add(ev); rec(es.__url || '', type, ev && ev.data) } return fn.apply(this, arguments) }
    const add = E.prototype.addEventListener
    E.prototype.addEventListener = function (type, fn, o) { return add.call(this, type, typeof fn === 'function' ? wrap(this, type, fn) : fn, o) }
    L.es = []
    const W = function (url, o) { const es = new E(url, o); try { es.__url = String(url).replace(location.origin, '').split('?')[0] } catch (e) { /* */ } L.es.push(es); return es }
    // (--live-synthetic) a SYNTHETIC message, in the stream's own format, dispatched on the page's open stream of that
    // path: the app's own listeners handle it exactly as a server message (the client half of tick-to-screen, off hours)
    window.__rigEmit = (path, type, data) => { let n = 0; for (const es of L.es) { if (es.readyState === 2 || String(es.__url).indexOf(path) < 0) continue; L.syn = true; try { es.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(data) })) } finally { L.syn = false } n++ } return n }
    W.prototype = E.prototype
    Object.assign(W, { CONNECTING: 0, OPEN: 1, CLOSED: 2 })
    const d = Object.getOwnPropertyDescriptor(E.prototype, 'onmessage')
    if (d && d.set) Object.defineProperty(E.prototype, 'onmessage', { configurable: true, get() { return d.get.call(this) }, set(fn) { d.set.call(this, typeof fn === 'function' ? wrap(this, 'message', fn) : fn) } })
    window.EventSource = W
  }
  const WS = window.WebSocket
  if (WS) {
    const W2 = function (...a) { const s = new WS(...a); s.addEventListener('message', (ev) => rec('ws:' + String(a[0]).replace(/^wss?:\/\/[^/]+/, '').split('?')[0], 'message', typeof ev.data === 'string' ? ev.data : null)); return s }
    W2.prototype = WS.prototype
    Object.assign(W2, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 })
    window.WebSocket = W2
  }
}
export const LIVE_HOOK_JS = `(${liveHook.toString()})()`
// (layout / popup) the paint probe stamps every chart widget, not only the flip charts
export const PAINT_ALL_JS = 'window.__paintProbeAllWidgets = true'

const call = (fn, ...args) => `(${fn.toString()})(${args.map((a) => JSON.stringify(a)).join(',')})`

// ── node side ─────────────────────────────────────────────────────────────────────────────────────────────────────
export async function runActs(ctx) {
  const { kind, c, run, sleep, arg, out, save, OUT, writeFileSync, tf } = ctx
  const N = Number(arg('act-n', '0')) || null
  const DW = Number(arg('act-dwell', '0')) || null
  const SYMS = Math.max(1, Number(arg('act-syms', '1')))
  const PROF = new Set(String(arg('cpuprofile', '')).split(',').filter(Boolean).map(Number))
  // --act-trace=i,j (2026-11-28, the wheel/drag input delay): a Chromium trace of those actions (from just before the input
  // to the end of the dwell; input + latencyInfo + scheduler + frames), beside the record as <out>.act<i>.trace.json, with
  // `traceAlign`: the performance.now() of a user-timing mark '__actAlign' in the trace (trace time onto page time)
  const TRACE = new Set(String(arg('act-trace', '')).split(',').filter(Boolean).map(Number))
  const TRACE_CATS = ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'disabled-by-default-devtools.timeline.frame',
    'toplevel', 'v8.execute', 'blink.user_timing', 'latencyInfo', 'input', 'benchmark', 'blink', 'cc', 'viz', 'gpu', 'scheduler',
    'renderer.scheduler', 'disabled-by-default-input', 'disabled-by-default-latencyInfo',
    ...(arg('act-trace-stacks', '') === '1' ? ['disabled-by-default-devtools.timeline.stack'] : [])]
  let traceSink = null
  const traceStart = async (cats = TRACE_CATS) => {
    if (!traceSink) {
      traceSink = { on: false, events: [], done: null }
      c.on((m) => { if (!traceSink.on) return; if (m.method === 'Tracing.dataCollected') { for (const e of m.params.value) traceSink.events.push(e) } else if (m.method === 'Tracing.tracingComplete') { traceSink.on = false; if (traceSink.done) traceSink.done() } })
    }
    traceSink.events = []; traceSink.on = true; traceSink.done = null
    await c.send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { recordMode: 'recordAsMuchAsPossible', includedCategories: cats } })
    await sleep(50)
    await settleAfterSamplerStart(run, sleep, cats)   // the sampler's own start, off the input (samplerSettle.mjs)
    return run(`(()=>{const t=performance.now();performance.mark('__actAlign');return t})()`).catch(() => null)
  }
  const traceStop = async (i) => {
    const fin = new Promise((r) => { traceSink.done = r })
    await c.send('Tracing.end')
    await Promise.race([fin, sleep(30000)])
    traceSink.on = false
    writeFileSync(OUT.replace(/\.json$/, '') + `.act${i}.trace.json`, JSON.stringify({ traceEvents: traceSink.events }))
    traceSink.events = []
  }
  const ids = ['flip-chart', ...(ctx.tf2 ? ['flip-chart-2'] : [])]
  const acts = []
  // (2026-11-29) armed sampling for the input-driven kinds (actLib `A.arm`); live ticks, a background return and a first open
  // have no input of their own and keep the always-on loop. --act-armed=0: the always-on loop everywhere (as before).
  const ARMED = !['live', 'bg', 'open'].includes(kind) && arg('act-armed', '1') !== '0'
  out.acts = { kind, n: 0, file: OUT.replace(/\.json$/, '') + '.act.json', armed: ARMED }
  await run(`(${actLib.toString()})(${ARMED}, ${kind === 'hover'})`)
  // the switch passes' per-frame sampler would read every chart on every frame of these passes too: off
  await run('(()=>{if(window.__flip)window.__flip.on=false;return true})()')
  const youngSkipped = []
  const MIN_GESTURE_BARS = 150
  const YOUNG_SKIP_MAX = 5
  const flush = () => { writeFileSync(out.acts.file, JSON.stringify(acts)); out.acts.n = acts.length; if (youngSkipped.length) out.acts.young = youngSkipped.slice(); save() }
  const mouse = (type, x, y, extra = {}) => c.send('Input.dispatchMouseEvent', { type, x, y, ...extra })
  const clickAt = async (x, y) => { await mouse('mouseMoved', x, y); await mouse('mousePressed', x, y, { button: 'left', buttons: 1, clickCount: 1 }); await mouse('mouseReleased', x, y, { button: 'left', buttons: 0, clickCount: 1 }) }
  const key = async (k, code, vk, mods = 0, text) => { await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: mods, ...(text ? { text, unmodifiedText: text } : {}) }); await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: mods }) }
  // the center of the first visible, non-inert element matching `sel` (inside `within`, a widget id, when given) whose
  // text (trimmed) passes `textRe`
  const elAt = (sel, within, textRe, scroll = false) => run(`(()=>{const root=${within ? `[...document.querySelectorAll('[data-widget-id=${JSON.stringify(JSON.stringify(within)).slice(1, -1)}]')].find(w=>!__inHidden(w))` : 'document'};if(!root)return null;const re=${textRe ? `new RegExp(${JSON.stringify(textRe)})` : 'null'};const el=[...root.querySelectorAll(${JSON.stringify(sel)})].find(e=>!__inHidden(e)&&e.getBoundingClientRect().width>0&&(!re||re.test((e.textContent||'').trim())||re.test(e.getAttribute('title')||'')||re.test(e.getAttribute('aria-label')||'')));if(!el)return null;if(${scroll ? 'true' : 'false'})el.scrollIntoView({block:'center'});const r=el.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,text:(el.textContent||'').trim().slice(0,40),disabled:!!el.disabled}})()`)
  const plot = async (id = 'flip-chart') => run(`(()=>{const A=window.__act;const o=A.read(${JSON.stringify(id)});return o&&o.r?{x:o.r[0],y:o.r[1],w:o.r[2],h:o.r[3],lr:o.lr,ni:o.ni,nb:o.nb,hs:o.hs}:null})()`)
  const symNow = async () => run(`(()=>{const o=window.__act.read('flip-chart');return o&&o.hs})()`)
  const focusChart = () => run(`(()=>{const W=window.__act.front('flip-chart');const all=W?[...W.querySelectorAll('[tabindex="0"]')].filter((e)=>!__inHidden(e)):[];const el=all.find(e=>e.querySelector('canvas'))||all[0]||W;if(el&&el.focus){el.focus({preventScroll:true});return document.activeElement===el}return false})()`)
  const nextRow = async () => { await focusChart(); await key('ArrowDown', 'ArrowDown', 40); await sleep(3500) }
  let deep = null
  const readDeep = async () => {
    const sym = await symNow()
    try { const dr = await run(ctx.deepEarliestJs(sym, tf)); if (dr && dr.daily) dr.list.push(ctx.dailySource(dr.daily)); const e = ctx.deepEarliest(dr && dr.list); const t = e && e.t != null ? (typeof e.t === 'number' ? e.t : Date.parse(String(e.t).length === 10 ? e.t + 'T00:00:00Z' : e.t) / 1000) : null; deep = { sym, tf, earliest: Number.isFinite(t) ? t : null, source: e } } catch (e) { deep = { sym, tf, earliest: null, error: String(e).slice(0, 80) } }
    return deep
  }
  // one action: mark, the input, the dwell, then everything the page recorded for it
  let ai = 0
  const act = async (sub, doInput, dwell, extra = {}) => {
    const i = ai++
    const prof = PROF.has(i)
    if (prof) { await c.send('Profiler.enable'); await c.send('Profiler.setSamplingInterval', { interval: 100 }); await c.send('Profiler.start') }
    const traced = TRACE.has(i)
    const traceAlign = traced ? await traceStart() : null
    const from = await run('window.__act.mark()')
    const info = await doInput()
    if (prof) { await sleep(1500); const { profile } = await c.send('Profiler.stop'); writeFileSync(OUT.replace(/\.json$/, '') + `.act${i}.cpuprofile`, JSON.stringify(profile)); await sleep(Math.max(0, dwell - 1500)) } else await sleep(dwell)
    if (traced) await traceStop(i)
    const got = await run(`window.__act.take(${from})`)
    // --act-shot=1 (debugging a driver): what the page shows at the end of each action's dwell
    if (arg('act-shot', '') === '1') { try { const { data } = await c.send('Page.captureScreenshot', { format: 'png' }); writeFileSync(OUT.replace(/\.json$/, '') + `.act${i}.png`, Buffer.from(data, 'base64')) } catch { /* none */ } }
    const rec = { i, kind, sub, from, ...(info && typeof info === 'object' ? { info } : {}), ...extra, ...got, ...(prof ? { profiled: true } : {}), ...(traced ? { traced: true, traceAlign } : {}), deep: deep && deep.earliest != null ? deep.earliest : null }
    acts.push(rec)
    flush()
    return rec
  }
  const perSym = (n) => Math.max(1, Math.ceil(n / SYMS))
  try { await drive() } catch (e) {
    // a driver that could not find its control: what the page showed, for the record (a screenshot and the controls'
    // labels; never a value from the page's data)
    try { const { data } = await c.send('Page.captureScreenshot', { format: 'png' }); writeFileSync(OUT.replace(/\.json$/, '') + '.fail.png', Buffer.from(data, 'base64')) } catch { /* none */ }
    try { out.acts.failPage = await run(`(()=>({path:location.pathname,dialogs:[...document.querySelectorAll('[role=dialog]')].map(d=>(d.getAttribute('aria-label')||'').slice(0,40)),guides:[...new Set([...document.querySelectorAll('[data-guide]')].filter(e=>e.getBoundingClientRect().width>0).map(e=>e.getAttribute('data-guide')))].slice(0,80),tickers:document.querySelectorAll('[data-testid^="ticker-"]').length,rgl:document.querySelectorAll('.react-resizable-handle').length}))()`) } catch { /* none */ }
    flush()
    throw e
  }
  async function drive() {

  if (kind === 'pan' || kind === 'wheel' || kind === 'hover' || kind === 'range') {
    await run(`window.__act.start(${JSON.stringify({ ids })})`)
    if (kind === 'hover') await run(call(extraHover, 'flip-chart'))
    const n = N || (kind === 'pan' ? 8 : kind === 'wheel' ? 6 : kind === 'hover' ? 20 : 6)
    for (let s = 0; s < SYMS; s++) {
      if (s > 0) await nextRow()
      // ⛔ (2026-11-29, ACT re-measures 46290884513: pan-D #7 NO_MOVE on SWRD, a 2-bar history; hover #12 never complete on
      // SKHY, the pointer left of its first bar) A YOUNG LISTING IS NO SUBJECT FOR A VIEW GESTURE: a drag into the past
      // has nothing to move and a hover over the empty left has no bar to read, on any build. Pan and hover take the
      // next row (at most YOUNG_SKIP_MAX) until the chart holds MIN_GESTURE_BARS and its view starts at a bar; each
      // skipped symbol is recorded (acts `young`), never graded.
      if (kind === 'pan' || kind === 'hover') {
        for (let tries = 0; tries < YOUNG_SKIP_MAX; tries++) {
          const q = await plot()
          if (q && q.ni != null && q.ni + 1 >= MIN_GESTURE_BARS && q.lr && q.lr[0] >= 0) break
          youngSkipped.push({ sym: q && q.hs, ni: q && q.ni, lr: q && q.lr })
          await nextRow()
        }
      }
      await readDeep()
      await sleep(400)
      if (kind === 'pan') {
        for (let k = 0; k < perSym(n); k++) {
          const p = await plot()
          if (!p) throw new Error('no plot to drag')
          const y = p.y + p.h * 0.5, x0 = p.x + p.w * 0.25, dx = p.w * 0.6
          await act('drag', async () => {
            await mouse('mouseMoved', x0, y)
            await mouse('mousePressed', x0, y, { button: 'left', buttons: 1, clickCount: 1 })
            for (let q = 1; q <= 6; q++) { await mouse('mouseMoved', x0 + (dx * q) / 6, y, { button: 'left', buttons: 1 }); await sleep(16) }
            await mouse('mouseReleased', x0 + dx, y, { button: 'left', buttons: 0, clickCount: 1 })
            return { x0, dx, sym: p.hs }
          }, DW || 1500)
        }
      } else if (kind === 'wheel') {
        const steps = [...Array(perSym(n)).fill(-240), ...Array(perSym(n) * 2).fill(240)]
        for (const dy of steps) {
          const p = await plot()
          const x = p.x + p.w * 0.6, y = p.y + p.h * 0.5
          await mouse('mouseMoved', x, y)
          await sleep(60)
          await act(dy < 0 ? 'in' : 'out', async () => { await mouse('mouseWheel', x, y, { deltaX: 0, deltaY: dy }); return { dy, sym: p.hs, w: p.lr ? p.lr[1] - p.lr[0] : null } }, DW || 700)
        }
      } else if (kind === 'hover') {
        const p = await plot()
        // the bars under the pointer, read once (a series copy, untimed): the legend's truth
        const bars = await run(`(()=>{const h=window.__uctChartDebug['flip-chart'];const t=h.renderedTail(4000)||[];const ni=h.newestIndex();return {ni,first:ni-t.length+1,bars:t.map(b=>[window.__act.tnum(b.time),b.open,b.high,b.low,b.close])}})()`)
        const m = perSym(n)
        await mouse('mouseMoved', p.x + p.w * 0.1, p.y + p.h * 0.45)
        await sleep(300)
        for (let k = 0; k < m; k++) {
          const x = p.x + p.w * (0.12 + (0.8 * k) / Math.max(1, m - 1)), y = p.y + p.h * (0.4 + 0.1 * (k % 3))
          await act('move', async () => { await mouse('mouseMoved', x, y); return { x, y, plot: [p.x, p.y, p.w, p.h], sym: p.hs } }, DW || 250, { bars: k === 0 ? bars : undefined })
        }
        await mouse('mouseMoved', p.x + p.w + 200, p.y - 40)   // off the chart
        await sleep(400)
      } else if (kind === 'range') {
        for (const label of ['3M', '6M', 'YTD', '1Y', '5Y', 'Origin', '1Y']) {
          const b = await elAt('[data-guide="chart.range"] button', 'flip-chart', `^${label}$`)
          if (!b) throw new Error(`no range button ${label}`)
          await act(label, async () => { await clickAt(b.x, b.y); return { label } }, DW || 2500)
        }
      }
    }
  } else if (kind === 'ind') {
    await run(`window.__act.start(${JSON.stringify({ ids })})`)
    const defs = String(arg('ind-defs', 'rsi,macd,bb')).split(',').filter(Boolean)
    for (let s = 0; s < SYMS; s++) {
      if (s > 0) await nextRow()
      for (const def of defs) {
        for (const what of ['add', 'remove']) {
          const pre = await run(`(()=>{const h=window.__uctChartDebug['flip-chart'];return [...new Set((h.engineSeries()||[]).map(s=>s.instanceId))]})()`)
          await run(call(extraInd, 'flip-chart', pre))
          await focusChart()
          await key('A', 'KeyA', 65, 1 | 8)   // Alt+Shift+A: the chart's "add indicator"
          let row = null
          for (let k = 0; k < 20 && !row; k++) { await sleep(150); row = await elAt(`li[data-def-id="${def}"]`, null, null, true) }
          await sleep(250)   // the list scrolled to the row (untimed): read its place again
          row = (await elAt(`li[data-def-id="${def}"]`, null, null)) || row
          if (!row) throw new Error(`the Indicators library did not open with a ${def} row`)
          const rec = await act(`${what} ${def}`, async () => { await clickAt(row.x, row.y); return { def, pre, row: row.text } }, DW || 3000)
          rec.rowAfter = await run(`(()=>{const li=[...document.querySelectorAll('li[data-def-id=${JSON.stringify(def)}]')].find(e=>e.getBoundingClientRect().width>0);return li?{cls:String(li.className).slice(0,80),pressed:li.getAttribute('aria-pressed')||li.getAttribute('aria-checked')||li.getAttribute('aria-selected'),text:li.textContent.trim().slice(0,60),dialogs:document.querySelectorAll('[role=dialog]').length}:null})()`)
          flush()
          await key('Escape', 'Escape', 27)
          await sleep(600)
        }
      }
    }
  } else if (kind === 'ext') {
    await run(`window.__act.start(${JSON.stringify({ ids })})`)
    let extNth = 0
    for (let s = 0; s < SYMS; s++) {
      if (s > 0) await nextRow()
      extNth = 0
      // start from the session the chart is NOT in (a click on the active button changes nothing)
      const extOn = await run(`(()=>{const W=window.__act.front('flip-chart');const b=W&&[...W.querySelectorAll('[data-guide="chart.session"] button')].find(x=>/Active/.test(String(x.className)));return !!(b&&/EXT|Extended/i.test(b.textContent))})()`)
      for (const which of extOn ? ['rth', 'ext', 'rth', 'ext'] : ['ext', 'rth', 'ext', 'rth']) {
        const b = await elAt('[data-guide="chart.session"] button', 'flip-chart', which === 'ext' ? 'pre-market|^EXT$|Extended' : 'Regular session|^RTH$|Regular Hours')
        if (!b) throw new Error(`no ${which} session button on the chart`)
        // (2026-11-29, E1 #3295) HOW the member presses: `hover` (default) moves the pointer onto the control along a short
        // path ~150-300 ms before the click, as a hand does (E1 prepares the session layer on that hover); `key` focuses
        // the control and presses Enter with the pointer off the chart (no hover at all). `nth` counts the toggles on this
        // symbol (0 = the first, the one E1 may not have prepared yet)
        const press = String(arg('ext-press', 'hover'))
        const nth = extNth++
        if (press === 'key') {
          await mouse('mouseMoved', 5, 5)
          // the very control the hover path would click (elAt found it by its text), focused by its position
          const focused = await run(`(()=>{const el=document.elementFromPoint(${b.x},${b.y});const btn=el&&el.closest('button');if(btn){btn.focus();return document.activeElement===btn}return false})()`)
          if (!focused) throw new Error(`could not focus the ${which} session control`)
        } else {
          const p0 = await plot()
          const sx = p0 ? p0.x + p0.w * 0.5 : b.x - 200, sy = p0 ? p0.y + p0.h * 0.5 : b.y + 120
          for (let q = 1; q <= 6; q++) { await mouse('mouseMoved', sx + ((b.x - sx) * q) / 6, sy + ((b.y - sy) * q) / 6); await sleep(16) }
          await sleep(150)
        }
        const rec = await act(which, async () => {
          if (press === 'key') await key('Enter', 'Enter', 13, 0, String.fromCharCode(13))
          else await clickAt(b.x, b.y)
          return { which, press, nth }
        }, DW || 3000)
        // the session the chart ends on: its bars' times (one copy, after the dwell)
        rec.endTimes = await run(`(()=>{const h=window.__uctChartDebug['flip-chart'];const t=h.renderedTail(600)||[];return t.map(b=>window.__act.tnum(b.time))})()`)
        flush()
      }
    }
  } else if (kind === 'search') {
    await run(`window.__act.start(${JSON.stringify({ ids })})`)
    await run(call(extraSearch))
    const syms = (ctx.typed && ctx.typed.length ? ctx.typed : ['AAPL'])
    let seed = 11
    const gap = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return 150 + Math.floor((seed / 4294967296) * 101) }
    for (const sym of syms) {
      if (!(await focusChart())) throw new Error('could not focus the chart to type')
      for (let k = 0; k < sym.length; k++) {
        const ch = sym[k]
        await act(`char ${k + 1}`, async () => { await key(ch, /[A-Z]/.test(ch) ? `Key${ch}` : '', ch.charCodeAt(0), 0, ch); return { prefix: sym.slice(0, k + 1), sym } }, k === sym.length - 1 ? 1200 : gap())
      }
      await key('Escape', 'Escape', 27)
      await sleep(800)
    }
  } else if (kind === 'wlswitch') {
    // a second list of this pass's own (planned) tickers, deleted at the end
    const symsB = (ctx.typed && ctx.typed.length ? ctx.typed : []).slice(0, 12)
    if (symsB.length < 2) throw new Error('--pattern=wlswitch needs --typed= tickers for its second list')
    const nameB = `rigB-${Date.now().toString(36)}`
    let made = await run(`fetch('/api/watchlists',{method:'POST',credentials:'include',headers:{'Content-Type':'application/json','X-UCT-Rig':'1'},body:JSON.stringify({name:${JSON.stringify(nameB)}})}).then(r=>r.json())`)
    made = made && (made.watchlist || made)
    if (!made || made.id == null) throw new Error('could not make the second watchlist')
    ctx.addCleanup(async () => run(`fetch('/api/watchlists/${made.id}',{method:'DELETE',credentials:'include',headers:{'X-UCT-Rig':'1'}}).then(r=>r.status).catch(()=>null)`))
    const st = await run(`fetch('/api/watchlists/${made.id}/items/bulk',{method:'POST',credentials:'include',headers:{'Content-Type':'application/json','X-UCT-Rig':'1'},body:JSON.stringify({symbols:${JSON.stringify(symsB)}})}).then(r=>r.status)`)
    if (st !== 200) throw new Error('could not fill the second watchlist: ' + st)
    out.acts.lists = { A: { name: ctx.listName, syms: ctx.listSyms }, B: { name: nameB, syms: symsB } }
    // the page read its lists when it loaded: a list made after that opens with 0 stocks (measured 2026-11-28, 3 s and
    // more), so the page is reloaded (untimed) to hold list B as a member's page holds the lists they already have
    await c.send('Page.reload', {})
    for (let k = 0; k < 120; k++) { await sleep(500); if (await run(`!!(window.__uctChartDebug&&window.__uctChartDebug['flip-chart']&&window.__uctChartDebug['flip-chart'].newestBar())&&(document.querySelector('[data-board-current]')||document).querySelectorAll('[data-watch-sym]').length>0`).catch(() => false)) break }
    await sleep(4000)
    await run(`(${actLib.toString()})(${ARMED}, ${kind === 'hover'})`)
    await run('(()=>{if(window.__flip)window.__flip.on=false;return true})()')
    await run(`window.__act.start(${JSON.stringify({ ids })})`)
    await run(call(extraRows))
    for (const to of ['B', 'A', 'B', 'A']) {
      const L = out.acts.lists[to]
      // open the widget's list library (untimed): the rail toggle in its header (the /charts frame), else the older
      // "Lists" picker; then the My Lists tab, then the list's row
      const inLib = await elAt('[data-guide="watchlist.library"]', null, null)
      let lib = !!inLib
      if (!lib) {
        const tog = await elAt('[data-guide="watchlist.libraryToggle"]', 'flip-wl', null)
        const opener = tog || (await elAt('[data-guide="watchlist.lists"]', 'flip-wl', null))
        if (!opener) throw new Error('no list library or picker opener on the watchlist widget')
        await clickAt(opener.x, opener.y)
        lib = !!tog
        await sleep(300)
      }
      const scope = lib ? '[data-guide="watchlist.library"]' : '[data-guide="watchlist.picker"]'
      const mine = await elAt(`${scope} [role="tab"]`, null, '^My')
      if (mine) { await clickAt(mine.x, mine.y); await sleep(250) }
      let row = null
      for (let k = 0; k < 20 && !row; k++) { await sleep(150); row = await elAt(`${scope} button:not([aria-label])`, null, L.name.replace(/[^\w-]/g, ''), true) }
      if (!row) throw new Error(`list ${L.name} not offered by the ${lib ? 'library' : 'picker'}`)
      await sleep(200)
      row = (await elAt(`${scope} button:not([aria-label])`, null, L.name.replace(/[^\w-]/g, ''))) || row
      await act(`to ${to}`, async () => { await clickAt(row.x, row.y); return { to, name: L.name, syms: L.syms } }, DW || 3000)
    }
  } else if (kind === 'layout') {
    await run(`window.__act.start(${JSON.stringify({ allIds: true })})`)
    const openMenu = async () => {
      const b = await elAt('[data-guide="workspace.layoutsMenuBtn"]', null, null)
      if (!b) throw new Error('no layouts menu button')
      await clickAt(b.x, b.y); await sleep(300)
      const m = await elAt('[data-guide="workspace.multiChart"]', null, null)
      if (!m) throw new Error('no Multi Chart entry in the layouts menu')
      await clickAt(m.x, m.y); await sleep(300)
    }
    for (const [preset, cells] of [['1x2', 2], ['2x2', 4], ['1x2', 2], ['exit', null], ['2x2', 4], ['exit', null]]) {
      await openMenu()
      const sel = preset === 'exit' ? '[data-guide="workspace.exitGrid"]' : `[data-guide="multiChart.preset.${preset}"]`
      const b = await elAt(sel, null, null)
      if (!b) throw new Error(`no ${sel}`)
      await act(preset, async () => { await clickAt(b.x, b.y); return { preset, cells } }, DW || 4000)
      await key('Escape', 'Escape', 27)
      await sleep(400)
    }
  } else if (kind === 'resize') {
    await run(`window.__act.start(${JSON.stringify({ ids, fit: arg('act-fit', '') === '1' })})`)
    // the edge between the chart and its neighbour: the merged seam, else the chart's own right-edge handle (the board's
    // custom handles, `widget.resize.e`: the neighbour shrinks live), else its corner
    const findEdge = async () => { let e = await elAt('[data-guide="workspace.seam"][aria-orientation="vertical"]', null, null)
    if (!e) e = await run(`(()=>{const W=window.__act.front('flip-chart');const it=W&&W.closest('.react-grid-item');const el=it&&[it.querySelector('[data-guide="widget.resize.e"]'),it.querySelector('[data-guide="widget.resize.se"]'),it.querySelector('.react-resizable-handle-se')].find(e=>e&&e.getBoundingClientRect().width>0);if(!el)return null;const r=el.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,cls:String(el.className).slice(0,60)}})()`)
    return e }
    let h = await findEdge()
    if (!h) throw new Error('no resize edge for the chart')
    out.acts.handle = h
    for (const dir of [-1, 1]) {
      await mouse('mouseMoved', h.x, h.y)
      await mouse('mousePressed', h.x, h.y, { button: 'left', buttons: 1, clickCount: 1 })
      let x = h.x
      for (let k = 0; k < (N || 5); k++) {
        x += dir * 45
        await act(dir < 0 ? 'narrower' : 'wider', async () => { await mouse('mouseMoved', x, h.y, { button: 'left', buttons: 1 }); return { x } }, DW || 400)
      }
      await act('release', async () => { await mouse('mouseReleased', x, h.y, { button: 'left', buttons: 0, clickCount: 1 }); return { x } }, 1500)
      // the edge lands where the grid put it (it snaps to a column): read it again for the other direction
      const again = await findEdge()
      h = again ? { ...again } : { ...h, x }
    }
  } else if (kind === 'bg') {
    await run(`window.__act.start(${JSON.stringify({ ids })})`)
    const { targetInfos } = await c.send('Target.getTargets')
    const me = targetInfos.find((t) => t.type === 'page' && /\/charts/.test(t.url))
    if (!me) throw new Error('the chart page target was not found')
    for (const ms of String(arg('bg-ms', '30000,180000')).split(',').map(Number).filter((x) => x > 0)) {
      // a real background tab first (another tab in front); headless Chrome may keep the page 'visible' then, and the
      // page is EMULATED hidden instead: document.visibilityState / hidden answer 'hidden' and visibilitychange fires
      // (the app's own visibility code runs as for a real hide), and the page is FROZEN (timers and frames stop, as
      // Chrome does to a background tab). The record says which (`how`); a page neither could hide is INVALID.
      // (2026-11-28, measured) headless Chrome hides the page a few seconds after another tab comes to the front and
      // never shows it again (no frames after the return): the cloud rig therefore EMULATES the hide by default;
      // --bg-tab=1 (a headful run) uses a real tab in front
      const realTab = arg('bg-tab', '0') === '1'
      const targetId = realTab ? (await c.send('Target.createTarget', { url: 'about:blank', background: false })).targetId : null
      if (realTab) await c.send('Target.activateTarget', { targetId })
      let hidden = false
      for (let k = 0; realTab && k < 40 && !hidden; k++) { await sleep(250); hidden = await run('document.visibilityState === "hidden"') }
      let how = hidden ? 'tab' : null
      // the state before the hide, read while the page still runs (a FROZEN page answers no evaluation: run 46215464324)
      const before = await run(`(()=>{const o={};for(const id of ${JSON.stringify(ids)}){o[id]=window.__act.read(id)}return o})()`).catch(() => null)
      if (!hidden) {
        await run(`(()=>{for(const [k,v] of [['visibilityState','hidden'],['hidden',true]])Object.defineProperty(document,k,{configurable:true,get:()=>v});document.dispatchEvent(new Event('visibilitychange'));return document.visibilityState})()`)
        await c.send('Page.setWebLifecycleState', { state: 'frozen' }).then(() => { how = 'emulated+frozen' }).catch(() => { how = 'emulated' })
      }
      await sleep(ms)
      // thawed first (the action's own mark is an evaluation, which a frozen page never answers), still hidden: the key
      // is the return to visible below
      // (measured: a page thawed from frozen stays HIDDEN in headless until it is brought to the front)
      if (how === 'emulated+frozen') { await c.send('Page.setWebLifecycleState', { state: 'active' }); await sleep(50) }
      const rec = await act(`back after ${Math.round(ms / 1000)} s`, async () => {
        // the other tab closes, this one comes to the front, and (emulated) the page's own visibility is handed back: the
        // browser fires visibilitychange when the page is shown; if it already is, the event is fired here
        if (targetId) { await c.send('Target.closeTarget', { targetId }).catch(() => {}); await c.send('Target.activateTarget', { targetId: me.targetId }); await c.send('Page.bringToFront').catch(() => {}) }
        let shown = null
        if (!targetId) await c.send('Page.bringToFront').catch(() => {})
        if (how && how.startsWith('emulated')) shown = await run(`(async()=>{delete document.visibilityState;delete document.hidden;for(let k=0;k<40&&document.visibilityState!=='visible';k++)await new Promise(r=>setTimeout(r,50));if(document.visibilityState==='visible'&&!window.__act.ev.some(e=>e.ty==='visibilitychange'&&e.vis==='visible'))document.dispatchEvent(new Event('visibilitychange'));return document.visibilityState})()`)
        return { ms, how: how || 'not-hidden', before, shown }
      }, DW || 4000)
      // the server's newest bar per chart now (an independent read): the freshness truth
      rec.server = await run(`(async()=>{const o={};for(const id of ${JSON.stringify(ids)}){const h=window.__uctChartDebug[id];const W=window.__act.front(id);const hl=W&&W.querySelector('[data-testid="sym-label"]');const sym=hl?hl.textContent.trim().split(/\\s+/)[0]:null;const tf=${JSON.stringify({ 'flip-chart': tf, 'flip-chart-2': ctx.tf2 || null })}[id];if(!sym||!tf)continue;const sb=W&&[...W.querySelectorAll('[data-guide="chart.session"] button')].find(b=>/Active/.test(String(b.className)));const ext=!!(sb&&/EXT|Extended|PM|PRE|Post|Pre/i.test(sb.textContent));const sess=(tf==='D'||tf==='W'||tf==='M')?'':(ext?'':'&session=rth');try{const r=await fetch('/api/bars/'+encodeURIComponent(sym)+'?tf='+tf+'&bars='+(sess?'200':'3')+sess,{credentials:'include',cache:'no-store'});const j=await r.json();const a=Array.isArray(j)?j:(j&&(j.bars||j.data||j.candles))||[];const etMin=(t)=>{const p=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',hour12:false,hour:'2-digit',minute:'2-digit'}).formatToParts(new Date(t*1000));const g=(k)=>Number((p.find(q=>q.type===k)||{}).value);return (g('hour')%24)*60+g('minute')};const rows=a.filter(b=>{if(!sess)return true;const t=window.__act.tnum(b.t!=null?b.t:b.time);const m=etMin(t);return m>=570&&m<960});const x=rows[rows.length-1];const nt=x?window.__act.tnum(x.t!=null?x.t:x.time):null;const off=(t)=>{const p=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',timeZoneName:'shortOffset'}).formatToParts(new Date(t*1000)).find(q=>q.type==='timeZoneName');const m=p&&/GMT([+-]\\d+)/.exec(p.value);return m?Number(m[1])*3600:0};o[id]={sym,tf,session:sess?'rth':'all',newest:nt,newestEt:nt!=null&&!(tf==='D'||tf==='W'||tf==='M')?nt+off(nt):null,close:x?(x.c!=null?x.c:x.close):null}}catch(e){o[id]={sym,tf,error:String(e).slice(0,60)}}}return o})()`)
      flush()
    }
  } else if (kind === 'open') {
    // the first document (cold: this profile's first /charts) was probed from its start; then reloads (warm)
    const take = async (label) => {
      for (let k = 0; k < 120; k++) { if (await run('!!(window.__openProbe && window.__openProbe.done)').catch(() => false)) break; await sleep(500) }
      const o = await run(`(()=>{const O=window.__openProbe;const nav=performance.getEntriesByType('navigation')[0];return O?{frames:O.frames,done:O.done,nav:nav?{type:nav.type,domContentLoaded:Math.round(nav.domContentLoadedEventEnd),load:Math.round(nav.loadEventEnd),transfer:nav.transferSize}:null}:null})()`)
      const alloc = globalThis.__allocStop ? await globalThis.__allocStop() : null
      acts.push({ i: ai++, kind, sub: label, from: 0, expect: ctx.chartCount, ...(alloc ? { alloc, allocOnly: true } : {}), ...(o || { frames: [] }) })
      flush()
    }
    await take('cold')
    for (let r = 0; r < Number(arg('open-reloads', '2')); r++) {
      if (globalThis.__allocStart) await globalThis.__allocStart()
      await c.send('Page.reload', {})
      await sleep(1500)
      await take(`warm ${r + 1}`)
    }
  } else if (kind === 'reopen') {
    // ⭐ (2026-11-29) THE REPEAT VISIT: the first document (this profile's cold /charts), then --reopen-n NEW documents of
    // /charts in the SAME profile (about:blank in between: no bfcache, no reload; the HTTP cache, localStorage, IndexedDB and
    // the device store are kept): what a member returning on the same device opens. Each document is probed from its start
    // (open probe frames, layout shifts with the chart pane flagged) with the page's own marks (first chart paint, and the
    // repeat-open marks when the product makes them) and its board-snapshot diagnostics (window.__uctBoardSnapshot).
    // ⛔ --reopen-wrong-member=1 (needs BENCH_EMAIL_2): LAST, the same profile is signed out and signed in as ANOTHER bench
    // member, and /charts opened: the record must say the first member's board was never rendered (graded WRONG_MEMBER
    // otherwise); then the first member signs back in, so the run's own end checks read the first member's account.
    // --reopen-watch=<ms> (2026-11-29, zero shifts): each document is watched at least this long after its first chart paint
    // (the live tail's updates, the countdown, the late fields), and the record says how long it was watched (`watched`)
    const WATCH = Number(arg('reopen-watch', '0'))
    const take = async (label, extra = {}) => {
      for (let k = 0; k < 120; k++) { if (await run('!!(window.__openProbe && window.__openProbe.done)').catch(() => false)) break; await sleep(500) }
      if (WATCH > 0) {
        for (let k = 0; k < 240; k++) {
          const st = await run(`(()=>{const m=performance.getEntriesByName('uct:first-chart-paint')[0];return {now:performance.now(),fp:m?m.startTime:null}})()`).catch(() => null)
          if (!st || st.now >= (st.fp == null ? 0 : st.fp) + WATCH) break
          await sleep(500)
        }
      }
      const watched = await run(`(()=>{const m=performance.getEntriesByName('uct:first-chart-paint')[0];return m?Math.round(performance.now()-m.startTime):null})()`).catch(() => null)
      extra = { ...extra, watched, ...(WATCH > 0 ? { watchMs: WATCH } : {}) }
      const o = await run(`(()=>{const O=window.__openProbe;const r=(x)=>x==null?null:Math.round(x*10)/10;const res=performance.getEntriesByType('resource').filter(e=>e.startTime<6000).map(e=>({u:e.name.replace(location.origin,'').slice(0,120),it:e.initiatorType,s:r(e.startTime),rsE:r(e.responseEnd),tx:e.transferSize,dec:e.decodedBodySize}));const nav0=performance.getEntriesByType('navigation')[0];const navT=nav0?{rsE:r(nav0.responseEnd),di:r(nav0.domInteractive),dcl:r(nav0.domContentLoadedEventStart),dclEnd:r(nav0.domContentLoadedEventEnd)}:null;const nav=performance.getEntriesByType('navigation')[0];const marks=performance.getEntriesByType('mark').filter(m=>/^uct:/.test(m.name)).map(m=>({n:m.name,t:Math.round(m.startTime)}));let snap=null;try{snap=window.__uctBoardSnapshot?JSON.parse(JSON.stringify(window.__uctBoardSnapshot)):null}catch(e){snap='unreadable'}return O?{frames:O.frames,done:O.done,shifts:O.shifts||[],ladder:Array.isArray(window.__uctLadderTrace)&&window.__uctLadderTraceArmed?window.__uctLadderTrace.slice(-400):(Array.isArray(window.__uctLadderTrace)?null:undefined),ladderArmed:Array.isArray(window.__uctLadderTrace)?!!window.__uctLadderTraceArmed:undefined,ladderTotal:window.__uctLadderTraceTotal,groupSyms:Array.isArray(window.__uctGroupSymLog)?window.__uctGroupSymLog.slice(-200):undefined,rigActs:Array.isArray(window.__rigActs)?window.__rigActs.slice():[],marks,snapshot:snap,res,navT,nav:nav?{type:nav.type,domContentLoaded:Math.round(nav.domContentLoadedEventEnd),load:Math.round(nav.loadEventEnd),transfer:nav.transferSize}:null}:null})()`)
      acts.push({ i: ai++, kind, sub: label, from: 0, expect: ctx.chartCount, ...extra, ...(o || { frames: [] }) })
      flush()
    }
    // --reopen-settle=gc (2026-11-29, the 812 ms CommitNavigation of a repeat document): on about:blank, wait and force a
    // full GC before the next /charts, so the previous /charts document's teardown is paid THERE: a commit that is then
    // fast was the old document's teardown (a new tab's renderer would not pay it), one that stays slow is the new one's
    const SETTLE = arg('reopen-settle', '')
    const openCharts = async () => {
      // (review of #3331, F1) every rig-driven step is stamped in the document it acts on (the grade cuts there)
      try { await run('(window.__rigActs=window.__rigActs||[]).push(performance.now())') } catch { /* the page may be gone */ }
      await c.send('Page.navigate', { url: 'about:blank' })
      await sleep(800)
      if (SETTLE === 'gc') { await sleep(5000); try { await c.send('HeapProfiler.collectGarbage') } catch { /* none */ } await sleep(1000) }
      await c.send('Page.navigate', { url: `${ctx.base}/charts` })
      await sleep(1500)
    }
    await take('cold')
    const n = Number(arg('reopen-n', '3'))
    // --reopen-trace=1: a Chromium trace of the FIRST repeat document's boot (tasks, network, V8 samples, marks), beside the
    // record as <out>.actreopen1.trace.json: what a repeat open does before DOMContentLoaded
    const BOOT_CATS = ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'toplevel', 'v8.execute', 'blink.user_timing',
      'loading', 'disabled-by-default-v8.cpu_profiler', 'scheduler', 'v8', 'v8.gc', 'disabled-by-default-v8.gc', 'navigation', 'blink.lifecycle']
    for (let r = 0; r < n; r++) {
      await sleep(Number(arg('reopen-gap-ms', '4000')))   // the copies the first document wrote (debounced, at idle) are in
      // --reopen-trace=all (2026-11-30, E1's repeat-open gap): EVERY repeat document traced, <out>.actreopen<r>.trace.json
      const traced = arg('reopen-trace', '') === 'all' || (r === 0 && arg('reopen-trace', '') === '1')
      if (traced) await traceStart(BOOT_CATS)
      await openCharts()
      await take(`repeat ${r + 1}`)
      if (traced) await traceStop(`reopen${r + 1}`)
    }
    const altEmail = process.env.BENCH_EMAIL_2
    const altPass = process.env.BENCH_PASSWORD_2
    if (arg('reopen-wrong-member', '') === '1') {
      if (!altEmail || !altPass || altEmail === process.env.BENCH_EMAIL) {
        acts.push({ i: ai++, kind, sub: 'wrong member', from: 0, expect: ctx.chartCount, frames: [], skipped: 'no second bench member (BENCH_EMAIL_2)' })
        flush()
      } else {
        const login = async (email, password) => run(`fetch('/api/auth/login',{method:'POST',credentials:'include',headers:{'Content-Type':'application/json','X-UCT-Rig':'1'},body:${JSON.stringify(JSON.stringify({ email, password }))}}).then(r=>r.status)`)
        const firstUser = await run(`fetch('/api/auth/me',{credentials:'include'}).then(r=>r.json()).then(j=>j&&j.user?String(j.user.id):null).catch(()=>null)`)
        const signOut = async () => { return run(`fetch('/api/auth/logout',{method:'POST',credentials:'include',headers:{'X-UCT-Rig':'1'}}).then(r=>r.status)`) }
        await signOut()
        let back = null
        try {
          const st = await login(altEmail, altPass)
          if (st !== 200) throw new Error(`wrong-member step: the second bench member's sign-in answered ${st}`)
          const secondUser = await run(`fetch('/api/auth/me',{credentials:'include'}).then(r=>r.json()).then(j=>j&&j.user?String(j.user.id):null).catch(()=>null)`)
          await openCharts()
          await take('wrong member', { firstUser, secondUser })
        } finally {
          // however the step ended: the second member's session goes, and the first member is back before the run's
          // own teardown puts THEIR board back
          await signOut()
          back = await login(process.env.BENCH_EMAIL, process.env.BENCH_PASSWORD)
        }
        if (back !== 200) throw new Error(`wrong-member step: the first member's sign-in back answered ${back}`)
        await openCharts()
      }
    }
  } else if (kind === 'popup') {
    await run(`window.__act.start(${JSON.stringify({ allIds: true })})`)
    await run(call(extraModal))
    let links = await run(`[...document.querySelectorAll('[data-testid^="ticker-"]')].filter(e=>e.getBoundingClientRect().width>0&&!__inHidden(e)&&!e.closest('[data-widget-id^="flip-"]')).map(e=>e.getAttribute('data-testid').slice(7)).slice(0,40)`)
    // the ticker links (TickerPopup) live on the market pages, not on /charts: the first of these that shows some
    for (const path of String(arg('popup-pages', '/dashboard,/uct-20,/morning-wire,/screener')).split(',').filter(Boolean)) {
      if (links.length) break
      await c.send('Page.navigate', { url: ctx.base + path })
      await sleep(9000)
      await run(`(${actLib.toString()})(${ARMED}, ${kind === 'hover'})`)
      await run(`window.__act.start(${JSON.stringify({ allIds: true })})`)
      await run(call(extraModal))
      links = await run(`[...document.querySelectorAll('[data-testid^="ticker-"]')].filter(e=>e.getBoundingClientRect().width>0&&!__inHidden(e)).map(e=>e.getAttribute('data-testid').slice(7)).slice(0,40)`)
    }
    out.acts.page = await run('location.pathname')
    if (!links.length) throw new Error('no ticker links (TickerPopup) on the page')
    const picks = [...new Set(links)].slice(0, N || 4)
    for (const sym of picks) {
      const el = await elAt(`[data-testid="ticker-${sym}"]`, null, null)
      if (!el) continue
      const keys = await run('Object.keys(window.__uctChartDebug||{})')
      await act(`open ${sym}`, async () => { await clickAt(el.x, el.y); return { sym, keysBefore: keys } }, DW || 3500)
      await key('Escape', 'Escape', 27)
      await sleep(1200)
    }
  } else if (kind === 'live') {
    const ms = Number(arg('live-ms', '120000'))
    await run(`window.__act.start(${JSON.stringify({ ids })})`)
    const from = await run('window.__act.mark()')
    const t0 = Date.now()
    const checks = []
    // --live-synthetic=N: N synthetic trade ticks on the charted symbol, 400 ms apart, each a new price (0.1-0.5% off the
    // chart's close), sent as the prices stream's own 'tick' event ({sym, price, vol, ts}): measures the page's own
    // tick-to-screen when no market is open. Graded in their own rows ('synthetic'); this page only, nothing is sent.
    const SYN = Number(arg('live-synthetic', '0'))
    out.acts.synthetic = []
    for (let k = 0; k < SYN; k++) {
      out.acts.synthetic.push(await run(`(()=>{const o=window.__act.read('flip-chart');if(!o||!o.nb||!o.hs)return null;const p=Math.round(o.nb[1]*(1+(${k % 2 ? -1 : 1})*0.001*(1+${k % 5}))*100)/100;return {n:window.__rigEmit?window.__rigEmit('/api/stream/prices','tick',{sym:o.hs,price:p,vol:100,ts:${arg('live-synthetic-ts', 'bar') === 'now' ? 'Math.floor(Date.now()/1000)' : 'o.nb[0]+30'}}):-1,sym:o.hs,price:p}})()`))
      await sleep(400)
    }
    while (Date.now() - t0 < ms) {
      await sleep(5000)
      // the chart's developing close against the 1m API's forming bar, every 5 s
      checks.push(await run(`(async()=>{const o={t:Math.round(performance.now()),wall:Math.round(Date.now()/1000)};for(const id of ${JSON.stringify(ids)}){const r0=window.__act.read(id);if(!r0)continue;try{const r=await fetch('/api/bars/'+encodeURIComponent(r0.hs)+'?tf=1&bars=2&session=rth',{credentials:'include',cache:'no-store'});const j=await r.json();const a=Array.isArray(j)?j:(j&&(j.bars||j.data||j.candles))||[];const x=a[a.length-1];o[id]={sym:r0.hs,chart:r0.nb,api:x?[window.__act.tnum(x.t!=null?x.t:x.time),x.c!=null?x.c:x.close]:null}}catch(e){o[id]={error:String(e).slice(0,60)}}}return o})()`))
    }
    const got = await run(`window.__act.take(${from})`)
    const msgs = await run('(window.__liveHook&&window.__liveHook.msgs.splice(0))||null')
    acts.push({ i: ai++, kind, sub: `live ${Math.round(ms / 1000)} s`, from, ...got, msgs, checks, hooked: msgs != null })
    flush()
  } else throw new Error(`unknown act kind ${kind}`)
  }
  await run('window.__act && window.__act.stop()').catch(() => {})
  flush()
  console.log(`${kind}: ${acts.length} actions -> ${out.acts.file}`)
}
