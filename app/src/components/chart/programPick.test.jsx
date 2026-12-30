// (2026-12-30) A JavaScript program's settings placed on the chart: a price setting (null until it is set) and a date
// setting (the clicked bar's trading day). The click itself, on a chart, is `StockChart.pinePick.test.jsx`.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import IndicatorSettingsDialog from './IndicatorSettingsDialog'
import { PICK_AFTER_SAVE, pickDayOf, pickInputsOf, pickMenuRows } from './pinePick'
import { barOpenInstant } from './indicators'
import { mergeChartSettings } from './chartDefaults'
import { setIndicatorEnabled, setInstanceInput, findInstance } from './engine/instanceControls'
import { legacyInstanceId } from './engine/instances'
import * as registry from './engine/nativeRegistry'
import { validateDefinition } from './engine/defSchema'
import { checkJs, definitionFromScript, storedInputOf } from './builder/authoring/jsScriptAnswer'
import { declarationNotes } from './builder/authoring/handEdit'
import { loadSandbox, runScript } from './engine/jsLane/jsSandbox.js'
import './engine/jsLane/install.js'

const ID = 'u_0a1b2c3d4e5f'
afterEach(() => { cleanup(); registry.uninstallUserDefinition(ID) })
const BARS = Array.from({ length: 40 }, (_, i) => ({ t: new Date(Date.UTC(2026, 0, 5 + i)).toISOString().slice(0, 10), o: 10, h: 11, l: 9, c: 10 + i / 10, v: 100 }))
const program = (inputs) => `indicator({ name: 'Placed', pane: 'price', inputs: { ${inputs} }, outputs: { x: { type: 'line' }, none: { type: 'value' } },
  compute(bar) { return { x: bar.input.level, none: bar.input.level === null ? 1 : 0 } } })`
const run = (inputs) => checkJs(program(inputs), { bars: BARS, symbol: 'AAPL' })
const TWO = "start: { type: 'date', default: '2026-01-12', label: 'Start' }, level: { type: 'price', label: 'Level' }, n: { type: 'int', default: 3 }"
async function built(inputs = TWO) {
  const r = await run(inputs)
  expect(r.ok, r.error).toBe(true)
  expect(declarationNotes(r.meta)).toEqual([])
  return definitionFromScript({ source: program(inputs) }, r.meta, { id: ID })
}

describe('a price setting', () => {
  it('PP1 with no default it is stored with none, and is null to the program', async () => {
    const def = await built()
    const level = def.inputs.find((i) => i.key === 'level')
    expect(level).toEqual({ key: 'level', label: 'Level', type: 'float', step: 0.01, pick: 'price' })
    expect(validateDefinition(def), 'the document is a valid one').toMatchObject({ ok: true })
    const unset = async (inputs) => Array.from(runScript(await loadSandbox(), def.compute.source, { bars: BARS, tf: 'D', inputs }).columns.none)
    expect(new Set(await unset({}))).toEqual(new Set([1]))
    expect(new Set(await unset({ level: 0 }))).toEqual(new Set([0]))
  })
  it('PP2 a default is kept; one that is no number is refused, by name', async () => {
    expect((await built("level: { type: 'price', default: 12.5 }")).inputs[0]).toMatchObject({ default: 12.5, pick: 'price' })
    expect((await run("level: { type: 'price', default: 'high' }")).error).toMatch(/inputs\.level: a price setting's default is a number, or left out/)
    expect(storedInputOf('level', { type: 'price', default: 'high' })).toBeNull()
  })
  it('PP3 ⛔ a formula’s input still cannot ask for a pick, nor a program’s for a time', async () => {
    const def = await built()
    const withPick = (d, pick, type) => validateDefinition({ ...d, inputs: [{ key: 'a', label: 'A', type, default: 1, pick }] }).errors.join(' ')
    expect(withPick(def, 'time', 'int')).toMatch(/only a pasted Pine script/)
    expect(withPick({ ...def, compute: { ...def.compute, kind: 'ast' } }, 'price', 'float')).toMatch(/only a pasted Pine script/)
  })
})

describe('what a click can set', () => {
  it('PP4 the price and the date, in source order, never the number', async () => {
    const def = await built()
    expect(pickInputsOf(def)).toEqual([{ key: 'start', kind: 'day', label: 'Start' }, { key: 'level', kind: 'price', label: 'Level' }])
    const armed = vi.fn()
    const rows = pickMenuRows(def, armed)
    expect(rows.map((r) => r.label)).toEqual(['Set Start on chart', 'Set Level on chart'])
    rows[1].onClick()
    expect(armed).toHaveBeenCalledWith('level')
    const greyed = pickMenuRows(def, armed, { preview: true })
    expect(greyed.map((r) => [r.label, r.disabled, r.onClick])).toEqual([['Set Start on chart', PICK_AFTER_SAVE, undefined], ['Set Level on chart', PICK_AFTER_SAVE, undefined]])
  })
  it('PP5 a click on a bar is its trading day in New York, late evening included', () => {
    expect(pickDayOf(BARS, 7, 'D')).toBe('2026-01-12')
    const evening = [{ t: Math.floor(Date.UTC(2026, 0, 13, 0, 30) / 1000) }]          // 7:30 pm on the 12th in New York
    expect(barOpenInstant(evening[0].t, '5')).toBe(evening[0].t)
    expect(pickDayOf(evening, 0, '5')).toBe('2026-01-12')
    expect([pickDayOf(BARS, 99, 'D'), pickDayOf(BARS, -1, 'D'), pickDayOf(null, 0, 'D')]).toEqual([null, null, null])
  })
  it.each([['W', ['2026-05-18', '2026-05-25', '2026-06-01', '2026-09-07']], ['M', ['2026-01-01', '2026-02-01', '2026-08-01']], ['D', ['2026-05-22', '2026-05-26']],
    ['60', [1767105000, 1767108600]]])('PP8 on %s bars it is the day the program itself reads on that bar', async (tf, times) => {
    const bars = times.map((t) => ({ t, o: 1, h: 2, l: 1, c: 1, v: 1 }))
    const r = runScript(await loadSandbox(), "indicator({ outputs: { d: { type: 'value' } }, compute(bar) { return { d: Number(bar.session.day.replace(/-/g, '')) } } })", { bars, tf })
    expect(bars.map((_, i) => Number(pickDayOf(bars, i, tf).replace(/-/g, '')))).toEqual(Array.from(r.columns.d))
  })
  it('PP6 the settings window offers both, and says the price is not set', async () => {
    const def = await built()
    expect(registry.installUserDefinitions([def]).errors).toEqual([])
    const settings = setIndicatorEnabled(mergeChartSettings(null), ID, true, registry)
    const onPick = vi.fn()
    render(<IndicatorSettingsDialog open instanceId={legacyInstanceId(ID)} settings={settings} registry={registry} onChange={() => {}} onClose={() => {}} onPickOnChart={onPick} />)
    const buttons = [...screen.getByRole('dialog').querySelectorAll('[data-pick-on-chart]')]
    expect(buttons.map((b) => b.dataset.pickOnChart)).toEqual(['start', 'level'])
    expect(screen.getByRole('dialog').querySelectorAll('[data-pick-unset]')).toHaveLength(1)
    fireEvent.click(buttons[0])
    expect(onPick).toHaveBeenCalledWith(legacyInstanceId(ID), 'start')
  })
  it('PP7 what a click writes, the settings take', async () => {
    const def = await built()
    registry.installUserDefinitions([def])
    let cs = setIndicatorEnabled(mergeChartSettings(null), ID, true, registry)
    const at = legacyInstanceId(ID)
    cs = setInstanceInput(cs, at, 'level', 123.46, registry)
    cs = setInstanceInput(cs, at, 'start', '2026-01-20', registry)
    expect(findInstance(cs, at).inputs).toMatchObject({ level: 123.46, start: '2026-01-20' })
  })
})
