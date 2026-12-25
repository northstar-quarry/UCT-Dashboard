// app/src/components/chart/engine/objectPriceMap.js
//
// ⭐⭐ (2026-12-12, lane V) WHICH PANE, AND WHOSE PRICE SCALE, A DRAWN LABEL, LINE OR BOX STANDS ON.
// ⚰️ An indicator in a pane of its own had its drawings placed by the CANDLES' price scale: a label at a volume of 613,382
// went 43 million pixels off the plot. Every drawing outside the price chart was invisible, since the first day.
// A drawing is placed by the scale its own indicator draws on, in the pane it draws in. `force_overlay = true` is Pine's way
// to ask for the price chart from there, and those go to the candles.
import { objectPriceHost } from './placement.js'

const paneOf = (s) => { try { return s && s.getPane ? s.getPane() : null } catch { return null } }
export const paneIndexOf = (s) => { const p = paneOf(s); try { return p && p.paneIndex ? p.paneIndex() : 0 } catch { return 0 } }
const shown = (s) => { try { return s.options().visible !== false } catch { return false } }

/** The series whose price scale places this instance's drawings: its own scale's, else its own pane's, else the candles. */
export function drawingHost(mine, candles) {
  const onOwnScale = objectPriceHost(mine, null)
  if (onOwnScale) return onOwnScale
  const main = paneIndexOf(candles)
  const own = (Array.isArray(mine) ? mine : []).map((b) => b && b.series).filter((s) => s && paneOf(s) && paneIndexOf(s) !== main)
  return own.find(shown) || own[0] || candles
}

/** A price → the container's own pixels (a series answers from its own pane's top), and the pane it is kept inside.
 *  @param rectOf `(pane) => {top, height} | null`, in the container's pixels */
const priceMapOf = (series, rectOf) => {
  const band = rectOf(paneOf(series))
  const top = band ? band.top : 0
  return { series, band, toY: (p) => { const y = series.priceToCoordinate(p); return y === null || y === undefined ? null : y + top } }
}

/** The series this instance's drawings are placed by, and the candles where that is not the price chart (else null). */
export function drawingHosts(mine, candles) {
  const own = drawingHost(mine, candles)
  return { own, over: paneIndexOf(own) === paneIndexOf(candles) ? null : candles }
}

/**
 * Where one instance's drawings go: `own` (its pane, its scale) and, when that is not the price chart, `over` (the price
 * chart, for what asked for it). `follow` is every series whose scale those two read.
 */
export function drawingMaps(mine, candles, rectOf) {
  const { own: host, over: onPrice } = drawingHosts(mine, candles)
  const own = priceMapOf(host, rectOf)
  const over = onPrice ? priceMapOf(candles, rectOf) : null
  return { own, over, follow: over ? [host, candles] : [host] }
}

const SPLIT = ['lines', 'labels', 'boxes', 'polylines']
/** An indicator's own pane holds no candles, so its labels have none to stand clear of (`objectLabelSpread.js`). */
const noCandles = (state) => (state.labelBars ? { ...state, labelBars: [] } : state)

/** `state` as `[what the indicator's own pane holds, what stands on the price chart]` (what asked for it, and a strategy's
 *  trade marks, which are fills at the stock's own prices); the second is null when there is nothing for it. */
export function splitOverlay(state) {
  const marks = state.tradeMarkers || []
  if (!marks.length && !SPLIT.some((k) => (state[k] || []).some((o) => o.overlay === true))) return [noCandles(state), null]
  const part = (want) => Object.fromEntries(SPLIT.map((k) => [k, (state[k] || []).filter((o) => (o.overlay === true) === want)]))
  const over = new Set((state.lines || []).filter((l) => l.overlay === true).map((l) => l.id))
  const fills = state.fills || []
  return [{ ...noCandles(state), ...part(false), tradeMarkers: [], fills: fills.filter((f) => !over.has(f.a)) },
    { ...state, ...part(true), tables: [], fills: fills.filter((f) => over.has(f.a)) }]
}
