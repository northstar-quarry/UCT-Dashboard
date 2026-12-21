// ⭐ (2026-12-21) bar.ta.percentrank over a long window is kept as a sorted window, not walked on every bar
// (prelude.js __rankSliding): the answers are exactly the walk's (TradingView's ta.percentrank: the percent of the 'len'
// bars BEFORE this one at or below this bar's value), on every shape a program can give it
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { computeFor, columnErrors } from './nativeRegistry'
import { resetScriptColumns, warmScriptLane } from './scriptColumns'
import './jsLane/install.js'

let seed = 11
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 }
// ties (rounded to 0.5) and a long run of one value
const BARS = Array.from({ length: 900 }, (_, i) => {
  const c = i >= 300 && i < 340 ? 100 : Math.round((100 + 20 * Math.sin(i / 17) + 10 * rnd()) * 2) / 2
  return { t: 1767225600 + i * 300, o: c, h: c + 1, l: c - 1, c, v: 1 }
})
const CTX = { tf: '5', sym: 'TEST', symbol: { ticker: 'TEST' }, newestBarIsForming: false, exchangeOf: () => null }
const def = (id, body, outs) => ({ id, name: 'js', version: 1,
  compute: { kind: 'script', fn: `script:${id}`, rev: 1, source: `indicator({ pane: 'own', outputs: { ${outs.map((k) => `${k}: {}`).join(', ')} }, compute(bar) { ${body} } })` },
  plots: outs.map((key) => ({ key, style: 'line' })), placement: { target: 'own' } })
// the walk, written in the program itself
const WALK = `const walk = (name, len) => { const cur = bar.past(name, 0); if (cur === null || bar.index - len < 0) return null; let n = 0;
  for (let k = 1; k <= len; k++) { const v = bar.past(name, k); if (v !== null && v <= cur) n++ } return 100 * n / len }`

beforeAll(async () => { await warmScriptLane() })
beforeEach(() => resetScriptColumns())
const same = (c, a, b) => { for (let i = 0; i < BARS.length; i++) { const x = c[a][i]; const y = c[b][i]; if (!(Number.isNaN(x) && Number.isNaN(y)) && x !== y) return `bar ${i}: ${x} vs ${y}` } return null }

describe('percentrank over a long window', () => {
  it('equals the walk: gaps, ties, a value set after the ask, asked on some bars only, a fixed and a growing window, a short one', () => {
    const body = `${WALK}
      bar.set('s', bar.index % 97 < 3 ? null : bar.close)
      const r = bar.ta.percentrank('s', 40), wr = walk('s', 40)
      const r2 = bar.index % 5 === 0 ? bar.ta.percentrank('close', 60) : null, w2 = bar.index % 5 === 0 ? walk('close', 60) : null
      const g = bar.ta.percentrank('close', Math.max(1, bar.index)), wg = walk('close', Math.max(1, bar.index))
      const sh = bar.ta.percentrank('s', 12), wsh = walk('s', 12)
      bar.set('late', bar.close); const rl = bar.ta.percentrank('late', 30); bar.set('late', bar.close + (bar.index % 2 ? 50 : -50))
      return { r, wr, r2, w2, g, wg, sh, wsh, rl }`
    const c = computeFor(def('u_rank1', body, ['r', 'wr', 'r2', 'w2', 'g', 'wg', 'sh', 'wsh', 'rl']), BARS, {}, CTX)
    expect(columnErrors(c)).toEqual({})
    expect(same(c, 'r', 'wr')).toBe(null)
    expect(same(c, 'r2', 'w2')).toBe(null)
    expect(same(c, 'g', 'wg')).toBe(null)
    expect(same(c, 'sh', 'wsh')).toBe(null)
    expect(Array.from(c.r).filter(Number.isFinite).length).toBeGreaterThan(400)        // not vacuous
    expect(new Set(Array.from(c.r).filter(Number.isFinite)).size).toBeGreaterThan(30)  // many ranks, not one
    // the window is the bars BEFORE this one: a value set after the ask is read as finally set on the later bars
    // (here close +- 50), so the rank on an odd bar's NEXT bar sees that bar 50 above
    let seen = 0
    for (let i = 40; i < BARS.length; i++) {
      const before = BARS.slice(i - 30, i).map((b, k) => b.c + ((i - 30 + k) % 2 ? 50 : -50))
      expect(c.rl[i], `bar ${i}`).toBeCloseTo(100 * before.filter((v) => v <= BARS[i].c).length / 30, 9)
      seen += 1
    }
    expect(seen).toBeGreaterThan(800)
  })
})
