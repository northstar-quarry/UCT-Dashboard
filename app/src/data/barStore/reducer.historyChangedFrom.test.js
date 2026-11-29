// THE CLIENT RULE FOR history_changed_from (2026-11-29, bar contract #3232). A FULL answer whose history_rev ROSE used to
// reset the entry, so every risen rev dropped all the deep rows the copy held. The server now states which held rows the
// rise left alone (history_changed_from / history_changed_since / history_epoch); the reducer keeps the rows older than
// the answer when the copy is in that claim (keepsHeldBelow), and replaces as before otherwise.
// The fixture is the REAL server: tests/test_history_changed_from.py writes a store, takes a full answer (the copy),
// makes random writes (a correction inside the next answer, one deeper, deletes, identical rewrites, in-window
// changes), takes the next full answer and the server's whole served history. Every case: the entry after both
// answers is EXACTLY the server's rows (kept or replaced). Any missing or null field, or another epoch: replace.
import { describe, it, expect } from 'vitest'
import { reduce, initialState, keepsHeldBelow, KEEP_WINDOW_S, answerReplacesHistory } from './reducer'
import { keyOf, dateLabelToUnix } from './types'
import { MUTABLE_WINDOW_S } from './network'

import FX from './__fixtures__/history_changed_from.json'
const obj = (r) => ({ t: r[0], o: r[1], h: r[2], l: r[3], c: r[4], v: r[5] })
const payloadOf = (p, x = {}) => ({ ...p, bars: p.bars.map(obj), ...x })
const unixT = (t) => (typeof t === 'string' ? dateLabelToUnix(t) : t)
const rowsOf = (s) => s.bars.map((b) => [b.t, b.o, b.h, b.l, b.c, b.v])
const asState = (rows) => rows.map((r) => [unixT(r[0]), r[1], r[2], r[3], r[4], r[5]])

function play(c, a1x = {}, a0x = {}) {
  const ctx = { nowMs: c.now_ms, streamLive: false }
  const key = keyOf({ sym: 'AAA', tf: c.tf, session: 'eth' })
  const s0 = reduce(initialState(key, ctx), { type: 'rest-full', payload: payloadOf(c.a0, a0x) }, ctx)
  const a1 = payloadOf(c.a1, a1x)
  const s1 = reduce(s0, { type: 'rest-full', payload: a1 }, ctx)
  return { s0, s1, a1 }
}

const serverFrom = (c, t0) => asState(c.server).filter((r) => r[0] >= t0)

describe('the fixture', () => {
  it('holds kept and replaced cases, and D/W/M never keep', () => {
    expect(FX.cases.some((c) => c.expect_keep)).toBe(true)
    expect(FX.cases.some((c) => c.rose && !c.expect_keep)).toBe(true)
    expect(FX.cases.filter((c) => c.tf === 'D').every((c) => !c.expect_keep)).toBe(true)
  })
  it('the keep window is the mutable window', () => {
    expect(KEEP_WINDOW_S).toBe(MUTABLE_WINDOW_S)
  })
})

describe('exact equality with the server after a history rise', () => {
  for (const c of FX.cases) {
    it(`${c.name}: ${c.expect_keep ? 'keeps' : c.rose ? 'replaces' : 'merges (no rise)'}`, () => {
      const { s0, s1, a1 } = play(c)
      const t0 = rowsOf(s0)[0][0]
      if (c.rose) expect(Number.isFinite(keepsHeldBelow(s0, a1))).toBe(c.expect_keep)
      if (c.expect_keep || !c.rose) {
        expect(rowsOf(s1)).toEqual(serverFrom(c, t0))          // every held row, exactly the server's
        if (c.rose) expect(answerReplacesHistory(s0, a1)).toBe(null)
      } else {
        expect(rowsOf(s1)).toEqual(asState(c.a1.bars))         // replaced: the answer, as today
      }
    })
  }
})

describe('anything missing, null or foreign means replace', () => {
  const kept = FX.cases.filter((c) => c.expect_keep)
  const replaced = (c, a1x, a0x) => expect(rowsOf(play(c, a1x, a0x).s1)).toEqual(asState(c.a1.bars))
  for (const c of kept.slice(0, 4)) {
    it(`${c.name}: another epoch`, () => replaced(c, { history_epoch: c.a1.history_epoch + 1 }))
    for (const f of ['history_changed_from', 'history_changed_since', 'history_epoch']) {
      it(`${c.name}: ${f} null`, () => replaced(c, { [f]: null }))
      it(`${c.name}: ${f} missing`, () => {
        const a1 = { ...c.a1 }
        delete a1[f]
        replaced({ ...c, a1 })
      })
    }
    it(`${c.name}: the copy's epoch unknown (an older server)`, () => replaced(c, {}, { history_epoch: undefined }))
    it(`${c.name}: the copy older than since`, () => replaced(c, { history_changed_since: c.a0.history_rev + 1 }))
    it(`${c.name}: the change below the answer`, () => {
      const oldest = Math.min(...c.a1.bars.map((r) => unixT(r[0])))
      replaced(c, { history_changed_from: oldest - 1 })
    })
  }
})

describe('D/W/M always replace', () => {
  it('even an answer that names a pair (the server never does: its pair is null there)', () => {
    const c = FX.cases.find((x) => x.tf === 'D' && x.rose)
    const lo = Math.min(...c.a1.bars.map((r) => unixT(r[0])))
    const { s1 } = play(c, { history_changed_from: lo + 86400 * 400, history_changed_since: c.a0.history_rev,
      history_epoch: c.a0.history_epoch })
    expect(rowsOf(s1)).toEqual(asState(c.a1.bars))
  })
})

describe('the copy\'s own window is never kept', () => {
  it('an answer shallower than the copy\'s mutable window replaces (the rows inside it were never trusted)', () => {
    const c = FX.cases.find((x) => x.expect_keep)
    const tail = unixT(c.a0.bars[c.a0.bars.length - 1][0])
    // "nothing changed" (a rev-only adoption: one past the newest key): only the window edge can refuse it here
    const shallow = { ...c.a1, bars: c.a1.bars.filter((r) => unixT(r[0]) > tail - KEEP_WINDOW_S + 300),
      history_changed_from: unixT(c.server[c.server.length - 1][0]) + 1 }
    expect(shallow.bars.length).toBeGreaterThan(0)
    const { s0, s1, a1 } = play({ ...c, a1: shallow })
    expect(Number.isFinite(keepsHeldBelow(s0, a1))).toBe(false)
    expect(rowsOf(s1)).toEqual(asState(shallow.bars))
  })
})

describe('R1 (review of #3272): a kept rise still holds for unproven local rows below the answer', () => {
  it("returns 'basis' (the network fetches the answer's own deeper rows), and applying it bare would drop the row", () => {
    const c = FX.cases.find((x) => x.expect_keep)
    const stamp = { adj_basis: 's1:abcdefabcdef' }
    const { s0, a1 } = play(c, stamp, stamp)
    expect(Number.isFinite(keepsHeldBelow(s0, a1))).toBe(true)
    const t0 = s0.bars[0].t
    const lake = Object.freeze({ t: t0 - 300, o: 20, h: 20.5, l: 19.5, c: 20.1, v: 9, src: 'local' })   // unstamped
    const held = Object.freeze({ ...s0, bars: Object.freeze([lake, ...s0.bars]) })
    expect(answerReplacesHistory(held, a1)).toBe('basis')
    // the reason for the hold: the bare answer drops the unproven row (the network holds it instead: depth never dips)
    const ctx = { nowMs: c.now_ms, streamLive: false }
    const bare = reduce(held, { type: 'rest-full', payload: a1 }, ctx)
    expect(bare.bars.some((b) => b.t === lake.t)).toBe(false)
    // without the local row there is nothing to hold: null
    expect(answerReplacesHistory(s0, a1)).toBe(null)
  })
})
