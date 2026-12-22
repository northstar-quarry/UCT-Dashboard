// app/src/components/chart/builder/authoring/drawnPlotName.js
//
// ⭐ (2026-12-21) WHAT AN UNTITLED PLOT DRAWS, IN WORDS, from its own tree (`derivedName.nameOfTree`, the name a formula
// built here is given): "EMA 50", "RSI 14". The settings form names an untitled Pine plot by it
// (`engine/pinePresentation.js::plotTitlesOf`).
//
// ⛔ It lives HERE, and each caller hands it to `pinePresentation` (`plotTitlesOf(def, drawnNameOfPlot)`), because that
// module is inside the Pine runtime's compute closure (`tools/pine_runtime_closure.mjs`) and the builder's naming is
// not: imported there, a change to a builder file would have to redeploy the runtime service.
import { nameOfTree, isClipped } from './derivedName.js'

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)

/** The longest name an untitled plot takes from what it draws; a longer one is a formula, not a name. */
export const DRAWN_NAME_MAX = 28

/** Null when the document holds no tree for the plot (a runtime document), or the words run past `DRAWN_NAME_MAX`. */
export function drawnNameOfPlot(p, def) {
  const c = isObj(def) && isObj(def.compute) ? def.compute : null
  if (!c || !isObj(p) || typeof p.key !== 'string') return null
  const tree = isObj(c.trees) ? c.trees[p.key] : (p.key === 'value' ? c.ast : null)
  if (!isObj(tree)) return null
  let name = null
  try { name = nameOfTree(tree) } catch { return null }
  return typeof name === 'string' && name && name.length <= DRAWN_NAME_MAX && !isClipped(name) ? name : null
}
