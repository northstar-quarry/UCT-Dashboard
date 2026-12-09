/**
 * HOW an output draws — as distinct from WHAT it computes and WHERE it goes.
 *
 * ⭐⭐ THIS FILE IS THE THIRD SIDE OF THE TRIANGLE. `nativeRegistry` owns
 * CALCULATION, `displayTarget.js` owns PLACEMENT, and this owns PRESENTATION.
 * The whole point is that changing this one changes neither of the others: an
 * RSI drawn as an area is the SAME RSI, computed once, placed where it already
 * was. If switching style ever recomputes, the seam has failed.
 *
 * ⭐ AND IT IS PER OUTPUT, NOT PER INDICATOR. That distinction is what MACD
 * forced: one instance, three outputs, and "the MACD line is a line, the signal
 * is dots, the histogram is a histogram" is not expressible by a single value.
 * RSI keeps working unchanged because the per-output map is an OVERRIDE over an
 * instance-level fallback, not a replacement for it.
 *
 * ⛔⛔ A USER STYLE IS NOT A DEFINITION STYLE, AND CONFLATING THEM WOULD HAVE
 * BEEN THE MISTAKE HERE. `defSchema.PLOT_STYLES` is the AUTHOR's vocabulary —
 * `line`, `stepline`, `histogram`, `area`, `baseline`, `hlines`, `markers`,
 * `band` — and it includes shapes no user picks (`hlines` is a guide; `band`
 * derives from other columns). The USER's vocabulary is the five below, and
 * `PLOT_STYLE_TO_DEF_STYLE` is the one place they meet. Two vocabularies, one
 * mapping, no renderer that has to know both.
 */

/** The default. Absent means this, and the setters delete rather than write it,
 *  so the default has exactly one representation on disk. */
export const DEFAULT_PLOT_STYLE = 'line'

/** Every style a USER can choose. A stored value outside this list is data that
 *  bypassed validation and reads as the fallback rather than as a guess — the
 *  same fail-safe direction `resolvePlacement` takes. */
export const PLOT_STYLES = Object.freeze([
  'line', 'histogram', 'dots', 'area', 'lastValueHorizontal',
  // ⭐ THE STYLE A PERIODIC OBSERVATION ACTUALLY WANTS, and it cost a vocabulary
  // entry rather than a renderer: `stepline` has been in the AUTHOR vocabulary and
  // in `pool.js` since before this project (`lineType: WithSteps`, poolKey 'line'),
  // so a survey that holds its reading until the next one can finally SAY so. It is
  // a re-shape of one column like every entry above it, not a fourth-field claim.
  'step',
  // ⭐⭐ RECOGNISED, MAPPED, AND NOT YET OFFERED (Phase A). `candles` is the
  // first style whose DATA SHAPE differs — every other entry above is a second
  // way to draw one column of numbers, and this one draws four. The engine can
  // carry it end to end; the member cannot choose it, because `availableStyles`
  // refuses it until a caller proves the SOURCE can mean it (see
  // `ohlcCapability`). Listing it here is what makes a stored value resolve
  // rather than silently read as `line`.
  'candles',
  // ⭐ 2026-10-01 — THE SECOND FOUR-FIELD STYLE: the traditional OHLC bar (High→Low
  // stem, open tick left, close tick right), drawn by the SAME LWC `BarSeries` the
  // primary chart's 'bars' chart type uses. Same capability rule as candles, one
  // shared list (`OHLC_PLOT_STYLES`) so the two can never be gated differently.
  'bars',
])

/** The styles that draw FOUR fields, not one column — offered only to a source
 *  `ohlcCapability` admits. ⛔ ONE LIST: every gate below reads this, so Candles and
 *  Bars cannot drift into being allowed in different places. */
export const OHLC_PLOT_STYLES = Object.freeze(['candles', 'bars'])

/** Does this user style draw an OHLC bar (candle or bar) rather than a column? */
export function isOhlcPlotStyle(style) {
  return OHLC_PLOT_STYLES.includes(style)
}

/** What the Plot Style control offers, with the words a user sees. */
export const PLOT_STYLE_CHOICES = Object.freeze([
  { value: 'line', label: 'Line' },
  { value: 'histogram', label: 'Histogram' },
  { value: 'dots', label: 'Dots' },
  { value: 'area', label: 'Area' },
  { value: 'step', label: 'Step line' },
  { value: 'lastValueHorizontal', label: 'Last value horizontal' },
  // ⚠️ APPENDED, NOT INSERTED. Every other entry is a way of drawing one column
  // and their order is the one members already read; candles are the odd one and
  // belong at the end. `availableStyles` still decides whether this is OFFERED —
  // a choice list is not a capability.
  { value: 'candles', label: 'Candles' },
  // ⚠️ THE MEMBER-FACING WORD IS "Bars" (owner ruling 2026-10-01) — not "OHLC Bars".
  { value: 'bars', label: 'Bars' },
])

/**
 * A user style → the DEFINITION style the renderer already knows how to draw.
 *
 * ⭐ THIS IS WHY HISTOGRAM, DOTS AND AREA COST ALMOST NOTHING. Every one of them
 * is a shape `seriesOptionsForPlot` has drawn since before this project: a
 * histogram is `poolKey 'histogram'`, dots are the `markers` style SAR has always
 * used (`lineWidth: 0` + point markers), area is `poolKey 'area'`. The work was
 * never a renderer — it was that nothing let a USER ask for one.
 *
 * ⚠️ `lastValueHorizontal` MAPS TO A LINE ON PURPOSE. It draws no history at all,
 * so the underlying series type is only a carrier for the price line that shows
 * the level — and a line series is the one that can be silenced with
 * `lineVisible: false` without losing its price lines (a histogram has no such
 * option). Mapping it to whatever the output happened to be would make the
 * carrier vary for no visible gain and break on histogram outputs.
 */
export const PLOT_STYLE_TO_DEF_STYLE = Object.freeze({
  line: 'line',
  histogram: 'histogram',
  dots: 'markers',
  area: 'area',
  step: 'stepline',
  lastValueHorizontal: 'line',
  // ⚠️ THE ONE ENTRY THAT IS NOT A RE-SHAPE OF A COLUMN. The author vocabulary
  // gains `candles` alongside the user one because `pool.poolKey` reads the
  // DEFINITION style, and there is no existing shape to borrow: a candlestick is
  // its own LWC series with its own data contract.
  candles: 'candles',
  // The author vocabulary's name for an OHLC bar. `ohlcBars`, not `bars`, so it can
  // never be confused with a histogram's `bar` geometry (`plots[].bar`).
  bars: 'ohlcBars',
})

/**
 * The DEFINITION styles a user may re-style at all.
 *
 * ⛔ `hlines` AND `band` ARE ABSENT, AND THAT IS THE CAPABILITY MODEL'S WHOLE
 * FIRST RULE: do not offer a dropdown that lies. A guide line is not an output a
 * reader switches to dots; a band's meaning depends on OTHER columns
 * (`plots[].edges`), so "draw it as a histogram" has no answer. `hlines` never
 * reaches this path anyway — `planBindings` walks `dataPlots` — so listing it
 * would be a rule about something that cannot happen.
 */
const RESTYLEABLE_DEF_STYLES = Object.freeze(
  new Set(['line', 'stepline', 'histogram', 'area', 'baseline', 'markers']),
)

/**
 * May a member restyle this output at all? `false` only when the definition says
 * `restyle: false` on the plot (UCT RS's dot plots, Phase 2a visual A6). Absent
 * means yes, so every definition that never heard of the field keeps its offer.
 */
export function isPlotRestyleable(plot) {
  return !!plot && typeof plot === 'object' && plot.restyle !== false
}

/**
 * ⛔ STYLES THAT DO NOT BELONG ON A SHARED PANE, and why capability depends on
 * PLACEMENT and not only on the output.
 *
 * The volume pane already draws a histogram from zero across its full width. A
 * second histogram in the same rectangle is two bar charts on two different
 * scales overlapping pixel for pixel — unreadable, and unreadable in a way the
 * user cannot diagnose. An area fill does the same thing more quietly: it
 * covers the volume bars it is drawn over.
 *
 * Line and Last Value Horizontal read fine over a histogram, which is why those
 * two are what POC C proved and what stays offered here.
 */
const SHARED_PANE_EXCLUDED = Object.freeze(new Set(['histogram', 'area']))

const isKnownStyle = (v) => typeof v === 'string' && PLOT_STYLES.includes(v)

/**
 * The styles this output may be offered, here.
 *
 * @param {object} plot   a resolved plot from the definition
 * @param {object} [ctx]  `{ target }` — where the indicator is drawing
 * @returns {string[]} possibly empty, which means "no control at all"
 */
export function availableStyles(plot, ctx) {
  const declared = plot && plot.style
  if (!declared || !RESTYLEABLE_DEF_STYLES.has(declared)) return []
  // ⭐ UCT RS PHASE 2a VISUAL (A6) — A PLOT MAY OPT OUT: `restyle: false`. A sparse
  // dot column (one value every few dozen bars) restyled as a line or an area draws
  // nothing, so offering it is the dropdown that lies, one plot at a time. The
  // definition says so at the plot (`defSchema` validates the field); this answers
  // "nothing to offer", so every Plot style surface drops the row by the same rule.
  if (!isPlotRestyleable(plot)) return []
  const shared = ctx && ctx.target === 'volume'
  // ⛔⛔ CANDLES ARE NEVER OFFERED WITHOUT A SOURCE THAT CAN MEAN THEM. Every
  // other style is a property of the OUTPUT — any column can be drawn as an area
  // — and this one is a property of what the output READS: four fields that
  // describe one auction period. A dropdown that offered it over an RSI, a
  // formula, or a breadth measure would be a dropdown that lies, which is the
  // rule `RESTYLEABLE_DEF_STYLES` already states one level up.
  //
  // ⚠️ ABSENT `ctx.ohlcCapable` MEANS NO. Phase A ships no caller that passes it,
  // so the member-facing list is byte-identical to before; Phase B passes the
  // answer `ohlcCapability.ohlcCapabilityOf` gives for this instance's source.
  const ohlc = !!(ctx && ctx.ohlcCapable)
  // ⭐⭐ THE SOURCE'S OWN ALLOW-LIST, INTERSECTED — NEVER UNIONED. `sourceCapability`
  // answers "what may this DATA mean"; the two rules above answer "what is readable
  // HERE". A style has to survive both, and intersection is the only combination that
  // cannot be widened by adding a rule — a union would let a permissive source
  // re-grant the histogram the volume pane just refused.
  //
  // ⚠️ ABSENT MEANS UNCONSTRAINED, not empty. Most call sites have never heard of a
  // source capability and must keep the list they always had; a caller that HAS the
  // answer narrows it. That is the same "absent means the old behaviour" shape
  // `ctx.ohlcCapable` already uses, pointed the other way because this one subtracts.
  const bySource = ctx && Array.isArray(ctx.allowedStyles) ? ctx.allowedStyles : null
  return PLOT_STYLES.filter((s) => {
    if (bySource && !bySource.includes(s)) return false
    if (isOhlcPlotStyle(s)) return ohlc
    return !(shared && SHARED_PANE_EXCLUDED.has(s))
  })
}

/**
 * The effective plot style for ONE output of one instance.
 *
 * ⛔⛔ THE FALLBACK CHAIN IS THE BACKWARD-COMPATIBILITY STORY, in this order:
 *
 *   1. `presentation.plots[plotKey].style` — this output, explicitly
 *   2. `presentation.plotStyle`            — the instance-level answer
 *   3. `plot.style`                        — what the DEFINITION ships
 *   4. `DEFAULT_PLOT_STYLE`                — a plot that declares nothing
 *
 * (2) is what keeps every RSI saved by POC D rendering exactly as it did: it
 * stored an instance-level `plotStyle` and there is no per-output entry to
 * outrank it. (3) is what keeps MACD's histogram a HISTOGRAM: an untouched
 * instance has no presentation at all, so each output falls through to its own
 * declared shape rather than to a single shared default. Collapsing (3) into a
 * flat `'line'` would have quietly redrawn every multi-output indicator on the
 * first load after this shipped.
 *
 * ⚠️ KEYED BY `plot.key`, WHICH IS THE STABLE OUTPUT IDENTITY. `plots[].key` is
 * the same string the compute columns, the binding keys (`instanceId::plotKey`),
 * the legend chips and the alert seam all use — `macd` / `signal` / `histogram`,
 * `k` / `d`, `williams_r`. NOT the array index (reordering outputs would
 * re-target every stored style) and NOT the display label (renaming or
 * translating one would lose it).
 */
export function resolvePlotStyle(instance, plot, ctx) {
  const pres = instance && instance.presentation
  const key = plot && plot.key

  let chosen = null
  // ⭐ A PLOT THAT OPTS OUT OF RESTYLING DRAWS AS DECLARED, whatever is stored. The
  // menu stops offering it (`availableStyles`), and the resolver honours the same
  // rule, so a style stored before the opt-out (or by an instance-level
  // `plotStyle`) cannot turn a dot column into an empty line.
  const optedOut = !isPlotRestyleable(plot)
  if (!optedOut && pres && pres.plots && typeof key === 'string' && key) {
    const perOutput = pres.plots[key] && pres.plots[key].style
    if (isKnownStyle(perOutput)) chosen = perOutput
  }
  if (!optedOut && !chosen && pres && isKnownStyle(pres.plotStyle)) chosen = pres.plotStyle

  // ⭐⭐ THE SOURCE'S DEFAULT OUTRANKS THE DEFINITION'S — BUT ONLY FOR A ROW THAT *IS*
  // THE SOURCE, and that condition is the whole reason this is safe. `dataSeries`
  // declares `style: 'line'` for EVERY source it has ever plotted: that string is a
  // placeholder, not an authored choice, so letting it win means a signed breadth
  // count and a weekly survey are drawn identically to a share price forever. An
  // AUTHORED definition is the opposite case — MACD's histogram is a histogram
  // because its author said so, and no source may repaint it.
  //
  // ⛔ SO THE CALLER PASSES THIS ONLY WHEN `def.passthrough === true`. That is the
  // same declared claim `ohlcCapability.outputIsSource` gates candles on — "this row
  // is the instrument, not a calculation over it" — and reusing it means there is ONE
  // answer to "is this row its source" rather than two that can disagree.
  //
  // ⚠️ IT SITS BELOW BOTH USER LEVELS ON PURPOSE. A member who chose Histogram keeps
  // Histogram; a default is what you get before you choose, never a correction of a
  // choice you already made.
  if (!optedOut && !chosen && ctx && isKnownStyle(ctx.sourceDefaultStyle)) {
    chosen = ctx.sourceDefaultStyle
  }

  if (!chosen) {
    const declared = plot && plot.style
    // The definition's vocabulary is the author's; map it back into the user's.
    for (const [userStyle, defStyle] of Object.entries(PLOT_STYLE_TO_DEF_STYLE)) {
      // `lastValueHorizontal` also maps to `'line'`, and a definition that ships a
      // line must resolve to `line` — so the first match wins and the LVH entry,
      // which comes later in the object, can never be reached from a declaration.
      if (defStyle === declared) { chosen = userStyle; break }
    }
  }
  if (!chosen) chosen = DEFAULT_PLOT_STYLE

  // ⛔⛔ CAPABILITY BINDS THE RENDERER, NOT JUST THE MENU — and this line is here
  // because leaving it out was VISIBLE. An RSI stored as `area` and then sent to
  // the Volume pane kept its stored style: the dropdown correctly stopped
  // OFFERING Area, and the chart drew it anyway, a full-height translucent fill
  // over the candles it was supposed to be read beside. A capability model that
  // only filters a `<select>` is a suggestion; one the resolver honours is a rule.
  //
  // ⚠️ THE STORED VALUE IS NOT REWRITTEN. Moving back to its own pane restores
  // Area, because the instance still says so — the clamp is a reading of the
  // state at a placement, not an edit of it. Same shape as `placement.position`
  // surviving a round trip through Volume.
  // ⭐ CAPABILITY IS THE CALLER'S TO SUPPLY, because only the caller knows it.
  // "Can this output be a candle?" is a question about the SOURCE — whether its
  // provider family means an auction period by its four fields — and this module
  // has never read a source. The binder resolves it once per binding and passes
  // the answer; absent, the clamp refuses candles, which is the fail-closed half
  // of the same rule.
  const allowed = availableStyles(plot, {
    target: instance && instance.placement && instance.placement.target,
    ohlcCapable: !!(ctx && ctx.ohlcCapable),
    // ⛔⛔ THE SOURCE ALLOW-LIST BINDS THE RESOLVER, NOT JUST THE MENU — the same
    // lesson the volume-pane clamp above already paid for. A NAAIM instance saved as
    // `candles` by an older build must come back as a LINE, and it must do so because
    // the RESOLVER refused it, not because a dropdown stopped listing it. Filtering a
    // `<select>` alone leaves the chart drawing the invalid style it was told to.
    //
    // ⚠️ AND THE STORED VALUE IS STILL NOT REWRITTEN. This is a reading of state at a
    // capability, not an edit of it — identical in shape to the placement clamp — so
    // nothing migrates, nothing is destroyed, and a source that later gains the
    // capability restores the member's choice untouched.
    allowedStyles: ctx && Array.isArray(ctx.allowedStyles) ? ctx.allowedStyles : null,
  })
  if (allowed.length && !allowed.includes(chosen)) return allowed[0]
  return chosen
}

/**
 * Does this style draw the HISTORY, or only the current value?
 *
 * ⭐ THE SERIES KEEPS ITS DATA EITHER WAY, and that is the load-bearing part.
 * "The historical line disappears" is a statement about INK, not about the
 * numbers: the crosshair still reads a value per bar, the legend still prints
 * `RSI(14) 56.53`, and nothing recomputes. Only `lineVisible` changes.
 */
export function drawsHistory(style) {
  return style !== 'lastValueHorizontal'
}

/**
 * Dot sizes, as a named vocabulary rather than a pixel box.
 *
 * ⭐ NOT THE LINE WIDTH, AND THAT IS DELIBERATE. `seriesOptionsForPlot` reads
 * `plot.width` as the dot RADIUS for a `markers` plot, so reusing the declared
 * line width would give RSI — which ships `width: 1` — a one-pixel dot: present
 * in the DOM, invisible on screen. A line's thickness and a dot's size are not
 * the same quantity and should not share a number.
 *
 * ⚠️ MEDIUM IS THE DEFAULT AND IS SMALLER THAN `DEFAULT_DOT_RADIUS` (3), which
 * SAR uses. SAR draws one dot per bar as its entire meaning; a re-styled
 * oscillator is competing with a pane full of other ink, and 2.5 is where a
 * 260-bar daily chart still reads as points rather than as a thick dotted line.
 */
export const DOT_SIZES = Object.freeze({ small: 1.5, medium: 2.5, large: 4 })
export const DEFAULT_DOT_SIZE = 'medium'

/**
 * ⭐ THE SAME THREE WORDS ON A GLYPH (Phase 2a, unit 2a-13 / 2a-15). A `markers`
 * plot WITH a `marker` block is not a point marker: lightweight-charts draws it
 * as a series-marker glyph whose pixel size is `calculateShapeHeight(barSpacing)
 * × marker.size`, double-clamped to 12..30 px (see `__tests__/markerPixels.test.js`,
 * the mirror). `pointMarkersRadius` never reaches it, so the radius table above
 * is the wrong quantity. For a glyph the word is a MULTIPLIER on the size its
 * author declared: `medium` IS the declared look (× 1), `small` and `large` step
 * away from it. The declared size is the author's, so Classic's gold dot at
 * Default is byte-for-byte what it was before a member ever touched the control.
 *
 * ⚠️ WHAT THE FLOOR AND CEILING DO TO IT, so nobody promises more than the
 * renderer draws. For UCT RS's gold dot (declared 1.6 since decision L1,
 * 2026-11-07; a circle, coefficient 0.8):
 *   · Default (× 1 → 1.6): 13 / 17 / 23 px at bar spacing ≤ 12 / 15 / 20+.
 *   · Large (× 1.4 → 2.24): 17 px at spacing ≤ 12, then 23 px — larger than
 *     Default up to the desktop daily zoom, and EQUAL to it from bar spacing 20,
 *     because 23 is the biggest circle LWC draws (`size()` clamps the multiplied
 *     height to 30, × 0.8 → 24, ceiled odd → 23).
 *   · Small (× 0.6 → 0.96): 9 / 11 / 13 / 21 px at spacing ≤ 12 / 15 / 20 / 30.
 */
export const DOT_GLYPH_SCALE = Object.freeze({ small: 0.6, medium: 1, large: 1.4 })

/** The `marker` block a glyph plot should draw at ONE dot-size word: the declared
 *  block with `size` multiplied by `DOT_GLYPH_SCALE[word]`. A block that declares
 *  no size is at LWC's multiplier 1, and scales from there. */
export function scaledMarker(marker, word) {
  const scale = DOT_GLYPH_SCALE[word]
  if (!marker || typeof marker !== 'object' || !Number.isFinite(scale)) return marker
  const declared = Number.isFinite(marker.size) ? marker.size : 1
  return { ...marker, size: declared * scale }
}
export const DOT_SIZE_CHOICES = Object.freeze([
  { value: 'small', label: 'Small' },
  { value: 'medium', label: 'Medium' },
  { value: 'large', label: 'Large' },
])

/** The dot size the member STORED for one output — per output over the instance
 *  level, the same shape as the style — as its name, or `null` when nothing is
 *  stored. ⭐ Distinct from `resolveDotSize`, which answers the default when nothing
 *  is: `presentedPlot` needs the difference, because an output DECLARED `markers`
 *  (SAR's radius 3, UCT RS's new-high dots at 2) keeps its declared radius until a
 *  member chooses one. */
export function storedDotSize(instance, plot) {
  const pres = instance && instance.presentation
  const key = plot && plot.key
  const read = (v) => (typeof v === 'string' && Object.prototype.hasOwnProperty.call(DOT_SIZES, v) ? v : null)
  const perOutput = pres && pres.plots && typeof key === 'string' && pres.plots[key]
    ? read(pres.plots[key].dotSize) : null
  if (perOutput) return perOutput
  return pres ? read(pres.dotSize) : null
}

/** The stored dot size for one output, with the same override→fallback shape as
 *  the style itself. */
export function resolveDotSize(instance, plot) {
  return storedDotSize(instance, plot) || DEFAULT_DOT_SIZE
}

/** The two colours a candlestick wears. ⚠️ KEYS, NOT VALUES — the DEFAULTS are
 *  the chart's own (`cs.candles`), because a secondary instrument drawn on
 *  somebody's chart should look like that chart's candles until they say
 *  otherwise. Hard-coding a pair here would be a second palette to keep in step
 *  with the theme that already exists. */
export const CANDLE_COLOR_KEYS = Object.freeze(['upColor', 'downColor'])

/**
 * The up/down colours for ONE candle output of one instance.
 *
 * ⭐ PER OUTPUT, OVER AN INSTANCE FALLBACK, OVER THE CHART — the same three-step
 * chain `resolvePlotStyle` and `resolveDotSize` already walk, so a member who has
 * never touched these stores nothing and inherits the chart.
 *
 * @param {object} fallback `{upColor, downColor}` — normally `cs.candles`
 */
export function resolveCandleColors(instance, plot, fallback) {
  const pres = instance && instance.presentation
  const key = plot && plot.key
  const ok = (v) => (typeof v === 'string' && v ? v : null)
  const perOutput = (pres && pres.plots && typeof key === 'string' && pres.plots[key]) || null
  const base = fallback && typeof fallback === 'object' ? fallback : {}
  return {
    upColor: (perOutput && ok(perOutput.upColor)) || (pres && ok(pres.upColor))
      || ok(base.upColor) || DEFAULT_CANDLE_UP,
    downColor: (perOutput && ok(perOutput.downColor)) || (pres && ok(pres.downColor))
      || ok(base.downColor) || DEFAULT_CANDLE_DOWN,
  }
}

/** The last resort, only when a chart supplies no palette at all — the same pair
 *  `chartDefaults.candles` ships, so the two cannot disagree on a fresh chart. */
export const DEFAULT_CANDLE_UP = '#2faf68'
export const DEFAULT_CANDLE_DOWN = '#df4646'

/**
 * The plot the RENDERER should draw — the definition's, restyled.
 *
 * ⭐ APPLIED IN `planBindings`, NOT AT BIND TIME, and that placement is the
 * reason style switching works at all. `poolKey(plot)` decides the SERIES TYPE,
 * and a LineSeries cannot become a HistogramSeries — the pool has to know the
 * type changed so it can retire the old series and make the right one. Doing
 * this later would leave the plan holding one type and the binder drawing
 * another.
 *
 * ⚠️ THE OBJECT IS RETURNED UNCHANGED WHEN NOTHING OVERRODE IT. Identity matters
 * downstream (`guideSignature`, plan diffing), and allocating a copy per plot per
 * sync to write the value that was already there is pure churn.
 */
export function presentedPlot(plot, instance, ctx) {
  if (!plot) return plot
  const style = resolvePlotStyle(instance, plot, ctx)
  const defStyle = PLOT_STYLE_TO_DEF_STYLE[style]
  const effective = defStyle || plot.style
  // ⭐ THE CHART'S OWN PALETTE TRAVELS IN, exactly as it does for candles. Without
  // it a signed histogram fell back to a CONSTANT green/red and stopped agreeing
  // with the member's chart theme — see `resolveSignColors`.
  const sign = effective === 'histogram'
    ? resolveSignColors(instance, plot, ctx && ctx.candles) : null
  const styleChanged = !!defStyle && defStyle !== plot.style
  const look = lineLookPatch(instance, effective, plot)
  const bar = effective === 'histogram' ? histogramBarOf(instance) : null
  // ⭐ AUDIT P0-5 (2026-10-13): `lastValueHorizontal` was offered and drew the whole
  // line, because nothing ever asked `drawsHistory`. It asks here, and the pool reads
  // the answer (`pool.seriesOptionsForPlot`, `levelOnly`): the series keeps every
  // value — crosshair and legend still read them — and only the ink becomes one level.
  const levelOnly = !drawsHistory(style)
  // ⚠️ BOTH QUESTIONS BEFORE THE EARLY RETURN. This read `if (defStyle === plot.style)
  // return plot`, which is correct for style alone and wrong the moment a SECOND
  // property is resolved here: a member turning sign colours on for an output that
  // was ALREADY a histogram would have been handed back the untouched plot and seen
  // nothing happen.
  // ⭐ A DOT'S SIZE IS A PRESENTATION TOO (2026-11-06, UCT RS unit 6). This returned
  // the plot untouched when a member had stored ONLY `presentation.dotSize` on an
  // output DECLARED `markers` — nothing else had changed, so "Dot size" did nothing
  // for SAR or for the RS new-high dots. A STORED size is a change; the declared
  // radius stands until one is.
  const dotSized = effective === 'markers' && !styleChanged && storedDotSize(instance, plot) !== null
  // ⭐ visual step 8 — ONE OUTPUT's own opacity (`presentation.plots[key].opacity`), any shape
  const ownAlpha = plotOpacityOverride(instance, plot)
  // ⭐ visual step 9 — ONE marker output's own glyph and location (`presentation.plots[key]
  // .markerShape` / `.markerPosition`), over what its author declared
  const ownMark = effective === 'markers' && !styleChanged ? plotMarkerOverride(instance, plot) : null
  // ⭐ visual step 10 — ONE output's own colour, for an output whose colour no setting owns
  // (a style preset applied in the settings panel writes it; a setting-owned colour is written
  // to its setting instead, `instanceStylePreset.js`)
  const ownColor = plotColorOverride(instance, plot)
  // ⭐ visual step 11 — ONE output's own decimals: the axis / crosshair (`precision`) and its chip
  const ownPrecision = plotPrecisionOverride(instance, plot)
  // ⭐ visual step 12 — ONE output's value format (price / volume K-M-B / percent): axis, crosshair, chip
  const ownFormat = plotValueFormatOverride(instance, plot)
  // ⭐ visual step 15 — the neon Look's glow (drawn under the line, never a value)
  const ownGlow = plotGlowByMember(instance, plot)
  // ⭐ visual step 17 — per-bar colours off (one colour) and a member's gradient fill
  const oneColour = plotPerBarColorOff(instance, plot)
  // ⭐ visual step 19 — the output's price line (track price)
  const ownPriceLine = plotPriceLineOverride(instance, plot)
  const ownGradient = plotFillGradientOverride(instance, plot)
  if (!styleChanged && !sign && !look && !bar && !levelOnly && !dotSized && ownAlpha === null && !ownMark
    && ownColor === null && ownPrecision === null && ownFormat === null && !ownGlow
    && !oneColour && !ownGradient && !ownPriceLine) return plot
  const next = { ...plot }
  if (ownAlpha !== null) next.opacity = ownAlpha
  if (ownColor !== null) next.color = ownColor
  if (ownPrecision !== null) {
    next.precision = ownPrecision
    next.legend = { ...(plot.legend && typeof plot.legend === 'object' ? plot.legend : {}), decimals: ownPrecision }
  }
  if (ownGlow) next.glow = true
  if (oneColour) delete next.colorMode
  if (ownPriceLine) next.priceLine = ownPriceLine
  if (ownGradient) next.fill = { ...plot.fill, gradient: ownGradient }
  if (ownFormat !== null) {
    next.valueFormat = ownFormat
    const lg = { ...(next.legend && typeof next.legend === 'object' ? next.legend : {}) }
    delete lg.compact
    delete lg.percent
    if (ownFormat === 'volume') lg.compact = true
    if (ownFormat === 'percent') lg.percent = true
    // an output with no chip keeps none (`legend` absent means "no chip")
    if (next.legend && typeof next.legend === 'object') next.legend = lg
  }
  // ⭐ A SIDE-BY-SIDE PARTICIPANT TAGS ITS OWN LATEST VALUE ON THE AXIS (owner,
  // 2026-09-30). In a COT pane the guests would otherwise defer to the host and the
  // scale would show Commercials alone; each of the three reads its own net
  // contracts there. A plot-level answer outranks placement's (`pool.seriesOptionsForPlot`).
  if (bar) { next.bar = bar; next.lastValueVisible = true }
  if (styleChanged) next.style = defStyle
  if (levelOnly) next.levelOnly = true
  if (look) Object.assign(next, look)
  // Dots carry their size in `width`, because that is the field the `markers`
  // branch of `seriesOptionsForPlot` already reads as the point radius.
  // ⛔ ONLY when the member restyled the output to dots or stored a size. A plot
  // declared `markers` that reaches here for another reason (a `renderLook`, say)
  // keeps the radius its author declared — this used to hand SAR 2.5 for 3.
  //
  // ⭐ A GLYPH IS THE OTHER RENDERER (2a-13). A `markers` plot WITH a `marker`
  // block is drawn by the series-marker lane, which reads `marker.size` and never
  // `width` (the pool draws no point marker under a glyph), so a stored word
  // scales the DECLARED glyph size (`scaledMarker`) and leaves `width` alone —
  // this is where Stress's `dotSize: {dotNHbeforePx: 'large'}` became pixels,
  // having been stored and detected but visually inert at 2a-14.
  if (defStyle === 'markers' && (styleChanged || dotSized)) {
    if (dotSized && plot.marker && typeof plot.marker === 'object') {
      next.marker = scaledMarker(plot.marker, resolveDotSize(instance, plot))
    } else {
      next.width = DOT_SIZES[resolveDotSize(instance, plot)]
    }
  }
  if (ownMark && next.marker && typeof next.marker === 'object') next.marker = { ...next.marker, ...ownMark }
  if (sign) {
    next.colorMode = 'sign'
    next.colorUp = sign.up
    next.colorDown = sign.down
  }
  return next
}

/**
 * An instance's column geometry for a histogram — `{width, offset}` as fractions of
 * the bar slot — or null.
 *
 * ⭐ HOW SEVERAL HISTOGRAMS SHARE ONE PANE READABLY. A COT dataset draws its three
 * participants in one pane; three full-width histograms there would paint over one
 * another. Each participant instead carries `presentation.bar`, and the pool draws it
 * with the column series (`pool.poolKey` → `columns`), narrowed and offset so the
 * three stand side by side from the same zero line. Absent — every other histogram —
 * nothing changes.
 *
 * ⛔ VALIDATED HERE, not trusted: a width outside (0, 1] or an offset that would push
 * a column out of its own slot is no geometry at all.
 */
// ⚠️ ONE FROZEN ANSWER PER STORED `bar`, so a re-sync hands the plan the same object
// rather than a fresh copy that reads as a change (the same reason `presentedPlot`
// returns the plot unchanged when nothing overrode it).
const _barOf = new WeakMap()

export function histogramBarOf(instance) {
  const b = instance && instance.presentation && instance.presentation.bar
  if (!b || typeof b !== 'object') return null
  if (_barOf.has(b)) return _barOf.get(b)
  const width = Number(b.width)
  const offset = Number(b.offset || 0)
  const ok = width > 0 && width <= 1 && Number.isFinite(offset)
    && Math.abs(offset) + width / 2 <= 0.5 + 1e-9
  const out = ok ? Object.freeze({ width, offset }) : null
  _barOf.set(b, out)
  return out
}

/** The line widths and line styles a member may choose (Line width / Line style).
 *  ⭐ THE SAME VOCABULARY `cs.overlays` HAS ALWAYS STORED (`indicatorRegistry`'s
 *  `LINE_WIDTHS` / `LINE_STYLES`), so an adopted average keeps its exact value and
 *  there is one enum, not two. */
export const LINE_WIDTH_CHOICES = Object.freeze([1, 2, 3, 4])
export const LINE_STYLE_CHOICES = Object.freeze(['solid', 'dashed', 'dotted'])
export const DEFAULT_LINE_WIDTH_CHOICE = 1
export const DEFAULT_LINE_STYLE_CHOICE = 'solid'

/** The line style a member stored for ONE output (`presentation.plots[key].lineStyle`),
 *  or `null` when they stored none (the output draws as its author declared). */
export function plotLineStyleOverride(instance, plot) {
  const pres = instance && instance.presentation
  const key = plot && plot.key
  if (!pres || !pres.plots || typeof key !== 'string' || !key) return null
  const entry = pres.plots[key]
  const v = entry && entry.lineStyle
  return LINE_STYLE_CHOICES.includes(v) ? v : null
}

/** Does ONE output offer its own Line style control? Only an output whose line style
 *  nothing else already owns: a setting (`$refs.lineStyle`), a setting-chosen arm
 *  (`lineStyleWhen`), or the instance-level Line style a definition declares
 *  (`meta.appearance`) would be a second authority over the one stroke. */
/** The glyphs and locations a member may choose for one marker output: the renderer's own
 *  (`styleCapabilities.json`, held equal to `defSchema.MARKER_SHAPES` by its tests). */
export const MARKER_SHAPE_CHOICES = Object.freeze(['circle', 'square', 'arrowUp', 'arrowDown', 'triangleUp', 'triangleDown', 'diamond', 'cross', 'xcross', 'flag', 'labelUp', 'labelDown'])
export const MARKER_POSITION_CHOICES = Object.freeze(['aboveBar', 'belowBar', 'inBar'])

/** Does ONE output carry a glyph the member can restyle? */
export function plotMarkerEditable(def, plot) {
  return !!(plot && typeof plot.key === 'string' && plot.key && plot.marker && typeof plot.marker === 'object'
    && typeof plot.marker.shape === 'string')
}

/** A member's marker text: a non-empty string of at most 24 characters (the schema's cap). */
export function isMarkerText(v) {
  return typeof v === 'string' && v.length > 0 && v.length <= 24
}

/** The glyph / location a member stored for ONE marker output, as a `marker` patch, or `null`. */
export function plotMarkerOverride(instance, plot) {
  if (!plotMarkerEditable(null, plot)) return null
  const pres = instance && instance.presentation
  const e = pres && pres.plots && pres.plots[plot.key]
  if (!e || typeof e !== 'object') return null
  const out = {}
  if (MARKER_SHAPE_CHOICES.includes(e.markerShape)) out.shape = e.markerShape
  if (MARKER_POSITION_CHOICES.includes(e.markerPosition)) out.position = e.markerPosition
  // ⭐ visual step 13 — the marker's own text (plotshape / plotchar `text`), at most 24 characters
  if (isMarkerText(e.markerText)) out.text = e.markerText
  return Object.keys(out).length ? out : null
}

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/
/** Is `v` a colour one output may store as its own (`#rrggbb` / `#rrggbbaa`)? */
export const isPlotColor = (v) => typeof v === 'string' && HEX_COLOR_RE.test(v)

/** Does ONE output's colour belong to no setting (so the member's choice is stored per output)? */
export function plotColorEditable(def, plot) {
  if (!plot || typeof plot.key !== 'string' || !plot.key) return false
  if (plot.$refs && plot.$refs.color) return false
  return !(typeof plot.color === 'string' && plot.color.startsWith('$'))
}

/** The colour a member stored for ONE output, or `null`. */
export function plotColorOverride(instance, plot) {
  if (!plotColorEditable(null, plot)) return null
  const pres = instance && instance.presentation
  const e = pres && pres.plots && pres.plots[plot.key]
  return e && isPlotColor(e.color) ? e.color : null
}

/** The decimals a member may choose for one output. */
export const PLOT_PRECISION_CHOICES = Object.freeze([0, 1, 2, 3, 4, 5, 6, 8])

const entryFor = (instance, plot) => {
  const pres = instance && instance.presentation
  const key = plot && plot.key
  if (!pres || !pres.plots || typeof key !== 'string' || !key) return null
  const e = pres.plots[key]
  return e && typeof e === 'object' ? e : null
}

/** The decimals a member stored for ONE output, or `null`. */
export function plotPrecisionOverride(instance, plot) {
  const e = entryFor(instance, plot)
  return e && PLOT_PRECISION_CHOICES.includes(e.precision) ? e.precision : null
}

/** The value formats a member may choose for one output: as a price (decimals), as a volume
 *  (K / M / B) or as a percent (`12.30%`). */
export const PLOT_VALUE_FORMAT_CHOICES = Object.freeze(['price', 'volume', 'percent'])

/** The value format a member stored for ONE output, or `null` (as the definition draws it). */
export function plotValueFormatOverride(instance, plot) {
  const e = entryFor(instance, plot)
  return e && PLOT_VALUE_FORMAT_CHOICES.includes(e.valueFormat) ? e.valueFormat : null
}

/** Does ONE output glow (`presentation.plots[key].glow`, written by the neon Look only)? */
export function plotGlowByMember(instance, plot) {
  const e = entryFor(instance, plot)
  return !!(e && e.glow === true)
}

/** ⭐ visual step 19 — PRICE LINE (TradingView's "track price"): ONE output's last value drawn as a
 *  horizontal line across the pane, in its own colour (absent ⇒ the output's) and style. */
export const PRICE_LINE_STYLE_CHOICES = Object.freeze(['solid', 'dotted', 'dashed'])

/** The price line a member turned on for ONE output — `{color: string|null, style}` — or `null` (off). */
export function plotPriceLineOverride(instance, plot) {
  const e = entryFor(instance, plot)
  if (!e || e.priceLine !== true) return null
  return {
    color: isPlotColor(e.priceLineColor) ? e.priceLineColor : null,
    style: PRICE_LINE_STYLE_CHOICES.includes(e.priceLineStyle) ? e.priceLineStyle : 'dotted',
  }
}

/** ⭐ visual step 17 — does ONE output colour itself bar by bar (a colour column: Pine's
 *  per-bar `color =`, a palette, a gradient, a run-computed colour)? Then a member may turn the
 *  per-bar colours off and draw it in its one colour. */
export function plotPerBarColorEditable(def, plot) {
  return !!(plot && typeof plot.key === 'string' && plot.key && typeof plot.colorMode === 'string'
    && plot.colorMode.startsWith('column:'))
}

/** Did the member turn ONE output's per-bar colours off (`presentation.plots[key].perBarColor === false`)? */
export function plotPerBarColorOff(instance, plot) {
  if (!plotPerBarColorEditable(null, plot)) return false
  const e = entryFor(instance, plot)
  return !!(e && e.perBarColor === false)
}

/** ⭐ visual step 17 — does ONE output fill to another with ONE static colour (so a member may
 *  turn it into a vertical gradient, top colour to bottom colour)? A band coloured bar by bar,
 *  or one its author already drew as a gradient, keeps its own. */
export function plotFillGradientEditable(def, plot) {
  const f = plot && plot.fill
  return !!(plot && typeof plot.key === 'string' && plot.key && f && typeof f === 'object'
    && typeof f.with === 'string' && f.with && f.with !== plot.key
    && typeof f.colorMode !== 'string' && f.gradient === undefined)
}

/** Is `v` a member's gradient fill: `{top, bottom}`, two `#rrggbb` / `#rrggbbaa` colours? */
export function isFillGradientChoice(v) {
  return !!(v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 2
    && isPlotColor(v.top) && isPlotColor(v.bottom))
}

/** The gradient a member stored for ONE output's fill, as the fill primitive reads it
 *  (`{auto: true, topColor, bottomColor}`: top colour at the band's highest edge in view of
 *  its data, bottom colour at its lowest), or `null` (the band as its author drew it). */
export function plotFillGradientOverride(instance, plot) {
  if (!plotFillGradientEditable(null, plot)) return null
  const e = entryFor(instance, plot)
  const g = e && e.fillGradient
  return isFillGradientChoice(g) ? { auto: true, topColor: g.top, bottomColor: g.bottom } : null
}

/** ⭐ visual step 17 — a script's `bgcolor` / `barcolor` paints, per instance
 *  (`presentation.paints[kind] = {hidden?: true, opacity?: n}`). */
export const PAINT_LOOK_KINDS = Object.freeze(['bgcolor', 'barcolor'])
export const PAINT_OPACITY_CHOICES = Object.freeze([0.75, 0.5, 0.25])

/** The member's look for one paint kind of an instance — `{hidden, opacity}` — or `null`
 *  (drawn exactly as the script paints it). */
export function paintLookOf(instance, kind) {
  if (!PAINT_LOOK_KINDS.includes(kind)) return null
  const pres = instance && instance.presentation
  const e = pres && pres.paints && pres.paints[kind]
  if (!e || typeof e !== 'object') return null
  const hidden = e.hidden === true
  const opacity = PAINT_OPACITY_CHOICES.includes(e.opacity) ? e.opacity : null
  return hidden || opacity !== null ? { hidden, opacity } : null
}

/** Did the member hide ONE output (`presentation.plots[key].hidden`)? Its column still
 *  computes (alerts, scans and the other outputs read it); only its ink is not planned. */
export function plotHiddenByMember(instance, plot) {
  const e = entryFor(instance, plot)
  return !!(e && e.hidden === true)
}

/** The opacities a member may choose for one output (a multiplier on its colour). */
export const PLOT_OPACITY_CHOICES = Object.freeze([1, 0.75, 0.5, 0.25])

const plotEntryOf = (instance, plot) => {
  const pres = instance && instance.presentation
  const key = plot && plot.key
  if (!pres || !pres.plots || typeof key !== 'string' || !key) return null
  const e = pres.plots[key]
  return e && typeof e === 'object' ? e : null
}

/** The line width a member stored for ONE output, or `null`. */
export function plotLineWidthOverride(instance, plot) {
  const e = plotEntryOf(instance, plot)
  const w = e ? Number(e.lineWidth) : NaN
  return LINE_WIDTH_CHOICES.includes(w) ? w : null
}

/** The opacity a member stored for ONE output, or `null`. */
export function plotOpacityOverride(instance, plot) {
  const e = plotEntryOf(instance, plot)
  const o = e ? e.opacity : undefined
  return PLOT_OPACITY_CHOICES.includes(o) ? o : null
}

/** Does ONE output offer its own Line width? Not where a setting already owns the width
 *  (`$refs.width`, a `$` reference) or the definition declares an instance-level Line width. */
/** Does ONE output offer its own Opacity? Every output, except of a definition that declares
 *  its own instance-level appearance (the Moving Average's Line style / width panel). */
export function plotOpacityEditable(def, plot) {
  if (!plot || typeof plot.key !== 'string' || !plot.key) return false
  return !(def && def.meta && Array.isArray(def.meta.appearance) && def.meta.appearance.length)
}

export function plotLineWidthEditable(def, plot) {
  if (!plot || typeof plot.key !== 'string' || !plot.key) return false
  if (plot.$refs && plot.$refs.width) return false
  if (typeof plot.width === 'string' && plot.width.startsWith('$')) return false
  const app = def && def.meta && Array.isArray(def.meta.appearance) ? def.meta.appearance : []
  return !app.includes('lineWidth')
}

export function plotLineStyleEditable(def, plot) {
  if (!plot || typeof plot.key !== 'string' || !plot.key) return false
  if (plot.$refs && plot.$refs.lineStyle) return false
  if (typeof plot.lineStyle === 'string' && plot.lineStyle.startsWith('$')) return false
  if (Array.isArray(plot.lineStyleWhen) && plot.lineStyleWhen.length) return false
  const app = def && def.meta && Array.isArray(def.meta.appearance) ? def.meta.appearance : []
  return !app.includes('lineStyle')
}

/**
 * The stroke a LINE-SHAPED output wears — as distinct from its GEOMETRY.
 *
 * ⛔⛔ LINE STYLE IS NOT PLOT STYLE. `presentation.plotStyle` (Line / Step) decides
 * the geometry — `lineType` Simple vs WithSteps — and is resolved above by
 * `resolvePlotStyle`. `presentation.lineStyle` (Solid / Dashed / Dotted) and
 * `presentation.lineWidth` decide the STROKE drawn along whichever geometry that
 * is. A dashed step line is both, and neither field can express the other.
 *
 * ⭐ AND THE RENDER LOOK, WHICH IS NEVER STORED. `instance.renderLook` is stamped
 * onto an in-memory copy by the chart surface (`StockChart`) for the facts only
 * the SURFACE knows: whether its averages draw as smooth curves (the bold Model
 * Book look `/charts` uses), whether they may stretch the candles' axis
 * (`fitPriceToCandles`), and whether the MA value tags are on (`showMaLabels`).
 * Those are exactly the facts the `cs.overlays` renderer read from its props, so an
 * adopted average draws the way it always drew. Nothing here writes it back.
 *
 * Returns `null` when nothing applies, so the common case allocates nothing.
 */
export function lineLookPatch(instance, effectiveStyle, plot) {
  const pres = instance && instance.presentation
  const look = instance && instance.renderLook
  if (!pres && !look) return null
  const lineish = effectiveStyle === 'line' || effectiveStyle === 'stepline'
  let out = null
  const put = (k, v) => { out = out || {}; out[k] = v }
  if (lineish && pres) {
    const w = Number(pres.lineWidth)
    if (LINE_WIDTH_CHOICES.includes(w)) put('width', w)
    if (LINE_STYLE_CHOICES.includes(pres.lineStyle)) put('lineStyle', pres.lineStyle)
    // ⭐ visual step 7 — ONE OUTPUT's own line style (the settings panel's per-output
    // "Line style", `setInstancePlotLineStyle`), over the instance-level answer: the
    // per-output-over-instance chain `resolvePlotStyle` and `resolveDotSize` walk.
    const own = plotLineStyleOverride(instance, plot)
    if (own) put('lineStyle', own)
    // ⭐ visual step 8 — and its own width, over the instance-level one
    const ownW = plotLineWidthOverride(instance, plot)
    if (ownW !== null) put('width', ownW)
  }
  if (look && typeof look === 'object') {
    // ⛔ CURVES ARE A LINE'S, NEVER A STEP'S. A step drawn with `Curved` would stop
    // being a step, and the member chose Step on purpose.
    if (look.curved === true && effectiveStyle === 'line') put('lineType', 'curved')
    if (look.autoscale === 'default' || look.autoscale === 'exclude') put('autoscale', look.autoscale)
    if (typeof look.lastValue === 'boolean') put('lastValueVisible', look.lastValue)
  }
  return out
}

/** The two colours ONE output's sign-coloured histogram wears, or `null`.
 *
 * ⭐⭐ THIS IS THE WHOLE "SIGNED HISTOGRAM" CAPABILITY, AND IT IS A RESOLVER RATHER
 * THAN A RENDERER CHANGE. `colorMode: 'sign'` already works end to end — `pool.js`
 * `signColorsForPlot` reads it, `binder.js` `toPoints` emits a per-point `color`,
 * and a histogram already grows from a zero base (`histogramBaseline`). What did
 * not exist was a way for anything but a DEFINITION to ask for it: MACD declares
 * `colorMode: 'sign'` in `nativeRegistry`, and a member's own histogram — or a
 * `dataSeries` pointed at a signed measure like Net New High-Low — had no door.
 * `presentedPlot` stamping the same three fields a definition would have declared
 * IS that door, so nothing downstream learns a new concept.
 *
 * ⛔ HISTOGRAM ONLY, enforced by the caller. A line has no per-point colour to
 * vary, and a candle's colour is LWC's own up/down decision from open vs close —
 * `binder.toOhlcPoints` says exactly that and refuses sign colours there.
 *
 * ⛔ AND NO TICKER, NO METRIC, NO FAMILY BRANCH. A series is signed because its
 * VALUES cross zero — a property of the data, and of what the catalogue says about
 * it (`breadth_metrics.DOMAIN_SIGNED`) — never of a symbol string. The rendering
 * layer must not learn that `NETHL` is special.
 *
 * ⚠️ Per output, over an instance fallback — the same chain `resolvePlotStyle`,
 * `resolveDotSize` and `resolveCandleColors` already walk.
 */
export function resolveSignColors(instance, plot, fallback) {
  const pres = instance && instance.presentation
  if (!pres) return null
  const key = plot && plot.key
  const perOutput = (pres.plots && typeof key === 'string' && pres.plots[key]) || null
  const on = (perOutput && perOutput.signColors !== undefined)
    ? perOutput.signColors : pres.signColors
  if (!on) return null
  const ok = (v) => (typeof v === 'string' && v ? v : null)
  const base = fallback && typeof fallback === 'object' ? fallback : {}
  // ⚰️⚰️ THE INSTANCE LEVEL READ `colorUp`/`colorDown` AND NOTHING EVER WROTE
  // THEM. Those two names belong to a PLOT — `nativeRegistry` declares MACD's
  // histogram with them and `defSchema` validates them there — so at the instance
  // level they were a vocabulary with no door: a member had no way to choose the
  // two colours of a signed histogram at all.
  //
  // ⭐ SO THE INSTANCE LEVEL USES THE PAIR THAT ALREADY HAS ONE. `upColor` /
  // `downColor` is what `setInstanceCandleColor` writes, and reusing it means an
  // instance has ONE up/down colour pair whether it paints candles or signed
  // bars — which is the same sentence `DEFAULT_SIGN_UP` has always made.
  //
  // ⛔ AND THE ORDER PUTS THE DEFINITION ABOVE THE THEME, DELIBERATELY. MACD
  // DECLARES its two colours; a theme must not repaint an indicator whose author
  // chose them. A `dataSeries` pointed at a signed breadth measure declares
  // nothing, so it falls through to the chart's candle palette and follows every
  // UCT Chart Theme — which is the whole point.
  //
  // ⚠️ PROVENANCE IS ABSENCE, and that is this codebase's existing convention
  // rather than a new one: `setInstanceCandleColor` DELETES the key when the
  // member picks the chart's own colour, so "theme-derived" is "nothing stored"
  // and a theme switch re-derives it with no migration and no stale hex.
  const up = (perOutput && ok(perOutput.upColor)) || ok(pres.upColor)
    || ok(plot && plot.colorUp) || ok(base.upColor) || DEFAULT_SIGN_UP
  const down = (perOutput && ok(perOutput.downColor)) || ok(pres.downColor)
    || ok(plot && plot.colorDown) || ok(base.downColor) || DEFAULT_SIGN_DOWN
  return { up, down }
}

/** ⚠️ THE CHART'S ONE GREEN AND ONE RED, not a third palette — the same pair as
 *  `DEFAULT_CANDLE_UP`/`DOWN`, so a signed histogram and a candle agree about what
 *  "up" looks like on one screen. */
export const DEFAULT_SIGN_UP = DEFAULT_CANDLE_UP
export const DEFAULT_SIGN_DOWN = DEFAULT_CANDLE_DOWN

/**
 * Where a histogram's bars grow FROM, and an area fills TO.
 *
 * ⛔ NEVER INFERRED FROM THE VISIBLE MINIMUM. A baseline that moves with the
 * viewport is a chart that redraws its own meaning when you scroll. The answer
 * comes from metadata, in one order:
 *
 *   1. `plot.base` — an author who said so outright
 *   2. the definition's fixed `placement.scale.min` — RSI's bars grow from 0,
 *      Williams %R's from -100, because that IS the floor of their ladder
 *   3. zero — MACD, and every signed oscillator whose meaning is "above or
 *      below zero". Also lightweight-charts' own default, so a dynamic
 *      indicator's histogram is unchanged by this function existing.
 */
export function histogramBaseline(plot, scaleDomain) {
  if (plot && Number.isFinite(plot.base)) return plot.base
  if (scaleDomain && Number.isFinite(scaleDomain.min)) return scaleDomain.min
  return 0
}

/**
 * Definition INPUTS that the current styles make meaningless.
 *
 * ⭐ DERIVED FROM `plot.$refs`, NOT FROM THE INPUT'S NAME. A definition declares
 * which input drives which plot FIELD — `{ color: 'rsiColor', width: 'lineWidth',
 * lineStyle: 'vwapStyle' }` — so "is this control relevant" is answerable from
 * metadata rather than from guessing that a key called `lineWidth` is about
 * lines. A name heuristic would have been right today and wrong the first time a
 * definition named an input something else.
 *
 * ⛔ A `width` REF IS IRRELEVANT UNDER DOTS TOO, even though a dot has a size:
 * `presentedPlot` OVERRIDES `width` with the chosen dot size, so the declared
 * control would be a box whose value is ignored. The Dot size control replaces
 * it rather than fighting it.
 *
 * ⚠️ AN INPUT SHARED BY TWO OUTPUTS SURVIVES IF EITHER STILL USES IT. Hiding a
 * control because ONE of the plots it feeds stopped caring would silently strip
 * the user's only way to set it for the other.
 */
export function styleIrrelevantInputs(def, instance) {
  const hide = new Set()
  const keep = new Set()
  for (const plot of (def && Array.isArray(def.plots) ? def.plots : [])) {
    const refs = plot && plot.$refs
    if (!refs) continue
    if (refs.color) keep.add(refs.color)
    const style = resolvePlotStyle(instance, plot)
    // A line, an area and a last-value level are all DRAWN WITH A STROKE, so
    // width and dash pattern still mean something. A histogram and a dot are not.
    const stroked = style === 'line' || style === 'area' || style === 'lastValueHorizontal'
    for (const field of ['width', 'lineStyle']) {
      const key = refs[field]
      if (!key) continue
      if (stroked) keep.add(key)
      else hide.add(key)
    }
  }
  for (const k of keep) hide.delete(k)
  return hide
}

/** ⭐ visual step 18 — A SCRIPT'S DRAWINGS (`line.new` / `label.new` / `box.new`), restyled per instance
 *  (`presentation.objects[family] = {color?, width?, textSize?}`). Nothing stored draws every object exactly as
 *  the script wrote it; a stored field replaces that one property on every object of the family, never a
 *  coordinate or a text. */
export const OBJECT_STYLE_FAMILIES = Object.freeze(['line', 'label', 'box'])
export const OBJECT_STYLE_FIELDS = Object.freeze({
  line: Object.freeze(['color', 'width']),
  label: Object.freeze(['color', 'textSize']),
  box: Object.freeze(['color', 'width', 'textSize']),
})
export const OBJECT_WIDTH_CHOICES = Object.freeze([1, 2, 3, 4])
export const OBJECT_TEXT_SIZE_CHOICES = Object.freeze(['tiny', 'small', 'normal', 'large', 'huge'])

/** Is `v` a valid value of one object-style field? */
export function isObjectStyleValue(field, v) {
  if (field === 'color') return isPlotColor(v)
  if (field === 'width') return OBJECT_WIDTH_CHOICES.includes(v)
  if (field === 'textSize') return OBJECT_TEXT_SIZE_CHOICES.includes(v)
  return false
}

/** The member's drawing styles for an instance — `{line?, label?, box?}`, valid fields only — or `null`. */
export function objectStyleOf(instance) {
  const pres = instance && instance.presentation
  const o = pres && pres.objects
  if (!o || typeof o !== 'object') return null
  const out = {}
  for (const fam of OBJECT_STYLE_FAMILIES) {
    const e = o[fam]
    if (!e || typeof e !== 'object') continue
    const kept = {}
    for (const f of OBJECT_STYLE_FIELDS[fam]) if (isObjectStyleValue(f, e[f])) kept[f] = e[f]
    if (Object.keys(kept).length) out[fam] = kept
  }
  return Object.keys(out).length ? out : null
}

/** A render state (`toRenderState`) with the member's drawing styles applied; the very same state when none. */
export function withObjectStyle(state, style) {
  if (!state || !style) return state
  const next = { ...state }
  const L = style.line
  if (L && Array.isArray(state.lines)) {
    next.lines = state.lines.map((r) => ({ ...r, ...(L.color ? { color: L.color } : {}), ...(L.width ? { width: L.width } : {}) }))
  }
  const B = style.label
  if (B && Array.isArray(state.labels)) {
    next.labels = state.labels.map((r) => ({ ...r, ...(B.color ? { color: B.color } : {}), ...(B.textSize ? { size: B.textSize } : {}) }))
  }
  const X = style.box
  if (X && Array.isArray(state.boxes)) {
    next.boxes = state.boxes.map((r) => ({
      ...r,
      ...(X.color ? { border_color: X.color } : {}),
      ...(X.width ? { border_width: X.width } : {}),
      ...(X.textSize && r.text !== undefined ? { text_size: X.textSize } : {}),
    }))
  }
  return next
}

/** The part of a drawing layer's signature the member's styles own (`''` when none). */
export function objectStyleSig(style) {
  return style ? `:os${JSON.stringify(style)}` : ''
}
