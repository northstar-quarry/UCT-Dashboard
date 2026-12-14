// @vitest-environment node
// W / M FROM THE DEVICE DURING THE REGULAR SESSION (2026-12-14): live.js `noDayRow`, engine.js, resample.periodKnown.
// THE SERVER'S RULE, matched here by an independent rewrite of it (no device helper is used to compute the expectation):
//   - its daily row for today IS the whole-market snapshot's `day`, per ticker (bars_live_store.daily_rows_from_snapshot:
//     o/h/l/c at the store's 4 dp grain, v an int), and a ticker whose `day` is still zero (no regular-session print yet)
//     gets NO row; the same rows ride the minute frames' DAILY section (minute_frame_publisher.snapshot_daily_rows);
//   - mid-session its W / M are that stored daily resampled (bars_fetch._wm_overlay from the live daily, `covered(t, "D")`:
//     seen and contiguous, the newest bar before today the previous session): periods keyed by _wm_key_of (the ISO week's
//     Friday, the month's 1st), open the first day's, high / low the extremes, close the last day's, volume the sum.
// So a symbol with no row today has W / M of the days through the previous session, and the device may paint them once
// the server's own daily set (the frames, `dailyOk`) says it has no row AND the device's minutes agree. A symbol WITH a
// row gets today's row from the frames as before (live.js), and W / M include it.
//   S1 Monday mid-session, no print: the weeks end with last week's (not forming); December forms
//   S2 Wednesday mid-session, no print: the week is Monday + Tuesday, forming
//   S3 the 1st of a month mid-session, no print: no bar for the new month; a Monday 1st has no new week either
//   S4 a symbol that printed: today's server row from the frames, W / M field by field with it
//   S5 the pack door (composeServed): the pack's rows, then the as-of period from the D copy, the server's answer
//   S6 through the engine: the D copy carries the word, W / M equal the server's; with a gap the engine says nothing
//   G  the cases that MUST still refuse: a regular-session gap, a print not in the set yet, untrusted rows, before the
//      open's minute, a stale word, a word for another day, a hole in the copy, a stale-marked minute series
import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import { composeServed, deriveServed, periodKnown, NO_DAY_ROW_FRESH_S } from './resample'
import { createLiveOverlay } from './live'
import { createDeviceEngine } from './engine'
import { memoryIO } from './io'
import { seedPackOf } from './testing/fixtures'
import { sessionISO, prevSessionISO } from './sessions'

const DAY = 86400
const dayUnix = (s) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / 1000
const iso = (t) => new Date(t * 1000).toISOString().slice(0, 10)
/** ET wall clock → epoch ms (`off`: 5 in EST, 4 in EDT). */
const et = (d, hh, mm = 0, off = 5) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10), hh + off, mm)

/** Every session from `first` to `last` as stored daily rows, prices on the 4 dp grain, that move bar to bar. */
function historyRows(first, last) {
  const out = []
  for (let x = dayUnix(first), i = 0; x <= dayUnix(last); x += DAY) {
    if (!sessionISO(iso(x))) continue
    const base = 100 + 7 * Math.sin(i / 3) + i * 0.05
    const o = Math.round(base * 1e4) / 1e4
    const c = Math.round((base + 1.5 * Math.cos(i)) * 1e4) / 1e4
    out.push({ day: iso(x), o, h: Math.max(o, c) + 0.75 + (i % 4), l: Math.min(o, c) - 0.5 - (i % 3), c, v: 1_000_000 + i * 1_337 })
    i++
  }
  return out
}

// ── THE SERVER, rewritten ──────────────────────────────────────────────────────────────────────────────────────────────
/** bars_fetch._px: round(x, 4). */
const px = (x) => Math.round(Number(x) * 1e4) / 1e4
/** bars_live_store.daily_rows_from_snapshot: {ticker: row} for today from the snapshot's `day`; no row while any of
 *  o / h / l / c is <= 0 (no regular-session print yet). */
function serverTodayRows(snapshot, today) {
  const out = {}
  for (const t of snapshot) {
    const d = t.day || {}
    const [o, h, l, c] = ['o', 'h', 'l', 'c'].map((k) => px(Number(d[k] || 0)))
    if (!t.ticker || Math.min(o, h, l, c) <= 0) continue
    out[t.ticker] = { day: today, o, h, l, c, v: Math.trunc(Number(d.v || 0)) }
  }
  return out
}
/** The stored daily mid-session: the history through the previous session, then today's snapshot row if there is one. */
const serverDaily = (history, row) => (row ? [...history, row] : [...history])
/** _resample_weekly_iso / _resample_monthly_iso over the stored daily: [{k, o, h, l, c, v}]. */
function serverWm(rows, tf) {
  const keyOf = (s) => {
    if (tf === 'M') return `${s.slice(0, 8)}01`
    const t = dayUnix(s)
    const wd = new Date(t * 1000).getUTCDay() || 7
    return iso(t + (5 - wd) * DAY)
  }
  const out = []
  for (const r of rows) {
    const k = keyOf(r.day)
    const p = out[out.length - 1]
    if (p && p.k === k) { p.h = Math.max(p.h, r.h); p.l = Math.min(p.l, r.l); p.c = r.c; p.v += r.v } else out.push({ k, o: r.o, h: r.h, l: r.l, c: r.c, v: r.v })
  }
  return out
}

// ── THE DEVICE ─────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The frames as a device applied them up to `nowMs`'s last complete minute: the server's whole daily set (`rows`, the
 *  snapshot's), regular-session 1m prints (`prints`: {sym: [ET 'HH:MM', ...]}), an optional gap, and the trust. */
function overlayAt(day, nowMs, { snapshot = [], prints = {}, gap = null, dailyOk = true, staleMark = [], off = 5 } = {}) {
  const o = createLiveOverlay({})
  o.sink.reset({ day })
  const rows = Object.entries(serverTodayRows(snapshot, day)).map(([sym, r]) => ({ sym, o: r.o, h: r.h, l: r.l, c: r.c, v: r.v }))
  o.sink.daily({ day, full: true, rows })
  for (const [sym, list] of Object.entries(prints)) {
    for (const hm of list) {
      const t = et(day, +hm.slice(0, 2), +hm.slice(3, 5), off) / 1000
      o.sink.upsert(sym, '1', { t, o: 50, h: 50.5, l: 49.5, c: 50.25, v: 300 })
    }
  }
  for (const sym of staleMark) o.sink.stale(sym, '1')
  if (gap) o.sink.gap(gap)
  const minute = Math.floor(nowMs / 60000) - 1
  o.sink.frameDone({ day, minute, withAv: true, dailyOk })
  return o
}
/** The D copy the engine hands out: the pack's whole history, today's row if the overlay gives one, its `through` and word. */
function deviceDaily(history, add) {
  const rows = add?.cols ? [...history, { day: iso(add.cols.t[0]), o: add.cols.o[0], h: add.cols.h[0], l: add.cols.l[0], c: add.cols.c[0], v: add.cols.v[0] }] : history
  const n = rows.length
  const cols = { t: Float64Array.from(rows, (r) => dayUnix(r.day)) }
  for (const k of ['o', 'h', 'l', 'c', 'v']) cols[k] = Float64Array.from(rows, (r) => r[k])
  cols.whole = true
  cols.through = add ? add.through : dayUnix(rows[n - 1].day) + DAY
  if (add?.forming && add.cols) cols.forming = add.forming
  if (typeof add?.noDayRow === 'string' && !add.cols) cols.noDayRow = add.noDayRow
  return cols
}
const rowsOf = (c) => Array.from(c.t, (t, i) => ({ k: iso(t), o: c.o[i], h: c.h[i], l: c.l[i], c: c.c[i], v: c.v[i] }))

/** The device's W and M for `sym` at `nowMs` equal the server's, field by field; returns them. */
function expectServer({ today, nowMs, history, snapshot, sym, off = 5, ...more }) {
  const prev = prevSessionISO(today)
  const o = overlayAt(today, nowMs, { snapshot, off, ...more })
  const add = o.read(sym, 'D', prev)
  const d = deviceDaily(history, add)
  expect(periodKnown(d, nowMs)).toBe(true)
  const stored = serverDaily(history, serverTodayRows(snapshot, today)[sym])
  const out = {}
  for (const tf of ['W', 'M']) {
    const { cols, why } = deriveServed(d, tf, nowMs)
    expect(why).toBe('ok')
    expect(rowsOf(cols)).toEqual(serverWm(stored, tf))
    out[tf] = cols
  }
  return { ...out, d, add }
}

const QUIET = { ticker: 'QUIET', day: { o: 0, h: 0, l: 0, c: 0, v: 0 } }           // no regular-session print yet
const BUSY = { ticker: 'BUSY', day: { o: 51.12, h: 53.4, l: 50.01, c: 52.875, v: 1_234_567 } }

describe('S1 Monday mid-session, a symbol with no print yet', () => {
  const MON = '2026-12-14'
  const history = historyRows('2026-03-02', '2026-12-11')
  for (const [hh, mm] of [[9, 31], [11, 36], [15, 59], [16, 30]]) {
    it(`${hh}:${String(mm).padStart(2, '0')} ET: the server's W and M; the last week is Friday's, not forming; December forms`, () => {
      const nowMs = et(MON, hh, mm) + 20_000
      const { W, M, add } = expectServer({ today: MON, nowMs, history, snapshot: [QUIET, BUSY], sym: 'QUIET', prints: { BUSY: ['09:30', '10:00'] } })
      expect(add.noDayRow).toBe(MON)
      expect(add.cols).toBeNull()
      expect(iso(W.t[W.t.length - 1])).toBe('2026-12-11')
      expect(W.forming).toBeUndefined()
      expect(iso(M.t[M.t.length - 1])).toBe('2026-12-01')
      expect(M.forming).toBe('M')
    })
  }
  it('a pre-market print is in no bar (the server writes no row for it): still the server\'s answer', () => {
    const nowMs = et(MON, 10, 5) + 20_000
    const { W } = expectServer({ today: MON, nowMs, history, snapshot: [QUIET], sym: 'QUIET', prints: { QUIET: ['07:15', '08:59'] } })
    expect(iso(W.t[W.t.length - 1])).toBe('2026-12-11')
  })
})

describe('S2 Wednesday mid-session, no print yet', () => {
  it('12-09 13:05 ET: the week in progress is Monday + Tuesday, forming; the month forms', () => {
    const WED = '2026-12-09'
    const history = historyRows('2026-03-02', '2026-12-08')
    const nowMs = et(WED, 13, 5) + 15_000
    const { W, M } = expectServer({ today: WED, nowMs, history, snapshot: [QUIET, BUSY], sym: 'QUIET' })
    const k = W.t.length - 1
    const n = history.length
    expect(iso(W.t[k])).toBe('2026-12-11')
    expect([W.o[k], W.c[k], W.v[k]]).toEqual([history[n - 2].o, history[n - 1].c, history[n - 2].v + history[n - 1].v])
    expect(W.forming).toBe('W')
    expect(M.forming).toBe('M')
  })
})

describe('S3 the first day of a month mid-session, no print yet', () => {
  it('Tuesday 12-01 10:45 ET: November is the last month, complete; the week holds Monday 11-30 alone and forms', () => {
    const DAY1 = '2026-12-01'
    const history = historyRows('2026-03-02', '2026-11-30')
    const nowMs = et(DAY1, 10, 45) + 30_000
    const { W, M } = expectServer({ today: DAY1, nowMs, history, snapshot: [QUIET, BUSY], sym: 'QUIET' })
    expect(iso(M.t[M.t.length - 1])).toBe('2026-11-01')
    expect(M.forming).toBeUndefined()
    expect(iso(W.t[W.t.length - 1])).toBe('2026-12-04')
    expect(W.forming).toBe('W')
  })
  it('Monday 06-01 (EDT) 14:20 ET, a new week AND a new month: neither has a bar', () => {
    const DAY1 = '2026-06-01'
    const history = historyRows('2025-10-01', '2026-05-29')
    const nowMs = et(DAY1, 14, 20, 4) + 10_000
    const { W, M } = expectServer({ today: DAY1, nowMs, history, snapshot: [QUIET], sym: 'QUIET', off: 4 })
    expect(iso(M.t[M.t.length - 1])).toBe('2026-05-01')
    expect(M.forming).toBeUndefined()
    expect(iso(W.t[W.t.length - 1])).toBe('2026-05-29')
    expect(W.forming).toBeUndefined()
  })
})

describe('S4 a symbol that printed: today\'s row is the server\'s own, and W / M include it', () => {
  for (const [day, first, hh, off] of [['2026-12-14', '2026-03-02', 11, 5], ['2026-12-09', '2026-03-02', 14, 5], ['2026-12-01', '2026-03-02', 10, 5], ['2026-06-01', '2025-10-01', 12, 4]]) {
    it(`${day} ${hh}:00 ET: W and M equal the server's, the new period's bar built from today's row`, () => {
      const history = historyRows(first, prevSessionISO(day))
      const nowMs = et(day, hh, 0, off) + 12_000
      const { W, M, add } = expectServer({ today: day, nowMs, history, snapshot: [QUIET, BUSY], sym: 'BUSY', prints: { BUSY: ['09:30'] }, off })
      expect(add.noDayRow).toBeUndefined()
      expect(add.forming).toBe('D')
      expect(W.c[W.t.length - 1]).toBe(52.875)
      expect(M.c[M.t.length - 1]).toBe(52.875)
    })
  }
})

describe('S5 the pack door (composeServed), mid-session, no print yet', () => {
  for (const tf of ['W', 'M']) {
    it(`${tf}: the pack's rows before the as-of period, that period from the D copy: the server's answer`, () => {
      const WED = '2026-12-09'
      const prev = prevSessionISO(WED)
      const history = historyRows('2026-03-02', prev)
      const nowMs = et(WED, 11, 36) + 20_000
      const server = serverWm(serverDaily(history, null), tf)
      // the night's pack: the server's rows as of the previous session (the build's proof: ffseed.wm_full_window)
      const w = { t: Float64Array.from(server, (b) => dayUnix(b.k)), pack: true, whole: true, asof: prev, build: '20261209T0456Z',
        through: dayUnix(prev) + DAY }
      for (const k of ['o', 'h', 'l', 'c', 'v']) w[k] = Float64Array.from(server, (b) => b[k])
      const d = deviceDaily(history, overlayAt(WED, nowMs, { snapshot: [QUIET] }).read('QUIET', 'D', prev))
      const { cols, why } = composeServed(w, d, tf, nowMs)
      expect(why).toBe('ok')
      expect(rowsOf(cols)).toEqual(server)
      expect(cols.forming).toBe(tf)
      expect(cols.through).toBe(d.through)
      // without the word, the same D copy is refused (what every such symbol did before)
      const bare = { ...d }
      delete bare.noDayRow
      expect(composeServed(w, bare, tf, nowMs).why).toBe('wm-period')
    })
  }
})

describe('S6 through the engine', () => {
  it('the D copy carries the word and its `through`; W / M equal the server\'s; a regular-session gap takes the word away', async () => {
    const WED = '2026-12-09'
    const prev = prevSessionISO(WED)
    const history = historyRows('2026-03-02', prev)
    const seed = history.map((r) => ({ t: dayUnix(r.day), o: r.o, h: r.h, l: r.l, c: r.c, v: r.v }))
    const pack = seedPackOf({ QUIET: seed, BUSY: seed }, { tf: 'D', asof: prev, build: 'b1', whole: { partial: [] } })
    const nowMs = et(WED, 11, 36) + 20_000
    const eng = createDeviceEngine({ io: memoryIO(), fetchFn: async () => new Response(pack), now: () => nowMs })
    await eng.ingest({ tf: 'D', url: 'D', bytes: pack.length, sha256: createHash('sha256').update(pack).digest('hex'), build: 'b1' })
    await eng.setSplits({ splits: { session: WED, symbols: {} } })
    eng.attachLive(overlayAt(WED, nowMs, { snapshot: [QUIET, BUSY], prints: { BUSY: ['09:30', '09:31'] } }))
    const d = eng.read('QUIET', 'D')
    expect(eng.why('QUIET', 'D')).toBe('ok')
    expect(d.noDayRow).toBe(WED)
    expect(d.whole).toBe(true)
    expect(iso(d.t[d.t.length - 1])).toBe(prev)
    expect(d.through).toBe((Math.floor(nowMs / 60000)) * 60)
    for (const tf of ['W', 'M']) expect(rowsOf(deriveServed(d, tf, nowMs).cols)).toEqual(serverWm(serverDaily(history, null), tf))
    const busy = eng.read('BUSY', 'D')
    expect(busy.noDayRow).toBeUndefined()
    for (const tf of ['W', 'M']) {
      expect(rowsOf(deriveServed(busy, tf, nowMs).cols)).toEqual(serverWm(serverDaily(history, serverTodayRows([BUSY], WED).BUSY), tf))
    }
    // a gap in the regular session: no word, and W / M wait for the server again
    const m = Math.floor(et(WED, 10, 0) / 60000)
    eng.attachLive(overlayAt(WED, nowMs, { snapshot: [QUIET, BUSY], gap: { fromMinute: m, toMinute: m + 2 } }))
    const g = eng.read('QUIET', 'D')
    expect(g.noDayRow).toBeUndefined()
    expect(deriveServed(g, 'W', nowMs).why).toBe('wm-period')
  })
})

describe('G the cases that must still refuse', () => {
  const WED = '2026-12-09'
  const prev = prevSessionISO(WED)
  const history = historyRows('2026-03-02', prev)
  const nowMs = et(WED, 11, 36) + 20_000
  const verdict = (opts, at = nowMs, hist = history) => {
    const add = overlayAt(WED, at, { snapshot: [QUIET, BUSY], ...opts }).read('QUIET', 'D', prev)
    const d = deviceDaily(hist, add)
    return { add, d, known: periodKnown(d, at), W: deriveServed(d, 'W', at).why, M: deriveServed(d, 'M', at).why }
  }
  it('the control: the same day, nothing wrong, is known', () => {
    expect(verdict({})).toMatchObject({ known: true, W: 'ok', M: 'ok' })
  })
  it('a gap in the regular session (the minutes cannot say it did not print)', () => {
    const m = Math.floor(et(WED, 10, 0) / 60000)
    const v = verdict({ gap: { fromMinute: m, toMinute: m } })
    expect(v.add?.noDayRow).toBeUndefined()
    expect(v).toMatchObject({ known: false, W: 'wm-period', M: 'wm-period' })
  })
  it('a regular-session print the set has no row for yet (the next snapshot poll writes one)', () => {
    const v = verdict({ prints: { QUIET: ['11:20'] } })
    expect(v.add?.noDayRow).toBeUndefined()
    expect(v).toMatchObject({ known: false, W: 'wm-period' })
  })
  it('a minute series marked stale', () => {
    expect(verdict({ staleMark: ['QUIET'] })).toMatchObject({ known: false, W: 'wm-period' })
  })
  it('rows the consumer does not vouch for (dailyOk false)', () => {
    const v = verdict({ dailyOk: false })
    expect(v.add?.noDayRow).toBeUndefined()
    expect(v.known).toBe(false)
  })
  it('before the minute of the open is applied (09:30 ET, the last complete minute 09:29)', () => {
    const at = et(WED, 9, 30) + 30_000
    const v = verdict({}, at)
    expect(v.add?.noDayRow).toBeUndefined()
    expect(v).toMatchObject({ known: false, W: 'wm-period' })
  })
  it(`a word older than NO_DAY_ROW_FRESH_S (${NO_DAY_ROW_FRESH_S} s): the symbol may have printed since`, () => {
    const { d } = verdict({})
    expect(periodKnown(d, (d.through + NO_DAY_ROW_FRESH_S) * 1000)).toBe(true)
    expect(periodKnown(d, (d.through + NO_DAY_ROW_FRESH_S + 1) * 1000)).toBe(false)
    expect(deriveServed(d, 'W', (d.through + 600) * 1000).why).toBe('wm-period')
  })
  it('a word for another day (yesterday\'s copy read this morning)', () => {
    const { d } = verdict({})
    expect(periodKnown({ ...d, noDayRow: prev }, nowMs)).toBe(false)
    expect(periodKnown(d, et('2026-12-10', 10, 0))).toBe(false)
  })
  it('a hole: the copy\'s last row is not the previous session (the server\'s daily is not contiguous, not covered)', () => {
    const v = verdict({}, nowMs, history.slice(0, -1))
    expect(v.add?.noDayRow).toBe(WED)
    expect(v).toMatchObject({ known: false, W: 'wm-period', M: 'wm-period' })
  })
})
