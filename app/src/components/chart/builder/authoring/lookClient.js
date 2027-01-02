// app/src/components/chart/builder/authoring/lookClient.js
//
// (2027-01-02) THE ONE CALL TO `POST /api/user-definitions/look` (`api/services/door_look.py`): the picture of the chart
// once the program a member asked for is drawn on it, and what the look found. Nothing here decides anything.
export const LOOK_ENDPOINT = '/api/user-definitions/look'
/** What the server reads (`LookIn`), mirrored so a body it must refuse is never sent. */
export const LOOK_LIMITS = Object.freeze({ maxText: 8000, maxSource: 120_000, maxTurns: 12, maxFaults: 3 })

const text = (v) => String(v || '').slice(0, LOOK_LIMITS.maxText)
const faultsOf = (raw) => (Array.isArray(raw) ? raw.filter((f) => f && typeof f === 'object' && typeof f.kind === 'string').slice(0, LOOK_LIMITS.maxFaults) : [])

/** The look's body, or null when there is nothing to look at. */
export function lookBody({ image, message, reply, source, turns = [], chart = null, followUp = false, missing = [], after = null }) {
  if (!image || typeof image.data !== 'string' || !image.data || typeof source !== 'string' || !source || source.length > LOOK_LIMITS.maxSource) return null
  return {
    image: { media_type: image.media_type, data: image.data }, message: text(message), reply: text(reply), source,
    turns: (Array.isArray(turns) ? turns : []).slice(-LOOK_LIMITS.maxTurns).map((t) => ({ role: t.role, text: text(t.text) })),
    ...(chart && typeof chart.sym === 'string' ? { chart: { sym: chart.sym, tf: String(chart.tf || '') } } : {}),
    follow_up: followUp === true, missing: (Array.isArray(missing) ? missing : []).slice(0, 8).map((m) => String(m).slice(0, 300)),
    ...(Array.isArray(after) && after.length ? { after: faultsOf(after) } : {}),
  }
}

/** One look: `{repair, reply, keep}`, or null when there was none (a refusal, a limit, no connection): nothing changes then. Never throws. */
export async function askLook(what, { signal = null, fetchImpl = null } = {}) {
  const body = lookBody(what)
  if (!body) return null
  try {
    const r = await (fetchImpl || globalThis.fetch)(LOOK_ENDPOINT, { method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), ...(signal ? { signal } : {}) })
    if (!r || !r.ok) return null
    const got = await r.json()
    if (!got || got.ok !== true || got.state !== 'read') return null
    return { repair: faultsOf(got.repair), reply: typeof got.reply === 'string' && got.reply.trim() ? got.reply : null, keep: got.keep === true }
  } catch {
    return null
  }
}
