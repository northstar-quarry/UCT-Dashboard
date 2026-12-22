// App defect P2 (2026-12-20): a LIGHT browser (lib/lightPacks.js: the iOS / Android app) never downloads the earnings
// pack (16 shards, ~51 MB of JSON text kept in memory, re-read on every launch). It keeps the small "a company
// reported" check. A full browser loads the pack after its first chart, as before.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

let light = false
vi.mock('./lightPacks', () => ({ packsSkipped: () => light }))
let painted = null
vi.mock('./firstChartPaint', () => ({ whenFirstChartPainted: (fn) => { painted = fn; return () => {} } }))
vi.mock('./deskVisibility', () => ({ isAppVisible: () => true }))

const { initEarningsPack, __resetEarningsPack } = await import('./earningsPack')

const urls = () => globalThis.fetch.mock.calls.map(c => c[0])

describe('the earnings pack on a light browser', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    __resetEarningsPack(); painted = null
    globalThis.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ changed: {} }) }))
  })
  afterEach(() => { vi.useRealTimers(); light = false })

  it('light: no pack read, not after the first chart, not on the two-hour recheck; the reported-check still runs', async () => {
    light = true
    initEarningsPack()
    expect(painted).toBe(null)
    await vi.advanceTimersByTimeAsync(2 * 3600 * 1000 + 1000)
    expect(urls().some(u => u.includes('/api/earningspack/manifest'))).toBe(false)
    expect(urls().some(u => u.startsWith('/api/earningspack/changed'))).toBe(true)
  })

  it('full: the pack loads after the first chart, as before', async () => {
    initEarningsPack()
    expect(typeof painted).toBe('function')
    painted()
    await vi.advanceTimersByTimeAsync(10)
    expect(urls()).toContain('/api/earningspack/manifest')
  })
})
