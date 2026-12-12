// app/src/components/chart/engine/doorVerify/doorVerifyEntry.js
//
// ⭐⭐ THE DOOR'S SELF-CHECK, FORMULA AND PINE LANES (2026-12-07). The ENTRY of `scripts/build-door-verify.mjs`, which
// bundles it into `dist-server/door-verify.mjs`: a short-lived `node` the Create Indicator door runs
// (`api/services/door_verify_engine.py`) to compute a build on the chart's own bars BEFORE the member sees it, through
// the code the member's browser runs to draw it. Nothing here is a second engine:
//
//   formula   the door's envelope (a patch) -> `authoring/authoringState.js::applyTurn` on a new authoring state,
//             the call the builder makes when the answer lands -> the working definition. ⭐⭐ (2026-12-08) an EDIT
//             carries the browser's own working definition (`working`, at the view's `revision`): the patch is
//             applied to THAT, as the browser applies it, never to an empty copy
//   pine      the script -> `memberPane/memberPaneDefinition.js::memberPaneDefinition`, the chart door the member
//             door's worker runs (bundled with the worker's own pure resolutions, `memberDoorWorkerPure.mjs`) ->
//             a HOST document; a script that door hands to the runtime lane is SKIPPED (the pine-runtime service is
//             never called from here, so its stage and allowlist gates stay where they are)
//   values    `headlessCompute.js::computeHeadless`, the chart's own host-lane values with no chart
//
// ⛔ NO NETWORK: `fetch` is a refusal in this process. ⛔ A build that cannot be computed here (a refusal, another
// symbol's bars, a runtime-lane script) is `{skip: <code>}`: the door then says nothing about it.
//
// Protocol (`main`): ONE JSON object on stdin, ONE on stdout:
//   in   {lane: 'formula'|'pine', envelope?, working?, revision?, source?, bars: [{t,o,h,l,c,v}], sym, tf, cut, rerunMs}
//   out  {ok: true, meta, columns, prefix|null, ms, shortResets: `resetWindows.resetWindowOf`'s rows}  |  {ok: false, skip: <code>, why?}
import { applyTurn, newAuthoringState, openAuthoringState } from '../../builder/authoring/authoringState.js'
import { memberPaneDefinition } from '../../builder/memberPane/memberPaneDefinition.js'
import { computeHeadless } from '../headlessCompute.js'
import { computeLaneOf, COMPUTE_LANE } from '../computeLane.js'
import { columnColorsForPlot, pointColour } from '../pool.js'
import { semanticsOf, SEMANTICS_UNKNOWN_PROPAGATES } from '../definitionSemantics.js'

export const DOOR_VERIFY_ID = 'u_door-verify'

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const LINE_STYLES = new Set(['line', 'stepline', 'area', 'baseline'])

/** The working definition the builder would hold after applying `envelope` to an empty working copy (a new build)
 *  or to `working` (an edit: the browser's own working definition, at `revision`), or a skip. */
export function formulaDefinition(envelope, { sym, tf } = {}, { working = null, revision = null } = {}) {
  if (!isObj(envelope)) return { skip: 'no-envelope' }
  let start = newAuthoringState()
  if (working !== null && working !== undefined) {
    if (!isObj(working) || !Array.isArray(working.plots)) return { skip: 'bad-working' }
    // the patch was written against the view of this definition at `revision`: the same revision here, so the
    // builder's own stale-patch rule reads it as the browser does
    const at = Number.isInteger(revision) ? revision : (Number.isInteger(envelope.baseRevision) ? envelope.baseRevision : 0)
    start = { ...openAuthoringState(working), revision: at }
  }
  const { state, result } = applyTurn(start, envelope, { gateCtx: { symbol: sym, tf } })
  if (!result || result.status === 'refused' || result.status === 'question' || !state.working) {
    return { skip: `patch-${(result && result.status) || 'unknown'}`,
      why: JSON.stringify((result && result.errors) || []).slice(0, 300) }
  }
  return { definition: state.working }
}

/** The host document the chart door draws `source` with, or a skip (refused, or handed to the runtime lane). */
export function pineDefinition(source) {
  if (typeof source !== 'string' || !source.trim()) return { skip: 'no-source' }
  const pane = memberPaneDefinition({ source, id: DOOR_VERIFY_ID, name: 'script' })
  if (!pane || pane.ok !== true || !pane.definition) return { skip: 'pine-refused' }
  if ((pane.lane && pane.lane !== 'host') || computeLaneOf(pane.definition) !== COMPUTE_LANE.AST) {
    return { skip: 'runtime-lane' }
  }
  return { definition: pane.definition }
}

/** ⭐ (2026-12-10) THE ENGINE'S OWN DISCLOSURES — what the chart could not reproduce as written (a colour, a line style,
 *  a fold, a dropped drawing) — `meta.disclosures`, the `{name, note}` list the member pane shows. Handed to the door so
 *  its reply can say it (`door_self_verify.dropped_line`). Only member sentences, bounded; never throws. */
export function disclosuresOf(def) {
  const list = def && def.meta && Array.isArray(def.meta.disclosures) ? def.meta.disclosures : []
  const out = []
  for (const d of list) {
    if (!isObj(d) || typeof d.note !== 'string' || !d.note.trim()) continue
    out.push({ name: typeof d.name === 'string' ? d.name.slice(0, 80) : '', note: d.note.trim().slice(0, 300) })
    if (out.length >= 8) break
  }
  return out
}

function levelValue(v, def) {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string' && v.startsWith('$')) {
    const spec = (def.inputs || []).find((s) => s && s.key === v.slice(1))
    return spec && typeof spec.default === 'number' && Number.isFinite(spec.default) ? spec.default : null
  }
  return null
}

/** `{pane, outputs}` in the shape the door's checks read (`door_self_verify._outputs`). */
export function metaOf(def) {
  const outputs = {}
  for (const p of Array.isArray(def.plots) ? def.plots : []) {
    if (!p || typeof p.key !== 'string') continue
    const label = (typeof p.label === 'string' && p.label) || (typeof p.title === 'string' && p.title) || p.key
    if (p.style === 'hlines') {
      (Array.isArray(p.levels) ? p.levels : []).forEach((lv, i) => {
        const price = levelValue(lv, def)
        if (price !== null) outputs[`${p.key}#${i}`] = { type: 'hline', label: `${label} ${price}`, price }
      })
      continue
    }
    const type = p.style === 'histogram' ? 'histogram' : p.style === 'markers' ? 'marker'
      : LINE_STYLES.has(p.style || 'line') ? 'line' : 'other'
    outputs[p.key] = { type, label, hidden: p.hidden === true }
  }
  for (const e of Array.isArray(def.events) ? def.events : []) {
    if (e && typeof e.key === 'string' && !outputs[e.key]) {
      outputs[e.key] = { type: 'marker', label: (typeof e.label === 'string' && e.label) || e.key, hidden: false }
    }
  }
  for (const p of paintedOutputsOf(def)) {
    const label = (typeof p.of.label === 'string' && p.of.label) || (typeof p.of.title === 'string' && p.of.title) || p.cc.key
    outputs[p.key] = { type: p.kind === 'barcolor' ? 'barcolor' : 'background', label, hidden: false }
  }
  const pane = def.placement && def.placement.target === 'price' ? 'price' : 'pane'
  return { pane, outputs }
}

const finiteOrNull = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/** ⭐⭐ (2026-12-11, lane G) THE CHART'S SYMBOL AS THE CHART BINDS IT: its ticker AND our store's exchange for it
 *  (`chartExchange`, what the chart reads from `/api/ticker-meta`). The bind settles `syminfo.mintick`, `syminfo.prefix`,
 *  the listing fields and a strategy's own symbol fields from that exchange (`ast/bind.js::symbolConstantsWith`); a run
 *  given the ticker alone refuses such a script `interpret:bind-time-text` where the member's chart draws it. No
 *  exchange known: the ticker alone, as before. ⛔ The ONE authority: the drawing pass (`doorVerifyDrawings.js`) reads
 *  this, so the self-check's columns and its drawings bind the same symbol. */
export function symbolOf({ sym, exchange } = {}) {
  const ticker = typeof sym === 'string' ? sym : ''
  return typeof exchange === 'string' && exchange.trim() ? { ticker, exchange: exchange.trim() } : { ticker }
}

/** ⭐⭐ (2026-12-12, canary session_seasonal-023) THE DEFINITION AS THE CHECK COMPUTES IT: every output shown. A signal that
 *  only tints the bars or the background is a HIDDEN output its paint reads, and `computeHeadless` lists what is drawn: the
 *  check got no column for it and read the build as empty. `metaOf` is given the real definition and keeps the real flag. */
export function checkedOf(def) {
  return Array.isArray(def.plots) && def.plots.some((p) => p && p.hidden === true)
    ? { ...def, plots: def.plots.map((p) => (p && p.hidden === true ? { ...p, hidden: false } : p)) } : def
}

/** ⭐⭐ (2026-12-12) EACH BAR COLOUR AND BACKGROUND AS AN OUTPUT OF ITS OWN, `<key>@bgcolor` / `<key>@barcolor`: a build whose
 *  only picture is a tint was judged on a column nobody draws. What it holds is what the chart PAINTS, by the chart's own
 *  rule (`pool.pointColour`): 0 nothing, 1, 2, 3… which of its colours, in the order they first appear; null where the
 *  signal itself is unknown. ⛔ Never the raw signal: a 0 can be a colour (a two-colour paint, a palette's first entry).
 *  ⛔ A paint with one fixed colour, or one its settings can switch off (`hiddenWhen`), is not listed. */
function paintedOutputsOf(def) {
  const byKey = new Map([...(Array.isArray(def.plots) ? def.plots : []), ...(Array.isArray(def.events) ? def.events : [])]
    .filter((p) => p && typeof p.key === 'string').map((p) => [p.key, p]))
  const out = new Map()
  for (const paint of Array.isArray(def.paints) ? def.paints : []) {
    const cc = paint && paint.hiddenWhen === undefined ? columnColorsForPlot(paint) : null
    if (!cc || !byKey.has(cc.key)) continue
    const key = `${cc.key}@${paint.kind}`
    if (!out.has(key)) out.set(key, { key, cc, kind: paint.kind, of: byKey.get(cc.key) })
  }
  return [...out.values()]
}

/** Is this colour seen at all? (a css colour with no alpha left is not) */
const isSeen = (c) => typeof c === 'string' && c !== 'transparent'
  && !/^rgba\(.*,\s*0(\.0+)?\s*\)$/i.test(c) && !/^#(?:[0-9a-f]{6}00|[0-9a-f]{3}0)$/i.test(c)

function paintedColumn({ cc }, signal, unknownNone) {
  const seen = []
  return signal.map((v, i) => {
    const c = pointColour(cc, signal, i, unknownNone)
    if (!isSeen(c)) return v === null ? null : 0
    if (!seen.includes(c)) seen.push(c)
    return seen.indexOf(c) + 1
  })
}

/** A run's columns `{key: (number|null)[]}`: its outputs and events, then what its paints draw. ⛔ The ONE reader of a check's run, for the three ways
 *  the check computes a build (this file's, and `doorVerifyDrawings.js`' bar-by-bar and data-fed runs). */
export function columnsFrom(def, out) {
  const columns = {}
  for (const o of [...out.outputs, ...(out.events || [])]) columns[o.key] = o.values.map(finiteOrNull)
  const unknownNone = semanticsOf(def) === SEMANTICS_UNKNOWN_PROPAGATES
  for (const p of paintedOutputsOf(def)) if (columns[p.cc.key]) columns[p.key] = paintedColumn(p, columns[p.cc.key], unknownNone)
  return columns
}

/** The run's columns `{key: (number|null)[]}`, or a skip naming the engine's refusal code. */
export function columnsOf(def, bars, { sym, tf, exchange } = {}) {
  let out
  try {
    out = computeHeadless(checkedOf(def), bars, { tf, symbol: symbolOf({ sym, exchange }), events: true })
  } catch (err) {
    return { skip: 'compute-threw', why: String((err && err.message) || err).slice(0, 200) }
  }
  if (!out || !Array.isArray(out.outputs)) return { skip: (out && out.refusal && out.refusal.code) || 'refused' }
  return { columns: columnsFrom(def, out), ...(out.shortResets ? { shortResets: out.shortResets } : {}) }
}

const clock = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now())

/** One request: the definition, its meta, the run on every bar and (when the first run was quick) on all but the
 *  newest `cut`. Never throws. */
export function answer(req) {
  try {
    const r = isObj(req) ? req : {}
    const bars = Array.isArray(r.bars) ? r.bars : []
    const where = { sym: typeof r.sym === 'string' ? r.sym : '', tf: typeof r.tf === 'string' ? r.tf : 'D',
      exchange: typeof r.chartExchange === 'string' ? r.chartExchange : '' }
    const built = r.lane === 'formula'
      ? formulaDefinition(r.envelope, where, { working: r.working === undefined ? null : r.working, revision: r.revision })
      : r.lane === 'pine' ? pineDefinition(r.source) : { skip: 'unknown-lane' }
    if (built.skip) return { ok: false, skip: built.skip, why: built.why }
    const t0 = clock()
    const full = columnsOf(built.definition, bars, where)
    if (full.skip) return { ok: false, skip: full.skip, why: full.why }
    const ms = clock() - t0
    const cut = Number.isInteger(r.cut) && r.cut > 0 ? r.cut : 0
    let prefix = null
    if (cut && bars.length > 2 * cut && ms <= (Number.isFinite(r.rerunMs) ? r.rerunMs : 500)) {
      const p = columnsOf(built.definition, bars.slice(0, bars.length - cut), where)
      prefix = p.skip ? null : p.columns
    }
    return { ok: true, meta: metaOf(built.definition), columns: full.columns, prefix, ms: Math.round(ms),
      disclosures: disclosuresOf(built.definition), shortResets: full.shortResets || [] }
  } catch (err) {
    return { ok: false, skip: 'entry-threw', why: String((err && err.message) || err).slice(0, 200) }
  }
}

/** The process: stdin -> `answer` -> stdout. The network is refused before anything runs. */
export async function main() {
  globalThis.fetch = async () => { throw new Error('door-verify: no network in this process') }
  let raw = ''
  for await (const chunk of process.stdin) raw += chunk
  let req = null
  try { req = JSON.parse(raw) } catch { req = null }
  // ⛔ EXIT ONCE ANSWERED: modules of the chart's graph keep timers alive (measured: every check took 15.5 s to EXIT,
  // its answer long written), and the member waits on the process, not on the answer
  process.stdout.write(JSON.stringify(req ? answer(req) : { ok: false, skip: 'bad-request' }), () => process.exit(0))
}
