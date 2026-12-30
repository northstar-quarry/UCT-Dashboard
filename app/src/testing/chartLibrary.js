// Test helper: a stand-in for the drawing library (lightweight-charts) under the REAL chart (StockChart, ChartPane). It draws nothing and keeps
// what it was told: each chart's candles as they stand (`series[].points`), every state its candles have been in (`drawn`, in order), how
// often any series was set (`sets`) and how many price lines were made (`lines`; the ones that stand: `held`). `lib.charts` gets one entry a chart, `box` its element. `lib.paneHeight`: how tall
// the price pane says it is (300 when not set).
//   const lib = vi.hoisted(() => ({ charts: [] }))
//   vi.mock('lightweight-charts', async orig => (await import('<path>/testing/chartLibrary')).chartLibrary(await orig(), lib))
export function chartLibrary(real, lib) {
  const seriesOf = (chart, type) => {
    const s = {
      kind: type === real.CandlestickSeries ? 'candle' : 'other', points: [], visible: true,
      setData: d => { chart.sets += 1; s.points = Array.isArray(d) ? d.map(p => ({ ...p })) : []; if (s.kind === 'candle') chart.drawn.push(closes(s)) },
      update: p => { chart.sets += 1; const last = s.points.at(-1); if (last && String(last.time) === String(p.time)) s.points[s.points.length - 1] = { ...p }; else s.points.push({ ...p }); if (s.kind === 'candle') chart.drawn.push(closes(s)) },
      data: () => s.points, applyOptions: o => { if (typeof o?.visible === 'boolean') s.visible = o.visible }, options: () => ({}), priceScale: () => ({ applyOptions: () => {}, options: () => ({ autoScale: true }), width: () => 60 }),
      createPriceLine: o => { chart.lines += 1; const line = { applyOptions: n => { Object.assign(o, n) }, options: () => o }; chart.held.add(line); return line }, removePriceLine: line => { chart.held.delete(line) }, setMarkers: () => {}, attachPrimitive: () => {}, detachPrimitive: () => {},
      priceToCoordinate: () => 0, coordinateToPrice: () => 0, getPane: () => ({ paneIndex: () => 0, getSeries: () => [] }), priceFormatter: () => ({ format: x => String(x) }),
      dataByIndex: () => null, barsInLogicalRange: () => null, subscribeDataChanged: () => {}, unsubscribeDataChanged: () => {},
    }
    chart.series.push(s)
    return s
  }
  const closes = s => s.points.filter(p => Number.isFinite(p.close)).map(p => p.close).join()
  return { ...real, createSeriesMarkers: () => ({ setMarkers: () => {}, detach: () => {} }), createChart: box => {
    const chart = { box, series: [], drawn: [], sets: 0, lines: 0, held: new Set(), range: null, told: new Set() }
    lib.charts.push(chart)
    const add = type => seriesOf(chart, type)
    return {
      addSeries: add, addCandlestickSeries: () => add(real.CandlestickSeries), addHistogramSeries: () => add(null), addLineSeries: () => add(null), addAreaSeries: () => add(null), addBarSeries: () => add(null),
      removeSeries: () => {}, applyOptions: () => {}, priceScale: () => ({ applyOptions: () => {}, options: () => ({ autoScale: true }), width: () => 60 }), options: () => ({}),
      timeScale: () => ({
        applyOptions: () => {}, fitContent: () => {}, setVisibleLogicalRange: r => { chart.range = r ? { from: r.from, to: r.to } : null; for (const h of [...chart.told]) h(chart.range) },
        getVisibleLogicalRange: () => chart.range, setVisibleRange: () => {}, getVisibleRange: () => null, scrollToPosition: () => {}, scrollPosition: () => 0,
        subscribeVisibleLogicalRangeChange: h => chart.told.add(h), unsubscribeVisibleLogicalRangeChange: h => chart.told.delete(h), subscribeVisibleTimeRangeChange: () => {}, unsubscribeVisibleTimeRangeChange: () => {},
        subscribeSizeChange: () => {}, unsubscribeSizeChange: () => {}, timeToCoordinate: () => 0, coordinateToTime: () => null, coordinateToLogical: () => 0, logicalToCoordinate: () => 0, resetTimeScale: () => {}, options: () => ({}), width: () => 600, height: () => 24,
      }),
      paneSize: () => ({ width: 600, height: 300 }), panes: () => [{ getHeight: () => lib.paneHeight ?? 300, setHeight: () => {}, getStretchFactor: () => 1, setStretchFactor: () => {}, getHTMLElement: () => document.createElement('div'), getSeries: () => [], paneIndex: () => 0 }],
      subscribeCrosshairMove: () => {}, unsubscribeCrosshairMove: () => {}, subscribeClick: () => {}, unsubscribeClick: () => {}, subscribeDblClick: () => {}, unsubscribeDblClick: () => {},
      setCrosshairPosition: () => {}, clearCrosshairPosition: () => {}, resize: () => {}, remove: () => {}, takeScreenshot: () => document.createElement('canvas'), chartElement: () => document.createElement('div'), autoSizeActive: () => false,
    }
  } }
}

/** The candles' prices in the chart drawn inside `el` (each once), as they stand now. */
export const pricesIn = (lib, el) => [...new Set((lib.charts.filter(c => el?.contains(c.box)).at(-1)?.series.filter(s => s.kind === 'candle').at(-1)?.points || []).map(p => p.close).filter(Number.isFinite))]

/** How many of the chart's other series (volume, averages) are switched off: 0, until the member hides every indicator (Alt+Shift+I). */
export const hiddenIn = (lib, el) => (lib.charts.filter(c => el?.contains(c.box)).at(-1)?.series || []).filter(s => s.kind === 'other' && !s.visible).length
