// @vitest-environment node
// ⭐ THE EARLY FILE IN THE OVERLAY (live.js header, 2026-12-15). A minute's frame comes the publisher's grace (5 s) after
// it; its EARLY file (the bars that arrived by ~2.5 s) lets the symbols it carries be handed out through that minute, the
// rest keeping the frame's stamp. Fed by the REAL rollup replaying the session the real publisher wrote
// (day_regular.today.bin), held to the SERVER's own buckets for the same minutes (day_regular.json, bar_rollup).
//   E1 (red first) an early symbol: complete through the early minute; its 1m bar and the 5m/15m/30m/60m buckets ending
//      there equal the server's, field by field
//   E2 a symbol the early file does not carry keeps the frame's stamp, and its bucket at the boundary stays forming
//   E3 the frame then applied: every read equals a replay that never saw the early file (it leaves no trace)
//   E4 (red first) a 1m bar past a copy's stamp is never handed out, not even as a forming bar
//   E5 an early file of any other minute than the one right after the newest frame is not taken
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import { Buffer } from 'node:buffer'
import { todayFrames, KIND_ONTIME } from '../../lib/minuteFrames/codec'
import { createMinuteRollup } from '../../lib/minuteFrames/rollup'
import { isRthBar } from '../../components/chart/barTime'
import { createLiveOverlay, prevSessionISO } from './live'
import { STORED_TFS } from './tfs'

const fixture = (name) => new Uint8Array(fs.readFileSync(new URL(`../../../../tests/fixtures/minute_frames/${name}`, import.meta.url)))
const DAY = JSON.parse(Buffer.from(fixture('day_regular.json')).toString('utf8'))
const PREV = prevSessionISO(DAY.day)
const FRAMES = [...todayFrames(fixture('day_regular.today.bin'))]
const INTRADAY = STORED_TFS.filter((tf) => tf !== 'D')
const rows = (c) => (c ? Array.from(c.t, (t, i) => [t, c.o[i], c.h[i], c.l[i], c.c[i], c.v[i]]) : [])
const span = (tf) => Number(tf) * 60     // (the 60m session grid's buckets up to 10:30 are whole hours: 09:30-10:30)

// 10:29 ET: its end (10:30) ends a 5m, a 15m, a 30m and a session-grid 60m bucket
const SEQ = (10 - 4) * 60 + 29
const M = FRAMES.find((f) => f.seq === SEQ)
const END = (M.minute + 1) * 60

function replay(upto) {
  const overlay = createLiveOverlay()
  const r = createMinuteRollup({ sink: overlay.sink, tfs: [...STORED_TFS] })
  overlay.sink.reset({ day: DAY.day })
  for (const f of FRAMES) {
    if (f.seq > upto) break
    r.applyFrame(f)
    overlay.sink.frameDone({ day: DAY.day, seq: f.seq, minute: f.minute })
  }
  return { overlay, r }
}

/** What the consumer does with an early file (lib/minuteFrames/consumer.js applyEarly): frame M's own on-time bars, of
 *  `syms` only (what had arrived), applied to the rollup as its own minute, then the sink told. */
function applyEarly({ overlay, r }, f, syms, { tell = true, minute = f.minute } = {}) {
  let n = 0
  for (const blk of f.blocks) {
    if (blk.kind !== KIND_ONTIME || blk.minute !== f.minute) continue
    for (let i = blk.start; i < blk.end; i++) {
      const sym = f.symbols[f.sym[i]]
      if (!syms.includes(sym)) continue
      const av = f.av ? f.av[i] : null
      r.applyMinute(sym, blk.minute, f.o[i], f.h[i], f.l[i], f.c[i], f.v[i], av != null && !Number.isNaN(av) ? av : null, blk.kind)
      n++
    }
  }
  if (tell) overlay.sink.early({ day: DAY.day, seq: f.seq, minute, rows: n })
  return n
}

const onTime = (f) => {
  const out = []
  for (const blk of f.blocks) if (blk.kind === KIND_ONTIME && blk.minute === f.minute) for (let i = blk.start; i < blk.end; i++) out.push(f.symbols[f.sym[i]])
  return out
}

/** The server's buckets of (sym, tf) that END by `end`, regular session (the seed's view). */
function serverThrough(sym, tf, end) {
  return (DAY.expected[sym][tf] || []).filter((b) => isRthBar(b[0]) && b[0] + span(tf) <= end)
}

describe('the early file in the overlay', () => {
  const traded = onTime(M)
  const EARLY = 'DENSE'
  const OTHER = traded.find((s) => s !== EARLY)

  it('NON-VACUITY: the minute is regular, two symbols traded in it, and the boundary ends a bucket of every intraday tf', () => {
    expect(isRthBar(M.minute * 60)).toBe(true)
    expect(traded).toContain(EARLY)
    expect(OTHER).toBeTruthy()
    for (const tf of ['5', '15', '30']) expect(END % (Number(tf) * 60)).toBe(0)
  })

  it('E1 an early symbol: complete through the minute; its bars equal the server\'s, field by field', () => {
    const d = replay(SEQ - 1)
    const before = d.overlay.read(EARLY, '1', PREV)
    expect(before.through, 'NON-VACUITY: a minute short before the early file').toBe(END - 60)
    expect(applyEarly(d, M, [EARLY])).toBe(1)
    for (const tf of INTRADAY) {
      const got = d.overlay.read(EARLY, tf, PREV)
      expect(got.through, tf).toBe(END)
      expect(got.forming, `${tf}: nothing forming, the boundary closed every bucket`).toBeUndefined()
      const want = serverThrough(EARLY, tf, END)
      expect(want.length, `NON-VACUITY ${tf}`).toBeGreaterThan(0)
      expect(rows(got.cols), tf).toEqual(want)
    }
    expect(rows(d.overlay.read(EARLY, '1', PREV).cols).at(-1)[0], 'the early minute is in').toBe(M.minute * 60)
  })

  it('E2 a symbol the early file does not carry keeps the frame\'s stamp; its bucket at the boundary stays forming', () => {
    const d = replay(SEQ - 1)
    applyEarly(d, M, [EARLY])
    const one = d.overlay.read(OTHER, '1', PREV)
    expect(one.through).toBe(END - 60)
    expect(rows(one.cols).at(-1)[0]).toBeLessThan(M.minute * 60)
    const five = d.overlay.read(OTHER, '5', PREV)
    expect(five.through).toBe(END - 60)
    expect(five.forming).toBe('intraday')
  })

  it('E3 the frame applied after it: every read equals a replay that never saw the early file', () => {
    const d = replay(SEQ - 1)
    applyEarly(d, M, [EARLY])
    d.r.applyFrame(M)
    d.overlay.sink.frameDone({ day: DAY.day, seq: M.seq, minute: M.minute })
    const ref = replay(SEQ)
    for (const sym of Object.keys(DAY.expected)) {
      for (const tf of STORED_TFS) {
        const a = d.overlay.read(sym, tf, PREV)
        const b = ref.overlay.read(sym, tf, PREV)
        expect(a?.through, `${sym} ${tf}`).toBe(b?.through)
        expect(a?.forming, `${sym} ${tf}`).toBe(b?.forming)
        expect(rows(a?.cols), `${sym} ${tf}`).toEqual(rows(b?.cols))
      }
    }
    expect(d.r.stats().repeats, 'the frame repeated the early bar').toBe(ref.r.stats().repeats + 1)
  })

  it('E4 a 1m bar past the stamp is never handed out, not even forming (rows the sink was not told of)', () => {
    const d = replay(SEQ - 1)
    applyEarly(d, M, [EARLY], { tell: false })
    const got = d.overlay.read(EARLY, '1', PREV)
    expect(got.through).toBe(END - 60)
    expect(got.forming).toBeUndefined()
    expect(rows(got.cols).at(-1)[0]).toBe(M.minute * 60 - 60)
  })

  it('E5 an early file of another minute than the one right after the newest frame is not taken', () => {
    const d = replay(SEQ - 2)
    applyEarly(d, M, [EARLY], { minute: M.minute })   // the newest frame is 10:27: 10:29 is two ahead
    expect(d.overlay.read(EARLY, '1', PREV).through).toBe(END - 120)
    const e = replay(SEQ - 1)
    e.overlay.sink.early({ day: '2026-11-17', seq: SEQ, minute: M.minute, rows: 1 })   // another day
    applyEarly(e, M, [EARLY], { tell: false })
    expect(e.overlay.read(EARLY, '1', PREV).through).toBe(END - 60)
  })
})
