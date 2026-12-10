import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, within, cleanup } from '@testing-library/react'
import WidgetSettingsWindow, { PREVIEW_MAX_SCALE, windowItems, findItem, previewFit } from './WidgetSettingsWindow'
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
  it('lists the widgets in Add widget order with no category labels, numbers repeats, and leaves charts out', () => {
    mount()
    const rail = screen.getByRole('tablist')
    expect(within(rail).getByText('News 1')).toBeTruthy()
    expect(within(rail).getByText('News 2')).toBeTruthy()
    expect(within(rail).queryByText('Chart')).toBeNull()
    expect(within(rail).queryByText('Research')).toBeNull()
    expect(within(rail).queryByText('Market internals')).toBeNull()
    expect(screen.getByText('Your chart is set in Chart settings.')).toBeTruthy()
    expect(screen.queryByLabelText('Find a widget')).toBeNull()   // short list: no search box
  })
  it('a long list gets a search box that filters it', () => {
    const many = Array.from({ length: 10 }, (_, i) => W(`n${i}`, i % 2 ? 'news' : 'notebook'))
    mount({ widgets: many })
    fireEvent.change(screen.getByLabelText('Find a widget'), { target: { value: 'notebook' } })
    const rail = screen.getByRole('tablist')
    expect(within(rail).queryByText(/^News/)).toBeNull()
    expect(within(rail).getAllByText(/^Notebook/).length).toBe(5)
  })
  const openSpacing = () => fireEvent.click(screen.getByRole('button', { name: /^Spacing/ }))
  it('a widget page: its status, the live preview, its settings slot and Spacing folded — no tabs, no Copy look to', () => {
    mount({ page: 'w:n1' })
    expect(screen.queryByTestId('widget-status')).toBeNull()   // no status line while it follows the board
    expect(screen.getByTestId('widget-reset').disabled).toBe(true)   // the one Reset row is always there; nothing to reset yet
    expect(screen.getByTestId('preview').textContent).toBe('news')
    expect(screen.getByTestId('preview').parentElement.hasAttribute('inert')).toBe(true)   // looks live, takes no clicks or focus
    expect(screen.getByTestId('widget-settings-slot')).toBeTruthy()
    expect(screen.queryByTestId('widget-layout-section')).toBeNull()   // folded
    expect(screen.queryByText(/Copy look to/)).toBeNull()
    expect(document.querySelector('[data-page-tab]')).toBeNull()
  })
  it('Spacing writes this widget’s own value, and opens by itself once the widget has one', () => {
    const p = mount({ page: 'w:n1' })
    openSpacing()
    fireEvent.click(screen.getByLabelText(/^Row height for this widget:/))
    fireEvent.click(within(screen.getByRole('listbox')).getByText('Dense'))
    expect(p.onOptsFor).toHaveBeenLastCalledWith('n1', expect.objectContaining({ density: { rows: 'dense' } }))
    cleanup()
    mount({ page: 'w:n1', widgets: [W('n1', 'news', { density: { rows: 'dense' } })] })
    expect(screen.getByTestId('widget-layout-section')).toBeTruthy()
  })
  it('a widget with its own look says so, and Reset clears its colors, spacing and chart exception', () => {
    const settings = { ...newsDefaultsForTheme('dark'), bg: '#123456', upColor: '#00ff00' }
    const p = mount({ page: 'w:n1', widgets: [W('n1', 'news', { settings, density: { rows: 'dense' }, ownLook: true, keep: 1 })] },
      { setMatchChart: vi.fn(), matchChart: { on: true } })
    expect(screen.getByTestId('widget-status').textContent).toMatch(/^Changed from the board/)
    fireEvent.click(screen.getByTestId('widget-reset'))
    expect(p.onOptsFor).toHaveBeenLastCalledWith('n1', { settings: null, keep: 1 })
  })
  it('stepping out of Match the chart alone is its own look too', () => {
    mount({ page: 'w:n1', widgets: [W('n1', 'news', { ownLook: true })] }, { setMatchChart: vi.fn(), matchChart: { on: true } })
    expect(screen.getByTestId('widget-status').textContent).toMatch(/^Changed from the board/)
  })
  it('a shared-preference widget says its settings are shared, not "this widget only"', () => {
    mount({ page: 'w:b1', widgets: [W('b1', 'breadth')] })
    expect(screen.getByText(/^Shared by every Breadth widget/)).toBeTruthy()
    expect(screen.queryByText(/^This widget only/)).toBeNull()
  })
  it('every widget page starts with the same row: Reset, which for a SHARED type also runs its panel reset', () => {
    const onPanelReset = vi.fn()
    const p = mount({ page: 'w:b1', widgets: [W('b1', 'breadth')], onPanelReset })
    expect(screen.getByTestId('widget-top-row')).toBeTruthy()
    const reset = screen.getByTestId('widget-reset')
    expect(reset.disabled).toBe(false)               // shared settings can always be put back
    expect(reset.title).toMatch(/every Breadth setting/)
    fireEvent.click(reset)
    expect(onPanelReset).toHaveBeenCalledTimes(1)
    expect(p.onOptsFor).toHaveBeenLastCalledWith('b1', expect.any(Object))
    cleanup()
    const onPanelReset2 = vi.fn()
    mount({ page: 'w:n1', widgets: [W('n1', 'news', { density: { rows: 'dense' } })], onPanelReset: onPanelReset2 })
    fireEvent.click(screen.getByTestId('widget-reset'))
    expect(onPanelReset2).not.toHaveBeenCalled()      // own settings: Reset's opts write covers them (no double write)
  })
  it('a docked panel draws no reset (it hands its own to the window); off the window it keeps a plain "Reset"', () => {
    const onReset = vi.fn()
    const Probe = () => <span data-testid="rl">{String(useDockedPanel({ onReset }).resetLabel)}</span>
    const slot = document.createElement('div')
    let registered = null
    const dock = { dockedId: 't1', slotEl: slot, open: vi.fn(), setPanelReset: (fn) => { registered = fn } }
    const { unmount } = render(<WidgetDockContext.Provider value={dock}><WidgetIdContext.Provider value="t1"><Probe /></WidgetIdContext.Provider></WidgetDockContext.Provider>)
    expect(screen.getByTestId('rl').textContent).toBe('null')
    registered()
    expect(onReset).toHaveBeenCalledTimes(1)
    unmount()
    expect(registered).toBeNull()                    // handed back when the panel leaves the window
    render(<WidgetDockContext.Provider value={dock}><WidgetIdContext.Provider value="other"><Probe /></WidgetIdContext.Provider></WidgetDockContext.Provider>)
    expect(screen.getByTestId('rl').textContent).toBe('Reset')
  })
  it('one Board page; the old Headers / Charts / Frame pages land on it', () => {
    for (const page of ['looks', 'frame', 'charts']) {
      mount({ page })
      expect(screen.getAllByText('Board').length).toBe(2)   // the rail entry and the page title
      expect(screen.getByRole('tab', { name: /^Board/ }).getAttribute('aria-selected')).toBe('true')
      expect(screen.queryByRole('tab', { name: /Frame|Charts|Headers/ })).toBeNull()
      cleanup()
    }
  })
  it('Board previews a widget of the board, switchable', () => {
    mount({ page: 'looks' })
    expect(screen.getByTestId('preview').textContent).toBe('news')
    fireEvent.click(within(screen.getByRole('group', { name: 'Preview which widget' })).getByText('Watchlist'))
    expect(screen.getByTestId('preview').textContent).toBe('watchlist')
  })
  it('the preview fits the column width, cuts a tall widget at the bottom, and the box hugs the widget', () => {
    // a wide, tall Watchlist (483 x 900) in a 400 x 560 column: width-fit at 78% (fitting the whole widget gave
    // 59% and less), its top part shown, the box the column's full height
    const wide = previewFit({ w: 400, h: 560 }, { w: 483, h: 900 })
    expect(wide.scale).toBeCloseTo(376 / 483, 3)
    expect(wide.cropped).toBe(true)
    expect(wide.boxH).toBe(560 - 22)
    // a short wide widget (New Highs / Lows, 497 x 165): no empty frame above and below it
    const short = previewFit({ w: 400, h: 560 }, { w: 497, h: 165 })
    expect(short.cropped).toBe(false)
    expect(short.boxH).toBeCloseTo(165 * short.scale + 24, 3)
  })
  it('opening Spacing keeps the docked panel mounted (it is portalled into the slot)', () => {
    mount({ page: 'w:n1' })
    const slot = screen.getByTestId('widget-settings-slot')
    openSpacing()
    expect(screen.getByTestId('widget-settings-slot')).toBe(slot)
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
    openSpacing()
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
  // Board page itself (Colors / Size / Style / More options): BoardPage.test.jsx.
  it('Show on board folds the window and Escape closes it', () => {
    const p = mount({ page: 'w:n1' })
    const btn = screen.getByTestId('widget-settings-peek')
    fireEvent.click(btn)
    expect(btn.getAttribute('aria-pressed')).toBe('true')
    expect(screen.queryByTestId('preview')).toBeNull()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(p.onClose).toHaveBeenCalled()
  })
  it('↓ in the rail moves from Board to the first widget', () => {
    const p = mount({ page: 'looks' })
    const looks = screen.getByRole('tab', { name: /^Board/ })
    looks.focus()
    fireEvent.keyDown(looks, { key: 'ArrowDown' })
    expect(p.setPage.mock.calls.at(-1)[0]).toMatch(/^w:/)
  })
})
