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
// ⛔ NOTHING HERE LOOKS A SAVED INDICATOR UP. What a program computes is the copy in its own document, so an edit to the
// source cannot reach it, and a shared or published program carries what it reads with it.

/** The most saved indicators one program uses (`definition_uses.MAX_USES`) and the longest name it reads one by. */
export const MAX_USES = 8
export const MAX_USE_NAME = 64
/** The key a run is handed one used indicator's column under (`definition_uses.use_key`, the prelude's `__USE_KEY`). */
export const USE_DATA_PREFIX = 'use:'
export const keyOfUse = (alias) => `${USE_DATA_PREFIX}${alias}`

const isTree = (t) => !!t && typeof t === 'object' && !Array.isArray(t) && typeof t.type === 'string'

/** A script document's pinned copies, each with its tree; `[]` for any other document. */
export function scriptUsesOf(def) {
  const c = def && def.compute
  if (!c || c.kind !== 'script' || !Array.isArray(c.uses)) return []
  return c.uses.filter((u) => u && typeof u === 'object' && typeof u.alias === 'string' && u.alias && isTree(u.tree)).slice(0, MAX_USES)
}

/** What the member calls one used indicator: its saved name, else the name the program reads it by. */
export const nameOfUse = (use) => (use && typeof use.name === 'string' && use.name.trim() ? use.name.trim() : String((use && use.alias) || ''))

/** One pinned copy as an ordinary one-plot formula document (`v`), the shape `scriptColumns.js` hands `computeFor`. */
export function definitionOfUse(def, use) {
  const label = nameOfUse(use)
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
    if (!isTree(u.tree) || typeof u.tree_hash !== 'string' || !u.tree_hash) return `${u.alias} carries no formula tree`
  }
  return null
}
