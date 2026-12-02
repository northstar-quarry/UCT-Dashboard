// ⚡ (2026-12-02, no record read whole) WHEN THE LAYOUT MIGRATION RUNS (barsLayoutMigrate.js): lazily, one slice at a
// time, only in input-quiet idle time, in a worker, resumable and bounded. (What a slice does: barsIDB.migrate.test.js.)
//   LM1 a slice is asked for only when the page has had no press for MIGRATE_QUIET_MS; a press postpones it
//   LM2 one slice at a time: the next is asked for only after the last answered, MIGRATE_STEP_GAP_MS later
//   LM3 a press while the walk runs holds the next slice until quiet again
//   LM4 resumable: where the walk got to is stored after every slice, and a new walk goes on from there
//   LM5 bounded: the walk ends at `done`, stamps it, and is not started again for MIGRATE_REWALK_MS (then it is)
//   LM6 the slice runs in the WORKER (the page runs nothing); the worker is terminated when the walk ends
//   LM7 no worker: slices run on the page, ONE record each
//   LM8 a worker that fails: its slice is run again on the page, and the walk goes on there
//   LM9 errors end the walk for the page after MIGRATE_MAX_ERRORS (nothing loops forever)
//   LM10 the off switch (localStorage) starts nothing; `stop` ends a walk
//   LM11 the worker's own protocol: it answers a slice with idbMigrateStep's result under the request's id
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  createLayoutMigration, MIGRATE_QUIET_MS, MIGRATE_STEP_GAP_MS, MIGRATE_RETRY_MS, MIGRATE_REWALK_MS, MIGRATE_MAX_ERRORS,
  MIGRATE_KEYS_PER_STEP, MIGRATE_STORE_KEY, MIGRATE_OFF_KEY,
} from './barsLayoutMigrate'

const T0 = Date.UTC(2026, 11, 2, 15, 0)
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(T0) })
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.resetModules() })

function memStorage(init = {}) {
  const m = new Map(Object.entries(init))
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)) }, _m: m }
}
/** A worker whose slices the test answers: `jobs` are the messages posted, `answer(res)` replies to the oldest. */
function fakeWorker() {
  const w = { jobs: [], terminated: false, onmessage: null, onerror: null }
  w.postMessage = (msg) => { w.jobs.push(msg) }
  w.terminate = () => { w.terminated = true }
  w.answer = (res) => { const job = w.jobs.shift(); w.onmessage({ data: { id: job.id, ...res } }) }
  return w
}
function rig(o = {}) {
  const clock = { input: -Infinity }
  const storage = o.storage || memStorage()
  const workers = []
  const page = []
  const mig = createLayoutMigration({
    makeWorker: o.noWorker ? null : () => { if (o.workerThrows) throw new Error('csp'); const w = fakeWorker(); workers.push(w); return w },
    runOnPage: (job) => { page.push(job); return Promise.resolve(o.pageAnswer ? o.pageAnswer(job) : { after: `p${page.length}`, examined: 1, migrated: 0, done: false }) },
    idle: (fn) => fn(),
    lastInput: () => clock.input,
    storage,
  })
  const press = (agoMs = 0) => { clock.input = Date.now() - agoMs }
  return { mig, clock, storage, workers, page, press, stored: () => JSON.parse(storage.getItem(MIGRATE_STORE_KEY) || 'null') }
}
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms)

describe('when the layout migration runs', () => {
  it('LM1 a slice waits for input quiet', async () => {
    const r = rig()
    r.press(100)
    r.mig.start()
    await tick(0)
    expect(r.workers.length, 'pressed 100 ms ago: nothing asked, no worker made').toBe(0)
    await tick(MIGRATE_RETRY_MS - 1)
    expect(r.workers.length).toBe(0)
    await tick(1)                                               // 1100 ms since the press: quiet
    expect(r.workers.length).toBe(1)
    expect(r.workers[0].jobs).toEqual([{ id: 1, after: '', maxKeys: MIGRATE_KEYS_PER_STEP }])
    // CONTROL: a page never pressed asks at once
    const q = rig()
    q.mig.start()
    await tick(0)
    expect(q.workers[0].jobs.length).toBe(1)
  })

  it('LM2 one slice at a time, the next after the gap', async () => {
    const r = rig()
    r.mig.start()
    await tick(0)
    const w = r.workers[0]
    expect(w.jobs.length).toBe(1)
    await tick(10000)
    expect(w.jobs.length, 'the slice has not answered: no second one is asked').toBe(1)
    w.answer({ after: 'AAA_D', examined: 3, migrated: 1, done: false })
    await tick(MIGRATE_STEP_GAP_MS - 1)
    expect(w.jobs.length).toBe(0)
    await tick(1)
    expect(w.jobs).toEqual([{ id: 2, after: 'AAA_D', maxKeys: MIGRATE_KEYS_PER_STEP }])
    expect(r.mig.stats()).toMatchObject({ steps: 1, examined: 3, migrated: 1, onPage: 0 })
  })

  it('LM3 a press during the walk holds the next slice', async () => {
    const r = rig()
    r.mig.start()
    await tick(0)
    const w = r.workers[0]
    w.answer({ after: 'AAA_D', examined: 1, migrated: 0, done: false })
    r.press()
    await tick(MIGRATE_STEP_GAP_MS)
    expect(w.jobs.length, 'pressed: held').toBe(0)
    for (let i = 0; i < 10; i++) { r.press(); await tick(MIGRATE_RETRY_MS / 2) }   // the member keeps pressing
    expect(w.jobs.length).toBe(0)
    await tick(MIGRATE_RETRY_MS + MIGRATE_QUIET_MS)
    expect(w.jobs.length).toBe(1)
    expect(w.jobs[0].after).toBe('AAA_D')
  })

  it('LM4 resumable: the place is stored after every slice, and a new walk goes on from it', async () => {
    const r = rig()
    r.mig.start()
    await tick(0)
    r.workers[0].answer({ after: 'MMM_D', examined: 8, migrated: 0, done: false })
    await tick(0)
    expect(r.stored()).toEqual({ after: 'MMM_D' })
    r.mig.stop()
    expect(r.workers[0].terminated).toBe(true)
    // the next page load
    const r2 = rig({ storage: r.storage })
    r2.mig.start()
    await tick(0)
    expect(r2.workers[0].jobs[0].after).toBe('MMM_D')
  })

  it('LM5 the walk ends at done, and is not started again for a day', async () => {
    const r = rig()
    let ended = null
    r.mig.start().then((d) => { ended = d })
    await tick(0)
    r.workers[0].answer({ after: 'ZZZ_D', examined: 2, migrated: 0, done: true })
    await tick(0)
    expect(ended).toBe(true)
    expect(r.mig.running()).toBe(false)
    expect(r.stored()).toEqual({ after: '', doneAt: T0 })
    expect(r.workers[0].terminated).toBe(true)
    await tick(60000)
    expect(r.workers.length, 'nothing more is asked').toBe(1)
    const r2 = rig({ storage: r.storage })
    expect(await r2.mig.start()).toBe(false)
    await tick(5000)
    expect(r2.workers.length).toBe(0)
    vi.setSystemTime(T0 + MIGRATE_REWALK_MS + 1)
    const r3 = rig({ storage: r.storage })
    r3.mig.start()
    await tick(0)
    expect(r3.workers.length, 'a day later the store is walked again').toBe(1)
    expect(r3.workers[0].jobs[0].after).toBe('')
  })

  it('LM6 the slice runs in the worker, not on the page', async () => {
    const r = rig()
    r.mig.start()
    await tick(0)
    for (let i = 0; i < 4; i++) { r.workers[0].answer({ after: `K${i}`, examined: 8, migrated: 1, done: false }); await tick(MIGRATE_STEP_GAP_MS) }
    expect(r.page, 'the page ran no slice').toEqual([])
    expect(r.workers.length, 'one worker for the walk').toBe(1)
    expect(r.mig.stats().onPage).toBe(0)
  })

  it('LM7 no worker: slices run on the page, one record each', async () => {
    for (const o of [{ noWorker: true }, { workerThrows: true }]) {
      const r = rig(o)
      r.mig.start()
      await tick(0)
      expect(r.page).toEqual([{ after: '', maxKeys: 1 }])
      await tick(MIGRATE_STEP_GAP_MS)
      expect(r.page[1]).toEqual({ after: 'p1', maxKeys: 1 })
      expect(r.workers.length).toBe(0)
      r.mig.stop()
    }
  })

  it('LM8 a worker that fails: the slice is run again on the page', async () => {
    const r = rig()
    r.mig.start()
    await tick(0)
    const w = r.workers[0]
    expect(w.jobs.length).toBe(1)
    w.onerror(new Error('module failed'))
    await tick(0)
    expect(w.terminated).toBe(true)
    expect(r.page.length).toBe(0)
    await tick(MIGRATE_RETRY_MS)
    expect(r.page, 'the same slice, on the page').toEqual([{ after: '', maxKeys: 1 }])
    await tick(MIGRATE_STEP_GAP_MS)
    expect(r.page.length).toBe(2)
    expect(r.workers.length, 'no second worker').toBe(1)
    expect(r.mig.running()).toBe(true)
  })

  it('LM9 errors end the walk', async () => {
    const r = rig({ noWorker: true, pageAnswer: () => ({ error: true }) })
    let ended = null
    r.mig.start().then((d) => { ended = d })
    await tick(0)
    for (let i = 0; i < MIGRATE_MAX_ERRORS + 3; i++) await tick(MIGRATE_RETRY_MS)
    expect(r.page.length).toBe(MIGRATE_MAX_ERRORS)
    expect(ended).toBe(false)
    expect(r.stored(), 'a failed walk stamps nothing').toBeNull()
    // a page slice that throws is an error too, not an unhandled rejection
    const t = rig({ noWorker: true, pageAnswer: () => { throw new Error('idb closed') } })
    t.mig.start()
    await tick(0)
    for (let i = 0; i < MIGRATE_MAX_ERRORS + 1; i++) await tick(MIGRATE_RETRY_MS)
    expect(t.mig.running()).toBe(false)
  })

  it('LM10 the off switch starts nothing; stop ends a walk', async () => {
    const r = rig({ storage: memStorage({ [MIGRATE_OFF_KEY]: '1' }) })
    expect(await r.mig.start()).toBe(false)
    await tick(5000)
    expect(r.workers.length).toBe(0)
    const s = rig()
    let ended = null
    s.mig.start().then((d) => { ended = d })
    await tick(0)
    s.mig.stop()
    await tick(0)
    expect(ended).toBe(false)
    s.workers[0].onmessage({ data: { id: 1, after: 'AAA_D', examined: 1, migrated: 0, done: false } })   // a late answer
    await tick(5000)
    expect(s.workers[0].jobs.length, 'a stopped walk asks nothing more').toBe(1)
    expect(s.stored()).toBeNull()
  })

  it("LM11 the worker answers a slice with idbMigrateStep's result under the request's id", async () => {
    vi.useRealTimers()
    const calls = []
    vi.doMock('../utils/barsIDBMigrate', () => ({
      idbMigrateStep: async (job) => { calls.push(job); if (job.after === 'boom') throw new Error('x'); return { after: 'NEXT_D', examined: 2, migrated: 1, done: false } },
    }))
    const posted = []
    vi.stubGlobal('self', { postMessage: (m) => posted.push(m), onmessage: null })
    await import('./barsLayoutMigrate.worker.js')
    await globalThis.self.onmessage({ data: { id: 7, after: 'AAA_D', maxKeys: 8 } })
    await globalThis.self.onmessage({ data: { id: 8, after: 'boom', maxKeys: 8 } })
    await globalThis.self.onmessage({ data: { id: 9, maxKeys: 8 } })
    expect(calls).toEqual([{ after: 'AAA_D', maxKeys: 8 }, { after: 'boom', maxKeys: 8 }, { after: '', maxKeys: 8 }])
    expect(posted).toEqual([
      { id: 7, after: 'NEXT_D', examined: 2, migrated: 1, done: false },
      { id: 8, error: true },
      { id: 9, after: 'NEXT_D', examined: 2, migrated: 1, done: false },
    ])
    vi.doUnmock('../utils/barsIDBMigrate')
  })
})
