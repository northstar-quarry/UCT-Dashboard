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
// lane runs on the chart's bars; the output read from it (`output`) is the column handed to the run.
// ⭐⭐ (2026-12-29) AND IT MAY ITSELF USE SAVED INDICATORS. Its copy carries the copies IT was saved with (`uses`, the
// same shape, at most `MAX_USE_DEPTH` layers in all), its document holds them as its own `compute.uses`
// (`definitionOfUse`), and so they are computed and handed to its run exactly as a program's own are, one layer down.
// ⭐⭐ (2026-12-29) AND IT MAY READ OTHER SYMBOLS, TIMEFRAMES AND UCT DATA. The copy carries the lists its text declares
// (`reads: {symbols, timeframes, data}`), its document declares them (`definitionOfUse`), and the program that uses it
// LISTS THEM IN ITS OWN DOCUMENT (`withCopyReads`, `jsScriptAnswer.definitionFromScript`): what a chart fetches, and
// what a server lane loads, is decided from the document it draws, so nothing else has to learn of a copy.
// ⛔ NOTHING HERE LOOKS A SAVED INDICATOR UP. What a program computes is the copy in its own document, so an edit to the
// source cannot reach it, and a shared or published program carries what it reads with it.

/** The most saved indicators one program uses (`definition_uses.MAX_USES`) and the longest name it reads one by. */
export const MAX_USES = 8
export const MAX_USE_NAME = 64
/** The key a run is handed one used indicator's column under (`definition_uses.use_key`, the prelude's `__USE_KEY`). */
export const USE_DATA_PREFIX = 'use:'
export const keyOfUse = (alias) => `${USE_DATA_PREFIX}${alias}`

/** How deep saved indicators are used (`definition_uses.MAX_USE_DEPTH`): a program's own copies are layer 1. */
export const MAX_USE_DEPTH = 3
/** The longest program text a copy holds (`script_definitions.MAX_SOURCE_CHARS`). */
export const MAX_COPY_SOURCE = 60000

const isTree = (t) => !!t && typeof t === 'object' && !Array.isArray(t) && typeof t.type === 'string'
const isPlain = (o) => !!o && typeof o === 'object' && !Array.isArray(o)
/** Is this copy a saved PROGRAM's (its text), not a formula's (its tree)? */
export const isProgramCopy = (use) => !!use && typeof use.source === 'string' && !!use.source.trim() && use.tree === undefined
/** The column of a copy's own run that the program is handed: a formula's one plot, a program's named output. */
export const columnOfUse = (use) => (isProgramCopy(use) ? String(use.output) : 'v')
/** The kinds of read a program document lists (`definition_uses.READ_KINDS`) and the most of one kind a copy holds. */
export const READ_KINDS = Object.freeze(['symbols', 'timeframes', 'data'])
export const MAX_COPY_READS = 64
const namesOf = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()) : [])
/**
 * What a copy reads beyond the chart's bars: `{symbols, timeframes, data}`, each a list (empty when none).
 * ⭐⭐ (2026-12-30) A FORMULA's copy lists what its tree reads the same way (`sym('QQQ', close)`, `sym('CBOE:VVIX',
 * close)`, `tf(close, 'W')`: `definition_uses.tree_reads`). The program that uses it lists it in its own document
 * (`withCopyReads`), so the chart fetches it, and the formula lane finds it where it finds the program's own.
 */
export const readsOfUse = (use) => {
  const r = use && isPlain(use.reads) ? use.reads : {}
  return { symbols: namesOf(r.symbols), timeframes: namesOf(r.timeframes), data: namesOf(r.data) }
}
/** Is `reads` a list of reads a copy can hold (which ones they are is the server's to check)? */
const readsShapeOk = (reads) => isPlain(reads) && Object.keys(reads).length > 0
  && Object.entries(reads).every(([k, v]) => READ_KINDS.includes(k) && Array.isArray(v) && v.length > 0
    && v.length <= MAX_COPY_READS && v.every((n) => typeof n === 'string' && n.trim() && n.length <= MAX_USE_NAME))
/** The comparison rule one FORMULA copy is computed under: what it carries (1 or 2), else 2 (`definition_uses.semantics_of_copy`). */
export const semanticsOfUse = (use) => (use && use.semantics === 1 ? 1 : 2)
/**
 * ⭐⭐ (2026-12-30) What the copy of a formula that came from a Pine script says of its origin (`definition_uses.COPY_PINE`):
 * the facts of `meta` its values are computed under. Its `bar_index` counts from the symbol's first bar and its `var`
 * began there, so off the listing a value that depends on them is withheld, as it is on the saved indicator itself.
 */
const PINE_FACTS = Object.freeze({
  recurrenceOrigin: (v) => v === 'pine', pineVersion: (v) => v === null || Number.isInteger(v),
  doorVersion: (v) => Number.isInteger(v), naConditionFalse: (v) => v === true,
  importedFrom: (v) => isPlain(v) && Object.keys(v).length === 1 && v.dialect === 'pine',
})
/** What one copy computes: its hash and, for a formula that came from a Pine script, the facts it is computed under
 *  (`definition_uses.mark_of`): a copy updated to keep them is another function, so the chart computes it again. */
export const markOfUse = (use) => `${use.tree_hash || ''}${isPlain(use.pine)
  ? `~${JSON.stringify(Object.entries(use.pine).sort(([a], [b]) => (a < b ? -1 : 1)))}` : ''}`
const pineShapeOk = (p) => isPlain(p) && Object.entries(p).every(([k, v]) => Object.hasOwn(PINE_FACTS, k) && PINE_FACTS[k](v))
  && (p.recurrenceOrigin === 'pine' ? p.importedFrom === undefined : p.importedFrom !== undefined && Object.keys(p).length === 1)
/** `own` (one kind of a program's declared reads) with what its copies read of that kind, each name once. */
export function withCopyReads(own, uses, kind) {
  const out = namesOf(own)
  const have = new Set(out.map((n) => n.trim().toUpperCase()))
  for (const use of Array.isArray(uses) ? uses : []) {
    for (const n of readsOfUse(use)[kind] || []) {
      const k = n.trim().toUpperCase()
      if (!have.has(k)) { have.add(k); out.push(n) }
    }
  }
  return out
}
/** The settings a program's copy runs at (the ones it was saved with); none for a formula, whose tree holds its own. */
export const settingsOfUse = (use) => (isProgramCopy(use) && isPlain(use.settings) ? use.settings : {})

const copiesIn = (uses) => (Array.isArray(uses) ? uses.filter((u) => u && typeof u === 'object' && typeof u.alias === 'string' && u.alias
  && (isTree(u.tree) || isProgramCopy(u))).slice(0, MAX_USES) : [])
/** A script document's pinned copies, each with its tree; `[]` for any other document. */
export function scriptUsesOf(def) {
  const c = def && def.compute
  if (!c || c.kind !== 'script') return []
  return copiesIn(c.uses)
}
/** The copies a program's copy was itself saved with (the layer below it); `[]` for a formula's copy. */
export const usesOfUse = (use) => (isProgramCopy(use) ? copiesIn(use.uses) : [])

/** What the member calls one used indicator: its saved name, else the name the program reads it by. */
export const nameOfUse = (use) => (use && typeof use.name === 'string' && use.name.trim() ? use.name.trim() : String((use && use.alias) || ''))

/** One pinned copy as an ordinary one-plot document, the shape `scriptColumns.js` hands `computeFor`: a formula's tree
 *  under `v`, a program's text under the output read from it. */
export function definitionOfUse(def, use) {
  const label = nameOfUse(use)
  if (isProgramCopy(use)) {
    const reads = readsOfUse(use)
    const inner = usesOfUse(use)
    // ⛔ the output read is part of WHICH document this is: a run is remembered by its document, text and settings
    // (`scriptColumns.js`, `memo`), and holds only the columns its document names. ⚰️ Without it, a copy reading
    // `half` found the run remembered for `scaled`, which holds no `half`, and waited on it for good.
    return { schemaVersion: 1, id: `__script-use:${def && def.id}:${use.alias}:${columnOfUse(use)}`, version: 1,
      compute: { kind: 'script', fn: `script-use:${use.alias}:${use.tree_hash || ''}`, rev: 1, source: use.source, data: reads.data,
        ...(reads.symbols.length ? { symbols: reads.symbols } : {}), ...(reads.timeframes.length ? { timeframes: reads.timeframes } : {}),
        // the copies it was saved with are ITS document's own: computed and handed to its run as this one's are
        ...(inner.length ? { uses: inner } : {}) },
      meta: { name: label }, placement: { target: 'pane', pane: { height: 0.15 } }, inputs: [],
      plots: [{ key: columnOfUse(use), label, style: 'line', role: 'primary' }] }
  }
  // ⭐⭐ (2026-12-29) UNDER THE COMPARISON RULE ITS SOURCE IS COMPUTED UNDER (`use.semantics`, 1 or 2;
  // `definition_uses.COPY_SEMANTICS`): a comparison with a bar that has no value is unknown under 2, false under 1.
  // ⚰️ This document carried no rule, so the chart computed every copy under 1 while the server computed it under 2:
  // where a used `close > sma(close, 50)` had no average yet, the chart handed the program 0 and an alert handed it
  // nothing. A copy stored before this carries none and is computed under 2 by both.
  // ⭐⭐ (2026-12-30) the UCT data it lists is vouched for as the program's own is (`scriptColumns.dataReadDefinition`), or
  // the formula lane takes a company figure's name for a symbol somebody typed and refuses it
  const vouched = readsOfUse(use).data
  return { schemaVersion: 1, id: `__script-use:${def && def.id}:${use.alias}`, version: 1,
    compute: { kind: 'ast', fn: `script-use:${use.alias}:${markOfUse(use)}`, rev: 1, ast: use.tree },
    meta: { name: label, ...(semanticsOfUse(use) === 2 ? { semantics: 2 } : {}),
      ...(vouched.length ? { formulaDataReads: vouched } : {}),
      // its symbols are the program's own list, in our store's spelling, whatever the script it came from spelled
      ...(isPlain(use.pine) ? { ...use.pine, storeSymbols: true } : {}) }, placement: { target: 'pane', pane: { height: 0.15 } }, inputs: [],
    plots: [{ key: 'v', label, style: 'line', role: 'primary' }] }
}

/** Why `compute.uses` is not well formed, in one sentence, or null (`definition_uses.check_script_uses`'s shape half:
 *  the hash is the server's to check). */
export function usesShapeError(uses, depth = 1) {
  if (uses === undefined) return null
  if (!Array.isArray(uses) || uses.length > MAX_USES || (depth > 1 && !uses.length)) return `a list of at most ${MAX_USES} saved indicators this program uses`
  if (depth > MAX_USE_DEPTH) return `saved indicators are used at most ${MAX_USE_DEPTH} layers deep`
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
    if (u.semantics !== undefined && (u.source !== undefined || (u.semantics !== 1 && u.semantics !== 2))) {
      return `${u.alias} carries a comparison rule a copy cannot hold`
    }
    if (u.pine !== undefined && (u.source !== undefined || u.semantics !== 1 || !pineShapeOk(u.pine))) {
      return `${u.alias} carries Pine facts a copy cannot hold`
    }
    if (u.source !== undefined) {
      if (!isProgramCopy(u) || u.source.length > MAX_COPY_SOURCE || typeof u.tree_hash !== 'string' || !u.tree_hash) {
        return `${u.alias} carries no program text a copy can hold`
      }
      if (!isPlain(u.settings)) return `${u.alias} carries no settings a copy can hold`
      if (u.reads !== undefined && !readsShapeOk(u.reads)) return `${u.alias} carries no list of reads a copy can hold`
      if (u.uses !== undefined) {
        // the copies it was saved with: the same shape, one layer down
        const inner = usesShapeError(u.uses, depth + 1)
        if (inner) return `${u.alias} > ${inner}`
      }
      continue
    }
    if (u.uses !== undefined) return `${u.alias} carries a list of used indicators a formula's copy cannot hold`
    if (!isTree(u.tree) || typeof u.tree_hash !== 'string' || !u.tree_hash) return `${u.alias} carries no formula tree`
    if (u.reads !== undefined && !readsShapeOk(u.reads)) return `${u.alias} carries no list of reads a copy can hold`
  }
  return null
}
