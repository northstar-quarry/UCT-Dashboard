// @vitest-environment node
// ⭐ (2026-12-23, ./readSchedule) THE WORKER'S HALF OF A BOARD'S BATCH: `{op:'readBatch', reads:[...]}`.
//   RB1 the reads that settle together are answered in ONE `replies` message, each under its own id
//   RB2 each answer equals the plain `read` of the same key (rows, build, times stamped: r <= s <= o <= e <= p)
//   RB3 (negative) a plain `read` is answered as it always was (its own message, no `replies`)
//   RB4 a read that fails (no such symbol) answers null in the batch and never holds the others
//   RB5 (review of #6215) a read marked `now` (the name typed now) is answered ALONE, as a plain answer, at once: never in
//       the siblings' `replies`; (negative) the unmarked ones still go together
//   RB6 createReplyBatcher: a `now` reply is posted in the call, no straggler wait armed for it; a read that never settles
//       (stuck) holds nobody: its siblings leave at the straggler timer; (negative) all settled: one message, no timer
//   RB7 a batched read is the SAME leader request as the plain read (one builder: `piece: true` reaches it, which a hand copy
//       of the fields could drop): a symbol no pack holds asks the edge's piece from a batch exactly as from a plain read;
//       (negative) without `piece`, from neither
import { describe, it, expect, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { createWorkerCore, createReplyBatcher, BATCH_STRAGGLER_MS } from './workerCore'
import { memoryIO } from './io'
import { seedPackOf, synthBars } from './testing/fixtures'

const sha = (b) => createHash('sha256').update(b).digest('hex')
const BASE = 'https://x.test/seed/'
const MANIFEST = `${BASE}latest.json`
const ASOF = '2026-11-27'
const BUILD = '20261128T0131Z'
const settle = async (n = 60) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)) }
const rowsThrough = (day, n, seed) => {
  const [y, m, d] = day.split('-').map(Number)
  const last = Date.UTC(y, m - 1, d, 21, 0) / 1000 - 300
  return synthBars(n, { step: 300, seed, t0: last - (n - 1) * 300 })
}
function tab() {
  const pack = seedPackOf({ AAA: rowsThrough(ASOF, 300, 3), BBB: rowsThrough(ASOF, 200, 5), CCC: rowsThrough(ASOF, 100, 7) }, { tf: '5', build: BUILD, asof: ASOF })
  const manifest = { v: 1, kind: 'ffseed', build: BUILD, tfs: { '5': { url: `${BUILD}/5.ffs`, bytes: pack.length, sha256: sha(pack) } } }
  const fetchFn = vi.fn(async (url) => {
    const u = String(url)
    if (u === MANIFEST) return new Response(JSON.stringify(manifest))
    return u.slice(BASE.length) === `${BUILD}/5.ffs` ? new Response(pack) : new Response('nope', { status: 404 })
  })
  const clock = { t: Date.UTC(2026, 10, 28, 2, 0) }
  const posted = []
  const waits = []
  const core = createWorkerCore({
    tabId: 'A', makeIO: async () => memoryIO(new Map()), fetchFn, post: (m) => posted.push(m), now: () => clock.t,
    engineOpts: { now: () => clock.t }, jitterMs: 600_000, random: () => 0.5,
    wait: (ms) => new Promise((resolve) => { waits.push({ ms, resolve }) }),
  })
  let n = 0
  const send = async (msg) => { const id = `A${++n}`; await core.onMessage({ ...msg, id }); return posted.find((m) => m.id === id) }
  const ingest = async () => { await send({ op: 'ingest', manifestUrl: MANIFEST }); await settle(); for (const w of waits.splice(0)) w.resolve(); await core.ingesting() }
  return { core, send, ingest, posted, fetchFn }
}
const plain = (res) => (res ? { t: [...res.t], c: [...res.c], v: [...res.v], build: res.build } : null)

describe('a board batch in the worker', () => {
  it('RB1 + RB2 one replies message, each answer the plain read\'s', async () => {
    const A = tab()
    await A.ingest()
    const singles = {}
    for (const s of ['AAA', 'BBB', 'CCC']) singles[s] = plain((await A.send({ op: 'read', sym: s, tf: '5', urgent: true })).res)
    expect(singles.AAA?.t.length, 'NON-VACUITY: the pack answers').toBe(300)
    const before = A.posted.length
    await A.core.onMessage({ op: 'readBatch', id: 'B1', reads: ['AAA', 'BBB', 'CCC'].map((s, i) => ({ op: 'read', id: `R${i}`, sym: s, tf: '5', urgent: true })) })
    await settle(10)
    const after = A.posted.slice(before)
    expect(after.length, 'one message for the batch').toBe(1)
    expect(after[0].type).toBe('replies')
    expect(after[0].id, 'the batch itself has no answer of its own').toBeUndefined()
    const byId = Object.fromEntries(after[0].replies.map((r) => [r.id, r]))
    expect(Object.keys(byId).sort()).toEqual(['R0', 'R1', 'R2'])
    ;['AAA', 'BBB', 'CCC'].forEach((s, i) => {
      expect(byId[`R${i}`].ok).toBe(true)
      expect(plain(byId[`R${i}`].res)).toEqual(singles[s])
      const { r, s: sv, o, e, p } = byId[`R${i}`].tm
      expect(r <= sv && sv <= o && o <= e && e <= p).toBe(true)
    })
    A.core.close()
  })

  it('RB3 (negative) a plain read is its own message', async () => {
    const A = tab()
    await A.ingest()
    const m = await A.send({ op: 'read', sym: 'AAA', tf: '5', urgent: true })
    expect(m.res?.t?.length).toBe(300)
    expect(A.posted.some((x) => x.type === 'replies')).toBe(false)
    A.core.close()
  })

  it('RB4 a symbol no pack holds answers null in the batch; the others are answered with it', async () => {
    const A = tab()
    await A.ingest()
    const before = A.posted.length
    await A.core.onMessage({ op: 'readBatch', id: 'B2', reads: [{ op: 'read', id: 'X0', sym: 'ZZZ', tf: '5', urgent: true }, { op: 'read', id: 'X1', sym: 'AAA', tf: '5', urgent: true }] })
    await settle(10)
    const reps = A.posted.slice(before).flatMap((m) => m.replies || [])
    expect(reps.find((r) => r.id === 'X0')?.res).toBeNull()
    expect(reps.find((r) => r.id === 'X1')?.res?.t?.length).toBe(300)
    A.core.close()
  })
})

describe('review of #6215', () => {
  it('RB5 a now read is answered alone at once; the others together', async () => {
    const A = tab()
    await A.ingest()
    const before = A.posted.length
    await A.core.onMessage({ op: 'readBatch', id: 'B3', reads: [
      { op: 'read', id: 'N0', sym: 'AAA', tf: '5', urgent: true, now: true },
      { op: 'read', id: 'N1', sym: 'BBB', tf: '5', urgent: true }, { op: 'read', id: 'N2', sym: 'CCC', tf: '5', urgent: true }] })
    await settle(10)
    const after = A.posted.slice(before)
    const alone = after.find((m) => m.id === 'N0')
    expect(alone?.ok, 'the now read is its own plain answer').toBe(true)
    expect(alone.res?.t?.length).toBe(300)
    const reps = after.filter((m) => m.type === 'replies')
    expect(reps.flatMap((m) => m.replies.map((r) => r.id)).sort()).toEqual(['N1', 'N2'])
    expect(reps.length, 'the others in one message').toBe(1)
    A.core.close()
  })

  it('RB6 the batcher: now at once; a stuck read holds nobody; all settled is one message', () => {
    const posted = []
    const timers = []
    const mk = (n) => createReplyBatcher({ post: (m) => posted.push(m), n, setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length }, clearTimer: () => {} })
    const s1 = mk(3)
    s1({ id: 'T', ok: true, res: null }, true)
    expect(posted.map((m) => m.id), 'posted in the call').toEqual(['T'])
    expect(timers.length, 'no wait armed for it').toBe(0)
    s1({ id: 'A', ok: true, res: null })                 // C never settles (stuck)
    expect(timers.length).toBe(1)
    expect(timers[0].ms).toBe(BATCH_STRAGGLER_MS)
    timers[0].fn()
    expect(posted.slice(1).map((m) => m.id ?? m.type)).toEqual(['A'])
    posted.length = 0; timers.length = 0
    const s2 = mk(2)
    s2({ id: 'A', ok: true, res: null }); s2({ id: 'B', ok: true, res: null })
    expect(posted.length).toBe(1)
    expect(posted[0].replies.map((r) => r.id)).toEqual(['A', 'B'])
  })

  it('RB7 a batched read is the plain read\'s request (piece:true reaches it)', async () => {
    const A = tab()
    await A.ingest()
    const edgeAsks = () => A.fetchFn.mock.calls.map(([u]) => String(u)).filter((u) => u !== MANIFEST && !u.endsWith('.ffs')).length
    const e0 = edgeAsks()
    await A.send({ op: 'read', sym: 'ZZA', tf: '5', urgent: true })
    await settle(10)
    expect(edgeAsks(), '(negative) no piece asked: no edge ask').toBe(e0)
    await A.send({ op: 'read', sym: 'ZZB', tf: '5', urgent: true, piece: true })
    await settle(10)
    const e1 = edgeAsks()
    expect(e1, 'NON-VACUITY: a plain piece read asks the edge').toBe(e0 + 1)
    await A.core.onMessage({ op: 'readBatch', id: 'B4', reads: [{ op: 'read', id: 'E0', sym: 'ZZC', tf: '5', urgent: true, piece: true },
      { op: 'read', id: 'E1', sym: 'ZZD', tf: '5', urgent: true }] })
    await settle(10)
    expect(edgeAsks(), 'the batched piece read asks the edge too; its sibling does not').toBe(e1 + 1)
    A.core.close()
  })
})
