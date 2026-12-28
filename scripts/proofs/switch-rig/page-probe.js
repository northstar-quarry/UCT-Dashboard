// THE IN-PAGE HALF OF THE SWEEP. Installed at document start (Page.addScriptToEvaluateOnNewDocument). Read-only on the
// app except in an --inject run. One switch at a time: arm(spec) -> the rig's trusted input -> painted() -> finished().
//
// WHAT IS "SHOWN": window.__uctChartDebug[widget id] is the handle of the chart IN FRONT (a hidden double-buffer layer
// holds none), so a pass on the hidden layer is never counted. A chart has shown a switch in the first animation frame
// whose front handle's drawnSeries() is the target symbol and timeframe with rows. `ms` = that frame's clock - the
// input event's own timeStamp (one refresh, 16.7 ms, is added by the node side: the frame is presented after it).
(() => {
  if (window.top !== window || window.__sweep) return
  const now = () => performance.now()
  const U = (s) => String(s == null ? '' : s).toUpperCase()
  const raf = (fn) => requestAnimationFrame(fn)
  // called from a frame callback: runs in a task of its own right after that frame is produced
  const afterFrame = (fn) => { const c = new MessageChannel(); c.port1.onmessage = () => { c.port1.close(); fn() }; c.port2.postMessage(0) }
  const passes = []
  try {
    const log = window.__uctPaints || (window.__uctPaints = [])
    Object.defineProperty(log, 'push', { configurable: true, writable: true, enumerable: false, value: function (...a) {
      for (const e of a) { try { passes.push({ t: now(), sym: U(e.sym), tf: String(e.tf), mode: e.mode, bars: e.bars }) } catch { /* a measurement only */ } }
      if (passes.length > 900) passes.splice(0, 300)
      return Array.prototype.push.apply(this, a)
    } })
  } catch { /* the pass log is a diagnostic */ }

  // where a chart is: by default the board widget of that id. targets({id: {sel, fiber}}): another element; `fiber`: a
  // chart that registers no id of its own (a terminal panel), whose handle is read from the element's own refs
  let targets = {}
  // (2026-12-13, #5209) a target with a double buffer (the Terminal's chart panel) holds two layers: read the FRONT one,
  // never the hidden one (the panel itself when it has no layers)
  const widget = (id) => { if (!targets[id]) return document.querySelector(`[data-widget-id="${id}"]`)
    const el = document.querySelector(targets[id].sel); return (el && el.querySelector('[data-db-layer="front"]')) || el }
  const fiberOf = new WeakMap()   // element -> handle
  let scannedAt = -1e9, scannedEl = null
  // THE REQUESTS OF A SLOW SWITCH (api.net, read only after the switch is timed). The browser keeps 250 resource entries by
  // default and drops the rest without a word: room for 20,000 here, emptied before every switch (arm), so it only ever
  // holds one; `rtFull` says so if it fills all the same.
  let rtFull = 0
  const longFrames = [], inputs = [], bare = (x) => String(x || '').split('?')[0].split('/').pop()
  try { new PerformanceObserver((l) => { try {
    for (const e of l.getEntries()) longFrames.push({ t: e.startTime, ms: Math.round(e.duration), block: Math.round(e.blockingDuration || 0),
      scripts: (e.scripts || []).map((x) => ({ at: Math.round(x.startTime - e.startTime), ms: Math.round(x.duration), by: bare(x.invoker), fn: x.sourceFunctionName, src: bare(x.sourceURL), pos: x.sourceCharPosition, layout: Math.round(x.forcedStyleAndLayoutDuration || 0) })).filter((x) => x.ms >= 5) })
    if (longFrames.length > 200) longFrames.splice(0, 100)
  } catch { /* a measurement only */ } }).observe({ type: 'long-animation-frame' }) } catch { /* a browser without it */ }
  // wait: how long the input sat behind other work before its handler ran; work: the handlers; total: to the frame
  try { new PerformanceObserver((l) => { try {
    for (const e of l.getEntries()) if (e.name === 'click' || e.name === 'keydown') inputs.push({ t: e.startTime, name: e.name, wait: Math.round(e.processingStart - e.startTime), work: Math.round(e.processingEnd - e.processingStart), total: e.duration })
    if (inputs.length > 200) inputs.splice(0, 100)
  } catch { /* a measurement only */ } }).observe({ type: 'event', durationThreshold: 16 }) } catch { /* a browser without it */ }
  /** the long frames from just before the press to its paint (to the end of the wait, when it never came), and the press itself */
  const around = (me) => { const t0 = me.t0; if (t0 == null) return { long: [], input: null }
    const end = Math.max(t0 + 250, me.painted ?? t0 + me.spec.hang)
    return { long: longFrames.filter((f) => f.t + f.ms >= t0 - 100 && f.t <= end).map((f) => ({ ...f, t: Math.round(f.t - t0) })), input: inputs.find((x) => Math.abs(x.t - t0) < 1) || null } }
  const own = []   // the sweep's own accuracy reads: {u, t}
  try { performance.setResourceTimingBufferSize(20000); performance.addEventListener('resourcetimingbufferfull', () => { rtFull++ }) } catch { /* api.net says what it has */ }
  const front = (id) => {
    const t = targets[id]
    if (!t || !t.fiber) return (window.__uctChartDebug || {})[id] || null
    const el = widget(id); if (!el) return null
    const h = fiberOf.get(el)
    if (h && h.newestIndex() != null) return h
    if (scannedEl === el && now() - scannedAt < 12) return null
    scannedEl = el; scannedAt = now()
    lastHandle = null; prime(id, true)
    if (lastHandle) fiberOf.set(el, lastHandle)
    return lastHandle
  }
  let lastHandle = null
  const rowsOf = (hk) => Number(String(hk || '').split('|')[0]) || 0
  const r2 = (v) => (typeof v === 'number' && isFinite(v) ? Math.round(v * 100) / 100 : null)
  // O(1) reads only: this runs every frame while a switch is watched
  const cheap = (h) => {
    if (!h) return null
    const d = h.drawnSeries(); const v = h.visibleRange(); const ni = h.newestIndex()
    return { sym: d ? U(d.sym) : null, tf: d ? String(d.tf) : null, hk: h.historyKey(), ni,
      fr: v && ni != null ? r2(ni - v.from) : null, tr: v && ni != null ? r2(v.to - ni) : null }
  }

  // ── the drawn series (price and volume), found through the chart's own refs: the hook list that holds THIS debug handle
  const seriesMap = new WeakMap()   // handle -> { candle: ref, vol: ref }
  const isRef = (s) => !!s && typeof s === 'object' && !Array.isArray(s) && 'current' in s && Object.keys(s).length === 1
  const isSeries = (x) => { try { return !!x && typeof x === 'object' && typeof x.seriesType === 'function' && typeof x.data === 'function' } catch { return false } }
  const typeOf = (x) => { try { return String(x.seriesType()) } catch { return '' } }
  // StockChart's own order: candleSeriesRef, then volumeSeriesRef (consecutive hooks). Another ref can hold the candle
  // series too (the next-earnings marker's), so the pair is the one whose second holds a histogram.
  const scanHooks = (f) => {
    let h = f.memoizedState, n = 0, prev = null, pair = null, any = null, handle = null
    const stores = []   // the component's external-store subscriptions (React keeps {value, getSnapshot}): its bars are one
    while (h && typeof h === 'object' && 'next' in h && n++ < 30000) {
      const s = h.memoizedState, q = h.queue
      if (q && typeof q === 'object' && typeof q.getSnapshot === 'function' && 'value' in q) stores.push(q)
      if (isRef(s)) {
        const c = s.current
        if (isSeries(c)) {
          if (!pair && prev && isSeries(prev.current) && typeOf(prev.current) !== 'Histogram' && typeOf(c) === 'Histogram') pair = { candle: prev, vol: s }
          if (!any && /^(Candlestick|Bar|Area|Line)$/.test(typeOf(c))) any = s
        }
        if (c && typeof c === 'object' && typeof c.renderedTail === 'function' && typeof c.drawnSeries === 'function') handle = c
        prev = s
      } else prev = null
      h = h.next
    }
    if (handle) lastHandle = handle
    if (handle && (pair || any)) seriesMap.set(handle, { ...(pair || { candle: any, vol: null }), stores })
  }
  function prime(id, quiet = false) {
    const w = widget(id); if (!w) return 'no widget'
    const k = Object.keys(w).find((x) => x.startsWith('__reactFiber$')); if (!k) return 'no fiber'
    const stack = [w[k].child]; let n = 0
    while (stack.length && n++ < 60000) {
      const f = stack.pop(); if (!f) continue
      if (f.sibling) stack.push(f.sibling)
      if (f.child) stack.push(f.child)
      if (f.tag === 0 || f.tag === 11 || f.tag === 14 || f.tag === 15) { try { scanHooks(f) } catch { /* the next fiber */ } }
    }
    return quiet ? 'scanned' : seriesMap.has(front(id)) ? 'ok' : 'not found'
  }
  const seriesOf = (id) => {
    const h = front(id); if (!h) return null
    let m = seriesMap.get(h)
    if (!m || !isSeries(m.candle.current)) { prime(id); m = seriesMap.get(h) }
    return m && isSeries(m.candle.current) ? { h, candle: m.candle.current, vol: m.vol && isSeries(m.vol.current) ? m.vol.current : null } : { h, candle: null, vol: null }
  }
  /** what the bar store holds for the chart's own key, read and nothing else: {key, verifiedThrough, deviceRows, newestBar, ...},
   *  or {unread: why}. Times are unix seconds (a D/W/M bar's: its date). */
  const storeOf = (id, sym, tf) => {
    try {
      seriesOf(id)   // (primes a chart not met yet)
      const m = seriesMap.get(front(id)); if (!m) return { unread: 'the chart was not found through the page' }
      const seen = []
      for (const q of m.stores || []) {
        const v = q.value; if (!v || typeof v !== 'object' || !('verifiedThrough' in v) || !Array.isArray(v.bars)) continue
        const x = q.getSnapshot() || v; seen.push(x.key)
        if (U(x.sym) !== U(sym) || String(x.tf) !== String(tf)) continue
        const last = x.bars.length ? x.bars[x.bars.length - 1].t : null
        return { key: x.key, verifiedThrough: x.verifiedThrough ?? null, deviceRows: x.deviceRows ?? null, newestBar: last, developing: x.developing ? x.developing.t : null, deviceThrough: x.deviceThrough ?? null, source: x.source ?? null, restSeen: x.restSeen ?? null, deviceExt: x.deviceExt === true, status: x.status ?? null, tailStatus: x.tailStatus ?? null, rows: x.bars.length }
      }
      return { unread: seen.length ? `the chart's store holds ${seen.join(' ')}` : 'no bar store under the chart' }
    } catch (e) { return { unread: String(e && e.message).slice(0, 80) } }
  }
  const close = (b) => (b.close != null ? b.close : b.value)
  const real = (b) => !!b && (b.open != null || b.value != null)
  const tkey = (t) => (t && typeof t === 'object' ? `${t.year}-${String(t.month).padStart(2, '0')}-${String(t.day).padStart(2, '0')}` : t)

  /** the drawn rows the member can see: [[time, o, h, l, c, v]], plus the totals */
  const drawn = (id, withVol) => {
    const s = seriesOf(id); if (!s) return null
    const vr = s.h.visibleRange()
    let rows = null, fallback = false
    if (s.candle) rows = s.candle.data()
    else { rows = s.h.renderedTail(5000) || []; fallback = true }
    const n = rows.length
    let lo = fallback || !vr ? Math.max(0, n - 400) : Math.max(0, Math.ceil(vr.from - 0.5)), hi = fallback || !vr ? n - 1 : Math.min(n - 1, Math.floor(vr.to + 0.5))
    lo = Math.max(lo, hi - 3999)
    const out = []; let realN = 0, oldest = null, newest = null
    for (let i = 0; i < n && oldest == null; i++) if (real(rows[i])) oldest = tkey(rows[i].time)
    for (let i = n - 1; i >= 0 && newest == null; i--) if (real(rows[i])) newest = tkey(rows[i].time)
    let vol = null
    if (withVol && s.vol) { vol = new Map(); const vd = s.vol.data(); for (let i = Math.max(0, vd.length - (n - lo) - 50); i < vd.length; i++) vol.set(tkey(vd[i].time), vd[i].value) }
    for (let i = lo; i <= hi && out.length < 4000; i++) { const b = rows[i]; if (!real(b)) continue; realN++; const t = tkey(b.time); out.push([t, b.open ?? null, b.high ?? null, b.low ?? null, close(b), vol ? (vol.get(t) ?? null) : undefined]) }
    return { rows: n, fromEnd: n - lo, oldest, newest, vis: out, visN: realN, across: vr ? r2(vr.to - vr.from) : null, left: vr ? r2(vr.from) : null, fallback, volRead: !!vol,
      has: (t) => { for (let i = n - 1; i >= 0; i--) { if (!real(rows[i])) continue; const k = tkey(rows[i].time); if (k === t) return true; if (k < t) return false } return false } }
  }

  // ── the state of one switch
  let st = null
  const lastPaint = new Map()   // chart id -> when a switch last painted it
  const waiters = { painted: [], finished: [] }
  const settle = (k, v) => { for (const f of waiters[k].splice(0)) f(v) }
  const api = { gen: Date.now() + Math.floor(Math.random() * 1000), inject: null, version: 2 }
  window.__sweep = api

  const onInput = (e) => {
    if (!st || st.t0 != null || !e.isTrusted) return
    if (e.type === 'click' && (st.spec.kind === 'click' || st.spec.kind === 'tf' || st.spec.kind === 'range')) {
      if (st.spec.kind === 'click') {
        const el = e.target && e.target.closest && e.target.closest('[data-watch-sym],[data-testid^="panel-symbol-"],[data-testid^="terminal-movers-row-"]')
        if (!el) return
        const s = U(el.getAttribute('data-watch-sym') || String(el.getAttribute('data-testid')).replace(/^(panel-symbol-|terminal-movers-row-)/, ''))
        if (s !== st.spec.sym) { st.spec.asked = st.spec.sym; st.spec.sym = s }   // the list moved under the pointer: what was clicked is what is scored
      }
      st.t0 = e.timeStamp
    } else if (e.type === 'keydown' && (((st.spec.kind === 'typed' || st.spec.kind === 'date') && e.key === 'Enter') || (st.spec.kind === 'arrow' && e.key === 'ArrowDown'))) st.t0 = e.timeStamp
  }
  addEventListener('click', onInput, true)
  addEventListener('keydown', onInput, true)

  // A bar [t, o, h, l, c, v] drawn one way and then another: null (the same), 'volume' (only its volume moved, by 1% or more, or
  // the bar came or went), 'volumeSmall' (only its volume, by less), 'invisible'
  // (all four prices the same at 4 decimals, a dollar and up, and the volume READ on both sides and moved by under 1%) or 'changed'
  // (everything else, a volume that could not be read too). lib.mjs changeKind is the same rule; a test holds them together.
  const same4 = (a, b) => a >= 1 && b >= 1 && Math.abs(a - b) < 1e-4 - 1e-9 && Math.round(a * 1e4) === Math.round(b * 1e4)
  // (undefined: the volume could not be read; null: read, and there is no bar)
  const volumeKind = (v, w) => v === undefined || w === undefined || v === w ? null : v == null || w == null ? 'volume' : Math.abs(w - v) * 100 >= Math.abs(v) ? 'volume' : 'volumeSmall'
  const changeKind = (p, b) => {
    const volRead = p[5] != null && b[5] != null
    if (p[1] === b[1] && p[2] === b[2] && p[3] === b[3] && p[4] === b[4]) return volumeKind(p[5], b[5])
    for (let i = 1; i < 5; i++) if (!(p[i] == null && b[i] == null) && !same4(p[i], b[i])) return 'changed'
    return !volRead ? 'changed' : volumeKind(p[5], b[5]) === 'volume' ? 'volume' : 'invisible'
  }
  const NY = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
  const nyWall = () => { const p = {}; for (const x of NY.formatToParts(new Date(Date.now()))) p[x.type] = Number(x.value); return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) / 1000 }
  /** is the bar at chart time `t` still forming at New York wall time `wall`? A day's bar until 20:05, when the last trades are in. */
  const formingAt = (t, tf, wall) => {
    if (typeof t === 'number') return t + Number(tf) * 60 > wall
    const today = new Date(wall * 1000).toISOString().slice(0, 10)
    if (tf === 'W') return Date.parse(t) + 7 * 86400000 > Date.parse(today)
    if (tf === 'M') return t.slice(0, 7) >= today.slice(0, 7)
    return t >= today && Math.floor((wall % 86400) / 60) < 1205
  }
  /** (2026-12-15) when the bar at chart time `t` closes, New York wall seconds (formingAt's own rule: intraday its period's end; D 20:05
   *  of its day; W / M the midnight after its week / month). lib.mjs isSettling is the same idea on unix time. */
  const closeAtWall = (t, tf) => {
    if (typeof t === 'number') return t + Number(tf) * 60
    const d0 = Date.parse(t) / 1000
    if (tf === 'W') return d0 + 7 * 86400
    if (tf === 'M') { const d = new Date(d0 * 1000); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) / 1000 }
    return d0 + 1205 * 60
  }
  /** a CLOSED bar still settling at the first paint `wall`: its close at most `grace` seconds before (a live session's late prints still
   *  land on it). A change of it after the paint is counted apart (`settling`), never staged; an older closed bar stays strict. */
  const settlingAt = (t, tf, wall, grace) => grace > 0 && closeAtWall(t, tf) >= wall - grace
  const snapshot = (c, label) => {
    let d = null
    try { d = drawn(c.id, true) } catch (e) { c.snaps.push({ label, at: Math.round(now() - c.first.t), err: String(e && e.message).slice(0, 80) }); return }
    if (!d) { c.snaps.push({ label, at: Math.round(now() - c.first.t), err: 'no handle' }); return }
    const s = { label, at: Math.round(now() - c.first.t), rows: d.rows, oldest: d.oldest, newest: d.newest, visN: d.visN, from: d.vis.length ? d.vis[0][0] : null, to: d.vis.length ? d.vis[d.vis.length - 1][0] : null, left: d.left, across: d.across }
    if (!c.base) {
      // `form`: what was forming AT THE FIRST PAINT may move, for as long as the chart is watched. `nc`: the newest closed bar drawn
      const wall = nyWall(), form = (t) => formingAt(t, c.tf, wall); let nc = null
      for (let i = d.vis.length - 1; i >= 0 && nc == null; i--) if (!form(d.vis[i][0])) nc = d.vis[i][0]
      // `settle`: a closed bar that closed at most the grace (spec.grace, seconds) before this first paint
      const grace = st && st.spec && st.spec.grace != null ? Number(st.spec.grace) : 300, settle = (t) => !form(t) && settlingAt(t, c.tf, wall, grace)
      s.wall = wall; s.grace = grace
      c.base = { map: new Map(d.vis.map((b) => [b[0], b])), newest: d.newest, from: s.from, to: s.to, form, settle, nc, edge: s.to === d.newest }
    }
    else {
      const B = c.base; let changed = 0, invisible = 0, volStaged = 0, volSmall = 0, inserted = 0, seen = 0, app = 0, settling = 0; const ex = [], exInv = [], chg = [], setl = [], big = { price: null, volume: null }
      for (const b of d.vis) {
        if (b[0] > B.newest) { app++; continue }
        const p = B.map.get(b[0])
        if (!p) { if (b[0] >= B.from && b[0] <= B.to) inserted++; continue }
        seen++
        if (B.form(b[0])) continue   // the forming bar may move: it is live
        const kind = changeKind(p, b); if (!kind) continue
        // a just-closed bar still taking late prints: apart, never staged, left out of the biggest moves
        if ((kind === 'changed' || kind === 'volume') && B.settle(b[0])) { settling++; if (setl.length < 5) setl.push([b[0], p.slice(1, 6), b.slice(1, 6)]); continue }
        if ((kind === 'changed' || kind === 'volume') && chg.length < 40) chg.push([b[0], p.slice(1, 6), b.slice(1, 6)])
        if (kind === 'changed') { changed++; if (ex.length < 2) ex.push([p.slice(0, 6), b.slice(0, 6)]) } else if (kind === 'invisible') { invisible++; if (exInv.length < 2) exInv.push([p.slice(0, 6), b.slice(0, 6)]) } else if (kind === 'volume') volStaged++; else { volSmall++; if (exInv.length < 2) exInv.push([p.slice(0, 6), b.slice(0, 6)]) }
        // the biggest move of a price and of a volume, whatever the kind
        for (let i = 1; i < 5; i++) { const by = p[i] == null || b[i] == null ? 0 : Math.abs(b[i] - p[i]); if (by > 0 && !(big.price && big.price.by >= by)) big.price = { t: b[0], field: 'ohlc'[i - 1], from: p[i], to: b[i], by } }
        if (p[5] != null && b[5] != null) { const by = Math.abs(b[5] - p[5]); if (by > 0 && !(big.volume && big.volume.by >= by)) big.volume = { t: b[0], from: p[5], to: b[5], by } }
      }
      // a bar that was drawn in the first paint and is inside this view but no longer drawn
      let removed = 0
      if (s.from != null) { const cur = new Set(d.vis.map((b) => b[0])); for (const t of B.map.keys()) if (t >= s.from && t <= s.to && !cur.has(t)) removed++ }
      // the newest closed bar of the first paint is in the chart no more; and, with the same number of bars in view, which went
      // off the left, which older ones came in, which closed ones went off the right
      if (B.nc != null && !d.has(B.nc)) s.gone = B.nc
      let left = 0, right = 0, older = 0
      for (const t of B.map.keys()) { if (t < s.from) left++; else if (t > s.to && !B.form(t)) right++ }
      for (const b of d.vis) if (b[0] < B.from) older++
      s.shift = [left, older, right]; s.edge = B.edge
      Object.assign(s, { changed, invisible, volStaged, volSmall, inserted, removed, seen, app, settling }); if (setl.length) s.setl = setl; if (ex.length) s.ex = ex; if (chg.length) s.chg = chg; if (exInv.length) s.exInv = exInv; if (big.price || big.volume) s.big = big
    }
    c.snaps.push(s)
  }

  // ── injections (--inject): break the chart on purpose, so each check is shown to fail
  const undo = []
  const runUndo = () => { for (const f of undo.splice(0)) { try { f() } catch { /* gone with the chart */ } } }
  const doInject = (c) => {
    const mode = api.inject; if (!mode) return
    try {
      const s = seriesOf(c.id)
      if (mode === 'blank') {
        const w = widget(c.id)
        if (api.blankTurn) {
          const r = w.getBoundingClientRect(); const v = document.createElement('div')
          v.style.cssText = `position:fixed;left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;background:#111;z-index:2147483000;pointer-events:none`
          document.body.appendChild(v); undo.push(() => v.remove())
        } else for (const cv of w.querySelectorAll('canvas')) { const o = cv.style.opacity; cv.style.opacity = '0'; undo.push(() => { cv.style.opacity = o }) }
        c.injected = true; return
      }
      if (!s || !s.candle) { c.injected = false; return }
      const full = s.candle.data().slice()
      if (mode === 'staged') { const n = Math.max(8, Math.floor((c.first.s.fr || 60) / 4)); s.candle.setData(full.slice(-n)); c.injected = true; setTimeout(() => { try { s.candle.setData(full) } catch { /* replaced */ } }, 180); return }
      if (mode === 'newest') {
        setTimeout(() => {
          try {
            const t = seriesOf(c.id), all = t.candle.data(), cut = all.slice(0, -12); if (cut.length < 20) { c.injected = false; return }
            const vols = t.vol ? t.vol.data() : null
            t.candle.setData(cut); if (vols) t.vol.setData(vols.filter((x) => tkey(x.time) <= tkey(cut[cut.length - 1].time)))
            c.injected = true
            undo.push(() => { if (t.candle.data() === cut) { t.candle.setData(all); if (vols) t.vol.setData(vols) } })   // (unless the app has drawn over it)
          } catch (e) { c.injected = false; c.injectErr = String(e && e.message).slice(0, 120) }
        }, 100)
        return
      }
      if (mode === 'candle') {
        let i = full.length - 1, k = 0; while (i > 0 && k < 10) { if (real(full[i])) k++; i-- }
        const b = full[i]; if (!real(b) || b.open == null) { c.injected = false; return }
        const x = full.slice(); x[i] = { ...b, close: b.close * 1.01, high: Math.max(b.high, b.close * 1.01) }; s.candle.setData(x); c.injected = true
      }
    } catch (e) { c.injected = false; c.injectErr = String(e && e.message).slice(0, 120) }
  }

  const finish = (status) => {
    if (!st || st.done) return
    st.done = true; st.status = status
    for (const c of st.charts) if (c.first) snapshot(c, 'end')
    settle('painted', status); settle('finished', status)
  }
  const timeMs = (t) => (typeof t === 'number' ? t * 1000 : t && typeof t === 'object' ? Date.UTC(t.year, t.month - 1, t.day) : Date.parse(t))
  const TOL_DAYS = { W: 14, M: 45, D: 7 }
  // (rig design 7, 2026-12-27) A RANGE PRESS HAS PAINTED WHEN ITS VIEW MOVED, never when the store's rows did. Design 6 also took a
  // change of the store's row count (`hk`) as the move: an Origin press pending on a 60m pane while ~50,000 rows of its history
  // arrive under the OLD view (rangeNav 'load', StockChart startIntradayOrigin) was timed and based there, the real move came
  // 100-1,900 ms later and was scored STAGED ("view moved"), with no second picture for the member (one view change): Origin@60 44 of
  // 115 slow and 25 of 189 normal on master's own design-6 rows. fr / tr count from the newest bar, so rows joined on the left move
  // neither. A date jump keeps the row count: its pane is back at the present before every jump and its view must ALSO stand at the
  // date (below), and a date window may replace the series with the view at the same distance from its newest bar.
  const viewMoved = (b, s) => !b || b.fr == null || s.fr == null || Math.abs(s.fr - b.fr) > 1 || Math.abs(s.tr - b.tr) > 1
  // (design 7, review of #6608) rows that arrive under the OLD view of a range press still paint when the member SEES them: the old
  // view had a blank left edge (fr past the oldest bar: older rows fill it), or bars were appended (the count grew, the oldest bar
  // the same). A prepend under a view inside the rows (the Origin artifact above) changes nothing drawn and does not paint.
  const seenUnderOldView = (b, s) => {
    if (!b || s.hk === b.hk) return false
    const [n0, o0] = String(b.hk).split('|'), [n1, o1] = String(s.hk).split('|')
    return (b.fr != null && b.ni != null && b.fr > b.ni + 1) || (o0 === o1 && Number(n1) > Number(n0))
  }
  const viewThere = (c, h, s, view) => {
    const b = c.before
    if (view.kind === 'range') return viewMoved(b, s) || seenUnderOldView(b, s)
    const moved = viewMoved(b, s) || s.hk !== b.hk
    if (!moved) return false
    if (view.kind === 'session') return !b || s.hk !== b.hk
    if (view.kind !== 'date') return true
    const r = h.visibleTimeRange(); const ms = r ? timeMs(r.to) : NaN
    return Math.abs(ms - view.ms) <= (TOL_DAYS[c.tf] || 6) * 86400000
  }
  const tick = () => {
    const me = st; if (!me || me.done) return
    try {
      const t = now(); let all = true
      for (const c of me.charts) {
        const h = front(c.id); const s = cheap(h)
        if (!c.first) {
          if (s && me.t0 != null && s.sym === me.spec.sym && s.tf === c.tf && rowsOf(s.hk) > 0 && (!me.spec.view || viewThere(c, h, s, me.spec.view))) {
            c.first = { t, ms: t - me.t0, s: { ...s, at: 0 } }; c.last = s
            c.prevPaint = lastPaint.get(c.id) ?? null; lastPaint.set(c.id, t)   // (this chart's paint before this one)
            afterFrame(() => { if (st !== me) return; const f1 = front(c.id), s1 = f1 ? cheap(f1) : null; if (s1 && s1.sym === s.sym && s1.tf === s.tf) { c.first.s = { ...s1, at: Math.round(now() - c.first.t) }; c.last = s1 } if (api.inject) doInject(c); snapshot(c, 'first'); c.store = storeOf(c.id, me.spec.sym, c.tf)
              for (const d of [60, 150, 300, 600, 1000, 1500, 2000]) if (d < me.spec.observe) setTimeout(() => { if (st === me && !me.done) snapshot(c, d) }, d) })
          } else all = false
        } else if (s) {
          const L = c.last
          if (s.sym !== L.sym || s.tf !== L.tf || s.hk !== L.hk || s.ni !== L.ni || Math.abs((s.fr ?? 0) - (L.fr ?? 0)) > 0.5 || Math.abs((s.tr ?? 0) - (L.tr ?? 0)) > 0.5) { c.last = s; if (c.log.length < 40) c.log.push({ at: Math.round(t - c.first.t), ...s }) }
        }
      }
      if (all && me.painted == null) { me.painted = t; setTimeout(() => settle('painted', 'painted'), 0) }
      if (me.t0 == null) { if (t - me.armedAt > 6000) return finish('no-input') }
      else if (me.painted == null && t - me.t0 > me.spec.hang) return finish('hang')
      else if (me.painted != null && t - me.painted >= me.spec.observe) return finish('ok')
    } catch (e) { me.probeErr = String(e && e.message).slice(0, 160) }
    raf(tick)
  }

  api.arm = (spec) => {
    runUndo()
    try { window.__uctDateWindow && window.__uctDateWindow.clear && window.__uctDateWindow.clear() } catch { /* (2026-12-13, #5215) a measurement only */ }
    try { performance.clearResourceTimings(); rtFull = 0 } catch { /* as above */ }   // before the input: no part of what is timed
    while (own.length && now() - own[0].t > 60000) own.shift()
    if (st && !st.done) finish('superseded')
    const charts = spec.charts.map((c) => ({ id: c.id, tf: String(c.tf), before: cheap(front(c.id)), first: null, last: null, base: null, log: [], snaps: [] }))
    const S = window.__uctDoubleBuffer
    st = { spec: { observe: 900, hang: 4000, ...spec, sym: U(spec.sym) }, t0: null, armedAt: now(), painted: null, done: false, charts, dec0: S ? S.flips + S.switches : 0 }
    waiters.painted.length = 0; waiters.finished.length = 0
    raf(tick)
    return JSON.stringify(charts.map((c) => [c.id, c.before && c.before.sym, c.before && c.before.tf]))
  }
  api.painted = () => new Promise((r) => { if (!st || st.done || st.painted != null) r(st ? st.status || 'painted' : 'none'); else waiters.painted.push(r) })
  const blankDom = (id) => {
    const w = widget(id); if (!w) return 'no widget'
    const W = w.getBoundingClientRect(); let best = 0
    for (const cv of w.querySelectorAll('canvas')) { const r = cv.getBoundingClientRect(); const a = r.width * r.height; if (a > best && cv.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true })) best = a }
    if (best < 0.2 * W.width * W.height) return 'no visible canvas'
    const h = front(id); if (!h) return 'no chart'
    const v = h.visibleRange(), ni = h.newestIndex()
    if (!v || ni == null) return 'no bars'
    if (ni < v.from) return 'no bar in view'
    return null
  }
  api.finished = () => new Promise((r) => { const done = () => r(JSON.stringify(report())); if (!st || st.done) done(); else waiters.finished.push(done) })
  /** the app's own "nothing to show" note on a chart, in front and about `sym`: {kind, text}, or null. The note is the box the app
   *  puts in the chart's place ([data-render-unavailable]) and one of its own sentences; a ticker's name anywhere else is not one.
   *  kind 'date': no bars at the date the chart is at; 'delisted', 'tf', 'none': none at all. The most exact sentence wins (the box
   *  says "No chart data available for X." above "No 1h bars for X at this date."). */
  const NOTES = [['date', /^No .{1,24} bars for (\S+) at this date\./], ['delisted', /^(\S+) was delisted\b/], ['tf', /^This symbol is not charted on this timeframe\./],
    ['none', /^No .{1,24} bars for (\S+) yet\./], ['none', /^No chart data available for (\S+)\.$/], ['none', /^No price history found for (\S+)\.$/], ['none', /^No (\S+) chart data for the selected dates\.$/]]
  const symKey = (x) => U(x).replace(/\./g, '-')
  const noBars = (w, sym) => {
    if (!w) return null
    let best = null, rank = NOTES.length
    for (const el of w.querySelectorAll('[data-render-unavailable] span')) {
      const text = String(el.textContent || '').replace(/\s+/g, ' ').trim()
      const i = NOTES.findIndex(([, re]) => { const m = re.exec(text); return !!m && (m[1] == null || symKey(m[1]) === symKey(sym)) })
      if (i < 0 || i >= rank || el.closest('[aria-hidden="true"]') || !el.checkVisibility()) continue
      rank = i; best = { kind: NOTES[i][0], text: text.slice(0, 120) }
    }
    return best
  }
  const viewFacts = (f) => {
    const out = { oldestMs: null, rowsNow: null }
    try { const h = f && f.history(); out.oldestMs = h && h.oldest != null ? timeMs(tkey(h.oldest)) : null; out.rowsNow = h ? h.count : null } catch { /* a fact only */ }
    return out
  }
  const saysNoBars = (w, sym) => { try { return noBars(w, sym) } catch { return null } }
  const report = () => {
    const me = st; if (!me) return { status: 'none' }
    const S = window.__uctDoubleBuffer; const made = S ? S.flips + S.switches - me.dec0 : 0
    const t0 = me.t0
    let diag = []
    try { diag = (window.__uctDeviceDiag ? window.__uctDeviceDiag.log() : []).filter((x) => U(x.sym) === me.spec.sym && t0 != null && x.at >= t0 - 60).map((x) => ({ tf: String(x.tf), painted: x.painted, reason: x.reason, why: x.why, pre: x.pre, route: x.route ?? null, gate: x.gate ?? null, outcome: x.outcome ?? null, lag: x.lag ?? null, ops: x.ops ?? null, rt: Array.isArray(x.rt) ? x.rt.map((r) => ({ ...r, at: r.at == null ? null : Math.round(r.at - t0) })) : null, pack: x.pack ?? null, join: x.join ?? null, hold: x.hold ?? null, wait: x.wait ? `${x.wait.on}:${x.wait.ms}` : null, at: Math.round(x.at - t0) })) } catch { /* diagnostics */ }
    const out = { status: me.status || 'unfinished', sym: me.spec.sym, observe: me.spec.observe, asked: me.spec.asked || null, t0, probeErr: me.probeErr || null, gen: api.gen, visible: document.visibilityState,
      ...(() => { try { return around(me) } catch { return { long: [], input: null } } })(),
      dec: S && made > 0 ? S.log.slice(-Math.min(made, 64)).filter((e) => U(e.sym) === me.spec.sym).map((e) => e.why).slice(-4) : [], diag,
      charts: me.charts.map((c) => {
        const p = t0 == null ? null : passes.find((x) => x.sym === me.spec.sym && x.tf === c.tf && x.t >= t0 - 1)
        const w = widget(c.id); const r = w ? w.getBoundingClientRect() : null
        const f = front(c.id)
        return { id: c.id, tf: c.tf, before: c.before, sincePaint: c.prevPaint != null && t0 != null ? Math.round(t0 - c.prevPaint) : null, ms: c.first ? c.first.ms : null, passMs: p ? p.t - t0 : null, first: c.first ? c.first.s : null, fromSource: c.store ? c.store.source ?? null : null, fromExt: c.store && !c.store.unread ? c.store.deviceExt : null, log: c.log, snaps: c.snaps,
          passes: t0 == null ? [] : passes.filter((x) => x.sym === me.spec.sym && x.tf === c.tf && x.t >= t0 - 1).map((x) => [Math.round(x.t - t0), x.mode, x.bars]).slice(0, 12),
          now: f ? cheap(f) : null, msg: saysNoBars(w, me.spec.sym), ...(me.spec.view ? viewFacts(f) : {}), blank: blankDom(c.id), injected: c.injected ?? null, injectErr: c.injectErr || null, rect: r ? [r.left, r.top, r.width, r.height].map(Math.round) : null }
      }) }
    // (2026-12-13) #5215's date-window record (source held/lake/origin and the gate that refused) and #5206's buffer stats
    try { const DW = window.__uctDateWindow; if (DW && Array.isArray(DW.log)) out.dateWindow = DW.log.slice(-20) } catch { /* a measurement only */ }
    try { const DB = window.__uctDoubleBuffer, PR = window.__uctPressRender; out.dbx = { starved: DB ? DB.starvedRetargets ?? null : null, retarget: DB && Array.isArray(DB.retargetLog) ? DB.retargetLog.slice(-4) : null, press: PR ? { ran: PR.ran, skipped: PR.skipped, overBudget: PR.overBudget } : null, board: window.__uctPressBoard ? { big: window.__uctPressBoard.big, busy: window.__uctPressBoard.busy, clickDrop: window.__uctPressBoard.clickDrop ?? null, restQuiet: window.__uctPressBoard.restQuiet ?? null, restMoved: window.__uctPressBoard.restMoved ?? null, restNamed: window.__uctPressBoard.restNamed ?? null, rests: Array.isArray(window.__uctPressBoard.rests) ? window.__uctPressBoard.rests.slice(-6) : null, prep: window.__uctPressBoard.prep ? { steps: window.__uctPressBoard.prep.steps, pressSteps: window.__uctPressBoard.prep.pressSteps, stepMs: window.__uctPressBoard.prep.stepMs, dropped: window.__uctPressBoard.prep.dropped } : null } : null, showSync: (() => { try { return window.hiddenFeedStats ? window.hiddenFeedStats().showSync : null } catch { return null } })(), burst: (() => { try { return window.__uctTypedBurst ? window.__uctTypedBurst.last : null } catch { return null } })() } } catch { /* a measurement only */ }
    return out
  }
  // ── accuracy: the visible drawn bars next to a fresh answer of the same key
  const FIRST = { 1: 960, 5: 1152, 15: 1152, 30: 1120, 60: 1138 }
  api.check = async (charts, sym) => {
    const one = async (c) => {
      const out = { id: c.id, tf: String(c.tf), status: 0 }
      try {
        const on = cheap(front(c.id)), pre = on && on.sym === U(sym) ? drawn(c.id, false) : null; const intr = /^\d+$/.test(out.tf)
        // an intraday bar's chart time is the New York wall clock: any drawn bar outside 09:30-16:00 = the extended view
        out.eth = intr && !!pre && pre.vis.some((b) => { const m = Math.floor((((b[0] % 86400) + 86400) % 86400) / 60); return m < 570 || m >= 960 })
        const lastVis = pre && pre.vis.length ? pre.vis[pre.vis.length - 1][0] : null
        const dated = lastVis != null && lastVis !== pre.newest || (intr && lastVis != null && Date.now() - timeMs(lastVis) > 8 * 86400000)
        out.dated = dated
        let n = intr ? Math.max(FIRST[out.tf] || 1152, Math.min(1199, Math.ceil((pre ? pre.visN : 0) * (out.eth ? 1.1 : 2.7)))) : Math.max(600, Math.min(2000, Math.ceil((pre ? pre.visN : 0) * 1.1) + 20))
        if (dated && !intr && pre) n = Math.min(12500, pre.fromEnd + 30)
        const toDate = dated && intr ? new Date(timeMs(lastVis) + 86400000).toISOString().slice(0, 10) : null
        out.url = `/api/bars/${encodeURIComponent(sym)}?tf=${out.tf}&bars=${n}${intr ? `&session=${out.eth ? 'eth' : 'rth'}` : ''}${toDate ? `&to=${toDate}` : ''}`
        own.push({ u: out.url, t: now() })
        const r = await fetch(out.url, { credentials: 'include', cache: 'no-store' }); out.status = r.status
        const j = await r.json(); const B = Array.isArray(j) ? j : j.bars || []
        out.noData = !!(j && j.no_data) || B.length === 0; out.reason = (j && j.reason) || null; out.forming = j ? j.newest_bar_is_forming ?? null : null
        out.srv = B.map((b) => [b.t ?? b.time, b.o ?? b.open, b.h ?? b.high, b.l ?? b.low, b.c ?? b.close, b.v ?? b.volume ?? null])
        if (api.inject === 'candle') doInject({ id: c.id })
        const d = drawn(c.id, true); const f = cheap(front(c.id))
        out.store = storeOf(c.id, sym, out.tf)   // (at the very moment the bars are read: kept only if they are behind)
        out.drawn = d ? d.vis : null; out.atEdge = !!(d && d.vis.length && d.vis[d.vis.length - 1][0] === d.newest) && !dated; out.fallback = d ? d.fallback : null; out.volRead = d ? d.volRead : false; out.now = f ? [f.sym, f.tf] : null
        out.nowSec = Math.floor(Date.now() / 1000)
      } catch (e) { out.err = String(e && e.message).slice(0, 120) }
      return out
    }
    return JSON.stringify(await Promise.all(charts.map(one)))
  }
  /** every /api/bars and /api/hist request of this page that ended after the key or click (one already on its way then
   *  too), the sweep's own left out. A worker's requests and those not answered yet are not in Resource Timing. */
  api.net = () => {
    const t0 = st ? st.t0 : null, all = performance.getEntriesByType('resource')
    const mine = (e) => own.some((o) => e.name.endsWith(o.u) && e.startTime >= o.t - 2 && e.startTime <= o.t + 250)
    const e = t0 == null ? [] : all.filter((x) => /\/api\/(bars|hist)/.test(x.name) && (x.responseEnd || x.startTime + x.duration) >= t0 && !mine(x))
    return JSON.stringify({ t0, origin: performance.timeOrigin, now: now(), full: rtFull, held: all.length, own, e: e.map((x) => [x.name, x.startTime, x.requestStart, x.responseStart, x.responseEnd, x.transferSize, x.responseStatus ?? null, x.nextHopProtocol || null]) })
  }
  // (a date turn's settle, sweep.mjs settlePage) ms since the end of the page's last long animation frame (none seen: since load)
  api.quietMs = () => Math.round(performance.now() - longFrames.reduce((m, f) => Math.max(m, f.t + f.ms), 0))
  api.changeKind = changeKind   // (the unit test's)
  api.settlingAt = settlingAt   // (the unit test's)
  /** what the server holds of `sym` back in time: {oldestMs: its first day, at: {id: {daily, rows}}}: how many days, and how many
   *  bars of the chart's own timeframe, it has at or before the date `ms`. null: could not be asked. */
  api.past = async (list, sym) => {
    const out = { oldestMs: null, at: {} }, get = async (q) => {
      const u = `/api/bars/${encodeURIComponent(sym)}?${q}`; own.push({ u, t: now() })
      const r = await fetch(u, { credentials: 'include', cache: 'no-store' }); if (r.status !== 200) return null
      const j = await r.json(); return (Array.isArray(j) ? j : j.bars || []).map((b) => b.t ?? b.time).map((t) => (typeof t === 'number' ? (t > 1e11 ? t : t * 1000) : Date.parse(t)))
    }
    let days = null; try { days = await get('tf=D&bars=12500') } catch { days = null }
    if (days && days.length) out.oldestMs = Math.min(...days)
    for (const c of list) {
      const x = out.at[c.id] = { daily: null, rows: null }; if (c.ms == null) continue
      if (days) x.daily = days.filter((t) => t <= c.ms + 43200000).length
      if (!/^\d+$/.test(String(c.tf))) { x.rows = x.daily; continue }
      try { const ts = await get(`tf=${c.tf}&bars=300&session=rth&to=${new Date(c.ms).toISOString().slice(0, 10)}`); if (ts) x.rows = ts.filter((t) => t <= c.ms + 30 * 3600000).length } catch { /* not known */ }
    }
    return JSON.stringify(out)
  }
  /** where each chart's right edge is: [[id, ms or null, timeframe]] */
  api.edges = (ids) => JSON.stringify(ids.map((id) => { const h = front(id); let r = null, d = null; try { r = h && h.visibleTimeRange(); d = h && h.drawnSeries() } catch { /* not known */ } const ms = r && r.to != null ? timeMs(tkey(r.to)) : null; return [id, Number.isFinite(ms) ? ms : null, d ? String(d.tf) : null] }))
  /** the PC's clock against the server's: [[sent, got, the answer's Date header]], in ms */
  api.clock = async () => {
    const out = []
    for (let i = 0; i < 8; i++) { const u = '/api/auth/me', sent = Date.now(); own.push({ u, t: now() }); try { const r = await fetch(u, { credentials: 'include', cache: 'no-store' }), got = Date.now(), d = Date.parse(r.headers.get('date') || ''); if (Number.isFinite(d)) out.push([sent, got, d]) } catch { /* the next one */ } await new Promise((ok) => setTimeout(ok, 270)) }
    return JSON.stringify(out)
  }
  api.live = (id) => { const h = front(id); const b = h && h.newestBar(); return JSON.stringify(b ? [b.time, b.close] : null) }
  api.targets = (t) => { targets = t || {}; return 1 }
  api.up = (ids) => ids.every((id) => { const h = front(id); return !!(h && h.drawnSeries()) })
  api.state = (ids) => JSON.stringify(ids.map((id) => { const h = front(id); const d = h && h.drawnSeries(); return d ? [U(d.sym), String(d.tf)] : null }))
  api.prime = (ids) => JSON.stringify(ids.map((id) => [id, prime(id)]))
  api.cleanup = () => { runUndo(); st = null; return 1 }
  /** remove this browser's saved copy of one ticker at one timeframe (its record and its chunks, nothing else): how many records */
  api.forget = async (sym, tf) => {
    const db = await new Promise((ok, no) => { const r = indexedDB.open('uct_bars_v1'); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error) })
    try {
      const k = `${sym}_${tf}`, at = db.transaction('bars', 'readwrite'), os = at.objectStore('bars')
      const keys = await new Promise((ok, no) => { const r = os.getAllKeys(IDBKeyRange.bound(k, `${k}￿`)); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error) })
      const mine = keys.filter((x) => x === k || String(x).startsWith(`${k}#`) || String(x).startsWith(`${k}@`)); for (const x of mine) os.delete(x)
      await new Promise((ok, no) => { at.oncomplete = () => ok(); at.onerror = () => no(at.error); at.onabort = () => no(at.error) })
      return mine.length
    } finally { db.close() }
  }
  /** which timeframes of each ticker the page's bar cache (IndexedDB) holds: {SYM: ['D', 'W', ...]}, or {err} */
  api.cached = async (syms) => {
    const out = {}
    try {
      if (!(await indexedDB.databases()).some((d) => d.name === 'uct_bars_v1')) return '{}'
      const db = await new Promise((ok, no) => { const r = indexedDB.open('uct_bars_v1'); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error) })
      try {
        const keys = await new Promise((ok, no) => { const r = db.transaction('bars', 'readonly').objectStore('bars').getAllKeys(); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error) })
        const want = new Set(syms)
        for (const k of keys) { const m = /^([A-Z0-9.-]+)_(1|5|15|30|60e?|D|W|M)$/.exec(String(k)); if (m && want.has(m[1])) (out[m[1]] ||= []).push(m[2]) }
      } finally { db.close() }
    } catch (e) { return JSON.stringify({ err: String(e && e.message).slice(0, 80) }) }
    return JSON.stringify(out)
  }
  /** the build of each pack the device holds ({slot: build}, the newest generation marked whole), from its small marker files */
  /** (2026-12-12, rig only) drop the device's M5 'no room' records (ingest.json noRoom / packNoRoom): a refusal on the rig's
   *  own nearly full disk blocks every download for 3 days (engine NO_ROOM_RETRY_MS). Returns what was removed. The page must
   *  be opened again after it (the engine reads ingest.json at open). */
  api.clearNoRoom = async () => {
    try {
      const d = await (await navigator.storage.getDirectory()).getDirectoryHandle('uct-device-store')
      const h = await d.getFileHandle('ingest.json')
      const st = JSON.parse(await (await h.getFile()).text())
      const was = { noRoom: st.noRoom ?? null, packNoRoom: st.packNoRoom ?? null }
      if (!st.noRoom && !st.packNoRoom) return JSON.stringify({ cleared: false, was })
      delete st.noRoom; delete st.packNoRoom
      const w = await h.createWritable(); await w.write(JSON.stringify(st)); await w.close()
      return JSON.stringify({ cleared: true, was })
    } catch (e) { return JSON.stringify({ cleared: false, error: String(e && e.message).slice(0, 120) }) }
  }
  api.packBuilds = async () => {
    const out = {}, gen = {}
    try {
      const d = await (await navigator.storage.getDirectory()).getDirectoryHandle('uct-device-store')
      for await (const [n] of d.entries()) { const m = /^([xey]?[0-9A-Z]+)\.(\d+)\.ok$/.exec(n); if (m && !(gen[m[1]] >= Number(m[2]))) gen[m[1]] = Number(m[2]) }
      for (const k of Object.keys(gen)) { try { out[k] = JSON.parse(await (await (await d.getFileHandle(`${k}.${gen[k]}.ok`)).getFile()).text()).build ?? null } catch { out[k] = null } }
    } catch { /* no store yet */ }
    return JSON.stringify(out)
  }
  /** (2026-12-26, the pack wait) the downloads in progress: {slot: {have, of}} from each partial's marker (`<slot>.<gen>.prog`, the
   *  manifest's byte count) and its pack file's size so far (null when the worker holds it open and it cannot be read) */
  api.packProgress = async () => {
    const out = {}
    try {
      const d = await (await navigator.storage.getDirectory()).getDirectoryHandle('uct-device-store')
      let usage
      for await (const [n] of d.entries()) {
        const m = /^([xey]?[0-9A-Z]+)\.(\d+)\.prog$/.exec(n); if (!m) continue
        let of = null, have = null, open = false
        try { of = JSON.parse(await (await (await d.getFileHandle(n)).getFile()).text()).bytes ?? null } catch { /* unread */ }
        try { have = (await (await d.getFileHandle(`${m[1]}.${m[2]}.pack`)).getFile()).size } catch { open = true /* held open by the worker */ }
        // (round 11, review G2) a pack the worker holds open cannot be sized: the store's usage stands in for its growth
        if (open && usage === undefined) { try { usage = (await navigator.storage.estimate()).usage ?? null } catch { usage = null } }
        out[m[1]] = open ? { have, of, open, usage } : { have, of }
      }
    } catch { /* no store yet */ }
    return JSON.stringify(out)
  }
  /** the server's manifests of tonight's packs: the extended-hours ones and the main ones */
  api.manifests = async () => {
    const get = async (u) => { try { const r = await fetch(u, { credentials: 'include', cache: 'no-store' }); if (r.status !== 200) return { status: r.status }; const j = await r.json(); return { status: 200, session: j.session ?? null, build: j.build ?? null, asof: j.asof ?? null, tfs: Object.fromEntries(Object.entries(j.tfs || {}).map(([k, v]) => [k, { symbols: v.symbols ?? null, bytes: v.bytes ?? null }])) } } catch (e) { return { status: null, error: String(e && e.message).slice(0, 80) } } }
    return JSON.stringify({ eth: await get('/api/seed/v1/eth/latest.json'), main: await get('/api/seed/v1/latest.json') })
  }
  /** the server's extended-hours bars of [sym, tf] at these times (unix seconds): {'SYM_tf': {t: [o, h, l, c, v] or null}}; a chart that
   *  could not be asked is left out */
  api.barsAt = async (list) => {
    const out = {}, q = list.slice()
    const one = async () => { for (let x; (x = q.shift());) { try {
      const u = `/api/bars/${encodeURIComponent(x.sym)}?tf=${x.tf}&bars=1152&session=eth`; own.push({ u, t: now() })
      const r = await fetch(u, { credentials: 'include', cache: 'no-store' }); if (r.status !== 200) continue
      const j = await r.json(), B = Array.isArray(j) ? j : j.bars || []; if (!B.length) continue
      const M = new Map(B.map((b) => { const t = Number(b.t ?? b.time); return [t > 1e11 ? Math.round(t / 1000) : t, [b.o ?? b.open, b.h ?? b.high, b.l ?? b.low, b.c ?? b.close, b.v ?? b.volume ?? null]] }))
      const first = Math.min(...M.keys())
      out[`${x.sym}_${x.tf}`] = Object.fromEntries(x.ts.filter((t) => t >= first).map((t) => [t, M.get(t) ?? null]))
    } catch { /* not known */ } } }
    await Promise.all([one(), one(), one(), one()])
    return JSON.stringify(out)
  }
  /** every symbol the device packs hold: the trailers of the pack files in OPFS (codec.js: blobs | trailer JSON | u64 length | UFFSEED1) */
  api.packSymbols = async () => {
    const out = {}
    try {
      const d = await (await navigator.storage.getDirectory()).getDirectoryHandle('uct-device-store')
      const names = []; for await (const [n] of d.entries()) names.push(n)
      const best = new Map()
      for (const n of names) { const m = /^([xey]?[0-9A-Z]+)\.(\d+)\.pack$/.exec(n); if (!m || !names.includes(`${m[1]}.${m[2]}.ok`)) continue; const b = best.get(m[1]); if (!b || Number(m[2]) > b.gen) best.set(m[1], { gen: Number(m[2]), n }) }
      for (const [slot, b] of best) {
        try {
          const f = await (await d.getFileHandle(b.n)).getFile()
          const tail = new Uint8Array(await f.slice(f.size - 16).arrayBuffer())
          if (new TextDecoder().decode(tail.subarray(8)) !== 'UFFSEED1') { out[slot] = { err: 'magic' }; continue }
          const dv = new DataView(tail.buffer); const len = dv.getUint32(0, true) + dv.getUint32(4, true) * 4294967296
          const tr = JSON.parse(await f.slice(f.size - 16 - len, f.size - 16).text())
          out[slot] = { syms: Object.keys(tr.symbols), build: tr.build }
        } catch (e) { out[slot] = { err: String(e && e.message).slice(0, 80) } }
      }
    } catch (e) { out.err = String(e && e.message).slice(0, 80) }
    return JSON.stringify(out)
  }
  // a page load the sweep asked to be watched (its `reload` surface): armed here, before any of the app's own code
  try { const a = sessionStorage.getItem('sweep.load'); if (a) { sessionStorage.removeItem('sweep.load'); api.arm(JSON.parse(a)); st.t0 = 0 } } catch { /* the sweep finds nothing armed, and says so */ }
})()
