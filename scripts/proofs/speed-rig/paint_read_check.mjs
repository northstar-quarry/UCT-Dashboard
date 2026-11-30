// Self-check of THE PAINTED-STATE READ (paint-probe.js `__paintRead`, interactions.mjs openProbe and actLib): run in Node
// on the page scripts' own source, in a sandbox with a stand-in window, canvases and a chart whose view, like
// lightweight-charts', is applied only at its own rAF draw.
//
// The two traps the read exists to avoid (2026-11-29, the open pass's VISIBLE_CHANGE on every chart, every open):
//   1. a read of the chart's model BEFORE the library's draw: the range set in the same task as the data is still
//      pending, the model shows the library's default view, and no frame ever drew it
//   2. a read keyed on ANY canvas of the widget: the app's overlay canvases draw in their own rAF, before the library's
// Each check is paired with the control that proves it can fail (the old read records the trap's state).
//
//   node scripts/proofs/speed-rig/paint_read_check.mjs [--self-check]
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { OPEN_PROBE_JS, ACT_LIB_SRC, scoreInputStarts } from './interactions.mjs'
import { HIDDEN_LAYER_JS } from './hidden_layer.mjs'

const PAINT_PROBE = readFileSync(new URL('./paint-probe.js', import.meta.url), 'utf8')
let failed = 0
const check = (ok, what) => { if (!ok) { failed++; console.log(`FAILED: ${what}`) } }

function sandbox() {
  let clock = 1000
  const rafQ = []
  const tasks = []
  class MessageChannel {
    constructor() {
      const p1 = { onmessage: null, close() {} }
      this.port1 = p1
      this.port2 = { postMessage: () => tasks.push(() => p1.onmessage && p1.onmessage({})) }
    }
  }
  function Ctx(canvas) { this.canvas = canvas }
  for (const m of ['clearRect', 'fillRect', 'strokeRect', 'fill', 'stroke', 'drawImage', 'fillText', 'putImageData']) Ctx.prototype[m] = function () {}
  const el = (attrs = {}, parent = null) => ({
    attrs, parent, isConnected: true,
    getAttribute(k) { return this.attrs[k] ?? null },
    closest(sel) {
      for (let e = this; e; e = e.parent) {
        for (const s of sel.split(',')) {
          const t = s.trim()
          if (t === '.tv-lightweight-charts' && e.attrs.class === 'tv-lightweight-charts') return e
          if (t === '[inert]' && e.attrs.inert) return e
          if (t === '[data-widget-id]' && e.attrs['data-widget-id']) return e
          if (t === '[data-testid="chart-modal"]' && e.attrs['data-testid'] === 'chart-modal') return e
        }
      }
      return null
    },
    getBoundingClientRect() { return { x: 0, y: 0, width: this.attrs.w ?? 800, height: this.attrs.h ?? 400 } },
  })
  const win = {
    MessageChannel, performance: { now: () => clock }, CanvasRenderingContext2D: Ctx,
    CSS: { escape: (s) => s }, JSON, Object, Math, Date, Map, Set, WeakMap, Number, String, Array,
    document: { querySelectorAll: () => [], querySelector: () => null },
  }
  win.window = win
  win.top = win
  win.requestAnimationFrame = (cb) => { rafQ.push(cb); return rafQ.length }
  vm.createContext(win)
  vm.runInContext(HIDDEN_LAYER_JS, win)   // the rig installs the one hidden-layer test at document start (hidden_layer.mjs)
  // one frame: every rAF callback queued before it (in order), then the tasks the frame posted
  const frame = () => {
    clock += 16
    const cbs = rafQ.splice(0)
    for (const cb of cbs) cb(clock)
    for (const t of tasks.splice(0)) t()
  }
  return { win, el, Ctx, frame, run: (src) => vm.runInContext(src, win), tick: (ms) => { clock += ms } }
}

// a chart like lightweight-charts: setData shows at once in the model; a range is applied at the library's own draw
function chartIn(S, widget, { inert = false } = {}) {
  const w = S.el({ 'data-widget-id': widget, inert })
  const root = S.el({ class: 'tv-lightweight-charts' }, w)
  const canvas = S.el({}, root)
  const ctx = new S.Ctx(canvas)
  const overlay = new S.Ctx(S.el({}, w))   // an app overlay canvas in the same widget (drawings, legend ink)
  const m = { lr: null, pending: null, ni: null, drawPlanned: false }
  const draw = () => { m.drawPlanned = false; if (m.pending) { m.lr = m.pending; m.pending = null } ctx.fillRect() }
  const plan = () => { if (!m.drawPlanned) { m.drawPlanned = true; S.win.requestAnimationFrame(draw) } }
  const api = {
    setData(n) { m.ni = n - 1; m.lr = [n - 66.67 + 6, n - 1 + 6]; plan() },   // the library's default view: barSpacing 6, rightOffset 6
    setRange(r) { m.pending = r; plan() },
    overlayDraw() { S.win.requestAnimationFrame(() => overlay.fillRect()) },
  }
  const handle = {
    visibleRange: () => (m.lr ? { from: m.lr[0], to: m.lr[1] } : null), newestBar: () => (m.ni == null ? null : { time: 1795000000, close: 10 }),
    newestIndex: () => m.ni, visibleTimeRange: () => null, priceToY: () => 100,
  }
  S.win.__uctChartDebug = S.win.__uctChartDebug || {}
  S.win.__uctChartDebug[widget] = handle
  return api
}

function openRun({ withPaintProbe }) {
  const S = sandbox()
  S.run(OPEN_PROBE_JS)
  if (withPaintProbe) S.run(PAINT_PROBE)
  // the open probe registered its rAF first (document start); the app then registers an overlay draw before the chart's
  S.frame()
  const c = chartIn(S, 'flip-chart')
  c.overlayDraw()
  c.setData(2453)
  c.setRange([2063, 2488.14])   // the same task as the data (updateChart's first-load frame)
  S.frame()
  S.frame()
  return S.win.__openProbe.frames.map((f) => f.c['flip-chart']).filter(Boolean)
}

export function selfCheck() {
  // ── trap 1: the open probe never records the model's pending state ──
  const painted = openRun({ withPaintProbe: true })
  check(painted.length >= 1, 'the open probe recorded no painted state')
  check(painted.every((o) => o.lr && o.lr[0] === 2063), `a state no frame drew was recorded: ${JSON.stringify(painted.map((o) => o.lr))}`)
  check(painted.every((o) => typeof o.pt === 'number'), 'a painted state has no paint time')
  // control: without the paint probe the read is live, and it DOES see the undrawn default view (marked unpainted)
  const live = openRun({ withPaintProbe: false })
  check(live.some((o) => o.lr && o.lr[0] !== 2063 && o.pt === null), `control: the live read never saw the pending state (${JSON.stringify(live.map((o) => [o.lr, o.pt]))}): this check cannot fail`)

  // ── trap 2: an overlay canvas's draw is never a chart paint ──
  {
    const S = sandbox()
    S.run(PAINT_PROBE)
    const reads = []
    S.win.__paintRead = (w, at) => reads.push([w, at])
    const c = chartIn(S, 'flip-chart')
    c.overlayDraw()
    S.frame()
    check(reads.length === 0, `an overlay canvas draw called the paint read: ${JSON.stringify(reads)}`)
    c.setData(100)
    S.frame()
    check(reads.length === 1 && reads[0][0] === 'flip-chart', `the library's draw did not call the paint read once: ${JSON.stringify(reads)}`)
    // a chart on a hidden (inert) layer is not on screen: its draws are not paints of what the member sees
    const S2 = sandbox()
    S2.run(PAINT_PROBE)
    const r2 = []
    S2.win.__paintRead = (w) => r2.push(w)
    chartIn(S2, 'flip-chart', { inert: true }).setData(100)
    S2.frame()
    check(r2.length === 0, 'an inert layer\'s draw called the paint read')
  }
  // ── the read sees the state the draw applied (it runs AFTER the callback that drew) ──
  {
    const S = sandbox()
    S.run(PAINT_PROBE)
    const seen = []
    S.win.__paintRead = (w) => seen.push(S.win.__uctChartDebug[w].visibleRange().from)
    const c = chartIn(S, 'flip-chart')
    c.setData(2453)
    c.setRange([2063, 2488.14])
    S.frame()
    check(seen.length === 1 && seen[0] === 2063, `the paint read did not see the drawn range: ${JSON.stringify(seen)}`)
  }
  // (2026-11-29, E1 #3295 S6) A LAYER SWAP WITH NO REPAINT: the debug handle moves to an already-drawn chart and nothing
  // draws. A.read must return the NEW handle's state, stamped (swap: 1), at the next read; with no swap it must keep
  // returning the painted snapshot unchanged. (Control: the pre-fix read keeps the old snapshot, so the case can fail.)
  {
    const mk = (from, close) => ({ visibleRange: () => ({ from, to: from + 100 }), newestBar: () => ({ time: 1000, close }), newestIndex: () => from + 99, visibleTimeRange: () => ({ from: 1, to: 2 }), priceToY: (p) => p })
    const runLib = (src) => {
      const win = {
        performance: { now: () => 5000 }, CSS: { escape: (s) => s }, JSON, Object, Math, Date, Map, Set, Number, String, Array,
        addEventListener() {}, requestAnimationFrame() { return 1 }, __inHidden: () => false, __paintProbe: { paints: [] },
        document: { addEventListener() {}, querySelectorAll: () => [], querySelector: () => null, visibilityState: 'visible' },
      }
      win.window = win
      vm.createContext(win)
      vm.runInContext(`(${src})(false, false)`, win)
      return win
    }
    for (const [label, src, fixed] of [['the probe', ACT_LIB_SRC, true], ['control: the probe without the swap read', ACT_LIB_SRC.replace('if (p && A.paintedH[id] && A.paintedH[id] !== h)', 'if (false)'), false]]) {
      const W = runLib(src)
      const oldH = mk(10, 50), newH = mk(400, 77)
      W.__uctChartDebug = { 'flip-chart': oldH }
      W.__act.on = true
      W.__paintRead('flip-chart', 4000)        // the old front painted: its snapshot
      const a = W.__act.read('flip-chart')
      check(a.lr[0] === 10 && a.pt === 4000 && !a.swap, `${label}: the painted snapshot was not read`)
      const a2 = W.__act.read('flip-chart')
      check(a2.lr[0] === 10 && a2.pt === 4000 && !a2.swap, `${label}: an unswapped read changed`)
      W.__uctChartDebug['flip-chart'] = newH     // the swap: no paint
      const b = W.__act.read('flip-chart')
      if (fixed) check(b.lr[0] === 400 && b.nb[1] === 77 && b.swap === 1 && b.pt === 5000, `the probe: a swap with no repaint read ${JSON.stringify(b)}`)
      else check(b.lr[0] === 10, 'control: the pre-fix read did not keep the old snapshot (the case cannot fail)')
    }
  }
  // (2026-11-30) THE SCORE ROW'S INPUT TIME: a click row starts at its pointerdown, never at the rig's mouseMoved before it
  {
    const rows = (rule) => {
      // clickAt's trusted events in order: the move's pointermove, then pointerdown, then (pointerup, click: not listened)
      const t0 = (cont) => { for (const [ty, t] of [['pointermove', 100], ['pointerdown', 118], ['keydown', 130]]) if (rule(ty, cont)) return t; return null }
      return { click: t0(false), hover: t0(true), wheel: rule('wheel', false), key: rule('keydown', false) }
    }
    const ok = (r) => r.click === 118 && r.hover === 100 && r.wheel === false && r.key === true
    check(ok(rows(scoreInputStarts)), `score rows: a click row must start at its pointerdown, a continuous row at its first event: ${JSON.stringify(rows(scoreInputStarts))}`)
    check(!ok(rows(() => true)), 'control: the old rule (any listened event starts a row) passed the check (the case cannot fail)')
    // and the page's listener is the rule's (SC_JS injects it): the source still gates t0 on it
    const src = readFileSync(new URL('./interactions.mjs', import.meta.url), 'utf8')
    check(src.includes('const __st=${scoreInputStarts.toString()};') && src.includes('if(C&&C.t0==null&&__st(ty,C.cont))C.t0='), "score rows: SC_JS no longer gates a row's t0 on scoreInputStarts")
  }
  console.log(failed ? `paint_read_check: ${failed} FAILED` : 'paint_read_check self-check: ok (pending-state read, overlay canvas, inert layer, post-draw read, live control, score row input time)')
  return failed ? 1 : 0
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/').replace(/^\//, '')}` || process.argv[1]?.endsWith('paint_read_check.mjs')) process.exit(selfCheck())
