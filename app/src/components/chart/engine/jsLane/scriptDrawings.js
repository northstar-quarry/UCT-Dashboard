// app/src/components/chart/engine/jsLane/scriptDrawings.js
//
// ⭐⭐ (2026-11-30, gap #2) WHAT A JAVASCRIPT INDICATOR DRAWS, AS THE CHART'S EXISTING MACHINERY DRAWS IT.
//
//   * PLOT-SIDE (`plotsFromScriptMeta`): a colour by bar, a fill between two edges, a background, a horizontal level and
//     candles are ordinary definition rows the binder already draws for the formula and Pine lanes: `colorMode:
//     'column:<k>'` + `colorPacked` (the runtime lane's packed colour word, RT6), `plots[].fill` hosted on a hidden plot
//     (Uncharted Clouds' shape), `paints: [{kind: 'bgcolor'}]` (B1), `style: 'hlines'`, `style: 'candles'` with `ohlc` /
//     `ohlcColors` (W4-T13). The columns they read are the sandbox's own (`prelude.js::__put`): a colour column holds the
//     packed colour NUMBER, so an alert reads the very number the chart paints.
//   * OBJECTS (`scriptObjectsPayload`): labels, boxes, lines and tables become the object lane's live records
//     (`{id, family, props, createdBar, cells?}`, `objectRuntime.evaluateObjects(...).live`'s shape) and ride the column
//     record exactly as a runtime run's drawings do (`runtime/runtimeObjects.js::withRuntimeObjects`), so the binder draws
//     them through `toRenderState` and the object canvas, with no second renderer.
//   * ⛔ IDENTITY IS THE SCRIPT'S ID: one id is one drawing on every bar and every run (`js:<id>`); re-running on a new
//     bar updates it, never duplicates it.
//   * ⛔ A DRAWING LAST WRITTEN ON A BAR STILL FORMING is said in the drawing note (`SCRIPT_FORMING_NOTE_KEY`): it can move or
//     vanish when that bar closes (repaint), as the formula lane says of its own forming values.
//
// ⛔ A leaf: no engine imports (the registry's graph reads it through `scriptColumns.js`).

/** Every guard the prelude refuses a drawing or an output by (`prelude.js::__refuse`), by name. */
/** The marker shapes the chart draws (LWC's four, the rest by the glyph primitive, `markerPrimitive.js`). Equal to `defSchema.MARKER_SHAPES` (asserted in jsLaneMarkerShape.test.js);
 *  not imported, so this module stays free of the formula toolchain the sandbox never needs. */
export const MARKER_SHAPES = Object.freeze(['circle', 'square', 'arrowUp', 'arrowDown', 'triangleUp', 'triangleDown', 'diamond', 'cross', 'xcross', 'flag', 'labelUp', 'labelDown'])

/** The panes an output may name (`prelude.js`'s `__PANES`). Equal to `paneParts.PANE_PARTS` (asserted in
 *  jsLaneMultiPane.test.js); not imported, so this module stays a leaf. */
export const SCRIPT_PANES = Object.freeze(['price', 'own', 'own2', 'own3', 'own4', 'under'])

/** The decimals an output may declare: the settings panel's own choices (`presentation.PLOT_PRECISION_CHOICES`, held equal by a test). */
const PLOT_DECIMALS = Object.freeze([0, 1, 2, 3, 4, 5, 6, 8])

/**
 * ⭐⭐ (2026-12-19, dev asks M035, M037: "the legend shows the stage as a number ('Stage 3') instead of its name") THE NAMES
 * OF AN OUTPUT'S VALUES, as the legend may print them: `names: { 1: 'Accumulation', 2: 'Advance' }` on a `line`, a `step`
 * or a `value` the legend reads. At most `OUTPUT_NAMES_MAX`, whole-number keys, each name 1 to 24 characters. The answer is a plain object
 * keyed by the whole number as text, or null: a declaration that is not ALL of that is ignored whole (the legend prints
 * the number, as before), never refused. The sandbox applies the same rule (`prelude.js`, held equal by
 * jsLaneValueNames.test.js); this reads what a STORED document carries, which no sandbox run vouches for.
 */
/** (2027-01-01, session_seasonal-012) a slot for every 5 minutes of a day: at 12, a name for each hour was dropped whole and the
 *  legend read "38.00" for the busiest quarter hour */
export const OUTPUT_NAMES_MAX = 300
export const OUTPUT_NAME_CHARS_MAX = 24
export function outputNames(names) {
  if (names === null || typeof names !== 'object' || Array.isArray(names)) return null
  const keys = Object.keys(names)
  if (keys.length < 1 || keys.length > OUTPUT_NAMES_MAX) return null
  const out = {}
  for (const k of keys) {
    const text = typeof names[k] === 'string' ? names[k].trim() : ''
    if (!/^-?\d{1,9}$/.test(k) || text.length < 1 || text.length > OUTPUT_NAME_CHARS_MAX) return null
    out[String(parseInt(k, 10))] = text
  }
  return out
}

export const SCRIPT_DRAWING_GUARDS = Object.freeze({
  object: 'script:object',
  future: 'script:object-future',
  cap: 'script:object-cap',
  cells: 'script:table-cells-cap',
  colour: 'script:colour',
  output: 'script:output',
})

/** The drawing note's key for drawings last written on the bar still forming. */
export const SCRIPT_FORMING_NOTE_KEY = 'script:forming-drawings'
/** The drawing note's key for drawings missing because newer ones of their kind took their place. */
export const SCRIPT_DROPPED_NOTE_KEY = 'script:dropped-drawings'

const FAMILY = Object.freeze({ label: 'label', box: 'box', line: 'line', table: 'table', linefill: 'linefill', polyline: 'polyline' })

/** ⭐ (2026-12-20, set M M005 x2, relative_strength-D003: "the percent output has no percent format, so the axis and legend
 *  show 6.81 instead of 6.81%") AN OUTPUT LABELLED AS A PERCENT READS AS ONE when the script names no format: its label
 *  says "%", "percent" or "pct". Never a named indicator whose name holds a % sign (%B, %K, %D, %R: Bollinger %B is a
 *  ratio, the others are their own scales), and never over a format the script chose. */
const PERCENT_LABEL = /%|\bper ?cent(?:age)?\b|\bpct\b/i
const NAMED_PERCENT = /%\s?[A-Z]\b/
export function withPercentOf(o) {
  if (!o || typeof o !== 'object' || o.format !== undefined) return o
  const label = typeof o.label === 'string' ? o.label : ''
  return PERCENT_LABEL.test(label) && !NAMED_PERCENT.test(label) ? { ...o, format: 'percent' } : o
}

/** A key that does not read as words: one letter ('x'), or letters run into digits ('Fu1', 'f2', 'l0'). Short words a
 *  trader reads ('rsi', 'ema', 'obv', 'up') are words. */
// (2026-12-20, headline HL1220 picture-D003: settings rows 'Zt to line fill', 'Zb to line fill') two letters in mixed
// case ('Zt', 'Zb', 'uB') are a code, as one letter or letters run into digits are; a short word ('rsi', 'up') stays a word
const coded = (k) => /^[A-Za-z]$/.test(String(k)) || /^[A-Za-z]{1,4}\d+$/.test(String(k)) || /^(?:[A-Z][a-z]|[a-z][A-Z])$/.test(String(k))
const KIND_NAMES = Object.freeze({ fill: 'Fill', background: 'Background', marker: 'Marker', histogram: 'Histogram',
  hline: 'Level', step: 'Step line', area: 'Area', barcolor: 'Bar colour', candles: 'Candles', arrow: 'Arrows', line: 'Line' })
const BUILTIN_NAMES = Object.freeze({ open: 'Open', high: 'High', low: 'Low', close: 'Close', hl2: 'HL2', hlc3: 'HLC3', ohlc4: 'OHLC4' })

/** ⭐ (2026-12-20, set N N213 x3: "a row of dots along the top of the chart" drawn on each bar's high) A MARKER AT THE PANE'S
 *  EDGE (`position: 'top'` / `'bottom'`): one row along that edge whatever the bars do, as Pine's `location.top` draws
 *  (`markerPrimitive.js::edgeRowY`, reached by `positionApprox`). Any other position: its own style, else below. */
function edgeOr(marker, position) {
  if (position === 'top') return { ...(marker.above || {}), positionApprox: true }
  if (position === 'bottom') return { ...(marker.below || {}), positionApprox: true }
  return marker[position] || marker.below || {}
}

/**
 * The plots (and paints) of a script whose sandbox run declared `meta.outputs`.
 * @returns {{plots: object[], paints: object[]}}
 */
export function plotsFromScriptMeta(meta, marker = {}) {
  const outputs = Object.entries((meta && meta.outputs) || {})
  const plots = []
  const paints = []
  const hidden = (key, label) => ({ key, label, style: 'line', hidden: true })
  const packed = (colourKey) => ({ colorMode: `column:${colourKey}`, colorPacked: {} })
  // ⭐⭐ (2026-12-13, path 69-99 M3) an output drawn shifted (`prelude.js` meta `offset`): a negative number is the plot's
  // `displace`, a declared int setting its `displaceInput` (`binder.drawShiftOf`, the one reader). The column never moves.
  const shiftOf = (o) => (typeof o.offset === 'number' && Number.isInteger(o.offset) && o.offset < 0 ? { displace: o.offset }
    : typeof o.offset === 'string' && meta.inputs && Object.prototype.hasOwnProperty.call(meta.inputs, o.offset.replace(/^-/, ''))
      // (2026-12-14) '-right': that setting's value back (a pivot drawn on its own bar), 'right': that many later
      ? { displaceInput: { key: o.offset.replace(/^-/, ''), scale: o.offset.startsWith('-') ? -1 : 1, add: 0 } } : {})
  // (2026-12-16) how an output's number is shown (`prelude.js` meta `decimals` / `format`): the chip's decimals and the
  // axis's (`precision`), a volume (`legend.compact`, 1.2M) or a percent. A member's own choice in the settings still wins
  // (`presentation.plotPrecisionOverride`). Absent: the chart's own two decimals, as before.
  const shownOf = (o0) => {
    const o = withPercentOf(o0)
    const lg = { ...(PLOT_DECIMALS.includes(o.decimals) ? { decimals: o.decimals } : {}),
      ...(o.format === 'volume' ? { compact: true } : {}), ...(o.format === 'percent' ? { percent: true } : {}),
      ...(o.legend === false ? { hide: true } : {}) }
    // (`valueFormat`: the axis and the crosshair read it, `pool.seriesOptionsForPlot`, as they read a member's own choice)
    return Object.keys(lg).length ? { legend: lg, ...(lg.decimals !== undefined ? { precision: lg.decimals } : {}),
      ...(o.format === 'volume' || o.format === 'percent' ? { valueFormat: o.format } : {}) } : {}
  }
  for (const [key, o] of outputs) {
    const from = [plots.length, paints.length]
    addOutput(key, o)
    // ⭐⭐ (2026-12-12, plan V1) the pane an output names (`pane: 'price' | 'own' | 'own2'..`), on every row it made (its
    // colour, edge and OHLC columns too), so the chart draws them together there (`engine/paneParts.js`). An output that
    // names none carries none: it draws where the indicator does, as every earlier document does
    if (SCRIPT_PANES.includes(o && o.pane)) {
      for (let i = from[0]; i < plots.length; i++) plots[i] = { ...plots[i], pane: o.pane }
      for (let i = from[1]; i < paints.length; i++) paints[i] = { ...paints[i], pane: o.pane }
    }
  }
  return { plots, paints }
  // ⭐ (2026-12-13, dev set A: 3 of 150 "guide lines appear in settings under raw ids 'obLine' / 'lvl'") an output the
  // script did not name is named for a member: a level at a setting takes that setting's name, a fixed one its price,
  // anything else its key in words ('obLine' is "Ob line")
  function unnamed(key, o) {
    if (o.type === 'hline') {
      const inp = typeof o.price === 'string' && meta.inputs && meta.inputs[o.price]
      if (inp && typeof inp.label === 'string' && inp.label.trim()) return inp.label.trim()
      if (o.price === 0) return 'Zero line'
      if (typeof o.price === 'number') return `Level ${o.price}`
    }
    // ⭐ (2026-12-15, failure map class 8: fill rows 'Fu1', 'Fl2', 'Zt' in settings) a fill is named by the two edges it
    // shades ("Upper band to Close fill"); a key coded past reading (one letter, or letters and digits) by its kind
    if (o.type === 'fill' && Array.isArray(o.between) && o.between.length === 2) {
      // ⭐ (2026-12-20, headline HL1220 picture-D002 / D003 x2: rows 'Ui to uo fill', 'Np to nn fill', 'Top to hi fill',
      // 'Line to line fill') only edges that read as words name a fill; else it is a shaded zone, numbered among them
      const [a, b] = o.between.map(readableEdge)
      if (a && b && a !== b) return `${a} to ${b.replace(/^./, (c) => c.toLowerCase())} fill`
      const zones = Object.keys(meta.outputs || {}).filter((k) => {
        const f = meta.outputs[k]
        if (!f || f.type !== 'fill' || (f.label && f.label !== k) || !Array.isArray(f.between) || f.between.length !== 2) return false
        const [x, y] = f.between.map(readableEdge)
        return !(x && y && x !== y)
      })
      return zones.length > 1 ? `Shaded zone ${zones.indexOf(key) + 1}` : 'Shaded zone'
    }
    if (coded(key)) return KIND_NAMES[o.type] || 'Line'
    return inWords(key)
  }
  function inWords(key) {
    const words = String(key).replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_\-]+/g, ' ').trim().toLowerCase()
    return words ? words.charAt(0).toUpperCase() + words.slice(1) : key
  }
  /** An edge's name when a member reads it as words (its label, a price series, a key of a real word), else null. */
  function readableEdge(k) {
    const o = meta.outputs && meta.outputs[k]
    if (o && o.label && o.label !== k) return o.label
    if (BUILTIN_NAMES[k]) return BUILTIN_NAMES[k]
    if (coded(k)) return null
    const words = inWords(k)
    return words.split(' ').some((w) => w.length >= 4) && !/^line$/i.test(words) ? words : null
  }
  function edgeName(k) {
    const o = meta.outputs && meta.outputs[k]
    if (o) return o.label && o.label !== k ? o.label : (coded(k) ? KIND_NAMES[o.type] || 'Line' : inWords(k))
    return BUILTIN_NAMES[k] || inWords(k)
  }
  function addOutput(key, o) {
    const label = o.label && o.label !== key ? o.label : unnamed(key, o)   // (the run reports an unnamed output by its key)
    const base = { key, label, ...(o.color ? { color: o.color } : {}), ...shiftOf(o), ...shownOf(o),
      // ⭐⭐ (2026-12-19, plan T3) its value tag on the price axis, where the script says (`axisLabel`, `pool` honours it)
      ...(typeof o.axisLabel === 'boolean' ? { lastValueVisible: o.axisLabel } : {}),
      // (2027-01-02) a scale of its own in the pane it is in (`placement.plotPlacement`)
      ...(o.ownScale ? { ownScale: o.ownScale } : {}),
      // (2027-01-01) its own pane is drawn on a logarithmic axis (`placement.resolvePlacement`)
      ...(o.logScale === true ? { logScale: true } : {}),
      // (2026-12-30) its latest value goes in the chart's header bar when it is saved (`conversationSave.headerPlots`)
      ...(o.header === true ? { header: true } : {}),
      // (2026-12-20, OUT-36) drawn only while its true/false setting is on: the chart's own setting test
      ...(typeof o.showWhen === 'string' && o.showWhen ? { hiddenWhen: { type: 'op', name: '!', args: [{ type: 'series', name: o.showWhen }] } } : {}) }
    // ⭐⭐ (2026-12-19, dev asks M035, M037) the names of its values ride the plot's legend block (`readout.chipsFrom` hands
    // them to the chip, `chipValueText` prints the name): on a line, a step, and a value the legend reads. The column and
    // the drawn line keep the number.
    const valueNames = (o.type === 'line' || !o.type || o.type === 'step' || (o.type === 'value' && o.legend === true)) ? outputNames(o.names) : null
    if (valueNames) base.legend = { ...(base.legend || {}), names: valueNames }
    if (o.type === 'histogram' || o.type === 'line' || !o.type) {
      // (2026-12-31, edit_followup-029) a histogram that names a width is drawn that wide
      // (`pointInkPrimitive.js`, a pasted Pine histogram's own); one that names none fills its bar, as before
      // (2026-12-07, visual plan step 3) the script's own width and dash style (`prelude.js` meta), else the defaults
      // (2026-12-13) `style: 'circles'`: the chart's glyph-less markers plot, Pine's plot.style_circles (a dot per bar)
      // (2026-12-16, K025) coloured bar by bar too: each dot is a point of the series and carries its own colour
      const circles = o.type !== 'histogram' && o.lineStyle === 'circles'
      const style = o.type === 'histogram' ? { style: 'histogram', ...(o.width ? { width: o.width, bars: 'width' } : {}),
        ...(Number.isFinite(o.base) ? { base: o.base } : {}) }
        : circles ? { style: 'markers', ...(o.width ? { width: o.width } : {}) }
          : { style: 'line', width: o.width || 2, ...(o.lineStyle && o.lineStyle !== 'circles' ? { lineStyle: o.lineStyle } : {}) }
      if (o.barColor === true) {
        plots.push({ ...base, ...style, ...packed(`${key}__color`) }, hidden(`${key}__color`, `${label} colour`))
      } else plots.push({ ...base, ...style })
    } else if (o.type === 'area' || o.type === 'step') {
      // (2026-12-07, visual plan step 3) a shaded area under the value, or a stepped line, as the formula lane draws them
      const step = { style: 'stepline', width: o.width || 2, ...(o.lineStyle ? { lineStyle: o.lineStyle } : {}) }
      if (o.type === 'area') plots.push({ ...base, style: 'area', ...(o.width ? { width: o.width } : {}) })
      // (2026-12-12) a step is a line drawn in steps, so it takes a colour by bar as a line does (a stop, a grade)
      else if (o.barColor === true) plots.push({ ...base, ...step, ...packed(`${key}__color`) }, hidden(`${key}__color`, `${label} colour`))
      else plots.push({ ...base, ...step })
    } else if (o.type === 'marker') {
      // ⭐⭐ a marker whose label shows another output's value (`text: '<key>'`, `plots[].marker.textFrom`)
      const from = typeof o.text === 'string' && Object.prototype.hasOwnProperty.call(meta.outputs, o.text) ? { textFrom: o.text } : {}
      // ⭐⭐ (2026-12-21, capability N535: a trade's result on its exit marker read "0", "0.17", "-0.54") a PERCENT output's
      // value is written as one (`markerPrimitive.percentText`): with its % sign, and with its + or - where the output is
      // a result (`format: 'signedPercent'`). An output only labelled as a percent counts (`withPercentOf`).
      const shown = from.textFrom ? withPercentOf(meta.outputs[o.text]) : null
      const textFormat = shown && shown.format === 'percent' ? { textFormat: shown.signed === true ? 'signedPct' : 'pct' } : {}
      // (2026-12-04, capability matrix B0060) the script's own shape, one the chart draws; else the arrow at the bar
      const shape = MARKER_SHAPES.includes(o.shape) ? { shape: o.shape } : {}
      // (2026-12-09, visual step 13) Pine's plotchar: the character as the marker's text, on a circle unless a shape is named
      // ⭐⭐ (2026-12-31, looked at on a real chart: "each premarket high as a dash" drew a red dot with a dash under it) A CHARACTER
      // OF AT MOST SIX LETTERS IS DRAWN ALONE, centred where the mark stands, as a pasted Pine `plotchar` is (`pineMarks.js`): 16 px
      // at the size a script does not name. Longer words, and a character beside another output's value, keep their shape
      // ⭐ (2027-01-01) six, not four: in one strip "SUN" and "HEAT" stood alone and "CLOUD" and "STORM" each over a dot
      const bare = typeof o.char === 'string' && o.char.trim() && !shape.shape && !from.textFrom && !Number.isFinite(o.px) && Array.from(o.char).length <= 6
      const char = bare ? { shape: 'circle', pine: 'tiny', char: o.char } : typeof o.char === 'string' && o.char ? { text: o.char.slice(0, 24), ...(shape.shape ? {} : { shape: 'circle' }) } : {}
      // (2026-12-16, capability K011: `text: 'CHoCH'` on a diamond drew the diamond alone) a marker's text that names no
      // output is the words themselves, written on every marker beside its own shape
      const words = !bare && !char.text && !from.textFrom && typeof o.text === 'string' && o.text.trim() ? { text: o.text.trim().slice(0, 24) } : {}
      // (2026-12-13, M3) a marker AT A VALUE (`position: 'value'`): it rides the bar as an event (the column is 1 where it
      // marks) and is drawn at its price (`marker.at`, the `<key>__at` column); `size` the chart's multiplier
      const at = o.position === 'value' ? { at: `${key}__at` } : {}
      // (2026-12-16) a signal that names no size and carries no text is drawn at the caller's size (`jsScriptAnswer.MARKER_SIZE`)
      const size = bare ? { size: Math.max(0.25, 0.5 * (Number.isFinite(o.size) ? o.size : 1)) } : Number.isFinite(o.size) ? { size: o.size, ...(Number.isFinite(o.px) ? {} : { sized: true }) }
        : Number.isFinite(marker.size) && !at.at && !char.text && !words.text && !from.textFrom ? { size: marker.size } : {}
      // ⭐ (2026-12-22) a ported Deepvue program's size in pixels (`prelude.js`, `m.px`): drawn at Deepvue's scale
      // (`markerPrimitive.dvSide`); a Pine or JavaScript size names a multiplier and never sets it
      const px = Number.isFinite(o.px) && o.px > 0 ? { px: o.px } : {}
      // (2026-12-15) a marker coloured bar by bar (`barColor: true`): its colour column, as a line's (`binder` colours each glyph)
      const byBar = o.barColor === true ? packed(`${key}__color`) : {}
      plots.push({ ...base, style: 'markers', ...byBar, marker: { ...edgeOr(marker, o.position), ...shape, ...char, ...words, ...from, ...textFormat, ...at, ...size, ...px } })
      if (at.at) plots.push(hidden(at.at, `${label} price`))
      if (o.barColor === true) plots.push(hidden(`${key}__color`, `${label} colour`))
    } else if (o.type === 'value') {
      // a value computed for a label or another output, never drawn itself
      // ⭐⭐ (2026-12-17, dev asks K011, K016, K017, K021, K023, K026: "the legend shows only the indicator's name") ...unless
      // it is one the member READS (`legend: true`): an indicator that only draws (levels, zones, a table) had no number
      // beside its name. It rides a series that draws nothing and frames nothing (`pool.seriesOptionsForPlot`,
      // `readingOnly`), and reads under its own name, so two of them are never two unnamed numbers in one row.
      if (o.legend === true) {
        const own = o.label && o.label !== key ? { label: String(o.label) } : {}
        plots.push({ ...base, style: 'line', readingOnly: true, lastValueVisible: false, legend: { decimals: 2, ...(base.legend || {}), ...own } })
      } else plots.push({ ...base, style: 'line', hidden: true })
    } else if (o.type === 'candles') {
      plots.push({ key, label, style: 'candles',
        ohlc: { open: `${key}__open`, high: `${key}__high`, low: `${key}__low` },
        ohlcColors: { body: o.hollow === true ? `${key}__body` : `${key}__color`, wick: `${key}__color`, border: `${key}__color` } },
      ...(o.hollow === true ? [hidden(`${key}__body`, `${label} body`)] : []),
      hidden(`${key}__open`, `${label} open`), hidden(`${key}__high`, `${label} high`), hidden(`${key}__low`, `${label} low`),
      hidden(`${key}__color`, `${label} colour`))
    } else if (o.type === 'fill') {
      // the band rides a HIDDEN plot holding its first edge (the hosted-fill path), to the second edge's column
      const [first, b] = Array.isArray(o.between) ? o.between : []
      const withKey = Object.prototype.hasOwnProperty.call(meta.outputs, b) ? b : `${key}__with`
      // ⭐⭐ (2026-12-16, K027) the band is drawn shifted as its first edge is (a lagging pair, a cloud ahead by a setting): its
      // own edge and its colours ride that shift (`binder` displaces a hosted fill by its hidden plot's own)
      const rides = Object.prototype.hasOwnProperty.call(meta.outputs, first) ? shiftOf(meta.outputs[first]) : {}
      plots.push({ ...hidden(key, label), ...rides, fill: { with: withKey, ...packed(`${key}__color`) } })
      if (withKey !== b) plots.push(hidden(withKey, `${label} edge`))
      plots.push(hidden(`${key}__color`, `${label} colour`))
    } else if (o.type === 'background') {
      plots.push(hidden(key, label))
      paints.push({ kind: 'bgcolor', title: label, ...packed(key) })
    } else if (o.type === 'barcolor') {
      // (2026-12-09, visual step 13) Pine's barcolor: the chart's own candles recoloured bar by bar
      plots.push(hidden(key, label))
      paints.push({ kind: 'barcolor', title: label, ...packed(key) })
    } else if (o.type === 'arrow') {
      // (2026-12-09, visual step 14) Pine's plotarrow: the value (hidden), an up arrow below the bar where it is above 0
      // and a down arrow above the bar where below, each long in proportion to |value| between minHeight and maxHeight
      const arrow = { of: key, min: Number.isFinite(o.minHeight) ? o.minHeight : 5, max: Number.isFinite(o.maxHeight) ? o.maxHeight : 100 }
      plots.push(hidden(key, label),
        { key: `${key}__up`, label: `${label} up`, color: o.colorUp || '#26A69A', style: 'markers',
          marker: { shape: 'arrowUp', position: 'belowBar', arrow } },
        { key: `${key}__down`, label: `${label} down`, color: o.colorDown || '#EF5350', style: 'markers',
          marker: { shape: 'arrowDown', position: 'aboveBar', arrow } })
    } else if (o.type === 'hline') {
      // (lane U) a price naming a declared input is a level the member sets: the stored plot reads it by reference
      // (`defSchema` levels substitution, re-applied per instance), so the guide moves with the setting
      const level = typeof o.price === 'string' && meta.inputs && Object.prototype.hasOwnProperty.call(meta.inputs, o.price)
        ? `$${o.price}` : o.price
      plots.push({ key, label, style: 'hlines', levels: [level], ...(o.color ? { color: o.color } : {}),
        ...(o.lineStyle ? { lineStyle: o.lineStyle } : {}) })
    } else {
      plots.push({ ...base, style: 'line', width: 2 })
    }
  }
}

/** The columns a script document's run fills: every plot that holds one (an `hlines` guide holds none). */
export function scriptColumnKeysOf(def) {
  if (def && Array.isArray(def.outputs)) return def.outputs.filter((o) => o && o.key).map((o) => o.key)
  return ((def && def.plots) || []).filter((p) => p && p.key && p.style !== 'hlines').map((p) => p.key)
}

function hashText(s) {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) }
  return (h >>> 0).toString(36)
}

/** The forming-bar sentence for these drawing ids. */
export function formingDrawingsSentence(ids) {
  const shown = ids.slice(0, 5).map((x) => `\`${x}\``).join(', ')
  return `${ids.length === 1 ? 'This drawing was' : `${ids.length} drawings were`} last drawn on the bar still forming `
    + `(${shown}${ids.length > 5 ? ', ...' : ''}); ${ids.length === 1 ? 'it' : 'they'} can move or disappear when that bar closes`
}

const KIND_WORDS = Object.freeze({ label: ['label', 'labels'], box: ['box', 'boxes'], line: ['line', 'lines'], table: ['table', 'tables'],
  linefill: ['fill between lines', 'fills between lines'], polyline: ['path', 'paths'] })
/** What the member reads when a run drew more of a kind than the chart keeps, or null: `dropped` is the run's own count by
 *  kind (`jsRun.js`), `kept` how many of each kind stay (`drawingBounds.json`). */
export function droppedDrawingsSentence(dropped, kept) {
  const parts = Object.keys(KIND_WORDS).filter((k) => dropped && Number.isFinite(dropped[k]) && dropped[k] > 0)
    .map((k) => `${dropped[k].toLocaleString('en-US')} older ${KIND_WORDS[k][dropped[k] === 1 ? 0 : 1]}`)
  if (!parts.length) return null
  const list = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`
  const one = parts.length === 1 && /^1 /.test(list)
  return `${list} ${one ? 'is' : 'are'} not drawn: the chart keeps this indicator's newest ${kept} of each kind`
}

/**
 * The run's drawings as the object lane's payload (`runtime/runtimeObjects.js::runtimeObjectsOf` reads it), or null when
 * the script drew nothing. `forming` (true / false / null): is the chart's newest bar still forming (null: not known,
 * read as forming, never as closed). `dropped`, `kept`: what the run says is missing (`droppedDrawingsSentence`).
 */
export function scriptObjectsPayload(drawings, { barCount, forming = null, dropped = null, kept = null } = {}) {
  const list = Array.isArray(drawings) ? drawings : []
  if (!list.length) return null
  const last = barCount - 1
  const live = []
  const formingIds = []
  for (const d of list) {
    const family = FAMILY[d && d.kind]
    if (!family) continue
    const rec = { id: `js:${d.id}`, family, props: { ...(d.props || {}) }, createdBar: d.born }
    if (family === 'table') rec.cells = (d.cells || []).map((c) => ({ row: c.row, col: c.col, props: { ...(c.props || {}) } }))
    // (2026-12-15) a linefill names its two lines by the ids they have in this payload
    if (family === 'linefill') { rec.props.line1 = { __ref: `js:${rec.props.line1}` }; rec.props.line2 = { __ref: `js:${rec.props.line2}` } }
    live.push(rec)
    if (forming !== false && d.at === last) formingIds.push(String(d.id))
  }
  if (!live.length) return null
  const missing = droppedDrawingsSentence(dropped, kept)
  const notes = formingIds.length || missing ? { ...(missing ? { [SCRIPT_DROPPED_NOTE_KEY]: missing } : {}),
    ...(formingIds.length ? { [SCRIPT_FORMING_NOTE_KEY]: formingDrawingsSentence(formingIds) } : {}) } : null
  return { live, withheld: {}, reason: null, status: 'ok', pineVersion: null, formingIds,
    // ⭐ (2026-12-12) text with no colour of its own is drawn readable, never in Pine's default (`objectTextContrast.js`)
    readableText: true,
    ...(notes ? { notes } : {}),
    // the binder's repaint signature: the drawings themselves, so a change at the same bar count still repaints
    stats: { nextId: hashText(JSON.stringify(list)) } }
}
