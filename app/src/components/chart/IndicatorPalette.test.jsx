// ⭐ Ctrl/Cmd+K search palette (Create Indicator UI part 2, 2026-12-02): the REAL registry, catalogue, library writers
// and instance controls; the house set and the members' list are injected stubs (no fetch).
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, act, cleanup, within } from '@testing-library/react'
import * as engineRegistry from './engine/nativeRegistry'
import { mergeChartSettings } from './chartDefaults'
import { addInstance, definitionVisibility } from './engine/instanceControls'
import { isInstanceTombstone } from './instanceShape'
import { ENGINE_OWNED } from './engine/flipState'

vi.mock('../../hooks/usePreferences', () => ({ default: () => ({ prefs: {}, setPref: () => {}, setPrefMerged: () => {}, loading: false }) }))

import IndicatorPalette from './IndicatorPalette'
import { oneLine, paletteSections, onChartGroups } from './indicatorPaletteModel'

const HOUSE = [{ slug: 'distribution_day_count', name: 'Distribution Day Count', summary: 'Counts distribution days over the last 25 sessions, and marks each one. More words.' }]
const SHARED = { ok: true, entries: [{ token: 't1', name: 'Pocket Pivot', description: 'Up day volume above every down day of the last ten.' }] }

function withRsi() {
  const cs = addInstance(mergeChartSettings(null), 'rsi', engineRegistry)
  const inst = cs.indicatorInstances.find((i) => i.defId === 'rsi')
  return { cs, id: inst.instanceId }
}
async function mount(extra = {}) {
  const { cs, id } = withRsi()
  const props = {
    onClose: vi.fn(), onChange: vi.fn(), onOpenInstanceSettings: vi.fn(), onCreateIndicator: vi.fn(), onOpenLibrary: vi.fn(),
    onPickDrawingTool: vi.fn(), drawingTools: [{ id: 'trendline', label: 'Trendline' }, { id: 'fib', label: 'Fibonacci Retracement' }],
    actions: [{ id: 'formula', label: 'Write a formula', run: vi.fn() }],
    loadHouse: () => Promise.resolve(HOUSE), fetchShared: () => Promise.resolve(SHARED),
    ...extra,
  }
  render(<IndicatorPalette open settings={cs} registry={engineRegistry} {...props} />)
  await act(async () => {})
  await act(async () => {})
  return { props, cs, id }
}
const input = () => screen.getByTestId('indicator-palette-input')
const sections = () => screen.getAllByTestId('indicator-palette-section').map((s) => s.dataset.section)
const rows = () => screen.getAllByTestId('indicator-palette-row')
const type = (v) => fireEvent.change(input(), { target: { value: v } })

afterEach(() => cleanup())

describe('the sections, in order', () => {
  it('on this chart by pane, then UCT house and members, then the standard catalogue by category; tabs that have content', async () => {
    await mount()
    const list = sections()
    expect(list[0]).toBe('on:price')
    expect(list[1]).toMatch(/^on:pane:/)
    expect(list).toContain('shared')
    expect(list).toContain('house')
    expect(list.indexOf('shared')).toBeLessThan(list.indexOf('house'))
    expect(list.indexOf('house')).toBeLessThan(list.findIndex((k) => k.startsWith('cat:')))
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['All', 'Indicators', 'Drawings', 'Actions'])
    const onChart = within(screen.getAllByTestId('indicator-palette-section')[1])
    expect(onChart.getByTestId('indicator-palette-row').textContent).toMatch(/RSI/)
    expect(onChart.getByTestId('indicator-palette-remove')).toBeTruthy()
    expect(onChart.getByTestId('indicator-palette-edit')).toBeTruthy()
    // a one-line plain description, cut at the first sentence
    expect(screen.getByText('Counts distribution days over the last 25 sessions, and marks each one.')).toBeTruthy()
  })
  it('a dot marks a catalogue row that is already on the chart', async () => {
    await mount()
    type('rsi')
    const rsi = rows().find((r) => r.dataset.kind === 'catalog' && /^RSI|Relative Strength Index/.test(r.textContent))
    expect(rsi.dataset.on).toBe('true')
  })
})

describe('typing filters at once and always offers to build it', () => {
  it('filters every section and puts "Build …" first; Enter on it opens Create Indicator with the words', async () => {
    const { props } = await mount()
    type('pocket')
    expect(sections()[0]).toBe('build')
    expect(rows()[0].textContent).toMatch(/Build “pocket” with Create Indicator/)
    expect(sections()).toContain('shared')
    expect(sections()).not.toContain('house')
    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(props.onCreateIndicator).toHaveBeenCalledWith('pocket')
    expect(props.onClose).toHaveBeenCalled()
  })
  it('nothing to build without a Create Indicator door', async () => {
    await mount({ onCreateIndicator: null })
    type('pocket')
    expect(sections()).not.toContain('build')
  })
})

describe('keyboard and actions', () => {
  it('Up/Down move the highlighted row (aria-activedescendant), Enter on a catalogue row adds it through the library writer', async () => {
    const { props, cs } = await mount()
    type('macd')
    fireEvent.keyDown(input(), { key: 'ArrowDown' })
    const active = document.getElementById(input().getAttribute('aria-activedescendant'))
    expect(active.getAttribute('aria-selected')).toBe('true')
    expect(active.dataset.kind).toBe('catalog')
    fireEvent.keyDown(input(), { key: 'Enter' })
    const next = props.onChange.mock.calls.at(-1)[0]
    expect(definitionVisibility(cs, 'macd', ENGINE_OWNED).state).toBe('absent')
    expect(definitionVisibility(next, 'macd', ENGINE_OWNED).state).toBe('shown')
    expect(screen.getByTestId('indicator-palette-note').textContent).toMatch(/added to the chart/)
  })
  it('Escape in the box closes the window: its list is always open, so the window around it leaves the key to the box', async () => {
    const { props } = await mount()
    fireEvent.keyDown(input(), { key: 'Escape' })
    expect(props.onClose).toHaveBeenCalledTimes(1)
  })
  it('on a row on the chart: Enter edits it, Delete removes it', async () => {
    const { props, id } = await mount()
    type('rsi')
    fireEvent.keyDown(input(), { key: 'ArrowDown' })
    const active = document.getElementById(input().getAttribute('aria-activedescendant'))
    expect(active.dataset.kind).toBe('instance')
    fireEvent.keyDown(input(), { key: 'Delete' })
    const next = props.onChange.mock.calls.at(-1)[0]
    expect(next.indicatorInstances.filter((i) => !isInstanceTombstone(i)).map((i) => i.instanceId)).not.toContain(id)
    fireEvent.click(screen.getAllByTestId('indicator-palette-edit')[0])
    expect(props.onOpenInstanceSettings).toHaveBeenCalledWith(id)
  })
  it('the tabs narrow it; the arrows move between tabs while the box is empty; a drawing tool is picked from Drawings', async () => {
    const { props } = await mount()
    fireEvent.keyDown(input(), { key: 'ArrowRight' })
    expect(screen.getByTestId('indicator-palette-tab-indicators').getAttribute('aria-selected')).toBe('true')
    fireEvent.click(screen.getByTestId('indicator-palette-tab-drawings'))
    expect(sections()).toEqual(['drawings'])
    type('fib')
    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(props.onPickDrawingTool).toHaveBeenCalledWith('fib')
  })
  it('a UCT row opens the library on the UCT list with its name typed; an action runs', async () => {
    const { props } = await mount()
    fireEvent.click(rows().find((r) => r.dataset.kind === 'house'))
    expect(props.onOpenLibrary).toHaveBeenCalledWith({ shelf: 'house', query: 'Distribution Day Count' })
    cleanup()
    const m = await mount()
    fireEvent.click(screen.getByTestId('indicator-palette-tab-actions'))
    fireEvent.click(rows()[0])
    expect(m.props.actions[0].run).toHaveBeenCalled()
  })
  it('the combobox is labelled and owns the listbox', async () => {
    await mount()
    expect(input().getAttribute('role')).toBe('combobox')
    expect(document.getElementById(input().getAttribute('aria-controls')).getAttribute('role')).toBe('listbox')
  })
})

describe('the model (pure)', () => {
  it('oneLine keeps the first sentence and cuts a long one', () => {
    expect(oneLine('First one. Second.')).toBe('First one.')
    expect(oneLine('x'.repeat(200)).length).toBeLessThanOrEqual(93)
    expect(oneLine('', 'fallback')).toBe('fallback')
  })
  it('groups on-chart instances by pane: price, then each own pane', () => {
    const cs0 = addInstance(mergeChartSettings(null), 'rsi', engineRegistry)
    const groups = onChartGroups(cs0, engineRegistry)
    expect(groups.some((g) => /own pane/.test(g.label))).toBe(true)
    expect(paletteSections({ tab: 'actions', query: '', settings: cs0, registry: engineRegistry, extras: {} })).toEqual([])
  })
})
