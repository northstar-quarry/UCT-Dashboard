import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { attachSmoothNav, createRangeEase, releaseSpeed, zoomFactor } from './smoothNav'
import { chartMotionOf, glideOf, navInteractionFor, ownsWheelZoom, sanitizeScaleTime, scaleTimePatch, zoomStrengthOf } from './chartViewOptions'
import { mergeChartSettings } from './chartDefaults'

/** A time scale that answers like lightweight-charts: positions in bars from the newest, applied at the next draw. */
function fakeChart({ width = 1000, spacing = 10, pos = 5, base = 499, handleScale, handleScroll = {} } = {}) {
  const el = document.createElement('div')
  const canvas = document.createElement('canvas')
  el.appendChild(canvas)
  document.body.appendChild(el)
  el.getBoundingClientRect = () => ({ left: 0, top: 0, width: width + 60, height: 430 })
  const s = { spacing, pos, base, pending: [], draws: 0 }
  const scale = handleScale || { mouseWheel: false, pinch: true }
  const ts = {
    width: () => width, height: () => 30,
    options: () => ({ minBarSpacing: 0.5, barSpacing: s.spacing }),
    scrollPosition: () => s.pos,
    getVisibleLogicalRange: () => { const to = s.base + s.pos; return { from: to - width / s.spacing + 1, to } },
    setVisibleLogicalRange: (r) => { s.pending.push(() => { s.spacing = Math.max(0.5, Math.min(width / 2, width / (r.to - r.from + 1))); s.pos = r.to - s.base }) },
    scrollToPosition: (p) => { s.pending.push(() => { s.pos = p }) },
  }
  const opts = { handleScale: scale, handleScroll }
  const lib = { chartElement: () => el, timeScale: () => ts, options: () => opts, priceScale: () => ({ width: () => 0 }) }
  const draw = () => { const p = s.pending; s.pending = []; p.forEach((f) => f()); if (p.length) { s.draws += 1; s.fit?.() } }
  return { lib, el, canvas, s, opts, draw }
}

let t, frames, win
const wheel = (el, deltaY, extra = {}) => { const e = new WheelEvent('wheel', { deltaY, clientX: 500, clientY: 100, bubbles: true, cancelable: true, ...extra }); el.dispatchEvent(e); return e }
const mouse = (target, type, x, buttons = 1) => target.dispatchEvent(new MouseEvent(type, { clientX: x, clientY: 100, button: 0, buttons, bubbles: true }))
function run(c, n, each = () => {}) {
  for (let i = 0; i < n; i++) { t += 16; c.draw(); const f = frames; frames = []; f.forEach((fn) => fn(t)); each(i) }
  c.draw()
}
beforeEach(() => {
  t = 1000; frames = []
  win = { addEventListener: window.addEventListener.bind(window), removeEventListener: window.removeEventListener.bind(window),
    requestAnimationFrame: (fn) => frames.push(fn), cancelAnimationFrame: () => { frames = [] }, navigator: {} }
})
afterEach(() => { document.body.innerHTML = '' })
const attach = (c, o = {}, more = {}) => attachSmoothNav(c.lib, { getOptions: () => ({ smooth: true, zoomStrength: 100, glide: 100, anchor: 'newest', ...o }), win, now: () => t, ...more })

describe('the setting', () => {
  it('is off until chosen: an untouched chart keeps the library wheel and stores nothing', () => {
    expect(chartMotionOf({})).toBe('classic')
    expect(ownsWheelZoom({})).toBe(false)
    expect(navInteractionFor('classic', false, ownsWheelZoom({}))).toEqual({ handleScroll: true, handleScale: true })
    expect(sanitizeScaleTime({ motion: 'classic', zoomStrength: 100, glide: 100 })).toBeNull()
  })
  it('survives the settings read and goes back to an untouched blob', () => {
    const cs = mergeChartSettings(JSON.stringify({ scaleTime: { motion: 'smooth', zoomStrength: 150, glide: 0 } }))
    expect([chartMotionOf(cs), zoomStrengthOf(cs), glideOf(cs)]).toEqual(['smooth', 150, 0])
    expect(scaleTimePatch({ scaleTime: { motion: 'smooth' } }, 'motion', 'classic')).toEqual({ scaleTime: {} })
    expect(scaleTimePatch({ scaleTime: { zoomStrength: 150 } }, 'zoomStrength', null)).toEqual({ scaleTime: {} })
  })
  it('hands over the wheel zoom only: pinch, axis drags and the arrows lock stay', () => {
    const c = navInteractionFor('classic', false, true)
    expect(c.handleScroll).toBe(true)
    expect(c.handleScale).toMatchObject({ mouseWheel: false, pinch: true, axisPressedMouseMove: { time: true, price: true } })
    expect(navInteractionFor('arrows', false, true).handleScale).toMatchObject({ mouseWheel: false, axisPressedMouseMove: { time: true, price: false } })
    expect(navInteractionFor('classic', true, true)).toEqual({ handleScroll: false, handleScale: false })
  })
})

describe('the wheel', () => {
  it('eases to 10% a notch, monotonic, with the newest candle holding its pixel place', () => {
    const c = fakeChart()
    const settle = vi.fn()
    attach(c, {}, { onSettle: settle })
    expect(wheel(c.canvas, -100).defaultPrevented).toBe(true)
    const seen = [], px = []
    run(c, 30, () => { seen.push(c.s.spacing); px.push((c.s.pos + 0.5) * c.s.spacing) })
    expect(seen[0]).toBeGreaterThan(10)
    expect(seen[0]).toBeLessThan(10.6)
    expect(seen.every((v, i) => !i || v >= seen[i - 1] - 1e-9)).toBe(true)
    expect(c.s.spacing).toBeCloseTo(11, 6)
    px.forEach((v) => expect(v).toBeCloseTo(55, 6))
    expect(settle).toHaveBeenCalledTimes(1)
    expect(frames).toHaveLength(0)
  })
  it('stacks quick notches on the target, not on the half-way bar width', () => {
    const c = fakeChart(); attach(c)
    wheel(c.canvas, -100); run(c, 1); wheel(c.canvas, -100); run(c, 40)
    expect(c.s.spacing).toBeCloseTo(12.1, 6)
  })
  it('zoom strength scales a notch, and with Classic motion it lands in one paint', () => {
    expect(zoomFactor(1, 200)).toBeCloseTo(1.21)
    const c = fakeChart(); attach(c, { smooth: false, zoomStrength: 200 })
    wheel(c.canvas, -100); c.draw()
    expect(c.s.spacing).toBeCloseTo(12.1, 6)
  })
  it('stops at the zoom-out limit without spinning', () => {
    const c = fakeChart({ spacing: 0.52 }); attach(c)
    wheel(c.canvas, 100); run(c, 40)
    expect(c.s.spacing).toBeCloseTo(0.5, 6)
    expect(frames).toHaveLength(0)
  })
  it("leaves the library's own wheel and a locked chart alone", () => {
    for (const handleScale of [{ mouseWheel: true, pinch: true }, { mouseWheel: false, pinch: false }]) {
      const c = fakeChart({ handleScale }); attach(c)
      expect(wheel(c.canvas, -100).defaultPrevented).toBe(false)
      expect(c.s.pending).toHaveLength(0)
    }
  })
  it('a chart reframed mid-glide (a symbol switch, a preset) is not pulled back', () => {
    const c = fakeChart(); attach(c)
    wheel(c.canvas, -100); run(c, 2)
    c.s.spacing = 4
    run(c, 20)
    expect(c.s.spacing).toBe(4)
  })
  it('a scrolled-back chart holds its right edge; a fixed frame holds the bar under the pointer', () => {
    const a = fakeChart({ pos: -50 }); attach(a); wheel(a.canvas, -100); run(a, 30)
    expect(a.s.pos).toBeCloseTo(-50, 6)
    const b = fakeChart({ pos: -50 }); attach(b, { anchor: 'cursor' })
    const at = () => b.s.base + b.s.pos - 500 / b.s.spacing
    const before = at(); wheel(b.canvas, -100); run(b, 30)
    expect(at()).toBeCloseTo(before, 6)
  })
})

describe('the drag', () => {
  const drag = (c, { rest = 0 } = {}) => {
    mouse(c.canvas, 'mousedown', 500)
    for (let i = 1; i <= 6; i++) { t += 16; mouse(window, 'mousemove', 500 + i * 16) }   // 1 px/ms
    t += rest
    mouse(window, 'mouseup', 596, 0)
  }
  it('coasts about 43 px per px/ms and settles', () => {
    const c = fakeChart(); const settle = vi.fn(); attach(c, {}, { onSettle: settle })
    drag(c); run(c, 60)
    expect((5 - c.s.pos) * 10).toBeCloseTo(43, 0)
    expect(settle).toHaveBeenCalledTimes(1)
    expect(frames).toHaveLength(0)
  })
  it('glide scales it; a pause before letting go, Glide off or Classic do not coast', () => {
    const far = fakeChart(); attach(far, { glide: 200 }); drag(far); run(far, 80)
    expect((5 - far.s.pos) * 10).toBeCloseTo(86, 0)
    for (const [o, d] of [[{}, { rest: 120 }], [{ glide: 0 }, {}], [{ smooth: false }, {}]]) {
      document.body.innerHTML = ''
      const c = fakeChart(); const h = attach(c, o); drag(c, d); run(c, 20)
      expect(c.s.pos).toBe(5)
      h.detach()
    }
  })
  it('a press catches a coasting chart', () => {
    const c = fakeChart(); const settle = vi.fn(); attach(c, {}, { onSettle: settle })
    drag(c); run(c, 3)
    mouse(c.canvas, 'mousedown', 500); c.draw()
    const held = c.s.pos
    run(c, 20)
    expect(c.s.pos).toBeCloseTo(held, 6)
    expect(settle).toHaveBeenCalledTimes(1)
  })
  it('reads the release speed from the last moments only', () => {
    expect(releaseSpeed([{ t: 0, x: 0 }, { t: 50, x: 50 }], 60)).toBeCloseTo(1)
    expect(releaseSpeed([{ t: 0, x: 0 }, { t: 50, x: 50 }], 200)).toBe(0)
  })
})

describe('the price scale glide on a chart (review of #6809)', () => {
  // the library asks the provider for the fit when it DRAWS: a view wider than 100 bars brings in a low of 50
  const fitted = (o = {}) => {
    const c = fakeChart(); const ease = createRangeEase({ now: () => t })
    c.s.low = 100
    c.s.fit = () => { if (!c.s.hidden) c.s.shown = ease.step({ priceRange: { minValue: c.s.low, maxValue: 200 } }, 'A').priceRange.minValue }
    c.s.fit()
    return { c, ease, nav: attach(c, o, { eases: [ease] }) }
  }
  it('Classic with a zoom strength lands the scale with the zoom, never part-way', () => {
    const { c, ease } = fitted({ smooth: false, zoomStrength: 150 })
    wheel(c.canvas, 100); c.s.low = 50; c.draw()
    expect(c.s.shown).toBe(50)
    expect(ease.pending()).toBe(false)
  })
  it('a synced chart moved once glides all the way, then rests', () => {
    const { c, nav } = fitted()
    nav.motion(); c.lib.timeScale().setVisibleLogicalRange({ from: 380, to: 504 }); c.s.low = 50
    // this module's frame runs BEFORE the library's draw here
    const f = frames; frames = []; t += 16; f.forEach((fn) => fn(t)); c.draw()
    expect(c.s.shown).toBeGreaterThan(50)
    run(c, 60)
    expect(c.s.shown).toBe(50)
    expect(frames).toHaveLength(0)
  })
  it('a series hidden mid-glide does not keep the chart redrawing', () => {
    const { c, ease } = fitted()
    wheel(c.canvas, 100); c.s.low = 50; run(c, 3)
    expect(ease.pending()).toBe(true)
    c.s.hidden = true
    run(c, 60)
    expect(ease.pending()).toBe(false)
    expect(frames).toHaveLength(0)
  })
})

describe('the price scale glide', () => {
  const info = (a, b) => ({ priceRange: { minValue: a, maxValue: b } })
  it('idle it hands back the very object it was given', () => {
    const e = createRangeEase({ now: () => t })
    for (const x of [info(1, 2), info(5, 9), null]) expect(e.step(x, 'A')).toBe(x)
    expect(e.pending()).toBe(false)
  })
  it('glides while the member moves the chart, and lands exactly', () => {
    const e = createRangeEase({ now: () => t })
    e.step(info(100, 200), 'A'); e.motion()
    expect(e.step(info(50, 200), 'A').priceRange.minValue).toBe(100)
    t += 16
    const mid = e.step(info(50, 200), 'A').priceRange.minValue
    expect(mid).toBeLessThan(100); expect(mid).toBeGreaterThan(50)
    let last; for (let i = 0; i < 40; i++) { t += 16; last = e.step(info(50, 200), 'A') }
    expect(last.priceRange.minValue).toBe(50)
    expect(e.pending()).toBe(false)
  })
  it('never glides from one symbol to another', () => {
    const e = createRangeEase({ now: () => t })
    e.step(info(100, 200), 'A'); e.motion()
    const b = info(5, 9)
    expect(e.step(b, 'B')).toBe(b)
  })
})
