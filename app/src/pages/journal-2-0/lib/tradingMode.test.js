import { describe, expect, it } from 'vitest'
import { accountForNew, keepShown, leftOutWords, tradingMode } from './tradingMode'

const row = (accountId) => ({ accountId })
const shown = (t, of) => [t.showsShare(row(of)), t.showsOption(row(of))]

describe('what an account trades', () => {
  it.each([[null, 'both', [true, true]], [{}, 'both', [true, true]], [{ tradingMode: 'shares' }, 'shares', [true, false]], [{ tradingMode: 'options' }, 'options', [false, true]]])(
    'one account, settings %j: %s', (settings, mode, want) => {
      const t = tradingMode(settings)
      expect(t.mode).toBe(mode)
      expect(shown(t, 'any')).toEqual(want)
    })
  // The settings at hand with All accounts chosen are the first account's: "Options only" there hid the shares of all the others.
  it('All accounts: every row goes by the account it is in, whatever the settings at hand say', () => {
    const t = tradingMode({ tradingMode: 'options' }, [{ id: 'a', tradingMode: 'options' }, { id: 'b', tradingMode: 'both' }, { id: 'c', tradingMode: 'shares' }])
    expect(t.mode).toBe('both')
    expect([shown(t, 'a'), shown(t, 'b'), shown(t, 'c'), shown(t, 'gone')]).toEqual([[false, true], [true, true], [true, false], [true, true]])
  })
  it('All accounts that all trade one kind: that kind', () => {
    const t = tradingMode(null, [{ id: 'a', tradingMode: 'options' }, { id: 'b', tradingMode: 'options' }])
    expect([t.mode, shown(t, 'a')]).toEqual(['options', [false, true]])
  })
  it('a list with nothing to leave out is the very same list', () => {
    const rows = [row('a'), row('b')]
    expect(keepShown(rows, () => true)).toBe(rows)
    expect(keepShown(rows, (r) => r.accountId === 'b')).toEqual([row('b')])
  })
})

it('a new trade goes to the first account that shows its kind; where none does, to the first', () => {
  const [shares, options, both] = [{ id: 'a', tradingMode: 'shares' }, { id: 'b', tradingMode: 'options' }, { id: 'c' }]
  expect([accountForNew('share', [options, both, shares]), accountForNew('option', [shares, both, options])]).toEqual([both, both])
  expect([accountForNew('option', [shares, options]), accountForNew('share', [shares, options])]).toEqual([options, shares])
  expect(accountForNew('option', [shares])).toBe(shares)
  expect([accountForNew('share', []), accountForNew('share', undefined)]).toEqual([null, null])
})

it('an empty list says what is hidden and where that is chosen, or nothing', () => {
  const where = ' Change it in the menu at the top, under Account settings.'
  expect(leftOutWords({}, 'trade', 'both')).toBeNull()
  expect(leftOutWords({ shares: 7 }, 'position', 'options')).toBe(`7 share positions are hidden: only options are shown.${where}`)
  expect(leftOutWords({ shares: 1 }, 'position', 'options')).toBe(`1 share position is hidden: only options are shown.${where}`)
  // a hidden trade is in every result, as it is in the account's balance: the log says so
  expect(leftOutWords({ options: 3 }, 'trade', 'shares')).toBe(`3 option trades are hidden, but still count in your results: only shares are shown.${where}`)
  expect(leftOutWords({ shares: 1 }, 'trade', 'options')).toBe(`1 share trade is hidden, but still counts in your results: only options are shown.${where}`)
  // All accounts, and they are set differently: "only shares are shown" would be untrue of a list that shows both
  expect(leftOutWords({ shares: 2, options: 3 }, 'trade', 'both')).toBe(`5 trades are hidden, but still count in your results: some of your accounts show one kind only.${where}`)
  expect(leftOutWords({ options: 1 }, 'trade', 'both')).toBe(`1 option trade is hidden, but still counts in your results: some of your accounts show one kind only.${where}`)
})
