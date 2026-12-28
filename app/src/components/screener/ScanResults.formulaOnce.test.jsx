// A hit's "Chart" button draws the scan's formula ONCE, however many hits are charted (2026-12-28). `addInstance` always adds a copy, and the panel
// called it at every press: five hits charted, five copies of the formula on the chart, or five panes.
//   F1 three hits charted one after another: one copy, and the chart is on the last one
//   F2 the member edits the panel's chart (its own copy of the settings), then charts another hit: still one copy, and the edit is kept
//   F3 the member removes the formula from the panel's chart, then charts another hit: it is back, once
//   F4 the member's own chart already holds this formula: that one stays, and the scan's is added beside it, once
// Mutation proof: the list appended at every press -> F1 red; the edited copy added to at every press -> F2 red; never added to -> F3 red.
import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseFormula, astHash } from '../chart/engine/ast/parse'
import { lintRepaint } from '../chart/engine/ast/lint'
import { freshnessFor } from '../chart/engine/ast/freshness'
import { SCHEMA_VERSION } from '../chart/engine/defSchema'
import { AST_LANE_TIER, clearUserDefinitions } from '../chart/engine/nativeRegistry'
import { BUILDER_INPUTS, BUILDER_INPUT_SCOPE } from '../chart/builder/builderInputs'

const st = vi.hoisted(() => ({ chart: null, main: {} }))
vi.mock('react-router-dom', () => ({ useNavigate: () => () => {} }))
vi.mock('../chart/pane/ChartPane', () => ({ default: p => { st.chart = p; return <div data-testid="the-chart">{p.sym}</div> } }))
vi.mock('../chart/pane/useChartSurfaceSettings', () => ({ default: () => ({ cs: st.main }) }))
import ScanResults from './ScanResults'

const SOURCE = 'close > sma(close, 50)'
const AST = parseFormula(SOURCE).ast
const ID = 'u_0123456789ab'
const DEFINITION = { schemaVersion: SCHEMA_VERSION, id: ID, version: 1,
  meta: { name: 'Above the 50', shortName: 'A50', category: 'Custom', tier: AST_LANE_TIER, repaint: lintRepaint(AST, { inputs: BUILDER_INPUT_SCOPE }).mode, freshness: freshnessFor(AST).mode },
  compute: { kind: 'ast', fn: astHash(AST), rev: 1, ast: AST, source: SOURCE }, placement: { target: 'pane', pane: { height: 0.15 } }, inputs: BUILDER_INPUTS,
  plots: [{ key: 'value', label: 'A50', style: 'line', color: '$color', width: 1, role: 'primary' }] }
const HITS = ['NVDA', 'AMD', 'ARM']
const payload = { def_hash: astHash(AST), tf: 'D', as_of: 20260807, status: 'evaluated', coverage: { evaluated: 3742, answered: 3700, dropped: 1, not_computable: 41, dropped_symbols: [] },
  tickers: HITS, hits: HITS.map(symbol => ({ symbol, tier: 'nightly', in_nightly: true, value: null })), live: null, truncated: false }
const copies = () => (st.chart.stored.indicatorInstances || []).filter(i => i.defId === ID)
const chart = async sym => { await userEvent.click(screen.getByRole('button', { name: `Chart ${sym}` })); expect(screen.getByTestId('the-chart').textContent).toBe(sym) }
const edit = f => act(() => { st.chart.onStore(f(st.chart.stored)) })

beforeEach(() => { st.main = { indicatorInstances: [] }; render(<ScanResults definition={DEFINITION} asOf={20260807} payload={payload} />) })
afterEach(() => { cleanup(); clearUserDefinitions() })

describe("a scan's formula on the panel's chart", () => {
  it('F1 once, however many hits are charted', async () => {
    for (const sym of HITS) await chart(sym)
    expect(copies()).toHaveLength(1)
  })
  it('F2 once in the copy the member has edited, which is kept', async () => {
    await chart('NVDA')
    edit(cs => ({ ...cs, chartType: 'line' }))
    await chart('AMD'); await chart('ARM')
    expect([copies().length, st.chart.stored.chartType]).toEqual([1, 'line'])
  })
  it('F3 and back after the member removed it', async () => {
    await chart('NVDA')
    edit(cs => ({ ...cs, indicatorInstances: cs.indicatorInstances.filter(i => i.defId !== ID) }))
    expect(copies(), 'NON-VACUITY').toHaveLength(0)
    await chart('AMD'); await chart('ARM')
    expect(copies()).toHaveLength(1)
  })
  it("F4 beside the member's own copy of it, once", async () => {
    cleanup()
    st.main = { indicatorInstances: [{ instanceId: 'mine', defId: ID, inputs: {}, hidden: false }] }
    render(<ScanResults definition={DEFINITION} asOf={20260807} payload={payload} />)
    for (const sym of HITS) await chart(sym)
    expect(copies().map(i => i.instanceId === 'mine')).toEqual([true, false])
  })
})
