// @vitest-environment node
// ⭐ (2026-12-23, boards brief B4 + slow-device brief) THE READ SCHEDULE (./readSchedule): a board's reads leave in one worker
// message, and the answers that are not on the path of the next key wait for an idle page.
//   RS1 a linked board's 8 urgent reads, asked inside batchDeviceReads across the microtask hops the store's chains take,
//       leave in ONE `readBatch` message (8 reads, their own ids); nothing leaves as a plain read
//   RS1b (negative) outside a batch every urgent read leaves at once as its own `read`, as before
//   RS1c (negative) a batch of one read leaves as the plain `read` it always was
//   RS1d (negative) a background read asked inside a batch takes its lane, never the batch
//   RS2 a name the member typed THROUGH: its answer is cached the moment it lands (a peek finds that copy), and handed to
//       its asker only at the idle moment, the SAME copy (never null)
//   RS2b (negative) the name typed now (top), its guess (`ahead`), and a name never typed are handed over at once
//   RS2c a completion the member is not on (the second name) waits too; typed back to it, it is handed over at once
//   RS3 under a flood (one `replies` message: names typed through + the top), the top's asker gets its answer first and the
//       held ones do not run in that task
//   RS4a a read asked for in earnest while out (an urgent read of the key, Enter's) is handed over the moment it lands
//   RS4b ...and one already held is handed over at once
//   RS5 dispose hands every held answer over (its copy, not null)
//   RS6 the key '0' (readSchedule false): no batch, nothing held
//   RS7 a null from another chart's lane does not end the typing session
//   RS9 (review of #6215, MED) the reads a batch's `fn` asks SYNCHRONOUSLY leave in one message at its end, in the same task:
//       before a microtask queued inside `fn` (a React sync render) runs; reads that hop leave in a second message
//   RS10 in the batch's tail the name typed NOW is never batched: its read leaves in the call; (negative) other names wait
//   RS11 a batched read of the name typed now says `now` (the worker answers it alone, at once); (negative) others do not
//   RS12 a batched read the worker never answers times out to null on its own; its siblings are answered
//   RS13 a worker error with reads still in the batch answers them null and posts nothing
//   RS14 a FRESH urgent read of a name already off the path is never held (an ask in earnest)
//   RS15 a typing session nobody told anything for TYPED_STALE_MS is over: nothing waits for it
//   RS8 a read that says `handNow` (a cache fill: prefetch.deviceAhead) is handed over the moment it lands, a name typed
//       through included; (negative) the same name's plain read is held
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createDeviceClient } from './client'
import { batchDeviceReads, noteTypedNames, _resetReadSchedule, _setReadScheduleClock } from './readSchedule'

const COLS = (c = 1) => ({ t: new Float64Array([1, 2, 3]), o: new Float64Array([c, c, c]), h: new Float64Array([c, c, c]),
  l: new Float64Array([c, c, c]), c: new Float64Array([c, c, c]), v: new Float64Array([9, 9, 9]), build: 'b' })

function manualWorker() {
  const w = { onmessage: null, onerror: null, posted: [], terminate: vi.fn() }
  w.postMessage = (m) => { w.posted.push(m) }
  /** every read message sent, a batch's included, as `${sym}|${tf}` */
  w.allReads = () => w.posted.flatMap((m) => (m.op === 'readBatch' ? m.reads : m.op === 'read' ? [m] : []))
  w.find = (sym, tf) => w.allReads().find((x) => x.sym === sym && x.tf === tf)
  w.reply = (sym, tf, res) => ({ id: w.find(sym, tf).id, ok: true, res })
  w.answer = (sym, tf = 'D', res = COLS()) => w.onmessage({ data: w.reply(sym, tf, res) })
  return w
}
const tick = () => new Promise((r) => setTimeout(r, 0))
const hops = async (n = 12) => { for (let i = 0; i < n; i++) await Promise.resolve() }
function boot(opts = {}) {
  const w = manualWorker()
  const idles = []
  const c = createDeviceClient({ makeWorker: () => w, afterPaint: () => {}, quiet: (fn) => idles.push(fn), ...opts })
  return { w, c, idles, runIdle: () => { for (const f of idles.splice(0)) f() } }
}
/** a promise's state now, after the microtasks queued so far */
async function stateOf(p) {
  let s = 'pending'
  p.then((v) => { s = { v } }, () => { s = 'rejected' })
  await hops(30)
  return s
}
const TFS = ['1', '5', '15', '30', '60', 'D']   // the device-served timeframes a linked board reads

beforeEach(() => { _resetReadSchedule() })

describe('RS1 a board reads in one message', () => {
  it('RS1 eight urgent reads in a batch, asked over microtask hops, leave in ONE readBatch', async () => {
    const { w, c } = boot()
    const asks = [['NVDA', '1'], ['NVDA', '5'], ['NVDA', '15'], ['NVDA', '30'], ['NVDA', '60'], ['NVDA', 'D'], ['AMD', 'D'], ['AMD', '5']]
    batchDeviceReads(() => {
      asks.forEach(([s, tf], i) => {
        // each member's chain reaches the client after 1-3 hops (persist.refreshDevice, deviceStore/source.js)
        let p = Promise.resolve()
        for (let h = 0; h < 1 + (i % 3); h++) p = p.then(() => {})
        p.then(() => c.getBars(s, tf, { urgent: true }))
      })
    })
    expect(w.posted.length, 'nothing has left inside the task').toBe(0)
    await hops(20)
    const batches = w.posted.filter((m) => m.op === 'readBatch')
    expect(batches.length).toBe(1)
    expect(w.posted.filter((m) => m.op === 'read').length, 'no plain read').toBe(0)
    // (in the order they reached the client: each chain took its own hops)
    expect(batches[0].reads.map((m) => `${m.sym}|${m.tf}`).sort()).toEqual(asks.map(([s, tf]) => `${s}|${tf}`).sort())
    expect(new Set(batches[0].reads.map((m) => m.id)).size, 'each read keeps its own id').toBe(8)
    expect(batches[0].reads.every((m) => m.urgent === true)).toBe(true)
    expect(c.readScheduleStats()).toMatchObject({ batches: 1, batched: 8 })
  })

  it('RS1 ...and every member gets its own answer', async () => {
    const { w, c } = boot()
    const ps = []
    batchDeviceReads(() => { for (const tf of TFS) ps.push(c.getBars('NVDA', tf, { urgent: true })) })
    await hops(20)
    w.onmessage({ data: { type: 'replies', replies: TFS.map((tf, i) => w.reply('NVDA', tf, COLS(i + 1))) } })
    const got = await Promise.all(ps)
    expect(got.map((g) => g.c[0])).toEqual([1, 2, 3, 4, 5, 6])
  })

  it('RS1b (negative) outside a batch each urgent read leaves at once, on its own', () => {
    const { w, c } = boot()
    for (const tf of TFS) c.getBars('NVDA', tf, { urgent: true })
    expect(w.posted.filter((m) => m.op === 'read').length).toBe(6)
    expect(w.posted.some((m) => m.op === 'readBatch')).toBe(false)
  })

  it('RS1c (negative) a batch of one read leaves as a plain read', async () => {
    const { w, c } = boot()
    batchDeviceReads(() => { c.getBars('NVDA', 'D', { urgent: true }) })
    await hops(20)
    expect(w.posted.map((m) => m.op)).toEqual(['read'])
  })

  it('RS1d (negative) a background read asked inside a batch takes its own lane at once', () => {
    const { w, c } = boot()
    batchDeviceReads(() => { c.getBars('AAA', 'D'); c.getBars('BBB', 'D') })
    expect(w.posted.filter((m) => m.op === 'read').map((m) => m.sym)).toEqual(['AAA', 'BBB'])
  })
})

describe('RS2 the answers not on the path of the next key wait for an idle page', () => {
  it('RS2 a name typed through: cached at once, handed over at idle, the same copy', async () => {
    const { w, c, runIdle } = boot()
    noteTypedNames({ top: 'AAP', ahead: 'AAPL' })
    const p = c.getBars('AAP', '5', { urgent: true })
    noteTypedNames({ top: 'AAPL' })                 // the next key: AAP is typed through
    const copy = COLS(7)
    w.answer('AAP', '5', copy)
    expect(await stateOf(p), 'not handed over in the answer task').toBe('pending')
    expect(c.peekBars('AAP', '5')?.c[0], 'the copy is cached the moment it lands').toBe(7)
    // (2026-12-26, client INPUT FIRST: client.inputFirst.test.js IF2) an idle moment while the member still types past it
    // hands nothing over; the session over, the next idle moment does
    runIdle()
    expect(await stateOf(p), 'still typing past it').toBe('pending')
    noteTypedNames(null)
    runIdle()
    const s = await stateOf(p)
    expect(s.v).toBe(c.peekBars('AAP', '5'))
    expect(s.v.c[0]).toBe(7)
    expect(c.readScheduleStats()).toMatchObject({ held: 1, released: 1, early: 0 })
  })

  it('RS2b (negative) the top, its guess and a name never typed are handed over at once', async () => {
    const { w, c } = boot()
    noteTypedNames({ top: 'AAPL', ahead: 'AAPLX' })
    const a = c.getBars('AAPL', '5', { urgent: true })
    const g = c.getBars('AAPLX', '5', { urgent: true })
    const n = c.getBars('SPY', '5', { urgent: true })
    w.answer('AAPL', '5'); w.answer('AAPLX', '5'); w.answer('SPY', '5')
    expect(typeof (await stateOf(a))).toBe('object')
    expect(typeof (await stateOf(g))).toBe('object')
    expect(typeof (await stateOf(n))).toBe('object')
    expect(c.readScheduleStats().held).toBe(0)
  })

  it('RS2b (negative) with no search typing nothing waits, a name typed before included', async () => {
    const { w, c } = boot()
    noteTypedNames({ top: 'AAP' }); noteTypedNames({ top: 'AAPL' }); noteTypedNames(null)
    const p = c.getBars('AAP', '5', { urgent: true })
    w.answer('AAP', '5')
    expect(typeof (await stateOf(p))).toBe('object')
  })

  it('RS2c a completion the member is not on waits; typed back to it, it is handed over at once', async () => {
    const { w, c } = boot()
    noteTypedNames({ top: 'GOOG', others: ['GOOGL', 'GOOS'] })
    const p = c.getBars('GOOGL', 'D')               // the second name's read (background lane)
    w.answer('GOOGL', 'D')
    expect(await stateOf(p)).toBe('pending')
    noteTypedNames({ top: 'GOOGL' })                // the member typed on to it
    expect(typeof (await stateOf(p))).toBe('object')
    expect(c.readScheduleStats()).toMatchObject({ held: 1, released: 1, early: 1 })
  })
})

describe('RS3 under a flood the name typed now goes first', () => {
  it('RS3 one replies message: the top is handed over first, the typed-through ones do not run in that task', async () => {
    const { w, c, runIdle } = boot()
    const order = []
    const old = ['N', 'NV', 'NVD'].map((s) => { noteTypedNames({ top: s }); return c.getBars(s, '5', { urgent: true }).then(() => order.push(s)) })
    noteTypedNames({ top: 'NVDA' })
    const top = c.getBars('NVDA', '5', { urgent: true }).then(() => order.push('NVDA'))
    // the worker answers in the order it was asked: the typed-through names first
    w.onmessage({ data: { type: 'replies', replies: ['N', 'NV', 'NVD', 'NVDA'].map((s) => w.reply(s, '5', COLS())) } })
    await hops(8)
    expect(order).toEqual(['NVDA'])
    noteTypedNames(null)                            // (2026-12-26, INPUT FIRST IF2: held while the member types past them)
    runIdle()
    await Promise.all([...old, top])
    expect(order).toEqual(['NVDA', 'N', 'NV', 'NVD'])
  })
})

describe('RS4-RS7', () => {
  it('RS4a a read asked for in earnest while it is out is handed over the moment it lands', async () => {
    const { w, c } = boot()
    noteTypedNames({ top: 'MS' })
    const p = c.getBars('MS', 'D', { urgent: true })
    noteTypedNames({ top: 'MSFT' })
    // (a read still out when asked in earnest: marked hot, handed over the moment it lands)
    c.getBars('MS', 'D', { urgent: true })
    w.answer('MS', 'D')
    expect(typeof (await stateOf(p))).toBe('object')
  })

  it('RS4b a held answer asked for in earnest (an urgent read the cache does not answer) is handed over at once', async () => {
    const { w, c } = boot()
    noteTypedNames({ top: 'MSF' })
    const q = c.getBars('MSF', 'D', { urgent: true })
    noteTypedNames({ top: 'MSFT' })
    w.answer('MSF', 'D', { ...COLS(), through: 5 })
    expect(await stateOf(q)).toBe('pending')
    c.getBars('MSF', 'D', { urgent: true, newerThan: 10 })
    expect(typeof (await stateOf(q))).toBe('object')
  })

  it('RS5 dispose hands every held answer over, its copy (never null)', async () => {
    const { w, c } = boot()
    noteTypedNames({ top: 'T' }); noteTypedNames({ top: 'TS' })
    const p = c.getBars('TS', 'D', { urgent: true })    // asked while TS was the top
    noteTypedNames({ top: 'TSLA' })
    w.answer('TS', 'D', COLS(3))
    expect(await stateOf(p)).toBe('pending')
    c.dispose()
    const s = await stateOf(p)
    expect(s.v?.c[0]).toBe(3)
  })

  it('RS6 the key off: reads leave one by one, nothing is held', async () => {
    const { w, c } = boot({ readSchedule: () => false })
    noteTypedNames({ top: 'AAP' })
    let p
    batchDeviceReads(() => { p = c.getBars('AAP', '5', { urgent: true }); c.getBars('AAP', 'D', { urgent: true }) })
    expect(w.posted.filter((m) => m.op === 'read').length).toBe(2)
    noteTypedNames({ top: 'AAPL' })
    w.answer('AAP', '5')
    expect(typeof (await stateOf(p))).toBe('object')
    await tick()
    expect(w.posted.some((m) => m.op === 'readBatch')).toBe(false)
  })

  it('RS8 handNow is never held; (negative) the same name without it is', async () => {
    const { w, c } = boot()
    noteTypedNames({ top: 'GOO', ahead: 'GOOG' })
    const g = c.getBars('GOOG', '5', { urgent: true, handNow: true })
    const p = c.getBars('GOOG', 'D', { urgent: true })
    noteTypedNames({ top: 'NVD' })                  // GOOG is typed past
    w.answer('GOOG', '5'); w.answer('GOOG', 'D')
    expect(typeof (await stateOf(g))).toBe('object')
    expect(await stateOf(p)).toBe('pending')
  })

  it('RS7 a null from another chart\'s lane does not end the typing session; its own does', async () => {
    const { w, c } = boot()
    const me = {}, other = {}
    noteTypedNames({ top: 'AMD' }, me)
    const p = c.getBars('AMD', 'D', { urgent: true })
    noteTypedNames({ top: 'AMDL' }, me)
    noteTypedNames(null, other)
    w.answer('AMD', 'D')
    expect(await stateOf(p), 'still typing: held').toBe('pending')
    noteTypedNames(null, me)
    const q = c.getBars('AMDX', 'D', { urgent: true })
    w.answer('AMDX', 'D')
    expect(typeof (await stateOf(q)), 'the session ended: nothing waits').toBe('object')
  })
})

describe('RS9-RS15 (review of #6215)', () => {
  it('RS9 sync reads leave at the end of fn, before a microtask fn queued; hopped reads in a second message', async () => {
    const { w, c } = boot()
    let seenByRender = -1
    batchDeviceReads(() => {
      queueMicrotask(() => { seenByRender = w.posted.length })   // a React sync render queued in the keystroke's task
      for (const tf of TFS) c.getBars('NVDA', tf, { urgent: true })
      Promise.resolve().then(() => { c.getBars('AMD', '5', { urgent: true }); c.getBars('AMD', 'D', { urgent: true }) })
    })
    expect(w.posted.map((m) => m.op), 'posted in the task, before any microtask').toEqual(['readBatch'])
    expect(w.posted[0].reads.length).toBe(6)
    await hops(20)
    expect(seenByRender, 'the queued render ran after the post').toBe(1)
    expect(w.posted.map((m) => m.op)).toEqual(['readBatch', 'readBatch'])
    expect(w.posted[1].reads.map((m) => m.sym)).toEqual(['AMD', 'AMD'])
  })

  it('RS10 in the tail the top read leaves in the call; (negative) the others wait for the tail', async () => {
    const { w, c } = boot()
    noteTypedNames({ top: 'NVDA' })
    let atCall = -1
    batchDeviceReads(() => {
      Promise.resolve().then(() => { c.getBars('NVDA', '5', { urgent: true }); atCall = w.posted.length })
      Promise.resolve().then(() => { c.getBars('AMD', '5', { urgent: true }); c.getBars('AMD', 'D', { urgent: true }) })
    })
    await hops(20)
    expect(atCall).toBe(1)
    expect(w.posted[0]).toMatchObject({ op: 'read', sym: 'NVDA' })
    expect(w.posted[1].op).toBe('readBatch')
    expect(w.posted[1].reads.map((m) => m.sym)).toEqual(['AMD', 'AMD'])
  })

  it('RS11 a batched top read says now; (negative) the others do not', () => {
    const { w, c } = boot()
    noteTypedNames({ top: 'NVDA' })
    batchDeviceReads(() => { c.getBars('NVDA', '5', { urgent: true }); c.getBars('AMD', '5', { urgent: true }) })
    const r = w.posted[0].reads
    expect(r.find((m) => m.sym === 'NVDA').now).toBe(true)
    expect(r.find((m) => m.sym === 'AMD').now).toBeUndefined()
  })

  it('RS12 a batched read never answered times out to null; its siblings are answered', async () => {
    const { w, c } = boot({ readTimeoutMs: 5 })
    let ps
    batchDeviceReads(() => { ps = ['A', 'B', 'C'].map((s) => c.getBars(s, 'D', { urgent: true })) })
    w.onmessage({ data: { type: 'replies', replies: ['A', 'B'].map((s) => w.reply(s, 'D', COLS(2))) } })
    await new Promise((r) => setTimeout(r, 30))
    const got = await Promise.all(ps)
    expect(got.map((g) => g?.c?.[0] ?? null)).toEqual([2, 2, null])
    expect(c.readTimeouts()).toBe(1)
  })

  it('RS13 a worker error with reads still in the batch answers them null and posts nothing', async () => {
    const { w, c } = boot()
    let ps
    batchDeviceReads(() => {
      ps = ['A', 'B'].map((s) => c.getBars(s, 'D', { urgent: true }))
      w.onerror()
    })
    expect(await Promise.all(ps)).toEqual([null, null])
    expect(w.posted.some((m) => m.op === 'readBatch' || m.op === 'read')).toBe(false)
  })

  it('RS14 a fresh urgent read of a name already off the path is never held', async () => {
    const { w, c } = boot()
    noteTypedNames({ top: 'AAP' }); noteTypedNames({ top: 'AAPL' })
    const p = c.getBars('AAP', 'D', { urgent: true })     // asked after AAP was typed through: somebody's ask in earnest
    w.answer('AAP', 'D')
    expect(typeof (await stateOf(p))).toBe('object')
  })

  it('RS15 a stale typing session holds nothing', async () => {
    let t = 0
    _setReadScheduleClock(() => t)
    const { w, c } = boot()
    noteTypedNames({ top: 'AAP' })
    const p = c.getBars('AAP', 'D', { urgent: true })
    noteTypedNames({ top: 'AAPL' })
    t = 10_001
    w.answer('AAP', 'D')
    expect(typeof (await stateOf(p))).toBe('object')
  })
})
