// FULFILMENT ACCOUNTING, REPORT-ONLY (AGENT-COMMON-ARCHITECTURE.md §3.5; ROUTING-ROOT-CAUSE (h), owner live test 2026-12-05):
// "Change SPY to weekly, add RSI 14 to NVDA and TSLA, and remove the 200-day SMA from QQQ" ran the first two parts and LISTED
// QQQ's indicators in place of the remove, and the reply never said so. With the server's UCT_AGENT_ITEMS_REPORT on (config
// `items_report`), the model's declared items (`change: true`) are set against the ops that carry them and this execution's
// records, and a change that did not happen is said in a fixed sentence naming the member's quoted words. Flag off: master.
// Through the REAL panel (AgentPanel + useAgent + registry, planner, policy, runtime, receipts); the model is scripted.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { cleanup } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { setupPanel, bareSettings } from './testing/panelHarness'
import { mergeChartSettings } from '../components/chart/chartDefaults'
import { unfulfilledLines, SKIPPED, READ_ONLY, REFUSED } from './fulfilment'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
let itemsReport = false
vi.mock('./agentClient', async (orig) => ({ ...(await orig()), serverItemsReport: () => itemsReport }))
registerBuiltins()

let p
beforeEach(() => { p = setupPanel(); itemsReport = true })
afterEach(() => { vi.restoreAllMocks(); cleanup(); itemsReport = false })

// SPY, QQQ, NVDA, TSLA; QQQ keeps the product's default overlays (its SMA 200 is on the chart), the others are bare
const chart = (id, x, y, settings) => ({ id, type: 'chart', x, y, w: 12, h: 10, color: 'N', opts: { settings } })
const BOARD = () => [[chart('c0', 0, 0, bareSettings()), chart('c1', 12, 0, mergeChartSettings(null)), chart('c2', 0, 10, bareSettings()), chart('c3', 12, 10, bareSettings())],
  { 'N:c0': 'SPY', 'N:c1': 'QQQ', 'N:c2': 'NVDA', 'N:c3': 'TSLA' }]
const rsi = { defId: 'rsi', inputs: [{ key: 'period', value: 14 }] }
const ASK = 'Change SPY to weekly, add RSI 14 to NVDA and TSLA, and remove the 200-day SMA from QQQ'
const item = (id, quote, ops, change = true, kind = 'new') => ({ id, quote, kind, change, ops, targets: [], depends_on: [] })
const ITEMS = (removeOps = [3]) => [
  item('s1', 'Change SPY to weekly', [0]),
  item('s2', 'add RSI 14 to NVDA and TSLA', [1, 2]),
  item('s3', 'remove the 200-day SMA from QQQ', removeOps),
]
const withItems = (disposition, ops, items) => ({ ...p.env(disposition, ops), items })
const plain = (t) => String(t).replace(/\d{1,2}:\d{2}\s?[AP]M/g, '')
const H_OPS = [
  { action: 'chart.setTimeframe', target: 'c0', args: { timeframe: 'W' } },
  { action: 'indicator.add', target: 'ixe:c2', args: rsi },
  { action: 'indicator.add', target: 'ixe:c3', args: rsi },
  { action: 'indicator.list', target: 'ind:c1', args: { filter: null } },
]

describe('fulfilment accounting (report-only): a declared change that did not happen is said, never silent', () => {
  it('(h) the remove was executed as a LIST of QQQ\'s indicators → "Not done" names the remove (never "Answered")', async () => {
    const { say, board } = p.mount(...BOARD())
    p.st.envelopes.push(withItems('apply', H_OPS, ITEMS()))
    const out = await say(ASK)
    expect(p.brief(board, 'c2')).toContain('rsi(14)')                   // the parts that ran still ran
    expect(out).toContain(READ_ONLY('remove the 200-day SMA from QQQ'))
    expect(out).not.toMatch(/Not done: “Change SPY|Not done: “add RSI|Answered: “remove/)
  })

  it('refused: one part dropped by the pre-check while the rest ran → that part is named', async () => {
    const { say } = p.mount(...BOARD())
    const ops = [{ action: 'chart.setTimeframe', target: 'c0', args: { timeframe: 'W' } }, { action: 'indicator.add', target: 'nowhere', args: rsi }]
    p.st.envelopes.push(withItems('apply', ops, [item('s1', 'Change SPY to weekly', [0]), item('s2', 'add RSI 14 to NVDA', [1])]))
    const out = await say('Change SPY to weekly, and add RSI 14 to NVDA')
    expect(out).toContain('Switched timeframe to Weekly')
    expect(out).toContain(REFUSED('add RSI 14 to NVDA'))
    expect(out).not.toMatch(/Not done: “Change SPY/)
  })

  it('skipped: a declared change no op carries → named', async () => {
    const { say } = p.mount(...BOARD())
    p.st.envelopes.push(withItems('apply', H_OPS.slice(0, 3), ITEMS([])))
    const out = await say(ASK)
    expect(out).toContain(SKIPPED('remove the 200-day SMA from QQQ'))
  })

  it('control: every declared change done → no extra sentence', async () => {
    const { say } = p.mount(...BOARD())
    p.st.envelopes.push(withItems('apply', H_OPS.slice(0, 3), [item('s1', 'Change SPY to weekly', [0]), item('s2', 'add RSI 14 to NVDA and TSLA', [1, 2])]))
    const out = await say('Change SPY to weekly, and add RSI 14 to NVDA and TSLA')
    expect(out).not.toMatch(/Not done/)
  })

  it('A6 (no false "not done"): the remove planned correctly goes to its approval card (an indirect but legitimate path) → no line', async () => {
    const { say } = p.mount(...BOARD())
    const ops = [...H_OPS.slice(0, 3), { action: 'indicator.remove', target: 'ixe:c1', args: { instance: 'SMA 200' } }]
    p.st.envelopes.push(withItems('apply', ops, ITEMS()))
    const out = await say(ASK)
    expect(out).not.toMatch(/Not done/)
  })

  it('A6: a question the member asked (change: false) answered by a read → no line', async () => {
    const { say } = p.mount(...BOARD())
    const ops = [H_OPS[0], H_OPS[3]]
    p.st.envelopes.push(withItems('apply', ops, [item('s1', 'Change SPY to weekly', [0]), item('s2', 'what indicators are on QQQ', [1], false, 'question')]))
    const out = await say('Change SPY to weekly, and what indicators are on QQQ')
    expect(out).not.toMatch(/Not done/)
  })

  it('flag OFF: the same envelope (items and all) gives master\'s transcript and records, byte for byte', async () => {
    itemsReport = false
    const a = p.mount(...BOARD())
    p.st.envelopes.push(withItems('apply', H_OPS, ITEMS()))
    await a.say(ASK)
    const withIt = { t: plain(p.transcript()), r: p.st.calls.filter(c => c[1] === '/api/agent/record').map(c => JSON.stringify(c[2]?.outcomeData)) }
    cleanup(); p = setupPanel(); itemsReport = false
    const b = p.mount(...BOARD())
    p.st.envelopes.push(p.env('apply', H_OPS))
    await b.say(ASK)
    const without = { t: plain(p.transcript()), r: p.st.calls.filter(c => c[1] === '/api/agent/record').map(c => JSON.stringify(c[2]?.outcomeData)) }
    expect(withIt).toEqual(without)
    expect(withIt.t).not.toMatch(/Not done/)
  })
})

// the comparison itself, on structured records only
describe('unfulfilledLines (pure)', () => {
  const msg = 'make SPY weekly, add rsi to NVDA, and remove the sma 200 from QQQ'
  const isQuery = (a) => a === 'indicator.list'
  const ops = [
    { action: 'chart.setTimeframe', target: 'c0' },
    { action: 'indicator.add', target: 'ixe:c2' },
    { action: 'indicator.list', target: 'ind:c1' },
  ]
  const items = [item('s1', 'make SPY weekly', [0]), item('s2', 'add rsi to NVDA', [1]), item('s3', 'remove the sma 200 from QQQ', [2])]
  it('one refused, one a read in its place, one done → the refused and the read are each named', () => {
    const outcomes = [{ kind: 'partial', actions: ['indicator.add'] }, { kind: 'applied', actions: ['chart.setTimeframe'] }, { kind: 'answered', actions: ['indicator.list'] }]
    expect(unfulfilledLines(msg, { items, ops, outcomes, isQuery })).toEqual([REFUSED('add rsi to NVDA'), READ_ONLY('remove the sma 200 from QQQ')])
  })
  it('A6: an action both dropped once and run once (one of two charts) is never called not done', () => {
    const two = [...ops.slice(0, 2), { action: 'indicator.add', target: 'ixe:c3' }]
    const its = [item('s1', 'make SPY weekly', [0]), item('s2', 'add rsi to NVDA', [1, 2])]
    const outcomes = [{ kind: 'partial', actions: ['indicator.add'] }, { kind: 'applied', actions: ['chart.setTimeframe', 'indicator.add'] }]
    expect(unfulfilledLines('make SPY weekly, add rsi to NVDA', { items: its, ops: two, outcomes, isQuery })).toEqual([])
  })
  it('A6: a change run through a path that rewrote its op (a grid, a split) has no record of its own action → no line', () => {
    const outcomes = [{ kind: 'applied', actions: ['chartGrid.set'] }]
    const its = [item('s1', 'make SPY weekly', [0]), item('s2', 'add rsi to NVDA', [1])]
    expect(unfulfilledLines('make SPY weekly, add rsi to NVDA', { items: its, ops: ops.slice(0, 2), outcomes, isQuery })).toEqual([])
  })
  it('a change on an approval card (proposed) → no line', () => {
    const outcomes = [{ kind: 'proposed', actions: ['indicator.add'] }, { kind: 'applied', actions: ['chart.setTimeframe'] }]
    const its = [item('s1', 'make SPY weekly', [0]), item('s2', 'add rsi to NVDA', [1])]
    expect(unfulfilledLines('make SPY weekly, add rsi to NVDA', { items: its, ops: ops.slice(0, 2), outcomes, isQuery })).toEqual([])
  })
  it('items that fail the server\'s own checks (a quote the member never typed) → nothing', () => {
    const bad = [...items.slice(0, 2), item('s3', 'delete every chart', [2])]
    expect(unfulfilledLines(msg, { items: bad, ops, outcomes: [{ kind: 'answered', actions: ['indicator.list'] }], isQuery })).toEqual([])
  })
  it('no items (the flag off on the server) → nothing', () => {
    expect(unfulfilledLines(msg, { items: undefined, ops, outcomes: [], isQuery })).toEqual([])
  })
})
