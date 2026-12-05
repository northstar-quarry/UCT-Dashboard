// Sunday Scans render polish (2026-12-05):
//   D1 /r/internals ?{spy,qqq}_{ema9,ema20,sma50,sma200}= override the MA chips (the wire's
//      ma_data is a session stale on a weekend); absent = the wire's numbers, unchanged.
//   D2 signature internals: no under-number caption repeating the tile title; a colour
//      legend under the treemap (treemap + combo only).
//   D3 signature breadth: "Fri 12/04" session dates; no group row that repeats the title.
import { render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import InternalsRender, { parsePriceOverride } from '../InternalsRender'
import BreadthRender, { sessionLabel, showGroupRow } from '../BreadthRender'

// ECharts needs a real canvas; the treemap's pixels are not under test here.
vi.mock('echarts-for-react', () => ({ default: () => <div data-testid="echarts-stub" /> }))

const BREADTH = {
  exposure: { score: 62, score_delta: 0, note: '', bonus: 0 },
  ma_data: {
    spy: { price: 680.1, ema9_pct: 0.8, ema20_pct: 1.9, sma50_pct: 4.2, sma200_pct: 11.3 },
    qqq: { price: 672.16, ema9_pct: 1.9, ema20_pct: 2.4, sma50_pct: 5.0, sma200_pct: 14.8 },
  },
}
const ROWS = [
  { date: '2026-12-04', up_4pct_today: 310, down_4pct_today: 120, ratio_5day: 1.2, pct_above_5sma: 55, vix: 17 },
  { date: '2026-12-03', up_4pct_today: 120, down_4pct_today: 400, ratio_5day: 0.7, pct_above_5sma: 40, vix: 19 },
  { date: '2026-11-27', up_4pct_today: 90, down_4pct_today: 80, ratio_5day: 0.9, pct_above_5sma: 48, vix: 18 },
]

beforeEach(() => {
  window.__panelReady = undefined
  vi.stubGlobal('fetch', vi.fn((url) => {
    const u = String(url)
    const body = u.startsWith('/api/r/breadth-monitor') ? { rows: ROWS }
      : u.startsWith('/api/r/breadth') ? BREADTH
        : u.startsWith('/api/snapshot') ? {} : {}
    return Promise.resolve({ ok: true, json: () => Promise.resolve(body) })
  }))
})
afterEach(() => vi.unstubAllGlobals())

const at = (Cmp, qs) => render(
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
    <MemoryRouter initialEntries={[`/x?${qs}`]}><Cmp /></MemoryRouter>
  </SWRConfig>)

const chipsOf = (ticker) => {
  const col = screen.getByText(ticker).parentElement.parentElement
  return within(col)
}

describe('D1 parsePriceOverride: MA distances', () => {
  const sp = (s) => new URLSearchParams(s)
  it('reads signed finite pcts per chip, ignores invalid ones, keeps the price/label shape', () => {
    const o = parsePriceOverride(sp(
      'spy=681.20&qqq=654.41&label=Fri close&qqq_ema9=-2.64&qqq_sma200=12.1&qqq_ema20=0'
      + '&spy_ema20=abc&spy_sma50=Infinity&spy_sma200='))
    expect(o.QQQ).toEqual({ price: 654.41, label: 'Fri close', ma: { ema9_pct: -2.64, ema20_pct: 0, sma200_pct: 12.1 } })
    expect(o.SPY).toEqual({ price: 681.2, label: 'Fri close' })
  })
  it('an MA override alone still applies (no price)', () => {
    expect(parsePriceOverride(sp('qqq_sma50=-1.5'))).toEqual({ QQQ: { label: 'pre-market', ma: { sma50_pct: -1.5 } } })
  })
  it('absent / all invalid = null (the old behaviour)', () => {
    expect(parsePriceOverride(sp(''))).toBeNull()
    expect(parsePriceOverride(sp('spy_ema9=x&qqq_ema20=NaN&label=Fri close'))).toBeNull()
  })
})

describe('D1 InternalsRender: MA chips follow the override', () => {
  it('override pct replaces the wire value for that chip only', async () => {
    at(InternalsRender, 'variant=exposure&skin=signature&qqq=654.41&label=Fri close&qqq_ema9=-2.64')
    expect(await screen.findByText('$654.41')).toBeInTheDocument()
    const qqq = chipsOf('QQQ')
    expect(qqq.getByText('-2.64%')).toBeInTheDocument()
    expect(qqq.queryByText('+1.90%')).not.toBeInTheDocument()
    expect(qqq.getByText('+2.40%')).toBeInTheDocument()          // 20EMA: no override -> wire
    expect(chipsOf('SPY').getByText('+0.80%')).toBeInTheDocument() // SPY untouched
  })
  it('CONTROL: no MA params -> the wire numbers', async () => {
    at(InternalsRender, 'variant=exposure&qqq=654.41&label=Fri close')
    await screen.findByText('$654.41')
    expect(chipsOf('QQQ').getByText('+1.90%')).toBeInTheDocument()
    expect(screen.queryByText('-2.64%')).not.toBeInTheDocument()
  })
})

describe('D2 InternalsRender signature labels', () => {
  it('signature: the under-number caption that repeats the tile title is gone', async () => {
    const { container } = at(InternalsRender, 'variant=exposure&skin=signature')
    await screen.findByText('62')
    expect(container.textContent).not.toMatch(/UCT EXPOSURE RATING/)
    expect(container.textContent.match(/UCT Exposure Rating/g)).toHaveLength(2) // tile title + footer
    expect(screen.queryByTestId('heat-legend')).toBeNull()
  })
  it('CONTROL: default skin keeps the caption, no legend', async () => {
    const { container } = at(InternalsRender, 'variant=exposure')
    await screen.findByText('62')
    expect(container.textContent).toMatch(/UCT EXPOSURE RATING/)
    expect(screen.queryByTestId('heat-legend')).toBeNull()
  })
  it.each(['treemap', 'combo'])('signature %s: the colour legend states what the colour encodes', async (variant) => {
    at(InternalsRender, `variant=${variant}&skin=signature`)
    const legend = await screen.findByTestId('heat-legend')
    expect(legend.textContent).toMatch(/each metric's own thresholds/)
    expect(legend.textContent).toMatch(/bullish.*caution.*bearish.*no signal/)
    expect(legend.textContent).toMatch(/up\/down pair takes the leading side's colour/)
    expect(screen.getByTestId('echarts-stub')).toBeInTheDocument()
  })
  it.each(['treemap', 'combo'])('CONTROL: default %s has no legend', async (variant) => {
    at(InternalsRender, `variant=${variant}`)
    await screen.findByTestId('echarts-stub')
    expect(screen.queryByTestId('heat-legend')).toBeNull()
  })
})

describe('D3 BreadthRender signature', () => {
  it('sessionLabel: weekday + MM/DD from the calendar date, no UTC shift', () => {
    expect(sessionLabel('2026-12-04')).toBe('Fri 12/04')
    expect(sessionLabel('2026-11-27')).toBe('Fri 11/27')
    expect(sessionLabel('2026-11-25')).toBe('Wed 11/25')
    expect(sessionLabel('2026-02-30')).toBe('2026-02-30')
    expect(sessionLabel('n/a')).toBe('n/a')
  })
  it('showGroupRow: only a lone group that repeats the title is dropped', () => {
    expect(showGroupRow([{ name: 'Primary Breadth', span: 9 }], 'Primary breadth')).toBe(false)
    expect(showGroupRow([{ name: 'MA Breadth', span: 5 }, { name: 'Regime', span: 3 }], 'x')).toBe(true)
    expect(showGroupRow([{ name: 'Score', span: 2 }], 'Primary breadth')).toBe(true)
  })
  it('part=1 signature: weekday dates, no duplicate group row', async () => {
    const { container } = at(BreadthRender, 'part=1&skin=signature')
    await waitFor(() => expect(container.querySelector('#panel-export')).toBeTruthy())
    const dates = [...container.querySelectorAll('td.uts-date')].map((td) => td.textContent)
    expect(dates).toEqual(['Fri 12/04', 'Thu 12/03', 'Fri 11/27'])
    expect(container.querySelector('tr.uts-grp')).toBeNull()
    expect(container.querySelector('.uts-title').textContent).toMatch(/^Primary breadth/)
  })
  it('part=2 signature keeps its three group headers', async () => {
    const { container } = at(BreadthRender, 'part=2&skin=signature')
    await waitFor(() => expect(container.querySelector('#panel-export')).toBeTruthy())
    const grp = [...container.querySelectorAll('tr.uts-grp th')].map((th) => th.textContent).filter(Boolean)
    expect(grp).toHaveLength(3)
    expect(container.querySelector('td.uts-date').textContent).toBe('Fri 12/04')
  })
  it('CONTROL: default skin is unchanged (ISO dates, group row present)', async () => {
    const { container } = at(BreadthRender, 'part=1')
    await waitFor(() => expect(container.querySelector('#panel-export')).toBeTruthy())
    expect(container.textContent).toMatch(/2026-12-04/)
    expect(container.textContent).not.toMatch(/Fri 12\/04/)
    expect(container.querySelector('thead').textContent).toMatch(/Primary Breadth/)
  })
})
