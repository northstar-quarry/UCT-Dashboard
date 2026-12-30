// THE RULE FOR A DAILY CHART OF A TICKER THAT HAS NOT TRADED TODAY (quietDaily.js; 2026-12-29), pure.
//   R1 what the price row says, case by case; a marked row (`market_closed`) is its own word, never "no trade today"
//   R2 what the today pack says: only a loaded pack of today speaks
//   R3 the verdict: the word needs to be of today and fresh, the copy to end at the previous session; a witness that saw a trade
//      ends it; the word alone never says "two"
//   R5 a copy that ends earlier: only when the build named it whole through the previous session, that day and no other; the word and a
//      second witness are asked all the same
//   R4 the record and the server's answer: false for D when the answer holds the day, for W / M when the newest candle differs; a
//      live tick is never read as the answer
import { describe, it, expect } from 'vitest'
import { priceSays, packSays, quietVerdict, quietRecord, noteQuietAnswer, wholeToPrev } from './quietDaily'

const NOW = Date.UTC(2026, 11, 10, 16, 0)            // Thu 2026-12-10 11:00 ET
const sec = (y, m, d) => Date.UTC(y, m - 1, d) / 1000
const own = { price: 10, day_open: 9.9, fetched_at_ms: NOW - 5000 }

describe('priceSays', () => {
  it.each([
    ['a day of its own, just read', own, null, 'open'],
    ['no open, just read', { ...own, day_open: null }, null, 'no-open'],
    ['the last session’s row', { ...own, market_closed: true, session_close_at: Date.UTC(2026, 11, 9, 21) / 1000 }, null, 'closed'],
    ['the last session’s row, its close not dated', { ...own, market_closed: true, session_close_at: null }, null, 'closed'],
    ['a marked row of a session that closed today', { ...own, market_closed: true, session_close_at: NOW / 1000 }, null, 'open'],
    ['read three minutes ago', { ...own, fetched_at_ms: NOW - 180_000 }, null, 'old'],
    ['kept from yesterday', { ...own, fetched_at_ms: NOW - 86_400_000 }, null, 'old'],
    ['no read time', { ...own, fetched_at_ms: undefined }, null, 'old'],
    ['no row', undefined, null, 'none'],
    ['no row, and the last answer left it out', undefined, NOW - 3000, 'left-out'],
    ['an old row, and the last answer left it out', { ...own, fetched_at_ms: NOW - 180_000 }, NOW - 3000, 'left-out'],
    ['left out three minutes ago', undefined, NOW - 180_000, 'none'],
    ['a row read after it was left out', own, NOW - 8000, 'open'],
  ])('R1 %s', (_n, row, leftOutAt, says) => { expect(priceSays(row, leftOutAt, NOW)).toBe(says) })
})

describe('packSays', () => {
  it.each([
    ['holds the ticker', { usable: true, date: '2026-12-10', bar: { o: 1 } }, 'has'],
    ['loaded, without it', { usable: true, date: '2026-12-10', bar: null }, 'lacks'],
    ['of another day', { usable: true, date: '2026-12-09', bar: null }, 'none'],
    ['too old or not loaded', { usable: false, date: '2026-12-10', bar: null }, 'none'],
    ['nothing known', undefined, 'none'],
  ])('R2 %s', (_n, pack, says) => { expect(packSays(pack, NOW)).toBe(says) })
})

describe('quietVerdict', () => {
  const base = { word: '2026-12-10', through: NOW / 1000 - 60, tf: 'D', last: '2026-12-09', price: 'closed', pack: 'lacks', nowMs: NOW }
  const v = (over = {}) => quietVerdict({ ...base, ...over })
  it('R3 the word and the pack without the ticker: both rules; the word with a marked row alone: only the word', () => {
    expect(v()).toEqual({ word: true, two: true })
    expect(v({ pack: 'none' }), 'a marked row is no witness').toEqual({ word: true, two: false })
    for (const price of ['none', 'old', 'left-out']) expect(v({ pack: 'none', price }), price).toEqual({ word: true, two: false })
    expect(v({ pack: 'none', price: 'no-open' })).toEqual({ word: true, two: true })
  })
  it.each([
    ['no word', { word: null }], ['a word of yesterday', { word: '2026-12-09' }], ['three minutes old', { through: NOW / 1000 - 180 }],
    ['no stamp', { through: null }], ['a copy that lacks the previous session', { last: '2026-12-08' }],
    ['a price row with today’s open', { price: 'open' }], ['the pack holds the ticker', { pack: 'has' }],
  ])('R3 %s: neither', (_n, over) => { expect(v(over)).toEqual({ word: false, two: false }) })
  it('R5 a copy that ends before the previous session', () => {
    const old = { last: '2026-12-02' }
    expect(v({ ...old, whole: '2026-12-09' })).toEqual({ word: true, two: true })
    expect(v({ ...old, whole: null })).toEqual({ word: false, two: false })
    for (const whole of ['2026-12-08', '2026-12-10']) expect(v({ ...old, whole }), whole).toEqual({ word: false, two: false })
    expect(v({ ...old, whole: '2026-12-09', pack: 'none' }), 'the word alone, as ever').toEqual({ word: true, two: false })
    for (const over of [{ word: null }, { price: 'open' }, { pack: 'has' }, { through: NOW / 1000 - 180 }]) {
      expect(v({ ...old, whole: '2026-12-09', ...over }), JSON.stringify(over)).toEqual({ word: false, two: false })
    }
  })
  it('R5 the build’s word, read off the entry', () => {
    const entry = (over = {}) => ({ tf: 'D', bars: [{ t: sec(2026, 12, 2) }], developing: null, restSeen: false, deviceRows: true, deviceThrough: NOW / 1000 - 60, deviceDayOk: '2026-12-09', ...over })
    expect(wholeToPrev(entry(), NOW)).toBe('2026-12-09')
    expect(wholeToPrev(entry(), NOW + 7 * 3600e3), 'after the close, until the next build').toBe('2026-12-09')
    expect(wholeToPrev(entry({ deviceDayOk: '2026-12-04', bars: [{ t: sec(2026, 12, 1) }] }), Date.UTC(2026, 11, 7, 16)), 'a Monday: the Friday').toBe('2026-12-04')
    for (const over of [{ deviceDayOk: null }, { deviceDayOk: '2026-12-08' }, { restSeen: true }, { developing: { t: sec(2026, 12, 10) } }, { deviceRows: false }]) {
      expect(wholeToPrev(entry(over), NOW), JSON.stringify(over)).toBe(null)
    }
    expect(wholeToPrev(null, NOW)).toBe(null)
  })
  it('R3 W / M: the copy’s newest label is not a day to check', () => {
    expect(v({ tf: 'W', last: '2026-12-11' })).toEqual({ word: true, two: true })
  })
})

describe('the record', () => {
  const bar = (t, c = 10, src = 'rest') => ({ t, o: 9, h: 11, l: 8, c, v: 100, src })
  const rec = (tf, last) => quietRecord({ s: { bars: [bar(last, 10, 'local')], source: 'device' }, tf, word: '2026-12-10', through: NOW / 1000 - 60, price: 'none', pack: 'lacks', nowMs: NOW })
  it('R4 D: false only when the answer holds the day', () => {
    const q = rec('D', sec(2026, 12, 9))
    expect(q).toMatchObject({ day: '2026-12-10', word: '2026-12-10', age: 60, price: 'none', pack: 'lacks', last: '2026-12-09', byWord: true, byTwo: true, mode: 'off', src: 'device', wrong: null, answer: null })
    expect(noteQuietAnswer(q, { restSeen: false, bars: [bar(sec(2026, 12, 9))] }, 'D', NOW + 300), 'no answer yet').toBe(false)
    expect(noteQuietAnswer(q, { restSeen: true, bars: [bar(sec(2026, 12, 9))] }, 'D', NOW + 300)).toBe(true)
    expect([q.wrong, q.answer.last, q.answer.ms]).toEqual([false, '2026-12-09', 300])
    const p = rec('D', sec(2026, 12, 9))
    noteQuietAnswer(p, { restSeen: true, bars: [bar(sec(2026, 12, 9))], developing: bar(sec(2026, 12, 10), 12, 'server') }, 'D', NOW + 300)
    expect([p.wrong, p.answer.last]).toEqual([true, '2026-12-10'])
  })
  it('R4 a live tick beside the answer is not the answer', () => {
    const q = rec('D', sec(2026, 12, 9))
    noteQuietAnswer(q, { restSeen: true, bars: [bar(sec(2026, 12, 9))], developing: bar(sec(2026, 12, 10), 12, 'tick') }, 'D', NOW + 300)
    expect([q.wrong, q.answer.last]).toEqual([false, '2026-12-09'])
  })
  it('R4 W: false when the newest candle differs', () => {
    const same = rec('W', sec(2026, 12, 11)), other = rec('W', sec(2026, 12, 11))
    noteQuietAnswer(same, { restSeen: true, bars: [], developing: bar(sec(2026, 12, 11), 10, 'server') }, 'W', NOW + 300)
    noteQuietAnswer(other, { restSeen: true, bars: [], developing: bar(sec(2026, 12, 11), 10.5, 'server') }, 'W', NOW + 300)
    expect([same.wrong, other.wrong]).toEqual([false, true])
  })
})
