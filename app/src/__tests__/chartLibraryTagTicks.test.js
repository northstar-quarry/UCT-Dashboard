// A SCALE NUMBER UNDER A VALUE TAG IS NOT DRAWN (2026-12-25, member census): the last edit of
// scripts/chartLibraryPatch.mjs, on the production build members run. Every text the price axes write is recorded
// with its height, so the test reads what a member reads: which numbers stand on the scale, and which tags.
import { describe, it, expect, beforeAll, afterEach } from 'vitest'
import { loadChartLibraryBuilds, stubCanvasForChartLibrary } from '../testing/chartLibraryBuilds.js'

const FONT = 12
const SCALE_TEXT = '#abcdef'
let libs
let log = null
const queue = []

beforeAll(async () => {
  stubCanvasForChartLibrary(900, 420)
  const contexts = new WeakMap()
  HTMLCanvasElement.prototype.getContext = function getContext() {
    if (!contexts.has(this)) {
      const state = { fillStyle: '' }
      contexts.set(this, new Proxy(state, {
        get: (s, k) => {
          if (k === 'fillStyle') return s.fillStyle
          if (k === 'canvas') return { width: 900, height: 420 }
          if (k === 'measureText') return (t) => ({ width: 6 * String(t).length, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 0 })
          if (k === 'createLinearGradient') return () => ({ addColorStop() {} })
          if (k === 'fillText') return (text, _x, y) => { if (log) log.push({ text, y, scale: String(s.fillStyle).toLowerCase() === SCALE_TEXT }) }
          return () => {}
        },
        set: (s, k, v) => { if (k === 'fillStyle') s.fillStyle = v; return true },
      }))
    }
    return contexts.get(this)
  }
  window.requestAnimationFrame = (cb) => { queue.push(cb); return queue.length }
  window.cancelAnimationFrame = () => {}
  libs = await loadChartLibraryBuilds()
})
afterEach(() => { document.body.innerHTML = '' })

const N = 80
const day = (i) => 1_700_000_000 + i * 86400
/** A price pane and a short pane of its own under it, on one build: the texts of the last paint, by pane height order. */
function texts(L, { values, lines = [], paneHeight = 60 }) {
  const el = document.createElement('div')
  document.body.appendChild(el)
  const chart = L.createChart(el, { width: 900, height: 420, layout: { textColor: SCALE_TEXT, fontSize: FONT, attributionLogo: false }, timeScale: { visible: false }, rightPriceScale: { borderVisible: false } })
  const own = chart.addSeries(L.LineSeries, { color: '#2962ff', priceLineVisible: false }, 0)
  own.setData(Array.from({ length: N }, (_, i) => ({ time: day(i), value: values(i) })))
  for (const price of lines) own.createPriceLine({ price, color: '#ef5350', axisLabelVisible: true, title: '' })
  chart.applyOptions({ height: paneHeight })
  let guard = 0
  let seen = []
  // (a frame that paints nothing leaves what the last one drew on screen)
  const drain = () => { while (queue.length && guard++ < 50) { const now = queue.splice(0); log = []; for (const cb of now) cb(0); if (log.length) seen = log; log = null } }
  drain()
  chart.applyOptions({})                    // one whole repaint, read alone
  drain()
  const width = chart.priceScale('right').width()
  chart.remove()
  // the scale's own numbers are in the scale's text colour; the tags in a contrast colour
  return { ticks: seen.filter((t) => t.scale), tags: seen.filter((t) => !t.scale), width }
}
// a tag at 12 px is 12 + 2 x 2.5 + 2 x 2 = 21 px tall: a number's line touches it within 10.5 + 6 px
const TOUCH = 16.5
const covered = (r) => r.ticks.filter((t) => r.tags.some((g) => Math.abs(g.y - t.y) < TOUCH - 0.75))

describe('the numbers of a price scale beside its value tags', () => {
  const wave = (i) => 50 + 30 * Math.sin(i / 5)

  it('⭐ THE CASE: a short pane, shipped build: the tag stands on a number; members\' build: that number is not drawn, the rest are', () => {
    const args = { values: (i) => (i === N - 1 ? 52 : wave(i)), paneHeight: 110 }
    const before = texts(libs.shipped, args)
    const after = texts(libs.patched, args)
    expect(before.tags.map((t) => t.text)).toEqual(['52.00'])
    expect(covered(before).length, 'the shipped build draws a number under the tag').toBeGreaterThan(0)
    expect(covered(after)).toEqual([])
    const hidden = covered(before).map((t) => t.text)
    expect(after.ticks.map((t) => t.text)).toEqual(before.ticks.map((t) => t.text).filter((t) => !hidden.includes(t)))
    expect(after.ticks.length).toBeGreaterThan(0)
    expect(after.tags).toEqual(before.tags)
    expect(after.width).toBe(before.width)                       // the axis is no wider and no narrower
  })
  it('a price line\'s tag counts as a value tag does, and a tag moved aside by another is read where it stands', () => {
    const args = { values: (i) => (i === N - 1 ? 50 : wave(i)), lines: [50.5, 70], paneHeight: 200 }
    const before = texts(libs.shipped, args)
    const after = texts(libs.patched, args)
    expect(after.tags).toEqual(before.tags)
    expect(after.tags).toHaveLength(3)
    expect(covered(before).length).toBeGreaterThan(covered(after).length)
    expect(covered(after)).toEqual([])
  })
  it('CONTROL: a tag that touches no number hides none', () => {
    const args = { values: (i) => (i === N - 1 ? 50 : wave(i)), paneHeight: 400 }
    const probe = texts(libs.shipped, args)
    // a level midway between two numbers of a tall scale
    const gap = probe.ticks.map((t) => +t.text).sort((a, b) => a - b)
    const mid = (gap[0] + gap[1]) / 2
    const at = { ...args, values: (i) => (i === N - 1 ? mid : wave(i)) }
    const before = texts(libs.shipped, at)
    expect(covered(before)).toEqual([])
    expect(texts(libs.patched, at).ticks).toEqual(before.ticks)
  })
})
