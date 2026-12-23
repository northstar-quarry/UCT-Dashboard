import { describe, expect, test } from 'vitest'
import { hubAlertReader, readHubAlert, stripHubAlert } from './hubAlert'

// The spelling uct-ios UCTAppLinks.priceAlert writes (its Linux tests pin the other side).
describe('the alert= instruction of a hub link', () => {
  test('a side, with or without a price', () => {
    expect(readHubAlert('?hub=NVDA&alert=above:150')).toEqual({ side: 'above', price: '150' })
    expect(readHubAlert('?hub=NVDA&alert=below:0.5')).toEqual({ side: 'below', price: '0.5' })
    expect(readHubAlert('?hub=NVDA&alert=auto:12.3457')).toEqual({ side: 'auto', price: '12.3457' })
    expect(readHubAlert('?hub=NVDA&alert=auto')).toEqual({ side: 'auto', price: '' })
  })
  test('a price that is not one is dropped, the form still opens', () => {
    expect(readHubAlert('?alert=above:0')).toEqual({ side: 'above', price: '' })
    expect(readHubAlert('?alert=above:2000000')).toEqual({ side: 'above', price: '' })
  })
  test('anything else is no instruction', () => {
    for (const s of ['', '?hub=NVDA', '?alert=sideways', '?alert=above:-1', '?alert=above:1e5', '?alert=above:1.23456', '?alert=above%3A<script>']) {
      expect(readHubAlert(s), s).toBeNull()
    }
  })
  test('stripped like the hub param', () => {
    expect(stripHubAlert('?alert=above:150')).toBe('')
    expect(stripHubAlert('?a=1&alert=auto')).toBe('?a=1')
  })
})

describe('the hub sheet reader', () => {
  test('once, for its ticker only', () => {
    const take = hubAlertReader({ sym: 'NVDA', side: 'below', price: '150' })
    expect(take('AMD', 10)).toBeNull()
    expect(take('NVDA')).toEqual({ side: 'below', price: '150' })
    expect(take('NVDA')).toBeNull()
    expect(hubAlertReader(null)('NVDA', 1)).toBeNull()
  })
  test('auto with a level waits for the price, then picks the side', () => {
    const take = hubAlertReader({ sym: 'NVDA', side: 'auto', price: '150' })
    expect(take('NVDA')).toBeNull()
    expect(take('NVDA', 180)).toEqual({ side: 'below', price: '150' })
    expect(hubAlertReader({ sym: 'X', side: 'auto', price: '150' })('X', 150)).toEqual({ side: 'above', price: '150' })
    expect(hubAlertReader({ sym: 'X', side: 'auto', price: '' })('X')).toEqual({ side: 'above', price: '' })
  })
})
