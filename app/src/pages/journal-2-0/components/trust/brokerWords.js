/**
 * What a member reads about a broker connection, in plain words. One account: `brokerState` (the one thing that matters now) and
 * `brokerFacts` (what it brought, does it add up). All of them in one line: `brokersState`.
 */
import { relativeTime, toMs } from '../../../../lib/presentation/relativeTime'

/** Where a broker is connected, connected again and disconnected (its card reads `section`). */
export const CONNECTIONS = '/settings?section=connections'

const GAP = 100          // dollars: less than this is a price that moved since the sync, not a difference
const LATE_HOURS = 36    // every connection syncs at least once a day

const LONG = { m: 'minute', h: 'hour', d: 'day' }
/** "12 minutes ago": an age as part of a sentence. */
export const ago = (t) => relativeTime(t).replace(/^(\d+)([mhd])/, (_, n, unit) => `${n} ${LONG[unit]}${n === '1' ? '' : 's'}`)
const count = (n, word) => `${n || 0} ${word}${n === 1 ? '' : 's'}`
const dollars = (n) => `$${Math.round(Math.abs(n)).toLocaleString('en-US')}`

/** "Schwab ••1234" */
export const brokerName = (a) => [a.brokerageName || 'Your broker', a.accountNumberMasked].filter(Boolean).join(' ')
/** The connection is gone: nothing comes in until the member connects it again. */
export const isCut = (a) => a.tokenState === 'broken' || a.status === 'broken' || a.status === 'disabled'

const gapOf = (a) => (a.mirror?.checkedAt && Number.isFinite(a.mirror.driftDollar) ? Math.abs(a.mirror.driftDollar) : 0)

// Between two syncs the broker is asked for new trades alone, every few minutes while the market is open. A broker that has no answer
// to that has no such time, and its last sync is said.
const syncedAt = (a) => toMs(a.lastSyncAt) || 0
const lookedAt = (a) => toMs(a.fillsCheckedAt) || 0
const lookWords = (a) => `Trades checked ${ago(a.fillsCheckedAt)}`

/** { level, words, money?, connect? }. `level`: 3 needs the member, 2 is worth knowing, 1 is on its way, 0 is fine. */
export function brokerState(a) {
  if (a.status === 'disabled') return { level: 3, words: 'The connection was removed. Connect it again to get new trades', connect: true }
  if (isCut(a)) return { level: 3, words: 'Connect it again: new trades are not coming in', connect: true }
  if (a.tokenState === 'expiring') return { level: 2, words: 'Connect it again soon, or new trades stop coming in', connect: true }
  if (a.syncEnabled === false) return { level: 0, words: 'Syncing is turned off' }
  if (a.warming) return { level: 1, words: 'Bringing in your trades, this takes a few minutes' }
  if (a.lastSyncStatus === 'error') return { level: 2, words: 'The last sync did not work' }
  if (!a.lastSyncAt) return { level: 1, words: 'Not synced yet' }
  if (gapOf(a) >= GAP) return { level: 2, words: `Off by ${dollars(gapOf(a))} from your broker`, money: true }
  if (a.mirror?.checkedAt && !a.mirror.ok) return { level: 2, words: 'Does not quite match your broker yet' }
  if (a.live?.checkedAt && a.live.verdict === 'structural') return { level: 2, words: 'The balance does not add up yet and is being checked' }
  if ((Date.now() - toMs(a.lastSyncAt)) / 36e5 > LATE_HOURS) return { level: 2, words: `Last synced ${ago(a.lastSyncAt)}` }
  return { level: 0, words: lookedAt(a) > syncedAt(a) ? lookWords(a) : `Up to date, ${ago(a.lastSyncAt)}` }
}

/** The account that needs attention most, or, when all is well, the one heard from longest ago: { name, ...brokerState }. */
export function brokersState(accounts) {
  const all = accounts.map((a) => ({ name: brokerName(a), at: Math.max(syncedAt(a), lookedAt(a)), ...brokerState(a) }))
  const worst = Math.max(...all.map((s) => s.level))
  if (worst > 0) return all.find((s) => s.level === worst)
  const on = all.filter((_, i) => accounts[i].syncEnabled !== false)
  const oldest = (on.length ? on : all).reduce((a, b) => (b.at < a.at ? b : a))
  return accounts.length > 1 ? { ...oldest, name: `${accounts.length} broker accounts` } : oldest
}

/** What else is known about an account: [{ words, money? }]. */
export function brokerFacts(a) {
  const facts = [{ words: `${count(a.tradeCount, 'trade')} and ${count(a.positionCount, 'open position')} from ${count(a.importedActivityCount, 'broker record')}` }]
  if (a.mirror?.checkedAt) {
    if (gapOf(a) >= GAP) facts.push({ words: `Off by ${dollars(gapOf(a))} from your broker at the last sync, and checked again by itself`, money: true })
    else if (a.mirror.ok) facts.push({ words: 'Matches your broker' })
  }
  if (a.live?.checkedAt) {
    const n = a.live.fills || 0
    if (a.live.verdict === 'ok' && n > 0) facts.push({ words: `${count(n, 'trade')} from today ${n === 1 ? 'is' : 'are'} in` })
    if (a.live.verdict === 'book_lag') facts.push({ words: n === 1 ? '1 trade from today shows with the next sync' : `${n || 'New'} trades from today show with the next sync` })
    if (a.live.verdict === 'structural') facts.push({ words: 'The balance does not add up yet and is being checked' })
  }
  // Where the line tells of something else ("The last sync did not work"), new trades may still have been asked for since.
  if (lookedAt(a) > syncedAt(a)) facts.push({ words: lookWords(a) })
  return facts
}

const EVERY = { m: 'minutes', h: 'hours', d: 'days', daily: 'every day', hourly: 'every hour' }
/** The server's "auto-syncs every 15m" / "auto-syncs daily" as a sentence. */
export function cadenceWords(cadence) {
  const how = String(cadence || '').replace(/^auto-syncs\s*/, '').replace(/^every (\d+)([mhd])$/, (_, n, unit) => `every ${n} ${EVERY[unit]}`)
  return `Syncs by itself${how ? ` ${EVERY[how] || how}` : ''}.`
}

/** One past sync. */
export function syncWords(row) {
  if (row.status === 'error') return 'Did not work'
  return [
    row.tradesImported ? count(row.tradesImported, 'new trade') : 'No new trades',
    row.optionsImported ? count(row.optionsImported, 'option') : null,
    row.positionsUpserted ? count(row.positionsUpserted, 'open position') : null,
  ].filter(Boolean).join(', ')
}

/** The answer of a sync, over all accounts. */
export function syncCounts(answer) {
  const total = { trades: 0, positions: 0, options: 0 }
  for (const r of Object.values(answer?.results || {})) {
    if (!r || typeof r !== 'object') continue
    total.trades += r.imported || 0
    total.positions += r.positionsUpserted || 0
    total.options += r.optionsImported || 0
  }
  return total
}
/** Why the broker service said no, from its status; `other` when that tells nothing. */
export function refusedWords(status, other) {
  if (status === 409) return 'The connection has expired. Connect your broker again.'
  if (status === 429) return 'The broker service is busy right now. Try again in a minute.'
  if (status === 502 || status === 503) return 'The broker service does not answer right now. Try again in a few minutes.'
  return other
}
/** "3 new trades and 1 option came in": what a sync the member asked for brought. */
export function broughtWords({ trades, options }) {
  const got = [trades > 0 && count(trades, 'new trade'), options > 0 && count(options, 'option')].filter(Boolean)
  return got.length ? `${got.join(' and ')} came in` : 'Up to date, nothing new'
}
