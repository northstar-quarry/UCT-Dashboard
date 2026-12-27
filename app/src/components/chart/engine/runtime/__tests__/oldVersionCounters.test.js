// app/src/components/chart/engine/runtime/__tests__/oldVersionCounters.test.js
//
// ─── ⭐⭐ ENGINE 159: A COUNT KEPT IN ITS OWN DECLARATION, IN v1 AND v2 ────────────────────────────────────────────────────────────────────
//
// `bb = nz(bb[1]) + 1` was drawn empty on every bar, and said nothing: the page's lane withholds what turns on a v1/v2 name's past before the
// first bar, and a count turns on it for ever. That past is read on TradingView (capture W34-I4-S1, 2026-12-10: `na`), and the run lane counts
// from it. With a new value further down (`bb := up ? 1 : bb`) the page's lane built a formula the chart threw on. Each is held here to the
// same count as v4 has to write it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeDoor, openDoor, paste, walk } from './memberDoorRun.js'

vi.setConfig({ testTimeout: 60000 })
beforeEach(openDoor)
afterEach(closeDoor)

const BARS = walk(7, 300)
const values = (source, opts = {}) => {
  const r = paste(source, { bars: BARS, ...opts })
  expect(r.ok, r.reason).toBe(true)
  return r
}
const old = { 'version 1': 'study("a")\n', 'version 2': '//@version=2\nstudy("a")\n' }
const v4 = '//@version=4\nstudy("a")\nbb = 0.0\n'

describe.each(Object.entries(old))('%s', (_, head) => {
  it.each([
    ['a count', 'bb = nz(bb[1]) + 1', 'bb := nz(bb[1]) + 1'],
    ['a count by two, the other way round', 'bb = 2 + nz(bb[1], 0)', 'bb := 2 + nz(bb[1], 0)'],
    ['a count started over further down', 'bb = nz(bb[1]) + 1\nbb := close > open ? 1 : bb', 'bb := nz(bb[1]) + 1\nbb := close > open ? 1 : bb'],
    ['a count started over by a new week', 'bb = nz(bb[1]) + 1\nbb := change(time("W")) != 0 ? 1 : bb', 'bb := nz(bb[1]) + 1\nbb := change(time("W")) != 0 ? 1 : bb'],
    ['a count a plot reads through a test', 'bb = nz(bb[1]) + 1\ncc = close > open ? -1 : bb', 'bb := nz(bb[1]) + 1\ncc = close > open ? -1 : bb'],
  ])('%s', (name, body, same) => {
    const out = name.includes('through') ? 'cc' : 'bb'
    const got = values(`${head}${body}\nplot(${out})\n`)
    const want = values(`${v4}${same}\nplot(${out})\n`)
    expect(got.errors).toEqual({})
    expect(Array.from(want.plots[0]).every(Number.isFinite)).toBe(true)
    expect(Array.from(got.plots[0])).toEqual(Array.from(want.plots[0]))
  })

  it('⛔ and where the chart\'s first bar is not known, it says so and draws nothing', () => {
    const r = values(`${head}bb = nz(bb[1]) + 1\nplot(bb)\n`, { listing: false })
    expect(JSON.stringify(r.errors)).toContain('runtime:history-start')
  })
})
