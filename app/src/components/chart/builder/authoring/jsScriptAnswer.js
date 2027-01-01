// app/src/components/chart/builder/authoring/jsScriptAnswer.js
//
// ⭐⭐ THE SCRIPT LANE'S ANSWER IN THE BUILDER (2026-11-29): the assistant wrote a UCT JavaScript indicator
// (`api/services/script_js_conversation.py`). This window runs it in the sandbox ON THE MEMBER'S CHART (the bars the
// chart computes on), sends the sandbox's own error back for a repair (at most `MAX_JS_ROUNDS`), and turns the
// program's own declaration (`indicator({ name, pane, inputs, outputs })`) into a stored definition
// (`compute.kind === 'script'`) the member adds to the chart with one press.
//
// ⛔ THE VERDICT IS THE SANDBOX'S, NEVER THE ASSISTANT'S: "Runs on this chart" is said only after a run over the chart's
// bars returned every declared output; anything else names the sandbox's error.
import { cornerLine, cornerMetaOf, rememberCorner } from './tablePlace'
import CROSS from './crossContext.json'
import { DATE_INPUT_PATTERN } from '../../engine/defSchema.js'
import { chipName } from '../../engine/labelText.js'
import { loadSandbox, runScript, ScriptLaneError } from '../../engine/jsLane/jsSandbox.js'
import { scriptReadRefusal } from '../../engine/jsLane/scriptReads.js'
import { UNKNOWN_DATA_GUARD, unknownDataReads, unknownDataSentence } from '../../engine/scriptDataNames.js'
import { DEEPVUE_READS, DEEPVUE_SYMBOL_PATTERN, DEEPVUE_SYMBOL_MAX, DEEPVUE_SYMBOL_HINT, uctReadOf } from '../../engine/jsLane/deepvueReads.js'
import { plotsFromScriptMeta } from '../../engine/jsLane/scriptDrawings.js'
import { coloursFollow } from '../../engine/jsLane/colourFollows.js'
import { usesShapeError, withCopyReads } from '../../engine/jsLane/scriptUses.js'
import { resolveUses, USES_GUARD } from './usedIndicators.js'
import { homePartOf, panePartsOf, partDefinition } from '../../engine/paneParts.js'

export const MAX_JS_ROUNDS = 2
/** The line under a build that runs: a first build, and an edit of one (which may already be on the chart). */
export const RUNS_NEW = 'Runs on this chart. UCT computed every bar of it here; nothing was added yet.'
export const RUNS_EDITED = 'Runs on this chart. UCT computed every bar of it here.'
// ⭐⭐ (2026-12-16, capability K025 / K028 / K032, dev J021: "the markers are tiny and easy to miss") A SIGNAL IS DRAWN TO BE SEEN.
// At the chart's own size 1 an arrow is about 8 px at the default zoom, next to candles and four averages. A marker that
// names no size and carries no text is drawn at 1.5; a size the script names (`size: 'small'`, 0.25 to 4) is drawn as named,
// and a marker with text keeps the chart's own (its label would grow with it).
export const MARKER_SIZE = 1.5
const MARKER = Object.freeze({ above: { position: 'aboveBar', shape: 'arrowDown' }, below: { position: 'belowBar', shape: 'arrowUp' }, size: MARKER_SIZE })
const INPUT_KINDS = Object.freeze({ int: 'int', float: 'float', number: 'float', bool: 'bool', boolean: 'bool',
  color: 'color', colour: 'color', symbol: 'string', choice: 'enum', source: 'enum', session: 'string', date: 'string',
  price: 'float', text: 'string' })
const SESSION = /^\d{4}-\d{4}(?::[1-7]{1,7})?$/
//: (2026-12-13) a source setting's list: the series a JavaScript run reads by name (`prelude.js::__BUILTIN`)
export const SOURCE_OPTIONS = Object.freeze([['close', 'Close'], ['open', 'Open'], ['high', 'High'], ['low', 'Low'],
  ['hl2', 'HL2'], ['hlc3', 'HLC3'], ['ohlc4', 'OHLC4'], ['volume', 'Volume']])
const HEX_COLOUR = /^#([0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/
/** "YYYY-MM-DD" that names a real calendar day (never "2026-02-30") */
export function isCalendarDay(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(typeof v === 'string' ? v : '')
  if (!m) return false
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]))
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3]
}

/**
 * One setting a program declares (`inputs: { key: spec }`) as the stored definition's input, or null for one the panel
 * cannot hold. ⛔ An int, a float and a bool are written EXACTLY as before (key, label, type, default, min, max).
 * ⭐⭐ (2026-12-13, rank 4) a COLOUR (`'#RRGGBB'` / `'#RRGGBBAA'`) and a SYMBOL (a US ticker the program reads with
 * `bar.symbol(bar.input.<key>)`: a text box, upper-cased, held to the store's spelling, and a read the chart fetches,
 * `scriptRead: 'symbol'`, `engine/jsLane/scriptReads.js::scriptDocumentAt`).
 */
const AW_VALUE = (v) => typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))
function activeWhenOf(aw) {
  if (!aw || typeof aw !== 'object' || typeof aw.key !== 'string' || !aw.key) return null
  if ('equals' in aw && AW_VALUE(aw.equals)) return { key: aw.key, equals: aw.equals }
  if ('notEquals' in aw && AW_VALUE(aw.notEquals)) return { key: aw.key, notEquals: aw.notEquals }
  if (Array.isArray(aw.in) && aw.in.length && aw.in.length <= 12 && aw.in.every(AW_VALUE)) return { key: aw.key, in: [...aw.in] }
  return null
}

export function storedInputOf(key, s) {
  const type = s && INPUT_KINDS[s.type]
  if (!type) return null
  // ⭐⭐ (2026-12-16, roadmap phase 3 item 8) A SETTING MAY SAY WHICH GROUP IT SITS IN AND WHAT IT DOES. The panel has drawn
  // an input's `group` (a collapsible section) and `tooltip` (on its label) since Pine documents brought theirs; a
  // JavaScript indicator's were dropped here, so twelve settings stood in one flat list. Text only, and bounded.
  const words = (v, max) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : '')
  const group = words(s.group, 40)
  const tooltip = words(s.tooltip, 200)
  // (2026-12-20, PAR-17) greyed unless another setting has a value (`prelude.js::__checkActiveWhen` checked its shape)
  const aw = activeWhenOf(s.activeWhen)
  const base = { key, label: s.label || key, type, default: s.default, ...(group ? { group } : {}), ...(tooltip ? { tooltip } : {}),
    ...(aw ? { activeWhen: aw } : {}) }
  if (s.type === 'symbol') {
    const v = typeof s.default === 'string' ? s.default.trim().toUpperCase() : ''
    // ⭐⭐ (2026-12-22) a ported Deepvue program's symbol setting takes UCT's market breadth too, by the read's own name
    if (s.uctReads === true && (uctReadOf(DEEPVUE_READS, v) || v === '' || new RegExp(CROSS.tickerPattern).test(v))) {
      return { ...base, default: uctReadOf(DEEPVUE_READS, v) || v, pattern: DEEPVUE_SYMBOL_PATTERN, case: 'upper', maxLength: DEEPVUE_SYMBOL_MAX,
        placeholder: 'SPY', hint: DEEPVUE_SYMBOL_HINT, scriptRead: 'symbol' }
    }
    // ⭐ (2026-12-20) an EMPTY default is "not set yet" (a trade planner's eight ticker boxes): the box stays, for the member
    // to type into, and nothing is read until they do (`scriptDocumentAt` skips an empty value; the schema allows it).
    // ⚰️ Dropped here, the boxes never reached the panel and the build could never draw (P5564n capability-N044).
    if (v !== '' && !new RegExp(CROSS.tickerPattern).test(v)) return null
    return { ...base, default: v, pattern: CROSS.tickerPattern, case: 'upper', maxLength: 7, placeholder: 'SPY',
      hint: 'A US ticker such as SPY or BRK.B', scriptRead: 'symbol' }
  }
  // ⭐⭐ (2026-12-13) a CHOICE is the panel's list (an `enum` of its own texts); a SOURCE is the same list of the series a run
  // reads by name, never another indicator's plot (a `source` input may name one; a JavaScript run cannot read it)
  if (s.type === 'choice') {
    const opts = Array.isArray(s.options) ? s.options.filter((o) => typeof o === 'string' && o.trim()) : []
    return opts.length >= 2 && opts.includes(s.default) ? { ...base, options: opts.map((o) => [o, o]) } : null
  }
  if (s.type === 'session') {
    // a text box held to the session's spelling (a `session` input is the Pine runtime's; the run reads the text)
    return typeof s.default === 'string' && SESSION.test(s.default.trim())
      ? { ...base, default: s.default.trim(), pattern: SESSION.source, maxLength: 18, placeholder: '0930-1600',
        hint: 'HHMM-HHMM, days optional: 0930-1600:23456 (1 is Sunday)' } : null
  }
  if (s.type === 'date') {
    // ⭐⭐ (2026-12-13) a calendar day the member picks (a start date, an anchor): stored as its text, shown as a date picker
    const v = typeof s.default === 'string' ? s.default.trim() : ''
    return isCalendarDay(v) ? { ...base, default: v, pattern: DATE_INPUT_PATTERN, maxLength: 10, placeholder: 'YYYY-MM-DD' } : null
  }
  if (s.type === 'price') {
    // ⭐ (2026-12-30) a level the member places by clicking the chart (`pick: 'price'`, `chart/pinePick.js`). With no default
    // it has no value until then: `default` is left out, never written as null (`defSchema.validateInput`).
    const { default: _none, ...rest } = base
    if (s.default !== undefined && s.default !== null && !(typeof s.default === 'number' && Number.isFinite(s.default))) return null
    return { ...rest, ...(typeof s.default === 'number' ? { default: s.default } : {}), step: 0.01, pick: 'price' }
  }
  if (s.type === 'text') {
    // ⭐⭐ (2026-12-19) words the member types (a caption, a title): a text box of at most 64 characters (`prelude.js::__TEXT_INPUT_MAX`, the schema's string cap)
    return typeof s.default === 'string' && s.default.length <= 64 ? { ...base, maxLength: 64 } : null
  }
  if (s.type === 'source') {
    return SOURCE_OPTIONS.some(([v]) => v === s.default) ? { ...base, options: SOURCE_OPTIONS.map((o) => [...o]) } : null
  }
  if (type === 'color') {
    return typeof s.default === 'string' && HEX_COLOUR.test(s.default.trim()) ? { ...base, default: s.default.trim() } : null
  }
  // (2026-12-16) and a number's `step`, which the panel's stepper reads (the chart-pattern example declared one that
  // never reached it)
  return { ...base, ...(typeof s.min === 'number' ? { min: s.min } : {}), ...(typeof s.max === 'number' ? { max: s.max } : {}),
    ...(Number.isFinite(s.step) && s.step > 0 ? { step: s.step } : {}) }
}

function newId() {
  const bytes = new Uint8Array(6)
  if (globalThis.crypto && typeof globalThis.crypto.getRandomValues === 'function') globalThis.crypto.getRandomValues(bytes)
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256)
  return `u_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`
}

/** A program's own pane range (`indicator({ scale: { min, max } })`, checked by the prelude), else null. */
function fixedScale(meta) {
  const s = meta && meta.scale
  return s && Number.isFinite(s.min) && Number.isFinite(s.max) && s.max > s.min ? { min: s.min, max: s.max } : null
}

/** The stored definition for a program whose sandbox run declared `meta`. */
export function definitionFromScript({ source, data = [], name = '', reply = '' }, meta, { id = newId() } = {}) {
  // ⭐⭐ (2026-11-30, gap #2) every output as the row the chart already draws: colour by bar, fills, backgrounds, levels and
  // candles included (`engine/jsLane/scriptDrawings.js::plotsFromScriptMeta`, the one mapping)
  const { plots: drawn, paints } = plotsFromScriptMeta(meta, MARKER)
  const stored = Object.entries((meta && meta.inputs) || {}).map(([key, s]) => storedInputOf(key, s)).filter(Boolean)
  // a condition on a setting the panel could not hold is dropped, never stored to fail the definition's check
  const kept = new Set(stored.map((i) => i.key))
  const inputs = stored.map((i) => (i.activeWhen && !kept.has(i.activeWhen.key) ? (({ activeWhen, ...rest }) => rest)(i) : i))
  const plots = coloursFollow(drawn, inputs)      // (2027-01-01) a fixed colour that is one of the settings is that setting
  const title = String(name || (meta && meta.name) || 'Indicator').slice(0, 60)
  // ⭐⭐ (2026-11-30, gap #1) the other symbols and higher timeframes the program declares, as the SANDBOX read its
  // declaration (never a regex of the source): stored so the chart knows what to fetch before any run
  // (`engine/jsLane/scriptReads.js`). Absent when it declares none, so a document without them is byte-identical.
  const listed = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x) : [])
  // ⭐⭐ (2026-12-29) the saved indicators it uses, each the pinned copy the check resolved (`checkJs`, `usedIndicators.js`):
  // stored beside the source so every run computes the copy, never the source as it is later. Absent when it uses none.
  const uses = meta && Array.isArray(meta.usesResolved) && meta.usesResolved.length && !usesShapeError(meta.usesResolved)
    ? meta.usesResolved : []
  // ⭐⭐ (2026-12-29) ...AND WHAT A SAVED PROGRAM IT USES READS IS LISTED HERE TOO (`scriptUses.js::withCopyReads`): the
  // chart fetches, and every server lane loads, what the document it draws lists, so a copy's reads are this
  // document's reads. The program's own text may declare fewer than its document lists (the run checks the other way).
  const symbols = withCopyReads(listed(meta && meta.symbols), uses, 'symbols')
  const timeframes = withCopyReads(listed(meta && meta.timeframes), uses, 'timeframes')
  const dataReads = withCopyReads(Array.isArray(data) ? data : [], uses, 'data')
  return {
    schemaVersion: 1, id, version: 1,
    compute: { kind: 'script', fn: `script:${id}`, rev: 1, source, data: uses.length ? dataReads : (Array.isArray(data) ? data : []),
      ...(symbols.length ? { symbols } : {}), ...(timeframes.length ? { timeframes } : {}), ...(uses.length ? { uses } : {}) },
    meta: { name: title, shortName: chipName(title), category: 'Custom', description: String(reply || '').slice(0, 400),
      tags: ['custom', 'javascript'] },
    // (2026-12-20) a program's own 'scale: { min, max }' frames its pane as the chart's RSI is (`pool.fixedRangeProvider`)
    placement: meta && meta.pane === 'price' ? { target: 'price' }
      : { target: 'pane', pane: { height: 0.2 }, ...(fixedScale(meta) ? { scale: fixedScale(meta) } : {}) },
    inputs, plots,
    ...(paints.length ? { paints } : {}),
  }
}

/** The first pane a multi-pane program names that holds nothing drawn, or null. `drawings`: the run's own. A pane its lines,
 *  labels, boxes or tables stand in is not empty (2026-12-22, challenge-X011: "the price pane holds no drawn output" was
 *  said over the trend lines drawn there; the server's check has said so since 12-19, `door_self_verify.js_checks`). */
export function emptyPaneOf(meta, drawings = []) {
  const def = definitionFromScript({ source: '' }, meta, { id: 'u_check' })
  const home = homePartOf(def)
  const drawnIn = new Set((Array.isArray(drawings) ? drawings : []).map(({ props: p } = {}) => (p && p.force_overlay === true ? 'price' : p && p.own_pane === true ? 'own' : home)))
  const under = Object.values((meta && meta.outputs) || {}).some((o) => o && o.pane === 'under')
  for (const part of panePartsOf(def)) {
    if (drawnIn.has(part)) continue
    // (2026-12-31) a strip at the foot of the price chart (`pane: 'under'`) is drawn on the price chart: nothing is empty
    if (part === 'price' && home === 'price' && under) continue
    const d = partDefinition(def, part)
    if (!d.plots.some((p) => p && !p.hidden) && !(d.paints || []).length) return part
  }
  return null
}

/** ⭐⭐ (2026-12-31, long_conversation-009) A PROGRAM THAT SHOWS ONLY A TABLE HAS NO PANE OF ITS OWN. "Put the counts in a table
 *  instead" left `pane: 'own'` in a program whose outputs then draw nothing: its table stood on the price chart and an empty
 *  strip stayed under it. Where the run drew tables and nothing else, and no output draws, it is a price-chart indicator. */
export function paneOfWhatItDrew(meta, drawings = []) {
  const made = Array.isArray(drawings) ? drawings : []
  if (!meta || meta.pane === 'price' || !made.length || !made.every((d) => d && d.kind === 'table')) return meta
  const def = definitionFromScript({ source: '' }, meta, { id: 'u_check' })
  if (panePartsOf(def).length > 1 || def.plots.some((p) => p && !p.hidden) || (def.paints || []).length) return meta
  return { ...meta, pane: 'price' }
}

/** The most bars a check runs over: the newest of the chart's. */
export const CHECK_BARS = 5000

/** Run a program on the chart's bars. `{ok: true, meta}` or `{ok: false, error}` (the sandbox's own words).
 *  (2026-12-27) `maxBars` / `panes`: the Code tab's look while the member types (`handEdit.quickCheckJs`) runs fewer bars
 *  and leaves the empty-pane check to Apply, which runs this as every answer does. With neither, nothing changed. */
export async function checkJs(source, chart, { maxBars = CHECK_BARS, panes = true } = {}) {
  try {
    const Q = await loadSandbox()
    const bars = (chart && Array.isArray(chart.bars) ? chart.bars : []).slice(-maxBars)
    // (2026-12-21) on the chart's own symbol, as the chart runs it (`bar.ticker`): the studio's chart or the box's
    const ticker = chart && (typeof chart.symbol === 'string' ? chart.symbol : chart.ctx && chart.ctx.sym)
    const r = runScript(Q, source, { bars, data: {}, ticker })
    const outs = Object.keys(r.meta.outputs || {})
    if (!outs.length) return { ok: false, error: 'the program declares no outputs' }
    // ⭐⭐ (2026-11-30, gap #1) a declaration the chart would refuse (over the fetch budget, a spelling the store cannot
    // hold, a timeframe it does not read) is the program's error here, by name, so the repair round can fix it
    const why = scriptReadRefusal({ compute: { kind: 'script', symbols: r.meta.symbols, timeframes: r.meta.timeframes } })
    if (why) return { ok: false, error: `${why.guard}: ${why.message}` }
    // ⭐ (2026-12-28) a name in `data: [ ]` the vocabulary does not hold: refused here by name, with the nearest names it
    // does hold. The chart drops such a name (`scriptDataReadsOf`), so the program would draw nothing and say nothing.
    const unknown = unknownDataReads(r.meta.data)
    if (unknown.length) return { ok: false, error: `${UNKNOWN_DATA_GUARD}: ${unknownDataSentence(unknown)}` }
    // ⭐⭐ (2026-12-12, plan V1) a program drawing in more than one pane draws something in every pane it names, or the
    // member's chart gets an empty rectangle (`engine/paneParts.js`)
    const empty = panes ? emptyPaneOf(r.meta, r.drawings) : null
    if (empty) return { ok: false, error: `script:pane-empty: the ${empty} pane holds no drawn output; draw something there or give its outputs another pane` }
    // ⭐⭐ (2026-12-29) the saved indicators it declares (`uses: [...]`), copied now, by the server, at their newest
    // version. A name that cannot be used is the program's error here, in the server's own sentence; the copies ride
    // the answer (`meta.usesResolved`) to `definitionFromScript`, the one place a program becomes a document.
    if (Array.isArray(r.meta.uses) && r.meta.uses.length) {
      const got = await resolveUses(r.meta.uses)
      if (!got.ok) return { ok: false, error: `${USES_GUARD}: ${got.error}` }
      return { ok: true, meta: { ...paneOfWhatItDrew(r.meta, r.drawings), usesResolved: got.uses } }
    }
    return { ok: true, meta: paneOfWhatItDrew(r.meta, r.drawings) }
  } catch (e) {
    return { ok: false, error: e instanceof ScriptLaneError ? `${e.code}: ${e.message}` : String((e && e.message) || e) }
  }
}

/**
 * Settle a JavaScript answer: run it, repair it through `resend(refusal)` while it fails (bounded), and return the
 * transcript entry. `{entry, definition}`; `definition` is null when the program never ran.
 */
export async function settleJs(res, resend, { chart, cancelled = () => false, words, prior = null } = {}) {
  let answer = res
  let rounds = 0
  let check = await checkJs(answer.script.source, chart)
  // ⛔ (2026-12-12) A PROVEN TRANSLATION IS NEVER REPAIRED: its program was held to the Pine engine and TradingView output
  // by output (`api/services/pine_translate.py`), and a rewrite would be a program nobody proved. It runs, or it says why.
  const proven = !!(answer.script && answer.script.proven)
  while (!check.ok && !proven && rounds < MAX_JS_ROUNDS && !cancelled()) {
    rounds += 1
    const again = await resend({ lane: 'js', round: rounds, source: answer.script.source, errors: [check.error] })
    if (!again || !again.ok || again.turn !== 'js' || !again.script) break
    answer = again
    check = await checkJs(answer.script.source, chart)
  }
  const script = answer.script
  const said = typeof answer.reply === 'string' ? answer.reply : ''
  if (!check.ok) {
    return { definition: null, entry: { role: 'uct', kind: 'script-js', said,
      lines: [`The chart could not run this indicator: ${check.error}`,
        ...(rounds ? [`The UCT Agent rewrote it ${rounds === 1 ? 'once' : `${rounds} times`}.`] : [])],
      jsScript: { source: script.source, name: script.name || '', runs: false, ...(script.replacesBench ? { replacesBench: true } : {}), ...(script.companion ? { companion: true } : {}) } } }
  }
  const built = definitionFromScript({ source: script.source, data: script.data, name: script.name, reply: said }, check.meta)
  const definition = { ...built, meta: { ...built.meta, ...cornerMetaOf(script.source, { words, prior }) } }
  rememberCorner(script.source, definition.meta)
  return { definition, entry: { role: 'uct', kind: 'script-js', said,
    // (2026-12-25) after an edit there is something on the chart already: "nothing was added yet" is said of a first build only
    lines: [prior ? RUNS_EDITED : RUNS_NEW, ...cornerLine(definition.meta, said)],
    jsScript: { source: script.source, name: script.name || '', runs: true, definition, ...(script.replacesBench ? { replacesBench: true } : {}), ...(script.companion ? { companion: true } : {}) } } }
}
