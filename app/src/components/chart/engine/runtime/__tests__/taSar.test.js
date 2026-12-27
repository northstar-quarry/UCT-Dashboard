// app/src/components/chart/engine/runtime/__tests__/taSar.test.js
//
// ─── `ta.sar` IS TRADINGVIEW'S OWN PINE FUNCTION, BAR BY BAR (`ast/pineBuiltinSources.js`) ───
//
// Graded on our probes `vw-ta-sar` (Pine v6) and `vw-ta-sar-v1` / `-v3` / `-v4` / `-v5`, NYSE:RDDT and AMEX:SPY daily from the
// listing, at four settings.
// ⛔ `vw-ta-sar-spy-15` is not graded here: it does not start at the listing, where this lane draws nothing.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'

const DIR = path.resolve(process.cwd(), '..', 'tests/fixtures/vendor/harness')
// Pine v1 is a script with no version line
const head = (v) => `${v === 1 ? '' : `//@version=${v}\n`}${v > 4 ? 'indicator' : 'study'}("t")\n`
const build = (source, bars = [], more = { objectTrees: [] }) => buildRuntimeIr(source, { bars, inputs: {}, tf: 'D', basePeriod: 'D', ...more })
const run = (source, bars, more) => {
  const b = build(source, bars, more)
  if (!b.ok) throw new Error(`${b.refusal.guard}: ${b.refusal.message} (line ${b.refusal.line})`)
  const p = lowerIrProgram(b.ir, { historyFromListing: true })
  const series = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(bars.map((x) => x[k])))
  return execute(p, { bars: bars.length, series, columns: p.columns, confirmed: true, barTimes: bars.map((x) => x.t) }).outputs.map((o) => Array.from(o))
}
const SETTINGS = ['0.02, 0.02, 0.2', '0.01, 0.02, 0.2', '0.02, 0.01, 0.1', '0.1, 0.1, 0.5']

describe('ta.sar equals TradingView on every bar', () => {
  it.each(['rddt', 'spy'])('Pine v6, %s daily: four settings, in the plot build and the drawing build', (sym) => {
    const cap = JSON.parse(fs.readFileSync(path.join(DIR, `vw-ta-sar-${sym}-1d-2026-12-10.json`), 'utf8'))
    const bars = cap.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v: v == null ? 0 : v }))
    const at = new Map(cap.plotValues.rows.map((r) => [r[0], r]))
    const source = head(6) + SETTINGS.map((s) => `plot(ta.sar(${s}))`).join('\n')
    for (const more of [{ objectTrees: [] }, { objectsInRun: true }]) {
      const out = run(source, bars, more)
      SETTINGS.forEach((s, i) => {
        const bad = bars.filter((b, j) => {
          const w = (at.get(b.t) || [])[i + 2]
          return w == null || Number.isNaN(w) ? !Number.isNaN(out[i][j]) : !(Math.abs(out[i][j] - w) <= 1e-9 * Math.abs(w))
        })
        expect(bad.length, s).toBe(0)
      })
      expect(out[0].filter((x) => !Number.isNaN(x)).length).toBe(bars.length - 1)
    }
  }, 240000)
})

describe('and in the older versions', () => {
  const OLD = path.resolve(process.cwd(), '..', 'tests/fixtures/vendor/ta-sar')
  const files = fs.readdirSync(OLD).filter((f) => f.endsWith('.json')).sort()
  it('the captures are all here: v1, v3, v4 and v5, two symbols', () => { expect(files.length).toBe(8) })
  it.each(files)('%s', (file) => {
    const cap = JSON.parse(fs.readFileSync(path.join(OLD, file), 'utf8'))
    const v = Number(file.match(/-v(\d)-/)[1])
    const bars = cap.bars.rows.map(([t, o, h, l, c, vol]) => ({ t, o, h, l, c, v: vol == null ? 0 : vol }))
    const at = new Map(cap.plotValues.rows.map((r) => [r[0], r]))
    const call = (a) => `${v > 4 ? 'ta.' : ''}sar(${a})`
    // before v4 both arms of a `?:` run, so the arm row is served there and graded too
    const arm = v < 4 ? [`plot(close > open ? ${call(SETTINGS[0])} : na)`] : []
    const out = run(head(v) + [...SETTINGS.map((a) => `plot(${call(a)})`), ...arm].join('\n'), bars)
    const titles = ['P01_sar', 'P02_sar', 'P03_sar', 'P04_sar', ...arm.map(() => 'Q01_in_an_arm')]
    expect(out.length).toBe(titles.length)
    titles.forEach((title, i) => {
      const k = cap.plotValues.fields.indexOf(title)
      expect(k).toBeGreaterThan(0)
      const bad = bars.filter((b, j) => {
        const w = (at.get(b.t) || [])[k]
        return w == null || Number.isNaN(w) ? !Number.isNaN(out[i][j]) : !(Math.abs(out[i][j] - w) <= 1e-9 * Math.abs(w))
      })
      expect(bad.length, title).toBe(0)
    })
  }, 240000)
})

describe('in a function of the script whose every call runs on every bar (`hist-check-516`, NYSE:RDDT daily from the listing)', () => {
  const cap = JSON.parse(fs.readFileSync(path.join(DIR, 'hist-check-516-rddt-1d-2026-12-24b.json'), 'utf8'))
  const bars = cap.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v: v == null ? 0 : v }))
  // the script as captured, up to its weekly requests
  const own = cap.source.text
  it('the captured script answers as TradingView does: one line or many, two levels deep, two calls apart', () => {
    const lines = own.split('\n')
    const src = lines.slice(0, lines.findIndex((l) => l.startsWith('[s1, s2]'))).join('\n')
    const out = run(src, bars)
    expect(out.length).toBe(7)
    out.forEach((col, i) => {
      const bad = cap.plotValues.rows.filter((r, j) => (r[i + 1] == null ? !Number.isNaN(col[j]) : !(Math.abs(col[j] - r[i + 1]) <= 1e-9 * Math.max(1, Math.abs(r[i + 1])))))
      expect(bad.length, `a${i + 1}`).toBe(0)
    })
  }, 60000)
})

describe('⛔ where no capture says what it answers, or the answer is neither simple rule, it refuses by name', () => {
  const guard = (v, body) => { const b = build(head(v) + body); return b.ok ? 'ok' : b.refusal.guard }
  const S = 'ta.sar(0.02, 0.02, 0.2)'
  it.each([
    ['in an if', `x = 0.0\nif close > open\n    x := ${S}\nplot(x)`], ['in an arm', `plot(close > open ? ${S} : na)`],
    ['in a function called on some bars', `f() =>\n    ${S}\nx = 0.0\nif close > open\n    x := f()\nplot(x)`],
    ['in a function one of whose calls sits in an arm', `f() => ${S}\nplot(f())\nplot(close > open ? f() : na)`],
    ['in a function called by one that is called on some bars', `f() => ${S}\ng() =>\n    f() + 1\nplot(close > open ? g() : na)`],
    ['in a block of a function', `f() =>\n    x = 0.0\n    if close > open\n        x := ${S}\n    x\nplot(f())`],
    ['in an arm in a function', `f() =>\n    x = close > open ? ${S} : 0\n    x\nplot(f())`],
    ['in an if that a function answers with', `f() =>\n    x = if close > open\n        ${S}\n    else\n        0.0\n    x\nplot(f())`],
    ['after an and', `c = close > open and ${S} > close\nplot(c ? 1 : 0)`],
    ['one such call leaves the others too', `plot(${S})\nplot(close > open ? ${S} : na)`],
  ])('%s', (_, body) => { expect(guard(6, body)).toBe('pine:function') })
  // ⭐⭐ (2026-12-27) an arm of a `switch` over a setting runs on every bar or on none, its lines below the `=>` and its name a word as well
  const ARMS = (pick, test = 's') => `string A = "A x"\nstring B = "B x"\ns = input.string(${pick}, options = [A, B])\n[p, q] = switch ${test}\n    A => [1.0, false]\n    B =>\n`
    + `        float z = ${S}\n        [z, ta.cross(z, close)]\nplot(p)\nplot(q ? 1 : 0)`
  it('under an arm of a switch over a setting it is the plain call, bar for bar', () => {
    const bars = Array.from({ length: 60 }, (_, i) => { const c = 50 + 9 * Math.sin(i / 5); return { t: 1700006400 + i * 86400, o: c - 0.3, h: c + 1, l: c - 1.2, c, v: 10 } })
    const plain = run(`${head(6)}z = ${S}\nplot(z)\nplot(ta.cross(z, close) ? 1 : 0)`, bars)
    expect(run(head(6) + ARMS('B'), bars)).toEqual(plain)
    expect(plain[1].filter((v) => v === 1).length).toBeGreaterThan(2)
    expect(run(head(6) + ARMS('A'), bars)[0].every((v) => v === 1)).toBe(true)
  })
  it('… and refused where the switch, the arm or the word is not settled', () => {
    expect(guard(6, ARMS('B', '(close > open ? "A x" : "B x")'))).toBe('pine:function')
    const word = (moves) => `string B = "B x"\n${moves}s = input.string("B x")\nx = switch s\n    B =>\n        float z = ${S}\n        z\n    => 1.0\nplot(x)`
    expect(guard(6, word(''))).toBe('ok')
    expect(guard(6, word('if close > open\n    B := "C"\n'))).toBe('pine:function')
    expect(guard(6, `[p, q] = switch\n    close > open => [1.0, false]\n    =>\n        float z = ${S}\n        [z, true]\nplot(p)`)).toBe('pine:function')
    expect(guard(6, `s = input.string("A")\np = switch s\n    "A" =>\n        float z = 0.0\n        if close > open\n            z := ${S}\n        z\n    => 1.0\nplot(p)`)).toBe('pine:function')
  })
  it('Pine v1 and v2 in a function, which was not captured', () => {
    for (const v of [1, 2]) expect(guard(v, `f(x) => ${S.slice(3)} + x\nplot(f(1))`)).toBe('pine:function')
  })
  it.each([4, 5])('Pine v%i in an arm and in an if', (v) => {
    const c = v > 4 ? S : S.slice(3)
    expect(guard(v, `plot(close > open ? ${c} : na)`)).toBe('pine:function')
    expect(guard(v, `float x = na\nif close > open\n    x := ${c}\nplot(x)`)).toBe('pine:function')
  })
  it.each([1, 3, 4, 5])('CONTROL: Pine v%i after an and, both sides of which run on every bar before v6 (`hist-check-630`, `-631`, `-633`)', (v) => {
    expect(guard(v, `c = close > open and ${v > 4 ? S : S.slice(3)} > close\nplot(c ? 1 : 0)`)).toBe('ok')
  })
  it.each([
    ['named arguments', 'plot(ta.sar(start = 0.02, inc = 0.02, max = 0.2))'], ['inputs', `s = input.float(0.02)\nplot(ta.sar(s, s, 0.2))`],
    ['an if reads its value', `p = ${S}\nif p > close\n    label.new(bar_index, p, "x")\nplot(p)`],
    ['beside another argument\'s ?:', `plot(${S}, color = close > open ? color.red : color.green)`],
    ['in an if\'s own test', `if ${S} > close\n    label.new(bar_index, high, "x")\nplot(close)`],
  ])('CONTROL: %s is served', (_, body) => { expect(guard(6, body)).toBe('ok') })
  it('a script with a function of its own by that name keeps it', () => {
    const bars = Array.from({ length: 5 }, (_, i) => ({ t: 1700006400 + i * 86400, o: 1, h: 2, l: 0, c: i, v: 1 }))
    expect(run(`${head(4)}sar(a, b, c) => a + b + c\nplot(sar(1, 2, 3))`, bars)[0]).toEqual([6, 6, 6, 6, 6])
  })
})
