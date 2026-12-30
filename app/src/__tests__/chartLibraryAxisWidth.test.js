// app/src/__tests__/chartLibraryAxisWidth.test.js
//
// ⭐ (2026-12-29) A WIDER PRICE AXIS IS LAID OUT IN THE DRAW THAT WIDENS IT, on the production build members run (the edit of that
// name in scripts/chartLibraryPatch.mjs). A range press on 5m whose volume labels gain a digit (12.35K -> 123.46K) needs a wider
// axis, so a narrower plot. The library drew the new view at the old width and laid the chart out again a frame later with
// no range to apply: the bars kept their width and the left edge moved (BC, ERNA: 0.86% of the view, ~50 ms after the paint).
//   W0 NON-VACUITY, the shipped build: the axis does widen, a frame after the range was drawn, and the view is then not the one asked
//   W1 (red without the edit) queued (setVisibleLogicalRange): the first frame has the final width AND the range asked
//   W2 (red without the edit) applied in the call (setVisibleLogicalRangeNow, a range button): the same
//   W3 the way a press right after a ticker click goes: options, older rows and the range in one task: the same
//   W4 CONTROL labels no longer than before: the same frames, and every drawing call the same, with and without the edit
//   W5 a tick that lengthens a label: one frame, the newest bar where it was
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { loadChartLibraryBuilds, stubCanvasForChartLibrary } from '../testing/chartLibraryBuilds.js'
import { PATCHES } from '../../scripts/chartLibraryPatch.mjs'

const W = 780, H = 500, N = 6000
let libs, log = null
const queue = []
beforeAll(async () => {
  stubCanvasForChartLibrary(W, H)
  const ctx = new Proxy({}, {
    get: (_t, k) => {
      if (k === 'canvas') return { width: W, height: H }
      if (k === 'measureText') return (t) => ({ width: 6.6 * String(t).length, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 })
      if (k === 'createLinearGradient') return () => ({ addColorStop() {} })
      if (k === 'getImageData') return () => ({ data: new Uint8ClampedArray(4) })
      if (k === 'save' || k === 'restore') return () => {}   // (measuring a label saves and restores too: not a drawing)
      return (...a) => { if (log) log.push(`${String(k)}(${a.map((x) => (typeof x === 'number' ? Math.round(x * 100) / 100 : typeof x === 'string' ? x : '')).join(',')})`) }
    },
    set: () => true,
  })
  HTMLCanvasElement.prototype.getContext = () => ctx
  window.requestAnimationFrame = (cb) => { queue.push(cb); return queue.length }
  window.cancelAnimationFrame = () => {}
  libs = await loadChartLibraryBuilds()
})
afterEach(() => { document.body.innerHTML = ''; queue.length = 0 })

const vol = (v) => { const t = (x, s) => x.toFixed(2).replace(/\.?0+$/, '') + s; return v >= 1e6 ? t(v / 1e6, 'M') : v >= 1e3 ? t(v / 1e3, 'K') : String(Math.round(v)) }
/** 5m rows: the newest 300 trade up to `now` shares a bar, the older ones up to `then`. */
function rows(now, then) {
  const c = [], v = []
  for (let i = 0; i < N; i++) {
    const t = 1_700_000_000 + i * 300, p = 72 + Math.sin(i / 90) * 4
    c.push({ time: t, open: p - 0.1, high: p + 0.2, low: p - 0.2, close: p })
    v.push({ time: t, value: 500 + ((i * 7919) % (i > N - 300 ? now : then)) })
  }
  return { c, v }
}
const frame = () => { const q = queue.splice(0); for (const cb of q) cb(0); return q.length }
/** The candles over a volume pane of its own, drawn at the newest 80 bars; `held` rows of them at first. */
function chart(L, { now = 9000, then = 300000, held = N } = {}) {
  const el = document.createElement('div'); document.body.appendChild(el)
  const ch = L.createChart(el, { width: W, height: H, timeScale: { minBarSpacing: 0.05, enableConflation: true }, layout: { attributionLogo: false } })
  const d = rows(now, then)
  const s = ch.addSeries(L.CandlestickSeries, {}), v = ch.addSeries(L.HistogramSeries, { priceFormat: { type: 'custom', formatter: vol, minMove: 1 } }, 1)
  s.setData(d.c.slice(-held)); v.setData(d.v.slice(-held))
  ch.timeScale().setVisibleLogicalRange({ from: held - 78, to: held + 3 })
  for (let i = 0; i < 6 && queue.length; i++) frame()
  const seen = () => { const r = ch.timeScale().getVisibleLogicalRange(); return { axis: ch.priceScale('right').width(), from: Math.round(r.from * 100) / 100, to: Math.round(r.to * 100) / 100 } }
  return { ch, s, v, d, ts: ch.timeScale(), seen }
}
const ASK = { from: N - 1 - 4971.54, to: N - 1 + 261.66 }
const ASKED = { from: Math.round(ASK.from * 100) / 100, to: Math.round(ASK.to * 100) / 100 }
/** What each frame leaves on screen, until nothing more is asked. */
function frames(k) { const out = []; for (let i = 0; i < 8 && queue.length; i++) { frame(); out.push(k.seen()) } return out }

describe('a view whose labels are longer', () => {
  it('W0 the shipped build widens the axis a frame late, and the view is then not the one asked', () => {
    const k = chart(libs.shipped), before = k.seen().axis
    k.ts.setVisibleLogicalRange(ASK)
    const f = frames(k)
    expect(f[0], 'the range asked, at the old width').toEqual({ axis: before, ...ASKED })
    expect(f.at(-1).axis, 'the axis widened').toBeGreaterThan(before)
    expect(f.at(-1).to).toBe(ASKED.to)
    expect(f.at(-1).from, 'the left edge moved').toBeGreaterThan(ASKED.from + 10)
  })

  const ways = [
    ['W1 queued', (k) => k.ts.setVisibleLogicalRange(ASK), N],
    ['W2 applied in the call', (k) => k.ts.setVisibleLogicalRangeNow(ASK), N],
    ['W3 options, older rows and the range in one task', (k) => {
      k.ch.applyOptions({ grid: { vertLines: { visible: false } } })
      k.s.setData(k.d.c); k.v.setData(k.d.v)
      k.ts.setVisibleLogicalRange({ from: N - 78, to: N + 3 })
      k.ts.setVisibleLogicalRangeNow(ASK)
    }, 1000],
  ]
  it.each(ways)('%s: the first frame has the final width and the range asked', (_n, press, held) => {
    const k = chart(libs.patched, { held }), before = k.seen().axis
    press(k)
    const f = frames(k)
    expect(f.at(-1).axis, 'NON-VACUITY: the axis widened').toBeGreaterThan(before)
    expect(f[0], 'the first frame').toEqual({ axis: f.at(-1).axis, ...ASKED })
    for (const x of f) expect(x).toEqual(f[0])
    k.ch.applyOptions({ grid: { horzLines: { visible: false } } })   // a later pass that sets an option: a whole layout
    for (const x of frames(k)) expect(x, 'a later layout moves nothing').toEqual(f[0])
  })

  it('W4 CONTROL labels no longer than before: the same frames and the same drawing, with and without the edit', () => {
    const run = (L, way) => {
      const k = chart(L, { now: 9000, then: 9000 }), before = k.seen().axis
      log = []
      way(k)
      const f = frames(k), calls = log
      log = null
      expect(f.at(-1).axis, 'NON-VACUITY: the same width').toBe(before)
      return { f, n: calls.length, calls: calls.join(';') }
    }
    const way = (k) => k.ts.setVisibleLogicalRange(ASK)
    const a = run(without, way), b = run(libs.patched, way)
    expect(b.f).toEqual(a.f)
    expect(b.n).toBeGreaterThan(1000)
    const x = a.calls.split(';'), y = b.calls.split(';'), at = x.findIndex((c, i) => c !== y[i])
    expect(b.calls === a.calls, `drawn call for call the same: ${x.length} / ${y.length} calls, first difference at ${at}: ${x.slice(at, at + 3)} / ${y.slice(at, at + 3)}`).toBe(true)
  })

  it('W5 a tick that lengthens a label: the first frame is the last one, the newest bar where it was', () => {
    const k = chart(libs.patched), before = k.seen()
    k.v.update({ time: k.d.v.at(-1).time, value: 987654 })
    const f = frames(k)
    expect(f.at(-1).axis, 'NON-VACUITY: the axis widened').toBeGreaterThan(before.axis)
    expect(f.at(-1).to).toBe(before.to)
    for (const x of f) expect(x).toEqual(f[0])
  })
})

let without
beforeAll(async () => {
  const canvas = await import('fancy-canvas')
  const { patchLightweightCharts } = await import('../../scripts/chartLibraryPatch.mjs')
  const src = readFileSync(path.resolve(process.cwd(), 'node_modules/lightweight-charts/dist/lightweight-charts.production.mjs'), 'utf8')
  const name = 'a wider price axis is laid out in the draw that widens it'
  expect(PATCHES.some((p) => p.name === name)).toBe(true)
  const code = patchLightweightCharts(src, [name])
  const takes = /import\{([^}]*)\}from"fancy-canvas";/.exec(code)[1].split(',').map((x) => x.trim().split(' as ')).map(([a, b]) => `${a}:${b || a}`).join(',')
  const gives = /export\{([^}]*)\};?\s*$/.exec(code)[1].split(',').map((x) => x.trim().split(' as ')).map(([a, b]) => `${b || a}:${a}`).join(',')
  without = new Function('uctCanvas', `"use strict";${code.replace(/import\{[^}]*\}from"fancy-canvas";/, () => `const{${takes}}=uctCanvas;`).replace(/export\{[^}]*\};?\s*$/, () => `return{${gives}}`)}`)(canvas)
})
