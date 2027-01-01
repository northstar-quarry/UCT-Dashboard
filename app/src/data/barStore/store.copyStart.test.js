// ⭐⭐ A SHORT D / W / M CHART WAITS FOR NO OLDER HISTORY WHERE THE DEVICE'S COPY SAYS THERE IS NONE (2026-12-30, the market-hours runs:
// BTA D shown after 1,693 ms, its every row answered after 36; NHP D after 667). The server's short answer filled the
// key first; it stated no `history_from`; the device's copy, marked as the WHOLE series, never joins an answered key, so its
// word was not read and the switch waited for an edge MISS that added nothing. Through the real store (registry, reducer,
// persist, network), a fake device and a fake server. Wed 2026-12-30 11:14 ET, in the session.
//   C1 (red first) the answer holds every row the server has and starts on the copy's first day: settled, the waiters woken, the history still out
//   C2 CONTROL the server has OLDER days than the copy: due, as before
//   C3 CONTROL the server's first day is LATER than the copy's: due, as before
//   C4 CONTROL a copy of an OLDER SESSION states nothing: due (last night's own copy counts all day: C1 in the session, C4b in the evening)
//   C5 CONTROL a copy not marked whole states nothing
//   C6 CONTROL an answer of as many rows as asked may have older ones behind it: due, and the device is not even asked
//   C7 CONTROL a part of an answer (`partial`, `filling`) is not every row
//   C8 nothing is hidden: a chart still asks its history, and an older row it holds still joins
//   C9 the switch off, and no device at all: as before, the device not asked
//   C10 an entry rebuilt, or put in doubt, while the copy was being read is judged as it is then; a copy that comes later is asked again
//   C11 weekly and monthly charts too   C12 a copy already in memory settles in the answer's own task: no read
//   C13 a read that fails, and a page that saw the device store's kill, state nothing   C14 D / W / M only
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { keyOf, ACTION } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'
import { fullBarsFor } from '../../utils/barsBackfill'
import { COPY_START_KEY, __resetCopyStartForTests } from './copyStartSwitch'
import { noteDeviceStoreStopped, __resetChartSpeedForTests } from '../../lib/chartSpeed'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const NOW = Date.UTC(2026, 11, 30, 16, 14)                 // Wed 2026-12-30 11:14 ET, the minute of the run
const EVENING = Date.UTC(2026, 11, 31, 2, 0)               // ...and 21:00 ET that day, before the night's packs
const unix = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 1000
const midnightAfter = (iso) => unix(iso) + 86400            // a pack's stamp: the end of its as-of day
const HOLIDAYS = new Set(['2026-09-07', '2026-11-26', '2026-12-25'])
/** the `n` sessions ending on `last` */
function sessions(n, last) {
  const out = []
  for (let t = unix(last); out.length < n; t -= 86400) {
    const iso = new Date(t * 1000).toISOString().slice(0, 10), wd = new Date(t * 1000).getUTCDay()
    if (wd && wd < 6 && !HOLIDAYS.has(iso)) out.push(iso)
  }
  return out.reverse()
}
const bar = (t, i = 0) => ({ t, o: 100, h: 102, l: 99, c: 100 + (i % 3), v: 10 + i })
const COPY = sessions(88, '2026-12-29')                      // BTA's shape: 88 sessions since its listing, the copy as of last night
const TODAY = '2026-12-30'
const LISTED = [...COPY, TODAY]

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers(); vi.setSystemTime(NOW); localStorage.clear(); localStorage.setItem('uct.barsHistory.bucket', '5'); __resetChartSpeedForTests(); __resetCopyStartForTests() })
afterEach(() => { vi.useRealTimers(); localStorage.clear(); __resetChartSpeedForTests(); __resetCopyStartForTests() })

/** the device's hit of a copy of these days */
const copyOf = (days, { through = midnightAfter('2026-12-29'), whole = true } = {}) => {
  const rows = days.map((d, i) => bar(unix(d), i))
  return { rows, n: rows.length, through, savedAt: through * 1000, formingT: null, lastT: rows.at(-1).t, wholeFrom: whole ? rows[0].t : null, of: {} }
}
/**
 * `days`: every row the server holds of NEWB. `extra`: what its answer says beside them. `copy`: the device's hit (null: none),
 * read in `readMs`, or held in memory with `peek`. `hist`: the deep history's rows once `history()` lets it answer.
 */
function boot({ tf = 'D', days = LISTED, extra = {}, copy = copyOf(COPY), readMs = 5, peek = false, device: noDevice, hist = null } = {}) {
  let letGo = null
  const history = new Promise((res) => { letGo = res })
  const request = vi.fn(async (url) => {
    if (url.startsWith('/api/bars-history/')) { await history; return { ticker: 'NEWB', tf, sealed: true, last_sealed: days.at(-2), bars: (hist || days.slice(0, -1)).map(bar) } }
    const n = Number(/[?&]bars=(\d+)/.exec(url)[1])
    await new Promise((res) => setTimeout(res, 30))
    return { ticker: 'NEWB', tf, bars: days.slice(-n).map(bar), contract: 1, cache_key: `b1:NEWB:${tf}:plain`, history_rev: 7, series_rev: 9, ...extra }
  })
  const device = noDevice === null ? null : {
    peek: vi.fn(() => (peek ? copy : null)),
    read: vi.fn((s, t) => new Promise((res, rej) => setTimeout(() => { if (copy instanceof Error) rej(copy); else res(s === 'NEWB' && t === tf ? copy : null) }, readMs))),
  }
  const store = createBarStore({ request, device, history: null, stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(),
    io: { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn() })
  const key = keyOf({ sym: 'NEWB', tf })
  store.registry.acquire(key)
  const asked = (re) => request.mock.calls.map(([u]) => u).filter((u) => re.test(u))
  return { store, device, request, key, bring: (hit) => { copy = hit }, letHistoryAnswer: () => letGo(), asked, first: () => store.peek(key)?.bars?.[0]?.t }
}
/** The press's own asks: the deep history primed for a waiting display, and the page of rows (a warm asks the same page). */
async function ask(w, { depth = 600, ms = 60 } = {}) {
  w.store.deepPrime(w.key, { priority: 'visible', want: true })
  w.store.network.fetchOnce(w.key, { priority: 'visible', depth })
  await vi.advanceTimersByTimeAsync(ms)
}
const answered = (w, rows) => { const s = w.store.peek(w.key); expect(s?.source, 'NON-VACUITY: the server filled the key').toBe('rest'); expect(s.bars.length, 'NON-VACUITY: the rows it gave').toBe(rows) }

describe('the device’s whole copy says where a short D / W / M chart starts', () => {
  it('C1 the same first day: nothing more is coming, with the history still out', async () => {
    const w = boot()
    const woke = vi.fn()
    w.store.network.subscribeSettled(w.key, woke)
    const joined = w.store.network.deepJoined(w.key, 4000)
    await ask(w)
    answered(w, 89)                                            // (the copy's 88 days and today)
    expect(w.asked(/bars-history/).length, 'NON-VACUITY: the history is out').toBe(1)
    expect(w.store.persist.deviceWhole(w.key), 'NON-VACUITY: the copy never joined, so its mark is not the entry’s').toBe(false)
    expect(w.store.deepPending(w.key), 'the switch still waits for a history that adds nothing').toBe(false)
    expect(woke, 'the waiting switch was not woken').toHaveBeenCalled()
    expect(await joined).toBe(true)
    // (settled: the next answer asks the device nothing)
    expect(w.device.read).toHaveBeenCalledTimes(1)
    w.store.network.fetchOnce(w.key, { priority: 'visible', depth: 600, full: true })
    await vi.advanceTimersByTimeAsync(60)
    expect(w.asked(/^\/api\/bars\//).length, 'NON-VACUITY: a second answer landed').toBe(2)
    expect(w.device.read).toHaveBeenCalledTimes(1)
  })

  it('C1b two answers while the copy is being read: one read', async () => {
    const w = boot({ readMs: 200 })
    await ask(w)
    w.store.network.fetchOnce(w.key, { priority: 'visible', depth: 600, full: true })
    await vi.advanceTimersByTimeAsync(60)
    expect(w.asked(/^\/api\/bars\//).length, 'NON-VACUITY: two answers landed').toBe(2)
    expect(w.store.deepPending(w.key), 'NON-VACUITY: the read is still out').toBe(true)
    await vi.advanceTimersByTimeAsync(200)
    expect(w.device.read).toHaveBeenCalledTimes(1)
    expect(w.store.deepPending(w.key)).toBe(false)
  })

  it('C2 CONTROL the server has older days: due', async () => {
    const w = boot({ days: [...sessions(12, '2026-08-20'), ...LISTED] })
    await ask(w)
    answered(w, 101)
    expect(w.first(), 'NON-VACUITY: it starts earlier than the copy').toBeLessThan(unix(COPY[0]))
    expect(w.device.read, 'NON-VACUITY: the copy was asked').toHaveBeenCalled()
    expect(w.store.deepPending(w.key)).toBe(true)
  })

  it('C3 CONTROL the server’s first day is later than the copy’s: due', async () => {
    const w = boot({ days: LISTED.slice(1) })
    await ask(w)
    answered(w, 88)
    expect(w.first()).toBe(unix(COPY[1]))
    expect(w.device.read, 'NON-VACUITY: the copy was asked').toHaveBeenCalled()
    expect(w.store.deepPending(w.key)).toBe(true)
  })

  it('C4 CONTROL a copy of an older session: due', async () => {
    const w = boot({ copy: copyOf(COPY.slice(0, -1), { through: midnightAfter('2026-12-28') }) })
    await ask(w)
    answered(w, 89)
    expect(w.first(), 'NON-VACUITY: the same first day').toBe(unix(COPY[0]))
    expect(w.device.read).toHaveBeenCalled()
    expect(w.store.deepPending(w.key)).toBe(true)
  })

  it('C4b last night’s copy counts until the day ends, the evening included', async () => {
    vi.setSystemTime(EVENING)
    const w = boot()
    await ask(w)
    expect(w.first()).toBe(unix(COPY[0]))
    expect(w.store.deepPending(w.key)).toBe(false)
  })

  it('C5 CONTROL a copy not marked whole: due', async () => {
    const w = boot({ copy: copyOf(COPY, { whole: false }) })
    await ask(w)
    answered(w, 89)
    expect(w.device.read).toHaveBeenCalled()
    expect(w.store.deepPending(w.key)).toBe(true)
  })

  it('C6 CONTROL as many rows as asked: older ones may exist, and the device is not asked', async () => {
    const old = sessions(900, TODAY)
    const w = boot({ days: old, copy: copyOf(old.slice(-600, -1)) })      // (a wrong copy: it starts on the very row the answer starts on)
    await ask(w)
    expect(w.asked(/^\/api\/bars\//), 'NON-VACUITY: 600 of the 900 were asked').toEqual([expect.stringContaining('bars=600')])
    answered(w, 600)
    expect(w.first()).toBe(unix(old.at(-600)))
    expect(w.device.read).not.toHaveBeenCalled()
    expect(w.store.deepPending(w.key)).toBe(true)
  })

  it.each([['partial'], ['filling']])('C7 CONTROL a part of an answer (%s): due', async (word) => {
    const w = boot({ extra: { [word]: true } })
    await ask(w, { ms: 40 })
    expect(w.first(), 'NON-VACUITY: its rows are held').toBe(unix(COPY[0]))
    expect(w.store.deepPending(w.key)).toBe(true)
  })

  it('C8 nothing is hidden: a chart asks its history all the same, and an older row joins', async () => {
    const older = sessions(5, '2026-08-20')
    const w = boot({ hist: [...older, ...COPY], readMs: 60 })    // the copy's word was wrong: the deep history holds five days more
    const off = w.store.subscribe(w.key, () => {}, { session: 'rth', priority: 'visible', depth: fullBarsFor('D') })
    await vi.advanceTimersByTimeAsync(150)
    answered(w, 89)
    expect(w.store.deepPending(w.key), 'NON-VACUITY: settled on the copy’s word').toBe(false)
    expect(w.asked(/bars-history/).length).toBe(1)
    w.letHistoryAnswer()
    await vi.advanceTimersByTimeAsync(80)
    expect(w.first()).toBe(unix(older[0]))
    off()
  })

  it('C9 the switch off: due, the device not asked for it', async () => {
    localStorage.setItem(COPY_START_KEY, '0'); __resetCopyStartForTests()
    const w = boot()
    await ask(w)
    answered(w, 89)
    expect(w.device.read).not.toHaveBeenCalled()
    expect(w.store.deepPending(w.key)).toBe(true)
  })

  it('C9b CONTROL no device source: due, and no error', async () => {
    const w = boot({ device: null })
    await ask(w)
    answered(w, 89)
    expect(w.store.deepPending(w.key)).toBe(true)
  })

  it('C10 CONTROL an entry rebuilt while the copy was read is not settled by it', async () => {
    const w = boot({ readMs: 200 })
    await ask(w)
    answered(w, 89)
    const s = w.store.peek(w.key)
    w.store.registry.dispatch(w.key, { key: w.key, gen: s.gen, type: ACTION.REST_FULL, payload: { ticker: 'NEWB', tf: 'D', cache_key: 'another', history_rev: 8, bars: LISTED.slice(-30).map(bar) } })
    expect(w.first(), 'NON-VACUITY: it starts later now').toBeGreaterThan(unix(COPY[0]))
    await vi.advanceTimersByTimeAsync(300)
    expect(w.store.deepPending(w.key)).toBe(true)
  })

  it('C10b CONTROL nor one whose rows were put in doubt meanwhile (a newer history): its next full answer is judged', async () => {
    const w = boot({ readMs: 200 })
    await ask(w)
    answered(w, 89)
    w.store.registry.dispatch(w.key, { type: ACTION.SCROLL_BACK, key: w.key, gen: w.store.peek(w.key).gen, payload: { ticker: 'NEWB', bars: [], history_rev: 8 } })
    answered(w, 89)
    expect(w.store.peek(w.key).needsFull, 'NON-VACUITY: the same rows, a full answer due').toBe(true)
    await vi.advanceTimersByTimeAsync(170)
    expect(w.device.read, 'NON-VACUITY: the copy has spoken').toHaveBeenCalledTimes(1)
    expect(w.store.deepPending(w.key)).toBe(true)
  })

  it('C10c a copy that comes later (the night’s pack, still loading at the first answer) is asked at the next answer', async () => {
    const w = boot({ copy: null })
    await ask(w)
    answered(w, 89)
    expect(w.device.read, 'NON-VACUITY: the device was asked and held none').toHaveBeenCalledTimes(1)
    expect(w.store.deepPending(w.key)).toBe(true)
    w.bring(copyOf(COPY))
    w.store.network.fetchOnce(w.key, { priority: 'visible', depth: 600, full: true })
    await vi.advanceTimersByTimeAsync(60)
    expect(w.device.read).toHaveBeenCalledTimes(2)
    expect(w.store.deepPending(w.key)).toBe(false)
  })

  it.each([['W', 7], ['M', 0]])('C11 a %s chart: the same', async (tf, step) => {
    const labels = Array.from({ length: 20 }, (_, i) => (step ? new Date(Date.UTC(2027, 0, 1) - (19 - i) * 7 * 864e5) : new Date(Date.UTC(2026, 11 - (19 - i), 1))).toISOString().slice(0, 10))
    const same = boot({ tf, days: labels, copy: copyOf(labels) })
    await ask(same)
    expect(same.first()).toBe(unix(labels[0]))
    expect(same.store.deepPending(same.key)).toBe(false)
    const older = boot({ tf, days: labels, copy: copyOf(labels.slice(1)) })
    await ask(older)
    expect(older.store.deepPending(older.key), 'the server holds an older one').toBe(true)
  })

  it('C12 a copy already in memory: settled in the answer’s own task, nothing read', async () => {
    const w = boot({ peek: true })
    await ask(w, { ms: 31 })
    answered(w, 89)
    expect(w.store.deepPending(w.key)).toBe(false)
    expect(w.device.read).not.toHaveBeenCalled()
  })

  it('C13 a read that fails states nothing, is counted and is asked again; nor does a copy once this page saw the device store’s kill', async () => {
    const w = boot({ copy: new Error('worker gone') })
    await ask(w)
    answered(w, 89)
    expect(w.store.deepPending(w.key)).toBe(true)
    expect(w.store.persist.wholeStartFailures(), 'a failed read must not read like a device that holds no whole copy').toBe(1)
    const next = async () => { w.store.network.fetchOnce(w.key, { priority: 'visible', depth: 600, full: true }); await vi.advanceTimersByTimeAsync(60) }
    w.bring(null)
    await next()
    expect(w.device.read, 'the next answer asks the device again').toHaveBeenCalledTimes(2)
    expect(w.store.persist.wholeStartFailures(), 'a device that holds none has not failed').toBe(1)
    // (a word that is refused leaves no key behind that is never asked again)
    const word = vi.spyOn(w.store.persist, 'wholeStart').mockRejectedValue(new Error('gone'))
    await next()
    await next()
    expect(word).toHaveBeenCalledTimes(2)
    word.mockRestore()
    w.bring(copyOf(COPY))
    await next()
    expect(w.store.deepPending(w.key)).toBe(false)
    const killed = boot({ peek: true })
    expect(killed.store.persist.wholeStart(killed.key), 'NON-VACUITY: the copy states it').toBe(unix(COPY[0]))
    const reading = boot({ readMs: 50 })
    const late = reading.store.persist.wholeStart(reading.key)
    await vi.advanceTimersByTimeAsync(10)
    noteDeviceStoreStopped()
    await vi.advanceTimersByTimeAsync(60)
    expect(await late, 'the kill came while the copy was being read').toBe(null)
    expect(killed.store.persist.wholeStart(killed.key)).toBe(null)
    expect(reading.store.persist.wholeStart(reading.key)).toBe(null)
    expect(reading.device.read, 'the device was asked after the kill').toHaveBeenCalledTimes(1)
    await ask(killed)
    answered(killed, 89)
    expect(killed.store.deepPending(killed.key)).toBe(true)
  })

  it('C14 an intraday chart and a dated window have no such start: nothing is read', () => {
    const w = boot({ peek: true })
    expect(w.store.persist.wholeStart(keyOf({ sym: 'NEWB', tf: '5' }))).toBe(null)
    expect(w.store.persist.wholeStart(keyOf({ sym: 'NEWB', tf: 'D', window: { to: unix('2026-12-01') } }))).toBe(null)
    expect(w.store.persist.wholeStart('')).toBe(null)
    expect(w.device.peek).not.toHaveBeenCalled()
  })
})
