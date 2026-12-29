import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { SWRConfig } from 'swr'
import GoalProgress from './GoalProgress'
import Milestones from './Milestones'
import { BoardPartContext } from '../../lib/tabHotkey'

const every = vi.hoisted(() => ({ now: null }))      // what useJ2Accounts answers: read only with All accounts
vi.mock('../../hooks/useJ2Accounts', () => ({ default: () => ({ accounts: [], isLoading: false, failed: false, error: null, refresh: vi.fn(), ...every.now }) }))

let periods, readOk, saveOk, saved
beforeEach(() => {
  periods = { daily: { pnl: 250 }, weekly: { pnl: -120.5 }, monthly: { pnl: 1974.2 }, yearly: { pnl: 30000 } }
  readOk = true; saveOk = true; saved = []; every.now = null
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    if (init.method === 'PUT') { saved.push([String(url), JSON.parse(init.body)]); return { ok: saveOk, status: saveOk ? 200 : 500, json: async () => ({}) } }
    return { ok: readOk, status: readOk ? 200 : 500, json: async () => ({ periods }) }
  })
})

const show = (goals, props) => render(
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
    <GoalProgress account={goals && { id: 'a1', name: 'Robinhood', goals }} {...props} />
  </SWRConfig>)
const rows = () => screen.getAllByRole('listitem').map((li) => li.textContent)
const field = () => screen.getByRole('textbox', { name: 'Goal in dollars' })

describe('GoalProgress', () => {
  it.each([['none was ever set', {}], ['every one is zero or empty', { daily: 0, weekly: null }]])('is one sentence with the way to set a goal while %s', (_, goals) => {
    show(goals)
    expect(screen.getByText('What do you want to make in a day, a week or a month?')).toBeInTheDocument()
    expect(screen.queryAllByRole('listitem')).toHaveLength(0)
    expect(screen.queryByText(/\$/)).toBeNull()
  })

  it('has a row for each goal that is set, with how far it is, and invents none', async () => {
    show({ daily: 500, weekly: 1000, yearly: 24000 })
    await waitFor(() => expect(rows()).toEqual(['Today+$250 of $50050%', 'This week-$121 of $1,0000%', 'This year+$30,000 of $24,000Reached']))
    expect(screen.getByRole('button', { name: 'Add a goal' })).toBeInTheDocument()
  })

  it('is in whole dollars in every row, and in cents only beside a goal that has them', () => {
    const of = (goals, made) => { const { unmount } = show(goals, { progress: { periods: { daily: { pnl: made }, weekly: { pnl: made } } } }); const is = rows(); unmount(); return is }
    expect(of({ daily: 500, weekly: 1500 }, 114.8)).toEqual(['Today+$115 of $50022%', 'This week+$115 of $1,5007%'])
    expect(of({ daily: 12.5 }, 114.8)).toEqual(['Today+$114.80 of $12.50Reached'])
    expect(of({ daily: 500 }, -0.4)).toEqual(['Today$0 of $5000%'])
  })

  it('claims no result while it is read, and says so when it could not be read', async () => {
    readOk = false
    show({ daily: 500 })
    expect(rows()).toEqual(['Today— of $500'])
    expect(await screen.findByText("Couldn't load the progress of your goals.")).toBeInTheDocument()
    readOk = true
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(rows()).toEqual(['Today+$250 of $50050%']))
  })

  it('takes the progress a page already read, without asking again', () => {
    show({ daily: 500 }, { progress: { periods } })
    expect(rows()).toEqual(['Today+$250 of $50050%'])
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })

  it('sets the first goal: the form opens on a day, and the focus is in it', async () => {
    show({})
    fireEvent.click(screen.getByTestId('goal-nudge'))
    expect(field()).toHaveFocus()
    expect(screen.getByRole('button', { name: 'Goal for: A day' }).closest('[data-menus="theme"]')).not.toBeNull()   // the menu in the member's colours
    fireEvent.change(field(), { target: { value: '$1,500' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(saved).toEqual([['/api/j2/accounts/a1/goals', { daily: 1500 }]]))
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull())
  })

  it.each(['', '0', '-20', 'lots'])('does not send "%s" and says what is wanted', (words) => {
    show({})
    fireEvent.click(screen.getByTestId('goal-nudge'))
    fireEvent.change(field(), { target: { value: words } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Write an amount above $0.')
    expect(saved).toEqual([])
  })

  it('changes one and leaves the others; a save that fails says so and keeps what was written', async () => {
    saveOk = false
    show({ daily: 500, monthly: 2000 })
    fireEvent.click(screen.getByRole('button', { name: 'Edit the goal for this month' }))
    expect(field()).toHaveValue('2000')
    fireEvent.change(field(), { target: { value: '3000' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Couldn’t save this goal. Try again.')).toBeInTheDocument()
    expect(field()).toHaveValue('3000')
    saveOk = true
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull())
    expect(saved.at(-1)[1]).toEqual({ daily: 500, monthly: 3000 })
  })

  it('takes one away by leaving it out, and can put it back', async () => {
    show({ daily: 500, monthly: 2000 })
    fireEvent.click(screen.getByRole('button', { name: 'Edit the goal for today' }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove goal' }))
    const line = (await screen.findByText('$500 a day')).closest('p')
    expect(line).toHaveTextContent(/^Removed \$500 a day\. Undo$/)
    expect(within(line).getByText('$500 a day')).toHaveAttribute('data-private')
    expect(saved.at(-1)[1]).toEqual({ monthly: 2000 })
    fireEvent.click(within(line).getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(saved.at(-1)[1]).toEqual({ daily: 500, monthly: 2000 }))
  })

  it('Escape closes the form, not what is around it', () => {
    const outer = vi.fn()
    render(<div onKeyDown={outer}><SWRConfig value={{ provider: () => new Map() }}><GoalProgress account={{ id: 'a1', goals: {} }} /></SWRConfig></div>)
    fireEvent.click(screen.getByTestId('goal-nudge'))
    fireEvent.keyDown(field(), { key: 'Escape' })
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(outer).not.toHaveBeenCalled()
  })

  describe('All accounts', () => {
    const ACCOUNTS = [{ id: 'a1', name: 'Default', goals: { daily: 500, monthly: 2000 } }, { id: 'a2', name: 'Old', goals: { weekly: 0 } }, { id: 'a3', name: 'Swing IRA', goals: { monthly: 1500 } }]
    const groups = () => screen.getAllByRole('list').map((ul) => [ul.previousElementSibling.textContent, ...within(ul).getAllByRole('listitem').map((li) => li.textContent)])
    it('each account that has goals stands under its name; they are never added up', async () => {
      every.now = { accounts: ACCOUNTS }
      show(null)
      await waitFor(() => expect(groups()).toEqual([
        ['Default', 'Today+$250 of $50050%', 'This month+$1,974 of $2,00098%'], ['Swing IRA', 'This month+$1,974 of $1,500Reached']]))
      expect(globalThis.fetch.mock.calls.map(([url]) => url)).toEqual(['/api/j2/accounts/a1/goal-progress', '/api/j2/accounts/a3/goal-progress'])
      expect(screen.queryByText('Old')).toBeNull()
      expect(screen.queryByTestId('goal-nudge')).toBeNull()
      expect(screen.queryByRole('button', { name: 'Add a goal' })).toBeNull()          // which account would it be for?
      expect(screen.getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(
        ['Edit the goal for today, Default', 'Edit the goal for this month, Default', 'Edit the goal for this month, Swing IRA'])
    })
    it('the last goal of one of them can be taken away and put back', async () => {
      every.now = { accounts: ACCOUNTS }
      const { rerender } = show(null)
      fireEvent.click(screen.getByRole('button', { name: 'Edit the goal for this month, Swing IRA' }))
      fireEvent.click(screen.getByRole('button', { name: 'Remove goal' }))
      expect(await screen.findByText('$1,500 a month')).toBeInTheDocument()
      expect(saved.at(-1)).toEqual(['/api/j2/accounts/a3/goals', {}])
      every.now = { accounts: [ACCOUNTS[0], { ...ACCOUNTS[2], goals: {} }] }      // what the list says from now on
      rerender(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><GoalProgress account={null} /></SWRConfig>)
      expect(screen.getByText('Swing IRA')).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
      await waitFor(() => expect(saved.at(-1)).toEqual(['/api/j2/accounts/a3/goals', { monthly: 1500 }]))
    })
    it('says that none has a goal, and how to set one; a member with one account sets it right there', () => {
      every.now = { accounts: [ACCOUNTS[1], { id: 'a4', name: 'New', goals: null }] }
      const { unmount } = show(null)
      expect(screen.getByText('No goals yet. Choose a single account to set one.')).toBeInTheDocument()
      expect(screen.queryByRole('button')).toBeNull()
      unmount()
      every.now = { accounts: [ACCOUNTS[1]] }
      show(null)
      expect(screen.getByRole('button', { name: 'Set a goal' })).toBeInTheDocument()
    })
    it('claims nothing while the accounts are read, and says so when they could not be', () => {
      every.now = { isLoading: true }
      const { container, unmount } = show(null, { bare: true })
      expect(container.textContent).toBe('')
      unmount()
      const refresh = vi.fn()
      every.now = { failed: true, error: new Error('500'), refresh }
      show(null)
      expect(screen.getByText("Couldn't load your goals.")).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
      expect(refresh).toHaveBeenCalledTimes(1)
    })
  })

  it('has a card and a heading of its own on a page, and neither on a board or in the card of a page', () => {
    const { unmount } = show({})
    expect(within(screen.getByRole('region', { name: 'Goals' })).getByRole('heading', { name: 'Goals' })).toBeInTheDocument()
    unmount()
    const bare = show({}, { bare: true })
    expect(screen.queryByRole('heading')).toBeNull()
    bare.unmount()
    render(<BoardPartContext.Provider value><SWRConfig value={{ provider: () => new Map() }}><GoalProgress account={{ id: 'a1', goals: {} }} /></SWRConfig></BoardPartContext.Provider>)
    expect(screen.queryByRole('heading')).toBeNull()
  })
})

describe('Milestones: one more row', () => {
  const row = (totalReturn) => { render(<ul><Milestones totalReturn={totalReturn} /></ul>); return screen.getByRole('listitem').textContent }
  it.each([
    ['before the first', 0.004, 'ReturnMilestones at 1%, 5%, 10%, 25%, 50% and 100%+0.4%, next 1%'],
    ['on the way', 0.0824, 'ReturnMilestones reached: 1% and 5%+8.2%, next 10%'],
    ['past the last', 1.34, 'ReturnEvery milestone reached+134.0%'],
    ['under water', -0.031, 'ReturnMilestones at 1%, 5%, 10%, 25%, 50% and 100%-3.1%, next 1%'],
    ['not known', undefined, 'Return—'],
  ])('%s', (_, totalReturn, words) => { expect(row(totalReturn)).toBe(words) })
})
