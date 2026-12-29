// app/src/components/chart/engine/jsLane/scriptUses.js
//
// ⭐⭐ (2026-12-29) THE SAVED INDICATORS A PROGRAM USES. A JavaScript indicator declares them (`uses: ['Gap from average']`)
// and reads each with `bar.use('Gap from average')`. Its stored document carries a PINNED COPY of each one's formula tree,
// taken when the program was checked (the server's `definition_uses.resolve_for_script`, the one place a tree is copied):
//
//     compute.uses = [{alias, def_id, version, output, name, tree_hash, tree}]
//
// Every value a program reads is already a formula document the formula lane computes (`scriptColumns.js`), so a copy is
// one more such read: an ordinary one-plot formula document (`definitionOfUse`) computed on the chart's bars and handed to
// the run under `use:<alias>` beside its data reads. The server's twin is `alert_user_series._script_data_fns`.
// ⭐⭐ (2026-12-29) A SAVED PROGRAM IS USED THE SAME WAY. Its copy carries the program's text and the settings it was saved
// with instead of a tree (`{..., source, settings}`), and is one more JavaScript document (`definitionOfUse`) the script
// lane runs on the chart's bars; the output read from it (`output`) is the column handed to the run. v1: a program that
// stands on the chart's own bars and uses no saved indicator itself (the server's `definition_uses.program_source`).
// ⛔ NOTHING HERE LOOKS A SAVED INDICATOR UP. What a program computes is the copy in its own document, so an edit to the
// source cannot reach it, and a shared or published program carries what it reads with it.

/** The most saved indicators one program uses (`definition_uses.MAX_USES`) and the longest name it reads one by. */
export const MAX_USES = 8
export const MAX_USE_NAME = 64
/** The key a run is handed one used indicator's column under (`definition_uses.use_key`, the prelude's `__USE_KEY`). */
export const USE_DATA_PREFIX = 'use:'
export const keyOfUse = (alias) => `${USE_DATA_PREFIX}${alias}`

/** The longest program text a copy holds (`script_definitions.MAX_SOURCE_CHARS`). */
export const MAX_COPY_SOURCE = 60000

const isTree = (t) => !!t && typeof t === 'object' && !Array.isArray(t) && typeof t.type === 'string'
const isPlain = (o) => !!o && typeof o === 'object' && !Array.isArray(o)
/** Is this copy a saved PROGRAM's (its text), not a formula's (its tree)? */
export const isProgramCopy = (use) => !!use && typeof use.source === 'string' && !!use.source.trim() && use.tree === undefined
/** The column of a copy's own run that the program is handed: a formula's one plot, a program's named output. */
export const columnOfUse = (use) => (isProgramCopy(use) ? String(use.output) : 'v')
/** The settings a program's copy runs at (the ones it was saved with); none for a formula, whose tree holds its own. */
export const settingsOfUse = (use) => (isProgramCopy(use) && isPlain(use.settings) ? use.settings : {})

/** A script document's pinned copies, each with its tree; `[]` for any other document. */
export function scriptUsesOf(def) {
  const c = def && def.compute
  if (!c || c.kind !== 'script' || !Array.isArray(c.uses)) return []
  return c.uses.filter((u) => u && typeof u === 'object' && typeof u.alias === 'string' && u.alias
    && (isTree(u.tree) || isProgramCopy(u))).slice(0, MAX_USES)
}

/** What the member calls one used indicator: its saved name, else the name the program reads it by. */
export const nameOfUse = (use) => (use && typeof use.name === 'string' && use.name.trim() ? use.name.trim() : String((use && use.alias) || ''))

/** One pinned copy as an ordinary one-plot document, the shape `scriptColumns.js` hands `computeFor`: a formula's tree
 *  under `v`, a program's text under the output read from it. */
export function definitionOfUse(def, use) {
  const label = nameOfUse(use)
  if (isProgramCopy(use)) {
    // ⛔ the output read is part of WHICH document this is: a run is remembered by its document, text and settings
    // (`scriptColumns.js`, `memo`), and holds only the columns its document names. ⚰️ Without it, a copy reading
    // `half` found the run remembered for `scaled`, which holds no `half`, and waited on it for good.
    return { schemaVersion: 1, id: `__script-use:${def && def.id}:${use.alias}:${columnOfUse(use)}`, version: 1,
      compute: { kind: 'script', fn: `script-use:${use.alias}:${use.tree_hash || ''}`, rev: 1, source: use.source, data: [] },
      meta: { name: label }, placement: { target: 'pane', pane: { height: 0.15 } }, inputs: [],
      plots: [{ key: columnOfUse(use), label, style: 'line', role: 'primary' }] }
  }
  return { schemaVersion: 1, id: `__script-use:${def && def.id}:${use.alias}`, version: 1,
    compute: { kind: 'ast', fn: `script-use:${use.alias}:${use.tree_hash || ''}`, rev: 1, ast: use.tree },
    meta: { name: label }, placement: { target: 'pane', pane: { height: 0.15 } }, inputs: [],
    plots: [{ key: 'v', label, style: 'line', role: 'primary' }] }
}

/** Why `compute.uses` is not well formed, in one sentence, or null (`definition_uses.check_script_uses`'s shape half:
 *  the hash is the server's to check). */
export function usesShapeError(uses) {
  if (uses === undefined) return null
  if (!Array.isArray(uses) || uses.length > MAX_USES) return `a list of at most ${MAX_USES} saved indicators this program uses`
  const seen = new Set()
  for (const u of uses) {
    if (!u || typeof u !== 'object' || Array.isArray(u)) return 'each entry is one pinned saved indicator'
    if (typeof u.alias !== 'string' || !u.alias.trim() || u.alias.length > MAX_USE_NAME || seen.has(u.alias)) {
      return `each entry has its own name (at most ${MAX_USE_NAME} characters)`
    }
    seen.add(u.alias)
    if (typeof u.def_id !== 'string' || typeof u.output !== 'string' || !Number.isInteger(u.version)) {
      return `${u.alias} does not say which saved indicator, version and output it copies`
    }
    if (u.source !== undefined) {
      if (!isProgramCopy(u) || u.source.length > MAX_COPY_SOURCE || typeof u.tree_hash !== 'string' || !u.tree_hash) {
        return `${u.alias} carries no program text a copy can hold`
      }
      if (!isPlain(u.settings)) return `${u.alias} carries no settings a copy can hold`
      continue
    }
    if (!isTree(u.tree) || typeof u.tree_hash !== 'string' || !u.tree_hash) return `${u.alias} carries no formula tree`
  }
  return null
}
