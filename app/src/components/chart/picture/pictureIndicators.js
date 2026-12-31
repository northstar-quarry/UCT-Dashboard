// AN INDICATOR IN A PICTURE THAT UCT HAS NO BUILT-IN FOR (owner 2026-12-31: "use our custom indicator engine to build its
// best guess"). `POST /api/chart-picture/custom` writes a script for each one; this module runs it through the same door as
// a pasted script (`memberPaneDefinition`), sends one that does not run back once with the engine's reason, and saves the
// ones that do as the member's own indicators when they keep the template.
//
// Loaded only when a picture holds one: the script engine is large.
import { memberPaneDefinition } from '../builder/memberPane/memberPaneDefinition'
import { storeScriptDefinition } from '../builder/conversationSave'
import { saveUserDefinition } from '../../../hooks/useUserDefinitions'
import * as registry from '../engine/nativeRegistry'

const ENDPOINT = '/api/chart-picture/custom'

async function askFor(file, rows, signal) {
  const form = new FormData()
  form.append('file', file)
  form.append('indicators', JSON.stringify(rows.map(({ label, where, colors, script, why }) => ({ label, where, colors, script, why }))))
  const res = await fetch(ENDPOINT, { method: 'POST', body: form, signal })
  const body = res.ok ? await res.json() : null
  return body?.ok ? body.indicators : []
}

/** A script as a definition the chart can draw, or why it is not one. */
export function drawable(script, name) {
  const got = memberPaneDefinition({ source: script, name })
  if (!got.ok) return { ok: false, why: got.reason || 'it does not run here' }
  const { errors } = registry.validateUserDefinitions([got.definition])
  return errors.length ? { ok: false, why: errors.join('; ') } : { ok: true, definition: got.definition }
}

/** `{ [index]: { name, script, definition } }` for every one of `unmatched` that could be rebuilt. */
export async function buildIndicators(file, unmatched, signal) {
  const built = {}
  let rows = unmatched.slice(0, 3)
  for (let round = 0; round < 2 && rows.length; round++) {
    const answers = await askFor(file, rows, signal)
    const again = []
    for (const a of answers) {
      const row = rows[a.number - 1]
      if (!row) continue
      const name = (a.name || row.label).slice(0, 60)
      const got = drawable(a.script, name)
      if (got.ok) built[row.index] = { name, script: a.script, definition: got.definition }
      else again.push({ ...row, script: a.script, why: got.why })
    }
    rows = again
  }
  return built
}

const previewId = (index) => `u_picture-${index}`
/** The rebuilt ones, drawable on this page before they are saved (the window's preview). `hideIndicators` takes them off
 *  again: one that was not kept must never be offered on the member's own charts. */
export function showIndicators(built) {
  return Object.fromEntries(Object.entries(built).map(([index, b]) => {
    const id = previewId(index)
    const { installed } = registry.installUserDefinitions([{ ...b.definition, id }])
    return [index, installed.length ? { ...b, previewId: id } : b]
  }))
}
export function hideIndicators(built) {
  for (const b of Object.values(built || {})) if (b.previewId) registry.uninstallUserDefinition(b.previewId)
}

/** Save each as the member's own indicator and put it in this page's registry. `{ custom, failed }`: `custom` is what
 *  `templateFromPicture` places, `failed` the reason nothing more was saved. */
export async function keepIndicators(built) {
  const custom = {}
  for (const [index, { name, script, definition, defId }] of Object.entries(built)) {
    if (defId) { custom[index] = { name, defId }; continue }   // saved on the press before
    const res = await storeScriptDefinition(definition, { save: (doc, id, telemetry, options) => saveUserDefinition(doc, id, telemetry, { ...options, pineSource: script }) })
    if (!res.ok) return { custom, failed: `${name} couldn't be saved: ${res.error}` }
    const { installed, errors } = registry.installUserDefinitions([res.storedDoc])
    if (errors.length || !installed.length) return { custom, failed: `${name} was saved, and this chart couldn't draw it.` }
    custom[index] = { name, defId: installed[0].id }
  }
  return { custom, failed: null }
}
