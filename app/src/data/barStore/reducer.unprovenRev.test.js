// ⛔⛔ (2026-12-03, the owner's daily chart BLANK on production after the close) A HISTORY_REV ONLY A RESTORED COPY CARRIES
// PROVES NOTHING AGAINST THE SERVER (reducer `_unprovenRevFell`). The saved copy of ETSY D carried history_rev
// 1796322044598; the server's had gone back to 1795235800000. Every answer was refused 'history_rev', the entry stayed the
// local copy (restSeen false), and after the bell the chart refuses a local daily copy saved mid-session: blank for good.
//   U1 a FULL answer of an older history than a restored copy's rev lands (restSeen, the server's rev, its rows)
//   U2 a DELTA of an older history on a restored copy asks the full read (never merged, never refused); that read lands
//   U3 CONTROL: once THIS page's answer proved a rev, a late older answer is still refused (deleted rows never resurrect)
//   U4 CONTROL: local copies keep the refusal (a saved copy never displaces a newer saved copy's history)
//   U5 the network's hold sees it as a new identity (answerReplacesHistory 'history_rev'): the deeper rows come first
//   U6 the same answer at the SAME rev as the restored copy merges as before (no reset)
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { reduce, initialState, answerReplacesHistory } from './reducer'
import { keyOf } from './types'

const NOW = Date.UTC(2026, 11, 3, 21, 20) // 16:20 ET, after the bell
const ctx = { nowMs: NOW, streamLive: false }
const KD = keyOf({ sym: 'SIM', tf: 'D' })
const day = (d, c = 100) => ({ t: d, o: c, h: c + 1, l: c - 1, c, v: 10 })
const DAYS = ['2026-11-24', '2026-11-25', '2026-11-26', '2026-11-28', '2026-12-01', '2026-12-02']
const answer = (bars, extra = {}) => ({ bars, contract: 1, grid: 'plain', cache_key: 'b1:SIM:D:plain', complete_through: null,
  series_rev: 2000, history_rev: 5, ...extra })
/** A copy restored from this browser (persist's IDB hit), stamped with history_rev `rev`. */
const restored = (rev = 9, bars = DAYS.map((d) => day(d))) => reduce(initialState(KD, ctx),
  { type: 'idb-hit', payload: { bars, cache_key: 'b1:SIM:D:plain', history_rev: rev, series_rev: 1500 } }, ctx)

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW) })
afterEach(() => { vi.useRealTimers() })

describe('reducer: a restored copy\'s history_rev proves nothing against the server', () => {
  it('NON-VACUITY: the restored copy holds the newer rev and no answer', () => {
    const s = restored()
    expect([s.restSeen, s.historyRev, s.bars.length]).toEqual([false, 9, DAYS.length])
  })

  it('U1 a full answer of an OLDER history than a restored copy\'s rev lands', () => {
    const s1 = restored()
    const s2 = reduce(s1, { type: 'rest-full', payload: answer([day('2026-12-01', 90), day('2026-12-02', 91), day('2026-12-03', 92)]) }, ctx)
    expect(s2).not.toBe(s1)
    expect(s2.restSeen).toBe(true)
    expect(s2.historyRev).toBe(5)
    expect(s2.source).toBe('rest')
    expect(s2.bars.find((b) => b.t === s2.bars[s2.bars.length - 1].t).c).toBeGreaterThan(0)
    expect(s2.bars.some((b) => b.c === 91)).toBe(true)          // the server's rows, not the saved copy's
  })

  it('U2 a delta of an older history on a restored copy asks the full read; the full read then lands', () => {
    const s1 = restored()
    const s2 = reduce(s1, { type: 'rest-delta', payload: answer([day('2026-12-02', 91)], { since: '2026-12-02' }) }, ctx)
    expect(s2).not.toBe(s1)
    expect([s2.needsFull, s2.pendingHistoryRev, s2.invalidatedFor]).toEqual([true, 5, 'history_rev'])
    expect(s2.bars).toBe(s1.bars)                                 // the frame stays meanwhile (never blank)
    const s3 = reduce(s2, { type: 'rest-full', payload: answer([day('2026-12-01', 90), day('2026-12-02', 91)]) }, ctx)
    expect([s3.restSeen, s3.historyRev, s3.needsFull, s3.pendingHistoryRev]).toEqual([true, 5, false, null])
  })

  it('U3 CONTROL: a rev THIS page\'s answer proved still refuses a late older answer', () => {
    const s1 = reduce(restored(), { type: 'rest-full', payload: answer([day('2026-12-02', 91)], { history_rev: 12 }) }, ctx)
    expect([s1.restSeen, s1.historyRev]).toEqual([true, 12])
    expect(reduce(s1, { type: 'rest-full', payload: answer([day('2026-12-02', 50)], { history_rev: 5 }) }, ctx)).toBe(s1)
    expect(reduce(s1, { type: 'rest-delta', payload: answer([day('2026-12-02', 50)], { history_rev: 5, since: '2026-12-02' }) }, ctx)).toBe(s1)
  })

  it('U4 CONTROL: a local copy of an older history is still refused on a restored copy', () => {
    const s1 = restored()
    expect(reduce(s1, { type: 'mem-hit', payload: { bars: [day('2026-11-20')], history_rev: 5, cache_key: 'b1:SIM:D:plain' } }, ctx)).toBe(s1)
  })

  it('U5 the network\'s hold sees a new identity: answerReplacesHistory names history_rev', () => {
    const s1 = restored()
    expect(answerReplacesHistory(s1, answer([day('2026-12-02', 91)]))).toBe('history_rev')
    // CONTROL: the same answer at the copy's own rev is no new identity
    expect(answerReplacesHistory(s1, answer([day('2026-12-02', 100)], { history_rev: 9 }))).not.toBe('history_rev')
  })

  it('U6 at the SAME rev as the restored copy the answer merges as before (no reset)', () => {
    const s1 = restored()
    const s2 = reduce(s1, { type: 'rest-full', payload: answer([day('2026-12-02', 100)], { history_rev: 9 }) }, ctx)
    expect(s2.restSeen).toBe(true)
    expect(s2.invalidatedFor).not.toBe('history_rev')
    expect(s2.bars.length).toBeGreaterThan(1)                     // the held rows below the answer stayed
  })
})
