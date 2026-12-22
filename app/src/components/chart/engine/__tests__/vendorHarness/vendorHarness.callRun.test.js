// app/src/components/chart/engine/__tests__/vendorHarness/vendorHarness.callRun.test.js
//
// ─── CALL-RUN — a comma line whose segments are whole calls is its statements ───────────────
//
// `ast/pine.js::blockStatements` splits a comma line whose every segment is a binding, a
// reassignment or ONE WHOLE CALL (`isCallSegment`) into the statements Pine runs left to right
// (User Manual, "Script structure": several statements on one line are separated by commas), at GLOBAL
// SCOPE, which is where a plot can be written.
//
// ⚰️ Before it, the walk that collects outputs read such a line by its FIRST word only:
//   `hline(70), plot(x)`          lost its plot, and refused "offers no plot" on a script that plots
//   `a = 2, plot(close * a)`      the same
//   `plot(close), plot(open)`     refused `pine:statement`
//   `hline(70), hline(30),` then `plot(x)` on the next line: the trailing comma keeps the
//                                 statement open, so the NEXT line's plot went with it
//
// The values are checked against the bars themselves (NYSE:RDDT 1D from its listing, the
// committed capture's own rows) and the hand-worked first bars, and against the same script
// written on separate lines, which is what the comma line means.
import { describe, it, expect, vi, afterEach } from 'vitest'
import path from 'node:path'
import process from 'node:process'

import * as registry from '../../nativeRegistry'
import { loadCapture } from './harness'
import { runOurSide, toProductBars, HARNESS_DEF_ID } from './ourSide'
import { computeRuntimeColumns, probeRuntimeProgram } from '../../runtime/runtimeColumns'
import { translatePine, lexPine, blockStatements } from '../../ast/pine'

const REPO = path.resolve(process.cwd(), '..')
const BARS_FROM = 'trendlines-rddt-1d-2026-09-27.json' // RDDT 1D, starts at the listing
const OBJECTS = 'VITE_PINE_OBJECTS_ONLY_PANE_ENABLED'

const base = () => {
  const loaded = loadCapture(path.join(REPO, 'tests', 'fixtures', 'vendor', 'harness', BARS_FROM))
  if (!loaded.capture) throw new Error(loaded.reason)
  return loaded.capture
}
const host = (source) => {
  vi.stubEnv(OBJECTS, '1')
  const cap = { ...base(), source: { ...base().source, text: source } }
  const ours = runOurSide(cap)
  registry.uninstallUserDefinition(HARNESS_DEF_ID)
  const bars = toProductBars(cap)
  return { ours, bars, n: bars.length }
}
const columnOf = (plot, n) => Array.from({ length: n }, (_, i) => (plot.column || {})[i])
const isNa = (v) => v === null || v === undefined || Number.isNaN(v)
const v5 = (body) => `//@version=5\nindicator("call run")\n${body}\n`
const v4 = (body) => `//@version=4\nstudy("call run")\n${body}\n`
const stmtsOf = (source) => {
  const { tokens, indents } = lexPine(source)
  return blockStatements(tokens, indents, 0)
}
const headersOf = (source) => stmtsOf(source).map((s) => s.header.map((t) => t.value).join(' '))
const formulasOf = (source) => {
  const out = translatePine(source)
  expect(out.refusal, out.refusal && out.refusal.message).toBe(null)
  return out.outputs.map((o) => `${o.kind}:${o.formula}`)
}

afterEach(() => {
  registry.uninstallUserDefinition(HARNESS_DEF_ID)
  vi.unstubAllEnvs()
})

describe('CALL-RUN: the plot on a comma line is drawn, with the right values', () => {
  it('⭐ `a = 2, plot(close * a)` draws twice the close on every bar (it was "offers no plot")', () => {
    const source = v5('a = 2, plot(close * a)')
    const { ours, bars, n } = host(source)
    expect(ours.ok, ours.refusal).toBe(true)
    expect(ours.plots.length).toBe(1)
    const col = columnOf(ours.plots[0], n)
    expect(n).toBeGreaterThan(600) // non-vacuity: the listing's whole history
    // hand-worked: RDDT's first close is 50.44, its second 46
    expect(bars[0].c).toBe(50.44)
    expect(col[0]).toBeCloseTo(100.88, 10)
    expect(col[1]).toBeCloseTo(92, 10)
    for (let i = 0; i < n; i += 1) expect(col[i], `bar ${i}`).toBeCloseTo(2 * bars[i].c, 9)
    // and the per-bar lane, which already ran the line as two statements, draws the same
    expect(probeRuntimeProgram(source).ok).toBe(true)
    const rt = computeRuntimeColumns({ id: 'x', compute: { fn: 'x', source, outputs: { v: 0 } } },
      bars, { tf: 'D', newestBarIsForming: false, historyFromListing: true }).v
    for (let i = 0; i < n; i += 1) expect(col[i], `bar ${i}`).toBeCloseTo(rt[i], 9)
  })

  it('⭐ two plots on one line are two plots, in the order written', () => {
    const { ours, bars, n } = host(v5('plot(close), plot(open)'))
    expect(ours.ok, ours.refusal).toBe(true)
    expect(ours.plots.length).toBe(2)
    const [c, o] = ours.plots.map((p) => columnOf(p, n))
    expect(bars[0].o).toBe(47) // hand-worked: the listing bar opened at 47
    for (let i = 0; i < n; i += 1) {
      expect(c[i], `close, bar ${i}`).toBe(bars[i].c)
      expect(o[i], `open, bar ${i}`).toBe(bars[i].o)
    }
  })

  it('⭐ a line ENDING in a comma no longer takes the next line\'s plot with it', () => {
    const { ours, bars, n } = host(v4('x = sma(close, 5)\nhline(70), hline(30), \nplot(x)'))
    expect(ours.ok, ours.refusal).toBe(true)
    expect(ours.plots.length).toBe(1)
    const col = columnOf(ours.plots[0], n)
    // a five-bar average has no value on the first four bars, then the mean of the last five closes
    for (let i = 0; i < 4; i += 1) expect(isNa(col[i]), `bar ${i}`).toBe(true)
    // hand-worked on the first five closes: (50.44 + 46 + 59.8 + 65.11 + c4) / 5
    expect(bars.slice(0, 4).map((b) => b.c)).toEqual([50.44, 46, 59.8, 65.11])
    expect(col[4]).toBeCloseTo((50.44 + 46 + 59.8 + 65.11 + bars[4].c) / 5, 9)
    for (let i = 4; i < n; i += 1) {
      let s = 0
      for (let k = i - 4; k <= i; k += 1) s += bars[k].c
      expect(col[i], `bar ${i}`).toBeCloseTo(s / 5, 8)
    }
  })

  it('⭐ the comma line is the same translation as the statements on separate lines', () => {
    for (const [oneLine, lines] of [
      ['a = 2, plot(close * a)', 'a = 2\nplot(close * a)'],
      ['plot(close), plot(open)', 'plot(close)\nplot(open)'],
      ['hline(70), plot(close)', 'hline(70)\nplot(close)'],
      ['x = sma(close, 5)\nhline(70), hline(30), \nplot(x)', 'x = sma(close, 5)\nhline(70)\nhline(30)\nplot(x)'],
      ['a = 1, a := 3, plot(close * a)', 'a = 1\na := 3\nplot(close * a)'],
      // a binding beside a call whose value nobody reads (a v4 idiom): the binding is the first segment's alone
      ['p = ta.highest(high, 10), ta.barssince(close > open)\nplot(p)', 'p = ta.highest(high, 10)\nta.barssince(close > open)\nplot(p)'],
    ]) {
      const got = formulasOf(v5(oneLine))
      expect(got.length, oneLine).toBeGreaterThan(0) // non-vacuity: an output was collected at all
      expect(got, oneLine).toEqual(formulasOf(v5(lines)))
      const levels = (src) => ((translatePine(src).presentation || {}).levels || []).map((l) => l.value)
      expect(levels(v5(oneLine)), oneLine).toEqual(levels(v5(lines)))
    }
    // and the levels on such a line are still the script's levels
    expect(((translatePine(v5('hline(70), hline(30), \nplot(close)')).presentation || {}).levels || []).map((l) => l.value))
      .toEqual([70, 30])
  })
})

describe('CALL-RUN controls: what is not a run of statements stays one line', () => {
  it('a whole call splits; the statement list says so', () => {
    expect(headersOf(v5('x = 1, x := 2, plot(close)')).slice(1)).toEqual(['x = 1', 'x := 2', 'plot ( close )'])
    expect(headersOf(v5('label.delete(a), label.delete(b)')).slice(1)).toEqual(['label.delete ( a )', 'label.delete ( b )'])
  })

  it('⛔ a comma inside a call is an argument, never a separator', () => {
    expect(headersOf(v5('plot(sma(close, 20), color = color.new(color.red, 0))')).length).toBe(2)
  })

  it('⛔ a call with something after its closing bracket is not a whole call: the line stays whole', () => {
    expect(headersOf(v5('a = 1, foo(close).bar()')).length).toBe(2)
    expect(headersOf(v5('a = 1, foo(close) + 1')).length).toBe(2)
  })

  it('⛔ a bare expression, an arrow or an empty segment keeps the line whole (all or nothing)', () => {
    expect(headersOf(v5('plot(close), close > open')).length).toBe(2)
    expect(headersOf(v5('f(x) => x, plot(close)')).length).toBe(2)
    expect(headersOf(v5('plot(close), , plot(open)')).length).toBe(2)
  })

  it('⛔ inside a block or a function body the line is left as it was (global scope only)', () => {
    // a function ending `a = x, g(a)` returns its LAST statement: the lanes that run statements own that reading
    const fn = stmtsOf(v5('g(v) => v * 3\nf(x) =>\n    a = x, g(a)\nplot(f(close))'))
    const body = fn.find((s) => s.header[0].value === 'f').sub
    expect(body.map((s) => s.header.map((t) => t.value).join(' '))).toEqual(['a = x , g ( a )'])
    const blk = stmtsOf(v5('if close > open\n    hline(1), hline(2)\nplot(close)'))
    expect(blk.find((s) => s.header[0].value === 'if').sub.length).toBe(1)
    // CONTROL: bindings on one line inside a block still split, as they did before this rule
    const bind = stmtsOf(v5('if close > open\n    a = 1, b = 2\nplot(close)'))
    expect(bind.find((s) => s.header[0].value === 'if').sub.length).toBe(2)
  })

  it('⛔ a line with a block beneath it does not split on a call', () => {
    const hs = headersOf(v5('hline(70), x = switch\n    close > open => 1\n    => 0\nplot(x)'))
    expect(hs).toContain('hline ( 70 ) , x = switch')
  })
})
