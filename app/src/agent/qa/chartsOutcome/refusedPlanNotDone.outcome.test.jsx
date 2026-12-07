// A WHOLE PLAN REFUSED says what was therefore NOT done (12-06, scorecard pl-b / pl-c): a request of 2+ changes refused as a whole
// — by validation (one op invalid) or by a rail — names the other changes as not done, in the approval card's own plan-time words
// (proposalWording), in the SAME reply. Refusal stays atomic (no kind.commit at all — "planned alone and never run"); the line is
// value-safe (only this request's own changes on this member's own lists; nothing of the refused op's own value); a single-op
// refusal is unchanged; it never appears once anything of the turn ran; one refusal is recorded per request.
// ⛔ THE MODEL IS SCRIPTED (outcomeHarness: the real panel, capability, rails and runtime over the fixture server).
import { describe, it, expect, vi, afterEach } from 'vitest'
import { open, outcomeSuite, afterEachOutcome, chart, must, waitFor } from './outcomeHarness'
import { getTargetKind } from '../../capabilities'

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
const notDone = (out) => (String(out).split('Not done either:')[1] || '')
// "planned alone and never run": NO executor commit of any kind this plan touches (spied on the kinds themselves)
const commits = () => ['watchlist', 'alertLibrary', 'alert'].map(k => vi.spyOn(getTargetKind(k), 'commit'))
const commitCalls = (spies) => spies.reduce((n, s) => n + s.mock.calls.length, 0)
const TWO = 'could you get NVDA onto my Swing list and also ping me if AMD gets above 200'

describe('a whole plan refused names what was not done (atomic, one reply)', () => {
  it('pl-b — one of two ops fails validation: the reason AND "Add NVDA to “Swing”" (the card\'s words) as not done; no commit', async () => {
    const m = board()
    const spies = commits()
    const out = await m.say(TWO, (c) => [add(c, 'Swing', ['NVDA']), badAlert(c)])
    expect(out).toMatch(/wrong kind of value/)
    expect(out).toMatch(/Not done either: Add NVDA to “Swing”\./)
    expect(count(out, /didn.t change anything/g)).toBe(1)
    expect(commitCalls(spies)).toBe(0)
    expect(syms(m, 'Swing')).toEqual(['AAPL', 'MSFT'])
    expect(writes(m)).toEqual([])
    expect(recorded(m)).toEqual(['refused'])
    // value-safe: the line holds this request's own valid change only — nothing of the refused alert's own value, no other list
    expect(notDone(out)).not.toMatch(/AMD|two hundred|200|price|MSFT|AAPL|Momentum/)
  }, 40000)

  it('pl-c — the state rail refuses the plan (an unasked removal): the add beside it named as not done; no commit', async () => {
    const m = board()
    const spies = commits()
    const out = await m.say('could you get NVDA onto my Swing list for me', (c) => [add(c, 'Swing', ['NVDA']), rm(c, 'Swing', ['AAPL'])])
    expect(out).toMatch(/remove AAPL from your “Swing” watchlist, and you didn’t ask for that/)
    expect(out).toMatch(/Not done either: .*Add NVDA to “Swing”/)
    expect(count(out, /didn.t change anything/g)).toBe(1)
    expect(commitCalls(spies)).toBe(0)
    expect(syms(m, 'Swing')).toEqual(['AAPL', 'MSFT'])
    expect(writes(m)).toEqual([])
    expect(recorded(m)).toEqual(['refused'])
    // value-safe: only this request's own two changes on Swing (the rows it named), never another list's contents
    expect(notDone(out)).not.toMatch(/MSFT|Momentum|AMD/)
    expect(notDone(out)).not.toMatch(/\bAdded\b|\bRemoved\b/)                  // the card's plan-time words, never the receipt's
  }, 40000)

  it('no duplicate: an add the state rail already names ("I didn’t add MSFT to Momentum either") is not listed again', async () => {
    const m = board()
    const out = await m.say('could you get MSFT onto Momentum for me', (c) => [add(c, 'Momentum', ['MSFT']), rm(c, 'Swing', ['AAPL'])])
    expect(out).toMatch(/add MSFT to Momentum either/)
    expect(notDone(out)).not.toMatch(/MSFT to “Momentum”/)
    expect(syms(m, 'Momentum')).toEqual(['NVDA', 'AMD'])
  }, 40000)

  it('NEVER after anything ran: a compound whose first step landed, then a 2-change step refused whole — no "Not done either"', async () => {
    const m = board()
    const out = await m.say('Add NFLX to Swing. Switch the chart to weekly and remove TSLA from Momentum.')
    await waitFor(() => expect(syms(m, 'Swing')).toContain('NFLX'))
    expect(out, out).toMatch(/TSLA isn't in “Momentum”|didn.t change anything|stopped/i)
    expect(out).not.toMatch(/Not done either/)
  }, 40000)

  // the PROTECTED-TARGET refusal (useAgent: protectionRefusal → "I didn't change anything: <why>" + notRunLine): the open layout is
  // Main Trading (protected), so a plan with ANY on-the-board change is refused whole — the watchlist add beside it never ran either
  const protectedBoard = () => open([chart('c1', 0, 0, 24, 20)], { 'N:c1': 'NVDA' }, { extra: { watchlists: LISTS,
    layouts: { entries: [{ id: 1, name: 'Main Trading' }], boards: { 1: [chart('c1', 0, 0, 24, 20)] }, active: 1 } } })
  const weekly = (c) => ({ action: 'chart.setTimeframe', target: must((c.charts || [])[0], 'chart').ref, args: { timeframe: 'W' } })
  it('protected layout — a 2-op plan refused by the protection guard names the OTHER change ("Add NVDA to “Swing”") as not done; no commit', async () => {
    const m = protectedBoard()
    const spies = commits()
    const out = await m.say('could you get NVDA onto my Swing list and also switch this chart to weekly', (c) => [add(c, 'Swing', ['NVDA']), weekly(c)])
    expect(out).toMatch(/I didn't change anything: “Main Trading” is a protected layout/)
    expect(out).toMatch(/Not done either: .*Add NVDA to “Swing”/)
    expect(count(out, /didn.t change anything/g)).toBe(1)
    expect(commitCalls(spies)).toBe(0)
    expect(syms(m, 'Swing')).toEqual(['AAPL', 'MSFT'])
    expect(writes(m)).toEqual([])
    expect(recorded(m)).toEqual(['refused-protected'])
  }, 40000)

  it('protected layout — NEVER after anything ran: a compound whose first step landed, then a 2-change step refused by the guard — no "Not done either"', async () => {
    const m = protectedBoard()
    const out = await m.say('Add NFLX to Swing. Switch the chart to weekly and add TSLA to Momentum.')
    await waitFor(() => expect(syms(m, 'Swing')).toContain('NFLX'))
    expect(out, out).toMatch(/protected layout/)
    expect(out).not.toMatch(/Not done either/)
    expect(syms(m, 'Momentum')).toEqual(['NVDA', 'AMD'])
  }, 40000)

  it('CONTROL: a single-op validation refusal is unchanged (no not-done line)', async () => {
    const m = board()
    const out = await m.say('could you ping me if AMD gets above 200', (c) => [badAlert(c)])
    expect(out).toMatch(/I didn't change anything: for the change to “Price alerts” \(AMD\), “price” has the wrong kind of value\.?$/)   // (#refusal-names-op: the prefix is the only change)
    expect(out).not.toMatch(/Not done either/)
  }, 40000)

  it('CONTROL: a single-op rail refusal is unchanged (no not-done line)', async () => {
    const m = board()
    const out = await m.say('could you get NVDA onto my Swing list for me', (c) => [rm(c, 'Swing', ['AAPL'])])
    expect(out).toMatch(/you didn’t ask for that/)
    expect(out).not.toMatch(/Not done either/)
  }, 40000)

  it('CONTROL: a plan that runs is unchanged (it commits — the spy sees it — and no not-done line)', async () => {
    const m = board()
    const spies = commits()
    const out = await m.say('could you get NVDA and TSLA onto my Swing list for me', (c) => [add(c, 'Swing', ['NVDA', 'TSLA'])])
    expect(out).not.toMatch(/Not done either/)
    expect(commitCalls(spies)).toBeGreaterThan(0)
    expect(syms(m, 'Swing')).toEqual(['AAPL', 'MSFT', 'NVDA', 'TSLA'])
  }, 40000)
})
