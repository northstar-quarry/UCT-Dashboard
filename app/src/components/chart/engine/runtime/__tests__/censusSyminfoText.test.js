// app/src/components/chart/engine/runtime/__tests__/censusSyminfoText.test.js
//
// ─── CENSUS WAVE 3: A SYMBOL'S TEXT IS A STRING IN THE RUNTIME LANE ─────────────────────────────────────────────
//
// Eight run-owned census scripts stopped as `interpret:bind-time-text` ("this binding did not settle
// syminfo.ticker") on a chart whose binding HAD settled it: the runtime front end handed a bare `syminfo.ticker`
// (a pure subtree) to the columnar resolver, which can only ASK about text, never carry it. The lane carries
// strings, so the binding's own value (`bind.js::symbolConstantsWith`, the authority the plot and object lanes
// read) is lowered as a string constant, as `timeframe.period` already was.
//
// Witness: TradingView's volatility-coil-edge-bullbyte on NYSE:RDDT 1D (captured 2026-11-17), whose dashboard
// header is `"  VCE  [" + syminfo.ticker + "  " + tfDisplay + "]"`. Hand-unrolled: the texts a table cell gets.
// Controls: no symbol, an unsettled field, a number field and a text QUESTION keep their old answers.
import { describe, it, expect, vi, afterEach } from 'vitest'
import path from 'node:path'

import { loadCapture, gradeCapture } from '../../__tests__/vendorHarness/harness'
import { computeRuntimeColumns } from '../runtimeColumns'
import { RUNTIME_OBJECTS_KEY } from '../runtimeObjects'
import { __permitRuntimePaneForTests } from '../../runtimePaneGate'
import { __allowEveryRuntimeScriptForTests } from '../../runtimeKill'

afterEach(() => { vi.unstubAllEnvs() })

const BARS = Array.from({ length: 30 }, (_, i) => ({ t: Date.UTC(2024, 0, 1 + i), o: 10 + i, h: 11 + i, l: 9 + i, c: 10 + i, v: 100 }))
const RDDT = { tf: 'D', symbol: { ticker: 'RDDT', exchange: 'NYSE' }, newestBarIsForming: false, historyFromListing: true }
const doc = (body) => ({ id: 'symtext', compute: { kind: 'runtime', fn: 'runtime:symtext', objects: true, outputs: {},
  source: `//@version=6\nindicator("symtext", overlay = true)\n${body}` } })
const cell = (expr) => `var t = table.new(position.top_right, 2, 2)\nif barstate.islast\n    table.cell(t, 0, 0, ${expr})\n`
/** The texts of the run's table cells, or the stop's guard. */
const textsOf = (body, ctx = RDDT) => {
  try {
    const p = computeRuntimeColumns(doc(body), BARS, ctx)[RUNTIME_OBJECTS_KEY]
    return (p.live || []).flatMap((o) => (o.cells || []).map((c) => c.props.text))
  } catch (e) {
    return { guard: e.guard, message: String(e.message) }
  }
}

describe('a symbol\'s text in the runtime lane', () => {
  it('⭐ TradingView witness: volatility-coil-edge-bullbyte on RDDT 1D grades MATCH, its `VCE [RDDT 1D]` header among the agreeing texts', () => {
    vi.stubEnv('VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', '1')
    vi.stubEnv('VITE_PINE_RUNTIME_PANE_ENABLED', '1')
    __permitRuntimePaneForTests()
    __allowEveryRuntimeScriptForTests()
    const cap = loadCapture(path.resolve(process.cwd(), '..',
      'tests/fixtures/vendor/harness/volatility-coil-edge-bullbyte-rddt-1d-2026-11-17.json')).capture
    expect(cap.objects.records.tableCells.map((c) => c.t)).toContain('  VCE  [RDDT  1D]')
    const { verdict } = gradeCapture(cap)
    expect(verdict.verdict, verdict.reason).toBe('MATCH')
    expect(verdict.objects.verdict, verdict.objects.reason).toBe('MATCH')
  }, 120000)

  it('hand-unrolled: the bare field, a concatenation with the period, a function\'s result, two listing fields', () => {
    expect(textsOf(cell('syminfo.ticker'))).toEqual(['RDDT'])
    expect(textsOf(cell('syminfo.ticker + " " + timeframe.period'))).toEqual(['RDDT 1D'])
    expect(textsOf(`f() => "[" + syminfo.ticker + "]"\n${cell('f()')}`)).toEqual(['[RDDT]'])
    expect(textsOf(cell('syminfo.root + "|" + syminfo.timezone'))).toEqual(['RDDT|America/New_York'])
    expect(textsOf(cell('syminfo.ticker'), { ...RDDT, symbol: { ticker: 'SPY', exchange: 'AMEX' } })).toEqual(['SPY'])
  })

  it('CONTROL: with no symbol the read still refuses by name', () => {
    const r = textsOf(cell('syminfo.ticker'), { tf: 'D', newestBarIsForming: false, historyFromListing: true })
    expect(r.guard).toBe('interpret:bind-time-text')
    expect(r.message).toMatch(/did not settle syminfo\.ticker/)
  })

  it('CONTROL: a field the binding does not settle (an exchange with no witness) still refuses by name', () => {
    const r = textsOf(cell('syminfo.tickerid'), { ...RDDT, symbol: { ticker: 'ZZZ', exchange: 'NOT-WITNESSED' } })
    expect(r.guard).toBe('interpret:bind-time-text')
    expect(r.message).toMatch(/did not settle syminfo\.tickerid/)
  })

  it('a text QUESTION keeps its answer, and the NUMBER fields stay numbers (they never reach the text rule)', () => {
    expect(textsOf(cell('str.contains(syminfo.ticker, "/") ? "pair" : "single"'))).toEqual(['single'])
    expect(textsOf(cell('str.tostring(syminfo.mintick * 2)'))).toEqual(['0.02'])
    expect(textsOf(cell('str.tostring(syminfo.pointvalue * 2)'))).toEqual(['2'])
    expect(textsOf(cell('str.tostring(syminfo.mincontract * 2)'))).toEqual(['2'])
  })
})
