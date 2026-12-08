/**
 * V2-2 · W2-1 — one panel per unit family. The whole of A-05.
 *
 * ⛔⛔ THE DEFECT. V1 resolves at most TWO y-axes and folds everything else onto one of
 * them (`chartMetrics.resolveAxes` returns `axisByKey` over {0, 1}), so a selection
 * spanning three families draws two unrelated scales in one frame and a third squeezed
 * onto one of those. The audit measured what that produces: *"Volume Thrust's parity
 * (ratio 1.0) sits exactly on Net Advancers −500 and the lines 'cross' wherever the axes
 * happen to align"* (`01-audit.md:70-76`). The crossing is an artefact of axis
 * alignment. A reader cannot tell it from a real one, which is why `dataviz` calls a
 * dual-axis chart the #1 charting mistake and why the fix is a different chart rather
 * than a tweak to this one.
 *
 * ⭐ THE SPLIT IS DERIVED FROM THE REGISTRY, NEVER TYPED. `unitOf(key)` already owns
 * "what is this measured in", so a metric added tomorrow lands in the right panel on the
 * day it lands. A hand-typed family list here would be a second authority over one
 * value — the defect this file's own programme has now found four times.
 *
 * ⛔ ORDER IS STABLE AND DOES NOT DEPEND ON THE SELECTION'S ORDER. Panels are emitted in
 * `PANEL_ORDER`, a fixed sequence, so re-picking the same metrics in a different order
 * cannot reshuffle the stack under the reader. (Same disease as the colour one, one
 * level up — see `stickyColours.js`.)
 *
 * This module is PURE: no React, no ECharts. The chart consumes it, and the rails can
 * exercise every branch without rendering anything.
 */
import { UNIT, UNIT_LABEL, unitOf, scaleForUnit, shortOf } from '../chartMetrics'

/**
 * The order families stack in, top to bottom.
 *
 * ⭐ Bounded percentages lead because they are the ones a reader anchors on (0–100 needs
 * no explanation), then counts, then the unitless and the price-like. ⛔ Any family NOT
 * named here still gets a panel — appended in registry order — so an unlisted unit can
 * never be silently dropped. A metric that vanishes because nobody listed its unit is
 * the "projection drops what it does not name" defect, and it looks like a flat line.
 */
export const PANEL_ORDER = [
  UNIT.PCT, UNIT.COUNT, UNIT.OSC, UNIT.RATIO, UNIT.SPREAD, UNIT.CUM,
  UNIT.VIX, UNIT.INDEX,
]

/** Panel height weights. Count/percent panels carry the reading; price-like are context. */
const WEIGHT = { [UNIT.PCT]: 1.25, [UNIT.COUNT]: 1, [UNIT.INDEX]: 0.8, [UNIT.VIX]: 0.8 }

/**
 * Split a selection into panels.
 *
 * @returns [{ unit, label, keys, scaled, weight }] — stable order, no empty panels.
 */
export function panelsFor(selected, unitFn = unitOf) {
  const keys = (selected ?? []).filter(Boolean)
  const byUnit = new Map()
  for (const key of keys) {
    const u = unitFn(key)
    if (!byUnit.has(u)) byUnit.set(u, [])
    byUnit.get(u).push(key)
  }
  // Listed families first in their fixed order, then anything unlisted in the order it
  // was encountered — so a new unit appears rather than disappearing.
  const ordered = [
    ...PANEL_ORDER.filter(u => byUnit.has(u)),
    ...[...byUnit.keys()].filter(u => !PANEL_ORDER.includes(u)),
  ]
  return ordered.map(unit => ({
    unit,
    label: UNIT_LABEL[unit] ?? unit,
    keys: byUnit.get(unit),
    // Framed vs anchored at zero: an index or a VIX level framed at 0 is unreadable.
    scaled: scaleForUnit(unit),
    weight: WEIGHT[unit] ?? 1,
  }))
}

/**
 * ⭐ (owner 2026-12-04) ONE UNIT, VERY DIFFERENT SIZES → SEPARATE PANES. Health (0–100) and "% at 52W Highs" (~0–9)
 * are both percentages, so they shared one axis and the small line drew flat along the floor. Inside a family, keys
 * whose typical size (`scaleOf`, e.g. the 90th percentile of |value|) differs by more than `SCALE_SPLIT`× are put in
 * their own pane, the larger first; keys of a similar size still share. A key with no measurable size stays with the
 * first group — never dropped.
 */
export const SCALE_SPLIT = 6

export function splitByScale(panels, scaleOf) {
  if (typeof scaleOf !== 'function') return panels
  return panels.flatMap(p => {
    if (p.keys.length < 2) return [p]
    const sized = p.keys.map((k, i) => ({ k, i, s: scaleOf(k) }))
    const known = sized.filter(x => Number.isFinite(x.s) && x.s > 0).sort((a, b) => b.s - a.s)
    if (known.length < 2) return [p]
    const groups = [[known[0]]]
    for (let j = 1; j < known.length; j++) {
      const prev = groups[groups.length - 1]
      if (prev[prev.length - 1].s / known[j].s > SCALE_SPLIT) groups.push([known[j]])
      else prev.push(known[j])
    }
    if (groups.length < 2) return [p]
    for (const x of sized) if (!known.includes(x)) groups[0].push(x)
    return groups.map(g => ({ ...p, keys: g.sort((a, b) => a.i - b.i).map(x => x.k), scaleSplit: true }))
  })
}

/** The typical size of a series: the 90th percentile of |value| over its finite readings (null when none). */
export function typicalSize(values) {
  const a = []
  for (const v of values ?? []) if (typeof v === 'number' && Number.isFinite(v)) a.push(Math.abs(v))
  if (!a.length) return null
  a.sort((x, y) => x - y)
  return a[Math.floor(0.9 * (a.length - 1))]
}

/**
 * ECharts `grid` rectangles for a stack of panels, in percent of the chart box.
 *
 * ⛔ THE GAP IS NOT DECORATION. Adjacent fills need a visible surface gap or two panels
 * read as one continuous plot — and two families reading as one plot is the very
 * confusion A-05 is about, reintroduced by layout after being fixed by structure.
 *
 * @param panels  from `panelsFor`
 * @param opts    { top, bottom, gap, contextMin } in percent; `endLabels: false` drops the label gutter
 */
export function gridFor(panels, { top = 6, bottom = 14, gap = 4, endLabels = true, contextMin = 0, shares = null } = {}) {
  const n = panels.length
  if (!n) return []
  const totalWeight = panels.reduce((s, p) => s + p.weight, 0)
  const usable = 100 - top - bottom - gap * (n - 1)
  // (owner 2026-12-08: "adjust the size of a pane … by dragging") the reader's own sizes, one share per pane, replace
  // the weights and the price pane's cap.
  const own = validShares(shares, n)
  // The slim price pane keeps a floor (its axis labels overlapped when squashed); the
  // other panes share what is left by weight. Never more than 40% of the stack.
  const ctx = panels.filter(p => p.context)
  const ctxWeight = ctx.reduce((s, p) => s + p.weight, 0)
  const ctxShare = ctx.length && n > ctx.length
    ? Math.min(usable * 0.4, Math.max((usable * ctxWeight) / totalWeight, contextMin * ctx.length))
    : null
  const heightOf = (p, i) => {
    if (own) return usable * own[i]
    if (ctxShare === null) return (usable * p.weight) / totalWeight
    return p.context
      ? (ctxShare * p.weight) / ctxWeight
      : ((usable - ctxShare) * p.weight) / (totalWeight - ctxWeight)
  }
  // ⛔⛔ ONE RIGHT EDGE FOR THE WHOLE STACK. A per-panel margin gave each panel its own
  // plot width, so one date landed at different x in each panel and the linked crosshair
  // visibly broke into two lines (found on production 2026-09-19: 430px vs 417px). The
  // stack takes the widest panel's label gutter; alignment in time beats a tighter panel.
  const right = endLabels ? Math.max(...panels.map(rightMarginFor)) : NO_LABEL_RIGHT_MARGIN_PX
  let y = top
  return panels.map((p, i) => {
    const h = heightOf(p, i)
    const rect = { top: `${round(y)}%`, height: `${round(h)}%`, left: 56, right }
    y += h + gap
    return rect
  })
}

const round = v => Math.round(v * 100) / 100

/** The smallest share a dragged pane keeps (its axis labels stay readable). */
export const MIN_PANE_SHARE = 0.1

/** `shares` normalised to sum 1 when it is one positive number per pane, else null (the default layout). */
export function validShares(shares, n) {
  if (!Array.isArray(shares) || shares.length !== n || n < 2) return null
  if (!shares.every(v => typeof v === 'number' && Number.isFinite(v) && v > 0)) return null
  const sum = shares.reduce((a, b) => a + b, 0)
  return shares.map(v => v / sum)
}

/** Move the boundary under pane `i` by `delta` (a fraction of the panes' total height), keeping both panes at least
 *  MIN_PANE_SHARE. `shares` normalised; returns the new shares. */
export function dragShares(shares, i, delta) {
  const out = [...shares]
  const pair = out[i] + out[i + 1]
  const a = Math.min(pair - MIN_PANE_SHARE, Math.max(MIN_PANE_SHARE, out[i] + delta))
  out[i] = a
  out[i + 1] = pair - a
  return out
}

/**
 * ⛔⛔ THE END LABELS ARE THE LEGEND (`chartOption.js` turns the real ECharts
 * legend off — "identity is carried by the end labels"), so the right margin
 * has to fit whatever `shortOf` actually returns for THIS panel's keys, not a
 * number that happened to fit the metrics on screen when it was chosen. A
 * fixed 72px clipped labels like "52W Highs" and "% at 52W Highs
 * (Close)" (no `short` override in the registry) the moment a member picked
 * one of the longer Highs/Lows metrics.
 *
 * ⚰️ THIS WAS PER-PANEL ("a short-label panel keeps its margin tight"), and that
 * gave the panels different plot widths — one date at two x positions, the linked
 * crosshair drawn as two lines. `gridFor` now applies the WIDEST panel's margin to
 * the whole stack; this function still sizes it from the real labels.
 */
const MIN_RIGHT_MARGIN_PX = 72
// With no end labels (phone: the readout above the plot carries identity) the plot
// runs to the edge instead of leaving an empty label gutter.
const NO_LABEL_RIGHT_MARGIN_PX = 16
const CHAR_WIDTH_PX = 6.2   // ~11px sans-serif label text, measured generously
const LABEL_PADDING_PX = 44 // endLabel's own `distance` + breathing room

function rightMarginFor(panel) {
  const longest = Math.max(0, ...(panel.keys ?? []).map(k => shortOf(k).length))
  return Math.max(MIN_RIGHT_MARGIN_PX, Math.round(LABEL_PADDING_PX + longest * CHAR_WIDTH_PX))
}

/**
 * Which panel index a metric draws in, for a given split.
 *
 * ⭐ Returned as a lookup so the chart never re-derives it — one computation, one answer.
 * A series whose key is not in the selection returns `-1` rather than `0`: silently
 * defaulting to the first panel would draw a ratio on the percentage axis, which is the
 * bug in a new costume.
 */
export function panelIndexByKey(panels) {
  const out = {}
  panels.forEach((p, i) => { for (const k of p.keys) out[k] = i })
  return { indexOf: key => (key in out ? out[key] : -1), map: out }
}

/**
 * ⭐ LONG-RANGE SPLIT + THE PRICE CONTEXT PANE (Charts redesign, 2026-11-30).
 *
 * On a multi-year window a single family panel stops being readable: a step line like
 * UCT Exposure spans the whole 0–100 band and covers every other percentage drawn with
 * it. `split: true` gives each SERIES its own pane (still in `PANEL_ORDER` family order,
 * pick order within a family), all on one shared time axis — `buildOption` already links
 * every pane's x axis, zoom and crosshair.
 *
 * `priceKey` appends a slim context pane (S&P 500) under the stack so breadth always
 * reads against price. ⛔ Only when the member did not pick that key themselves — a
 * metric they chose is drawn where they chose it, never twice.
 */
export const PRICE_PANE_WEIGHT = 0.45

export function layoutPanels(selected, { split = false, priceKey = null, priceLabel = null, unitFn = unitOf, scaleOf = null } = {}) {
  const base = split ? panelsFor(selected, unitFn) : splitByScale(panelsFor(selected, unitFn), scaleOf)
  const panels = split
    ? base.flatMap(p => p.keys.map(key => ({ ...p, label: shortOf(key), keys: [key], split: true })))
    : base
  const keys = (selected ?? []).filter(Boolean)
  if (priceKey && !keys.includes(priceKey)) {
    // A price pane is a price level whatever its key: an index close the picker offers
    // need not be a picker metric with a registry unit of its own.
    const unit = UNIT.INDEX
    panels.push({
      unit,
      label: priceLabel ?? shortOf(priceKey),
      keys: [priceKey],
      scaled: scaleForUnit(unit),
      weight: PRICE_PANE_WEIGHT,
      context: true,
    })
  }
  return panels
}

const pctOf = v => (typeof v === 'string' ? parseFloat(v) : Number(v))

/** [{ i, y }] — the boundary under pane i at y% of the chart box; and the panes' current shares. */
export function paneGaps(grid) {
  if (!Array.isArray(grid) || grid.length < 2) return { gaps: [], shares: null, usable: 0 }
  const tops = grid.map(g => pctOf(g.top))
  const hs = grid.map(g => pctOf(g.height))
  const usable = hs.reduce((a, b) => a + b, 0)
  const gaps = []
  for (let i = 0; i < grid.length - 1; i += 1) {
    const end = tops[i] + hs[i]
    gaps.push({ i, y: end + (tops[i + 1] - end) / 2 })
  }
  return { gaps, shares: validShares(hs, hs.length), usable }
}
