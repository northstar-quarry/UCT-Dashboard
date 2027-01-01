/**
 * The trade page renders its sections from the page layout (P4a Task 6).
 *
 * What follows the head is a list: the panels `resolvePanels(layout, 'trade')` names, in the member's
 * order, shown ones only. With the page-layouts switch off the list is DEFAULT_LAYOUT's; a saved layout is
 * then ignored (and stays stored). A change that did not save says so at the field it was made in, so the
 * sentence is where the member is looking whatever the order is.
 *
 * Panels are found by `data-testid` or heading, and read in DOM order. The sections that own a graph of
 * their own (linked notes, entry context, plan grade, the chart pane, before and after) are stubs here;
 * the result strip, the notes and tags, the executions table and the Compass section are the page's own markup.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'

const { prefsRef, paidRef, navigateSpy, tradesRef } = vi.hoisted(() => ({
  prefsRef: { current: {} },
  paidRef: { current: true },
  navigateSpy: { fn: () => {} },
  tradesRef: { current: null },
}))

vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, useNavigate: () => navigateSpy.fn }
})
vi.mock('../../../../hooks/usePreferences', async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, default: () => ({ prefs: prefsRef.current, setPref: vi.fn(), loading: false }) }
})

// Same support mocks as TradeDetailPage.test.jsx: none of these is under test.
vi.mock('../../featureFlags', () => ({ useFeatureFlag: () => true }))
vi.mock('../../lib/tradeCardPng', () => ({ renderTradeCardPng: vi.fn() }))
vi.mock('../../../../components/chart/chartScreenshot', () => ({
  downloadBlob: vi.fn(),
  copyBlobToClipboard: vi.fn(),
}))
vi.mock('../../lib/sendToJournal', () => ({ sendCaptureToJournal: vi.fn() }))
vi.mock('../../../../components/chart/SymbolSearch', () => ({
  default: ({ sym }) => <button type="button">{sym || 'search'}</button>,
}))
vi.mock('../../hooks/useTradeReview', () => ({
  default: () => ({
    review: null, isLoading: false, generate: vi.fn(), regenerate: vi.fn(),
    feedback: vi.fn(), forget: vi.fn(), reset: vi.fn(), error: null,
  }),
}))
vi.mock('../../../../context/AuthContext', async () => {
  const { createContext } = await import('react')
  return {
    useIsPaid: () => paidRef.current,
    useAuth: () => ({ user: null }),
    AuthContext: createContext({ user: null }),
  }
})
vi.mock('../../hooks/useJ2SelectedAccount', () => ({
  default: () => ({ accountId: 'a1', account: null, accounts: [] }),
}))
vi.mock('../../hooks/useJ2Settings', () => ({
  default: () => ({ settings: { setups: ['VCP', 'HTF'], mistakeTags: ['FOMO'], emotionTags: ['calm'] } }),
}))
vi.mock('../../hooks/useJ2Trades', () => ({
  default: () => ({
    trades: tradesRef.current || [{ id: 't1', symbol: 'NVDA', side: 'Long', setup: 'VCP', entryDate: '2026-05-01' }],
    isLoading: false,
    error: null,
  }),
}))
vi.mock('../TradeReviewCard', () => ({ default: () => <div data-testid="review" /> }))

// The sections that own a graph of their own.
vi.mock('../notebook/LinkedNotesPanel', () => ({ default: () => <div data-testid="p-linkedNotes" /> }))
vi.mock('../EntryContextCard', () => ({ default: () => <div data-testid="p-entryContext" /> }))
vi.mock('./PlanGradeCard', () => ({ default: () => <div data-testid="p-planGrade" /> }))
vi.mock('./TradeBeforeAfter', () => ({ default: () => <div data-testid="p-beforeAfter" /> }))
vi.mock('../../../../components/chart/pane/ChartPane', () => ({ default: () => <div data-testid="p-chart" /> }))

// The Customize editor opens through an eager slot with a lazy import; its own tests are in
// components/layout. Here it is a stub that shows what the page handed it and can report a save.
vi.mock('../layout/PageLayoutEditorSlot', () => ({
  default: ({ page, onClose, onSaved, onFindLayouts }) => (
    <div data-testid="editor-stub" data-page={page}>
      <button type="button" onClick={() => { onSaved?.(); onClose() }}>stub save</button>
      <button type="button" onClick={onClose}>stub cancel</button>
      {onFindLayouts && <button type="button" onClick={onFindLayouts}>stub find</button>}
    </div>
  ),
}))
// P4b: the shared layouts door is a stub that says whether the page holds it open (its own tests are in
// components/layout/LayoutSharingDoors.test.jsx).
vi.mock('../layout/LayoutLibraryDoor', () => ({
  default: ({ open, onClose }) => (open ? (
    <div role="dialog" aria-label="Shared page layouts" data-testid="door-stub">
      <button type="button" onClick={onClose}>stub close library</button>
    </div>
  ) : null),
}))

const T1 = {
  id: 't1', symbol: 'NVDA', side: 'Long', shares: 100,
  entryPrice: 50, exitPrice: 56, originalStop: 50, rMultiple: null,
  pnlDollar: 600, pnlDollarNet: 588, pnlPercent: 0.12, holdDays: 3,
  result: 'Win', setup: 'VCP', entryDate: '2026-05-01', exitDate: '2026-05-04',
  notes: '', source: null, mistakeTags: [], emotionTags: [],
}
// One function for good, as SWR's own: a new one at every draw would send an unsaved note again and again.
const everywhere = vi.hoisted(() => vi.fn())
vi.mock('swr', () => ({
  default: (key) => ({
    data: key === '/api/j2/trades/t1' ? { trade: T1, brokerActivities: [] } : null,
    error: undefined,
    isLoading: false,
    mutate: vi.fn(),
  }),
  useSWRConfig: () => ({ mutate: everywhere }),
}))

import TradeDetailPage from './TradeDetailPage'
import { latchNotebookFlags, __resetNotebookFlags } from '../../lib/offline/notebookFlags'
import { LAYOUT_PREF, PANELS, DEFAULT_LAYOUT } from '../../lib/pageLayouts'
import { forgetTradeSaves } from '../../lib/tradeSaves'

// panel name -> its element in the DOM (null when it is not there)
const byTestId = (id) => (c) => c.querySelector(`[data-testid="${id}"]`)
const headingSection = (text) => (c) =>
  [...c.querySelectorAll('h2')].find((h) => h.textContent === text)?.closest('section') || null
const FINDERS = {
  linkedNotes: byTestId('p-linkedNotes'),
  entryContext: byTestId('p-entryContext'),
  planGrade: byTestId('p-planGrade'),
  outcome: byTestId('trade-outcome-grid'),
  chart: byTestId('p-chart'),
  beforeAfter: byTestId('p-beforeAfter'),
  story: headingSection('Notes and tags'),
  executions: byTestId('trade-executions'),
  review: headingSection('Compass review'),
}

// The panel names under the page root, in DOM order.
function panelOrder(container) {
  const found = Object.entries(FINDERS)
    .map(([name, find]) => [name, find(container)])
    .filter(([, el]) => el)
  found.sort(([, a], [, b]) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))
  return found.map(([name]) => name)
}

// A saved trade list from `[id, shown]` pairs, then every registry panel the pairs did not name, hidden.
const tradeList = (pairs) => {
  const named = new Set(pairs.map(([id]) => id))
  return [
    ...pairs.map(([id, shown]) => ({ id, shown })),
    ...PANELS.trade.filter((p) => !named.has(p.id)).map((p) => ({ id: p.id, shown: false })),
  ]
}
const savedLayout = (pairs) => ({ ...JSON.parse(JSON.stringify(DEFAULT_LAYOUT)), trade: tradeList(pairs) })
const saved = (pairs) => ({ [LAYOUT_PREF]: JSON.stringify(savedLayout(pairs)) })

// What the page shows a member who never changed it (2026-12-28): how it went and the chart, the plan it is measured by,
// what they wrote about it, and then what is seldom read. A card that is often empty no longer stands above the result.
const BASE_ORDER = [
  'outcome', 'chart', 'planGrade', 'story', 'linkedNotes', 'executions', 'beforeAfter', 'review', 'entryContext',
]

function setFlags({ layouts, planGrade = true, beforeAfter = true }) {
  __resetNotebookFlags()
  latchNotebookFlags({
    journal_page_layouts_enabled: layouts,
    notebook_plan_grading_enabled: planGrade,
    notebook_visual_playbook_enabled: beforeAfter,
  })
}

const tree = () => (
  <MemoryRouter initialEntries={['/journal-2-0/trade/t1']}>
    <Routes>
      <Route path="/journal-2-0/trade/:id" element={<TradeDetailPage />} />
    </Routes>
  </MemoryRouter>
)
const renderPage = () => render(tree())

// The lazy sections (plan grade, chart, before and after) arrive a tick after the first paint.
async function lazyArrived(names) {
  for (const n of names) await screen.findByTestId(n)
}

beforeEach(() => {
  forgetTradeSaves()
  prefsRef.current = {}
  paidRef.current = true
  tradesRef.current = null
  navigateSpy.fn = vi.fn()
  setFlags({ layouts: false })
  globalThis.fetch = vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) }))
})

describe('TradeDetailPage renders from the page layout', () => {
  it('the switch off, and on with no saved layout, give the base order', async () => {
    setFlags({ layouts: false })
    const off = renderPage()
    await lazyArrived(['p-planGrade', 'p-chart', 'p-beforeAfter'])
    expect(panelOrder(off.container)).toEqual(BASE_ORDER)
    off.unmount()

    setFlags({ layouts: true })
    prefsRef.current = {}
    const on = renderPage()
    await lazyArrived(['p-planGrade', 'p-chart', 'p-beforeAfter'])
    expect(panelOrder(on.container)).toEqual(BASE_ORDER)
  })

  it('a saved layout with the story first and the chart hidden renders the story before the result, and no chart card', async () => {
    setFlags({ layouts: true })
    prefsRef.current = saved([
      ['story', true], ['chart', false], ['outcome', true], ['beforeAfter', true], ['executions', true],
    ])
    const { container } = renderPage()
    // beforeAfter is lazy like the chart: once it is here, a chart that was going to load would have.
    await lazyArrived(['p-beforeAfter'])
    expect(panelOrder(container)).toEqual(['story', 'outcome', 'beforeAfter', 'executions'])
    expect(container.querySelector('[data-testid="p-chart"]')).toBeNull()
    expect(container.querySelector('[data-testid="trade-outcome-grid"]')).not.toBeNull()
  })

  it('with the switch off a saved layout is ignored', async () => {
    setFlags({ layouts: false })
    prefsRef.current = saved([['story', true], ['chart', false]])
    const { container } = renderPage()
    await lazyArrived(['p-planGrade', 'p-chart', 'p-beforeAfter'])
    expect(panelOrder(container)).toEqual(BASE_ORDER)
  })

  it('an unreadable saved layout falls back to the default order', async () => {
    setFlags({ layouts: true })
    prefsRef.current = { [LAYOUT_PREF]: '{not json' }
    const { container } = renderPage()
    await lazyArrived(['p-planGrade', 'p-chart', 'p-beforeAfter'])
    expect(panelOrder(container)).toEqual(BASE_ORDER)
  })

  // A change that did not save is said at the field it was made in. (It used to be one line above the story, a screen
  // away from the stop field in the result strip.)
  describe('a change that did not save says so where it was made', () => {
    const SAID = 'That was not saved. Nothing is lost: try again.'
    const refuse = () => {
      globalThis.fetch = vi.fn((url, init) => Promise.resolve(init?.method === 'PATCH'
        ? { ok: false, status: 500, json: () => Promise.resolve({}) } : { ok: true, json: () => Promise.resolve({}) }))
    }
    const patches = () => globalThis.fetch.mock.calls.filter(([, i]) => i?.method === 'PATCH').map(([, i]) => JSON.parse(i.body))

    it('a stop: in the result strip', async () => {
      refuse()
      const { container } = renderPage()
      fireEvent.click(screen.getByRole('button', { name: '+ Add stop' }))
      fireEvent.change(screen.getByLabelText('Your stop when you entered'), { target: { value: '47.5' } })
      fireEvent.click(screen.getByRole('button', { name: 'Save' }))
      const said = await screen.findByText(SAID)
      expect(patches()).toEqual([{ originalStop: 47.5 }])
      expect(FINDERS.outcome(container).contains(said)).toBe(true)
      expect(said).toHaveAttribute('role', 'alert')
    })

    it.each([
      ['a tag', () => fireEvent.click(screen.getByRole('button', { name: 'FOMO' })), { mistakeTags: ['FOMO'] }, () => screen.getByRole('group', { name: 'Mistakes' })],
      ['a note', () => { const n = screen.getByLabelText('Notes'); fireEvent.change(n, { target: { value: 'late' } }); fireEvent.blur(n) }, { notes: 'late' }, () => screen.getByLabelText('Notes')],
    ])('%s: right under that field, once', async (_, act, sent, field) => {
      refuse()
      renderPage()
      act()
      const said = await screen.findByText(SAID)
      expect(patches()).toEqual([sent])
      expect(field().nextElementSibling).toBe(said)
      expect(screen.getAllByRole('alert')).toHaveLength(1)
    })

    it('CONTROL: a change that saves says nothing', async () => {
      renderPage()
      fireEvent.click(screen.getByRole('button', { name: 'FOMO' }))
      await waitFor(() => expect(patches()).toHaveLength(1))
      expect(screen.queryByText(SAID)).toBeNull()
    })
  })

  it('a stop that cannot be one is refused before it is sent, and Cancel takes the form away', () => {
    renderPage()
    const add = () => fireEvent.click(screen.getByRole('button', { name: '+ Add stop' }))
    add()
    const type = (v) => { fireEvent.change(screen.getByLabelText('Your stop when you entered'), { target: { value: v } }); fireEvent.click(screen.getByRole('button', { name: 'Save' })) }
    type('0')
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a stop price above 0.')
    type('50')          // the entry price: the sentinel for "no stop"
    expect(screen.getByRole('alert')).toHaveTextContent('The stop has to differ from the entry price.')
    type('52')          // the server refused this one, and the page said "try again"
    expect(screen.getByRole('alert')).toHaveTextContent('On a long trade the stop goes below the entry.')
    expect(globalThis.fetch.mock.calls.filter(([, i]) => i?.method === 'PATCH')).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByLabelText('Your stop when you entered')).toBeNull()
    add()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('a section keeps its own condition: a layout that shows it does not make it appear when its gate is off', async () => {
    setFlags({ layouts: true, planGrade: false, beforeAfter: false })
    paidRef.current = false
    prefsRef.current = saved(PANELS.trade.map((p) => [p.id, true]))
    const { container } = renderPage()
    await lazyArrived(['p-chart'])
    expect(panelOrder(container)).toEqual([
      'outcome', 'chart', 'story', 'linkedNotes', 'executions', 'entryContext',
    ])
  })

  it('a reorder moves a section and does not remount it: an open Executions section stays open', async () => {
    setFlags({ layouts: true })
    prefsRef.current = {}
    const { container, rerender } = renderPage()
    await lazyArrived(['p-planGrade', 'p-chart', 'p-beforeAfter'])
    const before = FINDERS.executions(container)
    fireEvent.click(screen.getByRole('button', { name: 'Executions' }))
    expect(before.querySelector('table')).toBeVisible()

    // The member saves Executions first, the rest in their order.
    prefsRef.current = saved([
      ['executions', true], ['linkedNotes', true], ['entryContext', true], ['planGrade', true], ['outcome', true],
      ['chart', true], ['beforeAfter', true], ['story', true], ['review', true],
    ])
    rerender(tree())
    await waitFor(() => expect(panelOrder(container)[0]).toBe('executions'))

    const after = FINDERS.executions(container)
    expect(after).toBe(before)
    expect(screen.getByRole('button', { name: 'Executions' })).toHaveAttribute('aria-expanded', 'true')
    expect(after.querySelector('table')).toBeVisible()
  })
})

// Customize is in the page's own "…" menu, last but for the delete.
const more = () => screen.getByRole('button', { name: 'More for this trade' })
const customizeRow = () => { fireEvent.click(more()); return screen.queryByRole('menuitem', { name: 'Customize this page' }) }
const customize = () => fireEvent.click(customizeRow())

describe('Customize this page (P4a Task 7)', () => {
  it('with the switch off the menu has no such row', async () => {
    setFlags({ layouts: false })
    renderPage()
    await lazyArrived(['p-chart'])
    expect(customizeRow()).toBeNull()
    expect(screen.getByRole('menuitem', { name: 'Save to Notebook' })).toBeInTheDocument()   // the menu did open
  })

  it('with the switch on it is the menu\'s last row before the delete, and opens nothing until pressed', async () => {
    setFlags({ layouts: true })
    renderPage()
    await lazyArrived(['p-chart'])
    expect(customizeRow()).not.toBeNull()
    expect(screen.getAllByRole('menuitem').slice(-2).map((r) => r.textContent)).toEqual(['Customize this page', 'Delete trade'])
    expect(screen.queryByTestId('editor-stub')).toBeNull()
  })

  it('opens the editor for the trade page; Cancel closes it with no toast', async () => {
    setFlags({ layouts: true })
    renderPage()
    await lazyArrived(['p-chart'])
    customize()
    expect(screen.getByTestId('editor-stub').getAttribute('data-page')).toBe('trade')
    fireEvent.click(screen.getByRole('button', { name: 'stub cancel' }))
    expect(screen.queryByTestId('editor-stub')).toBeNull()
    expect(screen.queryByText('Layout saved.')).toBeNull()
  })

  // P4a final review m6: the page's j / k / arrow keys move between trades. While the Customize sheet is open
  // they do nothing, whatever button inside the sheet has focus.
  it('while the Customize sheet is open the arrow and j / k keys do not change the trade', async () => {
    tradesRef.current = [
      { id: 't0', symbol: 'AMD', side: 'Long', setup: 'VCP', entryDate: '2026-04-28', exitDate: '2026-05-20' },
      { id: 't1', symbol: 'NVDA', side: 'Long', setup: 'VCP', entryDate: '2026-05-01', exitDate: '2026-05-12' },
      { id: 't2', symbol: 'TSLA', side: 'Long', setup: 'VCP', entryDate: '2026-05-06', exitDate: '2026-05-08' },
    ]
    setFlags({ layouts: true })
    renderPage()
    await lazyArrived(['p-chart'])

    // CONTROL: with the sheet closed the keys navigate, so a silent handler cannot pass this test.
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(navigateSpy.fn).toHaveBeenCalledTimes(1)
    navigateSpy.fn.mockClear()

    customize()
    const inSheet = screen.getByRole('button', { name: 'stub save' })
    for (const key of ['ArrowRight', 'ArrowLeft', 'j', 'k']) {
      fireEvent.keyDown(inSheet, { key })
      fireEvent.keyDown(window, { key })
    }
    expect(navigateSpy.fn).not.toHaveBeenCalled()

    // Closed again, the keys work again.
    fireEvent.click(screen.getByRole('button', { name: 'stub cancel' }))
    fireEvent.keyDown(window, { key: 'k' })
    expect(navigateSpy.fn).toHaveBeenCalledTimes(1)
  })

  it('a save closes the editor and "Layout saved." is shown by the page, after the sheet is gone', async () => {
    setFlags({ layouts: true })
    renderPage()
    await lazyArrived(['p-chart'])
    customize()
    fireEvent.click(screen.getByRole('button', { name: 'stub save' }))
    expect(screen.queryByTestId('editor-stub')).toBeNull()
    expect(screen.getByText('Layout saved.')).toBeInTheDocument()
    expect(screen.getByText('Layout saved.').closest('[role="status"]')).not.toBeNull()
  })
})

// P4b Task 8 test 5 and ruling X9: "Find shared layouts" closes Customize and opens the library (one sheet at a
// time), and while the library is open the page's arrow and j / k keys do not change the trade.
describe('Find shared layouts (P4b)', () => {
  it('closes the editor, then opens the library door; one sheet at a time', async () => {
    setFlags({ layouts: true })
    renderPage()
    await lazyArrived(['p-chart'])
    customize()
    fireEvent.click(screen.getByRole('button', { name: 'stub find' }))
    expect(screen.queryByTestId('editor-stub')).toBeNull()
    expect(screen.getByRole('dialog', { name: 'Shared page layouts' })).toBeInTheDocument()
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'stub close library' }))
    expect(screen.queryByTestId('door-stub')).toBeNull()
  })

  // P4b-T8 m2 (D-46 class): the library's opener (Find) unmounts with the editor, so on close focus must be
  // put back on the menu Customize is in, never left on <body>.
  it('closing the library returns focus to the "…" menu\'s button', async () => {
    setFlags({ layouts: true })
    renderPage()
    await lazyArrived(['p-chart'])
    customize()
    const find = screen.getByRole('button', { name: 'stub find' })
    find.focus()
    fireEvent.click(find)
    const close = screen.getByRole('button', { name: 'stub close library' })
    close.focus()
    expect(document.activeElement).toBe(close)          // focus was inside the library
    fireEvent.click(close)
    expect(screen.queryByTestId('door-stub')).toBeNull()
    expect(document.activeElement).toBe(more())
  })

  it('X9: while the library is open the arrow and j / k keys do not change the trade', async () => {
    tradesRef.current = [
      { id: 't0', symbol: 'AMD', side: 'Long', setup: 'VCP', entryDate: '2026-04-28', exitDate: '2026-05-20' },
      { id: 't1', symbol: 'NVDA', side: 'Long', setup: 'VCP', entryDate: '2026-05-01', exitDate: '2026-05-12' },
      { id: 't2', symbol: 'TSLA', side: 'Long', setup: 'VCP', entryDate: '2026-05-06', exitDate: '2026-05-08' },
    ]
    setFlags({ layouts: true })
    renderPage()
    await lazyArrived(['p-chart'])
    fireEvent.keyDown(window, { key: 'ArrowRight' })                     // CONTROL: closed, the keys navigate
    expect(navigateSpy.fn).toHaveBeenCalledTimes(1)
    navigateSpy.fn.mockClear()
    customize()
    fireEvent.click(screen.getByRole('button', { name: 'stub find' }))
    const inSheet = screen.getByRole('button', { name: 'stub close library' })
    for (const key of ['ArrowRight', 'ArrowLeft', 'j', 'k']) {
      fireEvent.keyDown(inSheet, { key })
      fireEvent.keyDown(window, { key })
    }
    expect(navigateSpy.fn).not.toHaveBeenCalled()
    fireEvent.click(inSheet)
    fireEvent.keyDown(window, { key: 'k' })
    expect(navigateSpy.fn).toHaveBeenCalledTimes(1)
  })
})

// The page's keys are for the page. An arrow in an open menu moves in the menu, and Esc closes the window it is pressed in:
// a page that also went back took the member off the trade while they were only closing a menu.
describe('the keys do nothing while something is open over the page', () => {
  beforeEach(() => {
    tradesRef.current = [
      { id: 't0', symbol: 'AMD', side: 'Long', setup: 'VCP', entryDate: '2026-04-28', exitDate: '2026-05-20' },
      { id: 't1', symbol: 'NVDA', side: 'Long', setup: 'VCP', entryDate: '2026-05-01', exitDate: '2026-05-12' },
      { id: 't2', symbol: 'TSLA', side: 'Long', setup: 'VCP', entryDate: '2026-05-06', exitDate: '2026-05-08' },
    ]
  })
  const keys = (el) => { for (const key of ['ArrowRight', 'ArrowLeft', 'j', 'k', 'Escape']) fireEvent.keyDown(el, { key }) }

  it('CONTROL: with nothing open each of them moves', async () => {
    renderPage()
    await lazyArrived(['p-chart'])
    keys(window)
    expect(navigateSpy.fn.mock.calls.map(([to]) => to)).toEqual([
      '/journal-2-0/trade/t2', '/journal-2-0/trade/t0', '/journal-2-0/trade/t2', '/journal-2-0/trade/t0', -1,
    ])
  })

  // React draws between two listeners, so a menu that closes on Escape is out of the page before the key has reached the window.
  it.each(['menu', 'listbox', 'dialog'])('a %s that closes on that very key keeps the page too', async (role) => {
    renderPage()
    await lazyArrived(['p-chart'])
    const layer = document.body.appendChild(Object.assign(document.createElement('div'), { tabIndex: -1 }))
    layer.setAttribute('role', role)
    document.addEventListener('keydown', () => layer.remove(), { once: true })
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(layer.isConnected).toBe(false)
    expect(navigateSpy.fn).not.toHaveBeenCalled()
    fireEvent.keyDown(document.body, { key: 'Escape' })                  // CONTROL: the next one is the page's
    expect(navigateSpy.fn.mock.calls.map(([to]) => to)).toEqual([-1])
  })

  it.each([
    ['the "…" menu', () => fireEvent.click(more())],
    ['the Research menu', () => fireEvent.click(screen.getByRole('button', { name: 'Research' }))],
    ['the list of setups', () => fireEvent.click(screen.getByRole('button', { name: /Setup/ }))],
  ])('%s: an arrow and Esc stay in it', async (_, open) => {
    renderPage()
    await lazyArrived(['p-chart'])
    open()
    keys(document.activeElement)
    expect(navigateSpy.fn).not.toHaveBeenCalled()
  })

  it('a key something else has used is not used again', async () => {
    renderPage()
    await lazyArrived(['p-chart'])
    const used = (e) => e.preventDefault()
    document.addEventListener('keydown', used, true)
    keys(document.body)
    document.removeEventListener('keydown', used, true)
    expect(navigateSpy.fn).not.toHaveBeenCalled()
  })
})
