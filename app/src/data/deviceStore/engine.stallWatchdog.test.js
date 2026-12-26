// @vitest-environment node
// ⭐ (2026-12-26) THE NO-PROGRESS WATCHDOG (engine DOWNLOAD_STALL_MS / DOWNLOAD_RETRIES; rig c-d5t, PR #6536). A pack whose
// response or next chunk stops arriving WITHOUT an error used to hold `reader.read()` forever: that ingest never ended, and
// the leader runs one at a time, so every later pack waited for a page reload. Now:
//   (a) a hanging body is aborted after stallMs, its bytes kept (.prog), and the SAME ingest asks for the rest (Range);
//   (b) a response that never comes is the same;
//   (c) a busy pause (the body not read on purpose while a chart reads) is never a stall, however long it lasts;
//   (d) a connection that stays dead ends the ingest after 1 + DOWNLOAD_RETRIES tries, its bytes kept for the next one;
//   (e) the caller's own abort (a D first seed yielding) is never retried here;
// and the M7 backoff is no longer a transient failure's price:
//   (f) a body that ENDS short the first time is a cut: kept, resumed, no backoff;
//   (g) a resume the edge answers 416 (the object is shorter than the manifest) is the bad pack, recorded;
//   (h) a file put together across resumes that fails its sha256 is taken once more from byte 0, unrecorded; one that
//       fails downloaded in one go is still recorded (engine.operations.test.js, M7);
//   (i) a delta whose body stalls ends too: the full pack is the fallback, as on any doubt about a delta.
import { describe, it, expect, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { Buffer } from 'node:buffer'
import FIX from './__fixtures__/ffseed_delta.json'
import * as E from './engine'
import { memoryIO } from './io'
import { seedPackOf, synthBars } from './testing/fixtures'

const { createDeviceEngine } = E
const sha = (b) => createHash('sha256').update(b).digest('hex')
const T0 = Date.UTC(2026, 10, 18, 23, 0)
const STALL = 40
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const DAY = 86400
const D0 = Date.UTC(2025, 0, 6) / 1000
function dailyRows(n, seed = 1) {
  const days = []
  for (let t = D0; days.length < n; t += DAY) { const wd = new Date(t * 1000).getUTCDay(); if (wd !== 0 && wd !== 6) days.push(t) }
  return synthBars(n, { seed }).map((r, i) => ({ ...r, t: days[i] }))
}
const PACK = seedPackOf({ AAPL: dailyRows(350, 1), MSFT: dailyRows(350, 2), NVDA: dailyRows(350, 3) }, { build: 'b1' })
const ENTRY = { tf: 'D', url: 'u', bytes: PACK.length, sha256: sha(PACK), build: 'b1' }
const CUT = 2048
const packFiles = (disk) => [...disk.keys()].filter((n) => /\.(pack|ok|prog)$/.test(n)).sort()

const chunksOf = (bytes) => {
  const out = []
  for (let i = 0; i < bytes.length; i += 1024) out.push(bytes.slice(i, Math.min(bytes.length, i + 1024)))
  return out
}
const startOf = (init) => { const m = /bytes=(\d+)-/.exec(init?.headers?.Range || ''); return m ? Number(m[1]) : 0 }
const answer = (bytes, start, body) => new Response(body, start
  ? { status: 206, headers: { 'content-range': `bytes ${start}-${bytes.length - 1}/${bytes.length}` } } : { status: 200 })
/** A body that sends `bytes` up to `cutAt`, then nothing more, ever (no error, no end): the stall. */
const hangingBody = (bytes, cutAt) => {
  const chunks = chunksOf(bytes.subarray(0, cutAt))
  return new ReadableStream({ pull(ctl) { if (chunks.length) { ctl.enqueue(chunks.shift()); return undefined } return new Promise(() => {}) } })
}
const wholeBody = (bytes) => {
  const chunks = chunksOf(bytes)
  return new ReadableStream({ pull(ctl) { if (chunks.length) ctl.enqueue(chunks.shift()); else ctl.close() } })
}

/** An edge whose `plan[i]` says how the i-th request is answered ('hang' | 'never' | 'short' | 'ok' | '416'); 'ok' after. */
function plannedEdge(plan, bytes = PACK) {
  const calls = []
  const fetchFn = vi.fn(async (url, init = {}) => {
    const how = plan[calls.length] ?? 'ok'
    calls.push({ how, start: startOf(init), signal: init.signal })
    const start = startOf(init)
    const part = bytes.subarray(start)
    if (how === 'never') return new Promise(() => {})
    if (how === '416') return new Response('', { status: 416 })
    if (how === 'hang') return answer(bytes, start, hangingBody(part, Math.min(CUT, part.length - 1)))
    if (how === 'short') return answer(bytes, start, wholeBody(part.subarray(0, CUT)))
    return answer(bytes, start, wholeBody(part))
  })
  fetchFn.calls = calls
  return fetchFn
}
const engineOf = (disk, fetchFn, o = {}) => createDeviceEngine({ now: () => T0, io: memoryIO(disk), fetchFn, stallMs: STALL, ...o })

describe('the no-progress watchdog (DOWNLOAD_STALL_MS)', () => {
  it('pins: 45 s, and two retries within one ingest', () => {
    expect(E.DOWNLOAD_STALL_MS).toBe(45_000)
    expect(E.DOWNLOAD_RETRIES).toBe(2)
  })

  it('(a) a body that stops arriving: aborted, its bytes kept, and the SAME ingest resumes from them (Range)', async () => {
    expect(PACK.length).toBeGreaterThan(4 * CUT)
    const disk = new Map()
    const edge = plannedEdge(['hang'])
    const eng = engineOf(disk, edge)
    expect(await eng.ingest(ENTRY)).toMatchObject({ tf: 'D', status: 'ingested', build: 'b1' })
    expect(edge.calls.map((c) => [c.how, c.start])).toEqual([['hang', 0], ['ok', CUT]])
    expect(edge.calls[0].signal?.aborted).toBe(true)                    // the stalled request was aborted
    expect(eng.downloads()).toMatchObject({ stalls: 1, retries: 1, lastStall: { slot: 'D', have: CUT, what: 'ingest' } })
    expect(eng.ingestState().bad).toEqual({})                           // never a bad pack
    expect(packFiles(disk)).toEqual(['D.1.ok', 'D.1.pack'])
  })

  it('(b) a response that never comes is a stall too, asked again in the same ingest', async () => {
    const edge = plannedEdge(['never'])
    const eng = engineOf(new Map(), edge)
    expect(await eng.ingest(ENTRY)).toMatchObject({ status: 'ingested' })
    expect(edge.calls.map((c) => c.how)).toEqual(['never', 'ok'])
    expect(eng.downloads().stalls).toBe(1)
  })

  it('(c) a busy pause is never a stall: the body unread on purpose for many times stallMs, then it finishes in one request', async () => {
    let busyLeft = 40                                                   // 40 pause steps of 10 ms: 400 ms, ten times STALL
    const edge = plannedEdge([])
    const eng = engineOf(new Map(), edge, {
      busy: () => busyLeft > 0, pauseStepMs: 10, pauseMaxMs: 1_000,
      pauseWait: async (ms) => { busyLeft--; await sleep(ms) },
    })
    expect(await eng.ingest(ENTRY)).toMatchObject({ status: 'ingested' })
    expect(busyLeft).toBe(0)                                            // the pause really happened
    expect(edge).toHaveBeenCalledTimes(1)
    expect(eng.downloads()).toMatchObject({ stalls: 0, retries: 0 })
  })

  it('(d) a connection that stays dead: 1 + DOWNLOAD_RETRIES tries, then the ingest ENDS (a StallError), its bytes kept for the next', async () => {
    const disk = new Map()
    const edge = plannedEdge(['hang', 'hang', 'hang'])
    const eng = engineOf(disk, edge)
    const err = await eng.ingest(ENTRY).catch((e) => e)
    expect(err).toBeInstanceOf(E.StallError)
    expect(edge.calls.map((c) => c.start)).toEqual([0, CUT, 2 * CUT])   // each try resumed from the last one's bytes
    expect(packFiles(disk)).toEqual(['D.1.pack', 'D.1.prog'])           // kept: never discarded
    // the next ingest (the next ask: a re-check, a page load) resumes from them
    expect(await eng.ingest(ENTRY)).toMatchObject({ status: 'ingested' })
    expect(edge.calls.at(-1)).toMatchObject({ how: 'ok', start: 3 * CUT })
  })

  it('(d) CONTROL: stallMs 0 is no watchdog (the option the rails above turn on is the one that acts)', async () => {
    const edge = plannedEdge(['hang'])
    const eng = engineOf(new Map(), edge, { stallMs: 0 })
    const p = eng.ingest(ENTRY)
    const first = await Promise.race([p.then(() => 'settled', () => 'settled'), sleep(6 * STALL).then(() => 'hung')])
    expect(first).toBe('hung')
  })

  it('(e) the caller\'s own abort is not retried: one request, and the ingest rejects', async () => {
    const ctl = new AbortController()
    const fetchFn = vi.fn(async () => {
      const chunks = chunksOf(PACK)
      return new Response(new ReadableStream({
        pull(c) { if (chunks.length) c.enqueue(chunks.shift()); if (chunks.length < 10) ctl.abort() },
      }), { status: 200 })
    })
    const eng = engineOf(new Map(), fetchFn)
    await expect(eng.ingest(ENTRY, { signal: ctl.signal })).rejects.toThrow(/aborted/)
    expect(fetchFn).toHaveBeenCalledTimes(1)
    expect(eng.downloads().retries).toBe(0)
  })

  it('(e) ...nor a stall that fires after it (a body that ignores the abort): one request, and the ingest rejects', async () => {
    const ctl = new AbortController()
    const fetchFn = vi.fn(async () => {
      let sent = false
      return new Response(new ReadableStream({
        pull(c) { if (!sent) { sent = true; c.enqueue(PACK.slice(0, CUT)); return undefined } setTimeout(() => ctl.abort(), 5); return new Promise(() => {}) },
      }), { status: 200 })
    })
    const eng = engineOf(new Map(), fetchFn)
    await expect(eng.ingest(ENTRY, { signal: ctl.signal })).rejects.toBeInstanceOf(E.StallError)
    expect(fetchFn).toHaveBeenCalledTimes(1)
    expect(eng.downloads()).toMatchObject({ stalls: 1, retries: 0 })
  })
})

describe('the M7 backoff is not the price of a transient failure', () => {
  it('(f) a body that ENDS short once is a cut: kept, resumed in the same ingest, no backoff', async () => {
    const disk = new Map()
    const edge = plannedEdge(['short'])
    const eng = engineOf(disk, edge)
    expect(await eng.ingest(ENTRY)).toMatchObject({ status: 'ingested' })
    expect(edge.calls.map((c) => [c.how, c.start])).toEqual([['short', 0], ['ok', CUT]])
    expect(eng.ingestState().bad).toEqual({})
  })

  it('(g) a resume the edge answers 416: the object is shorter than the manifest, recorded (backoff 1 h)', async () => {
    const disk = new Map()
    const edge = plannedEdge(['short', '416'])
    const eng = engineOf(disk, edge)
    await expect(eng.ingest(ENTRY)).rejects.toThrow(/no bytes from 2048/)
    expect(eng.ingestState().bad.D).toMatchObject({ build: 'b1', tries: 1, until: T0 + E.BAD_PACK_RETRY_MS[0] })
    expect(packFiles(disk)).toEqual([])
  })

  it('(h) a file put together across resumes that fails its sha256: taken once more from byte 0 in the same ingest, unrecorded', async () => {
    const disk = new Map()
    // a reload left a partial of THIS entry on disk whose bytes are not the object's (another copy answered the range)
    const pre = memoryIO(disk)
    const prog = await pre.open('D.1.prog', { create: true })
    prog.write(new TextEncoder().encode(JSON.stringify({ build: 'b1', sha256: ENTRY.sha256, bytes: ENTRY.bytes, url: 'u' })), 0); prog.close()
    const part = await pre.open('D.1.pack', { create: true })
    const wrong = PACK.slice(0, CUT); wrong[7] ^= 0xff
    part.write(wrong, 0); part.close()
    const edge = plannedEdge([])
    const eng = engineOf(disk, edge)
    expect(await eng.ingest(ENTRY)).toMatchObject({ status: 'ingested' })
    expect(edge.calls.map((c) => c.start)).toEqual([CUT, 0])           // the resume, then the whole file
    expect(eng.ingestState().bad).toEqual({})
    expect(eng.downloads().retries).toBe(1)
  })
})

describe('(i) the delta path is watched too', () => {
  it('a delta whose body stops arriving is given up after stallMs, and the full pack is taken instead', async () => {
    const C = FIX.cases['5']
    const bytesOf = (b64) => new Uint8Array(Buffer.from(b64, 'base64'))
    const base = bytesOf(C.base), next = bytesOf(C.new), delta = bytesOf(C.delta)
    const abs = (u) => 'https://x.test' + u
    const baseEntry = { tf: '5', build: FIX.base_build, url: abs(C.base_entry.url), bytes: base.length, sha256: sha(base) }
    const newEntry = { tf: '5', build: FIX.build, ...C.entry, url: abs(C.entry.url), delta: { ...C.entry.delta, url: abs(C.entry.delta.url) } }
    const files = { [baseEntry.url]: base, [newEntry.url]: next }
    const urls = []
    const fetchFn = vi.fn(async (url) => {
      urls.push(url)
      if (url === newEntry.delta.url) return new Response(hangingBody(delta, Math.min(64, delta.length - 1)), { status: 200 })
      return new Response(wholeBody(files[url]), { status: 200 })
    })
    const eng = createDeviceEngine({ now: () => Date.UTC(2026, 10, 19, 23, 0), io: memoryIO(new Map()), fetchFn, stallMs: STALL })
    expect(await eng.ingest(baseEntry)).toMatchObject({ status: 'ingested', via: 'full' })
    const r = await eng.ingest(newEntry)
    expect(r).toMatchObject({ status: 'ingested', via: 'full', build: FIX.build })
    expect(r.delta).toMatch(/sent nothing for 40 ms/)
    expect(urls).toEqual([baseEntry.url, newEntry.delta.url, newEntry.url])
    expect(eng.downloads()).toMatchObject({ stalls: 1, lastStall: { what: 'delta' } })
  })
})
