// ⚡ (2026-12-04, the owner's board: a widget tab press 40-112 ms; its click rendered and committed the whole board, the tab
// index being board layout state) A TAB PRESS SHOWS ITS TAB AT ONCE FROM THE HOST'S OWN STATE (WidgetHost `pressedTab`); the
// board's layout follows in a transition.
//   L1 a press shows the pressed tab before the board answers (the board stand-in never re-renders the host here)
//   L2 the board is told, with the pressed index
//   L3 the board's own value wins once it hands the host a new widget (the pressed index was only a stand-in)
// Mutation proof: the local override removed (render the board's widget only) -> L1 red; the replace dropped -> L2 red;
// the `from === widgetProp` check removed -> L3 red.
import { render, act, fireEvent } from '@testing-library/react'
import { vi, describe, it, expect } from 'vitest'
import { WorkspaceContext } from './WorkspaceContext'
import WidgetHost from './WidgetHost'

vi.mock('./widgets/ThemesWidget', () => ({ default: () => <div data-testid="body-themes">themes</div> }))
vi.mock('./widgets/ScannerWidget', () => ({ default: () => <div data-testid="body-scanner">scanner</div> }))

const wsValue = { groupSyms: { A: null, B: null, C: null, D: null }, setGroupSym: () => {} }
const host = (widget, onReplaceWidget) => (
  <WorkspaceContext.Provider value={wsValue}>
    <WidgetHost widget={widget} onRemove={() => {}} onColorChange={() => {}} onOptsChange={() => {}} onReplaceWidget={onReplaceWidget} />
  </WorkspaceContext.Provider>
)
const slot = (active) => ({ id: 'w1', type: 'themes', color: 'A', opts: {}, wtabs: [{ id: 'wtS', type: 'scanner', color: 'A', label: 'Scanner', opts: {} }], activeWtab: active })
const shown = (r, name) => { const el = r.queryByTestId(`body-${name}`); return !!el && !el.closest('[hidden], [style*="display: none"]') }
const tab = (r, i) => r.getAllByRole('tab')[i]

describe('a widget tab press', () => {
  it('L1 + L2 shows the pressed tab before the board answers, and tells the board', async () => {
    const onReplace = vi.fn()
    const r = render(host(slot(0), onReplace))
    expect(shown(r, 'themes')).toBe(true)
    await act(async () => { fireEvent.click(tab(r, 1)) })
    expect(shown(r, 'scanner'), 'L1: shown from the host\'s own state').toBe(true)
    expect(shown(r, 'themes')).toBe(false)
    expect(onReplace, 'L2: the board is told').toHaveBeenCalledTimes(1)
    expect(onReplace.mock.calls[0][1].activeWtab).toBe(1)
  })
  it('L3 the board\'s own value wins once it hands a new widget', async () => {
    const r = render(host(slot(0), () => {}))
    await act(async () => { fireEvent.click(tab(r, 1)) })
    expect(shown(r, 'scanner')).toBe(true)
    await act(async () => { r.rerender(host(slot(0), () => {})) })   // the board says Themes (another edit replaced the widget)
    expect(shown(r, 'themes'), 'L3: the board\'s value').toBe(true)
  })
})
