// The colours a trade is drawn in on a price chart, the same on every chart the Journal marks: a symbol's chart, the
// trade page, the replay, a board's chart. A buy and a win are the member's up colour, a sell and a loss the down colour,
// a flat exit says neither. Where it was bought and its stop keep a plan's own rule (planColors.js: gold, and the loss
// colour), so a trade and its plan read the same.
//
// A canvas cannot read `var()`, so these are the tokens' values now: a piece on the page asks through useTradeInk.js,
// which asks again when the theme or the member's chart changes.
// The hook is a file of its own: it knows the member's chart, and with it the whole chart engine (780 KB). The Journal's
// lists take these plain colours, so its first page does not carry a chart (__tests__/entryExcludesChartEngine.test.js).
// The Charts page loads this file at its start (the dots of the member's own trades), so it stays this small.
import { ensureContrast, isLightSurface, resolveThemeColor } from '../../../lib/theme'

/** The dark themes' own up and down colours, per pair a member can pick (tokens.css, pinned by planColors.canvas.test.js). */
export const DARK_PAIR = Object.freeze({ 'green-red': ['#2faf68', '#df4646'], 'blue-orange': ['#2f9bff', '#ff8c1a'], 'red-green': ['#df4646', '#2faf68'] })
/** ...and their gold and their muted ink: what a line with no meaning of its own is drawn in where no page can be read. */
export const GOLD_FALLBACK = '#dcbb5e'
export const MUTED_FALLBACK = '#cfcac0'
const darkValue = (token) => {
  // `data-updown` is only ever one of the pairs' own names, or not there (lib/displayPrefs.js applyUpDown)
  const [up, down] = DARK_PAIR[globalThis.document?.documentElement.dataset.updown || 'green-red']
  return { '--gain': up, '--loss': down, '--ut-gold': GOLD_FALLBACK, '--text-muted': MUTED_FALLBACK }[token]
}

/** A token's colour for something drawn ON A PRICE CHART. `canvas` is the chart's own colour (useChartCanvas.js), which does
 *  not follow the app theme: on a light page it is usually a dark chart, where the light theme's dark red stop and dark gold
 *  entry could hardly be seen. There a token reads as it does in the dark themes; on any other chart it is the page's colour,
 *  moved only as far as it takes to be seen. With no `canvas` it is the page's colour as it is. */
export function onChart(token, canvas = null) {
  const live = resolveThemeColor(token, darkValue(token))
  if (!canvas) return live
  const darkOnLight = !isLightSurface(canvas) && isLightSurface(resolveThemeColor('--bg', '#000000'))
  return ensureContrast(darkOnLight ? darkValue(token) : live, canvas)
}

export function tradeInk(canvas = null) {
  const up = onChart('--gain', canvas), down = onChart('--loss', canvas), flat = onChart('--text-muted', canvas)
  return { buy: up, sell: down, win: up, loss: down, flat, best: up, worst: down, entry: onChart('--ut-gold', canvas), stop: down, exit: flat }
}
/** An exit's colour from the trade's result. */
export const exitInk = (result, ink) => (result === 'Win' ? ink.win : result === 'Loss' ? ink.loss : ink.flat)
