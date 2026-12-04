/**
 * ECharts options for the Lab's small charts. Pure: (data, chrome) → option. The chrome is
 * `useChartChrome()` from Charts V2 so every canvas in the section reads the same theme.
 */
const FONT = 'Inter, system-ui, sans-serif'

/** Comparison inks: distinct in lightness as well as hue (today is always the text colour). */
export const COMPARE_INKS = ['#6aa8f7', '#e9a76a', '#4fc7b5', '#b49cf5', '#e27d9b', '#c9b458', '#7fd0e8', '#9aa4b2']

const axisCommon = chrome => ({
  axisLine: { show: false },
  axisTick: { show: false },
  axisLabel: { color: chrome.axis, fontSize: chrome.xs ?? 11, fontFamily: FONT },
  splitLine: { lineStyle: { color: chrome.grid } },
})

const tooltipCommon = chrome => ({
  trigger: 'axis',
  backgroundColor: chrome.tooltipBg,
  borderColor: chrome.tooltipBorder,
  textStyle: { color: chrome.label, fontSize: 12, fontFamily: FONT },
  axisPointer: { type: 'line', lineStyle: { color: chrome.axis, type: 'dashed' } },
  confine: true,
})

const pct = v => (v == null ? '—' : `${v > 0 ? '+' : ''}${v.toFixed(1)}%`.replace('-', '−'))

/** The S&P since 2008 with each episode marked. */
export function timelineOption({ dates, price, idxs, selected }, chrome) {
  const pts = idxs.map(i => ({ value: [dates[i], price[i]], i }))
  return {
    animation: false,
    grid: { left: 8, right: 8, top: 8, bottom: 22, containLabel: true },
    xAxis: { type: 'category', data: dates, boundaryGap: false, ...axisCommon(chrome), splitLine: { show: false },
      // one label per year, on its first session (an 'auto' interval repeated years: "2008 2008 2009")
      axisLabel: { ...axisCommon(chrome).axisLabel, formatter: d => d.slice(0, 4), hideOverlap: true,
        interval: (i, d) => i > 0 && dates[i - 1]?.slice(0, 4) !== d.slice(0, 4) && Number(d.slice(0, 4)) % 2 === 0 } },
    yAxis: { type: 'log', scale: true, show: false },
    tooltip: { show: true, trigger: 'item', backgroundColor: chrome.tooltipBg, borderColor: chrome.tooltipBorder,
      textStyle: { color: chrome.label, fontSize: 12, fontFamily: FONT },
      formatter: p => (p.seriesType === 'scatter' ? `Episode · ${p.value[0]}` : '') },
    series: [
      { type: 'line', data: price, showSymbol: false, silent: true, lineStyle: { width: 1.2, color: chrome.axis }, sampling: 'lttb' },
      {
        type: 'scatter', data: pts, symbolSize: 7,
        itemStyle: { color: chrome.heading, borderColor: chrome.surface ?? 'transparent', borderWidth: 1.5 },
        emphasis: { scale: 1.6 },
        markLine: selected == null ? undefined : {
          silent: true, symbol: ['none', 'none'], animation: false,
          lineStyle: { color: chrome.heading, type: 'solid', width: 1 }, label: { show: false },
          data: [{ xAxis: dates[selected] }],
        },
      },
    ],
  }
}

/** Median path with the middle half shaded, the episodes faint, and what any day did. */
export function pathOption({ aligned, base }, chrome) {
  const x = aligned.offsets
  const band = aligned.lo.map((lo, j) => (lo == null || aligned.hi[j] == null ? null : aligned.hi[j] - lo))
  const faint = aligned.paths.slice(0, 40).map((p, k) => ({
    type: 'line', data: p, showSymbol: false, silent: true, smooth: 0.3, z: 1,
    lineStyle: { width: 1, color: chrome.axis, opacity: 0.18 }, name: `ep${k}`, tooltip: { show: false },
  }))
  return {
    animation: false,
    grid: { left: 8, right: 12, top: 14, bottom: 22, containLabel: true },
    xAxis: { type: 'category', data: x, boundaryGap: false, ...axisCommon(chrome), splitLine: { show: false },
      axisLabel: { ...axisCommon(chrome).axisLabel, formatter: v => (Number(v) === 0 ? 'Day 0' : v > 0 ? `+${v}` : v), interval: 9 } },
    yAxis: { type: 'value', scale: true, ...axisCommon(chrome), axisLabel: { ...axisCommon(chrome).axisLabel, formatter: v => `${v}%` } },
    tooltip: { ...tooltipCommon(chrome), formatter: ps => {
      const k = ps[0]?.axisValue
      const rows = ps.filter(p => p.seriesName === 'Median' || p.seriesName === 'Any day')
        .map(p => `${p.marker}${p.seriesName} <b>${pct(p.value)}</b>`)
      return `Day ${k > 0 ? `+${k}` : k}<br/>${rows.join('<br/>')}`
    } },
    series: [
      ...faint,
      { type: 'line', data: aligned.lo, stack: 'iqr', stackStrategy: 'all', showSymbol: false, silent: true, lineStyle: { opacity: 0 }, name: 'lo', tooltip: { show: false }, smooth: 0.3 },
      { type: 'line', data: band, stack: 'iqr', stackStrategy: 'all', showSymbol: false, silent: true, lineStyle: { opacity: 0 }, name: 'iqr',
        areaStyle: { color: '#6aa8f7', opacity: 0.16 }, tooltip: { show: false }, smooth: 0.3 },
      { type: 'line', data: base, name: 'Any day', showSymbol: false, smooth: 0.3, z: 3,
        lineStyle: { width: 1.4, color: chrome.axis, type: 'dashed' }, itemStyle: { color: chrome.axis } },
      { type: 'line', data: aligned.median, name: 'Median', showSymbol: false, smooth: 0.3, z: 4,
        lineStyle: { width: 2.4, color: chrome.heading }, itemStyle: { color: chrome.heading },
        markLine: { silent: true, symbol: ['none', 'none'], label: { show: false },
          lineStyle: { color: chrome.axis, type: 'dotted' }, data: [{ xAxis: '0' }, { yAxis: 0 }] } },
    ],
  }
}

/** One measure, several periods lined up on day 0 (today drawn last, heaviest). */
export function multipleOption({ offsets, rows, unit }, chrome) {
  const fmt = v => (v == null ? '—' : unit === '%' ? `${v.toFixed(1)}%` : v.toFixed(Math.abs(v) >= 100 ? 0 : 1))
  return {
    animation: false,
    grid: { left: 8, right: 12, top: 10, bottom: 22, containLabel: true },
    xAxis: { type: 'category', data: offsets, boundaryGap: false, ...axisCommon(chrome), splitLine: { show: false },
      axisLabel: { ...axisCommon(chrome).axisLabel, formatter: v => (Number(v) === 0 ? 'Day 0' : v > 0 ? `+${v}` : v), interval: 19 } },
    yAxis: { type: 'value', scale: true, ...axisCommon(chrome),
      axisLabel: { ...axisCommon(chrome).axisLabel, formatter: v => (unit === '%' ? `${v}%` : v) } },
    tooltip: { ...tooltipCommon(chrome), formatter: ps => {
      const k = ps[0]?.axisValue
      return `Day ${k > 0 ? `+${k}` : k}<br/>${ps.map(p => `${p.marker}${p.seriesName} <b>${fmt(p.value)}</b>`).join('<br/>')}`
    } },
    series: rows.map(r => ({
      type: 'line', name: r.name, data: r.values, showSymbol: false, smooth: 0.35, z: r.today ? 5 : 2,
      lineStyle: { width: r.today ? 2.6 : 1.6, color: r.today ? chrome.heading : r.ink },
      itemStyle: { color: r.today ? chrome.heading : r.ink },
      ...(r.today ? {} : {}),
      markLine: r.first ? { silent: true, symbol: ['none', 'none'], label: { show: false },
        lineStyle: { color: chrome.axis, type: 'dotted' }, data: [{ xAxis: '0' }] } : undefined,
    })),
  }
}

/** Every session as a dot: x = one measure, y = another, colour = what the S&P did next. */
export function regimeOption({ points, today, trail, xLabel, yLabel, fmtX, fmtY, colourLabel }, chrome) {
  return {
    animation: false,
    grid: { left: 10, right: 18, top: 16, bottom: 34, containLabel: true },
    xAxis: { type: 'value', scale: true, name: xLabel, nameLocation: 'middle', nameGap: 26,
      nameTextStyle: { color: chrome.axis, fontSize: 11.5, fontFamily: FONT }, ...axisCommon(chrome) },
    yAxis: { type: 'value', scale: true, name: yLabel, nameLocation: 'middle', nameGap: 40,
      nameTextStyle: { color: chrome.axis, fontSize: 11.5, fontFamily: FONT }, ...axisCommon(chrome) },
    visualMap: {
      show: false, dimension: 2, min: -10, max: 10, seriesIndex: 0,
      inRange: { color: ['#e08a3c', '#e9c08f', '#c9d4e2', '#a7c9f7', '#5b9cf5'] },
      outOfRange: { color: chrome.axis },
    },
    toolbox: { show: false },   // the box tool is armed by the component; ECharts' own icons stay hidden
    brush: { toolbox: [], xAxisIndex: 0, throttleType: 'debounce', throttleDelay: 250,
      brushStyle: { color: 'rgba(160,170,185,0.12)', borderColor: chrome.axis } },
    tooltip: { trigger: 'item', backgroundColor: chrome.tooltipBg, borderColor: chrome.tooltipBorder,
      textStyle: { color: chrome.label, fontSize: 12, fontFamily: FONT },
      formatter: p => {
        if (p.seriesName === 'Today') return `<b>Today</b><br/>${xLabel} ${fmtX(p.value[0])}<br/>${yLabel} ${fmtY(p.value[1])}`
        if (p.seriesName !== 'Sessions') return ''
        const [x, y, r, d] = p.value
        return `<b>${d}</b><br/>${xLabel} ${fmtX(x)}<br/>${yLabel} ${fmtY(y)}<br/>${colourLabel} ${pct(r)}`
      } },
    series: [
      { name: 'Sessions', type: 'scatter', data: points, symbolSize: 4.5, large: false, // per-dot colours (visualMap) and the box select need the normal renderer
       
        itemStyle: { opacity: 0.55 }, emphasis: { scale: 2 } },
      { name: 'Trail', type: 'line', data: trail, showSymbol: false, silent: true, smooth: 0.3, z: 4,
        lineStyle: { color: chrome.heading, width: 2, type: 'dashed', shadowColor: 'rgba(0,0,0,0.85)', shadowBlur: 4 } },
      { name: 'Today', type: 'scatter', data: today ? [today] : [], symbolSize: 15, z: 6,
        itemStyle: { color: chrome.heading, borderColor: '#000', borderWidth: 2.5, shadowColor: 'rgba(0,0,0,0.8)', shadowBlur: 6 },
        label: { show: true, position: 'left', distance: 10, formatter: 'Today', color: chrome.heading, fontWeight: 700, fontSize: 12.5, fontFamily: FONT,
          backgroundColor: chrome.tooltipBg, borderColor: chrome.tooltipBorder, borderWidth: 1, borderRadius: 5, padding: [3, 7] } },
    ],
  }
}
