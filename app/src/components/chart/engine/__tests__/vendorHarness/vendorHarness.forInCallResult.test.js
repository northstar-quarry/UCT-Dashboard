// (2026-12-18, engine 116) `for … in` OVER A CALL'S RESULT, ON THE RUNTIME LANE.
//
// Capture vw-forin-call-result (NYSE:RDDT and AMEX:SPY 1D, 2026-12-18): F01 / F02 walk the pairs a function hands back
// (`for [i, v] in f(xs)`), F03 is the same sum through a name (the control), F05 changes ANOTHER list in the walk. The
// lane read only a name or `<family>.all` after `in` (`runtime:loop`), and could not type a function whose body holds a
// `for i = a to b` loop. Every row MATCHES TradingView now.
// ⛔ vw-forin-call-slice-arg (a method chain over `array.slice` as the argument) is NOT served: the lane holds a slice
// as a copy and refuses the next write to the sliced array. It stays INCONCLUSIVE by that name, never drawn wrong.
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

const H = path.resolve(process.cwd(), '../tests/fixtures/vendor/harness')
/** The flag NAMES are read off their gate modules, never typed (the corpus test's rule). */
const flagOf = (rel) => (fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8')
  .match(/source\.(VITE_[A-Z0-9_]+)\s*===\s*'1'/) || [])[1]
vi.stubEnv(flagOf('src/components/chart/engine/objectsOnlyPaneGate.js'), '1')
vi.stubEnv(flagOf('src/components/chart/engine/runtimePaneGate.js'), '1')

describe('vw-forin-call-result: a walk over the list a function hands back', () => {
  for (const s of ['rddt', 'spy']) {
    it(`${s}: every row MATCHES, drawn by the runtime lane`, () => {
      __permitRuntimePaneForTests(); __allowEveryRuntimeScriptForTests()
      const { capture } = loadCapture(path.join(H, `vw-forin-call-result-${s}-1d-2026-12-18.json`))
      const ours = runOurSide(capture)
      expect(ours.ok, ours.refusal).toBe(true)
      const g = compareCapture(capture, ours)
      expect(g.plots.map((p) => [p.title, p.verdict])).toEqual([
        ['A00_bar_index_CONTROL', 'MATCH'], ['F01_sum_over_call_result', 'MATCH'], ['F02_pairs_walked', 'MATCH'],
        ['F03_sum_over_named_list', 'MATCH'], ['F05_other_list_changed_in_the_walk', 'MATCH']])
      expect(g.verdict).toBe('MATCH')
    }, 180000)
  }

  const BARS = Array.from({ length: 30 }, (_, i) => ({ t: 1700000000 + i * 86400, o: 10 + i, h: 12 + i, l: 9 + i, c: 11 + i, v: 1000 }))
  const build = (body) => buildRuntimeIr(`//@version=6\nindicator("t")\nvar array<float> xs = array.new<float>()\nxs.push(close)\nfloat s = 0.0\n${body}\nplot(s)\n`,
    { bars: BARS, inputs: {}, pane: true, tf: 'D', basePeriod: 'D', objectTrees: [] })
  it('⛔ what is walked is a name, `<family>.all` or a CALL: any other expression is still refused by name', () => {
    expect(build('for v in xs\n    s += v').ok).toBe(true)                                   // CONTROL: a name
    expect(build('for v in xs.copy()\n    s += v').ok).toBe(true)                            // a call (a method form is one)
    const r = build('for v in (close > open ? xs : xs)\n    s += v')
    expect(r.ok).toBe(false)
    expect(r.refusal.guard).toBe('runtime:loop')
    expect(r.refusal.message).toMatch(/not a name, `<family>\.all` or a call/)
  })
})
