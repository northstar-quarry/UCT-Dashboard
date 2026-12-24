// A CLOSED DAILY BAR BEFORE ITS EVENING CONFIRMATION, KEPT WITH ITS BAR. `/api/bars` sends `newest_bar_unconfirmed` from
// the close until about 20:00 ET; the store keeps it beside `newest_bar_is_forming`, about that one bar, and drops it when
// an answer no longer says it or a newer bar opens. Synthetic prices only.
import { describe, it, expect } from 'vitest'
import { initialState, reduce } from './reducer'
import { newestBarIsFormingOf, newestBarUnconfirmedOf } from './adapter'
import { sameNonBarFields } from './useBarSnapshot'
import { keyOf } from './types'

const KEY = keyOf({ sym: 'SIMX', tf: 'D' })
const row = (t, c = 10.5) => ({ t, o: 10, h: 11, l: 9, c, v: 100 })
const DAYS = ['2026-12-18', '2026-12-21', '2026-12-22']
const answer = (state, days, extra = {}, type = 'rest-full') => reduce(state, { type, key: KEY, gen: state.gen,
  payload: { ticker: 'SIMX', tf: 'D', bars: days.map((d) => row(d)), ...extra } }, {})
const start = () => initialState(KEY)
const CLOSED = { newest_bar_is_forming: false }
const EVENING = { ...CLOSED, newest_bar_unconfirmed: true }
const read = (s) => [newestBarIsFormingOf(s), newestBarUnconfirmedOf(s)]

describe('the store keeps the evening fact with its bar', () => {
  it('sent: kept; the next answer without it (the confirmation has come): dropped, and the snapshots differ', () => {
    const evening = answer(start(), DAYS, EVENING)
    expect(read(evening)).toEqual([false, true])
    const confirmed = answer(evening, DAYS, CLOSED)
    expect(read(confirmed)).toEqual([false, false])
    expect(sameNonBarFields(evening, { ...evening })).toBe(true)
    expect(sameNonBarFields(evening, { ...evening, newestForming: confirmed.newestForming })).toBe(false)
  })
  it('an answer that says nothing about its newest bar keeps the last statement', () => {
    expect(read(answer(answer(start(), DAYS, EVENING), DAYS))).toEqual([false, true])
  })
  it('a newer bar opens: the fact was about the bar before', () => {
    const s = answer(start(), DAYS, EVENING)
    expect(read({ ...s, bars: [...s.bars, { ...s.bars[2], t: s.bars[2].t + 1 }] })).toEqual([null, false])
    expect(read(answer(s, [...DAYS, '2026-12-23'], { newest_bar_is_forming: true }))).toEqual([true, false])
  })
  it('only `true`, and only beside a closed bar', () => {
    for (const u of [false, 1, 'true', null]) expect(read(answer(start(), DAYS, { ...CLOSED, newest_bar_unconfirmed: u }))).toEqual([false, false])
    expect(read(answer(start(), DAYS, { newest_bar_is_forming: true, newest_bar_unconfirmed: true }))).toEqual([true, false])
  })
  it('without it the record is the one it always was', () => {
    expect(answer(start(), DAYS, CLOSED).newestForming).toEqual({ t: answer(start(), DAYS, CLOSED).bars[2].t, forming: false })
  })
})
