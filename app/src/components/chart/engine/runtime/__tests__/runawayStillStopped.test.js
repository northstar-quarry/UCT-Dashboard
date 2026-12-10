// app/src/components/chart/engine/runtime/__tests__/runawayStillStopped.test.js
//
// ⭐⭐ OWNER RULING 2026-12-10 — `INSTRUCTIONS_PER_BAR` WAS RAISED FROM 200,000 TO 25,000,000.
// The owner overrode standing ruling 1 for this one budget. This rail is the other half of
// that ruling: a RUNAWAY is still stopped, BY NAME, with the shipped DEFAULT_LIMITS (no
// override passed), and well inside the VM's wall clock. Each case names the budget that
// stops it; a runaway that ran to completion, or stopped on WALL_TIME (a clock, not a
// verdict), would turn this red.
import { describe, it, expect } from 'vitest'

import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'
import { DEFAULT_LIMITS } from '../limits.js'

const N = 50
const BARS = Array.from({ length: N }, (_, i) => (
  { t: 1700000000 + i * 86400, o: 99 + i, h: 101 + i, l: 98 + i, c: 100 + i, v: 1000 + i }))
const SERIES = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(BARS.map((b) => b[k])))
const head = '//@version=6\nindicator("t", overlay = true)\n'

// Runs with the SHIPPED limits; returns the RuntimeLimitError's name and the wall time.
function stoppedBy(src) {
  const built = buildRuntimeIr(head + src, { bars: BARS, inputs: {} })
  if (!built.ok) throw new Error(`refused: ${built.refusal.message}`)
  const program = lowerIrProgram(built.ir)
  const t0 = performance.now()
  try {
    execute(program, { bars: N, series: SERIES, columns: program.columns, confirmed: true })
  } catch (e) {
    return { limit: e.limit, ms: performance.now() - t0 }
  }
  return { limit: null, ms: performance.now() - t0 }
}

describe('a runaway is still stopped by name under the raised per-bar budget', () => {
  it('the shipped per-bar budget is the owner\'s 25,000,000', () => {
    expect(DEFAULT_LIMITS.INSTRUCTIONS_PER_BAR).toBe(25000000)
  })

  it('a per-bar runaway (one huge loop on the first bar) meets INSTRUCTIONS_PER_BAR', () => {
    const r = stoppedBy('float s = 0.0\nfor i = 0 to 1000000000\n    s := s + i\nplot(s)\n')
    expect(r.limit).toBe('INSTRUCTIONS_PER_BAR')
    expect(r.ms).toBeLessThan(DEFAULT_LIMITS.WALL_TIME)
  })

  it('a runaway on the last bar only meets INSTRUCTIONS_PER_BAR', () => {
    const r = stoppedBy('float s = 0.0\nif barstate.islast\n    for i = 0 to 1000000000\n        s := s + i\nplot(s)\n')
    expect(r.limit).toBe('INSTRUCTIONS_PER_BAR')
    expect(r.ms).toBeLessThan(DEFAULT_LIMITS.WALL_TIME)
  })

  it('a loop under the per-bar budget on every bar meets the per-run LOOP_ITERATIONS', () => {
    // 200,000 iterations a bar is about 1.2 M instructions, far under 25 M, but 50 bars of it
    // pass the 5 M loop iterations one run may take.
    const r = stoppedBy('float s = 0.0\nfor i = 0 to 200000\n    s := s + 1\nplot(s)\n')
    expect(r.limit).toBe('LOOP_ITERATIONS')
    expect(r.ms).toBeLessThan(DEFAULT_LIMITS.WALL_TIME)
  })

  it('an array grown without bound in one bar meets ARRAY_ELEMENTS', () => {
    const r = stoppedBy('var a = array.new_float(0)\nif barstate.islast\n    for i = 0 to 1000000\n        array.push(a, i)\nplot(array.size(a))\n')
    expect(r.limit).toBe('ARRAY_ELEMENTS')
    expect(r.ms).toBeLessThan(DEFAULT_LIMITS.WALL_TIME)
  })

  it('CONTROL: a bounded script under every budget runs to the end', () => {
    const r = stoppedBy('float s = 0.0\nfor i = 0 to 1000\n    s := s + i\nplot(s)\n')
    expect(r.limit).toBe(null)
  })
})
