// How the Help menu's sheet closes (2026-12-26). The sheet tells the menu to close without always saying why
// (mobile/Sheet.jsx answers Escape itself), and Escape with a list open must go back to the rows instead. The menu
// used to ask the browser which event was being handled; it now reads the event it is handed, and asks the browser
// only when it is handed none. The sheet is a stand-in here, so the test can hand over what it likes.
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MQ } from '../../styles/breakpoints'

const sheet = vi.hoisted(() => ({ props: null }))
vi.mock('../mobile/Sheet', async () => {
  const { createElement } = await vi.importActual('react')
  return { default: (props) => { sheet.props = props; return createElement('div', { 'data-testid': 'sheet' }, props.title, props.children) } }
})
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1' }, isPaid: true }) }))
vi.mock('../../pages/journal-2-0/components/notebook/onboarding/gettingStartedPref', () => ({ checklistEnabled: () => true }))
vi.mock('./useWhatsNew', () => ({
  default: () => ({
    weeks: [{ week: '2026-12-21', label: 'Week of December 21', groups: [{ key: 'new', label: 'New', items: [{ line: 'Charts open faster on a phone.', credit: false }] }] }],
    latest: '2026-12-21', unread: false, state: 'ready', markSeen: () => true, retry: () => {},
  }),
}))

import HelpMenu from './HelpMenu'

const realMatchMedia = typeof window !== 'undefined' ? window.matchMedia : undefined
function Page({ onCloseSpy }) {
  const [open, setOpen] = useState(true)
  return (
    <MemoryRouter initialEntries={['/charts']}>
      {open ? <HelpMenu anchored onReport={() => {}} onClose={() => { onCloseSpy(); setOpen(false) }} /> : null}
    </MemoryRouter>
  )
}
const newsRow = () => document.querySelector('[data-help-item="whats-new"]')
const list = () => document.querySelector('[data-help-view="whats-new"]')
const rows = () => screen.queryByRole('menu', { name: 'Help' })
/** The sheet tells the menu to close, handing over `given` (or nothing). */
const sheetCloses = (given) => act(() => { if (given === undefined) sheet.props.onClose(); else sheet.props.onClose(given) })
async function withListOpen() {
  const onCloseSpy = vi.fn()
  render(<Page onCloseSpy={onCloseSpy} />)
  fireEvent.click(newsRow())
  await screen.findByRole('heading', { level: 2, name: 'What’s new' })
  return onCloseSpy
}

beforeEach(() => {
  sheet.props = null
  // 1024 or narrower: the menu is a sheet
  window.matchMedia = (q) => ({
    matches: q === MQ.touchDown, media: q,
    addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
  })
})
afterEach(() => { cleanup(); window.matchMedia = realMatchMedia })

describe('the event the sheet hands over is the one that is read', () => {
  it('Escape, with a list open: back to the rows, and the menu stays', async () => {
    const closed = await withListOpen()
    sheetCloses({ type: 'keydown', key: 'Escape' })
    expect(list()).toBeNull()
    expect(rows()).toBeTruthy()
    expect(closed).not.toHaveBeenCalled()
  })

  it('a press (the close button), with a list open: the menu closes', async () => {
    const closed = await withListOpen()
    sheetCloses({ type: 'click' })
    expect(closed).toHaveBeenCalledTimes(1)
  })

  it('⛔ a press handed over while Escape happens to be the event being handled still closes: the browser is not asked', async () => {
    const closed = await withListOpen()
    const during = () => sheetCloses({ type: 'click' })
    document.addEventListener('keydown', during, { once: true })
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(closed).toHaveBeenCalledTimes(1)
  })

  it('any other key handed over closes too: only Escape goes back a step', async () => {
    const closed = await withListOpen()
    sheetCloses({ type: 'keydown', key: 'Enter' })
    expect(closed).toHaveBeenCalledTimes(1)
  })

  it('Escape with the rows showing closes the menu', () => {
    const closed = vi.fn()
    render(<Page onCloseSpy={closed} />)
    sheetCloses({ type: 'keydown', key: 'Escape' })
    expect(closed).toHaveBeenCalledTimes(1)
  })
})

describe('handed nothing (the sheet\'s own Escape, its backdrop, a drag, the browser\'s Back)', () => {
  it('Escape being handled, with a list open: back to the rows', async () => {
    const closed = await withListOpen()
    const during = () => sheetCloses()
    document.addEventListener('keydown', during, { once: true })
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(list()).toBeNull()
    expect(rows()).toBeTruthy()
    expect(closed).not.toHaveBeenCalled()
  })

  it('nothing being handled (a drag, Back), with a list open: the menu closes', async () => {
    const closed = await withListOpen()
    sheetCloses()
    expect(closed).toHaveBeenCalledTimes(1)
  })

  it('something that is not an event (a stray argument) is treated as nothing', async () => {
    const closed = await withListOpen()
    sheetCloses('escape')
    expect(closed).toHaveBeenCalledTimes(1)
  })
})
