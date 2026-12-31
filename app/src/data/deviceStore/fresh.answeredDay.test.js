// IS A D / W / M ANSWER THE PAGE HOLDS FROM BEFORE THE LAST CLOSE? (fresh.answeredDayBehind, 2026-12-30, pressSwitch `dayReturn`)
import { describe, it, expect } from 'vitest'
import { answeredDayBehind, inRegularSession } from './fresh'

const et = (iso, hh, mm = 0, ss = 0) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10), hh + 5, mm, ss)   // ms, EST
const FRI = '2026-11-20', SAT = '2026-11-21', SUN = '2026-11-22', MON = '2026-11-23', WED = '2026-11-25', THANKS = '2026-11-26', HALF = '2026-11-27'

describe('AD1 an answer read in the session, and the moment it is looked at', () => {
  it.each([
    // [read, looked at, behind]
    ['in the session, half an hour later: nothing waits there', [FRI, 10, 32], [FRI, 11, 6], false],
    ['the last second of the session', [FRI, 15, 40], [FRI, 15, 59, 59], false],
    ['the close', [FRI, 15, 40], [FRI, 16], true],
    ['an hour after it', [FRI, 15, 40], [FRI, 17, 5], true],
    ['read a second before the close was settled', [FRI, 16, 4, 59], [FRI, 17, 5], true],
    ['read when it was settled', [FRI, 16, 5], [FRI, 17, 5], false],
    ['Saturday', [FRI, 15, 40], [SAT, 10], true],
    ['Saturday, read in the evening', [FRI, 18], [SAT, 10], false],
    ['Sunday', [FRI, 15, 40], [SUN, 21], true],
    ['Monday before the open', [FRI, 15, 40], [MON, 8], true],
    ['Monday before the open, read on Friday evening', [FRI, 18], [MON, 9, 29, 59], false],
    ['Monday in the session, read before Friday\'s close: the first second', [FRI, 15, 40], [MON, 9, 30], true],
    ['...an hour and a half later', [FRI, 15, 40], [MON, 11, 0, 30], true],
    ['...the last second', [FRI, 16, 4, 59], [MON, 15, 59, 59], true],
    ['Monday in the session, read on Friday evening', [FRI, 16, 5], [MON, 11], false],
    ['Monday in the session, read before its open', [MON, 8], [MON, 11], false],
    ['the day after Thanksgiving in its session, read on Wednesday before the close', [WED, 15, 40], [HALF, 10], true],
    ['Monday evening, read on Friday evening', [FRI, 18], [MON, 17], true],
    ['Thanksgiving, read the day before', [WED, 15, 40], [THANKS, 12], true],
    ['Thanksgiving, read the evening before', [WED, 16, 30], [THANKS, 12], false],
    ['a half day, ten minutes after its 13:00 close', [HALF, 12, 50], [HALF, 13, 10], true],
    ['a half day, read after it', [HALF, 13, 6], [HALF, 15], false],
  ])('%s', (_, read, at, want) => { expect(answeredDayBehind(et(...read), et(...at))).toBe(want) })
})

describe('AD2 the five minutes in which the close may still move', () => {
  it('an answer is good for 90 seconds there, and a warm asks nothing until one would settle it', () => {
    const read = et(FRI, 16, 0, 30)
    const at = (ss, o) => answeredDayBehind(read, read + ss * 1000, o)
    expect([at(0), at(90), at(91), at(200)]).toEqual([false, false, true, true])
    expect([at(91, { ahead: true }), at(200, { ahead: true })]).toEqual([false, false])
    expect(answeredDayBehind(read, et(FRI, 16, 5), { ahead: true }), 'from the settled close on').toBe(true)
  })
})

describe('AD2b in the session a warm asks what the switch asks', () => {
  it('for an answer from before the close before it', () => {
    expect([answeredDayBehind(et(FRI, 15, 40), et(MON, 10), { ahead: true }), answeredDayBehind(et(MON, 9, 31), et(MON, 10), { ahead: true })]).toEqual([true, false])
  })
})

describe('AD4 a day that may change for 45 minutes: an index (barStore/indexFeed daySettleMs)', () => {
  const settleMs = 45 * 60_000
  it.each([
    // [read, looked at, an index's behind, a stock's]
    ['a normal day, read a second before the limit', [FRI, 16, 44, 59], [FRI, 17, 5], true, false],
    ['...and at it', [FRI, 16, 45], [FRI, 17, 5], false, false],
    ['read when a stock\'s day is final', [FRI, 16, 5], [FRI, 16, 45], true, false],
    ['read a second before a stock\'s is', [FRI, 16, 4, 59], [FRI, 17, 5], true, true],
    ['Saturday', [FRI, 16, 44, 59], [SAT, 10], true, false],
    ['Monday in its session: Friday\'s candle is on that chart too', [FRI, 16, 44, 59], [MON, 11], true, false],
    ['...read at the limit', [FRI, 16, 45], [MON, 11], false, false],
    ['a half day, counted from its own close at 13:00', [HALF, 13, 44, 59], [HALF, 14], true, false],
    ['...at the limit', [HALF, 13, 45], [HALF, 14], false, false],
    ['the session it was read in', [FRI, 15, 40], [FRI, 15, 59, 59], false, false],
  ])('%s', (_, read, at, index, stock) => {
    expect([answeredDayBehind(et(...read), et(...at), { settleMs }), answeredDayBehind(et(...read), et(...at))]).toEqual([index, stock])
  })
  it('in that time an answer is good for 90 seconds, for the press and for a warm: a name the page expects is there at the press', () => {
    const read = et(FRI, 16, 20)
    for (const ahead of [false, true]) expect([0, 90, 91].map((ss) => answeredDayBehind(read, read + ss * 1000, { ahead, settleMs })), `ahead ${ahead}`).toEqual([false, false, true])
  })
  it('one answer from the limit on is enough: a press a minute from Friday 15:50 to Monday\'s open', () => {
    const asked = []
    for (let at = et(FRI, 15, 50), read = at; at < et(MON, 9, 30); at += 60_000) if (answeredDayBehind(read, at, { settleMs })) { asked.push(new Date(at - 5 * 3_600_000).toISOString().slice(0, 16)); read = at }
    expect([asked.length, asked[0], ...asked.slice(-2)]).toEqual([24, `${FRI}T16:00`, `${FRI}T16:44`, `${FRI}T16:45`])
  })
})

describe('AD5 ...and is asked for once more after two of the server\'s later reads (barStore/indexFeed dayAgainMs: 3 h 10 and 6 h 10 after the close)', () => {
  const o = { settleMs: 45 * 60_000, againMs: [190 * 60_000, 370 * 60_000] }
  it.each([
    // [read, looked at, behind]
    ['read at 16:45, a second before the first of them', [FRI, 16, 45], [FRI, 19, 9, 59], false],
    ['...and at it', [FRI, 16, 45], [FRI, 19, 10], true],
    ['read a second before it', [FRI, 19, 9, 59], [FRI, 20], true],
    ['read at it, until the second', [FRI, 19, 10], [FRI, 22, 9, 59], false],
    ['...and at the second', [FRI, 19, 10], [FRI, 22, 10], true],
    ['read between the two, on Saturday', [FRI, 20], [SAT, 10], true],
    ['...and on Monday in its session: Friday\'s candle is on that chart too', [FRI, 20], [MON, 11], true],
    ['read at the second, late in the evening', [FRI, 22, 10], [FRI, 23, 59], false],
    ['...on Saturday', [FRI, 22, 10], [SAT, 10], false],
    ['...on Monday before the open', [FRI, 22, 10], [MON, 9, 29, 59], false],
    ['...on Monday in its session', [FRI, 22, 10], [MON, 11], false],
    ['...on Monday after its close: the next day\'s own rule', [FRI, 22, 10], [MON, 16], true],
    ['read on Monday in its session, a minute after it closed', [MON, 15, 59], [MON, 16, 1], true],
    ['a half day, counted from its own close at 13:00', [HALF, 13, 45], [HALF, 16, 9, 59], false],
    ['...the first of them', [HALF, 13, 45], [HALF, 16, 10], true],
    ['...the second', [HALF, 16, 10], [HALF, 19, 10], true],
  ])('%s', (_, read, at, want) => {
    for (const ahead of [false, true]) expect(answeredDayBehind(et(...read), et(...at), { ...o, ahead }), `ahead ${ahead}`).toBe(want)
    if (at[1] !== 16) expect(answeredDayBehind(et(...read), et(...at), { settleMs: o.settleMs }), 'CONTROL: without them').toBe(false)
  })
  it('two questions more in an evening, for a press every minute until Monday\'s open', () => {
    const asked = []
    for (let at = et(FRI, 15, 50), read = at; at < et(MON, 9, 30); at += 60_000) if (answeredDayBehind(read, at, o)) { asked.push(new Date(at - 5 * 3_600_000).toISOString().slice(0, 16)); read = at }
    expect([asked.length, ...asked.slice(-4)]).toEqual([26, `${FRI}T16:44`, `${FRI}T16:45`, `${FRI}T19:10`, `${FRI}T22:10`])
  })
})

describe('AD6 in the session an index\'s answer from before the open is behind too (barStore/indexFeed dayOpensMs: 7 minutes)', () => {
  const o = { settleMs: 45 * 60_000, againMs: [190 * 60_000, 370 * 60_000], openMs: 7 * 60_000 }
  const EVE = '2026-12-31', NEW_YEAR = '2027-01-01', NEXT_SAT = '2027-01-02', NEXT_MON = '2027-01-04'
  it.each([
    // [read, looked at, behind]
    ['read at 09:00, a second before the open', [MON, 9], [MON, 9, 29, 59], false],
    ['...and at it', [MON, 9], [MON, 9, 30], true],
    ['read a second before the open, ten seconds after it', [MON, 9, 29, 59], [MON, 9, 30, 9], true],
    ['read at the open, 90 seconds later', [MON, 9, 30], [MON, 9, 31, 30], false],
    ['...and one more', [MON, 9, 30], [MON, 9, 31, 31], true],
    ['read in the first minutes, a second before they end', [MON, 9, 36], [MON, 9, 36, 59], false],
    ['...and at their end', [MON, 9, 36], [MON, 9, 37], true],
    ['read in them, at noon', [MON, 9, 36, 59], [MON, 12], true],
    ['read at their end, at noon', [MON, 9, 37], [MON, 12], false],
    ['...a second before the close', [MON, 9, 37], [MON, 15, 59, 59], false],
    ['read on Friday late in the evening, on Monday at noon', [FRI, 22, 10], [MON, 12], true],
    ['a half day: read before its open, a minute before its close at 13:00', [HALF, 9], [HALF, 12, 59], true],
    ['...read after its first minutes', [HALF, 9, 37], [HALF, 12, 59], false],
    ['a day without a session: read on New Year\'s Eve, on New Year\'s Day', [EVE, 22, 10], [NEW_YEAR, 11], false],
    ['...on the Saturday after it', [EVE, 22, 10], [NEXT_SAT, 11], false],
    ['...on the Monday before the open', [EVE, 22, 10], [NEXT_MON, 9, 29, 59], false],
    ['...and at it', [EVE, 22, 10], [NEXT_MON, 9, 30], true],
  ])('%s', (_, read, at, want) => {
    for (const ahead of [false, true]) expect(answeredDayBehind(et(...read), et(...at), { ...o, ahead }), `ahead ${ahead}`).toBe(want)
    expect(answeredDayBehind(et(...read), et(...at), { ...o, openMs: 0 }), 'CONTROL: without it').toBe(false)
  })
})

describe('AD7 ...and after those first minutes one is good for five minutes, until the close (barStore/indexFeed dayGoodMs)', () => {
  const before = { settleMs: 45 * 60_000, againMs: [190 * 60_000, 370 * 60_000], openMs: 7 * 60_000 }, o = { ...before, goodMs: 5 * 60_000 }
  it.each([
    // [read, looked at, behind]
    ['read at 09:50, five minutes later', [MON, 9, 50], [MON, 9, 55], false],
    ['...and a second more', [MON, 9, 50], [MON, 9, 55, 1], true],
    ['...at 14:00', [MON, 9, 50], [MON, 14], true],
    ['read at 13:57, at 14:00', [MON, 13, 57], [MON, 14], false],
    ['read as the first minutes end, five minutes later', [MON, 9, 37], [MON, 9, 42], false],
    ['...and a second more', [MON, 9, 37], [MON, 9, 42, 1], true],
    ['read at 15:54, a second before the close', [MON, 15, 54], [MON, 15, 59, 59], true],
    ['...at 15:55', [MON, 15, 55], [MON, 15, 59, 59], false],
    ['a half day, read at 12:00, a second before its close at 13:00', [HALF, 12], [HALF, 12, 59, 59], true],
    ['a half day, read 45 minutes after its close, at 15:00', [HALF, 13, 45], [HALF, 15], false],
  ])('%s', (_, read, at, want) => {
    for (const ahead of [false, true]) expect(answeredDayBehind(et(...read), et(...at), { ...o, ahead }), `ahead ${ahead}`).toBe(want)
    expect(answeredDayBehind(et(...read), et(...at), before), 'CONTROL: without it').toBe(false)
  })
  it('it changes nothing before the open, in the first minutes, after the close and on a day without a session, for an answer of any age', () => {
    let more = 0, same = 0
    for (let at = et(FRI, 9); at < et(FRI, 9) + 10 * 86_400_000; at += 7 * 60_000) for (const age of [0, 60_000, 120_000, 299_000, 301_000, 3_600_000, 20 * 3_600_000]) {
      const was = answeredDayBehind(at - age, at, before), is = answeredDayBehind(at - age, at, o)
      if (was === is) { same++; continue }
      more++
      expect([is, age > 300_000, inRegularSession(at), inRegularSession(at - 7 * 60_000)], `${new Date(at).toISOString()}, ${age / 1000} s old`).toEqual([true, true, true, true])
    }
    expect([more > 300, same > 3000], `NON-VACUITY: ${more} asked now, ${same} as before`).toEqual([true, true])
  })
  it('a press every ten seconds: five questions in the first minutes, one at their end, and then never two within five minutes', () => {
    const asked = []
    for (let at = et(MON, 9, 29), read = et(MON, 9); at < et(MON, 16); at += 10_000) if (answeredDayBehind(read, at, o)) { asked.push((at - et(MON, 9, 30)) / 1000); read = at }
    const later = asked.filter((s) => s >= 420)
    expect([asked.length - later.length, later[0], later.length]).toEqual([5, 420, 75])
    expect([...new Set(later.slice(1).map((s, i) => s - later[i]))], 'seconds between two').toEqual([310])
  })
})

describe('AD3 one answer is enough, and an unknown time is not questioned', () => {
  it('a press a minute from Friday 15:50 to Monday\'s open asks four times, the last at 16:05', () => {
    const asked = []
    for (let at = et(FRI, 15, 50), read = at; at < et(MON, 9, 30); at += 60_000) if (answeredDayBehind(read, at)) { asked.push(new Date(at - 5 * 3_600_000).toISOString().slice(0, 16)); read = at }
    expect(asked).toEqual(['16:00', '16:02', '16:04', '16:05'].map((x) => `${FRI}T${x}`))
  })
  it('at every minute of ten days an answer of that very moment is not behind', () => {
    let session = 0
    for (let t = et(FRI, 9); t < et(FRI, 9) + 10 * 86_400_000; t += 60_000) {
      if (inRegularSession(t)) session++
      expect(answeredDayBehind(t, t), new Date(t).toISOString()).toBe(false)
    }
    expect(session, 'NON-VACUITY: sessions were walked').toBeGreaterThan(1500)
  })
  it('no time of the answer, or no clock: no', () => {
    for (const x of [null, undefined, NaN]) expect([answeredDayBehind(x, et(FRI, 17)), answeredDayBehind(x, et(FRI, 16, 2)), answeredDayBehind(et(FRI, 15), x)], String(x)).toEqual([false, false, false])
  })
})
