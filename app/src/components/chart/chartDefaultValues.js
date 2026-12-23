// app/src/components/chart/chartDefaultValues.js — the chart settings DEFAULT VALUES and the theme PRESETS.
//
// ⭐ MOVED HERE VERBATIM FROM `chartDefaults.js` (Lane E2, 2026-12-23), which re-exports every name, so each
// `from '.../chartDefaults'` keeps working and reads the very same objects. Why a separate module: these are
// plain values, and `chartDefaults.js` also holds `mergeChartSettings`, which statically imports the chart
// engine (`engine/nativeRegistry` -> the Pine interpreter, ~850 KB compressed). A screen that only needs a
// default value (Settings' home "Changed from default" row, the Multi-Chart grid's chart-type list, the
// device-sync card) imported the whole engine with it: `/settings` went over its phone byte budget that way.
//
// ⛔ KEEP THIS MODULE A LEAF: plain values and the two constants below, nothing that reaches the engine
// (`__tests__/entryExcludesChartEngine.test.js` walks Settings' static closure and fails on the next edge).
import { UCT_DRAW_GOLD } from './drawingColors'
import ACCOUNT_SIZE_DEFAULTS from '../../constants/accountSizeDefault.json'

export const CHART_DEFAULTS = {
  chartType: 'candles', // candles | hollow | bars | line | area
  invertScale: false,   // flip the price axis upside-down (Alt+I)

  candles: {
    // Defaults are the workspace "bold" palette (formerly hardcoded as MB_UP/MB_DOWN
    // in StockChart) so charts look identical by default now that the workspace
    // sources candle colors from settings (userCandleColors). oneColor = the single
    // color used by the "One Color" coloring mode.
    upColor: '#2faf68',
    downColor: '#df4646',
    upBorder: '#2faf68',
    downBorder: '#df4646',
    upWick: '#2faf68',
    downWick: '#df4646',
    oneColor: '#2faf68',
    // Bar thickness for the OHLC/HLC bar types ONLY. Lightweight Charts exposes a
    // single boolean here (`thinBars`) — true = 1px lines (the long-standing look,
    // and the library default), false = lines as wide as the bar slot. There is no
    // in-between, and CandlestickSeries has no width option at all, so candles and
    // hollow candles cannot be thickened. See the Type section of ChartSettingsModal.
    thinBars: true,
  },

  // How candles/bars are colored. 'netchange' = close-vs-previous-close (default,
  // matches the workspace's long-standing look); 'openclose' = close-vs-open
  // (LWC-native); 'onecolor' = every bar a single color.
  candleColorMode: 'netchange', // 'onecolor' | 'netchange' | 'openclose'

  // Canvas. background = the solid canvas color (defaults to the app --bg so the
  // workspace look is unchanged now that it reads this instead of a hardcoded value).
  // bgMode 'gradient' paints a top→bottom gradient across both panes (like Sunrise).
  background: '#17181a',
  bgMode: 'solid',        // 'solid' | 'gradient'
  bgGradient: { top: '#16233b', bottom: '#17181a' },
  textColor: '#706b5e',
  textSize: 11,           // price/time scale font size (px)
  grid: { color: 'rgba(46,49,39,0.25)', visible: true },

  crosshair: { enabled: true, color: '#706b5e', style: 1, width: 1, magnet: false }, // enabled=false hides the hover crosshair lines AND the price/date axis labels that track the mouse. LineStyle: 0=solid, 1=dotted, 2=dashed, 3=large-dashed; width in px; magnet snaps to OHLC

  // Chart-widget header (workspace): the title/change row + timeframe bar + info
  // stats. Fully user-toggleable via Chart Settings → Header.
  header: {
    titleMode: 'company',   // 'company' | 'ticker' | 'both' (TICKER (Company Name))
    showChange: true,       // current-day $ + % change beside the title
    timeframes: ['1', '5', '15', '30', '60', 'D', 'W', 'M'], // favorites — which TF buttons show in the header
    customTimeframes: [],   // user-created custom interval codes (e.g. '45','120','3D') saved for reuse
    showMarketCap: true,
    showNextEarnings: true,
    showUctRating: true,
    // ⚠️ LEGACY, READ-ONLY. `legendMode` below supersedes this boolean and is the
    // only key anything writes. It stays declared so a blob that predates the
    // mode still merges cleanly, and `legendMode.js::legendModeOf` reads it as
    // the fallback. Do NOT write it — two keys over one fact is the defect.
    showLegend: true,       // the on-chart OHLCV crosshair legend
    // ⛔ `legendMode` IS DELIBERATELY NOT DECLARED HERE. Its default lives in
    // `legendMode.js::DEFAULT_LEGEND_MODE` and is resolved on every READ by
    // `legendModeOf`. Declaring it would spread it into every merged blob, and
    // the merged blob is what every settings write persists — so the default
    // would be recorded as a user choice and could never be changed again for
    // anyone who had saved. Measured in production 2026-08-16; see
    // `legendStamp.test.js`.
    // ⚰⚰ RETIRED BY LEGEND V2 — READ BY NOTHING, AND STILL DECLARED ON PURPOSE.
    //
    // There is ONE workspace legend now (a horizontal BAR INFO strip of the
    // candle's own readings above a vertical STUDY STACK of the plots), so a
    // layout CHOICE has no subject left to choose between. Nothing in the app
    // reads this key — `legendV2.test.jsx` asserts that from the source.
    //
    // ⛔⛔ DELETING THE DECLARATION IS A PERSISTENCE CHANGE, AND IT WAS TRIED.
    // This object is spread into the merge, and the merge output is what every
    // settings write persists — so removing the line drops a key from EVERY
    // chart's next save. Two hash rails caught it immediately
    // (`alertSets.test.js`'s byte-identical merged blob and
    // `perInstanceDoor.test.js`'s literal), and the measured delta was exactly
    // this one key and nothing else. Regenerating those literals would have
    // bought tidiness and spent a write to every stored chart in production.
    //
    // ⭐ §12 OF THE BRIEF SAYS SO OUTRIGHT: *"do NOT perform a risky broad
    // migration merely to delete an old field … the old layout value can become
    // ignored/deprecated if that is safer than mutating every saved chart."*
    // So it stays, inert, and both stored dialects ('vertical' and 'horizontal')
    // open on the one layout because no reader consults either.
    legendLayout: 'vertical', // ⚰ dead data — nothing reads this
    //
    // ⭐ WHAT THE MEMBER CUSTOMISES INSTEAD is WHICH FIELDS the bar-info strip
    // prints — `header.barInfo`, an array of field ids. Unlike this key it is
    // DELIBERATELY NOT DECLARED HERE, because it is a LIVE default rather than a
    // frozen one: see `barInfoFields.js::DEFAULT_BAR_INFO_FIELDS` for the
    // measured reason a live default declared in the schema can never be changed
    // again.
    // Per-item colors for the header/legend readouts. Each key is unset (absent) by
    // default = keep the item's built-in color; a hex here overrides that one item.
    // Day change is a pair (up-day / down-day). Keys: dayChangeUp, dayChangeDown,
    // marketCap, nextEarnings, uctRating, legend.
    colors: {},
  },

  // Moving-average overlays. `lineWidth`/`lineStyle` are per-overlay (the Indicators
  // tab edits them); when unset the renderer keeps its own defaults, so existing
  // stored blobs are unaffected. `offset` and `plotStyle` are declared here but NOT
  // yet honored by the renderer — both need series-level work in StockChart (offset
  // re-keys every point; plotStyle swaps the LWC series type). The Indicators tab
  // shows them disabled rather than pretending they work.
  overlays: [
    // `onTop`: false = the MA line sits BEHIND the candles (default); true = it
    // overlaps / draws in FRONT of them. Applied via LWC's per-series z-order
    // (setSeriesOrder) in StockChart — see the "Per-MA z-order" block.
    { enabled: true, type: 'EMA', period: 9,   color: '#4ade80', lineWidth: 1, lineStyle: 'solid', offset: 0, plotStyle: 'line', onTop: false },
    { enabled: true, type: 'EMA', period: 20,  color: '#f472b6', lineWidth: 1, lineStyle: 'solid', offset: 0, plotStyle: 'line', onTop: false },
    { enabled: true, type: 'SMA', period: 50,  color: '#60a5fa', lineWidth: 1, lineStyle: 'solid', offset: 0, plotStyle: 'line', onTop: false },
    { enabled: true, type: 'SMA', period: 200, color: '#fb923c', lineWidth: 1, lineStyle: 'solid', offset: 0, plotStyle: 'line', onTop: false },
    // SMA 5 REMOVED from the default set (owner decision 2026-08-27) — off the chart
    // AND its legend row. New slots would go on the END (mergeChartSettings merges
    // overlays POSITIONALLY, so a non-terminal insert shifts every stored blob).
  ],

  volume: {
    visible: true,
    // Volume bars share the candle palette (the app's --gain/--loss).
    upColor: '#2faf68',
    downColor: '#df4646',
    hvcEnabled: true,
    separatePane: false,
    paneHeightPct: 22,   // height of the separate volume pane, % of chart (8–45)
    // The readout at the top-left of the volume pane — `▏ Vol 9.1M`, plus any
    // series displayed in this pane. ⚰️ IT USED TO BE "$ Vol … Avg 50D …"; see
    // `maPeriod` directly below and `StockChart`'s volume-legend block.
    labelVisible: true,
    labelColor: '#9b9684',
    // The volume moving-average line. Was a prop (volumeMa) with a hardcoded color;
    // now a real editable indicator. period 0 = off.
    //
    // ⭐⭐ ZERO SINCE 2026-09-16, AND THE ZERO IS THE WHOLE POINT (owner §16):
    // *"I do NOT want Dollar Volume and Average 50-Day Volume automatically
    // bundled into the Volume pane… If the member wants a 50-day Average Volume,
    // they add it."* A default of 50 drew a line, and printed a reading for it, on
    // every chart in the product without anybody choosing either.
    //
    // ⛔⛔ AND IT REMOVES THE DEFAULT WITHOUT ERASING A CHOICE, WHICH IS THE
    // DISTINCTION §51 INSISTS ON. This is the MERGE BASE: a stored blob that
    // carries `volume.maPeriod` keeps whatever it carries, and every chart whose
    // settings have ever been saved through the modal carries it — `onChange`
    // persists the whole merged object. So a member who has a volume MA keeps it,
    // with their period and their colour, and nothing is rewritten. What changes
    // is the answer for a blob that never said anything: it now means "no volume
    // moving average" instead of "a 50-period one nobody asked for".
    //
    // ⚠️ THE MEMBER-FACING WAY BACK IS THE ORDINARY ONE. Add a Moving Average,
    // set Source to Volume, and `displayTarget`'s derived rule puts it in the
    // volume pane on volume's own scale — the same feature that averages price and
    // RSI, which is §17's whole ask.
    maPeriod: 0,
    maColor: 'rgba(168,162,144,0.55)',
    maLineWidth: 1,
    maLineStyle: 'solid',
    // Bar style: 'columns' = built-in full-slot HistogramSeries (the long-standing
    // look); 'histogram' = thin bars with a gap between each (ThinVolumeSeries
    // custom series, TC2000-style). Recreates the volume series on change.
    barStyle: 'columns',
    // Declared, not yet honored — swapping the volume pane between histogram/line/area
    // needs a series-type recreate in StockChart (same as overlays' plotStyle).
    plotStyle: 'histogram',
  },

  watermark: {
    visible: true,
    opacity: 0.07,
    color: '#a8a290',
    sizeScale: 1.25,   // 125% (owner default 2026-08-27)
    weight: 500,   // font weight (100–900); medium (owner default 2026-08-27)
    lines: { ticker: true, company: true, sector: true, industry: true, theme: true },
    x: 0.5,
    y: 0.5,
  },

  // UCT_DRAW_GOLD, not a retyped hex. The drawing layer's gold is #c9a84c (the
  // CANVAS gold), which is a different value from tokens.css's --ut-gold
  // (#dcbb5e, the chrome gold) - so a literal here is a value that can silently
  // drift from the one the renderer paints with.
  drawingDefaults: { color: UCT_DRAW_GOLD, width: 1, style: 'solid', fontSize: 13 },

  // ⭐⭐ B5 TASK 9 — THIS SECTION USED TO ENUMERATE FIFTEEN INDICATORS, AND IT IS
  // DOWN TO ONE. Ledger site #1, retired.
  //
  // The other fourteen are DEFINITIONS now (`engine/nativeRegistry`), and what a
  // chart has one of is an INSTANCE (`indicatorInstances`), not a section here
  // with an `enabled` flag. `mergeChartSettings` folds any v1 blob's fourteen
  // into instances on the next READ — see the migration at the bottom of this
  // file — so nothing is lost and nobody has to do anything.
  //
  // ⛔ `volumeProfile` IS NOT A LEFTOVER. It has no definition and never will:
  // it is a 2D canvas overlay, not an `addSeries` call, so no `plots[]` style can
  // express it and no flip touches it (`nativeRegistry.CARVED_OUT_INDICATOR_KEYS`
  // carries the decision and its expiry condition). Its surviving alone is what
  // makes this a RETIREMENT of the enumeration rather than a rename of it.
  indicators: {
    volumeProfile: { enabled: false, bins: 24, color: 'rgba(120,160,100,0.25)', pocColor: 'rgba(200,160,40,0.65)' },
  },
  // MarketSurge-style swing high/low price labels (rendered by swingLabelsPrimitive)
  swingLabels: {
    enabled: false,
    sensitivity: 'medium', // low | medium | high
    color: '#d4d0c4',
    tintByType: false,     // tint swing-high labels up-color, swing-low down-color
    upColor: '#4ade80',
    downColor: '#f87171',
    bgEnabled: true,       // draw the label's background box at all
    bg: null,              // the box color; null = match the canvas background
  },
  heikinAshi: false,
  logScale:   false,
  percentScale: false,
  comparisonSymbols: [], // Array<{ sym: string, color: string, enabled: boolean, scaleMode?, group? }>
  compareHideBase: false, // "Group only" — hide base candles/MAs/volume, show only comparisons
  // Event markers. earningsBeat/earningsMiss default to the candle up/down colors
  // (the app --gain / --loss) so the "E" badge matches the chart out of the box; both are
  // user-overridable (Markers tab) and also color the surprise rows in the popover.
  // `ipo` marks the very first trading day (IPO / first-listing) with a gold badge
  // on the first bar — but ONLY when that bar is actually the listing day, so its
  // presence means "this is the true start of history" and its absence means "more
  // history exists than is loaded." Default ON (at most one per chart, never noisy).
  markers: {
    earnings: false, splits: false, dividends: false, news: false, ipo: true,
    earningsBeat: '#2faf68', earningsMiss: '#df4646', ipoColor: '#dcbb5e',
  },
  // Previous-day High / Low / Close reference lines (TC2000-style), INTRADAY charts
  // only. Each line anchors at the candle that MADE that level (high candle / low
  // candle / the session's last candle for close) and extends to the current candle
  // as new bars form. Per-line: enabled, color, style ('solid'|'dashed'|'dotted'),
  // width (1-4). Default ON with the TC2000 palette (green high, red low, grey close).
  prevDayLevels: {
    high:  { enabled: true, color: '#3cb868', style: 'dashed', width: 1 },
    low:   { enabled: true, color: '#e74c3c', style: 'dashed', width: 1 },
    close: { enabled: true, color: '#9aa0a6', style: 'dotted', width: 1 },
  },
  countdown: false,
  showPatterns: false,
  // Right-axis last-value labels. `showPriceLabels` = the boxed last-price tag on
  // the main series (on by default — matches prior behavior). `showMaLabels` = a
  // colored last-value chip per moving average (opt-in, off by default).
  showPriceLabels: true,
  showMaLabels: false,
  // Dark-pool print bars overlaid on the chart (the Dark Pool page look, brought
  // to any chart). OFF by default — opt-in, paid-gated. Bar + label colors are
  // 8-digit hex so the color menu's opacity slider is stored inline.
  darkPool: { enabled: false, barColor: '#c9a84ccc', labelColor: '#c9a84c' },
  // The three UCT signature overlays (dark-pool price levels, GEX walls, options
  // flow signals). All OFF by default — they are opt-in, so an existing user's
  // chart is unchanged until they turn one on.
  signature: { darkPoolLevels: false, gexWalls: false, flowSignals: false },
  // Engine state (Phase B). Nothing writes these yet -- they exist first so a
  // read-merge-write cycle from an un-migrated surface can never destroy engine
  // data. mergeChartSettings' return is an explicit allow-list: a key absent
  // from it is silently dropped on EVERY read.
  //
  // ⭐ VERSION 2 (B5 Task 9): the blob stops enumerating indicators. A stored
  // blob BELOW 2 gets its `indicators.<id>` folded into `indicatorInstances`
  // once, at read time. See `mergeChartSettings`.
  settingsVersion: 2,
  indicatorInstances: [],
  /**
   * The member's VISUAL pane arrangement — pane keys, top to bottom, including
   * `'price'` and `'volume'`. See `engine/paneOrder.js`.
   *
   * ⛔ EMPTY IS NOT "NO PANES", IT IS "NO PREFERENCE", and that difference is the
   * whole backward-compatibility story: `resolvePaneOrder` COMPUTES the default
   * (Price · separate volume pane · stack) whenever this is empty, so every blob
   * written before the field existed renders exactly as it always did and nothing
   * is migrated on read.
   *
   * ⚰️ IT HAS TO BE HERE, NOT ONLY IN THE WRITER. `mergeChartSettings` returns a
   * hard ALLOW-LIST: a key absent from it is dropped on EVERY read. The
   * arrangement survived the settings write and then vanished the moment the blob
   * was reconstructed — measured in the pane harness, where save → reconstruct put
   * Price back on top. Same trap the note above records for `indicatorInstances`.
   */
  paneOrder: [],

  /**
   * The member's chosen pane SHARES, keyed by pane key. See `engine/paneSizes.js`.
   *
   * ⚰️ IT HAS TO BE HERE, NOT ONLY IN THE WRITER — the same reason `paneOrder`
   * does. `mergeChartSettings` returns an explicit ALLOW-LIST, so a key absent
   * from it is dropped on every read and a member's dragged separator would come
   * back from a reload at its default. Empty means "compute the default", which
   * is what every chart that has never been resized already does.
   */
  paneSizes: {},

  /**
   * The member's VISUAL order of the SERIES INSIDE each pane, keyed by pane key.
   * See `engine/paneSeriesOrder.js`.
   *
   * ⚰️⚰️ IT HAS TO BE HERE, AND THIS IS THE THIRD KEY TO LEARN IT THE SAME WAY.
   * `paneOrder` and `paneSizes` both carry the note above; this one was MEASURED
   * IN THE BROWSER before it was believed — an arrangement made in Chart
   * Settings survived every write, and `save blob` → `reconstruct` in the pane
   * harness put the original order straight back, because `mergeChartSettings`
   * returns a hard ALLOW-LIST and a key absent from it is destroyed on read.
   *
   * ⛔ EMPTY IS NOT "NO ORDER", IT IS "NO PREFERENCE". `resolvePaneSeriesOrder`
   * returns the incoming order untouched whenever a pane has no entry here, so
   * every blob written before this field existed renders exactly as it always
   * did and nothing is migrated on read.
   */
  paneSeriesOrder: {},
  // ⭐ B5 TASK 4 — `engineEnabled` STOOD HERE, AND IT IS DELETED, NOT FLIPPED.
  // Record: `docs/decisions/2026-08-04-engine-enabled-deleted.md`.
  //
  // It said "THE ENGINE LANDS DARK", and it never did that job: `mergeChartSettings`
  // answered the flag from the STORED BLOB, never from this declaration, so this
  // line was consulted by nothing and flipping it to `true` would have healed
  // nobody. Its one remaining job was to tell a MIGRATED-but-UN-FLIPPED definition
  // from a FLIPPED one — a state that exists only inside a migration and that B5
  // never creates, because every migration in this phase flips in the same commit.
  //
  // ⛔ Left `?? true` it would have read as live logic: a guard on a key nothing
  // writes, taking the OFF branch forever, next to a comment claiming it decides
  // whether a whole render path runs.
  hideDrawings: false,  // hide all drawings without deleting them
  extendedHoursShading: true,  // "Extended hours" toggle — ON shows pre/post-market price data + shading on intraday; OFF = regular session only (9:30–4:00 ET) with overnight gaps
  // ⭐ (2026-10-10) The chart type a BREADTH / indicator series draws with on this surface —
  // separate from `chartType`, so the Candles/Line button and Settings → Type on a breadth chart
  // never change how this surface draws stocks. New surfaces open breadth as candles.
  breadthChartType: 'candles',
  sessionView: 'regular',      // D/W/M "Regular Hours" vs "Include pre/post-market" preview candle — PERSISTED so the user's choice sticks across refreshes/sessions
  volumeOverlayIndicators: [],   // oscillator keys rendered inside the volume pane (left axis)

  theme: 'dark', // 'dark' | 'light'

  positionCalc: {
    // The calculator's own default: the one unset account size (constants/accountSizeDefault.json,
    // pinned to the server's UNSET_ACCOUNT_SIZE). It was 50,000, a third default (Round B fix 1).
    accountSize: ACCOUNT_SIZE_DEFAULTS.unsetAccountSize,
    riskPct: 1,           // % of account to risk per trade (default 1%)
  },

  preset: 'classic',
}

// ─── Presets ─────────────────────────────────────────────────────────────────

export const PRESETS = {
  classic: {
    label: 'Classic Dark',
    desc: 'UCT signature dark theme',
    swatch: '#1a1c17',
    settings: { ...CHART_DEFAULTS, preset: 'classic' },
  },
  oled: {
    label: 'OLED Black',
    desc: 'Pure black for AMOLED screens',
    swatch: '#000000',
    settings: {
      ...CHART_DEFAULTS,
      preset: 'oled',
      background: '#000000',
      textColor: '#666666',
      grid: { color: 'rgba(255,255,255,0.06)', visible: true },
      crosshair: { color: '#555555', style: 3 },
      candles: {
        upColor: '#00c853',
        downColor: '#ff1744',
        upBorder: '#00c853',
        downBorder: '#ff1744',
        upWick: '#00c853',
        downWick: '#ff1744',
      },
      volume: {
        visible: true,
        upColor: 'rgba(0,200,83,0.3)',
        downColor: 'rgba(255,23,68,0.3)',
        hvcEnabled: true,
      },
    },
  },
  tradingview: {
    label: 'TradingView',
    desc: 'Standard TradingView dark',
    swatch: '#131722',
    settings: {
      ...CHART_DEFAULTS,
      preset: 'tradingview',
      background: '#131722',
      textColor: '#787b86',
      grid: { color: 'rgba(42,46,57,0.5)', visible: true },
      crosshair: { color: '#787b86', style: 0 },
      candles: {
        upColor: '#26a69a',
        downColor: '#ef5350',
        upBorder: '#26a69a',
        downBorder: '#ef5350',
        upWick: '#26a69a',
        downWick: '#ef5350',
      },
      overlays: [
        { enabled: true, type: 'EMA', period: 9,   color: '#2196f3' },
        { enabled: true, type: 'EMA', period: 20,  color: '#e040fb' },
        { enabled: true, type: 'SMA', period: 50,  color: '#ff9800' },
        { enabled: true, type: 'SMA', period: 200, color: '#f44336' },
      ],
      volume: {
        visible: true,
        upColor: 'rgba(38,166,154,0.35)',
        downColor: 'rgba(239,83,80,0.35)',
        hvcEnabled: true,
      },
    },
  },
  light: {
    label: 'Light',
    desc: 'Clean white light theme',
    swatch: '#ffffff',
    settings: {
      ...CHART_DEFAULTS,
      preset: 'light',
      background: '#ffffff',
      textColor: '#555555',
      grid: { color: 'rgba(0,0,0,0.08)', visible: true },
      crosshair: { color: '#999999', style: 3 },
      candles: {
        upColor: '#26a69a',
        downColor: '#ef5350',
        upBorder: '#26a69a',
        downBorder: '#ef5350',
        upWick: '#26a69a',
        downWick: '#ef5350',
      },
      overlays: [
        { enabled: true, type: 'EMA', period: 9,   color: '#2196f3' },
        { enabled: true, type: 'EMA', period: 20,  color: '#e040fb' },
        { enabled: true, type: 'SMA', period: 50,  color: '#ff9800' },
        { enabled: true, type: 'SMA', period: 200, color: '#f44336' },
      ],
      volume: {
        visible: true,
        upColor: 'rgba(38,166,154,0.3)',
        downColor: 'rgba(239,83,80,0.3)',
        hvcEnabled: true,
      },
    },
  },
}

export const CHART_TYPE_OPTIONS = [
  ['candles', 'Candles'], ['hollow', 'Hollow'], ['bars', 'Bars'],
  ['hlc', 'HLC'], ['line', 'Line'], ['area', 'Area'],
]
