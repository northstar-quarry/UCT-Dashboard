// C3 (charts gap list 11-30): the chart header's leveraged / inverse switcher (LeverageInverseControl: STOCK | 2X ↑ | 2X ↓ and
// its family panel), executed by the Agent as chart.setETF through the REAL panel: the fund is the one the control's own
// buttons pick, read from the control's own endpoint (/api/single-stock-etfs/{sym}); the board is read after every turn.
// The family guard: the target chart must already show the stock or one of its funds, so "NVDA's 2x" never lands on another
// chart. Fixture tickers only (the fund tickers are invented); no market data.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { cleanup } from '@testing-library/react'
import { registerBuiltins, registerServerGatedBuiltins } from './builtins'
import { _resetAgentConfig, loadAgentConfig } from './agentClient'
import { setupPanel, TWO, ONE } from './testing/panelHarness'
import { getCapability } from './capabilities'
import { pickFund, FUND_SEATS } from './capabilities/chart'
import { screenGridOps, GRID_GROUPS_REFUSAL } from './gridMode'
import { LINK_FOLLOWING } from './chartLanding'
import { groupOfAction } from './routing'
import { routedNames } from './qa/capabilityRegression/testing/route'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
registerBuiltins()
// ⛔ chart.setETF exists only behind UCT_AGENT_ROUTING_59_ENABLED (routing59.js, default OFF): every case here runs with the
// server's config saying `routing_59: true` (agentRouting59.test.jsx pins the flag-off side)
const ROUTING_59_CONFIG = { routing_59: true }
beforeAll(async () => {
  _resetAgentConfig()
  const saved = globalThis.fetch
  globalThis.fetch = vi.fn(async () => new Response(JSON.stringify(ROUTING_59_CONFIG), { status: 200, headers: { 'content-type': 'application/json' } }))
  await loadAgentConfig()
  registerServerGatedBuiltins()
  globalThis.fetch = saved
})

// one family, answered for the stock AND for each of its funds (as the endpoint does: the control reads it on a fund too)
const FAMILY = {
  underlying: 'NVDA',
  long: [{ ticker: 'NVUP', name: 'Fixture 2x Long NVDA', factor: 2 }, { ticker: 'NVU3', name: 'Fixture 3x Long NVDA', factor: 3 }, { ticker: 'NVUB', name: 'Fixture 2x Long NVDA B', factor: 2 }],
  short: [{ ticker: 'NVDN', name: 'Fixture 2x Short NVDA', factor: 2 }],
  best_long: 'NVUP',
  best_short: 'NVDN',
}
const MEMBERS = new Set(['NVDA', 'NVUP', 'NVU3', 'NVUB', 'NVDN'])
const EMPTY = { underlying: 'AMD', long: [], short: [], best_long: null, best_short: null }
let p
let reads
let fail
beforeEach(() => {
  p = setupPanel({ tickers: [...MEMBERS] })
  reads = []
  fail = false
  const base = globalThis.fetch
  globalThis.fetch = vi.fn(async (url, init) => {
    if (String(url) === '/api/agent/config') return new Response(JSON.stringify(ROUTING_59_CONFIG), { status: 200, headers: { 'content-type': 'application/json' } })
    const m = /^\/api\/single-stock-etfs\/([^/?]+)$/.exec(String(url))
    if (m) {
      const sym = decodeURIComponent(m[1])
      reads.push(sym)
      if (fail) return new Response('{}', { status: 503 })
      const body = MEMBERS.has(sym) ? FAMILY : { ...EMPTY, underlying: sym }
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    return base(url, init)
  })
})
afterEach(() => { vi.restoreAllMocks(); cleanup() })

const symOf = (b, id) => b.state.groupSyms[`N:${id}`]
const refOf = (body, sym) => body.context.charts.find(c => c.symbol === sym).ref
const fundOn = (sym, args) => (body) => p.env('apply', [{ action: 'chart.setETF', target: refOf(body, sym), args: { factor: null, ...args } }])

describe('chart.setETF through the real panel: the fund the switcher picks lands on the chart', () => {
  it('long: the most liquid long fund (best_long), read from the switcher\'s endpoint; the receipt names it; Undo puts the stock back', async () => {
    const { say, board: b } = p.mount(...ONE('NVDA'))
    p.st.envelopes.push(fundOn('NVDA', { fund: 'long', of: 'NVDA' }))
    const out = await say('switch this to the 2x leveraged NVDA ETF')
    expect(symOf(b, 'c'), out).toBe('NVUP')
    expect(reads).toContain('NVDA')
    expect(out).toMatch(/Switched to NVUP \(NVDA 2x long, most liquid\)/)
    await say('undo that')
    expect(symOf(b, 'c')).toBe('NVDA')
  }, 40000)

  it('a said leverage picks that row: long + factor 3 → the 3x fund, not the default best', async () => {
    const { say, board: b } = p.mount(...ONE('NVDA'))
    p.st.envelopes.push(fundOn('NVDA', { fund: 'long', of: 'NVDA', factor: 3 }))
    const out = await say('put the 3x long NVDA fund on this chart')
    expect(symOf(b, 'c'), out).toBe('NVU3')
    expect(out).toMatch(/NVU3 \(NVDA 3x long\)/)
    expect(out).not.toMatch(/most liquid/)
  }, 40000)

  it('short: the most liquid inverse fund', async () => {
    const { say, board: b } = p.mount(...ONE('NVDA'))
    p.st.envelopes.push(fundOn('NVDA', { fund: 'short', of: 'NVDA' }))
    const out = await say('show me the inverse ETF of NVDA here')
    expect(symOf(b, 'c'), out).toBe('NVDN')
  }, 40000)

  it('stock: a chart on a fund goes back to its underlying (the STOCK button)', async () => {
    const { say, board: b } = p.mount(...ONE('NVUP'))
    p.st.envelopes.push(fundOn('NVUP', { fund: 'stock', of: 'NVUP' }))
    const out = await say('back to the stock on this one')
    expect(symOf(b, 'c'), out).toBe('NVDA')
    expect(out).toMatch(/Switched to NVDA \(the common stock\)/)
  }, 40000)

  it('compound: the fund and a timeframe on the same chart both land', async () => {
    const { say, board: b } = p.mount(...ONE('NVDA'))
    p.st.envelopes.push((body) => p.env('apply', [
      { action: 'chart.setETF', target: refOf(body, 'NVDA'), args: { fund: 'long', of: 'NVDA', factor: null } },
      { action: 'chart.setTimeframe', target: refOf(body, 'NVDA'), args: { timeframe: 'W' } },
    ]))
    const out = await say('switch to the 2x long NVDA ETF and make it weekly')
    expect(symOf(b, 'c'), out).toBe('NVUP')
    expect(b.state.widgets.find(w => w.id === 'c').opts.tf).toBe('W')
  }, 40000)

  it('a linked group follows, exactly as a manual symbol change does', async () => {
    const widgets = [
      { id: 'a1', type: 'chart', x: 0, y: 0, w: 12, h: 20, color: 'A', opts: {} },
      { id: 'a2', type: 'chart', x: 12, y: 0, w: 12, h: 20, color: 'A', opts: {} },
    ]
    const { say, board: b } = p.mount(widgets, { A: 'NVDA' })
    p.st.envelopes.push((body) => p.env('apply', [{ action: 'chart.setETF', target: body.context.charts[0].ref, args: { fund: 'long', of: 'NVDA', factor: null } }]))
    const out = await say('switch the left chart to the 2x long NVDA ETF')
    expect(b.state.groupSyms.A, out).toBe('NVUP')
  }, 40000)
})

describe('chart.setETF refuses, writing nothing', () => {
  it('NEGATIVE the family guard: a plan aimed at the AMD chart for NVDA\'s fund is refused; both charts unchanged', async () => {
    const { say, board: b } = p.mount(...TWO('NVDA', 'AMD'))
    p.st.envelopes.push(fundOn('AMD', { fund: 'long', of: 'NVDA' }))
    const out = await say('switch to the 2x long NVDA ETF')
    expect(symOf(b, 'cl'), out).toBe('NVDA')
    expect(symOf(b, 'cr'), out).toBe('AMD')
    expect(out).not.toMatch(/Switched to/)
  }, 40000)

  it('NEGATIVE the family guard itself: the right chart (AMD) is the target, the plan names NVDA\'s family → refused by the guard', async () => {
    const { say, board: b } = p.mount(...TWO('NVDA', 'AMD'))
    p.st.envelopes.push(fundOn('AMD', { fund: 'long', of: 'NVDA' }))
    const out = await say('switch the right chart to the 2x long fund')
    expect(symOf(b, 'cl'), out).toBe('NVDA')
    expect(symOf(b, 'cr'), out).toBe('AMD')
    expect(out).toMatch(/That chart shows AMD, not NVDA or one of its ETFs/)
  }, 40000)

  it('NEGATIVE a stock with no listed fund: said, nothing changed', async () => {
    const { say, board: b } = p.mount(...ONE('AMD'))
    p.st.envelopes.push(fundOn('AMD', { fund: 'long', of: 'AMD' }))
    const out = await say('switch this to the leveraged AMD ETF')
    expect(symOf(b, 'c')).toBe('AMD')
    expect(out).toMatch(/AMD has no leveraged or inverse single-stock ETF listed/)
  }, 40000)

  it('NEGATIVE a leverage that is not listed: the refusal names the factors that are', async () => {
    const { say, board: b } = p.mount(...ONE('NVDA'))
    p.st.envelopes.push(fundOn('NVDA', { fund: 'short', of: 'NVDA', factor: 3 }))
    const out = await say('the 3x short NVDA ETF on this chart')
    expect(symOf(b, 'c')).toBe('NVDA')
    expect(out).toMatch(/no 3x inverse \(short\) ETF listed; its short funds are 2x/)
  }, 40000)

  it('NEGATIVE the family read fails: nothing is guessed, nothing changes', async () => {
    fail = true
    const { say, board: b } = p.mount(...ONE('NVDA'))
    p.st.envelopes.push(fundOn('NVDA', { fund: 'long', of: 'NVDA' }))
    const out = await say('switch this to the 2x long NVDA ETF')
    expect(symOf(b, 'c')).toBe('NVDA')
    expect(out).toMatch(/couldn't read NVDA's leveraged and inverse ETFs/)
  }, 40000)
})

describe('chart.setETF is a symbol write to every rail that lists one', () => {
  it('the switcher\'s pick: best_long / best_short, else the first row; a factor picks its first row in liquidity order', () => {
    const fam = { underlying: 'NVDA', long: FAMILY.long, short: FAMILY.short, bestLong: 'NVUP', bestShort: 'NVDN' }
    expect(pickFund(fam, 'long').ticker).toBe('NVUP')
    expect(pickFund(fam, 'long', 2).ticker).toBe('NVUP')
    expect(pickFund({ ...fam, bestLong: 'NVUB' }, 'long').ticker).toBe('NVUB')
    expect(pickFund({ ...fam, bestLong: null }, 'long').ticker).toBe('NVUP')
    expect(pickFund(fam, 'stock').ticker).toBe('NVDA')
    expect(pickFund(fam, 'short', 3).why).toMatch(/no 3x/)
    expect(FUND_SEATS).toEqual(['long', 'short', 'stock'])
  })
  it('linked widgets follow it (the excluded-chart gate reads LINK_FOLLOWING)', () => {
    expect(LINK_FOLLOWING.has('chart.setETF')).toBe(true)
  })
  it('Multi Chart Groups mode refuses it on one cell, as it refuses chart.setSymbol', () => {
    const host = { charts: { grid: () => ({ groupsMode: () => true, maximized: () => null }), read: () => ({ symbol: 'NVDA' }) } }
    expect(screenGridOps([{ action: 'chart.setETF', target: 'c', args: { fund: 'long', of: 'NVDA', factor: null } }], host)).toEqual({ refuse: GRID_GROUPS_REFUSAL })
  })
  it('routing: in the charts group by its domain; v1 and v2 both send it for a leveraged / inverse request (budget 57)', () => {
    for (const t of ['switch NVDA to its 2x leveraged ETF', 'show the inverse ETF of NVDA', 'switch this chart to the 3x long fund']) {
      expect(routedNames(t, { v2: true }).names, t).toContain('chart.setETF')
      expect(routedNames(t, {}).names, t).toContain('chart.setETF')
    }
    expect(groupOfAction('chart.setETF')).toBe('charts')
  })
  it('its description says when to use it and when chart.setSymbol is meant', () => {
    const c = getCapability('chart.setETF')
    expect(c.hints).toMatch(/Use when .*leveraged .*OF a stock.*not when they name the ticker to show \(that is chart\.setSymbol\)/i)
  })
})

// AUDIT real-panel run (12-07): "swap this chart to NVDA's short ETF" switched correctly but ALSO said "Not done: I can't place
// trades or orders": notDone's trade words read "short ETF" as shorting a ticker called ETF. RULE: the CAPTURED token decides,
// never the plan: the bare instrument noun ETF is exempt; any other capture is a trade, including a symbol written as one
// ("$ETF", the $ is captured) and ETN / ETP (real tickers). A compound request that also asks a real short keeps the trade line.
describe('"short ETF" is the switcher, not a trade (notDone): AUDIT-2 checklist', () => {
  // (3) the instrument noun: the switch lands, no trade line
  it.each([["swap this chart to NVDA's short ETF"], ['the short ETF of NVDA']])('(3) %s: switches to the short fund, and NO not-done line', async (said) => {
    const { say, board: b } = p.mount(...ONE('NVDA'))
    p.st.envelopes.push(fundOn('NVDA', { fund: 'short', of: 'NVDA' }))
    const out = await say(said)
    expect(symOf(b, 'c'), out).toBe('NVDN')
    expect(out).not.toMatch(/Not done/)
  }, 40000)
  // (1) a real short in the same request is never dropped, even with the switch planned
  it('(1) "short NVDA and switch this chart to its short ETF": switches AND says the trade line', async () => {
    const { say, board: b } = p.mount(...ONE('NVDA'))
    p.st.envelopes.push(fundOn('NVDA', { fund: 'short', of: 'NVDA' }))
    const out = await say('short NVDA and switch this chart to its short ETF')
    expect(symOf(b, 'c'), out).toBe('NVDN')
    expect(out).toMatch(/Not done: I can’t place trades or orders/)
  }, 40000)
  it('(1) "short NVDA and switch to its ETF": the trade line is said', async () => {
    const { say } = p.mount(...ONE('NVDA'))
    p.st.envelopes.push(fundOn('NVDA', { fund: 'short', of: 'NVDA' }))
    const out = await say('short NVDA and switch to its ETF')
    expect(out).toMatch(/Not done: I can’t place trades or orders/)
  }, 40000)
  it('(2)(3)(4) the words, with ANY plan (the chart.setETF switch included): trades refused, the instrument noun not', async () => {
    const { notDoneLines } = await import('./notDone')
    const TRADE = /place trades or orders/
    const PLANS = [[], ['chart.setSymbol'], ['chart.setETF']]
    // (2) real trade asks, and (4) tokens spelled like the instrument that are real symbols / written as a symbol
    for (const t of ['short NVDA', 'short 100 shares of NVDA', 'short $NVDA', 'short $ETF', 'buy $ETF', 'short ETN', 'short ETP', 'sell TSLA', 'buy 50 shares of AAPL']) {
      for (const actions of PLANS) expect(notDoneLines(t, { actions }).join(' '), `${t} with [${actions}]`).toMatch(TRADE)
    }
    // (3) the instrument noun: no trade line
    for (const t of ["NVDA's short ETF", 'the short ETF of NVDA', 'short ETFs', "swap this chart to NVDA's short ETF", 'the 2x short ETF']) {
      for (const actions of PLANS) expect(notDoneLines(t, { actions }), `${t} with [${actions}]`).toEqual([])
    }
  })
})
