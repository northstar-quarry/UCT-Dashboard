// Chart IQ daily loop (ROADMAP items 6 + 7): the words of the "Tonight" section and its fetch behaviour.
// SYNTHETIC rows only; fetch is stubbed, nothing leaves the test.
import { describe, it, expect, vi, beforeEach, afterEach, beforeAll } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { setupsUrl, overnightUrl, setupLine, changeLines, px, sessionLabel } from './chartIqDaily'
import ChartIqTonight from './ChartIqTonight'
import ChartIqPanel from './ChartIqPanel'
import FIX from './__fixtures__/syntheticV6.json'
import { defaultAreas, RISK_KEY } from './chartIqPlan'

beforeAll(() => {
  globalThis.ResizeObserver = globalThis.ResizeObserver || class { observe() {} disconnect() {} }
})

const ROW = {
  ticker: 'AAA', asof: '2026-12-04', kind: 'pivot', trigger: 101, label: 'Flat base pivot', dist_pct: 0.9,
  stop: 98.5, stop_pct: 2.48, stop_over_atr: false, size_pct: 25, size_capped: true, atr_pct: 9.1, heat: true,
  er_days: 9, stretch_pct: 5.26,
}
const SETUPS = { held: true, asof: '2026-12-04', risk_pct: 1, count: 3, rows: [ROW, { ...ROW, ticker: 'BBB', kind: 'gap', label: 'Gap 11/20 low edge', stop_pct: 3.1, size_pct: 32, size_capped: false }] }
const OVER = { held: true, asof: '2026-12-04', prev: '2026-12-03', names: 4, more: 1,
  lines: [{ ticker: 'LMND', kind: 'support_lost', text: 'LMND closed under 40.46 support', position: true },
    { ticker: 'VRNS', kind: 'pivot_crossed', text: 'VRNS closed over its Flag pivot 51.04', position: false }] }

describe('chartIqDaily words', () => {
  it('builds the URLs with the member risk and the my-names switch', () => {
    expect(setupsUrl({ risk: 0.5 })).toBe('/api/chart-iq/daily/setups?risk=0.5&limit=8')
    expect(setupsUrl({ risk: 'x', mine: true })).toBe('/api/chart-iq/daily/setups?risk=1&limit=8&mine=1')
    expect(overnightUrl()).toBe('/api/chart-iq/daily/overnight?lines=5')
  })
  it('lays a row out as trigger, risk and facts', () => {
    const l = setupLine(ROW)
    expect(l.main).toBe('Flat base pivot 101.00 (+0.9%)')
    expect(l.risk).toBe('stop 98.50 · 2.5% · size 25% (cap)')
    expect(l.facts).toBe('ATR 9.1% · ER in 9d · 5.3% over 20 EMA')
    expect(setupLine({ ...ROW, stop: null, stop_pct: null }).risk).toBe('no stop under the trigger')
    expect(setupLine({ ...ROW, er_days: 40, stretch_pct: -2 }).facts).toBe('ATR 9.1% · 2.0% under 20 EMA')
    expect(setupLine(null)).toBeNull()
  })
  it('keeps at most five change lines and formats prices and sessions', () => {
    const many = { lines: Array.from({ length: 9 }, (_, k) => ({ ticker: `T${k}`, kind: 'support_lost', text: `T${k} x` })) }
    expect(changeLines(many)).toHaveLength(5)
    expect(changeLines(null)).toEqual([])
    expect(px(40.456)).toBe('40.46'); expect(px(0.12345)).toBe('0.1235'); expect(px(null)).toBe('')
    expect(sessionLabel('2026-12-04')).toBe('Fri 12/04'); expect(sessionLabel('x')).toBe('')
  })
  it('carries no odds words', () => {
    const blob = JSON.stringify([setupLine(ROW), changeLines(OVER)]).toLowerCase()
    for (const w of ['odds', 'probability', 'win rate', 'score', 'confidence']) expect(blob).not.toContain(w)
  })
})

describe('ChartIqTonight', () => {
  let realFetch
  let calls
  beforeEach(() => {
    calls = []
    realFetch = globalThis.fetch
    globalThis.fetch = vi.fn(async (url) => {
      calls.push(String(url))
      const body = String(url).includes('/overnight') ? OVER : SETUPS
      return { ok: true, status: 200, json: async () => body }
    })
    window.localStorage.removeItem(RISK_KEY)
  })
  afterEach(() => { globalThis.fetch = realFetch })
  const mount = (ui) => render(<SWRConfig value={{ provider: () => new Map() }}>{ui}</SWRConfig>)

  it('fetches nothing until opened', () => {
    mount(<ChartIqTonight />)
    expect(screen.getByTestId('chart-iq-tonight-toggle').getAttribute('aria-expanded')).toBe('false')
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })
  it('opened, shows what changed and the names at a trigger at the member risk', async () => {
    window.localStorage.setItem(RISK_KEY, '0.5')
    mount(<ChartIqTonight />)
    fireEvent.click(screen.getByTestId('chart-iq-tonight-toggle'))
    await screen.findByTestId('chart-iq-tonight-body')
    expect(calls.some((u) => u.includes('/setups?risk=0.5'))).toBe(true)
    const ov = screen.getByTestId('chart-iq-overnight')
    expect(ov.textContent).toContain('closed under 40.46 support')
    expect(ov.textContent).toContain('and 1 more')
    const st = screen.getByTestId('chart-iq-setups')
    expect([...st.querySelectorAll('[data-sym]')].map((e) => e.getAttribute('data-sym'))).toEqual(['AAA', 'BBB'])
    expect(st.textContent).toContain('1 more at a trigger')
    expect(screen.getByText(/size at 0.5% risk/)).toBeTruthy()
  })
  it('a row opens that chart through the host callback, else a /charts link', async () => {
    const pick = vi.fn()
    mount(<ChartIqTonight onPickSymbol={pick} />)
    fireEvent.click(screen.getByTestId('chart-iq-tonight-toggle'))
    await screen.findByTestId('chart-iq-setups')
    fireEvent.click(screen.getByTestId('chart-iq-setups').querySelector('[data-sym="AAA"]'))
    expect(pick).toHaveBeenCalledWith('AAA')
  })
  it('without a host callback the row is a link to the charts page', async () => {
    mount(<ChartIqTonight />)
    fireEvent.click(screen.getByTestId('chart-iq-tonight-toggle'))
    await screen.findByTestId('chart-iq-setups')
    expect(screen.getByTestId('chart-iq-setups').querySelector('a[data-sym="AAA"]').getAttribute('href')).toBe('/charts?sym=AAA&tf=D')
  })
  it('my names only asks the server for the member names', async () => {
    mount(<ChartIqTonight />)
    fireEvent.click(screen.getByTestId('chart-iq-tonight-toggle'))
    await screen.findByTestId('chart-iq-setups')
    fireEvent.click(screen.getByTestId('chart-iq-tonight-mine'))
    await waitFor(() => expect(calls.some((u) => u.includes('mine=1'))).toBe(true))
  })
  it('says the nightly read is not ready when nothing is installed', async () => {
    globalThis.fetch = vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) }))
    mount(<ChartIqTonight />)
    fireEvent.click(screen.getByTestId('chart-iq-tonight-toggle'))
    await screen.findByTestId('chart-iq-tonight-none')
  })
  it('sits in the switches popover of a v6 read, collapsed', () => {
    mount(<ChartIqPanel data={FIX} layers={defaultAreas()} onLayer={() => {}} />)
    fireEvent.click(screen.getByTestId('chart-iq-strip'))
    expect(screen.getByTestId('chart-iq-tonight')).toBeTruthy()
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })
})
