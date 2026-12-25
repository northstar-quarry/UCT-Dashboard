// app/src/components/chart/engine/runtime/__tests__/engine150.vendor.test.js
//
// ENGINE 150 — the TradingView readings its rules were written from, replayed bar by bar: every column of every
// capture, on the capture's own bars.
import { describe, expect, it } from 'vitest'

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'

const DIR = resolve(__dirname, '../../../../../../../tests/fixtures/vendor/harness')
const READINGS = [
  // v2: a name read before its own line is what it was that many bars back
  ['hist-check-290-crcl-1d-2026-12-23', 391],
  // the setters handed a point: a point by index, by time, of now, and one that lacks the coordinate the drawing is placed by
  ['hist-check-399-rddt-1d-2026-12-24', 693],
  ['hist-check-416-rddt-1d-2026-12-24', 693],
  // functions whose arguments are named; `ta.alma` with its centre rounded down; `time(na)`
  ['hist-check-417-rddt-1d-2026-12-24', 693],
  ['hist-check-418-rddt-1d-2026-12-24', 693],
]

const replay = (id, sourceOf = (text) => text) => {
  const d = JSON.parse(readFileSync(resolve(DIR, `${id}.json`), 'utf8'))
  const bars = d.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
  const interpretOpts = { tf: 'D', newestBarIsForming: false }
  const opts = { bars, inputs: {}, pane: true, objectsInRun: true, basePeriod: 'D', newestBarIsForming: false, historyFromListing: true, interpretOpts, symbol: { ticker: d.symbol.name, exchange: 'NYSE' } }
  const built = buildRuntimeIr(sourceOf(d.source.text), opts)
  expect(built.ok, built.ok ? '' : `${built.refusal.guard}: ${built.refusal.message}`).toBe(true)
  const program = lowerIrProgram(built.ir, { historyFromListing: true })
  const series = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(bars, (b) => b[k]))
  const out = execute(program, { bars: bars.length, series, columns: program.columns, confirmed: true, barTimes: bars.map((b) => b.t), historyWindowBars: 5000, historyFromListing: true })
  return { d, bars, outputs: out.outputs, live: out.objects ? out.objects.finish().live : [] }
}

describe('TradingView readings, replayed', () => {
  it.each(READINGS)('%s: every column on every bar', (id, n) => {
    const { d, bars, outputs } = replay(id)
    const at = new Map(bars.map((b, i) => [b.t, i]))
    expect(d.plotValues.rows).toHaveLength(n)
    const wrong = []
    d.study.plots.forEach((p, k) => {
      for (const row of d.plotValues.rows) {
        const ours = outputs[k][at.get(row[0])]
        const theirs = row[k + 1]
        const same = theirs === null ? Number.isNaN(ours) : Math.abs(ours - theirs) <= 1e-9 * Math.max(1, Math.abs(theirs))
        if (!same) wrong.push([p.title, at.get(row[0]), theirs, ours])
      }
    })
    expect(wrong.slice(0, 5)).toEqual([])
  })
})

describe('the drawings TradingView still held at the end', () => {
  it.each(['399', '416'])('hist-check-%s: as many of each', (n) => {
    const { d, live } = replay(`hist-check-${n}-rddt-1d-2026-12-24`)
    const ours = (family) => live.filter((o) => o.family === family).length
    expect([ours('line'), ours('label'), ours('box')]).toEqual([d.objects.counts.lines, d.objects.counts.labels, d.objects.counts.boxes])
  })
})
