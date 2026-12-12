// app/src/components/chart/engine/jsLane/jsWorkerCore.js
//
// ⭐⭐ (2026-12-12, lane V) ONE RUN IN THE BACKGROUND WORKER, as a message: the page's request in, the answer out.
//
// `{id, source, bars, inputs, data, reads, have, forming}` -> `{id, meta, columns, drawings}`, `{id, need: key}` (a declared
// read the page has not sent: computed there by the formula lane, then the run is asked again) or `{id, error}`.
import { runScript, ScriptLaneError } from './jsRun.js'
import { limitsFor } from './scriptLimits.js'

const NEED = 'script:read-needed'
const orNull = (v) => (Number.isNaN(v) ? null : v)
function unpack(p) {
  const out = new Array(p.length / 6)
  for (let i = 0; i < out.length; i++) {
    const k = i * 6
    out[i] = { o: orNull(p[k]), h: orNull(p[k + 1]), l: orNull(p[k + 2]), c: orNull(p[k + 3]), v: orNull(p[k + 4]), t: orNull(p[k + 5]) }
  }
  return out
}

export function answerJob(Q, job) {
  const bars = unpack(job.bars)
  let need = null
  const reads = job.reads ? { ...job.reads, read: (key) => {
    if (job.have[key]) return job.have[key]
    need = need || key
    return { guard: NEED, message: key }
  } } : null
  try {
    const r = runScript(Q, job.source, { bars, inputs: job.inputs, data: job.data, ...(reads ? { reads } : {}) }, limitsFor(bars.length))
    return { id: job.id, meta: r.meta, columns: r.columns, drawings: r.drawings }
  } catch (e) {
    if (need !== null) return { id: job.id, need }
    return { id: job.id, error: e instanceof ScriptLaneError ? { code: e.code, message: e.message }
      : { code: 'script:runtime', message: String((e && e.message) || e) } }
  }
}
