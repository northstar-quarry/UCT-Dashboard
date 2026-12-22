// Phone symbol search: instant local matches and how the server's answer joins them (top-tier audit #9).
import { describe, it, expect, beforeEach } from 'vitest'
import { localMatches, mergeResults, rememberNames, knownName, __resetNamesForTests } from './searchLocal'

beforeEach(() => __resetNamesForTests())

const POP = [{ ticker: 'AAPL', name: 'Apple Inc.' }, { ticker: 'AMD', name: 'Advanced Micro Devices' }, { ticker: 'NVDA', name: 'NVIDIA Corp.' }]

describe('localMatches', () => {
  it('the exact symbol first, then prefixes: recents, then the member\'s lists, then Popular', () => {
    const rows = localMatches('am', { recents: ['AMZN'], held: ['AMDL', 'AMAT', 'AMD'], popular: POP })
    expect(rows.map((r) => r.ticker)).toEqual(['AMZN', 'AMAT', 'AMD', 'AMDL'])
    expect(localMatches('amd', { recents: ['AMDL'], held: ['AMD'] }).map((r) => r.ticker)).toEqual(['AMD', 'AMDL'])
    expect(rows.find((r) => r.ticker === 'AMZN').local).toBe('recent')
    expect(rows.find((r) => r.ticker === 'AMAT').local).toBe('list')
  })
  it('a company name word matches from two letters on; one letter matches tickers only', () => {
    expect(localMatches('mi', { popular: POP }).map((r) => r.ticker)).toEqual(['AMD'])
    expect(localMatches('m', { popular: POP })).toEqual([])
  })
  it('nothing for an empty query; theme indexes and economic series are never local rows', () => {
    expect(localMatches('', { recents: ['AAPL'] })).toEqual([])
    expect(localMatches('$', { recents: ['$IDX:AI'], held: ['ECON:CPI'] })).toEqual([])
  })
  it('a local row carries a name the session has seen', () => {
    rememberNames([{ ticker: 'amat', name: 'Applied Materials' }])
    expect(knownName('AMAT')).toBe('Applied Materials')
    expect(localMatches('ama', { held: ['AMAT'] })[0].name).toBe('Applied Materials')
  })
})

describe('mergeResults', () => {
  const local = [{ ticker: 'AMZN', name: null, local: 'recent' }, { ticker: 'AMAT', name: null, local: 'list' }]
  it('before the server answers: the local rows', () => {
    expect(mergeResults('AM', local, []).map((r) => r.ticker)).toEqual(['AMZN', 'AMAT'])
  })
  it('the server joins UNDER the rows already shown, and lends them its fields', () => {
    const server = [{ ticker: 'AMC', name: 'AMC Ent.' }, { ticker: 'AMAT', name: 'Applied Materials', exchange: 'NASDAQ' }]
    const out = mergeResults('AM', local, server)
    expect(out.map((r) => r.ticker)).toEqual(['AMZN', 'AMAT', 'AMC'])
    expect(out[1]).toMatchObject({ name: 'Applied Materials', exchange: 'NASDAQ', local: 'list' })
  })
  it('the exact symbol leads, whoever has it', () => {
    const out = mergeResults('AMD', local, [{ ticker: 'AMDL' }, { ticker: 'AMD', name: 'Advanced Micro Devices' }])
    expect(out[0]).toMatchObject({ ticker: 'AMD', name: 'Advanced Micro Devices' })
  })
  it('a matcher, when given, drops a server row answering an earlier keystroke', () => {
    const out = mergeResults('NV', [], [{ ticker: 'NFLX', name: 'Netflix' }, { ticker: 'NVDA', name: 'NVIDIA' }],
      (r, q) => r.ticker.startsWith(q))
    expect(out.map((r) => r.ticker)).toEqual(['NVDA'])
  })
})
