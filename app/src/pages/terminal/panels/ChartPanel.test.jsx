// GP's panel: what it hands the shared chart.
//   * a registered GP (a stock, an index) hands the chart exactly what it always did, with live
//     updates ON and nothing extra, and (2026-12-09) the /charts switch: one chart kept across securities, so it frames
//     the next one as /charts does (keepPresentOnSymbolChange, carryDragPlacement off);
//   * the one other caller, the currency-pair panel, can switch live updates off and add the
//     daily-only switches.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'

const { chartSpy } = vi.hoisted(() => ({ chartSpy: vi.fn() }))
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

  it('for a currency pair: live updates off and the daily-only switches', () => {
    render(<ChartPanel sym="BTCUSD" tf="D" liveUpdates={false} chartProps={{ breadthSeries: true, forceExtendedHours: true, roundTheClock: true, watermarkName: 'Bitcoin' }} />)
    expect(typeof chartSpy.mock.calls.at(-1)[0].onSettingsPersist).toBe('function')
    expect(chartSpy.mock.calls.at(-1)[0]).toMatchObject({
      sym: 'BTCUSD', tf: 'D', height: '100%', showDrawingTools: false, hideReplay: true, liveUpdates: false, breadthSeries: true, watermarkName: 'Bitcoin',
      forceExtendedHours: true, roundTheClock: true,      // (2026-12-22) both were dropped here: PEPEUSD read 0.00
    })
  })
})
