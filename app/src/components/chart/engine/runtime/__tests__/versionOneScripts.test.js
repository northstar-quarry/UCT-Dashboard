// ⭐⭐ (engine 157) A SCRIPT WITH NO VERSION LINE IS VERSION 1 OF PINE, as TradingView draws it (`hist-check-684`: every plot on all 694 days). ⚰️ `time("D")`
// came back in seconds, a thousandth of the number; a pivot was drawn on its own bar, before the bars that confirm it; and `valuewhen` was refused in a
// function or another timeframe. The formula box writes no `study(` and keeps its own words.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { toProductBars } from '../../__tests__/vendorHarness/ourSide.js'
import { translatePine } from '../../ast/pine.js'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { paste, openDoor, closeDoor, walk } from './memberDoorRun.js'

beforeAll(openDoor)
afterAll(closeDoor)

const cap = JSON.parse(readFileSync(path.resolve(process.cwd(), '../tests/fixtures/vendor/harness/hist-check-684-rddt-1d-2026-12-25.json'), 'utf8'))
const missing = (x) => x == null || !Number.isFinite(x)
const same = (a, b) => (missing(a) ? missing(b) : !missing(b) && Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a)))
const lines = cap.source.text.split('\n')

describe('a script with no version line', () => {
  it.each(cap.study.plots.map((p, k) => [p.title, k]))('%s is TradingView’s on every day', (title, k) => {
    const p = paste(lines.filter((l) => !/^plot\(/.test(l) || l.includes(`"${title}"`)).join('\n'),
      { bars: toProductBars(cap), symbol: { ticker: 'RDDT', exchange: 'NYSE', tickerid: 'NYSE:RDDT', securityType: 'Stock' } })
    expect(p.ok ? 'drawn' : p.reason).toBe('drawn')
    const at = cap.plotValues.rows.findIndex((r, i) => !same(r[k + 1], p.plots[0][i]))
    expect(at < 0 ? null : [at, cap.plotValues.rows[at][k + 1], p.plots[0][at]]).toBe(null)
    expect(cap.plotValues.rows.length).toBe(694)
  }, 60000)
  it.each(['time("D")', 'time - time("W")', 'pivothigh(high, 2, 2)', 'pivotlow(3, 1)', 'fixnan(pivothigh(high, 2, 2))', 'valuewhen(close > open, high, 1)',
    'security(tickerid, "W", valuewhen(close > open, high, 0))', 'change(time("W")) != 0 ? 1 : 0', 'barssince(close > open)', 'highestbars(5)', 'sar(0.02, 0.02, 0.2)',
    'stoch(close, high, low, 14)', 'n', 'dayofweek'])('%s is what version 2 answers', (e) => {
    const bars = walk(11, 200)
    const [one, two] = ['', '//@version=2\n'].map((v) => paste(`${v}study("t")\nplot(${e})`, { bars }))
    expect(one.ok ? 'drawn' : one.reason).toBe('drawn')
    expect(one.plots).toEqual(two.plots)
  })
  it('and the bar by bar engine reads it as version 1 too', () => {
    const src = (v) => `${v}
study("t")
plot(pivothigh(high, 2, 2))
plot(valuewhen(close > open, high, 1))`
    const [one, two] = ['// a script', '//@version=2'].map((v) => buildRuntimeIr(src(v), { bars: walk(11, 200) }))
    expect(two.ok).toBe(true)
    expect(one.refusal || null).toBe(null)
    for (const part of ['statements', 'columns', 'outputs', 'windows']) expect(one.ir[part], part).toEqual(two.ir[part])
    expect(two.ir.columns.length).toBeGreaterThan(0)
  })
  it('⛔ a formula with no `study(` keeps the table’s own words', () => {
    expect(JSON.stringify(translatePine('plot(pivothigh(high, 2, 2))', {}).outputs?.[0]?.formula ?? null))
      .not.toBe(JSON.stringify(translatePine('study("t")\nplot(pivothigh(high, 2, 2))', {}).outputs?.[0]?.formula ?? null))
  })
})
