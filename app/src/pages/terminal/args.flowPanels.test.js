// C8 (2026-11-28): GEX and DP are board panels, LIVE stays a door. Rails:
//   * args.js's copies of the two word maps equal their owners, word for word;
//   * the registry: GEX and DP are panels (ticker and market), each market variant names its page
//     as `full`; LIVE is still the Live Flow door, with its reason (no shared tape stream yet);
//   * the command line reads a window word as an argument, never as a ticker; a pick writes back
//     the same command; no word is a real ticker;
//   * the pure models: every route shape and error sentence becomes a state, never "zero".
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ARG_KINDS, DP_VIEW_WORDS, GEX_BASIS_WORDS, GEX_DTE_WORDS, applyArgs } from './args'
import { BY_CODE } from './functions'
import parseCommand from './parseCommand'
import { writeBackCommand } from './panels/commandWriteBack'
import {
  GEX_BASES, GEX_BASIS_ARG_WORDS, GEX_DTES, GEX_DTE_ARG_WORDS, flowCoverage, flowCoverageWords, gexCommandArgs, gexErrorState, gexRead, gexUrl,
  parseGexBasis, parseGexDte,
} from './panels/gexModel'
import { DP_VIEWS, DP_VIEW_ARG_WORDS, dpCommandArgs, dpMarketUrl, marketRead, mdyToIso, parseDpView, printsRead, zonesRead } from './panels/darkPoolModel'
import { shareDecision } from './share/shareRule'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const universe = new Set(JSON.parse(fs.readFileSync(path.join(HERE, '../../../../api/data/cap_universe.json'), 'utf8'))
  .map((x) => (typeof x === 'string' ? x : x.ticker || x.symbol)))

describe('the copies match the panels that own the words', () => {
  it('GEX window words', () => {
    expect(GEX_DTE_WORDS).toEqual(GEX_DTE_ARG_WORDS)
    for (const [w, v] of Object.entries(GEX_DTE_ARG_WORDS)) {
      expect(ARG_KINDS.gexDte.parse(w.toLowerCase()), w).toBe(v)
      expect(parseGexDte(w), w).toBe(v)
    }
    for (const [key, d] of Object.entries(GEX_DTES)) if (d.token) expect(ARG_KINDS.gexDte.parse(d.token), key).toBe(key)
    for (const no of ['NVDA', 'toString', '', 'ALL']) expect(ARG_KINDS.gexDte.parse(no), no).toBeNull()
  })

  it('GEX basis words (polish pass 3)', () => {
    expect(GEX_BASIS_WORDS).toEqual(GEX_BASIS_ARG_WORDS)
    for (const [w, v] of Object.entries(GEX_BASIS_ARG_WORDS)) {
      expect(ARG_KINDS.gexBasis.parse(w.toLowerCase()), w).toBe(v)
      expect(parseGexBasis(w), w).toBe(v)
    }
    for (const [key, b] of Object.entries(GEX_BASES)) if (b.token) expect(ARG_KINDS.gexBasis.parse(b.token), key).toBe(key)
    for (const no of ['NVDA', 'toString', '', 'FLOW', '0DTE']) expect(ARG_KINDS.gexBasis.parse(no), no).toBeNull()
  })

  it('DP view words', () => {
    expect(DP_VIEW_WORDS).toEqual(DP_VIEW_ARG_WORDS)
    for (const [w, v] of Object.entries(DP_VIEW_ARG_WORDS)) {
      expect(ARG_KINDS.dpView.parse(w), w).toBe(v)
      expect(parseDpView(w), w).toBe(v)
    }
    for (const [key, d] of Object.entries(DP_VIEWS)) if (d.token) expect(ARG_KINDS.dpView.parse(d.token), key).toBe(key)
    for (const no of ['NVDA', 'constructor', '', 'NOW']) expect(ARG_KINDS.dpView.parse(no), no).toBeNull()
  })

  it('no argument word is a real ticker (ALL and NOW are, so they are not words here)', () => {
    expect(universe.size).toBeGreaterThan(1000)
    expect(universe.has('ALL') && universe.has('NOW')).toBe(true)       // the control: the read works
    const clash = [...Object.keys(GEX_DTE_ARG_WORDS), ...Object.keys(GEX_BASIS_ARG_WORDS), ...Object.keys(DP_VIEW_ARG_WORDS)].filter((w) => universe.has(w))
    expect(clash).toEqual([])
  })
})

describe('the registry', () => {
  it('GEX and DP are panels with a full page; LIVE is still a door, and says why', () => {
    const gexArgs = [{ kind: 'gexDte', prop: 'dte' }, { kind: 'gexBasis', prop: 'basis' }]
    expect(BY_CODE.GEX.ticker).toEqual({ panel: 'Gex', args: gexArgs })
    expect(BY_CODE.GEX.market).toEqual({ panel: 'Gex', full: '/options-flow?view=gex', args: gexArgs })
    expect(BY_CODE.DP.ticker).toEqual({ panel: 'DarkPool' })
    expect(BY_CODE.DP.market).toEqual({ panel: 'DarkPool', full: '/dark-pool', args: [{ kind: 'dpView', prop: 'view' }] })
    expect(BY_CODE.LIVE.market).toMatchObject({ door: '/live-massive', leavesTerminal: true })
    expect(BY_CODE.LIVE.market.why).toMatch(/stream/)
  })

  it('neither panel offers Share: GEX is derived, DP is vendor data (licensing register)', () => {
    expect(shareDecision(BY_CODE.GEX, BY_CODE.GEX.ticker)).toMatchObject({ offered: false, cls: 'derived' })
    expect(shareDecision(BY_CODE.DP, BY_CODE.DP.market)).toMatchObject({ offered: false, cls: 'vendor' })
  })
})

describe('the command line', () => {
  it('a window word after the code is an argument, never a ticker', () => {
    expect(parseCommand('GEX 0DTE')).toMatchObject({ ok: true, code: 'GEX', sym: null, args: ['0DTE'] })
    expect(parseCommand('nvda gex week')).toMatchObject({ ok: true, code: 'GEX', sym: 'NVDA', args: ['WEEK'] })
    expect(parseCommand('DP TODAY')).toMatchObject({ ok: true, code: 'DP', sym: null, args: ['TODAY'] })
    expect(parseCommand('DP 5D')).toMatchObject({ ok: true, code: 'DP', sym: null, args: ['5D'] })
    expect(parseCommand('DP TSLA')).toMatchObject({ ok: true, code: 'DP', sym: 'TSLA' })
    expect(parseCommand('GEX ALL')).toMatchObject({ ok: true, code: 'GEX', sym: 'ALL' })     // Allstate, not a window
  })

  it('applies the word to the prop the panel reads, says what it did not take, and writes back the same command', () => {
    expect(applyArgs(BY_CODE.GEX.ticker, ['0DTE']).props).toEqual({ dte: '0dte' })
    expect(applyArgs(BY_CODE.GEX.market, ['banana']).ignored).toEqual(['banana'])
    expect(applyArgs(BY_CODE.DP.market, ['TODAY']).props).toEqual({ view: 'today' })
    expect(applyArgs(BY_CODE.DP.ticker, ['TODAY']).ignored).toEqual(['TODAY'])
    for (const key of Object.keys(GEX_DTES)) {
      const t = gexCommandArgs({ dte: key })
      expect(applyArgs(BY_CODE.GEX.ticker, t).props).toEqual(key === 'all' ? {} : { dte: key })
      expect(writeBackCommand('GEX', t, 'nvda')).toBe(['NVDA', 'GEX', ...t].join(' '))
    }
    // The basis (polish pass 3): either order, with or without a window; naive writes nothing back.
    expect(applyArgs(BY_CODE.GEX.ticker, ['AWARE']).props).toEqual({ basis: 'aware' })
    expect(applyArgs(BY_CODE.GEX.ticker, ['AWARE', 'WEEK']).props).toEqual({ dte: 'week', basis: 'aware' })
    expect(applyArgs(BY_CODE.GEX.market, ['0DTE', 'NAIVE']).props).toEqual({ dte: '0dte', basis: 'naive' })
    for (const basis of Object.keys(GEX_BASES)) {
      const t = gexCommandArgs({ dte: 'week', basis })
      expect(t).toEqual(basis === 'aware' ? ['WEEK', 'AWARE'] : ['WEEK'])
      expect(applyArgs(BY_CODE.GEX.ticker, t).props).toEqual(basis === 'aware' ? { dte: 'week', basis } : { dte: 'week' })
      expect(writeBackCommand('GEX', t, 'nvda')).toBe(['NVDA', 'GEX', ...t].join(' '))
    }
    expect(parseCommand('nvda gex aware')).toMatchObject({ ok: true, code: 'GEX', sym: 'NVDA', args: ['AWARE'] })
    for (const key of Object.keys(DP_VIEWS)) {
      const t = dpCommandArgs({ view: key })
      expect(applyArgs(BY_CODE.DP.market, t).props).toEqual(key === 'last' ? {} : { view: key })
    }
  })
})

describe('gexModel', () => {
  it('names each error sentence the route sends', () => {
    expect(gexErrorState('MASSIVE_API_KEY not set')).toBe('off')
    expect(gexErrorState('No spot price for ZZA')).toBe('no-price')
    expect(gexErrorState('No options data with greeks for ZZA')).toBe('no-options')
    expect(gexErrorState('GEX not computable for ZZA: 3 contracts came back without gamma or open interest')).toBe('uncomputable')
    expect(gexErrorState('Massive API error: 429')).toBe('error')
  })

  it('a body that is not the route\'s shape is failed, never an empty ladder', () => {
    for (const b of [null, [], 'x', { spot: 100 }, { strikes: [] }]) expect(gexRead(b).state).toBe('failed')
    const v = gexRead({ spot: 100, strikes: [{ strike: 100, gex: null }, { strike: 101, gex: 5 }] })
    expect(v.rows.map((r) => r.strike)).toEqual([101])            // a strike with no number is not a 0 row
  })

  it('the URL is the page\'s own; naive unless the trade-aware basis is asked for', () => {
    expect(gexUrl('spy')).toBe('/api/gex/data?ticker=SPY&dte=all&adjusted=false')
    expect(gexUrl('SPY', 'bogus')).toBe('/api/gex/data?ticker=SPY&dte=all&adjusted=false')
    expect(gexUrl('SPY', 'week', 'aware')).toBe('/api/gex/data?ticker=SPY&dte=week&adjusted=true')
    expect(gexUrl('SPY', 'week', 'bogus')).toBe('/api/gex/data?ticker=SPY&dte=week&adjusted=false')
  })

  it('the basis is the server\'s echo; trade-aware says how far the flow reached, never silently naive', () => {
    const base = { spot: 100, strikes: [{ strike: 100, gex: 5 }] }
    expect(gexRead(base)).toMatchObject({ basis: 'naive', flow: null })
    expect(gexRead({ ...base, adjusted: false }).basis).toBe('naive')
    const none = gexRead({ ...base, adjusted: true, contractsWithDp: 0, contractsWithoutDp: 40, attributionDays: 0, avgConfidence: 0 })
    expect(none.basis).toBe('aware')
    expect(none.flow).toMatchObject({ withDp: 0, total: 40, level: 'none' })
    expect(flowCoverageWords(none.flow, 'QQZA')).toMatch(/these are the naive numbers/)
    // days but no contract matched: still none; contracts but no day: none too (the page's own line)
    expect(flowCoverage({ contractsWithDp: 0, contractsWithoutDp: 10, attributionDays: 5 }).level).toBe('none')
    expect(flowCoverage({ contractsWithDp: 4, contractsWithoutDp: 6, attributionDays: 0 }).level).toBe('none')
    const low = flowCoverage({ contractsWithDp: 2, contractsWithoutDp: 8, attributionDays: 3, avgConfidence: 0.41 })
    expect(low).toMatchObject({ level: 'low', coverage: 0.2, confidence: 0.41, days: 3 })
    expect(flowCoverageWords(low, 'QQZA')).toBe('Only 20% of contracts (2 of 10) carry a flow estimate, at 41% average confidence, from 3 days of flow attribution. The rest are counted the naive way, so these levels are mostly naive; treat the flip as tentative.')
    const ok = flowCoverage({ contractsWithDp: 3, contractsWithoutDp: 7, attributionDays: 1 })
    expect(ok.level).toBe('ok')   // exactly 30% is not low (the page: cov < 0.30)
    expect(flowCoverageWords(ok, 'QQZA')).toBe('30% of contracts (3 of 10) carry a flow estimate, from 1 day of flow attribution. The rest are counted the naive way.')
    expect(flowCoverageWords(null)).toBeNull()
  })
})

describe('darkPoolModel', () => {
  it('the store\'s dates, and only real ones', () => {
    expect(mdyToIso('11/26/2026')).toBe('2026-11-26')
    expect(mdyToIso('2/30/2026')).toBeNull()
    expect(mdyToIso('nope')).toBeNull()
  })

  it('each route\'s wrong shape is failed; computing is computing', () => {
    expect(printsRead({}).state).toBe('failed')
    expect(zonesRead({ zones: 'x' }).state).toBe('failed')
    expect(marketRead({ status: 'computing' }).state).toBe('computing')
    expect(marketRead({ allItems: [] }, 'today').state).toBe('failed')   // today's answer wraps the payload
    expect(marketRead({ payload: { allItems: [] } }, 'today').state).toBe('ok')
  })

  it('a row with no total is not a row, and a zero market cap is never carried', () => {
    const v = marketRead({ allItems: [{ t: 'ZZA', n: 0 }, { t: 'ZZB', n: 5, mktcap: 0 }] })
    expect(v.rows.map((r) => r.sym)).toEqual(['ZZB'])
    expect(v.rows[0]).not.toHaveProperty('mktcap')
  })

  it('the market URLs', () => {
    expect(dpMarketUrl('last')).toBe('/api/darkpool/aggregated?days=1')
    expect(dpMarketUrl('week')).toBe('/api/darkpool/aggregated?days=5')
    expect(dpMarketUrl('today')).toBe('/api/darkpool/today')
  })
})
