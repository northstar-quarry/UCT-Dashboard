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
//   godate   a past date typed into the chart's date box, a wait, Enter (--date-list, --date-wait), then one arrow down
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

import { dateCoverOf, viewCovers } from './rig_dates.mjs'

export const ACT_KINDS = new Set(['godate', 'diag', 'score', 'smooth', 'pageswitch', 'scangrid', 'pan', 'wheel', 'hover', 'ind', 'ext', 'range', 'search', 'wlswitch', 'layout', 'resize', 'bg', 'open', 'reopen', 'popup', 'live'])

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
      if (A.armed && ty !== 'visibilitychange' && ty !== 'resume' && (ty !== 'pointermove' || e.buttons || A.armHover) && A.arm) A.arm()   // A.arm exists from A.start on: an input before it (the driver settling the page) threw "A.arm is not a function" into pageErrors, 300 a pass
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
        const cause = O.muts ? O.muts.filter((m) => m.t <= e.startTime + 1 && m.t >= e.startTime - 120).slice(-6).map((m) => ({ el: m.el, k: m.k, x: m.x })) : undefined
        // which elements moved (class or tag, and the rect change): what to fix at the source
        const who = (e.sources || []).slice(0, 4).map((src) => { const n = src.node; const el = n && (n.nodeType === 1 ? n : n.parentElement); const p = src.previousRect; const q = src.currentRect; return { el: el ? `${el.tagName.toLowerCase()}.${String(el.className && el.className.baseVal !== undefined ? el.className.baseVal : el.className || '').split(' ')[0].slice(0, 40)}` : null, d: p && q ? [Math.round(q.x - p.x), Math.round(q.y - p.y), Math.round(q.width - p.width), Math.round(q.height - p.height)] : null } })
        // (2026-11-29) a TEXT LEAF moved by its OWN text changing (a value replacing a blank in a right-aligned cell), and
        // nothing else in the entry: `ownText` (needs --shift-cause's ring of text changes, `O.lastText`). Graded apart.
        const ownOf = (src) => { const n = src.node; const el = n && (n.nodeType === 1 ? n : n.parentElement); if (!el || el.children.length || !O.lastText) return false; const at = O.lastText.get(el); return at != null && at >= e.startTime - 120 && at <= e.startTime + 1 }
        const ownText = !!(e.sources && e.sources.length && e.sources.every(ownOf))
        O.shifts.push({ t: Math.round(e.startTime), v: Math.round(e.value * 10000) / 10000, chart, area, areas, who, ownText, ...(cause ? { cause } : {}) })
      }
    }).observe({ type: 'layout-shift', buffered: true })
  } catch (e) { /* no layout-shift entries */ }
  // --shift-cause=1 (window.__shiftCause set before this probe): a ring of the DOM's text and child changes, by element
  // class, so a shift can name what changed width in front of it (a countdown, a price, a list arriving)
  if (window.__shiftCause) {
    O.muts = []
    O.lastText = new WeakMap()   // element -> when its own text last changed
    const nm = (el) => (el && el.tagName ? `${el.tagName.toLowerCase()}.${String(el.className && el.className.baseVal !== undefined ? el.className.baseVal : el.className || '').split(' ')[0].slice(0, 40)}` : null)
    const mask = (t) => String(t || '').slice(0, 16).replace(/[A-Za-z]/g, 'a').replace(/[0-9]/g, '9')
    const start = () => {
      try {
        new MutationObserver((list) => {
          const t = performance.now()
          for (const m of list) {
            const el = m.target.nodeType === 1 ? m.target : m.target.parentElement
            if (!el || el.tagName === 'CANVAS' || el.closest('canvas')) continue
            if (m.type === 'characterData' || (m.type === 'childList' && [...m.addedNodes, ...m.removedNodes].some((x) => x.nodeType === 3))) O.lastText.set(el, t)
            O.muts.push({ t, el: nm(el), k: m.type === 'characterData' ? 'text' : m.type === 'attributes' ? `@${m.attributeName}` : `+${m.addedNodes.length}-${m.removedNodes.length}`, x: m.type === 'characterData' ? mask(m.target.data) : undefined })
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
export const OPEN_PROBE_JS = `(${openProbe.toString()})()`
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

// (2026-12-02, #3744: market-hours behaviour measured after hours) --bucket-ticks=<ms>: every <ms>, a SYNTHETIC trade
// tick stamped in a LATER 5-minute bucket, on the symbol each chart widget shows and on the symbols they showed before
// (the rows around it on a list walk: their last close is known from when they were shown). A tick in a new bucket is
// a BASE change of the symbol's intraday keys (a tick inside the bucket is not), which is what a hidden chart layer's
// feed sees a few times a minute in the session. Sent as the prices stream's own 'tick' event on this page only
// (window.__rigEmit, the live hook); nothing leaves the page. At most 60 buckets ahead per symbol (the bars stay inside
// the day); after that the ticks stay in the last bucket (no base change). Needs no ACT probe: any pattern.
function bucketTicks(every) {
  if (window.__rigBucket) return
  const B = window.__rigBucket = { every, sent: 0, emitted: 0, bySym: {}, px: {}, step: {}, seen: [], noHook: 0, noChart: 0 }
  const MAX = 60
  const send = (sym, px) => {
    const k = B.step[sym] = Math.min(MAX, (B.step[sym] || 0) + 1)
    const price = Math.round(px * (1 + ((k % 2) ? 1 : -1) * 0.0005 * (1 + (k % 4))) * 100) / 100
    const n = window.__rigEmit('/api/stream/prices', 'tick', { sym, price, vol: 100, ts: Math.floor(Date.now() / 1000) + 300 * k })
    B.sent += 1
    if (n > 0) { B.emitted += 1; B.bySym[sym] = (B.bySym[sym] || 0) + 1 }
  }
  setInterval(() => {
    try {
      if (typeof window.__rigEmit !== 'function') { B.noHook += 1; return }
      const D = window.__uctChartDebug || {}
      const front = []
      for (const id of Object.keys(D)) {
        let close = null
        try { const nb = D[id].newestBar(); close = nb ? Number(nb.close) : null } catch (e) { close = null }
        const lab = [...document.querySelectorAll('[data-widget-id="' + CSS.escape(id) + '"] [data-testid="sym-label"]')].find((e) => !e.closest('[aria-hidden="true"]'))
        const sym = lab ? lab.textContent.trim().split(/\s+/)[0].slice(0, 16).toUpperCase() : null
        if (!sym || !isFinite(close) || !(close > 0)) continue
        if (B.px[sym] == null) B.px[sym] = close
        if (front.indexOf(sym) < 0) front.push(sym)
      }
      if (!front.length) { B.noChart += 1; return }
      // the shown symbols, then the six seen most recently before them (the rows around the walk)
      for (const s of front) { const i = B.seen.indexOf(s); if (i >= 0) B.seen.splice(i, 1); B.seen.unshift(s) }
      for (const s of B.seen.slice(0, front.length + 6)) send(s, B.px[s])
    } catch (e) { B.err = String(e).slice(0, 120) }
  }, every)
}
export const bucketTicksJs = (every) => `(${bucketTicks.toString()})(${Number(every) || 3000})`
// (layout / popup) the paint probe stamps every chart widget, not only the flip charts
export const PAINT_ALL_JS = 'window.__paintProbeAllWidgets = true'

// (2026-12-01, the owner's session: ChartPane's frame callback, 4.0 s of FORCED layout in 134 frames, unexplained on the rig)
// --page-probe=1, at document start: what invalidates every pane's header fit and who reads layout, per live part
//   head: mutations of <head> (childList by tag, attributes, text), html: attribute changes of <html> by name;
//   reads: layout-property reads (scrollWidth, clientWidth, ..., getBoundingClientRect) by property and by the widget
//   (`data-widget-id`) the element sits in. `window.__pp.take()` returns and resets them.
function pageProbe() {
  if (window.__pp) return
  const P = window.__pp = { head: { add: {}, attr: 0, text: 0 }, html: {}, reads: {}, byWidget: {}, stacks: {}, t0: performance.now() }
  const inc = (o, k) => { o[k] = (o[k] || 0) + 1 }
  const start = () => {
    try {
      new MutationObserver((ms) => {
        for (const m of ms) {
          if (m.type === 'childList') for (const n of m.addedNodes) inc(P.head.add, (n.nodeName || '?').toLowerCase())
          else if (m.type === 'attributes') P.head.attr++
          else P.head.text++
        }
      }).observe(document.head, { childList: true, subtree: true, characterData: true, attributes: true })
      new MutationObserver((ms) => { for (const m of ms) inc(P.html, m.attributeName || '?') }).observe(document.documentElement, { attributes: true })
    } catch (e) { P.err = String(e).slice(0, 80) }
  }
  if (document.head) start(); else document.addEventListener('DOMContentLoaded', start, { once: true })
  // (2026-12-01, live open 46674897989: ~420 layout reads a second on an idle 9-chart board, from the chart widgets) every
  // 200th read keeps its caller's stack (3 frames under the probe, bundle url:line:col; scoreboard maps them): `stacks`
  let nRead = 0
  const note = (el, k) => {
    inc(P.reads, k)
    if (++nRead % 200 === 0) { try { const st = String(new Error().stack || '').split(String.fromCharCode(10)).slice(3, 6).map((x) => x.trim().replace(location.origin, '')).join(' < '); inc(P.stacks, k + ' @ ' + st.slice(0, 400)) } catch (e) { /* ignore */ } }
    try { const w = el && el.closest ? el.closest('[data-widget-id]') : null; inc(P.byWidget, w ? w.getAttribute('data-widget-id') : '-') } catch (e) { /* ignore */ }
  }
  for (const k of ['scrollWidth', 'clientWidth', 'scrollHeight', 'clientHeight', 'offsetWidth', 'offsetHeight']) {
    const proto = k.startsWith('offset') ? HTMLElement.prototype : Element.prototype
    const d = Object.getOwnPropertyDescriptor(proto, k)
    if (!d || !d.get) continue
    Object.defineProperty(proto, k, { configurable: true, get() { note(this, k); return d.get.call(this) } })
  }
  const gbcr = Element.prototype.getBoundingClientRect
  Element.prototype.getBoundingClientRect = function () { note(this, 'gbcr'); return gbcr.call(this) }
  P.take = () => {
    const o = { ms: Math.round(performance.now() - P.t0), head: P.head, html: P.html, reads: P.reads, byWidget: P.byWidget, stacks: P.stacks, err: P.err || null }
    P.head = { add: {}, attr: 0, text: 0 }; P.html = {}; P.reads = {}; P.byWidget = {}; P.stacks = {}; P.t0 = performance.now()
    return o
  }
}
export const PAGE_PROBE_JS = `(${pageProbe.toString()})()`

const call = (fn, ...args) => `(${fn.toString()})(${args.map((a) => JSON.stringify(a)).join(',')})`

// ── node side ─────────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * (2026-11-30) Does a trusted `ty` event START a score row (its t0, the input time every row is graded from)? A discrete
 * row (a click, a key) starts at what the member did: the pointerdown or the keydown. The synthetic `mouseMoved` the rig
 * sends before a click (clickAt) fires pointermove/pointerout first, 4-23 ms early (run 46533767044: every 'tf:' row
 * counted that gap). A continuous row (hover, drag, wheel, scroll) starts at its first event of any kind, as before.
 * Injected into the page as source (SC_JS); railed by paint_read_check.mjs --self-check.
 */
export function scoreInputStarts(ty, cont) { return !!cont || (ty !== 'pointermove' && ty !== 'wheel') }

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
  } else if (kind === 'godate') {
    // (2026-12-02, the date layer #3722) a past date TYPED into the chart's date box, a wait (--date-wait, the member
    // reading what they typed: the product prepares a hidden chart at the draft meanwhile), Enter; --date-list dates per
    // symbol, then ONE arrow down; --act-syms symbols. Each Enter and each arrow is an action; its record carries `date`:
    // the asked day, the view before and at the end of the dwell, the header symbol before and after, the double
    // buffer's own decisions in the action (flip, or the refusal's reason; none = the ordinary path), the layer count
    // and the measurement key as this page holds it.
    await run(`window.__act.start(${JSON.stringify({ ids })})`)
    const dates = String(arg('date-list', '')).split(';').map((x) => x.trim()).filter(Boolean)
    if (!dates.length || dates.some((d) => !dateCoverOf(d))) throw new Error('--date-list: M/D/YYYY dates, separated by ;')
    const WAIT = Math.max(0, Number(arg('date-wait', '1000')))
    const VIEW = `(()=>{const h=(window.__uctChartDebug||{})['flip-chart'];if(!h)return null;const v=h.visibleTimeRange();return {from:v?v.from:null,to:v?v.to:null,lr:h.visibleRange(),ni:h.newestIndex()}})()`
    const DB = `(()=>{const s=window.__uctDoubleBuffer;const W=window.__act.front('flip-chart');let key=null;try{key=localStorage.getItem('uct.dateLayer')}catch(e){key='unreadable'}return {flips:s?s.flips:0,switches:s?s.switches:0,log:s?JSON.parse(JSON.stringify(s.log.slice(-8))):[],layers:W?W.querySelectorAll('[data-db-layer]').length:null,dm:navigator.deviceMemory,key}})()`
    const decided = (a, b) => { const n = Math.max(0, (b.flips + b.switches) - (a.flips + a.switches)); return { flips: b.flips - a.flips, switches: b.switches - a.switches, log: n ? b.log.slice(-Math.min(n, b.log.length)).map((e) => ({ why: e.why, press: e.press ?? null, sinceSet: e.sinceSet ?? null, sinceReport: e.sinceReport ?? null })) : [], layers: b.layers, dm: b.dm, key: b.key } }
    const same = (a, b) => JSON.stringify(a && [a.from, a.to]) === JSON.stringify(b && [b.from, b.to])
    for (let s = 0; s < SYMS; s++) {
      for (const asked of dates) {
        const want = dateCoverOf(asked)
        const viewBefore = await run(VIEW)
        const symBefore = await symNow()
        const focused = await run(`(()=>{const W=window.__act.front('flip-chart');const el=W?[...W.querySelectorAll('[data-guide="chart.goToDate"]')].find((e)=>!__inHidden(e)):null;if(!el)return false;el.focus();return document.activeElement===el})()`)
        if (!focused) throw new Error('no date box on the flip chart')
        // the field selects its text a frame after focus (rig.mjs --go-to-date): wait, select all, then type
        await sleep(120)
        await run(`(()=>{const el=document.activeElement;if(el&&el.select)el.select();return true})()`)
        const [mm, dd, yyyy] = asked.split('/')
        await c.send('Input.insertText', { text: mm.padStart(2, '0') + dd.padStart(2, '0') + yyyy })
        await sleep(WAIT)
        const typedAs = await run(`(()=>{const el=document.activeElement;return el?String(el.value||''):null})()`)
        const db0 = await run(DB)
        const rec = await act('go', async () => { await key('Enter', 'Enter', 13, 0, String.fromCharCode(13)); return { asked, wait: WAIT } }, DW || 3000)
        const view = await run(VIEW)
        const db1 = await run(DB)
        rec.date = { asked, day: want.day, typedAs, symBefore, symAfter: await symNow(), viewBefore, view, covers: viewCovers(view, want), moved: !same(view, viewBefore),
          atEarliest: !!(view && view.lr && view.lr.from <= 0.5), ...decided(db0, db1) }
        flush()
      }
      // ONE arrow down from the date: is the next row still a flip?
      const symBefore = await symNow()
      const viewBefore = await run(VIEW)
      if (!(await focusChart())) throw new Error('could not focus the chart for the arrow')
      await sleep(300)
      const db0 = await run(DB)
      const rec = await act('arrow', async () => { await key('ArrowDown', 'ArrowDown', 40); return {} }, DW || 3500)
      const db1 = await run(DB)
      rec.date = { symBefore, symAfter: await symNow(), viewBefore, view: await run(VIEW), ...decided(db0, db1) }
      flush()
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
        await run(`fetch('/api/auth/logout',{method:'POST',credentials:'include',headers:{'X-UCT-Rig':'1'}}).then(r=>r.status)`)
        const st = await login(altEmail, altPass)
        if (st !== 200) throw new Error(`wrong-member step: the second bench member's sign-in answered ${st}`)
        const secondUser = await run(`fetch('/api/auth/me',{credentials:'include'}).then(r=>r.json()).then(j=>j&&j.user?String(j.user.id):null).catch(()=>null)`)
        await openCharts()
        await take('wrong member', { firstUser, secondUser })
        await run(`fetch('/api/auth/logout',{method:'POST',credentials:'include',headers:{'X-UCT-Rig':'1'}}).then(r=>r.status)`)
        const back = await login(process.env.BENCH_EMAIL, process.env.BENCH_PASSWORD)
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
  } else if (kind === 'scangrid') {
    // (2026-11-30, #3367 on the surface where the axis CAN move) THE BREADTH DRILL'S SCAN GRID: the breadth Monitor, the
    // drill of the drillable list cell with the most names, its Grid mode (cards drawn with compactAxes: axis floor 0, the
    // labels decide the plot width), then Weekly / Daily pressed in turn (ScanGrid's TFS toggle: every card's StockChart
    // takes the new timeframe in place). Each press samples every on-screen card AFTER each frame (rAF, then a
    // MessageChannel turn): its pane canvas width, and from window.__uctChartDebug['breadth-grid-<SYM>'] its visible
    // logical range and newest index. grade_acts g_scangrid reads the axis case per card (pre vs settled width) and
    // whether the view moved after the card's first frame on the new timeframe.
    await c.send('Page.navigate', { url: ctx.base + '/breadth' })
    await sleep(9000)
    const cell = await run(`(()=>{const tds=[...document.querySelectorAll('td[data-drill-list]')].filter(e=>e.getBoundingClientRect().width>0);let best=null,bv=-1;for(const td of tds){const v=Number(String(td.textContent||'').replace(/[^0-9.]/g,''));if(Number.isFinite(v)&&v>bv&&v<=400){bv=v;best=td}}if(!best)return null;best.scrollIntoView({block:'center'});const r=best.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,n:bv,label:best.getAttribute('aria-label')}})()`)
    if (!cell) throw new Error('scangrid: no drillable list cell on /breadth')
    out.acts.drill = { n: cell.n, label: cell.label }
    await sleep(400)
    await clickAt(cell.x, cell.y)
    await sleep(5000)
    const gridBtn = await elAt('button[aria-pressed]', null, '^Grid$')
    if (!gridBtn) throw new Error('scangrid: the drill has no Grid mode button')
    await clickAt(gridBtn.x, gridBtn.y)
    await sleep(Number(arg('scangrid-mount-ms', '9000')))   // one card's chart per frame, nearest the middle first
    const SG_JS = `(()=>{if(window.__sgOn)return true;window.__sgOn=true;window.__sg={frames:[],on:false,key:null};
      document.addEventListener('click',(e)=>{const b=e.target&&e.target.closest&&e.target.closest('button[aria-pressed]');if(b&&/^(Daily|Weekly)$/.test((b.textContent||'').trim())&&window.__sg.on&&window.__sg.key==null)window.__sg.key=performance.now()},true);
      const snap=()=>{const D=window.__uctChartDebug||{};const c={};for(const el of document.querySelectorAll('[data-grid-card]')){const b=el.querySelector('button[aria-label^="Enlarge "]');if(!b)continue;const sym=b.getAttribute('aria-label').replace(/^Enlarge /,'').replace(/ chart$/,'');const r0=el.getBoundingClientRect();if(r0.bottom<0||r0.top>innerHeight)continue;let w=null,area=0;for(const cv of el.querySelectorAll('canvas')){const r=cv.getBoundingClientRect();if(r.width*r.height>area){area=r.width*r.height;w=Math.round(r.width)}}const h=D['breadth-grid-'+sym];let lr=null,ni=null;try{const v=h&&h.visibleRange();lr=v?[Math.round(v.from*100)/100,Math.round(v.to*100)/100]:null;ni=h?h.newestIndex():null}catch(e){}c[sym]={w,lr,ni}}return c};
      const ch=new MessageChannel();ch.port1.onmessage=()=>{const S=window.__sg;if(!S.on)return;if(S.frames.length<600)S.frames.push({t:performance.now(),c:snap()})};
      const loop=()=>{if(window.__sg.on)ch.port2.postMessage(0);requestAnimationFrame(loop)};requestAnimationFrame(loop);return true})()`
    await run(SG_JS)
    // --scangrid-net=1 (2026-11-30, the lead: which answer lands when a card's rows fall or it goes blank) every bars / hist
    // request of each press: asked / answered in ms from the press (browser clock), status, and for a JSON answer its rows
    // (count, first / last time) and history fields
    const SG_NET = arg('scangrid-net', '') === '1'
    const sgReq = new Map()
    let sgOn = false
    if (SG_NET) {
      await c.send('Network.enable')
      c.on((m) => {
        if (!sgOn) return
        const p = m.params || {}
        if (m.method === 'Network.requestWillBeSent' && /\/api\/(bars|hist|bars-history)/.test((p.request || {}).url || '')) sgReq.set(p.requestId, { url: String(p.request.url).replace(/^https?:\/\/[^/]+/, '').slice(0, 200), asked: Date.now() })
        else if (m.method === 'Network.responseReceived' && sgReq.has(p.requestId)) Object.assign(sgReq.get(p.requestId), { status: p.response.status, mime: p.response.mimeType })
        else if (m.method === 'Network.loadingFinished' && sgReq.has(p.requestId)) Object.assign(sgReq.get(p.requestId), { done: Date.now(), bytes: p.encodedDataLength })
      })
    }
    const sgTake = async (keyPerf) => {
      sgOn = false
      const keyWall = keyPerf == null ? null : await run(`Math.round(performance.timeOrigin+${keyPerf})`)
      const reqs = []
      for (const [id, r] of sgReq) {
        const rel = (t) => (t && keyWall) ? t - keyWall : null
        const e = { url: r.url, status: r.status ?? null, asked: rel(r.asked), done: rel(r.done), bytes: r.bytes ?? null }
        if (r.done && /json/.test(r.mime || '')) {
          try {
            const b = await c.send('Network.getResponseBody', { requestId: id })
            const j = JSON.parse(b.base64Encoded ? Buffer.from(b.body, 'base64').toString('utf8') : b.body)
            const bars = Array.isArray(j.bars) ? j.bars : null
            const tOf = (x) => (x && typeof x === 'object') ? (x.t ?? x.time ?? null) : null
            e.body = { rows: bars ? bars.length : null, first: bars && bars.length ? tOf(bars[0]) : null, last: bars && bars.length ? tOf(bars[bars.length - 1]) : null,
              delta: !!j.delta, history_rev: j.history_rev ?? null, history_changed_from: j.history_changed_from ?? null, complete_through: j.complete_through ?? null }
          } catch { e.body = null }
        }
        reqs.push(e)
      }
      sgReq.clear()
      return reqs.sort((a, b) => (a.asked ?? 0) - (b.asked ?? 0))
    }
    const presses = N || 8
    for (let p = 0; p < presses; p++) {
      const label = p % 2 === 0 ? 'Weekly' : 'Daily'
      const btn = await elAt('button[aria-pressed]', null, `^${label}$`)
      if (!btn) throw new Error(`scangrid: no ${label} button on the grid's toolbar`)
      await run(`(()=>{const S=window.__sg;S.frames.length=0;S.key=null;S.on=true;return true})()`)
      if (SG_NET) { sgReq.clear(); sgOn = true }
      await sleep(120)   // frames before the press: each card's pre-press width and view
      await clickAt(btn.x, btn.y)
      await sleep(DW || 3000)
      const got = await run(`(()=>{const S=window.__sg;S.on=false;return {key:S.key,frames:S.frames.slice()}})()`)
      const net = SG_NET ? await sgTake(got.key) : undefined
      acts.push({ i: ai++, kind, sub: label === 'Weekly' ? 'D->W' : 'W->D', from: 0, key: got.key, frames: got.frames, ...(net ? { net } : {}) })
      flush()
      await sleep(800)
    }
  } else if (kind === 'pageswitch') {
    // (2026-11-30, the owner: "very slow and buggy during market hours") THE PAGE SWITCH a member makes: the sidebar's own links,
    // Charts -> Dashboard -> Options Flow -> Breadth -> Charts, --act-n rounds (2), each switch watched --act-dwell ms (6000).
    // Every frame (rAF then a MessageChannel turn): the route, <main>'s text length and element count, its visible busy
    // indicators (aria-busy, skeleton / spinner / loading classes) and canvases, and the layout shifts so far; every
    // console error and page exception and every long task during the switch. grade_acts g_pageswitch reads painted /
    // settled / blank / shift / errors per switch.
    // (2026-11-30, the lead) the member's real pages: the Dashboard is hidden (Charts is home since 2026-11-11; /dashboard redirects)
    const ROUTES = String(arg('pages', '/charts,/options-flow,/breadth,/morning-wire,/uct-20')).split(',').filter(Boolean)
    const rounds = N || 2
    const PS_JS = `(()=>{if(window.__psOn)return true;window.__psOn=true;const P=window.__ps={frames:[],on:false,cls:0,long:[]};
      try{new PerformanceObserver((l)=>{for(const e of l.getEntries()){if(!e.hadRecentInput)P.cls+=e.value}}).observe({type:'layout-shift',buffered:false})}catch(e){}
      try{new PerformanceObserver((l)=>{for(const e of l.getEntries()){if(P.on&&P.long.length<2000)P.long.push({s:Math.round(e.startTime),d:Math.round(e.duration)})}}).observe({type:'longtask'})}catch(e){}
      const vis=(e)=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0&&r.bottom>0&&r.top<innerHeight};
      const snap=()=>{const m=document.querySelector('main')||document.body;const txt=(m.innerText||'').length;const els=m.getElementsByTagName('*').length;
        const busy=[...m.querySelectorAll('[aria-busy="true"],[class*="skeleton" i],[class*="spinner" i],[class*="loading" i],[class*="Skeleton"],[class*="Spinner"]')].filter(vis).length;
        const cv=[...m.querySelectorAll('canvas')].filter(vis).length;return {p:location.pathname,txt,els,busy,cv,cls:Math.round(P.cls*1000)/1000}};
      const ch=new MessageChannel();ch.port1.onmessage=()=>{if(!P.on)return;const s=snap();const last=P.frames[P.frames.length-1];const j=JSON.stringify(s);if(!last||last.j!==j){if(P.frames.length<3000)P.frames.push({t:performance.now(),j,...s})}};
      const loop=()=>{if(P.on)ch.port2.postMessage(0);requestAnimationFrame(loop)};requestAnimationFrame(loop);return true})()`
    // console errors and exceptions, CDP side, stamped on the page clock by the next take
    const psErr = []
    let psOn = false
    await c.send('Runtime.enable').catch(() => {})
    c.on((m) => {
      if (!psOn) return
      if (m.method === 'Runtime.exceptionThrown') psErr.push({ kind: 'exception', text: String(((m.params.exceptionDetails || {}).exception || {}).description || (m.params.exceptionDetails || {}).text || '').slice(0, 200), wall: Date.now() })
      else if (m.method === 'Runtime.consoleAPICalled' && (m.params.type === 'error' || m.params.type === 'assert')) psErr.push({ kind: 'console', text: (m.params.args || []).map((x) => String(x.value ?? x.description ?? '')).join(' ').slice(0, 200), wall: Date.now() })
    })
    await run(PS_JS)
    // start on the first route, settled
    await c.send('Page.navigate', { url: ctx.base + ROUTES[0] })
    await sleep(9000)
    await run(PS_JS)
    for (let r = 0; r < rounds; r++) {
      for (let k = 0; k < ROUTES.length; k++) {
        const to = ROUTES[(k + 1) % ROUTES.length]
        const from = await run('location.pathname')
        const link = await run(`(()=>{const a=[...document.querySelectorAll('a[href="${to}"]')].find(e=>{const b=e.getBoundingClientRect();return b.width>0&&b.height>0});if(!a)return null;const b=a.getBoundingClientRect();return {x:b.x+b.width/2,y:b.y+b.height/2}})()`)
        // the sidebar can be collapsed or hidden on a page (the /charts workspace): the SPA route change is then made as the
        // router itself makes it (history.pushState + popstate), recorded per switch as via 'route'
        const via = link ? 'link' : 'route'
        await run(`(()=>{const P=window.__ps;P.frames.length=0;P.long.length=0;P.cls=0;P.on=true;return true})()`)
        psErr.length = 0; psOn = true
        await sleep(150)   // the frame before the click: the page as it was
        const keyWall = Date.now()
        const key = await run('performance.now()')
        if (link) await clickAt(link.x, link.y)
        else await run(`(()=>{history.pushState({}, '', ${JSON.stringify(to)});window.dispatchEvent(new PopStateEvent('popstate',{state:{}}));return true})()`)
        await sleep(DW || 6000)
        psOn = false
        const got = await run(`(()=>{const P=window.__ps;P.on=false;return {frames:P.frames.map(({j,...f})=>f),long:P.long.slice(),cls:P.cls,origin:performance.timeOrigin}})()`)
        acts.push({ i: ai++, kind, sub: `${from} -> ${to}`, via, from: 0, key, keyWall, to, frames: got.frames, long: got.long, cls: got.cls,
          errors: psErr.map((e) => ({ ...e, t: Math.round(e.wall - keyWall) })) })
        flush()
        await sleep(500)
      }
    }
  } else if (kind === 'smooth') {
    // (2026-11-30, the owner: "laggy and clunky, make it silky smooth") A MEMBER'S FIVE MINUTES on a live board, re-runnable after
    // each fix. Phases (each stamped on the page clock): idle 30 s (background cost: CDP task time / wall), then crosshair hover
    // sweeps over both charts, drag-pan, wheel-zoom, watchlist scroll, symbol-search typing, a menu open/close, timeframe
    // switches, symbol flips, page switches and back. Throughout: Event Timing (INP per interaction), every long task, every
    // LoAF with its scripts (sourceURL, function, char position, forced style/layout), frame deltas during the continuous
    // gestures, and a sampling CPU profile of the whole sweep (<out>.smooth.cpuprofile: functions, GC) for source-mapping.
    const SM_JS = `(()=>{if(window.__smOn)return true;window.__smOn=true;const S=window.__sm={ev:[],loaf:[],long:[],frames:[],frameOn:false};
      try{new PerformanceObserver((l)=>{for(const e of l.getEntries()){if(S.ev.length<20000)S.ev.push({n:e.name,s:Math.round(e.startTime),d:Math.round(e.duration),id:e.interactionId||0,ps:Math.round(e.processingStart),pe:Math.round(e.processingEnd)})}}).observe({type:'event',durationThreshold:16,buffered:true})}catch(e){}
      try{new PerformanceObserver((l)=>{for(const e of l.getEntries()){if(S.loaf.length<20000)S.loaf.push({s:Math.round(e.startTime),d:Math.round(e.duration),blk:Math.round(e.blockingDuration||0),rs:Math.round(e.renderStart||0),sls:Math.round(e.styleAndLayoutStart||0),scripts:(e.scripts||[]).slice(0,10).map((x)=>({inv:String(x.invoker||'').slice(0,100),it:x.invokerType,src:String(x.sourceURL||'').replace(location.origin,'').slice(0,140),fn:String(x.sourceFunctionName||'').slice(0,80),pos:x.sourceCharPosition,s:Math.round(x.startTime),d:Math.round(x.duration),fs:Math.round(x.forcedStyleAndLayoutDuration||0)}))})}}).observe({type:'long-animation-frame',buffered:true})}catch(e){}
      try{new PerformanceObserver((l)=>{for(const e of l.getEntries()){if(S.long.length<20000)S.long.push({s:Math.round(e.startTime),d:Math.round(e.duration)})}}).observe({type:'longtask',buffered:true})}catch(e){}
      let last=0;const loop=(t)=>{if(S.frameOn){if(last&&S.frames.length<60000)S.frames.push([Math.round(t*10)/10,Math.round((t-last)*10)/10]);last=t}else last=0;requestAnimationFrame(loop)};requestAnimationFrame(loop);return true})()`
    await run(SM_JS)
    const phases = []
    const now = () => run('performance.now()')
    const phase = async (name, fn, cont = false) => {
      if (cont) await run('window.__sm.frameOn=true')
      const t0 = await now()
      let note = null
      try { note = await fn() } catch (e) { note = { error: String(e && e.message || e).slice(0, 120) } }
      const t1 = await now()
      if (cont) await run('window.__sm.frameOn=false')
      phases.push({ name, t0, t1, cont, note })
      await sleep(600)
    }
    await c.send('Performance.enable').catch(() => {})
    const metrics = async () => { const m = await c.send('Performance.getMetrics').catch(() => ({ metrics: [] })); const o = {}; for (const x of m.metrics || []) o[x.name] = x.value; return o }
    await c.send('Profiler.enable'); await c.send('Profiler.setSamplingInterval', { interval: 1000 }); await c.send('Profiler.start')
    // 1) IDLE on the live board: what ticks, polls and timers cost with nobody touching it
    const IDLE_MS = Number(arg('smooth-idle-ms', '30000'))
    const m0 = await metrics(); const w0 = Date.now()
    await phase('idle', async () => { await sleep(IDLE_MS); return null })
    const m1 = await metrics(); const w1 = Date.now()
    const idleBusy = { wallMs: w1 - w0, taskMs: Math.round(((m1.TaskDuration || 0) - (m0.TaskDuration || 0)) * 1000), scriptMs: Math.round(((m1.ScriptDuration || 0) - (m0.ScriptDuration || 0)) * 1000),
      layoutMs: Math.round(((m1.LayoutDuration || 0) - (m0.LayoutDuration || 0)) * 1000), styleMs: Math.round(((m1.RecalcStyleDuration || 0) - (m0.RecalcStyleDuration || 0)) * 1000) }
    idleBusy.busyPct = Math.round(100 * idleBusy.taskMs / Math.max(1, idleBusy.wallMs) * 10) / 10
    // the charts' plots
    const p1 = await plot('flip-chart'); const p2 = await plot('flip-chart-2')
    const sweep = async (p, ms) => { if (!p) return null; const steps = Math.round(ms / 16); for (let k = 0; k <= steps; k++) { await mouse('mouseMoved', p.x + 10 + (p.w - 20) * (k / steps), p.y + p.h * (0.35 + 0.3 * Math.sin(k / 9))); await sleep(16) } return { steps } }
    // 2) CROSSHAIR hover sweeps, both charts, there and back
    await phase('hover', async () => { const a = await sweep(p1, 3000); const b = await sweep(p2, 3000); await sweep(p1, 2000); return { a, b } }, true)
    // 3) DRAG-PAN on the first chart
    await phase('pan', async () => {
      if (!p1) return null
      for (let r = 0; r < 3; r++) {
        let x = p1.x + p1.w * 0.7; const y = p1.y + p1.h * 0.5
        await mouse('mouseMoved', x, y); await mouse('mousePressed', x, y, { button: 'left', buttons: 1, clickCount: 1 })
        for (let k = 0; k < 60; k++) { x -= 6; await mouse('mouseMoved', x, y, { button: 'left', buttons: 1 }); await sleep(16) }
        await mouse('mouseReleased', x, y, { button: 'left', buttons: 0, clickCount: 1 }); await sleep(300)
      }
      return null
    }, true)
    // 4) WHEEL-ZOOM in and out
    await phase('zoom', async () => { if (!p1) return null; const x = p1.x + p1.w * 0.6, y = p1.y + p1.h * 0.5; for (let k = 0; k < 24; k++) { await mouse('mouseWheel', x, y, { deltaX: 0, deltaY: k < 12 ? -120 : 120 }); await sleep(60) } return null }, true)
    // 5) WATCHLIST scroll
    await phase('wlscroll', async () => {
      const wl = await run(`(()=>{const W=document.querySelector('[data-widget-id="flip-wl"]');if(!W)return null;const r=W.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height*0.6}})()`)
      if (!wl) return { missing: 'watchlist' }
      for (let k = 0; k < 30; k++) { await mouse('mouseWheel', wl.x, wl.y, { deltaX: 0, deltaY: k < 15 ? 100 : -100 }); await sleep(50) }
      return null
    }, true)
    // 6) SYMBOL SEARCH typing (focus the chart, type, then Escape)
    await phase('search', async () => {
      if (!p1) return null
      await clickAt(p1.x + p1.w * 0.5, p1.y + p1.h * 0.3); await sleep(300)
      for (const ch of 'NVDA') { await key(ch, `Key${ch}`, ch.charCodeAt(0), 0, ch); await sleep(150) }
      await sleep(800); await key('Escape', 'Escape', 27); return null
    })
    // 7) a MENU (or modal) open and close: the first visible popup trigger on the chart
    await phase('menu', async () => {
      const b = await run(`(()=>{const W=document.querySelector('[data-widget-id="flip-chart"]')||document;const e=[...W.querySelectorAll('[aria-haspopup]:not([aria-haspopup="false"])')].find((x)=>{const r=x.getBoundingClientRect();return r.width>0&&r.height>0});if(!e)return null;const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,label:(e.getAttribute('aria-label')||e.textContent||'').trim().slice(0,40)}})()`)
      if (!b) return { missing: 'popup trigger' }
      await clickAt(b.x, b.y); await sleep(900); await key('Escape', 'Escape', 27); await sleep(400)
      await clickAt(b.x, b.y); await sleep(900); await key('Escape', 'Escape', 27); return { label: b.label }
    })
    // 8) TIMEFRAME switches on the first chart's own bar
    // (2026-11-30, the 40 ms flip program) THE REACT PROFILE of the timeframe and flip phases: a build made with
    // build_env VITE_REACT_PROFILING=1 records every component each commit renders, its self ms and why
    // (app/src/lib/reactProfHook.js); any other build has no window.__uctReactProf and this stores null.
    const reactProf = {}
    const profStart = () => run('!!(window.__uctReactProf && window.__uctReactProf.start())').catch(() => false)
    const profTake = async (name) => { const r = await run('window.__uctReactProf ? (window.__uctReactProf.stop(), Object.assign(window.__uctReactProf.take(), { renderers: window.__uctReactProf.renderers })) : null').catch(() => null); reactProf[name] = r }
    await profStart()
    await phase('tf', async () => {
      const done = []
      for (const lab of ['5m', '15m', '1h', '1D', '1m']) {
        const b = await run(`(()=>{const W=document.querySelector('[data-widget-id="flip-chart"]');if(!W)return null;const e=[...W.querySelectorAll('[data-guide="chart.timeframe"] button, button')].find((x)=>(x.textContent||'').trim()===${JSON.stringify(lab)}&&x.getBoundingClientRect().width>0);if(!e)return null;const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`)
        if (!b) continue
        await clickAt(b.x, b.y); done.push(lab); await sleep(1800)
      }
      return { done }
    })
    // 9) SYMBOL FLIPS through the list (the chart focused)
    await profTake('tf'); await profStart()
    await phase('flips', async () => { if (p1) await clickAt(p1.x + p1.w * 0.5, p1.y + p1.h * 0.5); await sleep(300); for (let k = 0; k < 10; k++) { await key('ArrowDown', 'ArrowDown', 40); await sleep(1500) } return null })
    await profTake('flips')
    // 10) PAGE SWITCHES and back
    await phase('pages', async () => {
      for (const to of ['/options-flow', '/breadth', '/morning-wire', '/uct-20', '/charts']) {   // the member's pages (no Dashboard: Charts is home)
        await run(`(()=>{history.pushState({}, '', ${JSON.stringify(to)});window.dispatchEvent(new PopStateEvent('popstate',{state:{}}));return true})()`)
        await sleep(4000)
      }
      return null
    })
    const { profile } = await c.send('Profiler.stop')
    writeFileSync(OUT.replace(/\.json$/, '') + '.smooth.cpuprofile', JSON.stringify(profile))
    const got = await run(`(()=>{const S=window.__sm;return {ev:S.ev,loaf:S.loaf,long:S.long,frames:S.frames}})()`)
    acts.push({ i: ai++, kind, sub: 'smooth sweep', from: 0, phases, idleBusy, reactProf, ...got })
    flush()
  } else if (kind === 'score') {
    // ⭐ (2026-11-30, the owner's bar: EVERY interaction <= 40 ms, p100) THE 40 ms SCOREBOARD. Every member interaction, each
    // instance on the page clock: the INPUT time (the event's own timeStamp, first input after the arm), its Event Timing
    // entries (input -> next paint, INP), and for the discrete ones the CONTENT-CORRECT paint: the first frame (a message-
    // channel turn after that frame's rAF) on which the page shows what the input asked for (the right symbol drawn on every
    // linked chart with its label agreeing, the right timeframe, the popup open, the page's content in place and nothing
    // loading). Throughout: LoAF scripts, long tasks, frame times and a 1 ms CPU profile (<out>.score.cpuprofile) for
    // scoreboard.py's attribution. Then Charts opened: warm reloads and cold (storage cleared, still signed in).
    const SC_JS = `(()=>{if(window.__scOn)return true;window.__scOn=true;const S=window.__sc={ev:[],loaf:[],long:[],frames:[],inp:[],rm:[],cur:null,rec:[],res0:performance.now()};try{performance.setResourceTimingBufferSize(100000)}catch(e){}
      try{new PerformanceObserver((l)=>{for(const e of l.getEntries()){if(S.ev.length<40000)S.ev.push({n:e.name,s:Math.round(e.startTime*10)/10,d:Math.round(e.duration),id:e.interactionId||0,ps:Math.round(e.processingStart*10)/10,pe:Math.round(e.processingEnd*10)/10})}}).observe({type:'event',durationThreshold:16,buffered:true})}catch(e){}
      try{new PerformanceObserver((l)=>{for(const e of l.getEntries()){if(S.loaf.length<20000)S.loaf.push({s:Math.round(e.startTime),d:Math.round(e.duration),blk:Math.round(e.blockingDuration||0),rs:Math.round(e.renderStart||0),sls:Math.round(e.styleAndLayoutStart||0),scripts:(e.scripts||[]).slice(0,10).map((x)=>({inv:String(x.invoker||'').slice(0,100),src:String(x.sourceURL||'').replace(location.origin,'').slice(0,140),fn:String(x.sourceFunctionName||'').slice(0,80),pos:x.sourceCharPosition,s:Math.round(x.startTime),d:Math.round(x.duration),fs:Math.round(x.forcedStyleAndLayoutDuration||0)}))})}}).observe({type:'long-animation-frame',buffered:true})}catch(e){}
      try{new PerformanceObserver((l)=>{for(const e of l.getEntries()){if(S.long.length<20000)S.long.push({s:Math.round(e.startTime),d:Math.round(e.duration)})}}).observe({type:'longtask',buffered:true})}catch(e){}
      // (2026-12-02, ABBA 46922771273: 7 of 144 timeframe presses removed a DOM subtree for 160-230 ms inside the click task, and
      // React's commit stack does not say which) every REMOVED SUBTREE of RM_MIN+ elements: when, how many elements, the press
      // it fell in, and what it was (the removed node, then its former ancestors, as tag.class[testid|guide|widget]).
      // A MutationObserver's callback is a microtask after the mutation; the count is one live-collection length per removal.
      const RM_MIN=50;const rmTag=(e)=>{if(!e||e.nodeType!==1)return '';const c=typeof e.className==='string'?e.className.split(' ').filter(Boolean).slice(0,2).join('.'):'';const d=e.getAttribute('data-testid')||e.getAttribute('data-guide')||e.getAttribute('data-widget-type')||'';return e.tagName.toLowerCase()+(c?'.'+c:'')+(d?'['+d+']':'')};
      try{new MutationObserver((list)=>{const t=Math.round(performance.now()*10)/10;for(const m of list){for(const n of m.removedNodes){if(n.nodeType!==1)continue;const k=n.getElementsByTagName('*').length+1;if(k<RM_MIN||S.rm.length>=5000)continue;const chain=[rmTag(n)];for(let p=m.target,i=0;p&&p.nodeType===1&&i<7;p=p.parentElement,i++)chain.push(rmTag(p));const C=S.cur;S.rm.push({t,n:k,chain,k:C?C.k:null,cls:C?C.cls:null,dt:C&&C.t0!=null?Math.round((t-C.t0)*10)/10:null})}}}).observe(document.documentElement,{childList:true,subtree:true})}catch(e){}
      const __st=${scoreInputStarts.toString()};for(const ty of ['keydown','pointerdown','pointermove','wheel']){window.addEventListener(ty,(e)=>{if(!e.isTrusted)return;const C=S.cur;if(C&&C.t0==null&&__st(ty,C.cont))C.t0=Math.round(e.timeStamp*10)/10;if(S.inp.length<40000&&C&&C.cont)S.inp.push([C.k,ty,Math.round(e.timeStamp*10)/10])},{capture:true,passive:true})}
      const vis=(e)=>{if(!e)return false;const r=e.getBoundingClientRect();return r.width>0&&r.height>0&&r.bottom>0&&r.top<innerHeight&&!(window.__inHidden&&__inHidden(e))};
      const H=()=>window.__uctChartDebug||{};
      S.chartIds=()=>Object.keys(H()).filter((id)=>/^flip-chart/.test(id)&&document.querySelector('[data-widget-id="'+id+'"]'));
      S.label=(id)=>{const W=[...document.querySelectorAll('[data-widget-id="'+id+'"]')].find(vis);const e=W?[...W.querySelectorAll('[data-testid="sym-label"]')].find(vis):null;return e?e.textContent.trim().split(/[\\s]+/)[0].toUpperCase():null};
      S.drawn=(id)=>{try{const h=H()[id];const s=h&&h.drawnSeries?h.drawnSeries():null;const nb=h&&h.newestBar?h.newestBar():null;return {sym:s&&s.sym?String(s.sym).toUpperCase():null,tf:s&&s.tf!=null?String(s.tf):null,nb:!!nb}}catch(e){return {sym:null,tf:null,nb:false}}};
      S.popups=()=>[...document.querySelectorAll('[role="menu"],[role="dialog"],[role="listbox"],[data-radix-popper-content-wrapper]')].filter(vis).length;
      S.page=()=>{const m=document.querySelector('main')||document.body;const busy=[...m.querySelectorAll('[aria-busy="true"],[class*="skeleton" i],[class*="spinner" i],[class*="loading" i]')].filter(vis).length;return {p:location.pathname,txt:(m.innerText||'').length,busy,cv:[...m.querySelectorAll('canvas')].filter(vis).length}};
      S.ok=(C)=>{const a=C.want||{};if(a.kind==='sym'){const ids=C.ids||S.chartIds();if(!ids.length)return false;const ds=[];for(const id of ids){const d=S.drawn(id);if(!d.nb||!d.sym)return false;if(a.sym?d.sym!==a.sym:d.sym===a.from)return false;ds.push(d)}for(let i=0;i<ids.length;i++){if(S.label(ids[i])!==ds[i].sym)return false}return true}
        if(a.kind==='tf'){const d=S.drawn('flip-chart');return d.nb&&(a.tf?d.tf===a.tf:d.tf!==a.from)&&!!d.sym&&S.label('flip-chart')===d.sym}
        if(a.kind==='popup')return S.popups()>a.before;
        if(a.kind==='popclose')return S.popups()<=a.before;
        if(a.kind==='page'){const g=S.page();if(g.p!==a.to||g.busy>0||g.txt<200)return false;if(a.to==='/charts'){const ids=S.chartIds();if(!ids.length)return false;for(const id of ids){const d=S.drawn(id);if(!d.nb||!d.sym)return false}}return true}
        if(a.kind==='text'){const inp=[...document.querySelectorAll('[role="dialog"] input')].find(vis);return !!inp&&String(inp.value||'').toUpperCase()===a.text}
        return false};
      const ch=new MessageChannel();ch.port1.onmessage=()=>{const C=S.cur;if(!C||C.hit!=null||C.t0==null||!C.want)return;let ok=false;try{ok=S.ok(C)}catch(e){}if(ok)C.hit=Math.round(performance.now()*10)/10};
      let last=0;const loop=(t)=>{if(S.paused){last=0;S.looping=false;return}if(S.frames.length<120000&&last)S.frames.push([Math.round(t*10)/10,Math.round((t-last)*10)/10]);last=t;const C=S.cur;if(C&&C.hit==null&&C.t0!=null&&C.want)ch.port2.postMessage(0);requestAnimationFrame(loop)};S.loop=loop;S.looping=true;requestAnimationFrame(loop);
      S.arm=(k,cls,want,cont)=>{S.cur={k,cls,want:want||null,cont:!!cont,t0:null,hit:null,armed:Math.round(performance.now()*10)/10};if(want&&want.kind==='sym')S.cur.ids=S.chartIds();return true};
      S.close=()=>{const C=S.cur;if(C){C.end=Math.round(performance.now()*10)/10;S.rec.push(C)}S.cur=null;return C};
      return true})()`
    await run(SC_JS)
    const scWhy = []   // (2026-12-01) what the grader saw on a page row that never passed
    let scDb = null   // the double buffer's decisions, read before the reloads (below)
    const scTfDb = [], scTfPin = []   // (2026-12-03) each tf press's own decisions; the pinned symbols and whether each settled
    let scDbDom = null   // (2026-12-01) the double buffer's slots in the DOM
    let scNf = null   // (2026-12-01) the neighbour frames' counters
    let scMem = null   // (2026-12-01) the page's memory after the sweep
    let scRes = null   // (2026-12-01) the sweep's requests by path template
    const REP = Math.max(1, Number(arg('score-n', '1')))
    const HUMAN_CLICK = arg('human-click', '') === '1'
    const HUMAN_HOVER_MS = 150, HUMAN_HOLD_MS = 90
    let k = 0
    // one instance: arm (what counts as done), the input, wait for the content (or the cap), close
    const one = async (cls, want, input, cap = 3000, cont = false) => {
      const kk = k++
      await run(`window.__sc.arm(${kk},${JSON.stringify(cls)},${JSON.stringify(want)},${cont})`)
      let note = null
      try { note = await input() } catch (e) { note = { error: String(e && e.message || e).slice(0, 120) } }
      if (want) { for (let w = 0; w < cap / 50; w++) { if (await run('!!(window.__sc.cur&&window.__sc.cur.hit!=null)')) break; await sleep(50) } }
      await sleep(cont ? 200 : 350)
      const C = await run('window.__sc.close()')
      if (note && C) C.note = note
      return C
    }
    await c.send('Profiler.enable'); await c.send('Profiler.setSamplingInterval', { interval: 1000 })
    // the profile's clock onto the page's: performance.now() either side of Profiler.start (profile.startTime is that instant)
    const profA = await run('performance.now()'); await c.send('Profiler.start'); const profB = await run('performance.now()')
    // ⛔ (2026-12-01) THE TWO READS EITHER SIDE OF Profiler.start ARE NOT THE PROFILE'S CLOCK: on the 9-chart board they were
    // 1.6 s apart and profiling began ~1 ms after the first (calibrated on the probe's own samples, which run only inside the
    // graded windows), so the midpoint put every sample ~800 ms late: each FAIL row's causes were read from the 800 ms
    // BEFORE its window. A named 25 ms busy mark now runs right after the start: the profile's first sample inside
    // __rigClockMark is the page time it returns (scoreboard.py `profile_base`)
    const profMark = await run('(function __rigClockMark(){const a=performance.now();while(performance.now()-a<25){}return a})()')
    const p1 = await plot('flip-chart'); const p2 = await plot('flip-chart-2')
    // ⛔ (2026-12-01, owner-board ABBA 46656883809: 33 of 40 clicks NEVER CORRECT) a row is a click target only if the
    // point the rig presses IS that row (elementFromPoint): the owner's list is a 5-row-high widget, so most of its rows sit
    // below the list's own scroll clip with a non-zero rect, and the press landed on whatever was drawn there instead
    const rows = async () => run(`(()=>{const R=(document.querySelector('[data-board-current]')||document);return [...R.querySelectorAll('[data-watch-sym]')].filter((e)=>e.getBoundingClientRect().width>0&&!__inHidden(e)).map((e)=>{const b=e.getBoundingClientRect();const x=b.x+b.width/2,y=b.y+b.height/2;const h=document.elementFromPoint(x,y);return {s:e.getAttribute('data-watch-sym').toUpperCase(),x,y,hit:!!(h&&(h===e||e.contains(h)))}}).filter((r)=>r.hit)})()`)
    const cur = () => run(`window.__sc.drawn('flip-chart').sym`)
    // ⛔ (2026-12-01, owner-board ABBA 46656883809: arrow p50 701 ms vs the owner's 104-272) --arm-list=1: the list is made
    // the board's ACTIVE list first, by a press on its first row (not graded), as the owner does before he walks it. Without
    // it no list widget owns the arrows, the first handler that knows the symbol takes them, and on the owner's board that
    // is the linked Themes widget as soon as the symbol is in a theme (BHC): the walk left the list for the theme's members
    // (PRGO, COLL, NBIX...), rows no neighbour frame had prepared, 1-2 s each
    if (arg('arm-list', '') === '1') {
      const r0 = (await rows())[0]
      if (r0) { await clickAt(r0.x, r0.y); await sleep(3000) }
      console.log(`arm-list: ${r0 ? 'pressed ' + r0.s : 'NO hittable row'}`)
    }
    for (let rep = 0; rep < REP; rep++) {
      // 1) SYMBOL FLIP by arrow (the chart focused), 20
      // --score-trace-flip=1 (2026-12-03, the baseline after #3758): a Chromium trace of the first round's 20 arrow flips, stacks
      // and invalidation tracking, as <out>.actflip.trace.json; `flipTraceAlign` is its '__actAlign' mark (ms inflated: counts only)
      // --score-trace-flip=plain (2026-12-03, the lead: split the flip frame's native ms) the same trace WITHOUT invalidation
      // tracking (whose per-event stacks inflate style ms), so its durations can be quoted
      const FLIP_TRACE = rep === 0 && ['1', 'plain'].includes(arg('score-trace-flip', ''))
      if (FLIP_TRACE) { out.acts.flipTraceInv = arg('score-trace-flip', '') === '1'; out.acts.flipTraceAlign = await traceStart([...TRACE_CATS, 'disabled-by-default-devtools.timeline.stack', ...(out.acts.flipTraceInv ? ['disabled-by-default-devtools.timeline.invalidationTracking'] : [])]) }
      // (2026-12-03) --arrow-gap=<ms>: the pause after each arrow's content before the next press (default 400): a member who
      // walks a list quickly presses again 100-300 ms after the chart showed the row
      const ARROW_GAP = Number(arg('arrow-gap', '400')) || 400
      for (let n = 0; n < 20; n++) { const from = await cur(); await focusChart(); await one('flip: arrow', { kind: 'sym', from }, () => key('ArrowDown', 'ArrowDown', 40), 4000); await sleep(ARROW_GAP) }
      if (FLIP_TRACE) await traceStop('flip')
      // 2) SYMBOL FLIP by a click on a watchlist row, 10
      for (let n = 0; n < 10; n++) {
        const rs = await rows(); const now = await cur(); const cand = rs.filter((r) => r.s !== now && r.y > 60 && r.y < 1000)
        if (!cand.length) break
        const r = cand[(n * 7 + 3) % cand.length]
        // (2026-12-01) --human-click=1: the pointer arrives and rests on the row HUMAN_HOVER_MS (not timed: the row is armed
        // after it), then the press is held HUMAN_HOLD_MS before its release, as a hand clicks; the row is graded from the press
        if (HUMAN_CLICK) {
          await mouse('mouseMoved', r.x, r.y); await sleep(HUMAN_HOVER_MS)
          await one('flip: watchlist click', { kind: 'sym', sym: r.s }, async () => { await mouse('mousePressed', r.x, r.y, { button: 'left', buttons: 1, clickCount: 1 }); await sleep(HUMAN_HOLD_MS); await mouse('mouseReleased', r.x, r.y, { button: 'left', buttons: 0, clickCount: 1 }) }, 4000); await sleep(400)
        } else await one('flip: watchlist click', { kind: 'sym', sym: r.s }, () => clickAt(r.x, r.y), 4000); await sleep(400)
      }
      // 3) SYMBOL FLIP typed (type-to-search on the focused chart, then Enter), 6; every keystroke is also a 'search keystroke'
      for (let n = 0; n < 6; n++) {
        const rs = await rows(); const now = await cur(); const cand = rs.filter((r) => r.s !== now && /^[A-Z]{1,5}$/.test(r.s))
        if (!cand.length) break
        const sym = cand[(n * 5 + 1) % cand.length].s
        await focusChart(); await sleep(200)
        for (let q = 0; q < sym.length; q++) {
          const ch = sym[q]
          await one('search keystroke', { kind: 'text', text: sym.slice(0, q + 1) }, () => key(ch, `Key${ch}`, ch.charCodeAt(0), 0, ch), 1500)
        }
        await one('flip: typed + Enter', { kind: 'sym', sym }, () => key('Enter', 'Enter', 13, 0, '\r'), 4000); await sleep(400)
      }
      // 4) TIMEFRAME switch, every timeframe, twice round. The pane's bar shows only what fits (run 46518444350: the one-row
      // bar held just the current timeframe; its '3M' / '6M' matches were the RANGE buttons), so each switch goes the way a
      // member reaches any timeframe: the bar's 'More timeframes' arrow opens the menu (not timed), then the item is pressed
      // (timed); done = the chart draws a timeframe other than the one before, with its symbol and label agreeing
      const TF_LABELS = ['5m', '15m', '30m', '1h', '4h', '1D', '1W', '1M', '1m']
      // --score-trace-tf=1 (2026-12-02, the lead: the shell :has restyle A/B, PR #3758): a Chromium trace of the timeframe step
      // (both rounds), stacks and invalidation tracking, as <out>.acttf.trace.json; `tfTraceAlign` is its '__actAlign' mark.
      // ⛔ Its milliseconds are inflated by the tracking: element counts and attribution only, timings from a plain pass
      const TF_TRACE = arg('score-trace-tf', '') === '1'
      if (TF_TRACE) out.acts.tfTraceAlign = await traceStart([...TRACE_CATS, 'disabled-by-default-devtools.timeline.stack', 'disabled-by-default-devtools.timeline.invalidationTracking'])
      // --score-tf-syms=RMD,PRTH,NJR (2026-12-03, the tf-menu builder: run 46992171196's tf step landed on RMD 54 + PRTH 18 on
      // A against PRTH 36 + NJR 18 + RMD 18 on B, so its flip rates compared different symbols): the step runs once per named
      // symbol, the same set on both sides, each typed and settled first (NOT timed: no record, no grade). Unset: the step
      // runs on whatever symbol the typed flips left, as before. Every press also keeps its own double-buffer decisions
      // (scTfDb: the log entries it added, so a press's content time splits by flip / refusal and its stage clocks)
      const TF_PINS = String(arg('score-tf-syms', '')).split(',').map((x) => x.trim().toUpperCase()).filter((x) => /^[A-Z][A-Z0-9.]{0,9}$/.test(x))
      const dbN = `(()=>{const s=window.__uctDoubleBuffer;return s?(s.flips+s.switches):0})()`
      for (const pin of (TF_PINS.length ? TF_PINS : [null])) {
      if (pin) {
        await focusChart(); await sleep(200)
        for (const ch of pin) { await key(ch, /[A-Z]/.test(ch) ? `Key${ch}` : (/[0-9]/.test(ch) ? `Digit${ch}` : 'Period'), ch.charCodeAt(0), 0, ch); await sleep(80) }
        await key('Enter', 'Enter', 13, 0, String.fromCharCode(13))
        let ok = false
        for (let w = 0; w < 60 && !ok; w++) { ok = await run(`(()=>{const S=window.__sc;const d=S.drawn('flip-chart');return !!d.nb&&d.sym===${JSON.stringify(pin)}&&S.label('flip-chart')===d.sym})()`).catch(() => false); if (!ok) await sleep(200) }
        scTfPin.push({ sym: pin, settled: ok })
        await sleep(1500)
      }
      for (let r = 0; r < 2; r++) {
        for (const lab of TF_LABELS) {
          const from = await run(`window.__sc.drawn('flip-chart').tf`)
          const more = await run(`(()=>{const W=[...document.querySelectorAll('[data-widget-id="flip-chart"]')].find((w)=>!__inHidden(w));const e=W?[...W.querySelectorAll('[data-guide="chart.timeframeMore"]')].find((x)=>x.getBoundingClientRect().width>0&&!__inHidden(x)):null;if(!e)return null;const b=e.getBoundingClientRect();return {x:b.x+b.width/2,y:b.y+b.height/2}})()`)
          if (!more) break
          // (diag run 46569347758: 1W / 1M sit below the fold of the menu's own scroll list, under its 'Add custom interval'
      // footer: the press landed on the footer, so the item is scrolled into view first, as a member scrolls to it)
      // (run 46520504449: '15m', '1W' and '1M' never reached the timeframe: the first match in the page was another control
          // with that label, the range bar's) only an element that APPEARED with the menu is the menu's item
          await run(`(()=>{for(const x of document.querySelectorAll('button,[role="menuitem"],[role="option"],li'))x.__scPre=1;return true})()`)
          await clickAt(more.x, more.y); await sleep(500)
          const item = await run(`(()=>{const W=[...document.querySelectorAll('[data-widget-id="flip-chart"]')].find((w)=>!__inHidden(w));const bar=W?W.querySelector('[data-guide="chart.timeframe"]'):null;const c=[...document.querySelectorAll('button,[role="menuitem"],[role="option"],li')].filter((x)=>{if(x.__scPre)return false;if(bar&&bar.contains(x))return false;const b=x.getBoundingClientRect();return b.width>0&&b.height>0&&!__inHidden(x)&&(x.textContent||'').trim()===${JSON.stringify(lab)}});if(!c.length)return null;const e=c[0];e.scrollIntoView({block:'center'});const b=e.getBoundingClientRect();return {x:b.x+b.width/2,y:b.y+b.height/2}})()`)
          if (!item) { await key('Escape', 'Escape', 27); await sleep(300); continue }
          if (from != null && (lab === from || lab === from + 'm')) { await key('Escape', 'Escape', 27); await sleep(300); continue }
          const n0 = await run(dbN).catch(() => null)
          const pT0 = await run('performance.now()').catch(() => null)
          // (2026-12-03, the lead: classify the tf tail) where the press's bars came from: the tf-edge counters (current = no hold,
          // closed/live = released by proof, asked = held for the server's answer) and the hold-bound count, before and after
          const edge0 = await run(`(()=>{const e=window.__uctTfEdge||{};const h=window.__uctTfHold||{};return {e:{...e},hb:h.bound||0}})()`).catch(() => null)
          // (2026-12-03) --human-tf=1: the item is pressed as a hand does (the pointer rests on it HUMAN_HOVER_MS, not timed;
          // the press held HUMAN_HOLD_MS before its release), so a press-time preparation (useDoubleBuffer prepareTf) shows
          const C = arg('human-tf', '') === '1'
            ? (await mouse('mouseMoved', item.x, item.y), await sleep(HUMAN_HOVER_MS), await one(`tf: ${lab}`, { kind: 'tf', from }, async () => { await mouse('mousePressed', item.x, item.y, { button: 'left', buttons: 1, clickCount: 1 }); await sleep(HUMAN_HOLD_MS); await mouse('mouseReleased', item.x, item.y, { button: 'left', buttons: 0, clickCount: 1 }) }, 5000))
            : await one(`tf: ${lab}`, { kind: 'tf', from }, () => clickAt(item.x, item.y), 5000)
          await sleep(400)
          // (2026-12-03, the layer-flag A/B) the chart passes this press caused (lib paintLog: window.__uctPaints, one per updateChart)
          const paints = pT0 == null ? null : await run(`(()=>{const L=window.__uctPaints||[];return L.filter((p)=>p.at>=${Math.floor(pT0)}).map((p)=>[p.at-${Math.floor(pT0)},p.sym,p.tf,p.mode,p.bars])})()`).catch(() => null)
          const d = n0 == null ? null : await run(`(()=>{const s=window.__uctDoubleBuffer;if(!s)return null;const n=s.flips+s.switches-${n0};return n>0?JSON.parse(JSON.stringify(s.log.slice(-Math.min(n,s.log.length)))):[]})()`).catch(() => null)
          // the press's own requests (resource timing since the press): [start after press, duration, bytes on the wire, path]
          const net = pT0 == null ? null : await run(`(()=>{const t0=${pT0};return performance.getEntriesByType('resource').filter((e)=>e.startTime>=t0&&e.name.includes('/api/')).map((e)=>{let u;try{u=new URL(e.name)}catch(x){u={pathname:e.name,search:''}}return [Math.round(e.startTime-t0),Math.round(e.duration),e.transferSize,(u.pathname+u.search).slice(0,120)]}).slice(0,40)})()`).catch(() => null)
          const edge1 = edge0 == null ? null : await run(`(()=>{const e=window.__uctTfEdge||{};const h=window.__uctTfHold||{};return {e:{...e},hb:h.bound||0,last:(h.last||[]).slice(-2)}})()`).catch(() => null)
          const edge = edge0 && edge1 ? { d: Object.fromEntries(Object.keys(edge1.e).map((x) => [x, (edge1.e[x] || 0) - (edge0.e[x] || 0)]).filter(([, v]) => v)), hold: edge1.hb - edge0.hb, last: edge1.hb > edge0.hb ? edge1.last : undefined } : null
          scTfDb.push({ k: C && C.k, pin, lab, r, from, d, paints, net, edge })
        }
      }
      }
      if (TF_TRACE) await traceStop('tf')
      // (2026-11-30, the tf prepare lane) the double buffer's decisions so far (symbol flips and timeframe presses), read
      // HERE: the pass ends on reloads, which take window.__uctDoubleBuffer with them
      scDb = await run(`(()=>{const s=window.__uctDoubleBuffer;return s?JSON.parse(JSON.stringify({flips:s.flips,switches:s.switches,why:s.why,retargets:s.retargets,freshened:s.freshened,freshenMissed:s.freshenMissed,log:s.log})):null})()`)
      // (2026-12-01) the neighbour frames' counters: were the rows each press landed on prepared? (switchPrepared /
      // switchUnprepared, derivedHit / derivedPrepared, and the last switches' P|U log)
      try { scNf = await run(`(()=>{const s=window.__uctNeighborFrames;return s?JSON.parse(JSON.stringify(s)):null})()`) } catch (e) { scNf = null }
      // (2026-12-01, the shadow budget) THE PAGE'S MEMORY after the sweep, before the reloads: the JS heap (after a GC), the DOM's
      // counts, and every canvas's backing store (width x height x 4 bytes: what the GPU / raster holds for it), hidden layers apart
      try {
        await c.send('HeapProfiler.enable'); await c.send('HeapProfiler.collectGarbage')
        const hu = await c.send('Runtime.getHeapUsage')
        const dom = await c.send('Memory.getDOMCounters').catch(() => null)
        const cv = await run(`(()=>{let n=0,b=0,hn=0,hb=0;for(const x of document.querySelectorAll('canvas')){const by=x.width*x.height*4;n++;b+=by;if(window.__inHidden&&__inHidden(x)){hn++;hb+=by}}return {n,mb:Math.round(b/1e5)/10,hidden:hn,hiddenMb:Math.round(hb/1e5)/10,dpr:devicePixelRatio,deviceMemory:navigator.deviceMemory??null}})()`)
        scMem = { heapUsedMb: Math.round(hu.usedSize / 1e5) / 10, heapTotalMb: Math.round(hu.totalSize / 1e5) / 10, dom, canvas: cv }
      } catch (e) { scMem = { error: String(e && e.message || e).slice(0, 120) } }
      // (2026-12-01, the owner's session: /api/research/snapshot 65 times in ~50 s) EVERY REQUEST THE SWEEP MADE, by path
      // template (a ticker segment is ':s', the query dropped): n requests, c of them from the HTTP cache, u distinct URLs (n - u = the repeats)
      try { scRes = await run(`(()=>{const t0=window.__sc.res0||0;const by={};for(const e of performance.getEntriesByType('resource')){if(e.startTime<t0)continue;let u;try{u=new URL(e.name)}catch(x){continue}if(u.origin!==location.origin)continue;const k=u.pathname.split('/').map((g)=>/^[A-Z][A-Z0-9.-]{0,9}$/.test(g)?':s':g).join('/');const o=by[k]||(by[k]={n:0,c:0,urls:new Set()});o.n++;if(e.transferSize===0&&e.decodedBodySize>0)o.c++;o.urls.add(u.pathname+u.search)}const out={};for(const [k,o] of Object.entries(by))out[k]={n:o.n,c:o.c,u:o.urls.size};return {ms:Math.round(performance.now()-t0),by:out}})()`) } catch (e) { scRes = { error: String(e).slice(0, 80) } }
      // (2026-12-01) and how many widgets are double-buffered at all (a board where none is never flips a layer)
      try { scDbDom = await run(`(()=>({slots:document.querySelectorAll('[data-double-buffer]').length,layers:document.querySelectorAll('[data-db-layer]').length,shadows:document.querySelectorAll('[data-db-layer="shadow"]').length,charts:document.querySelectorAll('[data-widget-id]').length,keep:localStorage.getItem('uct.boardKeepAlive'),dm:navigator.deviceMemory,w:innerWidth}))()`) } catch (e) { scDbDom = { error: String(e).slice(0, 80) } }
      // --score-trace-rest=ms[,inv] (2026-12-02, the board AT REST: 362-401 ms of every second is browser work with no
      // script on the stack, unsplit by the cpuprofile): a Chromium trace of that many ms with NO input, with stacks (style,
      // layout, paint, commit, raster split; which script scheduled each), beside the record as <out>.actrest.trace.json;
      // ',inv' adds invalidation tracking (which element was restyled and why: COUNTS only, its ms are inflated); ',invB'
      // adds it on side B of an A/B only (lane.py --ab-side), so one A/A run of one build gives the plain trace (A) and the
      // tracked one (B) under the same conditions
      const REST_TRACE = String(arg('score-trace-rest', '')).split(',')
      if (Number(REST_TRACE[0]) > 0) {
        const restInv = REST_TRACE.includes('inv') || (REST_TRACE.includes('invB') && String(arg('ab-side', '')).toUpperCase() === 'B')
        out.acts.restTraceInv = restInv
        await sleep(3000)
        out.acts.restTraceAlign = await traceStart([...TRACE_CATS, 'disabled-by-default-devtools.timeline.stack',
          ...(restInv ? ['disabled-by-default-devtools.timeline.invalidationTracking'] : [])])
        await sleep(Number(REST_TRACE[0]))
        await traceStop('rest')
      }
      // --score-rest-plain=ms (2026-12-03, the lead: the layer-flag A/B's rest lane) the board AT REST with NO rig frame loop:
      // the rest trace of run 47028119896 showed the sweep's own frame recorder (S.loop, a perpetual requestAnimationFrame)
      // keeps a frame every vsync at rest, each committing ~24 canvases (Canvas2DResourceProvider::ProduceCanvasResource,
      // 249 ms/s at 4x). Here the recorder is PAUSED, then the renderer's own task clocks (CDP Performance.getMetrics:
      // TaskDuration, ScriptDuration, LayoutDuration, RecalcStyleDuration) are read across the window, then 10 s more with the
      // recorder running (what the rig itself adds), with the canvas census and the measurement keys as this page holds them
      const REST_PLAIN = Number(arg('score-rest-plain', '0'))
      if (REST_PLAIN > 0) {
        try {
          await c.send('Performance.enable').catch(() => {})
          const met = async () => { const m = await c.send('Performance.getMetrics').catch(() => ({ metrics: [] })); const o = {}; for (const x of m.metrics || []) o[x.name] = x.value; return o }
          const win = async (ms) => {
            const m0 = await met(); const t0 = Date.now(); await sleep(ms); const m1 = await met(); const s = (Date.now() - t0) / 1000
            const d = (k) => m1[k] != null && m0[k] != null ? Math.round((m1[k] - m0[k]) * 1000 / s * 10) / 10 : null
            return { s: Math.round(s * 10) / 10, taskMsPerS: d('TaskDuration'), scriptMsPerS: d('ScriptDuration'), layoutMsPerS: d('LayoutDuration'), styleMsPerS: d('RecalcStyleDuration'), layoutsPerS: m1.LayoutCount != null ? Math.round((m1.LayoutCount - m0.LayoutCount) / s * 10) / 10 : null, stylesPerS: m1.RecalcStyleCount != null ? Math.round((m1.RecalcStyleCount - m0.RecalcStyleCount) / s * 10) / 10 : null }
          }
          await sleep(2000)
          await run(`(()=>{window.__sc.paused=true;return true})()`); await sleep(500)
          const qT0 = await run('performance.now()').catch(() => null)
          const quiet = await win(REST_PLAIN)
          quiet.pageT = [qT0, await run('performance.now()').catch(() => null)]   // slice the score cpuprofile (1 ms samples) to this window
          // still paused: a 5 s trace AFTER the clocked window (its overhead stays out of the numbers): commits/s, canvases
          // produced per commit, and what drives a frame when the rig requests none (ResizeObserver, animation, compositor)
          if (arg('score-rest-plain-trace', '1') !== '0') { quiet.traceAlign = await traceStart(); await sleep(5000); await traceStop('restq') }
          await run(`(()=>{const S=window.__sc;S.paused=false;if(!S.looping){S.looping=true;requestAnimationFrame(S.loop)}return true})()`); await sleep(500)
          const looped = await win(10000)
          const canvas = await run(`(()=>{let n=0,hn=0,vis=0;for(const x of document.querySelectorAll('canvas')){n++;if(window.__inHidden&&__inHidden(x))hn++;else{const r=x.getBoundingClientRect();if(r.width>0&&r.height>0)vis++}}return {n,hidden:hn,visible:vis}})()`).catch(() => null)
          const keys = await run(`(()=>{const o={};for(const k of ['uct.thirdLayer','uct.boardKeepAlive.k','uct.boardKeepAlive','uct.fourthLayer']){try{o[k]=localStorage.getItem(k)}catch(e){o[k]='unreadable'}}return o})()`).catch(() => null)
          out.acts.restPlain = { ms: REST_PLAIN, quiet, looped, canvas, keys }
        } catch (e) { out.acts.restPlain = { error: String(e && e.message || e).slice(0, 160) } }
      }
      // 5) CROSSHAIR hover (every pointermove: input -> next paint), both charts
      const sweep = async (p, ms) => { if (!p) return; const steps = Math.round(ms / 16); for (let q = 0; q <= steps; q++) { await mouse('mouseMoved', p.x + 10 + (p.w - 20) * (q / steps), p.y + p.h * (0.35 + 0.3 * Math.sin(q / 9))); await sleep(16) } }
      await one('crosshair hover', null, async () => { await sweep(p1, 3000); await sweep(p2, 3000) }, 0, true)
      // 6) DRAG-PAN
      // --score-trace-pan=1 (2026-12-02, run 46922771273: one price-axis label paint blocked ~177 ms at 4x, 2.3-2.8 times a
      // second while panning): a Chromium trace of the pan step alone, with stacks and invalidation tracking, beside the
      // record as <out>.actpan.trace.json; `panTraceAlign` is the page clock of its '__actAlign' mark
      const PAN_TRACE = arg('score-trace-pan', '') === '1'
      if (PAN_TRACE) out.acts.panTraceAlign = await traceStart([...TRACE_CATS, 'disabled-by-default-devtools.timeline.stack', 'disabled-by-default-devtools.timeline.invalidationTracking'])
      await one('pan (drag)', null, async () => {
        if (!p1) return
        for (let r = 0; r < 3; r++) { let x = p1.x + p1.w * 0.7; const y = p1.y + p1.h * 0.5; await mouse('mouseMoved', x, y); await mouse('mousePressed', x, y, { button: 'left', buttons: 1, clickCount: 1 }); for (let q = 0; q < 60; q++) { x -= 6; await mouse('mouseMoved', x, y, { button: 'left', buttons: 1 }); await sleep(16) } await mouse('mouseReleased', x, y, { button: 'left', buttons: 0, clickCount: 1 }); await sleep(300) }
      }, 0, true)
      if (PAN_TRACE) await traceStop('pan')
      // 7) WHEEL-ZOOM
      await one('zoom (wheel)', null, async () => { if (!p1) return; const x = p1.x + p1.w * 0.6, y = p1.y + p1.h * 0.5; for (let q = 0; q < 24; q++) { await mouse('mouseWheel', x, y, { deltaX: 0, deltaY: q < 12 ? -120 : 120 }); await sleep(60) } }, 0, true)
      // 8) WATCHLIST scroll
      await one('watchlist scroll', null, async () => {
        const wl = await run(`(()=>{const W=document.querySelector('[data-widget-id="flip-wl"]');if(!W)return null;const r=W.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height*0.6}})()`)
        if (!wl) return { missing: 'watchlist' }
        for (let q = 0; q < 30; q++) { await mouse('mouseWheel', wl.x, wl.y, { deltaX: 0, deltaY: q < 15 ? 100 : -100 }); await sleep(50) }
      }, 0, true)
      // 9) MENU / MODAL open and close: every visible popup trigger on the first chart, up to 4, twice each
      const trig = await run(`(()=>{const W=[...document.querySelectorAll('[data-widget-id="flip-chart"]')].find((w)=>!__inHidden(w))||document;return [...W.querySelectorAll('[aria-haspopup]:not([aria-haspopup="false"])')].filter((x)=>{const r=x.getBoundingClientRect();return r.width>0&&r.height>0&&!__inHidden(x)}).slice(0,4).map((e)=>{const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,label:(e.getAttribute('aria-label')||e.textContent||'').trim().slice(0,30)}})})()`)
      for (const b of trig || []) {
        for (let r = 0; r < 2; r++) {
          const before = await run('window.__sc.popups()')
          await one(`menu open (${b.label})`, { kind: 'popup', before }, () => clickAt(b.x, b.y), 2000)
          const open = await run('window.__sc.popups()')
          await one('menu close (Escape)', { kind: 'popclose', before: Math.max(0, open - 1) }, () => key('Escape', 'Escape', 27), 2000); await sleep(300)
        }
      }
      // 10) PAGE SWITCHES, both directions: Charts -> Flow -> Breadth -> Wire -> UCT 20 -> Charts, then the reverse
      const PAGES = ['/charts', '/options-flow', '/breadth', '/morning-wire', '/uct-20']
      const go = async (to) => {
        const link = await run(`(()=>{const a=[...document.querySelectorAll('a[href="${to}"]')].find(e=>{const b=e.getBoundingClientRect();return b.width>0&&b.height>0});if(!a)return null;const b=a.getBoundingClientRect();return {x:b.x+b.width/2,y:b.y+b.height/2}})()`)
        if (link) { await clickAt(link.x, link.y); return { via: 'link' } }
        // no visible sidebar link: the route change as the router makes it; a Shift key first stamps the input time
        await key('Shift', 'ShiftLeft', 16)
        await run(`(()=>{history.pushState({}, '', ${JSON.stringify(to)});window.dispatchEvent(new PopStateEvent('popstate',{state:{}}));return true})()`)
        return { via: 'route' }
      }
      const seq = [...PAGES.slice(1), PAGES[0], ...PAGES.slice(1).reverse(), PAGES[0]]
      let from = '/charts'
      for (const to of seq) {
        const C = await one(`page: ${from} -> ${to}`, { kind: 'page', to }, () => go(to), 10000)
        // (2026-12-01, score-m9: both returns to /charts never correct inside the cap) what the grader saw, when it never
        // passed: the page's busy elements, and every chart's drawn symbol / bars against its label
        if (C && C.hit == null) {
          try {
            try { const { data } = await c.send('Page.captureScreenshot', { format: 'png' }); writeFileSync(OUT.replace(/\.json$/, '') + `.page${C.k}.png`, Buffer.from(data, 'base64')) } catch (e) { /* a diagnostic */ }
            const dom = await run(`(()=>{const m=document.querySelector('main')||document.body;const walk=(e,d)=>d>5?'':('<'+e.tagName.toLowerCase()+(e.getAttribute('data-widget-id')?' wid='+e.getAttribute('data-widget-id'):'')+(e.className&&typeof e.className==='string'?' c='+e.className.slice(0,40):'')+'>'+[...e.children].slice(0,6).map((x)=>walk(x,d+1)).join(''));return walk(m,0).slice(0,4000)})()`)
            scWhy.push({ k: C.k, cls: C.cls, dom, ...(await run(`(()=>{const S=window.__sc;const m=document.querySelector('main')||document.body;const vis=(e)=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0&&r.bottom>0&&r.top<innerHeight&&!(window.__inHidden&&__inHidden(e))};const busy=[...m.querySelectorAll('[aria-busy="true"],[class*="skeleton" i],[class*="spinner" i],[class*="loading" i]')].filter(vis).slice(0,6).map((e)=>({tag:e.tagName,cls:String(e.className&&e.className.baseVal!=null?e.className.baseVal:e.className).slice(0,80),busy:e.getAttribute('aria-busy')}));const ids=Object.keys(window.__uctChartDebug||{});const widgets=[...document.querySelectorAll('[data-widget-id]')].map((w)=>({id:w.getAttribute('data-widget-id'),vis:vis(w),hidden:!!(window.__inHidden&&__inHidden(w)),cv:w.querySelectorAll('canvas').length,label:(()=>{const e=[...w.querySelectorAll('[data-testid="sym-label"]')].find(vis);return e?e.textContent.trim().slice(0,24):null})()}));return {page:S.page(),busy,widgets,url:location.href.slice(-80),charts:ids.map((id)=>{let d=null;try{d=S.drawn(id)}catch(e){};return {id,inDom:!!document.querySelector('[data-widget-id="'+id+'"]'),drawn:d,label:(()=>{try{return S.label(id)}catch(e){return null}})()}})}})()`)) })
          } catch (e) { scWhy.push({ k: C.k, error: String(e).slice(0, 80) }) }
        }
        await sleep(1500); from = to
      }
    }
    const { profile } = await c.send('Profiler.stop')
    writeFileSync(OUT.replace(/\.json$/, '') + '.score.cpuprofile', JSON.stringify(profile))
    const got = await run(`(()=>{const S=window.__sc;return {rec:S.rec,ev:S.ev,loaf:S.loaf,long:S.long,frames:S.frames,inp:S.inp,rm:S.rm,anim:(()=>{try{const m={};for(const x of document.getAnimations()){if(x.playState!=='running')continue;const t=x.effect&&x.effect.target;const it=x.effect&&x.effect.getComputedTiming?x.effect.getComputedTiming().iterations:1;const k=[x.animationName||x.transitionProperty||x.constructor.name,it===Infinity?'forever':'finite',t?String(t.className&&t.className.baseVal!=null?t.className.baseVal:t.className||t.tagName).slice(0,80):'?',t&&t.closest&&t.closest('[data-widget-type]')?t.closest('[data-widget-type]').getAttribute('data-widget-type'):'-'].join('|');m[k]=(m[k]||0)+1}return m}catch(e){return {error:String(e).slice(0,80)}}})()}})()`)
    acts.push({ i: ai++, kind, sub: 'score sweep', from: 0, profAt: [profA, profB], profMark, why: scWhy, db: scDb, tfdb: scTfDb, tfpin: scTfPin, dbDom: scDbDom, nf: scNf, mem: scMem, res: scRes, ...got })
    flush()
    // 11) CHARTS OPEN: warm reload x3, then cold x3 (IndexedDB, Cache Storage, service workers and the HTTP cache cleared;
    // cookies kept: still signed in). Each document probed from its start: the first frame on which every chart draws a
    // symbol with bars and its label agrees; the time is the new document's performance.now() (from the navigation's start)
    const OPEN_JS = `(()=>{if(window.__scOpen)return;const O=window.__scOpen={hit:null,fcp:null,loaf:[]};const vis=(e)=>{if(!e)return false;const r=e.getBoundingClientRect();return r.width>0&&r.height>0};
      const ok=()=>{const H=window.__uctChartDebug||{};const ids=Object.keys(H).filter((id)=>/^flip-chart/.test(id)&&document.querySelector('[data-widget-id="'+id+'"]'));if(!ids.length)return false;for(const id of ids){try{const h=H[id];const s=h.drawnSeries?h.drawnSeries():null;if(!s||!s.sym||!h.newestBar())return false;const W=[...document.querySelectorAll('[data-widget-id="'+id+'"]')].find(vis);const e=W?[...W.querySelectorAll('[data-testid="sym-label"]')].find(vis):null;if(!e||e.textContent.trim().split(/[\\s]+/)[0].toUpperCase()!==String(s.sym).toUpperCase())return false}catch(e){return false}}return true};
      const ch=new MessageChannel();ch.port1.onmessage=()=>{if(O.hit==null&&ok())O.hit=Math.round(performance.now())};const loop=()=>{if(O.hit!=null)return;ch.port2.postMessage(0);requestAnimationFrame(loop)};requestAnimationFrame(loop);
      try{new PerformanceObserver((l)=>{for(const e of l.getEntries())if(e.name==='first-contentful-paint')O.fcp=Math.round(e.startTime)}).observe({type:'paint',buffered:true})}catch(e){}
      try{new PerformanceObserver((l)=>{for(const e of l.getEntries()){if(O.loaf.length<5000)O.loaf.push({s:Math.round(e.startTime),d:Math.round(e.duration),blk:Math.round(e.blockingDuration||0),scripts:(e.scripts||[]).slice(0,10).map((x)=>({inv:String(x.invoker||'').slice(0,100),src:String(x.sourceURL||'').replace(location.origin,'').slice(0,140),fn:String(x.sourceFunctionName||'').slice(0,80),pos:x.sourceCharPosition,s:Math.round(x.startTime),d:Math.round(x.duration),fs:Math.round(x.forcedStyleAndLayoutDuration||0)}))})}}).observe({type:'long-animation-frame',buffered:true})}catch(e){}})()`
    const { identifier: openScript } = await c.send('Page.addScriptToEvaluateOnNewDocument', { source: OPEN_JS })
    const openOne = async (label, cold) => {
      if (cold) {
        const origin = new URL(ctx.base).origin
        await c.send('Storage.clearDataForOrigin', { origin, storageTypes: 'indexeddb,cache_storage,service_workers' }).catch(() => {})
        await c.send('Network.clearBrowserCache').catch(() => {})
      }
      await c.send('Page.navigate', { url: ctx.base + '/charts' })
      let o = null
      for (let w = 0; w < 60; w++) { await sleep(500); o = await run('window.__scOpen?{hit:window.__scOpen.hit,fcp:window.__scOpen.fcp}:null').catch(() => null); if (o && o.hit != null) break }
      await sleep(1500)
      const loaf = await run('window.__scOpen?window.__scOpen.loaf:[]').catch(() => [])
      const marks = await run(`performance.getEntriesByType('mark').filter(m=>/^uct:/.test(m.name)).map(m=>({n:m.name,t:Math.round(m.startTime)}))`).catch(() => [])
      acts.push({ i: ai++, kind, sub: `open: ${label}`, from: 0, cold, hit: o ? o.hit : null, fcp: o ? o.fcp : null, loaf, marks })
      flush()
    }
    for (let r = 0; r < 3; r++) await openOne(`warm reload ${r + 1}`, false)
    for (let r = 0; r < 3; r++) await openOne(`cold ${r + 1}`, true)
    await c.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: openScript }).catch(() => {})
  } else if (kind === 'diag') {
    // (2026-12-01, the lead) TWO DIRECT CHECKS, one pass: (1) the weekly / monthly switch: the More-timeframes menu's items
    // listed (tag, text, role, classes, inside which popup), then 1W and 1M pressed the member's way; 5 s later the chart's drawn
    // timeframe, its bar spacing, its label, every /api/bars* or bars-history request since the press (url, status, done or
    // still pending) and a screenshot. (2) /options-flow -> /breadth: 10 s after the switch, every request still pending, each
    // visible busy element (tag, class, text, aria) and a screenshot.
    await c.send('Network.enable').catch(() => {})
    const reqs = new Map()
    c.on((m) => {
      if (m.method === 'Network.requestWillBeSent' && /\/api\//.test(m.params.request.url)) reqs.set(m.params.requestId, { url: m.params.request.url.replace(ctx.base, ''), t: Date.now(), st: null, done: false })
      else if (m.method === 'Network.responseReceived' && reqs.has(m.params.requestId)) reqs.get(m.params.requestId).st = m.params.response.status
      else if ((m.method === 'Network.loadingFinished' || m.method === 'Network.loadingFailed') && reqs.has(m.params.requestId)) { const r = reqs.get(m.params.requestId); r.done = true; r.ms = Date.now() - r.t; if (m.method === 'Network.loadingFailed') r.failed = m.params.errorText }
    })
    const since = (t0, re) => [...reqs.values()].filter((r) => r.t >= t0 && (!re || re.test(r.url))).map((r) => ({ ...r, t: r.t - t0 }))
    const shot = async (name) => { try { const { data } = await c.send('Page.captureScreenshot', { format: 'png' }); writeFileSync(OUT.replace(/\.json$/, '') + `.diag-${name}.png`, Buffer.from(data, 'base64')) } catch { /* none */ } }
    const chartState = () => run(`(()=>{const h=(window.__uctChartDebug||{})['flip-chart'];let s=null,sp=null,nb=null;try{s=h.drawnSeries()}catch(e){}try{const tl=h.renderedTail(6);const ts=tl.map((b)=>typeof b.time==='number'?b.time:(typeof b.time==='string'?Date.parse(b.time)/1000:(b.time&&b.time.year?Date.UTC(b.time.year,b.time.month-1,b.time.day)/1000:null)));let m=null;for(let i=1;i<ts.length;i++){const g=ts[i]-ts[i-1];if(g>0&&(m==null||g<m))m=g}sp=m;nb=tl.length?tl[tl.length-1].time:null}catch(e){}const W=[...document.querySelectorAll('[data-widget-id="flip-chart"]')].find((w)=>!__inHidden(w));const lab=W?[...W.querySelectorAll('[data-testid="sym-label"]')].find((e)=>!__inHidden(e)):null;const act=W?[...W.querySelectorAll('[data-guide="chart.timeframe"] button')].map((b)=>({t:(b.textContent||'').trim(),cls:String(b.className).slice(0,80),busy:b.getAttribute('aria-busy')})):[];return {drawn:s?{sym:s.sym,tf:s.tf}:null,spacingS:sp,newest:nb,label:lab?lab.textContent.trim().slice(0,30):null,bar:act}})()`)
    const out1 = []
    for (const lab of ['1W', '1M']) {
      const more = await run(`(()=>{const W=[...document.querySelectorAll('[data-widget-id="flip-chart"]')].find((w)=>!__inHidden(w));const e=W?[...W.querySelectorAll('[data-guide="chart.timeframeMore"]')].find((x)=>x.getBoundingClientRect().width>0):null;if(!e)return null;const b=e.getBoundingClientRect();return {x:b.x+b.width/2,y:b.y+b.height/2}})()`)
      if (!more) { out1.push({ lab, error: 'no More-timeframes arrow' }); continue }
      await run(`(()=>{for(const x of document.querySelectorAll('*'))x.__dgPre=1;return true})()`)
      await clickAt(more.x, more.y); await sleep(700)
      // every element that appeared with the menu and carries text: the menu as rendered
      const menu = await run(`(()=>{const out=[];for(const x of document.querySelectorAll('*')){if(x.__dgPre)continue;const b=x.getBoundingClientRect();if(!(b.width>0&&b.height>0))continue;const own=[...x.childNodes].filter((n)=>n.nodeType===3).map((n)=>n.textContent.trim()).join('');if(!own)continue;out.push({tag:x.tagName,text:own.slice(0,30),role:x.getAttribute('role'),cls:String(x.className).slice(0,60),click:!!(x.onclick||x.closest('button,[role="menuitem"],[role="option"]'))})}return out.slice(0,80)})()`)
      const item = await run(`(()=>{const c=[...document.querySelectorAll('*')].filter((x)=>!x.__dgPre&&[...x.childNodes].some((n)=>n.nodeType===3&&n.textContent.trim()===${JSON.stringify(lab)})&&x.getBoundingClientRect().width>0);const e=c[0];if(!e)return null;const t=e.closest('button,[role="menuitem"],[role="option"],li')||e;t.scrollIntoView({block:'center'});const b=t.getBoundingClientRect();return {x:b.x+b.width/2,y:b.y+b.height/2,tag:t.tagName,cls:String(t.className).slice(0,60),text:(t.textContent||'').trim().slice(0,40)}})()`)
      const before = await chartState()
      const t0 = Date.now()
      if (item) await clickAt(item.x, item.y)
      await sleep(5000)
      const after = await chartState()
      await shot(lab)
      out1.push({ lab, menu, item, before, after, requests: since(t0, /\/api\/(bars|bars-history|hist|seed)/) })
      await key('Escape', 'Escape', 27); await sleep(500)
    }
    acts.push({ i: ai++, kind, sub: 'tf weekly monthly', from: 0, checks: out1 })
    flush()
    // (2) Options Flow, then Breadth: what is still loading 10 s after the switch
    const go = async (to) => {
      const link = await run(`(()=>{const a=[...document.querySelectorAll('a[href="${to}"]')].find(e=>{const b=e.getBoundingClientRect();return b.width>0&&b.height>0});if(!a)return null;const b=a.getBoundingClientRect();return {x:b.x+b.width/2,y:b.y+b.height/2}})()`)
      if (link) { await clickAt(link.x, link.y); return 'link' }
      await run(`(()=>{history.pushState({}, '', ${JSON.stringify(to)});window.dispatchEvent(new PopStateEvent('popstate',{state:{}}));return true})()`)
      return 'route'
    }
    await go('/options-flow'); await sleep(6000)
    const t1 = Date.now()
    const via = await go('/breadth')
    const busyAt = []
    for (const at of [2000, 5000, 10000, 20000]) {
      await sleep(at - (Date.now() - t1))
      busyAt.push({ at, busy: await run(`(()=>{const m=document.querySelector('main')||document.body;const vis=(e)=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0&&r.bottom>0&&r.top<innerHeight};return [...m.querySelectorAll('[aria-busy="true"],[class*="skeleton" i],[class*="spinner" i],[class*="loading" i]')].filter(vis).slice(0,20).map((e)=>({tag:e.tagName,cls:String(e.className).slice(0,80),aria:e.getAttribute('aria-busy'),text:(e.textContent||'').trim().slice(0,60),parent:String((e.parentElement||{}).className||'').slice(0,60)}))})()`), pending: since(t1).filter((r) => !r.done), slow: since(t1).filter((r) => r.done && r.ms > 2000) })
      if (at === 10000) await shot('breadth-10s')
    }
    acts.push({ i: ai++, kind, sub: 'options-flow -> breadth', via, from: 0, busyAt, requests: since(t1) })
    flush()
  } else if (kind === 'live') {
    const ms = Number(arg('live-ms', '120000'))
    // --live-sym=SYM (2026-11-30, the live open): the list row of that symbol is clicked first, so this pass's charts (the
    // linked 1m and 5m: --tf=1 --tf2=5) draw it; one pass per symbol, the same fixed list everywhere
    const LIVE_SYM = String(arg('live-sym', '')).toUpperCase()
    if (LIVE_SYM) {
      const row = await run(`(()=>{const e=[...document.querySelectorAll('[data-watch-sym="${LIVE_SYM.replace(/[^A-Z0-9.\-]/g, '')}"]')].find(x=>x.getBoundingClientRect().width>0);if(!e)return null;e.scrollIntoView({block:'center'});const b=e.getBoundingClientRect();return {x:b.x+b.width/2,y:b.y+b.height/2}})()`)
      if (!row) throw new Error(`live: no list row for ${LIVE_SYM}`)
      await clickAt(row.x, row.y)
      await sleep(5000)
      out.acts.liveSym = { want: LIVE_SYM, shown: await symNow() }
    }
    // --live-start-at=HH:MM:SS (UTC, today): the live window opens THEN (the market's open), whatever the build and sign-in took
    const START_AT = String(arg('live-start-at', ''))
    if (/^\d{2}:\d{2}(:\d{2})?$/.test(START_AT)) {
      const [hh, mm, ss] = START_AT.split(':').map(Number)
      const d = new Date()
      const at = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), hh, mm, ss || 0)
      out.acts.liveStartAt = { want: START_AT, waitedMs: Math.max(0, at - Date.now()) }
      while (Date.now() < at) await sleep(Math.min(5000, at - Date.now()))
    }
    // --live-end-at=HH:MM:SS (UTC, today): the window ENDS then (the close's settle); a run that starts after it takes a 10 s
    // token window, so the pass's later sequential runs (ABBA) finish at once and its artifact uploads minutes after the window
    let msEff = ms
    const END_AT = String(arg('live-end-at', ''))
    if (/^\d{2}:\d{2}(:\d{2})?$/.test(END_AT)) {
      const [eh, em, es] = END_AT.split(':').map(Number)
      const d2 = new Date()
      const endAt = Date.UTC(d2.getUTCFullYear(), d2.getUTCMonth(), d2.getUTCDate(), eh, em, es || 0)
      msEff = Math.max(10000, Math.min(ms, endAt - Date.now()))
      out.acts.liveEndAt = { want: END_AT, ms: msEff }
    }
    // ⭐ --live-scroll=back|edge (2026-11-30, the lead, #3497: a SCROLLED-BACK view across a bucket roll must not move; at the
    // right edge it moves exactly one bar) 'back': the first chart drag-panned ~40% of its width toward older bars before the
    // window; 'edge': left where it opened. Through the window every chart's (newestIndex, visibleRange) is recorded on each
    // frame where either changed (window.__liveScroll: [t, id, ni, from, to]), taken with each chunk as `scroll`
    const SCROLL = String(arg('live-scroll', ''))
    if (SCROLL === 'back' || SCROLL === 'edge') {
      if (SCROLL === 'back') {
        const p = await plot('flip-chart')
        if (p) { let x = p.x + p.w * 0.3; const y = p.y + p.h * 0.5; await mouse('mouseMoved', x, y); await mouse('mousePressed', x, y, { button: 'left', buttons: 1, clickCount: 1 }); for (let q = 0; q < 40; q++) { x += p.w * 0.01; await mouse('mouseMoved', x, y, { button: 'left', buttons: 1 }); await sleep(16) } await mouse('mouseReleased', x, y, { button: 'left', buttons: 0, clickCount: 1 }); await sleep(1500) }
      }
      await run(`(()=>{window.__liveScroll=[];const ids=${JSON.stringify(ids)};const last={};const loop=()=>{const D=window.__uctChartDebug||{};for(const id of ids){const h=D[id];if(!h)continue;let ni=null,lr=null;try{ni=h.newestIndex();const v=h.visibleRange();lr=v?[Math.round(v.from*1000)/1000,Math.round(v.to*1000)/1000]:null}catch(e){}const k=ni+'|'+(lr?lr.join(','):'');if(k!==last[id]){last[id]=k;if(window.__liveScroll.length<50000)window.__liveScroll.push([Math.round(performance.now()),id,ni,lr?lr[0]:null,lr?lr[1]:null])}}requestAnimationFrame(loop)};requestAnimationFrame(loop);return true})()`)
      out.acts.liveScroll = { mode: SCROLL, at: await run(`(()=>{const h=(window.__uctChartDebug||{})['flip-chart'];try{const v=h.visibleRange();return {ni:h.newestIndex(),lr:v?[v.from,v.to]:null}}catch(e){return null}})()`) }
    }
    // every long task in the window (the open burst's client cost), its own buffer (the action sampler's LoAF ring keeps 400)
    await run(`(()=>{window.__liveLong=[];try{new PerformanceObserver((l)=>{for(const e of l.getEntries()){if(window.__liveLong.length<20000)window.__liveLong.push({s:Math.round(e.startTime),d:Math.round(e.duration)})}}).observe({type:'longtask'})}catch(e){}return true})()`)
    // (2026-11-30, the owner: how accurately each candle is built and SHOWN) --live-ohlc-ms (500): every chart's SHOWN forming
    // bar and the one before it (the debug handle's renderedTail(2): exactly what the series draws), sampled on a timer, kept
    // only when it changed. renderedTail copies the series (series.data()), so it is never read per frame
    const OHLC_MS = Number(arg('live-ohlc-ms', '500'))
    // --live-probe=0 (2026-11-30): no action sampler, no shown-candle sampler: the page runs with only the stream hook (paint
    // timing then comes from the trace: receive -> the commit of the next frame); pair it with --no-paint-probe=1
    const LIVE_PROBE = arg('live-probe', '1') !== '0'
    if (OHLC_MS > 0 && LIVE_PROBE) await run(`(()=>{window.__liveOhlc=[];const ids=${JSON.stringify(ids)};const last={};clearInterval(window.__liveOhlcT);window.__liveOhlcT=setInterval(()=>{const D=window.__uctChartDebug||{};for(const id of ids){const h=D[id];if(!h||!h.renderedTail)continue;let r=null;try{r=h.renderedTail(2)}catch(e){}const j=JSON.stringify(r);if(j===last[id])continue;last[id]=j;if(window.__liveOhlc.length<60000)window.__liveOhlc.push({t:Math.round(performance.now()),w:Date.now(),id,r})}},${OHLC_MS});return true})()`)
    if (LIVE_PROBE) await run(`window.__act.start(${JSON.stringify({ ids })})`)
    const from = LIVE_PROBE ? await run('window.__act.mark()') : await run('performance.now()')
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
    // (2026-11-30) the window in CHUNKS of --live-chunk-ms (300 s): each its own record (frames, messages, checks, long tasks),
    // so the sampler's 8,000-frame and the hook's 20,000-message buffers start empty each chunk
    const CHUNK = Number(arg('live-chunk-ms', '300000'))
    let cFrom = from, cStart = Date.now(), part = 0
    const flushChunk = async (last) => {
      const got = LIVE_PROBE ? await run(`window.__act.take(${cFrom})`) : { frames: [] }
      const msgs = await run('(window.__liveHook&&window.__liveHook.msgs.splice(0))||null')
      const long = await run('(window.__liveLong||[]).splice(0)')
      const ohlc = await run('(window.__liveOhlc||[]).splice(0)').catch(() => null)
      const scroll = await run('window.__liveScroll?window.__liveScroll.splice(0):null').catch(() => null)
      // --live-shot=1 (2026-11-30, the lead: a conflated chart must show the same highs and lows) the first chart's plot as a
      // PNG at each chunk's end (<out>.live<part>.png), with the series' own high / low over the visible bars beside it
      if (arg('live-shot', '') === '1') {
        try {
          const p = await plot('flip-chart')
          const hl = await run(`(()=>{const h=(window.__uctChartDebug||{})['flip-chart'];try{const v=h.visibleRange();const n=h.newestIndex();const k=Math.max(2,Math.ceil(n-v.from)+1);const tl=h.renderedTail(Math.min(k,5000))||[];const vis=tl.slice(Math.max(0,tl.length-Math.ceil(n-v.from)-1));let hi=-Infinity,lo=Infinity;for(const b of vis){if(b.high!=null){hi=Math.max(hi,b.high);lo=Math.min(lo,b.low)}}return {bars:vis.length,hi,lo,lr:[v.from,v.to]}}catch(e){return null}})()`)
          if (p) { const { data } = await c.send('Page.captureScreenshot', { format: 'png', clip: { x: p.x, y: p.y, width: p.w, height: p.h, scale: 1 } }); writeFileSync(OUT.replace(/\.json$/, '') + `.live${part}.png`, Buffer.from(data, 'base64')) }
          checks.push({ kind: 'shot', part, visibleHiLo: hl })
        } catch (e) { checks.push({ kind: 'shot', part, error: String(e).slice(0, 80) }) }
      }
      let pageProbeNow = null
      try { pageProbeNow = await run('(()=>window.__pp&&window.__pp.take?window.__pp.take():null)()') } catch (e) { pageProbeNow = null }
      acts.push({ i: ai++, kind, sub: `live part ${part} ${Math.round((Date.now() - cStart) / 1000)} s`, from: cFrom, wallStart: cStart, ...got, msgs, checks: checks.splice(0), long, ohlc, ...(scroll ? { scroll } : {}), hooked: msgs != null, ...(pageProbeNow ? { pageProbe: pageProbeNow } : {}) })
      flush()
      part += 1
      if (!last) { cFrom = LIVE_PROBE ? await run('window.__act.mark()') : await run('performance.now()'); cStart = Date.now() }
    }
    // --live-trace-ms=N (2026-11-30, the lead: what sits between the SSE message and the paint) a Chromium trace of N ms of live
    // ticks, from --live-trace-at-ms (60 s) into the window: tasks, V8 samples, user timing, frames, input/latency, scheduler.
    // Beside the record as <out>.actlive.trace.json, with the page clock of its start (`liveTraceAlign`)
    const TRACE_MS = Number(arg('live-trace-ms', '0'))
    const TRACE_AT = Number(arg('live-trace-at-ms', '60000'))
    let traceOn = false, traceDone = TRACE_MS <= 0
    const LIVE_TRACE_CATS = ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'disabled-by-default-devtools.timeline.frame',
      'toplevel', 'v8', 'v8.execute', 'blink.user_timing', 'disabled-by-default-v8.cpu_profiler', 'disabled-by-default-v8.cpu_profiler.hires',
      'v8.gc', 'disabled-by-default-v8.gc', 'latencyInfo', 'scheduler', 'renderer.scheduler', 'cc', 'viz', 'blink', 'loading']
    // --live-heap-ms=N (2026-11-30, the lead: the tail is GC; who allocates?) N ms of allocation SAMPLING (HeapProfiler) from
    // --live-heap-at-ms (60 s) into the window, written beside the record as <out>.liveheap.json (the sampling profile)
    const HEAP_MS = Number(arg('live-heap-ms', '0'))
    const HEAP_AT = Number(arg('live-heap-at-ms', '60000'))
    let heapOn = false, heapDone = HEAP_MS <= 0, heapT = 0
    while (Date.now() - t0 < msEff) {
      await sleep(5000)
      if (!traceDone && !traceOn && Date.now() - t0 >= TRACE_AT) { out.acts.liveTraceAlign = await traceStart(LIVE_TRACE_CATS); out.acts.liveTraceWall = Date.now(); traceOn = true }
      if (traceOn && Date.now() - out.acts.liveTraceWall >= TRACE_MS) { await traceStop('live'); traceOn = false; traceDone = true }
      if (!heapDone && !heapOn && Date.now() - t0 >= HEAP_AT) {
        await c.send('HeapProfiler.enable'); await c.send('HeapProfiler.startSampling', { samplingInterval: 16384, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true })
        heapOn = true; heapT = Date.now(); out.acts.liveHeapAt = heapT
      }
      if (heapOn && Date.now() - heapT >= HEAP_MS) {
        const { profile } = await c.send('HeapProfiler.stopSampling'); heapOn = false; heapDone = true
        writeFileSync(OUT.replace(/\.json$/, '') + '.liveheap.json', JSON.stringify(profile)); out.acts.liveHeapMs = Date.now() - heapT
      }
      if (Date.now() - cStart >= CHUNK && Date.now() - t0 < msEff - 5000) await flushChunk(false)
      // the chart's developing close against the 1m API's forming bar, every 5 s
      checks.push(await run(`(async()=>{const o={t:Math.round(performance.now()),wall:Math.round(Date.now()/1000)};for(const id of ${JSON.stringify(ids)}){const r0=window.__act.read(id);if(!r0)continue;try{const r=await fetch('/api/bars/'+encodeURIComponent(r0.hs)+'?tf=1&bars=2&session=rth',{credentials:'include',cache:'no-store'});const j=await r.json();const a=Array.isArray(j)?j:(j&&(j.bars||j.data||j.candles))||[];const x=(j&&!Array.isArray(j)&&j.developing)||a[a.length-1];o[id]={sym:r0.hs,chart:r0.nb,api:x?[window.__act.tnum(x.t!=null?x.t:x.time),x.c!=null?x.c:x.close]:null,dev:!!(j&&!Array.isArray(j)&&j.developing)}}catch(e){o[id]={error:String(e).slice(0,60)}}}return o})()`))
    }
    if (traceOn) { await traceStop('live'); traceOn = false }
    await flushChunk(true)
    // (2026-11-30) OUR SETTLED BARS for the window, after the last minute has settled (--live-settle-ms, 65 s): the stored 1m and
    // 5m rows /api/bars serves for each charted symbol, beside what the charts showed (a 'live-settled' record; g_live skips it)
    const SETTLE_MS = Number(arg('live-settle-ms', '65000'))
    if (SETTLE_MS > 0) {
      await run('clearInterval(window.__liveOhlcT)').catch(() => {})
      await sleep(SETTLE_MS)
      const settled = await run(`(async()=>{const o={wall:Date.now()};const syms=[...new Set(${JSON.stringify(ids)}.map((id)=>{const r=window.__act.read(id);return r&&r.hs}).filter(Boolean))];for(const s of syms){for(const tf of ['1','5']){try{const r=await fetch('/api/bars/'+encodeURIComponent(s)+'?tf='+tf+'&bars='+(tf==='1'?90:24)+'&session=rth',{credentials:'include',cache:'no-store'});const j=await r.json();const a=Array.isArray(j)?j:(j&&j.bars)||[];o[s+':'+tf]=a.slice(-(tf==='1'?90:24)).map((x)=>[x.t!=null?x.t:x.time,x.o!=null?x.o:x.open,x.h!=null?x.h:x.high,x.l!=null?x.l:x.low,x.c!=null?x.c:x.close,x.v!=null?x.v:x.volume])}catch(e){o[s+':'+tf]={error:String(e).slice(0,60)}}}}return o})()`).catch((e) => ({ error: String(e).slice(0, 80) }))
      acts.push({ i: ai++, kind: 'live-settled', sub: 'settled bars', settled })
      flush()
    }
  } else throw new Error(`unknown act kind ${kind}`)
  }
  await run('window.__act && window.__act.stop()').catch(() => {})
  flush()
  console.log(`${kind}: ${acts.length} actions -> ${out.acts.file}`)
}
