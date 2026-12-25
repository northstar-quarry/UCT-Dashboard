// GP's panel: what it hands the shared chart.
//   * a registered GP (a stock, an index) hands the chart exactly what it always did, with live
//     updates ON and nothing extra, and (2026-12-09) the /charts switch: one chart kept across securities, so it frames
//     the next one as /charts does (keepPresentOnSymbolChange, carryDragPlacement off);
//   * a coin gets the same chart and the same switch, with no live ticks and no session.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'

const { chartSpy } = vi.hoisted(() => ({ chartSpy: vi.fn() }))
const PAIR_ROWS = vi.hoisted(() => ({ BTCUSD: { symbol: 'BTCUSD', name: 'Bitcoin', source: 'FMP' }, WUSD: { symbol: 'WUSD', name: 'Wormhole', source: 'FMP' } }))
vi.mock('../../../lib/cryptoPairs', async (orig) => ({ ...(await orig()), useCryptoPair: (s) => PAIR_ROWS[s] ?? null }))
vi.mock('./marketRead', async (orig) => ({ ...(await orig()), useMarketRead: () => ({ body: null }) }))
vi.mock('../../../components/StockChart', () => ({ default: (props) => { chartSpy(props); return <div data-testid="chart" /> } }))
import ChartPanel from './ChartPanel'

beforeEach(() => chartSpy.mockReset())
afterEach(cleanup)

const SWITCH = { keepPresentOnSymbolChange: true, carryDragPlacement: false }

describe('GP hands the chart', () => {
  it('for a stock: the same props as ever, live updates on, plus the main chart\'s look and settings (owner 12-19)', () => {
    render(<ChartPanel sym="NVDA" tf="5" />)
    expect(chartSpy.mock.calls.at(-1)[0]).toMatchObject({ sym: 'NVDA', tf: '5', height: '100%', showDrawingTools: false, hideReplay: true, liveUpdates: true, ...SWITCH })
    expect(typeof chartSpy.mock.calls.at(-1)[0].onSettingsPersist).toBe('function')
    expect('settingsOverride' in chartSpy.mock.calls.at(-1)[0]).toBe(true)
    cleanup()
    render(<ChartPanel sym="SPY" />)
    expect(chartSpy.mock.calls.at(-1)[0]).toMatchObject({ sym: 'SPY', tf: 'D', height: '100%', showDrawingTools: false, hideReplay: true, liveUpdates: true, ...SWITCH })
  })

  it('for a coin, by its symbol: no live ticks, every hour, its name', () => {
    render(<ChartPanel sym="BTCUSD" tf="D" />)
    expect(typeof chartSpy.mock.calls.at(-1)[0].onSettingsPersist).toBe('function')
    expect(chartSpy.mock.calls.at(-1)[0]).toMatchObject({
      sym: 'BTCUSD', tf: 'D', height: '100%', showDrawingTools: false, hideReplay: true, liveUpdates: false, breadthSeries: true, watermarkName: 'Bitcoin',
      forceExtendedHours: true, roundTheClock: true,      // (2026-12-22) both were dropped here: PEPEUSD read 0.00
      ...SWITCH,
    })
  })

  it('a coin is one before the server has said so, a two-letter one too; a one-letter one when it has; a stock is never one', () => {
    const last = (sym) => { cleanup(); render(<ChartPanel sym={sym} />); return chartSpy.mock.calls.at(-1)[0] }
    expect(last('SOLUSD')).toMatchObject({ liveUpdates: false, roundTheClock: true, watermarkName: undefined })
    expect(last('OPUSD')).toMatchObject({ liveUpdates: false, roundTheClock: true, watermarkName: undefined })
    expect(last('WUSD')).toMatchObject({ liveUpdates: false, roundTheClock: true, watermarkName: 'Wormhole' })
    for (const s of ['NVDA', 'BTC', 'AUSD']) expect([last(s).liveUpdates, last(s).roundTheClock, last(s).breadthSeries], s).toEqual([true, undefined, undefined])
  })
})
