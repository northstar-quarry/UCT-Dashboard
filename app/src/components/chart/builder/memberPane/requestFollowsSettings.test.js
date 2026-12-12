// ⭐⭐ (2026-12-12) a request whose timeframe or symbol the script CHOOSES by a setting follows the member's setting: the
// chart with the box unticked is the chart of the same script whose author left it unticked. Synthetic scripts, the
// committed RDDT daily bars.
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { memberPaneDefinition } from './memberPaneDefinition'
import { computeHeadless } from '../../engine/headlessCompute.js'
import { __permitRuntimePaneForTests } from '../../engine/runtimePaneGate'
import { __allowEveryRuntimeScriptForTests } from '../../engine/runtimeKill'

const CAP = JSON.parse(fs.readFileSync(path.resolve(__dirname,
  '../../../../../../tests/fixtures/vendor/harness/vw-chart-type-tickers-rddt-1d-2026-12-11.json'), 'utf8'))
const BARS = CAP.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
// the array makes the script the bar-by-bar lane's
const SCRIPT = (setting, tf) => ['//@version=6', 'indicator("t")', 'var a = array.new_float(0)', 'array.push(a, close)',
  'if array.size(a) > 3', '    array.shift(a)', setting, `tf = ${tf}`,
  'plot(request.security(syminfo.tickerid, tf, high) + array.size(a) * 0)'].join('\n')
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

describe('a request chosen by a setting follows the member', () => {
  it.each([
    ['a checkbox', (v) => `w = input.bool(${v}, "Weekly")`, 'w ? "W" : "M"', true, false, { w: false }],
    ['a number', (v) => `n = input.int(${v}, "Weeks")`, 'n < 4 ? "W" : "M"', 1, 4, { n: 4 }],
  ])('%s: the moved setting draws what the script with that default draws', (_n, setting, tf, was, now, moved) => {
    const weekly = draw(SCRIPT(setting(was), tf))
    const monthly = draw(SCRIPT(setting(now), tf))
    expect(weekly.some((v, i) => Number.isFinite(v) && v !== monthly[i]), 'CONTROL: the two timeframes differ').toBe(true)
    expect(draw(SCRIPT(setting(was), tf), moved)).toEqual(monthly)
    expect(draw(SCRIPT(setting(was), tf), {}), 'CONTROL: untouched, the default').toEqual(weekly)
  })
})
