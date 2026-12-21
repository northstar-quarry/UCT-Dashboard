// App defect N7 (2026-12-20): the iPad chart docked an EMPTY "Flagged" list beside the chart for an account whose
// real list ("Large Caps", 8 names) was one tap away. A new Watchlist widget now opens on the member's own list with
// tickers whenever Flagged is empty (the rule Today's card follows, #5547).
import { describe, it, expect } from 'vitest'
import { openingListPick } from './watchlistLibrary'

const lists = [
  { id: 4, name: 'Empty one', item_count: 0 },
  { id: 7, name: 'Large Caps', item_count: 8 },
  { id: 9, name: 'Later', item_count: 3 },
]

describe('openingListPick: what a new Watchlist widget opens on', () => {
  it('an empty Flagged gives way to the first own list that holds tickers', () => {
    expect(openingListPick({ last: null, flagged: [], myLists: lists })).toEqual({ key: 'user:7', name: 'Large Caps', tab: 'mine' })
  })
  it('a remembered Flagged that is empty gives way too', () => {
    expect(openingListPick({ last: { key: 'flagged', name: 'Flagged' }, flagged: [], myLists: lists }).key).toBe('user:7')
  })
  it('Flagged with tickers stays the answer', () => {
    expect(openingListPick({ last: null, flagged: ['NVDA'], myLists: lists, flaggedLabel: 'Flagged (Alex)' }))
      .toEqual({ key: 'flagged', name: 'Flagged (Alex)', tab: 'mine' })
  })
  it('the member\'s last list (not Flagged) always wins', () => {
    const last = { key: 'community:3', name: 'Sunday', tab: 'prebuilt' }
    expect(openingListPick({ last, flagged: [], myLists: lists })).toBe(last)
  })
  it('waits (null) while the lists are loading, rather than open an empty Flagged', () => {
    expect(openingListPick({ last: null, flagged: [], myLists: undefined })).toBe(null)
  })
  it('no own list with tickers: Flagged, as before', () => {
    expect(openingListPick({ last: null, flagged: [], myLists: [{ id: 4, name: 'E', item_count: 0 }] }).key).toBe('flagged')
    expect(openingListPick({ last: null, flagged: [], myLists: [] }).key).toBe('flagged')
  })
  it('prebuilt and the flagged shadow list are never "the member\'s own"', () => {
    const odd = [{ id: 1, name: 'P', item_count: 9, is_prebuilt: true }, { id: 2, name: 'F', item_count: 5, is_flagged_list: true }]
    expect(openingListPick({ last: null, flagged: [], myLists: odd }).key).toBe('flagged')
  })
})
