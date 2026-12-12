// ⭐⭐ (2026-12-12) a request whose timeframe or symbol the script CHOOSES by a setting follows the member's setting: the
// chart with the box unticked is the chart of the same script whose author left it unticked. Synthetic scripts, the
// committed RDDT daily bars.
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { memberPaneDefinition } from './memberPaneDefinition'
import { computeHeadless } from '../../engine/headlessCompute.js'
import { computeRuntimeColumns } from '../../engine/runtime/runtimeColumns.js'
import { runArgs } from '../../../../../../services/pine_runtime/job.mjs'
import { __permitRuntimePaneForTests } from '../../engine/runtimePaneGate'
import { __allowEveryRuntimeScriptForTests } from '../../engine/runtimeKill'

const CAP = JSON.parse(fs.readFileSync(path.resolve(__dirname,
  '../../../../../../tests/fixtures/vendor/harness/vw-chart-type-tickers-rddt-1d-2026-12-11.json'), 'utf8'))
const BARS = CAP.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
// the array makes the script the bar-by-bar lane's
const SCRIPT = (setting, request) => ['//@version=6', 'indicator("t")', 'var a = array.new_float(0)', 'array.push(a, close)',
  'if array.size(a) > 3', '    array.shift(a)', setting, `plot(${request} + array.size(a) * 0)`].join('\n')
const REQ = (tf, value = 'high') => `request.security(syminfo.tickerid, ${tf}, ${value})`
/** The server lanes' run (alerts, scans): the service job's own `(def, rows, ctx)`, which holds no declared settings. */
const onServer = (source, runtimeInputs) => {
  const d = memberPaneDefinition({ source, id: 'u_follows' })
  const col = (k) => BARS.map((b) => b[k])
  const { def, rows, ctx } = runArgs(d.definition, { tf: 'D', symbol: { ticker: 'RDDT', exchange: 'NYSE' },
    ctx: { newestBarIsForming: false, historyFromListing: true, runtimeInputs },
    bars: { n: BARS.length, t: col('t'), o: col('o'), h: col('h'), l: col('l'), c: col('c'), v: col('v') } })
  return Array.from(Object.values(computeRuntimeColumns(def, rows, ctx))[0])
}
const draw = (source, inputs) => {
  const d = memberPaneDefinition({ source, id: 'u_follows' })
  expect(d.lane).toBe('runtime')
  const out = computeHeadless(d.definition, BARS, { tf: 'D', symbol: { ticker: 'RDDT', exchange: 'NYSE' }, historyFromListing: true, inputs })
  expect(out.refusal || null, JSON.stringify(out.refusal)).toBe(null)
  return out.outputs[0].values
}

beforeEach(() => {
  for (const k of ['VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', 'VITE_PINE_RUNTIME_PANE_ENABLED']) vi.stubEnv(k, '1')
  __permitRuntimePaneForTests(); __allowEveryRuntimeScriptForTests()
})
afterEach(() => { vi.unstubAllEnvs() })

const bool = (v) => `w = input.bool(${v}, "Weekly")`
const num = (v) => `n = input.int(${v}, "Weeks", minval = 1, maxval = 9)`
const opt = (v) => `s = input.string("${v}", "Period", options = ["Weekly", "Monthly"])`
const raw = (v) => `s = input.string("${v}", "Period", options = ["W", "M"])`
const src = (v) => `x = input.source(${v}, "Of")`
describe('a request follows the member\'s settings, on the chart and on the server lanes', () => {
  it.each([
    ['timeframe by a checkbox', bool, REQ('w ? "W" : "M"'), true, false, { w: 0 }],
    ['timeframe by a number', num, REQ('n < 4 ? "W" : "M"'), 1, 4, { n: 4 }],
    ['timeframe by a list of words', opt, REQ('s == "Weekly" ? "W" : "M"'), 'Weekly', 'Monthly', { s: 'Monthly' }],
    ['timeframe that IS the chosen text', raw, REQ('s'), 'W', 'M', { s: 'M' }],
    ['value by a checkbox', bool, REQ('"W"', 'w ? high : low'), true, false, { w: 0 }],
    ['value by a number', num, REQ('"W"', 'high * n'), 1, 4, { n: 4 }],
    ['value by a list of words', opt, REQ('"W"', 's == "Weekly" ? high : low'), 'Weekly', 'Monthly', { s: 'Monthly' }],
    ['value of a source', src, REQ('"W"', 'ta.sma(x, 3)'), 'high', 'low', { x: 'low' }],
  ])('%s: the moved setting draws what the script with that default draws', (_n, setting, request, was, now, moved) => {
    const before = draw(SCRIPT(setting(was), request))
    const want = draw(SCRIPT(setting(now), request))
    expect(before.some((v, i) => Number.isFinite(v) && v !== want[i]), 'CONTROL: the two settings differ').toBe(true)
    expect(draw(SCRIPT(setting(was), request), moved), 'the chart').toEqual(want)
    expect(onServer(SCRIPT(setting(was), request), moved), 'alerts and scans').toEqual(want)
    expect(draw(SCRIPT(setting(was), request), {}), 'CONTROL: untouched, the default').toEqual(before)
  })
  it('a checkbox stored as true / false reaches the server lanes as the chart has it', () => {
    const source = SCRIPT(bool(true), REQ('w ? "W" : "M"'))
    expect(onServer(source, { w: false })).toEqual(draw(source, { w: 0 }))
    expect(onServer(source, { w: true })).toEqual(draw(source, {}))
  })
  it('a number past the author\'s bounds is refused by name inside a request too', () => {
    expect(() => onServer(SCRIPT(num(1), REQ('"W"', 'high * n')), { n: 40 })).toThrow(/bounded it to 1..9/)
  })
})
