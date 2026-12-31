// A chart header's chrome from its canvas colour: the bundle of derived inks (canvasEntry), a chart's own canvas
// (chartTypeCanvasEntry) and the CSS variables a header scope sets from them (chromeStyleVars). Small on purpose, so a
// chart pane off /charts can paint its header as the board's chart does without the workspace's per-widget settings
// modules (pages/charts/widgetChrome.js re-exports all three for the board's hosts).

import { mergeChartSettings } from '../chartDefaults'
import { dividerFor, chromeFor, panelFor, toolbarFor, parseColor, luminance } from '../../../utils/dividerColor'
import { HEADER_TITLE_WHITE } from './headerDefaultColors'

// The chrome-variable bundle derived from a single canvas color.
export function canvasEntry(canvas) {
  return {
    canvas,
    divider: dividerFor(canvas),
    dividerStrong: dividerFor(canvas, { strong: true }),
    chrome: chromeFor(canvas),
    panel: panelFor(canvas),
    rowHover: toolbarFor(canvas)?.bg,
  }
}

/** The TYPE-level canvas entry for a chart widget — what an UNCUSTOMIZED chart
 *  paints, derived from the user's global `chart_settings`.
 *
 *  Extracted because a SECOND host now builds a `widgetCanvasByType` map (the
 *  breadth drill board). Two copies of this derivation would be free to drift,
 *  and the symptom would be quiet: a drill chart wearing a different frame from
 *  the identical chart on /charts. Note that watchlists deliberately have NO
 *  type-level entry — their appearance is fully per-widget and resolves through
 *  `widgetOwnChrome`/`widgetCanvasById` — so a host hosting only a chart and a
 *  watchlist needs exactly this one. */
export function chartTypeCanvasEntry(chartSettingsPref, chartsTheme) {
  return canvasEntry(chartCanvasColor(mergeChartSettings(chartSettingsPref), chartsTheme))
}

/** The colour a chart's frame stands on (`--widget-canvas`): its background, or the top of a gradient. */
export function chartCanvasColor(cs, chartsTheme) {
  if (chartsTheme === 'sunrise') return '#eaf1fa'
  return cs?.bgMode === 'gradient' ? (cs.bgGradient?.top || cs.background) : cs?.background
}

// The CSS variables a frame sets from a canvas entry (canvasEntry / chartTypeCanvasEntry / widgetOwnChrome): the
// header canvas, its hairlines, the text and accent on it, and (with `panel`) the popups floated over it. ONE list,
// read by WidgetHost (every /charts widget frame, and its bottom-docked header) and by a multi chart cell's header,
// so the cell's header is painted exactly as the main chart's is (owner 2026-12-19). undefined with no canvas.
export function chromeStyleVars(chrome, { panel = true } = {}) {
  if (!chrome?.canvas) return undefined
  return {
    '--widget-canvas': chrome.canvas,
    ...(chrome.divider ? { '--widget-divider': chrome.divider } : {}),
    ...(chrome.dividerStrong ? { '--widget-divider-strong': chrome.dividerStrong } : {}),
    // Text/accent for chrome sitting on the canvas — session toggle, market clock.
    // Gold on white is barely legible, so the accent darkens with the canvas too.
    ...(chrome.chrome ? {
      '--widget-text': chrome.chrome.text,
      '--widget-text-strong': chrome.chrome.textStrong,
      '--widget-accent': chrome.chrome.accent,
      '--widget-accent-bg': chrome.chrome.accentBg,
      '--widget-row-hover': chrome.rowHover,
    } : {}),
    // The clock's hover popup floats over the canvas, so it matches it like the
    // chart's own legend panels do.
    ...(panel && chrome.panel ? {
      '--widget-popup-bg': chrome.panel.bg,
      '--widget-popup-border': chrome.panel.border,
    } : {}),
  }
}

/** The chart HEADER's ink on a dark canvas: the site's own white / light grey, not the canvas-derived warm greys
 *  (chromeFor) the rest of a widget's chrome uses. ONE value for every chart header: the /charts board widget
 *  (WidgetHost), a multi chart cell and every chart pane's own header scope (owner 2026-12-20: the multi chart
 *  header was still "not the same style": its timeframes, session pill and gear wore #9b9684, the board #cfcac0). */
export const SITE_HEADER_INK = Object.freeze({
  '--widget-text': 'var(--text-muted, #cfcac0)',
  '--widget-text-strong': 'var(--text-bright, #f8f7f3)',
  // the chart title's built-in white (headerDefaultColors, owner 11-16) on a dark header
  '--chart-title-ink': HEADER_TITLE_WHITE,
})

/** True when the header sits on a dark canvas (no known canvas = the dark default). */
export function isDarkCanvas(canvas) {
  const rgb = canvas ? parseColor(canvas) : null
  return !rgb || luminance(rgb) <= 0.5
}

/** The ground of a light chart's header on a LIGHT app theme: the chart's own colour, never the page's white panel, which
 *  changed with every app theme (owner 2026-12-30; ChartsWorkspace.module.css). `initial` = no such canvas, so a dark chart inside another chart's frame does not take that one's. */
export function lightHeadVars(canvas) {
  return { '--chart-light-canvas': isDarkCanvas(canvas) ? 'initial' : canvas }
}

/** A chart header's style vars: the canvas's chrome, with the site's header ink on a dark canvas. */
// ⛔ (12-20, a LIGHT main chart) the title's built-in ink is the header's own strong text on a light canvas: the fixed white
// title was near-invisible on a cream header (multi chart cells, breadth grid cards). Set on EVERY header scope, light or
// dark, so a header never inherits another scope's title ink.
export function chartHeaderStyleVars(chrome, opts) {
  const base = chromeStyleVars(chrome, opts)
  if (isDarkCanvas(chrome?.canvas)) return { ...(base || {}), ...SITE_HEADER_INK, ...lightHeadVars(chrome?.canvas) }
  return base ? { ...base, '--chart-title-ink': base['--widget-text-strong'] || 'var(--widget-text-strong)', ...lightHeadVars(chrome.canvas) } : base
}
