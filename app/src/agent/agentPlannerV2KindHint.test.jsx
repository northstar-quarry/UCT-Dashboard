// PLANNER v2 — a refused step aimed at a ref of the WRONG KIND says the kind its action needs and the refs of that kind
// (C:/w/pl-notes/MODEL-FACING-1209.md (c); steps.js kindHint), through the REAL panel against the SCRIPTED step server
// (testing/stepServer.js; no model, no network). Error path only: a refusal for any other reason, and every step that ran,
// reach the server exactly as before.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { cleanup, screen, waitFor } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { setupPanel, TWO } from './testing/panelHarness'
import { installStepServer } from './testing/stepServer'
import { _resetAgentConfig } from './agentClient'
import { kindHint, MAX_KIND_REFS } from './steps'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
registerBuiltins()

let p, srv
beforeEach(() => { _resetAgentConfig(); p = setupPanel() })
afterEach(() => { srv?.uninstall?.(); vi.restoreAllMocks(); cleanup() })

const settled = async () => { await waitFor(() => { if (screen.queryByTestId('agent-typing') || srv.stream) throw new Error('busy') }, { timeout: 10000 }) }
const chartRef = (c, i = 0) => c.body.context.charts[i].ref
const editRefs = (c) => (c.body.context.indicatorEdits || []).map(e => e.ref)

describe('planner v2: a wrong-kind target is told which kind it needs', () => {
  it('indicator.add on a CHART ref: refused, and the refusal names `indicatorEdits` and the indicatorEdits refs', async () => {
    let edits = []
    srv = installStepServer(p, [
      (c) => { edits = editRefs(c); return { action: 'indicator.add', target: chartRef(c, 0), args: { defId: 'rsi', inputs: null } } },
      { reply: 'Tried.' },
    ])
    const { say } = p.mount(...TWO())
    await say('put an rsi on the left panel')
    await settled()
    const r = srv.results[0]
    expect(edits.length).toBeGreaterThan(0)
    expect(r.status).toBe('refused')
    expect(r.refusal).toContain('indicator.add takes a `indicatorEdits` target;')
    expect(r.refusal).toContain(`${srv.events.find(e => e.t === 'step').target} is not one`)
    for (const ref of edits.slice(0, MAX_KIND_REFS)) expect(r.refusal).toContain(ref)
  }, 30000)

  it('the RIGHT kind: a step that runs reaches the server with no hint (done), byte for byte as before', async () => {
    srv = installStepServer(p, [
      (c) => ({ action: 'chart.setTimeframe', target: chartRef(c, 0), args: { timeframe: 'W' } }),
      { reply: 'Weekly.' },
    ])
    const { say } = p.mount(...TWO())
    await say('make the left panel weekly')
    await settled()
    expect(srv.results[0].status).toBe('done')
    expect(JSON.stringify(srv.results[0])).not.toContain('takes a `')
  }, 30000)

  it('the RIGHT kind refused for another reason (an option the chart lacks): the refusal reaches the server with NO kind hint', async () => {
    srv = installStepServer(p, [
      (c) => ({ action: 'chart.setTimeframe', target: chartRef(c, 0), args: { timeframe: '7' } }),
      { reply: 'Tried.' },
    ])
    const { say } = p.mount(...TWO())
    await say('make the left panel seven minute')
    await settled()
    expect(srv.results[0].status).toBe('refused')
    expect(srv.results[0].refusal).not.toContain('takes a `')
  }, 30000)
})

describe('kindHint (unit)', () => {
  const host = null
  it('says nothing for an alias, an unknown ref, an action with no kind, or no refMap', () => {
    expect(kindHint({ action: 'indicator.add', target: 'new1' }, { c1: { kind: 'chart', ref: 'x' } }, host)).toBe('')
    expect(kindHint({ action: 'no.such', target: 'c1' }, { c1: { kind: 'chart', ref: 'x' } }, host)).toBe('')
    expect(kindHint({ action: 'indicator.add', target: 'c1' }, null, host)).toBe('')
    expect(kindHint({ action: 'indicator.add', target: 7 }, { c1: { kind: 'chart', ref: 'x' } }, host)).toBe('')
  })
})
