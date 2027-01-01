// (2027-01-01, `uct.press.dateSwap`) ARE A TYPED DATE'S CANDLES ON THE PAGE (chart/dateSwap.js)? The hidden chart is given the date
// only then. Counted on the key the chart reads there (an intraday chart: the window ending at the date), to the last candle at or
// before the day; a history with nothing older to come is enough however short; no candle at or before the day never is.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('./barStoreSwitch', () => ({ BARSTORE: true }))
const S = vi.hoisted(() => ({ pending: false, gone: false, answered: 0 }))
vi.mock('../../data/barStore/prefetch', async (orig) => ({ ...(await orig()), deepPending: () => S.pending, deepUnavailable: () => S.gone, heldRows: () => S.answered }))
const { dateBarsIn, whenDateBarsIn, rowsThrough, DATE_BARS_GIVE_UP_MS } = await import('./dateSwap')
const { __setDoubleBufferBarsSourceForTests, __setDoubleBufferStoreForTests } = await import('./useDoubleBuffer')
const { rowsLeftOfDate } = await import('./paintLog')

const DAY = 86400
const T0 = Date.parse('2010-01-04T00:00:00Z') / 1000
const days = (n) => Array.from({ length: n }, (_, i) => ({ t: T0 + i * DAY }))
const iso = (i) => new Date((T0 + i * DAY) * 1000).toISOString().slice(0, 10)
let held, asked
const ask = (i, over = {}) => dateBarsIn({ sym: 'AAA', tf: 'D', key: `${iso(i)}|50`, ...over })
const NEED = rowsLeftOfDate(50)

beforeEach(() => {
  held = null; asked = []; S.pending = true; S.gone = false; S.answered = 0
  __setDoubleBufferStoreForTests(true)
  __setDoubleBufferBarsSourceForTests((k, r) => { asked.push([k, r.anchor]); return held })
})
afterEach(() => { __setDoubleBufferBarsSourceForTests(null); __setDoubleBufferStoreForTests(null); vi.useRealTimers() })

describe('dateBarsIn', () => {
  it('the view and its lookback before the date, older rows still due', () => {
    held = days(NEED + 500)
    expect([ask(NEED - 1), ask(NEED - 2)]).toEqual([true, false])
  })
  it('a shorter history with nothing older to come; one that failed is not that', () => {
    held = days(40)
    expect(ask(30)).toBe(false)
    S.pending = false
    expect(ask(30)).toBe(true)
    S.gone = true
    expect(ask(30)).toBe(false)
  })
  it('no candle at or before the day: never, whatever the history says', () => {
    held = days(40); S.pending = false
    expect([dateBarsIn({ sym: 'AAA', tf: 'D', key: '2009-12-31|50' }), ask(0)]).toEqual([false, true])
  })
  it('an intraday chart is asked on the window ending at the date, and is whole once the server answered it', () => {
    held = [{ t: T0 + 3600 }]
    expect(ask(0, { tf: '5' })).toBe(false)
    S.answered = 1
    expect(ask(0, { tf: '5' })).toBe(true)
    expect(asked[0][0]).toMatch(/@to=\d+/)
  })
  it('nothing held, no such key, a custom timeframe: no', () => {
    S.pending = false; S.answered = 1
    expect(ask(3)).toBe(false)
    held = days(40)
    expect([ask(3, { key: null }), ask(3, { key: `${iso(3)}|0` }), ask(3, { tf: '240' }), ask(3, { sym: '' })]).toEqual([false, false, false, false])
  })
  it('rowsThrough: the day\'s end in UTC, for dated and timed candles', () => {
    expect(['2010-01-03', '2010-01-04', '2010-01-06', '2011-01-01'].map((d) => rowsThrough(days(5), d))).toEqual([0, 1, 3, 5])
    expect(rowsThrough([{ t: '2010-01-04' }, { t: '2010-01-08' }], '2010-01-07')).toBe(1)
    expect(rowsThrough([{ t: T0 + DAY - 1 }, { t: T0 + DAY }], '2010-01-04')).toBe(1)
    expect([rowsThrough(null, '2010-01-04'), rowsThrough(days(2), 'x')]).toEqual([0, 0])
  })
})

describe('whenDateBarsIn', () => {
  it('once, when they land; never after the cancel; not for ever', async () => {
    vi.useFakeTimers()
    S.pending = false
    const got = []
    const a = { sym: 'AAA', tf: 'D', key: `${iso(3)}|50` }
    const off = whenDateBarsIn(a, (x) => got.push(x))
    await vi.advanceTimersByTimeAsync(500)
    expect(got).toEqual([])
    held = days(40)
    await vi.advanceTimersByTimeAsync(60)
    expect(got).toEqual([a])
    await vi.advanceTimersByTimeAsync(500)
    expect(got, 'once').toHaveLength(1)
    off()
    held = null
    whenDateBarsIn(a, () => got.push('cancelled'))()
    whenDateBarsIn(a, () => got.push('late'))
    await vi.advanceTimersByTimeAsync(DATE_BARS_GIVE_UP_MS + 500)
    held = days(40)
    await vi.advanceTimersByTimeAsync(500)
    expect(got).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each([['before the keystroke\'s paint', 0], ['while it looks', 300]])('cancelled %s: candles that land afterwards, well inside the wait, call nothing', async (_n, ms) => {
    vi.useFakeTimers()
    S.pending = false
    const got = []
    const a = { sym: 'AAA', tf: 'D', key: `${iso(3)}|50` }
    const off = whenDateBarsIn(a, () => got.push('cancelled'))
    whenDateBarsIn(a, () => got.push('kept'))
    await vi.advanceTimersByTimeAsync(ms)
    off()
    held = days(40)
    await vi.advanceTimersByTimeAsync(500)
    expect(got, 'NON-VACUITY: the one not cancelled is told').toEqual(['kept'])
  })
})
