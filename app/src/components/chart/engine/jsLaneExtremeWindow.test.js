// ⭐ (2026-12-21) bar.ta.highest / lowest over a long window are kept in a sliding queue, not walked on every bar
// (prelude.js __extremeSliding): the answers are exactly the walk's, on every shape a program can give them
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { computeFor, columnErrors } from './nativeRegistry'
import { resetScriptColumns, warmScriptLane } from './scriptColumns'
import './jsLane/install.js'

// a seeded walk with ties (rounded to 0.5) and gaps
let seed = 7
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 }
const BARS = Array.from({ length: 900 }, (_, i) => {
  const c = Math.round((100 + 20 * Math.sin(i / 17) + 10 * rnd()) * 2) / 2
  return { t: 1767225600 + i * 300, o: c, h: c + 1, l: c - 1, c, v: 1 }
})
const CTX = { tf: '5', sym: 'TEST', symbol: { ticker: 'TEST' }, newestBarIsForming: false, exchangeOf: () => null }
const def = (id, body, outs) => ({ id, name: 'js', version: 1,
  compute: { kind: 'script', fn: `script:${id}`, rev: 1, source: `indicator({ pane: 'own', outputs: { ${outs.map((k) => `${k}: {}`).join(', ')} }, compute(bar) { ${body} } })` },
  plots: outs.map((key) => ({ key, style: 'line' })), placement: { target: 'own' } })
// the walk, written in the program itself, beside the helper
const WALK = `const walk = (name, len, up) => { if (bar.index - len + 1 < 0) return null; let m = null;
  for (let k = 0; k < len; k++) { const v = bar.past(name, k); if (v === null) return null; if (m === null || (up ? v > m : v < m)) m = v } return m }`

beforeAll(async () => { await warmScriptLane() })
beforeEach(() => resetScriptColumns())
const same = (c, a, b) => { for (let i = 0; i < BARS.length; i++) { const x = c[a][i]; const y = c[b][i]; if (!(Number.isNaN(x) && Number.isNaN(y)) && x !== y) return `bar ${i}: ${x} vs ${y}` } return null }

describe('highest / lowest over a long window', () => {
  it('equal the walk on a series with gaps, ties and a value set after the ask, asked on some bars only', () => {
    const body = `${WALK}
      bar.set('s', bar.index % 97 < 3 ? null : bar.close)
      const h = bar.ta.highest('s', 40), l = bar.ta.lowest('s', 40)
      const wh = walk('s', 40, true), wl = walk('s', 40, false)
      // asked only on some bars (the queue catches up over the bars it was not asked on)
      const h2 = bar.index % 5 === 0 ? bar.ta.highest('high', 60) : null, w2 = bar.index % 5 === 0 ? walk('high', 60, true) : null
      bar.set('late', bar.close); const hl = bar.ta.highest('late', 25); bar.set('late', bar.close + (bar.index % 2 ? 50 : -50))
      const whl = walk('late', 25, true)
      return { h, wh, l, wl, h2, w2, hl, whl }`
    const c = computeFor(def('u_ext1', body, ['h', 'wh', 'l', 'wl', 'h2', 'w2', 'hl', 'whl']), BARS, {}, CTX)
    expect(columnErrors(c)).toEqual({})
    expect(same(c, 'h', 'wh')).toBe(null)
    expect(same(c, 'l', 'wl')).toBe(null)
    expect(same(c, 'h2', 'w2')).toBe(null)
    expect(Array.from(c.h).filter(Number.isFinite).length).toBeGreaterThan(400)   // not vacuous
    expect(Array.from(c.h).some((v) => Number.isNaN(v))).toBe(true)               // the gaps are said
  })
  it('the value set after the ask is the one the walk reads, not the one asked with', () => {
    const body = `${WALK}
      bar.set('late', bar.close); const hl = bar.ta.highest('late', 25); bar.set('late', bar.close + (bar.index % 2 ? 50 : -50))
      const whl = walk('late', 25, true)
      return { hl, whl }`
    const c = computeFor(def('u_ext2', body, ['hl', 'whl']), BARS, {}, CTX)
    // on its own bar the ask saw bar.close; earlier bars are read as finally set. The walk reads the same, bar by bar.
    let diff = 0
    for (let i = 30; i < BARS.length; i++) if (c.hl[i] !== c.whl[i]) diff += 1
    // the walk on bar i reads bar i's FINAL value (close +- 50), the helper the value at the ask (close): they may differ
    // only where this bar's final value is the window's extreme (bar.index odd, +50)
    expect(diff).toBeGreaterThan(0)
    for (let i = 30; i < BARS.length; i++) if (c.hl[i] !== c.whl[i]) expect(i % 2).toBe(1)
  })

  // (2026-12-21) an all-time high: 'bar.ta.highest(x, bar.index + 1)', a window that begins at bar 0 and grows every bar
  it('over every bar so far equals the walk, beside a fixed length on the same series, gaps included', () => {
    const body = `${WALK}
      bar.set('s', bar.index > 600 && bar.index < 604 ? null : bar.close)
      const all = bar.ta.highest('high', bar.index + 1), allL = bar.ta.lowest('low', bar.index + 1)
      const f = bar.ta.highest('high', 40), wf = walk('high', 40, true)
      const sa = bar.ta.highest('s', bar.index + 1)
      const w = bar.index % 50 === 0 ? walk('high', bar.index + 1, true) : null
      const wL = bar.index % 50 === 0 ? walk('low', bar.index + 1, false) : null
      const ws = bar.index % 50 === 0 ? walk('s', bar.index + 1, true) : null
      return { all: bar.index % 50 === 0 ? all : null, w, allL: bar.index % 50 === 0 ? allL : null, wL, f, wf, sa: bar.index % 50 === 0 ? sa : null, ws }`
    const c = computeFor(def('u_ext3', body, ['all', 'w', 'allL', 'wL', 'f', 'wf', 'sa', 'ws']), BARS, {}, CTX)
    expect(columnErrors(c)).toEqual({})
    expect(same(c, 'all', 'w')).toBe(null)
    expect(same(c, 'allL', 'wL')).toBe(null)
    expect(same(c, 'f', 'wf')).toBe(null)
    expect(same(c, 'sa', 'ws')).toBe(null)
    expect(Number.isFinite(c.sa[600]) && Number.isNaN(c.sa[650])).toBe(true)   // a gap blanks every later all-time read
  })

  it('over every bar so far is kept, not walked: it costs what a fixed 40-bar window costs, not one walk a bar', () => {
    const many = Array.from({ length: 30000 }, (_, i) => { const c = 100 + 20 * Math.sin(i / 17); return { t: 1767225600 + i * 300, o: c, h: c + 1, l: c - 1, c, v: 1 } })
    const timed = (id, len) => {
      resetScriptColumns()
      const t0 = performance.now()
      const c = computeFor(def(id, `return { x: bar.ta.highest('high', ${len}) }`, ['x']), many, {}, CTX)
      return { c, ms: performance.now() - t0 }
    }
    timed('u_ext4w', '40')                                   // warm the lane
    const fixed = timed('u_ext4f', '40'), all = timed('u_ext4a', 'bar.index + 1')
    expect(columnErrors(all.c)).toEqual({})
    // the newest bar reads the highest high of every bar the run computed (the page thread computes the newest 5,000)
    const from = Array.from(all.c.x).findIndex(Number.isFinite)
    expect(all.c.x[29999]).toBe(Math.max(...many.slice(from).map((b) => b.h)))
    // walked from bar 0 on every bar it cost 66 times the fixed window (3,989 ms against 60 ms)
    expect(all.ms).toBeLessThan(8 * fixed.ms + 250)
  }, 120000)
})
