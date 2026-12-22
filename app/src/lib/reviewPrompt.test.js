import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./nativeBridge', () => ({
  hasNativeCapability: vi.fn(() => true),
  requestStoreReview: vi.fn(async () => ({ requested: true, reason: '' })),
}))

import * as bridge from './nativeBridge'
import {
  ERROR_KEY, RULES, dayOf, endAppSession, noteAppError, noteAppSession, notePositiveMoment, readState,
  resetReviewPromptForTests, reviewVerdict, stateKey,
} from './reviewPrompt'

const DAY = 86_400_000
const T0 = Date.UTC(2026, 11, 1, 15, 0, 0)
const USER = 'u-1'

/** A member who has used the app on `days` different days, the first `age` days ago. */
function seasoned({ days = 5, age = 10, lastAsk = null } = {}) {
  const firstSeen = T0 - age * DAY
  const list = Array.from({ length: days }, (_, i) => dayOf(firstSeen + i * DAY))
  localStorage.setItem(stateKey(USER), JSON.stringify({ firstSeen, days: list, lastAsk }))
}

const win = () => ({
  document: { visibilityState: 'visible' },
  navigator: { onLine: true },
  addEventListener: vi.fn(),
})
const me = (ok = true) => vi.fn(async () => ({ ok: true, json: async () => ({ store_review_ok: ok }) }))

beforeEach(() => {
  localStorage.clear()
  resetReviewPromptForTests()
  vi.clearAllMocks()
  bridge.hasNativeCapability.mockReturnValue(true)
  bridge.requestStoreReview.mockResolvedValue({ requested: true, reason: '' })
})
afterEach(() => { vi.useRealTimers() })

async function moment(opts) {
  vi.useFakeTimers()
  const p = notePositiveMoment('alert_created', { now: () => T0, ...opts })
  await vi.advanceTimersByTimeAsync(RULES.delayMs + 10)
  return p
}

describe('the rules (pure)', () => {
  const base = { firstSeen: T0 - 10 * DAY, days: ['a', 'b', 'c', 'd'], lastAsk: null, excluded: false }
  it('asks a member who has used the app on several days over more than a week', () => {
    expect(reviewVerdict(base, { now: T0 })).toBe('')
  })
  it('never on a first launch or in the first week', () => {
    expect(reviewVerdict({ ...base, firstSeen: null }, { now: T0 })).toBe('too_new')
    expect(reviewVerdict({ ...base, firstSeen: T0 }, { now: T0 })).toBe('too_new')
    expect(reviewVerdict({ ...base, firstSeen: T0 - 6 * DAY }, { now: T0 })).toBe('too_new')
  })
  it('needs enough different days, not just many opens', () => {
    expect(reviewVerdict({ ...base, days: ['a', 'b', 'c'] }, { now: T0 })).toBe('too_few_days')
  })
  it('never after an error: a crash screen in the last days, or any error in this page', () => {
    expect(reviewVerdict(base, { now: T0, errorAt: T0 - DAY })).toBe('error')
    expect(reviewVerdict(base, { now: T0, errorAt: T0 - 4 * DAY })).toBe('')
    expect(reviewVerdict(base, { now: T0, erroredThisPage: true })).toBe('error')
  })
  it('120 days between asks; never hidden, offline or on an excluded account', () => {
    expect(reviewVerdict({ ...base, lastAsk: T0 - 119 * DAY }, { now: T0 })).toBe('cooldown')
    expect(reviewVerdict({ ...base, lastAsk: T0 - 121 * DAY }, { now: T0 })).toBe('')
    expect(reviewVerdict(base, { now: T0, visible: false })).toBe('hidden')
    expect(reviewVerdict(base, { now: T0, online: false })).toBe('offline')
    expect(reviewVerdict({ ...base, excluded: true }, { now: T0 })).toBe('excluded')
  })
})

describe('sessions', () => {
  it('counts each day once, per account, and only inside the phone app', () => {
    expect(noteAppSession(USER, { now: T0, win: win() })).toBe(true)
    noteAppSession(USER, { now: T0 + 1000, win: win() })
    noteAppSession(USER, { now: T0 + DAY, win: win() })
    const s = readState(USER)
    expect(s.firstSeen).toBe(T0)
    expect(s.days).toEqual([dayOf(T0), dayOf(T0 + DAY)])
    expect(readState('someone-else').days).toEqual([])
    bridge.hasNativeCapability.mockReturnValue(false)
    expect(noteAppSession('u-2', { now: T0, win: win() })).toBe(false)
    expect(localStorage.getItem(stateKey('u-2'))).toBeNull()
  })
})

describe('a positive moment', () => {
  it('asks the store a moment after the success, once the server allows it, and remembers the ask', async () => {
    seasoned()
    noteAppSession(USER, { now: T0, win: win() })
    const fetchImpl = me(true)
    expect(await moment({ win: win(), fetchImpl })).toBe('asked')
    expect(bridge.requestStoreReview).toHaveBeenCalledTimes(1)
    expect(fetchImpl).toHaveBeenCalledWith('/api/auth/me', expect.anything())
    expect(readState(USER).lastAsk).toBe(T0)
    // the next success inside the cooldown asks nothing
    expect(await moment({ win: win(), fetchImpl })).toBe('cooldown')
    expect(bridge.requestStoreReview).toHaveBeenCalledTimes(1)
  })

  it('never for a new member, and never without the app', async () => {
    seasoned({ age: 2, days: 2 })
    noteAppSession(USER, { now: T0, win: win() })
    expect(await moment({ win: win(), fetchImpl: me() })).toBe('too_new')
    bridge.hasNativeCapability.mockReturnValue(false)
    expect(await moment({ win: win(), fetchImpl: me() })).toBe('no_app')
    expect(bridge.requestStoreReview).not.toHaveBeenCalled()
  })

  it('never in App Review: the demo account is excluded by the server, and stays excluded', async () => {
    seasoned()
    noteAppSession(USER, { now: T0, win: win() })
    const fetchImpl = me(false)
    expect(await moment({ win: win(), fetchImpl })).toBe('excluded')
    expect(readState(USER).excluded).toBe(true)
    expect(await moment({ win: win(), fetchImpl })).toBe('excluded')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(bridge.requestStoreReview).not.toHaveBeenCalled()
  })

  it('never after a crash screen, and never once the member signed out', async () => {
    seasoned()
    noteAppSession(USER, { now: T0, win: win() })
    noteAppError(T0 - DAY)
    expect(localStorage.getItem(ERROR_KEY)).toBe(String(T0 - DAY))
    expect(await moment({ win: win(), fetchImpl: me() })).toBe('error')
    resetReviewPromptForTests()
    localStorage.removeItem(ERROR_KEY)
    noteAppSession(USER, { now: T0, win: win() })
    endAppSession()
    expect(await moment({ win: win(), fetchImpl: me() })).toBe('signed_out')
    expect(bridge.requestStoreReview).not.toHaveBeenCalled()
  })

  it('an error that happens during the wait cancels the ask', async () => {
    seasoned()
    const w = win()
    noteAppSession(USER, { now: T0, win: w })
    vi.useFakeTimers()
    const p = notePositiveMoment('watchlist_add', { now: () => T0, win: w, fetchImpl: me() })
    const onError = w.addEventListener.mock.calls.find(([type]) => type === 'error')[1]
    onError({ error: new Error('boom') })
    await vi.advanceTimersByTimeAsync(RULES.delayMs + 10)
    expect(await p).toBe('error')
    expect(bridge.requestStoreReview).not.toHaveBeenCalled()
  })

  it('follows the shell when its own cap says no, and retries much later without Google Play', async () => {
    seasoned()
    noteAppSession(USER, { now: T0, win: win() })
    bridge.requestStoreReview.mockResolvedValue({ requested: false, reason: 'cap' })
    expect(await moment({ win: win(), fetchImpl: me() })).toBe('cap')
    expect(readState(USER).lastAsk).toBe(T0)
    localStorage.setItem(stateKey(USER), JSON.stringify({ ...readState(USER), lastAsk: null }))
    bridge.requestStoreReview.mockResolvedValue({ requested: false, reason: 'unavailable' })
    expect(await moment({ win: win(), fetchImpl: me() })).toBe('unavailable')
    // looked at again after RULES.unavailableRetryDays, not on the next success
    const left = RULES.cooldownDays * DAY - (T0 - readState(USER).lastAsk)
    expect(left).toBe(RULES.unavailableRetryDays * DAY)
    // busy / background: nothing remembered, the next success may ask
    localStorage.setItem(stateKey(USER), JSON.stringify({ ...readState(USER), lastAsk: null }))
    bridge.requestStoreReview.mockResolvedValue({ requested: false, reason: 'busy' })
    expect(await moment({ win: win(), fetchImpl: me() })).toBe('busy')
    expect(readState(USER).lastAsk).toBeNull()
  })

  it('a hidden page or an unreachable server asks nothing', async () => {
    seasoned()
    noteAppSession(USER, { now: T0, win: win() })
    expect(await moment({ win: { ...win(), document: { visibilityState: 'hidden' } }, fetchImpl: me() })).toBe('hidden')
    expect(await moment({ win: win(), fetchImpl: vi.fn(async () => { throw new Error('offline') }) })).toBe('offline')
    expect(bridge.requestStoreReview).not.toHaveBeenCalled()
  })
})
