// TARGET vs REFERENCE (UCT_AGENT_TARGET_ROLES_ENABLED, default OFF; C:/w/pl-notes/TARGET-VS-REFERENCE-1208.md): the roles the readers
// already read (conversation.chartRoles) and the plan's own `from` (argRefs) — R1 a copy onto itself; R2 a match sentence whose
// plan writes the reference; R3 a copy op that misses the named destination. Every correct plan of the class passes; every
// role-swapped one is caught. Two owner forms are KNOWN-UNCOVERED (no existing reader reads them; option 3 is the design).
import { describe, it, expect, afterEach, vi } from 'vitest'
import { cleanup } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { setupPanel, TWO, FOUR } from './testing/panelHarness'
import { targetRoleVerdict } from './targetRoles'
import { chartRoles } from './conversation'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
registerBuiltins()
afterEach(() => { vi.restoreAllMocks(); cleanup() })

const hostOf = (board, sel = null) => {
  const p = setupPanel()
  const { h } = p.mount(...board)
  if (sel) p.select(sel)
  const charts = h.charts.list()
  const ref = (sym) => charts.find(c => String(c.symbol).toUpperCase() === sym)?.ref
  return { h, ref }
}
const ixe = (r) => `ixe:${r}`
const copyTo = (to, from) => ({ action: 'indicatorCopy.copyTo', target: ixe(to), args: { from, instances: [] } })
const copyLook = (to, from) => ({ action: 'chartSetup.copyLook', target: to, args: { from } })
const tf = (on, t = 'W') => ({ action: 'chart.setTimeframe', target: on, args: { timeframe: t } })
const add = (on) => ({ action: 'indicator.add', target: ixe(on), args: { defId: 'ema', inputs: [{ key: 'period', value: 21 }] } })
const verdict = (h, ops, text) => targetRoleVerdict({ host: h, ops, text })

// TWO(): NVDA on the LEFT ('cl'), AMD on the RIGHT ('cr')
const CASES = [
  // [id, text, board, selected, correct(ref), swapped(ref) | null, rule]
  ['nlm1-dev[17]', 'copy all the studies from this chart onto the right chart', TWO, 'cl', (r) => [copyTo(r('AMD'), r('NVDA'))], (r) => [copyTo(r('NVDA'), r('AMD'))], 'R3'],
  ['nlm1-dev[41]', 'make the left one match the right one', TWO, null, (r) => [copyLook(r('NVDA'), r('AMD'))], (r) => [copyLook(r('AMD'), r('NVDA'))], 'R2'],
  ['corpus p1-04', 'make the left chart look like the right one', TWO, null, (r) => [copyLook(r('NVDA'), r('AMD'))], (r) => [tf(r('AMD'))], 'R2'],
  ['corpus p2-04', 'copy the indicators from the left chart to the right one', TWO, null, (r) => [copyTo(r('AMD'), r('NVDA'))], (r) => [copyTo(r('NVDA'), r('AMD'))], 'R3'],
  // (the copy reader's chart resolution does not read "the chart on the right": no role — the correct plan passes, a swap is NOT
  // caught by R3; R1 still catches a copy onto its own chart)
  ['dev-nl1 d-p2-05', 'Copy these indicators to the chart on the right', TWO, 'cl', (r) => [copyTo(r('AMD'), r('NVDA'))], null, null],
  ['dev-nl1 d-p2-10', 'Make the left chart look like the right one', TWO, null, (r) => [], (r) => [tf(r('AMD'))], 'R2'],
  ['suite: match this one', 'make all my charts match this one', FOUR, 'c0', (r) => [tf(r('QQQ')), tf(r('NVDA')), tf(r('TSLA'))], (r) => [tf(r('SPY'))], 'R2'],
  ['suite: look like the one next to it', 'make this chart look like the one next to it', TWO, 'cl', (r) => [copyLook(r('NVDA'), r('AMD'))], (r) => [copyLook(r('AMD'), r('NVDA'))], 'R2'],
  ['owner: match', 'make the left chart match the right one', TWO, null, (r) => [copyLook(r('NVDA'), r('AMD'))], (r) => [tf(r('AMD'))], 'R2'],
  ['owner: copy onto', "copy NVDA's indicators onto AMD", TWO, null, (r) => [copyTo(r('AMD'), r('NVDA'))], (r) => [copyTo(r('NVDA'), r('AMD'))], 'R3'],
]

describe('the class: every correct plan passes, every role-swapped plan is caught', () => {
  it.each(CASES)('%s: "%s"', (_id, text, board, sel, correct, swapped, rule) => {
    const { h, ref } = hostOf(board(), sel)
    expect(verdict(h, correct(ref), text)).toBe(null)
    if (swapped) expect(verdict(h, swapped(ref), text)?.rule).toBe(rule)
  })
})

describe('phrasings that are NOT the class, or compound: never judged', () => {
  it.each([
    ['make all my charts match the top left timeframe', FOUR, null, (r) => [tf(r('QQQ')), tf(r('NVDA')), tf(r('TSLA'))]],
    ['put a 21 ema on the left panel and mirror its studies onto the right one', TWO, null, (r) => [add(r('NVDA')), copyTo(r('AMD'), r('NVDA'))]],
    ['Add the 9 and 20 EMA, make the 9 green, move RSI into its own pane, and copy those indicators to my other charts.', TWO, 'cl', (r) => [add(r('NVDA')), copyTo(r('AMD'), r('NVDA'))]],
    ['copy the Momentum list to my clipboard', TWO, null, (r) => [tf(r('NVDA'))]],
    ['create a custom copy of the rsi', TWO, null, (r) => [add(r('NVDA'))]],
    ['make a copy of the NVDA chart', TWO, null, (r) => [tf(r('AMD'))]],
    // a symbol the step WRITES is a destination: R1-R3 read no tickers at all
    ['change the QQQ chart to AAPL', () => TWO('QQQ', 'AMD'), null, (r) => [{ action: 'chart.setSymbol', target: r('QQQ'), args: { symbol: 'AAPL' } }]],
  ])('"%s"', (text, board, sel, ops) => {
    const { h, ref } = hostOf(board(), sel)
    expect(verdict(h, ops(ref), text)).toBe(null)
  })
  it('R3 never judges a NON-copy op, even one on a chart the copy sentence does not name', () => {
    const { h, ref } = hostOf(TWO(), 'cl')
    expect(verdict(h, [add(ref('NVDA'))], 'copy the indicators from the left chart to the right one')).toBe(null)
  })
  it('R2 counts a `from` READ of the reference as no write', () => {
    const { h, ref } = hostOf(TWO())
    expect(verdict(h, [copyLook(ref('NVDA'), ref('AMD'))], 'make the left chart look like the right one')).toBe(null)
  })
})

describe('roles are read exactly as the readers read them', () => {
  it('a COMPOUND sentence is never a match sentence (the reader is anchored on the whole message)', () => {
    const { h, ref } = hostOf(TWO())
    const text = 'make the left chart look like the right one, then put a 21 ema on the right one'
    expect(chartRoles(text, { host: h })).toBe(null)
    expect(verdict(h, [copyLook(ref('NVDA'), ref('AMD')), add(ref('AMD'))], text)).toBe(null)
  })
  it('the reference is never counted among the targets', () => {
    const { h, ref } = hostOf(TWO())
    const r = chartRoles('make the left chart look like the right one', { host: h })
    expect(r).toEqual({ kind: 'match', targets: [ref('NVDA')], reference: ref('AMD') })
    const v = verdict(h, [tf(ref('AMD'))], 'make the left chart look like the right one')
    expect(v.targets).toEqual([ref('NVDA')])
    expect(v.reference).toBe(ref('AMD'))
  })
})

describe('R1: structural, no words', () => {
  it('a copy onto its own chart is caught whatever the words say', () => {
    const { h, ref } = hostOf(TWO())
    for (const text of ['copy the indicators over', 'do the thing', '']) {
      expect(verdict(h, [copyTo(ref('NVDA'), ref('NVDA'))], text)?.rule).toBe('R1')
      expect(verdict(h, [copyLook(ref('AMD'), ref('AMD'))], text)?.rule).toBe('R1')
    }
    expect(verdict(h, [copyTo(ref('AMD'), ref('NVDA'))], 'copy the indicators over')).toBe(null)
  })
})

describe('KNOWN-UNCOVERED (no existing reader; option 3 designs them) — pinned so covering them is a deliberate change', () => {
  it.each([
    ['retune the AMD chart like the NVDA chart', (r) => [tf(r('NVDA'))]],
    ["set this chart's timeframe to the same as that one", (r) => [tf(r('NVDA'))]],
  ])('KNOWN-UNCOVERED: "%s" — no role is read, a write on the reference is not caught', (text, ops) => {
    const { h, ref } = hostOf(TWO(), 'cr')
    expect(chartRoles(text, { host: h })).toBe(null)
    expect(verdict(h, ops(ref), text)).toBe(null)
  })
})

// ── the hooks: v1's model path (asks / refuses) and v2's target check (refuses the step) ──────────────────────────────────────
import { screen, waitFor } from '@testing-library/react'
import * as agentClient from './agentClient'
import { installStepServer } from './testing/stepServer'

const ixeOf = (b, sym) => (b.context.indicatorEdits || []).find(x => x.symbol === sym)?.ref
const chOf = (b, sym) => b.context.charts.find(c => c.label.includes(`(${sym})`)).ref
const copyEnv = (to, from) => (b) => [{ action: 'indicatorCopy.copyTo', target: ixeOf(b, to), args: { from: chOf(b, from), instances: [] } }]

describe('v1 model path', () => {
  const run = async ({ roles = true, msg, ops }) => {
    agentClient._resetAgentConfig()
    if (roles) vi.spyOn(agentClient, 'serverTargetRoles').mockImplementation(() => true)
    const p = setupPanel()
    const { say } = p.mount(...TWO())
    p.st.envelopes.push(b => p.env('apply', ops(b)))
    const out = await say(msg)
    return { p, out, questions: screen.queryAllByTestId('agent-question').map(q => q.textContent) }
  }
  it('R3: a copy onto the REFERENCE ("from the left … to the right one", plan copies onto the left) → asked, the destination offered', async () => {
    const { questions, p } = await run({ msg: 'copy the indicators from the left chart to the right one', ops: copyEnv('NVDA', 'AMD') })
    expect(p.turns()).toBe(1)
    expect(questions).toHaveLength(1)
    expect(questions[0]).toContain('You named Chart (AMD) as the chart to change')
    expect(questions[0]).not.toMatch(/Chart \(AMD\).*Chart \(AMD\).*Chart \(AMD\)/)
  }, 30000)
  it('the correct copy is not asked about (whatever the capability then says)', async () => {
    const { questions, out } = await run({ msg: 'copy the indicators from the left chart to the right one', ops: copyEnv('AMD', 'NVDA') })
    expect(questions.filter(q => q.includes('You named'))).toHaveLength(0)
    expect(out).not.toContain('You named')
  }, 30000)
  it('R1: a copy onto its own chart → refused, nothing runs', async () => {
    const { out } = await run({ msg: 'copy the indicators onto the AMD chart', ops: copyEnv('AMD', 'AMD') })
    expect(out).toContain('copy a chart onto itself')
  }, 30000)
  it('flag OFF: the swapped copy is not role-checked (master behaviour)', async () => {
    const { questions, out } = await run({ roles: false, msg: 'copy the indicators from the left chart to the right one', ops: copyEnv('NVDA', 'AMD') })
    expect([...questions, out].join(' ')).not.toContain('You named')
  }, 30000)
})

describe('v2 target check (both flags on): the role verdict comes FIRST and refuses the step', () => {
  const settled = async (srv) => { await waitFor(() => { if (screen.queryByTestId('agent-typing') || srv.stream) throw new Error('busy') }, { timeout: 10000 }) }
  const v2 = async ({ roles = true, msg, steps }) => {
    agentClient._resetAgentConfig()
    vi.spyOn(agentClient, 'serverV2TargetCheck').mockImplementation(() => 'card')
    if (roles) vi.spyOn(agentClient, 'serverTargetRoles').mockImplementation(() => true)
    const p = setupPanel()
    const srv = installStepServer(p, steps)
    const { say } = p.mount(...TWO())
    await say(msg)
    await settled(srv)
    srv.uninstall?.()
    return srv.results
  }
  const copyStep = (to, from) => (c) => ({ action: 'indicatorCopy.copyTo', target: (c.body.context.indicatorEdits || []).find(x => x.symbol === to)?.ref,
    args: { from: c.body.context.charts.find(x => x.label.includes(`(${from})`)).ref, instances: [] } })
  it('R3 swapped copy, unique destination → HARD: refused twice, never run', async () => {
    const res = await v2({ msg: 'copy the indicators from the left chart to the right one', steps: [copyStep('NVDA', 'AMD'), copyStep('NVDA', 'AMD'), { reply: 'ok' }] })
    expect(res.map(r => r.status)).toEqual(['refused', 'refused'])
    expect(res[0].refusal).toContain('as the chart to change')
    expect(res[0].refusal).toContain('it will not run on')                 // HARD: the target is unique
    expect(res[1].refusal).toContain('it will not run on')                 // the insist is refused by the check itself
  }, 30000)
  it('R1 self-copy → HARD', async () => {
    const res = await v2({ msg: 'copy the indicators onto the AMD chart', steps: [copyStep('AMD', 'AMD'), copyStep('AMD', 'AMD'), { reply: 'ok' }] })
    expect(res.map(r => r.status)).toEqual(['refused', 'refused'])
    expect(res[0].refusal).toContain('onto itself')
    expect(res[1].refusal).toContain('onto itself')                        // HARD: the insist is refused by the check itself
  }, 30000)
  it('roles flag OFF: the target check alone does not catch the swapped copy (the gap this closes)', async () => {
    const res = await v2({ roles: false, msg: 'copy the indicators from the left chart to the right one', steps: [copyStep('NVDA', 'AMD'), { reply: 'ok' }] })
    expect(res.every(r => !String(r.refusal || '').includes('as the chart to change'))).toBe(true)
  }, 30000)
})

// ── DECLARED ROLES (option 3, the same flag): the model declares the reference; a plan that writes it is caught ─────────────
describe('declared reference (rule D)', () => {
  it.each([
    ['retune the AMD chart like the NVDA chart', null],
    ["set this chart's timeframe to the same as that one", 'AMD'],
  ])('KNOWN-UNCOVERED "%s" is COVERED when the model declares the reference (and only then)', (text, sel) => {
    const { h, ref } = hostOf(TWO(), sel ? undefined : null)
    const wrong = [tf(ref('NVDA'))]
    expect(targetRoleVerdict({ host: h, ops: wrong, text, declared: ref('NVDA') })?.rule).toBe('D')
    expect(targetRoleVerdict({ host: h, ops: wrong, text, declared: null })).toBe(null)            // missing: no objection
    expect(targetRoleVerdict({ host: h, ops: [tf(ref('AMD'))], text, declared: ref('NVDA') })).toBe(null)   // correct plan
  })
  it('a declared ref of another kind (the indicators entry of the chart) resolves to its chart', () => {
    const { h, ref } = hostOf(TWO())
    expect(targetRoleVerdict({ host: h, ops: [tf(ref('NVDA'))], text: 'x', declared: ixe(ref('NVDA')) })?.rule).toBe('D')
  })
})

describe('declared reference through the panels', () => {
  const settled2 = async (srv) => { await waitFor(() => { if (screen.queryByTestId('agent-typing') || srv.stream) throw new Error('busy') }, { timeout: 10000 }) }
  it('v1: the envelope declares the right chart and the plan writes it → asked; no declaration → runs; flag OFF → runs', async () => {
    for (const [roles, declare, asked] of [[true, true, true], [true, false, false], [false, true, false]]) {
      agentClient._resetAgentConfig()
      if (roles) vi.spyOn(agentClient, 'serverTargetRoles').mockImplementation(() => true)
      const p = setupPanel()
      const { say } = p.mount(...TWO())
      // (no other rail objects here: "the left … the right one" names both charts, so only the declaration says which is which)
      p.st.envelopes.push(b => ({ ...p.env('apply', [{ action: 'chart.setTimeframe', target: chOf(b, 'AMD'), args: { timeframe: 'W' } }]),
        ...(declare ? { roles: { reference: chOf(b, 'AMD') } } : {}) }))
      const out = await say('retune the left chart like the right one')
      expect(out.includes('as the chart to follow')).toBe(asked)
      vi.restoreAllMocks(); cleanup()
    }
  }, 60000)
  it('v2: a step declaring NVDA as its reference while writing NVDA → HARD refusal; the same step on AMD → runs', async () => {
    for (const [on, want] of [['NVDA', ['refused', 'refused']], ['AMD', ['done']]]) {
      agentClient._resetAgentConfig()
      vi.spyOn(agentClient, 'serverV2TargetCheck').mockImplementation(() => 'card')
      vi.spyOn(agentClient, 'serverTargetRoles').mockImplementation(() => true)
      const p = setupPanel()
      const step = (c) => ({ action: 'chart.setTimeframe', target: chOf(c.body, on), args: { timeframe: 'W' }, reference: chOf(c.body, 'NVDA') })
      const srv = installStepServer(p, on === 'NVDA' ? [step, step, { reply: 'ok' }] : [step, { reply: 'ok' }])
      const { say } = p.mount(...TWO())
      await say('retune the AMD chart like the NVDA chart')
      await settled2(srv)
      expect(srv.results.map(r => r.status)).toEqual(want)
      if (on === 'NVDA') expect(srv.results[0].refusal).toContain('the chart to follow')
      srv.uninstall?.(); vi.restoreAllMocks(); cleanup()
    }
  }, 60000)
})
