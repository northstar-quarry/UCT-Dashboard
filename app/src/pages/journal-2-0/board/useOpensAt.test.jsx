// Where a board or a page of the Journal is scrolled to when it opens. The app's own shell is around it here (components/Layout.jsx): it is what
// writes down how far each step of the history was scrolled, and what the two must agree on.
import { useEffect, useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom'

vi.mock('../../../components/NavBar', async (orig) => ({ ...(await orig()), default: () => null }))
vi.mock('../../../components/MobileNav', () => ({ default: () => null }))
vi.mock('../../../components/help/HelpHost', () => ({ default: () => null }))
vi.mock('../../../components/mobile/MoreSheet', () => ({ default: () => null }))
vi.mock('../../../components/mobile/TickerHubSheet', () => ({ default: () => null }))
vi.mock('../../../lib/barsPackClient', () => ({ initBarsPack: () => {} }))
vi.mock('../../../hooks/usePreferences', () => ({ default: () => ({ prefs: {} }), parsePref: (raw, fallback) => raw ?? fallback }))

import Layout from '../../../components/Layout'
import { useOnePage } from '../../../lib/routePageKey'
import { __resetScrollMemo } from '../../../lib/scrollMemo'
import { addressOf, boardFor, pathOf } from './sections'
import useBoardAddress from './useBoardAddress'
import useOpensAt from './useOpensAt'

const board = (id, name, preset, type) => ({ id, name, preset, widgets: [{ id: `w-${id}`, type, x: 0, y: 0, w: 12, h: 8 }] })
const boards = n => [board(`b-${n}1`, 'Today', 'today', 'week-strip'), board(`b-${n}2`, 'Trades', 'trades', 'open-book'),
  board(`b-${n}3`, 'Calendar', 'calendar', 'month-calendar'), board(`b-${n}4`, 'Mine', null, 'net-pnl')]

const seen = {}
function Journal({ own: first }) {
  useOnePage('/journal')
  const { pathname } = useLocation()
  const [state, set] = useState(() => {
    const all = { boardId: 'b-1', boards: boards('') }
    return { ...all, boardId: boardFor(all, addressOf(pathname).section)?.board.id || 'b-1' }
  })
  const [own, setOwn] = useState(first)
  const [api] = useState(() => {
    let at = state
    const put = (n) => { at = n; set(n) }
    return {
      put, peek: () => at, pickBoard: id => put({ ...at, boardId: id }),
      openAddress: ({ section, search }) => { const f = boardFor(at, section, search); if (f) put({ ...at, boardId: f.board.id }) },
    }
  })
  const { showsPage, go } = useBoardAddress(state, api)
  const open = state.boards.find(b => b.id === state.boardId)
  const shell = useOpensAt(showsPage ? pathname : open.id, { own, leaving: !showsPage && pathOf(open) !== pathname })
  const navigate = useNavigate()
  useEffect(() => { Object.assign(seen, { navigate, arrive: () => { api.put({ boardId: 'b-n2', boards: boards('n') }); setOwn(true) } }) })
  return (
    <div ref={shell}>
      {state.boards.map(b => <button key={b.id} data-testid={b.name} onClick={() => go(b.id)}>{b.name}</button>)}
      <output data-testid="open">{showsPage ? pathname : open.name}</output>
    </div>
  )
}

const page = () => document.querySelector('main')
const top = () => page().scrollTop
/** jsdom keeps the number and says nothing. A browser says so whoever scrolled, and stops at the end of the page (`room.tall`). At once here, which is
 *  the worst case: a browser may say it only after the address has changed. */
const room = { tall: 5000 }
function scrolls(el) {
  let y = 0
  Object.defineProperty(el, 'scrollTop', { configurable: true, get: () => y, set: (to) => {
    const next = Math.max(0, Math.min(to, room.tall))
    if (next !== y) { y = next; el.dispatchEvent(new Event('scroll')) }
  } })
}
const frames = async (n = 2) => { for (let i = 0; i < n; i += 1) await act(async () => { await new Promise(r => requestAnimationFrame(r)) }) }
async function start(url, own = true) {
  render(<MemoryRouter initialEntries={[url]}><Routes><Route element={<Layout />}><Route path="/journal/*" element={<Journal own={own} />} /></Route></Routes></MemoryRouter>)
  scrolls(page())
  await frames()
}
const goTo = to => act(async () => { seen.navigate(to) })
const press = name => fireEvent.click(screen.getByTestId(name))
const open = () => screen.getByTestId('open').textContent

beforeEach(() => { globalThis.fetch = vi.fn(() => Promise.resolve({ ok: true, json: () => ({}) })); localStorage.clear(); __resetScrollMemo(); room.tall = 5000 })
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('where a board or a page of the Journal opens', () => {
  it('at its top, whatever it was opened from', async () => {
    await start('/journal/accounts')
    page().scrollTop = 700
    await goTo('/journal/community')
    expect([open(), top()]).toEqual(['/journal/community', 0])
    page().scrollTop = 300
    await goTo('/journal/trades')
    expect([open(), top()]).toEqual(['Trades', 0])
    page().scrollTop = 200
    press('Calendar')
    expect([open(), top()]).toEqual(['Calendar', 0])
  })
  it('a page that changes only what follows the "?" stays where it is', async () => {
    await start('/journal/insights')
    page().scrollTop = 400
    await goTo('/journal/insights?section=edge')
    expect(top()).toBe(400)
  })
  it('Back and Forward put a board and a page where the member left them', async () => {
    await start('/journal/trades')
    page().scrollTop = 500
    press('Calendar')
    page().scrollTop = 120
    await goTo('/journal/accounts')
    page().scrollTop = 900
    await goTo('/journal/community')
    const back = []
    for (const step of [-1, -1, -1, 1, 1]) { await goTo(step); back.push([open(), top()]) }
    expect(back).toEqual([['/journal/accounts', 900], ['Calendar', 120], ['Trades', 500], ['Calendar', 120], ['/journal/accounts', 900]])
  })
  it('so does Back by two steps at once, when another board was open since', async () => {
    await start('/journal/trades')
    page().scrollTop = 500
    press('Calendar')
    await goTo('/journal/accounts')
    await goTo(-2)
    expect([open(), top()]).toEqual(['Trades', 500])
  })
  it('of two boards at one address the other opens at its top, and Back finds the one that was open', async () => {
    await start('/journal')
    press('Mine')
    await frames()
    page().scrollTop = 400
    press('Today')
    expect([open(), top()]).toEqual(['Today', 0])
    page().scrollTop = 90
    await goTo('/journal/accounts')
    await goTo(-1)
    expect([open(), top()]).toEqual(['Today', 90])
  })
  it('the member\'s own boards, when they come in place of the ones that stood in for them, leave the page where it is', async () => {
    await start('/journal/trades', false)
    page().scrollTop = 600
    await act(async () => { seen.arrive() })
    expect([open(), top()]).toEqual(['Trades', 600])
    press('Calendar')
    expect(top()).toBe(0)
  })
  it('a place that is still being put back is given up when the member opens something else', async () => {
    await start('/journal/trades')
    page().scrollTop = 500
    press('Calendar')
    room.tall = 100                                        // what stood on the board is still loading
    await goTo(-1)
    expect([open(), top()]).toEqual(['Trades', 100])
    press('Calendar')
    room.tall = 5000
    await frames(4)
    expect([open(), top()]).toEqual(['Calendar', 0])
  })
})
