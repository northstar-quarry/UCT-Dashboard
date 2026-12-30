/**
 * AccountsSurface (B6) — the canonical account-management home, `/journal/accounts`.
 *
 * What it puts together: the account list, how the brokers are doing (with the way to the Settings, where a broker is connected),
 * the goals of the chosen account and, from two accounts on, the accounts side by side. The parts with reads of their own are
 * stubbed: the point is that the page WIRES them, and what it says when a read fails.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import AccountsSurface from './AccountsSurface'

const MAIN = { id: 'a1', name: 'Main', color: 'green', broker: null, startingBalance: 10000 }
const SWING = { id: 'a2', name: 'Swing', color: 'blue', broker: 'Schwab', startingBalance: 500 }
let accounts
let comparison
let chosen
const setAccount = vi.fn()
const askAgain = vi.fn()

vi.mock('../hooks/useJ2Accounts', () => ({ default: () => ({ accounts, isLoading: false, error: null, refresh: vi.fn() }) }))
vi.mock('../hooks/useJ2AccountComparison', () => ({ default: () => comparison }))
vi.mock('../hooks/useJ2SelectedAccount', () => ({
  default: () => ({ accountId: chosen?.id ?? null, account: chosen, setAccount, accounts, isLoading: false }),
}))
vi.mock('../components/trust/SyncTrustCenter', () => ({
  default: ({ everywhere }) => <div data-testid="broker-line">{everywhere ? 'all brokers' : 'this account'}</div>,
}))
vi.mock('../components/accounts/ComparisonGrid', () => ({ default: () => <div data-testid="comparison-grid">comparison</div> }))
vi.mock('../components/accounts/GoalProgress', () => ({
  default: ({ account, children }) => <div data-testid="goal-progress">{account ? account.name : 'pick one'}{children}</div>,
}))
vi.mock('../components/accounts/Milestones', () => ({ default: ({ totalReturn }) => <div data-testid="milestones">{totalReturn}</div> }))
vi.mock('../components/accounts/NewAccountModal', () => ({ default: () => <div data-testid="new-account-modal" /> }))

const FIGURES = [
  { id: 'a1', tradeCount: 12, currentBalance: 10500, totalReturn: 0.05 },
  { id: 'a2', tradeCount: 1, currentBalance: null, totalReturn: -0.02 },
]
beforeEach(() => {
  setAccount.mockClear()
  askAgain.mockClear()
  accounts = [MAIN]
  chosen = MAIN
  comparison = { accounts: FIGURES.slice(0, 1), isLoading: false, error: null, refresh: askAgain }
})
const renderSurface = () => render(<MemoryRouter><AccountsSurface /></MemoryRouter>)
const two = () => { accounts = [MAIN, SWING]; comparison = { ...comparison, accounts: FIGURES } }
const rows = () => within(screen.getByRole('region', { name: 'Your accounts' })).getAllByRole('listitem').map((n) => n.textContent)

describe('AccountsSurface — canonical account-management home', () => {
  it('lists each account with its balance, return and trades; a balance the broker has not sent is a dash', () => {
    two()
    renderSurface()
    expect(rows()).toEqual(['Main$10,500.00+5.0%12 tradesChosen', 'SwingSchwab—-2.0%1 tradeChoose'])
  })

  it('Choose makes an account the one the Journal follows', () => {
    two()
    renderSurface()
    expect(screen.getByRole('button', { name: 'Main is chosen' })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(screen.getByRole('button', { name: 'Choose Swing' }))
    expect(setAccount).toHaveBeenCalledWith('a2')
  })

  it('an only account says nothing about being chosen, and can be chosen while it is not', () => {
    const { unmount } = renderSurface()
    expect(rows()).toEqual(['Main$10,500.00+5.0%12 trades'])
    unmount()
    chosen = null
    renderSurface()
    fireEvent.click(screen.getByRole('button', { name: 'Choose Main' }))
    expect(setAccount).toHaveBeenCalledWith('a1')
  })

  it('says how all brokers are doing, whichever account is chosen', () => {
    renderSurface()
    expect(screen.getByTestId('broker-line')).toHaveTextContent('all brokers')
  })

  it('has the goals and the milestones of the chosen account; with All accounts it asks for one', () => {
    two()
    const { unmount } = renderSurface()
    expect(screen.getByTestId('goal-progress')).toHaveTextContent('Main0.05')
    unmount()
    chosen = null
    renderSurface()
    expect(screen.getByTestId('goal-progress')).toHaveTextContent('pick one')
    expect(screen.queryByTestId('milestones')).toBeNull()
  })

  it('puts the accounts side by side from two on', () => {
    const { unmount } = renderSurface()
    expect(screen.queryByTestId('comparison-grid')).toBeNull()
    unmount()
    two()
    renderSurface()
    expect(screen.getByTestId('comparison-grid')).toBeInTheDocument()
  })

  it('figures that could not be read are one dash with one way to ask again, never the starting balance or "0 trades"', () => {
    two()
    comparison = { accounts: [], isLoading: false, error: new Error('500'), failed: true, refresh: askAgain }
    renderSurface()
    expect(rows()).toEqual(['Main—Chosen', 'SwingSchwab—Choose'])
    expect(screen.getAllByText(/^Couldn't load/)).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(askAgain).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('comparison-grid')).toBeNull()
  })

  it('New account opens its window; how accounts work is behind the "?"', () => {
    renderSurface()
    expect(screen.queryByText(/Make an account for each broker/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'About accounts' }))
    expect(screen.getByText(/Make an account for each broker/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'New account' }))
    expect(screen.getByTestId('new-account-modal')).toBeInTheDocument()
  })

  it('uses no emoji (UIcon only)', () => {
    const { container } = renderSurface()
    expect(container.textContent).not.toMatch(/\p{Extended_Pictographic}/u)
  })
})
