// THE PROVISIONAL NO-DATA STATE (2026-12-06, ACTION.DEVICE_ABSENT). Synthetic symbols and prices only. The nightly build
// proves which symbols have no intraday bars at the provider; the device store hands that proof to the bar store, and an
// entry that knows nothing says "no data" at once instead of after a server round trip. The reducer's half of the rule:
//   AB1 an EMPTY entry takes it: unavailable, the server's own reason for such a symbol, marked provisional, NOT `restSeen`
//   AB2 an entry that knows anything is unchanged (the same object): a server answer, rows, a developing bar, any error
//   AB3 an action of another generation (the entry was invalidated meanwhile) is unchanged
//   AB4 the server's confirming no_data LANDS (it has the same `error`, and used to be swallowed as a repeat): `restSeen`,
//       the server's own reason, the claim over
//   AB5 an error that is not an answer (warming, a network failure) changes nothing while the claim stands: no flicker
//   AB6 rows by any route but the lake END it: a full answer, a delta, a saved copy, a device copy, a push bar, a push
//       final, a tick: the error and its reason go with the claim
//   AB7 an EMPTY server answer (200, no rows, no no_data) ends the claim too: the entry says what the server said
//   AB8 an invalidate takes the claim with everything else
//   AB9 the claim is idempotent: a second DEVICE_ABSENT returns the same object
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { reduce, initialState } from './reducer'
import { keyOf, ACTION, STATUS } from './types'
import { isLegalTransition } from './status'
import { etUnix } from './__fixtures__/seededSeries'

const DAY = '2026-11-18'
const T = (m) => etUnix(DAY, m)
const NOW = T(691) * 1000                                         // 11:31:00 ET
const ctx = { nowMs: NOW, streamLive: true }
const K = keyOf({ sym: 'NOBARS', tf: '5' })
const bar = (m) => ({ t: T(m), o: 100, h: 101, l: 99, c: 100.5, v: 10 })
const closedTo = (lastM, fromM = 570) => { const o = []; for (let m = fromM; m <= lastM; m += 5) o.push(bar(m)); return o }
const ABSENT = { type: ACTION.DEVICE_ABSENT, key: K }
const answer = (bars, extra = {}) => ({
  type: ACTION.REST_FULL, payload: {
    bars, contract: 1, grid: 'eth-clock', session: 'rth', cache_key: 'b1:NOBARS:5:eth-clock', series_rev: 1000, history_rev: 5,
    verified_through: T(690), tail_status: 'verified', developing: null, ...extra,
  },
})
const claimed = () => reduce(initialState(K, ctx), ABSENT, ctx)
/** No trace of the claim is left on `s`. */
const expectOver = (s) => {
  expect(s.absentProvisional).toBeFalsy()
  expect(s.error).toBeNull()
  expect(s.noDataReason ?? null).toBeNull()
  expect(s.status).not.toBe(STATUS.UNAVAILABLE)
}

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW) })
afterEach(() => { vi.useRealTimers() })

describe('the provisional no-data state (DEVICE_ABSENT)', () => {
  it('AB1 an empty entry takes it: unavailable, provisional, and NOT a server answer', () => {
    const s0 = initialState(K, ctx)
    const s = reduce(s0, ABSENT, ctx)
    expect(s).not.toBe(s0)
    expect(s.status).toBe(STATUS.UNAVAILABLE)
    expect(s.error).toBe('no_data')
    expect(s.noDataReason).toBe('no_provider_data')
    expect(s.absentProvisional).toBe(true)
    expect(s.restSeen, 'the claim is never a server answer').toBe(false)
    expect(s.bars).toEqual([])
    expect(s.developing).toBeNull()
    expect(Object.isFrozen(s)).toBe(true)
    expect(isLegalTransition(s0.status, s.status)).toBe(true)
  })

  it('AB2 an entry that knows anything is unchanged', () => {
    const answered = reduce(initialState(K, ctx), answer(closedTo(685)), ctx)
    expect(reduce(answered, ABSENT, ctx), 'a server answer').toBe(answered)
    const emptyAnswer = reduce(initialState(K, ctx), answer([]), ctx)
    expect(emptyAnswer.restSeen).toBe(true)
    expect(reduce(emptyAnswer, ABSENT, ctx), 'an EMPTY server answer (restSeen, no rows)').toBe(emptyAnswer)
    const local = reduce(initialState(K, ctx), { type: ACTION.IDB_HIT, payload: { bars: closedTo(600) } }, ctx)
    expect(local.bars.length).toBeGreaterThan(0)
    expect(reduce(local, ABSENT, ctx), 'a saved copy').toBe(local)
    const dev = reduce(initialState(K, ctx), { type: ACTION.PUSH_BAR, event: { sym: 'NOBARS', t: T(690), o: 1, h: 2, l: 1, c: 2, v: 5, rev: 1 } }, ctx)
    expect(dev.developing, 'NON-VACUITY: the push opened a developing bar').toBeTruthy()
    expect(reduce(dev, ABSENT, ctx), 'a developing bar').toBe(dev)
    const warming = reduce(initialState(K, ctx), { type: ACTION.REST_ERROR, payload: { error: 'warming' } }, ctx)
    expect(warming.error).toBe('warming')
    expect(reduce(warming, ABSENT, ctx), 'an error of any kind').toBe(warming)
    const noData = reduce(initialState(K, ctx), { type: ACTION.REST_ERROR, payload: { error: 'no_data', terminal: true, reason: 'timeframe_not_carried' } }, ctx)
    const again = reduce(noData, ABSENT, ctx)
    expect(again, "the server's own no_data").toBe(noData)
    expect(again.noDataReason).toBe('timeframe_not_carried')
  })

  it('AB3 an action of another generation is unchanged', () => {
    const s0 = reduce(initialState(K, ctx), { type: ACTION.INVALIDATE, reason: 'test' }, ctx)
    expect(s0.gen).toBe(1)
    expect(reduce(s0, { ...ABSENT, gen: 0 }, ctx)).toBe(s0)
    expect(reduce(s0, { ...ABSENT, gen: 1 }, ctx).absentProvisional).toBe(true)
  })

  it("AB4 the server's confirming no_data lands: restSeen, its own reason, the claim over", () => {
    const s0 = claimed()
    const s = reduce(s0, { type: ACTION.REST_ERROR, payload: { error: 'no_data', terminal: true, reason: 'not_found' } }, ctx)
    expect(s, 'the confirmation is not a repeat').not.toBe(s0)
    expect(s.restSeen).toBe(true)
    expect(s.error).toBe('no_data')
    expect(s.noDataReason).toBe('not_found')
    expect(s.absentProvisional).toBe(false)
    expect(s.status).toBe(STATUS.UNAVAILABLE)
    // ...and from then on it is the server's word: a second no_data is the repeat it always was
    expect(reduce(s, { type: ACTION.REST_ERROR, payload: { error: 'no_data', terminal: true, reason: 'not_found' } }, ctx)).toBe(s)
  })

  it('AB5 an error that is not an answer changes nothing while the claim stands', () => {
    const s0 = claimed()
    for (const error of ['warming', 'network', 'bad_answer', 'http_503']) {
      expect(reduce(s0, { type: ACTION.REST_ERROR, payload: { error } }, ctx), error).toBe(s0)
    }
    expect(reduce(s0, { type: ACTION.REST_ERROR, payload: { status: 429 } }, ctx), 'a status with no error').toBe(s0)
  })

  it('AB6 rows by any route end it', () => {
    const push = (final) => ({ type: final ? ACTION.PUSH_FINAL : ACTION.PUSH_BAR, event: { sym: 'NOBARS', t: T(final ? 685 : 690), o: 1, h: 2, l: 1, c: 2, v: 5, rev: 1 } })
    const routes = {
      'a full answer': answer(closedTo(685)),
      'a delta': { ...answer(closedTo(685)), type: ACTION.REST_DELTA },
      'a saved copy (IndexedDB)': { type: ACTION.IDB_HIT, payload: { bars: closedTo(600) } },
      'a saved copy (memory)': { type: ACTION.MEM_HIT, payload: { bars: closedTo(600) } },
      'the pack': { type: ACTION.SEED_FROM_PACK, payload: { bars: closedTo(600) } },
      // (2026-12-20) NOT the lake: its rows never end the claim (reducer.absentLake.test.js)
      'a device copy': { type: ACTION.DEVICE_HIT, payload: { sym: 'NOBARS', bars: closedTo(685), through: T(690) } },
      'a push bar': push(false),
      'a push final': push(true),
      'a tick': { type: ACTION.TICK_FALLBACK, event: { price: 100, ts: T(690) + 40 } },
    }
    for (const [name, action] of Object.entries(routes)) {
      const s0 = claimed()
      // (the tick fallback runs only while the push stream is not delivering: S6)
      const s = reduce(s0, action, action.type === ACTION.TICK_FALLBACK ? { ...ctx, streamLive: false } : ctx)
      expect(s.bars.length + (s.developing ? 1 : 0), `NON-VACUITY: ${name} landed rows`).toBeGreaterThan(0)
      expectOver(s)
      expect(isLegalTransition(s0.status, s.status), `${name}: ${s0.status} -> ${s.status}`).toBe(true)
    }
  })

  it('AB7 an empty server answer ends the claim: the entry says what the server said', () => {
    const s = reduce(claimed(), answer([]), ctx)
    expect(s.restSeen).toBe(true)
    expect(s.absentProvisional).toBe(false)
    expect(s.error).toBeNull()
    expect(s.noDataReason ?? null).toBeNull()
    expect(s.status).toBe(STATUS.EMPTY)
  })

  it('AB8 an invalidate takes the claim with everything else', () => {
    const s = reduce(claimed(), { type: ACTION.INVALIDATE, reason: 'test' }, ctx)
    expect(s.absentProvisional).toBe(false)
    expect(s.error).toBeNull()
    expect(s.noDataReason).toBeNull()
    expect(s.status).toBe(STATUS.EMPTY)
    // ...and a failed request after it is an error again (the no-flicker rule is the claim's alone)
    expect(reduce(s, { type: ACTION.REST_ERROR, payload: { error: 'warming' } }, ctx).error).toBe('warming')
  })

  it('AB9 the claim is idempotent', () => {
    const s = claimed()
    expect(reduce(s, ABSENT, ctx)).toBe(s)
  })
})
