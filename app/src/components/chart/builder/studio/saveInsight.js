// app/src/components/chart/builder/studio/saveInsight.js
//
// ─── ⭐ WHAT A SAVED INDICATOR CAN BE ASKED NEXT (2026-12-09) ──────────────────────────────────────────────
//
// After a Save in Create Indicator the receipt (`SaveReceipt.jsx`) offers two next steps for THAT saved definition:
//   • "How has it done?": the retro study (`builder/EvidenceTab.jsx`, `/api/screener/backtest`), which needs the
//     store's id and the RESULT identity of the tree that was stored (the hash `BuilderSheet`'s Evidence tab reads:
//     `compute.fn`, suffixed for semantics 2, `engine/definitionSemantics.js`). Only a formula (`compute.kind: 'ast'`)
//     has one; a script has no tree to replay, so it is not offered.
//   • "Use as a screener column": the column key the table columns read (`ind:<def_id>.<output>`,
//     `pages/watchlist/indicatorColumns.js`), for the output a member would want in a column: its signal (a markers
//     plot) when it has one, else its first shown line.
//
// Pure. Read off the STORED document (the store's id, never a draft's guess).
import { semanticIdentity, semanticsOf, resultIdentity } from '../../engine/definitionSemantics'
import { isIndicatorColumnKey } from '../../../../pages/watchlist/indicatorColumns'

const DEF_ID = /^u_[0-9a-f]{12}$/
const OUTPUT_KEY = /^[A-Za-z][A-Za-z0-9_]*$/

/** The output a column shows: the first shown markers plot, else the first shown plot, else the first one. Level
 *  guides (`hlines`) are never a column (`indicator_columns.column_plots`). */
export function columnOutputOf(doc) {
  const plots = ((doc && Array.isArray(doc.plots)) ? doc.plots : [])
    .filter((p) => p && typeof p.key === 'string' && OUTPUT_KEY.test(p.key) && p.style !== 'hlines')
  const pick = plots.find((p) => !p.hidden && p.style === 'markers') || plots.find((p) => !p.hidden) || plots[0]
  return pick ? pick.key : null
}

/** The outputs of a document that hold a column (a level guide holds none): `scan_script.scan_plots`. */
const programOutputs = (doc) => ((doc && Array.isArray(doc.plots)) ? doc.plots : [])
  .filter((p) => p && typeof p.key === 'string' && p.key && p.style !== 'hlines')

/**
 * @param {object|null} storedDoc  the stored definition (`conversationSave.storeConversation`)
 * @returns {{defId: string, defHash: string|null, column: string|null, program?: true}|null}  null: no stored id to ask about
 */
export function insightOf(storedDoc) {
  const defId = storedDoc && typeof storedDoc.id === 'string' && DEF_ID.test(storedDoc.id) ? storedDoc.id : null
  if (!defId) return null
  const compute = storedDoc.compute || {}
  let defHash = null
  if (compute.kind === 'ast' && compute.ast) {
    defHash = typeof compute.fn === 'string' && compute.fn ? semanticIdentity(compute.fn, semanticsOf(storedDoc)) : resultIdentity(storedDoc)
  }
  const out = columnOutputOf(storedDoc)
  const column = out && isIndicatorColumnKey(`ind:${defId}.${out}`) ? `ind:${defId}.${out}` : null
  // (2026-12-29) a JavaScript indicator with exactly one output is a screen the server replays
  // (`api/services/screener/script_replay.py`, the authority: any other program is refused there, by name). Its
  // receipt is filed under a hash of the stored document, which is the server's to state, so none is derived here.
  const program = compute.kind === 'script' && programOutputs(storedDoc).length === 1
  return { defId, defHash: defHash || null, column, ...(program ? { program: true } : null) }
}

/** (2026-12-29) The door's one name, on the save receipt and on the indicator's row in Your indicators. */
export const SCREENER_COLUMN_LABEL = 'Use as a screener column'
