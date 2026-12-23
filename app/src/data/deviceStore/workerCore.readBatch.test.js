// @vitest-environment node
// ⭐ (2026-12-23, ./readSchedule) THE WORKER'S HALF OF A BOARD'S BATCH: `{op:'readBatch', reads:[...]}`.
//   RB1 the reads that settle together are answered in ONE `replies` message, each under its own id
//   RB2 each answer equals the plain `read` of the same key (rows, build, times stamped: r <= s <= o <= e <= p)
//   RB3 (negative) a plain `read` is answered as it always was (its own message, no `replies`)
//   RB4 a read that fails (no such symbol) answers null in the batch and never holds the others
import { describe, it, expect, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { createWorkerCore } from './workerCore'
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
  return { core, send, ingest, posted }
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
