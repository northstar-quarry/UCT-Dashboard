// Layout A (owner's pick, 2026-12-12): one row per line, marker and table, its settings behind it.
import { useState } from 'react'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import ChartSettingsModal from './ChartSettingsModal'
import { mergeChartSettings } from './chartDefaults'
import { sortRows } from './drawnRows'
import { listEngineIndicators } from './indicatorRegistry'
import { applyPatch } from './builder/authoring'
import { drawnSummary, guideName, ownerOf, sampleKind } from './engine/drawnEntries'
import { planBindings } from './engine/pool'
import { noteTables } from './engine/drawnTables'
import { parseFormula } from './engine/ast/parse'
import { setIndicatorEnabled } from './engine/instanceControls'
import { stampSemantics } from './engine/definitionSemantics'
import * as registry from './engine/nativeRegistry'

afterEach(() => { cleanup(); registry.clearUserDefinitions() })
const P = (s) => parseFormula(s).ast
const ID = 'u_0000000000d1'

function install(outputs, ...ops) { return installAs(outputs, (d) => d, ...ops) }
function installAs(outputs, change, ...ops) {
  const r = applyPatch(null, { contract: 'uct.authoring.patch/1', baseRevision: 0, assumptions: [], ops: [{ op: 'create', name: 'Two lines',
    placement: 'pane', outputs: Object.entries(outputs).map(([key, f]) => ({ key, tree: P(f) })) }, ...ops] }, { gateCtx: { tf: 'D', symbol: 'AAPL' } })
  expect(r.status, JSON.stringify(r.errors)).toBe('applied')
  const { errors } = registry.installUserDefinitions([stampSemantics({ ...change(r.definition), id: ID, version: 1 }, { prior: null })])
  expect(errors).toEqual([])
}
let latest
function Host({ initial }) {
  const [cs, set] = useState(initial)
  latest = cs
  return <ChartSettingsModal open settings={cs} onClose={() => {}} onChange={set} scrollTo={`ind:${cs.indicatorInstances.at(-1).instanceId}`} />
}
const open = () => { render(<Host initial={setIndicatorEnabled(mergeChartSettings(JSON.stringify({})), ID, true, registry)} />); return document.body.querySelector('[data-inspector-for]') }
const inst = () => latest.indicatorInstances.at(-1)
const entry = (name) => [...document.body.querySelectorAll('[data-drawn]')].find((e) => within(e).queryByText(name))
const label = (f) => f.querySelector('[class*="insFieldLabel"]').textContent

describe('what it draws', () => {
  it('⭐ one row per line, closed; opening one shows its own settings under short names, and closes the other', () => {
    install({ a: 'rsi(close, 14)', b: 'sma(rsi(close, 14), 9)' }, { op: 'rename_output', output: 'b', label: 'Signal' })
    const panel = open()
    expect([...panel.querySelectorAll('section')].map((s) => s.dataset.section).filter((s) => s !== 'numbers' && s !== 'core')).toEqual(['appearance', 'chart'])
    expect([...panel.querySelectorAll('[data-drawn]')].map((e) => e.dataset.drawn)).toEqual(['a', 'b', 'levels'])
    const button = within(entry('Signal')).getByRole('button', { name: 'Signal' })
    expect(button.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(button)
    const body = within(entry('Signal')).getByRole('group', { name: 'Signal' })
    expect([...body.querySelectorAll('[data-field]')].filter((f) => !f.closest('[hidden]')).map(label)).toEqual(['Color', 'Width', 'Style', 'Line style', 'Opacity'])
    expect(within(body).queryByText(/Signal/)).toBeNull()
    fireEvent.click(within(body).getByRole('button', { name: /^More/ }))
    expect([...body.querySelectorAll('[data-field]')].filter((f) => !f.closest('[hidden]')).map(label).slice(-2)).toEqual(['Decimals', 'Number format'])
    fireEvent.click(within(entry('RSI 14')).getByRole('button', { name: 'RSI 14' }))
    expect(button.getAttribute('aria-expanded')).toBe('false')
  })

  it('⭐ the lines across the pane are one entry: their colour, width and stroke, hidden or shown, drawn so', () => {
    install({ a: 'rsi(close, 14)' }, { op: 'set_levels', values: [70, 30] })
    const before = open()
    expect(before.querySelector('[data-drawn="a"]').dataset.open).toBe('true')                      // one output: its settings stay in view
    const levels = () => entry('Levels')
    fireEvent.click(within(levels()).getByRole('button', { name: 'Levels' }))
    const body = within(within(levels()).getByRole('group', { name: 'Levels' }))
    expect([...levels().querySelectorAll('[data-field]')].map(label)).toEqual(['Color', 'Width', 'Line style'])
    fireEvent.change(body.getByLabelText(/Levels width$/), { target: { value: '3' } })
    fireEvent.change(body.getByLabelText(/Levels line style$/), { target: { value: 'dotted' } })
    const def = registry.getDefinition(ID)
    const key = def.plots.find((p) => p.style === 'hlines').key
    expect(inst().presentation.drawn).toEqual({ [key]: { width: 3, style: 'dotted' } })
    const guides = () => planBindings([inst()], registry, null, {}).bind.flatMap((b) => b.guides)
    expect(guides().map((g) => [g.levels, g.width, g.lineStyle])).toEqual([[[70, 30], 3, 'dotted']])
    fireEvent.click(within(levels()).getByRole('switch'))
    expect(guides()).toEqual([])
    fireEvent.click(within(levels()).getByRole('switch'))
    expect(guides()).toHaveLength(1)
  })
  it('a line written in no colour at all is said to be not drawn, last, until it is given one', () => {
    installAs({ a: 'rsi(close, 14)', b: 'sma(rsi(close, 14), 9)' }, (d) => ({ ...d, inputs: d.inputs.map((i) => (i.key === d.plots[0].color.slice(1) ? { ...i, default: '#78787800' } : i)) }),
      { op: 'rename_output', output: 'b', label: 'Signal' })
    open()
    const names = () => [...document.body.querySelectorAll('[data-drawn] [class*="drawnName"]')].map((e) => e.textContent)
    expect(names()).toEqual(['Signal', 'Levels', 'RSI 14 (not drawn)'])
    expect(entry('Signal').dataset.open).toBe('true')
  })
  it('⭐ an indicator on the chart that declares no setting still has its row and its panel; one that is not, has none', () => {
    installAs({ a: 'rsi(close, 14)' }, (d) => ({ ...d, inputs: [], plots: d.plots.map((p) => (p.style === 'hlines' ? p : { ...p, color: '#FF0000', width: 1 })) }))
    expect(registry.getDefinition(ID).inputs).toEqual([])
    expect(listEngineIndicators(mergeChartSettings({}), registry).some((r) => r.defId === ID)).toBe(false)
    open()
    expect(entry('RSI 14')).toBeTruthy()
  })
  it('⭐ two levels of one name keep it: no number is shown, only spoken; two lines of one name are still numbered', () => {
    const level = (key, label, levels) => ({ key, label, style: 'hlines', levels, color: '#888888' })
    installAs({ a: 'rsi(close, 14)', b: 'sma(rsi(close, 14), 9)' }, (d) => ({ ...d, plots: [
      ...d.plots.filter((p) => p.style !== 'hlines'), level('ob', 'Overbought', [70]), level('ob2', 'Overbought', [80]), level('sig', 'Signal', [50])] }),
    { op: 'rename_output', output: 'b', label: 'Signal' })
    const panel = open()
    const shown = [...panel.querySelectorAll('[data-drawn]')].map((e) => [e.dataset.drawn, e.querySelector('[class*="drawnName"]').textContent])
    expect(shown).toEqual([['a', 'RSI 14'], ['b', 'Signal'], ['ob', 'Overbought'], ['ob2', 'Overbought'], ['sig', 'Signal']])
    const button = (id) => within(panel.querySelector(`[data-drawn="${id}"]`)).getAllByRole('button')[0]
    expect(['ob', 'ob2', 'b', 'sig'].map((id) => button(id).getAttribute('aria-label') || button(id).textContent)).toEqual(['Overbought', 'Overbought 2', 'Signal', 'Signal 2'])
    // each row still writes its own level
    fireEvent.click(button('ob2'))
    fireEvent.change(screen.getByLabelText(/Overbought 2 width$/), { target: { value: '3' } })
    expect(inst().presentation.drawn).toEqual({ ob2: { width: 3 } })
    cleanup(); registry.clearUserDefinitions()
    installAs({ a: 'rsi(close, 14)', b: 'sma(rsi(close, 14), 9)' }, (d) => ({ ...d, plots: d.plots.map((p) => (p.style === 'hlines' ? p : { ...p, label: 'Line' })) }))
    expect([...open().querySelectorAll('[data-drawn] [class*="drawnName"]')].map((e) => e.textContent).slice(0, 2)).toEqual(['Line', 'Line 2'])
  })
  it('lines named by their numbers alone are said as levels', () => {
    expect([guideName({ label: '70 / 30', levels: [70, 30] }), guideName({ label: '50', levels: [50] }), guideName({ label: 'Oversold', levels: [30] })]).toEqual(['Levels 70 / 30', 'Level 50', 'Oversold'])
  })
  it('a line coloured by a rule says where its own colour is worn', () => {
    const def = { inputs: [{ key: 'c', type: 'color' }], plots: [{ key: 'a', style: 'line', color: '$c', $refs: { color: 'c' }, colorMode: 'column:b', colorUp: '#FFFFFF' }] }
    expect(ownerOf('c', def)).toEqual({ entry: 'a', label: 'Color on other bars' })
    expect(ownerOf('c', { ...def, plots: [{ ...def.plots[0], colorMode: undefined }] }).label).toBe('Color')
    // the one set of lines across the pane: its "Guide lines" switch is that entry's eye
    const levels = { plots: [{ key: 'a', style: 'line' }, { key: 'lv', style: 'hlines', levels: [70] }] }
    expect(ownerOf('__guideLines__', levels)).toEqual({ entry: 'lv', shown: true })
    expect(ownerOf('__guideLines__', { plots: [...levels.plots, { key: 'lw', style: 'hlines', levels: [30] }] })).toBeNull()
  })

  it('a change inside an entry is written to that line of that chart, and the sample follows', () => {
    install({ a: 'rsi(close, 14)', b: 'sma(rsi(close, 14), 9)' }, { op: 'rename_output', output: 'b', label: 'Signal' })
    open()
    fireEvent.click(within(entry('Signal')).getByRole('button', { name: 'Signal' }))
    fireEvent.change(entry('Signal').querySelector('[data-field="__lineStyle__:b"] select'), { target: { value: 'dashed' } })
    expect(inst().presentation.plots).toEqual({ b: { lineStyle: 'dashed' } })
    expect(entry('Signal').querySelector('[data-sample] path').getAttribute('stroke-dasharray')).toBe('5 3')
    expect(entry('RSI 14').querySelector('[data-sample] path').getAttribute('stroke-dasharray')).toBeNull()
  })

  it('each line has its own eye; one drawn alone opens by itself and is hidden by the eye at the top', () => {
    install({ a: 'rsi(close, 14)', b: 'sma(rsi(close, 14), 9)' }, { op: 'rename_output', output: 'b', label: 'Signal' })
    open()
    const eye = within(entry('Signal')).getByRole('switch')
    fireEvent.click(eye)
    expect(inst().presentation.plots.b.hidden).toBe(true)
    expect(entry('Signal').dataset.hidden).toBe('true')
    fireEvent.click(within(entry('Signal')).getByRole('switch'))
    expect((inst().presentation || {}).plots).toBeUndefined()
    cleanup(); registry.clearUserDefinitions()
    install({ a: 'rsi(close, 14)' })
    const panel = open()
    const one = panel.querySelector('[data-drawn]')
    expect(within(one).getByRole('button', { name: 'RSI 14' }).getAttribute('aria-expanded')).toBe('true')
    expect(within(one).queryByRole('switch')).toBeNull()
  })

  it('a table the chart drew is an entry: hidden, moved, put back, for that chart alone', () => {
    install({ a: 'rsi(close, 14)' })
    const at = (...homes) => ({ tables: homes.map((position) => ({ position, cells: [{}] })) })
    open()
    const id = inst().instanceId
    expect(document.body.querySelector('[data-drawn^="table:"]')).toBeNull()
    act(() => noteTables(id, at('top_right')))
    const table = () => document.body.querySelector('[data-drawn="table:top_right"]')
    fireEvent.click(within(table()).getByRole('button', { name: 'Table' }))
    fireEvent.change(within(table()).getByRole('combobox', { name: /Table position$/ }), { target: { value: 'bottom_left' } })
    expect(inst().presentation.tables).toEqual({ top_right: { position: 'bottom_left' } })
    fireEvent.click(within(table()).getByRole('switch'))
    expect(inst().presentation.tables.top_right.hidden).toBe(true)
    fireEvent.click(within(table()).getByRole('switch'))
    fireEvent.change(within(table()).getByRole('combobox', { name: /Table position$/ }), { target: { value: 'top_right' } })
    expect((inst().presentation || {}).tables).toBeUndefined()
    act(() => noteTables(id, at('top_right', 'bottom_left')))
    expect([...document.body.querySelectorAll('[data-drawn^="table:"]')].map((e) => e.textContent.replace('Position', '').slice(0, 19))).toEqual(['Table (bottom left)T', 'Table (top right)Top'].map((s) => s.slice(0, 19)))
  })
})

describe('every colour it draws', () => {
  const pick = (swatchTitle, hex) => {
    fireEvent.click(screen.getByTitle(swatchTitle))
    const box = screen.getByLabelText('Hex color')
    fireEvent.change(box, { target: { value: hex.slice(1) } })
    fireEvent.keyDown(box, { key: 'Enter' })
    fireEvent.blur(box)
  }
  it('⭐ a rule\'s colours sit with their line, a background is its own entry: both change on this chart alone', () => {
    installAs({ a: 'rsi(close, 14)', up: 'rsi(close, 14) > 50' }, (d) => ({ ...d,
      plots: d.plots.map((p) => (p.key === 'a' ? { ...p, colorMode: 'column:up', colorUp: '#089981', colorDown: '#F23645' } : { ...p, hidden: true })),
      paints: [{ kind: 'bgcolor', title: 'Background states', colorMode: 'column:up', colorUp: '#089981', colorDown: 'transparent', opacity: 0.25 }] }))
    const before = JSON.stringify(registry.getDefinition(ID))
    open()
    const line = entry('RSI 14')
    expect([...line.querySelectorAll('[data-field^="__drawn__:a|"]')].map(label)).toEqual(['Color when true', 'Color otherwise'])
    const back = document.body.querySelector('[data-drawn="paint:0"]')
    expect(back.textContent).toContain('Background states')
    expect(back.querySelector('[data-sample]').dataset.sample).toBe('background')
    const title = line.querySelector('[data-field="__drawn__:a|#089981"] [data-color-swatch]').title
    expect(title).toBe('RSI 14 Color when true')
    pick(title, '#0000FF')
    expect(inst().presentation.colors).toEqual({ a: { '#089981': '#0000FF' } })
    expect(entry('RSI 14').querySelector('[data-sample] path').getAttribute('stroke')).toBe('#0000FF')
    fireEvent.click(within(document.body.querySelector('[data-drawn="paint:0"]')).getByRole('switch'))
    expect(inst().presentation.drawn).toEqual({ 'paint:0': { hidden: true } })
    expect(JSON.stringify(registry.getDefinition(ID))).toBe(before)
  })
  it('what a script drew is an entry per kind, with the colours it used, a width for lines and its own eye', () => {
    install({ a: 'rsi(close, 14)' })
    open()
    act(() => noteTables(inst().instanceId, { tables: [], lines: [{ color: '#089981' }], labels: [{ color: '#F23645', textcolor: '#FFFFFF' }] }))
    expect([...document.body.querySelectorAll('[data-drawn^="drawn:"]')].map((e) => e.dataset.drawn)).toEqual(['drawn:line', 'drawn:label'])
    const labels = document.body.querySelector('[data-drawn="drawn:label"]')
    expect([...labels.querySelectorAll('[data-field]')].map(label)).toEqual(['Color 1', 'Color 2'])
    fireEvent.change(screen.getByLabelText(/Drawn lines width$/), { target: { value: '3' } })
    expect(inst().presentation.drawn).toEqual({ line: { width: 3 } })
    fireEvent.click(within(document.body.querySelector('[data-drawn="drawn:label"]')).getByRole('switch'))
    expect(inst().presentation.drawn.label).toEqual({ hidden: true })
  })
})

describe('a setting its document locks', () => {
  it('stays on screen, read-only, and why is said once for all of them', () => {
    const why = "Only the indicator's owner can change this."
    install({ a: 'rsi(close, 14)' })
    const def = registry.getDefinition(ID)
    registry.clearUserDefinitions()
    const { errors } = registry.installUserDefinitions([{ ...def, inputs: [...def.inputs,
      { key: 'script_a', type: 'int', label: 'Length', default: 10, locked: why }, { key: 'script_b', type: 'int', label: 'Smoothing', default: 3, locked: why }] }])
    expect(errors).toEqual([])
    const panel = open()
    for (const key of ['script_a', 'script_b']) expect(panel.querySelector(`[data-field="${key}"] input`).disabled).toBe(true)
    expect(within(panel).getAllByText(why).filter((e) => /insNote/.test(e.className))).toHaveLength(1)
  })
})

describe('whose a setting is', () => {
  it('one marker owns the size; two share it', () => {
    const row = <div data-field="__dotSize__"><span>Dot size</span><span /></div>
    const mark = (id) => ({ id, name: id, sample: { kind: 'marker' } })
    const one = sortRows([row], { plots: [] }, [mark('a'), { id: 'l', name: 'l', sample: { kind: 'line' } }])
    expect([one.entries[0].rows.length, one.shared.length]).toEqual([1, 0])
    expect(sortRows([row], { plots: [] }, [mark('a'), mark('b')]).shared).toHaveLength(1)
  })
  const def = { plots: [{ key: 'a', style: 'line', $refs: { color: 'ca', width: 'both' } }, { key: 'b', style: 'line', $refs: { color: 'cb', width: 'both' } },
    { key: 'g', style: 'hlines', $refs: { color: 'cg' } }, { key: 'x', hidden: true, $refs: { color: 'cx' } }] }
  it('one line\'s own setting sits with it; one two lines share, or nobody owns, is listed on its own', () => {
    expect(ownerOf('ca', def)).toEqual({ entry: 'a', label: 'Color' })
    expect(ownerOf('cg', def)).toEqual({ entry: 'g', label: 'Color' })
    expect(ownerOf('both', def)).toBeNull()
    expect(ownerOf('cx', def)).toBeNull()
    expect(ownerOf('__dotSize__', def)).toBeNull()
    expect(ownerOf('__opacity__:b', def)).toEqual({ entry: 'b', label: 'Opacity', more: false })
    expect(ownerOf('lineWidth', def)).toBeNull()
    expect(ownerOf('lineWidth', { plots: [{ key: 'm', style: 'line' }] })).toEqual({ entry: 'm', label: 'Width' })
  })
  it('says what it draws', () => {
    expect(drawnSummary(['line', 'marker', 'marker', 'table'])).toBe('1 line, 2 markers and 1 table')
    expect(drawnSummary(['line', 'step', 'histogram'])).toBe('2 lines and 1 histogram')
    expect(drawnSummary([])).toBe('')
    // (2026-12-17) a value read in the legend and never drawn is a legend value, not a line
    expect(sampleKind('line', { style: 'line', readingOnly: true })).toBe('reading')
    expect(sampleKind('line', { style: 'line' })).toBe('line')
    expect(drawnSummary(['marker', 'reading', 'reading'])).toBe('1 marker and 2 legend values')
    expect(drawnSummary(['line', 'reading'])).toBe('1 line and 1 legend value')
    expect([sampleKind('dots', {}), sampleKind(null, { style: 'stepline' }), sampleKind('bars', {}), sampleKind(null, {})]).toEqual(['marker', 'step', 'candles', 'line'])
  })
})

// (2026-12-19, ten grader notes) a value that only reads in the legend has no line to style
describe('a legend-only value', () => {
  it('offers no plot style, line style, width or opacity; the drawn line beside it still does', () => {
    installAs({ a: 'rsi(close, 14)', b: 'sma(rsi(close, 14), 9)' },
      (d) => ({ ...d, plots: d.plots.map((p) => (p.key === 'b' ? { ...p, readingOnly: true } : p)) }))
    const panel = open()
    const has = (field, key) => !!panel.querySelector(`[data-field="__${field}__:${key}"]`)
    expect(['style', 'lineStyle', 'lineWidth', 'opacity'].map((f) => has(f, 'b'))).toEqual([false, false, false, false])
    expect(['precision', 'valueFormat'].map((f) => has(f, 'b'))).toEqual([true, true])
    expect(['style', 'opacity', 'precision'].map((f) => has(f, 'a'))).toEqual([true, true, true])
  })
})
