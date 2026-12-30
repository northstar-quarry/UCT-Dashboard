// app/src/testing/rangePress/rangePressHarness.jsx
//
// ⭐ (2026-12-26) RANGE PRESS TO PAINT, ON A PRODUCTION BUILD. Mounts the REAL StockChart (real lightweight-charts, the real
// render window) on synthetic bars, the range bar shown, and records what each frame after a range press DREW: the
// canvas draw calls of the chart's candles per animation frame, timed from the press's own input event (`timeStamp`).
// The driver (tools/range_press_timing.py) moves a real mouse onto a range button, rests, presses, and reads
// `window.__rangePress.presses`: [{ val, t0, frames: [{ k, at, calls }] }] (k = frames after the press; at = ms from the
// press to the end of that frame's chart draw; calls = fillRect calls in it). `seen`: the speed rig's own reading of the
// same press (scripts/proofs/switch-rig/page-probe.js): the first animation frame whose callback, run ahead of the chart's,
// reads the chart's visible range moved (`__uctChartDebug.main.visibleRange()`), as { k, at } (at + 16.7 is the rig's ms).
//
// ⛔ A PROBE, NOT A FEATURE: no route imports it, and the app's `vite build` takes `index.html` alone (this page is built
// only by vite.config.rangepress.mjs). It writes nothing: settings are an override with a no-op persist, and every
// request to /api is answered 404 here, never sent.
import React from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import StockChart from '../../components/StockChart'
import { AuthProvider } from '../../context/AuthContext'
import { VoiceProvider } from '../../context/VoiceContext'
import '../../index.css'
import { mergeChartSettings } from '../../components/chart/chartDefaults'

const realFetch = window.fetch.bind(window)
window.fetch = (input, init) => {
  const url = typeof input === 'string' ? input : (input && input.url) || ''
  if (url.includes('/api/')) return Promise.resolve(new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } }))
  return realFetch(input, init)
}

const q = new URLSearchParams(location.search)
const TF = q.get('tf') || '5'
const DAYS = Math.max(20, Math.min(3000, Number(q.get('days')) || 520))

/** RTH 5m/15m/60m bars (t in seconds), or D bars ('YYYY-MM-DD'): a smooth walk, deterministic. */
function makeBars(tf, days) {
  const out = []
  let c = 100
  const step = tf === 'D' ? 0 : Number(tf) * 60
  const t0 = Date.UTC(2019, 0, 2) / 1000
  let i = 0
  for (let d = 0, n = 0; n < days; d++) {
    const day = t0 + d * 86400
    const dow = new Date(day * 1000).getUTCDay()
    if (dow === 0 || dow === 6) continue
    n++
    const slots = step ? Math.floor(390 * 60 / step) : 1
    for (let s = 0; s < slots; s++, i++) {
      const o = c
      c = Math.max(5, c + Math.sin(i / 37) * 0.6 + Math.cos(i / 5.3) * 0.4)
      const bar = { o, h: Math.max(o, c) + 0.3, l: Math.min(o, c) - 0.3, c, v: 1e5 + (i % 23) * 1e3 }
      bar.t = step ? day + 14.5 * 3600 + s * step : new Date(day * 1000).toISOString().slice(0, 10)
      out.push(bar)
    }
  }
  return out
}
const BARS = makeBars(TF, DAYS)
// (2026-12-27, the click cost of #6581) `?switch=1`: two tickers on the same bars' times, other prices, and a button per
// ticker beside the chart (`data-switch`): a press of one is a ticker switch, timed as a range press is (`val` 'sw:SYM').
const SWITCH = q.get('switch') === '1'
const BARS2 = SWITCH ? BARS.map((b, i) => { const k = 1.7 + Math.sin(i / 211) * 0.05; return { ...b, o: b.o * k, h: b.h * k, l: b.l * k, c: b.c * k } }) : null

// ── the instrument: draw calls per animation frame, from the press ──
const rec = { ready: false, bars: BARS.length, presses: [] }
window.__rangePress = rec
let cur = null          // the press being recorded
let frame = 0           // animation frames since that press
let drawn = { calls: 0, at: 0 }
let handlerFrom = 0     // when this press's click reached the page (see the bubble listener below)
const _fillRect = CanvasRenderingContext2D.prototype.fillRect
CanvasRenderingContext2D.prototype.fillRect = function (...a) {
  if (cur) { drawn.calls++; drawn.at = performance.now() }
  return _fillRect.apply(this, a)
}
const viewNow = () => { try { const r = window.__uctChartDebug?.main?.visibleRange?.(); return r ? `${r.from.toFixed(2)}:${r.to.toFixed(2)}` : null } catch { return null } }
const tick = () => {
  if (cur && !cur.seen && cur.before != null && viewNow() !== cur.before) cur.seen = { k: frame + 1, at: Math.round((performance.now() - cur.t0) * 10) / 10 }
  if (cur) {
    if (drawn.calls) cur.frames.push({ k: frame, at: Math.round((drawn.at - cur.t0) * 10) / 10, calls: drawn.calls })
    drawn = { calls: 0, at: 0 }
    frame++
    if (performance.now() - cur.t0 > 1500) cur = null
  }
  requestAnimationFrame(tick)
}
requestAnimationFrame(tick)
// the long animation frames over each press (what the main thread ran between the input and the draw)
try {
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      const pr = rec.presses.find((x) => e.startTime + e.duration >= x.t0 && e.startTime <= x.t0 + 1500)
      if (!pr) continue
      ;(pr.loaf = pr.loaf || []).push({ start: Math.round(e.startTime - pr.t0), dur: Math.round(e.duration), render: Math.round(e.renderStart - pr.t0),
        block: Math.round(e.blockingDuration), scripts: (e.scripts || []).map((x) => ({ inv: `${x.invokerType}:${x.invoker}`.slice(0, 80), src: `${x.sourceFunctionName || ''}@${(x.sourceURL || '').split('/').pop()}:${x.sourceCharPosition}`, dur: Math.round(x.duration), start: Math.round(x.startTime - pr.t0) })) })
    }
  }).observe({ type: 'long-animation-frame', buffered: false })
} catch { /* no LoAF */ }
document.addEventListener('click', (e) => {
  const b = e.target && e.target.closest && (e.target.closest('[data-chrome="chart-range"] button') || e.target.closest('[data-switch]'))
  if (!b) return
  // (the frame this click lands in counts as frame 0 at the next tick)
  cur = { val: b.dataset.switch ? `sw:${b.dataset.switch}` : b.textContent, t0: e.timeStamp, frames: [], handlerMs: 0, before: viewNow(), seen: null }
  drawn = { calls: 0, at: 0 }
  frame = 0
  rec.presses.push(cur)
  handlerFrom = performance.now()
}, true)
// (2026-12-28) THE HANDLER'S OWN MS: from the capture listener above to the bubble listener here, which runs after React's root
// listener AND the microtasks behind it (React renders a click's update there). A microtask queued in the capture listener
// ran before React's listener did, so every press read 0.
window.addEventListener('click', () => { if (cur && handlerFrom) { cur.handlerMs = Math.round((performance.now() - handlerFrom) * 10) / 10; handlerFrom = 0 } })

const settings = mergeChartSettings({})
function Harness() {
  const [sym, setSym] = React.useState('HARN')
  return (
    <div style={{ display: 'flex' }}>
      <div style={{ width: 1200, height: 700 }}>
        <StockChart sym={sym} tf={TF} barsOverride={sym === 'HARN' ? BARS : BARS2} settingsOverride={settings} onSettingsPersist={() => {}}
          showRangeSelector volumeSeparatePane blankVolume={false} height={700} />
      </div>
      {SWITCH && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 8 }}>
          {['HARN', 'HAR2'].map((x) => <button key={x} type="button" data-switch={x} onClick={() => setSym(x)}>{x}</button>)}
        </div>
      )}
    </div>
  )
}
createRoot(document.getElementById('root')).render(
  <BrowserRouter>
    <SWRConfig value={{ revalidateOnFocus: false, revalidateOnReconnect: false, dedupingInterval: 8000 }}>
      <AuthProvider><VoiceProvider><Harness /></VoiceProvider></AuthProvider>
    </SWRConfig>
  </BrowserRouter>,
)
setTimeout(() => { rec.ready = true }, 2500)
