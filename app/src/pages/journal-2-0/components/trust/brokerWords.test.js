import { describe, it, expect } from 'vitest'
import { ago, broughtWords, brokerFacts, brokersState, brokerState, cadenceWords, refusedWords, syncCounts, syncWords } from './brokerWords'

const MIN = 60_000
const at = (ms) => new Date(Date.now() - ms).toISOString()
const fine = (over = {}) => ({
  brokerageName: 'Schwab', accountNumberMasked: '••1234', status: 'active', tokenState: 'ok', syncEnabled: true, lastSyncStatus: 'ok',
  lastSyncAt: at(12 * MIN), tradeCount: 42, positionCount: 1, importedActivityCount: 128, ...over,
})
const words = (over) => brokerState(fine(over)).words

describe('one broker account in plain words', () => {
  it('says when it was last up to date, in whole words', () => {
    expect(words()).toBe('Up to date, 12 minutes ago')
    expect(words({ lastSyncAt: at(61 * MIN) })).toBe('Up to date, 1 hour ago')
    expect(words({ lastSyncAt: at(5000) })).toBe('Up to date, just now')
    expect(ago(at(3 * 24 * 60 * MIN))).toBe('3 days ago')
  })
  // Until 2026-12-31 the time was the full sync's alone: "Up to date, 14 hours ago" over trades that were asked for minutes ago.
  it('says when new trades were last asked for, when that was after the sync', () => {
    expect(brokerState(fine({ lastSyncAt: at(14 * 60 * MIN), fillsCheckedAt: at(4 * MIN) }))).toEqual({ level: 0, words: 'Trades checked 4 minutes ago' })
    expect(words({ lastSyncAt: at(3 * MIN), fillsCheckedAt: at(4 * MIN) })).toBe('Up to date, 3 minutes ago')
    expect(words({ fillsCheckedAt: null })).toBe('Up to date, 12 minutes ago')        // a broker that is never asked, or has no answer
  })
  it('a look for new trades takes nothing else off the line, and is said among the facts then', () => {
    const over = { fillsCheckedAt: at(4 * MIN) }
    const facts = (a) => brokerFacts(fine({ ...over, ...a })).map((x) => x.words)
    for (const [a, said] of [
      [{ lastSyncStatus: 'error' }, 'The last sync did not work'],
      [{ lastSyncAt: at(3 * 24 * 60 * MIN) }, 'Last synced 3 days ago'],
      [{ mirror: { ok: false, checkedAt: at(12 * MIN), driftDollar: 512 } }, 'Off by $512 from your broker'],
      [{ status: 'broken' }, 'Connect it again: new trades are not coming in'],
      [{ lastSyncAt: null }, 'Not synced yet'],
    ]) {
      expect(words({ ...over, ...a })).toBe(said)
      expect(facts(a)).toContain('Trades checked 4 minutes ago')
    }
    expect(facts({ lastSyncAt: at(3 * MIN) }).join()).not.toMatch(/Trades checked/)
  })
  it('a sync from days ago is never called up to date', () => {
    expect(words({ lastSyncAt: at(3 * 24 * 60 * MIN) })).toBe('Last synced 3 days ago')
  })
  it('a connection that is gone says what the member has to do', () => {
    for (const over of [{ status: 'broken' }, { tokenState: 'broken' }]) {
      expect(brokerState(fine(over))).toMatchObject({ level: 3, connect: true, words: 'Connect it again: new trades are not coming in' })
    }
    expect(brokerState(fine({ status: 'disabled' }))).toMatchObject({ level: 3, connect: true, words: 'The connection was removed. Connect it again to get new trades' })
    expect(brokerState(fine({ tokenState: 'expiring' }))).toMatchObject({ level: 2, connect: true })
  })
  it('says how far it is off, in whole dollars and hidden in privacy mode, even when the sync called it close enough', () => {
    expect(brokerState(fine({ mirror: { ok: true, checkedAt: at(0), driftDollar: -1918.01 } }))).toEqual({ level: 2, words: 'Off by $1,918 from your broker', money: true })
    expect(words({ mirror: { ok: true, checkedAt: at(0), driftDollar: 2.14 } })).toBe('Up to date, 12 minutes ago')
    expect(words({ mirror: { ok: false, checkedAt: at(0), driftDollar: null } })).toBe('Does not quite match your broker yet')
  })
  it('names the other states', () => {
    expect(words({ warming: true })).toMatch(/^Bringing in your trades/)
    expect(words({ lastSyncAt: null })).toBe('Not synced yet')
    expect(words({ lastSyncStatus: 'error' })).toBe('The last sync did not work')
    expect(words({ syncEnabled: false, lastSyncAt: null })).toBe('Syncing is turned off')
    expect(words({ live: { checkedAt: at(0), verdict: 'structural' } })).toBe('The balance does not add up yet and is being checked')
  })
  it('its facts are sentences, with no word of the machinery', () => {
    const say = (over) => brokerFacts(fine(over)).map((x) => x.words)
    expect(say()).toEqual(['42 trades and 1 open position from 128 broker records'])
    expect(say({ mirror: { ok: true, checkedAt: at(0), driftDollar: 0 }, live: { checkedAt: at(0), verdict: 'ok', fills: 2 } })).toEqual([expect.any(String), 'Matches your broker', '2 trades from today are in'])
    expect(say({ live: { checkedAt: at(0), verdict: 'book_lag', fills: 1 } })[1]).toBe('1 trade from today shows with the next sync')
    const all = say({ mirror: { ok: false, checkedAt: at(0), driftDollar: 512 }, live: { checkedAt: at(0), verdict: 'structural', fills: 0 } }).join(' ')
    expect(all).not.toMatch(/structural|upsert|lag|ledger|mark|net liq|reconcil/i)
  })
})

describe('all brokers in one line', () => {
  it('the one that needs the member most is named', () => {
    const line = brokersState([fine(), fine({ brokerageName: 'Fidelity', accountNumberMasked: '••99', status: 'broken' }), fine({ lastSyncStatus: 'error' })])
    expect(line).toMatchObject({ name: 'Fidelity ••99', level: 3 })
  })
  it('all is well: the count, and the one that synced longest ago; one that is switched off does not count', () => {
    const line = brokersState([fine(), fine({ lastSyncAt: at(40 * MIN) }), fine({ syncEnabled: false, lastSyncAt: at(900 * 60 * MIN) })])
    expect(line).toMatchObject({ name: '3 broker accounts', words: 'Up to date, 40 minutes ago', level: 0 })
    expect(brokersState([fine()]).name).toBe('Schwab ••1234')
  })
  it('all is well: each by the later of its sync and its look for new trades', () => {
    const asked = (min) => fine({ lastSyncAt: at(14 * 60 * MIN), fillsCheckedAt: at(min * MIN) })
    expect(brokersState([asked(2), asked(6)])).toMatchObject({ name: '2 broker accounts', words: 'Trades checked 6 minutes ago', level: 0 })
    expect(brokersState([asked(2), fine({ lastSyncAt: at(40 * MIN) })]).words).toBe('Up to date, 40 minutes ago')      // this one's broker is not asked in between
  })
})

describe('what the syncs brought', () => {
  it('a past sync, and the one the member asked for', () => {
    expect(syncWords({ status: 'ok', tradesImported: 4, positionsUpserted: 7, optionsImported: 1 })).toBe('4 new trades, 1 option, 7 open positions')
    expect(syncWords({ status: 'ok', tradesImported: 0, positionsUpserted: 0 })).toBe('No new trades')
    expect(syncWords({ status: 'error', error: 'SnapTransient 502' })).toBe('Did not work')
    expect(syncCounts({ results: { a: { imported: 2, positionsUpserted: 3, optionsImported: 1 }, b: 'skipped', c: null } })).toEqual({ trades: 2, positions: 3, options: 1 })
    expect(broughtWords({ trades: 1, options: 0 })).toBe('1 new trade came in')
    expect(broughtWords({ trades: 0, options: 0 })).toBe('Up to date, nothing new')
  })
  it('how often it syncs by itself', () => {
    expect([cadenceWords('auto-syncs daily'), cadenceWords('auto-syncs every 15m'), cadenceWords('auto-syncs every 4h'), cadenceWords('auto-syncs'), cadenceWords(undefined)])
      .toEqual(['Syncs by itself every day.', 'Syncs by itself every 15 minutes.', 'Syncs by itself every 4 hours.', 'Syncs by itself.', 'Syncs by itself.'])
  })
})

it('a broker service that says no is told in our own words', () => {
  expect(refusedWords(409, 'x')).toMatch(/^The connection has expired/)
  expect(refusedWords(429, 'x')).toMatch(/busy/)
  expect(refusedWords(502, 'x')).toBe(refusedWords(503, 'x'))
  expect(refusedWords(500, 'The sync did not work.')).toBe('The sync did not work.')
})
