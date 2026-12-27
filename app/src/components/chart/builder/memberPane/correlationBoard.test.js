// app/src/components/chart/builder/memberPane/correlationBoard.test.js
//
// ⭐⭐ ENGINE 130 (C) — AN ORDINARY SCRIPT THAT COMPARES FOUR SYMBOLS AND SHOWS A TABLE, pasted whole.
// Every number in the table and on the line is worked out here from the four symbols' own bars (Pearson over the last 60
// changes), never by the engine.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { runHalfOf } from '../../engine/runtime/runtimeObjects.js'
import { paste, walk, openDoor, closeDoor } from '../../engine/runtime/__tests__/memberDoorRun.js'

beforeAll(openDoor)
afterAll(closeDoor)

const SOURCE = fs.readFileSync(path.resolve(process.cwd(), 'src/components/chart/builder/memberPane/__fixtures__/correlation-board.pine'), 'utf8')
const N = 220
const CHART = walk(1, N)
// four walks sharing one market, so the six correlations differ in size and in sign
const market = walk(2, N)
const mix = (seed, w) => walk(seed, N).map((b, i) => {
  const c = Math.round((b.c * (1 - Math.abs(w)) + (w > 0 ? market[i].c : 400 - market[i].c) * Math.abs(w)) * 100) / 100
  return { ...b, o: c, c, h: c * 1.01, l: c * 0.99 }
})
const SUPPLY = { SPY: mix(31, 0.8), QQQ: mix(32, 0.6), IWM: mix(33, -0.7), DIA: mix(34, 0.1) }
const NAMES = ['SPY', 'QQQ', 'IWM', 'DIA']

const change = (rows) => rows.map((b, i) => (i ? b.c / rows[i - 1].c - 1 : NaN))
const pearson = (x, y) => {
  const mx = x.reduce((s, v) => s + v, 0) / x.length
  const my = y.reduce((s, v) => s + v, 0) / y.length
  let xy = 0, xx = 0, yy = 0
  x.forEach((v, i) => { xy += (v - mx) * (y[i] - my); xx += (v - mx) ** 2; yy += (y[i] - my) ** 2 })
  return xy / Math.sqrt(xx * yy)
}
const R = Object.fromEntries(NAMES.map((k) => [k, change(SUPPLY[k])]))
const at = (a, b, i) => pearson(R[a].slice(i - 59, i + 1), R[b].slice(i - 59, i + 1))
const PAIRS = [[0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3]]
const board = (i) => PAIRS.map(([a, b]) => at(NAMES[a], NAMES[b], i))

const cellsOf = (r) => {
  const t = r.objects.live.find((o) => o.family === 'table')
  const cell = (c, row) => t.cells.find((x) => x.col === c && x.row === row)?.props || {}
  return { cell, text: (c, row) => cell(c, row).text }
}

describe('⭐ the whole script', () => {
  const r = () => paste(SOURCE, { bars: CHART, supply: SUPPLY })
  it('asks the chart for the four symbols and draws the average of the six correlations', () => {
    const run = r()
    expect(run.ok, run.reason).toBe(true)
    expect(run.asked).toEqual(['DIA', 'IWM', 'QQQ', 'SPY'])
    for (let i = 60; i < N; i += 1) {
      const six = board(i)
      expect(run.plots[0][i], `bar ${i}`).toBeCloseTo(six.reduce((s, v) => s + v, 0) / 6, 6)
    }
  })
  it('and the table: names, every correlation both ways round, the strongest pair, the merged row', () => {
    const run = r()
    const { cell, text } = cellsOf(run)
    const six = board(N - 1)
    NAMES.forEach((name, i) => { expect(text(i + 1, 0)).toBe(name); expect(text(0, i + 1)).toBe(name); expect(text(i + 1, i + 1)).toBe('1.00') })
    PAIRS.forEach(([a, b], k) => {
      expect(text(a + 1, b + 1)).toBe(six[k].toFixed(2))
      expect(text(b + 1, a + 1)).toBe(six[k].toFixed(2))
    })
    expect(Math.min(...six)).toBeLessThan(-0.2) // not six copies of one number
    const best = six.indexOf(Math.max(...six))
    expect(text(0, 5)).toBe(`Strongest: ${PAIRS[best].map((x) => x + 1).join('-')} ${six[best].toFixed(2)}`)
    expect(cell(0, 5)).toMatchObject({ colspan: 5, rowspan: 1 })
    expect(cell(1, 1).bgcolor).toBe('#4CAF50') // 1 is the top of the gradient, color.green
    expect(cell(1, 3).bgcolor).not.toBe(cell(1, 1).bgcolor)
  })
  // A script whose LINES are formulas keeps them there, and the bar-by-bar run draws the table beside them.
  const HALF = SOURCE.replace('plot(upper.avg(), "Average correlation")', 'plot(close)')
  // ⭐ (2026-12-27) with its symbols as SETTINGS the whole script is the run's, so a member can change them, and its merged table is drawn too
  it('with a plain close line and its symbols in the settings, the run draws all of it, merged row and all', () => {
    const run = paste(HALF, { bars: CHART, supply: SUPPLY })
    expect(run.ok, run.reason).toBe(true)
    expect(run.def.compute.kind).toBe('runtime')
    expect(run.asked).toEqual(['DIA', 'IWM', 'QQQ', 'SPY'])
    expect(run.plots[0]).toEqual(CHART.map((b) => b.c))
    expect(cellsOf(run).text(2, 1)).toBe(at('SPY', 'QQQ', N - 1).toFixed(2))
    expect(cellsOf(run).cell(0, 5)).toMatchObject({ colspan: 5, rowspan: 1 })
  })
  const WRITTEN = HALF.replace(/input\.symbol\(("[^"]+")[^)\n]*\)/g, '$1')
  it('with its symbols written in the script, the table is drawn by the run half, and the document names the symbols it reads', () => {
    expect(WRITTEN).not.toMatch(/input\.symbol/)
    const run = paste(WRITTEN.replace(/ *table\.merge_cells.*\n?/, ''), { bars: CHART, supply: SUPPLY })
    expect(run.ok, run.reason).toBe(true)
    expect(run.def.compute.kind).toBe('ast')
    expect(run.asked).toEqual(['DIA', 'IWM', 'QQQ', 'SPY'])
    expect(run.plots[0]).toEqual(CHART.map((b) => b.c))
    expect(runHalfOf(run.cols).state).toBe('served')
    expect(cellsOf(run).text(2, 1)).toBe(at('SPY', 'QQQ', N - 1).toFixed(2))
  })
  it('⛔ and with merged cells it is not: `runHalfObjectRail.js` compares such a table whole (unchanged by engine 130)', () => {
    const run = paste(WRITTEN, { bars: CHART, supply: SUPPLY })
    expect(run.ok).toBe(true)
    expect(runHalfOf(run.cols)).toMatchObject({ state: 'refused', code: 'run-half:object-rail' })
  })
  it('⛔ a symbol the chart could not fetch draws no number', () => {
    const { DIA: _gone, ...three } = SUPPLY
    const run = paste(SOURCE, { bars: CHART, supply: three })
    expect((run.plots[0] || []).some(Number.isFinite)).toBe(false)
    expect(Object.keys(run.errors).length).toBeGreaterThan(0)
  })
})

describe('`syminfo.ticker(symbol)`: the symbol without its exchange', () => {
  // the loop keeps the script in the bar-by-bar lane, where the function is served
  const label = (name) => paste(['//@version=5', 'indicator("s")', `name = ${name}`, 'float k = 0', 'for i = 0 to 1', '    k += i', 'plot(k)',
    'var label l = na', 'if barstate.islast', '    l := label.new(bar_index, close, name)'].join('\n'), { bars: CHART })
  it('with and without a prefix', () => {
    const said = (name) => { const r = label(name); expect(r.ok, r.reason).toBe(true); return r.objects.live[0].props.text }
    expect(said('syminfo.ticker("NASDAQ:AAPL")')).toBe('AAPL')
    // ⭐ ENGINE 152 (hist-check-462): a text with no exchange answers `na`, drawn as no words; letters keep their case
    expect(said('syminfo.ticker("SPY")')).toBe('')
    expect(said('syminfo.ticker(input.symbol("SPY", "S"))')).toBe('SPY')
    expect(said('syminfo.ticker("nyse:ko") + " " + syminfo.prefix("nyse:ko")')).toBe('ko nyse')
  })
  it('⛔ of a symbol that changes from bar to bar: the label is not drawn, and the note says which built-in', () => {
    const r = label('syminfo.ticker(close > open ? "NYSE:A" : "NYSE:B")')
    expect(r.objects).toBe(null)
    expect(r.built.notes.find((n) => n.name === 'Drawings').note).toContain('`syminfo.ticker`')
  })
})
