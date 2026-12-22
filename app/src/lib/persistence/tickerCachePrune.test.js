// 2026-12-22 — the per-ticker caches stay BOUNDED: the boot prune drops expired entries and caps each prefix.
import { describe, it, expect } from 'vitest'
import { pruneTickerCaches, pickPrunable } from './tickerCachePrune'
import { TICKER_META_TTL_MS, TICKER_IPO_TTL_MS } from './tickerCaches'
import { quotaStorage } from './__tests__/quotaStorage'

const NOW = Date.UTC(2026, 11, 22, 15, 0, 0)
const DAY = 24 * 60 * 60 * 1000
const put = (ls, k, t) => ls.setItem(k, JSON.stringify({ t, d: { name: k } }))

// a scheduler that runs slices synchronously and counts them
function slices() {
  const s = { n: 0, maxKeys: 0 }
  s.run = (fn) => { s.n += 1; fn() }
  return s
}

describe('pruneTickerCaches', () => {
  it('drops expired entries per prefix TTL (tmeta 7 d, tipo 30 d) and keeps everything else', async () => {
    const ls = quotaStorage(1e7)
    put(ls, 'tmeta:OLD', NOW - TICKER_META_TTL_MS - 1)
    put(ls, 'tmeta:NEW', NOW - DAY)
    put(ls, 'tipo:OLD', NOW - TICKER_IPO_TTL_MS - 1)
    put(ls, 'tipo:MID', NOW - 20 * DAY)          // older than tmeta's TTL, inside tipo's
    ls.setItem('tmeta:BAD', 'not json')          // unreadable: out
    ls.setItem('uct.typedHistory', '["NVDA"]')
    ls.setItem('uct.memberVault:7:tmeta:X', 'vault')
    const s = slices()
    const r = await pruneTickerCaches({ ls, now: () => NOW, schedule: s.run })
    expect(r.removed).toBe(3)
    expect(ls.getItem('tmeta:OLD')).toBeNull()
    expect(ls.getItem('tipo:OLD')).toBeNull()
    expect(ls.getItem('tmeta:BAD')).toBeNull()
    expect(ls.getItem('tmeta:NEW')).not.toBeNull()
    expect(ls.getItem('tipo:MID')).not.toBeNull()
    expect(ls.getItem('uct.typedHistory')).toBe('["NVDA"]')
    expect(ls.getItem('uct.memberVault:7:tmeta:X')).toBe('vault')
  })

  it('caps each prefix at `cap`, keeping the NEWEST by `t`', async () => {
    const ls = quotaStorage(1e7)
    for (let i = 0; i < 50; i += 1) { put(ls, `tmeta:S${i}`, NOW - 1000 + i); put(ls, `tipo:S${i}`, NOW - 1000 + i) }
    const r = await pruneTickerCaches({ ls, now: () => NOW, schedule: slices().run, cap: 20 })
    expect(r.removed).toBe(60)
    const left = (p) => [...ls.snapshot().keys()].filter((k) => k.startsWith(p)).map((k) => Number(k.slice(p.length + 1))).sort((a, b) => a - b)
    expect(left('tmeta:')).toEqual(Array.from({ length: 20 }, (_, i) => 30 + i))
    expect(left('tipo:')).toEqual(Array.from({ length: 20 }, (_, i) => 30 + i))
  })

  it('works in slices of `chunk` keys (never one long task over a 22k-key store)', async () => {
    const ls = quotaStorage(1e8)
    for (let i = 0; i < 3000; i += 1) put(ls, `tmeta:S${i}`, NOW - DAY)
    const s = slices()
    const r = await pruneTickerCaches({ ls, now: () => NOW, schedule: s.run, chunk: 500, cap: 1500 })
    expect(r.scanned).toBe(3000)
    expect(r.removed).toBe(1500)
    expect(s.n).toBe(6 + 3)                       // 3000/500 scan slices + 1500/500 delete slices
    expect(ls.length).toBe(1500)
  })

  it('re-checks an entry before deleting it: one rewritten since the scan is kept', async () => {
    const ls = quotaStorage(1e7)
    put(ls, 'tmeta:OLD', NOW - TICKER_META_TTL_MS - 1)
    put(ls, 'tmeta:GONE', NOW - TICKER_META_TTL_MS - 1)
    let n = 0
    const schedule = (fn) => { n += 1; if (n === 2) put(ls, 'tmeta:OLD', NOW) ; fn() }   // a fresh write lands between scan and delete
    const r = await pruneTickerCaches({ ls, now: () => NOW, schedule })
    expect(ls.getItem('tmeta:OLD')).not.toBeNull()
    expect(ls.getItem('tmeta:GONE')).toBeNull()
    expect(r.removed).toBe(1)
  })

  it('does nothing to a store with nothing to prune', async () => {
    const ls = quotaStorage(1e7)
    put(ls, 'tmeta:A', NOW)
    ls.setItem('uct_flagged', '[]')
    const r = await pruneTickerCaches({ ls, now: () => NOW, schedule: slices().run })
    expect(r).toEqual({ scanned: 2, removed: 0 })
  })

  it('pickPrunable is pure: never names an entry inside its TTL and under the cap', () => {
    const e = [{ i: 0, full: 'tmeta:A', t: NOW }, { i: 1, full: 'tipo:A', t: NOW - 29 * DAY }]
    expect(pickPrunable(e, { now: NOW, cap: 5 })).toEqual([])
  })
})
