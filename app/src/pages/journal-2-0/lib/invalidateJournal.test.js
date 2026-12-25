import { describe, it, expect, vi } from 'vitest'
import { DATA_VERSION_URL, JOURNAL_DATA_PREFIXES, invalidateJournal, isJournalDataKey } from './invalidateJournal'

describe('isJournalDataKey', () => {
  it('matches every trading-data view, with a query string or a sub-path', () => {
    for (const p of JOURNAL_DATA_PREFIXES) {
      expect(isJournalDataKey(p)).toBe(true)
      expect(isJournalDataKey(`${p}?account_id=a1`)).toBe(true)
      expect(isJournalDataKey(`${p}/sub/path`)).toBe(true)
    }
    expect(isJournalDataKey(['/api/j2/trades', { page: 2 }])).toBe(true)
  })

  it('never matches the Notebook, the counter itself, or a look-alike prefix', () => {
    for (const k of [
      '/api/j2/notes', '/api/j2/notes/n1', '/api/j2/note-folders', '/api/j2/settings',
      '/api/j2/widget-definitions/run', DATA_VERSION_URL,
      '/api/j2/trades-archive', '/api/j2/brokerage', '/api/prices', '',
    ]) expect(isJournalDataKey(k), k).toBe(false)
    for (const k of [null, undefined, 42, {}, [], [{ a: 1 }], () => '/api/j2/trades']) {
      expect(isJournalDataKey(k)).toBe(false)
    }
  })
})

describe('invalidateJournal', () => {
  it('asks SWR to revalidate exactly the journal data keys', () => {
    const mutate = vi.fn()
    invalidateJournal(mutate)
    expect(mutate).toHaveBeenCalledTimes(1)
    // the filter ALONE: a second argument, even `undefined`, is written over what the views hold (LogTradeButton.saved.test.jsx)
    expect(mutate.mock.calls[0]).toEqual([isJournalDataKey])
  })
})
