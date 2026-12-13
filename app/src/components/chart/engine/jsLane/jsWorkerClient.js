// app/src/components/chart/engine/jsLane/jsWorkerClient.js
//
// ⭐⭐ (2026-12-12, lane V) THE PAGE'S SIDE OF THE JAVASCRIPT LANE'S WORKER. One worker a tab, one run at a time, the rest
// queued: at most one waiting run a pane, the newest (`pane`), so a live chart never piles up runs it no longer needs.
//
// ⛔ A RUN THAT CANNOT FINISH NEVER BLOCKS THE NEXT: a worker that outlives the run's clock backstop is terminated.
// ⭐ THE CLOCK IS TRIED TWICE: a run stopped by the clock (its own, or the terminate) is run once more on a fresh worker
// before the member is told, because a busy computer meets the clock with a script that is fine. A run stopped by its
// WORK is the same on every computer and is not tried again.
// ⛔ A WORKER THAT CANNOT START OR KEEPS CRASHING answers `unavailable`: the caller runs the script on the page.
import { limitsFor, clockSentence } from './scriptLimits.js'

const GRACE_MS = 5000
const MAX_LOST = 3
const defaultFactory = () => new Worker(new URL('./jsWorker.js', import.meta.url), { type: 'module' })

export function createJsWorkerClient({ factory = defaultFactory, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let worker = null
  let lost = 0
  let busy = null
  let nextId = 1
  let timer = null
  const queue = []

  const stop = () => { if (worker) { worker.onmessage = null; worker.onerror = null; worker.terminate(); worker = null } }
  function settle(job, answer) {
    if (busy === job) { busy = null; clearTimer(timer) }
    job.resolve(answer)
    pump()
  }
  function again(job) {            // the same run once more, ahead of the queue
    busy = null; clearTimer(timer); job.tries += 1; queue.unshift(job); pump()
  }
  function crashed(why) {
    stop()
    lost += 1
    const job = busy
    if (!job) return
    if (lost < MAX_LOST && job.tries === 0) again(job)
    else settle(job, { unavailable: why })
  }
  function clockStopped(job) {
    if (job.tries === 0) return again(job)
    return settle(job, { error: { code: 'script:deadline', message: clockSentence(limitsFor(job.n).deadlineMs) } })
  }
  function onAnswer(m) {
    const job = busy
    if (!job || !m || m.id !== job.id) return undefined
    if (m.crashed) return crashed(m.crashed)
    if (m.need) {
      // the declared reads the run asked for, computed on the page by the formula lane, then the same run again (its clock
      // starts over). A read asked again after it was sent (a host that answered nothing) settles the run, never a loop.
      const keys = Array.isArray(m.need) ? m.need : [m.need]
      if (keys.every((key) => job.have[key])) return settle(job, { error: { code: 'script:runtime', message: `the read ${keys[0]} could not be computed` } })
      for (const key of keys) {
        if (job.have[key]) continue
        let ans
        try { ans = job.read(key) } catch (e) { ans = { guard: (e && e.guard) || 'script:runtime', message: String((e && e.message) || e) } }
        job.have[key] = ans || { guard: 'script:runtime', message: `the read ${key} could not be computed` }
      }
      return post(job)
    }
    if (m.error && m.error.code === 'script:deadline') return clockStopped(job)
    return settle(job, m)
  }
  function post(job) {
    clearTimer(timer)
    job.id = nextId++
    try {
      if (!worker) {
        worker = factory()
        worker.onmessage = (ev) => onAnswer(ev.data)
        worker.onerror = (ev) => { if (ev && ev.preventDefault) ev.preventDefault(); crashed(String((ev && ev.message) || 'the worker failed')) }
      }
      worker.postMessage({ id: job.id, source: job.source, bars: job.bars, inputs: job.inputs, data: job.data, reads: job.reads, have: job.have })
    } catch (e) { return crashed(String((e && e.message) || e)) }
    timer = setTimer(() => { if (busy === job) { stop(); clockStopped(job) } }, limitsFor(job.n).deadlineMs + GRACE_MS)
    return undefined
  }
  function pump() {
    if (busy || !queue.length) return
    busy = queue.shift()
    post(busy)
  }
  return {
    /** False once this tab lost too many workers: the caller runs on the page. */
    usable: () => lost < MAX_LOST,
    /** `{meta, columns, drawings}`, `{error}`, `{unavailable}`, or `{superseded: true}` (a newer run of this pane took its place). */
    run(job) {
      return new Promise((resolve) => {
        const at = queue.findIndex((q) => q.pane === job.pane && q.tries === 0)
        if (at >= 0) queue.splice(at, 1)[0].resolve({ superseded: true })
        queue.push({ ...job, have: {}, tries: 0, resolve })
        pump()
      })
    },
  }
}
