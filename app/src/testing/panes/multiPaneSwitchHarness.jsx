// app/src/testing/panes/multiPaneSwitchHarness.jsx
//
// ⭐⭐ (2026-12-12, plan V1) TIMEFRAME SWITCH SPEED, ONE-PANE AGAINST MULTI-PANE JAVASCRIPT INDICATOR. The owner's firmest
// rule is that a timeframe switch never gets slower. This page mounts the REAL StockChart (real lightweight-charts, the
// real script worker) with ONE JavaScript indicator, `?panes=1` (an RSI and its average in its own pane) or `?panes=2`
// (the same program with the average on the price chart: two parts, one run), and switches D <-> W `?n=` times, timing
// each switch to:
//   * `paint`: the chart's own paint record for the new timeframe (`window.__uctPaints`, what the switch-speed meter reads);
//   * `drawn`: the script's columns for the new timeframe landed (`serverCompute.subscribe`) and two frames later.
// `window.__multiPaneSwitch` holds `{done, panes, paint: [ms], drawn: [ms]}`. Driven by `tools/multi_pane_switch_timing.py`.
//
// ⛔ A PROBE, NOT A FEATURE: no route imports it and `vite build` takes `index.html` alone. It writes nothing: settings are
// an override with a no-op persist, and every non-GET request is refused.
import React, { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import StockChart from '../../components/StockChart'
import { AuthProvider } from '../../context/AuthContext'
import { VoiceProvider } from '../../context/VoiceContext'
import '../../index.css'
import { mergeChartSettings } from '../../components/chart/chartDefaults'
import * as registry from '../../components/chart/engine/nativeRegistry'
import { subscribe as subscribeLanded } from '../../components/chart/engine/serverCompute'
import { loadSandbox, runScript } from '../../components/chart/engine/jsLane/jsSandbox.js'
import { definitionFromScript } from '../../components/chart/builder/authoring/jsScriptAnswer.js'

const realFetch = window.fetch.bind(window)
window.fetch = (input, init) => {
  const method = ((init && init.method) || (input && input.method) || 'GET').toUpperCase()
  if (method !== 'GET') return Promise.resolve(new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }))
  const url = typeof input === 'string' ? input : (input && input.url) || ''
  if (url.includes('/api/')) return Promise.resolve(new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } }))
  return realFetch(input, init)
}

const q = new URLSearchParams(location.search)
const PANES = q.get('panes') === '2' ? 2 : 1
const ROUNDS = Math.max(2, Math.min(60, Number(q.get('n')) || 20))
const SOURCE = `indicator({ name: 'RSI and average', pane: 'own', outputs: {
    rsi: { type: 'line', label: 'RSI', color: '#7E57C2' },
    ma: { type: 'line', label: 'Average', color: '#FF9800'${PANES === 2 ? ", pane: 'price'" : ''} },
  },
  compute(bar) { return { rsi: bar.ta.rsi('close', 14), ma: bar.ta.sma('close', 20) } } })`

function daily(n) {
  const out = []
  let c = 100
  const t0 = Date.UTC(2020, 0, 2) / 1000
  for (let i = 0, d = 0; out.length < n; d++) {
    const t = t0 + d * 86400
    const dow = new Date(t * 1000).getUTCDay()
    if (dow === 0 || dow === 6) continue
    const o = c; c = Math.max(5, c + Math.sin(i / 11) * 1.5 + Math.cos(i / 3.7) * 0.8); i++
    out.push({ t, o, h: Math.max(o, c) + 1, l: Math.min(o, c) - 1, c, v: 1e6 + (i % 17) * 1e4 })
  }
  return out
}
function weekly(rows) {
  const out = []
  for (const r of rows) {
    const wk = Math.floor((r.t / 86400 + 3) / 7)
    const last = out[out.length - 1]
    if (last && last.wk === wk) { last.h = Math.max(last.h, r.h); last.l = Math.min(last.l, r.l); last.c = r.c; last.v += r.v }
    else out.push({ wk, t: r.t, o: r.o, h: r.h, l: r.l, c: r.c, v: r.v })
  }
  return out.map((r) => ({ t: r.t, o: r.o, h: r.h, l: r.l, c: r.c, v: r.v }))
}
const BARS = { D: daily(1500) }
BARS.W = weekly(BARS.D)

const result = { done: false, panes: PANES, rounds: ROUNDS, paint: [], drawn: [], error: null }
window.__multiPaneSwitch = result

const frame = () => new Promise((r) => requestAnimationFrame(() => r(performance.now())))
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

function Harness({ settings }) {
  const [tf, setTf] = useState('D')
  useEffect(() => {
    let alive = true
    let landedAt = null
    const off = subscribeLanded(() => { if (landedAt === null) landedAt = performance.now() })
    ;(async () => {
      try {
        await wait(3000)                                    // the first paint and the first run settle
        for (let i = 0; i < ROUNDS && alive; i++) {
          const next = i % 2 === 0 ? 'W' : 'D'
          const paints = (window.__uctPaints || []).length
          landedAt = null
          const t0 = performance.now()
          setTf(next)
          let paintAt = null
          for (let k = 0; k < 400 && (paintAt === null || landedAt === null); k++) {
            await frame()
            if (paintAt === null) {
              const p = (window.__uctPaints || []).slice(paints).find((x) => x.tf === next && x.bars > 0 && !x.hidden)
              if (p) paintAt = p.at
            }
          }
          await frame(); const drawnAt = await frame()
          if (paintAt !== null) result.paint.push(Math.round((paintAt - t0) * 10) / 10)
          if (landedAt !== null) result.drawn.push(Math.round((drawnAt - t0) * 10) / 10)
          await wait(400)
        }
      } catch (e) { result.error = String((e && e.stack) || e) }
      result.done = true
    })()
    return () => { alive = false; off() }
  }, [])
  return (
    <div style={{ width: 1200, height: 700 }}>
      <StockChart sym="HARN" tf={tf} barsOverride={BARS[tf]} settingsOverride={settings} onSettingsPersist={() => {}}
        volumeSeparatePane blankVolume={false} height={700} />
    </div>
  )
}

;(async () => {
  try {
    const Q = await loadSandbox()
    const meta = runScript(Q, SOURCE, { bars: BARS.D.slice(-300) }).meta
    const def = definitionFromScript({ source: SOURCE, name: 'RSI and average' }, meta, { id: 'u_harness0mp01' })
    const r = registry.installUserDefinitions([def])
    if (r.errors.length) throw new Error(r.errors.join('; '))
    const settings = mergeChartSettings({ indicatorInstances: [{ instanceId: 'mp-harness', defId: def.id, inputs: {}, hidden: false }] })
    createRoot(document.getElementById('root')).render(
      <BrowserRouter>
        <SWRConfig value={{ revalidateOnFocus: false, revalidateOnReconnect: false, dedupingInterval: 8000 }}>
          <AuthProvider><VoiceProvider><Harness settings={settings} /></VoiceProvider></AuthProvider>
        </SWRConfig>
      </BrowserRouter>,
    )
  } catch (e) { result.error = String((e && e.stack) || e); result.done = true }
})()
