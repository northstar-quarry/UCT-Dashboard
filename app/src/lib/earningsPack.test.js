import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { __resetEarningsPack, checkEarningsChanged, earningsChangedAt, earningsFiled, earningsFlash, loadEarningsPack, newerEarnings, onEarningsChanged, packedEarnings } from './earningsPack'
import fx from './__fixtures__/earningsPackShard.json'

const MANIFEST = { version: 'e1', format: 1, shards: [{ idx: 0 }, { idx: 1 }] }
let replies

beforeEach(() => {
  __resetEarningsPack()
  replies = {
    '/api/earningspack/manifest': MANIFEST,
    '/api/earningspack/e1/0': fx.shard,
    '/api/earningspack/e1/1': { f: 1, strings: [], t: { BBB: '{"ticker":"BBB"}' } },
  }
  vi.stubGlobal('requestIdleCallback', fn => fn())
  vi.stubGlobal('fetch', vi.fn(async url => url in replies
    ? { ok: true, status: 200, json: async () => structuredClone(replies[url]) }
    : { ok: false, status: 404 }))
})
afterEach(() => { vi.unstubAllGlobals() })

describe('the held earnings record', () => {
  it('unpacks to exactly what the server packed', async () => {
    expect(packedEarnings('AAA')).toBeUndefined()
    expect(await loadEarningsPack()).toBe(true)
    expect(packedEarnings('AAA')).toEqual(fx.decoded)
  })

  it('is the same object every time it is read, so a render sees no change', async () => {
    await loadEarningsPack()
    expect(packedEarnings('aaa')).toBe(packedEarnings('AAA'))
  })

  it('a shard that fails leaves the live pack in place, and the next check finishes the job', async () => {
    await loadEarningsPack()
    replies['/api/earningspack/manifest'] = { ...MANIFEST, version: 'e2' }
    replies['/api/earningspack/e2/1'] = { f: 1, strings: [], t: { BBB: '{"ticker":"BBB","v":2}' } }
    expect(await loadEarningsPack()).toBe(false)
    expect(packedEarnings('BBB')).toEqual({ ticker: 'BBB' })      // not the new one's half
    replies['/api/earningspack/e2/0'] = fx.shard
    expect(await loadEarningsPack()).toBe(true)
    expect(packedEarnings('BBB').v).toBe(2)                        // the memo did not outlive its pack
  })

  it('reads nothing more when the pack has not changed', async () => {
    await loadEarningsPack()
    const n = fetch.mock.calls.length
    await loadEarningsPack()
    expect(fetch.mock.calls.length).toBe(n + 1)
  })

  it.each([
    ['no pack yet', { available: false }],
    ['a format this page does not know', { ...MANIFEST, format: 99 }],
  ])('%s: holds nothing and asks for no shard', async (_, m) => {
    replies['/api/earningspack/manifest'] = m
    expect(await loadEarningsPack()).toBe(false)
    expect(fetch.mock.calls.length).toBe(1)
  })

  it('sends the session: the pack is for members', async () => {
    await loadEarningsPack()
    for (const [, o] of fetch.mock.calls) expect(o.credentials).toBe('same-origin')
  })

  it('a corrupt record is dropped, never thrown', async () => {
    replies['/api/earningspack/e1/1'].t.BBB = '{nope'
    await loadEarningsPack()
    expect(packedEarnings('BBB')).toBeUndefined()
    expect(packedEarnings('AAA')).toBeTruthy()
  })
})

describe('which answer wins', () => {
  const at = n => ({ meta: { retrieved_at: n } })
  it('is the newer one, whichever side holds it', () => {
    const [old, recent] = [at(1), at(2)]
    expect(newerEarnings(old, recent)).toBe(recent)
    expect(newerEarnings(recent, old)).toBe(recent)
    expect(newerEarnings(undefined, old)).toBe(old)
    expect(newerEarnings(old, undefined)).toBe(old)
  })
})

describe('a result that landed while the page was open', () => {
  it('is heard once, and the next check asks only for what is newer', async () => {
    const heard = vi.fn()
    const stop = onEarningsChanged(heard)
    replies['/api/earningspack/changed?since=0'] = { changed: { AAA: 50, BBB: 70 } }
    replies['/api/earningspack/changed?since=70'] = { changed: {} }
    await checkEarningsChanged()
    expect(earningsChangedAt('aaa')).toBe(50)
    expect(earningsChangedAt('CCC')).toBe(0)
    expect(heard).toHaveBeenCalledTimes(1)
    await checkEarningsChanged()
    expect(fetch).toHaveBeenLastCalledWith('/api/earningspack/changed?since=70', expect.anything())
    expect(heard).toHaveBeenCalledTimes(1)
    stop()
  })

  it('a failed check is asked again and changes nothing', async () => {
    await expect(checkEarningsChanged()).resolves.toBeUndefined()
    expect(earningsChangedAt('AAA')).toBe(0)
  })
})

describe('a copy with more history', () => {
  const qs = (n) => Array.from({ length: n }, (_, i) => ({ fiscal_year: 2026 - Math.floor(i / 4), fiscal_quarter: 4 - i % 4, n }))
  const rec = (n, at) => ({ quarters: qs(n), meta: { retrieved_at: at } })

  it('lends its older quarters to the newer one, and nothing else', () => {
    const got = newerEarnings(rec(40, 1), rec(12, 2))
    expect(got.quarters).toHaveLength(40)
    expect(got.quarters.slice(0, 12).every(q => q.n === 12)).toBe(true)
    expect(got.meta.retrieved_at).toBe(2)
  })

  it('changes nothing when the newer one already has it all', () => {
    const b = rec(40, 2)
    expect(newerEarnings(rec(12, 1), b)).toBe(b)
  })
})

describe('a result only the newswire has', () => {
  it('is told once, keeps one object while it stands, and goes when the server drops it', async () => {
    const heard = vi.fn()
    const stop = onEarningsChanged(heard)
    const reply = flash => { globalThis.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ changed: {}, flash }) })) }
    reply({ AAA: { label: 'FY2027 Q3' } })
    await checkEarningsChanged()
    const held = earningsFlash('aaa')
    expect(held.label).toBe('FY2027 Q3')
    reply({ AAA: { label: 'FY2027 Q3' } })
    await checkEarningsChanged()
    expect(heard).toHaveBeenCalledTimes(1)
    expect(earningsFlash('AAA')).toBe(held)
    reply({})
    await checkEarningsChanged()
    expect(earningsFlash('AAA')).toBeUndefined()
    expect(heard).toHaveBeenCalledTimes(2)
    stop()
  })
})

describe('a release the SEC has', () => {
  it('is told once, keeps one object while it stands, and goes when the server drops it', async () => {
    const heard = vi.fn()
    const stop = onEarningsChanged(heard)
    const reply = filed => { globalThis.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ changed: {}, flash: {}, filed }) })) }
    reply({ AXR: { at: 100, url: 'u' } })
    await checkEarningsChanged()
    const held = earningsFiled('axr')
    expect(held).toEqual({ at: 100, url: 'u' })
    reply({ AXR: { at: 100, url: 'u' } })
    await checkEarningsChanged()
    expect(heard).toHaveBeenCalledTimes(1)
    expect(earningsFiled('AXR')).toBe(held)
    reply({})
    await checkEarningsChanged()
    expect(earningsFiled('AXR')).toBeUndefined()
    expect(heard).toHaveBeenCalledTimes(2)
    stop()
  })
})
