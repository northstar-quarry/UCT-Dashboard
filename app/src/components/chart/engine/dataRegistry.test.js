// app/src/components/chart/engine/dataRegistry.test.js
//
// ⭐⭐ D1 — the chart's data registry reader answers every read EXACTLY as the server's (`api/services/data_registry.py`):
// one fixture of cases (`tests/fixtures/data_registry_cases.json`, held by `tests/test_data_registry.py` too), plus the
// browser readers that ask it (the other-symbol guard, a JavaScript indicator's declared reads).
import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'
import { checkSymbol, checkTimeframe, checkData, checkDeclaration, registryRefusal, registryCaveats, symbolsRefusalCode,
  REGISTRY_CODES as C, dataSource } from './dataRegistry.js'
import { crossSymbolCode } from './crossSymbolCode.js'
import { scriptReadRefusal } from './jsLane/scriptReads.js'
import READS from './ast/formulaDataReads.json'
import READS_UCT from './ast/formulaDataReadsUct.json'

const REPO = path.resolve(process.cwd(), '..')
const CASES = JSON.parse(fs.readFileSync(path.join(REPO, 'tests/fixtures/data_registry_cases.json'), 'utf8')).cases

function runCase(c) {
  if (c.kind === 'symbol') return checkSymbol(c.read, c.chartTf ?? null, c.noIntraday ?? null)
  if (c.kind === 'timeframe') return checkTimeframe(c.read, c.chartTf ?? null)
  if (c.kind === 'data') return checkData(c.read, c.chartTf ?? null)
  const vs = checkDeclaration({ symbols: c.symbols, timeframes: c.timeframes, data: c.data, chartTf: c.chartTf ?? null,
    noIntraday: c.noIntraday ?? null })
  return { refusal: registryRefusal(vs), caveats: registryCaveats(vs), sources: vs.map((v) => v.source) }
}

describe('D1 · the data registry — the chart answers every parity case as the server does', () => {
  it('holds at least 40 cases', () => { expect(CASES.length).toBeGreaterThanOrEqual(40) })
  for (const c of CASES) {
    it(`${c.kind} ${c.read ?? (c.symbols || []).join(',')} on ${c.chartTf ?? '?'}`, () => {
      expect(runCase(c)).toEqual(c.expect)
    })
  }
})

describe('D1 · each refusal by name', () => {
  it('an index names its data read and its stand-in', () => {
    const v = checkSymbol('SPX', 'D')
    expect(v.code).toBe(C.AMBIGUOUS)
    expect(v.sentence).toContain("bar.data('INDEX:SPX')")
    expect(v.sentence).toContain('SPY stands in')
  })
  it('a symbol proven to hold no intraday bars is refused on an intraday chart only', () => {
    expect(checkSymbol('ZZZQ', '15', ['ZZZQ']).code).toBe(C.NO_INTRADAY)
    expect(checkSymbol('ZZZQ', 'D', ['ZZZQ']).served).toBe(true)
    expect(checkSymbol('ZZZQ', '15', null).served).toBe(true)
  })
  it('an unknown data id and a data id off its timeframes are refused', () => {
    expect(checkData('FOO:BAR', 'D').code).toBe(C.UNKNOWN_READ)
    expect(checkData('UCTA50', '15').code).toBe(C.DATA_TIMEFRAME)
  })
  it('every vocabulary id is owned by a source', () => {
    const unowned = [...READS.reads, ...READS_UCT.reads].map((r) => r.ticker).filter((t) => dataSource(t) === null)
    expect(unowned).toEqual([])
  })
})

describe('D1 · the browser readers ask the registry', () => {
  it('the other-symbol guard is the registry\'s answer', () => {
    for (const ts of [['SPY'], ['VIX'], ['BRK/B'], ['spy'], ['SPY', 'QQQ', 'IWM', 'DIA', 'XLK', 'XLF', 'XLE', 'XLV', 'XLY', 'XLP', 'XLU', 'XLB', 'XLRE']]) {
      expect(crossSymbolCode(ts)).toBe(symbolsRefusalCode(ts))
    }
    expect(crossSymbolCode(['VIX'])).toBe(C.AMBIGUOUS)
  })
  it('a script declaring an index is told its data read; an unknown data id is refused by name', () => {
    const doc = (compute) => ({ compute: { kind: 'script', symbols: [], timeframes: [], ...compute } })
    const why = scriptReadRefusal(doc({ symbols: ['NDX'] }))
    expect(why.guard).toBe(C.AMBIGUOUS)
    expect(why.message).toContain("bar.data('INDEX:NDX')")
    expect(scriptReadRefusal(doc({ data: ['FOO:BAR'] })).guard).toBe(C.UNKNOWN_READ)
    expect(scriptReadRefusal(doc({ symbols: ['SPY'], timeframes: ['W'], data: ['UCTA50', 'MY:OWN_ENTRIES'] }))).toBe(null)
  })
})
