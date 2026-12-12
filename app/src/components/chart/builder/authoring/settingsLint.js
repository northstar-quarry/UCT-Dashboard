// app/src/components/chart/builder/authoring/settingsLint.js
//
// ⭐⭐ (2026-12-12, dev set A, fix lane U) ONE EXPOSED SETTING PER DRAWN COLOUR, THRESHOLD AND WINDOW. Two ways a settings
// list lies, read off a definition: an input nothing on a shown line reads (a control that moves nothing), and a drawn
// literal that repeats an input's value (the control moves one of the two). `settingsLint.test.js` holds every document the
// conversation engine writes to none; the script lanes' half is `api/services/door_lints.py`.
import { outputTrees } from './slots'

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const COLOUR_FIELDS = ['color', 'colorUp', 'colorDown', 'fillColor']

/** Every `$key` and every series name inside `v`. */
function namesIn(v, out) {
  if (typeof v === 'string') { if (v.startsWith('$')) out.add(v.slice(1)); return out }
  if (Array.isArray(v)) { v.forEach((x) => namesIn(x, out)); return out }
  if (!isObj(v)) return out
  if (v.type === 'series' && typeof v.name === 'string') out.add(v.name)
  for (const x of Object.values(v)) namesIn(x, out)
  return out
}
const sameColour = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase()

/** `[{code: 'unread-input' | 'literal-beside-input', key, where?}]`; [] when every setting moves what it names.
 *  `def` is the STORED document (references unresolved). */
export function settingsFindings(def) {
  const inputs = (def && Array.isArray(def.inputs) ? def.inputs : []).filter((s) => s && typeof s.key === 'string')
  const plots = (def && Array.isArray(def.plots) ? def.plots : []).filter(isObj)
  const shown = plots.filter((p) => p.hidden !== true)
  const read = namesIn([shown, def && def.paints, def && def.objects, outputTrees(def || {}).map((o) => o.tree)], new Set())
  for (const s of inputs) if (s.activeWhen) namesIn(`$${s.activeWhen.key}`, read)
  const out = inputs.filter((s) => !read.has(s.key)).map((s) => ({ code: 'unread-input', key: s.key }))
  for (const s of inputs) {
    const hit = (where) => out.push({ code: 'literal-beside-input', key: s.key, where })
    if (s.type === 'color') {
      if (!read.has(s.key)) continue
      for (const p of shown) {
        // a line coloured by a full set of states never draws its own colour
        const full = Array.isArray(p.colorPalette) && p.colorPalette.some((c) => String(c).startsWith('$'))
        for (const f of COLOUR_FIELDS) if (!(f === 'color' && full) && sameColour(p[f], s.default)) hit(`plots.${p.key}.${f}`)
      }
    } else if (Number.isFinite(s.default)) {
      for (const p of shown) if (p.style === 'hlines' && Array.isArray(p.levels) && p.levels.includes(s.default)) hit(`plots.${p.key}.levels`)
    }
  }
  return out
}
