// A MODEL-PLANNED multiChart.set on the Multi Chart GRID acts (bench prod-path finding, 2026-12-05), through the REAL panel
// (AgentPanel + useAgent + registry, context, planner, rails, runtime, receipt, Undo) on the grid's in-memory control
// surface (capabilityRegression's gridStub). Stand-in: the Agent model, scripted; it targets the grid by the ref the
// context published for it, exactly as a model reads it.
// The SERVER half (the grid's ref is a valid target, so the plan is not turned into "Which one do you mean?") is
// tests/test_uct_agent_context_refs.py: this file cannot run server sanitize, which is why the bench found it, not CI.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { makeBoard } from './__fixtures__/board'
import { mergeChartSettings } from '../components/chart/chartDefaults'
import { AuthContext } from '../context/AuthContext'
import { makeGridControl } from './qa/capabilityRegression/testing/gridStub'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
import AgentPanel from './AgentPanel'

registerBuiltins()

let envelopes, bodies
const env = (disposition, ops, reply = '', question = null) => ({ disposition, reply, question, ops, unsupported_category: null })
beforeEach(() => {
  envelopes = []; bodies = []
  try { localStorage.clear() } catch { /* */ }
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null
    const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } })
    if (url === '/api/agent/turn') {
      bodies.push(body)
      const e = envelopes.shift()
      return json({ conversationId: 'ac_1', envelope: typeof e === 'function' ? e(body) : (e || env('answer', [], 'NO SCRIPTED MODEL TURN')), usage: { research_calls: 0, citations: [] } })
    }
    if (url === '/api/agent/record') return json({ conversationId: 'ac_1' })
    if (String(url).startsWith('/api/live-prices')) return json({})
    return json({ conversations: [] })
  })
})
afterEach(() => { vi.restoreAllMocks(); cleanup() })

const idle = () => waitFor(() => expect(screen.queryByTestId('agent-typing')).toBeNull(), { timeout: 10000 })
const settings = () => ({ settings: mergeChartSettings(null) })
function mount() {
  const board = makeBoard([{ id: 'c1', type: 'chart', x: 0, y: 0, w: 24, h: 20, color: 'N', opts: settings() }], { 'N:c1': 'ZQA' })
  const grid = makeGridControl(['ZQA', 'ZQB'])
  grid.enterGrid('2x2')
  const h = { ...board.host, gridControl: grid, charts: { ...board.host.charts, previewHost: () => null, selected: () => null }, persist: async () => ({ ok: true }) }
  render(<AuthContext.Provider value={{ user: { id: 1, role: 'admin' } }}><AgentPanel host={h} onClose={() => {}} /></AuthContext.Provider>)
  const box = screen.getByLabelText('Message UCT Agent')
  const say = async (t) => { await idle(); fireEvent.change(box, { target: { value: t } }); fireEvent.keyDown(box, { key: 'Enter' }); await idle() }
  return { grid, say }
}
const LAYOUT = { op: 'layout', rows: 2, cols: 3, on: null, name: null, direction: null }

describe('a model-planned multiChart.set on the grid acts', () => {
  it('the grid is published as ONE object section, and a plan on its ref reshapes the grid', async () => {
    const { grid, say } = mount()
    envelopes.push((body) => {
      const ref = body?.context?.multiChart?.ref
      return env('apply', [{ action: 'multiChart.set', target: ref, args: LAYOUT }])
    })
    await say('could you lay my multi chart out as two rows of three')
    const ctx = bodies[0]?.context
    expect(ctx.multiChart && !Array.isArray(ctx.multiChart) && typeof ctx.multiChart.ref).toBe('string')
    expect(grid.state().layout).toBe('2x3')
    expect(screen.getByTestId('agent-transcript').textContent).not.toMatch(/Which one do you mean/)
  }, 30000)

  it('CONTROL: an unknown target is never applied (the grid is unchanged)', async () => {
    const { grid, say } = mount()
    envelopes.push(env('apply', [{ action: 'multiChart.set', target: 'zz9', args: LAYOUT }]))
    await say('could you lay my multi chart out as two rows of three')
    expect(grid.state().layout).toBe('2x2')
  }, 30000)
})
