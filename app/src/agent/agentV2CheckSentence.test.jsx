// V2 TARGET CHECK — the objection states only what the rail that fired found (C:/w/pl-notes/V2-GAPS-1210.md (iii), both AUDITs 12-10).
// A rail that only ASKS (a deictic with no referent, words that name no chart) offers every chart as a choice: those choices are
// options, not a chart the words point at. Such a verdict never carries candidates, and its sentence never says "point at"; it says
// the words do not say which chart. A rail that LOCATES charts (a deictic re-aim, a place, a ticker) still names them.
// The sentence is the v2 step refusal only: v1 and the check-off v2 path never build it (flag-off pins below).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { cleanup, screen, waitFor } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { setupPanel, TWO, FOUR } from './testing/panelHarness'
import { installStepServer } from './testing/stepServer'
import * as agentClient from './agentClient'
import { targetCheckSentence } from './steps'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
registerBuiltins()

let p, srv
beforeEach(() => { agentClient._resetAgentConfig(); p = setupPanel() })
afterEach(() => { srv?.uninstall?.(); vi.restoreAllMocks(); cleanup() })

const on = (mode = 'card') => vi.spyOn(agentClient, 'serverV2TargetCheck').mockImplementation(() => mode)
const refOf = (c, sym) => c.body.context.charts.find(x => String(x.label || '').includes(`(${sym})`))?.ref
const tf = (target, timeframe = 'W') => ({ action: 'chart.setTimeframe', target, args: { timeframe } })
const tfOf = (board, id) => board.state.widgets.find(w => w.id === id)?.opts?.tf || 'D'
const settled = async () => { await waitFor(() => { if (screen.queryByTestId('agent-typing') || srv.stream) throw new Error('busy') }, { timeout: 10000 }) }
const statuses = () => srv.results.map(r => r.status)
const refusals = () => srv.results.map(r => r.refusal || '')

const refMap = { c1: { ref: 'cl' }, c2: { ref: 'cr' } }
const host = { charts: { list: () => [{ ref: 'cl', label: 'Chart (NVDA)' }, { ref: 'cr', label: 'Chart (AMD)' }] } }
const CARD = 'Call the step on the chart they mean, or ask_member if it is unclear. Calling this same step again shows it to the member for approval first.'
const APPLY = 'Call the step on the chart they mean, or ask_member if it is unclear. Calling this same step again runs it as is.'

describe('the SOFT sentence per rail (exact)', () => {
  it('a locating rail (ticker / spatial / deictic re-aim) with a candidate: "point at" the candidate', () => {
    for (const rails of [['ticker'], ['spatial'], ['deictic']]) {
      expect(targetCheckSentence({ tier: 'S', rails, wrote: ['cr'], candidates: ['cl'] }, refMap, host))
        .toBe(`Target check: the member's words point at c1 (Chart (NVDA)), not c2 (Chart (AMD)). ${CARD}`)
    }
  })

  it('UNNAMED only, no candidate: the words do not say which chart — never "point at"', () => {
    expect(targetCheckSentence({ tier: 'S', rails: ['unnamed'], wrote: ['cr'], candidates: [] }, refMap, host))
      .toBe(`Target check: the member's words do not say which chart to change, and this step changes c2 (Chart (AMD)). ${CARD}`)
    expect(targetCheckSentence({ tier: 'S', rails: ['unnamed'], wrote: ['cr'], candidates: [] }, refMap, host, { mode: 'apply' }))
      .toBe(`Target check: the member's words do not say which chart to change, and this step changes c2 (Chart (AMD)). ${APPLY}`)
  })

  it('DEICTIC with no referent, no candidate: the words refer back without saying which (deictic is stated first)', () => {
    for (const rails of [['deictic'], ['deictic', 'unnamed'], ['unnamed', 'deictic']]) {
      expect(targetCheckSentence({ tier: 'S', rails, wrote: ['cr'], candidates: [] }, refMap, host))
        .toBe(`Target check: the member's words refer back to a chart without saying which one, and this step changes c2 (Chart (AMD)). ${CARD}`)
    }
  })

  it('any other rail with no candidate keeps the earlier sentence', () => {
    for (const rails of [['ticker'], ['spatial'], []]) {
      expect(targetCheckSentence({ tier: 'S', rails, wrote: ['cr'], candidates: [] }, refMap, host))
        .toBe(`Target check: the member's words do not say which chart, not c2 (Chart (AMD)). ${CARD}`)
    }
  })

  it('no SOFT sentence says "point at" without a candidate, whatever rails fired', () => {
    for (const rails of [['deictic'], ['unnamed'], ['spatial'], ['ticker'], ['deictic', 'unnamed', 'spatial', 'ticker'], []]) {
      for (const opts of [{}, { mode: 'apply' }, { capped: true }]) {
        expect(targetCheckSentence({ tier: 'S', rails, wrote: ['cr'], candidates: [] }, refMap, host, opts)).not.toContain('point at')
      }
    }
  })
})

describe('through the panel: "and the other one too" after a change on the NVDA chart', () => {
  // t1 changes the NVDA chart (the reader takes it: no model step); t2's words name no chart and have no referent the rails can locate, so only
  // the rail that ASKS fires — the step on the AMD chart is objected to, and the sentence never claims the words point at the NVDA chart
  const run = async (mode) => {
    if (mode) on(mode)
    srv = installStepServer(p, [(c) => tf(refOf(c, 'AMD')), { reply: 'Which chart?' }])
    const { say, board } = p.mount(...TWO())
    await say('make the NVDA chart weekly')
    await settled()
    expect(srv.results).toHaveLength(0)
    expect(tfOf(board, 'cl')).toBe('W')
    await say('and the other one too')
    await settled()
    return board
  }

  it('check on (card): refused with the UNNAMED sentence, no "point at c1"', async () => {
    const board = await run('card')
    expect(statuses()).toEqual(['refused'])
    expect(refusals()[0]).toBe(`Target check: the member's words do not say which chart to change, and this step changes c2 (Chart (AMD)). ${CARD}`)
    expect(refusals()[0]).not.toContain('point at')
    expect(tfOf(board, 'cl')).toBe('W'); expect(tfOf(board, 'cr')).toBe('D')
  }, 40000)

  it('check off: unchanged — no objection, the step runs', async () => {
    const board = await run(null)
    expect(statuses()).toEqual(['done'])
    expect(refusals().every(r => r === '')).toBe(true)
    expect(tfOf(board, 'cr')).toBe('W')
  }, 40000)
})

describe('through the panel: a DEICTIC with no referent, 4-chart board, nothing selected, no subject', () => {
  // "that one" refers back to nothing: the deictic rail ASKS, and its choices are every chart (options, not candidates). The QQQ
  // clause is located by the ticker rail, but that chart is written, so no candidate is left: the objection says the words refer
  // back without saying which, never "point at". (#4551 review: with the deictic choices restored as candidates this goes red)
  it('check on (card): "make that one weekly and put the QQQ chart on log" → the DEICTIC sentence, no "point at", nothing written', async () => {
    on('card')
    srv = installStepServer(p, [{ group: [(c) => tf(refOf(c, 'NVDA')), (c) => ({ action: 'chart.setScale', target: refOf(c, 'QQQ'), args: { scale: 'log' } })] },
      { reply: 'Which chart?' }])
    const { say, board } = p.mount(...FOUR())
    expect(p.st.selected).toBe(null)
    await say('make that one weekly and put the QQQ chart on log')
    await settled()
    expect(statuses().length).toBeGreaterThan(0)
    expect(statuses().every(x => x === 'refused')).toBe(true)
    expect(refusals()[0]).toContain('refer back')
    expect(refusals().join(' ')).not.toContain('point at')
    expect(board.state.widgets.every(w => (w.opts?.tf || 'D') === 'D')).toBe(true)
  }, 40000)
})
