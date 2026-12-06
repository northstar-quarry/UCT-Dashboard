// wa5 TRANSFER — the state rail's rule and the runtime's order, read directly (pure; the end-to-end evidence is
// qa/chartsOutcome/watchlistTransfer.outcome.test.jsx). Here the rule is pinned WITHOUT the other rails in front of it
// (the watchlist target rail also refuses some of these end to end, which would mask a broken transfer rule).
import { describe, it, expect } from 'vitest'
import { stateRailRefusal } from './stateRail'
import { transferOrder } from './runtime'
import { listStepTickers } from './compound'

const items = (...s) => s.map((sym, i) => ({ id: `${sym}-${i}`, sym, notes: '' }))
const rmPlan = (ref, name, have, gone) => ({ kind: 'watchlist', ref, changed: true, before: { name, items: items(...have) },
  patch: { remove: items(...have).filter(x => gone.includes(x.sym)), beforeItems: items(...have) } })
const addPlan = (ref, name, have, add, extra = {}) => ({ kind: 'watchlist', ref, changed: true, before: { name, items: items(...have) }, patch: { add, beforeItems: items(...have), ...extra } })
const SWING = (gone = ['MSFT']) => rmPlan('w2', 'Swing', ['AAPL', 'MSFT'], gone)
const refused = (words, plans) => stateRailRefusal({ ok: true, plans }, { words })

describe('state rail: "move / transfer X from A to B"', () => {
  it('permitted: exactly X, from the named A, beside the add of exactly X to the named B', () => {
    expect(refused('move MSFT from Swing to Momentum', [SWING(), addPlan('w1', 'Momentum', ['NVDA'], ['MSFT'])])).toBe(null)
    expect(refused('transfer MSFT out of my Swing list into the Momentum watchlist', [SWING(), addPlan('w1', 'Momentum', ['NVDA'], ['MSFT'])])).toBe(null)
  })
  it('refused: no add to B in the plan', () => {
    expect(refused('move MSFT from Swing to Momentum', [SWING()])).toMatch(/didn.t ask for that/)
  })
  it('refused: the add goes to a list the words did not name', () => {
    expect(refused('move MSFT from Swing to Momentum', [SWING(), addPlan('w3', 'Semis', ['AVGO'], ['MSFT'])])).toMatch(/didn.t ask/)
  })
  it('refused: exactly A — a longer list name holding A is not A', () => {
    expect(refused('move MSFT from Swing Trades to Momentum', [SWING(), addPlan('w1', 'Momentum', ['NVDA'], ['MSFT'])])).toMatch(/didn.t ask/)
    expect(refused('move MSFT from Tech and the Swing list to Momentum', [SWING(), addPlan('w1', 'Momentum', ['NVDA'], ['MSFT'])])).toMatch(/didn.t ask/)
  })
  it('refused: the add to B must be exactly X (not X and more)', () => {
    expect(refused('move MSFT from Swing to Momentum', [SWING(), addPlan('w1', 'Momentum', ['NVDA'], ['MSFT', 'AAPL'])])).toMatch(/didn.t ask/)
  })
  it('refused: a B plan that also removes from B is no plain add', () => {
    const b = addPlan('w1', 'Momentum', ['NVDA'], ['MSFT'], { remove: items('NVDA') })
    expect(refused('move MSFT from Swing to Momentum', [SWING(), b])).toMatch(/didn.t ask/)
  })
  it('refused: B also removes — EVEN when the words license that removal ("…and remove NVDA from Momentum"): the transfer licence needs an add-only B (stateEffects.listAddsOf)', () => {
    // the NVDA removal is permitted by its own destroy verb; only the add-only condition stands between this plan and the MSFT removal
    const b = addPlan('w1', 'Momentum', ['NVDA', 'AMD'], ['MSFT'], { remove: items('NVDA', 'AMD').slice(0, 1) })
    expect(refused('move MSFT from Swing to Momentum and remove NVDA from Momentum', [SWING(), b])).toMatch(/MSFT from your “Swing” watchlist/)
    expect(refused('remove NVDA from Momentum', [b])).toBe(null)                                // control: B's own removal alone is licensed
  })
  it('refused: the verb must be the exact word at the clause start — "movers", "movement", "transferable" inside an add license nothing', () => {
    const core = (s) => addPlan('w9', 'Core', ['SPY'], s)
    expect(refused('add the movers from Swing to Core', [SWING(), core(['MSFT'])])).toMatch(/didn.t change anything: .*MSFT from your “Swing” watchlist/)
    expect(refused('copy the movement names from Swing to Core', [SWING(), core(['MSFT'])])).toMatch(/didn.t change anything: .*MSFT from your “Swing” watchlist/)
    expect(refused('add the transferable ones from Swing to Core', [SWING(), core(['MSFT'])])).toMatch(/didn.t change anything: .*MSFT from your “Swing” watchlist/)
    // (each with the ticker said, so an unanchored verb WOULD read X = MSFT, A = Swing, B = Core)
    expect(refused('add the movers MSFT from Swing to Core', [SWING(), core(['MSFT'])])).toMatch(/didn.t change anything: .*MSFT from your “Swing” watchlist/)
    expect(refused('copy the movement MSFT from Swing to Core', [SWING(), core(['MSFT'])])).toMatch(/didn.t change anything: .*MSFT from your “Swing” watchlist/)
    expect(refused('add the transferable MSFT from Swing to Core', [SWING(), core(['MSFT'])])).toMatch(/didn.t change anything: .*MSFT from your “Swing” watchlist/)
    // the exact verb said mid-clause (a question about moving, not a command) licenses nothing either
    expect(refused('how would I move MSFT from Swing to Core', [SWING(), core(['MSFT'])])).toMatch(/didn.t change anything: .*MSFT from your “Swing” watchlist/)
    // control: the anchored verb, with one word before it, still reads
    expect(refused('please move MSFT from Swing to Core', [SWING(), core(['MSFT'])])).toBe(null)
  })
  it('refused: no "from A" / no B / negated / Y ≠ X', () => {
    const add = addPlan('w1', 'Momentum', ['NVDA'], ['MSFT'])
    expect(refused('move MSFT to Momentum', [SWING(), add])).toMatch(/didn.t ask/)
    expect(refused('move MSFT out of Swing', [SWING(), add])).toMatch(/didn.t ask/)
    expect(refused('don\'t move MSFT from Swing to Momentum', [SWING(), add])).toMatch(/didn.t/)
    expect(refused('move MSFT from Swing to Momentum', [SWING(['AAPL']), addPlan('w1', 'Momentum', ['NVDA'], ['AAPL'])])).toMatch(/didn.t ask/)
  })
  it('PIN (review T7): a NEGATED transfer licenses nothing — the transfer licence has its own negation check', () => {
    const core = addPlan('w9', 'Core', ['SPY'], ['MSFT'])
    // "never / not" pass the clause-start verb anchor (one word before the verb), so only the negation check refuses them
    expect(refused('never move MSFT from Swing to Core', [SWING(), core])).toMatch(/didn.t/)
    expect(refused('not move MSFT from Swing to Core', [SWING(), core])).toMatch(/didn.t/)
    // ("don't move …" is refused too — the anchor alone already keeps it out)
    expect(refused("don't move MSFT from Swing to Core", [SWING(), core])).toMatch(/didn.t/)
    // control: the same plan, not negated, is the licensed transfer
    expect(refused('move MSFT from Swing to Core', [SWING(), core])).toBe(null)
  })
  it('CONTROL: "move" alone is still no destroy verb ("move MSFT on Swing to the top" removes nothing it may)', () => {
    expect(refused('move MSFT on Swing to the top', [SWING()])).toMatch(/didn.t ask/)
  })
})

describe('runtime.transferOrder: the add commits before the removal it pairs with', () => {
  it('a removal of a symbol another list in the plan adds goes after that add; others keep their order', () => {
    const a = SWING(), b = addPlan('w1', 'Momentum', ['NVDA'], ['MSFT']), c = { kind: 'board', ref: 'board', patch: {} }
    expect(transferOrder([a, c, b])).toEqual([c, b, a])
    const d = rmPlan('w3', 'Semis', ['AVGO'], ['AVGO'])
    expect(transferOrder([d, b])).toEqual([d, b])
  })
})

describe('compound.listStepTickers: only a step whose every op is a list add / remove', () => {
  it('reads the tickers, else null', () => {
    expect(listStepTickers([{ action: 'watchlist.remove', args: { symbols: ['msft'] } }, { action: 'watchlist.add', args: { symbols: ['MSFT', 'AMD'] } }])).toEqual(['MSFT', 'AMD'])
    expect(listStepTickers([{ action: 'watchlist.add', args: { symbols: ['MSFT'] } }, { action: 'chart.setTimeframe', args: {} }])).toBe(null)
    expect(listStepTickers([])).toBe(null)
  })
})
