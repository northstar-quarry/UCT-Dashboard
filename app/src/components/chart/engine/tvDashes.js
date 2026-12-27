// app/src/components/chart/engine/tvDashes.js — engine 152
//
// ⭐⭐ THE DASHES TRADINGVIEW DRAWS, READ OFF ITS OWN PIXELS (`hist-check-499` and `-500`, widths 1 to 4). In line widths:
//   dashed   5 on, 6 off, wherever it is written: a level, a plot, a line, a box's border, a polyline;
//   dotted   1 on, 3 off for a level or a plot; 1 on, 2 off for a line, a box's border or a polyline.
// ⚰️ A level's and a plot's were the chart library's own (2 on, 2 off; 1 on, 1 off), and a drawing's the same few pixels at every width.

/** The chart library's numbers for the two styles `scripts/chartLibraryPatch.mjs` adds to it. */
export const TV_DASHED = 5
export const TV_DOTTED = 6

/** A Pine script's own dashed (the library's 2) or dotted (1) line, as TradingView spaces it; any other style as it came. */
export const tvLineStyle = (style) => (style === 2 ? TV_DASHED : style === 1 ? TV_DOTTED : style)

/** Is this document translated from Pine? (`meta.pineVersion`: null for a script that names no version.) */
export const isPineDocument = (def) => !!(def && def.meta && Object.prototype.hasOwnProperty.call(def.meta, 'pineVersion'))

/** A drawing's dash at its own width. */
const DRAWING = Object.freeze({ dashed: Object.freeze([5, 6]), dotted: Object.freeze([1, 2]) })
export const drawingDash = (style, width) => (Object.prototype.hasOwnProperty.call(DRAWING, style) ? DRAWING[style].map((n) => n * width) : [])
