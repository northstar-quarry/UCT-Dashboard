// ⭐⭐ (2026-12-21) A WINDOW'S SUM OF THE CHART'S OWN PRICES IS MADE ONCE, BY THE HOST (jsRun.js __uctHostTotals), not
// summed again on every bar inside the sandbox: four long averages (50 / 100 / 150 / 200 bars) were most of a Deepvue
// exposure oscillator's two seconds (community 589: 2.5 s -> 1.6 s; six 200-bar averages 2.6 s -> 0.6 s on 18,747 bars).
// THE SUMS ARE THE SAME DOUBLES: the same values (the run's own JSON of the bars) in the same order, oldest first. A running
// sum would drift in the last digit, and a flat stretch's average would stop equalling its close. The corpus of 63 Deepvue
// programs gave the same columns and drawings to the last digit, D and 5 minute (2026-12-21).
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { computeFor, columnErrors } from './nativeRegistry'
import { resetScriptColumns, warmScriptLane } from './scriptColumns'
import { runScript } from './jsLane/jsRun.js'
import { loadSandbox } from './jsLane/jsSandbox.js'
import { limitsFor } from './jsLane/scriptLimits.js'
import './jsLane/install.js'

// decimals whose sums depend on their order (0.1 + 0.2 + 0.3 is not 0.3 + 0.2 + 0.1), a flat stretch, a gap
let seed = 11
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 }
const BARS = Array.from({ length: 900 }, (_, i) => {
  const flat = i >= 300 && i < 520
  const c = flat ? 0.3 : Math.round((10 + 3 * Math.sin(i / 13) + rnd()) * 1000) / 1000 + 0.1
  const gap = i % 211 === 5
  return { t: 1767225600 + i * 300, o: gap ? null : c - 0.1, h: c + 0.7, l: c - 0.2, c: gap && i % 2 ? null : c, v: 1000 + (i % 7) * 0.1 }
})
const CTX = { tf: '5', sym: 'TEST', symbol: { ticker: 'TEST' }, newestBarIsForming: false, exchangeOf: () => null }
const def = (id, body, outs) => ({ id, name: 'js', version: 1,
  compute: { kind: 'script', fn: `script:${id}`, rev: 1, source: `indicator({ pane: 'own', outputs: { ${outs.map((k) => `${k}: {}`).join(', ')} }, compute(bar) { ${body} } })` },
  plots: outs.map((key) => ({ key, style: 'line' })), placement: { target: 'own' } })
// the sum, written in the program itself: oldest first, null where any bar of the window has no value
const WALK = `const walk = (name, len) => { if (bar.index - len + 1 < 0) return null; let s = 0;
  for (let k = len - 1; k >= 0; k--) { const v = bar.past(name, k); if (v === null || !Number.isFinite(v)) return null; s += v } return s / len }`

beforeAll(async () => { await warmScriptLane() })
beforeEach(() => resetScriptColumns())
const same = (c, a, b) => { for (let i = 0; i < BARS.length; i++) { const x = c[a][i]; const y = c[b][i]; if (!(Number.isNaN(x) && Number.isNaN(y)) && !Object.is(x, y)) return `bar ${i}: ${x} vs ${y}` } return null }

describe('an average of the chart\'s own prices', () => {
  it('is the same double as the window summed oldest first, for every price and length', () => {
    const cases = [['close', 7], ['close', 200], ['open', 50], ['hl2', 33], ['hlc3', 120], ['ohlc4', 9], ['volume', 1], ['high', 950]]
    const body = `${WALK}
      return { ${cases.map(([s, n], i) => `a${i}: bar.ta.sma('${s}', ${n}), w${i}: walk('${s}', ${n})`).join(', ')} }`
    const outs = cases.flatMap((_, i) => [`a${i}`, `w${i}`])
    const c = computeFor(def('u_tot1', body, outs), BARS, {}, CTX)
    expect(columnErrors(c)).toEqual({})
    cases.forEach((_, i) => expect([cases[i], same(c, `a${i}`, `w${i}`)]).toEqual([cases[i], null]))
    expect(Array.from(c.a1).filter(Number.isFinite).length).toBeGreaterThan(400)        // not vacuous
    expect(Array.from(c.a0).some((v) => Number.isNaN(v))).toBe(true)                  // a gap is said
    expect(Array.from(c.a7).every((v) => Number.isNaN(v))).toBe(true)                 // longer than the chart: none
  })
  it('a series the program sets is still summed by the program\'s own run, the same way', () => {
    const body = `${WALK}
      bar.set('s', bar.close * 3 + 0.1)
      return { a: bar.ta.sma('s', 40), w: walk('s', 40) }`
    const c = computeFor(def('u_tot2', body, ['a', 'w']), BARS, {}, CTX)
    expect(same(c, 'a', 'w')).toBe(null)
  })
})

describe('what it costs', () => {
  it('a 300-bar average costs about what a 30-bar one does (it was ten times as much)', async () => {
    const Q = await loadSandbox()
    const bars = Array.from({ length: 6000 }, (_, i) => ({ t: 1767225600 + i * 300, o: 10 + (i % 9), h: 12 + (i % 9), l: 9 + (i % 9), c: 11 + (i % 9), v: 1000 }))
    const src = (n) => `indicator({ pane: 'own', outputs: { c: {} }, compute(bar) { let x = 0; for (let i = 0; i < 6; i++) x += bar.ta.sma('close', ${n} + i) || 0; return { c: x } } })`
    const ms = (n) => { const t = []; for (let r = 0; r < 3; r++) { const t0 = performance.now(); runScript(Q, src(n), { bars }, limitsFor(bars.length)); t.push(performance.now() - t0) } return Math.min(...t) }
    ms(30)
    const short = ms(30), long = ms(300)
    expect(long).toBeLessThan(2 * short + 250)
  }, 120000)
})
