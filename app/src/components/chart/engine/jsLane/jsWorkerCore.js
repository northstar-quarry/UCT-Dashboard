// app/src/components/chart/engine/jsLane/jsWorkerCore.js
//
// ⭐⭐ (2026-12-12, lane V) ONE RUN IN THE BACKGROUND WORKER, as a message: the page's request in, the answer out.
//
// `{id, source, bars, inputs, data, reads, have, forming, ticker}` -> `{id, meta, columns, drawings, dropped}`, `{id, need: [keys]}` (the declared
// reads the page has not sent: computed there by the formula lane, then the run is asked again) or `{id, error}`.
// ⭐ (2026-12-13) EVERY READ A RUN ASKS FOR, IN ONE ROUND (the server lane's rounds, `script_server_lane.run`): a read not
// sent yet reads as no value and the run stops at the end of that bar (`prelude.js`, `__readsPending`), so a script reading
// 45 daily values on one bar asks once, not 45 times, and a round costs one bar, never a whole run.
import { runScript, ScriptLaneError } from './jsRun.js'
import { limitsFor } from './scriptLimits.js'

const orNull = (v) => (Number.isNaN(v) ? null : v)
function unpack(p) {
  const out = new Array(p.length / 6)
  for (let i = 0; i < out.length; i++) {
    const k = i * 6
    out[i] = { o: orNull(p[k]), h: orNull(p[k + 1]), l: orNull(p[k + 2]), c: orNull(p[k + 3]), v: orNull(p[k + 4]), ms: orNull(p[k + 5]) }
  }
  return out
}

export function answerJob(Q, job) {
  const bars = unpack(job.bars)
  const need = []
  const reads = job.reads ? { ...job.reads, read: (key) => {
    if (job.have[key]) return job.have[key]
    if (!need.includes(key)) need.push(key)
    return { v: [], pending: true }
  } } : null
  try {
    const r = runScript(Q, job.source, { bars, inputs: job.inputs, data: job.data, ticker: job.ticker, ...(reads ? { reads } : {}) }, limitsFor(bars.length))
    if (need.length) return { id: job.id, need }
    return { id: job.id, meta: r.meta, columns: r.columns, drawings: r.drawings, dropped: r.dropped }
  } catch (e) {
    if (need.length) return { id: job.id, need }
    return { id: job.id, error: e instanceof ScriptLaneError ? { code: e.code, message: e.message,
      ...(Number.isInteger(e.reached) ? { reached: e.reached, bars: e.bars } : {}) }
      : { code: 'script:runtime', message: String((e && e.message) || e) } }
  }
}
