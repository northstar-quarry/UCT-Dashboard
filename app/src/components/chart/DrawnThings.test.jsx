// Layout A (owner's pick, 2026-12-12): one row per line, marker and table, its settings behind it.
import { useState } from 'react'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import ChartSettingsModal from './ChartSettingsModal'
import { mergeChartSettings } from './chartDefaults'
import { sortRows } from './drawnRows'
import { applyPatch } from './builder/authoring'
import { drawnSummary, ownerOf, sampleKind } from './engine/drawnEntries'
import { noteTables } from './engine/drawnTables'
import { parseFormula } from './engine/ast/parse'
import { setIndicatorEnabled } from './engine/instanceControls'
import { stampSemantics } from './engine/definitionSemantics'
import * as registry from './engine/nativeRegistry'

afterEach(() => { cleanup(); registry.clearUserDefinitions() })
const P = (s) => parseFormula(s).ast
const ID = 'u_0000000000d1'

function install(outputs, ...ops) {
  const r = applyPatch(null, { contract: 'uct.authoring.patch/1', baseRevision: 0, assumptions: [], ops: [{ op: 'create', name: 'Two lines',
    placement: 'pane', outputs: Object.entries(outputs).map(([key, f]) => ({ key, tree: P(f) })) }, ...ops] }, { gateCtx: { tf: 'D', symbol: 'AAPL' } })
  expect(r.status, JSON.stringify(r.errors)).toBe('applied')
  const { errors } = registry.installUserDefinitions([stampSemantics({ ...r.definition, id: ID, version: 1 }, { prior: null })])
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
    expect([...panel.querySelectorAll('[data-drawn]')].map((e) => e.dataset.drawn)).toEqual(['a', 'b'])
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
    expect([sampleKind('dots', {}), sampleKind(null, { style: 'stepline' }), sampleKind('bars', {}), sampleKind(null, {})]).toEqual(['marker', 'step', 'candles', 'line'])
  })
})
