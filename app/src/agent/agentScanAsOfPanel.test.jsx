// SC-8 through the REAL panel (capability-regression harness): a saved screen as of a past session, answered and as a
// producer. Universe T01..T18 (adr_pct 2+i): Momentum Scan (ADR > 5%) → T05..T18. The harness's past-day route
// (POST /api/screener/asof) screens the fixture universe on the requested day (a weekend day → the Friday before,
// market_closed) and also returns forward-return fields, which must never reach the panel. Date pinned to
// Fri 2026-12-04 12:00 ET. No market values.
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { replay } from './qa/capabilityRegression/testing/run'

beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true }); vi.setSystemTime(new Date('2026-12-04T17:00:00Z')) })
afterAll(() => { vi.useRealTimers() })

const SCREENS = [
  { id: 7, name: 'Momentum Scan', spec: { filters: [{ key: 'adr_pct', op: 'gt', min: 5 }] } },
  { id: 9, name: 'RS Leaders', spec: { filters: [{ key: 'rs_rank', op: 'gte', min: 90 }] } },
]
const seed = { screens: SCREENS }
const RUN = (date, extra = {}) => ({ action: 'screener.runSaved', target: '$screener', args: { screen: '7', show: null, as: null, date, ...extra } })
const CHARTS = (top) => ({ action: 'widget.addCharts', target: '$workspace', args: { symbols: { from: 's1', top }, timeframe: null, chart_type: null, exact: null } })
const TODAY_READS = ['^POST /api/screener/scan', 'screen\\.run']
const table = () => ({
  head: [...document.querySelectorAll('[data-testid="agent-transcript"] table thead th')].map(th => th.textContent),
  first: [...document.querySelectorAll('[data-testid="agent-transcript"] table tbody tr')].map(tr => [...tr.querySelectorAll('td')].map(td => td.textContent))[0],
})

describe('answered: that session\'s matches, said AS OF it', () => {
  it('"what did my momentum scan show on nov 20": the session, the count, "not today\'s", and a Symbol + that day\'s close table', async () => {
    await replay({ board: 'SCAN', seed, steps: [{
      say: 'what did my momentum scan show on nov 20', model: { ops: [RUN('nov 20')] },
      expect: { unchanged: true, says: ['“Momentum Scan” as of the close of Fri, Nov 20: 14 stocks matched\\.', "These are that session's matches and closes, not today's\\.", 'Only stocks still listed today are included\\.'],
        reads: ['^POST /api/screener/asof .*"date":"2026-11-20"'], noCalls: TODAY_READS, saysNot: ['fwd', 'return'] },
    }] }, 'nov 20')
    expect(table()).toEqual({ head: ['Symbol', 'Close on Fri, Nov 20'], first: ['T05', '$30.00'] })
  }, 40000)
  it('the server\'s receipt notes: the card says where they are, and Details holds every one word for word (never the entry sentence)', async () => {
    await replay({ board: 'SCAN', seed, steps: [{
      say: 'what did my momentum scan show on nov 20', model: { ops: [RUN('nov 20')] },
      expect: { unchanged: true, says: ['How a past day is read is under Details\\.'], saysNot: ['entered at', 'later return'] },
    }] }, 'notes')
    const details = [...document.querySelectorAll('[data-testid="agent-result-details"]')].map(d => d.textContent).join(' ')
    for (const n of ["Screened values are at that day's close.", 'As the screener measured it that night.',
      "Sector, industry, theme, type, exchange, country, IPO date and company name are today's classification, not that day's.",
      'Only stocks still listed today are included.']) expect(details).toContain(n)
  }, 40000)
  it('"as of last friday": resolved on the ET calendar (Fri, Nov 27)', async () => {
    await replay({ board: 'SCAN', seed, steps: [{
      say: 'run my momentum scan as of last friday', model: { ops: [RUN('last friday')] },
      expect: { unchanged: true, says: ['as of the close of Fri, Nov 27: 14 stocks matched'], reads: ['^POST /api/screener/asof .*"date":"2026-11-27"'], noCalls: TODAY_READS },
    }] }, 'last friday')
  }, 40000)
  it('a day with no session: the session screened is said, and why', async () => {
    await replay({ board: 'SCAN', seed, steps: [{
      say: 'what did my momentum scan show on nov 22', model: { ops: [RUN('nov 22')] },
      expect: { unchanged: true, says: ['as of the close of Fri, Nov 20: 14 stocks matched\\. Sun, Nov 22 was not a trading day, so this is the session before it\\.'] },
    }] }, 'weekend')
  }, 40000)
})

describe('as a producer: that session\'s names feed the existing consumers', () => {
  it('"chart the top 4 from my momentum scan as of last friday": the card says AS OF it, nothing read before Apply', async () => {
    await replay({ board: 'SCAN', seed, steps: [{
      say: 'chart the top 4 from my momentum scan as of last friday',
      model: { disposition: 'propose', ops: [RUN('last friday', { as: 's1' }), CHARTS(4)] },
      expect: { proposal: true, unchanged: true, proposalSays: ["Run your screen “Momentum Scan” as of the close of Fri, Nov 27 — that day's matches, not today's"], noCalls: ['^POST /api/screener/'] },
      approve: true,
      afterApprove: { receipt: true, reads: ['^POST /api/screener/asof .*"date":"2026-11-27"'], noCalls: TODAY_READS, charts: { count: 5, symbols: ['NVDA', 'T05', 'T06', 'T07', 'T08'] } },
    }] }, 'producer')
  }, 40000)
})

describe('honest refusals: nothing is read', () => {
  it('"nov 20 2027" (a year given, ahead): refused before any card', async () => {
    await replay({ board: 'SCAN', seed, steps: [{
      say: 'chart the top 4 from my momentum scan as of nov 20 2027', model: { disposition: 'propose', ops: [RUN('nov 20 2027', { as: 's1' }), CHARTS(4)] },
      expect: { proposal: false, unchanged: true, says: ["Sat, Nov 20, 2027 hasn't happened yet"], noCalls: ['^POST /api/screener/'] },
    }] }, 'future')
  }, 40000)
  it('"dec 20" (no year; this year\'s is ahead): asked, with the year it would have used and the past one', async () => {
    await replay({ board: 'SCAN', seed, steps: [{
      say: 'what did my momentum scan show on dec 20', model: { ops: [RUN('dec 20')] },
      expect: { unchanged: true, says: ['“dec 20” with no year would be Sun, Dec 20, 2026, which hasn\'t happened yet\\. Did you mean Sat, Dec 20, 2025\\?'], noCalls: ['^POST /api/screener/'] },
    }] }, 'no year')
  }, 40000)
  it('a criterion the day can\'t answer is refused by its name (the server\'s refusal)', async () => {
    const refused = { state: 'done', result: { requested: '2026-11-20', session: '2026-11-20', entry_rule: 'next_session_close', notes: [], total: 0, rows: [],
      refused: [{ key: 'adr_pct', label: 'ADR %', reason: "we hold no history of it yet, so it can't be measured on a past day" }] } }
    await replay({ board: 'SCAN', seed: { ...seed, asof: { body: refused } }, steps: [{
      say: 'what did my momentum scan show on nov 20', model: { ops: [RUN('nov 20')] },
      expect: { unchanged: true, says: ["I didn't run “Momentum Scan” as of Fri, Nov 20: ADR % — we hold no history of it yet, so it can't be measured on a past day\\."], noCalls: TODAY_READS },
    }] }, 'refused criterion')
  }, 40000)
  it('a screen on a hidden rating (F-16): refused by its name, nothing read', async () => {
    await replay({ board: 'SCAN', seed, steps: [{
      say: 'what did my rs leaders scan show on nov 20', model: { ops: [RUN('nov 20', { screen: '9' })] },
      expect: { unchanged: true, says: ['RS Leaders', 'proprietary'], noCalls: ['^POST /api/screener/'] },
    }] }, 'f16')
  }, 40000)
})
