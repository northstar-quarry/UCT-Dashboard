// "Community boards" on the Screener (CommunityBoards.jsx, useCommunity.jsx), from the menu that opens it. The server is a
// stand-in for api/routers/screener_layout_gallery.py that keeps what it is sent.
import { useEffect, useState } from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AuthContext } from '../../../../context/AuthContext'
import { MAX_BOARDS, addPresetBoard, cleanWidgets } from '../boardModel'
import { toShared } from '../sharedBoard'
import useCommunity from '../useCommunity'
import { LayoutsMenu } from '../WorkspaceMenus'
import { DAYS, GROUPS, NUMBERS, PHONE_TYPES, RESULTS, TYPES } from '../widgetTypes'

const W = (type, x, y, w, h, more) => ({ id: `w-${type}`, type, x, y, w, h, color: 'A', ...more })
const layout = (...widgets) => toShared({ widgets })
const item = (id, name, over = {}) => ({ id, name, author: 'Sam', layout: layout(W(RESULTS, 0, 0, 8, 20), W('chart', 8, 0, 16, 20)), uses: 0, mine: false, reported: false, status: 'approved', ...over })
let server, calls, fail, state
const real = globalThis.fetch
beforeEach(() => {
  calls = []; fail = {}; state = null
  server = { items: [item('a1', 'Swing desk', { uses: 3 })], mine: [], queue: [] }
  globalThis.fetch = vi.fn(async (url, { method = 'GET', body } = {}) => {
    const path = String(url).replace('/api/screener/layout-gallery', '')
    calls.push([method, path, body ? JSON.parse(body) : undefined])
    if (fail[method]) return { ok: false, status: 400, json: async () => ({ detail: fail[method] }) }
    if (method === 'GET') return { ok: true, json: async () => structuredClone(server) }
    if (method === 'POST' && !path) server.mine.push(item('m1', calls.at(-1)[2].name, { mine: true, status: 'pending', layout: calls.at(-1)[2].layout }))
    if (method === 'DELETE') server.mine = server.mine.filter(i => `/${i.id}` !== path)
    if (path.endsWith('/report')) server.items.forEach(i => { i.reported = true })
    if (method === 'PATCH') server.queue = []
    return { ok: true, json: async () => ({ ok: true }) }
  })
})
afterEach(() => { globalThis.fetch = real; vi.useRealTimers() })

const OWN = { id: 'b-1', name: 'Mine', preset: null, changed: true, widgets: [W(RESULTS, 0, 0, 8, 20, { opts: { rows: 'line', spec: { filters: [] }, screen: { id: 's', name: 'My secret screen' }, settings: { bg: '#101418' } } }), W(DAYS, 8, 0, 16, 20)] }
function Page({ phone, start }) {
  const [now, setNow] = useState(start)
  useEffect(() => { state = now }, [now])
  const types = phone ? PHONE_TYPES : TYPES
  const add = made => { const next = addPresetBoard(now, made, `n${now.boards.length}`, types); setNow(next); return next !== now }
  const workspace = { ...now, board: now.boards.find(b => b.id === now.boardId), canUndo: false, deleted: [] }
  const [community, dialog] = useCommunity({ workspace, phone, onUse: add })
  return <><LayoutsMenu workspace={workspace} api={{}} presets={[]} community={community} />{dialog}</>
}
const draw = ({ gallery = true, role = 'member', phone = false, boards = [OWN], settings = {} } = {}) => render(
  <MemoryRouter><AuthContext.Provider value={{ user: { id: 'u', role }, screenerLayoutGalleryEnabled: gallery }}><Page phone={phone} start={{ boardId: boards[0].id, boards, settings }} /></AuthContext.Provider></MemoryRouter>)
const menu = () => fireEvent.click(screen.getByRole('button', { name: /^Layouts, / }))
const press = (name, where = screen) => fireEvent.click(where.getByRole('button', { name }))
const open = async (row = /^Community boards…/) => { menu(); press(row); return within(await screen.findByRole('dialog', {}, { timeout: 5000 })) }
const cards = (win, section) => within(win.getByRole('region', { name: section })).getAllByRole('listitem')

describe('community boards', () => {
  it('are not offered where the gallery is off, and nothing is asked of it', () => {
    draw({ gallery: false, role: 'admin' }); menu()
    expect(screen.queryByRole('button', { name: /Community|Share this/ })).toBeNull()
    expect(calls).toEqual([])
  })
  it('say what each one holds, and using one makes a board of it, opened, and counts the use', async () => {
    draw()
    const win = await open()
    await win.findByText('Swing desk')
    expect(calls).toEqual([['GET', '?boards=1', undefined]])
    expect(cards(win, 'Shared by members')[0]).toHaveTextContent('by Sam · Used 3 times')
    expect(win.getByText('Results, Chart')).toBeInTheDocument()
    press('Use this board', win)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(state.boards.map(b => b.name)).toEqual(['Mine', 'Swing desk'])
    expect(state.boardId).toBe(state.boards[1].id)
    expect(state.boards[1].widgets.map(w => [w.type, w.x, w.w])).toEqual([[RESULTS, 0, 8], ['chart', 8, 16]])
    await waitFor(() => expect(calls.at(-1)).toEqual(['POST', '/a1/use', {}]))
  })
  it('made on a phone are for phones: not offered on a computer, and named there as what they are', async () => {
    const strip = toShared({ widgets: cleanWidgets([W(RESULTS, 0, 0, 24, 1), W(NUMBERS, 0, 1, 24, 1)], PHONE_TYPES) }, { phone: true })
    server.items.push(item('p1', 'On the train', { layout: strip }), item('a2', 'By group', { layout: layout(W('chart', 0, 0, 12, 20), W(RESULTS, 12, 0, 12, 10), W(GROUPS, 12, 10, 12, 10)) }))
    server.mine = [item('p2', 'My strip', { mine: true, layout: strip }), item('m2', 'My desk', { mine: true })]
    const { unmount } = draw()
    let win = await open(); await win.findByText('Swing desk')
    expect(win.queryByText('On the train')).toBeNull()
    expect(cards(win, 'Shared by you')[0]).toHaveTextContent('Made on a phone, for phones.')
    unmount()
    draw({ phone: true, boards: [{ ...OWN, widgets: cleanWidgets(OWN.widgets, PHONE_TYPES) }] })
    win = await open(); await win.findByText('On the train')
    // a computer's board says what is left of it on a phone, and is not offered when that is only its list
    expect(cards(win, 'Shared by members').map(c => c.querySelector('p + p').textContent)).toEqual(['Results, Numbers', 'On a phone: Results, Breakdown'])
    expect(cards(win, 'Shared by you').map(c => c.querySelector('p + p').textContent)).toEqual(['Results, Numbers', 'Made for a wider screen.'])
    fireEvent.click(within(cards(win, 'Shared by members')[0]).getByRole('button', { name: 'Use this board' }))
    expect(state.boards[1].widgets.map(w => [w.type, w.y])).toEqual([[RESULTS, 0], [NUMBERS, 1]])
  })
  it('do not add a board to a member who has every one there can be, and say so', async () => {
    draw({ boards: Array.from({ length: MAX_BOARDS }, (_, i) => ({ ...OWN, id: `b-${i}`, name: `B${i}` })) })
    const win = await open(); await win.findByText('Swing desk')
    press('Use this board', win)
    expect(win.getByRole('status')).toHaveTextContent(`You have ${MAX_BOARDS} boards, the most there can be.`)
    expect([state.boards.length, calls.length]).toEqual([MAX_BOARDS, 1])
  })
  it('can be reported once, with a reason', async () => {
    draw()
    const win = await open(); await win.findByText('Swing desk')
    press('Report', win); press('Cancel', win); press('Report', win); press('It does not work', win)
    await win.findByText('Reported')
    expect(calls.filter(c => c[1] === '/a1/report')).toEqual([['POST', '/a1/report', { reason: 'broken' }]])
    expect(win.getByRole('status')).toHaveTextContent('Reported. Thank you.')
  })
  it('that could not be read say why, and are asked for again on a press', async () => {
    fail.GET = 'The gallery is resting.'
    draw()
    const win = await open()
    expect(await win.findByRole('alert')).toHaveTextContent('The gallery is resting.')
    fail = {}
    press('Try again', win)
    expect(await win.findByText('Swing desk')).toBeInTheDocument()
  })
})

describe('sharing a board', () => {
  it('sends the arrangement under the name given, never the screens, and shows it waiting for review', async () => {
    draw({ settings: { match: false } })
    const win = await open('Share this board…')
    const name = win.getByRole('textbox', { name: 'Name' })
    expect(name).toHaveValue('Mine')
    expect(win.getByText(/Your screens and filters/)).toBeInTheDocument()
    fireEvent.change(name, { target: { value: '  ' } }); expect(win.getByRole('button', { name: 'Share' })).toBeDisabled()
    fireEvent.change(name, { target: { value: ' Two up ' } }); press('Share', win)
    await win.findByText('Waiting for review')
    const [, , sent] = calls.find(c => c[0] === 'POST')
    expect(sent).toEqual({ name: 'Two up', layout: toShared(OWN, { eachOwn: true }) })
    expect(JSON.stringify(sent)).not.toContain('secret')
    expect(sent.layout.widgets[0].opts).toEqual({ rows: 'line', settings: { bg: '#101418' }, ownLook: true }) // no widget follows the board here
    expect(win.getByRole('status')).toHaveTextContent('Shared “Two up”. It is listed once it has been reviewed.')
  })
  it('that is refused keeps the name and says why; the next press tries again', async () => {
    fail.POST = "A name can't contain a web address."
    draw()
    const win = await open('Share this board…')
    fireEvent.change(win.getByRole('textbox', { name: 'Name' }), { target: { value: 'see x.com' } }); press('Share', win)
    expect(await win.findByRole('alert')).toHaveTextContent("A name can't contain a web address.")
    expect(win.getByRole('textbox', { name: 'Name' })).toHaveValue('see x.com')
    fail = {}; press('Share', win)
    await win.findByText('Waiting for review')
  })
  it('can be taken back, on the second press', async () => {
    server.mine = [item('m9', 'Old one', { mine: true, uses: 1 })]
    draw()
    const win = await open(); await win.findByText('Old one')
    expect(cards(win, 'Shared by you')[0]).toHaveTextContent('Used once')
    press('Stop sharing', win); expect(calls).toHaveLength(1)
    press('Stop sharing it?', win)
    await waitFor(() => expect(win.queryByText('Old one')).toBeNull())
    expect(calls[1].slice(0, 2)).toEqual(['DELETE', '/m9'])
  })
  it('is off for an empty board', () => {
    draw({ boards: [{ ...OWN, widgets: [] }] }); menu()
    expect(screen.getByRole('button', { name: 'Share this board…' })).toBeDisabled()
  })
})

describe('the review', () => {
  beforeEach(() => { server.queue = [item('q1', 'New one', { status: 'pending' }), item('q2', 'Told on', { reports: 2 }), item('q3', 'Away', { hidden: true })] })
  it('is counted on the menu for an admin, some seconds after the page, and never for a member', async () => {
    vi.useFakeTimers()
    const { unmount } = draw(); await act(() => vi.advanceTimersByTimeAsync(9000))
    expect(calls).toEqual([]); unmount()
    draw({ role: 'admin' }); await act(() => vi.advanceTimersByTimeAsync(9000))
    vi.useRealTimers()
    await waitFor(() => expect(calls).toHaveLength(1))
    menu(); await screen.findByText('2 waiting for review')
  })
  it('is not shown to a member, even one the server sent it to', async () => {
    draw()
    const win = await open(); await win.findByText('Swing desk')
    expect(win.queryByText('New one')).toBeNull()
  })
  it('offers an admin what each state allows', async () => {
    draw({ role: 'admin' })
    const win = await open(); await win.findByText('New one')
    expect(cards(win, 'For review').map(c => within(c).getAllByRole('button').map(b => b.textContent))).toEqual([
      ['Approve', 'Decline', 'Use this board'], ['Hide', 'Dismiss reports', 'Use this board'], ['List it again', 'Use this board']])
    expect(cards(win, 'For review')[1]).toHaveTextContent('by Sam · 2 reports')
    press('Approve', win)
    await waitFor(() => expect(win.getByRole('status')).toHaveTextContent('Approved “New one”.'))
    expect(calls.find(c => c[0] === 'PATCH')).toEqual(['PATCH', '/admin/q1', { action: 'approve' }])
  })
})
