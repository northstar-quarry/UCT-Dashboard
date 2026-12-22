// HOW FAST THE SWEEP TYPES (--pace). Two runs at different paces are not comparable: the app fetches while the member
// types, so a slower hand gives it more time before Enter. Unit-tested in lib.test.mjs.
//
//   stress  the sweep's own number since its first run, unchanged: 35 ms after every key, the last one too, then 120 ms more,
//           so Enter lands 155 ms after the last key. Each wait starts when the browser has ANSWERED the key, so a slow
//           page types slower still.
//   person  a hand: a key every 180 ms, Enter 200 ms after the last key. Counted from the first key on a clock, so the
//           browser's own answering time is not added on top.
export const PACES = {
  stress: { name: 'stress', keyMs: 35, afterLastMs: 120, clock: false },
  person: { name: 'person', keyMs: 180, enterMs: 200, clock: true },
}

/** the pace a run asked for: `--pace`, and `--type-gap` / `--enter-gap` over it (then it is neither of the two: 'custom') */
export function paceOf({ pace = 'stress', typeGap = null, enterGap = null } = {}) {
  if (!Object.hasOwn(PACES, pace)) throw new Error(`--pace ${Object.keys(PACES).join('|')}`)
  const p = PACES[pace]
  if (typeGap == null && enterGap == null) return p
  const last = p.clock ? p.enterMs : p.afterLastMs
  const keyMs = typeGap ?? p.keyMs, rest = enterGap ?? last
  if (keyMs === p.keyMs && rest === last) return p
  return p.clock ? { name: `custom ${keyMs}/${rest} on a clock`, keyMs, enterMs: rest, clock: true } : { name: `custom ${keyMs}/${rest}`, keyMs, afterLastMs: rest, clock: false }
}

/** when each key and Enter are sent, in ms from the first key: {keys: [0, ...], enter} */
export function keySchedule(n, p) {
  const keys = Array.from({ length: n }, (_, i) => i * p.keyMs), last = n ? keys[n - 1] : 0
  return { keys, enter: last + (p.clock ? p.enterMs : p.keyMs + p.afterLastMs) }
}

/**
 * Types `text` at the pace and presses Enter. `send(ch)` / `enter()`: the trusted input, resolved when the browser answered.
 * Returns when things were really sent: {keys: n, keyMs: median gap between keys, enterMs: last key to Enter}.
 */
export async function typeAt(text, p, { send, enter, sleep, now = () => performance.now() }) {
  const at = [], plan = keySchedule(text.length, p)
  const till = async (t0, ms) => { const w = t0 + ms - now(); if (w > 0) await sleep(w) }
  let t0 = null, i = 0
  for (const ch of text) {
    if (p.clock && t0 != null) await till(t0, plan.keys[i])
    const t = now(); if (t0 == null) t0 = t
    at.push(t); i++
    await send(ch)
    if (!p.clock) await sleep(p.keyMs)
  }
  if (p.clock) await till(at.length ? at[at.length - 1] : now(), p.enterMs); else await sleep(p.afterLastMs)
  const e = now()
  await enter()
  const gaps = at.slice(1).map((t, k) => t - at[k]).sort((x, y) => x - y)
  return { keys: at.length, keyMs: gaps.length ? Math.round(gaps[gaps.length >> 1]) : null, enterMs: at.length ? Math.round(e - at[at.length - 1]) : null }
}

/** the summary's heading line: the pace asked for, and what the run's own typed switches were really sent at */
export function paceLine(p, recs = []) {
  const asked = p.clock ? `a key every ${p.keyMs} ms, Enter ${p.enterMs} ms after the last key` : `${p.keyMs} ms after each key and ${p.afterLastMs} ms more before Enter (Enter ${p.keyMs + p.afterLastMs} ms after the last key)`
  const med = (a) => { const v = a.filter((x) => x != null).sort((x, y) => x - y); return v.length ? v[v.length >> 1] : null }
  const typed = recs.filter((r) => r.trigger === 'typed' && r.typing).map((r) => r.typing)
  return `TYPING PACE ${p.name.toUpperCase()}: ${asked} | really sent: ${typed.length ? `a key every ${med(typed.map((t) => t.keyMs))} ms, Enter ${med(typed.map((t) => t.enterMs))} ms after the last key (median of ${typed.length} typed tickers)` : 'nothing typed yet'}`
}
