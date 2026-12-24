import { describe, expect, it } from 'vitest'
import { chosenFilters } from './filters'

describe('what a board is filtered to, said on its bar', () => {
  it('is one entry for each choice, each with the change that drops only it', () => {
    const got = chosenFilters({ side: 'Long', symbol: ' nvda ', setups: ['Flag', 'VCP'], range: 'ytd' })
    expect(got.map(c => c.label)).toEqual(['Long', 'NVDA', 'Setup: Flag', 'Setup: VCP'])
    expect(got.map(c => c.off)).toEqual([['side', undefined], ['symbol', undefined], ['setups', ['VCP']], ['setups', ['Flag']]])
  })
  it('is nothing for no choice, or for something that is not one', () => {
    for (const none of [null, {}, { side: 'all' }, { side: 7, symbol: '', setups: 'Flag' }]) expect(chosenFilters(none)).toEqual([])
  })
})
