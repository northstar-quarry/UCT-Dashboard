// SC-6 (#3881) — the two guards that keep UCT's OWN tickers (a screen's or a saved list's results, `trusted`) from being
// looked up again as if a model had typed them, each pinned ALONE (AUDIT G8 / G9: a mutant of either one is covered by the
// other in the panel tests, so each is held here on its own):
//   G9  chartGrid.set prepare(): a trusted op's tickers are never sent to the symbol lookup; an untrusted op's are
//   G8  chartGrid.set check():   with env.trusted, a ticker the lookup did not know is NOT refused as unknown; without, it is
// Made-up tickers; no network (the lookup is a spy).
import { describe, it, expect, vi, beforeEach } from 'vitest'

const lookup = vi.hoisted(() => ({ calls: [] }))
vi.mock('./agentClient', async (importOriginal) => {
  const m = await importOriginal()
  return { ...m, unknownSymbols: vi.fn(async (syms) => { lookup.calls.push([...syms]); return new Set(syms) }) }
})
import { registerBuiltins } from './builtins'
import { getCapability } from './capabilities'

registerBuiltins()
const grid = () => getCapability('chartGrid.set')
const ARGS = { symbols: ['ZQGA', 'ZQGB'], timeframe: null, layout: 'grid', new_charts: null, watchlist: null, replace: null }
const st = { board: [], grid: null }
const target = { charts: new Map(), grid: { cols: 24, rows: 20 }, minOf: () => ({ w: 4, h: 4 }), maxWidgets: 16, detached: [] }

beforeEach(() => { lookup.calls.length = 0 })

describe('G9: prepare() never looks UCT\'s own tickers up again', () => {
  it('a trusted op (its tickers came from a screen or a saved list): no lookup at all', async () => {
    const env = await grid().prepare([{ action: 'chartGrid.set', args: ARGS, trusted: true }])
    expect(lookup.calls).toEqual([])
    expect(env).toEqual({})
  })
  it('an untrusted op (tickers the model wrote): looked up', async () => {
    const env = await grid().prepare([{ action: 'chartGrid.set', args: ARGS }])
    expect(lookup.calls).toEqual([['ZQGA', 'ZQGB']])
    expect([...env.unknownSymbols]).toEqual(['ZQGA', 'ZQGB'])
  })
})

describe('G8: check() never refuses UCT\'s own tickers as unknown', () => {
  const unknown = new Set(['ZQGA', 'ZQGB'])
  it('trusted: the lookup\'s "unknown" is not held against them', () => {
    const why = grid().check(st, ARGS, { target, unknownSymbols: unknown, trusted: true })
    expect(String(why || '')).not.toMatch(/UCT has no symbol/)
  })
  it('untrusted: refused as unknown, by name', () => {
    expect(grid().check(st, ARGS, { target, unknownSymbols: unknown })).toBe("UCT has no symbol “ZQGA” and “ZQGB”, so I didn't change the charts.")
  })
})
