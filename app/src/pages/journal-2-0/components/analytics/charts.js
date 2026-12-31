/**
 * The Insights charts' look: the member's own colours (lib/chartInk.js), money with its sign first, whole words along the
 * axis, and the bars every section draws the same way.
 */
import { useMemo } from 'react'
import { money, moneySigned } from '../../../../lib/journal-2-0'
import { useChartKit } from '../../lib/chartInk'

/** A figure on a money axis: "-$10,000". Every money chart is blurred in privacy mode (Chart.jsx, `money`). */
export function axisMoney(v) {
  const n = Math.abs(v)
  return `${v < 0 ? '-' : ''}$${n < 10 && n % 1 ? n.toFixed(2) : Math.round(n).toLocaleString('en-US')}`
}

/**
 * The room a money axis needs at the left of charts that must stand exactly under each other, where each cannot measure its
 * own. `values`: the furthest each of them reaches; the axis' last step may lie half as far again.
 */
export const moneyRoom = (...values) => 18 + 7 * Math.max(...values.map((v) => axisMoney(v * 1.5).replace(/,/g, '').length))

/** Dollars in a chart's tip. Only for a chart marked `money`: privacy mode blurs that one and takes its tips away. */
export const tipMoney = (v, { signed = false } = {}) => (signed ? moneySigned(v) : money(v))
/** Text for a chart's tip, which is written as HTML. */
export const tipText = (v) => String(v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
export const tipLines = (head, ...lines) => [`<b>${tipText(head)}</b>`, ...lines.filter(Boolean).map(tipText)].join('<br/>')

export function useKit() {
  const kit = useChartKit()
  return useMemo(() => {
    const { ink } = kit
    // The font is named here too: room for the words is measured from the axis' own style, not from the chart's.
    const label = { color: ink.text, fontSize: 11, fontFamily: kit.base.textStyle.fontFamily }
    const value = { type: 'value', axisLine: { show: false }, axisTick: { show: false }, splitLine: { lineStyle: { color: ink.rule } }, axisLabel: label, splitNumber: 4 }
    return {
      ink,
      base: {
        ...kit.base,
        animation: false,
        grid: { left: 1, right: 10, top: 12, bottom: 4, containLabel: true },
        tooltip: { ...kit.base.tooltip, trigger: 'axis', padding: [8, 10], textStyle: { color: ink.bright, fontSize: 12 }, axisPointer: { type: 'line', lineStyle: { color: ink.edge, type: 'solid' } } },
      },
      // The words stay under the chart when a bar goes below the zero line. A month may have its year below it: left alone, the library takes
      // the height of a line from the width of a Chinese character, and on a computer without one the year lay on the month (2026-12-30).
      category: { type: 'category', axisLine: { show: false, onZero: false }, axisTick: { show: false }, axisLabel: { ...label, lineHeight: 14, hideOverlap: true } },
      money: { ...value, axisLabel: { ...label, formatter: axisMoney } },
      count: { ...value, minInterval: 1 },
      share: { ...value, min: 0, max: 1, interval: 0.25, axisLabel: { ...label, formatter: (v) => `${Math.round(v * 100)}%` } },
    }
  }, [kit])
}

/**
 * The axis of a line that runs over `data` (days, trades): its first and its last name, and up to three evenly between them.
 * A name that would come close to its neighbour is left out.
 */
export function lineAxis(kit, data, word) {
  const at = [...new Set([0, 0.25, 0.5, 0.75, 1].map((f) => Math.round(f * (data.length - 1))))]
  return {
    ...kit.category, data, boundaryGap: false,
    axisLabel: { ...kit.category.axisLabel, formatter: word, customValues: at, textMargin: [0, 10], showMinLabel: true, showMaxLabel: true, alignMinLabel: 'left', alignMaxLabel: 'right' },
  }
}

const FIVE = 5
/** The same chart on a narrow card: there a line keeps three of its five names, the first, the middle and the last. */
export function onNarrow(option) {
  const axes = [option.xAxis].flat()
  const at = axes.map((x) => x?.axisLabel?.customValues).map((v) => (v?.length === FIVE ? v : null))
  if (!at.some(Boolean)) return option
  const names = (pick) => ({ xAxis: at.map((v) => (v ? { axisLabel: { customValues: pick(v) } } : {})) })
  return { ...option, media: [{ query: { maxWidth: 420 }, option: names((v) => [v[0], v[2], v[4]]) }, { option: names((v) => v) }] }
}

/** The zero line, where bars go both ways. */
export const zeroLine = (ink) => ({ silent: true, symbol: 'none', label: { show: false }, lineStyle: { color: ink.edge, type: 'solid', width: 1 }, data: [{ yAxis: 0 }] })

/**
 * Bars. `rows`: `{ name, value, ink? }`; without an ink of its own a bar wears the member's up or down colour. `axis`: 'money'
 * or 'count'. `tip(row)`: the lines of its tip. `every`: each name is written, none left out for room. Up to eight names are
 * all written where they do not touch. `borders`: what stands before the first bar, between one bar and the next and after the
 * last, written there and not under the bars.
 */
export function barsOption(kit, rows, { axis = 'money', tip, every = false, borders = null }) {
  const { ink } = kit
  const label = kit.category.axisLabel
  const under = { ...kit.category, data: rows.map((r) => r.name), axisLabel: { ...label, interval: every || rows.length <= 8 ? 0 : 'auto', hideOverlap: !every } }
  return {
    ...kit.base,
    tooltip: { ...kit.base.tooltip, axisPointer: { type: 'shadow', shadowStyle: { color: ink.rule } }, formatter: (p) => tip(rows[p[0].dataIndex]) },
    xAxis: !borders ? under : [
      { ...under, axisLabel: { show: false } },
      { ...kit.category, type: 'value', position: 'bottom', min: 0, max: rows.length, interval: 1, splitLine: { show: false }, axisPointer: { show: false }, axisLabel: { ...label, formatter: (i) => borders[i] ?? '', alignMinLabel: 'left', alignMaxLabel: 'right' } },
    ],
    yAxis: kit[axis],
    series: [{
      type: 'bar', barMaxWidth: borders ? 64 : 26, barCategoryGap: borders ? '10%' : '28%',
      data: rows.map((r) => ({ value: r.value, itemStyle: { color: r.ink || (r.value < 0 ? ink.down : ink.up), borderRadius: r.value < 0 ? [0, 0, 3, 3] : [3, 3, 0, 0] } })),
      markLine: rows.some((r) => r.value < 0) ? zeroLine(ink) : undefined,
    }],
  }
}
