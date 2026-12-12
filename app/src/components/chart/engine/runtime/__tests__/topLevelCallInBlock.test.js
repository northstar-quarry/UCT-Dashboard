// app/src/components/chart/engine/runtime/__tests__/topLevelCallInBlock.test.js
//
// ─── A CALL WRITTEN AT THE TOP RUNS ON EVERY BAR, WHEREVER ITS VALUE IS READ ───
//
// ⚰️ LIVE FAULT (found 2026-12-12): `n = ta.barssince(newDay)` at the top, read only inside `if c`, drew a blank (or wrong)
// column with nothing said. The binding was a macro, so the read in the block was a call of its own that stepped only
// on the bars the block ran. Two rails:
//   1. THE CLASS: each kind of top-level call, read in a block, a nested block, a `?:` arm, a loop and a function, answers
//      on every bar what it answers at the top, in both builds.
//   2. REAL SCRIPTS, WITH NO JUDGEMENT ABOUT THEM: `n = call(…)` and `float n = na` / `n := call(…)` are one program in Pine,
//      so a script and its rewrite must draw the same values. A column that is blank only because of where its call is read
//      fails here by name. (A rail on "this column is all blank" cannot work: committed scripts draw 132 fully blank columns
//      rightly, lines a setting turned off or a history too short.)
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'

const T = 240000
let seed = 7
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 }
/** 5-minute regular sessions, 78 bars a day: an event such as "a new day" is rare here and true on every daily bar. */
const BARS = (() => {
  const out = []
  let p = 100
  for (let d = 0; d < 9; d += 1) {
    for (let i = 0; i < 78; i += 1) {
      const c = Math.max(20, p + (rnd() - 0.5) * 2)
      out.push({ t: 1764945000 + d * 86400 + i * 300, o: p, h: Math.max(p, c) + rnd(), l: Math.min(p, c) - rnd(), c, v: 1000 + Math.round(rnd() * 900) })
      p = c
    }
  }
  return out
})()
const SERIES = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(BARS.map((b) => b[k])))
function run(source, draws) {
  let built
  try { built = buildRuntimeIr(source, { bars: BARS, inputs: {}, ...(draws ? { objectsInRun: true } : { objectTrees: [] }), tf: '5', basePeriod: '5' }) } catch { return null }
  if (!built.ok) return null
  const p = lowerIrProgram(built.ir, { historyFromListing: true })
  try {
    return execute(p, { bars: BARS.length, series: SERIES, columns: p.columns, confirmed: true, barTimes: BARS.map((b) => b.t) }).outputs.map((o) => Array.from(o))
  } catch { return null }
}
const differ = (a, b) => !(Number.isNaN(a) && Number.isNaN(b)) && !(Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a)))

const PRE = ['//@version=6', 'indicator("t", overlay = true)', 'hit = dayofmonth != dayofmonth[1]', 'hole = bar_index % 4 == 0 ? close : na',
  'var float s = 0.0', 's := close > open ? s + 1 : 0', 'cnt(x) =>', '    var int k = 0', '    k += 1', '    k', 'avg(x) => ta.sma(x, 4)',
  'since(c) => ta.barssince(c)', 'up = close > open', 'late = bar_index > 20']
const CALLS = ['ta.barssince(hit)', 'ta.valuewhen(hit, close, 0)', 'ta.valuewhen(hit, high, 2)', 'fixnan(hole)', 'math.max(ta.barssince(hit), 3) + 1',
  '(ta.barssince(hit) > 2 ? 1.0 : 0.0)', 'ta.barssince(s > 5)', 'ta.valuewhen(hit, s, 0)', 'ta.sma(close, 5)', 'ta.ema(close, 5)', 'ta.rsi(close, 5)',
  'ta.atr(5)', 'ta.highest(high, 5)', 'ta.change(close, 3)', 'ta.change(s)', 'ta.sma(s, 4)', 'close[3]', 'ta.stoch(close, high, low, 5)', 'cnt(close)',
  'avg(close)', 'since(hit)']
const READS = {
  'an `if`': ['if up and late', '    v := n'],
  'a nested `if`': ['if up', '    if late', '        v := n'],
  'a loop': ['for i = 0 to 0', '    if up and late', '        v := n'],
  'a `?:` arm': ['v := up and late ? n : na'],
  'a block\'s own test': ['if up and late and (n > -1e18 or na(n))', '    v := n'],
  'a second name': ['m = n + 0', 'if up and late', '    v := m'],
}
const READ_BARS = BARS.map((b, i) => b.c > b.o && i > 20)

describe('1 — every kind of top-level call answers the same wherever it is read', () => {
  it.each(CALLS)('%s', (call) => {
    const top = run([...PRE, `n = ${call}`, 'plot(n)'].join('\n'), false)
    expect(top, 'drawn at the top').not.toBeNull()
    expect(top[0].some((v, i) => READ_BARS[i] && !Number.isNaN(v)), 'the probe has values to lose').toBe(true)
    for (const [where, body] of Object.entries(READS)) {
      for (const draws of [false, true]) {
        const got = run([...PRE, `n = ${call}`, 'float v = na', ...body, 'plot(v)'].join('\n'), draws)
        if (got === null && draws) continue   // refused by name in the drawing build: nothing is drawn
        expect(got, `${where}, drawing build ${draws}: refused`).not.toBeNull()
        const bad = got[0].findIndex((v, i) => READ_BARS[i] && differ(v, top[0][i]))
        expect(bad, `${where}, drawing build ${draws}, bar ${bad}: ${got[0][bad]} for ${top[0][bad]}`).toBe(-1)
      }
    }
  }, T)
  it('a binding made in a block or a function body, read in an inner block, steps where it is WRITTEN', () => {
    const since = (on) => { let k = NaN; return BARS.map((b, i) => { if (!on(i)) return NaN; k = i > 0 && i % 78 === 0 ? 0 : k + 1; return k }) }
    const up = (i) => BARS[i].c > BARS[i].o
    const inFn = run([...PRE, 'f(c) =>', '    n = ta.barssince(hit)', '    float r = na', '    if c', '        r := n', '    r', 'plot(f(up))'].join('\n'), false)
    const all = since(() => true)
    expect(inFn[0].findIndex((v, i) => differ(v, up(i) ? all[i] : NaN))).toBe(-1)
  })
  it('a box whose place reads such a value is still left to the host\'s object pass, as it was', () => {
    const src = [...PRE, 'n = ta.barssince(hit)', 'b = up ? box.new(bar_index[n], high, bar_index, low) : na', 'plot(close)'].join('\n')
    expect(run(src, false)).not.toBeNull()
  })
})

// ── 2: the rewrite ──────────────────────────────────────────────────────────────────────────────────────────────────────
const HOLDS_CALL = /\b(ta\.\w+|barssince|valuewhen|fixnan|sma|ema|rma|rsi|atr|highest|lowest|cum|change|crossover|crossunder|stdev|math\.\w+)\s*\(/
/** Each top-level `n = call(…)` read on an indented line, rewritten as `float n = na` / `n := call(…)`. */
export function rewrites(source) {
  const lines = source.split(/\r?\n/)
  return lines.flatMap((l, i) => {
    const m = l.match(/^(?:float\s+|int\s+)?([A-Za-z_]\w*)\s*=\s*([^=].*)$/)
    if (!m || !HOLDS_CALL.test(m[2]) || /^\s+\S/.test(lines[i + 1] || '')) return []
    const [, name, value] = m
    if (/input|array|matrix|map\.|color|str\.|\.new|\bna\b\s*$/.test(value)) return []
    const bound = new RegExp(`^\\s*(?:var\\s+)?(?:\\w+\\s+)?${name}\\s*(?::=|=[^=])`)
    if (lines.some((x, j) => j !== i && bound.test(x)) || !lines.some((x) => /^\s/.test(x) && new RegExp(`\\b${name}\\b`).test(x))) return []
    const out = lines.slice()
    out.splice(i, 1, `float ${name} = na`, `${name} := ${value}`)
    return [{ name, line: i + 1, source: out.join('\n') }]
  })
}
function moved(source) {
  const out = []
  let pairs = 0
  const list = rewrites(source).slice(0, 10)
  for (const draws of list.length ? [false, true] : []) {
    const a = run(source, draws)
    if (!a) continue
    for (const r of list) {
      const b = run(r.source, draws)
      if (!b || b.length !== a.length) continue
      pairs += 1
      const blank = a.filter((c, k) => c.every(Number.isNaN) && !b[k].every(Number.isNaN)).length
      const bad = a.reduce((n, c, k) => n + c.filter((v, j) => differ(v, b[k][j])).length, 0)
      if (bad) out.push(`\`${r.name}\` (line ${r.line}, ${draws ? 'drawing' : 'plot'} build): ${bad} values move${blank ? `, ${blank} columns drawn blank` : ''}`)
    }
  }
  return { pairs, out }
}
describe('2 — a real script and its rewrite draw the same values', () => {
  const root = path.resolve(process.cwd(), '..')
  const sourcesIn = (o) => (typeof o === 'string' ? (o.includes('//@version') ? [o] : [])
    : o && typeof o === 'object' ? Object.values(o).flatMap(sourcesIn) : [])
  const gallery = [...new Set(['api/data/house_gallery.json', 'api/data/house_gallery_builds.json']
    .flatMap((f) => sourcesIn(JSON.parse(fs.readFileSync(path.join(root, f), 'utf8')))))]
  const dir = path.join(root, 'corpus/committed')
  const committed = fs.readdirSync(dir).filter((f) => f.endsWith('.pine')).map((f) => [f, fs.readFileSync(path.join(dir, f), 'utf8')])
  it('the gallery', () => {
    expect(gallery.length).toBeGreaterThan(5)
    const got = gallery.map(moved)
    expect(got.reduce((n, g) => n + g.pairs, 0)).toBeGreaterThan(5)
    expect(got.flatMap((g) => g.out)).toEqual([])
  }, T)
  /** Scripts whose rewrite moves for a DIFFERENT, named cause. A new line here needs its cause, found and reported. */
  const OTHER_CAUSE = {
    // `not (x < lowest(x[1], 5))` while the window warms up: the column keeps `na` through `not`, a Pine v6 comparison with
    // `na` is false and its `not` true. Four divergence markers on bars 4 to 21; nothing after the warm-up.
    'momentum-volatility-scanner__4d1deaa855.pine': /^`smoothedRsi` \(line 48, plot build\): \d+ values move$/,
  }
  it('the committed scripts', () => {
    let pairs = 0
    const bad = []
    for (const [f, s] of committed) {
      if (!(Number((s.match(/@version\s*=\s*(\d)/) || [])[1]) >= 4)) continue
      const g = moved(s)
      pairs += g.pairs
      bad.push(...g.out.filter((x) => !(OTHER_CAUSE[f] && OTHER_CAUSE[f].test(x))).map((x) => `${f}: ${x}`))
    }
    expect(pairs).toBeGreaterThan(20)
    expect(bad).toEqual([])
  }, T)
})
