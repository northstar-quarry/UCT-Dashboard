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

const DIR = process.env.COND_CLAIMS_CAPTURES || path.resolve(process.cwd(), '..', 'tests/fixtures/vendor/harness')
const SYMBOLS = ['rddt', 'spy']
const T = 240000
const nn = (y) => (y == null || Number.isNaN(y) ? null : y)
const same = (a, b) => (a === null || b === null ? a === b : Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b)))
const versioned = (c, v) => (c.capture === 'vw-cond-builtins' ? `${c.capture}-v${v}` : c.capture)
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
  let lines = source.split(/\r?\n/).filter((l) => l.trim() && !/^\s*\/\//.test(l))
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
  const rows = [...CLAIMS.offsets.map((c) => [`x[${c.k.join(', ')}] ${c.form}`, c]), ...Object.entries(CLAIMS.calls)]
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
  it('the offset between two captured ones is still refused: x[4] is not a claim', () => {
    const cap = capture('vw-block-local-deep', 'rddt')
    const src = (k) => ['//@version=6', 'indicator("t", overlay = true)', 'float p = na', 'if close > open', '    x = close * 2',
      `    p := x[${k}]`, 'plot(p)'].join('\n')
    expect(runColumns(src(4), cap, true).refused).toContain('runtime:conditional-history')
    expect(runColumns(src(5), cap, true).refused).toBeUndefined()
  })
})
