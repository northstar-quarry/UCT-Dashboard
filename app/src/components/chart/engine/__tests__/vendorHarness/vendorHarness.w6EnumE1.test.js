// app/src/components/chart/engine/__tests__/vendorHarness/vendorHarness.w6EnumE1.test.js
//
// ⭐⭐ W6-E1 — ENUM VALUES THE CAPTURE SETTLES (vw-w6-enum-spy-1d-2026-11-16, AMEX:SPY 1D, 8,508 bars), graded on
// every bar as production runs the script (runtime pane on):
//   T01 `str.tostring(E.b)` with `b = "Bee"` is the TITLE (length 3); T02 `str.tostring(E.a)` untitled is the field
//   NAME (length 1); N01 `na(m)` of `E m = na` is true; N02 it equals no field; N03 a `switch` on it takes the default
//   arm; N04 its `str.tostring` has length 0; I01 `input.enum`'s default is its default field.
// ⛔ K01 (an enum as a `map` key) is not built on this lane and stays refused by name: graded without its lines.
import { describe, it, expect, vi, beforeAll } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { loadCapture, HARNESS_DIR } from './harness'
import { runOurSide } from './ourSide'
import { __permitRuntimePaneForTests } from '../../runtimePaneGate'
import { __allowEveryRuntimeScriptForTests } from '../../runtimeKill'

const ROWS = ['A00', 'T01', 'T02', 'N01', 'N02', 'N03', 'N04', 'I01']

describe('W6-E1 — an enum value as TradingView answers it, every bar', () => {
  beforeAll(() => {
    const flagOf = (rel) => (fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8')
      .match(/source\.(VITE_[A-Z0-9_]+)\s*===\s*'1'/) || [])[1]
    vi.stubEnv(flagOf('src/components/chart/engine/objectsOnlyPaneGate.js'), '1')
    vi.stubEnv(flagOf('src/components/chart/engine/runtimePaneGate.js'), '1')
    __permitRuntimePaneForTests()
    __allowEveryRuntimeScriptForTests()
  })
  it('rows A00-I01 equal the vendor on every bar (K01 removed)', () => {
    const cap = loadCapture(path.join(HARNESS_DIR, 'vw-w6-enum-spy-1d-2026-11-16.json')).capture
    const text = cap.source.text.split('\n').filter((l) => !/\bmp\b/.test(l)).join('\n')
    expect(text).not.toMatch(/map\.new/)
    const ours = runOurSide({ ...cap, source: { ...cap.source, text } })
    expect(ours.ok, JSON.stringify(ours.refusal)).toBe(true)
    const pv = cap.plotValues
    for (const row of ROWS) {
      const vp = cap.study.plots.find((p) => String(p.title).startsWith(row))
      const k = pv.fields.indexOf(vp.id)
      const vendor = pv.rows.map((r) => r[k])
      const op = ours.plots.find((p) => String(p.title).startsWith(row))
      expect(op, row).toBeTruthy()
      expect(op.missingReason || null, row).toBe(null)
      let compared = 0
      const byTime = new Map(pv.rows.map((r, i) => [r[0], vendor[i]]))
      cap.bars.rows.forEach((b, i) => {
        if (!byTime.has(b[0])) return
        const v = byTime.get(b[0])
        const o = op.column ? op.column[i] : undefined
        compared += 1
        expect(o, `${row} bar ${i}`).toBe(v)
      })
      expect(compared, row).toBeGreaterThan(8000)
    }
  }, 300000)
})
