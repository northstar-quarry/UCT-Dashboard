// M1 PR2a — WHERE A CLAUSE STARTS (AUDIT-2 blind finding, 11-29): segmentSpans cut at every "and" / comma, so a coordinated
// LIST ("open NVDA and AMD charts", "add the 20 and 50 ema") became two or three derived steps — false accounting lines
// (accountingPanel) and, under `on` with T3 armed, false cards. The rule is STRUCTURAL (stepTargets.js): a cut stays only where
// the separator says so ("then", ";", a sentence end), the next conjunct starts a request (a verb head), or both conjuncts are
// complete predicates with the verb gapped (each names a chart and carries its own value).
//   (a) AUDIT-2's own 16 rows (13 one-clause coordinations, 3 two-clause messages) — copied verbatim
//   (b) a GENERATED family: list type (tickers, indicators, numbers, positions, timeframes) × list separator ("and", ",",
//       Oxford ", and", "as well as") × list length (2, 3) stays ONE clause; × clause boundary ("and then", "and make",
//       ", then", "; ", a gapped complete predicate) is TWO
//   (c) T3 ARMED (enforceT3): a one-clause coordination writing two charts never cards
import { describe, it, expect } from 'vitest'
import { segmentSpans, checkSteps } from './stepTargets'

const parts = (t, o) => segmentSpans(t, o).map(x => t.slice(x.start, x.end))

// ── (a) AUDIT-2's rows ──
const AUD2_ONE = [
  'open NVDA and AMD charts', 'put NVDA and AMD side by side', 'add the 20 and 50 ema', 'show AAPL and MSFT on the weekly',
  'compare SPY and QQQ', 'set the left and right charts to daily', 'add rsi and macd to this chart', 'make the 9 and 20 ema thicker',
  'remove volume and the 200 sma', 'switch both charts to NVDA and AMD', 'open daily and weekly charts of TSLA',
  'hide the 50, the 100 and the 200', 'put the rsi under price and the macd under that',
]
const AUD2_TWO = ['switch to weekly and then add rsi', 'make this monthly, then add the 50 sma', 'change the left chart to NVDA and make the right one AMD']

// ── (b) the generated family ──
const LIST_SEPS = { and: (xs) => xs.join(' and '), comma: (xs) => xs.length > 2 ? `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}` : xs.join(', '),
  oxford: (xs) => xs.length > 2 ? `${xs.slice(0, -1).join(', ')}, and ${xs.at(-1)}` : xs.join(' and '), asWellAs: (xs) => xs.join(' as well as ') }
const LISTS = {
  tickers: { items: ['NVDA', 'AMD', 'TSLA'], frames: [(l) => `open ${l} charts`, (l) => `compare ${l}`, (l) => `put ${l} side by side`, (l) => `show ${l} on the daily`] },
  indicators: { items: ['rsi', 'macd', 'vwap'], frames: [(l) => `add ${l} to this chart`, (l) => `put ${l} on NVDA`, (l) => `remove ${l} from the chart`] },
  numbers: { items: ['the 20', 'the 50', 'the 200'], frames: [(l) => `make ${l} thicker`, (l) => `hide ${l}`, (l) => `make ${l} ema red`] },
  positions: { items: ['the left', 'the right', 'the middle'], frames: [(l) => `set ${l} charts to daily`, (l) => `add rsi to ${l} charts`] },
  timeframes: { items: ['daily', 'weekly', 'monthly'], frames: [(l) => `open ${l} charts of TSLA`, (l) => `show TSLA on ${l}`] },
}
function oneClauseFamily() {
  const out = []
  for (const [type, { items, frames }] of Object.entries(LISTS)) {
    for (const [sep, join] of Object.entries(LIST_SEPS)) {
      for (const n of [2, 3]) for (const f of frames) out.push({ type, sep, text: f(join(items.slice(0, n))) })
    }
  }
  return out
}
// a first clause (itself a list, sometimes) + a boundary + a second clause
const FIRST = ['open NVDA and AMD charts', 'add the 20 and 50 ema', 'make NVDA weekly', 'switch to weekly', 'add rsi and macd to this chart']
const BOUNDARIES = { andThen: (a) => `${a} and then add the 200 sma`, andMake: (a) => `${a} and make it monthly`, commaThen: (a) => `${a}, then put rsi under price`, semicolon: (a) => `${a}; switch to daily` }
function twoClauseFamily() {
  const out = []
  for (const a of FIRST) for (const [b, f] of Object.entries(BOUNDARIES)) out.push({ boundary: b, text: f(a) })
  // gapped complete predicates (the verb said once): each conjunct names a chart AND carries its own value
  for (const t of ['NVDA weekly please, and AMD monthly', 'weekly for NVDA, monthly for AMD', 'switch NVDA to weekly and AMD to monthly',
    'set NVDA to a weekly view and AMD to a monthly one', 'NVDA with rsi, AMD with macd']) out.push({ boundary: 'gapped', text: t })
  return out
}

describe('segmentSpans: a coordinated list is ONE clause; a new clause starts at a clause boundary', () => {
  it("(a) AUDIT-2's 13 one-clause coordinations stay one span; its 3 two-clause messages split in two", () => {
    expect(AUD2_ONE.filter(t => segmentSpans(t).length !== 1).map(t => `${t} -> ${JSON.stringify(parts(t))}`)).toEqual([])
    expect(AUD2_TWO.filter(t => segmentSpans(t).length !== 2).map(t => `${t} -> ${JSON.stringify(parts(t))}`)).toEqual([])
  })
  it('(b) the generated ONE-clause family: every list type × separator × length stays one span', () => {
    const fam = oneClauseFamily()
    const bad = fam.filter(r => segmentSpans(r.text).length !== 1).map(r => `${r.type}/${r.sep}: ${r.text} -> ${JSON.stringify(parts(r.text))}`)
    console.log(`SEG-FAMILY one-clause ${fam.length} rows, ${fam.length - bad.length} one span`)   // eslint-disable-line no-console
    expect(bad).toEqual([])
    expect(fam.length).toBeGreaterThanOrEqual(80)
  })
  it('(b) the generated TWO-clause family: every boundary (and then / and make / , then / ; / gapped) splits in two', () => {
    const fam = twoClauseFamily()
    const bad = fam.filter(r => segmentSpans(r.text).length !== 2).map(r => `${r.boundary}: ${r.text} -> ${JSON.stringify(parts(r.text))}`)
    console.log(`SEG-FAMILY two-clause ${fam.length} rows, ${fam.length - bad.length} two spans`)   // eslint-disable-line no-console
    expect(bad).toEqual([])
  })
  it('a place word names a chart only with the board (live): "the left one weekly and the right one monthly" is two clauses then', () => {
    const live = [{ ref: 'c0', label: 'Chart (NVDA)', symbol: 'NVDA', position: 'left' }, { ref: 'c1', label: 'Chart (AMD)', symbol: 'AMD', position: 'right' }]
    expect(parts('make the left one weekly and the right one monthly', { live })).toEqual(['make the left one weekly', 'the right one monthly'])
  })
  it('(c) T3 ARMED: a one-clause coordination that writes two charts never cards (0 false T3)', () => {
    const live = [{ ref: 'c0', label: 'Chart (NVDA)', symbol: 'NVDA', position: 'left' }, { ref: 'c1', label: 'Chart (AMD)', symbol: 'AMD', position: 'right' }]
    const writtenOf = (ops) => new Set(ops.map(o => o.target).filter(t => live.some(c => c.ref === t)))
    const two = [{ action: 'chart.setTimeframe', target: 'c0', args: { timeframe: 'D' } }, { action: 'chart.setTimeframe', target: 'c1', args: { timeframe: 'D' } }]
    const rows = [...AUD2_ONE, ...oneClauseFamily().map(r => r.text)]
    const carded = rows.filter((m) => {
      const whole = [{ id: 's1', span: { start: 0, end: m.length }, spanSource: 'whole', ops: two }]
      const r = checkSteps(whole, { message: m, live, disposition: 'apply', labelOf: (x) => x }, { writtenOf, enforceT3: true })
      return r.hits.T3 != null
    })
    expect(carded).toEqual([])
  })
})
