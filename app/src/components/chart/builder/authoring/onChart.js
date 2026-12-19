// app/src/components/chart/builder/authoring/onChart.js
//
// ⭐⭐ (2026-12-19, ten grader notes: "the build draws its own 200-day line exactly over the page's SMA 200") WHAT THE
// MEMBER'S CHART ALREADY DRAWS, BY NAME, for the door (`converseBody`, `chart.on`). The request said the symbol and the
// timeframe and nothing else, so a build that used a 50-day average drew it again on top of the chart's own.
// Names only ("SMA 50", "RSI (14)"): no values, no settings beyond what the legend prints, nothing of the member's own
// indicators (the one being built is among them). Bounded here and again by the server.
import { liveOverlayList } from '../../chartDefaults'
import { instanceLabel } from '../../engine/sourceRef'

export const ON_CHART_MAX = 12
export const ON_CHART_NAME_MAX = 40
const PLAIN = /^[A-Za-z0-9][A-Za-z0-9 ()%.,/+&'-]*$/

/** @param chart the engine chart (`{ctx: {cs, registry, indicatorsHidden}}`), or null
 *  @returns {string[]} the names of the built-in indicators it is drawing now; [] when it cannot tell */
export function onChartNames(chart) {
  try {
    const ctx = chart && chart.ctx
    const cs = ctx && ctx.cs
    if (!cs || ctx.indicatorsHidden === true) return []
    const out = []
    const add = (s) => {
      const name = String(s || '').replace(/\s+/g, ' ').trim().slice(0, ON_CHART_NAME_MAX).trim()
      if (name && PLAIN.test(name) && !out.includes(name)) out.push(name)
    }
    for (const o of liveOverlayList(Array.isArray(cs.overlays) ? cs.overlays : [])) {
      if (o && o.enabled === true && typeof o.type === 'string' && Number.isFinite(o.period)) add(`${o.type} ${o.period}`)
    }
    const registry = ctx.registry
    for (const inst of Array.isArray(cs.indicatorInstances) ? cs.indicatorInstances : []) {
      if (!inst || inst.deleted === true || inst.hidden === true || typeof inst.defId !== 'string') continue
      if (inst.defId.startsWith('u_')) continue                // the member's own (the one being built among them)
      let def = null
      try { def = registry && typeof registry.getDefinition === 'function' ? registry.getDefinition(inst.defId) : null } catch { def = null }
      if (!def || (def.meta && def.meta.category === 'Custom')) continue
      add(instanceLabel(def, inst))
    }
    return out.slice(0, ON_CHART_MAX)
  } catch { return [] }
}

/** The request context with what the chart draws now (`onChart`), read when the turn is sent; unchanged when there is none. */
export function withOnChart(gateCtx, chartOf) {
  const names = typeof chartOf === 'function' ? onChartNames(chartOf()) : []
  return names.length ? { ...gateCtx, onChart: names } : gateCtx
}
