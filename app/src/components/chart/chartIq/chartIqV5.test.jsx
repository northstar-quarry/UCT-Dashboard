// Chart IQ v5 (the rebuilt engine) on the existing overlay: the admin-only engine switch, its fetch key, the v5 base's buy
// zone, and the grade table. The server serves ?engine=v5 to admins only (tests/test_chart_iq_router.py); here the client.
import { describe, it, expect, afterEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { buildPlan, defaultLayers } from './chartIqPlan'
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

  it('the switch persists and clears', () => {
    expect(getChartIqEngine()).toBe('')
    setChartIqEngine('v5')
    expect(getChartIqEngine()).toBe('v5')
    setChartIqEngine('')
    expect(getChartIqEngine()).toBe('')
  })

  it('the buttons set the engine', () => {
    render(<EngineSwitch engine="" version="v4.38" />)
    fireEvent.click(screen.getByRole('button', { name: 'v5 (rebuild)' }))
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
})
