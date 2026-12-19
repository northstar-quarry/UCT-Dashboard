// (2026-12-18, engine 117) A LINE OR A BOX MADE IN THE ELSE ARM OF `?:`, AT THE ROOT AND INSIDE A FUNCTION BODY.
//
// Capture vw-else-arm-draw-objects (NYSE:RDDT and AMEX:SPY 1D, 2026-12-18): `l1 = down ? na : line.new(…)`,
// `b2 = down ? na : box.new(…)` at the root, and a label and a line made the same way inside `f3()` / `f4()`. TradingView
// makes each on the UP bars only. The runtime lane served the THEN arm (label, line, box) and the ELSE arm for a label,
// each as the whole value of a ROOT declaration, and refused the rest (`runtime:object-op`).
import { describe, it, expect, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { loadCapture } from './harness'
import { runOurSide } from './ourSide'
import { compareCapture } from '../../../../../../../tools/vendor_harness/compare.mjs'
import { __permitRuntimePaneForTests } from '../../runtimePaneGate'
import { __allowEveryRuntimeScriptForTests } from '../../runtimeKill'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'

const flagOf = (rel) => (fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8')
  .match(/source\.(VITE_[A-Z0-9_]+)\s*===\s*'1'/) || [])[1]
vi.stubEnv(flagOf('src/components/chart/engine/objectsOnlyPaneGate.js'), '1')
vi.stubEnv(flagOf('src/components/chart/engine/runtimePaneGate.js'), '1')
const H = path.resolve(process.cwd(), '../tests/fixtures/vendor/harness')

describe('vw-else-arm-draw-objects: a drawing in the ELSE arm is made only when that arm is taken', () => {
  for (const s of ['rddt', 'spy']) {
    it(`${s}: plots and drawings MATCH, and there is one box per up bar`, () => {
      __permitRuntimePaneForTests(); __allowEveryRuntimeScriptForTests()
      const { capture } = loadCapture(path.join(H, `vw-else-arm-draw-objects-${s}-1d-2026-12-18.json`))
      const up = capture.bars.rows.filter((b) => !(b[4] < b[1])).length
      // TradingView's own count is the up bars (RDDT: 329 of 690); past its cap of about 500 it keeps the newest (SPY)
      if (up < 500) { expect(capture.objects.counts.boxes).toBe(up); expect(capture.objects.counts.labels).toBe(up) }
      else expect(capture.objects.counts.boxes).toBeGreaterThanOrEqual(500)
      const ours = runOurSide(capture)
      expect(ours.ok, ours.refusal).toBe(true)
      const g = compareCapture(capture, ours)
      expect(g.plots.map((p) => [p.title, p.verdict])).toEqual([['A00_bar_index_CONTROL', 'MATCH'], ['E05_root_line_is_na', 'MATCH']])
      expect(g.objects.verdict).toBe('MATCH')
      expect(g.verdict).toBe('MATCH')
    }, 180000)
  }

  const BARS = Array.from({ length: 30 }, (_, i) => ({ t: 1700000000 + i * 86400, o: 10 + i, h: 12 + i, l: 9 + i, c: 11 + (i % 2 ? -3 : 1) + i, v: 1000 }))
  const build = (body) => buildRuntimeIr(`//@version=6\nindicator("t", overlay = true)\ndown = close < open\n${body}\nplot(close)\n`,
    { bars: BARS, inputs: {}, pane: true, tf: 'D', basePeriod: 'D', objectsInRun: true })
  it('⛔ what is still refused by name: an arm whose arguments keep history, and a family no capture shows', () => {
    expect(build('l = down ? na : line.new(bar_index, low, bar_index, high)').ok).toBe(true)                // CONTROL
    const hist = build('l = down ? na : line.new(bar_index, ta.sma(close, 5), bar_index, high)')
    expect(hist.ok).toBe(false)
    const fill = build('a = line.new(bar_index, low, bar_index, high)\nb = line.new(bar_index, open, bar_index, close)\nf = down ? na : linefill.new(a, b, color.red)')
    expect(fill.ok).toBe(false)
    expect(fill.refusal.guard).toBe('runtime:object-op')
  })
})
