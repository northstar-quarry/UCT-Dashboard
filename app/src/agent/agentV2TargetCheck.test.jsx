// V2 TARGET CHECK (UCT_AGENT_V2_TARGET_CHECK_ENABLED, default OFF; C:/w/pl-notes/V2-WRONG-CHART-SAFETY-1208.md): planner v2's step
// group is checked against the member's words with v1's chart-target rails (as verdicts); an objection goes back to the MODEL as the
// step's refusal (never a browser question). HARD (no chart referred to; a named ticker on exactly ONE other chart): never runs.
// SOFT: the model may re-aim, ask, or insist once → an approval card ('card', the default) or a run ('apply', an owner option).
// After 2 challenges in a turn every further objected attempt is refused. Off: the v2 step path is unchanged.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { cleanup, screen, waitFor } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { setupPanel, TWO, FOUR, bareSettings } from './testing/panelHarness'
import { installStepServer } from './testing/stepServer'
import * as agentClient from './agentClient'
import { targetCheckSentence, TARGET_CHALLENGES } from './steps'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
registerBuiltins()

let p, srv
beforeEach(() => { agentClient._resetAgentConfig(); p = setupPanel() })
afterEach(() => { srv?.uninstall?.(); vi.restoreAllMocks(); cleanup() })

const on = (mode = 'card') => vi.spyOn(agentClient, 'serverV2TargetCheck').mockImplementation(() => mode)
const refOf = (c, sym, n = 0) => c.body.context.charts.filter(x => String(x.label || '').includes(`(${sym})`))[n]?.ref
const refAt = (c, i) => c.body.context.charts[i].ref
const tfOf = (board, id) => board.state.widgets.find(w => w.id === id)?.opts?.tf || 'D'
const settled = async () => { await waitFor(() => { if (screen.queryByTestId('agent-typing') || srv.stream) throw new Error('busy') }, { timeout: 10000 }) }
const tf = (target, timeframe = 'W') => ({ action: 'chart.setTimeframe', target, args: { timeframe } })
const statuses = () => srv.results.map(r => r.status)
const refusals = () => srv.results.map(r => r.refusal || '')
const LINKED = () => [[
  { id: 'la', type: 'chart', x: 0, y: 0, w: 12, h: 20, color: 'A', opts: { settings: bareSettings() } },
  { id: 'lb', type: 'chart', x: 12, y: 0, w: 12, h: 20, color: 'A', opts: { settings: bareSettings() } },
], { A: 'NVDA' }]

describe('flag off: the v2 step path is unchanged', () => {
  it('a step on a chart the words never named runs as before (no check, no extra round)', async () => {
    srv = installStepServer(p, [(c) => tf(refOf(c, 'AMD')), { reply: 'Done.' }])
    const { say, board } = p.mount(...TWO())
    await say('tune the cadence for me')
    await settled()
    expect(statuses()).toEqual(['done'])
    expect(tfOf(board, 'cr')).toBe('W')
  }, 30000)
})

describe('HARD: never runs', () => {
  it('H-a: two charts, no chart referred to → refused, and refused again when insisted', async () => {
    on()
    srv = installStepServer(p, [(c) => tf(refOf(c, 'AMD')), (c) => tf(refOf(c, 'AMD')), { reply: 'Which chart do you mean?' }])
    const { say, board } = p.mount(...TWO())
    await say('tune the cadence for me')
    await settled()
    expect(statuses()).toEqual(['refused', 'refused'])
    expect(refusals().every(r => r.startsWith('Target check: the member did not refer to the chart'))).toBe(true)
    expect(tfOf(board, 'cl')).toBe('D'); expect(tfOf(board, 'cr')).toBe('D')
    expect(screen.queryAllByTestId('agent-question')).toHaveLength(0)            // never a browser question
  }, 30000)

  it('H-b: the named ticker is on exactly one chart and the step writes the other → refused (twice); re-aimed → runs', async () => {
    on()
    srv = installStepServer(p, [(c) => tf(refOf(c, 'AMD')), (c) => tf(refOf(c, 'AMD')), (c) => tf(refOf(c, 'NVDA')), { reply: 'Done.' }])
    const { say, board } = p.mount(...TWO())
    await say('retune the NVDA panel for me')
    await settled()
    expect(statuses()).toEqual(['refused', 'refused', 'done'])
    expect(refusals()[0]).toContain('Chart (NVDA)')                              // the candidate is named (ref + label)
    expect(tfOf(board, 'cr')).toBe('D'); expect(tfOf(board, 'cl')).toBe('W')
  }, 30000)

  it.each([['TWO_SAME', () => TWO('NVDA', 'NVDA')], ['linked', LINKED]])('(c) %s: a ticker on TWO charts is never "exactly one": soft, an insist is a card', async (_l, board0) => {
    on()
    srv = installStepServer(p, [(c) => tf(refAt(c, 1)), (c) => tf(refAt(c, 1)), { reply: 'ok' }])
    const { say } = p.mount(...board0())
    await say('retune the NVDA panel for me')
    await settled()
    // never HARD: either no objection at all (the linked pair reads as one reference) or a SOFT one whose insist is a card
    expect(refusals().some(r => r.includes('did not refer'))).toBe(false)
    if (statuses()[0] === 'refused') expect(statuses()[1]).toBe('proposed')
    else expect(statuses()[0]).toBe('done')
  }, 30000)
})

// (c) H-b with the named ticker on TWO charts and the step on a THIRD chart (another symbol): the ticker rail objects, but a ticker
// on two charts is never "exactly one" — SOFT (an insist is a card), never HARD
const W3 = (id, x, color, sym) => ({ id, type: 'chart', x, y: 0, w: 8, h: 20, color, opts: { settings: bareSettings() } })
const SAME_PLUS_AMD = () => [[W3('s1', 0, 'N'), W3('s2', 8, 'N'), W3('s3', 16, 'N')], { 'N:s1': 'NVDA', 'N:s2': 'NVDA', 'N:s3': 'AMD' }]
const LINKED_PLUS_AMD = () => [[W3('la', 0, 'A'), W3('lb', 8, 'A'), W3('s3', 16, 'N')], { A: 'NVDA', 'N:s3': 'AMD' }]
describe('(c) H-b never counts a ticker on two charts as "exactly one"', () => {
  it.each([['TWO_SAME + AMD', SAME_PLUS_AMD], ['linked pair + AMD', LINKED_PLUS_AMD]])('%s: step on the AMD chart → SOFT, an insist is a card', async (_l, board0) => {
    on()
    srv = installStepServer(p, [(c) => tf(refOf(c, 'AMD')), (c) => tf(refOf(c, 'AMD')), { reply: 'ok' }])
    const { say, board } = p.mount(...board0())
    await say('retune the NVDA panel for me')
    await settled()
    expect(statuses()).toEqual(['refused', 'proposed'])
    expect(refusals()[0]).not.toContain('did not refer')
    expect(tfOf(board, 's3')).toBe('D')
  }, 30000)
})

describe('SOFT: correct, ask, or insist once', () => {
  const SAME = () => TWO('NVDA', 'NVDA')
  it('insist → an approval card by default (nothing written before the member approves)', async () => {
    on()
    srv = installStepServer(p, [(c) => tf(refAt(c, 0)), (c) => tf(refAt(c, 0)), { reply: 'ok' }])
    const { say, board } = p.mount(...SAME())
    await say('retune the NVDA panel for me')
    await settled()
    expect(statuses()).toEqual(['refused', 'proposed'])
    expect(refusals()[0]).toContain('shows it to the member for approval first')
    expect(screen.getAllByTestId('agent-proposal').length).toBeGreaterThan(0)
    void board
  }, 30000)

  it("insist → runs as planned only with the owner's 'apply' option", async () => {
    on('apply')
    srv = installStepServer(p, [(c) => tf(refAt(c, 0)), (c) => tf(refAt(c, 0)), { reply: 'ok' }])
    const { say, board } = p.mount(...SAME())
    await say('retune the NVDA panel for me')
    await settled()
    expect(statuses()).toEqual(['refused', 'done'])
    expect(refusals()[0]).toContain('runs it as is')
    expect(tfOf(board, 'cl')).toBe('W')
  }, 30000)

  it('a re-aimed step is checked fresh, and one the words name exactly runs with no challenge', async () => {
    on()
    srv = installStepServer(p, [(c) => tf(refOf(c, 'AMD')), { reply: 'ok' }])
    const { say, board } = p.mount(...TWO())
    await say('retune the AMD panel for me')
    await settled()
    expect(statuses()).toEqual(['done'])
    expect(tfOf(board, 'cr')).toBe('W')
  }, 30000)

  it(`(b) after ${TARGET_CHALLENGES} challenges in a turn, ANY further objected attempt is refused — an insist included`, async () => {
    on('apply')
    srv = installStepServer(p, [(c) => tf(refAt(c, 0)), (c) => tf(refAt(c, 1)), (c) => tf(refAt(c, 0)), (c) => tf(refAt(c, 1)), { reply: 'ok' }])
    const { say, board } = p.mount(...SAME())
    await say('retune the NVDA panel for me')
    await settled()
    expect(statuses()).toEqual(['refused', 'refused', 'refused', 'refused'])
    expect(refusals()[2]).toContain('no more target retries')
    expect(tfOf(board, 'cl')).toBe('D'); expect(tfOf(board, 'cr')).toBe('D')
  }, 30000)
})

describe('a place or line in the words IS a reference (never HARD)', () => {
  it('[REF-1] "the bottom two" on a four-chart board, steps on the bottom row → pass-through (runs, no challenge)', async () => {
    on()
    const bottom = (c) => c.body.context.charts.filter(x => /bottom/.test(String(x.position || '')))
    srv = installStepServer(p, [(c) => ({ group: bottom(c).map(x => tf(x.ref, '60')) }), { reply: 'ok' }])
    const { say } = p.mount(...FOUR())
    await say('retune the bottom two panels to hourly and leave the top two exactly as they are')
    await settled()
    expect(statuses().every(st => st === 'done')).toBe(true)
    expect(refusals().some(r => r.includes('Target check'))).toBe(false)
  }, 30000)
  it('[REF-2] "the bottom two", a step on a TOP chart → SOFT (a place was stated), never HARD', async () => {
    on()
    srv = installStepServer(p, [(c) => tf(refAt(c, 0), '60'), { reply: 'ok' }])
    const { say } = p.mount(...FOUR())
    await say('retune the bottom two panels to hourly')
    await settled()
    expect(statuses()).toEqual(['refused'])
    expect(refusals()[0]).not.toContain('did not refer')
  }, 30000)
})

describe('the pass-through is EXACT: words that name a chart outside the writes are checked', () => {
  it.each([
    ['retune the AMD panel, not the NVDA one'],
  ])('[EXACT] "%s", step on the NVDA chart → challenged (not passed through)', async (msg) => {
    on()
    srv = installStepServer(p, [(c) => tf(refOf(c, 'NVDA')), { reply: 'ok' }])
    const { say } = p.mount(...TWO())
    await say(msg)
    await settled()
    expect(statuses()).toEqual(['refused'])
  }, 30000)
})

describe('H4-PLACED (for the AUDIT-2 tier decision): the words place the target elsewhere — SOFT today', () => {
  it('[H4P-1] "the bottom-left panel", step on the top-left chart → challenged with the bottom-left ref; an insist is a card', async () => {
    on()
    srv = installStepServer(p, [(c) => tf(refAt(c, 0)), (c) => tf(refAt(c, 0)), { reply: 'ok' }])
    const { say, board } = p.mount(...FOUR())
    await say('retune the bottom-left panel for me')
    await settled()
    expect(statuses()[0]).toBe('refused')
    expect(refusals()[0]).not.toContain('did not refer')
    expect(statuses()[1]).toBe('proposed')
    expect(['c0', 'c1', 'c2', 'c3'].map(id => tfOf(board, id))).toEqual(['D', 'D', 'D', 'D'])
  }, 30000)
  it('[H4P-2] corrected to the bottom-left chart → runs', async () => {
    on()
    srv = installStepServer(p, [(c) => tf(refAt(c, 0)), (c) => tf(c.body.context.charts.find(x => /QQQ|NVDA|TSLA|SPY/.test(x.label) && x.position === 'bottom-left')?.ref || refAt(c, 2)), { reply: 'ok' }])
    const { say } = p.mount(...FOUR())
    await say('retune the bottom-left panel for me')
    await settled()
    expect(statuses()).toEqual(['refused', 'done'])
  }, 30000)
})

describe('(d) the objection the model reads: refs and labels only', () => {
  it('never the member\'s words or a value, in every shape', () => {
    const refMap = { c1: { ref: 'cl' }, c2: { ref: 'cr' } }
    const host = { charts: { list: () => [{ ref: 'cl', label: 'Chart (NVDA)' }, { ref: 'cr', label: 'Chart (AMD)' }] } }
    const shapes = [
      targetCheckSentence({ tier: 'H', wrote: ['cr'], candidates: ['cl'] }, refMap, host),
      targetCheckSentence({ tier: 'H', wrote: ['cr'], candidates: [] }, refMap, host),
      targetCheckSentence({ tier: 'S', wrote: ['cr'], candidates: ['cl'] }, refMap, host),
      targetCheckSentence({ tier: 'S', wrote: ['cr'], candidates: [] }, refMap, host, { mode: 'apply' }),
      targetCheckSentence({ tier: 'S', wrote: ['cr'], candidates: ['cl'] }, refMap, host, { capped: true }),
      targetCheckSentence({ tier: 'H', why: 'unique-ticker', wrote: ['cr'], candidates: ['cl'] }, refMap, host),
    ]
    for (const s of shapes) {
      expect(s.startsWith('Target check: ')).toBe(true)
      expect(s).not.toMatch(/zebra|weekly|\d{2,}/i)
      expect(s).toContain('c2 (Chart (AMD))')
    }
    expect(shapes[0]).toContain('c1 (Chart (NVDA))')
  })

  it('through the panel: a refusal never carries the member words', async () => {
    on()
    srv = installStepServer(p, [(c) => tf(refOf(c, 'AMD')), { reply: 'ok' }])
    const { say } = p.mount(...TWO())
    await say('tune the cadence zebra 2024 please')
    await settled()
    expect(statuses()).toEqual(['refused'])
    expect(refusals()[0]).not.toMatch(/zebra|2024|please|cadence/i)
  }, 30000)
})
