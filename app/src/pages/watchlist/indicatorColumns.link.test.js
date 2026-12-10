// The Screener link for one indicator column (`indicatorColumns.js`, 2026-12-09).
import { describe, it, expect } from 'vitest'
import { screenerColumnHref, columnFromSearch, withIndicatorColumn, SCREENER_COLUMN_PARAM } from './indicatorColumns'

const KEY = 'ind:u_0123456789ab.sig'

describe('the Screener column link', () => {
  it('⭐ round-trips a column key through the address', () => {
    const href = screenerColumnHref(KEY)
    expect(href).toBe(`/screener?${SCREENER_COLUMN_PARAM}=${encodeURIComponent(KEY)}`)
    expect(columnFromSearch(href.slice(href.indexOf('?')))).toBe(KEY)
  })
  it('CONTROL: a malformed key makes no link and is never read back', () => {
    expect(screenerColumnHref('ind:nope')).toBeNull()
    expect(screenerColumnHref(null)).toBeNull()
    expect(columnFromSearch('?indicatorColumn=ind%3Anope')).toBeNull()
    expect(columnFromSearch('?other=1')).toBeNull()
    expect(columnFromSearch('')).toBeNull()
  })
  it('adds a column last, keeps one already there, and drops the oldest past the cap', () => {
    expect(withIndicatorColumn(['ind:h:a'], KEY)).toEqual(['ind:h:a', KEY])
    const same = [KEY, 'ind:h:a']
    expect(withIndicatorColumn(same, KEY)).toBe(same)
    expect(withIndicatorColumn(['ind:h:a', 'ind:h:b'], KEY, 2)).toEqual(['ind:h:b', KEY])
    expect(withIndicatorColumn(['ind:h:a'], 'bad')).toEqual(['ind:h:a'])
  })
})
