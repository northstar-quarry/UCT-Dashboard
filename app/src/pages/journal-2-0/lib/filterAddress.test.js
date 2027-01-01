// A board's filter and a page's, each in the other's words.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EVERYTHING, askedFilter, carriesFilter, filterSearch, namesTags, withoutFilter } from './filterAddress'
import { viewOf } from '../board/filters'

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2027-01-01T02:00:00Z')) })      // 9 pm in New York, the day before
afterEach(() => vi.useRealTimers())
const NOTHING = { side: undefined, symbol: undefined, setups: undefined, mistakes: undefined, emotions: undefined }

describe('the filter in an address, for a board', () => {
  it('sets what the address names and clears what it does not: the dates are all time when it names none', () => {
    expect(askedFilter('?seg=closed&sc_setup=VCP&sc_v=1', { range: 'last_90d', side: 'Long' })).toEqual({ ...NOTHING, range: 'all', setups: ['VCP'] })
    expect(askedFilter('?sc_side=Short&sc_sym=nvda')).toEqual({ ...NOTHING, range: 'all', side: 'Short', symbol: 'NVDA' })
    expect(askedFilter('?sc_side=Long,Short&sc_setup=VCP').side, 'both sides are every side').toBeUndefined()
  })
  it('two days are the range that says the same, in New York days, or the two days', () => {
    expect(askedFilter('?sc_from=2026-10-03&sc_to=2026-12-31')).toEqual({ ...NOTHING, range: 'last_90d' })
    expect(askedFilter('?sc_from=2026-05-05&sc_to=2026-06-06', { range: 'ytd' }).range).toBe('2026-05-05..2026-06-06')
    expect(askedFilter('?sc_to=2026-06-06').range).toBe('..2026-06-06')
    expect(askedFilter('?sc_from=2026-06-06&sc_to=2026-05-05').range, 'days in the wrong order are none').toBe('all')
  })
  it('a tag among the account\'s feelings is a feeling, and so is one the board is filtered to already; any other is a mistake', () => {
    const asked = askedFilter('?sc_tag=fomo,chased,calm', { emotions: ['calm'] }, ['fomo', 'anxious'])
    expect([asked.mistakes, asked.emotions]).toEqual([['chased'], ['fomo', 'calm']])
    expect(askedFilter('?sc_tag=fomo').mistakes).toEqual(['fomo'])
  })
  it('a name with a comma in it stays one name', () => {
    expect(askedFilter(`?sc_setup=${encodeURIComponent(encodeURIComponent('Flag, tight'))}`).setups).toEqual(['Flag, tight'])
  })
  it('every trade there is can be asked for: no dates, and nothing chosen', () => {
    expect(askedFilter(`?seg=closed&${EVERYTHING}`, { range: 'last_90d', side: 'Long', setups: ['VCP'] })).toEqual({ ...NOTHING, range: 'all' })
  })
  it('the asking is tidied away with the rest of the filter', () => {
    expect(withoutFilter(`?seg=closed&${EVERYTHING}`)).toBe('?seg=closed')
    expect(withoutFilter('?sc_sym=NVDA&sc_exact=1&sc_v=1&seg=closed')).toBe('?seg=closed')
  })
  it('an address without a filter asks for nothing, and neither does one that names only the account', () => {
    for (const search of ['', '?seg=closed', '?sc_acct=a-1&sc_v=1', undefined]) expect(askedFilter(search, { side: 'Long' }), String(search)).toBeNull()
  })
})

describe('an address', () => {
  it('without its filter keeps everything else', () => {
    expect(withoutFilter('?seg=closed&sc_setup=VCP&openTrade=7&sc_acct=a-1&sc_v=1')).toBe('?seg=closed&openTrade=7')
    expect(withoutFilter('?sc_setup=VCP')).toBe('')
    expect(withoutFilter('?scale=2&seg=open')).toBe('?scale=2&seg=open')
  })
  it('says whether it has one, and whether it names tags', () => {
    expect([carriesFilter('?seg=closed&sc_acct=a-1'), carriesFilter('?seg=closed&scale=2'), carriesFilter('')]).toEqual([true, false, false])
    expect([namesTags('?sc_tag=fomo'), namesTags('?sc_setup=VCP')]).toEqual([true, false])
  })
})

describe('a board\'s filter, for the address of a page', () => {
  it('is its dates as two days and its choices, and nothing for a board that shows every trade', () => {
    expect(filterSearch(viewOf({}))).toBe('?sc_from=2026-10-03&sc_to=2026-12-31&sc_v=1')
    expect(filterSearch(viewOf({ range: 'all', setups: ['VCP'], side: 'Long' }))).toBe('?sc_side=Long&sc_setup=VCP&sc_v=1')
    expect(filterSearch(viewOf({ range: 'all' }))).toBe('')
    expect(filterSearch()).toBe('')
  })
  it('leaves out a count of trades, which two days cannot say', () => {
    expect(filterSearch(viewOf({ range: 'last_20_trades' }))).toBe('')
    expect(filterSearch(viewOf({ range: 'last_20_trades', setups: ['VCP'] }))).toBe('?sc_setup=VCP&sc_v=1')
  })
  // "All insights" from a board on F counted FCX and F together.
  it('says that its symbol is a whole one', () => {
    expect(filterSearch(viewOf({ range: 'all', symbol: 'F' }))).toBe('?sc_sym=F&sc_exact=1&sc_v=1')
  })
  it('comes back as it was', () => {
    for (const settings of [{ range: 'last_90d' }, { range: 'ytd', side: 'Short', symbol: 'BRK.B' }, { range: 'all', setups: ['Flag, tight', '50% off'] },
      { range: 'this_week', mistakes: ['chased'], emotions: ['calm', 'not in the account any more'] },
      { range: '2026-03-01..2026-03-31', side: 'Long' }, { range: '2026-03-01..' }, { range: '..2026-03-31' }]) {
      const back = askedFilter(filterSearch(viewOf(settings)), settings, ['calm'])
      expect(JSON.parse(JSON.stringify(back))).toEqual(settings)
    }
  })
})
