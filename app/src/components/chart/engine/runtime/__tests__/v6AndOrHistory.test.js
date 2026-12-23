// coverage-b item 4b (2026-12-06): v6's `a and b` / `a or b` with HISTORY on the right.
//
// Pine v6 evaluates `and` / `or` lazily: the right side runs only on the bars the left lets it, so a `ta.*` call
// there keeps the history of those bars, exactly as in the chosen arm of `?:` (W4 T4, witnessed v6 by
// vw-arm-history). The frontend now respells `a and b` as `a ? b : false` and `a or b` as `a ? true : b` IN PLACE,
// so the lazy-arm path serves it under the `?:` rules (and refuses by name what `?:` refuses).
// Until then every such operand was refused `runtime:conditional-history` (adaptive-trend:
// `barstate.isconfirmed and ta.change(x) != 0`).
// MUTANT: remove the respelling (`pineRuntimeFrontend.js`, "coverage-b item 4b") and the first two cases refuse.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'
import { perRun, offBars } from './perRunOracle.js'

const DIR = path.resolve(process.cwd(), '..', 'tests/fixtures/vendor/harness')
const CAP = JSON.parse(fs.readFileSync(path.join(DIR, 'vw-arm-history-rddt-1d-2026-10-02.json'), 'utf8'))
const BARS = CAP.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v: v == null ? 0 : v }))
const SERIES = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(BARS.map((b) => b[k])))

const NL = String.fromCharCode(10)
const v6 = (...lines) => ['//@version=6', 'indicator("t")', ...lines].join(NL)
const build = (src) => buildRuntimeIr(src, { bars: BARS, inputs: {}, pane: true, newestBarIsForming: false })
function run(src) {
  const b = build(src)
  if (!b.ok) throw new Error(`refused ${b.refusal.guard}: ${b.refusal.message}`)
  const program = lowerIrProgram(b.ir, { historyFromListing: true })
  const r = execute(program, { bars: BARS.length, series: SERIES, columns: program.columns, confirmed: true })
  return r.outputs.map((o) => Array.from(o))
}
const same = (a, b) => (Number.isNaN(a) && Number.isNaN(b)) || a === b

describe('v6 `and` / `or` with history on the right is the lazy `?:` arm', () => {
  it('`up and ta.change(close) > 0` equals `up ? ta.change(close) > 0 : false`, bar for bar', () => {
    const a = run(v6('up = close > open', 'c = up and ta.change(close) > 0', 'plot(c ? 1 : 0)'))[0]
    const t = run(v6('up = close > open', 'c = up ? ta.change(close) > 0 : false', 'plot(c ? 1 : 0)'))[0]
    a.forEach((x, i) => expect(same(x, t[i]), `bar ${i}`).toBe(true))
    // a hand replay: the change is measured from the previous bar the operand RAN on, not the previous bar
    let last = NaN
    const want = BARS.map((b) => {
      if (!(b.c > b.o)) return 0
      const ch = b.c - last
      last = b.c
      return ch > 0 ? 1 : 0
    })
    a.forEach((x, i) => expect(x, `bar ${i}`).toBe(want[i]))
    // CONTROL: the replay can tell lazy from every-bar on this capture
    const everyBar = BARS.map((b, i) => (b.c > b.o && i > 0 && b.c - BARS[i - 1].c > 0 ? 1 : 0))
    expect(everyBar.some((x, i) => x !== want[i])).toBe(true)
  })

  it('`dn or ta.change(close) > 0` equals `dn ? true : ta.change(close) > 0`', () => {
    const a = run(v6('dn = close < open', 'c = dn or ta.change(close) > 0', 'plot(c ? 1 : 0)'))[0]
    const t = run(v6('dn = close < open', 'c = dn ? true : ta.change(close) > 0', 'plot(c ? 1 : 0)'))[0]
    a.forEach((x, i) => expect(same(x, t[i]), `bar ${i}`).toBe(true))
  })

  it('`up and ta.wma(close, 5) > 1` is `up ? … : false`, the average over the operand\'s runs (⚰️ stopped by name until engine 133)', () => {
    const w = perRun('ta.wma(close, 5)', BARS.map((b) => b.c > b.o), BARS)
    const got = run(v6('up = close > open', 'c = up and ta.wma(close, 5) > 60', 'plot(c ? 1 : 0)'))[0]
    const want = BARS.map((b, i) => (b.c > b.o && w[i] > 60 ? 1 : 0))
    expect(offBars(want, got).slice(0, 3)).toEqual([])
    expect(new Set(want).size).toBe(2)
  })

  it('CONTROL: an operand without history is untouched (`and` stays a plain binary)', () => {
    const a = run(v6('c = close > open and close > close[1]', 'plot(c ? 1 : 0)'))[0]
    a.forEach((x, i) => expect(x, `bar ${i}`).toBe(BARS[i].c > BARS[i].o && i > 0 && BARS[i].c > BARS[i - 1].c ? 1 : 0))
  })
})
