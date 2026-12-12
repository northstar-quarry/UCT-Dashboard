// The one file of sparklines a phone's list draws from (lib/sparkPack.js).
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { sparkPack, decodeSpark, SPARK_RETRY_MS, __resetSparkPackForTests } from './sparkPack'

const MANIFEST = { version: '2026-12-09', spark: { name: 'barspack/2026-12-09/spark.json.gz' } }
const FILE = { format: 1, asof: '2026-12-09', tickers: { AAPL: '+AQgv_' } }
let answers
const asked = () => globalThis.fetch.mock.calls.map((c) => c[0])
beforeEach(() => {
  __resetSparkPackForTests()
  answers = { '/api/barspack/manifest': MANIFEST, '/api/barspack/2026-12-09/spark': FILE }
  globalThis.fetch = vi.fn(async (url) => (answers[url] ? { ok: true, json: async () => answers[url] } : { ok: false, json: async () => ({}) }))
})

describe('sparkPack', () => {
  it('a list of rows shares two requests, sent with the session cookie', async () => {
    const all = await Promise.all(Array.from({ length: 200 }, () => sparkPack()))
    expect(all.every((p) => p === all[0])).toBe(true)
    expect(all[0].tickers.AAPL).toBe('+AQgv_')
    expect(asked()).toEqual(['/api/barspack/manifest', '/api/barspack/2026-12-09/spark'])
    for (const c of globalThis.fetch.mock.calls) expect(c[1]).toMatchObject({ credentials: 'same-origin' })
  })

  it('a pack published without the file asks for no more than the manifest', async () => {
    answers['/api/barspack/manifest'] = { version: '2026-12-09' }
    expect(await sparkPack()).toBeNull()
    expect(asked()).toEqual(['/api/barspack/manifest'])
  })

  it('a failure is not asked again by every row, and is by a row a minute later', async () => {
    globalThis.fetch.mockRejectedValueOnce(new Error('no line'))
    const t = Date.now()
    expect(await sparkPack()).toBeNull()
    expect(await sparkPack(t + SPARK_RETRY_MS - 5000)).toBeNull()
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
    expect(await sparkPack(t + SPARK_RETRY_MS + 5000)).toMatchObject({ asof: '2026-12-09' })
    expect(await sparkPack(t + SPARK_RETRY_MS * 9)).toMatchObject({ asof: '2026-12-09' })
    expect(globalThis.fetch).toHaveBeenCalledTimes(3)
  })

  it('TERM-033: a load that threw is logged with its cause, and still resolves null (never rejects)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      globalThis.fetch.mockRejectedValueOnce(new Error('no line'))
      await expect(sparkPack()).resolves.toBeNull()
      expect(warn).toHaveBeenCalledTimes(1)
      expect(String(warn.mock.calls[0][0])).toMatch(/\[sparkPack\].*no line/)
    } finally {
      warn.mockRestore()
    }
  })
})

describe('decodeSpark', () => {
  // (the same code the build writes for closes 1 2 3 4 5: tests/test_barspack.py)
  it('reads what the build wrote', () => {
    expect(decodeSpark('+AQgv_')).toEqual({ bars: [0, 16, 32, 47, 63].map((c) => ({ c })), up: true })
    expect(decodeSpark('-_vgQA').up).toBe(false)
  })
  it('anything else draws nothing', () => {
    for (const v of [undefined, null, '', '+ABCD', 7, {}]) expect(decodeSpark(v)).toBeNull()
  })
})
