// SC-7 compare two screens: "which names are in both my momentum scan and my pullback scan", "what's in my momentum scan
// but not my pullback scan". No new action (one more screener action breaks the routing budget, #3786): screener.runSaved
// gains `compare: {screen, keep: both | first_only | second_only}`. Both screens run fresh on the Screener's own route (every
// match, up to FILL_MAX); the set is computed in the browser from UCT's own rows, in the FIRST screen's order (the second's
// for second_only). Read-only (T1): as a producer (`as`) it feeds the existing consumers (charts, a grid, a watchlist).
// Never a partial set: a screen wider than FILL_MAX is refused, never compared on its first page. F-16 on BOTH screens.
// Through the REAL panel (capability-regression harness): universe T01..T18 (adr_pct 2+i, chg_pct i-3). Momentum Scan
// (ADR > 5%) → T05..T18; Pullback Scan (change < 5%) → T01..T08. In both → T05..T08. No market values.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { replay } from './qa/capabilityRegression/testing/run'
import { compareSymbols } from './capabilities/screenCompare'

const SCREENS = [
  { id: 7, name: 'Momentum Scan', spec: { filters: [{ key: 'adr_pct', op: 'gt', min: 5 }] } },
  { id: 8, name: 'Pullback Scan', spec: { filters: [{ key: 'chg_pct', op: 'lt', max: 5 }] } },
  { id: 9, name: 'RS Leaders', spec: { filters: [{ key: 'rs_rank', op: 'gte', min: 90 }] } },
]
const seed = { screens: SCREENS }
const CMP = (screen, other, keep, extra = {}) => ({ action: 'screener.runSaved', target: '$screener', args: { screen, show: null, as: null, compare: { screen: other, keep }, ...extra } })
const CHARTS = (top) => ({ action: 'widget.addCharts', target: '$workspace', args: { symbols: { from: 's1', top }, timeframe: null, chart_type: null, exact: null } })
const TWO_SCANS = ['^POST /api/screener/scan .*"key":"adr_pct","op":"gt","min":5', '^POST /api/screener/scan .*"key":"chg_pct","op":"lt","max":5']

describe('compare two saved screens, answered', () => {
  it.each([
    ['which names are in both my momentum scan and my pullback scan', 'both', 'In both “Momentum Scan” and “Pullback Scan”: 4 stocks', ['T05', 'T06', 'T07', 'T08']],
    ["what's in my momentum scan but not my pullback scan", 'first_only', 'In “Momentum Scan” but not in “Pullback Scan”: 10 stocks', ['T09', 'T10', 'T11', 'T12', 'T13', 'T14', 'T15', 'T16', 'T17', 'T18']],
    ['which pullback names are missing from my momentum scan', 'second_only', 'In “Pullback Scan” but not in “Momentum Scan”: 4 stocks', ['T01', 'T02', 'T03', 'T04']],
  ])('%s', async (say, keep, line, syms) => {
    const m = await replay({ board: 'SCAN', seed, steps: [{
      say, model: { ops: [CMP('7', '8', keep, { show: 25 })] },
      expect: { unchanged: true, says: [line, 'of 14 in “Momentum Scan” and 8 in “Pullback Scan”'], reads: TWO_SCANS },
    }] }, say)
    const table = [...document.querySelectorAll('[data-testid="agent-transcript"] table tbody tr')].map(tr => tr.querySelector('td')?.textContent)
    expect(table).toEqual(syms)
    expect(m).toBeTruthy()
  }, 40000)

  it('the table gives each name\'s place in BOTH screens, and a cut table says how many it shows', async () => {
    await replay({ board: 'SCAN', seed, steps: [{
      say: 'which names are in both my momentum scan and my pullback scan, top 3', model: { ops: [CMP('7', '8', 'both', { show: 3 })] },
      expect: { unchanged: true, says: ['In both “Momentum Scan” and “Pullback Scan”: 4 stocks', 'Showing the first 3\\.'] },
    }] }, 'places')
    const rows = [...document.querySelectorAll('[data-testid="agent-transcript"] table tbody tr')].map(tr => [...tr.querySelectorAll('td')].map(td => td.textContent))
    // T05 is the 1st of Momentum (T05..T18) and the 5th of Pullback (T01..T08)
    expect(rows).toEqual([['T05', '1', '5'], ['T06', '2', '6'], ['T07', '3', '7']])
    const head = [...document.querySelectorAll('[data-testid="agent-transcript"] table thead th')].map(th => th.textContent)
    expect(head).toEqual(['Symbol', '# in Momentum Scan', '# in Pullback Scan'])
  }, 40000)

  it('none in common is said, never an empty table', async () => {
    await replay({ board: 'SCAN', seed: { screens: [...SCREENS, { id: 10, name: 'Big ADR', spec: { filters: [{ key: 'adr_pct', op: 'gt', min: 15 }] } }] }, steps: [{
      say: 'which names are in both my pullback scan and my big ADR scan', model: { ops: [CMP('8', '10', 'both')] },
      expect: { unchanged: true, says: ['No stock is in both “Pullback Scan” and “Big ADR”'] },
    }] }, 'none')
  }, 40000)
})

describe('compare as a producer: the set feeds the existing consumers', () => {
  it('chart the names in both, in the first screen\'s order (one card, nothing run before Apply)', async () => {
    await replay({ board: 'SCAN', seed, steps: [{
      say: 'chart the names that are in both my momentum scan and my pullback scan',
      model: { disposition: 'propose', ops: [CMP('7', '8', 'both', { as: 's1' }), CHARTS(4)] },
      expect: { proposal: true, unchanged: true, proposalSays: ['Compare your screens “Momentum Scan” and “Pullback Scan”: the names in both'], noCalls: ['^POST /api/screener/scan'] },
      approve: true,
      afterApprove: { receipt: true, reads: TWO_SCANS, charts: { count: 5, symbols: ['NVDA', 'T05', 'T06', 'T07', 'T08'] } },
    }] }, 'producer')
  }, 40000)
})

describe('honest refusals: nothing is run', () => {
  it('a compared screen built on a hidden rating (F-16) is refused by its own name', async () => {
    await replay({ board: 'SCAN', seed, steps: [{
      say: 'which names are in both my momentum scan and my RS Leaders scan', model: { ops: [CMP('7', '9', 'both')] },
      expect: { unchanged: true, says: ['RS Leaders', "can't screen on UCT's proprietary ratings"], noCalls: ['^POST /api/screener/scan'] },
    }] }, 'hidden other')
  }, 40000)
  it('the same when the FIRST screen is the rated one', async () => {
    await replay({ board: 'SCAN', seed, steps: [{
      say: 'which names are in both my RS Leaders scan and my momentum scan', model: { ops: [CMP('9', '7', 'both')] },
      expect: { unchanged: true, says: ['RS Leaders', "can't screen on UCT's proprietary ratings"], noCalls: ['^POST /api/screener/scan'] },
    }] }, 'hidden first')
  }, 40000)
  it('a screen to compare with that the member does not have: the real names, nothing run', async () => {
    await replay({ board: 'SCAN', seed, steps: [{
      say: 'which names are in both my momentum scan and my breakout scan', model: { ops: [CMP('7', 'Breakout Scan', 'both')] },
      expect: { unchanged: true, says: ["couldn't find", 'Momentum Scan, Pullback Scan'], noCalls: ['^POST /api/screener/scan'] },
    }] }, 'missing')
  }, 40000)
  it('a producer comparing with a missing screen is refused before any card', async () => {
    await replay({ board: 'SCAN', seed, steps: [{
      say: 'chart the names in both my momentum scan and my breakout scan', model: { disposition: 'propose', ops: [CMP('7', '99', 'both', { as: 's1' }), CHARTS(4)] },
      expect: { proposal: false, unchanged: true, says: ["couldn't find"], noCalls: ['^POST /api/screener/scan'] },
    }] }, 'producer missing')
  }, 40000)
})

describe('compareSymbols (pure): the set in the right order, never on a cut list', () => {
  const A = { symbols: ['ZQA', 'ZQB', 'ZQC', 'ZQD'], total: 4, cut: false }
  const B = { symbols: ['ZQD', 'ZQX', 'ZQB'], total: 3, cut: false }
  it('both: in the first screen\'s order', () => { expect(compareSymbols(A, B, 'both')).toEqual({ ok: true, symbols: ['ZQB', 'ZQD'] }) })
  it('first_only: in the first screen\'s order', () => { expect(compareSymbols(A, B, 'first_only')).toEqual({ ok: true, symbols: ['ZQA', 'ZQC'] }) })
  it('second_only: in the SECOND screen\'s order', () => { expect(compareSymbols(A, B, 'second_only')).toEqual({ ok: true, symbols: ['ZQX'] }) })
  it('a cut screen (wider than one request holds) is refused, never compared on a part', () => {
    expect(compareSymbols({ ...A, cut: true, total: 1500 }, B, 'both')).toEqual({ ok: false, which: 'first', total: 1500 })
    expect(compareSymbols(A, { ...B, cut: true, total: 2000 }, 'both')).toEqual({ ok: false, which: 'second', total: 2000 })
  })
  it('an unknown keep is refused', () => { expect(compareSymbols(A, B, 'either').ok).toBe(false) })
  it('AUDIT-2 #3898: a side read back short, repeated or blank (unique non-blank ≠ total) is refused, never compared', () => {
    const NO = (which, total) => ({ ok: false, which, total, incomplete: true })
    expect(compareSymbols({ ...A, symbols: ['ZQA', 'ZQB', 'ZQC'] }, B, 'first_only')).toEqual(NO('first', 4))           // short
    expect(compareSymbols({ ...A, symbols: ['ZQA', 'ZQB', 'ZQC', 'ZQA'] }, B, 'first_only')).toEqual(NO('first', 4))    // repeated
    expect(compareSymbols({ ...A, symbols: ['ZQA', 'ZQB', 'ZQC', 'zqa'] }, B, 'first_only')).toEqual(NO('first', 4))    // repeated, other case
    expect(compareSymbols({ ...A, symbols: ['ZQA', 'ZQB', 'ZQC', ' '] }, B, 'first_only')).toEqual(NO('first', 4))      // blank
    expect(compareSymbols(A, { ...B, symbols: ['ZQD', 'ZQX'] }, 'both')).toEqual(NO('second', 3))                        // the second side too
    expect(compareSymbols(A, { ...B, symbols: ['ZQD', 'ZQX', 'ZQB', 'ZQY'] }, 'both')).toEqual(NO('second', 3))          // more rows than total
    expect(compareSymbols({ ...A, symbols: ['ZQA', 'ZQB', 'ZQC', 'ZQD', 'ZQA'] }, B, 'first_only')).toEqual(NO('first', 4)) // every name + a repeat: unique = total, rows ≠ total
  })
})
