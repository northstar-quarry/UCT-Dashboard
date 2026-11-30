// (2026-11-29, the /charts toolbar jump) the boot's layout list: MEMBER DATA, handed only to the member it was asked for,
// one use, bounded; a failed or malformed answer is no answer.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { publishPrefsUser, __resetPrefsSessionForTests } from './prefsSession'
import {
  BOOT_CHART_LAYOUTS_TIMEOUT_MS, BOOT_CHART_LAYOUTS_WINDOW_MS, CHART_LAYOUTS_URL, __resetBootChartLayoutsForTests,
  peekBootChartLayouts, startBootChartLayouts, takeBootChartLayouts,
} from './bootChartLayouts'

const LIST = { global: [{ id: 'g1', name: 'Swing', scope: 'global' }], mine: [{ id: 'm1', name: 'Mine', scope: 'user' }] }
const ok = (json) => Promise.resolve({ ok: true, json: async () => json })
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }
const noTimer = () => {}

describe('the boot layout list', () => {
  beforeEach(() => { __resetPrefsSessionForTests(); __resetBootChartLayoutsForTests() })
  afterEach(() => { vi.useRealTimers() })

  it('asks the list once, with the session cookie, and peeks it synchronously once it has landed', async () => {
    publishPrefsUser('A')
    const f = vi.fn(() => ok(LIST))
    expect(startBootChartLayouts({ user: 'A', fetchImpl: f, schedule: noTimer })).toBe(true)
    expect(startBootChartLayouts({ user: 'A', fetchImpl: f, schedule: noTimer })).toBe(false)
    expect(peekBootChartLayouts()).toBeUndefined()   // not landed yet
    await flush()
    expect(f).toHaveBeenCalledTimes(1)
    expect(f.mock.calls[0]).toEqual([CHART_LAYOUTS_URL, expect.objectContaining({ credentials: 'include' })])
    expect(peekBootChartLayouts()).toEqual(LIST)
    expect(peekBootChartLayouts()).toEqual(LIST)   // a peek is not a use
    expect(await takeBootChartLayouts()).toEqual(LIST)
    expect(takeBootChartLayouts()).toBeNull()      // one use
    expect(peekBootChartLayouts()).toBeUndefined()
  })

  it('⛔ another member gets nothing: neither a peek nor a take', async () => {
    publishPrefsUser('A')
    startBootChartLayouts({ user: 'A', fetchImpl: () => ok(LIST), schedule: noTimer })
    await flush()
    publishPrefsUser('B')
    expect(peekBootChartLayouts()).toBeUndefined()
    expect(takeBootChartLayouts()).toBeNull()
    publishPrefsUser('A')   // dropped on the change: never handed back
    expect(peekBootChartLayouts()).toBeUndefined()
  })

  it('⛔ asked before the page published its member: handed only if the member published IS the one asked for', async () => {
    // (the first publish is not a "change", so only the take-time check can refuse it)
    startBootChartLayouts({ user: 'A', fetchImpl: () => ok(LIST), schedule: noTimer })
    await flush()
    expect(peekBootChartLayouts()).toBeUndefined()   // no member yet
    publishPrefsUser('B')
    expect(peekBootChartLayouts()).toBeUndefined()
    expect(takeBootChartLayouts()).toBeNull()
  })

  it('no member named: nothing is asked', () => {
    const f = vi.fn(() => ok(LIST))
    expect(startBootChartLayouts({ user: null, fetchImpl: f, schedule: noTimer })).toBe(false)
    expect(f).not.toHaveBeenCalled()
  })

  it('a failed, non-ok or malformed answer seeds nothing, and its take answers null (the hook then asks itself)', async () => {
    for (const fetchImpl of [() => Promise.reject(new Error('net')), () => Promise.resolve({ ok: false, status: 502 }), () => ok({ global: 'x' })]) {
      __resetBootChartLayoutsForTests(); publishPrefsUser('A')
      startBootChartLayouts({ user: 'A', fetchImpl, schedule: noTimer })
      await flush()
      expect(peekBootChartLayouts()).toBeUndefined()
      expect(await takeBootChartLayouts()).toBeNull()
    }
  })

  it('⛔ a HUNG request (never answers, ignores its signal) is no answer after the timeout, and the request is aborted', async () => {
    vi.useFakeTimers()
    publishPrefsUser('A')
    let signal = null
    startBootChartLayouts({ user: 'A', fetchImpl: (u, init) => { signal = init && init.signal; return new Promise(() => {}) } })
    const p = takeBootChartLayouts()
    let got = 'pending'
    p.then((v) => { got = v })
    await flush()
    expect(got).toBe('pending')
    vi.advanceTimersByTime(BOOT_CHART_LAYOUTS_TIMEOUT_MS + 1)
    await flush()
    expect(got).toBeNull()
    if (signal) expect(signal.aborted).toBe(true)
  })

  it('an answer older than the window is never handed out', async () => {
    vi.useFakeTimers()
    publishPrefsUser('A')
    startBootChartLayouts({ user: 'A', fetchImpl: () => ok(LIST) })
    await flush()
    expect(peekBootChartLayouts()).toEqual(LIST)
    vi.advanceTimersByTime(BOOT_CHART_LAYOUTS_WINDOW_MS + 1)
    expect(peekBootChartLayouts()).toBeUndefined()
    expect(takeBootChartLayouts()).toBeNull()
  })
})
