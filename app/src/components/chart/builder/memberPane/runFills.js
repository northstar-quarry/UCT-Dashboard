// app/src/components/chart/builder/memberPane/runFills.js
//
// ─── ⭐⭐ THE BANDS OF A SCRIPT DRAWN BAR BY BAR: `fill(a, b, …)` FROM THE RUN (engine 129, 2026-12-22) ─────────────────
//
// ⚰️ The bar-by-bar run has always computed a fill's colour on every bar and known which two outputs it spans
// (`pineRuntimeFrontend.js::emitFill`), and the pane drew none of them: twelve committed scripts drew their lines and
// said "a fill between two plots, which a script drawn bar by bar does not draw here yet". The renderer needed nothing
// new: a band is `plots[].fill = {with}` between two columns of one document, its colour static or a per-bar column
// (`binder.bandColoursFor`), as the host lane's bands are.
//
// WHAT EACH BAND IS DRAWN BY, and what settles it:
//   its edges     the run's own columns of the two outputs, whether or not those plots are shown: TradingView draws a
//                 band between two hidden plots (capture `vw-fill-hidden-anchors-rddt-1d-2026-11-20`, F1 / F3)
//   its colour    one written constant: the host lane's static rule, exact byte included (TradingView set F). Anything
//                 else: the colour the run computed on that bar (`na` paints nothing), as a plot's and a `bgcolor`'s is
//   transparency  `transp =` as written; none written on v1-v4 is 90, for a constant (set F, F2) and for a colour that
//                 changes per bar (capture `supertrend-strategy-deep-*-2026-11-19`: v4, `filledAreaState.transparency`
//                 90 over a per-bar palette of opaque colours)
// ⛔ Whatever none of those settles is WITHHELD BY NAME, never drawn on a guess: a style transparency over a colour that
// may carry its own, an argument that moves the band (`show_last`, `fillgaps`), an edge this pane does not draw, edges
// drawn away from their own bars.
// ⭐ (2026-12-27) A GRADIENT is its two prices and two colours, each written once or read on every bar (`hist-check-964`, `-965`).
import { isLegacyPineVersion, styleTransparencyOpacity, V4_FILL_DEFAULT_TRANSP } from '../../engine/ast/pine'

/** The colour one run fill paints with: `{fixed: {color, opacity, transparency}}`, `{packed: {transparency?}}`, or `{why}`. */
export function runFillColour(ro, version) {
  if (ro.transp === 'unread') return { why: 'its `transp =` is not a number written in the call' }
  const written = Number.isFinite(ro.transp) ? ro.transp : null
  const legacy = isLegacyPineVersion(version)
  const fixed = ro.fixedColour
  if (fixed && !(fixed.t !== null && written !== null)) {
    const [value, via] = fixed.t !== null ? [fixed.t, 'color'] : written !== null ? [written, 'transp'] : [null, 'none']
    const opacity = value !== null ? styleTransparencyOpacity(value) : legacy ? styleTransparencyOpacity(V4_FILL_DEFAULT_TRANSP) : 1
    return { fixed: { color: fixed.hex, opacity, transparency: { value, via } } }
  }
  const t = written !== null ? written : legacy ? V4_FILL_DEFAULT_TRANSP : 0
  if (t > 0 && ro.colourOpaque !== true) {
    return { why: 'a transparency applies over a colour that may carry its own, which no capture shows' }
  }
  if (!Number.isInteger(t)) return { why: 'its `transp =` is not a whole number' }
  return { packed: t > 0 ? { transparency: t } : {} }
}

/** The four parts of a gradient: `{gradient: {topValue: {value} | {out}, …, topColor: {hex} | {out}, …}}`, or `{why}`. */
function runGradient(ro) {
  const stops = ro.stops || {}
  const gradient = {}
  for (const [name, field] of [['top_value', 'topValue'], ['bottom_value', 'bottomValue'], ['top_color', 'topColor'], ['bottom_color', 'bottomColor']]) {
    const s = stops[name]
    if (s && Number.isInteger(s.output)) gradient[field] = { out: s.output }
    else if (s && Number.isFinite(s.value)) gradient[field] = { value: s.value }
    else if (s && s.hex) {
      const t = s.t === null ? 0 : s.t
      gradient[field] = { hex: t === 0 ? s.hex : s.hex + Math.round(((100 - t) * 255) / 100).toString(16).padStart(2, '0').toUpperCase() }
    } else return { why: (s && s.refused) || 'one of its two prices or colours could not be read here' }
  }
  return { gradient }
}

/**
 * Every band the run lowered, as what the pane draws or why it does not.
 *
 * @param {object[]} outputs   the run's outputs (`probeRuntimeProgram(...).outputs`)
 * @param {number|null} version the script's Pine version
 * @param {object[]} displays  what each band's `display` says, by line (`pine.js::FILL_DISPLAYS`)
 * @param {(out: number) => ({ok: true, shift: number, by?: string|null}|{ok: false, why: string})} edgeOf  one edge, by run output index
 * @returns {{fills: object[], withheld: {line: number|null, why: string}[], hidden: number}}
 */
export function runFillPlan({ outputs, version, displays = [], edgeOf }) {
  const fills = []
  const withheld = []
  let hidden = 0
  ;(outputs || []).forEach((ro, out) => {
    // (a band its author hid or coloured `na` is nothing)
    if (!ro || ro.call !== 'fill' || ro.hidden === true) return
    const line = Number.isInteger(ro.line) ? ro.line : null
    const no = (why) => { withheld.push({ line, why }) }
    let hiddenWhen = null
    if (ro.display === true) {
      const said = displays.filter((d) => d && d.line === line)
      if (said.length !== 1 || said[0].unread) { no((said.length === 1 && said[0].unread) || 'its `display` could not be read here'); return }
      if (said[0].hidden === true) { hidden += 1; return }
      if (said[0].when) hiddenWhen = said[0].when
    }
    if (ro.unreadArg) { no(`it writes \`${ro.unreadArg}\`, which changes where the band is drawn and is not drawn here yet`); return }
    const colour = ro.gradient === true ? runGradient(ro) : runFillColour(ro, version)
    if (colour.why) { no(colour.why); return }
    if (ro.upper === ro.lower) return
    const a = edgeOf(ro.upper)
    const b = edgeOf(ro.lower)
    const bad = !a.ok ? a : !b.ok ? b : null
    if (bad) { no(bad.why); return }
    // (engine 152) one colour between two levels fills the whole pane, past the newest bar too (`hist-check-478`, `-497`)
    const level = (k) => !!outputs[k] && outputs[k].call === 'hline'
    const across = !!colour.fixed && level(ro.upper) && level(ro.lower)
    fills.push({ out, line, upper: ro.upper, lower: ro.lower, ...colour, ...(across ? { across } : {}), ...(hiddenWhen ? { hiddenWhen } : {}) })
  })
  return { fills, withheld, hidden }
}
