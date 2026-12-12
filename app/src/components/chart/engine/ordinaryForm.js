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
// any other draws what the run can settle from its own bars, or else the script's ordinary form, asked for here and drawn
// under the same id, plots and settings. The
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
import { heldPictureAnswer } from './hostLaneAsync.js'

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
}

const _drawn = new WeakMap()              // the saved document -> ordinary definition -> the one the chart draws
const pictureOf = (def) => JSON.stringify([
  (def.plots || []).filter((p) => isObj(p) && p.hidden !== true).map((p) => [p.key, p.style || 'line', p.label || null]),
  (def.paints || []).map((p) => [p.kind, p.line ?? null]),
  def.placement || null,
])
/** The ordinary definition in a door answer (the document itself, or the one a costly script was moved from). */
function ordinaryOf(built) {
  if (!built || built.ok !== true) return null
  const own = built.definition
  if (own && own.compute && own.compute.kind === 'ast') return own
  const from = built.costRoute && built.costRoute.ordinary
  return from && from.compute && from.compute.kind === 'ast' ? from : null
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
const valueOf = (text) => (text === 'true' ? true : text === 'false' ? false
  : /^["']/.test(text) ? text.slice(1, -1) : Number(text.replace(/\s+/g, '')))

/** The script with one input's default replaced, or null when this cannot say where it is written. */
export function withInputDefault(source, key, was, now) {
  const next = literalOf(now)
  if (next === null || !/^[A-Za-z_]\w*$/.test(key)) return null
  const at = [...source.matchAll(new RegExp(`^[ \\t]*(?:[A-Za-z_]\\w*[ \\t]+)*${key}[ \\t]*=[ \\t]*input(?:\\.\\w+)?[ \\t]*\\([ \\t]*(?:defval[ \\t]*=[ \\t]*)?`, 'gm'))]
  if (at.length !== 1) return null
  const from = at[0].index + at[0][0].length
  const lit = LITERAL.exec(source.slice(from))
  if (!lit || !/^\s*[,)]/.test(source.slice(from + lit[0].length)) || valueOf(lit[0]) !== was) return null
  return source.slice(0, from) + next + source.slice(from + lit[0].length)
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
  _refused = new WeakMap()
  _raced = new WeakSet()
  _queue = Promise.resolve()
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
  const out = same ? { ...form, id: def.id, version: def.version, compute: { ...form.compute, rev: def.compute.rev },
    meta: { ...form.meta, ...(def.meta && def.meta.name ? { name: def.meta.name } : {}) } } : null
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

// ⭐⭐ (2026-12-12) THE RUN IS ASKED FIRST, WHERE IT CAN ANSWER. Off the listing a run draws the bars its start cannot change
// (`runtimeColumns.js`, START-TAINT), in milliseconds where the ordinary form takes seconds. The ordinary form is drawn for a
// script the run refuses here (its values carry on from the listing), and at once for one with drawings, which such a run
// withholds and the ordinary form draws.
const drawsObjects = (def) => def.compute.objects === true || !!def.compute.runtimeObjects
  || !!(def.objects && Array.isArray(def.objects.ops) && def.objects.ops.length)
/** Did the run draw nothing here, whatever its reason (its values carry on from the listing, a request it is not handed, a limit)?
 *  ⛔ Not a run that WAITS for another series' newest bar, nor one the member has still to finish setting up. */
function refusedHere(registry, def, cols) {
  if (typeof registry.runtimeRunWaitingOf === 'function' && registry.runtimeRunWaitingOf(def, cols)) return false
  const errors = typeof registry.columnErrors === 'function' && cols ? Object.values(registry.columnErrors(cols) || {}) : []
  return errors.length > 0 && errors.every((e) => e && !WAITS.has(e.guard))
}

const WAITS = new Set(['runtime:awaiting-pick', 'runtime:switched-off', 'runtime:killed', 'runtime:load-failed', 'runtime:unregistered'])

// the saved document -> timeframe -> the bars its run was refused on: what a script carries on from the listing it carries on every
// symbol, so the next symbol asks its ordinary form at once. Asked again where a chart holds half as many bars again
let _refused = new WeakMap()
/** ⭐ A first run not back by now is raced by the ordinary form, and the first of the two to land is drawn: a run may take longer
 *  than the form to say that it draws nothing here. */
const RACE_AFTER_MS = 400
// ⭐ (2026-12-12) THE RACE IS RUN ON A SCRIPT'S FIRST LOAD ONLY, never on a timeframe switch: building the ordinary form on the main
// thread while the run is still working made a switch 1 to 1.4 s slower (SuperTrend strategy on 5 minutes, a 1-hour build), and a
// switch must never be slower. After the first load each chart awaits its run, as before the race, and a timeframe where the
// run was refused keeps its ordinary form (`_refused`)
let _raced = new WeakSet()

const _views = new WeakMap()              // registry -> `symbol|timeframe` -> the one that chart reads
/**
 * The registry one chart reads: the page's own where the run starts at the listing (or nothing is registered), else the same
 * one with each listing-run document answered by the form this chart draws. `definitionFor(instance)` answers for that
 * instance's settings.
 */
export function registryForChart(registry, ctx) {
  if (!registry || typeof registry.getDefinition !== 'function' || !_builder || !chartWantsOrdinaryForm(ctx)) return registry
  let byChart = _views.get(registry)
  if (!byChart) { byChart = new Map(); _views.set(registry, byChart) }
  const key = `${ctx.sym || ''}|${ctx.tf}`
  let view = byChart.get(key)
  if (!view) {
    if (byChart.size >= KEEP) byChart.delete(byChart.keys().next().value)
    view = viewOf(registry, String(ctx.tf))
    byChart.set(key, view)
  }
  view.bars = Array.isArray(ctx.bars) ? ctx.bars.length : 0
  return view
}
function viewOf(registry, tf) {
  const real = (id) => registry.getDefinition(id)
  const refusedAt = (def) => (_refused.get(def) || {})[tf]
  const refuse = (def, bars) => { _refused.set(def, { ...(_refused.get(def) || {}), [tf]: Array.isArray(bars) ? bars.length : 0 }) }
  const runs = (def) => isRunFromListing(def) && !drawsObjects(def) && !(view.bars < refusedAt(def) * 1.5)
  // the saved document -> when its first run here was asked (nothing is drawn yet)
  const firstAsked = new WeakMap()
  const raced = (def, bars, inputs, c) => {
    if (!firstAsked.has(def)) {
      if (_raced.has(def)) return
      _raced.add(def)
      firstAsked.set(def, Date.now())
      setTimeout(() => { if (!lastDrawn.has(def) && runs(def)) _landed() }, RACE_AFTER_MS)
      return
    }
    if (Date.now() - firstAsked.get(def) < RACE_AFTER_MS) return
    const form = ordinaryFormOf(def, inputs)
    const drawn = form && form !== ORDINARY_PENDING ? installed(registry, form) : null
    const cols = drawn ? registry.computeFor(drawn, bars, inputs, c) : null
    if (!cols || !Object.keys(cols).length) return
    refuse(def, bars)
    Promise.resolve().then(() => _landed())
  }
  // the saved document -> its settings -> the picture its run last drew here. ⭐ A live tick runs the script again, in its worker:
  // until it lands the chart keeps what it draws, and its series are left alone. ⚰️ The run's own "not yet" is an empty answer,
  // and an opening range (a line in hundreds of pieces) was taken down and built again on every tick
  const lastDrawn = new WeakMap()
  const keepDrawn = (def, inputs, bars, cols) => {
    const errors = typeof registry.columnErrors === 'function' && cols ? registry.columnErrors(cols) : null
    if (!cols || (errors && Object.keys(errors).length)) return cols
    const key = JSON.stringify(inputs || {})
    const was = lastDrawn.get(def)
    if (Object.keys(cols).length) { lastDrawn.set(def, { key, bars, cols }); return cols }
    return was && was.key === key ? heldPictureAnswer(was.cols, was.bars, bars) : cols
  }
  const formFor = (id, inputs) => {
    const def = real(id)
    if (!isRunFromListing(def) || runs(def)) return def
    const form = ordinaryFormOf(def, inputs)
    return (form && form !== ORDINARY_PENDING && installed(registry, form)) || def
  }
  const view = {
    ...registry,
    bars: 0,
    getDefinition: (id) => formFor(id, null),
    definitionFor: (inst) => formFor(inst.defId, inst.inputs),
    computeFor: (def, bars, inputs, c) => {
      if (!isRunFromListing(def)) return registry.computeFor(def, bars, inputs, c)
      if (runs(def)) {
        const cols = registry.computeFor(def, bars, inputs, c)
        if (!refusedHere(registry, def, cols)) {
          const shown = keepDrawn(def, inputs, bars, cols)
          const waits = typeof registry.runtimeRunWaitingOf === 'function' && registry.runtimeRunWaitingOf(def, cols)
          if (cols && !waits && !Object.keys(shown).length && !lastDrawn.has(def)) raced(def, bars, inputs, c)
          return shown
        }
        refuse(def, bars)
        const form = ordinaryFormOf(def, inputs)
        // (the refusal is the member's answer only where the script has no other form)
        if (form === null || (form !== ORDINARY_PENDING && !installed(registry, form))) return cols
        if (form !== ORDINARY_PENDING) Promise.resolve().then(() => _landed())
        return {}
      }
      return ordinaryFormOf(def, inputs) === ORDINARY_PENDING ? {} : registry.computeFor(def, bars, inputs, c)
    },
  }
  return view
}
/** The definition an instance is drawn from on this chart. */
export const definitionOfInstance = (registry, inst) => (typeof registry.definitionFor === 'function'
  ? registry.definitionFor(inst) : registry.getDefinition(inst.defId))
