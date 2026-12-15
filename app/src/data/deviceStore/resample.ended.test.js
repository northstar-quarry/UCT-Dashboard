// @vitest-environment node
// W / M OF A SERIES THAT ENDED (2026-12-15; api/services/wm_served.py `ended_on`, api/services/ffseed_wm_exceptions.py, resample
// composeServed). A ticker whose daily ENDED before the pack's as-of session (halted, acquired, thin) is served its STORED
// W / M rows, not its daily resampled; the build proves daily + exceptions against them for every period through its last
// session and marks it `ended` (that session, unix s). Here:
//   N1 the copy that still ends there: the server's answer bar for bar, field by field (the server's rows written out from
//      the fixture the api tests read, not derived by this module), every period through its last session
//   N2 CONTROL: the same pack without the mark is refused as before ('wm-period')
//   N3 the copy holds a row after the end (it trades again), or a mark not before the as-of session: refused
//   N4 the as-of rules of every copy: from the next session's open only with the live feed's word that it has no row
//      today (live.js noDayRow); a session later, a build behind: refused
//   N5 the codec reads the trailer key, refuses a malformed one; the engine hands it on with the pack's copy
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { describe, it, expect, vi } from 'vitest'
import { composeServed } from './resample'
import { parseTrailer, trailerLengthOf, PACK_TAIL_BYTES, DeviceFormatError } from './codec'
import { createDeviceEngine } from './engine'
import { memoryIO } from './io'
import { seedPackOf } from './testing/fixtures'

const FIX = JSON.parse(readFileSync(fileURLToPath(new URL('./__fixtures__/wm_from_daily.json', import.meta.url)), 'utf8'))
const unix = (k) => Date.UTC(Math.floor(k / 10000), Math.floor(k / 100) % 100 - 1, k % 100) / 1000
const et = (iso, hh, mm = 0) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10), hh + 5, mm)
const ASOF = '2026-12-14'                                    // a Monday; the fixture's daily ENDED on Tuesday 2026-12-08
const END = unix(20261208)
const NOW = et('2026-12-15', 7)                              // Tuesday before the open: the build's as-of session is the last
const BUILD = '20261215T0230Z'
const REV = 1796322044598
const cols = (rows, extra) => {
  const at = (j, f = (x) => x) => Float64Array.from(rows.map((r) => f(r[j])))
  return Object.freeze({ t: at(0, unix), o: at(1), h: at(2), l: at(3), c: at(4), v: at(5), through: unix(20261214) + 86400, build: BUILD, ...extra })
}
const D = cols(FIX.D, { whole: true })
const pack = (rows, extra = {}) => cols(rows, { pack: true, asof: ASOF, seriesFrom: REV, endedOn: END, ...extra })
const rowsOf = (c) => [...c.t].map((t, i) => [t, c.o[i], c.h[i], c.l[i], c.c[i], c.v[i]])
const bump = (r) => [r[0], r[1] + 1, r[2] + 2, r[3] - 1, r[4] + 1, r[5] + 5]

// The server's stored W / M of the ended series, written out: its weeks / months (FIX.W / FIX.M: the server's resample of
// FIX.D, X5 of resample.exceptions.test.js) with an old vendor value and a stale last period, the ones it ships.
function served(tf) {
  const base = FIX[tf]
  const changed = new Map([bump(base[3]), [...base.at(-1).slice(0, 4), base.at(-1)[3], base.at(-1)[5] - 1]].map((r) => [r[0], r]))
  return { server: base.map((r) => changed.get(r[0]) || r), ship: [...changed.values()] }
}

describe('W / M of a series that ended', () => {
  it('N1 the copy that still ends there: the server\'s answer, field by field, through its last session', () => {
    for (const tf of ['W', 'M']) {
      const { server, ship } = served(tf)
      const { cols: got, why } = composeServed(pack(ship), D, tf, NOW)
      expect(why, tf).toBe('ok')
      const rows = rowsOf(got)
      expect(rows.length, tf).toBe(server.length)
      server.forEach((r, i) => {
        const [t, o, h, l, c, v] = rows[i]
        expect({ t, o, h, l, c, v }, `${tf} ${r[0]}`).toEqual({ t: unix(r[0]), o: r[1], h: r[2], l: r[3], c: r[4], v: r[5] })
      })
      expect(got.t.at(-1), 'the period of its last session').toBe(tf === 'W' ? unix(20261211) : unix(20261201))
      expect([got.whole, got.historyRev, got.forming], tf).toEqual([true, REV, tf === 'M' ? 'M' : undefined])
    }
  })
  it('N2 CONTROL: without the mark, the same copy is refused as before', () => {
    for (const tf of ['W', 'M']) {
      expect(composeServed(pack(served(tf).ship, { endedOn: undefined }), D, tf, NOW), tf).toEqual({ cols: null, why: 'wm-period' })
    }
  })
  it('N3 a row after the end (it trades again), or a mark that is not before the as-of session: refused', () => {
    const more = cols([...FIX.D, [20261209, 52, 53, 51, 52.5, 1000]], { whole: true })
    const toAsof = cols([...FIX.D, ...[20261209, 20261210, 20261211, 20261214].map((k) => [k, 52, 53, 51, 52.5, 1000])], { whole: true })
    const { ship } = served('W')
    for (const [name, w, d] of [
      ['a row after its end', pack(ship), more],
      ['ended on the as-of session', pack(ship, { endedOn: unix(20261214) }), toAsof],
      ['a copy that ends before the mark', pack(ship, { endedOn: unix(20261209) }), D],
    ]) {
      expect(composeServed(w, d, 'W', NOW), name).toEqual({ cols: null, why: 'wm-ended-moved' })
    }
    expect(composeServed(pack(ship), { ...D, build: '20261214T0230Z' }, 'W', NOW).why).toBe('wm-other-build')
    expect(composeServed(pack(ship), { ...D, whole: undefined }, 'W', NOW).why).toBe('wm-shallow')
  })
  it('N4 the as-of rules: the next open needs the live word of no row today; a later session, refused', () => {
    const { ship } = served('W')
    const open = et('2026-12-15', 10)
    expect(composeServed(pack(ship), D, 'W', open).why, 'after the open, no word').toBe('wm-period')
    const said = { ...D, noDayRow: '2026-12-15', through: Math.floor(open / 1000) - 30 }
    expect(composeServed(pack(ship), said, 'W', open).why, 'the live feed: no row today').toBe('ok')
    expect(composeServed(pack(ship), { ...said, through: Math.floor(open / 1000) - 600 }, 'W', open).why, 'a stale word').toBe('wm-period')
    expect(composeServed(pack(ship), D, 'W', et('2026-12-16', 7)).why, 'a build behind').toBe('wm-period')
    expect(composeServed(pack(ship), D, 'W', et('2026-12-14', 21)).why, 'its own as-of evening').toBe('ok')
  })
})

describe('N5 the trailer key', () => {
  const sha = (b) => createHash('sha256').update(b).digest('hex')
  const DAY = 86400
  const day = (s) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / 1000
  const rows = (ts) => ts.map((t, i) => ({ t, o: 10 + i, h: 11 + i, l: 9 + i, c: 10.5 + i, v: 100 + i }))
  const days = (last, n) => { const out = []; for (let t = day(last); out.length < n; t -= DAY) { const wd = new Date(t * 1000).getUTCDay(); if (wd && wd !== 6) out.unshift(t) } return out }
  const weekly = rows([day('2026-11-27'), day('2026-12-04')])
  const indexOf = (p) => {
    const tlen = trailerLengthOf(p.subarray(p.length - PACK_TAIL_BYTES), p.length)
    const dataEnd = p.length - PACK_TAIL_BYTES - tlen
    return parseTrailer(p.subarray(dataEnd, dataEnd + tlen), dataEnd, { tf: 'W' })
  }
  const wpack = (ended) => seedPackOf({ GONE: weekly, LIVE: weekly }, { tf: 'W', asof: ASOF, build: BUILD, seriesFrom: { GONE: 1, LIVE: 1 }, ended })
  it('names exactly the marked symbols; no key: none; malformed: the file is refused', () => {
    expect([...indexOf(wpack({ GONE: END })).ended]).toEqual([['GONE', END]])
    expect(indexOf(wpack(null)).ended.size).toBe(0)
    for (const bad of [{ GONE: END + 1 }, { GONE: day(ASOF) }, { NOPE: END }, { GONE: -DAY }, { GONE: String(END) }, []]) {
      expect(() => indexOf(wpack(bad)), JSON.stringify(bad)).toThrow(DeviceFormatError)
    }
  })
  it('the engine hands the mark on with the pack\'s copy, and only for the marked symbol', async () => {
    const p = {
      D: seedPackOf({ GONE: rows(days('2026-12-08', 60)), LIVE: rows(days(ASOF, 60)) }, { tf: 'D', asof: ASOF, build: BUILD, whole: { partial: [] } }),
      W: wpack({ GONE: END }),
    }
    const fetchFn = vi.fn(async (url) => new Response(p[/([A-Z0-9]+)\.pack$/.exec(String(url))[1]], { status: 200 }))
    const eng = createDeviceEngine({ now: () => et(ASOF, 21), io: memoryIO(), fetchFn, estimate: async () => null })
    await eng.ingestAll({ v: 1, kind: 'ffseed', build: BUILD, splits: { session: '2026-12-15', symbols: {} },
      tfs: Object.fromEntries(Object.entries(p).map(([tf, b]) => [tf, { url: `${tf}.pack`, bytes: b.length, sha256: sha(b) }])) },
    { base: 'https://x.test/seed/latest.json' })
    const w = eng.read('GONE', 'W')
    expect([w?.pack, w?.endedOn]).toEqual([true, END])
    expect(eng.read('LIVE', 'W')?.endedOn).toBeUndefined()
    expect(eng.read('GONE', 'D')?.t.at(-1), 'its D copy ends there').toBe(END)
  })
})
