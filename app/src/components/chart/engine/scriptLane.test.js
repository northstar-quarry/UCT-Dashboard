// ⭐⭐ The script lane through the registry's own door (`computeFor`): async then landed, data through the formula lane.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { computeFor, columnErrors, runtimeRunPendingOf } from './nativeRegistry'
import { validateDefinition } from './defSchema'
import { computeLaneOf } from './computeLane'
import { resetScriptColumns, warmScriptLane, scriptRunPendingOf } from './scriptColumns'
import { FINANCIAL_KEY } from './pineFinancial'
import './jsLane/install.js'

const closes = [10, 11, 12, 13, 14, 15]
const BARS = ['2025-11-03', '2025-11-04', '2025-11-21', '2025-11-24', '2026-02-02', '2026-02-03']
  .map((t, i) => ({ t, o: closes[i], h: closes[i] + 1, l: closes[i] - 1, c: closes[i], v: 1000 + i }))
const def = (source, extra = {}) => ({ id: 'u_js', name: 'js', version: 1,
  compute: { kind: 'script', fn: 'script:u_js', rev: 1, source, ...extra }, outputs: [{ key: 'a', type: 'line' }] })
const vals = (c) => Array.from(c || [], (v) => (Number.isFinite(v) ? Math.round(v * 1e4) / 1e4 : null))

describe('the script lane through computeFor', () => {
  beforeEach(() => resetScriptColumns())
  it('is its own lane, and a script document validates', () => {
    const d = def("indicator({ outputs: { a: {} }, compute(bar) { return { a: bar.close } } })")
    expect(computeLaneOf(d)).toBe('script')
    const compute = (errs) => (errs || []).filter((e) => e.startsWith('compute'))
    expect(compute(validateDefinition(d).errors)).toEqual([])
    expect(compute(validateDefinition(def('x', { data: ['NOT-A-READ'] })).errors).join(' ')).toContain('compute.data')
    expect(compute(validateDefinition(def('')).errors).join(' ')).toContain('compute.source')
  })
  it('⭐ answers computing first, then the landed columns once the sandbox has loaded', async () => {
    const d = def("indicator({ outputs: { a: {} }, compute(bar) { return { a: bar.ta.sma('close', 2) } } })")
    const first = computeFor(d, BARS, {}, {})
    expect(Object.keys(first)).toEqual([])
    expect(runtimeRunPendingOf(d, first)).toMatchObject({ what: 'values' })
    await warmScriptLane()
    resetScriptColumns()
    const cols = computeFor(d, BARS, {}, {})
    expect(vals(cols.a)).toEqual([null, 10.5, 11.5, 12.5, 13.5, 14.5])
    expect(scriptRunPendingOf(d, cols)).toBe(null)
  })
  it('⛔ a failing script is refused by name on its outputs', async () => {
    await warmScriptLane()
    const cols = computeFor(def('indicator({ outputs: { a: {} }, compute(bar) { return { a: nope.x } } })'), BARS, {}, {})
    expect(columnErrors(cols).a).toMatchObject({ guard: 'script:runtime' })
    expect(columnErrors(cols).a.message).toContain('nope')
  })
  it('⭐⭐ a declared data read is the formula lane\'s point-in-time column (placed as known, the amendment on its own day)', async () => {
    await warmScriptLane()
    const P = (publicAt, knownFrom, periodEnd, v) => ({ publicAt, knownFrom, periodEnd, v, method: 'direct', staleFrom: '2027-01-01' })
    const FIELD = { state: 'ok', knownFrom: '2024-11-01', points: [
      P(1, '2024-11-01', '2024-09-30', 100), P(2, '2025-02-01', '2024-12-31', 110), P(3, '2025-05-01', '2025-03-31', 120),
      P(4, '2025-08-01', '2025-06-30', 130), P(5, '2025-11-01', '2025-09-30', 150), P(6, '2025-11-20', '2025-09-30', 151),
      P(7, '2026-02-01', '2025-12-31', 170)] }
    const DOC = { schema: 'uct.pine-financial/v1', symbol: 'AAPL', family: 'financial', familyState: 'ok', state: 'ready',
      refreshedAt: 1, fields: { 'TOTAL_REVENUE:FQ': FIELD } }
    const CTX = { tf: 'D', symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, newestBarIsForming: false, historyFromListing: false,
      secondary: new Map([[FINANCIAL_KEY, { status: 'available', financial: DOC, symbol: 'AAPL', rev: '1' }]]), exchangeOf: () => null }
    // (the lag reads land with #3145; the latest quarter shows the same placement: the amendment on its own day)
    const d = def(`indicator({ data: ['EV-FRV-Q0'], outputs: { a: {} }, compute(bar) { return { a: bar.data('EV-FRV-Q0') } } })`,
      { data: ['EV-FRV-Q0'] })
    const cols = computeFor(d, BARS, {}, CTX)
    expect(columnErrors(cols)).toEqual({})
    expect(vals(cols.a)).toEqual([150, 150, 151, 151, 170, 170])
  })
})
