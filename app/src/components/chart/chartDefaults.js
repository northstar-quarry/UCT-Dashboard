// app/src/components/chart/chartDefaults.js — Chart settings schema, defaults, presets
//
// ⭐ B5 TASK 9 — THE IMPORT BELOW USED TO BE A CYCLE AND IS NOT ANY MORE.
// `engine/instances.js` imported `instanceTombstone` / `isInstanceTombstone`
// back out of this file, which made the two mutually dependent the moment this
// file imported the migrator. It was SAFE (both sides are hoisted
// `export function` declarations and neither calls the other at module scope) —
// but safe by accident, and a `const` added to either side at the wrong moment
// is a TDZ crash inside the merge every chart is on. Both helpers moved to
// `./instanceShape`, which imports nothing; this file re-exports them.
import { CHART_DEFAULTS, PRESETS, CHART_TYPE_OPTIONS } from './chartDefaultValues'
import { migrateLegacyToInstances, normalizeInstances, instanceScope, stackRank } from './engine/instances'
import * as engineRegistry from './engine/nativeRegistry'
// The legend's one reader. Imported (never re-implemented) so the merge below
// resolves `legendMode` by the SAME rule every surface reads it by — see the
// header block in `mergeChartSettings`. `legendMode.js` imports nothing, so
// this cannot start a cycle.
import { explicitLegendMode } from './legendMode'
import { explicitBarInfoFields } from './barInfoFields'
import { adoptOverlayAverages } from './maAdoption'
import { migrateLegacyCotGroups } from './legacyCotGroups'
import { sanitizeUctIntelligence } from './uctIntelligence'
import { sanitizeInfoValues, INFO_VALUES_KEY } from './engine/infoValues'
import { sanitizeScaleTime } from './chartViewOptions'

// ⭐ CHART_DEFAULTS, PRESETS and CHART_TYPE_OPTIONS live in `./chartDefaultValues` (moved verbatim, Lane E2
// 2026-12-23) so a screen that needs only a default value does not import the engine this file's merge needs.
// Re-exported here: every existing import keeps reading the same objects.
export { CHART_DEFAULTS, PRESETS, CHART_TYPE_OPTIONS }

// Theme-aware default for a NEW chart widget: a light-canvas version of the app's
// standard look (white canvas + contrasting text/grid, the same MA overlays) with
// the standard up/down colors, used when a chart widget is PLACED on the LIGHT app
// theme. Stamped into the widget's opts.settings at creation so it FREEZES — a later
// app-theme switch never recolors an existing chart — exactly like the other widgets.
// Dark themes keep CHART_DEFAULTS (the current default).
export const CHART_LIGHT_DEFAULT = {
  ...CHART_DEFAULTS,
  preset: 'custom',
  background: '#ffffff',
  textColor: '#1f2328',
  grid: { ...CHART_DEFAULTS.grid, color: 'rgba(0,0,0,0.08)' },
  crosshair: { ...CHART_DEFAULTS.crosshair, color: '#999999' },
  candles: {
    ...CHART_DEFAULTS.candles,
    upColor: '#17a917', downColor: '#db000b',   // green/red bodies
    upBorder: '#000000', downBorder: '#000000', // black borders
    upWick: '#000000', downWick: '#000000',     // black wicks
  },
  header: {
    ...CHART_DEFAULTS.header,
    titleMode: 'both',            // TICKER (Company Name)
    fields: [],                   // info row: nothing selected
    showMarketCap: false, showNextEarnings: false, showUctRating: false,
    colors: {
      title: '#000000',
      legend: '#000000',
      dayChangeUp: '#17a917',
      dayChangeDown: '#db000b',
    },
  },
  // Overlays merge POSITIONALLY — keep the same 5 slots/order, only recolor + toggle.
  overlays: [
    { enabled: true,  type: 'EMA', period: 9,   color: '#17a917', lineWidth: 1, lineStyle: 'solid', offset: 0, plotStyle: 'line' },
    { enabled: true,  type: 'EMA', period: 20,  color: '#d24ba8', lineWidth: 1, lineStyle: 'solid', offset: 0, plotStyle: 'line' },
    { enabled: true,  type: 'SMA', period: 50,  color: '#3f7fe0', lineWidth: 1, lineStyle: 'solid', offset: 0, plotStyle: 'line' },
    { enabled: true,  type: 'SMA', period: 200, color: '#e0862f', lineWidth: 1, lineStyle: 'solid', offset: 0, plotStyle: 'line' },
    // SMA 5 removed to match CHART_DEFAULTS (owner decision 2026-08-27).
  ],
  volume: { ...CHART_DEFAULTS.volume, upColor: '#17a917', downColor: '#db000b', maColor: '#000000' },
  watermark: { ...CHART_DEFAULTS.watermark, color: '#9a9a9a', opacity: 1 },
  markers: { ...CHART_DEFAULTS.markers, earnings: true, earningsBeat: '#17a917', earningsMiss: '#db000b' },
  prevDayLevels: {
    ...CHART_DEFAULTS.prevDayLevels,
    high: { ...CHART_DEFAULTS.prevDayLevels.high, color: '#17a917' },
    low:  { ...CHART_DEFAULTS.prevDayLevels.low,  color: '#db000b' },
  },
}

/** The chart-settings blob a NEW chart widget starts from for the given app theme. */
export function chartDefaultsForTheme(theme) {
  return theme === 'light' ? CHART_LIGHT_DEFAULT : CHART_DEFAULTS
}

// ─── Deep merge user settings over defaults ──────────────────────────────────

/**
 * ⭐ VA2 — `cs.indicatorDefaults`, kept to its shape: `{ [defId]: { inputs: {key: scalar} } }`.
 * A definition id and an input key are short identifier strings; a value is a
 * string, a finite number or a boolean (an input value is never an object, and a
 * `source` input is never saved). Anything else is dropped. `null` when nothing
 * survives, so the key stays absent.
 */
const _DEFAULTS_ID_RE = /^[A-Za-z_][A-Za-z0-9_:.-]{0,63}$/
const _DEFAULTS_MAX_DEFS = 200
const _DEFAULTS_MAX_INPUTS = 80
export function sanitizeIndicatorDefaults(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const out = {}
  let n = 0
  for (const [defId, entry] of Object.entries(raw)) {
    if (n >= _DEFAULTS_MAX_DEFS) break
    if (!_DEFAULTS_ID_RE.test(defId) || !entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const src = entry.inputs
    if (!src || typeof src !== 'object' || Array.isArray(src)) continue
    const inputs = {}
    let k = 0
    for (const [key, v] of Object.entries(src)) {
      if (k >= _DEFAULTS_MAX_INPUTS) break
      if (!_DEFAULTS_ID_RE.test(key)) continue
      const ok = typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))
        || (typeof v === 'string' && v.length <= 200)
      if (!ok) continue
      inputs[key] = v
      k += 1
    }
    if (!k) continue
    out[defId] = { inputs }
    n += 1
  }
  return n ? out : null
}

export function mergeChartSettings(userSettings) {
  // ⭐ EVERY RETURN IS ADOPTED — see `maAdoption.js`. A member with no stored blob
  // reads the defaults, and the defaults' four averages are instances too; a blob
  // that fails to parse falls back to those same defaults.
  // ⭐ A three-pane COT group saved by the short-lived 2026-09-30 release reads as the
  // current one-pane group — see `legacyCotGroups.js` (identity when absent).
  const raw = migrateLegacyCotGroups(mergeChartSettingsRaw(userSettings))
  const out = adoptOverlayAverages(raw)
  return out === raw ? out : placeAdopted(out, raw)
}

/**
 * Put freshly adopted averages WHERE THE STACK ORDER PUTS THEM.
 *
 * ⛔ THE LIST ORDER IS READ BEFORE ANYONE WRITES. `withInstances` sorts by
 * `stackRank` on every write, so a list the fold merely PREPENDED to would show one
 * legend/z-order on first paint and another after the member's first edit. The
 * adopted averages are inserted before the first instance ranked after
 * `movingAverage` (the five price overlays, then anything later, then tombstones —
 * the same place the writer's stable sort would move them), in slot order.
 */
function placeAdopted(out, raw) {
  const before = new Set((raw.indicatorInstances || []).map((i) => i && i.instanceId))
  const list = out.indicatorInstances || []
  const fresh = list.filter((i) => i && !before.has(i.instanceId))
  if (!fresh.length) return out
  const rest = list.filter((i) => !(i && !before.has(i.instanceId)))
  const maRank = stackRank('movingAverage')
  const rankOf = (i) => (i && typeof i.defId === 'string' ? stackRank(i.defId) : Infinity)
  let at = rest.findIndex((i) => rankOf(i) > maRank)
  if (at < 0) at = rest.length
  return { ...out, indicatorInstances: [...rest.slice(0, at), ...fresh, ...rest.slice(at)] }
}

function mergeChartSettingsRaw(userSettings) {
  if (!userSettings) return { ...CHART_DEFAULTS }

  let parsed = userSettings
  if (typeof parsed === 'string') {
    try { parsed = JSON.parse(parsed) } catch { return { ...CHART_DEFAULTS } }
  }

  // Heal the legacy DIM volume default. rgba(0,200,83,0.3) / rgba(255,23,68,0.3)
  // was a different hue from the candles AND only 30% opacity, so volume rendered
  // dim + mismatched over the black canvas. Snap it to the candle colors at full
  // opacity (the intended UCT-default look) so EVERY chart — new layouts and added
  // widgets included — matches out of the box, without the user re-applying "UCT
  // Default". Only the two exact legacy strings heal; a deliberate custom volume
  // color is never touched.
  const _candles = { ...CHART_DEFAULTS.candles, ...(parsed.candles || {}) }
  const _volume = { ...CHART_DEFAULTS.volume, ...(parsed.volume || {}) }
  const _norm = (c) => (c || '').replace(/\s+/g, '').toLowerCase()
  if (_norm(_volume.upColor) === 'rgba(0,200,83,0.3)') _volume.upColor = _candles.upColor
  if (_norm(_volume.downColor) === 'rgba(255,23,68,0.3)') _volume.downColor = _candles.downColor

  // The STORED legacy section, captured before the allow-list below destroys it.
  // A non-object (`null`, an array, a string) is not a section — treated as
  // absent rather than as data, so a malformed blob folds to nothing instead of
  // throwing on the read path every chart is on.
  const _legacyIndicators = (parsed.indicators && typeof parsed.indicators === 'object'
    && !Array.isArray(parsed.indicators)) ? parsed.indicators : null
  // The version the blob CLAIMS. Read once, here, because `out.settingsVersion`
  // is unconditionally 2 — the read heals.
  const _storedVersion = Number.isFinite(parsed.settingsVersion) ? parsed.settingsVersion : 1

  const out = {
    chartType: parsed.chartType || CHART_DEFAULTS.chartType,
    invertScale: parsed.invertScale ?? CHART_DEFAULTS.invertScale,
    candles: _candles,
    candleColorMode: parsed.candleColorMode || CHART_DEFAULTS.candleColorMode,
    background: parsed.background || CHART_DEFAULTS.background,
    bgMode: parsed.bgMode || CHART_DEFAULTS.bgMode,
    bgGradient: { ...CHART_DEFAULTS.bgGradient, ...(parsed.bgGradient || {}) },
    textColor: parsed.textColor || CHART_DEFAULTS.textColor,
    textSize: parsed.textSize ?? CHART_DEFAULTS.textSize,
    grid: { ...CHART_DEFAULTS.grid, ...(parsed.grid || {}) },
    crosshair: { ...CHART_DEFAULTS.crosshair, ...(parsed.crosshair || {}) },
    header: {
      ...CHART_DEFAULTS.header,
      ...(parsed.header || {}),
      timeframes: Array.isArray(parsed.header?.timeframes) ? parsed.header.timeframes : CHART_DEFAULTS.header.timeframes,
      customTimeframes: Array.isArray(parsed.header?.customTimeframes) ? parsed.header.customTimeframes : CHART_DEFAULTS.header.customTimeframes,
      // Deep-merge colors: the spread above replaces the whole `header` object, so a
      // stored partial `colors` (e.g. only marketCap set) would drop the others'
      // defaults. Same trap `timeframes` guards against — merge, never wholesale-swap.
      colors: { ...CHART_DEFAULTS.header.colors, ...(parsed.header?.colors || {}) },
      // ⭐ RESOLVED FROM THE STORED BLOB, and it must be — `legendModeOf(parsed)`,
      // never `legendModeOf(out)`. The spread above has already injected the
      // default `legendMode: 'always'`, so re-reading the merged object would
      // find that default and the legacy `showLegend: false` fallback would
      // never fire: every user who had turned the legend OFF would get it back
      // on their next page load. Same shape as `_legacyIndicators` below —
      // capture the stored value before the allow-list overwrites it.
      //
      // ⛔ The rule itself is NOT restated here. `legendModeOf` is the one
      // reader; this line only pre-resolves it so a merged blob and a raw blob
      // give the same answer.
      // ⭐ ONLY AN EXPLICIT CHOICE IS CARRIED THROUGH — never a resolved default.
      // `explicitLegendMode` returns undefined when the user never picked one, and
      // spreading `{}` leaves the key ABSENT so `legendModeOf` re-derives it on
      // every read. Emitting `legendModeOf(parsed)` here is what froze the old
      // default into real users' settings.
      ...(explicitLegendMode(parsed) ? { legendMode: explicitLegendMode(parsed) } : {}),
      // ⭐ AND THE BAR-INFO FIELD SET, BY THE SAME RULE AND FOR THE SAME REASON.
      // `explicitBarInfoFields` answers `undefined` when the member never picked
      // a set, and spreading `{}` leaves the key ABSENT so `barInfoFieldsOf`
      // re-derives the default on every read. It also SANITISES — the header
      // spread above carries whatever was stored, and this line replaces a
      // malformed or re-ordered array with the canonical one.
      //
      // ⚠ AN EMPTY ARRAY IS A REAL CHOICE and survives: `explicitBarInfoFields`
      // tests `Array.isArray`, never length, so "print no fields" is not quietly
      // read back as "print all of them".
      ...(explicitBarInfoFields(parsed) ? { barInfo: explicitBarInfoFields(parsed) } : {}),
      // ⭐ P1 — THE HEADER'S INFO VALUES: references `{instanceId, plotKey, format}`
      // to installed outputs (`engine/infoValues.js`). ⛔ NOT DECLARED IN
      // `CHART_DEFAULTS.header` and emitted ONLY WHEN STORED, by the rule
      // `barInfo` follows: absent stays absent, so every legacy blob merges
      // byte-for-byte as before and the pinned merged-blob digests do not move.
      // When present it is SANITISED — each entry rebuilt from its allow-list, so
      // an `ast` / `source` / `type` smuggled into a stored entry is destroyed on
      // read (an info value is a reference, never a formula store).
      ...(parsed.header && typeof parsed.header === 'object'
        && Object.prototype.hasOwnProperty.call(parsed.header, INFO_VALUES_KEY)
        ? { [INFO_VALUES_KEY]: sanitizeInfoValues(parsed.header[INFO_VALUES_KEY]) } : {}),
    },
    // Positional merge, PADDED to the defaults' length: a stored blob written before a
    // slot was added is shorter, and .map alone would drop the new slot forever.
    overlays: Array.isArray(parsed.overlays)
      ? CHART_DEFAULTS.overlays.map((d, i) => ({ ...d, ...(parsed.overlays[i] || {}) }))
        .concat(parsed.overlays.slice(CHART_DEFAULTS.overlays.length))
      : CHART_DEFAULTS.overlays.map(o => ({ ...o })),
    volume: _volume,
    watermark: {
      ...CHART_DEFAULTS.watermark,
      ...(parsed.watermark || {}),
      lines: { ...CHART_DEFAULTS.watermark.lines, ...((parsed.watermark || {}).lines || {}) },
    },
    drawingDefaults: { ...CHART_DEFAULTS.drawingDefaults, ...(parsed.drawingDefaults || {}) },
    // ⭐⭐ B5 TASK 9 — FIFTEEN LINES, NOW ONE. Ledger site #2, retired.
    //
    // ⛔ THIS IS A HARD ALLOW-LIST AND THAT IS THE MECHANISM, not a side effect:
    // a key absent from this return is DESTROYED on every read. So the fourteen
    // legacy sections are not "no longer merged", they are DELETED from every
    // blob the moment it is read — which is why the claim is asserted by what it
    // destroys (`settingsBlobMigration.test.js` → *the allow-list, asserted by
    // what it DESTROYS*) rather than by the text of this line. A source-text
    // guard cannot tell a deleted line from a renamed one, and this is the same
    // allow-list that nearly destroyed `indicatorInstances` in B1.
    //
    // ⚠️ THE FOLD BELOW READS `parsed.indicators`, NOT THIS. Reading this object
    // would fold `{volumeProfile}` — i.e. nothing — and stamp `settingsVersion: 2`
    // on the way out, so every user would silently lose every indicator with no
    // way to retry. `settingsBlobMigration.test.js` pins that ordering by name.
    indicators: {
      volumeProfile: { ...CHART_DEFAULTS.indicators.volumeProfile, ...(_legacyIndicators?.volumeProfile || {}) },
    },
    swingLabels: { ...CHART_DEFAULTS.swingLabels, ...(parsed.swingLabels || {}) },
    heikinAshi: parsed.heikinAshi ?? CHART_DEFAULTS.heikinAshi,
    logScale:   parsed.logScale   ?? CHART_DEFAULTS.logScale,
    percentScale: parsed.percentScale ?? CHART_DEFAULTS.percentScale,
    comparisonSymbols: Array.isArray(parsed?.comparisonSymbols)
      ? parsed.comparisonSymbols
      : CHART_DEFAULTS.comparisonSymbols,
    compareHideBase: parsed.compareHideBase ?? CHART_DEFAULTS.compareHideBase,
    markers: { ...CHART_DEFAULTS.markers, ...(parsed.markers || {}) },
    prevDayLevels: {
      high:  { ...CHART_DEFAULTS.prevDayLevels.high,  ...(parsed.prevDayLevels?.high || {}) },
      low:   { ...CHART_DEFAULTS.prevDayLevels.low,   ...(parsed.prevDayLevels?.low || {}) },
      close: { ...CHART_DEFAULTS.prevDayLevels.close, ...(parsed.prevDayLevels?.close || {}) },
    },
    countdown: parsed.countdown ?? CHART_DEFAULTS.countdown,
    showPatterns: parsed.showPatterns ?? CHART_DEFAULTS.showPatterns,
    // Chart IQ (server-gated pattern recognition; both doors write it: the toolbar button and the phone Indicators sheet).
    // Like uctIntelligence: NO default and no key unless it is ON, so a chart that never turned it on merges byte-identically
    // to before (alertSets/perInstanceDoor pin that digest). An undeclared key would be dropped here, so it must stay listed.
    ...(parsed.showChartIq === true ? { showChartIq: true } : {}),
    // The UCT Intelligence indicator's own block (uctIntelligence.js). NO default and no key at all when
    // absent or malformed, so a chart that never added it merges byte-identically to before.
    ...(sanitizeUctIntelligence(parsed.uctIntelligence) ? { uctIntelligence: sanitizeUctIntelligence(parsed.uctIntelligence) } : {}),
    // ⭐ VA2 (UCT RS §17.8) — "Save as my default": the inputs a member saved for NEW
    // copies of an indicator, per definition id (`engine/instanceControls`
    // `saveInstanceAsDefault`). NO default and no key unless one was saved, so every
    // blob that never saved one merges byte-identically to before (the pinned
    // merged-blob digests). SANITISED here to scalars only; each value is validated
    // against its definition again where it is applied (`memberDefaultInputs`).
    ...(sanitizeIndicatorDefaults(parsed.indicatorDefaults) ? { indicatorDefaults: sanitizeIndicatorDefaults(parsed.indicatorDefaults) } : {}),
    // Canvas → Margins / Scale & time (chartViewOptions.js): right margin, price decimals, 12/24-hour times.
    // NO default and no key unless the member set one (sanitised to valid, non-default values), so an untouched
    // blob merges byte-identically to before. An undeclared key would be dropped here, so it must stay listed.
    ...(sanitizeScaleTime(parsed.scaleTime) ? { scaleTime: sanitizeScaleTime(parsed.scaleTime) } : {}),
    // Canvas → Grid → Session breaks / Markers → Pre-market high & low (chartViewOptions.js): kept only while ON,
    // so an untouched (or switched-off) blob merges byte-identically. Undeclared keys are dropped here — keep listed.
    ...(parsed.sessionBreaks === true ? { sessionBreaks: true } : {}),
    ...(parsed.preMarketLevels === true ? { preMarketLevels: true } : {}),
    // The session toggle's third state, 24H (viewSession.js `resolveShowOvernight`): overnight bars on intraday
    // charts. Same rule: kept only while ON, so every blob without it merges byte-identically.
    ...(parsed.overnightSession === true ? { overnightSession: true } : {}),
    // Markers → Events → Next earnings date (chartViewOptions.js): same rule — kept only while ON, keep listed.
    ...(parsed.nextEarningsMarker === true ? { nextEarningsMarker: true } : {}),
    // Markers → Your activity → Price alerts (chartViewOptions.js): same rule — kept only while ON, keep listed.
    ...(parsed.priceAlertLines === true ? { priceAlertLines: true } : {}),
    // Markers → Your activity → My trades (chartViewOptions.js): same rule — kept only while ON, keep listed.
    ...(parsed.myTradeMarkers === true ? { myTradeMarkers: true } : {}),
    // Price scale → Scale price chart only (StockChart): ON by default, kept only while OFF, so an untouched blob
    // merges byte-identically. Undeclared keys are dropped here — keep listed.
    ...(parsed.scalePriceChartOnly === false ? { scalePriceChartOnly: false } : {}),
    // Moving average labels' neighbour (Create from picture): averages drawn point to point, as other platforms do. Kept
    // only while ON; absent = the surface's own curve.
    ...(parsed.straightAverages === true ? { straightAverages: true } : {}),
    showPriceLabels: parsed.showPriceLabels ?? CHART_DEFAULTS.showPriceLabels,
    showMaLabels: parsed.showMaLabels ?? CHART_DEFAULTS.showMaLabels,
    darkPool: { ...CHART_DEFAULTS.darkPool, ...(parsed.darkPool || {}) },
    signature: { ...CHART_DEFAULTS.signature, ...(parsed.signature || {}) },
    // ⭐ ALWAYS 2 — the read heals, so what comes OUT is always the current
    // version whatever went in. `parsed.settingsVersion` is read once, above the
    // return, to decide whether the fold runs; echoing it here would make a
    // preset that writes `1` re-run the migration forever (record §6 R2) and
    // re-seed instances the user has since deleted.
    settingsVersion: 2,
    indicatorInstances: Array.isArray(parsed.indicatorInstances) ? parsed.indicatorInstances : [],
    // ⚰️ THE ALLOW-LIST'S OTHER HALF. Declaring the default is not enough — the
    // RETURN is what survives, and a key missing from it is destroyed on read.
    paneOrder: Array.isArray(parsed.paneOrder)
      ? parsed.paneOrder.filter((k) => typeof k === 'string' && k)
      : [],
    // ⭐ SANITISED ON READ, like `paneOrder` above. A share outside (0,1) is not
    // a preference anybody can see, so it is dropped here rather than carried
    // into the layout where it would have to be defended against again.
    paneSizes: (parsed.paneSizes && typeof parsed.paneSizes === 'object' && !Array.isArray(parsed.paneSizes))
      ? Object.fromEntries(Object.entries(parsed.paneSizes)
        .filter(([k, v]) => typeof k === 'string' && k && Number.isFinite(v) && v > 0 && v < 1))
      : {},
    // ⭐ SANITISED ON READ, like the two above — a pane key must be a string and
    // its arrangement a list of strings. ⛔ THE IDS THEMSELVES ARE NOT VALIDATED
    // AGAINST THE CHART, deliberately: this is a PREFERENCE, not an inventory, and
    // an id that names nothing right now is exactly how a series that has gone to
    // another pane keeps the slot it will come home to. `resolvePaneSeriesOrder`
    // filters to what is live at READ time, so a stale entry costs one string and
    // can never conjure or hide a row.
    paneSeriesOrder: (parsed.paneSeriesOrder && typeof parsed.paneSeriesOrder === 'object'
      && !Array.isArray(parsed.paneSeriesOrder))
      ? Object.fromEntries(Object.entries(parsed.paneSeriesOrder)
        .filter(([k, v]) => typeof k === 'string' && k && Array.isArray(v))
        .map(([k, v]) => [k, v.filter((id) => typeof id === 'string' && id)])
        .filter(([, v]) => v.length > 0))
      : {},
    // ⭐⭐ B5 TASK 4 — `engineEnabled: parsed.engineEnabled === true` STOOD HERE.
    //
    // 🔑 THIS LINE, NOT THE DECLARATION, WAS THE FLAG. It read the STORED BLOB,
    // so an absent key and an explicit `false` were the SAME ANSWER and every
    // `chart_settings` row in production — all of which predate the engine —
    // merged to `false`. That is why "flip the default" was the trap and not the
    // fix, and why the resolution is DELETION: this allow-list is hard, so with
    // the line gone the key is not emitted at all, and a stored `engineEnabled`
    // (`true`, `false`, or a `"1"` from a URL param) is destroyed on the next read
    // exactly like any other key nobody declared.
    //
    // ⚠️ THE READER THAT NEEDS TO KNOW IS `enumerationSites.test.js`, and it reads
    // this file COMMENT-STRIPPED on purpose — the biconditional it asserts (*the
    // record says OPEN ⟺ this line exists*) would otherwise read this tombstone as
    // the flag and stay green forever.
    hideDrawings: parsed.hideDrawings ?? CHART_DEFAULTS.hideDrawings,
    extendedHoursShading: parsed.extendedHoursShading ?? CHART_DEFAULTS.extendedHoursShading,
    breadthChartType: ['candles', 'hollow', 'hlc', 'bars', 'line', 'area'].includes(parsed.breadthChartType)
      ? parsed.breadthChartType : CHART_DEFAULTS.breadthChartType,
    sessionView: parsed.sessionView === 'extended' ? 'extended' : CHART_DEFAULTS.sessionView,
    volumeOverlayIndicators: Array.isArray(parsed.volumeOverlayIndicators)
      ? parsed.volumeOverlayIndicators
      : CHART_DEFAULTS.volumeOverlayIndicators,
    theme: parsed?.theme === 'light' ? 'light' : 'dark',
    positionCalc: { ...CHART_DEFAULTS.positionCalc, ...(parsed.positionCalc || {}) },
    preset: parsed.preset || 'classic',
  }

  // ─── v1 → v2: the blob stops enumerating indicators ────────────────────────
  //
  // A read-time, versioned migration (record §6 R1a). It heals on the next READ,
  // writes nothing by itself, and is a pure function — which is what makes it
  // testable against real blob STRINGS, the shape a fixture built as an object
  // skips.
  //
  // ⛔ IT RUNS ONLY BELOW THE NEW VERSION. A v2 blob is authoritative even when
  // it carries a stale `indicators` mirror: a user who removed RSI must not get
  // it back on every load, and R2's re-migration loop (a preset writing v1
  // forever) cannot exist if the rule is unconditional on version alone.
  //
  // ⛔ AND IT READS `_legacyIndicators` — the STORED section — not `out.indicators`,
  // which by this point is `{volumeProfile}`. Folding the wrong one loses every
  // indicator for every user and stamps version 2 so it can never be retried.
  //
  // `normalizeInstances` is what a stored TOMBSTONE survives through: the
  // migrator reserves its id (so a still-true legacy toggle cannot resurrect it)
  // and the normaliser routes it to `removed`, so it is re-attached below rather
  // than dropped — a tombstone that did not survive this fold would resurrect
  // the indicator on the next page load, which is far harder to notice than on
  // the next paint.
  if (_storedVersion < 2) {
    const stored = out.indicatorInstances
    // 🐛 A DEFINITION THE BLOB ALREADY DRAWS IS NOT SEEDED AGAIN, and this is the
    // §6.1 double-draw in its most permanent form. `migrateLegacyToInstances`
    // reserves ids PER INSTANCE ID (`legacy:rsi`), which is right for its own
    // contract — two instances of one definition are legal. But a legacy TOGGLE
    // is per DEFINITION and is a compatibility shim for a blob that has no
    // instance for that definition at all. A blob holding
    // `{instanceId: 'grid-cell-3:rsi', defId: 'rsi'}` plus `indicators.rsi.enabled`
    // would otherwise seed a SECOND `legacy:rsi` — two RSI lines, and unlike the
    // render-time version of this bug the answer would be WRITTEN BACK at v2 and
    // never re-migrated. `StockChart`'s `updateChart` applies the same rule to the
    // read-time projection; this is the write-shaped half of it.
    //
    // ⚠️ HIDDEN COUNTS, A TOMBSTONE DOES NOT. `normalizeInstances` keeps a hidden
    // instance and routes a tombstone to `removed`, which is exactly the line
    // "does this definition EXIST in the blob" needs — a tombstone's whole job is
    // to let "off" survive a still-true toggle, and it blocks the projection by
    // its id anyway inside the migrator's own `taken` set.
    const storedIds = new Set(
      stored.map(i => (i && typeof i === 'object' ? i.instanceId : undefined)),
    )
    //
    // ⭐⭐ PHASE C TASK 12 — `.filter(GLOBAL)` AND IT IS LOAD-BEARING, NOT TIDY.
    // "Already drawn" has to mean *drawn on every chart*, because that is the
    // question the legacy toggle asks: `cs.indicators.rsi.enabled` is a GLOBAL
    // fact with no chart id in it. A `scope`d instance draws on ONE chart, so
    // counting it here would suppress the global seed on its account and delete
    // the indicator from every OTHER chart — permanently, because the fold
    // stamps `settingsVersion: 2` on the way out and never runs again.
    //
    // ⛔ THE ALLOW-LIST IS HARD AT BOTH LEVELS AND THIS IS THE SECOND ONE.
    // `scope` belongs to the INSTANCE, inside `indicatorInstances` (which passes
    // through as an array), and never to the blob: a top-level `scope` would be
    // one chart id for a settings object that every chart reads.
    // ⭐ A1.4 (owner Q5) — a stored record that cannot be shown counts as "stored" too, so the
    // fold never seeds a DEFAULT copy under its name (see StockChart's draw filter).
    const _storedNorm = normalizeInstances(stored, engineRegistry)
    const _droppedStored = _storedNorm.dropped
      .map(d => d && d.inst)
      .filter(inst => inst && typeof inst === 'object' && typeof inst.instanceId === 'string' && inst.instanceId)
    const liveStoredDefIds = new Set([
      ..._storedNorm.kept
        .filter(i => instanceScope(i) === undefined)
        .map(i => i.defId),
      ..._droppedStored.filter(i => typeof i.defId === 'string' && instanceScope(i) === undefined).map(i => i.defId),
    ])
    const seeded = migrateLegacyToInstances(
      { indicatorInstances: stored,
        indicators: _legacyIndicators,
        volumeOverlayIndicators: out.volumeOverlayIndicators },
      engineRegistry,
    ).filter(i => (storedIds.has(i && i.instanceId)
      ? true                                        // stored: always
      : !liveStoredDefIds.has(i && i.defId)))       // seeded: not already drawn
    const { kept, removed } = normalizeInstances(seeded, engineRegistry)
    // ORDER: `migrateLegacyToInstances` returns existing instances first and then
    // the newly-seeded ones in `SHIPPED_STACK_ORDER`; `normalizeInstances`
    // preserves that order in `kept`. Tombstones come back on the end — they draw
    // nothing and reserve nothing, so their position carries no meaning, and
    // keeping them is what makes "off" survive the migration.
    // ⭐ A1.4 (PA3 D12) — a stored record this fold cannot validate is KEPT RAW, never
    // discarded: the fold runs once (it stamps v2), so dropping it here lost it for good. The
    // chart then names it ("can't be shown") and offers Repair or Remove. A blob with no such
    // record folds exactly as before.
    const keptIds = new Set(kept.map(i => i && i.instanceId))
    const rawKept = _droppedStored.filter(i => !keptIds.has(i.instanceId))
    out.indicatorInstances = (removed.length || rawKept.length) ? [...kept, ...rawKept, ...removed] : kept
  }
  return out
}

// Canonical per-cell chart style options (multi-chart grid): [value, label].
// gridLayouts derives its persisted-state whitelist from this list so the
// picker and the sanitizer can never drift apart. 'hlc' is rendered via
// OHLC_TYPES in StockChart; the older toolbar/settings pickers predate it.
// ─── REMOVING A MOVING AVERAGE / THE VOLUME PANE ─────────────────────────────
//
// 🔴 A FLAG, NOT A SPLICE, AND THE MERGE DIRECTLY ABOVE IS THE WHOLE REASON.
//
// `overlays` is merged POSITIONALLY — slot N of the stored array is read against
// `CHART_DEFAULTS.overlays[N]`. So splicing EMA 9 out of a member's blob does not
// remove EMA 9: on the very next read, EMA 20's stored values land in EMA 9's
// slot, SMA 50's in EMA 20's, SMA 200's in SMA 50's, and the vacated fourth slot
// RESURRECTS a default SMA 200. One delete silently rewrites the member's other
// three moving averages and gives them back a line they did not ask for. This
// was measured against the merge before the ✕ shipped, which is why the first
// build had no ✕ on those rows at all.
//
// ⭐ SO REMOVAL IS A TOMBSTONE, exactly as it is for engine instances
// (`instanceTombstone` / `deleted: true` in `engine/instanceShape.js`). The slot
// STAYS, at its index, carrying `removed: true` — the positional merge is
// untouched, nothing shifts, nothing is resurrected, and the member's colour and
// period are still there when they add one back.
//
// ⛔ ABSENT MEANS PRESENT, and that is what makes this safe for every blob
// already in the wild. `CHART_DEFAULTS` declares no `removed` key, so a stored
// blob written before this existed reads as "not removed" without a migration.
//
// ⛔ AND THERE IS ONE READER, WHICH IS THE POINT. `enabled` (show/hide) and
// `removed` (on the chart at all) are two different facts, and every surface that
// draws or lists a moving average has to honour BOTH. A predicate spelled
// `!o.removed` at six call sites is six chances to forget the seventh — the
// enumeration defect this file's own header is a monument to.

/** Is this MA overlay slot a tombstone — removed by the member rather than
 *  merely switched off? */
export function isOverlayRemoved(overlay) {
  return !!(overlay && overlay.removed === true)
}

/** Every MA overlay still ON THE CHART, tombstones dropped.
 *
 *  ⚠️ THIS IS NOT "the ones that draw" — a live overlay with `enabled: false` is
 *  still here, still listed, and still keeps its settings. Callers that DRAW
 *  filter on `enabled` as well; callers that LIST (the settings tab, the phone
 *  sheet, the ƒx badge) want exactly this. */
export function liveOverlays(cs) {
  return liveOverlayList(cs?.overlays)
}

/** The same answer over the ARRAY rather than the blob.
 *
 *  ⚠️ IT EXISTS FOR REACT'S DEPENDENCY LINTER, NOT FOR VARIETY. `StockChart`'s
 *  `resolvedOverlays` memo depends on `cs.overlays` — correctly, because that is
 *  the only field it reads — and `liveOverlays(cs)` makes the linter demand the
 *  whole `cs`, which would re-run the memo on every unrelated settings keystroke.
 *  Taking the array keeps the dependency honest AND narrow. */
export function liveOverlayList(overlays) {
  const list = Array.isArray(overlays) ? overlays : []
  return list.filter((o) => !isOverlayRemoved(o))
}

/** Has the member removed the volume pane from this chart?
 *
 *  ⛔ A DIFFERENT FACT FROM `volume.visible`, and both are needed. `visible:
 *  false` is "hidden, still mine, still in my list, bring it back with the
 *  toggle"; `removed: true` is "not on this chart" — it leaves the active list
 *  and has to be added back from the catalogue. Collapsing them would make the
 *  hide toggle a delete button, which is the exact defect the Indicators tab's
 *  own hide/remove split exists to end. */
export function isVolumeRemoved(cs) {
  return cs?.volume?.removed === true
}

/** A fresh moving-average overlay for "add one back".
 *
 *  ⛔ IT IS NOT A TYPED LITERAL. The shape — every key the renderer and the
 *  settings row read — comes from `CHART_DEFAULTS.overlays[0]`, so an overlay
 *  field added there arrives here for free rather than being silently absent on
 *  every MA a member adds from the catalogue. Only period/type/colour are chosen.
 *
 *  ⚠️ THE COLOUR CYCLES THROUGH THE SHIPPED DEFAULTS rather than repeating one:
 *  a member adding three moving averages should not get three identical lines
 *  they then have to recolour by hand to tell apart. */
export function newOverlay(existingCount = 0) {
  const palette = CHART_DEFAULTS.overlays
  const base = palette[0]
  const pick = palette[existingCount % palette.length]
  return { ...base, type: 'SMA', period: 50, color: pick.color, enabled: true }
}

// ─── the instance shape and the override merge live in ONE module ────────────
//
// ⭐ B5 TASK 9 SPLIT THEM OUT — see `chart/instanceShape.js` for the measured
// reason (an eager-chunk regression, and an import cycle this file's new
// `engine/instances` import would otherwise create). They are RE-EXPORTED here,
// so every existing `from '.../chartDefaults'` keeps working and this is a move
// rather than a rename.
//
// ⚠️ MASTER'S `_OVERRIDE_SECTION_KEYS` ENTRY WENT WITH IT. The prev-day H/L/C
// lines (`93655d6a`) added `'prevDayLevels'` to that list while it still stood
// here; the list is the SECOND of this file's two hard allow-lists, so the entry
// had to move to `instanceShape.js` with the function or a per-cell override of
// `prevDayLevels` would have REPLACED the whole section instead of merging it.
export {
  instanceTombstone,
  isInstanceTombstone,
  mergeSettingsOverride,
} from './instanceShape'
