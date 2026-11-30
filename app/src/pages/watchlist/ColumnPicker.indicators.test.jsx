// G11 - the Watchlist column picker offers the member's indicators and UCT's under "Indicators", and a click adds
// the column through the Watchlist's own handler (the picker writes no layout itself). LOCAL, jsdom.
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { afterEach, test, expect, vi } from 'vitest'
import ColumnPicker from './ColumnPicker'

afterEach(() => { cleanup() })

const EXTRA = [
  { key: 'ind:u_0123456789ab.value', label: 'My Thrust', group: 'indicators', desc: 'Your saved indicator.' },
  { key: 'ind:h:rsi', label: 'RSI', group: 'indicators', desc: 'A UCT indicator.' },
]

test('the indicators fold under their own group and a click toggles the column by its key', () => {
  const onToggle = vi.fn()
  render(<ColumnPicker visibleKeys={['flag', 'sym', 'ind:h:rsi']} extraColumns={EXTRA} onToggle={onToggle} onClose={() => {}} />)
  expect(screen.getByRole('button', { name: /^Indicators/ })).toBeTruthy()
  const mine = screen.getByRole('menuitemcheckbox', { name: 'My Thrust' })
  expect(mine.getAttribute('aria-checked')).toBe('false')
  expect(screen.getByRole('menuitemcheckbox', { name: 'RSI' }).getAttribute('aria-checked')).toBe('true')
  fireEvent.click(mine)
  expect(onToggle).toHaveBeenCalledWith('ind:u_0123456789ab.value')
})

test('without extra columns there is no Indicators group', () => {
  render(<ColumnPicker visibleKeys={['flag', 'sym']} onToggle={() => {}} onClose={() => {}} />)
  expect(screen.queryByRole('button', { name: /^Indicators/ })).toBe(null)
})
