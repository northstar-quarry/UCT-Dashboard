// app/src/data/derive/derive.worker.js
//
// ─── ⭐ THE DERIVE WORKER (2026-12-01, A1a): the chart's per-bar frames, off the main thread ─────────────────────────
//
// It holds a few symbols' bars as columns (sent once, then as deltas) and answers frames (deriveCore.deriveFrame) for
// them, their buffers transferred back. The page's side is deriveClient.js, through lib/workerLane.js.
//
// ⛔ A JOB NEVER HOLDS THE WORKER FOR MORE THAN ONE STEP (STEP_MS = 4 ms). A frame is computed in steps
// (deriveCore.deriveFrameSteps yields every few thousand rows); after each step the worker posts itself a message on a
// MessageChannel and returns to its event loop, so an `input` or `cancel` the page posted meanwhile is READ before the
// next step: a background frame the member's key made stale stops within one step, never after the whole series.
// (A MessageChannel turn, not setTimeout(0): a nested timeout is clamped to 4 ms.)
//
// Protocol (lib/workerLane.js): in `{ id?, op, ... }`, out `{ id, ok, value | message | cancelled }`; `{ ready: true }`
// once, when this module has loaded.
//   cols   { key, cols } | { key, base, delta: {from, n, cols} }   hold these columns (a delta over a held key)
//   frame  { id, key, recipe, urgent, seq, cols?, base?, delta? } the frame (the columns may ride along: held first)
//   input  { seq }        the member pressed: every BACKGROUND job asked before `seq` is cancelled
//   cancel { id }         drop one job (queued or running)
//   drop   { key }        forget a key's columns
//   ping   { id }         answers 'pong' (a liveness check)
// A frame asked of a key the worker does not hold (it was evicted, or the worker restarted) answers
// `{ ok: false, message: 'missing-cols' }`: the page sends the columns again.

import { deriveFrameSteps, frameBuffers, recipeSig } from './deriveCore'
import { applyColumnsDelta, NUM_FIELDS } from './columns'

export const STEP_MS = 4
export const COLS_KEPT = 12
export const MISSING_COLS = 'missing-cols'

const _now = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now())

function channelScheduler() {
  if (typeof MessageChannel !== 'function') return (fn) => setTimeout(fn, 0)
  const ch = new MessageChannel()
  let pending = null
  ch.port1.onmessage = () => { const fn = pending; pending = null; if (fn) fn() }
  return (fn) => { pending = fn; ch.port2.postMessage(0) }
}

/**
 * The worker's state machine, port-agnostic (the rails drive it with a fake port).
 * @param {{post: (msg: object, transfer?: Transferable[]) => void, schedule?: (fn: () => void) => void, now?: () => number,
 *          stepMs?: number}} o
 */
export function createDeriveHost({ post, schedule = channelScheduler(), now = _now, stepMs = STEP_MS, colsKept = COLS_KEPT } = {}) {
  const cols = new Map()       // key -> { cols, base, from }  (insertion order = age)
  const lastTimes = new Map()  // key -> Map(sig -> {sig, n, time}) : the times of the last frame per recipe (a delta's prev)
  const queue = []
  let running = null
  let scheduled = false
  let inputSeq = 0
  const stats = { frames: 0, steps: 0, cancelled: 0, maxStepMs: 0, missing: 0 }

  function hold(key, entry) {
    cols.delete(key)
    cols.set(key, entry)
    while (cols.size > colsKept) { const old = cols.keys().next().value; cols.delete(old); lastTimes.delete(old) }
  }
  function takeCols(m) {
    if (m.cols) { hold(m.key, { cols: m.cols, base: null, from: 0 }); return }
    if (m.delta) {
      const b = cols.get(m.base)
      if (!b) return   // its base is gone: the frame answers missing-cols
      hold(m.key, { cols: applyColumnsDelta(b.cols, m.delta), base: m.base, from: m.delta.from })
    }
  }

  const reply = (msg, transfer) => { try { post(msg, transfer) } catch { /* the page is gone */ } }
  function cancel(job) {
    job.cancelled = true
    stats.cancelled += 1
    reply({ id: job.id, ok: false, cancelled: true })
  }

  // a frame's columns that ARE the held columns (no session filter, no resample) are copied before they are transferred:
  // a transfer would detach the held ones
  function sendable(frame, held) {
    const out = { ...frame }
    if (out.time === held.t && out.time instanceof Float64Array) out.time = out.time.slice()
    for (const k of NUM_FIELDS) {
      const c = out[k]
      if (c && c === held[k]) out[k] = c.a ? { a: c.a } : { f: c.f.slice(), k: c.k ? c.k.slice() : null }
    }
    return out
  }

  function finish(job, frame) {
    stats.frames += 1
    const byKey = lastTimes.get(job.key) || new Map()
    byKey.set(frame.sig, { sig: frame.sig, n: frame.n, time: frame.time instanceof Float64Array ? frame.time.slice() : frame.time })
    while (byKey.size > 4) byKey.delete(byKey.keys().next().value)
    lastTimes.set(job.key, byKey)
    const out = sendable(frame, job.cols)
    reply({ id: job.id, ok: true, value: out }, frameBuffers(out))
  }

  function begin(job) {
    const entry = cols.get(job.key)
    if (!entry) { stats.missing += 1; reply({ id: job.id, ok: false, message: MISSING_COLS }); return false }
    cols.delete(job.key); cols.set(job.key, entry)   // recently used
    const prev = entry.base ? lastTimes.get(entry.base)?.get(job.sig) ?? null : null
    job.cols = entry.cols
    try {
      job.gen = deriveFrameSteps(entry.cols, job.recipe, { from: prev ? entry.from : 0, prev })
    } catch (err) { reply({ id: job.id, ok: false, message: String(err?.message || err) }); return false }
    return true
  }

  function step() {
    scheduled = false
    if (!running) {
      const i = queue.findIndex((j) => j.urgent)
      running = i >= 0 ? queue.splice(i, 1)[0] : queue.shift() || null
      if (!running) return
      if (!begin(running)) { running = null; kick(); return }
    }
    const job = running
    const t0 = now()
    try {
      for (;;) {
        if (job.cancelled) { running = null; break }
        const r = job.gen.next()
        if (r.done) { running = null; finish(job, r.value); break }
        if (now() - t0 >= stepMs) break
      }
    } catch (err) {
      running = null
      reply({ id: job.id, ok: false, message: String(err?.message || err) })
    }
    const ms = now() - t0
    stats.steps += 1
    if (ms > stats.maxStepMs) stats.maxStepMs = ms
    kick()
  }
  function kick() {
    if (scheduled || (!running && !queue.length)) return
    scheduled = true
    schedule(step)
  }

  function onMessage(m) {
    if (!m || typeof m !== 'object') return
    switch (m.op) {
      case 'cols': takeCols(m); return
      case 'drop': cols.delete(m.key); lastTimes.delete(m.key); return
      case 'ping': reply({ id: m.id, ok: true, value: 'pong' }); return
      case 'input': {
        inputSeq = Math.max(inputSeq, m.seq | 0)
        for (let i = queue.length - 1; i >= 0; i--) {
          const j = queue[i]
          if (!j.urgent && j.seq < inputSeq) { queue.splice(i, 1); cancel(j) }
        }
        if (running && !running.urgent && running.seq < inputSeq && !running.cancelled) cancel(running)
        return
      }
      case 'cancel': {
        const i = queue.findIndex((j) => j.id === m.id)
        if (i >= 0) { const [j] = queue.splice(i, 1); cancel(j); return }
        if (running && running.id === m.id && !running.cancelled) cancel(running)
        return
      }
      case 'frame': {
        if (m.cols || m.delta) takeCols(m)
        const job = { id: m.id, key: m.key, recipe: m.recipe, sig: null, urgent: !!m.urgent, seq: m.seq | 0, gen: null, cancelled: false, cols: null }
        try { job.sig = recipeSig(m.recipe) } catch (err) { reply({ id: m.id, ok: false, message: String(err?.message || err) }); return }
        if (!job.urgent && job.seq < inputSeq) { cancel(job); return }
        queue.push(job)
        kick()
        return
      }
      default:
    }
  }

  return { onMessage, stats: () => ({ ...stats, queued: queue.length, running: !!running, held: cols.size, inputSeq }) }
}

// ── in a worker: wire the host to `self` ──
const _inWorker = typeof self !== 'undefined' && typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope   // eslint-disable-line no-undef
if (_inWorker) {
  const host = createDeriveHost({ post: (msg, transfer) => self.postMessage(msg, transfer || []) })
  self.onmessage = (e) => host.onMessage(e.data)
  self.postMessage({ ready: true })
}
