// THE LAKE NEVER OVERTURNS A "NO DATA" THE SERVER WILL SAY (2026-12-20). Synthetic symbols and prices only.
// WHY: the history lake keeps a delisted symbol's old intraday rows, and /api/bars answers it no data (`delisted`). On the
// sweeps of 12-15..12-20, 54 charts of symbols the device's absent list names painted those rows 140-400 ms after the press
// ("the server has no rows, the chart draws some"); the server answered no data to every one (0 of 54 with rows). So:
//   AL1 a standing device claim refuses the lake's rows (the same object): the claim stays until the server answers
//   AL2 an entry holding the LAKE'S rows alone takes the claim: the rows go, provisional no data, not a server answer
//   AL3 an entry holding any other rows (a saved copy, a server answer) still never takes it (reducer.deviceAbsent AB2)
//   AL4 the server's `delisted` no data on an unanswered entry holding the lake's rows alone: the rows go with it
//   AL5 ...another no-data reason keeps them (only the dead symbol's history is known to contradict the server)
//   AL6 after the server's `delisted` answer, the lake's rows are refused; after another reason, they join as before
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { reduce, initialState } from './reducer'
import { keyOf, ACTION, STATUS } from './types'
import { etUnix } from './__fixtures__/seededSeries'

const DAY = '2026-11-18'
const T = (m) => etUnix(DAY, m)
const NOW = T(691) * 1000
const ctx = { nowMs: NOW, streamLive: true }
const K = keyOf({ sym: 'DEADCO', tf: '60' })
const bar = (m) => ({ t: T(m), o: 100, h: 101, l: 99, c: 100.5, v: 10 })
const PREV = (m) => etUnix('2026-11-17', m)
const hourly = () => [570, 630, 690, 750, 810, 870].map((m) => ({ ...bar(0), t: PREV(m) }))
const LAKE = { type: ACTION.LAKE_HIT, payload: { bars: hourly() } }
const ABSENT = { type: ACTION.DEVICE_ABSENT, key: K, reason: 'delisted' }
const noData = (reason) => ({ type: ACTION.REST_ERROR, payload: { error: 'no_data', terminal: true, reason } })
const lakeHeld = () => reduce(initialState(K, ctx), LAKE, ctx)

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW) })
afterEach(() => { vi.useRealTimers() })

describe('the lake and a no-data claim', () => {
  it('AL1 a standing claim refuses the lake', () => {
    const c = reduce(initialState(K, ctx), ABSENT, ctx)
    expect(c.absentProvisional).toBe(true)
    expect(reduce(c, LAKE, ctx)).toBe(c)
    // CONTROL: the same rows on an entry with no claim land
    expect(lakeHeld().bars.length).toBeGreaterThan(0)
  })

  it("AL2 an entry holding the lake's rows alone takes the claim, rows and all", () => {
    const l = lakeHeld()
    expect(l.lakeOnly, 'NON-VACUITY: the lake alone').toBe(true)
    const s = reduce(l, ABSENT, ctx)
    expect(s.status).toBe(STATUS.UNAVAILABLE)
    expect(s.bars).toEqual([])
    expect(s.absentProvisional).toBe(true)
    expect(s.noDataReason).toBe('delisted')
    expect(s.restSeen).toBe(false)
    expect(s.lakeOnly).toBe(false)
  })

  it('AL3 any other rows still keep it out', () => {
    const saved = reduce(initialState(K, ctx), { type: ACTION.IDB_HIT, payload: { bars: hourly() } }, ctx)
    expect(saved.bars.length).toBeGreaterThan(0)
    expect(saved.lakeOnly).toBeFalsy()
    expect(reduce(saved, ABSENT, ctx)).toBe(saved)
    const savedThenLake = reduce(saved, LAKE, ctx)
    expect(reduce(savedThenLake, ABSENT, ctx).bars.length, 'a saved copy the lake joined').toBeGreaterThan(0)
  })

  it("AL4 the server's delisted answer takes the lake's rows with it", () => {
    const s = reduce(lakeHeld(), noData('delisted'), ctx)
    expect(s.restSeen).toBe(true)
    expect(s.bars).toEqual([])
    expect(s.status).toBe(STATUS.UNAVAILABLE)
    expect(s.noDataReason).toBe('delisted')
  })

  it('AL5 another no-data reason keeps them, as before', () => {
    const s = reduce(lakeHeld(), noData('timeframe_not_carried'), ctx)
    expect(s.restSeen).toBe(true)
    expect(s.bars.length).toBeGreaterThan(0)
  })

  it("AL6 after the server's delisted answer the lake is refused; after another reason it joins", () => {
    const dead = reduce(initialState(K, ctx), noData('delisted'), ctx)
    expect(dead.restSeen).toBe(true)
    expect(reduce(dead, LAKE, ctx)).toBe(dead)
    const other = reduce(initialState(K, ctx), noData('timeframe_not_carried'), ctx)
    expect(reduce(other, LAKE, ctx), 'CONTROL: the rule is the reason').not.toBe(other)
  })
})
