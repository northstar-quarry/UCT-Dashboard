// ⭐⭐ THE SHEET'S PURE DOCUMENT HELPERS (2026-12-22): lifted out of `BuilderSheet.jsx`, which re-exports them.
//
// ⛔⛔ A MODULE THE SHEET'S GRAPH REACHES NEVER IMPORTS FROM THE `BuilderSheet` BARREL. The sheet imports the member
// pane (`memberPane/MemberPane.jsx`, `PineBox.jsx`, `PineEditorStatus.jsx`), whose door (`memberPaneDefinition.js`) and
// the authoring model (`authoring/model.js`, `applyPatch.js`, `conversationSave.js`, `builtinCopy.js`) used to import
// `buildDefinition` / `draftDefId` / these helpers back through `../BuilderSheet`: a cycle. A cycle hands its inner
// module the sheet's namespace BEFORE the sheet has run its `export` lines, so whichever module loaded first decided
// whether `buildDefinition` was a function when the door ran. Under the test runner, which loads modules one `await`
// at a time, the chart's lazy sheet import left the namespace half-built while a test ran the door:
// `(0, __vite_ssr_import_40__.buildDefinition) is not a function`, red on some CI runs of stockChartWiring B1 and
// green on others. Each name now comes from the module that defines it, and no module the sheet reaches imports the
// sheet: `memberPane/memberDoorNoSheetCycle.test.js` (the red run's module order, and the static graph).
import { BUILDER_INPUTS } from './builderInputs'
import { rowCarriesPresentation } from './presentationPreserve'
import { rowIsNewLine } from '../engine/lineIdentity'

/** A client-side id, replaced by the server on a create.
 *
 *  ⛔ THE SERVER MINTS THE REAL ONE. This exists only so the document can be run
 *  through `validateUserDefinitions` — the shipped validation door — BEFORE it
 *  is sent, and `defSchema`'s `ID_RE` needs something to look at. Sending a
 *  guessed id as authoritative would let one member write into another's
 *  namespace, which is why `POST` overwrites whatever arrives. */
export function draftDefId() {
  const bytes = new Uint8Array(6)
  const c = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined
  if (c && typeof c.getRandomValues === 'function') c.getRandomValues(bytes)
  else for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256)
  return 'u_' + [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** Is this row exactly what `newPlotRow` produces, but for its source?
 *  ⛔ ONE PREDICATE, because it is what decides whether a document takes the
 *  BYTE-IDENTICAL schema-1 path. Checking a subset of the fields (the brief
 *  checked key and style) silently discards whichever ones it forgot — a
 *  recoloured or hidden plot 1 would have written a document that ignored both. */
// ⭐ P2 — exported for `authoring/model.js` (the conversational path takes the SAME plain test).
export function isUntouchedRow(row) {
  return !!row
    && row.key === 'value'
    && row.style === 'line'
    && row.hidden !== true
    // ⭐ 2026-09-26 — a displaced plot is not the untouched default: the legacy
    // single-plot document has no `plots[].displace`, so it would drop it.
    && !(Number.isInteger(row.displace) && row.displace !== 0)
    && String(row.label || '').trim() === ''
    && row.color === BUILDER_INPUTS[0].default
    && row.width === BUILDER_INPUTS[1].default
    // ⭐ P2 — a row carrying presentation the legacy body cannot hold (a colour
    // mode, an opacity, a fill, a marker) is not the untouched default either;
    // the schema-1 document would silently drop it.
    && !rowCarriesPresentation(row)
    // ⭐ LINE IDENTITY — a row added (or re-keyed) in this edit is a NEW line, which
    // only the v2 body can say (`newLine`); the schema-1 body would continue the old one.
    && !rowIsNewLine(row)
}

/** The data plots of a stored document, in document order.
 *
 *  ⛔ GUIDES ARE NOT ROWS. An `hlines` plot carries levels, not editable text,
 *  so it has no box and no source. Lifted out of `openForEdit` rather than
 *  copied beside it: two filters that agree today are the second-authority
 *  defect this repo keeps paying for. */
export function dataPlotDefs(def) {
  const plots = Array.isArray(def && def.plots) ? def.plots : []
  return plots.filter((p) => p && typeof p.key === 'string' && p.style !== 'hlines')
}

/** The STORED text for one data plot, or `null` when the document has none.
 *
 *  ⛔⛔ `compute.source` IS THE SCAN TREE'S TEXT, NOT PLOT 1'S. The document's
 *  own construction site says it in as many words — *"an ALIAS, not the first
 *  plot's source"* — so on a multi-plot document whose scan is not plot 1,
 *  `compute.source` and the plot-1 box are TWO DIFFERENT PLOTS. Anything asking
 *  "has this box changed?" must ask per plot, keyed, and only fall back to the
 *  alias for a single-tree document that carries no `sources` map.
 *
 *  ⭐ AND THIS IS THE FUNCTION THE RESTORE FILLS THE BOXES WITH, so "the box has
 *  moved on" is answered by the same authority that decided what was in it. */
export function storedSourceFor(compute, key, i) {
  const c = compute || {}
  const stored = c.sources && c.sources[key]
  if (typeof stored === 'string' && stored.trim() !== '') return stored
  return (i === 0 && !c.sources && typeof c.source === 'string') ? c.source : null
}
