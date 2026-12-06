// DEPENDENT STEPS items 3-4 (C:/w/DEPENDENT-STEPS-2026-12-05.md; owner example "run my Leaders screen and show the 5 strongest as
// a 2x2 plus 1"), stacked on #3997 (grid cell refs). Through the REAL panel (capability-regression replay: AgentPanel + useAgent +
// planner + runtime + the fixture screener engine) with a scripted model plan.
//
// Before: chartGrid.set took typed tickers only (a screen's result could not fill a grid: "“symbols” has the wrong kind of
// value") and tiled only even shapes (grid / columns / rows), so "2x2 plus 1" had no plan.
// Now: chartGrid.set is a typed-output CONSUMER (inputs.symbols = 'symbols', the same {from, top} reference widget.addCharts and
// watchlist.add take, resolved fresh in the browser at apply — the model never sees the tickers), and `rows_of` gives the cells
// per row, top to bottom ([2, 2, 1]). #3997's per-cell `as` is the ONE naming mechanism for the charts it makes: it works with a
// reference too (one name per chart asked for). No new output type.
// Synthetic universe T01..T18 (adr_pct 1+i on the SCAN board); made-up values only.
import { describe, it, expect } from 'vitest'
import { replay } from './qa/capabilityRegression/testing/run'
import { chartsOf, receiptsNow } from './qa/capabilityRegression/testing/harness'
import { tileWidgets } from '../pages/charts/placement/arrange'
import { planChartGrid } from './chartGrid'

const F = (field, op, value) => ({ field, op, value, max: null, values: null })
const RUN = (args) => ({ action: 'screener.run', target: '$screener', args: { filters: [], sort_field: null, sort_dir: null, mode: 'new', show: null, as: null, within: null, logic: null, rank: null, base: null, ...args } })
// adr_pct > 13 → T13..T18 (six), in the engine's order
const SIX = RUN({ filters: [F('adr_pct', 'gt', 13)], as: 'screen1' })
const GRID = (args) => ({ action: 'chartGrid.set', target: '$board', args: { symbols: null, timeframe: null, layout: null, new_charts: null, watchlist: null, replace: null, timeframes: null, as: null, rows_of: null, ...args } })
const seed = { screens: [], sortRows: true }
// the charts' rows, top to bottom: how many charts each holds
const rowCounts = (m) => { const ys = chartsOf(m.board).map(w => w.y); return [...new Set(ys)].sort((a, b) => a - b).map(y => ys.filter(v => v === y).length) }
const symbolsOf = (m) => chartsOf(m.board).map(w => m.h.charts.read(w.id)?.symbol)

describe('rows_of: cells per row (the tiling itself)', () => {
  const ws = Array.from({ length: 5 }, (_, i) => ({ id: `w${i}`, x: 0, y: 0, w: 24, h: 20 }))
  it('[2, 2, 1] over one area: two, two, then one full-width', () => {
    const one = [{ id: 'a', x: 0, y: 0, w: 24, h: 30 }]
    const ph = Array.from({ length: 4 }, (_, i) => ({ id: `p${i}`, x: 0, y: 0, w: 24, h: 30 }))
    const r = tileWidgets([...one, ...ph], ['a', ...ph.map(p => p.id)], [2, 2, 1], 24, 30)
    const rows = Object.values(r).reduce((acc, x) => ({ ...acc, [x.y]: (acc[x.y] || 0) + 1 }), {})
    expect(Object.values(rows)).toEqual([2, 2, 1])
    expect(Object.values(r).filter(x => x.w === 24)).toHaveLength(1)
  })
  it('counts that do not add up to the widgets, or a zero row: not tileable (null)', () => {
    expect(tileWidgets(ws, ws.map(w => w.id), [2, 2], 24, 20)).toBe(null)
    expect(tileWidgets(ws, ws.map(w => w.id), [3, 0, 2], 24, 20)).toBe(null)
  })
  // #4012 review (arrange.js row guard): an area 4 columns × 3 rows (the whole board, so it cannot grow). More rows than
  // its height, or a row wider than its width, is not tileable (null — planChartGrid then refuses, nothing changes); a
  // pattern that just fits is tiled with every cell at least one unit each way
  it('more rows than the area is high, or a row wider than it is wide: null; just fitting: tiled', () => {
    const area = (k) => Array.from({ length: k }, (_, i) => ({ id: `a${i}`, x: 0, y: 0, w: 4, h: 3 }))
    const tile = (k, pattern) => tileWidgets(area(k), area(k).map(w => w.id), pattern, 4, 3)
    expect(tile(4, [1, 1, 1, 1])).toBe(null)            // 4 rows in 3
    expect(tile(5, [5])).toBe(null)                     // 5 across 4
    const tall = tile(3, [1, 1, 1])                     // 3 rows in 3
    expect(Object.values(tall).map(r => r.h)).toEqual([1, 1, 1])
    const wide = tile(4, [4])                           // 4 across 4
    expect(Object.values(wide).map(r => r.w)).toEqual([1, 1, 1, 1])
  })
})

describe('a screen\'s results fill a chart grid (chartGrid.set consumes {from, top})', () => {
  it('"run the screen and show the top 5 as a 2x2 plus 1": five charts in the screen\'s order, rows of 2, 2 and 1', async () => {
    const m = await replay({ board: 'SCAN', seed, steps: [{
      say: 'run my ADR screen and show the top 5 as a 2x2 plus 1',
      model: { disposition: 'propose', ops: [SIX, GRID({ symbols: { from: 'screen1', top: 5 }, rows_of: [2, 2, 1] })] },
      expect: { proposal: true, unchanged: true }, approve: true,
      afterApprove: { receipt: true, charts: { count: 5 } },
    }] }, 'grid from screen')
    expect(symbolsOf(m)).toEqual(['T13', 'T14', 'T15', 'T16', 'T17'])
    expect(rowCounts(m)).toEqual([2, 2, 1])
    expect(receiptsNow().at(-1)?.textContent || '').toMatch(/in rows of 2, 2 and 1/)
  }, 60000)

  it('per-cell names for 5 charts but only 3 matched: refused at apply, nothing changes (never a guess at which cell)', async () => {
    await replay({ board: 'SCAN', seed, steps: [{
      say: 'top 5 in a grid, first one weekly',
      model: { disposition: 'propose', ops: [RUN({ filters: [F('adr_pct', 'gt', 16)], as: 'screen1' }), GRID({ symbols: { from: 'screen1', top: 5 }, layout: 'grid', as: ['g1', 'g2', 'g3', 'g4', 'g5'] }),
        { action: 'chart.setTimeframe', target: 'g1', args: { timeframe: 'W' } }] },
      expect: { proposal: true, unchanged: true }, approve: true,
      afterApprove: { refusal: true, unchanged: true, says: ['Only 3 stocks came back for the 5 charts'] },
    }] }, 'grid named short')
  }, 60000)

  it('the proposal names the grid without a ticker (the result is read at apply)', async () => {
    await replay({ board: 'SCAN', seed, steps: [{
      say: 'show the top 4 of that screen in a grid',
      model: { disposition: 'propose', ops: [SIX, GRID({ symbols: { from: 'screen1', top: 4 }, layout: 'grid' })] },
      expect: { proposal: true, unchanged: true, proposalSays: ['4 charts for the top 4 of those results'] },
    }] }, 'pending grid')
    // never a guessed ticker on the card: the result is read when the member applies
    expect(document.querySelector('[data-testid="agent-proposal"]')?.textContent || '').not.toMatch(/T\d\d|#\d/)
  }, 60000)

  it('with #3997\'s per-cell names: a timeframe on one named cell is absorbed into the grid\'s one write', async () => {
    const m = await replay({ board: 'SCAN', seed, steps: [{
      say: 'chart the top 4 in a grid, the first one weekly',
      model: { disposition: 'propose', ops: [SIX, GRID({ symbols: { from: 'screen1', top: 4 }, layout: 'grid', as: ['g1', 'g2', 'g3', 'g4'] }),
        { action: 'chart.setTimeframe', target: 'g1', args: { timeframe: 'W' } }] },
      expect: { proposal: true, unchanged: true }, approve: true,
      afterApprove: { receipt: true, charts: { count: 4 } },
    }] }, 'grid named cells')
    expect(symbolsOf(m)).toEqual(['T13', 'T14', 'T15', 'T16'])
    expect(chartsOf(m.board).map(w => m.h.charts.read(w.id)?.tf)[0]).toBe('W')
  }, 60000)

  it('"all of them" (top null) is asked back: a grid needs a number', async () => {
    await replay({ board: 'SCAN', seed, steps: [{
      say: 'put all of them in a grid',
      model: { disposition: 'propose', ops: [SIX, GRID({ symbols: { from: 'screen1', top: null }, layout: 'grid' })] },
      expect: { refusal: true, unchanged: true, says: ['how many charts'] },
    }] }, 'grid all')
  }, 60000)
})

describe('rows_of with typed tickers, and its refusals', () => {
  it('five named tickers as a 2x2 plus 1', async () => {
    const m = await replay({ board: 'SCAN', seed, steps: [{
      say: 'SPY QQQ IWM DIA and TLT as a 2x2 plus 1',
      model: { disposition: 'apply', ops: [GRID({ symbols: ['SPY', 'QQQ', 'IWM', 'DIA', 'TLT'], rows_of: [2, 2, 1] })] },
      expect: { receipt: true, charts: { count: 5 } },
    }] }, 'grid literal rows')
    expect(rowCounts(m)).toEqual([2, 2, 1])
  }, 60000)
  it('counts that do not add up to the tickers are refused, nothing changes', async () => {
    await replay({ board: 'SCAN', seed, steps: [{
      say: 'SPY QQQ IWM as rows of 2 and 2',
      model: { disposition: 'apply', ops: [GRID({ symbols: ['SPY', 'QQQ', 'IWM'], rows_of: [2, 2] })] },
      expect: { refusal: true, unchanged: true, says: ['add up to 3'] },
    }] }, 'grid bad rows')
  }, 60000)

  // #4012 review G5: a zero or fractional row is refused for ITS reason (counts that add up are not enough)
  it('a zero row or a fractional row is refused as such, nothing changes', async () => {
    await replay({ board: 'SCAN', seed, steps: [{
      say: 'SPY QQQ IWM DIA and TLT as rows of 2, 0 and 3',
      model: { disposition: 'apply', ops: [GRID({ symbols: ['SPY', 'QQQ', 'IWM', 'DIA', 'TLT'], rows_of: [2, 0, 3] })] },
      expect: { refusal: true, unchanged: true, says: ['whole numbers, at least one per row'] },
    }, {
      say: 'SPY QQQ IWM DIA and TLT as rows of two and a half',
      model: { disposition: 'apply', ops: [GRID({ symbols: ['SPY', 'QQQ', 'IWM', 'DIA', 'TLT'], rows_of: [2.5, 2.5] })] },
      expect: { refusal: true, unchanged: true, says: ['whole numbers, at least one per row'] },
    }] }, 'grid zero row')
  }, 60000)

  // #4012 review G7: rows that would tile charts below a chart's minimum size are refused, never squeezed (pure planner,
  // the chart's real minimum 6×6 of 24 columns; a board with no chart yet, a half-width watchlist: the charts get 12 columns)
  it('a row too crowded for a chart is refused; the same charts in rows that fit are planned', () => {
    const board = [{ id: 'wl', type: 'watchlist', x: 0, y: 0, w: 12, h: 20 }]
    const plan = (rowsOf) => planChartGrid({ board, charts: new Map(), symbols: ['SPY', 'QQQ', 'IWM'], rowsOf, cols: 24, rows: 20, minOf: () => ({ minW: 6, minH: 6 }), maxWidgets: 16 })
    const crowded = plan([3])
    expect(crowded.ok).toBe(false)
    expect(crowded.reason).toMatch(/There isn't room for rows of 3 charts/)
    const fits = plan([2, 1])
    expect(fits.ok).not.toBe(false)
    expect(fits.add.map(a => a.rect.w).every(w => w >= 6)).toBe(true)
    expect(fits.shape.rowsOf).toEqual([2, 1])
  })

  // #4012 review G1: more charts than one grid holds, from a screen, is asked down — never planned
  it('"the top 20 as a grid" asks for fewer, nothing changes', async () => {
    await replay({ board: 'SCAN', seed, steps: [{
      say: 'show the top 20 of that screen as a grid',
      model: { disposition: 'propose', ops: [SIX, GRID({ symbols: { from: 'screen1', top: 20 }, layout: 'grid' })] },
      expect: { refusal: true, unchanged: true, says: ['more than 9 charts in one grid'] },
    }] }, 'grid too many')
  }, 60000)
})
