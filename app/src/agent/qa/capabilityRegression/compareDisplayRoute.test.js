// CAPABILITY REGRESSION · GAP-COMPARE-DISPLAY-ROUTE, the FAMILY: how a chart's comparison overlays are shown (each overlay's
// scale, showing / hiding one, Group only: chartSetup.compareDisplay) is reachable on the FIRST routed call for any reasonable
// paraphrase — not through a word list, but because the comparison family travels together: wherever the request carries
// the chart's controls (chart.compare), it carries the overlay display too. Both routers, the real routed request
// (testing/route.js: the call useAgent makes), on a board that IS comparing (ONE_COMPARED: SPY + QQQ) and on a bare one.
import { describe, it, expect } from 'vitest'
import { registerCatalog } from './testing/registry'
import { routedNames } from './testing/route'
import { groupOfAction } from '../../routing'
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
