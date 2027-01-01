import { describe, it, expect, beforeEach, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { SWRConfig } from 'swr'

// The section draws `analytics.psychology`. What it asks the server for (the rules of the account, the trades to tag) goes
// through fetch, which answers with nothing here.
import PsychologySection from './PsychologySection'

const DISMISS_KEY = 'uct.j2.revengeDismissed'

const psychology = {
  emotionOutcomes: [
    { emotion: 'anxious', tradeCount: 2, avgPnl: -12.0, winRate: 0.0, winCount: 0, lossCount: 2 },
    { emotion: 'calm', tradeCount: 12, avgPnl: 85.5, winRate: 0.6667, winCount: 8, lossCount: 4 },
    { emotion: 'greedy', tradeCount: 8, avgPnl: -40.0, winRate: 0.25, winCount: 2, lossCount: 6 },
  ],
  costOfMistakes: {
    total: -145.0,
    byMistake: [
      { mistake: 'early_exit', total: -145.0, count: 2 },
      { mistake: 'chasing', total: -40.0, count: 1 },
    ],
  },
  revenge: {
    flags: [
      { symbol: 'NVDA', prevTradeRef: 'a', tradeRef: 'b', minutesApart: 12.5, pairKey: 'a->b' },
      { symbol: 'TSLA', prevTradeRef: 'c', tradeRef: 'd', minutesApart: 30, pairKey: 'c->d' },
    ],
    timeComponentCoverage: { timed: 20, total: 20 },
  },
  tilt: { byDay: {} },
  taggedTradeCount: 20,
}

function open(overrides = {}, props = {}) {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <PsychologySection analytics={{ psychology: { ...psychology, ...overrides } }} {...props} />
    </SWRConfig>,
  )
}
const headings = () => screen.getAllByRole('heading').map((h) => h.textContent)
const table = (name) => screen.getByRole('table', { name })
const rowOf = (name) => screen.getByRole('rowheader', { name: new RegExp(`^${name}`) }).closest('tr')
const cell = (row, label) => [...row.querySelectorAll('td')].find((td) => td.dataset.label === label).textContent
const reentry = (symbol, minutes) => screen.queryByRole('button', { name: `Not revenge: ${symbol}, ${minutes} minutes after a loss` })

beforeEach(() => {
  localStorage.clear()
  globalThis.fetch = vi.fn(async (url) => ({ ok: true, json: async () => (String(url).includes('/rules') ? [] : { trades: [] }) }))
})

describe('PsychologySection', () => {
  it('has the feelings, the mistakes and the quick re-entries, each with its table', () => {
    open()
    expect(headings()).toEqual(['How trades felt', 'What mistakes cost', 'Back in right after a loss'])
    expect(within(table('Results by feeling')).getAllByRole('rowheader').map((h) => h.firstChild.textContent)).toEqual(['Calm', 'Anxious', 'Greedy'])
    expect(within(table('Results by mistake')).getAllByRole('rowheader')).toHaveLength(2)
    expect(within(table('Quick re-entries after a loss')).getAllByRole('rowheader')).toHaveLength(2)
  })

  it('a feeling has what an average trade made, masked in privacy mode, its trades and its win rate', () => {
    open()
    const calm = rowOf('Calm')
    expect(cell(calm, 'Expectancy')).toBe('+$85.50')
    expect(within(calm).getByText('+$85.50').closest('[data-private]')).not.toBeNull()
    expect(cell(calm, 'Trades')).toBe('12')
    expect(cell(calm, 'Win rate')).toBe('67%')
    expect(cell(rowOf('Greedy'), 'Win rate')).toBe('2 of 8')
  })

  // On a phone the headings are gone: "+$85.50, Trades 12" read as what twelve trades made together.
  it('an average keeps its name on a narrow card, a total does not need one', () => {
    open()
    expect(rowOf('Calm').querySelector('td[data-main]')).toHaveAttribute('data-said')
    expect(rowOf('Early exit').querySelector('td[data-main]')).not.toHaveAttribute('data-said')
  })

  it('says it where a feeling has too few trades to judge, and only there', () => {
    open()
    expect(within(rowOf('Anxious')).getByText('Too few to judge')).toBeInTheDocument()
    expect(within(rowOf('Greedy')).getByText('Too few to judge')).toBeInTheDocument()
    expect(within(rowOf('Calm')).queryByText('Too few to judge')).toBeNull()
  })

  it.each([[1, 'this is an option trade'], [9, 'all of these are option trades']])('%s ended option trades and no share trade: says where feelings are kept, and offers no tagging', (n, words) => {
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <PsychologySection analytics={{ psychology: { emotionOutcomes: [], taggedTradeCount: 0 }, shareTradeCount: 0, strategyCount: n }} />
      </SWRConfig>,
    )
    expect(screen.getByText(`Feelings and mistakes are kept with share trades, and ${words}.`)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Tag / })).toBeNull()
  })

  it('leads the mistakes with what they cost in all, and names them in words, never as codes', () => {
    const { container } = open()
    const all = [...document.querySelectorAll('dl > div')].find((d) => d.textContent.startsWith('All trades with a mistake'))
    expect(all.querySelector('dd').textContent).toBe('-$145.00')
    expect(all.querySelector('[data-private]')).not.toBeNull()
    expect(cell(rowOf('Early exit'), 'Net P&L')).toBe('-$145.00')
    expect(cell(rowOf('Early exit'), 'Trades')).toBe('2')
    expect(container.textContent).not.toContain('early_exit')
  })

  it('a re-entry marked as not revenge leaves the list, stays away the next time, and can be brought back', () => {
    const { unmount } = open()
    fireEvent.click(reentry('NVDA', 13))
    expect(reentry('NVDA', 13)).toBeNull()
    expect(reentry('TSLA', 30)).toBeInTheDocument()
    expect(JSON.parse(localStorage.getItem(DISMISS_KEY))).toEqual(['a->b'])

    unmount()
    open()
    expect(reentry('NVDA', 13)).toBeNull()
    expect(screen.getByText(/1 re-entry marked as not revenge\./)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Show it again' }))
    expect(reentry('NVDA', 13)).toBeInTheDocument()
    expect(JSON.parse(localStorage.getItem(DISMISS_KEY))).toEqual([])
    expect(screen.queryByText(/marked as not revenge/)).toBeNull()
  })

  it('all of them marked: says that none is left, and "again" brings all of them', () => {
    localStorage.setItem(DISMISS_KEY, JSON.stringify(['a->b', 'c->d', 'of-another-account']))
    open()
    expect(screen.getByText('None left.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Show them again' }))
    expect(reentry('NVDA', 13)).toBeInTheDocument()
    expect(reentry('TSLA', 30)).toBeInTheDocument()
    expect(JSON.parse(localStorage.getItem(DISMISS_KEY))).toEqual(['of-another-account'])
  })

  it('a list of marks this computer cannot read is no list, not a broken page', () => {
    localStorage.setItem(DISMISS_KEY, '{"not":"a list"')
    open()
    expect(reentry('NVDA', 13)).toBeInTheDocument()
  })

  it('trades that carry only a date: says that the time is missing, never that there are none', () => {
    for (const timed of [0, 2]) {     // 2 of 14 is under a fifth
      const { unmount } = open({ revenge: { flags: [], timeComponentCoverage: { timed, total: 14 } } })
      expect(screen.getByText('This needs the time of your entries and exits, and most of your trades have only a date.')).toBeInTheDocument()
      expect(screen.queryByText('None found.')).toBeNull()
      unmount()
    }
  })

  it('trades with their times and no quick re-entry: says so', () => {
    open({ revenge: { flags: [], timeComponentCoverage: { timed: 20, total: 20 } } })
    expect(screen.getByText('None found.')).toBeInTheDocument()
    expect(screen.queryByText(/only a date/)).toBeNull()
  })

  it('nothing tagged yet: what tagging is for and the button that starts it; the re-entries need no tag and stay', async () => {
    open({ taggedTradeCount: 0 })
    expect(headings()).toEqual(['Feelings and mistakes', 'Back in right after a loss'])
    expect(screen.queryByRole('table', { name: 'Results by feeling' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Tag my last 20 trades' }))
    expect(screen.getByRole('dialog', { name: 'Tag recent trades' })).toBeInTheDocument()
    expect(await screen.findByText('No closed trades to tag yet.')).toBeInTheDocument()
  })

  it('with tags there is still a way to tag more, and the numbers are read again after it', async () => {
    let analyticsReads = 0
    globalThis.fetch = vi.fn(async (url) => {
      if (String(url).startsWith('/api/j2/analytics')) analyticsReads += 1
      if (String(url).includes('/api/j2/trades')) return { ok: true, json: async () => ({ trades: [{ id: 't1', symbol: 'AMD', side: 'Long', pnlDollar: 5, exitDate: '2026-07-01', mistakeTags: [], emotionTags: [] }] }) }
      return { ok: true, json: async () => (String(url).includes('/rules') ? [] : {}) }
    })
    const { default: useSWR } = await import('swr')
    const Page = () => { useSWR('/api/j2/analytics?accountId=a', (u) => fetch(u).then((r) => r.json())); return <PsychologySection analytics={{ psychology }} /> }
    render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><Page /></SWRConfig>)
    await waitFor(() => expect(analyticsReads).toBe(1))
    fireEvent.click(screen.getByRole('button', { name: 'Tag trades' }))
    await screen.findByText('AMD')
    await act(async () => {})
    fireEvent.click(screen.getByRole('button', { name: 'Finish' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(analyticsReads).toBe(2))
  })

  it('is resilient to a missing psychology part', () => {
    render(<PsychologySection analytics={{}} />)
    expect(headings()).toEqual(['Feelings and mistakes'])
  })

  it('each mistake can be made a rule where one account is chosen, and the rules stand under them', async () => {
    open({}, { accountId: 'acc1' })
    expect(await screen.findByText('None yet. “Make it a rule”, beside a mistake, turns it into one.')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /^Make a rule from / }).map((b) => b.getAttribute('aria-label'))).toEqual(['Make a rule from Early exit', 'Make a rule from Chasing'])
  })

  it('over all accounts there is no rule to make and none to show', () => {
    open()
    expect(screen.queryByRole('button', { name: /^Make a rule from / })).toBeNull()
    expect(screen.queryByText('My rules')).toBeNull()
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })

  it('renders no emoji (all iconography via UIcon)', () => {
    const { container } = open()
    expect(container.textContent).not.toMatch(/\p{Extended_Pictographic}/u)
  })
})
