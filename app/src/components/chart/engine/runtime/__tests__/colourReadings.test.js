// app/src/components/chart/engine/runtime/__tests__/colourReadings.test.js
//
// Colours, as TradingView computed them on RDDT 1D (`hist-check-100` v6, `hist-check-101` v3): what a `na` colour or a `na`
// transparency makes, a colour carried by `fixnan` and by a weekly request, one handed on by a function, a tuple and a `switch`,
// and a v3 name born `na`. Colours are read back as numbers (r + 1000 g + 1000000 b), so every bar is compared.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { paste, openDoor, closeDoor } from './memberDoorRun.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../../../..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const reading = (n) => {
  const cap = JSON.parse(read(`tests/fixtures/vendor/harness/hist-check-${n}-rddt-1d-2026-12-23.json`))
  const bars = cap.bars.rows.map(([t, o, h, l, c, v]) => ({ t: new Date(t * 1000).toISOString().slice(0, 10), o, h, l, c, v }))
  const lines = cap.study.plots.map((p, k) => ({ ...p, values: cap.plotValues.rows.map((r) => r[k + 1]) }))
  return { cap, bars, lines, source: read(`tools/visual_conformance/probes/hist-check-${n}.pine`) }
}
const same = (mine, theirs) => (theirs === null || Number.isNaN(theirs) ? Number.isNaN(mine) || mine === null : Math.abs(mine - theirs) < 1e-6)

beforeAll(openDoor)
afterAll(closeDoor)

describe('colours read back as numbers', () => {
  for (const n of [100, 101]) {
    const { bars, lines, source, cap } = reading(n)
    it(`hist-check-${n}: every plotted value on every bar`, () => {
      const r = paste(source, { bars })
      expect(r.ok, r.reason).toBe(true)
      expect(r.errors).toEqual({})
      const wrong = []
      lines.filter((p) => p.type === 'line').forEach((p, k) => {
        expect(r.plots[k].length).toBe(p.values.length)
        const off = p.values.map((v, i) => (same(r.plots[k][i], v) ? null : `${p.title}@${i}: ${r.plots[k][i]} for ${v}`)).filter(Boolean)
        if (off.length) wrong.push(`${off.length} of ${p.title}: ${off.slice(0, 3).join(', ')} … ${off.slice(-1)}`)
      })
      expect(wrong).toEqual([])
      expect(cap.bars.count).toBeGreaterThan(600)
    })
  }
})
