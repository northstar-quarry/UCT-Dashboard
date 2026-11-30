// G10 (pillar 5) — the three proofs, on hand-built fixtures: one per verdict, one per repaint label (a definition
// that DOES repaint, by reading a forming higher-timeframe bar, among them), and a plain formula with no data read
// labelled point-in-time. Mutation-proved by ci/mutants/g10-proof-badges.json.
import { describe, it, expect } from 'vitest'
import { proofOf, pineIdentityOf, VERDICT, PIT, NOT_CHECKED } from './proofBadges'
import { runtimeRepaintOf } from './runtime/runtimeRepaint'
import { getDefinition } from './nativeRegistry'

const close = { type: 'series', name: 'close' }
const num = (value) => ({ type: 'num', value })
const sma = (src, n) => ({ type: 'call', name: 'sma', args: [src, num(n)] })

let n = 0
const astDef = (tree, extra = {}) => ({
  id: `g10-fixture-${(n += 1)}`,
  compute: { kind: 'ast', fn: 'h', ast: tree, trees: { v: tree } },
  plots: [{ key: 'v', label: 'Value' }],
  inputs: [],
  meta: { name: 'Fixture', ...extra },
})

const runtimeDef = (source) => {
  const r = runtimeRepaintOf(source)
  return {
    id: `g10-rt-${(n += 1)}`,
    compute: { kind: 'runtime', source },
    plots: [{ key: 'p', label: 'Plot', forward: r.forward }],
    inputs: [],
    meta: { name: 'Runtime fixture', recurrenceOrigin: 'pine' },
  }
}

describe('G10 repaint label — computed by the linter, never claimed', () => {
  it('a plain formula is non-repainting AND point-in-time (no data read)', () => {
    const p = proofOf(astDef(sma(close, 20)))
    expect(p.repaint.mode).toBe('non-repainting')
    expect(p.pointInTime.state).toBe(PIT.YES)
    expect(p.verdict.kind).toBe(VERDICT.COMPUTED)
    expect(p.verdict.families).toEqual(['price bars of the chart symbol'])
  })

  it('⛔ a definition that reads a FORMING weekly bar repaints, and is NOT point-in-time', () => {
    const p = proofOf(astDef({ type: 'tf_live', value: 'W', args: [close] }))
    expect(p.repaint.mode).toBe('preview-repaints')
    expect(p.repaint.plots.map((x) => x.label)).toEqual(['Value'])
    expect(p.pointInTime.state).toBe(PIT.NO)
    expect(p.pointInTime.why).toContain('not public')
  })

  it('a closed weekly read is clean and point-in-time', () => {
    const p = proofOf(astDef({ type: 'tf', value: 'W', args: [close] }))
    expect(p.repaint.mode).toBe('non-repainting')
    expect(p.pointInTime.state).toBe(PIT.YES)
  })

  it('a pivot that confirms five bars later preview-repaints', () => {
    const tree = { type: 'call', name: 'pivothigh', args: [{ type: 'series', name: 'high' }, num(5), num(5)] }
    const p = proofOf(astDef(tree))
    expect(p.repaint.mode).toBe('preview-repaints')
    expect(p.repaint.plots[0].forward).toBe(5)
  })

  it('a runtime script reading another timeframe through request.security REPAINTS', () => {
    const p = proofOf(runtimeDef('//@version=5\nindicator("x")\nplot(request.security(syminfo.tickerid, "W", close))\n'))
    expect(p.repaint.mode).toBe('repaints')
    expect(p.pointInTime.state).toBe(PIT.NO)
  })

  it('a runtime script reading only its own bars is non-repainting and point-in-time', () => {
    const p = proofOf(runtimeDef('//@version=5\nindicator("x")\nplot(ta.sma(close, 20))\n'))
    expect(p.repaint.mode).toBe('non-repainting')
    expect(p.pointInTime.state).toBe(PIT.YES)
  })

  it('⛔ a tree the linter cannot bound reads "Not checked", never Non-repainting and never Repaints', () => {
    const p = proofOf(astDef({ type: 'call', name: 'no_such_function_g10', args: [] }))
    expect(p.repaint.mode).toBe(NOT_CHECKED)
    expect(p.repaint.text).toBe('Not checked')
    expect(p.pointInTime.state).toBe(PIT.NOT_CHECKED)
  })

  it('⛔ a hand-written native is "Not checked" whatever its meta.repaint claims', () => {
    const def = { id: 'g10-native', compute: { kind: 'native', fn: 'rsi' }, plots: [{ key: 'rsi', label: 'RSI' }],
      inputs: [], meta: { repaint: 'non-repainting' } }
    const p = proofOf(def)
    expect(p.repaint.mode).toBe(NOT_CHECKED)
    expect(p.pointInTime.state).toBe(PIT.NOT_CHECKED)
  })

  it('a native with one undecided plot and one measured clean plot is still Not checked', () => {
    const def = { id: 'g10-mixed', compute: { kind: 'native', fn: 'x' },
      plots: [{ key: 'a', label: 'A', forward: 0 }, { key: 'b', label: 'B' }], inputs: [], meta: {} }
    expect(proofOf(def).repaint.mode).toBe(NOT_CHECKED)
  })

  it('the shipped ichimoku names Chikou as preview-repainting (its declared window), not the other plots', () => {
    const p = proofOf(getDefinition('ichimoku'))
    expect(p.repaint.mode).toBe('preview-repaints')
    expect(p.repaint.plots.map((x) => x.plotKey)).toEqual(['chikou'])
    expect(p.pointInTime.state).toBe(PIT.NO)
  })
})

describe('G10 point in time — data reads and snapshots', () => {
  it('a snapshot scalar is NOT point-in-time (today\'s value on every past bar)', () => {
    const p = proofOf(astDef({ type: 'op', name: '>', args: [{ type: 'series', name: 'adr_pct' }, num(4)] }))
    expect(p.repaint.mode).toBe('non-repainting')
    expect(p.pointInTime.state).toBe(PIT.NO)
    expect(p.verdict.families.join(' ')).toContain('screener snapshot')
  })

  it('another symbol\'s price bar is point-in-time and named as a family', () => {
    const p = proofOf(astDef({ type: 'sym', value: 'SPY', args: [close] }))
    expect(p.pointInTime.state).toBe(PIT.YES)
    expect(p.verdict.families).toContain('price bars of SPY')
  })
})

describe('G10 verdict — one of three, each with its source', () => {
  const source = '//@version=5\nindicator("x")\nplot(ta.sma(close, 20))\n'
  const capture = { id: 'x-rddt-1d-2026-11-28', symbol: 'NYSE:RDDT', timeframe: '1D', verdict: 'MATCH', engine: 98 }

  it('matches TradingView ONLY with a served fresh capture for this script', () => {
    const def = runtimeDef(source)
    expect(pineIdentityOf(def).lane).toBe('runtime-on')
    const p = proofOf(def, { tv: { state: 'match', engine: 98, captures: [capture] } })
    expect(p.verdict.kind).toBe(VERDICT.MATCHES_TV)
    expect(p.verdict.detail).toContain('x-rddt-1d-2026-11-28')
  })

  it('⛔ a stale capture is computed-from-UCT, naming the engine it was graded at and what would settle it', () => {
    const p = proofOf(runtimeDef(source), { tv: { state: 'stale', engine: 98, captures: [{ ...capture, engine: 54 }] } })
    expect(p.verdict.kind).toBe(VERDICT.COMPUTED)
    expect(p.verdict.tv).toContain('engine 54')
    expect(p.verdict.tv).toContain('regrade')
  })

  it('⛔ a match claimed for a definition with no script identity is not a match', () => {
    const p = proofOf(astDef(sma(close, 20)), { tv: { state: 'match', engine: 98, captures: [capture] } })
    expect(p.verdict.kind).toBe(VERDICT.COMPUTED)
  })

  it('a Pine translation that carries no hash says why it cannot be checked', () => {
    const p = proofOf(astDef(sma(close, 20), { recurrenceOrigin: 'pine' }))
    expect(p.verdict.kind).toBe(VERDICT.COMPUTED)
    expect(p.verdict.tv).toContain('hash')
  })

  it('not yet names the blocker the caller owns', () => {
    const p = proofOf(astDef(sma(close, 20)), { blocked: 'Strategy orders and backtests do not run here yet.' })
    expect(p.verdict.kind).toBe(VERDICT.NOT_YET)
    expect(p.verdict.unblock).toContain('Strategy orders')
  })

  it('the chart\'s own data notes are the history line when handed in', () => {
    const p = proofOf(astDef(sma(close, 20)), { servedHistory: ['SPY: its history here begins 1993-01-29.'] })
    expect(p.verdict.history).toEqual(['SPY: its history here begins 1993-01-29.'])
  })

  it('no definition is not yet, never a claim', () => {
    expect(proofOf(null).verdict.kind).toBe(VERDICT.NOT_YET)
    expect(proofOf(null).repaint.mode).toBe(NOT_CHECKED)
  })
})
