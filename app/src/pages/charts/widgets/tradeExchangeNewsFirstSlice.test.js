// The first slice of a News view kept in memory (2026-12-02, zero-network item 6): tradeExchangeNewsFirstSlice.js
import { describe, it, expect, beforeEach } from 'vitest'
import {
  sliceKey, viewOf, putFirstSlice, getFirstSlice, __resetFirstSliceForTests, FIRST_SLICE_KEEP, FIRST_SLICE_MAX_AGE_MS,
} from './tradeExchangeNewsFirstSlice'
import { dayRequest } from './tradeExchangeNewsModel'
import * as firstSlice from './tradeExchangeNewsFirstSlice'

let clock = 1_000_000
beforeEach(() => { clock = 1_000_000; __resetFirstSliceForTests({ now: () => clock }) })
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

describe('FS2 memory only', () => {
  it('the module offers no read-ahead and imports no network (review of #3726, F1)', async () => {
    expect(Object.keys(firstSlice).filter((k) => /prefetch|ahead|fetch/i.test(k))).toEqual([])
    const fs = await import('node:fs')
    const path = await import('node:path')
    const src = fs.readFileSync(path.resolve(__dirname, 'tradeExchangeNewsFirstSlice.js'), 'utf8').replace(/\/\/.*$/gm, '')
    expect(/fetch|StreamManager/.test(src)).toBe(false)
  })
})
