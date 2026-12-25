// A page can add widget types to the Charts frame; it can never replace one, and /charts is unchanged.
import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { HostWidgetsContext } from './hostWidgets'
import { WorkspaceContext } from './WorkspaceContext'
import { WIDGET_TAB_PICKER_TYPES, orderedWidgetTabList, tabLabel } from './widgetTabs'

vi.mock('./widgets/ThemesWidget', () => ({ default: () => <div>the Charts themes widget</div> }))
import WidgetHost from './WidgetHost'
import styles from './ChartsWorkspace.module.css'

const Mine = ({ color, id }) => <div>{`mine ${color} ${id}`}</div>
const HOST = Object.freeze({
  types: { screenX: { component: Mine, props: ({ colorKey, groupId }) => ({ color: colorKey, id: groupId }), label: 'My list', icon: 'screener' }, themes: { component: Mine, props: () => ({}), label: 'Stolen', icon: 'screener' } },
  tabTypes: ['screenX', 'chart'],
})
const ws = { groupSyms: { A: null, B: null, C: null, D: null }, setGroupSym: () => {} }
const draw = (widget, host = HOST, more = {}) => render(
  <HostWidgetsContext.Provider value={host}><WorkspaceContext.Provider value={ws}>
    <WidgetHost widget={{ id: 'w1', color: 'B', opts: {}, ...widget }} uctFrame onRemove={() => {}} onColorChange={() => {}} onOptsChange={() => {}} onReplaceWidget={() => {}} {...more} />
  </WorkspaceContext.Provider></HostWidgetsContext.Provider>)
const offered = () => { fireEvent.click(screen.getByRole('button', { name: 'Add a tab to this widget' })); return within(document.querySelector('[data-wtab-add-menu]')).getAllByRole('button').map(b => b.textContent.trim()) }

describe('the page\'s own types', () => {
  it('draw in the frame, by name, with their colour and id', () => {
    draw({ type: 'screenX' })
    expect(screen.getByText('mine B w1')).toBeInTheDocument()
    expect(screen.getAllByText('My list').length).toBeGreaterThan(0)
  })
  it('are what "Add a tab" offers there', () => {
    draw({ type: 'screenX' })
    const names = offered()
    expect(names[0]).toBe('My list')
    expect(names).toHaveLength(2)
  })
  it('never replace a Charts type', async () => {
    draw({ type: 'themes' })
    expect(await screen.findByText('the Charts themes widget')).toBeInTheDocument()
    expect(screen.queryByText('Stolen')).toBeNull()
  })
  it('name their tabs, unless the member named one', () => {
    const w = { id: 'w1', type: 'screenX', wtabs: [{ id: 't1', type: 'screenX', name: 'Gaps' }, { id: 't2', type: 'chart' }] }
    expect(orderedWidgetTabList(w, HOST.types).map(t => t.label)).toEqual(['My list', 'Gaps', tabLabel('chart')])
    expect(orderedWidgetTabList(w)[0].label).toBe('screenX')
  })
})
it('a type the page adds wears the page\'s light or dark as it is now, until it has a background of its own', () => {
  const frame = opts => { const { container, unmount } = draw({ type: 'screenX', opts }); const c = container.firstChild.className; unmount(); return [c.includes(styles.widgetThemeFollow), c.includes(styles.widgetFrozenLight)] }
  expect(styles.widgetThemeFollow).toBeTruthy()
  expect(frame({})).toEqual([true, false])
  expect(frame({ settings: { fontSize: 13 } })).toEqual([true, false])
  expect(frame({ placedTheme: 'light' })).toEqual([true, false]) // its words follow the page, so its frame is never held back
  expect(frame({ settings: { bg: '#102030' } })).toEqual([false, false])
})
it('without a page adding any, the frame offers what it always did', () => {
  draw({ type: 'themes' }, null)
  expect(offered()).toHaveLength(WIDGET_TAB_PICKER_TYPES.length)
})
