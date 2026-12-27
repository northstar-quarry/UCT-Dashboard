// app/src/components/chart/engine/runtime/__tests__/callPaths.test.js
//
// ⭐⭐⭐ (2026-12-23) A FUNCTION CALLED INSIDE ANOTHER ONE KEEPS ITS VALUES PER PATH OF CALLS (`../callPaths.js`).
// The vendor's numbers are `hist-check-111` (values) and `hist-check-112` (lines), RDDT 1D.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'
import { separateCallPaths, MAX_CALL_PATHS } from '../callPaths.js'
import { validateIr } from '../ir.js'
import { taintCfg } from '../taintCfg.js'

const capture = (n) => JSON.parse(readFileSync(resolve(process.cwd(), '..', `tests/fixtures/vendor/harness/hist-check-${n}-rddt-1d-2026-12-23.json`), 'utf8'))
const script = (n) => readFileSync(resolve(process.cwd(), '..', `tools/visual_conformance/probes/hist-check-${n}.pine`), 'utf8')
const barsOf = (cap) => {
  const at = (k) => cap.bars.fields.indexOf(k)
  return cap.bars.rows.map((r) => ({ t: r[at('time')], o: r[at('open')], h: r[at('high')], l: r[at('low')], c: r[at('close')], v: r[at('volume')] }))
}
const programOf = (src, bars) => {
  const built = buildRuntimeIr(src, { bars, inputs: {} })
  if (!built.ok) throw new Error(`refused: ${built.refusal.guard}: ${built.refusal.message}`)
  return lowerIrProgram(built.ir)
}
const run = (src, bars) => {
  const program = programOf(src, bars)
  const series = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(bars.map((b) => b[k])))
  return execute(program, { bars: bars.length, series, columns: program.columns, confirmed: true }).outputs.map((o) => Array.from(o))
}
const FEW = Array.from({ length: 5 }, (_, i) => ({ t: 1700000000 + i * 86400, o: 1, h: 9, l: 0, c: 1 + i, v: 10 }))
const few = (src) => run(`//@version=5\nindicator("t")\n${src}`, FEW)
const SUM = 'g(v) =>\n    var float s = 0.0\n    s := s + v\n    s\n'

describe('what TradingView draws', () => {
  it('hist-check-111: every plot on every bar (a `var`, a past value, an average, one and two levels down, in a loop)', () => {
    const cap = capture(111)
    const ours = run(script(111), barsOf(cap))
    expect(cap.study.plots).toHaveLength(12)
    cap.study.plots.forEach((p, k) => {
      const c = cap.plotValues.fields.indexOf(p.id)
      cap.plotValues.rows.forEach((row, i) => {
        if (row[c] === null) expect(ours[k][i], `${p.title} bar ${i}`).toBeNaN()
        else expect(Math.abs(ours[k][i] - row[c]) <= 1e-9 * Math.max(1, Math.abs(row[c])), `${p.title} bar ${i}: ${ours[k][i]} / ${row[c]}`).toBe(true)
      })
    })
  })
  it('hist-check-112: eight lines, two for each of the four calls', () => {
    const cap = capture(112)
    const bars = barsOf(cap)
    const built = buildRuntimeIr(script(112), { bars, inputs: {}, objectsInRun: true, tf: 'D', basePeriod: 'D' })
    expect(built.ok, JSON.stringify(built.refusal)).toBe(true)
    const program = lowerIrProgram(built.ir)
    const series = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(bars.map((b) => b[k])))
    const { live } = execute(program, { bars: bars.length, series, columns: program.columns, confirmed: true, barTimes: bars.map((b) => b.t) }).objects.finish()
    const sorted = (xs) => xs.map((x) => Math.round(x * 100) / 100).sort((x, y) => x - y)
    expect(sorted(live.map((o) => o.props.y1))).toEqual(sorted(cap.objects.records.lines.map((l) => l.y1)))
    expect(live).toHaveLength(8)
  })
})

describe('the rule', () => {
  it('two calls of the outer function keep two sums, at every depth', () => {
    expect(few(`${SUM}c(m) => g(close * m) + 0\nd(m) => c(m) + 0\nplot(d(1))\nplot(d(2))\nplot(c(3))`))
      .toEqual([[1, 3, 6, 10, 15], [2, 6, 12, 20, 30], [3, 9, 18, 30, 45]])
  })
  it('two inner calls of each keep four', () => {
    expect(few(`${SUM}c(m) =>\n    a = g(close * m)\n    b = g(m)\n    a * 100 + b\nplot(c(1))\nplot(c(2))`))
      .toEqual([[101, 302, 603, 1004, 1505], [202, 604, 1206, 2008, 3010]])
  })
  it('a call in a loop is one path', () => {
    expect(few(`${SUM}c(m) => g(close * m) + 0\nx = 0.0\nfor i = 1 to 2\n    x := c(i)\nplot(x)`)).toEqual([[3, 9, 18, 30, 45]])
  })
  it('a path not taken on a bar keeps what it had', () => {
    expect(few(`${SUM}c(m) => g(m) + 0\nx = 0.0\nif bar_index % 2 == 0\n    x := c(1)\ny = c(10)\nplot(x)\nplot(y)`))
      .toEqual([[1, 0, 2, 0, 3], [10, 20, 30, 40, 50]])
  })
  it('a script with one path per call keeps the table it had', () => {
    for (const src of [`${SUM}plot(g(close))\nplot(g(open))`, `${SUM}c(m) => g(m) + 0\nplot(c(close))`, 'h(v) => v * 2\nc(m) => h(m) + 1\nplot(c(close))\nplot(c(open))']) {
      const p = programOf(`//@version=5\nindicator("t")\n${src}`, FEW)
      expect(p.callSites.some((c) => c.callBase || c.idle), src).toBe(false)
    }
  })
  it('the entries of each path own blocks of their own, and what a call may write is found through its path', () => {
    const p = programOf(`//@version=5\nindicator("t")\n${SUM}c(m) => g(close * m) + 0\nplot(c(1))\nplot(c(2))`, FEW)
    const outer = p.callSites.map((c, i) => i).filter((i) => p.functions[p.callSites[i].fn].name === 'c')
    const cfg = taintCfg(p)
    const writes = outer.map((i) => [...cfg.siteWrites[i].persist])
    expect(writes[0]).toHaveLength(1)
    expect(writes[1]).toHaveLength(1)
    expect(writes[0]).not.toEqual(writes[1])
  })
})

describe('the table', () => {
  const CALL = 'call'
  const call = (site) => ({ kind: CALL, site })
  const owns = (f) => f.state === true
  it('a number between two inner calls that belongs elsewhere is left idle', () => {
    // main calls `outer` (3 and 4); `outer` calls `keep` at 0 and 2; 1 is another function's
    const fns = [{ state: true }, { body: [call(0), call(2)] }, { body: [call(1)] }]
    const sites = [{ fn: 0 }, { fn: 0 }, { fn: 0 }, { fn: 1 }, { fn: 1 }]
    expect(separateCallPaths(fns, sites, CALL, owns)).toBe(true)
    expect(sites[3].callBase).toBeUndefined()
    expect(sites[4].callBase).toBe(5)
    expect(sites.slice(5).map((s) => !!s.idle)).toEqual([false, true, false])
  })
  it('an idle number owns no ring, so none is asked of it (and one that runs is still checked)', () => {
    const src = '//@version=5\nindicator("t")\nf(x) =>\n    s = 0.0\n    s := x * 2 + nz(s[3])\n    s\ng(x) =>\n    s = 0.0\n    s := x * 3 + nz(s[1])\n    s\nplot(f(close))\nplot(g(close))'
    const { ir } = buildRuntimeIr(src, { bars: FEW, inputs: {} })
    const f = ir.functions.findIndex((x) => x.name === 'f')
    const shallow = ir.history.findIndex((h) => h.depth === 1)
    const plus = (cs) => ({ ...ir, callSites: [...ir.callSites, { fn: f, persistBase: 0, historyBase: shallow, ...cs }] })
    expect(validateIr(plus({ idle: true }))).toBe(true)
    expect(() => validateIr(plus({}))).toThrow(/its ring was planned for depth 1/)
  })
  it('⛔ more paths than the table holds is said, not run', () => {
    const fns = [{ state: true }]
    const sites = []
    for (let d = 1; d < 14; d += 1) { fns.push({ body: [call(sites.length), call(sites.length + 1)] }); sites.push({ fn: d - 1 }, { fn: d - 1 }) }
    sites.push({ fn: 13 }, { fn: 13 })
    expect(separateCallPaths(fns, sites, CALL, owns)).toBe(false)
    expect(sites.length).toBeLessThanOrEqual(MAX_CALL_PATHS)
  })
})
