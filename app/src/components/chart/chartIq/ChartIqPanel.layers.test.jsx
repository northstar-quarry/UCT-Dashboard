// app/src/components/chart/chartIq/ChartIqPanel.layers.test.jsx
//
// (2026-12-29) THE CHART IQ SWITCHES ON BOTH LAYERS OF A WIDGET (../widgetChoices.js). They stay open from ticker to ticker, so
// the hidden layer has them open too, and must not answer for it:
//   P1 Escape is the shown layer's: one binding, and it closes both; after a swap it is the other layer's
//   P2 a narrow window draws them on the page itself (a sheet): one sheet, before and after a swap
//   P3 a note being typed holds the widget on its layer; saved, or on the next ticker, it does not
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BoardVisibilityContext, HIDDEN_QUIET_MS, __resetKeptCatchUpForTests, createBoardVisibility } from '../boardVisibility'
import { LayerChoicesContext, createWidgetChoices } from '../widgetChoices'
import ChartIqPanel from './ChartIqPanel'
import FIX from './__fixtures__/syntheticV6.json'

const quiet = () => act(async () => { await vi.advanceTimersByTimeAsync(HIDDEN_QUIET_MS + 100) })
const at = (i) => within(screen.getByTestId(`layer${i}`))
const open = (i) => at(i).getByTestId('chart-iq-strip').getAttribute('aria-expanded')
function two() {
  const store = createWidgetChoices()
  const vis = [0, 1].map(() => createBoardVisibility({ layer: true, current: true }))
  vis[1].set('hidden')
  const ui = (syms = ['AAA', 'BBB']) => vis.map((v, i) => (
    <BoardVisibilityContext.Provider key={i} value={v}><LayerChoicesContext.Provider value={store.layers[i]}>
      <div data-testid={`layer${i}`}><ChartIqPanel data={{ ...FIX, ticker: syms[i] }} layers={{}} onLayer={() => {}} onClose={() => {}} /></div>
    </LayerChoicesContext.Provider></BoardVisibilityContext.Provider>
  ))
  const h = render(<>{ui()}</>)
  // as useDoubleBuffer swaps: the old one hidden, the new one shown, the choices told
  const swap = (to) => act(() => { vis[1 - to].flip('hidden'); vis[to].flip('visible'); store.shown(to) })
  return { store, swap, move: (syms) => h.rerender(<>{ui(syms)}</>) }
}
const escape = () => act(() => { fireEvent.keyDown(document.body, { key: 'Escape' }) })

let err
const media = window.matchMedia
beforeEach(() => { vi.useFakeTimers(); __resetKeptCatchUpForTests(); err = vi.spyOn(console, 'error') })
afterEach(() => { cleanup(); err.mockRestore(); vi.useRealTimers(); vi.unstubAllGlobals(); window.matchMedia = media })

describe('the Chart IQ switches on a widget with two layers', () => {
  it('P1 Escape closes them on both, from the layer shown, before and after a swap; one binding at a time', async () => {
    const { store, swap } = two()
    fireEvent.click(at(0).getByTestId('chart-iq-strip'))
    await quiet()
    expect([open(0), open(1), store.behind(1)]).toEqual(['true', 'true', null])
    escape()
    await quiet()
    expect([open(0), open(1)]).toEqual(['false', 'false'])
    fireEvent.click(at(0).getByTestId('chart-iq-strip'))
    await quiet()
    swap(1)
    await quiet()
    expect([open(0), open(1)], 'open on the next ticker').toEqual(['true', 'true'])
    escape()
    expect(open(1), 'the layer now shown answers').toBe('false')
    await quiet()
    expect([open(0), store.behind(0)]).toEqual(['false', null])
    expect(err.mock.calls.map((c) => String(c[0])).filter((m) => /shortcut conflict/.test(m))).toEqual([])
  })

  it('P2 a narrow window has one sheet on the page, before and after a swap', async () => {
    window.matchMedia = vi.fn((q) => ({ matches: q === '(max-width: 1024px)', media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }))
    const { swap } = two()
    fireEvent.click(at(0).getByTestId('chart-iq-strip'))
    await quiet()
    expect(screen.getAllByTestId('chart-iq-switches').length).toBe(1)
    swap(1)
    await quiet()
    await quiet()
    expect(screen.getAllByTestId('chart-iq-switches').length).toBe(1)
  })

  it('P3 a note being typed holds the widget on its layer; saved, or on the next ticker, it does not', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_u, o) => ({ ok: true, status: 200, json: async () => ({ vote: 'noise', note: JSON.parse(o.body).note.trim() }) })))
    const { store, move } = two()
    fireEvent.click(at(0).getByTestId('chart-iq-strip'))
    await quiet()
    expect(store.behind(1)).toBe(null)
    fireEvent.click(within(at(0).getByTestId('chart-iq-feedback')).getByRole('button', { name: 'No' }))
    await quiet()
    expect(store.behind(1), 'a vote alone holds nothing').toBe(null)
    fireEvent.change(at(0).getByRole('textbox'), { target: { value: 'the base is older ' } })
    expect(store.behind(1), 'typed, not saved').toBe('open-panel')
    fireEvent.click(at(0).getByText('Save note'))
    await quiet()
    expect(store.behind(1), 'saved').toBe(null)
    fireEvent.change(at(0).getByRole('textbox'), { target: { value: 'the base is older, and wider' } })
    expect(store.behind(1), 'typed on').toBe('open-panel')
    move(['CCC', 'BBB'])
    await quiet()
    expect(store.behind(1), 'the next ticker starts with no note').toBe(null)
  })
})
