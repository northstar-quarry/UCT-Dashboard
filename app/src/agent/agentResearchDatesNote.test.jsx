// RESEARCH BOUNDS (server UCT_AGENT_RESEARCH_BOUNDS, DESIGN-RESEARCH-FIX-1207.md): when a research plan still does not carry the
// date bound the member stated after the server's one repair round, the server serves it with `dates_unbounded` = the member's
// date phrase, and the panel says so in UCT's FIXED sentence before the result. Never silently wider. Real panel
// (panelHarness: AgentPanel + useAgent), scripted model; the op itself is incidental (the sentence is keyed on the envelope).
import { describe, it, expect, vi, afterEach } from 'vitest'
import { cleanup } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { setupPanel, ONE } from './testing/panelHarness'
import { researchDatesNote } from './useAgent'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
registerBuiltins()
afterEach(() => { vi.restoreAllMocks(); cleanup() })

const NOTE_RX = /Your question limits the dates \(“since 2015”\), but this lookup couldn't be limited to them, so its result isn't limited to those dates\./

describe('a research plan still unbounded after the repair round is SAID in UCT\'s fixed words', () => {
  it('dates_unbounded on the envelope: the fixed sentence naming the member\'s date phrase, and the plan still runs', async () => {
    const p = setupPanel()
    const { say, board } = p.mount(...ONE())
    p.st.envelopes.push((b) => ({ ...p.env('apply', [{ action: 'chart.setTimeframe', target: b.context.charts[0].ref, args: { timeframe: 'W' } }], ''), dates_unbounded: 'since 2015' }))
    const out = await say('how did this chart do after big gap ups since 2015')
    expect(out).toMatch(NOTE_RX)
    expect(board.state.widgets.find(w => w.id === 'c')?.opts?.tf).toBe('W')     // the plan ran; the member was told
  }, 30000)

  it('no dates_unbounded: no sentence (the plan carried its bound, or the flag is off)', async () => {
    const p = setupPanel()
    const { say } = p.mount(...ONE())
    p.st.envelopes.push((b) => p.env('apply', [{ action: 'chart.setTimeframe', target: b.context.charts[0].ref, args: { timeframe: 'W' } }], ''))
    const out = await say('how did this chart do after big gap ups since 2015')
    expect(out).not.toMatch(/couldn't be limited to them/)
  }, 30000)

  it('the sentence is fixed: quotes stripped, the phrase capped', () => {
    expect(researchDatesNote('since “2015”')).toMatch(NOTE_RX)
    expect(researchDatesNote('x'.repeat(200))).toContain(`(“${'x'.repeat(60)}”)`)
  })
})
