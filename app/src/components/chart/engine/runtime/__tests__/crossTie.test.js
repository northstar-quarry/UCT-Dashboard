// app/src/components/chart/engine/runtime/__tests__/crossTie.test.js
//
// ─── `ta.cross` FIRES WHEN THE SIDE CHANGES, AND A TIE IS NOT A SIDE ───
//
// ⚰️ LIVE FAULT (2026-12-12): `ta.cross` was `crossover or crossunder`, which also fires when a pair leaves a tie on the side it
// came from. Graded on our probe `vw-cross-whole` (Pine v4, v5, v6; NYSE:RDDT 685 and AMEX:SPY 8,526 daily bars from the
// listing) over five pairs where ties are common, on the column route and as a run-lane step.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'

const DIR = path.resolve(process.cwd(), '..', 'tests/fixtures/vendor/cross-tie')
const T = 240000
const load = (v, sym) => JSON.parse(fs.readFileSync(path.join(DIR, fs.readdirSync(DIR).find((f) => f.startsWith(`vw-cross-whole-v${v}-${sym}-`))), 'utf8'))
const barsOf = (cap) => cap.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v: v == null ? 0 : v }))
function outputs(source, bars) {
  const b = buildRuntimeIr(source, { bars, inputs: {}, objectTrees: [], tf: 'D', basePeriod: 'D' })
  if (!b.ok) throw new Error(`${b.refusal.guard}: ${b.refusal.message} (line ${b.refusal.line})`)
  const p = lowerIrProgram(b.ir, { historyFromListing: true })
  const series = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(bars.map((x) => x[k])))
  const r = execute(p, { bars: bars.length, series, columns: p.columns, confirmed: true, barTimes: bars.map((x) => x.t) })
  return { out: r.outputs.map((o) => Array.from(o)), kernels: (b.ir.carried2 || []).map((c) => c.fn) }
}
/** The probe's lines up to its plots, then one plot per pair. `step`: the pair goes through a `var`, so the run steps it. */
function pairsOf(cap, v, step) {
  const lines = cap.source.text.split('\n')
  const pre = lines.filter((l) => l.trim() && !/^\/\/(?!@)/.test(l) && !/^plot\(/.test(l))
    // a bare running total is refused as a column (`pine:function`), so the probe's `s = cum(x)` is written as the total it is
    .flatMap((l) => { const m = l.match(/^s = (?:ta\.)?cum\((.*)\)$/); return m ? ['var float s = 0.0', `s := s + (${m[1]})`] : [l] })
  const calls = lines.filter((l) => /^plot\(.*"C\d\d_cross"/.test(l)).map((l) => l.match(/^plot\((?:ta\.)?cross\((.*)\) \? 1 : 0, "C/)[1])
  const t = v > 4 ? 'ta.' : ''
  const split = (a) => { let d = 0; for (let i = 0; i < a.length; i += 1) { if (a[i] === '(') d += 1; else if (a[i] === ')') d -= 1; else if (a[i] === ',' && d === 0) return [a.slice(0, i), a.slice(i + 1).trim()] } return null }
  const body = calls.flatMap((a, i) => {
    const [x, y] = split(a)
    return step ? [`var float x${i} = 0.0`, `x${i} := ${x}`, `plot(${t}cross(x${i}, ${y}) ? 1 : 0)`] : [`plot(${t}cross(${x}, ${y}) ? 1 : 0)`]
  })
  return [...pre, ...body].join('\n')
}
const vendor = (cap, title) => {
  const titles = [...cap.source.text.matchAll(/^plot\(.*"([A-Z]\d\d)_[^"]*"\)/gm)].map((m) => m[1])
  const at = new Map(cap.plotValues.rows.map((r) => [r[0], r[titles.indexOf(title) + 1]]))
  return cap.bars.rows.map((r) => at.get(r[0]) || 0)
}

describe('ta.cross equals TradingView on every bar', () => {
  for (const v of [6, 5, 4]) {
    it.each(['rddt', 'spy'])(`Pine v${v}, %s: five whole-number pairs, as a column and as a step`, (sym) => {
      const cap = load(v, sym)
      const bars = barsOf(cap)
      for (const step of [false, true]) {
        const { out, kernels } = outputs(pairsOf(cap, v, step), bars)
        expect(kernels.filter((k) => k === 'crossAny').length, 'pairs the run steps').toBe(step ? 5 : 1)   // the running total always steps
        out.forEach((col, i) => {
          const want = vendor(cap, `C0${i + 1}`)
          const bad = []
          for (let j = 0; j < bars.length - 1; j += 1) if ((Number.isNaN(col[j]) ? 0 : col[j]) !== want[j]) bad.push(j)
          expect(bad, `pair ${i + 1}, ${step ? 'step' : 'column'}`).toEqual([])
        })
      }
    }, T)
  }
  it('CONTROL: crossover or crossunder, the old rule, is not what TradingView draws', () => {
    const cap = load(6, 'spy')
    const want = vendor(cap, 'C02'); const over = vendor(cap, 'O02'); const under = vendor(cap, 'U02')
    expect(want.filter((w, i) => w !== Math.max(over[i], under[i])).length).toBe(594)
  })
})
