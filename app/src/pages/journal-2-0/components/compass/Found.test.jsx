import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import Found from './Found'
import { fieldName, fieldText, isLeftOut, isMoney, signOf } from './foundWords'

// The running year is left out of a date in words, and the dates here are of 2026.
beforeEach(() => { vi.setSystemTime(new Date('2026-12-28T17:00:00Z')) })
afterEach(() => { vi.useRealTimers() })

const show = (result, name = 'Setup stats') => render(<Found name={name} result={result} />)
const figures = () => Object.fromEntries([...document.querySelectorAll('dl > div')].map((d) => [d.querySelector('dt').textContent, d.querySelector('dd').textContent]))
const table = (name) => within(screen.getByRole('table', { name })).getAllByRole('row').map((r) => [...r.children].map((x) => x.textContent))

describe('what a field is called, and what it says', () => {
  it.each([
    ['net_pnl_dollar', 'Net P&L'], ['trade_count', 'Trades'], ['win_rate', 'Win rate'], ['avg_r', 'Average R'], ['some_new_field', 'Some new field'], ['toString', 'ToString'],
  ])('%s is "%s"', (key, words) => { expect(fieldName(key)).toBe(words) })

  it.each([
    ['win_rate', 0.5466, '55%'], ['win_rate', 62, '62%'], ['net_pnl_dollar', 1204.5, '+$1,204.50'], ['net_pnl_dollar', -45.1, '-$45.10'], ['entry_price', 12.5, '$12.50'],
    ['avg_r', 1.5, '+1.50R'], ['r_multiple', -0.5, '-0.50R'], ['pnl_pct', 3.14159, '+3.14%'], ['trade_count', 1200, '1,200'], ['closed', true, 'Yes'], ['muted', false, 'No'],
    ['exit_date', '2026-12-01T15:00:00Z', 'Dec 1'], ['span', '2026-12-01 to 2026-12-05', 'Dec 1 to Dec 5'], ['key', '09:00', '9 AM'], ['key', 'Tue', 'Tuesday'], ['tag', 'early_exit', 'Early exit'],
    ['x', null, null], ['x', '', null],
  ])('%s %s reads "%s"', (key, value, words) => { expect(fieldText(key, value)).toBe(words) })

  it('leaves out what only the program needs', () => {
    for (const key of ['id', 'trade_id', 'account_ids', 'args', 'metadata', 'created_at', 'ok']) expect(isLeftOut(key)).toBe(true)
    for (const key of ['symbol', 'win_rate', 'paid', 'side']) expect(isLeftOut(key)).toBe(false)
  })

  it('dollars are masked in privacy mode; a rate, a count and a percentage are not. Only a result has a colour', () => {
    expect(['net_pnl_dollar', 'entry_price', 'account_size', 'avg_loss_dollar'].map((k) => isMoney(k, 5))).toEqual([true, true, true, true])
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
    expect(rows[1]).toEqual(['S0', 'long', 'Dec 1', '-$1.00'])
    expect(screen.getByText('And 3 more.')).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/t0|pnl_dollar/)
  })

  it('a list kept by name is a table too, and so are two groups with the same figures', () => {
    const { unmount } = show({ buckets: { '09:00': { trade_count: 4, win_rate: 0.5 }, '10:00': { trade_count: 6, win_rate: 0.7 } } })
    expect(table('Buckets').slice(1)).toEqual([['9 AM', '4', '50%'], ['10 AM', '6', '70%']])
    unmount()
    show({ a: { setup: 'VCP', trade_count: 4, avg_r: 1 }, b: { setup: 'Flag', trade_count: 5, avg_r: -1 } }, 'Compare setups')
    expect(table('Compare setups').slice(1)).toEqual([['VCP', '4', '+1.00R'], ['Flag', '5', '-1.00R']])
  })

  it('words are read as text', () => {
    show({ notes: [{ title: 'After a loss', body: 'You **chase** when the first trade of the day was a loss, every time.\n\n- Wait ten minutes' }] })
    expect(document.querySelector('strong').textContent).toBe('chase')
    expect(screen.getByRole('listitem')).toHaveTextContent('Wait ten minutes')
    expect(document.body.textContent).not.toMatch(/\*/)
  })

  it.each([
    [undefined, 'No answer yet.'], [{ error: 'KeyError: x' }, 'This could not be read.'], [null, 'It found nothing.'], [{}, 'It found nothing.'], [{ count: 0, trades: [] }, 'It found nothing.'], [{ trade_id: 'x' }, 'It found nothing.'],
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
