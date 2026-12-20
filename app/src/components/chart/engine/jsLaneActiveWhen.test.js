// ⭐ (2026-12-20, gap census PAR-17) a JavaScript setting that only matters when another is on (`activeWhen`) is stored on
// the definition the schema accepts, and the panel's own evaluator greys it exactly while its condition is off. A
// condition on a setting the panel could not hold is dropped, never stored to fail the whole definition's check.
import { describe, it, expect, beforeAll } from 'vitest'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import { definitionFromScript } from '../builder/authoring/jsScriptAnswer.js'
import { validateDefinition } from './defSchema'
import { evalActiveWhen } from '../indicatorRegistry.js'

const BARS = Array.from({ length: 40 }, (_, i) => ({ t: 1735776000 + 86400 * i, o: 100 + i, h: 101 + i, l: 99 + i, c: 100 + i, v: 1e6 }))
let Q
beforeAll(async () => { Q = await loadSandbox() })

const SRC = `indicator({ name: 'Conditional', pane: 'own',
  inputs: {
    show: { type: 'bool', default: true, label: 'Show line' },
    mode: { type: 'choice', options: ['Both', 'Fast', 'Slow'], default: 'Both', label: 'Mode' },
    fast: { type: 'int', default: 10, label: 'Fast length', activeWhen: { key: 'mode', in: ['Both', 'Fast'] } },
    col: { type: 'color', default: '#2962FF', label: 'Line colour', activeWhen: { key: 'show', equals: true } },
    vs: { type: 'symbol', default: '^VIX', label: 'Odd ticker' },
    lean: { type: 'int', default: 2, label: 'Leans on a dropped one', activeWhen: { key: 'vs', notEquals: 'SPY' } },
  },
  outputs: { v: { type: 'line' } },
  compute(bar) { return { v: bar.close } } })`
const defOf = () => {
  const r = runScript(Q, SRC, { bars: BARS })
  return definitionFromScript({ source: SRC }, r.meta, { id: 'u_jsaw00001' })
}

describe('a JavaScript setting greyed unless another setting has a value', () => {
  it('⭐ is stored on a definition the schema accepts', () => {
    const d = defOf()
    const by = Object.fromEntries(d.inputs.map((i) => [i.key, i]))
    expect(by.fast.activeWhen).toEqual({ key: 'mode', in: ['Both', 'Fast'] })
    expect(by.col.activeWhen).toEqual({ key: 'show', equals: true })
    const v = validateDefinition(d)
    expect(v.errors || []).toEqual([])
    expect(v.ok).toBe(true)
  })

  it('⭐ the panel\'s evaluator greys it exactly while its condition is off', () => {
    const fast = defOf().inputs.find((i) => i.key === 'fast')
    expect(evalActiveWhen(fast.activeWhen, { mode: 'Fast' })).toBe(true)
    expect(evalActiveWhen(fast.activeWhen, { mode: 'Both' })).toBe(true)
    expect(evalActiveWhen(fast.activeWhen, { mode: 'Slow' })).toBe(false)
  })

  it('⛔ CONTROL: a condition on a setting the panel could not hold (a bad ticker) is dropped, the setting kept', () => {
    const d = defOf()
    expect(d.inputs.find((i) => i.key === 'vs')).toBeUndefined()
    const lean = d.inputs.find((i) => i.key === 'lean')
    expect(lean).toBeTruthy()
    expect(lean.activeWhen).toBeUndefined()
  })
})

describe('an output drawn only while its switch is on (showWhen)', () => {
  const SHOW = `indicator({ name: 'Switchable', pane: 'own',
    inputs: { showRaw: { type: 'bool', default: false, label: 'Show raw' } },
    outputs: { v: { type: 'line' }, raw: { type: 'line', showWhen: 'showRaw' } },
    compute(bar) { return { v: bar.close, raw: bar.close * 2 } } })`
  it('⭐ is stored as the chart\'s own setting test, hidden until the switch is on', async () => {
    const { plotHiddenAt } = await import('./knobBind.js')
    const r = runScript(Q, SHOW, { bars: BARS })
    const d = definitionFromScript({ source: SHOW }, r.meta, { id: 'u_jsshow001' })
    const raw = d.plots.find((p) => p.key === 'raw'), v = d.plots.find((p) => p.key === 'v')
    expect(raw.hiddenWhen).toEqual({ type: 'op', name: '!', args: [{ type: 'series', name: 'showRaw' }] })
    const ok = validateDefinition(d)
    expect(ok.errors || []).toEqual([])
    expect(ok.ok).toBe(true)
    expect(plotHiddenAt(raw, d, { showRaw: false })).toBe(true)
    expect(plotHiddenAt(raw, d, { showRaw: true })).toBe(false)
    expect(plotHiddenAt(v, d, { showRaw: false })).toBe(false)              // CONTROL: the other line is never hidden
  })
})
