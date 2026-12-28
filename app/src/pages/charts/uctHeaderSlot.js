import { createContext, useContext, useLayoutEffect } from 'react'
import { ALERTS_V2 } from '../../alerts2/flag'

// UCT frame (owner 11-13): two places in the frame's title row a widget can draw into.
//  · row      — its top row (tabs, New) beside the icon when the widget is wide enough: the
//               chart's one-row header. null when narrow → render the row where it was.
//  · controls — the start of the window-control group, for its settings gear (gear · + ·
//               float · pop out · close, as on the chart). null outside the UCT frame.
// Widgets portal into these (createPortal), so their React tree, handlers and state stay put.
export const UctHeaderSlotContext = createContext({ row: null, controls: null, claim: null })
// `key` names WHICH row this is (the list picker's tabs vs an open list's name): the frame
// remembers the width each one needs, so switching views re-checks the fit for that view.
export function useUctHeaderSlot(key = 'row') {
  const ctx = useContext(UctHeaderSlotContext)
  const claim = ctx.claim
  useLayoutEffect(() => { claim?.(key) }, [claim, key])
  return ctx.row
}
export const useUctControlsSlot = () => useContext(UctHeaderSlotContext).controls
// true when the title row handed out is the TABBED slot's own row under the header (owner 11-14):
// the tab already names the widget, so a widget may skip a plain title there.
export const useUctRowIsSub = () => !!useContext(UctHeaderSlotContext).rowIsSub
// The title row at ANY width (the widget fits its row itself, e.g. the Theme Tracker folds
// some periods into a ▾ when narrow). null outside the UCT frame.
export function useUctHeaderSlotAlways(key = 'row') {
  const ctx = useContext(UctHeaderSlotContext)
  const claim = ctx.claim
  useLayoutEffect(() => { claim?.(key) }, [claim, key])
  return ctx.rowAlways ?? null
}

// Below this width the title row keeps just the icon + window controls (two rows).
export const UCT_ONE_ROW_MIN_W = 240

// Widgets whose header shows the icon alone, no name (owner 11-13: the Watchlist's star says
// it; Scanner shares its header). The name stays in the DOM for screen readers.
// Theme Tracker too (owner 11-13: its periods take the title row).
// Notebook too (owner 11-14: its title row says "Notebook", or the open note's path).
// Alerts v2 (owner 12-28): the Alerts title is built like the Watchlist's (icon, hairline, its own name in the row).
export const UCT_ICON_ONLY_TITLE = Object.freeze(['watchlist', 'scanner', 'themes', 'tradeExchangeNews', 'notebook', 'calendar', ...(ALERTS_V2 ? ['alerts'] : [])])

// ── Header size (owner 12-01) ────────────────────────────────────────────────────────────
// The frame's header row (height, title, tabs, icons, window buttons and whatever a widget
// portals into it) follows the widget's own Text size setting. A widget reports its text
// size as a SCALE against its default (1 = default) — WidgetHost turns that into the frame's
// --uhd-s, which ChartsWorkspace.module.css turns into the header's size. A widget with no
// text size setting reports nothing and keeps the default (compact) header.
export const UCT_HEADER_SCALE_MIN = 0.8
export const UCT_HEADER_SCALE_MAX = 1.45
export function clampHeaderScale(scale) {
  const n = Number(scale)
  if (!Number.isFinite(n) || n <= 0) return 1
  return Math.min(UCT_HEADER_SCALE_MAX, Math.max(UCT_HEADER_SCALE_MIN, n))
}
/** A widget's text size → its header scale. `px` = the chosen size, `basePx` = its default. */
export function headerScaleFor(px, basePx) {
  const n = Number(px)
  const b = Number(basePx)
  if (!Number.isFinite(n) || n <= 0 || !Number.isFinite(b) || b <= 0) return 1
  return clampHeaderScale(n / b)
}
/** Report this widget's header scale to its frame (no-op outside a frame). */
export function useUctHeaderScale(scale) {
  const set = useContext(UctHeaderSlotContext).setScale
  const s = clampHeaderScale(scale)
  useLayoutEffect(() => { set?.(s) }, [set, s])
  useLayoutEffect(() => () => { set?.(1) }, [set])
}
// The header's drawn size at the DEFAULT text size: ChartsWorkspace.module.css `--uhd-z` (0.88 × --uhd-s). Code that
// caches a header fit by width (the chart's row ladder) keys it on width ÷ this zoom: the width in header units.
export const UCT_HEADER_BASE_ZOOM = 0.88
export const uctHeaderZoom = (scale) => UCT_HEADER_BASE_ZOOM * clampHeaderScale(scale)
