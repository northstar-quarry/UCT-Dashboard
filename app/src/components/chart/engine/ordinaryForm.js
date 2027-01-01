// app/src/components/chart/engine/ordinaryForm.js
//
// ─── ⭐⭐ ONE SAVED SCRIPT, THE LANE ITS CHART CAN DRAW (2026-12-12) ───────────────────────────────────────────────
//
// A costly script is saved as a RUNTIME document (`memberPaneDefinition.js::routeByCost`): it runs bar by bar from the
// symbol's first bar, in milliseconds, on a daily chart that holds it. No intraday chart holds the listing, so there it
// was refused (`runtime:history-start`) and the pane was empty, though the same script has an ORDINARY form (its
// formulas, `compute.kind: 'ast'`) that draws from the bars the chart has. ⚰️ 11 of 41 saved intraday builds: opening
// ranges, first-hour ranges, session VWAP bands.
//
// So the lane is chosen PER CHART, at run time: a chart that starts at the listing runs the saved document, untouched;
// any other asks here for its ordinary form, and the chart draws that one under the same id, plots and settings. The
// stored document is never changed, so a copy saved before this draws too, and a timeframe switch picks again.
//
// ⭐ THE FORM IS THE MEMBER DOOR'S OWN ANSWER for the document's script (`memberDoorAsync.js`: its worker, once per
// script per tab), handed in by a registered builder: this module reaches no translator.
// ⛔ ONLY WHEN IT IS THE SAME PICTURE: every visible plot under the same key and style, the same paints. Anything else
// has no ordinary form here, and the document answers as it did.
// ⛔ A SETTING THE FORMULAS FOLDED IS NEVER DROPPED. The run reads `minutes = input.int(15)` live; the formulas hold 15.
// A copy whose member set 30 gets the form of the script with 30 written there, or none.
import { heldWithholdsOf } from './heldWithholds.js'
import { runtimeKillOf } from './runtimeKill.js'
import { fullBarsFor } from '../../../utils/barsBackfill.js'
import { astPlotKey, withColumnErrors } from './astColumns.js'
import { SCRIPT_SETTING_GUARD, instanceForForm, movedParams, movedScriptSettings, scriptSettingEntries } from './scriptSettings.js'
import { runtimeSourceHash } from './runtimeKill.js'

/** A form being built, as the chart reads it: the pane says it is computing. */
export const ORDINARY_PENDING = Object.freeze({ ordinaryPending: true })

const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x)
const isRunFromListing = (def) => !!(isObj(def) && isObj(def.compute) && def.compute.kind === 'runtime'
  && typeof def.compute.source === 'string' && def.meta && def.meta.runtimeHistory === 'listing')

/** Does this chart draw a listing-run document's ordinary form instead of the run? A DAILY chart asks only once its whole
 *  history is in: until then the listing may still be on its way, and the run draws it. */
export function chartWantsOrdinaryForm(ctx) {
  if (!ctx || ctx.historyFromListing === true) return false
  const tf = ctx.tf === undefined || ctx.tf === null ? '' : String(ctx.tf)
  if (!tf) return false
  return tf !== 'D' || (Array.isArray(ctx.bars) && ctx.bars.length >= fullBarsFor('D'))
    // ⭐⭐ (2026-12-21) …or the listing is known to be out of this chart's reach (`listingSeed.js::listingOutOfReachOf`):
    // ⚰️ a daily chart whose whole history is shorter than that (most are) and starts after the listing never asked
    || ctx.listingOutOfReach === true
}

const _drawn = new WeakMap()              // the saved document -> ordinary definition -> the one the chart draws
// (a lone plot with no title of its own is labelled by the indicator's name, which a member may have changed)
const byName = (def, p) => !!(p.label && def.meta && (p.label === def.meta.name || p.label === def.meta.shortName))
const labelIn = (def, p) => (byName(def, p) ? { name: true } : p.label || null)
const pictureOf = (def) => JSON.stringify([
  (def.plots || []).filter((p) => isObj(p) && p.hidden !== true).map((p) => [p.key, p.style || 'line', labelIn(def, p)]),
  (def.paints || []).map((p) => [p.kind, p.line ?? null]),
  def.placement || null,
])
// ⭐⭐ (2026-12-21) a DRAWING form (`memberPaneDefinition.js::withDrawingForm`): the script's drawings as the host lane
// draws them, without the plots that read a drawing back, each named in its notes. It is NOT the same picture as the run
// (those plots are missing, and said), so it is known by what the door handed it as, never by comparing pictures.
const _drawingForms = new WeakSet()
/** The ordinary definition in a door answer (the document itself, the one a costly script was moved from, or the
 *  drawing form of a script whose plots read its drawings back). */
function ordinaryOf(built) {
  if (!built || built.ok !== true) return null
  const own = built.definition
  if (own && own.compute && own.compute.kind === 'ast') return own
  const from = built.costRoute && built.costRoute.ordinary
  if (from && from.compute && from.compute.kind === 'ast') return from
  const drawn = built.drawingForm && built.drawingForm.ordinary
  if (!drawn || !drawn.compute || drawn.compute.kind !== 'ast') return null
  _drawingForms.add(drawn)
  return drawn
}

/** ⭐ What a chart draws for a door answer just built: its document, or, where the chart cannot start at the listing and the
 *  document is a run from it, its ordinary form. (The server's self-check, which has both in hand.) */
export function definitionOnChart(built, reachesListing) {
  const def = built && built.ok === true ? built.definition : null
  if (reachesListing || !isRunFromListing(def) || heldWithholdsOf(def.compute.source, 'runtime').length) return def
  const form = ordinaryOf(built)
  return (form && drawnAs(def, form)) || def
}

const STYLE_KEY = /^(color|lineWidth|out\d+(Color|Width))$/
const LITERAL = /^(?:[-+]?\s*\d+(?:\.\d*)?(?:[eE][-+]?\d+)?|[-+]?\s*\.\d+|true|false|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')/
const literalOf = (v) => (typeof v === 'number' && Number.isFinite(v) ? String(v) : typeof v === 'boolean' ? String(v)
  : typeof v === 'string' && !/["\\\n]/.test(v) ? `"${v}"` : null)
/** A price named as a setting's default (`input(close)`, `input.source(hl2)`): written bare, as it stands. */
const PRICE = /^(?:open|high|low|close|volume|hl2|hlc3|ohlc4|hlcc4)\b/
const valueOf = (text) => (text === 'true' ? true : text === 'false' ? false
  : /^["']/.test(text) ? text.slice(1, -1) : Number(text.replace(/\s+/g, '')))

/** Where the default of the call whose arguments start at `from` stands: its `defval = …` wherever it is written, else its first
 *  argument when that one has no name. -1 when neither, or the call does not end. */
function defaultAt(source, from) {
  let depth = 0
  let first = -1
  for (let i = from; i < source.length; i += 1) {
    const ch = source[i]
    if (depth === 0 && (i === from || source[i - 1] === ',')) {
      const named = /^\s*([A-Za-z_]\w*)\s*=(?!=)\s*/.exec(source.slice(i, i + 200))
      if (named && named[1] === 'defval') return i + named[0].length
      if (!named && i === from) first = i + /^\s*/.exec(source.slice(i))[0].length
    }
    if (ch === '"' || ch === "'") {
      const text = /^(?:"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')/.exec(source.slice(i))
      if (!text) return -1
      i += text[0].length - 1
    } else if (ch === '(' || ch === '[') depth += 1
    else if (ch === ')' || ch === ']') { if (depth === 0) return first; depth -= 1 }
    else if (ch === '/' && source[i + 1] === '/') { const end = source.indexOf('\n', i); if (end < 0) return -1; i = end }
  }
  return -1
}

/** The script with one input's default replaced, or null when this cannot say where it is written. */
export function withInputDefault(source, key, was, now) {
  const next = literalOf(now)
  if (next === null || !/^[A-Za-z_]\w*$/.test(key)) return null
  // (a declaration starts its line, or follows another on it: `fast = input(12), slow = input(26)`)
  const at = [...source.matchAll(new RegExp(`(?:^|\\)[ \\t]*,)[ \\t]*(?:[A-Za-z_]\\w*[ \\t]+)*${key}[ \\t]*=[ \\t]*input(?:\\.\\w+)?[ \\t]*\\(`, 'gm'))]
  if (at.length !== 1) return null
  const from = defaultAt(source, at[0].index + at[0][0].length)
  if (from < 0) return null
  const price = PRICE.exec(source.slice(from, from + 12))
  if (price && price[0] === was && typeof now === 'string' && PRICE.test(now) && /^\s*[,)]/.test(source.slice(from + was.length))) {
    return source.slice(0, from) + now + source.slice(from + was.length)
  }
  const lit = LITERAL.exec(source.slice(from))
  if (!lit || !/^\s*[,)]/.test(source.slice(from + lit[0].length))) return null
  const held = valueOf(lit[0])
  // (a switch the formulas keep as a number: 1 or 0, where the script says true or false)
  const flag = typeof held === 'boolean' && typeof was === 'number'
  if (flag ? Number(held) !== was || (now !== 0 && now !== 1) : held !== was) return null
  return source.slice(0, from) + (flag ? String(now === 1) : next) + source.slice(from + lit[0].length)
}

/** The settings of this instance the ordinary form does not declare, as `{key: value}`; null when one cannot be told. */
function foldedSettings(def, form, inputs) {
  const live = new Set((form.inputs || []).map((i) => i && i.key))
  const out = {}
  for (const i of def.inputs || []) {
    if (!i || live.has(i.key) || !inputs || !Object.prototype.hasOwnProperty.call(inputs, i.key)) continue
    const v = inputs[i.key]
    if (v === undefined || v === null || v === i.default) continue
    if (STYLE_KEY.test(i.key)) continue                  // a hidden row's line style: nothing is drawn by it
    out[i.key] = { was: i.default, now: v }
  }
  return out
}

let _builder = null
let _landed = () => {}
const _built = new Map()                  // script -> ordinary definition | null
const _asked = new Set()
let _queue = Promise.resolve()
/** The script forms one tab keeps. */
const KEEP = 64

/** `build(source) => Promise<door answer>`; `landed()` is called when a form is ready or known to be none. */
export function registerOrdinaryFormBuilder(build, landed) {
  _builder = typeof build === 'function' ? build : null
  _landed = typeof landed === 'function' ? landed : () => {}
  _built.clear()
  _asked.clear()
  _queue = Promise.resolve()
}

// ─── THE SCRIPTS THIS TAB HOLDS, BY HASH ─────────────────────────────────────────────────────────────────────────────
// A formula document does not hold its script; its store row does, beside it, and a document just built came from one this
// tab has in hand. `meta.scriptSettings.script` is that script's hash, so neither is ever taken for another's.
let _readScript = null
const _scripts = new Map()                // hash -> script | null (it could not be read)
const _reading = new Set()
/** `read(defId) => Promise<script | null>`: the stored script of a saved document. */
export function registerScriptReader(read) { _readScript = typeof read === 'function' ? read : null; _scripts.clear(); _reading.clear() }
/** Keep a script this tab has just built a document from. */
export function rememberScript(source) {
  if (typeof source !== 'string' || !source) return
  const hash = runtimeSourceHash(source)
  _scripts.delete(hash)
  _scripts.set(hash, source)
  if (_scripts.size > KEEP) _scripts.delete(_scripts.keys().next().value)
}
const READ_AGAIN_MS = 20_000
function scriptOf(def) {
  const hash = def.meta.scriptSettings.script
  if (_scripts.has(hash)) return _scripts.get(hash)
  if (!_readScript) return null
  if (!_reading.has(hash)) {
    _reading.add(hash)
    const land = (source) => {
      _reading.delete(hash)
      _scripts.set(hash, typeof source === 'string' && runtimeSourceHash(source) === hash ? source : null)
      _landed()
    }
    // (a read that failed on the way is asked again after a while; an answer, whatever it was, is the answer)
    const failed = () => { land(null); setTimeout(() => { if (_scripts.get(hash) === null) { _scripts.delete(hash); _landed() } }, READ_AGAIN_MS) }
    Promise.resolve().then(() => _readScript(def.id)).then(land, failed)
  }
  return ORDINARY_PENDING
}

/** ⭐ One build at a time: the door's service stops a running build for a newer script's. */
function formOfSource(source) {
  if (_built.has(source)) return _built.get(source)
  if (!_builder) return null
  if (!_asked.has(source)) {
    _asked.add(source)
    const build = _builder
    const land = (form) => {
      if (build !== _builder) return
      _asked.delete(source)
      _built.set(source, form)
      if (_built.size > KEEP) _built.delete(_built.keys().next().value)
      _landed()
    }
    _queue = _queue.then(() => build(source)).then((built) => land(ordinaryOf(built)), () => land(null))
  }
  return ORDINARY_PENDING
}

function drawnAs(def, form) {
  let by = _drawn.get(def)
  if (!by) { by = new WeakMap(); _drawn.set(def, by) }
  if (by.has(form)) return by.get(form)
  const same = pictureOf(def) === pictureOf(form)
  // (a drawing form is known by the door's word, never by its picture: its withheld plots are named in its notes)
  const drawn = same || _drawingForms.has(form)
  const labels = new Map((def.plots || []).filter((p) => isObj(p) && p.label).map((p) => [p.key, p.label]))
  const plots = !same ? (form.plots || [])
    : (form.plots || []).map((p) => (isObj(p) && byName(form, p) && labels.has(p.key) ? { ...p, label: labels.get(p.key) } : p))
  const out = drawn ? { ...form, plots, id: def.id, version: def.version, compute: { ...form.compute, rev: def.compute.rev },
    meta: { ...form.meta, ...(def.meta && def.meta.name ? { name: def.meta.name } : {}),
      ...(def.meta && def.meta.shortName ? { shortName: def.meta.shortName } : {}) } } : null
  by.set(form, out)
  return out
}

/**
 * What a chart that does not start at the listing draws for this document with these settings: an `ast` definition of the
 * same id, `ORDINARY_PENDING` while it is being built, or null (not such a document, or it has none).
 */
export function ordinaryFormOf(def, inputs) {
  if (!isRunFromListing(def)) return null
  const source = def.compute.source
  // an element withheld for differing from TradingView was graded on the run; the formulas could draw it
  if (heldWithholdsOf(source, 'runtime').length || runtimeKillOf({ defId: def.id, source })) return null
  const form = formOfSource(source)
  if (form === null || form === ORDINARY_PENDING) return form
  const base = drawnAs(def, form)
  if (!base) return null
  const folded = Object.entries(foldedSettings(def, form, inputs))
  if (!folded.length) return base
  let text = source
  for (const [key, { was, now }] of folded) { text = withInputDefault(text, key, was, now); if (text === null) return null }
  const other = formOfSource(text)
  return other === null || other === ORDINARY_PENDING ? other : drawnAs(def, other)
}

const _installed = new WeakMap()
/** ⭐ The form as this page would INSTALL it (its inputs, colours and gates): a document drawn straight from the door has its
 *  colours unresolved. Null when the install door refuses it, and then it is not drawn. */
function installed(registry, form) {
  if (typeof registry.validateUserDefinitions !== 'function') return form
  if (!_installed.has(form)) _installed.set(form, registry.validateUserDefinitions([form]).defs[0] || null)
  return _installed.get(form)
}

/** The ordinary form, installed, where it is built and exists; else the document itself. */
const formOr = (registry, form, def) => (form && form !== ORDINARY_PENDING && installed(registry, form)) || def

// ─── HISTORY PARITY: THE RUN FIRST, WHERE THE CHART HOLDS TRADINGVIEW'S FIRST BAR (`tvRunWindow.js`) ─────────────────
// There the saved document runs from TradingView's own first bar, so the run is the picture and the ordinary form is not
// asked. ⛔ A CHANGE NEVER TAKES AWAY WHAT A MEMBER SEES: a document whose run stops there all the same (a size limit, a
// request it cannot be handed) is answered by its ordinary form, as before; asked once per document, settings and start.
const _stopped = new WeakMap()             // the saved document -> the runs of it that stopped
const _tvViews = new WeakMap()             // registry -> start -> its view
const TV_VIEWS = 32
function tvView(registry, start) {
  let byStart = _tvViews.get(registry)
  if (!byStart) { byStart = new Map(); _tvViews.set(registry, byStart) }
  if (byStart.has(start)) return byStart.get(start)
  const runKey = (inputs) => `${start}|${JSON.stringify(inputs || {})}`
  const stopped = (def, inputs) => !!(_stopped.get(def) && _stopped.get(def).has(runKey(inputs)))
  const formFor = (id, inputs) => {
    const def = registry.getDefinition(id)
    if (!isRunFromListing(def) || !stopped(def, inputs)) return def
    const form = ordinaryFormOf(def, inputs)
    return formOr(registry, form, def)
  }
  const view = {
    ...registry,
    getDefinition: (id) => formFor(id, null),
    definitionFor: (inst) => formFor(inst.defId, inst.inputs),
    computeFor: (def, bars, inputs, c) => {
      if (!isRunFromListing(def)) return registry.computeFor(def, bars, inputs, c)
      if (stopped(def, inputs) && ordinaryFormOf(def, inputs) === ORDINARY_PENDING) return {}
      const cols = registry.computeFor(def, bars, inputs, c)
      const stop = typeof registry.runtimeRunStopOf === 'function' ? registry.runtimeRunStopOf(def, cols) : null
      if (stop && stop.waiting !== true && !stopped(def, inputs)) {
        if (!_stopped.has(def)) _stopped.set(def, new Set())
        _stopped.get(def).add(runKey(inputs))
        if (ordinaryFormOf(def, inputs) !== null) _landed()
      }
      return cols
    },
  }
  byStart.set(start, view)
  if (byStart.size > TV_VIEWS) byStart.delete(byStart.keys().next().value)
  return view
}

const _forms = new WeakMap()
/**
 * The registry one chart reads: the page's own where the run can draw (or nothing is registered), else the same one with
 * each listing-run document answered by its ordinary form. `definitionFor(instance)` answers for that instance's settings.
 */
export function registryForChart(registry, ctx) {
  if (!registry || typeof registry.getDefinition !== 'function' || !_builder || !chartWantsOrdinaryForm(ctx)) return registry
  if (ctx.tvRunStart && ctx.tvRunStart.proven === true) return tvView(registry, `${ctx.sym}|${ctx.tf}|${ctx.tvRunStart.t}`)
  let view = _forms.get(registry)
  if (!view) {
    const real = (id) => registry.getDefinition(id)
    const formFor = (id, inputs) => {
      const def = real(id)
      const form = ordinaryFormOf(def, inputs)
      return formOr(registry, form, def)
    }
    view = {
      ...registry,
      getDefinition: (id) => formFor(id, null),
      definitionFor: (inst) => formFor(inst.defId, inst.inputs),
      // (the run would be refused by name on this chart: said only once it is known there is no other form)
      computeFor: (def, bars, inputs, c) => (ordinaryFormOf(def, inputs) === ORDINARY_PENDING ? {} : registry.computeFor(def, bars, inputs, c)),
    }
    _forms.set(registry, view)
  }
  return view
}

// ─── ⭐⭐ (2027-01-01) AN INSTANCE THAT MOVED A SETTING ONLY ITS SCRIPT HOLDS (`scriptSettings.js`) ───────────────────
//
// It is drawn from its script read again with the value written in, under an id of its own for this chart's pass
// (`u_x~<n>`): every door of the pass asks the registry by the instance's id, so all of them (values, colours, drawings,
// bands, the next rows' columns) read the same document. While the script is being read the last drawing stands; a value
// that cannot be applied is refused by name on every line, and never drawn at the author's.
const MARK = '~'
/** The id a member knows an instance's document by. */
export const memberDefIdOf = (id) => (typeof id === 'string' && id.includes(MARK) ? id.slice(0, id.indexOf(MARK)) : id)
const cannotApply = (names) => `${names.join(', ')} cannot be changed here: this copy's script could not be read again with that value. `
  + 'Put it back to go on drawing, or change it in the script.'

/** `{form}` (an installed document), `{pending: true}`, or `{refused: sentence}`. */
function settingsFormOf(registry, def, moved, inputs) {
  const said = () => ({ refused: cannotApply(Object.keys(moved).map((k) => (scriptSettingEntries(def).find((s) => s.key === k) || {}).label || k)) })
  const source = scriptOf(def)
  if (source === ORDINARY_PENDING) return { pending: true }
  if (source === null) return said()
  let text = source
  for (const [key, { was, now }] of Object.entries({ ...movedParams(def, inputs), ...moved })) {
    text = withInputDefault(text, key, was, now)
    if (text === null) return said()
  }
  const form = formOfSource(text)
  if (form === ORDINARY_PENDING) return { pending: true }
  const own = form && installed(registry, form)
  return own ? { form: own } : said()
}

/** A re-read form under this document's name, with the looks the saved copy gives the lines both of them have. */
function dressed(def, form, id) {
  const labels = new Map((def.plots || []).filter((p) => isObj(p)).map((p) => [p.key, p.label || null]))
  const mine = new Map((def.inputs || []).filter((i) => i && STYLE_KEY.test(i.key)).map((i) => [i.key, i.default]))
  const plotOf = (key) => { const m = /^(out\d+)/.exec(key); return m ? m[1] : (form.plots && form.plots[0] && form.plots[0].key) }
  const same = (key) => { const k = plotOf(key); const p = (form.plots || []).find((x) => isObj(x) && x.key === k); return !!p && labels.has(k) && labels.get(k) === (p.label || null) }
  return { ...form, id, version: def.version,
    inputs: (form.inputs || []).map((i) => (i && mine.has(i.key) && same(i.key) ? { ...i, default: mine.get(i.key) } : i)),
    compute: { ...form.compute, ...(def.compute.rev !== undefined ? { rev: def.compute.rev } : {}) },
    meta: { ...form.meta, ...(def.meta && def.meta.name ? { name: def.meta.name } : {}), ...(def.meta && def.meta.shortName ? { shortName: def.meta.shortName } : {}) } }
}

const _aliases = new WeakMap()            // the saved document -> state key -> its document for a pass
const _aliasIds = new Map()               // alias id -> {doc, state}
const _lastForm = new Map()               // instance id -> the alias it was last drawn by
let _nextAlias = 1
function aliasOf(def, key, make) {
  let by = _aliases.get(def)
  if (!by) { by = new Map(); _aliases.set(def, by) }
  if (!by.has(key)) {
    const id = `${def.id}${MARK}${_nextAlias++}`
    const held = make(id)
    by.set(key, id)
    _aliasIds.set(id, held)
    if (_aliasIds.size > 4 * KEEP) _aliasIds.delete(_aliasIds.keys().next().value)
  }
  const id = by.get(key)
  if (!_aliasIds.has(id)) { by.delete(key); return aliasOf(def, key, make) }
  return id
}

const _settingViews = new WeakMap()
function settingsView(registry) {
  let view = _settingViews.get(registry)
  if (!view) {
    const aliased = (id) => (typeof id === 'string' && id.includes(MARK) ? _aliasIds.get(id) || null : null)
    view = {
      ...registry,
      getDefinition: (id) => { const a = aliased(id); return a ? a.doc : registry.getDefinition(id) },
      definitionFor: (inst) => { const a = aliased(inst.defId); return a ? a.doc : definitionOfInstance(registry, inst) },
      computeFor: (def, bars, inputs, c) => {
        const a = aliased(def && def.id)
        if (a && a.pending) return {}
        if (a && a.refused) return withColumnErrors({}, Object.fromEntries(astPlotKey(def).map((k) => [k, { guard: SCRIPT_SETTING_GUARD, message: a.refused }])))
        return registry.computeFor(def, bars, inputs, c)
      },
    }
    _settingViews.set(registry, view)
  }
  return view
}

/** The pass's own ask, with each instance that moved such a setting drawn by its re-read form. ⛔ The ask itself, the same
 *  object, when none did. */
export function withSettingsForms(asked) {
  const { registry, instances } = asked || {}
  if (!registry || typeof registry.getDefinition !== 'function' || !_builder || !Array.isArray(instances)) return asked
  let any = false
  const next = instances.map((inst) => {
    if (!inst || typeof inst.defId !== 'string') return inst
    const def = registry.getDefinition(inst.defId)
    const moved = def ? movedScriptSettings(def, inst.inputs) : null
    if (!moved) return inst
    any = true
    const key = JSON.stringify([movedParams(def, inst.inputs), moved])
    const got = settingsFormOf(registry, def, moved, inst.inputs)
    let id
    if (got.form) {
      id = aliasOf(def, `f${key}`, (as) => ({ doc: dressed(def, got.form, as) }))
      _lastForm.set(inst.instanceId, { def, id })
      if (_lastForm.size > 4 * KEEP) _lastForm.delete(_lastForm.keys().next().value)
    } else if (got.pending) {
      const last = _lastForm.get(inst.instanceId)
      id = last && last.def === def && _aliasIds.has(last.id) ? last.id
        : aliasOf(def, 'pending', (as) => ({ doc: { ...def, id: as }, pending: true }))
    } else id = aliasOf(def, `r${key}`, (as) => ({ doc: { ...def, id: as }, refused: got.refused }))
    const own = instanceForForm(def, inst)
    return { ...own, defId: id }
  })
  return any ? { ...asked, instances: next, registry: settingsView(registry) } : asked
}

/** The definition an instance is drawn from on this chart. */
export const definitionOfInstance = (registry, inst) => (typeof registry.definitionFor === 'function'
  ? registry.definitionFor(inst) : registry.getDefinition(inst.defId))
