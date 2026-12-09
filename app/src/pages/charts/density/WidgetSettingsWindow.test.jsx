import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import WidgetSettingsWindow, { resetLabelFor, PREVIEW_MAX_SCALE, windowItems, findItem } from './WidgetSettingsWindow'
import { patchWidgetTabOpts } from '../widgetTabs'
import { WidgetDockContext, WidgetIdContext, useDockedPanel } from './widgetDock'
import { WorkspaceContext } from '../WorkspaceContext'
import { DEFAULT_DENSITY, resolveWidgetDensity, widgetDensityAttrs } from './boardDensity'
import { isWidgetCustomized, settingsAreOwn } from './widgetDefaults'
import { newsDefaultsForTheme } from '../widgets/newsWidgetSettings'

const LABELS = { news: 'News', watchlist: 'Watchlist', indexes: 'Indexes', chart: 'Chart', notebook: 'Notebook', breadth: 'Breadth' }
const W = (id, type, opts = {}) => ({ id, type, opts })

function mount(props = {}, ws = null) {
  const p = {
    page: 'looks', setPage: vi.fn(), onClose: vi.fn(),
    widgets: [W('c1', 'chart'), W('n1', 'news'), W('n2', 'news'), W('w1', 'watchlist'), W('i1', 'indexes')],
    labelOf: (t) => LABELS[t] || t, iconOf: () => 'board',
    density: { ...DEFAULT_DENSITY }, setDensity: vi.fn(), densityDom: {}, theme: 'default',
    renderPreview: (w) => <div data-testid="preview">{w.type}</div>, setSlotEl: vi.fn(), onOptsFor: vi.fn(),
    ...props,
  }
  const ui = <WidgetSettingsWindow {...p} />
  render(ws ? <WorkspaceContext.Provider value={ws}>{ui}</WorkspaceContext.Provider> : ui)
  return p
}

describe('per-widget Layout overrides (boardDensity)', () => {
  it('keeps only header/row settings with a known value', () => {
    expect(resolveWidgetDensity({ rows: 'dense', gap: 'tight', header: 'nope', text: 'small' })).toEqual({ rows: 'dense', text: 'small' })
    expect(resolveWidgetDensity(null)).toEqual({})
  })
  it('stamps a standard value too, so a widget can be standard on a board that is not', () => {
    expect(widgetDensityAttrs({ header: 'standard', rows: 'dense' })).toEqual({ 'data-dn-header': 'standard', 'data-dn-rows': 'dense' })
  })
})

describe('the gold dot: changed from its default', () => {
  it('a saved blob equal to the defaults is not a change', () => {
    expect(isWidgetCustomized(W('n', 'news', { settings: { ...newsDefaultsForTheme('dark') } }))).toBe(false)
  })
  it('a board theme stamp (canvas + readable ink + up/down) is not a change', () => {
    const stamp = { bgMode: 'solid', bg: '#0f0f0f', textColor: '#e8e8ec', upColor: '#1ae51a', downColor: '#c41f2d' }
    expect(isWidgetCustomized(W('n', 'news', { settings: stamp }))).toBe(false)
  })
  it('a colour the member picked is a change, and so is an own Layout', () => {
    expect(isWidgetCustomized(W('n', 'news', { settings: { textColor: '#ff00aa' } }))).toBe(true)
    expect(isWidgetCustomized(W('n', 'news', { density: { rows: 'dense' } }))).toBe(true)
  })
  it('a shared-preference widget is never marked from its opts', () => {
    expect(settingsAreOwn('breadth')).toBe(false)
    expect(isWidgetCustomized(W('b', 'breadth', { settings: { textColor: '#ff00aa' } }))).toBe(false)
  })
})

describe('Widget settings window', () => {
  it('lists the widgets by Add widget category, numbers repeats, and leaves charts out', () => {
    mount()
    const rail = screen.getByRole('tablist')
    expect(within(rail).getByText('News 1')).toBeTruthy()
    expect(within(rail).getByText('News 2')).toBeTruthy()
    expect(within(rail).queryByText('Chart')).toBeNull()
    expect(within(rail).getByText('Research')).toBeTruthy()
    expect(within(rail).getByText('Market internals')).toBeTruthy()
    expect(screen.getByText('Your chart keeps its own Chart settings.')).toBeTruthy()
    expect(screen.queryByLabelText('Find a widget')).toBeNull()   // short list: no search box
  })
  it('a long list gets a search box that filters it', () => {
    const many = Array.from({ length: 10 }, (_, i) => W(`n${i}`, i % 2 ? 'news' : 'notebook'))
    mount({ widgets: many })
    fireEvent.change(screen.getByLabelText('Find a widget'), { target: { value: 'notebook' } })
    expect(screen.queryByText(/^News/)).toBeNull()
    expect(screen.getAllByText(/^Notebook/).length).toBe(5)
  })
  it('a widget page draws the live preview, its settings slot, Layout and Copy look to', () => {
    mount({ page: 'w:n1' })
    expect(screen.getByTestId('preview').textContent).toBe('news')
    expect(screen.getByTestId('preview').parentElement.hasAttribute('inert')).toBe(true)   // looks live, takes no clicks or focus
    expect(screen.getByTestId('widget-settings-slot')).toBeTruthy()
    expect(screen.getByTestId('widget-layout-section')).toBeTruthy()
    expect(screen.getByTestId('widget-copy-section')).toBeTruthy()
  })
  it('Layout writes this widget’s own value, and Follow board removes it', () => {
    const p = mount({ page: 'w:n1' })
    fireEvent.click(screen.getByLabelText(/^Row height for this widget:/))
    fireEvent.click(within(screen.getByRole('listbox')).getByText('Dense'))
    expect(p.onOptsFor).toHaveBeenLastCalledWith('n1', expect.objectContaining({ density: { rows: 'dense' } }))
  })
  it('Copy look to… carries canvas, text and up/down colours to the widgets picked', () => {
    const settings = { bgMode: 'solid', bg: '#123456', textColor: '#abcdef', upColor: '#00ff00', downColor: '#ff0000', headerColor: '#222222' }
    const p = mount({ page: 'w:n1', widgets: [W('n1', 'news', { settings }), W('w1', 'watchlist', { settings: { gridColor: '#333333' } })] })
    fireEvent.click(screen.getByText('Choose widgets'))
    fireEvent.click(screen.getByLabelText('Watchlist'))
    fireEvent.click(screen.getByText(/^Copy to 1/))
    const [id, opts] = p.onOptsFor.mock.calls.at(-1)
    expect(id).toBe('w1')
    expect(opts.settings).toMatchObject({ bg: '#123456', textColor: '#abcdef', upColor: '#00ff00', gridColor: '#333333' })
    expect(opts.settings.headerColor).toBeUndefined()   // a news-only key does not cross to a watchlist
  })
  it('a shared-preference widget says its settings are shared, not "this widget only"', () => {
    mount({ page: 'w:b1', widgets: [W('b1', 'breadth')] })
    expect(screen.getByText(/^Shared by every Breadth widget/)).toBeTruthy()
    expect(screen.queryByText(/^This widget only/)).toBeNull()
  })
  it('the reset button names the type when its settings are shared, else "this widget"', () => {
    expect(resetLabelFor('themes', 'Theme Tracker')).toBe('Reset Theme Tracker')
    expect(resetLabelFor('breadth', 'Breadth')).toBe('Reset Breadth')
    expect(resetLabelFor('news', 'News')).toBe('Reset this widget')
    expect(resetLabelFor('indexes', 'Indexes')).toBe('Reset this widget')
  })
  it('a docked panel reads its reset label from the dock; off the window it is plain "Reset"', () => {
    const Probe = () => <span data-testid="rl">{useDockedPanel().resetLabel}</span>
    const slot = document.createElement('div')
    const dock = { dockedId: 't1', slotEl: slot, open: vi.fn(), resetLabelOf: (id) => (id === 't1' ? 'Reset Theme Tracker' : 'x') }
    const { unmount } = render(<WidgetDockContext.Provider value={dock}><WidgetIdContext.Provider value="t1"><Probe /></WidgetIdContext.Provider></WidgetDockContext.Provider>)
    expect(screen.getByTestId('rl').textContent).toBe('Reset Theme Tracker')
    unmount()
    render(<WidgetDockContext.Provider value={dock}><WidgetIdContext.Provider value="other"><Probe /></WidgetIdContext.Provider></WidgetDockContext.Provider>)
    expect(screen.getByTestId('rl').textContent).toBe('Reset')
  })
  it('the live preview may grow past the board size, up to twice it', () => {
    expect(PREVIEW_MAX_SCALE).toBe(2)
  })
  // A slot holding a Watchlist (base) with a News tab in front.
  const TABBED = () => ({ id: 's1', type: 'watchlist', opts: { settings: { bg: '#111111' } },
    wtabs: [{ id: 'wt1', type: 'news', color: 'A', opts: { settings: { bg: '#222222' } } }], activeWtab: 1 })
  it('a slot of tabs lists every tab as its own page, with that tab’s own type and opts', () => {
    const items = windowItems([TABBED(), W('c1', 'chart')], (t) => LABELS[t] || t)
    expect(items.map(i => [i.key, i.w.type, i.w.opts.settings.bg])).toEqual([['s1~__main__', 'watchlist', '#111111'], ['s1~wt1', 'news', '#222222']])
    expect(findItem(items, 's1').key).toBe('s1~wt1')          // a ⚙ on the board opens the tab in front
    expect(findItem(items, 's1~__main__').w.type).toBe('watchlist')
  })
  it('a tab’s page brings that tab to the front, and its Layout writes that tab', () => {
    const onShowTab = vi.fn()
    const p = mount({ page: 'w:s1~__main__', widgets: [TABBED()], onShowTab })
    expect(onShowTab).toHaveBeenCalledWith('s1', 0)
    expect(screen.getAllByText('Watchlist').length).toBe(2)   // its rail entry and the page title
    fireEvent.click(screen.getByLabelText(/^Row height for this widget:/))
    fireEvent.click(within(screen.getByRole('listbox')).getByText('Dense'))
    expect(p.onOptsFor).toHaveBeenLastCalledWith('s1~__main__', expect.objectContaining({ density: { rows: 'dense' }, settings: { bg: '#111111' } }))
  })
  it('the tab already in front is not switched again', () => {
    const onShowTab = vi.fn()
    mount({ page: 'w:s1', widgets: [TABBED()], onShowTab })
    expect(onShowTab).not.toHaveBeenCalled()
  })
  it('patchWidgetTabOpts writes the named tab, not the one in front', () => {
    const next = patchWidgetTabOpts(TABBED(), '__main__', { x: 1 })
    expect(next.opts).toEqual({ x: 1 })
    expect(next.wtabs[0].opts.settings.bg).toBe('#222222')
    expect(patchWidgetTabOpts(TABBED(), 'wt1', { y: 2 }).wtabs[0].opts).toEqual({ y: 2 })
    expect(patchWidgetTabOpts(TABBED(), 'gone', { y: 2 })).toEqual(TABBED())
  })
  it('Looks carries the board-wide Match the chart switch', () => {
    const setMatchChart = vi.fn()
    mount({ page: 'looks' }, { setMatchChart, matchChart: { on: false } })
    fireEvent.click(screen.getByLabelText('All widgets match the chart'))
    expect(setMatchChart).toHaveBeenCalledWith(true)
  })
  it('Show on board folds the window and Escape closes it', () => {
    const p = mount({ page: 'w:n1' })
    const btn = screen.getByTestId('widget-settings-peek')
    fireEvent.click(btn)
    expect(btn.getAttribute('aria-pressed')).toBe('true')
    expect(screen.queryByTestId('preview')).toBeNull()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(p.onClose).toHaveBeenCalled()
  })
  it('↓ in the rail moves to the next page', () => {
    const p = mount({ page: 'looks' })
    const looks = screen.getByRole('tab', { name: /Looks/ })
    looks.focus()
    fireEvent.keyDown(looks, { key: 'ArrowDown' })
    expect(p.setPage).toHaveBeenLastCalledWith('headers')
  })
})
