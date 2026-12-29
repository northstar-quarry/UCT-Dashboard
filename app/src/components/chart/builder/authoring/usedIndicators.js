// app/src/components/chart/builder/authoring/usedIndicators.js
//
// ⭐⭐ (2026-12-29) A PROGRAM'S `uses` LIST, RESOLVED. A JavaScript indicator names the saved indicators it reads
// (`uses: ['Gap from average']`); when it is checked, the server copies each one's formula tree at its newest version
// (`POST /api/user-definitions/uses/resolve`, `definition_uses.resolve_for_script`) and the copies are stored in the
// program's own document (`compute.uses`, `engine/jsLane/scriptUses.js`). Nothing is saved by the lookup.
// A name that cannot be used (not one of the member's, shared by two, not a formula, reads beyond the chart's bars)
// comes back with its own sentence, which is the check's error.

export const USES_GUARD = 'script:uses'
export const USES_ROUTE = '/api/user-definitions/uses/resolve'
export const USES_UNREACHABLE = 'your saved indicators could not be looked up just now, so the ones this program uses were not copied; check it again'

const _held = new Map()          // the asked list -> the server's answer (a program typed in the editor is checked on every pause)
const HELD_MS = 20000
const HELD_MAX = 16

/** The declared list as the route takes it: `[{alias, name, output}]`, from a run's `meta.uses`. */
export function askedOf(metaUses) {
  return (Array.isArray(metaUses) ? metaUses : [])
    .filter((u) => u && typeof u === 'object' && typeof u.name === 'string')
    .map((u) => ({ alias: String(u.alias || u.name), name: u.name, ...(typeof u.output === 'string' && u.output ? { output: u.output } : {}) }))
}

export const USABLE_ROUTE = '/api/user-definitions/uses/usable'
/**
 * The member's saved indicators, each with whether a program can use it: `{ok: true, indicators: [{def_id, name,
 * version, usable, why}]}` (the check's own answer, name by name), or `{ok: false}` when the list could not be read.
 */
export async function listUsableIndicators() {
  try {
    const r = await fetch(USABLE_ROUTE, { credentials: 'include' })
    const body = r.ok ? await r.json() : null
    return body && Array.isArray(body.indicators) ? { ok: true, indicators: body.indicators } : { ok: false }
  } catch {
    return { ok: false }
  }
}

let _usable = null               // {at, promise}: the list, asked at most once in a while
const USABLE_HELD_MS = 20000
/**
 * (2026-12-29) The member's saved indicators as `listUsableIndicators` answers them (`[]` when the list could not be
 * read), asked at most once every 20 seconds: the editor's completion asks on every keystroke inside the quotes of
 * `bar.use('`. A list that could not be read is asked for again next time.
 */
export function heldUsableIndicators({ now = Date.now(), load = listUsableIndicators } = {}) {
  if (!_usable || now - _usable.at >= USABLE_HELD_MS) {
    const mine = { at: now }
    mine.promise = load().then((r) => {
      if (!r || !r.ok) { if (_usable === mine) _usable = null; return [] }
      return r.indicators
    })
    _usable = mine
  }
  return _usable.promise
}

/** Forget every held answer (a saved indicator changed, a test). */
export function forgetResolvedUses() { _held.clear(); _usable = null }

/**
 * Resolve a program's declared uses. `{ok: true, uses: [pin + tree]}`, or `{ok: false, error}` with the sentence the
 * member reads (the first refusal's, or that the lookup could not be made).
 * @param {{alias: string, name: string, output?: string}[]} asked
 */
export async function resolveUses(asked, { now = Date.now() } = {}) {
  const list = askedOf(asked)
  if (!list.length) return { ok: true, uses: [] }
  const key = JSON.stringify(list)
  const hit = _held.get(key)
  if (hit && now - hit.at < HELD_MS) return hit.answer
  const unreachable = { ok: false, error: USES_UNREACHABLE }
  let answer = unreachable
  try {
    const r = await fetch(USES_ROUTE, { method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ uses: list }) })
    const body = r.ok ? await r.json() : null
    const refused = body && Array.isArray(body.refused) ? body.refused : []
    if (body && Array.isArray(body.uses)) {
      if (refused.length) answer = { ok: false, error: String(refused[0].sentence || USES_UNREACHABLE) }
      else if (body.uses.length === list.length) answer = { ok: true, uses: body.uses }
    }
  } catch {
    answer = unreachable
  }
  if (answer !== unreachable) {          // a lookup that could not be made is asked again next time
    _held.set(key, { at: now, answer })
    if (_held.size > HELD_MAX) _held.delete(_held.keys().next().value)
  }
  return answer
}
