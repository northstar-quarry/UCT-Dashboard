// tools/vendor_harness/listing_witness.mjs
//
// WHERE A SYMBOL'S HISTORY STARTS, FOR THE CHARTS A CAPTURE HAS PROVED IT ON.
//
// A capture says "my first bar is the listing" only when the tool that took it asserted that. Dozens taken by the
// batch route assert nothing ("not asserted") although they open on the very bar another capture of the same chart
// proved to be TradingView's bar 0, and every script drawn bar by bar was then left ungraded on them
// (`runtime:history-start`). A row here is that proof, shared: same symbol, same session, same timeframe, same first bar.
//
// ⛔ A row needs a WITNESS: a capture that asserts the listing AND whose own `plot(bar_index)` control row reads 0 on its
// first bar. An assertion alone is not enough (`history_claim.mjs`: twelve of them were wrong).
// ⛔ Daily, weekly and monthly only: an intraday chart opens where the plan's bar limit cuts it, and counts from 0 there.
// `historyClaim.test.js` reads every witness again and refuses a row it does not prove.
export const LISTING_WITNESS = Object.freeze([
  { symbol: 'NYSE:RDDT', session: '0930-1600', timeframe: '1D', firstBar: 1711027800, witness: 'h3-alma-v4-rddt-1d-2026-10-02' },
  { symbol: 'AMEX:SPY', session: '0930-1600', timeframe: '1D', firstBar: 728317800, witness: 'rs-arm-label-last-bar-spy-1d-2026-11-15' },
  { symbol: 'AMEX:SPY', session: '0930-1600', timeframe: '1W', firstBar: 727972200, witness: 'vw-bar-origin-spy-1w-2026-10-02' },
  { symbol: 'AMEX:SPY', session: '0930-1600', timeframe: '1M', firstBar: 725898600, witness: 'vw-bar-origin-spy-1m-2026-10-02' },
  { symbol: 'NASDAQ:AAPL', session: '0930-1600', timeframe: '1D', firstBar: 345479400, witness: 's2-breakout-stop-aapl-1d-2026-12-12' },
  { symbol: 'NYSE:BRK.A', session: '0930-1600', timeframe: '1D', firstBar: 299856600, witness: 'vw-deadband-ticks-brk-a-1d-2026-11-15' },
  { symbol: 'BITSTAMP:BTCUSD', session: '24x7', timeframe: '1D', firstBar: 1313625600, witness: 'vw-time-close-tf-bitstamp-btcusd-1d-2026-09-30' },
  { symbol: 'FX:EURUSD', session: '1700-1700', timeframe: '1D', firstBar: 31788000, witness: 'vw-time-close-tf-fx-eurusd-1d-2026-10-01' },
])

/** The row that proves this capture's first bar is the listing, or null. */
export function listingWitnessOf(capture) {
  const rows = capture && capture.bars && Array.isArray(capture.bars.rows) ? capture.bars.rows : []
  const s = capture && capture.symbol
  if (!rows.length || !s || typeof s !== 'object') return null
  return LISTING_WITNESS.find((w) => w.symbol === s.full_name && w.session === s.session
    && w.timeframe === capture.timeframe && w.firstBar === rows[0][0]) || null
}
