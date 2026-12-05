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
import { unfulfilledLines, uncoveredClauses, contextCharts, SKIPPED, READ_ONLY, REFUSED } from './fulfilment'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
// C7: spies on the fulfilment compute (the real functions underneath), so a flags-off turn can be shown to never reach it
vi.mock('./fulfilment', async (orig) => {
  const m = await orig()
  return { ...m, unfulfilledLines: vi.fn(m.unfulfilledLines), uncoveredClauses: vi.fn(m.uncoveredClauses), contextCharts: vi.fn(m.contextCharts) }
})
let itemsReport = false
let clauseReport = 'off'
vi.mock('./agentClient', async (orig) => ({ ...(await orig()), serverItemsReport: () => itemsReport, serverClauseReport: () => clauseReport }))
registerBuiltins()

let p
beforeEach(() => { p = setupPanel(); itemsReport = true })
afterEach(() => { vi.restoreAllMocks(); cleanup(); itemsReport = false; clauseReport = 'off' })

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
  it('A6 pin: one item, TWO write actions, one ran and one refused → partly done, NEVER a "didn’t go through" line', () => {
    const its = [item('s1', 'make SPY weekly', [0, 1])]
    const outcomes = [{ kind: 'applied', actions: ['chart.setTimeframe'] }, { kind: 'partial', actions: ['indicator.add'] }]
    expect(unfulfilledLines('make SPY weekly', { items: its, ops: ops.slice(0, 2), outcomes, isQuery })).toEqual([])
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

// ⭐ REQUEST COVERAGE, PLAN-INDEPENDENT (owner 2026-12-05: "A model that silently omits a requested action is still failing"):
// the member's clauses against what the turn produced, through the REAL panel, whatever the model declared.
describe('request coverage (UCT_AGENT_CLAUSE_REPORT): a clause the plan silently dropped is said', () => {
  const OWNER = 'add RSI to the top chart, remove the SMA 200 from QQQ and make the bottom two weekly'
  // Through the panel the owner's exact words with the QQQ step dropped meet the symbol rail first ("You named QQQ, but …":
  // pinned below); the same shape with the chart named by position reaches execution, which is what this check is about.
  const SHAPE = 'add RSI to the top chart, remove the SMA 200 from the bottom left chart and make the bottom two weekly'
  // NVDA across the top; QQQ (its default overlays, SMA 200 among them) and TSLA are the bottom two
  const OWNER_BOARD = () => [[chart('c1', 0, 0, bareSettings()), chart('c2', 0, 10, mergeChartSettings(null)), chart('c3', 12, 10, bareSettings())].map((c, i) => (i ? c : { ...c, w: 24 })),
    { 'N:c1': 'NVDA', 'N:c2': 'QQQ', 'N:c3': 'TSLA' }]
  const DROPPED = [
    { action: 'indicator.add', target: 'ixe:c1', args: { defId: 'rsi', inputs: [] } },
    { action: 'chart.setTimeframe', target: 'c2', args: { timeframe: 'W' } },
    { action: 'chart.setTimeframe', target: 'c3', args: { timeframe: 'W' } },
  ]
  const TWO = [item('s1', 'add RSI to the top chart', [0]), item('s2', 'make the bottom two weekly', [1, 2])]

  it('FAILING-FIRST (the owner\'s shape): the plan drops the remove and declares two items → the declared check alone is silent', async () => {
    const { say } = p.mount(...OWNER_BOARD())
    p.st.envelopes.push(withItems('apply', DROPPED, TWO))
    const out = await say(SHAPE)
    expect(out).toMatch(/Weekly/)                                       // the two declared parts were planned (here: on a card)
    expect(out).not.toMatch(/Not done/)
  })

  it('show: the same turn says exactly the clause that was not done, and nothing else', async () => {
    clauseReport = 'show'
    const { say } = p.mount(...OWNER_BOARD())
    p.st.envelopes.push(withItems('apply', DROPPED, TWO))
    const out = await say(SHAPE)
    expect(out).toContain(SKIPPED('remove the SMA 200 from the bottom left chart'))
    expect(out.match(/Not done/g)).toHaveLength(1)
  })

  it('show, items flag OFF and no items at all: the dropped clause is still said', async () => {
    clauseReport = 'show'; itemsReport = false
    const { say } = p.mount(...OWNER_BOARD())
    p.st.envelopes.push(p.env('apply', DROPPED))
    const out = await say(SHAPE)
    expect(out).toContain(SKIPPED('remove the SMA 200 from the bottom left chart'))
  })

  it('the owner’s exact words with the QQQ step dropped: the symbol rail asks first, and nothing runs or is said twice', async () => {
    clauseReport = 'show'
    const { say } = p.mount(...OWNER_BOARD())
    p.st.envelopes.push(withItems('apply', DROPPED, TWO))
    const out = await say(OWNER)
    expect(out).toMatch(/You named QQQ, but .* Which chart do you mean\? Nothing has changed yet\./)
    expect(out).not.toMatch(/Not done/)
  })

  it('show, "RSI and MACD" with only RSI added → the MACD clause is said', async () => {
    clauseReport = 'show'
    const { say } = p.mount(...BOARD())
    p.st.envelopes.push(withItems('apply', [{ action: 'indicator.add', target: 'ixe:c2', args: rsi }], [item('s1', 'add RSI 14 and MACD to NVDA', [0])]))
    const out = await say('add RSI 14 and MACD to NVDA')
    expect(out).toContain(SKIPPED('MACD to NVDA'))
  })

  it('A6 control, show: the member\'s 4-part request fully planned (the remove on its approval card) → no line', async () => {
    clauseReport = 'show'
    const { say } = p.mount(...BOARD())
    const ops = [...H_OPS.slice(0, 3), { action: 'indicator.remove', target: 'ixe:c1', args: { instance: 'SMA 200' } }]
    p.st.envelopes.push(withItems('apply', ops, ITEMS()))
    const out = await say(ASK)
    expect(out).not.toMatch(/Not done/)
  })

  it('A6 control, show: "RSI 14 on NVDA" done; chit-chat around it says nothing', async () => {
    clauseReport = 'show'
    const { say } = p.mount(...BOARD())
    p.st.envelopes.push(p.env('apply', [{ action: 'indicator.add', target: 'ixe:c2', args: rsi }]))
    const out = await say('thanks! add RSI 14 to NVDA, buy and hold')
    expect(out).not.toMatch(/Not done/)
  })

  it('log: counted, never said — the transcript is the flag-off transcript', async () => {
    clauseReport = 'log'
    const a = p.mount(...OWNER_BOARD())
    p.st.envelopes.push(withItems('apply', DROPPED, TWO))
    await a.say(SHAPE)
    const logged = plain(p.transcript())
    cleanup(); p = setupPanel(); clauseReport = 'off'
    const b = p.mount(...OWNER_BOARD())
    p.st.envelopes.push(withItems('apply', DROPPED, TWO))
    await b.say(SHAPE)
    expect(logged).toEqual(plain(p.transcript()))
  })

  it('flag OFF (both): byte for byte master, transcript and records', async () => {
    itemsReport = false; clauseReport = 'off'
    const a = p.mount(...OWNER_BOARD())
    p.st.envelopes.push(withItems('apply', DROPPED, TWO))
    await a.say(SHAPE)
    const withIt = { t: plain(p.transcript()), r: p.st.calls.filter(c => c[1] === '/api/agent/record').map(c => JSON.stringify(c[2]?.outcomeData)) }
    cleanup(); p = setupPanel(); itemsReport = false
    const b = p.mount(...OWNER_BOARD())
    p.st.envelopes.push(p.env('apply', DROPPED))
    await b.say(SHAPE)
    const without = { t: plain(p.transcript()), r: p.st.calls.filter(c => c[1] === '/api/agent/record').map(c => JSON.stringify(c[2]?.outcomeData)) }
    expect(withIt).toEqual(without)
    expect(withIt.t).not.toMatch(/Not done/)
  })
})

// AUDIT (A6, #3979 review): a change the member asked for that ALREADY holds needs no op — it is done, never "Not done"
describe('already in place: read the state, never "Not done"', () => {
  const weekly = (id, x, y) => ({ id, type: 'chart', x, y, w: 12, h: 10, color: 'N', opts: { settings: bareSettings(), tf: 'W' } })
  const BOARD_W = () => [[weekly('c0', 0, 0), chart('c2', 12, 0, bareSettings())], { 'N:c0': 'SPY', 'N:c2': 'NVDA' }]
  const ASK_W = 'Change SPY to weekly, and add RSI 14 to NVDA'
  const ITEMS_W = [item('s1', 'Change SPY to weekly', []), item('s2', 'add RSI 14 to NVDA', [0])]
  const OPS_W = [{ action: 'indicator.add', target: 'ixe:c2', args: rsi }]

  it('a declared change with no op whose state already holds → no line (items and clauses both)', async () => {
    clauseReport = 'show'
    const { say } = p.mount(...BOARD_W())
    p.st.envelopes.push(withItems('apply', OPS_W, ITEMS_W))
    const out = await say(ASK_W)
    expect(out).toMatch(/Added RSI/)
    expect(out).not.toMatch(/Not done/)
  })

  it('control: the same turn when SPY is NOT weekly → the skipped change is said once', async () => {
    clauseReport = 'show'
    const { say } = p.mount([chart('c0', 0, 0, bareSettings()), chart('c2', 12, 0, bareSettings())], { 'N:c0': 'SPY', 'N:c2': 'NVDA' })
    p.st.envelopes.push(withItems('apply', OPS_W, ITEMS_W))
    const out = await say(ASK_W)
    expect(out).toContain(SKIPPED('Change SPY to weekly'))
    expect(out.match(/Not done/g)).toHaveLength(1)
  })
})

// AUDIT C7 (#3979): with BOTH flags off nothing is tapped and nothing is computed — the compute is never called
describe('both flags off: no fulfilment compute at all', () => {
  const computed = () => unfulfilledLines.mock.calls.length + uncoveredClauses.mock.calls.length + contextCharts.mock.calls.length
  it('a model turn with items in the envelope never reaches unfulfilledLines / uncoveredClauses / contextCharts', async () => {
    itemsReport = false; clauseReport = 'off'
    unfulfilledLines.mockClear(); uncoveredClauses.mockClear(); contextCharts.mockClear()
    const { say } = p.mount(...BOARD())
    p.st.envelopes.push(withItems('apply', H_OPS, ITEMS()))
    await say(ASK)
    expect(computed()).toBe(0)
  })
  it('control: with a flag on, the same turn DOES reach the compute (the spies are live)', async () => {
    itemsReport = false; clauseReport = 'log'
    unfulfilledLines.mockClear(); uncoveredClauses.mockClear(); contextCharts.mockClear()
    const { say } = p.mount(...BOARD())
    p.st.envelopes.push(withItems('apply', H_OPS, ITEMS()))
    await say(ASK)
    expect(uncoveredClauses).toHaveBeenCalled()
  })
})
