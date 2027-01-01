// @vitest-environment node
// THE OPEN, MINUTE BY MINUTE, ON AN EXTENDED-HOURS COPY (2026-12-31). 09:30 New York is the one minute where both sessions meet inside a
// copy: its rows of 1m to 30m come from two series (live.js: outside the session, and the session's own), and the clock's 09:00 hour holds
// minutes of both. So every copy is read after every minute from 08:55 to 10:31, and held to the server's own rows of that day.
//   O1  every closed candle is the server's; the candle in progress is the server's minutes of it so far; "complete through" is that minute
//   O2  a minute that is missing at the open refuses every copy, and the same minute whole gives them back, equal again
//   O3  a minute before the open that is corrected after it: the 09:00 hour and the 09:25 candle are the corrected ones
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { todayFrames, decodeFrame, KIND_REPLACE } from '../../lib/minuteFrames/codec'
import { createMinuteRollup } from '../../lib/minuteFrames/rollup'
import { writeFrame } from '../../lib/minuteFrames/testing/frameWriter'
import { createDeviceEngine } from './engine'
import { memoryIO } from './io'
import { createLiveOverlay } from './live'
import { seedPackOf } from './testing/fixtures'
import { STORED_TFS } from './tfs'

const fixture = (name) => new Uint8Array(fs.readFileSync(new URL(`../../../../tests/fixtures/minute_frames/${name}`, import.meta.url)))
const DAY = JSON.parse(Buffer.from(fixture('day_regular.json')).toString('utf8'))   // 2026-11-18: DENSE, RTHONLY, THIN
const FRAMES = [...todayFrames(fixture('day_regular.today.bin'))]
const SYMS = Object.keys(DAY.expected)
const sha = (b) => createHash('sha256').update(b).digest('hex')
const at = (hh, mm, ss = 0) => Date.UTC(2026, 10, 18, hh + 5, mm, ss) / 1000        // New York time of the day
const SLOTS = { e1: ['1', 60], e5: ['5', 300], e15: ['15', 900], e30: ['30', 1800], e60: ['60e', 3600] }

/** Every bucket of 2026-11-17 04:00-20:00 New York. */
const yesterday = (step) => Array.from({ length: 16 * 3600 / step }, (_, i) => ({ t: at(4, 0) - 86400 + i * step, o: 99, h: 99.5, l: 98.5, c: 99.25, v: 1000 + i }))

async function boot(syms = SYMS) {
  const clock = { s: at(8, 0) }
  const packs = {}, tfs = {}
  for (const [slot, [, step]] of Object.entries(SLOTS)) {
    const url = `https://x.test/eth/h1/${slot.slice(1)}.ffs`
    packs[url] = seedPackOf(Object.fromEntries(syms.map((s) => [s, yesterday(step)])), { tf: slot.slice(1), asof: '2026-11-17', build: 'h1' })
    tfs[slot.slice(1)] = { url, bytes: packs[url].length, sha256: sha(packs[url]), complete: { proven: true } }
  }
  const eng = createDeviceEngine({ io: memoryIO(new Map()), fetchFn: async (u) => new Response(packs[u]), now: () => clock.s * 1000 })
  await eng.ingestAll({ v: 1, kind: 'ffseed', build: 'b1', tfs: {}, splits: { session: '2026-11-18', symbols: {} } })
  const got = await eng.ingestEth({ v: 1, kind: 'ffseed', session: 'eth', build: 'h1', tfs }, { base: 'https://x.test/eth/latest.json' })
  expect(got.map((r) => r.status), 'the packs are on the device').toEqual(Array(5).fill('ingested'))
  const overlay = createLiveOverlay({ nameOf: (s) => eng.seedName(s), eth: true })
  eng.attachLive(overlay)
  const roll = createMinuteRollup({ sink: overlay.sink, tfs: [...STORED_TFS, '60e'] })
  overlay.sink.reset({ day: DAY.day })
  /** The device applies one minute's file, 8 s after that minute ended. */
  const apply = (f, { hole = false } = {}) => {
    clock.s = f.minute * 60 + 68
    roll.applyFrame(f)
    if (hole) roll.markGap(f.minute, f.minute, { reason: 'incomplete' })
    overlay.sink.frameDone({ day: DAY.day, seq: f.seq, minute: f.minute })
  }
  /** The feed's day file was made whole: the device reads the day again (liveFeed.js). */
  const again = () => { roll.reset(); overlay.sink.reset({ day: DAY.day }) }
  return { eng, overlay, apply, again }
}

const plain = (c, from) => Array.from(c.t.subarray(from), (t, i) => [t, c.o[from + i], c.h[from + i], c.l[from + i], c.c[from + i], c.v[from + i]])
/** What a copy must hold of today once every minute before `through` is in it: the server's candles that ended, then its minutes of the next. */
function due(minutes, rows, tf, step, through) {
  const closed = rows.filter((b) => b[0] + step <= through)
  if (tf === '1') return closed
  const start = Math.floor(through / step) * step
  const open = minutes.filter((b) => b[0] >= start && b[0] < through)
  if (!open.length) return closed
  return [...closed, [start, open[0][1], Math.max(...open.map((b) => b[2])), Math.min(...open.map((b) => b[3])), open.at(-1)[4], open.reduce((n, b) => n + b[5], 0)]]
}

describe('the open on an extended-hours copy', () => {
  it('O1 after every minute from 08:55 to 10:31, every copy is the server\'s rows of that moment', async () => {
    const w = await boot()
    const seen = { checks: 0, forming: 0, both: 0, later: 0 }
    const symsOf = (f, b) => Array.from(f.sym.subarray(b.start, b.end), (i) => f.symbols[i])
    /** Does a frame after `minute`'s bring `s` a row of that minute or an older one? */
    const corrected = (s, minute) => FRAMES.some((f) => f.minute > minute && f.blocks.some((b) => b.minute <= minute && symsOf(f, b).includes(s)))
    const wrong = []
    for (const f of FRAMES) {
      if (f.minute * 60 > at(10, 31)) break
      w.apply(f)
      const through = f.minute * 60 + 60
      if (through < at(8, 56)) continue
      for (const s of SYMS) for (const [slot, [tf, step]] of Object.entries(SLOTS)) {
        if (corrected(s, f.minute)) { seen.later++; continue }        // (the server's row of that minute is told by a later frame)
        const c = w.eng.read(s, slot)
        const want = due(DAY.expected[s]['1'], DAY.expected[s][tf], tf, step, through)
        const have = c && plain(c, 16 * 3600 / step)
        seen.checks++
        if (c?.forming) seen.forming++
        if (slot === 'e60' && c?.forming && through > at(9, 30) && through < at(10, 0)) seen.both++
        const ends = tf === '1' || !want.length || want.at(-1)[0] + step <= through
        if (w.eng.why(s, slot) !== 'ok' || c.through !== through || JSON.stringify(have) !== JSON.stringify(want) || !!c.forming === ends) {
          wrong.push([s, slot, new Date(through * 1000).toISOString().slice(11, 16), w.eng.why(s, slot), c?.through - through, have?.slice(-2), want.slice(-2)])
        }
      }
    }
    expect(`${wrong.length} wrong: ${JSON.stringify(wrong.slice(0, 5))}`).toBe('0 wrong: []')
    expect(seen, 'NON-VACUITY').toEqual({ checks: 97 * 3 * 5 - seen.later, forming: expect.any(Number), both: expect.any(Number), later: expect.any(Number) })
    expect([seen.forming > 500, seen.both > 50, seen.later <= 15], `NON-VACUITY: candles in progress, 09:00 hours across the open, few minutes told later: ${JSON.stringify(seen)}`).toEqual([true, true, true])
  })

  it.each([['09:29', 9, 29], ['09:30', 9, 30]])('O2 the %s minute is missing: no copy holds anything of today until it is whole, then all are the server\'s rows again', async (_, hh, mm) => {
    const w = await boot()
    const hole = at(hh, mm) / 60, upto = FRAMES.filter((f) => f.minute * 60 <= at(9, 41))
    const whys = () => Object.keys(SLOTS).map((slot) => w.eng.why('DENSE', slot))
    for (const f of upto) {
      const missing = f.minute === hole
      w.apply(missing ? { ...f, blocks: [] } : f, { hole: missing })
      if (f.minute === hole - 1) expect(whys(), 'NON-VACUITY').toEqual(Array(5).fill('ok'))
      // (what is left is last night's pack, complete through last night: a chart refuses it for its age)
      if (f.minute >= hole) expect(`${f.minute - hole}: ${whys()} ${Object.keys(SLOTS).map((slot) => w.eng.read('DENSE', slot).through)}`).toBe(`${f.minute - hole}: ${Array(5).fill('seed-only:gap')} ${Array(5).fill(at(20, 0) - 86400)}`)
    }
    w.again()
    for (const f of upto) w.apply(f)
    expect(whys()).toEqual(Array(5).fill('ok'))
    for (const [slot, [tf, step]] of Object.entries(SLOTS)) {
      expect([slot, plain(w.eng.read('DENSE', slot), 16 * 3600 / step)]).toEqual([slot, due(DAY.expected.DENSE['1'], DAY.expected.DENSE[tf], tf, step, at(9, 42))])
    }
  })

  it('O3 a minute of before the open, corrected after it', async () => {
    const w = await boot(['AA'])
    const m = (hh, mm) => at(hh, mm) / 60
    const row = (o, h, l, c, v) => [{ sym: 'AA', o, h, l, c, v }]
    const play = (minute, blocks) => w.apply(decodeFrame(writeFrame({ minute, blocks })))
    for (let i = m(4, 0); i <= m(9, 31); i++) {
      const own = { rows: i < m(9, 30) ? row(20, 20.5, 19.5, 20.25, 100) : row(22, 23, 21, 22.5, 5000) }
      play(i, i === m(9, 31) ? [own, { minute: m(9, 28), kind: KIND_REPLACE, rows: row(20, 24, 19.5, 20.25, 140) }] : [own])
    }
    const last = (slot, t) => { const c = w.eng.read('AA', slot); const i = c ? Array.from(c.t).indexOf(t) : -1; return i < 0 ? w.eng.why('AA', slot) : plain(c, i)[0].slice(1) }
    expect(last('e1', at(9, 28))).toEqual([20, 24, 19.5, 20.25, 140])
    expect(last('e5', at(9, 25))).toEqual([20, 24, 19.5, 20.25, 540])
    expect(last('e15', at(9, 15))).toEqual([20, 24, 19.5, 20.25, 1540])
    expect(last('e30', at(9, 0))).toEqual([20, 24, 19.5, 20.25, 3040])
    expect(last('e60', at(9, 0)), 'the hour across the open').toEqual([20, 24, 19.5, 22.5, 13040])
  })
})
