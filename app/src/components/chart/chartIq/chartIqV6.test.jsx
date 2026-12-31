// Chart IQ v6 overlay rails (BUILD-PLAN U8): the marks really render through the chart's own coordinates, the tag column
// never hides a tag, no at-mark text over the last 10 bars (v9; was 5) or under the tag column, yields_to follows the switches, log
// mode hides trend, phone shows price-only tags, hover cards carry the engine's words, widths stay 1-1.5 px, and no
// plan/odds words reach the DOM. The payload is SYNTHETIC (__fixtures__/syntheticV6.json).
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import FIX from './__fixtures__/syntheticV6.json'
import ChartIqOverlay, { layoutTags, layoutLabels, monotonePath, textWidth, TAG_GAP, arcPath, clipToPane } from './ChartIqOverlay'
import { __setChartIqFrameOnPressForTests, askChartIqFrame, carriedView, frameRange, pressFrame } from './chartIqFrame'
import { buildPlan, defaultAreas, AREAS, STYLE, EDGE_BARS, PROJ_MAX_BARS } from './chartIqPlan'

beforeAll(() => {
  globalThis.ResizeObserver = globalThis.ResizeObserver || class { observe() {} disconnect() {} }
})

const TIMES = FIX.bars.map((b) => b.t)
const CANDLES = FIX.bars.map((b) => ({ time: b.t, open: b.o, high: b.h, low: b.l, close: b.c }))
const ALL = Object.fromEntries(AREAS.map((a) => [a.id, true]))
const SPACING = 8
const X = (t) => { const k = TIMES.indexOf(t); return k < 0 ? null : 10 + k * SPACING }
const PANE_H = 300
afterEach(() => __setChartIqFrameOnPressForTests(null))
const SCALE_W = 60

function mount({ areas = defaultAreas(), width = 800, log = false, price = (p) => (130 - p) * 6, payload = FIX } = {}) {
  const setVisibleRange = vi.fn()
  const setVisibleLogicalRange = vi.fn()
  const ts = { timeToCoordinate: X, options: () => ({ barSpacing: SPACING }), subscribeVisibleTimeRangeChange() {},
    subscribeVisibleLogicalRangeChange() {}, unsubscribeVisibleTimeRangeChange() {}, unsubscribeVisibleLogicalRangeChange() {},
    setVisibleLogicalRange }
  const chart = {
    timeScale: () => ts,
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
  const plan = buildPlan(payload, TIMES, areas)
  const r = render(<ChartIqOverlay chart={chart} series={series} containerRef={{ current: el }} plan={plan} candles={CANDLES} />)
  return { ...r, setVisibleRange, setVisibleLogicalRange, width, plan, chart, series, el }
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
  it('default view: five tags, the base box, the trendline, the S/R zone and the gap band; no markers with candles and cycle off', () => {
    expect(mount().container.querySelectorAll('[data-chart-iq-marker]').length).toBeGreaterThan(0)   // on by default (12/08)
    const { container } = mount({ areas: { ...defaultAreas(), candle: false, cycle: false } })
    expect(container.querySelectorAll('[data-chart-iq-tag]')).toHaveLength(5)
    expect(container.querySelectorAll('[data-chart-iq-shape="box"]')).toHaveLength(1)
    expect(container.querySelectorAll('[data-chart-iq-line="line"]')).toHaveLength(1)
    expect(container.querySelector('[data-chart-iq-band="zone"] rect')).not.toBeNull()
    expect(container.querySelector('[data-chart-iq-band="gap"] rect')).not.toBeNull()
    expect(container.querySelectorAll('[data-chart-iq-marker]')).toHaveLength(0)
    expect(container.querySelectorAll('[data-chart-iq-series]')).toHaveLength(0)
    const pivot = container.querySelector('[data-chart-iq-line="pivot"] path')
    expect(pivot.getAttribute('stroke')).toBe(STYLE.pattern.pivot)
    expect(pivot.getAttribute('stroke-dasharray')).toBe('6 3')
    expect(container.querySelector('[data-chart-iq-buyzone]')).not.toBeNull()       // the pivot's 5% buy zone
    expect(container.querySelector('[data-chart-iq-band="gap"]').getAttribute('data-gap-state')).toBe('untagged')
    expect(container.querySelector('[data-chart-iq-event="PEG"]')).not.toBeNull()   // the gap-day word
  })
  it('a level is drawn at the chart\'s own y for its price and runs to the price scale', () => {
    const { container } = mount()
    const d = container.querySelector('[data-mark-id="sr:104.00"] path').getAttribute('d')
    expect(d).toBe(`M ${X(FIX.areas.sr[0].d0)} ${(130 - 104) * 6} H ${800 - SCALE_W}`)
  })
  it('the trendline projection runs 3 bars past the last bar', () => {
    const { container } = mount()
    const d = container.querySelector('[data-chart-iq-line="line"] path[data-proj]').getAttribute('d')
    const xs = [...d.matchAll(/(-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?)/g)].map((m) => Number(m[1]))
    expect(Math.max(...xs)).toBe(X(TIMES[TIMES.length - 1]) + 3 * SPACING)
  })
  it('all six on: markers and the EMAs draw, and the global cap holds', () => {
    const { container } = mount({ areas: ALL })
    expect(container.querySelectorAll('[data-chart-iq-marker]').length).toBeGreaterThan(0)
    expect(container.querySelectorAll('[data-chart-iq-series]')).toHaveLength(2)
    expect(container.querySelectorAll('[data-mark-id]').length).toBeLessThanOrEqual(FIX.budget.desktop.global)
    const now = container.querySelector('[data-mark-id="candle:2026-11-20"] path')
    expect(now.getAttribute('stroke')).toBe(STYLE.candle_mark.pending_ring)
  })
  it('line widths stay 1-1.5 px', () => {
    const { container } = mount({ areas: ALL })
    const drawn = [...container.querySelectorAll('[data-chart-iq-line] path, [data-chart-iq-shape] path, [data-chart-iq-band] path, [data-chart-iq-series]')]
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
    it(`${name}: no label over the last 10 bars or under the tag column, and no two labels overlap`, () => {
      const { container, width } = mount({ areas })
      expect(EDGE_BARS).toBe(10)
      const edge0 = X(TIMES[TIMES.length - EDGE_BARS]) - SPACING / 2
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
  it('the PEG marker is hidden while Gaps (which prints PEG) is on and reappears when it is switched off', () => {
    const on = mount({ areas: { ...defaultAreas() } })
    expect(on.container.querySelector('[data-mark-id="pattern:2026-11-10:peg"]')).toBeNull()
    on.unmount()
    const off = mount({ areas: { ...defaultAreas(), gap: false } })
    expect(off.container.querySelector('[data-mark-id="pattern:2026-11-10:peg"]')).not.toBeNull()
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

describe('chartIqStyle.json is the v8 table (UCT Signature, owner 12/10)', () => {
  it('up / down are the Signature pair, reference lines grey, the event AVWAP steel-blue', () => {
    expect(STYLE.sr.support).toBe('#3fbf9a'); expect(STYLE.sr.resistance).toBe('#e8665a')
    expect(STYLE.gap.tagged_up.edge).toBe('#3fbf9a'); expect(STYLE.gap.tagged_down.edge).toBe('#e8665a')
    expect(STYLE.trend.color).toBe('#a9a59b'); expect(STYLE.gap.untagged.edge).toBe('#93939a')
    expect(STYLE.ref.avwap_event).toBe('#6ba3be'); expect(STYLE.theme.font).toBe('Instrument Sans')
  })
  it('gold (var(--ut-gold)) only on the key call: the pivot, its buy zone and the setup triangle; never on the rest', () => {
    const gold = '#dcbb5e'
    expect(STYLE.pattern.pivot).toBe(gold); expect(STYLE.pattern.setup).toBe(gold)
    const all = JSON.stringify(STYLE).toLowerCase()
    expect(all.split(gold).length - 1).toBe(2)
    expect(all).not.toMatch(/#00ff00|#ff0000|#00e5ff|#b26bff|#f778ba|#c792ea/)   // the neon of v7 is gone
  })
})

describe('v9 display round (judge 12/08 defects 3-5): shapes, projections, framing, chips', () => {
  it('a base draws as a box (one closed rectangle), never a zigzag through its pivots, and no pivot dots', () => {
    const { container } = mount()
    const g = container.querySelector('[data-chart-iq-shape="box"]')
    const d = g.querySelector('path').getAttribute('d')
    expect((d.match(/L/g) || []).length).toBe(4)                         // M + 4 L: the rectangle
    expect(g.querySelectorAll('circle')).toHaveLength(0)
  })
  it('a cup draws as one arc (two curves), not a polyline', () => {
    const d = arcPath({ x: 0, y: 10 }, { x: 50, y: 100 }, { x: 100, y: 12 })
    expect(d.startsWith('M 0 10')).toBe(true)
    expect((d.match(/C/g) || []).length).toBe(2)
    expect(d).not.toMatch(/ L /)
    expect(d.endsWith('100 12')).toBe(true)
  })
  it('a projection stops where its line leaves the price pane', () => {
    const along = (x) => 100 - x                                         // price falls 1 per px
    const toY = (p) => (130 - p) * 6                                      // y = 180 + 6x: off a 300 px pane past x = 20
    expect(clipToPane(0, 100, along, toY, 300)).toBe(20)
    expect(clipToPane(0, 10, along, toY, 300)).toBe(10)                  // on the pane all the way: the full reach
    expect(clipToPane(30, 60, along, toY, 300)).toBe(30)                  // already off: no projection
  })
  it(`a projection never runs past ${PROJ_MAX_BARS} bars, whatever extend_bars says`, () => {
    const p = JSON.parse(JSON.stringify(FIX))
    const tr = p.areas.trend.find((m) => m.type === 'line')
    tr.detail = { ...(tr.detail || {}), extend_bars: 60 }
    const { container } = mount({ payload: p, width: 2000 })
    const d = container.querySelector('[data-chart-iq-line="line"] path[data-proj]')
    if (d) {
      const xs = [...d.getAttribute('d').matchAll(/(-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?)/g)].map((m) => Number(m[1]))
      expect(Math.max(...xs)).toBeLessThanOrEqual(X(TIMES[TIMES.length - 1]) + PROJ_MAX_BARS * SPACING + 1e-6)
    }
  })
  it('with its key off the chart opens on the plan\'s default frame once per payload, then leaves the user\'s pan / zoom alone', () => {
    __setChartIqFrameOnPressForTests(false)
    expect(frameRange(1260, 126)).toEqual({ from: 1260 - 126 - 0.5, to: 1259 + 3 })
    expect(frameRange(60, 126)).toEqual({ from: -0.5, to: 62 })           // fewer bars than the frame: all of them
    expect(frameRange(0, 126)).toBeNull()
    const { setVisibleLogicalRange, rerender, chart, series, el, plan } = mount()
    expect(setVisibleLogicalRange).toHaveBeenCalledTimes(1)
    expect(setVisibleLogicalRange.mock.calls[0][0]).toEqual(frameRange(TIMES.length, plan.viewBars))
    rerender(<ChartIqOverlay chart={chart} series={series} containerRef={{ current: el }} plan={plan} candles={CANDLES} />)
    expect(setVisibleLogicalRange).toHaveBeenCalledTimes(1)
  })
  it('a stock opened moves nothing; only a press on the button asks for the frame, and never for fewer candles (chartIqFrame.js)', () => {
    expect(mount().setVisibleLogicalRange).not.toHaveBeenCalled()
    // 829 days, the newest at 828: about six months in view with room at the right
    const view = { from: 706.93, to: 834.43, last: 828 }
    expect(pressFrame(view, 126)).toBeNull()                                              // in view already
    expect(pressFrame(view, 12)).toBeNull()                                               // an answer of 12 days
    expect(pressFrame(view, 200)).toEqual({ from: 628.5, to: 834.43 })                    // a pattern that began before it
    expect(pressFrame({ from: 700, to: 828.2, last: 828 }, 200)).toEqual({ from: 628.5, to: 831 })
    expect(pressFrame({ from: 300, to: 500, last: 828 }, 12)).toEqual({ from: 631, to: 831 })   // looking at the past: to the newest, as wide as it was
    expect(pressFrame({ from: -70, to: 55, last: 48 }, 126)).toBeNull()                   // a young stock: all of it is in view
    expect(pressFrame(null, 126)).toBeNull()
  })
  it('a view Chart IQ set is carried to the next stock at the width the member had, whatever the axis did since; a zoom of the member\'s own is kept', () => {
    let range = { from: 700, to: 828.5 }, px = 900
    const ts = { getVisibleLogicalRange: () => range, setVisibleLogicalRange: (r) => { range = r }, width: () => px, timeToIndex: () => 822, timeToCoordinate: X, options: () => ({}),
      subscribeVisibleTimeRangeChange() {}, subscribeVisibleLogicalRangeChange() {}, unsubscribeVisibleTimeRangeChange() {}, unsubscribeVisibleLogicalRangeChange() {} }
    const chart = { timeScale: () => ts, priceScale: () => ({ width: () => SCALE_W }) }
    const series = { dataByIndex: () => ({ time: TIMES.at(-1), open: 1 }), priceToCoordinate: () => 1, coordinateToPrice: () => 1, getPane: () => ({ getHeight: () => PANE_H, paneIndex: () => 0 }),
      priceScale: () => ({ options: () => ({ mode: 0 }), applyOptions() {} }) }
    const el = document.createElement('div')
    const show = (plan) => render(<ChartIqOverlay chart={chart} series={series} containerRef={{ current: el }} plan={plan} candles={CANDLES} />)
    askChartIqFrame(chart, series, FIX.ticker)
    const plan = { ...buildPlan(FIX, TIMES, defaultAreas()), viewBars: 200 }
    // (the answer ends on another day than the chart: nothing yet)
    const early = show({ ...plan, lastT: '2020-01-02' })
    expect(range).toEqual({ from: 700, to: 828.5 })
    early.unmount()
    show(plan)
    expect(range).toEqual({ from: 622.5, to: 828.5 })
    expect(carriedView(chart, range)).toEqual({ from: 700, to: 828.5 })
    px = 891                                                                              // the price labels grew: 1% fewer candles, on every chart
    const seen = { from: 828.5 - 206 * 0.99, to: 828.5 }
    expect(carriedView(chart, seen).from).toBeCloseTo(828.5 - 128.5 * 0.99, 6)
    const zoomed = { from: 700, to: 828.5 }
    expect(carriedView(chart, zoomed)).toBe(zoomed)
    expect(carriedView({}, seen)).toBe(seen)
  })
  it('a pattern chip never covers a candle (layoutLabels `avoid`)', () => {
    const candle = { x0: 0, x1: 100, y0: 0, y1: 40 }
    const [a] = layoutLabels([{ text: 'Flat base 3w', pad: 10, avoid: [candle],
      slots: [{ x: 10, y: 20, anchor: 'start' }, { x: 10, y: 80, anchor: 'start' }] }], 400, 300, { measure: () => 60 })
    expect(a).toMatchObject({ y: 80, hidden: false })
  })
})

// ---- roadmap items 1, 2, 13 (12/08): the Focus view, "The chart's levels" card and the now chip -------------------------
import { selectMarks, focusMarks, wilderAtr, nowChip, planRows, positionPct, clampRisk, defaultLayers, saveView, loadRisk,
  VIEW_KEY, RISK_KEY, FOCUS_MAX } from './chartIqPlan'
import { ChartIqPlanCard, ChartIqViewToggle } from './ChartIqPlanCard'

const PLAN = {
  side: 'long', status: 'trigger', note: null, risk_pct: 1, max_risk_pct: 2, max_position_pct: 25, close: 107.7, atr: 2,
  atr_pct: 1.9, adr_pct: 2.1, education: 'Education only, not advice.',
  trigger: { price: 110, source: 'pivot', label: 'Flat base pivot', state: 'waiting', d: '2026-11-23', mark_id: 'pattern:2026-11-02:pivot' },
  fails_below: { price: 101.2, why: 'the base fails on a close under it' },
  stops: [
    { kind: 'tight', price: 106.7, why: "the day's low", pct: 3.0, atr: 1.65, over_atr: true, position_pct: 25, capped: true },
    { kind: 'structure', price: 98, why: 'under the holding support 98.00', pct: 10.91, atr: 6, over_atr: true, position_pct: 9.2, capped: false, mark_id: 'sr:98.00' },
  ],
  structure_note: null, room: { price: 125, why: 'resistance 125.00', pct: 13.64, atr: 7.5, vs_stop: 4.5, mark_id: 'sr:125.00' }, room_note: null,
  anatomy: { name: 'Flat base', base_count: 3, late_stage: true, weeks: 7.2, depth_pct: 12.4, advance_pct: 41.0, contractions: [24, 11, 5], dryup: 0.6 },
}
const NO_TRIGGER = { ...PLAN, status: 'no trigger', note: 'no trigger', trigger: null, fails_below: null, stops: [], room: null, anatomy: null }
const ids = (sel) => sel.map((x) => x.m.id)

describe('Focus view (compose.focus_marks is the reference)', () => {
  it('Full stays the default: no view key means the existing selection, unchanged', () => {
    window.localStorage.removeItem(VIEW_KEY)
    expect(defaultLayers().view).toBeUndefined()
    expect(ids(selectMarks(FIX, defaultAreas()))).toEqual(ids(selectMarks(FIX, { ...defaultAreas(), view: 'full' })))
    saveView('focus')
    expect(defaultLayers().view).toBe('focus')
    window.localStorage.removeItem(VIEW_KEY)
  })
  it('draws the base + pivot, the nearest S and R, the top trendline and a second support; never candles or cycle', () => {
    const got = selectMarks(FIX, { ...ALL, view: 'focus' }).map((x) => x.m)
    expect(got.filter((m) => ['candle', 'cycle'].includes(m.area))).toEqual([])
    expect(got.filter((m) => m.area === 'trend').map((m) => m.id)).toEqual(['trend:2026-09-03:support'])   // r13 fix 1
    const nonGap = got.filter((m) => m.area !== 'gap').map((m) => m.id)
    expect(nonGap).toEqual(expect.arrayContaining(['pattern:2026-11-02:box', 'pattern:2026-11-02:pivot', 'sr:104.00', 'sr:112.00']))
    expect(nonGap).toContain('sr:98.00')                         // r13 fix 2: the second support (base floor)
    expect(nonGap).not.toContain('sr:125.00')                    // the far resistance is Full-only
    const close = FIX.bars[FIX.bars.length - 1].c
    const near = (m) => (m.lo <= close && close <= m.hi ? 0 : Math.min(Math.abs(close - m.lo), Math.abs(close - m.hi)))
    for (const g of got.filter((m) => m.area === 'gap')) expect(near(g)).toBeLessThanOrEqual(2 * wilderAtr(FIX.bars))
  })
  it("follows the plan: its trigger and structure-stop marks are drawn, at most FOCUS_MAX items", () => {
    const p = { ...FIX, plan: { ...PLAN, trigger: { ...PLAN.trigger, mark_id: 'sr:125.00' } } }
    const got = focusMarks(p, ALL).map((m) => m.id)
    expect(got).toEqual(expect.arrayContaining(['sr:125.00', 'sr:98.00']))
    const items = got.filter((id) => !id.startsWith('gap:') && !id.startsWith('trend:') && id !== 'pattern:2026-11-02:pivot')   // base + pivot = one item
    expect(items.length).toBeLessThanOrEqual(FOCUS_MAX + 1)          // r13: + one second support (and the trendline, excluded)
  })
  it('a switch turned off stays off in Focus', () => {
    expect(focusMarks(FIX, { ...defaultAreas(), sr: false }).filter((m) => m.area === 'sr')).toEqual([])
  })
  it('the overlay in Focus draws no candle or cycle glyph, no ribbon and no EMAs', () => {
    const { container } = mount({ areas: { ...ALL, view: 'focus' } })
    expect(container.querySelectorAll('[data-chart-iq-marker="candle"], [data-chart-iq-marker="cycle"]')).toHaveLength(0)
    expect(container.querySelectorAll('[data-chart-iq-ribbon], [data-chart-iq-series]')).toHaveLength(0)
    expect(container.querySelectorAll('[data-chart-iq-line="line"]')).toHaveLength(1)   // r13 fix 1: the top trendline
  })
  it('the panel control writes the view through onLayer and remembers it', () => {
    const seen = []
    render(<ChartIqViewToggle layers={defaultAreas()} onLayer={(id, v) => seen.push([id, v])} />)
    expect(screen.getByTestId('chart-iq-view').getAttribute('data-view')).toBe('full')
    fireEvent.click(screen.getByRole('button', { name: 'View: Full' }))
    fireEvent.click(screen.getByRole('option', { name: 'Focus' }))
    expect(seen).toEqual([['view', 'focus']])
    expect(window.localStorage.getItem(VIEW_KEY)).toBe('focus')
    window.localStorage.removeItem(VIEW_KEY)
  })
})

describe('the now chip (item 13)', () => {
  it('says the cycle and today\'s candle in one line', () => {
    expect(nowChip(FIX)).toBe('Kell: Testing the EMAs · today: A doji on the latest bar')
  })
  it('leads with the base anatomy: count with the late-stage flag, weeks, depth vs the advance, contractions', () => {
    const s = nowChip({ ...FIX, plan: PLAN })
    expect(s).toMatch(/^Flat base · 3rd base \(late stage\) · 7w · 12% deep vs a 41% advance · 3T 24-11-5% · volume drying up · Kell: /)
    expect(s).not.toMatch(/score|odds|win rate|probab/i)
  })
})

describe("the chart's levels (item 2, owner ruling D1)", () => {
  it('says "no trigger" and nothing else when there is none', () => {
    const c = planRows(NO_TRIGGER, 1)
    expect(c.none).toBe('no trigger')
    expect(c.rows).toEqual([])
    expect(c.foot).toBe('Education only, not advice.')
  })
  it('size is the UCT formula at the member\'s risk: Position % = Risk % / Stop %, capped, risk at most 2%', () => {
    expect(positionPct(1, 8)).toEqual({ pct: 12.5, capped: false })
    expect(positionPct(1, 3)).toEqual({ pct: 25, capped: true })
    expect(positionPct(5, 8)).toEqual(positionPct(2, 8))
    expect(clampRisk('abc')).toBe(1)
    const rows = planRows(PLAN, 0.5).rows
    expect(rows.map((r) => r.k)).toEqual(['Trigger', 'Fails below', 'Tight stop', 'Size (tight)', 'Structure stop', 'Size (structure)', 'Room'])
    expect(rows.find((r) => r.k === 'Size (tight)').v).toBe('16.7% of the account')
    expect(rows.find((r) => r.k === 'Tight stop').warn).toMatch(/over 1 ATR/)
    expect(rows.find((r) => r.k === 'Structure stop').warn).toBeNull()
    expect(JSON.stringify(rows)).not.toMatch(/odds|win rate|probab|target|score/i)
  })
  it('the card is separate, labelled, says Education only, and the member\'s risk % changes the size and sticks', () => {
    window.localStorage.removeItem(RISK_KEY)
    window.localStorage.setItem('uct.chartIq.planCardOpen', '1')
    render(<ChartIqPlanCard plan={PLAN} />)
    const card = screen.getByTestId('chart-iq-plan-card')
    expect(card.textContent).toContain("The chart's levels")
    expect(card.textContent).toContain('Education only, not advice.')
    expect(card.textContent).toContain('25.0% of the account')
    const input = screen.getByTestId('chart-iq-plan-risk')
    fireEvent.change(input, { target: { value: '0.5' } })
    fireEvent.blur(input)
    expect(card.textContent).toContain('16.7% of the account')
    expect(loadRisk()).toBe(0.5)
    fireEvent.change(input, { target: { value: '9' } })
    fireEvent.blur(input)
    expect(loadRisk()).toBe(2)
    window.localStorage.removeItem(RISK_KEY)
  })
  it('the overlay docks the card and the chip on a daily chart; a weekly chart carries no levels card', () => {
    window.localStorage.setItem('uct.chartIq.planCardOpen', '1')
    const { container } = mount({ payload: { ...FIX, plan: PLAN } })
    expect(container.querySelector('[data-testid="chart-iq-plan-card"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="chart-iq-now-chip"]').textContent).toContain('Kell: ')
    expect(buildPlan({ ...FIX, plan: PLAN }, TIMES, defaultAreas(), { weekly: true }).plan).toBeNull()
    expect(container.querySelector('[data-testid="chart-iq-plan-card"]').textContent).not.toMatch(/odds|win rate|probab|target/i)
  })
  it('phone (Lane Y5): the now line and the levels card fold behind one IQ chip; a tap opens them, a tap folds them', () => {
    window.localStorage.setItem('uct.chartIq.planCardOpen', '1')
    const { container } = mount({ payload: { ...FIX, plan: PLAN }, width: 390 })
    const fold = screen.getByTestId('chart-iq-phone-fold')
    expect(fold.getAttribute('aria-expanded')).toBe('false')
    expect(container.querySelector('[data-testid="chart-iq-plan-card"]')).toBeNull()
    expect(container.querySelector('[data-testid="chart-iq-now-chip"]')).toBeNull()
    fireEvent.click(fold)
    expect(container.querySelector('[data-testid="chart-iq-plan-card"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="chart-iq-now-chip"]')).not.toBeNull()
    fireEvent.click(screen.getByTestId('chart-iq-phone-fold'))
    expect(container.querySelector('[data-testid="chart-iq-plan-card"]')).toBeNull()
    window.localStorage.removeItem('uct.chartIq.planCardOpen')
  })
  it('desktop width keeps the dock open with no IQ fold chip', () => {
    const { container } = mount({ payload: { ...FIX, plan: PLAN } })
    expect(container.querySelector('[data-testid="chart-iq-phone-fold"]')).toBeNull()
    expect(container.querySelector('[data-testid="chart-iq-plan-card"]')).not.toBeNull()
  })
  it('starts folded to its one-line header (owner 12/10: open, it covered a third of the chart); opening it sticks', () => {
    window.localStorage.removeItem('uct.chartIq.planCardOpen')
    render(<ChartIqPlanCard plan={PLAN} />)
    expect(screen.getByTestId('chart-iq-plan-toggle').getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByTestId('chart-iq-plan-risk')).toBeNull()
    expect(screen.getByTestId('chart-iq-plan-card').textContent).toMatch(/trigger/)
    fireEvent.click(screen.getByTestId('chart-iq-plan-toggle'))
    expect(window.localStorage.getItem('uct.chartIq.planCardOpen')).toBe('1')
    window.localStorage.removeItem('uct.chartIq.planCardOpen')
  })
  it('without a trigger the card says so', () => {
    window.localStorage.setItem('uct.chartIq.planCardOpen', '1')
    render(<ChartIqPlanCard plan={NO_TRIGGER} />)
    expect(screen.getByTestId('chart-iq-plan-none').textContent).toBe('no trigger')
    expect(screen.queryByTestId('chart-iq-plan-risk')).toBeNull()
  })
})

// ---- the click-to-pin mark card (roadmap items 8, 9; 12/08): why, numbers, "Set alert" through the drawing-alert path with
// the geometry frozen, "This is wrong" with the mark id. fetch is stubbed; nothing leaves the test.
import { waitFor } from '@testing-library/react'
import { afterEach, beforeEach } from 'vitest'

describe('the click-to-pin mark card', () => {
  let calls
  let realFetch
  beforeEach(() => {
    calls = []
    realFetch = globalThis.fetch
    globalThis.fetch = vi.fn(async (url, init) => {
      calls.push({ url: String(url), body: init && init.body ? JSON.parse(init.body) : null })
      return { ok: true, status: 200, json: async () => (String(url).includes('feedback') ? { vote: 'partly', note: 'x', mark_ids: [] } : { id: 7 }) }
    })
  })
  afterEach(() => { globalThis.fetch = realFetch })
  const hitOf = (container, id) => container.querySelector(`[data-mark-id="${id}"] [data-ciq-hit]`) ||
    container.querySelector(`[data-mark-id="${id}"][data-ciq-hit]`)
  const LAST_CLOSE = CANDLES[CANDLES.length - 1].close
  const statusText = () => (screen.getByTestId('chart-iq-mark-card').querySelector('[role="status"]') || {}).textContent || ''

  it('a click pins the card: the title, the why, the numbers, Set alert and This is wrong; the hover card steps aside', () => {
    const { container } = mount()
    const hit = hitOf(container, 'sr:104.00')
    fireEvent.pointerEnter(hit)
    fireEvent.click(hit)
    const card = screen.getByTestId('chart-iq-mark-card')
    expect(card.getAttribute('data-mark-id')).toBe('sr:104.00')
    expect(card.textContent).toContain('Support 104.00')
    expect(screen.getByTestId('chart-iq-mark-why').textContent).toContain('Held 3 times')
    expect(screen.getByTestId('chart-iq-mark-facts').textContent).toContain('104.00')
    expect(screen.getByRole('button', { name: 'Set alert at 104.00' })).not.toBeNull()
    expect(screen.getByRole('button', { name: 'This is wrong' })).not.toBeNull()
    expect(screen.queryByTestId('chart-iq-hover')).toBeNull()
    expect(card.textContent).not.toMatch(/odds|win rate|probab|Target|Record|random/)
  })

  it('a tap pins it (touch has no hover), and the same tap again closes it', () => {
    const { container } = mount()
    const hit = hitOf(container, 'sr:104.00')
    fireEvent.click(hit)
    expect(screen.getByTestId('chart-iq-mark-card')).not.toBeNull()
    fireEvent.pointerDown(hit)
    expect(screen.getByTestId('chart-iq-mark-card')).not.toBeNull()     // a pointer-down on a mark is the mark's own click
    fireEvent.click(hit)
    expect(screen.queryByTestId('chart-iq-mark-card')).toBeNull()
  })

  it('Escape and a pointer-down outside close it; a pointer-down inside does not', () => {
    const { container } = mount()
    fireEvent.click(hitOf(container, 'sr:104.00'))
    fireEvent.pointerDown(screen.getByTestId('chart-iq-mark-why'))
    expect(screen.getByTestId('chart-iq-mark-card')).not.toBeNull()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByTestId('chart-iq-mark-card')).toBeNull()
    fireEvent.click(hitOf(container, 'sr:104.00'))
    fireEvent.pointerDown(document.body)
    expect(screen.queryByTestId('chart-iq-mark-card')).toBeNull()
  })

  it('Escape belongs to a dialog above the chart while one is open', () => {
    const { container } = mount()
    fireEvent.click(hitOf(container, 'sr:104.00'))
    const dlg = document.createElement('div'); dlg.setAttribute('role', 'dialog'); dlg.setAttribute('aria-modal', 'true')
    document.body.appendChild(dlg)
    try {
      fireEvent.keyDown(window, { key: 'Escape' })
      expect(screen.getByTestId('chart-iq-mark-card')).not.toBeNull()
    } finally { dlg.remove() }
  })

  it('Set alert on a level posts a FIXED line alert through /api/watchlist-alerts: no drawing_id, the side from the last close', async () => {
    const { container } = mount()
    fireEvent.click(hitOf(container, 'sr:104.00'))
    fireEvent.click(screen.getByRole('button', { name: 'Set alert at 104.00' }))
    await waitFor(() => expect(calls.length).toBe(1))
    expect(calls[0].url).toBe('/api/watchlist-alerts')
    expect(calls[0].body).toEqual({ sym: 'TEST', direction: LAST_CLOSE > 104 ? 'below' : 'above', alert_type: 'line', target_price: 104 })
    await waitFor(() => expect(statusText()).toMatch(/Alert set/))
  })

  it('the pivot alerts at its price, above the last close', async () => {
    const { container } = mount()
    fireEvent.click(hitOf(container, 'pattern:2026-11-02:pivot'))
    fireEvent.click(screen.getByRole('button', { name: 'Set alert at the pivot 110.00' }))
    await waitFor(() => expect(calls.length).toBe(1))
    expect(calls[0].body).toMatchObject({ alert_type: 'line', target_price: 110, direction: 'above' })
    expect(calls[0].body).not.toHaveProperty('drawing_id')
  })

  it('a gap offers both edges', async () => {
    const { container } = mount()
    fireEvent.click(hitOf(container, 'gap:2026-11-10'))
    expect(screen.getByRole('button', { name: 'Set alert at the top 106.20' })).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Set alert at the bottom 105.00' }))
    await waitFor(() => expect(calls.length).toBe(1))
    expect(calls[0].body).toMatchObject({ alert_type: 'line', target_price: 105, direction: 'below' })
  })

  it('an unbroken trend line alerts as a SLOPED line frozen on its anchors (noon ET of each anchor day)', async () => {
    const { container } = mount()
    fireEvent.click(hitOf(container, 'trend:2026-09-03:support'))
    fireEvent.click(screen.getByRole('button', { name: 'Set alert on this line' }))
    await waitFor(() => expect(calls.length).toBe(1))
    const b = calls[0].body
    expect(b).toMatchObject({ sym: 'TEST', alert_type: 'trendline', anchor_p1: 90, anchor_p2: 98.4,
      anchor_t1: Date.UTC(2026, 8, 3, 16) / 1000, anchor_t2: Date.UTC(2026, 9, 13, 16) / 1000 })
    expect(b).not.toHaveProperty('drawing_id')
    expect(b.direction).toBe('below')                                     // the line runs ~107 on the last bar, the close is above
  })

  it('a pattern drawing or a glyph carries no alert, only This is wrong', () => {
    const { container } = mount({ areas: ALL })
    fireEvent.click(hitOf(container, 'pattern:2026-11-02:box'))
    expect(screen.queryByRole('button', { name: /Set alert/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'This is wrong' })).not.toBeNull()
    fireEvent.click(hitOf(container, 'candle:2026-11-20'))
    expect(screen.getByTestId('chart-iq-mark-card').getAttribute('data-mark-id')).toBe('candle:2026-11-20')
    expect(screen.queryByRole('button', { name: /Set alert/ })).toBeNull()
  })

  it('This is wrong posts the mark id with the optional reason to the Chart IQ feedback endpoint', async () => {
    const { container } = mount()
    fireEvent.click(hitOf(container, 'pattern:2026-11-02:box'))
    fireEvent.click(screen.getByRole('button', { name: 'This is wrong' }))
    fireEvent.click(screen.getByRole('radio', { name: 'Not a pattern' }))
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(calls.length).toBe(1))
    expect(calls[0].url).toBe('/api/chart-iq/TEST/feedback')
    expect(calls[0].body).toEqual({ asof: FIX.asof, vote: 'partly', note: 'Wrong mark pattern:2026-11-02:box: not a pattern',
      version: FIX.version, mark_ids: ['pattern:2026-11-02:box'] })
    await waitFor(() => expect(statusText()).toMatch(/Noted/))
  })
})
