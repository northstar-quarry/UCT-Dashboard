// CAPABILITY REGRESSION · GAP-COMPARE-DISPLAY-ROUTE, the FAMILY: how a chart's comparison overlays are shown (each overlay's
// scale, showing / hiding one, Group only: chartSetup.compareDisplay) is reachable on the FIRST routed call for any reasonable
// paraphrase — not through a word list, but because the comparison family travels together: wherever the request carries
// the chart's controls (chart.compare), it carries the overlay display too. Both routers, the real routed request
// (testing/route.js: the call useAgent makes), on a board that IS comparing (ONE_COMPARED: SPY + QQQ) and on a bare one.
import { describe, it, expect } from 'vitest'
import { registerCatalog } from './testing/registry'
import { routedNames } from './testing/route'
import { groupOfAction, wordsSelect, GROUPS } from '../../routing'
import { MANIFEST_CONTRACT } from '../../capabilities'
import { panelHost } from './testing/harness'
import { pinClock } from './testing/clock'

pinClock()
await registerCatalog()

const DISPLAY = 'chartSetup.compareDisplay'

// what a member says about comparisons on the chart: most name no scale / Group-only panel phrase at all (the model's to read)
const PARAPHRASES = [
  'put QQQ on the same scale',
  'move QQQ to the main price scale',
  'make QQQ share the price scale',
  'show only the comparisons',
  'let QQQ use the same axis as NVDA',
  'put SPY back on its own axis',
  'hide the SPY line for now',
  'bring the SPY overlay back',
  'just show the overlays, not NVDA itself',
  'overlay QQQ on the price scale instead of percent',
  'I only want to see the compared lines',
  'can QQQ sit on the left axis with the candles',
]

// The panel's own words SELECT the group that holds the display (not the unrecognised-message fill, which only reaches it by
// luck of the budget): each branch of the moved regex, and the scale words it no longer repeats. The group membership is the
// decision: compareDisplay with chart.compare, chart.applyTemplate with chart-template save / delete (both groups keep their size).
describe('GAP-COMPARE-DISPLAY-ROUTE: the decision points', () => {
  for (const text of ['group only', 'turn group only off', 'hide the base', 'hide base symbol', 'put QQQ on the same price scale', 'QQQ on its own % scale', 'new percent scale for SPY']) {
    it(`"${text}" is selected by the charts group's OWN words`, () => {
      expect(wordsSelect('charts', text)).toBe(true)
    })
  }
  it('the comparison family shares one group; chart templates share another', () => {
    expect(groupOfAction(DISPLAY)).toBe(groupOfAction('chart.compare'))
    expect(groupOfAction('chart.applyTemplate')).toBe(groupOfAction('chartSetup.saveTemplate'))
    expect(groupOfAction('chart.applyTemplate')).toBe(groupOfAction('chartSetup.deleteTemplate'))
  })
  // the titles are what the model reads to ask for a group it was not sent (need_groups); the server keeps 160 characters
  it('the charts title names the comparison overlays and their display inside the 160 characters the server keeps', () => {
    const t = GROUPS.find(g => g.id === 'charts').title
    expect(t.length).toBeLessThanOrEqual(160)
    expect(t).toMatch(/comparison overlays/)
    expect(t).toMatch(/Group only/)
  })
  it('the chartSetup title names APPLYING a chart template inside the 160 characters the server keeps', () => {
    expect(GROUPS.find(g => g.id === 'chartSetup').title.slice(0, 160)).toMatch(/apply, save or delete chart templates/)
  })
})

describe('GAP-COMPARE-DISPLAY-ROUTE: the comparison overlay display is reachable for any paraphrase', () => {
  for (const v2 of [false, true]) {
    const r = v2 ? 'v2' : 'v1'
    for (const board of ['ONE_COMPARED', 'ONE']) {
      for (const text of PARAPHRASES) {
        it(`${r} · ${board}: "${text}" → ${DISPLAY}`, () => {
          const { names, overBudget } = routedNames(text, { host: panelHost(board), v2 })
          expect(names, `${r} "${text}"`).toContain(DISPLAY)
          expect(overBudget, `${r} "${text}"`).not.toContain(groupOfAction(DISPLAY))
          expect(names.length, `${r} "${text}" over the per-request budget`).toBeLessThanOrEqual(MANIFEST_CONTRACT.routingThreshold)
        })
      }
    }

    // the family rides together: a request that carries chart.compare (add / remove an overlay) carries its display controls,
    // so "compare it with QQQ on the same scale" needs no second call
    for (const text of ['compare it with QQQ on the same scale', 'overlay QQQ and SPY and hide NVDA', 'switch to the weekly']) {
      it(`${r}: "${text}" → chart.compare travels with ${DISPLAY}`, () => {
        const { names } = routedNames(text, { host: panelHost('ONE_COMPARED'), v2 })
        expect(names).toContain('chart.compare')
        expect(names).toContain(DISPLAY)
        expect(names.length).toBeLessThanOrEqual(MANIFEST_CONTRACT.routingThreshold)
      })
    }
  }
})
