import { describe, it, expect, vi } from 'vitest'
import { createScaleWatch } from './priceScaleWatch.js'
import { createObjectLayer } from './engine/objectLayer.js'

/** A series whose chart paints its primitives, as the library does. */
const seriesAt = (top) => {
  const s = { top, primitives: [], coordinateToPrice: (y) => s.top - y * (s.step || 0.1),
    attachPrimitive: (p) => s.primitives.push(p), detachPrimitive: (p) => { s.primitives = s.primitives.filter((x) => x !== p) },
    paint: () => s.primitives.forEach((p) => p.paneViews().forEach((v) => v.renderer().draw())) }
  return s
}

const told = () => Promise.resolve()

describe('a drawing follows the price scale', () => {
  it('asks for a paint when the scale moved, and for none when it did not', async () => {
    const moved = vi.fn(); const s = seriesAt(360); createScaleWatch(moved).follow(s)
    s.paint(); s.paint(); await told(); expect(moved).toHaveBeenCalledTimes(0)
    s.top = 370; s.paint(); s.paint(); expect(moved).toHaveBeenCalledTimes(0); await told(); expect(moved).toHaveBeenCalledTimes(1)
    s.paint(); await told(); expect(moved).toHaveBeenCalledTimes(1)
  })
  it('with the chart, a pan that leaves the price scale alone is followed in the same frame too; without it, it is not', async () => {
    let from = 5; const chart = { timeScale: () => ({ getVisibleLogicalRange: () => ({ from, to: 90 }) }) }
    const both = vi.fn(); const price = vi.fn(); const a = seriesAt(360); const b = seriesAt(360)
    createScaleWatch(both, chart).follow(a); createScaleWatch(price).follow(b)
    from = 6; a.paint(); b.paint(); await told()
    expect([both.mock.calls.length, price.mock.calls.length]).toEqual([1, 0])
  })
  it('sees a scale that only stretched, its top where it was', async () => {
    const moved = vi.fn(); const s = seriesAt(360); createScaleWatch(moved).follow(s)
    s.step = 0.2; s.paint(); await told(); expect(moved).toHaveBeenCalledTimes(1)
    s.step = 0.3; s.paint(); s.step = 0.4; s.paint(); await told(); expect(moved).toHaveBeenCalledTimes(2)   // two moves before the browser paints, one repaint
  })
  it('a paint just made with the new scale owes no second one, and one series carries one watcher', async () => {
    const moved = vi.fn(); const s = seriesAt(360); const w = createScaleWatch(moved); w.follow(s)
    s.top = 370; w.follow(s); s.paint(); await told()
    expect(moved).toHaveBeenCalledTimes(0); expect(s.primitives).toHaveLength(1)
  })
  it('moves to the series the drawings are placed by now, and leaves nothing behind when stopped', async () => {
    const moved = vi.fn(); const a = seriesAt(360); const b = seriesAt(50); const w = createScaleWatch(moved)
    w.follow(a); w.follow(b); expect([a.primitives.length, b.primitives.length]).toEqual([0, 1])
    b.top = 51; b.paint(); w.stop(); await told(); expect(b.primitives).toHaveLength(0)
    expect(moved).toHaveBeenCalledTimes(0)   // stopped between the chart's paint and the call
  })
  it('follows two scales at once, and drops only the one no longer read', async () => {
    const moved = vi.fn(); const a = seriesAt(360); const b = seriesAt(50); const w = createScaleWatch(moved); w.follow(a, b)
    b.top = 51; b.paint(); await told(); expect(moved).toHaveBeenCalledTimes(1)
    const kept = a.primitives[0]; w.follow(a); expect([a.primitives[0] === kept, b.primitives.length]).toEqual([true, 0])
  })
  it('a series that cannot carry one, or is gone, never throws', () => {
    const w = createScaleWatch(() => {}); expect(() => w.follow({})).not.toThrow()
    const s = seriesAt(1); w.follow(s); s.detachPrimitive = () => { throw new Error('gone') }; expect(() => w.stop()).not.toThrow()
  })
  it('a cleared object layer lets go of its watcher', () => {
    const onClear = vi.fn(); const layer = createObjectLayer({ container: document.createElement('div'), mapping: () => null, onClear })
    layer.clear(); expect(onClear).toHaveBeenCalledTimes(1)
  })
  it('a repaint paints now, once: one already waiting for the next frame is dropped', () => {
    const queued = new Map(); let n = 0; let maps = 0
    const layer = createObjectLayer({ container: document.createElement('div'), mapping: () => { maps += 1; return null },
      raf: (cb) => { queued.set(n += 1, cb); return n }, cancel: (id) => queued.delete(id) })
    layer.set({ lines: [], labels: [], boxes: [], tables: [] }, 'a'); expect([queued.size, maps]).toEqual([1, 0])
    layer.repaint(); expect([queued.size, maps]).toEqual([0, 1])
    layer.clear(); layer.repaint(); expect(maps).toBe(1)
  })
  it('drawings taken down (a symbol switch, the new run still in the worker) leave an empty canvas', () => {
    const box = document.createElement('div'); let next = null; const calls = []
    const ctx = new Proxy({}, { get: (_, k) => (k === 'measureText' ? () => ({ width: 1 }) : (...a) => calls.push([k, ...a])), set: () => true })
    const made = document.createElement.bind(document)
    const doc = { createElement: (t) => { const el = made(t); if (t === 'canvas') el.getContext = () => ctx; return el } }
    const layer = createObjectLayer({ container: box, doc, mapping: () => ({ timeToX: () => 5, priceToY: () => 5, width: 40, height: 30 }), raf: (cb) => { next = cb; return 1 }, cancel: () => {} })
    layer.set({ lines: [], labels: [], boxes: [], fills: [], polylines: [], tables: [] }, 'a'); next()
    calls.length = 0; layer.set(null, ''); next()
    const canvas = box.querySelector('canvas')
    expect(calls.filter((c) => c[0] === 'clearRect')).toEqual([['clearRect', 0, 0, canvas.width, canvas.height]])
    expect(canvas.getAttribute('data-uct-objects-drawn')).toBe('')
  })
  it('the layer paints what asked for the price chart by that map, the rest by its own, and reports both as one', () => {
    const box = document.createElement('div'); let next = null; const at = []
    const ctx = new Proxy({}, { get: (_, k) => (k === 'measureText' ? () => ({ width: 1 }) : (...a) => { if (k === 'moveTo') at.push(a) }), set: () => true })
    const made = document.createElement.bind(document)
    const doc = { createElement: (t) => { const el = made(t); if (t === 'canvas') el.getContext = () => ctx; return el } }
    const layer = createObjectLayer({ container: box, doc, raf: (cb) => { next = cb; return 1 }, cancel: () => {},
      mapping: () => ({ timeToX: (t) => t, priceToY: (p) => 200 + p, band: { top: 200, height: 80 }, over: { priceToY: (p) => p, band: { top: 0, height: 190 } }, width: 400, height: 300 }) })
    const line = (id, x1, more) => ({ id, x1, x2: x1 + 5, y1: 10, y2: 12, color: '#fff', width: 1, ...more })
    layer.set({ lines: [line(1, -500), line(2, 20), line(3, 40, { overlay: true })], labels: [], boxes: [], fills: [], polylines: [], tables: [] }, 'a'); next()
    expect(at).toEqual([[-500, 210], [20, 210], [40, 10]])
    const canvas = box.querySelector('canvas'); expect(canvas.getAttribute('data-uct-objects-in-pane')).toBe('2/2')
    expect(layer.stats().drawn.line).toBe(3); expect(JSON.parse(canvas.getAttribute('data-uct-objects-probe')).rawX).toBe(40)
  })
})
