// app/src/components/chart/engine/ast/sessionIsLastBar.test.js
//
// `session.islastbar` / `session.islastbar_regular`: does this bar reach the END of its session? By the clock, never by which bar came next.
// READ ON TRADINGVIEW: `hist-check-917`, NYSE:RDDT by day, 15 and 60 minutes, and 60 minutes with extended hours on; 3,328 bars, two half days
// (27 November and 24 December 2026) among them. Every number here is TradingView's own.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { translatePine } from './pine.js'
import { interpret } from './interpret.js'
import { parseFormula } from './parse.js'
import { computeRuntimeColumns } from '../runtime/runtimeColumns.js'

const HARNESS = path.join(path.resolve(process.cwd(), '..'), 'tests', 'fixtures', 'vendor', 'harness')
const V6 = '//@version=6\nindicator("p")\n'
const read = (id) => {
  const d = JSON.parse(fs.readFileSync(path.join(HARNESS, `hist-check-917-rddt-${id}-2026-12-27.json`), 'utf8'))
  const at = new Map(d.plotValues.rows.map((r) => [r[0], r]))
  const titles = d.study.plots.map((p) => p.title)
  const bars = d.bars.rows.map((r) => ({ t: r[0], o: r[1], h: r[2], l: r[3], c: r[4], v: r[5] })).filter((b) => at.has(b.t))
  return { bars, col: (title) => bars.map((b) => at.get(b.t)[1 + titles.indexOf(title)]) }
}
const CHARTS = [['1d', 'D', 694, 694], ['15', '15', 878, 35], ['60', '60', 878, 127], ['60x', '60', 878, 56]]
const page = (expr, bars, tf) => {
  const t = translatePine(`${V6}plot(${expr})`, { strict: true, basePeriod: tf })
  expect(t.ok && !t.outputs[0].refusal, JSON.stringify(t.refusal || t.outputs[0].refusal)).toBe(true)
  return Array.from(interpret(parseFormula(t.outputs[0].formula).ast, bars, {}, undefined, undefined, { tf, pineCompare: true }))
}
let n = 0
const run = (body, bars, tf) => {
  const id = `lastbar-${n += 1}`
  let t = 0
  const cols = computeRuntimeColumns({ id, meta: { runtimeHistory: 'listing' }, compute: { kind: 'runtime', fn: `runtime:${id}`, outputs: { a: 0 }, source: `${V6}${body}\n` } }, bars,
    { tf, symbol: { ticker: 'RDDT', exchange: 'NYSE' }, newestBarIsForming: false, historyFromListing: true }, { incremental: false, budgetMs: 1e9, now: () => (t += 1) })
  return Array.from(cols.a)
}

describe('the last bar of a session', () => {
  for (const [id, tf, bars, lasts] of CHARTS) {
    it(`${id}: both flags are TradingView's on every bar, as a line and in a bar-by-bar script`, () => {
      const c = read(id)
      expect(c.bars).toHaveLength(bars)
      expect(c.col('last').filter((v) => v === 1)).toHaveLength(lasts)
      for (const [name, title] of [['session.islastbar', 'last'], ['session.islastbar_regular', 'lastr']]) {
        expect(page(`${name} ? 1 : 0`, c.bars, tf), name).toEqual(c.col(title))
        expect(run(`f() => ${name} ? 1 : 0\nplot(f())`, c.bars, tf), name).toEqual(c.col(title))
      }
      const from = c.col('count')[0] - c.col('last')[0]
      expect(run('var int n = 0\nif session.islastbar\n    n += 1\nplot(n)', c.bars, tf).map((v) => v + from)).toEqual(c.col('count'))
    })
  }
  it('every daily bar is the FIRST of its session too, the oldest among them', () => {
    const c = read('1d')
    expect(new Set(c.col('first'))).toEqual(new Set([1]))
    // (a formula kept without its chart leaves the oldest bar blank: it cannot know what came before)
    expect(page('session.isfirstbar ? 1 : 0', c.bars, 'D').slice(1)).toEqual(c.col('first').slice(1))
    expect(run('f() => session.isfirstbar ? 1 : 0\nplot(f())', c.bars, 'D')).toEqual(c.col('first'))
  })
  it('24 December with extended hours: nothing traded from 16:00 on, and no bar of that day is its last', () => {
    const c = read('60x')
    const day = c.bars.map((b, i) => [new Date(b.t * 1000).toLocaleDateString('en-CA', { timeZone: 'America/New_York' }), i]).filter(([d]) => d === '2026-12-24').map(([, i]) => i)
    expect(day.length).toBe(10)
    expect(day.map((i) => c.col('last')[i])).toEqual(day.map(() => 0))
    expect(day.filter((i) => c.col('lastr')[i] === 1)).toHaveLength(1)
  })
  it('asked for a day, a week or a month every bar is one, in both paths; ⛔ asked for minutes it is refused by name', () => {
    const c = read('1d')
    const once = (values) => [...new Set(values.filter(Number.isFinite))]
    expect(page('request.security(syminfo.tickerid, "D", session.islastbar ? 1 : 0)', c.bars, 'D')).toEqual(c.col('d'))
    for (const [ask, atLeast] of [['D', 694], ['W', 692], ['M', 680]]) {
      const lines = `f() =>\n    var int n = 0\n    if session.islastbar_regular\n        n := 1\n    n\nplot(request.security(syminfo.tickerid, "${ask}", f()))`
      for (const values of [page(`request.security(syminfo.tickerid, "${ask}", session.islastbar ? 1 : 0)`, c.bars, 'D'), run(lines, c.bars, 'D')]) {
        expect(once(values), ask).toEqual([1])
        expect(values.filter(Number.isFinite).length, ask).toBeGreaterThanOrEqual(atLeast)
      }
    }
    expect(run('plot(request.security(syminfo.tickerid, "W", session.islastbar ? 1 : 0))', c.bars, 'D').slice(1)).toEqual(c.col('w').slice(1))
    const q = read('15')
    const t = translatePine(`${V6}plot(request.security(syminfo.tickerid, "60", session.islastbar ? 1 : 0))`, { strict: true, basePeriod: '15' })
    expect(JSON.stringify(t.refusal || t.outputs[0].refusal)).toMatch(/islastbar/)
    expect(() => run('plot(request.security(syminfo.tickerid, "60", session.islastbar ? 1 : 0))', q.bars, '15')).toThrow(/session\.islastbar/)
  })
})
