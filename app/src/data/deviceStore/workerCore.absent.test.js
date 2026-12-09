// @vitest-environment node
// THE ABSENT LIST THROUGH THE WORKER (2026-12-06). Synthetic symbols only. The page asks the leader, once at start and
// after every event that can change the answer, which symbols the nightly build proved have no intraday bars (op
// `absent`: engine.absentAll, every guard the engine's). The worker's half:
//   WA1 after an ingest of a manifest that names a list: the list as the engine vouches for it, and the page is told
//       that there is one ({type: 'absent'})
//   WA2 the op is one a page may send (a follower tab's goes to the leader the same way); an unknown op is still refused
//   WA3 no list: null (before any ingest; after a manifest that names none)
import { describe, it, expect, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { createWorkerCore } from './workerCore'
import { memoryIO } from './io'
import { seedPackOf, synthBars } from './testing/fixtures'

const sha = (b) => createHash('sha256').update(b).digest('hex')
const BASE = 'https://x.test/seed/'
const MANIFEST = `${BASE}latest.json`
const ASOF = '2026-11-27'                                  // a Friday
const BUILD = '20261128T0131Z'
const settle = async (n = 60) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)) }
const rowsThrough = (day, n, seed) => {
  const [y, m, d] = day.split('-').map(Number)
  const last = Date.UTC(y, m - 1, d, 21, 0) / 1000 - 300
  return synthBars(n, { step: 300, seed, t0: last - (n - 1) * 300 })
}
function siteOf(absent) {
  const pack = seedPackOf({ AAA: rowsThrough(ASOF, 300, 3) }, { tf: '5', build: BUILD, asof: ASOF })
  return {
    manifest: { v: 1, kind: 'ffseed', build: BUILD, tfs: { '5': { url: `${BUILD}/5.ffs`, bytes: pack.length, sha256: sha(pack) } }, ...(absent ? { absent } : {}) },
    packs: { [`${BUILD}/5.ffs`]: pack },
  }
}
function edgeOf(site) {
  return vi.fn(async (url) => {
    const u = String(url)
    if (u === MANIFEST) return new Response(JSON.stringify(site.manifest))
    const name = u.slice(BASE.length)
    return site.packs[name] ? new Response(site.packs[name]) : new Response('nope', { status: 404 })
  })
}
function tab(site) {
  const clock = { t: Date.UTC(2026, 10, 28, 2, 0) }        // 21:00 ET on the as-of Friday
  const posted = []
  const waits = []
  const core = createWorkerCore({
    tabId: 'A', makeIO: async () => memoryIO(new Map()), fetchFn: edgeOf(site),
    post: (m) => posted.push(m), now: () => clock.t, engineOpts: { now: () => clock.t },
    jitterMs: 600_000, random: () => 0.5,
    wait: (ms) => new Promise((resolve) => { waits.push({ ms, resolve }) }),
  })
  let n = 0
  const send = async (msg) => {
    const id = `A${++n}`
    await core.onMessage({ ...msg, id })
    return posted.find((m) => m.id === id)
  }
  const ask = async (msg) => (await send(msg))?.res
  const ingest = async () => {
    await ask({ op: 'ingest', manifestUrl: MANIFEST })
    await settle()
    for (const w of waits.splice(0)) w.resolve()
    return core.ingesting()
  }
  return { core, ask, send, ingest, posted }
}
const LIST = { asof: ASOF, tfs: ['5', '15', '30', '60'], symbols: ['AAA', 'GONE', 'NOBARS'] }

describe('the absent list through the worker', () => {
  it('WA1 after an ingest: the list as the engine vouches for it, and the page is told there is one', async () => {
    const A = tab(siteOf(LIST))
    await A.ingest()
    const res = await A.ask({ op: 'absent' })
    expect(res).toEqual({ tfs: { '5': { asof: ASOF, until: Date.UTC(2026, 10, 30, 8, 0), symbols: ['GONE', 'NOBARS'] } } })
    expect(A.posted.filter((m) => m.type === 'event' && m.event?.type === 'absent')).toHaveLength(1)
    A.core.close()
  })

  it('WA2 the op is one a page may send; an unknown op is still refused', async () => {
    const A = tab(siteOf(LIST))
    await A.ingest()
    expect(await A.send({ op: 'absent' })).toMatchObject({ ok: true })
    expect(await A.send({ op: 'absent-not' })).toMatchObject({ ok: false, error: 'unknown op absent-not' })
    A.core.close()
  })

  it('WA3 no list: null', async () => {
    const A = tab(siteOf(null))
    expect(await A.ask({ op: 'absent' })).toBeNull()
    await A.ingest()
    expect(await A.ask({ op: 'read', sym: 'AAA', tf: '5' }), 'NON-VACUITY: the pack is held').toBeTruthy()
    expect(await A.ask({ op: 'absent' })).toBeNull()
    expect(A.posted.filter((m) => m.type === 'event' && m.event?.type === 'absent')).toEqual([])
    A.core.close()
  })
})
