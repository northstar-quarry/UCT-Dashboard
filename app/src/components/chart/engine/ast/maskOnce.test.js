// app/src/components/chart/engine/ast/maskOnce.test.js
//
// ONE ANSWER PER NODE PER PASS (`interpret.js::oncePerPass`). A drawn value is asked its masks twice: `interpret` as it evaluates
// it, then the object lane for the named reasons. The second ask must cost nothing and still say everything; and an answer
// must never be served to a question it was not worked out for.
//
// ⭐ HOW "NOT WORKED OUT AGAIN" IS SEEN: the second ask is given a node budget nothing can be evaluated under. It answers from
// the store, or it throws. The controls below throw, so the budget is a real wall.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { varOriginMask, windowHoleMask } from './interpret.js'

const PARITY = JSON.parse(readFileSync('../tests/fixtures/ast/bar_index_shift_parity.json', 'utf8'))
const BARS = PARITY.bars
const treeOf = (key) => PARITY.cases.find((c) => c.name === `${key} · var origin · off the listing`).ast
const NOTHING = { maxNodes: 1 }
const s = (name) => ({ type: 'series', name })
const HOLED = { type: 'call', name: 'highest', args: [{ type: 'op', name: '?:', args: [{ type: 'op', name: '>', args: [s('close'), s('open')] },
  s('high'), { type: 'op', name: '/', args: [{ type: 'num', value: 0 }, { type: 'num', value: 0 }] }] }, { type: 'num', value: 5 }] }

const CASES = [
  ['a `var` that is a latch', varOriginMask, treeOf('a latch read only in its test'), 'var-origin:bars'],
  ['a window over a source with holes', windowHoleMask, HOLED, 'window-extreme:left-edge'],
]

describe.each(CASES)('%s', (_name, maskOf, tree, code) => {
  const pass = (more = {}) => ({ tf: 'D', barIndexAbsolute: true, varOriginAbsolute: true, varOriginOnly: true, switchedKept: new Map(), ...more })
  const ask = (opts, budget, bars = BARS, scalars = undefined) => {
    const why = new Map()
    const perBar = new Map()
    const mask = maskOf(tree, bars, {}, budget, scalars, { ...opts, chartClockSink: why, withheldBarsSink: perBar })
    return { mask: mask && Array.from(mask), why: [...why], perBar: [...perBar].map(([k, v]) => [k, Array.from(v)]), raw: mask }
  }
  const said = ({ mask, why, perBar }) => ({ mask, why, perBar })

  it('⭐ asked twice in one pass: worked out once, and the second ask is told the same bars and the same reason', () => {
    const opts = pass()
    const first = ask(opts)
    expect(first.mask.some((v) => v === 1) && first.mask.some((v) => v === 0)).toBe(true)
    expect(first.why.map(([k]) => k)).toEqual([code])
    expect(first.perBar.map(([k]) => k)).toEqual([code])
    expect(said(ask(opts, NOTHING))).toEqual(said(first))
  })

  it('CONTROL — a new pass works it out again, so it meets the budget', () => {
    ask(pass())
    expect(() => ask(pass(), NOTHING)).toThrow(/node/)
  })

  it('⛔ what one caller does to its mask never reaches the next', () => {
    const opts = pass()
    const first = ask(opts)
    first.raw.fill(1)
    expect(ask(opts).mask).toEqual(first.mask)
  })

  it('⛔ other bars, another timeframe, another rule, a probe and an overridden run are other questions', () => {
    const opts = pass()
    ask(opts)
    expect(() => ask(opts, NOTHING, BARS.slice())).toThrow(/node/)
    for (const more of [{ tf: 'W' }, { newestBarIsForming: true }, { newestBarUnconfirmed: true }, { varOriginOnly: undefined }, { barIndexAbsolute: undefined }, { barIndexUse: 'position' },
      { prefixProbe: 1e6 }, { siteOverride: new Map() }, { lostOnly: tree }]) {
      expect(() => ask({ ...opts, ...more }, NOTHING), JSON.stringify(more)).toThrow(/node/)
    }
    expect(() => ask(opts, NOTHING, BARS, { x: 1 })).toThrow(/node/)
  })

  it('⛔ a refusal is not kept: the next ask with room is answered', () => {
    const opts = pass()
    expect(() => ask(opts, NOTHING)).toThrow(/node/)
    expect(said(ask(opts))).toEqual(said(ask(pass())))
  })
})
