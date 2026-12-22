// app/src/components/chart/engine/drawnColours.js
//
// ─── EVERY COLOUR AN INDICATOR DRAWS, CHANGED ON ONE CHART (2026-12-12) ─────────────────────────────────────────────
//
// A colour the author wrote into the indicator itself (a rule's green and red, a background, a cloud, a level line, a
// label a script drew) was in no settings panel: only a colour declared as an input was. All of them are written in two
// places, a plot's / band's / background's own spec and the drawn objects' picture, so one step recolours them all:
//
//   `presentation.colors[<thing>][<the author's colour>] = <the member's>`
//   <thing>: a plot key · `paint:<n>` (a background or bar colour, in source order) · a family of drawn objects (`FAMILIES`)
//
// ⭐ THE AUTHOR'S COLOUR IS THE NAME. It is compared without its transparency, so a label's 80% and 20% green are one green
//   and change together, each keeping its own transparency unless the member picks one.
// ⛔ PRESENTATION ONLY, APPLIED LAST: no document, input or computed value is touched, nothing is computed again, and an
//   indicator edited since simply no longer holds a colour by that name.
// ⛔ A COLOUR AN INPUT DECLARES IS NOT LISTED: it has its own setting already (`$refs`, `fillColorInput`).

import { withAlphaByte } from '../designTokens'

/** The families of a drawn picture (`objectRenderState.js`): its array, the panel's word, and the fields that are colours. */
export const FAMILIES = Object.freeze({
  line: { rows: 'lines', name: 'Drawn lines', fields: ['color'], width: 'width' },
  polyline: { rows: 'polylines', name: 'Drawn shapes', fields: ['line_color', 'fill_color'], width: 'line_width' },
  box: { rows: 'boxes', name: 'Boxes', fields: ['bgcolor', 'border_color', 'text_color'] },
  label: { rows: 'labels', name: 'Labels', fields: ['color', 'textcolor'] },
  linefill: { rows: 'fills', name: 'Fills', fields: ['color'] },
  table: { rows: 'tables', name: 'Table', fields: ['bgcolor', 'frame_color', 'border_color'], cells: ['text_color', 'bgcolor'] },
})
/** How many colours of one thing the panel lists. A picture drawn in a blend holds hundreds, and no member edits those one by one. */
export const MAX_LISTED = 8

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)

/** A colour's name, `#RRGGBB`, and its opacity byte; null for none, `transparent`, or anything that is not a colour. */
export function nameOfColour(c) {
  const v = typeof c === 'string' ? withAlphaByte(c, 1) : null
  if (!v) return null
  const alpha = v.length === 9 ? v.slice(7) : 'FF'
  return alpha === '00' ? null : { name: v.slice(0, 7), alpha }
}

const mapFor = (inst, thing) => {
  const all = inst && inst.presentation && inst.presentation.colors
  return isObj(all) && isObj(all[thing]) ? all[thing] : null
}

/** One colour as this chart draws it. */
function recolour(c, map) {
  const at = nameOfColour(c)
  const to = at && map[at.name]
  if (typeof to !== 'string') return c
  // a pick that states its own transparency is taken whole; a plain one keeps the author's
  if (/^#[0-9a-f]{8}$/i.test(to) || at.alpha === 'FF') return to
  return to.slice(0, 7) + at.alpha
}

const RULE = ['color', 'colorUp', 'colorDown', 'fillColor']

/** A plot, band or background spec with the member's colours; the same object when there are none. */
function recolourSpec(spec, map) {
  const out = { ...spec }
  for (const f of RULE) if (typeof out[f] === 'string') out[f] = recolour(out[f], map)
  if (Array.isArray(out.colorPalette)) out.colorPalette = out.colorPalette.map((c) => recolour(c, map))
  if (isObj(out.colorGradient)) out.colorGradient = { ...out.colorGradient, from: recolour(out.colorGradient.from, map), to: recolour(out.colorGradient.to, map) }
  if (isObj(out.fill)) out.fill = recolourSpec(out.fill, map)
  return out
}

// ─── COLOURS A SCRIPT COMPUTES BAR BY BAR ─────────────────────────────────────
// Such a colour (`colorPacked`) is in no spec: it is known when a bar is painted. Each one met is recorded under its thing,
// for the panel to list, and recoloured on the spot. Session state, as the drawn objects' is (`drawnTables.js`).
const computed = new Map()
const listeners = new Set()
const NONE = Object.freeze({})
let revision = 0
let told = true

/** `{<thing>: [#RRGGBB]}` of the colours one instance's script computed on this chart. */
export const computedColours = (instanceId) => computed.get(instanceId) || NONE
export const computedRevision = () => revision
export const subscribeComputed = (fn) => { listeners.add(fn); return () => listeners.delete(fn) }

function met(instanceId, thing, name) {
  const all = computed.get(instanceId) || NONE
  const list = all[thing] || []
  if (list.length > MAX_LISTED || list.includes(name)) return
  computed.set(instanceId, { ...all, [thing]: [...list, name] })
  if (!told) return
  told = false
  Promise.resolve().then(() => { told = true; revision += 1; for (const fn of [...listeners]) fn() })
}

function packedWith(spec, inst, thing, map) {
  if (!isObj(spec.colorPacked)) return spec
  const seen = new Map()
  const paint = (c) => {
    if (!seen.has(c)) {
      const at = nameOfColour(c)
      if (at) met(inst.instanceId, thing, at.name)
      seen.set(c, map ? recolour(c, map) : c)
    }
    return seen.get(c)
  }
  return { ...spec, colorPacked: { ...spec.colorPacked, recolour: paint, recolourSig: map ? JSON.stringify(map) : '' } }
}

/** `spec` (a plot with its band, a background) as `thing` is coloured on this chart; the same object when nothing differs. */
function coloured(spec, inst, thing) {
  if (!spec || !inst) return spec
  const map = mapFor(inst, thing)
  let out = map ? recolourSpec(spec, map) : spec
  out = packedWith(out, inst, thing, map)
  const fill = isObj(out.fill) ? packedWith(out.fill, inst, thing, map) : out.fill
  return fill === out.fill ? out : { ...out, fill }
}
/** `plot` as this chart colours it (its band with it). */
export const withDrawnColours = (plot, inst) => (plot ? coloured(plot, inst, plot.key) : plot)
/** The `n`th background / bar colour as this chart colours it. */
export const withPaintColours = (paint, inst, n) => coloured(paint, inst, `paint:${n}`)
/** Is the `n`th background / bar colour, or a family of drawn objects, switched off on this chart? */
export const drawnHidden = (inst, thing) => {
  const d = inst && inst.presentation && inst.presentation.drawn
  return isObj(d) && isObj(d[thing]) && d[thing].hidden === true
}
/** The width this chart draws a family's lines at, or null for the author's own. */
export const drawnWidth = (inst, thing) => {
  const d = inst && inst.presentation && inst.presentation.drawn
  const w = isObj(d) && isObj(d[thing]) ? d[thing].width : null
  return [1, 2, 3, 4].includes(w) ? w : null
}

/** The stroke this chart draws a guide line in, or null for the author's own. */
export const drawnDash = (inst, thing) => {
  const d = inst && inst.presentation && inst.presentation.drawn
  const s = isObj(d) && isObj(d[thing]) ? d[thing].style : null
  return ['solid', 'dashed', 'dotted'].includes(s) ? s : null
}
/** The lines drawn across a pane as this chart draws them: coloured, widened, dashed, and without the ones switched off. */
export const guidesStyled = (guides, inst) => guides.filter((g) => !drawnHidden(inst, g.key)).map((g) => {
  const width = drawnWidth(inst, g.key)
  const lineStyle = drawnDash(inst, g.key)
  const out = withDrawnColours(g, inst)
  return width === null && lineStyle === null ? out : { ...out, ...(width !== null ? { width } : {}), ...(lineStyle !== null ? { lineStyle } : {}) }
})

/** ⭐⭐ (2026-12-16) THE PART OF A LINE DRAWN PAST THE NEWEST BAR IS THE LINE. The JavaScript sandbox hands a line shifted
 *  ahead, and the fill between two such lines, to the drawing layer as paths (`jsLane/prelude.js`, ids 'ahead:<output>' and
 *  'ahead:<fill>:<n>'). The output key such a path continues, or null for a drawing of the script's own. */
export const AHEAD_ID = 'js:ahead:'
export function aheadKeyOf(id) {
  if (typeof id !== 'string' || !id.startsWith(AHEAD_ID)) return null
  const rest = id.slice(AHEAD_ID.length)
  const cut = rest.indexOf(':')
  return (cut < 0 ? rest : rest.slice(0, cut)) || null
}
/** The part of a drawings layer's signature a member's per-output choices own: a change repaints the continuation. */
export const aheadSig = (inst) => {
  const p = inst && inst.presentation
  return p && isObj(p.plots) ? `|p:${JSON.stringify(p.plots)}` : ''
}
const ownShapes = (rows) => rows.filter((r) => aheadKeyOf(r && r.id) === null)

/**
 * The picture with each such path drawn as its output is on this chart: the member's colour for the line, its width and
 * stroke, a fill's recoloured shades, and gone when the output is hidden. The same object when there is no such path.
 * @param styleOf `(key) => ({ hidden?, color?, width?, style? } | null)`: the binder's answer for one output
 */
export function withAheadStyled(state, inst, styleOf) {
  const rows = state && state.polylines
  if (!Array.isArray(rows) || !rows.some((r) => aheadKeyOf(r && r.id) !== null)) return state
  const next = []
  let changed = false
  for (const r of rows) {
    const key = aheadKeyOf(r && r.id)
    if (key === null) { next.push(r); continue }
    const st = (typeof styleOf === 'function' && styleOf(key)) || {}
    if (st.hidden === true) { changed = true; continue }
    const map = mapFor(inst, key)
    const out = { ...r }
    const isFill = r.closed === true
    if (isFill) { if (map && typeof out.fill_color === 'string') out.fill_color = recolour(out.fill_color, map) } else {
      if (typeof st.color === 'string') out.line_color = st.color
      else if (map && typeof out.line_color === 'string') out.line_color = recolour(out.line_color, map)
      if (st.width !== null && st.width !== undefined) out.line_width = st.width
      if (typeof st.style === 'string') out.line_style = st.style
    }
    const differs = ['line_color', 'fill_color', 'line_width', 'line_style'].some((k) => out[k] !== r[k])
    if (differs) changed = true
    next.push(differs ? out : r)
  }
  return changed ? { ...state, polylines: next } : state
}

/** The drawn objects' picture as this chart shows it; the same object when the member changed nothing. */
export function withObjectsStyled(state, inst) {
  const p = inst && inst.presentation
  if (!state || !p || (!isObj(p.colors) && !isObj(p.drawn))) return state
  let out = state
  for (const [family, f] of Object.entries(FAMILIES)) {
    const all = state[f.rows]
    if (!Array.isArray(all) || !all.length) continue
    // a line's continuation past the newest bar is styled as its line (`withAheadStyled`), never as a drawn shape
    const kept = family === 'polyline' ? all.filter((r) => aheadKeyOf(r && r.id) !== null) : []
    const rows = kept.length ? ownShapes(all) : all
    if (!rows.length) continue
    const map = mapFor(inst, family)
    const width = f.width ? drawnWidth(inst, family) : null
    const off = family !== 'table' && drawnHidden(inst, family)
    if (!map && width === null && !off) continue
    out = out === state ? { ...state } : out
    // (a hidden line stays in the picture unseen: a fill is drawn between two lines and reads where they are)
    out[f.rows] = off && family !== 'line' ? [] : rows.map((r) => {
      const next = { ...r, ...(width !== null ? { [f.width]: width } : {}) }
      if (off) return { ...next, color: 'transparent' }
      if (map) {
        for (const k of f.fields) if (typeof next[k] === 'string') next[k] = recolour(next[k], map)
        if (f.cells && Array.isArray(next.cells)) next.cells = next.cells.map((c) => ({ ...c, ...Object.fromEntries(f.cells.filter((k) => typeof c[k] === 'string').map((k) => [k, recolour(c[k], map)])) }))
      }
      return next
    })
    if (kept.length) out[f.rows] = [...out[f.rows], ...kept]
  }
  return out
}

/** The choices' part of a layer's signature: a change repaints; none leaves it as it was. */
export const drawnSig = (inst) => {
  const p = inst && inst.presentation
  return p && (isObj(p.colors) || isObj(p.drawn)) ? `|c:${JSON.stringify([p.colors || 0, p.drawn || 0])}` : ''
}

// ─── WHAT THE PANEL LISTS ─────────────────────────────────────────────────────────────────────────────────────────────

/** The colours a spec holds that no input declares: `[{from, label}]`, each once. `shown`: the spec's own colour is drawn. */
function coloursOfSpec(spec, { refs = {}, own = true, word = 'Color' } = {}) {
  const out = []
  const add = (c, label) => {
    const at = nameOfColour(c)
    if (at && !out.some((x) => x.from === at.name)) out.push({ from: at.name, colour: c, label })
  }
  const ruled = typeof spec.colorMode === 'string'
  const sign = spec.colorMode === 'sign'
  if (ruled) {
    if (Array.isArray(spec.colorPalette)) spec.colorPalette.forEach((c, i) => { if (!(refs.colorPalette || [])[i]) add(c, `${word} ${i + 1}`) })
    else if (isObj(spec.colorGradient)) { add(spec.colorGradient.from, `${word} at the low end`); add(spec.colorGradient.to, `${word} at the high end`) }
    else {
      if (!refs.colorUp && typeof spec.colorUpInput !== 'string') add(spec.colorUp, sign ? 'Above zero' : `${word} when true`)
      if (!refs.colorDown && typeof spec.colorDownInput !== 'string') add(spec.colorDown, sign ? 'Below zero' : `${word} otherwise`)
    }
  } else if (own && !refs.color) add(spec.color, word)
  return out
}

/** A plot's own colours, its band's included, that only this mechanism can change. */
export function coloursOfPlot(plot, met = []) {
  if (!isObj(plot)) return []
  const refs = plot.$refs || {}
  // a fill between two lines, declared on an output that draws no line of its own: the fill's colours alone
  const out = plot.hidden === true ? [] : coloursOfSpec(plot, { refs })
  if (isObj(plot.fill) && typeof plot.fill.colorMode === 'string') out.push(...coloursOfSpec(plot.fill, { word: 'Fill' }))
  else if (isObj(plot.fill) && typeof plot.fillColorInput !== 'string') {
    const at = nameOfColour(plot.fillColor)
    if (at) out.push({ from: at.name, colour: plot.fillColor, label: 'Fill' })
  }
  return withMet(out, met)
}

/** What a drawn line's fill is switched off as; the line it is declared on keeps its own key for itself. */
export const fillThing = (key) => `fill:${key}`

/** The colours of a drawn line's fill that are the fill's alone: one the line wears too stays the line's, and so does a
 *  colour the script computes unless the fill is the only part of the plot that computes one. */
export function fillColoursOf(plot, met = []) {
  if (!isObj(plot) || plot.hidden === true || !isObj(plot.fill)) return []
  const line = coloursOfSpec(plot, { refs: plot.$refs || {} })
  const fillComputes = isObj(plot.fill.colorPacked) && !isObj(plot.colorPacked)
  return coloursOfPlot(plot, fillComputes ? met : []).filter((c) => !line.some((l) => l.from === c.from))
}

/** A spec's own colours and the ones its script computed, each once. */
function withMet(list, met) {
  const all = [...list, ...met.slice(0, MAX_LISTED).map((from, i) => ({ from, colour: from, label: met.length > 1 ? `Color ${i + 1}` : 'Color' }))]
  return all.filter((x, i) => all.findIndex((y) => y.from === x.from) === i)
}

/** The backgrounds and bar colours `def` draws: `[{id, kind, name, colours}]`. */
export function paintsOf(def, met = {}) {
  return (def && Array.isArray(def.paints) ? def.paints : []).flatMap((p, n) => (isObj(p) ? [{
    id: `paint:${n}`, kind: p.kind, name: p.title || (p.kind === 'barcolor' ? 'Bar colors' : 'Background'),
    colours: withMet(coloursOfSpec(p, { word: 'Color' }), met[`paint:${n}`] || []),
  }] : []))
}

/** The families a drawn picture holds and their colours, most used first: `{family: {colours: [#RRGGBB], more}}`. */
export function familiesIn(state) {
  const out = {}
  for (const [family, f] of Object.entries(FAMILIES)) {
    const rows0 = state && Array.isArray(state[f.rows]) ? state[f.rows] : []
    const rows = family === 'polyline' ? ownShapes(rows0) : rows0   // (a line's continuation ahead is its line, not a shape)
    if (!rows.length) continue
    const count = new Map()
    const see = (c) => { const at = nameOfColour(c); if (at) count.set(at.name, (count.get(at.name) || 0) + 1) }
    for (const r of rows) {
      f.fields.forEach((k) => see(r[k]))
      if (f.cells) for (const c of r.cells || []) f.cells.forEach((k) => see(c[k]))
    }
    const all = [...count].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([c]) => c)
    out[family] = { colours: all.slice(0, MAX_LISTED).sort(), more: Math.max(0, all.length - MAX_LISTED) }
  }
  return out
}

/** The colours a script's own settings already stand for, by name: a colour input the script uses in a rule or a drawing
 *  (`fromSource`) has its row under Inputs, so the colour it holds NOW is not listed a second time. */
export function coloursSaid(def, values) {
  const out = new Set()
  for (const i of (def && Array.isArray(def.inputs) ? def.inputs : [])) {
    if (!i || i.type !== 'color' || !i.fromSource) continue
    const at = nameOfColour((values && values[i.key]) ?? i.default)
    if (at) out.add(at.name)
  }
  return out
}

/** What this chart draws `from` in, for a swatch. */
export function drawnColour(inst, thing, from) {
  const to = (mapFor(inst, thing) || {})[from]
  return typeof to === 'string' ? to : from
}
