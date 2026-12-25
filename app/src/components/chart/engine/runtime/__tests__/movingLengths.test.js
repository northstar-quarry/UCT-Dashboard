// app/src/components/chart/engine/runtime/__tests__/movingLengths.test.js
//
// ⭐⭐ ENGINE 152 — `ta.alma`, `ta.wpr` AND `ta.bbw` OVER A LENGTH THAT CHANGES FROM BAR TO BAR (`hist-check-460`, NYSE:RDDT 1D from its first
// bar, 693 bars), beside the averages chosen through a function and the anchored VWAP of the same script. Each plot is asked on its own, with
// every line of the capture's script that stands above it.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { computeRuntimeColumns } from '../runtimeColumns.js'

const CAP = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), '..', 'tests/fixtures/vendor/harness/hist-check-460-rddt-1d-2026-12-24.json'), 'utf8'))
const LINES = CAP.source.text.split('\n')
const BARS = CAP.bars.rows.map(([t, o, h, l, c, v]) => ({ t: new Date(t * 1000).toISOString().slice(0, 10), o, h, l, c, v }))
const saidOf = (title) => {
  const at = CAP.plotValues.fields.indexOf(CAP.study.plots.find((p) => p.title === title).id)
  return CAP.plotValues.rows.map((r) => r[at])
}
const askedAlone = (title) => {
  const k = LINES.findIndex((l) => l.startsWith('plot(') && l.endsWith(`, "${title}")`))
  const source = [...LINES.slice(0, k).filter((l) => !l.startsWith('plot(')), LINES[k]].join('\n')
  return computeRuntimeColumns({ id: 'p', meta: { runtimeHistory: 'listing' }, compute: { kind: 'runtime', fn: 'runtime:p', outputs: { a: 0 }, source } }, BARS,
    { tf: 'D', historyFromListing: true, newestBarIsForming: false, symbol: { ticker: 'RDDT', exchange: 'NYSE', firstTradeDate: '1990-01-01' } }).a
}

describe('hist-check-460, every bar', () => {
  it.each(['A1', 'A2', 'A3', 'A4', 'A5', 'B1', 'B4', 'B5', 'C1', 'C2', 'C3', 'C4', 'D1', 'D2', 'D3', 'D4'])('%s', (title) => {
    const got = askedAlone(title)
    const said = saidOf(title)
    expect(got.length).toBe(said.length)
    let compared = 0
    said.forEach((want, i) => {
      if (want === null) { expect(Number.isFinite(got[i]), `bar ${i}: ${got[i]} for na`).toBe(false); return }
      compared += 1
      expect(Math.abs(got[i] - want), `bar ${i}: ${got[i]} for ${want}`).toBeLessThanOrEqual(1e-9 * Math.max(1, Math.abs(want)))
    })
    expect(compared).toBeGreaterThan(600)
  })
})
