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
import { SCRIPT_READ_BACK_MAX } from './scriptReads.js'
import CROSS from '../../builder/authoring/crossContext.json'

/** ⭐⭐ (2026-12-20, set n capability-N118: a 30-session table over a 50-session low, on a 5 minute chart, took 82 worker
 *  rounds, 7.8 s on 4,800 bars, and the member's chart said "running" past the picture) A READ k PERIODS BACK IS ONE OF A
 *  RUN: a loop over days stops at its first missing value, so each round named ONE more day. With a read k back the
 *  same field's next `scriptReadAhead` days are computed in the same round (the server lane's twin, `read_ahead`).
 *  ⭐⭐ (2026-12-29) only from a read that is already k > 0 periods back: a program that asks for the newest finished week
 *  and nothing older computed the 31 before it too. A loop asks for period 1 in its next round, and it starts there. */
export const SCRIPT_READ_AHEAD = CROSS.scriptReadAhead
const PLAIN_READ = /^([^|]*)\|([^|]+)\|(open|high|low|close|volume|time)(?:\|([1-9][0-9]*))?$/
export function withReadsAhead(keys) {
  const out = []
  const seen = new Set()
  const add = (k) => { if (!seen.has(k)) { seen.add(k); out.push(k) } }
  for (const key of keys) {
    add(key)
    const m = PLAIN_READ.exec(String(key))
    if (!m) continue
    const back = m[4] ? Number(m[4]) : 0
    if (back === 0) continue
    for (let k = back + 1; k <= Math.min(SCRIPT_READ_BACK_MAX, back + SCRIPT_READ_AHEAD); k++) add(`${m[1]}|${m[2]}|${m[3]}|${k}`)
  }
  return out
}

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
  // ⭐⭐ (2026-12-21) THE STOP KEEPS THE BAR IT REACHED (`reached`, `bars`): the chart fits a program whose work grows with the
  // square of the history to a shorter one from it (`scriptColumns.js::fitAfterStop`). ⚰️ The second stop settled with a
  // fresh error that named no bar (and the terminate-timer's never had one), so a slow program met the clock twice and the
  // member saw the refusal. Now the retried run's own error is kept; a run the timer ended keeps the last bar a run reported.
  function clockStopped(job, err) {
    const said = err && Number.isInteger(err.reached) ? { reached: err.reached, ...(Number.isInteger(err.bars) ? { bars: err.bars } : {}) } : null
    if (said) job.reachedSaid = said
    if (job.tries === 0) return again(job)
    return settle(job, { error: { ...(err || {}), code: 'script:deadline',
      message: (err && err.message) || clockSentence(limitsFor(job.n).deadlineMs), ...(said || job.reachedSaid || {}) } })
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
      // the days after a read k back, in the same round (`withReadsAhead`); one the run never asks for is never sent to it
      for (const key of withReadsAhead(keys)) {
        if (job.have[key]) continue
        let ans
        try { ans = job.read(key) } catch (e) { ans = { guard: (e && e.guard) || 'script:runtime', message: String((e && e.message) || e) } }
        job.have[key] = ans || { guard: 'script:runtime', message: `the read ${key} could not be computed` }
      }
      return post(job)
    }
    if (m.error && m.error.code === 'script:deadline') return clockStopped(job, m.error)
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
      worker.postMessage({ id: job.id, source: job.source, bars: job.bars, inputs: job.inputs, data: job.data, reads: job.reads, have: job.have,
        ticker: job.ticker })   // (2026-12-21) the chart's symbol, the run's `bar.ticker`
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
    /** `{meta, columns, drawings, dropped}`, `{error}`, `{unavailable}`, or `{superseded: true}` (a newer run of this pane took its place). */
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
