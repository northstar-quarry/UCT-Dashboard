// H1 / H2 / I1 / I3 (2026-11-29) — a member's own data series as the chart reads it: the grammar admits
// `sym('MY:NAME', close)`, the G10 badge says "Computed from your data" with where each series' history begins by
// name, and a late or failed series is marked so its bars are withheld and named. Mutation-proved by
// ci/mutants/h1-h2-i1.json.
import { describe, it, expect, beforeEach } from 'vitest'
import { parseFormula } from './ast/parse.js'
import { proofOf, VERDICT, PIT, MEMBER_DATA_LABEL } from './proofBadges'
import { resolveFormulaSymbols } from './otherSymbols'
import { SERIES_FRESHNESS } from './ast/interpret'
import { publicationScheduleOf } from './secondaryBars'
import { isMemberSeriesTicker, memberSeriesWords, setMemberSeriesCatalog, _resetMemberSeriesCatalog } from './memberSeries'

let n = 0
const formulaDef = (src) => {
  const tree = parseFormula(src).ast
  return {
    id: `h1-fixture-${(n += 1)}`,
    compute: { kind: 'ast', fn: 'h', ast: tree, trees: { v: tree } },
    plots: [{ key: 'v', label: 'Value' }],
    inputs: [],
    meta: { name: 'Fixture' },
  }
}

beforeEach(() => _resetMemberSeriesCatalog())

describe('the grammar', () => {
  it('admits a member series and keeps refusing a malformed one', () => {
    expect(parseFormula("sym('MY:VIX_TERM', close)").ast).toMatchObject({ type: 'sym', value: 'MY:VIX_TERM' })
    expect(() => parseFormula("sym('MY:1BAD', close)").ast.type).toThrow()
    expect(isMemberSeriesTicker('MY:A')).toBe(true)
    expect(isMemberSeriesTicker('MYA')).toBe(false)
  })
})

describe('the G10 badge', () => {
  it('reads "Computed from your data", names the series, and states where its history begins by name', () => {
    setMemberSeriesCatalog([{ ticker: 'MY:FLOWS', basis: 'dated', historyBegins: '2020-01-02',
      history: 'Your series MY:FLOWS begins 2020-01-02, the first dated value in your data.' }])
    const p = proofOf(formulaDef("sym('MY:FLOWS', close) - sma(sym('MY:FLOWS', close), 10)"))
    expect(p.verdict.kind).toBe(VERDICT.COMPUTED)
    expect(p.verdict.label).toBe(MEMBER_DATA_LABEL)
    expect(p.verdict.label).toBe('Computed from your data')
    expect(p.verdict.families).toContain('your data series `MY:FLOWS`')
    expect(p.verdict.history[0]).toBe('Your series MY:FLOWS begins 2020-01-02, the first dated value in your data.')
    expect(p.pointInTime.state).toBe(PIT.YES)
    expect(p.pointInTime.why).toContain('from the day UCT first recorded it, never earlier')
  })

  it('a recorded series names the day UCT first recorded it', () => {
    setMemberSeriesCatalog([{ ticker: 'MY:NOWV', basis: 'recorded', historyBegins: '2026-11-29' }])
    const p = proofOf(formulaDef("sym('MY:NOWV', close)"))
    expect(p.verdict.history[0]).toContain('begins 2026-11-29, the day UCT first recorded it')
  })

  it('control: an indicator on UCT data alone keeps "Computed from UCT data"', () => {
    const p = proofOf(formulaDef("sym('SPY', close)"))
    expect(p.verdict.label).toBe('Computed from UCT data')
    expect(p.verdict.families).toContain('price bars of SPY')
  })
})

describe('late or failed is withheld and named', () => {
  const bars = [{ t: '2026-11-10', o: 1, h: 1, l: 1, c: 1, v: 0 }]
  const fresh = { rule: 'member-series', lastUpdated: '2026-11-10', historyBegins: '2026-11-10', nextDue: '2026-11-11',
    lateFrom: '2026-11-11', historyBasis: 'recorded', failedOn: '2026-11-11', failedWhy: 'the link answered HTTP 500' }

  it('the served block keeps its basis and the failed fetch', () => {
    expect(publicationScheduleOf({ freshness: fresh })).toMatchObject({ historyBasis: 'recorded', failedOn: '2026-11-11',
      failedWhy: 'the link answered HTTP 500', lateFrom: '2026-11-11' })
  })

  it('a member series is marked with its lateFrom and the failure in the member\'s words', () => {
    const def = formulaDef("sym('MY:F', close)")
    const secondary = new Map([['MY:F', { bars, status: 'available', freshness: publicationScheduleOf({ freshness: fresh }) }]])
    const r = resolveFormulaSymbols(def, { secondary })
    const rec = r.symbols['MY:F'][SERIES_FRESHNESS]
    expect(rec.lateFrom).toBe('2026-11-11')
    expect(rec.words).toBe(memberSeriesWords('MY:F', fresh))
    expect(rec.words).toContain("UCT's fetch on 2026-11-11 failed: the link answered HTTP 500")
  })
})
