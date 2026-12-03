// @vitest-environment node
/**
 * THE DERIVE WORKER, DRIVEN THROUGH A FAKE PORT (2026-12-01, A1a).
 *   K1 a frame is deriveCore's frame for the columns sent; its buffers are transferred, the HELD columns never are
 *   K2 a job runs in steps: each step ends once it has run STEP_MS (the self-ping turn between them), so a message the
 *      page posts meanwhile is read before the next step
 *   K3 cancel by input seq: an `input` cancels every BACKGROUND job asked before it, the running one mid-job included
 *      (its generator is never advanced again); an urgent one runs on; a background job asked before the last input is
 *      cancelled on arrival
 *   K4 cancel by id (queued or running)
 *   K5 urgent before background in the worker's queue
 *   K6 columns held once, then a delta over a held key: the same frame as the whole columns; a key the worker does not
 *      hold answers missing-cols; `drop` forgets one; a bounded number is held
 *   K7 ping answers pong; a bad recipe answers an error, never a throw
 */
import { describe, it, expect } from 'vitest'
import { createDeriveHost, STEP_MS, MISSING_COLS } from './derive.worker'
import { barsToColumns, columnsDelta, copyColumns } from './columns'
import { deriveFrame } from './deriveCore'
import { materialize } from './materialize'

const row = (i) => Object.freeze({ t: 1_700_000_000 + i * 60, o: 100 + (i % 7), h: 104 + (i % 5), l: 97 - (i % 3), c: 100 + (i % 11) / 2, v: 1000 + ((i * 7919) % 5000) })
const barsOf = (n, a = 0) => Object.freeze(Array.from({ length: n }, (_, k) => row(a + k)))
const RECIPE = {
  base: null, session: null, time: { kind: 'chart', tz: 'America/New_York' }, heikinAshi: false,
  ohlc: { on: true, sunrise: true }, close: { on: true, p: { plain: false, mode: 'netchange', up: '#0f0', down: '#f00' } },
  hvc: { on: true }, vx: { on: true, entryDate: null, exitDate: null },
  vol: { on: true, p: { blank: false, upC: '#1a1', downC: '#a11', netChange: true, dwm: false, liveVol: NaN, bold: false } },
  volMa: { on: true, period: 20 },
}

function harness({ tick = 0 } = {}) {
  const out = []
  const turns = []      // scheduled steps (the self-ping turns)
  let t = 0
  const host = createDeriveHost({
    post: (msg, transfer) => out.push({ msg, transfer: transfer || [] }),
    schedule: (fn) => turns.push(fn),
    now: () => (t += tick),
  })
  const turn = () => { const fn = turns.shift(); if (fn) fn(); return !!fn }
  const drain = () => { let k = 0; while (turn()) k++; return k }
  const send = (m) => host.onMessage(m)
  const replies = () => out.filter((o) => o.msg.id != null)
  return { host, out, turns, turn, drain, send, replies }
}

describe('K1 a frame', () => {
  it('is deriveCore\'s frame; its buffers are transferred and the held columns never are', () => {
    const h = harness()
    const bars = barsOf(3000)
    const cols = copyColumns(barsToColumns(bars))
    h.send({ op: 'frame', id: 1, key: 1, cols, recipe: RECIPE, urgent: true, seq: 0 })
    h.drain()
    const [r] = h.replies()
    expect(r.msg.ok).toBe(true)
    expect(materialize(r.msg.value)).toEqual(materialize(deriveFrame(barsToColumns(bars), RECIPE)))
    const held = [cols.t.buffer, cols.o.f.buffer, cols.h.f.buffer, cols.l.f.buffer, cols.c.f.buffer, cols.v.f.buffer]
    expect(r.transfer.length).toBeGreaterThan(5)
    for (const b of held) expect(r.transfer).not.toContain(b)
    expect(r.transfer).toContain(r.msg.value.time.buffer)
    expect(r.transfer).toContain(r.msg.value.volCode.buffer)
  })
})

describe('K2 steps', () => {
  it('each step ends once it has run STEP_MS; a message posted between steps is read before the next', () => {
    // every clock read advances 1 ms: a step runs ~STEP_MS pieces, then hands the turn back
    const h = harness({ tick: 1 })
    h.send({ op: 'frame', id: 1, key: 1, cols: copyColumns(barsToColumns(barsOf(40_000))), recipe: RECIPE, urgent: false, seq: 0 })
    expect(h.turns.length).toBe(1)
    h.turn()
    expect(h.replies()).toEqual([])          // not done in one step
    expect(h.turns.length).toBe(1)           // the next step is a new turn
    expect(h.host.stats().maxStepMs).toBeLessThanOrEqual(STEP_MS + 1)
    const steps = h.drain() + 1
    expect(steps).toBeGreaterThan(5)
    expect(h.replies()[0].msg.ok).toBe(true)
  })
})

describe('K3 cancel by input seq', () => {
  it('cancels the running background job mid-job and the queued ones; an urgent job runs on', () => {
    const h = harness({ tick: 1 })
    const cols = copyColumns(barsToColumns(barsOf(40_000)))
    h.send({ op: 'cols', key: 1, cols })
    h.send({ op: 'frame', id: 1, key: 1, recipe: RECIPE, urgent: false, seq: 3 })
    h.send({ op: 'frame', id: 2, key: 1, recipe: { ...RECIPE, volMa: { on: true, period: 50 } }, urgent: false, seq: 3 })
    h.send({ op: 'frame', id: 3, key: 1, recipe: { ...RECIPE, volMa: { on: true, period: 10 } }, urgent: true, seq: 3 })
    h.turn()                                   // the urgent job starts first
    h.send({ op: 'input', seq: 4 })            // read between steps
    const cancelled = h.replies().filter((r) => r.msg.cancelled).map((r) => r.msg.id).sort()
    expect(cancelled).toEqual([1, 2])
    h.drain()
    const done = h.replies().filter((r) => r.msg.ok).map((r) => r.msg.id)
    expect(done).toEqual([3])
  })
  it('a running background job stops mid-job: its generator is not advanced again', () => {
    const h = harness({ tick: 1 })
    h.send({ op: 'frame', id: 1, key: 1, cols: copyColumns(barsToColumns(barsOf(40_000))), recipe: RECIPE, urgent: false, seq: 0 })
    h.turn()
    const stepsBefore = h.host.stats().steps
    h.send({ op: 'input', seq: 1 })
    expect(h.replies().map((r) => r.msg)).toEqual([{ id: 1, ok: false, cancelled: true }])
    h.drain()
    expect(h.host.stats().steps - stepsBefore).toBeLessThanOrEqual(1)
    expect(h.replies().length).toBe(1)        // never answered a frame after its cancel
  })
  it('an urgent job still QUEUED behind a running background one survives the input', () => {
    const h = harness({ tick: 1 })
    h.send({ op: 'cols', key: 1, cols: copyColumns(barsToColumns(barsOf(40_000))) })
    h.send({ op: 'frame', id: 1, key: 1, recipe: RECIPE, urgent: false, seq: 0 })
    h.turn()                                   // the background job is running
    h.send({ op: 'frame', id: 2, key: 1, recipe: { ...RECIPE, volMa: { on: false } }, urgent: true, seq: 0 })
    h.send({ op: 'input', seq: 1 })
    h.drain()
    expect(h.replies().map((r) => [r.msg.id, !!r.msg.ok])).toEqual([[1, false], [2, true]])
  })
  it('a background job asked before the last input is cancelled on arrival; one asked after runs', () => {
    const h = harness()
    h.send({ op: 'input', seq: 5 })
    h.send({ op: 'frame', id: 1, key: 1, cols: copyColumns(barsToColumns(barsOf(100))), recipe: RECIPE, urgent: false, seq: 4 })
    h.send({ op: 'frame', id: 2, key: 1, recipe: RECIPE, urgent: false, seq: 5 })
    h.drain()
    expect(h.replies().map((r) => [r.msg.id, !!r.msg.ok])).toEqual([[1, false], [2, true]])
  })
})

describe('K4 cancel by id', () => {
  it('queued and running', () => {
    const h = harness({ tick: 1 })
    h.send({ op: 'cols', key: 1, cols: copyColumns(barsToColumns(barsOf(40_000))) })
    h.send({ op: 'frame', id: 1, key: 1, recipe: RECIPE, urgent: false, seq: 0 })
    h.send({ op: 'frame', id: 2, key: 1, recipe: { ...RECIPE, volMa: { on: false } }, urgent: false, seq: 0 })
    h.turn()
    h.send({ op: 'cancel', id: 2 })
    h.send({ op: 'cancel', id: 1 })
    h.drain()
    expect(h.replies().map((r) => r.msg)).toEqual([{ id: 2, ok: false, cancelled: true }, { id: 1, ok: false, cancelled: true }])
  })
})

describe('K5 urgent first', () => {
  it('an urgent job queued after background ones runs before them', () => {
    const h = harness()
    h.send({ op: 'cols', key: 1, cols: copyColumns(barsToColumns(barsOf(500))) })
    for (const [id, urgent] of [[1, false], [2, false], [3, true]]) h.send({ op: 'frame', id, key: 1, recipe: RECIPE, urgent, seq: 0 })
    h.drain()
    expect(h.replies().map((r) => r.msg.id)).toEqual([3, 1, 2])
  })
})

describe('K6 columns, deltas, eviction', () => {
  it('a delta over a held key gives the whole columns\' frame', () => {
    const h = harness()
    const a = barsOf(2000)
    const b = Object.freeze(a.slice(0, -1).concat([Object.freeze({ ...a.at(-1), c: 1, v: 99 }), row(2000), row(2001)]))
    h.send({ op: 'frame', id: 1, key: 1, cols: copyColumns(barsToColumns(a)), recipe: RECIPE, urgent: true, seq: 0 })
    h.drain()
    const d = columnsDelta(a, b)
    expect(d.from).toBe(1999)
    h.send({ op: 'frame', id: 2, key: 2, base: 1, delta: d, recipe: RECIPE, urgent: true, seq: 0 })
    h.drain()
    const r = h.replies().find((x) => x.msg.id === 2)
    expect(materialize(r.msg.value)).toEqual(materialize(deriveFrame(barsToColumns(b), RECIPE)))
  })
  it('a key it does not hold answers missing-cols; drop forgets; a bounded number is held', () => {
    const h = harness()
    h.send({ op: 'frame', id: 1, key: 9, recipe: RECIPE, urgent: true, seq: 0 })
    h.drain()
    expect(h.replies()[0].msg).toEqual({ id: 1, ok: false, message: MISSING_COLS })
    h.send({ op: 'cols', key: 1, cols: copyColumns(barsToColumns(barsOf(10))) })
    h.send({ op: 'drop', key: 1 })
    expect(h.host.stats().held).toBe(0)
    for (let k = 1; k <= 30; k++) h.send({ op: 'cols', key: k, cols: copyColumns(barsToColumns(barsOf(10))) })
    expect(h.host.stats().held).toBe(12)
  })
})

describe('K7 ping and errors', () => {
  it('pong; a bad recipe answers an error', () => {
    const h = harness()
    h.send({ op: 'ping', id: 7 })
    h.send({ op: 'frame', id: 8, key: 1, cols: copyColumns(barsToColumns(barsOf(10))), recipe: { ...RECIPE, heikinAshi: true }, urgent: true, seq: 0 })
    h.drain()
    expect(h.replies()[0].msg).toEqual({ id: 7, ok: true, value: 'pong' })
    expect(h.replies()[1].msg.ok).toBe(false)
    expect(h.replies()[1].msg.message).toMatch(/heikinAshi/)
  })
})
