/**
 * (2026-12-28) One saved JavaScript indicator's table(s), drawn outside a chart: the chart's own table elements
 * (`indicatorTableDom.js`), mounted in the widget's flow. Records that draw nothing say so in the table's place.
 */
import { useLayoutEffect, useRef } from 'react'
import { tableElements, themeAt } from './indicatorTableDom'
import { TABLE_WORDS } from './indicatorTablesModel'

export default function IndicatorTablePanel({ records, bars, lookKey = '', className, emptyClassName }) {
  const host = useRef(null)
  useLayoutEffect(() => {
    const el = host.current
    if (!el) return undefined
    let made = []
    try { made = tableElements(records, bars, themeAt(el), el.ownerDocument) } catch { made = [] }
    if (!made.length) {
      const said = el.ownerDocument.createElement('div')
      if (emptyClassName) said.className = emptyClassName
      said.setAttribute('data-testid', 'indicators-widget-table-blank')
      said.textContent = TABLE_WORDS.blank
      made = [said]
    }
    el.replaceChildren(...made)
    return () => { el.replaceChildren() }
  }, [records, bars, lookKey, emptyClassName])
  return <div ref={host} className={className} data-testid="indicators-widget-table" />
}
