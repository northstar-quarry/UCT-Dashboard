import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import Found from './Found'
import { fieldName, fieldText, isLeftOut, isMoney, plainKey, signOf } from './foundWords'

// The running year is left out of a date in words, and the dates here are of 2026.
beforeEach(() => { vi.setSystemTime(new Date('2026-12-28T17:00:00Z')) })
afterEach(() => { vi.useRealTimers() })

const show = (result, name = 'Setup stats', tool) => render(<Found name={name} result={result} tool={tool} />)
const figures = () => Object.fromEntries([...document.querySelectorAll('dl > div')].map((d) => [d.querySelector('dt').textContent, d.querySelector('dd').textContent]))
const table = (name) => within(screen.getByRole('table', { name })).getAllByRole('row').map((r) => [...r.children].map((x) => x.textContent))

describe('what a field is called, and what it says', () => {
  it.each([
    ['net_pnl_dollar', 'Net P&L'], ['trade_count', 'Trades'], ['win_rate', 'Win rate'], ['avg_r', 'Average R'], ['some_new_field', 'Some new field'], ['toString', 'ToString'],
    ['paid_dollar', 'Paid'], ['received_dollar', 'Received'], ['mistake_tags', 'Mistakes'], ['emotion_tags', 'Feelings'],
  ])('%s is "%s"', (key, words) => { expect(fieldName(key)).toBe(words) })

  it.each([
    ['win_rate', 0.5466, '55%'], ['win_rate', 62, '62%'], ['net_pnl_dollar', 1204.5, '+$1,204.50'], ['net_pnl_dollar', -45.1, '-$45.10'], ['entry_price', 12.5, '$12.50'],
    ['avg_r', 1.5, '+1.50R'], ['r_multiple', -0.5, '-0.50R'], ['pnl_pct', 3.14159, '+3.14%'], ['trade_count', 1200, '1,200'], ['closed', true, 'Yes'], ['muted', false, 'No'],
    ['exit_date', '2026-12-01T15:00:00Z', 'Dec 1'], ['span', '2026-12-01 to 2026-12-05', 'Dec 1 to Dec 5'], ['key', '09:00', '9 AM'], ['key', 'Tue', 'Tuesday'], ['tag', 'early_exit', 'Early exit'],
    ['side', 'Long', 'Long'], ['side', 'long', 'Long'], ['regime', 'amber', 'Amber'], ['mistake_tags', 'fomo', 'FOMO'], ['mistake_tags', 'chased the open', 'Chased the open'], ['categories_remaining', 'sizing', 'Sizing'],
    ['role', 'user', 'You'], ['tf', 'D', 'Daily'], ['trading_mode', 'both', 'Shares and options'], ['verdict', 'SKIP', 'Skip'], ['grade', 'A+', 'A+'],
    ['account_size', 100000, '$100,000'], ['cooling_off_minutes_after_loss', 1, '1 minute'], ['cooling_off_minutes_after_loss', 30, '30 minutes'], ['a_plus_risk_multiplier', 1.5, '1.5 times your max risk'],
    ['pnl_percent', 0.0438, '+4.38%'], ['max_risk_per_trade_pct', 1, '1%'], ['confidence', 80, '80%'], ['confidence', 'medium', null], ['detected_at', 1766966400, 'Dec 28, 2025'],
    ['x', null, null], ['x', '', null],
  ])('%s %s reads "%s"', (key, value, words) => { expect(fieldText(key, value)).toBe(words) })

  it.each([['maxRiskPerTradePct', 'max_risk_per_trade_pct'], ['accountSize', 'account_size'], ['win_rate', 'win_rate'], ['Fri', 'Fri'], ['09:00', '09:00'], ['0.5-1.0%', '0.5-1.0%'], ['Pullback to 21 EMA', 'Pullback to 21 EMA']])(
    'the field %s is read as %s', (key, plain) => { expect(plainKey(key)).toBe(plain) })

  it('leaves out what only the program needs', () => {
    for (const key of ['id', 'trade_id', 'account_ids', 'args', 'metadata', 'created_at', 'ok']) expect(isLeftOut(key)).toBe(true)
    for (const key of ['symbol', 'win_rate', 'paid', 'side']) expect(isLeftOut(key)).toBe(false)
  })

  it('dollars are masked in privacy mode; a rate, a count and a percentage are not. Only a result has a colour', () => {
    expect(['net_pnl_dollar', 'entry_price', 'account_size', 'avg_loss_dollar', 'paid_dollar', 'received_dollar'].map((k) => isMoney(k, 5))).toEqual([true, true, true, true, true, true])
    expect(['win_rate', 'pnl_pct', 'trade_count', 'hold_days', 'avg_r'].map((k) => isMoney(k, 5))).toEqual([false, false, false, false, false])
    expect(['net_pnl_dollar', 'avg_r'].map((k) => signOf(k, -5))).toEqual([-5, -5])
    expect(['entry_price', 'trade_count', 'profit_factor'].map((k) => signOf(k, -5))).toEqual([undefined, undefined, undefined])
  })
})

describe('Found', () => {
  it('figures with their names, money masked', () => {
    show({ trade_count: 42, win_rate: 0.6, net_pnl_dollar: 1204.5, r_count: 40, trade_id: 'x1' })
    expect(figures()).toEqual({ Trades: '42', 'Win rate': '60%', 'Net P&L': '+$1,204.50' })
    expect(screen.getByText('+$1,204.50').closest('[data-private]')).not.toBeNull()
  })

  it('a list as a table, eight rows of it, and how many more there are', () => {
    show({ trades: Array.from({ length: 11 }, (_, i) => ({ id: `t${i}`, symbol: `S${i}`, side: 'long', exit_date: '2026-12-01', pnl_dollar: i - 1 })) }, 'Recent trades')
    const rows = table('Trades')
    expect(rows[0]).toEqual(['Symbol', 'Side', 'Closed', 'P&L'])
    expect(rows).toHaveLength(9)
    expect(rows[1]).toEqual(['S0', 'Long', 'Dec 1', '-$1.00'])
    expect(screen.getByText('And 3 more.')).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/t0|pnl_dollar/)
  })

  it('an option trade says what it is instead of a side, and its size in contracts', () => {
    const option = (more) => ({ symbol: 'SPY', option: 'Put credit spread', side: 'Short', contracts: 2, received_dollar: 85, expires: '2027-01-15', shares: null, entry_price: null, days_held: 3, ...more })
    const { unmount } = show({ count: 3, positions: [
      { symbol: 'AAPL', side: 'Long', shares: 100, entry_price: 150, stop_price: 140, days_held: 12 }, option(), option({ symbol: 'TSLA', option: 'Long put', side: 'Long', contracts: 1, expired: true }),
    ] }, 'Open positions', 'get_open_positions')
    expect(table('Positions')).toEqual([['Symbol', 'Side', 'Shares', 'Entry', 'Stop', 'Days held'], ['AAPL', 'Long', '100', '$150.00', '$140.00', '12'],
      ['SPY', 'Put credit spread', '2 contracts', '—', '—', '3'], ['TSLA', 'Long put, expired', '1 contract', '—', '—', '3']])
    unmount()
    show({ count: 1, positions: [option()] }, 'Open positions', 'get_open_positions')
    expect(table('Positions')).toEqual([['Symbol', 'Side', 'Days held', 'Received', 'Expires', 'Contracts'], ['SPY', 'Put credit spread', '3', '$85.00', 'Jan 15, 2027', '2']])
  })

  it('an average over some of the trades says over how many', () => {
    const { unmount } = show({ trade_count: 4, avg_r: 2, r_count: 1 })
    expect(figures()).toEqual({ Trades: '4', 'Average R': '+2.00R (1 of 4)' })
    unmount()
    show({ setups: [{ setup: 'Flag', trade_count: 3, avg_r: 1, r_count: 3 }, { setup: 'Range', trade_count: 5, avg_r: -0.5, r_count: 2 }, { setup: 'Hedge', trade_count: 2, avg_r: null, r_count: 0 }] })
    expect(table('Setups').slice(1)).toEqual([['Flag', '3', '+1.00R'], ['Range', '5', '-0.50R (2 of 5)'], ['Hedge', '2', '—']])
  })

  it('a list kept by name is a table too, and so are two groups with the same figures', () => {
    const { unmount } = show({ buckets: { '09:00': { trade_count: 4, win_rate: 0.5 }, '10:00': { trade_count: 6, win_rate: 0.7 } } })
    expect(table('Buckets')).toEqual([['Hour', 'Trades', 'Win rate'], ['9 AM', '4', '50%'], ['10 AM', '6', '70%']])
    unmount()
    show({ a: { setup: 'VCP', trade_count: 4, avg_r: 1 }, b: { setup: 'Flag', trade_count: 5, avg_r: -1 } }, 'Compare setups')
    expect(table('Compare setups').slice(1)).toEqual([['VCP', '4', '+1.00R'], ['Flag', '5', '-1.00R']])
  })

  it('weekdays and hours stand in their own order, trades with the last one first', () => {
    const one = { trade_count: 1 }
    const { unmount } = show({ buckets: { Fri: one, Mon: one, Wed: one } })
    expect(table('Buckets')).toEqual([['Day', 'Trades'], ['Monday', '1'], ['Wednesday', '1'], ['Friday', '1']])
    unmount()
    const next = show({ buckets: { '14:00': one, '09:00': one } })
    expect(table('Buckets').slice(1).map(([hour]) => hour)).toEqual(['9 AM', '2 PM'])
    next.unmount()
    show({ trades: [{ symbol: 'A', exit_date: '2026-12-01T15:00:00+00:00' }, { symbol: 'B', exit_date: '2026-12-25T19:00:00+00:00' }] }, 'Recent trades')
    expect(table('Trades').slice(1)).toEqual([['B', 'Dec 25'], ['A', 'Dec 1']])
  })

  it('trades are a table of figures, also where some of them have notes', () => {
    show({ count: 2, range: '2026-11-29 to 2026-12-29', trades: [
      { symbol: 'META', side: 'Short', shares: 26, setup: 'Breakout', exit_date: '2026-12-01T15:25:00+00:00', pnl_dollar: 544.54, r_multiple: 1.32, mistake_tags: [], notes: 'Waited for the retest and took it in two pieces, the second one too late.' },
      { symbol: 'SOFI', side: 'Long', shares: 400, setup: null, exit_date: '2026-12-02T15:25:00+00:00', pnl_dollar: -20, r_multiple: null, mistake_tags: ['fomo'], notes: '' },
    ] }, 'Recent trades')
    expect(figures()).toEqual({ Dates: 'Nov 29 to Dec 29' })
    expect(table('Trades')).toEqual([
      ['Symbol', 'Side', 'Setup', 'Closed', 'R', 'P&L'], ['SOFI', 'Long', '—', 'Dec 2', '—', '-$20.00'], ['META', 'Short', 'Breakout', 'Dec 1', '+1.32R', '+$544.54']])
    // words begin at the left, numbers end at the right
    for (const row of screen.getAllByRole('row')) expect([...row.children].map((c) => c.hasAttribute('data-text'))).toEqual([false, true, true, true, false, false])
  })

  it('winners and losers side by side, with how many trades each were', () => {
    show({ winners: { count: 8, avg_days: 1.9, median_days: 2 }, losers: { count: 7, avg_days: 3.1, median_days: 4 }, hint: 'holding_losers', days: 180, confidence: 'medium' }, 'Days held', 'analyze_hold_duration')
    const [head, ...rows] = table('Days held')
    expect(head.slice(1)).toEqual(['Trades', 'Average days held', 'Median days held'])
    expect(screen.getAllByRole('columnheader')[0].querySelector('.sr-only')).not.toBeNull()
    expect(rows).toEqual([['Winners', '8', '1.9', '2'], ['Losers', '7', '3.1', '4']])
    expect(figures()).toEqual({ 'What it shows': 'Holding losers', 'Days looked at': '180' })
  })

  it.each([['Win', 3, 'What the next 3 trades made after a win.'], ['Loss', 1, 'What the next trade made after a loss.']])('after a %s: how many trades it looked at is no result', (prior, n, lead) => {
    const { container } = show({ prior_outcome: prior, n, trade_count: 187, win_rate: 0.58 }, 'After a win or a loss', 'analyze_sequence')
    expect(container.firstChild).toHaveTextContent(lead)
    expect(figures()).toEqual({ Trades: '187', 'Win rate': '58%' })
  })

  it('the settings by the names they have in Account settings', () => {
    show({ settings: {
      id: 'q9', userId: 'q8', accountName: 'Default', accountSize: 50000, accountSizeIsDefault: false, tradingMode: 'shares', positionClosing: 'FIFO', maxRiskPerTradePct: 1, dailyLossLimitPct: null, coolingOffMinutesAfterLoss: 30,
      setups: ['VCP', 'Pullback to 21 EMA'], aPlusSetups: [], setupRules: { VCP: [{ id: 'r1' }] }, mutedSetups: [{ setup_name: 'VCP', until_date: '2027-01-15' }], paperOnlyDays: [{ date: '2027-01-04' }],
    } }, 'Account settings', 'get_account_settings')
    expect(figures()).toEqual({ 'Account size': '$50,000', 'This account trades': 'Shares only', 'Max risk per trade': '1%', 'Pause after a loss': '30 minutes' })
    expect(document.body).toHaveTextContent('Setups: VCP, Pullback to 21 EMAMuted setups: VCP until Jan 15, 2027Paper only days: Jan 4, 2027')
    expect(document.body.textContent).not.toMatch(/FIFO|q9|q8|Default/)
  })
  it('an account whose size nobody set says so, and not the size the app takes instead', () => {
    show({ settings: { accountSize: 100000, accountSizeIsDefault: true } }, 'Account settings', 'get_account_settings')
    expect(document.body.textContent).toBe('No account size is set.')
  })

  it('what it wants to ask is read as the server words it for the member', () => {
    show({ suggestions: [{ id: 'q9', suggestion: 'User marked weekly_review from 2026-12-12 as unhelpful', said: 'You marked a weekly review as not helpful on December 12.' }, { id: 'q8', suggestion: 'You skip Mondays.' }] }, 'What it wants to ask you', 'list_pending_profile_suggestions')
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['You marked a weekly review as not helpful on December 12.', 'You skip Mondays.'])
  })

  it('a check before a trade: its verdict, its words, and the reasons a model gave', () => {
    const { unmount } = show({ label: 'SKIP', risk_pct: 2.5, paragraph: 'This trade risks 2.50% of your account.', factors: ['it risks 2.50%'], source: 'hard_check', hard_check_failed: 'risk_cap_breach', verdict_id: 'q9' }, 'Pre-trade check', 'pre_trade_verdict')
    expect(document.body.textContent).toBe('VerdictSkipRisk2.5%This trade risks 2.50% of your account.')
    unmount()
    show({ label: 'ERROR', paragraph: 'All accounts are chosen.', factors: ['no account size'], source: 'hard_check', risk_pct: null }, 'Pre-trade check', 'pre_trade_verdict')
    expect(document.body.textContent).toBe('All accounts are chosen.')
  })

  it('sentences stand one under the other, short names in a line', () => {
    const { unmount } = show({ arcs: ['3 losses in a row on VCP (META, SMCI, TTD)', 'the last 15 trades lost $2,028 together'] }, 'Good and bad runs')
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['3 losses in a row on VCP (META, SMCI, TTD)', 'The last 15 trades lost $2,028 together'])
    expect(screen.getByText('$2,028').closest('[data-private]')).not.toBeNull()
    unmount()
    show({ session_id: null, questions_asked: 2, categories_covered: ['identity'], categories_remaining: ['setups', 'psychology'] })
    expect(document.body).toHaveTextContent('Questions asked2Talked about: IdentityStill to come: Setups, Psychology')
  })

  it('words are read as text', () => {
    show({ notes: [{ title: 'After a loss', body: 'You **chase** when the first trade of the day was a loss, every time.\n\n- Wait ten minutes' }] })
    expect(document.querySelector('strong').textContent).toBe('chase')
    expect(screen.getByRole('listitem')).toHaveTextContent('Wait ten minutes')
    expect(document.body.textContent).not.toMatch(/\*/)
  })

  it.each([
    [undefined, 'No answer yet.'], [{ error: 'KeyError: x' }, 'This could not be read.'], [null, 'It found nothing.'], [{}, 'It found nothing.'], [{ count: 0, trades: [] }, 'It found nothing.'], [{ trade_id: 'x' }, 'It found nothing.'],
    [{ ok: true, symbol: 'PLTR', tf: 'D', count: 0, detections: [] }, 'It found nothing.'], [{ matches: [], count: 0, query: 'week' }, 'It found nothing.'], [{ list: [{ x: [1] }] }, 'It found nothing.'], [{ interventions: [] }, 'It found nothing.'],
    [{ divergences: [], checked_days: 30, account_size_note: 'No account size on file, so these numbers use a default account size.' }, 'It found nothing.No account size on file, so these numbers use a default account size.'],
    [{ buckets: [], note: 'account size not configured' }, 'Account size not configured'],
  ])('%j says "%s"', (result, words) => {
    const { container } = show(result)
    expect(container.textContent).toBe(words)
  })

  it('never shows the data itself', () => {
    for (const result of [{ a: { b: { c: 1 } } }, [1, 2], 'plain words', { list: [{ x: { y: 1 } }] }, { list: [null] }, { list: [{}] }, { list: [{ id: 'q9' }, { x: [1] }] }]) {
      const { container, unmount } = show(result)
      expect(container.textContent).not.toMatch(/\{|\}|\[object|undefined|NaN|q9/i)
      unmount()
    }
  })
})
