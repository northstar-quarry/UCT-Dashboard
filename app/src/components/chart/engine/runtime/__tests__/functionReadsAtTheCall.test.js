// app/src/components/chart/engine/runtime/__tests__/functionReadsAtTheCall.test.js
//
// ─── A FUNCTION READS A VARIABLE OF THE SCRIPT AS IT STANDS WHERE THE FUNCTION IS CALLED ─────────
//
// `len = 10` / `f(s) => ta.sma(s, len)` / `len := 5` / `plot(f(close))` averages FIVE bars on TradingView (`hist-check-666` to `-668`,
// NYSE:RDDT 1D, v6, v5 and v4, every one of the 694 days). The fast lane folded a function once, where it is declared, and averaged ten.
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeDoor, openDoor, paste, walk } from './memberDoorRun.js'
import { memberPaneDefinition } from '../../../builder/memberPane/memberPaneDefinition.js'
import { objectReaderFor } from '../../objectColumns.js'
import { translatePine } from '../../ast/pine.js'
import { evaluateObjects } from '../../objectRuntime.js'
import { toRenderState } from '../../objectRenderState.js'

vi.setConfig({ testTimeout: 60000 })
beforeEach(openDoor)
afterEach(closeDoor)

const load = (n) => JSON.parse(fs.readFileSync(path.join(process.cwd(), '..', `tests/fixtures/vendor/harness/hist-check-${n}-rddt-1d-2026-12-25.json`), 'utf8'))
const barsOf = (cap) => cap.bars.rows.map((r) => ({ t: new Date(r[0] * (r[0] < 1e11 ? 1000 : 1)).toISOString().slice(0, 10), o: r[1], h: r[2], l: r[3], c: r[4], v: r[5] }))
const close = (a, b) => (a === null || Number.isNaN(a) || a === undefined ? b === null : b !== null && Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b)))

describe('TradingView\'s own answers, every plot on every day', () => {
  it.each([[666, 11], [667, 8], [668, 5]])('hist-check-%i', (n, plots) => {
    const cap = load(n)
    const r = paste(cap.source.text, { bars: barsOf(cap), symbol: 'RDDT' })
    expect(r.ok, r.reason).toBe(true)
    const theirs = Array.from({ length: plots }, (_, k) => cap.plotValues.rows.map((row) => row[k + 1]))
    const wrong = theirs.map((col, k) => [k + 1, col.filter((v, i) => !close(r.plots[k][i], v)).length]).filter(([, bad]) => bad)
    expect(wrong, 'plots that differ, and on how many days').toEqual([])
    expect(theirs[0].length).toBe(694)
  })
})

const bars = walk(5, 80)
const last = (body) => {
  const r = paste(`//@version=6\nindicator("t", overlay = true)\n${body}`, { bars })
  expect(r.ok, r.reason).toBe(true)
  return { value: r.plots[0].slice(-1)[0], texts: ((r.objects && r.objects.live) || []).map((o) => o.props.text) }
}

it.each([
  ['written on every bar', 'len := 5\n'],
  ['written by an `if` that holds', 'if bar_index >= 0\n    len := 5\n'],
  ['written by a test the chart settles', 'if timeframe.isdaily\n    len := 5\n'],
  ['written by an `else`', 'if timeframe.isweekly\n    len := 7\nelse\n    len := 5\n'],
  ['written by a `switch`', 'len := switch\n    timeframe.isdaily => 5\n    => 7\n'],
])('%s', (_, write) => {
  const at = (n) => last(`plot(ta.sma(close, ${n}))`).value
  expect(last(`len = 10\nf(s) => ta.sma(s, len)\n${write}plot(f(close))`).value).toBe(at(5))
  expect(at(5)).not.toBe(at(10))
})

it('a call above the write keeps the older value, one below has the newer', () => {
  expect(last('len = 10\nf() => len\na = f()\nlen := 5\nplot(f() * 100 + a)').value).toBe(510)
})
it('a function that calls another, and one that writes the variable from its own answer', () => {
  expect(last('c = 1.0\nf() => c\ng() => f() * 10\nc := 2.0\nplot(g())').value).toBe(20)
  expect(last('p = 1.0\nf(x) => x + p\np := f(p)\np := f(p)\nplot(f(0))').value).toBe(4)
})
it('a write and a call in one block', () => {
  expect(last('len = 10\nf() => len\nx = 0\nif close > 0\n    len := 5\n    x := f()\nplot(x)').value).toBe(5)
  expect(last('len = 10\nf() => len\nx = 0\nif close > 0\n    if open > 0\n        len := 5\n    x := f()\nplot(x)').value).toBe(5)
})
it('⛔ a parameter or a name of a function\'s own is another variable', () => {
  expect(last('len = 10\nf() => len\ng(len) => f() + len\nplot(g(3))').value).toBe(13)
  expect(last('len = 10\nf() => len\ng() =>\n    len = 3\n    len := 4\n    f() + len\nplot(g())').value).toBe(14)
})
it('a formula reads it so by itself, with no run behind it (a screen, an alert)', () => {
  const formula = (body) => {
    const r = translatePine(`//@version=6\nindicator("t")\n${body}`)
    expect(r.ok, r.refusal && r.refusal.message).toBe(true)
    return JSON.stringify((r.outputs || [r]).map((o) => o.ast || o.formula || null))
  }
  const five = formula('plot(ta.sma(close, 5))')
  expect(five).toContain('5')
  expect(formula('len = 10\nf(s) => ta.sma(s, len)\nlen := 5\nplot(f(close))')).toBe(five)
  expect(formula('len = 10\nf(s) => ta.sma(s, len)\nplot(f(close))')).toBe(formula('plot(ta.sma(close, 10))'))
  // (written twice, and called between the two)
  expect(formula('len = 10\nf(s) => ta.sma(s, len)\nlen := 5\nx = f(close)\nlen := 7\nplot(x)')).toBe(five)
  expect(formula('len = 5\nf(s) => ta.sma(s, len)\ng(s) =>\n    len = 3\n    len := 4\n    f(s)\nplot(g(close))')).toBe(five)
})

describe('what a function draws, by the page and by the run', () => {
  const page = (body) => {
    const d = memberPaneDefinition({ source: `//@version=6\nindicator("t", overlay = true)\n${body}\nplot(close)`, id: 'u_at_call', name: 't' })
    expect(d.ok, d.reason).toBe(true)
    if (!d.definition.objects) return null
    const reader = objectReaderFor(d.definition, bars, { tf: 'D', symbol: { ticker: 'AAA', exchange: 'NASDAQ' }, newestBarIsForming: false, historyFromListing: true })
    const r = evaluateObjects(reader.program, { barCount: bars.length, readNode: reader.readNode, readTime: reader.readTime, readUnknown: reader.readUnknown })
    return toRenderState(r.live, { bars, tf: 'D' }).labels.map((l) => l.text).sort()
  }
  const run = (body) => last(`plot(close)\na = array.new_float(0)\nfor i = 0 to bar_index % 3\n    array.push(a, i)\n${body}\nplot(array.size(a))`).texts.sort()
  it.each([
    ['a call on each side of the write', 'len = 10\nf(y) => label.new(bar_index, y, str.tostring(len))\nif barstate.islast\n    f(high)\nlen := 5\nif barstate.islast\n    f(low)', ['10', '5']],
    ['a text the function reads', 's = "old"\nf() => label.new(bar_index, high, s)\ns := "new"\nif barstate.islast\n    f()', ['new']],
    ['a text it returns', 's = "old"\nf() => s + "!"\nif timeframe.isdaily\n    s := "new"\nif barstate.islast\n    label.new(bar_index, high, f())', ['new!']],
    ['a write in the block that calls it', 'len = 10\nf() => label.new(bar_index, high, str.tostring(len))\nif barstate.islast\n    len := 5\n    f()', ['5']],
  ])('%s', (_, body, want) => {
    const drawn = page(body)
    if (drawn !== null) expect(drawn, 'the page').toEqual(want)
    expect(run(body), 'the run').toEqual(want)
  })
})

describe('bars a function asks for', () => {
  const week = (v) => `request.security(syminfo.tickerid, "W", ${v})`
  const LOOP = '\na = array.new_float(0)\nfor i = 0 to bar_index % 3\n    array.push(a, i)\nplot(array.size(a))'
  const col = (body) => { const r = paste(`//@version=6\nindicator("t")\n${body}`, { bars }); expect(r.ok, r.reason).toBe(true); return r.plots[0] }
  it.each([['by the page', ''], ['by the run', LOOP]])('%s: the variable as it stands at the call, and one copy a call', (_, more) => {
    expect(col(`q = open\nf() => ${week('q')}\nq := high\nplot(f())${more}`)).toEqual(col(`plot(${week('high')})${more}`))
    expect(col(`q = open\nf() => ${week('q')}\nb = f()\nq := high\nplot(f() - b)${more}`)).toEqual(col(`plot(${week('high')} - ${week('open')})${more}`))
    expect(col(`q = open\nf() => ${week('q')}\nif close > open\n    q := high\nplot(f())${more}`)).toEqual(col(`plot(${week('close > open ? high : open')})${more}`))
  })
})
