// ⭐⭐ (2026-12-12, fix lane U) THE NUMBERS OF A FORMULA, THROUGH THE REAL SETTINGS PANEL: shown, changed, drawn, undone.
import { useState } from 'react'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import ChartSettingsModal from './ChartSettingsModal'
import { mergeChartSettings } from './chartDefaults'
import * as registry from './engine/nativeRegistry'
import { setIndicatorEnabled, setInstanceNumbers } from './engine/instanceControls'
import { withNumbers, specializeNumbers } from './engine/numberSettings'
import { normalizeInstances } from './engine/instances'
import { resolvePlotForInstance } from './engine/pool'
import { applyPatch } from './builder/authoring'
import { parseFormula } from './engine/ast/parse'
import { recordIndicatorChange, undoIndicatorChange, _resetIndicatorHistoryForTests } from './indicatorHistoryStore'
import PARITY from '../../../../tests/fixtures/ast/number_settings_parity.json'

const ID = 'u_0000000000ab'
const HK = 'chart:numbers'
const P = (s) => parseFormula(s).ast
let latest = null
beforeEach(() => {
  latest = null
  _resetIndicatorHistoryForTests()
  try { window.sessionStorage.clear() } catch { /* jsdom */ }
  const r = applyPatch(null, { contract: 'uct.authoring.patch/1', baseRevision: 0, assumptions: [], ops: [
    { op: 'create', name: 'x', placement: 'pane', outputs: [{ key: 'r', tree: P('rsi(close, 14)') }] }, { op: 'set_levels', values: [70, 30] }] }, { gateCtx: { tf: 'D', symbol: 'AAPL' } })
  const { installed, errors } = registry.installUserDefinitions([{ ...r.definition, id: ID, version: 1 }])
  expect(installed.length, errors.join('|')).toBe(1)
})
afterEach(() => { cleanup(); registry.clearUserDefinitions() })

function Host({ initial }) {
  const [cs, setCs] = useState(initial)
  return <ChartSettingsModal open settings={cs} onClose={() => {}} onChange={(n) => { recordIndicatorChange(HK, cs, n); latest = n; setCs(n) }} />
}
const instOf = (cs) => cs.indicatorInstances.find((i) => i.defId === ID)
async function open() {
  const cs = setIndicatorEnabled(mergeChartSettings({}), ID, true, registry)
  render(<Host initial={cs} />)
  fireEvent.click(screen.getByRole('tab', { name: /Indicators/i }))
  fireEvent.click([...document.body.querySelectorAll('[data-structure-row]')].find((r) => /RSI 14/.test(r.textContent || '')))
  await screen.findByRole('spinbutton', { name: 'RSI length' }, { timeout: 15000 })
  return cs
}
const box = (name) => screen.getByRole('spinbutton', { name })
const type = (name, v) => { fireEvent.change(box(name), { target: { value: v } }); fireEvent.blur(box(name)) }

describe('the settings panel', () => {
  it('⭐ lists RSI length and the guide levels under Inputs, changes this chart alone, and Undo puts it back', async () => {
    const before = await open()
    expect(box('RSI length').closest('[data-section]').textContent).toMatch(/^Inputs/)
    expect([box('RSI length').value, box('Guide level 1').value, box('Guide level 2').value]).toEqual(['14', '70', '30'])
    type('RSI length', '21')
    const inst = instOf(latest)
    expect(inst.numbers).toEqual({ 'n:r#1=14': 21 })
    expect(inst.inputs).toEqual(instOf(before).inputs)
    const def = registry.getDefinition(ID)
    expect(specializeNumbers(def, withNumbers(inst).inputs).compute.ast).toEqual(P('rsi(close, 21)'))
    expect(def.compute.ast).toEqual(P('rsi(close, 14)'))                       // the indicator itself, and every other chart
    type('Guide level 1', '75')
    const guide = def.plots.find((p) => p.style === 'hlines')
    expect(resolvePlotForInstance(guide, withNumbers(instOf(latest)).inputs).levels).toEqual([75, 30])
    let back = null
    expect(undoIndicatorChange(HK, latest, (x) => { back = x })).toMatchObject({ ok: true })
    expect(instOf(back).numbers).toBeUndefined()
  }, 30000)

  it('the lines drawn across the pane share one row, a box each', async () => {
    await open()
    const row = document.body.querySelector('[data-guide-levels]')
    expect(row.querySelectorAll('input')).toHaveLength(2)
    expect(row.textContent).toBe('Guide levels')
    type('Guide level 2', 'x')
    expect(row.querySelector('[role="alert"]').textContent).toBe('Enter a number.')
  }, 30000)

  it('a value it cannot take is said and nothing changes; typing the indicator\'s own number removes the change', async () => {
    await open()
    type('RSI length', '2.5')
    expect(screen.getByRole('alert').textContent).toMatch(/whole number/)
    expect(latest).toBeNull()
    type('RSI length', '9')
    expect(instOf(latest).numbers).toEqual({ 'n:r#1=14': 9 })
    expect(screen.queryByRole('alert')).toBeNull()
    type('RSI length', '14')
    expect('numbers' in instOf(latest)).toBe(false)
  }, 30000)

  it('⭐ the line drawn is the line of the same formula written with the new length', () => {
    const bars = Array.from({ length: 120 }, (_, i) => ({ t: 1700000000 + i * 86400, o: 100, h: 103 + Math.sin(i), l: 97, c: 100 + 5 * Math.sin(i / 4) + (i % 7), v: 1000 + i }))
    const def = registry.getDefinition(ID)
    const inst = withNumbers({ instanceId: 'a', defId: ID, inputs: {}, numbers: { 'n:r#1=14': 21 } })
    const ctx = { sym: 'AAPL', tf: 'D' }
    const drawn = registry.computeFor(def, bars, inst.inputs, ctx).r
    const trees = def.compute.trees ? { trees: { ...def.compute.trees, r: P('rsi(close, 21)') } } : {}
    const written = registry.computeFor({ ...def, compute: { ...def.compute, ast: P('rsi(close, 21)'), ...trees } }, bars, {}, ctx).r
    expect(Array.from(drawn)).toEqual(Array.from(written))
    expect(Array.from(drawn)).not.toEqual(Array.from(registry.computeFor(def, bars, {}, ctx).r))
    expect(Number.isFinite(drawn[119])).toBe(true)
  })

  it('⛔ an instance holding changes is still valid, and a stray entry is refused', () => {
    const cs = setIndicatorEnabled(mergeChartSettings({}), ID, true, registry)
    const id = instOf(cs).instanceId
    const next = setInstanceNumbers(cs, id, ['n:r#1=14'], { 'n:r#1=14': 30 }, registry)
    expect(normalizeInstances(next.indicatorInstances, registry).dropped).toEqual([])
    expect(setInstanceNumbers(cs, id, ['n:r#1=14'], { other: 3 }, registry)).toBe(cs)
    expect(setInstanceNumbers(cs, id, ['bad'], { bad: 3 }, registry)).toBe(cs)
    expect(setInstanceNumbers(cs, id, ['n:r#1=14'], { 'n:r#1=14': NaN }, registry)).toBe(cs)
  })
})

describe('the server twin', () => {
  it.each(PARITY.cases.map((c) => [c.case, c]))('%s', (_n, c) => {
    expect(specializeNumbers(c.def, withNumbers({ inputs: {}, numbers: c.numbers }).inputs)).toEqual(c.out)
  })
})
