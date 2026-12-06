// A VALIDATION REFUSAL NAMES THE CHANGE IT REFUSES (12-06, scorecard pl-a1 / pl-a2 / pl-b): "I didn't change anything: for the change
// to “Swing” (NVDA), …". A refused op has no plan-time line (its describe() would read the refused value), so it is named
// STRUCTURALLY: the planner's own label of its target + the ticker identifiers it carries (executor.refusedOpName) — never the
// refused value, never a word of the member's. Single op and multi op; nothing is written.
// ⛔ THE MODEL IS SCRIPTED (outcomeHarness: the real panel, capability and runtime over the fixture server).
import { describe, it, expect, vi, afterEach } from 'vitest'
import { open, outcomeSuite, afterEachOutcome, chart, must } from './outcomeHarness'
import { planOps, collectTargets, refusedOpName } from '../../executor'
import { refusalText } from '../../useAgent'

vi.mock('../../../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
await outcomeSuite()
afterEach(() => afterEachOutcome())

const LISTS = [{ id: 'w1', name: 'Momentum', symbols: ['NVDA', 'AMD'] }, { id: 'w2', name: 'Swing', symbols: ['AAPL', 'MSFT'] }]
const board = () => open([chart('c1', 0, 0, 24, 20)], { 'N:c1': 'NVDA' }, { extra: { watchlists: LISTS } })
const syms = (m, name) => (m.board.state.server.lists.find(l => l.name === name)?.items || []).map(i => i.sym)
const listRef = (c, name) => must((c.watchlists || []).find(l => l.name === name), `watchlist ${name}`).ref
const alertLib = (c) => must(c.alertLibrary?.[0]?.ref, 'alert library')
const add = (c, name, s) => ({ action: 'watchlist.add', target: listRef(c, name), args: { symbols: s } })
const badAlert = (c) => ({ action: 'alert.create', target: alertLib(c), args: { symbol: 'AMD', price: 'two hundred', direction: 'above' } })
const writes = (m) => m.board.state.server.calls.filter(([method]) => method !== 'GET')

describe('a validation refusal names the change it refuses (structurally; value-safe)', () => {
  it('pl-b (multi op): "for the change to “Price alerts” (AMD), “price” has the wrong kind of value" + the not-done add', async () => {
    const m = board()
    const out = await m.say('could you get NVDA onto my Swing list and also ping me if AMD gets above 200', (c) => [add(c, 'Swing', ['NVDA']), badAlert(c)])
    expect(out).toMatch(/I didn't change anything: for the change to “Price alerts” \(AMD\), “price” has the wrong kind of value\. Not done either: Add NVDA to “Swing”\./)
    expect(out).not.toMatch(/two hundred/)                                       // value-safe: never the refused value
    expect(writes(m)).toEqual([])
  }, 40000)

  it('single op: the same prefix, nothing else changes', async () => {
    const m = board()
    const out = await m.say('could you ping me if AMD gets above 200', (c) => [badAlert(c)])
    expect(out).toMatch(/I didn't change anything: for the change to “Price alerts” \(AMD\), “price” has the wrong kind of value\.?$/)
    expect(out).not.toMatch(/two hundred|Not done either/)
  }, 40000)

  it('pl-a2 (a bad arg key): "for the change to “Swing”, Unexpected detail “tickerz”" — the unexpected key\'s VALUES are never read', async () => {
    const m = board()
    const out = await m.say('could you get NVDA onto my Swing list for me', (c) => [{ action: 'watchlist.add', target: listRef(c, 'Swing'), args: { tickerz: ['ZZZQ'] } }])
    expect(out).toMatch(/I didn't change anything: for the change to “Swing”, Unexpected detail “tickerz”/)
    expect(out).not.toMatch(/ZZZQ/)
    expect(syms(m, 'Swing')).toEqual(['AAPL', 'MSFT'])
  }, 40000)

  it('pl-a1 THROUGH THE PANEL (an unknown capability — its action names no target kind): "for the change to “Swing” (NVDA), UCT Agent can\'t …"', async () => {
    const m = board()
    // the model's envelope as it wrote it (the outcome script refuses an action it was not given, so it is queued raw: `say` empties
    // the queue synchronously, before the request goes out). The target is Swing's ref as the REQUEST's context gives it.
    const pending = m.say('could you get NVDA onto my Swing list for me')
    m.p.st.envelopes.push((body) => m.p.env('apply', [{ action: 'watchlist.addSymbols', target: listRef(body.context, 'Swing'), args: { symbols: ['NVDA'] } }], ''))
    const out = await pending
    expect(out, out).toMatch(/I didn't change anything: for the change to “Swing” \(NVDA\), UCT Agent can't “watchlist\.addSymbols” here\./)
    expect(syms(m, 'Swing')).toEqual(['AAPL', 'MSFT'])
    expect(writes(m)).toEqual([])
  }, 40000)

  it('pl-a1 (an unknown capability, through the real planner and targets): "for the change to “Swing” (NVDA), UCT Agent can\'t …"', async () => {
    const m = board()
    const targets = collectTargets(m.h, ['watchlist'])
    const ref = [...targets.values()].find(t => t.snap?.label === 'Swing')?.snap?.ref
    const ops = [{ action: 'watchlist.addSymbols', target: ref, args: { symbols: ['nvda'] } }]
    const plan = planOps(targets, ops, {}, null)
    expect(plan.ok).toBe(false)
    expect(refusalText(plan.refusals, (r) => refusedOpName(targets, ops[r.index]))).toMatch(/^I didn't change anything: for the change to “Swing” \(NVDA\), /)
  }, 40000)

  it('value-safe: only ticker-shaped identifiers are named (a non-ticker symbol value is left out); no target → no prefix', () => {
    const targets = new Map([['w2', { kind: 'watchlist', snap: { ref: 'w2', label: 'Swing' } }]])
    expect(refusedOpName(targets, { action: 'watchlist.add', target: 'w2', args: { symbols: ['NVDA', 'buy the dip please', '12345'] } })).toBe('the change to “Swing” (NVDA)')
    expect(refusedOpName(targets, { action: 'watchlist.add', target: 'nope', args: { symbols: ['NVDA'] } })).toBe(null)
    expect(refusalText([{ index: 0, reason: 'X.' }], () => null)).toBe("I didn't change anything: X.")
    expect(refusalText([{ index: -1, reason: 'Whole plan.' }], () => 'the change to “Swing”')).toBe("I didn't change anything: Whole plan.")
  })
})
