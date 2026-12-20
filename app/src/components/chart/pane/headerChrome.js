// A chart header's chrome from its canvas colour: the bundle of derived inks (canvasEntry), a chart's own canvas
// (chartTypeCanvasEntry) and the CSS variables a header scope sets from them (chromeStyleVars). Small on purpose, so a
// chart pane off /charts can paint its header as the board's chart does without the workspace's per-widget settings
// modules (pages/charts/widgetChrome.js re-exports all three for the board's hosts).

import { mergeChartSettings } from '../chartDefaults'
import { dividerFor, chromeFor, panelFor, toolbarFor } from '../../../utils/dividerColor'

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
  const cs = mergeChartSettings(chartSettingsPref)
  const canvas = chartsTheme === 'sunrise'
    ? '#eaf1fa'
    : (cs.bgMode === 'gradient' ? (cs.bgGradient?.top || cs.background) : cs.background)
  return canvasEntry(canvas)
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
