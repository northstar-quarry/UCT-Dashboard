// V2 STRUCTURED ASK (UCT_AGENT_V2_ASK_ENABLED, server side; C:/w/pl-notes/V2-STRUCTURED-ASK-1208.md): planner v2's `clarify` final
// (the model's `ask_member`) is shown as a QUESTION with its choices — a click sends the choice as the answer, the next v2
// request carries it as the message — and the member's words stay with the question (askedFor), as v1's model clarify does.
// An `answer` final is unchanged: an agent line, no question.
import { describe, it, expect, afterEach, vi } from 'vitest'
import { cleanup, screen, waitFor, fireEvent } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { setupPanel, TWO } from './testing/panelHarness'
import { installStepServer } from './testing/stepServer'
import * as agentClient from './agentClient'
import { createStepRunner } from './steps'
import { lastTurns, _resetTurns } from './trace'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
registerBuiltins()
afterEach(() => { vi.restoreAllMocks(); cleanup() })

const idle = (srv) => waitFor(() => { if (screen.queryByTestId('agent-typing') || srv.stream) throw new Error('busy') }, { timeout: 10000 })
const ASK = { text: 'There’s no TSLA chart on this board. Which chart do you mean?', choices: ['Chart (NVDA)', 'Chart (AMD)'] }

describe('planner v2: a clarify final is a question with choices', () => {
  it('the question and its choices are shown; nothing else is said; a click answers it on the next v2 request', async () => {
    agentClient._resetAgentConfig()
    const p = setupPanel()
    const srv = installStepServer(p, [{ ask: ASK }, { reply: 'Weekly it is.' }])
    const { say } = p.mount(...TWO())
    await say('change the TSLA chart to weekly')
    await idle(srv)
    expect(srv.bodies[0]?.planner).toBe('v2')
    const qs = screen.getAllByTestId('agent-question')
    expect(qs).toHaveLength(1)
    expect(qs[0].textContent).toContain('Which chart do you mean?')
    const buttons = [...qs[0].querySelectorAll('button')].map(b => b.textContent)
    expect(buttons).toEqual(['Chart (NVDA)', 'Chart (AMD)'])
    expect(screen.queryAllByTestId('agent-says').filter(e => /Which chart do you mean/.test(e.textContent)).length).toBeLessThanOrEqual(1)
    fireEvent.click(screen.getByRole('button', { name: 'Chart (AMD)' }))
    await waitFor(() => { if (srv.bodies.length < 2) throw new Error('no second request') }, { timeout: 10000 })
    await idle(srv)
    expect(srv.bodies[1].planner).toBe('v2')
    expect(srv.bodies[1].message).toBe('Chart (AMD)')
    srv.uninstall?.()
  }, 30000)

  it('a clarify with no choices is still a question (no buttons)', async () => {
    agentClient._resetAgentConfig()
    const p = setupPanel()
    const srv = installStepServer(p, [{ ask: { text: 'Which list do you mean?', choices: [] } }])
    const { say } = p.mount(...TWO())
    await say('add it to my list')
    await idle(srv)
    const qs = screen.getAllByTestId('agent-question')
    expect(qs).toHaveLength(1)
    expect(qs[0].querySelectorAll('button')).toHaveLength(0)
    srv.uninstall?.()
  }, 30000)

  it('an answer final is unchanged: an agent line, no question', async () => {
    agentClient._resetAgentConfig()
    const p = setupPanel()
    const srv = installStepServer(p, [{ reply: 'Which chart do you mean, NVDA or AMD?' }])
    const { say } = p.mount(...TWO())
    const said = await say('change the TSLA chart to weekly')
    await idle(srv)
    expect(screen.queryAllByTestId('agent-question')).toHaveLength(0)
    expect(said).toContain('Which chart do you mean, NVDA or AMD?')
    srv.uninstall?.()
  }, 30000)

  it('the member words stay with the question (askedFor / askedAt), only for a clarify', async () => {
    agentClient._resetAgentConfig()
    const p = setupPanel()
    const srv = installStepServer(p, [{ ask: ASK }, { reply: 'Weekly it is.' }])
    const { h } = p.mount(...TWO())
    const runOnce = async (text) => {
      const pushed = []
      const deps = { host: h, capCtx: { surface: 'charts' }, memoryRef: { current: null }, conversationRef: { current: null },
        setConversationId: () => {}, push: (x) => pushed.push(x), mark: () => {}, tapRef: { current: null },
        askedForRef: { current: null }, askedAtRef: { current: 0 } }
      await createStepRunner().send({ text, voice: false, manageIndicators: true, pending: null }, deps)
      return { pushed, deps }
    }
    const t0 = Date.now()
    const a = await runOnce('change the TSLA chart to weekly')
    expect(a.pushed.map(x => x.role)).toEqual(['question'])
    expect(a.pushed[0].choices).toEqual([{ label: 'Chart (NVDA)' }, { label: 'Chart (AMD)' }])
    expect(a.deps.askedForRef.current).toBe('change the TSLA chart to weekly')
    expect(a.deps.askedAtRef.current).toBeGreaterThanOrEqual(t0)
    const b = await runOnce('make it weekly')
    expect(b.pushed.map(x => x.role)).toEqual(['agent'])
    expect(b.deps.askedForRef.current).toBe(null)
    expect(b.deps.askedAtRef.current).toBe(0)
    srv.uninstall?.()
  }, 30000)

  // review J5 / J6: through useAgent's own v2 deps (not hand-built ones): the question marks the turn (`ask: 'model'`) and keeps the
  // member's words (askedFor + askedAt) — so a reply that could be a new board task is ASKED about, naming the original request;
  // a question asked while answering an earlier one keeps that request's words too (v1: [askedFor, text])
  it('through useAgent: the turn is marked, and a later reply is read against the ORIGINAL request words', async () => {
    agentClient._resetAgentConfig()
    _resetTurns()
    const p = setupPanel()
    const srv = installStepServer(p, [
      { ask: { text: 'Should I keep your current layout?', choices: ['Yes', 'No'] } },
      { ask: { text: 'Should the new charts be daily?', choices: ['Daily', 'Weekly'] } },
      { reply: 'ok' },
    ])
    const { say } = p.mount(...TWO())
    await say('rearrange my workspace the way it was last week')
    await idle(srv)
    expect(lastTurns().some(t => t.ctx?.ask === 'model')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Yes' }))
    await waitFor(() => { if (srv.bodies.length < 2) throw new Error('no second request') }, { timeout: 10000 })
    await idle(srv)
    expect(srv.bodies[1].message).toBe('Yes')
    expect(screen.getAllByTestId('agent-question')).toHaveLength(2)
    const before = srv.bodies.length
    await say('Add AAPL and MSFT')
    const qs = screen.getAllByTestId('agent-question')
    const last = qs[qs.length - 1].textContent
    expect(last).toContain('Is that your answer to my question about')
    expect(last).toContain('rearrange my workspace the way it was last week')
    expect(srv.bodies.length).toBe(before)                            // held: nothing was sent before the member picks
    srv.uninstall?.()
  }, 40000)
})
