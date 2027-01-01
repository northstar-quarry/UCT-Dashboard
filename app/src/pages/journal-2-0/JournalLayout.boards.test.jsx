// The Journal as one section of boards: with the boards on, the old header, page tabs and phone strip are gone and the
// workspace has everything they held; with them off, nothing changes.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'

const flag = vi.hoisted(() => ({ on: true }))
const phone = vi.hoisted(() => ({ on: false }))
const asked = vi.hoisted(() => ({ filter: undefined }))
vi.mock('../../hooks/useBreakpoint', async (orig) => ({ ...(await orig()), useIsPhone: () => phone.on }))
vi.mock('./board/workspaceFlag', () => ({ useJournalWorkspace: () => flag.on, BOARDS_PATH: '/journal/boards' }))
vi.mock('./board/JournalWorkspace', () => ({ default: function Boards({ page, menu, moreRef, settings }) {
  return (
    <div data-testid="boards" data-settings={String(Boolean(settings))}>
      <button ref={moreRef} onClick={(e) => { e.currentTarget.dataset.opened = 'yes' }}>More</button>
      {menu.items.map(i => <button key={i.label} onClick={e => i.run(e.currentTarget, asked.filter)}>{i.label}</button>)}
      {page}
    </div>
  )
} }))
vi.mock('../../context/AuthContext', () => ({ useIsPaid: () => true, useAuth: () => ({ isPaid: true }) }))
vi.mock('./hooks/useJ2Settings', () => ({ default: () => ({ settings: { setups: [] }, isLoading: false, error: null, save: vi.fn(), accountName: 'Default', noSpecificAccount: false }) }))
vi.mock('./hooks/useBrokerSync', () => ({ default: () => {} }))
vi.mock('./hooks/useInstantFills', () => ({ default: () => {} }))
vi.mock('./components/accounts/AccountSelector', () => ({ default: () => <div data-testid="account-selector" /> }))
vi.mock('./components/PortfolioSettingsModal', () => ({ default: () => <p>account settings</p> }))
vi.mock('./components/accounts/NewAccountModal', () => ({ default: () => null }))
vi.mock('./components/GenerateReportModal', () => ({ default: () => <p>report</p> }))
vi.mock('./components/ShortcutCheatSheet', () => ({ default: ({ open }) => (open ? <p>shortcuts</p> : null) }))
vi.mock('./hooks/useJ2SelectedAccount', () => ({ default: () => ({ accountId: 'a1', account: { id: 'a1', name: 'Default' }, accounts: [{ id: 'a1', name: 'Default' }], setAccount: vi.fn(), isLoading: false }) }))

import JournalLayout from './JournalLayout'
import { openJournalTools } from './lib/journalToolsDoor'

const Where = () => { const { pathname, search } = useLocation(); return <p data-testid="where">{pathname + search}</p> }
const at = url => render(
  <MemoryRouter initialEntries={[url]}>
    <Where />
    <Routes>
      <Route path="/journal" element={<JournalLayout />}>
        <Route index element={<p>today page</p>} />
        <Route path="insights" element={<p>insights page</p>} />
        <Route path="accounts" element={<p>accounts page</p>} />
        <Route path="community" element={<p>community page</p>} />
      </Route>
    </Routes>
  </MemoryRouter>,
)
beforeEach(() => { flag.on = true; phone.on = false; asked.filter = undefined; globalThis.fetch = vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) })) })

describe('the Journal, all of it on boards', () => {
  it('has no page tabs and no header of its own, and hands the page to the boards', async () => {
    at('/journal/insights')
    expect(await screen.findByTestId('boards')).toBeTruthy()
    expect(screen.getByTestId('boards').dataset.settings).toBe('true')
    expect(screen.getByText('insights page')).toBeTruthy()
    expect(screen.queryAllByRole('navigation', { name: /Journal sections/ })).toHaveLength(0)
    expect(screen.queryByTestId('account-selector')).toBeNull()       // the bar has the one
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Trade Journal')
  })
  it('a button that is switched off while it works gets the keyboard back, on every page (lib/keyboardKept.js)', async () => {
    at('/journal')
    await screen.findByTestId('boards')
    const noticed = () => act(async () => { await Promise.resolve() })
    await vi.dynamicImportSettled()      // loaded once the page stands
    const button = screen.getByRole('button', { name: 'More' })
    button.focus(); button.blur()        // a browser takes it away from a button that is switched off
    button.disabled = true; await noticed()
    button.disabled = false; await noticed()
    expect(button).toHaveFocus()
  })
  it('keeps everything the old header held in the one menu', async () => {
    at('/journal')
    await screen.findByTestId('boards')
    for (const [name, shows] of [['All insights', 'insights page'], ['Accounts', 'accounts page'], ['Community', 'community page'],
      ['Generate report', 'report'], ['Account settings', 'account settings'], ['Keyboard shortcuts', 'shortcuts']]) {
      fireEvent.click(screen.getByRole('button', { name }))
      expect(await screen.findByText(shows)).toBeTruthy()
    }
    expect(screen.getByRole('button', { name: 'Help' })).toBeTruthy()
  })
  it('All insights is opened with the filter of the board it was opened from; the other pages take none', async () => {
    asked.filter = '?sc_side=Long&sc_v=1'
    at('/journal')
    await screen.findByTestId('boards')
    for (const [name, opens] of [['All insights', '/journal/insights?sc_side=Long&sc_v=1'], ['Accounts', '/journal/accounts'], ['Community', '/journal/community']]) {
      fireEvent.click(screen.getByRole('button', { name }))
      expect(screen.getByTestId('where').textContent).toBe(opens)
    }
  })
  it('on a phone, which has no keyboard, the menu has no keyboard shortcuts; everything else is there', async () => {
    phone.on = true
    at('/journal')
    await screen.findByTestId('boards')
    expect(screen.queryByRole('button', { name: 'Keyboard shortcuts' })).toBeNull()
    for (const name of ['All insights', 'Accounts', 'Community', 'Generate report', 'Account settings', 'Help']) expect(screen.getByRole('button', { name })).toBeTruthy()
  })
  it('the Notebook\'s own way to the Journal\'s tools opens that menu', async () => {
    at('/journal')
    const more = await screen.findByRole('button', { name: 'More' })
    openJournalTools()
    await waitFor(() => expect(more.dataset.opened).toBe('yes'))
  })
  it('CONTROL: with the boards off the old Journal is as it was', async () => {
    flag.on = false
    at('/journal/insights')
    expect(screen.queryByTestId('boards')).toBeNull()
    expect(screen.getAllByRole('navigation', { name: /Journal sections/ }).length).toBeGreaterThan(0)
    expect(await screen.findByTestId('account-selector')).toBeTruthy()      // its own chunk: the boards never load it
  })
})
