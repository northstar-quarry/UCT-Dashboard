// ⭐⭐ (2026-12-27) WHAT A BLANK IN THE SOURCE DOES TO A BUILT-IN, read off TradingView (NYSE:RDDT 1D): `hist-check-959` misses one bar in sixty, `-960`
// has no value for thirty bars and misses one later. Every plot on every bar: on the page, on the bar-by-bar run handed a plain series, and on the run
// holding the gappy value itself. The server's lane reads the page's trees (`tests/fixtures/ast/blanks_in_windows_parity.json`).
import { it, expect, beforeAll, afterAll, describe } from 'vitest'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { paste, openDoor, closeDoor } from './memberDoorRun.js'
import { interpret } from '../../ast/interpret.js'
import { translatePine } from '../../ast/pine.js'

const at = (...p) => path.resolve(process.cwd(), '..', 'tests', 'fixtures', ...p)
const FIXTURE = at('ast', 'blanks_in_windows_parity.json')
const capture = (n) => JSON.parse(readFileSync(at('vendor', 'harness', `hist-check-${n}-rddt-1d-2026-12-27.json`), 'utf8'))
const SYMBOL = { ticker: 'RDDT', exchange: 'NYSE', tickerid: 'NYSE:RDDT', securityType: 'Stock' }
const PINE = { pineCompare: true, historyFromListing: true, naConditionFalse: true }
const RUN = '\nvar int seen = 0\nif close > open\n    seen += 1\nplot(seen)\n'
const COUNT = 'var int kk = 0\nif close > open\n    kk += 1\n'
// the gappy source as the run's own value
const OWN = {
  959: ['gap = bar_index % 60 == 7 ? na : close', `${COUNT}gap = kk >= 0 and bar_index % 60 == 7 ? na : close`],
  960: ['L = bar_index < 30 or bar_index == 200 ? na : close', `${COUNT}L = kk >= 0 and (bar_index < 30 or bar_index == 200) ? na : close`],
}
const barsOf = (d) => d.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
const same = (g, w) => (w === null ? !Number.isFinite(g) : Math.abs(g - w) <= 1e-9 * Math.max(1, Math.abs(w)))
/** the plots of a capture that differ on some bar; `only` keeps those the page reads (it is asked for one plot at a time) */
const wrongIn = (d, source, more, keep = () => true) => {
  const bars = barsOf(d)
  const seen = new Map(d.plotValues.rows.map((r) => [r[0], r]))
  const titles = d.study.plots.map((p) => p.title)
  const lines = source.split(/\r?\n/).filter((l) => !/^plot/.test(l) || keep(/"(\w+)"\)$/.exec(l)[1]))
  const r = paste(lines.join('\n') + more, { bars, symbol: SYMBOL, exchangeOf: () => 'NYSE' })
  expect(r.ok, String(r.reason)).toBe(true)
  const shown = titles.filter(keep)
  const wrong = shown.filter((t, i) => bars.some((b, k) => seen.has(b.t) && !same(r.plots[i][k], seen.get(b.t)[titles.indexOf(t) + 1])))
  return { wrong, r, kind: r.built.definition.compute.kind, shown, bars, seen, titles }
}

beforeAll(openDoor)
afterAll(closeDoor)

// (these the page hands to the run: `ta.mode`, `ta.variance`, `ta.mfi` of a series of its own, `ta.max`, `ta.min`, and `ta.percentrank` of nothing)
const RUNS_OWN = { 959: ['c4', 'd1'], 960: ['a2', 'a7', 'a11', 'a35', 'a41', 'a42'] }

describe('a blank in the source of a built-in, beside TradingView', () => {
  it.each([959, 960])('capture %i on the page', (n) => {
    const d = capture(n)
    const { kind, wrong, shown } = wrongIn(d, d.source.text, '', (t) => !RUNS_OWN[n].includes(t))
    expect(kind).toBe('ast')
    expect(shown.length).toBeGreaterThan(30)
    expect(wrong).toEqual([])
  }, 60000)

  it.each([959, 960])('capture %i on the bar-by-bar run', (n) => {
    const d = capture(n)
    const { kind, wrong } = wrongIn(d, d.source.text, RUN)
    expect(kind).toBe('runtime')
    expect(wrong).toEqual([])
  }, 60000)

  it.each([959, 960])('capture %i, the gappy value kept by the run itself', (n) => {
    const d = capture(n)
    const [was, own] = OWN[n]
    expect(d.source.text).toContain(was)
    const { kind, wrong } = wrongIn(d, d.source.text.replace(was, () => own), RUN)
    expect(kind).toBe('runtime')
    expect(wrong).toEqual([])
  }, 60000)

  it('the trees the server reads are the ones the page writes', () => {
    const d = capture(960)
    const { r, shown, bars, seen, titles } = wrongIn(d, d.source.text, '', (t) => !RUNS_OWN[960].includes(t))
    const n = 260
    const cases = Object.values(r.built.definition.compute.trees).map((ast, i) => ({ plot: shown[i], ast, expected: bars.slice(0, n).map((b) => (seen.has(b.t) ? seen.get(b.t)[titles.indexOf(shown[i]) + 1] : 'unseen')) }))
    const doc = { about: 'Capture 960 (NYSE:RDDT 1D, v5): the page lane’s trees, their bars and what TradingView drew. Written by blanksInWindows.test.js with BLANKS_WRITE_FIXTURE=1.', opts: PINE, bars: bars.slice(0, n), cases }
    if (process.env.BLANKS_WRITE_FIXTURE === '1') writeFileSync(FIXTURE, JSON.stringify(doc) + '\n')
    const kept = JSON.parse(readFileSync(FIXTURE, 'utf8'))
    expect(kept.cases).toEqual(JSON.parse(JSON.stringify(cases)))
  }, 60000)

  it('⛔ away from the listing a percent rank before its source begins is not known, and a formula of our own keeps its rule', () => {
    const bars = barsOf(capture(960)).slice(0, 40)
    const close = { type: 'series', name: 'close' }
    const late = { type: 'op', name: '?:', args: [{ type: 'op', name: '<', args: [{ type: 'series', name: 'barindex' }, { type: 'num', value: 30 }] }, { type: 'op', name: '/', args: [{ type: 'num', value: 0 }, { type: 'num', value: 0 }] }, close] }
    const rank = { type: 'call', name: 'percentrank', args: [late, { type: 'num', value: 5 }] }
    expect(interpret(rank, bars, {}, undefined, undefined, PINE)[20]).toBe(0)
    expect(interpret(rank, bars, {}, undefined, undefined, { ...PINE, historyFromListing: false })[20]).toBeNaN()
    expect(interpret(rank, bars, {})[20]).toBeNaN()
  })

  it('a regression read ahead of its last bar, which the run writes out itself, holds the same', () => {
    const bars = barsOf(capture(959))
    const read = (x) => paste(`//@version=5\nindicator("t")\ngap = bar_index % 60 == 7 ? na : close\nx = ${x}\nplot(ta.linreg(x, 10, -10))\nplot(ta.linreg(x, 10, 10))\nplot(ta.linreg(x, 10, 0))\n`, { bars, symbol: SYMBOL, exchangeOf: () => 'NYSE' })
    const [whole, gappy] = [read('close'), read('gap')]
    for (const r of [whole, gappy]) expect(r.ok, String(r.reason)).toBe(true)
    for (let i = 60; i < bars.length; i++) {
      const hole = i % 60 >= 7 && i % 60 < 17
      for (let k = 0; k < 3; k++) {
        if (hole) expect(gappy.plots[k][i], `${k} ${i}`).toBeNaN()
        else expect(gappy.plots[k][i], `${k} ${i}`).toBeCloseTo(whole.plots[k][i], 8)
      }
      // (a straight line: as far on from its end as the third is back)
      expect(whole.plots[0][i] + whole.plots[1][i], String(i)).toBeCloseTo(2 * whole.plots[2][i], 6)
    }
  }, 60000)

  it('a regression of a price, or of averages of one, is written as it was; of a source that may miss a bar, its deviation is asked too', () => {
    const tree = (x) => JSON.stringify(translatePine(`//@version=6\nindicator("t")\nplot(ta.linreg(${x}, 20, 0))\n`, { strict: true }).outputs[0].ast)
    for (const x of ['close', 'hl2', 'ta.ema(close, 9)', 'close - math.avg(ta.highest(high, 20), ta.sma(close, 20))', 'close[1]']) expect(tree(x), x).not.toContain('"dev"')
    for (const x of ['volume', 'close / open', 'close > open ? close : na', 'ta.rsi(close, 14)']) expect(tree(x), x).toContain('"dev"')
  })
})
