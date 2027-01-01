// The address and the open board, together: arriving, opening, going back, and a page no board stands for.
import { useEffect, useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { MemoryRouter, Routes, Route, useLocation, useNavigate } from 'react-router-dom'
import { boardFor } from './sections'
import useBoardAddress from './useBoardAddress'

const W = (id, type) => ({ id, type, x: 0, y: 0, w: 12, h: 8 })
const START = { boardId: 'b-1', settings: { sections: 1 }, boards: [
  { id: 'b-1', name: 'Today', preset: 'today', widgets: [W('w-1', 'week-strip')] },
  { id: 'b-2', name: 'Trades', preset: 'trades', widgets: [W('w-2', 'open-book'), W('w-3', 'trade-log')] },
  { id: 'b-3', name: 'Notebook', preset: 'notebook', widgets: [W('w-4', 'notebook-page')] },
  { id: 'b-4', name: 'Mine', widgets: [W('w-5', 'net-pnl')] }] }

const seen = { nav: null, renders: 0 }
function Page() {
  const [state, set] = useState(START)
  const [api] = useState(() => {
    let at = START
    const put = (n) => { at = n; set(n) }
    return {
      peek: () => at,
      pickBoard: id => put({ ...at, boardId: id }),
      openAddress: ({ section, search }) => { const f = boardFor(at, section, search); if (f) put({ ...at, boardId: f.board.id }) },
    }
  })
  const { showsPage, section, go, named } = useBoardAddress(state, api)
  const navigate = useNavigate()
  useEffect(() => { seen.nav = navigate; seen.named = named; seen.renders += 1 })
  const { pathname, search } = useLocation()
  return (
    <>
      <output>{`${pathname}${search} | ${showsPage ? `page ${section || ''}` : state.boardId}`}</output>
      {state.boards.map(b => <button key={b.id} onClick={() => go(b.id)}>{b.name}</button>)}
    </>
  )
}
const at = (url) => { seen.renders = 0; return render(<MemoryRouter initialEntries={['/journal', url]} initialIndex={1}><Routes><Route path="*" element={<Page />} /></Routes></MemoryRouter>) }
const said = () => screen.getByRole('status').textContent
afterEach(cleanup)

describe('the address and the open board', () => {
  it('opening a board puts its address in the bar, and Back returns to the one before', () => {
    at('/journal')
    fireEvent.click(screen.getByText('Trades'))
    expect(said()).toBe('/journal/trades | b-2')
    fireEvent.click(screen.getByText('Notebook'))
    expect(said()).toBe('/journal/notebook | b-3')
    act(() => seen.nav(-1))
    expect(said()).toBe('/journal/trades | b-2')
    // a board that stands for no page lives at the Journal's own address
    fireEvent.click(screen.getByText('Mine'))
    expect(said()).toBe('/journal | b-4')
  })
  it('a link opens the board that shows it, with what it asked for kept', () => {
    at('/journal')
    act(() => seen.nav('/journal/trades?seg=closed'))
    expect(said()).toBe('/journal/trades?seg=closed | b-2')
  })
  it('a tab opens its own address, not with what the address before it asked for', () => {
    at('/journal')
    act(() => seen.nav('/journal/notebook?view=all'))
    fireEvent.click(screen.getByText('Trades'))
    expect(said()).toBe('/journal/trades | b-2')
    act(() => seen.nav(-1))
    expect(said()).toBe('/journal/notebook?view=all | b-3')
    // and one that lives at the Journal's own address, from there and back
    fireEvent.click(screen.getByText('Mine'))
    expect(said()).toBe('/journal | b-4')
    fireEvent.click(screen.getByText('Notebook'))
    expect(said()).toBe('/journal/notebook | b-3')
    // a link that overtakes it leaves nothing behind: the next board gets its address again
    act(() => { fireEvent.click(screen.getByText('Trades')); seen.nav('/journal/accounts') })
    expect(said()).toMatch(/^\/journal\/accounts \| page/)
    act(() => seen.nav('/journal'))
    expect(said()).toBe('/journal/trades | b-2')
  })
  it('names the widget a link asks for, for as long as the member stays there; a board opened by hand and Back name none', () => {
    at('/journal')
    expect(seen.named).toBe(null)
    act(() => seen.nav('/journal/trades?seg=closed'))
    expect(seen.named).toEqual({ id: 'w-3', key: expect.any(String) })
    const first = seen.named.key
    act(() => seen.nav('/journal/trades?seg=closed'))
    expect(seen.named.key).not.toBe(first)
    fireEvent.click(screen.getByText('Notebook'))
    expect(seen.named).toBe(null)
    act(() => seen.nav(-1))
    expect([said(), seen.named]).toEqual(['/journal/trades?seg=closed | b-2', null])
  })
  it('a page no board stands for is shown itself, and no board is made for it', () => {
    at('/journal')
    act(() => seen.nav('/journal/insights'))
    expect(said()).toBe('/journal/insights | page insights')
    act(() => seen.nav('/journal/accounts'))
    expect(said()).toMatch(/^\/journal\/accounts \| page/)
    fireEvent.click(screen.getByText('Mine'))
    expect(said()).toBe('/journal | b-4')
  })
  it('a page tidying its own address does not pull the member off their board, and nothing loops', () => {
    at('/journal')
    fireEvent.click(screen.getByText('Mine'))
    seen.renders = 0
    act(() => seen.nav('/journal?x=1', { replace: true }))
    expect(said()).toBe('/journal?x=1 | b-4')
    expect(seen.renders).toBeLessThan(5)
  })
})
