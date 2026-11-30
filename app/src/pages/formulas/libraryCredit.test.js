// G12: a library entry's credit, remix chain and "verified" line. Verified is only what G10's real `proofOf`
// MEASURED as a pass; a repainting indicator is verified as nothing.
import { describe, it, expect } from 'vitest'
import { proofOf, VERDICT } from '../../components/chart/engine/proofBadges'
import { creditLine, remixLine, verifiedOf, verifiedLine } from './libraryCredit'

const close = { type: 'series', name: 'close' }
const num = (value) => ({ type: 'num', value })
let n = 0
const astDef = (tree) => ({ id: `g12-${(n += 1)}`, compute: { kind: 'ast', fn: 'h', ast: tree, trees: { v: tree } },
  plots: [{ key: 'v', label: 'Line' }], inputs: [], meta: { name: 'Fixture' } })
const CLEAN = astDef({ type: 'call', name: 'sma', args: [close, num(20)] })
const REPAINTS = astDef({ type: 'call', name: 'pivothigh', args: [{ type: 'series', name: 'high' }, num(5), num(5)] })

describe('G12 credit and remix lines', () => {
  it('the owner\'s own line, or unnamed', () => {
    expect(creditLine({ credit: 'Pat Trader' })).toBe('By Pat Trader')
    expect(creditLine({ credit: null })).toBe('Published unnamed by its author')
    expect(creditLine({ credit: '   ' })).toBe('Published unnamed by its author')
  })

  it('a chain names a listed source and its credit; an unlisted one is never named', () => {
    expect(remixLine({ remixed_from: [] })).toBeNull()
    expect(remixLine({})).toBeNull()
    expect(remixLine({ remixed_from: [{ listed: true, name: 'Base', credit: 'Pat' }] }))
      .toBe('Remixed from Base by Pat.')
    expect(remixLine({ remixed_from: [{ listed: true, name: 'Faster', credit: null }, { listed: false, name: 'Leaked', credit: 'X' }] }))
      .toBe("Remixed from Faster (published unnamed), itself remixed from a member's indicator that is not in the library.")
  })
})

describe('G12 verified is only what was measured', () => {
  it('a clean formula: non-repainting and point-in-time pass; the TradingView match is named as not verified', () => {
    const p = proofOf(CLEAN)
    expect(verifiedOf(p).passed).toEqual(['non-repainting', 'point-in-time'])
    expect(verifiedLine(p)).toBe('Verified, as measured: non-repainting, point-in-time. Not verified: not matched against TradingView.')
  })

  it('a repainting formula is verified as nothing', () => {
    const p = proofOf(REPAINTS)
    expect(verifiedOf(p).passed).toEqual([])
    expect(verifiedLine(p)).toMatch(/^Nothing on this indicator is verified yet\. Not verified: .*it repaints/)
  })

  it('a served TradingView match is the only way that claim appears', () => {
    const p = { verdict: { kind: VERDICT.MATCHES_TV }, pointInTime: { state: 'not-checked' }, repaint: { mode: 'not-checked' } }
    expect(verifiedOf(p)).toEqual({ passed: ['matches TradingView on a graded capture'], open: ['repainting not checked', 'point-in-time not checked'] })
    expect(verifiedLine(null)).toMatch(/^Nothing on this indicator is verified yet/)
  })
})
