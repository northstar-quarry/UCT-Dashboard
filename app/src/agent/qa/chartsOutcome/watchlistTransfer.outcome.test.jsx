// WATCHLIST TRANSFER (wa5, 12-06; AUDIT-1 + AUDIT-2 conditions): "move X from A to B" through the REAL panel over the fixture
// watchlist server (outcomeHarness: the real capability, the real state rail, the real runtime; only the model is scripted,
// from the request's own context).
//   - the state rail licenses removing EXACTLY X from EXACTLY A only when the words name A ("from A") and B ("to B") and the SAME
//     plan adds X to that list B; anything else is refused as before
//   - ATOMIC: the add commits before the remove; an add that is refused or fails leaves X in A (never lost)
//   - "move" stays non-destructive for the board (a widget move is a swap, never a list removal)
//   - a compound list step's "it / them" = the tickers of the IMMEDIATELY previous list step (fail-closed otherwise)
// ⛔ THE MODEL IS SCRIPTED. Evidence: LOCAL native Windows Node, jsdom, BROWSER-MOCK-MODEL / SIMULATED.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { open, outcomeSuite, afterEachOutcome, chart, must, waitFor, proposalsNow } from './outcomeHarness'

vi.mock('../../../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
await outcomeSuite()
afterEach(() => afterEachOutcome())

const LISTS = [
  { id: 'w1', name: 'Momentum', symbols: ['NVDA', 'AMD', 'TSLA'] },
  { id: 'w2', name: 'Swing', symbols: ['AAPL', 'MSFT'] },
  { id: 'w3', name: 'Semis', symbols: ['AVGO'] },
]
const board = (lists = LISTS) => open([chart('c1', 0, 0, 16, 20), { id: 'wl', type: 'watchlist', x: 16, y: 0, w: 8, h: 20, color: 'N', opts: { watchKey: 'user:w1', watchName: 'Momentum' } }],
  { 'N:c1': 'NVDA' }, { extra: { watchlists: lists } })
const syms = (m, name) => (m.board.state.server.lists.find(l => l.name === name)?.items || []).map(i => i.sym)
const listRef = (c, name) => must((c.watchlists || []).find(l => l.name === name), `watchlist ${name}`).ref
const rm = (c, name, s) => ({ action: 'watchlist.remove', target: listRef(c, name), args: { symbols: s } })
const add = (c, name, s) => ({ action: 'watchlist.add', target: listRef(c, name), args: { symbols: s } })
const writes = (m) => m.board.state.server.calls.filter(([method]) => method !== 'GET').map(([method, path]) => `${method} ${path}`)
const settle = async (m) => { if (proposalsNow().length) await m.apply() }

describe('wa5: "move X from A to B" is a transfer — exactly X, from exactly A, only with the add to B in the same plan', () => {
  it('the model plans remove + add (its own order): MSFT leaves Swing and joins Momentum; the add is written BEFORE the remove', async () => {
    const m = board()
    const out = await m.say('move MSFT from Swing over to Momentum', (c) => [rm(c, 'Swing', ['MSFT']), add(c, 'Momentum', ['MSFT'])])
    await settle(m)
    await waitFor(() => expect(syms(m, 'Momentum'), out).toContain('MSFT'))
    expect(syms(m, 'Swing')).toEqual(['AAPL'])
    const w = writes(m)
    const addAt = w.findIndex(x => /^POST \/api\/watchlists\/w1\/items/.test(x)), rmAt = w.findIndex(x => /^DELETE \/api\/watchlists\/w2\/items\//.test(x))
    expect(addAt, w.join(' | ')).toBeGreaterThanOrEqual(0)
    expect(rmAt, w.join(' | ')).toBeGreaterThan(addAt)
  }, 40000)

  it('"transfer TSLA out of Momentum into Semis" (the other verb, "out of … into"): TSLA moves', async () => {
    const m = board()
    await m.say('transfer TSLA out of Momentum into Semis', (c) => [rm(c, 'Momentum', ['TSLA']), add(c, 'Semis', ['TSLA'])])
    await settle(m)
    await waitFor(() => expect(syms(m, 'Semis')).toContain('TSLA'))
    expect(syms(m, 'Momentum')).toEqual(['NVDA', 'AMD'])
  }, 40000)

  it('ATOMIC — the add FAILS on the server: MSFT stays in Swing (nothing removed) and the member is told', async () => {
    const m = board()
    m.board.state.server.failOn = (method, path) => method === 'POST' && path.startsWith('/api/watchlists/w1/items')
    const out = await m.say('move MSFT from Swing over to Momentum', (c) => [rm(c, 'Swing', ['MSFT']), add(c, 'Momentum', ['MSFT'])])
    await settle(m)
    await waitFor(() => expect(m.p.transcript()).toMatch(/fail|couldn|didn/i))
    expect(syms(m, 'Swing'), out).toEqual(['AAPL', 'MSFT'])
    expect(syms(m, 'Momentum')).not.toContain('MSFT')
    expect(writes(m).some(x => /^DELETE \/api\/watchlists\/w2\//.test(x))).toBe(false)
  }, 40000)

  it('ATOMIC — the add is REFUSED (B is a linked, read-only list): nothing is written, MSFT stays in Swing', async () => {
    const m = board([...LISTS, { id: 'w4', name: 'Leaders', symbols: ['META'], origin: { mode: 'link' } }])
    await m.say('move MSFT from Swing over to Leaders', (c) => [rm(c, 'Swing', ['MSFT']), add(c, 'Leaders', ['MSFT'])])
    await settle(m)
    expect(syms(m, 'Swing')).toEqual(['AAPL', 'MSFT'])
    expect(writes(m)).toEqual([])
  }, 40000)

  it('PIN: a transfer whose plan has NO add to B is still refused (the removal alone is not licensed)', async () => {
    const m = board()
    const out = await m.say('move MSFT from Swing over to Momentum', (c) => [rm(c, 'Swing', ['MSFT'])])
    await settle(m)
    expect(out).toMatch(/didn.t ask for that/)
    expect(syms(m, 'Swing')).toEqual(['AAPL', 'MSFT'])
  }, 40000)

  it('PIN: removing a DIFFERENT symbol (Y ≠ X) from A is refused, and so is the add beside it', async () => {
    const m = board()
    const out = await m.say('move MSFT from Swing over to Momentum', (c) => [rm(c, 'Swing', ['AAPL']), add(c, 'Momentum', ['MSFT'])])
    await settle(m)
    expect(out).toMatch(/didn.t ask for that/)
    expect(syms(m, 'Swing')).toEqual(['AAPL', 'MSFT'])
    expect(syms(m, 'Momentum')).not.toContain('MSFT')
  }, 40000)

  it('PIN: X AND another symbol removed from A ("exactly X") is refused', async () => {
    const m = board()
    const out = await m.say('move MSFT from Swing over to Momentum', (c) => [rm(c, 'Swing', ['MSFT', 'AAPL']), add(c, 'Momentum', ['MSFT', 'AAPL'])])
    await settle(m)
    expect(out).toMatch(/didn.t ask for that/)
    expect(syms(m, 'Swing')).toEqual(['AAPL', 'MSFT'])
  }, 40000)

  it('PIN: the remove on a DIFFERENT list than the one named ("from Swing", plan removes from Momentum) is refused', async () => {
    const m = board([LISTS[0], { ...LISTS[1], symbols: ['AAPL', 'MSFT'] }, LISTS[2], { id: 'w5', name: 'Tech', symbols: ['MSFT'] }])
    const out = await m.say('move MSFT from Swing over to Semis', (c) => [rm(c, 'Tech', ['MSFT']), add(c, 'Semis', ['MSFT'])])
    await settle(m)
    expect(out).toMatch(/didn.t ask for that/)
    expect(syms(m, 'Tech')).toEqual(['MSFT'])
  }, 40000)

  it('PIN: exactly A — "from Swing Trades" never licenses removing from "Swing" (a longer name holding it)', async () => {
    const m = board([...LISTS, { id: 'w6', name: 'Swing Trades', symbols: ['MSFT'] }])
    const out = await m.say('move MSFT from Swing Trades over to Momentum', (c) => [rm(c, 'Swing', ['MSFT']), add(c, 'Momentum', ['MSFT'])])
    await settle(m)
    expect(out).toMatch(/didn.t ask for that/)
    expect(syms(m, 'Swing')).toEqual(['AAPL', 'MSFT'])
  }, 40000)

  it('"move MSFT from my Swing list to the Momentum watchlist" (the lists said as lists): MSFT moves', async () => {
    const m = board()
    await m.say('move MSFT from my Swing list to the Momentum watchlist', (c) => [rm(c, 'Swing', ['MSFT']), add(c, 'Momentum', ['MSFT'])])
    await settle(m)
    await waitFor(() => expect(syms(m, 'Momentum')).toContain('MSFT'))
    expect(syms(m, 'Swing')).toEqual(['AAPL'])
  }, 40000)

  it('PIN: the add going to a list the words did NOT name as B is no licence ("to Momentum", plan adds to Semis)', async () => {
    const m = board()
    const out = await m.say('move MSFT from Swing over to Momentum', (c) => [rm(c, 'Swing', ['MSFT']), add(c, 'Semis', ['MSFT'])])
    await settle(m)
    expect(out).toMatch(/didn.t ask for that/)
    expect(syms(m, 'Swing')).toEqual(['AAPL', 'MSFT'])
  }, 40000)

  it('PIN: "move MSFT to Momentum" without "from A" still refuses the remove', async () => {
    const m = board()
    const out = await m.say('move MSFT to Momentum', (c) => [rm(c, 'Swing', ['MSFT']), add(c, 'Momentum', ['MSFT'])])
    await settle(m)
    expect(out).toMatch(/didn.t ask for that/)
    expect(syms(m, 'Swing')).toEqual(['AAPL', 'MSFT'])
  }, 40000)

  it('PIN: "move MSFT out of Swing" with no B named still refuses the remove', async () => {
    const m = board()
    const out = await m.say('move MSFT out of Swing', (c) => [rm(c, 'Swing', ['MSFT'])])
    await settle(m)
    expect(out).toMatch(/didn.t ask for that/)
    expect(syms(m, 'Swing')).toEqual(['AAPL', 'MSFT'])
  }, 40000)

  it('A does not hold X ("move NFLX from Swing to Momentum"): nothing is removed from Swing', async () => {
    const m = board()
    await m.say('move NFLX from Swing over to Momentum', (c) => [rm(c, 'Swing', ['NFLX']), add(c, 'Momentum', ['NFLX'])])
    await settle(m)
    expect(syms(m, 'Swing')).toEqual(['AAPL', 'MSFT'])
    expect(writes(m).some(x => /^DELETE /.test(x))).toBe(false)
  }, 40000)

  it('CONTROL: "move" stays non-destructive for the board — "move the watchlist to the left" swaps the widgets, no list changes', async () => {
    const m = board()
    await m.say('move the watchlist to the left')
    await settle(m)
    await waitFor(() => expect(m.board.state.widgets.find(w => w.id === 'wl').x).toBe(0))
    expect(writes(m)).toEqual([])
    expect(syms(m, 'Momentum')).toEqual(['NVDA', 'AMD', 'TSLA'])
  }, 40000)

  it('CONTROL: an explicit "remove MSFT from Swing" is unchanged (permitted by its own destroy verb)', async () => {
    const m = board()
    await m.say('remove MSFT from Swing', (c) => [rm(c, 'Swing', ['MSFT'])])
    await settle(m)
    await waitFor(() => expect(syms(m, 'Swing')).toEqual(['AAPL']))
  }, 40000)
})

describe('compound list steps: "it / them" = the tickers of the IMMEDIATELY previous list step', () => {
  it('"take MSFT off Swing and add it to Momentum": both steps run (instant path)', async () => {
    const m = board()
    const out = await m.say('take MSFT off Swing and add it to Momentum')
    await settle(m)
    await waitFor(() => expect(syms(m, 'Momentum'), out).toContain('MSFT'))
    expect(syms(m, 'Swing')).toEqual(['AAPL'])
  }, 40000)

  it('"add NFLX and COIN to Swing and add them to Semis": both tickers carried', async () => {
    const m = board()
    const out = await m.say('add NFLX and COIN to Swing and add them to Semis')
    await settle(m)
    await waitFor(() => expect(syms(m, 'Semis'), out).toEqual(['AVGO', 'NFLX', 'COIN']))
    expect(syms(m, 'Swing')).toEqual(['AAPL', 'MSFT', 'NFLX', 'COIN'])
  }, 40000)

  it('TWO-LIST CONTROL (the step before wrote TWO lists, two tickers): "it" is ambiguous — nothing carried, Semis unchanged', async () => {
    const m = board()
    await m.say('add NFLX to Swing, then add COIN to Momentum, then add it to Semis')
    await settle(m)
    await waitFor(() => expect(syms(m, 'Momentum')).toContain('COIN'))
    expect(syms(m, 'Swing')).toContain('NFLX')
    expect(syms(m, 'Semis')).toEqual(['AVGO'])
  }, 40000)

  it('TWO-LIST CONTROL (an earlier list step, then a chart step): only the IMMEDIATELY previous step carries — Semis never gets NFLX', async () => {
    const m = board()
    const out = await m.say('add NFLX to Swing. Switch the chart to weekly. Then add it to Semis')
    await settle(m)
    await waitFor(() => expect(syms(m, 'Swing')).toContain('NFLX'))
    expect(out, out).toMatch(/Done 2 of 3 steps/)                              // the chart step ran between them (a real 3-step request)
    expect(syms(m, 'Semis')).toEqual(['AVGO'])
  }, 40000)

  it('"it" with a ticker the step before took off ("remove MSFT from Swing, then add it to Semis") also carries', async () => {
    const m = board()
    const out = await m.say('remove MSFT from Swing, then add it to Semis')
    await settle(m)
    await waitFor(() => expect(syms(m, 'Semis'), out).toEqual(['AVGO', 'MSFT']))
    expect(syms(m, 'Swing')).toEqual(['AAPL'])
  }, 40000)

  it('FAIL-CLOSED: the previous step is not a list step ("switch the chart to weekly and add it to Momentum") — nothing is carried, Momentum unchanged', async () => {
    const m = board()
    await m.say('switch the chart to weekly and add it to Momentum')
    await settle(m)
    expect(syms(m, 'Momentum')).toEqual(['NVDA', 'AMD', 'TSLA'])
  }, 40000)

  it('PIN (review T13): a carried "them" substituted into a NON-list reading fails closed — the step reads exactly as without a carry', async () => {
    const m = board()
    const out = await m.say('add MSFT and NVDA to Swing, then make them weekly')
    await settle(m)
    expect(syms(m, 'Swing'), out).toEqual(['AAPL', 'MSFT', 'NVDA'])
    // never re-read as "make MSFT and NVDA weekly" (a CHART change the carry made up): the step stops exactly where it stops
    // without a carry (its own "which chart" question), and the NVDA chart's timeframe is untouched
    expect(out).toMatch(/stopped at “make them weekly”: Which chart should/)
    expect(m.board.state.widgets.find(w => w.id === 'c1')?.opts?.tf ?? null, out).toBe(null)
    expect(m.board.state.groupSyms['N:c1'], out).toBe('NVDA')
  }, 40000)

  it('PIN (review T13): a carried "it" whose substituted reading is a TARGETED non-list op (an alert) is never used — the step reads as without a carry', async () => {
    const m = board()
    const out = await m.say('add NFLX to Swing, then alert me if it goes above 300')
    // the list step ran; the alert step is read exactly as it is without a carry (its own reading — here the chart's symbol, as a
    // proposal), never as "alert me if NFLX goes above 300": the carry is for list steps only (AUDIT-1 condition 4)
    expect(syms(m, 'Swing'), out).toEqual(['AAPL', 'MSFT', 'NFLX'])
    expect(proposalsNow().length, out).toBe(1)
    expect(out).not.toMatch(/Price alert: NFLX/)
    expect(out).toMatch(/Price alert: NVDA at or above \$300/)
  }, 40000)

  it('PIN (review T15): a carry never crosses a step that continues without setting it — "add MSFT to Swing, then undo that, then add it to Semis" binds nothing', async () => {
    const m = board()
    const out = await m.say('add NFLX to Swing, then undo that, then add it to Semis')
    await settle(m)
    expect(syms(m, 'Swing'), out).toEqual(['AAPL', 'MSFT'])                       // the first step was taken back
    expect(syms(m, 'Semis'), out).toEqual(['AVGO'])                               // "it" is NOT NFLX (the step before was an Undo)
  }, 40000)
})
