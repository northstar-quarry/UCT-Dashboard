// app/src/components/chart/builder/editor/jsApi.test.js
//
// What the Code tab offers after `bar.` is held equal to what the runtime attaches to `bar`, both ways: a program run in
// the real sandbox lists `bar`'s own members, and the list here must be exactly that. (The helper rows are the engine's
// own table, held to the runtime by `engine/jsLaneLibrary.test.js`.)
import { beforeAll, describe, expect, it } from 'vitest'
import { loadSandbox, runScript } from '../../engine/jsLane/jsSandbox.js'
import TABLE from '../../engine/jsLane/helperTable.json'
import { BAR_BASE_NAMES, barMembers, taHelpers, tradeCalls } from './jsApi'

let Q
beforeAll(async () => { Q = await loadSandbox() })

const BARS = Array.from({ length: 6 }, (_, i) => ({ time: `2025-01-0${i + 2}`, open: 10, high: 11, low: 9, close: 10 + i, volume: 100 }))
const LISTING = (expr) => `indicator({ outputs: { x: { type: 'value' } }, compute(bar) {
  if (bar.isLast) bar.table('names', 'top_right', (${expr}).map((k) => [k]))
  return { x: 1 } } })`
const listed = (expr) => runScript(Q, LISTING(expr), { bars: BARS, inputs: {} }).drawings[0].cells.map((c) => c.props.text)

describe('the base members of bar', () => {
  it('are exactly the members the runtime gives every bar, no more and no fewer', () => {
    const own = listed('Object.getOwnPropertyNames(bar).filter((k) => Object.prototype.propertyIsEnumerable.call(bar, k))')
    expect(own.length).toBeGreaterThan(20)
    expect([...BAR_BASE_NAMES].sort()).toEqual([...own].sort())
  })
  it('⛔ CONTROL: a member the runtime did not have would be seen (the listing is the runtime’s, not this file’s)', () => {
    const own = listed('Object.getOwnPropertyNames(bar).filter((k) => Object.prototype.propertyIsEnumerable.call(bar, k) && k !== "past")')
    expect(own).not.toContain('past')
    expect(BAR_BASE_NAMES).toContain('past')
  })
  it('a function is offered with its arguments and a value without', () => {
    const rows = Object.fromEntries(barMembers().map((r) => [r.name, r]))
    expect(rows.past.call).toBe('past(source, k = 1)')
    expect(rows.close.call).toBe('')
    const kinds = listed('Object.getOwnPropertyNames(bar).filter((k) => Object.prototype.propertyIsEnumerable.call(bar, k)).map((k) => k + ":" + typeof bar[k])')
    for (const k of kinds) {
      const [name, type] = k.split(':')
      expect(!!rows[name].call, name).toBe(type === 'function')
    }
  })
})

describe('the rows of the engine’s table', () => {
  it('every helper is a row, by its own name, and every library part of bar is offered once', () => {
    expect(taHelpers().map((r) => r.name)).toEqual(TABLE.ta.map((row) => row[0].split('(')[0]))
    const names = barMembers().map((r) => r.name)
    for (const row of TABLE.bar) expect(names, row[0]).toContain(row[0].split('(')[0])
    expect(new Set(names).size).toBe(names.length)
  })
  it('a helper carries its arguments, what it returns and its note', () => {
    const sma = taHelpers().find((r) => r.name === 'sma')
    expect(sma).toEqual({ name: 'sma', call: 'sma(src, len)', returns: 'number', note: TABLE.ta.find((row) => row[0].startsWith('sma('))[2] })
  })
  it('bar.trade: the calls the table’s trade row lists, and the runtime has each', () => {
    const calls = tradeCalls().map((r) => r.name)
    expect(calls).toContain('enter')
    expect(calls).toContain('exit')
    const have = listed('Object.getOwnPropertyNames(bar.trade).filter((k) => typeof bar.trade[k] === "function")')
    for (const c of calls) expect(have, c).toContain(c)
  })
})
