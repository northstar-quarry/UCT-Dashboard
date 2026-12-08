// app/src/components/chart/engine/ast/pine.guardedSelfHistory.test.js
//
// ─── pinecov (2026-12-08) — `v[1]` IN A LATER, GUARDED REASSIGNMENT OF A `var` ──
//
//     var float hi = na
//     if t1 and not t1[1]
//         hi := high
//     if t1 and t1[1]
//         hi := high > hi[1] ? high : hi[1]      ← reads its own `hi[1]`
//
// The second `:=` reads `hi` through the first block's update, so `hi[1]` was not
// recognised as the recurrence's own previous bar (`Resolver.selfOffsetLag`): it
// re-entered the build until `pine:timeout`, and a drawing reading `hi` was
// dropped (`update:props`). Pine commits history at the END of a bar, so `hi[1]`
// is the previous bar's FINAL `hi` — the accumulator's `self`.
// ⛔ Synthetic bars only. Each case is a Pine replay from bar 0, compared on
// every bar past the accumulator's warm-up.
import { describe, it, expect } from 'vitest'
import { translatePine } from './pine.js'
import { interpret } from './interpret.js'
import { parseFormula } from './parse.js'

const NL = String.fromCharCode(10)
const W = 250
const N = 420
const BARS = Array.from({ length: N }, (_, i) => {
  const base = 100 + i * 0.05 + 3 * Math.sin(i / 1.7)
  const o = base + (i % 7 < 4 ? -0.9 : 1.1)
  const c = base
  return { t: 1_700_000_000 + i * 86400, o, h: Math.max(o, c) + 0.3 + (i % 5) * 0.2, l: Math.min(o, c) - 0.4, c, v: 1000 + i }
})

const script = (upd, tail) => ['//@version=6', 'indicator("t", overlay = true)',
  't1 = close > open',
  'var float hi = na', 'var line ln = na',
  'if t1 and not t1[1]', '    hi := high', '    ln := line.new(bar_index, high, bar_index + 1, high)',
  'if t1 and t1[1]', `    hi := ${upd}`, '    line.set_y1(ln, hi)', tail].join(NL)

function column(src) {
  const out = translatePine(src, { strict: true })
  const chosen = out.outputs.find((o) => o.formula)
  expect(chosen, (out.refusals || []).map((r) => `${r.guard}: ${r.message}`).join(' | ')).toBeTruthy()
  return Array.from(interpret(parseFormula(chosen.formula).ast, BARS, {}, undefined, undefined,
    { tf: 'D', newestBarIsForming: false }))
}

/** Pine, bar by bar: `upd(high, prevFinal, now)` is the guarded update. */
function replay(upd) {
  const out = []
  let hi = NaN
  let prevT1 = false
  let prevFinal = NaN
  for (const b of BARS) {
    const t1 = b.c > b.o
    if (t1 && !prevT1) hi = b.h
    if (t1 && prevT1) hi = upd(b.h, prevFinal, hi)
    out.push(hi)
    prevFinal = hi
    prevT1 = t1
  }
  return out
}
const gt = (a, b) => !Number.isNaN(a) && !Number.isNaN(b) && a > b

const CASES = [
  ['high > hi[1] ? high : hi[1]', (h, p) => (gt(h, p) ? h : p)],
  ['math.max(high, hi[1])', (h, p) => (Number.isNaN(p) ? NaN : Math.max(h, p))],
  ['hi[1] + 0', (h, p) => p + 0],
  // ⛔ a control the fix must not move: the bare read is the value so far this bar
  ['high > hi ? high : hi', (h, p, now) => (gt(h, now) ? h : now)],
]

describe('a guarded `var` update reading its own `x[1]` is the previous bar\'s final value', () => {
  it.each(CASES)('`hi := %s` plots bar for bar as Pine replays it', (upd, fn) => {
    const got = column(script(upd, 'plot(hi)'))
    const want = replay(fn)
    let compared = 0
    for (let i = W; i < N; i++) {
      const g = got[i] === null || Number.isNaN(got[i]) ? NaN : got[i]
      if (Number.isNaN(want[i])) { expect(Number.isNaN(g), `bar ${i}`).toBe(true); continue }
      expect(Math.abs(g - want[i]), `bar ${i}`).toBeLessThan(1e-9)
      compared += 1
    }
    expect(compared).toBeGreaterThan(100)
  })

  it.each(CASES)('`hi := %s` keeps the drawing that reads it (no `update:props` drop)', (upd) => {
    const t = translatePine(script(upd, 'plot(close)'), { strict: true })
    expect(t.ok).toBe(true)
    const d = t.objectDiagnostics || {}
    expect(d.dropReasons || {}, JSON.stringify(d)).not.toHaveProperty('update:props')
    expect(d.unresolvedValues || 0, JSON.stringify(d)).toBe(0)
    expect(d.collectedOps).toBe(2)
  })
})
