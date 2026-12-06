// A WHOLE PLAN REFUSED says what was therefore NOT done (12-06, scorecard pl-b / pl-c): a request of 2+ changes refused as a whole
// — by validation (one op invalid) or by a rail — names the other changes as not done, each by its own receipt line, in the SAME
// reply. Refusal stays atomic (nothing is written); a single-op refusal is unchanged; one refusal is recorded per request.
// ⛔ THE MODEL IS SCRIPTED (outcomeHarness: the real panel, capability, rails and runtime over the fixture server).
import { describe, it, expect, vi, afterEach } from 'vitest'
import { open, outcomeSuite, afterEachOutcome, chart, must } from './outcomeHarness'

vi.mock('../../../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
await outcomeSuite()
afterEach(() => afterEachOutcome())

const LISTS = [{ id: 'w1', name: 'Momentum', symbols: ['NVDA', 'AMD'] }, { id: 'w2', name: 'Swing', symbols: ['AAPL', 'MSFT'] }]
const board = () => open([chart('c1', 0, 0, 24, 20)], { 'N:c1': 'NVDA' }, { extra: { watchlists: LISTS } })
const syms = (m, name) => (m.board.state.server.lists.find(l => l.name === name)?.items || []).map(i => i.sym)
const listRef = (c, name) => must((c.watchlists || []).find(l => l.name === name), `watchlist ${name}`).ref
const alertLib = (c) => must(c.alertLibrary?.[0]?.ref, 'alert library')
const add = (c, name, s) => ({ action: 'watchlist.add', target: listRef(c, name), args: { symbols: s } })
const rm = (c, name, s) => ({ action: 'watchlist.remove', target: listRef(c, name), args: { symbols: s } })
const badAlert = (c) => ({ action: 'alert.create', target: alertLib(c), args: { symbol: 'AMD', price: 'two hundred', direction: 'above' } })
const writes = (m) => m.board.state.server.calls.filter(([method]) => method !== 'GET')
const recorded = (m) => m.p.st.calls.filter(x => x[1] === '/api/agent/record').map(x => x[2]?.outcomeData?.kind || null)
const count = (s, re) => (String(s).match(re) || []).length
const TWO = 'could you get NVDA onto my Swing list and also ping me if AMD gets above 200'

describe('a whole plan refused names what was not done (atomic, one reply)', () => {
  it('pl-b — one of two ops fails validation: the reason AND "Added NVDA to Swing" named as not done; nothing written', async () => {
    const m = board()
    const out = await m.say(TWO, (c) => [add(c, 'Swing', ['NVDA']), badAlert(c)])
    expect(out).toMatch(/wrong kind of value/)
    expect(out).toMatch(/Not done either: Added NVDA to “Swing”\./)
    expect(count(out, /didn.t change anything/g)).toBe(1)
    expect(syms(m, 'Swing')).toEqual(['AAPL', 'MSFT'])
    expect(writes(m)).toEqual([])
    expect(recorded(m)).toEqual(['refused'])
  }, 40000)

  it('pl-c — the state rail refuses the plan (an unasked removal): the add beside it is named as not done; nothing written', async () => {
    const m = board()
    const out = await m.say('could you get NVDA onto my Swing list for me', (c) => [add(c, 'Swing', ['NVDA']), rm(c, 'Swing', ['AAPL'])])
    expect(out).toMatch(/remove AAPL from your “Swing” watchlist, and you didn’t ask for that/)
    expect(out).toMatch(/Not done either: .*Added NVDA to “Swing”/)
    expect(count(out, /didn.t change anything/g)).toBe(1)
    expect(syms(m, 'Swing')).toEqual(['AAPL', 'MSFT'])
    expect(writes(m)).toEqual([])
    expect(recorded(m)).toEqual(['refused'])
  }, 40000)

  it('no duplicate: an add the state rail already names ("I didn’t add MSFT to Momentum either") is not listed again', async () => {
    const m = board()
    const out = await m.say('could you get MSFT onto Momentum for me', (c) => [add(c, 'Momentum', ['MSFT']), rm(c, 'Swing', ['AAPL'])])
    expect(out).toMatch(/add MSFT to Momentum either/)
    expect(out).not.toMatch(/Added MSFT to “Momentum”/)
    expect(syms(m, 'Momentum')).toEqual(['NVDA', 'AMD'])
  }, 40000)

  it('CONTROL: a single-op validation refusal is unchanged (no not-done line)', async () => {
    const m = board()
    const out = await m.say('could you ping me if AMD gets above 200', (c) => [badAlert(c)])
    expect(out).toMatch(/I didn't change anything: “price” has the wrong kind of value\.?$/)
    expect(out).not.toMatch(/Not done either/)
  }, 40000)

  it('CONTROL: a single-op rail refusal is unchanged (no not-done line)', async () => {
    const m = board()
    const out = await m.say('could you get NVDA onto my Swing list for me', (c) => [rm(c, 'Swing', ['AAPL'])])
    expect(out).toMatch(/you didn’t ask for that/)
    expect(out).not.toMatch(/Not done either/)
  }, 40000)

  it('CONTROL: a plan that runs is unchanged (both changes land, no not-done line)', async () => {
    const m = board()
    const out = await m.say('could you get NVDA and TSLA onto my Swing list for me', (c) => [add(c, 'Swing', ['NVDA', 'TSLA'])])
    expect(out).not.toMatch(/Not done either/)
    expect(syms(m, 'Swing')).toEqual(['AAPL', 'MSFT', 'NVDA', 'TSLA'])
  }, 40000)
})
