// D1 (a2x-02, 12-09): the bench's TARGET dimension reads the chart a planned op is aimed at (workspace.targetChartIndex). The
// real-model comparison failed TARGET on an indicator add in all four arms: the bench resolved only CHART refs, and
// indicator.add's correct target is the chart's indicatorEdits ref — so a correct plan could never pass. A chart-scoped entry
// is on the chart its `chart` label (and `position`) names. Checked on the REAL panel context (the panel's buildContext over a
// four-chart board) and on made-up contexts for the edges.
import { it, expect, vi, afterEach } from 'vitest'
import { cleanup } from '@testing-library/react'
import { registerBuiltins } from '../../builtins'
import { setupPanel, FOUR } from '../../testing/panelHarness'
import { targetChartIndex } from './workspace'

vi.mock('../../../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
registerBuiltins()
afterEach(() => { vi.restoreAllMocks(); cleanup(); document.body.innerHTML = '' })

it('the real context: every chart-scoped entry (indicatorEdits, indicators) resolves to ITS chart; a chart ref to itself', async () => {
  const p = setupPanel()
  const m = p.mount(...FOUR())
  await m.say('can you throw an rsi on nvda and draw a line for me')       // a request the model reads: its context is sent
  const ctx = p.lastTurnBody().context
  const charts = ctx.charts
  expect(charts).toHaveLength(4)
  charts.forEach((c, i) => expect(targetChartIndex(ctx, c.ref)).toBe(i))
  for (const table of ['indicatorEdits', 'indicators']) {
    const rows = [].concat(ctx[table] || [])
    expect(rows.length, table).toBe(4)
    for (const r of rows) {
      const j = targetChartIndex(ctx, r.ref)
      expect(j, `${table} ${r.ref}`).toBeGreaterThanOrEqual(0)
      expect(charts[j].symbol).toBe(r.symbol)
    }
  }
  // a ref that is on no chart (the workspace, the agent entry), and an unknown ref: unresolved
  expect(targetChartIndex(ctx, [].concat(ctx.workspace)[0].ref)).toBe(-1)
  expect(targetChartIndex(ctx, 'zz9')).toBe(-1)
}, 60000)

const C = (ref, label, position) => ({ ref, label, ...(position ? { position } : {}) })
it('two charts with one label: the entry\'s position decides; with no position to tell them apart, unresolved', () => {
  const ctx = {
    charts: [C('c1', 'Chart (NVDA)', 'left'), C('c2', 'Chart (NVDA)', 'right')],
    indicatorEdits: [{ ref: 'i1', chart: 'Chart (NVDA)', position: 'left' }, { ref: 'i2', chart: 'Chart (NVDA)', position: 'right' }, { ref: 'i3', chart: 'Chart (NVDA)' }],
  }
  expect(targetChartIndex(ctx, 'i1')).toBe(0)
  expect(targetChartIndex(ctx, 'i2')).toBe(1)
  expect(targetChartIndex(ctx, 'i3')).toBe(-1)
})

it('an entry naming a chart the context does not list, or no chart at all, is unresolved; bad input never throws', () => {
  const ctx = { charts: [C('c1', 'Chart (SPY)', 'top-left')], indicatorEdits: [{ ref: 'i1', chart: 'Chart (QQQ)', position: 'top-left' }], agent: { ref: 'a1', label: 'UCT Agent' } }
  expect(targetChartIndex(ctx, 'i1')).toBe(-1)
  expect(targetChartIndex(ctx, 'a1')).toBe(-1)
  expect(targetChartIndex(null, 'c1')).toBe(-1)
  expect(targetChartIndex(ctx, null)).toBe(-1)
  expect(targetChartIndex(ctx, '')).toBe(-1)
  // the chart table's own entry is never read as a chart-scoped one
  expect(targetChartIndex({ charts: [{ ref: 'c1', label: 'Chart (SPY)', chart: 'Chart (SPY)' }] }, 'c1')).toBe(0)
})
