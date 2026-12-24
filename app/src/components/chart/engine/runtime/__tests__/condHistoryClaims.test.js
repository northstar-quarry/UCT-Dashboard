// app/src/components/chart/engine/runtime/__tests__/condHistoryClaims.test.js
//
// ─── A CAPTURE PROVES THE ROWS IT HOLDS AND NOTHING ELSE ───
//
// `condHistoryClaims.json` is the engine's served set for code that does not run on every bar: a call or an offset is
// served there only when a row names it. This runs every column a row names through the engine and compares it with
// TradingView on every bar, on two symbols, in both builds. ⚰️ #4949 served `x[2]` to `x[64]`: its capture held `x[1]`,
// and the test for `x[2]` compared the engine with our own expectation. A claim with no captured column fails here.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'
import CLAIMS from '../../ast/condHistoryClaims.json'

// (the version line is kept: without it a script is judged under v1's rules, where a `?:` runs both arms)
const DIR = path.resolve(process.cwd(), '..', 'tests/fixtures/vendor/cond-history')
const SYMBOLS = ['rddt', 'spy']
const T = 240000
const nn = (y) => (y == null || Number.isNaN(y) ? null : y)
const same = (a, b) => (a === null || b === null ? a === b : Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b)))
const versioned = (c, v) => c.capture[String(v)]
const captures = new Map()
function capture(stem, sym) {
  const key = `${stem}-${sym}`
  if (!captures.has(key)) {
    const f = fs.readdirSync(DIR).filter((n) => n.startsWith(`${key}-1d-`)).sort().pop()
    expect(f, `no capture ${key}`).toBeTruthy()
    captures.set(key, JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')))
  }
  return captures.get(key)
}
/** The probe cut down to the columns asked: the other plots go, then every name nothing reads any more. */
export function only(source, columns) {
  const titleOf = (l) => (l.match(/^\s*plot\(.*"([A-Z]+\d+)_[^"]*"\)/) || [])[1]
  let lines = source.split(/\r?\n/).filter((l) => l.trim() && (/^\/\/@version=/.test(l) || !/^\s*\/\//.test(l)))
    .filter((l) => { const t = titleOf(l); return !t || columns.includes(t) })
  const bare = (l) => l.replace(/"[^"]*"/g, '""')
  const boundBy = (l) => {
    const m = l.match(/^\s*(?:(?:var )?(?:float|int|bool) )?(\w+) :?= /)
    if (m) return [m[1]]
    const t = l.match(/^\s*\[([^\]]*)\] = /)
    if (t) return t[1].split(',').map((x) => x.trim())
    const f = l.match(/^(\w+)\([^)]*\) =>/)
    return f ? [f[1]] : []
  }
  for (;;) {
    const i = lines.findIndex((l) => {
      const names = boundBy(l)
      return names.length > 0 && !names.some((n) => lines.some((x) => {
        const rhs = boundBy(x).includes(n) ? bare(x).slice(bare(x).search(/=/) + 1) : bare(x)
        return (x !== l || !boundBy(x).includes(n)) && new RegExp(`\\b${n}\\b`).test(rhs) && !boundBy(x).includes(n)
      }))
    })
    if (i < 0) return lines.join('\n')
    let end = i + 1
    if (/=>\s*$/.test(lines[i])) while (end < lines.length && /^\s/.test(lines[end])) end += 1
    lines = [...lines.slice(0, i), ...lines.slice(end)]
  }
}
function runColumns(source, cap, objectsInRun) {
  const bars = cap.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v: v == null ? 0 : v }))
  const built = buildRuntimeIr(source, { bars, inputs: {}, objectsInRun, ...(objectsInRun ? {} : { objectTrees: [] }), tf: 'D', basePeriod: 'D' })
  if (!built.ok) return { refused: `${built.refusal.guard}: ${built.refusal.message} (line ${built.refusal.line})` }
  const program = lowerIrProgram(built.ir, { historyFromListing: true })
  const series = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(bars.map((b) => b[k])))
  const res = execute(program, { bars: bars.length, series, columns: program.columns, confirmed: true, barTimes: bars.map((b) => b.t) })
  return { out: res.outputs.map((o) => Array.from(o).map(nn)), times: bars.map((b) => b.t) }
}
function vendorColumns(cap) {
  const titles = [...cap.source.text.matchAll(/^\s*plot\(.*"([A-Z]+\d+)_[^"]*"\)/gm)].map((m) => m[1])
  const at = new Map(cap.plotValues.rows.map((r) => [r[0], r]))
  return (title, t) => { const r = at.get(t); return r ? nn(r[titles.indexOf(title) + 1]) : null }
}
/** Mismatches per column; the newest bar may be forming, and a run and a capture read it at different moments. */
function mismatches(stem, sym, columns, objectsInRun) {
  const cap = capture(stem, sym)
  const src = only(cap.source.text, columns)
  const kept = [...src.matchAll(/"([A-Z]+\d+)_[^"]*"/g)].map((m) => m[1])
  expect(kept.slice().sort(), `${stem} holds every claimed column`).toEqual(columns.slice().sort())
  const got = runColumns(src, cap, objectsInRun)
  if (got.refused) return { refused: got.refused }
  const want = vendorColumns(cap)
  return Object.fromEntries(kept.map((title, c) => {
    const bad = []
    for (let i = 0; i < got.times.length - 1; i += 1) if (!same(got.out[c][i], want(title, got.times[i]))) bad.push([i, got.out[c][i], want(title, got.times[i])])
    return [title, bad.length ? { bad: bad.length, first: bad[0] } : 0]
  }))
}

describe('condHistoryClaims.json — every served call and offset is shown by the capture it names', () => {
  const rows = [...CLAIMS.offsets.map((c) => [`x[${c.k.join(', ')}] ${c.form}`, c]),
    ...Object.entries(CLAIMS.calls).flatMap(([name, list]) => list.map((c) => [
      `${name} (${c.args} args, ${Object.keys(c.in).join(' and ')}, length ${c.lengths})`, { ...c, columns: Object.values(c.in).flat() }]))]
  for (const [name, c] of rows) {
    for (const v of c.versions) {
      it.each(SYMBOLS)(`${name} in Pine v${v} on %s equals TradingView on every bar, in both builds`, (sym) => {
        for (const objectsInRun of [false, true]) {
          const got = mismatches(versioned(c, v), sym, c.columns, objectsInRun)
          expect(got, `${objectsInRun ? 'drawing' : 'value'} build`).toEqual(Object.fromEntries(c.columns.map((t) => [t, 0])))
        }
      }, T)
    }
  }
  it('an offset row names a column for every offset it claims, and no offset is open-ended', () => {
    for (const c of CLAIMS.offsets) {
      const shown = new Set(c.columns.map((t) => Number(t.slice(1))))
      expect(c.k.every((k) => Number.isInteger(k) && shown.has(k)), `${c.form}: ${c.k} against ${c.columns}`).toBe(true)
    }
  })
  it('a claim about a reach back in time lists every length its columns show, and only `any`, `none` or a list is a length', () => {
    for (const [name, list] of Object.entries(CLAIMS.calls)) {
      for (const c of list) {
        if (c.state.startsWith('carry-') || c.state === 'run-when') expect(Array.isArray(c.lengths), name).toBe(true)
        else expect(['any', 'none'], name).toContain(c.lengths)
        for (const v of c.versions) {
          const src = capture(c.capture[v], 'rddt').source.text
          for (const t of Object.values(c.in).flat()) {
            const plot = src.split('\n').find((l) => l.includes(`"${t}_`))
            const held = (plot.match(/plot\((\w+),/) || [])[1]
            const line = held ? src.split('\n').find((l) => new RegExp(`^\\s+${held} := `).test(l)) : plot
            expect(line, `${t} shows ${name}`).toContain(`${name}(`)
            if (Array.isArray(c.lengths)) {
              const call = line.slice(line.indexOf(`${name}(`))
              const n = c.args[0] === 1 ? 1 : Number((call.match(/, (\d+)\)/) || [])[1])
              expect(c.lengths, `${t}: ${name} at ${n}`).toContain(n)
            }
          }
        }
        if (Array.isArray(c.lengths)) {
          const shown = new Set(c.versions.flatMap((v) => Object.values(c.in).flat().map((t) => {
            const src = capture(c.capture[v], 'rddt').source.text.split('\n')
            const plot = src.find((l) => l.includes(`"${t}_`)); const held = (plot.match(/plot\((\w+),/) || [])[1]
            const line = held ? src.find((l) => new RegExp(`^\\s+${held} := `).test(l)) : plot
            return c.args[0] === 1 ? 1 : Number((line.slice(line.indexOf(`${name}(`)).match(/, (\d+)\)/) || [])[1])
          })))
          expect([...shown].sort(), `${name} claims exactly the lengths its columns show`).toEqual(c.lengths.slice().sort())
        }
      }
    }
  })
  // ⭐ ENGINE 133: the captures show the RULE (k bars back, a skipped bar holding the last run's value) at every length they
  // hold, so any length is served by it; a built-in no capture shows is still refused by name.
  const barsBack = (cap, k, of) => {
    const rows = cap.bars.rows
    const runs = rows.map((r) => r[4] > r[1])
    return rows.map((r, i) => {
      if (!runs[i]) return null
      let j = i - k
      while (j >= 0 && !runs[j]) j -= 1
      return j < 0 ? null : of(r[4], rows[j][4])
    })
  }
  const equal = (got, want) => {
    const off = want.map((w, i) => [i, w, got[i]]).filter(([, w, g]) => (w === null ? Number.isFinite(g) : !(Math.abs(g - w) <= 1e-9 * Math.max(1, Math.abs(w)))))
    expect(off.slice(0, 3)).toEqual([])
    expect(want.filter((w) => w !== null).length).toBeGreaterThan(300)
  }
  it('a length no claim lists follows the captured rule, and a built-in no capture shows is refused by name', () => {
    const cap = capture('vw-block-local-deep', 'rddt')
    const src = (call) => ['//@version=6', 'indicator("t", overlay = true)', 'float p = na', 'if close > open', `    p := ${call}`, 'plot(p)'].join('\n')
    for (const [call, k, of] of [['ta.change(close, 11)', 11, (a, b) => a - b], ['ta.mom(close, 3)', 3, (a, b) => a - b],
      ['ta.roc(close, 3)', 3, (a, b) => 100 * (a - b) / b]]) {
      const r = runColumns(src(call), cap, true)
      expect(r.refused, call).toBeUndefined()
      equal(r.out[0], barsBack(cap, k, of))
    }
    // (no reading shows it: TradingView's own formula starts on the chart's second bar, whatever the block does)
    expect(runColumns(src('ta.sar(0.02, 0.02, 0.2)'), cap, true).refused).toBeTruthy()
    expect(runColumns(src('ta.change(close, 12)'), cap, true).refused).toBeUndefined()
  })
  it('an offset between two captured ones follows the same rule: x[11] beside x[12]', () => {
    const cap = capture('vw-block-local-deep', 'rddt')
    const src = (k) => ['//@version=6', 'indicator("t", overlay = true)', 'float p = na', 'if close > open', '    x = close * 2',
      `    p := x[${k}]`, 'plot(p)'].join('\n')
    const r = runColumns(src(11), cap, true)
    expect(r.refused).toBeUndefined()
    equal(r.out[0], barsBack(cap, 11, (_a, b) => 2 * b))
    expect(runColumns(src(12), cap, true).refused).toBeUndefined()
  })
})
