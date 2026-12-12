// Chart IQ on a light chart background (owner 12/11): chartIqLight.js derives every overlay colour from the dark palette.
import { describe, it, expect, vi, beforeAll } from 'vitest'
import { render } from '@testing-library/react'
import STYLE from './chartIqStyle.json'
import FIX from './__fixtures__/syntheticV6.json'
import ChartIqOverlay from './ChartIqOverlay'
import { buildPlan, defaultAreas } from './chartIqPlan'
import { LIGHT_INK, chartIsLight, luminance, paneColor, parseColor, relightPlan, toLight } from './chartIqLight'

beforeAll(() => {
  globalThis.ResizeObserver = globalThis.ResizeObserver || class { observe() {} disconnect() {} }
})

const HEX = /^#[0-9a-f]{3,8}$/i
// the sections the overlay draws from (chartIqPlan.styleOf + the cycle's EMAs + the theme's text inks)
const DRAWN = ['sr', 'trend', 'pattern', 'candle_mark', 'cycle', 'gap', 'ref', 'concepts', 'ma']
const THEME_INKS = ['text', 'muted', 'faint']
function hexes(o, out = []) {
  if (typeof o === 'string') { if (HEX.test(o)) out.push(o.toLowerCase()) } else if (o && typeof o === 'object') Object.values(o).forEach((v) => hexes(v, out))
  return out
}
const contrastOnWhite = (hex) => 1.05 / (luminance(parseColor(hex)) + 0.05)

describe('the light palette covers the dark one', () => {
  it('every colour the overlay draws has a light twin (a new dark colour without one fails here, by name)', () => {
    const drawn = new Set([...DRAWN.flatMap((k) => hexes(STYLE[k])), ...THEME_INKS.map((k) => STYLE.theme[k].toLowerCase())])
    const missing = [...drawn].filter((c) => !(c in LIGHT_INK))
    expect(missing).toEqual([])
    expect(drawn.size).toBeGreaterThan(10)                          // not vacuous
  })
  it('every twin reads on white (3:1 for lines and text), except faint, which is meant to be pale', () => {
    const low = Object.entries(LIGHT_INK).filter(([dark, light]) => dark !== STYLE.theme.faint.toLowerCase() && contrastOnWhite(light) < 3)
    expect(low).toEqual([])
  })
  it('keeps each role: up stays green, down stays red, gold stays on exactly the pivot and the setup', () => {
    const [r1, g1] = parseColor(toLight(STYLE.sr.support)); expect(g1).toBeGreaterThan(r1)
    const [r2, g2] = parseColor(toLight(STYLE.sr.resistance)); expect(r2).toBeGreaterThan(g2)
    const gold = toLight(STYLE.pattern.pivot)
    const paths = []
    const walk = (o, p) => { if (typeof o === 'string') { if (toLight(o) === gold && HEX.test(o)) paths.push(p) } else if (o && typeof o === 'object') Object.entries(o).forEach(([k, v]) => walk(v, `${p}.${k}`)) }
    DRAWN.forEach((k) => walk(STYLE[k], k))
    expect(paths.sort()).toEqual(['pattern.pivot', 'pattern.setup'])
  })
  it('passes through anything that is not a palette colour', () => {
    expect(toLight('#123456')).toBe('#123456')
    expect(toLight('Support 104.00')).toBe('Support 104.00')
    expect(toLight(STYLE.sr.support.toUpperCase())).toBe(LIGHT_INK[STYLE.sr.support.toLowerCase()])
  })
})

describe('which chart is light is the chart\'s own background', () => {
  const chartWith = (layout) => ({ options: () => ({ layout }) })
  it('reads solid, gradient and legacy backgrounds; unknown stays dark', () => {
    expect(chartIsLight(chartWith({ background: { type: 'solid', color: '#ffffff' } }))).toBe(true)
    expect(chartIsLight(chartWith({ background: { type: 'solid', color: 'rgba(250, 250, 248, 1)' } }))).toBe(true)
    expect(chartIsLight(chartWith({ background: { type: 'solid', color: '#131722' } }))).toBe(false)
    expect(chartIsLight(chartWith({ background: { type: 'gradient', topColor: '#ffffff', bottomColor: '#eeeeee' } }))).toBe(true)
    expect(chartIsLight(chartWith({ backgroundColor: '#f5f5f5' }))).toBe(true)
    expect(chartIsLight(null)).toBe(false)
    expect(chartIsLight({})).toBe(false)
    expect(chartIsLight({ options: () => { throw new Error('gone') } })).toBe(false)
    expect(paneColor(chartWith({ background: { color: '#fafafa' } }))).toBe('#fafafa')
  })
  it('StockChart\'s canvas sample wins: a transparent chart over a light theme, Sunrise or a gradient still reads light', () => {
    const transparent = chartWith({ background: { type: 'solid', color: 'transparent' } })
    expect(chartIsLight(transparent)).toBe(false)                                         // the library alone cannot tell
    expect(chartIsLight(transparent, { top: '#ffffff', low: '#ffffff' })).toBe(true)      // the chart's light theme
    expect(chartIsLight(transparent, { top: '#eaf1fa', low: '#eaf1fa' })).toBe(true)      // Sunrise
    expect(chartIsLight(chartWith({ background: { color: '#ffffff' } }), { top: '#0f1217', low: '#131722' })).toBe(false)
    expect(chartIsLight(transparent, { top: '#0b1530', low: '#f4f4f4' })).toBe(false)     // navy to white: mostly dark
  })
})

describe('relightPlan', () => {
  it('swaps nested palette colours, keeps words and numbers, never mutates the plan', () => {
    const plan = { lines: [{ id: 'sr:1', color: STYLE.sr.support, label: 'S 104.00', w: 1.2 }], tags: [{ color: STYLE.pattern.pivot }],
      fn: () => 1 }
    const copy = JSON.parse(JSON.stringify(plan))
    const out = relightPlan(plan)
    expect(out.lines[0].color).toBe(toLight(STYLE.sr.support))
    expect(out.lines[0].label).toBe('S 104.00')
    expect(out.lines[0].w).toBe(1.2)
    expect(out.tags[0].color).toBe(toLight(STYLE.pattern.pivot))
    expect(out.fn).toBe(plan.fn)
    expect(JSON.parse(JSON.stringify(plan))).toEqual(copy)
    expect(relightPlan(plan)).toBe(out)                               // the same plan object is walked once
  })
})

// ---- the overlay itself, on a light and on a dark chart ----------------------------------------------------------------
const TIMES = FIX.bars.map((b) => b.t)
const CANDLES = FIX.bars.map((b) => ({ time: b.t, high: b.h, low: b.l }))
const X = (t) => { const k = TIMES.indexOf(t); return k < 0 ? null : 10 + k * 8 }
function mount(bg, canvas = null) {
  const chart = {
    options: () => ({ layout: { background: { type: 'solid', color: bg } } }),
    timeScale: () => ({ timeToCoordinate: X, options: () => ({ barSpacing: 8 }), subscribeVisibleTimeRangeChange: vi.fn(),
      subscribeVisibleLogicalRangeChange: vi.fn(), unsubscribeVisibleTimeRangeChange: vi.fn(), unsubscribeVisibleLogicalRangeChange: vi.fn() }),
    priceScale: () => ({ width: () => 60 }),
  }
  const series = {
    priceToCoordinate: (p) => (130 - p) * 10, coordinateToPrice: (y) => 130 - y / 10,
    getPane: () => ({ getHeight: () => 300, paneIndex: () => 0 }),
    priceScale: () => ({ options: () => ({ mode: 0 }), setVisibleRange: vi.fn(), applyOptions() {} }),
  }
  const el = document.createElement('div')
  Object.defineProperty(el, 'clientWidth', { value: 800 })
  Object.defineProperty(el, 'clientHeight', { value: 400 })
  return render(<ChartIqOverlay chart={chart} series={series} containerRef={{ current: el }}
    plan={buildPlan(FIX, TIMES, defaultAreas())} candles={CANDLES} canvas={canvas} />)
}
const colours = (container) => new Set([...container.querySelectorAll('[stroke], [fill]')]
  .flatMap((n) => [n.getAttribute('stroke'), n.getAttribute('fill')]).filter((c) => c && HEX.test(c)).map((c) => c.toLowerCase()))

describe('the overlay on a light chart', () => {
  it('multiplies its zones and draws the light twins, never a dark-palette colour', () => {
    const { container } = mount('#ffffff')
    expect(container.querySelector('[data-testid="chart-iq-zones"]').getAttribute('data-blend')).toBe('multiply')
    const used = colours(container)
    expect(used.has(LIGHT_INK[STYLE.sr.support.toLowerCase()])).toBe(true)
    // white is also the light pane itself (tag fill, halo, the text on a filled tag), so it is not a leftover dark ink
    const darkOnly = [...used].filter((c) => c !== '#ffffff' && c in LIGHT_INK && LIGHT_INK[c] !== c)
    expect(darkOnly).toEqual([])
  })
  it('follows the canvas sample StockChart passes (the chart itself transparent over a light theme)', () => {
    const { container } = mount('transparent', { top: '#ffffff', low: '#ffffff' })
    expect(container.querySelector('[data-testid="chart-iq-zones"]').getAttribute('data-blend')).toBe('multiply')
  })
  it('on a dark chart it is unchanged: screened zones, the dark palette', () => {
    const { container } = mount('#0f1217')
    expect(container.querySelector('[data-testid="chart-iq-zones"]').getAttribute('data-blend')).toBe('screen')
    expect(colours(container).has(STYLE.sr.support.toLowerCase())).toBe(true)
  })
})
