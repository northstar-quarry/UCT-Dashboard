// app/src/components/chart/builder/memberPane/writtenOutBound.test.js
//
// ⭐⭐ (engine 140) A NAME THAT GROWS TOO LARGE TO WRITE OUT REFUSES BY NAME, AND THE BAR-BY-BAR RUN DRAWS THE SCRIPT.
// The translator replaces a name by its formula, so flags and `var`s that read each other through nested `if`s double
// at every link (`pine.js::PINE_WRITTEN_OUT_MAX`). A published market-structure script ran 86 s and then broke with the
// host's own `RangeError`. BREAKS below is written for this file, in the same shape.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { memberPaneDefinition } from './memberPaneDefinition'
import * as registry from '../../engine/nativeRegistry'
import { translatePine, lastTranslateWindow, PINE_WRITTEN_OUT_MAX } from '../../engine/ast/pine'

const BREAKS = `//@version=6
indicator("Swing breaks", overlay = true)
var int side = 0
var float hi = na
var float lo = na
var bool hiGone = false
var bool loGone = false
bool up = false
bool down = false
bool upTurn = false
bool downTurn = false
ph = ta.pivothigh(high, 3, 3)
pl = ta.pivotlow(low, 3, 3)
if barstate.isconfirmed
    bool breakHi = not na(hi) and not hiGone and close > hi
    bool breakLo = not na(lo) and not loGone and close < lo
    if breakHi
        hiGone := true
    if breakLo
        loGone := true
    bool takeHi = breakHi
    bool takeLo = breakLo
    if breakHi and breakLo
        if side == 1
            takeHi := false
        else if side == -1
            takeLo := false
        else if close >= open
            takeLo := false
        else
            takeHi := false
    bool made = false
    if takeHi
        if side == -1
            upTurn := true
        else
            up := true
        side := 1
        made := true
    else if takeLo
        if side == 1
            downTurn := true
        else
            down := true
        side := -1
        made := true
    bool newHi = not na(ph) and close > ph
    bool newLo = not na(pl) and close < pl
    if not made
        if newHi and newLo
            if side == 1
                newHi := false
            else if side == -1
                newLo := false
            else if close >= open
                newLo := false
            else
                newHi := false
        if newHi
            if side == -1
                upTurn := true
            else
                up := true
            side := 1
        else if newLo
            if side == 1
                downTurn := true
            else
                down := true
            side := -1
    if not na(ph)
        hi := ph
        hiGone := not na(ph) and close > ph
    if not na(pl)
        lo := pl
        loGone := not na(pl) and close < pl
any = up or down or upTurn or downTurn
plot(any ? close : na, "Break")
if any
    label.new(bar_index, high, "x")
`

/** 400 daily bars whose closes wander without ties, so swings and breaks of them happen both ways. */
const BARS = Array.from({ length: 400 }, (_, i) => {
  const c = 100 + 5 * Math.sin(i / 1.7) + 7 * Math.sin(i / 5.3) + 0.013 * i
  const o = c + 1.7 * Math.cos(i * 1.9)
  const d = new Date(Date.UTC(2024, 0, 1))
  d.setUTCDate(d.getUTCDate() + i)
  return { t: d.toISOString().slice(0, 10), o, h: Math.max(o, c) + 0.6 + 0.3 * Math.sin(i * 2.3), l: Math.min(o, c) - 0.6 - 0.3 * Math.cos(i * 1.7), c, v: 1000 }
})

/** The script's statements run by hand, top to bottom on each bar; the answer is the plotted value, `null` for `na`. */
function byHand(bars) {
  let side = 0; let hi = null; let lo = null; let hiGone = false; let loGone = false
  const swing = (i, key, better) => {
    if (i < 6) return null
    const mid = bars[i - 3][key]
    return [1, 2, 3].every((k) => better(mid, bars[i - 3 - k][key]) && better(mid, bars[i - 3 + k][key])) ? mid : null
  }
  return bars.map((b, i) => {
    let broke = false
    const ph = swing(i, 'h', (a, x) => a > x)
    const pl = swing(i, 'l', (a, x) => a < x)
    const breakHi = hi !== null && !hiGone && b.c > hi
    const breakLo = lo !== null && !loGone && b.c < lo
    if (breakHi) hiGone = true
    if (breakLo) loGone = true
    let takeHi = breakHi; let takeLo = breakLo
    if (breakHi && breakLo) { if (side === 1) takeHi = false; else if (side === -1) takeLo = false; else if (b.c >= b.o) takeLo = false; else takeHi = false }
    let made = false
    if (takeHi) { broke = true; side = 1; made = true } else if (takeLo) { broke = true; side = -1; made = true }
    let newHi = ph !== null && b.c > ph
    let newLo = pl !== null && b.c < pl
    if (!made) {
      if (newHi && newLo) { if (side === 1) newHi = false; else if (side === -1) newLo = false; else if (b.c >= b.o) newLo = false; else newHi = false }
      if (newHi) { broke = true; side = 1 } else if (newLo) { broke = true; side = -1 }
    }
    if (ph !== null) { hi = ph; hiGone = b.c > ph }
    if (pl !== null) { lo = pl; loGone = b.c < pl }
    return broke ? b.c : null
  })
}

/** `a0 = close`, then each name twice the one before it: `a15` is 65,535 terms written out, `a16` is 131,071. */
const chain = (links, ...rest) => ['//@version=6', 'indicator("Chain", overlay = true)', 'a0 = close',
  ...Array.from({ length: links }, (_, i) => `a${i + 1} = a${i} + a${i}`), ...rest, ''].join('\n')
const host = (source) => translatePine(source, { strict: true })
const guards = (t) => (t.refusals || []).map((r) => r.guard)
const door = (source) => memberPaneDefinition({ source, id: 'u_written_out', name: 'Written out' })
const drawn = (definition) => {
  const def = registry.installUserDefinitions([definition]).installed[0]
  try {
    const cols = registry.computeFor(def, BARS, {}, { tf: 'D', symbol: { ticker: 'ABC', exchange: 'NYSE' }, newestBarIsForming: false, historyFromListing: true })
    return Object.values(cols).filter((v) => v && typeof v.length === 'number')
      .map((col) => Array.from(col).map((x) => (Number.isFinite(x) ? x : null)))
  } finally { registry.uninstallUserDefinition('u_written_out') }
}

beforeEach(() => {
  for (const k of ['VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', 'VITE_PINE_RUNTIME_PANE_ENABLED']) vi.stubEnv(k, '1')
})
afterEach(() => { vi.unstubAllEnvs() })

describe('engine 140 · a formula too large to write out', () => {
  it('⭐ flags and `var`s that read each other: refused by name in moments, drawn by the bar-by-bar run', () => {
    const t = host(BREAKS)
    expect(guards(t)).toEqual(['pine:budget'])
    expect(t.refusals[0].route).toBe('runtime')
    const d = door(BREAKS)
    expect(d.ok, d.reason).toBe(true)
    expect(d.definition.compute.kind).toBe('runtime')
    const want = byHand(BARS)
    expect(want.filter((x) => x !== null).length).toBeGreaterThan(20)
    expect(drawn(d.definition)[0]).toEqual(want)
  }, 60000)

  it('its label is drawn by the same run', () => {
    const d = door(BREAKS)
    expect(d.definition.compute.objects).toBeTruthy()
    expect(d.notes.map((n) => n.name)).toContain('Drawings')
  }, 60000)

  it('the bound: 65,535 terms are written out, 131,071 are not, and both draw the same way', () => {
    expect(PINE_WRITTEN_OUT_MAX).toBe(100000)
    expect(host(chain(15, 'plot(a15)')).ok).toBe(true)
    expect(guards(host(chain(16, 'plot(a16)')))).toEqual(['pine:budget'])
    const [below] = drawn(door(chain(15, 'plot(a15)')).definition)
    const [above] = drawn(door(chain(16, 'plot(a16)')).definition)
    expect(below).toEqual(BARS.map((b) => b.c * 2 ** 15))
    expect(above).toEqual(BARS.map((b) => b.c * 2 ** 16))
  }, 60000)

  it('the member reads plain words and the name, never a count of terms', () => {
    const { message, line } = host(chain(16, 'plot(a16)')).refusals[0]
    const said = message.split(' — ').pop()
    expect(said).toBe('`a16` is built from values that read each other over and over, and the script\'s formulas grow too large to hold as one')
    expect(line).toBe(20)
    expect(message).not.toMatch(/\bterms?\b|\bnodes?\b|100,?000/)
  })

  it('where the bar-by-bar run declines too, the member reads what stopped IT', () => {
    const d = door(chain(16, 'plot(a16)', 'plot(ta.vwap(close, timeframe.change("D"), 2))'))
    expect(d.ok).toBe(false)
    expect(d.runtimeDeclined.code).toBe('pine:arity')
    expect(d.reason).toContain('bar by bar')
    expect(d.reason).toContain('`ta.vwap` was given 3 arguments')
  })

  it('⭐ a name found too large is not written out again: ten more readers cost next to nothing', () => {
    const steps = (source) => { host(source); return lastTranslateWindow().steps }
    const one = steps(chain(16, 'plot(a16)'))
    const readers = Array.from({ length: 10 }, (_, i) => `plot(a16 + ${i})`)
    expect(steps(chain(16, 'plot(a16)', ...readers))).toBeLessThan(one * 1.1)
    // …nor for a reassigned flag that reads it, each inside a build of its own
    const flags = Array.from({ length: 10 }, (_, i) => `f${i} = 0.0\nif close > open\n    f${i} := a16\nplot(f${i})`)
    expect(steps(chain(16, 'plot(a16)', ...flags))).toBeLessThan(one * 2.2)
  }, 60000)

  it('⛔ …but a name too large in one build may fit in another: its own past is one term there', () => {
    // read by Q, `p[1]` is the whole of P written out, which holds `r` again; inside P it is P's previous value
    const t = host(chain(15, 'float p = 0.0', 'float q = 0.0', 'r = a15 + p[1]', 'if close > open', '    q := r',
      'p := 0.5 * r', 'plot(q, "Q")', 'plot(p, "P")'))
    expect(guards(t)).toEqual(['pine:budget'])
    expect(t.outputs.map((o) => !!o.ast)).toEqual([false, true])
  }, 60000)

  it('⛔ …and a function\'s argument is its own call\'s: a small one is served after a large one', () => {
    const t = host(chain(16, 'f(x) =>', '    y = x + 1', '    y * 2', 'plot(f(a16))', 'plot(f(close))'))
    expect(guards(t)).toEqual(['pine:budget'])
    expect(t.outputs.map((o) => !!o.ast)).toEqual([false, true])
  }, 60000)
})
