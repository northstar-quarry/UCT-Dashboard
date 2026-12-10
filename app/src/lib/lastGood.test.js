import { describe, it, expect, beforeEach } from 'vitest'
import {
  PREFIX, MAX_ENTRY_CHARS, MAX_AGE_MS, RETRIES, readLastGood, writeLastGood, lastGoodOptions, prefetchLastGood,
  resetLastGoodForTests,
} from './lastGood'

beforeEach(() => { localStorage.clear(); resetLastGoodForTests() })

describe('the last good answer (owner 2026-12-10: tabs load instantly)', () => {
  it('is kept per URL and read back on the next page life', () => {
    writeLastGood('/api/positioning/overview', { gauges: [1] })
    resetLastGoodForTests()                                    // a new page life: only storage remains
    expect(readLastGood('/api/positioning/overview')).toEqual({ gauges: [1] })
    expect(readLastGood('/api/other')).toBeUndefined()
  })

  it('is SWR fallbackData, always re-asked on mount, and only a good answer is kept', () => {
    writeLastGood('/u', { ok: true, n: 1 })
    const o = lastGoodOptions('/u', { revalidateIfStale: false }, d => !!d?.ok)
    expect(o.fallbackData).toEqual({ ok: true, n: 1 })
    expect(o.revalidateOnMount).toBe(true)
    o.onSuccess({ ok: false })
    expect(readLastGood('/u')).toEqual({ ok: true, n: 1 })
    o.onSuccess({ ok: true, n: 2 })
    expect(readLastGood('/u')).toEqual({ ok: true, n: 2 })
    expect(lastGoodOptions('/none').fallbackData).toBeUndefined()
  })

  it('retries a restart (5xx) or a dropped connection quietly, never a refusal or an abort', async () => {
    const o = lastGoodOptions('/u')
    const asked = []
    const rv = x => asked.push(x)
    o.onErrorRetry({ status: 402 }, '/u', {}, rv, { retryCount: 0 })
    o.onErrorRetry({ name: 'AbortError' }, '/u', {}, rv, { retryCount: 0 })
    o.onErrorRetry({ status: 503 }, '/u', {}, rv, { retryCount: RETRIES })
    await new Promise(r => setTimeout(r, 1700))
    expect(asked).toEqual([])
    o.onErrorRetry({ status: 503 }, '/u', {}, rv, { retryCount: 0 })
    await new Promise(r => setTimeout(r, 1700))
    expect(asked).toEqual([{ retryCount: 0 }])
  })

  it('never keeps an oversized answer or an old one', () => {
    writeLastGood('/big', { s: 'x'.repeat(MAX_ENTRY_CHARS) })
    expect(localStorage.getItem(PREFIX + '/big')).toBeNull()
    localStorage.setItem(PREFIX + '/old', JSON.stringify({ at: Date.now() - MAX_AGE_MS - 1, data: 1 }))
    expect(readLastGood('/old')).toBeUndefined()
    expect(localStorage.getItem(PREFIX + '/old')).toBeNull()
  })

  it('stays small: the oldest entries go first, never another feature\'s keys', () => {
    localStorage.setItem('uct.breadth.recent.v1', 'monitor rows')
    for (let i = 0; i < 40; i++) writeLastGood(`/k${i}`, { i }, 1000 + i)
    const mine = Object.keys(localStorage).filter(k => k.startsWith(PREFIX))
    expect(mine.length).toBe(30)
    expect(localStorage.getItem(PREFIX + '/k39')).not.toBeNull()
    expect(localStorage.getItem(PREFIX + '/k0')).toBeNull()
    expect(localStorage.getItem('uct.breadth.recent.v1')).toBe('monitor rows')
  })

  it('prefetch keeps a good answer and swallows a failure', async () => {
    await prefetchLastGood('/p', async () => ({ gauges: [] }), d => Array.isArray(d?.gauges))
    expect(readLastGood('/p')).toEqual({ gauges: [] })
    await prefetchLastGood('/q', async () => { throw new Error('503') })
    expect(readLastGood('/q')).toBeUndefined()
  })
})
