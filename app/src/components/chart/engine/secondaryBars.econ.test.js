// ⭐⭐ LANE D2 (2026-12-01) -- a formula's read of an economic series (`ECON:<SYMBOL>`) is asked of the ECON door
// (`/api/econ/bars/`), never the stock bars route (`routers/bars.py::is_econ_symbol` answers it 404 by design).
import { describe, it, expect } from 'vitest'
import { secondaryBarsUrl, barsPathOf, BARS_PATH, ECON_BARS_PATH } from './secondaryBars'
import UCT_READS from './ast/formulaDataReadsUct.json'

describe('an economic series is asked of the econ door', () => {
  it('routes ECON: ids to /api/econ/bars/ and every other symbol to /api/bars/', () => {
    expect(barsPathOf('ECON:UST10Y')).toBe(ECON_BARS_PATH)
    expect(barsPathOf(' econ:ust10y ')).toBe(ECON_BARS_PATH)
    expect(barsPathOf('SPY')).toBe(BARS_PATH)
    expect(barsPathOf('FRED:DGS10')).toBe(BARS_PATH)
    expect(secondaryBarsUrl('ECON:UST10Y', 'D', 500)).toBe('/api/econ/bars/ECON%3AUST10Y?tf=D&bars=500')
    expect(secondaryBarsUrl('SPY', 'D', 500)).toBe('/api/bars/SPY?tf=D&bars=500')
  })

  it('every ECON: read in the vocabulary is asked of the econ door, never with pit=1', () => {
    const econ = (UCT_READS.reads || []).filter((r) => r.ticker.startsWith('ECON:'))
    expect(econ.length).toBe(30)
    for (const r of econ) {
      const url = secondaryBarsUrl(r.ticker, 'D', 200)
      expect(url.startsWith(ECON_BARS_PATH)).toBe(true)
      expect(url.includes('pit=1')).toBe(false)
    }
  })
})
