// The workspace page, drawn for real over a faked server: what a member sees and what each control asks for.
import { useEffect } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { rememberScroll } from '../../../lib/scrollMemo'
import { ROOM_KEY, forgetRooms, roomOf } from './keptRoom'
import { isFirstRunStageHeld } from '../../../components/firstRun/firstRunStage'

const sample = { on: false }
const prefs = vi.hoisted(() => ({ value: {}, setPref: null, setPrefMerged: null, loading: false, readFailed: false }))
vi.mock('../../../hooks/usePreferences', () => ({
  default: () => ({ prefs: prefs.value, setPref: prefs.setPref, setPrefMerged: prefs.setPrefMerged, loading: prefs.loading, readFailed: prefs.readFailed }),
}))
vi.mock('../hooks/useJ2SelectedAccount', () => ({ default: () => ({ accountId: 'acc-1', account: null, accounts: [], setAccount: () => {} }) }))
// The bar's own two controls have their own tests; here they are only in their place.
vi.mock('../components/accounts/AccountSelector', () => ({ default: () => <span data-testid="account" /> }))
const logged = vi.hoisted(() => ({ under: null }))
vi.mock('../LogTradeButton', async () => {
  const { useImperativeHandle } = await import('react')
  return { default: function LogTrade({ openRef }) {
    useImperativeHandle(openRef, () => (el) => { logged.under = el })
    return <span data-testid="log-trade" />
  } }
})
// Its own test: BoardLead.test.jsx. Here only what it is told about a board that could not be read, and the press on its "Log a trade".
vi.mock('./BoardLead', () => ({ default: ({ unread, today, onLogTrade }) => (
  <>
    {unread && <button type="button" data-testid="unread" data-stale={unread.stale} onClick={() => unread.retry()}>{unread.what}</button>}
    {today && <button type="button" data-testid="first-steps" onClick={onLogTrade}>steps</button>}
  </>
) }))
vi.mock('../../../hooks/useBreakpoint', () => ({ useIsPhone: () => false, useIsTablet: () => false, useIsTouch: () => false }))
vi.mock('react-grid-layout', () => {
  const Grid = ({ children, isDraggable, isResizable, useCSSTransforms }) => <div data-testid="grid" data-on={[isDraggable, isResizable, useCSSTransforms].join()}>{children}</div>
  return { default: Grid, WidthProvider: C => C }
})
vi.mock('react-grid-layout/css/styles.css', () => ({}))
const session = vi.hoisted(() => ({ now: 'postclose' }))
const builder = vi.hoisted(() => ({ opens: [], fail: false }))
vi.mock('../components/notebook/widgetBuilder/openWidgetBuilder.js', () => ({
  openWidgetBuilder: (opts) => {
    if (builder.fail) throw new Error('no')
    builder.opens.push(opts)
    const host = document.createElement('div'); host.setAttribute('data-widget-builder-root', ''); document.body.appendChild(host)
    return () => host.remove()
  },
}))
vi.mock('./sessionNow', () => ({ sessionNow: () => session.now }))
vi.mock('./PartWidget', () => ({
  default: ({ part, opts, onOptsChange, filters }) => (
    <div data-testid="part-widget" data-part={part} data-opts={JSON.stringify(opts || null)} data-view={JSON.stringify(filters?.view || null)}>
      <button type="button" onClick={() => onOptsChange?.({ ...(opts || {}), hiddenMetrics: ['health'] })}>hide health</button>
    </div>
  ),
  BOUND_PARTS: ['trade-log', 'open-book', 'month-calendar'],
}))

// A widget's own window, drawn in place: the real one is a portal into window.open's window. `blocked` plays a
// window the browser or the app refused to open.
const desk = vi.hoisted(() => ({ app: false, blocked: false }))
vi.mock('../../../lib/desktopBridge', async (orig) => ({ ...(await orig()), isDesktopApp: () => desk.app }))
vi.mock('../../charts/popout/PopoutWindow', async () => {
  const { useEffect } = await import('react')
  return { default: function Popout({ title, children, onBlocked }) {
    useEffect(() => { if (desk.blocked) onBlocked?.() }, [])   // eslint-disable-line react-hooks/exhaustive-deps
    return <div data-testid="popout-window" data-title={title}>{children}</div>
  } }
})
import JournalWorkspace, { loadAllOfIt } from './JournalWorkspace'
import { EXAMPLE_NOTE, THESE_ARE_EXAMPLES } from './boardWords'
import { ASK_OWN } from './windows'
import { BOARDS_PREF, boardFromPreset } from './boardModel'
import { TYPES, WIDGET_LIST, cardsFor } from './widgetRegistry'
import { colourVars } from './widgetColours'
import { PRESETS } from './presets'

const number = (label, value) => ({ view: 'number', sourceKey: 'closed_trades', measures: [{ key: 'net_pnl', label, format: 'money' }], rows: [{ values: [value], counts: [3] }], scope: {}, ...explain })
let explain = {}
let posts
let myWidgets
let asks
let creates
let askAnswer
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const ASKED_PLAN = { v: 1, source: 'closed_trades', measures: [{ key: 'win_rate' }], range: { token: 'ytd' }, split: { by: 'setup' }, view: { type: 'bar' } }
function fakeServer() {
  posts = []
  asks = []
  explain = {}
  creates = []
  askAnswer = () => json({ plan: ASKED_PLAN, name: 'Win rate by setup, year to date', payload: { summary: 'Win rate for closed trades by setup, year to date. 42 trades.' } })
  myWidgets = [{ id: 'def-7', name: 'Friday fades' }, { id: 'def-8', name: 'Old one', archived: true }]
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const u = String(url)
    const body = init.body ? JSON.parse(init.body) : null
    if (u.endsWith('/widget-definitions/board')) {
      posts.push(body)
      return new Response(JSON.stringify({ cards: body.cards.map(c => ({ key: c.key, payload: sample.on ? { ...number('Net P&L', 1234), sample: true } : number('Net P&L', 1234) })) }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (u.endsWith('/def-7/archive')) return json({ id: 'def-7', archived: false })
    if (u.endsWith('/widget-definitions/ask')) { asks.push(body); return askAnswer(body) }
    if (u.endsWith('/api/j2/widget-definitions') && init.method === 'POST') {
      creates.push({ body, key: init.headers['Idempotency-Key'] })
      return json({ id: 'def-asked', name: body.name })
    }
    if (u.endsWith('/api/j2/widget-definitions')) return myWidgets ? new Response(JSON.stringify({ widgets: myWidgets }), { status: 200, headers: { 'content-type': 'application/json' } }) : new Response('{}', { status: 500 })
    if (u.endsWith('/widget-definitions/vocabulary')) return json({ measures: [{ key: 'net_pnl', label: 'Net P&L', meaning: 'What you kept after fees.' }] })
    if (u.includes('/vocabulary')) return new Response(JSON.stringify({ field: 'setup', values: ['Flag', 'VCP'] }), { status: 200, headers: { 'content-type': 'application/json' } })
    return new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } })
  })
}
const draw = (url = '/journal', props = {}) => render(
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
    <MemoryRouter initialEntries={[url]}><JournalWorkspace {...props} /></MemoryRouter>
  </SWRConfig>,
)
const lastCards = () => posts[posts.length - 1].cards
const OVERVIEW = PRESETS.find(p => p.id === 'overview')
const onPreset = preset => ({ [BOARDS_PREF]: JSON.stringify({ v: 1, boardId: 'b-1', settings: { sections: 1 }, boards: [boardFromPreset(preset, 'b-1', TYPES)] }) })
// Most of these look at a member on a small board of numbers of their own. `{}` is a member with nothing stored.
const NUMBERS = [['net-pnl', 0, 0, 3, 3], ['win-rate', 3, 0, 3, 3], ['profit-factor', 6, 0, 3, 3], ['equity-curve', 0, 3, 8, 7], ['setup-net', 8, 3, 4, 7]]
const onNumbers = (settings = {}) => ({ [BOARDS_PREF]: JSON.stringify({ v: 1, boardId: 'b-1', settings: { sections: 1, ...settings }, boards: [{ id: 'b-1', name: 'Numbers',
  widgets: NUMBERS.map(([type, x, y, w, h], i) => ({ id: `w-${i + 1}`, type, x, y, w, h })) }] }) })
const boardTabs = () => within(screen.getByRole('tablist', { name: 'Boards' })).getAllByRole('tab')
// Everything a card can do is in its one menu, its settings too; everything about the boards is in one window.
const optionsOf = (title) => { fireEvent.click(screen.getByRole('button', { name: `Options for ${title}` })); return screen.getByTestId('widget-menu') }
const settingsOf = (title, tab = null) => {
  fireEvent.click(within(optionsOf(title)).getByRole('menuitem', { name: `Settings for ${title}` }))
  const panel = screen.getByTestId('widget-settings')
  if (tab) fireEvent.click(within(panel).getByRole('tab', { name: tab }))
  return panel
}
/** A row of the Place page of its settings: a tab, floating, a window of its own, moving it from the keyboard. */
const place = (title, name) => fireEvent.click(within(within(settingsOf(title, 'Place')).getByTestId('widget-place')).getByRole('button', { name }))
const customize = (tab = null) => {
  if (!screen.queryByTestId('customize-window')) fireEvent.click(screen.getByRole('button', { name: 'Customize' }))
  const panel = screen.getByTestId('customize-window')
  if (tab) fireEvent.click(within(panel).getByRole('tab', { name: tab }))
  return panel
}
const find = value => fireEvent.change(screen.getByLabelText('Find a widget, or describe one'), { target: { value } })
const removeFirst = () => {
  fireEvent.click(screen.getAllByRole('button', { name: /^Options for / })[0])
  fireEvent.click(screen.getByRole('menuitem', { name: /^Remove .* from the board$/ }))
}

// The picker shows one part of the list at a time, and a kind of widget unfolds into the ones to pick from.
const section = name => fireEvent.click(within(screen.getByRole('tablist', { name: 'Kinds of widget' })).getByRole('tab', { name }))
const unfold = name => fireEvent.click(within(screen.getByTestId('widget-picker')).getAllByRole('button').find(b => b.hasAttribute('aria-expanded') && b.textContent.startsWith(name)))

beforeEach(() => { window.localStorage.removeItem(ROOM_KEY); forgetRooms(); prefs.value = onNumbers(); prefs.setPref = vi.fn(); prefs.setPrefMerged = vi.fn(); prefs.loading = false; prefs.readFailed = false; fakeServer() })
afterEach(() => { cleanup(); vi.useRealTimers() })

// The grid and the windows come on their own (their own chunks); these tests look at the page once both are in hand.
beforeAll(loadAllOfIt)

describe('the Journal workspace', () => {
  it('opens a new member on the starter boards, the first one chosen', async () => {
    prefs.value = {}
    draw()
    const tabs = boardTabs()
    expect(tabs.map(t => t.textContent)).toEqual(['Today', 'Trades', 'Calendar', 'Notebook', 'Performance', 'Compass'])
    expect(tabs.map(t => t.textContent)).toEqual(PRESETS.filter(p => p.starter).map(p => p.name))
    expect(tabs[0].getAttribute('aria-selected')).toBe('true')
    // two widgets that share a place are one card with tabs
    expect(screen.getAllByTestId('board-widget')).toHaveLength(PRESETS[0].widgets.filter(w => w.tabOf === undefined).length)
  })

  it('holds the "Meet Compass" card back while a board fills the screen, and gives the stage back when it leaves', async () => {
    prefs.value = {}
    const { unmount } = draw()
    await screen.findByRole('tab', { name: 'Today' })
    expect(isFirstRunStageHeld()).toBe(true)
    // the Notebook has a first-run tour of its own, which must not wait behind this board
    fireEvent.click(screen.getByRole('tab', { name: 'Notebook' }))
    await waitFor(() => expect(isFirstRunStageHeld()).toBe(false))
    fireEvent.click(screen.getByRole('tab', { name: 'Performance' }))
    await waitFor(() => expect(isFirstRunStageHeld()).toBe(true))
    unmount()
    expect(isFirstRunStageHeld()).toBe(false)
  })
  it('moves between boards with the arrow keys, wrapping, and focus follows the chosen tab', async () => {
    prefs.value = {}
    draw()
    const names = PRESETS.filter(p => p.starter).map(p => p.name)
    screen.getByRole('tab', { name: names[0] }).focus()
    fireEvent.keyDown(screen.getByRole('tab', { name: names[0] }), { key: 'ArrowRight' })
    await waitFor(() => expect(document.activeElement.textContent).toBe(names[1]))
    expect(screen.getByRole('tab', { name: names[1] }).getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(screen.getByRole('tab', { name: names[1] }), { key: 'ArrowLeft' })
    fireEvent.keyDown(screen.getByRole('tab', { name: names[0] }), { key: 'ArrowLeft' })
    await waitFor(() => expect(document.activeElement.textContent).toBe(names[names.length - 1]))
  })

  it('asks for the whole board in ONE request, with the account and the default range', async () => {
    draw()
    await waitFor(() => expect(posts.length).toBe(1))
    expect(lastCards().map(c => c.key)).toEqual(NUMBERS.map((_, i) => `w-${i + 1}`))
    const net = lastCards().find(c => c.def.measures?.[0]?.key === 'net_pnl' && c.def.view?.type === 'number')
    expect(net.settings).toEqual({ range: { token: 'last_90d' }, accountId: 'acc-1' })
    await waitFor(() => expect(screen.getAllByTestId('engine-widget').length).toBeGreaterThan(0))
  })
  it('the Performance board is one request too: its results strip asks for the catalogue\'s own numbers beside the rest', async () => {
    prefs.value = onPreset(OVERVIEW)
    draw()
    await waitFor(() => expect(posts.length).toBe(1))
    const widgets = boardFromPreset(OVERVIEW, 'b-1', TYPES).widgets
    expect(lastCards().map(c => c.key).sort()).toEqual(widgets.flatMap(w => cardsFor(w, {})).map(c => c.key).sort())
    expect(new Set(lastCards().map(c => c.key)).size).toBe(lastCards().length)
    expect(lastCards().length).toBeLessThanOrEqual(40)                          // what the server answers in one go
    const strip = widgets.find(w => w.type === 'results')
    expect(lastCards().filter(c => c.key.startsWith(`${strip.id}:`)).length).toBeGreaterThan(1)
  })

  it('a door from Insights opens the log on the trades it counted: the filter in the address is the board\'s from the first request on', async () => {
    prefs.value = { [BOARDS_PREF]: JSON.stringify({ v: 1, boardId: 'b-1', settings: { sections: 1, side: 'Long' }, boards: [
      { id: 'b-1', name: 'Numbers', widgets: [{ id: 'w-1', type: 'win-rate', x: 0, y: 0, w: 3, h: 3 }] },
      { id: 'b-2', name: 'Trades', preset: 'trades', changed: true, widgets: [{ id: 'w-2', type: 'trade-log', x: 0, y: 0, w: 12, h: 12 }, { id: 'w-3', type: 'net-pnl', x: 0, y: 12, w: 3, h: 3 }] }] }) }
    draw('/journal/trades?seg=closed&sc_setup=VCP&sc_v=1')
    expect(JSON.parse(screen.getByTestId('part-widget').dataset.view)).toEqual({ range: 'all', accountId: 'acc-1', scope: { setups: ['VCP'] } })
    await waitFor(() => expect(posts.length).toBe(1))
    expect(lastCards()[0].settings).toEqual({ range: { token: 'all' }, accountId: 'acc-1', scope: { setups: ['VCP'] } })
    // and the bar says it, to be dropped like a filter chosen there
    expect(screen.getByRole('button', { name: 'Stop filtering by Setup: VCP' })).toBeTruthy()
  })
  it('hands "All insights" what the bar shows of the board\'s dates and filter, and nothing where the bar shows none or Insights is a board', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-31T15:00:00Z') })
    const run = vi.fn()
    const menu = { items: [{ label: 'All insights', icon: 'chart', run }], newAccount: () => {} }
    const asked = (settings, boards, boardId = 'b-1') => {
      prefs.value = { [BOARDS_PREF]: JSON.stringify({ v: 1, boardId, settings: { sections: 1, ...settings }, boards }) }
      draw('/journal', { menu })
      fireEvent.click(screen.getByRole('button', { name: 'More' }))
      fireEvent.click(screen.getByRole('menuitem', { name: 'All insights' }))
      cleanup()
      return run.mock.calls.at(-1)[1]
    }
    const one = type => ({ id: 'b-1', name: 'One', widgets: [{ id: 'w-1', type, x: 0, y: 0, w: 4, h: 4 }] })
    expect(asked({}, [one('net-pnl')])).toBe('?sc_from=2026-10-03&sc_to=2026-12-31&sc_v=1')
    expect(asked({ range: 'all', side: 'Short', setups: ['Flag'] }, [one('net-pnl')])).toBe('?sc_side=Short&sc_setup=Flag&sc_v=1')
    expect(asked({ range: 'all' }, [one('net-pnl')])).toBe('')
    expect(asked({ side: 'Short' }, [one('month-calendar')]), 'a calendar keeps its own dates').toBe('?sc_side=Short&sc_v=1')
    expect(asked({ side: 'Short' }, [one('today-note')]), 'nothing on this board is filtered').toBe('')
    expect(asked({ side: 'Short' }, [one('net-pnl'), { id: 'b-2', name: 'Insights', widgets: [{ id: 'w-2', type: 'insights-page', x: 0, y: 0, w: 12, h: 12 }] }]), 'that board has the filter already').toBe('')
  })

  it('a picture can be taken of a board; the tab that is the Notebook\'s own page does not offer one that could only fail', () => {
    const offered = (boards, url) => {
      prefs.value = { [BOARDS_PREF]: JSON.stringify({ v: 1, boardId: 'b-1', settings: { sections: 1 }, boards }) }
      draw(url, { page: <p>The Notebook</p>, menu: { items: [{ label: 'All insights', icon: 'chart', run: () => {} }], newAccount: () => {} } })
      fireEvent.click(screen.getByRole('button', { name: 'More' }))
      const found = screen.queryByRole('menuitem', { name: 'Picture of this board' }) !== null
      cleanup()
      return found
    }
    expect(offered([{ id: 'b-1', name: 'One', widgets: [{ id: 'w-1', type: 'net-pnl', x: 0, y: 0, w: 4, h: 4 }] }], '/journal')).toBe(true)
    expect(offered([boardFromPreset(PRESETS.find(p => p.id === 'notebook'), 'b-1', TYPES)], '/journal/notebook')).toBe(false)
  })

  it('"Log a trade" of the first steps opens the menu of the bar\'s own button, under the one that was pressed', async () => {
    prefs.value = { [BOARDS_PREF]: JSON.stringify({ v: 1, boardId: 'b-1', settings: { sections: 1 }, boards: [
      { id: 'b-1', name: 'Today', preset: 'today', changed: true, widgets: [{ id: 'w-1', type: 'net-pnl', x: 0, y: 0, w: 3, h: 3 }] }] }) }
    draw()
    const pressed = await screen.findByTestId('first-steps')
    fireEvent.click(pressed)
    expect(logged.under).toBe(pressed)
  })

  it('a list of the filter window that could not be read says so once, with Try again, and never that the member has none', async () => {
    const answers = globalThis.fetch
    let fails = true
    globalThis.fetch = vi.fn((url, init) => (fails && String(url).includes('/vocabulary?field=') ? Promise.reject(new TypeError('Failed to fetch')) : answers(url, init)))
    draw()
    fireEvent.click(screen.getByRole('button', { name: 'Filter' }))
    const win = await screen.findByTestId('board-filters')
    expect(await within(win).findByText("Couldn't reach the server to load your setups, your mistake tags and your feeling tags.")).toBeTruthy()
    expect(win.textContent).not.toContain('You have not used')
    fails = false
    fireEvent.click(within(win).getByRole('button', { name: 'Try again' }))
    expect(await within(win).findAllByRole('checkbox', { name: 'VCP' })).toHaveLength(3)
    expect(win.textContent).not.toContain("Couldn't")
  })
  it('beside the dates it names what keeps its own: until 2027-01-01 it said that every widget follows them', async () => {
    const said = async (types) => {
      prefs.value = { [BOARDS_PREF]: JSON.stringify({ v: 1, boardId: 'b-1', settings: { sections: 1 }, boards: [{ id: 'b-1', name: 'One', widgets: types.map((w, i) => ({ id: `w-${i + 1}`, x: 0, y: i * 4, w: 4, h: 4, ...(typeof w === 'string' ? { type: w } : w) })) }] }) }
      draw()
      fireEvent.click(screen.getByRole('button', { name: 'Filter' }))
      const words = (await screen.findByTestId('board-filters')).querySelector('p').textContent
      cleanup()
      return words
    }
    const ALL_FOLLOW = 'Every widget on this board that reads trades follows these.'
    expect(await said(['net-pnl', 'win-rate'])).toBe(ALL_FOLLOW)
    expect(await said(['net-pnl', 'recent-trades'])).toBe(`${ALL_FOLLOW} Recent trades keeps its own dates.`)
    expect(await said(['net-pnl', 'recent-trades', { type: 'win-rate', title: 'This year', opts: { range: 'ytd' } }])).toBe(`${ALL_FOLLOW} Recent trades and This year keep their own dates.`)
    expect(await said(['recent-trades'])).toBe(ALL_FOLLOW)                                 // no dates to choose here at all
  })
  it('a filter window with nothing to tick says so when that is the answer', async () => {
    const answers = globalThis.fetch
    globalThis.fetch = vi.fn((url, init) => (String(url).includes('/vocabulary?field=') ? Promise.resolve(new Response(JSON.stringify({ field: 'setup', values: [] }), { status: 200, headers: { 'content-type': 'application/json' } })) : answers(url, init)))
    draw()
    fireEvent.click(screen.getByRole('button', { name: 'Filter' }))
    const win = await screen.findByTestId('board-filters')
    for (const name of ['setup', 'mistake', 'feeling']) expect(await within(win).findByText(`You have not used a ${name} on a trade yet.`)).toBeTruthy()
  })

  describe('two dates of the member\'s own', () => {
    const DATES = { name: /^Date range for this board/ }
    const pick = (label) => {
      fireEvent.click(screen.getByRole('button', DATES))
      fireEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name: label }))
    }
    const choices = () => {
      fireEvent.click(screen.getByRole('button', DATES))
      const said = within(screen.getByRole('listbox')).getAllByRole('option').map(o => o.textContent)
      fireEvent.click(screen.getByRole('button', DATES))
      return said
    }
    const fields = async () => {
      const group = within(await screen.findByRole('group', { name: 'Dates' }))
      return [group.getByLabelText('From'), group.getByLabelText('To')]
    }
    const type = (el, value) => fireEvent.change(el, { target: { value } })
    const rest = () => act(async () => { await vi.advanceTimersByTimeAsync(600) })
    const saved = () => JSON.parse(prefs.setPref.mock.calls.filter(c => c[0] === BOARDS_PREF).at(-1)[1])
    beforeEach(() => { vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: new Date('2026-12-31T15:00:00Z'), shouldAdvanceTime: true }) })
    afterEach(() => vi.useRealTimers())

    it('are in the date menu after "All time"; it opens the filter window at them, with the days the board is on', async () => {
      draw()
      expect(choices().slice(8, 12)).toEqual(['12 months', 'All time', 'Custom dates', 'Last 20 trades'])
      pick('Custom dates')
      const [from, to] = await fields()
      expect([from.value, to.value], 'one with a name goes on with today, so it has no last day').toEqual(['2026-10-03', ''])
      expect(document.activeElement).toBe(from)
      expect(from.max).toBe('2026-12-31')
    })

    it('go to every widget once the typing rests, stand in the menu in words, and are there again after a reload', async () => {
      draw()
      await waitFor(() => expect(posts.length).toBe(1))
      pick('Custom dates')
      const [from, to] = await fields()
      type(from, '2026-03-01')
      type(to, '2026-03-03')
      type(to, '2026-03-31')
      expect(posts, 'not one request for each digit').toHaveLength(1)
      await rest()
      await waitFor(() => expect(lastCards().some(c => c.settings.range?.from)).toBe(true))
      for (const c of lastCards()) if (c.settings.range) expect(c.settings.range).toEqual({ from: '2026-03-01', to: '2026-03-31' })
      expect(posts).toHaveLength(2)
      expect(screen.getByRole('button', DATES).textContent).toContain('Mar 1 to Mar 31')
      expect(choices().slice(8, 13)).toEqual(['12 months', 'All time', 'Mar 1 to Mar 31✓', 'Custom dates', 'Last 20 trades'])
      await waitFor(() => expect(saved().settings.range).toBe('2026-03-01..2026-03-31'))
      pick('This year')
      expect([from.value, to.value], 'chosen in the bar: the fields follow').toEqual(['2026-01-01', ''])
      expect(choices().slice(8, 12)).toEqual(['12 months', 'All time', 'Custom dates', 'Last 20 trades'])
    })

    it('the first after the last is said and changes nothing; both empty are all time; "Done" does not wait', async () => {
      draw()
      await waitFor(() => expect(posts.length).toBe(1))
      pick('Custom dates')
      const [from, to] = await fields()
      type(to, '2026-09-01')
      expect(screen.getByText('The start date is after the end date.')).toBeTruthy()
      expect(from.getAttribute('aria-invalid')).toBe('true')
      await rest()
      expect(posts).toHaveLength(1)
      expect(to.value, 'and stays to be put right').toBe('2026-09-01')
      type(from, '')
      expect(screen.queryByText('The start date is after the end date.')).toBeNull()
      type(to, '')
      fireEvent.click(within(screen.getByTestId('board-filters')).getByRole('button', { name: 'Done' }))
      expect(screen.getByRole('button', DATES).textContent).toContain('All time')
    })

    it('a board that follows no dates is not asked for any', async () => {
      prefs.value = { [BOARDS_PREF]: JSON.stringify({ v: 1, boardId: 'b-1', settings: { sections: 1 }, boards: [{ id: 'b-1', name: 'Mine', widgets: [{ id: 'w-1', type: 'month-calendar', x: 0, y: 0, w: 4, h: 4 }] }] }) }
      draw()
      expect(screen.queryByRole('button', DATES)).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: 'Filter' }))
      expect(await screen.findByRole('group', { name: 'Setup' })).toBeTruthy()
      expect(screen.queryByRole('group', { name: 'Dates' })).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: 'Filter' }))
      expect(screen.queryByTestId('board-filters'), 'pressed again it closes').toBeNull()
    })
  })

  it('a window gives the keyboard back to the button that opened it, every time', async () => {
    draw()
    const filter = screen.getByRole('button', { name: 'Filter' })
    for (let i = 0; i < 4; i += 1) {
      act(() => filter.focus())
      fireEvent.click(filter)
      const win = await screen.findByTestId('board-filters')
      expect(win.contains(document.activeElement)).toBe(true)
      fireEvent.keyDown(document.activeElement, { key: 'Escape' })
      expect(screen.queryByTestId('board-filters')).toBeNull()
      expect(document.activeElement, `time ${i + 1}`).toBe(filter)
    }
  })
  it('sends a filter to every widget that follows the board', async () => {
    draw()
    await waitFor(() => expect(posts.length).toBe(1))
    fireEvent.click(screen.getByRole('button', { name: 'Filter' }))
    // Their line is there from the start, so the first one ticked does not push the window down under the pointer.
    expect(screen.getByTestId('board-status').textContent).toBe('No filters yet: every trade counts.')
    fireEvent.click(within(await screen.findByRole('group', { name: 'Setup' })).getByRole('checkbox', { name: 'Flag' }))
    await waitFor(() => expect(lastCards().some(c => c.settings.scope)).toBe(true))
    for (const c of lastCards()) expect(c.settings.scope).toEqual({ setups: ['Flag'] })
    // said on the bar, one chip for each, and each is a press away from being dropped
    expect(screen.getByRole('button', { name: 'Filter · 1' })).toBeTruthy()
    fireEvent.click(within(screen.getByRole('group', { name: 'Mistake' })).getByRole('checkbox', { name: 'VCP' }))
    const line = within(screen.getByTestId('board-status'))
    expect(line.getAllByRole('button').map(b => b.getAttribute('aria-label') || b.textContent)).toEqual(['Stop filtering by Setup: Flag', 'Stop filtering by Mistake: VCP', 'Clear filters'])
    fireEvent.click(line.getByRole('button', { name: 'Stop filtering by Mistake: VCP' }))
    expect(line.queryByRole('button', { name: 'Clear filters' })).toBeNull()
    // Clearing goes back to a view already loaded (no new request inside a second): the bar says so.
    fireEvent.click(screen.getByRole('button', { name: 'Stop filtering by Setup: Flag' }))
    expect(screen.getByRole('button', { name: 'Filter' })).toBeTruthy()
    expect(screen.getByTestId('board-status').textContent).toBe('No filters yet: every trade counts.')
    fireEvent.click(within(screen.getByTestId('board-filters')).getByRole('button', { name: 'Done' }))
    expect(screen.queryByTestId('board-status')).toBeNull()
  })

  it('adds a widget from the picker and says so', async () => {
    draw()
    await waitFor(() => expect(posts.length).toBe(1))
    const before = screen.getAllByTestId('board-widget').length
    customize()
    const picker = screen.getByTestId('widget-picker')
    find('drawdown')
    fireEvent.click(picker.querySelector('[data-widget="max-drawdown"]'))
    expect(screen.getAllByTestId('board-widget')).toHaveLength(before + 1)
    expect(within(picker).getByText(/added to Numbers/).getAttribute('role')).toBe('status')
    expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(screen.getAllByTestId('board-widget')).toHaveLength(before)
  })

  it('the picker shows one part at a time, a row for each kind of widget, and the search looks through every one', async () => {
    draw()
    await waitFor(() => expect(posts.length).toBe(1))
    customize()
    const picker = screen.getByTestId('widget-picker')
    const rows = () => [...picker.querySelectorAll('[data-widget]')].map(e => e.dataset.widget)
    expect(rows()).toContain('trade-log')
    expect(rows()).not.toContain('win-rate')
    section('Edge')
    expect(rows()).toContain('long-short')
    expect(rows()).not.toContain('setup-net')
    const kinds = () => within(picker).getAllByRole('button').filter(b => b.hasAttribute('aria-expanded'))
    const reached = new Set(rows())
    for (const name of kinds().map(b => b.textContent)) {
      const row = () => kinds().find(b => b.textContent === name)
      fireEvent.click(row())
      expect(row().getAttribute('aria-expanded')).toBe('true')
      expect(kinds().filter(b => b.getAttribute('aria-expanded') === 'true')).toHaveLength(1)        // one is open at a time
      rows().forEach(id => reached.add(id))
      fireEvent.click(row())
      expect(row().getAttribute('aria-expanded')).toBe('false')
    }
    expect([...reached].sort()).toEqual(WIDGET_LIST.filter(w => w.group === 'Edge').map(w => w.id).sort())     // none is out of reach
    find('kelly')
    expect(rows()).toEqual(['kelly'])
    expect(within(picker).queryByRole('tablist', { name: 'Kinds of widget' })).toBeNull()
  })

  it('a preset the member already has is a tab, not an offer', async () => {
    prefs.value = onPreset(OVERVIEW)
    draw()
    customize('Boards')
    const offered = [...screen.getByTestId('boards-panel').querySelectorAll('[data-preset]')].map(e => e.dataset.preset)
    expect(offered).not.toContain('overview')
    expect(offered).toEqual(PRESETS.filter(p => p.id !== 'overview').map(p => p.id))
    // each says what it is for, in a sentence
    expect(screen.getByTestId('boards-panel').querySelector('[data-preset="notebook"]').textContent).toContain(PRESETS.find(p => p.id === 'notebook').blurb)
  })

  it('is always open to change on a desktop, and at rest a card shows no way to be rid of it', async () => {
    draw()
    await waitFor(() => expect(posts.length).toBe(1))
    expect(screen.queryByRole('button', { name: /Move widgets|Done moving/ })).toBeNull()        // no mode to turn on
    expect(screen.getByTestId('grid').dataset.on).toBe('true,true,false')      // dragged, resized, and never by a transform
    expect(screen.queryByRole('button', { name: /^Remove / })).toBeNull()
    const before = screen.getAllByTestId('board-widget').length
    removeFirst()
    expect(screen.getAllByTestId('board-widget')).toHaveLength(before - 1)
  })
  it('while its widgets are being chosen every card shows its grip and a cross, and neither once the window is closed', async () => {
    draw()
    await waitFor(() => expect(posts.length).toBe(1))
    const cards = () => screen.getAllByTestId('board-widget')
    const grips = () => cards().filter(c => c.querySelector('header').textContent.includes('⋮⋮')).length
    expect(grips()).toBe(0)
    customize()
    expect(grips()).toBe(NUMBERS.length)
    expect(screen.getAllByRole('button', { name: /^Remove / })).toHaveLength(NUMBERS.length)
    fireEvent.click(screen.getByRole('button', { name: 'Remove Win rate' }))
    expect(cards()).toHaveLength(NUMBERS.length - 1)
    // the boards and the look are other tabs of the same window: nothing on the board is being moved there
    customize('Look')
    expect(grips()).toBe(0)
    customize('Widgets')
    fireEvent.click(within(screen.getByTestId('customize-window')).getByRole('button', { name: 'Done' }))
    expect(screen.queryByTestId('customize-window')).toBeNull()
    expect(grips()).toBe(0)
  })
  it('the Customize button opens the one window with everything about the boards, and closes it from any of its tabs', async () => {
    draw()
    const button = screen.getByRole('button', { name: 'Customize' })
    fireEvent.click(button)
    const tabs = within(screen.getByTestId('customize-window')).getByRole('tablist', { name: 'What to change' })
    expect(within(tabs).getAllByRole('tab').map(t => t.textContent)).toEqual(['Widgets', 'Boards', 'Look'])
    expect(screen.getByTestId('widget-picker')).toBeTruthy()
    customize('Boards')
    expect(screen.getByTestId('boards-panel')).toBeTruthy()
    customize('Look')
    expect(screen.getByTestId('journal-settings')).toBeTruthy()
    expect(button.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(button)
    expect(screen.queryByTestId('customize-window')).toBeNull()
    // "+" beside the tabs is the same window, on adding a board
    fireEvent.click(screen.getByRole('button', { name: 'Add a board' }))
    expect(within(screen.getByTestId('boards-panel')).getAllByText(/^(Add a board|This board)$/).map(e => e.textContent)).toEqual(['Add a board', 'This board'])
  })

  it('moves a widget from the keyboard, from its settings', async () => {
    draw()
    await waitFor(() => expect(posts.length).toBe(1))
    const bar = screen.getByRole('group', { name: /^Net P&L widget/ })
    expect(bar.tabIndex).toBe(-1)                                   // not one more Tab stop on every widget
    place('Net P&L', /^Move with the arrow keys/)
    expect(screen.queryByTestId('widget-settings')).toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(bar))
    fireEvent.keyDown(bar, { key: 'ArrowRight' })
    expect(screen.getByTestId('board-said').textContent).toBe('Net P&L moved right.')
    expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy()
  })

  it('gives a widget a range of its own and asks the engine for it', async () => {
    draw()
    await waitFor(() => expect(posts.length).toBe(1))
    const panel = settingsOf('Net P&L')
    fireEvent.click(within(panel).getByRole('button', { name: /Date range/ }))
    fireEvent.click(await screen.findByRole('option', { name: 'This year' }))
    await waitFor(() => expect(lastCards().some(c => c.settings.range?.token === 'ytd')).toBe(true))
    expect(lastCards().filter(c => c.settings.range?.token === 'ytd')).toHaveLength(1)
  })

  it('a card is turned into another of its kind in its settings: the figure changes, its place and its range do not', async () => {
    draw()
    await waitFor(() => expect(posts.length).toBe(1))
    const panel = settingsOf('Net by setup')
    fireEvent.click(within(panel).getByRole('button', { name: /Date range/ }))
    fireEvent.click(await screen.findByRole('option', { name: 'This year' }))
    fireEvent.click(within(panel).getByRole('button', { name: 'Show: Net P&L' }))
    fireEvent.click(await screen.findByRole('option', { name: 'Win rate' }))
    const card = () => screen.getAllByTestId('board-widget').find(w => w.getAttribute('aria-label') === 'Win rate by setup')
    expect(card()).toBeTruthy()
    expect(within(screen.getByTestId('widget-settings')).getByRole('button', { name: 'Show: Win rate' })).toBeTruthy()       // the same window, still open
    const PLAN = WIDGET_LIST.find(w => w.id === 'setup-win-rate').plan
    await waitFor(() => expect(lastCards().find(c => c.key === 'w-5')).toMatchObject({ def: PLAN, settings: { range: { token: 'ytd' } } }))
    // a widget with no others of its kind has nothing to choose
    expect(within(settingsOf('Equity curve')).queryByRole('button', { name: /^Show: / })).toBeTruthy()
  })
  it('a card a ready-made board named takes the name of what it now shows; a name of the member\'s own stays', async () => {
    const named = PRESETS.flatMap(p => p.widgets).find(w => w.title && WIDGET_LIST.some(d => d.id === w.type))
    prefs.value = { [BOARDS_PREF]: JSON.stringify({ v: 1, boardId: 'b-1', settings: { sections: 1 }, boards: [{ id: 'b-1', name: 'Mine', widgets: [
      { id: 'w-1', type: 'hold-expectancy', x: 0, y: 0, w: 4, h: 5, title: named.title }, { id: 'w-2', type: 'hour-net', x: 4, y: 0, w: 4, h: 5, title: 'My mornings' },
      { id: 'w-3', type: 'hour-net', x: 8, y: 0, w: 4, h: 5, title: 'Hour' }] }] }) }                 // what Performance called it until 2026-12-31
    draw()
    const pick = async (title, option) => {
      fireEvent.click(within(settingsOf(title)).getByRole('button', { name: /^Show: / }))
      fireEvent.click(await screen.findByRole('option', { name: option }))
    }
    await pick(named.title, 'Win rate')
    await pick('My mornings', 'Win rate')
    await pick('Hour', 'Win rate')
    expect(screen.getAllByTestId('board-widget').map(w => w.getAttribute('aria-label'))).toEqual(['Win rate by hold time', 'My mornings', 'Win rate by hour opened'])
  })

  it('a widget\'s settings window offers its fine settings, and each one is applied and undone by Reset', async () => {
    draw()
    await waitFor(() => expect(posts.length).toBe(1))
    const panel = settingsOf('Net P&L', 'Look')
    // Before its numbers arrive the widget is known by its plan's view; the frame's settings are always there.
    expect(within(panel).getByRole('checkbox', { name: /Show the title/ }).getAttribute('aria-checked')).toBe('true')
    const frame = () => screen.getAllByTestId('board-widget').find(w => w.getAttribute('aria-label') === 'Net P&L')
    expect(frame().getAttribute('data-head')).toBeNull()
    fireEvent.click(within(panel).getByRole('checkbox', { name: /Show the title/ }))
    expect(frame().getAttribute('data-head')).toBe('off')
    expect(frame().getAttribute('aria-label')).toBe('Net P&L')          // still named for a screen reader
    fireEvent.click(within(panel).getByRole('button', { name: /^Card(?! color)/ }))
    fireEvent.click(await screen.findByRole('option', { name: 'No card' }))
    expect(frame().getAttribute('data-card')).toBe('bare')
    fireEvent.click(within(panel).getByRole('button', { name: 'Reset' }))
    expect(frame().getAttribute('data-head')).toBeNull()
    expect(frame().getAttribute('data-card')).toBeNull()
    expect(within(panel).getByRole('checkbox', { name: /Show the title/ }).getAttribute('aria-checked')).toBe('true')
  })

  it('a widget with no title can still be moved: the dots beside its buttons are its handle', async () => {
    draw()
    await waitFor(() => expect(posts.length).toBe(1))
    settingsOf('Net P&L', 'Look')
    fireEvent.click(within(screen.getByTestId('widget-settings')).getByRole('checkbox', { name: /Show the title/ }))
    fireEvent.click(within(screen.getByTestId('widget-settings')).getByRole('button', { name: 'Done' }))
    const frame = () => screen.getAllByTestId('board-widget').find(w => w.getAttribute('aria-label') === 'Net P&L')
    expect(frame().getAttribute('data-head')).toBe('off')
    expect(frame().querySelector('header').textContent).toContain('⋮⋮')
  })

  it('saves the boards after a change, and never before the stored ones were read', async () => {
    prefs.value = {}
    vi.useFakeTimers({ shouldAdvanceTime: true })
    prefs.loading = true
    const view = draw()
    removeFirst()
    await act(async () => { vi.advanceTimersByTime(1000) })
    expect(prefs.setPref).not.toHaveBeenCalled()
    view.unmount()
    expect(prefs.setPref).not.toHaveBeenCalled()

    prefs.loading = false
    draw()
    removeFirst()
    await act(async () => { vi.advanceTimersByTime(1000) })
    expect(prefs.setPref).toHaveBeenCalledTimes(1)
    expect(prefs.setPref.mock.calls[0][0]).toBe(BOARDS_PREF)
    expect(JSON.parse(prefs.setPref.mock.calls[0][1]).boards[0].widgets).toHaveLength(PRESETS[0].widgets.length - 1)
  })

  it('lets stored boards win over a change made before they arrived, and never writes that change', async () => {
    prefs.value = {}
    vi.useFakeTimers({ shouldAdvanceTime: true })
    prefs.loading = true
    const cache = new Map()
    // A new element each time: handing React the same one back would skip the render.
    const tree = () => (
      <SWRConfig value={{ provider: () => cache, dedupingInterval: 0 }}>
        <MemoryRouter initialEntries={['/journal']}><JournalWorkspace /></MemoryRouter>
      </SWRConfig>
    )
    const view = render(tree())
    removeFirst()
    prefs.loading = false
    prefs.value = { [BOARDS_PREF]: JSON.stringify({ v: 1, boardId: 'b-1', boards: [{ id: 'b-1', name: 'Mine', widgets: [{ id: 'w-1', type: 'net-pnl', x: 0, y: 0, w: 3, h: 3 }] }], settings: { sections: 1 } }) }
    view.rerender(tree())
    expect(boardTabs().map(t => t.textContent)).toEqual(['Mine'])
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
    await act(async () => { vi.advanceTimersByTime(1000) })
    view.unmount()
    expect(prefs.setPref).not.toHaveBeenCalled()
  })

  it('keeps and saves a new member\'s first change once the server says nothing is stored', async () => {
    prefs.value = {}
    vi.useFakeTimers({ shouldAdvanceTime: true })
    prefs.loading = true
    const cache = new Map()
    // A new element each time: handing React the same one back would skip the render.
    const tree = () => (
      <SWRConfig value={{ provider: () => cache, dedupingInterval: 0 }}>
        <MemoryRouter initialEntries={['/journal']}><JournalWorkspace /></MemoryRouter>
      </SWRConfig>
    )
    const view = render(tree())
    removeFirst()
    await act(async () => { vi.advanceTimersByTime(1000) })
    prefs.loading = false
    view.rerender(tree())
    expect(screen.getAllByTestId('board-widget')).toHaveLength(PRESETS[0].widgets.filter(w => w.tabOf === undefined).length - 1)
    await act(async () => { vi.advanceTimersByTime(1000) })
    expect(prefs.setPref).toHaveBeenCalledTimes(1)
  })

  it('writes nothing when the stored boards could not be read', async () => {
    prefs.value = {}
    vi.useFakeTimers({ shouldAdvanceTime: true })
    prefs.readFailed = true
    const view = draw()
    removeFirst()
    await act(async () => { vi.advanceTimersByTime(1000) })
    view.unmount()
    expect(prefs.setPref).not.toHaveBeenCalled()
  })

  it('opens on the boards the member stored', async () => {
    prefs.value = { [BOARDS_PREF]: JSON.stringify({ v: 1, boardId: 'b-2', boards: [
      { id: 'b-1', name: 'Mine', widgets: [{ id: 'w-1', type: 'net-pnl', x: 0, y: 0, w: 3, h: 3 }] },
      { id: 'b-2', name: 'Second', widgets: [{ id: 'w-2', type: 'win-rate', x: 0, y: 0, w: 3, h: 3, title: 'My hit rate' }] },
    ], settings: { sections: 1, range: 'ytd', side: 'Long' } }) }
    draw()
    expect(screen.getAllByRole('tab').map(t => t.textContent)).toEqual(['Mine', 'Second'])
    expect(screen.getByRole('tab', { name: 'Second' }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('heading', { name: 'My hit rate' })).toBeTruthy()
    await waitFor(() => expect(posts.length).toBe(1))
    expect(lastCards()[0].settings).toEqual({ range: { token: 'ytd' }, accountId: 'acc-1', scope: { sides: ['Long'] } })
  })

  it('a board that could not load: every widget says so instead of loading forever, why stands once above them, and asking again brings the figures', async () => {
    const works = globalThis.fetch
    globalThis.fetch = vi.fn(async () => json({ detail: 'boom' }, 500))
    draw()
    const why = await screen.findByTestId('unread')
    expect([why.textContent, why.dataset.stale]).toEqual(["this board's figures", 'false'])
    await waitFor(() => expect(screen.getAllByText("Couldn't load.")).toHaveLength(NUMBERS.length))
    expect(document.body.textContent).not.toMatch(/snapshot/)
    globalThis.fetch = works
    fireEvent.click(why)
    await waitFor(() => expect(screen.queryByTestId('unread')).toBeNull())
    expect(screen.queryAllByText("Couldn't load.")).toHaveLength(0)
  })

  it('draws a piece of the Journal without asking the engine, on the board\'s own filters; one that cannot be narrowed says so', async () => {
    prefs.value = { [BOARDS_PREF]: JSON.stringify({ v: 1, boardId: 'b-1', boards: [{ id: 'b-1', name: 'Mine', widgets: [
      { id: 'w-1', type: 'trade-log', x: 0, y: 0, w: 12, h: 12 }, { id: 'w-2', type: 'net-pnl', x: 0, y: 12, w: 3, h: 3 },
      { id: 'w-3', type: 'open-book', x: 0, y: 15, w: 12, h: 10 }, { id: 'w-4', type: 'week-strip', x: 0, y: 25, w: 12, h: 4 }] }], settings: { sections: 1 } }) }
    draw()
    const [log, book] = screen.getAllByTestId('part-widget')
    expect(log.dataset.part).toBe('trade-log')
    expect(JSON.parse(log.dataset.view)).toEqual({ range: 'last_90d', accountId: 'acc-1', scope: null })
    expect(JSON.parse(book.dataset.view)).toEqual({ range: 'last_90d', accountId: 'acc-1', scope: null })
    await waitFor(() => expect(posts.length).toBe(1))
    expect(lastCards().map(c => c.key)).toEqual(['w-2'])
    expect(screen.queryByTestId('own-filters')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Filter' }))
    fireEvent.click(screen.getByRole('button', { name: /^Side/ }))
    fireEvent.click(await screen.findByRole('option', { name: 'Long' }))
    expect(JSON.parse(log.dataset.view).scope).toEqual({ sides: ['Long'] })
    // what is open now is narrowed by the same side; the week strip shows the whole week and says so
    expect(JSON.parse(book.dataset.view).scope).toEqual({ sides: ['Long'] })
    expect(screen.getAllByTestId('own-filters').map(t => [t.textContent, t.closest('[data-widget]').dataset.widget])).toEqual([['Not filtered', 'week-strip']])
  })

  it('a market widget reads the market: never "not filtered", and its own choice is saved on the board widget', async () => {
    prefs.value = { [BOARDS_PREF]: JSON.stringify({ v: 1, boardId: 'b-1', boards: [{ id: 'b-1', name: 'Mine', widgets: [
      { id: 'w-1', type: 'market-breadth', x: 0, y: 0, w: 12, h: 4 }, { id: 'w-2', type: 'net-pnl', x: 0, y: 4, w: 3, h: 3 }] }], settings: { sections: 1 } }) }
    draw()
    await waitFor(() => expect(posts.length).toBe(1))
    expect(lastCards().map(c => c.key)).toEqual(['w-2'])
    fireEvent.click(screen.getByRole('button', { name: 'Filter' }))
    fireEvent.click(screen.getByRole('button', { name: /^Side/ }))
    fireEvent.click(await screen.findByRole('option', { name: 'Long' }))
    expect(screen.queryByTestId('own-filters')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'hide health' }))
    await waitFor(() => expect(JSON.parse(screen.getByTestId('part-widget').dataset.opts)).toEqual({ hiddenMetrics: ['health'] }))
  })

  it('a card is its name and its figures: one button holds everything it can do, its settings first', async () => {
    draw()
    await waitFor(() => expect(posts.length).toBe(1))
    for (const w of screen.getAllByTestId('board-widget')) {
      const head = w.querySelector('header'), title = w.getAttribute('aria-label')
      expect(head.querySelector('h3').textContent).toBe(title)
      expect(head.querySelectorAll('button')).toHaveLength(1)
      expect(within(optionsOf(title)).getAllByRole('menuitem')[0].getAttribute('aria-label') || '').toBe(`Settings for ${title}`)
      fireEvent.keyDown(screen.getByTestId('widget-menu'), { key: 'Escape' })
    }
  })

  it('lists the widgets the member built, and one added to a board runs by its id under its own name', async () => {
    draw()
    await waitFor(() => expect(posts.length).toBe(1))
    customize()
    section('My widgets')
    const mine = await screen.findByTestId('my-widgets')
    const row = await within(mine).findByRole('button', { name: /Friday fades/ })
    expect(within(mine).queryByText(/Old one/)).toBeNull()                 // an archived widget is not offered
    fireEvent.click(row)
    await waitFor(() => expect(lastCards().some(c => c.defId === 'def-7')).toBe(true))
    const card = lastCards().find(c => c.defId === 'def-7')
    expect('def' in card).toBe(false)
    expect(card.settings.range).toEqual({ token: 'last_90d' })
    expect(card.settings.accountId).toBe('acc-1')
    expect(screen.getAllByTestId('board-widget').some(w => w.textContent.includes('Friday fades'))).toBe(true)
    expect(within(mine).getByText('On this board')).toBeTruthy()
    find('zzzz')
    expect(screen.queryByTestId('my-widgets')).toBeNull()
    expect(screen.getByText('No widget goes by that name.')).toBeTruthy()
  })

  it('says the answer shows example numbers when the member has too few trades of their own', async () => {
    askAnswer = () => json({ plan: ASKED_PLAN, name: 'Win rate by weekday', payload: { summary: '118 trades.', sample: true } })
    draw()
    await waitFor(() => expect(posts.length).toBe(1))
    customize()
    find('win rate by weekday')
    fireEvent.click(within(screen.getByTestId('ask-bar')).getByRole('button', { name: /^Make it from my words/ }))
    const answer = await screen.findByTestId('ask-answer')
    expect(answer.textContent).toContain(THESE_ARE_EXAMPLES)
    expect(answer.textContent).not.toContain(ASK_OWN)
  })
  it('asks in the member\'s own words: the answer is shown first, and only "Add to this board" saves and places it', async () => {
    draw()
    await waitFor(() => expect(posts.length).toBe(1))
    customize()
    expect(screen.queryByTestId('ask-bar')).toBeNull()                     // nothing typed: nothing to ask
    find('  win rate by setup this year ')
    expect(asks).toEqual([])                                               // typing looks through the list, and asks nothing
    fireEvent.click(within(screen.getByTestId('ask-bar')).getByRole('button', { name: /^Make it from my words/ }))
    const answer = await screen.findByTestId('ask-answer')
    expect(asks).toEqual([{ question: 'win rate by setup this year' }])
    expect(answer.textContent).toContain('Win rate by setup, year to date')
    expect(answer.textContent).toContain('Win rate for closed trades by setup, year to date. 42 trades.')
    expect(answer.textContent).toContain(ASK_OWN)
    expect(answer.textContent).not.toContain(THESE_ARE_EXAMPLES)
    expect(creates).toEqual([])                                            // asking saved nothing
    const before = screen.getAllByTestId('board-widget').length
    fireEvent.click(within(answer).getByRole('button', { name: 'Add to this board' }))
    await waitFor(() => expect(lastCards().some(c => c.defId === 'def-asked')).toBe(true))
    expect(creates.length).toBe(1)
    expect(creates[0].body).toEqual({ name: 'Win rate by setup, year to date', plan: ASKED_PLAN })
    expect(creates[0].key).toMatch(/^[0-9a-f-]{36}$/)
    expect(screen.getAllByTestId('board-widget').length).toBe(before + 1)
    expect(screen.queryByTestId('ask-answer')).toBeNull()
    expect(screen.getByText(/Win rate by setup, year to date added to /)).toBeTruthy()
  })

  it('"Not this" drops an answer without saving, and a refusal is said in the server\'s own words', async () => {
    draw()
    customize()
    const ask = () => fireEvent.click(within(screen.getByTestId('ask-bar')).getByRole('button', { name: /^Make it from my words/ }))
    find('win rate by setup')
    ask()
    fireEvent.click(within(await screen.findByTestId('ask-answer')).getByRole('button', { name: 'Not this' }))
    expect(screen.queryByTestId('ask-answer')).toBeNull()
    expect(creates).toEqual([])
    askAnswer = () => json({ detail: { code: 'compass_off', message: 'Asking in your own words comes with Compass. Turn Compass on in Settings to use it.' } }, 403)
    find('what is the weather')
    ask()
    expect(await within(screen.getByTestId('ask-bar')).findByText('Asking in your own words comes with Compass. Turn Compass on in Settings to use it.')).toBeTruthy()
    expect(screen.queryByTestId('ask-answer')).toBeNull()
    askAnswer = () => json({ detail: 'x' }, 500)
    ask()
    expect(await within(screen.getByTestId('ask-bar')).findByText('x')).toBeTruthy()
    // asked whether AI may read it, the member said "Not now": nothing is said, and the row can be pressed again
    askAnswer = () => json({ detail: { code: 'ai_consent_required', providers: ['Anthropic'] } }, 428)
    ask()
    const row = () => within(screen.getByTestId('ask-bar'))
    await waitFor(() => expect(row().getByRole('button', { name: /^Make it from my words/ }).disabled).toBe(false))
    expect(row().getByRole('status').textContent).toBe('')
    // an empty box puts it away
    find('')
    expect(screen.queryByTestId('ask-bar')).toBeNull()
  })
  it('Enter in the search box asks only when no widget goes by those words', async () => {
    draw()
    customize()
    const enter = () => fireEvent.submit(screen.getByLabelText('Find a widget, or describe one').closest('form'))
    find('net')
    enter()
    expect(asks).toEqual([])
    find('how do i do on mondays after a loss')
    expect(screen.getByText('No widget goes by that name.')).toBeTruthy()
    enter()
    await screen.findByTestId('ask-answer')
    expect(asks).toEqual([{ question: 'how do i do on mondays after a loss' }])
  })

  it('"Build your own" opens the builder in place, and the widget it saves is added to this board', async () => {
    builder.opens.length = 0
    draw()
    await waitFor(() => expect(posts.length).toBe(1))
    customize()
    section('My widgets')
    fireEvent.click(await screen.findByTestId('build-your-own'))
    await waitFor(() => expect(builder.opens.length).toBe(1))
    expect(builder.opens[0]).toMatchObject({ editor: null, start: 'examples' })
    expect(typeof builder.opens[0].navigate).toBe('function')
    const before = screen.getAllByTestId('board-widget').length
    // the builder edits a widget the member already had: nothing is added for that
    const { postJson } = await import('../lib/builtWidgets')
    await postJson('/def-7/archive', {})
    await new Promise(r => setTimeout(r, 30))
    expect(screen.getAllByTestId('board-widget').length).toBe(before)
    // then it saves a new one
    myWidgets = [...myWidgets, { id: 'def-built', name: 'Gap fades by hour' }]
    await postJson('', { name: 'Gap fades by hour', plan: ASKED_PLAN })
    await waitFor(() => expect(lastCards().some(c => c.defId === 'def-built')).toBe(true))
    expect(screen.getAllByTestId('board-widget').length).toBe(before + 1)
    expect(screen.getByText(/^Gap fades by hour added to /)).toBeTruthy()
    // the picker's own list shows it without being reopened
    expect(within(screen.getByTestId('my-widgets')).getByText('Gap fades by hour')).toBeTruthy()
    // once the builder has closed, a later save elsewhere adds nothing
    document.querySelector('[data-widget-builder-root]').remove()
    await new Promise(r => setTimeout(r, 1700))
    myWidgets = [...myWidgets, { id: 'def-later', name: 'Later' }]
    await postJson('', { name: 'Later', plan: ASKED_PLAN })
    await new Promise(r => setTimeout(r, 50))
    expect(lastCards().some(c => c.defId === 'def-later')).toBe(false)
  })

  it('says so when the builder cannot be opened', async () => {
    builder.fail = true
    try {
      draw()
      customize()
      section('My widgets')
      fireEvent.click(await screen.findByTestId('build-your-own'))
      expect(await screen.findByText('The builder could not be opened. Try again in a moment.')).toBeTruthy()
    } finally { builder.fail = false }
  })

  it('a widget\'s settings explain it in the server\'s own words: its sentence, what each figure means, range and rows', async () => {
    explain = { summary: 'Net P&L for closed trades in the last 90 days. 3 trades.', rangeLabel: 'Last 90 days', scopeLabel: 'All my accounts', count: 3, sample: false, asOf: '2026-12-09T15:00:00Z', notice: 'Two trades have no fees recorded.',
      // as the engine sends them: a label and no key, except a member's own formula field
      measures: [{ label: 'Net P&L', fmt: 'money' }, { label: 'Net P&L: Conviction', fmt: 'number' }, { label: 'Unlisted', fmt: 'number' }, { key: 'f1', label: 'My ratio', fmt: 'number' }] }
    draw()
    await waitFor(() => expect(posts.length).toBe(1))
    settingsOf('Net P&L')
    const box = await screen.findByTestId('what-this-shows')
    expect(box.textContent).toContain('Net P&L for closed trades in the last 90 days. 3 trades.')
    await within(box).findAllByText('What you kept after fees.')
    const hint = (label) => within(box).getByText(label, { exact: true }).querySelector('span')?.textContent
    expect(hint('Net P&L')).toBe('What you kept after fees.')
    expect(hint('Net P&L: Conviction')).toBe('What you kept after fees.')
    expect(hint('Unlisted')).toBe('')
    expect(hint('My ratio')).toBe('Your own field.')
    expect(box.textContent).toContain('RangeLast 90 days')
    expect(box.textContent).toContain('AccountsAll my accounts')
    expect(box.textContent).toContain('Read3 rows')
    expect(box.textContent).toMatch(/As ofDec 9/)
    expect(box.textContent).toContain('Two trades have no fees recorded.')
    expect(box.textContent).not.toContain('example numbers')
  })

  it('says when a widget is showing example numbers, and explains nothing for a widget with no answer', async () => {
    explain = { summary: 'Net P&L.', sample: true, count: 1 }
    const { unmount } = draw()
    await waitFor(() => expect(posts.length).toBe(1))
    settingsOf('Net P&L')
    const box = await screen.findByTestId('what-this-shows')
    expect(box.textContent).toContain('These are example numbers. Yours replace them once you have 5 closed trades.')
    expect(box.textContent).toMatch(/Read1 row(?!s)/)
    expect(box.textContent).not.toContain('Range')
    unmount()
    globalThis.fetch = vi.fn(async () => json({ detail: { code: 'failed', message: 'x' } }, 500))
    draw()
    await screen.findByRole('button', { name: 'Options for Net P&L' })
    settingsOf('Net P&L')
    expect(screen.queryByTestId('what-this-shows')).toBeNull()
  })

  it('says so when the member has built nothing, or when their widgets cannot be read, with a way to ask again', async () => {
    myWidgets = []
    const { unmount } = draw()
    customize()
    section('My widgets')
    expect(await screen.findByText('You have not built a widget yet.')).toBeTruthy()
    expect(screen.getByTestId('build-your-own')).toBeTruthy()
    unmount()
    myWidgets = null
    draw()
    customize()
    section('My widgets')
    expect(await screen.findByText("Couldn't load your own widgets.")).toBeTruthy()
    expect(screen.queryByText('You have not built a widget yet.')).toBeNull()
    // a search looks through them too, so it says that it could not
    find('friday')
    expect(screen.getByText("Couldn't load your own widgets.")).toBeTruthy()
    find('')
    myWidgets = [{ id: 'def-7', name: 'Friday fades' }]
    fireEvent.click(within(screen.getByTestId('my-widgets')).getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Friday fades')).toBeTruthy()
    expect(screen.queryByText("Couldn't load your own widgets.")).toBeNull()
  })

  it('Look changes the page it sits on, and Restore puts every choice of the tab back, the Journal\'s own look among them', async () => {
    prefs.value = { ...onNumbers({ openOn: 'first' }), journal_density: JSON.stringify({ rows: 'dense', gap: 'tight', legend: 'price', theme: { id: 'midnight-navy', name: 'Midnight navy' }, looks: [{ id: 'l-1', name: 'Mine', values: { rows: 'dense' } }] }) }
    draw()
    customize('Look')
    const win = screen.getByTestId('journal-settings')
    expect(within(win).getByRole('link', { name: /^App theme/ }).getAttribute('href')).toBe('/settings?section=appearance')
    // following the Charts board: its look is not this button's to change, and the tab says so
    expect(within(win).getByRole('button', { name: 'Restore UCT defaults' }).disabled).toBe(true)
    expect(within(win).getByText('The look of your Charts board stays as it is.')).toBeTruthy()
    fireEvent.click(within(win).getByRole('button', { name: /^Look comes from/ }))
    fireEvent.click(await screen.findByRole('option', { name: "This Journal's own" }))
    // what it promises is what a press does: a checklist, a note or a price has no trades to open
    expect(within(win).getByText('On most figures that count your trades. A widget can still turn it off for itself.')).toBeTruthy()
    fireEvent.click(within(win).getByRole('checkbox', { name: /Click a number to open its trades/ }))
    expect(within(win).getByRole('checkbox', { name: /Click a number/ }).getAttribute('aria-checked')).toBe('false')
    await act(async () => { await new Promise(r => setTimeout(r, 600)) })
    const saved = () => JSON.parse(prefs.setPref.mock.calls.filter(c => c[0] === BOARDS_PREF).at(-1)[1]).settings
    expect(saved()).toMatchObject({ openOn: 'first', lookFrom: 'own', noDrill: true })
    fireEvent.click(within(win).getByRole('button', { name: 'Restore UCT defaults' }))
    const [key, updater] = prefs.setPrefMerged.mock.calls.at(-1)
    expect(key).toBe('journal_density')
    // the size, the style and the widget theme are the standard ones; a saved look and the settings of the charts are not this tab's
    expect(updater(prefs.value.journal_density)).toEqual({ legend: 'price', looks: [{ id: 'l-1', name: 'Mine', values: { rows: 'dense' } }] })
    await act(async () => { await new Promise(r => setTimeout(r, 600)) })
    expect(saved()).toMatchObject({ openOn: 'first' })            // chosen on the Boards tab
    for (const gone of ['lookFrom', 'noDrill', 'palette']) expect(saved()).not.toHaveProperty(gone)
    expect(within(win).getByRole('button', { name: 'Restore UCT defaults' }).disabled).toBe(true)
  })
  it('Restore never changes the Charts board: while the Journal wears its look, only the other choices of the tab go back', async () => {
    prefs.value = { ...onNumbers({ noDrill: true }), charts_density: JSON.stringify({ rows: 'dense', theme: { id: 'midnight-navy', name: 'Midnight navy' } }) }
    draw()
    customize('Look')
    const win = screen.getByTestId('journal-settings')
    fireEvent.click(within(win).getByRole('button', { name: 'Restore UCT defaults' }))
    expect(within(win).getByRole('checkbox', { name: /Click a number/ }).getAttribute('aria-checked')).toBe('true')
    expect(prefs.setPrefMerged).not.toHaveBeenCalled()
  })
  it('the up and down colours are the whole app\'s: picked here, they are saved there, and the Journal\'s own old choice goes', async () => {
    const on = settings => ({ [BOARDS_PREF]: JSON.stringify({ v: 1, boardId: 'b-1', settings: { sections: 1, tidy: 1, ...settings }, boards: [{ id: 'b-1', name: 'One', widgets: [{ id: 'w-1', type: 'net-pnl', x: 0, y: 0, w: 3, h: 3 }] }] }) })
    prefs.value = on({ palette: 'blue' })
    draw()
    expect(document.documentElement.dataset.updown, 'chosen on the old Journal page, and still honoured').toBe('blue-orange')
    customize('Look')
    const row = () => within(screen.getByTestId('journal-settings')).getByRole('button', { name: /^Up and down colors/ })
    expect(row().textContent).toMatch(/blue/i)
    fireEvent.click(row())
    fireEvent.click(await screen.findByRole('option', { name: /^Green up/ }))
    expect(prefs.setPref).toHaveBeenCalledWith('updown_colors', 'green-red')
    await act(async () => { await new Promise(r => setTimeout(r, 600)) })
    expect(JSON.parse(prefs.setPref.mock.calls.filter(c => c[0] === BOARDS_PREF).at(-1)[1]).settings).toEqual({ sections: 1, tidy: 1 })
    cleanup()
    expect(document.documentElement.dataset.updown, 'leaving the Journal leaves the app as it was').toBeUndefined()
  })

  it('the board wears the Charts board look, and a look picked here is written to it', async () => {
    // the member's Charts board is on tight gaps, square corners and no shadows: the Journal follows it
    prefs.value = { charts_density: JSON.stringify({ gap: 'tight', corners: 'square', shadows: 'none', theme: { id: 'midnight-navy', name: 'Midnight navy' } }) }
    draw()
    const page = document.querySelector('[data-jboard]')
    expect([page.dataset.dnGap, page.dataset.dnCorners, page.dataset.dnShadows]).toEqual(['tight', 'square', 'none'])
    // its UCT theme colours the cards; the page under them keeps the app's
    expect(page.style.getPropertyValue('--jb-card')).toBe('')
    for (const f of screen.getAllByTestId('board-widget')) {
      expect(f.classList.contains('uct-frame')).toBe(true)
      expect(f.style.getPropertyValue('--jb-card'), f.getAttribute('aria-label')).not.toBe('')
      expect(f.querySelector('[data-uct-header]')).toBeTruthy()
      expect(f.querySelector('[data-chrome="body"]')).toBeTruthy()
    }
    customize('Look')
    const looks = within(screen.getByTestId('journal-look-page')).getByTestId('board-looks')
    fireEvent.click(within(looks).getAllByRole('radio')[1])
    const [key, updater] = prefs.setPrefMerged.mock.calls.at(-1)
    expect(key).toBe('charts_density')
    expect(typeof updater).toBe('function')
  })

  it('offers the settings that change something on a Journal card, in its own words', () => {
    draw()
    customize('Look')
    const page = within(screen.getByTestId('journal-look-page'))
    fireEvent.click(page.getByRole('button', { name: /Setting by setting/ }))
    expect([...document.querySelectorAll('[data-setting]')].map(e => e.dataset.setting)).toEqual(['header', 'footer', 'rows', 'text', 'numbers', 'dividers', 'stripes', 'gap', 'corners', 'borders', 'shadows'])
    expect(page.getByText('Applies to every widget in the Journal, on every device.')).toBeTruthy()
    // the window and the tab are called Customize and Look: nothing in them is called that again
    expect(page.queryByText(/^(Look|Customize)$/)).toBeNull()
  })

  it('a Journal with its own look reads and writes its own copy, never the Charts board', async () => {
    prefs.value = {
      [BOARDS_PREF]: JSON.stringify({ v: 1, boardId: 'b-1', settings: { sections: 1, lookFrom: 'own' }, boards: [{ id: 'b-1', name: 'One', widgets: [{ id: 'w-1', type: 'net-pnl', x: 0, y: 0, w: 3, h: 3 }] }] }),
      charts_density: JSON.stringify({ corners: 'square' }),
      journal_density: JSON.stringify({ corners: 'soft' }),
    }
    draw()
    expect(document.querySelector('[data-jboard]').dataset.dnCorners).toBe('soft')
    customize('Look')
    fireEvent.click(within(screen.getByTestId('board-looks')).getAllByRole('radio')[1])
    expect(prefs.setPrefMerged.mock.calls.at(-1)[0]).toBe('journal_density')
  })

  it('a widget wears its own colours and layout, and its settings window changes and resets them', async () => {
    prefs.value = { [BOARDS_PREF]: JSON.stringify({ v: 1, boardId: 'b-1', settings: { sections: 1 }, boards: [{ id: 'b-1', name: 'One',
      widgets: [{ id: 'w-1', type: 'net-pnl', x: 0, y: 0, w: 3, h: 3, opts: { 'c.bg': '#203040', 'c.up': '#00aaff', 'dn.header': 'compact' } }] }] }) }
    draw()
    const frame = screen.getAllByTestId('board-widget')[0]
    expect(frame.style.getPropertyValue('--jb-card')).toBe('#203040')
    // the colour picked, lightened only as far as it takes to read on the card picked under it
    expect(frame.style.getPropertyValue('--gain')).toBe(colourVars({ bg: '#203040', up: '#00aaff' })['--gain'])
    expect(frame.dataset.dnHeader).toBe('compact')
    const win = settingsOf('Net P&L', 'Look')
    fireEvent.click(within(win).getByRole('button', { name: 'Card color: follow the board' }))
    const layout = within(win).getByTestId('widget-layout')
    expect(within(layout).queryByRole('button', { name: /^Row height/ }), 'a figure has no rows').toBeNull()
    fireEvent.click(within(layout).getByRole('button', { name: /^Text size/ }))
    fireEvent.click(await screen.findByRole('option', { name: 'Large' }))
    await act(async () => { await new Promise(r => setTimeout(r, 600)) })
    const saved = JSON.parse(prefs.setPref.mock.calls.at(-1)[1]).boards[0].widgets[0].opts
    expect(saved).toEqual({ 'c.up': '#00aaff', 'dn.header': 'compact', 'dn.text': 'large' })
    expect(frame.style.getPropertyValue('--jb-card')).toBe('')
    expect(frame.dataset.dnText).toBe('large')
    fireEvent.click(within(win).getByRole('button', { name: 'Reset' }))
    await act(async () => { await new Promise(r => setTimeout(r, 600)) })
    expect(JSON.parse(prefs.setPref.mock.calls.at(-1)[1]).boards[0].widgets[0].opts).toBeUndefined()
  })

  it('a member who saw example numbers last time reads so from the first paint, and not once they have their own', async () => {
    window.localStorage.setItem(ROOM_KEY, JSON.stringify({ 'example:b-1:acc-1': 1 })); forgetRooms()
    draw()
    expect(screen.getByText(EXAMPLE_NOTE), 'before any answer').toBeTruthy()
    await waitFor(() => expect(screen.queryByText(EXAMPLE_NOTE)).toBeNull())      // the answer holds their own numbers
    expect(roomOf('example:b-1:acc-1')).toBe(0)
  })
  it('what another board said last time is not said here: this one may have no example numbers at all', () => {
    window.localStorage.setItem(ROOM_KEY, JSON.stringify({ 'example:b-2:acc-1': 1 })); forgetRooms()
    draw()
    expect(screen.queryByText(EXAMPLE_NOTE)).toBeNull()
  })
  it('example numbers are said once, on the board\'s bar, never as a badge on every card', async () => {
    sample.on = true
    try {
      draw()
      await waitFor(() => expect(screen.getAllByText(EXAMPLE_NOTE)).toHaveLength(1))
      expect(screen.queryByTestId('example-tag')).toBeNull()
    } finally { sample.on = false }
  })

  it('opens on the first board when the member asked for that, whichever board was open last', async () => {
    const boardsOf = (settings) => JSON.stringify({ v: 1, boardId: 'b-2', settings: { sections: 1, ...settings }, boards: [
      { id: 'b-1', name: 'One', widgets: [{ id: 'w-1', type: 'net-pnl', x: 0, y: 0, w: 3, h: 3 }] },
      { id: 'b-2', name: 'Two', widgets: [{ id: 'w-2', type: 'win-rate', x: 0, y: 0, w: 3, h: 3 }] }] })
    prefs.value = { [BOARDS_PREF]: boardsOf({}) }
    const { unmount } = draw()
    expect(screen.getByRole('tab', { name: 'Two' }).getAttribute('aria-selected')).toBe('true')
    unmount()
    prefs.value = { [BOARDS_PREF]: boardsOf({ openOn: 'first' }) }
    draw()
    expect(screen.getByRole('tab', { name: 'One' }).getAttribute('aria-selected')).toBe('true')
  })

  it('opens on the board for the time of day when the member asked for that and set one', async () => {
    const boardsOf = (settings, session) => JSON.stringify({ v: 1, boardId: 'b-1', settings: { sections: 1, ...settings }, boards: [
      { id: 'b-1', name: 'One', widgets: [{ id: 'w-1', type: 'net-pnl', x: 0, y: 0, w: 3, h: 3 }] },
      { id: 'b-2', name: 'Two', ...(session ? { session } : {}), widgets: [{ id: 'w-2', type: 'win-rate', x: 0, y: 0, w: 3, h: 3 }] }] })
    session.now = 'market'
    for (const [settings, held, opens] of [
      [{ openOn: 'session' }, 'market', 'Two'],          // the board for now
      [{ openOn: 'session' }, 'premarket', 'One'],       // a board for another part of the day: where they were
      [{ openOn: 'session' }, null, 'One'],              // no board set for it
      [{}, 'market', 'One'],                             // not asked for
    ]) {
      prefs.value = { [BOARDS_PREF]: boardsOf(settings, held) }
      const { unmount } = draw()
      expect(screen.getByRole('tab', { name: opens }).getAttribute('aria-selected'), JSON.stringify([settings, held])).toBe('true')
      unmount()
    }
  })

  it('sets which part of the day a board is for, from the boards menu', async () => {
    draw()
    customize('Boards')
    const menu = screen.getByTestId('boards-panel')
    fireEvent.click(within(menu).getByRole('button', { name: /^This board is for/ }))
    fireEvent.click(await screen.findByRole('option', { name: 'After the close' }))
    await act(async () => { await new Promise(r => setTimeout(r, 600)) })
    const saved = JSON.parse(prefs.setPref.mock.calls.at(-1)[1]).boards
    expect(saved.map(b => b.session || null)).toEqual(['postclose', ...saved.slice(1).map(() => null)])
  })

  it('says a widget from a newer version needs a reload, and keeps it', async () => {
    prefs.value = { [BOARDS_PREF]: { v: 1, boardId: 'b-1', boards: [{ id: 'b-1', name: 'Mine', widgets: [{ id: 'w-1', type: 'from-the-future', x: 0, y: 0, w: 3, h: 3 }] }], settings: { sections: 1 } } }
    draw()
    expect(screen.getByText(/needs a newer version/)).toBeTruthy()
    expect(posts).toHaveLength(0)
  })

  describe('tabs in a slot, floating, its own window, and the settings window beside the board', () => {
    const seed = (widgets) => { prefs.value = { [BOARDS_PREF]: JSON.stringify({ v: 1, boardId: 'b-1', settings: { sections: 1 }, boards: [{ id: 'b-1', name: 'One', widgets }] }) } }
    const saved = () => JSON.parse(prefs.setPref.mock.calls.at(-1)[1]).boards[0].widgets
    const settle = () => act(async () => { await new Promise(r => setTimeout(r, 600)) })

    it('draws a slot\'s tabs, opens one by click, and keeps the open one', async () => {
      seed([{ id: 'w-1', type: 'net-pnl', x: 0, y: 0, w: 3, h: 3, opts: { tab: 'w-2' } }, { id: 'w-2', type: 'win-rate', x: 3, y: 0, w: 3, h: 3, opts: { dock: 'w-1' } }])
      draw()
      const frames = screen.getAllByTestId('board-widget')
      expect(frames).toHaveLength(1)
      const strip = within(frames[0]).getByRole('tablist', { name: 'Tabs in this slot' })
      const tabs = within(strip).getAllByRole('tab')
      expect(tabs.map(t => t.textContent)).toEqual(['Net P&L', 'Win rate'])
      expect(tabs[1].getAttribute('aria-selected')).toBe('true')
      fireEvent.click(tabs[0])
      await settle()
      expect(saved()[0].opts).toBeUndefined()
      expect(within(screen.getAllByTestId('board-widget')[0]).getAllByRole('tab')[0].getAttribute('aria-selected')).toBe('true')
    })

    it('opens a widget\'s settings beside the board, rings that widget, and goes to another by its own button', async () => {
      seed([{ id: 'w-1', type: 'net-pnl', x: 0, y: 0, w: 3, h: 3, title: 'Mine' }, { id: 'w-2', type: 'win-rate', x: 3, y: 0, w: 3, h: 3 }])
      const { container } = draw()
      const ringed = () => [...container.querySelectorAll('[data-focused]')].map(e => e.getAttribute('aria-label'))
      expect(container.querySelector('[data-beside]')).toBeNull()
      settingsOf('Mine')
      const stage = container.querySelector('[data-beside]')
      expect([...stage.children].map(e => e.dataset.testid || Object.keys(e.dataset)[0])).toEqual(['jboard', 'widget-settings'])
      expect(ringed()).toEqual(['Mine'])
      const next = settingsOf('Win rate', 'Place')
      expect(next.getAttribute('aria-label')).toBe('Win rate')
      expect(ringed()).toEqual(['Win rate'])
      const place = within(next).getByTestId('widget-place')
      fireEvent.click(within(place).getByRole('button', { name: /^Put in a tab of/ }))
      fireEvent.click(await screen.findByRole('option', { name: 'Mine' }))
      await settle()
      expect(saved()).toEqual([
        { id: 'w-1', type: 'net-pnl', x: 0, y: 0, w: 3, h: 3, title: 'Mine', opts: { tab: 'w-2' } },
        { id: 'w-2', type: 'win-rate', x: 3, y: 0, w: 3, h: 3, opts: { dock: 'w-1' } },
      ])
      fireEvent.click(within(screen.getByTestId('widget-place')).getByRole('button', { name: /^Take it out of its tabs/ }))
      await settle()
      expect(saved()[1].opts).toBeUndefined()
      expect(screen.getAllByTestId('board-widget')).toHaveLength(2)
    })

    it('floats a widget over the board and puts it back', async () => {
      seed([{ id: 'w-1', type: 'net-pnl', x: 0, y: 0, w: 3, h: 3 }, { id: 'w-2', type: 'win-rate', x: 3, y: 0, w: 3, h: 3 }])
      draw()
      settingsOf('Win rate', 'Place')
      fireEvent.click(within(screen.getByTestId('widget-place')).getByRole('button', { name: /^Float over the board/ }))
      await settle()
      expect(saved()[1].opts).toMatchObject({ float: true, fx: 24, fy: 24 })
      const floating = screen.getByTestId('floating-widget')
      fireEvent.click(within(floating).getByRole('button', { name: 'Put Win rate back on the board' }))
      await settle()
      expect(saved()[1].opts).toBeUndefined()
      expect(screen.queryByTestId('floating-widget')).toBeNull()
    })

    it('a card\'s menu: Escape closes it and gives focus back, the arrow keys walk it, a click away closes it', () => {
      seed([{ id: 'w-1', type: 'net-pnl', x: 0, y: 0, w: 3, h: 3 }])
      draw()
      const more = screen.getByRole('button', { name: 'Options for Net P&L' })
      fireEvent.click(more)
      const items = within(screen.getByTestId('widget-menu')).getAllByRole('menuitem')
      expect(items.map(i => i.textContent)).toEqual(['Settings', 'Remove from the board'])      // where it stands is a page of its settings
      expect(document.activeElement).toBe(items[0])
      fireEvent.keyDown(items[0], { key: 'ArrowUp' })
      expect(document.activeElement).toBe(items[1])
      fireEvent.keyDown(items[1], { key: 'Escape' })
      expect(screen.queryByTestId('widget-menu')).toBeNull()
      expect(document.activeElement).toBe(more)
      fireEvent.click(more)
      fireEvent.pointerDown(document.body)
      expect(screen.queryByTestId('widget-menu')).toBeNull()
      // Remove from the menu is undoable like any other change
      fireEvent.click(more)
      fireEvent.click(screen.getByRole('menuitem', { name: 'Remove Net P&L from the board' }))
      expect(screen.queryByRole('region', { name: 'Net P&L' })).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
      expect(screen.getByRole('region', { name: 'Net P&L' })).toBeTruthy()
    })

    it('opens a widget in its own window, leaves a note in its place, and brings it back', async () => {
      seed([{ id: 'w-1', type: 'net-pnl', x: 0, y: 0, w: 3, h: 3 }])
      draw()
      place('Net P&L', /^Open in its own window/)
      const popout = screen.getByTestId('popout-window')
      expect(popout.dataset.title).toBe('Net P&L')
      expect(within(popout).getByTestId('board-widget')).toBeTruthy()
      // settings and placement live on the board, and a figure offers nothing else (JournalBoard.ownWindow.test.jsx)
      expect(within(popout).queryByRole('button', { name: /^Options for/ })).toBeNull()
      expect(screen.getByTestId('popped').textContent).toContain('Showing in its own window.')
      await settle()
      expect(saved()[0].opts).toEqual({ pop: true })
      fireEvent.click(screen.getByRole('button', { name: 'Bring it back' }))
      expect(screen.queryByTestId('popout-window')).toBeNull()
      await settle()
      expect(saved()[0].opts).toBeUndefined()
    })

    it('does not offer it for the Notebook, whose lists and menus belong to this page; one left open before is simply on the board', () => {
      seed([{ id: 'w-1', type: 'notebook-page', x: 0, y: 0, w: 8, h: 12, opts: { pop: true } }, { id: 'w-2', type: 'net-pnl', x: 8, y: 0, w: 4, h: 3 }])
      for (const app of [false, true]) {
        desk.app = app
        try {
          draw()
          expect(screen.queryByTestId('popout-window')).toBeNull()
          expect(screen.queryByTestId('was-popped')).toBeNull()
          for (const [name, there] of [['Notebook', false], ['Net P&L', true]]) {
            expect(!!within(within(settingsOf(name, 'Place')).getByTestId('widget-place')).queryByRole('button', { name: /^Open in its own window/ }), name).toBe(there)
          }
        } finally { desk.app = false; cleanup() }
      }
    })

    it('after a reload, offers a widget that was in its own window back, or keeps it on the board', async () => {
      seed([{ id: 'w-1', type: 'net-pnl', x: 0, y: 0, w: 3, h: 3, opts: { pop: true } }, { id: 'w-2', type: 'win-rate', x: 3, y: 0, w: 3, h: 3, opts: { pop: true } }])
      draw()
      expect(screen.queryByTestId('popout-window')).toBeNull()
      const was = screen.getAllByTestId('was-popped')
      expect(was).toHaveLength(2)
      expect(was[0].textContent).toContain('This was open in its own window.')
      fireEvent.click(within(was[0]).getByRole('button', { name: 'Open it again' }))
      expect(screen.getByTestId('popout-window').dataset.title).toBe('Net P&L')
      fireEvent.click(within(screen.getAllByTestId('was-popped')[0]).getByRole('button', { name: 'Keep it here' }))
      await settle()
      expect(saved()[1].opts).toBeUndefined()
      expect(saved()[0].opts).toEqual({ pop: true })
    })

    it('in the desktop app, opens again on its own what was in its own window; a refused window falls back to the offer', async () => {
      seed([{ id: 'w-1', type: 'net-pnl', x: 0, y: 0, w: 3, h: 3, opts: { pop: true } }])
      desk.app = true
      try {
        draw()
        expect(screen.getByTestId('popout-window').dataset.title).toBe('Net P&L')
        expect(screen.getByTestId('popped')).toBeTruthy()
        cleanup()
        desk.blocked = true
        draw()
        expect(screen.queryByTestId('popout-window')).toBeNull()
        expect(screen.getByTestId('was-popped')).toBeTruthy()
      } finally { desk.app = false; desk.blocked = false }
    })

    it('a window the browser blocks is said, and the widget is what it was before the press', async () => {
      seed([{ id: 'w-1', type: 'net-pnl', x: 0, y: 0, w: 3, h: 3 }, { id: 'w-2', type: 'win-rate', x: 3, y: 0, w: 3, h: 3, opts: { pop: true } }])
      desk.blocked = true
      try {
        draw()
        place('Net P&L', /^Open in its own window/)
        expect(screen.queryByTestId('popout-window')).toBeNull()
        expect(screen.getByText(/Your browser blocked the window\. Allow pop-ups for this site/)).toBeTruthy()
        // never open, so nothing on the board says it was: only the other one still makes its offer
        expect(screen.getAllByTestId('was-popped')).toHaveLength(1)
        await settle()
        expect(saved()[0].opts).toBeUndefined()
        fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
        fireEvent.click(screen.getByRole('button', { name: 'Open it again' }))
        expect(screen.getByText(/Your browser blocked the window/)).toBeTruthy()
        expect(screen.getAllByTestId('was-popped'), 'the offer stays').toHaveLength(1)
      } finally { desk.blocked = false }
    })

    it('scrolls the board to the ghost when it lands out of sight, after a short rest on the row', async () => {
      seed([{ id: 'w-1', type: 'net-pnl', x: 0, y: 0, w: 3, h: 3 }])
      const was = window.innerHeight
      const scrolled = vi.fn()
      Element.prototype.scrollIntoView = scrolled
      window.innerHeight = -1          // jsdom lays nothing out: every box reads 0, so "below the fold" is made so
      try {
        draw()
        customize()
        section('Performance')
        unfold('One figure')
        const row = within(screen.getByTestId('widget-picker')).getAllByRole('button').find(b => b.dataset.widget === 'win-rate')
        fireEvent.mouseEnter(row)
        expect(scrolled).not.toHaveBeenCalled()
        await act(async () => { await new Promise(r => setTimeout(r, 400)) })
        expect(scrolled).toHaveBeenCalledWith({ block: 'nearest', behavior: 'smooth' })
      } finally { window.innerHeight = was; delete Element.prototype.scrollIntoView }
    })

    it('shows where a widget will land while the picker points at it, and adds one as a tab', async () => {
      seed([{ id: 'w-1', type: 'net-pnl', x: 0, y: 0, w: 3, h: 3 }])
      draw()
      customize()
      section('Performance')
      unfold('One figure')
      const picker = screen.getByTestId('widget-picker')
      const row = within(picker).getAllByRole('button').find(b => b.dataset.widget === 'win-rate')
      fireEvent.mouseEnter(row)
      expect(screen.getByTestId('ghost')).toBeTruthy()
      fireEvent.mouseLeave(row)
      expect(screen.queryByTestId('ghost')).toBeNull()
      fireEvent.click(within(screen.getByTestId('customize-window')).getByRole('button', { name: 'Close' }))
      place('Net P&L', /^Add a tab here/)
      section('Performance')
      unfold('One figure')
      const tabPicker = screen.getByTestId('widget-picker')
      expect(screen.getByTestId('customize-window').getAttribute('aria-label')).toBe('Add a tab to Net P&L')
      fireEvent.click(within(tabPicker).getAllByRole('button').find(b => b.dataset.widget === 'win-rate'))
      await settle()
      const ws = saved()
      expect(ws[1]).toMatchObject({ type: 'win-rate', opts: { dock: 'w-1' } })
      expect(ws[0].opts).toEqual({ tab: ws[1].id })
    })
  })

  it('a board tab\'s right-click menu renames, moves and deletes; double-click renames in place', async () => {
    prefs.value = { [BOARDS_PREF]: JSON.stringify({ v: 1, boardId: 'b-1', settings: { sections: 1 }, boards: [
      { id: 'b-1', name: 'One', widgets: [] }, { id: 'b-2', name: 'Two', widgets: [] }] }) }
    draw()
    const one = screen.getByRole('tab', { name: 'One' })
    fireEvent.contextMenu(one, { clientX: 40, clientY: 50 })
    const menu = screen.getByTestId('board-tab-menu')
    expect(within(menu).getByRole('menuitem', { name: 'Move left' }).disabled).toBe(true)
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Move right' }))
    expect(screen.getAllByRole('tab').map(t => t.textContent)).toEqual(['Two', 'One'])
    expect(screen.queryByTestId('board-tab-menu')).toBeNull()
    fireEvent.doubleClick(screen.getByRole('tab', { name: 'Two' }))
    const field = screen.getByRole('textbox', { name: 'Board name' })
    fireEvent.change(field, { target: { value: 'Morning' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(screen.getByRole('tab', { name: 'Morning' })).toBeTruthy()
    fireEvent.contextMenu(screen.getByRole('tab', { name: 'Morning' }), { clientX: 10, clientY: 10 })
    fireEvent.click(within(screen.getByTestId('board-tab-menu')).getByRole('menuitem', { name: 'Delete' }))
    expect(screen.getAllByRole('tab').map(t => t.textContent)).toEqual(['One'])
  })
  it('and gives the keyboard back to the tab when it closes; to the open one after a copy or when that board is gone', async () => {
    prefs.value = { [BOARDS_PREF]: JSON.stringify({ v: 1, boardId: 'b-1', settings: { sections: 1 }, boards: [
      { id: 'b-1', name: 'One', widgets: [] }, { id: 'b-2', name: 'Two', widgets: [] }] }) }
    draw()
    const tabOf = name => screen.getByRole('tab', { name })
    const menuOf = (name) => { fireEvent.contextMenu(tabOf(name), { clientX: 40, clientY: 50 }); return screen.getByTestId('board-tab-menu') }
    const press = (name, item) => fireEvent.click(within(menuOf(name)).getByRole('menuitem', { name: item }))
    const holds = name => waitFor(() => expect(document.activeElement).toBe(tabOf(name)))
    const openHolds = () => waitFor(() => expect([document.activeElement.getAttribute('role'), document.activeElement.getAttribute('aria-selected')]).toEqual(['tab', 'true']))
    const menu = menuOf('Two')
    expect(menu.contains(document.activeElement)).toBe(true)
    fireEvent.keyDown(document.activeElement, { key: 'Escape' })
    expect(screen.queryByTestId('board-tab-menu')).toBeNull()
    await holds('Two')
    press('One', 'Move right')
    await holds('One')
    press('Two', 'Duplicate')
    await openHolds()
    expect(document.activeElement).not.toBe(tabOf('Two'))
    press('One', 'Rename')
    const field = screen.getByRole('textbox', { name: 'Board name' })
    expect(document.activeElement).toBe(field)
    fireEvent.change(field, { target: { value: 'Morning' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    await holds('Morning')
    press('Morning', 'Delete')
    await openHolds()
  })

  // Every way there and back, with the app's own shell around it: useOpensAt.test.jsx.
  it('a board or a page of the Journal opens at its top, and Back finds it where it was left', async () => {
    prefs.value = { [BOARDS_PREF]: JSON.stringify({ v: 1, boardId: 'b-1', settings: { sections: 1 }, boards: [
      { id: 'b-1', name: 'Mine', widgets: [{ id: 'w-1', type: 'net-pnl', x: 0, y: 0, w: 3, h: 3 }] },
      { id: 'b-2', name: 'Trades', preset: 'trades', changed: true, widgets: [{ id: 'w-2', type: 'trade-log', x: 0, y: 0, w: 12, h: 12 }] }] }) }
    const way = {}
    const Where = () => { const go = useNavigate(), at = useLocation(); useEffect(() => { way.go = go; way.at = at }); return null }
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <MemoryRouter initialEntries={['/journal']}><Where /><main><JournalWorkspace page={<p>a page</p>} /></main></MemoryRouter>
      </SWRConfig>,
    )
    const main = document.querySelector('main')
    const scrollTo = (y) => { main.scrollTop = y; rememberScroll(way.at.key, `${way.at.pathname}${way.at.search}`, y) }     // as Layout.jsx writes it down
    const goTo = to => act(async () => { way.go(to) })
    scrollTo(500)
    fireEvent.click(screen.getByRole('tab', { name: 'Trades' }))
    expect(main.scrollTop).toBe(0)
    await goTo('/journal/accounts')
    expect(screen.getByText('a page')).toBeTruthy()
    scrollTo(700)
    await goTo('/journal/community')
    expect(main.scrollTop, 'from page to page').toBe(0)
    scrollTo(40)
    await goTo(-1)
    expect(main.scrollTop).toBe(700)
  })
})
