// A widget in a window of its own (a second screen). Its settings and its place live on the board, but what the piece itself
// offers (columns, table or list, export, which readings) has to be there too: the piece draws no buttons of its own for it.
import { useMemo, useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

const chose = vi.hoisted(() => vi.fn())
const first = vi.hoisted(() => ({ page: undefined, frame: null }))      // the page a piece finds round itself as it is drawn for the first time; a real other window
vi.mock('react-grid-layout', () => ({ default: ({ children }) => <div>{children}</div>, WidthProvider: C => C }))
vi.mock('react-grid-layout/css/styles.css', () => ({}))
vi.mock('../../charts/popout/PopoutWindow', async () => {
  const { createPortal } = await import('react-dom')
  return { default: ({ children }) => {
    const drawn = <div data-testid="popout-window">{children}</div>
    return first.frame ? createPortal(drawn, first.frame.contentDocument.body) : drawn
  } }
})
vi.mock('./PartWidget', async () => {
  const { default: useCardMenu } = await import('../lib/cardMenu')
  return { BOUND_PARTS: [], default: function Piece({ part }) {
    useState(() => { first.page = document.querySelector('[data-own-page]') })
    useCardMenu(useMemo(() => (part === 'open-book' ? [{ label: 'Choose columns', icon: 'columns', run: chose }] : null), [part]))
    return <div data-testid="part-widget" data-part={part} />
  } }
})
import JournalBoard from './JournalBoard'

const VIEW = { range: { kind: 'all' }, accountId: 'acc-1', scope: null }
const board = { id: 'b-1', name: 'Mine', widgets: [
  { id: 'w-1', type: 'open-book', x: 0, y: 0, w: 12, h: 10 }, { id: 'w-2', type: 'my-rules', x: 0, y: 10, w: 6, h: 6 }] }
const draw = (popped, onSettings = () => {}) => render(
  <MemoryRouter><JournalBoard board={board} cards={{}} view={VIEW} api={{}} onSettings={onSettings} popped={new Set(popped)} onPop={() => {}} onUnpop={() => {}} /></MemoryRouter>)
afterEach(() => { cleanup(); chose.mockClear() })

describe('a widget in a window of its own', () => {
  it('has the choices of the piece in its menu, and nothing that only works on the board', () => {
    draw(['w-1'])
    const own = within(screen.getByTestId('popout-window'))
    fireEvent.click(own.getByRole('button', { name: 'Options for Open book' }))
    expect(screen.getAllByRole('menuitem').map(b => b.textContent)).toEqual(['Choose columns'])
    fireEvent.click(screen.getByRole('menuitem', { name: 'Choose columns' }))
    expect(chose).toHaveBeenCalledTimes(1)
    expect(chose.mock.calls[0][0].closest('[data-testid="popout-window"]')).not.toBeNull()     // it opens beside that button
  })
  it('is drawn onto a page that is already there, so what it opens finds that page and not the one on the other screen', () => {
    draw(['w-1'])
    expect(first.page).toBe(screen.getByTestId('popout-window').querySelector('[data-own-page]'))
    expect(first.page).not.toBeNull()
  })
  it('has no menu where the piece offers nothing', () => {
    draw(['w-2'])
    expect(within(screen.getByTestId('popout-window')).queryByRole('button', { name: /^Options for/ })).toBeNull()
  })
  it('says so where the press was when it opened something in the main window', async () => {
    first.frame = document.body.appendChild(document.createElement('iframe'))
    const there = first.frame.contentDocument
    const said = () => there.querySelector('[role="status"]')?.textContent
    const comesUp = async (role) => {
      const box = document.body.appendChild(document.createElement('div'))
      box.setAttribute('role', role)
      await act(async () => {})
      box.remove()
    }
    draw(['w-1'])
    await comesUp('dialog')
    expect(said(), 'nothing was pressed there').toBeUndefined()
    fireEvent.click(there.querySelector('[data-testid="part-widget"]'))
    await comesUp('status')
    expect(said(), 'a message is no window').toBeUndefined()
    await comesUp('dialog')
    expect(said()).toBe('That opened in the main window.')
    expect(document.querySelector('[role="status"]')).toBeNull()
    fireEvent.click(there.querySelector('[role="status"] button'))
    expect(said()).toBeUndefined()
    cleanup()
    first.frame.remove()
    first.frame = null
  })
  it('CONTROL: on the board the same menu goes on with the settings and the way off it', () => {
    draw([])
    fireEvent.click(screen.getByRole('button', { name: 'Options for Open book' }))
    expect(screen.getAllByRole('menuitem').map(b => b.textContent)).toEqual(['Choose columns', 'Settings', 'Remove from the board'])
  })
})
