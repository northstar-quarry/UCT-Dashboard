// (review R2 of #6577) THE IN-CALL RANGE APPLY ON THE REAL PATCHED BUILD. #6581 adds `setVisibleLogicalRangeNow` to the
// build's library edits (scripts/chartLibraryPatch.mjs: the range applied in the call as well as queued). On the
// production build of lightweight-charts patched as the app ships it, the render-window facade passes the call through,
// and `onTarget` is told, once, in the asking task's microtask, the range the library itself LANDED (clamped as it will be
// drawn), not the asked one. windowedChart.onTarget.test.js O6 emulates the edit on the unpatched library; this ties the
// facade to the real edit. ⛔ Skipped while the build carries no such edit (before #6581 is on master): it then has
// nothing to test, and the facade answers `undefined` for the call.
import { describe, it, expect, beforeAll } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { patchLightweightCharts } from '../../../scripts/chartLibraryPatch.mjs'
import { createWindowedChart, renderWindowRows, RENDER_WINDOW_OFF_KEY } from './windowedChart'

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const PATCHED = patchLightweightCharts(readFileSync(path.join(APP, 'node_modules', 'lightweight-charts', 'dist', 'lightweight-charts.production.mjs'), 'utf8'))
const HAS_NOW = PATCHED.includes('setVisibleLogicalRangeNow(')

let L = null
beforeAll(async () => {
  if (!HAS_NOW) return
  const ctx = new Proxy({}, {
    get: (_t, k) => {
      if (k === 'canvas') return { width: 900, height: 500 }
      if (k === 'measureText') return () => ({ width: 30, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 })
      if (k === 'createLinearGradient' || k === 'createRadialGradient') return () => ({ addColorStop() {} })
      if (k === 'getImageData') return () => ({ data: new Uint8ClampedArray(4) })
      return () => {}
    },
    set: () => true,
  })
  HTMLCanvasElement.prototype.getContext = () => ctx
  Object.defineProperty(window, 'devicePixelRatio', { value: 1, configurable: true })
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { get() { return 900 }, configurable: true })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { get() { return 500 }, configurable: true })
  localStorage.removeItem(RENDER_WINDOW_OFF_KEY)
  // the build's module, loaded as chartLibraryPaint.behaviour.test.js loads it (its one import handed in)
  const canvas = await import('fancy-canvas')
  const IMPORT = /import\{([^}]*)\}from"fancy-canvas";/
  const EXPORT = /export\{([^}]*)\};?\s*$/
  const imported = IMPORT.exec(PATCHED)
  const exported = EXPORT.exec(PATCHED)
  const takes = imported[1].split(',').map((x) => x.trim().split(' as ')).map(([from, to]) => `${from}:${to || from}`).join(',')
  const gives = exported[1].split(',').map((x) => x.trim().split(' as ')).map(([local, name]) => `${name || local}:${local}`).join(',')
  const body = PATCHED.replace(IMPORT, () => `const{${takes}}=uctCanvas;`).replace(EXPORT, () => `return{${gives}}`)
  L = new Function('uctCanvas', `"use strict";${body}`)(canvas)
})

const N = 6000
const T = (i) => 1_500_000_000 + i * 300
const BARS = Array.from({ length: N }, (_, i) => ({ time: T(i), open: 100 + i % 7, high: 103 + i % 7, low: 98 + i % 7, close: 101 + i % 5 }))
const frame = () => new Promise((r) => setTimeout(r, 60))
const micro = () => Promise.resolve().then(() => {})

describe.skipIf(!HAS_NOW)('the in-call range apply on the patched build (#6581): onTarget is told the landed range', () => {
  it('N3+ told once, at the microtask, the library\'s own landed range', async () => {
    const el = document.createElement('div')
    document.body.appendChild(el)
    const chart = createWindowedChart(L.createChart(el, { width: 900, height: 500 }))
    const candles = chart.addSeries(L.CandlestickSeries, {})
    chart.window.setPrimary?.(candles)
    chart.window.setWindow(renderWindowRows(150, 0), { span: 150 })
    candles.setData(BARS)
    const ts = chart.timeScale()
    ts.setVisibleLogicalRange({ from: N - 150, to: N })
    await frame()
    expect(chart.window.windowStart()).toBeGreaterThan(0)            // (the window is on: full index != the library's)
    const told = []
    chart.window.onTarget((r) => told.push({ ...r }))
    ts.setVisibleLogicalRangeNow({ from: N + 2000, to: N + 2150 })     // far right of the data: the library clamps it
    const landed = ts.getVisibleLogicalRange()                         // applied in the call (the patch): moved already
    expect(Math.round(landed.to)).not.toBe(N)
    expect(told).toEqual([])
    await micro()
    expect(told.length).toBe(1)
    expect(told[0].to).toBeCloseTo(ts.getVisibleLogicalRange().to, 6)  // the landed range...
    expect(told[0].from).toBeCloseTo(ts.getVisibleLogicalRange().from, 6)
    expect(Math.abs(told[0].to - (N + 2150))).toBeGreaterThan(1)     // ...not the asked one (non-vacuity)
    await frame()
    expect(ts.getVisibleLogicalRange().to).toBeCloseTo(told[0].to, 6)  // and the frame draws what was told
  })
})
