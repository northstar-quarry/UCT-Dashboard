// app/src/components/chart/builder/authoring/assumptionFlips.js
//
// ─── ⭐⭐ G5 — EVERY ASSUMPTION A ONE-TAP CHANGE; ASK WITH PICTURES, ONLY WHEN IT MATTERS ─────
//
// The door returns, beside a change, each choice it made for the member without asking (UCT's standard,
// their habit, their remembered answer, their own house definition) as a FLIP: the request that re-issues
// the same turn with that one assumption changed (`api/services/house_terms.flips`). This module reads
// them off the wire and decides what a pressed flip shows.
//
// ⛔ NOTHING IS CHANGED BY A FLIP ITSELF. Pressing one re-issues the turn against the indicator as it
//    was before that turn and computes BOTH readings on the member's own chart bars with the headless
//    engine (`engine/headlessCompute.js`, the one the marks use). Where they draw the same thing on this
//    chart nothing is asked; where they differ both are shown as small pictures and the member picks.
//    Only the member's pick applies anything.

/** The wire bounds (`house_terms.MAX_FLIPS`, `MAX_FLIP_CHOICES`, `LABEL_MAX`; the message limit). */
export const FLIP_LIMITS = Object.freeze({ maxFlips: 4, maxChoices: 3, maxLabel: 80, maxMessage: 2000, maxReadings: 8 })

/** The flips of one turn as the server sent them, or [] (untrusted: shape and size only). */
export function flipsOf(body) {
  const raw = body && Array.isArray(body.flips) ? body.flips : []
  const out = []
  for (const f of raw.slice(0, FLIP_LIMITS.maxFlips)) {
    if (!f || typeof f.id !== 'string' || typeof f.about !== 'string' || !Array.isArray(f.choices)) continue
    const choices = f.choices.slice(0, FLIP_LIMITS.maxChoices)
      .filter((c) => c && typeof c.label === 'string' && c.label.trim() && typeof c.message === 'string'
        && c.message.trim() && c.message.length <= FLIP_LIMITS.maxMessage)
      .map((c) => ({ label: c.label.slice(0, FLIP_LIMITS.maxLabel), message: c.message, ...readingsOf(c.readings) }))
    if (choices.length) out.push({ id: f.id.slice(0, 40), about: f.about.slice(0, FLIP_LIMITS.maxLabel), choices })
  }
  return out
}

function readingsOf(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const kept = Object.entries(raw).slice(0, FLIP_LIMITS.maxReadings)
    .filter(([k, v]) => typeof k === 'string' && /^[a-z0-9_]{1,32}$/.test(k) && v === 'house')
  return kept.length ? { readings: Object.fromEntries(kept) } : {}
}

/** The `readings` to send with a turn, or null (the server keeps only known terms and the value "house"). */
export function readingsBody(readings) {
  const r = readingsOf(readings)
  return r.readings || null
}

const same = (a, b) => {
  const fa = Number.isFinite(a)
  const fb = Number.isFinite(b)
  if (!fa || !fb) return fa === fb
  return Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b))
}

/**
 * Do two readings DRAW different things on these bars? Both are computed with `compute(definition, bars, opts)`
 * (`computeHeadless`). `{status: 'same'|'differ'|'unavailable', reason?, a?, b?}`; `a`/`b` are the outputs to draw.
 * ⛔ A reading that cannot be computed here is never called "the same": the member is told why, and still picks.
 */
export function compareReadings(compute, current, alternative, { bars = null, tf = null, symbol = null } = {}) {
  const rows = Array.isArray(bars) ? bars : []
  if (typeof compute !== 'function') return { status: 'unavailable', reason: 'the pictures are still loading' }
  if (!rows.length) return { status: 'unavailable', reason: 'this chart has no bars to draw them on' }
  const run = (def) => {
    try {
      const out = compute(def, rows, { ...(tf ? { tf } : {}), ...(symbol ? { symbol: { ticker: symbol } } : {}) })
      if (out && Array.isArray(out.outputs)) return { outputs: out.outputs }
      return { reason: (out && out.refusal && (out.refusal.message || out.refusal.code)) || 'it could not be computed here' }
    } catch (err) {
      return { reason: String((err && err.message) || err || 'it could not be computed here') }
    }
  }
  const a = run(current)
  const b = run(alternative)
  if (!a.outputs) return { status: 'unavailable', reason: a.reason }
  if (!b.outputs) return { status: 'unavailable', reason: b.reason }
  const keys = (o) => o.outputs.map((x) => x && x.key).filter(Boolean).sort().join('|')
  const differ = keys(a) !== keys(b) || a.outputs.some((x) => {
    const y = b.outputs.find((z) => z && z.key === x.key)
    const va = Array.from((x && x.values) || [])
    const vb = Array.from((y && y.values) || [])
    return va.length !== vb.length || va.some((v, i) => !same(v, vb[i]))
  })
  return { status: differ ? 'differ' : 'same', a: a.outputs, b: b.outputs }
}

/** An SVG path of the last `n` values of one output, in a `w` x `h` box (gaps break the line). '' when none. */
export function sparkPath(values, { w = 140, h = 40, n = 120 } = {}) {
  const vals = Array.from(values || []).slice(-n)
  const finite = vals.filter((v) => Number.isFinite(v))
  if (!finite.length) return ''
  const lo = Math.min(...finite)
  const hi = Math.max(...finite)
  const span = hi - lo || 1
  const step = vals.length > 1 ? w / (vals.length - 1) : 0
  let d = ''
  let pen = false
  vals.forEach((v, i) => {
    if (!Number.isFinite(v)) { pen = false; return }
    const x = (i * step).toFixed(1)
    const y = (h - ((v - lo) / span) * h).toFixed(1)
    d += `${pen ? 'L' : 'M'}${x} ${y} `
    pen = true
  })
  return d.trim()
}

/** The output to draw for a picture: the first one that has a value on some bar. */
export function firstDrawn(outputs) {
  return (outputs || []).find((o) => o && Array.from(o.values || []).some((v) => Number.isFinite(v))) || null
}
