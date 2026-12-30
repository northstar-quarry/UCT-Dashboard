// @vitest-environment node
// ⭐ (2026-12-30, ./aheadMemory) A TYPED TEXT'S COMPLETIONS NEVER STAND IN FRONT OF A READ SOMEBODY WAITS FOR (workerCore _manyAhead).
// The worker here has ONE thread on a clock of its own: every task runs in the order it was queued, a message is queued when it is sent,
// a yield when it is made, and every copy read costs COPY_MS of the thread.
//   AT1 letters 40 ms apart (a fast typist), three timeframes of eight names out: the deciding letter's own read is answered within one
//       copy's time of its message, as without them; so is a press's
//   AT2 the completions are all answered, right, one timeframe after the other in the order asked
//   AT3 (negative) a plain many-read is read in one go, as before
import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import { createWorkerCore } from './workerCore'
import { memoryIO } from './io'
import { seedPackOf, synthBars } from './testing/fixtures'

const COPY_MS = 3        // (a slow PC's worker: 1 to 3 ms a copy)
const NAMES = ['NVAA', 'NVBB', 'NVCC', 'NVDD', 'NVEE', 'NVFF', 'NVGG', 'NVHH']
const TFS = ['5', '15', '60']
const sha = (b) => createHash('sha256').update(b).digest('hex')
const BASE = 'https://x.test/seed/'
const BUILD = '20261128T0131Z'
const settle = async (n = 60) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)) }

async function thread() {
  const last = Date.UTC(2026, 10, 27, 21, 0) / 1000
  const files = {}
  const tfs = {}
  for (const tf of TFS) {
    const step = Number(tf) * 60
    const pack = seedPackOf(Object.fromEntries([...NAMES, 'NVDA', 'SPY'].map((s, i) => [s, synthBars(50 + i, { step, seed: i + 1, t0: last - step - (49 + i) * step })])), { tf, build: BUILD, asof: '2026-11-27' })
    files[`${BASE}${BUILD}/${tf}.ffs`] = pack
    tfs[tf] = { url: `${BUILD}/${tf}.ffs`, bytes: pack.length, sha256: sha(pack) }
  }
  const fetchFn = async (url) => {
    if (String(url) === `${BASE}latest.json`) return new Response(JSON.stringify({ v: 1, kind: 'ffseed', build: BUILD, tfs }))
    return files[String(url)] ? new Response(files[String(url)]) : new Response('nope', { status: 404 })
  }
  // the thread
  let clock = 0
  let running = false
  const tasks = []           // {at, fn}, run in the order they were queued
  const queue = (at, fn) => { tasks.push({ at, fn, n: tasks.length }); tasks.sort((a, b) => a.at - b.at || a.n - b.n) }
  const yieldTask = () => (running ? new Promise((r) => queue(clock, r)) : new Promise((r) => setTimeout(r, 0)))
  const answers = []
  const waits = []
  const core = createWorkerCore({
    tabId: 'A', makeIO: async () => memoryIO(new Map()), fetchFn, now: () => Date.UTC(2026, 10, 28, 2, 0),
    post: (m) => { if (m.id != null) answers.push({ id: m.id, at: clock, ok: m.ok, res: m.res }) },
    engineOpts: { now: () => Date.UTC(2026, 10, 28, 2, 0) }, jitterMs: 600_000, random: () => 0.5, yieldTask,
    wait: (ms) => new Promise((resolve) => { waits.push({ ms, resolve }) }),
  })
  await core.onMessage({ op: 'ingest', id: 'seed', manifestUrl: `${BASE}latest.json` })
  await settle(); for (const w of waits.splice(0)) w.resolve(); await core.ingesting()
  const engine = core.engine()
  const read = engine.read
  const order = []
  engine.read = (s, tf, o) => { if (running) { clock += COPY_MS; order.push(`${tf}:${s}`) } return read.call(engine, s, tf, o) }
  return {
    order,
    send: (at, msg) => queue(at, () => { core.onMessage(msg) }),
    async run() {
      running = true
      while (tasks.length) { const t = tasks.shift(); clock = Math.max(clock, t.at); t.fn(); for (let i = 0; i < 200; i++) await Promise.resolve() }
      running = false
    },
    at: (id) => answers.find((a) => a.id === id)?.at,
    res: (id) => answers.find((a) => a.id === id)?.res,
  }
}
const ahead = (T, at, names = NAMES) => TFS.forEach((tf) => T.send(at, { op: 'readMany', id: `a${tf}`, syms: names, tf, ahead: true }))

describe('a typed text\'s completions in the worker', () => {
  it('AT1 the deciding letter 40 ms later, and a press, wait for one copy at most', async () => {
    const without = await thread()
    without.send(40, { op: 'read', id: 'own', sym: 'NVDA', tf: '5', urgent: true })
    await without.run()
    expect(without.at('own'), 'today: its own copy\'s time').toBe(40 + COPY_MS)

    const T = await thread()
    ahead(T, 0)
    T.send(40, { op: 'read', id: 'own', sym: 'NVDA', tf: '5', urgent: true })
    T.send(41, { op: 'readBatch', id: 'b', reads: [{ op: 'read', id: 'press', sym: 'SPY', tf: '60', urgent: true }] })
    await T.run()
    expect(T.order.length, 'NON-VACUITY: all of it was read').toBe(NAMES.length * TFS.length + 2)
    expect(T.at('a60'), 'NON-VACUITY: the completions were still being read').toBeGreaterThan(40 + 5 * COPY_MS)
    expect(T.res('own')?.t?.length).toBeGreaterThan(0)
    expect(T.at('own')).toBeLessThanOrEqual(40 + 2 * COPY_MS)
    expect(T.at('press')).toBeLessThanOrEqual(41 + 4 * COPY_MS)
  })

  it('AT2 every completion is answered, one timeframe after the other', async () => {
    const T = await thread()
    ahead(T, 0, [...NAMES.slice(0, 3), 'NONE'])
    await T.run()
    expect(T.order).toEqual(TFS.flatMap((tf) => [...NAMES.slice(0, 3), 'NONE'].map((s) => `${tf}:${s}`)))
    for (const tf of TFS) expect(T.res(`a${tf}`).map((c) => c?.t?.length ?? null), tf).toEqual([50, 51, 52, null])
    expect(T.at('a5') < T.at('a15') && T.at('a15') < T.at('a60')).toBe(true)
  })

  it('AT3 (negative) a plain many-read is one go', async () => {
    const T = await thread()
    T.send(0, { op: 'readMany', id: 'm', syms: NAMES, tf: '5' })
    T.send(1, { op: 'read', id: 'own', sym: 'NVDA', tf: '5', urgent: true })
    await T.run()
    expect([T.at('m'), T.at('own')]).toEqual([NAMES.length * COPY_MS, (NAMES.length + 1) * COPY_MS])
  })
})
