// The colours a trade is drawn in on a price chart, the same on every chart the Journal marks: a symbol's chart, the
// trade page, the replay, a board's chart. A buy and a win are the member's up colour, a sell and a loss the down colour,
// a flat exit says neither. Where it was bought and its stop keep a plan's own rule (planColors.js: gold, and the loss
// colour), so a trade and its plan read the same.
//
// A canvas cannot read `var()`, so these are the tokens' values now: a piece on the page asks through useTradeInk.js,
// which asks again when the theme or the member's chart changes. `canvas` is the colour of the chart they are drawn on
// (planColors.js onChart).
// The hook is a file of its own: it knows the member's chart, and with it the whole chart engine (780 KB). The Journal's
// lists take these plain colours, so its first page does not carry a chart (__tests__/entryExcludesChartEngine.test.js).
import { onChart } from './planColors'

export function tradeInk(canvas = null) {
  const up = onChart('--gain', canvas), down = onChart('--loss', canvas), flat = onChart('--text-muted', canvas)
  return { buy: up, sell: down, win: up, loss: down, flat, best: up, worst: down, entry: onChart('--ut-gold', canvas), stop: down, exit: flat }
}
/** An exit's colour from the trade's result. */
export const exitInk = (result, ink) => (result === 'Win' ? ink.win : result === 'Loss' ? ink.loss : ink.flat)
