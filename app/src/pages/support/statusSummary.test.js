// The status pill's words are made from the list the server sends (statusSummary.js): any list, any length, and
// never a stronger claim than the list can carry. Every part name here is made up for the test.
import { describe, it, expect } from 'vitest'
import { listedParts, partWorks, statusSummary, statusTone } from './statusSummary'

const ok = (name) => ({ name, status: 'operational', detail: null })
const slow = (name, detail = null) => ({ name, status: 'degraded', detail })
const out = (name, detail = null) => ({ name, status: 'outage', detail })
const board = (components, status = 'operational', more = {}) => ({ status, components, ...more })

describe('everything listed is working', () => {
  it.each([
    [['Charts'], 'No problems with charts'],
    [['Charts', 'Alerts'], 'No problems with charts or alerts'],
    [['Charts', 'Alerts', 'Sign in'], 'No problems with charts, alerts or sign in'],
    [['UCT 20', 'Chart bars'], 'No problems with UCT 20 or chart bars'],
    [['A', 'B', 'C', 'D'], 'No problems in the 4 parts we check'],
    [['A', 'B', 'C', 'D', 'E', 'F', 'G'], 'No problems in the 7 parts we check'],
  ])('%j: %s', (names, line) => {
    expect(statusSummary(board(names.map(ok)))).toEqual({ line, tone: 'good' })
  })

  it('says nothing about a part that is not on the list, whatever the server’s own label claims', () => {
    const said = statusSummary(board([ok('Charts')], 'operational', { label: 'All systems operational' }))
    expect(said.line).toBe('No problems with charts')
    expect(said.line).not.toMatch(/all|system|everything/i)
  })
})

describe('something listed is not working', () => {
  it.each([
    [[ok('Charts'), slow('Alerts')], 'Trouble with alerts', 'warn'],
    [[slow('Charts'), out('Alerts')], 'Trouble with charts and alerts', 'bad'],
    [[out('Charts'), ok('Alerts')], 'Trouble with charts', 'bad'],
    [[slow('A'), slow('B'), slow('C'), ok('D')], 'Trouble with 3 parts of the service', 'warn'],
  ])('%#: %s (%s)', (components, line, tone) => {
    expect(statusSummary(board(components, 'degraded'))).toEqual({ line, tone })
  })

  it('the list decides, not the overall word: a part that is down is said even when the overall word is fine', () => {
    expect(statusSummary(board([ok('Charts'), slow('Alerts')], 'operational'))).toEqual({ line: 'Trouble with alerts', tone: 'warn' })
  })

  it('a status word this page has never seen is not read as working', () => {
    expect(statusSummary(board([{ name: 'Charts', status: 'maintenance' }]))).toEqual({ line: 'Trouble with charts', tone: 'bad' })
    expect(statusSummary(board([{ name: 'Charts' }]))).toEqual({ line: 'Trouble with charts', tone: 'bad' })
  })
})

describe('a list that says little', () => {
  it('nothing listed and nothing wrong: the pill has nothing it can vouch for', () => {
    expect(statusSummary(board([]))).toBeNull()
    expect(statusSummary({ status: 'operational' })).toBeNull()
    expect(statusSummary({})).toBeNull()
    expect(statusSummary(null)).toBeNull()
    expect(statusSummary('operational')).toBeNull()
  })

  it('nothing listed, but the server says something is wrong: one plain line, no part named', () => {
    expect(statusSummary(board([], 'degraded'))).toEqual({ line: 'We are looking into a problem', tone: 'warn' })
    expect(statusSummary(board([], 'outage'))).toEqual({ line: 'We are looking into a problem', tone: 'bad' })
  })

  it('every listed part works but the overall word disagrees: the line does not claim all is well', () => {
    expect(statusSummary(board([ok('Charts')], 'degraded'))).toEqual({ line: 'We are looking into a problem', tone: 'warn' })
  })

  it('entries that are not parts are left out, and a list that is not a list is no list', () => {
    const parts = listedParts(board([null, 'Charts', { status: 'operational' }, { name: '  ' }, { name: ' Alerts ', status: 'operational', detail: ' Fine ' }, { name: 'Sign in', status: 3, detail: 9 }]))
    expect(parts).toEqual([{ name: 'Alerts', status: 'operational', detail: 'Fine' }, { name: 'Sign in', status: '', detail: '' }])
    expect(listedParts({ components: 'Charts' })).toEqual([])
    expect(listedParts(undefined)).toEqual([])
  })
})

describe('the small readers', () => {
  it('partWorks and statusTone', () => {
    expect(partWorks({ status: 'operational' })).toBe(true)
    expect(partWorks({ status: 'degraded' })).toBe(false)
    expect(partWorks({ status: '' })).toBe(false)
    expect(['operational', 'degraded', 'outage', 'anything'].map(statusTone)).toEqual(['good', 'warn', 'bad', 'bad'])
  })
})
