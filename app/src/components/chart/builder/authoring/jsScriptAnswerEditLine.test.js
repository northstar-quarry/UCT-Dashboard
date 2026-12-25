import { describe, it, expect } from 'vitest'
import { settleJs, RUNS_NEW, RUNS_EDITED } from './jsScriptAnswer'

// (2026-12-25) the line under a build that runs: "nothing was added yet" is said of a first build only, never of an edit
const closes = [10, 11, 12, 13, 14, 15, 14, 13, 16, 17]
const CHART = { bars: closes.map((c, i) => ({ t: Date.UTC(2026, 0, 5 + i), o: c, h: c + 1, l: c - 1, c, v: 1000 })), ctx: {} }
const SRC = (n) => `indicator({ name: 'Average', pane: 'price', inputs: { n: { type: 'int', default: ${n}, label: 'Length' } },
  outputs: { a: { type: 'line', label: 'Average', color: '#2962ff' } }, compute(bar) { return { a: bar.ta.sma('close', bar.input.n) } } })`
const answer = (source) => ({ ok: true, turn: 'js', reply: 'A blue average.', script: { name: 'Average', source, data: [], round: 0 } })

describe('the line under a build that runs', () => {
  it('⭐ a first build: runs here, nothing added yet', async () => {
    const r = await settleJs(answer(SRC(3)), async () => null, { chart: CHART })
    expect(r.entry.lines[0]).toBe(RUNS_NEW)
    expect(RUNS_NEW).toMatch(/nothing was added yet/)
  })

  it('⭐ an edit: runs here, with no word that nothing was added', async () => {
    const r = await settleJs(answer(SRC(5)), async () => null, { chart: CHART, prior: SRC(3) })
    expect(r.entry.lines[0]).toBe(RUNS_EDITED)
    expect(r.entry.lines.join(' ')).not.toMatch(/nothing was added/)
  })
})
