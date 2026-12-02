// The first slice of a News view kept in memory (2026-12-02, zero-network item 6): tradeExchangeNewsFirstSlice.js
import { describe, it, expect, beforeEach, vi } from 'vitest'
import {
  sliceKey, viewOf, putFirstSlice, getFirstSlice, prefetchFirstSlices, cancelFirstSlicePrefetch, __resetFirstSliceForTests,
  FIRST_SLICE_KEEP, FIRST_SLICE_MAX_AGE_MS, PREFETCH_ACTIVE_MAX, PREFETCH_PER_MINUTE,
} from './tradeExchangeNewsFirstSlice'
import { dayRequest, DAY_LIMIT } from './tradeExchangeNewsModel'

let clock = 1_000_000
beforeEach(() => { clock = 1_000_000; __resetFirstSliceForTests({ now: () => clock }) })
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve() }
const req = (sym, over = {}) => dayRequest({ linkedSym: sym, ...over })
const answer = (sym) => ({ items: [{ seq: 1, content: `about ${sym}` }], total: 1, top: 1, has_older: false })

describe('FS1 one key per view, and the symbol is in it', () => {
  it('two symbols, two keys; a filter, a date, a time jump and the epoch each change the key', () => {
    const base = sliceKey(req('NVDA'), { allHistory: true, epoch: 'e' })
    expect(sliceKey(req('NVDA'), { allHistory: true, epoch: 'e' })).toBe(base)
    const others = [
      sliceKey(req('AMD'), { allHistory: true, epoch: 'e' }),
      sliceKey(req('NVDA', { query: 'guidance' }), { allHistory: true, epoch: 'e' }),
      sliceKey(req('NVDA', { categories: ['Earnings'] }), { allHistory: true, epoch: 'e' }),
      sliceKey(req('NVDA'), { dateKey: '2026-10-24', epoch: 'e' }),
      sliceKey(req('NVDA'), { dateKey: '2026-10-24', at: '10:30', epoch: 'e' }),
      sliceKey(req('NVDA'), { allHistory: true, epoch: 'f' }),
    ]
    expect(new Set([base, ...others]).size).toBe(others.length + 1)
  })
  it('a slice is answered only under the key it was kept under', () => {
    const nvda = sliceKey(req('NVDA'), { allHistory: true, epoch: 'e' })
    const amd = sliceKey(req('AMD'), { allHistory: true, epoch: 'e' })
    putFirstSlice(nvda, viewOf(answer('NVDA')))
    expect(getFirstSlice(nvda).rows[0].content).toBe('about NVDA')
    expect(getFirstSlice(amd), 'another symbol was handed this one').toBeNull()
    expect(getFirstSlice(sliceKey(req('NVDA'), { allHistory: true, epoch: 'f' })), 'a new epoch matched').toBeNull()
    expect(getFirstSlice(null)).toBeNull()
  })
  it('too old is not answered; the least recently used view is the one dropped', () => {
    const k = (i) => sliceKey(req(`S${i}`), { allHistory: true, epoch: 'e' })
    putFirstSlice(k(0), viewOf(answer('S0')))
    clock += FIRST_SLICE_MAX_AGE_MS
    expect(getFirstSlice(k(0))).not.toBeNull()                          // CONTROL: exactly the age is still answered
    clock += 1
    expect(getFirstSlice(k(0))).toBeNull()
    for (let i = 1; i <= FIRST_SLICE_KEEP; i++) putFirstSlice(k(i), viewOf(answer(`S${i}`)))
    expect(getFirstSlice(k(1))).not.toBeNull()                          // read: now the most recent
    putFirstSlice(k(99), viewOf(answer('S99')))
    expect(getFirstSlice(k(2)), 'the least recently used view survived').toBeNull()
    expect(getFirstSlice(k(1))).not.toBeNull()
  })
})

describe('FS2 the read-ahead', () => {
  const gated = () => {
    const calls = []
    const fetchDay = vi.fn((body) => new Promise((resolve) => calls.push({ body, resolve })))
    return { calls, fetchDay }
  }
  const opts = (fetchDay, over = {}) => ({ requestOf: (s) => req(s), epoch: 'e', fetchDay, ...over })
  it('asks the All-history first slice of each symbol with the widget filters, at most two at a time, and keeps each under its own key', async () => {
    const { calls, fetchDay } = gated()
    expect(PREFETCH_ACTIVE_MAX).toBe(2)
    const keys = prefetchFirstSlices(['amd', 'TSLA', 'META'], opts(fetchDay))
    expect(keys.length).toBe(3)
    expect(calls.map((c) => c.body)).toEqual([
      { ...req('AMD'), history: true, limit: DAY_LIMIT }, { ...req('TSLA'), history: true, limit: DAY_LIMIT }])
    calls[0].resolve(answer('AMD')); await flush()
    expect(calls.length).toBe(3)                                        // the third leaves when a place frees
    expect(getFirstSlice(sliceKey(req('AMD'), { allHistory: true, epoch: 'e' })).rows[0].content).toBe('about AMD')
    expect(getFirstSlice(sliceKey(req('TSLA'), { allHistory: true, epoch: 'e' }))).toBeNull()
  })
  it('a move replaces the queue: what was not sent is dropped; what was sent finishes under its own key', async () => {
    const { calls, fetchDay } = gated()
    prefetchFirstSlices(['AMD', 'TSLA', 'META'], opts(fetchDay))
    prefetchFirstSlices(['COIN'], opts(fetchDay))                        // the chart moved
    calls[0].resolve(answer('AMD')); calls[1].resolve(answer('TSLA')); await flush()
    expect(calls.map((c) => c.body.symbol)).toEqual(['AMD', 'TSLA', 'COIN'])   // META never left
    expect(getFirstSlice(sliceKey(req('AMD'), { allHistory: true, epoch: 'e' }))).not.toBeNull()
    prefetchFirstSlices(['COIN', 'HOOD', 'SQ'], opts(fetchDay))          // COIN is in flight: not asked twice
    cancelFirstSlicePrefetch()
    calls[2].resolve(answer('COIN')); await flush()
    expect(calls.map((c) => c.body.symbol)).toEqual(['AMD', 'TSLA', 'COIN', 'HOOD'])   // SQ was cancelled before it left
  })
  it('held or in flight is not asked again; a failed read keeps nothing and frees its place', async () => {
    const { calls, fetchDay } = gated()
    prefetchFirstSlices(['AMD'], opts(fetchDay))
    expect(prefetchFirstSlices(['AMD'], opts(fetchDay))).toEqual([])    // in flight
    calls[0].resolve(answer('AMD')); await flush()
    expect(prefetchFirstSlices(['AMD'], opts(fetchDay))).toEqual([])    // held
    expect(calls.length).toBe(1)
    const failing = vi.fn(() => Promise.reject(new Error('down')))
    prefetchFirstSlices(['TSLA'], opts(failing)); await flush()
    expect(getFirstSlice(sliceKey(req('TSLA'), { allHistory: true, epoch: 'e' }))).toBeNull()
    prefetchFirstSlices(['TSLA'], opts(fetchDay))
    expect(calls.map((c) => c.body.symbol)).toEqual(['AMD', 'TSLA'])
  })
  it('the per-minute cap: no more asks in a rolling minute, then again', async () => {
    const fetchDay = vi.fn(async (body) => answer(body.symbol))
    let n = 0
    for (let round = 0; n < PREFETCH_PER_MINUTE + 6; round++) {
      prefetchFirstSlices([`A${n}`, `A${n + 1}`], opts(fetchDay)); n += 2
      await flush()
    }
    expect(fetchDay).toHaveBeenCalledTimes(PREFETCH_PER_MINUTE)
    clock += 60_001
    prefetchFirstSlices(['ZZ'], opts(fetchDay)); await flush()
    expect(fetchDay).toHaveBeenCalledTimes(PREFETCH_PER_MINUTE + 1)
  })
  it('a request that does not name the symbol asked is never sent (CONTROL: the rails above send)', () => {
    const { calls, fetchDay } = gated()
    expect(prefetchFirstSlices(['AMD'], opts(fetchDay, { requestOf: () => req('NVDA') }))).toEqual([])
    expect(prefetchFirstSlices(['AMD'], opts(fetchDay, { requestOf: () => req(null) }))).toEqual([])
    expect(prefetchFirstSlices(['AMD'], opts(fetchDay, { requestOf: () => { throw new Error('x') } }))).toEqual([])
    expect(prefetchFirstSlices(['AMD'], { epoch: 'e', fetchDay })).toEqual([])
    expect(calls.length).toBe(0)
  })
})
