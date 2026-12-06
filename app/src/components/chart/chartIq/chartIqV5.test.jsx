// Chart IQ v5 (the rebuilt engine) on the existing overlay: the admin-only engine switch, its fetch key, the v5 base's buy
// zone, and the grade table. The server serves ?engine=v5 to admins only (tests/test_chart_iq_router.py); here the client.
import { describe, it, expect, afterEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { buildPlan, defaultLayers, levelsOnly } from './chartIqPlan'
import ChartIqOverlay from './ChartIqOverlay'
import { chartIqKey, getChartIqEngine, setChartIqEngine } from '../../../hooks/useChartIq'
import ChartIqPanel, { EngineSwitch } from './ChartIqPanel'

const BARS = ['2026-10-26', '2026-10-27', '2026-10-28', '2026-10-29', '2026-10-30']
const BASE = { kind: 'base', ptype: 'Flat base', start: '2026-10-26', end: '2026-10-30', line: 100, buy_point: 100, low: 90,
  line_start: '2026-10-26', state: 'forming', src: 'v5', buy_zone: [100, 105] }

afterEach(() => window.localStorage.clear())

describe('v5 engine switch', () => {
  it('the key asks for v5 only when the switch says so', () => {
    expect(chartIqKey('abc', 'D', true)).toBe('/api/chart-iq/ABC')
    expect(chartIqKey('abc', 'D', true, 'v5')).toBe('/api/chart-iq/ABC?engine=v5')
    expect(chartIqKey('abc', '5', true, 'v5')).toBe(null)
    expect(chartIqKey('abc', 'D', false, 'v5')).toBe(null)
  })

  it('v5 is the default; v4 persists only when chosen, and an old saved v5 reads as the default', () => {
    expect(getChartIqEngine()).toBe('v5')
    setChartIqEngine('')
    expect(getChartIqEngine()).toBe('')
    expect(window.localStorage.getItem('uct.chartIq.engine')).toBe('v4')
    setChartIqEngine('v5')
    expect(getChartIqEngine()).toBe('v5')
    window.localStorage.setItem('uct.chartIq.engine', 'v5')
    expect(getChartIqEngine()).toBe('v5')
  })

  it('the buttons set the engine', () => {
    render(<EngineSwitch engine="v5" version="v5.4" />)
    fireEvent.click(screen.getByRole('button', { name: 'v4 (old)' }))
    expect(getChartIqEngine()).toBe('')
    fireEvent.click(screen.getByRole('button', { name: 'v5' }))
    expect(getChartIqEngine()).toBe('v5')
  })

  it('shows only on an admin read (one carrying raw)', () => {
    const data = { ticker: 'ABC', asof: '2026-10-30', thesis: 'A read. More.', card: [], clean: [] }
    const { unmount } = render(<ChartIqPanel data={data} layers={defaultLayers()} onLayer={() => {}} />)
    fireEvent.click(screen.getByRole('button', { expanded: false }))
    expect(screen.queryByTestId('chart-iq-engine')).toBeNull()
    unmount()
    render(<ChartIqPanel data={{ ...data, raw: [] }} layers={defaultLayers()} onLayer={() => {}} />)
    fireEvent.click(screen.getByRole('button', { expanded: false }))
    expect(screen.getByTestId('chart-iq-engine')).toBeTruthy()
  })
})

describe('v5 drawings', () => {
  it('a live base draws its buy point and a +5% buy-zone cap', () => {
    const p = buildPlan({ clean: [BASE] }, BARS, defaultLayers())
    expect(p.segments.find((g) => g.kind === 'buypoint').p1).toBe(100)
    expect(p.segments.find((g) => g.kind === 'buyzone')).toMatchObject({ p1: 105, p2: 105, dash: 'dotted' })
  })

  it('a base with no buy point (failed, or not the live one) draws neither', () => {
    const p = buildPlan({ clean: [{ ...BASE, buy_point: null, buy_zone: null }] }, BARS, defaultLayers())
    expect(p.segments.some((g) => g.kind === 'buypoint' || g.kind === 'buyzone')).toBe(false)
  })

  it('the grade table lists each factor', () => {
    const data = { ticker: 'ABC', asof: '2026-10-30', thesis: 'x', card: [], clean: [], engine: 'v5',
      read: { grade: { letter: 'B', factors: [{ name: 'trend', ok: true, value: 'up' }, { name: 'depth', ok: false, value: '40%' }] } } }
    render(<ChartIqPanel data={data} layers={defaultLayers()} onLayer={() => {}} />)
    fireEvent.click(screen.getByRole('button', { expanded: false }))
    const g = screen.getByTestId('chart-iq-grade')
    expect(g.textContent).toContain('Base grade B')
    expect(g.textContent).toContain('trend')
    expect(g.textContent).toContain('40%')
  })

  it('a read with no grade letter shows the checklist count instead (the letter did not rank outcomes)', () => {
    const data = { ticker: 'ABC', asof: '2026-10-30', thesis: 'x', card: [], clean: [], engine: 'v5',
      read: { grade: { letter: null, checks: '1 of 2', factors: [{ name: 'trend', ok: true, value: 'up' }, { name: 'depth', ok: false, value: '40%' }] } } }
    render(<ChartIqPanel data={data} layers={defaultLayers()} onLayer={() => {}} />)
    fireEvent.click(screen.getByRole('button', { expanded: false }))
    const g = screen.getByTestId('chart-iq-grade')
    expect(g.textContent).toContain('Base checklist: 1 of 2 pass')
    expect(g.textContent).not.toContain('Base grade')
  })
})

describe('v5 shading (base box, buy-zone band, gap-zone band)', () => {
  const ZONE = { kind: 'zone', ptype: 'Gap support', top: 98, bot: 95, start: '2026-10-27', src: 'v5', role: 'Support' }

  it('a v5 base draws a box from its low to its pivot and a buy-zone band that runs past the last bar', () => {
    const p = buildPlan({ clean: [BASE] }, BARS, defaultLayers())
    expect(p.fills.find((f) => f.kind === 'base')).toMatchObject({ t1: '2026-10-26', t2: '2026-10-30', top: 100, bot: 90 })
    expect(p.fills.find((f) => f.kind === 'buyzone')).toMatchObject({ top: 105, bot: 100, toRight: true })
    expect(p.segments.find((g) => g.kind === 'buyzone').toRight).toBe(true)
  })

  it('a v5 gap zone is shaded; a v4 drawing is not (members on v4 see the chart they had)', () => {
    expect(buildPlan({ clean: [ZONE] }, BARS, defaultLayers()).fills).toMatchObject([{ kind: 'zone', top: 98, bot: 95 }])
    const v4 = buildPlan({ clean: [{ ...ZONE, src: 'v4' }, { ...BASE, src: 'v4', buy_zone: null }] }, BARS, defaultLayers())
    expect(v4.fills).toEqual([])
  })

  it('turning a layer off removes its shading too, and a weekly chart keeps the shading', () => {
    const off = buildPlan({ clean: [BASE, ZONE] }, BARS, { ...defaultLayers(), bases: false, levels: false })
    expect(off.fills).toEqual([])
    expect(levelsOnly(buildPlan({ clean: [BASE] }, BARS, defaultLayers())).fills.length).toBe(2)
  })

  it('the overlay paints the fills, and a buy zone on a base that ends on the last bar still has width', () => {
    globalThis.ResizeObserver = globalThis.ResizeObserver || class { observe() {} disconnect() {} }
    const chart = { timeScale: () => ({ timeToCoordinate: (t) => (t === '2026-10-26' ? 100 : 300), subscribeVisibleTimeRangeChange() {},
      subscribeVisibleLogicalRangeChange() {}, unsubscribeVisibleTimeRangeChange() {}, unsubscribeVisibleLogicalRangeChange() {} }),
      priceScale: () => ({ width: () => 60 }) }
    const series = { priceToCoordinate: (p) => (120 - p) * 5 }
    const el = document.createElement('div')
    Object.defineProperty(el, 'clientWidth', { value: 600 })
    Object.defineProperty(el, 'clientHeight', { value: 400 })
    const plan = buildPlan({ clean: [BASE] }, BARS, defaultLayers())
    const { container } = render(<ChartIqOverlay chart={chart} series={series} containerRef={{ current: el }} plan={plan} candles={[]} />)
    const base = container.querySelector('[data-chart-iq-fill="base"]')
    const bz = container.querySelector('[data-chart-iq-fill="buyzone"]')
    expect(Number(base.getAttribute('x'))).toBe(100)
    expect(Number(base.getAttribute('width'))).toBe(200)
    expect(Number(bz.getAttribute('x'))).toBe(300)
    expect(Number(bz.getAttribute('width'))).toBe(240)           // to the price scale (600 - 60), not zero
    const cap = container.querySelector('[data-chart-iq-seg="buyzone"] line')
    expect(Number(cap.getAttribute('x2'))).toBe(540)
  })
})
