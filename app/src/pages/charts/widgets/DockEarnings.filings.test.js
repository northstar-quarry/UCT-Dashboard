import { describe, expect, it } from 'vitest'
import { filingsNote } from './DockEarnings.jsx'

// 2026-12-15: an opened quarter listed the latest 10-K, 10-Q and proxy, "not yet mapped to this quarter".
describe('filingsNote', () => {
  it('says which reports are this quarter\'s and which are the latest', () => {
    expect(filingsNote([{ form: '10-Q', label: 'Quarterly report', matched: true },
      { form: 'DEF 14A', label: 'Proxy statement', matched: false }]))
      .toBe('10-Q filed for this quarter; the proxy statement is the company\'s latest.')
  })
  it('says so when every one is this quarter\'s', () => {
    expect(filingsNote([{ form: '10-K', label: 'Annual report', matched: true }])).toBe('Filed for this quarter.')
  })
  it('never calls the latest this quarter\'s', () => {
    expect(filingsNote([{ form: '10-Q', label: 'Quarterly report' }])).toMatch(/latest of each type/)
  })
})
