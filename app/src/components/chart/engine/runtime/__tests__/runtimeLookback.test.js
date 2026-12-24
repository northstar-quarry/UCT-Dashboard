// app/src/components/chart/engine/runtime/__tests__/runtimeLookback.test.js
//
// ⭐⭐ HOW FAR BACK ONE COLUMN OF A SCRIPT'S RUN MAY LOOK (2026-12-23, `budget.js::RUNTIME_COLUMN_BUDGET`): 5,000 bars where a
// column only looks back, 960 where it keeps a running value or costs its window squared. Held to two captures, to the
// answers the old median gave, to the refusals on either side, and to what each function costs.
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { loadCapture, gradeCapture } from '../../__tests__/vendorHarness/harness.js'
import { RUNTIME_COLUMN_BUDGET, checkBudget } from '../../ast/budget.js'
import { interpret, __rollingForTests as R } from '../../ast/interpret.js'
import { paste, walk, openDoor, closeDoor } from './memberDoorRun.js'

beforeAll(openDoor)
afterAll(closeDoor)
const DIR = path.resolve(process.cwd(), '..', 'tests/fixtures/vendor/harness')
const capture = (id) => loadCapture(path.join(DIR, `${id}.json`)).capture
const src = (body, v = 5) => `//@version=${v}\nindicator("t")\n${body}`

describe('against TradingView', () => {
  it.each(['2026-11-14', '2026-11-17'])('a script that looks back 1,292 bars, every item on every bar (RDDT, %s)', (day) => {
    const { verdict } = gradeCapture(capture(`nubia-auto-midas-anchored-vwap-xdecow-rddt-1d-${day}`), { objectColour: true, paints: true })
    expect(verdict.verdict, verdict.reason).toBe('MATCH')
  }, 60000)

  it('the median of 1,000 volumes marks the bars TradingView marked, over 8,507 bars of SPY', () => {
    const cap = JSON.parse(fs.readFileSync(path.join(DIR, 'volume-spikes-growing-volume-signals-with-alerts-scanner-spy-1d-2026-11-14.json'), 'utf8'))
    const bars = cap.bars.rows.map(([t, o, h, l, c, v]) => ({ t: new Date(t * 1000).toISOString().slice(0, 10), o, h, l, c, v }))
    const p = paste(src('m = ta.median(volume, 1000)\n[up, dn, adx] = ta.dmi(1, 1)\nplot(volume > m * 3 and up > dn ? 1 : 0)\nplot(volume > m * 3 and dn > up ? 1 : 0)'), { bars })
    expect(p.ok, p.reason).toBe(true)
    const read = new Map(cap.plotValues.rows.map((r) => [r[0], r]))
    for (const k of [0, 1]) {
      const at = cap.plotValues.fields.indexOf(`plot_${k}`)
      const marks = cap.bars.rows.map((b, i) => (read.has(b[0]) ? [i, read.get(b[0])[at] ? 1 : 0] : null)).filter(Boolean)
      expect(marks.filter(([, m]) => m).length).toBeGreaterThan(20)
      expect(marks.filter(([i, m]) => p.plots[k][i] !== m)).toEqual([])
    }
  }, 60000)
})

describe('the median', () => {
  /** as it was written first: each value ranked against every other */
  const ranked = (s) => {
    const at = (k) => s.find((v) => { const less = s.filter((x) => x < v).length; return less <= k && k < less + s.filter((x) => x === v).length })
    return s.length % 2 ? at((s.length - 1) / 2) : (at(s.length / 2 - 1) + at(s.length / 2)) / 2
  }
  it('is the value the ranking gave, ties and both zeros included', () => {
    let seed = 5
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
    const xs = Float64Array.from({ length: 400 }, () => { const x = Math.floor(rnd() * 7) - 3; return x === 0 && rnd() < 0.5 ? -0 : x })
    for (const n of [1, 2, 3, 8, 21, 60]) {
      const got = R.rolling(xs, n, R.windowMedian, R.NA.SKIP)
      for (let i = n - 1; i < xs.length; i += 1) {
        const want = ranked(Array.from(xs.slice(i - n + 1, i + 1)))
        if (!Object.is(got[i], want) || !Object.is(R.windowMedian(xs, i - n + 1, i), want)) throw new Error(`n ${n} bar ${i}: ${got[i]}, not ${want}`)
      }
    }
  })
})

describe('what stays refused', () => {
  const bars = walk(3, 60)
  const no = (body) => { const p = paste(src(body), { bars }); return p.ok ? Object.values(p.errors).map((e) => `${e.guard} ${e.message}`).join() : `${p.guard} ${p.reason} ${JSON.stringify(p.declined)}` }
  // a value the script changes keeps the script on the run
  const RUN = 'var n = 0\nif close > open\n    n += 1\nplot(n)\n'
  it('a column that costs its window squared keeps 960 bars; the median next to it does not', () => {
    expect(no(`${RUN}plot(ta.rci(close, 961))`)).toContain('960')
    expect(no(`${RUN}plot(ta.median(close, 961))`)).toBe('')
  })
  it('no column looks back past 5,000 bars', () => {
    expect(no(`${RUN}plot(ta.median(close, 5000))`)).toBe('')
    expect(no(`${RUN}plot(ta.median(close, 5001))`)).toContain('5000')
  })
  it('a stored budget cannot ask for it', () => {
    const tree = { type: 'call', name: 'median', args: [{ type: 'series', name: 'close' }, { type: 'num', value: 1000 }] }
    expect(checkBudget(tree, RUNTIME_COLUMN_BUDGET).ok).toBe(true)
    expect(checkBudget(tree, { ...RUNTIME_COLUMN_BUDGET }).guard).toBe('budget:lookback')
  })
})

describe('what a look-back costs over 5,000 bars', () => {
  const bars = walk(11, 5000)
  // measured under 60 ms each on the build machine; the line leaves room for a busy test runner. The old median took seconds
  it.each(['median', 'highestbars', 'lowestbars', 'highest', 'lowest', 'sma', 'stdev', 'dev', 'percentrank'])('%s', (fn) => {
    for (const n of [1000, 2000, 2500]) {
      const tree = { type: 'call', name: fn, args: [{ type: 'series', name: 'close' }, { type: 'num', value: n }] }
      let best = Infinity
      for (let k = 0; k < 3; k += 1) {
        const t = performance.now()
        interpret(tree, bars, {}, RUNTIME_COLUMN_BUDGET)
        best = Math.min(best, performance.now() - t)
      }
      expect(best, `${fn} ${n}`).toBeLessThan(300)
    }
  }, 60000)
})
