// app/src/components/chart/builder/authoring/labelFollows.js
//
// ⭐⭐ (2026-12-12, canary breadth-004) A LABEL THE DOOR WROTE FOLLOWS WHAT IT NAMES. "Nasdaq" switched the line from
// NYSE:NETHL to NASDAQ:NETHL and the legend still read "NYSE net new highs". `derivedName.js` re-derives an automatic label
// and moves a NUMBER in a kept one ("50-Day MA" -> "20-Day MA"); this moves the other things a label names: the symbol, the
// market, the timeframe and the source, read off the formula before and after. No model call.
//
// ⛔ ONLY A TEXT THE DOOR WROTE (`doorTextsOf`, kept on the session's state). A member's own words never change, and a text
// nobody can vouch for (an indicator opened from the store) is left to the assistant, which may rename it.
// ⛔ ONE THING GONE, ONE THING NEW, and the old one is read nowhere any more; anything else is not guessed at.
import { dataReadWords, memberNamed, memberNamePhrases, movedNumber, withNumberMoved } from './derivedName'
import { formulaDataReadOf } from '../../engine/ast/parse'

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const TIMEFRAME_WORDS = Object.freeze({ D: ['Daily', 'Day'], W: ['Weekly', 'Week'], M: ['Monthly', 'Month'] })
export const DOOR_TEXTS_MAX = 120

/** What one formula reads: its symbols, timeframes and bar fields. */
function readsOf(tree) {
  const out = { symbol: new Set(), timeframe: new Set(), source: new Set() }
  const walk = (n) => {
    if (Array.isArray(n)) { n.forEach(walk); return }
    if (!isObj(n)) return
    if (n.type === 'sym' && typeof n.value === 'string') out.symbol.add(n.value)
    else if ((n.type === 'tf' || n.type === 'tf_live') && typeof n.value === 'string') out.timeframe.add(n.value)
    else if (n.type === 'series' && typeof n.name === 'string') out.source.add(n.name)
    for (const v of Object.values(n)) if (v && typeof v === 'object') walk(v)
  }
  walk(tree)
  return out
}

/** A market's own name as UCT's data catalogue writes it ("Nasdaq" for NASDAQ), else the prefix itself. */
function marketName(ticker) {
  const prefix = ticker.split(':')[0]
  const read = formulaDataReadOf(ticker)
  const m = read && typeof read.words === 'string' ? read.words.match(/\(([A-Za-z][^():;]{0,24}):/) : null
  return m && m[1].toLowerCase() === prefix.toLowerCase() ? m[1] : prefix
}

/** The words a label may say the old thing with, each with the words for the new one: `[[from, to], ...]`. */
function wordsOfMove(kind, a, b) {
  if (kind === 'timeframe') {
    const was = TIMEFRAME_WORDS[a]
    const now = TIMEFRAME_WORDS[b]
    return was && now ? was.flatMap((w, i) => [[w, now[i]], [w.toLowerCase(), now[i].toLowerCase()]]) : []
  }
  if (kind === 'source') {
    // a bar field is also an everyday word ("High Volume"), so only where the label says it as the source: "EMA 20 (High)"
    const said = (s) => (/\d/.test(s) ? s.toUpperCase() : s[0].toUpperCase() + s.slice(1))
    return [[`(${said(a)})`, `(${said(b)})`]]
  }
  const pairs = []
  const [wordsA, wordsB] = [dataReadWords(a), dataReadWords(b)]
  if (wordsA && wordsB) pairs.push([wordsA, wordsB])
  pairs.push([a, b])
  const [pa, ...ra] = a.split(':')
  const [pb, ...rb] = b.split(':')
  if (ra.length && rb.length && ra.join(':') === rb.join(':')) pairs.push([pa, marketName(b)], [marketName(a), marketName(b)])
  return pairs
}

/** What an edit moved in ONE formula, as word pairs; [] when nothing a label names moved, or more than one did. */
export function movedWords(before, after) {
  const [a, b] = [readsOf(before), readsOf(after)]
  return ['symbol', 'timeframe', 'source'].flatMap((kind) => {
    const gone = [...a[kind]].filter((v) => !b[kind].has(v))
    const added = [...b[kind]].filter((v) => !a[kind].has(v))
    return gone.length === 1 && added.length === 1 ? wordsOfMove(kind, gone[0], added[0]) : []
  })
}

const escaped = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** `text` with the first pair whose old words it says, as whole words, written with the new ones; else `text`. */
export function withWordsMoved(text, pairs) {
  if (typeof text !== 'string' || !text) return text
  let out = text
  for (const [from, to] of pairs || []) {
    if (!from || from === to) continue
    // ⛔ no lookbehind (older Safari): the character before is captured and written back
    const next = out.replace(new RegExp(`(^|[^A-Za-z0-9:])${escaped(from)}(?![A-Za-z0-9:])`, 'g'), (_m, lead) => lead + to)
    if (next !== out) out = next
  }
  return out
}

/** The pairs every edited formula agrees on, for a text that belongs to no one line (the name, a table's words). */
export function sharedMoves(moves) {
  const said = (moves || []).flat()
  return said.filter(([from, to]) => said.every(([f, t]) => f !== from || t === to))
}

/**
 * Move the door's own texts of a patched model IN PLACE, after `applyDerivedNaming`.
 * @param {object} model   the row model after every op
 * @param {object} before  `namingSnapshot` of the model before them
 * @param {{texts: string[], renamedDefinition: boolean, renamedOutputs: Set<string>, rewritten: Set<string>,
 *          frames: [string, string]|null, cellsBefore: string[]}} ctx
 *   `rewritten`: the table ("table") and settings (by key) this patch wrote itself; `frames`: the whole indicator's timeframe
 * @returns {{changes: object[], cells: string[]|null, texts: string[]}} `cells`: the table's fixed texts when one moved
 */
export function followTexts(model, before, ctx) {
  const door = new Set(ctx.texts || [])
  const out = { changes: [], cells: null, texts: [] }
  if (!model || !before || !(before.trees instanceof Map) || !door.size) return out
  const frame = ctx.frames ? wordsOfMove('timeframe', ctx.frames[0], ctx.frames[1]) : []
  const edited = model.rows.filter((r) => r && r.ast && before.trees.get(r.key)).map((r) => {
    const was = before.trees.get(r.key)
    const now = JSON.stringify(r.ast)
    return { row: r, words: was === now ? [] : movedWords(JSON.parse(was), r.ast), number: was === now ? null : movedNumber(was, now) }
  })
  const keep = (t) => { if (typeof t === 'string' && t) out.texts.push(t) }
  for (const { row, words } of edited) {
    const prior = before.rows.get(row.key)
    if (!prior || prior.auto || ctx.renamedOutputs.has(row.key) || !door.has(prior.label)) continue
    const next = withWordsMoved(row.label, [...words, ...frame])
    if (next !== row.label) { out.changes.push({ kind: 'label-followed', output: row.key, from: row.label, to: next }); row.label = next }
    keep(row.label)
  }
  // a text of no one line: only what every edited formula agrees on, and only when no formula reads the old thing any more
  const stillRead = new Set(model.rows.filter((r) => r && r.ast).flatMap((r) => { const x = readsOf(r.ast); return [...x.symbol, ...x.timeframe, ...x.source] }))
  const gone = (w) => !stillRead.has(w) && ![...stillRead].some((s) => s.split(':')[0] === w || (TIMEFRAME_WORDS[s] || []).some((t) => t.toLowerCase() === w.toLowerCase()))
  const words = [...sharedMoves(edited.map((e) => e.words)).filter(([from]) => gone(from)), ...frame]
  const numbers = edited.map((e) => e.number).filter(Boolean)
  const number = numbers.length && numbers.every((m) => m[0] === numbers[0][0] && m[1] === numbers[0][1]) ? numbers[0] : null
  const moved = (t) => withNumberMoved(withWordsMoved(t, words), number)
  if (!ctx.renamedDefinition && !before.nameAuto && door.has(before.name)) {
    const next = withWordsMoved(model.name, words)             // its number moved already (`applyDerivedNaming`)
    if (next !== model.name) { out.changes.push({ kind: 'name-followed', from: model.name, to: next }); model.name = next }
    keep(model.name)
  }
  for (const x of model.memberInputs || []) {
    if (!x || ctx.rewritten.has(x.key) || !door.has(x.label)) continue
    x.label = moved(x.label)
    keep(x.label)
  }
  if (!ctx.rewritten.has('table') && Array.isArray(ctx.cellsBefore)) {
    const cells = ctx.cellsBefore.map((t) => (door.has(t) ? moved(t) : t))
    cells.forEach((t, i) => { if (door.has(ctx.cellsBefore[i])) keep(t) })
    if (cells.some((t, i) => t !== ctx.cellsBefore[i])) out.cells = cells
  }
  return out
}

/** Every label, name and fixed text the DOOR wrote in `patch`, less what the member gave in their own words. */
export function doorTextsOf(patch, memberWords) {
  const given = memberNamePhrases(memberWords)
  const out = []
  const add = (t) => { if (typeof t === 'string' && t.trim() && !memberNamed(given, t)) out.push(t.trim()) }
  for (const op of (patch && Array.isArray(patch.ops)) ? patch.ops : []) {
    if (!op) continue
    if (op.op === 'create') { add(op.name); (op.outputs || []).forEach((o) => add(o && o.label)); (op.inputs || []).forEach((x) => add(x && x.label)) }
    if (op.op === 'add_output' || op.op === 'rename_output') add(op.label)
    if (op.op === 'rename_definition') add(op.name)
    if (op.op === 'set_input') add(op.input && op.input.label)
    if (op.op === 'set_table') (op.cells || []).forEach((c) => add(c && c.text))
  }
  return out
}

/** The state's list after an applied patch: oldest first, each text once, capped. */
export function withDoorTexts(prev, patch, memberWords) {
  return [...new Set([...(Array.isArray(prev) ? prev : []), ...doorTextsOf(patch, memberWords)])].slice(-DOOR_TEXTS_MAX)
}
