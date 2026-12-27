// app/src/components/chart/engine/runtime/__tests__/historyPerRunArms.test.js
//
// ENGINE 135: A CHOICE (`?:`, v6 `and` / `or`), A LOOP, `ta.vwap` AND THE PAST OF AN EXPRESSION, where the code runs on
// some bars, in the plot build AND in the drawing build.
//
// TradingView's own reading (`hist-check-10`, Pine v6, NYSE:RDDT 1D from its first bar), one row at a time: each row is cut
// out of the captured script, run in both builds and compared bar by bar.
//   l_*  a built-in in a loop: one value a bar, the last pass's, each pass working from the bars before (`ta.valuewhen`
//        alone counts every pass);  m_*  the same in a loop inside a block;  n_*  behind an `if` inside the loop
//   a_*  a choice inside a block;  r_*  a choice at the root, read plainly, in a block, by a window, or a bar back
//   q_*  the right side of v6 `and` / `or`;  b_v*, v_*  VWAP
// Two older readings (2026-12-12) say the same: `h8` (loops, `while` too) and `h9` (an expression's past in a block).
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'

const DIR = path.resolve(process.cwd(), '..', 'tests/fixtures/vendor')
const load = (f) => JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'))
const CAP = load('harness/hist-check-10-rddt-1d-2026-12-22.json')
const barsOf = (cap) => cap.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v: v == null ? 0 : v }))
const nn = (y) => (y == null || Number.isNaN(y) ? null : y)
const columnAt = (cap, at) => {
  const by = new Map(cap.plotValues.rows.map((r) => [r[0], r[at]]))
  return cap.bars.rows.map((b) => nn(by.get(b[0])))
}
const run = (source, bars, objectsInRun, extra = {}) => {
  const src = source + (objectsInRun ? "\nif barstate.islast\n    label.new(bar_index, close, 'x')" : '')
  const built = buildRuntimeIr(src, { bars, inputs: {}, tf: 'D', basePeriod: 'D', pane: true, newestBarIsForming: false,
    interpretOpts: { newestBarIsForming: false }, ...(objectsInRun ? { objectsInRun } : {}), ...extra })
  if (!built.ok) return { guard: built.refusal.guard, message: built.refusal.message }
  const program = lowerIrProgram(built.ir, { historyFromListing: true })
  const r = execute(program, { bars: bars.length, columns: program.columns, confirmed: true, barTimes: bars.map((b) => b.t),
    series: ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(bars.map((b) => b[k]))) })
  return { ys: r.outputs.map((o) => Array.from(o).map(nn)) }
}
const offOf = (want, got) => want.map((w, i) => [i, w, got[i]])
  .filter(([, w, g]) => (w === null || g === null ? w !== g : !(Math.abs(g - w) <= 1e-7 * Math.max(1, Math.abs(w)))))

/** The captured script cut down to one plotted row: what it reads, its declaration, its line and the lines around it. */
const oneRow = (title) => {
  const lines = CAP.source.text.split('\n')
  const need = new Set([title])
  const has = (l) => [...need].some((x) => new RegExp(`^\\s*(float )?${x} :?= `).test(l))
  for (const l of lines.filter(has)) for (const w of ['f_vw', 'f_sar', 'f_above', 't0']) if (l.includes(w)) need.add(w)
  const out = []
  let around = []
  let body = false
  for (const l of lines) {
    if (/^(\/\/@version|indicator|up =|big =|wk =)/.test(l)) { out.push(l); continue }
    if (/^plot\(/.test(l)) continue
    if (/^\S/.test(l)) {
      around = []
      body = /=>/.test(l) && [...need].some((x) => l.startsWith(`${x}(`))
      if (body || (!/=>/.test(l) && has(l))) out.push(l)
      else if (/^(if|for) /.test(l)) around = [l]
      continue
    }
    if (body) out.push(l)
    else if (/^ {4}(if|for) /.test(l)) around.push(l)
    else if (has(l)) { out.push(...around, l); around = [] }
  }
  return [...out, `plot(${title}, "${title}")`].join('\n')
}
/** TradingView's own SAR starts on the chart's SECOND bar and nowhere else, so where the code skipped that bar it is blank
 *  for good. A blank line helps nobody: refused by name instead. */
const BLANK_FOR_GOOD = ['s_fn', 'b_sar']
const ROWS = CAP.study.plots.map((p) => p.title).filter((t) => t !== 'n_CONTROL')

describe('Pine v6, NYSE:RDDT 1D (`hist-check-10`)', () => {
  const bars = barsOf(CAP)
  const want = (title) => columnAt(CAP, CAP.plotValues.fields.indexOf(CAP.study.plots.find((p) => p.title === title).id))
  it('CONTROL: the reading holds what it says', () => {
    expect(ROWS.length).toBe(44)
    expect(bars.length).toBeGreaterThan(600)
    for (const t of BLANK_FOR_GOOD) expect(want(t).every((v) => v === null), t).toBe(true)
    // the loop's and the block's numbers are not the every-bar ones, so a match means something
    expect(offOf(want('m_sma'), want('l_hi')).length).toBeGreaterThan(300)
  })
  describe.each([['plot build', false], ['drawing build', true]])('%s', (_n, drawing) => {
    it.each(ROWS.filter((t) => !BLANK_FOR_GOOD.includes(t)))('%s is TradingView\'s on every bar', (title) => {
      const src = oneRow(title)
      const r = run(src, bars, drawing)
      expect(r.guard ? `${r.guard} ${r.message}\n${src}` : 'built').toBe('built')
      expect(offOf(want(title), r.ys[0]).slice(0, 3), src).toEqual([])
    })
    it.each(BLANK_FOR_GOOD)('⛔ %s: refused by name, never another number', (title) => {
      expect(run(oneRow(title), bars, drawing).guard).toBeTruthy()
    })
  })
})

describe.each([
  ['h8, built-ins in `for` and `while`', 'cond-history/vw-wsc-h8-ta-in-loop-rddt-1d-2026-12-12.json'],
  ['h9, an expression\'s past in a block', 'cond-history/vw-wsc-h9-expr-history-block-rddt-1d-2026-12-12.json'],
])('%s', (_n, file) => {
  const cap = load(file)
  it.each([['plot build', false], ['drawing build', true]])('%s: every column is TradingView\'s', (_b, drawing) => {
    const r = run(cap.source.text, barsOf(cap), drawing)
    expect(r.message).toBeUndefined()
    cap.plotValues.fields.slice(1).forEach((title, k) => expect(offOf(columnAt(cap, k + 1), r.ys[k]).slice(0, 3), title).toEqual([]))
  })
})

describe('what no reading shows stays refused, by name', () => {
  const bars = barsOf(CAP)
  const HEAD = '//@version=6\nindicator("t")\nfloat y = na\n'
  it.each([
    // (`ta.linreg` and `ta.cci`, in a loop and in a choice inside one, stood here until `hist-check-390` read them: engine 149)
    ['`ta.sar` in a loop', 'for i = 1 to 3\n    y := ta.sar(0.02, 0.02, 0.2)\nplot(y)', 'ta.sar'],
    ['`ta.vwap` of a value a loop works out', 'for i = 1 to 3\n    y := ta.vwap(close * i)\nplot(y)', 'ta.vwap'],
  ])('⛔ %s', (_n, body, names) => {
    const r = run(HEAD + body, bars, false)
    expect(r.guard).toBe('runtime:conditional-history')
    expect(r.message).toContain(names)
  })
  it('CONTROL: not a session VWAP in a block on an intraday chart: the sums of the block\'s own runs, from its first of the day (`hist-check-604` A9)', () => {
    const five = Array.from({ length: 234 }, (_, i) => ({ ...bars[i % bars.length], t: Date.UTC(2024, 0, 8 + Math.floor(i / 78), 14, 30) / 1000 + (i % 78) * 300 }))
    const r = run(`${HEAD}if close > open\n    y := ta.vwap(close)\nplot(y)`, five, false, { tf: '5', basePeriod: '5' })
    let [pv, v] = [0, 0]
    const want = five.map((b, i) => {
      if (i % 78 === 0) [pv, v] = [0, 0]
      if (!(b.c > b.o)) return null
      pv += b.c * b.v
      v += b.v
      return pv / v
    })
    expect(offOf(want, r.ys[0])).toEqual([])
  })
  it('a NAME\'s past in a block is every bar\'s, not the block\'s', () => {
    const r = run(`${HEAD}s = close * 2\nif close > open\n    y := s[1]\nplot(y)`, bars, false)
    expect(offOf(bars.map((b, i) => (b.c > b.o && i ? bars[i - 1].c * 2 : null)), r.ys[0])).toEqual([])
  })
})
