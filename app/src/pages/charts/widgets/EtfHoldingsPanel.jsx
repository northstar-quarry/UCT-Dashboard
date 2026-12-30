// View Holdings: the Watchlist widget floating over the canvas, showing a fund's (or a UCT index's) holdings
// (EtfHoldingsResults, WatchlistWidget's `etfHoldings` source). Linked to the chart it was opened on.
import { useMemo } from 'react'
import { createPortal } from 'react-dom'
import FloatingListWindow from '../FloatingListWindow'

const WIDTH = 560, HEIGHT = 560

/** `link`: the chart's own { group, look, rect } (chartLink.js). `host`: the element it is drawn in. */
export default function EtfHoldingsPanel({ sym, link = null, host = null, onClose }) {
  const opts = useMemo(() => ({ source: 'etfHoldings', etf: sym }), [sym])
  return createPortal(
    <FloatingListWindow type="watchlist" opts={opts} link={link} width={WIDTH} height={HEIGHT} onClose={onClose} />,
    host || document.body,
  )
}
