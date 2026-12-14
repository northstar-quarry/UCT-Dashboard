// app/src/components/chart/closeDataGate.js
//
// ⚡ (2026-12-13, the click switch's render: StockChartBody 17-27 ms at 4x CPU, rig v2p-20261214T0333Z, 2.0 ms of it the
// close line) IS THE CLOSE SERIES DRAWN? `closeData` (chartDerived.closeDataOf: one point per bar of the full history) is
// what a line-family chart (line, area, ...) hands its main series. A candle, bar or HLC chart hands that series
// `ohlcData` and reads `closeData` nowhere else (StockChart: the two `isOhlcType(cs.chartType) ? ohlcData : closeData`
// reads), so on those charts it is not derived at all, by the chart or by the neighbor preparer. A change of chart type
// derives it at once (the memo is keyed on the type).
let _forced = false

/** Does a chart whose type is OHLC-drawn (`ohlcType`) need its close series? */
export function closeDataWanted(ohlcType) {
  return !ohlcType || _forced
}

/** Tests: derive the close series on every chart type, as before 2026-12-13 (the "before" side of a drawn-series rail). */
export function __forceCloseDataForTests(v) { _forced = !!v }
