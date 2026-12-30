// The address a downloaded trade log is read from.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { triggerExport } from './exportTrades'

const asked = (...args) => {
  let href = null
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function press() { href = this.href })
  triggerExport(...args)
  return new URL(href)
}
afterEach(() => vi.restoreAllMocks())

describe('the file holds what the log shows', () => {
  it('its filter, whole and once encoded, without the page of the table', () => {
    const u = asked('csv', { account_id: 'a1', setups: 'VCP%2C tight,Flag', symbol: '', date_to: null, limit: 100, offset: 0 })
    expect(u.pathname).toBe('/api/j2/trades/export')
    expect(Object.fromEntries(u.searchParams)).toEqual({ format: 'csv', account_id: 'a1', setups: 'VCP%2C tight,Flag' })
  })
  it.each([['both', null], [undefined, null], ['shares', 'shares'], ['options', 'options']])('an account that trades %s', (mode, kind) => {
    expect(asked('json', {}, mode).searchParams.get('kind')).toBe(kind)
  })
})
