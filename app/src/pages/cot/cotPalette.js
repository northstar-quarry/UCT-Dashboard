// app/src/pages/cot/cotPalette.js — the COT series palette, ONE authority for
// the chart panes, the positioning rail and the chart's COT indicators.
//
// UCT Signature (owner 2026-11-30): the group hues come from the Breadth palette
// (breadth/signature/sigFormat.js SERIES) — no gold / mustard, gold is reserved
// for "you are here". What is drawn follows the member's app theme through
// useCotPalette.js: on a light surface each group ink is nudged to 3:1, and the
// price / open-interest neutrals become the body / muted text tokens.
import { SERIES } from '../breadth/signature/sigFormat'

export const SERIES_COLORS = {
  commercials:  SERIES[1],   // teal — the hedgers
  largeSpecs:   SERIES[2],   // violet — institutional trend money
  smallSpecs:   SERIES[0],   // blue — the crowd
  openInterest: '#c9c6be',   // warm grey — OI strip
}

// Brightened variants for the hover-synced active bar in each pane.
export const HOVER_COLORS = {
  commercials: '#6fd6ca',
  largeSpecs:  '#c0adf7',
  smallSpecs:  '#86b6f8',
}
