// The chart's "no data" sentence for a timeframe a symbol is not charted on.
//
// The server answers `{ no_data: true, reason: 'timeframe_not_carried' }` for a timeframe of a
// currency pair it does not serve (api/crypto_bars.py; since 2026-12-04 every native timeframe,
// intraday included, IS served, so no intraday pane shows this note any more). The
// chart's stock sentence ("The data provider doesn't carry this symbol. It may be delisted...")
// would be untrue there, so that one reason gets its own sentence.
//
// StockChart cannot be mounted cheaply in jsdom (no canvas, no layout), so this reads SOURCE: it
// holds that the branch exists inside the no-data block, keys on the server's exact word, and
// that every other no-data answer still gets the sentence it always had. The server's side of
// the word is pinned in tests/test_crypto_bars.py.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const src = fs.readFileSync(path.join(HERE, 'StockChart.jsx'), 'utf8').replace(/\r\n/g, '\n')
const start = src.indexOf('{showNoData && (')
const block = src.slice(start, src.indexOf('{showWarmingTimedOut && (', start))

describe('the chart\'s no-data block', () => {
  it('is found once', () => {
    expect(start).toBeGreaterThan(0)
    expect(src.split('{showNoData && (').length).toBe(2)
    expect(block.length).toBeGreaterThan(200)
    expect(block.length).toBeLessThan(2600)
  })

  it('a timeframe that is not carried gets its own true sentence, keyed on the server\'s word', () => {
    expect(block).toMatch(/data\?\.reason === 'timeframe_not_carried' \? \(/)
    expect(block).toContain('This symbol is not charted on this timeframe. Pick another timeframe.')
    expect(block).toContain('data-testid="chart-tf-not-carried"')
    // the true sentence comes first, the stock sentence is the other arm
    expect(block.indexOf('not charted on this timeframe')).toBeLessThan(block.indexOf("doesn't carry this symbol"))
  })

  // 2026-12-04 (owner: "does it work as charts on all timeframes"): a pair is charted on intraday, so the old
  // D/W/M-only sentence must not come back anywhere a member reads it
  it('no longer tells a member a pair is daily, weekly and monthly only', () => {
    expect(src).not.toContain('charted on daily, weekly and monthly bars only')
  })

  it('a pair is drawn round the clock: no pre/post-market shading when roundTheClock is set', () => {
    expect(src).toMatch(/const _shadeOn = !!cs\.extendedHoursShading && _intradayLike && !roundTheClock/)
  })

  // 2026-12-01: ODP 5m/1m answered `{ no_data: true, reason: 'delisted' }` (bars-api: the registry's delisted
  // symbol, intraday not kept) and the member read "The data provider doesn't carry this symbol", untrue: ODP's
  // daily history (to 2025-12-09) is served.
  it('a delisted symbol on an intraday timeframe says so, with its date, and points at D, W and M', () => {
    expect(block).toMatch(/data\?\.reason === 'delisted' \? \(/)
    expect(block).toContain('data-testid="chart-delisted-intraday"')
    expect(block).toContain('Intraday bars are not kept for delisted symbols. Its history is on D, W and M.')
    expect(block).toMatch(/delistedNote\?\.delisted_date/)
    expect(block.indexOf('chart-delisted-intraday')).toBeLessThan(block.indexOf("doesn't carry this symbol"))
    // the registry record is asked for only while that sentence is showing
    expect(src).toMatch(/useDelisted\(showNoData && data\?\.reason === 'delisted' \? sym : null\)/)
  })

  it('every other no-data answer keeps the sentence it always had', () => {
    expect(block).toContain('<span>No chart data available for {sym}.</span>')
    expect(block.replace(/\s+/g, ' ')).toContain("The data provider doesn't carry this symbol. It may be delisted, an index with no OHLC series, or not a tradable ticker.")
    expect(block.match(/timeframe_not_carried/g)).toHaveLength(1)
  })

  it('says nothing about a live price', () => {
    expect(block).not.toMatch(/\blive\b|real.?time|streaming/i)
  })
})
