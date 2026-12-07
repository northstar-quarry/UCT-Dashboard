// Chart IQ v6 overlay rails (BUILD-PLAN U8): the marks really render through the chart's own coordinates, the tag column
// never hides a tag, no at-mark text over the last 5 bars or under the tag column, yields_to follows the switches, log
// mode hides trend, phone shows price-only tags, hover cards carry the engine's words, widths stay 1-1.5 px, and no
// plan/odds words reach the DOM. The payload is SYNTHETIC (__fixtures__/syntheticV6.json).
import { describe, it, expect, vi, beforeAll } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import FIX from './__fixtures__/syntheticV6.json'
import ChartIqOverlay, { layoutTags, layoutLabels, monotonePath, textWidth, TAG_GAP } from './ChartIqOverlay'
import { buildPlan, defaultAreas, AREAS, STYLE } from './chartIqPlan'

beforeAll(() => {
  globalThis.ResizeObserver = globalThis.ResizeObserver || class { observe() {} disconnect() {} }
})

const TIMES = FIX.bars.map((b) => b.t)
const CANDLES = FIX.bars.map((b) => ({ time: b.t, open: b.o, high: b.h, low: b.l, close: b.c }))
const ALL = Object.fromEntries(AREAS.map((a) => [a.id, true]))
const SPACING = 8
const X = (t) => { const k = TIMES.indexOf(t); return k < 0 ? null : 10 + k * SPACING }
const PANE_H = 300
const SCALE_W = 60

function mount({ areas = defaultAreas(), width = 800, log = false, price = (p) => (130 - p) * 6 } = {}) {
  const setVisibleRange = vi.fn()
  const chart = {
    timeScale: () => ({ timeToCoordinate: X, options: () => ({ barSpacing: SPACING }), subscribeVisibleTimeRangeChange() {},
      subscribeVisibleLogicalRangeChange() {}, unsubscribeVisibleTimeRangeChange() {}, unsubscribeVisibleLogicalRangeChange() {} }),
    priceScale: () => ({ width: () => SCALE_W }),
  }
  const series = {
    priceToCoordinate: price,
    coordinateToPrice: (y) => 130 - y / 6,
    getPane: () => ({ getHeight: () => PANE_H, paneIndex: () => 0 }),
    priceScale: () => ({ options: () => ({ mode: log ? 1 : 0 }), setVisibleRange, applyOptions() {} }),
  }
  const el = document.createElement('div')
  Object.defineProperty(el, 'clientWidth', { value: width })
  Object.defineProperty(el, 'clientHeight', { value: 400 })
  const plan = buildPlan(FIX, TIMES, areas)
  const r = render(<ChartIqOverlay chart={chart} series={series} containerRef={{ current: el }} plan={plan} candles={CANDLES} />)
  return { ...r, setVisibleRange, width }
}

function labelBoxes(root) {
  return [...root.querySelectorAll('[data-chart-iq-label]')].map((t) => {
    const x = Number(t.getAttribute('x')), y = Number(t.getAttribute('y')), a = t.getAttribute('text-anchor')
    const w = textWidth(t.textContent)
    const x0 = a === 'end' ? x - w : a === 'middle' ? x - w / 2 : x
    return { text: t.textContent, x0, x1: x0 + w, y }
  })
}

describe('the overlay draws v6 marks through the chart', () => {
  it('default view: five tags, the base box, the trendline, the S/R zone and the gap band; no markers', () => {
    const { container } = mount()
    expect(container.querySelectorAll('[data-chart-iq-tag]')).toHaveLength(5)
    expect(container.querySelectorAll('[data-chart-iq-shape="box"]')).toHaveLength(1)
    expect(container.querySelectorAll('[data-chart-iq-line="line"]')).toHaveLength(1)
    expect(container.querySelector('[data-chart-iq-band="zone"] rect')).not.toBeNull()
    expect(container.querySelector('[data-chart-iq-band="gap"] rect')).not.toBeNull()
    expect(container.querySelectorAll('[data-chart-iq-marker]')).toHaveLength(0)
    expect(container.querySelectorAll('[data-chart-iq-series]')).toHaveLength(0)
    const pivot = container.querySelector('[data-chart-iq-line="pivot"] path')
    expect(pivot.getAttribute('stroke')).toBe(STYLE.pivot.color)
    expect(pivot.getAttribute('stroke-dasharray')).toBe('5 3')
  })
  it('a level is drawn at the chart\'s own y for its price and runs to the price scale', () => {
    const { container } = mount()
    const d = container.querySelector('[data-mark-id="sr:104.00"] path').getAttribute('d')
    expect(d).toBe(`M ${X(FIX.areas.sr[0].d0)} ${(130 - 104) * 6} H ${600 - SCALE_W}`)
  })
  it('the trendline runs 3 bars past the last bar', () => {
    const { container } = mount()
    const d = container.querySelector('[data-chart-iq-line="line"] path').getAttribute('d')
    const xs = [...d.matchAll(/(-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?)/g)].map((m) => Number(m[1]))
    expect(Math.max(...xs)).toBe(X(TIMES[TIMES.length - 1]) + 3 * SPACING)
  })
  it('all six on: markers and the EMAs draw, and the global cap holds', () => {
    const { container } = mount({ areas: ALL })
    expect(container.querySelectorAll('[data-chart-iq-marker]').length).toBeGreaterThan(0)
    expect(container.querySelectorAll('[data-chart-iq-series]')).toHaveLength(2)
    expect(container.querySelectorAll('[data-mark-id]').length).toBeLessThanOrEqual(FIX.budget.desktop.global)
    const now = container.querySelector('[data-mark-id="candle:2026-11-20"] path')
    expect(now.getAttribute('stroke')).toBe(STYLE.candle_now.outline)
  })
  it('line widths stay 1-1.5 px', () => {
    const { container } = mount({ areas: ALL })
    const drawn = [...container.querySelectorAll('[data-chart-iq-line] path, [data-chart-iq-shape] path, [data-chart-iq-band] line, [data-chart-iq-series]')]
      .filter((p) => p.getAttribute('stroke') && p.getAttribute('stroke') !== 'transparent' && p.getAttribute('stroke') !== 'none')
    expect(drawn.length).toBeGreaterThan(5)
    for (const p of drawn) {
      const w = Number(p.getAttribute('stroke-width'))
      expect(w).toBeGreaterThanOrEqual(1); expect(w).toBeLessThanOrEqual(1.5)
    }
  })
})

describe('label placement (C5, C6)', () => {
  for (const [name, areas] of [['default', defaultAreas()], ['all six', ALL]]) {
    it(`${name}: no label over the last 5 bars or under the tag column, and no two labels overlap`, () => {
      const { container, width } = mount({ areas })
      const edge0 = X(TIMES[TIMES.length - 5]) - SPACING / 2
      const edge1 = X(TIMES[TIMES.length - 1]) + SPACING / 2
      const tagLeft = Math.min(...[...container.querySelectorAll('[data-chart-iq-tag] rect')].map((r) => Number(r.getAttribute('x'))))
      const boxes = labelBoxes(container)
      expect(boxes.length).toBeGreaterThan(0)
      for (const b of boxes) {
        expect(b.x1 <= edge0 || b.x0 >= edge1).toBe(true)
        expect(b.x1).toBeLessThanOrEqual(tagLeft)
        expect(b.x0).toBeGreaterThanOrEqual(0); expect(b.x1).toBeLessThanOrEqual(width)
      }
      for (let i = 0; i < boxes.length; i += 1) {
        for (let j = i + 1; j < boxes.length; j += 1) {
          const a = boxes[i], c = boxes[j]
          const overlap = a.x0 < c.x1 && c.x0 < a.x1 && Math.abs(a.y - c.y) < 11
          expect(overlap, `${a.text} / ${c.text}`).toBe(false)
        }
      }
    })
  }
  it('the pattern name is written; S/R and the pivot are never at-mark labels', () => {
    const { container } = mount()
    const texts = labelBoxes(container).map((b) => b.text)
    expect(texts).toContain('Flat base 3w')
    expect(texts.some((t) => /^(R|S|Pivot) /.test(t))).toBe(false)
  })
  it('a dropped label keeps its mark and its hover', () => {
    const { container } = mount({ areas: ALL })
    const doji = container.querySelector('[data-mark-id="candle:2026-11-20"]')
    expect(doji).not.toBeNull()                               // on the last 5 bars: glyph, maybe no text
    fireEvent.pointerEnter(doji)
    expect(screen.getByTestId('chart-iq-hover').textContent).toContain('Doji')
  })
})

describe('yields_to follows the switches (C3)', () => {
  it('the EP marker is hidden while Gaps is on and reappears when it is switched off', () => {
    const on = mount({ areas: { ...defaultAreas() } })
    expect(on.container.querySelector('[data-mark-id="pattern:2026-11-10:ep"]')).toBeNull()
    on.unmount()
    const off = mount({ areas: { ...defaultAreas(), gap: false } })
    expect(off.container.querySelector('[data-mark-id="pattern:2026-11-10:ep"]')).not.toBeNull()
    expect(off.container.querySelector('[data-chart-iq-band="gap"]')).toBeNull()
  })
})

describe('scale, phone and hover', () => {
  it('log scale hides the trend area', () => {
    expect(mount({ log: true }).container.querySelector('[data-chart-iq-line="line"]')).toBeNull()
  })
  it('phone: price-only tags, the phone budget, only the pattern name written', () => {
    const { container } = mount({ width: 390 })
    const tags = [...container.querySelectorAll('[data-chart-iq-tag] text')].map((t) => t.textContent)
    expect(tags).toEqual(['104.00', '112.00', '110.00'])
    expect(labelBoxes(container).every((b) => b.text === 'Flat base 3w')).toBe(true)
  })
  it('hovering a mark shows its card with the engine\'s title and words; leaving hides it', () => {
    const { container } = mount()
    const hitLine = container.querySelector('[data-mark-id="sr:104.00"] path[pointer-events="stroke"]')
    expect(Number(hitLine.getAttribute('stroke-width'))).toBe(6)
    fireEvent.pointerEnter(hitLine)
    const card = screen.getByTestId('chart-iq-hover')
    expect(card.textContent).toContain('Support 104.00')
    expect(card.textContent).toContain('Held 3 times')
    fireEvent.pointerLeave(hitLine)
    expect(screen.queryByTestId('chart-iq-hover')).toBeNull()
  })
  it('no plan, stop, target, record, odds, ATR or random words anywhere in the overlay', () => {
    const { container } = mount({ areas: ALL })
    for (const g of container.querySelectorAll('[data-mark-id], [data-chart-iq-tag]')) fireEvent.pointerEnter(g)
    expect(document.body.textContent).not.toMatch(/Plan|Stop|Target|Record|odds|ATR|random/)
  })
})

describe('layoutTags: pushed apart, never hidden, off-pane prices pinned', () => {
  it('keeps clear tags where they are and pushes crowded ones at least 16 px apart, in price order', () => {
    const out = layoutTags([{ y: 100, price: 50 }, { y: 104, price: 49 }, { y: 200, price: 40 }, { y: 101, price: 49.5 }], 300)
    expect(out.map((o) => o.pinned)).toEqual([null, null, null, null])
    expect(out[0]).toMatchObject({ y: 100, moved: false })
    expect(out[3].y).toBe(100 + TAG_GAP)
    expect(out[1].y).toBe(100 + 2 * TAG_GAP)
    expect(out[2]).toMatchObject({ y: 200, moved: false })
  })
  it('pins a price above the pane to the top and one below to the bottom', () => {
    const out = layoutTags([{ y: -40 }, { y: 150 }, { y: 999 }, { y: null }], 300)
    expect(out.map((o) => o.pinned)).toEqual(['top', null, 'bottom', 'top'])
    const ys = out.map((o) => o.y).sort((a, b) => a - b)
    for (let i = 1; i < ys.length; i += 1) expect(ys[i] - ys[i - 1]).toBeGreaterThanOrEqual(TAG_GAP)
  })
  it('a crowd at the bottom is pushed up from the edge, every tag still placed', () => {
    const out = layoutTags(Array.from({ length: 6 }, () => ({ y: 295 })), 300)
    expect(out).toHaveLength(6)
    expect(Math.max(...out.map((o) => o.y))).toBeLessThanOrEqual(292)
    expect(out.every((o) => Number.isFinite(o.y))).toBe(true)
  })
})

describe('layoutLabels: 4 slots, blocked rects respected, drop rather than overlap', () => {
  const measure = (s) => s.length * 6
  it('takes the first free slot, then the next', () => {
    const slot = (y) => ({ x: 100, y, anchor: 'start' })
    const out = layoutLabels([{ text: 'Aaaa', slots: [slot(50), slot(70)] }, { text: 'Bbbb', slots: [slot(50), slot(70)] }], 600, 300, { measure })
    expect(out[0]).toMatchObject({ y: 50, hidden: false })
    expect(out[1]).toMatchObject({ y: 70, hidden: false })
  })
  it('a label whose every slot is blocked or taken is dropped', () => {
    const blocked = [{ x0: 90, x1: 200, y0: 0, y1: 300 }]
    const out = layoutLabels([{ text: 'Doji', slots: [{ x: 100, y: 50, anchor: 'start' }, { x: 120, y: 80, anchor: 'end' }] }], 600, 300, { blocked, measure })
    expect(out[0].hidden).toBe(true)
    const ok = layoutLabels([{ text: 'Doji', slots: [{ x: 100, y: 50, anchor: 'start' }, { x: 88, y: 80, anchor: 'end' }] }], 600, 300, { blocked, measure })
    expect(ok[0]).toMatchObject({ x: 88, anchor: 'end', hidden: false })
  })
  it('never places text outside the pane', () => {
    const out = layoutLabels([{ text: 'Edge', slots: [{ x: 598, y: 50, anchor: 'start' }, { x: 10, y: 5, anchor: 'start' }] }], 600, 300, { measure })
    expect(out[0].hidden).toBe(true)
  })
})

describe('bowl curve', () => {
  it('the monotone cubic never overshoots its points (the bowl stays on the lows)', () => {
    const pts = [{ x: 0, y: 10 }, { x: 10, y: 40 }, { x: 20, y: 52 }, { x: 30, y: 50 }, { x: 40, y: 30 }, { x: 50, y: 12 }]
    const d = monotonePath(pts)
    const ys = [...d.matchAll(/(-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?)/g)].map((m) => Number(m[2]))
    expect(Math.max(...ys)).toBeLessThanOrEqual(52 + 1e-9)
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(10 - 1e-9)
    expect(monotonePath(pts.slice(0, 2))).toBe('M 0 10 L 10 40')
  })
})

describe('chartIqStyle.json is the C11 table', () => {
  it('names the plan\'s colours', () => {
    expect(STYLE.support.color).toBe('#3fb950'); expect(STYLE.resistance.color).toBe('#f0716b')
    expect(STYLE.trend.color).toBe('#58a6ff'); expect(STYLE.pattern.color).toBe('#d2a8ff')
    expect(STYLE.pivot.color).toBe('#e3b341'); expect(STYLE.gap.color).toBe('#8b949e')
    expect(STYLE.ema10.color).toBe('#c9d1d9'); expect(STYLE.ema20.color).toBe('#8b949e')
  })
})
