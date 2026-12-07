// notDone's trade reader (AUDIT real-panel run 12-07, split out of #4153): "short ETF" — the instrument noun — is not
// shorting a ticker called ETF. RULE: the CAPTURED token decides, never the plan: the bare noun ETF is exempt ((?!ETF\b));
// any other capture is still a trade, including a symbol written as one ("$ETF": the $ is captured) and ETN / ETP (real
// tickers). A request that also asks a real short keeps the trade line. Fixture tickers only; no market data.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { cleanup } from '@testing-library/react'
import { notDoneLines } from './notDone'
import { registerBuiltins } from './builtins'
import { setupPanel, ONE } from './testing/panelHarness'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
registerBuiltins()

const TRADE = /place trades or orders/
const PLANS = [[], ['chart.setSymbol'], ['chart.setType']]

describe('the words, with any plan', () => {
  it('real trade asks are refused, including tokens spelled like the instrument that are real symbols or written as one', () => {
    // ETFB / ETFC / ETFZZ: tickers that merely START with ETF are tickers, so the exemption is the whole token only
    for (const t of ['short NVDA', 'short 100 shares of NVDA', 'short $NVDA', 'short $ETF', 'buy $ETF', 'short ETN', 'short ETP', 'sell TSLA',
      'buy 50 shares of AAPL', 'Short NVDA', 'short ETFB', 'buy ETFC', 'sell ETFZZ', 'short me ETFB']) {
      for (const actions of PLANS) expect(notDoneLines(t, { actions }).join(' '), `${t} with [${actions}]`).toMatch(TRADE)
    }
  })
  it('the instrument noun "short ETF" is not a trade', () => {
    for (const t of ["NVDA's short ETF", 'the short ETF of NVDA', 'short ETFs', "swap this chart to NVDA's short ETF", 'the 2x short ETF',
      'show the short ETF', 'buy ETF tickers list']) {
      for (const actions of PLANS) expect(notDoneLines(t, { actions }), `${t} with [${actions}]`).toEqual([])
    }
  })
  it('a mixed request: the real short keeps the trade line, whatever else is planned', () => {
    for (const t of ['short NVDA and switch this chart to its short ETF', 'short NVDA and switch to its ETF', "show NVDA's short ETF and sell TSLA"]) {
      for (const actions of PLANS) expect(notDoneLines(t, { actions }).join(' '), `${t} with [${actions}]`).toMatch(TRADE)
    }
  })
})

describe('through the real panel', () => {
  let p
  beforeEach(() => { p = setupPanel() })
  afterEach(() => { vi.restoreAllMocks(); cleanup() })
  // the model plans one real chart change (a line chart), so the turn ends in a receipt with its not-done lines
  const lineChart = (body) => ({ disposition: 'apply', reply: '', question: null, unsupported_category: null,
    ops: [{ action: 'chart.setType', target: body.context.charts[0].ref, args: { type: 'line' } }] })

  it('"make it a line chart like the short ETF": the change lands, no not-done line', async () => {
    const { say } = p.mount(...ONE('NVDA'))
    p.st.envelopes.push(lineChart)
    const out = await say('make it a line chart like the short ETF')
    expect(out).not.toMatch(/Not done/)
    expect(out).toMatch(/line/i)
  }, 40000)
  it('"short NVDA and make it a line chart like its short ETF": the change lands AND the trade refusal is said', async () => {
    const { say } = p.mount(...ONE('NVDA'))
    p.st.envelopes.push(lineChart)
    const out = await say('short NVDA and make it a line chart like its short ETF')
    expect(out).toMatch(/Not done: I can’t place trades or orders/)
    expect(out).toMatch(/line/i)
  }, 40000)
})
