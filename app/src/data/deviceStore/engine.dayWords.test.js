// @vitest-environment node
// THE ENGINE'S D WORDS (2026-12-19): `seedAsof` rides ONLY with a copy that is its pack's rows, and `noDayRow` only with the
// server's own "no row today" (live.js); what fresh.deviceDayProven reads to let the daily paint take a copy behind the frontier.
//   W1 a pack copy with nothing appended carries its as-of session; one with today's row appended carries none
//   W2 the overlay's "no row today": the seed's as-of session (the previous one) AND the word, proven; a printing name: neither
//   W3 a split the manifest lists for the name: no copy at all (the split guard), so no word
//   W4 the server's row disputes the seed's basis (the prev-close seam): the seed alone, and NO word
//   W5 W / M derived from a worded copy equal the server's (resample.periodKnown reads the same freshness rule)
import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import { createLiveOverlay } from './live'
import { createDeviceEngine } from './engine'
import { memoryIO } from './io'
import { seedPackOf } from './testing/fixtures'
import { sessionISO, prevSessionISO } from './sessions'
import { deviceDayProven } from './fresh'
import { deriveServed } from './resample'

const DAY = 86400
const dayUnix = (s) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / 1000
const iso = (t) => new Date(t * 1000).toISOString().slice(0, 10)
const et = (d, hh, mm = 0) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10), hh + 5, mm)   // EST

/** Daily seed rows on every session from `first` to `last`. */
function seedRows(first, last, c = 50) {
  const out = []
  for (let x = dayUnix(first); x <= dayUnix(last); x += DAY) if (sessionISO(iso(x))) out.push({ t: x, o: c, h: c + 1, l: c - 1, c, v: 1000 })
  return out
}
async function engineWith(bySym, asof, nowMs, splitsFor = {}) {
  const pack = seedPackOf(bySym, { tf: 'D', asof, build: 'b1', whole: { partial: [] } })
  const eng = createDeviceEngine({ io: memoryIO(), fetchFn: async () => new Response(pack), now: () => nowMs })
  await eng.ingest({ tf: 'D', url: 'D', bytes: pack.length, sha256: createHash('sha256').update(pack).digest('hex'), build: 'b1' })
  await eng.setSplits({ splits: { session: splitsFor.session ?? asof, symbols: splitsFor.symbols ?? {} } })
  return eng
}
/** The frames applied through `nowMs`'s last complete minute: the server's daily set `daily` ([{sym, o, h, l, c, v, pc?}]),
 *  regular-session 1m prints of `prints` (symbols). */
function overlayAt(day, nowMs, { daily = [], prints = [] } = {}) {
  const o = createLiveOverlay({})
  o.sink.reset({ day })
  o.sink.daily({ day, full: true, rows: daily })
  for (const sym of prints) o.sink.upsert(sym, '1', { t: et(day, 9, 31) / 1000, o: 50, h: 50.5, l: 49.5, c: 50.25, v: 300 })
  o.sink.frameDone({ day, minute: Math.floor(nowMs / 60000) - 1, withAv: true, dailyOk: true })
  return o
}

describe('the engine\'s D words', () => {
  it('W1 Saturday: a quiet name\'s pack copy carries its as-of session, and it proves the frontier', async () => {
    const SAT = et('2026-12-12', 13)
    // the split list of the next session (Monday) holds nothing: the seed's basis holds today
    const eng = await engineWith({ QUIET: seedRows('2026-09-01', '2026-12-10'), BUSY: seedRows('2026-09-01', '2026-12-11') }, '2026-12-11', SAT, { session: '2026-12-14' })
    const q = eng.read('QUIET', 'D')
    expect(eng.why('QUIET', 'D')).toMatch(/^seed-only/)
    expect([iso(q.t[q.t.length - 1]), q.seedAsof, q.noDayRow ?? null]).toEqual(['2026-12-10', '2026-12-11', null])
    expect(deviceDayProven({ tailISO: '2026-12-10', through: q.through, seedAsof: q.seedAsof }, SAT)).toBe(true)
    expect(eng.read('BUSY', 'D').seedAsof, 'a copy at the frontier carries it too (never read: it is not behind)').toBe('2026-12-11')
  })

  it('W2 mid-session: the server has no row today for QUIET (the word, and the previous session); BUSY printed: no word, no as-of', async () => {
    const WED = '2026-12-09'
    const prev = prevSessionISO(WED)
    const nowMs = et(WED, 11, 36) + 20_000
    const eng = await engineWith({ QUIET: seedRows('2026-09-01', prev), BUSY: seedRows('2026-09-01', prev) }, prev, nowMs, { session: WED })
    eng.attachLive(overlayAt(WED, nowMs, { daily: [{ sym: 'BUSY', o: 50, h: 52, l: 49, c: 51, v: 9000 }], prints: ['BUSY'] }))
    const q = eng.read('QUIET', 'D')
    expect(eng.why('QUIET', 'D')).toBe('ok')
    expect([q.seedAsof, q.noDayRow]).toEqual([prev, WED])
    expect(deviceDayProven({ tailISO: prev, through: q.through, seedAsof: q.seedAsof, noDayRow: q.noDayRow }, nowMs)).toBe(true)
    const b = eng.read('BUSY', 'D')
    expect(iso(b.t[b.t.length - 1]), 'NON-VACUITY: today\'s row appended').toBe(WED)
    expect([b.seedAsof ?? null, b.noDayRow ?? null]).toEqual([null, null])
  })

  it('W3 a split the manifest lists for the name: no copy, so no word', async () => {
    const WED = '2026-12-09'
    const prev = prevSessionISO(WED)
    const nowMs = et(WED, 11, 36) + 20_000
    const eng = await engineWith({ QUIET: seedRows('2026-09-01', prev), OTHER: seedRows('2026-09-01', prev) }, prev, nowMs, { session: WED, symbols: { QUIET: 1 } })
    eng.attachLive(overlayAt(WED, nowMs))
    expect([eng.read('QUIET', 'D'), eng.why('QUIET', 'D')]).toEqual([null, 'split'])
    expect(eng.read('OTHER', 'D')?.noDayRow, 'CONTROL: the name the list does not hold').toBe(WED)
  })

  it('W4 the server\'s row disputes the seed\'s basis (prev close 2x the seed\'s): the seed, and no word', async () => {
    const WED = '2026-12-09'
    const prev = prevSessionISO(WED)
    const nowMs = et(WED, 11, 36) + 20_000
    const eng = await engineWith({ SPLIT: seedRows('2026-09-01', prev, 50), FINE: seedRows('2026-09-01', prev, 50) }, prev, nowMs, { session: WED })
    eng.attachLive(overlayAt(WED, nowMs, { daily: [{ sym: 'SPLIT', o: 25, h: 26, l: 24, c: 25, v: 9000, pc: 25 }, { sym: 'FINE', o: 50, h: 51, l: 49, c: 50, v: 9000, pc: 50 }], prints: ['SPLIT', 'FINE'] }))
    const s = eng.read('SPLIT', 'D')
    expect(eng.why('SPLIT', 'D')).toBe('seed-only:prev-close')
    expect(iso(s.t[s.t.length - 1])).toBe(prev)
    expect(s.seedAsof ?? null).toBe(null)
    expect(deviceDayProven({ tailISO: prev, through: s.through, seedAsof: s.seedAsof ?? null }, et('2026-12-10', 7))).toBe(false)
    expect(eng.why('FINE', 'D'), 'CONTROL: the same row on the seed\'s basis joins').toBe('ok')
  })

  it('W5 W / M from the worded copy: the server\'s (its days through the previous session)', async () => {
    const WED = '2026-12-09'
    const prev = prevSessionISO(WED)
    const nowMs = et(WED, 11, 36) + 20_000
    const hist = seedRows('2026-09-01', prev)
    const eng = await engineWith({ QUIET: hist }, prev, nowMs, { session: WED })
    eng.attachLive(overlayAt(WED, nowMs))
    const d = eng.read('QUIET', 'D')
    const w = deriveServed(d, 'W', nowMs)
    expect(w.why).toBe('ok')
    // the week of Wednesday 12-09 is Monday 12-07 + Tuesday 12-08, keyed by its Friday 12-11
    const last = { t: w.cols.t[w.cols.t.length - 1], v: w.cols.v[w.cols.v.length - 1] }
    expect([iso(last.t), last.v]).toEqual(['2026-12-11', 2000])
    expect(deriveServed(d, 'W', nowMs + 600_000).why, 'the word gone stale: W waits for the server').toBe('wm-period')
  })
})
