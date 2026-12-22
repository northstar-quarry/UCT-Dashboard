// ⭐⭐ (2026-12-21) A DRAWING-ONLY PINE SCRIPT, WITH NO PLOT AT ALL, PASSES THE SELF-CHECK AND IS COUNTED AS DRAWN.
// Rule 11 of `api/services/pine_authoring.py` no longer asks the model for a transparent helper plot beside a drawing:
// this is the self-check's half of the fact it rests on (the member pane's half is
// `supportLoop/invisiblePlotCarriesDrawings.test.js`, its NO_PLOT case). Synthetic scripts, synthetic bars.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { answer } from './doorVerifyDrawings.js'

const FLAG = fs.readFileSync(path.resolve(process.cwd(), 'src/components/chart/engine/objectsOnlyPaneGate.js'), 'utf8')
  .match(/(VITE_[A-Z0-9_]+)\s*===\s*'1'/)[1]
const BARS = Array.from({ length: 300 }, (_, i) => ({ t: new Date(Date.UTC(2024, 0, 2) + i * 86400000).toISOString().slice(0, 10),
  o: 100 + i, h: 102 + i + (i % 7), l: 98 + i - (i % 5), c: 101 + i, v: 1e6 }))
const REQ = { lane: 'pine', bars: BARS, sym: 'AAPL', tf: 'D', chartExchange: 'NASDAQ', cut: 0 }
const HEAD = '//@version=5\nindicator("t", overlay=true)\nn = input.int(20, "Bars")\nhi = ta.highest(high, n)\nlo = ta.lowest(low, n)\n'
const SCRIPTS = {
  label: `${HEAD}if barstate.islast\n    label.new(bar_index, hi, "High " + str.tostring(hi))\n`,
  line: `${HEAD}var line l = na\nif barstate.islast\n    line.delete(l)\n    l := line.new(bar_index - n + 1, hi, bar_index, hi, color=color.red)\n`,
  box: `${HEAD}var box b = na\nif barstate.islast\n    box.delete(b)\n    b := box.new(bar_index - n + 1, hi, bar_index, lo, border_color=color.blue)\n`,
  table: `${HEAD}var table t = table.new(position.top_right, 1, 1)\nif barstate.islast\n    table.cell(t, 0, 0, str.tostring(hi))\n`,
}
const visible = (a) => Object.values((a.meta && a.meta.outputs) || {}).filter((o) => !o.hidden)

beforeEach(() => { vi.stubEnv(FLAG, '1') })
afterEach(() => { vi.unstubAllEnvs() })

describe('a drawing-only Pine script with no plot', () => {
  for (const [family, source] of Object.entries(SCRIPTS)) {
    it(`${family}: the check runs it, counts its ${family} as drawn, and offers no plot of its own`, () => {
      expect(source).not.toMatch(/\bplot\s*\(/)
      const a = answer({ ...REQ, source })
      expect(a.ok, JSON.stringify(a).slice(0, 400)).toBe(true)
      expect(a.drawings && a.drawings.live && a.drawings.live[family], JSON.stringify(a.drawings)).toBe(1)
      expect(a.drawings.lost || null).toBeNull()
      expect(visible(a)).toEqual([])                       // nothing drawn as a line: no "(not drawn)" row to show
    })
  }

  it('CONTROL: the old form, a transparent helper plot beside the same box, still runs and draws the box', () => {
    const a = answer({ ...REQ, source: `${SCRIPTS.box}plot(hi, "Range high", color=color.new(color.gray, 100))\n` })
    expect(a.ok, JSON.stringify(a).slice(0, 400)).toBe(true)
    expect(a.drawings.live.box).toBe(1)
  })

  it('CONTROL: with the objects-only lane off, the same script is not run as drawn (the rule rests on the flag)', () => {
    vi.stubEnv(FLAG, '')
    const a = answer({ ...REQ, source: SCRIPTS.box })
    expect(a.ok === true && a.drawings && a.drawings.live && a.drawings.live.box === 1).toBe(false)
  })
})
