// app/src/components/chart/engine/runtime/__tests__/requestedNames.test.js
//
// ENGINE 154: on the requested bars a name that keeps history is worked out on its own line, whichever block or arm reads it; a yes/no read
// from another timeframe is never missing; and `ta.vwap` weighs any source. Read on TradingView on 2026-12-24 (NYSE:RDDT): `hist-check-601`
// (1D), `-603` (1D) and `-604` (60 minutes). TradingView's own "Volatility Stop MTF" (`volatility-stop-mtf-{rddt,spy}-1d-2026-11-15`, a
// library script: graded where the library store is at hand) is what showed the first two, and 5 December 2018.
import path from 'node:path'
import process from 'node:process'
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { loadCapture, gradeCapture } from '../../__tests__/vendorHarness/harness.js'
import { toProductBars } from '../../__tests__/vendorHarness/ourSide.js'
import { interpret, VWAP_BEFORE_FIRST_ANCHOR } from '../../ast/interpret.js'
import { longPeriodBucket } from '../../requestPeriods.js'
import { tradingViewCloseMinute } from '../../../../../lib/marketClock/tradingViewSession.js'
import { paste, openDoor, closeDoor } from './memberDoorRun.js'

beforeAll(openDoor)
afterAll(closeDoor)
const DIR = path.resolve(process.cwd(), '..', 'tests/fixtures/vendor/harness')
const capture = (id) => loadCapture(path.join(DIR, `hist-check-${id}-2026-12-24.json`)).capture
const DAILY = toProductBars(capture('601-rddt-1d'))
const blank = (x) => x === null || x === undefined || Number.isNaN(x)
const near = (a, b) => (blank(b) ? blank(a) : Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b)))
const go = (body, version = 6, bars = DAILY, tf = 'D') => {
  const p = paste(`//@version=${version}\nindicator("t")\n${body}\n`, { bars, tf })
  if (!p.ok) throw new Error(`${p.guard} ${p.reason} ${JSON.stringify(p.declined)}`)
  if (Object.keys(p.errors).length) throw new Error(JSON.stringify(Object.values(p.errors).map((e) => e.message)))
  return p.plots
}

describe('the captures, every item on every bar', () => {
  it.each(['601-rddt-1d', '603-rddt-1d', '566-rddt-1d'])('hist-check-%s', (id) => {
    const { verdict } = gradeCapture(capture(id), { objectColour: true, paints: true })
    expect(verdict.verdict, verdict.reason).toBe('MATCH')
  }, 60000)

  it('hist-check-604: within the day, the sums start again on a call\'s first run of the day', () => {
    // (the chart does not start at the listing, so the pane holds such a script back; the numbers are read from the first whole day on)
    const cap = capture('604-rddt-60')
    const lines = cap.source.text.split('\n')
    const head = lines.slice(2).filter((l) => !l.startsWith('plot('))
    const mine = go([...head, ...lines.filter((l) => l.startsWith('plot('))].join('\n'), 6, toProductBars(cap), '60')
    expect(mine).toHaveLength(16)
    const from = [5, 5, 40, 5, 5, 5, 40, 5, 5, 5, 5, 5, 5, 5, 5, 5]   // (a 20-bar average needs its bars, then a day or a week that starts after them)
    from.forEach((at, k) => {
      const bad = cap.plotValues.rows.map((r, i) => (i < at || near(mine[k][i], r[k + 1]) ? null : [i, r[k + 1], mine[k][i]])).filter(Boolean)
      expect(bad, `A${k + 1}`).toEqual([])
    })
  }, 60000)
})

describe('an anchored sum of a value that needs bars of its own', () => {
  it('is not known before the first anchor after those bars, on a chart that starts late', () => {
    // the anchor is every tenth bar; an average of twenty needs its bars 0 to 18, so the first anchor it is whole from is bar 20
    const S = (name) => ({ type: 'series', name })
    const call = (name, ...args) => ({ type: 'call', name, args })
    const rows = DAILY.slice(300, 400).map((b, i) => ({ ...b, v: 1000 + (i % 10 === 0 ? 1 : 0) }))
    const anchor = { type: 'op', name: '>', args: [S('volume'), { type: 'num', value: 1000 }] }
    const heldBefore = (source) => {
      const held = new Map()
      interpret(call('vwapAnchor', source, anchor, S('volume')), rows, {}, undefined, undefined, { tf: 'D', historyFromListing: false, withheldBarsSink: held })
      const mask = held.get(VWAP_BEFORE_FIRST_ANCHOR)
      return mask ? Array.from(mask).filter((v) => v === 1).length : 0
    }
    expect(heldBefore(S('close'))).toBe(0)
    expect(heldBefore(call('sma', S('close'), { type: 'num', value: 20 }))).toBe(20)
    expect(heldBefore(call('sma', S('close'), { type: 'num', value: 5 }))).toBe(10)
  })
})

describe('a name that keeps history, on the requested bars', () => {
  // `r` is given `e` on every fourth week alone, and must then hold what `e` holds on that week's own line
  const EVERY = 'bar_index % 4 == 3'
  const agrees = (body, version) => {
    const [r, e, on] = go(`${body}\nplot(a)\nplot(b)\nplot(c)`, version)
    const at = on.map((v, i) => (v === 1 ? i : -1)).filter((i) => i >= 0)
    expect(at.length).toBeGreaterThan(100)
    expect(at.filter((i) => !near(r[i], e[i])).map((i) => [i, r[i], e[i]]).slice(0, 4)).toEqual([])
    expect(at.some((i) => !blank(r[i]) && r[i] !== 0)).toBe(true)
  }
  const inFunction = (lines, block, cmp = 'e') => `f() =>\n${[...lines, 'var float r = 0.0', ...block].map((l) => `    ${l}`).join('\n')}
    [r, ${cmp}, ${EVERY} ? 1 : 0]\n[a, b, c] = request.security(syminfo.tickerid, "W", f())`
  const IF = [`if ${EVERY}`, '    r := e']
  it.each([
    ['an average', ['e = ta.ema(close, 5)'], IF],
    ['through nz, beside another', ['e = nz(ta.atr(5) * 2, ta.tr(true))'], IF],
    ['through a name of its own', ['m = ta.ema(close, 5)', 'e = m * 2'], IF],
    ['an expression a bar back', ['e = (close + open)[1]'], IF],
    ['a block in a block', ['e = ta.ema(close, 5)'], ['if close > 0', `    if ${EVERY}`, '        r := e']],
    ['an else', ['e = ta.ema(close, 5)'], [`if bar_index % 4 != 3`, '    r := 0', 'else', '    r := e']],
    ['one arm of a choice', ['e = ta.ema(close, 5)'], [`r := ${EVERY} ? e : r`]],
  ])('%s', (_, lines, block) => agrees(inFunction(lines, block)))

  it('one of the script\'s own top level, read there and by a function called in a block', () => {
    agrees(`e = ta.ema(close, 5)\nvar float r = 0.0\nif ${EVERY}\n    r := e
[a, b, c] = request.security(syminfo.tickerid, "W", [r, e, ${EVERY} ? 1 : 0])`)
    agrees(`e = ta.ema(close, 5)\ng() => e * 2\nf() =>\n    var float r = 0.0\n    if ${EVERY}\n        r := g()\n    r
[a, b, c] = request.security(syminfo.tickerid, "W", [f(), e * 2, ${EVERY} ? 1 : 0])`)
  })

  it('and one handed in', () => {
    agrees(`g(x) =>\n    var float r = 0.0\n    if ${EVERY}\n        r := x\n    r
[a, b, c] = request.security(syminfo.tickerid, "W", [g(ta.ema(close, 5)), ta.ema(close, 5), ${EVERY} ? 1 : 0])`)
  })

  it('CONTROL: a call written in the block itself counts the block\'s runs', () => {
    const [r, e, on] = go(`f() =>\n    var float r = 0.0\n    if ${EVERY}\n        r := ta.ema(close, 5)\n    [r, ta.ema(close, 5), ${EVERY} ? 1 : 0]
[a, b, c] = request.security(syminfo.tickerid, "W", f())\nplot(a)\nplot(b)\nplot(c)`)
    expect(on.some((v, i) => v === 1 && !blank(r[i]) && !near(r[i], e[i]))).toBe(true)
  })
})

describe('a yes/no a function hands back', () => {
  const F = 'f() =>\n    var bool t = true\n    t := bar_index % 4 < 2\n    [close, t]\n[x, t] = f()\n'
  it('turned for the first time on bar 0 in v6 (its past before that is false); a number\'s past stays missing', () => {
    const [turn, past] = go(`${F}plot(t != t[1] ? 1 : 0)\nplot(na(x[1]) ? 1 : 0)`)
    expect(turn.slice(0, 7)).toEqual([1, 0, 1, 0, 1, 0, 1])
    expect(past.slice(0, 3)).toEqual([1, 0, 0])
  })
  it('and one read from another timeframe, unpacked or alone, in a script either lane serves', () => {
    const G = 'f() =>\n    t = close > 0\n    [close, t]\n[x, t] = request.security(syminfo.tickerid, "W", f(), lookahead = barmerge.lookahead_on)\n'
    const V = 'v = request.security(syminfo.tickerid, "W", close > open)\n'
    const SHOW = 'plot(t != t[1] ? 1 : 0)\nplot(not t[1] ? 1 : 0)\nplot(v == false ? 1 : 0)'
    // (a list is the run's alone)
    for (const own of ['', 'var a = array.from(true, false)\nz = a.get(0)\nplot(z != z[1] ? 1 : 0)\n']) {
      const cols = go(`${G}${V}${own}${SHOW}`).slice(own ? 1 : 0).map((c) => c.slice(0, 3))
      expect(cols, own ? 'the run' : 'the page').toEqual([[1, 0, 0], [1, 0, 0], [1, 1, 1]])
    }
    expect(go('var a = array.from(true, false)\nz = a.get(0)\nplot(z != z[1] ? 1 : 0)')[0].slice(0, 3)).toEqual([1, 0, 0])
  })
  it('and did not in v5, where it is missing', () => {
    expect(go(`${F}plot(t != t[1] ? 1 : 0)`, 5)[0].slice(0, 5)).toEqual([0, 0, 1, 0, 1])
  })
})

describe('three sessions at a time', () => {
  it('5 December 2018 is a session of TradingView\'s, 9 January 2025 is not', () => {
    expect([20181205, 20250109].map(tradingViewCloseMinute)).toEqual([960, null])
    const of = (d) => longPeriodBucket(d, '3D')
    expect([of('2018-12-06'), of('2018-12-07')]).toEqual([of('2018-12-05'), of('2018-12-05')])
    expect(of('2018-12-04')).not.toBe(of('2018-12-06'))
    expect(of('2018-12-10')).not.toBe(of('2018-12-07'))
  })
})
