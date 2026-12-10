// app/src/components/chart/engine/runtime/__tests__/runtimeInputsPick.test.js
//
// ⭐⭐ PICK ON THE CHART (2026-12-10) — `input.time(…, confirm = true)` / `input.price(…, confirm = true)`.
//
// Captured (docs/pine/evidence/2026-12-10-ruling-0927-c45-captures/EVIDENCE.md, Q-D5): TradingView
// creates NO study when such a script is added; it waits for the member to pick, and never runs on
// the author's default. So: the setting carries no default (`pick`), a run with bars and no picked
// value refuses `runtime:awaiting-pick`, and a picked value runs, even one equal to the default.
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { lexPine, parseWholeExpression } from '../../ast/pine.js'
import { validateDefinition } from '../../defSchema'
import { memberPaneDefinition } from '../../../builder/memberPane/memberPaneDefinition'
import * as registry from '../../nativeRegistry'
import {
  pickOf, runtimeInputSpecsOf, runtimeInputValues, awaitingPickOf, awaitingPickSentence,
} from '../runtimeInputs'
import { computeRuntimeColumns, resetRuntimeSessions, resetRuntimeLedgers, probeRuntimeProgram } from '../runtimeColumns'

beforeEach(() => { resetRuntimeSessions(); resetRuntimeLedgers() })

const T = 'timestamp("18 May 2022 00:00 +0000")'
const MS = Date.UTC(2022, 4, 18)
const call = (text) => parseWholeExpression(lexPine(text).tokens)

describe('pickOf — which value the member picks on the chart', () => {
  it.each([
    ['v5 named time', `input.time(${T}, "Pick", confirm = true)`, 'time'],
    ['v5 positional time', `input.time(${T}, "Pick", "", "", "", true)`, 'time'],
    ['v6 named price', 'input.price(100.5, "Level", confirm = true)', 'price'],
    ['v5 positional price', 'input.price(100.5, "Level", "", "", "", true)', 'price'],
    ['v4 named time', `input(${T}, "Pick", type = input.time, confirm = true)`, 'time'],
    ['v4 positional time', `input(${T}, "Pick", input.time, 0, 0, true)`, 'time'],
    ['v4 named price', 'input(100.5, "Level", type = input.price, confirm = true)', 'price'],
    ['v4 positional price', 'input(100.5, "Level", input.price, 0, 0, true)', 'price'],
  ])('%s → %s', (_l, text, want) => {
    expect(pickOf(call(text))).toBe(want)
  })
  it.each([
    ['confirm = false', `input.time(${T}, "Pick", confirm = false)`],
    ['positional false', `input.time(${T}, "Pick", "", "", "", false)`],
    ['no confirm', `input.time(${T}, "Pick")`],
    ['price, no confirm', 'input.price(100.5, "Level")'],
    ['another kind with confirm', 'input.int(3, "N", confirm = true)'],
    ['v4 int with confirm', 'input(3, "N", input.integer, 0, 10, true)'],
  ])('%s → null', (_l, text) => {
    expect(pickOf(call(text))).toBe(null)
  })
})

const SRC = `//@version=5
indicator("pick")
t = input.time(${T}, "Start", confirm = true)
p = input.price(100.5, "Level", confirm = true)
n = input.int(3, "N")
plot(t / 86400000.0, "a")
plot(p, "b")
`

describe('the settings: a pick input has a kind, a title and NO default', () => {
  it('specs in source order, pick carried, no default key', () => {
    const { specs, skipped } = runtimeInputSpecsOf(SRC)
    expect(skipped).toEqual([])
    expect(specs[0]).toEqual({ key: 't', type: 'time', label: 'Start', pick: 'time' })
    expect(specs[1]).toEqual({ key: 'p', type: 'float', label: 'Level', pick: 'price' })
    expect('default' in specs[0]).toBe(false)
    expect('default' in specs[1]).toBe(false)
    expect(specs[2]).toMatchObject({ key: 'n', type: 'int', default: 3 })
  })
  it('a confirm = false time input keeps its default and no pick', () => {
    const { specs } = runtimeInputSpecsOf(`//@version=5\nindicator("x")\nt = input.time(${T}, "S", confirm = false)\nplot(t)\n`)
    expect(specs[0]).toEqual({ key: 't', type: 'time', default: MS, label: 'S' })
  })
})

const doc = (src = SRC, inputs = runtimeInputSpecsOf(src).specs) => ({
  schemaVersion: 1, id: 'u_pick', version: 1, meta: { name: 'Pick', runtimeHistory: 'listing' }, inputs,
  placement: { target: 'pane' },
  compute: { kind: 'runtime', rev: 1, fn: 'runtime:pick', outputs: { a: 0, b: 1 }, source: src },
  plots: [{ key: 'a', style: 'line' }, { key: 'b', style: 'line' }],
})

describe('runtimeInputValues / awaitingPickOf', () => {
  it('a picked value is handed even when it equals the author default', () => {
    const d = doc()
    expect(runtimeInputValues(d, { t: MS, p: 100.5, n: 3 })).toEqual({ t: MS, p: 100.5 })
    // a hand-authored pick that carries a default still hands the picked value equal to it
    const withDefault = { inputs: [{ key: 't', type: 'time', pick: 'time', default: MS }, { key: 'n', type: 'int', default: 3 }] }
    expect(runtimeInputValues(withDefault, { t: MS, n: 3 })).toEqual({ t: MS })
  })
  it('the first unpicked input in source order is the one awaited', () => {
    const d = doc()
    expect(awaitingPickOf(d, {})).toEqual({ key: 't', kind: 'time', label: 'Start' })
    expect(awaitingPickOf(d, { t: MS })).toEqual({ key: 'p', kind: 'price', label: 'Level' })
    expect(awaitingPickOf(d, { t: MS, p: 101 })).toBe(null)
    // a value the input does not take is no pick
    expect(awaitingPickOf(d, { t: 1.5, p: 101 })).toMatchObject({ key: 't' })
    expect(awaitingPickOf(d, { t: MS, p: 'x' })).toMatchObject({ key: 'p' })
  })
  it('the sentence names the title', () => {
    expect(awaitingPickSentence('Start')).toBe('Waiting for you to set Start on the chart.')
  })
})

describe('defSchema: only a pick input may omit its default', () => {
  it('the minted document validates', () => {
    expect(validateDefinition(doc()).errors || []).toEqual([])
  })
  it('a time input without pick still needs a default', () => {
    const r = validateDefinition(doc(SRC, [{ key: 't', type: 'time', label: 'Start' }]))
    expect((r.errors || []).join('\n')).toMatch(/inputs\[0\]\.default: required/)
  })
  it('a pick of the wrong kind or on a formula document is refused by name', () => {
    const bad = validateDefinition(doc(SRC, [{ key: 't', type: 'float', label: 'S', pick: 'time' }]))
    expect((bad.errors || []).join('\n')).toMatch(/inputs\[0\]\.pick: a "time" pick is a "time" input/)
    const odd = validateDefinition(doc(SRC, [{ key: 't', type: 'time', label: 'S', pick: 'bar' }]))
    expect((odd.errors || []).join('\n')).toMatch(/inputs\[0\]\.pick: expected "time" or "price"/)
  })
})

const BARS = Array.from({ length: 5 }, (_, i) => ({ t: 1700000000 + i * 86400, o: 1, h: 2, l: 0.5, c: 1.5, v: 10 }))
const CLOSED = { tf: 'D', newestBarIsForming: false, historyFromListing: true }
const run = (src, values) => {
  try { return computeRuntimeColumns(doc(src), BARS, { ...CLOSED, ...(values ? { runtimeInputs: values } : {}) }) } catch (e) { return { err: e } }
}

describe('the run waits for the pick, and runs on it', () => {
  it('no picked value: refuses runtime:awaiting-pick with the chart sentence', () => {
    const r = run(SRC)
    expect(r.err && r.err.guard).toBe('runtime:awaiting-pick')
    expect(String(r.err.message)).toMatch(/Waiting for you to set Start on the chart\./)
  })
  it('⚰️ input.price(…, confirm = true) no longer runs on its default', () => {
    const src = '//@version=5\nindicator("x")\np = input.price(100.5, "Level", confirm = true)\nplot(p, "b")\nplot(close, "a")\n'
    const r = run(src)
    expect(r.err && r.err.guard).toBe('runtime:awaiting-pick')
    expect(String(r.err.message)).toMatch(/set Level on the chart/)
  })
  it('picked values run, the time in ms and the price as given (one equal to the default too)', () => {
    const picked = Date.UTC(2024, 0, 2)
    const r = run(SRC, { t: picked, p: 100.5 })
    expect(r.err).toBeUndefined()
    expect(r.a[4]).toBe(picked / 86400000)
    expect(r.b[4]).toBe(100.5)
    const r2 = run(SRC, { t: picked, p: 222.25 })
    expect(r2.b[4]).toBe(222.25)
  })
  it('the door compile check (no bars) builds, so the member can add the script', () => {
    const probe = probeRuntimeProgram(SRC)
    expect(probe.ok, JSON.stringify(probe.refusal)).toBe(true)
  })
  it('the member door mints a runtime document declaring both picks with no default', () => {
    vi.stubEnv('VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', '1')
    vi.stubEnv('VITE_PINE_RUNTIME_PANE_ENABLED', '1')
    try {
      // a loop keeps the script off the host lane
      const src = SRC.replace('n = input.int(3, "N")', 'n = input.int(3, "N")\nfloat s = 0.0\nfor i = 0 to n - 1\n    s += close[i]')
        + 'plot(s, "c")\n'
      const built = memberPaneDefinition({ source: src, id: 'u_pick-door' })
      expect(built.ok, built.reason).toBe(true)
      expect(built.lane).toBe('runtime')
      const ins = built.definition.inputs
      expect(ins.find((i) => i.key === 't')).toEqual({ key: 't', type: 'time', label: 'Start', pick: 'time' })
      expect(ins.find((i) => i.key === 'p')).toEqual({ key: 'p', type: 'float', label: 'Level', pick: 'price' })
      expect(validateDefinition(built.definition).errors || []).toEqual([])
    } finally { vi.unstubAllEnvs() }
  })
})

describe('the chart: a runtime document waiting for a pick says so, as a wait', () => {
  it('computeFor answers runtime:awaiting-pick on every column, and the strip sentence is the member\'s', () => {
    vi.stubEnv('VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', '1')
    vi.stubEnv('VITE_PINE_RUNTIME_PANE_ENABLED', '1')
    const ID = 'u_pick-chart'
    try {
      const src = SRC.replace('n = input.int(3, "N")', 'n = input.int(3, "N")\nfloat s = 0.0\nfor i = 0 to n - 1\n    s += close[i]')
        + 'plot(s, "c")\n'
      const built = memberPaneDefinition({ source: src, id: ID })
      expect(built.ok, built.reason).toBe(true)
      const { installed } = registry.installUserDefinitions([built.definition])
      const cols = registry.computeFor(installed[0], BARS, { n: 3 }, CLOSED)
      const errs = Object.values(registry.columnErrors(cols))
      expect(errs.length).toBeGreaterThan(0)
      for (const e of errs) expect(e).toEqual({ guard: 'runtime:awaiting-pick', message: 'Waiting for you to set Start on the chart.' })
      expect(registry.runtimeRunStopOf(installed[0], cols)).toEqual({
        guard: 'runtime:awaiting-pick', sentence: 'Waiting for you to set Start on the chart.', waiting: true })
      // the first pick made, the second is awaited
      const next = Object.values(registry.columnErrors(registry.computeFor(installed[0], BARS, { t: MS }, CLOSED)))
      expect(next[0].message).toBe('Waiting for you to set Level on the chart.')
    } finally { registry.uninstallUserDefinition(ID); vi.unstubAllEnvs() }
  })
})
