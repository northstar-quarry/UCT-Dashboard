// @vitest-environment node
// THE EXTENDED-HOURS EXT PACKS THROUGH THE LEADER (2026-12-13; engine.ethExtPacks.test.js has the engine's rules). The page asks
// for 'e5'; a ticker only the extended-hours EXT pack holds is answered from it (marked `ext`, its build), the page's ext switch
// off asks for none and reads none, and a ticker of the extended-hours pack is answered from that pack as before.
import { describe, it, expect, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { createWorkerCore } from './workerCore'
import { memoryIO } from './io'
import { seedPackOf, synthBars } from './testing/fixtures'

const sha = (b) => createHash('sha256').update(b).digest('hex')
const BASE = 'https://x.test/seed/'
const MANIFEST = `${BASE}latest.json`
const settle = async (n = 60) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)) }
const ASOF = '2026-11-27'
// the as-of session's 04:00 .. 20:00 ET at 5m
const rows = (seed) => synthBars(192, { step: 300, seed, t0: Date.UTC(2026, 10, 27, 9, 0) / 1000 })
const rth = (seed) => rows(seed).filter((b) => { const m = (b.t / 60 - 9 * 60 - 30 + 24 * 60 * 2) % (24 * 60); return m >= 5 * 60 && m < 11.5 * 60 })

function siteOf() {
  const packs = {
    'b1/5.ffs': seedPackOf({ AAA: rth(3) }, { tf: '5', build: 'b1', asof: ASOF }),
    'b1/ext/5.ffs': seedPackOf({ SMALL: rth(7) }, { tf: '5', build: 'b1', asof: ASOF }),
    'eth/h1/5.ffs': seedPackOf({ AAA: rows(3) }, { tf: '5', build: 'h1', asof: ASOF }),
    'eth/h1/ext/5.ffs': seedPackOf({ SMALL: rows(7) }, { tf: '5', build: 'h1', asof: ASOF }),
  }
  const e = (k, extra = {}) => ({ url: k.replace(/^eth\//, ''), bytes: packs[k].length, sha256: sha(packs[k]), complete: { proven: true }, ...extra })
  const docs = {
    [MANIFEST]: { v: 1, kind: 'ffseed', build: 'b1', tfs: { 5: { ...e('b1/5.ffs'), url: 'b1/5.ffs' } }, ext: { 5: { ...e('b1/ext/5.ffs'), url: 'b1/ext/5.ffs' } } },
    [`${BASE}eth/latest.json`]: { v: 1, kind: 'ffseed', session: 'eth', build: 'h1', tfs: { 5: e('eth/h1/5.ffs') }, ext: { 5: e('eth/h1/ext/5.ffs', { build: 'h1' }) } },
  }
  const fetchFn = vi.fn(async (url) => {
    const u = String(url)
    if (docs[u]) return new Response(JSON.stringify(docs[u]))
    const name = u.slice(BASE.length)
    return packs[name] ? new Response(packs[name]) : new Response('nope', { status: 404 })
  })
  fetchFn.asked = () => fetchFn.mock.calls.map((c) => String(c[0]).slice(BASE.length))
  return fetchFn
}

function tab(fetchFn) {
  const posted = []
  const clock = { t: Date.UTC(2026, 10, 28, 2, 0) }                       // 21:00 ET on the as-of Friday
  const core = createWorkerCore({
    tabId: 'A', makeIO: async () => memoryIO(new Map()), fetchFn, post: (m) => posted.push(m), now: () => clock.t,
    engineOpts: { now: () => clock.t }, jitterMs: 0, random: () => 0.5, wait: async () => {},
  })
  let n = 0
  const ask = async (msg) => { const id = `A${++n}`; await core.onMessage({ ...msg, id }); return posted.find((m) => m.id === id)?.res }
  return { core, ask }
}

describe('the extended-hours ext packs through the leader', () => {
  it('a ticker only their EXT pack holds is answered from it; one the extended-hours pack holds, from that pack', async () => {
    const edge = siteOf()
    const A = tab(edge)
    await A.ask({ op: 'ingest', manifestUrl: MANIFEST, eth: true })
    await A.core.ingesting()
    await settle()
    expect(edge.asked()).toContain('eth/h1/ext/5.ffs')
    const small = await A.ask({ op: 'read', sym: 'SMALL', tf: 'e5' })
    expect([small?.ext, small?.build, small?.t.length]).toEqual([true, 'h1', 192])
    expect(await A.ask({ op: 'why', sym: 'SMALL', tf: 'e5' })).toMatch(/^ext:/)
    const aaa = await A.ask({ op: 'read', sym: 'AAA', tf: 'e5' })
    expect([aaa?.ext, aaa?.build, aaa?.t.length]).toEqual([undefined, 'h1', 192])
    expect(await A.ask({ op: 'read', sym: 'SMALL', tf: 'e5', ext: false }), 'the page\'s ext packs off: not read').toBeNull()
  })

  it('the page\'s ext packs off: theirs are not asked for', async () => {
    const edge = siteOf()
    const A = tab(edge)
    await A.ask({ op: 'ingest', manifestUrl: MANIFEST, eth: true, ext: false })
    await A.core.ingesting()
    await settle()
    expect(edge.asked()).toContain('eth/h1/5.ffs')
    expect(edge.asked().filter((u) => u.includes('ext/'))).toEqual([])
  })
})
