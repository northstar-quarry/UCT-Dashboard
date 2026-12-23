// The headline's snapshot read waits through a deploy gap (lib/gapReadTimeout.js), and loads that module LAZILY so it
// stays out of every route's preload list (#6234 measured +158 B on Notebook first open from a second static importer).
import { describe, it, expect, vi, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { armSnapshotTimeout, snapshotFetcher, SNAPSHOT_TIMEOUT_MS } from './SecurityHeadline'
import * as gap from '../../lib/gapReadTimeout'

const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve() }

describe('SecurityHeadline snapshot timeout', () => {
  afterEach(() => { vi.useRealTimers(); gap.__resetGapReadTimeoutForTests() })

  it('no deploy gap: gives up at 10 s, as before (a dead endpoint still fails fast)', async () => {
    vi.useFakeTimers()
    const onTimeout = vi.fn()
    armSnapshotTimeout(onTimeout, { load: async () => ({ ...gap, probeFrontGap: async () => false }) })
    await flush()
    vi.advanceTimersByTime(SNAPSHOT_TIMEOUT_MS - 1)
    expect(onTimeout).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(onTimeout).toHaveBeenCalledTimes(1)
  })

  it('a deploy gap in progress at the deadline: the read keeps waiting for the held answer, up to the ceiling', async () => {
    vi.useFakeTimers()
    const onTimeout = vi.fn()
    armSnapshotTimeout(onTimeout)
    await vi.dynamicImportSettled()
    await flush()
    gap.noteFrontGap(Date.now())
    vi.advanceTimersByTime(SNAPSHOT_TIMEOUT_MS + 5_000)
    expect(onTimeout).not.toHaveBeenCalled()
    vi.advanceTimersByTime(gap.GAP_READ_CEILING_MS)
    expect(onTimeout).toHaveBeenCalledTimes(1)
  })

  it('the answer arriving cancels every timer', async () => {
    vi.useFakeTimers()
    const onTimeout = vi.fn()
    const cancel = armSnapshotTimeout(onTimeout)
    await flush()
    cancel()
    vi.advanceTimersByTime(gap.GAP_READ_CEILING_MS * 2)
    expect(onTimeout).not.toHaveBeenCalled()
  })

  it('the module failing to load keeps the plain 10 s timer', async () => {
    vi.useFakeTimers()
    const onTimeout = vi.fn()
    armSnapshotTimeout(onTimeout, { load: () => Promise.reject(new Error('chunk')) })
    await flush()
    gap.noteFrontGap(Date.now())
    vi.advanceTimersByTime(SNAPSHOT_TIMEOUT_MS)
    expect(onTimeout).toHaveBeenCalledTimes(1)
  })

  it("the headline's own snapshot POST uses it: a held read is not aborted at 10 s during a gap", async () => {
    vi.useFakeTimers()
    let signal = null
    const realFetch = global.fetch
    global.fetch = vi.fn((url, init) => { signal = init.signal; return new Promise(() => {}) })
    try {
      snapshotFetcher(['/api/research/snapshot-batch', ['AAPL'], 'session'])
      await vi.dynamicImportSettled()
      await flush()
      gap.noteFrontGap(Date.now())
      vi.advanceTimersByTime(SNAPSHOT_TIMEOUT_MS + 1_000)
      expect(signal.aborted).toBe(false)
      vi.advanceTimersByTime(gap.GAP_READ_CEILING_MS)
      expect(signal.aborted).toBe(true)
    } finally { global.fetch = realFetch }
  })

  it('BYTES: SecurityHeadline loads gapReadTimeout with import(), never a static import', () => {
    const head = readFileSync(join(process.cwd(), 'src/components/terminal/SecurityHeadline.jsx'), 'utf8')
    expect(head).not.toMatch(/^\s*import\b[^;]*from\s+['"][^'"]*gapReadTimeout['"]/m)
    expect(head).toMatch(/import\('\.\.\/\.\.\/lib\/gapReadTimeout'\)/)
  })
})
