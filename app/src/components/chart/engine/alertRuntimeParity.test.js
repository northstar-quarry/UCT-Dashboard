// @vitest-environment node
// app/src/components/chart/engine/alertRuntimeParity.test.js
//
// ⭐⭐ (2026-12-12) THE CHART HALF OF THE PINE CASE in the alert parity harness (`tests/test_alert_chart_parity.py`).
//
// A pasted Pine script is minted by the member door onto the bar-by-bar lane (`memberPaneDefinition`, the runtime
// document the server stores) and run over the parity tape the way the chart's worker runs it (`computeRuntimeColumns`
// with the chart's context). What the chart then SHOWS for each alert option is the chart's own rule
// (`alertMarks.chartSignalBars`): its RSI line against a level, its `plotshape` marks, its `alertcondition`, and the bars
// its `alert()` calls ran on. All of it is committed in ONE fixture the Python half reads (`tests/fixtures/alerts/
// runtime_parity.json`); this test re-derives it and fails on any difference, so the fixture can never drift from the
// chart. `UPDATE_ALERT_RUNTIME_PARITY=1` rewrites it (a reviewed change, never a routine one).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

import { memberPaneDefinition, __forceRuntimeLaneForTests } from '../builder/memberPane/memberPaneDefinition'
import { computeRuntimeColumns, resetRuntimeSessions, resetRuntimeLedgers, runtimeAlertsOf } from './runtime/runtimeColumns.js'
import { __ignoreHeldWithholdsForTests } from './heldWithholds'
import { chartSignalBars } from './alertMarks.js'

const REPO = path.resolve(process.cwd(), '..')
const OUT = path.join(REPO, 'tests', 'fixtures', 'alerts', 'runtime_parity.json')
const BARS = JSON.parse(fs.readFileSync(path.join(REPO, 'app', 'src', 'pages', 'parityBars', 'intraday5m.json'), 'utf8'))
const ROWS = (Array.isArray(BARS) ? BARS : BARS.bars).map((b) => ({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v }))

export const PINE_SOURCE = [
  '//@version=5',
  "indicator('Pine parity')",
  'r = ta.rsi(close, 14)',
  "plot(r, 'rsi')",
  'up = ta.crossover(r, 50)',
  "plotshape(up, 'cross', shape.triangleup, location.bottom)",
  "alertcondition(r < 40, 'Weak', 'rsi under 40')",
  'if r > 65',
  "    alert('hot')",
  '',
].join('\n')
const DEF_ID = 'u_00000000f004'
const LEVELS = [30, 50, 70]

beforeEach(() => {
  vi.stubEnv('VITE_PINE_RUNTIME_PANE_ENABLED', '1')
  resetRuntimeSessions(); resetRuntimeLedgers(); __ignoreHeldWithholdsForTests()
})
afterEach(() => { vi.unstubAllEnvs(); __forceRuntimeLaneForTests(false) })

function derive() {
  __forceRuntimeLaneForTests(true)
  const minted = memberPaneDefinition({ source: PINE_SOURCE, id: DEF_ID, name: 'Pine parity' })
  expect(minted.ok, minted.reason || '').toBe(true)
  const def = minted.definition
  expect(def.compute.kind).toBe('runtime')
  // the chart's context for a 5-minute chart whose newest bar has closed, run from the tape's first bar
  const cols = computeRuntimeColumns(def, ROWS, { tf: '5', newestBarIsForming: false, historyFromListing: true },
    { now: () => 0, incremental: false })
  const keys = Object.keys(def.compute.outputs)
  const columns = {}
  for (const k of keys) columns[k] = Array.from(cols[k] || [], (v) => (Number.isFinite(v) ? v : null))
  const rec = runtimeAlertsOf(cols)
  const plots = Object.fromEntries((def.plots || []).map((p) => [p.key, p]))
  const fires = {}
  for (const k of keys) {
    const marked = plots[k] && plots[k].marker
    const call = ((def.meta.runtimeOutputSignature || [])[def.compute.outputs[k]] || '').split(':')[0]
    if (marked || call === 'alertcondition' || call === 'plotshape') {
      for (const policy of ['is_true', 'becomes_true', 'becomes_false']) {
        fires[`${k}|${policy}`] = chartSignalBars(columns[k], { kind: 'event', policy })
      }
    } else {
      for (const condition of ['above', 'below', 'cross_above', 'cross_below']) {
        for (const threshold of LEVELS) {
          fires[`${k}|${condition}|${threshold}`] = chartSignalBars(columns[k], { kind: 'level', condition, threshold })
        }
      }
    }
  }
  return { _: 'derived by app/src/components/chart/engine/alertRuntimeParity.test.js; read by tests/test_alert_chart_parity.py',
    defId: DEF_ID, source: PINE_SOURCE, definition: def, columns,
    alerts: rec ? rec.events.map((e) => e.bar) : null, fires }
}

describe('the Pine case of the alert parity harness: what the chart shows', () => {
  it('the committed fixture is what the chart derives now', () => {
    const got = JSON.parse(JSON.stringify(derive()))
    if (process.env.UPDATE_ALERT_RUNTIME_PARITY === '1') {
      fs.writeFileSync(OUT, JSON.stringify(got, null, 1) + '\n')
    }
    const want = JSON.parse(fs.readFileSync(OUT, 'utf8'))
    expect(got).toEqual(want)
    // it means something: marks, an alert condition and alert() calls are all on the tape
    expect(Object.values(got.fires).reduce((n, f) => n + f.length, 0)).toBeGreaterThan(200)
    expect(got.alerts && got.alerts.length).toBeGreaterThan(5)
  })
})
