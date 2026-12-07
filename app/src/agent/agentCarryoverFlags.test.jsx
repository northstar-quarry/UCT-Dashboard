// #4149: the CLIENT half of "both flags default OFF = master" (review of 7cdf6139).
//   (b, planner v2) steps.js sends the whole manifest: with no `choose_lines` in the config, no entry carries `choose` and
//       no request text says "Use it for:" — even for a capability that declares `choose`.
//   (c) the flag readers are STRICT: only the boolean `true` from agentClient turns a flag on; the string "true", any
//       other value, a throw, or a missing export reads OFF.
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import { cleanup, screen, waitFor } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { registerCapability } from './capabilities'
import { setupPanel, TWO } from './testing/panelHarness'
import { installStepServer } from './testing/stepServer'
import * as agentClient from './agentClient'
import { carryoverOn, chooseLinesOn } from './carryover'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
registerBuiltins()

let undo = null
beforeAll(() => {
  undo = registerCapability({ name: 'zzprobe.choose', surfaces: ['*'], target: 'market', query: true, summary: 'Test-only capability.',
    args: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'], additionalProperties: false },
    choose: { words: ['zzprobeword'], when: 'a test-only question.', notWhen: {} }, answer: () => ({ text: 'x' }) })
})
afterAll(() => { if (typeof undo === 'function') undo() })
afterEach(() => { vi.restoreAllMocks(); cleanup() })

describe('(b) planner v2 (steps.js): no `choose_lines` in the config → no choose text in the request', () => {
  it('the step server\'s config has no `choose_lines`: the v2 manifest has no `choose` anywhere', async () => {
    agentClient._resetAgentConfig()
    const p = setupPanel()
    const srv = installStepServer(p, [{ reply: 'Done.' }])
    const { say } = p.mount(...TWO())
    await say('tell me something about this chart please')
    await waitFor(() => { if (screen.queryByTestId('agent-typing') || srv.stream) throw new Error('busy') }, { timeout: 10000 })
    const body = srv.bodies[0]
    expect(body?.planner).toBe('v2')
    expect(body.capabilities.map(c => c.name)).toContain('zzprobe.choose')
    expect(body.capabilities.filter(c => 'choose' in c).map(c => c.name)).toEqual([])
    expect(JSON.stringify(body)).not.toContain('Use it for:')
    srv.uninstall?.()
  }, 30000)
})

describe('(c) the flag readers turn a flag on ONLY for the boolean true', () => {
  it.each([
    ['true (boolean)', () => true, true],
    ['"true" (string)', () => 'true', false],
    ['1', () => 1, false],
    ['undefined', () => undefined, false],
    ['a throw', () => { throw new Error('config broke') }, false],
  ])('%s', (_label, impl, want) => {
    vi.spyOn(agentClient, 'serverCarryover').mockImplementation(impl)
    vi.spyOn(agentClient, 'serverChooseLines').mockImplementation(impl)
    expect(carryoverOn()).toBe(want)
    expect(chooseLinesOn()).toBe(want)
  })
  it('the server default (config answered without either key) reads off', () => {
    agentClient._resetAgentConfig()
    expect(carryoverOn()).toBe(false)
    expect(chooseLinesOn()).toBe(false)
  })
})
