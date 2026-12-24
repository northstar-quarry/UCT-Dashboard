// app/src/components/chart/engine/runtime/__tests__/rtFormatVolume.test.js
//
// ─── ⭐⭐ CENSUS-RT-TEXT — `str.tostring(x, format.volume)` ON THE RUNTIME LANE ─────
//
// The runtime lane refused `format.volume` (`runtime:call-text-state`). It now prints through the host
// lane's ONE volume formatter (`pineTextFormat.js::volumeNumberText`, H5 step 84), which carries only
// the renderings TradingView captures pin (multicator-table: 3,125,951 → "3.126M", 46,335,295 →
// "46.335M", −29,983,517 → "-29.984M", the `B` suffix): millions / billions, three decimals, the
// suffix after. Where that formatter withholds, the run stops BY NAME, never a guessed text.
import { describe, it, expect } from 'vitest'

import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'

const mk = (vols) => vols.map((v, i) => ({ t: 1700000000 + i * 86400, o: 100, h: 101, l: 99, c: 100, v }))
function run(src, bars) {
  const built = buildRuntimeIr(src, { bars, inputs: {} })
  if (!built.ok) throw new Error(`refused: ${built.refusal.guard} — ${built.refusal.message}`)
  const program = lowerIrProgram(built.ir)
  const series = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(bars.map((b) => b[k])))
  const res = execute(program, { bars: bars.length, series, columns: program.columns, confirmed: true, barTimes: bars.map((b) => b.t) })
  return program.outputs.map((o, i) => Array.from(res.outputs[i]))
}
const SRC = (want) => ['//@version=6', 'indicator("t")', 'var acc = 0.0', 'acc := volume',
  `plot(str.tostring(acc, format.volume) == "${want}" ? 1 : 0)`].join('\n')

describe('⭐⭐ `str.tostring(x, format.volume)` on the runtime lane', () => {
  it('millions: three decimals, `M` (the captured 3,125,951 → "3.126M")', () => {
    expect(run(SRC('3.126M'), mk([3125951]))[0]).toEqual([1])
  })
  it('billions: `B`', () => {
    // 10,801,234,567 / 1e9 = 10.801234567 → three decimals 10.801, `B`
    expect(run(SRC('10.801B'), mk([10801234567]))[0]).toEqual([1])
  })
  it('⭐ thousands: `K` (`hist-check-40`)', () => {
    expect(run(SRC('12.345K'), mk([12345]))[0]).toEqual([1])
  })
  it('⛔ a tie at the third decimal: the run stops BY NAME', () => {
    expect(() => run(SRC('x'), mk([3125500]))).toThrow(/format:volume-uncaptured/)
  })
  it('⭐ `format.percent`, and a format chosen as the script runs (`hist-check-40` rows 1 and 57)', () => {
    const src = (f, want) => ['//@version=6', 'indicator("t")', 'var acc = 0.0', 'acc := volume', `plot(str.tostring(acc, ${f}) == "${want}" ? 1 : 0)`].join('\n')
    expect(run(src('format.percent', '33.33%'), mk([33.333]))[0]).toEqual([1])
    expect(run(src('acc > 2 ? "#.0" : "#.##"', '12.3'), mk([12.3456]))[0]).toEqual([1])
    expect(run(src('acc > 2 ? format.volume : "#.##"', '1.5K'), mk([1500]))[0]).toEqual([1])
    expect(run(src('acc > 2 ? "" : "#"', '5.25'), mk([5.25]))[0]).toEqual([1]) // (an empty one is none: `hist-check-306`)
  })
  it('⛔ CONTROL: a format this lane does not read is still refused by name', () => {
    const built = buildRuntimeIr(['//@version=6', 'indicator("t")', 'var acc = 0.0', 'acc := volume',
      'plot(str.tostring(acc, "0.00E0") == "1" ? 1 : 0)'].join('\n'), { bars: mk([1]), inputs: {} })
    expect(built.ok).toBe(false)
    expect(built.refusal.guard).toBe('runtime:call-text-state')
  })
})
