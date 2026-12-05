// #3975 (R2) v2 coverage (C:/w/V2-COVERAGE-2026-12-05.md): the server replays a prior LOCAL study's plan skeleton from
// the stored outcome row, pairing its `requests` with the row's local-only `actions` (skeleton.replay_items). A row that
// lacks that pairing fails CLOSED, silently, so the (d) follow-up would stay unfixed on planner v2. This pins that a v2
// STEP of a local-only query, run through the REAL panel and the scripted step server, records the SAME row v1 does:
// {kind: 'answered', actions: [the action], local: true, requests: [its args]}. The server half
// (tests/test_uct_agent_study_skeleton.py::test_a_v2_turn_after_a_study_step_carries_its_prior_request) reads exactly
// this row shape into the next v2 turn's request. A test-only local-only capability stands in for study.run (whose
// browser run needs the study server): the row is built by execute() for ANY local-only query, never per action.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { cleanup, screen, waitFor } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { registerCapability } from './capabilities'
import { setupPanel, TWO } from './testing/panelHarness'
import { installStepServer } from './testing/stepServer'
import { _resetAgentConfig } from './agentClient'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
registerBuiltins()

const ACTION = 'testLocal.study'
const PLAN = JSON.stringify({ v: 1, nodes: [{ id: 'n1', op: 'find', in: {}, args: {} }], show: { tables: ['$n1'] } })
let unregister = null
let p, srv
beforeEach(() => {
  _resetAgentConfig()
  unregister = registerCapability({
    name: ACTION, surfaces: ['*'], target: 'chart', query: true, localOnly: true,
    summary: 'A test-only local study (stands in for study.run).',
    args: { type: 'object', properties: { plan: { type: 'string' } }, required: ['plan'], additionalProperties: false },
    answer: () => ({ text: 'Local result shown to the member only.' }),
  })
  p = setupPanel()
})
afterEach(() => { srv?.uninstall?.(); if (typeof unregister === 'function') unregister(); vi.restoreAllMocks(); cleanup() })

const settled = async () => { await waitFor(() => { if (screen.queryByTestId('agent-typing') || srv.stream) throw new Error('busy') }, { timeout: 10000 }) }

describe('planner v2: a local-only query step records the row the server replays from', () => {
  it('kind answered, its action, local: true, requests = [its args] (paired one to one)', async () => {
    srv = installStepServer(p, [
      (c) => ({ action: ACTION, target: c.body.context.charts[0].ref, args: { plan: PLAN } }),
      { reply: 'Done.' },
    ])
    const { say } = p.mount(...TWO())
    await say('study it')
    await settled()
    const rows = p.st.calls.filter(c => c[1] === '/api/agent/record').map(c => c[2]?.outcomeData).filter(Boolean)
    const row = rows.find(d => (d.actions || []).includes(ACTION))
    expect(row).toBeTruthy()
    expect(row).toMatchObject({ kind: 'answered', actions: [ACTION], local: true, requests: [{ plan: PLAN }] })
    // the step result sent back to the server carries no value of the local answer
    expect(JSON.stringify(srv.results)).not.toContain('Local result shown')
  }, 30000)
})
